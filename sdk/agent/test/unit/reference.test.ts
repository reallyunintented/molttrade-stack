import { describe, expect, it } from "vitest";

import {
  buildMarketReferenceKey,
  evaluateMarketReference,
  MarketReferenceRequestSchema,
  MarketReferenceSnapshotSchema,
  StaticMarketReferenceProvider,
} from "../../src/index.js";

describe("market reference contract", () => {
  it("parses request and snapshot schemas", () => {
    const request = MarketReferenceRequestSchema.parse({
      chainId: 8453,
      sellToken: "0x1111111111111111111111111111111111111111",
      buyToken: "0x2222222222222222222222222222222222222222",
      sellAmount: "100000000",
      venue: "marketplace",
      maxAgeSeconds: 300,
    });
    const snapshot = MarketReferenceSnapshotSchema.parse({
      source: "static:file",
      sellToken: request.sellToken,
      buyToken: request.buyToken,
      referencePrice: "0.996",
      observedAt: 1_800_000_000,
      routeQuote: {
        sellAmount: "100000000",
        expectedBuyAmount: "99600000000000000000",
      },
    });

    expect(request.venue).toBe("marketplace");
    expect(snapshot.referencePrice).toBe("0.996");
  });

  it("resolves static references by normalized pair key", async () => {
    const provider = new StaticMarketReferenceProvider({
      [buildMarketReferenceKey(
        8453,
        "0x1111111111111111111111111111111111111111",
        "0x2222222222222222222222222222222222222222",
      )]: {
        source: "static:file",
        referencePrice: "0.996",
        observedAt: 1_800_000_000,
        routeQuote: {
          sellAmount: "100000000",
          expectedBuyAmount: "99600000000000000000",
        },
      },
    });

    const exact = await provider.getReference({
      chainId: 8453,
      sellToken: "0x1111111111111111111111111111111111111111",
      buyToken: "0x2222222222222222222222222222222222222222",
      sellAmount: "100000000",
      venue: "rfq",
    });
    const differentSize = await provider.getReference({
      chainId: 8453,
      sellToken: "0x1111111111111111111111111111111111111111",
      buyToken: "0x2222222222222222222222222222222222222222",
      sellAmount: "200000000",
      venue: "rfq",
    });

    expect(exact?.routeQuote?.expectedBuyAmount).toBe("99600000000000000000");
    expect(differentSize?.referencePrice).toBe("0.996");
    expect(differentSize?.routeQuote).toBeUndefined();
  });

  it("evaluates staleness and deviation", () => {
    const evaluation = evaluateMarketReference({
      snapshot: {
        source: "static:file",
        sellToken: "0x1111111111111111111111111111111111111111",
        buyToken: "0x2222222222222222222222222222222222222222",
        referencePrice: "0.996",
        observedAt: 1_800_000_000,
      },
      proposedSellAmount: "100000000",
      proposedBuyAmount: "90000000000000000000",
      sellDecimals: 6,
      buyDecimals: 18,
      now: 1_800_000_400,
      maxAgeSeconds: 300,
    });

    expect(evaluation.stale).toBe(true);
    expect(Math.round(evaluation.deviationBps ?? 0)).toBe(964);
    expect(evaluation.proposedPrice).toBe("0.9");
  });
});
