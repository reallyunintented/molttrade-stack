import type { Hex } from "viem";

import type { RelayerContext } from "../context.js";
import {
  acquireSubmitWorkerLease,
  appendFailure,
  claimOldestSubmissionJob,
  clearStaleSubmitWorkerLease,
  enqueueSubmissionJob,
  findSubmissionJobById,
  forceRequestState,
  getLatestTxAttemptByJobId,
  getMaxReservedSenderNonce,
  getQuoteBundleByQuoteId,
  getSubmitWorkerLease,
  insertTxAttempt,
  listMarketplaceHandoffsByStatuses,
  listQuoteBundlesForRequestIds,
  listRequestsByStates,
  markSubmissionJobDone,
  queryFailedTakeThreads,
  releasePairLockForQuoteId,
  releaseOrphanedPairLocks,
  releaseSubmitWorkerLease,
  reserveNextSenderNonce,
  renewSubmitWorkerLease,
  restoreListingQuantity,
  transitionRequestState,
  updateMarketplaceThreadStatus,
  updateTxAttempt,
  upsertSenderNonceState,
} from "../db/repository.js";
import { failure } from "../routes/helpers.js";
import { errorMessage, sleep } from "../utils.js";
import {
  buildSubmitSettlementArgs,
  prepareRawSettlementTransaction,
  resendStoredAttempt,
  signRawSettlementTransaction,
} from "./submit.js";
import {
  createMarketplaceWatchTarget,
  processMarketplaceSubmissionJob,
  recoverMarketplaceSubmittedAttempt,
} from "./marketplace-bridge.js";
import { startSettlementWatcher } from "./watcher.js";

const SUBMISSION_QUEUE_IDLE_MS = 100;
const SUBMISSION_QUEUE_ERROR_MS = 500;
const WORKER_LEASE_TTL_SECONDS = 30;
const WORKER_LEASE_RENEW_INTERVAL_SECONDS = 10;

export async function reconcileSenderNonceState(context: RelayerContext): Promise<void> {
  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  const chainPendingNonce = await context.publicClient.getTransactionCount({
    address: account.address,
    blockTag: "pending",
  });
  const maxReservedNonce = getMaxReservedSenderNonce(context.db);
  const nextNonce =
    maxReservedNonce == null
      ? chainPendingNonce
      : Math.max(chainPendingNonce, maxReservedNonce + 1);

  upsertSenderNonceState(context.db, {
    sender: account.address,
    nextNonce,
    lastKnownChainPendingNonce: chainPendingNonce,
    updatedAt: context.now(),
  });
  logQueue("reconciled_sender_nonce", {
    sender: account.address,
    chainPendingNonce,
    maxReservedNonce,
    nextNonce,
  });
}

export function startSubmissionQueueWorker(context: RelayerContext): void {
  if (context.submitWorker?.started && !context.submitWorker.stopped) {
    return;
  }

  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  const now = context.now();
  const workerId = `${process.pid}:${now}:${Math.random().toString(16).slice(2, 10)}`;
  const lease = acquireSubmitWorkerLease(context.db, {
    sender: account.address,
    workerId,
    now,
    expiresAt: now + WORKER_LEASE_TTL_SECONDS,
  });

  context.submitWorker = {
    started: true,
    stopped: false,
    workerId,
    leaseExpiresAt: lease.expiresAt,
    lastLeaseRenewedAt: lease.heartbeatAt,
  };

  void runSubmissionQueueWorker(context).catch((error) => {
    console.error("Submission queue worker crashed", error);
  });
}

export function stopSubmissionQueueWorker(context: RelayerContext): void {
  if (context.submitWorker) {
    context.submitWorker.stopped = true;
    const account = context.walletClient.account;
    if (account) {
      releaseSubmitWorkerLease(context.db, {
        sender: account.address,
        workerId: context.submitWorker.workerId,
      });
    }
  }
}

export function enqueueSimulatedQuote(
  context: RelayerContext,
  quoteId: string,
): void {
  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
  if (!bundle || !bundle.acceptedQuote) {
    return;
  }

  if (bundle.request.state === "simulating") {
    transitionRequestState(context.db, bundle.request, "queued");
  } else if (bundle.request.state !== "queued") {
    return;
  }

  enqueueSubmissionJob(context.db, {
    jobId: quoteId,
    sender: account.address,
    enqueuedAt: context.now(),
  });
}

