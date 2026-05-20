/**
 * Phase A: Passive order book — take and book endpoint tests.
 *
 * POST /marketplace/listings/:id/take — atomic fast-take
 * GET /marketplace/book — sorted fixed-ratio order book view
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Address } from "viem";

import type {
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceOffer,
  MarketplaceThread,
} from "../../../api/src/schemas.js";
import { findMarketplaceHandoffById, findMarketplaceListingById } from "../../src/db/repository.js";
import {
  accounts,
  createHarness,
  fixtures,
  postJson,
  signIntent,
  type TestHarness,
} from "../helpers.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;
const RATIO = "2"; // 1 sellToken = 2 buyToken

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function createFixedRatioListing(
  harness: TestHarness,
  overrides: Record<string, unknown> = {},
): Promise<MarketplaceListing> {
  const now = harness.context.now();
  const res = await postJson(harness, "/marketplace/listings", {
    ownerAddress: fixtures.agentOwner,
    direction: "sell",
    sellToken: fixtures.sellToken,
    buyToken: fixtures.buyToken,
    sizeMin: "10",
    sizeMax: "1000",
    priceMode: { type: "fixed_ratio", ratio: RATIO },
    visibilityScope: "public",
    maxDeadlineSeconds: 600,
    expiresAt: now + 86400,
    ...overrides,
  });
  expect(res.status).toBe(201);
  return res.json();
}

async function makeTakerIntent(
  harness: TestHarness,
  takeAmount: string,
  options: { counterparty?: Address; nonce?: string } = {},
) {
  const now = harness.context.now();
  const takerPayAmount = (BigInt(takeAmount) * BigInt(RATIO)).toString();
  return signIntent(
    {
      owner: fixtures.mmOwner,
      sellToken: fixtures.buyToken,
      sellAmount: takerPayAmount,
      buyToken: fixtures.sellToken,
      minBuyAmount: takeAmount,
      counterparty: options.counterparty ?? fixtures.agentOwner,
      nonce: options.nonce ?? "0",
      deadline: now + 600,
      policyNonce: "1",
      maxFeeBps: "0",
    },
    accounts.mmSigner,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("marketplace phase A: take and book", () => {
  const harnesses: TestHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  // -------------------------------------------------------------------------
  // Book endpoint
  // -------------------------------------------------------------------------

  it("GET /marketplace/book returns empty book when no listings", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const res = await harness.app.request(
      `/marketplace/book?sellToken=${fixtures.sellToken}&buyToken=${fixtures.buyToken}`,
      { method: "GET" },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.asks).toEqual([]);
    expect(body.bids).toEqual([]);
  });

  it("GET /marketplace/book returns fixed_ratio listings sorted by price", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const now = harness.context.now();

    for (const ratio of ["3", "1", "2"]) {
      await postJson(harness, "/marketplace/listings", {
        ownerAddress: fixtures.agentOwner,
        direction: "sell",
        sellToken: fixtures.sellToken,
        buyToken: fixtures.buyToken,
        sizeMin: "10",
        sizeMax: "500",
        priceMode: { type: "fixed_ratio", ratio },
        visibilityScope: "public",
        maxDeadlineSeconds: 600,
        expiresAt: now + 86400,
      });
    }

    const res = await harness.app.request(
      `/marketplace/book?sellToken=${fixtures.sellToken}&buyToken=${fixtures.buyToken}`,
      { method: "GET" },
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    // Asks are sell-direction listings: sorted ascending (cheapest first for taker)
    expect(body.asks).toHaveLength(3);
    expect(body.asks[0].unitPrice).toBe("1");
    expect(body.asks[1].unitPrice).toBe("2");
    expect(body.asks[2].unitPrice).toBe("3");

    // No bids for this direction
    expect(body.bids).toEqual([]);
  });

  it("GET /marketplace/book excludes negotiable listings", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const now = harness.context.now();

    await postJson(harness, "/marketplace/listings", {
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "10",
      sizeMax: "500",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: now + 86400,
    });
    await postJson(harness, "/marketplace/listings", {
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "10",
      sizeMax: "500",
      priceMode: { type: "fixed_ratio", ratio: "2" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: now + 86400,
    });

    const res = await harness.app.request(
      `/marketplace/book?sellToken=${fixtures.sellToken}&buyToken=${fixtures.buyToken}`,
      { method: "GET" },
    );
    const body = await res.json();
    expect(body.asks).toHaveLength(1);
    expect(body.asks[0].unitPrice).toBe("2");
  });

  it("GET /marketplace/book requires sellToken and buyToken", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const res = await harness.app.request("/marketplace/book", { method: "GET" });
    expect(res.status).toBe(400);
  });

  // -------------------------------------------------------------------------
  // Take endpoint — happy paths
  // -------------------------------------------------------------------------

  it("take returns thread, offer, handoff with correct state", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness);
    const takerIntent = await makeTakerIntent(harness, "100");

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    expect(res.status).toBe(201);
    const body: { thread: MarketplaceThread; offer: MarketplaceOffer; handoff: MarketplaceHandoff } =
      await res.json();

    // Thread: taker is initiator, listing owner is counterparty
    expect(body.thread.status).toBe("accepted");
    expect((body.thread as any).isTake).toBe(true);
    expect(body.thread.listingId).toBe(listing.id);
    expect(body.thread.initiatorAddress.toLowerCase()).toBe(fixtures.mmOwner.toLowerCase());
    expect(body.thread.counterpartyAddress.toLowerCase()).toBe(fixtures.agentOwner.toLowerCase());

    // Offer: from listing owner's perspective — sells sellToken, buys buyToken
    expect(body.offer.status).toBe("accepted");
    expect(body.offer.sellToken.toLowerCase()).toBe(fixtures.sellToken.toLowerCase());
    expect(body.offer.sellAmount).toBe("100");
    expect(body.offer.buyToken.toLowerCase()).toBe(fixtures.buyToken.toLowerCase());
    expect(body.offer.minBuyAmount).toBe("200"); // 100 * ratio(2)

    // Handoff: taker's intent stored as side B, awaiting owner's side A
    expect(body.handoff.status).toBe("awaiting_counterparty");
    expect(body.handoff.threadId).toBe(body.thread.id);
    expect(body.handoff.offerId).toBe(body.offer.id);
  });

  it("take stores taker intent as intentB in handoff", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness);
    const takerIntent = await makeTakerIntent(harness, "100");

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    const { handoff } = await res.json();

    const row = findMarketplaceHandoffById(harness.context.db, handoff.id)!;
    expect(row.intentBJson).toBeTruthy();
    expect(row.intentAJson).toBeNull();
    const stored = JSON.parse(row.intentBJson!);
    expect(stored.intent.owner.toLowerCase()).toBe(fixtures.mmOwner.toLowerCase());
    expect(stored.intent.sellAmount).toBe("200"); // takerPayAmount
    expect(stored.intent.minBuyAmount).toBe("100"); // takeAmount
  });

  it("take reduces listing remainingQuantity", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness); // sizeMax = "1000"
    const takerIntent = await makeTakerIntent(harness, "300");

    await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "300",
      signedIntent: takerIntent,
    });

    const updated = findMarketplaceListingById(harness.context.db, listing.id)!;
    expect(updated.remainingQuantity).toBe("700");
    expect(updated.status).toBe("active");
  });

  it("take that exhausts listing sets status to filled", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness, { sizeMax: "100", sizeMin: "10" });
    const takerIntent = await makeTakerIntent(harness, "100");

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    expect(res.status).toBe(201);

    const updated = findMarketplaceListingById(harness.context.db, listing.id)!;
    expect(updated.remainingQuantity).toBe("0");
    expect(updated.status).toBe("filled");
  });

  it("listing owner signing side A after take transitions handoff to ready", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    const now = harness.context.now();

    const listing = await createFixedRatioListing(harness);
    const takerIntent = await makeTakerIntent(harness, "100");

    const takeRes = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    const { handoff: pendingHandoff } = await takeRes.json();
    expect(pendingHandoff.status).toBe("awaiting_counterparty");

    const ownerIntent = await signIntent(
      {
        owner: fixtures.agentOwner,
        sellToken: fixtures.sellToken,
        sellAmount: "100",
        buyToken: fixtures.buyToken,
        minBuyAmount: "200",
        counterparty: fixtures.mmOwner,
        nonce: "0",
        deadline: now + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.agentSigner,
    );

    const signRes = await postJson(harness, `/marketplace/handoffs/${pendingHandoff.id}/sign`, {
      side: "A",
      signedIntent: ownerIntent,
    });
    expect(signRes.status).toBe(200);
    const signedHandoff: MarketplaceHandoff = await signRes.json();
    // Both intents present → transitions to ready, then bridge may move to simulating
    expect(["ready", "simulating", "submitting"]).toContain(signedHandoff.status);
  });

  // -------------------------------------------------------------------------
  // Take endpoint — settlement bridge skip double-reduction
  // -------------------------------------------------------------------------

  it("settlement does not double-reduce quantity for take threads", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    const now = harness.context.now();

    const listing = await createFixedRatioListing(harness, { sizeMax: "200", sizeMin: "10" });
    const takerIntent = await makeTakerIntent(harness, "100");

    const takeRes = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    const { handoff: pendingHandoff } = await takeRes.json();

    // Verify quantity already reduced to 100 after take
    const afterTake = findMarketplaceListingById(harness.context.db, listing.id)!;
    expect(afterTake.remainingQuantity).toBe("100");

    const ownerIntent = await signIntent(
      {
        owner: fixtures.agentOwner,
        sellToken: fixtures.sellToken,
        sellAmount: "100",
        buyToken: fixtures.buyToken,
        minBuyAmount: "200",
        counterparty: fixtures.mmOwner,
        nonce: "0",
        deadline: now + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.agentSigner,
    );

    await postJson(harness, `/marketplace/handoffs/${pendingHandoff.id}/sign`, {
      side: "A",
      signedIntent: ownerIntent,
    });

    // Wait for handoff to reach submitting (settlement bridge ran)
    const { getLatestTxAttemptByJobId } = await import("../../src/db/repository.js");
    const { waitFor } = await import("../helpers.js");
    await waitFor(() => {
      const attempt = getLatestTxAttemptByJobId(harness.context.db, pendingHandoff.id);
      return attempt?.submittedAt != null;
    }, 5000);

    // Simulate on-chain settlement
    const attempt = getLatestTxAttemptByJobId(harness.context.db, pendingHandoff.id)!;
    const { makeSettledReceiptLog } = await import("../helpers.js");
    harness.chain.receipts.set(attempt.txHash as `0x${string}`, {
      transactionHash: attempt.txHash as `0x${string}`,
      blockNumber: 101n,
      gasUsed: 88_000n,
      status: "success",
      logs: [
        makeSettledReceiptLog({
          ownerA: fixtures.agentOwner,
          ownerB: fixtures.mmOwner,
          tokenA: fixtures.sellToken,
          tokenB: fixtures.buyToken,
          amountA: 100n,
          amountB: 200n,
        }),
      ],
    });
    harness.chain.blockNumber = 101n;

    const { findMarketplaceHandoffById: getHandoff } = await import("../../src/db/repository.js");
    await waitFor(() => getHandoff(harness.context.db, pendingHandoff.id)?.status === "settled", 5000);

    // Listing quantity should still be 100, NOT further reduced to 0
    const afterSettlement = findMarketplaceListingById(harness.context.db, listing.id)!;
    expect(afterSettlement.remainingQuantity).toBe("100");
  });

  // -------------------------------------------------------------------------
  // Take endpoint — signedIntent term validation
  // -------------------------------------------------------------------------

  it("rejects take when signedIntent sellToken does not match listing buyToken", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness);

    const wrongIntent = await signIntent(
      {
        owner: fixtures.mmOwner,
        sellToken: fixtures.sellToken, // wrong: should be buyToken
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: harness.context.now() + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.mmSigner,
    );
    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: wrongIntent,
    });
    expect(res.status).toBe(422);
  });

  it("rejects take when signedIntent sellAmount does not match ratio × takeAmount", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness);

    const wrongIntent = await signIntent(
      {
        owner: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        sellAmount: "100", // wrong: should be 200 (100 * ratio 2)
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: harness.context.now() + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.mmSigner,
    );
    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: wrongIntent,
    });
    expect(res.status).toBe(422);
  });

  it("rejects take when signedIntent deadline exceeds listing maxDeadlineSeconds", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness); // maxDeadlineSeconds: 600

    const tooLongDeadline = await signIntent(
      {
        owner: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: harness.context.now() + 9999, // exceeds 600 + 5s tolerance
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.mmSigner,
    );
    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: tooLongDeadline,
    });
    expect(res.status).toBe(400);
  });

  // -------------------------------------------------------------------------
  // Take endpoint — envelope and identity validation (Stage A)
  // -------------------------------------------------------------------------

  it("rejects take when signedIntent chainId does not match relayer chain", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness);

    // Manually construct envelope with wrong chainId (can't use signIntent helper as it uses fixtures.chainId)
    const baseIntent = await makeTakerIntent(harness, "100");
    const wrongChainIntent = { ...baseIntent, chainId: 99999 };

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: wrongChainIntent,
    });
    expect(res.status).toBe(400);
  });

  it("rejects take when signedIntent settlementContract does not match relayer", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness);

    const baseIntent = await makeTakerIntent(harness, "100");
    const wrongContractIntent = {
      ...baseIntent,
      settlementContract: "0x9999999999999999999999999999999999999999",
    };

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: wrongContractIntent,
    });
    expect(res.status).toBe(400);
  });

  it("rejects take when intent.owner does not match takerAddress", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness);

    // Intent owner is agentOwner but takerAddress is mmOwner
    const mismatchedIntent = await signIntent(
      {
        owner: fixtures.agentOwner, // wrong owner
        sellToken: fixtures.buyToken,
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: harness.context.now() + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.agentSigner,
    );
    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: mismatchedIntent,
    });
    expect(res.status).toBe(400);
  });

  it("rejects take when intent.counterparty is not zero address or listing owner", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness);

    const wrongCounterpartyIntent = await signIntent(
      {
        owner: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.mmOwner, // wrong: should be agentOwner or zero
        nonce: "0",
        deadline: harness.context.now() + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.mmSigner,
    );
    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: wrongCounterpartyIntent,
    });
    expect(res.status).toBe(400);
  });

  it("rejects take when signature is signed by wrong key (not taker's active agent)", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const listing = await createFixedRatioListing(harness);

    // Sign with agentSigner instead of mmSigner — recovered address won't match active agent for mmOwner
    const wrongSignerIntent = await signIntent(
      {
        owner: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: harness.context.now() + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.agentSigner, // wrong signer
    );
    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: wrongSignerIntent,
    });
    expect(res.status).toBe(400);
  });

  // -------------------------------------------------------------------------
  // Take endpoint — fill audit
  // -------------------------------------------------------------------------

  it("take writes a fill audit record to marketplace_fills", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const { queryMarketplaceFills } = await import("../../src/db/repository.js");
    const listing = await createFixedRatioListing(harness);
    const takerIntent = await makeTakerIntent(harness, "100");

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    expect(res.status).toBe(201);
    const { thread } = await res.json();

    const fills = queryMarketplaceFills(harness.context.db, listing.id);
    expect(fills).toHaveLength(1);
    expect(fills[0]?.threadId).toBe(thread.id);
    expect(fills[0]?.takeAmount).toBe("100");
    expect(fills[0]?.unitPrice).toBe(RATIO);
    expect(fills[0]?.takerAddress.toLowerCase()).toBe(fixtures.mmOwner.toLowerCase());
  });

  // -------------------------------------------------------------------------
  // Take endpoint — quantity restore on failed settlement
  // -------------------------------------------------------------------------

  it("restores listing quantity when take handoff settlement fails", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    const now = harness.context.now();

    const listing = await createFixedRatioListing(harness, { sizeMax: "500", sizeMin: "10" });
    const takerIntent = await makeTakerIntent(harness, "100");

    const takeRes = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    const { handoff: pendingHandoff } = await takeRes.json();

    // Quantity reserved: 400 remaining
    expect(findMarketplaceListingById(harness.context.db, listing.id)!.remainingQuantity).toBe("400");

    const ownerIntent = await signIntent(
      {
        owner: fixtures.agentOwner,
        sellToken: fixtures.sellToken,
        sellAmount: "100",
        buyToken: fixtures.buyToken,
        minBuyAmount: "200",
        counterparty: fixtures.mmOwner,
        nonce: "0",
        deadline: now + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.agentSigner,
    );
    await postJson(harness, `/marketplace/handoffs/${pendingHandoff.id}/sign`, {
      side: "A",
      signedIntent: ownerIntent,
    });

    // Wait for submission
    const { getLatestTxAttemptByJobId } = await import("../../src/db/repository.js");
    const { waitFor } = await import("../helpers.js");
    await waitFor(() => {
      const attempt = getLatestTxAttemptByJobId(harness.context.db, pendingHandoff.id);
      return attempt?.submittedAt != null;
    }, 5000);

    // Simulate a reverted transaction
    const attempt = getLatestTxAttemptByJobId(harness.context.db, pendingHandoff.id)!;
    harness.chain.receipts.set(attempt.txHash as `0x${string}`, {
      transactionHash: attempt.txHash as `0x${string}`,
      blockNumber: 101n,
      gasUsed: 88_000n,
      status: "reverted",
      logs: [],
    });
    harness.chain.blockNumber = 103n;

    const { findMarketplaceHandoffById: getHandoff } = await import("../../src/db/repository.js");
    await waitFor(() => getHandoff(harness.context.db, pendingHandoff.id)?.status === "failed", 5000);

    // Quantity should be restored to 500 after failure
    const afterFailure = findMarketplaceListingById(harness.context.db, listing.id)!;
    expect(afterFailure.remainingQuantity).toBe("500");
  });

  // -------------------------------------------------------------------------
  // Take endpoint — validation
  // -------------------------------------------------------------------------

  it("cannot take own listing", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness);
    const selfTakeIntent = await signIntent(
      {
        owner: fixtures.agentOwner,
        sellToken: fixtures.buyToken,
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: harness.context.now() + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.agentSigner,
    );

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.agentOwner,
      takeAmount: "100",
      signedIntent: selfTakeIntent,
    });
    expect(res.status).toBe(409);
  });

  it("cannot take a negotiable listing", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const now = harness.context.now();

    const negRes = await postJson(harness, "/marketplace/listings", {
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "10",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: now + 86400,
    });
    const negotiable: MarketplaceListing = await negRes.json();

    const takerIntent = await makeTakerIntent(harness, "100");
    const res = await postJson(harness, `/marketplace/listings/${negotiable.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    expect(res.status).toBe(409);
  });

  it("takeAmount below sizeMin returns 400", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness, { sizeMin: "50" });
    const takerIntent = await makeTakerIntent(harness, "10");

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "10",
      signedIntent: takerIntent,
    });
    expect(res.status).toBe(400);
  });

  it("takeAmount above remainingQuantity returns 409", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness, { sizeMax: "100" });
    const takerIntent = await makeTakerIntent(harness, "200");

    const res = await postJson(harness, `/marketplace/listings/${listing.id}/take`, {
      takerAddress: fixtures.mmOwner,
      takeAmount: "200",
      signedIntent: takerIntent,
    });
    expect(res.status).toBe(409);
  });

  it("take on non-existent listing returns 404", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const takerIntent = await makeTakerIntent(harness, "100");
    const res = await postJson(harness, "/marketplace/listings/no-such-id/take", {
      takerAddress: fixtures.mmOwner,
      takeAmount: "100",
      signedIntent: takerIntent,
    });
    expect(res.status).toBe(404);
  });

  it("concurrent takes where total exceeds quantity: one succeeds, one gets 409", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const listing = await createFixedRatioListing(harness, { sizeMax: "100", sizeMin: "10" });

    const intent1 = await makeTakerIntent(harness, "80", { nonce: "0" });
    const intent2 = await makeTakerIntent(harness, "80", { nonce: "1" });

    const [res1, res2] = await Promise.all([
      postJson(harness, `/marketplace/listings/${listing.id}/take`, {
        takerAddress: fixtures.mmOwner,
        takeAmount: "80",
        signedIntent: intent1,
      }),
      postJson(harness, `/marketplace/listings/${listing.id}/take`, {
        takerAddress: fixtures.mmOwner,
        takeAmount: "80",
        signedIntent: intent2,
      }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Listing quantity should be exactly 20 (100 - 80), not 0
    const updated = findMarketplaceListingById(harness.context.db, listing.id)!;
    expect(updated.remainingQuantity).toBe("20");
  });
});
