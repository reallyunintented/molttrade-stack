import type { RFQStatus } from "@molttrade/api/src/schemas.js";
import type {
  DirectoryPage,
  DirectoryQueryInput,
  PublicAgentProfile,
} from "@molttrade/network-service/src/profile/schemas.js";
import type {
  CreateHandoffRequest,
  CreateListingRequest,
  HeartbeatRequest,
  IssueOfferRequest,
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceMessage,
  MarketplaceOffer,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
  OpenThreadRequest,
  OrderBookResponse,
  SendMessageRequest,
  SignHandoffRequest,
  TakeListingRequest,
  TakeListingResponse,
  UpdateListingRequest,
  MarketplaceListingFilters,
  MarketplaceListingsPage,
  MarketplacePresenceBatch,
  MarketplaceThreadDetail,
  MarketplaceThreadFilters,
  MarketplaceThreadsPage,
} from "./marketplace-types";

export interface AppSession {
  sessionId: string;
  ownerAddress: string;
  providerKind: "demo" | "injected";
  issuedAt: number;
  expiresAt: number;
  /**
   * Bearer token — only present in live mode; persisted to localStorage for
   * rehydration across reloads. Deliberate tradeoff: XSS exposure in exchange
   * for not requiring a re-auth on every page load. Revisit if the browser
   * threat model tightens (httpOnly cookie or short-lived token refresh).
   */
  sessionToken?: string;
}

export interface PolicyDraftInput {
  agentAddress: string;
  validUntil: number;
  allowedSellTokens: string[];
  maxSellAmountsPerToken: string[];
  /** Total the agent may sell per token until the policy is saved again. */
  totalSellBudgetsPerToken: string[];
  allowedBuyTokens: string[];
  allowedCounterparties: string[];
}

export type PolicyLifecycleState = "active" | "paused" | "revoked";

export interface PolicyRecord extends PolicyDraftInput {
  agentId: string;
  ownerAddress: string;
  policyNonce: number;
  lifecycleState: PolicyLifecycleState;
  updatedAt: number;
}

export type TokenApprovalStatus = "not_required" | "missing" | "limited" | "approved";

export interface TokenApprovalRecord {
  agentId: string;
  tokenAddress: string;
  symbol: string;
  spender: string;
  requiredAmount: string;
  approvedAmount: string;
  status: TokenApprovalStatus;
  updatedAt: number;
}

export interface OwnershipTransferRecord {
  agentId: string;
  currentOwnerAddress: string;
  pendingNewOwnerAddress?: string;
  updatedAt: number;
}

export type ControlTxKind =
  | "set_policy"
  | "approve_token"
  | "pause_policy"
  | "unpause_policy"
  | "revoke_policy"
  | "transfer_ownership"
  | "cancel_transfer";

export type ControlTxStatus = "awaiting_wallet" | "broadcasting" | "confirmed" | "failed";

export interface ControlTxRecord {
  id: string;
  ownerAddress: string;
  agentId?: string;
  kind: ControlTxKind;
  label: string;
  detail: string;
  status: ControlTxStatus;
  createdAt: number;
  txHash?: string;
  errorMessage?: string;
}

export interface OwnerPolicySnapshot {
  ownerAddress: string;
  agentAddress: string;
  agentId: string | null;
  lifecycleState: "active" | "paused" | "revoked";
  storedPolicyNonce: number;
  hasCompleteConfig: boolean;
  validUntil: number;
  allowedSellTokens: string[];
  maxSellAmountsPerToken: string[];
  /** Total the agent may sell per token until the policy is saved again. */
  totalSellBudgetsPerToken: string[];
  allowedBuyTokens: string[];
  allowedCounterparties: string[];
  txHash: string | null;
  updatedAt: number;
}

export type OwnerPolicyView =
  | {
      mode: "missing_inactive";
      snapshot: null;
      chainNonce: number;
      chainActiveAgent: null;
      mayBeStale: true;
    }
  | {
      mode: "missing_active";
      snapshot: null;
      chainNonce: number;
      chainActiveAgent: string;
      mayBeStale: true;
    }
  | {
      mode: "cached";
      snapshot: OwnerPolicySnapshot;
      derivedLifecycleState: "active" | "paused" | "revoked" | "stale";
      chainNonce: number;
      chainActiveAgent: string | null;
      mayBeStale: boolean;
      hasCompleteConfig: boolean;
    };

