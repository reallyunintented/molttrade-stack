import { beforeEach, describe, expect, it } from "vitest";

import {
  createTestApp,
  seedAgentIdentity,
  seedOwnerSession,
  type MockChainClient,
  type TestApp,
} from "./helpers.js";

const OWNER = "0x1000000000000000000000000000000000000001" as const;
const AGENT = "0x2000000000000000000000000000000000000002" as const;
const ZERO = "0x0000000000000000000000000000000000000000";

function makeChain(
  activeAgent: string = ZERO,
  policyNonce: number = 0,
): MockChainClient {
  return {
    readActiveAgent: async () => activeAgent.toLowerCase(),
    readPolicyNonce: async () => policyNonce,
  };
}

describe("GET /chain-config", () => {
  it("returns 4 chain fields with no auth", async () => {
    const { app } = createTestApp();
    const res = await app.request("/chain-config");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      chainId: 8453,
      rpcUrl: "http://localhost:8545",
      policyRegistry: "0x0000000000000000000000000000000000000001",
      settlementContract: "0x0000000000000000000000000000000000000002",
    });
  });
});

describe("GET /owner-policy", () => {
  it("returns 401 without a session", async () => {
    const { app } = createTestApp();
    const res = await app.request("/owner-policy");
    expect(res.status).toBe(401);
  });

  it("returns missing_inactive when no row and chain has zero address", async () => {
    const { app, db } = createTestApp({ chainClient: makeChain(ZERO, 0) });
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-policy", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe("missing_inactive");
    expect(body.snapshot).toBeNull();
    expect(body.chainActiveAgent).toBeNull();
    expect(body.chainNonce).toBe(0);
    expect(body.mayBeStale).toBe(true);
  });

  it("returns missing_active when no row and chain has active agent", async () => {
    const { app, db } = createTestApp({ chainClient: makeChain(AGENT, 1) });
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-policy", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe("missing_active");
    expect(body.snapshot).toBeNull();
    expect(body.chainActiveAgent).toBe(AGENT.toLowerCase());
    expect(body.mayBeStale).toBe(true);
  });

  it("returns cached active when row is fresh and chain is active", async () => {
    const { app, db } = createTestApp({ chainClient: makeChain(AGENT, 1) });
    const { token } = seedOwnerSession(db, OWNER);

    // Write a full policy snapshot first
    await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "full",
        agentAddress: AGENT,
        lifecycleState: "active",
        policyNonce: 1,
        validUntil: 0,
        allowedSellTokens: [],
        maxSellAmountsPerToken: [],
        totalSellBudgetsPerToken: [],
        allowedBuyTokens: [],
        allowedCounterparties: [],
      }),
    });

    const res = await app.request("/owner-policy", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe("cached");
    expect(body.derivedLifecycleState).toBe("active");
    expect(body.mayBeStale).toBe(false);
    expect(body.chainActiveAgent).toBe(AGENT.toLowerCase());
  });

  it("returns cached stale when chain nonce diverged from stored", async () => {
    const { app, db } = createTestApp({ chainClient: makeChain(AGENT, 2) });
    const { token } = seedOwnerSession(db, OWNER);

    await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "full",
        agentAddress: AGENT,
        lifecycleState: "active",
        policyNonce: 1, // stored=1, chain=2 → stale
        validUntil: 0,
        allowedSellTokens: [],
        maxSellAmountsPerToken: [],
        totalSellBudgetsPerToken: [],
        allowedBuyTokens: [],
        allowedCounterparties: [],
      }),
    });

    const res = await app.request("/owner-policy", {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    expect(body.mode).toBe("cached");
    expect(body.derivedLifecycleState).toBe("stale");
    expect(body.mayBeStale).toBe(true);
  });

  it("returns cached paused when chain inactive and stored state is paused", async () => {
    const { app, db } = createTestApp({ chainClient: makeChain(ZERO, 1) });
    const { token } = seedOwnerSession(db, OWNER);

    await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "lifecycle_only",
        agentAddress: AGENT,
        lifecycleState: "paused",
        policyNonce: 1,
      }),
    });

    const res = await app.request("/owner-policy", {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    expect(body.mode).toBe("cached");
    expect(body.derivedLifecycleState).toBe("paused");
    expect(body.chainActiveAgent).toBeNull();
  });

  it("returns cached revoked when chain inactive and stored state is revoked", async () => {
    const { app, db } = createTestApp({ chainClient: makeChain(ZERO, 1) });
    const { token } = seedOwnerSession(db, OWNER);

    await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "lifecycle_only",
        agentAddress: AGENT,
        lifecycleState: "revoked",
        policyNonce: 1,
      }),
    });

    const res = await app.request("/owner-policy", {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    expect(body.mode).toBe("cached");
    expect(body.derivedLifecycleState).toBe("revoked");
  });

  it("returns cached stale when chain inactive and stored state is active", async () => {
    // revokePolicy() does not increment nonce (PolicyRegistry.sol:36), so a
    // stored "active" row can be nonce-aligned after an out-of-band revoke.
    // Returning "stale" here prevents silent revoke/expiry showing as active.
    const { app, db } = createTestApp({ chainClient: makeChain(ZERO, 1) });
    const { token } = seedOwnerSession(db, OWNER);

    await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "full",
        agentAddress: AGENT,
        lifecycleState: "active",
        policyNonce: 1,
        validUntil: 0,
        allowedSellTokens: [],
        maxSellAmountsPerToken: [],
        totalSellBudgetsPerToken: [],
        allowedBuyTokens: [],
        allowedCounterparties: [],
      }),
    });

    const res = await app.request("/owner-policy", {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    expect(body.mode).toBe("cached");
    expect(body.derivedLifecycleState).toBe("stale");
  });
});

