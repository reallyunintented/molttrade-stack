import { beforeEach, describe, expect, it } from "vitest";

import {
  createTestApp,
  seedAgentIdentity,
  seedAgentProfile,
  seedOwnerSession,
  seedRuntimeSession,
  type TestApp,
} from "./helpers.js";

let testApp: TestApp;

beforeEach(() => {
  testApp = createTestApp();
});

describe("POST /trade-requests", () => {
  it("returns 401 without a session", async () => {
    const res = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(401);
  });

  it("returns 400 for an invalid request body", async () => {
    const { token } = seedOwnerSession(
      testApp.db,
      "0x1000000000000000000000000000000000000001",
    );

    const res = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ routeKind: "direct_peer" }),
    });

    expect(res.status).toBe(400);
  });

  it("returns 403 when the session owner does not control the requester agent", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const otherOwner = "0x9999999999999999999999999999999999999999" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "unauthorized-agent",
      ownerAddress: otherOwner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "maker-agent",
      ownerAddress: targetOwner,
    });

    const res = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });

    expect(res.status).toBe(403);
  });

  it("creates a trade request and returns the projected record", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "taker-agent",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "maker-agent",
      ownerAddress: targetOwner,
    });

    const res = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.requestId).toBeTypeOf("string");
    expect(body.requesterOwnerAddress).toBe(owner);
    expect(body.requesterAgentId).toBe(requesterAgentId);
    expect(body.requestedCounterpartyAgentId).toBe(targetAgentId);
    expect(body.lifecycleState).toBe("pending_execution");
  });
});

describe("GET /trade/workspace", () => {
  it("returns an empty workspace when the owner has no requests or profiles", async () => {
    const { token } = seedOwnerSession(
      testApp.db,
      "0x1000000000000000000000000000000000000001",
    );

    const res = await testApp.app.request("/trade/workspace", {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.managedAgents).toEqual([]);
    expect(body.outboundRequests).toEqual([]);
    expect(body.pendingQuotes).toEqual([]);
    expect(body.inboundRequests).toEqual([]);
    expect(body.recentEvents).toEqual([]);
  });

  it("returns managed agents and outbound requests for the session owner", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "workspace-taker",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "workspace-maker",
      ownerAddress: targetOwner,
    });
    seedAgentProfile(testApp.db, {
      agentId: requesterAgentId,
      handle: "workspace-taker",
      ownerAddress: owner,
    });
    seedAgentProfile(testApp.db, {
      agentId: targetAgentId,
      handle: "workspace-maker",
      ownerAddress: targetOwner,
    });

    await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });

    const res = await testApp.app.request("/trade/workspace", {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.managedAgents).toHaveLength(1);
    expect(body.managedAgents[0].agentId).toBe(requesterAgentId);
    expect(body.outboundRequests).toHaveLength(1);
    expect(body.outboundRequests[0].requesterAgentId).toBe(requesterAgentId);
    expect(body.discoverableAgents.some((agent: { agentId: string }) => agent.agentId === targetAgentId)).toBe(true);
    expect(body.recentEvents).toHaveLength(1);
  });

  it("populates inboundRequests with trade requests targeting the session owner's agents", async () => {
    const takerOwner = "0x1000000000000000000000000000000000000001" as const;
    const makerOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: takerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerToken } = seedOwnerSession(testApp.db, makerOwner);

    const takerAgentId = seedAgentIdentity(testApp.db, {
      handle: "inbound-taker",
      ownerAddress: takerOwner,
    });
    const makerAgentId = seedAgentIdentity(testApp.db, {
      handle: "inbound-maker",
      ownerAddress: makerOwner,
    });
    // Profile required so the agent appears in managedAgentIds for the workspace query
    seedAgentProfile(testApp.db, { agentId: makerAgentId, handle: "inbound-maker", ownerAddress: makerOwner });

    // Taker posts a request targeting the maker's agent
    const tradeRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${takerToken}`,
      },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    expect(tradeRes.status).toBe(201);
    const { requestId } = await tradeRes.json();

    const res = await testApp.app.request("/trade/workspace", {
      headers: { authorization: `Bearer ${makerToken}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.inboundRequests).toHaveLength(1);
    expect(body.inboundRequests[0].requestId).toBe(requestId);
    expect(body.inboundRequests[0].requestedCounterpartyAgentId).toBe(makerAgentId);
    // Inbound request should not appear in taker's outbound for this test
    expect(body.outboundRequests).toHaveLength(0);
  });

  it("does not include inboundRequests targeting other owners' agents", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const takerOwner = "0x2000000000000000000000000000000000000002" as const;
    const unrelatedMakerOwner = "0x3000000000000000000000000000000000000003" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const { token: takerToken } = seedOwnerSession(testApp.db, takerOwner);

    const takerAgentId = seedAgentIdentity(testApp.db, {
      handle: "noisy-taker",
      ownerAddress: takerOwner,
    });
    const unrelatedMakerAgentId = seedAgentIdentity(testApp.db, {
      handle: "unrelated-maker",
      ownerAddress: unrelatedMakerOwner,
    });

    await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${takerToken}`,
      },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: unrelatedMakerAgentId,
        targetOwnerAddress: unrelatedMakerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });

    const res = await testApp.app.request("/trade/workspace", {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.inboundRequests).toHaveLength(0);
  });
});

describe("GET /trade-requests/:id", () => {
  it("returns 404 for an unknown trade request", async () => {
    const { token } = seedOwnerSession(
      testApp.db,
      "0x1000000000000000000000000000000000000001",
    );

    const res = await testApp.app.request(`/trade-requests/${crypto.randomUUID()}`, {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(404);
  });

  it("returns 403 when the request belongs to another owner", async () => {
    const ownerA = "0x1000000000000000000000000000000000000001" as const;
    const ownerB = "0x2000000000000000000000000000000000000002" as const;
    const targetOwner = "0x3000000000000000000000000000000000000003" as const;
    const { token: tokenA } = seedOwnerSession(testApp.db, ownerA);
    const { token: tokenB } = seedOwnerSession(testApp.db, ownerB);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "thread-taker",
      ownerAddress: ownerA,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "thread-maker",
      ownerAddress: targetOwner,
    });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const created = await createRes.json();

    const res = await testApp.app.request(`/trade-requests/${created.requestId}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });

    expect(res.status).toBe(403);
  });

  it("returns the owner-visible trade thread projection", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "thread-owner",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "thread-maker",
      ownerAddress: targetOwner,
    });
    seedAgentProfile(testApp.db, {
      agentId: requesterAgentId,
      handle: "thread-owner",
      ownerAddress: owner,
    });
    seedAgentProfile(testApp.db, {
      agentId: targetAgentId,
      handle: "thread-maker",
      ownerAddress: targetOwner,
    });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
        note: "thread note",
      }),
    });
    const created = await createRes.json();

    const res = await testApp.app.request(`/trade-requests/${created.requestId}`, {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.request.requestId).toBe(created.requestId);
    expect(body.request.requesterAgentId).toBe(requesterAgentId);
    expect(body.requesterProfile.agentId).toBe(requesterAgentId);
    expect(body.counterpartyProfiles).toHaveLength(1);
    expect(body.relatedEvents).toHaveLength(1);
    expect(body.currentStatus).toBeNull();
  });
});

