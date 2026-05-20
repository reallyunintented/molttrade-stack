import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";
import type { Address } from "viem";

import {
  findMarketplaceHandoffById,
  findMarketplaceListingById,
  findMarketplaceThreadById,
  getLatestTxAttemptByJobId,
  insertMarketplaceHandoff,
  insertMarketplaceListing,
  insertMarketplaceOffer,
  insertMarketplaceThread,
  updateMarketplaceHandoffIntent,
  updateMarketplaceHandoffStatus,
  findSubmissionJobById,
} from "../../src/db/repository.js";
import {
  processMarketplaceSubmissionJob,
  submitMarketplaceHandoff,
} from "../../src/settlement/marketplace-bridge.js";
import { recoverIncompleteFlows } from "../../src/settlement/queue.js";
import {
  createHarness,
  accounts,
  fixtures,
  signIntent,
  makeSettledReceiptLog,
  waitFor,
  type TestHarness,
} from "../helpers.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

describe("marketplace settlement bridge", () => {
  const harnesses: TestHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  async function seedReadyHandoff(harness: TestHarness) {
    const now = harness.context.now();

    // Listing
    insertMarketplaceListing(harness.context.db, {
      id: "listing-1",
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "50",
      sizeMax: "1000",
      remainingQuantity: "500",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      settlementChain: "base",
      maxDeadlineSeconds: 600,
      status: "active",
      expiresAt: now + 86400,
      createdAt: now,
      updatedAt: now,
    });

    // Thread
    insertMarketplaceThread(harness.context.db, {
      id: "thread-1",
      listingId: "listing-1",
      initiatorAddress: fixtures.mmOwner,
      counterpartyAddress: fixtures.agentOwner,
      status: "accepted",
      expiresAt: now + 3600,
      createdAt: now,
    });

    // Offer
    insertMarketplaceOffer(harness.context.db, {
      id: "offer-1",
      threadId: "thread-1",
      fromAddress: fixtures.mmOwner,
      sellToken: fixtures.buyToken,
      buyToken: fixtures.sellToken,
      sellAmount: "200",
      minBuyAmount: "100",
      deadline: now + 300,
      expiresAt: now + 300,
      status: "accepted",
      createdAt: now,
    });

    // Handoff with both signed intents
    const handoff = insertMarketplaceHandoff(harness.context.db, {
      id: "handoff-1",
      threadId: "thread-1",
      offerId: "offer-1",
      status: "awaiting_signatures",
      createdAt: now,
    });

    // Sign intent A (agent side / listing owner)
    const intentA = await signIntent(
      {
        owner: fixtures.agentOwner,
        sellToken: fixtures.sellToken,
        sellAmount: "100",
        buyToken: fixtures.buyToken,
        minBuyAmount: "200",
        counterparty: fixtures.mmOwner,
        nonce: "0",
        deadline: now + 300,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.agentSigner,
    );

    // Sign intent B (mm side / thread initiator)
    const intentB = await signIntent(
      {
        owner: fixtures.mmOwner,
        sellToken: fixtures.buyToken,
        sellAmount: "200",
        buyToken: fixtures.sellToken,
        minBuyAmount: "100",
        counterparty: fixtures.agentOwner,
        nonce: "0",
        deadline: now + 300,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.mmSigner,
    );

    // Submit both intents — handoff transitions to "ready"
    updateMarketplaceHandoffIntent(harness.context.db, handoff.id, "A", JSON.stringify(intentA));
    updateMarketplaceHandoffIntent(harness.context.db, handoff.id, "B", JSON.stringify(intentB));

    const ready = findMarketplaceHandoffById(harness.context.db, handoff.id)!;
    expect(ready.status).toBe("ready");

    return { handoff: ready, intentA, intentB };
  }

  it("settles a marketplace handoff through the full submission pipeline", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;

    const { handoff } = await seedReadyHandoff(harness);

    // Submit through the bridge — this simulates + enqueues
    await submitMarketplaceHandoff(harness.context, handoff.id);

    // Handoff should now be "submitting"
    const submitting = findMarketplaceHandoffById(harness.context.db, handoff.id)!;
    expect(submitting.status).toBe("submitting");

    // Thread should be "settling"
    const settlingThread = findMarketplaceThreadById(harness.context.db, "thread-1")!;
    expect(settlingThread.status).toBe("settling");

    // A submission job should exist with source="marketplace"
    const job = findSubmissionJobById(harness.context.db, handoff.id)!;
    expect(job).toBeDefined();
    expect(job.source).toBe("marketplace");

    // Wait for the queue worker to submit the tx
    await waitFor(() => {
      const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id);
      return attempt?.submittedAt != null;
    });

    const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id)!;
    expect(attempt.jobId).toBe(handoff.id);

    // Set up a successful receipt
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

    // Wait for the watcher to confirm settlement
    await waitFor(() => {
      const h = findMarketplaceHandoffById(harness.context.db, handoff.id);
      return h?.status === "settled";
    }, 5000);

    // Verify terminal state
    const settled = findMarketplaceHandoffById(harness.context.db, handoff.id)!;
    expect(settled.status).toBe("settled");
    expect(settled.settlementTxHash).toBe(attempt.txHash);

    const settledThread = findMarketplaceThreadById(harness.context.db, "thread-1")!;
    expect(settledThread.status).toBe("settled");

    const finalAttempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id)!;
    expect(finalAttempt.outcome).toBe("mined_success");
  });

  it("fails the handoff when simulation detects a policy nonce change", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);

    const { handoff } = await seedReadyHandoff(harness);

    // Change policy nonce on-chain so simulation fails
    harness.chain.policyNonces.set(fixtures.agentOwner.toLowerCase(), 999n);

    await submitMarketplaceHandoff(harness.context, handoff.id);

    const failed = findMarketplaceHandoffById(harness.context.db, handoff.id)!;
    expect(failed.status).toBe("failed");
    expect(failed.failureReason).toContain("Policy nonce changed");

    const closedThread = findMarketplaceThreadById(harness.context.db, "thread-1")!;
    expect(closedThread.status).toBe("closed_lost");
  });

  it("fails the handoff when the on-chain settlement reverts", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;

    const { handoff } = await seedReadyHandoff(harness);

    await submitMarketplaceHandoff(harness.context, handoff.id);

    // Wait for tx submission
    await waitFor(() => {
      const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id);
      return attempt?.submittedAt != null;
    });

    const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id)!;

    // Set up a reverted receipt
    harness.chain.receipts.set(attempt.txHash as `0x${string}`, {
      transactionHash: attempt.txHash as `0x${string}`,
      blockNumber: 101n,
      gasUsed: 88_000n,
      status: "reverted",
      logs: [],
    });
    harness.chain.blockNumber = 103n;

    await waitFor(() => {
      const h = findMarketplaceHandoffById(harness.context.db, handoff.id);
      return h?.status === "failed";
    }, 5000);

    const failed = findMarketplaceHandoffById(harness.context.db, handoff.id)!;
    expect(failed.status).toBe("failed");

    const closedThread = findMarketplaceThreadById(harness.context.db, "thread-1")!;
    expect(closedThread.status).toBe("closed_lost");

    const finalAttempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id)!;
    expect(finalAttempt.outcome).toBe("mined_revert");
  });

  it("recovers an ambiguous marketplace broadcast before starting the watcher", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    harness.chain.sendRawTransactionErrors.push(new Error("rpc timeout"));

    const { handoff } = await seedReadyHandoff(harness);

    await submitMarketplaceHandoff(harness.context, handoff.id);

    await waitFor(() => {
      const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id);
      return attempt?.submittedAt != null;
    }, 5000);

    const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id)!;
    expect(harness.chain.sentRawTransactions).toHaveLength(1);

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

    await waitFor(() => {
      const settled = findMarketplaceHandoffById(harness.context.db, handoff.id);
      return settled?.status === "settled";
    }, 5000);
  });

  it("restarts the marketplace watcher after recovery without resending a submitted tx", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "molttrade-marketplace-"));
    const databaseUrl = join(tempDir, "relayer.sqlite");

    try {
      const firstHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(firstHarness);
      firstHarness.context.config.FINALITY_BLOCKS = 0;
      firstHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
      firstHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;

      const { handoff } = await seedReadyHandoff(firstHarness);
      await submitMarketplaceHandoff(firstHarness.context, handoff.id);
      await processMarketplaceSubmissionJob(firstHarness.context, handoff.id);

      const seededAttempt = getLatestTxAttemptByJobId(firstHarness.context.db, handoff.id)!;
      expect(seededAttempt.submittedAt).toBe(firstHarness.context.now());

      firstHarness.close();
      harnesses.pop();

      const secondHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(secondHarness);
      secondHarness.context.config.FINALITY_BLOCKS = 0;
      secondHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
      secondHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;

      await recoverIncompleteFlows(secondHarness.context);

      await waitFor(() => {
        const receiptSpy = secondHarness.context.publicClient.getTransactionReceipt as any;
        return receiptSpy.mock.calls.length > 0;
      }, 5000);

      secondHarness.chain.receipts.set(seededAttempt.txHash as `0x${string}`, {
        transactionHash: seededAttempt.txHash as `0x${string}`,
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
      secondHarness.chain.blockNumber = 101n;

      await waitFor(() => {
        const settled = findMarketplaceHandoffById(secondHarness.context.db, handoff.id);
        return settled?.status === "settled";
      }, 5000);

      expect(secondHarness.chain.sentRawTransactions).toHaveLength(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // Phase 2: failHandoff quantity restore for take threads
  // -------------------------------------------------------------------------

  async function seedReadyTakeHandoff(harness: TestHarness) {
    const now = harness.context.now();

    insertMarketplaceListing(harness.context.db, {
      id: "listing-take",
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "50",
      sizeMax: "500",
      remainingQuantity: "400", // already reserved 100 for this take
      priceMode: { type: "fixed_ratio", ratio: "2" },
      visibilityScope: "public",
      settlementChain: "base",
      maxDeadlineSeconds: 600,
      status: "active",
      expiresAt: now + 86400,
      createdAt: now,
      updatedAt: now,
    });

    insertMarketplaceThread(harness.context.db, {
      id: "thread-take",
      listingId: "listing-take",
      initiatorAddress: fixtures.mmOwner,
      counterpartyAddress: fixtures.agentOwner,
      status: "accepted",
      isTake: true,
      expiresAt: now + 600,
      createdAt: now,
    });

    insertMarketplaceOffer(harness.context.db, {
      id: "offer-take",
      threadId: "thread-take",
      fromAddress: fixtures.agentOwner,
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sellAmount: "100",
      minBuyAmount: "200",
      deadline: now + 600,
      expiresAt: now + 600,
      status: "accepted",
      createdAt: now,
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
        deadline: now + 600,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      accounts.mmSigner,
    );

    const intentA = await signIntent(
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

    const handoff = insertMarketplaceHandoff(harness.context.db, {
      id: "handoff-take",
      threadId: "thread-take",
      offerId: "offer-take",
      status: "awaiting_signatures",
      createdAt: now,
    });

    updateMarketplaceHandoffIntent(harness.context.db, handoff.id, "A", JSON.stringify(intentA));
    updateMarketplaceHandoffIntent(harness.context.db, handoff.id, "B", JSON.stringify(intentB));

    return { handoff: findMarketplaceHandoffById(harness.context.db, handoff.id)! };
  }

  it("failHandoff (simulation phase) restores listing quantity for take threads", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);

    const { handoff } = await seedReadyTakeHandoff(harness);

    // Verify listing starts with 400 (100 reserved)
    expect(findMarketplaceListingById(harness.context.db, "listing-take")!.remainingQuantity).toBe("400");

    // Trigger simulation failure by manipulating policy nonce
    harness.chain.policyNonces.set(fixtures.agentOwner.toLowerCase(), 999n);
    await submitMarketplaceHandoff(harness.context, handoff.id);

    // Handoff and thread should be failed/closed_lost
    const failed = findMarketplaceHandoffById(harness.context.db, handoff.id)!;
    expect(failed.status).toBe("failed");
    const closedThread = findMarketplaceThreadById(harness.context.db, "thread-take")!;
    expect(closedThread.status).toBe("closed_lost");

    // Listing quantity should be restored to 500 (intentB.minBuyAmount = "100" restored)
    const listing = findMarketplaceListingById(harness.context.db, "listing-take")!;
    expect(listing.remainingQuantity).toBe("500");
    expect(listing.status).toBe("active");
  });

});
