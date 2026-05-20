import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  acquireSubmitWorkerLease,
  findSenderNonceState,
  forceRequestState,
  getQuoteBundleByQuoteId,
  tryAcquirePairLock,
} from "../../src/db/repository.js";
import { recoverIncompleteFlows, startSubmissionQueueWorker } from "../../src/settlement/queue.js";
import { pairLocks } from "../../src/db/schema.js";
import {
  createHarness,
  makeSettledReceiptLog,
  seedQueuedBundle,
  seedSubmittedBundle,
  seedSubmittingBundle,
  waitFor,
} from "../helpers.js";

describe("submission queue", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("assigns monotonic sender nonces to fresh queued submissions", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;

    // Seed both bundles directly (bypasses HTTP pair-lock check, uses distinct requestIds).
    const firstBundle = await seedQueuedBundle(harness, { requestId: `0x${"12".repeat(32)}` });
    const secondBundle = await seedQueuedBundle(harness, { requestId: `0x${"34".repeat(32)}` });

    await waitFor(() => {
      const fb = getQuoteBundleByQuoteId(harness.context.db, firstBundle.firmQuote!.quoteId);
      const sb = getQuoteBundleByQuoteId(harness.context.db, secondBundle.firmQuote!.quoteId);
      return Boolean(fb?.latestTxAttempt && sb?.latestTxAttempt);
    });

    const finalFirst = getQuoteBundleByQuoteId(harness.context.db, firstBundle.firmQuote!.quoteId)!;
    const finalSecond = getQuoteBundleByQuoteId(harness.context.db, secondBundle.firmQuote!.quoteId)!;
    const reservedNonces = [
      finalFirst.latestTxAttempt!.senderNonce,
      finalSecond.latestTxAttempt!.senderNonce,
    ].sort((a, b) => a - b);

    expect(reservedNonces).toEqual([harness.chain.txCount, harness.chain.txCount + 1]);

    const senderNonceState = findSenderNonceState(
      harness.context.db,
      harness.context.walletClient.account!.address,
    );
    expect(senderNonceState?.nextNonce).toBe(harness.chain.txCount + 2);
  });

  it("recovers an unconfirmed submitting attempt by resending it on restart", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "molttrade-relayer-"));
    const databaseUrl = join(tempDir, "relayer.sqlite");

    try {
      const firstHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(firstHarness);
      firstHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      firstHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;

      const submittingBundle = await seedSubmittingBundle(firstHarness);
      firstHarness.close();
      harnesses.pop();

      const secondHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(secondHarness);
      secondHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      secondHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;

      await recoverIncompleteFlows(secondHarness.context);

      const recovered = getQuoteBundleByQuoteId(
        secondHarness.context.db,
        submittingBundle.firmQuote!.quoteId,
      )!;
      expect(recovered.request.state).toBe("submitted");
      expect(recovered.latestTxAttempt?.submittedAt).toBe(secondHarness.context.now());
      expect(secondHarness.chain.sentRawTransactions).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("recovers a persisted queued attempt without allocating a fresh nonce", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "molttrade-relayer-"));
    const databaseUrl = join(tempDir, "relayer.sqlite");

    try {
      const firstHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(firstHarness);
      firstHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      firstHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
      const submittingBundle = await seedSubmittingBundle(firstHarness);
      forceRequestState(firstHarness.context.db, submittingBundle.request.id, "queued");
      firstHarness.close();
      harnesses.pop();

      const secondHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(secondHarness);
      secondHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      secondHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;

      await recoverIncompleteFlows(secondHarness.context);

      const recovered = getQuoteBundleByQuoteId(
        secondHarness.context.db,
        submittingBundle.firmQuote!.quoteId,
      )!;
      expect(recovered.request.state).toBe("submitted");
      expect(recovered.latestTxAttempt?.senderNonce).toBe(secondHarness.chain.txCount);
      expect(secondHarness.chain.sentRawTransactions).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("stops the worker when its lease is stolen between iterations", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);

    // Start worker — it acquires a lease.
    startSubmissionQueueWorker(harness.context);
    const worker = harness.context.submitWorker!;
    expect(worker.stopped).toBe(false);

    // Steal the lease by overwriting with a different workerId + future expiry.
    const account = harness.context.walletClient.account!;
    const now = harness.context.now();
    acquireSubmitWorkerLease(harness.context.db, {
      sender: account.address,
      workerId: "stealer-worker-id",
      now: now + 1000,
      expiresAt: now + 2000,
    });

    // The worker loop calls workerOwnsLease before each job claim. Drive it to
    // that check by waiting until it detects the stolen lease and stops.
    await waitFor(() => worker.stopped, 2000);

    expect(worker.stopped).toBe(true);
  });

  it("releases orphaned pair locks on recovery (lock with no active firm quote)", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);

    // Manually insert a pair lock with no associated firm quote (simulates crash
    // between lock acquisition and firm-quote insertion in rfq.post.ts).
    const orphanA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const orphanB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    tryAcquirePairLock(harness.context.db, orphanA, orphanB, harness.context.now());

    // Verify the lock is present before recovery.
    const locksBefore = harness.context.db.select().from(pairLocks).all();
    expect(locksBefore).toHaveLength(1);

    await recoverIncompleteFlows(harness.context);

    // Lock should be removed because there is no non-terminal firm quote for the pair.
    const locksAfter = harness.context.db.select().from(pairLocks).all();
    expect(locksAfter).toHaveLength(0);
  });

  it("clears a stale submit-worker lease from a crashed previous instance on recovery", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);

    const account = harness.context.walletClient.account!;
    const now = harness.context.now();

    // Simulate a crashed previous instance that left an active lease.
    acquireSubmitWorkerLease(harness.context.db, {
      sender: account.address,
      workerId: "crashed-worker-id",
      now,
      expiresAt: now + 30, // still within TTL
    });

    // recoverIncompleteFlows must clear it; startSubmissionQueueWorker must then succeed.
    await recoverIncompleteFlows(harness.context);
    expect(() => startSubmissionQueueWorker(harness.context)).not.toThrow();
    expect(harness.context.submitWorker?.stopped).toBe(false);
  });

  it("recovers a request stranded in simulating state by re-running simulation", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "molttrade-relayer-"));
    const databaseUrl = join(tempDir, "relayer.sqlite");

    try {
      const firstHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(firstHarness);
      firstHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      firstHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;

      const bundle = await seedQueuedBundle(firstHarness);
      forceRequestState(firstHarness.context.db, bundle.request.id, "simulating");
      firstHarness.close();
      harnesses.pop();

      const secondHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(secondHarness);
      secondHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      secondHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;

      await recoverIncompleteFlows(secondHarness.context);
      startSubmissionQueueWorker(secondHarness.context);

      // 5 s: simulation pipeline touches multiple async chain reads before enqueuing,
      // then the worker needs an iteration to pick up and submit the job.
      await waitFor(() => {
        const b = getQuoteBundleByQuoteId(secondHarness.context.db, bundle.firmQuote!.quoteId);
        return b?.request.state === "submitted";
      }, 5000);

      const recovered = getQuoteBundleByQuoteId(secondHarness.context.db, bundle.firmQuote!.quoteId)!;
      expect(recovered.request.state).toBe("submitted");
      expect(recovered.latestTxAttempt?.txHash).toBeTruthy();
      expect(secondHarness.chain.sentRawTransactions).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("recovers a submitted request via watcher without sending a second transaction", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "molttrade-relayer-"));
    const databaseUrl = join(tempDir, "relayer.sqlite");

    try {
      const firstHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(firstHarness);
      firstHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      firstHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
      firstHarness.context.config.FINALITY_BLOCKS = 0;

      const bundle = await seedSubmittedBundle(firstHarness);
      const seedTxHash = bundle.latestTxAttempt!.txHash as `0x${string}`;
      expect(seedTxHash).toBeTruthy();

      firstHarness.close();
      harnesses.pop();

      const secondHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(secondHarness);
      secondHarness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
      secondHarness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
      secondHarness.context.config.FINALITY_BLOCKS = 0;

      await recoverIncompleteFlows(secondHarness.context);

      await waitFor(() => {
        const receiptSpy = secondHarness.context.publicClient.getTransactionReceipt as ReturnType<typeof vi.fn>;
        return receiptSpy.mock.calls.length > 0;
      }, 5000);

      // Seed the receipt after recovery has already restarted the watcher.
      // FINALITY_BLOCKS = 0 means any mined block is immediately final;
      // blockNumber = 101n >= receipt.blockNumber (101n) satisfies the finality check.
      secondHarness.chain.receipts.set(seedTxHash, {
        transactionHash: seedTxHash,
        blockNumber: 101n,
        gasUsed: 88_000n,
        status: "success",
        logs: [
          makeSettledReceiptLog({
            ownerA: bundle.request.agentOwner as `0x${string}`,
            ownerB: bundle.firmQuote!.mmOwner as `0x${string}`,
            tokenA: bundle.request.sellToken as `0x${string}`,
            tokenB: bundle.request.buyToken as `0x${string}`,
            amountA: BigInt(bundle.request.sellAmount),
            amountB: BigInt(bundle.firmQuote!.buyAmount),
          }),
        ],
      });
      secondHarness.chain.blockNumber = 101n;

      await waitFor(() => {
        const b = getQuoteBundleByQuoteId(secondHarness.context.db, bundle.firmQuote!.quoteId);
        return b?.request.state === "settled";
      }, 5000);

      const final = getQuoteBundleByQuoteId(secondHarness.context.db, bundle.firmQuote!.quoteId)!;
      expect(final.request.state).toBe("settled");
      expect(secondHarness.chain.sentRawTransactions).toHaveLength(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("retries receipt polling after a temporary RPC failure and still settles", async () => {
    const harness = createHarness({ startWorker: false });
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;

    const bundle = await seedSubmittedBundle(harness);
    const txHash = bundle.latestTxAttempt!.txHash as `0x${string}`;
    const originalGetReceipt = harness.context.publicClient.getTransactionReceipt.bind(
      harness.context.publicClient,
    );
    let receiptCalls = 0;

    harness.context.publicClient.getTransactionReceipt = vi.fn(async ({ hash }) => {
      receiptCalls += 1;
      if (receiptCalls === 1) {
        throw new Error("temporary receipt RPC failure");
      }
      return originalGetReceipt({ hash });
    });

    startSubmissionQueueWorker(harness.context);

    await waitFor(() => receiptCalls >= 1, 5000);

    harness.chain.receipts.set(txHash, {
      transactionHash: txHash,
      blockNumber: 101n,
      gasUsed: 88_000n,
      status: "success",
      logs: [
        makeSettledReceiptLog({
          ownerA: bundle.request.agentOwner as `0x${string}`,
          ownerB: bundle.firmQuote!.mmOwner as `0x${string}`,
          tokenA: bundle.request.sellToken as `0x${string}`,
          tokenB: bundle.request.buyToken as `0x${string}`,
          amountA: BigInt(bundle.request.sellAmount),
          amountB: BigInt(bundle.firmQuote!.buyAmount),
        }),
      ],
    });
    harness.chain.blockNumber = 101n;

    await waitFor(() => {
      const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId);
      return refreshed?.request.state === "settled";
    }, 8000);

    const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId)!;
    expect(receiptCalls).toBeGreaterThanOrEqual(2);
    expect(refreshed.request.state).toBe("settled");
  }, 10_000);

  it("ignores terminal nonce history when reconciling after a chain reset", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "molttrade-relayer-"));
    const databaseUrl = join(tempDir, "relayer.sqlite");

    try {
      const firstHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(firstHarness);

      const bundle = await seedSubmittedBundle(firstHarness);
      forceRequestState(firstHarness.context.db, bundle.request.id, "settled");
      firstHarness.close();
      harnesses.pop();

      const secondHarness = createHarness({ databaseUrl, startWorker: false });
      harnesses.push(secondHarness);
      secondHarness.chain.txCount = 0;

      await recoverIncompleteFlows(secondHarness.context);

      const senderNonceState = findSenderNonceState(
        secondHarness.context.db,
        secondHarness.context.walletClient.account!.address,
      );
      expect(senderNonceState?.nextNonce).toBe(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("fails fast when a second submit worker starts for the same sender", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "molttrade-relayer-"));
    const databaseUrl = join(tempDir, "relayer.sqlite");

    try {
      const firstHarness = createHarness({ databaseUrl, startWorker: true });
      harnesses.push(firstHarness);

      expect(() => createHarness({ databaseUrl, startWorker: true })).toThrow(
        /submit worker lease already held/i,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
