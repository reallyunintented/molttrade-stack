import { and, asc, desc, eq, gt, inArray, lte, notInArray, or, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import type { AcceptedQuote, FirmQuote, RFQFailure, RFQRequest, SettlementReceipt } from "../../../api/src/schemas.js";
import { AcceptedQuoteSchema, FirmQuoteSchema, SettlementReceiptSchema } from "../../../api/src/schemas.js";

import type { InternalState } from "../state/transitions.js";
import { assertTransition as assertRFQTransition } from "../state/transitions.js";
import {
  assertMarketplaceHandoffTransition,
  assertMarketplaceListingTransition,
  assertMarketplaceOfferTransition,
  assertMarketplaceThreadTransition,
  isTerminalMarketplaceThreadState,
  type MarketplaceHandoffState,
  type MarketplaceListingState,
  type MarketplaceOfferState,
  type MarketplaceThreadState,
} from "../marketplace/transitions.js";
import { normalizeAddress, uuid } from "../utils.js";
import * as schema from "./schema.js";

export type RelayerDb = BetterSQLite3Database<typeof schema>;
export type RFQRequestRow = typeof schema.rfqRequests.$inferSelect;
export type FirmQuoteRow = typeof schema.firmQuotes.$inferSelect;
export type AcceptedQuoteRow = typeof schema.acceptedQuotes.$inferSelect;
export type TxAttemptRow = typeof schema.txAttempts.$inferSelect;
export type SenderNonceStateRow = typeof schema.senderNonceState.$inferSelect;
export type SubmissionJobRow = typeof schema.submissionJobs.$inferSelect;
export type SubmitWorkerLeaseRow = typeof schema.submitWorkerLeases.$inferSelect;
export type FailureRow = typeof schema.failures.$inferSelect;
export type SubmissionJobStatus = "queued" | "claimed" | "done";
export type MarketplaceListingRow = typeof schema.marketplaceListings.$inferSelect;
export type MarketplaceThreadRow = typeof schema.marketplaceThreads.$inferSelect;
export type MarketplaceMessageRow = typeof schema.marketplaceMessages.$inferSelect;
export type MarketplaceOfferRow = typeof schema.marketplaceOffers.$inferSelect;
export type MarketplaceHandoffRow = typeof schema.marketplaceHandoffs.$inferSelect;
export type MarketplaceHeartbeatRow = typeof schema.marketplaceHeartbeats.$inferSelect;
export type MarketplaceReputationEventRow = typeof schema.marketplaceReputationEvents.$inferSelect;
export type MarketplaceReputationSnapshotRow = typeof schema.marketplaceReputationSnapshots.$inferSelect;
export type MarketplaceVisibilityScope = "public" | "restricted" | "private";
export type MarketplacePresenceStatus = "online" | "idle" | "offline";
export type MarketplaceReputationEventType =
  | "thread_participated"
  | "thread_received"
  | "thread_responded"
  | "thread_cancelled"
  | "thread_expired"
  | "settlement_attempted"
  | "trade_settled";

export type MarketplacePriceMode =
  | { type: "negotiable" }
  | { type: "fixed_ratio"; ratio: string }
  | { type: "reference_bounded"; min: string; max: string }
  | { type: "reference_plus_spread"; reference: string; spreadBps: number };

export interface MarketplaceListingSearchFilters {
  requesterAddress?: string;
  ownerAddress?: string;
  direction?: "sell" | "buy";
  sellToken?: string;
  buyToken?: string;
  desiredSize?: string;
  statuses?: MarketplaceListingState[];
  visibilityScopes?: MarketplaceVisibilityScope[];
}

export interface MarketplaceReputationSnapshotData {
  address: string;
  settledTrades: number;
  attemptedSettlements: number;
  settlementSuccessRate: number;
  cancellationRate: number;
  responseRate: number;
  medianFirstResponseMs: number | null;
  lastActiveAt: number | null;
  settledVolumeUsd: string;
  typicalSizeBand: { min: string; max: string } | null;
  activePairs: string[];
  memberSince: number | null;
  updatedAt: number;
}

export interface QuoteBundle {
  request: RFQRequestRow;
  firmQuote: FirmQuoteRow | null;  // null in pending_quote state
  acceptedQuote: AcceptedQuoteRow | null;
  latestTxAttempt: TxAttemptRow | null;
  latestFailure: FailureRow | null;
}

export function insertRFQRequest(
  db: RelayerDb,
  request: RFQRequest,
  receivedAt: number,
  targetPeer: string,
): RFQRequestRow {
  const quoteId = uuid();
  const insertResult = db
    .insert(schema.rfqRequests)
    .values({
      chainId: request.chainId,
      settlementContract: normalizeAddress(request.settlementContract),
      requestId: request.requestId,
      agentOwner: normalizeAddress(request.agentOwner),
      sellToken: normalizeAddress(request.sellToken),
      sellAmount: request.sellAmount,
      buyToken: normalizeAddress(request.buyToken),
      minBuyAmount: request.minBuyAmount,
      expiresAt: request.expiresAt,
      createdAt: request.createdAt,
      requestSignature: request.requestSignature,
      receivedAt,
      state: "requested",
      quoteId,
      targetPeer: normalizeAddress(targetPeer),
    })
    .run();

  return db
    .select()
    .from(schema.rfqRequests)
    .where(eq(schema.rfqRequests.id, Number(insertResult.lastInsertRowid)))
    .get()!;
}

export function findRequestByQuoteId(
  db: RelayerDb,
  quoteId: string,
): RFQRequestRow | null {
  return (
    db
      .select()
      .from(schema.rfqRequests)
      .where(eq(schema.rfqRequests.quoteId, quoteId))
      .get() ?? null
  );
}

export function findPendingRFQs(
  db: RelayerDb,
  now: number,
): RFQRequestRow[] {
  return db
    .select()
    .from(schema.rfqRequests)
    .where(
      and(
        eq(schema.rfqRequests.state, "requested"),
        gt(schema.rfqRequests.expiresAt, now),
      ),
    )
    .orderBy(asc(schema.rfqRequests.receivedAt))
    .all();
}

export function findRequestByKey(
  db: RelayerDb,
  settlementContract: string,
  agentOwner: string,
  requestId: string,
): RFQRequestRow | undefined {
  return db
    .select()
    .from(schema.rfqRequests)
    .where(
      and(
        eq(schema.rfqRequests.settlementContract, normalizeAddress(settlementContract)),
        eq(schema.rfqRequests.agentOwner, normalizeAddress(agentOwner)),
        eq(schema.rfqRequests.requestId, requestId),
      ),
    )
    .get();
}

export function findSelectedFirmQuoteByRequestDbId(
  db: RelayerDb,
  rfqRequestId: number,
): FirmQuoteRow | undefined {
  return db
    .select()
    .from(schema.firmQuotes)
    .where(
      and(eq(schema.firmQuotes.rfqRequestId, rfqRequestId), eq(schema.firmQuotes.selected, true)),
    )
    .get();
}

export function insertFirmQuote(
  db: RelayerDb,
  args: {
    rfqRequestId: number;
    firmQuote: FirmQuote;
    receivedAt: number;
  },
): FirmQuoteRow {
  const insertResult = db
    .insert(schema.firmQuotes)
    .values({
      rfqRequestId: args.rfqRequestId,
      quoteId: args.firmQuote.quoteId,
      requestId: args.firmQuote.requestId,
      mmOwner: normalizeAddress(args.firmQuote.mmOwner),
      mmSignedIntentJson: JSON.stringify(args.firmQuote.mmSignedIntent),
      buyAmount: args.firmQuote.mmSignedIntent.intent.sellAmount,
      mmDeadline: args.firmQuote.mmSignedIntent.intent.deadline,
      mmPolicyNonce: args.firmQuote.mmSignedIntent.intent.policyNonce,
      mmSettlementNonce: args.firmQuote.mmSignedIntent.intent.nonce,
      receivedAt: args.receivedAt,
      selected: true,
    })
    .run();

  return db
    .select()
    .from(schema.firmQuotes)
    .where(eq(schema.firmQuotes.id, Number(insertResult.lastInsertRowid)))
    .get()!;
}

export function insertAcceptedQuote(
  db: RelayerDb,
  args: {
    acceptedQuote: AcceptedQuote;
    snapshots: {
      activeAgent: string;
      policyNonce: bigint;
      settlementNonce: bigint;
    };
    acceptedAt: number;
  },
): AcceptedQuoteRow {
  const insertResult = db
    .insert(schema.acceptedQuotes)
    .values({
      quoteId: args.acceptedQuote.quoteId,
      agentSignedIntentJson: JSON.stringify(args.acceptedQuote.agentSignedIntent),
      agentIntentDeadline: args.acceptedQuote.agentSignedIntent.intent.deadline,
      agentPolicyNonce: args.acceptedQuote.agentSignedIntent.intent.policyNonce,
      agentSettlementNonce: args.acceptedQuote.agentSignedIntent.intent.nonce,
      acceptedAt: args.acceptedAt,
      snapshotActiveAgent: normalizeAddress(args.snapshots.activeAgent),
      snapshotPolicyNonce: args.snapshots.policyNonce.toString(),
      snapshotSettlementNonce: args.snapshots.settlementNonce.toString(),
    })
    .run();

  return db
    .select()
    .from(schema.acceptedQuotes)
    .where(eq(schema.acceptedQuotes.id, Number(insertResult.lastInsertRowid)))
    .get()!;
}

export function insertTxAttempt(
  db: RelayerDb,
  args: {
    jobId: string;
    source?: "rfq" | "marketplace";
    senderNonce: number;
    calldata: string;
    txHash: string;
    gasLimit: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    submittedAt?: number;
    outcome?: string;
    receiptJson?: string | null;
  },
): TxAttemptRow {
  const insertResult = db
    .insert(schema.txAttempts)
    .values({
      jobId: args.jobId,
      source: args.source ?? "rfq",
      senderNonce: args.senderNonce,
      calldata: args.calldata,
      txHash: args.txHash,
      gasLimit: args.gasLimit.toString(),
      maxFeePerGas: args.maxFeePerGas.toString(),
      maxPriorityFeePerGas: args.maxPriorityFeePerGas.toString(),
      submittedAt: args.submittedAt,
      outcome: args.outcome ?? "pending",
      receiptJson: args.receiptJson ?? null,
    })
    .run();

  return db
    .select()
    .from(schema.txAttempts)
    .where(eq(schema.txAttempts.id, Number(insertResult.lastInsertRowid)))
    .get()!;
}

export function updateTxAttempt(
  db: RelayerDb,
  id: number,
  patch: Partial<Pick<TxAttemptRow, "submittedAt" | "outcome" | "receiptJson">>,
): TxAttemptRow {
  db.update(schema.txAttempts).set(patch).where(eq(schema.txAttempts.id, id)).run();
  return db.select().from(schema.txAttempts).where(eq(schema.txAttempts.id, id)).get()!;
}

export function getLatestTxAttemptByJobId(
  db: RelayerDb,
  jobId: string,
): TxAttemptRow | null {
  return (
    db
      .select()
      .from(schema.txAttempts)
      .where(eq(schema.txAttempts.jobId, jobId))
      .orderBy(desc(schema.txAttempts.id))
      .get() ?? null
  );
}

export function getMaxReservedSenderNonce(db: RelayerDb): number | null {
  const rfqRow = db
    .select({
      maxSenderNonce: sql<number | null>`max(${schema.txAttempts.senderNonce})`,
    })
    .from(schema.txAttempts)
    .innerJoin(schema.rfqRequests, eq(schema.txAttempts.jobId, schema.rfqRequests.quoteId))
    .where(inArray(schema.rfqRequests.state, ["queued", "submitting", "submitted"]))
    .get();

  const marketplaceRow = db
    .select({
      maxSenderNonce: sql<number | null>`max(${schema.txAttempts.senderNonce})`,
    })
    .from(schema.txAttempts)
    .innerJoin(schema.marketplaceHandoffs, eq(schema.txAttempts.jobId, schema.marketplaceHandoffs.id))
    .where(eq(schema.marketplaceHandoffs.status, "submitting"))
    .get();

  const maxSenderNonce = [rfqRow?.maxSenderNonce ?? null, marketplaceRow?.maxSenderNonce ?? null]
    .filter((value): value is number => typeof value === "number")
    .sort((a, b) => b - a)[0];

  return maxSenderNonce ?? null;
}

export function findSenderNonceState(
  db: RelayerDb,
  sender: string,
): SenderNonceStateRow | undefined {
  return db
    .select()
    .from(schema.senderNonceState)
    .where(eq(schema.senderNonceState.sender, normalizeAddress(sender)))
    .get();
}

export function upsertSenderNonceState(
  db: RelayerDb,
  args: {
    sender: string;
    nextNonce: number;
    lastKnownChainPendingNonce: number;
    updatedAt: number;
  },
): SenderNonceStateRow {
  const sender = normalizeAddress(args.sender);
  db.insert(schema.senderNonceState)
    .values({
      sender,
      nextNonce: args.nextNonce,
      lastKnownChainPendingNonce: args.lastKnownChainPendingNonce,
      updatedAt: args.updatedAt,
    })
    .onConflictDoUpdate({
      target: schema.senderNonceState.sender,
      set: {
        nextNonce: args.nextNonce,
        lastKnownChainPendingNonce: args.lastKnownChainPendingNonce,
        updatedAt: args.updatedAt,
      },
    })
    .run();

  return db
    .select()
    .from(schema.senderNonceState)
    .where(eq(schema.senderNonceState.sender, sender))
    .get()!;
}

export function reserveNextSenderNonce(
  db: RelayerDb,
  args: {
    sender: string;
    chainPendingNonce: number;
    updatedAt: number;
  },
): { reservedNonce: number; state: SenderNonceStateRow } {
  const sender = normalizeAddress(args.sender);

  return db.transaction((tx) => {
    const current =
      tx
        .select()
        .from(schema.senderNonceState)
        .where(eq(schema.senderNonceState.sender, sender))
        .get() ?? null;

    const reservedNonce = Math.max(current?.nextNonce ?? args.chainPendingNonce, args.chainPendingNonce);
    const nextNonce = reservedNonce + 1;
    const lastKnownChainPendingNonce = Math.max(
      current?.lastKnownChainPendingNonce ?? args.chainPendingNonce,
      args.chainPendingNonce,
    );

    tx.insert(schema.senderNonceState)
      .values({
        sender,
        nextNonce,
        lastKnownChainPendingNonce,
        updatedAt: args.updatedAt,
      })
      .onConflictDoUpdate({
        target: schema.senderNonceState.sender,
        set: {
          nextNonce,
          lastKnownChainPendingNonce,
          updatedAt: args.updatedAt,
        },
      })
      .run();

    return {
      reservedNonce,
      state: tx
        .select()
        .from(schema.senderNonceState)
        .where(eq(schema.senderNonceState.sender, sender))
        .get()!,
    };
  });
}

export function enqueueSubmissionJob(
  db: RelayerDb,
  args: {
    jobId: string;
    source?: "rfq" | "marketplace";
    sender: string;
    enqueuedAt: number;
  },
): SubmissionJobRow {
  const sender = normalizeAddress(args.sender);
  db.insert(schema.submissionJobs)
    .values({
      jobId: args.jobId,
      source: args.source ?? "rfq",
      sender,
      status: "queued",
      enqueuedAt: args.enqueuedAt,
      claimedAt: null,
      completedAt: null,
    })
    .onConflictDoUpdate({
      target: schema.submissionJobs.jobId,
      set: {
        sender,
        status: "queued",
        enqueuedAt: args.enqueuedAt,
        claimedAt: null,
        completedAt: null,
      },
    })
    .run();

  return db
    .select()
    .from(schema.submissionJobs)
    .where(eq(schema.submissionJobs.jobId, args.jobId))
    .get()!;
}

export function findSubmissionJobById(
  db: RelayerDb,
  jobId: string,
): SubmissionJobRow | undefined {
  return db
    .select()
    .from(schema.submissionJobs)
    .where(eq(schema.submissionJobs.jobId, jobId))
    .get();
}

export function claimOldestSubmissionJob(
  db: RelayerDb,
  args: {
    sender: string;
    claimedAt: number;
  },
): SubmissionJobRow | null {
  const sender = normalizeAddress(args.sender);

  return db.transaction((tx) => {
    const candidate =
      tx
        .select()
        .from(schema.submissionJobs)
        .where(
          and(
            eq(schema.submissionJobs.sender, sender),
            eq(schema.submissionJobs.status, "queued"),
          ),
        )
        .orderBy(asc(schema.submissionJobs.enqueuedAt), asc(schema.submissionJobs.jobId))
        .get() ?? null;

    if (!candidate) {
      return null;
    }

    const result = tx
      .update(schema.submissionJobs)
      .set({
        status: "claimed",
        claimedAt: args.claimedAt,
        completedAt: null,
      })
      .where(
        and(
          eq(schema.submissionJobs.jobId, candidate.jobId),
          eq(schema.submissionJobs.status, "queued"),
        ),
      )
      .run();

    if (result.changes === 0) {
      return null;
    }

    return tx
      .select()
      .from(schema.submissionJobs)
      .where(eq(schema.submissionJobs.jobId, candidate.jobId))
      .get()!;
  });
}

export function listSubmissionJobsByStatuses(
  db: RelayerDb,
  statuses: SubmissionJobStatus[],
): SubmissionJobRow[] {
  if (statuses.length === 0) {
    return [];
  }

  return db
    .select()
    .from(schema.submissionJobs)
    .where(inArray(schema.submissionJobs.status, statuses))
    .orderBy(asc(schema.submissionJobs.enqueuedAt), asc(schema.submissionJobs.jobId))
    .all();
}

export function markSubmissionJobQueued(
  db: RelayerDb,
  jobId: string,
  enqueuedAt: number,
): SubmissionJobRow {
  db.update(schema.submissionJobs)
    .set({
      status: "queued",
      enqueuedAt,
      claimedAt: null,
      completedAt: null,
    })
    .where(eq(schema.submissionJobs.jobId, jobId))
    .run();

  return db
    .select()
    .from(schema.submissionJobs)
    .where(eq(schema.submissionJobs.jobId, jobId))
    .get()!;
}

export function markSubmissionJobDone(
  db: RelayerDb,
  jobId: string,
  completedAt: number,
): SubmissionJobRow {
  db.update(schema.submissionJobs)
    .set({
      status: "done",
      completedAt,
    })
    .where(eq(schema.submissionJobs.jobId, jobId))
    .run();

  return db
    .select()
    .from(schema.submissionJobs)
    .where(eq(schema.submissionJobs.jobId, jobId))
    .get()!;
}

export function acquireSubmitWorkerLease(
  db: RelayerDb,
  args: {
    sender: string;
    workerId: string;
    now: number;
    expiresAt: number;
  },
): SubmitWorkerLeaseRow {
  const sender = normalizeAddress(args.sender);

  return db.transaction((tx) => {
    const current =
      tx
        .select()
        .from(schema.submitWorkerLeases)
        .where(eq(schema.submitWorkerLeases.sender, sender))
        .get() ?? null;

    if (!current) {
      tx.insert(schema.submitWorkerLeases)
        .values({
          sender,
          workerId: args.workerId,
          acquiredAt: args.now,
          heartbeatAt: args.now,
          expiresAt: args.expiresAt,
        })
        .run();

      return tx
        .select()
        .from(schema.submitWorkerLeases)
        .where(eq(schema.submitWorkerLeases.sender, sender))
        .get()!;
    }

    if (current.workerId !== args.workerId && current.expiresAt > args.now) {
      throw new Error(
        `Submit worker lease already held for sender ${sender} by ${current.workerId} until ${current.expiresAt}`,
      );
    }

    const acquiredAt = current.workerId === args.workerId ? current.acquiredAt : args.now;
    tx.update(schema.submitWorkerLeases)
      .set({
        workerId: args.workerId,
        acquiredAt,
        heartbeatAt: args.now,
        expiresAt: args.expiresAt,
      })
      .where(eq(schema.submitWorkerLeases.sender, sender))
      .run();

    return tx
      .select()
      .from(schema.submitWorkerLeases)
      .where(eq(schema.submitWorkerLeases.sender, sender))
      .get()!;
  });
}

export function renewSubmitWorkerLease(
  db: RelayerDb,
  args: {
    sender: string;
    workerId: string;
    now: number;
    expiresAt: number;
  },
): SubmitWorkerLeaseRow {
  const sender = normalizeAddress(args.sender);
  const result = db
    .update(schema.submitWorkerLeases)
    .set({
      heartbeatAt: args.now,
      expiresAt: args.expiresAt,
    })
    .where(
      and(
        eq(schema.submitWorkerLeases.sender, sender),
        eq(schema.submitWorkerLeases.workerId, args.workerId),
      ),
    )
    .run();

  if (result.changes === 0) {
    throw new Error(`Submit worker lease lost for sender ${sender}`);
  }

  return db
    .select()
    .from(schema.submitWorkerLeases)
    .where(eq(schema.submitWorkerLeases.sender, sender))
    .get()!;
}

// ── Peer pair locks ────────────────────────────────────────────────────────
// One active trade per unordered peer pair. The lock is acquired atomically
// before the MM is contacted (direct-peer trades) or immediately after the MM
// responds (generic-MM trades), and is released when the trade reaches a
// terminal state or on pre-quote failure.

function canonicalPairKey(ownerA: string, ownerB: string): string {
  const a = normalizeAddress(ownerA);
  const b = normalizeAddress(ownerB);
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export type PairLockRow = typeof schema.pairLocks.$inferSelect;

/**
 * Attempt to acquire the pair lock. Returns true if the lock was acquired,
 * false if it is already held by another in-flight trade.
 */
export function tryAcquirePairLock(
  db: RelayerDb,
  ownerA: string,
  ownerB: string,
  acquiredAt: number,
): boolean {
  const result = db
    .insert(schema.pairLocks)
    .values({
      pairKey: canonicalPairKey(ownerA, ownerB),
      agentOwner: normalizeAddress(ownerA),
      mmOwner: normalizeAddress(ownerB),
      acquiredAt,
    })
    .onConflictDoNothing()
    .run();
  return result.changes === 1;
}

/** Read the pair lock for a given pair, or null if not held. */
export function getPairLock(db: RelayerDb, ownerA: string, ownerB: string): PairLockRow | null {
  return (
    db
      .select()
      .from(schema.pairLocks)
      .where(eq(schema.pairLocks.pairKey, canonicalPairKey(ownerA, ownerB)))
      .get() ?? null
  );
}

/** Release the pair lock. Idempotent — safe to call even if not held. */
export function releasePairLock(db: RelayerDb, ownerA: string, ownerB: string): void {
  db.delete(schema.pairLocks)
    .where(eq(schema.pairLocks.pairKey, canonicalPairKey(ownerA, ownerB)))
    .run();
}

/**
 * Convenience wrapper: look up agentOwner + mmOwner from a quoteId, then
 * release the lock. Used at terminal state transition sites in simulate/watcher/queue.
 */
export function releasePairLockForQuoteId(db: RelayerDb, quoteId: string): void {
  const bundle = getQuoteBundleByQuoteId(db, quoteId);
  if (!bundle || !bundle.firmQuote) {
    return;
  }
  releasePairLock(db, bundle.request.agentOwner, bundle.firmQuote.mmOwner);
}

/**
 * Remove pair locks for which no non-terminal firm quote exists. Called at
 * startup to clean up locks orphaned by a crash between lock acquisition and
 * firm-quote insertion.
 */
export function releaseOrphanedPairLocks(db: RelayerDb): void {
  const TERMINAL_STATES = ["settled", "failed", "expired"];
  const locks = db.select().from(schema.pairLocks).all();

  for (const lock of locks) {
    const activeQuote = db
      .select({ id: schema.firmQuotes.id })
      .from(schema.firmQuotes)
      .innerJoin(schema.rfqRequests, eq(schema.firmQuotes.rfqRequestId, schema.rfqRequests.id))
      .where(
        and(
          eq(schema.firmQuotes.selected, true),
          notInArray(schema.rfqRequests.state, TERMINAL_STATES),
          or(
            and(
              eq(schema.rfqRequests.agentOwner, normalizeAddress(lock.agentOwner)),
              eq(schema.firmQuotes.mmOwner, normalizeAddress(lock.mmOwner)),
            ),
            and(
              eq(schema.rfqRequests.agentOwner, normalizeAddress(lock.mmOwner)),
              eq(schema.firmQuotes.mmOwner, normalizeAddress(lock.agentOwner)),
            ),
          ),
        ),
      )
      .get();

    if (!activeQuote) {
      releasePairLock(db, lock.agentOwner, lock.mmOwner);
    }
  }
}

export function getSubmitWorkerLease(
  db: RelayerDb,
  sender: string,
): SubmitWorkerLeaseRow | null {
  return (
    db
      .select()
      .from(schema.submitWorkerLeases)
      .where(eq(schema.submitWorkerLeases.sender, normalizeAddress(sender)))
      .get() ?? null
  );
}

/**
 * Unconditionally removes any submit-worker lease for the given sender.
 * Called at startup (before startSubmissionQueueWorker) to reclaim a lease
 * left by a crashed previous instance. Safe because recoverIncompleteFlows
 * runs before any worker is started.
 */
export function clearStaleSubmitWorkerLease(db: RelayerDb, sender: string): void {
  db.delete(schema.submitWorkerLeases)
    .where(eq(schema.submitWorkerLeases.sender, normalizeAddress(sender)))
    .run();
}

export function releaseSubmitWorkerLease(
  db: RelayerDb,
  args: {
    sender: string;
    workerId: string;
  },
): void {
  db.delete(schema.submitWorkerLeases)
    .where(
      and(
        eq(schema.submitWorkerLeases.sender, normalizeAddress(args.sender)),
        eq(schema.submitWorkerLeases.workerId, args.workerId),
      ),
    )
    .run();
}

export function appendFailure(
  db: RelayerDb,
  args: {
    jobId?: string | null;
    requestId?: string | null;
    failure: RFQFailure;
    occurredAt: number;
    detail?: string | null;
  },
): FailureRow {
  const insertResult = db
    .insert(schema.failures)
    .values({
      jobId: args.jobId ?? null,
      requestId: args.requestId ?? null,
      reason: args.failure.code,
      detail: args.detail ?? args.failure.message,
      retryable: args.failure.retryable,
      occurredAt: args.occurredAt,
    })
    .run();

  return db
    .select()
    .from(schema.failures)
    .where(eq(schema.failures.id, Number(insertResult.lastInsertRowid)))
    .get()!;
}

export function transitionRequestState(
  db: RelayerDb,
  request: RFQRequestRow,
  to: InternalState,
): RFQRequestRow {
  assertRFQTransition(request.state as InternalState, to);
  db.update(schema.rfqRequests).set({ state: to }).where(eq(schema.rfqRequests.id, request.id)).run();
  return db.select().from(schema.rfqRequests).where(eq(schema.rfqRequests.id, request.id)).get()!;
}

export function forceRequestState(
  db: RelayerDb,
  requestId: number,
  to: InternalState,
): RFQRequestRow {
  db.update(schema.rfqRequests).set({ state: to }).where(eq(schema.rfqRequests.id, requestId)).run();
  return db.select().from(schema.rfqRequests).where(eq(schema.rfqRequests.id, requestId)).get()!;
}

export function getQuoteBundleByQuoteId(db: RelayerDb, quoteId: string): QuoteBundle | null {
  // Try firm_quotes first (post-quote states)
  const firmQuote = db
    .select()
    .from(schema.firmQuotes)
    .where(eq(schema.firmQuotes.quoteId, quoteId))
    .get() ?? null;

  if (firmQuote) {
    const request = db
      .select()
      .from(schema.rfqRequests)
      .where(eq(schema.rfqRequests.id, firmQuote.rfqRequestId))
      .get();

    if (!request) {
      return null;
    }

    const acceptedQuote = db
      .select()
      .from(schema.acceptedQuotes)
      .where(eq(schema.acceptedQuotes.quoteId, quoteId))
      .get() ?? null;

    const latestTxAttempt =
      db
        .select()
        .from(schema.txAttempts)
        .where(eq(schema.txAttempts.jobId, quoteId))
        .orderBy(desc(schema.txAttempts.id))
        .get() ?? null;

    const latestFailure =
      db
        .select()
        .from(schema.failures)
        .where(eq(schema.failures.jobId, quoteId))
        .orderBy(desc(schema.failures.id))
        .get() ?? null;

    return { request, firmQuote, acceptedQuote, latestTxAttempt, latestFailure };
  }

  // Fall back: pre-quote state — look up by rfq_requests.quoteId
  const request = findRequestByQuoteId(db, quoteId);
  if (!request) {
    return null;
  }

  return {
    request,
    firmQuote: null,
    acceptedQuote: null,
    latestTxAttempt: null,
    latestFailure: null,
  };
}

export function listRequestsByStates(
  db: RelayerDb,
  states: InternalState[],
): RFQRequestRow[] {
  if (states.length === 0) {
    return [];
  }

  return db.select().from(schema.rfqRequests).where(inArray(schema.rfqRequests.state, states)).all();
}

export function listQuoteBundlesForRequestIds(
  db: RelayerDb,
  requestIds: number[],
): QuoteBundle[] {
  return requestIds
    .map((requestId) => {
      const firmQuote = db
        .select()
        .from(schema.firmQuotes)
        .where(eq(schema.firmQuotes.rfqRequestId, requestId))
        .orderBy(desc(schema.firmQuotes.id))
        .get();

      if (!firmQuote) {
        return null;
      }

      return getQuoteBundleByQuoteId(db, firmQuote.quoteId);
    })
    .filter((bundle): bundle is QuoteBundle => bundle !== null);
}

export function buildFirmQuote(row: FirmQuoteRow, request: RFQRequestRow): FirmQuote {
  return FirmQuoteSchema.parse({
    quoteId: row.quoteId,
    requestId: row.requestId,
    mmOwner: row.mmOwner,
    mmSignedIntent: JSON.parse(row.mmSignedIntentJson),
    expiresAt: request.expiresAt,
  });
}

export function parseAcceptedQuoteRow(row: AcceptedQuoteRow): AcceptedQuote {
  return AcceptedQuoteSchema.parse({
    quoteId: row.quoteId,
    agentSignedIntent: JSON.parse(row.agentSignedIntentJson),
  });
}

export function parseSettlementReceipt(json: string): SettlementReceipt {
  return SettlementReceiptSchema.parse(JSON.parse(json));
}

function normalizeOptionalAddress(address?: string | null): string | null {
  return address ? normalizeAddress(address) : null;
}

function normalizeAddressList(addresses?: string[] | null): string | null {
  if (!addresses || addresses.length === 0) {
    return null;
  }

  const unique = Array.from(new Set(addresses.map((address) => normalizeAddress(address)))).sort();
  return JSON.stringify(unique);
}

function parseAddressList(json: string | null): string[] {
  if (!json) {
    return [];
  }

  const parsed = JSON.parse(json) as unknown;
  if (!Array.isArray(parsed)) {
    return [];
  }

  return parsed
    .filter((value): value is string => typeof value === "string")
    .map((value) => normalizeAddress(value));
}

function parseMarketplaceSnapshot(
  row: MarketplaceReputationSnapshotRow,
): MarketplaceReputationSnapshotData {
  return JSON.parse(row.snapshotJson) as MarketplaceReputationSnapshotData;
}

function listingQuantityToken(row: MarketplaceListingRow): string {
  return row.direction === "sell" ? row.sellToken : row.buyToken;
}

function offerQuantityAgainstListing(
  listing: MarketplaceListingRow,
  offer: MarketplaceOfferRow,
): bigint | null {
  const quantityToken = normalizeAddress(listingQuantityToken(listing));
  if (normalizeAddress(offer.sellToken) === quantityToken) {
    return BigInt(offer.sellAmount);
  }
  if (normalizeAddress(offer.buyToken) === quantityToken) {
    return BigInt(offer.minBuyAmount);
  }
  return null;
}

function nowSecondsFallback(updatedAt?: number): number {
  return updatedAt ?? Math.floor(Date.now() / 1000);
}

function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Math.floor((sorted[mid - 1] + sorted[mid]) / 2);
  }
  return sorted[mid];
}

