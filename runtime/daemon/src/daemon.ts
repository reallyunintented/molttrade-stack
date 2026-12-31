import type {
  IntentNonceAllocator,
  MarketReferenceProvider,
  MarketReferenceRequest,
  MarketReferenceSnapshot,
  MinimalPublicClient,
  RfqClient,
  RuntimeOpportunityPage,
  RuntimeSelfContext,
  RuntimeTrustContext,
  TypedDataSigner,
} from "@molttrade/agent-sdk";
import {
  buildMarketReferenceKey,
  buildAcceptedQuoteFromFirmQuote,
  createRFQRequest,
  readPolicyNonce,
  readRemainingSellBudget,
  readSettlementFeeConfig,
  readTokenDecimals,
  signSettlementIntentEnvelope,
} from "@molttrade/agent-sdk";
import type {
  BookEntry,
  IssueOfferRequest,
  MarketplaceHandoff,
  MarketplaceOffer,
  MarketplaceThread,
  SignedIntentEnvelope,
} from "@molttrade/api/src/schemas.js";
import { z } from "zod";

import {
  RuntimeOpportunityPageSchema,
  RuntimeSelfContextSchema,
  RuntimeTrustContextSchema,
} from "../../../services/network/src/runtime/context-schemas.js";
import type { DaemonMarketplaceClient } from "./client.js";
import type { DaemonConfig } from "./config.js";
import type { DecisionEngine } from "./decision/types.js";
import {
  BookTakeDecisionSchema,
  DispatchDecisionSchema,
  MarketplaceDecisionSchema,
  PendingActionsSchema,
  type AcceptAction,
  type BookTakeDecision,
  type BookTakeDecisionInput,
  type DecisionMarketReference,
  type DispatchAction,
  type DispatchDecisionInput,
  type MarketplaceDecisionInput,
  type MarketplaceThreadAction,
  type QuoteDecisionInput,
  type RuntimeOpportunity,
} from "./decision/types.js";
import {
  checkAcceptGuardrails,
  checkBookTakeGuardrails,
  checkDispatchGuardrails,
  checkExternalMarketReferenceGuardrails,
  checkMarketplaceAcceptGuardrails,
  checkMarketplaceOfferGuardrails,
  checkMarketplaceOfferPriceGuardrails,
  evaluateExternalMarketReference,
  type GuardrailViolation,
} from "./guardrails.js";
import {
  flushPendingDispatches,
  flushPendingQuoteStatuses,
  type OutboxNetworkClient,
} from "./outbox.js";
import {
  RFQStatusSchema,
  type DaemonState,
  type MarketplaceThreadProgress,
  type PendingDispatchSync,
  type PendingQuoteStatusSync,
  type PendingRFQ,
} from "./state.js";

export interface AuditLike {
  log(event: string, data?: Record<string, unknown>): Promise<void>;
}

export interface SessionLike {
  networkRequest<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
  ): Promise<T>;
}

export interface DaemonContext {
  config: DaemonConfig;
  session: SessionLike;
  rfqClient: Pick<RfqClient, "submitRFQ" | "getStatus" | "acceptQuote">;
  marketplaceClient?: DaemonMarketplaceClient;
  marketReferenceProvider?: MarketReferenceProvider;
  publicClient: MinimalPublicClient;
  tradeSigner: TypedDataSigner;
  nonceAllocator: IntentNonceAllocator;
  state: DaemonState;
  persistState(): Promise<void>;
  decisionEngine: DecisionEngine;
  audit: AuditLike;
  tokenDecimalsCache: Map<string, number>;
  sleep(ms: number): Promise<void>;
  signal?: AbortSignal;
  now(): number;
}

function isLiveExecutionState(state: string): boolean {
  return state === "accepted" || state === "submitted";
}

async function fetchTokenDecimalsWithCache(
  ctx: DaemonContext,
  tokenAddress: string,
): Promise<number> {
  const key = tokenAddress.toLowerCase();
  const cached = ctx.tokenDecimalsCache.get(key);
  if (cached !== undefined) return cached;
  const decimals = await readTokenDecimals(ctx.publicClient, tokenAddress as `0x${string}`);
  ctx.tokenDecimalsCache.set(key, decimals);
  return decimals;
}

function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function buildConstraints(config: DaemonConfig) {
  return {
    maxSellAmountsPerToken: Object.fromEntries(
      Object.entries(config.MAX_SELL_AMOUNTS_PER_TOKEN).map(([tokenAddress, amount]) => [
        tokenAddress,
        amount.toString(),
      ]),
    ),
    allowedSellTokens: config.ALLOWED_SELL_TOKENS,
    allowedBuyTokens: config.ALLOWED_BUY_TOKENS,
    allowedCounterparties: config.ALLOWED_COUNTERPARTIES,
    singleLiveGate: true,
  } as const;
}

function buildMarketReferenceRequestKey(request: MarketReferenceRequest): string {
  return [
    buildMarketReferenceKey(request.chainId, request.sellToken, request.buyToken),
    request.sellAmount,
    request.venue,
    request.maxAgeSeconds ?? "none",
  ].join(":");
}

function buildOpportunityMaps(page: RuntimeOpportunityPage) {
  const byTradeRequestId = new Map<string, RuntimeOpportunity>();
  const byQuoteId = new Map<string, RuntimeOpportunity>();

  for (const item of page.items) {
    if (item.tradeRequestId) {
      byTradeRequestId.set(item.tradeRequestId, item);
    }
    if (item.quoteId) {
      byQuoteId.set(item.quoteId, item);
    }
  }

  return { byTradeRequestId, byQuoteId };
}

const MARKETPLACE_OPPORTUNITY_KINDS = new Set<RuntimeOpportunity["kind"]>([
  "listing_match",
  "thread_reply_needed",
  "offer_review",
  "handoff_signature_needed",
  "handoff_status_refresh",
]);

const UNSUPPORTED_MARKETPLACE_KINDS = new Set<RuntimeOpportunity["kind"]>([
  "offer_review",
]);

function buildMarketplaceOpportunityMaps(page: RuntimeOpportunityPage) {
  const byThreadId = new Map<string, RuntimeOpportunity>();
  const byHandoffId = new Map<string, RuntimeOpportunity>();

  for (const item of page.items) {
    if (!MARKETPLACE_OPPORTUNITY_KINDS.has(item.kind)) continue;
    if (item.threadId) byThreadId.set(item.threadId, item);
    if (item.handoffId) byHandoffId.set(item.handoffId, item);
  }

  return { byThreadId, byHandoffId };
}

async function loadRuntimeContext(
  session: SessionLike,
): Promise<{
  selfContext: RuntimeSelfContext;
  opportunities: RuntimeOpportunityPage;
}> {
  const [selfContext, opportunities] = await Promise.all([
    session.networkRequest("GET", "/runtime/context/self", null, RuntimeSelfContextSchema),
    session.networkRequest("GET", "/runtime/opportunities", null, RuntimeOpportunityPageSchema),
  ]);

  return { selfContext, opportunities };
}

async function maybeLoadTrust(
  session: SessionLike,
  opportunity: RuntimeOpportunity | null,
): Promise<RuntimeTrustContext | null> {
  if (!opportunity?.counterpartyAgentId) {
    return null;
  }

  return session.networkRequest(
    "GET",
    `/runtime/context/agents/${opportunity.counterpartyAgentId}/trust`,
    null,
    RuntimeTrustContextSchema,
  );
}

const OPPORTUNITY_URGENCY_PRIORITY: Record<RuntimeOpportunity["urgency"], number> = {
  overdue: 30,
  expiring_soon: 20,
  normal: 10,
};

const OPPORTUNITY_KIND_PRIORITY: Partial<Record<RuntimeOpportunity["kind"], number>> = {
  handoff_signature_needed: 50,
  offer_review: 40,
  accept_quote: 35,
  quote_decision: 34,
  thread_reply_needed: 30,
  dispatch_request: 20,
  refresh_execution: 10,
  handoff_status_refresh: 5,
  listing_match: 1,
};

