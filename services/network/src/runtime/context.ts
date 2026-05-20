import type { PublicAgentProfile } from "../profile/schemas.js";
import type { RuntimeHealthState, RuntimeRole } from "./schemas.js";
import type {
  RelayerListing,
  RelayerThread,
  RelayerMessage,
  RelayerHandoff,
} from "../clients/relayer-marketplace.js";
import {
  RuntimeAuthorizationContextSchema,
  RuntimeDirectoryAgentSummarySchema,
  RuntimeDirectoryPageSchema,
  RuntimeCounterpartySummarySchema,
  RuntimeIdentityContextSchema,
  RuntimeMarketReputationSchema,
  RuntimeOpportunityPageSchema,
  RuntimeOpportunityRecordSchema,
  RuntimePostureSummarySchema,
  RuntimeSelfContextSchema,
  RuntimeTradeHistoryDetailSchema,
  RuntimeTradeHistoryPageSchema,
  RuntimeTradeHistoryRecordSchema,
  RuntimeTradeLifecycleTransitionSchema,
  RuntimeTrustContextSchema,
  type RuntimeCounterpartySummary,
  type RuntimeDirectoryAgentSummary,
  type RuntimeDirectoryPage,
  type RuntimeAuthorizationContext,
  type RuntimeAuthorizationReason,
  type RuntimeOpportunityKind,
  type RuntimeOpportunityLifecycle,
  type RuntimeOpportunityPage,
  type RuntimeOpportunityRecord,
  type RuntimeOpportunityUrgency,
  type RuntimeMarketReputation,
  type RuntimePostureSummary,
  type RuntimeRecentOutcomesSummary,
  type RuntimeSelfContext,
  type RuntimeTradeHistoryDetail,
  type RuntimeTradeHistoryPage,
  type RuntimeTradeHistoryRecord,
  type RuntimeTradeLifecycleTransition,
  type RuntimeTrustContext,
  type RuntimeTrustMarker,
} from "./context-schemas.js";

type RuntimePolicyState = "active" | "paused" | "revoked" | "stale" | "inactive_agent";

export function buildRuntimeIdentityContext(args: {
  ownershipVerified: boolean;
  ownershipVerifiedAt?: number;
}) {
  return RuntimeIdentityContextSchema.parse({
    ownershipVerified: args.ownershipVerified,
    ownershipVerifiedAt: args.ownershipVerifiedAt,
  });
}

export function buildRuntimeAuthorizationContext(args: {
  runtimeHealth?: RuntimeHealthState | null;
  runtimePosture?: RuntimePostureSummary;
  policyState?: RuntimePolicyState | null;
}): RuntimeAuthorizationContext {
  const reasons = new Set<RuntimeAuthorizationReason>();

  if (args.policyState === "paused") {
    reasons.add("policy_paused");
  }
  if (args.policyState === "revoked") {
    reasons.add("policy_revoked");
  }
  if (args.policyState === "inactive_agent") {
    reasons.add("policy_inactive_agent");
  }
  if (args.policyState === "stale") {
    reasons.add("policy_stale");
  }
  if (args.runtimePosture === "degraded") {
    reasons.add("runtime_degraded");
  }
  if (args.runtimePosture === "unavailable") {
    reasons.add("runtime_unavailable");
  }

  const reasonList = [...reasons];
  const state =
    reasonList.includes("policy_revoked") ||
    reasonList.includes("policy_inactive_agent") ||
    reasonList.includes("runtime_unavailable")
      ? "deny"
      : reasonList.length > 0
        ? "hold"
        : "allow";

  return RuntimeAuthorizationContextSchema.parse({
    runtimeAuthorized: state === "allow",
    state,
    reasons: reasonList,
    policyState: args.policyState ?? undefined,
    runtimeHealth: args.runtimeHealth ?? undefined,
    runtimePosture: args.runtimePosture,
  });
}

