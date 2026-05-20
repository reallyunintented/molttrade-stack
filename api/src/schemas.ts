import { z } from "zod";

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

const AddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "Invalid Ethereum address");

const Bytes32Schema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "Invalid 32-byte hex string");

const SignatureSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{130}$/, "Invalid 65-byte signature");

// Amounts are decimal strings to avoid bigint in JSON
const AmountSchema = z.string().regex(/^\d+$/, "Amount must be decimal string");

// ---------------------------------------------------------------------------
// RFQErrorCode
// ---------------------------------------------------------------------------

export const RFQErrorCodeSchema = z.enum([
  "no_maker_available",
  "quote_expired",
  "policy_failed",
  "policy_violation",
  "rate_limited",
  "nonce_stale",
  "simulation_failed",
  "intent_mismatch",
  "tx_reverted",
]);
export type RFQErrorCode = z.infer<typeof RFQErrorCodeSchema>;

// ---------------------------------------------------------------------------
// 1. SettlementIntentRef — mirror of onchain SettlementIntent struct
// ---------------------------------------------------------------------------

export const SettlementIntentRefSchema = z.object({
  owner: AddressSchema,
  sellToken: AddressSchema,
  sellAmount: AmountSchema,
  buyToken: AddressSchema,
  minBuyAmount: AmountSchema,
  counterparty: AddressSchema,
  nonce: AmountSchema,
  deadline: z.number().int().positive(),
  policyNonce: AmountSchema,
  maxFeeBps: AmountSchema,
});
export type SettlementIntentRef = z.infer<typeof SettlementIntentRefSchema>;

// ---------------------------------------------------------------------------
// 2. SignedIntentEnvelope — self-describing signed intent bundle
// ---------------------------------------------------------------------------

export const SignedIntentEnvelopeSchema = z.object({
  chainId: z.number().int().positive(),
  settlementContract: AddressSchema,
  intent: SettlementIntentRefSchema,
  signature: SignatureSchema,
});
export type SignedIntentEnvelope = z.infer<typeof SignedIntentEnvelopeSchema>;

// ---------------------------------------------------------------------------
// 3. RFQRequest — agent → relayer
// ---------------------------------------------------------------------------

export const RFQRequestSchema = z
  .object({
    requestId: Bytes32Schema,
    chainId: z.number().int().positive(),
    settlementContract: AddressSchema,
    // The requesting agent's owner address
    agentOwner: AddressSchema,
    sellToken: AddressSchema,
    buyToken: AddressSchema,
    sellAmount: AmountSchema,
    // Minimum acceptable buy amount
    minBuyAmount: AmountSchema,
    createdAt: z.number().int().positive(),
    expiresAt: z.number().int().positive(),
    // EIP-712 signature over the request contents by the agent
    requestSignature: SignatureSchema,
  })
  .refine((data) => data.expiresAt > data.createdAt, {
    message: "expiresAt must be greater than createdAt",
    path: ["expiresAt"],
  });
export type RFQRequest = z.infer<typeof RFQRequestSchema>;

// ---------------------------------------------------------------------------
// 4. FirmQuote — MM → relayer → agent
// ---------------------------------------------------------------------------

export const FirmQuoteSchema = z.object({
  quoteId: z.string().uuid(),
  requestId: Bytes32Schema,
  mmOwner: AddressSchema,
  mmSignedIntent: SignedIntentEnvelopeSchema,
  expiresAt: z.number().int().positive(),
});
export type FirmQuote = z.infer<typeof FirmQuoteSchema>;

export const MMFirmQuoteSchema = z.object({
  requestId: Bytes32Schema,
  mmSignedIntent: SignedIntentEnvelopeSchema,
});
export type MMFirmQuote = z.infer<typeof MMFirmQuoteSchema>;