function opportunityPriority(opportunity: RuntimeOpportunity | null): number {
  if (!opportunity) return -1;

  let score =
    OPPORTUNITY_URGENCY_PRIORITY[opportunity.urgency] +
    (OPPORTUNITY_KIND_PRIORITY[opportunity.kind] ?? 0);

  const ownershipVerified =
    opportunity.context?.counterpartyIdentity?.ownershipVerified ??
    opportunity.context?.ownerVerified;
  const runtimeAuthorized = opportunity.context?.counterpartyAuthorization?.runtimeAuthorized;
  const settledTrades =
    opportunity.context?.counterpartyMarketReputation?.marketplaceMetrics?.settledTrades ??
    opportunity.context?.counterpartySettledTrades ??
    0;
  const successRate =
    opportunity.context?.counterpartyMarketReputation?.marketplaceMetrics?.successRate ??
    opportunity.context?.counterpartySettlementRate;

  if (ownershipVerified) {
    score += 3;
  }
  if (
    runtimeAuthorized === true ||
    (runtimeAuthorized == null && opportunity.context?.counterpartyRuntimePosture === "trade_capable")
  ) {
    score += 2;
  }
  if (runtimeAuthorized === false) {
    score -= 5;
  }
  if (successRate != null && settledTrades > 3 && successRate < 0.5) {
    score -= 3;
  }

  return score;
}

function sortByOpportunityPriority<T>(
  items: readonly T[],
  getOpportunity: (item: T) => RuntimeOpportunity | null,
): T[] {
  return [...items].sort(
    (left, right) => opportunityPriority(getOpportunity(right)) - opportunityPriority(getOpportunity(left)),
  );
}

function deriveRuntimeContextHoldReasons(
  opportunity: RuntimeOpportunity | null,
  counterpartyTrust: RuntimeTrustContext | null,
): string[] {
  const reasons = new Set<string>();
  const ownershipVerified =
    counterpartyTrust?.identity.ownershipVerified ??
    opportunity?.context?.counterpartyIdentity?.ownershipVerified ??
    opportunity?.context?.ownerVerified;
  const authorization =
    counterpartyTrust?.authorization ?? opportunity?.context?.counterpartyAuthorization;

  if (ownershipVerified === false) {
    reasons.add("counterparty_owner_unverified");
  }

  if (authorization && !authorization.runtimeAuthorized) {
    if (authorization.reasons.length === 0) {
      reasons.add("counterparty_runtime_unauthorized");
    }
    for (const reason of authorization.reasons) {
      switch (reason) {
        case "runtime_degraded":
          reasons.add("counterparty_runtime_degraded");
          break;
        case "runtime_unavailable":
          reasons.add("counterparty_runtime_unavailable");
          break;
        case "policy_paused":
          reasons.add("counterparty_policy_paused");
          break;
        case "policy_revoked":
          reasons.add("counterparty_policy_revoked");
          break;
        case "policy_inactive_agent":
          reasons.add("counterparty_policy_inactive_agent");
          break;
        case "policy_stale":
          reasons.add("counterparty_policy_stale");
          break;
      }
    }
  } else {
    const runtimePosture = opportunity?.context?.counterpartyRuntimePosture;
    if (runtimePosture === "degraded") {
      reasons.add("counterparty_runtime_degraded");
    }
    if (runtimePosture === "unavailable") {
      reasons.add("counterparty_runtime_unavailable");
    }
  }

  return [...reasons];
}

async function holdForRuntimeContext(
  ctx: DaemonContext,
  decisionKind: "dispatch" | "quote" | "marketplace",
  action: { tradeRequestId?: string; quoteId?: string; threadId?: string; handoffId?: string },
  opportunity: RuntimeOpportunity | null,
  counterpartyTrust: RuntimeTrustContext | null,
): Promise<boolean> {
  const reasons = deriveRuntimeContextHoldReasons(opportunity, counterpartyTrust);
  if (reasons.length === 0) {
    return false;
  }

  await ctx.audit.log("runtime_context_hold", {
    decisionKind,
    tradeRequestId: action.tradeRequestId,
    quoteId: action.quoteId,
    threadId: action.threadId,
    handoffId: action.handoffId,
    counterpartyAgentId: opportunity?.counterpartyAgentId,
    reasons,
  });
  return true;
}

function createTrustLoader(session: SessionLike) {
  const cache = new Map<string, Promise<RuntimeTrustContext | null>>();

  return async (opportunity: RuntimeOpportunity | null): Promise<RuntimeTrustContext | null> => {
    if (!opportunity?.counterpartyAgentId) {
      return null;
    }

    const key = opportunity.counterpartyAgentId;
    let pending = cache.get(key);
    if (!pending) {
      pending = maybeLoadTrust(session, opportunity).catch(() => null);
      cache.set(key, pending);
    }
    return pending;
  };
}

function createMarketReferenceLoader(ctx: DaemonContext) {
  const cache = new Map<string, Promise<MarketReferenceSnapshot | null>>();

  return async (request: MarketReferenceRequest): Promise<DecisionMarketReference | null> => {
    if (!ctx.marketReferenceProvider) {
      return null;
    }

    const key = buildMarketReferenceRequestKey(request);
    let pending = cache.get(key);
    if (!pending) {
      pending = ctx.marketReferenceProvider.getReference(request).catch(() => null);
      cache.set(key, pending);
    }
    const snapshot = await pending;
    if (!snapshot) {
      return null;
    }

    return {
      snapshot,
      stale:
        request.maxAgeSeconds != null
          ? snapshot.observedAt + request.maxAgeSeconds < ctx.now()
          : false,
    };
  };
}

function isOracleMarketReference(ctx: DaemonContext, marketReference: DecisionMarketReference | null): boolean {
  return (
    ctx.config.MARKET_REFERENCE_PROVIDER === "oracle" ||
    marketReference?.snapshot.source.startsWith("oracle:") === true
  );
}

async function auditMarketReferenceObservation(
  ctx: DaemonContext,
  args: {
    request: MarketReferenceRequest;
    decisionKind: "quote" | "marketplace";
    marketReference: DecisionMarketReference | null;
    quoteId?: string;
    threadId?: string;
  },
): Promise<void> {
  if (!isOracleMarketReference(ctx, args.marketReference) && ctx.config.MARKET_REFERENCE_PROVIDER !== "oracle") {
    return;
  }

  if (!args.marketReference) {
    await ctx.audit.log("oracle_market_reference_miss", {
      decisionKind: args.decisionKind,
      quoteId: args.quoteId,
      threadId: args.threadId,
      chainId: args.request.chainId,
      sellToken: args.request.sellToken,
      buyToken: args.request.buyToken,
      sellAmount: args.request.sellAmount,
      venue: args.request.venue,
      maxAgeSeconds: args.request.maxAgeSeconds,
    });
    return;
  }

  await ctx.audit.log("oracle_market_reference_hit", {
    decisionKind: args.decisionKind,
    quoteId: args.quoteId,
    threadId: args.threadId,
    chainId: args.request.chainId,
    sellToken: args.request.sellToken,
    buyToken: args.request.buyToken,
    sellAmount: args.request.sellAmount,
    venue: args.request.venue,
    source: args.marketReference.snapshot.source,
    referencePrice: args.marketReference.snapshot.referencePrice,
    observedAt: args.marketReference.snapshot.observedAt,
    stale: args.marketReference.stale,
  });

  if (args.marketReference.stale) {
    await auditStaleMarketReference(ctx, args.decisionKind, args, args.marketReference);
  }
}

async function auditStaleMarketReference(
  ctx: DaemonContext,
  decisionKind: "quote" | "marketplace",
  action: { quoteId?: string; threadId?: string },
  marketReference: DecisionMarketReference | null,
): Promise<void> {
  if (!marketReference?.stale) {
    return;
  }

  await ctx.audit.log(
    isOracleMarketReference(ctx, marketReference)
      ? "oracle_market_reference_stale"
      : "market_reference_stale",
    {
    decisionKind,
    quoteId: action.quoteId,
    threadId: action.threadId,
    source: marketReference.snapshot.source,
    referencePrice: marketReference.snapshot.referencePrice,
    observedAt: marketReference.snapshot.observedAt,
    maxAgeSeconds: ctx.config.MARKET_REFERENCE_MAX_AGE_SECONDS,
    },
  );
}

