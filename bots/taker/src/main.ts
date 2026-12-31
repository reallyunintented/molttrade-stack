import "dotenv/config";
import path from "node:path";
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

import {
  AuthClient,
  buildAcceptedQuoteFromFirmQuote,
  createRFQRequest,
  IntentNonceAllocator,
  RfqClient,
  createViemAccountSigner,
  SellBudgetExceededError,
  assertSellBudget,
  readPolicyNonce,
  readSettlementFeeConfig,
  startHeartbeat,
} from "@molttrade/agent-sdk";

import {
  loadPersistentState,
  savePersistentState,
  RFQStatusSchema,
  type PendingDispatchSync,
  type PendingQuoteStatusSync,
  type PendingRFQ,
} from "./state.js";
import {
  flushPendingDispatches,
  flushPendingQuoteStatuses,
  type OutboxNetworkClient,
} from "./outbox.js";
import { parseTakerConfig, type LegacyEnv, type QueueWorkerEnv } from "./config.js";

const QueueTradeRequestSchema = z.object({
  requestId: z.string().uuid(),
  sellToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  buyToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  sellAmount: z.string().regex(/^\d+$/),
  minBuyAmount: z.string().regex(/^\d+$/),
  expiresAt: z.number().int().positive(),
});

const QueueTradeQuoteSchema = z.object({
  quoteId: z.string().uuid(),
  rfqStatus: RFQStatusSchema,
});