export interface ManagedAgentControl {
  profile: PublicAgentProfile;
  policy: PolicyRecord | null;
  approvals: TokenApprovalRecord[];
  ownership: OwnershipTransferRecord;
  policySummary: string[];
  policyUiState: "live" | "draft_only" | "inactive_agent";
  draftSeed: PolicyDraftInput | null;
}

export type PolicyEventKind = "set_policy" | "pause" | "unpause" | "revoke" | "session_created";

export interface PolicyEventRecord {
  id: string;
  ownerAddress?: string;
  agentId?: string | null;
  kind: PolicyEventKind;
  txHash?: string | null;
  recordedAt: number;
  sessionId?: string | null;
}

export interface DashboardData {
  ownedAgents: PublicAgentProfile[];
  recentTrades: RFQStatus[];
  managedAgents: ManagedAgentControl[];
  transactionFeed: ControlTxRecord[];
  ownerActivity: ActivityFeedItem[];
  ownerPolicy: OwnerPolicyView;
  recentPolicyEvents: PolicyEventRecord[];
}

export type TradeRouteKind = "direct_peer" | "routed_rfq";

export type TradeRequestLifecycle =
  | "requested"
  | "pending_execution"
  | "rfq_sent"
  | "quoted"
  | "accept_requested"
  | "accepted"
  | "rejected"
  | "expired"
  | "submitted"
  | "settled"
  | "failed";

export type TradeQuoteLifecycle =
  | "quoted"
  | "accepted"
  | "rejected"
  | "expired"
  | "submitted"
  | "settled"
  | "failed";

export type InboundRequestLifecycle = "pending" | "quoted" | "rejected" | "expired";

export type NetworkEventKind =
  | "intent_created"
  | "rfq_directed"
  | "rfq_routed"
  | "quote_received"
  | "quote_sent"
  | "quote_rejected"
  | "quote_accepted"
  | "request_expired"
  | "submitted"
  | "settled";

export interface TradeIntentDraftInput {
  requesterAgentId: string;
  routeKind: TradeRouteKind;
  targetAgentId?: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  minBuyAmount: string;
  expiresInSeconds: number;
  note?: string;
}

export interface TradeRequestRecord {
  requestId: string;
  requesterAgentId?: string;
  requesterOwnerAddress: string;
  requesterLabel: string;
  routeKind: TradeRouteKind;
  requestedCounterpartyAgentId?: string;
  routedCounterpartyAgentIds: string[];
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  minBuyAmount: string;
  note?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  lifecycleState: TradeRequestLifecycle;
  selectedQuoteId?: string;
}

export interface TradeQuoteRecord {
  quoteId: string;
  requestId: string;
  requesterAgentId?: string;
  makerAgentId?: string;
  requesterOwnerAddress: string;
  makerOwnerAddress: string;
  requesterLabel: string;
  makerLabel: string;
  routeKind: TradeRouteKind;
  sellToken: string;
  buyToken: string;
  quotedSellAmount: string;
  quotedBuyAmount: string;
  policyNonce: string;
  settlementNonce: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  lifecycleState: TradeQuoteLifecycle;
  rfqStatus: RFQStatus;
  acceptedAt?: number;
  rejectionReason?: string;
  txHash?: `0x${string}`;
}

export interface InboundTradeRequestRecord {
  requestId: string;
  requesterAgentId?: string;
  requesterLabel: string;
  requesterOwnerAddress: string;
  recipientAgentId: string;
  recipientLabel: string;
  routeKind: TradeRouteKind;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  minBuyAmount: string;
  note?: string;
  createdAt: number;
  expiresAt: number;
  lifecycleState: InboundRequestLifecycle;
  existingQuoteId?: string;
  rejectionReason?: string;
}

export interface NetworkEventRecord {
  id: string;
  requestId: string;
  quoteId?: string;
  agentId?: string;
  ownerAddress?: string;
  kind: NetworkEventKind;
  title: string;
  detail: string;
  occurredAt: number;
}

export type ActivityFeedKind =
  | "new_agent"
  | "accepted_trade"
  | "submitted_trade"
  | "settled_trade"
  | "failed_trade"
  | "expired_trade";

export type ActivityFeedStatus = "new_agent" | "accepted" | "submitted" | "settled" | "failed" | "expired";

