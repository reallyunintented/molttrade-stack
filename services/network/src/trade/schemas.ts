import { z } from "zod";

import { AddressSchema, TimestampSchema, UuidSchema } from "../shared/primitives.js";

const RFQStatusStateSchema = z.enum([
  "quoted",
  "accepted",
  "submitted",
  "settled",
  "failed",
  "expired",
]);

const RFQStatusLikeSchema = z
  .object({
    state: RFQStatusStateSchema,
  })
  .passthrough();

export const CreateTradeRequestBodySchema = z.object({
  requesterAgentId: UuidSchema,
  routeKind: z.literal("direct_peer"),
  targetAgentId: UuidSchema,
  targetOwnerAddress: AddressSchema,
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sellAmount: z.string().regex(/^\d+$/),
  minBuyAmount: z.string().regex(/^\d+$/),
  expiresInSeconds: z.number().int().min(10).max(86400),
  note: z.string().max(500).optional(),
});

export const DispatchTradeRequestBodySchema = z.object({
  relayerRequestId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  quote: z.object({
    quoteId: UuidSchema,
    makerOwnerAddress: AddressSchema,
    makerAgentId: UuidSchema.optional(),
    quotedSellAmount: z.string().regex(/^\d+$/),
    quotedBuyAmount: z.string().regex(/^\d+$/),
    rfqStatus: RFQStatusLikeSchema,
    expiresAt: TimestampSchema,
  }),
});

export const UpdateTradeQuoteStatusBodySchema = z.object({
  rfqStatus: RFQStatusLikeSchema,
});

export const RfqPendingBodySchema = z.object({
  relayerQuoteId: UuidSchema,
});

export const RfqClearedBodySchema = z.object({
  relayerQuoteId: UuidSchema,
});

export const QuoteParametersBodySchema = z.object({
  quotedBuyAmount: z.string().regex(/^\d+$/),
  expiresInSeconds: z.number().int().min(10).max(300),
});

export const RuntimeTradeActionsQuerySchema = z.object({
  agentId: UuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
