import { describe, it, expect, beforeEach } from "vitest";
import { createDbClient, type NetworkDatabase } from "../../src/db/client.js";
import {
  insertRuntimeInstance,
  getRuntimeInstanceById,
  listRuntimesByAgent,
  updateRuntimeLifecycle,
  updateRuntimeLastSeen,
  insertSigningKey,
  getActiveAuthKey,
} from "../../src/db/runtime.js";

let database: NetworkDatabase;

beforeEach(() => {
  database = createDbClient(":memory:");
});

function makeRuntime(agentId: string, id = crypto.randomUUID()) {
  const now = Math.floor(Date.now() / 1000);
  return {
    id,
    agentId,
    runtimeKind: "openclaw",
    lifecycleState: "active",
    label: `runtime-${id.slice(0, 8)}`,
    runtimeRole: "taker",
    softwareName: "OpenClaw",
    softwareVersion: null,
    capabilitiesJson: "{}",
    supportedAssetsJson: "[]",
    supportedVenuesJson: "[]",
    lastSeenAt: null,
    createdAt: now,
    updatedAt: now,
  } as const;
}

function makeKey(
  agentId: string,
  runtimeInstanceId: string,
  signerAddress = `0x${crypto.randomUUID().replace(/-/g, "").slice(0, 40)}` as `0x${string}`,
) {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: crypto.randomUUID(),
    agentId,
    runtimeInstanceId,
    scheme: "evm_personal_sign",
    purpose: "network_auth",
    signerAddress,
    lifecycleState: "active",
    createdAt: now,
    revokedAt: null,
  } as const;
}

describe("insertRuntimeInstance + getRuntimeInstanceById", () => {
  it("inserts and retrieves by id", () => {
    const agentId = crypto.randomUUID();
    const row = makeRuntime(agentId);
    insertRuntimeInstance(database.db, row);
    const result = getRuntimeInstanceById(database.db, row.id);
    expect(result?.id).toBe(row.id);
    expect(result?.agentId).toBe(agentId);
    expect(result?.runtimeRole).toBe("taker");
    expect(result?.lifecycleState).toBe("active");
  });

  it("returns null for missing id", () => {
    expect(getRuntimeInstanceById(database.db, crypto.randomUUID())).toBeNull();
  });
});

describe("listRuntimesByAgent", () => {
  it("returns only runtimes for the given agent", () => {
    const agentA = crypto.randomUUID();
    const agentB = crypto.randomUUID();
    const r1 = makeRuntime(agentA);
    const r2 = makeRuntime(agentA);
    const r3 = makeRuntime(agentB);
    insertRuntimeInstance(database.db, r1);
    insertRuntimeInstance(database.db, r2);
    insertRuntimeInstance(database.db, r3);

    const results = listRuntimesByAgent(database.db, agentA);
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.id).sort()).toEqual([r1.id, r2.id].sort());
  });

  it("returns empty array for unknown agent", () => {
    expect(listRuntimesByAgent(database.db, crypto.randomUUID())).toHaveLength(0);
  });
});

describe("updateRuntimeLifecycle", () => {
  it("updates lifecycle state", () => {
    const agentId = crypto.randomUUID();
    const row = makeRuntime(agentId);
    insertRuntimeInstance(database.db, row);
    const updatedAt = row.createdAt + 10;
    updateRuntimeLifecycle(database.db, row.id, "revoked", updatedAt);
    const result = getRuntimeInstanceById(database.db, row.id);
    expect(result?.lifecycleState).toBe("revoked");
    expect(result?.updatedAt).toBe(updatedAt);
  });
});

describe("updateRuntimeLastSeen", () => {
  it("updates lastSeenAt", () => {
    const agentId = crypto.randomUUID();
    const row = makeRuntime(agentId);
    insertRuntimeInstance(database.db, row);
    const ts = row.createdAt + 30;
    updateRuntimeLastSeen(database.db, row.id, ts);
    const result = getRuntimeInstanceById(database.db, row.id);
    expect(result?.lastSeenAt).toBe(ts);
  });
});

describe("getActiveAuthKey", () => {
  it("returns active key for runtime", () => {
    const agentId = crypto.randomUUID();
    const runtime = makeRuntime(agentId);
    insertRuntimeInstance(database.db, runtime);
    const key = makeKey(agentId, runtime.id);
    insertSigningKey(database.db, key);
    const result = getActiveAuthKey(database.db, runtime.id);
    expect(result?.id).toBe(key.id);
    expect(result?.lifecycleState).toBe("active");
  });

  it("returns null when key is revoked", () => {
    const agentId = crypto.randomUUID();
    const runtime = makeRuntime(agentId);
    insertRuntimeInstance(database.db, runtime);
    const key = { ...makeKey(agentId, runtime.id), lifecycleState: "revoked" as const, revokedAt: Math.floor(Date.now() / 1000) };
    insertSigningKey(database.db, key);
    expect(getActiveAuthKey(database.db, runtime.id)).toBeNull();
  });

  it("returns null for unknown runtimeInstanceId", () => {
    expect(getActiveAuthKey(database.db, crypto.randomUUID())).toBeNull();
  });
});