function typicalSizeBand(values: string[]): { min: string; max: string } | null {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1));
  const minIdx = Math.floor((sorted.length - 1) * 0.25);
  const maxIdx = Math.floor((sorted.length - 1) * 0.75);
  return {
    min: sorted[minIdx],
    max: sorted[maxIdx],
  };
}

export function insertMarketplaceListing(
  db: RelayerDb,
  listing: {
    id?: string;
    ownerAddress: string;
    agentAddress?: string | null;
    direction: "sell" | "buy";
    sellToken: string;
    buyToken: string;
    sizeMin: string;
    sizeMax: string;
    remainingQuantity?: string;
    priceMode: MarketplacePriceMode;
    note?: string | null;
    visibilityScope: MarketplaceVisibilityScope;
    allowedCounterparties?: string[] | null;
    settlementChain?: string;
    maxDeadlineSeconds: number;
    status?: MarketplaceListingState;
    expiresAt: number;
    createdAt: number;
    updatedAt?: number;
  },
): MarketplaceListingRow {
  const id = listing.id ?? uuid();
  db.insert(schema.marketplaceListings)
    .values({
      id,
      ownerAddress: normalizeAddress(listing.ownerAddress),
      agentAddress: normalizeOptionalAddress(listing.agentAddress),
      direction: listing.direction,
      sellToken: normalizeAddress(listing.sellToken),
      buyToken: normalizeAddress(listing.buyToken),
      sizeMin: listing.sizeMin,
      sizeMax: listing.sizeMax,
      remainingQuantity: listing.remainingQuantity ?? listing.sizeMax,
      priceModeJson: JSON.stringify(listing.priceMode),
      note: listing.note ?? null,
      visibilityScope: listing.visibilityScope,
      allowedCounterparties: normalizeAddressList(listing.allowedCounterparties),
      settlementChain: listing.settlementChain ?? "base",
      maxDeadlineSeconds: listing.maxDeadlineSeconds,
      status: listing.status ?? "active",
      expiresAt: listing.expiresAt,
      createdAt: listing.createdAt,
      updatedAt: nowSecondsFallback(listing.updatedAt ?? listing.createdAt),
    })
    .run();

  return db
    .select()
    .from(schema.marketplaceListings)
    .where(eq(schema.marketplaceListings.id, id))
    .get()!;
}