export function buildRuntimeMarketReputation(args: {
  completedTradeCount30d: number;
  failedTradeCount30d: number;
  lastSettledAt?: number;
  marketplaceMetrics?: {
    settledTrades: number;
    successRate: number;
    responseRate: number;
    presenceStatus: "online" | "idle" | "offline";
  };
}): RuntimeMarketReputation {
  return RuntimeMarketReputationSchema.parse({
    recentActivity: {
      lastSettledAt: args.lastSettledAt,
      completedTradeCount30d: args.completedTradeCount30d,
      failedTradeCount30d: args.failedTradeCount30d,
    },
    marketplaceMetrics: args.marketplaceMetrics,
  });
}

export function deriveRuntimePosture(args: {
  lifecycleState: string;
  healthState: RuntimeHealthState | null;
  policyState?: RuntimePolicyState | null;
}): RuntimePostureSummary {
  if (args.lifecycleState === "revoked" || args.lifecycleState === "retired") {
    return RuntimePostureSummarySchema.parse("unavailable");
  }

  if (args.policyState === "revoked" || args.policyState === "inactive_agent") {
    return RuntimePostureSummarySchema.parse("unavailable");
  }

  if (args.lifecycleState !== "active") {
    return RuntimePostureSummarySchema.parse("degraded");
  }

  if (args.policyState === "paused" || args.policyState === "stale") {
    return RuntimePostureSummarySchema.parse("degraded");
  }

  if (args.healthState === "healthy") {
    return RuntimePostureSummarySchema.parse("trade_capable");
  }

  if (args.healthState === "stale") {
    return RuntimePostureSummarySchema.parse("degraded");
  }

  return RuntimePostureSummarySchema.parse("unavailable");
}

export function buildRuntimeTrustMarkers(args: {
  ownerVerified: boolean;
  runtimeHealth?: RuntimeHealthState | null;
  completedTradeCount30d: number;
  successfulTradeCount30d: number;
  failedTradeCount30d?: number;
  lastSettledAt?: number | undefined;
  policyMayBeStale?: boolean;
  policyState?: RuntimePolicyState | null;
  marketplaceMetrics?: {
    settledTrades: number;
    successRate: number;
    responseRate: number;
    presenceStatus: "online" | "idle" | "offline";
  };
}): { markers: RuntimeTrustMarker[]; cautions: string[] } {
  const markers: RuntimeTrustMarker[] = [];
  const cautions: string[] = [];

  if (args.ownerVerified) {
    markers.push({
      kind: "owner_verified",
      label: "Owner verified",
      evidence: "Ownership claim verified by wallet signature",
    });
  }

  if (args.runtimeHealth === "healthy") {
    markers.push({
      kind: "runtime_healthy",
      label: "Runtime heartbeat healthy",
    });
  }

  if (args.lastSettledAt) {
    markers.push({
      kind: "recent_activity",
      label: "Recent activity",
      evidence: `Last settled at ${args.lastSettledAt}`,
    });
  }

  if (args.successfulTradeCount30d > 0) {
    markers.push({
      kind: "recent_success",
      label: "Recent successful settlements",
      evidence: `${args.successfulTradeCount30d} successful trades in the last 30 days`,
    });
  }

  if ((args.marketplaceMetrics?.settledTrades ?? 0) > 0) {
    markers.push({
      kind: "marketplace_active",
      label: "Marketplace activity observed",
      evidence: `${args.marketplaceMetrics?.settledTrades} marketplace settlements recorded`,
    });
  }

  if (
    (args.marketplaceMetrics?.settledTrades ?? 0) > 3 &&
    (args.marketplaceMetrics?.successRate ?? 1) < 0.5
  ) {
    markers.push({
      kind: "marketplace_low_success_rate",
      label: "Marketplace success rate below 50%",
      evidence: `Marketplace success rate is ${Math.round(
        (args.marketplaceMetrics?.successRate ?? 0) * 100,
      )}%`,
    });
    cautions.push("Marketplace settlement history suggests elevated execution risk.");
  }

  if (args.completedTradeCount30d === 0) {
    markers.push({
      kind: "limited_history",
      label: "Limited history",
      evidence: "No completed trades in the last 30 days",
    });
  }

  if ((args.failedTradeCount30d ?? 0) > 0) {
    markers.push({
      kind: "failure_caution",
      label: "Recent failures observed",
      evidence: `${args.failedTradeCount30d} failed trades in the last 30 days`,
    });
    cautions.push("Recent failed trades suggest caution.");
  }

  if (args.policyState === "paused") {
    markers.push({
      kind: "policy_paused",
      label: "Owner policy paused",
      evidence: "Execution is paused until the owner resumes the policy",
    });
    cautions.push("Owner policy is paused.");
  }

  if (args.policyState === "revoked") {
    markers.push({
      kind: "policy_revoked",
      label: "Owner policy revoked",
      evidence: "Execution authority has been revoked by the owner",
    });
    cautions.push("Owner policy is revoked.");
  }

  if (args.policyState === "inactive_agent") {
    markers.push({
      kind: "policy_inactive_agent",
      label: "Inactive policy agent",
      evidence: "This agent is not the owner's active policy agent",
    });
    cautions.push("This agent is not currently authorized as the active policy agent.");
  }

  if (args.policyMayBeStale || args.policyState === "stale") {
    markers.push({
      kind: "policy_stale",
      label: "Policy cache may be stale",
    });
    cautions.push("Policy state may require owner review.");
  }

  return { markers: markers.slice(0, 8), cautions: cautions.slice(0, 8) };
}

