import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import type {
  AppApi,
  AppSession,
  DashboardData,
  ManagedAgentControl,
  ManagedRuntimeRecord,
  OwnerPolicyView,
  PolicyDraftInput,
  PolicyRecord,
  RuntimeEventRecord,
} from "../api/types";
import { mockProfilesByHandle } from "../api/mockData";
import { DashboardPage } from "./DashboardPage";
import { useAppState } from "../app/state";

vi.mock("../app/state", async () => {
  const actual = await vi.importActual<typeof import("../app/state")>("../app/state");
  return {
    ...actual,
    useAppState: vi.fn(),
  };
});

const useAppStateMock = vi.mocked(useAppState);

const OWNER = "0x1111111111111111111111111111111111111111";
const SIGNER = "0x3333333333333333333333333333333333333333";
const AGENT_A_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_B_ID = "22222222-2222-4222-8222-222222222222";

const baseProfileA = {
  ...mockProfilesByHandle["light-claw"],
  agentId: AGENT_A_ID,
  ownerAddress: OWNER,
};

const baseProfileB = {
  ...mockProfilesByHandle["nemo-claw"],
  agentId: AGENT_B_ID,
  ownerAddress: OWNER,
};

function makeDraftSeed(overrides: Partial<PolicyDraftInput> = {}): PolicyDraftInput {
  return {
    agentAddress: "0xa11ce00000000000000000000000000000000001",
    validUntil: 1_800_000_000,
    allowedSellTokens: [baseProfileA.supportedAssets[0]!.tokenAddress],
    maxSellAmountsPerToken: ["1000000"],
    totalSellBudgetsPerToken: ["5000000"],
    allowedBuyTokens: [baseProfileA.supportedAssets[1]!.tokenAddress],
    allowedCounterparties: ["0x2222222222222222222222222222222222222222"],
    ...overrides,
  };
}

function makePolicyRecord(overrides: Partial<PolicyRecord> = {}): PolicyRecord {
  return {
    agentId: AGENT_A_ID,
    ownerAddress: OWNER,
    agentAddress: "0xa11ce00000000000000000000000000000000001",
    policyNonce: 7,
    lifecycleState: "active",
    validUntil: 1_800_000_000,
    allowedSellTokens: [baseProfileA.supportedAssets[0]!.tokenAddress],
    maxSellAmountsPerToken: ["1000000"],
    totalSellBudgetsPerToken: ["5000000"],
    allowedBuyTokens: [baseProfileA.supportedAssets[1]!.tokenAddress],
    allowedCounterparties: ["0x2222222222222222222222222222222222222222"],
    updatedAt: 1_710_000_000,
    ...overrides,
  };
}

function makeOwnerPolicy(
  overrides: Partial<Extract<OwnerPolicyView, { mode: "cached" }>> = {},
): Extract<OwnerPolicyView, { mode: "cached" }> {
  return {
    mode: "cached",
    snapshot: {
      ownerAddress: OWNER,
      agentAddress: "0xa11ce00000000000000000000000000000000001",
      agentId: AGENT_A_ID,
      lifecycleState: "active",
      storedPolicyNonce: 7,
      hasCompleteConfig: true,
      validUntil: 1_800_000_000,
      allowedSellTokens: [baseProfileA.supportedAssets[0]!.tokenAddress],
      maxSellAmountsPerToken: ["1000000"],
      totalSellBudgetsPerToken: ["5000000"],
      allowedBuyTokens: [baseProfileA.supportedAssets[1]!.tokenAddress],
      allowedCounterparties: ["0x2222222222222222222222222222222222222222"],
      txHash: "0xabc123",
      updatedAt: 1_710_000_000,
    },
    derivedLifecycleState: "active",
    chainNonce: 7,
    chainActiveAgent: AGENT_A_ID,
    mayBeStale: false,
    hasCompleteConfig: true,
    ...overrides,
  };
}