export function findMarketplaceListingById(
  db: RelayerDb,
  id: string,
): MarketplaceListingRow | null {
  return (
    db
      .select()
      .from(schema.marketplaceListings)
      .where(eq(schema.marketplaceListings.id, id))
      .get() ?? null
  );
}

export function searchMarketplaceListings(
  db: RelayerDb,
  filters: MarketplaceListingSearchFilters = {},
): MarketplaceListingRow[] {
  const requestedStatuses = filters.statuses ?? ["active"];
  let rows = db
    .select()
    .from(schema.marketplaceListings)
    .where(inArray(schema.marketplaceListings.status, requestedStatuses))
    .orderBy(desc(schema.marketplaceListings.updatedAt), desc(schema.marketplaceListings.createdAt))
    .all();

  if (filters.ownerAddress) {
    const owner = normalizeAddress(filters.ownerAddress);
    rows = rows.filter((row) => row.ownerAddress === owner);
  }

  if (filters.direction) {
    rows = rows.filter((row) => row.direction === filters.direction);
  }

  if (filters.sellToken) {
    const sellToken = normalizeAddress(filters.sellToken);
    rows = rows.filter((row) => row.sellToken === sellToken);
  }

  if (filters.buyToken) {
    const buyToken = normalizeAddress(filters.buyToken);
    rows = rows.filter((row) => row.buyToken === buyToken);
  }

  if (filters.visibilityScopes && filters.visibilityScopes.length > 0) {
    rows = rows.filter((row) => filters.visibilityScopes!.includes(row.visibilityScope as MarketplaceVisibilityScope));
  }

  const requester = filters.requesterAddress ? normalizeAddress(filters.requesterAddress) : null;
  rows = rows.filter((row) => {
    if (requester && row.ownerAddress === requester) {
      return true;
    }

    if (row.visibilityScope === "public") {
      return true;
    }

    if (!requester) {
      return false;
    }

    return parseAddressList(row.allowedCounterparties).includes(requester);
  });

  if (filters.desiredSize) {
    const desiredSize = BigInt(filters.desiredSize);
    rows = rows.filter((row) => {
      const min = BigInt(row.sizeMin);
      const max = BigInt(row.remainingQuantity);
      return desiredSize >= min && desiredSize <= max;
    });
  }

  return rows;
}