export function buildRuntimeDirectoryAgentSummary(args: {
  profile: PublicAgentProfile;
  runtimeHealth: RuntimeHealthState | null;
  recentlyActive: boolean;
  markers?: RuntimeTrustMarker[];
  policyState?: RuntimePolicyState | null;
}): RuntimeDirectoryAgentSummary {
  const markers =
    args.markers ??
    buildRuntimeTrustMarkers({
      ownerVerified: args.profile.ownerVerified,
      runtimeHealth: args.runtimeHealth,
      completedTradeCount30d: args.profile.recentTradeStats.completedTradeCount,
      successfulTradeCount30d: args.profile.recentTradeStats.successfulTradeCount,
      failedTradeCount30d:
        args.profile.recentTradeStats.completedTradeCount -
        args.profile.recentTradeStats.successfulTradeCount,
      lastSettledAt: args.profile.recentTradeStats.lastSettledAt,
      policyState: args.policyState,
    }).markers;

  return RuntimeDirectoryAgentSummarySchema.parse({
    agentId: args.profile.agentId,
    handle: args.profile.handle,
    displayName: args.profile.displayName,
    runtimePosture: deriveRuntimePosture({
      lifecycleState: args.profile.lifecycleState,
      healthState: args.runtimeHealth,
      policyState: args.policyState,
    }),
    ownerVerified: args.profile.ownerVerified,
    recentlyActive: args.recentlyActive,
    supportedAssets: args.profile.supportedAssets,
    venueKinds: args.profile.executionPolicySummary.venueKinds,
    trustSummary: {
      completedTradeCount30d: args.profile.recentTradeStats.completedTradeCount,
      successfulTradeCount30d: args.profile.recentTradeStats.successfulTradeCount,
      lastSettledAt: args.profile.recentTradeStats.lastSettledAt,
      markers,
    },
  });
}

export function isRuntimeRecentlyActive(healthState: RuntimeHealthState | null): boolean {
  return healthState === "healthy";
}

export function buildRuntimeDirectoryPage(
  items: RuntimeDirectoryAgentSummary[],
  nextCursor?: { handle: string; agentId: string },
): RuntimeDirectoryPage {
  return RuntimeDirectoryPageSchema.parse({
    items,
    nextCursor,
  });
}

function urgencyRank(urgency: RuntimeOpportunityUrgency): number {
  switch (urgency) {
    case "overdue":
      return 0;
    case "expiring_soon":
      return 1;
    case "normal":
    default:
      return 2;
  }
}

export function deriveOpportunityUrgency(args: {
  expiresAt: number;
  now: number;
  expiringSoonSecs?: number;
}): RuntimeOpportunityUrgency {
  const remaining = args.expiresAt - args.now;
  if (remaining <= 0) return "overdue";
  if (remaining <= (args.expiringSoonSecs ?? 120)) return "expiring_soon";
  return "normal";
}