export async function recoverIncompleteFlows(context: RelayerContext): Promise<void> {
  // Clear any lease left by a crashed previous instance so startSubmissionQueueWorker
  // can acquire it unconditionally. Safe here because recoverIncompleteFlows runs
  // before any worker is started.
  const senderAccount = context.walletClient.account;
  if (senderAccount) {
    clearStaleSubmitWorkerLease(context.db, senderAccount.address);
  }

  releaseOrphanedPairLocks(context.db);
  await reconcileSenderNonceState(context);

  for (const request of listRequestsByStates(context.db, ["simulating"])) {
    const bundle = getLatestBundleForRequest(context, request.id);
    if (!bundle) {
      continue;
    }

    const { runSimulationPipeline } = await import("./simulate.js");
    void runSimulationPipeline(context, bundle.firmQuote!.quoteId);
  }

  for (const request of listRequestsByStates(context.db, ["queued"])) {
    const bundle = getLatestBundleForRequest(context, request.id);
    if (!bundle) {
      continue;
    }

    if (bundle.latestTxAttempt) {
      await recoverSubmittedAttempt(context, bundle.firmQuote!.quoteId);
      continue;
    }

    enqueueSimulatedQuote(context, bundle.firmQuote!.quoteId);
  }

  for (const request of listRequestsByStates(context.db, ["submitting"])) {
    const bundle = getLatestBundleForRequest(context, request.id);
    if (!bundle) {
      continue;
    }

    if (bundle.latestTxAttempt) {
      await recoverSubmittedAttempt(context, bundle.firmQuote!.quoteId);
      continue;
    }

    forceRequestState(context.db, request.id, "queued");
    enqueueSimulatedQuote(context, bundle.firmQuote!.quoteId);
  }

  for (const request of listRequestsByStates(context.db, ["submitted"])) {
    const bundle = getLatestBundleForRequest(context, request.id);
    if (!bundle) {
      continue;
    }

    if (bundle.latestTxAttempt && bundle.latestTxAttempt.submittedAt == null) {
      await recoverSubmittedAttempt(context, bundle.firmQuote!.quoteId);
      continue;
    }

    if (findSubmissionJobById(context.db, bundle.firmQuote!.quoteId)) {
      markSubmissionJobDone(context.db, bundle.firmQuote!.quoteId, context.now());
    }
    startSettlementWatcher(context, bundle.firmQuote!.quoteId);
  }

  for (const handoff of listMarketplaceHandoffsByStatuses(context.db, ["submitting"])) {
    const latestAttempt = getLatestTxAttemptByJobId(context.db, handoff.id);
    if (latestAttempt) {
      if (latestAttempt.submittedAt == null) {
        await recoverMarketplaceSubmittedAttempt(context, handoff.id);
        continue;
      }

      if (findSubmissionJobById(context.db, handoff.id)) {
        markSubmissionJobDone(context.db, handoff.id, context.now());
      }
      startSettlementWatcher(context, handoff.id, createMarketplaceWatchTarget(context, handoff.id));
      continue;
    }

    enqueueSubmissionJob(context.db, {
      jobId: handoff.id,
      source: "marketplace",
      sender: senderAccount!.address,
      enqueuedAt: context.now(),
    });
  }

  // Recover take-threads whose handoff failed but were not yet closed_lost
  // (e.g. crash between failHandoff and updateMarketplaceThreadStatus).
  for (const { thread, handoff } of queryFailedTakeThreads(context.db)) {
    try {
      if (thread.listingId && handoff.intentBJson) {
        const intentB = JSON.parse(handoff.intentBJson) as { intent: { minBuyAmount: string } };
        restoreListingQuantity(context.db, thread.listingId, intentB.intent.minBuyAmount, context.now());
      }
      updateMarketplaceThreadStatus(context.db, thread.id, "closed_lost");
    } catch {
      // Non-fatal: listing may be gone or thread transition already applied
    }
  }
}