export function updateMarketplaceListingStatus(
  db: RelayerDb,
  id: string,
  status: MarketplaceListingState,
  updatedAt?: number,
): MarketplaceListingRow {
  const current = findMarketplaceListingById(db, id);
  if (!current) {
    throw new Error(`Marketplace listing not found: ${id}`);
  }

  assertMarketplaceListingTransition(current.status as MarketplaceListingState, status);
  db.update(schema.marketplaceListings)
    .set({
      status,
      updatedAt: nowSecondsFallback(updatedAt),
    })
    .where(eq(schema.marketplaceListings.id, id))
    .run();

  return findMarketplaceListingById(db, id)!;
}

export function reduceMarketplaceListingQuantity(
  db: RelayerDb,
  id: string,
  amount: string,
  updatedAt?: number,
): MarketplaceListingRow {
  return db.transaction((tx) => {
    const current =
      tx
        .select()
        .from(schema.marketplaceListings)
        .where(eq(schema.marketplaceListings.id, id))
        .get() ?? null;

    if (!current) {
      throw new Error(`Marketplace listing not found: ${id}`);
    }

    const remaining = BigInt(current.remainingQuantity);
    const reduction = BigInt(amount);
    if (reduction > remaining) {
      throw new Error(`Marketplace listing ${id} cannot be reduced below zero`);
    }

    const nextRemaining = (remaining - reduction).toString();
    const nextStatus = nextRemaining === "0" ? "filled" : (current.status as MarketplaceListingState);
    if (nextStatus !== current.status) {
      assertMarketplaceListingTransition(current.status as MarketplaceListingState, nextStatus);
    }

    tx.update(schema.marketplaceListings)
      .set({
        remainingQuantity: nextRemaining,
        status: nextStatus,
        updatedAt: nowSecondsFallback(updatedAt),
      })
      .where(eq(schema.marketplaceListings.id, id))
      .run();

    return tx
      .select()
      .from(schema.marketplaceListings)
      .where(eq(schema.marketplaceListings.id, id))
      .get()!;
  });
}

