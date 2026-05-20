import { and, asc, desc, eq, gt, inArray, isNotNull } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import * as schema from "./schema.js";

type DB = BetterSQLite3Database<typeof schema>;

export type TradeRequestRow = typeof schema.tradeRequests.$inferInsert;
export type TradeQuoteRow = typeof schema.tradeQuotes.$inferInsert;
export type TradeEventRow = typeof schema.tradeEvents.$inferInsert;
export type TradeRequestRecord = typeof schema.tradeRequests.$inferSelect;
export type TradeQuoteRecord = typeof schema.tradeQuotes.$inferSelect;
export type TradeEventRecord = typeof schema.tradeEvents.$inferSelect;

export const TRADE_EVENT_KINDS = [
  "request_created",
  "rfq_sent",
  "quote_received",
  "quote_accept_requested",
  "quote_rejected",
  "quoted",
  "accepted",
  "submitted",
  "settled",
  "failed",
  "expired",
] as const;
export type TradeEventKind = (typeof TRADE_EVENT_KINDS)[number];

export const TRADE_FAILURE_REASON_CODES = [
  "no_maker_available",
  "quote_expired",
  "policy_failed",
  "nonce_stale",
  "simulation_failed",
  "intent_mismatch",
  "tx_reverted",
  "owner_rejected",
  "unknown",
] as const;
export type TradeFailureReasonCode = (typeof TRADE_FAILURE_REASON_CODES)[number];

export interface TradeEventInsert extends Omit<TradeEventRow, "kind" | "failureReasonCode"> {
  kind: TradeEventKind;
  failureReasonCode?: TradeFailureReasonCode | null;
}

export type TradeRequestLifecycle =
  | "pending_execution"
  | "rfq_sent"
  | "quoted"
  | "accept_requested"
  | "accepted"
  | "rejected"
  | "expired"
  | "submitted"
  | "settled"
  | "failed";

export type TradeQuoteLifecycle =
  | "quoted"
  | "accepted"
  | "submitted"
  | "settled"
  | "failed"
  | "expired";

export function insertTradeRequest(db: DB, row: TradeRequestRow): void {
  db.insert(schema.tradeRequests).values(row).run();
}

export function getTradeRequestById(db: DB, id: string): TradeRequestRecord | null {
  return (
    db
      .select()
      .from(schema.tradeRequests)
      .where(eq(schema.tradeRequests.id, id))
      .get() ?? null
  );
}

export function listTradeRequestsByOwner(db: DB, ownerAddress: string): TradeRequestRecord[] {
  return db
    .select()
    .from(schema.tradeRequests)
    .where(eq(schema.tradeRequests.ownerAddress, ownerAddress))
    .orderBy(desc(schema.tradeRequests.updatedAt))
    .all();
}

export function listPendingQuoteDecisions(
  db: DB,
  targetAgentId: string,
  now: number,
): TradeRequestRecord[] {
  return db
    .select()
    .from(schema.tradeRequests)
    .where(
      and(
        eq(schema.tradeRequests.targetAgentId, targetAgentId),
        isNotNull(schema.tradeRequests.makerQuoteDecisionAt),
        isNotNull(schema.tradeRequests.relayerQuoteId),
        gt(schema.tradeRequests.makerQuoteDeadlineAt, now),
      ),
    )
    .orderBy(asc(schema.tradeRequests.createdAt))
    .all();
}

export function listTradeRequestsByTargetAgentIds(
  db: DB,
  agentIds: string[],
): TradeRequestRecord[] {
  if (agentIds.length === 0) return [];
  return db
    .select()
    .from(schema.tradeRequests)
    .where(inArray(schema.tradeRequests.targetAgentId, agentIds))
    .orderBy(desc(schema.tradeRequests.updatedAt))
    .all();
}

export function listTradeRequestsByAgent(db: DB, agentId: string): TradeRequestRecord[] {
  return db
    .select()
    .from(schema.tradeRequests)
    .where(eq(schema.tradeRequests.agentId, agentId))
    .orderBy(desc(schema.tradeRequests.updatedAt))
    .all();
}