async function runSubmissionQueueWorker(context: RelayerContext): Promise<void> {
  while (!context.submitWorker?.stopped) {
    try {
      renewSubmitWorkerLeaseIfNeeded(context);
      const recovered = await processRecoverableSubmission(context);
      const processed = recovered || (await processNextSubmissionJob(context));
      if (!processed) {
        await sleep(SUBMISSION_QUEUE_IDLE_MS);
      }
    } catch (error) {
      console.error("Submission queue iteration failed", error);
      await sleep(SUBMISSION_QUEUE_ERROR_MS);
    }
  }
}

async function processNextSubmissionJob(context: RelayerContext): Promise<boolean> {
  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  if (!workerOwnsLease(context, account.address)) {
    if (context.submitWorker) {
      context.submitWorker.stopped = true;
    }
    throw new Error("Submit worker no longer owns the lease — stopping");
  }

  const job = claimOldestSubmissionJob(context.db, {
    sender: account.address,
    claimedAt: context.now(),
  });
  if (!job) {
    return false;
  }

  if (job.source === "marketplace") {
    await processMarketplaceSubmissionJob(context, job.jobId);
  } else {
    await processClaimedSubmissionJob(context, job.jobId);
  }
  return true;
}

async function processClaimedSubmissionJob(
  context: RelayerContext,
  jobId: string,
): Promise<void> {
  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  const bundle = getQuoteBundleByQuoteId(context.db, jobId);
  if (!bundle || !bundle.acceptedQuote) {
    markSubmissionJobDone(context.db, jobId, context.now());
    return;
  }

  if (bundle.latestTxAttempt) {
    logQueue("recover_existing_attempt", {
      jobId,
      requestState: bundle.request.state,
      attemptId: bundle.latestTxAttempt.id,
      senderNonce: bundle.latestTxAttempt.senderNonce,
      txHash: bundle.latestTxAttempt.txHash,
      submittedAt: bundle.latestTxAttempt.submittedAt ?? null,
    });
    await recoverSubmittedAttempt(context, jobId);
    return;
  }

  if (bundle.request.state === "submitted") {
    logQueue("resume_watcher_for_submitted_request", { jobId });
    markSubmissionJobDone(context.db, jobId, context.now());
    startSettlementWatcher(context, jobId);
    return;
  }

  if (
    bundle.request.state === "failed" ||
    bundle.request.state === "settled" ||
    bundle.request.state === "expired"
  ) {
    markSubmissionJobDone(context.db, jobId, context.now());
    return;
  }

  if (bundle.request.state !== "queued") {
    return;
  }

  const submitArgs = buildSubmitSettlementArgs(bundle);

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
    const params = await prepareRawSettlementTransaction(
      context,
      submitArgs,
      reservedNonce,
    );
    const signed = await signRawSettlementTransaction(context, params);
    const attempt = insertTxAttempt(context.db, {
      jobId,
      senderNonce: reservedNonce,
      calldata: params.data,
      txHash: signed.txHash,
      gasLimit: params.gasLimit,
      maxFeePerGas: params.maxFeePerGas,
      maxPriorityFeePerGas: params.maxPriorityFeePerGas,
      outcome: "pending",
    });
    const request = transitionRequestState(context.db, bundle.request, "submitting");

    try {
      await context.publicClient.sendRawTransaction({
        serializedTransaction: signed.signedTx,
      });
      updateTxAttempt(context.db, attempt.id, { submittedAt: context.now() });
      transitionRequestState(context.db, request, "submitted");
      markSubmissionJobDone(context.db, jobId, context.now());
      logQueue("submitted", {
        jobId,
        senderNonce: reservedNonce,
        txHash: signed.txHash,
      });

      if (context.config.RELAYER_FAULT_INJECTION === "after_submit_before_watcher") {
        const msg = `[fault-injection] exiting after_submit_before_watcher\n`;
        process.stdout.write(msg, () => { process.exit(0); });
        return;
      }

      startSettlementWatcher(context, jobId);
      return;
    } catch (error) {
      if (await tryRecoverBroadcast(context, jobId, attempt.id, signed.txHash, params)) {
        transitionRequestState(context.db, request, "submitted");
        markSubmissionJobDone(context.db, jobId, context.now());
        logQueue("recovered_ambiguous_broadcast", {
          jobId,
          senderNonce: reservedNonce,
          txHash: signed.txHash,
        });
        startSettlementWatcher(context, jobId);
        return;
      }

      console.error(
        `Queued submission broadcast remains ambiguous for job ${jobId}: ${errorMessage(
          error,
          "sendRawTransaction failed",
        )}`,
      );
      return;
    }
  } catch (error) {
    const refreshed = getQuoteBundleByQuoteId(context.db, jobId);
    if (refreshed?.latestTxAttempt) {
      return;
    }

    if (refreshed && refreshed.request.state === "queued") {
      appendFailure(context.db, {
        jobId,
        requestId: refreshed.request.requestId,
        failure: failure("simulation_failed", "Submission queue failed", false),
        occurredAt: context.now(),
        detail: errorMessage(error, "submission queue failed"),
      });
      transitionRequestState(context.db, refreshed.request, "failed");
      releasePairLockForQuoteId(context.db, jobId);
      markSubmissionJobDone(context.db, jobId, context.now());
    }
  }
}

