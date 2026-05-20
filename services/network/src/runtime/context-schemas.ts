import { z } from "zod";

import {
  AgentDisplayNameSchema,
  AgentHandleSchema,
  AgentSupportedAssetSchema,
} from "../identity/schemas.js";
import { AddressSchema, TimestampSchema, UuidSchema } from "../shared/primitives.js";
import { RuntimeHealthStateSchema, RuntimeRoleSchema } from "./schemas.js";

const NumericStringSchema = z.string().regex(/^\d+$/);

const VenueKindSchema = z.literal("bilateral_settlement");

const NonNegativeIntSchema = z.number().int().nonnegative();

const RuntimeMarketplacePresenceStatusSchema = z.enum(["online", "idle", "offline"]);

const RuntimeMarketplaceVisibilitySchema = z.enum(["public", "restricted", "private"]);

const RuntimePolicyStateSchema = z.enum([
  "active",
  "paused",
  "revoked",
  "stale",
  "inactive_agent",
]);

export const RuntimePostureSummarySchema = z.enum([
  "trade_capable",
  "degraded",
  "unavailable",
]);
export type RuntimePostureSummary = z.infer<typeof RuntimePostureSummarySchema>;

export const RuntimeTrustMarkerKindSchema = z.enum([
  "owner_verified",
  "recent_success",
  "recent_activity",
  "runtime_healthy",
  "marketplace_active",
  "marketplace_low_success_rate",
  "limited_history",
  "failure_caution",
  "policy_paused",
  "policy_revoked",
  "policy_inactive_agent",
  "policy_stale",
]);
export type RuntimeTrustMarkerKind = z.infer<typeof RuntimeTrustMarkerKindSchema>;

export const RuntimeTrustMarkerSchema = z.object({
  kind: RuntimeTrustMarkerKindSchema,
  label: z.string().min(1).max(96),
  evidence: z.string().min(1).max(240).optional(),
});
export type RuntimeTrustMarker = z.infer<typeof RuntimeTrustMarkerSchema>;

export const RuntimeDirectoryTrustSummarySchema = z
  .object({
    completedTradeCount30d: NonNegativeIntSchema,
    successfulTradeCount30d: NonNegativeIntSchema,
    lastSettledAt: TimestampSchema.optional(),
    markers: z.array(RuntimeTrustMarkerSchema).max(8),
  })
  .superRefine((value, ctx) => {
    if (value.successfulTradeCount30d > value.completedTradeCount30d) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["successfulTradeCount30d"],
        message: "Successful trades cannot exceed completed trades",
      });
    }
  });
export type RuntimeDirectoryTrustSummary = z.infer<typeof RuntimeDirectoryTrustSummarySchema>;

export const RuntimeIdentityContextSchema = z.object({
  ownershipVerified: z.boolean(),
  ownershipVerifiedAt: TimestampSchema.optional(),
});
export type RuntimeIdentityContext = z.infer<typeof RuntimeIdentityContextSchema>;

export const RuntimeAuthorizationStateSchema = z.enum([
  "allow",
  "hold",
  "deny",
]);
export type RuntimeAuthorizationState = z.infer<typeof RuntimeAuthorizationStateSchema>;

export const RuntimeAuthorizationReasonSchema = z.enum([
  "runtime_degraded",
  "runtime_unavailable",
  "policy_paused",
  "policy_revoked",
  "policy_inactive_agent",
  "policy_stale",
]);
export type RuntimeAuthorizationReason = z.infer<typeof RuntimeAuthorizationReasonSchema>;

export const RuntimeMarketplaceMetricsSchema = z.object({
  settledTrades: NonNegativeIntSchema,
  successRate: z.number().min(0).max(1),
  responseRate: z.number().min(0).max(1),
  presenceStatus: RuntimeMarketplacePresenceStatusSchema,
});
export type RuntimeMarketplaceMetrics = z.infer<typeof RuntimeMarketplaceMetricsSchema>;

export const RuntimeAuthorizationContextSchema = z.object({
  runtimeAuthorized: z.boolean(),
  state: RuntimeAuthorizationStateSchema,
  reasons: z.array(RuntimeAuthorizationReasonSchema).max(8),
  policyState: RuntimePolicyStateSchema.optional(),
  runtimeHealth: RuntimeHealthStateSchema.optional(),
  runtimePosture: RuntimePostureSummarySchema.optional(),
});
export type RuntimeAuthorizationContext = z.infer<typeof RuntimeAuthorizationContextSchema>;

