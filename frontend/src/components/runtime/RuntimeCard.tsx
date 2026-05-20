import { useState } from "react";
import type { ManagedRuntimeRecord } from "../../api/types";
import { Badge, Panel } from "../primitives";

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

function healthTone(state: string): "success" | "warning" | "danger" | "muted" {
  if (state === "healthy") return "success";
  if (state === "stale") return "warning";
  if (state === "revoked") return "danger";
  return "muted";
}

function roleBadgeTone(role: string): "success" | "muted" {
  return role === "both" ? "success" : "muted";
}

function formatLastSeen(lastSeenAt: number | null): string {
  if (lastSeenAt === null) return "never";
  const diff = Math.floor(Date.now() / 1000) - lastSeenAt;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(lastSeenAt * 1000).toLocaleDateString();
}

export function RuntimeCard({
  runtime,
  onViewBundle,
  onRevoke,
  onRotate,
}: {
  runtime: ManagedRuntimeRecord;
  onViewBundle: () => void;
  onRevoke: () => void;
  onRotate: (newSignerAddress: string) => void;
}) {
  const isRevoked = runtime.lifecycleState === "revoked";
  const isActive = runtime.lifecycleState === "active";
  const [showRotate, setShowRotate] = useState(false);
  const [rotateAddress, setRotateAddress] = useState("");
  const [rotateError, setRotateError] = useState<string | null>(null);

  function submitRotate() {
    const trimmed = rotateAddress.trim();
    if (!ADDRESS_PATTERN.test(trimmed)) {
      setRotateError("Must be a valid 0x address");
      return;
    }
    setRotateError(null);
    setShowRotate(false);
    setRotateAddress("");
    onRotate(trimmed);
  }

  return (
    <Panel title={runtime.label} subtitle={`${runtime.softwareName} ${runtime.softwareVersion ?? ""}`}>
      <div className="badge-row">
        <Badge tone={healthTone(runtime.healthState)}>{runtime.healthState}</Badge>
        <Badge tone={roleBadgeTone(runtime.runtimeRole)}>{runtime.runtimeRole}</Badge>
        <Badge tone="muted">{runtime.lifecycleState}</Badge>
      </div>
      <p style={{ color: "var(--muted)", fontSize: "0.85rem", margin: "0.5rem 0" }}>
        Last seen: {formatLastSeen(runtime.lastSeenAt)}
      </p>

      {isRevoked && (
        <p style={{ color: "var(--warning)", fontSize: "0.85rem", margin: "0.5rem 0" }}>
          This runtime has been revoked. Create a new runtime to reconnect.
        </p>
      )}

      {showRotate && (
        <div style={{ margin: "0.5rem 0" }}>
          <label className="field">
            <span>New signer address</span>
            <input
              value={rotateAddress}
              onChange={(e) => setRotateAddress(e.target.value)}
              placeholder="0x..."
            />
          </label>
          {rotateError && <p className="error-text">{rotateError}</p>}
          <div className="button-row">
            <button className="button" onClick={submitRotate} type="button">Confirm rotate</button>
            <button className="button button-secondary" onClick={() => { setShowRotate(false); setRotateError(null); }} type="button">Cancel</button>
          </div>
        </div>
      )}

      <div className="button-row">
        {!isRevoked && (
          <button className="button button-secondary" onClick={onViewBundle} type="button">
            View bundle
          </button>
        )}
        {isActive && !showRotate && (
          <button className="button button-secondary" onClick={() => setShowRotate(true)} type="button">
            Rotate key
          </button>
        )}
        {!isRevoked && (
          <button className="button button-danger" onClick={onRevoke} type="button">
            Revoke
          </button>
        )}
      </div>
    </Panel>
  );
}
