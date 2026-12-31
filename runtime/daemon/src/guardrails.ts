import {
  evaluateMarketReference,
  type MarketReferenceEvaluation,
  type MarketReferenceSnapshot,
  type RuntimeSelfContext,
} from "@molttrade/agent-sdk";
import type { IssueOfferRequest, MarketplaceOffer } from "@molttrade/api/src/schemas.js";

import type { DaemonConfig } from "./config.js";
import type { AcceptAction, DispatchAction } from "./decision/types.js";

export interface GuardrailViolation {
  code:
    | "sell_cap_exceeded"
    | "sell_budget_exceeded"
    | "sell_token_not_allowed"
    | "buy_token_not_allowed"
    | "counterparty_not_allowed"
    | "runtime_unhealthy"
    | "quote_expired"
    | "single_live_gate"
    | "price_deviation_exceeded"
    | "external_price_deviation_exceeded";
  message: string;
}

type GuardrailConfig = Pick<
  DaemonConfig,
  | "MAX_SELL_AMOUNTS_PER_TOKEN"
  | "ALLOWED_SELL_TOKENS"
  | "ALLOWED_BUY_TOKENS"
  | "ALLOWED_COUNTERPARTIES"
  | "MAX_EXTERNAL_PRICE_DEVIATION_BPS"
>;

function isRuntimeHealthy(selfContext: RuntimeSelfContext): boolean {
  return selfContext.runtimeHealth === "healthy" && selfContext.runtimePosture === "trade_capable";
}

function getRuntimeExecutionViolation(
  selfContext: RuntimeSelfContext,
): GuardrailViolation | null {
  if (!selfContext.identity.ownershipVerified) {
    return {
      code: "runtime_unhealthy",
      message: "runtime owner wallet is not verified",
    };
  }

  if (!selfContext.authorization.runtimeAuthorized) {
    return {
      code: "runtime_unhealthy",
      message: `runtime authorization is ${selfContext.authorization.state}`,
    };
  }

  if (!isRuntimeHealthy(selfContext)) {
    return {
      code: "runtime_unhealthy",
      message: `runtime is ${selfContext.runtimeHealth}/${selfContext.runtimePosture}`,
    };
  }

  return null;
}

function checkTokenAllowlist(
  allowed: string[],
  token: string,
  code: "sell_token_not_allowed" | "buy_token_not_allowed",
  label: "sell" | "buy",
): GuardrailViolation[] {
  if (allowed.length === 0) return [];
  if (allowed.some((candidate) => candidate.toLowerCase() === token.toLowerCase())) {
    return [];
  }
  return [
    {
      code,
      message: `${label} token ${token} is not allowed`,
    },
  ];
}

function checkCounterpartyAllowlist(
  allowed: string[],
  counterparty: string,
): GuardrailViolation[] {
  if (allowed.length === 0) return [];
  if (allowed.some((candidate) => candidate.toLowerCase() === counterparty.toLowerCase())) {
    return [];
  }
  return [
    {
      code: "counterparty_not_allowed",
      message: `counterparty ${counterparty} is not allowed`,
    },
  ];
}

function sellCapForToken(config: GuardrailConfig, sellToken: string): bigint | undefined {
  return config.MAX_SELL_AMOUNTS_PER_TOKEN[sellToken.toLowerCase()];
}

function maybePushSellCapViolation(
  violations: GuardrailViolation[],
  config: GuardrailConfig,
  sellToken: string,
  sellAmount: string,
): void {
  const configuredCap = sellCapForToken(config, sellToken);
  if (configuredCap == null || BigInt(sellAmount) <= configuredCap) {
    return;
  }

  violations.push({
    code: "sell_cap_exceeded",
    message: `sell amount ${sellAmount} for token ${sellToken} exceeds configured cap ${configuredCap.toString()}`,
  });
}

export function checkDispatchGuardrails(
  config: GuardrailConfig,
  selfContext: RuntimeSelfContext,
  action: DispatchAction,
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];

  const runtimeViolation = getRuntimeExecutionViolation(selfContext);
  if (runtimeViolation) {
    violations.push(runtimeViolation);
  }

  maybePushSellCapViolation(
    violations,
    config,
    action.request.sellToken,
    action.request.sellAmount,
  );

  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_SELL_TOKENS,
      action.request.sellToken,
      "sell_token_not_allowed",
      "sell",
    ),
  );
  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_BUY_TOKENS,
      action.request.buyToken,
      "buy_token_not_allowed",
      "buy",
    ),
  );
  violations.push(
    ...checkCounterpartyAllowlist(
      config.ALLOWED_COUNTERPARTIES,
      action.relayerPeerOwner,
    ),
  );

  return violations;
}

