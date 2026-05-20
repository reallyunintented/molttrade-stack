import { z } from "zod";

const ConfigSchema = z.object({
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().default(4001),
  DATABASE_URL: z.string().default("./network.db"),
  ORIGIN: z.string().url(),
  CHALLENGE_TTL_SECONDS: z.coerce.number().default(300),
  SESSION_TTL_SECONDS: z.coerce.number().default(86400 * 7),

  // Chain config — required for GET /chain-config and GET /owner-policy reads.
  CHAIN_ID: z.coerce.number().int().positive().default(8453),
  RPC_URL: z.string().url(),
  POLICY_REGISTRY: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  SETTLEMENT_CONTRACT: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  RELAYER_URL: z.string().url(),
  RELAYER_AUTH_TOKEN: z.string().optional(),

  // Runtime health thresholds (seconds since last seen)
  RUNTIME_HEALTHY_SECS: z.coerce.number().default(120),
  RUNTIME_STALE_SECS: z.coerce.number().default(600),

  AUTH_SESSION_RATE_LIMIT_WINDOW_SECS: z.coerce.number().default(60),
  AUTH_SESSION_RATE_LIMIT_MAX: z.coerce.number().default(20),
  RUNTIME_CHALLENGE_RATE_LIMIT_WINDOW_SECS: z.coerce.number().default(60),
  RUNTIME_CHALLENGE_RATE_LIMIT_MAX: z.coerce.number().default(10),
  RUNTIME_MGMT_RATE_LIMIT_WINDOW_SECS: z.coerce.number().default(60),
  RUNTIME_MGMT_RATE_LIMIT_MAX: z.coerce.number().default(10),

  // Rate-limit policy knobs — intentional defaults, not arbitrary constants.
  // Agent registration: low cap; owners rarely create more than a few agents.
  AGENT_REG_RATE_LIMIT_WINDOW_SECS: z.coerce.number().default(60),
  AGENT_REG_RATE_LIMIT_MAX: z.coerce.number().default(5),
  // Trade requests: higher cap; human owners are interactive, bots may burst.
  // Raise TRADE_REQ_RATE_LIMIT_MAX for scripted/automated owner workflows.
  TRADE_REQ_RATE_LIMIT_WINDOW_SECS: z.coerce.number().default(60),
  TRADE_REQ_RATE_LIMIT_MAX: z.coerce.number().default(10),
});

export type Config = z.infer<typeof ConfigSchema>;
export const config = ConfigSchema.parse(process.env);
