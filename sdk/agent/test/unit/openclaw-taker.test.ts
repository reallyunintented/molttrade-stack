import { afterEach, describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

import type { FirmQuote, RFQRequest } from "@molttrade/api/src/schemas.js";

import { createOpenClawTaker } from "../../src/adapters/openclaw-taker.js";
import type { MinimalPublicClient } from "../../src/chain/reads.js";
import { AgentSdkPollingTimeoutError, SellBudgetExceededError } from "../../src/errors.js";
import { createMockAgentSdkHarness } from "../../src/mock/harness.js";
import { IntentNonceAllocator } from "../../src/nonce.js";
import { RfqClient } from "../../src/rfq/client.js";
import { RuntimeContextClient } from "../../src/runtime/client.js";
import { signSettlementIntentEnvelope } from "../../src/eip712.js";
import { createViemAccountSigner } from "../../src/signers.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

const agentAccount = privateKeyToAccount(
  "0x1000000000000000000000000000000000000000000000000000000000000001",
);
const makerAccount = privateKeyToAccount(
  "0x2000000000000000000000000000000000000000000000000000000000000002",
);

const MOCK_COUNTERPARTY_AGENT_ID = "22222222-2222-4222-8222-222222222222";
const SELL_TOKEN = "0x5000000000000000000000000000000000000005" as const;
const BUY_TOKEN = "0x6000000000000000000000000000000000000006" as const;
const SETTLEMENT_CONTRACT = "0x1000000000000000000000000000000000000001" as const;
const POLICY_REGISTRY = "0x2000000000000000000000000000000000000002" as const;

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

function createMockPublicClient(
  policyNonceValue = 3n,
  settlementNonceValue = 7n,
  remainingSellBudgets = [10n ** 30n],
) {
  let _policyNonceCalls = 0;
  let _settlementNonceCalls = 0;

  const client: MinimalPublicClient & {
    policyNonceCalls: number;
    settlementNonceCalls: number;
  } = {
    get policyNonceCalls() {
      return _policyNonceCalls;
    },
    get settlementNonceCalls() {
      return _settlementNonceCalls;
    },
    readContract: async (args: unknown) => {
      const a = args as { functionName: string };
      if (a.functionName === "policyNonce") {
        _policyNonceCalls++;
        return policyNonceValue;
      }
      if (a.functionName === "nonces") {
        _settlementNonceCalls++;
        return settlementNonceValue;
      }
      if (a.functionName === "remainingSellBudget") {
        return remainingSellBudgets.length > 1
          ? remainingSellBudgets.shift()
          : remainingSellBudgets[0];
      }
      return 0n;
    },
  };

  return client;
}

function createTestTaker(
  harness: ReturnType<typeof createMockAgentSdkHarness>,
  mockPublicClient: MinimalPublicClient,
) {
  return createOpenClawTaker({
    agentOwner: agentAccount.address,
    chainId: 8453,
    settlementContract: SETTLEMENT_CONTRACT,
    policyRegistry: POLICY_REGISTRY,
    signer: createViemAccountSigner(agentAccount),
    publicClient: mockPublicClient,
    nonceAllocator: new IntentNonceAllocator(
      mockPublicClient,
      SETTLEMENT_CONTRACT,
      agentAccount.address,
    ),
    rfqClient: new RfqClient({
      baseUrl: harness.baseUrl,
      fetch: harness.fetch,
      sleep: async () => {},
    }),
    runtimeClient: new RuntimeContextClient({
      baseUrl: harness.baseUrl,
      fetch: harness.fetch,
      sleep: async () => {},
      sessionToken: "test-runtime-session",
    }),
  });
}

describe("createOpenClawTaker", () => {
  const harnesses: Array<ReturnType<typeof createMockAgentSdkHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("listCounterparties delegates to runtime client", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);
    const taker = createTestTaker(harness, createMockPublicClient());

    const result = await taker.listCounterparties();

    expect(result.items[0]?.handle).toBe("light-claw");
  });

  it("listOpportunities delegates to runtime client", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);
    const taker = createTestTaker(harness, createMockPublicClient());

    const result = await taker.listOpportunities();

    expect(result.items[0]?.kind).toBe("dispatch_request");
  });

  it("getSelfContext delegates to runtime client", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);
    const taker = createTestTaker(harness, createMockPublicClient());

    const result = await taker.getSelfContext();

    expect(result.agentId).toBeDefined();
    expect(result.runtimeRole).toBe("taker");
  });

  it("getCounterpartyTrust delegates to runtime client", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);
    const taker = createTestTaker(harness, createMockPublicClient());

    const result = await taker.getCounterpartyTrust(MOCK_COUNTERPARTY_AGENT_ID);

    expect(result.ownerVerified).toBe(true);
  });

  it("getTradeHistory delegates to runtime client", async () => {
    const harness = createMockAgentSdkHarness();
    harnesses.push(harness);
    const taker = createTestTaker(harness, createMockPublicClient());

    const result = await taker.getTradeHistory();

    expect(result.items[0]?.outcomeCategory).toBe("settled");
  });

  it("requestQuote creates RFQ, submits, and returns firm quote without reading chain nonces", async () => {
    const harness = createMockAgentSdkHarness({ relayerQuoteFactory: makeFirmQuote });
    harnesses.push(harness);
    const mockClient = createMockPublicClient();
    const taker = createTestTaker(harness, mockClient);

    const result = await taker.requestQuote({
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sellAmount: "100",
      minBuyAmount: "200",
      peerOwner: makerAccount.address,
    });

    expect(result.firmQuote.mmOwner).toBe(makerAccount.address);
    expect(result.request.agentOwner).toBe(agentAccount.address);
    expect(mockClient.policyNonceCalls).toBe(0);
    expect(mockClient.settlementNonceCalls).toBe(0);
  });

  it("acceptQuote reads nonces, signs, accepts, and returns settled terminal status", async () => {
    const harness = createMockAgentSdkHarness({
      relayerQuoteFactory: makeFirmQuote,
      statusProgression: (quote) => {
        if (quote.status.state !== "accepted") return quote.status;
        return {
          state: "settled",
          quoteId: quote.firmQuote.quoteId,
          requestId: quote.request.requestId,
          updatedAt: quote.request.createdAt + 10,
          firmQuote: quote.firmQuote,
          txHash: `0x${"ab".repeat(32)}` as `0x${string}`,
          receipt: {
            txHash: `0x${"ab".repeat(32)}` as `0x${string}`,
            blockNumber: 200,
            logIndex: 0,
            ownerA: agentAccount.address,
            ownerB: makerAccount.address,
            tokenA: SELL_TOKEN,
            tokenB: BUY_TOKEN,
            amountA: "100",
            amountB: "200",
            feeAmountA: "0",
            feeAmountB: "0",
            feeRecipient: ZERO_ADDRESS,
            feeBps: "0",
            gasUsed: 21000,
            settledAt: quote.request.createdAt + 10,
          },
        };
      },
    });
    harnesses.push(harness);
    const mockClient = createMockPublicClient();
    const taker = createTestTaker(harness, mockClient);

    const quoteResult = await taker.requestQuote({
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sellAmount: "100",
      minBuyAmount: "200",
      peerOwner: makerAccount.address,
    });

    const acceptResult = await taker.acceptQuote({
      quoteResult,
    });

    expect(mockClient.policyNonceCalls).toBe(1);
    expect(mockClient.settlementNonceCalls).toBe(1);
    expect(acceptResult.acceptedQuote.agentSignedIntent.intent.policyNonce).toBe("3");
    expect(acceptResult.acceptedQuote.agentSignedIntent.intent.nonce).toBe("7");
    expect(acceptResult.terminalStatus.state).toBe("settled");
  });

  it("refuses to request a quote over the remaining sell budget", async () => {
    let quotesAsked = 0;
    const harness = createMockAgentSdkHarness({
      relayerQuoteFactory: (request) => {
        quotesAsked++;
        return makeFirmQuote(request);
      },
    });
    harnesses.push(harness);
    const taker = createTestTaker(harness, createMockPublicClient(3n, 7n, [99n]));

    await expect(
      taker.requestQuote({
        sellToken: SELL_TOKEN,
        buyToken: BUY_TOKEN,
        sellAmount: "100",
        minBuyAmount: "200",
        peerOwner: makerAccount.address,
      }),
    ).rejects.toThrow(SellBudgetExceededError);
    expect(quotesAsked).toBe(0);
  });

  it("refuses to accept when the budget shrank after the quote, without using a nonce", async () => {
    const harness = createMockAgentSdkHarness({ relayerQuoteFactory: makeFirmQuote });
    harnesses.push(harness);
    const client = createMockPublicClient(3n, 7n, [100n, 99n]);
    const taker = createTestTaker(harness, client);

    const quoteResult = await taker.requestQuote({
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sellAmount: "100",
      minBuyAmount: "200",
      peerOwner: makerAccount.address,
    });
    await expect(taker.acceptQuote({ quoteResult })).rejects.toThrow(SellBudgetExceededError);
    expect(client.settlementNonceCalls).toBe(0);
  });

  it("acceptQuote resets nonce allocator when trade fails", async () => {
    const harness = createMockAgentSdkHarness({
      relayerQuoteFactory: makeFirmQuote,
      statusProgression: (quote) => {
        if (quote.status.state !== "accepted") return quote.status;
        return {
          state: "failed",
          quoteId: quote.firmQuote.quoteId,
          requestId: quote.request.requestId,
          updatedAt: quote.request.createdAt + 5,
          failure: {
            code: "simulation_failed",
            message: "Simulation reverted",
            retryable: true,
          },
        };
      },
    });
    harnesses.push(harness);
    const mockClient = createMockPublicClient();
    const taker = createTestTaker(harness, mockClient);

    const quoteResult = await taker.requestQuote({
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sellAmount: "100",
      minBuyAmount: "200",
      peerOwner: makerAccount.address,
    });

    const acceptResult = await taker.acceptQuote({ quoteResult });

    expect(acceptResult.terminalStatus.state).toBe("failed");
    // First accept used nonce 7 (from chain read)
    expect(acceptResult.acceptedQuote.agentSignedIntent.intent.nonce).toBe("7");
    expect(mockClient.settlementNonceCalls).toBe(1);

    // After failure, nonce allocator should have been reset.
    // Next requestQuote + acceptQuote should re-read from chain.
    const quoteResult2 = await taker.requestQuote({
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sellAmount: "100",
      minBuyAmount: "200",
      peerOwner: makerAccount.address,
    });

    const acceptResult2 = await taker.acceptQuote({ quoteResult: quoteResult2 });

    // Should have re-read the chain nonce (2 total reads now)
    expect(mockClient.settlementNonceCalls).toBe(2);
    // Re-reads same value (7n) since chain didn't advance (trade failed)
    expect(acceptResult2.acceptedQuote.agentSignedIntent.intent.nonce).toBe("7");
  });

  it("requestQuote propagates error when quote expires", async () => {
    const harness = createMockAgentSdkHarness({
      relayerQuoteFactory: makeFirmQuote,
      statusProgression: (quote) => ({
        state: "expired",
        quoteId: quote.firmQuote.quoteId,
        requestId: quote.request.requestId,
        updatedAt: quote.request.createdAt + 1,
      }),
    });
    harnesses.push(harness);
    const taker = createTestTaker(harness, createMockPublicClient());

    await expect(
      taker.requestQuote({
        sellToken: SELL_TOKEN,
        buyToken: BUY_TOKEN,
        sellAmount: "100",
        minBuyAmount: "200",
        peerOwner: makerAccount.address,
        timeoutMs: 1000,
      }),
    ).rejects.toBeInstanceOf(AgentSdkPollingTimeoutError);
  });
});