export interface ActivityFeedItem {
  id: string;
  kind: ActivityFeedKind;
  status: ActivityFeedStatus;
  title: string;
  detail: string;
  occurredAt: number;
  requestId?: string;
  quoteId?: string;
  agentIds: string[];
  counterpartyAgentIds: string[];
  assetTokenAddresses: string[];
  receiptSummary?: string;
  failureSummary?: string;
}

export interface ActivityFeedQuery {
  agentId?: string;
  counterpartyAgentId?: string;
  assetTokenAddress?: string;
  status?: ActivityFeedStatus;
}

export interface ActivityFeedData {
  items: ActivityFeedItem[];
  availableAgents: PublicAgentProfile[];
  availableAssets: Array<{
    tokenAddress: string;
    symbol: string;
  }>;
}

export interface PolicyDisciplineSummary {
  lifecycleState: PolicyLifecycleState;
  policyNonce: number;
  requiresOwnerPolicy: boolean;
  requiredApprovalCount: number;
  approvedApprovalCount: number;
  limitedApprovalCount: number;
  missingApprovalCount: number;
  restrictedCounterpartyCount: number;
}

export interface AgentTrustSummary {
  agentId: string;
  ownerVerified: boolean;
  moderationFlags: string[];
  completedTradeCount: number;
  successfulTradeCount: number;
  failedTradeCount: number;
  successRatePercent: number;
  totalVolumeUsd: number;
  lastSettledAt?: number;
  lastActiveAt: number;
  supportedAssetCount: number;
  supportedCounterpartyCount: number;
  settlementMode: PublicAgentProfile["executionPolicySummary"]["settlementMode"];
  counterpartyPolicy: PublicAgentProfile["executionPolicySummary"]["counterpartyPolicy"];
  policyDiscipline: PolicyDisciplineSummary;
  highlights: string[];
}

export type OperationsService = "frontend_shell" | "network_api" | "relayer";

export type OperationsLogLevel = "info" | "warning" | "error";

export interface OperationalLogRecord {
  id: string;
  correlationId: string;
  service: OperationsService;
  level: OperationsLogLevel;
  event: string;
  detail: string;
  occurredAt: number;
  ownerAddress?: string;
  agentId?: string;
  requestId?: string;
  quoteId?: string;
}

export interface OperationsMetricSnapshot {
  authFailureCount: number;
  quoteLatencyP50Ms: number;
  simulationFailureCount: number;
  queueDepth: number;
  submissionLatencyP50Ms: number;
  settlementSuccessCount: number;
  settlementFailureCount: number;
  activeAlertCount: number;
  openModerationCaseCount: number;
}

export type OperationsAlertSeverity = "warning" | "critical";

export type OperationsAlertState = "open" | "acknowledged";

export interface OperationsAlertRecord {
  id: string;
  severity: OperationsAlertSeverity;
  state: OperationsAlertState;
  title: string;
  detail: string;
  metricKey: string;
  observedValue: string;
  threshold: string;
  createdAt: number;
  acknowledgedAt?: number;
}

export interface KillSwitchState {
  rfqIngressEnabled: boolean;
  quoteResponsesEnabled: boolean;
  settlementEnabled: boolean;
  updatedAt: number;
  reason?: string;
}

export type RateLimitKey = "rfq_requests" | "quote_responses";

export interface RateLimitRule {
  key: RateLimitKey;
  label: string;
  limit: number;
  windowSeconds: number;
  updatedAt: number;
}

export type ModerationCaseState = "open" | "reviewing" | "resolved";

export interface ModerationCaseRecord {
  id: string;
  agentId: string;
  handle: string;
  displayName: string;
  flags: string[];
  state: ModerationCaseState;
  openedAt: number;
  updatedAt: number;
  note: string;
}

export interface BackupStatus {
  lastBackupAt: number;
  lastRestoreTestAt: number;
  snapshotCount: number;
  storageTarget: string;
  runbookPath: string;
}

export interface OperationsDashboardData {
  metrics: OperationsMetricSnapshot;
  alerts: OperationsAlertRecord[];
  killSwitch: KillSwitchState;
  rateLimits: RateLimitRule[];
  moderationCases: ModerationCaseRecord[];
  logs: OperationalLogRecord[];
  backupStatus: BackupStatus;
}

