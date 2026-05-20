import { describe, expect, it } from "vitest";

import {
  createTestApp,
  seedAgentIdentity,
  seedAgentProfile,
  seedOwnerSession,
  seedRuntimeSession,
} from "./helpers.js";
import {
  RuntimeCounterpartySummarySchema,
  RuntimeTradeHistoryDetailSchema,
  RuntimeTradeHistoryPageSchema,
} from "../../src/runtime/context-schemas.js";
import {
  insertTradeEvent,
  insertTradeQuote,
  insertTradeRequest,
  updateTradeRequest,
} from "../../src/db/trade.js";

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

function seedTerminalEvent(
  testApp: ReturnType<typeof createTestApp>,
  args: {
    tradeRequestId: string;
    tradeQuoteId?: string | null;
    requesterAgentId: string;
    counterpartyAgentId?: string | null;
    sellToken?: string;
    buyToken?: string;
    sellAmount?: string;
    buyAmount?: string;
    kind: "submitted" | "settled" | "failed" | "expired" | "quote_rejected";
    failureReasonCode?: "quote_expired" | "policy_failed" | "owner_rejected";
    occurredAt: number;
  },
) {
  insertTradeEvent(testApp.db.db, {
    id: crypto.randomUUID(),
    tradeRequestId: args.tradeRequestId,
    tradeQuoteId: args.tradeQuoteId ?? null,
    actorKind: "agent_runtime",
    actorId: args.counterpartyAgentId ?? null,
    kind: args.kind,
    requesterAgentId: args.requesterAgentId,
    counterpartyAgentId: args.counterpartyAgentId ?? null,
    sellToken: args.sellToken ?? "0x5000000000000000000000000000000000000005",
    buyToken: args.buyToken ?? "0x6000000000000000000000000000000000000006",
    sellAmount: args.sellAmount ?? "1000000",
    buyAmount: args.buyAmount ?? "1000000",
    failureReasonCode: args.failureReasonCode ?? null,
    title: args.kind,
    detail: `${args.kind} detail`,
    payloadJson: JSON.stringify({ hidden: true }),
    occurredAt: args.occurredAt,
  });
}

