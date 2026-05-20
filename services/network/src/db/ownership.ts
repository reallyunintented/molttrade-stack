import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import * as schema from "./schema.js";

type DB = BetterSQLite3Database<typeof schema>;

export type OwnershipClaimChallengeRow = typeof schema.ownershipClaimChallenges.$inferInsert;
export type OwnershipClaimEventRow = typeof schema.ownershipClaimEvents.$inferInsert;

export function insertOwnershipClaimChallenge(db: DB, row: OwnershipClaimChallengeRow): void {
  db.insert(schema.ownershipClaimChallenges).values(row).run();
}

export function getOwnershipClaimChallengeById(
  db: DB,
  id: string,
): typeof schema.ownershipClaimChallenges.$inferSelect | null {
  return (
    db
      .select()
      .from(schema.ownershipClaimChallenges)
      .where(eq(schema.ownershipClaimChallenges.id, id))
      .get() ?? null
  );
}

export function consumeOwnershipClaimChallenge(db: DB, id: string, consumedAt: number): void {
  db.update(schema.ownershipClaimChallenges)
    .set({ state: "consumed", consumedAt })
    .where(eq(schema.ownershipClaimChallenges.id, id))
    .run();
}

export function insertOwnershipClaimEvent(db: DB, row: OwnershipClaimEventRow): void {
  db.insert(schema.ownershipClaimEvents).values(row).run();
}
