import type { AppApi } from "./types";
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
  SendMessageRequestSchema,
  SignHandoffRequestSchema,
  ThreadListQuerySchema,
  UpdateListingRequestSchema,
  TakeListingRequestSchema,
  parseMarketplaceListingsPage,
  parseMarketplacePresenceBatch,
  parseMarketplaceThreadDetail,
  parseMarketplaceThreadsPage,
  parseOrderBookResponse,
  parseTakeListingResponse,
  type MarketplaceListingFilters,
  type MarketplaceThreadFilters,
} from "./marketplace-types";

type MarketplaceMethods = Pick<
  AppApi,
  | "getMarketplaceListings"
  | "getMarketplaceListing"
  | "createMarketplaceListing"
  | "updateMarketplaceListing"
  | "getMarketplaceThreads"
  | "getMarketplaceThread"
  | "openMarketplaceThread"
  | "sendMarketplaceMessage"
  | "issueMarketplaceOffer"
  | "acceptMarketplaceOffer"
  | "rejectMarketplaceOffer"
  | "createMarketplaceHandoff"
  | "signMarketplaceHandoff"
  | "getMarketplaceHandoff"
  | "getMarketplaceReputation"
  | "getMarketplacePresence"
  | "getMarketplacePresenceBatch"
  | "heartbeatMarketplace"
  | "getMarketplaceBook"
  | "takeMarketplaceListing"
>;

type FetchJson = <T = unknown>(path: string, init?: RequestInit) => Promise<T>;

interface LiveMarketplaceApiOptions {
  relayerPublicFetchJson: FetchJson;
  relayerWriteFetchJson: FetchJson;
}

function parseAddress(value: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error("Invalid address");
  }
  return value;
}

function parseResourceId(value: string): string {
  if (value.trim().length === 0) {
    throw new Error("Invalid resource id");
  }
  return value;
}

function parseOperation<T>(operation: string, parser: () => T): T {
  try {
    return parser();
  } catch {
    throw new Error(`Invalid ${operation} response`);
  }
}

function encodeQuery(query: Record<string, string | number | boolean | string[] | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        params.append(key, entry);
      }
      continue;
    }
    params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

function serializeListingFilters(filters: MarketplaceListingFilters) {
  const parsed = ListingSearchQuerySchema.parse(filters);
  return {
    ownerAddress: parsed.ownerAddress,
    direction: parsed.direction,
    sellToken: parsed.sellToken,
    buyToken: parsed.buyToken,
    desiredSize: parsed.desiredSize,
    status: parsed.status,
    visibilityScope: parsed.visibilityScope,
    limit: parsed.limit,
    offset: parsed.offset,
  };
}

function serializeThreadFilters(filters: MarketplaceThreadFilters) {
  const parsed = ThreadListQuerySchema.parse(filters);
  return {
    participantAddress: parsed.participantAddress,
    listingId: parsed.listingId,
    status: parsed.status,
    limit: parsed.limit,
    offset: parsed.offset,
  };
}

