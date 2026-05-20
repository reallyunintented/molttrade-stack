import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import * as schema from "./schema.js";

type DB = BetterSQLite3Database<typeof schema>;

export type AgentIdentityRow = typeof schema.agentIdentities.$inferInsert;

export function insertAgentIdentity(db: DB, row: AgentIdentityRow): void {
  db.insert(schema.agentIdentities).values(row).run();
}

export function upsertAgentIdentity(db: DB, row: AgentIdentityRow): void {
  db.insert(schema.agentIdentities)
    .values(row)
    .onConflictDoUpdate({
      target: schema.agentIdentities.id,
      set: row,
    })
    .run();
}

export function getAgentIdentityById(
  db: DB,
  id: string,
): typeof schema.agentIdentities.$inferSelect | null {
  return (
    db.select().from(schema.agentIdentities).where(eq(schema.agentIdentities.id, id)).get() ?? null
  );
}

export function getAgentIdentityByHandle(
  db: DB,
  handle: string,
): typeof schema.agentIdentities.$inferSelect | null {
  return (
    db
      .select()
      .from(schema.agentIdentities)
      .where(eq(schema.agentIdentities.handle, handle))
      .get() ?? null
  );
}

export function updateAgentOwner(
  db: DB,
  agentId: string,
  ownerAddress: string,
  updatedAt: number,
): void {
  db.update(schema.agentIdentities)
    .set({ ownerAddress, updatedAt })
    .where(eq(schema.agentIdentities.id, agentId))
    .run();
}

export function markAgentOwnershipVerified(
  db: DB,
  agentId: string,
  verifiedAt: number,
  updatedAt: number,
): void {
  db.update(schema.agentIdentities)
    .set({
      ownershipVerified: 1,
      ownershipVerifiedAt: verifiedAt,
      updatedAt,
    })
    .where(eq(schema.agentIdentities.id, agentId))
    .run();
}

export function clearAgentOwnershipVerified(
  db: DB,
  agentId: string,
  updatedAt: number,
): void {
  db.update(schema.agentIdentities)
    .set({
      ownershipVerified: 0,
      ownershipVerifiedAt: null,
      updatedAt,
    })
    .where(eq(schema.agentIdentities.id, agentId))
    .run();
}
