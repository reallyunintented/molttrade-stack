import { describe, expect, it } from "vitest";

import type {
  BookEntry,
  CreateListingRequest,
  HeartbeatRequest,
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceMessage,
  MarketplaceOffer,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
  SignedIntentEnvelope,
  TakeListingRequest,
} from "@molttrade/api/src/schemas.js";

import { createAgentSdk } from "../../src/client.js";
import { AgentSdkApiError, AgentSdkValidationError } from "../../src/errors.js";
import { MarketplaceClient } from "../../src/marketplace/client.js";

const BASE_URL = "https://relayer.test";
const AUTH_TOKEN = "a".repeat(64);
const SELL_TOKEN = "0x5000000000000000000000000000000000000005" as const;
const BUY_TOKEN = "0x6000000000000000000000000000000000000006" as const;
const OWNER = "0x3000000000000000000000000000000000000003" as const;
const COUNTERPARTY = "0x4000000000000000000000000000000000000004" as const;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function makeTrackedFetch(responses: Array<Response | Error>) {
  const seen: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];

  const fetchFn: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const bodyText = request.method === "GET" ? null : await request.text();
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    seen.push({
      url: request.url,
      method: request.method,
      headers,
      body: bodyText ? JSON.parse(bodyText) : null,
    });

    const next = responses.shift();
    if (!next) {
      throw new Error("No mocked response available");
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  };

  return { fetchFn, seen };
}

const listing: MarketplaceListing = {
  id: "listing-1",
  ownerAddress: OWNER,
  agentAddress: null,
  direction: "sell",
  sellToken: SELL_TOKEN,
  buyToken: BUY_TOKEN,
  sizeMin: "100",
  sizeMax: "1000",
  remainingQuantity: "1000",
  priceMode: { type: "negotiable" },
  note: null,
  visibilityScope: "public",
  allowedCounterparties: null,
  settlementChain: "base",
  maxDeadlineSeconds: 600,
  status: "active",
  expiresAt: 1_800_000_000,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_000,
};

const thread: MarketplaceThread = {
  id: "thread-1",
  listingId: listing.id,
  initiatorAddress: COUNTERPARTY,
  counterpartyAddress: OWNER,
  status: "open",
  isTake: false,
  expiresAt: 1_800_000_100,
  createdAt: 1_700_000_010,
  updatedAt: 1_700_000_010,
};

const message: MarketplaceMessage = {
  id: "message-1",
  threadId: thread.id,
  fromAddress: OWNER,
  content: "hello",
  createdAt: 1_700_000_020,
};

const offer: MarketplaceOffer = {
  id: "offer-1",
  threadId: thread.id,
  fromAddress: OWNER,
  sellToken: SELL_TOKEN,
  buyToken: BUY_TOKEN,
  sellAmount: "100",
  minBuyAmount: "200",
  deadline: 1_700_000_300,
  expiresAt: 1_700_000_300,
  status: "pending",
  createdAt: 1_700_000_025,
};

const handoff: MarketplaceHandoff = {
  id: "handoff-1",
  threadId: thread.id,
  offerId: offer.id,
  status: "awaiting_signatures",
  settlementTxHash: null,
  failureReason: null,
  createdAt: 1_700_000_030,
  updatedAt: 1_700_000_030,
};

const reputation: MarketplaceReputation = {
  address: OWNER,
  settledTrades: 3,
  attemptedSettlements: 4,
  settlementSuccessRate: 0.75,
  cancellationRate: 0.1,
  responseRate: 0.9,
  medianFirstResponseMs: 1200,
  lastActiveAt: 1_700_000_100,
  settledVolumeUsd: "12345",
  typicalSizeBand: { min: "100", max: "500" },
  activePairs: ["USDC/DAI"],
  memberSince: 1_690_000_000,
  updatedAt: 1_700_000_100,
};

const presence: MarketplacePresence = {
  address: OWNER,
  status: "online",
};