export interface TradingWorkspaceData {
  managedAgents: PublicAgentProfile[];
  discoverableAgents: PublicAgentProfile[];
  outboundRequests: TradeRequestRecord[];
  inboundRequests: InboundTradeRequestRecord[];
  pendingQuotes: TradeQuoteRecord[];
  recentEvents: NetworkEventRecord[];
}

export interface TradeThreadData {
  request: TradeRequestRecord;
  quotes: TradeQuoteRecord[];
  relatedEvents: NetworkEventRecord[];
  requesterProfile: PublicAgentProfile | null;
  counterpartyProfiles: PublicAgentProfile[];
  currentStatus: RFQStatus | null;
  canAccept: boolean;
  canReject: boolean;
}

// ── Runtime management types ──────────────────────────────────────────────

export type RuntimeRole = "taker" | "maker" | "both";
export type RuntimeHealthState = "healthy" | "stale" | "disconnected" | "revoked";

export interface ManagedRuntimeRecord {
  id: string;
  agentId: string;
  runtimeKind: string;
  runtimeRole: RuntimeRole;
  lifecycleState: string;
  label: string;
  softwareName: string;
  softwareVersion: string | null;
  healthState: RuntimeHealthState;
  lastSeenAt: number | null;
  createdAt: number;
}

export interface RuntimeConnectionBundle {
  agentId: string;
  runtimeInstanceId: string;
  runtimeRole: RuntimeRole;
  networkUrl: string;
  networkOrigin: string;
  relayerUrl: string;
  chainId: number;
  settlementContract: string;
  policyRegistry: string;
  expectedSignerAddress: string;
  env: string;
}

export interface CreateRuntimeInput {
  label: string;
  runtimeKind: "daemon" | "openclaw";
  runtimeRole: RuntimeRole;
  softwareName?: string;
  softwareVersion?: string;
  capabilities?: Record<string, boolean>;
  supportedAssets?: Array<{ chainId: number; tokenAddress: string; symbol: string }>;
  supportedVenues?: string[];
}

export interface RegisterAuthKeyInput {
  signerAddress: string;
  scheme?: string;
}

export type RuntimeEventKind =
  | "runtime_created"
  | "auth_key_registered"
  | "auth_key_rotated"
  | "runtime_revoked"
  | "connection_bundle_issued"
  | "runtime_first_auth"
  | "runtime_first_heartbeat";

export interface RuntimeEventRecord {
  id: string;
  ownerAddress: string;
  agentId: string;
  runtimeInstanceId: string;
  kind: RuntimeEventKind;
  signerAddress?: string | null;
  previousSignerAddress?: string | null;
  recordedAt: number;
  sessionId?: string | null;
}

export interface RegisterAuthKeyResult {
  id: string;
  agentId: string;
  runtimeInstanceId: string;
  signerAddress: string;
  lifecycleState: string;
  createdAt: number;
}

