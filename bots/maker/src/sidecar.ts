import type { MMFirmQuote, MMPendingRFQ, RFQRequest } from "@molttrade/api/src/schemas.js";
import type { MakerHandlerConfig, Reservation } from "@molttrade/agent-sdk";
import {
  AuthClient,
  MakerBusyError,
  buildMakerQuote,
  createViemAccountSigner,
  readSettlementFeeConfig,
  startHeartbeat,
} from "@molttrade/agent-sdk";
import type { Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export interface SidecarConfig {
  relayerBaseUrl: string;
  relayerAuthToken: string;
  /** Optional: enables browser quote decision bridge. Requires all network* fields. */
  networkBaseUrl?: string;
  networkAgentId?: string;
  networkRuntimeInstanceId?: string;
  networkAuthPrivateKey?: string;
  networkAuthOrigin?: string;
  pollIntervalMs: number;
  /** Heartbeat interval in ms. Only used when network bridge is active. */
  heartbeatIntervalMs?: number;
  makerConfig: MakerHandlerConfig;
  /** Injectable for testing. Defaults to globalThis.fetch. */
  fetch?: typeof globalThis.fetch;
  /** Injectable for testing. Defaults to setTimeout-based sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for testing: pre-authenticated network service fetch (bypasses runtime auth). */
  _networkFetch?: (path: string, init?: RequestInit) => Promise<Response>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSuppressedStartupPollError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const cause = error.cause;
  if (
    cause &&
    typeof cause === "object" &&
    "code" in cause &&
    (cause as { code?: unknown }).code === "ECONNREFUSED"
  ) {
    return true;
  }
  return false;
}

export async function runSidecarLoop(
  config: SidecarConfig,
  signal: AbortSignal,
): Promise<void> {
  const fetchFn = config.fetch ?? globalThis.fetch;
  const sleepFn = config.sleep ?? defaultSleep;
  const owner = config.makerConfig.owner;

  // Build authenticated network fetch for browser quote bridge
  type NetworkFetch = (path: string, init?: RequestInit) => Promise<Response>;
  let networkFetch: NetworkFetch | null = null;

  if (!config._networkFetch) {
    const networkFields = [
      config.networkBaseUrl,
      config.networkAgentId,
      config.networkRuntimeInstanceId,
      config.networkAuthPrivateKey,
      config.networkAuthOrigin,
    ];
    const setCount = networkFields.filter(Boolean).length;
    if (setCount > 0 && setCount < networkFields.length) {
      console.warn(
        "[sidecar] partial network bridge config — browser bridge disabled. " +
        "All of networkBaseUrl, networkAgentId, networkRuntimeInstanceId, " +
        "networkAuthPrivateKey, networkAuthOrigin must be set together.",
      );
    }
  }

  if (config._networkFetch) {
    networkFetch = config._networkFetch;
  } else if (
    config.networkBaseUrl &&
    config.networkAgentId &&
    config.networkRuntimeInstanceId &&
    config.networkAuthPrivateKey &&
    config.networkAuthOrigin
  ) {
    const authClient = new AuthClient({ baseUrl: config.networkBaseUrl });
    const authSigner = createViemAccountSigner(
      privateKeyToAccount(config.networkAuthPrivateKey as `0x${string}`),
    );
    const { networkAgentId, networkRuntimeInstanceId, networkAuthOrigin, networkBaseUrl } = config;

    let sessionToken: string | null = null;

    const doSignIn = async (): Promise<string> => {
      const session = await authClient.signInRuntime(
        { agentId: networkAgentId, runtimeInstanceId: networkRuntimeInstanceId, origin: networkAuthOrigin },
        authSigner,
      );
      sessionToken = session.sessionToken;
      return sessionToken;
    };

    networkFetch = async (path: string, init?: RequestInit): Promise<Response> => {
      const execute = (token: string) =>
        fetchFn(`${networkBaseUrl}${path}`, {
          ...init,
          headers: {
            authorization: `Bearer ${token}`,
            ...(init?.headers ?? {}),
          },
        });

      const token = sessionToken ?? (await doSignIn());
      const first = await execute(token);
      if (first.status !== 401) return first;

      // Token expired: refresh and retry once
      sessionToken = null;
      const refreshed = await doSignIn();
      return execute(refreshed);
    };
  }

  if (networkFetch && config.heartbeatIntervalMs) {
    const hbFetch = networkFetch;
    startHeartbeat({
      doHeartbeat: async () => {
        const res = await hbFetch("/runtime/heartbeat", { method: "POST" });
        if (!res.ok && res.status !== 401) {
          throw new Error(`heartbeat returned ${res.status}`);
        }
      },
      intervalMs: config.heartbeatIntervalMs,
      signal,
    });
  }

  let hasReachedRelayerOnce = false;

  while (!signal.aborted) {
    try {
      const res = await fetchFn(
        `${config.relayerBaseUrl}/mm/pending-rfqs?makerOwner=${owner}`,
        { headers: { authorization: `Bearer ${config.relayerAuthToken}` } },
      );
      if (!res.ok) throw new Error(`pending-rfqs failed: ${res.status}`);
      hasReachedRelayerOnce = true;
      const { pendingRfqs } = (await res.json()) as { pendingRfqs: MMPendingRFQ[] };

      for (const pending of pendingRfqs) {
        if (pending.expiresAt <= Math.floor(Date.now() / 1000)) continue;
        try {
          await handlePendingRFQ(pending, config, fetchFn, networkFetch);
        } catch (err) {
          console.error(`[sidecar] failed to handle RFQ ${pending.quoteId}:`, err);
        }
      }
    } catch (err) {
      if (!hasReachedRelayerOnce && isSuppressedStartupPollError(err)) {
        await sleepFn(config.pollIntervalMs);
        if (signal.aborted) break;
        continue;
      }
      console.error("[sidecar] poll error:", err);
    }

    await sleepFn(config.pollIntervalMs);
    if (signal.aborted) break;
  }
}

async function handlePendingRFQ(
  pending: MMPendingRFQ,
  config: SidecarConfig,
  fetchFn: typeof globalThis.fetch,
  networkFetch: ((path: string) => Promise<Response>) | null,
): Promise<void> {
  const { makerConfig } = config;

  // 1. Check browser quote decision (takes priority over automated strategy)
  let decision: { sellAmount: bigint; minBuyAmount?: bigint; deadline?: number } | null = null;
  if (networkFetch) {
    const browserDecision = await fetchBrowserDecision(networkFetch, pending.quoteId);
    if (browserDecision) {
      decision = {
        sellAmount: BigInt(browserDecision.quotedBuyAmount),
        deadline: browserDecision.deadlineAt,
      };
      console.log(`[sidecar] using browser quote for ${pending.quoteId}: ${decision.sellAmount}`);
    }
  }

  // 2. Bridge active but no browser decision yet — do not auto-quote
  if (!decision && networkFetch) {
    console.log(`[sidecar] no browser decision for ${pending.quoteId} — waiting for owner input`);
    return;
  }

  // 3. No bridge: run automated quote strategy
  if (!decision) {
    const feeConfig = await readSettlementFeeConfig(
      makerConfig.publicClient,
      makerConfig.settlementContract,
    );
    decision = await makerConfig.quoteStrategy(pending as unknown as RFQRequest, feeConfig);
    if (!decision) {
      console.log(`[sidecar] declined quote for ${pending.quoteId}`);
      return;
    }
  }

  const deadline = decision.deadline ?? pending.expiresAt;

  // 3. Reserve settlement nonce (enforces one-live-quote-per-maker invariant)
  let reservation: Reservation;
  try {
    reservation = await makerConfig.nonceManager.reserve(deadline);
  } catch (err) {
    if (err instanceof MakerBusyError) {
      console.log(`[sidecar] maker busy, deferring ${pending.quoteId}`);
      return;
    }
    throw err;
  }

  let mmFirmQuote: MMFirmQuote;
  try {
    mmFirmQuote = await buildMakerQuote(
      pending as unknown as RFQRequest,
      decision,
      reservation.nonce,
      deadline,
      {
        owner: makerConfig.owner,
        signer: makerConfig.signer,
        chainId: makerConfig.chainId,
        settlementContract: makerConfig.settlementContract,
        policyRegistry: makerConfig.policyRegistry,
        publicClient: makerConfig.publicClient,
      },
    );
    // Do NOT commit yet — the reservation is only confirmed once the relayer accepts.
  } catch (err) {
    makerConfig.nonceManager.cancel(reservation);
    console.error(`[sidecar] quote build failed for ${pending.quoteId}:`, err);
    return;
  }

  // 6. Submit signed quote to relayer; commit or cancel based on the outcome.
  let respondRes: Response;
  try {
    respondRes = await fetchFn(
      `${config.relayerBaseUrl}/mm/rfq/${pending.quoteId}/respond`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.relayerAuthToken}`,
        },
        body: JSON.stringify(mmFirmQuote),
      },
    );
  } catch (err) {
    // Transport error: delivery is ambiguous — the relayer may or may not have
    // persisted the quote. Query the pending list to confirm before deciding.
    console.error(`[sidecar] respond fetch failed for ${pending.quoteId}:`, err);
    await resolveAfterAmbiguousDeliver(pending.quoteId, reservation, config, fetchFn, makerConfig);
    return;
  }

  if (respondRes.ok) {
    // Relayer confirmed — mark the nonce as live.
    makerConfig.nonceManager.commit(reservation);
    console.log(`[sidecar] responded to quote ${pending.quoteId}`);
  } else {
    // Relayer rejected — release the nonce so the next poll can retry.
    makerConfig.nonceManager.cancel(reservation);
    const body = await respondRes.json().catch(() => null);
    console.error(`[sidecar] respond failed for ${pending.quoteId}: ${respondRes.status}`, body);
  }
}

async function fetchBrowserDecision(
  networkFetch: (path: string) => Promise<Response>,
  relayerQuoteId: string,
): Promise<{ quotedBuyAmount: string; deadlineAt: number } | null> {
  let res: Response;
  try {
    res = await networkFetch("/runtime/pending-quote-decisions");
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const { pendingDecisions } = (await res.json()) as {
    pendingDecisions: Array<{ relayerQuoteId: string; quotedBuyAmount: string; deadlineAt: number }>;
  };
  return pendingDecisions.find((d) => d.relayerQuoteId === relayerQuoteId) ?? null;
}

/**
 * Called after a transport error on POST /mm/rfq/:quoteId/respond, where we
 * cannot know whether the relayer persisted the quote or not.
 *
 * - If the relayer confirms the quote is still "requested" (appears in
 *   pending-rfqs), our respond was never stored → cancel is safe.
 * - If the quote is gone from pending (stored or expired), commit the
 *   reservation to prevent double-nonce issuance; it clears on deadline
 *   expiry or when the on-chain nonce advances after settlement.
 * - If the confirmation check itself fails, leave the reservation in
 *   "reserved" state — MakerBusyError on the next attempt until deadline.
 */
async function resolveAfterAmbiguousDeliver(
  quoteId: string,
  reservation: Reservation,
  config: SidecarConfig,
  fetchFn: typeof globalThis.fetch,
  makerConfig: MakerHandlerConfig,
): Promise<void> {
  try {
    const owner = makerConfig.owner;
    const res = await fetchFn(
      `${config.relayerBaseUrl}/mm/pending-rfqs?makerOwner=${owner}`,
      { headers: { authorization: `Bearer ${config.relayerAuthToken}` } },
    );
    if (!res.ok) {
      // Cannot confirm state — leave reserved until deadline.
      console.error(`[sidecar] could not confirm relay state for ${quoteId}: ${res.status}; reservation held`);
      return;
    }
    const { pendingRfqs } = (await res.json()) as { pendingRfqs: { quoteId: string }[] };
    const stillPending = pendingRfqs.some((r) => r.quoteId === quoteId);
    if (stillPending) {
      // Relayer confirms the quote is still "requested" — respond was never stored.
      makerConfig.nonceManager.cancel(reservation);
      console.log(`[sidecar] confirmed no quote stored for ${quoteId}; reservation released`);
    } else {
      // Quote is no longer pending: either stored or expired. Commit to hold
      // the nonce until deadline rather than risk issuing it again.
      makerConfig.nonceManager.commit(reservation);
      console.log(`[sidecar] quote ${quoteId} no longer pending after transport error; reservation committed`);
    }
  } catch {
    // Confirmation fetch failed — leave reserved until deadline.
    console.error(`[sidecar] could not confirm relay state for ${quoteId}; reservation held`);
  }
}
