import { describe, expect, it } from "vitest";

import {
  checkAcceptGuardrails,
  checkBookTakeGuardrails,
  checkDispatchGuardrails,
  checkExternalMarketReferenceGuardrails,
  checkMarketplaceAcceptGuardrails,
  checkMarketplaceOfferGuardrails,
  checkMarketplaceOfferPriceGuardrails,
  evaluateExternalMarketReference,
} from "../src/guardrails.js";
import type { DaemonConfig } from "../src/config.js";
import type { MarketReferenceSnapshot, RuntimeSelfContext } from "@molttrade/agent-sdk";
import type { AcceptAction, DispatchAction } from "../src/decision/types.js";
import type { IssueOfferRequest, MarketplaceOffer } from "@molttrade/api/src/schemas.js";

const baseConfig = {
  MAX_SELL_AMOUNTS_PER_TOKEN: {
    "0x1111111111111111111111111111111111111111": 100n,
  },
  ALLOWED_SELL_TOKENS: ["0x1111111111111111111111111111111111111111"],
  ALLOWED_BUY_TOKENS: ["0x2222222222222222222222222222222222222222"],
  ALLOWED_COUNTERPARTIES: ["0x3333333333333333333333333333333333333333"],
  MAX_EXTERNAL_PRICE_DEVIATION_BPS: 200,
} satisfies Pick<
  DaemonConfig,
  | "MAX_SELL_AMOUNTS_PER_TOKEN"
  | "ALLOWED_SELL_TOKENS"
  | "ALLOWED_BUY_TOKENS"
  | "ALLOWED_COUNTERPARTIES"
  | "MAX_EXTERNAL_PRICE_DEVIATION_BPS"
>;

const healthySelfContext: RuntimeSelfContext = {
  agentId: "00000000-0000-0000-0000-000000000001",
  runtimeInstanceId: "00000000-0000-0000-0000-000000000002",
  runtimeRole: "taker",
  runtimeHealth: "healthy",
  runtimePosture: "trade_capable",
  identity: {
    ownershipVerified: true,
    ownershipVerifiedAt: 1_800_000_000,
  },
  authorization: {
    runtimeAuthorized: true,
    state: "allow",
    reasons: [],
    policyState: "active",
    runtimeHealth: "healthy",
    runtimePosture: "trade_capable",
  },
  pendingCounts: {
    dispatchRequests: 0,
    acceptRequests: 0,
    quoteDecisions: 0,
    refreshQuotes: 0,
    threadReplies: 0,
    offerReviews: 0,
    handoffSignatures: 0,
    handoffRefreshes: 0,
  },
  recentOutcomes: {
    settled30d: 0,
    failed30d: 0,
  },
  markers: [],
};

const dispatchAction: DispatchAction = {
  tradeRequestId: "00000000-0000-0000-0000-000000000010",
  relayerPeerOwner: "0x3333333333333333333333333333333333333333",
  request: {
    requestId: "00000000-0000-0000-0000-000000000011",
    sellToken: "0x1111111111111111111111111111111111111111",
    buyToken: "0x2222222222222222222222222222222222222222",
    sellAmount: "100",
    minBuyAmount: "90",
    expiresAt: 1_900_000_000,
  },
};

const acceptAction: AcceptAction = {
  tradeRequestId: "00000000-0000-0000-0000-000000000010",
  quoteId: "00000000-0000-0000-0000-000000000012",
  request: dispatchAction.request,
  quote: {
    quoteId: "00000000-0000-0000-0000-000000000012",
    rfqStatus: {
      state: "quoted",
      quoteId: "00000000-0000-0000-0000-000000000012",
      requestId: "0x" + "a".repeat(64),
      updatedAt: 1_800_000_000,
      firmQuote: {
        quoteId: "00000000-0000-0000-0000-000000000012",
        requestId: "0x" + "a".repeat(64),
        mmOwner: "0x3333333333333333333333333333333333333333",
        mmSignedIntent: {
          chainId: 8453,
          settlementContract: "0x4444444444444444444444444444444444444444",
          intent: {
            owner: "0x3333333333333333333333333333333333333333",
            sellToken: "0x2222222222222222222222222222222222222222",
            sellAmount: "90",
            buyToken: "0x1111111111111111111111111111111111111111",
            minBuyAmount: "100",
            counterparty: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            nonce: "1",
            deadline: 1_900_000_000,
            policyNonce: "2",
            maxFeeBps: "0",
          },
          signature: "0x" + "1".repeat(130),
        },
        expiresAt: 1_900_000_000,
      },
    },
  },
};

