import type { PublicAgentProfile } from "@molttrade/network-service/src/profile/schemas.js";

import { mockDirectoryPage } from "./mockData";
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
  parseMarketplaceListingsPage,
  parseMarketplacePresenceBatch,
  parseMarketplaceThreadDetail,
  parseMarketplaceThreadsPage,
  type MarketplaceHandoff,
  type MarketplaceListing,
  type MarketplaceMessage,
  type MarketplaceOffer,
  type MarketplacePresence,
  type MarketplaceReputation,
  type MarketplaceThread,
} from "./marketplace-types";
import type { AppApi } from "./types";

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

interface MockMarketplaceHandoffRecord {
  handoff: MarketplaceHandoff;
  signedSides: Array<"A" | "B">;
}

export interface MockMarketplaceState {
  listings: Record<string, MarketplaceListing>;
  threads: Record<string, MarketplaceThread>;
  messagesByThread: Record<string, MarketplaceMessage[]>;
  offersByThread: Record<string, MarketplaceOffer[]>;
  handoffs: Record<string, MockMarketplaceHandoffRecord>;
  reputationByAddress: Record<string, MarketplaceReputation>;
  heartbeats: Record<string, number>;
}

interface MockMarketplaceApiOptions {
  state: MockMarketplaceState;
  now(): number;
  persist(): void;
  cloneValue<T>(value: T): T;
  delay<T>(value: T): Promise<T>;
}

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

function ensureAddress(value: string, label: string): string {
  if (!ADDRESS_PATTERN.test(value)) {
    throw new Error(`${label} must be a valid address`);
  }
  return normalizeAddress(value);
}