export function createLiveMarketplaceApi(
  options: LiveMarketplaceApiOptions,
): MarketplaceMethods {
  const read = options.relayerPublicFetchJson;
  const write = options.relayerWriteFetchJson;

  return {
    async getMarketplaceListings(filters = {}) {
      const body = await read(
        `/marketplace/listings${encodeQuery(serializeListingFilters(filters))}`,
      );
      return parseOperation("getMarketplaceListings", () => parseMarketplaceListingsPage(body));
    },

    async getMarketplaceListing(id) {
      const body = await read(`/marketplace/listings/${encodeURIComponent(parseResourceId(id))}`);
      return parseOperation("getMarketplaceListing", () => MarketplaceListingSchema.parse(body));
    },

    async createMarketplaceListing(params) {
      const body = await write("/marketplace/listings", {
        method: "POST",
        body: JSON.stringify(CreateListingRequestSchema.parse(params)),
      });
      return parseOperation("createMarketplaceListing", () => MarketplaceListingSchema.parse(body));
    },

    async updateMarketplaceListing(id, params) {
      const body = await write(`/marketplace/listings/${encodeURIComponent(parseResourceId(id))}`, {
        method: "PATCH",
        body: JSON.stringify(UpdateListingRequestSchema.parse(params)),
      });
      return parseOperation("updateMarketplaceListing", () => MarketplaceListingSchema.parse(body));
    },

    async getMarketplaceThreads(filters) {
      const body = await write(
        `/marketplace/threads${encodeQuery(serializeThreadFilters(filters))}`,
      );
      return parseOperation("getMarketplaceThreads", () => parseMarketplaceThreadsPage(body));
    },

    async getMarketplaceThread(id) {
      const body = await write(`/marketplace/threads/${encodeURIComponent(parseResourceId(id))}`);
      return parseOperation("getMarketplaceThread", () => parseMarketplaceThreadDetail(body));
    },

    async openMarketplaceThread(params) {
      const body = await write("/marketplace/threads", {
        method: "POST",
        body: JSON.stringify(OpenThreadRequestSchema.parse(params)),
      });
      return parseOperation("openMarketplaceThread", () => MarketplaceThreadSchema.parse(body));
    },

    async sendMarketplaceMessage(threadId, params) {
      const body = await write(
        `/marketplace/threads/${encodeURIComponent(parseResourceId(threadId))}/messages`,
        {
          method: "POST",
          body: JSON.stringify(SendMessageRequestSchema.parse(params)),
        },
      );
      return parseOperation("sendMarketplaceMessage", () => MarketplaceMessageSchema.parse(body));
    },

    async issueMarketplaceOffer(threadId, params) {
      const body = await write(
        `/marketplace/threads/${encodeURIComponent(parseResourceId(threadId))}/offers`,
        {
          method: "POST",
          body: JSON.stringify(IssueOfferRequestSchema.parse(params)),
        },
      );
      return parseOperation("issueMarketplaceOffer", () => MarketplaceOfferSchema.parse(body));
    },

    async acceptMarketplaceOffer(threadId, offerId) {
      const body = await write(
        `/marketplace/threads/${encodeURIComponent(parseResourceId(threadId))}/offers/${encodeURIComponent(parseResourceId(offerId))}/accept`,
        { method: "POST" },
      );
      return parseOperation("acceptMarketplaceOffer", () => MarketplaceOfferSchema.parse(body));
    },

    async rejectMarketplaceOffer(threadId, offerId) {
      const body = await write(
        `/marketplace/threads/${encodeURIComponent(parseResourceId(threadId))}/offers/${encodeURIComponent(parseResourceId(offerId))}/reject`,
        { method: "POST" },
      );
      return parseOperation("rejectMarketplaceOffer", () => MarketplaceOfferSchema.parse(body));
    },

    async createMarketplaceHandoff(params) {
      const body = await write("/marketplace/handoffs", {
        method: "POST",
        body: JSON.stringify(CreateHandoffRequestSchema.parse(params)),
      });
      return parseOperation("createMarketplaceHandoff", () => MarketplaceHandoffSchema.parse(body));
    },

    async signMarketplaceHandoff(id, params) {
      const body = await write(`/marketplace/handoffs/${encodeURIComponent(parseResourceId(id))}/sign`, {
        method: "POST",
        body: JSON.stringify(SignHandoffRequestSchema.parse(params)),
      });
      return parseOperation("signMarketplaceHandoff", () => MarketplaceHandoffSchema.parse(body));
    },

    async getMarketplaceHandoff(id) {
      const body = await write(`/marketplace/handoffs/${encodeURIComponent(parseResourceId(id))}`);
      return parseOperation("getMarketplaceHandoff", () => MarketplaceHandoffSchema.parse(body));
    },

    async getMarketplaceReputation(address) {
      const body = await read(`/marketplace/reputation/${encodeURIComponent(parseAddress(address))}`);
      return parseOperation("getMarketplaceReputation", () => MarketplaceReputationSchema.parse(body));
    },

    async getMarketplacePresence(address) {
      const body = await read(`/marketplace/presence/${encodeURIComponent(parseAddress(address))}`);
      return parseOperation("getMarketplacePresence", () => MarketplacePresenceSchema.parse(body));
    },

    async getMarketplacePresenceBatch(addresses) {
      const parsed = addresses.map((address) => parseAddress(address));
      if (parsed.length === 0 || parsed.length > 50) {
        throw new Error("Invalid address batch");
      }
      const body = await read(`/marketplace/presence${encodeQuery({ addresses: parsed.join(",") })}`);
      return parseOperation("getMarketplacePresenceBatch", () => parseMarketplacePresenceBatch(body));
    },

    async heartbeatMarketplace(params) {
      const body = await write("/marketplace/heartbeat", {
        method: "POST",
        body: JSON.stringify(HeartbeatRequestSchema.parse(params)),
      });
      return parseOperation("heartbeatMarketplace", () => MarketplacePresenceSchema.parse(body));
    },

    async getMarketplaceBook(params) {
      const query = encodeQuery({ sellToken: params.sellToken, buyToken: params.buyToken });
      const body = await read(`/marketplace/book${query}`);
      return parseOperation("getMarketplaceBook", () => parseOrderBookResponse(body));
    },

    async takeMarketplaceListing(listingId, params) {
      const body = await write(`/marketplace/listings/${listingId}/take`, {
        method: "POST",
        body: JSON.stringify(TakeListingRequestSchema.parse(params)),
      });
      return parseOperation("takeMarketplaceListing", () => parseTakeListingResponse(body));
    },
  };
}
