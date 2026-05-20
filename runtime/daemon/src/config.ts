import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

const addressRegex = /^0x[0-9a-fA-F]{40}$/;
const privateKeyRegex = /^0x[0-9a-fA-F]{64}$/;

const booleanFlag = z.preprocess((value) => {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "") return undefined;
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
  }
  return value;
}, z.boolean());

const addressList = z.preprocess((value) => {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return value;
}, z.array(z.string().regex(addressRegex)));

const tokenCapMap = z.preprocess((value) => {
  if (value == null || value === "") return {};
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}, z.record(z.unknown()).transform((value, ctx) => {
  const normalized: Record<string, bigint> = {};

  for (const [tokenAddress, rawAmount] of Object.entries(value)) {
    if (!addressRegex.test(tokenAddress)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Invalid token address in MAX_SELL_AMOUNTS_PER_TOKEN: ${tokenAddress}`,
      });
      return z.NEVER;
    }

    let amountString: string | null = null;
    if (typeof rawAmount === "string") {
      amountString = rawAmount;
    } else if (typeof rawAmount === "number" && Number.isInteger(rawAmount) && rawAmount >= 0) {
      amountString = String(rawAmount);
    } else if (typeof rawAmount === "bigint") {
      amountString = rawAmount.toString();
    }

    if (!amountString || !/^\d+$/.test(amountString)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          `Invalid cap for ${tokenAddress} in MAX_SELL_AMOUNTS_PER_TOKEN; ` +
          "expected a non-negative integer string",
      });
      return z.NEVER;
    }

    normalized[tokenAddress.toLowerCase()] = BigInt(amountString);
  }

  return normalized;
}));

export const DaemonConfigSchema = z.object({
  // Chain
  RPC_URL: z.string().url(),
  CHAIN_ID: z.coerce.number().default(8453),
  SETTLEMENT_CONTRACT: z.string().regex(addressRegex),
  POLICY_REGISTRY: z.string().regex(addressRegex),

  // Keys (structural guardrail: owner private key absent — public address only)
  TAKER_OWNER_ADDRESS: z.string().regex(addressRegex),
  TAKER_SIGNER_PRIVATE_KEY: z.string().regex(privateKeyRegex),
  TAKER_RUNTIME_AUTH_PRIVATE_KEY: z.string().regex(privateKeyRegex),

  // Network + Relayer
  NETWORK_URL: z.string().url(),
  NETWORK_AUTH_ORIGIN: z.string().url(),
  TAKER_AGENT_ID: z.string().uuid(),
  TAKER_RUNTIME_INSTANCE_ID: z.string().uuid(),
  RELAYER_URL: z.string().url(),
  RELAYER_AUTH_TOKEN: z.string().regex(/^[0-9a-f]{64}$/),

  // Daemon behavior
  INTERVAL_MS: z.coerce.number().default(5000),
  HEARTBEAT_INTERVAL_MS: z.coerce.number().default(60_000),
  DAEMON_STATE_PATH: z.string().default(".daemon-state.json"),
  DAEMON_AUDIT_LOG_PATH: z.string().default(".daemon-audit.jsonl"),
  RFQ_ENABLED: booleanFlag.default(true),
  MARKETPLACE_ENABLED: booleanFlag.default(false),
  MARKETPLACE_POLL_INTERVAL_MS: z.coerce.number().positive().default(30_000),
  MARKET_REFERENCE_PROVIDER: z.enum(["none", "static", "oracle"]).default("none"),
  MARKET_REFERENCE_STATIC_FILE: z.string().optional(),
  MARKET_REFERENCE_ORACLE_FILE: z.string().optional(),
  MARKET_REFERENCE_RPC_URL: z.string().url().optional(),
  MARKET_REFERENCE_MAX_AGE_SECONDS: z.coerce.number().int().positive().optional(),
  MAX_EXTERNAL_PRICE_DEVIATION_BPS: z.coerce.number().int().nonnegative().optional(),

  // Decision engine
  DECISION_ENGINE: z.enum(["manual", "command"]).default("manual"),
  DECISION_COMMAND: z.string().optional(),
  DECISION_TIMEOUT_MS: z.coerce.number().default(30_000),
  DECISION_MANUAL_DIR: z.string().default(".daemon-decisions"),

  // Guardrails (optional)
  MAX_SELL_AMOUNTS_PER_TOKEN: tokenCapMap.default({}),
  ALLOWED_SELL_TOKENS: addressList,
  ALLOWED_BUY_TOKENS: addressList,
  ALLOWED_COUNTERPARTIES: addressList,
  MAX_PRICE_DEVIATION_BPS: z.coerce.number().int().nonnegative().optional(),

  // Health
  HEALTH_PORT: z.coerce.number().default(4100),
  HEALTH_HOST: z.string().default("127.0.0.1"),
});

export interface DaemonConfig extends z.infer<typeof DaemonConfigSchema> {
  TAKER_SIGNER_ADDRESS: `0x${string}`;
  TAKER_RUNTIME_AUTH_ADDRESS: `0x${string}`;
}

function normalizeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const normalized = { ...env };

  normalized.TAKER_AGENT_ID ??= env.AGENT_ID;
  normalized.TAKER_RUNTIME_INSTANCE_ID ??= env.RUNTIME_INSTANCE_ID;
  normalized.NETWORK_AUTH_ORIGIN ??= env.NETWORK_ORIGIN;

  if (!normalized.TAKER_OWNER_ADDRESS && env.TAKER_PRIVATE_KEY) {
    if (!privateKeyRegex.test(env.TAKER_PRIVATE_KEY)) {
      throw new Error("TAKER_PRIVATE_KEY must be a 32-byte hex private key");
    }
    normalized.TAKER_OWNER_ADDRESS = privateKeyToAccount(
      env.TAKER_PRIVATE_KEY as `0x${string}`,
    ).address;
  }

  return normalized;
}

export function parseDaemonConfig(env: NodeJS.ProcessEnv = process.env): DaemonConfig {
  const config = DaemonConfigSchema.parse(normalizeEnv(env));

  if (config.DECISION_ENGINE === "command" && !config.DECISION_COMMAND) {
    throw new Error("DECISION_ENGINE=command requires DECISION_COMMAND to be set");
  }
  if (config.MARKET_REFERENCE_PROVIDER === "static" && !config.MARKET_REFERENCE_STATIC_FILE) {
    throw new Error(
      "MARKET_REFERENCE_PROVIDER=static requires MARKET_REFERENCE_STATIC_FILE to be set",
    );
  }
  if (config.MARKET_REFERENCE_PROVIDER === "oracle" && !config.MARKET_REFERENCE_ORACLE_FILE) {
    throw new Error(
      "MARKET_REFERENCE_PROVIDER=oracle requires MARKET_REFERENCE_ORACLE_FILE to be set",
    );
  }

  const signerAddress = privateKeyToAccount(
    config.TAKER_SIGNER_PRIVATE_KEY as `0x${string}`,
  ).address;
  const authAddress = privateKeyToAccount(
    config.TAKER_RUNTIME_AUTH_PRIVATE_KEY as `0x${string}`,
  ).address;
  const ownerAddress = config.TAKER_OWNER_ADDRESS.toLowerCase();

  if (signerAddress.toLowerCase() === ownerAddress) {
    throw new Error("TAKER_SIGNER_PRIVATE_KEY must not map to TAKER_OWNER_ADDRESS");
  }
  if (authAddress.toLowerCase() === ownerAddress) {
    throw new Error("TAKER_RUNTIME_AUTH_PRIVATE_KEY must not map to TAKER_OWNER_ADDRESS");
  }

  return {
    ...config,
    TAKER_SIGNER_ADDRESS: signerAddress,
    TAKER_RUNTIME_AUTH_ADDRESS: authAddress,
  };
}