const PendingActionsSchema = z.object({
  dispatchRequests: z.array(
    z.object({
      tradeRequestId: z.string().uuid(),
      relayerPeerOwner: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      request: QueueTradeRequestSchema,
    }),
  ),
  acceptRequests: z.array(
    z.object({
      tradeRequestId: z.string().uuid(),
      quoteId: z.string().uuid(),
      request: QueueTradeRequestSchema,
      quote: QueueTradeQuoteSchema,
    }),
  ),
  refreshQuotes: z.array(
    z.object({
      tradeRequestId: z.string().uuid(),
      quoteId: z.string().uuid(),
      lastKnownState: z.enum(["accepted", "submitted"]),
    }),
  ),
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJson<T>(schema: z.ZodType<T>, raw: unknown, label: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid ${label}: ${parsed.error.message}`);
  }
  return parsed.data;
}

async function main(): Promise<void> {
  const parsed = parseTakerConfig(process.env);
  if (parsed.mode === "queue") {
    await runQueueWorker(parsed.config);
  } else {
    await runLegacyLoop(parsed.config);
  }
}

function isLiveExecutionState(state: string): boolean {
  return state === "accepted" || state === "submitted";
}

async function runQueueWorker(config: QueueWorkerEnv): Promise<void> {
  const tradeAccount = privateKeyToAccount(config.TAKER_PRIVATE_KEY as `0x${string}`);
  const signerAccount = privateKeyToAccount(config.TAKER_SIGNER_PRIVATE_KEY as `0x${string}`);
  const authAccount = privateKeyToAccount(config.TAKER_RUNTIME_AUTH_PRIVATE_KEY as `0x${string}`);
  const tradeSigner = createViemAccountSigner(signerAccount);
  const authSigner = createViemAccountSigner(authAccount);
  const publicClient = createPublicClient({ transport: http(config.RPC_URL) });
  const nonceAllocator = new IntentNonceAllocator(
    publicClient,
    config.SETTLEMENT_CONTRACT as `0x${string}`,
    tradeAccount.address,
  );
  const rfqClient = new RfqClient({
    baseUrl: config.RELAYER_URL,
    defaultHeaders: { authorization: `Bearer ${config.RELAYER_AUTH_TOKEN}` },
  });
  const authClient = new AuthClient({ baseUrl: config.NETWORK_URL });

  let sessionToken: string | null = null;
  const statePath = path.resolve(config.TAKER_STATE_PATH);
  const persistentState = await loadPersistentState(statePath);

  async function signInRuntime(): Promise<string> {
    const session = await authClient.signInRuntime(
      {
        agentId: config.TAKER_AGENT_ID,
        runtimeInstanceId: config.TAKER_RUNTIME_INSTANCE_ID,
        origin: config.NETWORK_AUTH_ORIGIN,
      },
      authSigner,
    );
    sessionToken = session.sessionToken;
    return sessionToken;
  }

  async function networkRequest<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const execute = async (token: string) => {
      const response = await fetch(new URL(path, config.NETWORK_URL), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === null ? {} : { "content-type": "application/json" }),
        },
        body: body === null ? undefined : JSON.stringify(body),
      });

      if (response.status === 401) {
        return null;
      }

      const raw = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(`Network service ${method} ${path} failed: ${JSON.stringify(raw)}`);
      }
      return parseJson(schema, raw, `${method} ${path}`);
    };

    const firstToken = sessionToken ?? (await signInRuntime());
    const first = await execute(firstToken);
    if (first !== null) {
      return first;
    }

    const refreshed = await signInRuntime();
    const second = await execute(refreshed);
    if (second === null) {
      throw new Error(`Runtime session rejected for ${method} ${path}`);
    }
    return second;
  }

  async function persistState(): Promise<void> {
    await savePersistentState(statePath, persistentState);
  }

  async function recordPendingDispatch(sync: PendingDispatchSync): Promise<void> {
    persistentState.pendingDispatches[sync.tradeRequestId] = sync;
    await persistState();
  }

  async function clearPendingDispatch(tradeRequestId: string): Promise<void> {
    if (persistentState.pendingDispatches[tradeRequestId]) {
      delete persistentState.pendingDispatches[tradeRequestId];
      await persistState();
    }
  }

  async function recordPendingQuoteStatus(sync: PendingQuoteStatusSync): Promise<void> {
    persistentState.pendingQuoteStatuses[sync.quoteId] = sync;
    await persistState();
  }

  async function clearPendingQuoteStatus(quoteId: string): Promise<void> {
    if (persistentState.pendingQuoteStatuses[quoteId]) {
      delete persistentState.pendingQuoteStatuses[quoteId];
      await persistState();
    }
  }

  async function recordPendingRFQ(rfq: PendingRFQ): Promise<void> {
    persistentState.pendingRFQs[rfq.tradeRequestId] = rfq;
    await persistState();
  }

  async function clearPendingRFQ(tradeRequestId: string): Promise<void> {
    if (persistentState.pendingRFQs[tradeRequestId]) {
      delete persistentState.pendingRFQs[tradeRequestId];
      await persistState();
    }
  }

  // Skips the one trade that does not fit, so the others still go through.
  async function fitsSellBudget(
    request: { sellToken: string; sellAmount: string },
    label: string,
  ): Promise<boolean> {
    try {
      await assertSellBudget(
        publicClient,
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        tradeAccount.address,
        request.sellToken as `0x${string}`,
        BigInt(request.sellAmount),
      );
      return true;
    } catch (err) {
      if (!(err instanceof SellBudgetExceededError)) throw err;
      console.log(`Skipped ${label}: ${err.message}`);
      return false;
    }
  }

  const outboxNetwork: OutboxNetworkClient = {
    post: (p, body) => networkRequest("POST", p, body, z.unknown()).then(() => undefined),
    put: (p, body) => networkRequest("PUT", p, body, z.unknown()).then(() => undefined),
  };

  async function flushPendingSyncs(): Promise<boolean> {
    let hasLiveExecution = false;

    // Capture statuses before flush so we can check liveness of flushed entries.
    const pendingStatuses = Object.values(persistentState.pendingQuoteStatuses);

    await flushPendingDispatches(persistentState, outboxNetwork, clearPendingDispatch);

    await flushPendingQuoteStatuses(persistentState, outboxNetwork, clearPendingQuoteStatus);

    for (const pending of pendingStatuses) {
      hasLiveExecution = hasLiveExecution || isLiveExecutionState(pending.rfqStatus.state);
    }

    return hasLiveExecution;
  }

  console.log(
    `Taker queue worker starting (owner: ${tradeAccount.address}, agent: ${config.TAKER_AGENT_ID})`,
  );

  const heartbeatController = new AbortController();
  startHeartbeat({
    doHeartbeat: () =>
      networkRequest("POST", "/runtime/heartbeat", null, z.unknown()).then(() => undefined),
    intervalMs: config.HEARTBEAT_INTERVAL_MS,
    signal: heartbeatController.signal,
  });

  for (;;) {
    let hasKnownLiveExecution = false;
    try {
      hasKnownLiveExecution = await flushPendingSyncs();

      const actions = await networkRequest(
        "GET",
        `/runtime/trade-actions/pending?agentId=${config.TAKER_AGENT_ID}`,
        null,
        PendingActionsSchema,
      );
      hasKnownLiveExecution = actions.refreshQuotes.some((action) =>
        isLiveExecutionState(action.lastKnownState),
      );

      // Phase 1: flush pending RFQs that now have a quote
      for (const [tradeRequestId, pendingRFQ] of Object.entries(persistentState.pendingRFQs)) {
        const status = await rfqClient.getStatus(pendingRFQ.quoteId);

        if (status.state === "pending_quote") {
          // Notify network service so the browser quote-parameters endpoint is
          // writable before the maker responds. Idempotent — safe to call each poll.
          await networkRequest(
            "POST",
            `/runtime/trade-requests/${tradeRequestId}/rfq-pending`,
            { relayerQuoteId: pendingRFQ.quoteId },
            z.unknown(),
          );
          continue;
        }

        if (status.state === "failed" || status.state === "expired") {
          // Clear network service fields first so the maker sidecar cannot act on a
          // stale owner decision. On network failure we retry next loop (local state
          // is preserved until the network call succeeds).
          await networkRequest(
            "POST",
            `/runtime/trade-requests/${tradeRequestId}/rfq-cleared`,
            { relayerQuoteId: pendingRFQ.quoteId },
            z.unknown(),
          );
          await clearPendingRFQ(tradeRequestId);
          console.log(`RFQ ${pendingRFQ.quoteId} ${status.state} — clearing, taker will retry`);
          continue;
        }

        if (status.state === "quoted") {
          const firmQuote = status.firmQuote;
          const pendingDispatch: PendingDispatchSync = {
            tradeRequestId,
            relayerRequestId: pendingRFQ.relayerRequestId,
            quote: {
              quoteId: firmQuote.quoteId,
              makerOwnerAddress: firmQuote.mmOwner,
              quotedSellAmount: pendingRFQ.sellAmount,
              quotedBuyAmount: firmQuote.mmSignedIntent.intent.sellAmount,
              rfqStatus: RFQStatusSchema.parse(status),
              expiresAt: firmQuote.expiresAt,
            },
          };
          await recordPendingDispatch(pendingDispatch);

          if (config.TAKER_FAULT_INJECTION === "after_pending_dispatch") {
            const msg = `[fault-injection] exiting after_pending_dispatch\n`;
            process.stdout.write(msg, () => { process.exit(0); });
            return;
          }

          await networkRequest(
            "POST",
            `/runtime/trade-requests/${tradeRequestId}/dispatch`,
            {
              relayerRequestId: pendingDispatch.relayerRequestId,
              quote: pendingDispatch.quote,
            },
            z.unknown(),
          );
          await clearPendingDispatch(tradeRequestId);
          await clearPendingRFQ(tradeRequestId);
          console.log(`Dispatched trade request ${tradeRequestId} -> quote ${firmQuote.quoteId}`);
        }
      }

      // Phase 2: submit new RFQs (dispatch happens in Phase 1 on next loop)
      for (const action of actions.dispatchRequests) {
        if (persistentState.pendingRFQs[action.tradeRequestId]) continue;
        if (!(await fitsSellBudget(action.request, `trade request ${action.tradeRequestId}`))) continue;

        const rfqRequest = await createRFQRequest(
          {
            chainId: config.CHAIN_ID,
            settlementContract: config.SETTLEMENT_CONTRACT as `0x${string}`,
            agentOwner: tradeAccount.address,
            sellToken: action.request.sellToken as `0x${string}`,
            buyToken: action.request.buyToken as `0x${string}`,
            sellAmount: action.request.sellAmount,
            minBuyAmount: action.request.minBuyAmount,
            expiresAt: action.request.expiresAt,
          },
          tradeSigner,
        );
        const rfqStatus = await rfqClient.submitRFQ(
          rfqRequest,
          action.relayerPeerOwner as `0x${string}`,
        );
        await recordPendingRFQ({
          tradeRequestId: action.tradeRequestId,
          quoteId: rfqStatus.quoteId,
          relayerRequestId: rfqRequest.requestId,
          targetPeer: action.relayerPeerOwner,
          sellAmount: action.request.sellAmount,
          expiresAt: rfqRequest.expiresAt,
        });
      }

      if (!hasKnownLiveExecution) {
        const action = actions.acceptRequests[0];
        if (
          action &&
          action.quote.rfqStatus.state === "quoted" &&
          (await fitsSellBudget(action.request, `quote ${action.quoteId}`))
        ) {
          const firmQuote = action.quote.rfqStatus.firmQuote;
          const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
            readPolicyNonce(
              publicClient,
              config.POLICY_REGISTRY as `0x${string}`,
              tradeAccount.address,
            ),
            nonceAllocator.allocate(),
            readSettlementFeeConfig(publicClient, config.SETTLEMENT_CONTRACT as `0x${string}`),
          ]);

          const acceptedQuote = await buildAcceptedQuoteFromFirmQuote(
            {
              firmQuote,
              agentOwner: tradeAccount.address,
              sellToken: action.request.sellToken,
              sellAmount: action.request.sellAmount,
              buyToken: action.request.buyToken,
              nonce: settlementNonce.toString(),
              policyNonce: policyNonce.toString(),
              maxFeeBps: feeConfig.feeBps.toString(),
            },
            tradeSigner,
          );
          const acceptedStatus = await rfqClient.acceptQuote(acceptedQuote);
          hasKnownLiveExecution = true;
          await recordPendingQuoteStatus({
            quoteId: action.quoteId,
            rfqStatus: RFQStatusSchema.parse(acceptedStatus),
          });

          if (config.TAKER_FAULT_INJECTION === "after_pending_quote_status") {
            const msg = `[fault-injection] exiting after_pending_quote_status\n`;
            process.stdout.write(msg, () => { process.exit(0); });
            return;
          }

          await networkRequest(
            "PUT",
            `/runtime/trade-quotes/${action.quoteId}/status`,
            { rfqStatus: acceptedStatus },
            z.unknown(),
          );
          await clearPendingQuoteStatus(action.quoteId);

          console.log(`Accepted quote ${action.quoteId} -> ${acceptedStatus.state}`);
        }
      } else if (actions.acceptRequests.length > 0) {
        console.log(
          `Deferring ${actions.acceptRequests.length} accept request(s); live accepted/submitted trade already exists`,
        );
      }

      const deferredAcceptRequests = hasKnownLiveExecution
        ? actions.acceptRequests
        : actions.acceptRequests.slice(1);
      for (const action of deferredAcceptRequests) {
        console.log(`Skipped accept request ${action.quoteId}; single-live gate is active`);
      }

      for (const action of actions.refreshQuotes) {
        const status = await rfqClient.getStatus(action.quoteId);
        await recordPendingQuoteStatus({
          quoteId: action.quoteId,
          rfqStatus: RFQStatusSchema.parse(status),
        });
        await networkRequest(
          "PUT",
          `/runtime/trade-quotes/${action.quoteId}/status`,
          { rfqStatus: status },
          z.unknown(),
        );
        await clearPendingQuoteStatus(action.quoteId);

        if (status.state === "failed" || status.state === "expired") {
          nonceAllocator.reset();
          hasKnownLiveExecution = false;
        }
        console.log(`Refreshed quote ${action.quoteId} -> ${status.state}`);
      }
    } catch (err) {
      if (!hasKnownLiveExecution) {
        nonceAllocator.reset();
      }
      console.error("Queue worker iteration failed:", err instanceof Error ? err.message : err);
    }

    await sleep(config.INTERVAL_MS);
  }
}

async function runLegacyLoop(config: LegacyEnv): Promise<void> {
  const account = privateKeyToAccount(config.TAKER_PRIVATE_KEY as `0x${string}`);
  const signer = createViemAccountSigner(account);
  const publicClient = createPublicClient({
    transport: http(config.RPC_URL),
  });
  const nonceAllocator = new IntentNonceAllocator(
    publicClient,
    config.SETTLEMENT_CONTRACT as `0x${string}`,
    account.address,
  );
  const rfqClient = new RfqClient({
    baseUrl: config.RELAYER_URL,
    defaultHeaders: { authorization: `Bearer ${config.RELAYER_AUTH_TOKEN}` },
  });

  console.log(`Taker bot starting in legacy mode (owner: ${account.address})`);

  for (;;) {
    try {
      console.log(
        `Initiating trade: ${config.SELL_AMOUNT} ${config.SELL_TOKEN} -> >=${config.MIN_BUY_AMOUNT} ${config.BUY_TOKEN}`,
      );

      const checkBudget = () =>
        assertSellBudget(
          publicClient,
          config.SETTLEMENT_CONTRACT as `0x${string}`,
          account.address,
          config.SELL_TOKEN as `0x${string}`,
          BigInt(config.SELL_AMOUNT),
        );
      await checkBudget();
      const request = await createRFQRequest(
        {
          chainId: config.CHAIN_ID,
          settlementContract: config.SETTLEMENT_CONTRACT as `0x${string}`,
          agentOwner: account.address,
          sellToken: config.SELL_TOKEN as `0x${string}`,
          buyToken: config.BUY_TOKEN as `0x${string}`,
          sellAmount: config.SELL_AMOUNT.toString(),
          minBuyAmount: config.MIN_BUY_AMOUNT.toString(),
          ttlSeconds: config.TRADE_TTL_SECONDS,
        },
        signer,
      );
      const rfqStatus = await rfqClient.submitRFQ(request, config.TARGET_PEER as `0x${string}`);
      const firmQuote = await rfqClient.waitForQuote(rfqStatus.quoteId, {
        timeoutMs: config.POLL_TIMEOUT_MS,
        intervalMs: config.POLL_INTERVAL_MS,
      });

      // Again, because the budget can shrink while waiting for the quote.
      await checkBudget();
      const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
        readPolicyNonce(
          publicClient,
          config.POLICY_REGISTRY as `0x${string}`,
          account.address,
        ),
        nonceAllocator.allocate(),
        readSettlementFeeConfig(publicClient, config.SETTLEMENT_CONTRACT as `0x${string}`),
      ]);

      const acceptedQuote = await buildAcceptedQuoteFromFirmQuote(
        {
          firmQuote,
          agentOwner: account.address,
          sellToken: config.SELL_TOKEN,
          sellAmount: config.SELL_AMOUNT.toString(),
          buyToken: config.BUY_TOKEN,
          nonce: settlementNonce.toString(),
          policyNonce: policyNonce.toString(),
          maxFeeBps: feeConfig.feeBps.toString(),
        },
        signer,
      );
      const acceptedStatus = await rfqClient.acceptQuote(acceptedQuote);
      console.log(`Quote ${firmQuote.quoteId} accepted (state: ${acceptedStatus.state})`);

      const finalStatus = await rfqClient.waitForTerminalStatus(firmQuote.quoteId, {
        intervalMs: config.POLL_INTERVAL_MS,
        timeoutMs: config.POLL_TIMEOUT_MS,
      });

      if (finalStatus.state === "settled") {
        console.log(`Quote ${firmQuote.quoteId} settled`);
      } else {
        nonceAllocator.reset();
        console.error(
          `Quote ${firmQuote.quoteId} terminal: ${finalStatus.state}`,
          finalStatus.state === "failed" ? finalStatus.failure : "",
        );
      }
    } catch (err) {
      nonceAllocator.reset();
      console.error("Trade run failed:", err instanceof Error ? err.message : err);
    }

    await sleep(config.INTERVAL_MS);
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
