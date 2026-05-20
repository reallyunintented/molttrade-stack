import "dotenv/config";
import path from "node:path";
import { serve } from "@hono/node-server";
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import {
  createViemAccountSigner,
  IntentNonceAllocator,
  RfqClient,
  startHeartbeat,
} from "@molttrade/agent-sdk";
import { parseDaemonConfig } from "./config.js";
import { AuditLog } from "./audit.js";
import { createDaemonMarketplaceClient } from "./client.js";
import { SessionManager } from "./session.js";
import { createHealthApp } from "./health.js";
import { loadDaemonState, saveDaemonState } from "./state.js";
import { ManualDecisionEngine } from "./decision/manual.js";
import { CommandDecisionEngine } from "./decision/command.js";
import { runDaemonLoop } from "./daemon.js";
import { createDaemonMarketReferenceProvider } from "./reference.js";

async function main(): Promise<void> {
  const config = parseDaemonConfig(process.env);
  const audit = new AuditLog(config.DAEMON_AUDIT_LOG_PATH);
  const statePath = path.resolve(config.DAEMON_STATE_PATH);
  const state = await loadDaemonState(statePath);

  await audit.log("daemon_started", {
    agentId: config.TAKER_AGENT_ID,
    ownerAddress: config.TAKER_OWNER_ADDRESS,
    decisionEngine: config.DECISION_ENGINE,
    intervalMs: config.INTERVAL_MS,
    marketReferenceProvider: config.MARKET_REFERENCE_PROVIDER,
  });

  console.log(
    `[runtime-daemon] started (owner: ${config.TAKER_OWNER_ADDRESS}, agent: ${config.TAKER_AGENT_ID}, engine: ${config.DECISION_ENGINE})`,
  );

  const session = new SessionManager(config);
  const controller = new AbortController();
  const signerAccount = privateKeyToAccount(config.TAKER_SIGNER_PRIVATE_KEY as `0x${string}`);
  const publicClient = createPublicClient({ transport: http(config.RPC_URL) });
  const marketReferencePublicClient =
    config.MARKET_REFERENCE_PROVIDER === "oracle"
      ? createPublicClient({
          transport: http(config.MARKET_REFERENCE_RPC_URL ?? config.RPC_URL),
        })
      : undefined;
  const nonceAllocator = new IntentNonceAllocator(
    publicClient,
    config.SETTLEMENT_CONTRACT as `0x${string}`,
    config.TAKER_OWNER_ADDRESS as `0x${string}`,
  );
  const rfqClient = new RfqClient({
    baseUrl: config.RELAYER_URL,
    defaultHeaders: {
      authorization: `Bearer ${config.RELAYER_AUTH_TOKEN}`,
    },
  });
  const marketplaceClient = config.MARKETPLACE_ENABLED
    ? createDaemonMarketplaceClient(config)
    : undefined;
  const marketReferenceProvider = await createDaemonMarketReferenceProvider(
    config,
    marketReferencePublicClient,
  );
  const decisionEngine =
    config.DECISION_ENGINE === "manual"
      ? new ManualDecisionEngine(
          path.resolve(config.DECISION_MANUAL_DIR),
          config.DECISION_TIMEOUT_MS,
        )
      : new CommandDecisionEngine(config.DECISION_COMMAND!, config.DECISION_TIMEOUT_MS);

  const server = serve(
    {
      fetch: createHealthApp(config.TAKER_OWNER_ADDRESS).fetch,
      port: config.HEALTH_PORT,
      hostname: config.HEALTH_HOST,
    },
    () => {
      console.log(
        `[runtime-daemon] health endpoint on http://${config.HEALTH_HOST}:${config.HEALTH_PORT}`,
      );
    },
  );

  let shutdownStarted = false;
  const shutdown = async () => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    controller.abort();
    server.close();
    await audit.log("daemon_stopped");
  };

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  startHeartbeat({
    doHeartbeat: () =>
      session.networkRequest("POST", "/runtime/heartbeat", null, z.unknown()).then(() => undefined),
    intervalMs: config.HEARTBEAT_INTERVAL_MS,
    signal: controller.signal,
  });

  try {
    await runDaemonLoop({
      config,
      session,
      rfqClient,
      marketplaceClient,
      marketReferenceProvider,
      publicClient,
      tradeSigner: createViemAccountSigner(signerAccount),
      nonceAllocator,
      state,
      persistState: () => saveDaemonState(statePath, state),
      decisionEngine,
      audit,
      tokenDecimalsCache: new Map(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      signal: controller.signal,
      now: () => Math.floor(Date.now() / 1000),
    });
  } finally {
    await shutdown();
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
