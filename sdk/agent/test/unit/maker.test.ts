import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

import type { RFQRequest } from "@molttrade/api/src/schemas.js";
import { MMFirmQuoteSchema } from "@molttrade/api/src/schemas.js";

import type { MinimalPublicClient } from "../../src/chain/reads.js";
import type { MakerHandlerConfig } from "../../src/maker/handler.js";
import { buildMakerQuote, handleMakerRFQRequest } from "../../src/maker/handler.js";
import { QuoteReservationManager } from "../../src/maker/nonce.js";
import type { BoundedQuoteDecision, BoundedQuoteStrategy } from "../../src/maker/strategy.js";
import { createRFQRequest } from "../../src/rfq/builders.js";
import { createViemAccountSigner } from "../../src/signers.js";

const CHAIN_ID = 8453;
const SETTLEMENT_CONTRACT = "0x1000000000000000000000000000000000000001" as `0x${string}`;
const POLICY_REGISTRY = "0x2000000000000000000000000000000000000002" as `0x${string}`;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

const PLENTY = 10n ** 30n;

const makerAccount = privateKeyToAccount(
  "0x1000000000000000000000000000000000000000000000000000000000000001",
);
const agentAccount = privateKeyToAccount(
  "0x2000000000000000000000000000000000000000000000000000000000000002",
);

const FUTURE = Math.floor(Date.now() / 1000) + 3600;

const mockClient: MinimalPublicClient = {
  readContract: async (args: unknown) => {
    const a = args as { functionName: string };
    if (a.functionName === "feeRecipient") {
      return ZERO_ADDRESS;
    }
    if (a.functionName === "remainingSellBudget") return PLENTY;
    return 0n;
  },
};

const acceptAll: BoundedQuoteStrategy = (request: RFQRequest) => ({
  sellAmount: BigInt(request.minBuyAmount),
  minBuyAmount: BigInt(request.sellAmount),
  deadline: FUTURE,
});

function makeConfig(overrides: Partial<MakerHandlerConfig> = {}): MakerHandlerConfig {
  return {
    owner: makerAccount.address,
    signer: createViemAccountSigner(makerAccount),
    chainId: CHAIN_ID,
    settlementContract: SETTLEMENT_CONTRACT,
    policyRegistry: POLICY_REGISTRY,
    publicClient: mockClient,
    nonceManager: new QuoteReservationManager(mockClient, SETTLEMENT_CONTRACT, makerAccount.address),
    quoteStrategy: acceptAll,
    ...overrides,
  };
}