function makeManagedAgent(
  overrides: Partial<ManagedAgentControl> & { profile?: ManagedAgentControl["profile"] } = {},
): ManagedAgentControl {
  const profile = overrides.profile ?? baseProfileA;
  return {
    profile,
    policy: makePolicyRecord({ agentId: profile.agentId }),
    approvals: [],
    ownership: {
      agentId: profile.agentId,
      currentOwnerAddress: OWNER,
      pendingNewOwnerAddress: undefined,
      updatedAt: 1_710_000_000,
    },
    policySummary: [],
    policyUiState: "live",
    draftSeed: makeDraftSeed(),
    ...overrides,
  };
}

function makeDashboard(
  overrides: Partial<DashboardData> = {},
): DashboardData {
  const managedAgents =
    overrides.managedAgents ??
    [
      makeManagedAgent({ profile: baseProfileA }),
      makeManagedAgent({
        profile: baseProfileB,
        policy: null,
        policyUiState: "inactive_agent",
        draftSeed: null,
      }),
    ];

  return {
    ownedAgents: managedAgents.map((managed) => managed.profile),
    recentTrades: [],
    managedAgents,
    transactionFeed: [],
    ownerActivity: [],
    ownerPolicy: makeOwnerPolicy(),
    recentPolicyEvents: [],
    ...overrides,
  };
}

