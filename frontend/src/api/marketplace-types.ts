import {
  CreateHandoffRequestSchema,
  CreateListingRequestSchema,
  HeartbeatRequestSchema,
  IssueOfferRequestSchema,
  ListingSearchQuerySchema,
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
  ThreadListQuerySchema,
  UpdateListingRequestSchema,
  type BookEntry,
  type CreateHandoffRequest,
  type CreateListingRequest,
  type HeartbeatRequest,
  type IssueOfferRequest,
  type ListingSearchQuery,
  type MarketplaceHandoff,
  type MarketplaceListing,
  type MarketplaceMessage,
  type MarketplaceOffer,
  type MarketplacePresence,
  type MarketplaceReputation,
  type MarketplaceThread,
  type OpenThreadRequest,
  type OrderBookResponse,
  type SendMessageRequest,
  type SignHandoffRequest,
  type TakeListingRequest,
  type TakeListingResponse,
  type ThreadListQuery,
  type UpdateListingRequest,
} from "@molttrade/api/src/schemas.js";

export {
  CreateHandoffRequestSchema,
  CreateListingRequestSchema,
  HeartbeatRequestSchema,
  IssueOfferRequestSchema,
  ListingSearchQuerySchema,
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
  ThreadListQuerySchema,
  UpdateListingRequestSchema,
};

export type {
  BookEntry,
  CreateHandoffRequest,
  CreateListingRequest,
  HeartbeatRequest,
  IssueOfferRequest,
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceMessage,
  MarketplaceOffer,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
  OpenThreadRequest,
  OrderBookResponse,
  SendMessageRequest,
  SignHandoffRequest,
  TakeListingRequest,
  TakeListingResponse,
  UpdateListingRequest,
};

export type MarketplaceListingFilters = ListingSearchQuery;
export type MarketplaceThreadFilters = ThreadListQuery;

export interface MarketplaceListingsPage {
  listings: MarketplaceListing[];
  total: number;
}

export interface MarketplaceThreadsPage {
  threads: MarketplaceThread[];
  total: number;
}

export interface MarketplaceThreadDetail {
  thread: MarketplaceThread;
  messages: MarketplaceMessage[];
}

export interface MarketplacePresenceBatch {
  presence: MarketplacePresence[];
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function parseMarketplaceListingsPage(value: unknown): MarketplaceListingsPage {
  if (typeof value !== "object" || value === null) {
    throw new Error("Invalid listings page response");
  }
  const candidate = value as Record<string, unknown>;
  if (!isNonNegativeInteger(candidate.total)) {
    throw new Error("Invalid listings page response");
  }
  const parsedListings = MarketplaceListingSchema.array().safeParse(candidate.listings);
  if (!parsedListings.success) {
    throw new Error("Invalid listings page response");
  }
  return {
    listings: parsedListings.data,
    total: candidate.total,
  };
}

export function parseMarketplaceThreadsPage(value: unknown): MarketplaceThreadsPage {
  if (typeof value !== "object" || value === null) {
    throw new Error("Invalid threads page response");
  }
  const candidate = value as Record<string, unknown>;
  if (!isNonNegativeInteger(candidate.total)) {
    throw new Error("Invalid threads page response");
  }
  const parsedThreads = MarketplaceThreadSchema.array().safeParse(candidate.threads);
  if (!parsedThreads.success) {
    throw new Error("Invalid threads page response");
  }
  return {
    threads: parsedThreads.data,
    total: candidate.total,
  };
}

export function parseMarketplaceThreadDetail(value: unknown): MarketplaceThreadDetail {
  if (typeof value !== "object" || value === null) {
    throw new Error("Invalid thread detail response");
  }
  const candidate = value as Record<string, unknown>;
  return {
    thread: MarketplaceThreadSchema.parse(candidate.thread),
    messages: MarketplaceMessageSchema.array().parse(candidate.messages),
  };
}

export function parseOrderBookResponse(value: unknown): OrderBookResponse {
  return OrderBookResponseSchema.parse(value);
}

export function parseTakeListingResponse(value: unknown): TakeListingResponse {
  return TakeListingResponseSchema.parse(value);
}

export function parseMarketplacePresenceBatch(value: unknown): MarketplacePresenceBatch {
  if (typeof value !== "object" || value === null) {
    throw new Error("Invalid presence batch response");
  }
  const candidate = value as Record<string, unknown>;
  return {
    presence: MarketplacePresenceSchema.array().parse(candidate.presence),
  };
}
