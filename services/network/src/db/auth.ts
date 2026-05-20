import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import * as schema from "./schema.js";

type DB = BetterSQLite3Database<typeof schema>;

export type AuthChallengeRow = typeof schema.authChallenges.$inferInsert;
export type NetworkSessionRow = typeof schema.networkSessions.$inferInsert;

export function insertAuthChallenge(db: DB, row: AuthChallengeRow): void {
  db.insert(schema.authChallenges).values(row).run();
}

export function getAuthChallengeById(
  db: DB,
  id: string,
): typeof schema.authChallenges.$inferSelect | null {
  return (
    db.select().from(schema.authChallenges).where(eq(schema.authChallenges.id, id)).get() ?? null
  );
}

export function consumeAuthChallenge(db: DB, id: string, consumedAt: number): void {
  db.update(schema.authChallenges)
    .set({ state: "consumed", consumedAt })
    .where(eq(schema.authChallenges.id, id))
    .run();
}

export function insertNetworkSession(db: DB, row: NetworkSessionRow): void {
  db.insert(schema.networkSessions).values(row).run();
}

export function getNetworkSessionByTokenHash(
  db: DB,
  tokenHash: string,
): typeof schema.networkSessions.$inferSelect | null {
  return (
    db
      .select()
      .from(schema.networkSessions)
      .where(eq(schema.networkSessions.tokenHash, tokenHash))
      .get() ?? null
  );
}

export function getNetworkSessionById(
  db: DB,
  id: string,
): typeof schema.networkSessions.$inferSelect | null {
  return (
    db
      .select()
      .from(schema.networkSessions)
      .where(eq(schema.networkSessions.id, id))
      .get() ?? null
  );
}

export function revokeNetworkSession(db: DB, id: string, revokedAt: number): void {
  db.update(schema.networkSessions)
    .set({ lifecycleState: "revoked", revokedAt })
    .where(eq(schema.networkSessions.id, id))
    .run();
}