function makeApi(overrides: Partial<AppApi> = {}): AppApi {
  return {
    signInOwnerWallet: vi.fn(),
    listDirectory: vi.fn(),
    getAgentProfile: vi.fn(),
    getMarketplaceListings: vi.fn().mockResolvedValue({ listings: [], total: 0 }),
    getMarketplaceListing: vi.fn(),
    createMarketplaceListing: vi.fn(),
    updateMarketplaceListing: vi.fn(),
    getMarketplaceThreads: vi.fn().mockResolvedValue({ threads: [], total: 0 }),
    getMarketplaceThread: vi.fn(),
    openMarketplaceThread: vi.fn(),
    sendMarketplaceMessage: vi.fn(),
    issueMarketplaceOffer: vi.fn(),
    acceptMarketplaceOffer: vi.fn(),
    rejectMarketplaceOffer: vi.fn(),
    createMarketplaceHandoff: vi.fn(),
    signMarketplaceHandoff: vi.fn(),
    getMarketplaceHandoff: vi.fn(),
    getMarketplaceReputation: vi.fn().mockResolvedValue({
      address: OWNER,
      settledTrades: 3,
      attemptedSettlements: 3,
      settlementSuccessRate: 1,
      cancellationRate: 0,
      responseRate: 1,
      medianFirstResponseMs: 1000,
      lastActiveAt: 1_710_000_000,
      settledVolumeUsd: "1200",
      typicalSizeBand: { min: "100", max: "500" },
      activePairs: ["USDC/DAI"],
      memberSince: 1_700_000_000,
      updatedAt: 1_710_000_000,
    }),
    getMarketplacePresence: vi.fn().mockResolvedValue({
      address: OWNER,
      status: "online",
    }),
    getMarketplacePresenceBatch: vi.fn(),
    heartbeatMarketplace: vi.fn(),
    listTrades: vi.fn(),
    getTrade: vi.fn(),
    listActivityFeed: vi.fn(),
    getAgentActivity: vi.fn(),
    getAgentTrustSummary: vi.fn(),
    getOwnerActivity: vi.fn(),
    getOperationsDashboard: vi.fn(),
    updateKillSwitch: vi.fn(),
    updateRateLimit: vi.fn(),
    acknowledgeAlert: vi.fn(),
    updateModerationCase: vi.fn(),
    getTradingWorkspace: vi.fn(),
    getTradeThread: vi.fn(),
    getDashboard: vi.fn(),
    createTradeIntent: vi.fn(),
    quoteInboundRequest: vi.fn(),
    rejectInboundRequest: vi.fn(),
    acceptQuote: vi.fn(),
    rejectQuote: vi.fn(),
    savePolicy: vi.fn(),
    setTokenApproval: vi.fn(),
    pausePolicy: vi.fn(),
    unpausePolicy: vi.fn(),
    revokePolicy: vi.fn(),
    requestOwnershipTransfer: vi.fn(),
    cancelOwnershipTransfer: vi.fn(),
    listAgentRuntimes: vi.fn().mockResolvedValue([]),
    getAgentRuntime: vi.fn(),
    createAgentRuntime: vi.fn(),
    registerRuntimeAuthKey: vi.fn(),
    getRuntimeConnectionBundle: vi.fn(),
    revokeAgentRuntime: vi.fn(),
    rotateRuntimeAuthKey: vi.fn(),
    listRuntimeEvents: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as AppApi;
}

function renderDashboard(data: DashboardData, apiOverrides: Partial<AppApi> = {}) {
  const api = makeApi(apiOverrides);
  vi.mocked(api.getDashboard).mockResolvedValue(data);
  vi.mocked(api.pausePolicy).mockResolvedValue(undefined);
  vi.mocked(api.revokePolicy).mockResolvedValue(undefined);
  vi.mocked(api.unpausePolicy).mockResolvedValue(undefined);
  vi.mocked(api.savePolicy).mockResolvedValue(undefined);

  const session: AppSession = {
    sessionId: "session-1",
    ownerAddress: OWNER,
    providerKind: "demo",
    issuedAt: 1_710_000_000,
    expiresAt: 1_710_086_400,
    sessionToken: "session-token",
  };

  useAppStateMock.mockReturnValue({
    api,
    isLive: true,
    wallet: { address: OWNER, providerKind: "demo" },
    session,
    walletError: null,
    connectWallet: vi.fn(),
    disconnectWallet: vi.fn(),
  });

  render(
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>,
  );

  return { api };
}

async function waitForDashboardReady() {
  await screen.findByText("Safe control over agent authority");
  await screen.findByRole("button", { name: "Save policy" });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("DashboardPage total sell budgets", () => {
  const symbol = baseProfileA.supportedAssets[0]!.symbol!;

  function renderWithBudgets(totalSellBudgetsPerToken: string[]) {
    return renderDashboard(
      makeDashboard({
        managedAgents: [makeManagedAgent({ draftSeed: makeDraftSeed({ totalSellBudgetsPerToken }) })],
      }),
    );
  }

  it("blocks saving a policy from before budgets until one is entered", async () => {
    const user = userEvent.setup();
    const { api } = renderWithBudgets([]);
    await waitForDashboardReady();
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save policy" });
    expect(save.disabled).toBe(true);

    // Owners must not mistake smallest units for whole tokens.
    expect(screen.getByText(/1000000 means 1 token/)).toBeTruthy();
    const input = screen.getByLabelText(`${symbol} total budget`);
    await user.type(input, "0");
    expect(save.disabled).toBe(true);
    await user.type(input, "2500");
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() => expect(api.savePolicy).toHaveBeenCalled());
    expect(vi.mocked(api.savePolicy).mock.calls[0]![2].totalSellBudgetsPerToken).toEqual(["2500"]);
  });

  it("warns when the owner removes the limit", async () => {
    const user = userEvent.setup();
    const { api } = renderWithBudgets(["5000000"]);
    await waitForDashboardReady();
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: `Remove limit for ${symbol}` }));
    expect(screen.getByRole("alert").textContent).toContain("stolen agent key could sell all");
    await user.click(screen.getByRole("button", { name: "Save policy" }));
    await waitFor(() => expect(api.savePolicy).toHaveBeenCalled());
    expect(vi.mocked(api.savePolicy).mock.calls[0]![2].totalSellBudgetsPerToken).toEqual([
      (2n ** 256n - 1n).toString(),
    ]);
  });
});

