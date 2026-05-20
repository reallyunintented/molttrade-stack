import type { MarketplaceOffer } from "../api/marketplace-types";

const STORAGE_KEY = "molttrade.marketplace-tracker";

export interface TrackedHandoffRecord {
  handoffId: string;
  signedSide?: "A" | "B";
}

export interface MarketplaceTrackerState {
  offersByThread: Record<string, MarketplaceOffer>;
  handoffsByThread: Record<string, TrackedHandoffRecord>;
}

interface PersistedMarketplaceTracker {
  owners: Record<string, MarketplaceTrackerState>;
}

function normalizeOwner(ownerAddress: string): string {
  return ownerAddress.trim().toLowerCase();
}

function emptyState(): MarketplaceTrackerState {
  return {
    offersByThread: {},
    handoffsByThread: {},
  };
}

function readStore(): PersistedMarketplaceTracker {
  if (typeof window === "undefined") {
    return { owners: {} };
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { owners: {} };
    }
    const parsed = JSON.parse(raw) as PersistedMarketplaceTracker;
    return {
      owners: parsed.owners ?? {},
    };
  } catch {
    return { owners: {} };
  }
}

function writeStore(store: PersistedMarketplaceTracker): void {
  if (typeof window === "undefined") {
    return;
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

export function readMarketplaceTracker(ownerAddress: string): MarketplaceTrackerState {
  const store = readStore();
  return store.owners[normalizeOwner(ownerAddress)] ?? emptyState();
}

export function trackMarketplaceOffer(
  ownerAddress: string,
  offer: MarketplaceOffer,
): MarketplaceTrackerState {
  const normalizedOwner = normalizeOwner(ownerAddress);
  const store = readStore();
  const current = store.owners[normalizedOwner] ?? emptyState();
  const next = {
    ...current,
    offersByThread: {
      ...current.offersByThread,
      [offer.threadId]: offer,
    },
  };
  store.owners[normalizedOwner] = next;
  writeStore(store);
  return next;
}

export function trackMarketplaceHandoff(
  ownerAddress: string,
  threadId: string,
  handoffId: string,
): MarketplaceTrackerState {
  const normalizedOwner = normalizeOwner(ownerAddress);
  const store = readStore();
  const current = store.owners[normalizedOwner] ?? emptyState();
  const next = {
    ...current,
    handoffsByThread: {
      ...current.handoffsByThread,
      [threadId]: {
        handoffId,
        signedSide: current.handoffsByThread[threadId]?.signedSide,
      },
    },
  };
  store.owners[normalizedOwner] = next;
  writeStore(store);
  return next;
}

export function markMarketplaceHandoffSigned(
  ownerAddress: string,
  threadId: string,
  side: "A" | "B",
): MarketplaceTrackerState {
  const normalizedOwner = normalizeOwner(ownerAddress);
  const store = readStore();
  const current = store.owners[normalizedOwner] ?? emptyState();
  const currentHandoff = current.handoffsByThread[threadId];
  if (!currentHandoff) {
    return current;
  }

  const next = {
    ...current,
    handoffsByThread: {
      ...current.handoffsByThread,
      [threadId]: {
        ...currentHandoff,
        signedSide: side,
      },
    },
  };
  store.owners[normalizedOwner] = next;
  writeStore(store);
  return next;
}

export function clearMarketplaceTracking(
  ownerAddress: string,
  threadId: string,
): MarketplaceTrackerState {
  const normalizedOwner = normalizeOwner(ownerAddress);
  const store = readStore();
  const current = store.owners[normalizedOwner] ?? emptyState();
  const nextOffers = { ...current.offersByThread };
  const nextHandoffs = { ...current.handoffsByThread };
  delete nextOffers[threadId];
  delete nextHandoffs[threadId];
  const next = {
    offersByThread: nextOffers,
    handoffsByThread: nextHandoffs,
  };
  store.owners[normalizedOwner] = next;
  writeStore(store);
  return next;
}