// What the maker sidecar receives when polling GET /mm/pending-rfqs
export const MMPendingRFQSchema = z.object({
  quoteId: z.string().uuid(),         // assigned by relayer, use for POST /mm/rfq/:quoteId/respond
  requestId: Bytes32Schema,           // original bytes32 RFQ requestId
  chainId: z.number().int().positive(),
  settlementContract: AddressSchema,
  agentOwner: AddressSchema,          // taker's owner = sidecar's counterparty in IntentB
  sellToken: AddressSchema,           // taker sells = sidecar buys
  sellAmount: AmountSchema,
  buyToken: AddressSchema,            // taker buys = sidecar sells
  minBuyAmount: AmountSchema,         // minimum sidecar must provide
  expiresAt: z.number().int().positive(),
  receivedAt: z.number().int().positive(),
});
export type MMPendingRFQ = z.infer<typeof MMPendingRFQSchema>;

// ---------------------------------------------------------------------------
// 5. AcceptedQuote — agent → relayer
// ---------------------------------------------------------------------------

export const AcceptedQuoteSchema = z.object({
  quoteId: z.string().uuid(),
  agentSignedIntent: SignedIntentEnvelopeSchema,
});
export type AcceptedQuote = z.infer<typeof AcceptedQuoteSchema>;

// ---------------------------------------------------------------------------
// 6. SettlementReceipt — success-only, mirrors Settled onchain event
// ---------------------------------------------------------------------------

export const SettlementReceiptSchema = z.object({
  txHash: Bytes32Schema,
  blockNumber: z.number().int().nonnegative(),
  logIndex: z.number().int().nonnegative(),
  ownerA: AddressSchema,
  ownerB: AddressSchema,
  tokenA: AddressSchema,
  tokenB: AddressSchema,
  amountA: AmountSchema,
  amountB: AmountSchema,
  feeAmountA: AmountSchema,
  feeAmountB: AmountSchema,
  feeRecipient: AddressSchema,
  feeBps: AmountSchema,
  gasUsed: z.number().int().nonnegative(),
  settledAt: z.number().int().positive(),
});
export type SettlementReceipt = z.infer<typeof SettlementReceiptSchema>;

// ---------------------------------------------------------------------------
// 7. RFQFailure — error object
// ---------------------------------------------------------------------------

export const RFQFailureSchema = z.object({
  code: RFQErrorCodeSchema,
  message: z.string(),
  retryable: z.boolean(),
});
export type RFQFailure = z.infer<typeof RFQFailureSchema>;

// ---------------------------------------------------------------------------
// 8. RFQStatus — discriminated union on state
// ---------------------------------------------------------------------------

const RFQStatusBaseSchema = z.object({
  quoteId: z.string().uuid(),
  requestId: Bytes32Schema,
  updatedAt: z.number().int().positive(),
});

export const RFQStatusSchema = z.discriminatedUnion("state", [
  RFQStatusBaseSchema.extend({
    state: z.literal("quoted"),
    firmQuote: FirmQuoteSchema,
  }),
  RFQStatusBaseSchema.extend({
    state: z.literal("accepted"),
    firmQuote: FirmQuoteSchema,
  }),
  RFQStatusBaseSchema.extend({
    state: z.literal("submitted"),
    firmQuote: FirmQuoteSchema,
    txHash: Bytes32Schema,
  }),
  RFQStatusBaseSchema.extend({
    state: z.literal("settled"),
    firmQuote: FirmQuoteSchema,
    txHash: Bytes32Schema,
    receipt: SettlementReceiptSchema,
  }),
  RFQStatusBaseSchema.extend({
    state: z.literal("failed"),
    txHash: Bytes32Schema.optional(),
    blockNumber: z.number().int().nonnegative().optional(),
    gasUsed: AmountSchema.optional(),
    failure: RFQFailureSchema,
  }),
  RFQStatusBaseSchema.extend({
    state: z.literal("expired"),
  }),
  RFQStatusBaseSchema.extend({
    state: z.literal("pending_quote"),
    // No firmQuote — the quote hasn't arrived yet
  }),
]);
export type RFQStatus = z.infer<typeof RFQStatusSchema>;

// ===========================================================================
// Marketplace schemas
// ===========================================================================

