import { writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import {
  flushPendingDispatches,
  flushPendingQuoteStatuses,
  type OutboxNetworkClient,
} from "../src/outbox.js";
import type { DaemonState } from "../src/state.js";
import { loadDaemonState } from "../src/state.js";

const emptyState: DaemonState = {
  version: 2,
  pendingDispatches: {},
  pendingQuoteStatuses: {},
  pendingRFQs: {},
  marketplaceThreads: {},
};

const rfqStatusQuoted = {
  state: "quoted" as const,
  quoteId: "00000000-0000-0000-0000-000000000001",
  requestId: "0x" + "a".repeat(64),
  updatedAt: 1000,
  firmQuote: {
    quoteId: "00000000-0000-0000-0000-000000000001",
    requestId: "0x" + "a".repeat(64),
    mmOwner: "0x" + "a".repeat(40),
    mmSignedIntent: {
      chainId: 8453,
      settlementContract: "0x" + "b".repeat(40),
      intent: {
        owner: "0x" + "c".repeat(40),
        sellToken: "0x" + "d".repeat(40),
        sellAmount: "1000",
        buyToken: "0x" + "e".repeat(40),
        minBuyAmount: "900",
        counterparty: "0x" + "f".repeat(40),
        nonce: "0",
        deadline: 9999999999,
        policyNonce: "0",
        maxFeeBps: "0",
      },
      signature: "0x" + "0".repeat(130),
    },
    expiresAt: 9999999999,
  },
};

describe("flushPendingDispatches", () => {
  it("posts each pending dispatch and calls onFlushed", async () => {
    const state: DaemonState = {
      ...emptyState,
      pendingDispatches: {
        "00000000-0000-0000-0000-000000000001": {
          tradeRequestId: "00000000-0000-0000-0000-000000000001",
          relayerRequestId: "0x" + "a".repeat(64),
          quote: {
            quoteId: "00000000-0000-0000-0000-000000000001",
            makerOwnerAddress: "0x" + "b".repeat(40),
            quotedSellAmount: "1000",
            quotedBuyAmount: "950",
            rfqStatus: rfqStatusQuoted,
            expiresAt: 9999999999,
          },
        },
      },
    };

    const post = vi.fn().mockResolvedValue(undefined);
    const put = vi.fn().mockResolvedValue(undefined);
    const network: OutboxNetworkClient = { post, put };
    const flushed: string[] = [];

    await flushPendingDispatches(state, network, async (id) => {
      flushed.push(id);
    });

    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith(
      "/runtime/trade-requests/00000000-0000-0000-0000-000000000001/dispatch",
      expect.objectContaining({ relayerRequestId: "0x" + "a".repeat(64) }),
    );
    expect(flushed).toEqual(["00000000-0000-0000-0000-000000000001"]);
  });

  it("does nothing when pendingDispatches is empty", async () => {
    const post = vi.fn();
    const network: OutboxNetworkClient = { post, put: vi.fn() };
    await flushPendingDispatches(emptyState, network, async () => {});
    expect(post).not.toHaveBeenCalled();
  });
});

describe("flushPendingQuoteStatuses", () => {
  it("puts each pending quote status and calls onFlushed", async () => {
    const state: DaemonState = {
      ...emptyState,
      pendingQuoteStatuses: {
        "00000000-0000-0000-0000-000000000001": {
          quoteId: "00000000-0000-0000-0000-000000000001",
          rfqStatus: rfqStatusQuoted,
        },
      },
    };

    const put = vi.fn().mockResolvedValue(undefined);
    const network: OutboxNetworkClient = { post: vi.fn(), put };
    const flushed: string[] = [];

    await flushPendingQuoteStatuses(state, network, async (id) => {
      flushed.push(id);
    });

    expect(put).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledWith(
      "/runtime/trade-quotes/00000000-0000-0000-0000-000000000001/status",
      expect.objectContaining({ rfqStatus: rfqStatusQuoted }),
    );
    expect(flushed).toEqual(["00000000-0000-0000-0000-000000000001"]);
  });
});

describe("loadDaemonState migration", () => {
  it("migrates v1 state with feeBps/feeRecipient intent fields to maxFeeBps on load", async () => {
    const v1State = {
      version: 1,
      pendingDispatches: {},
      pendingQuoteStatuses: {
        "00000000-0000-0000-0000-000000000002": {
          quoteId: "00000000-0000-0000-0000-000000000002",
          rfqStatus: {
            state: "quoted",
            quoteId: "00000000-0000-0000-0000-000000000002",
            requestId: "0x" + "b".repeat(64),
            updatedAt: 1000,
            firmQuote: {
              quoteId: "00000000-0000-0000-0000-000000000002",
              requestId: "0x" + "b".repeat(64),
              mmOwner: "0x" + "a".repeat(40),
              mmSignedIntent: {
                chainId: 8453,
                settlementContract: "0x" + "b".repeat(40),
                intent: {
                  owner: "0x" + "c".repeat(40),
                  sellToken: "0x" + "d".repeat(40),
                  sellAmount: "1000",
                  buyToken: "0x" + "e".repeat(40),
                  minBuyAmount: "900",
                  counterparty: "0x" + "f".repeat(40),
                  nonce: "0",
                  deadline: 9999999999,
                  policyNonce: "0",
                  feeBps: "30",
                  feeRecipient: "0x" + "9".repeat(40),
                },
                signature: "0x" + "0".repeat(130),
              },
              expiresAt: 9999999999,
            },
          },
        },
      },
      pendingRFQs: {},
      marketplaceThreads: {},
    };

    const tmpFile = path.join(os.tmpdir(), `daemon-state-migration-test-${Date.now()}.json`);
    await writeFile(tmpFile, JSON.stringify(v1State), "utf8");

    try {
      const loaded = await loadDaemonState(tmpFile);
      expect(loaded.version).toBe(2);
      const status = loaded.pendingQuoteStatuses["00000000-0000-0000-0000-000000000002"];
      expect(status).toBeDefined();
      if (status.rfqStatus.state === "quoted") {
        const intent = status.rfqStatus.firmQuote.mmSignedIntent.intent;
        expect(intent.maxFeeBps).toBe("30");
        expect((intent as Record<string, unknown>).feeBps).toBeUndefined();
        expect((intent as Record<string, unknown>).feeRecipient).toBeUndefined();
      } else {
        throw new Error("Expected quoted state");
      }
    } finally {
      await rm(tmpFile, { force: true });
    }
  });
});
