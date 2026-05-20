import { decodeEventLog, type Address, type Hex } from "viem";
import { TransactionReceiptNotFoundError } from "viem";
import { eq } from "drizzle-orm";

import type { RFQErrorCode } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  appendFailure,
  getQuoteBundleByQuoteId,
  insertTxAttempt,
  releasePairLockForQuoteId,
  transitionRequestState,
  updateTxAttempt,
  type TxAttemptRow,
} from "../db/repository.js";
import { txAttempts } from "../db/schema.js";
import { failure } from "../routes/helpers.js";
import { sleep, nowInSeconds, errorMessage } from "../utils.js";
import { BILATERAL_SETTLEMENT_ABI } from "../chain/abis.js";
import { signRawSettlementTransaction } from "./submit.js";
import { TX_REVERTED_MESSAGE, TX_TIMEOUT_MESSAGE } from "./messages.js";

// ---------------------------------------------------------------------------
// SettlementWatchTarget — the adapter seam between the generic receipt-watching
// loop and source-specific state management (RFQ vs marketplace).
// ---------------------------------------------------------------------------

export interface SettlementWatchTarget {
  jobId: string;
  settlementContract: Address;
  resolveCurrentAttempt(): TxAttemptRow | null;
  isActive(): boolean;
  onSettled(): void;
  onFailed(code: RFQErrorCode, message: string, retryable: boolean, detail?: string): void;
}

export function createRfqWatchTarget(
  context: RelayerContext,
  quoteId: string,
): SettlementWatchTarget {
  return {
    jobId: quoteId,
    get settlementContract(): Address {
      const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
      return (bundle?.request.settlementContract ?? context.config.SETTLEMENT_CONTRACT) as Address;
    },
    resolveCurrentAttempt() {
      const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
      return bundle?.latestTxAttempt ?? null;
    },
    isActive() {
      const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
      return bundle?.request.state === "submitted";
    },
    onSettled() {
      const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
      if (bundle) {
        transitionRequestState(context.db, bundle.request, "settled");
        releasePairLockForQuoteId(context.db, quoteId);
      }
    },
    onFailed(code, message, retryable, detail) {
      const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
      if (!bundle) return;
      appendFailure(context.db, {
        jobId: quoteId,
        requestId: bundle.request.requestId,
        failure: failure(code, message, retryable),
        occurredAt: nowInSeconds(),
        detail,
      });
      if (bundle.request.state === "submitted" || bundle.request.state === "simulating") {
        transitionRequestState(context.db, bundle.request, "failed");
        releasePairLockForQuoteId(context.db, quoteId);
      }
    },
  };
}

export function startSettlementWatcher(
  context: RelayerContext,
  jobId: string,
  target?: SettlementWatchTarget,
): void {
  if (context.shutdownRequested) {
    return;
  }
  if (context.activeWatchers.has(jobId)) {
    return;
  }

  const resolved = target ?? createRfqWatchTarget(context, jobId);
  context.activeWatchers.add(jobId);
  logWatcher(jobId, "start");
  void watchSettlement(context, resolved)
    .catch((error) => {
      console.error(`Watcher crashed for job ${jobId}`, error);
    })
    .finally(() => {
      logWatcher(jobId, "stop");
      context.activeWatchers.delete(jobId);
    });
}

