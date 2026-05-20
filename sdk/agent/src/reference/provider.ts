import type { MarketReferenceRequest, MarketReferenceSnapshot } from "./types.js";

export interface MarketReferenceProvider {
  getReference(request: MarketReferenceRequest): Promise<MarketReferenceSnapshot | null>;
}

export function buildMarketReferenceKey(
  chainId: number,
  sellToken: string,
  buyToken: string,
): string {
  return `${chainId}:${sellToken.toLowerCase()}:${buyToken.toLowerCase()}`;
}
