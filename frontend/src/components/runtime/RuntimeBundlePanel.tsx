import { useState } from "react";
import type { RuntimeConnectionBundle } from "../../api/types";
import { Badge, Panel } from "../primitives";
import { RuntimeLaunchKit } from "./RuntimeLaunchKit";

export function RuntimeBundlePanel({ bundle }: { bundle: RuntimeConnectionBundle }) {
  const [copied, setCopied] = useState(false);

  function copyEnv() {
    void navigator.clipboard.writeText(bundle.env).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <Panel title="Connection bundle" subtitle="Use this bundle to feed the runtime daemon and launch the host-specific wrapper.">
      <ul className="feature-list">
        <li>Agent: {bundle.agentId.slice(0, 8)}...</li>
        <li>Runtime: {bundle.runtimeInstanceId.slice(0, 8)}...</li>
        <li>Role: <Badge tone="muted">{bundle.runtimeRole}</Badge></li>
        <li>Network: {bundle.networkUrl}</li>
        <li>Relayer: {bundle.relayerUrl}</li>
        <li>Chain: {bundle.chainId}</li>
        <li>Signer: {bundle.expectedSignerAddress.slice(0, 10)}...</li>
      </ul>
      <div className="control-subsection">
        <div className="eyebrow">.env template</div>
        <pre className="env-block">{bundle.env}</pre>
        <button className="button button-secondary" onClick={copyEnv} type="button">
          {copied ? "Copied" : "Copy .env"}
        </button>
      </div>
      <RuntimeLaunchKit initialBundle={bundle} />
    </Panel>
  );
}
