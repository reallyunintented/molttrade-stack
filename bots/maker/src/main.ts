import { serve } from "@hono/node-server";
import "dotenv/config";
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

import {
  MakerHandlerConfig,
  QuoteReservationManager,
  createBoundedQuoteStrategy,
  createViemAccountSigner,
} from "@molttrade/agent-sdk";
import { createHealthApp } from "./app.js";
import { runSidecarLoop, type SidecarConfig } from "./sidecar.js";

const Config = z.object({
  HOST: z.string().default("127.0.0.1"),
  RPC_URL: z.string().url(),
  MAKER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  MAKER_SIGNER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  MAKER_AUTH_TOKEN: z.string().regex(/^[0-9a-f]{64}$/),
  RELAYER_URL: z.string().url(),
  SETTLEMENT_CONTRACT: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  POLICY_REGISTRY: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  PORT: z.coerce.number().default(4000),
  CHAIN_ID: z.coerce.number().default(8453),
  QUOTE_TTL_SECONDS: z.coerce.number().default(0),
  MAKER_POLL_INTERVAL_MS: z.coerce.number().default(2000),
  // Optional: network service bridge for browser quote decisions
  NETWORK_URL: z.string().url().optional(),
  MAKER_AGENT_ID: z.string().uuid().optional(),
  MAKER_RUNTIME_INSTANCE_ID: z.string().uuid().optional(),
  MAKER_RUNTIME_AUTH_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .optional(),
  NETWORK_AUTH_ORIGIN: z.string().optional(),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().default(60_000),
  MAX_SELL_AMOUNT: z
    .string()
    .optional()
    .transform((v) => (v ? BigInt(v) : undefined)),
  ALLOWED_SELL_TOKENS: z
    .string()
    .default("")
    .transform((v) =>
      v ? (v.split(",").map((a) => a.trim()) as `0x${string}`[]) : [],
    ),
  ALLOWED_BUY_TOKENS: z
    .string()
    .default("")
    .transform((v) =>
      v ? (v.split(",").map((a) => a.trim()) as `0x${string}`[]) : [],
    ),
  ALLOWED_COUNTERPARTIES: z
    .string()
    .default("")
    .transform((v) =>
      v ? (v.split(",").map((a) => a.trim()) as `0x${string}`[]) : [],
    ),
  PRICE_NUMERATOR: z
    .string()
    .optional()
    .transform((v) => (v ? BigInt(v) : undefined)),
  PRICE_DENOMINATOR: z
    .string()
    .optional()
    .transform((v) => (v ? BigInt(v) : undefined)),
});

const config = Config.parse(process.env);

// Validate network bridge config is all-or-none
{
  const networkBridgeFields = [
    config.NETWORK_URL,
    config.MAKER_AGENT_ID,
    config.MAKER_RUNTIME_INSTANCE_ID,
    config.MAKER_RUNTIME_AUTH_PRIVATE_KEY,
    config.NETWORK_AUTH_ORIGIN,
  ];
  const setCount = networkBridgeFields.filter(Boolean).length;
  if (setCount > 0 && setCount < networkBridgeFields.length) {
    console.error(
      "[maker-sidecar] partial network bridge config: NETWORK_URL, MAKER_AGENT_ID, " +
      "MAKER_RUNTIME_INSTANCE_ID, MAKER_RUNTIME_AUTH_PRIVATE_KEY, and NETWORK_AUTH_ORIGIN " +
      "must all be set together to enable the browser quote bridge.",
    );
    process.exit(1);
  }
}

const ownerAccount = privateKeyToAccount(config.MAKER_PRIVATE_KEY as `0x${string}`);
const signerAccount = privateKeyToAccount(config.MAKER_SIGNER_PRIVATE_KEY as `0x${string}`);
const signer = createViemAccountSigner(signerAccount);

const publicClient = createPublicClient({
  transport: http(config.RPC_URL),
});

const nonceManager = new QuoteReservationManager(
  publicClient,
  config.SETTLEMENT_CONTRACT as `0x${string}`,
  ownerAccount.address,
);

const quoteStrategy = createBoundedQuoteStrategy({
  allowedSellTokens: config.ALLOWED_SELL_TOKENS,
  allowedBuyTokens: config.ALLOWED_BUY_TOKENS,
  allowedCounterparties: config.ALLOWED_COUNTERPARTIES,
  maxSellAmount: config.MAX_SELL_AMOUNT,
  quoteTtlSeconds: config.QUOTE_TTL_SECONDS,
  priceNumerator: config.PRICE_NUMERATOR,
  priceDenominator: config.PRICE_DENOMINATOR,
});

const makerConfig: MakerHandlerConfig = {
  owner: ownerAccount.address,
  signer,
  chainId: config.CHAIN_ID,
  settlementContract: config.SETTLEMENT_CONTRACT as `0x${string}`,
  policyRegistry: config.POLICY_REGISTRY as `0x${string}`,
  publicClient,
  nonceManager,
  quoteStrategy,
};

const sidecarConfig: SidecarConfig = {
  relayerBaseUrl: config.RELAYER_URL,
  relayerAuthToken: config.MAKER_AUTH_TOKEN,
  networkBaseUrl: config.NETWORK_URL,
  networkAgentId: config.MAKER_AGENT_ID,
  networkRuntimeInstanceId: config.MAKER_RUNTIME_INSTANCE_ID,
  networkAuthPrivateKey: config.MAKER_RUNTIME_AUTH_PRIVATE_KEY,
  networkAuthOrigin: config.NETWORK_AUTH_ORIGIN,
  pollIntervalMs: config.MAKER_POLL_INTERVAL_MS,
  heartbeatIntervalMs: config.HEARTBEAT_INTERVAL_MS,
  makerConfig,
};

const controller = new AbortController();

// Minimal health endpoint (for dev.sh liveness check)
const server = serve(
  { fetch: createHealthApp(ownerAccount.address).fetch, port: config.PORT, hostname: config.HOST },
  () => {
    console.log(
      `[maker-sidecar] running on http://${config.HOST}:${config.PORT} (owner: ${ownerAccount.address}, poll: ${config.MAKER_POLL_INTERVAL_MS}ms)`,
    );
  },
);

const shutdown = () => {
  controller.abort();
  server.close();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// Start polling loop; exit cleanly once the loop returns.
await runSidecarLoop(sidecarConfig, controller.signal);
process.exit(0);