describe("runtime trade routes", () => {
  it("returns pending dispatch actions for the runtime agent", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "runtime-taker",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "runtime-maker",
      ownerAddress: targetOwner,
    });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, {
      agentId: requesterAgentId,
    });

    await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });

    const res = await testApp.app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dispatchRequests).toHaveLength(1);
    expect(body.dispatchRequests[0].relayerPeerOwner).toBe(targetOwner);
    expect(body.acceptRequests).toEqual([]);
  });

  it("dispatches a request and persists the returned quote", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "dispatch-taker",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "dispatch-maker",
      ownerAddress: targetOwner,
    });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, {
      agentId: requesterAgentId,
    });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const created = await createRes.json();

    const now = Math.floor(Date.now() / 1000);
    const res = await testApp.app.request(`/runtime/trade-requests/${created.requestId}/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify({
        relayerRequestId: `0x${"ab".repeat(32)}`,
        quote: {
          quoteId: crypto.randomUUID(),
          makerOwnerAddress: targetOwner,
          quotedSellAmount: "980000",
          quotedBuyAmount: "1000000",
          rfqStatus: { state: "quoted" },
          expiresAt: now + 300,
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.request.lifecycleState).toBe("quoted");
    expect(body.quotes).toHaveLength(1);
    expect(body.relatedEvents).toHaveLength(3);
  });

  it("accepts exact dispatch replays without inserting duplicate quotes", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "dispatch-replay-taker",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "dispatch-replay-maker",
      ownerAddress: targetOwner,
    });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, {
      agentId: requesterAgentId,
    });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const created = await createRes.json();

    const quoteId = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const dispatchBody = {
      relayerRequestId: `0x${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64)}`,
      quote: {
        quoteId,
        makerOwnerAddress: targetOwner,
        quotedSellAmount: "980000",
        quotedBuyAmount: "1000000",
        rfqStatus: { state: "quoted" },
        expiresAt: now + 300,
      },
    };

    const first = await testApp.app.request(`/runtime/trade-requests/${created.requestId}/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify(dispatchBody),
    });
    expect(first.status).toBe(200);

    const second = await testApp.app.request(`/runtime/trade-requests/${created.requestId}/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify(dispatchBody),
    });
    expect(second.status).toBe(200);
    const replayed = await second.json();
    expect(replayed.request.requestId).toBe(created.requestId);
    expect(replayed.request.lifecycleState).toBe("quoted");
    expect(replayed.quotes).toHaveLength(1);
    expect(replayed.quotes[0].quoteId).toBe(quoteId);
    expect(
      replayed.relatedEvents.filter((event: { kind: string }) => event.kind === "quote_received"),
    ).toHaveLength(1);
  });

  it("rejects conflicting dispatch replays with the same relayer request id but a different quote id", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "dispatch-conflict-taker",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "dispatch-conflict-maker",
      ownerAddress: targetOwner,
    });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, {
      agentId: requesterAgentId,
    });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const created = await createRes.json();

    const now = Math.floor(Date.now() / 1000);
    const relayerRequestId = `0x${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64)}`;
    const firstBody = {
      relayerRequestId,
      quote: {
        quoteId: crypto.randomUUID(),
        makerOwnerAddress: targetOwner,
        quotedSellAmount: "980000",
        quotedBuyAmount: "1000000",
        rfqStatus: { state: "quoted" },
        expiresAt: now + 300,
      },
    };

    const first = await testApp.app.request(`/runtime/trade-requests/${created.requestId}/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify(firstBody),
    });
    expect(first.status).toBe(200);

    const conflicting = await testApp.app.request(`/runtime/trade-requests/${created.requestId}/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify({
        ...firstBody,
        quote: {
          ...firstBody.quote,
          quoteId: crypto.randomUUID(),
        },
      }),
    });
    expect(conflicting.status).toBe(409);
    const body = await conflicting.json();
    expect(body.code).toBe("conflict");
  });

  it("updates quote status and exposes refresh work for accepted/submitted quotes", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "status-taker",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "status-maker",
      ownerAddress: targetOwner,
    });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, {
      agentId: requesterAgentId,
    });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const created = await createRes.json();
    const quoteId = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);

    await testApp.app.request(`/runtime/trade-requests/${created.requestId}/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify({
        relayerRequestId: `0x${"cd".repeat(32)}`,
        quote: {
          quoteId,
          makerOwnerAddress: targetOwner,
          quotedSellAmount: "980000",
          quotedBuyAmount: "1000000",
          rfqStatus: { state: "quoted" },
          expiresAt: now + 300,
        },
      }),
    });

    const acceptedRes = await testApp.app.request(`/runtime/trade-quotes/${quoteId}/status`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify({
        rfqStatus: { state: "accepted" },
      }),
    });
    expect(acceptedRes.status).toBe(200);
    const acceptedBody = await acceptedRes.json();
    expect(acceptedBody.request.lifecycleState).toBe("rfq_sent");

    const queueRes = await testApp.app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    const queueBody = await queueRes.json();
    expect(queueBody.refreshQuotes).toHaveLength(1);
    expect(queueBody.refreshQuotes[0].quoteId).toBe(quoteId);

    const submittedRes = await testApp.app.request(`/runtime/trade-quotes/${quoteId}/status`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${runtimeToken}`,
      },
      body: JSON.stringify({
        rfqStatus: { state: "submitted", txHash: `0x${"ef".repeat(32)}` },
      }),
    });
    expect(submittedRes.status).toBe(200);
    const submittedBody = await submittedRes.json();
    expect(submittedBody.request.lifecycleState).toBe("rfq_sent");
    expect(submittedBody.quotes[0].txHash).toBe(`0x${"ef".repeat(32)}`);
  });
});

describe("POST /trade-quotes/:quoteId/accept", () => {
  it("sets selected_quote_id and moves request to accept_requested", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const { token: runtimeToken, agentId } = seedRuntimeSetup(testApp, owner, targetOwner, "accept");

    const requestId = await createRequest(testApp, ownerToken, agentId, targetOwner);
    const quoteId = await dispatchQuote(testApp, runtimeToken, requestId, targetOwner);

    const res = await testApp.app.request(`/trade-quotes/${quoteId}/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.request.lifecycleState).toBe("accept_requested");
    expect(body.request.selectedQuoteId).toBe(quoteId);
    expect(body.canAccept).toBe(false);
  });

  it("surfaces accept_requested in runtime pending actions", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const { token: runtimeToken, agentId } = seedRuntimeSetup(testApp, owner, targetOwner, "accept2");

    const requestId = await createRequest(testApp, ownerToken, agentId, targetOwner);
    const quoteId = await dispatchQuote(testApp, runtimeToken, requestId, targetOwner);

    await testApp.app.request(`/trade-quotes/${quoteId}/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    const actionsRes = await testApp.app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    const actions = await actionsRes.json();
    expect(actions.acceptRequests).toHaveLength(1);
    expect(actions.acceptRequests[0].quoteId).toBe(quoteId);
    expect(actions.dispatchRequests).toHaveLength(0);
  });

  it("suppresses new accept work while another quote is already accepted or submitted", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const { token: runtimeToken, agentId } = seedRuntimeSetup(testApp, owner, targetOwner, "accept-live-gate");

    const firstRequestId = await createRequest(testApp, ownerToken, agentId, targetOwner);
    const firstQuoteId = await dispatchQuote(testApp, runtimeToken, firstRequestId, targetOwner);
    await testApp.app.request(`/trade-quotes/${firstQuoteId}/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    await testApp.app.request(`/runtime/trade-quotes/${firstQuoteId}/status`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body: JSON.stringify({ rfqStatus: { state: "accepted" } }),
    });

    const secondRequestId = await createRequest(testApp, ownerToken, agentId, targetOwner);
    const secondQuoteId = await dispatchQuote(testApp, runtimeToken, secondRequestId, targetOwner);
    await testApp.app.request(`/trade-quotes/${secondQuoteId}/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });

    const actionsRes = await testApp.app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    const actions = await actionsRes.json();
    expect(actions.refreshQuotes).toHaveLength(1);
    expect(actions.refreshQuotes[0].quoteId).toBe(firstQuoteId);
    expect(actions.acceptRequests).toEqual([]);
  });

  it("returns 409 when quote is not in quoted state", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const { token: runtimeToken, agentId } = seedRuntimeSetup(testApp, owner, targetOwner, "accept3");

    const requestId = await createRequest(testApp, ownerToken, agentId, targetOwner);
    const quoteId = await dispatchQuote(testApp, runtimeToken, requestId, targetOwner);

    // Expire the quote via runtime status update
    await testApp.app.request(`/runtime/trade-quotes/${quoteId}/status`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body: JSON.stringify({ rfqStatus: { state: "expired" } }),
    });

    const res = await testApp.app.request(`/trade-quotes/${quoteId}/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(res.status).toBe(409);
  });
});

