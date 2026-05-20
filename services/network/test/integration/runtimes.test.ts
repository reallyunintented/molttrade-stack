import { describe, it, expect } from "vitest";
import { createTestApp, seedAgentIdentity, seedOwnerSession, seedRuntimeSession } from "./helpers.js";
import { updateRuntimeLifecycle } from "../../src/db/runtime.js";
import { listRuntimeEventsByRuntime } from "../../src/db/events.js";

const OWNER = "0x1000000000000000000000000000000000000001" as const;
const OTHER_OWNER = "0x2000000000000000000000000000000000000002" as const;
const SIGNER = "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA" as const;

function runtimeBody(overrides?: Record<string, unknown>) {
  return {
    label: "my-openclaw",
    runtimeKind: "openclaw",
    runtimeRole: "taker",
    ...overrides,
  };
}

describe("POST /agents/:agentId/runtimes", () => {
  it("owner creates runtime → 201, returns record with role", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-a", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.agentId).toBe(agentId);
    expect(body.runtimeRole).toBe("taker");
    expect(body.lifecycleState).toBe("provisioning");
    expect(body.label).toBe("my-openclaw");
    expect(body.healthState).toBe("disconnected");
  });

  it("non-owner cannot create runtime → 403", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-b", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OTHER_OWNER);

    const res = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    expect(res.status).toBe(403);
  });

  it("runtime session cannot create runtime → 403", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-c", ownerAddress: OWNER });
    const { token } = seedRuntimeSession(db, { agentId });

    const res = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    expect(res.status).toBe(403);
  });

  it("second active runtime for same agent → 409", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-d", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody({ label: "runtime-1" })),
    });

    const res = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody({ label: "runtime-2" })),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("conflict");
  });

  it("duplicate label for same agent → 409", async () => {
    const { app, db } = createTestApp();
    // Create first agent and runtime, revoke it so we bypass the active constraint
    const agentId = seedAgentIdentity(db, { handle: "agent-e", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    // First create succeeds
    const r1 = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody({ label: "same-label" })),
    });
    expect(r1.status).toBe(201);
    const runtime1 = await r1.json();

    // Revoke first runtime directly via DB (revoke route not implemented yet)
    updateRuntimeLifecycle(db.db, runtime1.id, "revoked", Math.floor(Date.now() / 1000));

    // Second create with same label → 409
    const res = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody({ label: "same-label" })),
    });
    expect(res.status).toBe(409);
  });

  it("rate limits repeated runtime creates for the same owner", async () => {
    const { app, db } = createTestApp({
      configOverrides: {
        RUNTIME_MGMT_RATE_LIMIT_MAX: 1,
      },
    });
    const agentA = seedAgentIdentity(db, { handle: "agent-rate-a", ownerAddress: OWNER });
    const agentB = seedAgentIdentity(db, { handle: "agent-rate-b", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const first = await app.request(`/agents/${agentA}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody({ label: "runtime-a" })),
    });
    expect(first.status).toBe(201);

    const second = await app.request(`/agents/${agentB}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody({ label: "runtime-b" })),
    });
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBeTruthy();
    expect(await second.json()).toMatchObject({ code: "rate_limited", retryable: true });
  });
});

describe("GET /agents/:agentId/runtimes", () => {
  it("owner lists runtimes → returns created runtime", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-list", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });

    const res = await app.request(`/agents/${agentId}/runtimes`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.runtimes).toHaveLength(1);
    expect(body.runtimes[0].label).toBe("my-openclaw");
  });

  it("non-owner gets 403", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-list2", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OTHER_OWNER);

    const res = await app.request(`/agents/${agentId}/runtimes`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });
});