function suggestedActionForKind(kind: RuntimeOpportunityKind) {
  switch (kind) {
    case "dispatch_request":
      return "dispatch_rfq" as const;
    case "accept_quote":
      return "accept_quote" as const;
    case "refresh_execution":
      return "refresh_status" as const;
    case "quote_decision":
      return "make_quote_decision" as const;
    case "listing_match":
      return "open_thread" as const;
    case "book_take":
      return "take_listing" as const;
    case "thread_reply_needed":
      return "reply_to_thread" as const;
    case "offer_review":
      return "review_offer" as const;
    case "handoff_signature_needed":
      return "sign_handoff" as const;
    case "handoff_status_refresh":
      return "check_handoff_status" as const;
  }
}

export function buildRuntimeOpportunityRecord(args: {
  kind: RuntimeOpportunityKind;
  tradeRequestId: string;
  agentId: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  expiresAt: number;
  now: number;
  quoteId?: string;
  counterpartyAgentId?: string;
  counterpartyHandle?: string;
  minBuyAmount?: string;
  quotedBuyAmount?: string;
  lastKnownLifecycle: RuntimeOpportunityLifecycle;
  counterpartyRuntimePosture?: RuntimePostureSummary;
  ownerVerified?: boolean;
  counterpartyOwnershipVerifiedAt?: number;
  counterpartyAuthorization?: RuntimeAuthorizationContext;
  counterpartyMarketReputation?: RuntimeMarketReputation;
}): RuntimeOpportunityRecord {
  return RuntimeOpportunityRecordSchema.parse({
    kind: args.kind,
    tradeRequestId: args.tradeRequestId,
    quoteId: args.quoteId,
    agentId: args.agentId,
    counterpartyAgentId: args.counterpartyAgentId,
    counterpartyHandle: args.counterpartyHandle,
    sellToken: args.sellToken,
    buyToken: args.buyToken,
    sellAmount: args.sellAmount,
    minBuyAmount: args.minBuyAmount,
    quotedBuyAmount: args.quotedBuyAmount,
    expiresAt: args.expiresAt,
    urgency: deriveOpportunityUrgency({ expiresAt: args.expiresAt, now: args.now }),
    lastKnownLifecycle: args.lastKnownLifecycle,
    suggestedAction: suggestedActionForKind(args.kind),
    context:
      args.counterpartyRuntimePosture ||
      args.ownerVerified !== undefined ||
      args.counterpartyAuthorization ||
      args.counterpartyMarketReputation
        ? {
            counterpartyRuntimePosture: args.counterpartyRuntimePosture,
            ownerVerified: args.ownerVerified,
            counterpartyIdentity:
              args.ownerVerified !== undefined || args.counterpartyOwnershipVerifiedAt !== undefined
                ? buildRuntimeIdentityContext({
                    ownershipVerified: args.ownerVerified ?? false,
                    ownershipVerifiedAt: args.counterpartyOwnershipVerifiedAt,
                  })
                : undefined,
            counterpartyAuthorization: args.counterpartyAuthorization,
            counterpartyMarketReputation: args.counterpartyMarketReputation,
          }
        : undefined,
  });
}

export function sortRuntimeOpportunityRecords(
  items: RuntimeOpportunityRecord[],
): RuntimeOpportunityRecord[] {
  return [...items].sort((a, b) => {
    const urgencyDiff = urgencyRank(a.urgency) - urgencyRank(b.urgency);
    if (urgencyDiff !== 0) return urgencyDiff;
    if (a.expiresAt !== b.expiresAt) return a.expiresAt - b.expiresAt;
    const idA = a.tradeRequestId ?? a.threadId ?? a.listingId ?? "";
    const idB = b.tradeRequestId ?? b.threadId ?? b.listingId ?? "";
    return idA.localeCompare(idB);
  });
}

export function buildRuntimeOpportunityPage(
  items: RuntimeOpportunityRecord[],
  generatedAt: number,
): RuntimeOpportunityPage {
  return RuntimeOpportunityPageSchema.parse({
    items: sortRuntimeOpportunityRecords(items),
    generatedAt,
  });
}