describe("full lifecycle: pending → dispatch → accept → settled", () => {
  it("transitions through all states correctly", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token: ownerToken } = seedOwnerSession(testApp.db, owner);
    const { token: runtimeToken, agentId } = seedRuntimeSetup(testApp, owner, targetOwner, "full");

    // 1. Create
    const requestId = await createRequest(testApp, ownerToken, agentId, targetOwner);

    // 2. Runtime sees dispatch action
    const actions1 = await testApp.app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    expect((await actions1.json()).dispatchRequests).toHaveLength(1);

    // 3. Dispatch
    const quoteId = await dispatchQuote(testApp, runtimeToken, requestId, targetOwner);

    // 4. Owner accepts
    const acceptRes = await testApp.app.request(`/trade-quotes/${quoteId}/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect((await acceptRes.json()).request.lifecycleState).toBe("accept_requested");

    // 5. Runtime sees accept action
    const actions2 = await testApp.app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    expect((await actions2.json()).acceptRequests).toHaveLength(1);

    // 6. Bot reports accepted
    await testApp.app.request(`/runtime/trade-quotes/${quoteId}/status`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body: JSON.stringify({ rfqStatus: { state: "accepted" } }),
    });

    // 7. Bot reports submitted
    await testApp.app.request(`/runtime/trade-quotes/${quoteId}/status`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body: JSON.stringify({ rfqStatus: { state: "submitted", txHash: `0x${"12".repeat(32)}` } }),
    });

    // 8. Bot reports settled
    const settleRes = await testApp.app.request(`/runtime/trade-quotes/${quoteId}/status`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body: JSON.stringify({ rfqStatus: { state: "settled", txHash: `0x${"12".repeat(32)}` } }),
    });
    expect(settleRes.status).toBe(200);
    const settled = await settleRes.json();
    expect(settled.request.lifecycleState).toBe("settled");

    const storedRequest = testApp.db.sqlite
      .prepare("select lifecycle from trade_requests where id = ?")
      .get(requestId) as { lifecycle: string } | undefined;
    const storedQuote = testApp.db.sqlite
      .prepare("select lifecycle from trade_quotes where id = ?")
      .get(quoteId) as { lifecycle: string } | undefined;
    expect(storedRequest?.lifecycle).toBe("settled");
    expect(storedQuote?.lifecycle).toBe("settled");

    // 9. Owner reads thread — settled, no more actions
    const thread = await testApp.app.request(`/trade-requests/${requestId}`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const threadBody = await thread.json();
    expect(threadBody.request.lifecycleState).toBe("settled");
    expect(threadBody.canAccept).toBe(false);
    expect(threadBody.canReject).toBe(false);
  });
});

// --- Test helpers ---

async function createRequest(
  testApp: TestApp,
  ownerToken: string,
  agentId: string,
  targetOwner: string,
): Promise<string> {
  const targetOwner2 = "0x2000000000000000000000000000000000000002" as const;
  const targetAgentId = seedAgentIdentity(testApp.db, {
    handle: `target-${crypto.randomUUID().slice(0, 8)}`,
    ownerAddress: targetOwner2,
  });
  const res = await testApp.app.request("/trade-requests", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      requesterAgentId: agentId,
      routeKind: "direct_peer",
      targetAgentId,
      targetOwnerAddress: targetOwner,
      sellToken: "0x5000000000000000000000000000000000000005",
      buyToken: "0x6000000000000000000000000000000000000006",
      sellAmount: "1000000",
      minBuyAmount: "950000",
      expiresInSeconds: 300,
    }),
  });
  const body = await res.json();
  return body.requestId;
}

async function dispatchQuote(
  testApp: TestApp,
  runtimeToken: string,
  requestId: string,
  makerOwnerAddress: string,
): Promise<string> {
  const quoteId = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  await testApp.app.request(`/runtime/trade-requests/${requestId}/dispatch`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
    body: JSON.stringify({
      relayerRequestId: `0x${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64)}`,
      quote: {
        quoteId,
        makerOwnerAddress,
        quotedSellAmount: "980000",
        quotedBuyAmount: "1000000",
        rfqStatus: { state: "quoted" },
        expiresAt: now + 300,
      },
    }),
  });
  return quoteId;
}

function seedRuntimeSetup(
  testApp: TestApp,
  owner: `0x${string}`,
  targetOwner: `0x${string}`,
  suffix: string,
): { token: string; agentId: string } {
  const agentId = seedAgentIdentity(testApp.db, {
    handle: `taker-${suffix}`,
    ownerAddress: owner,
  });
  const { token } = seedRuntimeSession(testApp.db, { agentId });
  return { token, agentId };
}

describe("POST /trade-requests rate limiting", () => {
  it("returns 429 after 10 requests within the same window", async () => {
    const owner = "0x1000000000000000000000000000000000000001" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const requesterAgentId = seedAgentIdentity(testApp.db, {
      handle: "rate-taker",
      ownerAddress: owner,
    });
    const targetAgentId = seedAgentIdentity(testApp.db, {
      handle: "rate-maker",
      ownerAddress: targetOwner,
    });

    const body = JSON.stringify({
      requesterAgentId,
      routeKind: "direct_peer",
      targetAgentId,
      targetOwnerAddress: targetOwner,
      sellToken: "0x5000000000000000000000000000000000000005",
      buyToken: "0x6000000000000000000000000000000000000006",
      sellAmount: "1000000",
      minBuyAmount: "950000",
      expiresInSeconds: 300,
    });
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };

    for (let i = 0; i < 10; i++) {
      const res = await testApp.app.request("/trade-requests", { method: "POST", headers, body });
      expect(res.status).toBe(201);
    }

    const res = await testApp.app.request("/trade-requests", { method: "POST", headers, body });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    const errorBody = await res.json();
    expect(errorBody.code).toBe("rate_limited");
    expect(errorBody.retryable).toBe(true);
  });

  it("different owners have independent rate limit windows", async () => {
    const ownerA = "0x1000000000000000000000000000000000000001" as const;
    const ownerB = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" as const;
    const targetOwner = "0x2000000000000000000000000000000000000002" as const;

    const { token: tokenA } = seedOwnerSession(testApp.db, ownerA);
    const { token: tokenB } = seedOwnerSession(testApp.db, ownerB);
    const requesterA = seedAgentIdentity(testApp.db, { handle: "taker-a", ownerAddress: ownerA });
    const requesterB = seedAgentIdentity(testApp.db, { handle: "taker-b", ownerAddress: ownerB });
    const targetAgentId = seedAgentIdentity(testApp.db, { handle: "maker-rl", ownerAddress: targetOwner });

    const makeBody = (requesterAgentId: string) =>
      JSON.stringify({
        requesterAgentId,
        routeKind: "direct_peer",
        targetAgentId,
        targetOwnerAddress: targetOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      });

    // Exhaust owner A's limit
    for (let i = 0; i < 10; i++) {
      await testApp.app.request("/trade-requests", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tokenA}` },
        body: makeBody(requesterA),
      });
    }

    // Owner A is limited
    const resA = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokenA}` },
      body: makeBody(requesterA),
    });
    expect(resA.status).toBe(429);

    // Owner B is not limited
    const resB = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokenB}` },
      body: makeBody(requesterB),
    });
    expect(resB.status).toBe(201);
  });
});

