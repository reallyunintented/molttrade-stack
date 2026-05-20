import { afterEach, describe, expect, it } from "vitest";

import type {
  MarketplaceListing,
  MarketplaceMessage,
  MarketplaceOffer,
  MarketplaceThread,
} from "../../../api/src/schemas.js";
import {
  createHarness,
  fixtures,
  getJson,
  patchJson,
  postJson,
  type TestHarness,
} from "../helpers.js";

describe("marketplace write routes", () => {
  const harnesses: TestHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  const NOW = 1700000000;

  function makeCreateListingBody(overrides: Record<string, unknown> = {}) {
    return {
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "100",
      sizeMax: "10000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: NOW + 86400,
      ...overrides,
    };
  }

  // -----------------------------------------------------------------------
  // Listings
  // -----------------------------------------------------------------------

  describe("POST /marketplace/listings", () => {
    it("creates a listing and returns it", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await postJson(harness, "/marketplace/listings", makeCreateListingBody());
      const body: MarketplaceListing = await res.json();

      expect(res.status).toBe(201);
      expect(body.id).toBeDefined();
      expect(body.status).toBe("active");
      expect(body.direction).toBe("sell");
      expect(body.priceMode).toEqual({ type: "negotiable" });
      expect(body.remainingQuantity).toBe("10000"); // defaults to sizeMax
    });

    it("rejects expired listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await postJson(
        harness,
        "/marketplace/listings",
        makeCreateListingBody({ expiresAt: NOW - 1 }),
      );
      expect(res.status).toBe(400);
    });

    it("rejects invalid body", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await postJson(harness, "/marketplace/listings", { bad: true });
      expect(res.status).toBe(400);
    });
  });

  describe("PATCH /marketplace/listings/:id", () => {
    it("pauses an active listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const createRes = await postJson(harness, "/marketplace/listings", makeCreateListingBody());
      const created: MarketplaceListing = await createRes.json();

      const res = await patchJson(harness, `/marketplace/listings/${created.id}`, {
        status: "paused",
      });
      const body: MarketplaceListing = await res.json();

      expect(res.status).toBe(200);
      expect(body.status).toBe("paused");
    });

    it("cancels a listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const createRes = await postJson(harness, "/marketplace/listings", makeCreateListingBody());
      const created: MarketplaceListing = await createRes.json();

      const res = await patchJson(harness, `/marketplace/listings/${created.id}`, {
        status: "cancelled",
      });
      const body: MarketplaceListing = await res.json();

      expect(res.status).toBe(200);
      expect(body.status).toBe("cancelled");
    });

    it("returns 404 for missing listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await patchJson(harness, "/marketplace/listings/nonexistent", {
        status: "paused",
      });
      expect(res.status).toBe(404);
    });
  });

  // -----------------------------------------------------------------------
  // Threads & Messages
  // -----------------------------------------------------------------------

  async function createListingAndThread(harness: TestHarness) {
    const listingRes = await postJson(harness, "/marketplace/listings", makeCreateListingBody());
    const listing: MarketplaceListing = await listingRes.json();

    const threadRes = await postJson(harness, "/marketplace/threads", {
      listingId: listing.id,
      initiatorAddress: fixtures.mmOwner,
      message: "Interested in 500 USDC",
      expiresAt: NOW + 3600,
    });
    const thread: MarketplaceThread = await threadRes.json();
    return { listing, thread };
  }

  describe("POST /marketplace/threads", () => {
    it("opens a thread on a listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      expect(thread.status).toBe("open");
      expect(thread.initiatorAddress).toBe(fixtures.mmOwner.toLowerCase());
      expect(thread.counterpartyAddress).toBe(fixtures.agentOwner.toLowerCase());
    });

    it("rejects thread on own listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const listingRes = await postJson(harness, "/marketplace/listings", makeCreateListingBody());
      const listing: MarketplaceListing = await listingRes.json();

      const res = await postJson(harness, "/marketplace/threads", {
        listingId: listing.id,
        initiatorAddress: fixtures.agentOwner, // same as listing owner
        expiresAt: NOW + 3600,
      });
      expect(res.status).toBe(400);
    });

    it("rejects thread on missing listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await postJson(harness, "/marketplace/threads", {
        listingId: "nonexistent",
        initiatorAddress: fixtures.mmOwner,
        expiresAt: NOW + 3600,
      });
      expect(res.status).toBe(404);
    });

    it("includes opening message", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      const detailRes = await getJson(harness, `/marketplace/threads/${thread.id}`);
      const detail = await detailRes.json();

      expect(detail.messages).toHaveLength(1);
      expect(detail.messages[0].content).toBe("Interested in 500 USDC");
    });
  });

  describe("GET /marketplace/threads", () => {
    it("lists threads by participant", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      await createListingAndThread(harness);

      const res = await getJson(
        harness,
        `/marketplace/threads?participantAddress=${fixtures.mmOwner}`,
      );
      const body = await res.json();

      expect(body.threads).toHaveLength(1);
    });

    it("requires participantAddress or listingId", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(harness, "/marketplace/threads");
      expect(res.status).toBe(400);
    });
  });

  describe("POST /marketplace/threads/:id/messages", () => {
    it("sends a message in a thread", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      const res = await postJson(harness, `/marketplace/threads/${thread.id}/messages`, {
        fromAddress: fixtures.agentOwner,
        content: "Sure, 500 USDC at market rate",
      });
      const msg: MarketplaceMessage = await res.json();

      expect(res.status).toBe(201);
      expect(msg.content).toBe("Sure, 500 USDC at market rate");
      expect(msg.fromAddress).toBe(fixtures.agentOwner.toLowerCase());
    });

    it("rejects message from non-participant", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      const outsider = "0x1111111111111111111111111111111111111111";
      const res = await postJson(harness, `/marketplace/threads/${thread.id}/messages`, {
        fromAddress: outsider,
        content: "Sneaky message",
      });
      expect(res.status).toBe(403);
    });
  });

  // -----------------------------------------------------------------------
  // Offers
  // -----------------------------------------------------------------------

  describe("POST /marketplace/threads/:id/offers", () => {
    it("issues an offer and transitions thread to quoted", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      const res = await postJson(harness, `/marketplace/threads/${thread.id}/offers`, {
        fromAddress: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        buyToken: fixtures.sellToken,
        sellAmount: "200",
        minBuyAmount: "100",
        deadline: NOW + 300,
        expiresAt: NOW + 300,
      });
      const offer: MarketplaceOffer = await res.json();

      expect(res.status).toBe(201);
      expect(offer.status).toBe("pending");
      expect(offer.sellAmount).toBe("200");

      // Thread should transition to "quoted"
      const threadRes = await getJson(harness, `/marketplace/threads/${thread.id}`);
      const threadDetail = await threadRes.json();
      expect(threadDetail.thread.status).toBe("quoted");
    });

    it("rejects expired offer", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      const res = await postJson(harness, `/marketplace/threads/${thread.id}/offers`, {
        fromAddress: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        buyToken: fixtures.sellToken,
        sellAmount: "200",
        minBuyAmount: "100",
        deadline: NOW - 1,
        expiresAt: NOW - 1,
      });
      expect(res.status).toBe(400);
    });
  });

  describe("POST /marketplace/threads/:id/offers/:offerId/accept", () => {
    it("accepts a pending offer", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      const offerRes = await postJson(harness, `/marketplace/threads/${thread.id}/offers`, {
        fromAddress: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        buyToken: fixtures.sellToken,
        sellAmount: "200",
        minBuyAmount: "100",
        deadline: NOW + 300,
        expiresAt: NOW + 300,
      });
      const offer: MarketplaceOffer = await offerRes.json();

      const res = await postJson(
        harness,
        `/marketplace/threads/${thread.id}/offers/${offer.id}/accept`,
        {},
      );
      const accepted: MarketplaceOffer = await res.json();

      expect(res.status).toBe(200);
      expect(accepted.status).toBe("accepted");

      // Thread should transition to "accepted"
      const threadRes = await getJson(harness, `/marketplace/threads/${thread.id}`);
      const threadDetail = await threadRes.json();
      expect(threadDetail.thread.status).toBe("accepted");
    });
  });

  describe("POST /marketplace/threads/:id/offers/:offerId/reject", () => {
    it("rejects a pending offer", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread } = await createListingAndThread(harness);

      const offerRes = await postJson(harness, `/marketplace/threads/${thread.id}/offers`, {
        fromAddress: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        buyToken: fixtures.sellToken,
        sellAmount: "200",
        minBuyAmount: "100",
        deadline: NOW + 300,
        expiresAt: NOW + 300,
      });
      const offer: MarketplaceOffer = await offerRes.json();

      const res = await postJson(
        harness,
        `/marketplace/threads/${thread.id}/offers/${offer.id}/reject`,
        {},
      );
      const rejected: MarketplaceOffer = await res.json();

      expect(res.status).toBe(200);
      expect(rejected.status).toBe("rejected");

      // Thread stays in "quoted" — can issue new offers
      const threadRes = await getJson(harness, `/marketplace/threads/${thread.id}`);
      const threadDetail = await threadRes.json();
      expect(threadDetail.thread.status).toBe("quoted");
    });
  });
});