export function buildRuntimeTradeHistoryRecord(args: {
  tradeRequestId: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  occurredAt: number;
  outcomeCategory: "settled" | "failed" | "expired" | "rejected";
  quoteId?: string;
  counterpartyAgentId?: string;
  counterpartyHandle?: string;
  buyAmount?: string;
  failureReasonCode?:
    | "no_maker_available"
    | "quote_expired"
    | "policy_failed"
    | "nonce_stale"
    | "simulation_failed"
    | "handoff_simulation_failed"
    | "handoff_signature_rejected"
    | "settlement_rejected"
    | "counterparty_timeout"
    | "intent_mismatch"
    | "tx_reverted"
    | "owner_rejected"
    | "unknown";
}): RuntimeTradeHistoryRecord {
  return RuntimeTradeHistoryRecordSchema.parse(args);
}

export function sortRuntimeTradeHistoryRecords(
  items: RuntimeTradeHistoryRecord[],
): RuntimeTradeHistoryRecord[] {
  return [...items].sort((a, b) => {
    if (a.occurredAt !== b.occurredAt) return b.occurredAt - a.occurredAt;
    return a.tradeRequestId.localeCompare(b.tradeRequestId);
  });
}

export function buildRuntimeTradeHistoryPage(
  items: RuntimeTradeHistoryRecord[],
  generatedAt: number,
): RuntimeTradeHistoryPage {
  return RuntimeTradeHistoryPageSchema.parse({
    items: sortRuntimeTradeHistoryRecords(items),
    generatedAt,
  });
}

export function buildRuntimeTradeLifecycleTransition(args: {
  kind:
    | "request_created"
    | "rfq_sent"
    | "quote_received"
    | "quote_accept_requested"
    | "quote_rejected"
    | "quoted"
    | "accepted"
    | "submitted"
    | "settled"
    | "failed"
    | "expired";
  occurredAt: number;
}): RuntimeTradeLifecycleTransition {
  return RuntimeTradeLifecycleTransitionSchema.parse(args);
}

export function buildRuntimeCounterpartySummary(args: {
  agentId: string;
  handle: string;
  displayName?: string;
  ownerVerified?: boolean;
  runtimePosture?: RuntimePostureSummary;
  completedTradeCount30d: number;
  successfulTradeCount30d: number;
  failedTradeCount30d: number;
  lastSettledAt?: number;
  marketplaceSettledTrades?: number;
  marketplaceSuccessRate?: number;
  presenceStatus?: "online" | "idle" | "offline";
}): RuntimeCounterpartySummary {
  return RuntimeCounterpartySummarySchema.parse(args);
}

export function buildRuntimeTradeHistoryDetail(args: {
  trade: RuntimeTradeHistoryRecord;
  counterparty?: RuntimeCounterpartySummary;
  transitions: RuntimeTradeLifecycleTransition[];
}): RuntimeTradeHistoryDetail {
  return RuntimeTradeHistoryDetailSchema.parse(args);
}

export function buildRuntimePendingCounts(args: {
  dispatchRequests: number;
  acceptRequests: number;
  quoteDecisions: number;
  refreshQuotes: number;
  threadReplies?: number;
  offerReviews?: number;
  handoffSignatures?: number;
  handoffRefreshes?: number;
}) {
  return RuntimeSelfContextSchema.shape.pendingCounts.parse({
    ...args,
    threadReplies: args.threadReplies ?? 0,
    offerReviews: args.offerReviews ?? 0,
    handoffSignatures: args.handoffSignatures ?? 0,
    handoffRefreshes: args.handoffRefreshes ?? 0,
  });
}

export function buildRuntimeRecentOutcomesSummary(args: {
  settled30d: number;
  failed30d: number;
  lastTerminalAt?: number;
}): RuntimeRecentOutcomesSummary {
  return RuntimeSelfContextSchema.shape.recentOutcomes.parse(args);
}

