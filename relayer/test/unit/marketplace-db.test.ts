import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema.js";
import { createDbClient } from "../../src/db/client.js";
import {
  closeIncompatibleMarketplaceThreads,
  expireStaleMarketplaceListings,
  expireStaleMarketplaceOffers,
  expireStaleMarketplaceThreads,
  findMarketplaceActiveOfferByThread,
  findMarketplaceHandoffById,
  findMarketplaceListingById,
  findMarketplaceMessagesByThread,
  findMarketplaceThreadById,
  getMarketplacePresenceBatch,
  getMarketplacePresenceStatus,
  getMarketplaceReputationSnapshot,
  insertMarketplaceHandoff,
  insertMarketplaceListing,
  insertMarketplaceMessage,
  insertMarketplaceOffer,
  insertMarketplaceThread,
  recordMarketplaceSettlementAttempt,
  recordMarketplaceSettledTrade,
  recordMarketplaceThreadCancelled,
  recordMarketplaceThreadParticipation,
  recordMarketplaceThreadReceived,
  recordMarketplaceThreadResponded,
  reduceMarketplaceListingQuantity,
  searchMarketplaceListings,
  supersedeMarketplaceOffer,
  updateMarketplaceHandoffIntent,
  updateMarketplaceHandoffStatus,
  updateMarketplaceListingStatus,
  upsertMarketplaceHeartbeat,
} from "../../src/db/repository.js";
import {
  assertMarketplaceHandoffTransition,
  assertMarketplaceListingTransition,
  assertMarketplaceOfferTransition,
  assertMarketplaceThreadTransition,
} from "../../src/marketplace/transitions.js";

const ADDR_A = "0x" + "1".repeat(40);
const ADDR_B = "0x" + "2".repeat(40);
const ADDR_C = "0x" + "3".repeat(40);
const TOKEN_A = "0x" + "a".repeat(40);
const TOKEN_B = "0x" + "b".repeat(40);

describe("marketplace state transitions", () => {
  it("allows documented transitions and rejects invalid ones", () => {
    expect(() => assertMarketplaceListingTransition("active", "paused")).not.toThrow();
    expect(() => assertMarketplaceListingTransition("filled", "active")).not.toThrow(); // restore path
    expect(() => assertMarketplaceThreadTransition("quoted", "accepted")).not.toThrow();
    expect(() => assertMarketplaceOfferTransition("pending", "countered")).not.toThrow();
    expect(() => assertMarketplaceHandoffTransition("ready", "simulating")).not.toThrow();

    expect(() => assertMarketplaceListingTransition("expired", "active")).toThrow();
    expect(() => assertMarketplaceThreadTransition("settled", "quoted")).toThrow();
    expect(() => assertMarketplaceOfferTransition("accepted", "pending")).toThrow();
    expect(() => assertMarketplaceHandoffTransition("failed", "ready")).toThrow();
  });
});