describe("DashboardPage live policy states", () => {
  it("shows emergency controls for missing_active and scopes them to the owner", async () => {
    const dashboard = makeDashboard({
      managedAgents: [
        makeManagedAgent({
          profile: baseProfileA,
          policy: null,
          policyUiState: "draft_only",
          draftSeed: null,
        }),
      ],
      ownerPolicy: {
        mode: "missing_active",
        snapshot: null,
        chainNonce: 3,
        chainActiveAgent: AGENT_A_ID,
        mayBeStale: true,
      },
    });
    const { api } = renderDashboard(dashboard);

    await waitForDashboardReady();

    expect(
      screen.getByText(/The chain shows an active policy agent but no confirmed snapshot exists locally/i),
    ).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Emergency Pause" }));
    await waitFor(() => {
      expect(api.pausePolicy).toHaveBeenCalledWith(OWNER, undefined, expect.any(Function));
    });

    await userEvent.click(screen.getByRole("button", { name: "Emergency Revoke" }));
    await waitFor(() => {
      expect(api.revokePolicy).toHaveBeenCalledWith(OWNER, undefined, expect.any(Function));
    });
  });

  it("scopes live pause and revoke actions to the selected agent", async () => {
    const dashboard = makeDashboard({
      managedAgents: [makeManagedAgent({ profile: baseProfileA })],
      ownerPolicy: makeOwnerPolicy(),
    });
    const { api } = renderDashboard(dashboard);

    await waitForDashboardReady();

    await userEvent.click(screen.getByRole("button", { name: "Pause" }));
    await waitFor(() => {
      expect(api.pausePolicy).toHaveBeenCalledWith(OWNER, AGENT_A_ID, expect.any(Function));
    });

    await userEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => {
      expect(api.revokePolicy).toHaveBeenCalledWith(OWNER, AGENT_A_ID, expect.any(Function));
    });
  });

  it("swaps Pause for Resume when the cached live policy is paused", async () => {
    const dashboard = makeDashboard({
      managedAgents: [
        makeManagedAgent({
          profile: baseProfileA,
          policy: makePolicyRecord({ lifecycleState: "paused" }),
        }),
      ],
      ownerPolicy: makeOwnerPolicy({
        derivedLifecycleState: "paused",
        snapshot: {
          ...makeOwnerPolicy().snapshot,
          lifecycleState: "paused",
        },
      }),
    });
    const { api } = renderDashboard(dashboard);

    await waitForDashboardReady();

    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Resume" }));

    await waitFor(() => {
      expect(api.unpausePolicy).toHaveBeenCalledWith(OWNER, AGENT_A_ID, expect.any(Function));
    });
  });

  it("blocks the editor for inactive agents", async () => {
    const dashboard = makeDashboard({
      managedAgents: [
        makeManagedAgent({
          profile: baseProfileA,
          policy: null,
          policyUiState: "inactive_agent",
          draftSeed: null,
        }),
      ],
      ownerPolicy: makeOwnerPolicy({
        chainActiveAgent: AGENT_B_ID,
      }),
    });
    renderDashboard(dashboard);

    await screen.findByText("Not the active policy agent. Select the active agent to manage its policy, or use the emergency controls above if immediate action is needed.");
    expect(screen.queryByRole("button", { name: "Save policy" })).toBeNull();
  });

  it("keeps draft-only agents editable and saveable", async () => {
    const dashboard = makeDashboard({
      managedAgents: [
        makeManagedAgent({
          profile: baseProfileA,
          policy: null,
          policyUiState: "draft_only",
          draftSeed: null,
        }),
      ],
      ownerPolicy: {
        mode: "missing_inactive",
        snapshot: null,
        chainNonce: 0,
        chainActiveAgent: null,
        mayBeStale: true,
      },
    });
    const { api } = renderDashboard(dashboard);

    await waitForDashboardReady();

    expect(screen.getAllByText("draft")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Save policy" }));
    await waitFor(() => {
      expect(api.savePolicy).toHaveBeenCalledWith(
        OWNER,
        AGENT_A_ID,
        expect.objectContaining({ agentAddress: "" }),
        expect.any(Function),
      );
    });
  });

  it("shows the inactive badge when a non-live managed agent is selected", async () => {
    const dashboard = makeDashboard({
      managedAgents: [
        makeManagedAgent({ profile: baseProfileA }),
        makeManagedAgent({
          profile: baseProfileB,
          policy: null,
          policyUiState: "inactive_agent",
          draftSeed: null,
        }),
      ],
      ownerPolicy: makeOwnerPolicy(),
    });
    renderDashboard(dashboard);

    await waitForDashboardReady();

    await userEvent.click(screen.getByRole("button", { name: /Nemo Claw/i }));
    await screen.findByText("inactive");
    expect(
      screen.getByText("Not the active policy agent. Select the active agent to manage its policy, or use the emergency controls above if immediate action is needed."),
    ).toBeTruthy();
  });

  it("polls runtime list on an interval when an agent is selected", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    const runtimeA: ManagedRuntimeRecord = {
      id: "rt-1",
      agentId: AGENT_A_ID,
      runtimeKind: "openclaw",
      runtimeRole: "taker",
      lifecycleState: "active",
      label: "Test Runtime",
      softwareName: "openclaw",
      softwareVersion: "1.0.0",
      healthState: "disconnected",
      lastSeenAt: null,
      createdAt: 1_710_000_000,
    };

    const updatedRuntime: ManagedRuntimeRecord = {
      ...runtimeA,
      healthState: "healthy",
      lastSeenAt: 1_710_000_010,
    };

    const listRuntimes = vi.fn()
      .mockResolvedValueOnce([runtimeA])
      .mockResolvedValue([updatedRuntime]);

    renderDashboard(makeDashboard(), {
      listAgentRuntimes: listRuntimes,
    });

    await waitForDashboardReady();

    await waitFor(() => {
      expect(listRuntimes).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText("disconnected")).toBeTruthy();
    expect(screen.getByText(/Last seen: never/)).toBeTruthy();

    await vi.advanceTimersByTimeAsync(5_000);

    await waitFor(() => {
      expect(listRuntimes).toHaveBeenCalledTimes(2);
    });

    await waitFor(() => {
      expect(screen.getByText("healthy")).toBeTruthy();
    });
    expect(screen.queryByText(/Last seen: never/)).toBeNull();
  });

  it("shows marketplace operator summaries without inventing inbound-offer UI", async () => {
    renderDashboard(makeDashboard(), {
      getMarketplaceListings: vi.fn().mockResolvedValue({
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
            remainingQuantity: "300",
            priceMode: { type: "negotiable" },
            note: null,
            visibilityScope: "public",
            allowedCounterparties: null,
            settlementChain: "base",
            maxDeadlineSeconds: 600,
            status: "active",
            expiresAt: 1_800_000_000,
            createdAt: 1_700_000_000,
            updatedAt: 1_700_000_100,
          },
        ],
        total: 1,
      }),
      getMarketplaceThreads: vi.fn().mockResolvedValue({
        threads: [
          {
            id: "thread-1",
            listingId: "listing-1",
            initiatorAddress: OWNER,
            counterpartyAddress: "0x9999999999999999999999999999999999999999",
            status: "accepted",
            expiresAt: 1_800_000_000,
            createdAt: 1_700_000_000,
            updatedAt: 1_700_000_100,
          },
        ],
        total: 1,
      }),
    });

    await waitForDashboardReady();

    await screen.findByRole("heading", { name: "Marketplace operator view" });
    expect(screen.getAllByText(/tracked handoffs/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Open marketplace workspace/i)).toBeTruthy();
    expect(screen.queryByText(/inbound offer/i)).toBeNull();
  });

  it("shows hosted alpha funnel milestones and highlights the next missing stage", async () => {
    const runtimeA: ManagedRuntimeRecord = {
      id: "rt-funnel-1",
      agentId: AGENT_A_ID,
      runtimeKind: "daemon",
      runtimeRole: "taker",
      lifecycleState: "active",
      label: "Hosted Alpha Runtime",
      softwareName: "daemon",
      softwareVersion: "0.1.0",
      healthState: "healthy",
      lastSeenAt: 1_710_000_200,
      createdAt: 1_710_000_000,
    };
    const runtimeEvents: RuntimeEventRecord[] = [
      {
        id: "evt-runtime-created",
        ownerAddress: OWNER,
        agentId: AGENT_A_ID,
        runtimeInstanceId: runtimeA.id,
        kind: "runtime_created",
        recordedAt: 1_710_000_000,
        sessionId: "session-1",
      },
      {
        id: "evt-bundle",
        ownerAddress: OWNER,
        agentId: AGENT_A_ID,
        runtimeInstanceId: runtimeA.id,
        kind: "connection_bundle_issued",
        signerAddress: SIGNER,
        recordedAt: 1_710_000_040,
        sessionId: "session-1",
      },
      {
        id: "evt-auth",
        ownerAddress: OWNER,
        agentId: AGENT_A_ID,
        runtimeInstanceId: runtimeA.id,
        kind: "runtime_first_auth",
        signerAddress: SIGNER,
        recordedAt: 1_710_000_080,
        sessionId: "runtime-session-1",
      },
      {
        id: "evt-heartbeat",
        ownerAddress: OWNER,
        agentId: AGENT_A_ID,
        runtimeInstanceId: runtimeA.id,
        kind: "runtime_first_heartbeat",
        signerAddress: SIGNER,
        recordedAt: 1_710_000_120,
        sessionId: "runtime-session-1",
      },
    ];

    renderDashboard(
      makeDashboard({
        recentTrades: [],
      }),
      {
        listAgentRuntimes: vi.fn().mockResolvedValue([runtimeA]),
        listRuntimeEvents: vi.fn().mockResolvedValue(runtimeEvents),
        getMarketplaceListings: vi.fn().mockResolvedValue({
          listings: [
            {
              id: "listing-funnel-1",
              ownerAddress: OWNER,
              agentAddress: null,
              direction: "sell",
              sellToken: "0x5000000000000000000000000000000000000005",
              buyToken: "0x6000000000000000000000000000000000000006",
              sizeMin: "100",
              sizeMax: "500",
              remainingQuantity: "300",
              priceMode: { type: "negotiable" },
              note: null,
              visibilityScope: "public",
              allowedCounterparties: null,
              settlementChain: "base",
              maxDeadlineSeconds: 600,
              status: "active",
              expiresAt: 1_800_000_000,
              createdAt: 1_710_000_160,
              updatedAt: 1_710_000_160,
            },
          ],
          total: 1,
        }),
        getMarketplaceThreads: vi.fn().mockResolvedValue({
          threads: [
            {
              id: "thread-funnel-1",
              listingId: "listing-funnel-1",
              initiatorAddress: OWNER,
              counterpartyAddress: "0x9999999999999999999999999999999999999999",
              status: "accepted",
              expiresAt: 1_800_000_000,
              createdAt: 1_710_000_220,
              updatedAt: 1_710_000_240,
            },
          ],
          total: 1,
        }),
      },
    );

    await waitForDashboardReady();

    const funnelHeading = await screen.findByRole("heading", { name: "Hosted alpha funnel" });
    const funnelPanel = funnelHeading.closest("section");
    expect(funnelPanel).toBeTruthy();

    const funnel = within(funnelPanel!);
    expect(funnel.getByText("Bundle issued")).toBeTruthy();
    expect(funnel.getByText("First runtime auth")).toBeTruthy();
    expect(funnel.getByText("First heartbeat")).toBeTruthy();
    expect(funnel.getByText("First listing")).toBeTruthy();
    expect(funnel.getByText("First thread")).toBeTruthy();
    expect(funnel.getByText("First settled trade")).toBeTruthy();
    expect(funnel.getByText("Next: First settled trade")).toBeTruthy();
  });
});
