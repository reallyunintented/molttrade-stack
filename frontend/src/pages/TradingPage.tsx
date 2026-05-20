import { startTransition, useEffect, useMemo, useState } from "react";
import type {
  CreateListingRequest,
  IssueOfferRequest,
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceMessage,
  MarketplaceOffer,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
  MarketplaceThreadDetail,
} from "../api/marketplace-types";
import { useAppState } from "../app/state";
import {
  Badge,
  EmptyState,
  LoadingState,
  MetricCard,
  PageIntro,
  Panel,
} from "../components/primitives";
import {
  clearMarketplaceTracking,
  markMarketplaceHandoffSigned,
  readMarketplaceTracker,
  trackMarketplaceHandoff,
  trackMarketplaceOffer,
  type MarketplaceTrackerState,
} from "./marketplaceTracker";
import { loadMarketplaceChainConfig, signMarketplaceIntent } from "./marketplaceSigning";

const DEFAULT_SELL_TOKEN = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DEFAULT_BUY_TOKEN = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";

type ListingFilters = {
  direction: "" | "sell" | "buy";
  sellToken: string;
  buyToken: string;
};

function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-4)}`;
}

function formatTime(timestamp: number | null): string {
  if (!timestamp) {
    return "unknown";
  }
  return new Date(timestamp * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function listingTone(status: MarketplaceListing["status"]) {
  if (status === "active") return "success";
  if (status === "paused") return "warning";
  if (status === "filled" || status === "cancelled" || status === "expired") return "danger";
  return "muted";
}

function threadTone(status: MarketplaceThread["status"]) {
  if (status === "settled") return "success";
  if (status === "accepted" || status === "quoted" || status === "settling") return "warning";
  if (status === "expired" || status === "rejected" || status === "closed_lost") return "danger";
  return "muted";
}

function handoffTone(status: MarketplaceHandoff["status"]) {
  if (status === "settled") return "success";
  if (
    status === "awaiting_signatures" ||
    status === "awaiting_counterparty" ||
    status === "ready" ||
    status === "simulating" ||
    status === "submitting"
  ) {
    return "warning";
  }
  if (status === "failed") return "danger";
  return "muted";
}

function presenceTone(status: MarketplacePresence["status"]) {
  if (status === "online") return "success";
  if (status === "idle") return "warning";
  return "muted";
}

function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

function createListingDraft(ownerAddress: string): CreateListingRequest {
  return {
    ownerAddress,
    direction: "sell",
    sellToken: DEFAULT_SELL_TOKEN,
    buyToken: DEFAULT_BUY_TOKEN,
    sizeMin: "100",
    sizeMax: "500",
    priceMode: { type: "negotiable" },
    note: "",
    visibilityScope: "public",
    allowedCounterparties: [],
    settlementChain: "base",
    maxDeadlineSeconds: 1800,
    expiresAt: Math.floor(Date.now() / 1000) + 86_400,
  };
}

function createOfferDraft(ownerAddress: string, detail: MarketplaceThreadDetail | null): IssueOfferRequest {
  const listingDirection = detail?.thread.listingId ? "listing" : "direct";
  return {
    fromAddress: ownerAddress,
    sellToken: listingDirection === "listing" ? DEFAULT_SELL_TOKEN : DEFAULT_SELL_TOKEN,
    buyToken: listingDirection === "listing" ? DEFAULT_BUY_TOKEN : DEFAULT_BUY_TOKEN,
    sellAmount: "100",
    minBuyAmount: "99",
    deadline: Math.floor(Date.now() / 1000) + 1800,
    expiresAt: Math.floor(Date.now() / 1000) + 1800,
  };
}

function parsePriceModeForm(
  type: "negotiable" | "fixed_ratio" | "reference_bounded" | "reference_plus_spread",
  ratio: string,
  boundMin: string,
  boundMax: string,
  reference: string,
  spreadBps: string,
): CreateListingRequest["priceMode"] {
  if (type === "fixed_ratio") {
    return { type, ratio: ratio.trim() || "1" };
  }
  if (type === "reference_bounded") {
    return { type, min: boundMin.trim() || "1", max: boundMax.trim() || "1" };
  }
  if (type === "reference_plus_spread") {
    return {
      type,
      reference: reference.trim() || "mid",
      spreadBps: Number(spreadBps || "0"),
    };
  }
  return { type: "negotiable" };
}

function getTrackedOfferStatus(
  thread: MarketplaceThread | null,
  trackedOffer: MarketplaceOffer | null,
): MarketplaceOffer["status"] | null {
  if (!trackedOffer) return null;
  if (!thread) return trackedOffer.status;
  if (
    trackedOffer.status === "pending" &&
    (thread.status === "accepted" || thread.status === "settling" || thread.status === "settled")
  ) {
    return "accepted";
  }
  return trackedOffer.status;
}

export function TradingPage() {
  const { api, connectWallet, isLive, session } = useAppState();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [listings, setListings] = useState<MarketplaceListing[]>([]);
  const [myListings, setMyListings] = useState<MarketplaceListing[]>([]);
  const [myThreads, setMyThreads] = useState<MarketplaceThread[]>([]);
  const [selectedListingId, setSelectedListingId] = useState<string | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [selectedThread, setSelectedThread] = useState<MarketplaceThreadDetail | null>(null);
  const [trackedHandoff, setTrackedHandoff] = useState<MarketplaceHandoff | null>(null);
  const [tracker, setTracker] = useState<MarketplaceTrackerState>({
    offersByThread: {},
    handoffsByThread: {},
  });
  const [myPresence, setMyPresence] = useState<MarketplacePresence | null>(null);
  const [myReputation, setMyReputation] = useState<MarketplaceReputation | null>(null);
  const [presenceByAddress, setPresenceByAddress] = useState<Record<string, MarketplacePresence>>({});
  const [listingFilters, setListingFilters] = useState<ListingFilters>({
    direction: "",
    sellToken: "",
    buyToken: "",
  });
  const [createDraft, setCreateDraft] = useState<CreateListingRequest | null>(null);
  const [priceModeType, setPriceModeType] = useState<
    "negotiable" | "fixed_ratio" | "reference_bounded" | "reference_plus_spread"
  >("negotiable");
  const [priceRatio, setPriceRatio] = useState("1");
  const [priceMin, setPriceMin] = useState("1");
  const [priceMax, setPriceMax] = useState("1");
  const [priceReference, setPriceReference] = useState("mid");
  const [priceSpreadBps, setPriceSpreadBps] = useState("0");
  const [threadMessage, setThreadMessage] = useState("Can settle this week if sizing matches.");
  const [threadExpiryHours, setThreadExpiryHours] = useState("24");
  const [messageDraft, setMessageDraft] = useState("I can move quickly once terms line up.");
  const [offerDraft, setOfferDraft] = useState<IssueOfferRequest | null>(null);

  const selectedListing = useMemo(
    () => [...listings, ...myListings].find((listing) => listing.id === selectedListingId) ?? null,
    [listings, myListings, selectedListingId],
  );

  const trackedOffer = useMemo(() => {
    if (!selectedThreadId) {
      return null;
    }
    return tracker.offersByThread[selectedThreadId] ?? null;
  }, [selectedThreadId, tracker.offersByThread]);

  useEffect(() => {
    if (!session) {
      setCreateDraft(null);
      setOfferDraft(null);
      setTracker({ offersByThread: {}, handoffsByThread: {} });
      return;
    }

    setCreateDraft(createListingDraft(session.ownerAddress));
    setOfferDraft(createOfferDraft(session.ownerAddress, null));
    setTracker(readMarketplaceTracker(session.ownerAddress));
  }, [session]);

  useEffect(() => {
    if (!session) {
      return;
    }

    let active = true;
    const sessionOwnerAddress = session.ownerAddress;

    async function refresh() {
      const listingPagePromise = api.getMarketplaceListings({
        direction: listingFilters.direction || undefined,
        sellToken: listingFilters.sellToken.trim() || undefined,
        buyToken: listingFilters.buyToken.trim() || undefined,
        limit: 24,
      });
      const myListingPromise = api.getMarketplaceListings({
        ownerAddress: sessionOwnerAddress,
        status: ["active", "paused", "cancelled"],
        limit: 24,
      });
      const myThreadPromise = api.getMarketplaceThreads({
        participantAddress: sessionOwnerAddress,
        limit: 24,
      });
      const reputationPromise = api.getMarketplaceReputation(sessionOwnerAddress).catch(() => null);

      const [listingPage, myListingPage, myThreadPage, reputation] = await Promise.all([
        listingPagePromise,
        myListingPromise,
        myThreadPromise,
        reputationPromise,
      ]);

      let threadDetail: MarketplaceThreadDetail | null = null;
      let handoff: MarketplaceHandoff | null = null;
      const nextTracker = readMarketplaceTracker(sessionOwnerAddress);
      if (selectedThreadId) {
        threadDetail = await api.getMarketplaceThread(selectedThreadId).catch(() => null);
        const tracked = nextTracker.handoffsByThread[selectedThreadId];
        if (tracked?.handoffId) {
          handoff = await api.getMarketplaceHandoff(tracked.handoffId).catch(() => null);
          if (handoff && (handoff.status === "settled" || handoff.status === "failed")) {
            const cleared = clearMarketplaceTracking(sessionOwnerAddress, selectedThreadId);
            setTracker(cleared);
          }
        }
      }

      const addresses = Array.from(
        new Set([
          sessionOwnerAddress,
          ...listingPage.listings.map((listing) => normalizeAddress(listing.ownerAddress)),
          ...myThreadPage.threads.flatMap((thread) => [
            normalizeAddress(thread.initiatorAddress),
            normalizeAddress(thread.counterpartyAddress),
          ]),
        ]),
      );
      const presence = addresses.length > 0
        ? await api.getMarketplacePresenceBatch(addresses).catch(() => ({ presence: [] }))
        : { presence: [] };
      const presenceMap = Object.fromEntries(
        presence.presence.map((entry) => [normalizeAddress(entry.address), entry]),
      );

      if (!active) {
        return;
      }

      startTransition(() => {
        setListings(listingPage.listings);
        setMyListings(myListingPage.listings);
        setMyThreads(myThreadPage.threads);
        setSelectedThread(threadDetail);
        setTrackedHandoff(handoff);
        setMyPresence(presenceMap[normalizeAddress(sessionOwnerAddress)] ?? null);
        setPresenceByAddress(presenceMap);
        setMyReputation(reputation);
        setTracker(readMarketplaceTracker(sessionOwnerAddress));
      });
    }

    void refresh().catch((error) => {
      if (active) {
        setActionError(error instanceof Error ? error.message : "Unable to load marketplace");
      }
    });

    const timer = window.setInterval(() => {
      void refresh().catch(() => {});
    }, 5_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, listingFilters.buyToken, listingFilters.direction, listingFilters.sellToken, selectedThreadId, session]);

  useEffect(() => {
    if (!session) {
      return;
    }

    let active = true;
    const sessionOwnerAddress = session.ownerAddress;

    async function beat() {
      const presence = await api.heartbeatMarketplace({ address: sessionOwnerAddress });
      if (active) {
        setMyPresence(presence);
      }
    }

    void beat().catch(() => {});
    const timer = window.setInterval(() => {
      void beat().catch(() => {});
    }, 60_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, session]);

  useEffect(() => {
    if (!session) {
      return;
    }
    setOfferDraft(createOfferDraft(session.ownerAddress, selectedThread));
  }, [selectedThread, session]);

  async function runAction(label: string, callback: () => Promise<void>) {
    try {
      setBusyAction(label);
      setActionError(null);
      await callback();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Marketplace action failed");
    } finally {
      setBusyAction(null);
    }
  }

  if (!session) {
    return (
      <EmptyState
        title="Connect a wallet to work marketplace flow"
        description="Listings, threads, issued offers, and handoff signing are all owner-scoped. Connect a wallet before using the marketplace surface."
        action={
          <button className="button" onClick={() => void connectWallet()} type="button">
            Connect Wallet
          </button>
        }
      />
    );
  }

  if (!createDraft || !offerDraft) {
    return <LoadingState label="Preparing marketplace workspace..." />;
  }

  const sessionOwnerAddress = session.ownerAddress;

  return (
    <div className="stack">
      <PageIntro
        eyebrow="Marketplace"
        title="Listings, threads, and tracked handoffs"
        subtitle="This surface only shows flows the relayer supports today: public listing discovery, my listings, my threads, offers issued from this browser, and the handoffs those offers can progress into."
        actions={
          <div className="button-row">
            {myPresence ? (
              <Badge tone={presenceTone(myPresence.status)}>
                Presence {myPresence.status}
              </Badge>
            ) : null}
            <Badge tone="muted">{Object.keys(tracker.handoffsByThread).length} tracked handoffs</Badge>
            <Badge tone="warning">Issued-offer only</Badge>
          </div>
        }
      />

      <section className="metrics-grid">
        <MetricCard label="Public listings" value={listings.length.toString()} note="filtered discovery surface" />
        <MetricCard label="My listings" value={myListings.length.toString()} note="what this owner has posted" />
        <MetricCard label="My threads" value={myThreads.length.toString()} note="counterparty conversations in flight" />
      </section>

      <section className="hero-grid">
        <Panel title="Public listing browser" subtitle="Discover active listings, filter the public book, and route into a thread when the pair fits.">
          <div className="form-grid">
            <label className="field">
              <span>Direction</span>
              <select
                value={listingFilters.direction}
                onChange={(event) =>
                  setListingFilters((current) => ({ ...current, direction: event.target.value as ListingFilters["direction"] }))
                }
              >
                <option value="">All</option>
                <option value="sell">Sell</option>
                <option value="buy">Buy</option>
              </select>
            </label>
            <label className="field">
              <span>Sell token</span>
              <input
                onChange={(event) =>
                  setListingFilters((current) => ({ ...current, sellToken: event.target.value }))
                }
                placeholder="0x…"
                value={listingFilters.sellToken}
              />
            </label>
            <label className="field field-span-2">
              <span>Buy token</span>
              <input
                onChange={(event) =>
                  setListingFilters((current) => ({ ...current, buyToken: event.target.value }))
                }
                placeholder="0x…"
                value={listingFilters.buyToken}
              />
            </label>
          </div>

          <div className="trade-stack">
            {listings.map((listing) => {
              const presence = presenceByAddress[normalizeAddress(listing.ownerAddress)];
              const ownListing = normalizeAddress(listing.ownerAddress) === normalizeAddress(sessionOwnerAddress);
              return (
                <article className="trade-card" key={listing.id}>
                  <div className="trade-card-top">
                    <div>
                      <strong>{listing.direction.toUpperCase()} {shortAddress(listing.sellToken)} / {shortAddress(listing.buyToken)}</strong>
                      <p>
                        {listing.sizeMin} - {listing.sizeMax} · owner {shortAddress(listing.ownerAddress)}
                      </p>
                    </div>
                    <div className="button-row">
                      <Badge tone={listingTone(listing.status)}>{listing.status}</Badge>
                      {presence ? (
                        <Badge tone={presenceTone(presence.status)}>{presence.status}</Badge>
                      ) : null}
                    </div>
                  </div>
                  <small>
                    visibility {listing.visibilityScope} · expires {formatTime(listing.expiresAt)}
                  </small>
                  {listing.note ? <p className="trade-note">{listing.note}</p> : null}
                  <div className="button-row">
                    <button
                      className={`pill-button${selectedListingId === listing.id ? " is-selected" : ""}`}
                      onClick={() => setSelectedListingId(listing.id)}
                      type="button"
                    >
                      <span>↗</span>
                      {selectedListingId === listing.id ? "Selected" : "Use for thread"}
                    </button>
                    {ownListing ? <Badge tone="muted">My listing</Badge> : null}
                  </div>
                </article>
              );
            })}
            {listings.length === 0 ? (
              <EmptyState
                title="No listings match yet"
                description="Adjust the filters or create the first listing from the operator side."
              />
            ) : null}
          </div>
        </Panel>

        <Panel title="Create listing" subtitle="Post directly to the marketplace relayer using the same typed contract as the frontend API layer.">
          <div className="form-grid">
            <label className="field">
              <span>Direction</span>
              <select
                value={createDraft.direction}
                onChange={(event) =>
                  setCreateDraft((current) => current ? { ...current, direction: event.target.value as CreateListingRequest["direction"] } : current)
                }
              >
                <option value="sell">Sell</option>
                <option value="buy">Buy</option>
              </select>
            </label>
            <label className="field">
              <span>Visibility</span>
              <select
                value={createDraft.visibilityScope}
                onChange={(event) =>
                  setCreateDraft((current) =>
                    current
                      ? { ...current, visibilityScope: event.target.value as CreateListingRequest["visibilityScope"] }
                      : current,
                  )
                }
              >
                <option value="public">Public</option>
                <option value="restricted">Restricted</option>
                <option value="private">Private</option>
              </select>
            </label>
            <label className="field">
              <span>Sell token</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) => current ? { ...current, sellToken: event.target.value } : current)
                }
                value={createDraft.sellToken}
              />
            </label>
            <label className="field">
              <span>Buy token</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) => current ? { ...current, buyToken: event.target.value } : current)
                }
                value={createDraft.buyToken}
              />
            </label>
            <label className="field">
              <span>Size min</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) => current ? { ...current, sizeMin: event.target.value } : current)
                }
                value={createDraft.sizeMin}
              />
            </label>
            <label className="field">
              <span>Size max</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) => current ? { ...current, sizeMax: event.target.value } : current)
                }
                value={createDraft.sizeMax}
              />
            </label>
            <label className="field">
              <span>Price mode</span>
              <select
                value={priceModeType}
                onChange={(event) =>
                  setPriceModeType(event.target.value as typeof priceModeType)
                }
              >
                <option value="negotiable">Negotiable</option>
                <option value="fixed_ratio">Fixed ratio</option>
                <option value="reference_bounded">Reference bounded</option>
                <option value="reference_plus_spread">Reference plus spread</option>
              </select>
            </label>
            {priceModeType === "fixed_ratio" ? (
              <label className="field">
                <span>Ratio</span>
                <input onChange={(event) => setPriceRatio(event.target.value)} value={priceRatio} />
              </label>
            ) : null}
            {priceModeType === "reference_bounded" ? (
              <>
                <label className="field">
                  <span>Reference min</span>
                  <input onChange={(event) => setPriceMin(event.target.value)} value={priceMin} />
                </label>
                <label className="field">
                  <span>Reference max</span>
                  <input onChange={(event) => setPriceMax(event.target.value)} value={priceMax} />
                </label>
              </>
            ) : null}
            {priceModeType === "reference_plus_spread" ? (
              <>
                <label className="field">
                  <span>Reference</span>
                  <input onChange={(event) => setPriceReference(event.target.value)} value={priceReference} />
                </label>
                <label className="field">
                  <span>Spread bps</span>
                  <input onChange={(event) => setPriceSpreadBps(event.target.value)} value={priceSpreadBps} />
                </label>
              </>
            ) : null}
            <label className="field">
              <span>Max deadline seconds</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) =>
                    current ? { ...current, maxDeadlineSeconds: Number(event.target.value || "0") } : current,
                  )
                }
                type="number"
                value={createDraft.maxDeadlineSeconds}
              />
            </label>
            <label className="field">
              <span>Expires in hours</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) =>
                    current
                      ? {
                          ...current,
                          expiresAt: Math.floor(Date.now() / 1000) + Number(event.target.value || "0") * 3600,
                        }
                      : current,
                  )
                }
                type="number"
                value={Math.max(1, Math.round((createDraft.expiresAt - Math.floor(Date.now() / 1000)) / 3600))}
              />
            </label>
            <label className="field field-span-2">
              <span>Counterparties</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) =>
                    current
                      ? {
                          ...current,
                          allowedCounterparties: event.target.value
                            .split(",")
                            .map((value) => value.trim())
                            .filter(Boolean),
                        }
                      : current,
                  )
                }
                placeholder="comma-separated 0x… addresses"
                value={(createDraft.allowedCounterparties ?? []).join(", ")}
              />
            </label>
            <label className="field field-span-2">
              <span>Note</span>
              <input
                onChange={(event) =>
                  setCreateDraft((current) => current ? { ...current, note: event.target.value } : current)
                }
                placeholder="Settlement windows, venue notes, desk language"
                value={createDraft.note ?? ""}
              />
            </label>
          </div>
          <div className="button-row">
            <button
              className="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction("create-listing", async () => {
                  const listing = await api.createMarketplaceListing({
                    ...createDraft,
                    priceMode: parsePriceModeForm(
                      priceModeType,
                      priceRatio,
                      priceMin,
                      priceMax,
                      priceReference,
                      priceSpreadBps,
                    ),
                  });
                  setMyListings((current) => [listing, ...current.filter((entry) => entry.id !== listing.id)]);
                  if (listing.visibilityScope === "public" && listing.status === "active") {
                    setListings((current) => [listing, ...current.filter((entry) => entry.id !== listing.id)]);
                  }
                  setCreateDraft(createListingDraft(sessionOwnerAddress));
                  setSelectedListingId(listing.id);
                })
              }
              type="button"
            >
              Create listing
            </button>
          </div>
        </Panel>
      </section>

      <section className="hero-grid">
        <Panel title="My listings" subtitle="Operator-side view of the listings tied to this owner address.">
          <div className="trade-stack">
            {myListings.map((listing) => (
              <article className="trade-card" key={listing.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{listing.direction.toUpperCase()} {shortAddress(listing.sellToken)} / {shortAddress(listing.buyToken)}</strong>
                    <p>{listing.sizeMin} - {listing.remainingQuantity} remaining</p>
                  </div>
                  <Badge tone={listingTone(listing.status)}>{listing.status}</Badge>
                </div>
                <small>{listing.visibilityScope} · updated {formatTime(listing.updatedAt)}</small>
                {listing.note ? <p className="trade-note">{listing.note}</p> : null}
                <div className="button-row">
                  {listing.status === "active" ? (
                    <button
                      className="button button-secondary"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction(`pause-${listing.id}`, async () => {
                          await api.updateMarketplaceListing(listing.id, { status: "paused" });
                        })
                      }
                      type="button"
                    >
                      Pause
                    </button>
                  ) : null}
                  {listing.status === "paused" ? (
                    <button
                      className="button button-secondary"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction(`resume-${listing.id}`, async () => {
                          await api.updateMarketplaceListing(listing.id, { status: "active" });
                        })
                      }
                      type="button"
                    >
                      Resume
                    </button>
                  ) : null}
                </div>
              </article>
            ))}
            {myListings.length === 0 ? (
              <EmptyState
                title="No listings yet"
                description="Create the first listing to make the marketplace work surface meaningful."
              />
            ) : null}
          </div>
        </Panel>

        <Panel title="Open thread on selected listing" subtitle="Thread creation stays explicit so the UI only initiates supported marketplace conversations.">
          {selectedListing ? (
            <>
              <ul className="feature-list">
                <li>Listing id: {selectedListing.id}</li>
                <li>Owner: {shortAddress(selectedListing.ownerAddress)}</li>
                <li>Pair: {shortAddress(selectedListing.sellToken)} / {shortAddress(selectedListing.buyToken)}</li>
                <li>Status: {selectedListing.status}</li>
              </ul>
              <div className="form-grid">
                <label className="field field-span-2">
                  <span>Opening message</span>
                  <input
                    onChange={(event) => setThreadMessage(event.target.value)}
                    value={threadMessage}
                  />
                </label>
                <label className="field">
                  <span>Thread expires in hours</span>
                  <input
                    onChange={(event) => setThreadExpiryHours(event.target.value)}
                    type="number"
                    value={threadExpiryHours}
                  />
                </label>
              </div>
              <div className="button-row">
                <button
                      className="button"
                      disabled={
                        busyAction !== null ||
                    normalizeAddress(selectedListing.ownerAddress) === normalizeAddress(sessionOwnerAddress)
                      }
                      onClick={() =>
                    void runAction(`open-thread-${selectedListing.id}`, async () => {
                      const thread = await api.openMarketplaceThread({
                        listingId: selectedListing.id,
                        initiatorAddress: sessionOwnerAddress,
                        message: threadMessage,
                        expiresAt:
                          Math.floor(Date.now() / 1000) + Number(threadExpiryHours || "24") * 3600,
                      });
                      const detail = await api.getMarketplaceThread(thread.id).catch(() => ({
                        thread,
                        messages: [],
                      }));
                      setMyThreads((current) => [thread, ...current.filter((entry) => entry.id !== thread.id)]);
                      setSelectedThread(detail);
                      setSelectedThreadId(thread.id);
                      setSelectedListingId(selectedListing.id);
                    })
                  }
                  type="button"
                >
                  Open thread
                </button>
              </div>
            </>
          ) : (
            <EmptyState
              title="Select a listing first"
              description="Choose a public listing from the browser to start a supported thread flow."
            />
          )}
        </Panel>
      </section>

      <section className="hero-grid">
        <Panel title="My threads" subtitle="This list stays honest: only your own threads are shown, and tracked offers are only the ones issued from this browser.">
          <div className="trade-stack">
            {myThreads.map((thread) => {
              const isSelected = selectedThreadId === thread.id;
              const tracked = tracker.handoffsByThread[thread.id];
              return (
                <article className="trade-card" key={thread.id}>
                  <div className="trade-card-top">
                    <div>
                      <strong>{shortAddress(thread.initiatorAddress)} ↔ {shortAddress(thread.counterpartyAddress)}</strong>
                      <p>thread {thread.id}</p>
                    </div>
                    <div className="button-row">
                      <Badge tone={threadTone(thread.status)}>{thread.status}</Badge>
                      {tracked ? <Badge tone="warning">Tracked handoff</Badge> : null}
                    </div>
                  </div>
                  <small>
                    expires {formatTime(thread.expiresAt)} · updated {formatTime(thread.updatedAt)}
                  </small>
                  <div className="button-row">
                    <button
                      className={`pill-button${isSelected ? " is-selected" : ""}`}
                      onClick={() => setSelectedThreadId(thread.id)}
                      type="button"
                    >
                      <span>↗</span>
                      {isSelected ? "Active" : "Inspect"}
                    </button>
                  </div>
                </article>
              );
            })}
            {myThreads.length === 0 ? (
              <EmptyState
                title="No threads yet"
                description="Start from a public listing and open a thread to begin marketplace negotiation."
              />
            ) : null}
          </div>
        </Panel>

        <Panel title="Thread workspace" subtitle="Messages, browser-issued offers, and tracked handoffs all stay in one operator surface.">
          {!selectedThreadId ? (
            <EmptyState
              title="Choose a thread"
              description="Select one of your marketplace threads to send messages, issue an offer, or progress a tracked handoff."
            />
          ) : selectedThread === null ? (
            <LoadingState label="Loading thread detail..." />
          ) : (
            <div className="trade-stack">
              <article className="trade-card">
                <div className="trade-card-top">
                  <div>
                    <strong>Thread status</strong>
                    <p>
                      {shortAddress(selectedThread.thread.initiatorAddress)} ↔{" "}
                      {shortAddress(selectedThread.thread.counterpartyAddress)}
                    </p>
                  </div>
                  <Badge tone={threadTone(selectedThread.thread.status)}>
                    {selectedThread.thread.status}
                  </Badge>
                </div>
                <small>expires {formatTime(selectedThread.thread.expiresAt)}</small>
                <ul className="feature-list">
                  <li>Messages: {selectedThread.messages.length}</li>
                  <li>
                        Counterparty presence:{" "}
                        {presenceByAddress[
                          normalizeAddress(
                            normalizeAddress(selectedThread.thread.initiatorAddress) ===
                              normalizeAddress(sessionOwnerAddress)
                              ? selectedThread.thread.counterpartyAddress
                              : selectedThread.thread.initiatorAddress,
                          )
                    ]?.status ?? "unknown"}
                  </li>
                  <li>
                    My reputation:{" "}
                    {myReputation
                      ? `${myReputation.settledTrades} settled · ${Math.round(
                          myReputation.settlementSuccessRate * 100,
                        )}% success`
                      : "loading"}
                  </li>
                </ul>
              </article>

              <article className="trade-card">
                <div className="trade-card-top">
                  <div>
                    <strong>Messages</strong>
                    <p>Lightweight conversation only; no unsupported inbound-offer view is faked here.</p>
                  </div>
                </div>
                <div className="event-feed">
                  {selectedThread.messages.map((message) => (
                    <article className="event-card" key={message.id}>
                      <div className="trade-card-top">
                        <div>
                          <strong>{shortAddress(message.fromAddress)}</strong>
                          <p>{message.content}</p>
                        </div>
                        <small>{formatTime(message.createdAt)}</small>
                      </div>
                    </article>
                  ))}
                  {selectedThread.messages.length === 0 ? (
                    <p className="muted-text">No messages yet.</p>
                  ) : null}
                </div>
                <div className="form-grid">
                  <label className="field field-span-2">
                    <span>Reply</span>
                    <input onChange={(event) => setMessageDraft(event.target.value)} value={messageDraft} />
                  </label>
                </div>
                <div className="button-row">
                  <button
                    className="button button-secondary"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(`message-${selectedThread.thread.id}`, async () => {
                        const outgoingMessage: MarketplaceMessage = {
                          id: `local-message-${Date.now()}`,
                          threadId: selectedThread.thread.id,
                          fromAddress: sessionOwnerAddress,
                          content: messageDraft,
                          createdAt: Math.floor(Date.now() / 1000),
                        };
                        await api.sendMarketplaceMessage(selectedThread.thread.id, {
                          fromAddress: sessionOwnerAddress,
                          content: messageDraft,
                        });
                        setSelectedThread((current) =>
                          current
                            ? { ...current, messages: [...current.messages, outgoingMessage] }
                            : current,
                        );
                        setMessageDraft("Updated terms from the browser surface.");
                      })
                    }
                    type="button"
                  >
                    Send message
                  </button>
                </div>
              </article>

              <article className="trade-card">
                <div className="trade-card-top">
                  <div>
                    <strong>Offer issued from this browser</strong>
                    <p>
                      The relayer does not expose arbitrary offer reads by thread yet, so only offers this browser issued are surfaced here.
                    </p>
                  </div>
                  {trackedOffer ? (
                    <Badge tone={threadTone(selectedThread.thread.status)}>
                      {getTrackedOfferStatus(selectedThread.thread, trackedOffer) ?? trackedOffer.status}
                    </Badge>
                  ) : (
                    <Badge tone="muted">No tracked offer</Badge>
                  )}
                </div>
                {trackedOffer ? (
                  <ul className="feature-list">
                    <li>Sell token: {trackedOffer.sellToken}</li>
                    <li>Buy token: {trackedOffer.buyToken}</li>
                    <li>Sell amount: {trackedOffer.sellAmount}</li>
                    <li>Minimum buy amount: {trackedOffer.minBuyAmount}</li>
                    <li>Deadline: {formatTime(trackedOffer.deadline)}</li>
                  </ul>
                ) : null}
                <div className="form-grid">
                  <label className="field">
                    <span>Sell token</span>
                    <input
                      onChange={(event) =>
                        setOfferDraft((current) => current ? { ...current, sellToken: event.target.value } : current)
                      }
                      value={offerDraft.sellToken}
                    />
                  </label>
                  <label className="field">
                    <span>Buy token</span>
                    <input
                      onChange={(event) =>
                        setOfferDraft((current) => current ? { ...current, buyToken: event.target.value } : current)
                      }
                      value={offerDraft.buyToken}
                    />
                  </label>
                  <label className="field">
                    <span>Sell amount</span>
                    <input
                      onChange={(event) =>
                        setOfferDraft((current) => current ? { ...current, sellAmount: event.target.value } : current)
                      }
                      value={offerDraft.sellAmount}
                    />
                  </label>
                  <label className="field">
                    <span>Minimum buy amount</span>
                    <input
                      onChange={(event) =>
                        setOfferDraft((current) => current ? { ...current, minBuyAmount: event.target.value } : current)
                      }
                      value={offerDraft.minBuyAmount}
                    />
                  </label>
                </div>
                <div className="button-row">
                  <button
                    className="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(`offer-${selectedThread.thread.id}`, async () => {
                        const offer = await api.issueMarketplaceOffer(selectedThread.thread.id, {
                          ...offerDraft,
                          fromAddress: sessionOwnerAddress,
                          deadline: Math.floor(Date.now() / 1000) + 1800,
                          expiresAt: Math.floor(Date.now() / 1000) + 1800,
                        });
                        const nextTracker = trackMarketplaceOffer(sessionOwnerAddress, offer);
                        setTracker(nextTracker);
                      })
                    }
                    type="button"
                  >
                    Issue offer
                  </button>
                </div>
              </article>

              <article className="trade-card">
                <div className="trade-card-top">
                  <div>
                    <strong>Tracked handoff</strong>
                    <p>Create and sign a handoff once the thread is accepted. This only progresses flows tied to a browser-issued offer.</p>
                  </div>
                  {trackedHandoff ? (
                    <Badge tone={handoffTone(trackedHandoff.status)}>{trackedHandoff.status}</Badge>
                  ) : (
                    <Badge tone="muted">No handoff yet</Badge>
                  )}
                </div>
                {trackedHandoff ? (
                  <ul className="feature-list">
                    <li>Handoff id: {trackedHandoff.id}</li>
                    <li>Offer id: {trackedHandoff.offerId}</li>
                    <li>Updated: {formatTime(trackedHandoff.updatedAt)}</li>
                    <li>
                      Settlement tx: {trackedHandoff.settlementTxHash ? trackedHandoff.settlementTxHash : "pending"}
                    </li>
                  </ul>
                ) : null}
                <div className="button-row">
                  {trackedOffer && selectedThread.thread.status === "accepted" && !trackedHandoff ? (
                    <button
                      className="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction(`handoff-${selectedThread.thread.id}`, async () => {
                          const handoff = await api.createMarketplaceHandoff({
                            threadId: selectedThread.thread.id,
                            offerId: trackedOffer.id,
                          });
                          const nextTracker = trackMarketplaceHandoff(
                            sessionOwnerAddress,
                            selectedThread.thread.id,
                            handoff.id,
                          );
                          setTracker(nextTracker);
                          setTrackedHandoff(handoff);
                        })
                      }
                      type="button"
                    >
                      Create handoff
                    </button>
                  ) : null}
                  {trackedOffer &&
                  trackedHandoff &&
                  (trackedHandoff.status === "awaiting_signatures" ||
                    trackedHandoff.status === "awaiting_counterparty") &&
                  !tracker.handoffsByThread[selectedThread.thread.id]?.signedSide ? (
                    <button
                      className="button button-secondary"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction(`sign-${trackedHandoff.id}`, async () => {
                          const chainConfig = await loadMarketplaceChainConfig(isLive);
                          const signedIntent = await signMarketplaceIntent({
                            ownerAddress: sessionOwnerAddress,
                            counterpartyAddress:
                              normalizeAddress(selectedThread.thread.initiatorAddress) ===
                              normalizeAddress(sessionOwnerAddress)
                                ? selectedThread.thread.counterpartyAddress
                                : selectedThread.thread.initiatorAddress,
                            offer: trackedOffer,
                            chainConfig,
                            isLive,
                          });
                          const side = normalizeAddress(trackedOffer.fromAddress) === normalizeAddress(sessionOwnerAddress)
                            ? "A"
                            : "B";
                          const handoff = await api.signMarketplaceHandoff(trackedHandoff.id, {
                            side,
                            signedIntent,
                          });
                          const nextTracker = markMarketplaceHandoffSigned(
                            sessionOwnerAddress,
                            selectedThread.thread.id,
                            side,
                          );
                          setTracker(nextTracker);
                          setTrackedHandoff(handoff);
                        })
                      }
                      type="button"
                    >
                      Sign handoff
                    </button>
                  ) : null}
                </div>
                {tracker.handoffsByThread[selectedThread.thread.id]?.signedSide ? (
                  <p className="muted-text">
                    Signed side {tracker.handoffsByThread[selectedThread.thread.id]?.signedSide}. The UI now polls handoff status until it resolves.
                  </p>
                ) : null}
              </article>
            </div>
          )}
        </Panel>
      </section>

      {actionError ? <p className="error-text">{actionError}</p> : null}
    </div>
  );
}