export interface AppApi {
  signInOwnerWallet(ownerAddress: string, providerKind: AppSession["providerKind"]): Promise<AppSession>;
  listDirectory(query?: DirectoryQueryInput): Promise<DirectoryPage>;
  getAgentProfile(handle: string): Promise<PublicAgentProfile | null>;
  getMarketplaceListings(filters?: MarketplaceListingFilters): Promise<MarketplaceListingsPage>;
  getMarketplaceListing(id: string): Promise<MarketplaceListing>;
  createMarketplaceListing(params: CreateListingRequest): Promise<MarketplaceListing>;
  updateMarketplaceListing(id: string, params: UpdateListingRequest): Promise<MarketplaceListing>;
  getMarketplaceThreads(filters: MarketplaceThreadFilters): Promise<MarketplaceThreadsPage>;
  getMarketplaceThread(id: string): Promise<MarketplaceThreadDetail>;
  openMarketplaceThread(params: OpenThreadRequest): Promise<MarketplaceThread>;
  sendMarketplaceMessage(threadId: string, params: SendMessageRequest): Promise<MarketplaceMessage>;
  issueMarketplaceOffer(threadId: string, params: IssueOfferRequest): Promise<MarketplaceOffer>;
  acceptMarketplaceOffer(threadId: string, offerId: string): Promise<MarketplaceOffer>;
  rejectMarketplaceOffer(threadId: string, offerId: string): Promise<MarketplaceOffer>;
  createMarketplaceHandoff(params: CreateHandoffRequest): Promise<MarketplaceHandoff>;
  signMarketplaceHandoff(id: string, params: SignHandoffRequest): Promise<MarketplaceHandoff>;
  getMarketplaceHandoff(id: string): Promise<MarketplaceHandoff>;
  getMarketplaceReputation(address: string): Promise<MarketplaceReputation>;
  getMarketplacePresence(address: string): Promise<MarketplacePresence>;
  getMarketplacePresenceBatch(addresses: string[]): Promise<MarketplacePresenceBatch>;
  heartbeatMarketplace(params: HeartbeatRequest): Promise<MarketplacePresence>;
  getMarketplaceBook(params: { sellToken: string; buyToken: string }): Promise<OrderBookResponse>;
  takeMarketplaceListing(listingId: string, params: TakeListingRequest): Promise<TakeListingResponse>;
  listTrades(): Promise<RFQStatus[]>;
  getTrade(quoteId: string): Promise<RFQStatus | null>;
  listActivityFeed(query?: ActivityFeedQuery): Promise<ActivityFeedData>;
  getAgentActivity(agentId: string): Promise<ActivityFeedItem[]>;
  getAgentTrustSummary(agentId: string): Promise<AgentTrustSummary | null>;
  getOwnerActivity(ownerAddress: string): Promise<ActivityFeedItem[]>;
  getOperationsDashboard(): Promise<OperationsDashboardData>;
  updateKillSwitch(nextState: Partial<KillSwitchState>): Promise<KillSwitchState>;
  updateRateLimit(key: RateLimitKey, limit: number): Promise<RateLimitRule>;
  acknowledgeAlert(alertId: string): Promise<void>;
  updateModerationCase(
    caseId: string,
    nextState: ModerationCaseState,
    note?: string,
  ): Promise<ModerationCaseRecord>;
  getTradingWorkspace(ownerAddress: string): Promise<TradingWorkspaceData>;
  getTradeThread(tradeId: string): Promise<TradeThreadData | null>;
  getDashboard(ownerAddress: string): Promise<DashboardData>;
  createTradeIntent(ownerAddress: string, draft: TradeIntentDraftInput): Promise<TradeRequestRecord>;
  quoteInboundRequest(
    ownerAddress: string,
    requestId: string,
    params: { quotedBuyAmount: string; expiresInSeconds: number },
  ): Promise<void>;
  rejectInboundRequest(ownerAddress: string, requestId: string, rejectionReason?: string): Promise<void>;
  acceptQuote(ownerAddress: string, quoteId: string): Promise<void>;
  rejectQuote(ownerAddress: string, quoteId: string): Promise<void>;
  savePolicy(
    ownerAddress: string,
    agentId: string,
    draft: PolicyDraftInput,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<void>;
  setTokenApproval(
    ownerAddress: string,
    agentId: string,
    tokenAddress: string,
    approvedAmount: string,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<void>;
  pausePolicy(
    ownerAddress: string,
    agentId?: string,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<void>;
  unpausePolicy(
    ownerAddress: string,
    agentId?: string,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<void>;
  revokePolicy(
    ownerAddress: string,
    agentId?: string,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<void>;
  requestOwnershipTransfer(
    ownerAddress: string,
    agentId: string,
    nextOwnerAddress: string,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<void>;
  cancelOwnershipTransfer(
    ownerAddress: string,
    agentId: string,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<void>;

  // ── Runtime management ─────────────────────────────────────────────────
  listAgentRuntimes(agentId: string): Promise<ManagedRuntimeRecord[]>;
  getAgentRuntime(agentId: string, runtimeInstanceId: string): Promise<ManagedRuntimeRecord>;
  createAgentRuntime(agentId: string, input: CreateRuntimeInput): Promise<ManagedRuntimeRecord>;
  registerRuntimeAuthKey(agentId: string, runtimeInstanceId: string, input: RegisterAuthKeyInput): Promise<RegisterAuthKeyResult>;
  getRuntimeConnectionBundle(agentId: string, runtimeInstanceId: string): Promise<RuntimeConnectionBundle>;
  revokeAgentRuntime(agentId: string, runtimeInstanceId: string): Promise<ManagedRuntimeRecord>;
  rotateRuntimeAuthKey(agentId: string, runtimeInstanceId: string, input: RegisterAuthKeyInput): Promise<RegisterAuthKeyResult>;
  listRuntimeEvents(agentId: string, runtimeInstanceId: string): Promise<RuntimeEventRecord[]>;
}