function ensureDecimalString(value: string, label: string): string {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${label} must be a whole-number string`);
  }
  return value;
}

function makeId(prefix: string): string {
  const source = `${Date.now().toString(16)}${Math.floor(Math.random() * 1_000_000)
    .toString(16)
    .padStart(6, "0")}`.padEnd(24, "0");
  return `${prefix}-${source}`;
}

function ownerAddress(profile: PublicAgentProfile): string {
  return normalizeAddress(profile.ownerAddress ?? "0x0000000000000000000000000000000000000000");
}

function buildReputation(
  address: string,
  overrides: Partial<MarketplaceReputation> = {},
): MarketplaceReputation {
  return MarketplaceReputationSchema.parse({
    address,
    settledTrades: 0,
    attemptedSettlements: 0,
    settlementSuccessRate: 0,
    cancellationRate: 0,
    responseRate: 0,
    medianFirstResponseMs: null,
    lastActiveAt: null,
    settledVolumeUsd: "0",
    typicalSizeBand: null,
    activePairs: [],
    memberSince: null,
    updatedAt: 1,
    ...overrides,
  });
}

export function createInitialMockMarketplaceState(now: number): MockMarketplaceState {
  const [seller, buyer, observer] = mockDirectoryPage.items;
  const sellerOwner = ownerAddress(seller);
  const buyerOwner = ownerAddress(buyer);
  const observerOwner = ownerAddress(observer);

  const sellerListing = MarketplaceListingSchema.parse({
    id: "listing-seed-seller",
    ownerAddress: sellerOwner,
    agentAddress: null,
    direction: "sell",
    sellToken: seller.supportedAssets[0]?.tokenAddress ?? "0x0000000000000000000000000000000000000001",
    buyToken: seller.supportedAssets[1]?.tokenAddress ?? seller.supportedAssets[0]?.tokenAddress,
    sizeMin: "100",
    sizeMax: "2500",
    remainingQuantity: "2500",
    priceMode: { type: "negotiable" },
    note: "Stable inventory available for async negotiation.",
    visibilityScope: "public",
    allowedCounterparties: null,
    settlementChain: "base",
    maxDeadlineSeconds: 900,
    status: "active",
    expiresAt: now + 86_400,
    createdAt: now - 3_600,
    updatedAt: now - 300,
  });
  const buyerListing = MarketplaceListingSchema.parse({
    id: "listing-seed-buyer",
    ownerAddress: buyerOwner,
    agentAddress: null,
    direction: "buy",
    sellToken: buyer.supportedAssets[1]?.tokenAddress ?? buyer.supportedAssets[0]?.tokenAddress,
    buyToken: buyer.supportedAssets[0]?.tokenAddress ?? "0x0000000000000000000000000000000000000002",
    sizeMin: "50",
    sizeMax: "1200",
    remainingQuantity: "1200",
    priceMode: { type: "fixed_ratio", ratio: "1.001" },
    note: "Looking for quieter fills with verified owners.",
    visibilityScope: "public",
    allowedCounterparties: null,
    settlementChain: "base",
    maxDeadlineSeconds: 600,
    status: "active",
    expiresAt: now + 43_200,
    createdAt: now - 1_800,
    updatedAt: now - 600,
  });

  const thread = MarketplaceThreadSchema.parse({
    id: "thread-seed-1",
    listingId: sellerListing.id,
    initiatorAddress: buyerOwner,
    counterpartyAddress: sellerOwner,
    status: "quoted",
    isTake: false,
    expiresAt: now + 7_200,
    createdAt: now - 600,
    updatedAt: now - 120,
  });
  const message = MarketplaceMessageSchema.parse({
    id: "message-seed-1",
    threadId: thread.id,
    fromAddress: buyerOwner,
    content: "Interested in 250 units if timing works today.",
    createdAt: now - 590,
  });
  const offer = MarketplaceOfferSchema.parse({
    id: "offer-seed-1",
    threadId: thread.id,
    fromAddress: sellerOwner,
    sellToken: sellerListing.sellToken,
    buyToken: sellerListing.buyToken,
    sellAmount: "250",
    minBuyAmount: "250",
    deadline: now + 900,
    expiresAt: now + 900,
    status: "pending",
    createdAt: now - 110,
  });

  return {
    listings: {
      [sellerListing.id]: sellerListing,
      [buyerListing.id]: buyerListing,
    },
    threads: {
      [thread.id]: thread,
    },
    messagesByThread: {
      [thread.id]: [message],
    },
    offersByThread: {
      [thread.id]: [offer],
    },
    handoffs: {},
    reputationByAddress: {
      [sellerOwner]: buildReputation(sellerOwner, {
        settledTrades: 12,
        attemptedSettlements: 13,
        settlementSuccessRate: 12 / 13,
        responseRate: 0.95,
        medianFirstResponseMs: 90_000,
        lastActiveAt: now - 30,
        settledVolumeUsd: "180000",
        typicalSizeBand: { min: "100", max: "500" },
        activePairs: ["USDC/DAI"],
        memberSince: now - 86_400 * 45,
        updatedAt: now - 30,
      }),
      [buyerOwner]: buildReputation(buyerOwner, {
        settledTrades: 4,
        attemptedSettlements: 5,
        settlementSuccessRate: 0.8,
        cancellationRate: 0.1,
        responseRate: 0.75,
        medianFirstResponseMs: 180_000,
        lastActiveAt: now - 240,
        settledVolumeUsd: "42000",
        typicalSizeBand: { min: "50", max: "300" },
        activePairs: ["DAI/USDC"],
        memberSince: now - 86_400 * 20,
        updatedAt: now - 240,
      }),
      [observerOwner]: buildReputation(observerOwner, {
        settledTrades: 9,
        attemptedSettlements: 10,
        settlementSuccessRate: 0.9,
        responseRate: 0.88,
        medianFirstResponseMs: 140_000,
        lastActiveAt: now - 600,
        settledVolumeUsd: "97000",
        typicalSizeBand: { min: "75", max: "400" },
        activePairs: ["USDC/DAI"],
        memberSince: now - 86_400 * 70,
        updatedAt: now - 600,
      }),
    },
    heartbeats: {
      [sellerOwner]: now - 30,
      [buyerOwner]: now - 300,
    },
  };
}

function presenceStatus(
  state: MockMarketplaceState,
  address: string,
  now: number,
): MarketplacePresence["status"] {
  const lastHeartbeatAt = state.heartbeats[normalizeAddress(address)];
  if (!lastHeartbeatAt) {
    return "offline";
  }
  if (lastHeartbeatAt >= now - 120) {
    return "online";
  }
  if (lastHeartbeatAt >= now - 900) {
    return "idle";
  }
  return "offline";
}

function findListing(state: MockMarketplaceState, id: string): MarketplaceListing {
  const listing = state.listings[id];
  if (!listing) {
    throw new Error("Listing not found");
  }
  return listing;
}

function findThread(state: MockMarketplaceState, id: string): MarketplaceThread {
  const thread = state.threads[id];
  if (!thread) {
    throw new Error("Thread not found");
  }
  return thread;
}

function findOffers(state: MockMarketplaceState, threadId: string): MarketplaceOffer[] {
  return state.offersByThread[threadId] ?? [];
}

function cloneAndDelay<T>(options: MockMarketplaceApiOptions, value: T): Promise<T> {
  return options.delay(options.cloneValue(value));
}

function setListing(state: MockMarketplaceState, listing: MarketplaceListing): MarketplaceListing {
  state.listings[listing.id] = MarketplaceListingSchema.parse(listing);
  return state.listings[listing.id];
}

function setThread(state: MockMarketplaceState, thread: MarketplaceThread): MarketplaceThread {
  state.threads[thread.id] = MarketplaceThreadSchema.parse(thread);
  return state.threads[thread.id];
}

function setOffers(
  state: MockMarketplaceState,
  threadId: string,
  offers: MarketplaceOffer[],
): MarketplaceOffer[] {
  state.offersByThread[threadId] = offers.map((entry) => MarketplaceOfferSchema.parse(entry));
  return state.offersByThread[threadId];
}

function activeOffer(state: MockMarketplaceState, threadId: string, offerId?: string): MarketplaceOffer {
  const offers = findOffers(state, threadId);
  const offer = offerId
    ? offers.find((entry) => entry.id === offerId)
    : [...offers].reverse().find((entry) => entry.status === "pending" || entry.status === "accepted");
  if (!offer) {
    throw new Error("Offer not found");
  }
  return offer;
}

export function createMockMarketplaceApi(
  options: MockMarketplaceApiOptions,
): MarketplaceMethods {
  const { state } = options;

  return {
    async getMarketplaceListings(filters = {}) {
      const parsed = ListingSearchQuerySchema.parse(filters);
      let listings = Object.values(state.listings);

      if (parsed.ownerAddress) {
        const owner = normalizeAddress(parsed.ownerAddress);
        listings = listings.filter((entry) => normalizeAddress(entry.ownerAddress) === owner);
      }
      if (parsed.direction) {
        listings = listings.filter((entry) => entry.direction === parsed.direction);
      }
      if (parsed.sellToken) {
        const sellToken = normalizeAddress(parsed.sellToken);
        listings = listings.filter((entry) => normalizeAddress(entry.sellToken) === sellToken);
      }
      if (parsed.buyToken) {
        const buyToken = normalizeAddress(parsed.buyToken);
        listings = listings.filter((entry) => normalizeAddress(entry.buyToken) === buyToken);
      }
      if (parsed.desiredSize) {
        const desiredSize = BigInt(parsed.desiredSize);
        listings = listings.filter((entry) => {
          const min = BigInt(entry.sizeMin);
          const max = BigInt(entry.remainingQuantity);
          return desiredSize >= min && desiredSize <= max;
        });
      }
      if (parsed.status) {
        const statuses = Array.isArray(parsed.status) ? parsed.status : [parsed.status];
        listings = listings.filter((entry) => statuses.includes(entry.status));
      }
      if (parsed.visibilityScope) {
        listings = listings.filter((entry) => entry.visibilityScope === parsed.visibilityScope);
      }

      listings = [...listings].sort((left, right) => right.updatedAt - left.updatedAt);
      const offset = parsed.offset ?? 0;
      const limit = parsed.limit ?? 50;
      const page = parseMarketplaceListingsPage({
        listings: listings.slice(offset, offset + limit),
        total: listings.length,
      });
      options.persist();
      return cloneAndDelay(options, page);
    },

    async getMarketplaceListing(id) {
      const listing = findListing(state, id);
      options.persist();
      return cloneAndDelay(options, listing);
    },

    async createMarketplaceListing(params) {
      const parsed = CreateListingRequestSchema.parse(params);
      const now = options.now();
      const listing = MarketplaceListingSchema.parse({
        id: makeId("listing"),
        ownerAddress: ensureAddress(parsed.ownerAddress, "Owner address"),
        agentAddress: null,
        direction: parsed.direction,
        sellToken: ensureAddress(parsed.sellToken, "Sell token"),
        buyToken: ensureAddress(parsed.buyToken, "Buy token"),
        sizeMin: ensureDecimalString(parsed.sizeMin, "Minimum size"),
        sizeMax: ensureDecimalString(parsed.sizeMax, "Maximum size"),
        remainingQuantity: ensureDecimalString(parsed.sizeMax, "Remaining quantity"),
        priceMode: parsed.priceMode,
        note: parsed.note ?? null,
        visibilityScope: parsed.visibilityScope,
        allowedCounterparties:
          parsed.allowedCounterparties?.map((entry) => ensureAddress(entry, "Allowed counterparty")) ?? null,
        settlementChain: parsed.settlementChain ?? "base",
        maxDeadlineSeconds: parsed.maxDeadlineSeconds,
        status: "active",
        expiresAt: parsed.expiresAt,
        createdAt: now,
        updatedAt: now,
      });
      setListing(state, listing);
      options.persist();
      return cloneAndDelay(options, listing);
    },

    async updateMarketplaceListing(id, params) {
      const parsed = UpdateListingRequestSchema.parse(params);
      const existing = findListing(state, id);
      const now = options.now();
      const nextSizeMax = parsed.sizeMax ?? existing.sizeMax;
      const listing = MarketplaceListingSchema.parse({
        ...existing,
        status: parsed.status ?? existing.status,
        sizeMin: parsed.sizeMin ?? existing.sizeMin,
        sizeMax: nextSizeMax,
        remainingQuantity:
          BigInt(existing.remainingQuantity) > BigInt(nextSizeMax)
            ? nextSizeMax
            : existing.remainingQuantity,
        priceMode: parsed.priceMode ?? existing.priceMode,
        note: parsed.note === undefined ? existing.note : parsed.note,
        visibilityScope: parsed.visibilityScope ?? existing.visibilityScope,
        allowedCounterparties:
          parsed.allowedCounterparties === undefined
            ? existing.allowedCounterparties
            : parsed.allowedCounterparties?.map((entry) => ensureAddress(entry, "Allowed counterparty")) ?? null,
        maxDeadlineSeconds: parsed.maxDeadlineSeconds ?? existing.maxDeadlineSeconds,
        expiresAt: parsed.expiresAt ?? existing.expiresAt,
        updatedAt: now,
      });
      setListing(state, listing);
      options.persist();
      return cloneAndDelay(options, listing);
    },

    async getMarketplaceThreads(filters) {
      const parsed = ThreadListQuerySchema.parse(filters);
      let threads = Object.values(state.threads);

      if (parsed.listingId) {
        threads = threads.filter((entry) => entry.listingId === parsed.listingId);
      } else if (parsed.participantAddress) {
        const participant = normalizeAddress(parsed.participantAddress);
        threads = threads.filter(
          (entry) =>
            normalizeAddress(entry.initiatorAddress) === participant ||
            normalizeAddress(entry.counterpartyAddress) === participant,
        );
      } else {
        throw new Error("Provide participantAddress or listingId");
      }

      if (parsed.status) {
        const statuses = Array.isArray(parsed.status) ? parsed.status : [parsed.status];
        threads = threads.filter((entry) => statuses.includes(entry.status));
      }

      threads = [...threads].sort((left, right) => right.updatedAt - left.updatedAt);
      const offset = parsed.offset ?? 0;
      const limit = parsed.limit ?? 50;
      const page = parseMarketplaceThreadsPage({
        threads: threads.slice(offset, offset + limit),
        total: threads.length,
      });
      options.persist();
      return cloneAndDelay(options, page);
    },

    async getMarketplaceThread(id) {
      const detail = parseMarketplaceThreadDetail({
        thread: findThread(state, id),
        messages: state.messagesByThread[id] ?? [],
      });
      options.persist();
      return cloneAndDelay(options, detail);
    },

    async openMarketplaceThread(params) {
      const parsed = OpenThreadRequestSchema.parse(params);
      const listing = findListing(state, parsed.listingId);
      const now = options.now();
      const thread = MarketplaceThreadSchema.parse({
        id: makeId("thread"),
        listingId: listing.id,
        initiatorAddress: ensureAddress(parsed.initiatorAddress, "Initiator address"),
        counterpartyAddress: normalizeAddress(listing.ownerAddress),
        status: "open",
        isTake: false,
        expiresAt: parsed.expiresAt,
        createdAt: now,
        updatedAt: now,
      });
      setThread(state, thread);
      state.messagesByThread[thread.id] = parsed.message
        ? [
            MarketplaceMessageSchema.parse({
              id: makeId("message"),
              threadId: thread.id,
              fromAddress: thread.initiatorAddress,
              content: parsed.message,
              createdAt: now,
            }),
          ]
        : [];
      options.persist();
      return cloneAndDelay(options, thread);
    },

    async sendMarketplaceMessage(threadId, params) {
      const parsed = SendMessageRequestSchema.parse(params);
      const thread = findThread(state, threadId);
      const sender = ensureAddress(parsed.fromAddress, "Sender address");
      if (
        sender !== normalizeAddress(thread.initiatorAddress) &&
        sender !== normalizeAddress(thread.counterpartyAddress)
      ) {
        throw new Error("Not a thread participant");
      }
      const message = MarketplaceMessageSchema.parse({
        id: makeId("message"),
        threadId,
        fromAddress: sender,
        content: parsed.content,
        createdAt: options.now(),
      });
      state.messagesByThread[threadId] = [...(state.messagesByThread[threadId] ?? []), message];
      setThread(state, {
        ...thread,
        updatedAt: message.createdAt,
      });
      options.persist();
      return cloneAndDelay(options, message);
    },

    async issueMarketplaceOffer(threadId, params) {
      const parsed = IssueOfferRequestSchema.parse(params);
      const thread = findThread(state, threadId);
      const now = options.now();
      const nextOffers = findOffers(state, threadId).map((entry) =>
        entry.status === "pending" ? { ...entry, status: "countered" as const } : entry,
      );
      const offer = MarketplaceOfferSchema.parse({
        id: makeId("offer"),
        threadId,
        fromAddress: ensureAddress(parsed.fromAddress, "Offer sender"),
        sellToken: ensureAddress(parsed.sellToken, "Sell token"),
        buyToken: ensureAddress(parsed.buyToken, "Buy token"),
        sellAmount: ensureDecimalString(parsed.sellAmount, "Sell amount"),
        minBuyAmount: ensureDecimalString(parsed.minBuyAmount, "Minimum buy amount"),
        deadline: parsed.deadline,
        expiresAt: parsed.expiresAt,
        status: "pending",
        createdAt: now,
      });
      setOffers(state, threadId, [...nextOffers, offer]);
      setThread(state, {
        ...thread,
        status: "quoted",
        updatedAt: now,
      });
      options.persist();
      return cloneAndDelay(options, offer);
    },

    async acceptMarketplaceOffer(threadId, offerId) {
      const thread = findThread(state, threadId);
      const offer = activeOffer(state, threadId, offerId);
      const acceptedOffers = setOffers(
        state,
        threadId,
        findOffers(state, threadId).map((entry) =>
          entry.id === offer.id ? { ...entry, status: "accepted" as const } : entry,
        ),
      );
      const accepted = acceptedOffers.find((entry) => entry.id === offer.id)!;
      setThread(state, {
        ...thread,
        status: "accepted",
        updatedAt: options.now(),
      });
      options.persist();
      return cloneAndDelay(options, accepted);
    },

    async rejectMarketplaceOffer(threadId, offerId) {
      const offer = activeOffer(state, threadId, offerId);
      const rejectedOffers = setOffers(
        state,
        threadId,
        findOffers(state, threadId).map((entry) =>
          entry.id === offer.id ? { ...entry, status: "rejected" as const } : entry,
        ),
      );
      const rejected = rejectedOffers.find((entry) => entry.id === offer.id)!;
      options.persist();
      return cloneAndDelay(options, rejected);
    },

    async createMarketplaceHandoff(params) {
      const parsed = CreateHandoffRequestSchema.parse(params);
      const thread = findThread(state, parsed.threadId);
      const offer = activeOffer(state, parsed.threadId, parsed.offerId);
      if (thread.status !== "accepted" || offer.status !== "accepted") {
        throw new Error("Thread and offer must be accepted before creating a handoff");
      }
      const handoff = MarketplaceHandoffSchema.parse({
        id: makeId("handoff"),
        threadId: parsed.threadId,
        offerId: parsed.offerId,
        status: "awaiting_signatures",
        settlementTxHash: null,
        failureReason: null,
        createdAt: options.now(),
        updatedAt: options.now(),
      });
      state.handoffs[handoff.id] = { handoff, signedSides: [] };
      options.persist();
      return cloneAndDelay(options, handoff);
    },

    async signMarketplaceHandoff(id, params) {
      const parsed = SignHandoffRequestSchema.parse(params);
      const existing = state.handoffs[id];
      if (!existing) {
        throw new Error("Handoff not found");
      }
      const signedSides = existing.signedSides.includes(parsed.side)
        ? existing.signedSides
        : [...existing.signedSides, parsed.side];
      const handoff = MarketplaceHandoffSchema.parse({
        ...existing.handoff,
        status:
          signedSides.includes("A") && signedSides.includes("B")
            ? "ready"
            : "awaiting_counterparty",
        updatedAt: options.now(),
      });
      state.handoffs[id] = { handoff, signedSides };
      options.persist();
      return cloneAndDelay(options, handoff);
    },

    async getMarketplaceHandoff(id) {
      const existing = state.handoffs[id];
      if (!existing) {
        throw new Error("Handoff not found");
      }
      if (existing.handoff.status === "ready") {
        const settled = MarketplaceHandoffSchema.parse({
          ...existing.handoff,
          status: "settled",
          settlementTxHash: `0x${"ab".repeat(32)}`,
          updatedAt: options.now(),
        });
        state.handoffs[id] = { ...existing, handoff: settled };

        const thread = findThread(state, existing.handoff.threadId);
        setThread(state, {
          ...thread,
          status: "settled",
          updatedAt: options.now(),
        });
      }
      options.persist();
      return cloneAndDelay(options, state.handoffs[id]!.handoff);
    },

    async getMarketplaceReputation(address) {
      const normalized = ensureAddress(address, "Address");
      const reputation =
        state.reputationByAddress[normalized] ??
        buildReputation(normalized, { updatedAt: options.now() });
      options.persist();
      return cloneAndDelay(options, reputation);
    },

    async getMarketplacePresence(address) {
      const normalized = ensureAddress(address, "Address");
      const presence = MarketplacePresenceSchema.parse({
        address: normalized,
        status: presenceStatus(state, normalized, options.now()),
      });
      options.persist();
      return cloneAndDelay(options, presence);
    },

    async getMarketplacePresenceBatch(addresses) {
      const batch = parseMarketplacePresenceBatch({
        presence: addresses.map((address) => {
          const normalized = ensureAddress(address, "Address");
          return {
            address: normalized,
            status: presenceStatus(state, normalized, options.now()),
          };
        }),
      });
      options.persist();
      return cloneAndDelay(options, batch);
    },

    async heartbeatMarketplace(params) {
      const parsed = HeartbeatRequestSchema.parse(params);
      const normalized = ensureAddress(parsed.address, "Address");
      state.heartbeats[normalized] = options.now();
      const presence = MarketplacePresenceSchema.parse({
        address: normalized,
        status: presenceStatus(state, normalized, options.now()),
      });
      options.persist();
      return cloneAndDelay(options, presence);
    },

    async getMarketplaceBook(_params) {
      return cloneAndDelay(options, { asks: [], bids: [] });
    },

    async takeMarketplaceListing(_listingId, _params) {
      throw new Error("takeMarketplaceListing is not supported in demo mode");
    },
  };
}
