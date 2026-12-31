/**
 * Live transport for the MoltTrade network service.
 *
 * Supported AppApi methods:
 *   - signInOwnerWallet        (auth challenge → personal_sign → session)
 *   - listDirectory            (GET /directory/agents)
 *   - getAgentProfile          (GET /agents/:handle)
 *   - marketplace routes       (GET/POST/PATCH /marketplace/* via relayer)
 *   - getTradingWorkspace      (GET /trade/workspace)
 *   - getTradeThread           (GET /trade-requests/:id)
 *   - createTradeIntent        (POST /trade-requests — direct-peer only)
 *   - acceptQuote              (POST /trade-quotes/:quoteId/accept)
 *   - rejectQuote              (POST /trade-quotes/:quoteId/reject)
 *   - quoteInboundRequest      (POST /trade-requests/:id/quote-parameters)
 *   - getDashboard             (GET /owner-policy + GET /agents + GET /agents/:handle)
 *   - savePolicy               (setPolicy tx → PUT /owner-policy mode:full)
 *   - pausePolicy              (pausePolicy tx → PUT /owner-policy mode:lifecycle_only)
 *   - unpausePolicy            (unpausePolicy tx → PUT /owner-policy mode:lifecycle_only)
 *   - revokePolicy             (revokePolicy tx → PUT /owner-policy mode:lifecycle_only)
 *
 * Still mock-only (not implemented in live mode):
 *   - setTokenApproval, requestOwnershipTransfer, cancelOwnershipTransfer
 *
 * Token approvals are intentionally hidden in live mode (DashboardPage checks isLive).
 */

import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http as viemHttp,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildAuthChallengeMessage } from "@molttrade/network-service/src/auth/messages.js";
import type {
  DirectoryPage,
  DirectoryQueryInput,
  PublicAgentProfile,
} from "@molttrade/network-service/src/profile/schemas.js";

import { createMockAppApi } from "./client.js";
import { createLiveMarketplaceApi } from "./marketplace.js";
import type {
  AppApi,
  AppSession,
  ControlTxRecord,
  CreateRuntimeInput,
  DashboardData,
  ManagedAgentControl,
  ManagedRuntimeRecord,
  OwnerPolicyView,
  PolicyDraftInput,
  PolicyEventKind,
  PolicyEventRecord,
  PolicyRecord,
  RegisterAuthKeyInput,
  RegisterAuthKeyResult,
  RuntimeConnectionBundle,
  RuntimeEventRecord,
  TradeIntentDraftInput,
  TradeRequestRecord,
  TradeThreadData,
  TradingWorkspaceData,
} from "./client.js";
import { POLICY_REGISTRY_ABI, isValidSellBudget } from "./contracts.js";

// ── Helpers ────────────────────────────────────────────────────────────────

/** Encode a UTF-8 string as a 0x-prefixed hex string for personal_sign */
function toHex(message: string): string {
  const bytes = new TextEncoder().encode(message);
  return "0x" + Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type EIP1193Provider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

function getEthereum(): EIP1193Provider | null {
  return (
    (window as typeof window & { ethereum?: EIP1193Provider }).ethereum ?? null
  );
}

function requireEthereum(): EIP1193Provider {
  const eth = getEthereum();
  if (!eth) throw new Error("No wallet available — install MetaMask or a compatible wallet.");
  return eth;
}

function unsupportedLiveMethod(name: keyof AppApi): never {
  throw new Error(`Live mode does not support ${String(name)} yet.`);
}

// ── HTTP client ────────────────────────────────────────────────────────────

function createHttpClient(baseUrl: string) {
  let bearerToken: string | null = null;

  function setBearerToken(token: string): void {
    bearerToken = token;
  }

  async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (bearerToken) {
      headers["authorization"] = `Bearer ${bearerToken}`;
    }
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    });
    const body = (await res.json()) as unknown;
    if (!res.ok) {
      const err = body as { code?: string; message?: string };
      throw new Error(err.message ?? `HTTP ${res.status}`);
    }
    return body as T;
  }

  return { fetchJson, setBearerToken };
}