const marketplaceOfferRequest: IssueOfferRequest = {
  fromAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  sellToken: "0x1111111111111111111111111111111111111111",
  buyToken: "0x2222222222222222222222222222222222222222",
  sellAmount: "90",
  minBuyAmount: "80",
  deadline: 1_900_000_000,
  expiresAt: 1_900_000_000,
};

const marketplaceOffer: MarketplaceOffer = {
  id: "offer-1",
  threadId: "thread-1",
  fromAddress: marketplaceOfferRequest.fromAddress,
  sellToken: marketplaceOfferRequest.sellToken,
  buyToken: marketplaceOfferRequest.buyToken,
  sellAmount: marketplaceOfferRequest.sellAmount,
  minBuyAmount: marketplaceOfferRequest.minBuyAmount,
  deadline: marketplaceOfferRequest.deadline,
  expiresAt: marketplaceOfferRequest.expiresAt,
  status: "accepted",
  createdAt: 1_800_000_000,
};

const externalSnapshot: MarketReferenceSnapshot = {
  source: "static:file",
  sellToken: marketplaceOfferRequest.sellToken,
  buyToken: marketplaceOfferRequest.buyToken,
  referencePrice: "1",
  observedAt: 1_800_000_000,
};

describe("checkDispatchGuardrails", () => {
  it("returns no violations for an allowed dispatch", () => {
    expect(checkDispatchGuardrails(baseConfig, healthySelfContext, dispatchAction)).toEqual([]);
  });

  it("blocks unhealthy runtime", () => {
    const violations = checkDispatchGuardrails(
      baseConfig,
      { ...healthySelfContext, runtimeHealth: "stale" },
      dispatchAction,
    );
    expect(violations.map((v) => v.code)).toContain("runtime_unhealthy");
  });

  it("blocks sell cap overflow", () => {
    const violations = checkDispatchGuardrails(baseConfig, healthySelfContext, {
      ...dispatchAction,
      request: { ...dispatchAction.request, sellAmount: "101" },
    });
    expect(violations.map((v) => v.code)).toContain("sell_cap_exceeded");
  });

  it("only applies the sell cap to the matching sell token", () => {
    const violations = checkDispatchGuardrails(
      {
        ...baseConfig,
        ALLOWED_SELL_TOKENS: [
          "0x1111111111111111111111111111111111111111",
          "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ],
      },
      healthySelfContext,
      {
        ...dispatchAction,
        request: {
          ...dispatchAction.request,
          sellToken: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          sellAmount: "1000",
        },
      },
    );
    expect(violations.map((v) => v.code)).not.toContain("sell_cap_exceeded");
  });

  it("blocks token and counterparty mismatches", () => {
    const violations = checkDispatchGuardrails(baseConfig, healthySelfContext, {
      ...dispatchAction,
      relayerPeerOwner: "0x9999999999999999999999999999999999999999",
      request: {
        ...dispatchAction.request,
        sellToken: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        buyToken: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      },
    });
    expect(violations.map((v) => v.code)).toEqual(
      expect.arrayContaining([
        "sell_token_not_allowed",
        "buy_token_not_allowed",
        "counterparty_not_allowed",
      ]),
    );
  });
});

describe("checkAcceptGuardrails", () => {
  it("returns no violations for an allowed accept", () => {
    expect(
      checkAcceptGuardrails(baseConfig, healthySelfContext, acceptAction, 1_800_000_100, false),
    ).toEqual([]);
  });

  it("blocks expired quotes", () => {
    const violations = checkAcceptGuardrails(
      baseConfig,
      healthySelfContext,
      acceptAction,
      1_900_000_001,
      false,
    );
    expect(violations.map((v) => v.code)).toContain("quote_expired");
  });

  it("blocks when the single-live gate is active", () => {
    const violations = checkAcceptGuardrails(
      baseConfig,
      healthySelfContext,
      acceptAction,
      1_800_000_100,
      true,
    );
    expect(violations.map((v) => v.code)).toContain("single_live_gate");
  });

  it("blocks non-allowlisted maker", () => {
    const quotedStatus = acceptAction.quote.rfqStatus;
    if (quotedStatus.state !== "quoted") {
      throw new Error("test fixture must use a quoted status");
    }
    const violations = checkAcceptGuardrails(
      baseConfig,
      healthySelfContext,
      {
        ...acceptAction,
        quote: {
          ...acceptAction.quote,
          rfqStatus: {
            ...quotedStatus,
            state: "quoted",
            firmQuote: {
              ...quotedStatus.firmQuote,
              mmOwner: "0xffffffffffffffffffffffffffffffffffffffff",
            },
          },
        },
      },
      1_800_000_100,
      false,
    );
    expect(violations.map((v) => v.code)).toContain("counterparty_not_allowed");
  });
});

describe("checkMarketplaceOfferGuardrails", () => {
  it("returns no violations for an allowed marketplace offer", () => {
    expect(
      checkMarketplaceOfferGuardrails(
        baseConfig,
        healthySelfContext,
        marketplaceOfferRequest,
        "0x3333333333333333333333333333333333333333",
        1_800_000_100,
      ),
    ).toEqual([]);
  });

  it("blocks expired marketplace offers", () => {
    const violations = checkMarketplaceOfferGuardrails(
      baseConfig,
      healthySelfContext,
      { ...marketplaceOfferRequest, expiresAt: 1_800_000_050 },
      "0x3333333333333333333333333333333333333333",
      1_800_000_100,
    );
    expect(violations.map((v) => v.code)).toContain("quote_expired");
  });
});

describe("checkMarketplaceAcceptGuardrails", () => {
  it("returns no violations for an allowed marketplace acceptance", () => {
    expect(
      checkMarketplaceAcceptGuardrails(
        baseConfig,
        healthySelfContext,
        marketplaceOffer,
        "0x3333333333333333333333333333333333333333",
        1_800_000_100,
        false,
      ),
    ).toEqual([]);
  });

  it("blocks when a live execution already exists", () => {
    const violations = checkMarketplaceAcceptGuardrails(
      baseConfig,
      healthySelfContext,
      marketplaceOffer,
      "0x3333333333333333333333333333333333333333",
      1_800_000_100,
      true,
    );
    expect(violations.map((v) => v.code)).toContain("single_live_gate");
  });
});

// marketplaceOfferRequest: sellAmount="90", minBuyAmount="80" → implied ratio ≈ 0.8889 (same-decimal)
const fixedRatioRef = { referenceSource: "listing:fixed_ratio", referencePrice: "1.0" };
const sameDecimals = { sell: 18, buy: 18 };

describe("checkMarketplaceOfferPriceGuardrails", () => {
  it("returns no violations when maxDeviationBps is undefined", () => {
    expect(
      checkMarketplaceOfferPriceGuardrails(undefined, marketplaceOfferRequest, fixedRatioRef, sameDecimals),
    ).toEqual([]);
  });

  it("returns no violations when priceReference is undefined", () => {
    expect(
      checkMarketplaceOfferPriceGuardrails(500, marketplaceOfferRequest, undefined, sameDecimals),
    ).toEqual([]);
  });

  it("returns no violations when decimals are unavailable", () => {
    expect(
      checkMarketplaceOfferPriceGuardrails(500, marketplaceOfferRequest, fixedRatioRef, undefined),
    ).toEqual([]);
  });

  it("returns no violations when referenceSource is not listing:fixed_ratio", () => {
    expect(
      checkMarketplaceOfferPriceGuardrails(
        500,
        marketplaceOfferRequest,
        { referenceSource: "oracle:coingecko", referencePrice: "1.0" },
        sameDecimals,
      ),
    ).toEqual([]);
  });

  it("returns no violations when offer is within threshold (same decimals)", () => {
    // implied ratio = 80/90 ≈ 0.8889, deviation from 0.9 ref ≈ 124 bps
    const closeRef = { referenceSource: "listing:fixed_ratio", referencePrice: "0.9" };
    expect(
      checkMarketplaceOfferPriceGuardrails(200, marketplaceOfferRequest, closeRef, sameDecimals),
    ).toEqual([]);
  });

  it("returns price_deviation_exceeded when offer exceeds threshold (same decimals)", () => {
    // implied ratio ≈ 0.8889 vs reference 1.0 → deviation ≈ 1111 bps, threshold 500
    const violations = checkMarketplaceOfferPriceGuardrails(
      500,
      marketplaceOfferRequest,
      fixedRatioRef,
      sameDecimals,
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe("price_deviation_exceeded");
  });

  it("violation message includes implied ratio and reference", () => {
    const violations = checkMarketplaceOfferPriceGuardrails(
      500,
      marketplaceOfferRequest,
      fixedRatioRef,
      sameDecimals,
    );
    expect(violations[0]?.message).toContain("1");    // reference ratio
    expect(violations[0]?.message).toContain("500");  // max bps
    expect(violations[0]?.message).toContain("bps");
  });

  it("correctly normalizes USDC(6)/DAI(18) cross-decimal pair", () => {
    // 1 USDC = 1_000_000 base units (6 dec)
    // 1.05 DAI = 1_050_000_000_000_000_000 base units (18 dec)
    // Economic ratio = 1.05 DAI per USDC → should be within 50 bps of reference "1.05"
    const crossOffer = {
      ...marketplaceOfferRequest,
      sellAmount: "1000000",                    // 1 USDC
      minBuyAmount: "1050000000000000000",       // 1.05 DAI
    };
    const ref = { referenceSource: "listing:fixed_ratio", referencePrice: "1.05" };
    expect(
      checkMarketplaceOfferPriceGuardrails(50, crossOffer, ref, { sell: 6, buy: 18 }),
    ).toEqual([]);
  });

  it("USDC(6)/DAI(18): detects deviation after decimal normalization", () => {
    // 1 USDC (1_000_000) → only 0.90 DAI (900_000_000_000_000_000), ref is 1.05
    // deviation = |0.9 - 1.05| / 1.05 * 10000 ≈ 1429 bps → exceeds 500
    const crossOffer = {
      ...marketplaceOfferRequest,
      sellAmount: "1000000",
      minBuyAmount: "900000000000000000",
    };
    const ref = { referenceSource: "listing:fixed_ratio", referencePrice: "1.05" };
    const violations = checkMarketplaceOfferPriceGuardrails(
      500,
      crossOffer,
      ref,
      { sell: 6, buy: 18 },
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe("price_deviation_exceeded");
  });

  it("ETH(18)/USDC(6): correctly normalizes large decimal gap", () => {
    // 1 ETH (10^18 base) → 3500 USDC (3_500_000_000 base units, 6 dec)
    // Economic ratio = 3500 USDC per ETH, reference "3500"
    const ethOffer = {
      ...marketplaceOfferRequest,
      sellAmount: "1000000000000000000",   // 1 ETH
      minBuyAmount: "3500000000",           // 3500 USDC
    };
    const ref = { referenceSource: "listing:fixed_ratio", referencePrice: "3500" };
    expect(
      checkMarketplaceOfferPriceGuardrails(10, ethOffer, ref, { sell: 18, buy: 6 }),
    ).toEqual([]);
  });
});

describe("external market reference guardrails", () => {
  it("evaluates stale references without blocking by default", () => {
    const evaluation = evaluateExternalMarketReference({
      snapshot: externalSnapshot,
      proposedSellAmount: "90",
      proposedBuyAmount: "80",
      sellDecimals: 18,
      buyDecimals: 18,
      now: 1_800_000_400,
      maxAgeSeconds: 300,
    });

    expect(evaluation?.stale).toBe(true);
    expect(
      checkExternalMarketReferenceGuardrails(baseConfig, evaluation, externalSnapshot),
    ).toEqual([]);
  });

  it("blocks when a fresh external reference exceeds the configured deviation", () => {
    const evaluation = evaluateExternalMarketReference({
      snapshot: externalSnapshot,
      proposedSellAmount: "90",
      proposedBuyAmount: "80",
      sellDecimals: 18,
      buyDecimals: 18,
      now: 1_800_000_100,
      maxAgeSeconds: 300,
    });

    const violations = checkExternalMarketReferenceGuardrails(
      baseConfig,
      evaluation,
      externalSnapshot,
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.code).toBe("external_price_deviation_exceeded");
  });
});

describe("checkBookTakeGuardrails", () => {
  // takerSellToken = listing.buyToken = "0x1111..." (daemon sells this, i.e. pays buyToken)
  // takerBuyToken  = listing.sellToken = "0x2222..." (daemon buys this, i.e. receives sellToken)
  const takerSellToken = "0x1111111111111111111111111111111111111111";
  const takerBuyToken = "0x2222222222222222222222222222222222222222";
  const takerSellAmount = "80";
  const counterparty = "0x3333333333333333333333333333333333333333";

  it("returns no violations when all constraints are satisfied", () => {
    const violations = checkBookTakeGuardrails(
      baseConfig,
      healthySelfContext,
      takerSellToken,
      takerSellAmount,
      takerBuyToken,
      counterparty,
      false,
    );
    expect(violations).toEqual([]);
  });

  it("blocks when single live gate is active", () => {
    const violations = checkBookTakeGuardrails(
      baseConfig,
      healthySelfContext,
      takerSellToken,
      takerSellAmount,
      takerBuyToken,
      counterparty,
      true,
    );
    expect(violations.map((v) => v.code)).toContain("single_live_gate");
  });

  it("blocks when sell cap is exceeded", () => {
    const violations = checkBookTakeGuardrails(
      baseConfig,
      healthySelfContext,
      takerSellToken,
      "200",  // cap is 100
      takerBuyToken,
      counterparty,
      false,
    );
    expect(violations.map((v) => v.code)).toContain("sell_cap_exceeded");
  });

  it("blocks when sell token not allowed", () => {
    const violations = checkBookTakeGuardrails(
      baseConfig,
      healthySelfContext,
      "0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead",
      takerSellAmount,
      takerBuyToken,
      counterparty,
      false,
    );
    expect(violations.map((v) => v.code)).toContain("sell_token_not_allowed");
  });

  it("blocks when buy token not allowed", () => {
    const violations = checkBookTakeGuardrails(
      baseConfig,
      healthySelfContext,
      takerSellToken,
      takerSellAmount,
      "0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead",
      counterparty,
      false,
    );
    expect(violations.map((v) => v.code)).toContain("buy_token_not_allowed");
  });

  it("blocks when counterparty not allowed", () => {
    const violations = checkBookTakeGuardrails(
      baseConfig,
      healthySelfContext,
      takerSellToken,
      takerSellAmount,
      takerBuyToken,
      "0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead",
      false,
    );
    expect(violations.map((v) => v.code)).toContain("counterparty_not_allowed");
  });

  it("blocks when runtime is unhealthy", () => {
    const unhealthyContext = {
      ...healthySelfContext,
      runtimeHealth: "stale" as const,
      runtimePosture: "degraded" as const,
    };
    const violations = checkBookTakeGuardrails(
      baseConfig,
      unhealthyContext,
      takerSellToken,
      takerSellAmount,
      takerBuyToken,
      counterparty,
      false,
    );
    expect(violations.map((v) => v.code)).toContain("runtime_unhealthy");
  });
});