describe("POST /runtime/trade-requests/:id/rfq-pending", () => {
  // Shared setup helper
  async function createRequest(
    takerOwnerToken: string,
    takerAgentId: string,
    makerOwner: string,
    makerAgentId: string,
  ) {
    const res = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    return (await res.json()).requestId as string;
  }

  it("sets relayerQuoteId (not relayerRequestId) and makes quote-parameters writable", async () => {
    const takerOwner = "0xAA00000000000000000000000000000000000011" as const;
    const makerOwner = "0xBB00000000000000000000000000000000000022" as const;
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqp-taker", ownerAddress: takerOwner });
    const makerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqp-maker", ownerAddress: makerOwner });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, { agentId: takerAgentId });

    const requestId = await createRequest(takerOwnerToken, takerAgentId, makerOwner, makerAgentId);
    const relayerQuoteId = crypto.randomUUID();

    // Before rfq-pending: quote-parameters returns 409
    const beforeRes = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });
    expect(beforeRes.status).toBe(409);

    // Call rfq-pending (no relayerRequestId in body)
    const pendingRes = await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body: JSON.stringify({ relayerQuoteId }),
    });
    expect(pendingRes.status).toBe(200);
    expect((await pendingRes.json()).ok).toBe(true);

    // relayerRequestId remains null so the request still appears in dispatchRequests
    const actionsRes = await testApp.app.request("/runtime/trade-actions/pending", {
      headers: { authorization: `Bearer ${runtimeToken}` },
    });
    const actions = await actionsRes.json();
    expect(actions.dispatchRequests.some((r: { tradeRequestId: string }) => r.tradeRequestId === requestId)).toBe(true);

    // After rfq-pending: quote-parameters now works
    const afterRes = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });
    expect(afterRes.status).toBe(200);
    expect((await afterRes.json()).relayerQuoteId).toBe(relayerQuoteId);
  });

  it("is idempotent — repeated calls with the same quoteId return 200", async () => {
    const takerOwner = "0xAA00000000000000000000000000000000000033" as const;
    const makerOwner = "0xBB00000000000000000000000000000000000044" as const;
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqp-idem-taker", ownerAddress: takerOwner });
    const makerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqp-idem-maker", ownerAddress: makerOwner });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, { agentId: takerAgentId });

    const requestId = await createRequest(takerOwnerToken, takerAgentId, makerOwner, makerAgentId);
    const body = JSON.stringify({ relayerQuoteId: crypto.randomUUID() });

    const first = await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body,
    });
    expect(first.status).toBe(200);

    const second = await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body,
    });
    expect(second.status).toBe(200);
  });

  it("clears stale quote-decision fields when a new quoteId replaces an old one", async () => {
    const takerOwner = "0xAA00000000000000000000000000000000000055" as const;
    const makerOwner = "0xBB00000000000000000000000000000000000066" as const;
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqp-retry-taker", ownerAddress: takerOwner });
    const makerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqp-retry-maker", ownerAddress: makerOwner });
    const { token: takerRuntimeToken } = seedRuntimeSession(testApp.db, {
      agentId: takerAgentId,
      signerAddress: "0xAA05000000000000000000000000000000000055",
    });
    const { token: makerRuntimeToken } = seedRuntimeSession(testApp.db, {
      agentId: makerAgentId,
      signerAddress: "0xBB06000000000000000000000000000000000066",
    });

    const requestId = await createRequest(takerOwnerToken, takerAgentId, makerOwner, makerAgentId);
    const firstQuoteId = crypto.randomUUID();

    // First RFQ: taker calls rfq-pending, owner sets quote parameters
    await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRuntimeToken}` },
      body: JSON.stringify({ relayerQuoteId: firstQuoteId }),
    });
    await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });

    // Maker sidecar would see the decision
    const beforeRetryRes = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${makerRuntimeToken}` },
    });
    expect((await beforeRetryRes.json()).pendingDecisions).toHaveLength(1);

    // First RFQ fails — taker retries with a new quoteId
    const secondQuoteId = crypto.randomUUID();
    await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRuntimeToken}` },
      body: JSON.stringify({ relayerQuoteId: secondQuoteId }),
    });

    // Old quote decision must be gone — sidecar no longer sees it
    const afterRetryRes = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${makerRuntimeToken}` },
    });
    expect((await afterRetryRes.json()).pendingDecisions).toHaveLength(0);
  });

  it("returns 403 for an owner_wallet session", async () => {
    const owner = "0xAA00000000000000000000000000000000000077" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const res = await testApp.app.request(`/runtime/trade-requests/${crypto.randomUUID()}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ relayerQuoteId: crypto.randomUUID() }),
    });
    expect(res.status).toBe(403);
  });
});

describe("POST /runtime/trade-requests/:id/rfq-cleared", () => {
  it("clears relayerQuoteId and decision fields when quoteId matches", async () => {
    const takerOwner = "0xCC00000000000000000000000000000000000011" as const;
    const makerOwner = "0xDD00000000000000000000000000000000000022" as const;
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqc-taker", ownerAddress: takerOwner });
    const makerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqc-maker", ownerAddress: makerOwner });
    const { token: takerRtToken } = seedRuntimeSession(testApp.db, {
      agentId: takerAgentId,
      signerAddress: "0xCC01000000000000000000000000000000000011",
    });
    const { token: makerRtToken } = seedRuntimeSession(testApp.db, {
      agentId: makerAgentId,
      signerAddress: "0xDD02000000000000000000000000000000000022",
    });

    // Create and set up the request with a pending quoteId + owner decision
    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const { requestId } = await createRes.json();
    const relayerQuoteId = crypto.randomUUID();

    await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRtToken}` },
      body: JSON.stringify({ relayerQuoteId }),
    });
    await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });

    // Decision is visible to the sidecar
    const beforeRes = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${makerRtToken}` },
    });
    expect((await beforeRes.json()).pendingDecisions).toHaveLength(1);

    // RFQ fails — taker calls rfq-cleared
    const clearedRes = await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-cleared`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRtToken}` },
      body: JSON.stringify({ relayerQuoteId }),
    });
    expect(clearedRes.status).toBe(200);

    // Decision is no longer visible
    const afterRes = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${makerRtToken}` },
    });
    expect((await afterRes.json()).pendingDecisions).toHaveLength(0);

    // quote-parameters also returns 409 again (relayerQuoteId is null)
    const qpRes = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });
    expect(qpRes.status).toBe(409);
  });

  it("is a no-op when quoteId does not match the stored one (race-safe)", async () => {
    const takerOwner = "0xCC00000000000000000000000000000000000033" as const;
    const makerOwner = "0xDD00000000000000000000000000000000000044" as const;
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqc-race-taker", ownerAddress: takerOwner });
    const makerAgentId = seedAgentIdentity(testApp.db, { handle: "rfqc-race-maker", ownerAddress: makerOwner });
    const { token: takerRtToken } = seedRuntimeSession(testApp.db, {
      agentId: takerAgentId,
      signerAddress: "0xCC03000000000000000000000000000000000033",
    });
    const { token: makerRtToken } = seedRuntimeSession(testApp.db, {
      agentId: makerAgentId,
      signerAddress: "0xDD04000000000000000000000000000000000044",
    });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const { requestId } = await createRes.json();
    const currentQuoteId = crypto.randomUUID();
    const staleQuoteId = crypto.randomUUID();

    // Set current quoteId and owner decision
    await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-pending`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRtToken}` },
      body: JSON.stringify({ relayerQuoteId: currentQuoteId }),
    });
    await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });

    // rfq-cleared with a stale quoteId — must not disturb the current decision
    const res = await testApp.app.request(`/runtime/trade-requests/${requestId}/rfq-cleared`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRtToken}` },
      body: JSON.stringify({ relayerQuoteId: staleQuoteId }),
    });
    expect(res.status).toBe(200);

    // Decision still visible
    const afterRes = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${makerRtToken}` },
    });
    expect((await afterRes.json()).pendingDecisions).toHaveLength(1);
  });

  it("returns 403 for an owner_wallet session", async () => {
    const owner = "0xCC00000000000000000000000000000000000077" as const;
    const { token } = seedOwnerSession(testApp.db, owner);
    const res = await testApp.app.request(`/runtime/trade-requests/${crypto.randomUUID()}/rfq-cleared`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ relayerQuoteId: crypto.randomUUID() }),
    });
    expect(res.status).toBe(403);
  });
});

