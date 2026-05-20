import { startTransition, useEffect, useState } from "react";

import { useAppState } from "../app/state";
import type { ControlTxRecord, DashboardData } from "../api/types";
import { Badge, EmptyState, LoadingState, PageIntro, Panel } from "../components/primitives";

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export function SettingsPage() {
  const { api, session, wallet } = useAppState();
  const [dashboard, setDashboard] = useState<DashboardData | undefined>(undefined);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [transferAddress, setTransferAddress] = useState("");
  const [activeTx, setActiveTx] = useState<ControlTxRecord | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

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

  useEffect(() => {
    if (!dashboard || dashboard.managedAgents.length === 0) {
      setSelectedAgentId("");
      return;
    }

    if (!dashboard.managedAgents.some((agent) => agent.profile.agentId === selectedAgentId)) {
      setSelectedAgentId(dashboard.managedAgents[0].profile.agentId);
    }
  }, [dashboard, selectedAgentId]);

  const selectedManagedAgent = dashboard?.managedAgents.find(
    (agent) => agent.profile.agentId === selectedAgentId,
  );

  async function refresh() {
    if (!session) {
      return;
    }

    const result = await api.getDashboard(session.ownerAddress);
    startTransition(() => {
      setDashboard(result);
    });
  }

  async function runAction(label: string, action: () => Promise<void>) {
    try {
      setBusyAction(label);
      setActionError(null);
      setActiveTx(null);
      await action();
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Ownership action failed");
    } finally {
      setBusyAction(null);
    }
  }

  if (!session) {
    return (
      <EmptyState
        title="No active owner session"
        description="Connect a wallet from the sidebar to switch from browse mode to owner mode."
      />
    );
  }

  if (dashboard === undefined) {
    return <LoadingState label="Loading settings..." />;
  }

  return (
    <div className="stack">
      <PageIntro
        eyebrow="Settings"
        title="Ownership and emergency settings"
        subtitle="This page controls who owns an agent identity and how quickly the operator can recover when something looks wrong."
      />

      <section className="hero-grid">
        <Panel title="Current mode" subtitle="The shell is still mock-backed, but the control semantics match the intended product layers.">
          <ul className="feature-list">
            <li>Mode: mock-local owner control</li>
            <li>Wallet provider: {wallet.providerKind ?? "none"}</li>
            <li>Owner session: {session.ownerAddress}</li>
          </ul>
        </Panel>

        <Panel title="Emergency runbook" subtitle="Pause and revoke stay on the dashboard because they should remain one click away from the main control surface.">
          <ul className="feature-list">
            <li>Use pause when you want to stop active delegation without deleting the policy.</li>
            <li>Use revoke when delegation must be shut down decisively.</li>
            <li>Transfer requests here are for ownership changes, not for policy state.</li>
          </ul>
        </Panel>
      </section>

      {dashboard.managedAgents.length === 0 ? (
        <EmptyState
          title="No managed agents"
          description="There is no owned profile in the current shell dataset, so ownership controls are not available."
        />
      ) : selectedManagedAgent ? (
        <section className="control-grid">
          <Panel title="Agent ownership management" subtitle="Create or cancel a pending transfer without leaving the human shell.">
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

            <div className="form-grid">
              <label className="field">
                <span>Current owner</span>
                <input value={selectedManagedAgent.ownership.currentOwnerAddress} disabled />
              </label>

              <label className="field">
                <span>Pending transfer target</span>
                <input
                  value={transferAddress}
                  onChange={(event) => setTransferAddress(event.target.value)}
                  placeholder={
                    selectedManagedAgent.ownership.pendingNewOwnerAddress ?? "0x new owner address"
                  }
                />
              </label>
            </div>

            <div className="badge-row">
              <Badge tone="muted">
                pending: {selectedManagedAgent.ownership.pendingNewOwnerAddress ?? "none"}
              </Badge>
            </div>

            <div className="button-row">
              <button
                className="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("transfer-ownership", async () => {
                    if (!ADDRESS_PATTERN.test(transferAddress.trim())) {
                      throw new Error("New owner must be a valid address");
                    }
                    await api.requestOwnershipTransfer(
                      session.ownerAddress,
                      selectedManagedAgent.profile.agentId,
                      transferAddress.trim(),
                      setActiveTx,
                    );
                    setTransferAddress("");
                  })
                }
                type="button"
              >
                {busyAction === "transfer-ownership" ? "Sending..." : "Request transfer"}
              </button>

              <button
                className="button button-secondary"
                disabled={
                  busyAction !== null || !selectedManagedAgent.ownership.pendingNewOwnerAddress
                }
                onClick={() =>
                  void runAction("cancel-transfer", async () => {
                    await api.cancelOwnershipTransfer(
                      session.ownerAddress,
                      selectedManagedAgent.profile.agentId,
                      setActiveTx,
                    );
                  })
                }
                type="button"
              >
                Cancel request
              </button>
            </div>

            {actionError ? <p className="error-text">{actionError}</p> : null}
          </Panel>

          <Panel title="Latest ownership transaction" subtitle="The same wallet -> broadcast -> confirm model used by policy controls applies here too.">
            {activeTx ? (
              <div className="tx-card">
                <div className="tx-card-top">
                  <div>
                    <strong>{activeTx.label}</strong>
                    <p>{activeTx.detail}</p>
                  </div>
                  <Badge tone={activeTx.status === "confirmed" ? "success" : "warning"}>
                    {activeTx.status}
                  </Badge>
                </div>
                <small>{activeTx.txHash ? activeTx.txHash : "wallet prompt pending"}</small>
              </div>
            ) : (
              <EmptyState
                title="No ownership action yet"
                description="Create or cancel a transfer request to populate this area."
              />
            )}
          </Panel>
        </section>
      ) : null}
    </div>
  );
}