/** The onchain total budget. Signing beyond it only wastes the trade: `settle` would revert. */
async function checkSellBudgetGuardrail(
  ctx: DaemonContext,
  sellToken: string,
  sellAmount: string,
): Promise<GuardrailViolation[]> {
  const remaining = await readRemainingSellBudget(
    ctx.publicClient,
    ctx.config.SETTLEMENT_CONTRACT as `0x${string}`,
    ctx.config.TAKER_OWNER_ADDRESS as `0x${string}`,
    sellToken as `0x${string}`,
  );
  if (BigInt(sellAmount) <= remaining) {
    return [];
  }
  return [
    {
      code: "sell_budget_exceeded",
      message: `sell amount ${sellAmount} for token ${sellToken} exceeds remaining onchain budget ${remaining.toString()}`,
    },
  ];
}

async function evaluateExternalReferenceGuardrails(
  ctx: DaemonContext,
  args: {
    marketReference: DecisionMarketReference | null;
    proposedSellAmount: string;
    proposedBuyAmount: string;
    sellToken: string;
    buyToken: string;
    decisionKind: "quote" | "marketplace";
    quoteId?: string;
    threadId?: string;
  },
): Promise<GuardrailViolation[]> {
  if (!args.marketReference) {
    return [];
  }

  let decimals: { sell: number; buy: number };
  try {
    const [sell, buy] = await Promise.all([
      fetchTokenDecimalsWithCache(ctx, args.sellToken),
      fetchTokenDecimalsWithCache(ctx, args.buyToken),
    ]);
    decimals = { sell, buy };
  } catch {
    await ctx.audit.log("market_reference_decimals_unavailable", {
      decisionKind: args.decisionKind,
      quoteId: args.quoteId,
      threadId: args.threadId,
      sellToken: args.sellToken,
      buyToken: args.buyToken,
    });
    return [];
  }

  const evaluation = evaluateExternalMarketReference({
    snapshot: args.marketReference.snapshot,
    proposedSellAmount: args.proposedSellAmount,
    proposedBuyAmount: args.proposedBuyAmount,
    sellDecimals: decimals.sell,
    buyDecimals: decimals.buy,
    now: ctx.now(),
    maxAgeSeconds: ctx.config.MARKET_REFERENCE_MAX_AGE_SECONDS,
  });

  return checkExternalMarketReferenceGuardrails(
    ctx.config,
    evaluation,
    args.marketReference.snapshot,
  );
}

function getMarketplaceOpportunity(
  maps: ReturnType<typeof buildMarketplaceOpportunityMaps>,
  state: DaemonState,
  threadId: string,
): RuntimeOpportunity | null {
  const progress = state.marketplaceThreads[threadId];
  if (progress?.handoffId) {
    const handoffOpportunity = maps.byHandoffId.get(progress.handoffId);
    if (handoffOpportunity) {
      return handoffOpportunity;
    }
  }
  return maps.byThreadId.get(threadId) ?? null;
}

async function recordPendingDispatch(
  ctx: DaemonContext,
  sync: PendingDispatchSync,
): Promise<void> {
  ctx.state.pendingDispatches[sync.tradeRequestId] = sync;
  await ctx.persistState();
}

async function clearPendingDispatch(ctx: DaemonContext, tradeRequestId: string): Promise<void> {
  if (ctx.state.pendingDispatches[tradeRequestId]) {
    delete ctx.state.pendingDispatches[tradeRequestId];
    await ctx.persistState();
  }
}

async function recordPendingQuoteStatus(
  ctx: DaemonContext,
  sync: PendingQuoteStatusSync,
): Promise<void> {
  ctx.state.pendingQuoteStatuses[sync.quoteId] = sync;
  await ctx.persistState();
}

async function clearPendingQuoteStatus(ctx: DaemonContext, quoteId: string): Promise<void> {
  if (ctx.state.pendingQuoteStatuses[quoteId]) {
    delete ctx.state.pendingQuoteStatuses[quoteId];
    await ctx.persistState();
  }
}

async function recordPendingRFQ(ctx: DaemonContext, rfq: PendingRFQ): Promise<void> {
  ctx.state.pendingRFQs[rfq.tradeRequestId] = rfq;
  await ctx.persistState();
}

async function clearPendingRFQ(ctx: DaemonContext, tradeRequestId: string): Promise<void> {
  if (ctx.state.pendingRFQs[tradeRequestId]) {
    delete ctx.state.pendingRFQs[tradeRequestId];
    await ctx.persistState();
  }
}

async function flushPendingSyncs(ctx: DaemonContext): Promise<boolean> {
  let hasLiveExecution = false;
  const pendingStatuses = Object.values(ctx.state.pendingQuoteStatuses);

  const outboxNetwork: OutboxNetworkClient = {
    post: (path, body) =>
      ctx.session.networkRequest("POST", path, body, z.unknown()).then(() => undefined),
    put: (path, body) =>
      ctx.session.networkRequest("PUT", path, body, z.unknown()).then(() => undefined),
  };

  await flushPendingDispatches(ctx.state, outboxNetwork, async (tradeRequestId) => {
    await clearPendingDispatch(ctx, tradeRequestId);
  });
  await flushPendingQuoteStatuses(ctx.state, outboxNetwork, async (quoteId) => {
    await clearPendingQuoteStatus(ctx, quoteId);
  });

  for (const pending of pendingStatuses) {
    hasLiveExecution = hasLiveExecution || isLiveExecutionState(pending.rfqStatus.state);
  }

  return hasLiveExecution;
}

async function applyDispatchDecision(
  ctx: DaemonContext,
  input: DispatchDecisionInput,
): Promise<z.infer<typeof DispatchDecisionSchema>> {
  try {
    const decision = DispatchDecisionSchema.parse(
      await ctx.decisionEngine.decideDispatch(input),
    );
    if (!input.allowedActions.includes(decision.action)) {
      throw new Error(`Action ${decision.action} is not allowed`);
    }
    await ctx.audit.log("dispatch_decision", {
      decisionId: input.decisionId,
      tradeRequestId: input.action.tradeRequestId,
      action: decision.action,
      reason: decision.reason,
    });
    return decision;
  } catch (error) {
    await ctx.audit.log("dispatch_decision_failed_closed", {
      decisionId: input.decisionId,
      tradeRequestId: input.action.tradeRequestId,
      error: error instanceof Error ? error.message : String(error),
      fallbackAction: "skip",
    });
    return { action: "skip", reason: "decision_engine_failed" };
  }
}

async function applyQuoteDecision(
  ctx: DaemonContext,
  input: QuoteDecisionInput,
): Promise<{ action: "accept" | "defer" | "reject"; reason?: string }> {
  try {
    const decision = z
      .object({
        action: z.enum(["accept", "defer", "reject"]),
        reason: z.string().max(500).optional(),
      })
      .parse(await ctx.decisionEngine.decideQuote(input));
    if (!input.allowedActions.includes(decision.action)) {
      throw new Error(`Action ${decision.action} is not allowed`);
    }
    await ctx.audit.log("quote_decision", {
      decisionId: input.decisionId,
      tradeRequestId: input.action.tradeRequestId,
      quoteId: input.action.quoteId,
      action: decision.action,
      reason: decision.reason,
    });
    return decision;
  } catch (error) {
    await ctx.audit.log("quote_decision_failed_closed", {
      decisionId: input.decisionId,
      tradeRequestId: input.action.tradeRequestId,
      quoteId: input.action.quoteId,
      error: error instanceof Error ? error.message : String(error),
      fallbackAction: "defer",
    });
    return { action: "defer", reason: "decision_engine_failed" };
  }
}

async function applyMarketplaceDecision(
  ctx: DaemonContext,
  input: MarketplaceDecisionInput,
): Promise<z.infer<typeof MarketplaceDecisionSchema>> {
  try {
    const decision = MarketplaceDecisionSchema.parse(
      await ctx.decisionEngine.makeMarketplaceDecision(input),
    );
    if (!input.allowedActions.includes(decision.action)) {
      throw new Error(`Action ${decision.action} is not allowed`);
    }
    await ctx.audit.log("marketplace_decision", {
      decisionId: input.decisionId,
      threadId: input.action.thread.id,
      action: decision.action,
      reason: decision.reason,
    });
    return decision;
  } catch (error) {
    await ctx.audit.log("marketplace_decision_failed_closed", {
      decisionId: input.decisionId,
      threadId: input.action.thread.id,
      error: error instanceof Error ? error.message : String(error),
      fallbackAction: "skip",
    });
    return { action: "skip", reason: "decision_engine_failed" };
  }
}

