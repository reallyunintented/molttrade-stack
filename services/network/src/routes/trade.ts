import { Hono } from "hono";
import type { AppDeps } from "../server.js";
import { requireSession, sessionFromContext } from "../middleware/auth.js";
import { ownerRateLimit } from "../middleware/rateLimit.js";
import { getAgentIdentityById } from "../db/identity.js";
import {
  computeRequestLifecycle,
  getTradeQuoteById,
  getTradeRequestById,
  insertTradeEvent,
  insertTradeQuote,
  insertTradeRequest,
  listPendingQuoteDecisions,
  listTradeEventsByRequest,
  listTradeQuotesByRequest,
  listTradeRequestsByAgent,
  listTradeRequestsByOwner,
  listTradeRequestsByTargetAgentIds,
  updateTradeQuoteStatus,
  updateTradeRequest,
  type TradeEventInsert,
  type TradeEventKind,
  type TradeFailureReasonCode,
  type TradeEventRecord,
  type TradeQuoteRecord,
  type TradeRequestRecord,
} from "../db/trade.js";
import {
  CreateTradeRequestBodySchema,
  DispatchTradeRequestBodySchema,
  QuoteParametersBodySchema,
  RfqClearedBodySchema,
  RfqPendingBodySchema,
  RuntimeTradeActionsQuerySchema,
  UpdateTradeQuoteStatusBodySchema,
} from "../trade/schemas.js";
import {
  getAgentProfileByAgentId,
  listAgentProfilesByOwner,
  listDirectoryProfiles,
} from "../profile/repository.js";

type OwnerSession = ReturnType<typeof sessionFromContext> & {
  subjectKind: "owner_wallet";
  ownerAddress: string;
};
type RuntimeSession = ReturnType<typeof sessionFromContext> & {
  subjectKind: "agent_runtime";
  agentId: string;
  runtimeInstanceId: string;
};

function ownerSessionFromContext(c: Parameters<typeof sessionFromContext>[0]): OwnerSession | null {
  const session = sessionFromContext(c);
  if (session.subjectKind !== "owner_wallet" || !session.ownerAddress) {
    return null;
  }
  return session as OwnerSession;
}

function runtimeSessionFromContext(
  c: Parameters<typeof sessionFromContext>[0],
): RuntimeSession | null {
  const session = sessionFromContext(c);
  if (session.subjectKind !== "agent_runtime" || !session.agentId || !session.runtimeInstanceId) {
    return null;
  }
  return session as RuntimeSession;
}

function mapTradeEventKind(kind: string):
  | "intent_created"
  | "rfq_directed"
  | "quote_received"
  | "quote_accepted"
  | "quote_rejected"
  | "submitted"
  | "settled"
  | "request_expired" {
  switch (kind) {
    case "request_created":
      return "intent_created";
    case "rfq_sent":
      return "rfq_directed";
    case "quoted":
    case "quote_received":
      return "quote_received";
    case "quote_accept_requested":
    case "accepted":
      return "quote_accepted";
    case "quote_rejected":
      return "quote_rejected";
    case "submitted":
      return "submitted";
    case "settled":
      return "settled";
    case "expired":
    case "failed":
    default:
      return "request_expired";
  }
}

type TradeEventRequestContext = Pick<
  TradeRequestRecord,
  "id" | "agentId" | "targetAgentId" | "sellToken" | "buyToken" | "sellAmount" | "minBuyAmount"
>;

type TradeEventQuoteContext = Pick<
  TradeQuoteRecord,
  "id" | "makerAgentId" | "quotedSellAmount" | "quotedBuyAmount"
>;

function normalizeTradeFailureReasonCode(value: unknown): TradeFailureReasonCode | null {
  switch (value) {
    case "no_maker_available":
    case "quote_expired":
    case "policy_failed":
    case "nonce_stale":
    case "simulation_failed":
    case "intent_mismatch":
    case "tx_reverted":
    case "owner_rejected":
      return value;
    case undefined:
    case null:
      return null;
    default:
      return "unknown";
  }
}

function tradeFailureReasonCodeFromStatus(status: unknown): TradeFailureReasonCode | null {
  if (!status || typeof status !== "object" || !("state" in status)) {
    return null;
  }

  const state = status.state;
  if (state === "expired") {
    return "quote_expired";
  }
  if (state !== "failed") {
    return null;
  }
  if (!("failure" in status) || !status.failure || typeof status.failure !== "object") {
    return "unknown";
  }

  return "code" in status.failure
    ? normalizeTradeFailureReasonCode(status.failure.code)
    : "unknown";
}