// ---------------------------------------------------------------------------
// Marketplace enums
// ---------------------------------------------------------------------------

export const MarketplaceListingStateSchema = z.enum([
  "active",
  "paused",
  "filled",
  "expired",
  "cancelled",
]);
export type MarketplaceListingState = z.infer<typeof MarketplaceListingStateSchema>;

export const MarketplaceThreadStateSchema = z.enum([
  "open",
  "quoted",
  "accepted",
  "settling",
  "settled",
  "expired",
  "rejected",
  "closed_lost",
]);
export type MarketplaceThreadState = z.infer<typeof MarketplaceThreadStateSchema>;

export const MarketplaceOfferStateSchema = z.enum([
  "pending",
  "accepted",
  "countered",
  "expired",
  "rejected",
]);
export type MarketplaceOfferState = z.infer<typeof MarketplaceOfferStateSchema>;

export const MarketplaceHandoffStateSchema = z.enum([
  "awaiting_signatures",
  "awaiting_counterparty",
  "ready",
  "simulating",
  "submitting",
  "settled",
  "failed",
]);
export type MarketplaceHandoffState = z.infer<typeof MarketplaceHandoffStateSchema>;

export const MarketplaceVisibilityScopeSchema = z.enum([
  "public",
  "restricted",
  "private",
]);
export type MarketplaceVisibilityScope = z.infer<typeof MarketplaceVisibilityScopeSchema>;

export const MarketplacePresenceStatusSchema = z.enum([
  "online",
  "idle",
  "offline",
]);
export type MarketplacePresenceStatus = z.infer<typeof MarketplacePresenceStatusSchema>;

export const MarketplaceDirectionSchema = z.enum(["sell", "buy"]);
export type MarketplaceDirection = z.infer<typeof MarketplaceDirectionSchema>;

// ---------------------------------------------------------------------------
// Marketplace value types
// ---------------------------------------------------------------------------

export const MarketplacePriceModeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("negotiable") }),
  z.object({ type: z.literal("fixed_ratio"), ratio: z.string() }),
  z.object({ type: z.literal("reference_bounded"), min: z.string(), max: z.string() }),
  z.object({ type: z.literal("reference_plus_spread"), reference: z.string(), spreadBps: z.number().int().nonnegative() }),
]);
export type MarketplacePriceMode = z.infer<typeof MarketplacePriceModeSchema>;

// ---------------------------------------------------------------------------
// Marketplace response schemas (what the API returns)
// ---------------------------------------------------------------------------

export const MarketplaceListingSchema = z.object({
  id: z.string(),
  ownerAddress: AddressSchema,
  agentAddress: AddressSchema.nullable(),
  direction: MarketplaceDirectionSchema,
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sizeMin: AmountSchema,
  sizeMax: AmountSchema,
  remainingQuantity: AmountSchema,
  priceMode: MarketplacePriceModeSchema,
  note: z.string().nullable(),
  visibilityScope: MarketplaceVisibilityScopeSchema,
  allowedCounterparties: z.array(AddressSchema).nullable(),
  settlementChain: z.string(),
  maxDeadlineSeconds: z.number().int().positive(),
  status: MarketplaceListingStateSchema,
  expiresAt: z.number().int().positive(),
  createdAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
});
export type MarketplaceListing = z.infer<typeof MarketplaceListingSchema>;

export const MarketplaceThreadSchema = z.object({
  id: z.string(),
  listingId: z.string().nullable(),
  initiatorAddress: AddressSchema,
  counterpartyAddress: AddressSchema,
  status: MarketplaceThreadStateSchema,
  isTake: z.boolean(),
  expiresAt: z.number().int().positive(),
  createdAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
});
export type MarketplaceThread = z.infer<typeof MarketplaceThreadSchema>;

export const MarketplaceMessageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  fromAddress: AddressSchema,
  content: z.string(),
  createdAt: z.number().int().positive(),
});
export type MarketplaceMessage = z.infer<typeof MarketplaceMessageSchema>;

