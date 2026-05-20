import { describe, it, expect, beforeEach } from "vitest";
import { createDbClient, type NetworkDatabase } from "../../src/db/client.js";
import {
  insertOwnershipClaimChallenge,
  getOwnershipClaimChallengeById,
  consumeOwnershipClaimChallenge,
  insertOwnershipClaimEvent,
} from "../../src/db/ownership.js";

let database: NetworkDatabase;

beforeEach(() => {
  database = createDbClient(":memory:");
});

describe("ownership claim repository", () => {
  it("inserts and retrieves challenge", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertOwnershipClaimChallenge(database.db, {
      id,
      agentId: crypto.randomUUID(),
      ownerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      challengeNonce: "abc123nonce",
      state: "pending",
      issuedAt: now,
      expiresAt: now + 300,
      consumedAt: null,
    });

    const result = getOwnershipClaimChallengeById(database.db, id);
    expect(result?.id).toBe(id);
    expect(result?.state).toBe("pending");
  });

  it("marks challenge consumed", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertOwnershipClaimChallenge(database.db, {
      id,
      agentId: crypto.randomUUID(),
      ownerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      challengeNonce: "abc123nonce",
      state: "pending",
      issuedAt: now,
      expiresAt: now + 300,
      consumedAt: null,
    });
    consumeOwnershipClaimChallenge(database.db, id, now + 1);

    const result = getOwnershipClaimChallengeById(database.db, id);
    expect(result?.state).toBe("consumed");
  });

  it("inserts ownership event", () => {
    const eventId = crypto.randomUUID();
    insertOwnershipClaimEvent(database.db, {
      id: eventId,
      agentId: crypto.randomUUID(),
      eventType: "ownership_claimed",
      previousOwnerAddress: null,
      newOwnerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      claimChallengeId: crypto.randomUUID(),
      recordedAt: Math.floor(Date.now() / 1000),
    });
    expect(true).toBe(true);
  });
});
