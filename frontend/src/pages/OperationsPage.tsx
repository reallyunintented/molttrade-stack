import { startTransition, useEffect, useMemo, useState } from "react";

import type { OperationsDashboardData, RateLimitKey } from "../api/types";
import { useAppState } from "../app/state";
import { Badge, LoadingState, MetricCard, PageIntro, Panel } from "../components/primitives";

function alertTone(severity: "warning" | "critical", state: "open" | "acknowledged") {
  if (state === "acknowledged") return "muted";
  return severity === "critical" ? "danger" : "warning";
}

function logTone(level: "info" | "warning" | "error") {
  if (level === "error") return "danger";
  if (level === "warning") return "warning";
  return "muted";
}

function formatTime(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function OperationsPage() {
  const { api } = useAppState();
  const [dashboard, setDashboard] = useState<OperationsDashboardData | undefined>(undefined);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [killSwitchReason, setKillSwitchReason] = useState("");
  const [rateLimitInputs, setRateLimitInputs] = useState<Record<RateLimitKey, string>>({
    rfq_requests: "12",
    quote_responses: "20",
  });
  const [moderationNotes, setModerationNotes] = useState<Record<string, string>>({});

  async function loadDashboard() {
    const result = await api.getOperationsDashboard();
    startTransition(() => {
      setDashboard(result);
    });
  }

  useEffect(() => {
    let mounted = true;
    void api.getOperationsDashboard().then((result) => {
      if (mounted) {
        startTransition(() => {
          setDashboard(result);
          setRateLimitInputs({
            rfq_requests:
              result.rateLimits.find((rule) => rule.key === "rfq_requests")?.limit.toString() ?? "12",
            quote_responses:
              result.rateLimits.find((rule) => rule.key === "quote_responses")?.limit.toString() ?? "20",
          });
        });
      }
    });

    const timer = window.setInterval(() => {
      void api.getOperationsDashboard().then((result) => {
        if (mounted) {
          startTransition(() => {
            setDashboard(result);
          });
        }
      });
    }, 1500);

    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [api]);

  const killSwitchActive = useMemo(() => {
    if (!dashboard) {
      return false;
    }

    return (
      !dashboard.killSwitch.rfqIngressEnabled ||
      !dashboard.killSwitch.quoteResponsesEnabled ||
      !dashboard.killSwitch.settlementEnabled
    );
  }, [dashboard]);

  async function runAction(label: string, callback: () => Promise<void>) {
    try {
      setBusyAction(label);
      setActionError(null);
      await callback();
      await loadDashboard();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Operations action failed");
    } finally {
      setBusyAction(null);
    }
  }

  if (dashboard === undefined) {
    return <LoadingState label="Loading operations dashboard..." />;
  }

  return (
    <div className="stack">
      <PageIntro
        eyebrow="Slice 13"
        title="Operational safety and observability"
        subtitle="Alpha operations need metrics, alerts, kill switches, moderation tooling, and readable logs before they need fancy scale."
        actions={
          <div className="button-row">
            <Badge tone={killSwitchActive ? "danger" : "success"}>
              {killSwitchActive ? "kill switch active" : "trading enabled"}
            </Badge>
            <Badge tone={dashboard.metrics.activeAlertCount > 0 ? "warning" : "muted"}>
              {dashboard.metrics.activeAlertCount} open alerts
            </Badge>
          </div>
        }
      />

      <section className="metrics-grid">
        <MetricCard label="Queue depth" value={dashboard.metrics.queueDepth.toString()} note="accepted or submitted trades" />
        <MetricCard label="Quote latency p50" value={`${dashboard.metrics.quoteLatencyP50Ms}ms`} note="request to first quote" />
        <MetricCard label="Submission latency p50" value={`${dashboard.metrics.submissionLatencyP50Ms}ms`} note="accept to broadcast" />
      </section>

      <section className="metrics-grid">
        <MetricCard label="Auth failures" value={dashboard.metrics.authFailureCount.toString()} />
        <MetricCard label="Settlement successes" value={dashboard.metrics.settlementSuccessCount.toString()} />
        <MetricCard label="Settlement failures" value={dashboard.metrics.settlementFailureCount.toString()} />
      </section>

      <section className="hero-grid">
        <Panel title="Alerts" subtitle="Acknowledging an alert records operator intent, but does not hide the underlying condition.">
          <div className="event-feed">
            {dashboard.alerts.map((alert) => (
              <article className="event-card" key={alert.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{alert.title}</strong>
                    <p>{alert.detail}</p>
                  </div>
                  <Badge tone={alertTone(alert.severity, alert.state)}>{alert.state}</Badge>
                </div>
                <small>
                  {alert.metricKey} · observed {alert.observedValue} · threshold {alert.threshold}
                </small>
                <div className="button-row">
                  <button
                    className="button button-secondary"
                    disabled={busyAction !== null || alert.state === "acknowledged"}
                    onClick={() =>
                      void runAction(`ack-${alert.id}`, async () => {
                        await api.acknowledgeAlert(alert.id);
                      })
                    }
                    type="button"
                  >
                    Acknowledge
                  </button>
                </div>
              </article>
            ))}
          </div>
        </Panel>

        <Panel title="Kill switches" subtitle="Disable ingress, quote responses, or settlement independently when things look wrong.">
          <div className="feature-list">
            <div className="toggle-row">
              <span>RFQ ingress</span>
              <button
                className={`button ${dashboard.killSwitch.rfqIngressEnabled ? "button-secondary" : "button-danger"}`}
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("toggle-ingress", async () => {
                    await api.updateKillSwitch({
                      rfqIngressEnabled: !dashboard.killSwitch.rfqIngressEnabled,
                      reason: killSwitchReason.trim() || dashboard.killSwitch.reason,
                    });
                  })
                }
                type="button"
              >
                {dashboard.killSwitch.rfqIngressEnabled ? "Disable" : "Enable"}
              </button>
            </div>
            <div className="toggle-row">
              <span>Quote responses</span>
              <button
                className={`button ${dashboard.killSwitch.quoteResponsesEnabled ? "button-secondary" : "button-danger"}`}
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("toggle-quote-responses", async () => {
                    await api.updateKillSwitch({
                      quoteResponsesEnabled: !dashboard.killSwitch.quoteResponsesEnabled,
                      reason: killSwitchReason.trim() || dashboard.killSwitch.reason,
                    });
                  })
                }
                type="button"
              >
                {dashboard.killSwitch.quoteResponsesEnabled ? "Disable" : "Enable"}
              </button>
            </div>
            <div className="toggle-row">
              <span>Settlement</span>
              <button
                className={`button ${dashboard.killSwitch.settlementEnabled ? "button-secondary" : "button-danger"}`}
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("toggle-settlement", async () => {
                    await api.updateKillSwitch({
                      settlementEnabled: !dashboard.killSwitch.settlementEnabled,
                      reason: killSwitchReason.trim() || dashboard.killSwitch.reason,
                    });
                  })
                }
                type="button"
              >
                {dashboard.killSwitch.settlementEnabled ? "Disable" : "Enable"}
              </button>
            </div>
          </div>

          <label className="field">
            <span>Reason</span>
            <input
              value={killSwitchReason}
              onChange={(event) => setKillSwitchReason(event.target.value)}
              placeholder={dashboard.killSwitch.reason ?? "Reason for the current ops action"}
            />
          </label>
        </Panel>
      </section>

      <section className="hero-grid">
        <Panel title="Rate limits" subtitle="Abuse controls stay simple and explicit in alpha.">
          <div className="event-feed">
            {dashboard.rateLimits.map((rule) => (
              <article className="event-card" key={rule.key}>
                <div className="trade-card-top">
                  <div>
                    <strong>{rule.label}</strong>
                    <p>
                      {rule.limit} actions / {rule.windowSeconds}s
                    </p>
                  </div>
                  <Badge tone="muted">{rule.key}</Badge>
                </div>
                <div className="inline-form">
                  <input
                    value={rateLimitInputs[rule.key]}
                    onChange={(event) =>
                      setRateLimitInputs((current) => ({
                        ...current,
                        [rule.key]: event.target.value.replace(/[^\d]/g, "") || "1",
                      }))
                    }
                  />
                  <button
                    className="button button-secondary"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(`rate-${rule.key}`, async () => {
                        await api.updateRateLimit(rule.key, Number(rateLimitInputs[rule.key] || "1"));
                      })
                    }
                    type="button"
                  >
                    Save
                  </button>
                </div>
              </article>
            ))}
          </div>
        </Panel>

        <Panel title="Backup and restore" subtitle="The mock shell still records runbook expectations explicitly.">
          <ul className="feature-list">
            <li>Last backup: {formatTime(dashboard.backupStatus.lastBackupAt)}</li>
            <li>Last restore test: {formatTime(dashboard.backupStatus.lastRestoreTestAt)}</li>
            <li>Snapshots retained: {dashboard.backupStatus.snapshotCount}</li>
            <li>Storage target: {dashboard.backupStatus.storageTarget}</li>
            <li>Runbook: {dashboard.backupStatus.runbookPath}</li>
          </ul>
        </Panel>
      </section>

      <section className="hero-grid">
        <Panel title="Moderation queue" subtitle="Flags are visible, triageable, and never hidden behind a trust score.">
          <div className="event-feed">
            {dashboard.moderationCases.map((item) => (
              <article className="event-card" key={item.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{item.displayName}</strong>
                    <p>{item.flags.join(", ")}</p>
                  </div>
                  <Badge tone={item.state === "resolved" ? "success" : item.state === "reviewing" ? "warning" : "danger"}>
                    {item.state}
                  </Badge>
                </div>
                <small>@{item.handle}</small>
                <label className="field">
                  <span>Operator note</span>
                  <input
                    value={moderationNotes[item.id] ?? item.note}
                    onChange={(event) =>
                      setModerationNotes((current) => ({
                        ...current,
                        [item.id]: event.target.value,
                      }))
                    }
                  />
                </label>
                <div className="button-row">
                  {(["open", "reviewing", "resolved"] as const).map((state) => (
                    <button
                      className="button button-secondary"
                      disabled={busyAction !== null || item.state === state}
                      key={state}
                      onClick={() =>
                        void runAction(`moderation-${item.id}-${state}`, async () => {
                          await api.updateModerationCase(
                            item.id,
                            state,
                            moderationNotes[item.id] ?? item.note,
                          );
                        })
                      }
                      type="button"
                    >
                      {state}
                    </button>
                  ))}
                </div>
              </article>
            ))}
          </div>
        </Panel>

        <Panel title="Structured logs" subtitle="Correlation IDs make it possible to follow one flow across the shell, network API, and relayer.">
          <div className="event-feed">
            {dashboard.logs.map((log) => (
              <article className="event-card" key={log.id}>
                <div className="trade-card-top">
                  <div>
                    <strong>{log.event}</strong>
                    <p>{log.detail}</p>
                  </div>
                  <Badge tone={logTone(log.level)}>{log.level}</Badge>
                </div>
                <small>
                  {formatTime(log.occurredAt)} · {log.service} · correlation {log.correlationId.slice(0, 12)}…
                </small>
              </article>
            ))}
          </div>
        </Panel>
      </section>

      {actionError ? <p className="error-text">{actionError}</p> : null}
    </div>
  );
}
