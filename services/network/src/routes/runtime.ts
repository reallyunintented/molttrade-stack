import { Hono } from "hono";
import { z } from "zod";

import {
  getAgentProfileByAgentId,
  getRuntimeDirectoryProfileByAgentId,
  listRuntimeDirectoryProfiles,
} from "../profile/repository.js";
import { requireSession, sessionFromContext } from "../middleware/auth.js";
import { UuidSchema, AddressSchema } from "../shared/primitives.js";
import type { AppDeps } from "../server.js";
import { getRuntimeInstanceById, listRuntimesByAgent } from "../db/runtime.js";
import { getAgentIdentityById } from "../db/identity.js";
import { getOwnerPolicy } from "../db/policy.js";
import { projectHealth } from "../runtime/health.js";
import {
  buildRuntimeCounterpartySummary,
  buildRuntimeDirectoryAgentSummary,
  buildRuntimeDirectoryPage,
  buildRuntimePendingCounts,
  buildRuntimeRecentOutcomesSummary,
  buildRuntimeSelfContext,
  buildRuntimeTradeHistoryDetail,
  buildRuntimeTradeHistoryPage,
  buildRuntimeTradeHistoryRecord,
  buildRuntimeTradeLifecycleTransition,
  buildRuntimeTrustContext,
  buildRuntimeTrustMarkers,
  buildRuntimeOpportunityPage,
  buildRuntimeOpportunityRecord,
  buildMarketplaceListingOpportunity,
  buildMarketplaceThreadOpportunity,
  deriveRuntimePosture,
  isRuntimeRecentlyActive,
  sortRuntimeOpportunityRecords,
  sortRuntimeTradeHistoryRecords,
} from "../runtime/context.js";
import {
  RuntimeDirectoryAgentSummarySchema,
  RuntimeCounterpartySummarySchema,
  RuntimeOpportunityLifecycleSchema,
  RuntimeSelfContextSchema,
  RuntimeTradeLifecycleTransitionKindSchema,
  RuntimeTrustContextSchema,
  type RuntimeCounterpartySummary,
  type RuntimeOutcomeCategory,
  type RuntimeOpportunityKind,
} from "../runtime/context-schemas.js";
import { RuntimeRoleSchema } from "../runtime/schemas.js";
import {
  computeRequestLifecycle,
  listPendingQuoteDecisions,
  listTradeEventsByRequestChronological,
  listTradeQuotesByRequest,
  listTradeRequestsByAgent,
  listTradeRequestsRelevantToAgent,
  type TradeFailureReasonCode,
  type TradeQuoteRecord,
  type TradeRequestRecord,
} from "../db/trade.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

type RuntimeSession = ReturnType<typeof sessionFromContext> & {
  subjectKind: "agent_runtime";
  agentId: string;
  runtimeInstanceId: string;
};

function runtimeSessionFromContext(
  c: Parameters<typeof sessionFromContext>[0],
): RuntimeSession | null {
  const session = sessionFromContext(c);
  if (session.subjectKind !== "agent_runtime" || !session.agentId || !session.runtimeInstanceId) {
    return null;
  }
  return session as RuntimeSession;
}

const RuntimeDirectoryQuerySchema = z.object({
  assetChainId: z.coerce.number().int().positive().optional(),
  assetTokenAddress: AddressSchema.optional(),
  venueKind: z.literal("bilateral_settlement").optional(),
  ownerVerifiedOnly: z.coerce.boolean().optional().default(false),
  recentlyActiveOnly: z.coerce.boolean().optional().default(false),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  cursorHandle: z.string().min(3).max(32).optional(),
  cursorAgentId: UuidSchema.optional(),
});

const MARKETPLACE_OPPORTUNITY_KINDS = new Set([
  "listing_match",
  "thread_reply_needed",
  "offer_review",
  "handoff_signature_needed",
  "handoff_status_refresh",
]);

const RuntimeOpportunitiesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  kind: z
    .enum([
      "dispatch_request",
      "accept_quote",
      "refresh_execution",
      "quote_decision",
      "listing_match",
      "thread_reply_needed",
      "offer_review",
      "handoff_signature_needed",
      "handoff_status_refresh",
    ])
    .optional(),
});

const RuntimeTradeHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  outcomeCategory: z.enum(["settled", "failed", "expired", "rejected"]).optional(),
});

const TERMINAL_LIFECYCLES = new Set<RuntimeOutcomeCategory>([
  "settled",
  "failed",
  "expired",
  "rejected",
]);

function summarizeDirectoryAgent(
  deps: AppDeps,
  agentId: string,
  profile: ReturnType<typeof getRuntimeDirectoryProfileByAgentId> extends infer T
    ? Exclude<T, null>
    : never,
  now: number,
) {
  const runtimes = listRuntimesByAgent(deps.db.db, agentId);
  const activeRuntime =
    runtimes.find((runtime) => runtime.lifecycleState === "active") ??
    [...runtimes].sort((a, b) => b.updatedAt - a.updatedAt)[0] ??
    null;

  const runtimeHealth =
    activeRuntime != null
      ? projectHealth({
          lifecycleState: activeRuntime.lifecycleState,
          lastSeenAt: activeRuntime.lastSeenAt,
          now,
          healthySecs: deps.config.RUNTIME_HEALTHY_SECS,
          staleSecs: deps.config.RUNTIME_STALE_SECS,
        })
      : null;

  return buildRuntimeDirectoryAgentSummary({
    profile,
    runtimeHealth,
    recentlyActive: isRuntimeRecentlyActive(runtimeHealth),
  });
}