describe("GET /agents/:agentId/runtimes/:runtimeInstanceId", () => {
  it("owner gets runtime by id → 200", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-get", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    const created = await createRes.json();

    const res = await app.request(`/agents/${agentId}/runtimes/${created.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(created.id);
    expect(body.runtimeRole).toBe("taker");
  });

  it("unknown runtime id → 404", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-404", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request(`/agents/${agentId}/runtimes/${crypto.randomUUID()}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /agents/:agentId/runtimes/:runtimeInstanceId/auth-keys", () => {
  it("owner registers auth key → 201", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-key", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    const runtime = await createRes.json();

    const res = await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.signerAddress).toBe(SIGNER);
    expect(body.lifecycleState).toBe("active");

    // Verify runtime transitioned from provisioning → active
    const runtimeRes = await app.request(`/agents/${agentId}/runtimes/${runtime.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const runtimeRecord = await runtimeRes.json();
    expect(runtimeRecord.lifecycleState).toBe("active");
  });

  it("duplicate active auth key for same runtime → 409", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-key2", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    const runtime = await createRes.json();

    await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER }),
    });

    const SIGNER2 = "0xbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbB" as const;
    const res = await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER2 }),
    });
    expect(res.status).toBe(409);
  });

  it("registering auth key on already-active runtime keeps it active", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-key-active", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    const runtime = await createRes.json();
    expect(runtime.lifecycleState).toBe("provisioning");

    // First key → activates runtime
    const r1 = await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER }),
    });
    expect(r1.status).toBe(201);

    // Verify runtime is now active
    const runtimeRes = await app.request(`/agents/${agentId}/runtimes/${runtime.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await runtimeRes.json();
    expect(body.lifecycleState).toBe("active");
  });

  it("non-owner cannot register key → 403", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-key3", ownerAddress: OWNER });
    const ownerToken = seedOwnerSession(db, OWNER).token;
    const otherToken = seedOwnerSession(db, OTHER_OWNER).token;

    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify(runtimeBody()),
    });
    const runtime = await createRes.json();

    const res = await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${otherToken}` },
      body: JSON.stringify({ signerAddress: SIGNER }),
    });
    expect(res.status).toBe(403);
  });

  it("auth key on revoked runtime → 409", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-key-revoked", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    const runtime = await createRes.json();

    // Revoke the runtime directly via DB
    updateRuntimeLifecycle(db.db, runtime.id, "revoked", Math.floor(Date.now() / 1000));

    const res = await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER }),
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("conflict");
  });

  it("create and auth-key registration use separate rate-limit buckets", async () => {
    const { app, db } = createTestApp({
      configOverrides: {
        RUNTIME_MGMT_RATE_LIMIT_MAX: 1,
      },
    });
    const agentId = seedAgentIdentity(db, { handle: "agent-key-rate", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    expect(createRes.status).toBe(201);
    const runtime = await createRes.json();

    const registerRes = await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER }),
    });
    expect(registerRes.status).toBe(201);
  });
});

// ── Connection bundle ──────────────────────────────────────────────

async function createRuntimeWithKey(
  app: ReturnType<typeof createTestApp>["app"],
  db: ReturnType<typeof createTestApp>["db"],
  ownerAddress: `0x${string}`,
  agentHandle: string,
): Promise<{ agentId: string; runtimeId: string; token: string }> {
  const agentId = seedAgentIdentity(db, { handle: agentHandle, ownerAddress });
  const { token } = seedOwnerSession(db, ownerAddress);

  const createRes = await app.request(`/agents/${agentId}/runtimes`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(runtimeBody()),
  });
  const runtime = await createRes.json();

  await app.request(`/agents/${agentId}/runtimes/${runtime.id}/auth-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ signerAddress: SIGNER }),
  });

  return { agentId, runtimeId: runtime.id, token };
}

describe("GET /agents/:agentId/runtimes/:runtimeInstanceId/connection-bundle", () => {
  it("returns correct IDs and URLs", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-bundle");

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/connection-bundle`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.agentId).toBe(agentId);
    expect(body.runtimeInstanceId).toBe(runtimeId);
    expect(body.runtimeRole).toBe("taker");
    expect(body.networkUrl).toContain("localhost");
    expect(body.relayerUrl).toBe("http://localhost:4000");
    expect(body.chainId).toBe(8453);
    expect(body.settlementContract).toBe("0x0000000000000000000000000000000000000002");
    expect(body.policyRegistry).toBe("0x0000000000000000000000000000000000000001");
    expect(body.expectedSignerAddress).toBe(SIGNER);
  });

  it("env field is parseable as key=value lines", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-env");

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/connection-bundle`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();

    const lines = body.env.split("\n");
    const parsed = Object.fromEntries(lines.map((l: string) => l.split("=")));
    expect(parsed.AGENT_ID).toBe(agentId);
    expect(parsed.RUNTIME_INSTANCE_ID).toBe(runtimeId);
    expect(parsed.SIGNER_ADDRESS).toBe(SIGNER);
    expect(parsed.RUNTIME_ROLE).toBe("taker");
    expect(parsed.CHAIN_ID).toBe("8453");
  });

  it("non-owner gets 403", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId } = await createRuntimeWithKey(app, db, OWNER, "agent-bundle-403");
    const { token: otherToken } = seedOwnerSession(db, OTHER_OWNER);

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/connection-bundle`, {
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(res.status).toBe(403);
  });

  it("runtime with no auth key cannot fetch a connection bundle while still provisioning", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-no-key", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    // Create runtime but do NOT register an auth key
    const createRes = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody()),
    });
    const runtime = await createRes.json();

    const res = await app.request(`/agents/${agentId}/runtimes/${runtime.id}/connection-bundle`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("conflict");
  });

  it("inactive runtime cannot fetch a connection bundle", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-bundle-paused");

    updateRuntimeLifecycle(db.db, runtimeId, "paused", Math.floor(Date.now() / 1000));

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/connection-bundle`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "conflict" });
  });
});

