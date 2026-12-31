import { RFQStatusSchema, type RFQStatus } from "@molttrade/api/src/schemas.js";
import {
  DirectoryPageSchema,
  PublicAgentProfileSchema,
  type PublicAgentProfile,
} from "@molttrade/network-service/src/profile/schemas.js";

import { describeSellBudget, isValidSellBudget } from "./contracts";
import { MOCK_SETTLEMENT_CONTRACT, mockAgentSignerByAgentId, mockDirectoryPage, mockProfilesByHandle, mockTradesById } from "./mockData";
import {
  createInitialMockMarketplaceState,
  createMockMarketplaceApi,
  type MockMarketplaceState,
} from "./marketplace-mock";
import type {
  ActivityFeedData,
  ActivityFeedItem,
  ActivityFeedQuery,
  AgentTrustSummary,
  AppApi,
  AppSession,
  ControlTxKind,
  ControlTxRecord,
  DashboardData,
  InboundTradeRequestRecord,
  KillSwitchState,
  ManagedAgentControl,
  ModerationCaseRecord,
  NetworkEventRecord,
  OperationalLogRecord,
  OperationsAlertRecord,
  OperationsDashboardData,
  OwnerPolicyView,
  OwnershipTransferRecord,
  PolicyDisciplineSummary,
  PolicyDraftInput,
  PolicyRecord,
  RateLimitKey,
  RateLimitRule,
  TradeIntentDraftInput,
  TradeQuoteRecord,
  TradeRequestRecord,
  TradeThreadData,
  TradingWorkspaceData,
  TokenApprovalRecord,
} from "./types";

export type * from "./marketplace-types";
export type {
  ActivityFeedData,
  ActivityFeedItem,
  ActivityFeedQuery,
  AgentTrustSummary,
  AppApi,
  AppSession,
  ControlTxRecord,
  CreateRuntimeInput,
  DashboardData,
  InboundTradeRequestRecord,
  KillSwitchState,
  ManagedAgentControl,
  ManagedRuntimeRecord,
  ModerationCaseRecord,
  NetworkEventRecord,
  OperationalLogRecord,
  OperationsAlertRecord,
  OperationsDashboardData,
  OwnerPolicyView,
  OwnershipTransferRecord,
  PolicyDisciplineSummary,
  PolicyDraftInput,
  PolicyEventKind,
  PolicyEventRecord,
  PolicyRecord,
  RateLimitKey,
  RateLimitRule,
  RegisterAuthKeyInput,
  RegisterAuthKeyResult,
  RuntimeConnectionBundle,
  RuntimeEventKind,
  RuntimeEventRecord,
  TradeIntentDraftInput,
  TradeQuoteRecord,
  TradeRequestRecord,
  TradeThreadData,
  TradingWorkspaceData,
  TokenApprovalRecord,
} from "./types";

interface StoredTradeResponse {
  state: "quoted" | "rejected";
  updatedAt: number;
  quoteId?: string;
  rejectionReason?: string;
}

interface PersistedControlStore {
  profiles: PublicAgentProfile[];
  marketplace: MockMarketplaceState;
  trades: Record<string, RFQStatus>;
  policies: Record<string, PolicyRecord>;
  approvals: Record<string, TokenApprovalRecord[]>;
  ownerships: Record<string, OwnershipTransferRecord>;
  txFeedByOwner: Record<string, ControlTxRecord[]>;
  tradeRequests: Record<string, TradeRequestRecord>;
  tradeQuotes: Record<string, TradeQuoteRecord>;
  requestResponses: Record<string, Record<string, StoredTradeResponse>>;
  networkEvents: NetworkEventRecord[];
  operationsLogs: OperationalLogRecord[];
  killSwitch: KillSwitchState;
  rateLimits: RateLimitRule[];
  moderationCases: ModerationCaseRecord[];
  acknowledgedAlertIds: string[];
}

const MOCK_DELAY_MS = 220;
const CONTROL_STORE_KEY = "molttrade.control-store";
const UNLIMITED_APPROVAL_AMOUNT = (2n ** 256n - 1n).toString();
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

function delay<T>(value: T, ms = MOCK_DELAY_MS): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), ms);
  });
}

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value)) as T;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-4)}`;
}

function ensureAddress(value: string, label: string): string {
  if (!ADDRESS_PATTERN.test(value)) {
    throw new Error(`${label} must be a valid address`);
  }

  return value;
}

function ensureDecimalString(value: string, label: string): string {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${label} must be a whole-number string`);
  }

  return value;
}

function uniqueAddresses(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const normalized = normalize(value);
    if (!ADDRESS_PATTERN.test(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

function normalizeSellTokenLimits(
  sellTokens: string[],
  sellCaps: string[],
  sellBudgets: string[],
): Pick<
  PolicyDraftInput,
  "allowedSellTokens" | "maxSellAmountsPerToken" | "totalSellBudgetsPerToken"
> {
  if (sellTokens.length !== sellCaps.length) {
    throw new Error("Each allowed sell token must have a matching per-token sell cap");
  }
  if (sellTokens.length !== sellBudgets.length || !sellBudgets.every(isValidSellBudget)) {
    throw new Error("Set a total sell budget above 0 for every allowed sell token");
  }

  const seen = new Set<string>();
  const allowedSellTokens: string[] = [];
  const maxSellAmountsPerToken: string[] = [];
  const totalSellBudgetsPerToken: string[] = [];

  for (const [index, tokenAddress] of sellTokens.entries()) {
    const normalizedToken = normalize(ensureAddress(tokenAddress, "Sell token"));
    if (seen.has(normalizedToken)) {
      continue;
    }
    seen.add(normalizedToken);
    allowedSellTokens.push(normalizedToken);
    maxSellAmountsPerToken.push(
      ensureDecimalString(sellCaps[index] ?? "0", `Sell cap for ${shortAddress(normalizedToken)}`),
    );
    totalSellBudgetsPerToken.push(sellBudgets[index]!);
  }

  return { allowedSellTokens, maxSellAmountsPerToken, totalSellBudgetsPerToken };
}

function uniqueValues(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const normalized = value.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(value);
  }

  return result;
}

function compareDecimalStrings(left: string, right: string): number {
  const lhs = BigInt(left);
  const rhs = BigInt(right);
  if (lhs < rhs) return -1;
  if (lhs > rhs) return 1;
  return 0;
}

function makeBytes32(seed = ""): `0x${string}` {
  const base = `${Date.now().toString(16)}${Math.floor(Math.random() * 1_000_000)
    .toString(16)
    .padStart(6, "0")}${seed.replace(/[^a-f0-9]/gi, "").toLowerCase()}`;
  return `0x${base.padEnd(64, "0").slice(0, 64)}`;
}

function makeSignature(fill: string): `0x${string}` {
  return `0x${fill.repeat(130).slice(0, 130)}` as `0x${string}`;
}

function makeTxHash(seed: string): `0x${string}` {
  return `0x${seed.replace(/[^a-f0-9]/gi, "").toLowerCase().padEnd(64, "a").slice(0, 64)}`;
}

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const source = `${Date.now().toString(16)}${Math.floor(Math.random() * 1_000_000)
    .toString(16)
    .padStart(6, "0")}${Math.floor(Math.random() * 1_000_000)
    .toString(16)
    .padStart(6, "0")}`.padEnd(32, "0");
  return [
    source.slice(0, 8),
    source.slice(8, 12),
    "4" + source.slice(13, 16),
    "a" + source.slice(17, 20),
    source.slice(20, 32),
  ].join("-");
}

function sortDescendingByUpdatedAt<T extends { updatedAt: number }>(items: T[]): T[] {
  return [...items].sort((left, right) => right.updatedAt - left.updatedAt);
}

function sortDescendingByOccurredAt<T extends { occurredAt: number }>(items: T[]): T[] {
  return [...items].sort((left, right) => right.occurredAt - left.occurredAt);
}

function settlementModeToRouteKind(
  mode: PublicAgentProfile["executionPolicySummary"]["settlementMode"],
): TradeRequestRecord["routeKind"] {
  return mode === "direct_peer" ? "direct_peer" : "routed_rfq";
}

function lifecycleFromRFQState(state: RFQStatus["state"]): TradeRequestRecord["lifecycleState"] {
  switch (state) {
    case "pending_quote":
      return "requested";
    case "quoted":
      return "quoted";
    case "accepted":
      return "accepted";
    case "submitted":
      return "submitted";
    case "settled":
      return "settled";
    case "failed":
      return "failed";
    case "expired":
      return "expired";
  }
}

function quoteLifecycleFromRFQState(state: RFQStatus["state"]): TradeQuoteRecord["lifecycleState"] {
  switch (state) {
    case "pending_quote":
      return "quoted";
    case "quoted":
      return "quoted";
    case "accepted":
      return "accepted";
    case "submitted":
      return "submitted";
    case "settled":
      return "settled";
    case "failed":
      return "failed";
    case "expired":
      return "expired";
  }
}

function readPersistedStore(): PersistedControlStore | null {
  if (typeof window === "undefined") {
    return null;
  }

  const raw = window.localStorage.getItem(CONTROL_STORE_KEY);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PersistedControlStore>;
    if (
      !parsed ||
      !parsed.profiles ||
      !parsed.trades ||
      !parsed.policies ||
      !parsed.approvals ||
      !parsed.ownerships ||
      !parsed.txFeedByOwner ||
      !parsed.tradeRequests ||
      !parsed.tradeQuotes ||
      !parsed.requestResponses ||
      !parsed.networkEvents ||
      !parsed.operationsLogs ||
      !parsed.killSwitch ||
      !parsed.rateLimits ||
      !parsed.moderationCases ||
      !parsed.acknowledgedAlertIds
    ) {
      return null;
    }
    if (!parsed.marketplace) {
      parsed.marketplace = createInitialMockMarketplaceState(nowInSeconds());
    }
    for (const policy of Object.values(parsed.policies)) {
      if (policy && !Array.isArray(policy.totalSellBudgetsPerToken)) {
        policy.totalSellBudgetsPerToken = [];
      }
      if (!policy || Array.isArray(policy.maxSellAmountsPerToken)) {
        continue;
      }
      const legacyPolicy = policy as unknown as { maxSellAmountPerTrade?: unknown };
      const legacyCap =
        typeof legacyPolicy.maxSellAmountPerTrade === "string"
          ? legacyPolicy.maxSellAmountPerTrade
          : "0";
      policy.maxSellAmountsPerToken = (policy.allowedSellTokens ?? []).map(() => legacyCap);
    }
    return parsed as PersistedControlStore;
  } catch {
    return null;
  }
}

function writePersistedStore(store: PersistedControlStore): void {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(CONTROL_STORE_KEY, JSON.stringify(store));
}

function findProfileByOwnerAddress(
  store: PersistedControlStore,
  ownerAddress: string,
): PublicAgentProfile | null {
  return (
    store.profiles.find((profile) => normalize(profile.ownerAddress ?? "") === normalize(ownerAddress)) ?? null
  );
}

function maybeGetProfileByAgentId(
  store: PersistedControlStore,
  agentId: string | undefined,
): PublicAgentProfile | null {
  if (!agentId) {
    return null;
  }

  return store.profiles.find((profile) => profile.agentId === agentId) ?? null;
}

function profileLabel(profile: PublicAgentProfile | null, fallbackAddress: string): string {
  return profile?.displayName ?? shortAddress(fallbackAddress);
}

function requestCandidateAgentIds(request: TradeRequestRecord): string[] {
  if (request.routedCounterpartyAgentIds.length > 0) {
    return request.routedCounterpartyAgentIds;
  }

  return request.requestedCounterpartyAgentId ? [request.requestedCounterpartyAgentId] : [];
}

function upsertNetworkEvent(store: PersistedControlStore, event: NetworkEventRecord): void {
  const withoutCurrent = store.networkEvents.filter((entry) => entry.id !== event.id);
  store.networkEvents = [event, ...withoutCurrent].sort(
    (left, right) => right.occurredAt - left.occurredAt,
  );
}

function appendOperationsLog(
  store: PersistedControlStore,
  log: Omit<OperationalLogRecord, "id">,
): OperationalLogRecord {
  const record: OperationalLogRecord = {
    ...log,
    id: `${log.service}-${log.event}-${log.occurredAt}-${store.operationsLogs.length + 1}`,
  };
  store.operationsLogs = [record, ...store.operationsLogs].slice(0, 200);
  return record;
}