async function processRecoverableSubmission(context: RelayerContext): Promise<boolean> {
  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  for (const request of listRequestsByStates(context.db, ["queued", "submitting", "submitted"])) {
    const bundle = getLatestBundleForRequest(context, request.id);
    if (!bundle) {
      continue;
    }

    if (bundle.latestTxAttempt) {
      if (
        bundle.request.state === "queued" ||
        bundle.request.state === "submitting" ||
        bundle.latestTxAttempt.submittedAt == null
      ) {
        logQueue("recover_pending_attempt", {
          jobId: bundle.firmQuote!.quoteId,
          requestState: bundle.request.state,
          attemptId: bundle.latestTxAttempt.id,
          senderNonce: bundle.latestTxAttempt.senderNonce,
          txHash: bundle.latestTxAttempt.txHash,
        });
        await recoverSubmittedAttempt(context, bundle.firmQuote!.quoteId);
        return true;
      }
      if (
        bundle.request.state === "submitted" &&
        bundle.latestTxAttempt.submittedAt != null &&
        !context.activeWatchers.has(bundle.firmQuote!.quoteId)
      ) {
        logQueue("restart_missing_watcher", {
          jobId: bundle.firmQuote!.quoteId,
          attemptId: bundle.latestTxAttempt.id,
          txHash: bundle.latestTxAttempt.txHash,
        });
        startSettlementWatcher(context, bundle.firmQuote!.quoteId);
        return true;
      }
      continue;
    }

    if (bundle.request.state === "submitting") {
      forceRequestState(context.db, bundle.request.id, "queued");
      enqueueSimulatedQuote(context, bundle.firmQuote!.quoteId);
      return true;
    }
  }

  for (const handoff of listMarketplaceHandoffsByStatuses(context.db, ["submitting"])) {
    const latestAttempt = getLatestTxAttemptByJobId(context.db, handoff.id);
    if (latestAttempt) {
      if (latestAttempt.submittedAt == null) {
        logQueue("recover_marketplace_attempt", {
          jobId: handoff.id,
          attemptId: latestAttempt.id,
          senderNonce: latestAttempt.senderNonce,
          txHash: latestAttempt.txHash,
        });
        await recoverMarketplaceSubmittedAttempt(context, handoff.id);
        return true;
      }

      if (!context.activeWatchers.has(handoff.id)) {
        logQueue("restart_marketplace_watcher", {
          jobId: handoff.id,
          attemptId: latestAttempt.id,
          txHash: latestAttempt.txHash,
        });
        startSettlementWatcher(context, handoff.id, createMarketplaceWatchTarget(context, handoff.id));
        return true;
      }
      continue;
    }

    const job = findSubmissionJobById(context.db, handoff.id);
    if (!job || job.status !== "queued") {
      logQueue("requeue_marketplace_submission", {
        jobId: handoff.id,
        jobStatus: job?.status ?? null,
      });
      enqueueSubmissionJob(context.db, {
        jobId: handoff.id,
        source: "marketplace",
        sender: account.address,
        enqueuedAt: context.now(),
      });
      return true;
    }
  }

  return false;
}