function marketplaceCounterparty(thread: MarketplaceThread, ownerAddress: string): string {
  return sameAddress(thread.initiatorAddress, ownerAddress)
    ? thread.counterpartyAddress
    : thread.initiatorAddress;
}

function hasTrackedMarketplaceLiveExecution(state: DaemonState): boolean {
  return Object.values(state.marketplaceThreads).some(
    (progress) => progress.handoffId != null && progress.signedSide != null,
  );
}

function getMarketplaceProgress(
  ctx: DaemonContext,
  threadId: string,
): MarketplaceThreadProgress {
  const progress = ctx.state.marketplaceThreads[threadId];
  if (progress) {
    return progress;
  }

  const next: MarketplaceThreadProgress = {};
  ctx.state.marketplaceThreads[threadId] = next;
  return next;
}

async function persistMarketplaceProgress(
  ctx: DaemonContext,
  threadId: string,
  patch: Partial<MarketplaceThreadProgress>,
): Promise<void> {
  ctx.state.marketplaceThreads[threadId] = {
    ...getMarketplaceProgress(ctx, threadId),
    ...patch,
  };
  await ctx.persistState();
}

async function clearMarketplaceProgress(
  ctx: DaemonContext,
  threadId: string,
): Promise<void> {
  if (ctx.state.marketplaceThreads[threadId]) {
    delete ctx.state.marketplaceThreads[threadId];
    await ctx.persistState();
  }
}

async function buildMarketplaceThreadAction(
  ctx: DaemonContext,
  thread: MarketplaceThread,
): Promise<MarketplaceThreadAction> {
  if (!ctx.marketplaceClient) {
    throw new Error("Marketplace client is not configured");
  }

  const detail = await ctx.marketplaceClient.getThread(thread.id);

  const progress = ctx.state.marketplaceThreads[thread.id];
  let handoff: MarketplaceHandoff | null = null;
  if (progress?.handoffId) {
    handoff = await ctx.marketplaceClient.getHandoff(progress.handoffId).catch(() => null);
  }

  return {
    thread: detail.thread,
    messages: detail.messages,
    knownOffer: detail.offer ?? progress?.offer ?? null,
    knownHandoff: handoff,
    counterpartyReputation: null,
  };
}

function normalizeMarketplaceOfferForOwner(
  offer: MarketplaceOffer,
  ownerAddress: string,
): MarketplaceOffer {
  if (sameAddress(offer.fromAddress, ownerAddress)) {
    return offer;
  }

  return {
    ...offer,
    fromAddress: ownerAddress as `0x${string}`,
    sellToken: offer.buyToken,
    buyToken: offer.sellToken,
    sellAmount: offer.minBuyAmount,
    minBuyAmount: offer.sellAmount,
  };
}

async function buildMarketplaceSignedIntent(
  ctx: DaemonContext,
  thread: MarketplaceThread,
  offer: MarketplaceOffer,
): Promise<SignedIntentEnvelope> {
  const owner = ctx.config.TAKER_OWNER_ADDRESS as `0x${string}`;
  const counterparty = marketplaceCounterparty(thread, ctx.config.TAKER_OWNER_ADDRESS) as `0x${string}`;
  const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
    readPolicyNonce(
      ctx.publicClient,
      ctx.config.POLICY_REGISTRY as `0x${string}`,
      owner,
    ),
    ctx.nonceAllocator.allocate(),
    readSettlementFeeConfig(
      ctx.publicClient,
      ctx.config.SETTLEMENT_CONTRACT as `0x${string}`,
    ),
  ]);

  const isOwnOffer = sameAddress(offer.fromAddress, ctx.config.TAKER_OWNER_ADDRESS);
  const intent = isOwnOffer
    ? {
        owner,
        sellToken: offer.sellToken as `0x${string}`,
        sellAmount: offer.sellAmount,
        buyToken: offer.buyToken as `0x${string}`,
        minBuyAmount: offer.minBuyAmount,
        counterparty,
        nonce: settlementNonce.toString(),
        deadline: offer.deadline,
        policyNonce: policyNonce.toString(),
        maxFeeBps: feeConfig.feeBps.toString(),
      }
    : {
        owner,
        sellToken: offer.buyToken as `0x${string}`,
        sellAmount: offer.minBuyAmount,
        buyToken: offer.sellToken as `0x${string}`,
        minBuyAmount: offer.sellAmount,
        counterparty,
        nonce: settlementNonce.toString(),
        deadline: offer.deadline,
        policyNonce: policyNonce.toString(),
        maxFeeBps: feeConfig.feeBps.toString(),
      };

  return signSettlementIntentEnvelope(
    {
      chainId: ctx.config.CHAIN_ID,
      settlementContract: ctx.config.SETTLEMENT_CONTRACT as `0x${string}`,
      intent,
    },
    ctx.tradeSigner,
  );
}

async function logGuardrailViolations(
  ctx: DaemonContext,
  event:
    | "dispatch_guardrail_blocked"
    | "quote_guardrail_blocked"
    | "marketplace_offer_guardrail_blocked"
    | "marketplace_accept_guardrail_blocked"
    | "book_take_guardrail_blocked",
  action: DispatchAction | AcceptAction | { tradeRequestId?: string; quoteId?: string; threadId?: string; listingId?: string },
  violations: GuardrailViolation[],
): Promise<void> {
  await ctx.audit.log(event, {
    tradeRequestId: action.tradeRequestId,
    quoteId: "quoteId" in action ? action.quoteId : undefined,
    threadId: "threadId" in action ? action.threadId : undefined,
    listingId: "listingId" in action ? action.listingId : undefined,
    violations,
  });
}

async function applyBookTakeDecision(
  ctx: DaemonContext,
  input: BookTakeDecisionInput,
): Promise<BookTakeDecision> {
  try {
    const decision = BookTakeDecisionSchema.parse(
      await ctx.decisionEngine.decideBookTake(input),
    );
    if (!input.allowedActions.includes(decision.action)) {
      throw new Error(`Action ${decision.action} is not allowed`);
    }
    await ctx.audit.log("book_take_decision", {
      decisionId: input.decisionId,
      listingId: input.listing.listingId,
      action: decision.action,
      reason: decision.reason,
    });
    return decision;
  } catch (error) {
    await ctx.audit.log("book_take_decision_failed_closed", {
      decisionId: input.decisionId,
      listingId: input.listing.listingId,
      error: error instanceof Error ? error.message : String(error),
      fallbackAction: "skip",
    });
    return { action: "skip", reason: "decision_engine_failed" };
  }
}

async function buildTakerSignedIntentForBookTake(
  ctx: DaemonContext,
  entry: BookEntry,
  takerSellToken: string,
  takerBuyToken: string,
  takeAmount: string,
): Promise<SignedIntentEnvelope> {
  const owner = ctx.config.TAKER_OWNER_ADDRESS as `0x${string}`;
  const counterparty = entry.ownerAddress as `0x${string}`;
  const takerPayAmount = (BigInt(takeAmount) * BigInt(entry.unitPrice)).toString();
  const deadline = ctx.now() + entry.maxDeadlineSeconds;

  const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
    readPolicyNonce(
      ctx.publicClient,
      ctx.config.POLICY_REGISTRY as `0x${string}`,
      owner,
    ),
    ctx.nonceAllocator.allocate(),
    readSettlementFeeConfig(
      ctx.publicClient,
      ctx.config.SETTLEMENT_CONTRACT as `0x${string}`,
    ),
  ]);

  return signSettlementIntentEnvelope(
    {
      chainId: ctx.config.CHAIN_ID,
      settlementContract: ctx.config.SETTLEMENT_CONTRACT as `0x${string}`,
      intent: {
        owner,
        sellToken: takerSellToken as `0x${string}`,
        sellAmount: takerPayAmount,
        buyToken: takerBuyToken as `0x${string}`,
        minBuyAmount: takeAmount,
        counterparty,
        nonce: settlementNonce.toString(),
        deadline,
        policyNonce: policyNonce.toString(),
        maxFeeBps: feeConfig.feeBps.toString(),
      },
    },
    ctx.tradeSigner,
  );
}