/**
 * Atomically reserve quantity on an active listing.
 * Returns the updated row, or null if the listing is not active,
 * does not exist, or has insufficient remaining quantity.
 */
export function reserveListingQuantity(
  db: RelayerDb,
  listingId: string,
  amount: string,
  updatedAt?: number,
): MarketplaceListingRow | null {
  return db.transaction((tx) => {
    const current =
      tx
        .select()
        .from(schema.marketplaceListings)
        .where(eq(schema.marketplaceListings.id, listingId))
        .get() ?? null;

    if (!current || current.status !== "active") {
      return null;
    }

    const remaining = BigInt(current.remainingQuantity);
    const reduction = BigInt(amount);
    if (reduction > remaining) {
      return null;
    }

    const nextRemaining = (remaining - reduction).toString();
    const nextStatus: MarketplaceListingState = nextRemaining === "0" ? "filled" : "active";

    tx.update(schema.marketplaceListings)
      .set({
        remainingQuantity: nextRemaining,
        status: nextStatus,
        updatedAt: nowSecondsFallback(updatedAt),
      })
      .where(eq(schema.marketplaceListings.id, listingId))
      .run();

    return tx
      .select()
      .from(schema.marketplaceListings)
      .where(eq(schema.marketplaceListings.id, listingId))
      .get()!;
  });
}

/**
 * Restore quantity that was previously reserved by a failed take.
 * Safe to call when the listing no longer exists or has been cancelled.
 */
export function restoreListingQuantity(
  db: RelayerDb,
  listingId: string,
  amount: string,
  updatedAt?: number,
): void {
  db.transaction((tx) => {
    const current =
      tx
        .select()
        .from(schema.marketplaceListings)
        .where(eq(schema.marketplaceListings.id, listingId))
        .get() ?? null;

    if (!current) return;
    // Only restore if listing is still in a state where quantity matters
    if (!["active", "filled"].includes(current.status)) return;

    const restored = (BigInt(current.remainingQuantity) + BigInt(amount)).toString();
    const nextStatus = restored !== "0" ? "active" : "filled";

    tx.update(schema.marketplaceListings)
      .set({
        remainingQuantity: restored,
        status: nextStatus,
        updatedAt: nowSecondsFallback(updatedAt),
      })
      .where(eq(schema.marketplaceListings.id, listingId))
      .run();
  });
}

/**
 * Find take-threads whose associated handoff is failed but the thread has not yet
 * been transitioned to closed_lost. Used by recoverIncompleteFlows to restore
 * listing quantity after a crash between failHandoff and closed_lost transition.
 */
export function queryFailedTakeThreads(
  db: RelayerDb,
): Array<{ thread: MarketplaceThreadRow; handoff: MarketplaceHandoffRow }> {
  const threads = db
    .select()
    .from(schema.marketplaceThreads)
    .where(
      and(
        eq(schema.marketplaceThreads.isTake, 1),
        notInArray(schema.marketplaceThreads.status, ["settled", "expired", "rejected", "closed_lost"]),
      ),
    )
    .all();

  const results: Array<{ thread: MarketplaceThreadRow; handoff: MarketplaceHandoffRow }> = [];
  for (const thread of threads) {
    const handoff = db
      .select()
      .from(schema.marketplaceHandoffs)
      .where(
        and(
          eq(schema.marketplaceHandoffs.threadId, thread.id),
          eq(schema.marketplaceHandoffs.status, "failed"),
        ),
      )
      .get() ?? null;
    if (handoff) {
      results.push({ thread, handoff });
    }
  }
  return results;
}

/**
 * Find take-threads whose handoff is stuck in a non-terminal, non-submitting state
 * beyond the thread's expiry deadline. Used by the sweeper to forcibly close orphaned
 * take-threads that were never submitted (e.g. awaiting_counterparty past deadline).
 */
export function queryStaleTakeHandoffs(
  db: RelayerDb,
  now: number,
): Array<{ thread: MarketplaceThreadRow; handoff: MarketplaceHandoffRow }> {
  const stuckStatuses: MarketplaceHandoffState[] = [
    "awaiting_signatures",
    "awaiting_counterparty",
    "ready",
    "simulating",
  ];

  const threads = db
    .select()
    .from(schema.marketplaceThreads)
    .where(
      and(
        eq(schema.marketplaceThreads.isTake, 1),
        notInArray(schema.marketplaceThreads.status, ["settled", "expired", "rejected", "closed_lost"]),
        lte(schema.marketplaceThreads.expiresAt, now),
      ),
    )
    .all();

  const results: Array<{ thread: MarketplaceThreadRow; handoff: MarketplaceHandoffRow }> = [];
  for (const thread of threads) {
    const handoff = db
      .select()
      .from(schema.marketplaceHandoffs)
      .where(
        and(
          eq(schema.marketplaceHandoffs.threadId, thread.id),
          inArray(schema.marketplaceHandoffs.status, stuckStatuses),
        ),
      )
      .get() ?? null;
    if (handoff) {
      results.push({ thread, handoff });
    }
  }
  return results;
}

export type MarketplaceFillRow = typeof schema.marketplaceFills.$inferSelect;

/**
 * Record a fill audit entry after a successful take.
 */
export function insertMarketplaceFill(
  db: RelayerDb,
  params: {
    listingId: string;
    threadId: string;
    takeAmount: string;
    unitPrice: string;
    takerAddress: string;
    createdAt: number;
  },
): MarketplaceFillRow {
  const id = uuid();
  db.insert(schema.marketplaceFills).values({ id, ...params }).run();
  return db
    .select()
    .from(schema.marketplaceFills)
    .where(eq(schema.marketplaceFills.id, id))
    .get()!;
}

/**
 * Query fill audit records for a listing.
 */
export function queryMarketplaceFills(
  db: RelayerDb,
  listingId: string,
): MarketplaceFillRow[] {
  return db
    .select()
    .from(schema.marketplaceFills)
    .where(eq(schema.marketplaceFills.listingId, listingId))
    .all();
}

/**
 * Query the passive order book for a token pair.
 * Returns only active fixed_ratio listings, split into asks and bids.
 * Asks = listings selling sellToken for buyToken.
 * Bids = listings selling buyToken for sellToken.
 */
export function queryMarketplaceBook(
  db: RelayerDb,
  params: { sellToken: string; buyToken: string },
): {
  asks: MarketplaceListingRow[];
  bids: MarketplaceListingRow[];
} {
  const sell = normalizeAddress(params.sellToken);
  const buy = normalizeAddress(params.buyToken);

  const askRows = db
    .select()
    .from(schema.marketplaceListings)
    .where(
      and(
        eq(schema.marketplaceListings.status, "active"),
        eq(schema.marketplaceListings.sellToken, sell),
        eq(schema.marketplaceListings.buyToken, buy),
      ),
    )
    .all()
    .filter((row) => {
      const pm = JSON.parse(row.priceModeJson) as MarketplacePriceMode;
      return pm.type === "fixed_ratio";
    });

  const bidRows = db
    .select()
    .from(schema.marketplaceListings)
    .where(
      and(
        eq(schema.marketplaceListings.status, "active"),
        eq(schema.marketplaceListings.sellToken, buy),
        eq(schema.marketplaceListings.buyToken, sell),
      ),
    )
    .all()
    .filter((row) => {
      const pm = JSON.parse(row.priceModeJson) as MarketplacePriceMode;
      return pm.type === "fixed_ratio";
    });

  return { asks: askRows, bids: bidRows };
}

export function expireStaleMarketplaceListings(
  db: RelayerDb,
  now: number,
): MarketplaceListingRow[] {
  const rows = db
    .select()
    .from(schema.marketplaceListings)
    .where(
      and(
        inArray(schema.marketplaceListings.status, ["active", "paused"]),
        lte(schema.marketplaceListings.expiresAt, now),
      ),
    )
    .all();

  for (const row of rows) {
    updateMarketplaceListingStatus(db, row.id, "expired", now);
  }

  return rows.map((row) => findMarketplaceListingById(db, row.id)!).filter(Boolean);
}

export function insertMarketplaceThread(
  db: RelayerDb,
  thread: {
    id?: string;
    listingId?: string | null;
    initiatorAddress: string;
    counterpartyAddress: string;
    status?: MarketplaceThreadState;
    isTake?: boolean;
    expiresAt: number;
    createdAt: number;
    updatedAt?: number;
  },
): MarketplaceThreadRow {
  const id = thread.id ?? uuid();
  db.insert(schema.marketplaceThreads)
    .values({
      id,
      listingId: thread.listingId ?? null,
      initiatorAddress: normalizeAddress(thread.initiatorAddress),
      counterpartyAddress: normalizeAddress(thread.counterpartyAddress),
      status: thread.status ?? "open",
      isTake: thread.isTake ? 1 : 0,
      expiresAt: thread.expiresAt,
      createdAt: thread.createdAt,
      updatedAt: nowSecondsFallback(thread.updatedAt ?? thread.createdAt),
    })
    .run();

  return db
    .select()
    .from(schema.marketplaceThreads)
    .where(eq(schema.marketplaceThreads.id, id))
    .get()!;
}

export function findMarketplaceThreadById(
  db: RelayerDb,
  id: string,
): MarketplaceThreadRow | null {
  return (
    db
      .select()
      .from(schema.marketplaceThreads)
      .where(eq(schema.marketplaceThreads.id, id))
      .get() ?? null
  );
}

export function findMarketplaceThreadsByListing(
  db: RelayerDb,
  listingId: string,
): MarketplaceThreadRow[] {
  return db
    .select()
    .from(schema.marketplaceThreads)
    .where(eq(schema.marketplaceThreads.listingId, listingId))
    .orderBy(desc(schema.marketplaceThreads.updatedAt), desc(schema.marketplaceThreads.createdAt))
    .all();
}

