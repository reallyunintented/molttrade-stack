import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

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
export type PendingRFQ = z.infer<typeof PendingRFQSchema>;

export const PersistentWorkerStateSchema = z.object({
  pendingDispatches: z.record(z.string().uuid(), PendingDispatchSyncSchema).default({}),
  pendingQuoteStatuses: z.record(z.string().uuid(), PendingQuoteStatusSyncSchema).default({}),
  pendingRFQs: z.record(z.string().uuid(), PendingRFQSchema).default({}),
});

export type RFQStatus = z.infer<typeof RFQStatusSchema>;
export type PendingDispatchSync = z.infer<typeof PendingDispatchSyncSchema>;
export type PendingQuoteStatusSync = z.infer<typeof PendingQuoteStatusSyncSchema>;
export type PersistentWorkerState = z.infer<typeof PersistentWorkerStateSchema>;

export async function loadPersistentState(filePath: string): Promise<PersistentWorkerState> {
  try {
    const raw = await readFile(filePath, "utf8");
    return PersistentWorkerStateSchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { pendingDispatches: {}, pendingQuoteStatuses: {}, pendingRFQs: {} };
    }
    throw error;
  }
}

export async function savePersistentState(
  filePath: string,
  state: PersistentWorkerState,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  await writeFile(
    tempPath,
    `${JSON.stringify(PersistentWorkerStateSchema.parse(state), null, 2)}\n`,
    "utf8",
  );
  await rename(tempPath, filePath);
}
