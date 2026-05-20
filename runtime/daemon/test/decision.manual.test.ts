import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ManualDecisionEngine } from "../src/decision/manual.js";
import type {
  DispatchDecisionInput,
  MarketplaceDecisionInput,
  QuoteDecisionInput,
} from "../src/decision/types.js";

const baseDispatchInput: DispatchDecisionInput = {
  kind: "dispatch",
  decisionId: "dispatch-1",
  generatedAt: 1_800_000_000,
  selfContext: {
    agentId: "00000000-0000-0000-0000-000000000001",
    runtimeInstanceId: "00000000-0000-0000-0000-000000000002",
    runtimeRole: "taker",
    runtimeHealth: "healthy",
    runtimePosture: "trade_capable",
    identity: {
      ownershipVerified: true,
      ownershipVerifiedAt: 1_800_000_000,
    },
    authorization: {
      runtimeAuthorized: true,
      state: "allow",
      reasons: [],
      policyState: "active",
      runtimeHealth: "healthy",
      runtimePosture: "trade_capable",
    },
    pendingCounts: {
      dispatchRequests: 0,
      acceptRequests: 0,
      quoteDecisions: 0,
      refreshQuotes: 0,
      threadReplies: 0,
      offerReviews: 0,
      handoffSignatures: 0,
      handoffRefreshes: 0,
    },
    recentOutcomes: {
      settled30d: 0,
      failed30d: 0,
    },
    markers: [],
  },
  opportunity: null,
  counterpartyTrust: null,
  action: {
    tradeRequestId: "00000000-0000-0000-0000-000000000010",
    relayerPeerOwner: "0x1111111111111111111111111111111111111111",
    request: {
      requestId: "00000000-0000-0000-0000-000000000011",
      sellToken: "0x2222222222222222222222222222222222222222",
      buyToken: "0x3333333333333333333333333333333333333333",
      sellAmount: "100",
      minBuyAmount: "90",
      expiresAt: 1_900_000_000,
    },
  },
  constraints: {
    maxSellAmountsPerToken: {},
    allowedSellTokens: [],
    allowedBuyTokens: [],
    allowedCounterparties: [],
    singleLiveGate: true,
  },
  allowedActions: ["dispatch", "skip"],
};

const baseQuoteInput: QuoteDecisionInput = {
  kind: "quote",
  decisionId: "quote-1",
  generatedAt: 1_800_000_000,
  selfContext: baseDispatchInput.selfContext,
  opportunity: null,
  counterpartyTrust: null,
  action: {
    tradeRequestId: "00000000-0000-0000-0000-000000000010",
    quoteId: "00000000-0000-0000-0000-000000000012",
    request: baseDispatchInput.action.request,
    quote: {
      quoteId: "00000000-0000-0000-0000-000000000012",
      rfqStatus: {
        state: "quoted",
        quoteId: "00000000-0000-0000-0000-000000000012",
        requestId: "0x" + "a".repeat(64),
        updatedAt: 1_800_000_000,
        firmQuote: {
          quoteId: "00000000-0000-0000-0000-000000000012",
          requestId: "0x" + "a".repeat(64),
          mmOwner: "0x1111111111111111111111111111111111111111",
          mmSignedIntent: {
            chainId: 8453,
            settlementContract: "0x4444444444444444444444444444444444444444",
            intent: {
              owner: "0x1111111111111111111111111111111111111111",
              sellToken: "0x3333333333333333333333333333333333333333",
              sellAmount: "90",
              buyToken: "0x2222222222222222222222222222222222222222",
              minBuyAmount: "100",
              counterparty: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              nonce: "1",
              deadline: 1_900_000_000,
              policyNonce: "2",
              maxFeeBps: "0",
            },
            signature: "0x" + "1".repeat(130),
          },
          expiresAt: 1_900_000_000,
        },
      },
    },
  },
  constraints: {
    maxSellAmountsPerToken: {},
    allowedSellTokens: [],
    allowedBuyTokens: [],
    allowedCounterparties: [],
    singleLiveGate: true,
  },
  allowedActions: ["accept", "defer", "reject"],
};

const baseMarketplaceInput: MarketplaceDecisionInput = {
  kind: "marketplace",
  decisionId: "marketplace-1",
  generatedAt: 1_800_000_000,
  selfContext: baseDispatchInput.selfContext,
  opportunity: null,
  counterpartyTrust: null,
  action: {
    thread: {
      id: "thread-1",
      listingId: "listing-1",
      initiatorAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      counterpartyAddress: "0x1111111111111111111111111111111111111111",
      status: "open",
      isTake: false,
      expiresAt: 1_900_000_000,
      createdAt: 1_800_000_000,
      updatedAt: 1_800_000_000,
    },
    messages: [],
    knownOffer: null,
    knownHandoff: null,
    counterpartyReputation: null,
  },
  constraints: {
    maxSellAmountsPerToken: {},
    allowedSellTokens: [],
    allowedBuyTokens: [],
    allowedCounterparties: [],
    singleLiveGate: true,
  },
  allowedActions: ["issue_offer", "skip"],
};

describe("ManualDecisionEngine", () => {
  let tempDir = "";

  afterEach(async () => {
    if (tempDir) {
      await import("node:fs/promises").then(({ rm }) =>
        rm(tempDir, { recursive: true, force: true }),
      );
    }
  });

  it("writes a pending file and resolves a dispatch decision", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "daemon-manual-"));
    const engine = new ManualDecisionEngine(tempDir, 2_000);

    const pendingPath = path.join(tempDir, "dispatch-1.pending.json");
    const decisionPath = path.join(tempDir, "dispatch-1.decision.json");

    const pending = engine.decideDispatch(baseDispatchInput);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const written = JSON.parse(await readFile(pendingPath, "utf8"));
    expect(written.kind).toBe("dispatch");

    await writeFile(decisionPath, JSON.stringify({ action: "dispatch", reason: "go" }));
    await expect(pending).resolves.toEqual({ action: "dispatch", reason: "go" });
  });

  it("resolves a quote decision", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "daemon-manual-"));
    const engine = new ManualDecisionEngine(tempDir, 2_000);

    const decision = engine.decideQuote(baseQuoteInput);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await writeFile(
      path.join(tempDir, "quote-1.decision.json"),
      JSON.stringify({ action: "defer", reason: "waiting" }),
    );

    await expect(decision).resolves.toEqual({ action: "defer", reason: "waiting" });
  });

  it("resolves a marketplace decision", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "daemon-manual-"));
    const engine = new ManualDecisionEngine(tempDir, 2_000);

    const decision = engine.makeMarketplaceDecision(baseMarketplaceInput);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await writeFile(
      path.join(tempDir, "marketplace-1.decision.json"),
      JSON.stringify({
        action: "issue_offer",
        offer: {
          fromAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          sellToken: "0x2222222222222222222222222222222222222222",
          buyToken: "0x3333333333333333333333333333333333333333",
          sellAmount: "100",
          minBuyAmount: "90",
          deadline: 1_900_000_000,
          expiresAt: 1_900_000_000,
        },
      }),
    );

    await expect(decision).resolves.toMatchObject({ action: "issue_offer" });
  });
});