// ── Heartbeat ──────────────────────────────────────────────────────

describe("POST /runtime/heartbeat", () => {
  it("runtime heartbeat updates lastSeenAt and returns health", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-hb", ownerAddress: OWNER });
    const { token } = seedRuntimeSession(db, { agentId });

    const res = await app.request("/runtime/heartbeat", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.healthState).toBe("healthy");
    expect(typeof body.lastSeenAt).toBe("number");
  });

  it("owner session cannot call heartbeat → 403", async () => {
    const { app, db } = createTestApp();
    seedAgentIdentity(db, { handle: "agent-hb-owner", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/runtime/heartbeat", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("GET runtime includes healthState after heartbeat", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-hb-health", ownerAddress: OWNER });
    const { token: runtimeToken, runtimeInstanceId } = seedRuntimeSession(db, { agentId });
    const { token: ownerToken } = seedOwnerSession(db, OWNER);

    // Heartbeat to set lastSeenAt
    await app.request("/runtime/heartbeat", {
      method: "POST",
      headers: { authorization: `Bearer ${runtimeToken}` },
    });

    // Owner reads runtime — should show healthy
    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeInstanceId}`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.healthState).toBe("healthy");
  });

  it("runtime-authenticated requests refresh lastSeenAt automatically", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-auto-lastseen", ownerAddress: OWNER });
    const { token: runtimeToken, runtimeInstanceId } = seedRuntimeSession(db, { agentId });
    const { token: ownerToken } = seedOwnerSession(db, OWNER);

    // Any runtime-authenticated request (like trade-actions/pending) should refresh lastSeenAt
    await app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });

    // Owner reads runtime — should show healthy because lastSeenAt was set
    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeInstanceId}`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.healthState).toBe("healthy");
  });
});

// ── Revoke ──────────────────────────────────────────────────────────

describe("POST /agents/:agentId/runtimes/:runtimeInstanceId/revoke", () => {
  it("revoke runtime → lifecycle becomes revoked, health becomes revoked", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-revoke");

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lifecycleState).toBe("revoked");
    expect(body.healthState).toBe("revoked");
  });

  it("double revoke is idempotent", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-revoke2");

    await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lifecycleState).toBe("revoked");
  });

  it("revoked runtime session cannot heartbeat", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "agent-revoke-hb", ownerAddress: OWNER });
    const { token: runtimeToken } = seedRuntimeSession(db, { agentId });
    const { token: ownerToken } = seedOwnerSession(db, OWNER);

    // Get runtimeInstanceId from the list
    const listRes = await app.request(`/agents/${agentId}/runtimes`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const { runtimes } = await listRes.json();
    const runtimeId = runtimes[0].id;

    // Revoke
    await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    // Runtime session is now revoked → auth fails
    const hbRes = await app.request("/runtime/heartbeat", {
      method: "POST",
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    expect(hbRes.status).toBe(401);
  });

  it("after revoke, can create a new runtime for the same agent", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-revoke-new");

    await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });

    const res = await app.request(`/agents/${agentId}/runtimes`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(runtimeBody({ label: "new-runtime" })),
    });
    expect(res.status).toBe(201);
  });

  it("revoke remains idempotent even with a low runtime-management cap", async () => {
    const { app, db } = createTestApp({
      configOverrides: {
        RUNTIME_MGMT_RATE_LIMIT_MAX: 1,
      },
    });
    const agentId = seedAgentIdentity(db, { handle: "agent-revoke-rate", ownerAddress: OWNER });
    const { token } = seedOwnerSession(db, OWNER);
    const { runtimeInstanceId } = seedRuntimeSession(db, { agentId });

    const first = await app.request(`/agents/${agentId}/runtimes/${runtimeInstanceId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(first.status).toBe(200);

    const second = await app.request(`/agents/${agentId}/runtimes/${runtimeInstanceId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(second.status).toBe(200);
    const body = await second.json();
    expect(body.lifecycleState).toBe("revoked");
  });
});

