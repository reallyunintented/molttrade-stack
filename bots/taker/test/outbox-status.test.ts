import { describe, it, expect, vi } from "vitest";
import { flushPendingQuoteStatuses, type OutboxNetworkClient } from "../src/outbox.js";
import type { PersistentWorkerState } from "../src/state.js";

const QUOTE_ID = "33333333-3333-4333-8333-333333333333";
const REQUEST_ID = `0x${"cd".repeat(32)}`;
const TX_HASH = `0x${"ef".repeat(32)}`;

const FIRM_QUOTE = {
  quoteId: QUOTE_ID,
  requestId: REQUEST_ID,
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

function makeStatusState(stateName: "accepted" | "submitted"): PersistentWorkerState {
  const rfqStatus =
    stateName === "accepted"
      ? {
          state: "accepted" as const,
          quoteId: QUOTE_ID,
          requestId: REQUEST_ID,
          updatedAt: Math.floor(Date.now() / 1000),
          firmQuote: FIRM_QUOTE,
        }
      : {
          state: "submitted" as const,
          quoteId: QUOTE_ID,
          requestId: REQUEST_ID,
          updatedAt: Math.floor(Date.now() / 1000),
          txHash: TX_HASH,
          firmQuote: FIRM_QUOTE,
        };
  return {
    pendingDispatches: {},
    pendingQuoteStatuses: { [QUOTE_ID]: { quoteId: QUOTE_ID, rfqStatus } },
    pendingRFQs: {},
  };
}

describe("flushPendingQuoteStatuses", () => {
  it("calls PUT for each pending status with correct path and body", async () => {
    const state = makeStatusState("accepted");
    const network: OutboxNetworkClient = { post: vi.fn(), put: vi.fn().mockResolvedValue(undefined) };
    const onFlushed = vi.fn().mockResolvedValue(undefined);

    await flushPendingQuoteStatuses(state, network, onFlushed);

    expect(network.put).toHaveBeenCalledOnce();
    expect(network.put).toHaveBeenCalledWith(
      `/runtime/trade-quotes/${QUOTE_ID}/status`,
      expect.objectContaining({ rfqStatus: expect.objectContaining({ state: "accepted" }) }),
    );
  });

  it("calls onFlushed after a successful PUT", async () => {
    const state = makeStatusState("accepted");
    const network: OutboxNetworkClient = { post: vi.fn(), put: vi.fn().mockResolvedValue(undefined) };
    const onFlushed = vi.fn().mockResolvedValue(undefined);

    await flushPendingQuoteStatuses(state, network, onFlushed);

    expect(onFlushed).toHaveBeenCalledOnce();
    expect(onFlushed).toHaveBeenCalledWith(QUOTE_ID);
  });

  it("does not call onFlushed when PUT throws — status entry survives for retry", async () => {
    const state = makeStatusState("submitted");
    const network: OutboxNetworkClient = {
      post: vi.fn(),
      put: vi.fn().mockRejectedValue(new Error("timeout")),
    };
    const onFlushed = vi.fn();

    await expect(flushPendingQuoteStatuses(state, network, onFlushed)).rejects.toThrow("timeout");
    expect(onFlushed).not.toHaveBeenCalled();
  });

  it("flushes submitted-state status without sending a second on-chain transaction", async () => {
    const state = makeStatusState("submitted");
    const network: OutboxNetworkClient = { post: vi.fn(), put: vi.fn().mockResolvedValue(undefined) };

    await flushPendingQuoteStatuses(state, network, vi.fn().mockResolvedValue(undefined));

    expect(network.put).toHaveBeenCalledOnce();
    expect(network.post).not.toHaveBeenCalled();
  });
});
