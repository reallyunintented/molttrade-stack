import { afterEach, describe, expect, it } from "vitest";

import type {
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceOffer,
  MarketplaceThread,
} from "../../../api/src/schemas.js";
import {
  createHarness,
  fixtures,
  getJson,
  postJson,
  signIntent,
  accounts,
  type TestHarness,
} from "../helpers.js";
import type { Address } from "viem";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;
const NOW = 1700000000;

describe("marketplace handoff routes", () => {
  const harnesses: TestHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  /** Creates listing → thread → offer → accept → return all IDs */
  async function seedAcceptedOffer(harness: TestHarness) {
    // Create listing
    const listingRes = await postJson(harness, "/marketplace/listings", {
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
    });
    const listing: MarketplaceListing = await listingRes.json();

    // Open thread
    const threadRes = await postJson(harness, "/marketplace/threads", {
      listingId: listing.id,
      initiatorAddress: fixtures.mmOwner,
      expiresAt: NOW + 3600,
    });
    const thread: MarketplaceThread = await threadRes.json();

    // Issue offer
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

    // Accept offer
    await postJson(
      harness,
      `/marketplace/threads/${thread.id}/offers/${offer.id}/accept`,
      {},
    );

    return { listing, thread, offer };
  }

  describe("POST /marketplace/handoffs", () => {
    it("creates a handoff from an accepted offer", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread, offer } = await seedAcceptedOffer(harness);

      const res = await postJson(harness, "/marketplace/handoffs", {
        threadId: thread.id,
        offerId: offer.id,
      });
      const handoff: MarketplaceHandoff = await res.json();

      expect(res.status).toBe(201);
      expect(handoff.status).toBe("awaiting_signatures");
      expect(handoff.threadId).toBe(thread.id);
      expect(handoff.offerId).toBe(offer.id);
    });

    it("rejects duplicate handoff for same thread", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread, offer } = await seedAcceptedOffer(harness);

      await postJson(harness, "/marketplace/handoffs", {
        threadId: thread.id,
        offerId: offer.id,
      });

      const res = await postJson(harness, "/marketplace/handoffs", {
        threadId: thread.id,
        offerId: offer.id,
      });
      expect(res.status).toBe(409);
    });

    it("rejects handoff on non-accepted thread", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      // Create listing + thread but don't accept
      const listingRes = await postJson(harness, "/marketplace/listings", {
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
      });
      const listing: MarketplaceListing = await listingRes.json();

      const threadRes = await postJson(harness, "/marketplace/threads", {
        listingId: listing.id,
        initiatorAddress: fixtures.mmOwner,
        expiresAt: NOW + 3600,
      });
      const thread: MarketplaceThread = await threadRes.json();

      const res = await postJson(harness, "/marketplace/handoffs", {
        threadId: thread.id,
        offerId: "fake-offer",
      });
      expect(res.status).toBe(409);
    });
  });

  describe("POST /marketplace/handoffs/:id/sign", () => {
    it("accepts side A signature", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread, offer } = await seedAcceptedOffer(harness);

      const handoffRes = await postJson(harness, "/marketplace/handoffs", {
        threadId: thread.id,
        offerId: offer.id,
      });
      const handoff: MarketplaceHandoff = await handoffRes.json();

      const intentA = await signIntent(
        {
          owner: fixtures.agentOwner,
          sellToken: fixtures.sellToken,
          sellAmount: "100",
          buyToken: fixtures.buyToken,
          minBuyAmount: "200",
          counterparty: fixtures.mmOwner,
          nonce: "0",
          deadline: NOW + 300,
          policyNonce: "1",
          maxFeeBps: "0",
        },
        accounts.agentSigner,
      );

      const res = await postJson(harness, `/marketplace/handoffs/${handoff.id}/sign`, {
        side: "A",
        signedIntent: intentA,
      });
      const updated: MarketplaceHandoff = await res.json();

      expect(res.status).toBe(200);
      expect(updated.status).toBe("awaiting_counterparty");
    });

    it("rejects sign on missing handoff", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await postJson(harness, "/marketplace/handoffs/nonexistent/sign", {
        side: "A",
        signedIntent: {
          chainId: 8453,
          settlementContract: "0x0000000000000000000000000000000000000001",
          intent: {
            owner: fixtures.agentOwner,
            sellToken: fixtures.sellToken,
            sellAmount: "100",
            buyToken: fixtures.buyToken,
            minBuyAmount: "200",
            counterparty: fixtures.mmOwner,
            nonce: "0",
            deadline: NOW + 300,
            policyNonce: "1",
            maxFeeBps: "0",
          },
          signature: "0x" + "aa".repeat(65),
        },
      });
      expect(res.status).toBe(404);
    });
  });

  describe("GET /marketplace/handoffs/:id", () => {
    it("returns handoff status", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const { thread, offer } = await seedAcceptedOffer(harness);

      const handoffRes = await postJson(harness, "/marketplace/handoffs", {
        threadId: thread.id,
        offerId: offer.id,
      });
      const handoff: MarketplaceHandoff = await handoffRes.json();

      const res = await getJson(harness, `/marketplace/handoffs/${handoff.id}`);
      const status: MarketplaceHandoff = await res.json();

      expect(res.status).toBe(200);
      expect(status.id).toBe(handoff.id);
      expect(status.status).toBe("awaiting_signatures");
      expect(status.settlementTxHash).toBeNull();
    });

    it("returns 404 for missing handoff", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(harness, "/marketplace/handoffs/nonexistent");
      expect(res.status).toBe(404);
    });
  });
});