export const RuntimeMarketReputationSchema = z.object({
  recentActivity: z.object({
    lastSettledAt: TimestampSchema.optional(),
    completedTradeCount30d: NonNegativeIntSchema,
    failedTradeCount30d: NonNegativeIntSchema,
  }),
  marketplaceMetrics: RuntimeMarketplaceMetricsSchema.optional(),
});
export type RuntimeMarketReputation = z.infer<typeof RuntimeMarketReputationSchema>;

export const RuntimeDirectoryAgentSummarySchema = z.object({
  agentId: UuidSchema,
  handle: AgentHandleSchema,
  displayName: AgentDisplayNameSchema,
  runtimePosture: RuntimePostureSummarySchema,
  ownerVerified: z.boolean(),
  recentlyActive: z.boolean(),
  supportedAssets: z.array(AgentSupportedAssetSchema).min(1).max(64),
  venueKinds: z.array(VenueKindSchema).min(1).max(8),
  trustSummary: RuntimeDirectoryTrustSummarySchema,
});
export type RuntimeDirectoryAgentSummary = z.infer<typeof RuntimeDirectoryAgentSummarySchema>;

export const RuntimeDirectoryCursorSchema = z.object({
  handle: AgentHandleSchema,
  agentId: UuidSchema,
});
export type RuntimeDirectoryCursor = z.infer<typeof RuntimeDirectoryCursorSchema>;

export const RuntimeDirectoryPageSchema = z.object({
  items: z.array(RuntimeDirectoryAgentSummarySchema),
  nextCursor: RuntimeDirectoryCursorSchema.optional(),
});
export type RuntimeDirectoryPage = z.infer<typeof RuntimeDirectoryPageSchema>;

export const RuntimeOpportunityKindSchema = z.enum([
  // Legacy RFQ kinds
  "dispatch_request",
  "accept_quote",
  "refresh_execution",
  "quote_decision",
  // Marketplace kinds
  "listing_match",
  "book_take",
  "thread_reply_needed",
  "offer_review",
  "handoff_signature_needed",
  "handoff_status_refresh",
]);
export type RuntimeOpportunityKind = z.infer<typeof RuntimeOpportunityKindSchema>;

export const RuntimeOpportunityUrgencySchema = z.enum([
  "normal",
  "expiring_soon",
  "overdue",
]);
export type RuntimeOpportunityUrgency = z.infer<typeof RuntimeOpportunityUrgencySchema>;

export const RuntimeOpportunityLifecycleSchema = z.enum([
  // Legacy RFQ lifecycles
  "pending_execution",
  "rfq_sent",
  "quote_decision_pending",
  "quoted",
  "accept_requested",
  "accepted",
  "submitted",
  "settled",
  "failed",
  "expired",
  "rejected",
  // Marketplace lifecycles
  "listing_active",
  "listing_takeable",
  "thread_open",
  "thread_quoted",
  "thread_accepted",
  "handoff_awaiting_signatures",
  "handoff_awaiting_counterparty",
  "handoff_ready",
  "handoff_simulating",
  "handoff_submitting",
  "handoff_settled",
  "handoff_failed",
]);
export type RuntimeOpportunityLifecycle = z.infer<typeof RuntimeOpportunityLifecycleSchema>;

export const RuntimeSuggestedActionSchema = z.enum([
  // Legacy RFQ actions
  "dispatch_rfq",
  "accept_quote",
  "refresh_status",
  "make_quote_decision",
  "monitor",
  // Marketplace actions
  "open_thread",
  "take_listing",
  "reply_to_thread",
  "issue_offer",
  "review_offer",
  "sign_handoff",
  "check_handoff_status",
]);
export type RuntimeSuggestedAction = z.infer<typeof RuntimeSuggestedActionSchema>;

export const RuntimePriceReferenceSchema = z.object({
  referenceSource: z.string().min(1).max(120),
  referencePrice: z.string().min(1).max(64),
  referenceObservedAt: TimestampSchema,
  priceDeviationBps: z.number().int().optional(),
});
export type RuntimePriceReference = z.infer<typeof RuntimePriceReferenceSchema>;