export function findMarketplaceThreadsByParticipant(
  db: RelayerDb,
  address: string,
  role: "initiator" | "counterparty" | "either" = "either",
): MarketplaceThreadRow[] {
  const normalized = normalizeAddress(address);
  const where =
    role === "initiator"
      ? eq(schema.marketplaceThreads.initiatorAddress, normalized)
      : role === "counterparty"
        ? eq(schema.marketplaceThreads.counterpartyAddress, normalized)
        : or(
            eq(schema.marketplaceThreads.initiatorAddress, normalized),
            eq(schema.marketplaceThreads.counterpartyAddress, normalized),
          )!;

  return db
    .select()
    .from(schema.marketplaceThreads)
    .where(where)
    .orderBy(desc(schema.marketplaceThreads.updatedAt), desc(schema.marketplaceThreads.createdAt))
    .all();
}

export function updateMarketplaceThreadStatus(
  db: RelayerDb,
  id: string,
  status: MarketplaceThreadState,
  updatedAt?: number,
): MarketplaceThreadRow {
  const current = findMarketplaceThreadById(db, id);
  if (!current) {
    throw new Error(`Marketplace thread not found: ${id}`);
  }

  assertMarketplaceThreadTransition(current.status as MarketplaceThreadState, status);
  db.update(schema.marketplaceThreads)
    .set({
      status,
      updatedAt: nowSecondsFallback(updatedAt),
    })
    .where(eq(schema.marketplaceThreads.id, id))
    .run();

  return findMarketplaceThreadById(db, id)!;
}

export function closeIncompatibleMarketplaceThreads(
  db: RelayerDb,
  listingId: string,
  updatedAt?: number,
): MarketplaceThreadRow[] {
  return db.transaction((tx) => {
    const listing =
      tx
        .select()
        .from(schema.marketplaceListings)
        .where(eq(schema.marketplaceListings.id, listingId))
        .get() ?? null;

    if (!listing) {
      throw new Error(`Marketplace listing not found: ${listingId}`);
    }

    const remaining = BigInt(listing.remainingQuantity);
    const threads = tx
      .select()
      .from(schema.marketplaceThreads)
      .where(eq(schema.marketplaceThreads.listingId, listingId))
      .all();

    const closed: MarketplaceThreadRow[] = [];
    for (const thread of threads) {
      const threadState = thread.status as MarketplaceThreadState;
      if (isTerminalMarketplaceThreadState(threadState)) {
        continue;
      }

      const activeOffer =
        tx
          .select()
          .from(schema.marketplaceOffers)
          .where(
            and(
              eq(schema.marketplaceOffers.threadId, thread.id),
              inArray(schema.marketplaceOffers.status, ["pending", "accepted"]),
            ),
          )
          .orderBy(desc(schema.marketplaceOffers.createdAt), desc(schema.marketplaceOffers.id))
          .get() ?? null;

      const shouldClose =
        remaining === 0n ||
        (activeOffer !== null && (() => {
          const needed = offerQuantityAgainstListing(listing, activeOffer);
          return needed === null || needed > remaining;
        })());

      if (!shouldClose) {
        continue;
      }

      assertMarketplaceThreadTransition(threadState, "closed_lost");
      tx.update(schema.marketplaceThreads)
        .set({
          status: "closed_lost",
          updatedAt: nowSecondsFallback(updatedAt),
        })
        .where(eq(schema.marketplaceThreads.id, thread.id))
        .run();

      if (activeOffer && activeOffer.status !== "expired") {
        assertMarketplaceOfferTransition(activeOffer.status as MarketplaceOfferState, "expired");
        tx.update(schema.marketplaceOffers)
          .set({ status: "expired" })
          .where(eq(schema.marketplaceOffers.id, activeOffer.id))
          .run();
      }

      const activeHandoffs = tx
        .select()
        .from(schema.marketplaceHandoffs)
        .where(
          and(
            eq(schema.marketplaceHandoffs.threadId, thread.id),
            notInArray(schema.marketplaceHandoffs.status, ["settled", "failed"]),
          ),
        )
        .all();

      for (const handoff of activeHandoffs) {
        assertMarketplaceHandoffTransition(handoff.status as MarketplaceHandoffState, "failed");
        tx.update(schema.marketplaceHandoffs)
          .set({
            status: "failed",
            failureReason: "listing_filled",
            updatedAt: nowSecondsFallback(updatedAt),
          })
          .where(eq(schema.marketplaceHandoffs.id, handoff.id))
          .run();
      }

      closed.push(
        tx
          .select()
          .from(schema.marketplaceThreads)
          .where(eq(schema.marketplaceThreads.id, thread.id))
          .get()!,
      );
    }

    return closed;
  });
}

export function expireStaleMarketplaceThreads(
  db: RelayerDb,
  now: number,
): MarketplaceThreadRow[] {
  return db.transaction((tx) => {
    const rows = tx
      .select()
      .from(schema.marketplaceThreads)
      .where(
        and(
          notInArray(schema.marketplaceThreads.status, ["settled", "expired", "rejected", "closed_lost"]),
          lte(schema.marketplaceThreads.expiresAt, now),
        ),
      )
      .all();

    for (const row of rows) {
      assertMarketplaceThreadTransition(row.status as MarketplaceThreadState, "expired");
      tx.update(schema.marketplaceThreads)
        .set({
          status: "expired",
          updatedAt: now,
        })
        .where(eq(schema.marketplaceThreads.id, row.id))
        .run();

      const activeOffer =
        tx
          .select()
          .from(schema.marketplaceOffers)
          .where(
            and(
              eq(schema.marketplaceOffers.threadId, row.id),
              eq(schema.marketplaceOffers.status, "pending"),
            ),
          )
          .orderBy(desc(schema.marketplaceOffers.createdAt), desc(schema.marketplaceOffers.id))
          .get() ?? null;

      if (activeOffer) {
        assertMarketplaceOfferTransition("pending", "expired");
        tx.update(schema.marketplaceOffers)
          .set({ status: "expired" })
          .where(eq(schema.marketplaceOffers.id, activeOffer.id))
          .run();
      }
    }

    return rows.map((row) =>
      tx
        .select()
        .from(schema.marketplaceThreads)
        .where(eq(schema.marketplaceThreads.id, row.id))
        .get()!,
    );
  });
}

export function insertMarketplaceMessage(
  db: RelayerDb,
  message: {
    id?: string;
    threadId: string;
    fromAddress: string;
    content: string;
    createdAt: number;
  },
): MarketplaceMessageRow {
  const id = message.id ?? uuid();
  db.insert(schema.marketplaceMessages)
    .values({
      id,
      threadId: message.threadId,
      fromAddress: normalizeAddress(message.fromAddress),
      content: message.content,
      createdAt: message.createdAt,
    })
    .run();

  return db
    .select()
    .from(schema.marketplaceMessages)
    .where(eq(schema.marketplaceMessages.id, id))
    .get()!;
}

export function findMarketplaceMessagesByThread(
  db: RelayerDb,
  threadId: string,
  limit?: number,
  offset = 0,
): MarketplaceMessageRow[] {
  const query = db
    .select()
    .from(schema.marketplaceMessages)
    .where(eq(schema.marketplaceMessages.threadId, threadId))
    .orderBy(asc(schema.marketplaceMessages.createdAt), asc(schema.marketplaceMessages.id));

  if (typeof limit === "number") {
    return query.limit(limit).offset(offset).all();
  }

  return query.all();
}

export function insertMarketplaceOffer(
  db: RelayerDb,
  offer: {
    id?: string;
    threadId: string;
    fromAddress: string;
    sellToken: string;
    buyToken: string;
    sellAmount: string;
    minBuyAmount: string;
    deadline: number;
    expiresAt: number;
    status?: MarketplaceOfferState;
    createdAt: number;
  },
): MarketplaceOfferRow {
  const id = offer.id ?? uuid();
  db.insert(schema.marketplaceOffers)
    .values({
      id,
      threadId: offer.threadId,
      fromAddress: normalizeAddress(offer.fromAddress),
      sellToken: normalizeAddress(offer.sellToken),
      buyToken: normalizeAddress(offer.buyToken),
      sellAmount: offer.sellAmount,
      minBuyAmount: offer.minBuyAmount,
      deadline: offer.deadline,
      expiresAt: offer.expiresAt,
      status: offer.status ?? "pending",
      createdAt: offer.createdAt,
    })
    .run();

  return db
    .select()
    .from(schema.marketplaceOffers)
    .where(eq(schema.marketplaceOffers.id, id))
    .get()!;
}

export function findMarketplaceActiveOfferByThread(
  db: RelayerDb,
  threadId: string,
): MarketplaceOfferRow | null {
  return (
    db
      .select()
      .from(schema.marketplaceOffers)
      .where(
        and(
          eq(schema.marketplaceOffers.threadId, threadId),
          inArray(schema.marketplaceOffers.status, ["pending", "accepted"]),
        ),
      )
      .orderBy(desc(schema.marketplaceOffers.createdAt), desc(schema.marketplaceOffers.id))
      .get() ?? null
  );
}

