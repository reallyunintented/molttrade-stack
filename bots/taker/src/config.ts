import { z } from "zod";

export const BaseConfig = z.object({
  RPC_URL: z.string().url(),
  TAKER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  SETTLEMENT_CONTRACT: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  POLICY_REGISTRY: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  RELAYER_URL: z.string().url(),
  RELAYER_AUTH_TOKEN: z.string().regex(/^[0-9a-f]{64}$/),
  CHAIN_ID: z.coerce.number().default(8453),
  INTERVAL_MS: z.coerce.number().default(5000),
  POLL_INTERVAL_MS: z.coerce.number().default(500),
  POLL_TIMEOUT_MS: z.coerce.number().default(30000),
});

export const QueueWorkerConfig = BaseConfig.extend({
  NETWORK_URL: z.string().url(),
  NETWORK_AUTH_ORIGIN: z.string().url(),
  TAKER_AGENT_ID: z.string().uuid(),
  TAKER_RUNTIME_INSTANCE_ID: z.string().uuid(),
  TAKER_SIGNER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  TAKER_RUNTIME_AUTH_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  TAKER_STATE_PATH: z.string().default(".taker-state.json"),
  TAKER_FAULT_INJECTION: z.enum(["after_pending_dispatch", "after_pending_quote_status"]).optional(),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().default(60_000),
});

export const LegacyConfig = BaseConfig.extend({
  TARGET_PEER: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  SELL_TOKEN: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  BUY_TOKEN: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  SELL_AMOUNT: z.string().transform((v) => BigInt(v)),
  MIN_BUY_AMOUNT: z.string().transform((v) => BigInt(v)),
  TRADE_TTL_SECONDS: z.coerce.number().default(60),
});

const QueueWorkerRequiredKeys = [
  "NETWORK_URL",
  "NETWORK_AUTH_ORIGIN",
  "TAKER_AGENT_ID",
  "TAKER_RUNTIME_INSTANCE_ID",
  "TAKER_SIGNER_PRIVATE_KEY",
  "TAKER_RUNTIME_AUTH_PRIVATE_KEY",
] as const;

export type QueueWorkerEnv = z.infer<typeof QueueWorkerConfig>;
export type LegacyEnv = z.infer<typeof LegacyConfig>;

export function parseTakerConfig(env: NodeJS.ProcessEnv = process.env):
  | { mode: "queue"; config: QueueWorkerEnv }
  | { mode: "legacy"; config: LegacyEnv } {
  const presentCount = QueueWorkerRequiredKeys.filter((key) => {
    const value = env[key];
    return value !== undefined && value !== "";
  }).length;

  if (presentCount > 0 && presentCount < QueueWorkerRequiredKeys.length) {
    const missingKeys = QueueWorkerRequiredKeys.filter((key) => {
      const value = env[key];
      return value === undefined || value === "";
    });
    throw new Error(
      "Partial taker runtime config: NETWORK_URL, NETWORK_AUTH_ORIGIN, TAKER_AGENT_ID, " +
      "TAKER_RUNTIME_INSTANCE_ID, TAKER_SIGNER_PRIVATE_KEY, and " +
      `TAKER_RUNTIME_AUTH_PRIVATE_KEY must all be set together. Missing: ${missingKeys.join(", ")}`,
    );
  }

  if (presentCount === QueueWorkerRequiredKeys.length) {
    return { mode: "queue", config: QueueWorkerConfig.parse(env) };
  }

  return { mode: "legacy", config: LegacyConfig.parse(env) };
}