export function checkAcceptGuardrails(
  config: GuardrailConfig,
  selfContext: RuntimeSelfContext,
  action: AcceptAction,
  now: number,
  hasLiveExecution: boolean,
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];

  const runtimeViolation = getRuntimeExecutionViolation(selfContext);
  if (runtimeViolation) {
    violations.push(runtimeViolation);
  }

  if (hasLiveExecution) {
    violations.push({
      code: "single_live_gate",
      message: "another accepted/submitted execution is already live",
    });
  }

  const firmQuote =
    action.quote.rfqStatus.state === "quoted" ? action.quote.rfqStatus.firmQuote : null;
  const quoteExpiresAt = firmQuote?.expiresAt ?? 0;
  if (quoteExpiresAt <= now) {
    violations.push({
      code: "quote_expired",
      message: `quote expired at ${quoteExpiresAt}`,
    });
  }

  maybePushSellCapViolation(
    violations,
    config,
    action.request.sellToken,
    action.request.sellAmount,
  );

  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_SELL_TOKENS,
      action.request.sellToken,
      "sell_token_not_allowed",
      "sell",
    ),
  );
  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_BUY_TOKENS,
      action.request.buyToken,
      "buy_token_not_allowed",
      "buy",
    ),
  );

  if (firmQuote) {
    violations.push(
      ...checkCounterpartyAllowlist(config.ALLOWED_COUNTERPARTIES, firmQuote.mmOwner),
    );
  }

  return violations;
}

export function checkMarketplaceOfferGuardrails(
  config: GuardrailConfig,
  selfContext: RuntimeSelfContext,
  offer: IssueOfferRequest,
  counterpartyAddress: string,
  now: number,
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];

  const runtimeViolation = getRuntimeExecutionViolation(selfContext);
  if (runtimeViolation) {
    violations.push(runtimeViolation);
  }

  if (offer.expiresAt <= now || offer.deadline <= now) {
    violations.push({
      code: "quote_expired",
      message: `marketplace offer expires at ${Math.min(offer.expiresAt, offer.deadline)}`,
    });
  }

  maybePushSellCapViolation(violations, config, offer.sellToken, offer.sellAmount);

  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_SELL_TOKENS,
      offer.sellToken,
      "sell_token_not_allowed",
      "sell",
    ),
  );
  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_BUY_TOKENS,
      offer.buyToken,
      "buy_token_not_allowed",
      "buy",
    ),
  );
  violations.push(
    ...checkCounterpartyAllowlist(config.ALLOWED_COUNTERPARTIES, counterpartyAddress),
  );

  return violations;
}

export function checkBookTakeGuardrails(
  config: GuardrailConfig,
  selfContext: RuntimeSelfContext,
  takerSellToken: string,
  takerSellAmount: string,
  takerBuyToken: string,
  listingOwnerAddress: string,
  hasLiveGateActive: boolean,
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];

  const runtimeViolation = getRuntimeExecutionViolation(selfContext);
  if (runtimeViolation) {
    violations.push(runtimeViolation);
  }

  if (hasLiveGateActive) {
    violations.push({
      code: "single_live_gate",
      message: "another accepted/submitted execution is already live",
    });
  }

  maybePushSellCapViolation(violations, config, takerSellToken, takerSellAmount);

  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_SELL_TOKENS,
      takerSellToken,
      "sell_token_not_allowed",
      "sell",
    ),
  );
  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_BUY_TOKENS,
      takerBuyToken,
      "buy_token_not_allowed",
      "buy",
    ),
  );
  violations.push(
    ...checkCounterpartyAllowlist(config.ALLOWED_COUNTERPARTIES, listingOwnerAddress),
  );

  return violations;
}