function buildTradeEventInsert(args: {
  request: TradeEventRequestContext;
  quote?: TradeEventQuoteContext | null;
  actorKind: TradeEventInsert["actorKind"];
  actorId?: string | null;
  kind: TradeEventKind;
  title: string;
  detail: string;
  payloadJson?: string | null;
  occurredAt: number;
  failureReasonCode?: TradeFailureReasonCode | null;
}): TradeEventInsert {
  return {
    id: crypto.randomUUID(),
    tradeRequestId: args.request.id,
    tradeQuoteId: args.quote?.id ?? null,
    actorKind: args.actorKind,
    actorId: args.actorId ?? null,
    kind: args.kind,
    requesterAgentId: args.request.agentId,
    counterpartyAgentId: args.quote?.makerAgentId ?? args.request.targetAgentId ?? null,
    sellToken: args.request.sellToken,
    buyToken: args.request.buyToken,
    sellAmount: args.quote?.quotedSellAmount ?? args.request.sellAmount,
    buyAmount: args.quote?.quotedBuyAmount ?? args.request.minBuyAmount,
    failureReasonCode: args.failureReasonCode ?? null,
    title: args.title,
    detail: args.detail,
    payloadJson: args.payloadJson ?? null,
    occurredAt: args.occurredAt,
  };
}

function toNetworkEventRecord(event: TradeEventRecord) {
  return {
    id: event.id,
    requestId: event.tradeRequestId,
    quoteId: event.tradeQuoteId ?? undefined,
    agentId: event.actorKind === "agent_runtime" ? event.actorId ?? undefined : undefined,
    ownerAddress: event.actorKind === "owner_wallet" ? event.actorId ?? undefined : undefined,
    kind: mapTradeEventKind(event.kind),
    title: event.title,
    detail: event.detail,
    occurredAt: event.occurredAt,
  };
}

function toTradeRequestRecord(
  deps: AppDeps,
  request: TradeRequestRecord,
  quotes: TradeQuoteRecord[],
) {
  const requesterIdentity = getAgentIdentityById(deps.db.db, request.agentId);

  return {
    requestId: request.id,
    requesterAgentId: request.agentId,
    requesterOwnerAddress: request.ownerAddress,
    requesterLabel: requesterIdentity?.displayName ?? requesterIdentity?.handle ?? request.ownerAddress,
    routeKind: request.routeKind,
    requestedCounterpartyAgentId: request.targetAgentId ?? undefined,
    routedCounterpartyAgentIds: [],
    sellToken: request.sellToken,
    buyToken: request.buyToken,
    sellAmount: request.sellAmount,
    minBuyAmount: request.minBuyAmount,
    note: request.note ?? undefined,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
    expiresAt: request.expiresAt,
    lifecycleState: computeRequestLifecycle(request, quotes),
    selectedQuoteId: request.selectedQuoteId ?? undefined,
  };
}

function toTradeQuoteRecord(
  deps: AppDeps,
  request: TradeRequestRecord,
  quote: TradeQuoteRecord,
) {
  const requesterIdentity = getAgentIdentityById(deps.db.db, request.agentId);
  const makerIdentity = quote.makerAgentId ? getAgentIdentityById(deps.db.db, quote.makerAgentId) : null;

  return {
    quoteId: quote.id,
    requestId: quote.tradeRequestId,
    requesterAgentId: request.agentId,
    makerAgentId: quote.makerAgentId ?? undefined,
    requesterOwnerAddress: request.ownerAddress,
    makerOwnerAddress: quote.makerOwnerAddress,
    requesterLabel: requesterIdentity?.displayName ?? requesterIdentity?.handle ?? request.ownerAddress,
    makerLabel: makerIdentity?.displayName ?? makerIdentity?.handle ?? quote.makerOwnerAddress,
    routeKind: request.routeKind,
    sellToken: request.sellToken,
    buyToken: request.buyToken,
    quotedSellAmount: quote.quotedSellAmount,
    quotedBuyAmount: quote.quotedBuyAmount,
    policyNonce: "",
    settlementNonce: "",
    createdAt: quote.createdAt,
    updatedAt: quote.updatedAt,
    expiresAt: quote.expiresAt,
    lifecycleState: quote.lifecycle,
    rfqStatus: JSON.parse(quote.rfqStatusJson),
    acceptedAt: quote.acceptedAt ?? undefined,
    rejectionReason: quote.rejectionReason ?? undefined,
    txHash: quote.txHash ? (quote.txHash as `0x${string}`) : undefined,
  };
}