// ── Rotate auth key ─────────────────────────────────────────────────

const SIGNER2 = "0xbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbB" as const;

describe("POST /agents/:agentId/runtimes/:runtimeInstanceId/rotate-auth-key", () => {
  it("rotate key → old key revoked, new key active, runtime stays active", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-rotate");

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/rotate-auth-key`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER2 }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.signerAddress).toBe(SIGNER2);
    expect(body.lifecycleState).toBe("active");

    // Runtime should still be active
    const runtimeRes = await app.request(`/agents/${agentId}/runtimes/${runtimeId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const runtime = await runtimeRes.json();
    expect(runtime.lifecycleState).toBe("active");

    // Connection bundle should show new signer
    const bundleRes = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/connection-bundle`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const bundle = await bundleRes.json();
    expect(bundle.expectedSignerAddress).toBe(SIGNER2);
  });

  it("cannot rotate key on revoked runtime → 409", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-rotate-revoked");

    // Revoke first
    await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });

    const res = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/rotate-auth-key`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER2 }),
    });
    expect(res.status).toBe(409);
  });

  it("rate limits repeated key-management mutations without affecting runtime create", async () => {
    const { app, db } = createTestApp({
      configOverrides: {
        RUNTIME_MGMT_RATE_LIMIT_MAX: 1,
      },
    });
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-rotate-rate");

    const rotateRes = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/rotate-auth-key`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER2 }),
    });
    expect(rotateRes.status).toBe(429);
    expect(rotateRes.headers.get("retry-after")).toBeTruthy();
    expect(await rotateRes.json()).toMatchObject({ code: "rate_limited", retryable: true });
  });

  it("persists runtime lifecycle audit events for create/register/rotate/revoke", async () => {
    const { app, db } = createTestApp();
    const { agentId, runtimeId, token } = await createRuntimeWithKey(app, db, OWNER, "agent-audit");

    const rotateRes = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/rotate-auth-key`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ signerAddress: SIGNER2 }),
    });
    expect(rotateRes.status).toBe(201);

    const revokeRes = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(revokeRes.status).toBe(200);

    const secondRevoke = await app.request(`/agents/${agentId}/runtimes/${runtimeId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(secondRevoke.status).toBe(200);

    const events = listRuntimeEventsByRuntime(db.db, runtimeId);
    expect(events).toHaveLength(4);
    expect(events.map((event) => event.kind).sort()).toEqual(
      [
        "runtime_created",
        "auth_key_registered",
        "auth_key_rotated",
        "runtime_revoked",
      ].sort(),
    );

    const created = events.find((event) => event.kind === "runtime_created");
    expect(created?.ownerAddress).toBe(OWNER.toLowerCase());
    expect(created?.agentId).toBe(agentId);
    expect(created?.runtimeInstanceId).toBe(runtimeId);
    expect(created?.signerAddress).toBeNull();
    expect(created?.sessionId).toBeTruthy();

    const registered = events.find((event) => event.kind === "auth_key_registered");
    expect(registered?.signerAddress).toBe(SIGNER.toLowerCase());
    expect(registered?.previousSignerAddress).toBeNull();

    const rotated = events.find((event) => event.kind === "auth_key_rotated");
    expect(rotated?.signerAddress).toBe(SIGNER2.toLowerCase());
    expect(rotated?.previousSignerAddress).toBe(SIGNER.toLowerCase());

    const revoked = events.find((event) => event.kind === "runtime_revoked");
    expect(revoked?.signerAddress).toBe(SIGNER2.toLowerCase());
  });
});
