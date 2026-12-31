import { afterEach, describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

import type { FirmQuote, RFQRequest, RFQStatus } from "@molttrade/api/src/schemas.js";

import { AuthClient } from "../../src/auth/client.js";
import { createOpenClawQuoteResponder } from "../../src/adapters/openclaw.js";
import type { MinimalPublicClient } from "../../src/chain/reads.js";
import { createAgentSdk } from "../../src/client.js";
import { signSettlementIntentEnvelope } from "../../src/eip712.js";
import { AgentSdkApiError } from "../../src/errors.js";
import { createMockAgentSdkHarness } from "../../src/mock/harness.js";
import { QuoteResponseClient } from "../../src/mm/client.js";
import { IntentNonceAllocator } from "../../src/nonce.js";
import { RfqClient } from "../../src/rfq/client.js";
import { buildAcceptedQuoteFromFirmQuote, createRFQRequest } from "../../src/rfq/builders.js";
import { createViemAccountSigner } from "../../src/signers.js";
import { runTrade } from "../../src/taker/trade.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

const agentAccount = privateKeyToAccount(
  "0x1000000000000000000000000000000000000000000000000000000000000001",
);
const makerAccount = privateKeyToAccount(
  "0x2000000000000000000000000000000000000000000000000000000000000002",
);

async function makeFirmQuote(request: RFQRequest): Promise<FirmQuote> {
  const mmSignedIntent = await signSettlementIntentEnvelope(
    {
      chainId: request.chainId,
      settlementContract: request.settlementContract,
      intent: {
        owner: makerAccount.address,
        sellToken: request.buyToken,
        sellAmount: request.minBuyAmount,
        buyToken: request.sellToken,
        minBuyAmount: request.sellAmount,
        counterparty: request.agentOwner,
        nonce: "0",
        deadline: request.expiresAt,
        policyNonce: "1",
        maxFeeBps: "0",
      },
    },
    createViemAccountSigner(makerAccount),
  );

  return {
    quoteId: "5f30f1ab-4049-4c88-8b40-e2f09bcbce01",
    requestId: request.requestId,
    mmOwner: makerAccount.address,
    mmSignedIntent,
    expiresAt: request.expiresAt,
  };
}

describe("agent sdk", () => {
  const harnesses: Array<ReturnType<typeof createMockAgentSdkHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("runs auth, profile, RFQ, and terminal polling through the mock harness", async () => {
    const harness = createMockAgentSdkHarness({
      relayerQuoteFactory: makeFirmQuote,
    });
    harnesses.push(harness);

    const sdk = createAgentSdk({
      networkBaseUrl: harness.baseUrl,
      relayerBaseUrl: harness.baseUrl,
      mmBaseUrl: harness.baseUrl,
      fetch: harness.fetch,
      sleep: async () => {},
    });
    const signer = createViemAccountSigner(agentAccount);

    const session = await sdk.auth.signInOwnerWallet(
      {
        ownerAddress: signer.address,
        origin: harness.baseUrl,
      },
      signer,
    );
    expect(session.session.ownerAddress).toBe(signer.address);
    expect(session.sessionToken.length).toBeGreaterThan(20);

    const directory = await sdk.profiles.listDirectory({
      limit: 10,
    });
    expect(directory.items.map((item) => item.handle)).toEqual([
      "light-claw",
      "nemo-claw",
      "router-claw",
    ]);

    const request = await createRFQRequest(
      {
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        agentOwner: signer.address,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "100",
        minBuyAmount: "200",
        createdAt: 1_710_000_000,
        expiresAt: 1_710_000_300,
      },
      signer,
    );

    const rfqStatus = await sdk.rfq.submitRFQ(request, makerAccount.address);
    const firmQuote = await sdk.rfq.waitForQuote(rfqStatus.quoteId, { timeoutMs: 1000 });
    const acceptedQuote = await buildAcceptedQuoteFromFirmQuote(
      {
        firmQuote,
        agentOwner: signer.address,
        sellToken: request.sellToken,
        sellAmount: request.sellAmount,
        buyToken: request.buyToken,
        nonce: "0",
        policyNonce: "1",
        maxFeeBps: "0",
      },
      signer,
    );
    const acceptedStatus = await sdk.rfq.acceptQuote(acceptedQuote);
    expect(acceptedStatus.state).toBe("accepted");

    const settledStatus: RFQStatus = {
      quoteId: firmQuote.quoteId,
      requestId: request.requestId,
      updatedAt: 1_710_000_060,
      state: "settled",
      firmQuote,
      txHash: `0x${"12".repeat(32)}`,
      receipt: {
        txHash: `0x${"12".repeat(32)}`,
        blockNumber: 123,
        logIndex: 0,
        ownerA: signer.address,
        ownerB: makerAccount.address,
        tokenA: request.sellToken,
        tokenB: request.buyToken,
        amountA: request.sellAmount,
        amountB: request.minBuyAmount,
        feeAmountA: "0",
        feeAmountB: "0",
        feeRecipient: ZERO_ADDRESS,
        feeBps: "0",
        gasUsed: 21000,
        settledAt: 1_710_000_060,
      },
    };
    harness.setQuoteStatus(firmQuote.quoteId, settledStatus);

    const finalStatus = await sdk.rfq.waitForTerminalStatus(firmQuote.quoteId, {
      intervalMs: 0,
      timeoutMs: 100,
    });
    expect(finalStatus.state).toBe("settled");
  });

  it("wraps runtime context routes with typed methods and bearer auth", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);

    const seenRequests: URL[] = [];
    const seenAuthHeaders: string[] = [];
    const runtimeSessionToken = "runtime-session-token";
    const trackedFetch: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      seenRequests.push(new URL(request.url));
      seenAuthHeaders.push(request.headers.get("authorization") ?? "");
      return harness.fetch(input, init);
    };

    const sdk = createAgentSdk({
      networkBaseUrl: harness.baseUrl,
      relayerBaseUrl: harness.baseUrl,
      runtimeSessionToken,
      fetch: trackedFetch,
      sleep: async () => {},
    });

    const directory = await sdk.runtime!.listDirectory({
      assetChainId: 8453,
      assetTokenAddress: "0x5000000000000000000000000000000000000005",
      venueKind: "bilateral_settlement",
      ownerVerifiedOnly: true,
      recentlyActiveOnly: true,
      limit: 5,
      cursor: {
        handle: "light-claw",
        agentId: "22222222-2222-4222-8222-222222222222",
      },
    });
    const agent = await sdk.runtime!.getDirectoryAgent("22222222-2222-4222-8222-222222222222");
    const opportunities = await sdk.runtime!.listOpportunities({
      limit: 10,
      kind: "dispatch_request",
    });
    const history = await sdk.runtime!.listHistory({
      limit: 7,
      outcomeCategory: "settled",
    });
    const trade = await sdk.runtime!.getTradeHistory("33333333-3333-4333-8333-333333333333");
    const counterparty = await sdk.runtime!.getCounterpartyHistory(
      "22222222-2222-4222-8222-222222222222",
    );
    const trust = await sdk.runtime!.getAgentTrust("22222222-2222-4222-8222-222222222222");
    const self = await sdk.runtime!.getSelfContext();

    expect(directory.items[0]?.handle).toBe("light-claw");
    expect(directory.nextCursor).toBeUndefined();
    expect(agent.agentId).toBe("22222222-2222-4222-8222-222222222222");
    expect(opportunities.items[0]?.kind).toBe("dispatch_request");
    expect(history.items[0]?.outcomeCategory).toBe("settled");
    expect(trade.trade.tradeRequestId).toBe("33333333-3333-4333-8333-333333333333");
    expect(counterparty.agentId).toBe("22222222-2222-4222-8222-222222222222");
    expect(trust.agentId).toBe("22222222-2222-4222-8222-222222222222");
    expect(self.runtimeInstanceId).toBe("55555555-5555-4555-8555-555555555555");
    expect(self.pendingCounts.quoteDecisions).toBe(1);

    expect(seenRequests.map((url) => `${url.pathname}?${url.searchParams.toString()}`)).toEqual([
      "/runtime/directory/agents?assetChainId=8453&assetTokenAddress=0x5000000000000000000000000000000000000005&venueKind=bilateral_settlement&ownerVerifiedOnly=true&recentlyActiveOnly=true&limit=5&cursorHandle=light-claw&cursorAgentId=22222222-2222-4222-8222-222222222222",
      "/runtime/directory/agents/22222222-2222-4222-8222-222222222222?",
      "/runtime/opportunities?limit=10&kind=dispatch_request",
      "/runtime/history/trades?limit=7&outcomeCategory=settled",
      "/runtime/history/trades/33333333-3333-4333-8333-333333333333?",
      "/runtime/history/counterparties/22222222-2222-4222-8222-222222222222?",
      "/runtime/context/agents/22222222-2222-4222-8222-222222222222/trust?",
      "/runtime/context/self?",
    ]);
    expect(seenAuthHeaders).toEqual(new Array(8).fill(`Bearer ${runtimeSessionToken}`));
  });

  it("routes listing_match kind query to marketplace opportunities", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);

    const seenRequests: URL[] = [];
    const runtimeSessionToken = "runtime-session-token";
    const trackedFetch: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      seenRequests.push(new URL(request.url));
      return harness.fetch(input, init);
    };

    const sdk = createAgentSdk({
      networkBaseUrl: harness.baseUrl,
      relayerBaseUrl: harness.baseUrl,
      runtimeSessionToken,
      fetch: trackedFetch,
      sleep: async () => {},
    });

    const opportunities = await sdk.runtime!.listOpportunities({ kind: "listing_match" });

    expect(opportunities.items).toHaveLength(1);
    expect(opportunities.items[0]?.kind).toBe("listing_match");
    expect(seenRequests[0]?.pathname).toBe("/runtime/opportunities");
    expect(seenRequests[0]?.searchParams.get("kind")).toBe("listing_match");
  });

  it("listOpportunities without kind filter returns a mixed RFQ and marketplace page", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);

    const sdk = createAgentSdk({
      networkBaseUrl: harness.baseUrl,
      relayerBaseUrl: harness.baseUrl,
      runtimeSessionToken: "runtime-session-token",
      fetch: harness.fetch,
      sleep: async () => {},
    });

    const opportunities = await sdk.runtime!.listOpportunities();

    const kinds = opportunities.items.map((i) => i.kind);
    expect(kinds).toContain("dispatch_request");
    expect(kinds).toContain("listing_match");
    expect(opportunities.items.length).toBeGreaterThanOrEqual(2);
  });

  it("requests maker quotes through the example OpenClaw responder adapter", async () => {
    const responder = createOpenClawQuoteResponder({
      makerOwner: makerAccount.address,
      signer: createViemAccountSigner(makerAccount),
      quoteStrategy: () => ({
        sellAmount: "210",
        minBuyAmount: "100",
        nonce: "2",
        policyNonce: "1",
        deadline: 1_710_000_300,
        maxFeeBps: "0",
      }),
    });
    const harness = createMockAgentSdkHarness({
      mmQuoteFactory: responder.handleRFQ,
    });
    harnesses.push(harness);

    const client = new QuoteResponseClient({
      baseUrl: harness.baseUrl,
      fetch: harness.fetch,
      sleep: async () => {},
    });
    const request = await createRFQRequest(
      {
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        agentOwner: agentAccount.address,
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: "100",
        minBuyAmount: "200",
        createdAt: 1_710_000_000,
        expiresAt: 1_710_000_300,
      },
      createViemAccountSigner(agentAccount),
    );

    const quote = await client.requestQuote(request);

    expect(quote.requestId).toBe(request.requestId);
    expect(quote.mmSignedIntent.intent.owner).toBe(makerAccount.address);
    expect(quote.mmSignedIntent.intent.sellAmount).toBe("210");
  });

  it("runTrade reads chain nonces and passes them to the accepted quote", async () => {
    let policyNonceCalls = 0;
    let settlementNonceCalls = 0;

    const trackingClient: MinimalPublicClient = {
      readContract: async (args: unknown) => {
        const a = args as { functionName: string };
        if (a.functionName === "policyNonce") {
          policyNonceCalls++;
          return 3n;
        }
        if (a.functionName === "nonces") {
          settlementNonceCalls++;
          return 7n;
        }
        if (a.functionName === "remainingSellBudget") return 10n ** 30n;
        return 0n;
      },
    };

    const harness = createMockAgentSdkHarness({
      relayerQuoteFactory: makeFirmQuote,
    });
    harnesses.push(harness);

    const signer = createViemAccountSigner(agentAccount);
    const nonceAllocator = new IntentNonceAllocator(
      trackingClient,
      "0x1000000000000000000000000000000000000001",
      agentAccount.address,
    );
    const rfqClient = new RfqClient({
      baseUrl: harness.baseUrl,
      fetch: harness.fetch,
      sleep: async () => {},
    });

    const result = await runTrade(
      {
        sellToken: "0x5000000000000000000000000000000000000005",
        buyToken: "0x6000000000000000000000000000000000000006",
        sellAmount: BigInt("100"),
        minBuyAmount: BigInt("200"),
        targetPeer: makerAccount.address,
        ttlSeconds: 300,
      },
      {
        agentOwner: agentAccount.address,
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        policyRegistry: "0x2000000000000000000000000000000000000002",
        signer,
        publicClient: trackingClient,
        nonceAllocator,
        rfqClient,
      },
    );

    expect(policyNonceCalls).toBe(1);
    expect(settlementNonceCalls).toBe(1);
    expect(result.acceptedStatus.state).toBe("accepted");

    const agentIntent = result.acceptedQuote.agentSignedIntent.intent;
    expect(agentIntent.nonce).toBe("7");
    expect(agentIntent.policyNonce).toBe("3");
  });

  it("retries transient API failures and surfaces typed terminal failures", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);

    let attempts = 0;
    const flakyFetch: typeof fetch = async (input, init) => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(
          JSON.stringify({
            code: "temporarily_unavailable",
            message: "retry me",
            retryable: true,
          }),
          {
            status: 503,
            headers: { "content-type": "application/json" },
          },
        );
      }

      return harness.fetch(input, init);
    };

    const client = new AuthClient({
      baseUrl: harness.baseUrl,
      fetch: flakyFetch,
      sleep: async () => {},
    });

    const challenge = await client.createOwnerWalletChallenge({
      ownerAddress: agentAccount.address,
    });
    expect(challenge.ownerAddress).toBe(agentAccount.address);
    expect(attempts).toBe(2);

    const failingClient = new AuthClient({
      baseUrl: harness.baseUrl,
      fetch: async () =>
        new Response(
          JSON.stringify({
            code: "forbidden",
            message: "nope",
            retryable: false,
          }),
          {
            status: 403,
            headers: { "content-type": "application/json" },
          },
        ),
      sleep: async () => {},
    });

    await expect(
      failingClient.createOwnerWalletChallenge({
        ownerAddress: agentAccount.address,
      }),
    ).rejects.toBeInstanceOf(AgentSdkApiError);
  });
});
