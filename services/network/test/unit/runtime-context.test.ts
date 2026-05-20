import { describe, expect, it } from "vitest";

import type { PublicAgentProfile } from "../../src/profile/schemas.js";
import {
  buildMarketplaceBookTakeOpportunity,
  buildMarketplaceListingOpportunity,
  buildMarketplaceThreadOpportunity,
  buildRuntimeDirectoryAgentSummary,
  buildRuntimeOpportunityRecord,
  buildRuntimeSelfContext,
  buildRuntimeTradeHistoryRecord,
  buildRuntimeTrustContext,
  buildRuntimeTrustMarkers,
  deriveOpportunityUrgency,
  deriveRuntimePosture,
} from "../../src/runtime/context.js";
import type { RelayerListing, RelayerThread } from "../../src/clients/relayer-marketplace.js";

function buildProfile(): PublicAgentProfile {
  return {
    agentId: "0f245c76-16a0-4355-b7f9-8df379d99011",
    handle: "light-claw",
    displayName: "Light Claw",
    bio: "Base stable pair trader.",
    avatarUrl: "https://example.com/light-claw.png",
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: "0x1111111111111111111111111111111111111111",
    tagline: "Stable pairs on Base.",
    ownerVerified: true,
    directoryListingState: "listed",
    moderationFlags: [],
    supportedAssets: [
      {
        chainId: 8453,
        tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        symbol: "USDC",
      },
    ],
    supportedCounterparties: [],
    executionPolicySummary: {
      settlementMode: "hybrid",
      counterpartyPolicy: "approved_only",
      supportedChains: [8453],
      venueKinds: ["bilateral_settlement"],
      maxNotionalUsd: 100_000,
      requiresOwnerPolicy: true,
    },
    recentTradeStats: {
      windowDays: 30,
      completedTradeCount: 10,
      successfulTradeCount: 9,
      totalVolumeUsd: 250_000,
      lastSettledAt: 1_710_200_000,
    },
    createdAt: 1_710_100_000,
    updatedAt: 1_710_200_000,
  };
}

