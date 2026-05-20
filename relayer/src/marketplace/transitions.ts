export type MarketplaceListingState =
  | "active"
  | "paused"
  | "filled"
  | "expired"
  | "cancelled";

export type MarketplaceThreadState =
  | "open"
  | "quoted"
  | "accepted"
  | "settling"
  | "settled"
  | "expired"
  | "rejected"
  | "closed_lost";

export type MarketplaceOfferState =
  | "pending"
  | "accepted"
  | "countered"
  | "expired"
  | "rejected";

export type MarketplaceHandoffState =
  | "awaiting_signatures"
  | "awaiting_counterparty"
  | "ready"
  | "simulating"
  | "submitting"
  | "settled"
  | "failed";

const VALID_LISTING_TRANSITIONS: Record<MarketplaceListingState, ReadonlySet<MarketplaceListingState>> =
  {
    active: new Set(["paused", "filled", "expired", "cancelled"]),
    paused: new Set(["active", "filled", "expired", "cancelled"]),
    filled: new Set(["active"]),
    expired: new Set(),
    cancelled: new Set(),
  };

const VALID_THREAD_TRANSITIONS: Record<MarketplaceThreadState, ReadonlySet<MarketplaceThreadState>> =
  {
    open: new Set(["quoted", "expired", "rejected", "closed_lost"]),
    quoted: new Set(["quoted", "accepted", "expired", "rejected", "closed_lost"]),
    accepted: new Set(["settling", "expired", "closed_lost"]),
    settling: new Set(["settled", "expired", "closed_lost"]),
    settled: new Set(),
    expired: new Set(),
    rejected: new Set(),
    closed_lost: new Set(),
  };

const VALID_OFFER_TRANSITIONS: Record<MarketplaceOfferState, ReadonlySet<MarketplaceOfferState>> = {
  pending: new Set(["accepted", "countered", "expired", "rejected"]),
  accepted: new Set(),
  countered: new Set(),
  expired: new Set(),
  rejected: new Set(),
};

const VALID_HANDOFF_TRANSITIONS: Record<
  MarketplaceHandoffState,
  ReadonlySet<MarketplaceHandoffState>
> = {
  awaiting_signatures: new Set(["awaiting_counterparty", "failed"]),
  awaiting_counterparty: new Set(["ready", "failed"]),
  ready: new Set(["simulating", "failed"]),
  simulating: new Set(["submitting", "failed"]),
  submitting: new Set(["settled", "failed"]),
  settled: new Set(),
  failed: new Set(),
};

const TERMINAL_LISTING_STATES = new Set<MarketplaceListingState>(["filled", "expired", "cancelled"]);
const TERMINAL_THREAD_STATES = new Set<MarketplaceThreadState>([
  "settled",
  "expired",
  "rejected",
  "closed_lost",
]);
const TERMINAL_OFFER_STATES = new Set<MarketplaceOfferState>([
  "accepted",
  "countered",
  "expired",
  "rejected",
]);
const TERMINAL_HANDOFF_STATES = new Set<MarketplaceHandoffState>(["settled", "failed"]);

export function assertMarketplaceListingTransition(
  from: MarketplaceListingState,
  to: MarketplaceListingState,
): void {
  if (!VALID_LISTING_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid marketplace listing transition: ${from} -> ${to}`);
  }
}

export function assertMarketplaceThreadTransition(
  from: MarketplaceThreadState,
  to: MarketplaceThreadState,
): void {
  if (!VALID_THREAD_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid marketplace thread transition: ${from} -> ${to}`);
  }
}

export function assertMarketplaceOfferTransition(
  from: MarketplaceOfferState,
  to: MarketplaceOfferState,
): void {
  if (!VALID_OFFER_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid marketplace offer transition: ${from} -> ${to}`);
  }
}

export function assertMarketplaceHandoffTransition(
  from: MarketplaceHandoffState,
  to: MarketplaceHandoffState,
): void {
  if (!VALID_HANDOFF_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid marketplace handoff transition: ${from} -> ${to}`);
  }
}

export function isTerminalMarketplaceListingState(state: MarketplaceListingState): boolean {
  return TERMINAL_LISTING_STATES.has(state);
}

export function isTerminalMarketplaceThreadState(state: MarketplaceThreadState): boolean {
  return TERMINAL_THREAD_STATES.has(state);
}

export function isTerminalMarketplaceOfferState(state: MarketplaceOfferState): boolean {
  return TERMINAL_OFFER_STATES.has(state);
}

export function isTerminalMarketplaceHandoffState(state: MarketplaceHandoffState): boolean {
  return TERMINAL_HANDOFF_STATES.has(state);
}
