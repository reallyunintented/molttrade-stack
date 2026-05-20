import { z } from "zod";

import type {
  MarketReferenceSnapshot,
  RuntimeOpportunityPage,
  RuntimeSelfContext,
  RuntimeTrustContext,
} from "@molttrade/agent-sdk";
import { MarketReferenceSnapshotSchema } from "@molttrade/agent-sdk";
import {
  BookEntrySchema,
  IssueOfferRequestSchema,
  MarketplaceHandoffSchema,
  MarketplaceMessageSchema,
  MarketplaceOfferSchema,
  MarketplaceReputationSchema,
  MarketplaceThreadSchema,
} from "@molttrade/api/src/schemas.js";

import { RFQStatusSchema } from "../state.js";

const AddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

const QueueTradeRequestSchema = z.object({
  requestId: z.string().uuid(),
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sellAmount: z.string().regex(/^\d+$/),
  minBuyAmount: z.string().regex(/^\d+$/),
  expiresAt: z.number().int().positive(),
});

const QueueTradeQuoteSchema = z.object({
  quoteId: z.string().uuid(),
  rfqStatus: RFQStatusSchema,
});

export const DispatchRequestActionSchema = z.object({
  tradeRequestId: z.string().uuid(),
  relayerPeerOwner: AddressSchema,
  request: QueueTradeRequestSchema,
});

export const AcceptRequestActionSchema = z.object({
  tradeRequestId: z.string().uuid(),
  quoteId: z.string().uuid(),
  request: QueueTradeRequestSchema,
  quote: QueueTradeQuoteSchema,
});

export const RefreshQuoteActionSchema = z.object({
  tradeRequestId: z.string().uuid(),
  quoteId: z.string().uuid(),
  lastKnownState: z.enum(["accepted", "submitted"]),
});

export const PendingActionsSchema = z.object({
  dispatchRequests: z.array(DispatchRequestActionSchema),
  acceptRequests: z.array(AcceptRequestActionSchema),
  refreshQuotes: z.array(RefreshQuoteActionSchema),
});

export const DecisionConstraintsSchema = z.object({
  maxSellAmountsPerToken: z.record(z.string(), z.string().regex(/^\d+$/)),
  allowedSellTokens: z.array(AddressSchema),
  allowedBuyTokens: z.array(AddressSchema),
  allowedCounterparties: z.array(AddressSchema),
  singleLiveGate: z.boolean(),
});

// Use z.custom to avoid duplicating the full RuntimeOpportunityRecord shape here.
// DispatchDecisionInput and QuoteDecisionInput only receive RFQ-era opportunities,
// but the type must accept the full union since RuntimeOpportunity includes marketplace kinds.
const OpportunityRecordSchema = z.custom<RuntimeOpportunity>();
const DecisionMarketReferenceSchema = z.object({
  snapshot: MarketReferenceSnapshotSchema,
  stale: z.boolean(),
});

export const DispatchDecisionInputSchema = z.object({
  kind: z.literal("dispatch"),
  decisionId: z.string().min(1),
  generatedAt: z.number().int().positive(),
  selfContext: z.custom<RuntimeSelfContext>(),
  opportunity: OpportunityRecordSchema.nullable(),
  counterpartyTrust: z.custom<RuntimeTrustContext | null>(),
  action: DispatchRequestActionSchema,
  constraints: DecisionConstraintsSchema,
  allowedActions: z.tuple([z.literal("dispatch"), z.literal("skip")]),
});

export const QuoteDecisionInputSchema = z.object({
  kind: z.literal("quote"),
  decisionId: z.string().min(1),
  generatedAt: z.number().int().positive(),
  selfContext: z.custom<RuntimeSelfContext>(),
  opportunity: OpportunityRecordSchema.nullable(),
  counterpartyTrust: z.custom<RuntimeTrustContext | null>(),
  marketReference: DecisionMarketReferenceSchema.nullable().optional(),
  action: AcceptRequestActionSchema,
  constraints: DecisionConstraintsSchema,
  allowedActions: z.array(z.enum(["accept", "defer", "reject"])).min(1),
});