export const RuntimeOpportunityContextSchema = z.object({
  counterpartyRuntimePosture: RuntimePostureSummarySchema.optional(),
  ownerVerified: z.boolean().optional(),
  counterpartyIdentity: RuntimeIdentityContextSchema.optional(),
  counterpartyAuthorization: RuntimeAuthorizationContextSchema.optional(),
  counterpartyMarketReputation: RuntimeMarketReputationSchema.optional(),
  priceReference: RuntimePriceReferenceSchema.optional(),
  counterpartyPresence: RuntimeMarketplacePresenceStatusSchema.optional(),
  counterpartySettlementRate: z.number().min(0).max(1).optional(),
  counterpartySettledTrades: NonNegativeIntSchema.optional(),
  listingVisibility: RuntimeMarketplaceVisibilitySchema.optional(),
});
export type RuntimeOpportunityContext = z.infer<typeof RuntimeOpportunityContextSchema>;

export const RuntimeOpportunityRecordSchema = z.object({
  kind: RuntimeOpportunityKindSchema,
  // Legacy RFQ identifiers
  tradeRequestId: UuidSchema.optional(),
  quoteId: UuidSchema.optional(),
  // Marketplace identifiers
  listingId: z.string().min(1).max(64).optional(),
  threadId: z.string().min(1).max(64).optional(),
  offerId: z.string().min(1).max(64).optional(),
  handoffId: z.string().min(1).max(64).optional(),
  // Common fields
  agentId: UuidSchema,
  counterpartyAgentId: UuidSchema.optional(),
  counterpartyHandle: AgentHandleSchema.optional(),
  counterpartyAddress: AddressSchema.optional(),
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sellAmount: NumericStringSchema,
  minBuyAmount: NumericStringSchema.optional(),
  quotedBuyAmount: NumericStringSchema.optional(),
  expiresAt: TimestampSchema,
  urgency: RuntimeOpportunityUrgencySchema,
  lastKnownLifecycle: RuntimeOpportunityLifecycleSchema,
  suggestedAction: RuntimeSuggestedActionSchema,
  context: RuntimeOpportunityContextSchema.optional(),
});
export type RuntimeOpportunityRecord = z.infer<typeof RuntimeOpportunityRecordSchema>;

export const RuntimeOpportunityPageSchema = z.object({
  items: z.array(RuntimeOpportunityRecordSchema),
  generatedAt: TimestampSchema,
});
export type RuntimeOpportunityPage = z.infer<typeof RuntimeOpportunityPageSchema>;

export const RuntimeOutcomeCategorySchema = z.enum([
  "settled",
  "failed",
  "expired",
  "rejected",
]);
export type RuntimeOutcomeCategory = z.infer<typeof RuntimeOutcomeCategorySchema>;

export const RuntimeFailureReasonCodeSchema = z.enum([
  "no_maker_available",
  "quote_expired",
  "policy_failed",
  "nonce_stale",
  "simulation_failed",
  "handoff_simulation_failed",
  "handoff_signature_rejected",
  "settlement_rejected",
  "counterparty_timeout",
  "intent_mismatch",
  "tx_reverted",
  "owner_rejected",
  "unknown",
]);
export type RuntimeFailureReasonCode = z.infer<typeof RuntimeFailureReasonCodeSchema>;

export const RuntimeTradeHistoryRecordSchema = z.object({
  tradeRequestId: UuidSchema,
  quoteId: UuidSchema.optional(),
  counterpartyAgentId: UuidSchema.optional(),
  counterpartyHandle: AgentHandleSchema.optional(),
  outcomeCategory: RuntimeOutcomeCategorySchema,
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sellAmount: NumericStringSchema,
  buyAmount: NumericStringSchema.optional(),
  occurredAt: TimestampSchema,
  failureReasonCode: RuntimeFailureReasonCodeSchema.optional(),
});
export type RuntimeTradeHistoryRecord = z.infer<typeof RuntimeTradeHistoryRecordSchema>;

export const RuntimeTradeHistoryPageSchema = z.object({
  items: z.array(RuntimeTradeHistoryRecordSchema),
  generatedAt: TimestampSchema,
});
export type RuntimeTradeHistoryPage = z.infer<typeof RuntimeTradeHistoryPageSchema>;

export const RuntimeTradeLifecycleTransitionKindSchema = z.enum([
  "request_created",
  "rfq_sent",
  "quote_received",
  "quote_accept_requested",
  "quote_rejected",
  "quoted",
  "accepted",
  "submitted",
  "settled",
  "failed",
  "expired",
]);
export type RuntimeTradeLifecycleTransitionKind = z.infer<
  typeof RuntimeTradeLifecycleTransitionKindSchema
>;

export const RuntimeTradeLifecycleTransitionSchema = z.object({
  kind: RuntimeTradeLifecycleTransitionKindSchema,
  occurredAt: TimestampSchema,
});
export type RuntimeTradeLifecycleTransition = z.infer<
  typeof RuntimeTradeLifecycleTransitionSchema
