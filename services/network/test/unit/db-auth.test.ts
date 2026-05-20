import { describe, it, expect, beforeEach } from "vitest";
import { createDbClient, type NetworkDatabase } from "../../src/db/client.js";
import {
  insertAuthChallenge,
  getAuthChallengeById,
  consumeAuthChallenge,
  insertNetworkSession,
  getNetworkSessionByTokenHash,
  revokeNetworkSession,
} from "../../src/db/auth.js";
import {
  generateChallengeNonce,
  generateSessionToken,
  hashSessionToken,
} from "../../src/auth/protocol.js";

let database: NetworkDatabase;

beforeEach(() => {
  database = createDbClient(":memory:");
});

describe("auth challenge repository", () => {
  it("inserts and retrieves owner-wallet challenge", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertAuthChallenge(database.db, {
      id,
      subjectKind: "owner_wallet",
      agentId: null,
      runtimeInstanceId: null,
      ownerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      signerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      challengeKind: "sign_in",
      challengeNonce: generateChallengeNonce(),
      state: "pending",
      issuedAt: now,
      expiresAt: now + 300,
      consumedAt: null,
    });

    const result = getAuthChallengeById(database.db, id);
    expect(result?.id).toBe(id);
    expect(result?.state).toBe("pending");
  });

  it("marks challenge consumed", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertAuthChallenge(database.db, {
      id,
      subjectKind: "owner_wallet",
      agentId: null,
      runtimeInstanceId: null,
      ownerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      signerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      challengeKind: "sign_in",
      challengeNonce: generateChallengeNonce(),
      state: "pending",
      issuedAt: now,
      expiresAt: now + 300,
      consumedAt: null,
    });
    consumeAuthChallenge(database.db, id, now + 1);

    const result = getAuthChallengeById(database.db, id);
    expect(result?.state).toBe("consumed");
    expect(result?.consumedAt).toBe(now + 1);
  });
});

describe("network session repository", () => {
  it("inserts and retrieves session by token hash", () => {
    const now = Math.floor(Date.now() / 1000);
    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const id = crypto.randomUUID();

    insertNetworkSession(database.db, {
      id,
      subjectKind: "owner_wallet",
      agentId: null,
      runtimeInstanceId: null,
      ownerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      signerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      tokenHash,
      lifecycleState: "active",
      issuedAt: now,
      expiresAt: now + 86400,
      revokedAt: null,
      lastSeenAt: now,
    });

    const result = getNetworkSessionByTokenHash(database.db, tokenHash);
    expect(result?.id).toBe(id);
    expect(result?.lifecycleState).toBe("active");
  });

  it("revokes a session", () => {
    const now = Math.floor(Date.now() / 1000);
    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const id = crypto.randomUUID();

    insertNetworkSession(database.db, {
      id,
      subjectKind: "owner_wallet",
      agentId: null,
      runtimeInstanceId: null,
      ownerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      signerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      tokenHash,
      lifecycleState: "active",
      issuedAt: now,
      expiresAt: now + 86400,
      revokedAt: null,
      lastSeenAt: now,
    });
    revokeNetworkSession(database.db, id, now + 1);

    const result = getNetworkSessionByTokenHash(database.db, tokenHash);
    expect(result?.lifecycleState).toBe("revoked");
  });
});