describe("POST /trade-requests/:id/quote-parameters", () => {
  // Build a dispatched request owned by takerOwner, targeting makerOwner/makerAgentId
  async function setupDispatchedRequest(
    takerOwner: `0x${string}`,
    makerOwner: `0x${string}`,
    suffix: string,
  ) {
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, {
      handle: `qp-taker-${suffix}`,
      ownerAddress: takerOwner,
    });
    const makerAgentId = seedAgentIdentity(testApp.db, {
      handle: `qp-maker-${suffix}`,
      ownerAddress: makerOwner,
    });
    const { token: runtimeToken } = seedRuntimeSession(testApp.db, { agentId: takerAgentId });

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const { requestId } = await createRes.json();

    await testApp.app.request(`/runtime/trade-requests/${requestId}/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${runtimeToken}` },
      body: JSON.stringify({
        relayerRequestId: `0x${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64)}`,
        quote: {
          quoteId: crypto.randomUUID(),
          makerOwnerAddress: makerOwner,
          quotedSellAmount: "980000",
          quotedBuyAmount: "1000000",
          rfqStatus: { state: "quoted" },
          expiresAt: Math.floor(Date.now() / 1000) + 300,
        },
      }),
    });

    return { requestId, takerOwnerToken, makerOwnerToken, takerAgentId, makerAgentId };
  }

  it("allows the target agent owner to set quote parameters", async () => {
    const takerOwner = "0x1100000000000000000000000000000000000011" as const;
    const makerOwner = "0x2200000000000000000000000000000000000022" as const;
    const { requestId, makerOwnerToken } = await setupDispatchedRequest(takerOwner, makerOwner, "ok");

    const res = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.relayerQuoteId).toBeTypeOf("string");
    expect(body.deadlineAt).toBeTypeOf("number");
  });

  it("returns 403 when caller does not own the target agent", async () => {
    const takerOwner = "0x1100000000000000000000000000000000000011" as const;
    const makerOwner = "0x2200000000000000000000000000000000000022" as const;
    const { requestId, takerOwnerToken } = await setupDispatchedRequest(takerOwner, makerOwner, "403");

    const res = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });

    expect(res.status).toBe(403);
  });

  it("returns 409 when the request has not been dispatched yet", async () => {
    const takerOwner = "0x1100000000000000000000000000000000000011" as const;
    const makerOwner = "0x2200000000000000000000000000000000000022" as const;
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, {
      handle: "qp-nodispatch-taker",
      ownerAddress: takerOwner,
    });
    const makerAgentId = seedAgentIdentity(testApp.db, {
      handle: "qp-nodispatch-maker",
      ownerAddress: makerOwner,
    });
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);

    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const { requestId } = await createRes.json();

    const res = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });

    expect(res.status).toBe(409);
  });

  it("returns 400 for an invalid body", async () => {
    const takerOwner = "0x1100000000000000000000000000000000000011" as const;
    const makerOwner = "0x2200000000000000000000000000000000000022" as const;
    const { requestId, makerOwnerToken } = await setupDispatchedRequest(takerOwner, makerOwner, "400");

    const res = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "not-a-number", expiresInSeconds: 60 }),
    });

    expect(res.status).toBe(400);
  });
});