async function tryRecoverBroadcast(
  context: RelayerContext,
  jobId: string,
  attemptId: number,
  expectedTxHash: Hex,
  params: Awaited<ReturnType<typeof prepareRawSettlementTransaction>>,
): Promise<boolean> {
  try {
    const resent = await resendStoredAttempt(context, params);
    if (resent.txHash.toLowerCase() !== expectedTxHash.toLowerCase()) {
      throw new Error(`Recovered tx hash mismatch for job ${jobId}`);
    }

    updateTxAttempt(context.db, attemptId, { submittedAt: resent.submittedAt });
    return true;
  } catch {
    return false;
  }
}

async function recoverSubmittedAttempt(
  context: RelayerContext,
  jobId: string,
): Promise<void> {
  const bundle = getQuoteBundleByQuoteId(context.db, jobId);
  if (!bundle || !bundle.latestTxAttempt) {
    return;
  }

  const resent = await resendStoredAttempt(context, {
    to: bundle.request.settlementContract as `0x${string}`,
    data: bundle.latestTxAttempt.calldata as `0x${string}`,
    nonce: bundle.latestTxAttempt.senderNonce,
    gasLimit: BigInt(bundle.latestTxAttempt.gasLimit),
    maxFeePerGas: BigInt(bundle.latestTxAttempt.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(bundle.latestTxAttempt.maxPriorityFeePerGas),
  });

  if (resent.txHash.toLowerCase() !== bundle.latestTxAttempt.txHash.toLowerCase()) {
    throw new Error(`Recovered tx hash mismatch for job ${jobId}`);
  }

  logQueue("resent_stored_attempt", {
    jobId,
    requestState: bundle.request.state,
    attemptId: bundle.latestTxAttempt.id,
    senderNonce: bundle.latestTxAttempt.senderNonce,
    txHash: resent.txHash,
  });
  updateTxAttempt(context.db, bundle.latestTxAttempt.id, { submittedAt: resent.submittedAt });
  let request = bundle.request;
  if (request.state === "queued") {
    request = forceRequestState(context.db, request.id, "submitting");
  }
  if (request.state === "submitting") {
    transitionRequestState(context.db, request, "submitted");
  }
  if (findSubmissionJobById(context.db, jobId)) {
    markSubmissionJobDone(context.db, jobId, context.now());
  }
  startSettlementWatcher(context, jobId);
}

function getLatestBundleForRequest(context: RelayerContext, requestId: number) {
  return listQuoteBundlesForRequestIds(context.db, [requestId])[0] ?? null;
}

function renewSubmitWorkerLeaseIfNeeded(context: RelayerContext): void {
  const worker = context.submitWorker;
  const account = context.walletClient.account;
  if (!worker || !account) {
    return;
  }

  const now = context.now();
  if (now - worker.lastLeaseRenewedAt < WORKER_LEASE_RENEW_INTERVAL_SECONDS) {
    return;
  }

  try {
    const lease = renewSubmitWorkerLease(context.db, {
      sender: account.address,
      workerId: worker.workerId,
      now,
      expiresAt: now + WORKER_LEASE_TTL_SECONDS,
    });
    worker.lastLeaseRenewedAt = lease.heartbeatAt;
    worker.leaseExpiresAt = lease.expiresAt;
  } catch (error) {
    // Lease stolen or expired — stop immediately, do not process further jobs.
    worker.stopped = true;
    throw error;
  }
}

/** Returns true if this worker owns a non-expired lease for the given sender. */
function workerOwnsLease(context: RelayerContext, sender: string): boolean {
  const worker = context.submitWorker;
  if (!worker) {
    return false;
  }
  const lease = getSubmitWorkerLease(context.db, sender);
  if (!lease) {
    return false;
  }
  return lease.workerId === worker.workerId && lease.expiresAt > context.now();
}

function logQueue(event: string, detail?: Record<string, unknown>): void {
  const suffix = detail ? ` ${JSON.stringify(detail)}` : "";
  console.info(`[submission-queue] ${event}${suffix}`);
}