const signedIntent: SignedIntentEnvelope = {
  chainId: 8453,
  settlementContract: "0x1000000000000000000000000000000000000001",
  intent: {
    owner: OWNER,
    sellToken: SELL_TOKEN,
    sellAmount: "100",
    buyToken: BUY_TOKEN,
    minBuyAmount: "200",
    counterparty: COUNTERPARTY,
    nonce: "0",
    deadline: 1_700_000_300,
    policyNonce: "1",
    maxFeeBps: "0",
  },
  signature: `0x${"11".repeat(65)}`,
};

describe("MarketplaceClient", () => {
  it("constructs listing and discovery requests with the expected methods, bodies, query, and headers", async () => {
    const createBody: CreateListingRequest = {
      ownerAddress: OWNER,
      direction: "sell",
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: 1_800_000_000,
    };
    const heartbeatBody: HeartbeatRequest = { address: OWNER };
    const { fetchFn, seen } = makeTrackedFetch([
      jsonResponse(listing, { status: 201 }),
      jsonResponse({ listings: [listing], total: 1 }),
      jsonResponse(listing),
      jsonResponse({ ...listing, status: "paused" }),
      jsonResponse({ ...listing, status: "active" }),
      jsonResponse({ ...listing, status: "cancelled" }),
      jsonResponse(reputation),
      jsonResponse(presence),
      jsonResponse({ presence: [presence] }),
      jsonResponse(presence),
    ]);

    const client = new MarketplaceClient({
      baseUrl: BASE_URL,
      defaultHeaders: { authorization: `Bearer ${AUTH_TOKEN}` },
      fetch: fetchFn,
    });

    await expect(client.createListing(createBody)).resolves.toEqual(listing);
    await expect(
      client.getListings({
        direction: "sell",
        sellToken: SELL_TOKEN,
        buyToken: BUY_TOKEN,
        ownerAddress: OWNER,
        desiredSize: "250",
        status: "active",
        visibilityScope: "public",
        limit: 10,
        offset: 5,
      }),
    ).resolves.toEqual([listing]);
    await expect(client.getListing(listing.id)).resolves.toEqual(listing);
    await expect(client.pauseListing(listing.id)).resolves.toMatchObject({ status: "paused" });
    await expect(client.resumeListing(listing.id)).resolves.toMatchObject({ status: "active" });
    await expect(client.cancelListing(listing.id)).resolves.toMatchObject({ status: "cancelled" });
    await expect(client.getReputation(OWNER)).resolves.toEqual(reputation);
    await expect(client.getPresence(OWNER)).resolves.toEqual(presence);
    await expect(client.getPresenceBatch([OWNER])).resolves.toEqual({ presence: [presence] });
    await expect(client.heartbeat(heartbeatBody)).resolves.toEqual(presence);

    expect(seen.map((entry) => [entry.method, new URL(entry.url).pathname])).toEqual([
      ["POST", "/marketplace/listings"],
      ["GET", "/marketplace/listings"],
      ["GET", `/marketplace/listings/${listing.id}`],
      ["PATCH", `/marketplace/listings/${listing.id}`],
      ["PATCH", `/marketplace/listings/${listing.id}`],
      ["PATCH", `/marketplace/listings/${listing.id}`],
      ["GET", `/marketplace/reputation/${OWNER}`],
      ["GET", `/marketplace/presence/${OWNER}`],
      ["GET", "/marketplace/presence"],
      ["POST", "/marketplace/heartbeat"],
    ]);
    expect(seen[0]?.body).toEqual(createBody);
    expect(new URL(seen[1]!.url).searchParams.toString()).toBe(
      `ownerAddress=${OWNER}&direction=sell&sellToken=${SELL_TOKEN}&buyToken=${BUY_TOKEN}&desiredSize=250&status=active&visibilityScope=public&limit=10&offset=5`,
    );
    expect(new URL(seen[8]!.url).searchParams.get("addresses")).toBe(OWNER);
    expect(seen[3]?.body).toEqual({ status: "paused" });
    expect(seen[4]?.body).toEqual({ status: "active" });
    expect(seen[5]?.body).toEqual({ status: "cancelled" });
    expect(seen[9]?.body).toEqual(heartbeatBody);
    for (const entry of seen) {
      expect(entry.headers.authorization).toBe(`Bearer ${AUTH_TOKEN}`);
    }
  });

  it("constructs thread, offer, and handoff requests against the expected marketplace routes", async () => {
    const { fetchFn, seen } = makeTrackedFetch([
      jsonResponse(thread, { status: 201 }),
      jsonResponse({ threads: [thread], total: 1 }),
      jsonResponse({ thread, messages: [message] }),
      jsonResponse(message, { status: 201 }),
      jsonResponse(offer, { status: 201 }),
      jsonResponse({ ...offer, status: "accepted" }),
      jsonResponse({ ...offer, status: "rejected" }),
      jsonResponse(handoff, { status: 201 }),
      jsonResponse({ ...handoff, status: "awaiting_counterparty" }),
      jsonResponse(handoff),
    ]);

    const client = new MarketplaceClient({
      baseUrl: BASE_URL,
      defaultHeaders: { authorization: `Bearer ${AUTH_TOKEN}` },
      fetch: fetchFn,
    });

    await expect(
      client.openThread({
        listingId: listing.id,
        initiatorAddress: COUNTERPARTY,
        message: "interested",
        expiresAt: 1_800_000_100,
      }),
    ).resolves.toEqual(thread);
    await expect(client.getThreads({ participantAddress: OWNER, status: "open" })).resolves.toEqual([thread]);
    await expect(client.getThread(thread.id)).resolves.toEqual({ thread, messages: [message] });
    await expect(
      client.sendMessage(thread.id, {
        fromAddress: OWNER,
        content: "hello",
      }),
    ).resolves.toEqual(message);
    await expect(
      client.issueOffer(thread.id, {
        fromAddress: OWNER,
        sellToken: SELL_TOKEN,
        buyToken: BUY_TOKEN,
        sellAmount: "100",
        minBuyAmount: "200",
        deadline: 1_700_000_300,
        expiresAt: 1_700_000_300,
      }),
    ).resolves.toEqual(offer);
    await expect(client.acceptOffer(thread.id, offer.id)).resolves.toMatchObject({ status: "accepted" });
    await expect(client.rejectOffer(thread.id, offer.id)).resolves.toMatchObject({ status: "rejected" });
    await expect(
      client.createHandoff({
        threadId: thread.id,
        offerId: offer.id,
      }),
    ).resolves.toEqual(handoff);
    await expect(
      client.signHandoff(handoff.id, {
        side: "A",
        signedIntent,
      }),
    ).resolves.toMatchObject({ status: "awaiting_counterparty" });
    await expect(client.getHandoff(handoff.id)).resolves.toEqual(handoff);

    expect(seen.map((entry) => [entry.method, new URL(entry.url).pathname])).toEqual([
      ["POST", "/marketplace/threads"],
      ["GET", "/marketplace/threads"],
      ["GET", `/marketplace/threads/${thread.id}`],
      ["POST", `/marketplace/threads/${thread.id}/messages`],
      ["POST", `/marketplace/threads/${thread.id}/offers`],
      ["POST", `/marketplace/threads/${thread.id}/offers/${offer.id}/accept`],
      ["POST", `/marketplace/threads/${thread.id}/offers/${offer.id}/reject`],
      ["POST", "/marketplace/handoffs"],
      ["POST", `/marketplace/handoffs/${handoff.id}/sign`],
      ["GET", `/marketplace/handoffs/${handoff.id}`],
    ]);
    expect(new URL(seen[1]!.url).searchParams.toString()).toBe(
      `participantAddress=${OWNER}&status=open`,
    );
    expect(seen[3]?.body).toEqual({ fromAddress: OWNER, content: "hello" });
    expect(seen[7]?.body).toEqual({ threadId: thread.id, offerId: offer.id });
    expect(seen[8]?.body).toEqual({ side: "A", signedIntent });
  });

  it("surfaces API failures as AgentSdkApiError", async () => {
    const { fetchFn } = makeTrackedFetch([
      jsonResponse(
        {
          code: "policy_failed",
          message: "Listing is not active",
          retryable: false,
        },
        { status: 409 },
      ),
    ]);

    const client = new MarketplaceClient({
      baseUrl: BASE_URL,
      fetch: fetchFn,
    });

    await expect(client.getListing("missing")).rejects.toMatchObject({
      name: "AgentSdkApiError",
      status: 409,
      code: "policy_failed",
      retryable: false,
    });
  });

  it("surfaces schema mismatches as AgentSdkValidationError", async () => {
    const { fetchFn } = makeTrackedFetch([
      jsonResponse({
        bad: true,
      }),
    ]);

    const client = new MarketplaceClient({
      baseUrl: BASE_URL,
      fetch: fetchFn,
    });

    await expect(client.getListing("listing-1")).rejects.toBeInstanceOf(AgentSdkValidationError);
  });

  it("rethrows fetch/network failures", async () => {
    const { fetchFn } = makeTrackedFetch([new TypeError("network down")]);
    const client = new MarketplaceClient({
      baseUrl: BASE_URL,
      fetch: fetchFn,
      retryPolicy: { maxAttempts: 1 },
      sleep: async () => {},
    });

    await expect(client.getListing("listing-1")).rejects.toThrow("network down");
  });

  it("createAgentSdk wires marketplace with relayer bearer auth", async () => {
    const { fetchFn, seen } = makeTrackedFetch([jsonResponse(listing)]);
    const sdk = createAgentSdk({
      networkBaseUrl: "https://network.test",
      relayerBaseUrl: BASE_URL,
      relayerAuthToken: AUTH_TOKEN,
      fetch: fetchFn,
    });

    await expect(sdk.marketplace.getListing(listing.id)).resolves.toEqual(listing);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${AUTH_TOKEN}`);
  });

  it("getBook sends correct query and returns sorted book", async () => {
    const bookEntry: BookEntry = {
      listingId: listing.id,
      ownerAddress: OWNER,
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      direction: "sell",
      unitPrice: "1000000000000000000",
      remainingQuantity: "1000",
      sizeMin: "100",
      maxDeadlineSeconds: 600,
      expiresAt: 1_800_000_000,
      createdAt: 1_700_000_000,
    };
    const { fetchFn, seen } = makeTrackedFetch([
      jsonResponse({ asks: [bookEntry], bids: [] }),
    ]);

    const client = new MarketplaceClient({ baseUrl: BASE_URL, fetch: fetchFn });
    const result = await client.getBook({ sellToken: SELL_TOKEN, buyToken: BUY_TOKEN });

    expect(result.asks).toHaveLength(1);
    expect(result.asks[0]?.listingId).toBe(listing.id);
    expect(result.bids).toHaveLength(0);
    expect(seen[0]?.method).toBe("GET");
    expect(new URL(seen[0]!.url).pathname).toBe("/marketplace/book");
    expect(new URL(seen[0]!.url).searchParams.get("sellToken")).toBe(SELL_TOKEN);
    expect(new URL(seen[0]!.url).searchParams.get("buyToken")).toBe(BUY_TOKEN);
  });

  it("takeListing sends signed intent and returns take response", async () => {
    const takeBody: TakeListingRequest = {
      takerAddress: COUNTERPARTY,
      takeAmount: "500",
      signedIntent,
    };
    const takeResponse = { thread, offer, handoff };
    const { fetchFn, seen } = makeTrackedFetch([
      jsonResponse(takeResponse, { status: 201 }),
    ]);

    const client = new MarketplaceClient({ baseUrl: BASE_URL, fetch: fetchFn });
    const result = await client.takeListing(listing.id, takeBody);

    expect(result.thread.id).toBe(thread.id);
    expect(result.offer.id).toBe(offer.id);
    expect(result.handoff.id).toBe(handoff.id);
    expect(seen[0]?.method).toBe("POST");
    expect(new URL(seen[0]!.url).pathname).toBe(`/marketplace/listings/${listing.id}/take`);
    expect(seen[0]?.body).toEqual(takeBody);
  });
});
