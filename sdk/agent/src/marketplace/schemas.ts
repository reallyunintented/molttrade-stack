import { z } from "zod";

import {
  BookEntrySchema,
  CreateHandoffRequestSchema,
  CreateListingRequestSchema,
  HeartbeatRequestSchema,
  IssueOfferRequestSchema,
  ListingSearchQuerySchema,
  MarketplaceHandoffSchema,
  MarketplaceListingSchema,
  MarketplaceListingStateSchema,
  MarketplaceMessageSchema,
  MarketplaceOfferSchema,
  MarketplacePresenceSchema,
  MarketplaceReputationSchema,
  MarketplaceThreadSchema,
  MarketplaceThreadStateSchema,
  OpenThreadRequestSchema,
  OrderBookResponseSchema,
  SendMessageRequestSchema,
  SignHandoffRequestSchema,
  TakeListingRequestSchema,
  TakeListingResponseSchema,
  ThreadListQuerySchema,
  UpdateListingRequestSchema,
} from "@molttrade/api/src/schemas.js";

export {
  BookEntrySchema,
  CreateHandoffRequestSchema,
  CreateListingRequestSchema,
  HeartbeatRequestSchema,
  IssueOfferRequestSchema,
  MarketplaceHandoffSchema,
  MarketplaceListingSchema,
  MarketplaceMessageSchema,
  MarketplaceOfferSchema,
  MarketplacePresenceSchema,
  MarketplaceReputationSchema,
  MarketplaceThreadSchema,
  OpenThreadRequestSchema,
  OrderBookResponseSchema,
  SendMessageRequestSchema,
  SignHandoffRequestSchema,
  TakeListingRequestSchema,
  TakeListingResponseSchema,
  UpdateListingRequestSchema,
};

export const MarketplaceListingFiltersSchema = ListingSearchQuerySchema.extend({
  status: MarketplaceListingStateSchema.optional(),
});

export const MarketplaceThreadFiltersSchema = ThreadListQuerySchema.extend({
  status: MarketplaceThreadStateSchema.optional(),
});

export const MarketplaceListingsPageSchema = z.object({
  listings: z.array(MarketplaceListingSchema),
  total: z.number().int().nonnegative(),
});

export const MarketplaceThreadsPageSchema = z.object({
  threads: z.array(MarketplaceThreadSchema),
  total: z.number().int().nonnegative(),
});

export const MarketplaceThreadDetailSchema = z.object({
  thread: MarketplaceThreadSchema,
  messages: z.array(MarketplaceMessageSchema),
  offer: MarketplaceOfferSchema.optional(),
});

export const MarketplacePresenceBatchSchema = z.object({
  presence: z.array(MarketplacePresenceSchema),
});
