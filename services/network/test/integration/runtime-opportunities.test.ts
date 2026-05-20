import { describe, expect, it } from "vitest";

import { createTestApp, seedAgentIdentity, seedAgentProfile, seedOwnerSession, seedRuntimeSession } from "./helpers.js";
import { RuntimeOpportunityPageSchema } from "../../src/runtime/context-schemas.js";
import { insertTradeQuote, insertTradeRequest, updateTradeRequest } from "../../src/db/trade.js";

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
    relayerRequestId: null,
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

describe("runtime opportunities route", () => {
  it("requires a bearer token", async () => {
    const { app } = createTestApp();
    const res = await app.request("/runtime/opportunities");
    expect(res.status).toBe(401);
  });

  it("forbids owner sessions", async () => {
    const testApp = createTestApp();
    const { token } = seedOwnerSession(testApp.db, "0x1111111111111111111111111111111111111111");
    const res = await testApp.app.request("/runtime/opportunities", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("returns dispatch_request for pending dispatch work", async () => {
    const testApp = createTestApp();
    const agentId = seedAgentIdentity(testApp.db, { handle: "taker-dispatch", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const counterpartyId = seedAgentIdentity(testApp.db, { handle: "maker-a", ownerAddress: "0x2222222222222222222222222222222222222222" });
    seedAgentProfile(testApp.db, { agentId: counterpartyId, handle: "maker-a", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, { agentId, signerAddress: "0x3111111111111111111111111111111111111111" });

    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        agentId,
        targetAgentId: counterpartyId,
      }),
    );

    const res = await testApp.app.request("/runtime/opportunities", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    expect(body.items.map((item) => item.kind)).toContain("dispatch_request");
  });

  it("returns accept_quote for selected quoted work awaiting accept", async () => {
    const testApp = createTestApp();
    const agentId = seedAgentIdentity(testApp.db, { handle: "taker-accept", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const makerId = seedAgentIdentity(testApp.db, { handle: "maker-b", ownerAddress: "0x2222222222222222222222222222222222222222" });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "maker-b", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, { agentId, signerAddress: "0x3222222222222222222222222222222222222222" });

    const request = makeRequest({
      agentId,
      targetAgentId: makerId,
      relayerRequestId: `0x${"ab".repeat(32)}`,
    });
    insertTradeRequest(testApp.db.db, request);
    const quote = makeQuote(request.id, {
      makerAgentId: makerId,
    });
    insertTradeQuote(testApp.db.db, quote);
    updateTradeRequest(testApp.db.db, request.id, {
      selectedQuoteId: quote.id,
      acceptedAt: Math.floor(Date.now() / 1000),
      updatedAt: Math.floor(Date.now() / 1000),
    });

    const res = await testApp.app.request("/runtime/opportunities?kind=accept_quote", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.kind).toBe("accept_quote");
  });

  it("returns refresh_execution for accepted or submitted quotes", async () => {
    const testApp = createTestApp();
    const agentId = seedAgentIdentity(testApp.db, { handle: "taker-refresh", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const makerId = seedAgentIdentity(testApp.db, { handle: "maker-c", ownerAddress: "0x2222222222222222222222222222222222222222" });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "maker-c", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, { agentId, signerAddress: "0x3333333333333333333333333333333333333333" });

    const request = makeRequest({
      agentId,
      targetAgentId: makerId,
      relayerRequestId: `0x${"cd".repeat(32)}`,
    });
    insertTradeRequest(testApp.db.db, request);
    const quote = makeQuote(request.id, {
      makerAgentId: makerId,
      lifecycle: "submitted",
      rfqStatusJson: JSON.stringify({ state: "submitted" }),
    });
    insertTradeQuote(testApp.db.db, quote);

    const res = await testApp.app.request("/runtime/opportunities?kind=refresh_execution", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.kind).toBe("refresh_execution");
  });

  it("returns quote_decision for maker-side pending quote decisions", async () => {
    const testApp = createTestApp();
    const requesterId = seedAgentIdentity(testApp.db, { handle: "taker-d", ownerAddress: "0x1111111111111111111111111111111111111111" });
    seedAgentProfile(testApp.db, { agentId: requesterId, handle: "taker-d", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const makerId = seedAgentIdentity(testApp.db, { handle: "maker-d", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, { agentId: makerId, signerAddress: "0x3444444444444444444444444444444444444444" });

    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        agentId: requesterId,
        targetAgentId: makerId,
        relayerQuoteId: crypto.randomUUID(),
        makerQuoteSellAmount: "1001000",
        makerQuoteDeadlineAt: Math.floor(Date.now() / 1000) + 120,
        makerQuoteDecisionAt: Math.floor(Date.now() / 1000),
      }),
    );

    const res = await testApp.app.request("/runtime/opportunities?kind=quote_decision", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.kind).toBe("quote_decision");
    expect(body.items[0]?.lastKnownLifecycle).toBe("quote_decision_pending");
  });

  it("orders opportunities by urgency then expiry", async () => {
    const testApp = createTestApp();
    const agentId = seedAgentIdentity(testApp.db, { handle: "taker-order", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const counterpartyId = seedAgentIdentity(testApp.db, { handle: "maker-order", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, { agentId, signerAddress: "0x3555555555555555555555555555555555555555" });

    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "11111111-1111-4111-8111-111111111111",
        agentId,
        targetAgentId: counterpartyId,
        expiresAt: Math.floor(Date.now() / 1000) + 60,
      }),
    );
    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "22222222-2222-4222-8222-222222222222",
        agentId,
        targetAgentId: counterpartyId,
        expiresAt: Math.floor(Date.now() / 1000) + 300,
      }),
    );

    const res = await testApp.app.request("/runtime/opportunities", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    expect(body.items[0]?.tradeRequestId).toBe("11111111-1111-4111-8111-111111111111");
    expect(body.items[1]?.tradeRequestId).toBe("22222222-2222-4222-8222-222222222222");
  });

  it("applies limit after sorting by urgency", async () => {
    const testApp = createTestApp();
    const agentId = seedAgentIdentity(testApp.db, {
      handle: "taker-limit",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const counterpartyId = seedAgentIdentity(testApp.db, {
      handle: "maker-limit",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId,
      signerAddress: "0x3777777777777777777777777777777777777777",
    });

    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "33333333-3333-4333-8333-333333333333",
        agentId,
        targetAgentId: counterpartyId,
        expiresAt: Math.floor(Date.now() / 1000) + 600,
      }),
    );
    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "44444444-4444-4444-8444-444444444444",
        agentId,
        targetAgentId: counterpartyId,
        expiresAt: Math.floor(Date.now() / 1000) + 30,
      }),
    );

    const res = await testApp.app.request("/runtime/opportunities?limit=1", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.tradeRequestId).toBe("44444444-4444-4444-8444-444444444444");
  });

  it("returns only opportunities relevant to the authenticated runtime", async () => {
    const testApp = createTestApp();
    const agentA = seedAgentIdentity(testApp.db, { handle: "taker-a", ownerAddress: "0x1111111111111111111111111111111111111111" });
    const agentB = seedAgentIdentity(testApp.db, { handle: "taker-b", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const counterpartyId = seedAgentIdentity(testApp.db, { handle: "maker-x", ownerAddress: "0x3333333333333333333333333333333333333333" });
    const { token } = seedRuntimeSession(testApp.db, { agentId: agentA, signerAddress: "0x3666666666666666666666666666666666666666" });

    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        agentId: agentA,
        targetAgentId: counterpartyId,
      }),
    );
    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        agentId: agentB,
        targetAgentId: counterpartyId,
      }),
    );

    const res = await testApp.app.request("/runtime/opportunities", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    expect(body.items.map((item) => item.tradeRequestId)).toContain("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(body.items.map((item) => item.tradeRequestId)).not.toContain("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });

  it("returns both RFQ and marketplace opportunity kinds in a mixed page", async () => {
    const ownerAddress = "0x1111111111111111111111111111111111111111";
    const now = Math.floor(Date.now() / 1000);

    const openThread = {
      id: "thread-mixed-001",
      listingId: null,
      initiatorAddress: ownerAddress,
      counterpartyAddress: "0x9999999999999999999999999999999999999999",
      status: "open" as const,
      expiresAt: now + 300,
      createdAt: now - 10,
      updatedAt: now - 10,
    };

    const testApp = createTestApp({
      relayerMarketplace: {
        fetchListings: async () => [],
        fetchListingDetail: async () => null,
        fetchReputation: async () => null,
        fetchPresence: async () => null,
        fetchThreadsByParticipant: async () => [openThread],
        fetchThreadDetail: async () => ({ thread: openThread, messages: [] }),
        fetchHandoffByThread: async () => null,
        fetchHandoffStatus: async () => null,
      },
    });

    const agentId = seedAgentIdentity(testApp.db, {
      handle: "taker-mixed",
      ownerAddress,
    });
    const counterpartyId = seedAgentIdentity(testApp.db, {
      handle: "maker-mixed",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId,
      signerAddress: "0x3888888888888888888888888888888888888888",
    });

    insertTradeRequest(testApp.db.db, makeRequest({ agentId, targetAgentId: counterpartyId }));

    const res = await testApp.app.request("/runtime/opportunities", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeOpportunityPageSchema.parse(await res.json());
    const kinds = body.items.map((item) => item.kind);

    expect(kinds).toContain("dispatch_request");
    expect(kinds).toContain("thread_reply_needed");
  });
});
