import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicClient, createWalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { createLiveAppApi } from "./live";

// Mock viem so wallet/chain calls don't require a live chain in tests.
// createWalletClient and createPublicClient are replaced with vi.fn(); each
// test that exercises writeAndWait configures their return values inline.
vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    createWalletClient: vi.fn(),
    createPublicClient: vi.fn(),
    custom: vi.fn().mockReturnValue({}),
    http: vi.fn().mockReturnValue({}),
  };
});

const OWNER = "0x1111111111111111111111111111111111111111" as const;
const AGENT_ID = "agent-uuid-001";
const AGENT_HANDLE = "my-agent";

const CHAIN_CONFIG = {
  chainId: 8453,
  rpcUrl: "http://localhost:8545",
  policyRegistry: "0x0000000000000000000000000000000000000001",
  settlementContract: "0x0000000000000000000000000000000000000002",
};

const MISSING_INACTIVE_POLICY = {
  mode: "missing_inactive",
  snapshot: null,
  chainNonce: 0,
  chainActiveAgent: null,
  mayBeStale: true,
};

const AGENT_IDENTITY = {
  agentId: AGENT_ID,
  handle: AGENT_HANDLE,
  displayName: "My Agent",
  ownerAddress: OWNER,
  lifecycleState: "active",
};

// Minimal fields needed to satisfy PublicAgentProfile shape
const FULL_PROFILE = {
  agentId: AGENT_ID,
  handle: AGENT_HANDLE,
  displayName: "My Agent",
  lifecycleState: "active",
  visibility: "public",
  ownerAddress: OWNER,
  ownerVerified: true,
  directoryListingState: "listed",
  moderationFlags: [],
  supportedAssets: [
    { tokenAddress: "0xaaaa000000000000000000000000000000000001", symbol: "USDC" },
  ],
  supportedCounterparties: [],
  executionPolicySummary: {
    settlementMode: "direct_peer",
    counterpartyPolicy: "open",
    supportedChains: [],
    venueKinds: [],
    requiresOwnerPolicy: true,
  },
  recentTradeStats: { windowDays: 30, completedTradeCount: 0, successfulTradeCount: 0, totalVolumeUsd: 0 },
  createdAt: 1000,
  updatedAt: 1000,
};

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  delete (window as typeof window & { ethereum?: unknown }).ethereum;
});

// ── helpers ─────────────────────────────────────────────────────────────────

function setupViemMocks(txHash = "0xtxhash", nonce = BigInt(2)) {
  vi.mocked(createWalletClient).mockReturnValue({
    getAddresses: vi.fn().mockResolvedValue([OWNER]),
    writeContract: vi.fn().mockResolvedValue(txHash),
  } as unknown as ReturnType<typeof createWalletClient>);

  vi.mocked(createPublicClient).mockReturnValue({
    waitForTransactionReceipt: vi.fn().mockResolvedValue({}),
    readContract: vi.fn().mockResolvedValue(nonce),
  } as unknown as ReturnType<typeof createPublicClient>);
}

