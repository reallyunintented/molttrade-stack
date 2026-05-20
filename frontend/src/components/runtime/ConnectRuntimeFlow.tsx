import { useState } from "react";
import type { AppApi, ManagedRuntimeRecord, RuntimeConnectionBundle, RuntimeRole } from "../../api/types";
import { Panel } from "../primitives";
import { RuntimeBundlePanel } from "./RuntimeBundlePanel";

type FlowState = "filling" | "submitting" | "done" | "error";

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export function ConnectRuntimeFlow({
  agentId,
  api,
  onComplete,
}: {
  agentId: string;
  api: AppApi;
  onComplete: () => void;
}) {
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<RuntimeRole>("taker");
  const [signerAddress, setSignerAddress] = useState("");
  const [state, setState] = useState<FlowState>("filling");
  const [error, setError] = useState<string | null>(null);
  const [bundle, setBundle] = useState<RuntimeConnectionBundle | null>(null);

  async function submit() {
    if (!label.trim()) {
      setError("Label is required");
      return;
    }
    if (!ADDRESS_PATTERN.test(signerAddress.trim())) {
      setError("Signer address must be a valid 0x address");
      return;
    }

    setState("submitting");
    setError(null);

    try {
      const runtime: ManagedRuntimeRecord = await api.createAgentRuntime(agentId, {
        label: label.trim(),
        runtimeKind: "openclaw",
        runtimeRole: role,
      });

      await api.registerRuntimeAuthKey(agentId, runtime.id, {
        signerAddress: signerAddress.trim(),
      });

      const connectionBundle = await api.getRuntimeConnectionBundle(agentId, runtime.id);
      setBundle(connectionBundle);
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create runtime");
      setState("error");
    }
  }

  if (state === "done" && bundle) {
    return (
      <div className="stack">
        <RuntimeBundlePanel bundle={bundle} />
        <div className="button-row">
          <button className="button" onClick={onComplete} type="button">
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <Panel title="Connect a runtime" subtitle="Create an OpenClaw runtime and register its auth key.">
      <div className="form-grid">
        <label className="field">
          <span>Runtime label</span>
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="my-openclaw"
            disabled={state === "submitting"}
          />
        </label>

        <label className="field">
          <span>Role</span>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as RuntimeRole)}
            disabled={state === "submitting"}
          >
            <option value="taker">Taker</option>
            <option value="maker">Maker</option>
            <option value="both">Both</option>
          </select>
        </label>

        <label className="field">
          <span>Signer address</span>
          <input
            value={signerAddress}
            onChange={(e) => setSignerAddress(e.target.value)}
            placeholder="0x..."
            disabled={state === "submitting"}
          />
        </label>
      </div>

      {error && <p className="error-text">{error}</p>}

      <div className="button-row">
        <button
          className="button"
          onClick={() => void submit()}
          disabled={state === "submitting"}
          type="button"
        >
          {state === "submitting" ? "Creating..." : "Create runtime"}
        </button>
        <button className="button button-secondary" onClick={onComplete} type="button">
          Cancel
        </button>
      </div>
    </Panel>
  );
}
