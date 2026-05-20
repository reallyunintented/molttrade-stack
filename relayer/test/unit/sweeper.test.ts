import { afterEach, describe, expect, it } from "vitest";
import type { Address } from "viem";

import {
  findMarketplaceHandoffById,
  findMarketplaceListingById,
  findMarketplaceActiveOfferByThread,
  findMarketplaceThreadById,
  insertMarketplaceHandoff,
  insertMarketplaceListing,
  insertMarketplaceOffer,
  insertMarketplaceThread,
  expireStaleMarketplaceListings,
  expireStaleMarketplaceOffers,
  expireStaleMarketplaceThreads,
} from "../../src/db/repository.js";
import { startMarketplaceSweeper } from "../../src/marketplace/sweeper.js";
import { recoverIncompleteFlows } from "../../src/settlement/queue.js";
import { createHarness, accounts, fixtures, signIntent, type TestHarness } from "../helpers.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

describe("marketplace sweeper", () => {
  const harnesses: TestHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("expires stale listings", () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    insertMarketplaceListing(harness.context.db, {
      id: "expired-listing",
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      status: "active",
      expiresAt: now - 1, // already expired
      createdAt: now - 100,
    });

    const expired = expireStaleMarketplaceListings(harness.context.db, now);
    expect(expired).toHaveLength(1);
    expect(expired[0].id).toBe("expired-listing");

    const listing = findMarketplaceListingById(harness.context.db, "expired-listing")!;
    expect(listing.status).toBe("expired");
  });

  it("expires stale threads", () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    insertMarketplaceThread(harness.context.db, {
      id: "expired-thread",
      initiatorAddress: fixtures.mmOwner,
      counterpartyAddress: fixtures.agentOwner,
      status: "open",
      expiresAt: now - 1,
      createdAt: now - 100,
    });

    const expired = expireStaleMarketplaceThreads(harness.context.db, now);
    expect(expired).toHaveLength(1);

    const thread = findMarketplaceThreadById(harness.context.db, "expired-thread")!;
    expect(thread.status).toBe("expired");
  });

  it("expires stale offers", () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    insertMarketplaceThread(harness.context.db, {
      id: "thread-for-offer",
      initiatorAddress: fixtures.mmOwner,
      counterpartyAddress: fixtures.agentOwner,
      status: "quoted",
      expiresAt: now + 3600,
      createdAt: now - 100,
    });

    insertMarketplaceOffer(harness.context.db, {
      id: "expired-offer",
      threadId: "thread-for-offer",
      fromAddress: fixtures.mmOwner,
      sellToken: fixtures.buyToken,
      buyToken: fixtures.sellToken,
      sellAmount: "200",
      minBuyAmount: "100",
      deadline: now - 1,
      expiresAt: now - 1,
      status: "pending",
      createdAt: now - 100,
    });

    const expired = expireStaleMarketplaceOffers(harness.context.db, now);
    expect(expired).toHaveLength(1);

    const offer = findMarketplaceActiveOfferByThread(harness.context.db, "thread-for-offer");
    expect(offer).toBeNull(); // expired offers are no longer active
  });

  it("does not expire non-stale items", () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    insertMarketplaceListing(harness.context.db, {
      id: "fresh-listing",
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      status: "active",
      expiresAt: now + 86400,
      createdAt: now,
    });

    const expired = expireStaleMarketplaceListings(harness.context.db, now);
    expect(expired).toHaveLength(0);

    const listing = findMarketplaceListingById(harness.context.db, "fresh-listing")!;
    expect(listing.status).toBe("active");
  });

  // -------------------------------------------------------------------------
  // Phase 3: sweeper stale take-handoff pass
  // -------------------------------------------------------------------------

  async function seedStaleTakeHandoff(harness: TestHarness, expiresAt: number) {
    const now = harness.context.now();

    insertMarketplaceListing(harness.context.db, {
      id: "listing-stale",
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "10",
      sizeMax: "500",
      remainingQuantity: "400", // 100 reserved for this take
      priceMode: { type: "fixed_ratio", ratio: "2" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      status: "active",
      expiresAt: now + 86400,
      createdAt: now - 700,
      updatedAt: now - 700,
    });

    insertMarketplaceThread(harness.context.db, {
      id: "thread-stale",
      listingId: "listing-stale",
      initiatorAddress: fixtures.mmOwner,
      counterpartyAddress: fixtures.agentOwner,
      status: "accepted",
      isTake: true,
      expiresAt, // passed in so tests can set past/future
      createdAt: now - 700,
    });

    insertMarketplaceOffer(harness.context.db, {
      id: "offer-stale",
      threadId: "thread-stale",
      fromAddress: fixtures.agentOwner,
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sellAmount: "100",
      minBuyAmount: "200",
      deadline: expiresAt,
      expiresAt,
      status: "accepted",
      createdAt: now - 700,
    });

    const intentB = await signIntent(
      {
        owner: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: expiresAt,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.mmSigner,
    );

    insertMarketplaceHandoff(harness.context.db, {
      id: "handoff-stale",
      threadId: "thread-stale",
      offerId: "offer-stale",
      intentBJson: JSON.stringify(intentB),
      status: "awaiting_counterparty",
      createdAt: now - 700,
    });
  }

  it("sweeper closes stale take-threads with stuck handoffs past deadline and restores quantity", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    await seedStaleTakeHandoff(harness, now - 1); // expiresAt in the past

    // Verify initial state
    expect(findMarketplaceListingById(harness.context.db, "listing-stale")!.remainingQuantity).toBe("400");

    // Run one sweep tick directly
    const timer = startMarketplaceSweeper(harness.context);
    clearInterval(timer);

    // Handoff should be failed, thread closed_lost, quantity restored
    const handoff = findMarketplaceHandoffById(harness.context.db, "handoff-stale")!;
    expect(handoff.status).toBe("failed");
    const thread = findMarketplaceThreadById(harness.context.db, "thread-stale")!;
    expect(thread.status).toBe("closed_lost");
    const listing = findMarketplaceListingById(harness.context.db, "listing-stale")!;
    expect(listing.remainingQuantity).toBe("500");
    expect(listing.status).toBe("active");
  });

  it("sweeper does not close take-threads whose deadline has not yet passed", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    await seedStaleTakeHandoff(harness, now + 300); // expiresAt in the future

    const timer = startMarketplaceSweeper(harness.context);
    clearInterval(timer);

    // Thread should remain open (not swept)
    const thread = findMarketplaceThreadById(harness.context.db, "thread-stale")!;
    expect(thread.status).toBe("accepted");
    const handoff = findMarketplaceHandoffById(harness.context.db, "handoff-stale")!;
    expect(handoff.status).toBe("awaiting_counterparty");
  });

  // -------------------------------------------------------------------------
  // Phase 3: recoverIncompleteFlows restores failed take threads
  // -------------------------------------------------------------------------

  it("recoverIncompleteFlows restores quantity for failed take threads on startup", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    // Seed a take-handoff in failed state with thread still accepted (crash scenario)
    await seedStaleTakeHandoff(harness, now + 600);

    // Manually fail the handoff (simulating crash after handoff failed but before thread→closed_lost)
    const { updateMarketplaceHandoffStatus } = await import("../../src/db/repository.js");
    updateMarketplaceHandoffStatus(harness.context.db, "handoff-stale", "failed");

    // Verify quantity not yet restored
    expect(findMarketplaceListingById(harness.context.db, "listing-stale")!.remainingQuantity).toBe("400");

    await recoverIncompleteFlows(harness.context);

    // Thread should be closed_lost, listing quantity restored to 500
    const thread = findMarketplaceThreadById(harness.context.db, "thread-stale")!;
    expect(thread.status).toBe("closed_lost");
    const listing = findMarketplaceListingById(harness.context.db, "listing-stale")!;
    expect(listing.remainingQuantity).toBe("500");
  });

  it("recoverIncompleteFlows does not double-restore for already closed_lost threads", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    const now = harness.context.now();

    await seedStaleTakeHandoff(harness, now + 600);

    const { updateMarketplaceHandoffStatus, updateMarketplaceThreadStatus } =
      await import("../../src/db/repository.js");

    // Simulate: handoff already failed AND thread already closed_lost (fully processed)
    updateMarketplaceHandoffStatus(harness.context.db, "handoff-stale", "failed");
    updateMarketplaceThreadStatus(harness.context.db, "thread-stale", "closed_lost");

    // Quantity not restored yet — simulating the case where restore happened but we're calling again
    expect(findMarketplaceListingById(harness.context.db, "listing-stale")!.remainingQuantity).toBe("400");

    // recoverIncompleteFlows should skip the already-closed thread
    await recoverIncompleteFlows(harness.context);

    // Quantity should remain 400 — the closed_lost thread is excluded from queryFailedTakeThreads
    const listing = findMarketplaceListingById(harness.context.db, "listing-stale")!;
    expect(listing.remainingQuantity).toBe("400");
  });
});
