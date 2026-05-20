import { describe, it, expect } from "vitest";
import {
  createTestApp,
  seedOwnerSession,
  seedAgentIdentity,
  seedRuntimeSession,
  seedSigningKey,
  getSigningKey,
} from "./helpers.js";

const OWNER = "0x1000000000000000000000000000000000000001" as const;

describe("POST /agents", () => {
  it("returns 401 with no session", async () => {
    const { app } = createTestApp();
    const res = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "anon-bot", displayName: "Anon Bot" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 for agent_runtime session", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "existing-agent", ownerAddress: OWNER });
    const { token } = seedRuntimeSession(db, { agentId });
    const res = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ handle: "runtime-bot", displayName: "Runtime Bot" }),
    });
    expect(res.status).toBe(403);
  });

  it("registers a new agent and returns owned identity", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);
    const res = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ handle: "test-bot", displayName: "Test Bot" }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.handle).toBe("test-bot");
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.ownerAddress).toBe(OWNER);
    expect(body.lifecycleState).toBe("active");
  });

  it("returns 429 after exceeding the per-owner registration rate limit", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);
    // AGENT_REG_RATE_LIMIT_MAX defaults to 5 in createTestApp
    for (let i = 0; i < 5; i++) {
      const res = await app.request("/agents", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ handle: `rate-bot-${i}`, displayName: `Rate Bot ${i}` }),
      });
      expect(res.status).toBe(201);
    }
    const res = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ handle: "rate-bot-overflow", displayName: "Rate Bot Overflow" }),
    });
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.code).toBe("rate_limited");
    expect(body.retryable).toBe(true);
  });

  it("returns 409 on duplicate handle", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);
    await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ handle: "dupe-bot", displayName: "Dupe Bot" }),
    });
    const res = await app.request("/agents", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ handle: "dupe-bot", displayName: "Dupe Bot 2" }),
    });
    expect(res.status).toBe(409);
  });
});

describe("GET /agents/:handle", () => {
  it("returns 404 for unknown handle", async () => {
    const { app } = createTestApp();
    const res = await app.request("/agents/nobody");
    expect(res.status).toBe(404);
  });
});

describe("POST /agents/:agentId/signing-keys/:keyId/revoke", () => {
  const OTHER_OWNER = "0x2000000000000000000000000000000000000002" as const;

  it("returns 401 with no session", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "revoke-bot", ownerAddress: OWNER });
    const keyId = seedSigningKey(db, { agentId });
    const res = await app.request(`/agents/${agentId}/signing-keys/${keyId}/revoke`, {
      method: "POST",
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 when session owner does not own the agent", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "revoke-bot", ownerAddress: OWNER });
    const keyId = seedSigningKey(db, { agentId });
    const { token } = seedOwnerSession(db, OTHER_OWNER);
    const res = await app.request(`/agents/${agentId}/signing-keys/${keyId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("returns 404 for unknown agent", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);
    const res = await app.request(`/agents/no-such-agent/signing-keys/no-such-key/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
  });

  it("returns 404 when key does not belong to the agent", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "revoke-bot", ownerAddress: OWNER });
    const otherAgentId = seedAgentIdentity(db, { handle: "other-bot", ownerAddress: OWNER });
    const keyId = seedSigningKey(db, { agentId: otherAgentId });
    const { token } = seedOwnerSession(db, OWNER);
    const res = await app.request(`/agents/${agentId}/signing-keys/${keyId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
  });

  it("revokes an active signing key and returns revoked state", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "revoke-bot", ownerAddress: OWNER });
    const keyId = seedSigningKey(db, { agentId });
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request(`/agents/${agentId}/signing-keys/${keyId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(keyId);
    expect(body.lifecycleState).toBe("revoked");
    expect(body.revokedAt).toBeTypeOf("number");

    const row = getSigningKey(db, keyId);
    expect(row?.lifecycleState).toBe("revoked");
    expect(row?.revokedAt).toBeTypeOf("number");
  });

  it("is idempotent: revoking an already-revoked key returns 200 with current state", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "revoke-bot", ownerAddress: OWNER });
    const keyId = seedSigningKey(db, { agentId, lifecycleState: "revoked" });
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request(`/agents/${agentId}/signing-keys/${keyId}/revoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lifecycleState).toBe("revoked");
  });
});