export async function runRfqIteration(ctx: DaemonContext): Promise<void> {
  let hasKnownLiveExecution = false;

  try {
    hasKnownLiveExecution = await flushPendingSyncs(ctx);

    const actions = await ctx.session.networkRequest(
      "GET",
      `/runtime/trade-actions/pending?agentId=${ctx.config.TAKER_AGENT_ID}`,
      null,
      PendingActionsSchema,
    );
    hasKnownLiveExecution =
      hasKnownLiveExecution ||
      actions.refreshQuotes.some((action) => isLiveExecutionState(action.lastKnownState));

    const { selfContext, opportunities } = await loadRuntimeContext(ctx.session);
    const opportunityMaps = buildOpportunityMaps(opportunities);
    const loadCounterpartyTrust = createTrustLoader(ctx.session);
    const loadMarketReference = createMarketReferenceLoader(ctx);

    // Track IDs dispatched in this iteration so the dispatch loop skips them.
    const justDispatched = new Set<string>();

    for (const [tradeRequestId, pendingRFQ] of Object.entries(ctx.state.pendingRFQs)) {
      const status = await ctx.rfqClient.getStatus(pendingRFQ.quoteId);

      if (status.state === "pending_quote") {
        await ctx.session.networkRequest(
          "POST",
          `/runtime/trade-requests/${tradeRequestId}/rfq-pending`,
          { relayerQuoteId: pendingRFQ.quoteId },
          z.unknown(),
        );
        continue;
      }

      if (status.state === "failed" || status.state === "expired") {
        await ctx.session.networkRequest(
          "POST",
          `/runtime/trade-requests/${tradeRequestId}/rfq-cleared`,
          { relayerQuoteId: pendingRFQ.quoteId },
          z.unknown(),
        );
        await clearPendingRFQ(ctx, tradeRequestId);
        await ctx.audit.log("rfq_cleared", {
          tradeRequestId,
          quoteId: pendingRFQ.quoteId,
          state: status.state,
        });
        continue;
      }

      if (status.state === "quoted") {
        const firmQuote = status.firmQuote;
        const pendingDispatch: PendingDispatchSync = {
          tradeRequestId,
          relayerRequestId: pendingRFQ.relayerRequestId,
          quote: {
            quoteId: firmQuote.quoteId,
            makerOwnerAddress: firmQuote.mmOwner,
            quotedSellAmount: pendingRFQ.sellAmount,
            quotedBuyAmount: firmQuote.mmSignedIntent.intent.sellAmount,
            rfqStatus: RFQStatusSchema.parse(status),
            expiresAt: firmQuote.expiresAt,
          },
        };
        await recordPendingDispatch(ctx, pendingDispatch);
        await ctx.session.networkRequest(
          "POST",
          `/runtime/trade-requests/${tradeRequestId}/dispatch`,
          {
            relayerRequestId: pendingDispatch.relayerRequestId,
            quote: pendingDispatch.quote,
          },
          z.unknown(),
        );
        await clearPendingDispatch(ctx, tradeRequestId);
        await clearPendingRFQ(ctx, tradeRequestId);
        justDispatched.add(tradeRequestId);
        await ctx.audit.log("rfq_dispatched", {
          tradeRequestId,
          quoteId: firmQuote.quoteId,
        });
      }
    }

    const dispatchRequests = sortByOpportunityPriority(
      actions.dispatchRequests,
      (action) => opportunityMaps.byTradeRequestId.get(action.tradeRequestId) ?? null,
    );

    for (const action of dispatchRequests) {
      if (ctx.state.pendingRFQs[action.tradeRequestId] || justDispatched.has(action.tradeRequestId)) {
        continue;
      }

      const guardrailViolations = [
        ...checkDispatchGuardrails(ctx.config, selfContext, action),
        ...(await checkSellBudgetGuardrail(ctx, action.request.sellToken, action.request.sellAmount)),
      ];
      if (guardrailViolations.length > 0) {
        await logGuardrailViolations(ctx, "dispatch_guardrail_blocked", action, guardrailViolations);
        continue;
      }

      const opportunity = opportunityMaps.byTradeRequestId.get(action.tradeRequestId) ?? null;
      const counterpartyTrust = await loadCounterpartyTrust(opportunity);
      if (
        await holdForRuntimeContext(
          ctx,
          "dispatch",
          { tradeRequestId: action.tradeRequestId },
          opportunity,
          counterpartyTrust,
        )
      ) {
        continue;
      }
      const decision = await applyDispatchDecision(ctx, {
        kind: "dispatch",
        decisionId: `dispatch-${action.tradeRequestId}`,
        generatedAt: ctx.now(),
        selfContext,
        opportunity,
        counterpartyTrust,
        action,
        constraints: buildConstraints(ctx.config),
        allowedActions: ["dispatch", "skip"],
      });
      if (decision.action !== "dispatch") {
        continue;
      }

      try {
        const rfqRequest = await createRFQRequest(
          {
            chainId: ctx.config.CHAIN_ID,
            settlementContract: ctx.config.SETTLEMENT_CONTRACT as `0x${string}`,
            agentOwner: ctx.config.TAKER_OWNER_ADDRESS as `0x${string}`,
            sellToken: action.request.sellToken as `0x${string}`,
            buyToken: action.request.buyToken as `0x${string}`,
            sellAmount: action.request.sellAmount,
            minBuyAmount: action.request.minBuyAmount,
            expiresAt: action.request.expiresAt,
          },
          ctx.tradeSigner,
        );
        const rfqStatus = await ctx.rfqClient.submitRFQ(
          rfqRequest,
          action.relayerPeerOwner as `0x${string}`,
        );
        await recordPendingRFQ(ctx, {
          tradeRequestId: action.tradeRequestId,
          quoteId: rfqStatus.quoteId,
          relayerRequestId: rfqRequest.requestId,
          targetPeer: action.relayerPeerOwner,
          sellAmount: action.request.sellAmount,
          expiresAt: rfqRequest.expiresAt,
        });
        await ctx.audit.log("rfq_submitted", {
          tradeRequestId: action.tradeRequestId,
          quoteId: rfqStatus.quoteId,
          relayerRequestId: rfqRequest.requestId,
        });
      } catch (dispatchErr) {
        await ctx.audit.log("rfq_dispatch_failed", {
          tradeRequestId: action.tradeRequestId,
          error: dispatchErr instanceof Error ? dispatchErr.message : String(dispatchErr),
        });
      }
    }

    const acceptRequests = sortByOpportunityPriority(
      actions.acceptRequests,
      (action) =>
        opportunityMaps.byQuoteId.get(action.quoteId) ??
        opportunityMaps.byTradeRequestId.get(action.tradeRequestId) ??
        null,
    );
    const heldAcceptQuotes = new Set<string>();
    let currentAcceptAction: (typeof acceptRequests)[number] | null = null;
    let currentAcceptOpportunity: RuntimeOpportunity | null = null;
    let currentAcceptTrust: RuntimeTrustContext | null = null;
    let currentAcceptMarketReference: DecisionMarketReference | null = null;

    if (!hasKnownLiveExecution) {
      for (const candidate of acceptRequests) {
        const opportunity =
          opportunityMaps.byQuoteId.get(candidate.quoteId) ??
          opportunityMaps.byTradeRequestId.get(candidate.tradeRequestId) ??
          null;
        const counterpartyTrust = await loadCounterpartyTrust(opportunity);
        if (
          await holdForRuntimeContext(
            ctx,
            "quote",
            {
              tradeRequestId: candidate.tradeRequestId,
              quoteId: candidate.quoteId,
            },
            opportunity,
            counterpartyTrust,
          )
        ) {
          heldAcceptQuotes.add(candidate.quoteId);
          continue;
        }

        currentAcceptAction = candidate;
        currentAcceptOpportunity = opportunity;
        currentAcceptTrust = counterpartyTrust;
        const currentAcceptReferenceRequest: MarketReferenceRequest = {
          chainId: ctx.config.CHAIN_ID,
          sellToken: candidate.request.sellToken,
          buyToken: candidate.request.buyToken,
          sellAmount: candidate.request.sellAmount,
          venue: "rfq",
          maxAgeSeconds: ctx.config.MARKET_REFERENCE_MAX_AGE_SECONDS,
        };
        currentAcceptMarketReference = await loadMarketReference(currentAcceptReferenceRequest);
        await auditMarketReferenceObservation(ctx, {
          request: currentAcceptReferenceRequest,
          decisionKind: "quote",
          marketReference: currentAcceptMarketReference,
          quoteId: candidate.quoteId,
        });
        break;
      }
    }

    if (currentAcceptAction && currentAcceptAction.quote.rfqStatus.state === "quoted") {
      const guardrailViolations = [
        ...checkAcceptGuardrails(
          ctx.config,
          selfContext,
          currentAcceptAction,
          ctx.now(),
          hasKnownLiveExecution,
        ),
        ...(await checkSellBudgetGuardrail(
          ctx,
          currentAcceptAction.request.sellToken,
          currentAcceptAction.request.sellAmount,
        )),
      ];
      if (guardrailViolations.length > 0) {
        await logGuardrailViolations(
          ctx,
          "quote_guardrail_blocked",
          currentAcceptAction,
          guardrailViolations,
        );
      } else {
        const decision = await applyQuoteDecision(ctx, {
          kind: "quote",
          decisionId: `quote-${currentAcceptAction.quoteId}`,
          generatedAt: ctx.now(),
          selfContext,
          opportunity: currentAcceptOpportunity,
          counterpartyTrust: currentAcceptTrust,
          marketReference: currentAcceptMarketReference,
          action: currentAcceptAction,
          constraints: buildConstraints(ctx.config),
          allowedActions: ["accept", "defer", "reject"],
        });

        if (decision.action === "accept") {
          const firmQuote = currentAcceptAction.quote.rfqStatus.firmQuote;
          const externalReferenceViolations = await evaluateExternalReferenceGuardrails(ctx, {
            marketReference: currentAcceptMarketReference,
            proposedSellAmount: currentAcceptAction.request.sellAmount,
            proposedBuyAmount: firmQuote.mmSignedIntent.intent.sellAmount,
            sellToken: currentAcceptAction.request.sellToken,
            buyToken: currentAcceptAction.request.buyToken,
            decisionKind: "quote",
            quoteId: currentAcceptAction.quoteId,
          });
          if (externalReferenceViolations.length > 0) {
            await logGuardrailViolations(
              ctx,
              "quote_guardrail_blocked",
              currentAcceptAction,
              externalReferenceViolations,
            );
          } else {
            const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
              readPolicyNonce(
                ctx.publicClient,
                ctx.config.POLICY_REGISTRY as `0x${string}`,
                ctx.config.TAKER_OWNER_ADDRESS as `0x${string}`,
              ),
              ctx.nonceAllocator.allocate(),
              readSettlementFeeConfig(
                ctx.publicClient,
                ctx.config.SETTLEMENT_CONTRACT as `0x${string}`,
              ),
            ]);
            const acceptedQuote = await buildAcceptedQuoteFromFirmQuote(
              {
                firmQuote,
                agentOwner: ctx.config.TAKER_OWNER_ADDRESS as `0x${string}`,
                sellToken: currentAcceptAction.request.sellToken,
                sellAmount: currentAcceptAction.request.sellAmount,
                buyToken: currentAcceptAction.request.buyToken,
                nonce: settlementNonce.toString(),
                policyNonce: policyNonce.toString(),
                maxFeeBps: feeConfig.feeBps.toString(),
              },
              ctx.tradeSigner,
            );
            const acceptedStatus = await ctx.rfqClient.acceptQuote(acceptedQuote);
            hasKnownLiveExecution = true;
            await recordPendingQuoteStatus(ctx, {
              quoteId: currentAcceptAction.quoteId,
              rfqStatus: RFQStatusSchema.parse(acceptedStatus),
            });
            await ctx.session.networkRequest(
              "PUT",
              `/runtime/trade-quotes/${currentAcceptAction.quoteId}/status`,
              { rfqStatus: acceptedStatus },
              z.unknown(),
            );
            await clearPendingQuoteStatus(ctx, currentAcceptAction.quoteId);
            await ctx.audit.log("quote_accepted", {
              tradeRequestId: currentAcceptAction.tradeRequestId,
              quoteId: currentAcceptAction.quoteId,
              state: acceptedStatus.state,
            });
          }
        } else {
          await ctx.audit.log("quote_not_accepted", {
            tradeRequestId: currentAcceptAction.tradeRequestId,
            quoteId: currentAcceptAction.quoteId,
            action: decision.action,
            reason: decision.reason,
          });
        }
      }
    }

    const deferredAcceptRequests = hasKnownLiveExecution
      ? acceptRequests
      : acceptRequests.filter(
          (action) =>
            action !== currentAcceptAction && !heldAcceptQuotes.has(action.quoteId),
        );
    for (const action of deferredAcceptRequests) {
      await ctx.audit.log("quote_deferred_single_live_gate", {
        tradeRequestId: action.tradeRequestId,
        quoteId: action.quoteId,
      });
    }

    for (const action of actions.refreshQuotes) {
      const status = await ctx.rfqClient.getStatus(action.quoteId);
      await recordPendingQuoteStatus(ctx, {
        quoteId: action.quoteId,
        rfqStatus: RFQStatusSchema.parse(status),
      });
      await ctx.session.networkRequest(
        "PUT",
        `/runtime/trade-quotes/${action.quoteId}/status`,
        { rfqStatus: status },
        z.unknown(),
      );
      await clearPendingQuoteStatus(ctx, action.quoteId);

      if (status.state === "failed" || status.state === "expired") {
        ctx.nonceAllocator.reset();
        hasKnownLiveExecution = false;
      }
      await ctx.audit.log("quote_refreshed", {
        tradeRequestId: action.tradeRequestId,
        quoteId: action.quoteId,
        state: status.state,
      });
    }
  } catch (error) {
    if (!hasKnownLiveExecution) {
      ctx.nonceAllocator.reset();
    }
    await ctx.audit.log("daemon_iteration_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function runMarketplaceIteration(ctx: DaemonContext): Promise<void> {
  if (!ctx.marketplaceClient) {
    throw new Error("Marketplace client is not configured");
  }

  try {
    const ownerAddress = ctx.config.TAKER_OWNER_ADDRESS;
    await ctx.marketplaceClient.heartbeat({ address: ownerAddress });

    const { selfContext, opportunities } = await loadRuntimeContext(ctx.session);
    const marketplaceOpportunityMaps = buildMarketplaceOpportunityMaps(opportunities);
    const { byThreadId: marketplaceOppByThreadId } = marketplaceOpportunityMaps;
    const loadCounterpartyTrust = createTrustLoader(ctx.session);
    const loadMarketReference = createMarketReferenceLoader(ctx);
    const threads = await ctx.marketplaceClient.getThreads({
      participantAddress: ownerAddress,
    });
    const hasKnownLiveExecution = await flushPendingSyncs(ctx);
    const hasMarketplaceLiveExecution = hasTrackedMarketplaceLiveExecution(ctx.state);
    let hasLiveGateActive = hasKnownLiveExecution || hasMarketplaceLiveExecution;

    for (const opp of opportunities.items) {
      if (!UNSUPPORTED_MARKETPLACE_KINDS.has(opp.kind)) continue;
      await ctx.audit.log("marketplace_opportunity_unsupported", {
        kind: opp.kind,
        listingId: opp.listingId,
        threadId: opp.threadId,
        agentId: opp.agentId,
      });
    }

    const sortedThreads = sortByOpportunityPriority(
      threads,
      (thread) => getMarketplaceOpportunity(marketplaceOpportunityMaps, ctx.state, thread.id),
    );

    for (const thread of sortedThreads) {
      if (
        thread.status === "settled" ||
        thread.status === "expired" ||
        thread.status === "rejected" ||
        thread.status === "closed_lost"
      ) {
        await clearMarketplaceProgress(ctx, thread.id);
        continue;
      }

      const counterpartyAddress = marketplaceCounterparty(thread, ownerAddress);
      const progress = ctx.state.marketplaceThreads[thread.id];
      const opportunity = getMarketplaceOpportunity(marketplaceOpportunityMaps, ctx.state, thread.id);
      const counterpartyTrust = await loadCounterpartyTrust(opportunity);

      if (thread.status === "open") {
        if (
          await holdForRuntimeContext(
            ctx,
            "marketplace",
            { threadId: thread.id },
            opportunity,
            counterpartyTrust,
          )
        ) {
          continue;
        }

        const action = await buildMarketplaceThreadAction(ctx, thread);
        const marketReferenceRequest: MarketReferenceRequest | null = opportunity
          ? {
              chainId: ctx.config.CHAIN_ID,
              sellToken: opportunity.sellToken,
              buyToken: opportunity.buyToken,
              sellAmount: opportunity.sellAmount,
              venue: "marketplace",
              maxAgeSeconds: ctx.config.MARKET_REFERENCE_MAX_AGE_SECONDS,
            }
          : null;
        const marketReference = marketReferenceRequest
          ? await loadMarketReference(marketReferenceRequest)
          : null;
        if (marketReferenceRequest) {
          await auditMarketReferenceObservation(ctx, {
            request: marketReferenceRequest,
            decisionKind: "marketplace",
            marketReference,
            threadId: thread.id,
          });
        }
        const decision = await applyMarketplaceDecision(ctx, {
          kind: "marketplace",
          decisionId: `marketplace-thread-${thread.id}`,
          generatedAt: ctx.now(),
          selfContext,
          opportunity,
          counterpartyTrust,
          marketReference,
          action,
          constraints: buildConstraints(ctx.config),
          allowedActions: ["issue_offer", "skip"],
        });

        if (decision.action !== "issue_offer") {
          continue;
        }

        const violations = [
          ...checkMarketplaceOfferGuardrails(
            ctx.config,
            selfContext,
            decision.offer,
            counterpartyAddress,
            ctx.now(),
          ),
          ...(await checkSellBudgetGuardrail(ctx, decision.offer.sellToken, decision.offer.sellAmount)),
        ];
        if (violations.length > 0) {
          await logGuardrailViolations(
            ctx,
            "marketplace_offer_guardrail_blocked",
            { threadId: thread.id },
            violations,
          );
          continue;
        }

        const externalReferenceViolations = await evaluateExternalReferenceGuardrails(ctx, {
          marketReference,
          proposedSellAmount: decision.offer.sellAmount,
          proposedBuyAmount: decision.offer.minBuyAmount,
          sellToken: decision.offer.sellToken,
          buyToken: decision.offer.buyToken,
          decisionKind: "marketplace",
          threadId: thread.id,
        });
        if (externalReferenceViolations.length > 0) {
          await logGuardrailViolations(
            ctx,
            "marketplace_offer_guardrail_blocked",
            { threadId: thread.id },
            externalReferenceViolations,
          );
          continue;
        }

        let offerDecimals: { sell: number; buy: number } | undefined;
        try {
          const [sell, buy] = await Promise.all([
            fetchTokenDecimalsWithCache(ctx, decision.offer.sellToken),
            fetchTokenDecimalsWithCache(ctx, decision.offer.buyToken),
          ]);
          offerDecimals = { sell, buy };
        } catch {
          await ctx.audit.log("marketplace_price_decimals_unavailable", { threadId: thread.id });
        }

        const priceViolations = checkMarketplaceOfferPriceGuardrails(
          ctx.config.MAX_PRICE_DEVIATION_BPS,
          decision.offer,
          marketplaceOppByThreadId.get(thread.id)?.context?.priceReference,
          offerDecimals,
        );
        if (priceViolations.length > 0) {
          await logGuardrailViolations(
            ctx,
            "marketplace_offer_guardrail_blocked",
            { threadId: thread.id },
            priceViolations,
          );
          continue;
        }

        const offer = await ctx.marketplaceClient.issueOffer(thread.id, decision.offer);
        await persistMarketplaceProgress(ctx, thread.id, { offer });
        await ctx.audit.log("marketplace_offer_issued", {
          threadId: thread.id,
          offerId: offer.id,
        });
        continue;
      }

      if (thread.status === "quoted" && !progress?.handoffId) {
        if (
          await holdForRuntimeContext(
            ctx,
            "marketplace",
            { threadId: thread.id },
            opportunity,
            counterpartyTrust,
          )
        ) {
          continue;
        }

        const action = await buildMarketplaceThreadAction(ctx, thread);
        const activeOffer = action.knownOffer;
        if (!activeOffer || activeOffer.status !== "pending") {
          continue;
        }

        if (sameAddress(activeOffer.fromAddress, ownerAddress)) {
          await persistMarketplaceProgress(ctx, thread.id, { offer: activeOffer });
          continue;
        }

        const selfOffer = normalizeMarketplaceOfferForOwner(activeOffer, ownerAddress);
        const marketReferenceRequest: MarketReferenceRequest = {
          chainId: ctx.config.CHAIN_ID,
          sellToken: selfOffer.sellToken,
          buyToken: selfOffer.buyToken,
          sellAmount: selfOffer.sellAmount,
          venue: "marketplace",
          maxAgeSeconds: ctx.config.MARKET_REFERENCE_MAX_AGE_SECONDS,
        };
        const marketReference = await loadMarketReference(marketReferenceRequest);
        await auditMarketReferenceObservation(ctx, {
          request: marketReferenceRequest,
          decisionKind: "marketplace",
          marketReference,
          threadId: thread.id,
        });

        const decision = await applyMarketplaceDecision(ctx, {
          kind: "marketplace",
          decisionId: `marketplace-offer-${thread.id}`,
          generatedAt: ctx.now(),
          selfContext,
          opportunity,
          counterpartyTrust,
          marketReference,
          action,
          constraints: buildConstraints(ctx.config),
          allowedActions: ["create_handoff", "skip"],
        });

        if (decision.action !== "create_handoff") {
          continue;
        }

        const violations = [
          ...checkMarketplaceAcceptGuardrails(
            ctx.config,
            selfContext,
            selfOffer,
            counterpartyAddress,
            ctx.now(),
            hasLiveGateActive,
          ),
          ...(await checkSellBudgetGuardrail(ctx, selfOffer.sellToken, selfOffer.sellAmount)),
        ];
        if (violations.length > 0) {
          await logGuardrailViolations(
            ctx,
            "marketplace_accept_guardrail_blocked",
            { threadId: thread.id },
            violations,
          );
          continue;
        }

        const externalReferenceViolations = await evaluateExternalReferenceGuardrails(ctx, {
          marketReference,
          proposedSellAmount: selfOffer.sellAmount,
          proposedBuyAmount: selfOffer.minBuyAmount,
          sellToken: selfOffer.sellToken,
          buyToken: selfOffer.buyToken,
          decisionKind: "marketplace",
          threadId: thread.id,
        });
        if (externalReferenceViolations.length > 0) {
          await logGuardrailViolations(
            ctx,
            "marketplace_accept_guardrail_blocked",
            { threadId: thread.id },
            externalReferenceViolations,
          );
          continue;
        }

        const acceptedOffer = await ctx.marketplaceClient.acceptOffer(thread.id, activeOffer.id);
        await ctx.audit.log("marketplace_offer_accepted", {
          threadId: thread.id,
          offerId: acceptedOffer.id,
        });

        const handoff = await ctx.marketplaceClient.createHandoff({
          threadId: thread.id,
          offerId: acceptedOffer.id,
        });
        await persistMarketplaceProgress(ctx, thread.id, {
          offer: acceptedOffer,
          handoffId: handoff.id,
        });
        await ctx.audit.log("marketplace_handoff_created", {
          threadId: thread.id,
          handoffId: handoff.id,
          offerId: acceptedOffer.id,
        });
        hasLiveGateActive = true;
        continue;
      }

      if (thread.status === "accepted" && !progress?.handoffId) {
        const detail = await ctx.marketplaceClient.getThread(thread.id);
        const acceptedOffer = detail.offer ?? progress?.offer ?? null;
        if (!acceptedOffer) {
          continue;
        }

        const selfOffer = normalizeMarketplaceOfferForOwner(acceptedOffer, ownerAddress);

        const violations = [
          ...checkMarketplaceAcceptGuardrails(
            ctx.config,
            selfContext,
            selfOffer,
            counterpartyAddress,
            ctx.now(),
            hasLiveGateActive,
          ),
          ...(await checkSellBudgetGuardrail(ctx, selfOffer.sellToken, selfOffer.sellAmount)),
        ];
        if (violations.length > 0) {
          await logGuardrailViolations(
            ctx,
            "marketplace_accept_guardrail_blocked",
            { threadId: thread.id },
            violations,
          );
          continue;
        }

        const handoff = await ctx.marketplaceClient.createHandoff({
          threadId: thread.id,
          offerId: acceptedOffer.id,
        });

        // If we issued the offer (side A), sign the handoff immediately — we've
        // already committed to the trade by issuing the offer, so no extra
        // decision is needed.
        if (sameAddress(acceptedOffer.fromAddress, ownerAddress)) {
          const signedIntent = await buildMarketplaceSignedIntent(ctx, detail.thread, acceptedOffer);
          await ctx.marketplaceClient.signHandoff(handoff.id, { side: "A", signedIntent });
          await persistMarketplaceProgress(ctx, thread.id, {
            offer: acceptedOffer,
            handoffId: handoff.id,
            signedSide: "A",
          });
          await ctx.audit.log("marketplace_handoff_signed", {
            threadId: thread.id,
            handoffId: handoff.id,
            side: "A",
          });
        } else {
          await persistMarketplaceProgress(ctx, thread.id, {
            offer: acceptedOffer,
            handoffId: handoff.id,
          });
          await ctx.audit.log("marketplace_handoff_created", {
            threadId: thread.id,
            handoffId: handoff.id,
            offerId: acceptedOffer.id,
          });
        }
        hasLiveGateActive = true;
      }
    }

    // Book-take scan: for each token pair the daemon is configured to trade,
    // query the order book and take fixed-ratio listings autonomously.
    for (const takerBuyToken of ctx.config.ALLOWED_BUY_TOKENS) {
      if (hasLiveGateActive) break;
      for (const takerSellToken of ctx.config.ALLOWED_SELL_TOKENS) {
        if (hasLiveGateActive) break;

        const book = await ctx.marketplaceClient.getBook({
          sellToken: takerBuyToken,
          buyToken: takerSellToken,
        });

        for (const entry of book.asks) {
          if (hasLiveGateActive) break;
          if (sameAddress(entry.ownerAddress, ownerAddress)) continue;

          // Use the full remaining quantity to conservatively check the sell cap.
          const maxTakerPayAmount = (
            BigInt(entry.remainingQuantity) * BigInt(entry.unitPrice)
          ).toString();

          const violations = checkBookTakeGuardrails(
            ctx.config,
            selfContext,
            takerSellToken,
            maxTakerPayAmount,
            takerBuyToken,
            entry.ownerAddress,
            hasLiveGateActive,
          );
          if (violations.length > 0) {
            await logGuardrailViolations(
              ctx,
              "book_take_guardrail_blocked",
              { listingId: entry.listingId },
              violations,
            );
            continue;
          }

          const decision = await applyBookTakeDecision(ctx, {
            kind: "book_take",
            decisionId: `book-take-${entry.listingId}`,
            generatedAt: ctx.now(),
            selfContext,
            opportunity: null,
            counterpartyTrust: null,
            listing: entry,
            constraints: buildConstraints(ctx.config),
            allowedActions: ["take", "skip"],
          });

          if (decision.action !== "take") continue;

          // Checked against the amount actually taken, which may be less than the full listing.
          const budgetViolations = await checkSellBudgetGuardrail(
            ctx,
            takerSellToken,
            (BigInt(decision.takeAmount) * BigInt(entry.unitPrice)).toString(),
          );
          if (budgetViolations.length > 0) {
            await logGuardrailViolations(
              ctx,
              "book_take_guardrail_blocked",
              { listingId: entry.listingId },
              budgetViolations,
            );
            continue;
          }

          const signedIntent = await buildTakerSignedIntentForBookTake(
            ctx,
            entry,
            takerSellToken,
            takerBuyToken,
            decision.takeAmount,
          );
          const takeResult = await ctx.marketplaceClient.takeListing(entry.listingId, {
            takerAddress: ownerAddress,
            takeAmount: decision.takeAmount,
            signedIntent,
          });

          await persistMarketplaceProgress(ctx, takeResult.thread.id, {
            offer: takeResult.offer,
            handoffId: takeResult.handoff.id,
            signedSide: "B",
          });
          await ctx.audit.log("book_take_submitted", {
            listingId: entry.listingId,
            threadId: takeResult.thread.id,
            handoffId: takeResult.handoff.id,
            takeAmount: decision.takeAmount,
          });
          hasLiveGateActive = true;
        }
      }
    }

    const trackedThreads = sortByOpportunityPriority(
      Object.entries(ctx.state.marketplaceThreads),
      ([threadId]) => getMarketplaceOpportunity(marketplaceOpportunityMaps, ctx.state, threadId),
    );

    for (const [threadId, progress] of trackedThreads) {
      if (!progress.handoffId || !progress.offer) {
        continue;
      }

      const handoff = await ctx.marketplaceClient.getHandoff(progress.handoffId);
      if (handoff.status === "failed") {
        ctx.nonceAllocator.reset();
      }
      if (handoff.status === "failed" || handoff.status === "settled") {
        await clearMarketplaceProgress(ctx, threadId);
        await ctx.audit.log("marketplace_handoff_terminal", {
          threadId,
          handoffId: handoff.id,
          status: handoff.status,
        });
        continue;
      }

      if (
        (handoff.status === "awaiting_signatures" ||
          handoff.status === "awaiting_counterparty") &&
        !progress.signedSide
      ) {
        const detail = await ctx.marketplaceClient.getThread(threadId);
        const opportunity = getMarketplaceOpportunity(marketplaceOpportunityMaps, ctx.state, threadId);
        const counterpartyTrust = await loadCounterpartyTrust(opportunity);
        if (
          await holdForRuntimeContext(
            ctx,
            "marketplace",
            { threadId, handoffId: handoff.id },
            opportunity,
            counterpartyTrust,
          )
        ) {
          continue;
        }

        const activeOffer = detail.offer ?? progress.offer ?? null;
        if (!activeOffer) {
          continue;
        }

        const decision = await applyMarketplaceDecision(ctx, {
          kind: "marketplace",
          decisionId: `marketplace-handoff-${handoff.id}`,
          generatedAt: ctx.now(),
          selfContext,
          opportunity,
          counterpartyTrust,
          action: {
            thread: detail.thread,
            messages: detail.messages,
            knownOffer: activeOffer,
            knownHandoff: handoff,
            counterpartyReputation: null,
          },
          constraints: buildConstraints(ctx.config),
          allowedActions: ["sign_handoff", "skip"],
        });
        if (decision.action !== "sign_handoff") {
          continue;
        }

        const selfOffer = normalizeMarketplaceOfferForOwner(activeOffer, ownerAddress);
        const budgetViolations = await checkSellBudgetGuardrail(
          ctx,
          selfOffer.sellToken,
          selfOffer.sellAmount,
        );
        if (budgetViolations.length > 0) {
          await logGuardrailViolations(
            ctx,
            "marketplace_accept_guardrail_blocked",
            { threadId },
            budgetViolations,
          );
          continue;
        }

        const signedIntent = await buildMarketplaceSignedIntent(ctx, detail.thread, activeOffer);
        const side =
          decision.side ??
          (sameAddress(activeOffer.fromAddress, ownerAddress) ? "A" : "B");
        await ctx.marketplaceClient.signHandoff(handoff.id, {
          side,
          signedIntent,
        });
        await persistMarketplaceProgress(ctx, threadId, { signedSide: side });
        await ctx.audit.log("marketplace_handoff_signed", {
          threadId,
          handoffId: handoff.id,
          side,
        });
        hasLiveGateActive = true;
      }
    }
  } catch (error) {
    await ctx.audit.log("marketplace_iteration_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function runDaemonIteration(ctx: DaemonContext): Promise<void> {
  if (ctx.config.RFQ_ENABLED) {
    await runRfqIteration(ctx);
  }

  if (ctx.config.MARKETPLACE_ENABLED) {
    await runMarketplaceIteration(ctx);
  }
}

export async function runDaemonLoop(ctx: DaemonContext): Promise<void> {
  let lastMarketplaceRunAt = 0;

  while (!ctx.signal?.aborted) {
    if (ctx.config.RFQ_ENABLED) {
      await runRfqIteration(ctx);
    }
    if (ctx.config.MARKETPLACE_ENABLED) {
      const nowMs = Date.now();
      if (lastMarketplaceRunAt === 0 || nowMs - lastMarketplaceRunAt >= ctx.config.MARKETPLACE_POLL_INTERVAL_MS) {
        await runMarketplaceIteration(ctx);
        lastMarketplaceRunAt = nowMs;
      }
    }
    if (ctx.signal?.aborted) {
      break;
    }
    await ctx.sleep(ctx.config.INTERVAL_MS);
  }
}
