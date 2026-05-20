/**
 * Marketplace settlement bridge — adapts marketplace handoff data into the
 * generalized settlement pipeline (submission queue → tx attempts → watcher).
 *
 * This module is the only place marketplace-specific logic touches the
 * settlement pipeline. The generic pipeline (queue.ts, watcher.ts, submit.ts)
 * has no knowledge of marketplace internals.
 */
import type { Address, Hex } from "viem";

import type { RFQErrorCode } from "../../../api/src/schemas.js";
import { BILATERAL_SETTLEMENT_ABI } from "../chain/abis.js";
import { recoverIntentSigner, toIntentTuple } from "../chain/eip712.js";
import { readActiveAgent, readPolicyNonce, readSettlementFeeConfig, readSettlementNonce } from "../chain/reads.js";
import type { RelayerContext } from "../context.js";
import {
  appendFailure,
  closeIncompatibleMarketplaceThreads,
  enqueueSubmissionJob,
  findMarketplaceHandoffById,
  findMarketplaceThreadById,
  findSubmissionJobById,
  getLatestTxAttemptByJobId,
  insertTxAttempt,
  markSubmissionJobDone,
  recordMarketplaceSettlementAttempt,
  recordMarketplaceSettledTrade,
  reduceMarketplaceListingQuantity,
  reserveNextSenderNonce,
  restoreListingQuantity,
  updateMarketplaceHandoffStatus,
  updateMarketplaceThreadStatus,
  updateTxAttempt,
  type MarketplaceHandoffRow,
} from "../db/repository.js";
import { failure } from "../routes/helpers.js";
import { errorMessage, nowInSeconds, sameAddress } from "../utils.js";
import type { SubmitSettlementArgs } from "./submit.js";
import {
  prepareRawSettlementTransaction,
  resendStoredAttempt,
  signRawSettlementTransaction,
} from "./submit.js";
import type { SettlementWatchTarget } from "./watcher.js";
import { startSettlementWatcher } from "./watcher.js";

import type { SignedIntentEnvelope } from "../../../api/src/schemas.js";

// ---------------------------------------------------------------------------
// Entry point: simulate and enqueue a ready marketplace handoff
// ---------------------------------------------------------------------------