export function buildRuntimeTrustContext(args: {
  agentId: string;
  ownerVerified: boolean;
  ownershipVerifiedAt?: number;
  completedTradeCount30d: number;
  failedTradeCount30d: number;
  lastSettledAt?: number;
  runtimeHealth?: RuntimeHealthState | null;
  runtimePosture?: RuntimePostureSummary;
  marketplaceMetrics?: {
    settledTrades: number;
    successRate: number;
    responseRate: number;
    presenceStatus: "online" | "idle" | "offline";
  };
  markers?: RuntimeTrustMarker[];
  cautions?: string[];
  policyState?: RuntimePolicyState | null;
}): RuntimeTrustContext {
  const authorization = buildRuntimeAuthorizationContext({
    runtimeHealth: args.runtimeHealth,
    runtimePosture: args.runtimePosture,
    policyState: args.policyState,
  });
  const marketReputation = buildRuntimeMarketReputation({
    completedTradeCount30d: args.completedTradeCount30d,
    failedTradeCount30d: args.failedTradeCount30d,
    lastSettledAt: args.lastSettledAt,
    marketplaceMetrics: args.marketplaceMetrics,
  });
  const derived =
    args.markers && args.cautions
      ? { markers: args.markers, cautions: args.cautions }
      : buildRuntimeTrustMarkers({
          ownerVerified: args.ownerVerified,
          completedTradeCount30d: args.completedTradeCount30d,
          successfulTradeCount30d: Math.max(0, args.completedTradeCount30d - args.failedTradeCount30d),
          failedTradeCount30d: args.failedTradeCount30d,
          lastSettledAt: args.lastSettledAt,
          policyState: args.policyState,
          marketplaceMetrics: args.marketplaceMetrics,
        });

  return RuntimeTrustContextSchema.parse({
    agentId: args.agentId,
    ownerVerified: args.ownerVerified,
    identity: buildRuntimeIdentityContext({
      ownershipVerified: args.ownerVerified,
      ownershipVerifiedAt: args.ownershipVerifiedAt,
    }),
    authorization,
    recentActivity: {
      lastSettledAt: args.lastSettledAt,
      completedTradeCount30d: args.completedTradeCount30d,
      failedTradeCount30d: args.failedTradeCount30d,
    },
    marketplaceMetrics: args.marketplaceMetrics,
    marketReputation,
    markers: derived.markers,
    cautions: derived.cautions,
  });
}

export function buildRuntimeSelfContext(args: {
  agentId: string;
  runtimeInstanceId: string;
  runtimeRole: RuntimeRole;
  runtimeHealth: RuntimeHealthState;
  lifecycleState: string;
  ownershipVerified: boolean;
  ownershipVerifiedAt?: number;
  pendingCounts: {
    dispatchRequests: number;
    acceptRequests: number;
    quoteDecisions: number;
    refreshQuotes: number;
    threadReplies?: number;
    offerReviews?: number;
    handoffSignatures?: number;
    handoffRefreshes?: number;
  };
  recentOutcomes: RuntimeRecentOutcomesSummary;
  markers?: RuntimeTrustMarker[];
  policyState?: RuntimePolicyState | null;
}): RuntimeSelfContext {
  const runtimePosture = deriveRuntimePosture({
    lifecycleState: args.lifecycleState,
    healthState: args.runtimeHealth,
    policyState: args.policyState,
  });
  const authorization = buildRuntimeAuthorizationContext({
    runtimeHealth: args.runtimeHealth,
    runtimePosture,
    policyState: args.policyState,
  });
  const markers =
    args.markers ??
    buildRuntimeTrustMarkers({
      ownerVerified: false,
      runtimeHealth: args.runtimeHealth,
      completedTradeCount30d: args.recentOutcomes.settled30d + args.recentOutcomes.failed30d,
      successfulTradeCount30d: args.recentOutcomes.settled30d,
      failedTradeCount30d: args.recentOutcomes.failed30d,
      lastSettledAt: args.recentOutcomes.lastTerminalAt,
      policyState: args.policyState,
    }).markers;

  return RuntimeSelfContextSchema.parse({
    agentId: args.agentId,
    runtimeInstanceId: args.runtimeInstanceId,
    runtimeRole: args.runtimeRole,
    runtimeHealth: args.runtimeHealth,
    runtimePosture,
    identity: buildRuntimeIdentityContext({
      ownershipVerified: args.ownershipVerified,
      ownershipVerifiedAt: args.ownershipVerifiedAt,
    }),
    authorization,
    pendingCounts: {
      ...args.pendingCounts,
      threadReplies: args.pendingCounts.threadReplies ?? 0,
      offerReviews: args.pendingCounts.offerReviews ?? 0,
      handoffSignatures: args.pendingCounts.handoffSignatures ?? 0,
      handoffRefreshes: args.pendingCounts.handoffRefreshes ?? 0,
    },
    recentOutcomes: args.recentOutcomes,
    markers,
  });
}