export function supersedeMarketplaceOffer(
  db: RelayerDb,
  threadId: string,
  newOffer: {
    id?: string;
    fromAddress: string;
    sellToken: string;
    buyToken: string;
    sellAmount: string;
    minBuyAmount: string;
    deadline: number;
    expiresAt: number;
    createdAt: number;
  },
): MarketplaceOfferRow {
  return db.transaction((tx) => {
    const current =
      tx
        .select()
        .from(schema.marketplaceOffers)
        .where(
          and(
            eq(schema.marketplaceOffers.threadId, threadId),
            eq(schema.marketplaceOffers.status, "pending"),
          ),
        )
        .orderBy(desc(schema.marketplaceOffers.createdAt), desc(schema.marketplaceOffers.id))
        .get() ?? null;

    if (current) {
      assertMarketplaceOfferTransition("pending", "countered");
      tx.update(schema.marketplaceOffers)
        .set({ status: "countered" })
        .where(eq(schema.marketplaceOffers.id, current.id))
        .run();
    }

    const thread =
      tx
        .select()
        .from(schema.marketplaceThreads)
        .where(eq(schema.marketplaceThreads.id, threadId))
        .get() ?? null;
    if (!thread) {
      throw new Error(`Marketplace thread not found: ${threadId}`);
    }

    const threadState = thread.status as MarketplaceThreadState;
    if (threadState !== "quoted") {
      assertMarketplaceThreadTransition(threadState, "quoted");
      tx.update(schema.marketplaceThreads)
        .set({
          status: "quoted",
          updatedAt: newOffer.createdAt,
        })
        .where(eq(schema.marketplaceThreads.id, threadId))
        .run();
    } else {
      tx.update(schema.marketplaceThreads)
        .set({ updatedAt: newOffer.createdAt })
        .where(eq(schema.marketplaceThreads.id, threadId))
        .run();
    }

    const id = newOffer.id ?? uuid();
    tx.insert(schema.marketplaceOffers)
      .values({
        id,
        threadId,
        fromAddress: normalizeAddress(newOffer.fromAddress),
        sellToken: normalizeAddress(newOffer.sellToken),
        buyToken: normalizeAddress(newOffer.buyToken),
        sellAmount: newOffer.sellAmount,
        minBuyAmount: newOffer.minBuyAmount,
        deadline: newOffer.deadline,
        expiresAt: newOffer.expiresAt,
        status: "pending",
        createdAt: newOffer.createdAt,
      })
      .run();

    return tx
      .select()
      .from(schema.marketplaceOffers)
      .where(eq(schema.marketplaceOffers.id, id))
      .get()!;
  });
}

export function updateMarketplaceOfferStatus(
  db: RelayerDb,
  id: string,
  status: MarketplaceOfferState,
): MarketplaceOfferRow {
  const current =
    db
      .select()
      .from(schema.marketplaceOffers)
      .where(eq(schema.marketplaceOffers.id, id))
      .get() ?? null;
  if (!current) {
    throw new Error(`Marketplace offer not found: ${id}`);
  }

  assertMarketplaceOfferTransition(current.status as MarketplaceOfferState, status);
  db.update(schema.marketplaceOffers).set({ status }).where(eq(schema.marketplaceOffers.id, id)).run();
  return db
    .select()
    .from(schema.marketplaceOffers)
    .where(eq(schema.marketplaceOffers.id, id))
    .get()!;
}

export function expireStaleMarketplaceOffers(
  db: RelayerDb,
  now: number,
): MarketplaceOfferRow[] {
  const rows = db
    .select()
    .from(schema.marketplaceOffers)
    .where(
      and(
        eq(schema.marketplaceOffers.status, "pending"),
        lte(schema.marketplaceOffers.expiresAt, now),
      ),
    )
    .all();

  for (const row of rows) {
    updateMarketplaceOfferStatus(db, row.id, "expired");
  }

  return rows.map((row) =>
    db
      .select()
      .from(schema.marketplaceOffers)
      .where(eq(schema.marketplaceOffers.id, row.id))
      .get()!,
  );
}

export function insertMarketplaceHandoff(
  db: RelayerDb,
  handoff: {
    id?: string;
    threadId: string;
    offerId: string;
    intentAJson?: string | null;
    intentBJson?: string | null;
    status?: MarketplaceHandoffState;
    settlementTxHash?: string | null;
    failureReason?: string | null;
    createdAt: number;
    updatedAt?: number;
  },
): MarketplaceHandoffRow {
  const id = handoff.id ?? uuid();
  db.insert(schema.marketplaceHandoffs)
    .values({
      id,
      threadId: handoff.threadId,
      offerId: handoff.offerId,
      intentAJson: handoff.intentAJson ?? null,
      intentBJson: handoff.intentBJson ?? null,
      status: handoff.status ?? "awaiting_signatures",
      settlementTxHash: handoff.settlementTxHash ?? null,
      failureReason: handoff.failureReason ?? null,
      createdAt: handoff.createdAt,
      updatedAt: nowSecondsFallback(handoff.updatedAt ?? handoff.createdAt),
    })
    .run();

  return db
    .select()
    .from(schema.marketplaceHandoffs)
    .where(eq(schema.marketplaceHandoffs.id, id))
    .get()!;
}

export function findMarketplaceHandoffByThread(
  db: RelayerDb,
  threadId: string,
): MarketplaceHandoffRow | null {
  return (
    db
      .select()
      .from(schema.marketplaceHandoffs)
      .where(eq(schema.marketplaceHandoffs.threadId, threadId))
      .orderBy(desc(schema.marketplaceHandoffs.createdAt), desc(schema.marketplaceHandoffs.id))
      .get() ?? null
  );
}

export function findMarketplaceHandoffById(
  db: RelayerDb,
  id: string,
): MarketplaceHandoffRow | null {
  return (
    db
      .select()
      .from(schema.marketplaceHandoffs)
      .where(eq(schema.marketplaceHandoffs.id, id))
      .get() ?? null
  );
}

export function listMarketplaceHandoffsByStatuses(
  db: RelayerDb,
  statuses: MarketplaceHandoffState[],
): MarketplaceHandoffRow[] {
  if (statuses.length === 0) {
    return [];
  }

  return db
    .select()
    .from(schema.marketplaceHandoffs)
    .where(inArray(schema.marketplaceHandoffs.status, statuses))
    .orderBy(asc(schema.marketplaceHandoffs.updatedAt), asc(schema.marketplaceHandoffs.id))
    .all();
}

export function updateMarketplaceHandoffIntent(
  db: RelayerDb,
  id: string,
  side: "A" | "B",
  signedIntentJson: string,
  updatedAt?: number,
): MarketplaceHandoffRow {
  const current = findMarketplaceHandoffById(db, id);
  if (!current) {
    throw new Error(`Marketplace handoff not found: ${id}`);
  }

  const patch: Partial<MarketplaceHandoffRow> = {
    updatedAt: nowSecondsFallback(updatedAt),
  };
  if (side === "A") {
    patch.intentAJson = signedIntentJson;
  } else {
    patch.intentBJson = signedIntentJson;
  }

  const nextIntentA = side === "A" ? signedIntentJson : current.intentAJson;
  const nextIntentB = side === "B" ? signedIntentJson : current.intentBJson;
  let nextStatus = current.status as MarketplaceHandoffState;

  if (current.status === "awaiting_signatures" && nextIntentA && nextIntentB) {
    assertMarketplaceHandoffTransition("awaiting_signatures", "awaiting_counterparty");
    assertMarketplaceHandoffTransition("awaiting_counterparty", "ready");
    nextStatus = "ready";
  } else if (current.status === "awaiting_signatures" && (nextIntentA || nextIntentB)) {
    assertMarketplaceHandoffTransition("awaiting_signatures", "awaiting_counterparty");
    nextStatus = "awaiting_counterparty";
  } else if (current.status === "awaiting_counterparty" && nextIntentA && nextIntentB) {
    assertMarketplaceHandoffTransition("awaiting_counterparty", "ready");
    nextStatus = "ready";
  }

  patch.status = nextStatus;
  db.update(schema.marketplaceHandoffs)
    .set(patch)
    .where(eq(schema.marketplaceHandoffs.id, id))
    .run();

  return findMarketplaceHandoffById(db, id)!;
}

export function updateMarketplaceHandoffStatus(
  db: RelayerDb,
  id: string,
  status: MarketplaceHandoffState,
  txHash?: string | null,
  failureReason?: string | null,
  updatedAt?: number,
): MarketplaceHandoffRow {
  const current = findMarketplaceHandoffById(db, id);
  if (!current) {
    throw new Error(`Marketplace handoff not found: ${id}`);
  }

  assertMarketplaceHandoffTransition(current.status as MarketplaceHandoffState, status);
  db.update(schema.marketplaceHandoffs)
    .set({
      status,
      settlementTxHash: txHash ?? current.settlementTxHash,
      failureReason: failureReason ?? current.failureReason,
      updatedAt: nowSecondsFallback(updatedAt),
    })
    .where(eq(schema.marketplaceHandoffs.id, id))
    .run();

  return findMarketplaceHandoffById(db, id)!;
}

export function upsertMarketplaceHeartbeat(
  db: RelayerDb,
  address: string,
  now: number,
): MarketplaceHeartbeatRow {
  const normalized = normalizeAddress(address);
  db.insert(schema.marketplaceHeartbeats)
    .values({
      address: normalized,
      lastHeartbeatAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schema.marketplaceHeartbeats.address,
      set: {
        lastHeartbeatAt: now,
        updatedAt: now,
      },
    })
    .run();

  return db
    .select()
    .from(schema.marketplaceHeartbeats)
    .where(eq(schema.marketplaceHeartbeats.address, normalized))
    .get()!;
}

export function getMarketplacePresenceStatus(
  db: RelayerDb,
  address: string,
  now: number,
): MarketplacePresenceStatus {
  const row =
    db
      .select()
      .from(schema.marketplaceHeartbeats)
      .where(eq(schema.marketplaceHeartbeats.address, normalizeAddress(address)))
      .get() ?? null;

  if (!row) {
    return "offline";
  }
  if (row.lastHeartbeatAt >= now - 120) {
    return "online";
  }
  if (row.lastHeartbeatAt >= now - 900) {
    return "idle";
  }
  return "offline";
}

export function getMarketplacePresenceBatch(
  db: RelayerDb,
  addresses: string[],
  now: number,
): Map<string, MarketplacePresenceStatus> {
  const out = new Map<string, MarketplacePresenceStatus>();
  for (const address of addresses) {
    out.set(normalizeAddress(address), getMarketplacePresenceStatus(db, address, now));
  }
  return out;
}