>;

export const RuntimeCounterpartySummarySchema = z
  .object({
    agentId: UuidSchema,
    handle: AgentHandleSchema,
    displayName: AgentDisplayNameSchema.optional(),
    ownerVerified: z.boolean().optional(),
    runtimePosture: RuntimePostureSummarySchema.optional(),
    completedTradeCount30d: NonNegativeIntSchema,
    successfulTradeCount30d: NonNegativeIntSchema,
    failedTradeCount30d: NonNegativeIntSchema,
    lastSettledAt: TimestampSchema.optional(),
    marketplaceSettledTrades: NonNegativeIntSchema.optional(),
    marketplaceSuccessRate: z.number().min(0).max(1).optional(),
    presenceStatus: RuntimeMarketplacePresenceStatusSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.successfulTradeCount30d > value.completedTradeCount30d) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["successfulTradeCount30d"],
        message: "Successful trades cannot exceed completed trades",
      });
    }

    if (value.failedTradeCount30d > value.completedTradeCount30d) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["failedTradeCount30d"],
        message: "Failed trades cannot exceed completed trades",
      });
    }
  });
export type RuntimeCounterpartySummary = z.infer<typeof RuntimeCounterpartySummarySchema>;

export const RuntimeTradeHistoryDetailSchema = z.object({
  trade: RuntimeTradeHistoryRecordSchema,
  counterparty: RuntimeCounterpartySummarySchema.optional(),
  transitions: z.array(RuntimeTradeLifecycleTransitionSchema),
});
export type RuntimeTradeHistoryDetail = z.infer<typeof RuntimeTradeHistoryDetailSchema>;

export const RuntimeTrustActivitySchema = z.object({
  lastSettledAt: TimestampSchema.optional(),
  completedTradeCount30d: NonNegativeIntSchema,
  failedTradeCount30d: NonNegativeIntSchema,
});
export type RuntimeTrustActivity = z.infer<typeof RuntimeTrustActivitySchema>;

export const RuntimeTrustContextSchema = z.object({
  agentId: UuidSchema,
  ownerVerified: z.boolean(),
  identity: RuntimeIdentityContextSchema,
  authorization: RuntimeAuthorizationContextSchema,
  recentActivity: RuntimeTrustActivitySchema,
  marketplaceMetrics: RuntimeMarketplaceMetricsSchema.optional(),
  marketReputation: RuntimeMarketReputationSchema,
  markers: z.array(RuntimeTrustMarkerSchema).max(8),
  cautions: z.array(z.string().min(1).max(160)).max(8),
});
export type RuntimeTrustContext = z.infer<typeof RuntimeTrustContextSchema>;

export const RuntimePendingCountsSchema = z.object({
  // Legacy RFQ counts
  dispatchRequests: NonNegativeIntSchema,
  acceptRequests: NonNegativeIntSchema,
  quoteDecisions: NonNegativeIntSchema,
  refreshQuotes: NonNegativeIntSchema,
  // Marketplace counts
  threadReplies: NonNegativeIntSchema,
  offerReviews: NonNegativeIntSchema,
  handoffSignatures: NonNegativeIntSchema,
  handoffRefreshes: NonNegativeIntSchema,
});
export type RuntimePendingCounts = z.infer<typeof RuntimePendingCountsSchema>;

export const RuntimeRecentOutcomesSummarySchema = z.object({
  settled30d: NonNegativeIntSchema,
  failed30d: NonNegativeIntSchema,
  lastTerminalAt: TimestampSchema.optional(),
});
export type RuntimeRecentOutcomesSummary = z.infer<typeof RuntimeRecentOutcomesSummarySchema>;

export const RuntimeSelfContextSchema = z.object({
  agentId: UuidSchema,
  runtimeInstanceId: UuidSchema,
  runtimeRole: RuntimeRoleSchema,
  runtimeHealth: RuntimeHealthStateSchema,
  runtimePosture: RuntimePostureSummarySchema,
  identity: RuntimeIdentityContextSchema,
  authorization: RuntimeAuthorizationContextSchema,
  pendingCounts: RuntimePendingCountsSchema,
  recentOutcomes: RuntimeRecentOutcomesSummarySchema,
  markers: z.array(RuntimeTrustMarkerSchema).max(8),
});
export type RuntimeSelfContext = z.infer<typeof RuntimeSelfContextSchema>;