// ── AuthChallenge wire type (subset used for signing) ─────────────────────

interface AuthChallengeWire {
  id: string;
  subjectKind: "owner_wallet" | "agent_runtime";
  signerAddress: string;
  challengeKind: "human_wallet_sign_in" | "agent_signer_sign_in";
  challengeNonce: string;
  state: "pending" | "consumed" | "expired" | "cancelled";
  issuedAt: number;
  expiresAt: number;
  ownerAddress?: string;
  agentId?: string;
  runtimeInstanceId?: string;
}

// ── Chain config (fetched once, cached for the session) ───────────────────

interface ChainConfig {
  chainId: number;
  rpcUrl: string;
  policyRegistry: string;
  settlementContract: string;
}

function toViemChain(config: ChainConfig) {
  return defineChain({
    id: config.chainId,
    name: `molttrade-${config.chainId}`,
    network: `molttrade-${config.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
      default: { http: [config.rpcUrl] },
      public: { http: [config.rpcUrl] },
    },
  });
}

// ── Dashboard helpers ──────────────────────────────────────────────────────

interface AgentIdentityWire {
  agentId: string;
  handle: string;
  displayName: string;
  ownerAddress: string;
  lifecycleState: string;
}

function buildMinimalProfile(identity: AgentIdentityWire): PublicAgentProfile {
  const now = Math.floor(Date.now() / 1000);
  // Cast is safe: the type's .min(1) constraint on supportedAssets is a Zod runtime
  // check only, not enforced by TypeScript. An empty array is valid at the type level.
  return {
    agentId: identity.agentId,
    handle: identity.handle,
    displayName: identity.displayName,
    lifecycleState: identity.lifecycleState as PublicAgentProfile["lifecycleState"],
    visibility: "unlisted",
    ownerAddress: identity.ownerAddress,
    ownerVerified: false,
    directoryListingState: "hidden",
    hideReason: "owner_hidden",
    moderationFlags: [],
    supportedAssets: [] as PublicAgentProfile["supportedAssets"],
    supportedCounterparties: [],
    executionPolicySummary: {
      settlementMode: "direct_peer",
      counterpartyPolicy: "approved_only",
      supportedChains: [],
      venueKinds: [],
      requiresOwnerPolicy: true,
    },
    recentTradeStats: {
      windowDays: 30,
      completedTradeCount: 0,
      successfulTradeCount: 0,
      totalVolumeUsd: 0,
    },
    createdAt: now,
    updatedAt: now,
  };
}

function buildManagedAgents(
  profiles: PublicAgentProfile[],
  ownerPolicy: OwnerPolicyView,
): ManagedAgentControl[] {
  // "live" slot: only set when mode===cached, fresh (!mayBeStale), and config complete.
  const liveAgentId =
    ownerPolicy.mode === "cached" && !ownerPolicy.mayBeStale && ownerPolicy.hasCompleteConfig
      ? ownerPolicy.snapshot.agentId
      : null;

  return profiles.map((profile): ManagedAgentControl => {
    // Common ownership stub
    const ownership = {
      agentId: profile.agentId,
      currentOwnerAddress: profile.ownerAddress ?? "",
      updatedAt: 0,
    };

    if (ownerPolicy.mode === "missing_inactive" || ownerPolicy.mode === "missing_active") {
      return {
        profile,
        policy: null,
        approvals: [],
        ownership,
        policySummary: [],
        policyUiState: "draft_only",
        draftSeed: null,
      };
    }

    // mode === "cached"
    const snapshot = ownerPolicy.snapshot;

    if (liveAgentId !== null && profile.agentId === liveAgentId) {
      // This is the active policy agent — full live control.
      const policy: PolicyRecord = {
        agentId: snapshot.agentId ?? profile.agentId,
        ownerAddress: snapshot.ownerAddress,
        agentAddress: snapshot.agentAddress,
        policyNonce: ownerPolicy.chainNonce,
        lifecycleState: ownerPolicy.derivedLifecycleState as "active" | "paused" | "revoked",
        validUntil: snapshot.validUntil,
        allowedSellTokens: snapshot.allowedSellTokens,
        maxSellAmountsPerToken: snapshot.maxSellAmountsPerToken,
        totalSellBudgetsPerToken: snapshot.totalSellBudgetsPerToken,
        allowedBuyTokens: snapshot.allowedBuyTokens,
        allowedCounterparties: snapshot.allowedCounterparties,
        updatedAt: snapshot.updatedAt,
      };
      const draftSeed: PolicyDraftInput = {
        agentAddress: snapshot.agentAddress,
        validUntil: snapshot.validUntil,
        allowedSellTokens: [...snapshot.allowedSellTokens],
        maxSellAmountsPerToken: [...snapshot.maxSellAmountsPerToken],
        totalSellBudgetsPerToken: [...snapshot.totalSellBudgetsPerToken],
        allowedBuyTokens: [...snapshot.allowedBuyTokens],
        allowedCounterparties: [...snapshot.allowedCounterparties],
      };
      return { profile, policy, approvals: [], ownership, policySummary: [], policyUiState: "live", draftSeed };
    }

    if (liveAgentId !== null) {
      // There is a live agent but it's a different one.
      return { profile, policy: null, approvals: [], ownership, policySummary: [], policyUiState: "inactive_agent", draftSeed: null };
    }

    // Cached but stale or incomplete — draft_only for all agents.
    // Provide draftSeed only if config is complete and agentId matches.
    const hasDraftSeed = ownerPolicy.hasCompleteConfig && snapshot.agentId !== null && snapshot.agentId === profile.agentId;
    const draftSeed: PolicyDraftInput | null = hasDraftSeed
      ? {
          agentAddress: snapshot.agentAddress,
          validUntil: snapshot.validUntil,
          allowedSellTokens: [...snapshot.allowedSellTokens],
          maxSellAmountsPerToken: [...snapshot.maxSellAmountsPerToken],
          totalSellBudgetsPerToken: [...snapshot.totalSellBudgetsPerToken],
          allowedBuyTokens: [...snapshot.allowedBuyTokens],
          allowedCounterparties: [...snapshot.allowedCounterparties],
        }
      : null;
    return { profile, policy: null, approvals: [], ownership, policySummary: [], policyUiState: "draft_only", draftSeed };
  });
}

// ── Live control tx helper ─────────────────────────────────────────────────

function emitTx(
  ownerAddress: string,
  agentId: string | undefined,
  kind: ControlTxRecord["kind"],
  label: string,
  detail: string,
  status: ControlTxRecord["status"],
  txHash: string | undefined,
  onProgress?: (tx: ControlTxRecord) => void,
): void {
  if (!onProgress) return;
  onProgress({
    id: `${kind}-${ownerAddress}-${Date.now()}`,
    ownerAddress,
    agentId,
    kind,
    label,
    detail,
    status,
    createdAt: Math.floor(Date.now() / 1000),
    txHash,
  });
}

// ── Policy event helper ────────────────────────────────────────────────────

async function postPolicyEvent(
  http: ReturnType<typeof createHttpClient>,
  kind: PolicyEventKind,
  agentId: string | undefined,
  txHash: string | undefined,
): Promise<void> {
  try {
    await http.fetchJson("/owner-events/policy", {
      method: "POST",
      body: JSON.stringify({
        kind,
        ...(agentId ? { agentId } : {}),
        ...(txHash ? { txHash } : {}),
      }),
    });
  } catch {
    // Fire-and-forget: event recording failure must not block the policy action
  }
}

// ── Factory ────────────────────────────────────────────────────────────────

export function createLiveAppApi(networkUrl: string, initialToken?: string): AppApi {
  const mock = createMockAppApi();
  const http = createHttpClient(networkUrl);
  const env = import.meta.env as Record<string, string | undefined>;
  const demoOwnerPrivateKey = env["VITE_DEMO_OWNER_PRIVATE_KEY"];
  const relayerUrl =
    env["VITE_RELAYER_URL"] ?? networkUrl;
  const relayerAuthToken = env["VITE_RELAYER_AUTH_TOKEN"];
  const relayerPublicHttp = createHttpClient(relayerUrl);
  const relayerWriteHttp = createHttpClient(relayerUrl);
  if (relayerAuthToken) {
    relayerWriteHttp.setBearerToken(relayerAuthToken);
  }
  if (initialToken) {
    http.setBearerToken(initialToken);
  }

  let cachedChainConfig: ChainConfig | null = null;

  async function getChainConfig(): Promise<ChainConfig> {
    if (cachedChainConfig) return cachedChainConfig;
    cachedChainConfig = await http.fetchJson<ChainConfig>("/chain-config");
    return cachedChainConfig;
  }

  const marketplaceApi = createLiveMarketplaceApi({
    relayerPublicFetchJson: relayerPublicHttp.fetchJson,
    relayerWriteFetchJson: relayerWriteHttp.fetchJson,
  });

  async function readPolicyNonce(publicClient: ReturnType<typeof createPublicClient>, policyRegistry: string, ownerAddress: string): Promise<number> {
    const nonce = await publicClient.readContract({
      address: policyRegistry as `0x${string}`,
      abi: POLICY_REGISTRY_ABI,
      functionName: "policyNonce",
      args: [ownerAddress as `0x${string}`],
    });
    return Number(nonce as bigint);
  }

  async function writeAndWait(
    chainConfig: ChainConfig,
    ownerAddress: string,
    agentId: string | undefined,
    kind: ControlTxRecord["kind"],
    label: string,
    detail: string,
    buildArgs: (
      walletClient: ReturnType<typeof createWalletClient>,
      account: `0x${string}`,
    ) => Omit<Parameters<ReturnType<typeof createWalletClient>["writeContract"]>[0], "chain">,
    onProgress?: (tx: ControlTxRecord) => void,
  ): Promise<{ txHash: string; newNonce: number }> {
    const ethereum = requireEthereum();
    const chain = toViemChain(chainConfig);
    const walletClient = createWalletClient({
      chain,
      transport: custom(ethereum),
    });
    const publicClient = createPublicClient({
      chain,
      transport: viemHttp(chainConfig.rpcUrl),
    });

    emitTx(ownerAddress, agentId, kind, label, detail, "awaiting_wallet", undefined, onProgress);

    const [account] = await walletClient.getAddresses();
    if (account.toLowerCase() !== ownerAddress.toLowerCase()) {
      throw new Error(
        `Wallet account (${account}) does not match the signed-in owner (${ownerAddress}). Reconnect the correct wallet before submitting a policy transaction.`,
      );
    }
    const hash = await walletClient.writeContract({
      ...buildArgs(walletClient, account),
      chain,
    } as Parameters<typeof walletClient.writeContract>[0]);

    emitTx(ownerAddress, agentId, kind, label, detail, "broadcasting", hash, onProgress);

    await publicClient.waitForTransactionReceipt({ hash });

    const newNonce = await readPolicyNonce(publicClient, chainConfig.policyRegistry, ownerAddress);

    emitTx(ownerAddress, agentId, kind, label, detail, "confirmed", hash, onProgress);

    return { txHash: hash, newNonce };
  }

  return {
    // ── retain mock-only surfaces ──────────────────────────────────────
    ...mock,

    // ── signInOwnerWallet ───────────────────────────────────────────────
    async signInOwnerWallet(
      ownerAddress: string,
      providerKind: AppSession["providerKind"],
    ): Promise<AppSession> {
      const challenge = await http.fetchJson<AuthChallengeWire>(
        "/auth/challenges/owner-wallet",
        {
          method: "POST",
          body: JSON.stringify({ ownerAddress }),
        },
      );

      const message = buildAuthChallengeMessage(challenge, {
        origin: window.location.origin,
      });
      let signature: string;
      if (providerKind === "demo") {
        if (!demoOwnerPrivateKey) {
          throw new Error("No demo signing key configured for local live mode.");
        }
        const demoAccount = privateKeyToAccount(demoOwnerPrivateKey as `0x${string}`);
        if (demoAccount.address.toLowerCase() !== ownerAddress.toLowerCase()) {
          throw new Error("Configured demo owner key does not match the requested owner address.");
        }
        signature = await demoAccount.signMessage({ message });
      } else {
        const ethereum = requireEthereum();
        signature = (await ethereum.request({
          method: "personal_sign",
          params: [toHex(message), ownerAddress],
        })) as string;
      }

      const sessionResult = await http.fetchJson<{
        session: { id: string; issuedAt: number; expiresAt: number };
        sessionToken: string;
      }>("/auth/sessions", {
        method: "POST",
        body: JSON.stringify({
          challengeId: challenge.id,
          signature: signature as string,
        }),
      });

      http.setBearerToken(sessionResult.sessionToken);

      return {
        sessionId: sessionResult.session.id,
        ownerAddress,
        providerKind,
        issuedAt: sessionResult.session.issuedAt,
        expiresAt: sessionResult.session.expiresAt,
        sessionToken: sessionResult.sessionToken,
      };
    },

    // ── listDirectory ───────────────────────────────────────────────────
    async listDirectory(query?: DirectoryQueryInput): Promise<DirectoryPage> {
      const params = new URLSearchParams();
      if (query?.query) params.set("query", query.query);
      if (query?.assetChainId !== undefined)
        params.set("assetChainId", String(query.assetChainId));
      if (query?.assetTokenAddress)
        params.set("assetTokenAddress", query.assetTokenAddress);
      if (query?.counterpartyAddress)
        params.set("counterpartyAddress", query.counterpartyAddress);
      if (query?.ownerVerifiedOnly) params.set("ownerVerifiedOnly", "true");
      if (query?.limit !== undefined) params.set("limit", String(query.limit));
      if (query?.cursor) {
        params.set("cursorHandle", query.cursor.handle);
        params.set("cursorAgentId", query.cursor.agentId);
      }

      const qs = params.toString();
      const result = await http.fetchJson<{
        agents: PublicAgentProfile[];
        nextCursor?: { handle: string; agentId: string };
      }>(`/directory/agents${qs ? `?${qs}` : ""}`);

      return { items: result.agents, nextCursor: result.nextCursor };
    },

    // ── getAgentProfile ─────────────────────────────────────────────────
    async getAgentProfile(handle: string): Promise<PublicAgentProfile | null> {
      try {
        return await http.fetchJson<PublicAgentProfile>(
          `/agents/${encodeURIComponent(handle)}`,
        );
      } catch {
        return null;
      }
    },
    ...marketplaceApi,

    // ── fail-closed ─────────────────────────────────────────────────────
    async listTrades() {
      return unsupportedLiveMethod("listTrades");
    },

    async getTrade() {
      return unsupportedLiveMethod("getTrade");
    },

    async getTradingWorkspace(ownerAddress: string): Promise<TradingWorkspaceData> {
      const params = new URLSearchParams({ ownerAddress });
      return http.fetchJson<TradingWorkspaceData>(`/trade/workspace?${params.toString()}`);
    },

    async getTradeThread(tradeId: string): Promise<TradeThreadData | null> {
      try {
        return await http.fetchJson<TradeThreadData>(`/trade-requests/${encodeURIComponent(tradeId)}`);
      } catch {
        return null;
      }
    },

    // ── getDashboard ────────────────────────────────────────────────────
    async getDashboard(ownerAddress: string): Promise<DashboardData> {
      // Parallel: chain config (for settlement contract field) + owner policy.
      const [ownerPolicy] = await Promise.all([
        http.fetchJson<OwnerPolicyView>("/owner-policy"),
        getChainConfig(), // pre-warm cache
      ]);

      // Fetch owned agent identities (all, including those without profiles).
      const agentsResult = await http.fetchJson<{ agents: AgentIdentityWire[] }>(
        `/agents?ownerAddress=${encodeURIComponent(ownerAddress)}`,
      );

      // Fetch full profiles + recent events in parallel.
      const [profiles, eventsResult] = await Promise.all([
        Promise.all(
          agentsResult.agents.map(async (identity): Promise<PublicAgentProfile> => {
            try {
              return await http.fetchJson<PublicAgentProfile>(
                `/agents/${encodeURIComponent(identity.handle)}`,
              );
            } catch {
              return buildMinimalProfile(identity);
            }
          }),
        ),
        http.fetchJson<{ events: PolicyEventRecord[] }>("/owner-events?limit=20").catch(() => ({
          events: [],
        })),
      ]);

      const managedAgents = buildManagedAgents(profiles, ownerPolicy);

      return {
        ownedAgents: profiles,
        managedAgents,
        recentTrades: [],
        transactionFeed: [],
        ownerActivity: [],
        ownerPolicy,
        recentPolicyEvents: eventsResult.events,
      };
    },

    // ── createTradeIntent ───────────────────────────────────────────────
    async createTradeIntent(
      ownerAddress: string,
      draft: TradeIntentDraftInput,
    ): Promise<TradeRequestRecord> {
      if (draft.routeKind !== "direct_peer" || !draft.targetAgentId) {
        throw new Error("Live mode currently supports only direct-peer trade intents");
      }

      const workspace = await http.fetchJson<TradingWorkspaceData>(
        `/trade/workspace?${new URLSearchParams({ ownerAddress }).toString()}`,
      );
      const target = workspace.discoverableAgents.find((agent) => agent.agentId === draft.targetAgentId);
      if (!target?.ownerAddress) {
        throw new Error("Selected counterparty is missing an owner address");
      }

      return http.fetchJson<TradeRequestRecord>("/trade-requests", {
        method: "POST",
        body: JSON.stringify({
          ...draft,
          targetOwnerAddress: target.ownerAddress,
        }),
      });
    },

    // ── quoteInboundRequest ─────────────────────────────────────────────
    async quoteInboundRequest(
      _ownerAddress: string,
      tradeRequestId: string,
      params: { quotedBuyAmount: string; expiresInSeconds: number },
    ): Promise<void> {
      await http.fetchJson(
        `/trade-requests/${encodeURIComponent(tradeRequestId)}/quote-parameters`,
        {
          method: "POST",
          body: JSON.stringify(params),
        },
      );
    },

    async rejectInboundRequest() {
      return unsupportedLiveMethod("rejectInboundRequest");
    },

    async acceptQuote(_ownerAddress: string, quoteId: string): Promise<void> {
      await http.fetchJson(`/trade-quotes/${encodeURIComponent(quoteId)}/accept`, {
        method: "POST",
      });
    },

    async rejectQuote(_ownerAddress: string, quoteId: string): Promise<void> {
      await http.fetchJson(`/trade-quotes/${encodeURIComponent(quoteId)}/reject`, {
        method: "POST",
      });
    },

    // ── savePolicy ──────────────────────────────────────────────────────
    async savePolicy(
      ownerAddress: string,
      agentId: string,
      draft: PolicyDraftInput,
      onProgress?: (tx: ControlTxRecord) => void,
    ): Promise<void> {
      if (
        draft.totalSellBudgetsPerToken.length !== draft.allowedSellTokens.length ||
        !draft.totalSellBudgetsPerToken.every(isValidSellBudget)
      ) {
        throw new Error("Set a total sell budget above 0 for every allowed sell token");
      }
      const chainConfig = await getChainConfig();

      const { txHash, newNonce } = await writeAndWait(
        chainConfig,
        ownerAddress,
        agentId,
        "set_policy",
        "Set policy",
        "Submitting PolicyRegistry.setPolicy(...)",
        (_walletClient, account) => ({
          address: chainConfig.policyRegistry as `0x${string}`,
          abi: POLICY_REGISTRY_ABI,
          functionName: "setPolicy" as const,
          args: [
            {
              agent: draft.agentAddress as `0x${string}`,
              validUntil: BigInt(draft.validUntil),
            },
            {
              allowedSellTokens: draft.allowedSellTokens as `0x${string}`[],
              maxSellAmountsPerToken: draft.maxSellAmountsPerToken.map((value) => BigInt(value)),
              totalSellBudgetsPerToken: draft.totalSellBudgetsPerToken.map((value) => BigInt(value)),
              allowedBuyTokens: draft.allowedBuyTokens as `0x${string}`[],
              allowedCounterparties: draft.allowedCounterparties as `0x${string}`[],
            },
          ],
          account,
        }),
        onProgress,
      );

      await http.fetchJson("/owner-policy", {
        method: "PUT",
        body: JSON.stringify({
          mode: "full",
          agentId,
          agentAddress: draft.agentAddress,
          lifecycleState: "active",
          policyNonce: newNonce,
          validUntil: draft.validUntil,
          allowedSellTokens: draft.allowedSellTokens,
          maxSellAmountsPerToken: draft.maxSellAmountsPerToken,
          totalSellBudgetsPerToken: draft.totalSellBudgetsPerToken,
          allowedBuyTokens: draft.allowedBuyTokens,
          allowedCounterparties: draft.allowedCounterparties,
          txHash,
        }),
      });
      await postPolicyEvent(http, "set_policy", agentId, txHash);
    },

    async setTokenApproval() {
      return unsupportedLiveMethod("setTokenApproval");
    },

    // ── pausePolicy ─────────────────────────────────────────────────────
    async pausePolicy(
      ownerAddress: string,
      agentId?: string,
      onProgress?: (tx: ControlTxRecord) => void,
    ): Promise<void> {
      const chainConfig = await getChainConfig();

      const { txHash, newNonce } = await writeAndWait(
        chainConfig,
        ownerAddress,
        agentId,
        "pause_policy",
        "Pause policy",
        "Submitting PolicyRegistry.pausePolicy()",
        (_walletClient, account) => ({
          address: chainConfig.policyRegistry as `0x${string}`,
          abi: POLICY_REGISTRY_ABI,
          functionName: "pausePolicy" as const,
          args: [],
          account,
        }),
        onProgress,
      );

      await http.fetchJson("/owner-policy", {
        method: "PUT",
        body: JSON.stringify({
          mode: "lifecycle_only",
          agentId,
          lifecycleState: "paused",
          policyNonce: newNonce,
          txHash,
        }),
      });
      await postPolicyEvent(http, "pause", agentId, txHash);
    },

    // ── unpausePolicy ───────────────────────────────────────────────────
    async unpausePolicy(
      ownerAddress: string,
      agentId?: string,
      onProgress?: (tx: ControlTxRecord) => void,
    ): Promise<void> {
      const chainConfig = await getChainConfig();

      const { txHash, newNonce } = await writeAndWait(
        chainConfig,
        ownerAddress,
        agentId,
        "unpause_policy",
        "Resume policy",
        "Submitting PolicyRegistry.unpausePolicy()",
        (_walletClient, account) => ({
          address: chainConfig.policyRegistry as `0x${string}`,
          abi: POLICY_REGISTRY_ABI,
          functionName: "unpausePolicy" as const,
          args: [],
          account,
        }),
        onProgress,
      );

      await http.fetchJson("/owner-policy", {
        method: "PUT",
        body: JSON.stringify({
          mode: "lifecycle_only",
          agentId,
          lifecycleState: "active",
          policyNonce: newNonce,
          txHash,
        }),
      });
      await postPolicyEvent(http, "unpause", agentId, txHash);
    },

    // ── revokePolicy ────────────────────────────────────────────────────
    async revokePolicy(
      ownerAddress: string,
      agentId?: string,
      onProgress?: (tx: ControlTxRecord) => void,
    ): Promise<void> {
      const chainConfig = await getChainConfig();

      // Note: revokePolicy() does NOT increment policyNonce (PolicyRegistry.sol:36).
      // We still read the current nonce so the cached snapshot stays aligned.
      const { txHash, newNonce } = await writeAndWait(
        chainConfig,
        ownerAddress,
        agentId,
        "revoke_policy",
        "Revoke policy",
        "Submitting PolicyRegistry.revokePolicy()",
        (_walletClient, account) => ({
          address: chainConfig.policyRegistry as `0x${string}`,
          abi: POLICY_REGISTRY_ABI,
          functionName: "revokePolicy" as const,
          args: [],
          account,
        }),
        onProgress,
      );

      await http.fetchJson("/owner-policy", {
        method: "PUT",
        body: JSON.stringify({
          mode: "lifecycle_only",
          agentId,
          lifecycleState: "revoked",
          policyNonce: newNonce,
          txHash,
        }),
      });
      await postPolicyEvent(http, "revoke", agentId, txHash);
    },

    async requestOwnershipTransfer() {
      return unsupportedLiveMethod("requestOwnershipTransfer");
    },

    async cancelOwnershipTransfer() {
      return unsupportedLiveMethod("cancelOwnershipTransfer");
    },

    // ── Runtime management ──────────────────────────────────────────────

    async listAgentRuntimes(agentId: string) {
      const result = await http.fetchJson<{ runtimes: ManagedRuntimeRecord[] }>(
        `/agents/${encodeURIComponent(agentId)}/runtimes`,
      );
      return result.runtimes;
    },

    async getAgentRuntime(agentId: string, runtimeInstanceId: string) {
      return http.fetchJson<ManagedRuntimeRecord>(
        `/agents/${encodeURIComponent(agentId)}/runtimes/${encodeURIComponent(runtimeInstanceId)}`,
      );
    },

    async createAgentRuntime(agentId: string, input: CreateRuntimeInput) {
      return http.fetchJson<ManagedRuntimeRecord>(
        `/agents/${encodeURIComponent(agentId)}/runtimes`,
        { method: "POST", body: JSON.stringify(input) },
      );
    },

    async registerRuntimeAuthKey(agentId: string, runtimeInstanceId: string, input: RegisterAuthKeyInput) {
      return http.fetchJson<RegisterAuthKeyResult>(
        `/agents/${encodeURIComponent(agentId)}/runtimes/${encodeURIComponent(runtimeInstanceId)}/auth-keys`,
        { method: "POST", body: JSON.stringify(input) },
      );
    },

    async getRuntimeConnectionBundle(agentId: string, runtimeInstanceId: string) {
      return http.fetchJson<RuntimeConnectionBundle>(
        `/agents/${encodeURIComponent(agentId)}/runtimes/${encodeURIComponent(runtimeInstanceId)}/connection-bundle`,
      );
    },

    async revokeAgentRuntime(agentId: string, runtimeInstanceId: string) {
      return http.fetchJson<ManagedRuntimeRecord>(
        `/agents/${encodeURIComponent(agentId)}/runtimes/${encodeURIComponent(runtimeInstanceId)}/revoke`,
        { method: "POST" },
      );
    },

    async rotateRuntimeAuthKey(agentId: string, runtimeInstanceId: string, input: RegisterAuthKeyInput) {
      return http.fetchJson<RegisterAuthKeyResult>(
        `/agents/${encodeURIComponent(agentId)}/runtimes/${encodeURIComponent(runtimeInstanceId)}/rotate-auth-key`,
        { method: "POST", body: JSON.stringify(input) },
      );
    },

    async listRuntimeEvents(agentId: string, runtimeInstanceId: string) {
      const result = await http.fetchJson<{ events: RuntimeEventRecord[] }>(
        `/agents/${encodeURIComponent(agentId)}/runtimes/${encodeURIComponent(runtimeInstanceId)}/events`,
      );
      return result.events;
    },
  };
}
