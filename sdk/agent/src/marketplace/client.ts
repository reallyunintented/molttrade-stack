import { z } from "zod";

import type {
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
} from "@molttrade/api/src/schemas.js";

import { JsonHttpClient, type HttpClientOptions } from "../http.js";
import {
  CreateHandoffRequestSchema,
  CreateListingRequestSchema,
  HeartbeatRequestSchema,
  IssueOfferRequestSchema,
  MarketplaceHandoffSchema,
  MarketplaceListingFiltersSchema,
  MarketplaceListingSchema,
  MarketplaceListingsPageSchema,
  MarketplaceMessageSchema,
  MarketplaceOfferSchema,
  MarketplacePresenceBatchSchema,
  MarketplacePresenceSchema,
  MarketplaceReputationSchema,
  MarketplaceThreadDetailSchema,
  MarketplaceThreadFiltersSchema,
  MarketplaceThreadSchema,
  MarketplaceThreadsPageSchema,
  OpenThreadRequestSchema,
  OrderBookResponseSchema,
  SendMessageRequestSchema,
  SignHandoffRequestSchema,
  TakeListingRequestSchema,
  TakeListingResponseSchema,
  UpdateListingRequestSchema,
} from "./schemas.js";
import type {
  MarketplaceListingFilters,
  MarketplacePresenceBatch,
  MarketplaceThreadDetail,
  MarketplaceThreadFilters,
} from "./types.js";

const AddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const ResourceIdSchema = z.string().min(1);

function joinAddresses(addresses: string[]): string {
  return addresses.join(",");
}

export class MarketplaceClient extends JsonHttpClient {
  constructor(options: HttpClientOptions) {
    super(options);
  }

  createListing(params: CreateListingRequest): Promise<MarketplaceListing> {
    return this.request({
      method: "POST",
      path: "/marketplace/listings",
      body: CreateListingRequestSchema.parse(params),
      schema: MarketplaceListingSchema,
      operation: "createListing",
    });
  }

  async getListings(filters: MarketplaceListingFilters = {}): Promise<MarketplaceListing[]> {
    const page = await this.request({
      method: "GET",
      path: "/marketplace/listings",
      query: MarketplaceListingFiltersSchema.parse(filters),
      schema: MarketplaceListingsPageSchema,
      operation: "getListings",
    });
    return page.listings;
  }

  search(filters: MarketplaceListingFilters = {}): Promise<MarketplaceListing[]> {
    return this.getListings(filters);
  }

  getListing(id: string): Promise<MarketplaceListing> {
    return this.request({
      method: "GET",
      path: `/marketplace/listings/${ResourceIdSchema.parse(id)}`,
      schema: MarketplaceListingSchema,
      operation: "getListing",
    });
  }

  updateListing(id: string, params: UpdateListingRequest): Promise<MarketplaceListing> {
    return this.request({
      method: "PATCH",
      path: `/marketplace/listings/${ResourceIdSchema.parse(id)}`,
      body: UpdateListingRequestSchema.parse(params),
      schema: MarketplaceListingSchema,
      operation: "updateListing",
    });
  }

  pauseListing(id: string): Promise<MarketplaceListing> {
    return this.updateListing(id, { status: "paused" });
  }

  resumeListing(id: string): Promise<MarketplaceListing> {
    return this.updateListing(id, { status: "active" });
  }

  cancelListing(id: string): Promise<MarketplaceListing> {
    return this.updateListing(id, { status: "cancelled" });
  }

  openThread(params: OpenThreadRequest): Promise<MarketplaceThread> {
    return this.request({
      method: "POST",
      path: "/marketplace/threads",
      body: OpenThreadRequestSchema.parse(params),
      schema: MarketplaceThreadSchema,
      operation: "openThread",
    });
  }

  async getThreads(filters: MarketplaceThreadFilters): Promise<MarketplaceThread[]> {
    const page = await this.request({
      method: "GET",
      path: "/marketplace/threads",
      query: MarketplaceThreadFiltersSchema.parse(filters),
      schema: MarketplaceThreadsPageSchema,
      operation: "getThreads",
    });
    return page.threads;
  }

  getThread(id: string): Promise<MarketplaceThreadDetail> {
    return this.request({
      method: "GET",
      path: `/marketplace/threads/${ResourceIdSchema.parse(id)}`,
      schema: MarketplaceThreadDetailSchema,
      operation: "getThread",
    });
  }

