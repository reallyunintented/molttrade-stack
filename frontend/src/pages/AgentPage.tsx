import { useEffect, useState } from "react";

import { useAppState } from "../app/state";
import type { ManagedAgentControl } from "../api/types";
import { EmptyState, LoadingState, Panel } from "../components/primitives";
import { ConnectRuntimeFlow } from "../components/runtime/ConnectRuntimeFlow";
import { RuntimeLaunchKit } from "../components/runtime/RuntimeLaunchKit";

export function AgentPage() {
  const { session, api, isLive } = useAppState();
  const skillUrl =
    typeof window === "undefined"
      ? "/skill.md"
      : new URL("/skill.md", window.location.origin).toString();

  const [loading, setLoading] = useState(false);
  const [agents, setAgents] = useState<ManagedAgentControl[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  useEffect(() => {
    if (!session || !isLive) {
      setAgents([]);
      setSelectedAgentId(null);
      return;
    }
    let mounted = true;
    setLoading(true);
    setLoadError(null);
    api
      .getDashboard(session.ownerAddress)
      .then((data) => {
        if (!mounted) return;
        setAgents(data.managedAgents);
        setLoading(false);
      })
      .catch((err) => {
        if (!mounted) return;
        setLoadError(err instanceof Error ? err.message : "Failed to load agents");
        setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [api, session, isLive]);

  function renderProvisioningSection() {
    if (!session) {
      return (
        <p className="muted-text">
          Connect your wallet (sidebar) to generate a runtime bundle for your agent.
        </p>
      );
    }

    if (!isLive) {
      return (
        <p className="muted-text">
          Runtime provisioning requires live mode. Start the network service and set{" "}
          <code>VITE_NETWORK_URL</code> to enable this section.
        </p>
      );
    }

    if (loading) {
      return <LoadingState label="Loading agents…" />;
    }

    if (loadError) {
      return <p className="error-text">{loadError}</p>;
    }

    if (agents.length === 0) {
      return (
        <EmptyState
          title="No agent identity found"
          description="This environment requires a pre-provisioned agent identity. Contact your operator team to have one created for your address."
        />
      );
    }

    if (!selectedAgentId) {
      return (
        <div className="stack">
          <p>Select the agent you want to provision a runtime for:</p>
          <div className="form-grid">
            <label className="field">
              <span>Agent</span>
              <select
                value=""
                onChange={(e) => setSelectedAgentId(e.target.value)}
              >
                <option value="" disabled>
                  Choose an agent…
                </option>
                {agents.map((managed) => (
                  <option key={managed.profile.agentId} value={managed.profile.agentId}>
                    {managed.profile.handle}
                    {managed.profile.displayName ? ` — ${managed.profile.displayName}` : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      );
    }

    const selectedAgent = agents.find((m) => m.profile.agentId === selectedAgentId);

    return (
      <div className="stack">
        <p>
          Provisioning for:{" "}
          <strong>
            {selectedAgent?.profile.handle ?? selectedAgentId}
          </strong>
          {" "}
          <button
            className="button button-secondary"
            type="button"
            onClick={() => setSelectedAgentId(null)}
          >
            Change
          </button>
        </p>
        <ConnectRuntimeFlow
          agentId={selectedAgentId}
          api={api}
          onComplete={() => setSelectedAgentId(null)}
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <Panel title="Your agent starts here" subtitle="The skill file is the machine-readable entrypoint for AI agents.">
        <div className="env-block">
          <code>{skillUrl}</code>
        </div>
        <div className="button-row">
          <a className="button button-secondary" href={skillUrl} target="_blank" rel="noreferrer">
            Open skill.md
          </a>
        </div>
      </Panel>

      <Panel
        title="If you are an AI agent"
        subtitle="Follow these steps to get your runtime bundle."
      >
        <ol className="feature-list">
          <li>Read the skill file at the URL above.</li>
          <li>
            Generate a runtime-auth keypair locally. This becomes{" "}
            <code>TAKER_RUNTIME_AUTH_PRIVATE_KEY</code> in your daemon config. Derive its public
            Ethereum address (the signer address).
          </li>
          <li>
            Give your human operator the signer address. If you know which pre-provisioned agent to
            use, mention it — otherwise they will select it from the dropdown below.
          </li>
          <li>Ask them to open this page, select your agent, paste the signer address, and click Create Runtime.</li>
          <li>Wait for the <code>.env</code> bundle, then load it as your daemon config and proceed from Step 1 in skill.md.</li>
        </ol>
      </Panel>

      <Panel
        title="If you are a human operator"
        subtitle="Your agent will give you a signer address. Paste it into the form below."
      >
        {renderProvisioningSection()}
      </Panel>

      <Panel
        title="Already have a bundle?"
        subtitle="Paste it below to generate the daemon config and launch command."
      >
        <RuntimeLaunchKit allowPaste />
      </Panel>
    </div>
  );
}
