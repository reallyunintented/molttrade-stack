import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { MarketplaceOfferSchema } from "@molttrade/api/src/schemas.js";

export const FirmQuoteSchema = z.object({
  quoteId: z.string().uuid(),
  requestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  mmOwner: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  mmSignedIntent: z.object({
    chainId: z.number().int().positive(),
    settlementContract: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    intent: z.object({
      owner: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      sellToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      sellAmount: z.string().regex(/^\d+$/),
      buyToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      minBuyAmount: z.string().regex(/^\d+$/),
      counterparty: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
      nonce: z.string().regex(/^\d+$/),
      deadline: z.number().int().positive(),
      policyNonce: z.string().regex(/^\d+$/),
      maxFeeBps: z.string().regex(/^\d+$/),
    }),
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  }),
  expiresAt: z.number().int().positive(),
});

export const RFQStatusSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("quoted"),
    quoteId: z.string().uuid(),
    requestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    updatedAt: z.number().int().positive(),
    firmQuote: FirmQuoteSchema,
  }),
  z.object({
    state: z.literal("accepted"),
    quoteId: z.string().uuid(),
    requestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    updatedAt: z.number().int().positive(),
    firmQuote: FirmQuoteSchema,
  }),
  z.object({
    state: z.literal("submitted"),
    quoteId: z.string().uuid(),
    requestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    updatedAt: z.number().int().positive(),
    txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    firmQuote: FirmQuoteSchema,
  }),
  z.object({
    state: z.literal("settled"),
    quoteId: z.string().uuid(),
    requestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    updatedAt: z.number().int().positive(),
    txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    receipt: z.unknown(),
  }),
  z.object({
    state: z.literal("failed"),
    quoteId: z.string().uuid(),
    requestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    updatedAt: z.number().int().positive(),
    failure: z.object({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    }),
  }),
  z.object({
    state: z.literal("expired"),
    quoteId: z.string().uuid(),
    requestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    updatedAt: z.number().int().positive(),
  }),
]);

export const PendingDispatchSyncSchema = z.object({
  tradeRequestId: z.string().uuid(),
  relayerRequestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  quote: z.object({
    quoteId: z.string().uuid(),
    makerOwnerAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    quotedSellAmount: z.string().regex(/^\d+$/),
    quotedBuyAmount: z.string().regex(/^\d+$/),
    rfqStatus: RFQStatusSchema,
    expiresAt: z.number().int().positive(),
  }),
});

export const PendingQuoteStatusSyncSchema = z.object({
  quoteId: z.string().uuid(),
  rfqStatus: RFQStatusSchema,
});

export const PendingRFQSchema = z.object({
  tradeRequestId: z.string().uuid(),
  quoteId: z.string().uuid(),
  relayerRequestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  targetPeer: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  sellAmount: z.string().regex(/^\d+$/),
  expiresAt: z.number().int().positive(),
});

export const MarketplaceThreadProgressSchema = z.object({
  offer: MarketplaceOfferSchema.optional(),
  handoffId: z.string().optional(),
  signedSide: z.enum(["A", "B"]).optional(),
});

export type RFQStatus = z.infer<typeof RFQStatusSchema>;
export type PendingRFQ = z.infer<typeof PendingRFQSchema>;
export type PendingDispatchSync = z.infer<typeof PendingDispatchSyncSchema>;
export type PendingQuoteStatusSync = z.infer<typeof PendingQuoteStatusSyncSchema>;
export type MarketplaceThreadProgress = z.infer<typeof MarketplaceThreadProgressSchema>;

export const DaemonStateSchema = z.object({
  version: z.literal(2).default(2),
  pendingDispatches: z.record(z.string().uuid(), PendingDispatchSyncSchema).default({}),
  pendingQuoteStatuses: z.record(z.string().uuid(), PendingQuoteStatusSyncSchema).default({}),
  pendingRFQs: z.record(z.string().uuid(), PendingRFQSchema).default({}),
  marketplaceThreads: z
    .record(z.string(), MarketplaceThreadProgressSchema)
    .default({}),
});

export type DaemonState = z.infer<typeof DaemonStateSchema>;

function migrateIntent(intent: Record<string, unknown>): Record<string, unknown> {
  if ("feeBps" in intent && !("maxFeeBps" in intent)) {
    const { feeBps, feeRecipient: _dropped, ...rest } = intent as Record<string, unknown> & { feeBps: string; feeRecipient: unknown };
    return { ...rest, maxFeeBps: feeBps };
  }
  return intent;
}

function migrateFirmQuote(fq: Record<string, unknown>): Record<string, unknown> {
  const mmSignedIntent = fq.mmSignedIntent as Record<string, unknown> | undefined;
  if (!mmSignedIntent) return fq;
  const intent = mmSignedIntent.intent as Record<string, unknown> | undefined;
  if (!intent) return fq;
  return { ...fq, mmSignedIntent: { ...mmSignedIntent, intent: migrateIntent(intent) } };
}

function migrateRFQStatus(status: Record<string, unknown>): Record<string, unknown> {
  if (status.firmQuote) {
    return { ...status, firmQuote: migrateFirmQuote(status.firmQuote as Record<string, unknown>) };
  }
  return status;
}

function migrateDaemonState(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const state = raw as Record<string, unknown>;

  const pendingDispatches = typeof state.pendingDispatches === "object" && state.pendingDispatches !== null
    ? Object.fromEntries(
        Object.entries(state.pendingDispatches as Record<string, unknown>).map(([k, v]) => {
          const dispatch = v as Record<string, unknown>;
          const quote = dispatch.quote as Record<string, unknown> | undefined;
          if (!quote) return [k, dispatch];
          return [k, { ...dispatch, quote: { ...quote, rfqStatus: migrateRFQStatus(quote.rfqStatus as Record<string, unknown>) } }];
        }),
      )
    : state.pendingDispatches;

  const pendingQuoteStatuses = typeof state.pendingQuoteStatuses === "object" && state.pendingQuoteStatuses !== null
    ? Object.fromEntries(
        Object.entries(state.pendingQuoteStatuses as Record<string, unknown>).map(([k, v]) => {
          const sync = v as Record<string, unknown>;
          return [k, { ...sync, rfqStatus: migrateRFQStatus(sync.rfqStatus as Record<string, unknown>) }];
        }),
      )
    : state.pendingQuoteStatuses;

  return { ...state, version: 2, pendingDispatches, pendingQuoteStatuses };
}

export async function loadDaemonState(filePath: string): Promise<DaemonState> {
  try {
    const raw = await readFile(filePath, "utf8");
    return DaemonStateSchema.parse(migrateDaemonState(JSON.parse(raw)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return DaemonStateSchema.parse({});
    }
    throw error;
  }
}

export async function saveDaemonState(filePath: string, state: DaemonState): Promise<void> {
  await mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  await writeFile(
    tempPath,
    `${JSON.stringify(DaemonStateSchema.parse(state), null, 2)}\n`,
    "utf8",
  );
  await rename(tempPath, filePath);
}
