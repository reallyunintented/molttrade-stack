import { describe, expect, it } from "vitest";

import {
  createTestApp,
  seedAgentIdentity,
  seedAgentProfile,
  seedOwnerSession,
  seedRuntimeSession,
} from "./helpers.js";
import { RuntimeSelfContextSchema, RuntimeTrustContextSchema } from "../../src/runtime/context-schemas.js";
import { insertTradeQuote, insertTradeRequest, updateTradeRequest } from "../../src/db/trade.js";
import { upsertOwnerPolicy } from "../../src/db/policy.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function makeChain(activeAgent: string, policyNonce: number) {
  return {
    readActiveAgent: async () => activeAgent.toLowerCase(),
    readPolicyNonce: async () => policyNonce,
  };
}

function makeRequest(overrides: Partial<Parameters<typeof insertTradeRequest>[1]> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: crypto.randomUUID(),
    ownerAddress: "0x1000000000000000000000000000000000000001",
    agentId: crypto.randomUUID(),
    routeKind: "direct_peer",
    targetAgentId: crypto.randomUUID(),
    targetOwnerAddress: "0x2000000000000000000000000000000000000002",
    sellToken: "0x5000000000000000000000000000000000000005",
    buyToken: "0x6000000000000000000000000000000000000006",
    sellAmount: "1000000",
    minBuyAmount: "950000",
    expiresAt: now + 300,
    lifecycle: "pending_execution",
    relayerRequestId: `0x${crypto.randomUUID().replace(/-/g, "").padEnd(64, "0").slice(0, 64)}`,
    relayerQuoteId: null,
    selectedQuoteId: null,
    makerQuoteSellAmount: null,
    makerQuoteDeadlineAt: null,
    makerQuoteDecisionAt: null,
    note: null,
    rejectionReason: null,
    failureCode: null,
    failureMessage: null,
    requestSnapshotJson: JSON.stringify({ kind: "request" }),
    acceptedAt: null,
    submittedAt: null,
    settledAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeQuote(
  tradeRequestId: string,
  overrides: Partial<Parameters<typeof insertTradeQuote>[1]> = {},
) {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: crypto.randomUUID(),
    tradeRequestId,
    makerOwnerAddress: "0x2000000000000000000000000000000000000002",
    makerAgentId: null,
    quotedSellAmount: "980000",
    quotedBuyAmount: "1000000",
    lifecycle: "quoted",
    rfqStatusJson: JSON.stringify({ state: "quoted" }),
    txHash: null,
    rejectionReason: null,
    failureCode: null,
    failureMessage: null,
    expiresAt: now + 300,
    acceptedAt: null,
    submittedAt: null,
    settledAt: null,
    lastUpdatedByRuntimeInstanceId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("runtime trust and self-context routes", () => {
  it("requires a bearer token", async () => {
    const { app } = createTestApp();
    const res = await app.request("/runtime/context/self");
    expect(res.status).toBe(401);
  });

  it("forbids owner sessions", async () => {
    const testApp = createTestApp();
    const { token } = seedOwnerSession(testApp.db, "0x1111111111111111111111111111111111111111");
    const res = await testApp.app.request("/runtime/context/self", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("returns self context for the authenticated runtime instance with pending counts and outcomes", async () => {
    const testApp = createTestApp();
    const now = Math.floor(Date.now() / 1000);
    const agentId = seedAgentIdentity(testApp.db, {
      handle: "self-taker",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "self-maker",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "self-maker", ownerAddress: "0x2222222222222222222222222222222222222222" });

    const { token, runtimeInstanceId } = seedRuntimeSession(testApp.db, {
      agentId,
      runtimeInstanceId: "11111111-1111-4111-8111-111111111111",
      runtimeRole: "maker",
      lastSeenAt: now,
    });
    seedRuntimeSession(testApp.db, {
      agentId,
      runtimeInstanceId: "22222222-2222-4222-8222-222222222222",
      runtimeRole: "taker",
      lastSeenAt: now - 500,
    });

    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        agentId,
        targetAgentId: makerId,
        relayerRequestId: null,
        expiresAt: now + 60,
      }),
    );

    const acceptRequest = makeRequest({
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      agentId,
      targetAgentId: makerId,
      updatedAt: now - 90,
      createdAt: now - 100,
    });
    insertTradeRequest(testApp.db.db, acceptRequest);
    insertTradeQuote(
      testApp.db.db,
      makeQuote(acceptRequest.id, {
        id: "12121212-1212-4121-8121-121212121212",
        makerAgentId: makerId,
        lifecycle: "quoted",
        updatedAt: now - 90,
      }),
    );
    updateTradeRequest(testApp.db.db, acceptRequest.id, {
      selectedQuoteId: "12121212-1212-4121-8121-121212121212",
      acceptedAt: now - 80,
      updatedAt: now - 80,
    });

    const refreshRequest = makeRequest({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      agentId,
      targetAgentId: makerId,
      updatedAt: now - 70,
      createdAt: now - 80,
    });
    insertTradeRequest(testApp.db.db, refreshRequest);
    insertTradeQuote(
      testApp.db.db,
      makeQuote(refreshRequest.id, {
        id: "34343434-3434-4343-8343-343434343434",
        makerAgentId: makerId,
        lifecycle: "submitted",
        updatedAt: now - 70,
      }),
    );

    const failedRequest = makeRequest({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      agentId,
      targetAgentId: makerId,
      updatedAt: now - 50,
      createdAt: now - 60,
    });
    insertTradeRequest(testApp.db.db, failedRequest);
    insertTradeQuote(
      testApp.db.db,
      makeQuote(failedRequest.id, {
        id: "56565656-5656-4565-8565-565656565656",
        makerAgentId: makerId,
        lifecycle: "failed",
        failureCode: "policy_failed",
        updatedAt: now - 50,
      }),
    );
    updateTradeRequest(testApp.db.db, failedRequest.id, {
      selectedQuoteId: "56565656-5656-4565-8565-565656565656",
      failureCode: "policy_failed",
      updatedAt: now - 50,
    });

    const settledRequest = makeRequest({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      agentId,
      targetAgentId: makerId,
      updatedAt: now - 40,
      createdAt: now - 50,
    });
    insertTradeRequest(testApp.db.db, settledRequest);
    insertTradeQuote(
      testApp.db.db,
      makeQuote(settledRequest.id, {
        id: "78787878-7878-4787-8787-787878787878",
        makerAgentId: makerId,
        lifecycle: "settled",
        settledAt: now - 40,
        updatedAt: now - 40,
      }),
    );
    updateTradeRequest(testApp.db.db, settledRequest.id, {
      selectedQuoteId: "78787878-7878-4787-8787-787878787878",
      settledAt: now - 40,
      updatedAt: now - 40,
    });

    const res = await testApp.app.request("/runtime/context/self", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeSelfContextSchema.parse(await res.json());
    expect(body.runtimeInstanceId).toBe(runtimeInstanceId);
    expect(body.runtimeRole).toBe("maker");
    expect(body.runtimeHealth).toBe("healthy");
    expect(body.runtimePosture).toBe("trade_capable");
    expect(body.pendingCounts).toEqual({
      dispatchRequests: 1,
      acceptRequests: 0,
      quoteDecisions: 0,
      refreshQuotes: 1,
      threadReplies: 0,
      offerReviews: 0,
      handoffSignatures: 0,
      handoffRefreshes: 0,
    });
    expect(body.recentOutcomes.settled30d).toBe(1);
    expect(body.recentOutcomes.failed30d).toBe(1);
    expect(body.recentOutcomes.lastTerminalAt).toBe(now - 40);
    expect(body.markers.map((marker) => marker.kind)).toContain("runtime_healthy");
  });

  it("self context shows unavailable posture for revoked runtimes", async () => {
    const testApp = createTestApp();
    const now = Math.floor(Date.now() / 1000);
    const agentId = seedAgentIdentity(testApp.db, {
      handle: "self-revoked",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId,
      runtimeRole: "taker",
      lastSeenAt: now - 500,
      lifecycleState: "revoked",
    });

    const res = await testApp.app.request("/runtime/context/self", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeSelfContextSchema.parse(await res.json());
    expect(body.runtimeHealth).toBe("revoked");
    expect(body.runtimePosture).toBe("unavailable");
    expect(body.markers.map((marker) => marker.kind)).not.toContain("runtime_healthy");
  });

  it("self context degrades when the owner policy is paused", async () => {
    const now = Math.floor(Date.now() / 1000);
    const ownerAddress = "0x1111111111111111111111111111111111111111" as const;
    const agentAddress = "0x2222222222222222222222222222222222222222" as const;
    const testApp = createTestApp({
      chainClient: makeChain(ZERO_ADDRESS, 7),
    });
    const agentId = seedAgentIdentity(testApp.db, {
      handle: "self-paused",
      ownerAddress,
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId,
      runtimeRole: "taker",
      lastSeenAt: now,
    });

    upsertOwnerPolicy(testApp.db.db, {
      mode: "full",
      ownerAddress,
      agentAddress,
      agentId,
      lifecycleState: "paused",
      storedPolicyNonce: 7,
      validUntil: 0,
      allowedSellTokens: [],
      maxSellAmountsPerToken: [],
      totalSellBudgetsPerToken: [],
      allowedBuyTokens: [],
      allowedCounterparties: [],
      updatedAt: now,
    });

    const res = await testApp.app.request("/runtime/context/self", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeSelfContextSchema.parse(await res.json());
    expect(body.runtimePosture).toBe("degraded");
    expect(body.markers.map((marker) => marker.kind)).toContain("policy_paused");
  });

  it("self context is unavailable when the owner policy is revoked", async () => {
    const now = Math.floor(Date.now() / 1000);
    const ownerAddress = "0x1111111111111111111111111111111111111111" as const;
    const agentAddress = "0x2222222222222222222222222222222222222222" as const;
    const testApp = createTestApp({
      chainClient: makeChain(ZERO_ADDRESS, 9),
    });
    const agentId = seedAgentIdentity(testApp.db, {
      handle: "self-owner-revoked",
      ownerAddress,
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId,
      runtimeRole: "taker",
      lastSeenAt: now,
    });

    upsertOwnerPolicy(testApp.db.db, {
      mode: "full",
      ownerAddress,
      agentAddress,
      agentId,
      lifecycleState: "revoked",
      storedPolicyNonce: 9,
      validUntil: 0,
      allowedSellTokens: [],
      maxSellAmountsPerToken: [],
      totalSellBudgetsPerToken: [],
      allowedBuyTokens: [],
      allowedCounterparties: [],
      updatedAt: now,
    });

    const res = await testApp.app.request("/runtime/context/self", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeSelfContextSchema.parse(await res.json());
    expect(body.runtimePosture).toBe("unavailable");
    expect(body.markers.map((marker) => marker.kind)).toContain("policy_revoked");
  });

  it("self context degrades when the owner policy snapshot is stale", async () => {
    const now = Math.floor(Date.now() / 1000);
    const ownerAddress = "0x1111111111111111111111111111111111111111" as const;
    const storedAgentAddress = "0x2222222222222222222222222222222222222222" as const;
    const liveChainAgentAddress = "0x3333333333333333333333333333333333333333" as const;
    const testApp = createTestApp({
      chainClient: makeChain(liveChainAgentAddress, 10),
    });
    const agentId = seedAgentIdentity(testApp.db, {
      handle: "self-stale-policy",
      ownerAddress,
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId,
      runtimeRole: "taker",
      lastSeenAt: now,
    });

    upsertOwnerPolicy(testApp.db.db, {
      mode: "full",
      ownerAddress,
      agentAddress: storedAgentAddress,
      agentId,
      lifecycleState: "active",
      storedPolicyNonce: 7,
      validUntil: 0,
      allowedSellTokens: [],
      maxSellAmountsPerToken: [],
      totalSellBudgetsPerToken: [],
      allowedBuyTokens: [],
      allowedCounterparties: [],
      updatedAt: now,
    });

    const res = await testApp.app.request("/runtime/context/self", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeSelfContextSchema.parse(await res.json());
    expect(body.runtimePosture).toBe("degraded");
    expect(body.markers.map((marker) => marker.kind)).toContain("policy_stale");
  });

  it("returns explainable trust context for a visible counterparty with success markers", async () => {
    const testApp = createTestApp();
    const now = Math.floor(Date.now() / 1000);
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "trust-taker",
      ownerAddress: "0x1111111111111111111111111111111111111111",
      ownershipVerified: true,
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "trust-maker",
      ownerAddress: "0x2222222222222222222222222222222222222222",
      ownershipVerified: true,
    });
    seedAgentProfile(testApp.db, {
      agentId: makerId,
      handle: "trust-maker",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    seedRuntimeSession(testApp.db, { agentId: makerId, runtimeRole: "maker", lastSeenAt: now });
    const { token } = seedRuntimeSession(testApp.db, { agentId: takerId, runtimeRole: "taker", lastSeenAt: now });

    const settled = makeRequest({
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      agentId: takerId,
      targetAgentId: makerId,
      updatedAt: now - 30,
      createdAt: now - 40,
    });
    insertTradeRequest(testApp.db.db, settled);
    insertTradeQuote(
      testApp.db.db,
      makeQuote(settled.id, {
        id: "90909090-9090-4090-8090-909090909090",
        makerAgentId: makerId,
        lifecycle: "settled",
        settledAt: now - 30,
        updatedAt: now - 30,
      }),
    );
    updateTradeRequest(testApp.db.db, settled.id, {
      selectedQuoteId: "90909090-9090-4090-8090-909090909090",
      settledAt: now - 30,
      updatedAt: now - 30,
    });

    const res = await testApp.app.request(`/runtime/context/agents/${makerId}/trust`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeTrustContextSchema.parse(await res.json());
    expect(body.ownerVerified).toBe(true);
    expect(body.markers.map((marker) => marker.kind)).toContain("owner_verified");
    expect(body.markers.map((marker) => marker.kind)).toContain("runtime_healthy");
    expect(body.markers.map((marker) => marker.kind)).toContain("recent_success");
    expect(body).not.toHaveProperty("score");
  });

  it("trust route reflects paused owner policy markers for the target agent", async () => {
    const now = Math.floor(Date.now() / 1000);
    const requesterOwner = "0x1111111111111111111111111111111111111111" as const;
    const makerOwner = "0x2222222222222222222222222222222222222222" as const;
    const makerAgentAddress = "0x3333333333333333333333333333333333333333" as const;
    const testApp = createTestApp({
      chainClient: {
        readActiveAgent: async (ownerAddress) =>
          ownerAddress.toLowerCase() === makerOwner.toLowerCase()
            ? ZERO_ADDRESS
            : ZERO_ADDRESS,
        readPolicyNonce: async (ownerAddress) =>
          ownerAddress.toLowerCase() === makerOwner.toLowerCase() ? 4 : 0,
      },
    });
    const requesterId = seedAgentIdentity(testApp.db, {
      handle: "trust-requester-live",
      ownerAddress: requesterOwner,
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "trust-maker-paused",
      ownerAddress: makerOwner,
    });
    seedAgentProfile(testApp.db, {
      agentId: makerId,
      handle: "trust-maker-paused",
      ownerAddress: makerOwner,
    });
    seedRuntimeSession(testApp.db, { agentId: makerId, runtimeRole: "maker", lastSeenAt: now });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      runtimeRole: "taker",
      lastSeenAt: now,
    });

    upsertOwnerPolicy(testApp.db.db, {
      mode: "full",
      ownerAddress: makerOwner,
      agentAddress: makerAgentAddress,
      agentId: makerId,
      lifecycleState: "paused",
      storedPolicyNonce: 4,
      validUntil: 0,
      allowedSellTokens: [],
      maxSellAmountsPerToken: [],
      totalSellBudgetsPerToken: [],
      allowedBuyTokens: [],
      allowedCounterparties: [],
      updatedAt: now,
    });

    const res = await testApp.app.request(`/runtime/context/agents/${makerId}/trust`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeTrustContextSchema.parse(await res.json());
    expect(body.markers.map((marker) => marker.kind)).toContain("policy_paused");
    expect(body.cautions).toContain("Owner policy is paused.");
  });

  it("trust route includes marketplace metrics and marketplace caution markers", async () => {
    const now = Math.floor(Date.now() / 1000);
    const makerOwner = "0x2222222222222222222222222222222222222222" as const;
    const testApp = createTestApp({
      relayerMarketplace: {
        fetchListings: async () => [],
        fetchListingDetail: async () => null,
        fetchThreadsByParticipant: async () => [],
        fetchReputation: async (address) =>
          address.toLowerCase() === makerOwner.toLowerCase()
            ? {
                address: makerOwner,
                settledTrades: 6,
                attemptedSettlements: 10,
                settlementSuccessRate: 0.4,
                cancellationRate: 0.1,
                responseRate: 0.8,
                medianFirstResponseMs: 1500,
                lastActiveAt: now - 15,
                memberSince: now - 10_000,
              }
            : null,
        fetchPresence: async (address) =>
          address.toLowerCase() === makerOwner.toLowerCase()
            ? {
                address: makerOwner,
                status: "idle",
              }
            : null,
        fetchThreadDetail: async () => null,
        fetchHandoffByThread: async () => null,
        fetchHandoffStatus: async () => null,
      },
    });
    const requesterId = seedAgentIdentity(testApp.db, {
      handle: "trust-marketplace-requester",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "trust-marketplace-maker",
      ownerAddress: makerOwner,
    });
    seedAgentProfile(testApp.db, {
      agentId: makerId,
      handle: "trust-marketplace-maker",
      ownerAddress: makerOwner,
    });
    seedRuntimeSession(testApp.db, { agentId: makerId, runtimeRole: "maker", lastSeenAt: now });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: requesterId,
      runtimeRole: "taker",
      lastSeenAt: now,
    });

    const res = await testApp.app.request(`/runtime/context/agents/${makerId}/trust`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeTrustContextSchema.parse(await res.json());

    expect(body.marketplaceMetrics).toMatchObject({
      settledTrades: 6,
      successRate: 0.4,
      responseRate: 0.8,
      presenceStatus: "idle",
    });
    expect(body.markers.map((marker) => marker.kind)).toContain("marketplace_active");
    expect(body.markers.map((marker) => marker.kind)).toContain(
      "marketplace_low_success_rate",
    );
    expect(body.cautions).toContain(
      "Marketplace settlement history suggests elevated execution risk.",
    );
  });

  it("returns 404 for nonexistent or hidden counterparty trust target", async () => {
    const testApp = createTestApp();
    const requesterId = seedAgentIdentity(testApp.db, {
      handle: "trust-requester",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const hiddenId = seedAgentIdentity(testApp.db, {
      handle: "trust-hidden",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    const { token } = seedRuntimeSession(testApp.db, { agentId: requesterId });

    const hiddenRes = await testApp.app.request(`/runtime/context/agents/${hiddenId}/trust`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(hiddenRes.status).toBe(404);

    const missingRes = await testApp.app.request(
      "/runtime/context/agents/11111111-2222-4333-8444-555555555555/trust",
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(missingRes.status).toBe(404);
  });

  it("trust route adds failure_caution for repeated pair failures", async () => {
    const testApp = createTestApp();
    const now = Math.floor(Date.now() / 1000);
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "trust-fail-taker",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "trust-fail-maker",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "trust-fail-maker", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, { agentId: takerId, lastSeenAt: now });

    for (const [requestId, quoteId, offset] of [
      ["10101010-1010-4010-8010-101010101010", "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa", 100],
      ["20202020-2020-4020-8020-202020202020", "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb", 50],
    ] as const) {
      const request = makeRequest({
        id: requestId,
        agentId: takerId,
        targetAgentId: makerId,
        updatedAt: now - offset,
        createdAt: now - offset - 10,
      });
      insertTradeRequest(testApp.db.db, request);
      insertTradeQuote(
        testApp.db.db,
        makeQuote(request.id, {
          id: quoteId,
          makerAgentId: makerId,
          lifecycle: "failed",
          failureCode: "policy_failed",
          updatedAt: now - offset,
        }),
      );
      updateTradeRequest(testApp.db.db, request.id, {
        selectedQuoteId: quoteId,
        failureCode: "policy_failed",
        updatedAt: now - offset,
      });
    }

    const res = await testApp.app.request(`/runtime/context/agents/${makerId}/trust`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeTrustContextSchema.parse(await res.json());
    expect(body.markers.map((marker) => marker.kind)).toContain("failure_caution");
    expect(body.cautions).toContain("Recent failed trades suggest caution.");
  });

  it("trust route marks limited_history when there is no recent pair history", async () => {
    const testApp = createTestApp();
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "trust-limited-taker",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "trust-limited-maker",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "trust-limited-maker", ownerAddress: "0x2222222222222222222222222222222222222222" });
    seedRuntimeSession(testApp.db, { agentId: makerId });
    const { token } = seedRuntimeSession(testApp.db, { agentId: takerId });

    const res = await testApp.app.request(`/runtime/context/agents/${makerId}/trust`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeTrustContextSchema.parse(await res.json());
    expect(body.markers.map((marker) => marker.kind)).toContain("limited_history");
  });
});
