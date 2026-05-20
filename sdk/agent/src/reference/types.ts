import type { z } from "zod";

import {
  MarketReferenceAssetDescriptorSchema,
  MarketReferenceAssetKindSchema,
  MarketReferenceEvaluationSchema,
  OracleMarketReferenceConfigSchema,
  OracleMarketReferenceFeedSchema,
  MarketReferenceRequestSchema,
  MarketReferenceRouteQuoteSchema,
  MarketReferenceSnapshotSchema,
  MarketReferenceVenueSchema,
  StaticMarketReferenceEntrySchema,
  StaticMarketReferenceMapSchema,
} from "./schemas.js";

export type MarketReferenceVenue = z.infer<typeof MarketReferenceVenueSchema>;
export type MarketReferenceRequest = z.infer<typeof MarketReferenceRequestSchema>;
export type MarketReferenceRouteQuote = z.infer<typeof MarketReferenceRouteQuoteSchema>;
export type MarketReferenceSnapshot = z.infer<typeof MarketReferenceSnapshotSchema>;
export type MarketReferenceEvaluation = z.infer<typeof MarketReferenceEvaluationSchema>;
export type StaticMarketReferenceEntry = z.infer<typeof StaticMarketReferenceEntrySchema>;
export type StaticMarketReferenceMap = z.infer<typeof StaticMarketReferenceMapSchema>;
export type MarketReferenceAssetKind = z.infer<typeof MarketReferenceAssetKindSchema>;
export type MarketReferenceAssetDescriptor = z.infer<typeof MarketReferenceAssetDescriptorSchema>;
export type OracleMarketReferenceFeed = z.infer<typeof OracleMarketReferenceFeedSchema>;
export type OracleMarketReferenceConfig = z.infer<typeof OracleMarketReferenceConfigSchema>;