describe("PUT /owner-policy", () => {
  let testApp: TestApp;

  beforeEach(() => {
    testApp = createTestApp({ chainClient: makeChain(AGENT, 1) });
  });

  it("mode full persists full snapshot with hasCompleteConfig true", async () => {
    const { app, db } = testApp;
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "full",
        agentAddress: AGENT,
        lifecycleState: "active",
        policyNonce: 1,
        validUntil: 9999999,
        allowedSellTokens: [
          "0xaaaa000000000000000000000000000000000001",
          "0xbbbb000000000000000000000000000000000002",
        ],
        maxSellAmountsPerToken: ["500000000", "750000000"],
        totalSellBudgetsPerToken: ["900000000", "900000000"],
        allowedBuyTokens: ["0xcccc000000000000000000000000000000000003"],
        allowedCounterparties: ["0xdddd000000000000000000000000000000000004"],
        txHash: "0x" + "ab".repeat(32),
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hasCompleteConfig).toBe(true);
    expect(body.agentAddress).toBe(AGENT.toLowerCase());
    expect(body.storedPolicyNonce).toBe(1);
    expect(body.lifecycleState).toBe("active");
  });

  it("mode lifecycle_only on existing row updates lifecycle/nonce and preserves config", async () => {
    const { app, db } = testApp;
    const { token } = seedOwnerSession(db, OWNER);

    // First write a full snapshot
    await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "full",
        agentAddress: AGENT,
        lifecycleState: "active",
        policyNonce: 1,
        validUntil: 9999999,
        allowedSellTokens: ["0xaaaa000000000000000000000000000000000001"],
        maxSellAmountsPerToken: ["500000000"],
        totalSellBudgetsPerToken: ["900000000"],
        allowedBuyTokens: ["0xbbbb000000000000000000000000000000000002"],
        allowedCounterparties: [],
      }),
    });

    // Now pause via lifecycle_only
    const res = await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "lifecycle_only",
        lifecycleState: "paused",
        policyNonce: 1,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lifecycleState).toBe("paused");
    expect(body.hasCompleteConfig).toBe(true); // preserved from full write
    expect(body.maxSellAmountsPerToken).toEqual(["500000000"]); // config preserved
    expect(body.totalSellBudgetsPerToken).toEqual(["900000000"]);
  });

  it.each([
    ["a zero budget", ["0"]],
    ["a missing budget", []],
    ["no budget field", undefined],
  ])("mode full rejects %s", async (_label, totalSellBudgetsPerToken) => {
    const { app, db } = testApp;
    const { token } = seedOwnerSession(db, OWNER);
    const res = await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "full",
        agentAddress: AGENT,
        lifecycleState: "active",
        policyNonce: 1,
        validUntil: 0,
        allowedSellTokens: ["0xaaaa000000000000000000000000000000000001"],
        maxSellAmountsPerToken: ["500"],
        totalSellBudgetsPerToken,
        allowedBuyTokens: ["0xbbbb000000000000000000000000000000000002"],
        allowedCounterparties: [],
      }),
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain("totalSellBudgetsPerToken");
  });

  it("mode lifecycle_only on missing row creates partial row with hasCompleteConfig false", async () => {
    const { app, db } = testApp;
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "lifecycle_only",
        agentAddress: AGENT,
        lifecycleState: "revoked",
        policyNonce: 2,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.hasCompleteConfig).toBe(false); // partial row
    expect(body.lifecycleState).toBe("revoked");
    expect(body.storedPolicyNonce).toBe(2);
  });

  it("rejects full writes when sell-token caps do not line up", async () => {
    const { app, db } = testApp;
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-policy", {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        mode: "full",
        agentAddress: AGENT,
        lifecycleState: "active",
        policyNonce: 1,
        validUntil: 9999999,
        allowedSellTokens: [
          "0xaaaa000000000000000000000000000000000001",
          "0xbbbb000000000000000000000000000000000002",
        ],
        maxSellAmountsPerToken: ["500000000"],
        totalSellBudgetsPerToken: ["900000000"],
        allowedBuyTokens: ["0xcccc000000000000000000000000000000000003"],
        allowedCounterparties: [],
      }),
    });

    expect(res.status).toBe(400);
  });
});

describe("GET /agents?ownerAddress=", () => {
  it("returns 401 with no session", async () => {
    const { app } = createTestApp();
    const res = await app.request("/agents?ownerAddress=0x1234");
    expect(res.status).toBe(401);
  });

  it("returns 400 when ownerAddress query param is missing", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);
    const res = await app.request("/agents", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(400);
  });

  it("returns 403 when ownerAddress does not match session owner", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);
    const res = await app.request(
      "/agents?ownerAddress=0x9999999999999999999999999999999999999999",
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(res.status).toBe(403);
  });

  it("returns owned agent identities including agents with no profile row", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);

    // One agent with no profile, one that we could have given a profile (doesn't matter here)
    seedAgentIdentity(db, { handle: "my-agent-1", ownerAddress: OWNER });
    seedAgentIdentity(db, { handle: "my-agent-2", ownerAddress: OWNER });
    // An agent belonging to someone else — should NOT appear
    seedAgentIdentity(db, {
      handle: "other-agent",
      ownerAddress: "0x9999999999999999999999999999999999999999",
    });

    const res = await app.request(`/agents?ownerAddress=${OWNER}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.agents).toHaveLength(2);
    expect(body.agents.map((a: { handle: string }) => a.handle).sort()).toEqual([
      "my-agent-1",
      "my-agent-2",
    ]);
  });
});
