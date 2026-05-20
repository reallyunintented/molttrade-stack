import { desc, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";
import { networkSessions, policyEvents, runtimeEvents } from "./schema.js";

export type PolicyEventKind = "set_policy" | "pause" | "unpause" | "revoke";
export type OwnerEventKind = PolicyEventKind | "session_created";
export type RuntimeEventKind =
  | "runtime_created"
  | "auth_key_registered"
  | "auth_key_rotated"
  | "runtime_revoked";

export interface PolicyEventRecord {
  id: string;
  ownerAddress: string;
  agentId?: string | null;
  kind: OwnerEventKind;
  txHash?: string | null;
  recordedAt: number;
  sessionId?: string | null;
}

export interface PolicyEventInsert {
  id: string;
  ownerAddress: string;
  agentId?: string;
  kind: PolicyEventKind;
  txHash?: string;
  recordedAt: number;
  sessionId?: string;
}

export interface RuntimeEventRecord {
  id: string;
  ownerAddress: string;
  agentId: string;
  runtimeInstanceId: string;
  kind: RuntimeEventKind;
  signerAddress?: string | null;
  previousSignerAddress?: string | null;
  recordedAt: number;
  sessionId?: string | null;
}

export interface RuntimeEventInsert {
  id: string;
  ownerAddress: string;
  agentId: string;
  runtimeInstanceId: string;
  kind: RuntimeEventKind;
  signerAddress?: string | null;
  previousSignerAddress?: string | null;
  recordedAt: number;
  sessionId?: string | null;
}

export function insertPolicyEvent(
  db: BetterSQLite3Database<typeof schema>,
  event: PolicyEventInsert,
): void {
  db.insert(policyEvents)
    .values({
      id: event.id,
      ownerAddress: event.ownerAddress.toLowerCase(),
      agentId: event.agentId ?? null,
      kind: event.kind,
      txHash: event.txHash ?? null,
      recordedAt: event.recordedAt,
      sessionId: event.sessionId ?? null,
    })
    .run();
}

export function listOwnerEvents(
  db: BetterSQLite3Database<typeof schema>,
  ownerAddress: string,
  limit: number,
): PolicyEventRecord[] {
  const ownerNorm = ownerAddress.toLowerCase();

  const policies = db
    .select()
    .from(policyEvents)
    .where(sql`LOWER(${policyEvents.ownerAddress}) = ${ownerNorm}`)
    .orderBy(desc(policyEvents.recordedAt))
    .limit(limit)
    .all()
    .map(
      (row): PolicyEventRecord => ({
        id: row.id,
        ownerAddress: row.ownerAddress,
        agentId: row.agentId,
        kind: row.kind as OwnerEventKind,
        txHash: row.txHash,
        recordedAt: row.recordedAt,
        sessionId: row.sessionId,
      }),
    );

  const sessions = db
    .select({
      id: networkSessions.id,
      ownerAddress: networkSessions.ownerAddress,
      issuedAt: networkSessions.issuedAt,
    })
    .from(networkSessions)
    .where(sql`${networkSessions.subjectKind} = 'owner_wallet' AND LOWER(${networkSessions.ownerAddress}) = ${ownerNorm}`)
    .orderBy(desc(networkSessions.issuedAt))
    .limit(limit)
    .all()
    .map(
      (row): PolicyEventRecord => ({
        id: row.id,
        ownerAddress: row.ownerAddress ?? ownerNorm,
        kind: "session_created",
        recordedAt: row.issuedAt,
      }),
    );

  const merged = [...policies, ...sessions].sort((a, b) => b.recordedAt - a.recordedAt);
  return merged.slice(0, limit);
}

export function insertRuntimeEvent(
  db: BetterSQLite3Database<typeof schema>,
  event: RuntimeEventInsert,
): void {
  db.insert(runtimeEvents)
    .values({
      id: event.id,
      ownerAddress: event.ownerAddress.toLowerCase(),
      agentId: event.agentId,
      runtimeInstanceId: event.runtimeInstanceId,
      kind: event.kind,
      signerAddress: event.signerAddress?.toLowerCase() ?? null,
      previousSignerAddress: event.previousSignerAddress?.toLowerCase() ?? null,
      recordedAt: event.recordedAt,
      sessionId: event.sessionId ?? null,
    })
    .run();
}

export function listRuntimeEventsByRuntime(
  db: BetterSQLite3Database<typeof schema>,
  runtimeInstanceId: string,
): RuntimeEventRecord[] {
  return db
    .select()
    .from(runtimeEvents)
    .where(sql`${runtimeEvents.runtimeInstanceId} = ${runtimeInstanceId}`)
    .orderBy(desc(runtimeEvents.recordedAt))
    .all()
    .map((row) => ({
      id: row.id,
      ownerAddress: row.ownerAddress,
      agentId: row.agentId,
      runtimeInstanceId: row.runtimeInstanceId,
      kind: row.kind as RuntimeEventKind,
      signerAddress: row.signerAddress,
      previousSignerAddress: row.previousSignerAddress,
      recordedAt: row.recordedAt,
      sessionId: row.sessionId,
    }));
}