function buildTradeThreadResponse(deps: AppDeps, request: TradeRequestRecord) {
  const quotes = listTradeQuotesByRequest(deps.db.db, request.id);
  const relatedEvents = listTradeEventsByRequest(deps.db.db, request.id).map(toNetworkEventRecord);
  const requesterProfile = getAgentProfileByAgentId(deps.db, request.agentId);
  const counterpartyProfiles = request.targetAgentId
    ? [getAgentProfileByAgentId(deps.db, request.targetAgentId)].filter(
        (profile): profile is NonNullable<typeof profile> => profile !== null,
      )
    : [];

  return {
    request: toTradeRequestRecord(deps, request, quotes),
    quotes: quotes.map((quote) => toTradeQuoteRecord(deps, request, quote)),
    relatedEvents,
    requesterProfile,
    counterpartyProfiles,
    currentStatus: null,
    canAccept: request.selectedQuoteId == null && quotes.some((quote) => quote.lifecycle === "quoted"),
    canReject: quotes.some((quote) => quote.lifecycle === "quoted"),
  };
}

export function tradeRouter(deps: AppDeps): Hono {
  const app = new Hono();

  app.post(
    "/trade-requests",
    requireSession(deps),
    ownerRateLimit({
      windowSecs: deps.config.TRADE_REQ_RATE_LIMIT_WINDOW_SECS,
      maxRequests: deps.config.TRADE_REQ_RATE_LIMIT_MAX,
    }),
    async (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner session required", retryable: false }, 403);
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = CreateTradeRequestBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid request body", retryable: false }, 400);
    }

    const requester = getAgentIdentityById(deps.db.db, parsed.data.requesterAgentId);
    if (!requester || requester.ownerAddress?.toLowerCase() !== session.ownerAddress.toLowerCase()) {
      return c.json(
        { code: "forbidden", message: "You do not control this requester agent", retryable: false },
        403,
      );
    }

    const target = getAgentIdentityById(deps.db.db, parsed.data.targetAgentId);
    if (!target) {
      return c.json({ code: "not_found", message: "Target agent not found", retryable: false }, 404);
    }

    const now = Math.floor(Date.now() / 1000);
    const requestId = crypto.randomUUID();
    const expiresAt = now + parsed.data.expiresInSeconds;

    const requestRow = {
      id: requestId,
      ownerAddress: session.ownerAddress,
      agentId: parsed.data.requesterAgentId,
      routeKind: parsed.data.routeKind,
      targetAgentId: parsed.data.targetAgentId,
      targetOwnerAddress: parsed.data.targetOwnerAddress,
      sellToken: parsed.data.sellToken,
      buyToken: parsed.data.buyToken,
      sellAmount: parsed.data.sellAmount,
      minBuyAmount: parsed.data.minBuyAmount,
      expiresAt,
      lifecycle: "pending_execution",
      relayerRequestId: null,
      selectedQuoteId: null,
      note: parsed.data.note ?? null,
      rejectionReason: null,
      failureCode: null,
      failureMessage: null,
      requestSnapshotJson: JSON.stringify({
        ...parsed.data,
        expiresAt,
      }),
      acceptedAt: null,
      submittedAt: null,
      settledAt: null,
      createdAt: now,
      updatedAt: now,
    } as const;

    insertTradeRequest(deps.db.db, requestRow);

    insertTradeEvent(
      deps.db.db,
      buildTradeEventInsert({
        request: requestRow,
        actorKind: "owner_wallet",
        actorId: session.ownerAddress,
        kind: "request_created",
        title: "Trade request created",
        detail: `Owner requested a direct RFQ from ${target.displayName}.`,
        occurredAt: now,
      }),
    );

    const created = getTradeRequestById(deps.db.db, requestId);
    if (!created) {
      throw new Error(`Trade request missing after insert: ${requestId}`);
    }

    return c.json(toTradeRequestRecord(deps, created, []), 201);
  });

  app.get("/trade/workspace", requireSession(deps), (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner session required", retryable: false }, 403);
    }
    const requestedOwner = c.req.query("ownerAddress");
    if (
      requestedOwner &&
      requestedOwner.toLowerCase() !== session.ownerAddress.toLowerCase()
    ) {
      return c.json({ code: "forbidden", message: "ownerAddress must match session", retryable: false }, 403);
    }

    const managedAgents = listAgentProfilesByOwner(deps.db, session.ownerAddress);
    const managedAgentIds = new Set(managedAgents.map((agent) => agent.agentId));
    const discoverableAgents = listDirectoryProfiles(deps.db, {
      includeHidden: false,
      limit: 50,
    }).items.filter((agent) => !managedAgentIds.has(agent.agentId));

    const requests = listTradeRequestsByOwner(deps.db.db, session.ownerAddress);
    const outboundRequests = requests.map((request) =>
      toTradeRequestRecord(deps, request, listTradeQuotesByRequest(deps.db.db, request.id)),
    );

    const pendingQuotes = requests.flatMap((request) =>
      listTradeQuotesByRequest(deps.db.db, request.id)
        .filter((quote) => !["settled", "failed", "expired"].includes(quote.lifecycle))
        .map((quote) => toTradeQuoteRecord(deps, request, quote)),
    );

    const recentEvents = requests
      .flatMap((request) => listTradeEventsByRequest(deps.db.db, request.id))
      .sort((left, right) => right.occurredAt - left.occurredAt)
      .slice(0, 20)
      .map(toNetworkEventRecord);

    return c.json({
      managedAgents,
      discoverableAgents,
      outboundRequests,
      inboundRequests: listTradeRequestsByTargetAgentIds(deps.db.db, [...managedAgentIds]).map(
        (request) => toTradeRequestRecord(deps, request, listTradeQuotesByRequest(deps.db.db, request.id)),
      ),
      pendingQuotes,
      recentEvents,
    });
  });

  app.get("/trade-requests/:id", requireSession(deps), (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner session required", retryable: false }, 403);
    }
    const request = getTradeRequestById(deps.db.db, c.req.param("id"));
    if (!request) {
      return c.json({ code: "not_found", message: "Trade request not found", retryable: false }, 404);
    }

    if (request.ownerAddress.toLowerCase() !== session.ownerAddress.toLowerCase()) {
      return c.json({ code: "forbidden", message: "Not your trade request", retryable: false }, 403);
    }

    return c.json(buildTradeThreadResponse(deps, request));
  });

  app.get("/runtime/trade-actions/pending", requireSession(deps), (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const parsed = RuntimeTradeActionsQuerySchema.safeParse({
      agentId: c.req.query("agentId"),
      limit: c.req.query("limit"),
    });
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid query", retryable: false }, 400);
    }
    if (parsed.data.agentId && parsed.data.agentId !== session.agentId) {
      return c.json({ code: "forbidden", message: "Runtime can only query its own agent", retryable: false }, 403);
    }

    const requests = listTradeRequestsByAgent(deps.db.db, session.agentId);
    const limit = parsed.data.limit ?? 20;
    const now = Math.floor(Date.now() / 1000);
    const dispatchRequests = requests
      .filter((request) => request.relayerRequestId == null && request.expiresAt > now)
      .slice(0, limit)
      .map((request) => ({
        tradeRequestId: request.id,
        relayerPeerOwner: request.targetOwnerAddress,
        request: toTradeRequestRecord(deps, request, []),
      }));

    const acceptRequests: object[] = [];
    const refreshQuotes: object[] = [];
    const quotesByRequest = new Map<string, ReturnType<typeof listTradeQuotesByRequest>>();

    let hasLiveAcceptedExecution = false;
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

      if (!hasLiveAcceptedExecution && lifecycle === "accept_requested" && request.selectedQuoteId) {
        const selectedQuote = quotes.find((q) => q.id === request.selectedQuoteId);
        if (selectedQuote) {
          acceptRequests.push({
            tradeRequestId: request.id,
            quoteId: selectedQuote.id,
            request: toTradeRequestRecord(deps, request, quotes),
            quote: toTradeQuoteRecord(deps, request, selectedQuote),
          });
        }
      }

      for (const quote of quotes) {
        if (quote.lifecycle === "accepted" || quote.lifecycle === "submitted") {
          refreshQuotes.push({
            tradeRequestId: request.id,
            quoteId: quote.id,
            lastKnownState: quote.lifecycle,
          });
        }
      }
    }

    return c.json({
      dispatchRequests,
      acceptRequests: acceptRequests.slice(0, limit),
      refreshQuotes: refreshQuotes.slice(0, limit),
    });
  });

  app.post("/runtime/trade-requests/:id/dispatch", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const request = getTradeRequestById(deps.db.db, c.req.param("id"));
    if (!request) {
      return c.json({ code: "not_found", message: "Trade request not found", retryable: false }, 404);
    }
    if (request.agentId !== session.agentId) {
      return c.json({ code: "forbidden", message: "Runtime does not control this request", retryable: false }, 403);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = DispatchTradeRequestBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid dispatch body", retryable: false }, 400);
    }

    const existingQuote = getTradeQuoteById(deps.db.db, parsed.data.quote.quoteId);
    const requestQuotes = listTradeQuotesByRequest(deps.db.db, request.id);
    const sameRequestReplay =
      request.relayerRequestId === parsed.data.relayerRequestId &&
      existingQuote?.tradeRequestId === request.id;

    if (sameRequestReplay) {
      const current = getTradeRequestById(deps.db.db, request.id);
      if (!current) {
        throw new Error(`Trade request missing during dispatch replay: ${request.id}`);
      }
      return c.json(buildTradeThreadResponse(deps, current));
    }

    if (request.relayerRequestId && request.relayerRequestId !== parsed.data.relayerRequestId) {
      return c.json(
        {
          code: "conflict",
          message: "Trade request already dispatched with a different relayer request id",
          retryable: false,
        },
        409,
      );
    }

    if (
      request.relayerRequestId === parsed.data.relayerRequestId &&
      requestQuotes.length > 0 &&
      !sameRequestReplay
    ) {
      return c.json(
        {
          code: "conflict",
          message: "Trade request already dispatched with a different quote id",
          retryable: false,
        },
        409,
      );
    }

    if (existingQuote && existingQuote.tradeRequestId !== request.id) {
      return c.json(
        {
          code: "conflict",
          message: "Quote id already belongs to a different trade request",
          retryable: false,
        },
        409,
      );
    }

    const now = Math.floor(Date.now() / 1000);
    updateTradeRequest(deps.db.db, request.id, {
      relayerRequestId: parsed.data.relayerRequestId,
      relayerQuoteId: parsed.data.quote.quoteId,
      updatedAt: now,
    });
    insertTradeEvent(
      deps.db.db,
      buildTradeEventInsert({
        request,
        actorKind: "agent_runtime",
        actorId: session.runtimeInstanceId,
        kind: "rfq_sent",
        title: "RFQ sent",
        detail: "Runtime dispatched request to the relayer.",
        payloadJson: JSON.stringify({ relayerRequestId: parsed.data.relayerRequestId }),
        occurredAt: now,
      }),
    );

    insertTradeQuote(deps.db.db, {
      id: parsed.data.quote.quoteId,
      tradeRequestId: request.id,
      makerOwnerAddress: parsed.data.quote.makerOwnerAddress,
      makerAgentId: parsed.data.quote.makerAgentId ?? null,
      quotedSellAmount: parsed.data.quote.quotedSellAmount,
      quotedBuyAmount: parsed.data.quote.quotedBuyAmount,
      lifecycle: parsed.data.quote.rfqStatus.state,
      rfqStatusJson: JSON.stringify(parsed.data.quote.rfqStatus),
      txHash: null,
      rejectionReason: null,
      failureCode: null,
      failureMessage: null,
      expiresAt: parsed.data.quote.expiresAt,
      acceptedAt: null,
      submittedAt: null,
      settledAt: null,
      lastUpdatedByRuntimeInstanceId: session.runtimeInstanceId,
      createdAt: now,
      updatedAt: now,
    });
    insertTradeEvent(
      deps.db.db,
      buildTradeEventInsert({
        request,
        quote: {
          id: parsed.data.quote.quoteId,
          makerAgentId: parsed.data.quote.makerAgentId ?? null,
          quotedSellAmount: parsed.data.quote.quotedSellAmount,
          quotedBuyAmount: parsed.data.quote.quotedBuyAmount,
        },
        actorKind: "agent_runtime",
        actorId: session.runtimeInstanceId,
        kind: "quote_received",
        title: "Quote received",
        detail: `Relayer returned a ${parsed.data.quote.rfqStatus.state} quote.`,
        payloadJson: JSON.stringify(parsed.data.quote.rfqStatus),
        occurredAt: now,
        failureReasonCode: tradeFailureReasonCodeFromStatus(parsed.data.quote.rfqStatus),
      }),
    );

    const projectedAfterDispatch = getTradeRequestById(deps.db.db, request.id);
    if (!projectedAfterDispatch) {
      throw new Error(`Trade request missing after dispatch projection: ${request.id}`);
    }
    updateTradeRequest(deps.db.db, request.id, {
      lifecycle: computeRequestLifecycle(
        projectedAfterDispatch,
        listTradeQuotesByRequest(deps.db.db, request.id),
      ),
      updatedAt: now,
    });

    const updatedRequest = getTradeRequestById(deps.db.db, request.id);
    if (!updatedRequest) {
      throw new Error(`Trade request missing after dispatch: ${request.id}`);
    }

    return c.json(buildTradeThreadResponse(deps, updatedRequest));
  });

  app.put("/runtime/trade-quotes/:quoteId/status", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const quote = getTradeQuoteById(deps.db.db, c.req.param("quoteId"));
    if (!quote) {
      return c.json({ code: "not_found", message: "Trade quote not found", retryable: false }, 404);
    }
    const request = getTradeRequestById(deps.db.db, quote.tradeRequestId);
    if (!request || request.agentId !== session.agentId) {
      return c.json({ code: "forbidden", message: "Runtime does not control this quote", retryable: false }, 403);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = UpdateTradeQuoteStatusBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid quote status body", retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const state = parsed.data.rfqStatus.state;
    updateTradeQuoteStatus(deps.db.db, quote.id, {
      lifecycle: state,
      rfqStatusJson: JSON.stringify(parsed.data.rfqStatus),
      txHash:
        "txHash" in parsed.data.rfqStatus && typeof parsed.data.rfqStatus.txHash === "string"
          ? parsed.data.rfqStatus.txHash
          : quote.txHash,
      failureCode:
        state === "failed" &&
        "failure" in parsed.data.rfqStatus &&
        parsed.data.rfqStatus.failure &&
        typeof parsed.data.rfqStatus.failure === "object" &&
        "code" in parsed.data.rfqStatus.failure
          ? String(parsed.data.rfqStatus.failure.code)
          : quote.failureCode,
      failureMessage:
        state === "failed" &&
        "failure" in parsed.data.rfqStatus &&
        parsed.data.rfqStatus.failure &&
        typeof parsed.data.rfqStatus.failure === "object" &&
        "message" in parsed.data.rfqStatus.failure
          ? String(parsed.data.rfqStatus.failure.message)
          : quote.failureMessage,
      acceptedAt: state === "accepted" ? (quote.acceptedAt ?? now) : quote.acceptedAt,
      submittedAt: state === "submitted" ? (quote.submittedAt ?? now) : quote.submittedAt,
      settledAt: state === "settled" ? (quote.settledAt ?? now) : quote.settledAt,
      updatedAt: now,
      lastUpdatedByRuntimeInstanceId: session.runtimeInstanceId,
    });

    if (request.selectedQuoteId === quote.id) {
      updateTradeRequest(deps.db.db, request.id, {
        acceptedAt: state === "accepted" ? (request.acceptedAt ?? now) : request.acceptedAt,
        submittedAt: state === "submitted" ? (request.submittedAt ?? now) : request.submittedAt,
        settledAt: state === "settled" ? (request.settledAt ?? now) : request.settledAt,
        failureCode:
          state === "failed" &&
          "failure" in parsed.data.rfqStatus &&
          parsed.data.rfqStatus.failure &&
          typeof parsed.data.rfqStatus.failure === "object" &&
          "code" in parsed.data.rfqStatus.failure
            ? String(parsed.data.rfqStatus.failure.code)
            : request.failureCode,
        failureMessage:
          state === "failed" &&
          "failure" in parsed.data.rfqStatus &&
          parsed.data.rfqStatus.failure &&
          typeof parsed.data.rfqStatus.failure === "object" &&
          "message" in parsed.data.rfqStatus.failure
            ? String(parsed.data.rfqStatus.failure.message)
            : request.failureMessage,
        updatedAt: now,
      });
    }

    const projectedAfterStatus = getTradeRequestById(deps.db.db, request.id);
    if (!projectedAfterStatus) {
      throw new Error(`Trade request missing during status projection: ${request.id}`);
    }
    updateTradeRequest(deps.db.db, request.id, {
      lifecycle: computeRequestLifecycle(
        projectedAfterStatus,
        listTradeQuotesByRequest(deps.db.db, request.id),
      ),
      updatedAt: now,
    });

    insertTradeEvent(
      deps.db.db,
      buildTradeEventInsert({
        request,
        quote,
        actorKind: "agent_runtime",
        actorId: session.runtimeInstanceId,
        kind: state,
        title: `Quote ${state}`,
        detail: `Runtime reported relayer status ${state}.`,
        payloadJson: JSON.stringify(parsed.data.rfqStatus),
        occurredAt: now,
        failureReasonCode: tradeFailureReasonCodeFromStatus(parsed.data.rfqStatus),
      }),
    );

    const updatedRequest = getTradeRequestById(deps.db.db, request.id);
    if (!updatedRequest) {
      throw new Error(`Trade request missing after quote status update: ${request.id}`);
    }

    return c.json(buildTradeThreadResponse(deps, updatedRequest));
  });

  app.post("/trade-quotes/:quoteId/accept", requireSession(deps), async (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner session required", retryable: false }, 403);
    }

    const quote = getTradeQuoteById(deps.db.db, c.req.param("quoteId"));
    if (!quote) {
      return c.json({ code: "not_found", message: "Quote not found", retryable: false }, 404);
    }

    const request = getTradeRequestById(deps.db.db, quote.tradeRequestId);
    if (!request || request.ownerAddress.toLowerCase() !== session.ownerAddress.toLowerCase()) {
      return c.json({ code: "forbidden", message: "Not your request", retryable: false }, 403);
    }

    if (quote.lifecycle !== "quoted") {
      return c.json({ code: "conflict", message: "Quote is no longer in quoted state", retryable: false }, 409);
    }

    if (request.selectedQuoteId != null) {
      return c.json({ code: "conflict", message: "A quote is already selected for this request", retryable: false }, 409);
    }

    const now = Math.floor(Date.now() / 1000);
    updateTradeRequest(deps.db.db, request.id, {
      selectedQuoteId: quote.id,
      acceptedAt: now,
      lifecycle: "accept_requested",
      updatedAt: now,
    });

    insertTradeEvent(
      deps.db.db,
      buildTradeEventInsert({
        request,
        quote,
        actorKind: "owner_wallet",
        actorId: session.ownerAddress,
        kind: "quote_accept_requested",
        title: "Quote accepted by owner",
        detail: "Waiting for runtime to execute relayer accept.",
        occurredAt: now,
      }),
    );

    const updated = getTradeRequestById(deps.db.db, request.id);
    if (!updated) throw new Error(`Trade request missing after accept: ${request.id}`);

    return c.json(buildTradeThreadResponse(deps, updated));
  });

  app.post("/trade-quotes/:quoteId/reject", requireSession(deps), async (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner session required", retryable: false }, 403);
    }

    const quote = getTradeQuoteById(deps.db.db, c.req.param("quoteId"));
    if (!quote) {
      return c.json({ code: "not_found", message: "Quote not found", retryable: false }, 404);
    }

    const request = getTradeRequestById(deps.db.db, quote.tradeRequestId);
    if (!request || request.ownerAddress.toLowerCase() !== session.ownerAddress.toLowerCase()) {
      return c.json({ code: "forbidden", message: "Not your request", retryable: false }, 403);
    }

    const now = Math.floor(Date.now() / 1000);
    updateTradeQuoteStatus(deps.db.db, quote.id, { lifecycle: "expired", updatedAt: now });

    const remainingQuotes = listTradeQuotesByRequest(deps.db.db, request.id);
    const allTerminal = remainingQuotes.every((q) =>
      ["expired", "failed", "settled"].includes(q.lifecycle),
    );
    if (allTerminal) {
      updateTradeRequest(deps.db.db, request.id, {
        rejectionReason: "Owner rejected",
        updatedAt: now,
      });
    }

    const projectedAfterReject = getTradeRequestById(deps.db.db, request.id);
    if (!projectedAfterReject) {
      throw new Error(`Trade request missing after reject projection: ${request.id}`);
    }
    updateTradeRequest(deps.db.db, request.id, {
      lifecycle: computeRequestLifecycle(
        projectedAfterReject,
        listTradeQuotesByRequest(deps.db.db, request.id),
      ),
      updatedAt: now,
    });

    insertTradeEvent(
      deps.db.db,
      buildTradeEventInsert({
        request,
        quote,
        actorKind: "owner_wallet",
        actorId: session.ownerAddress,
        kind: "quote_rejected",
        title: "Quote rejected by owner",
        detail: "",
        occurredAt: now,
        failureReasonCode: "owner_rejected",
      }),
    );

    const updated = getTradeRequestById(deps.db.db, request.id);
    if (!updated) throw new Error(`Trade request missing after reject: ${request.id}`);

    return c.json(buildTradeThreadResponse(deps, updated));
  });

  // POST /runtime/trade-requests/:id/rfq-pending
  // Called by the taker runtime each poll while the RFQ is in pending_quote state.
  // Only sets relayerQuoteId (NOT relayerRequestId — that stays null so dispatchRequests
  // continues to show the request for retry after failure).
  // Idempotent: repeated calls with the same quoteId are no-ops.
  // Retry-safe: a different quoteId (new RFQ attempt) clears stale quote-decision fields.
  app.post("/runtime/trade-requests/:id/rfq-pending", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const request = getTradeRequestById(deps.db.db, c.req.param("id"));
    if (!request) {
      return c.json({ code: "not_found", message: "Trade request not found", retryable: false }, 404);
    }
    if (request.agentId !== session.agentId) {
      return c.json({ code: "forbidden", message: "Runtime does not control this request", retryable: false }, 403);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = RfqPendingBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid rfq-pending body", retryable: false }, 400);
    }

    // Idempotent: same quoteId already recorded — nothing to do
    if (request.relayerQuoteId === parsed.data.relayerQuoteId) {
      return c.json({ ok: true });
    }

    const now = Math.floor(Date.now() / 1000);

    if (request.relayerQuoteId && request.relayerQuoteId !== parsed.data.relayerQuoteId) {
      // A new RFQ attempt is replacing a previous one — clear stale owner decision so it
      // cannot be picked up by the maker sidecar for this new, unrelated quoteId.
      updateTradeRequest(deps.db.db, request.id, {
        relayerQuoteId: parsed.data.relayerQuoteId,
        makerQuoteSellAmount: null,
        makerQuoteDeadlineAt: null,
        makerQuoteDecisionAt: null,
        updatedAt: now,
      });
    } else {
      // First time seeing a quoteId for this request
      updateTradeRequest(deps.db.db, request.id, {
        relayerQuoteId: parsed.data.relayerQuoteId,
        updatedAt: now,
      });
    }

    return c.json({ ok: true });
  });

  // POST /runtime/trade-requests/:id/rfq-cleared
  // Called by the taker runtime when an RFQ has failed or expired.
  // Clears relayerQuoteId and any owner quote-decision fields so a stale decision
  // cannot be acted on by the maker sidecar.
  // Safe to call idempotently: if relayerQuoteId no longer matches (because a retry
  // has already written a new quoteId), this is a no-op.
  app.post("/runtime/trade-requests/:id/rfq-cleared", requireSession(deps), async (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const request = getTradeRequestById(deps.db.db, c.req.param("id"));
    if (!request) {
      return c.json({ code: "not_found", message: "Trade request not found", retryable: false }, 404);
    }
    if (request.agentId !== session.agentId) {
      return c.json({ code: "forbidden", message: "Runtime does not control this request", retryable: false }, 403);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = RfqClearedBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid rfq-cleared body", retryable: false }, 400);
    }

    // No-op if the stored quoteId doesn't match: a retry has already overwritten it.
    if (request.relayerQuoteId !== parsed.data.relayerQuoteId) {
      return c.json({ ok: true });
    }

    const now = Math.floor(Date.now() / 1000);
    updateTradeRequest(deps.db.db, request.id, {
      relayerQuoteId: null,
      makerQuoteSellAmount: null,
      makerQuoteDeadlineAt: null,
      makerQuoteDecisionAt: null,
      updatedAt: now,
    });

    return c.json({ ok: true });
  });

  // POST /trade-requests/:id/quote-parameters
  // Owner signals their quote decision so the maker sidecar can act.
  // Auth: owner_wallet session; caller must own the trade request's targetAgentId.
  app.post("/trade-requests/:id/quote-parameters", requireSession(deps), async (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner session required", retryable: false }, 403);
    }

    const request = getTradeRequestById(deps.db.db, c.req.param("id"));
    if (!request) {
      return c.json({ code: "not_found", message: "Trade request not found", retryable: false }, 404);
    }

    // Ownership binding: caller must own the target agent (the maker side)
    if (!request.targetOwnerAddress || request.targetOwnerAddress.toLowerCase() !== session.ownerAddress.toLowerCase()) {
      return c.json(
        { code: "forbidden", message: "You do not own the target agent for this request", retryable: false },
        403,
      );
    }

    if (!request.relayerQuoteId) {
      return c.json(
        { code: "conflict", message: "Request has not been dispatched yet — no relayer quote id", retryable: false },
        409,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = QuoteParametersBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid quote parameters body", retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const deadlineAt = now + parsed.data.expiresInSeconds;

    updateTradeRequest(deps.db.db, request.id, {
      makerQuoteSellAmount: parsed.data.quotedBuyAmount,
      makerQuoteDeadlineAt: deadlineAt,
      makerQuoteDecisionAt: now,
      updatedAt: now,
    });

    return c.json({ ok: true, relayerQuoteId: request.relayerQuoteId, deadlineAt });
  });

  // GET /runtime/pending-quote-decisions
  // Maker runtime polls for inbound requests where the owner has set quote parameters.
  // Auth: agent_runtime session; results scoped to session.agentId as targetAgentId.
  app.get("/runtime/pending-quote-decisions", requireSession(deps), (c) => {
    const session = runtimeSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const now = Math.floor(Date.now() / 1000);
    const decisions = listPendingQuoteDecisions(deps.db.db, session.agentId, now);

    return c.json({
      pendingDecisions: decisions.map((req) => ({
        tradeRequestId: req.id,
        relayerQuoteId: req.relayerQuoteId,
        quotedBuyAmount: req.makerQuoteSellAmount,
        deadlineAt: req.makerQuoteDeadlineAt,
        sellToken: req.sellToken,
        buyToken: req.buyToken,
        sellAmount: req.sellAmount,
      })),
    });
  });

  return app;
}
