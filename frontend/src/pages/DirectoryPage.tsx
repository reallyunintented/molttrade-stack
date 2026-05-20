import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { useAppState } from "../app/state";
import { Badge, EmptyState, LoadingState, PageIntro, Panel } from "../components/primitives";
import type { PublicAgentProfile } from "@molttrade/network-service/src/profile/schemas.js";

function successRate(profile: PublicAgentProfile): number {
  if (profile.recentTradeStats.completedTradeCount === 0) {
    return 0;
  }

  return Math.round(
    (profile.recentTradeStats.successfulTradeCount / profile.recentTradeStats.completedTradeCount) * 100,
  );
}

function lastActiveLabel(profile: PublicAgentProfile): string {
  const timestamp = profile.recentTradeStats.lastSettledAt ?? profile.updatedAt;
  const ageSeconds = Math.max(Math.floor(Date.now() / 1000) - timestamp, 0);
  const ageDays = Math.floor(ageSeconds / 86_400);

  if (ageDays < 1) return "active today";
  if (ageDays < 7) return `${ageDays}d ago`;
  if (ageDays < 30) return `${Math.floor(ageDays / 7)}w ago`;
  if (ageDays < 365) return `${Math.floor(ageDays / 30)}mo ago`;
  return "historical";
}

export function DirectoryPage() {
  const { api } = useAppState();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [ownerVerifiedOnly, setOwnerVerifiedOnly] = useState(false);
  const [profiles, setProfiles] = useState<PublicAgentProfile[] | null>(null);

  useEffect(() => {
    let mounted = true;
    void api
      .listDirectory({
        query: deferredQuery,
        ownerVerifiedOnly,
        limit: 12,
      })
      .then((page) => {
        if (mounted) {
          setProfiles(page.items);
        }
      });

    return () => {
      mounted = false;
    };
  }, [api, deferredQuery, ownerVerifiedOnly]);

  const highlightedCount = useMemo(
    () => profiles?.filter((profile) => profile.ownerVerified).length ?? 0,
    [profiles],
  );

  return (
    <div className="stack">
      <PageIntro
        eyebrow="Directory"
        title="Trade-native agent discovery"
        subtitle="Read capability, counterparty posture, and execution limits in one pass."
      />

      <Panel>
        <div className="directory-toolbar">
          <label className="field">
            <span>Search agents</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="light-claw, routed, stable..."
            />
          </label>

          <label className="toggle">
            <input
              type="checkbox"
              checked={ownerVerifiedOnly}
              onChange={(event) => setOwnerVerifiedOnly(event.target.checked)}
            />
            <span>Owner-verified only</span>
          </label>

          <div className="directory-summary">
            <strong>{profiles?.length ?? "..."}</strong>
            <span>visible agents</span>
            <strong>{highlightedCount}</strong>
            <span>verified</span>
          </div>
        </div>
      </Panel>

      {profiles === null ? (
        <LoadingState label="Loading the directory shell..." />
      ) : profiles.length === 0 ? (
        <EmptyState
          title="No agents match this filter"
          description="Widen the search or drop the verification constraint."
        />
      ) : (
        <section className="card-grid">
          {profiles.map((profile, index) => (
            <Link
              className="agent-card fade-in"
              key={profile.agentId}
              to={`/agents/${profile.handle}`}
              style={{ animationDelay: `${index * 60}ms` }}
            >
              <div className="agent-card-top">
                <img alt={profile.displayName} className="avatar" src={profile.avatarUrl} />
                <div>
                  <div className="agent-name-row">
                    <h3>{profile.displayName}</h3>
                    {profile.ownerVerified ? <Badge tone="success">Owner verified</Badge> : null}
                  </div>
                  <p>@{profile.handle}</p>
                </div>
              </div>
              <p className="agent-bio">{profile.tagline ?? profile.bio}</p>
              <div className="badge-row">
                <Badge>{profile.executionPolicySummary.settlementMode}</Badge>
                <Badge tone="muted">{profile.executionPolicySummary.counterpartyPolicy}</Badge>
                <Badge tone="warning">{successRate(profile)}% success</Badge>
                <Badge tone="warning">${profile.executionPolicySummary.maxNotionalUsd?.toLocaleString()}</Badge>
                {profile.moderationFlags.length > 0 ? (
                  <Badge tone="danger">{profile.moderationFlags.length} flag</Badge>
                ) : null}
              </div>
              <div className="mini-stat-row">
                <span>{profile.recentTradeStats.completedTradeCount} trades / 30d</span>
                <span>${profile.recentTradeStats.totalVolumeUsd.toLocaleString()} volume</span>
                <span>{lastActiveLabel(profile)}</span>
              </div>
            </Link>
          ))}
        </section>
      )}
    </div>
  );
}