export function appendMarketplaceReputationEvent(
  db: RelayerDb,
  event: {
    address: string;
    eventType: MarketplaceReputationEventType;
    threadId?: string | null;
    handoffId?: string | null;
    pair?: string | null;
    tradeSize?: string | null;
    volumeUsd?: string | null;
    responseTimeMs?: number | null;
    createdAt: number;
  },
): MarketplaceReputationEventRow {
  const insertResult = db
    .insert(schema.marketplaceReputationEvents)
    .values({
      address: normalizeAddress(event.address),
      eventType: event.eventType,
      threadId: event.threadId ?? null,
      handoffId: event.handoffId ?? null,
      pair: event.pair ?? null,
      tradeSize: event.tradeSize ?? null,
      volumeUsd: event.volumeUsd ?? null,
      responseTimeMs: event.responseTimeMs ?? null,
      createdAt: event.createdAt,
    })
    .run();

  return db
    .select()
    .from(schema.marketplaceReputationEvents)
    .where(eq(schema.marketplaceReputationEvents.id, Number(insertResult.lastInsertRowid)))
    .get()!;
}

export function listMarketplaceReputationEvents(
  db: RelayerDb,
  address: string,
): MarketplaceReputationEventRow[] {
  return db
    .select()
    .from(schema.marketplaceReputationEvents)
    .where(eq(schema.marketplaceReputationEvents.address, normalizeAddress(address)))
    .orderBy(asc(schema.marketplaceReputationEvents.createdAt), asc(schema.marketplaceReputationEvents.id))
    .all();
}

export function recomputeMarketplaceReputationSnapshot(
  db: RelayerDb,
  address: string,
  updatedAt: number,
): MarketplaceReputationSnapshotData {
  const normalized = normalizeAddress(address);
  const events = listMarketplaceReputationEvents(db, normalized);
  const listings = db
    .select()
    .from(schema.marketplaceListings)
    .where(eq(schema.marketplaceListings.ownerAddress, normalized))
    .all();
  const heartbeat =
    db
      .select()
      .from(schema.marketplaceHeartbeats)
      .where(eq(schema.marketplaceHeartbeats.address, normalized))
      .get() ?? null;
  const initiatedThreads = db
    .select({ updatedAt: schema.marketplaceThreads.updatedAt })
    .from(schema.marketplaceThreads)
    .where(eq(schema.marketplaceThreads.initiatorAddress, normalized))
    .all();
  const counterpartyThreads = db
    .select({ updatedAt: schema.marketplaceThreads.updatedAt })
    .from(schema.marketplaceThreads)
    .where(eq(schema.marketplaceThreads.counterpartyAddress, normalized))
    .all();
  const sentMessages = db
    .select({ createdAt: schema.marketplaceMessages.createdAt })
    .from(schema.marketplaceMessages)
    .where(eq(schema.marketplaceMessages.fromAddress, normalized))
    .all();
  const sentOffers = db
    .select({ createdAt: schema.marketplaceOffers.createdAt })
    .from(schema.marketplaceOffers)
    .where(eq(schema.marketplaceOffers.fromAddress, normalized))
    .all();

  const participatedCount = events.filter((event) => event.eventType === "thread_participated").length;
  const receivedCount = events.filter((event) => event.eventType === "thread_received").length;
  const responded = events.filter((event) => event.eventType === "thread_responded");
  const cancelledCount = events.filter((event) => event.eventType === "thread_cancelled").length;
  const expiredCount = events.filter((event) => event.eventType === "thread_expired").length;
  const attemptedSettlements = events.filter((event) => event.eventType === "settlement_attempted").length;
  const settledEvents = events.filter((event) => event.eventType === "trade_settled");
  const settledTrades = settledEvents.length;
  const responseTimes = responded
    .map((event) => event.responseTimeMs)
    .filter((value): value is number => typeof value === "number");
  const settledVolumeUsd = settledEvents.reduce((total, event) => {
    return (BigInt(total) + BigInt(event.volumeUsd ?? "0")).toString();
  }, "0");
  const settledSizes = settledEvents
    .map((event) => event.tradeSize)
    .filter((value): value is string => typeof value === "string");
  const activePairs = Array.from(
    new Set(
      listings
        .filter((listing) => listing.status === "active")
        .map((listing) => `${listing.sellToken}/${listing.buyToken}`),
    ),
  ).sort();
  const memberSinceCandidates = [
    ...events.map((event) => event.createdAt),
    ...listings.map((listing) => listing.createdAt),
    heartbeat?.updatedAt ?? null,
  ].filter((value): value is number => typeof value === "number");
  const lastActiveCandidates = [
    ...events.map((event) => event.createdAt),
    ...listings.map((listing) => listing.updatedAt),
    ...initiatedThreads.map((thread) => thread.updatedAt),
    ...counterpartyThreads.map((thread) => thread.updatedAt),
    ...sentMessages.map((message) => message.createdAt),
    ...sentOffers.map((offer) => offer.createdAt),
    heartbeat?.lastHeartbeatAt ?? null,
  ].filter((value): value is number => typeof value === "number");

  const snapshot: MarketplaceReputationSnapshotData = {
    address: normalized,
    settledTrades,
    attemptedSettlements,
    settlementSuccessRate:
      attemptedSettlements === 0 ? 0 : settledTrades / attemptedSettlements,
    cancellationRate:
      participatedCount === 0 ? 0 : (cancelledCount + expiredCount) / participatedCount,
    responseRate: receivedCount === 0 ? 0 : responded.length / receivedCount,
    medianFirstResponseMs: median(responseTimes),
    lastActiveAt:
      lastActiveCandidates.length === 0 ? null : Math.max(...lastActiveCandidates),
    settledVolumeUsd,
    typicalSizeBand: typicalSizeBand(settledSizes),
    activePairs,
    memberSince:
      memberSinceCandidates.length === 0 ? null : Math.min(...memberSinceCandidates),
    updatedAt,
  };

  db.insert(schema.marketplaceReputationSnapshots)
    .values({
      address: normalized,
      snapshotJson: JSON.stringify(snapshot),
      updatedAt,
    })
    .onConflictDoUpdate({
      target: schema.marketplaceReputationSnapshots.address,
      set: {
        snapshotJson: JSON.stringify(snapshot),
        updatedAt,
      },
    })
    .run();

  return snapshot;
}

export function getMarketplaceReputationSnapshot(
  db: RelayerDb,
  address: string,
): MarketplaceReputationSnapshotData | null {
  const row =
    db
      .select()
      .from(schema.marketplaceReputationSnapshots)
      .where(eq(schema.marketplaceReputationSnapshots.address, normalizeAddress(address)))
      .get() ?? null;
  return row ? parseMarketplaceSnapshot(row) : null;
}

export function recordMarketplaceThreadParticipation(
  db: RelayerDb,
  address: string,
  threadId: string,
  createdAt: number,
): MarketplaceReputationSnapshotData {
  appendMarketplaceReputationEvent(db, {
    address,
    eventType: "thread_participated",
    threadId,
    createdAt,
  });
  return recomputeMarketplaceReputationSnapshot(db, address, createdAt);
}

export function recordMarketplaceThreadReceived(
  db: RelayerDb,
  address: string,
  threadId: string,
  createdAt: number,
): MarketplaceReputationSnapshotData {
  appendMarketplaceReputationEvent(db, {
    address,
    eventType: "thread_received",
    threadId,
    createdAt,
  });
  return recomputeMarketplaceReputationSnapshot(db, address, createdAt);
}

export function recordMarketplaceThreadResponded(
  db: RelayerDb,
  address: string,
  threadId: string,
  responseTimeMs: number,
  createdAt: number,
): MarketplaceReputationSnapshotData {
  appendMarketplaceReputationEvent(db, {
    address,
    eventType: "thread_responded",
    threadId,
    responseTimeMs,
    createdAt,
  });
  return recomputeMarketplaceReputationSnapshot(db, address, createdAt);
}

export function recordMarketplaceThreadCancelled(
  db: RelayerDb,
  address: string,
  threadId: string,
  createdAt: number,
): MarketplaceReputationSnapshotData {
  appendMarketplaceReputationEvent(db, {
    address,
    eventType: "thread_cancelled",
    threadId,
    createdAt,
  });
  return recomputeMarketplaceReputationSnapshot(db, address, createdAt);
}

export function recordMarketplaceThreadExpired(
  db: RelayerDb,
  address: string,
  threadId: string,
  createdAt: number,
): MarketplaceReputationSnapshotData {
  appendMarketplaceReputationEvent(db, {
    address,
    eventType: "thread_expired",
    threadId,
    createdAt,
  });
  return recomputeMarketplaceReputationSnapshot(db, address, createdAt);
}

export function recordMarketplaceSettlementAttempt(
  db: RelayerDb,
  address: string,
  threadId: string,
  handoffId: string,
  createdAt: number,
): MarketplaceReputationSnapshotData {
  appendMarketplaceReputationEvent(db, {
    address,
    eventType: "settlement_attempted",
    threadId,
    handoffId,
    createdAt,
  });
  return recomputeMarketplaceReputationSnapshot(db, address, createdAt);
}

export function recordMarketplaceSettledTrade(
  db: RelayerDb,
  args: {
    address: string;
    threadId: string;
    handoffId: string;
    pair: string;
    tradeSize: string;
    volumeUsd: string;
    createdAt: number;
  },
): MarketplaceReputationSnapshotData {
  appendMarketplaceReputationEvent(db, {
    address: args.address,
    eventType: "trade_settled",
    threadId: args.threadId,
    handoffId: args.handoffId,
    pair: args.pair,
    tradeSize: args.tradeSize,
    volumeUsd: args.volumeUsd,
    createdAt: args.createdAt,
  });
  return recomputeMarketplaceReputationSnapshot(db, args.address, args.createdAt);
}