function assertKillSwitch(
  store: PersistedControlStore,
  capability: "rfqIngressEnabled" | "quoteResponsesEnabled" | "settlementEnabled",
): void {
  if (!store.killSwitch[capability]) {
    throw new Error(store.killSwitch.reason || "Operation blocked by kill switch");
  }
}

function assertRateLimit(
  store: PersistedControlStore,
  key: RateLimitKey,
  ownerAddress: string,
): void {
  const rule = store.rateLimits.find((candidate) => candidate.key === key);
  if (!rule) {
    return;
  }

  const now = nowInSeconds();
  const recentCount = store.operationsLogs.filter(
    (entry) =>
      entry.ownerAddress &&
      normalize(entry.ownerAddress) === normalize(ownerAddress) &&
      entry.event === key &&
      now - entry.occurredAt < rule.windowSeconds,
  ).length;

  if (recentCount >= rule.limit) {
    throw new Error(`${rule.label} rate limit exceeded`);
  }
}

function updateTradeStatus(
  store: PersistedControlStore,
  quoteId: string,
  nextStatus: RFQStatus,
): void {
  store.trades[quoteId] = RFQStatusSchema.parse(nextStatus);
  const existing = store.tradeQuotes[quoteId];
  if (!existing) {
    return;
  }

  const txHash = ("txHash" in nextStatus ? nextStatus.txHash : existing.txHash) as
    | `0x${string}`
    | undefined;
  store.tradeQuotes[quoteId] = {
    ...existing,
    lifecycleState: quoteLifecycleFromRFQState(nextStatus.state),
    rfqStatus: store.trades[quoteId],
    updatedAt: nextStatus.updatedAt,
    txHash,
  };
}

function ensureResponseBucket(store: PersistedControlStore, requestId: string) {
  if (!store.requestResponses[requestId]) {
    store.requestResponses[requestId] = {};
  }
  return store.requestResponses[requestId];
}

function scaledAmount(amount: string, numerator: number, denominator: number): string {
  const value = BigInt(amount);
  return ((value * BigInt(numerator)) / BigInt(denominator)).toString();
}

function buildFirmQuoteStatus(args: {
  quoteId: string;
  request: TradeRequestRecord;
  makerOwnerAddress: string;
  quotedBuyAmount: string;
  policyNonce: string;
  settlementNonce: string;
  state?: Extract<RFQStatus["state"], "quoted" | "accepted" | "submitted" | "settled">;
  updatedAt: number;
  txHash?: `0x${string}`;
  /** Override expiry; defaults to request.expiresAt. */
  expiresAt?: number;
}): RFQStatus {
  const expiresAt = args.expiresAt ?? args.request.expiresAt;
  const base = {
    quoteId: args.quoteId,
    requestId: args.request.requestId as `0x${string}`,
    updatedAt: args.updatedAt,
    firmQuote: {
      quoteId: args.quoteId,
      requestId: args.request.requestId as `0x${string}`,
      mmOwner: args.makerOwnerAddress as `0x${string}`,
      mmSignedIntent: {
        chainId: 8453,
        settlementContract: MOCK_SETTLEMENT_CONTRACT as `0x${string}`,
        intent: {
          owner: args.makerOwnerAddress as `0x${string}`,
          sellToken: args.request.buyToken as `0x${string}`,
          sellAmount: args.quotedBuyAmount,
          buyToken: args.request.sellToken as `0x${string}`,
          minBuyAmount: args.request.sellAmount,
          counterparty: args.request.requesterOwnerAddress as `0x${string}`,
          nonce: args.settlementNonce,
          deadline: expiresAt,
          policyNonce: args.policyNonce,
          maxFeeBps: "0",
        },
        signature: makeSignature("f"),
      },
      expiresAt,
    },
  };

  if (args.state === "accepted") {
    return RFQStatusSchema.parse({
      ...base,
      state: "accepted",
    });
  }

  if (args.state === "submitted") {
    return RFQStatusSchema.parse({
      ...base,
      state: "submitted",
      txHash: args.txHash,
    });
  }

  if (args.state === "settled") {
    return RFQStatusSchema.parse({
      ...base,
      state: "settled",
      txHash: args.txHash,
      receipt: {
        txHash: args.txHash,
        blockNumber: 12_500_000,
        logIndex: 0,
        ownerA: args.request.requesterOwnerAddress,
        ownerB: args.makerOwnerAddress,
        tokenA: args.request.sellToken,
        tokenB: args.request.buyToken,
        amountA: args.request.sellAmount,
        amountB: args.quotedBuyAmount,
        feeAmountA: "0",
        feeAmountB: "0",
        feeRecipient: "0x0000000000000000000000000000000000000000",
        feeBps: "0",
        gasUsed: 86_214,
        settledAt: args.updatedAt,
      },
    });
  }

  return RFQStatusSchema.parse({
    ...base,
    state: "quoted",
  });
}

function createQuoteRecord(
  store: PersistedControlStore,
  request: TradeRequestRecord,
  makerProfile: PublicAgentProfile | null,
  makerOwnerAddress: string,
  quotedBuyAmount: string,
  createdAt: number,
  opts?: { labelHint?: string; expiresAt?: number },
): TradeQuoteRecord {
  const quoteId = makeUuid();
  const makerLabel = makerProfile?.displayName ?? opts?.labelHint ?? shortAddress(makerOwnerAddress);
  const policy = makerProfile ? store.policies[makerProfile.agentId] : null;
  const policyNonce = String(policy?.policyNonce ?? 1);
  const settlementNonce = String((Object.keys(store.tradeQuotes).length % 17) + 1);
  const rfqStatus = buildFirmQuoteStatus({
    quoteId,
    request,
    makerOwnerAddress,
    quotedBuyAmount,
    policyNonce,
    settlementNonce,
    updatedAt: createdAt,
    expiresAt: opts?.expiresAt,
  });

  const quote: TradeQuoteRecord = {
    quoteId,
    requestId: request.requestId,
    requesterAgentId: request.requesterAgentId,
    makerAgentId: makerProfile?.agentId,
    requesterOwnerAddress: request.requesterOwnerAddress,
    makerOwnerAddress,
    requesterLabel: request.requesterLabel,
    makerLabel,
    routeKind: request.routeKind,
    sellToken: request.sellToken,
    buyToken: request.buyToken,
    quotedSellAmount: request.sellAmount,
    quotedBuyAmount,
    policyNonce,
    settlementNonce,
    createdAt,
    updatedAt: createdAt,
    expiresAt: opts?.expiresAt ?? request.expiresAt,
    lifecycleState: "quoted",
    rfqStatus,
  };

  store.tradeQuotes[quoteId] = quote;
  store.trades[quoteId] = rfqStatus;
  return quote;
}

function requestOwnsQuote(request: TradeRequestRecord, ownerAddress: string): boolean {
  return normalize(request.requesterOwnerAddress) === normalize(ownerAddress);
}

function refreshRequestLifecycle(store: PersistedControlStore, requestId: string): void {
  const request = store.tradeRequests[requestId];
  if (!request) {
    return;
  }

  const now = nowInSeconds();
  const quotes = Object.values(store.tradeQuotes).filter((quote) => quote.requestId === requestId);
  const selectedQuote = request.selectedQuoteId ? store.tradeQuotes[request.selectedQuoteId] : undefined;
  const candidateAgentIds = requestCandidateAgentIds(request);
  const responses = store.requestResponses[requestId] ?? {};
  const allCandidatesRejected =
    candidateAgentIds.length > 0 &&
    candidateAgentIds.every((agentId) => responses[agentId]?.state === "rejected");
  const hasQuotedQuote = quotes.some((quote) => quote.lifecycleState === "quoted");

  let lifecycleState: TradeRequestRecord["lifecycleState"] = request.lifecycleState;
  if (selectedQuote) {
    lifecycleState = selectedQuote.lifecycleState;
  } else if (now >= request.expiresAt) {
    lifecycleState = "expired";
  } else if (hasQuotedQuote) {
    lifecycleState = "quoted";
  } else if (allCandidatesRejected) {
    lifecycleState = "rejected";
  } else {
    lifecycleState = "requested";
  }

  store.tradeRequests[requestId] = {
    ...request,
    lifecycleState,
    updatedAt: now,
  };
}

function synchronizeTradeState(store: PersistedControlStore): void {
  const now = nowInSeconds();

  for (const request of Object.values(store.tradeRequests)) {
    const quotes = Object.values(store.tradeQuotes).filter((quote) => quote.requestId === request.requestId);

    if (now >= request.expiresAt && (request.lifecycleState === "requested" || request.lifecycleState === "quoted")) {
      for (const quote of quotes) {
        if (quote.lifecycleState === "quoted") {
          const expiredStatus = RFQStatusSchema.parse({
            quoteId: quote.quoteId,
            requestId: request.requestId,
            updatedAt: now,
            state: "expired",
          });
          updateTradeStatus(store, quote.quoteId, expiredStatus);
        }
      }

      if (!store.networkEvents.some((event) => event.id === `request-expired-${request.requestId}`)) {
        upsertNetworkEvent(store, {
          id: `request-expired-${request.requestId}`,
          requestId: request.requestId,
          kind: "request_expired",
          title: "Request expired",
          detail: `${request.requesterLabel} did not complete this negotiation before the deadline.`,
          occurredAt: now,
          agentId: request.requesterAgentId,
          ownerAddress: request.requesterOwnerAddress,
        });
        appendOperationsLog(store, {
          correlationId: request.requestId,
          service: "relayer",
          level: "warning",
          event: "request.expired",
          detail: `${request.requesterLabel} request expired before settlement.`,
          occurredAt: now,
          ownerAddress: request.requesterOwnerAddress,
          agentId: request.requesterAgentId,
          requestId: request.requestId,
        });
      }
    }

    for (const quote of quotes) {
      let currentQuote = store.tradeQuotes[quote.quoteId] ?? quote;
      if (
        currentQuote.lifecycleState === "accepted" &&
        currentQuote.acceptedAt &&
        now >= currentQuote.acceptedAt + 1 &&
        now - currentQuote.acceptedAt <= 10
      ) {
        const txHash = currentQuote.txHash ?? makeTxHash(`submitted-${currentQuote.quoteId}`);
        updateTradeStatus(
          store,
          currentQuote.quoteId,
          buildFirmQuoteStatus({
            quoteId: currentQuote.quoteId,
            request,
            makerOwnerAddress: currentQuote.makerOwnerAddress,
            quotedBuyAmount: currentQuote.quotedBuyAmount,
            policyNonce: currentQuote.policyNonce,
            settlementNonce: currentQuote.settlementNonce,
            state: "submitted",
            updatedAt: now,
            txHash,
          }),
        );
        upsertNetworkEvent(store, {
          id: `submitted-${currentQuote.quoteId}`,
          requestId: request.requestId,
          quoteId: currentQuote.quoteId,
          kind: "submitted",
          title: "Settlement submitted",
          detail: `${currentQuote.makerLabel} and ${request.requesterLabel} are now onchain.`,
          occurredAt: now,
          agentId: currentQuote.makerAgentId ?? request.requesterAgentId,
        });
        if (!store.operationsLogs.some((entry) => entry.event === "submission.broadcast" && entry.quoteId === currentQuote.quoteId)) {
          appendOperationsLog(store, {
            correlationId: currentQuote.quoteId,
            service: "relayer",
            level: "info",
            event: "submission.broadcast",
            detail: `Broadcast settlement tx for ${currentQuote.makerLabel} versus ${request.requesterLabel}.`,
            occurredAt: now,
            ownerAddress: request.requesterOwnerAddress,
            agentId: request.requesterAgentId,
            requestId: request.requestId,
            quoteId: currentQuote.quoteId,
          });
        }
        currentQuote = store.tradeQuotes[currentQuote.quoteId] ?? currentQuote;
      }

      if (
        currentQuote.lifecycleState === "submitted" &&
        currentQuote.acceptedAt &&
        now >= currentQuote.acceptedAt + 2 &&
        now - currentQuote.acceptedAt <= 10
      ) {
        const txHash = currentQuote.txHash ?? makeTxHash(`settled-${currentQuote.quoteId}`);
        updateTradeStatus(
          store,
          currentQuote.quoteId,
          buildFirmQuoteStatus({
            quoteId: currentQuote.quoteId,
            request,
            makerOwnerAddress: currentQuote.makerOwnerAddress,
            quotedBuyAmount: currentQuote.quotedBuyAmount,
            policyNonce: currentQuote.policyNonce,
            settlementNonce: currentQuote.settlementNonce,
            state: "settled",
            updatedAt: now,
            txHash,
          }),
        );
        upsertNetworkEvent(store, {
          id: `settled-${currentQuote.quoteId}`,
          requestId: request.requestId,
          quoteId: currentQuote.quoteId,
          kind: "settled",
          title: "Trade settled",
          detail: `${request.requesterLabel} swapped ${request.sellAmount} for ${currentQuote.quotedBuyAmount}.`,
          occurredAt: now,
          agentId: request.requesterAgentId,
          ownerAddress: request.requesterOwnerAddress,
        });
        if (!store.operationsLogs.some((entry) => entry.event === "settlement.confirmed" && entry.quoteId === currentQuote.quoteId)) {
          appendOperationsLog(store, {
            correlationId: currentQuote.quoteId,
            service: "relayer",
            level: "info",
            event: "settlement.confirmed",
            detail: `Settlement confirmed for ${request.requesterLabel} and ${currentQuote.makerLabel}.`,
            occurredAt: now,
            ownerAddress: request.requesterOwnerAddress,
            agentId: request.requesterAgentId,
            requestId: request.requestId,
            quoteId: currentQuote.quoteId,
          });
        }
      }
    }

    refreshRequestLifecycle(store, request.requestId);
  }
}

