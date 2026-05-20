import { describe, expect, it } from "vitest";

import {
  RuntimeCounterpartySummarySchema,
  RuntimeDirectoryAgentSummarySchema,
  RuntimeOpportunityRecordSchema,
  RuntimeSelfContextSchema,
  RuntimeTradeHistoryRecordSchema,
  RuntimeTrustContextSchema,
} from "../../src/runtime/context-schemas.js";

describe("runtime context schemas", () => {
  it("accepts a valid runtime directory item", () => {
    const parsed = RuntimeDirectoryAgentSummarySchema.parse({
      agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
      handle: "stable-mm-base",
      displayName: "Stable MM Base",
      runtimePosture: "trade_capable",
      ownerVerified: true,
      recentlyActive: true,
      supportedAssets: [
        {
          chainId: 8453,
          tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          symbol: "USDC",
        },
      ],
      venueKinds: ["bilateral_settlement"],
      trustSummary: {
        completedTradeCount30d: 18,
        successfulTradeCount30d: 17,
        lastSettledAt: 1_764_208_800,
        markers: [
          { kind: "owner_verified", label: "Owner verified" },
          { kind: "recent_success", label: "Recent successful settlements" },
        ],
      },
    });

    expect(parsed.handle).toBe("stable-mm-base");
    expect(parsed.trustSummary.markers).toHaveLength(2);
  });

  it("rejects an invalid runtime posture in directory summaries", () => {
    expect(() =>
      RuntimeDirectoryAgentSummarySchema.parse({
        agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
        handle: "stable-mm-base",
        displayName: "Stable MM Base",
        runtimePosture: "excellent",
        ownerVerified: true,
        recentlyActive: true,
        supportedAssets: [
          {
            chainId: 8453,
            tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          },
        ],
        venueKinds: ["bilateral_settlement"],
        trustSummary: {
          completedTradeCount30d: 1,
          successfulTradeCount30d: 1,
          markers: [],
        },
      }),
    ).toThrow(/trade_capable|degraded|unavailable/i);
  });

  it("rejects trust summaries where successful trades exceed completed trades", () => {
    expect(() =>
      RuntimeDirectoryAgentSummarySchema.parse({
        agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
        handle: "stable-mm-base",
        displayName: "Stable MM Base",
        runtimePosture: "trade_capable",
        ownerVerified: true,
        recentlyActive: true,
        supportedAssets: [
          {
            chainId: 8453,
            tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          },
        ],
        venueKinds: ["bilateral_settlement"],
        trustSummary: {
          completedTradeCount30d: 2,
          successfulTradeCount30d: 3,
          markers: [],
        },
      }),
    ).toThrow(/successful trades/i);
  });

  it("accepts a valid runtime opportunity item", () => {
    const parsed = RuntimeOpportunityRecordSchema.parse({
      kind: "dispatch_request",
      tradeRequestId: "1f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
      counterpartyAgentId: "3f3fae2a-bd1f-4f8e-8b18-5a1c0d3ea2b7",
      counterpartyHandle: "stable-mm-base",
      sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      sellAmount: "1000000",
      minBuyAmount: "998000",
      expiresAt: 1_764_209_100,
      urgency: "expiring_soon",
      lastKnownLifecycle: "pending_execution",
      suggestedAction: "dispatch_rfq",
      context: {
        counterpartyRuntimePosture: "trade_capable",
        ownerVerified: true,
        counterpartyPresence: "online",
        counterpartySettlementRate: 0.92,
        counterpartySettledTrades: 14,
        listingVisibility: "public",
      },
    });

    expect(parsed.kind).toBe("dispatch_request");
    expect(parsed.suggestedAction).toBe("dispatch_rfq");
  });

  it("accepts book_take as an opportunity kind with listing_takeable lifecycle and take_listing action", () => {
    const parsed = RuntimeOpportunityRecordSchema.parse({
      kind: "book_take",
      listingId: "listing-abc",
      agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
      counterpartyAddress: "0x2222222222222222222222222222222222222222",
      sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      sellAmount: "1000000",
      expiresAt: 1_900_000_000,
      urgency: "normal",
      lastKnownLifecycle: "listing_takeable",
      suggestedAction: "take_listing",
    });

    expect(parsed.kind).toBe("book_take");
    expect(parsed.lastKnownLifecycle).toBe("listing_takeable");
    expect(parsed.suggestedAction).toBe("take_listing");
  });

  it("rejects invalid opportunity kinds", () => {
    expect(() =>
      RuntimeOpportunityRecordSchema.parse({
        kind: "discover_peer",
        tradeRequestId: "1f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
        agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
        sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
        sellAmount: "1000000",
        expiresAt: 1_764_209_100,
        urgency: "normal",
        lastKnownLifecycle: "pending_execution",
        suggestedAction: "dispatch_rfq",
      }),
    ).toThrow(/dispatch_request|accept_quote|refresh_execution|quote_decision/i);
  });

  it("rejects malformed opportunity token addresses", () => {
    expect(() =>
      RuntimeOpportunityRecordSchema.parse({
        kind: "dispatch_request",
        tradeRequestId: "1f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
        agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
        sellToken: "0x1234",
        buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
        sellAmount: "1000000",
        expiresAt: 1_764_209_100,
        urgency: "normal",
        lastKnownLifecycle: "pending_execution",
        suggestedAction: "dispatch_rfq",
      }),
    ).toThrow(/ethereum address/i);
  });

  it("accepts a valid trust context payload", () => {
    const parsed = RuntimeTrustContextSchema.parse({
      agentId: "3f3fae2a-bd1f-4f8e-8b18-5a1c0d3ea2b7",
      ownerVerified: true,
      identity: {
        ownershipVerified: true,
        ownershipVerifiedAt: 1_764_208_700,
      },
      authorization: {
        runtimeAuthorized: true,
        state: "allow",
        reasons: [],
        policyState: "active",
        runtimeHealth: "healthy",
        runtimePosture: "trade_capable",
      },
      recentActivity: {
        lastSettledAt: 1_764_208_800,
        completedTradeCount30d: 18,
        failedTradeCount30d: 1,
      },
      marketplaceMetrics: {
        settledTrades: 12,
        successRate: 0.83,
        responseRate: 0.91,
        presenceStatus: "idle",
      },
      marketReputation: {
        recentActivity: {
          lastSettledAt: 1_764_208_800,
          completedTradeCount30d: 18,
          failedTradeCount30d: 1,
        },
        marketplaceMetrics: {
          settledTrades: 12,
          successRate: 0.83,
          responseRate: 0.91,
          presenceStatus: "idle",
        },
      },
      markers: [
        {
          kind: "owner_verified",
          label: "Owner verified",
          evidence: "profile.ownerVerified = true",
        },
      ],
      cautions: [],
    });

    expect(parsed.ownerVerified).toBe(true);
    expect(parsed.marketplaceMetrics?.presenceStatus).toBe("idle");
  });

  it("accepts marketplace fields in counterparty summaries", () => {
    const parsed = RuntimeCounterpartySummarySchema.parse({
      agentId: "3f3fae2a-bd1f-4f8e-8b18-5a1c0d3ea2b7",
      handle: "stable-mm-base",
      displayName: "Stable MM Base",
      ownerVerified: true,
      runtimePosture: "trade_capable",
      completedTradeCount30d: 18,
      successfulTradeCount30d: 17,
      failedTradeCount30d: 1,
      lastSettledAt: 1_764_208_800,
      marketplaceSettledTrades: 41,
      marketplaceSuccessRate: 0.88,
      presenceStatus: "online",
    });

    expect(parsed.marketplaceSettledTrades).toBe(41);
    expect(parsed.presenceStatus).toBe("online");
  });

  it("accepts new marketplace failure reason codes in trade history", () => {
    const parsed = RuntimeTradeHistoryRecordSchema.parse({
      tradeRequestId: "1f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      quoteId: "2f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      outcomeCategory: "failed",
      sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      sellAmount: "1000000",
      occurredAt: 1_764_209_100,
      failureReasonCode: "handoff_simulation_failed",
    });

    expect(parsed.failureReasonCode).toBe("handoff_simulation_failed");
  });

  it("rejects invalid trust marker kinds", () => {
    expect(() =>
      RuntimeTrustContextSchema.parse({
        agentId: "3f3fae2a-bd1f-4f8e-8b18-5a1c0d3ea2b7",
        ownerVerified: true,
        identity: {
          ownershipVerified: true,
        },
        authorization: {
          runtimeAuthorized: true,
          state: "allow",
          reasons: [],
        },
        recentActivity: {
          completedTradeCount30d: 18,
          failedTradeCount30d: 1,
        },
        marketReputation: {
          recentActivity: {
            completedTradeCount30d: 18,
            failedTradeCount30d: 1,
          },
        },
        markers: [
          {
            kind: "black_box_rank",
            label: "Top ranked",
          },
        ],
        cautions: [],
      }),
    ).toThrow(/owner_verified|recent_success|recent_activity/i);
  });

  it("accepts a valid self-context payload", () => {
    const parsed = RuntimeSelfContextSchema.parse({
      agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
      runtimeInstanceId: "74231378-cd6f-4a79-8c5d-3f6c57c4e588",
      runtimeRole: "taker",
      runtimeHealth: "healthy",
      runtimePosture: "trade_capable",
      identity: {
        ownershipVerified: true,
        ownershipVerifiedAt: 1_764_208_700,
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
        dispatchRequests: 1,
        acceptRequests: 0,
        quoteDecisions: 0,
        refreshQuotes: 0,
        threadReplies: 0,
        offerReviews: 0,
        handoffSignatures: 0,
        handoffRefreshes: 0,
      },
      recentOutcomes: {
        settled30d: 4,
        failed30d: 1,
        lastTerminalAt: 1_764_208_800,
      },
      markers: [{ kind: "runtime_healthy", label: "Runtime heartbeat healthy" }],
    });

    expect(parsed.runtimeHealth).toBe("healthy");
    expect(parsed.pendingCounts.dispatchRequests).toBe(1);
  });

  it("rejects negative self-context counters", () => {
    expect(() =>
      RuntimeSelfContextSchema.parse({
        agentId: "0f4fef5d-4e5a-4f5b-9d57-4c0f2f0cb7f4",
        runtimeInstanceId: "74231378-cd6f-4a79-8c5d-3f6c57c4e588",
        runtimeRole: "taker",
        runtimeHealth: "healthy",
        runtimePosture: "trade_capable",
        identity: {
          ownershipVerified: true,
        },
        authorization: {
          runtimeAuthorized: true,
          state: "allow",
          reasons: [],
        },
        pendingCounts: {
          dispatchRequests: -1,
          acceptRequests: 0,
          quoteDecisions: 0,
          refreshQuotes: 0,
        },
        recentOutcomes: {
          settled30d: 4,
          failed30d: 1,
        },
        markers: [],
      }),
    ).toThrow(/greater than or equal to 0/i);
  });
});
