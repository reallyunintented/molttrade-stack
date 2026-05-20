import type { RFQStatus } from "../../../api/src/schemas.js";

export type InternalState =
  | "requested"
  | "quoted"
  | "accepted"
  | "simulating"
  | "queued"
  | "submitting"
  | "submitted"
  | "settled"
  | "failed"
  | "expired";

export type PublicState = RFQStatus["state"];

const VALID_TRANSITIONS: Record<InternalState, ReadonlySet<InternalState>> = {
  requested: new Set(["quoted", "failed", "expired"]),
  quoted: new Set(["accepted", "expired"]),
  accepted: new Set(["simulating", "failed"]),
  simulating: new Set(["queued", "failed"]),
  queued: new Set(["submitting", "failed"]),
  submitting: new Set(["submitted", "failed"]),
  submitted: new Set(["settled", "failed"]),
  settled: new Set(),
  failed: new Set(),
  expired: new Set(),
};

export function assertTransition(from: InternalState, to: InternalState): void {
  if (!VALID_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid state transition: ${from} -> ${to}`);
  }
}

export function toPublicState(internal: InternalState, hasTxHash: boolean): PublicState {
  switch (internal) {
    case "quoted":
      return "quoted";
    case "accepted":
    case "simulating":
    case "queued":
    case "submitting":
      return "accepted";
    case "submitted":
      return hasTxHash ? "submitted" : "accepted";
    case "settled":
      return "settled";
    case "failed":
      return "failed";
    case "expired":
      return "expired";
    case "requested":
      return "pending_quote";
    default: {
      const exhaustive: never = internal;
      return exhaustive;
    }
  }
}