async function watchSettlement(
  context: RelayerContext,
  target: SettlementWatchTarget,
): Promise<void> {
  const jobId = target.jobId;
  let observedAttemptId: number | null = null;
  let loggedMissingReceiptAttemptId: number | null = null;
  let loggedFinalityWaitKey: string | null = null;
  let loggedTimeoutAttemptId: number | null = null;

  while (true) {
    if (context.shutdownRequested) {
      return;
    }
    const currentAttempt = target.resolveCurrentAttempt();
    if (!currentAttempt) {
      return;
    }

    if (!target.isActive()) {
      return;
    }

    if (currentAttempt.id !== observedAttemptId) {
      observedAttemptId = currentAttempt.id;
      loggedMissingReceiptAttemptId = null;
      loggedFinalityWaitKey = null;
      loggedTimeoutAttemptId = null;
      logWatcher(jobId, "observe_attempt", {
        attemptId: currentAttempt.id,
        senderNonce: currentAttempt.senderNonce,
        txHash: currentAttempt.txHash,
        submittedAt: currentAttempt.submittedAt ?? null,
      });
    }
    const receipt = await getTransactionReceiptOrNull(context, currentAttempt.txHash as Hex);
    if (context.shutdownRequested) {
      return;
    }

    if (!receipt) {
      const now = Date.now();
      const firstSubmittedAt = resolveFirstSubmittedAt(jobId, context);
      if (loggedMissingReceiptAttemptId !== currentAttempt.id) {
        loggedMissingReceiptAttemptId = currentAttempt.id;
        logWatcher(jobId, "receipt_pending", {
          attemptId: currentAttempt.id,
          senderNonce: currentAttempt.senderNonce,
          txHash: currentAttempt.txHash,
        });
      }
      if (firstSubmittedAt && now - firstSubmittedAt >= context.config.TX_MAX_LIFETIME_MS) {
        if (loggedTimeoutAttemptId !== currentAttempt.id) {
          loggedTimeoutAttemptId = currentAttempt.id;
          logWatcher(jobId, "timeout_observed_non_terminal", {
            attemptId: currentAttempt.id,
            senderNonce: currentAttempt.senderNonce,
            txHash: currentAttempt.txHash,
            message: TX_TIMEOUT_MESSAGE,
          });
        }
        await sleep(2_000);
        continue;
      }

      const submittedAtMs = (currentAttempt.submittedAt ?? 0) * 1000;
      if (submittedAtMs > 0 && now - submittedAtMs >= context.config.GAS_BUMP_THRESHOLD_MS) {
        await bumpAttempt(context, target.settlementContract, currentAttempt);
      }

      await sleep(2_000);
      continue;
    }

    if (receipt.status === "reverted") {
      logWatcher(jobId, "receipt_reverted", {
        attemptId: currentAttempt.id,
        txHash: receipt.transactionHash,
        blockNumber: Number(receipt.blockNumber),
      });
      updateTxAttempt(context.db, currentAttempt.id, {
        outcome: "mined_revert",
        receiptJson: JSON.stringify({
          blockNumber: Number(receipt.blockNumber),
          gasUsed: receipt.gasUsed.toString(),
        }),
      });
      target.onFailed("tx_reverted", TX_REVERTED_MESSAGE, false, TX_REVERTED_MESSAGE);
      return;
    }

    const currentBlock = await context.publicClient.getBlockNumber();
    if (context.shutdownRequested) {
      return;
    }
    if (currentBlock < receipt.blockNumber + BigInt(context.config.FINALITY_BLOCKS)) {
      const finalityKey = `${currentAttempt.id}:${receipt.blockNumber.toString()}`;
      if (loggedFinalityWaitKey !== finalityKey) {
        loggedFinalityWaitKey = finalityKey;
        logWatcher(jobId, "waiting_finality", {
          attemptId: currentAttempt.id,
          txHash: receipt.transactionHash,
          receiptBlock: Number(receipt.blockNumber),
          currentBlock: Number(currentBlock),
        });
      }
      await sleep(2_000);
      continue;
    }

    const settledLog = receipt.logs.find((log) => {
      try {
        const decoded = decodeEventLog({
          abi: BILATERAL_SETTLEMENT_ABI,
          eventName: "Settled",
          topics: toTopics(log.topics),
          data: log.data,
        });
        return decoded.eventName === "Settled";
      } catch {
        return false;
      }
    });

    if (!settledLog) {
      logWatcher(jobId, "missing_settled_event_failed", {
        attemptId: currentAttempt.id,
        txHash: receipt.transactionHash,
        blockNumber: Number(receipt.blockNumber),
      });
      updateTxAttempt(context.db, currentAttempt.id, {
        outcome: "mined_revert",
        receiptJson: JSON.stringify({
          blockNumber: Number(receipt.blockNumber),
          gasUsed: receipt.gasUsed.toString(),
        }),
      });
      target.onFailed("tx_reverted", TX_REVERTED_MESSAGE, false, "Settled event not found in successful receipt");
      return;
    }

    const decoded = decodeEventLog({
      abi: BILATERAL_SETTLEMENT_ABI,
      eventName: "Settled",
      topics: toTopics(settledLog.topics),
      data: settledLog.data,
    });

    updateTxAttempt(context.db, currentAttempt.id, {
      outcome: "mined_success",
      receiptJson: JSON.stringify({
        txHash: receipt.transactionHash,
        blockNumber: Number(receipt.blockNumber),
        logIndex: settledLog.logIndex,
        ownerA: decoded.args.ownerA,
        ownerB: decoded.args.ownerB,
        tokenA: decoded.args.tokenA,
        tokenB: decoded.args.tokenB,
        amountA: decoded.args.amountA.toString(),
        amountB: decoded.args.amountB.toString(),
        feeAmountA: decoded.args.feeAmountA.toString(),
        feeAmountB: decoded.args.feeAmountB.toString(),
        feeRecipient: decoded.args.feeRecipient,
        feeBps: decoded.args.feeBps.toString(),
        gasUsed: Number(receipt.gasUsed),
        settledAt: context.now(),
      }),
    });
    logWatcher(jobId, "settled", {
      attemptId: currentAttempt.id,
      txHash: receipt.transactionHash,
      blockNumber: Number(receipt.blockNumber),
    });
    target.onSettled();
    return;
  }
}

