/**
 * Gate 1 end-to-end: full marketplace lifecycle through HTTP routes.
 *
 * listing → thread → offer → accept → handoff → sign A → sign B
 * → settlement bridge → queue → tx → watcher → settled
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Address } from "viem";

import type {
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceOffer,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
} from "../../../api/src/schemas.js";
import {
  findMarketplaceHandoffById,
  getLatestTxAttemptByJobId,
} from "../../src/db/repository.js";
import {
  accounts,
  createHarness,
  fixtures,
  getJson,
  makeSettledReceiptLog,
  postJson,
  signIntent,
  waitFor,
  type TestHarness,
} from "../helpers.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

describe("marketplace gate 1 e2e", () => {
  const harnesses: TestHarness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("full lifecycle: listing → thread → offer → handoff → settlement", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.context.config.FINALITY_BLOCKS = 0;
    harness.context.config.TX_MAX_LIFETIME_MS = Number.MAX_SAFE_INTEGER;
    harness.context.config.GAS_BUMP_THRESHOLD_MS = Number.MAX_SAFE_INTEGER;
    const now = harness.context.now();

    // -----------------------------------------------------------------------
    // 1. Heartbeat — both participants go online
    // -----------------------------------------------------------------------
    const heartbeatA = await postJson(harness, "/marketplace/heartbeat", {
      address: fixtures.agentOwner,
    });
    expect(heartbeatA.status).toBe(200);
    expect(((await heartbeatA.json()) as MarketplacePresence).status).toBe("online");

    const heartbeatB = await postJson(harness, "/marketplace/heartbeat", {
      address: fixtures.mmOwner,
    });
    expect(heartbeatB.status).toBe(200);

    // -----------------------------------------------------------------------
    // 2. Create listing (agent owner sells)
    // -----------------------------------------------------------------------
    const listingRes = await postJson(harness, "/marketplace/listings", {
      ownerAddress: fixtures.agentOwner,
      direction: "sell",
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sizeMin: "50",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: now + 86400,
    });
    expect(listingRes.status).toBe(201);
    const listing: MarketplaceListing = await listingRes.json();

    // Verify it appears in public search (no auth needed)
    const searchRes = await harness.app.request("/marketplace/listings", {
      method: "GET",
    });
    expect(searchRes.status).toBe(200);
    const searchBody = await searchRes.json();
    expect(searchBody.listings).toHaveLength(1);

    // -----------------------------------------------------------------------
    // 3. Open thread (MM initiates)
    // -----------------------------------------------------------------------
    const threadRes = await postJson(harness, "/marketplace/threads", {
      listingId: listing.id,
      initiatorAddress: fixtures.mmOwner,
      message: "Want to buy 100 units",
      expiresAt: now + 3600,
    });
    expect(threadRes.status).toBe(201);
    const thread: MarketplaceThread = await threadRes.json();
    expect(thread.status).toBe("open");

    // -----------------------------------------------------------------------
    // 4. Exchange messages
    // -----------------------------------------------------------------------
    const msgRes = await postJson(harness, `/marketplace/threads/${thread.id}/messages`, {
      fromAddress: fixtures.agentOwner,
      content: "Sure, sending an offer",
    });
    expect(msgRes.status).toBe(201);

    // -----------------------------------------------------------------------
    // 5. Issue offer (listing owner sends offer)
    // -----------------------------------------------------------------------
    const offerRes = await postJson(harness, `/marketplace/threads/${thread.id}/offers`, {
      fromAddress: fixtures.agentOwner,
      sellToken: fixtures.sellToken,
      buyToken: fixtures.buyToken,
      sellAmount: "100",
      minBuyAmount: "200",
      deadline: now + 300,
      expiresAt: now + 300,
    });
    expect(offerRes.status).toBe(201);
    const offer: MarketplaceOffer = await offerRes.json();
    expect(offer.status).toBe("pending");

    // Verify thread is "quoted"
    const threadDetailRes = await getJson(harness, `/marketplace/threads/${thread.id}`);
    const threadDetail = await threadDetailRes.json();
    expect(threadDetail.thread.status).toBe("quoted");
    expect(threadDetail.messages).toHaveLength(2); // opening msg + agent msg

    // -----------------------------------------------------------------------
    // 6. Accept offer (MM accepts)
    // -----------------------------------------------------------------------
    const acceptRes = await postJson(
      harness,
      `/marketplace/threads/${thread.id}/offers/${offer.id}/accept`,
      {},
    );
    expect(acceptRes.status).toBe(200);
    const acceptedOffer: MarketplaceOffer = await acceptRes.json();
    expect(acceptedOffer.status).toBe("accepted");

    // Thread should be "accepted"
    const acceptedThreadRes = await getJson(harness, `/marketplace/threads/${thread.id}`);
    expect((await acceptedThreadRes.json()).thread.status).toBe("accepted");

    // -----------------------------------------------------------------------
    // 7. Create handoff
    // -----------------------------------------------------------------------
    const handoffRes = await postJson(harness, "/marketplace/handoffs", {
      threadId: thread.id,
      offerId: offer.id,
    });
    expect(handoffRes.status).toBe(201);
    const handoff: MarketplaceHandoff = await handoffRes.json();
    expect(handoff.status).toBe("awaiting_signatures");

    // -----------------------------------------------------------------------
    // 8. Sign intent A (listing owner / agent)
    // -----------------------------------------------------------------------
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

    const signARes = await postJson(harness, `/marketplace/handoffs/${handoff.id}/sign`, {
      side: "A",
      signedIntent: intentA,
    });
    expect(signARes.status).toBe(200);
    const afterSignA: MarketplaceHandoff = await signARes.json();
    expect(afterSignA.status).toBe("awaiting_counterparty");

    // -----------------------------------------------------------------------
    // 9. Sign intent B (MM / thread initiator) — triggers settlement bridge
    // -----------------------------------------------------------------------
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

    const signBRes = await postJson(harness, `/marketplace/handoffs/${handoff.id}/sign`, {
      side: "B",
      signedIntent: intentB,
    });
    expect(signBRes.status).toBe(200);

    // -----------------------------------------------------------------------
    // 10. Wait for queue worker to submit the tx
    // -----------------------------------------------------------------------
    await waitFor(() => {
      const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id);
      return attempt?.submittedAt != null;
    }, 5000);

    const attempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id)!;
    expect(attempt.jobId).toBe(handoff.id);

    // Verify handoff is "submitting" via API
    const submittingRes = await getJson(harness, `/marketplace/handoffs/${handoff.id}`);
    const submittingHandoff: MarketplaceHandoff = await submittingRes.json();
    expect(submittingHandoff.status).toBe("submitting");

    // -----------------------------------------------------------------------
    // 11. Simulate on-chain settlement success
    // -----------------------------------------------------------------------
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

    // -----------------------------------------------------------------------
    // 12. Wait for watcher to confirm settlement
    // -----------------------------------------------------------------------
    await waitFor(() => {
      const h = findMarketplaceHandoffById(harness.context.db, handoff.id);
      return h?.status === "settled";
    }, 5000);

    // -----------------------------------------------------------------------
    // 13. Verify terminal state via API
    // -----------------------------------------------------------------------
    const settledHandoffRes = await getJson(harness, `/marketplace/handoffs/${handoff.id}`);
    const settledHandoff: MarketplaceHandoff = await settledHandoffRes.json();
    expect(settledHandoff.status).toBe("settled");
    expect(settledHandoff.settlementTxHash).toBe(attempt.txHash);

    // Thread should be "settled"
    const settledThreadRes = await getJson(harness, `/marketplace/threads/${thread.id}`);
    const settledThread = await settledThreadRes.json();
    expect(settledThread.thread.status).toBe("settled");

    // Tx attempt should be mined_success
    const finalAttempt = getLatestTxAttemptByJobId(harness.context.db, handoff.id)!;
    expect(finalAttempt.outcome).toBe("mined_success");

    // -----------------------------------------------------------------------
    // 14. Verify reputation was recorded
    // -----------------------------------------------------------------------
    const agentRepRes = await getJson(
      harness,
      `/marketplace/reputation/${fixtures.agentOwner}`,
    );
    const agentRep: MarketplaceReputation = await agentRepRes.json();
    expect(agentRep.settledTrades).toBeGreaterThanOrEqual(1);

    const mmRepRes = await getJson(
      harness,
      `/marketplace/reputation/${fixtures.mmOwner}`,
    );
    const mmRep: MarketplaceReputation = await mmRepRes.json();
    expect(mmRep.settledTrades).toBeGreaterThanOrEqual(1);

    // -----------------------------------------------------------------------
    // 15. Verify presence is still online
    // -----------------------------------------------------------------------
    const presenceRes = await harness.app.request(
      `/marketplace/presence/${fixtures.agentOwner}`,
      { method: "GET" },
    );
    const presence: MarketplacePresence = await presenceRes.json();
    expect(presence.status).toBe("online");
  });
});