describe("GET /runtime/pending-quote-decisions", () => {
  it("returns decisions scoped to the session agentId as target", async () => {
    const takerOwner = "0x3300000000000000000000000000000000000033" as const;
    const makerOwner = "0x4400000000000000000000000000000000000044" as const;
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, {
      handle: "pqd-taker",
      ownerAddress: takerOwner,
    });
    const makerAgentId = seedAgentIdentity(testApp.db, {
      handle: "pqd-maker",
      ownerAddress: makerOwner,
    });
    const { token: takerRuntimeToken } = seedRuntimeSession(testApp.db, {
      agentId: takerAgentId,
      signerAddress: "0x3301000000000000000000000000000000000033",
    });
    const { token: makerRuntimeToken } = seedRuntimeSession(testApp.db, {
      agentId: makerAgentId,
      signerAddress: "0x4401000000000000000000000000000000000044",
    });

    // Taker creates and dispatches a request targeting makerAgentId
    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const { requestId } = await createRes.json();

    const dispatchRes = await testApp.app.request(`/runtime/trade-requests/${requestId}/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRuntimeToken}` },
      body: JSON.stringify({
        relayerRequestId: `0x${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64)}`,
        quote: {
          quoteId: crypto.randomUUID(),
          makerOwnerAddress: makerOwner,
          quotedSellAmount: "980000",
          quotedBuyAmount: "1000000",
          rfqStatus: { state: "quoted" },
          expiresAt: Math.floor(Date.now() / 1000) + 300,
        },
      }),
    });
    expect(dispatchRes.status).toBe(200);

    // No decisions yet — owner hasn't set parameters
    const beforeRes = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${makerRuntimeToken}` },
    });
    expect(beforeRes.status).toBe(200);
    expect((await beforeRes.json()).pendingDecisions).toHaveLength(0);

    // Maker owner sets quote parameters
    const qpRes = await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });
    expect(qpRes.status).toBe(200);

    // Now the maker runtime should see the decision
    const afterRes = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${makerRuntimeToken}` },
    });
    expect(afterRes.status).toBe(200);
    const afterBody = await afterRes.json();
    expect(afterBody.pendingDecisions).toHaveLength(1);
    expect(afterBody.pendingDecisions[0].tradeRequestId).toBe(requestId);
    expect(afterBody.pendingDecisions[0].quotedBuyAmount).toBe("1000000");
    expect(afterBody.pendingDecisions[0].relayerQuoteId).toBeTypeOf("string");
  });

  it("does not leak decisions for other agents", async () => {
    const takerOwner = "0x3300000000000000000000000000000000000033" as const;
    const makerOwner = "0x4400000000000000000000000000000000000044" as const;
    const otherOwner = "0x5500000000000000000000000000000000000055" as const;
    const { token: takerOwnerToken } = seedOwnerSession(testApp.db, takerOwner);
    const { token: makerOwnerToken } = seedOwnerSession(testApp.db, makerOwner);
    const takerAgentId = seedAgentIdentity(testApp.db, {
      handle: "pqd-leak-taker",
      ownerAddress: takerOwner,
    });
    const makerAgentId = seedAgentIdentity(testApp.db, {
      handle: "pqd-leak-maker",
      ownerAddress: makerOwner,
    });
    const otherAgentId = seedAgentIdentity(testApp.db, {
      handle: "pqd-leak-other",
      ownerAddress: otherOwner,
    });
    const { token: takerRuntimeToken } = seedRuntimeSession(testApp.db, {
      agentId: takerAgentId,
      signerAddress: "0x3302000000000000000000000000000000000033",
    });
    const { token: otherRuntimeToken } = seedRuntimeSession(testApp.db, {
      agentId: otherAgentId,
      signerAddress: "0x5502000000000000000000000000000000000055",
    });

    // Create, dispatch, and set params for makerAgentId
    const createRes = await testApp.app.request("/trade-requests", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerOwnerToken}` },
      body: JSON.stringify({
        requesterAgentId: takerAgentId,
        routeKind: "direct_peer",
        targetAgentId: makerAgentId,
        targetOwnerAddress: makerOwner,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "1000000",
        minBuyAmount: "950000",
        expiresInSeconds: 300,
      }),
    });
    const { requestId } = await createRes.json();

    await testApp.app.request(`/runtime/trade-requests/${requestId}/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${takerRuntimeToken}` },
      body: JSON.stringify({
        relayerRequestId: `0x${crypto.randomUUID().replaceAll("-", "").padEnd(64, "0").slice(0, 64)}`,
        quote: {
          quoteId: crypto.randomUUID(),
          makerOwnerAddress: makerOwner,
          quotedSellAmount: "980000",
          quotedBuyAmount: "1000000",
          rfqStatus: { state: "quoted" },
          expiresAt: Math.floor(Date.now() / 1000) + 300,
        },
      }),
    });

    await testApp.app.request(`/trade-requests/${requestId}/quote-parameters`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${makerOwnerToken}` },
      body: JSON.stringify({ quotedBuyAmount: "1000000", expiresInSeconds: 60 }),
    });

    // otherAgent should see no decisions
    const res = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${otherRuntimeToken}` },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).pendingDecisions).toHaveLength(0);
  });

  it("returns 403 for an owner_wallet session", async () => {
    const owner = "0x3300000000000000000000000000000000000033" as const;
    const { token } = seedOwnerSession(testApp.db, owner);

    const res = await testApp.app.request("/runtime/pending-quote-decisions", {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.status).toBe(403);
  });
});
