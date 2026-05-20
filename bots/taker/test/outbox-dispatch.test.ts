import { describe, it, expect, vi } from "vitest";
import { flushPendingDispatches, type OutboxNetworkClient } from "../src/outbox.js";
import type { PersistentWorkerState } from "../src/state.js";

const TRADE_ID = "11111111-1111-4111-8111-111111111111";
const QUOTE_ID = "22222222-2222-4222-8222-222222222222";
const RELAYER_ID = `0x${"ab".repeat(32)}` as const;

const FIRM_QUOTE = {
  quoteId: QUOTE_ID,
  requestId: `0x${"ab".repeat(32)}`,
  mmOwner: `0x${"aa".repeat(20)}`,
  mmSignedIntent: {
    chainId: 1,
    settlementContract: `0x${"bb".repeat(20)}`,
    intent: {
      owner: `0x${"aa".repeat(20)}`,
      sellToken: `0x${"cc".repeat(20)}`,
      sellAmount: "1000000",
      buyToken: `0x${"dd".repeat(20)}`,
      minBuyAmount: "990000",
      counterparty: `0x${"ee".repeat(20)}`,
      nonce: "1",
      deadline: Math.floor(Date.now() / 1000) + 300,
      policyNonce: "0",
    },
    signature: `0x${"ff".repeat(65)}`,
  },
  expiresAt: Math.floor(Date.now() / 1000) + 300,
};

function makeDispatchState(): PersistentWorkerState {
  return {
    pendingDispatches: {
      [TRADE_ID]: {
        tradeRequestId: TRADE_ID,
        relayerRequestId: RELAYER_ID,
        quote: {
          quoteId: QUOTE_ID,
          makerOwnerAddress: `0x${"aa".repeat(20)}`,
          quotedSellAmount: "1000000",
          quotedBuyAmount: "990000",
          rfqStatus: {
            state: "quoted",
            quoteId: QUOTE_ID,
            requestId: RELAYER_ID,
            updatedAt: Math.floor(Date.now() / 1000),
            firmQuote: FIRM_QUOTE,
          },
          expiresAt: Math.floor(Date.now() / 1000) + 300,
        },
      },
    },
    pendingQuoteStatuses: {},
    pendingRFQs: {},
  };
}

describe("flushPendingDispatches", () => {
  it("calls POST for each pending dispatch with correct path and body", async () => {
    const state = makeDispatchState();
    const network: OutboxNetworkClient = { post: vi.fn().mockResolvedValue(undefined), put: vi.fn() };
    const onFlushed = vi.fn().mockResolvedValue(undefined);

    await flushPendingDispatches(state, network, onFlushed);

    expect(network.post).toHaveBeenCalledOnce();
    expect(network.post).toHaveBeenCalledWith(
      `/runtime/trade-requests/${TRADE_ID}/dispatch`,
      expect.objectContaining({ relayerRequestId: RELAYER_ID }),
    );
  });

  it("calls onFlushed after a successful POST so the entry can be cleared", async () => {
    const state = makeDispatchState();
    const network: OutboxNetworkClient = { post: vi.fn().mockResolvedValue(undefined), put: vi.fn() };
    const onFlushed = vi.fn().mockResolvedValue(undefined);

    await flushPendingDispatches(state, network, onFlushed);

    expect(onFlushed).toHaveBeenCalledOnce();
    expect(onFlushed).toHaveBeenCalledWith(TRADE_ID);
  });

  it("does not call onFlushed when POST throws — entry survives for retry", async () => {
    const state = makeDispatchState();
    const network: OutboxNetworkClient = {
      post: vi.fn().mockRejectedValue(new Error("network down")),
      put: vi.fn(),
    };
    const onFlushed = vi.fn();

    await expect(flushPendingDispatches(state, network, onFlushed)).rejects.toThrow("network down");
    expect(onFlushed).not.toHaveBeenCalled();
  });

  it("does not dispatch again when pendingDispatches is empty", async () => {
    const state: PersistentWorkerState = { pendingDispatches: {}, pendingQuoteStatuses: {}, pendingRFQs: {} };
    const network: OutboxNetworkClient = { post: vi.fn(), put: vi.fn() };

    await flushPendingDispatches(state, network, vi.fn());

    expect(network.post).not.toHaveBeenCalled();
  });
});