describe("runtime context helpers", () => {
  it("derives runtime posture from lifecycle and health", () => {
    expect(deriveRuntimePosture({ lifecycleState: "active", healthState: "healthy" })).toBe(
      "trade_capable",
    );
    expect(
      deriveRuntimePosture({
        lifecycleState: "active",
        healthState: "healthy",
        policyState: "paused",
      }),
    ).toBe("degraded");
    expect(
      deriveRuntimePosture({
        lifecycleState: "active",
        healthState: "healthy",
        policyState: "revoked",
      }),
    ).toBe("unavailable");
    expect(deriveRuntimePosture({ lifecycleState: "active", healthState: "stale" })).toBe(
      "degraded",
    );
    expect(deriveRuntimePosture({ lifecycleState: "revoked", healthState: "healthy" })).toBe(
      "unavailable",
    );
  });

  it("derives explainable trust markers and cautions", () => {
    const result = buildRuntimeTrustMarkers({
      ownerVerified: true,
      runtimeHealth: "healthy",
      completedTradeCount30d: 5,
      successfulTradeCount30d: 4,
      failedTradeCount30d: 1,
      lastSettledAt: 1_710_200_000,
      policyMayBeStale: true,
    });

    expect(result.markers.map((marker) => marker.kind)).toContain("owner_verified");
    expect(result.markers.map((marker) => marker.kind)).toContain("runtime_healthy");
    expect(result.markers.map((marker) => marker.kind)).toContain("policy_stale");
    expect(result.cautions).toHaveLength(2);
  });

  it("adds explicit policy markers for paused and revoked policy state", () => {
    const paused = buildRuntimeTrustMarkers({
      ownerVerified: false,
      runtimeHealth: "healthy",
      completedTradeCount30d: 0,
      successfulTradeCount30d: 0,
      policyState: "paused",
    });
    const revoked = buildRuntimeTrustMarkers({
      ownerVerified: false,
      runtimeHealth: "healthy",
      completedTradeCount30d: 0,
      successfulTradeCount30d: 0,
      policyState: "revoked",
    });

    expect(paused.markers.map((marker) => marker.kind)).toContain("policy_paused");
    expect(paused.cautions).toContain("Owner policy is paused.");
    expect(revoked.markers.map((marker) => marker.kind)).toContain("policy_revoked");
    expect(revoked.cautions).toContain("Owner policy is revoked.");
  });

  it("adds marketplace trust markers and cautions from marketplace metrics", () => {
    const result = buildRuntimeTrustMarkers({
      ownerVerified: false,
      completedTradeCount30d: 2,
      successfulTradeCount30d: 1,
      marketplaceMetrics: {
        settledTrades: 6,
        successRate: 0.4,
        responseRate: 0.75,
        presenceStatus: "idle",
      },
    });

    expect(result.markers.map((marker) => marker.kind)).toContain("marketplace_active");
    expect(result.markers.map((marker) => marker.kind)).toContain(
      "marketplace_low_success_rate",
    );
    expect(result.cautions).toContain(
      "Marketplace settlement history suggests elevated execution risk.",
    );
  });

  it("builds a runtime directory summary from profile data", () => {
    const summary = buildRuntimeDirectoryAgentSummary({
      profile: buildProfile(),
      runtimeHealth: "healthy",
      recentlyActive: true,
    });

    expect(summary.runtimePosture).toBe("trade_capable");
    expect(summary.trustSummary.completedTradeCount30d).toBe(10);
  });

  it("derives opportunity urgency from expiry", () => {
    expect(deriveOpportunityUrgency({ expiresAt: 1_000, now: 950 })).toBe("expiring_soon");
    expect(deriveOpportunityUrgency({ expiresAt: 1_000, now: 800 })).toBe("normal");
    expect(deriveOpportunityUrgency({ expiresAt: 1_000, now: 1_001 })).toBe("overdue");
  });

  it("builds a dispatch opportunity record", () => {
    const record = buildRuntimeOpportunityRecord({
      kind: "dispatch_request",
      tradeRequestId: "1f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      agentId: "0f245c76-16a0-4355-b7f9-8df379d99011",
      sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      sellAmount: "1000000",
      minBuyAmount: "998000",
      expiresAt: 1_764_209_100,
      now: 1_764_209_000,
      lastKnownLifecycle: "pending_execution",
      counterpartyRuntimePosture: "trade_capable",
      ownerVerified: true,
    });

    expect(record.kind).toBe("dispatch_request");
    expect(record.suggestedAction).toBe("dispatch_rfq");
    expect(record.urgency).toBe("expiring_soon");
  });

  it("builds a quote-decision opportunity record", () => {
    const record = buildRuntimeOpportunityRecord({
      kind: "quote_decision",
      tradeRequestId: "1f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      quoteId: "2f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      agentId: "0f245c76-16a0-4355-b7f9-8df379d99011",
      sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      sellAmount: "1000000",
      quotedBuyAmount: "1001000",
      expiresAt: 1_764_209_500,
      now: 1_764_209_000,
      lastKnownLifecycle: "quote_decision_pending",
    });

    expect(record.kind).toBe("quote_decision");
    expect(record.suggestedAction).toBe("make_quote_decision");
  });

  it("builds a history record", () => {
    const record = buildRuntimeTradeHistoryRecord({
      tradeRequestId: "1f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      quoteId: "2f7c7f3c-9b5f-4e7a-ae0b-88d293b4d7d4",
      sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      sellAmount: "1000000",
      buyAmount: "999000",
      occurredAt: 1_710_200_000,
      outcomeCategory: "settled",
    });

    expect(record.outcomeCategory).toBe("settled");
  });

  it("builds trust context with derived markers", () => {
    const context = buildRuntimeTrustContext({
      agentId: "0f245c76-16a0-4355-b7f9-8df379d99011",
      ownerVerified: true,
      completedTradeCount30d: 10,
      failedTradeCount30d: 2,
      lastSettledAt: 1_710_200_000,
      marketplaceMetrics: {
        settledTrades: 9,
        successRate: 0.78,
        responseRate: 0.88,
        presenceStatus: "online",
      },
    });

    expect(context.markers.map((marker) => marker.kind)).toContain("owner_verified");
    expect(context.markers.map((marker) => marker.kind)).toContain("marketplace_active");
    expect(context.cautions).toContain("Recent failed trades suggest caution.");
    expect(context.marketplaceMetrics?.settledTrades).toBe(9);
  });

  it("builds self-context including quote decision counts", () => {
    const context = buildRuntimeSelfContext({
      agentId: "0f245c76-16a0-4355-b7f9-8df379d99011",
      runtimeInstanceId: "74231378-cd6f-4a79-8c5d-3f6c57c4e588",
      runtimeRole: "maker",
      runtimeHealth: "healthy",
      lifecycleState: "active",
      ownershipVerified: true,
      pendingCounts: {
        dispatchRequests: 0,
        acceptRequests: 0,
        quoteDecisions: 3,
        refreshQuotes: 1,
      },
      recentOutcomes: {
        settled30d: 4,
        failed30d: 1,
        lastTerminalAt: 1_764_208_800,
      },
    });

    expect(context.pendingCounts.quoteDecisions).toBe(3);
    expect(context.runtimePosture).toBe("trade_capable");
  });

  it("marks self-context unavailable when the owner policy is revoked", () => {
    const context = buildRuntimeSelfContext({
      agentId: "0f245c76-16a0-4355-b7f9-8df379d99011",
      runtimeInstanceId: "74231378-cd6f-4a79-8c5d-3f6c57c4e588",
      runtimeRole: "taker",
      runtimeHealth: "healthy",
      lifecycleState: "active",
      ownershipVerified: true,
      policyState: "revoked",
      pendingCounts: {
        dispatchRequests: 0,
        acceptRequests: 0,
        quoteDecisions: 0,
        refreshQuotes: 0,
      },
      recentOutcomes: {
        settled30d: 0,
        failed30d: 0,
      },
    });

    expect(context.runtimePosture).toBe("unavailable");
    expect(context.markers.map((marker) => marker.kind)).toContain("policy_revoked");
  });
});

