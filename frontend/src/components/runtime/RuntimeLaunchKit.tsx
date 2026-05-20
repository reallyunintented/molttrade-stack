import { useMemo, useState } from "react";

import type { RuntimeConnectionBundle } from "../../api/types";
import { Badge } from "../primitives";
import openclawStatus from "./openclaw-status.json";
import {
  RUNTIME_HOSTS,
  buildDaemonEnv,
  buildLaunchCommand,
  parseRuntimeBundleEnv,
  type RuntimeHost,
} from "./launch";

function useCopyLabel() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  function copy(key: string, value: string) {
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1800);
    });
  }

  return { copiedKey, copy };
}

export function RuntimeLaunchKit({
  initialBundle,
  allowPaste = false,
}: {
  initialBundle?: RuntimeConnectionBundle | null;
  allowPaste?: boolean;
}) {
  const [selectedHost, setSelectedHost] = useState<RuntimeHost>("openclaw");
  const [bundleText, setBundleText] = useState(initialBundle?.env ?? "");
  const { copiedKey, copy } = useCopyLabel();

  const parsed = useMemo(() => {
    if (initialBundle) {
      return { bundle: initialBundle, error: null as string | null };
    }
    if (!bundleText.trim()) {
      return { bundle: null as RuntimeConnectionBundle | null, error: null as string | null };
    }

    try {
      return { bundle: parseRuntimeBundleEnv(bundleText), error: null as string | null };
    } catch (error) {
      return {
        bundle: null as RuntimeConnectionBundle | null,
        error: error instanceof Error ? error.message : "Invalid bundle",
      };
    }
  }, [bundleText, initialBundle]);

  const daemonEnv = parsed.bundle ? buildDaemonEnv(parsed.bundle) : null;
  const launchCommand = buildLaunchCommand(selectedHost);
  const host = RUNTIME_HOSTS.find((entry) => entry.id === selectedHost)!;

  return (
    <div className="stack">
      {allowPaste && !initialBundle ? (
        <div className="control-subsection">
          <div className="eyebrow">Paste runtime connection bundle</div>
          <textarea
            className="bundle-input"
            value={bundleText}
            onChange={(event) => setBundleText(event.target.value)}
            placeholder={[
              "AGENT_ID=...",
              "RUNTIME_INSTANCE_ID=...",
              "NETWORK_URL=...",
              "NETWORK_ORIGIN=...",
              "RELAYER_URL=...",
              "CHAIN_ID=8453",
              "SETTLEMENT_CONTRACT=0x...",
              "POLICY_REGISTRY=0x...",
            ].join("\n")}
          />
          {parsed.error ? <p className="error-text">{parsed.error}</p> : null}
        </div>
      ) : null}

      <div className="host-grid">
        {RUNTIME_HOSTS.map((entry) => (
          <button
            key={entry.id}
            className={`host-card${selectedHost === entry.id ? " is-active" : ""}`}
            onClick={() => setSelectedHost(entry.id)}
            type="button"
          >
            <div className="badge-row">
              <strong>{entry.label}</strong>
              <Badge tone={entry.status === "ready" ? "success" : "warning"}>
                {entry.status === "ready" ? "ready" : "experimental"}
              </Badge>
            </div>
            <p>{entry.summary}</p>
          </button>
        ))}
      </div>

      {parsed.bundle ? (
        <div className="runtime-summary-grid">
          <div className="state-card runtime-summary-card">
            <div className="eyebrow">Bundle</div>
            <strong>{parsed.bundle.runtimeRole}</strong>
            <p>
              Agent {parsed.bundle.agentId.slice(0, 8)}...
              <br />
              Runtime {parsed.bundle.runtimeInstanceId.slice(0, 8)}...
            </p>
          </div>
          <div className="state-card runtime-summary-card">
            <div className="eyebrow">Network</div>
            <strong>{parsed.bundle.chainId}</strong>
            <p>
              {parsed.bundle.networkUrl}
              <br />
              {parsed.bundle.relayerUrl}
            </p>
          </div>
          <div className="state-card runtime-summary-card">
            <div className="eyebrow">Auth Signer</div>
            <strong>{parsed.bundle.expectedSignerAddress ? "registered" : "not in bundle"}</strong>
            <p>
              {parsed.bundle.expectedSignerAddress
                ? `${parsed.bundle.expectedSignerAddress.slice(0, 10)}...`
                : "The runtime auth signer address was not included."}
            </p>
          </div>
        </div>
      ) : null}

      <section className="launch-grid">
        <div className="control-subsection">
          <div className="eyebrow">Daemon env</div>
          <p className="panel-subtitle">
            {parsed.bundle
              ? "Map the connection bundle into the daemon env and fill the local secrets before launch."
              : "Paste a runtime connection bundle to generate the daemon env file."}
          </p>
          <pre className="env-block">{daemonEnv ?? "# Paste a connection bundle to generate daemon config.\n"}</pre>
          <div className="button-row">
            <button
              className="button button-secondary"
              onClick={() => daemonEnv && copy("daemon-env", daemonEnv)}
              disabled={!daemonEnv}
              type="button"
            >
              {copiedKey === "daemon-env" ? "Copied" : "Copy daemon env"}
            </button>
          </div>
        </div>

        <div className="control-subsection">
          <div className="eyebrow">Launch command</div>
          <p className="panel-subtitle">
            Start the local daemon with {host.label} as the decision layer. The host wrapper stays outside the money-moving path.
          </p>
          <pre className="env-block">{launchCommand}</pre>
          <div className="button-row">
            <button
              className="button button-secondary"
              onClick={() => copy("launch-command", launchCommand)}
              type="button"
            >
              {copiedKey === "launch-command" ? "Copied" : "Copy launch command"}
            </button>
          </div>
        </div>
      </section>

      <div className="launch-notes">
        <div className="eyebrow">Execution model</div>
        <ul className="feature-list">
          <li>The website is for discovery, provisioning, and operator controls.</li>
          <li>The local daemon holds auth, polling, signing, retries, and status sync.</li>
          <li>The selected host only returns structured trade decisions.</li>
          <li>
            {openclawStatus.status === "ready"
              ? `OpenClaw is validated and ready. Last successful daemon validation: ${openclawStatus.validatedAt ?? "recorded in repo"}.`
              : `OpenClaw remains experimental until ${openclawStatus.validationCommand} passes with real model auth.`}
          </li>
        </ul>
      </div>
    </div>
  );
}
