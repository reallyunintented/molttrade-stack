import type { RFQRequest } from "@molttrade/api/src/schemas.js";

import { grossUpForFee, netAmountAfterFee, type SettlementFeeConfig } from "../fees.js";

export interface BoundedQuoteDecision {
  sellAmount: bigint;
  minBuyAmount?: bigint;
  /** Unix seconds. Defaults to request.expiresAt + quoteTtlSeconds if omitted. */
  deadline?: number;
}

export type BoundedQuoteStrategy = (
  request: RFQRequest,
  feeConfig: SettlementFeeConfig,
) => BoundedQuoteDecision | null | Promise<BoundedQuoteDecision | null>;

export interface BoundedQuoteStrategyOptions {
  /** Only quote if the taker's agentOwner is in this set (empty = allow all). */
  allowedCounterparties?: `0x${string}`[];
  /** Tokens the maker is willing to sell (i.e., request.buyToken). Empty = allow all. */
  allowedSellTokens?: `0x${string}`[];
  /** Tokens the maker is willing to buy (i.e., request.sellToken). Empty = allow all. */
  allowedBuyTokens?: `0x${string}`[];
  /** Refuse quotes where sellAmount would exceed this value. */
  maxSellAmount?: bigint;
  /** How many seconds after request.expiresAt the maker's intent remains valid. Default 0. */
  quoteTtlSeconds?: number;
  /**
   * Simple linear pricing: sellAmount = (request.sellAmount * priceNumerator) / priceDenominator.
   * If omitted, quotes exactly request.minBuyAmount (pass-through, no spread).
   */
  priceNumerator?: bigint;
  priceDenominator?: bigint;
}

export function createBoundedQuoteStrategy(
  options: BoundedQuoteStrategyOptions,
): BoundedQuoteStrategy {
  const allowedCounterparties = new Set(
    (options.allowedCounterparties ?? []).map((a) => a.toLowerCase()),
  );
  const allowedSellTokens = new Set(
    (options.allowedSellTokens ?? []).map((a) => a.toLowerCase()),
  );
  const allowedBuyTokens = new Set(
    (options.allowedBuyTokens ?? []).map((a) => a.toLowerCase()),
  );
  const quoteTtlSeconds = options.quoteTtlSeconds ?? 0;
  const priceNumerator = options.priceNumerator;
  const priceDenominator = options.priceDenominator ?? 1n;

  return (request, feeConfig) => {
    const feeBps = feeConfig.feeBps;
    if (
      allowedCounterparties.size > 0 &&
      !allowedCounterparties.has(request.agentOwner.toLowerCase())
    ) {
      return null;
    }
    // From the maker's perspective: maker sells request.buyToken, buys request.sellToken.
    if (
      allowedSellTokens.size > 0 &&
      !allowedSellTokens.has(request.buyToken.toLowerCase())
    ) {
      return null;
    }
    if (
      allowedBuyTokens.size > 0 &&
      !allowedBuyTokens.has(request.sellToken.toLowerCase())
    ) {
      return null;
    }

    const quotedSellAmount =
      priceNumerator == null
        ? grossUpForFee(BigInt(request.minBuyAmount), feeBps)
        : grossUpForFee((BigInt(request.sellAmount) * priceNumerator) / priceDenominator, feeBps);

    if (netAmountAfterFee(quotedSellAmount, feeBps) < BigInt(request.minBuyAmount)) {
      return null;
    }
    if (options.maxSellAmount != null && quotedSellAmount > options.maxSellAmount) {
      return null;
    }

    return {
      sellAmount: quotedSellAmount,
      minBuyAmount: netAmountAfterFee(BigInt(request.sellAmount), feeBps),
      deadline: request.expiresAt + quoteTtlSeconds,
    };
  };
}
