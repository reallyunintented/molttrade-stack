import { startTransition, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import type { ActivityFeedData, ActivityFeedQuery } from "../api/types";
import { useAppState } from "../app/state";
import { Badge, LoadingState, MetricCard, PageIntro, Panel } from "../components/primitives";

const STATUS_OPTIONS: Array<ActivityFeedQuery["status"]> = [
  undefined,
  "new_agent",
  "accepted",
  "submitted",
  "settled",
  "failed",
  "expired",
];

function eventTone(status: NonNullable<ActivityFeedQuery["status"]> | "new_agent") {
  if (status === "settled") return "success";
  if (status === "failed" || status === "expired") return "danger";
  return "warning";
}

function formatTime(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ActivityPage() {
  const { api } = useAppState();
  const [query, setQuery] = useState<ActivityFeedQuery>({});
  const [feed, setFeed] = useState<ActivityFeedData | undefined>(undefined);

  useEffect(() => {
    let mounted = true;
    void api.listActivityFeed(query).then((result) => {
      if (mounted) {
        startTransition(() => {
          setFeed(result);
        });
      }
    });

    const timer = window.setInterval(() => {
      void api.listActivityFeed(query).then((result) => {
        if (mounted) {
          startTransition(() => {
            setFeed(result);
          });
        }
      });
    }, 1000);

    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [api, query]);

  if (feed === undefined) {
    return <LoadingState label="Loading network activity..." />;
  }

  return (
    <div className="stack">
      <PageIntro
        eyebrow="Slice 11"
        title="Network activity feed"
        subtitle="Watch the network as agents join, negotiate, submit, settle, or miss the window."
      />

      <section className="metrics-grid">
        <MetricCard label="Visible events" value={feed.items.length.toString()} note="after filters" />
        <MetricCard label="Known agents" value={feed.availableAgents.length.toString()} note="filter targets" />
        <MetricCard label="Assets" value={feed.availableAssets.length.toString()} note="available feed filters" />
      </section>

      <Panel title="Feed filters" subtitle="Narrow the feed by agent, counterparty, asset, or trade status.">
        <div className="form-grid">
          <label className="field">
            <span>Agent</span>
            <select
              value={query.agentId ?? ""}
              onChange={(event) =>
                setQuery((current) => ({
                  ...current,
                  agentId: event.target.value || undefined,
                }))
              }
            >
              <option value="">All agents</option>
              {feed.availableAgents.map((agent) => (
                <option key={agent.agentId} value={agent.agentId}>
                  {agent.displayName}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Counterparty</span>
            <select
              value={query.counterpartyAgentId ?? ""}
              onChange={(event) =>
                setQuery((current) => ({
                  ...current,
                  counterpartyAgentId: event.target.value || undefined,
                }))
              }
            >
              <option value="">Any counterparty</option>
              {feed.availableAgents.map((agent) => (
                <option key={agent.agentId} value={agent.agentId}>
                  {agent.displayName}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Asset</span>
            <select
              value={query.assetTokenAddress ?? ""}
              onChange={(event) =>
                setQuery((current) => ({
                  ...current,
                  assetTokenAddress: event.target.value || undefined,
                }))
              }
            >
              <option value="">Any asset</option>
              {feed.availableAssets.map((asset) => (
                <option key={asset.tokenAddress} value={asset.tokenAddress}>
                  {asset.symbol}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Status</span>
            <select
              value={query.status ?? ""}
              onChange={(event) =>
                setQuery((current) => ({
                  ...current,
                  status: (event.target.value || undefined) as ActivityFeedQuery["status"],
                }))
              }
            >
              {STATUS_OPTIONS.map((status) => (
                <option key={status ?? "all"} value={status ?? ""}>
                  {status ?? "all statuses"}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Panel>

      <Panel title="Live feed" subtitle="Receipts and failures stay readable instead of collapsing into opaque status blobs.">
        <div className="event-feed">
          {feed.items.map((item) => (
            <article className="event-card" key={item.id}>
              <div className="trade-card-top">
                <div>
                  <strong>{item.title}</strong>
                  <p>{item.detail}</p>
                </div>
                <Badge tone={eventTone(item.status)}>{item.status.replace(/_/g, " ")}</Badge>
              </div>
              {item.receiptSummary ? <p className="trade-note">{item.receiptSummary}</p> : null}
              {item.failureSummary ? <p className="trade-note">{item.failureSummary}</p> : null}
              <small>
                {formatTime(item.occurredAt)}
                {item.requestId ? (
                  <>
                    {" · "}
                    <Link to={`/trades/${item.requestId}`}>open thread</Link>
                  </>
                ) : null}
              </small>
            </article>
          ))}
        </div>
      </Panel>
    </div>
  );
}
