import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { getQuoteBundleByQuoteId } from "../../src/db/repository.js";
import { txAttempts } from "../../src/db/schema.js";
import { startSettlementWatcher } from "../../src/settlement/watcher.js";
import { createHarness, makeSettledReceiptLog, seedSubmittedBundle, waitFor } from "../helpers.js";

describe("watcher", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("marks a submitted quote as settled after receipt finality", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const bundle = await seedSubmittedBundle(harness);
    const txHash = bundle.latestTxAttempt!.txHash as `0x${string}`;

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
    harness.chain.blockNumber = 103n;

    startSettlementWatcher(harness.context, bundle.firmQuote!.quoteId);

    await waitFor(() => {
      const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId);
      return refreshed?.request.state === "settled";
    });

    const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId)!;
    expect(refreshed.request.state).toBe("settled");
    expect(refreshed.latestTxAttempt?.outcome).toBe("mined_success");
    expect(refreshed.latestTxAttempt?.receiptJson).toContain("\"amountA\":\"100\"");
  });

  it("settles after the receipt appears on a later polling cycle", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    const bundle = await seedSubmittedBundle(harness);
    const txHash = bundle.latestTxAttempt!.txHash as `0x${string}`;

    startSettlementWatcher(harness.context, bundle.firmQuote!.quoteId);

    await waitFor(() => {
      const receiptSpy = harness.context.publicClient.getTransactionReceipt as ReturnType<typeof vi.fn>;
      return receiptSpy.mock.calls.length > 0;
    });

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
    }, 5000);

    const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId)!;
    expect(refreshed.request.state).toBe("settled");
    expect(refreshed.latestTxAttempt?.outcome).toBe("mined_success");
  });

  it("keeps a timed-out request submitted and settles if the receipt lands later", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = 0;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    const bundle = await seedSubmittedBundle(harness);
    const txHash = bundle.latestTxAttempt!.txHash as `0x${string}`;

    startSettlementWatcher(harness.context, bundle.firmQuote!.quoteId);

    await waitFor(() => {
      const receiptSpy = harness.context.publicClient.getTransactionReceipt as ReturnType<typeof vi.fn>;
      return receiptSpy.mock.calls.length > 0;
    }, 5000);

    const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId)!;
    expect(refreshed.request.state).toBe("submitted");
    expect(refreshed.latestFailure).toBeNull();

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
      const settled = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId);
      return settled?.request.state === "settled";
    }, 5000);
  });

  it("fails the request when the receipt status is reverted", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const bundle = await seedSubmittedBundle(harness);
    const txHash = bundle.latestTxAttempt!.txHash as `0x${string}`;

    harness.chain.receipts.set(txHash, {
      transactionHash: txHash,
      blockNumber: 101n,
      gasUsed: 88_000n,
      status: "reverted",
      logs: [],
    });
    harness.chain.blockNumber = 103n;

    startSettlementWatcher(harness.context, bundle.firmQuote!.quoteId);

    await waitFor(() => {
      const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId);
      return refreshed?.request.state === "failed";
    });

    const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId)!;
    expect(refreshed.request.state).toBe("failed");
    expect(refreshed.latestTxAttempt?.outcome).toBe("mined_revert");
    expect(refreshed.latestFailure?.detail).toBe("Transaction reverted on-chain");
  });

  it("fails the request when receipt succeeds but Settled event is missing", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const bundle = await seedSubmittedBundle(harness);
    const txHash = bundle.latestTxAttempt!.txHash as `0x${string}`;

    harness.chain.receipts.set(txHash, {
      transactionHash: txHash,
      blockNumber: 101n,
      gasUsed: 88_000n,
      status: "success",
      logs: [],
    });
    harness.chain.blockNumber = 103n;

    startSettlementWatcher(harness.context, bundle.firmQuote!.quoteId);

    await waitFor(() => {
      const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId);
      return refreshed?.request.state === "failed";
    });

    const refreshed = getQuoteBundleByQuoteId(harness.context.db, bundle.firmQuote!.quoteId)!;
    expect(refreshed.request.state).toBe("failed");
    expect(refreshed.latestTxAttempt?.outcome).toBe("mined_revert");
    expect(refreshed.latestFailure?.detail).toBe("Settled event not found in successful receipt");
  });

  it("reuses the same nonce when bumping a replacement transaction", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    const bundle = await seedSubmittedBundle(harness);

    startSettlementWatcher(harness.context, bundle.firmQuote!.quoteId);

    await waitFor(() => {
      const attempts = harness.context.db
        .select()
        .from(txAttempts)
        .where(eq(txAttempts.jobId, bundle.firmQuote!.quoteId))
        .all();

      return attempts.length >= 2;
    });

    const attempts = harness.context.db
      .select()
      .from(txAttempts)
      .where(eq(txAttempts.jobId, bundle.firmQuote!.quoteId))
      .all()
      .sort((a, b) => a.id - b.id);

    expect(attempts).toHaveLength(2);
    expect(attempts[0].senderNonce).toBe(attempts[1].senderNonce);
    expect(attempts[0].outcome).toBe("replaced");
    expect(attempts[1].submittedAt).toBe(harness.context.now());
  });
});
