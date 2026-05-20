import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, eq } from "drizzle-orm";
import * as schema from "./schema.js";

type DB = BetterSQLite3Database<typeof schema>;

export type RuntimeInstanceRow = typeof schema.agentRuntimeInstances.$inferSelect;
export type RuntimeInsert = typeof schema.agentRuntimeInstances.$inferInsert;
export type SigningKeyRow = typeof schema.agentSigningKeys.$inferSelect;

// ---- New functions (plan spec) ----

export function insertRuntimeInstance(db: DB, row: RuntimeInsert): void {
  db.insert(schema.agentRuntimeInstances).values(row).run();
}

export function getRuntimeInstanceById(db: DB, id: string): RuntimeInstanceRow | null {
  return (
    db
      .select()
      .from(schema.agentRuntimeInstances)
      .where(eq(schema.agentRuntimeInstances.id, id))
      .get() ?? null
  );
}

export function listRuntimesByAgent(db: DB, agentId: string): RuntimeInstanceRow[] {
  return db
    .select()
    .from(schema.agentRuntimeInstances)
    .where(eq(schema.agentRuntimeInstances.agentId, agentId))
    .all();
}

export function updateRuntimeLifecycle(
  db: DB,
  id: string,
  lifecycleState: string,
  updatedAt: number,
): void {
  db.update(schema.agentRuntimeInstances)
    .set({ lifecycleState, updatedAt })
    .where(eq(schema.agentRuntimeInstances.id, id))
    .run();
}

export function updateRuntimeLastSeen(db: DB, id: string, lastSeenAt: number): void {
  db.update(schema.agentRuntimeInstances)
    .set({ lastSeenAt })
    .where(eq(schema.agentRuntimeInstances.id, id))
    .run();
}

export function insertSigningKey(
  db: DB,
  row: typeof schema.agentSigningKeys.$inferInsert,
): void {
  db.insert(schema.agentSigningKeys).values(row).run();
}

export function getActiveAuthKey(
  db: DB,
  runtimeInstanceId: string,
): SigningKeyRow | null {
  return (
    db
      .select()
      .from(schema.agentSigningKeys)
      .where(
        and(
          eq(schema.agentSigningKeys.runtimeInstanceId, runtimeInstanceId),
          eq(schema.agentSigningKeys.purpose, "network_auth"),
          eq(schema.agentSigningKeys.lifecycleState, "active"),
        ),
      )
      .get() ?? null
  );
}

// ---- Old functions moved from identity.ts ----

export type AgentRuntimeInstanceRow = RuntimeInsert;
export type AgentSigningKeyRow = typeof schema.agentSigningKeys.$inferInsert;

export function insertAgentRuntimeInstance(db: DB, row: RuntimeInsert): void {
  return insertRuntimeInstance(db, row);
}

export function upsertAgentRuntimeInstance(db: DB, row: RuntimeInsert): void {
  db.insert(schema.agentRuntimeInstances)
    .values(row)
    .onConflictDoUpdate({
      target: schema.agentRuntimeInstances.id,
      set: row,
    })
    .run();
}

export function getAgentRuntimeInstanceById(
  db: DB,
  id: string,
): RuntimeInstanceRow | null {
  return getRuntimeInstanceById(db, id);
}

export function insertAgentSigningKey(
  db: DB,
  row: typeof schema.agentSigningKeys.$inferInsert,
): void {
  return insertSigningKey(db, row);
}

export function upsertAgentSigningKey(
  db: DB,
  row: typeof schema.agentSigningKeys.$inferInsert,
): void {
  db.insert(schema.agentSigningKeys)
    .values(row)
    .onConflictDoUpdate({
      target: schema.agentSigningKeys.signerAddress,
      set: row,
    })
    .run();
}

export function getAgentNetworkAuthSigningKey(
  db: DB,
  args: {
    agentId: string;
    runtimeInstanceId: string;
    signerAddress: string;
  },
): SigningKeyRow | null {
  return (
    db
      .select()
      .from(schema.agentSigningKeys)
      .where(
        and(
          eq(schema.agentSigningKeys.agentId, args.agentId),
          eq(schema.agentSigningKeys.runtimeInstanceId, args.runtimeInstanceId),
          eq(schema.agentSigningKeys.signerAddress, args.signerAddress),
          eq(schema.agentSigningKeys.purpose, "network_auth"),
          eq(schema.agentSigningKeys.lifecycleState, "active"),
        ),
      )
      .get() ?? null
  );
}

export function getAgentSigningKeyById(
  db: DB,
  keyId: string,
  agentId: string,
): SigningKeyRow | null {
  return (
    db
      .select()
      .from(schema.agentSigningKeys)
      .where(
        and(
          eq(schema.agentSigningKeys.id, keyId),
          eq(schema.agentSigningKeys.agentId, agentId),
        ),
      )
      .get() ?? null
  );
}

export function revokeAgentSigningKey(db: DB, keyId: string, revokedAt: number): void {
  db.update(schema.agentSigningKeys)
    .set({ lifecycleState: "revoked", revokedAt })
    .where(eq(schema.agentSigningKeys.id, keyId))
    .run();
}

export function revokeAllKeysForRuntime(db: DB, runtimeInstanceId: string, revokedAt: number): void {
  db.update(schema.agentSigningKeys)
    .set({ lifecycleState: "revoked", revokedAt })
    .where(
      and(
        eq(schema.agentSigningKeys.runtimeInstanceId, runtimeInstanceId),
        eq(schema.agentSigningKeys.lifecycleState, "active"),
      ),
    )
    .run();
}

export function revokeSessionsForRuntime(db: DB, runtimeInstanceId: string, revokedAt: number): void {
  db.update(schema.networkSessions)
    .set({ lifecycleState: "revoked", revokedAt })
    .where(
      and(
        eq(schema.networkSessions.runtimeInstanceId, runtimeInstanceId),
        eq(schema.networkSessions.lifecycleState, "active"),
      ),
    )
    .run();
}