describe("marketplace repository", () => {
  it("stores and searches listings with visibility filtering", () => {
    const { db } = createDbClient(":memory:");
    const publicListing = insertMarketplaceListing(db, {
      ownerAddress: ADDR_A,
      direction: "sell",
      sellToken: TOKEN_A,
      buyToken: TOKEN_B,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 300,
      expiresAt: 10_000,
      createdAt: 1_000,
    });
    insertMarketplaceListing(db, {
      ownerAddress: ADDR_B,
      direction: "sell",
      sellToken: TOKEN_A,
      buyToken: TOKEN_B,
      sizeMin: "100",
      sizeMax: "500",
      priceMode: { type: "fixed_ratio", ratio: "1.01" },
      visibilityScope: "restricted",
      allowedCounterparties: [ADDR_C],
      maxDeadlineSeconds: 300,
      expiresAt: 10_000,
      createdAt: 1_000,
    });

    expect(searchMarketplaceListings(db)).toHaveLength(1);
    expect(searchMarketplaceListings(db, { requesterAddress: ADDR_C })).toHaveLength(2);
    expect(searchMarketplaceListings(db, { requesterAddress: ADDR_A })).toHaveLength(1);
    expect(searchMarketplaceListings(db, { requesterAddress: ADDR_A, desiredSize: "1200" })).toHaveLength(0);

    const paused = updateMarketplaceListingStatus(db, publicListing.id, "paused", 1_100);
    expect(paused.status).toBe("paused");
    const reactivated = updateMarketplaceListingStatus(db, publicListing.id, "active", 1_200);
    expect(reactivated.status).toBe("active");
  });

  it("reduces listing quantity and closes incompatible threads when exhausted", () => {
    const { db } = createDbClient(":memory:");
    const listing = insertMarketplaceListing(db, {
      ownerAddress: ADDR_A,
      direction: "sell",
      sellToken: TOKEN_A,
      buyToken: TOKEN_B,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 300,
      expiresAt: 10_000,
      createdAt: 1_000,
    });
    const threadOne = insertMarketplaceThread(db, {
      listingId: listing.id,
      initiatorAddress: ADDR_B,
      counterpartyAddress: ADDR_A,
      status: "settled",
      expiresAt: 10_000,
      createdAt: 1_100,
    });
    const threadTwo = insertMarketplaceThread(db, {
      listingId: listing.id,
      initiatorAddress: ADDR_C,
      counterpartyAddress: ADDR_A,
      status: "quoted",
      expiresAt: 10_000,
      createdAt: 1_101,
    });

    const secondOffer = insertMarketplaceOffer(db, {
      threadId: threadTwo.id,
      fromAddress: ADDR_C,
      sellToken: TOKEN_B,
      buyToken: TOKEN_A,
      sellAmount: "400",
      minBuyAmount: "400",
      deadline: 2_000,
      expiresAt: 2_000,
      createdAt: 1_111,
    });

    const reduced = reduceMarketplaceListingQuantity(db, listing.id, "700", 1_200);
    expect(reduced.remainingQuantity).toBe("300");
    const closed = closeIncompatibleMarketplaceThreads(db, listing.id, 1_201);
    expect(closed).toHaveLength(1);
    expect(closed[0]?.id).toBe(threadTwo.id);
    expect(findMarketplaceThreadById(db, threadTwo.id)?.status).toBe("closed_lost");
    expect(findMarketplaceActiveOfferByThread(db, threadTwo.id)).toBeNull();
    expect(
      db
        .select()
        .from(schema.marketplaceOffers)
        .where(eq(schema.marketplaceOffers.id, secondOffer.id))
        .get()?.status,
    ).toBe("expired");
  });

  it("supersedes offers and keeps the latest offer active", () => {
    const { db } = createDbClient(":memory:");
    const thread = insertMarketplaceThread(db, {
      initiatorAddress: ADDR_B,
      counterpartyAddress: ADDR_A,
      expiresAt: 5_000,
      createdAt: 1_000,
    });

    const first = supersedeMarketplaceOffer(db, thread.id, {
      fromAddress: ADDR_B,
      sellToken: TOKEN_B,
      buyToken: TOKEN_A,
      sellAmount: "100",
      minBuyAmount: "100",
      deadline: 2_000,
      expiresAt: 2_000,
      createdAt: 1_100,
    });
    const second = supersedeMarketplaceOffer(db, thread.id, {
      fromAddress: ADDR_A,
      sellToken: TOKEN_A,
      buyToken: TOKEN_B,
      sellAmount: "90",
      minBuyAmount: "90",
      deadline: 2_100,
      expiresAt: 2_100,
      createdAt: 1_200,
    });

    expect(findMarketplaceActiveOfferByThread(db, thread.id)?.id).toBe(second.id);
    expect(
      db
        .select()
        .from(schema.marketplaceOffers)
        .where(eq(schema.marketplaceOffers.id, first.id))
        .get()?.status,
    ).toBe("countered");
    expect(findMarketplaceThreadById(db, thread.id)?.status).toBe("quoted");
  });

  it("expires stale listings, threads, and offers", () => {
    const { db } = createDbClient(":memory:");
    const listing = insertMarketplaceListing(db, {
      ownerAddress: ADDR_A,
      direction: "sell",
      sellToken: TOKEN_A,
      buyToken: TOKEN_B,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 300,
      expiresAt: 100,
      createdAt: 1,
    });
    const thread = insertMarketplaceThread(db, {
      listingId: listing.id,
      initiatorAddress: ADDR_B,
      counterpartyAddress: ADDR_A,
      status: "quoted",
      expiresAt: 100,
      createdAt: 1,
    });
    insertMarketplaceOffer(db, {
      threadId: thread.id,
      fromAddress: ADDR_B,
      sellToken: TOKEN_B,
      buyToken: TOKEN_A,
      sellAmount: "100",
      minBuyAmount: "100",
      deadline: 100,
      expiresAt: 100,
      createdAt: 1,
    });

    expect(expireStaleMarketplaceListings(db, 101)).toHaveLength(1);
    expect(expireStaleMarketplaceThreads(db, 101)).toHaveLength(1);
    expect(expireStaleMarketplaceOffers(db, 101)).toHaveLength(0);
    expect(findMarketplaceListingById(db, listing.id)?.status).toBe("expired");
    expect(findMarketplaceThreadById(db, thread.id)?.status).toBe("expired");
  });

  it("tracks handoff signature progression, presence, and reputation snapshots", () => {
    const { db } = createDbClient(":memory:");
    const listing = insertMarketplaceListing(db, {
      ownerAddress: ADDR_A,
      direction: "sell",
      sellToken: TOKEN_A,
      buyToken: TOKEN_B,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 300,
      expiresAt: 10_000,
      createdAt: 1_000,
    });
    const thread = insertMarketplaceThread(db, {
      listingId: listing.id,
      initiatorAddress: ADDR_B,
      counterpartyAddress: ADDR_A,
      status: "accepted",
      expiresAt: 10_000,
      createdAt: 1_100,
    });
    const offer = insertMarketplaceOffer(db, {
      threadId: thread.id,
      fromAddress: ADDR_B,
      sellToken: TOKEN_B,
      buyToken: TOKEN_A,
      sellAmount: "250",
      minBuyAmount: "250",
      deadline: 2_000,
      expiresAt: 2_000,
      status: "accepted",
      createdAt: 1_110,
    });
    const handoff = insertMarketplaceHandoff(db, {
      threadId: thread.id,
      offerId: offer.id,
      createdAt: 1_120,
    });

    expect(updateMarketplaceHandoffIntent(db, handoff.id, "A", "{\"ok\":true}", 1_121).status).toBe(
      "awaiting_counterparty",
    );
    expect(updateMarketplaceHandoffIntent(db, handoff.id, "B", "{\"ok\":true}", 1_122).status).toBe(
      "ready",
    );
    expect(updateMarketplaceHandoffStatus(db, handoff.id, "simulating", undefined, undefined, 1_123).status).toBe(
      "simulating",
    );
    expect(
      updateMarketplaceHandoffStatus(db, handoff.id, "submitting", "0xabc", undefined, 1_124).settlementTxHash,
    ).toBe("0xabc");
    expect(updateMarketplaceHandoffStatus(db, handoff.id, "settled", "0xabc", undefined, 1_125).status).toBe(
      "settled",
    );
    expect(findMarketplaceHandoffById(db, handoff.id)?.status).toBe("settled");

    upsertMarketplaceHeartbeat(db, ADDR_A, 2_000);
    expect(getMarketplacePresenceStatus(db, ADDR_A, 2_030)).toBe("online");
    expect(getMarketplacePresenceStatus(db, ADDR_A, 2_500)).toBe("idle");
    expect(getMarketplacePresenceStatus(db, ADDR_A, 3_000)).toBe("offline");
    expect(getMarketplacePresenceBatch(db, [ADDR_A, ADDR_B], 2_030).get(ADDR_A.toLowerCase())).toBe("online");

    recordMarketplaceThreadParticipation(db, ADDR_A, thread.id, 1_100);
    recordMarketplaceThreadReceived(db, ADDR_A, thread.id, 1_100);
    recordMarketplaceThreadResponded(db, ADDR_A, thread.id, 250, 1_350);
    recordMarketplaceThreadCancelled(db, ADDR_A, thread.id, 1_360);
    recordMarketplaceSettlementAttempt(db, ADDR_A, thread.id, handoff.id, 1_400);
    recordMarketplaceSettledTrade(db, {
      address: ADDR_A,
      threadId: thread.id,
      handoffId: handoff.id,
      pair: `${TOKEN_A.toLowerCase()}/${TOKEN_B.toLowerCase()}`,
      tradeSize: "250",
      volumeUsd: "250000000",
      createdAt: 1_500,
    });

    const snapshot = getMarketplaceReputationSnapshot(db, ADDR_A);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.settledTrades).toBe(1);
    expect(snapshot?.attemptedSettlements).toBe(1);
    expect(snapshot?.settlementSuccessRate).toBe(1);
    expect(snapshot?.cancellationRate).toBe(1);
    expect(snapshot?.responseRate).toBe(1);
    expect(snapshot?.medianFirstResponseMs).toBe(250);
    expect(snapshot?.settledVolumeUsd).toBe("250000000");
    expect(snapshot?.typicalSizeBand).toEqual({ min: "250", max: "250" });
    expect(snapshot?.activePairs).toContain(`${TOKEN_A.toLowerCase()}/${TOKEN_B.toLowerCase()}`);
    expect(snapshot?.memberSince).toBe(1_000);
    expect(snapshot?.lastActiveAt).toBe(2_000);
  });

  it("stores thread messages in chronological order", () => {
    const { db } = createDbClient(":memory:");
    const thread = insertMarketplaceThread(db, {
      initiatorAddress: ADDR_B,
      counterpartyAddress: ADDR_A,
      expiresAt: 5_000,
      createdAt: 1_000,
    });

    insertMarketplaceMessage(db, {
      threadId: thread.id,
      fromAddress: ADDR_B,
      content: "first",
      createdAt: 1_100,
    });
    insertMarketplaceMessage(db, {
      threadId: thread.id,
      fromAddress: ADDR_A,
      content: "second",
      createdAt: 1_200,
    });

    expect(findMarketplaceMessagesByThread(db, thread.id).map((row) => row.content)).toEqual([
      "first",
      "second",
    ]);
  });
});
