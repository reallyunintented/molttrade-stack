import { afterEach, describe, expect, it } from "vitest";

import type {
  MarketplaceListing,
  MarketplacePresence,
  MarketplaceReputation,
} from "../../../api/src/schemas.js";
import {
  insertMarketplaceListing,
  recordMarketplaceSettledTrade,
  upsertMarketplaceHeartbeat,
} from "../../src/db/repository.js";
import {
  createHarness,
  fixtures,
  getJson,
  postJson,
  type TestHarness,
} from "../helpers.js";

describe("marketplace read routes", () => {
  const harnesses: TestHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  function seedListing(
    harness: TestHarness,
    overrides: Partial<Parameters<typeof insertMarketplaceListing>[1]> = {},
  ) {
    const now = harness.context.now();
    return insertMarketplaceListing(harness.context.db, {
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "100",
      sizeMax: "10000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: now + 86400,
      createdAt: now,
      ...overrides,
    });
  }

  // -------------------------------------------------------------------------
  // GET /marketplace/listings
  // -------------------------------------------------------------------------

  describe("GET /marketplace/listings", () => {
    it("returns empty when no listings exist", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(harness, "/marketplace/listings");
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.listings).toEqual([]);
      expect(body.total).toBe(0);
    });

    it("returns active listings with parsed priceMode", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      seedListing(harness, { id: "listing-a" });
      seedListing(harness, {
        id: "listing-b",
        priceMode: { type: "fixed_ratio", ratio: "1.05" },
      });

      const res = await getJson(harness, "/marketplace/listings");
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.listings).toHaveLength(2);
      expect(body.total).toBe(2);

      const listing: MarketplaceListing = body.listings.find(
        (l: MarketplaceListing) => l.id === "listing-b",
      );
      expect(listing.priceMode).toEqual({ type: "fixed_ratio", ratio: "1.05" });
      expect(listing.ownerAddress).toBe(fixtures.agentOwner.toLowerCase());
    });

    it("filters by direction", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      seedListing(harness, { id: "sell-1", direction: "sell" });
      seedListing(harness, { id: "buy-1", direction: "buy" });

      const res = await getJson(harness, "/marketplace/listings?direction=buy");
      const body = await res.json();

      expect(body.listings).toHaveLength(1);
      expect(body.listings[0].id).toBe("buy-1");
    });

    it("paginates with limit and offset", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      for (let i = 0; i < 5; i++) {
        seedListing(harness, { id: `listing-${i}` });
      }

      const res = await getJson(harness, "/marketplace/listings?limit=2&offset=1");
      const body = await res.json();

      expect(body.listings).toHaveLength(2);
      expect(body.total).toBe(5);
    });
  });

  // -------------------------------------------------------------------------
  // GET /marketplace/listings/:id
  // -------------------------------------------------------------------------

  describe("GET /marketplace/listings/:id", () => {
    it("returns a listing by id", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      seedListing(harness, { id: "listing-detail" });

      const res = await getJson(harness, "/marketplace/listings/listing-detail");
      const body: MarketplaceListing = await res.json();

      expect(res.status).toBe(200);
      expect(body.id).toBe("listing-detail");
      expect(body.direction).toBe("sell");
      expect(body.status).toBe("active");
    });

    it("returns 404 for missing listing", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(harness, "/marketplace/listings/nonexistent");
      expect(res.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------
  // GET /marketplace/reputation/:address
  // -------------------------------------------------------------------------

  describe("GET /marketplace/reputation/:address", () => {
    it("returns zero-state reputation for unknown address", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(
        harness,
        `/marketplace/reputation/${fixtures.agentOwner}`,
      );
      const body: MarketplaceReputation = await res.json();

      expect(res.status).toBe(200);
      expect(body.address).toBe(fixtures.agentOwner.toLowerCase());
      expect(body.settledTrades).toBe(0);
      expect(body.settlementSuccessRate).toBe(0);
      expect(body.activePairs).toEqual([]);
    });

    it("returns computed reputation after trades", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const now = harness.context.now();
      recordMarketplaceSettledTrade(harness.context.db, {
        address: fixtures.agentOwner,
        threadId: "thread-1",
        handoffId: "handoff-1",
        pair: "USDC/DAI",
        tradeSize: "1000",
        volumeUsd: "1000",
        createdAt: now,
      });

      const res = await getJson(
        harness,
        `/marketplace/reputation/${fixtures.agentOwner}`,
      );
      const body: MarketplaceReputation = await res.json();

      expect(res.status).toBe(200);
      expect(body.settledTrades).toBe(1);
    });

    it("returns 400 for invalid address", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(harness, "/marketplace/reputation/not-an-address");
      expect(res.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // GET /marketplace/presence/:address
  // -------------------------------------------------------------------------

  describe("GET /marketplace/presence/:address", () => {
    it("returns offline for unknown address", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(
        harness,
        `/marketplace/presence/${fixtures.agentOwner}`,
      );
      const body: MarketplacePresence = await res.json();

      expect(res.status).toBe(200);
      expect(body.status).toBe("offline");
    });

    it("returns online after recent heartbeat", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const now = harness.context.now();
      upsertMarketplaceHeartbeat(harness.context.db, fixtures.agentOwner, now);

      const res = await getJson(
        harness,
        `/marketplace/presence/${fixtures.agentOwner}`,
      );
      const body: MarketplacePresence = await res.json();

      expect(res.status).toBe(200);
      expect(body.status).toBe("online");
    });

    it("returns 400 for invalid address", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await getJson(harness, "/marketplace/presence/bad");
      expect(res.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // GET /marketplace/presence (batch)
  // -------------------------------------------------------------------------

  describe("GET /marketplace/presence (batch)", () => {
    it("returns presence for multiple addresses", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const now = harness.context.now();
      upsertMarketplaceHeartbeat(harness.context.db, fixtures.agentOwner, now);

      const res = await getJson(
        harness,
        `/marketplace/presence?addresses=${fixtures.agentOwner},${fixtures.mmOwner}`,
      );
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.presence).toHaveLength(2);

      const agentPresence = body.presence.find(
        (p: MarketplacePresence) => p.address === fixtures.agentOwner.toLowerCase(),
      );
      const mmPresence = body.presence.find(
        (p: MarketplacePresence) => p.address === fixtures.mmOwner.toLowerCase(),
      );

      expect(agentPresence.status).toBe("online");
      expect(mmPresence.status).toBe("offline");
    });
  });

  // -------------------------------------------------------------------------
  // Public access (no auth header)
  // -------------------------------------------------------------------------

  describe("public read access", () => {
    it("GET /marketplace/listings is accessible without auth", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      // Request without authorization header
      const res = await harness.app.request("/marketplace/listings", {
        method: "GET",
      });
      expect(res.status).toBe(200);
    });

    it("GET /marketplace/reputation/:address is accessible without auth", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await harness.app.request(
        `/marketplace/reputation/${fixtures.agentOwner}`,
        { method: "GET" },
      );
      expect(res.status).toBe(200);
    });

    it("GET /marketplace/presence/:address is accessible without auth", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await harness.app.request(
        `/marketplace/presence/${fixtures.agentOwner}`,
        { method: "GET" },
      );
      expect(res.status).toBe(200);
    });

    it("POST /marketplace/listings requires auth", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await harness.app.request("/marketplace/listings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bad: true }),
      });
      expect(res.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------------
  // POST /marketplace/heartbeat
  // -------------------------------------------------------------------------

  describe("POST /marketplace/heartbeat", () => {
    it("records heartbeat and returns online status", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await postJson(harness, "/marketplace/heartbeat", {
        address: fixtures.agentOwner,
      });
      const body: MarketplacePresence = await res.json();

      expect(res.status).toBe(200);
      expect(body.address).toBe(fixtures.agentOwner.toLowerCase());
      expect(body.status).toBe("online");

      // Verify presence endpoint reflects the heartbeat
      const presenceRes = await getJson(
        harness,
        `/marketplace/presence/${fixtures.agentOwner}`,
      );
      const presence: MarketplacePresence = await presenceRes.json();
      expect(presence.status).toBe("online");
    });

    it("rejects invalid address", async () => {
      const harness = createHarness({ startWorker: false });
      harnesses.push(harness);

      const res = await postJson(harness, "/marketplace/heartbeat", {
        address: "not-an-address",
      });
      expect(res.status).toBe(400);
    });
  });
});