export async function submitMarketplaceHandoff(
  context: RelayerContext,
  handoffId: string,
): Promise<void> {
  const handoff = findMarketplaceHandoffById(context.db, handoffId);
  if (!handoff) {
    throw new Error(`Marketplace handoff not found: ${handoffId}`);
  }

  if (handoff.status !== "ready") {
    throw new Error(`Marketplace handoff ${handoffId} is not ready (status: ${handoff.status})`);
  }

  const { intentA, intentB } = parseHandoffIntents(handoff);
  const settlementContract = context.config.SETTLEMENT_CONTRACT as Address;

  // Transition: ready → simulating
  updateMarketplaceHandoffStatus(context.db, handoffId, "simulating");
  updateMarketplaceThreadStatus(context.db, handoff.threadId, "settling");

  // Record settlement attempt for both participants
  const thread = findMarketplaceThreadById(context.db, handoff.threadId);
  if (thread) {
    recordMarketplaceSettlementAttempt(context.db, thread.initiatorAddress, thread.id, handoffId, context.now());
    recordMarketplaceSettlementAttempt(context.db, thread.counterpartyAddress, thread.id, handoffId, context.now());
  }

  try {
    // Validate on-chain state
    const [agentSigner, mmSigner] = await Promise.all([
      recoverIntentSigner(intentA),
      recoverIntentSigner(intentB),
    ]);

    const ownerA = intentA.intent.owner as Address;
    const ownerB = intentB.intent.owner as Address;

    const [activeAgentA, policyNonceA, settlementNonceA, activeAgentB, policyNonceB, settlementNonceB, feeConfig] =
      await Promise.all([
        readActiveAgent(context.publicClient, context.config.POLICY_REGISTRY as Address, ownerA),
        readPolicyNonce(context.publicClient, context.config.POLICY_REGISTRY as Address, ownerA),
        readSettlementNonce(context.publicClient, settlementContract, ownerA),
        readActiveAgent(context.publicClient, context.config.POLICY_REGISTRY as Address, ownerB),
        readPolicyNonce(context.publicClient, context.config.POLICY_REGISTRY as Address, ownerB),
        readSettlementNonce(context.publicClient, settlementContract, ownerB),
        readSettlementFeeConfig(context.publicClient, settlementContract),
      ]);

    if (!sameAddress(activeAgentA, agentSigner) || !sameAddress(activeAgentB, mmSigner)) {
      return failHandoff(context, handoff, "policy_failed", "Active agent changed before simulation");
    }

    if (
      policyNonceA !== BigInt(intentA.intent.policyNonce) ||
      policyNonceB !== BigInt(intentB.intent.policyNonce)
    ) {
      return failHandoff(context, handoff, "policy_failed", "Policy nonce changed before simulation");
    }

    if (
      settlementNonceA !== BigInt(intentA.intent.nonce) ||
      settlementNonceB !== BigInt(intentB.intent.nonce)
    ) {
      return failHandoff(context, handoff, "nonce_stale", "Settlement nonce changed before simulation");
    }

    if (
      feeConfig.feeBps > BigInt(intentA.intent.maxFeeBps) ||
      feeConfig.feeBps > BigInt(intentB.intent.maxFeeBps)
    ) {
      return failHandoff(context, handoff, "simulation_failed", "Current fee exceeds a signer's cap before simulation");
    }

    const now = context.now();
    if (
      intentA.intent.deadline <= now + context.config.CLOCK_GRACE_SECONDS ||
      intentB.intent.deadline <= now + context.config.CLOCK_GRACE_SECONDS
    ) {
      return failHandoff(context, handoff, "quote_expired", "Intent deadline is too close for submission");
    }

    // Simulate the contract call
    await context.publicClient.simulateContract({
      account: context.walletClient.account?.address,
      address: settlementContract,
      abi: BILATERAL_SETTLEMENT_ABI,
      functionName: "settle",
      args: [
        toIntentTuple(intentA.intent),
        intentA.signature as Hex,
        toIntentTuple(intentB.intent),
        intentB.signature as Hex,
      ],
    });

    // Simulation passed — enqueue for submission
    const account = context.walletClient.account;
    if (!account) {
      throw new Error("Wallet client account is not configured");
    }

    updateMarketplaceHandoffStatus(context.db, handoffId, "submitting");
    enqueueSubmissionJob(context.db, {
      jobId: handoffId,
      source: "marketplace",
      sender: account.address,
      enqueuedAt: context.now(),
    });
  } catch (error) {
    if (findMarketplaceHandoffById(context.db, handoffId)?.status === "simulating") {
      failHandoff(
        context,
        handoff,
        "simulation_failed",
        "Simulation failed",
        errorMessage(error, "simulateContract failed"),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Queue dispatch: process a claimed marketplace submission job
// ---------------------------------------------------------------------------

export async function processMarketplaceSubmissionJob(
  context: RelayerContext,
  jobId: string,
): Promise<void> {
  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  const handoff = findMarketplaceHandoffById(context.db, jobId);
  if (!handoff || !handoff.intentAJson || !handoff.intentBJson) {
    markSubmissionJobDone(context.db, jobId, context.now());
    return;
  }

  if (handoff.status === "settled" || handoff.status === "failed") {
    markSubmissionJobDone(context.db, jobId, context.now());
    return;
  }

  // If there's already a tx attempt, recover
  const existingAttempt = getLatestTxAttemptByJobId(context.db, jobId);
  if (existingAttempt) {
    if (handoff.status !== "submitting") {
      markSubmissionJobDone(context.db, jobId, context.now());
      return;
    }
    await recoverMarketplaceSubmittedAttempt(context, jobId);
    return;
  }

  if (handoff.status !== "submitting") {
    return;
  }

  const submitArgs = buildMarketplaceSubmitArgs(handoff);

  try {
    const chainPendingNonce = await context.publicClient.getTransactionCount({
      address: account.address,
      blockTag: "pending",
    });
    const { reservedNonce } = reserveNextSenderNonce(context.db, {
      sender: account.address,
      chainPendingNonce,
      updatedAt: context.now(),
    });
    const params = await prepareRawSettlementTransaction(context, submitArgs, reservedNonce);
    const signed = await signRawSettlementTransaction(context, params);

    const attempt = insertTxAttempt(context.db, {
      jobId,
      source: "marketplace",
      senderNonce: reservedNonce,
      calldata: params.data,
      txHash: signed.txHash,
      gasLimit: params.gasLimit,
      maxFeePerGas: params.maxFeePerGas,
      maxPriorityFeePerGas: params.maxPriorityFeePerGas,
      outcome: "pending",
    });

    try {
      await context.publicClient.sendRawTransaction({ serializedTransaction: signed.signedTx });
      updateTxAttempt(context.db, attempt.id, { submittedAt: context.now() });
      markSubmissionJobDone(context.db, jobId, context.now());
      logBridge("submitted", { jobId, senderNonce: reservedNonce, txHash: signed.txHash });
      startSettlementWatcher(context, jobId, createMarketplaceWatchTarget(context, jobId));
    } catch (error) {
      if (await tryRecoverMarketplaceBroadcast(context, jobId, attempt.id, signed.txHash, params)) {
        markSubmissionJobDone(context.db, jobId, context.now());
        logBridge("recovered_ambiguous_broadcast", {
          jobId,
          senderNonce: reservedNonce,
          txHash: signed.txHash,
        });
        startSettlementWatcher(context, jobId, createMarketplaceWatchTarget(context, jobId));
        return;
      }
      console.error(`Marketplace submission broadcast failed for ${jobId}: ${errorMessage(error, "sendRawTransaction failed")}`);
    }
  } catch (error) {
    const refreshed = findMarketplaceHandoffById(context.db, jobId);
    if (refreshed && refreshed.status === "submitting") {
      const handoffForFail = refreshed;
      appendFailure(context.db, {
        jobId,
        failure: failure("simulation_failed", "Marketplace submission failed", false),
        occurredAt: context.now(),
        detail: errorMessage(error, "marketplace submission failed"),
      });
      updateMarketplaceHandoffStatus(context.db, jobId, "failed", null, errorMessage(error, "submission failed"));
      updateMarketplaceThreadStatus(context.db, handoffForFail.threadId, "closed_lost");
      markSubmissionJobDone(context.db, jobId, context.now());
    }
  }
}

// ---------------------------------------------------------------------------
// Watcher target: marketplace-specific state management for the receipt loop
// ---------------------------------------------------------------------------

export function createMarketplaceWatchTarget(
  context: RelayerContext,
  handoffId: string,
): SettlementWatchTarget {
  return {
    jobId: handoffId,
    settlementContract: context.config.SETTLEMENT_CONTRACT as Address,
    resolveCurrentAttempt() {
      return getLatestTxAttemptByJobId(context.db, handoffId);
    },
    isActive() {
      const handoff = findMarketplaceHandoffById(context.db, handoffId);
      return handoff?.status === "submitting";
    },
    onSettled() {
      const handoff = findMarketplaceHandoffById(context.db, handoffId);
      if (!handoff) return;

      const attempt = getLatestTxAttemptByJobId(context.db, handoffId);
      updateMarketplaceHandoffStatus(context.db, handoffId, "settled", attempt?.txHash);

      const thread = findMarketplaceThreadById(context.db, handoff.threadId);
      if (!thread) return;

      updateMarketplaceThreadStatus(context.db, thread.id, "settled");

      // Reduce listing quantity and close incompatible threads.
      // For take-initiated threads the quantity was already reserved atomically at take time,
      // so we only reduce on settlement for the negotiation flow.
      if (thread.listingId && thread.isTake !== 1) {
        try {
          const { intentA } = parseHandoffIntents(handoff);
          reduceMarketplaceListingQuantity(context.db, thread.listingId, intentA.intent.sellAmount, context.now());
          closeIncompatibleMarketplaceThreads(context.db, thread.listingId, context.now());
        } catch {
          // Listing may already be filled or expired — non-fatal
        }
      }

      // Record reputation events for both participants
      const { intentA } = parseHandoffIntents(handoff);
      const pair = `${intentA.intent.sellToken}/${intentA.intent.buyToken}`;
      for (const addr of [thread.initiatorAddress, thread.counterpartyAddress]) {
        recordMarketplaceSettledTrade(context.db, {
          address: addr,
          threadId: thread.id,
          handoffId,
          pair,
          tradeSize: intentA.intent.sellAmount,
          volumeUsd: "0", // USD valuation deferred
          createdAt: context.now(),
        });
      }
    },
    onFailed(code, message, _retryable, detail) {
      const handoff = findMarketplaceHandoffById(context.db, handoffId);
      if (!handoff) return;

      appendFailure(context.db, {
        jobId: handoffId,
        failure: failure(code, message, false),
        occurredAt: nowInSeconds(),
        detail,
      });

      if (handoff.status === "submitting") {
        updateMarketplaceHandoffStatus(context.db, handoffId, "failed", null, detail ?? message);
        updateMarketplaceThreadStatus(context.db, handoff.threadId, "closed_lost");

        // Restore reserved quantity for take-initiated threads so the listing
        // can accept new takers.
        const thread = findMarketplaceThreadById(context.db, handoff.threadId);
        if (thread?.listingId && thread.isTake === 1) {
          try {
            const { intentB } = parseHandoffIntents(handoff);
            restoreListingQuantity(
              context.db,
              thread.listingId,
              intentB.intent.minBuyAmount,
              context.now(),
            );
          } catch {
            // Non-fatal: intent may be malformed or listing already gone
          }
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export async function recoverMarketplaceSubmittedAttempt(
  context: RelayerContext,
  handoffId: string,
): Promise<void> {
  const handoff = findMarketplaceHandoffById(context.db, handoffId);
  const attempt = getLatestTxAttemptByJobId(context.db, handoffId);
  if (!handoff || !attempt) {
    return;
  }

  if (handoff.status !== "submitting") {
    if (findSubmissionJobById(context.db, handoffId)) {
      markSubmissionJobDone(context.db, handoffId, context.now());
    }
    return;
  }

  if (attempt.submittedAt == null) {
    const resent = await resendStoredAttempt(context, {
      to: context.config.SETTLEMENT_CONTRACT as Address,
      data: attempt.calldata as Hex,
      nonce: attempt.senderNonce,
      gasLimit: BigInt(attempt.gasLimit),
      maxFeePerGas: BigInt(attempt.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(attempt.maxPriorityFeePerGas),
    });

    if (resent.txHash.toLowerCase() !== attempt.txHash.toLowerCase()) {
      throw new Error(`Recovered tx hash mismatch for marketplace handoff ${handoffId}`);
    }

    logBridge("resent_stored_attempt", {
      jobId: handoffId,
      attemptId: attempt.id,
      senderNonce: attempt.senderNonce,
      txHash: resent.txHash,
    });
    updateTxAttempt(context.db, attempt.id, { submittedAt: resent.submittedAt });
  }

  if (findSubmissionJobById(context.db, handoffId)) {
    markSubmissionJobDone(context.db, handoffId, context.now());
  }
  startSettlementWatcher(context, handoffId, createMarketplaceWatchTarget(context, handoffId));
}

function parseHandoffIntents(handoff: MarketplaceHandoffRow): {
  intentA: SignedIntentEnvelope;
  intentB: SignedIntentEnvelope;
} {
  if (!handoff.intentAJson || !handoff.intentBJson) {
    throw new Error(`Marketplace handoff ${handoff.id} is missing intent signatures`);
  }
  return {
    intentA: JSON.parse(handoff.intentAJson) as SignedIntentEnvelope,
    intentB: JSON.parse(handoff.intentBJson) as SignedIntentEnvelope,
  };
}

function buildMarketplaceSubmitArgs(handoff: MarketplaceHandoffRow): SubmitSettlementArgs {
  const { intentA, intentB } = parseHandoffIntents(handoff);
  return {
    jobId: handoff.id,
    settlementContract: intentA.settlementContract as Address,
    intentA: toIntentTuple(intentA.intent),
    sigA: intentA.signature as Hex,
    intentB: toIntentTuple(intentB.intent),
    sigB: intentB.signature as Hex,
  };
}

async function tryRecoverMarketplaceBroadcast(
  context: RelayerContext,
  jobId: string,
  attemptId: number,
  expectedTxHash: Hex,
  params: Awaited<ReturnType<typeof prepareRawSettlementTransaction>>,
): Promise<boolean> {
  try {
    const resent = await resendStoredAttempt(context, params);
    if (resent.txHash.toLowerCase() !== expectedTxHash.toLowerCase()) {
      throw new Error(`Recovered tx hash mismatch for marketplace handoff ${jobId}`);
    }

    updateTxAttempt(context.db, attemptId, { submittedAt: resent.submittedAt });
    return true;
  } catch {
    return false;
  }
}

function failHandoff(
  context: RelayerContext,
  handoff: MarketplaceHandoffRow,
  code: RFQErrorCode,
  message: string,
  detail?: string,
): void {
  appendFailure(context.db, {
    jobId: handoff.id,
    failure: failure(code, message, false),
    occurredAt: nowInSeconds(),
    detail,
  });
  updateMarketplaceHandoffStatus(context.db, handoff.id, "failed", null, detail ?? message);
  updateMarketplaceThreadStatus(context.db, handoff.threadId, "closed_lost");

  // Restore reserved quantity for take-initiated threads so the listing can accept new takers.
  // Idempotency: updateMarketplaceThreadStatus above enforces the transition to closed_lost only once,
  // so quantity restore here fires at most once per handoff.
  const thread = findMarketplaceThreadById(context.db, handoff.threadId);
  if (thread?.listingId && thread.isTake === 1) {
    try {
      const { intentB } = parseHandoffIntents(handoff);
      restoreListingQuantity(
        context.db,
        thread.listingId,
        intentB.intent.minBuyAmount,
        context.now(),
      );
    } catch {
      // Non-fatal: intent may be malformed or listing already gone
    }
  }
}

function logBridge(event: string, detail?: Record<string, unknown>): void {
  const suffix = detail ? ` ${JSON.stringify(detail)}` : "";
  console.info(`[marketplace-bridge] ${event}${suffix}`);
}