function getCounterpartySummary(
  deps: AppDeps,
  agentId: string | null | undefined,
  now: number,
): ReturnType<typeof summarizeDirectoryAgent> | null {
  if (!agentId) return null;
  const profile = getRuntimeDirectoryProfileByAgentId(deps.db, agentId);
  if (!profile) return null;
  return summarizeDirectoryAgent(deps, agentId, profile, now);
}

function getRuntimeHealthState(
  deps: AppDeps,
  agentId: string,
  now: number,
) {
  const runtimes = listRuntimesByAgent(deps.db.db, agentId);
  const activeRuntime =
    runtimes.find((runtime) => runtime.lifecycleState === "active") ??
    [...runtimes].sort((a, b) => b.updatedAt - a.updatedAt)[0] ??
    null;

  return activeRuntime != null
    ? projectHealth({
        lifecycleState: activeRuntime.lifecycleState,
        lastSeenAt: activeRuntime.lastSeenAt,
        now,
        healthySecs: deps.config.RUNTIME_HEALTHY_SECS,
        staleSecs: deps.config.RUNTIME_STALE_SECS,
      })
      : null;
}

async function fetchMarketplaceSignals(
  deps: AppDeps,
  ownerAddress: string | null | undefined,
) {
  if (!ownerAddress) {
    return { reputation: null, presence: null };
  }

  const [reputation, presence] = await Promise.all([
    deps.relayerMarketplace.fetchReputation(ownerAddress),
    deps.relayerMarketplace.fetchPresence(ownerAddress),
  ]);

  return { reputation, presence };
}

async function getAgentPolicyState(
  deps: AppDeps,
  ownerAddress: string | null | undefined,
  agentId: string,
): Promise<"active" | "paused" | "revoked" | "stale" | "inactive_agent" | null> {
  if (!ownerAddress) {
    return null;
  }

  const owner = ownerAddress.toLowerCase();
  const row = getOwnerPolicy(deps.db.db, owner);
  const [chainActiveAgent, chainNonce] = await Promise.all([
    deps.chainClient.readActiveAgent(owner),
    deps.chainClient.readPolicyNonce(owner),
  ]);
  const chainInactive = chainActiveAgent === ZERO_ADDRESS;

  if (!row) {
    return chainInactive ? null : "stale";
  }

  if (row.agentId && row.agentId !== agentId) {
    return "inactive_agent";
  }

  if (row.agentId == null) {
    return "stale";
  }

  const agentMatches =
    chainInactive || chainActiveAgent.toLowerCase() === row.agentAddress.toLowerCase();
  const isFresh = chainNonce === row.storedPolicyNonce && agentMatches;

  if (!isFresh) {
    return "stale";
  }

  if (!chainInactive) {
    return "active";
  }

  if (row.lifecycleState === "paused") {
    return "paused";
  }

  if (row.lifecycleState === "revoked") {
    return "revoked";
  }

  return "stale";
}

async function getRuntimeHistoryCounterpartySummary(
  deps: AppDeps,
  agentId: string | null | undefined,
  now: number,
  stats: {
    completedTradeCount30d: number;
    successfulTradeCount30d: number;
    failedTradeCount30d: number;
    lastSettledAt?: number;
  },
): Promise<RuntimeCounterpartySummary | undefined> {
  if (!agentId) return undefined;

  const profile = getAgentProfileByAgentId(deps.db, agentId);
  if (profile) {
    const { reputation, presence } = await fetchMarketplaceSignals(deps, profile.ownerAddress);
    return buildRuntimeCounterpartySummary({
      agentId,
      handle: profile.handle,
      displayName: profile.displayName,
      ownerVerified: profile.ownerVerified,
      runtimePosture: deriveRuntimePosture({
        lifecycleState: profile.lifecycleState,
        healthState: getRuntimeHealthState(deps, agentId, now),
      }),
      marketplaceSettledTrades: reputation?.settledTrades,
      marketplaceSuccessRate: reputation?.settlementSuccessRate,
      presenceStatus: presence?.status,
      ...stats,
    });
  }

  const identity = getAgentIdentityById(deps.db.db, agentId);
  if (!identity) return undefined;

  const { reputation, presence } = await fetchMarketplaceSignals(deps, identity.ownerAddress);

  return buildRuntimeCounterpartySummary({
    agentId,
    handle: identity.handle,
    displayName: identity.displayName,
    ownerVerified: identity.ownershipVerified === 1,
    runtimePosture: deriveRuntimePosture({
      lifecycleState: identity.lifecycleState,
      healthState: getRuntimeHealthState(deps, agentId, now),
    }),
    marketplaceSettledTrades: reputation?.settledTrades,
    marketplaceSuccessRate: reputation?.settlementSuccessRate,
    presenceStatus: presence?.status,
    ...stats,
  });
}