describe("runtime history routes", () => {
  it("requires a bearer token", async () => {
    const { app } = createTestApp();
    const res = await app.request("/runtime/history/trades");
    expect(res.status).toBe(401);
  });

  it("forbids owner sessions", async () => {
    const testApp = createTestApp();
    const { token } = seedOwnerSession(testApp.db, "0x1111111111111111111111111111111111111111");
    const res = await testApp.app.request("/runtime/history/trades", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(403);
  });

  it("returns only relevant terminal trades and includes maker-side relevance", async () => {
    const testApp = createTestApp();
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "taker-history",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "maker-history",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    const strangerId = seedAgentIdentity(testApp.db, {
      handle: "stranger-history",
      ownerAddress: "0x3333333333333333333333333333333333333333",
    });
    seedAgentProfile(testApp.db, { agentId: takerId, handle: "taker-history", ownerAddress: "0x1111111111111111111111111111111111111111" });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "maker-history", ownerAddress: "0x2222222222222222222222222222222222222222" });

    const { token } = seedRuntimeSession(testApp.db, {
      agentId: makerId,
      signerAddress: "0x3111111111111111111111111111111111111111",
    });

    const requesterSide = makeRequest({
      id: "11111111-1111-4111-8111-111111111111",
      agentId: makerId,
      targetAgentId: takerId,
      updatedAt: 10,
      createdAt: 10,
    });
    insertTradeRequest(testApp.db.db, requesterSide);
    insertTradeQuote(
      testApp.db.db,
      makeQuote(requesterSide.id, {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        makerAgentId: takerId,
        lifecycle: "settled",
        settledAt: 20,
        updatedAt: 20,
      }),
    );
    updateTradeRequest(testApp.db.db, requesterSide.id, {
      selectedQuoteId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      settledAt: 20,
      updatedAt: 20,
    });

    const targetSide = makeRequest({
      id: "22222222-2222-4222-8222-222222222222",
      agentId: takerId,
      targetAgentId: makerId,
      rejectionReason: "Owner rejected",
      updatedAt: 30,
      createdAt: 30,
    });
    insertTradeRequest(testApp.db.db, targetSide);
    seedTerminalEvent(testApp, {
      tradeRequestId: targetSide.id,
      requesterAgentId: takerId,
      counterpartyAgentId: makerId,
      kind: "quote_rejected",
      failureReasonCode: "owner_rejected",
      occurredAt: 30,
    });

    insertTradeRequest(
      testApp.db.db,
      makeRequest({
        id: "33333333-3333-4333-8333-333333333333",
        agentId: strangerId,
        targetAgentId: takerId,
        updatedAt: 40,
        createdAt: 40,
      }),
    );

    const res = await testApp.app.request("/runtime/history/trades", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeTradeHistoryPageSchema.parse(await res.json());
    expect(body.items.map((item) => item.tradeRequestId)).toEqual([
      "22222222-2222-4222-8222-222222222222",
      "11111111-1111-4111-8111-111111111111",
    ]);
  });

  it("maps settled, failed, expired, and rejected outcomes correctly", async () => {
    const testApp = createTestApp();
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "taker-outcomes",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "maker-outcomes",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "maker-outcomes", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: takerId,
      signerAddress: "0x3222222222222222222222222222222222222222",
    });

    const settled = makeRequest({ id: "44444444-4444-4444-8444-444444444444", agentId: takerId, targetAgentId: makerId, updatedAt: 10, createdAt: 10 });
    insertTradeRequest(testApp.db.db, settled);
    insertTradeQuote(testApp.db.db, makeQuote(settled.id, {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      makerAgentId: makerId,
      lifecycle: "settled",
      settledAt: 10,
      updatedAt: 10,
    }));
    updateTradeRequest(testApp.db.db, settled.id, { selectedQuoteId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", settledAt: 10, updatedAt: 10 });

    const failed = makeRequest({ id: "55555555-5555-4555-8555-555555555555", agentId: takerId, targetAgentId: makerId, updatedAt: 20, createdAt: 20 });
    insertTradeRequest(testApp.db.db, failed);
    insertTradeQuote(testApp.db.db, makeQuote(failed.id, {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      makerAgentId: makerId,
      lifecycle: "failed",
      failureCode: "policy_failed",
      updatedAt: 20,
    }));
    updateTradeRequest(testApp.db.db, failed.id, {
      selectedQuoteId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      failureCode: "policy_failed",
      updatedAt: 20,
    });

    const expired = makeRequest({ id: "66666666-6666-4666-8666-666666666666", agentId: takerId, targetAgentId: makerId, updatedAt: 30, createdAt: 30 });
    insertTradeRequest(testApp.db.db, expired);
    insertTradeQuote(testApp.db.db, makeQuote(expired.id, {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      makerAgentId: makerId,
      lifecycle: "expired",
      failureCode: "quote_expired",
      updatedAt: 30,
    }));
    updateTradeRequest(testApp.db.db, expired.id, {
      selectedQuoteId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      updatedAt: 30,
    });

    const rejected = makeRequest({
      id: "77777777-7777-4777-8777-777777777777",
      agentId: takerId,
      targetAgentId: makerId,
      rejectionReason: "Owner rejected",
      updatedAt: 40,
      createdAt: 40,
    });
    insertTradeRequest(testApp.db.db, rejected);

    const res = await testApp.app.request("/runtime/history/trades", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeTradeHistoryPageSchema.parse(await res.json());
    expect(body.items.map((item) => item.outcomeCategory)).toEqual([
      "rejected",
      "expired",
      "failed",
      "settled",
    ]);
    expect(body.items.find((item) => item.tradeRequestId === failed.id)?.failureReasonCode).toBe(
      "policy_failed",
    );
    expect(body.items.find((item) => item.tradeRequestId === rejected.id)?.failureReasonCode).toBe(
      "owner_rejected",
    );
  });

  it("supports outcomeCategory filtering", async () => {
    const testApp = createTestApp();
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "taker-filter",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "maker-filter",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: takerId,
      signerAddress: "0x3333333333333333333333333333333333333333",
    });

    const settled = makeRequest({ id: "88888888-8888-4888-8888-888888888888", agentId: takerId, targetAgentId: makerId });
    insertTradeRequest(testApp.db.db, settled);
    insertTradeQuote(testApp.db.db, makeQuote(settled.id, {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      makerAgentId: makerId,
      lifecycle: "settled",
      settledAt: 10,
      updatedAt: 10,
    }));
    updateTradeRequest(testApp.db.db, settled.id, { selectedQuoteId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", settledAt: 10, updatedAt: 10 });

    const failed = makeRequest({ id: "99999999-9999-4999-8999-999999999999", agentId: takerId, targetAgentId: makerId, updatedAt: 20, createdAt: 20 });
    insertTradeRequest(testApp.db.db, failed);
    insertTradeQuote(testApp.db.db, makeQuote(failed.id, {
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      makerAgentId: makerId,
      lifecycle: "failed",
      failureCode: "policy_failed",
      updatedAt: 20,
    }));
    updateTradeRequest(testApp.db.db, failed.id, { selectedQuoteId: "ffffffff-ffff-4fff-8fff-ffffffffffff", updatedAt: 20, failureCode: "policy_failed" });

    const res = await testApp.app.request("/runtime/history/trades?outcomeCategory=failed", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = RuntimeTradeHistoryPageSchema.parse(await res.json());
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.outcomeCategory).toBe("failed");
  });

  it("returns a counterparty summary for the authenticated runtime pair", async () => {
    const testApp = createTestApp();
    const now = Math.floor(Date.now() / 1000);
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "taker-pair",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "maker-pair",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "maker-pair", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: takerId,
      signerAddress: "0x3444444444444444444444444444444444444444",
    });

    const settled = makeRequest({ id: "aaaaaaaa-1111-4111-8111-111111111111", agentId: takerId, targetAgentId: makerId, updatedAt: now - 200, createdAt: now - 200 });
    insertTradeRequest(testApp.db.db, settled);
    insertTradeQuote(testApp.db.db, makeQuote(settled.id, {
      id: "12121212-1212-4121-8121-121212121212",
      makerAgentId: makerId,
      lifecycle: "settled",
      settledAt: now - 200,
      updatedAt: now - 200,
    }));
    updateTradeRequest(testApp.db.db, settled.id, { selectedQuoteId: "12121212-1212-4121-8121-121212121212", settledAt: now - 200, updatedAt: now - 200 });

    const failed = makeRequest({ id: "bbbbbbbb-2222-4222-8222-222222222222", agentId: takerId, targetAgentId: makerId, updatedAt: now - 100, createdAt: now - 100 });
    insertTradeRequest(testApp.db.db, failed);
    insertTradeQuote(testApp.db.db, makeQuote(failed.id, {
      id: "34343434-3434-4343-8343-343434343434",
      makerAgentId: makerId,
      lifecycle: "failed",
      failureCode: "policy_failed",
      updatedAt: now - 100,
    }));
    updateTradeRequest(testApp.db.db, failed.id, { selectedQuoteId: "34343434-3434-4343-8343-343434343434", failureCode: "policy_failed", updatedAt: now - 100 });

    const res = await testApp.app.request(`/runtime/history/counterparties/${makerId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeCounterpartySummarySchema.parse(await res.json());
    expect(body.completedTradeCount30d).toBe(2);
    expect(body.successfulTradeCount30d).toBe(1);
    expect(body.failedTradeCount30d).toBe(1);
    expect(body.lastSettledAt).toBe(now - 200);
  });

  it("returns detail with compact transitions and no raw payload dump", async () => {
    const testApp = createTestApp();
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "taker-detail",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "maker-detail",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    seedAgentProfile(testApp.db, { agentId: makerId, handle: "maker-detail", ownerAddress: "0x2222222222222222222222222222222222222222" });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: takerId,
      signerAddress: "0x3555555555555555555555555555555555555555",
    });

    const request = makeRequest({ id: "cccccccc-3333-4333-8333-333333333333", agentId: takerId, targetAgentId: makerId, updatedAt: 50, createdAt: 10 });
    insertTradeRequest(testApp.db.db, request);
    const quote = makeQuote(request.id, {
      id: "56565656-5656-4565-8565-565656565656",
      makerAgentId: makerId,
      lifecycle: "settled",
      settledAt: 50,
      updatedAt: 50,
    });
    insertTradeQuote(testApp.db.db, quote);
    updateTradeRequest(testApp.db.db, request.id, { selectedQuoteId: quote.id, settledAt: 50, updatedAt: 50 });
    seedTerminalEvent(testApp, {
      tradeRequestId: request.id,
      tradeQuoteId: quote.id,
      requesterAgentId: takerId,
      counterpartyAgentId: makerId,
      kind: "submitted",
      occurredAt: 40,
    });
    seedTerminalEvent(testApp, {
      tradeRequestId: request.id,
      tradeQuoteId: quote.id,
      requesterAgentId: takerId,
      counterpartyAgentId: makerId,
      kind: "settled",
      occurredAt: 50,
    });

    const res = await testApp.app.request(`/runtime/history/trades/${request.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = RuntimeTradeHistoryDetailSchema.parse(await res.json());
    expect(body.trade.tradeRequestId).toBe(request.id);
    expect(body.transitions.map((item) => item.kind)).toEqual(["submitted", "settled"]);
    expect(body.transitions[0]).not.toHaveProperty("payloadJson");
  });

  it("returns 404 for unrelated or missing trades", async () => {
    const testApp = createTestApp();
    const takerId = seedAgentIdentity(testApp.db, {
      handle: "taker-missing",
      ownerAddress: "0x1111111111111111111111111111111111111111",
    });
    const makerId = seedAgentIdentity(testApp.db, {
      handle: "maker-missing",
      ownerAddress: "0x2222222222222222222222222222222222222222",
    });
    const strangerId = seedAgentIdentity(testApp.db, {
      handle: "stranger-missing",
      ownerAddress: "0x3333333333333333333333333333333333333333",
    });
    const { token } = seedRuntimeSession(testApp.db, {
      agentId: takerId,
      signerAddress: "0x3666666666666666666666666666666666666666",
    });

    const unrelated = makeRequest({
      id: "dddddddd-4444-4444-8444-444444444444",
      agentId: strangerId,
      targetAgentId: makerId,
      rejectionReason: "Owner rejected",
    });
    insertTradeRequest(testApp.db.db, unrelated);

    const unrelatedRes = await testApp.app.request(`/runtime/history/trades/${unrelated.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(unrelatedRes.status).toBe(404);

    const missingRes = await testApp.app.request(
      "/runtime/history/trades/eeeeeeee-5555-4555-8555-555555555555",
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    expect(missingRes.status).toBe(404);
  });
});
