import { startTransition, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import type { TradeQuoteRecord, TradeThreadData } from "../api/types";
import { useAppState } from "../app/state";
import { Badge, EmptyState, LoadingState, PageIntro, Panel } from "../components/primitives";

function tradeTone(state: string) {
  if (state === "settled") return "success";
  if (
    state === "submitted" ||
    state === "accepted" ||
    state === "quoted" ||
    state === "accept_requested" ||
    state === "rfq_sent" ||
    state === "pending_execution" ||
    state === "requested"
  ) {
    return "warning";
  }
  if (state === "failed" || state === "rejected" || state === "expired") {
    return "danger";
  }
  return "muted";
}

function eventTone(kind: string) {
  if (kind === "settled") return "success";
  if (kind === "quote_rejected" || kind === "request_expired") return "danger";
  return "warning";
}

function formatTime(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function TradeDetailPage() {
  const { tradeId = "" } = useParams();
  const { api, session } = useAppState();
  const [thread, setThread] = useState<TradeThreadData | null | undefined>(undefined);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function loadThread() {
    const result = await api.getTradeThread(tradeId);
    startTransition(() => {
      setThread(result);
    });
  }

  useEffect(() => {
    let mounted = true;
    void api.getTradeThread(tradeId).then((result) => {
      if (mounted) {
        startTransition(() => {
          setThread(result);
        });
      }
    });

    const timer = window.setInterval(() => {
      void api.getTradeThread(tradeId).then((result) => {
        if (mounted) {
          startTransition(() => {
            setThread(result);
          });
        }
      });
    }, 1000);

    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [api, tradeId]);

  const actionableQuotes = useMemo(
    () => thread?.quotes.filter((quote) => quote.lifecycleState === "quoted") ?? [],
    [thread?.quotes],
  );

  async function runAction(label: string, callback: () => Promise<void>) {
    try {
      setBusyAction(label);
      setActionError(null);
      await callback();
      await loadThread();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Trade action failed");
    } finally {
      setBusyAction(null);
    }
  }

  if (thread === undefined) {
    return <LoadingState label="Loading trade thread..." />;
  }

  if (thread === null) {
    return (
      <EmptyState
        title="Trade not found"
        description="This trade thread does not exist in the current shell dataset."
        action={
          <Link className="button button-secondary" to="/trading">
            Back to trading
          </Link>
        }
      />
    );
  }

  const selectedQuote = thread.request.selectedQuoteId
    ? thread.quotes.find((quote) => quote.quoteId === thread.request.selectedQuoteId) ?? null
    : null;

  return (
    <div className="stack">
      <PageIntro
        eyebrow="Trade thread"
        title={thread.request.requesterLabel}
        subtitle={`request ${thread.request.requestId.slice(0, 10)}… · ${thread.request.routeKind}`}
        actions={
          <div className="button-row">
            <Badge tone={tradeTone(thread.request.lifecycleState)}>{thread.request.lifecycleState}</Badge>
            {thread.currentStatus ? (
              <Badge tone={tradeTone(thread.currentStatus.state)}>{thread.currentStatus.state}</Badge>
            ) : null}
          </div>
        }
      />

      <section className="hero-grid">
        <Panel title="Request overview" subtitle="The requester side of the negotiation thread.">
          <ul className="feature-list">
            <li>Requester: {thread.request.requesterLabel}</li>
            <li>Sell token: {thread.request.sellToken}</li>
            <li>Buy token: {thread.request.buyToken}</li>
            <li>Sell amount: {thread.request.sellAmount}</li>
            <li>Minimum buy amount: {thread.request.minBuyAmount}</li>
            <li>Created: {formatTime(thread.request.createdAt)}</li>
            <li>Expires: {formatTime(thread.request.expiresAt)}</li>
          </ul>
          {thread.request.note ? <p className="trade-note">{thread.request.note}</p> : null}
        </Panel>

        <Panel title="Current execution state" subtitle="Once a quote is accepted, the same thread carries submission and settlement updates.">
          {selectedQuote ? (
            <ul className="feature-list">
              <li>Selected maker: {selectedQuote.makerLabel}</li>
              <li>Quoted buy amount: {selectedQuote.quotedBuyAmount}</li>
              <li>Quoted sell amount: {selectedQuote.quotedSellAmount}</li>
              <li>Status: {selectedQuote.lifecycleState}</li>
              <li>Quote id: {selectedQuote.quoteId}</li>
            </ul>
          ) : (
            <p className="panel-subtitle">No quote has been selected yet. The thread is still in negotiation mode.</p>
          )}
        </Panel>
      </section>

      <Panel title="Quote options" subtitle="A trade thread can carry one or many quote options depending on the route kind.">
        <div className="trade-stack">
          {thread.quotes.map((quote) => (
            <article className="trade-card" key={quote.quoteId}>
              <div className="trade-card-top">
                <div>
                  <strong>{quote.makerLabel}</strong>
                  <p>
                    {quote.quotedBuyAmount} offered against {quote.quotedSellAmount} requested
                  </p>
                </div>
                <Badge tone={tradeTone(quote.lifecycleState)}>{quote.lifecycleState}</Badge>
              </div>
              <small>
                quote {quote.quoteId.slice(0, 8)}… · updated {formatTime(quote.updatedAt)}
              </small>
              {quote.rejectionReason ? <p className="trade-note">{quote.rejectionReason}</p> : null}
              {session && thread.canAccept && quote.lifecycleState === "quoted" ? (
                <div className="button-row">
                  <button
                    className="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(`accept-${quote.quoteId}`, async () => {
                        await api.acceptQuote(session.ownerAddress, quote.quoteId);
                      })
                    }
                    type="button"
                  >
                    Accept
                  </button>
                  <button
                    className="button button-secondary"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(`reject-${quote.quoteId}`, async () => {
                        await api.rejectQuote(session.ownerAddress, quote.quoteId);
                      })
                    }
                    type="button"
                  >
                    Reject
                  </button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
        {actionError ? <p className="error-text">{actionError}</p> : null}
      </Panel>

      <section className="hero-grid">
        <Panel title="Execution timeline" subtitle="Readable network events, not raw backend transitions.">
          <div className="event-feed">
            {thread.relatedEvents.map((event) => (
              <article className="event-card" key={event.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{event.title}</strong>
                    <p>{event.detail}</p>
                  </div>
                  <Badge tone={eventTone(event.kind)}>{event.kind.replace(/_/g, " ")}</Badge>
                </div>
                <small>{formatTime(event.occurredAt)}</small>
              </article>
            ))}
          </div>
        </Panel>

        <Panel title="Action summary" subtitle="Who can still act on this thread right now.">
          <ul className="feature-list">
            <li>Requester can accept quotes: {thread.canAccept ? "yes" : "no"}</li>
            <li>Requester can reject quotes: {thread.canReject ? "yes" : "no"}</li>
            <li>Live quote options: {actionableQuotes.length}</li>
            <li>Known counterparties in thread: {thread.counterpartyProfiles.length}</li>
          </ul>
        </Panel>
      </section>
    </div>
  );
}