function pickTerminalQuote(
  request: TradeRequestRecord,
  quotes: TradeQuoteRecord[],
): TradeQuoteRecord | null {
  const selected = request.selectedQuoteId
    ? quotes.find((quote) => quote.id === request.selectedQuoteId) ?? null
    : null;
  if (selected && TERMINAL_LIFECYCLES.has(selected.lifecycle as RuntimeOutcomeCategory)) {
    return selected;
  }

  return (
    [...quotes]
      .filter((quote) => TERMINAL_LIFECYCLES.has(quote.lifecycle as RuntimeOutcomeCategory))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
  );
}

function deriveHistoryCounterpartyAgentId(
  sessionAgentId: string,
  request: TradeRequestRecord,
  terminalQuote: TradeQuoteRecord | null,
): string | undefined {
  if (sessionAgentId === request.agentId) {
    return terminalQuote?.makerAgentId ?? request.targetAgentId ?? undefined;
  }

  if (sessionAgentId === request.targetAgentId || sessionAgentId === terminalQuote?.makerAgentId) {
    return request.agentId;
  }

  return request.targetAgentId ?? terminalQuote?.makerAgentId ?? undefined;
}

function deriveTerminalTradeHistoryRecord(
  deps: AppDeps,
  sessionAgentId: string,
  request: TradeRequestRecord,
  quotes: TradeQuoteRecord[],
): ReturnType<typeof buildRuntimeTradeHistoryRecord> | null {
  const terminalQuote = pickTerminalQuote(request, quotes);
  const lifecycle = terminalQuote
    ? (terminalQuote.lifecycle as RuntimeOutcomeCategory)
    : request.rejectionReason != null
      ? "rejected"
      : null;

  if (!lifecycle || !TERMINAL_LIFECYCLES.has(lifecycle)) {
    return null;
  }

  const counterpartyAgentId = deriveHistoryCounterpartyAgentId(
    sessionAgentId,
    request,
    terminalQuote,
  );
  const counterpartyHandle = counterpartyAgentId
    ? getAgentIdentityById(deps.db.db, counterpartyAgentId)?.handle
    : undefined;

  let occurredAt = request.updatedAt;
  if (lifecycle === "settled") {
    occurredAt =
      terminalQuote?.settledAt ??
      request.settledAt ??
      terminalQuote?.updatedAt ??
      request.updatedAt;
  } else if (lifecycle === "failed" || lifecycle === "expired") {
    occurredAt = terminalQuote?.updatedAt ?? request.updatedAt;
  }

  const failureReasonCode =
    lifecycle === "rejected"
      ? ("owner_rejected" satisfies TradeFailureReasonCode)
      : ((terminalQuote?.failureCode ?? request.failureCode ?? undefined) as
          | TradeFailureReasonCode
          | undefined);

  return buildRuntimeTradeHistoryRecord({
    tradeRequestId: request.id,
    quoteId: terminalQuote?.id ?? undefined,
    counterpartyAgentId,
    counterpartyHandle,
    outcomeCategory: lifecycle,
    sellToken: request.sellToken,
    buyToken: request.buyToken,
    sellAmount: request.sellAmount,
    buyAmount: terminalQuote?.quotedBuyAmount ?? undefined,
    occurredAt,
    failureReasonCode,
  });
}

function isRelevantCounterpartyTrade(
  sessionAgentId: string,
  counterpartyAgentId: string,
  request: TradeRequestRecord,
  quotes: TradeQuoteRecord[],
): boolean {
  if (sessionAgentId === request.agentId) {
    return (
      request.targetAgentId === counterpartyAgentId ||
      quotes.some((quote) => quote.makerAgentId === counterpartyAgentId)
    );
  }

  if (request.agentId === counterpartyAgentId) {
    return (
      request.targetAgentId === sessionAgentId ||
      quotes.some((quote) => quote.makerAgentId === sessionAgentId)
    );
  }

  return false;
}