function stubFetch(...responses: Array<{ status?: number; body: unknown }>) {
  const fetchMock = vi.fn();
  for (const { status = 200, body } of responses) {
    fetchMock.mockResolvedValueOnce({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
  }
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// ── tests ────────────────────────────────────────────────────────────────────

describe("createLiveAppApi", () => {
  it("POSTs quote parameters to /trade-requests/:id/quote-parameters with bearer token", async () => {
    const fetchMock = stubFetch({ body: { ok: true, relayerQuoteId: "q-1", deadlineAt: 9999 } });

    const api = createLiveAppApi("http://localhost:4000", "my-token");
    await api.quoteInboundRequest(OWNER, "request-abc", { quotedBuyAmount: "999", expiresInSeconds: 60 });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/trade-requests/request-abc/quote-parameters");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ quotedBuyAmount: "999", expiresInSeconds: 60 });
    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer my-token");
  });

  it("throws when no injected wallet is available", async () => {
    stubFetch({
      body: {
        id: "challenge-1",
        subjectKind: "owner_wallet",
        signerAddress: OWNER,
        challengeKind: "human_wallet_sign_in",
        challengeNonce: "nonce-1",
        state: "pending",
        issuedAt: 1,
        expiresAt: 2,
        ownerAddress: OWNER,
      },
    });

    const api = createLiveAppApi("http://localhost:4000");

    await expect(api.signInOwnerWallet(OWNER, "injected")).rejects.toThrow(
      /no wallet available/i,
    );
  });

  it("can sign in with the configured demo owner key in live mode", async () => {
    const demoPrivateKey =
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
    const demoOwner = privateKeyToAccount(demoPrivateKey).address;
    vi.stubEnv("VITE_DEMO_OWNER_PRIVATE_KEY", demoPrivateKey);

    const fetchMock = stubFetch(
      {
        body: {
          id: "challenge-1",
          subjectKind: "owner_wallet",
          signerAddress: demoOwner,
          challengeKind: "human_wallet_sign_in",
          challengeNonce: "nonce-1",
          state: "pending",
          issuedAt: 1,
          expiresAt: 2,
          ownerAddress: demoOwner,
        },
      },
      {
        body: {
          session: { id: "session-1", issuedAt: 1, expiresAt: 2 },
          sessionToken: "demo-session-token",
        },
      },
    );

    const api = createLiveAppApi("http://localhost:4000");
    const session = await api.signInOwnerWallet(demoOwner, "demo");

    expect(session.providerKind).toBe("demo");
    expect(session.sessionToken).toBe("demo-session-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("restores bearer auth from initialToken so reloads stay authenticated", async () => {
    const fetchMock = stubFetch({
      body: {
        dispatchRequests: [],
        acceptRequests: [],
        refreshQuotes: [],
        discoverableAgents: [],
        pendingQuotes: [],
        recentEvents: [],
      },
    });

    const api = createLiveAppApi("http://localhost:4000", "stored-token-abc");
    await api.getTradingWorkspace(OWNER);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer stored-token-abc",
    );
  });

  it("sends bearer token on getTradingWorkspace after sign-in", async () => {
    const challengeResponse = {
      id: "challenge-1",
      subjectKind: "owner_wallet",
      signerAddress: OWNER,
      challengeKind: "human_wallet_sign_in",
      challengeNonce: "nonce-1",
      state: "pending",
      issuedAt: 1000,
      expiresAt: 2000,
      ownerAddress: OWNER,
    };
    const sessionResponse = {
      session: { id: "session-1", issuedAt: 1000, expiresAt: 2000 },
      sessionToken: "live-token-xyz",
    };
    const workspaceResponse = {
      dispatchRequests: [],
      acceptRequests: [],
      refreshQuotes: [],
      discoverableAgents: [],
      pendingQuotes: [],
      recentEvents: [],
    };

    const fetchMock = stubFetch(
      { body: challengeResponse },
      { body: sessionResponse },
      { body: workspaceResponse },
    );

    const ethereum = { request: vi.fn().mockResolvedValue(["0xsignature"]) };
    (window as typeof window & { ethereum: unknown }).ethereum = ethereum;

    const api = createLiveAppApi("http://localhost:4000");
    const sess = await api.signInOwnerWallet(OWNER, "injected");

    expect(sess.sessionToken).toBe("live-token-xyz");

    await api.getTradingWorkspace(OWNER);

    const [, workspaceInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect((workspaceInit.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer live-token-xyz",
    );
  });

  it("sends bearer token on createTradeIntent and acceptQuote", async () => {
    const workspaceResponse = {
      dispatchRequests: [],
      acceptRequests: [],
      refreshQuotes: [],
      discoverableAgents: [
        { agentId: "agent-mm", ownerAddress: "0x2222222222222222222222222222222222222222" },
      ],
      pendingQuotes: [],
      recentEvents: [],
    };
    const fetchMock = stubFetch(
      { body: workspaceResponse },
      { status: 201, body: { requestId: "req-1", lifecycle: "pending_execution" } },
      { body: {} },
    );

    const api = createLiveAppApi("http://localhost:4000", "token-for-trade");

    await api.createTradeIntent(OWNER, {
      requesterAgentId: "agent-taker",
      routeKind: "direct_peer",
      targetAgentId: "agent-mm",
      sellToken: "0xAAA",
      buyToken: "0xBBB",
      sellAmount: "1000",
      minBuyAmount: "1",
      expiresInSeconds: 120,
    });

    const [, tradeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((tradeInit.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer token-for-trade",
    );

    await api.acceptQuote(OWNER, "quote-1");

    const [, acceptInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect((acceptInit.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer token-for-trade",
    );
  });

  it("uses the relayer URL for marketplace reads without auth and marketplace writes with relayer auth when configured", async () => {
    vi.stubEnv("VITE_RELAYER_URL", "http://localhost:3000");
    vi.stubEnv("VITE_RELAYER_AUTH_TOKEN", "relayer-secret-token");

    const fetchMock = stubFetch(
      {
        body: {
          listings: [
            {
              id: "listing-1",
              ownerAddress: OWNER,
              agentAddress: null,
              direction: "sell",
              sellToken: "0x5000000000000000000000000000000000000005",
              buyToken: "0x6000000000000000000000000000000000000006",
              sizeMin: "100",
              sizeMax: "500",
              remainingQuantity: "500",
              priceMode: { type: "negotiable" },
              note: null,
              visibilityScope: "public",
              allowedCounterparties: null,
              settlementChain: "base",
              maxDeadlineSeconds: 600,
              status: "active",
              expiresAt: 1800000000,
              createdAt: 1700000000,
              updatedAt: 1700000000,
            },
          ],
          total: 1,
        },
      },
      {
        body: {
          address: OWNER,
          status: "online",
        },
      },
    );

    const api = createLiveAppApi("http://localhost:4000", "network-session-token");

    const listings = await api.getMarketplaceListings({ direction: "sell" });
    expect(listings.total).toBe(1);

    await api.heartbeatMarketplace({ address: OWNER });

    const [readUrl, readInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(readUrl).toContain("http://localhost:3000/marketplace/listings");
    expect((readInit.headers as Record<string, string>)["authorization"]).toBeUndefined();

    const [writeUrl, writeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(writeUrl).toBe("http://localhost:3000/marketplace/heartbeat");
    expect((writeInit.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer relayer-secret-token",
    );
  });

  it("serializes repeated marketplace status filters as repeated query params", async () => {
    vi.stubEnv("VITE_RELAYER_URL", "http://localhost:3000");

    const fetchMock = stubFetch({
      body: {
        listings: [],
        total: 0,
      },
    });

    const api = createLiveAppApi("http://localhost:4000", "network-session-token");

    await api.getMarketplaceListings({
      ownerAddress: OWNER,
      status: ["active", "paused", "cancelled"],
      limit: 24,
    });

    const [readUrl] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(readUrl).toContain("ownerAddress=");
    expect(readUrl).toContain("status=active");
    expect(readUrl).toContain("status=paused");
    expect(readUrl).toContain("status=cancelled");
    expect(readUrl).not.toContain("status=active%2Cpaused%2Ccancelled");
  });

  it("validates marketplace live responses against the shared API schemas", async () => {
    vi.stubEnv("VITE_RELAYER_URL", "http://localhost:3000");

    stubFetch({
      body: {
        listings: [{ bad: true }],
        total: 1,
      },
    });

    const api = createLiveAppApi("http://localhost:4000");

    await expect(api.getMarketplaceListings()).rejects.toThrow(
      "Invalid getMarketplaceListings response",
    );
  });

  // ── getDashboard ─────────────────────────────────────────────────────────

  describe("getDashboard", () => {
    it("fetches owner-policy and chain-config in parallel, then agents, then per-agent profiles", async () => {
      const fetchMock = stubFetch(
        { body: MISSING_INACTIVE_POLICY },      // /owner-policy (parallel)
        { body: CHAIN_CONFIG },                  // /chain-config (parallel, cache warmup)
        { body: { agents: [AGENT_IDENTITY] } },  // /agents?ownerAddress=
        { body: FULL_PROFILE },                  // /agents/my-agent (parallel)
        { body: { events: [] } },                // /owner-events?limit=20 (parallel)
      );

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      const result = await api.getDashboard(OWNER);

      expect(fetchMock).toHaveBeenCalledTimes(5);
      const urls = fetchMock.mock.calls.map((call) => call[0] as string);
      // First two are parallel — either order is acceptable
      expect(urls.slice(0, 2)).toEqual(
        expect.arrayContaining([
          expect.stringContaining("/owner-policy"),
          expect.stringContaining("/chain-config"),
        ]),
      );
      expect(urls[2]).toContain(`/agents?ownerAddress=${encodeURIComponent(OWNER)}`);
      // profiles + events fetched in parallel (urls[3] and urls[4] in either order)
      expect(urls.slice(3)).toEqual(
        expect.arrayContaining([
          expect.stringContaining(`/agents/${AGENT_HANDLE}`),
          expect.stringContaining("/owner-events"),
        ]),
      );

      expect(result.ownerPolicy.mode).toBe("missing_inactive");
      expect(result.ownedAgents).toHaveLength(1);
      expect(result.managedAgents).toHaveLength(1);
      expect(result.managedAgents[0].policyUiState).toBe("draft_only");
      expect(result.managedAgents[0].policy).toBeNull();
      expect(result.recentPolicyEvents).toEqual([]);
    });

    it("falls back to minimal profile stub when /agents/:handle fails", async () => {
      stubFetch(
        { body: MISSING_INACTIVE_POLICY },
        { body: CHAIN_CONFIG },
        { body: { agents: [AGENT_IDENTITY] } },
        { status: 404, body: { code: "not_found", message: "Not found" } },
      );

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      const result = await api.getDashboard(OWNER);

      expect(result.ownedAgents).toHaveLength(1);
      expect(result.ownedAgents[0].agentId).toBe(AGENT_ID);
      // Minimal profile has no supported assets
      expect(result.ownedAgents[0].supportedAssets).toEqual([]);
    });

    it("minimal profile fallback preserves identity lifecycle and uses unlisted visibility", async () => {
      const inactiveIdentity = { ...AGENT_IDENTITY, lifecycleState: "suspended" };
      stubFetch(
        { body: MISSING_INACTIVE_POLICY },
        { body: CHAIN_CONFIG },
        { body: { agents: [inactiveIdentity] } },
        { status: 404, body: { code: "not_found", message: "Not found" } },
      );

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      const result = await api.getDashboard(OWNER);

      expect(result.ownedAgents[0].lifecycleState).toBe("suspended");
      expect(result.ownedAgents[0].visibility).toBe("unlisted");
      expect(result.ownedAgents[0].directoryListingState).toBe("hidden");
    });

    it("marks the matching agent as live when ownerPolicy is cached, fresh, and complete", async () => {
      const cachedPolicy = {
        mode: "cached",
        snapshot: {
          ownerAddress: OWNER,
          agentAddress: "0x2222222222222222222222222222222222222222",
          agentId: AGENT_ID,
          lifecycleState: "active",
          storedPolicyNonce: 1,
          hasCompleteConfig: true,
          validUntil: 0,
          allowedSellTokens: [],
          maxSellAmountsPerToken: [],
          totalSellBudgetsPerToken: [],
          allowedBuyTokens: [],
          allowedCounterparties: [],
          txHash: null,
          updatedAt: 1000,
        },
        derivedLifecycleState: "active",
        chainNonce: 1,
        chainActiveAgent: "0x2222222222222222222222222222222222222222",
        mayBeStale: false,
        hasCompleteConfig: true,
      };

      stubFetch(
        { body: cachedPolicy },
        { body: CHAIN_CONFIG },
        { body: { agents: [AGENT_IDENTITY] } },
        { body: FULL_PROFILE },
      );

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      const result = await api.getDashboard(OWNER);

      expect(result.managedAgents[0].policyUiState).toBe("live");
      expect(result.managedAgents[0].policy).not.toBeNull();
      expect(result.managedAgents[0].draftSeed).not.toBeNull();
    });
  });

  // ── savePolicy ───────────────────────────────────────────────────────────

  describe("savePolicy", () => {
    it("rejects when the active wallet account does not match the session owner", async () => {
      const DIFFERENT_ACCOUNT = "0x9999999999999999999999999999999999999999";
      (window as typeof window & { ethereum: unknown }).ethereum = { request: vi.fn() };
      // getAddresses returns a different account than OWNER
      vi.mocked(createWalletClient).mockReturnValue({
        getAddresses: vi.fn().mockResolvedValue([DIFFERENT_ACCOUNT]),
        writeContract: vi.fn(),
      } as unknown as ReturnType<typeof createWalletClient>);
      vi.mocked(createPublicClient).mockReturnValue({
        waitForTransactionReceipt: vi.fn(),
        readContract: vi.fn(),
      } as unknown as ReturnType<typeof createPublicClient>);

      stubFetch({ body: CHAIN_CONFIG });

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      await expect(
        api.savePolicy(OWNER, AGENT_ID, {
          agentAddress: "0x2222222222222222222222222222222222222222",
          validUntil: 0,
          allowedSellTokens: [],
          maxSellAmountsPerToken: [],
          totalSellBudgetsPerToken: [],
          allowedBuyTokens: [],
          allowedCounterparties: [],
        }),
      ).rejects.toThrow(/does not match the signed-in owner/i);
    });

    it("sends PUT /owner-policy mode:full with correct fields after wallet tx", async () => {
      (window as typeof window & { ethereum: unknown }).ethereum = { request: vi.fn() };
      setupViemMocks("0xdeadbeef01", BigInt(3));

      const fetchMock = stubFetch(
        { body: CHAIN_CONFIG }, // /chain-config
        { body: {} },           // PUT /owner-policy
        { body: {} },           // POST /owner-events/policy
      );

      const draft = {
        agentAddress: "0x2222222222222222222222222222222222222222",
        validUntil: 9999,
        allowedSellTokens: ["0x3333333333333333333333333333333333333333"],
        maxSellAmountsPerToken: ["500"],
        totalSellBudgetsPerToken: ["2000"],
        allowedBuyTokens: ["0x4444444444444444444444444444444444444444"],
        allowedCounterparties: [],
      };

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      await api.savePolicy(OWNER, AGENT_ID, draft);

      expect(fetchMock).toHaveBeenCalledTimes(3);
      const [putUrl, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(putUrl).toContain("/owner-policy");
      expect(putInit.method).toBe("PUT");

      const body = JSON.parse(putInit.body as string);
      expect(body.mode).toBe("full");
      expect(body.agentId).toBe(AGENT_ID);
      expect(body.agentAddress).toBe(draft.agentAddress);
      expect(body.lifecycleState).toBe("active");
      expect(body.policyNonce).toBe(3); // Number(BigInt(3)) from mock readContract
      expect(body.txHash).toBe("0xdeadbeef01");
      expect(body.allowedSellTokens).toEqual(draft.allowedSellTokens);
      expect(body.maxSellAmountsPerToken).toEqual(draft.maxSellAmountsPerToken);
      expect(body.totalSellBudgetsPerToken).toEqual(["2000"]);
    });

    it.each([[["0"]], [[""]], [[]]])(
      "refuses budgets %j before asking the wallet",
      async (totalSellBudgetsPerToken) => {
        const fetchMock = stubFetch({ body: CHAIN_CONFIG });
        const api = createLiveAppApi("http://localhost:4000", "test-token");
        await expect(
          api.savePolicy(OWNER, AGENT_ID, {
            agentAddress: "0x2222222222222222222222222222222222222222",
            validUntil: 0,
            allowedSellTokens: ["0x3333333333333333333333333333333333333333"],
            maxSellAmountsPerToken: ["500"],
            totalSellBudgetsPerToken,
            allowedBuyTokens: ["0x4444444444444444444444444444444444444444"],
            allowedCounterparties: [],
          }),
        ).rejects.toThrow("total sell budget");
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );
  });

  // ── pausePolicy ──────────────────────────────────────────────────────────

  describe("pausePolicy", () => {
    it("sends PUT /owner-policy mode:lifecycle_only with lifecycleState paused", async () => {
      (window as typeof window & { ethereum: unknown }).ethereum = { request: vi.fn() };
      setupViemMocks("0xpausehash", BigInt(1));

      const fetchMock = stubFetch(
        { body: CHAIN_CONFIG },
        { body: {} },
      );

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      await api.pausePolicy(OWNER, AGENT_ID);

      const [, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      const body = JSON.parse(putInit.body as string);
      expect(body.mode).toBe("lifecycle_only");
      expect(body.lifecycleState).toBe("paused");
      expect(body.agentId).toBe(AGENT_ID);
      expect(body.txHash).toBe("0xpausehash");
    });

    it("omits agentId when called without one (owner-scoped emergency pause)", async () => {
      (window as typeof window & { ethereum: unknown }).ethereum = { request: vi.fn() };
      setupViemMocks("0xemergencyhash", BigInt(1));

      const fetchMock = stubFetch({ body: CHAIN_CONFIG }, { body: {} });

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      await api.pausePolicy(OWNER, undefined);

      const [, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      const body = JSON.parse(putInit.body as string);
      expect(body.agentId).toBeUndefined();
      expect(body.lifecycleState).toBe("paused");
    });
  });

  // ── revokePolicy ─────────────────────────────────────────────────────────

  describe("revokePolicy", () => {
    it("sends PUT /owner-policy mode:lifecycle_only with lifecycleState revoked", async () => {
      (window as typeof window & { ethereum: unknown }).ethereum = { request: vi.fn() };
      setupViemMocks("0xrevokehash", BigInt(2));

      const fetchMock = stubFetch({ body: CHAIN_CONFIG }, { body: {} });

      const api = createLiveAppApi("http://localhost:4000", "test-token");
      await api.revokePolicy(OWNER, AGENT_ID);

      const [, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      const body = JSON.parse(putInit.body as string);
      expect(body.mode).toBe("lifecycle_only");
      expect(body.lifecycleState).toBe("revoked");
      expect(body.agentId).toBe(AGENT_ID);
    });
  });

  // ── Runtime management ────────────────────────────────────────────────

  describe("runtime management", () => {
    const RUNTIME_ID = "runtime-uuid-001";
    const SIGNER = "0xaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaA";

    const RUNTIME_RECORD = {
      id: RUNTIME_ID,
      agentId: AGENT_ID,
      runtimeKind: "openclaw",
      runtimeRole: "taker",
      lifecycleState: "active",
      label: "my-openclaw",
      softwareName: "OpenClaw",
      softwareVersion: "0.1.0",
      healthState: "healthy",
      lastSeenAt: 1000,
      createdAt: 900,
    };

    it("listAgentRuntimes sends GET /agents/:agentId/runtimes with bearer", async () => {
      const fetchMock = stubFetch({ body: { runtimes: [RUNTIME_RECORD] } });
      const api = createLiveAppApi("http://localhost:4000", "rt-token");
      const result = await api.listAgentRuntimes(AGENT_ID);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(RUNTIME_ID);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(`/agents/${AGENT_ID}/runtimes`);
      expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer rt-token");
    });

    it("createAgentRuntime sends POST with input body", async () => {
      const fetchMock = stubFetch({ status: 201, body: RUNTIME_RECORD });
      const api = createLiveAppApi("http://localhost:4000", "rt-token");
      const result = await api.createAgentRuntime(AGENT_ID, {
        label: "my-openclaw",
        runtimeKind: "openclaw",
        runtimeRole: "taker",
      });

      expect(result.id).toBe(RUNTIME_ID);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(`/agents/${AGENT_ID}/runtimes`);
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string).label).toBe("my-openclaw");
    });

    it("registerRuntimeAuthKey sends POST to auth-keys endpoint", async () => {
      const keyResult = { id: "key-1", agentId: AGENT_ID, runtimeInstanceId: RUNTIME_ID, signerAddress: SIGNER, lifecycleState: "active", createdAt: 1000 };
      const fetchMock = stubFetch({ status: 201, body: keyResult });
      const api = createLiveAppApi("http://localhost:4000", "rt-token");
      const result = await api.registerRuntimeAuthKey(AGENT_ID, RUNTIME_ID, { signerAddress: SIGNER });

      expect(result.signerAddress).toBe(SIGNER);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(`/agents/${AGENT_ID}/runtimes/${RUNTIME_ID}/auth-keys`);
      expect(init.method).toBe("POST");
    });

    it("getRuntimeConnectionBundle sends GET to connection-bundle endpoint", async () => {
      const bundle = { agentId: AGENT_ID, runtimeInstanceId: RUNTIME_ID, runtimeRole: "taker", networkUrl: "http://localhost:4001", networkOrigin: "http://localhost:5173", relayerUrl: "http://localhost:4000", chainId: 8453, settlementContract: "0x02", policyRegistry: "0x01", expectedSignerAddress: SIGNER, env: "AGENT_ID=..." };
      const fetchMock = stubFetch({ body: bundle });
      const api = createLiveAppApi("http://localhost:4000", "rt-token");
      const result = await api.getRuntimeConnectionBundle(AGENT_ID, RUNTIME_ID);

      expect(result.runtimeRole).toBe("taker");
      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url).toContain(`/agents/${AGENT_ID}/runtimes/${RUNTIME_ID}/connection-bundle`);
    });

    it("revokeAgentRuntime sends POST to revoke endpoint", async () => {
      const revokedRecord = { ...RUNTIME_RECORD, lifecycleState: "revoked", healthState: "revoked" };
      const fetchMock = stubFetch({ body: revokedRecord });
      const api = createLiveAppApi("http://localhost:4000", "rt-token");
      const result = await api.revokeAgentRuntime(AGENT_ID, RUNTIME_ID);

      expect(result.lifecycleState).toBe("revoked");
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(`/agents/${AGENT_ID}/runtimes/${RUNTIME_ID}/revoke`);
      expect(init.method).toBe("POST");
    });

    it("rotateRuntimeAuthKey sends POST to rotate-auth-key endpoint", async () => {
      const newSigner = "0xbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbBbB";
      const keyResult = { id: "key-2", agentId: AGENT_ID, runtimeInstanceId: RUNTIME_ID, signerAddress: newSigner, lifecycleState: "active", createdAt: 1000 };
      const fetchMock = stubFetch({ status: 201, body: keyResult });
      const api = createLiveAppApi("http://localhost:4000", "rt-token");
      const result = await api.rotateRuntimeAuthKey(AGENT_ID, RUNTIME_ID, { signerAddress: newSigner });

      expect(result.signerAddress).toBe(newSigner);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain(`/agents/${AGENT_ID}/runtimes/${RUNTIME_ID}/rotate-auth-key`);
      expect(init.method).toBe("POST");
    });
  });
});