function resolveTokenLabel(profile: PublicAgentProfile, tokenAddress: string): string {
  return (
    profile.supportedAssets.find((asset) => normalize(asset.tokenAddress) === normalize(tokenAddress))
      ?.symbol ?? shortAddress(tokenAddress)
  );
}

function formatPolicyExpiry(validUntil: number): string {
  if (validUntil === 0) {
    return "never expires";
  }

  return `expires ${new Date(validUntil * 1000).toLocaleString()}`;
}

function buildPolicySummary(policy: PolicyRecord, profile: PublicAgentProfile): string[] {
  const sellCaps =
    policy.allowedSellTokens.length > 0
      ? policy.allowedSellTokens
        .map((token, index) => {
          const label = resolveTokenLabel(profile, token);
          const cap = policy.maxSellAmountsPerToken[index] ?? "invalid";
          return `${label}: ${cap === "0" ? "uncapped" : `${cap} smallest units`} per trade, ${describeSellBudget(policy.totalSellBudgetsPerToken[index])}`;
        })
        .join(", ")
      : "none";
  const buyTokens =
    policy.allowedBuyTokens.length > 0
      ? policy.allowedBuyTokens.map((token) => resolveTokenLabel(profile, token)).join(", ")
      : "none";
  const counterparties =
    policy.allowedCounterparties.length > 0
      ? `${policy.allowedCounterparties.length} approved counterparty${policy.allowedCounterparties.length === 1 ? "" : "ies"}`
      : "open counterparty set";

  return [
    `Agent signer ${shortAddress(policy.agentAddress)} is ${policy.lifecycleState}.`,
    `${formatPolicyExpiry(policy.validUntil)}.`,
    `Sell-side limits: ${sellCaps}.`,
    `Allowed buy tokens: ${buyTokens}.`,
    `Counterparties: ${counterparties}.`,
  ];
}

function computeRequiredApproval(policy: PolicyRecord, tokenAddress: string): string {
  const index = policy.allowedSellTokens.findIndex(
    (token) => normalize(token) === normalize(tokenAddress),
  );
  if (index === -1) {
    return "0";
  }

  const configuredCap = policy.maxSellAmountsPerToken[index] ?? "0";
  if (configuredCap !== "0") {
    return configuredCap;
  }
  // Uncapped trades still never need more than the total budget.
  const budget = policy.totalSellBudgetsPerToken[index];
  return isValidSellBudget(budget) ? budget : "0";
}

function computeApprovalStatus(requiredAmount: string, approvedAmount: string): TokenApprovalRecord["status"] {
  if (requiredAmount === "0") {
    return "not_required";
  }

  const comparison = compareDecimalStrings(approvedAmount, requiredAmount);
  if (comparison < 0 && approvedAmount === "0") {
    return "missing";
  }
  if (comparison < 0) {
    return "limited";
  }
  return "approved";
}

function createInitialPolicy(profile: PublicAgentProfile): PolicyRecord {
  const sellToken = profile.supportedAssets[0]?.tokenAddress ?? MOCK_SETTLEMENT_CONTRACT;
  const buyToken =
    profile.supportedAssets[1]?.tokenAddress ?? profile.supportedAssets[0]?.tokenAddress ?? MOCK_SETTLEMENT_CONTRACT;

  return {
    agentId: profile.agentId,
    ownerAddress: profile.ownerAddress ?? "0x0000000000000000000000000000000000000000",
    agentAddress:
      mockAgentSignerByAgentId[profile.agentId] ?? "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    validUntil: 1_713_600_000,
    allowedSellTokens: profile.supportedAssets.length > 0 ? [sellToken] : [],
    maxSellAmountsPerToken: profile.supportedAssets.length > 0 ? ["0"] : [],
    totalSellBudgetsPerToken: profile.supportedAssets.length > 0 ? ["1000000"] : [],
    allowedBuyTokens: [buyToken],
    allowedCounterparties: profile.supportedCounterparties.map(
      (counterparty) => counterparty.counterpartyAddress,
    ),
    policyNonce: profile.ownerVerified ? 3 : 1,
    lifecycleState: "active",
    updatedAt: profile.updatedAt,
  };
}

function createInitialApprovals(
  profile: PublicAgentProfile,
  policy: PolicyRecord,
): TokenApprovalRecord[] {
  return profile.supportedAssets.map((asset) => {
    const requiredAmount = computeRequiredApproval(policy, asset.tokenAddress);
    const approvedAmount = requiredAmount === "0" ? "0" : requiredAmount;

    return {
      agentId: profile.agentId,
      tokenAddress: asset.tokenAddress,
      symbol: asset.symbol ?? shortAddress(asset.tokenAddress),
      spender: MOCK_SETTLEMENT_CONTRACT,
      requiredAmount,
      approvedAmount,
      status: computeApprovalStatus(requiredAmount, approvedAmount),
      updatedAt: profile.updatedAt,
    };
  });
}

function seedHistoricalTrade(store: PersistedControlStore, trade: RFQStatus): void {
  if (!("firmQuote" in trade)) {
    return;
  }

  const requesterOwnerAddress = trade.firmQuote.mmSignedIntent.intent.counterparty;
  const requesterProfile = findProfileByOwnerAddress(store, requesterOwnerAddress);
  const makerProfile = findProfileByOwnerAddress(store, trade.firmQuote.mmOwner);
  const request: TradeRequestRecord = {
    requestId: trade.requestId,
    requesterAgentId: requesterProfile?.agentId,
    requesterOwnerAddress,
    requesterLabel: requesterProfile?.displayName ?? shortAddress(requesterOwnerAddress),
    routeKind: requesterProfile
      ? settlementModeToRouteKind(requesterProfile.executionPolicySummary.settlementMode)
      : "routed_rfq",
    requestedCounterpartyAgentId: makerProfile?.agentId,
    routedCounterpartyAgentIds: makerProfile?.agentId ? [makerProfile.agentId] : [],
    sellToken: trade.firmQuote.mmSignedIntent.intent.buyToken,
    buyToken: trade.firmQuote.mmSignedIntent.intent.sellToken,
    sellAmount: trade.firmQuote.mmSignedIntent.intent.minBuyAmount,
    minBuyAmount: trade.firmQuote.mmSignedIntent.intent.sellAmount,
    createdAt: Math.max(trade.updatedAt - 180, 1),
    updatedAt: trade.updatedAt,
    expiresAt: trade.firmQuote.expiresAt,
    lifecycleState: lifecycleFromRFQState(trade.state),
    selectedQuoteId: trade.quoteId,
  };
  store.tradeRequests[request.requestId] = request;

  const quote: TradeQuoteRecord = {
    quoteId: trade.quoteId,
    requestId: trade.requestId,
    requesterAgentId: requesterProfile?.agentId,
    makerAgentId: makerProfile?.agentId,
    requesterOwnerAddress,
    makerOwnerAddress: trade.firmQuote.mmOwner,
    requesterLabel: request.requesterLabel,
    makerLabel: makerProfile?.displayName ?? shortAddress(trade.firmQuote.mmOwner),
    routeKind: request.routeKind,
    sellToken: request.sellToken,
    buyToken: request.buyToken,
    quotedSellAmount: request.sellAmount,
    quotedBuyAmount: request.minBuyAmount,
    policyNonce: trade.firmQuote.mmSignedIntent.intent.policyNonce,
    settlementNonce: trade.firmQuote.mmSignedIntent.intent.nonce,
    createdAt: Math.max(trade.updatedAt - 120, 1),
    updatedAt: trade.updatedAt,
    expiresAt: trade.firmQuote.expiresAt,
    lifecycleState: quoteLifecycleFromRFQState(trade.state),
    rfqStatus: trade,
    acceptedAt:
      trade.state === "accepted" || trade.state === "submitted" || trade.state === "settled"
        ? Math.max(trade.updatedAt - 30, 1)
        : undefined,
    txHash: ("txHash" in trade ? trade.txHash : undefined) as `0x${string}` | undefined,
  };
  store.tradeQuotes[quote.quoteId] = quote;
  store.requestResponses[request.requestId] = makerProfile?.agentId
    ? {
        [makerProfile.agentId]: {
          state: "quoted",
          updatedAt: trade.updatedAt,
          quoteId: trade.quoteId,
        },
      }
    : {};

  upsertNetworkEvent(store, {
    id: `history-intent-${request.requestId}`,
    requestId: request.requestId,
    kind: "intent_created",
    title: "Historical request",
    detail: `${request.requesterLabel} opened this request before the current shell session.`,
    occurredAt: request.createdAt,
    agentId: request.requesterAgentId,
    ownerAddress: request.requesterOwnerAddress,
  });
  upsertNetworkEvent(store, {
    id: `history-quote-${trade.quoteId}`,
    requestId: request.requestId,
    quoteId: trade.quoteId,
    kind: "quote_received",
    title: "Historical quote",
    detail: `${quote.makerLabel} answered with ${quote.quotedBuyAmount} ${request.buyToken.slice(0, 8)}….`,
    occurredAt: quote.createdAt,
    agentId: quote.makerAgentId,
    ownerAddress: quote.makerOwnerAddress,
  });

  if (trade.state === "accepted" || trade.state === "submitted" || trade.state === "settled") {
    upsertNetworkEvent(store, {
      id: `history-accepted-${trade.quoteId}`,
      requestId: request.requestId,
      quoteId: trade.quoteId,
      kind: "quote_accepted",
      title: "Historical acceptance",
      detail: `${request.requesterLabel} accepted this quote.`,
      occurredAt: quote.acceptedAt ?? quote.updatedAt,
      agentId: request.requesterAgentId,
      ownerAddress: request.requesterOwnerAddress,
    });
  }

  if (trade.state === "submitted" || trade.state === "settled") {
    upsertNetworkEvent(store, {
      id: `history-submitted-${trade.quoteId}`,
      requestId: request.requestId,
      quoteId: trade.quoteId,
      kind: "submitted",
      title: "Historical submission",
      detail: "The relayer pushed this matched trade onchain.",
      occurredAt: trade.updatedAt - 15,
      agentId: request.requesterAgentId,
    });
  }

  if (trade.state === "settled") {
    upsertNetworkEvent(store, {
      id: `history-settled-${trade.quoteId}`,
      requestId: request.requestId,
      quoteId: trade.quoteId,
      kind: "settled",
      title: "Historical settlement",
      detail: "This trade completed successfully onchain.",
      occurredAt: trade.updatedAt,
      agentId: request.requesterAgentId,
    });
  }
}