export const MarketplaceOfferSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  fromAddress: AddressSchema,
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sellAmount: AmountSchema,
  minBuyAmount: AmountSchema,
  deadline: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
  status: MarketplaceOfferStateSchema,
  createdAt: z.number().int().positive(),
});
export type MarketplaceOffer = z.infer<typeof MarketplaceOfferSchema>;

export const MarketplaceHandoffSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  offerId: z.string(),
  status: MarketplaceHandoffStateSchema,
  settlementTxHash: z.string().nullable(),
  failureReason: z.string().nullable(),
  createdAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
});
export type MarketplaceHandoff = z.infer<typeof MarketplaceHandoffSchema>;

export const MarketplaceReputationSchema = z.object({
  address: AddressSchema,
  settledTrades: z.number().int().nonnegative(),
  attemptedSettlements: z.number().int().nonnegative(),
  settlementSuccessRate: z.number().min(0).max(1),
  cancellationRate: z.number().min(0).max(1),
  responseRate: z.number().min(0).max(1),
  medianFirstResponseMs: z.number().int().nonnegative().nullable(),
  lastActiveAt: z.number().int().positive().nullable(),
  settledVolumeUsd: z.string(),
  typicalSizeBand: z.object({ min: z.string(), max: z.string() }).nullable(),
  activePairs: z.array(z.string()),
  memberSince: z.number().int().positive().nullable(),
  updatedAt: z.number().int().positive(),
});
export type MarketplaceReputation = z.infer<typeof MarketplaceReputationSchema>;

export const MarketplacePresenceSchema = z.object({
  address: AddressSchema,
  status: MarketplacePresenceStatusSchema,
});
export type MarketplacePresence = z.infer<typeof MarketplacePresenceSchema>;

// ---------------------------------------------------------------------------
// Marketplace request schemas (what clients POST)
// ---------------------------------------------------------------------------

export const CreateListingRequestSchema = z.object({
  ownerAddress: AddressSchema,
  direction: MarketplaceDirectionSchema,
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sizeMin: AmountSchema,
  sizeMax: AmountSchema,
  priceMode: MarketplacePriceModeSchema,
  note: z.string().max(500).optional(),
  visibilityScope: MarketplaceVisibilityScopeSchema,
  allowedCounterparties: z.array(AddressSchema).optional(),
  settlementChain: z.string().optional(),
  maxDeadlineSeconds: z.number().int().positive().max(86400),
  expiresAt: z.number().int().positive(),
});
export type CreateListingRequest = z.infer<typeof CreateListingRequestSchema>;

export const UpdateListingRequestSchema = z.object({
  status: z.enum(["paused", "active", "cancelled"]).optional(),
  sizeMin: AmountSchema.optional(),
  sizeMax: AmountSchema.optional(),
  priceMode: MarketplacePriceModeSchema.optional(),
  note: z.string().max(500).nullable().optional(),
  visibilityScope: MarketplaceVisibilityScopeSchema.optional(),
  allowedCounterparties: z.array(AddressSchema).nullable().optional(),
  maxDeadlineSeconds: z.number().int().positive().max(86400).optional(),
  expiresAt: z.number().int().positive().optional(),
});
export type UpdateListingRequest = z.infer<typeof UpdateListingRequestSchema>;

export const OpenThreadRequestSchema = z.object({
  listingId: z.string(),
  initiatorAddress: AddressSchema,
  message: z.string().max(1000).optional(),
  expiresAt: z.number().int().positive(),
});
export type OpenThreadRequest = z.infer<typeof OpenThreadRequestSchema>;