export function listTradeRequestsRelevantToAgent(
  db: DB,
  agentId: string,
): TradeRequestRecord[] {
  const requester = listTradeRequestsByAgent(db, agentId);
  const target = db
    .select()
    .from(schema.tradeRequests)
    .where(eq(schema.tradeRequests.targetAgentId, agentId))
    .orderBy(desc(schema.tradeRequests.updatedAt))
    .all();

  const makerQuoteRequestIds = db
    .select({ tradeRequestId: schema.tradeQuotes.tradeRequestId })
    .from(schema.tradeQuotes)
    .where(eq(schema.tradeQuotes.makerAgentId, agentId))
    .all()
    .map((row) => row.tradeRequestId);

  const maker = makerQuoteRequestIds.length
    ? db
        .select()
        .from(schema.tradeRequests)
        .where(inArray(schema.tradeRequests.id, makerQuoteRequestIds))
        .orderBy(desc(schema.tradeRequests.updatedAt))
        .all()
    : [];

  const deduped = new Map<string, TradeRequestRecord>();
  for (const request of [...requester, ...target, ...maker]) {
    deduped.set(request.id, request);
  }

  return [...deduped.values()].sort(
    (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
  );
}

export function updateTradeRequest(
  db: DB,
  id: string,
  patch: Partial<TradeRequestRow>,
): void {
  db.update(schema.tradeRequests).set(patch).where(eq(schema.tradeRequests.id, id)).run();
}

export function insertTradeQuote(db: DB, row: TradeQuoteRow): void {
  db.insert(schema.tradeQuotes).values(row).run();
}

export function getTradeQuoteById(db: DB, id: string): TradeQuoteRecord | null {
  return (
    db
      .select()
      .from(schema.tradeQuotes)
      .where(eq(schema.tradeQuotes.id, id))
      .get() ?? null
  );
}

export function listTradeQuotesByRequest(db: DB, tradeRequestId: string): TradeQuoteRecord[] {
  return db
    .select()
    .from(schema.tradeQuotes)
    .where(eq(schema.tradeQuotes.tradeRequestId, tradeRequestId))
    .orderBy(desc(schema.tradeQuotes.updatedAt))
    .all();
}

export function updateTradeQuoteStatus(
  db: DB,
  id: string,
  patch: Partial<TradeQuoteRow>,
): void {
  db.update(schema.tradeQuotes).set(patch).where(eq(schema.tradeQuotes.id, id)).run();
}

export function insertTradeEvent(db: DB, row: TradeEventInsert): void {
  db.insert(schema.tradeEvents).values(row).run();
}

export function listTradeEventsByRequest(db: DB, tradeRequestId: string): TradeEventRecord[] {
  return db
    .select()
    .from(schema.tradeEvents)
    .where(eq(schema.tradeEvents.tradeRequestId, tradeRequestId))
    .orderBy(desc(schema.tradeEvents.occurredAt))
    .all();
}

export function listTradeEventsByRequestChronological(
  db: DB,
  tradeRequestId: string,
): TradeEventRecord[] {
  return db
    .select()
    .from(schema.tradeEvents)
    .where(eq(schema.tradeEvents.tradeRequestId, tradeRequestId))
    .orderBy(asc(schema.tradeEvents.occurredAt))
    .all();
}

export function computeRequestLifecycle(
  request: Pick<
    TradeRequestRecord,
    "relayerRequestId" | "selectedQuoteId" | "acceptedAt" | "rejectionReason"
  >,
  quotes: Pick<TradeQuoteRecord, "id" | "lifecycle">[],
): TradeRequestLifecycle {
  const selectedQuote = request.selectedQuoteId
    ? quotes.find((quote) => quote.id === request.selectedQuoteId) ?? null
    : null;

  if (selectedQuote) {
    switch (selectedQuote.lifecycle as TradeQuoteLifecycle) {
      case "settled":
        return "settled";
      case "failed":
        return "failed";
      case "expired":
        return "expired";
      case "submitted":
        return "submitted";
      case "accepted":
        return "accepted";
      case "quoted":
        return request.acceptedAt != null ? "accept_requested" : "quoted";
    }
  }

  if (request.rejectionReason != null) {
    return "rejected";
  }

  if (quotes.some((quote) => quote.lifecycle === "quoted")) {
    return "quoted";
  }

  if (request.relayerRequestId != null) {
    return "rfq_sent";
  }

  return "pending_execution";
}