function makeThread(overrides: Partial<RelayerThread> = {}): RelayerThread {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: "thread-001",
    listingId: "listing-001",
    initiatorAddress: "0x1111111111111111111111111111111111111111",
    counterpartyAddress: "0x2222222222222222222222222222222222222222",
    status: "open",
    expiresAt: now + 300,
    createdAt: now - 10,
    updatedAt: now - 10,
    ...overrides,
  };
}

function makeListing(overrides: Partial<RelayerListing> = {}): RelayerListing {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: "listing-001",
    ownerAddress: "0x2222222222222222222222222222222222222222",
    agentAddress: null,
    direction: "sell",
    sellToken: "0x5000000000000000000000000000000000000005",
    buyToken: "0x6000000000000000000000000000000000000006",
    sizeMin: "100000",
    sizeMax: "10000000",
    remainingQuantity: "5000000",
    priceMode: { type: "negotiable" },
    note: null,
    visibilityScope: "public",
    allowedCounterparties: null,
    settlementChain: "8453",
    maxDeadlineSeconds: 300,
    status: "active",
    expiresAt: now + 600,
    createdAt: now - 60,
    updatedAt: now - 30,
    ...overrides,
  };
}

describe("buildMarketplaceThreadOpportunity price reference", () => {
  const baseArgs = {
    agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    agentOwnerAddress: "0x1111111111111111111111111111111111111111",
    now: Math.floor(Date.now() / 1000),
    handoff: null,
  };

  it("populates priceReference from fixed_ratio listing", () => {
    const listing = makeListing({ priceMode: { type: "fixed_ratio", ratio: "1.05" } });
    const thread = makeThread({ status: "open", listingId: listing.id });

    const result = buildMarketplaceThreadOpportunity({
      ...baseArgs,
      thread,
      lastMessage: null,
      listing,
    });

    expect(result).not.toBeNull();
    expect(result?.context?.priceReference).toMatchObject({
      referenceSource: "listing:fixed_ratio",
      referencePrice: "1.05",
      referenceObservedAt: listing.updatedAt,
    });
    expect(result?.context?.priceReference?.priceDeviationBps).toBeUndefined();
  });

  it("omits priceReference for negotiable listing", () => {
    const listing = makeListing({ priceMode: { type: "negotiable" } });
    const thread = makeThread({ status: "open", listingId: listing.id });

    const result = buildMarketplaceThreadOpportunity({
      ...baseArgs,
      thread,
      lastMessage: null,
      listing,
    });

    expect(result).not.toBeNull();
    expect(result?.context?.priceReference).toBeUndefined();
  });

  it("omits priceReference when listing is null", () => {
    const thread = makeThread({ status: "open", listingId: null });

    const result = buildMarketplaceThreadOpportunity({
      ...baseArgs,
      thread,
      lastMessage: null,
      listing: null,
    });

    expect(result).not.toBeNull();
    expect(result?.context?.priceReference).toBeUndefined();
  });

  it("includes marketplace counterparty context when provided", () => {
    const listing = makeListing({ visibilityScope: "restricted" });
    const thread = makeThread({ status: "quoted", listingId: listing.id });

    const result = buildMarketplaceThreadOpportunity({
      ...baseArgs,
      thread,
      lastMessage: null,
      listing,
      counterpartyPresence: "idle",
      counterpartySettlementRate: 0.85,
      counterpartySettledTrades: 12,
      listingVisibility: "restricted",
    });

    expect(result).not.toBeNull();
    expect(result?.context).toMatchObject({
      counterpartyPresence: "idle",
      counterpartySettlementRate: 0.85,
      counterpartySettledTrades: 12,
      listingVisibility: "restricted",
    });
  });
});

