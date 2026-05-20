import { describe, it, expect, beforeEach } from "vitest";
import { createDbClient, type NetworkDatabase } from "../../src/db/client.js";
import {
  getAgentIdentityById,
  getAgentIdentityByHandle,
  insertAgentIdentity,
  markAgentOwnershipVerified,
  updateAgentOwner,
} from "../../src/db/identity.js";

let database: NetworkDatabase;

beforeEach(() => {
  database = createDbClient(":memory:");
});

describe("agent identity repository", () => {
  it("inserts and retrieves by id", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertAgentIdentity(database.db, {
      id,
      handle: "test-agent",
      displayName: "Test Agent",
      bio: null,
      avatarUrl: null,
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: null,
      createdAt: now,
      updatedAt: now,
    });

    const result = getAgentIdentityById(database.db, id);
    expect(result?.handle).toBe("test-agent");
    expect(result?.lifecycleState).toBe("active");
  });

  it("retrieves by handle", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertAgentIdentity(database.db, {
      id,
      handle: "lookup-handle",
      displayName: "Lookup",
      bio: null,
      avatarUrl: null,
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: null,
      createdAt: now,
      updatedAt: now,
    });

    const result = getAgentIdentityByHandle(database.db, "lookup-handle");
    expect(result?.id).toBe(id);
  });

  it("updates owner address", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    const owner = "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA" as const;
    insertAgentIdentity(database.db, {
      id,
      handle: "owned-agent",
      displayName: "Owned",
      bio: null,
      avatarUrl: null,
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: null,
      createdAt: now,
      updatedAt: now,
    });
    updateAgentOwner(database.db, id, owner, now + 1);

    const result = getAgentIdentityById(database.db, id);
    expect(result?.ownerAddress?.toLowerCase()).toBe(owner.toLowerCase());
  });

  it("returns null for missing id", () => {
    expect(getAgentIdentityById(database.db, crypto.randomUUID())).toBeNull();
  });

  it("marks ownership as verified", () => {
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertAgentIdentity(database.db, {
      id,
      handle: "verified-agent",
      displayName: "Verified",
      bio: null,
      avatarUrl: null,
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA",
      ownershipVerified: 0,
      ownershipVerifiedAt: null,
      createdAt: now,
      updatedAt: now,
    });

    markAgentOwnershipVerified(database.db, id, now + 5, now + 5);

    const result = getAgentIdentityById(database.db, id);
    expect(result?.ownershipVerified).toBe(1);
    expect(result?.ownershipVerifiedAt).toBe(now + 5);
  });
});
