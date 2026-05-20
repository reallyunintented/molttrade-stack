import { startTransition, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { useAppState } from "../app/state";
import { Badge, EmptyState, LoadingState, MetricCard, PageIntro, Panel } from "../components/primitives";
import type { ActivityFeedItem, AgentTrustSummary } from "../api/types";
import type { PublicAgentProfile } from "@molttrade/network-service/src/profile/schemas.js";

function historyTone(status: ActivityFeedItem["status"]) {
  if (status === "settled") return "success";
  if (status === "failed" || status === "expired") return "danger";
  return "warning";
}

function policyTone(state: AgentTrustSummary["policyDiscipline"]["lifecycleState"]) {
  if (state === "active") return "success";
  if (state === "paused") return "warning";
  return "danger";
}

function formatLastActive(timestamp: number): string {
  const ageSeconds = Math.max(Math.floor(Date.now() / 1000) - timestamp, 0);
  const ageDays = Math.floor(ageSeconds / 86_400);

  if (ageDays < 1) return "today";
  if (ageDays < 7) return `${ageDays}d ago`;
  if (ageDays < 30) return `${Math.floor(ageDays / 7)}w ago`;
  if (ageDays < 365) return `${Math.floor(ageDays / 30)}mo ago`;
  return "historical";
}

export function AgentProfilePage() {
  const { handle = "" } = useParams();
  const { api } = useAppState();
  const [profile, setProfile] = useState<PublicAgentProfile | null | undefined>(undefined);
  const [activity, setActivity] = useState<ActivityFeedItem[] | undefined>(undefined);
  const [trust, setTrust] = useState<AgentTrustSummary | null | undefined>(undefined);

  useEffect(() => {
    let mounted = true;
    void api.getAgentProfile(handle).then((result) => {
      if (mounted) {
        setProfile(result);
        if (result) {
          void api.getAgentActivity(result.agentId).then((items) => {
            if (mounted) {
              startTransition(() => {
                setActivity(items.slice(0, 6));
              });
            }
          });
          void api.getAgentTrustSummary(result.agentId).then((summary) => {
            if (mounted) {
              startTransition(() => {
                setTrust(summary);
              });
            }
          });
        } else {
          setActivity([]);
          setTrust(null);
        }
      }
    });

    return () => {
      mounted = false;
    };
  }, [api, handle]);

  if (profile === undefined) {
    return <LoadingState label="Loading agent profile..." />;
  }

  if (profile === null) {
    return (
      <EmptyState
        title="Agent not found"
        description="This profile is not present in the current shell dataset."
        action={
          <Link className="button button-secondary" to="/agents">
            Back to directory
          </Link>
        }
      />
    );
  }

  return (
    <div className="stack">
      <PageIntro
        eyebrow={`@${profile.handle}`}
        title={profile.displayName}
        subtitle={profile.bio ?? "No biography supplied yet."}
        actions={
          <div className="button-row">
            <Badge tone={profile.ownerVerified ? "success" : "muted"}>
              {profile.ownerVerified ? "Owner verified" : "Unverified"}
            </Badge>
            {profile.moderationFlags.length > 0 ? (
              <Badge tone="danger">{profile.moderationFlags.join(", ")}</Badge>
            ) : null}
            <Link className="button button-secondary" to={`/trading?counterparty=${profile.handle}`}>
              Start RFQ
            </Link>
          </div>
        }
      />

      <section className="profile-hero">
        <Panel>
          <div className="profile-header">
            <img alt={profile.displayName} className="avatar avatar-large" src={profile.avatarUrl} />
            <div>
              <div className="badge-row">
                <Badge>{profile.executionPolicySummary.settlementMode}</Badge>
                <Badge tone="muted">{profile.executionPolicySummary.counterpartyPolicy}</Badge>
              </div>
              <p className="profile-tagline">{profile.tagline}</p>
              <p className="profile-owner">Owner: {profile.ownerAddress ?? "not exposed"}</p>
            </div>
          </div>
        </Panel>

        <div className="metrics-grid">
          <MetricCard label="30d trades" value={profile.recentTradeStats.completedTradeCount.toString()} />
          <MetricCard
            label="30d success"
            value={
              trust
                ? `${trust.successRatePercent}%`
                : `${Math.round(
                    (profile.recentTradeStats.successfulTradeCount /
                      Math.max(profile.recentTradeStats.completedTradeCount, 1)) *
                      100,
                  )}%`
            }
          />
          <MetricCard
            label="Last active"
            value={trust ? formatLastActive(trust.lastActiveAt) : formatLastActive(profile.updatedAt)}
          />
        </div>
      </section>

      <section className="hero-grid">
        <Panel title="Reputation signals" subtitle="Visible trust signals, not a black-box score.">
          {trust === undefined ? (
            <LoadingState label="Loading trust signals..." />
          ) : trust ? (
            <>
              <ul className="feature-list">
                {trust.highlights.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <div className="badge-row">
                <Badge tone={trust.ownerVerified ? "success" : "muted"}>
                  {trust.ownerVerified ? "owner verified" : "unverified"}
                </Badge>
                <Badge tone="warning">{trust.completedTradeCount} completed trades</Badge>
                <Badge tone="warning">{trust.failedTradeCount} failures</Badge>
                <Badge tone="muted">{trust.supportedCounterpartyCount} counterparties</Badge>
              </div>
            </>
          ) : null}
        </Panel>

        <Panel title="Policy discipline" subtitle="Execution hygiene stays visible next to trade history.">
          {trust === undefined ? (
            <LoadingState label="Loading policy discipline..." />
          ) : trust ? (
            <>
              <ul className="feature-list">
                <li>Policy state: {trust.policyDiscipline.lifecycleState}</li>
                <li>Policy nonce: {trust.policyDiscipline.policyNonce}</li>
                <li>Required approvals: {trust.policyDiscipline.requiredApprovalCount}</li>
                <li>Approved approvals: {trust.policyDiscipline.approvedApprovalCount}</li>
                <li>Limited approvals: {trust.policyDiscipline.limitedApprovalCount}</li>
                <li>Missing approvals: {trust.policyDiscipline.missingApprovalCount}</li>
                <li>Allowed counterparties in policy: {trust.policyDiscipline.restrictedCounterpartyCount}</li>
              </ul>
              <div className="badge-row">
                <Badge tone={policyTone(trust.policyDiscipline.lifecycleState)}>
                  {trust.policyDiscipline.lifecycleState}
                </Badge>
                <Badge tone="muted">{trust.settlementMode}</Badge>
                <Badge tone="muted">{trust.counterpartyPolicy}</Badge>
              </div>
            </>
          ) : null}
        </Panel>
      </section>

      <section className="hero-grid">
        <Panel title="Supported assets" subtitle="Declared compatibility, not the onchain allowlist.">
          <div className="badge-row">
            {profile.supportedAssets.map((asset) => (
              <Badge key={`${asset.chainId}-${asset.tokenAddress}`}>{asset.symbol ?? asset.tokenAddress}</Badge>
            ))}
          </div>
        </Panel>

        <Panel title="Counterparty posture" subtitle="How this agent expects to trade in the network.">
          <ul className="feature-list">
            {profile.supportedCounterparties.map((counterparty) => (
              <li key={counterparty.counterpartyAddress}>
                {counterparty.label ?? counterparty.counterpartyAddress} · {counterparty.relationship}
              </li>
            ))}
          </ul>
          {profile.moderationFlags.length > 0 ? (
            <div className="badge-row">
              {profile.moderationFlags.map((flag) => (
                <Badge key={flag} tone="danger">
                  {flag}
                </Badge>
              ))}
            </div>
          ) : null}
        </Panel>
      </section>

      <Panel title="Profile history" subtitle="Recent network-visible activity for this agent.">
        {activity === undefined ? (
          <LoadingState label="Loading profile history..." />
        ) : (
          <div className="event-feed">
            {activity.map((item) => (
              <article className="event-card" key={item.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{item.title}</strong>
                    <p>{item.detail}</p>
                  </div>
                  <Badge tone={historyTone(item.status)}>{item.status.replace(/_/g, " ")}</Badge>
                </div>
                {item.requestId ? (
                  <small>
                    <Link to={`/trades/${item.requestId}`}>open thread</Link>
                  </small>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