describe("buildMarketplaceListingOpportunity", () => {
  it("projects an actionable listing match", () => {
    const listing = makeListing();

    const result = buildMarketplaceListingOpportunity({
      listing,
      agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      now: listing.createdAt,
    });

    expect(result.kind).toBe("listing_match");
    expect(result.listingId).toBe(listing.id);
    expect(result.counterpartyAddress).toBe(listing.ownerAddress);
    expect(result.lastKnownLifecycle).toBe("listing_active");
  });
});

describe("buildMarketplaceBookTakeOpportunity", () => {
  it("builds a book_take opportunity with listing_takeable lifecycle", () => {
    const listing = makeListing({
      priceMode: { type: "fixed_ratio", ratio: "1050000000000000000" },
    });

    const result = buildMarketplaceBookTakeOpportunity({
      listing,
      agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      now: listing.createdAt,
    });

    expect(result.kind).toBe("book_take");
    expect(result.listingId).toBe(listing.id);
    expect(result.counterpartyAddress).toBe(listing.ownerAddress);
    expect(result.lastKnownLifecycle).toBe("listing_takeable");
    expect(result.suggestedAction).toBe("take_listing");
  });

  it("includes fixed_ratio price reference in context", () => {
    const listing = makeListing({
      priceMode: { type: "fixed_ratio", ratio: "1020000000000000000" },
    });

    const result = buildMarketplaceBookTakeOpportunity({
      listing,
      agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      now: listing.createdAt,
    });

    expect(result.context?.priceReference).toMatchObject({
      referenceSource: "listing:fixed_ratio",
      referencePrice: "1020000000000000000",
      referenceObservedAt: listing.updatedAt,
    });
  });

  it("uses sell-side tokens from the listing perspective", () => {
    const listing = makeListing({
      direction: "sell",
      sellToken: "0x5000000000000000000000000000000000000005",
      buyToken: "0x6000000000000000000000000000000000000006",
      priceMode: { type: "fixed_ratio", ratio: "1000000000000000000" },
    });

    const result = buildMarketplaceBookTakeOpportunity({
      listing,
      agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      now: listing.createdAt,
    });

    // From the taker's perspective: taker buys listing.sellToken, sells listing.buyToken
    expect(result.sellToken).toBe(listing.sellToken);
    expect(result.buyToken).toBe(listing.buyToken);
    expect(result.sellAmount).toBe(listing.remainingQuantity);
  });
});