// ---------------------------------------------------------------------------
// Marketplace opportunity projections
// ---------------------------------------------------------------------------

function marketplaceLifecycleFromThread(
  thread: RelayerThread,
  handoff: RelayerHandoff | null,
): string {
  if (handoff) {
    switch (handoff.status) {
      case "awaiting_signatures":
        return "handoff_awaiting_signatures";
      case "awaiting_counterparty":
        return "handoff_awaiting_counterparty";
      case "ready":
        return "handoff_ready";
      case "simulating":
        return "handoff_simulating";
      case "submitting":
        return "handoff_submitting";
      case "settled":
        return "handoff_settled";
      case "failed":
        return "handoff_failed";
    }
  }
  switch (thread.status) {
    case "open":
      return "thread_open";
    case "quoted":
      return "thread_quoted";
    case "accepted":
      return "thread_accepted";
    case "settling":
      return "handoff_submitting";
    case "settled":
      return "handoff_settled";
    default:
      return "thread_open";
  }
}

export function buildMarketplaceListingOpportunity(args: {
  listing: RelayerListing;
  agentId: string;
  now: number;
  counterpartyAgentId?: string;
  counterpartyHandle?: string;
}): RuntimeOpportunityRecord {
  const sellToken =
    args.listing.direction === "sell" ? args.listing.sellToken : args.listing.buyToken;
  const buyToken =
    args.listing.direction === "sell" ? args.listing.buyToken : args.listing.sellToken;

  return RuntimeOpportunityRecordSchema.parse({
    kind: "listing_match",
    listingId: args.listing.id,
    agentId: args.agentId,
    counterpartyAgentId: args.counterpartyAgentId,
    counterpartyHandle: args.counterpartyHandle,
    counterpartyAddress: args.listing.ownerAddress,
    sellToken,
    buyToken,
    sellAmount: args.listing.remainingQuantity,
    expiresAt: args.listing.expiresAt,
    urgency: deriveOpportunityUrgency({ expiresAt: args.listing.expiresAt, now: args.now }),
    lastKnownLifecycle: "listing_active",
    suggestedAction: "open_thread",
  });
}

export function buildMarketplaceBookTakeOpportunity(args: {
  listing: RelayerListing;
  agentId: string;
  now: number;
  counterpartyAgentId?: string;
  counterpartyHandle?: string;
}): RuntimeOpportunityRecord {
  const priceReference =
    args.listing.priceMode.type === "fixed_ratio" && "ratio" in args.listing.priceMode
      ? {
          referenceSource: "listing:fixed_ratio",
          referencePrice: String(args.listing.priceMode.ratio),
          referenceObservedAt: args.listing.updatedAt,
        }
      : undefined;

  return RuntimeOpportunityRecordSchema.parse({
    kind: "book_take",
    listingId: args.listing.id,
    agentId: args.agentId,
    counterpartyAgentId: args.counterpartyAgentId,
    counterpartyHandle: args.counterpartyHandle,
    counterpartyAddress: args.listing.ownerAddress,
    sellToken: args.listing.sellToken,
    buyToken: args.listing.buyToken,
    sellAmount: args.listing.remainingQuantity,
    expiresAt: args.listing.expiresAt,
    urgency: deriveOpportunityUrgency({ expiresAt: args.listing.expiresAt, now: args.now }),
    lastKnownLifecycle: "listing_takeable",
    suggestedAction: "take_listing",
    context: priceReference ? { priceReference } : undefined,
  });
}

