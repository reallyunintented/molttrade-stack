import type { MarketReferenceEvaluation, MarketReferenceSnapshot } from "./types.js";

function trimTrailingZeros(value: string): string {
  return value.includes(".") ? value.replace(/\.?0+$/, "") : value;
}

function computeProposedPrice(
  proposedSellAmount: string,
  proposedBuyAmount: string,
  sellDecimals: number,
  buyDecimals: number,
): number | null {
  const SCALE = 1_000_000n;
  const sellBase = BigInt(proposedSellAmount) * (10n ** BigInt(buyDecimals));
  if (sellBase === 0n) {
    return null;
  }
  const buyScaled = BigInt(proposedBuyAmount) * (10n ** BigInt(sellDecimals)) * SCALE;
  const proposedPriceScaled = buyScaled / sellBase;
  const proposedPrice = Number(proposedPriceScaled) / Number(SCALE);
  if (!isFinite(proposedPrice) || proposedPrice <= 0) {
    return null;
  }
  return proposedPrice;
}

export function evaluateMarketReference(args: {
  snapshot: MarketReferenceSnapshot;
  proposedSellAmount: string;
  proposedBuyAmount: string;
  sellDecimals: number;
  buyDecimals: number;
  now: number;
  maxAgeSeconds?: number;
}): MarketReferenceEvaluation {
  const stale =
    args.maxAgeSeconds != null
      ? args.snapshot.observedAt + args.maxAgeSeconds < args.now
      : false;

  const referencePrice = parseFloat(args.snapshot.referencePrice);
  const proposedPrice = computeProposedPrice(
    args.proposedSellAmount,
    args.proposedBuyAmount,
    args.sellDecimals,
    args.buyDecimals,
  );

  if (!isFinite(referencePrice) || referencePrice <= 0 || proposedPrice == null) {
    return { stale };
  }

  const deviationBps = (Math.abs(proposedPrice - referencePrice) / referencePrice) * 10_000;
  return {
    stale,
    deviationBps,
    proposedPrice: trimTrailingZeros(proposedPrice.toFixed(6)),
  };
}