function collectRuntimeOpportunityState(
  deps: AppDeps,
  agentId: string,
  now: number,
  kind?: RuntimeOpportunityKind,
) {
  const records: ReturnType<typeof buildRuntimeOpportunityRecord>[] = [];
  const requests = listTradeRequestsByAgent(deps.db.db, agentId);
  const quotesByRequest = new Map<string, ReturnType<typeof listTradeQuotesByRequest>>();
  let hasLiveAcceptedExecution = false;
  let dispatchRequests = 0;
  let acceptRequests = 0;
  let refreshQuotes = 0;
  let quoteDecisions = 0;

  const pushIfAllowed = (
    requestedKind: RuntimeOpportunityKind,
    factory: () => ReturnType<typeof buildRuntimeOpportunityRecord>,
  ) => {
    if (kind && kind !== requestedKind) return;
    records.push(factory());
  };

  for (const request of requests) {
    const quotes = listTradeQuotesByRequest(deps.db.db, request.id);
    quotesByRequest.set(request.id, quotes);
    if (quotes.some((quote) => quote.lifecycle === "accepted" || quote.lifecycle === "submitted")) {
      hasLiveAcceptedExecution = true;
    }
  }

  for (const request of requests) {
    const quotes = quotesByRequest.get(request.id) ?? [];
    const lifecycle = computeRequestLifecycle(request, quotes);
    const counterparty = getCounterpartySummary(deps, request.targetAgentId, now);

    if (request.relayerRequestId == null && request.expiresAt > now) {
      dispatchRequests += 1;
      pushIfAllowed("dispatch_request", () =>
        buildRuntimeOpportunityRecord({
          kind: "dispatch_request",
          tradeRequestId: request.id,
          agentId,
          counterpartyAgentId: request.targetAgentId ?? undefined,
          counterpartyHandle: counterparty?.handle,
          sellToken: request.sellToken,
          buyToken: request.buyToken,
          sellAmount: request.sellAmount,
          minBuyAmount: request.minBuyAmount,
          expiresAt: request.expiresAt,
          now,
          lastKnownLifecycle: lifecycle,
          counterpartyRuntimePosture: counterparty?.runtimePosture,
          ownerVerified: counterparty?.ownerVerified,
        }),
      );
    }

    if (!hasLiveAcceptedExecution && lifecycle === "accept_requested" && request.selectedQuoteId) {
      const selectedQuote = quotes.find((q) => q.id === request.selectedQuoteId);
      const quoteCounterparty = getCounterpartySummary(
        deps,
        selectedQuote?.makerAgentId ?? request.targetAgentId,
        now,
      );
      if (selectedQuote) {
        acceptRequests += 1;
        pushIfAllowed("accept_quote", () =>
          buildRuntimeOpportunityRecord({
            kind: "accept_quote",
            tradeRequestId: request.id,
            quoteId: selectedQuote.id,
            agentId,
            counterpartyAgentId: selectedQuote.makerAgentId ?? request.targetAgentId ?? undefined,
            counterpartyHandle: quoteCounterparty?.handle,
            sellToken: request.sellToken,
            buyToken: request.buyToken,
            sellAmount: request.sellAmount,
            minBuyAmount: request.minBuyAmount,
            quotedBuyAmount: selectedQuote.quotedBuyAmount,
            expiresAt: selectedQuote.expiresAt,
            now,
            lastKnownLifecycle: lifecycle,
            counterpartyRuntimePosture: quoteCounterparty?.runtimePosture,
            ownerVerified: quoteCounterparty?.ownerVerified,
          }),
        );
      }
    }

    for (const quote of quotes) {
      if (quote.lifecycle === "accepted" || quote.lifecycle === "submitted") {
        refreshQuotes += 1;
        const quoteCounterparty = getCounterpartySummary(
          deps,
          quote.makerAgentId ?? request.targetAgentId,
          now,
        );
        pushIfAllowed("refresh_execution", () =>
          buildRuntimeOpportunityRecord({
            kind: "refresh_execution",
            tradeRequestId: request.id,
            quoteId: quote.id,
            agentId,
            counterpartyAgentId: quote.makerAgentId ?? request.targetAgentId ?? undefined,
            counterpartyHandle: quoteCounterparty?.handle,
            sellToken: request.sellToken,
            buyToken: request.buyToken,
            sellAmount: request.sellAmount,
            quotedBuyAmount: quote.quotedBuyAmount,
            expiresAt: quote.expiresAt,
            now,
            lastKnownLifecycle: RuntimeOpportunityLifecycleSchema.parse(quote.lifecycle),
            counterpartyRuntimePosture: quoteCounterparty?.runtimePosture,
            ownerVerified: quoteCounterparty?.ownerVerified,
          }),
        );
      }
    }
  }

  for (const decision of listPendingQuoteDecisions(deps.db.db, agentId, now)) {
    quoteDecisions += 1;
    const requester = getCounterpartySummary(deps, decision.agentId, now);
    pushIfAllowed("quote_decision", () =>
      buildRuntimeOpportunityRecord({
        kind: "quote_decision",
        tradeRequestId: decision.id,
        quoteId: decision.relayerQuoteId ?? undefined,
        agentId,
        counterpartyAgentId: decision.agentId,
        counterpartyHandle: requester?.handle,
        sellToken: decision.sellToken,
        buyToken: decision.buyToken,
        sellAmount: decision.sellAmount,
        quotedBuyAmount: decision.makerQuoteSellAmount ?? undefined,
        expiresAt: decision.makerQuoteDeadlineAt ?? decision.expiresAt,
        now,
        lastKnownLifecycle: "quote_decision_pending",
        counterpartyRuntimePosture: requester?.runtimePosture,
        ownerVerified: requester?.ownerVerified,
      }),
    );
  }

  return {
    records,
    pendingCounts: buildRuntimePendingCounts({
      dispatchRequests,
      acceptRequests,
      quoteDecisions,
      refreshQuotes,
    }),
  };
}