async function validRequest(): Promise<RFQRequest> {
  return createRFQRequest(
    {
      chainId: CHAIN_ID,
      settlementContract: SETTLEMENT_CONTRACT,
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
}

function postRequest(body: unknown): Request {
  return new Request("https://maker.local/mm/rfq", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("handleMakerRFQRequest", () => {
  it("returns 400 for malformed request body", async () => {
    const res = await handleMakerRFQRequest(postRequest({ garbage: true }), makeConfig());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("intent_mismatch");
    expect(body.retryable).toBe(false);
  });

  it("returns 422 when chainId does not match config", async () => {
    const request = await validRequest();
    const wrongChain = { ...request, chainId: 1 };

    let reserved = false;
    const manager = new QuoteReservationManager(mockClient, SETTLEMENT_CONTRACT, makerAccount.address);
    const origReserve = manager.reserve.bind(manager);
    manager.reserve = async (deadline) => { reserved = true; return origReserve(deadline); };

    const res = await handleMakerRFQRequest(postRequest(wrongChain), makeConfig({ nonceManager: manager }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("policy_failed");
    expect(body.retryable).toBe(false);
    expect(reserved).toBe(false);
  });

  it("returns 422 when settlementContract does not match config", async () => {
    const request = await validRequest();
    const wrongContract = {
      ...request,
      settlementContract: "0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead",
    };

    let reserved = false;
    const manager = new QuoteReservationManager(mockClient, SETTLEMENT_CONTRACT, makerAccount.address);
    const origReserve = manager.reserve.bind(manager);
    manager.reserve = async (deadline) => { reserved = true; return origReserve(deadline); };

    const res = await handleMakerRFQRequest(postRequest(wrongContract), makeConfig({ nonceManager: manager }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("policy_failed");
    expect(body.retryable).toBe(false);
    expect(reserved).toBe(false);
  });

  it("returns 503 when quote strategy declines", async () => {
    const request = await validRequest();
    const res = await handleMakerRFQRequest(
      postRequest(request),
      makeConfig({ quoteStrategy: async () => null }),
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("no_maker_available");
    expect(body.retryable).toBe(true);
  });

  it("returns 200 with valid MMFirmQuote on success", async () => {
    const request = await validRequest();
    const res = await handleMakerRFQRequest(postRequest(request), makeConfig());
    expect(res.status).toBe(200);

    const body = await res.json();
    const parsed = MMFirmQuoteSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.requestId).toBe(request.requestId);
      expect(parsed.data.mmSignedIntent.intent.owner).toBe(makerAccount.address);
      expect(parsed.data.mmSignedIntent.intent.sellToken).toBe(request.buyToken);
      expect(parsed.data.mmSignedIntent.intent.buyToken).toBe(request.sellToken);
      expect(parsed.data.mmSignedIntent.intent.counterparty).toBe(request.agentOwner);
      expect(parsed.data.mmSignedIntent.intent.nonce).toBe("0");
    }
  });

  it("declines a quote over the remaining sell budget and stays free for the next one", async () => {
    let remaining = 199n; // the quote sells 200
    const reads: unknown[] = [];
    const client: MinimalPublicClient = {
      readContract: async (args: unknown) => {
        const a = args as { functionName: string; args: unknown[] };
        if (a.functionName === "feeRecipient") return ZERO_ADDRESS;
        if (a.functionName === "remainingSellBudget") {
          reads.push(a.args);
          return remaining;
        }
        return 0n;
      },
    };
    let signatures = 0;
    const signer = createViemAccountSigner(makerAccount);
    const config = makeConfig({
      publicClient: client,
      nonceManager: new QuoteReservationManager(client, SETTLEMENT_CONTRACT, makerAccount.address),
      signer: {
        ...signer,
        signTypedData: (args) => {
          signatures++;
          return signer.signTypedData(args);
        },
      },
    });
    const send = async () =>
      handleMakerRFQRequest(
        new Request("http://localhost/mm/rfq", {
          method: "POST",
          body: JSON.stringify(await validRequest()),
        }),
        config,
      );

    const declined = await send();
    expect(declined.status).toBe(503);
    expect(await declined.json()).toMatchObject({
      code: "no_maker_available",
      message: "Not enough sell budget left for this quote",
      retryable: false,
    });
    expect(signatures).toBe(0);
    // The maker sells what the taker buys.
    expect(reads[0]).toEqual([
      makerAccount.address,
      "0x6000000000000000000000000000000000000006",
    ]);

    remaining = 200n;
    expect((await send()).status).toBe(200);
  });

  it("returns 503 when quote build throws", async () => {
    const request = await validRequest();
    const throwingStrategy: BoundedQuoteStrategy = () => {
      throw new Error("strategy exploded");
    };
    const res = await handleMakerRFQRequest(
      postRequest(request),
      makeConfig({ quoteStrategy: throwingStrategy }),
    );
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("no_maker_available");
    expect(body.retryable).toBe(true);
  });

  it("returns 503 on second RFQ while first live quote is outstanding", async () => {
    const request = await validRequest();
    const config = makeConfig();

    const first = await handleMakerRFQRequest(postRequest(request), config);
    expect(first.status).toBe(200);

    // Second request on the same config (same nonceManager) — live quote already active.
    const second = await handleMakerRFQRequest(postRequest(request), config);
    expect(second.status).toBe(503);
    const body = await second.json();
    expect(body.code).toBe("no_maker_available");
    expect(body.retryable).toBe(true);
    expect(body.message).toMatch(/live quote outstanding/i);
  });

  it("reads chain nonce on second RFQ to check for settlement before rejecting", async () => {
    let chainReads = 0;
    const countingClient: MinimalPublicClient = {
      readContract: async (args: unknown) => {
        const a = args as { functionName: string };
        if (a.functionName === "nonces") chainReads++;
        if (a.functionName === "feeRecipient") return ZERO_ADDRESS;
        if (a.functionName === "remainingSellBudget") return PLENTY;
        return 0n; // nonce never advances — settlement has not happened
      },
    };
    const manager = new QuoteReservationManager(countingClient, SETTLEMENT_CONTRACT, makerAccount.address);

    const request = await validRequest();
    const config = makeConfig({ publicClient: countingClient, nonceManager: manager });

    await handleMakerRFQRequest(postRequest(request), config); // commits with nonce from chain read #1
    await handleMakerRFQRequest(postRequest(request), config); // settlement-check read #2, then rejected

    expect(chainReads).toBe(2); // second request reads chain to check if settlement cleared the nonce
  });

  it("cancels reservation on build failure and allows retry with same chain nonce", async () => {
    let chainNonce = 5n;
    let reads = 0;
    const trackingClient: MinimalPublicClient = {
      readContract: async (args: unknown) => {
        const a = args as { functionName: string };
        if (a.functionName === "nonces") { reads++; return chainNonce; }
        if (a.functionName === "feeRecipient") return ZERO_ADDRESS;
        if (a.functionName === "remainingSellBudget") return PLENTY;
        return 0n;
      },
    };

    let shouldThrow = true;
    const failOnceSigner = {
      address: makerAccount.address,
      signTypedData: async (...args: Parameters<typeof makerAccount.signTypedData>) => {
        if (shouldThrow) throw new Error("signing failed");
        return makerAccount.signTypedData(...args);
      },
    };

    const manager = new QuoteReservationManager(trackingClient, SETTLEMENT_CONTRACT, makerAccount.address);
    const config = makeConfig({ publicClient: trackingClient, nonceManager: manager, signer: failOnceSigner });

    const request = await validRequest();

    // First attempt: signing fails → cancel() should be called → reservation released.
    const first = await handleMakerRFQRequest(postRequest(request), config);
    expect(first.status).toBe(503);
    expect(reads).toBe(1); // chain read for nonce=5n

    // Second attempt: signing succeeds → same chain nonce (5n) since chain never advanced.
    shouldThrow = false;
    const second = await handleMakerRFQRequest(postRequest(request), config);
    expect(second.status).toBe(200);
    expect(reads).toBe(2); // chain re-read after cancel

    const body = await second.json();
    expect(body.mmSignedIntent.intent.nonce).toBe("5");
  });
});

describe("buildMakerQuote", () => {
  it("reads policyNonce from chain and uses pre-allocated nonce", async () => {
    let policyNonceCalls = 0;
    let settlementNonceCalls = 0;

    const trackingClient: MinimalPublicClient = {
      readContract: async (args: unknown) => {
        const a = args as { functionName: string };
        if (a.functionName === "policyNonce") { policyNonceCalls++; return 2n; }
        if (a.functionName === "nonces") { settlementNonceCalls++; return 7n; }
        if (a.functionName === "feeRecipient") return ZERO_ADDRESS;
        if (a.functionName === "remainingSellBudget") return PLENTY;
        return 0n;
      },
    };

    const request = await validRequest();
    const decision: BoundedQuoteDecision = {
      sellAmount: BigInt(request.minBuyAmount),
      minBuyAmount: BigInt(request.sellAmount),
    };
    const config = makeConfig({ publicClient: trackingClient });

    const quote = await buildMakerQuote(request, decision, 7n, FUTURE, config);
    expect(policyNonceCalls).toBe(1);
    expect(settlementNonceCalls).toBe(0); // not read from chain — passed in directly
    expect(quote.mmSignedIntent.intent.policyNonce).toBe("2");
    expect(quote.mmSignedIntent.intent.nonce).toBe("7");
  });
});
