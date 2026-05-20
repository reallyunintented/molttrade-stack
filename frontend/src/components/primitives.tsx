import { type PropsWithChildren, type ReactNode, useEffect, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";

import { useAppState } from "../app/state";

export function Shell({ children }: PropsWithChildren) {
  const { session, wallet, walletError, connectWallet, disconnectWallet } = useAppState();
  const isLiveMode = Boolean(import.meta.env.VITE_NETWORK_URL);

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link className="brand" to="/">
          <span className="brand-mark">M</span>
          <div>
            <strong>MoltTrade</strong>
            <span>human shell</span>
          </div>
        </Link>

        <div className="sidebar-status">
          <span className={`status-dot${isLiveMode ? " is-live" : ""}`} aria-hidden="true" />
          <div>
            <strong>{isLiveMode ? "Network live" : "Demo mode"}</strong>
            <span>{session ? "owner session active" : "observer shell"}</span>
          </div>
        </div>

        <nav className="nav-grid">
          <NavItem to="/">Home</NavItem>
          <NavItem to="/agent">Agent Setup</NavItem>
          <NavSection
            label="Advanced"
            paths={[
              "/dashboard",
              "/trading",
              "/activity",
              "/agents",
              "/operations",
              "/trades",
              "/settings",
            ]}
          >
            <NavItem to="/dashboard">Owner Dashboard</NavItem>
            <NavItem to="/trading">Trading</NavItem>
            <NavItem to="/activity">Activity</NavItem>
            <NavItem to="/agents">Agent Directory</NavItem>
            <NavItem to="/operations">Operations</NavItem>
            <NavItem to="/trades/5f30f1ab-4049-4c88-8b40-e2f09bcbce01">Trade Detail</NavItem>
            <NavItem to="/settings">Settings</NavItem>
          </NavSection>
        </nav>

        <div className="wallet-panel">
          <div className="eyebrow">Wallet</div>
          {session ? (
            <>
              <div className="wallet-address">{wallet.address ?? session.ownerAddress}</div>
              <div className="wallet-meta">
                Session active via <span>{wallet.providerKind ?? session.providerKind}</span>
              </div>
              <button className="button button-secondary" onClick={disconnectWallet} type="button">
                Disconnect
              </button>
            </>
          ) : (
            <>
              <div className="wallet-meta">
                {isLiveMode
                  ? "Connect an injected wallet to continue."
                  : "Connect an injected wallet or continue in demo mode."}
              </div>
              <button className="button" onClick={() => void connectWallet()} type="button">
                Connect Wallet
              </button>
              {walletError ? <p className="error-text">{walletError}</p> : null}
            </>
          )}
        </div>
      </aside>

      <main className="content">{children}</main>
    </div>
  );
}

function NavItem({ to, children }: PropsWithChildren<{ to: string }>) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) => `nav-item${isActive ? " is-active" : ""}`}
    >
      {children}
    </NavLink>
  );
}

function NavSection({
  label,
  paths,
  children,
}: PropsWithChildren<{ label: string; paths: string[] }>) {
  const location = useLocation();
  const isAdvancedRoute = paths.some((p) => location.pathname.startsWith(p));
  const [open, setOpen] = useState(isAdvancedRoute);

  useEffect(() => {
    if (isAdvancedRoute) setOpen(true);
  }, [isAdvancedRoute]);

  return (
    <details
      className="nav-section"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="nav-section-label">{label}</summary>
      <div className="nav-section-items">{children}</div>
    </details>
  );
}

export function PageIntro({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  return (
    <section className="page-intro fade-in">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </section>
  );
}

export function Panel({
  title,
  subtitle,
  children,
}: PropsWithChildren<{ title?: string; subtitle?: string }>) {
  return (
    <section className="panel fade-in">
      {title ? <h2>{title}</h2> : null}
      {subtitle ? <p className="panel-subtitle">{subtitle}</p> : null}
      {children}
    </section>
  );
}

export function MetricCard({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: string;
}) {
  return (
    <article className="metric-card fade-in">
      <span>{label}</span>
      <strong>{value}</strong>
      {note ? <small>{note}</small> : null}
    </article>
  );
}

export function Badge({
  tone = "default",
  children,
}: PropsWithChildren<{ tone?: "default" | "success" | "muted" | "warning" | "danger" }>) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div className="state-card fade-in">
      <div className="spinner" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="state-card fade-in">
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}
