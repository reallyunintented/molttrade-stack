/**
 * Read-only HTTP client for the relayer's marketplace API.
 *
 * The relayer owns marketplace execution state (listings, threads, offers, handoffs).
 * The network service reads from it to project runtime-facing context.
 */

export interface RelayerListing {
  id: string;
  ownerAddress: string;
  agentAddress: string | null;
  direction: "sell" | "buy";
  sellToken: string;
  buyToken: string;
  sizeMin: string;
  sizeMax: string;
  remainingQuantity: string;
  priceMode: { type: string; [key: string]: unknown };
  note: string | null;
  visibilityScope: "public" | "restricted" | "private";
  allowedCounterparties: string[] | null;
  settlementChain: string;
  maxDeadlineSeconds: number;
  status: "active" | "paused" | "filled" | "expired" | "cancelled";
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface RelayerThread {
  id: string;
  listingId: string | null;
  initiatorAddress: string;
  counterpartyAddress: string;
  status:
    | "open"
    | "quoted"
    | "accepted"
    | "settling"
    | "settled"
    | "expired"
    | "rejected"
    | "closed_lost";
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface RelayerMessage {
  id: string;
  threadId: string;
  fromAddress: string;
  content: string;
  createdAt: number;
}

export interface RelayerOffer {
  id: string;
  threadId: string;
  fromAddress: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  minBuyAmount: string;
  deadline: number;
  expiresAt: number;
  status: "pending" | "accepted" | "countered" | "expired" | "rejected";
  createdAt: number;
}

export interface RelayerHandoff {
  id: string;
  threadId: string;
  offerId: string;
  status:
    | "awaiting_signatures"
    | "awaiting_counterparty"
    | "ready"
    | "simulating"
    | "submitting"
    | "settled"
    | "failed";
  settlementTxHash: string | null;
  failureReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface RelayerReputation {
  address: string;
  settledTrades: number;
  attemptedSettlements: number;
  settlementSuccessRate: number;
  cancellationRate: number;
  responseRate: number;
  medianFirstResponseMs: number;
  lastActiveAt: number;
  memberSince: number;
}

export interface RelayerPresence {
  address: string;
  status: "online" | "idle" | "offline";
}

export interface RelayerMarketplaceClient {
  fetchListings(filters?: {
    ownerAddress?: string;
    sellToken?: string;
    buyToken?: string;
    status?: string;
    visibilityScope?: "public" | "restricted" | "private";
  }): Promise<RelayerListing[]>;

  fetchListingDetail(listingId: string): Promise<RelayerListing | null>;

  fetchReputation(address: string): Promise<RelayerReputation | null>;

  fetchPresence(address: string): Promise<RelayerPresence | null>;

  fetchThreadsByParticipant(
    participantAddress: string,
    statuses?: string[],
  ): Promise<RelayerThread[]>;

  fetchThreadDetail(
    threadId: string,
  ): Promise<{ thread: RelayerThread; messages: RelayerMessage[] } | null>;

  fetchHandoffByThread(threadId: string): Promise<RelayerHandoff | null>;

  fetchHandoffStatus(handoffId: string): Promise<RelayerHandoff | null>;
}

export function createRelayerMarketplaceClient(relayerUrl: string, authToken?: string): RelayerMarketplaceClient {
  const base = relayerUrl.replace(/\/$/, "");

  async function fetchJson<T>(path: string): Promise<T | null> {
    try {
      const headers: Record<string, string> = {};
      if (authToken) headers["authorization"] = `Bearer ${authToken}`;
      const res = await fetch(`${base}${path}`, { headers });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }

  return {
    async fetchListings(filters) {
      const params = new URLSearchParams();
      if (filters?.ownerAddress) params.set("ownerAddress", filters.ownerAddress);
      if (filters?.sellToken) params.set("sellToken", filters.sellToken);
      if (filters?.buyToken) params.set("buyToken", filters.buyToken);
      if (filters?.status) params.set("status", filters.status);
      if (filters?.visibilityScope) params.set("visibilityScope", filters.visibilityScope);
      const qs = params.toString();
      const data = await fetchJson<{ listings: RelayerListing[] }>(
        `/marketplace/listings${qs ? `?${qs}` : ""}`,
      );
      return data?.listings ?? [];
    },

    async fetchListingDetail(listingId) {
      return fetchJson<RelayerListing>(`/marketplace/listings/${listingId}`);
    },

    async fetchReputation(address) {
      return fetchJson<RelayerReputation>(`/marketplace/reputation/${address}`);
    },

    async fetchPresence(address) {
      return fetchJson<RelayerPresence>(`/marketplace/presence/${address}`);
    },

    async fetchThreadsByParticipant(participantAddress, statuses) {
      const params = new URLSearchParams({ participantAddress });
      if (statuses?.length) {
        for (const s of statuses) params.append("status", s);
      }
      const data = await fetchJson<{ threads: RelayerThread[] }>(
        `/marketplace/threads?${params}`,
      );
      return data?.threads ?? [];
    },

    async fetchThreadDetail(threadId) {
      return fetchJson<{ thread: RelayerThread; messages: RelayerMessage[] }>(
        `/marketplace/threads/${threadId}`,
      );
    },

    async fetchHandoffByThread(threadId) {
      // The relayer doesn't expose a direct "handoff by thread" route.
      // We fetch the thread detail and check its status to know if a handoff exists,
      // but for now we return null — this will be extended when the relayer
      // exposes a handoff-by-thread query or we add it.
      return null;
    },

    async fetchHandoffStatus(handoffId) {
      return fetchJson<RelayerHandoff>(`/marketplace/handoffs/${handoffId}`);
    },
  };
}
