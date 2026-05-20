import type { MarketReferenceProvider } from "./provider.js";
import { buildMarketReferenceKey } from "./provider.js";
import { StaticMarketReferenceMapSchema } from "./schemas.js";
import type {
  MarketReferenceRequest,
  MarketReferenceSnapshot,
  StaticMarketReferenceEntry,
  StaticMarketReferenceMap,
} from "./types.js";

function normalizeEntries(entries: StaticMarketReferenceMap): Record<string, StaticMarketReferenceEntry> {
  const normalized: Record<string, StaticMarketReferenceEntry> = {};

  for (const [key, value] of Object.entries(entries)) {
    const [chainId, sellToken, buyToken] = key.split(":");
    if (chainId && sellToken && buyToken) {
      normalized[buildMarketReferenceKey(Number(chainId), sellToken, buyToken)] = value;
      continue;
    }
    normalized[key.toLowerCase()] = value;
  }

  return normalized;
}

export class StaticMarketReferenceProvider implements MarketReferenceProvider {
  private readonly entries: Record<string, StaticMarketReferenceEntry>;

  constructor(entries: StaticMarketReferenceMap) {
    this.entries = normalizeEntries(StaticMarketReferenceMapSchema.parse(entries));
  }

  async getReference(request: MarketReferenceRequest): Promise<MarketReferenceSnapshot | null> {
    const key = buildMarketReferenceKey(request.chainId, request.sellToken, request.buyToken);
    const entry = this.entries[key];
    if (!entry) {
      return null;
    }

    const routeQuote =
      entry.routeQuote?.sellAmount === request.sellAmount
        ? entry.routeQuote
        : undefined;

    return {
      source: entry.source,
      sellToken: request.sellToken,
      buyToken: request.buyToken,
      referencePrice: entry.referencePrice,
      observedAt: entry.observedAt,
      routeQuote,
    };
  }
}