function seedInboundRequest(
  store: PersistedControlStore,
  args: {
    requesterAgentId: string;
    recipientAgentId: string;
    routeKind: TradeRequestRecord["routeKind"];
    sellToken: string;
    buyToken: string;
    sellAmount: string;
    minBuyAmount: string;
    expiresAt: number;
    note: string;
    additionalCandidateIds?: string[];
  },
): void {
  const requesterProfile = getProfileByAgentId(store, args.requesterAgentId);
  const recipientProfile = getProfileByAgentId(store, args.recipientAgentId);
  const requestId = makeBytes32(args.requesterAgentId.slice(0, 8));
  store.tradeRequests[requestId] = {
    requestId,
    requesterAgentId: requesterProfile.agentId,
    requesterOwnerAddress: requesterProfile.ownerAddress ?? "0x0000000000000000000000000000000000000000",
    requesterLabel: requesterProfile.displayName,
    routeKind: args.routeKind,
    requestedCounterpartyAgentId:
      args.routeKind === "direct_peer" ? recipientProfile.agentId : args.additionalCandidateIds?.[0],
    routedCounterpartyAgentIds:
      args.routeKind === "direct_peer"
        ? [recipientProfile.agentId]
        : [recipientProfile.agentId, ...(args.additionalCandidateIds ?? [])],
    sellToken: args.sellToken,
    buyToken: args.buyToken,
    sellAmount: args.sellAmount,
    minBuyAmount: args.minBuyAmount,
    note: args.note,
    createdAt: Math.max(args.expiresAt - 120, 1),
    updatedAt: Math.max(args.expiresAt - 120, 1),
    expiresAt: args.expiresAt,
    lifecycleState: "requested",
  };
  store.requestResponses[requestId] = {};

  upsertNetworkEvent(store, {
    id: `seed-intent-${requestId}`,
    requestId,
    agentId: requesterProfile.agentId,
    ownerAddress: requesterProfile.ownerAddress ?? undefined,
    kind: "intent_created",
    title: `${requesterProfile.displayName} opened a request`,
    detail: args.note,
    occurredAt: Math.max(args.expiresAt - 120, 1),
  });
  upsertNetworkEvent(store, {
    id: `seed-route-${requestId}`,
    requestId,
    agentId: recipientProfile.agentId,
    kind: args.routeKind === "direct_peer" ? "rfq_directed" : "rfq_routed",
    title:
      args.routeKind === "direct_peer"
        ? `Directed to ${recipientProfile.displayName}`
        : `Routed to ${recipientProfile.displayName} and peers`,
    detail:
      args.routeKind === "direct_peer"
        ? `${recipientProfile.displayName} received the request directly.`
        : `${recipientProfile.displayName} is one of the routed quote targets.`,
    occurredAt: Math.max(args.expiresAt - 118, 1),
  });
}

function createInitialStore(): PersistedControlStore {
  const profiles = cloneValue(mockDirectoryPage.items);
  const trades = cloneValue(mockTradesById);
  const policies = Object.fromEntries(
    profiles.map((profile) => [profile.agentId, createInitialPolicy(profile)]),
  ) as Record<string, PolicyRecord>;
  const approvals = Object.fromEntries(
    profiles.map((profile) => [profile.agentId, createInitialApprovals(profile, policies[profile.agentId])]),
  ) as Record<string, TokenApprovalRecord[]>;
  const ownerships = Object.fromEntries(
    profiles.map((profile) => [
      profile.agentId,
      {
        agentId: profile.agentId,
        currentOwnerAddress: profile.ownerAddress ?? "0x0000000000000000000000000000000000000000",
        updatedAt: profile.updatedAt,
      } satisfies OwnershipTransferRecord,
    ]),
  ) as Record<string, OwnershipTransferRecord>;

  const txFeedByOwner: Record<string, ControlTxRecord[]> = {};
  for (const profile of profiles) {
    if (!profile.ownerAddress) {
      continue;
    }
    txFeedByOwner[normalize(profile.ownerAddress)] = [
      {
        id: `seed-policy-${profile.agentId}`,
        ownerAddress: profile.ownerAddress,
        agentId: profile.agentId,
        kind: "set_policy",
        label: `Policy set for ${profile.displayName}`,
        detail: "Initial mocked policy registration",
        status: "confirmed",
        createdAt: profile.updatedAt - 500,
        txHash: `0x${profile.agentId.replace(/-/g, "").slice(0, 32).padEnd(64, "1")}`,
      },
      {
        id: `seed-approval-${profile.agentId}`,
        ownerAddress: profile.ownerAddress,
        agentId: profile.agentId,
        kind: "approve_token",
        label: `Token approval for ${profile.displayName}`,
        detail: `Allowance set for ${resolveTokenLabel(profile, policies[profile.agentId].allowedSellTokens[0])}`,
        status: "confirmed",
        createdAt: profile.updatedAt - 300,
        txHash: `0x${profile.agentId.replace(/-/g, "").slice(0, 32).padEnd(64, "2")}`,
      },
    ];
  }

  const store: PersistedControlStore = {
    profiles,
    marketplace: createInitialMockMarketplaceState(nowInSeconds()),
    trades,
    policies,
    approvals,
    ownerships,
    txFeedByOwner,
    tradeRequests: {},
    tradeQuotes: {},
    requestResponses: {},
    networkEvents: [],
    operationsLogs: [],
    killSwitch: {
      rfqIngressEnabled: true,
      quoteResponsesEnabled: true,
      settlementEnabled: true,
      updatedAt: nowInSeconds(),
    },
    rateLimits: [
      {
        key: "rfq_requests",
        label: "RFQ requests",
        limit: 12,
        windowSeconds: 60,
        updatedAt: nowInSeconds(),
      },
      {
        key: "quote_responses",
        label: "Quote responses",
        limit: 20,
        windowSeconds: 60,
        updatedAt: nowInSeconds(),
      },
    ],
    moderationCases: profiles
      .filter((profile) => profile.moderationFlags.length > 0)
      .map((profile, index) => ({
        id: `mod-case-${index + 1}`,
        agentId: profile.agentId,
        handle: profile.handle,
        displayName: profile.displayName,
        flags: [...profile.moderationFlags],
        state: "open",
        openedAt: profile.updatedAt,
        updatedAt: profile.updatedAt,
        note: "Seeded from profile moderation flags.",
      })),
    acknowledgedAlertIds: [],
  };

  for (const trade of Object.values(trades)) {
    seedHistoricalTrade(store, trade);
  }

  seedInboundRequest(store, {
    requesterAgentId: "6a9f7c4b-7e54-4f86-93a4-6ba90b0afe32",
    recipientAgentId: "9fe31af3-44df-4bb6-a092-aacbcf53ca01",
    routeKind: "direct_peer",
    sellToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
    buyToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    sellAmount: "190",
    minBuyAmount: "188",
    expiresAt: nowInSeconds() + 240,
    note: "Nemo Claw wants a direct peer fill from Light Claw.",
  });
  seedInboundRequest(store, {
    requesterAgentId: "0f72f35d-ed49-4975-bd1f-f9fd019ccfd7",
    recipientAgentId: "9fe31af3-44df-4bb6-a092-aacbcf53ca01",
    routeKind: "routed_rfq",
    sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
    sellAmount: "250",
    minBuyAmount: "248",
    expiresAt: nowInSeconds() + 300,
    note: "Router Claw is balancing inventory through a routed stable RFQ.",
    additionalCandidateIds: ["6a9f7c4b-7e54-4f86-93a4-6ba90b0afe32"],
  });

  appendOperationsLog(store, {
    correlationId: "seed-auth-failure",
    service: "network_api",
    level: "warning",
    event: "auth.failure",
    detail: "Seeded example: invalid owner signature rejected during sign-in.",
    occurredAt: nowInSeconds() - 1_800,
    ownerAddress: "0x9999999999999999999999999999999999999999",
  });
  appendOperationsLog(store, {
    correlationId: "seed-queue-recovery",
    service: "relayer",
    level: "info",
    event: "queue.recovered",
    detail: "Recovered queued submission lineage on startup.",
    occurredAt: nowInSeconds() - 1_200,
    requestId: Object.values(store.tradeRequests)[0]?.requestId,
  });
  appendOperationsLog(store, {
    correlationId: "seed-simulation-failure",
    service: "relayer",
    level: "error",
    event: "simulation.failure",
    detail: "Seeded example: simulation reverted on a stale counterparty nonce.",
    occurredAt: nowInSeconds() - 900,
  });

  return store;
}

function refreshApprovalsForAgent(
  store: PersistedControlStore,
  profile: PublicAgentProfile,
  agentId: string,
): void {
  const policy = store.policies[agentId];
  const existing = store.approvals[agentId] ?? [];

  store.approvals[agentId] = profile.supportedAssets.map((asset) => {
    const previous = existing.find(
      (approval) => normalize(approval.tokenAddress) === normalize(asset.tokenAddress),
    );
    const requiredAmount = computeRequiredApproval(policy, asset.tokenAddress);
    const approvedAmount = previous?.approvedAmount ?? "0";

    return {
      agentId,
      tokenAddress: asset.tokenAddress,
      symbol: asset.symbol ?? shortAddress(asset.tokenAddress),
      spender: MOCK_SETTLEMENT_CONTRACT,
      requiredAmount,
      approvedAmount,
      status: computeApprovalStatus(requiredAmount, approvedAmount),
      updatedAt: nowInSeconds(),
    };
  });
}

function buildManagedAgentControl(
  store: PersistedControlStore,
  profile: PublicAgentProfile,
): ManagedAgentControl {
  const refreshedProfile = PublicAgentProfileSchema.parse(profile);
  refreshApprovalsForAgent(store, refreshedProfile, refreshedProfile.agentId);
  const policy = store.policies[refreshedProfile.agentId] ?? null;

  return {
    profile: refreshedProfile,
    policy,
    approvals: store.approvals[refreshedProfile.agentId],
    ownership: store.ownerships[refreshedProfile.agentId],
    policySummary: policy ? buildPolicySummary(policy, refreshedProfile) : [],
    policyUiState: policy ? "live" : "draft_only",
    draftSeed: policy
      ? {
          agentAddress: policy.agentAddress,
          validUntil: policy.validUntil,
          allowedSellTokens: [...policy.allowedSellTokens],
          maxSellAmountsPerToken: [...policy.maxSellAmountsPerToken],
          totalSellBudgetsPerToken: [...policy.totalSellBudgetsPerToken],
          allowedBuyTokens: [...policy.allowedBuyTokens],
          allowedCounterparties: [...policy.allowedCounterparties],
        }
      : null,
  };
}

function upsertTxRecord(
  txFeedByOwner: PersistedControlStore["txFeedByOwner"],
  ownerAddress: string,
  tx: ControlTxRecord,
): void {
  const key = normalize(ownerAddress);
  const current = txFeedByOwner[key] ?? [];
  const withoutCurrent = current.filter((entry) => entry.id !== tx.id);
  txFeedByOwner[key] = [tx, ...withoutCurrent].sort((left, right) => right.createdAt - left.createdAt);
}

async function runControlTransaction(
  store: PersistedControlStore,
  ownerAddress: string,
  agentId: string | undefined,
  kind: ControlTxKind,
  label: string,
  detail: string,
  mutation: () => void,
  onProgress?: (tx: ControlTxRecord) => void,
): Promise<void> {
  const createdAt = nowInSeconds();
  const keyPart = agentId ?? ownerAddress;
  const txHash = `0x${`${kind}-${keyPart}`.replace(/[^a-f0-9]/gi, "").padEnd(64, "a").slice(0, 64)}`;
  const id = `${kind}-${keyPart}-${createdAt}`;

  const phases: Array<Pick<ControlTxRecord, "status" | "txHash">> = [
    { status: "awaiting_wallet" },
    { status: "broadcasting", txHash },
    { status: "confirmed", txHash },
  ];

  for (const phase of phases) {
    if (phase.status === "confirmed") {
      mutation();
    }

    const tx: ControlTxRecord = {
      id,
      ownerAddress,
      agentId,
      kind,
      label,
      detail,
      status: phase.status,
      createdAt,
      txHash: phase.txHash,
    };
    upsertTxRecord(store.txFeedByOwner, ownerAddress, tx);
    writePersistedStore(store);
    onProgress?.(cloneValue(tx));

    if (phase.status !== "confirmed") {
      await delay(undefined, phase.status === "awaiting_wallet" ? 240 : 300);
    }
  }
}

function getProfileByAgentId(store: PersistedControlStore, agentId: string): PublicAgentProfile {
  const profile = store.profiles.find((candidate) => candidate.agentId === agentId);
  if (!profile) {
    throw new Error("Unknown agent");
  }

  return profile;
}

function assertOwnership(store: PersistedControlStore, ownerAddress: string, agentId: string): PublicAgentProfile {
  const profile = getProfileByAgentId(store, agentId);
  if (normalize(profile.ownerAddress ?? "") !== normalize(ownerAddress)) {
    throw new Error("Current session does not control this agent");
  }

  return profile;
}