  sendMessage(threadId: string, params: SendMessageRequest): Promise<MarketplaceMessage> {
    return this.request({
      method: "POST",
      path: `/marketplace/threads/${ResourceIdSchema.parse(threadId)}/messages`,
      body: SendMessageRequestSchema.parse(params),
      schema: MarketplaceMessageSchema,
      operation: "sendMessage",
    });
  }

  issueOffer(threadId: string, params: IssueOfferRequest): Promise<MarketplaceOffer> {
    return this.request({
      method: "POST",
      path: `/marketplace/threads/${ResourceIdSchema.parse(threadId)}/offers`,
      body: IssueOfferRequestSchema.parse(params),
      schema: MarketplaceOfferSchema,
      operation: "issueOffer",
    });
  }

  acceptOffer(threadId: string, offerId: string): Promise<MarketplaceOffer> {
    return this.request({
      method: "POST",
      path: `/marketplace/threads/${ResourceIdSchema.parse(threadId)}/offers/${ResourceIdSchema.parse(offerId)}/accept`,
      schema: MarketplaceOfferSchema,
      operation: "acceptOffer",
    });
  }

  rejectOffer(threadId: string, offerId: string): Promise<MarketplaceOffer> {
    return this.request({
      method: "POST",
      path: `/marketplace/threads/${ResourceIdSchema.parse(threadId)}/offers/${ResourceIdSchema.parse(offerId)}/reject`,
      schema: MarketplaceOfferSchema,
      operation: "rejectOffer",
    });
  }

  createHandoff(params: CreateHandoffRequest): Promise<MarketplaceHandoff> {
    return this.request({
      method: "POST",
      path: "/marketplace/handoffs",
      body: CreateHandoffRequestSchema.parse(params),
      schema: MarketplaceHandoffSchema,
      operation: "createHandoff",
    });
  }

  getHandoff(id: string): Promise<MarketplaceHandoff> {
    return this.request({
      method: "GET",
      path: `/marketplace/handoffs/${ResourceIdSchema.parse(id)}`,
      schema: MarketplaceHandoffSchema,
      operation: "getHandoff",
    });
  }

  signHandoff(id: string, params: SignHandoffRequest): Promise<MarketplaceHandoff> {
    return this.request({
      method: "POST",
      path: `/marketplace/handoffs/${ResourceIdSchema.parse(id)}/sign`,
      body: SignHandoffRequestSchema.parse(params),
      schema: MarketplaceHandoffSchema,
      operation: "signHandoff",
    });
  }

  getReputation(address: string): Promise<MarketplaceReputation> {
    return this.request({
      method: "GET",
      path: `/marketplace/reputation/${AddressSchema.parse(address)}`,
      schema: MarketplaceReputationSchema,
      operation: "getReputation",
    });
  }

  getPresence(address: string): Promise<MarketplacePresence> {
    return this.request({
      method: "GET",
      path: `/marketplace/presence/${AddressSchema.parse(address)}`,
      schema: MarketplacePresenceSchema,
      operation: "getPresence",
    });
  }

  async getPresenceBatch(addresses: string[]): Promise<MarketplacePresenceBatch> {
    const parsed = z.array(AddressSchema).min(1).max(50).parse(addresses);
    return this.request({
      method: "GET",
      path: "/marketplace/presence",
      query: {
        addresses: joinAddresses(parsed),
      },
      schema: MarketplacePresenceBatchSchema,
      operation: "getPresenceBatch",
    });
  }

  heartbeat(params: HeartbeatRequest): Promise<MarketplacePresence> {
    return this.request({
      method: "POST",
      path: "/marketplace/heartbeat",
      body: HeartbeatRequestSchema.parse(params),
      schema: MarketplacePresenceSchema,
      operation: "heartbeat",
    });
  }

  getBook(params: { sellToken: string; buyToken: string }): Promise<OrderBookResponse> {
    return this.request({
      method: "GET",
      path: "/marketplace/book",
      query: { sellToken: params.sellToken, buyToken: params.buyToken },
      schema: OrderBookResponseSchema,
      operation: "getBook",
    });
  }

  takeListing(listingId: string, params: TakeListingRequest): Promise<TakeListingResponse> {
    return this.request({
      method: "POST",
      path: `/marketplace/listings/${ResourceIdSchema.parse(listingId)}/take`,
      body: TakeListingRequestSchema.parse(params),
      schema: TakeListingResponseSchema,
      operation: "takeListing",
    });
  }
}