export const DispatchDecisionSchema = z.object({
  action: z.enum(["dispatch", "skip"]),
  reason: z.string().max(500).optional(),
});

export const QuoteDecisionSchema = z.object({
  action: z.enum(["accept", "defer", "reject"]),
  reason: z.string().max(500).optional(),
});

export const MarketplaceThreadActionSchema = z.object({
  thread: MarketplaceThreadSchema,
  messages: z.array(MarketplaceMessageSchema),
  knownOffer: MarketplaceOfferSchema.nullable(),
  knownHandoff: MarketplaceHandoffSchema.nullable(),
  counterpartyReputation: MarketplaceReputationSchema.nullable(),
});

export const MarketplaceDecisionInputSchema = z.object({
  kind: z.literal("marketplace"),
  decisionId: z.string().min(1),
  generatedAt: z.number().int().positive(),
  selfContext: z.custom<RuntimeSelfContext>(),
  opportunity: z.custom<RuntimeOpportunity | null>(),
  counterpartyTrust: z.custom<RuntimeTrustContext | null>(),
  marketReference: DecisionMarketReferenceSchema.nullable().optional(),
  action: MarketplaceThreadActionSchema,
  constraints: DecisionConstraintsSchema,
  allowedActions: z
    .array(z.enum(["issue_offer", "create_handoff", "sign_handoff", "skip"]))
    .min(1),
});

export const MarketplaceDecisionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("issue_offer"),
    offer: IssueOfferRequestSchema,
    reason: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("create_handoff"),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("sign_handoff"),
    side: z.enum(["A", "B"]).optional(),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("skip"),
    reason: z.string().max(500).optional(),
  }),
]);

export type DispatchAction = z.infer<typeof DispatchRequestActionSchema>;
export type AcceptAction = z.infer<typeof AcceptRequestActionSchema>;
export type RefreshAction = z.infer<typeof RefreshQuoteActionSchema>;
export type PendingActions = z.infer<typeof PendingActionsSchema>;
export type DecisionConstraints = z.infer<typeof DecisionConstraintsSchema>;
export type RuntimeOpportunity = RuntimeOpportunityPage["items"][number];
export type DecisionMarketReference = {
  snapshot: MarketReferenceSnapshot;
  stale: boolean;
};
export type DispatchDecisionInput = z.infer<typeof DispatchDecisionInputSchema>;
export type QuoteDecisionInput = z.infer<typeof QuoteDecisionInputSchema>;
export type DispatchDecision = z.infer<typeof DispatchDecisionSchema>;
export type QuoteDecision = z.infer<typeof QuoteDecisionSchema>;
export type MarketplaceThreadAction = z.infer<typeof MarketplaceThreadActionSchema>;
export type MarketplaceDecisionInput = z.infer<typeof MarketplaceDecisionInputSchema>;
export type MarketplaceDecision = z.infer<typeof MarketplaceDecisionSchema>;

export const BookTakeDecisionInputSchema = z.object({
  kind: z.literal("book_take"),
  decisionId: z.string().min(1),
  generatedAt: z.number().int().positive(),
  selfContext: z.custom<RuntimeSelfContext>(),
  opportunity: OpportunityRecordSchema.nullable(),
  counterpartyTrust: z.custom<RuntimeTrustContext | null>(),
  listing: BookEntrySchema,
  constraints: DecisionConstraintsSchema,
  allowedActions: z.array(z.enum(["take", "skip"])).min(1),
});

export const BookTakeDecisionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("take"),
    takeAmount: z.string().regex(/^\d+$/),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("skip"),
    reason: z.string().max(500).optional(),
  }),
]);

export type BookTakeDecisionInput = z.infer<typeof BookTakeDecisionInputSchema>;
export type BookTakeDecision = z.infer<typeof BookTakeDecisionSchema>;

export interface DecisionEngine {
  decideDispatch(input: DispatchDecisionInput): Promise<DispatchDecision>;
  decideQuote(input: QuoteDecisionInput): Promise<QuoteDecision>;
  makeMarketplaceDecision(input: MarketplaceDecisionInput): Promise<MarketplaceDecision>;
  decideBookTake(input: BookTakeDecisionInput): Promise<BookTakeDecision>;
}