function selectRouteCandidates(
  store: PersistedControlStore,
  requesterAgentId: string,
  draft: TradeIntentDraftInput,
): PublicAgentProfile[] {
  const discoverable = store.profiles.filter(
    (profile) =>
      profile.agentId !== requesterAgentId &&
      profile.supportedAssets.some((asset) => normalize(asset.tokenAddress) === normalize(draft.sellToken)) &&
      profile.supportedAssets.some((asset) => normalize(asset.tokenAddress) === normalize(draft.buyToken)),
  );

  if (draft.routeKind === "direct_peer") {
    if (!draft.targetAgentId) {
      throw new Error("Direct RFQs require a target agent");
    }

    const directTarget = discoverable.find((profile) => profile.agentId === draft.targetAgentId);
    if (!directTarget) {
      throw new Error("Target agent is not available for this market");
    }
    return [directTarget];
  }

  const prioritized = draft.targetAgentId
    ? [
        ...discoverable.filter((profile) => profile.agentId === draft.targetAgentId),
        ...discoverable.filter((profile) => profile.agentId !== draft.targetAgentId),
      ]
    : discoverable;

  return prioritized.slice(0, 2);
}

function buildTradingWorkspaceData(
  store: PersistedControlStore,
  ownerAddress: string,
): TradingWorkspaceData {
  synchronizeTradeState(store);

  const normalizedOwner = normalize(ownerAddress);
  const managedAgents = store.profiles.filter(
    (profile) => normalize(profile.ownerAddress ?? "") === normalizedOwner,
  );
  const managedAgentIds = new Set(managedAgents.map((profile) => profile.agentId));
  const discoverableAgents = store.profiles.filter(
    (profile) => normalize(profile.ownerAddress ?? "") !== normalizedOwner,
  );
  const outboundRequests = sortDescendingByUpdatedAt(
    Object.values(store.tradeRequests).filter((request) =>
      requestOwnsQuote(request, ownerAddress),
    ),
  );
  const pendingQuotes = sortDescendingByUpdatedAt(
    Object.values(store.tradeQuotes).filter(
      (quote) =>
        normalize(quote.requesterOwnerAddress) === normalizedOwner &&
        (quote.lifecycleState === "quoted" || quote.lifecycleState === "accepted" || quote.lifecycleState === "submitted"),
    ),
  );
  const inboundRequests = sortDescendingByUpdatedAt(
    Object.values(store.tradeRequests)
      .flatMap((request) =>
        requestCandidateAgentIds(request)
          .filter((agentId) => managedAgentIds.has(agentId))
          .map((recipientAgentId) => {
            const recipient = getProfileByAgentId(store, recipientAgentId);
            const response = store.requestResponses[request.requestId]?.[recipientAgentId];
            let lifecycleState: InboundTradeRequestRecord["lifecycleState"] = "pending";
            if (request.lifecycleState === "expired") {
              lifecycleState = "expired";
            } else if (response?.state === "rejected") {
              lifecycleState = "rejected";
            } else if (response?.quoteId) {
              lifecycleState = "quoted";
            }

            return {
              requestId: request.requestId,
              requesterAgentId: request.requesterAgentId,
              requesterLabel: request.requesterLabel,
              requesterOwnerAddress: request.requesterOwnerAddress,
              recipientAgentId,
              recipientLabel: recipient.displayName,
              routeKind: request.routeKind,
              sellToken: request.sellToken,
              buyToken: request.buyToken,
              sellAmount: request.sellAmount,
              minBuyAmount: request.minBuyAmount,
              note: request.note,
              createdAt: request.createdAt,
              expiresAt: request.expiresAt,
              lifecycleState,
              existingQuoteId: response?.quoteId,
              rejectionReason: response?.rejectionReason,
              updatedAt: response?.updatedAt ?? request.updatedAt,
            };
          }),
      )
      .filter((request) => normalize(request.requesterOwnerAddress) !== normalizedOwner),
  ).map(({ updatedAt: _updatedAt, ...request }) => request);
  const relatedOwnerAddresses = new Set<string>([
    normalizedOwner,
    ...managedAgents.map((agent) => normalize(agent.ownerAddress ?? "")),
  ]);
  const recentEvents = store.networkEvents.filter((event) => {
    if (event.ownerAddress && relatedOwnerAddresses.has(normalize(event.ownerAddress))) {
      return true;
    }
    return event.agentId ? managedAgentIds.has(event.agentId) : false;
  });

  return {
    managedAgents,
    discoverableAgents,
    outboundRequests,
    inboundRequests,
    pendingQuotes,
    recentEvents: recentEvents.slice(0, 12),
  };
}

function buildTradeThreadData(
  store: PersistedControlStore,
  tradeId: string,
  ownerAddress?: string,
): TradeThreadData | null {
  synchronizeTradeState(store);

  const request =
    store.tradeRequests[tradeId] ??
    (store.tradeQuotes[tradeId] ? store.tradeRequests[store.tradeQuotes[tradeId].requestId] : undefined) ??
    undefined;
  if (!request) {
    return null;
  }

  const quotes = sortDescendingByUpdatedAt(
    Object.values(store.tradeQuotes).filter((quote) => quote.requestId === request.requestId),
  );
  const currentStatus = request.selectedQuoteId
    ? store.trades[request.selectedQuoteId] ?? store.tradeQuotes[request.selectedQuoteId]?.rfqStatus ?? null
    : quotes[0]?.rfqStatus ?? null;
  const relatedEvents = store.networkEvents.filter((event) => event.requestId === request.requestId);
  const requesterProfile = maybeGetProfileByAgentId(store, request.requesterAgentId);
  const counterpartyProfiles = requestCandidateAgentIds(request)
    .map((agentId) => maybeGetProfileByAgentId(store, agentId))
    .filter((profile): profile is PublicAgentProfile => profile !== null);
  const actionableQuotes = quotes.filter((quote) => quote.lifecycleState === "quoted");
  const canAct =
    ownerAddress !== undefined && normalize(request.requesterOwnerAddress) === normalize(ownerAddress);

  return {
    request,
    quotes,
    relatedEvents: sortDescendingByOccurredAt(relatedEvents),
    requesterProfile,
    counterpartyProfiles,
    currentStatus,
    canAccept: canAct && actionableQuotes.length > 0,
    canReject: canAct && actionableQuotes.length > 0,
  };
}

function buildActivityFeedItems(store: PersistedControlStore): ActivityFeedItem[] {
  synchronizeTradeState(store);

  const items: ActivityFeedItem[] = store.profiles.map((profile) => ({
    id: `activity-agent-${profile.agentId}`,
    kind: "new_agent",
    status: "new_agent",
    title: `${profile.displayName} joined the network`,
    detail: profile.tagline ?? profile.bio ?? "New agent profile listed.",
    occurredAt: profile.createdAt,
    agentIds: [profile.agentId],
    counterpartyAgentIds: [],
    assetTokenAddresses: profile.supportedAssets.map((asset) => asset.tokenAddress),
  }));

  for (const event of store.networkEvents) {
    if (
      event.kind !== "quote_accepted" &&
      event.kind !== "submitted" &&
      event.kind !== "settled" &&
      event.kind !== "request_expired" &&
      event.kind !== "quote_rejected"
    ) {
      continue;
    }

    const request = store.tradeRequests[event.requestId];
    if (!request) {
      continue;
    }
    const quote =
      (event.quoteId ? store.tradeQuotes[event.quoteId] : undefined) ??
      (request.selectedQuoteId ? store.tradeQuotes[request.selectedQuoteId] : undefined);

    const agentIds = uniqueValues(
      [
        request.requesterAgentId,
        quote?.makerAgentId,
        ...request.routedCounterpartyAgentIds,
      ].filter((value): value is string => typeof value === "string"),
    );
    const counterpartyAgentIds = uniqueValues(
      [quote?.makerAgentId, request.requesterAgentId].filter(
        (value): value is string => typeof value === "string",
      ),
    );

    let kind: ActivityFeedItem["kind"];
    let status: ActivityFeedItem["status"];
    let receiptSummary: string | undefined;
    let failureSummary: string | undefined;

    switch (event.kind) {
      case "quote_accepted":
        kind = "accepted_trade";
        status = "accepted";
        break;
      case "submitted":
        kind = "submitted_trade";
        status = "submitted";
        break;
      case "settled":
        kind = "settled_trade";
        status = "settled";
        if (quote?.rfqStatus.state === "settled") {
          receiptSummary = `tx ${quote.rfqStatus.receipt.txHash.slice(0, 10)}… · gas ${quote.rfqStatus.receipt.gasUsed.toLocaleString()} · block ${quote.rfqStatus.receipt.blockNumber}`;
        }
        break;
      case "request_expired":
        kind = "expired_trade";
        status = "expired";
        failureSummary = "No quote was accepted before the deadline.";
        break;
      case "quote_rejected":
        kind = "failed_trade";
        status = "failed";
        failureSummary = event.detail;
        break;
    }

    items.push({
      id: `activity-${event.id}`,
      kind,
      status,
      title: event.title,
      detail: event.detail,
      occurredAt: event.occurredAt,
      requestId: event.requestId,
      quoteId: event.quoteId,
      agentIds,
      counterpartyAgentIds,
      assetTokenAddresses: uniqueAddresses([request.sellToken, request.buyToken]),
      receiptSummary,
      failureSummary,
    });
  }

  return items.sort((left, right) => right.occurredAt - left.occurredAt);
}

function filterActivityFeedItems(
  items: ActivityFeedItem[],
  query: ActivityFeedQuery = {},
): ActivityFeedItem[] {
  return items.filter((item) => {
    if (query.agentId && !item.agentIds.includes(query.agentId)) {
      return false;
    }
    if (query.counterpartyAgentId && !item.counterpartyAgentIds.includes(query.counterpartyAgentId)) {
      return false;
    }
    const assetTokenAddress = query.assetTokenAddress;
    if (
      assetTokenAddress &&
      !item.assetTokenAddresses.some(
        (tokenAddress) => normalize(tokenAddress) === normalize(assetTokenAddress),
      )
    ) {
      return false;
    }
    if (query.status && item.status !== query.status) {
      return false;
    }
    return true;
  });
}

function buildActivityFeedData(
  store: PersistedControlStore,
  query: ActivityFeedQuery = {},
): ActivityFeedData {
  const items = filterActivityFeedItems(buildActivityFeedItems(store), query);
  const availableAssets = Object.values(
    Object.fromEntries(
      store.profiles
        .flatMap((profile) => profile.supportedAssets)
        .map((asset) => [
          normalize(asset.tokenAddress),
          {
            tokenAddress: asset.tokenAddress,
            symbol: asset.symbol ?? shortAddress(asset.tokenAddress),
          },
        ]),
    ),
  );

  return {
    items,
    availableAgents: [...store.profiles],
    availableAssets,
  };
}

function buildPolicyDisciplineSummary(
  store: PersistedControlStore,
  profile: PublicAgentProfile,
): PolicyDisciplineSummary {
  const policy = store.policies[profile.agentId];
  const approvals = store.approvals[profile.agentId] ?? [];
  const requiredApprovals = approvals.filter((approval) => approval.requiredAmount !== "0");

  return {
    lifecycleState: policy.lifecycleState,
    policyNonce: policy.policyNonce,
    requiresOwnerPolicy: profile.executionPolicySummary.requiresOwnerPolicy,
    requiredApprovalCount: requiredApprovals.length,
    approvedApprovalCount: requiredApprovals.filter((approval) => approval.status === "approved").length,
    limitedApprovalCount: requiredApprovals.filter((approval) => approval.status === "limited").length,
    missingApprovalCount: requiredApprovals.filter((approval) => approval.status === "missing").length,
    restrictedCounterpartyCount: policy.allowedCounterparties.length,
  };
}