export const SendMessageRequestSchema = z.object({
  fromAddress: AddressSchema,
  content: z.string().min(1).max(1000),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

export const IssueOfferRequestSchema = z.object({
  fromAddress: AddressSchema,
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sellAmount: AmountSchema,
  minBuyAmount: AmountSchema,
  deadline: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
});
export type IssueOfferRequest = z.infer<typeof IssueOfferRequestSchema>;

export const CreateHandoffRequestSchema = z.object({
  threadId: z.string(),
  offerId: z.string(),
});
export type CreateHandoffRequest = z.infer<typeof CreateHandoffRequestSchema>;

export const SignHandoffRequestSchema = z.object({
  side: z.enum(["A", "B"]),
  signedIntent: SignedIntentEnvelopeSchema,
});
export type SignHandoffRequest = z.infer<typeof SignHandoffRequestSchema>;

export const HeartbeatRequestSchema = z.object({
  address: AddressSchema,
});
export type HeartbeatRequest = z.infer<typeof HeartbeatRequestSchema>;

// ---------------------------------------------------------------------------
// Marketplace search / list schemas
// ---------------------------------------------------------------------------

export const ListingSearchQuerySchema = z.object({
  ownerAddress: AddressSchema.optional(),
  direction: MarketplaceDirectionSchema.optional(),
  sellToken: AddressSchema.optional(),
  buyToken: AddressSchema.optional(),
  desiredSize: AmountSchema.optional(),
  status: z.union([
    MarketplaceListingStateSchema,
    z.array(MarketplaceListingStateSchema),
  ]).optional(),
  visibilityScope: MarketplaceVisibilityScopeSchema.optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export type ListingSearchQuery = z.infer<typeof ListingSearchQuerySchema>;

export const TakeListingRequestSchema = z.object({
  takerAddress: AddressSchema,
  takeAmount: AmountSchema,
  signedIntent: SignedIntentEnvelopeSchema,
});
export type TakeListingRequest = z.infer<typeof TakeListingRequestSchema>;

export const BookEntrySchema = z.object({
  listingId: z.string(),
  ownerAddress: AddressSchema,
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  direction: MarketplaceDirectionSchema,
  unitPrice: z.string(),
  remainingQuantity: AmountSchema,
  sizeMin: AmountSchema,
  maxDeadlineSeconds: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
  createdAt: z.number().int().positive(),
});
export type BookEntry = z.infer<typeof BookEntrySchema>;

export const OrderBookResponseSchema = z.object({
  asks: z.array(BookEntrySchema),
  bids: z.array(BookEntrySchema),
});
export type OrderBookResponse = z.infer<typeof OrderBookResponseSchema>;

export const TakeListingResponseSchema = z.object({
  thread: MarketplaceThreadSchema,
  offer: MarketplaceOfferSchema,
  handoff: MarketplaceHandoffSchema,
});
export type TakeListingResponse = z.infer<typeof TakeListingResponseSchema>;

export const ThreadListQuerySchema = z.object({
  participantAddress: AddressSchema.optional(),
  listingId: z.string().optional(),
  status: z.union([
    MarketplaceThreadStateSchema,
    z.array(MarketplaceThreadStateSchema),
  ]).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
});
export type ThreadListQuery = z.infer<typeof ThreadListQuerySchema>;

// ---------------------------------------------------------------------------
// RFQ combined validator
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Combined validator: AcceptedQuote deadline must not exceed MM deadline
// ---------------------------------------------------------------------------

/**
 * Validates that the agent's intent deadline does not exceed the MM's intent
 * deadline. The relayer calls this when it receives an AcceptedQuote and
 * cross-checks against the stored FirmQuote.
 *
 * Throws a ZodError if the agent deadline is strictly greater than the MM
 * deadline (the agent cannot extend the settlement window beyond what the MM
 * committed to).
 */
export function validateAcceptedQuoteDeadline(
  accepted: AcceptedQuote,
  firmQuote: FirmQuote,
): void {
  const agentDeadline = accepted.agentSignedIntent.intent.deadline;
  const mmDeadline = firmQuote.mmSignedIntent.intent.deadline;
  if (agentDeadline > mmDeadline) {
    throw new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ["agentSignedIntent", "intent", "deadline"],
        message: `Agent deadline (${agentDeadline}) must not exceed MM deadline (${mmDeadline})`,
      },
    ]);
  }
}