export function checkMarketplaceOfferPriceGuardrails(
  maxDeviationBps: number | undefined,
  offer: IssueOfferRequest,
  priceReference: { referenceSource: string; referencePrice: string } | undefined,
  decimals: { sell: number; buy: number } | undefined,
): GuardrailViolation[] {
  if (maxDeviationBps == null || !priceReference) return [];
  if (priceReference.referenceSource !== "listing:fixed_ratio") return [];
  if (!decimals) return []; // decimals unavailable — skip check rather than compare raw amounts

  const refRatio = parseFloat(priceReference.referencePrice);
  if (!isFinite(refRatio) || refRatio <= 0) return [];

  // Normalize to economic ratio (token units per token unit) before comparing.
  // impliedRatio = (minBuyAmount / 10^D_buy) / (sellAmount / 10^D_sell)
  //              = (minBuyAmount × 10^D_sell) / (sellAmount × 10^D_buy)
  // Using integer arithmetic with a precision scale to avoid floating-point error.
  const SCALE = 1_000_000n;
  const sellBase = BigInt(offer.sellAmount) * (10n ** BigInt(decimals.buy));
  if (sellBase === 0n) return [];
  const buyScaled = BigInt(offer.minBuyAmount) * (10n ** BigInt(decimals.sell)) * SCALE;
  const impliedRatioScaled = buyScaled / sellBase;
  const impliedRatio = Number(impliedRatioScaled) / Number(SCALE);
  if (impliedRatio <= 0) return [];

  const deviationBps = (Math.abs(impliedRatio - refRatio) / refRatio) * 10_000;
  if (deviationBps > maxDeviationBps) {
    return [
      {
        code: "price_deviation_exceeded",
        message: `offer implied ratio ${impliedRatio.toFixed(6)} deviates ${Math.round(deviationBps)} bps from reference ${refRatio} (max ${maxDeviationBps} bps)`,
      },
    ];
  }
  return [];
}

export function evaluateExternalMarketReference(args: {
  snapshot: MarketReferenceSnapshot | null;
  proposedSellAmount: string;
  proposedBuyAmount: string;
  sellDecimals: number;
  buyDecimals: number;
  now: number;
  maxAgeSeconds?: number;
}): MarketReferenceEvaluation | null {
  if (!args.snapshot) {
    return null;
  }

  return evaluateMarketReference({
    snapshot: args.snapshot,
    proposedSellAmount: args.proposedSellAmount,
    proposedBuyAmount: args.proposedBuyAmount,
    sellDecimals: args.sellDecimals,
    buyDecimals: args.buyDecimals,
    now: args.now,
    maxAgeSeconds: args.maxAgeSeconds,
  });
}

export function checkExternalMarketReferenceGuardrails(
  config: Pick<GuardrailConfig, "MAX_EXTERNAL_PRICE_DEVIATION_BPS">,
  evaluation: MarketReferenceEvaluation | null,
  snapshot: MarketReferenceSnapshot | null,
): GuardrailViolation[] {
  if (!evaluation || !snapshot) {
    return [];
  }
  if (evaluation.stale || config.MAX_EXTERNAL_PRICE_DEVIATION_BPS == null) {
    return [];
  }
  if ((evaluation.deviationBps ?? 0) <= config.MAX_EXTERNAL_PRICE_DEVIATION_BPS) {
    return [];
  }

  return [
    {
      code: "external_price_deviation_exceeded",
      message:
        `proposed price ${evaluation.proposedPrice ?? "unknown"} deviates ` +
        `${Math.round(evaluation.deviationBps ?? 0)} bps from external reference ` +
        `${snapshot.referencePrice} from ${snapshot.source} ` +
        `(max ${config.MAX_EXTERNAL_PRICE_DEVIATION_BPS} bps)`,
    },
  ];
}

export function checkMarketplaceAcceptGuardrails(
  config: GuardrailConfig,
  selfContext: RuntimeSelfContext,
  offer: MarketplaceOffer,
  counterpartyAddress: string,
  now: number,
  hasLiveExecution: boolean,
): GuardrailViolation[] {
  const violations: GuardrailViolation[] = [];

  const runtimeViolation = getRuntimeExecutionViolation(selfContext);
  if (runtimeViolation) {
    violations.push(runtimeViolation);
  }

  if (hasLiveExecution) {
    violations.push({
      code: "single_live_gate",
      message: "another accepted/submitted execution is already live",
    });
  }

  if (offer.expiresAt <= now || offer.deadline <= now) {
    violations.push({
      code: "quote_expired",
      message: `marketplace offer expired at ${Math.min(offer.expiresAt, offer.deadline)}`,
    });
  }

  maybePushSellCapViolation(violations, config, offer.sellToken, offer.sellAmount);

  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_SELL_TOKENS,
      offer.sellToken,
      "sell_token_not_allowed",
      "sell",
    ),
  );
  violations.push(
    ...checkTokenAllowlist(
      config.ALLOWED_BUY_TOKENS,
      offer.buyToken,
      "buy_token_not_allowed",
      "buy",
    ),
  );
  violations.push(
    ...checkCounterpartyAllowlist(config.ALLOWED_COUNTERPARTIES, counterpartyAddress),
  );

  return violations;
}
