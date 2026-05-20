import { z } from "zod";

const AddressSchema = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const AmountStringSchema = z.string().regex(/^\d+$/);
const DecimalStringSchema = z.string().regex(/^\d+(?:\.\d+)?$/);
const AssetIdSchema = z.string().trim().min(1).max(64);

export const MarketReferenceVenueSchema = z.enum(["rfq", "marketplace"]);

export const MarketReferenceRequestSchema = z.object({
  chainId: z.number().int().positive(),
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  sellAmount: AmountStringSchema,
  venue: MarketReferenceVenueSchema,
  maxAgeSeconds: z.number().int().positive().optional(),
});

export const MarketReferenceRouteQuoteSchema = z.object({
  sellAmount: AmountStringSchema,
  expectedBuyAmount: AmountStringSchema,
});

export const MarketReferenceSnapshotSchema = z.object({
  source: z.string().min(1).max(120),
  sellToken: AddressSchema,
  buyToken: AddressSchema,
  referencePrice: DecimalStringSchema,
  observedAt: z.number().int().positive(),
  routeQuote: MarketReferenceRouteQuoteSchema.optional(),
});

export const MarketReferenceEvaluationSchema = z.object({
  stale: z.boolean(),
  deviationBps: z.number().nonnegative().optional(),
  proposedPrice: DecimalStringSchema.optional(),
});

export const StaticMarketReferenceEntrySchema = z.object({
  source: z.string().min(1).max(120).default("static"),
  referencePrice: DecimalStringSchema,
  observedAt: z.number().int().positive(),
  routeQuote: MarketReferenceRouteQuoteSchema.optional(),
});

export const StaticMarketReferenceMapSchema = z.record(StaticMarketReferenceEntrySchema);

export const MarketReferenceAssetKindSchema = z.enum([
  "native",
  "wrapped",
  "stable",
  "derivative",
]);

export const MarketReferenceAssetDescriptorSchema = z.object({
  chainId: z.number().int().positive(),
  token: AddressSchema,
  assetId: AssetIdSchema,
  kind: MarketReferenceAssetKindSchema,
  referenceAssetId: AssetIdSchema.optional(),
  pegReferenceAssetId: AssetIdSchema.optional(),
});

export const OracleMarketReferenceFeedSchema = z.object({
  baseAssetId: AssetIdSchema,
  quoteAssetId: AssetIdSchema,
  feedAddress: AddressSchema,
});

export const OracleMarketReferenceConfigSchema = z.object({
  referenceChainId: z.number().int().positive(),
  assets: z.array(MarketReferenceAssetDescriptorSchema).min(1),
  feeds: z.array(OracleMarketReferenceFeedSchema).min(1),
  composeThroughAssets: z.array(AssetIdSchema).default([]),
});