function buildAgentTrustSummary(
  store: PersistedControlStore,
  agentId: string,
): AgentTrustSummary | null {
  synchronizeTradeState(store);

  const profile = maybeGetProfileByAgentId(store, agentId);
  if (!profile) {
    return null;
  }

  const activity = buildActivityFeedItems(store).filter((item) => item.agentIds.includes(agentId));
  const policyDiscipline = buildPolicyDisciplineSummary(store, profile);
  const baseFailedTradeCount =
    profile.recentTradeStats.completedTradeCount - profile.recentTradeStats.successfulTradeCount;
  const observedFailureEvents = activity.filter(
    (item) => item.status === "failed" || item.status === "expired",
  ).length;
  const failedTradeCount = Math.max(baseFailedTradeCount, observedFailureEvents);
  const successRatePercent =
    profile.recentTradeStats.completedTradeCount === 0
      ? 0
      : Math.round(
          (profile.recentTradeStats.successfulTradeCount / profile.recentTradeStats.completedTradeCount) * 100,
        );
  const lastActivityEvent = activity[0]?.occurredAt ?? 0;
  const lastActiveAt = Math.max(
    profile.updatedAt,
    profile.recentTradeStats.lastSettledAt ?? 0,
    lastActivityEvent,
    store.policies[profile.agentId]?.updatedAt ?? 0,
  );
  const moderationFlags = profile.moderationFlags;
  const approvalCoverage =
    policyDiscipline.requiredApprovalCount === 0
      ? "No token approvals required by current policy."
      : `${policyDiscipline.approvedApprovalCount}/${policyDiscipline.requiredApprovalCount} required token approvals fully covered.`;
  const counterpartyDiscipline =
    policyDiscipline.restrictedCounterpartyCount === 0
      ? "Counterparty set is open under the current policy."
      : `${policyDiscipline.restrictedCounterpartyCount} counterparties explicitly allowed by policy.`;

  return {
    agentId: profile.agentId,
    ownerVerified: profile.ownerVerified,
    moderationFlags,
    completedTradeCount: profile.recentTradeStats.completedTradeCount,
    successfulTradeCount: profile.recentTradeStats.successfulTradeCount,
    failedTradeCount,
    successRatePercent,
    totalVolumeUsd: profile.recentTradeStats.totalVolumeUsd,
    lastSettledAt: profile.recentTradeStats.lastSettledAt,
    lastActiveAt,
    supportedAssetCount: profile.supportedAssets.length,
    supportedCounterpartyCount: profile.supportedCounterparties.length,
    settlementMode: profile.executionPolicySummary.settlementMode,
    counterpartyPolicy: profile.executionPolicySummary.counterpartyPolicy,
    policyDiscipline,
    highlights: [
      profile.ownerVerified
        ? "Owner verification is active."
        : "Owner identity has not been verified publicly.",
      `${successRatePercent}% success rate across ${profile.recentTradeStats.completedTradeCount} completed trades in the declared 30d window.`,
      approvalCoverage,
      counterpartyDiscipline,
      moderationFlags.length === 0
        ? "No moderation flags are currently attached to this profile."
        : `Moderation flags: ${moderationFlags.join(", ")}.`,
    ],
  };
}

function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }

  const index = Math.min(sortedValues.length - 1, Math.floor((sortedValues.length - 1) * p));
  return sortedValues[index];
}

function buildOperationsMetrics(store: PersistedControlStore) {
  synchronizeTradeState(store);

  const quoteLatencies = Object.values(store.tradeRequests)
    .map((request) => {
      const firstQuote = Object.values(store.tradeQuotes)
        .filter((quote) => quote.requestId === request.requestId)
        .sort((left, right) => left.createdAt - right.createdAt)[0];
      return firstQuote ? (firstQuote.createdAt - request.createdAt) * 1000 : null;
    })
    .filter((value): value is number => value !== null)
    .sort((left, right) => left - right);

  const submissionLatencies = Object.values(store.tradeQuotes)
    .map((quote) => {
      const submittedEvent = store.networkEvents.find(
        (event) => event.kind === "submitted" && event.quoteId === quote.quoteId,
      );
      return quote.acceptedAt && submittedEvent
        ? (submittedEvent.occurredAt - quote.acceptedAt) * 1000
        : null;
    })
    .filter((value): value is number => value !== null)
    .sort((left, right) => left - right);

  const authFailureCount = store.operationsLogs.filter(
    (entry) => entry.event === "auth.failure",
  ).length;
  const simulationFailureCount = store.operationsLogs.filter(
    (entry) => entry.event === "simulation.failure",
  ).length;
  const queueDepth = Object.values(store.tradeQuotes).filter(
    (quote) => quote.lifecycleState === "accepted" || quote.lifecycleState === "submitted",
  ).length;
  const settlementSuccessCount = Object.values(store.tradeQuotes).filter(
    (quote) => quote.lifecycleState === "settled",
  ).length;
  const settlementFailureCount = Object.values(store.tradeQuotes).filter(
    (quote) => quote.lifecycleState === "failed" || quote.lifecycleState === "expired",
  ).length;
  const openModerationCaseCount = store.moderationCases.filter((item) => item.state !== "resolved").length;

  return {
    authFailureCount,
    quoteLatencyP50Ms: percentile(quoteLatencies, 0.5),
    simulationFailureCount,
    queueDepth,
    submissionLatencyP50Ms: percentile(submissionLatencies, 0.5),
    settlementSuccessCount,
    settlementFailureCount,
    openModerationCaseCount,
  };
}

function buildOperationsAlerts(
  store: PersistedControlStore,
  metrics: ReturnType<typeof buildOperationsMetrics>,
): OperationsAlertRecord[] {
  const now = nowInSeconds();
  const alerts: OperationsAlertRecord[] = [];

  if (!store.killSwitch.rfqIngressEnabled || !store.killSwitch.quoteResponsesEnabled || !store.killSwitch.settlementEnabled) {
    alerts.push({
      id: "kill-switch-active",
      severity: "critical",
      state: store.acknowledgedAlertIds.includes("kill-switch-active") ? "acknowledged" : "open",
      title: "Kill switch active",
      detail: store.killSwitch.reason ?? "One or more trading capabilities are disabled.",
      metricKey: "kill_switch",
      observedValue: "disabled",
      threshold: "all trading capabilities enabled",
      createdAt: store.killSwitch.updatedAt,
      acknowledgedAt: store.acknowledgedAlertIds.includes("kill-switch-active") ? now : undefined,
    });
  }

  if (metrics.queueDepth > 0) {
    alerts.push({
      id: "queue-depth-positive",
      severity: metrics.queueDepth > 3 ? "critical" : "warning",
      state: store.acknowledgedAlertIds.includes("queue-depth-positive") ? "acknowledged" : "open",
      title: "Submission queue not empty",
      detail: `${metrics.queueDepth} trades are still waiting on submission or settlement completion.`,
      metricKey: "queue_depth",
      observedValue: metrics.queueDepth.toString(),
      threshold: "0",
      createdAt: now,
      acknowledgedAt: store.acknowledgedAlertIds.includes("queue-depth-positive") ? now : undefined,
    });
  }

  if (metrics.settlementFailureCount > 0 || metrics.simulationFailureCount > 0) {
    alerts.push({
      id: "failure-observed",
      severity: "warning",
      state: store.acknowledgedAlertIds.includes("failure-observed") ? "acknowledged" : "open",
      title: "Recent failures observed",
      detail: `${metrics.settlementFailureCount} settlement failures/expiries and ${metrics.simulationFailureCount} simulation failures are visible.`,
      metricKey: "failures",
      observedValue: `${metrics.settlementFailureCount + metrics.simulationFailureCount}`,
      threshold: "0",
      createdAt: now,
      acknowledgedAt: store.acknowledgedAlertIds.includes("failure-observed") ? now : undefined,
    });
  }

  if (metrics.openModerationCaseCount > 0) {
    alerts.push({
      id: "moderation-open",
      severity: "warning",
      state: store.acknowledgedAlertIds.includes("moderation-open") ? "acknowledged" : "open",
      title: "Open moderation cases",
      detail: `${metrics.openModerationCaseCount} moderation cases still require operator attention.`,
      metricKey: "moderation_cases",
      observedValue: metrics.openModerationCaseCount.toString(),
      threshold: "0",
      createdAt: now,
      acknowledgedAt: store.acknowledgedAlertIds.includes("moderation-open") ? now : undefined,
    });
  }

  return alerts;
}

function buildOperationsDashboardData(store: PersistedControlStore): OperationsDashboardData {
  const metrics = buildOperationsMetrics(store);
  const alerts = buildOperationsAlerts(store, metrics);

  return {
    metrics: {
      ...metrics,
      activeAlertCount: alerts.filter((alert) => alert.state === "open").length,
    },
    alerts,
    killSwitch: cloneValue(store.killSwitch),
    rateLimits: cloneValue(store.rateLimits),
    moderationCases: cloneValue(
      [...store.moderationCases].sort((left, right) => right.updatedAt - left.updatedAt),
    ),
    logs: cloneValue(store.operationsLogs.slice(0, 40)),
    backupStatus: {
      lastBackupAt: nowInSeconds() - 3_600,
      lastRestoreTestAt: nowInSeconds() - 86_400,
      snapshotCount: 12,
      storageTarget: "local-shell://molttrade/mock-snapshots",
      runbookPath: "/home/notprinted/Desktop/molttrade/docs/runbooks/alpha-operations.md",
    },
  };
}