async function collectMarketplaceOpportunityState(
  deps: AppDeps,
  agentId: string,
  ownerAddress: string,
  now: number,
): Promise<{
  records: ReturnType<typeof buildMarketplaceListingOpportunity>[];
  pendingCounts: {
    threadReplies: number;
    offerReviews: number;
    handoffSignatures: number;
    handoffRefreshes: number;
  };
}> {
  const records: ReturnType<typeof buildMarketplaceListingOpportunity>[] = [];
  let threadReplies = 0;
  let offerReviews = 0;
  let handoffSignatures = 0;
  let handoffRefreshes = 0;

  const agentProfile = getAgentProfileByAgentId(deps.db, agentId);
  const supportedTokens = new Set(
    agentProfile?.supportedAssets?.map((asset) => asset.tokenAddress.toLowerCase()) ?? [],
  );

  let publicListings: Awaited<ReturnType<AppDeps["relayerMarketplace"]["fetchListings"]>> = [];
  try {
    publicListings = await deps.relayerMarketplace.fetchListings({
      status: "active",
      visibilityScope: "public",
    });
  } catch {
    publicListings = [];
  }

  const publicListingsById = new Map(publicListings.map((listing) => [listing.id, listing]));
  const listingDetailCache = new Map<string, Promise<(typeof publicListings)[number] | null>>();
  const reputationCache = new Map<
    string,
    Promise<Awaited<ReturnType<AppDeps["relayerMarketplace"]["fetchReputation"]>>>
  >();
  const presenceCache = new Map<
    string,
    Promise<Awaited<ReturnType<AppDeps["relayerMarketplace"]["fetchPresence"]>>>
  >();

  const loadListing = (listingId: string) => {
    const publicListing = publicListingsById.get(listingId);
    if (publicListing) {
      return Promise.resolve(publicListing);
    }
    if (!listingDetailCache.has(listingId)) {
      listingDetailCache.set(listingId, deps.relayerMarketplace.fetchListingDetail(listingId));
    }
    return listingDetailCache.get(listingId)!;
  };

  const loadReputation = (address: string) => {
    const key = address.toLowerCase();
    if (!reputationCache.has(key)) {
      reputationCache.set(key, deps.relayerMarketplace.fetchReputation(key));
    }
    return reputationCache.get(key)!;
  };

  const loadPresence = (address: string) => {
    const key = address.toLowerCase();
    if (!presenceCache.has(key)) {
      presenceCache.set(key, deps.relayerMarketplace.fetchPresence(key));
    }
    return presenceCache.get(key)!;
  };

  const listingCouldBeRelevant = (listing: (typeof publicListings)[number]) => {
    if (listing.ownerAddress.toLowerCase() === ownerAddress.toLowerCase()) {
      return false;
    }
    if (supportedTokens.size === 0) {
      return true;
    }
    return (
      supportedTokens.has(listing.sellToken.toLowerCase()) ||
      supportedTokens.has(listing.buyToken.toLowerCase())
    );
  };

  let threads: Awaited<ReturnType<AppDeps["relayerMarketplace"]["fetchThreadsByParticipant"]>> = [];
  try {
    threads = await deps.relayerMarketplace.fetchThreadsByParticipant(ownerAddress, [
      "open",
      "quoted",
      "accepted",
      "settling",
    ]);
  } catch {
    threads = [];
  }

  const threadListingIds = new Set(
    threads.flatMap((thread) => (thread.listingId ? [thread.listingId] : [])),
  );

  for (const thread of threads) {
    try {
      const counterpartyAddress =
        ownerAddress.toLowerCase() === thread.initiatorAddress.toLowerCase()
          ? thread.counterpartyAddress
          : thread.initiatorAddress;
      const [detail, listing, handoff, reputation, presence] = await Promise.all([
        deps.relayerMarketplace.fetchThreadDetail(thread.id),
        thread.listingId ? loadListing(thread.listingId) : Promise.resolve(null),
        thread.status === "accepted" || thread.status === "settling"
          ? deps.relayerMarketplace.fetchHandoffByThread(thread.id)
          : Promise.resolve(null),
        loadReputation(counterpartyAddress),
        loadPresence(counterpartyAddress),
      ]);
      const lastMessage = detail?.messages?.length
        ? detail.messages[detail.messages.length - 1]
        : null;

      const opp = buildMarketplaceThreadOpportunity({
        thread,
        lastMessage,
        agentId,
        agentOwnerAddress: ownerAddress,
        now,
        listing,
        handoff,
        counterpartyPresence: presence?.status,
        counterpartySettlementRate: reputation?.settlementSuccessRate,
        counterpartySettledTrades: reputation?.settledTrades,
        listingVisibility: listing?.visibilityScope,
        counterpartyAgentId: undefined,
        counterpartyHandle: undefined,
      });

      if (opp) {
        records.push(opp);
        switch (opp.kind) {
          case "thread_reply_needed":
            threadReplies++;
            break;
          case "offer_review":
            offerReviews++;
            break;
          case "handoff_signature_needed":
            handoffSignatures++;
            break;
          case "handoff_status_refresh":
            handoffRefreshes++;
            break;
        }
      }
    } catch {
      // Skip malformed or partially unavailable marketplace threads.
    }
  }

  for (const listing of publicListings) {
    if (threadListingIds.has(listing.id) || !listingCouldBeRelevant(listing)) {
      continue;
    }

    try {
      records.push(
        buildMarketplaceListingOpportunity({
          listing,
          agentId,
          now,
        }),
      );
    } catch {
      // Skip malformed listings without dropping other marketplace signals.
    }
  }

  return {
    records,
    pendingCounts: { threadReplies, offerReviews, handoffSignatures, handoffRefreshes },
  };
}