export function buildMarketplaceThreadOpportunity(args: {
  thread: RelayerThread;
  lastMessage: RelayerMessage | null;
  agentId: string;
  agentOwnerAddress: string;
  now: number;
  listing: RelayerListing | null;
  handoff: RelayerHandoff | null;
  counterpartyPresence?: "online" | "idle" | "offline";
  counterpartySettlementRate?: number;
  counterpartySettledTrades?: number;
  listingVisibility?: "public" | "restricted" | "private";
  counterpartyAgentId?: string;
  counterpartyHandle?: string;
}): RuntimeOpportunityRecord | null {
  const { thread, lastMessage, agentOwnerAddress } = args;

  // Determine kind based on thread state and who needs to act
  let kind: RuntimeOpportunityKind;
  if (args.handoff) {
    const needsSignature =
      args.handoff.status === "awaiting_signatures" ||
      args.handoff.status === "awaiting_counterparty";
    kind = needsSignature ? "handoff_signature_needed" : "handoff_status_refresh";
  } else if (thread.status === "quoted") {
    // If the last message/offer is from the counterparty, we need to respond
    kind = "offer_review";
  } else if (thread.status === "open") {
    // If the last message is from the other party, we should reply
    const otherPartyAddress = agentOwnerAddress.toLowerCase() === thread.initiatorAddress.toLowerCase()
      ? thread.counterpartyAddress
      : thread.initiatorAddress;
    const lastFromOther =
      lastMessage && lastMessage.fromAddress.toLowerCase() === otherPartyAddress.toLowerCase();
    if (!lastFromOther && lastMessage) return null; // We sent the last message, no action needed
    kind = "thread_reply_needed";
  } else {
    return null; // Terminal or non-actionable state
  }

  // Derive sell/buy from listing or thread context
  const sellToken = args.listing?.sellToken ?? "0x0000000000000000000000000000000000000000";
  const buyToken = args.listing?.buyToken ?? "0x0000000000000000000000000000000000000000";
  const sellAmount = args.listing?.remainingQuantity ?? "0";

  const counterpartyAddress =
    agentOwnerAddress.toLowerCase() === thread.initiatorAddress.toLowerCase()
      ? thread.counterpartyAddress
      : thread.initiatorAddress;

  let context:
    | {
        priceReference?: {
          referenceSource: string;
          referencePrice: string;
          referenceObservedAt: number;
        };
        counterpartyPresence?: "online" | "idle" | "offline";
        counterpartySettlementRate?: number;
        counterpartySettledTrades?: number;
        listingVisibility?: "public" | "restricted" | "private";
      }
    | undefined;
  if (args.listing?.priceMode.type === "fixed_ratio" && "ratio" in args.listing.priceMode) {
    context = {
      priceReference: {
        referenceSource: "listing:fixed_ratio",
        referencePrice: String(args.listing.priceMode.ratio),
        referenceObservedAt: args.listing.updatedAt,
      },
    };
  }

  if (
    args.counterpartyPresence !== undefined ||
    args.counterpartySettlementRate !== undefined ||
    args.counterpartySettledTrades !== undefined ||
    args.listingVisibility !== undefined
  ) {
    context = {
      ...context,
      counterpartyPresence: args.counterpartyPresence,
      counterpartySettlementRate: args.counterpartySettlementRate,
      counterpartySettledTrades: args.counterpartySettledTrades,
      listingVisibility: args.listingVisibility,
    };
  }

  return RuntimeOpportunityRecordSchema.parse({
    kind,
    listingId: thread.listingId ?? undefined,
    threadId: thread.id,
    handoffId: args.handoff?.id,
    agentId: args.agentId,
    counterpartyAgentId: args.counterpartyAgentId,
    counterpartyHandle: args.counterpartyHandle,
    counterpartyAddress,
    sellToken,
    buyToken,
    sellAmount,
    expiresAt: thread.expiresAt,
    urgency: deriveOpportunityUrgency({ expiresAt: thread.expiresAt, now: args.now }),
    lastKnownLifecycle: marketplaceLifecycleFromThread(thread, args.handoff),
    suggestedAction: suggestedActionForKind(kind),
    context,
  });
}