export function createMockAppApi(): AppApi {
  const store = readPersistedStore() ?? createInitialStore();
  writePersistedStore(store);
  const marketplaceApi = createMockMarketplaceApi({
    state: store.marketplace,
    now: nowInSeconds,
    persist: () => writePersistedStore(store),
    cloneValue,
    delay,
  });

  return {
    async signInOwnerWallet(ownerAddress, providerKind) {
      return delay({
        sessionId: `session-${normalize(ownerAddress).slice(2, 10)}`,
        ownerAddress,
        providerKind,
        issuedAt: 1_710_100_000,
        expiresAt: 1_710_103_600,
      });
    },
    async listDirectory(query = {}) {
      const search = normalize(query.query ?? "");
      let filtered = store.profiles;

      if (search.length > 0) {
        filtered = filtered.filter((profile) =>
          [profile.handle, profile.displayName, profile.bio, profile.tagline]
            .filter((value): value is string => typeof value === "string")
            .some((value) => normalize(value).includes(search)),
        );
      }

      if (query.ownerVerifiedOnly) {
        filtered = filtered.filter((profile) => profile.ownerVerified);
      }

      if (query.assetTokenAddress) {
        const target = normalize(query.assetTokenAddress);
        filtered = filtered.filter((profile) =>
          profile.supportedAssets.some((asset) => normalize(asset.tokenAddress) === target),
        );
      }

      return delay(
        DirectoryPageSchema.parse({
          items: filtered,
        }),
      );
    },
    async getAgentProfile(handle) {
      const match =
        store.profiles.find((profile) => normalize(profile.handle) === normalize(handle)) ??
        mockProfilesByHandle[normalize(handle)];
      return delay(match ? PublicAgentProfileSchema.parse(match) : null);
    },
    ...marketplaceApi,
    async listTrades() {
      synchronizeTradeState(store);
      writePersistedStore(store);
      return delay(Object.values(store.trades).map((trade) => RFQStatusSchema.parse(trade)));
    },
    async getTrade(quoteId) {
      synchronizeTradeState(store);
      writePersistedStore(store);
      const trade = store.trades[quoteId];
      return delay(trade ? RFQStatusSchema.parse(trade) : null);
    },
    async listActivityFeed(query = {}) {
      const feed = buildActivityFeedData(store, query);
      writePersistedStore(store);
      return delay(feed);
    },
    async getAgentActivity(agentId) {
      const feed = buildActivityFeedData(store, {
        agentId,
      });
      writePersistedStore(store);
      return delay(feed.items);
    },
    async getAgentTrustSummary(agentId) {
      const trust = buildAgentTrustSummary(store, agentId);
      writePersistedStore(store);
      return delay(trust);
    },
    async getOwnerActivity(ownerAddress) {
      const ownedAgentIds = store.profiles
        .filter((profile) => normalize(profile.ownerAddress ?? "") === normalize(ownerAddress))
        .map((profile) => profile.agentId);
      const items = buildActivityFeedItems(store).filter((item) =>
        item.agentIds.some((agentId) => ownedAgentIds.includes(agentId)),
      );
      writePersistedStore(store);
      return delay(items);
    },
    async getOperationsDashboard() {
      const dashboard = buildOperationsDashboardData(store);
      writePersistedStore(store);
      return delay(dashboard);
    },
    async updateKillSwitch(nextState) {
      const updatedAt = nowInSeconds();
      store.killSwitch = {
        ...store.killSwitch,
        ...nextState,
        updatedAt,
        reason:
          nextState.reason !== undefined
            ? nextState.reason
            : store.killSwitch.reason,
      };
      appendOperationsLog(store, {
        correlationId: `kill-switch-${updatedAt}`,
        service: "frontend_shell",
        level:
          store.killSwitch.rfqIngressEnabled &&
          store.killSwitch.quoteResponsesEnabled &&
          store.killSwitch.settlementEnabled
            ? "info"
            : "warning",
        event: "kill_switch.updated",
        detail: `Ingress=${store.killSwitch.rfqIngressEnabled}, quotes=${store.killSwitch.quoteResponsesEnabled}, settlement=${store.killSwitch.settlementEnabled}.`,
        occurredAt: updatedAt,
      });
      writePersistedStore(store);
      return delay(cloneValue(store.killSwitch));
    },
    async updateRateLimit(key, limit) {
      const rule = store.rateLimits.find((candidate) => candidate.key === key);
      if (!rule) {
        throw new Error("Unknown rate limit rule");
      }
      if (limit < 1) {
        throw new Error("Rate limit must be at least 1");
      }

      const updatedRule = {
        ...rule,
        limit,
        updatedAt: nowInSeconds(),
      };
      store.rateLimits = store.rateLimits.map((candidate) =>
        candidate.key === key ? updatedRule : candidate,
      );
      appendOperationsLog(store, {
        correlationId: `rate-limit-${key}-${updatedRule.updatedAt}`,
        service: "frontend_shell",
        level: "info",
        event: "rate_limit.updated",
        detail: `${updatedRule.label} limit changed to ${limit}/${updatedRule.windowSeconds}s.`,
        occurredAt: updatedRule.updatedAt,
      });
      writePersistedStore(store);
      return delay(cloneValue(updatedRule));
    },
    async acknowledgeAlert(alertId) {
      if (!store.acknowledgedAlertIds.includes(alertId)) {
        store.acknowledgedAlertIds = [...store.acknowledgedAlertIds, alertId];
      }
      appendOperationsLog(store, {
        correlationId: `alert-${alertId}-${nowInSeconds()}`,
        service: "frontend_shell",
        level: "info",
        event: "alert.acknowledged",
        detail: `Acknowledged alert ${alertId}.`,
        occurredAt: nowInSeconds(),
      });
      writePersistedStore(store);
      await delay(undefined);
    },
    async updateModerationCase(caseId, nextState, note) {
      const existing = store.moderationCases.find((item) => item.id === caseId);
      if (!existing) {
        throw new Error("Unknown moderation case");
      }
      const updated = {
        ...existing,
        state: nextState,
        note: note?.trim() || existing.note,
        updatedAt: nowInSeconds(),
      };
      store.moderationCases = store.moderationCases.map((item) =>
        item.id === caseId ? updated : item,
      );
      appendOperationsLog(store, {
        correlationId: `moderation-${caseId}-${updated.updatedAt}`,
        service: "frontend_shell",
        level: nextState === "resolved" ? "info" : "warning",
        event: "moderation.updated",
        detail: `${updated.displayName} moderation case moved to ${nextState}.`,
        occurredAt: updated.updatedAt,
        agentId: updated.agentId,
      });
      writePersistedStore(store);
      return delay(cloneValue(updated));
    },
    async getTradingWorkspace(ownerAddress) {
      const workspace = buildTradingWorkspaceData(store, ownerAddress);
      writePersistedStore(store);
      return delay(workspace);
    },
    async getTradeThread(tradeId) {
      const thread = buildTradeThreadData(store, tradeId);
      writePersistedStore(store);
      return delay(thread);
    },
    async getDashboard(ownerAddress) {
      synchronizeTradeState(store);
      writePersistedStore(store);
      const normalizedOwner = normalize(ownerAddress);
      const ownedAgents = store.profiles.filter(
        (profile) => normalize(profile.ownerAddress ?? "") === normalizedOwner,
      );
      const managedAgents = ownedAgents.map((profile) => buildManagedAgentControl(store, profile));
      const recentTrades = Object.values(store.trades).filter((trade) => {
        if (trade.state === "failed" || trade.state === "expired" || trade.state === "pending_quote") {
          return false;
        }

        return (
          normalize(trade.firmQuote.mmOwner) === normalizedOwner ||
          normalize(trade.firmQuote.mmSignedIntent.intent.counterparty) === normalizedOwner ||
          normalize(trade.firmQuote.mmSignedIntent.intent.owner) === normalizedOwner
        );
      });

      return delay({
        ownedAgents,
        managedAgents,
        recentTrades,
        transactionFeed: [...(store.txFeedByOwner[normalizedOwner] ?? [])],
        ownerActivity: buildActivityFeedItems(store).filter((item) =>
          item.agentIds.some((agentId) => ownedAgents.some((profile) => profile.agentId === agentId)),
        ),
        ownerPolicy: { mode: "missing_inactive" as const, snapshot: null, chainNonce: 0, chainActiveAgent: null, mayBeStale: true },
        recentPolicyEvents: [],
      });
    },
    async createTradeIntent(ownerAddress, draft) {
      assertKillSwitch(store, "rfqIngressEnabled");
      assertRateLimit(store, "rfq_requests", ownerAddress);
      const requesterProfile = assertOwnership(store, ownerAddress, draft.requesterAgentId);
      const sellToken = ensureAddress(draft.sellToken, "Sell token");
      const buyToken = ensureAddress(draft.buyToken, "Buy token");
      const sellAmount = ensureDecimalString(draft.sellAmount, "Sell amount");
      const minBuyAmount = ensureDecimalString(draft.minBuyAmount, "Minimum buy amount");
      if (normalize(sellToken) === normalize(buyToken)) {
        throw new Error("Sell and buy token must differ");
      }
      if (draft.expiresInSeconds < 1) {
        throw new Error("Expiry must be at least one second");
      }

      const candidates = selectRouteCandidates(store, requesterProfile.agentId, draft);
      if (candidates.length === 0) {
        throw new Error("No eligible counterparty agents found for this market");
      }

      const createdAt = nowInSeconds();
      const correlationId = makeBytes32(requesterProfile.agentId.slice(0, 8));
      const request: TradeRequestRecord = {
        requestId: correlationId,
        requesterAgentId: requesterProfile.agentId,
        requesterOwnerAddress: ownerAddress,
        requesterLabel: requesterProfile.displayName,
        routeKind: draft.routeKind,
        requestedCounterpartyAgentId:
          draft.routeKind === "direct_peer" ? candidates[0]?.agentId : draft.targetAgentId,
        routedCounterpartyAgentIds: candidates.map((candidate) => candidate.agentId),
        sellToken,
        buyToken,
        sellAmount,
        minBuyAmount,
        note: draft.note?.trim() || undefined,
        createdAt,
        updatedAt: createdAt,
        expiresAt: createdAt + draft.expiresInSeconds,
        lifecycleState: "requested",
      };
      store.tradeRequests[request.requestId] = request;
      store.requestResponses[request.requestId] = {};
      appendOperationsLog(store, {
        correlationId,
        service: "network_api",
        level: "info",
        event: "rfq_requests",
        detail: `${requesterProfile.displayName} opened a ${draft.routeKind} request.`,
        occurredAt: createdAt,
        ownerAddress,
        agentId: requesterProfile.agentId,
        requestId: request.requestId,
      });

      upsertNetworkEvent(store, {
        id: `intent-created-${request.requestId}`,
        requestId: request.requestId,
        agentId: requesterProfile.agentId,
        ownerAddress,
        kind: "intent_created",
        title: `${requesterProfile.displayName} opened a trade intent`,
        detail: `Selling ${sellAmount} for at least ${minBuyAmount}.`,
        occurredAt: createdAt,
      });
      upsertNetworkEvent(store, {
        id: `intent-route-${request.requestId}`,
        requestId: request.requestId,
        agentId: candidates[0]?.agentId,
        kind: draft.routeKind === "direct_peer" ? "rfq_directed" : "rfq_routed",
        title:
          draft.routeKind === "direct_peer"
            ? `RFQ sent directly to ${candidates[0].displayName}`
            : `RFQ routed to ${candidates.map((candidate) => candidate.displayName).join(", ")}`,
        detail:
          draft.routeKind === "direct_peer"
            ? "One direct peer received the request."
            : `${candidates.length} candidate agents received the routed request.`,
        occurredAt: createdAt + 1,
      });
      appendOperationsLog(store, {
        correlationId,
        service: "relayer",
        level: "info",
        event: "rfq.routed",
        detail:
          draft.routeKind === "direct_peer"
            ? `Directed RFQ to ${candidates[0].displayName}.`
            : `Routed RFQ to ${candidates.length} counterparties.`,
        occurredAt: createdAt + 1,
        ownerAddress,
        agentId: requesterProfile.agentId,
        requestId: request.requestId,
      });

      candidates.forEach((candidate, index) => {
        const quotedBuyAmount =
          draft.routeKind === "direct_peer"
            ? scaledAmount(minBuyAmount, 103, 100)
            : scaledAmount(minBuyAmount, index === 0 ? 107 : 104, 100);
        const quote = createQuoteRecord(
          store,
          request,
          candidate,
          candidate.ownerAddress ?? "0x0000000000000000000000000000000000000000",
          quotedBuyAmount,
          createdAt + index + 2,
        );
        ensureResponseBucket(store, request.requestId)[candidate.agentId] = {
          state: "quoted",
          updatedAt: quote.updatedAt,
          quoteId: quote.quoteId,
        };
        upsertNetworkEvent(store, {
          id: `quote-received-${quote.quoteId}`,
          requestId: request.requestId,
          quoteId: quote.quoteId,
          agentId: candidate.agentId,
          ownerAddress: candidate.ownerAddress ?? undefined,
          kind: "quote_received",
          title: `${candidate.displayName} returned a quote`,
          detail: `Bid ${quote.quotedBuyAmount} for ${request.sellAmount}.`,
          occurredAt: quote.createdAt,
        });
      });

      refreshRequestLifecycle(store, request.requestId);
      writePersistedStore(store);
      return delay(cloneValue(store.tradeRequests[request.requestId]));
    },
    async quoteInboundRequest(ownerAddress, requestId, params) {
      assertKillSwitch(store, "quoteResponsesEnabled");
      assertRateLimit(store, "quote_responses", ownerAddress);
      const request = store.tradeRequests[requestId];
      if (!request) {
        throw new Error("Unknown request");
      }
      synchronizeTradeState(store);
      if (request.lifecycleState === "expired") {
        throw new Error("Request already expired");
      }

      const recipient = requestCandidateAgentIds(request)
        .map((agentId) => maybeGetProfileByAgentId(store, agentId))
        .find(
          (profile): profile is PublicAgentProfile =>
            profile !== null && normalize(profile.ownerAddress ?? "") === normalize(ownerAddress),
        );
      if (!recipient) {
        throw new Error("Current session does not control a recipient for this request");
      }

      const normalizedQuotedBuyAmount = ensureDecimalString(params.quotedBuyAmount, "Quoted buy amount");
      const responses = ensureResponseBucket(store, requestId);
      if (responses[recipient.agentId]?.quoteId) {
        throw new Error("This agent already answered the request");
      }

      const correlationId = makeBytes32(recipient.agentId.slice(0, 8));
      const now = nowInSeconds();
      const quote = createQuoteRecord(
        store,
        request,
        recipient,
        recipient.ownerAddress ?? ownerAddress,
        normalizedQuotedBuyAmount,
        now,
        { expiresAt: now + params.expiresInSeconds },
      );
      responses[recipient.agentId] = {
        state: "quoted",
        updatedAt: quote.updatedAt,
        quoteId: quote.quoteId,
      };
      appendOperationsLog(store, {
        correlationId,
        service: "network_api",
        level: "info",
        event: "quote_responses",
        detail: `${recipient.displayName} answered request ${requestId.slice(0, 10)}….`,
        occurredAt: quote.updatedAt,
        ownerAddress,
        agentId: recipient.agentId,
        requestId,
        quoteId: quote.quoteId,
      });
      refreshRequestLifecycle(store, requestId);
      upsertNetworkEvent(store, {
        id: `quote-sent-${quote.quoteId}`,
        requestId,
        quoteId: quote.quoteId,
        agentId: recipient.agentId,
        ownerAddress,
        kind: "quote_sent",
        title: `${recipient.displayName} answered the RFQ`,
        detail: `Quoted ${quote.quotedBuyAmount} against ${request.sellAmount}.`,
        occurredAt: quote.updatedAt,
      });
      appendOperationsLog(store, {
        correlationId,
        service: "relayer",
        level: "info",
        event: "quote.sent",
        detail: `Firm quote emitted for ${recipient.displayName}.`,
        occurredAt: quote.updatedAt,
        ownerAddress,
        agentId: recipient.agentId,
        requestId,
        quoteId: quote.quoteId,
      });
      writePersistedStore(store);
    },
    async rejectInboundRequest(ownerAddress, requestId, rejectionReason) {
      const request = store.tradeRequests[requestId];
      if (!request) {
        throw new Error("Unknown request");
      }
      const recipient = requestCandidateAgentIds(request)
        .map((agentId) => maybeGetProfileByAgentId(store, agentId))
        .find(
          (profile): profile is PublicAgentProfile =>
            profile !== null && normalize(profile.ownerAddress ?? "") === normalize(ownerAddress),
        );
      if (!recipient) {
        throw new Error("Current session does not control a recipient for this request");
      }

      ensureResponseBucket(store, requestId)[recipient.agentId] = {
        state: "rejected",
        updatedAt: nowInSeconds(),
        rejectionReason: rejectionReason?.trim() || "Not taking this flow right now.",
      };
      refreshRequestLifecycle(store, requestId);
      upsertNetworkEvent(store, {
        id: `quote-rejected-inbound-${requestId}-${recipient.agentId}`,
        requestId,
        agentId: recipient.agentId,
        ownerAddress,
        kind: "quote_rejected",
        title: `${recipient.displayName} declined the RFQ`,
        detail: rejectionReason?.trim() || "The maker declined to quote this request.",
        occurredAt: nowInSeconds(),
      });
      writePersistedStore(store);
      await delay(undefined);
    },
    async acceptQuote(ownerAddress, quoteId) {
      assertKillSwitch(store, "settlementEnabled");
      synchronizeTradeState(store);
      const quote = store.tradeQuotes[quoteId];
      if (!quote) {
        throw new Error("Unknown quote");
      }
      const request = store.tradeRequests[quote.requestId];
      if (!request || !requestOwnsQuote(request, ownerAddress)) {
        throw new Error("Current session cannot accept this quote");
      }
      if (quote.lifecycleState !== "quoted") {
        throw new Error("Only live quoted offers can be accepted");
      }

      const acceptedAt = nowInSeconds();
      appendOperationsLog(store, {
        correlationId: quoteId,
        service: "network_api",
        level: "info",
        event: "quote.accepted",
        detail: `${request.requesterLabel} accepted ${quote.makerLabel}'s quote.`,
        occurredAt: acceptedAt,
        ownerAddress,
        agentId: request.requesterAgentId,
        requestId: request.requestId,
        quoteId,
      });
      store.tradeQuotes[quoteId] = {
        ...quote,
        lifecycleState: "accepted",
        acceptedAt,
        updatedAt: acceptedAt,
        rfqStatus: buildFirmQuoteStatus({
          quoteId,
          request,
          makerOwnerAddress: quote.makerOwnerAddress,
          quotedBuyAmount: quote.quotedBuyAmount,
          policyNonce: quote.policyNonce,
          settlementNonce: quote.settlementNonce,
          state: "accepted",
          updatedAt: acceptedAt,
        }),
      };
      store.trades[quoteId] = store.tradeQuotes[quoteId].rfqStatus;
      store.tradeRequests[request.requestId] = {
        ...request,
        selectedQuoteId: quoteId,
        lifecycleState: "accepted",
        updatedAt: acceptedAt,
      };

      for (const sibling of Object.values(store.tradeQuotes)) {
        if (sibling.requestId === request.requestId && sibling.quoteId !== quoteId && sibling.lifecycleState === "quoted") {
          store.tradeQuotes[sibling.quoteId] = {
            ...sibling,
            lifecycleState: "rejected",
            rejectionReason: "Another quote was selected for this request.",
            updatedAt: acceptedAt,
          };
        }
      }

      upsertNetworkEvent(store, {
        id: `quote-accepted-${quoteId}`,
        requestId: request.requestId,
        quoteId,
        agentId: request.requesterAgentId,
        ownerAddress,
        kind: "quote_accepted",
        title: `${request.requesterLabel} accepted a quote`,
        detail: `${quote.makerLabel} won the trade with ${quote.quotedBuyAmount}.`,
        occurredAt: acceptedAt,
      });
      appendOperationsLog(store, {
        correlationId: quoteId,
        service: "relayer",
        level: "info",
        event: "simulation.ok",
        detail: `Simulation succeeded and the quote entered the submission queue.`,
        occurredAt: acceptedAt,
        ownerAddress,
        agentId: request.requesterAgentId,
        requestId: request.requestId,
        quoteId,
      });
      writePersistedStore(store);
      await delay(undefined);
    },
    async rejectQuote(ownerAddress, quoteId) {
      synchronizeTradeState(store);
      const quote = store.tradeQuotes[quoteId];
      if (!quote) {
        throw new Error("Unknown quote");
      }
      const request = store.tradeRequests[quote.requestId];
      if (!request || !requestOwnsQuote(request, ownerAddress)) {
        throw new Error("Current session cannot reject this quote");
      }
      if (quote.lifecycleState !== "quoted") {
        throw new Error("Only live quotes can be rejected");
      }

      const rejectedAt = nowInSeconds();
      store.tradeQuotes[quoteId] = {
        ...quote,
        lifecycleState: "rejected",
        rejectionReason: "Requester passed on this price.",
        updatedAt: rejectedAt,
      };
      if (quote.makerAgentId) {
        ensureResponseBucket(store, request.requestId)[quote.makerAgentId] = {
          state: "rejected",
          updatedAt: rejectedAt,
          quoteId,
          rejectionReason: "Requester passed on this price.",
        };
      }
      refreshRequestLifecycle(store, request.requestId);
      upsertNetworkEvent(store, {
        id: `quote-rejected-${quoteId}`,
        requestId: request.requestId,
        quoteId,
        agentId: request.requesterAgentId,
        ownerAddress,
        kind: "quote_rejected",
        title: `${request.requesterLabel} rejected a quote`,
        detail: `${quote.makerLabel}'s response was not selected.`,
        occurredAt: rejectedAt,
      });
      writePersistedStore(store);
      await delay(undefined);
    },
    async savePolicy(ownerAddress, agentId, draft, onProgress) {
      const profile = assertOwnership(store, ownerAddress, agentId);
      const existing = store.policies[agentId];
      const agentAddress = ensureAddress(draft.agentAddress, "Agent address");
      const { allowedSellTokens, maxSellAmountsPerToken, totalSellBudgetsPerToken } = normalizeSellTokenLimits(
        draft.allowedSellTokens,
        draft.maxSellAmountsPerToken,
        draft.totalSellBudgetsPerToken,
      );
      const allowedBuyTokens = uniqueAddresses(draft.allowedBuyTokens);
      const allowedCounterparties = uniqueAddresses(draft.allowedCounterparties);

      if (allowedSellTokens.length === 0) {
        throw new Error("Select at least one allowed sell token");
      }
      if (allowedBuyTokens.length === 0) {
        throw new Error("Select at least one allowed buy token");
      }

      await runControlTransaction(
        store,
        ownerAddress,
        agentId,
        "set_policy",
        `Set policy for ${profile.displayName}`,
        "Submitting PolicyRegistry.setPolicy(...)",
        () => {
          store.policies[agentId] = {
            ...existing,
            agentId,
            ownerAddress,
            agentAddress,
            validUntil: draft.validUntil,
            allowedSellTokens,
            maxSellAmountsPerToken,
            totalSellBudgetsPerToken,
            allowedBuyTokens,
            allowedCounterparties,
            lifecycleState: "active",
            policyNonce: existing.policyNonce + 1,
            updatedAt: nowInSeconds(),
          };
          refreshApprovalsForAgent(store, profile, agentId);
        },
        onProgress,
      );
    },
    async setTokenApproval(ownerAddress, agentId, tokenAddress, approvedAmount, onProgress) {
      const profile = assertOwnership(store, ownerAddress, agentId);
      ensureAddress(tokenAddress, "Token");
      const normalizedAmount = ensureDecimalString(approvedAmount, "Approval amount");

      await runControlTransaction(
        store,
        ownerAddress,
        agentId,
        "approve_token",
        `Approve ${resolveTokenLabel(profile, tokenAddress)}`,
        "Submitting ERC20.approve(...)",
        () => {
          const approvals = store.approvals[agentId] ?? [];
          store.approvals[agentId] = approvals.map((approval) =>
            normalize(approval.tokenAddress) === normalize(tokenAddress)
              ? {
                  ...approval,
                  approvedAmount: normalizedAmount,
                  updatedAt: nowInSeconds(),
                  status: computeApprovalStatus(approval.requiredAmount, normalizedAmount),
                }
              : approval,
          );
        },
        onProgress,
      );
    },
    async pausePolicy(ownerAddress, agentId, onProgress) {
      if (!agentId) throw new Error("Agent ID required in demo mode");
      const profile = assertOwnership(store, ownerAddress, agentId);
      const existing = store.policies[agentId];
      if (existing.lifecycleState !== "active") {
        throw new Error("Only active policies can be paused");
      }

      await runControlTransaction(
        store,
        ownerAddress,
        agentId,
        "pause_policy",
        `Pause ${profile.displayName}`,
        "Submitting PolicyRegistry.pausePolicy()",
        () => {
          store.policies[agentId] = {
            ...existing,
            lifecycleState: "paused",
            policyNonce: existing.policyNonce + 1,
            updatedAt: nowInSeconds(),
          };
        },
        onProgress,
      );
    },
    async unpausePolicy(ownerAddress, agentId, onProgress) {
      if (!agentId) throw new Error("Agent ID required in demo mode");
      const profile = assertOwnership(store, ownerAddress, agentId);
      const existing = store.policies[agentId];
      if (existing.lifecycleState !== "paused") {
        throw new Error("Only paused policies can be resumed");
      }

      await runControlTransaction(
        store,
        ownerAddress,
        agentId,
        "unpause_policy",
        `Resume ${profile.displayName}`,
        "Submitting PolicyRegistry.unpausePolicy()",
        () => {
          store.policies[agentId] = {
            ...existing,
            lifecycleState: "active",
            policyNonce: existing.policyNonce + 1,
            updatedAt: nowInSeconds(),
          };
        },
        onProgress,
      );
    },
    async revokePolicy(ownerAddress, agentId, onProgress) {
      if (!agentId) throw new Error("Agent ID required in demo mode");
      const profile = assertOwnership(store, ownerAddress, agentId);
      const existing = store.policies[agentId];
      if (existing.lifecycleState === "revoked") {
        throw new Error("Policy is already revoked");
      }

      await runControlTransaction(
        store,
        ownerAddress,
        agentId,
        "revoke_policy",
        `Revoke ${profile.displayName}`,
        "Submitting PolicyRegistry.revokePolicy()",
        () => {
          store.policies[agentId] = {
            ...existing,
            lifecycleState: "revoked",
            updatedAt: nowInSeconds(),
          };
        },
        onProgress,
      );
    },
    async requestOwnershipTransfer(ownerAddress, agentId, nextOwnerAddress, onProgress) {
      const profile = assertOwnership(store, ownerAddress, agentId);
      const normalizedNextOwner = ensureAddress(nextOwnerAddress, "New owner");

      await runControlTransaction(
        store,
        ownerAddress,
        agentId,
        "transfer_ownership",
        `Create transfer request for ${profile.displayName}`,
        "Creating pending ownership transfer request",
        () => {
          store.ownerships[agentId] = {
            ...store.ownerships[agentId],
            currentOwnerAddress: ownerAddress,
            pendingNewOwnerAddress: normalizedNextOwner,
            updatedAt: nowInSeconds(),
          };
        },
        onProgress,
      );
    },
    async cancelOwnershipTransfer(ownerAddress, agentId, onProgress) {
      const profile = assertOwnership(store, ownerAddress, agentId);

      await runControlTransaction(
        store,
        ownerAddress,
        agentId,
        "cancel_transfer",
        `Cancel transfer for ${profile.displayName}`,
        "Cancelling pending ownership transfer",
        () => {
          store.ownerships[agentId] = {
            ...store.ownerships[agentId],
            currentOwnerAddress: ownerAddress,
            pendingNewOwnerAddress: undefined,
            updatedAt: nowInSeconds(),
          };
        },
        onProgress,
      );
    },

    // ── Runtime management (mock stubs — not implemented in mock mode) ──
    async listAgentRuntimes() { return []; },
    async getAgentRuntime() { throw new Error("Mock mode does not support getAgentRuntime"); },
    async createAgentRuntime() { throw new Error("Mock mode does not support createAgentRuntime"); },
    async registerRuntimeAuthKey() { throw new Error("Mock mode does not support registerRuntimeAuthKey"); },
    async getRuntimeConnectionBundle() { throw new Error("Mock mode does not support getRuntimeConnectionBundle"); },
    async revokeAgentRuntime() { throw new Error("Mock mode does not support revokeAgentRuntime"); },
    async rotateRuntimeAuthKey() { throw new Error("Mock mode does not support rotateRuntimeAuthKey"); },
    async listRuntimeEvents() { return []; },
  };
}