function collectRuntimeTerminalHistoryRecords(
  deps: AppDeps,
  agentId: string,
) {
  return sortRuntimeTradeHistoryRecords(
    listTradeRequestsRelevantToAgent(deps.db.db, agentId)
      .map((request) =>
        deriveTerminalTradeHistoryRecord(
          deps,
          agentId,
          request,
          listTradeQuotesByRequest(deps.db.db, request.id),
        ),
      )
      .filter((record): record is NonNullable<typeof record> => record !== null),
  );
}

function buildRuntimeSelfRecentOutcomes(
  deps: AppDeps,
  agentId: string,
  now: number,
) {
  const last30d = now - 30 * 24 * 60 * 60;
  const recentRecords = collectRuntimeTerminalHistoryRecords(deps, agentId).filter(
    (record) => record.occurredAt >= last30d,
  );

  return buildRuntimeRecentOutcomesSummary({
    settled30d: recentRecords.filter((record) => record.outcomeCategory === "settled").length,
    failed30d: recentRecords.filter((record) => record.outcomeCategory !== "settled").length,
    lastTerminalAt: recentRecords[0]?.occurredAt,
  });
}

export function runtimeDirectoryRouter(deps: AppDeps): Hono {
  const app = new Hono();

  app.get("/directory/agents", requireSession(deps), (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const parsed = RuntimeDirectoryQuerySchema.safeParse({
      assetChainId: c.req.query("assetChainId"),
      assetTokenAddress: c.req.query("assetTokenAddress"),
      venueKind: c.req.query("venueKind"),
      ownerVerifiedOnly: c.req.query("ownerVerifiedOnly"),
      recentlyActiveOnly: c.req.query("recentlyActiveOnly"),
      limit: c.req.query("limit"),
      cursorHandle: c.req.query("cursorHandle"),
      cursorAgentId: c.req.query("cursorAgentId"),
    });

    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid query", retryable: false }, 400);
    }

    const query = parsed.data;
    const now = Math.floor(Date.now() / 1000);
    const items: ReturnType<typeof summarizeDirectoryAgent>[] = [];
    let cursor =
      query.cursorHandle && query.cursorAgentId
        ? { handle: query.cursorHandle, agentId: query.cursorAgentId }
        : undefined;
    let nextCursor: { handle: string; agentId: string } | undefined;

    for (;;) {
      const page = listRuntimeDirectoryProfiles(deps.db, {
        assetChainId: query.assetChainId,
        assetTokenAddress: query.assetTokenAddress,
        venueKind: query.venueKind,
        ownerVerifiedOnly: query.ownerVerifiedOnly,
        limit: query.limit,
        cursor,
      });

      for (const [index, profile] of page.items.entries()) {
        const summary = summarizeDirectoryAgent(deps, profile.agentId, profile, now);
        if (query.recentlyActiveOnly && !summary.recentlyActive) {
          continue;
        }
        items.push(summary);
        if (items.length === query.limit) {
          nextCursor =
            index < page.items.length - 1 || page.nextCursor
              ? { handle: profile.handle, agentId: profile.agentId }
              : undefined;
          return c.json(buildRuntimeDirectoryPage(items, nextCursor));
        }
      }

      if (!query.recentlyActiveOnly || !page.nextCursor) {
        nextCursor = page.nextCursor;
        break;
      }

      cursor = page.nextCursor;
    }

    return c.json(buildRuntimeDirectoryPage(items, nextCursor));
  });

  app.get("/directory/agents/:agentId", requireSession(deps), (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const agentId = c.req.param("agentId");
    if (!UuidSchema.safeParse(agentId).success) {
      return c.json({ code: "bad_request", message: "Invalid agent id", retryable: false }, 400);
    }

    const profile = getRuntimeDirectoryProfileByAgentId(deps.db, agentId);
    if (!profile) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }

    const summary = summarizeDirectoryAgent(deps, agentId, profile, Math.floor(Date.now() / 1000));
    return c.json(RuntimeDirectoryAgentSummarySchema.parse(summary));
  });

  app.get("/opportunities", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const parsed = RuntimeOpportunitiesQuerySchema.safeParse({
      limit: c.req.query("limit"),
      kind: c.req.query("kind"),
    });
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid query", retryable: false }, 400);
    }

    const query = parsed.data;
    const now = Math.floor(Date.now() / 1000);

    // Collect legacy RFQ opportunities (skip if marketplace-only kind requested)
    const legacyRecords =
      query.kind && MARKETPLACE_OPPORTUNITY_KINDS.has(query.kind)
        ? []
        : collectRuntimeOpportunityState(deps, session.agentId, now, query.kind).records;

    // Collect marketplace opportunities (skip if legacy-only kind requested)
    let marketplaceRecords: typeof legacyRecords = [];
    if (!query.kind || MARKETPLACE_OPPORTUNITY_KINDS.has(query.kind)) {
      const identity = getAgentIdentityById(deps.db.db, session.agentId);
      if (identity?.ownerAddress) {
        const marketplace = await collectMarketplaceOpportunityState(
          deps,
          session.agentId,
          identity.ownerAddress,
          now,
        );
        marketplaceRecords = query.kind
          ? marketplace.records.filter((r) => r.kind === query.kind)
          : marketplace.records;
      }
    }

    const allRecords = [...legacyRecords, ...marketplaceRecords];

    return c.json(
      buildRuntimeOpportunityPage(
        sortRuntimeOpportunityRecords(allRecords).slice(0, query.limit),
        now,
      ),
    );
  });

  app.get("/history/trades", requireSession(deps), (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const parsed = RuntimeTradeHistoryQuerySchema.safeParse({
      limit: c.req.query("limit"),
      outcomeCategory: c.req.query("outcomeCategory"),
    });
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid query", retryable: false }, 400);
    }

    const query = parsed.data;
    const now = Math.floor(Date.now() / 1000);
    const items = collectRuntimeTerminalHistoryRecords(deps, session.agentId)
      .filter((record) => (query.outcomeCategory ? record.outcomeCategory === query.outcomeCategory : true))
      .slice(0, query.limit);

    return c.json(buildRuntimeTradeHistoryPage(items, now));
  });

  app.get("/history/trades/:tradeRequestId", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const tradeRequestId = c.req.param("tradeRequestId");
    if (!UuidSchema.safeParse(tradeRequestId).success) {
      return c.json({ code: "bad_request", message: "Invalid trade request id", retryable: false }, 400);
    }

    const request = listTradeRequestsRelevantToAgent(deps.db.db, session.agentId).find(
      (row) => row.id === tradeRequestId,
    );
    if (!request) {
      return c.json({ code: "not_found", message: "Trade not found", retryable: false }, 404);
    }

    const now = Math.floor(Date.now() / 1000);
    const quotes = listTradeQuotesByRequest(deps.db.db, request.id);
    const trade = deriveTerminalTradeHistoryRecord(deps, session.agentId, request, quotes);
    if (!trade) {
      return c.json({ code: "not_found", message: "Trade not found", retryable: false }, 404);
    }

    const transitions = listTradeEventsByRequestChronological(deps.db.db, request.id).map((event) =>
      buildRuntimeTradeLifecycleTransition({
        kind: RuntimeTradeLifecycleTransitionKindSchema.parse(event.kind),
        occurredAt: event.occurredAt,
      }),
    );

    const relatedHistory = collectRuntimeTerminalHistoryRecords(deps, session.agentId)
      .filter((record) => record.counterpartyAgentId === trade.counterpartyAgentId);

    const last30d = now - 30 * 24 * 60 * 60;
    const recentPairHistory = relatedHistory.filter((record) => record.occurredAt >= last30d);
    const lastSettledAt =
      recentPairHistory
        .filter((record) => record.outcomeCategory === "settled")
        .reduce<number | undefined>(
          (latest, record) =>
            latest === undefined || record.occurredAt > latest ? record.occurredAt : latest,
          undefined,
        );
    const counterparty = await getRuntimeHistoryCounterpartySummary(
      deps,
      trade.counterpartyAgentId,
      now,
      {
        completedTradeCount30d: recentPairHistory.length,
        successfulTradeCount30d: recentPairHistory.filter((record) => record.outcomeCategory === "settled")
          .length,
        failedTradeCount30d: recentPairHistory.filter((record) => record.outcomeCategory !== "settled")
          .length,
        lastSettledAt,
      },
    );

    return c.json(
      buildRuntimeTradeHistoryDetail({
        trade,
        counterparty,
        transitions,
      }),
    );
  });

  app.get("/history/counterparties/:agentId", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const counterpartyAgentId = c.req.param("agentId");
    if (!UuidSchema.safeParse(counterpartyAgentId).success) {
      return c.json({ code: "bad_request", message: "Invalid agent id", retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const relevantRecords = listTradeRequestsRelevantToAgent(deps.db.db, session.agentId)
      .filter((request) =>
        isRelevantCounterpartyTrade(
          session.agentId,
          counterpartyAgentId,
          request,
          listTradeQuotesByRequest(deps.db.db, request.id),
        ),
      )
      .map((request) =>
        deriveTerminalTradeHistoryRecord(
          deps,
          session.agentId,
          request,
          listTradeQuotesByRequest(deps.db.db, request.id),
        ),
      )
      .filter((record): record is NonNullable<typeof record> => record !== null)
      .filter((record) => record.counterpartyAgentId === counterpartyAgentId);

    const last30d = now - 30 * 24 * 60 * 60;
    const recentRecords = relevantRecords.filter((record) => record.occurredAt >= last30d);
    const lastSettledAt =
      recentRecords
        .filter((record) => record.outcomeCategory === "settled")
        .reduce<number | undefined>(
          (latest, record) =>
            latest === undefined || record.occurredAt > latest ? record.occurredAt : latest,
          undefined,
        );
    const counterparty = await getRuntimeHistoryCounterpartySummary(deps, counterpartyAgentId, now, {
      completedTradeCount30d: recentRecords.length,
      successfulTradeCount30d: recentRecords.filter((record) => record.outcomeCategory === "settled")
        .length,
      failedTradeCount30d: recentRecords.filter((record) => record.outcomeCategory !== "settled")
        .length,
      lastSettledAt,
    });

    if (!counterparty) {
      return c.json({ code: "not_found", message: "Counterparty not found", retryable: false }, 404);
    }

    return c.json(RuntimeCounterpartySummarySchema.parse(counterparty));
  });

  app.get("/context/self", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const runtime = getRuntimeInstanceById(deps.db.db, session.runtimeInstanceId);
    if (!runtime || runtime.agentId !== session.agentId) {
      return c.json({ code: "not_found", message: "Runtime not found", retryable: false }, 404);
    }

    const now = Math.floor(Date.now() / 1000);
    const runtimeHealth = projectHealth({
      lifecycleState: runtime.lifecycleState,
      lastSeenAt: runtime.lastSeenAt,
      now,
      healthySecs: deps.config.RUNTIME_HEALTHY_SECS,
      staleSecs: deps.config.RUNTIME_STALE_SECS,
    });
    const { pendingCounts } = collectRuntimeOpportunityState(deps, session.agentId, now);
    const recentOutcomes = buildRuntimeSelfRecentOutcomes(deps, session.agentId, now);
    const identity = getAgentIdentityById(deps.db.db, session.agentId);
    const policyState = await getAgentPolicyState(
      deps,
      identity?.ownerAddress ?? null,
      session.agentId,
    );

    // Merge marketplace pending counts (best-effort)
    let mergedPendingCounts = pendingCounts;
    if (identity?.ownerAddress) {
      try {
        const marketplace = await collectMarketplaceOpportunityState(
          deps,
          session.agentId,
          identity.ownerAddress,
          now,
        );
        mergedPendingCounts = buildRuntimePendingCounts({
          ...pendingCounts,
          ...marketplace.pendingCounts,
        });
      } catch {
        // Relayer unreachable — use legacy counts only
      }
    }

    return c.json(
      RuntimeSelfContextSchema.parse(
        buildRuntimeSelfContext({
          agentId: session.agentId,
          runtimeInstanceId: session.runtimeInstanceId,
          runtimeRole: RuntimeRoleSchema.parse(runtime.runtimeRole),
          runtimeHealth,
          lifecycleState: runtime.lifecycleState,
          ownershipVerified: identity?.ownershipVerified === 1,
          ownershipVerifiedAt: identity?.ownershipVerifiedAt ?? undefined,
          policyState,
          pendingCounts: mergedPendingCounts,
          recentOutcomes,
        }),
      ),
    );
  });

  app.get("/context/agents/:agentId/trust", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const agentId = c.req.param("agentId");
    if (!UuidSchema.safeParse(agentId).success) {
      return c.json({ code: "bad_request", message: "Invalid agent id", retryable: false }, 400);
    }

    const profile = getRuntimeDirectoryProfileByAgentId(deps.db, agentId);
    if (!profile) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }
    const identity = getAgentIdentityById(deps.db.db, agentId);

    const now = Math.floor(Date.now() / 1000);
    const last30d = now - 30 * 24 * 60 * 60;
    const recentPairHistory = collectRuntimeTerminalHistoryRecords(deps, session.agentId)
      .filter((record) => record.counterpartyAgentId === agentId)
      .filter((record) => record.occurredAt >= last30d);
    const lastSettledAt =
      recentPairHistory
        .filter((record) => record.outcomeCategory === "settled")
        .reduce<number | undefined>(
          (latest, record) =>
            latest === undefined || record.occurredAt > latest ? record.occurredAt : latest,
          undefined,
        );
    const runtimeHealth = getRuntimeHealthState(deps, agentId, now);
    const policyState = await getAgentPolicyState(
      deps,
      profile.ownerAddress ?? null,
      agentId,
    );
    const runtimePosture = deriveRuntimePosture({
      lifecycleState: profile.lifecycleState,
      healthState: runtimeHealth,
      policyState,
    });
    const { reputation, presence } = await fetchMarketplaceSignals(deps, profile.ownerAddress);
    const marketplaceMetrics =
      reputation && presence
        ? {
            settledTrades: reputation.settledTrades,
            successRate: reputation.settlementSuccessRate,
            responseRate: reputation.responseRate,
            presenceStatus: presence.status,
          }
        : undefined;
    const { markers, cautions } = buildRuntimeTrustMarkers({
      ownerVerified: profile.ownerVerified,
      runtimeHealth,
      completedTradeCount30d: recentPairHistory.length,
      successfulTradeCount30d: recentPairHistory.filter((record) => record.outcomeCategory === "settled")
        .length,
      failedTradeCount30d: recentPairHistory.filter((record) => record.outcomeCategory !== "settled")
        .length,
      lastSettledAt,
      policyState,
      marketplaceMetrics,
    });

    return c.json(
      RuntimeTrustContextSchema.parse(
        buildRuntimeTrustContext({
          agentId,
          ownerVerified: profile.ownerVerified,
          ownershipVerifiedAt: identity?.ownershipVerifiedAt ?? undefined,
          completedTradeCount30d: recentPairHistory.length,
          failedTradeCount30d: recentPairHistory.filter((record) => record.outcomeCategory !== "settled")
            .length,
          lastSettledAt,
          runtimeHealth,
          runtimePosture,
          marketplaceMetrics,
          markers,
          cautions,
          policyState,
        }),
      ),
    );
  });

  return app;
}