async function bumpAttempt(
  context: RelayerContext,
  settlementContract: Address,
  currentAttempt: TxAttemptRow,
): Promise<void> {
  if (context.shutdownRequested) {
    return;
  }
  const currentMaxFeePerGas = BigInt(currentAttempt.maxFeePerGas);
  const currentMaxPriorityFeePerGas = BigInt(currentAttempt.maxPriorityFeePerGas);
  let newMaxFeePerGas = (currentMaxFeePerGas * 115n) / 100n;
  const newMaxPriorityFeePerGas = (currentMaxPriorityFeePerGas * 115n) / 100n;

  const baseFeePerGas = (await context.publicClient.getBlock({ blockTag: "latest" })).baseFeePerGas ?? 0n;
  if (context.shutdownRequested) {
    return;
  }
  const feeCap = baseFeePerGas * 2n + newMaxPriorityFeePerGas;
  if (newMaxFeePerGas > feeCap && feeCap > currentMaxFeePerGas) {
    newMaxFeePerGas = feeCap;
  }
  if (newMaxFeePerGas <= currentMaxFeePerGas) {
    newMaxFeePerGas = currentMaxFeePerGas + 1n;
  }

  const signed = await signRawSettlementTransaction(context, {
    to: settlementContract,
    data: currentAttempt.calldata as Hex,
    nonce: currentAttempt.senderNonce,
    gasLimit: BigInt(currentAttempt.gasLimit),
    maxFeePerGas: newMaxFeePerGas,
    maxPriorityFeePerGas: newMaxPriorityFeePerGas,
  });

  logWatcher(currentAttempt.jobId, "bump_attempt", {
    previousAttemptId: currentAttempt.id,
    senderNonce: currentAttempt.senderNonce,
    previousTxHash: currentAttempt.txHash,
    replacementTxHash: signed.txHash,
  });
  updateTxAttempt(context.db, currentAttempt.id, { outcome: "replaced" });
  const newAttempt = insertTxAttempt(context.db, {
    jobId: currentAttempt.jobId,
    senderNonce: currentAttempt.senderNonce,
    calldata: currentAttempt.calldata,
    txHash: signed.txHash,
    gasLimit: BigInt(currentAttempt.gasLimit),
    maxFeePerGas: newMaxFeePerGas,
    maxPriorityFeePerGas: newMaxPriorityFeePerGas,
    outcome: "pending",
  });

  await context.publicClient.sendRawTransaction({
    serializedTransaction: signed.signedTx,
  });
  if (context.shutdownRequested) {
    return;
  }
  updateTxAttempt(context.db, newAttempt.id, { submittedAt: context.now() });
}

function resolveFirstSubmittedAt(jobId: string, context: RelayerContext): number | null {
  const rows = context.db
    .select()
    .from(txAttempts)
    .where(eq(txAttempts.jobId, jobId))
    .all();

  const submittedAt = rows
    .map((row) => row.submittedAt)
    .filter((value): value is number => typeof value === "number")
    .sort((a, b) => a - b)[0];

  return submittedAt ? submittedAt * 1000 : null;
}

async function getTransactionReceiptOrNull(
  context: RelayerContext,
  hash: Hex,
) {
  try {
    return await context.publicClient.getTransactionReceipt({ hash });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) {
      return null;
    }

    const message = errorMessage(error, "receipt lookup failed").toLowerCase();
    if (message.includes("not found") || isRetryableReceiptLookupError(message)) {
      return null;
    }
    throw error;
  }
}

function isRetryableReceiptLookupError(message: string): boolean {
  return [
    "temporary receipt rpc failure",
    "timeout",
    "timed out",
    "503",
    "429",
    "temporarily unavailable",
    "connection reset",
    "socket hang up",
    "econnreset",
    "etimedout",
    "eai_again",
  ].some((pattern) => message.includes(pattern));
}

function toTopics(topics: readonly Hex[]): [] | [Hex, ...Hex[]] {
  return topics.length === 0 ? [] : ([...topics] as [Hex, ...Hex[]]);
}

function logWatcher(jobId: string, event: string, detail?: Record<string, unknown>): void {
  const suffix = detail ? ` ${JSON.stringify(detail)}` : "";
  console.info(`[watcher:${jobId}] ${event}${suffix}`);
}
