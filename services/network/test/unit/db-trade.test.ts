import { beforeEach, describe, expect, it } from "vitest";

import { createDbClient } from "../../src/db/client.js";
import type { NetworkDatabase } from "../../src/db/client.js";
import {
  computeRequestLifecycle,
  getTradeQuoteById,
  getTradeRequestById,
  insertTradeEvent,
  insertTradeQuote,
  insertTradeRequest,
  listTradeEventsByRequest,
  listTradeQuotesByRequest,
  listTradeRequestsByAgent,
  listTradeRequestsByOwner,
  updateTradeQuoteStatus,
  updateTradeRequest,
} from "../../src/db/trade.js";

let database: NetworkDatabase;

const OWNER = "0x1000000000000000000000000000000000000001";
const TARGET_OWNER = "0x2000000000000000000000000000000000000002";

function makeRequest(
  overrides: Partial<Parameters<typeof insertTradeRequest>[1]> = {},
): Parameters<typeof insertTradeRequest>[1] {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: crypto.randomUUID(),
    ownerAddress: OWNER,
    agentId: crypto.randomUUID(),
    routeKind: "direct_peer",
    targetAgentId: crypto.randomUUID(),
    targetOwnerAddress: TARGET_OWNER,
    sellToken: "0x5000000000000000000000000000000000000005",
    buyToken: "0x6000000000000000000000000000000000000006",
    sellAmount: "1000000",
    minBuyAmount: "950000",
    expiresAt: now + 300,
    lifecycle: "pending_execution",
    relayerRequestId: null,
    selectedQuoteId: null,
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

beforeEach(() => {
  database = createDbClient(":memory:");
});

describe("trade tables migration", () => {
  it("creates trade_requests, trade_quotes, and trade_events tables", () => {
    const { sqlite } = createDbClient(":memory:");

    const rows = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tables = rows.map((row) => row.name);

    expect(tables).toContain("trade_requests");
    expect(tables).toContain("trade_quotes");
    expect(tables).toContain("trade_events");
  });

  it("adds analytics contract columns on trade_events", () => {
    const { sqlite } = createDbClient(":memory:");

    const columns = sqlite
      .prepare("PRAGMA table_info(trade_events)")
      .all() as Array<{ name: string }>;
    const names = columns.map((column) => column.name);

    expect(names).toContain("requester_agent_id");
    expect(names).toContain("counterparty_agent_id");
    expect(names).toContain("sell_token");
    expect(names).toContain("buy_token");
    expect(names).toContain("sell_amount");
    expect(names).toContain("buy_amount");
    expect(names).toContain("failure_reason_code");
  });
});

describe("trade repository", () => {
  it("inserts and retrieves trade requests", () => {
    const row = makeRequest();
    insertTradeRequest(database.db, row);

    const result = getTradeRequestById(database.db, row.id);
    expect(result?.id).toBe(row.id);
    expect(result?.ownerAddress).toBe(OWNER);
  });

  it("lists trade requests by owner and agent", () => {
    const first = makeRequest({ updatedAt: 10, createdAt: 10 });
    const second = makeRequest({ updatedAt: 20, createdAt: 20, agentId: first.agentId });
    insertTradeRequest(database.db, first);
    insertTradeRequest(database.db, second);

    expect(listTradeRequestsByOwner(database.db, OWNER).map((row) => row.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect(listTradeRequestsByAgent(database.db, first.agentId).map((row) => row.id)).toEqual([
      second.id,
      first.id,
    ]);
  });

  it("updates a trade request", () => {
    const row = makeRequest();
    insertTradeRequest(database.db, row);

    updateTradeRequest(database.db, row.id, {
      relayerRequestId: `0x${"ab".repeat(32)}`,
      updatedAt: row.updatedAt + 10,
    });

    const result = getTradeRequestById(database.db, row.id);
    expect(result?.relayerRequestId).toBe(`0x${"ab".repeat(32)}`);
    expect(result?.updatedAt).toBe(row.updatedAt + 10);
  });

  it("inserts, lists, and updates trade quotes", () => {
    const request = makeRequest();
    insertTradeRequest(database.db, request);

    const now = Math.floor(Date.now() / 1000);
    const quoteId = crypto.randomUUID();
    insertTradeQuote(database.db, {
      id: quoteId,
      tradeRequestId: request.id,
      makerOwnerAddress: TARGET_OWNER,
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
    });

    updateTradeQuoteStatus(database.db, quoteId, {
      lifecycle: "settled",
      rfqStatusJson: JSON.stringify({ state: "settled", txHash: "0xdeadbeef" }),
      txHash: "0xdeadbeef",
      settledAt: now + 60,
      updatedAt: now + 60,
      lastUpdatedByRuntimeInstanceId: "runtime-1",
    });

    const quotes = listTradeQuotesByRequest(database.db, request.id);
    const quote = getTradeQuoteById(database.db, quoteId);
    expect(quotes).toHaveLength(1);
    expect(quote?.lifecycle).toBe("settled");
    expect(quote?.txHash).toBe("0xdeadbeef");
    expect(quote?.settledAt).toBe(now + 60);
  });

  it("inserts and lists trade events", () => {
    const request = makeRequest();
    insertTradeRequest(database.db, request);

    insertTradeEvent(database.db, {
      id: crypto.randomUUID(),
      tradeRequestId: request.id,
      tradeQuoteId: null,
      actorKind: "owner_wallet",
      actorId: OWNER,
      kind: "request_created",
      requesterAgentId: request.agentId,
      counterpartyAgentId: request.targetAgentId,
      sellToken: request.sellToken,
      buyToken: request.buyToken,
      sellAmount: request.sellAmount,
      buyAmount: request.minBuyAmount,
      failureReasonCode: null,
      title: "Trade requested",
      detail: "Owner created a trade request",
      payloadJson: null,
      occurredAt: request.createdAt,
    });

    const events = listTradeEventsByRequest(database.db, request.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe("request_created");
    expect(events[0]?.requesterAgentId).toBe(request.agentId);
    expect(events[0]?.counterpartyAgentId).toBe(request.targetAgentId);
    expect(events[0]?.sellAmount).toBe(request.sellAmount);
    expect(events[0]?.failureReasonCode).toBeNull();
  });

  it("stores typed failure reason codes on trade events", () => {
    const request = makeRequest();
    insertTradeRequest(database.db, request);

    insertTradeEvent(database.db, {
      id: crypto.randomUUID(),
      tradeRequestId: request.id,
      tradeQuoteId: null,
      actorKind: "agent_runtime",
      actorId: "runtime-1",
      kind: "failed",
      requesterAgentId: request.agentId,
      counterpartyAgentId: request.targetAgentId,
      sellToken: request.sellToken,
      buyToken: request.buyToken,
      sellAmount: request.sellAmount,
      buyAmount: request.minBuyAmount,
      failureReasonCode: "simulation_failed",
      title: "Quote failed",
      detail: "Relayer simulation failed",
      payloadJson: null,
      occurredAt: request.createdAt + 1,
    });

    const events = listTradeEventsByRequest(database.db, request.id);
    expect(events[0]?.kind).toBe("failed");
    expect(events[0]?.failureReasonCode).toBe("simulation_failed");
  });
});

describe("computeRequestLifecycle", () => {
  it("returns pending_execution when no relayer request exists", () => {
    expect(
      computeRequestLifecycle(
        {
          relayerRequestId: null,
          selectedQuoteId: null,
          acceptedAt: null,
          rejectionReason: null,
        },
        [],
      ),
    ).toBe("pending_execution");
  });

  it("returns rfq_sent when relayer request exists but there are no quotes", () => {
    expect(
      computeRequestLifecycle(
        {
          relayerRequestId: `0x${"ab".repeat(32)}`,
          selectedQuoteId: null,
          acceptedAt: null,
          rejectionReason: null,
        },
        [],
      ),
    ).toBe("rfq_sent");
  });

  it("returns quoted when a live quote exists", () => {
    const request = {
      relayerRequestId: `0x${"ab".repeat(32)}`,
      selectedQuoteId: null,
      acceptedAt: null,
      rejectionReason: null,
    };
    expect(
      computeRequestLifecycle(request, [
        { id: "quote-1", lifecycle: "quoted" },
      ]),
    ).toBe("quoted");
  });

  it("returns accept_requested when owner accepted the selected quote but relayer has not", () => {
    expect(
      computeRequestLifecycle(
        {
          relayerRequestId: `0x${"ab".repeat(32)}`,
          selectedQuoteId: "quote-1",
          acceptedAt: Math.floor(Date.now() / 1000),
          rejectionReason: null,
        },
        [{ id: "quote-1", lifecycle: "quoted" }],
      ),
    ).toBe("accept_requested");
  });

  it("returns the selected quote terminal or execution state when present", () => {
    const request = {
      relayerRequestId: `0x${"ab".repeat(32)}`,
      selectedQuoteId: "quote-1",
      acceptedAt: Math.floor(Date.now() / 1000),
      rejectionReason: null,
    };

    expect(computeRequestLifecycle(request, [{ id: "quote-1", lifecycle: "accepted" }])).toBe(
      "accepted",
    );
    expect(computeRequestLifecycle(request, [{ id: "quote-1", lifecycle: "submitted" }])).toBe(
      "submitted",
    );
    expect(computeRequestLifecycle(request, [{ id: "quote-1", lifecycle: "settled" }])).toBe(
      "settled",
    );
    expect(computeRequestLifecycle(request, [{ id: "quote-1", lifecycle: "failed" }])).toBe(
      "failed",
    );
    expect(computeRequestLifecycle(request, [{ id: "quote-1", lifecycle: "expired" }])).toBe(
      "expired",
    );
  });

  it("returns rejected when local rejection is recorded and no selected quote state supersedes it", () => {
    expect(
      computeRequestLifecycle(
        {
          relayerRequestId: null,
          selectedQuoteId: null,
          acceptedAt: null,
          rejectionReason: "Owner rejected",
        },
        [],
      ),
    ).toBe("rejected");
  });

  it("returns rfq_sent when all unselected quotes are terminal", () => {
    expect(
      computeRequestLifecycle(
        {
          relayerRequestId: `0x${"ab".repeat(32)}`,
          selectedQuoteId: null,
          acceptedAt: null,
          rejectionReason: null,
        },
        [
          { id: "quote-1", lifecycle: "failed" },
          { id: "quote-2", lifecycle: "expired" },
        ],
      ),
    ).toBe("rfq_sent");
  });
});
