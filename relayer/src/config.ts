import { z } from "zod";

const AddressString = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

function parsePeerUrls(value: string): Record<string, string> {
  const trimmed = value.trim();
  if (!trimmed) {
    return {};
  }

  return Object.fromEntries(
    trimmed.split(",").map((entry) => {
      const [peerOwner, baseUrl] = entry.split("=").map((item) => item.trim());
      const parsedPeer = AddressString.parse(peerOwner).toLowerCase();
      const parsedUrl = z.string().url().parse(baseUrl);
      return [parsedPeer, parsedUrl];
    }),
  );
}

export const Config = z.object({
  HOST: z.string().default("127.0.0.1"),
  RPC_URL: z.string().url(),
  RELAYER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  SETTLEMENT_CONTRACT: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  POLICY_REGISTRY: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  MM_ALLOWLIST: z
    .string()
    .transform((value) => value.split(",").map((item) => item.trim().toLowerCase())),
  TOKEN_ALLOWLIST: z
    .string()
    .default(
      [
        "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
        "0x4200000000000000000000000000000000000006",
      ].join(","),
    )
    .transform((value) => value.split(",").map((item) => item.trim().toLowerCase())),
  CHAIN_ID: z.coerce.number().default(8453),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().default("./relayer.db"),
  CLOCK_GRACE_SECONDS: z.coerce.number().default(30),
  FINALITY_BLOCKS: z.coerce.number().default(2),
  GAS_BUMP_THRESHOLD_MS: z.coerce.number().default(15_000),
  TX_MAX_LIFETIME_MS: z.coerce.number().default(300_000),
  RELAYER_AUTH_TOKEN: z.string().regex(/^[0-9a-f]{64}$/),
  MAKER_AUTH_TOKEN: z.string().regex(/^[0-9a-f]{64}$/),
  RELAYER_FAULT_INJECTION: z.enum(["after_submit_before_watcher"]).optional(),
  MAX_RFQ_SELL_AMOUNT_WEI: z.string().regex(/^\d*$/).optional(),
  RFQ_RATE_LIMIT_WINDOW_SECS: z.coerce.number().int().positive().default(60),
  RFQ_RATE_LIMIT_MAX_PER_WINDOW: z.coerce.number().int().positive().default(10),
});

export type Config = z.infer<typeof Config>;

export const config = Config.parse(process.env);
