import { startTransition, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { useAppState } from "../app/state";
import type {
  ControlTxRecord,
  DashboardData,
  ManagedAgentControl,
  ManagedRuntimeRecord,
  OwnerPolicyView,
  PolicyDraftInput,
  PolicyEventRecord,
  RuntimeConnectionBundle,
  RuntimeEventRecord,
} from "../api/types";
import type {
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
} from "../api/marketplace-types";
import { Badge, EmptyState, LoadingState, MetricCard, PageIntro, Panel } from "../components/primitives";
import { UNLIMITED_SELL_BUDGET, describeSellBudget, isValidSellBudget } from "../api/contracts";
import { RuntimeCard } from "../components/runtime/RuntimeCard";
import { ConnectRuntimeFlow } from "../components/runtime/ConnectRuntimeFlow";
import { RuntimeBundlePanel } from "../components/runtime/RuntimeBundlePanel";
import { readMarketplaceTracker } from "./marketplaceTracker";

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

function toDateTimeInput(validUntil: number): string {
  if (validUntil === 0) {
    return "";
  }

  const date = new Date(validUntil * 1000);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromDateTimeInput(value: string): number {
  if (!value) {
    return 0;
  }

  return Math.floor(new Date(value).getTime() / 1000);
}

function uniqueAddresses(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const trimmed = value.trim().toLowerCase();
    if (!ADDRESS_PATTERN.test(trimmed) || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }

  return result;
}

function policyTone(state: string | null | undefined): "success" | "warning" | "danger" | "muted" {
  if (!state || state === "stale") return "warning";
  if (state === "active") return "success";
  if (state === "paused") return "warning";
  if (state === "revoked") return "danger";
  return "muted";
}

function txTone(status: ControlTxRecord["status"]) {
  if (status === "confirmed") return "success";
  if (status === "failed") return "danger";
  return "warning";
}

function activityTone(status: DashboardData["ownerActivity"][number]["status"]) {
  if (status === "settled") return "success";
  if (status === "failed" || status === "expired") return "danger";
  return "warning";
}

function recentTradeTone(state: DashboardData["recentTrades"][number]["state"]) {
  if (state === "settled") return "success";
  if (state === "failed" || state === "expired") return "danger";
  if (state === "pending_quote") return "muted";
  return "warning";
}

const SMALLEST_UNIT_NOTE =
  "Amounts are in each token's smallest unit, not whole tokens. For a token with 6 decimals, 1000000 means 1 token.";

function formatDraftSummary(
  managedAgent: ManagedAgentControl,
  draft: PolicyDraftInput,
): string[] {
  const tokenLabel = (tokenAddress: string) =>
    managedAgent.profile.supportedAssets.find(
      (asset) => asset.tokenAddress.toLowerCase() === tokenAddress.toLowerCase(),
    )?.symbol ?? tokenAddress;

  return [
    `Agent signer ${draft.agentAddress || "not set"} controls ${managedAgent.profile.displayName}.`,
    draft.validUntil === 0
      ? "The policy never expires unless paused or revoked."
      : `The policy expires on ${new Date(draft.validUntil * 1000).toLocaleString()}.`,
    draft.allowedSellTokens.length > 0
      ? `Sell-side limits: ${draft.allowedSellTokens
        .map((tokenAddress, index) => {
          const cap = draft.maxSellAmountsPerToken[index] ?? "0";
          const budget = describeSellBudget(draft.totalSellBudgetsPerToken[index]);
          return `${tokenLabel(tokenAddress)} (${cap === "0" ? "uncapped" : `${cap} smallest units`} per trade, ${budget})`;
        })
        .join(", ")}.`
      : "No sell tokens selected, so the policy would block trading.",
    draft.allowedBuyTokens.length > 0
      ? `Buy-side settlement is limited to ${draft.allowedBuyTokens.map(tokenLabel).join(", ")}.`
      : "No buy tokens selected, so the policy would block trading.",
    draft.allowedCounterparties.length > 0
      ? `Trades are restricted to ${draft.allowedCounterparties.length} explicit counterparties.`
      : "Counterparty set is open, so any peer may match if other checks pass.",
  ];
}

function alignDraftSellLimits(draft: PolicyDraftInput): PolicyDraftInput {
  return {
    ...draft,
    maxSellAmountsPerToken: draft.allowedSellTokens.map(
      (_tokenAddress, index) => draft.maxSellAmountsPerToken[index] ?? "0",
    ),
    totalSellBudgetsPerToken: draft.allowedSellTokens.map(
      (_tokenAddress, index) => draft.totalSellBudgetsPerToken[index] ?? "",
    ),
  };
}

function buildInitialDraft(managedAgent: ManagedAgentControl): PolicyDraftInput {
  const draft =
    managedAgent.draftSeed ?? {
      agentAddress: "",
      validUntil: 0,
      allowedSellTokens: [],
      maxSellAmountsPerToken: [],
      totalSellBudgetsPerToken: [],
      allowedBuyTokens: [],
      allowedCounterparties: [],
    };
  return alignDraftSellLimits(draft);
}

function emergencyBannerSubtitle(ownerPolicy: OwnerPolicyView): string {
  if (ownerPolicy.mode === "missing_active") {
    return "The chain shows an active policy agent but no confirmed snapshot exists locally. Use emergency controls if trading must be halted immediately.";
  }
  return "The cached policy snapshot may be stale or incomplete. Verify chain state before trading resumes.";
}

function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-4)}`;
}

function marketplaceTone(
  status:
    | MarketplaceListing["status"]
    | MarketplaceThread["status"]
    | MarketplaceHandoff["status"]
    | MarketplacePresence["status"],
): "success" | "warning" | "danger" | "muted" {
  if (status === "active" || status === "online" || status === "settled") return "success";
  if (
    status === "paused" ||
    status === "idle" ||
    status === "open" ||
    status === "quoted" ||
    status === "accepted" ||
    status === "settling" ||
    status === "awaiting_signatures" ||
    status === "awaiting_counterparty" ||
    status === "ready" ||
    status === "simulating" ||
    status === "submitting"
  ) {
    return "warning";
  }
  if (
    status === "cancelled" ||
    status === "filled" ||
    status === "expired" ||
    status === "rejected" ||
    status === "closed_lost" ||
    status === "failed"
  ) {
    return "danger";
  }
  return "muted";
}

type FunnelMilestone = {
  key:
    | "runtime_created"
    | "bundle_issued"
    | "runtime_authed"
    | "runtime_heartbeat"
    | "listing_created"
    | "thread_opened"
    | "settled";
  label: string;
  detail: string;
  completedAt: number | null;
};

function formatMilestoneTime(timestamp: number | null): string {
  if (timestamp === null) return "pending";
  return new Date(timestamp * 1000).toLocaleString();
}

function findEarliestRuntimeEvent(
  runtimeEvents: Record<string, RuntimeEventRecord[]>,
  kind: RuntimeEventRecord["kind"],
): number | null {
  const matches = Object.values(runtimeEvents)
    .flat()
    .filter((event) => event.kind === kind)
    .map((event) => event.recordedAt);

  if (matches.length === 0) {
    return null;
  }

  return Math.min(...matches);
}

function earliestTimestamp(values: Array<number | null | undefined>): number | null {
  const filtered = values.filter((value): value is number => typeof value === "number");
  if (filtered.length === 0) {
    return null;
  }
  return Math.min(...filtered);
}

export function DashboardPage() {
  const { api, session, connectWallet, isLive } = useAppState();
  const [dashboard, setDashboard] = useState<DashboardData | undefined>(undefined);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [draft, setDraft] = useState<PolicyDraftInput | null>(null);
  const [counterpartyInput, setCounterpartyInput] = useState("");
  const [approvalInputs, setApprovalInputs] = useState<Record<string, string>>({});
  const [activeTx, setActiveTx] = useState<ControlTxRecord | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [marketplaceListings, setMarketplaceListings] = useState<MarketplaceListing[]>([]);
  const [marketplaceThreads, setMarketplaceThreads] = useState<MarketplaceThread[]>([]);
  const [marketplaceHandoffs, setMarketplaceHandoffs] = useState<MarketplaceHandoff[]>([]);
  const [marketplacePresence, setMarketplacePresence] = useState<MarketplacePresence | null>(null);
  const [marketplaceReputation, setMarketplaceReputation] = useState<MarketplaceReputation | null>(null);

  // Runtime state
  const [runtimes, setRuntimes] = useState<ManagedRuntimeRecord[]>([]);
  const [runtimeEvents, setRuntimeEvents] = useState<Record<string, RuntimeEventRecord[]>>({});
  const [showConnectFlow, setShowConnectFlow] = useState(false);
  const [viewingBundle, setViewingBundle] = useState<RuntimeConnectionBundle | null>(null);

  const loadRuntimes = useCallback(async (agentId: string) => {
    if (!isLive || !agentId) {
      setRuntimes([]);
      setRuntimeEvents({});
      return;
    }
    try {
      const result = await api.listAgentRuntimes(agentId);
      setRuntimes(result);
      const eventsMap: Record<string, RuntimeEventRecord[]> = {};
      await Promise.all(
        result.map(async (r) => {
          try {
            eventsMap[r.id] = await api.listRuntimeEvents(agentId, r.id);
          } catch {
            eventsMap[r.id] = [];
          }
        }),
      );
      setRuntimeEvents(eventsMap);
    } catch {
      setRuntimes([]);
      setRuntimeEvents({});
    }
  }, [api, isLive]);

  async function loadDashboard(ownerAddress: string) {
    const result = await api.getDashboard(ownerAddress);
    startTransition(() => {
      setDashboard(result);
    });
  }

  useEffect(() => {
    if (!session) {
      setDashboard(undefined);
      return;
    }

    let mounted = true;
    void api.getDashboard(session.ownerAddress).then((result) => {
      if (mounted) {
        startTransition(() => {
          setDashboard(result);
        });
      }
    });

    return () => {
      mounted = false;
    };
  }, [api, session]);

  const selectedManagedAgent = useMemo(
    () => dashboard?.managedAgents.find((managed) => managed.profile.agentId === selectedAgentId),
    [dashboard, selectedAgentId],
  );

  useEffect(() => {
    if (!dashboard || dashboard.managedAgents.length === 0) {
      setSelectedAgentId("");
      return;
    }

    const stillExists = dashboard.managedAgents.some(
      (managed) => managed.profile.agentId === selectedAgentId,
    );
    if (!stillExists) {
      setSelectedAgentId(dashboard.managedAgents[0].profile.agentId);
    }
  }, [dashboard, selectedAgentId]);

  useEffect(() => {
    setShowConnectFlow(false);
    setViewingBundle(null);

    if (!selectedAgentId || !isLive) {
      setRuntimes([]);
      return;
    }

    let mounted = true;

    function poll() {
      void api.listAgentRuntimes(selectedAgentId).then(
        async (result) => {
          if (!mounted) return;
          setRuntimes(result);
          const eventsMap: Record<string, RuntimeEventRecord[]> = {};
          await Promise.all(
            result.map(async (r) => {
              try {
                eventsMap[r.id] = await api.listRuntimeEvents(selectedAgentId, r.id);
              } catch {
                eventsMap[r.id] = [];
              }
            }),
          );
          if (mounted) setRuntimeEvents(eventsMap);
        },
        () => {
          if (mounted) {
            setRuntimes([]);
            setRuntimeEvents({});
          }
        },
      );
    }

    poll();
    const timer = window.setInterval(poll, 5_000);

    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [api, selectedAgentId, isLive]);

  useEffect(() => {
    if (!session) {
      setMarketplaceListings([]);
      setMarketplaceThreads([]);
      setMarketplaceHandoffs([]);
      setMarketplacePresence(null);
      setMarketplaceReputation(null);
      return;
    }

    let mounted = true;
    const sessionOwnerAddress = session.ownerAddress;

    async function loadMarketplaceOperatorData() {
      const tracker = readMarketplaceTracker(sessionOwnerAddress);
      const trackedHandoffIds = Object.values(tracker.handoffsByThread).map((entry) => entry.handoffId);
      const [listingPage, threadPage, presence, reputation, handoffs] = await Promise.all([
        api.getMarketplaceListings({
          ownerAddress: sessionOwnerAddress,
          status: ["active", "paused", "cancelled", "filled", "expired"],
          limit: 12,
        }),
        api.getMarketplaceThreads({
          participantAddress: sessionOwnerAddress,
          limit: 12,
        }),
        api.getMarketplacePresence(sessionOwnerAddress).catch(() => null),
        api.getMarketplaceReputation(sessionOwnerAddress).catch(() => null),
        Promise.all(
          trackedHandoffIds.map((handoffId) => api.getMarketplaceHandoff(handoffId).catch(() => null)),
        ),
      ]);

      if (!mounted) {
        return;
      }

      setMarketplaceListings(listingPage.listings);
      setMarketplaceThreads(threadPage.threads);
      setMarketplacePresence(presence);
      setMarketplaceReputation(reputation);
      setMarketplaceHandoffs(
        handoffs.filter((handoff): handoff is MarketplaceHandoff => handoff !== null),
      );
    }

    void loadMarketplaceOperatorData().catch(() => {
      if (mounted) {
        setMarketplaceListings([]);
        setMarketplaceThreads([]);
        setMarketplaceHandoffs([]);
      }
    });

    const timer = window.setInterval(() => {
      void loadMarketplaceOperatorData().catch(() => {});
    }, 5_000);

    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [api, session]);

  useEffect(() => {
    if (!selectedManagedAgent) {
      setDraft(null);
      setApprovalInputs({});
      return;
    }

    setDraft(buildInitialDraft(selectedManagedAgent));
    setApprovalInputs(
      Object.fromEntries(
        selectedManagedAgent.approvals.map((approval) => [approval.tokenAddress, approval.approvedAmount]),
      ),
    );
  }, [selectedManagedAgent]);

  const visibleTxFeed = useMemo(() => {
    const txs = dashboard?.transactionFeed ?? [];
    if (!activeTx) {
      return txs;
    }

    const withoutActive = txs.filter((tx) => tx.id !== activeTx.id);
    return [activeTx, ...withoutActive];
  }, [activeTx, dashboard?.transactionFeed]);
  const alphaFunnelMilestones = useMemo<FunnelMilestone[]>(() => {
    const recentTrades = dashboard?.recentTrades ?? [];
    const runtimeCreatedAt = earliestTimestamp(runtimes.map((runtime) => runtime.createdAt));
    const bundleIssuedAt = findEarliestRuntimeEvent(runtimeEvents, "connection_bundle_issued");
    const firstAuthAt = findEarliestRuntimeEvent(runtimeEvents, "runtime_first_auth");
    const firstHeartbeatAt =
      findEarliestRuntimeEvent(runtimeEvents, "runtime_first_heartbeat") ??
      earliestTimestamp(runtimes.map((runtime) => runtime.lastSeenAt));
    const firstListingAt = earliestTimestamp(marketplaceListings.map((listing) => listing.createdAt));
    const firstThreadAt = earliestTimestamp(marketplaceThreads.map((thread) => thread.createdAt));
    const firstSettledTradeAt = earliestTimestamp(
      recentTrades
        .filter((trade) => trade.state === "settled")
        .map((trade) => trade.receipt?.settledAt ?? trade.updatedAt),
    );

    return [
      {
        key: "runtime_created",
        label: "Runtime created",
        detail: "Owner created a runtime instance for the selected agent.",
        completedAt: runtimeCreatedAt,
      },
      {
        key: "bundle_issued",
        label: "Bundle issued",
        detail: "A connection bundle was actually opened and handed to the runtime operator.",
        completedAt: bundleIssuedAt,
      },
      {
        key: "runtime_authed",
        label: "First runtime auth",
        detail: "The runtime completed its first authenticated session against the network service.",
        completedAt: firstAuthAt,
      },
      {
        key: "runtime_heartbeat",
        label: "First heartbeat",
        detail: "The runtime proved it was alive on the hosted path instead of only being provisioned.",
        completedAt: firstHeartbeatAt,
      },
      {
        key: "listing_created",
        label: "First listing",
        detail: "The owner posted a marketplace listing on the supported product boundary.",
        completedAt: firstListingAt,
      },
      {
        key: "thread_opened",
        label: "First thread",
        detail: "A real negotiation thread was opened from the listing surface.",
        completedAt: firstThreadAt,
      },
      {
        key: "settled",
        label: "First settled trade",
        detail: "One real trade reached settlement and closed the invited-session loop.",
        completedAt: firstSettledTradeAt,
      },
    ];
  }, [dashboard?.recentTrades, marketplaceListings, marketplaceThreads, runtimeEvents, runtimes]);
  const nextAlphaMilestone = alphaFunnelMilestones.find((milestone) => milestone.completedAt === null) ?? null;

  if (!session) {
    return (
      <EmptyState
        title="No owner session yet"
        description="Connect a wallet to turn the shell from directory mode into owner mode."
        action={
          <button className="button" onClick={() => void connectWallet()} type="button">
            Connect Wallet
          </button>
        }
      />
    );
  }

  if (dashboard === undefined) {
    return <LoadingState label="Loading owner dashboard..." />;
  }

  if (dashboard.managedAgents.length === 0) {
    return (
      <EmptyState
        title="No controlled agents"
        description="This owner session is active, but there is no seeded agent profile or policy attached to it yet."
      />
    );
  }

  if (!selectedManagedAgent) {
    return <LoadingState label="Loading policy controls..." />;
  }

  const sessionOwnerAddress = session.ownerAddress;
  const selectedProfile = selectedManagedAgent.profile;
  const ownerPolicy = dashboard.ownerPolicy;
  const ownerDerivedState = ownerPolicy.mode === "cached" ? ownerPolicy.derivedLifecycleState : null;
  const showEmergencyBanner =
    ownerPolicy.mode === "missing_active" ||
    (ownerPolicy.mode === "cached" && (ownerPolicy.mayBeStale || !ownerPolicy.hasCompleteConfig));

  const budgetMissing =
    draft !== null && !draft.totalSellBudgetsPerToken.every(isValidSellBudget);
  const policySummary = draft ? formatDraftSummary(selectedManagedAgent, draft) : [];

  function agentPolicyBadge() {
    const uiState = selectedManagedAgent!.policyUiState;
    if (uiState === "inactive_agent") return <Badge tone="muted">inactive</Badge>;
    if (uiState === "draft_only") return <Badge tone="warning">draft</Badge>;
    if (ownerDerivedState) return <Badge tone={policyTone(ownerDerivedState)}>{ownerDerivedState}</Badge>;
    return <Badge tone="warning">syncing</Badge>;
  }

  function nonceDisplay() {
    if (ownerPolicy.mode === "cached" && ownerPolicy.snapshot) {
      return ownerPolicy.snapshot.storedPolicyNonce.toString();
    }
    return selectedManagedAgent?.policy?.policyNonce.toString() ?? "—";
  }

  async function runAction(label: string, callback: () => Promise<void>) {
    try {
      setBusyAction(label);
      setActionError(null);
      setActiveTx(null);
      await callback();
      await loadDashboard(sessionOwnerAddress);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Control action failed");
    } finally {
      setBusyAction(null);
    }
  }

  function toggleToken(listKey: "allowedSellTokens" | "allowedBuyTokens", tokenAddress: string) {
    setDraft((current) => {
      if (!current) {
        return current;
      }

      if (listKey === "allowedSellTokens") {
        const index = current.allowedSellTokens.findIndex(
          (value) => value.toLowerCase() === tokenAddress.toLowerCase(),
        );
        if (index >= 0) {
          return {
            ...current,
            allowedSellTokens: current.allowedSellTokens.filter((_, candidate) => candidate !== index),
            maxSellAmountsPerToken: current.maxSellAmountsPerToken.filter(
              (_, candidate) => candidate !== index,
            ),
            totalSellBudgetsPerToken: current.totalSellBudgetsPerToken.filter(
              (_, candidate) => candidate !== index,
            ),
          };
        }
        return {
          ...current,
          allowedSellTokens: [...current.allowedSellTokens, tokenAddress],
          maxSellAmountsPerToken: [...current.maxSellAmountsPerToken, "0"],
          totalSellBudgetsPerToken: [...current.totalSellBudgetsPerToken, ""],
        };
      }

      const exists = current.allowedBuyTokens.some(
        (value) => value.toLowerCase() === tokenAddress.toLowerCase(),
      );
      return {
        ...current,
        allowedBuyTokens: exists
          ? current.allowedBuyTokens.filter((value) => value.toLowerCase() !== tokenAddress.toLowerCase())
          : [...current.allowedBuyTokens, tokenAddress],
      };
    });
  }

  function updateSellTokenLimit(
    listKey: "maxSellAmountsPerToken" | "totalSellBudgetsPerToken",
    tokenAddress: string,
    nextValue: string,
  ) {
    setDraft((current) => {
      if (!current) {
        return current;
      }

      const index = current.allowedSellTokens.findIndex(
        (value) => value.toLowerCase() === tokenAddress.toLowerCase(),
      );
      if (index === -1) {
        return current;
      }

      const limits = [...current[listKey]];
      limits[index] = nextValue;
      return {
        ...current,
        [listKey]: limits,
      };
    });
  }

  function addCounterparty() {
    const trimmed = counterpartyInput.trim();
    if (!ADDRESS_PATTERN.test(trimmed)) {
      setActionError("Counterparty must be a valid address");
      return;
    }

    setDraft((current) =>
      current
        ? {
            ...current,
            allowedCounterparties: uniqueAddresses([...current.allowedCounterparties, trimmed]),
          }
        : current,
    );
    setCounterpartyInput("");
    setActionError(null);
  }

  function removeCounterparty(counterpartyAddress: string) {
    setDraft((current) =>
      current
        ? {
            ...current,
            allowedCounterparties: current.allowedCounterparties.filter(
              (address) => address.toLowerCase() !== counterpartyAddress.toLowerCase(),
            ),
          }
        : current,
    );
  }

  return (
    <div className="stack">
      <PageIntro
        eyebrow="Owner dashboard"
        title="Safe control over agent authority"
        subtitle="Policy, allowances, and emergency actions are rendered as bounded controls instead of raw contract calls."
        actions={agentPolicyBadge()}
      />

      <section className="metrics-grid">
        <MetricCard label="Connected owner" value={`${session.ownerAddress.slice(0, 8)}…${session.ownerAddress.slice(-4)}`} />
        <MetricCard label="Managed agents" value={dashboard.ownedAgents.length.toString()} />
        <MetricCard label="Policy nonce" value={nonceDisplay()} note="tracks set/pause/unpause" />
      </section>

      <section className="hero-grid">
        <Panel
          title="Hosted alpha funnel"
          subtitle="This is the operator evidence panel for invited sessions: where the current agent/runtime path has actually reached, and what proof is still missing."
        >
          <div className="compact-feed">
            {alphaFunnelMilestones.map((milestone) => (
              <article className="compact-card" key={milestone.key}>
                <div className="trade-card-top">
                  <div>
                    <strong>{milestone.label}</strong>
                    <p>{milestone.detail}</p>
                  </div>
                  <Badge tone={milestone.completedAt === null ? "warning" : "success"}>
                    {milestone.completedAt === null ? "pending" : "done"}
                  </Badge>
                </div>
                <small>{formatMilestoneTime(milestone.completedAt)}</small>
              </article>
            ))}
          </div>
          <div className="badge-row">
            <Badge tone={nextAlphaMilestone ? "warning" : "success"}>
              {nextAlphaMilestone ? `Next: ${nextAlphaMilestone.label}` : "Funnel complete"}
            </Badge>
            {nextAlphaMilestone ? (
              <Badge tone="muted">Capture this stage before widening usage</Badge>
            ) : (
              <Badge tone="muted">Ready for external session evidence</Badge>
            )}
          </div>
        </Panel>

        <Panel
          title="Session logging rule"
          subtitle="The product is only as real as the evidence we keep from invited sessions."
        >
          <ul className="feature-list">
            <li>Use the runbooks to log where the session actually moved forward and where it stalled.</li>
            <li>Do not widen usage until the next missing funnel stage is explicit instead of anecdotal.</li>
            <li>Treat undocumented operator explanation as real product friction, not harmless hand-holding.</li>
          </ul>
        </Panel>
      </section>

      <section className="hero-grid">
        <Panel
          title="Marketplace operator view"
          subtitle="Listings, threads, and handoffs shown here stay inside the supported marketplace surface. Tracked handoffs are the ones created from this browser until a relayer list endpoint exists."
        >
          <div className="button-row">
            {marketplacePresence ? (
              <Badge tone={marketplaceTone(marketplacePresence.status)}>
                Presence {marketplacePresence.status}
              </Badge>
            ) : null}
            {marketplaceReputation ? (
              <Badge tone="muted">
                {marketplaceReputation.settledTrades} settled
              </Badge>
            ) : null}
            <Badge tone="warning">{marketplaceHandoffs.length} tracked handoffs</Badge>
          </div>
          <div className="trade-stack">
            {marketplaceListings.slice(0, 4).map((listing) => (
              <article className="trade-card" key={listing.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{listing.direction.toUpperCase()} {shortAddress(listing.sellToken)} / {shortAddress(listing.buyToken)}</strong>
                    <p>{listing.sizeMin} - {listing.remainingQuantity} remaining</p>
                  </div>
                  <Badge tone={marketplaceTone(listing.status)}>{listing.status}</Badge>
                </div>
                <small>listing {listing.id}</small>
              </article>
            ))}
            {marketplaceListings.length === 0 ? (
              <p className="muted-text">No marketplace listings posted by this owner yet.</p>
            ) : null}
          </div>
        </Panel>

        <Panel
          title="Threads and pending handoffs"
          subtitle="This operator snapshot is the bridge between the owner dashboard and the marketplace work surface."
        >
          <div className="trade-stack">
            {marketplaceThreads.slice(0, 4).map((thread) => (
              <article className="trade-card" key={thread.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{shortAddress(thread.initiatorAddress)} ↔ {shortAddress(thread.counterpartyAddress)}</strong>
                    <p>thread {thread.id}</p>
                  </div>
                  <Badge tone={marketplaceTone(thread.status)}>{thread.status}</Badge>
                </div>
                <small>updated {new Date(thread.updatedAt * 1000).toLocaleString()}</small>
                <Link className="inline-link" to="/trading">
                  Open marketplace workspace
                </Link>
              </article>
            ))}
            {marketplaceHandoffs.slice(0, 4).map((handoff) => (
              <article className="trade-card" key={handoff.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>Tracked handoff {handoff.id}</strong>
                    <p>thread {handoff.threadId}</p>
                  </div>
                  <Badge tone={marketplaceTone(handoff.status)}>{handoff.status}</Badge>
                </div>
                <small>{handoff.settlementTxHash ?? "settlement pending"}</small>
              </article>
            ))}
            {marketplaceThreads.length === 0 && marketplaceHandoffs.length === 0 ? (
              <p className="muted-text">No marketplace threads or tracked handoffs yet.</p>
            ) : null}
          </div>
        </Panel>
      </section>

      {isLive && selectedAgentId && (
        viewingBundle ? (
          <div className="stack">
            <RuntimeBundlePanel bundle={viewingBundle} />
            <div className="button-row">
              <button className="button button-secondary" onClick={() => setViewingBundle(null)} type="button">
                Back
              </button>
            </div>
          </div>
        ) : showConnectFlow ? (
          <ConnectRuntimeFlow
            agentId={selectedAgentId}
            api={api}
            onComplete={() => {
              setShowConnectFlow(false);
              void loadRuntimes(selectedAgentId);
            }}
          />
        ) : (
          <Panel title="Runtime" subtitle="Runtime instance for this agent.">
            {runtimes.length === 0 ? (
              <EmptyState
                title="No runtime connected"
                description="Connect a runtime to start trading."
                action={
                  <button className="button" onClick={() => setShowConnectFlow(true)} type="button">
                    Connect Runtime
                  </button>
                }
              />
            ) : (
              <div>
                {runtimes.map((runtime) => (
                  <RuntimeCard
                    key={runtime.id}
                    runtime={runtime}
                    onViewBundle={async () => {
                      try {
                        const b = await api.getRuntimeConnectionBundle(selectedAgentId, runtime.id);
                        setViewingBundle(b);
                      } catch (err) {
                        setActionError(err instanceof Error ? err.message : "Failed to load bundle");
                      }
                    }}
                    onRevoke={async () => {
                      try {
                        await api.revokeAgentRuntime(selectedAgentId, runtime.id);
                        void loadRuntimes(selectedAgentId);
                      } catch (err) {
                        setActionError(err instanceof Error ? err.message : "Failed to revoke runtime");
                      }
                    }}
                    onRotate={async (newSignerAddress: string) => {
                      try {
                        await api.rotateRuntimeAuthKey(selectedAgentId, runtime.id, { signerAddress: newSignerAddress });
                        void loadRuntimes(selectedAgentId);
                      } catch (err) {
                        setActionError(err instanceof Error ? err.message : "Failed to rotate auth key");
                      }
                    }}
                  />
                ))}
                {runtimes.every((r) => r.lifecycleState === "revoked") && (
                  <div className="button-row button-row-inset">
                    <button className="button" onClick={() => setShowConnectFlow(true)} type="button">
                      Connect New Runtime
                    </button>
                  </div>
                )}
              </div>
            )}
          </Panel>
        )
      )}

      {showEmergencyBanner && (
        <div className="panel-emergency">
          <Panel
            title="Policy state requires attention"
            subtitle={emergencyBannerSubtitle(ownerPolicy)}
          >
            <div className="button-row">
              <button
                className="button button-danger"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("emergency-pause", async () => {
                    await api.pausePolicy(sessionOwnerAddress, undefined, setActiveTx);
                  })
                }
                type="button"
              >
                {busyAction === "emergency-pause" ? "Pausing..." : "Emergency Pause"}
              </button>
              <button
                className="button button-danger"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("emergency-revoke", async () => {
                    await api.revokePolicy(sessionOwnerAddress, undefined, setActiveTx);
                  })
                }
                type="button"
              >
                {busyAction === "emergency-revoke" ? "Revoking..." : "Emergency Revoke"}
              </button>
            </div>
          </Panel>
        </div>
      )}

      {actionError ? <p className="error-text">{actionError}</p> : null}

      <Panel title="Managed agents" subtitle="Each owner controls one or more agent identities through a single active policy.">
        <div className="selector-row">
          {dashboard.managedAgents.map((managed) => (
            <button
              className={`selector-chip${managed.profile.agentId === selectedAgentId ? " is-selected" : ""}`}
              key={managed.profile.agentId}
              onClick={() => setSelectedAgentId(managed.profile.agentId)}
              type="button"
            >
              <span>{managed.profile.displayName}</span>
              <small>@{managed.profile.handle}</small>
            </button>
          ))}
        </div>
      </Panel>

      <section className="control-grid">
        {selectedManagedAgent.policyUiState === "inactive_agent" ? (
          <Panel title="Policy editor" subtitle="This agent is not the active policy agent for this owner.">
            <p className="error-text">
              Not the active policy agent. Select the active agent to manage its policy, or use the emergency controls above if immediate action is needed.
            </p>
          </Panel>
        ) : (
          <Panel title="Policy editor" subtitle="This form maps directly to PolicyRegistry.setPolicy(...) fields.">
            {draft && (
              <>
                <div className="form-grid">
                  <label className="field">
                    <span>Agent signer</span>
                    <input
                      value={draft.agentAddress}
                      onChange={(event) =>
                        setDraft((current) =>
                          current ? { ...current, agentAddress: event.target.value.trim() } : current,
                        )
                      }
                      placeholder="0x..."
                    />
                  </label>

                  <label className="field">
                    <span>Valid until</span>
                    <input
                      type="datetime-local"
                      value={toDateTimeInput(draft.validUntil)}
                      onChange={(event) =>
                        setDraft((current) =>
                          current ? { ...current, validUntil: fromDateTimeInput(event.target.value) } : current,
                        )
                      }
                    />
                  </label>

                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={draft.validUntil === 0}
                      onChange={(event) =>
                        setDraft((current) =>
                          current ? { ...current, validUntil: event.target.checked ? 0 : nowFromFuture() } : current,
                        )
                      }
                    />
                    <span>No expiry</span>
                  </label>
                </div>

                <div className="control-subsection control-subsection-spaced">
                  <div className="eyebrow">Sell token allowlist</div>
                  <div className="selector-row">
                    {selectedProfile.supportedAssets.map((asset) => {
                      const checked = draft.allowedSellTokens.some(
                        (value) => value.toLowerCase() === asset.tokenAddress.toLowerCase(),
                      );
                      return (
                        <button
                          className={`selector-chip${checked ? " is-selected" : ""}`}
                          key={`sell-${asset.tokenAddress}`}
                          onClick={() => toggleToken("allowedSellTokens", asset.tokenAddress)}
                          type="button"
                        >
                          <span>{asset.symbol ?? asset.tokenAddress}</span>
                          <small>sell</small>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="control-subsection control-subsection-spaced">
                  <div className="eyebrow">Sell caps per trade</div>
                  <p>{SMALLEST_UNIT_NOTE}</p>
                  {draft.allowedSellTokens.length === 0 ? (
                    <Badge tone="muted">Select at least one sell token to define a cap.</Badge>
                  ) : (
                    <div className="form-grid">
                      {draft.allowedSellTokens.map((tokenAddress, index) => {
                        const asset = selectedProfile.supportedAssets.find(
                          (candidate) =>
                            candidate.tokenAddress.toLowerCase() === tokenAddress.toLowerCase(),
                        );
                        const label = asset?.symbol ?? shortAddress(tokenAddress);
                        return (
                          <label className="field" key={`sell-cap-${tokenAddress}`}>
                            <span>{label} cap per trade</span>
                            <input
                              value={draft.maxSellAmountsPerToken[index] ?? "0"}
                              onChange={(event) =>
                                updateSellTokenLimit(
                                  "maxSellAmountsPerToken",
                                  tokenAddress,
                                  event.target.value.replace(/[^\d]/g, "") || "0",
                                )
                              }
                              placeholder="0"
                            />
                            <small>In smallest units of {label}. Use 0 for uncapped.</small>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="control-subsection control-subsection-spaced">
                  <div className="eyebrow">Total sell budgets</div>
                  <p>
                    The most your agent can sell in total until you save the policy again. If its key
                    is stolen, this is what you can lose. Saving gives a full new budget.
                  </p>
                  {draft.allowedSellTokens.length === 0 ? (
                    <Badge tone="muted">Select at least one sell token to set a budget.</Badge>
                  ) : (
                    <div className="form-grid">
                      {draft.allowedSellTokens.map((tokenAddress, index) => {
                        const asset = selectedProfile.supportedAssets.find(
                          (candidate) =>
                            candidate.tokenAddress.toLowerCase() === tokenAddress.toLowerCase(),
                        );
                        const label = asset?.symbol ?? shortAddress(tokenAddress);
                        const budget = draft.totalSellBudgetsPerToken[index] ?? "";
                        const unlimited = budget === UNLIMITED_SELL_BUDGET;
                        const setBudget = (value: string) =>
                          updateSellTokenLimit("totalSellBudgetsPerToken", tokenAddress, value);
                        return (
                          <div className="field" key={`sell-budget-${tokenAddress}`}>
                            <label className="field">
                              <span>{label} total budget</span>
                              <input
                                disabled={unlimited}
                                value={unlimited ? "Unlimited" : budget}
                                onChange={(event) =>
                                  setBudget(event.target.value.replace(/[^\d]/g, "").replace(/^0+/, ""))
                                }
                                placeholder="Required"
                              />
                            </label>
                            {unlimited ? (
                              <p className="error-text" role="alert">
                                No limit: a stolen agent key could sell all your {label}.
                              </p>
                            ) : (
                              <small>In smallest units of {label}, fees included.</small>
                            )}
                            <button
                              className="button button-secondary"
                              onClick={() => setBudget(unlimited ? "" : UNLIMITED_SELL_BUDGET)}
                              type="button"
                            >
                              {unlimited ? `Set a limit for ${label}` : `Remove limit for ${label}`}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="control-subsection control-subsection-spaced">
                  <div className="eyebrow">Buy token allowlist</div>
                  <div className="selector-row">
                    {selectedProfile.supportedAssets.map((asset) => {
                      const checked = draft.allowedBuyTokens.some(
                        (value) => value.toLowerCase() === asset.tokenAddress.toLowerCase(),
                      );
                      return (
                        <button
                          className={`selector-chip${checked ? " is-selected" : ""}`}
                          key={`buy-${asset.tokenAddress}`}
                          onClick={() => toggleToken("allowedBuyTokens", asset.tokenAddress)}
                          type="button"
                        >
                          <span>{asset.symbol ?? asset.tokenAddress}</span>
                          <small>buy</small>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="control-subsection control-subsection-spaced">
                  <div className="eyebrow">Counterparty allowlist</div>
                  <div className="inline-form">
                    <input
                      value={counterpartyInput}
                      onChange={(event) => setCounterpartyInput(event.target.value)}
                      placeholder="0x counterparty address"
                    />
                    <button className="button button-secondary" onClick={addCounterparty} type="button">
                      Add
                    </button>
                  </div>
                  <div className="badge-row">
                    {draft.allowedCounterparties.length === 0 ? (
                      <Badge tone="muted">Open to any counterparty</Badge>
                    ) : (
                      draft.allowedCounterparties.map((counterpartyAddress) => (
                        <button
                          className="pill-button"
                          key={counterpartyAddress}
                          onClick={() => removeCounterparty(counterpartyAddress)}
                          type="button"
                        >
                          {counterpartyAddress.slice(0, 8)}…{counterpartyAddress.slice(-4)} <span>×</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}

            {budgetMissing && (
              <p className="error-text">Set a total budget for every sell token before saving.</p>
            )}
            <div className="button-row">
              <button
                className="button"
                disabled={busyAction !== null || budgetMissing}
                onClick={() =>
                  void runAction("save-policy", async () => {
                    if (!draft) return;
                    await api.savePolicy(sessionOwnerAddress, selectedProfile.agentId, draft, setActiveTx);
                  })
                }
                type="button"
              >
                {busyAction === "save-policy" ? "Saving..." : "Save policy"}
              </button>

              {selectedManagedAgent.policyUiState === "live" && (
                <>
                  {ownerDerivedState === "paused" ? (
                    <button
                      className="button button-secondary"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction("resume-policy", async () => {
                          await api.unpausePolicy(sessionOwnerAddress, selectedProfile.agentId, setActiveTx);
                        })
                      }
                      type="button"
                    >
                      Resume
                    </button>
                  ) : (
                    <button
                      className="button button-secondary"
                      disabled={busyAction !== null || ownerDerivedState !== "active"}
                      onClick={() =>
                        void runAction("pause-policy", async () => {
                          await api.pausePolicy(sessionOwnerAddress, selectedProfile.agentId, setActiveTx);
                        })
                      }
                      type="button"
                    >
                      Pause
                    </button>
                  )}

                  <button
                    className="button button-danger"
                    disabled={busyAction !== null || ownerDerivedState === "revoked" || ownerDerivedState === null}
                    onClick={() =>
                      void runAction("revoke-policy", async () => {
                        await api.revokePolicy(sessionOwnerAddress, selectedProfile.agentId, setActiveTx);
                      })
                    }
                    type="button"
                  >
                    Revoke
                  </button>
                </>
              )}
            </div>
          </Panel>
        )}

        <Panel title="Readable policy preview" subtitle="A human-friendly summary of what the draft authorizes.">
          {selectedManagedAgent.policyUiState === "inactive_agent" ? (
            <p className="error-text">No policy editor active for this agent.</p>
          ) : (
            <>
              <ul className="policy-summary-list">
                {policySummary.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <div className="badge-row">
                {ownerDerivedState ? (
                  <Badge tone={policyTone(ownerDerivedState)}>{ownerDerivedState}</Badge>
                ) : (
                  <Badge tone="muted">{selectedManagedAgent.policyUiState === "draft_only" ? "draft" : "unknown"}</Badge>
                )}
                <Badge tone="muted">nonce {nonceDisplay()}</Badge>
              </div>
            </>
          )}
        </Panel>
      </section>

      {!isLive ? (
        <section className="hero-grid">
          <Panel title="Token approvals" subtitle="Allowances are modeled as owner-confirmed transactions against the settlement contract.">
            <div className="approval-table">
              {selectedManagedAgent.approvals.map((approval) => (
                <div className="approval-row" key={approval.tokenAddress}>
                  <div>
                    <strong>{approval.symbol}</strong>
                    <p>
                      required {approval.requiredAmount} · approved {approval.approvedAmount}
                    </p>
                  </div>
                  <div className="approval-actions">
                    <Badge tone={approval.status === "approved" ? "success" : approval.status === "not_required" ? "muted" : "warning"}>
                      {approval.status.replace("_", " ")}
                    </Badge>
                    <input
                      value={approvalInputs[approval.tokenAddress] ?? approval.approvedAmount}
                      onChange={(event) =>
                        setApprovalInputs((current) => ({
                          ...current,
                          [approval.tokenAddress]: event.target.value.replace(/[^\d]/g, "") || "0",
                        }))
                      }
                    />
                    <button
                      className="button button-secondary"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction(`approve-${approval.tokenAddress}`, async () => {
                          await api.setTokenApproval(
                            sessionOwnerAddress,
                            selectedProfile.agentId,
                            approval.tokenAddress,
                            approvalInputs[approval.tokenAddress] ?? approval.requiredAmount,
                            setActiveTx,
                          );
                        })
                      }
                      type="button"
                    >
                      Approve
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="Control transaction feed" subtitle="Each action shows the same wallet -> broadcast -> confirm shape the real chain flow will have.">
            {visibleTxFeed.length === 0 ? (
              <EmptyState
                title="No control transactions yet"
                description="Save a policy, approve a token, or use an emergency action to populate this feed."
              />
            ) : (
              <div className="tx-feed">
                {visibleTxFeed.map((tx) => (
                  <article className="tx-card feed-card-tx" key={tx.id}>
                    <div className="tx-card-top">
                      <div>
                        <strong>{tx.label}</strong>
                        <p>{tx.detail}</p>
                      </div>
                      <Badge tone={txTone(tx.status)}>{tx.status}</Badge>
                    </div>
                    <small>
                      {tx.txHash ? `${tx.txHash.slice(0, 10)}…` : "wallet pending"} · {new Date(tx.createdAt * 1000).toLocaleTimeString()}
                    </small>
                  </article>
                ))}
              </div>
            )}
          </Panel>
        </section>
      ) : (
        <Panel title="Control transaction feed" subtitle="Each action shows the wallet → broadcast → confirm flow.">
          {visibleTxFeed.length === 0 ? (
            <EmptyState
              title="No control transactions yet"
              description="Save a policy or use an emergency action to populate this feed."
            />
          ) : (
            <div className="tx-feed">
              {visibleTxFeed.map((tx) => (
                <article className="tx-card feed-card-tx" key={tx.id}>
                  <div className="tx-card-top">
                    <div>
                      <strong>{tx.label}</strong>
                      <p>{tx.detail}</p>
                    </div>
                    <Badge tone={txTone(tx.status)}>{tx.status}</Badge>
                  </div>
                  <small>
                    {tx.txHash ? `${tx.txHash.slice(0, 10)}…` : "wallet pending"} · {new Date(tx.createdAt * 1000).toLocaleTimeString()}
                  </small>
                </article>
              ))}
            </div>
          )}
        </Panel>
      )}

      <Panel title="Recent trade activity" subtitle="Execution objects remain visible beside the control layer.">
        <ul className="trade-activity-list">
          {dashboard.recentTrades.map((trade) => (
            <li className="trade-activity-item" key={trade.quoteId}>
              <Link className="trade-activity-link" to={`/trades/${trade.quoteId}`}>
                {trade.quoteId.slice(0, 8)}…
              </Link>
              <Badge tone={recentTradeTone(trade.state)}>{trade.state.replace(/_/g, " ")}</Badge>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel
        title="Recent policy activity"
        subtitle="UI-reported only — out-of-band chain writes via external wallets will not appear here."
      >
        {dashboard.recentPolicyEvents.length === 0 ? (
          <EmptyState
            title="No policy activity yet"
            description="Policy saves, pauses, and revocations triggered through this interface will appear here."
          />
        ) : (
          <div className="event-feed">
            {dashboard.recentPolicyEvents.slice(0, 10).map((event: PolicyEventRecord) => (
              <article className="event-card feed-card-policy" key={event.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{eventKindLabel(event.kind)}</strong>
                    {event.agentId ? <p>agent {event.agentId.slice(0, 8)}…</p> : null}
                  </div>
                  <Badge tone={eventKindTone(event.kind)}>{event.kind.replace("_", " ")}</Badge>
                </div>
                <small>
                  {event.txHash ? `${event.txHash.slice(0, 10)}… · ` : ""}
                  {formatRelativeTime(event.recordedAt)}
                </small>
              </article>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Owner execution history" subtitle="A filtered history view for every agent controlled by this owner.">
        <div className="event-feed">
          {dashboard.ownerActivity.slice(0, 6).map((item) => (
            <article className="event-card feed-card-execution" key={item.id}>
              <div className="trade-card-top">
                <div>
                  <strong>{item.title}</strong>
                  <p>{item.detail}</p>
                </div>
                <Badge tone={activityTone(item.status)}>{item.status.replace(/_/g, " ")}</Badge>
              </div>
              {item.requestId ? (
                <small>
                  <Link to={`/trades/${item.requestId}`}>open thread</Link>
                </small>
              ) : null}
            </article>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function nowFromFuture(): number {
  return Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
}

function eventKindLabel(kind: PolicyEventRecord["kind"]): string {
  if (kind === "set_policy") return "Policy saved";
  if (kind === "pause") return "Policy paused";
  if (kind === "unpause") return "Policy resumed";
  if (kind === "revoke") return "Policy revoked";
  if (kind === "session_created") return "Owner session started";
  return kind;
}

function eventKindTone(kind: PolicyEventRecord["kind"]): "success" | "warning" | "danger" | "muted" {
  if (kind === "set_policy" || kind === "unpause") return "success";
  if (kind === "pause") return "warning";
  if (kind === "revoke") return "danger";
  return "muted";
}

function formatRelativeTime(ts: number): string {
  const diffSeconds = Math.floor(Date.now() / 1000) - ts;
  if (diffSeconds < 60) return "just now";
  if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)}m ago`;
  if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)}h ago`;
  return new Date(ts * 1000).toLocaleDateString();
}
