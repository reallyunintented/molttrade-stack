import type { MinimalPublicClient } from "../chain/reads.js";
import { readAggregatorDecimals, readAggregatorLatestRoundData } from "../chain/reads.js";
import type { MarketReferenceProvider } from "./provider.js";
import { OracleMarketReferenceConfigSchema } from "./schemas.js";
import type {
  MarketReferenceAssetDescriptor,
  MarketReferenceRequest,
  MarketReferenceSnapshot,
  OracleMarketReferenceConfig,
  OracleMarketReferenceFeed,
} from "./types.js";

const DECIMAL_PRECISION = 18;

type RationalPrice = {
  numerator: bigint;
  denominator: bigint;
  observedAt: number;
  derivationPath: string[];
  source: string;
};

function normalizeAssetId(value: string): string {
  return value.trim().toLowerCase();
}

function buildAssetKey(chainId: number, token: string): string {
  return `${chainId}:${token.toLowerCase()}`;
}

function buildPairKey(baseAssetId: string, quoteAssetId: string): string {
  return `${normalizeAssetId(baseAssetId)}/${normalizeAssetId(quoteAssetId)}`;
}

function trimTrailingZeros(value: string): string {
  if (!value.includes(".")) {
    const trimmed = value.replace(/0+$/, "");
    return trimmed.length > 0 ? trimmed : "0";
  }
  return value.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
}

function formatScaledDecimal(value: bigint, decimals: number): string {
  if (decimals === 0) return value.toString();

  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const unit = 10n ** BigInt(decimals);
  const whole = absolute / unit;
  const fraction = absolute % unit;

  if (fraction === 0n) {
    return `${negative ? "-" : ""}${whole.toString()}`;
  }

  const paddedFraction = fraction.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${trimTrailingZeros(paddedFraction)}`;
}

function formatRational(numerator: bigint, denominator: bigint): string | null {
  if (numerator <= 0n || denominator <= 0n) return null;
  const scaled =
    (numerator * (10n ** BigInt(DECIMAL_PRECISION))) / denominator;
  if (scaled <= 0n) return null;
  return formatScaledDecimal(scaled, DECIMAL_PRECISION);
}

function resolveReferenceAssetId(asset: MarketReferenceAssetDescriptor): string {
  return normalizeAssetId(asset.referenceAssetId ?? asset.pegReferenceAssetId ?? asset.assetId);
}

function combinePrice(
  left: RationalPrice,
  right: RationalPrice,
  args: { numeratorLeft: bigint; denominatorLeft: bigint; numeratorRight: bigint; denominatorRight: bigint },
  source: string,
): RationalPrice | null {
  const numerator = args.numeratorLeft * args.denominatorRight;
  const denominator = args.denominatorLeft * args.numeratorRight;
  if (numerator <= 0n || denominator <= 0n) return null;

  return {
    numerator,
    denominator,
    observedAt: Math.min(left.observedAt, right.observedAt),
    derivationPath: [...left.derivationPath, ...right.derivationPath],
    source,
  };
}

export class OracleMarketReferenceProvider implements MarketReferenceProvider {
  private readonly publicClient: MinimalPublicClient;
  private readonly referenceChainId: number;
  private readonly assetsByKey = new Map<string, MarketReferenceAssetDescriptor>();
  private readonly feedsByPair = new Map<string, OracleMarketReferenceFeed>();
  private readonly composeThroughAssets: string[];
  private readonly decimalsCache = new Map<string, number>();

  constructor(args: {
    config: OracleMarketReferenceConfig;
    publicClient: MinimalPublicClient;
  }) {
    const config = OracleMarketReferenceConfigSchema.parse(args.config);
    this.publicClient = args.publicClient;
    this.referenceChainId = config.referenceChainId;
    this.composeThroughAssets = config.composeThroughAssets.map(normalizeAssetId);

    for (const asset of config.assets) {
      this.assetsByKey.set(buildAssetKey(asset.chainId, asset.token), asset);
    }
    for (const feed of config.feeds) {
      this.feedsByPair.set(buildPairKey(feed.baseAssetId, feed.quoteAssetId), feed);
    }
  }

  async getReference(request: MarketReferenceRequest): Promise<MarketReferenceSnapshot | null> {
    const sellAsset = this.assetsByKey.get(buildAssetKey(request.chainId, request.sellToken));
    const buyAsset = this.assetsByKey.get(buildAssetKey(request.chainId, request.buyToken));
    if (!sellAsset || !buyAsset) {
      return null;
    }

    const sellReferenceAssetId = resolveReferenceAssetId(sellAsset);
    const buyReferenceAssetId = resolveReferenceAssetId(buyAsset);

    const price = await this.resolvePrice(sellReferenceAssetId, buyReferenceAssetId);
    if (!price) {
      return null;
    }

    const referencePrice = formatRational(price.numerator, price.denominator);
    if (!referencePrice) {
      return null;
    }

    return {
      source: price.source,
      sellToken: request.sellToken,
      buyToken: request.buyToken,
      referencePrice,
      observedAt: price.observedAt,
    };
  }

  private async resolvePrice(
    baseAssetId: string,
    quoteAssetId: string,
  ): Promise<RationalPrice | null> {
    if (baseAssetId === quoteAssetId) {
      return null;
    }

    const direct = await this.readDirectOrInverse(baseAssetId, quoteAssetId);
    if (direct) {
      return direct;
    }

    for (const anchorAssetId of this.composeThroughAssets) {
      if (anchorAssetId === baseAssetId || anchorAssetId === quoteAssetId) {
        continue;
      }
      const left = await this.readDirectOrInverse(baseAssetId, anchorAssetId);
      if (!left) continue;
      const right = await this.readDirectOrInverse(quoteAssetId, anchorAssetId);
      if (!right) continue;

      return combinePrice(
        left,
        right,
        {
          numeratorLeft: left.numerator,
          denominatorLeft: left.denominator,
          numeratorRight: right.numerator,
          denominatorRight: right.denominator,
        },
        `oracle:compose:${baseAssetId}/${quoteAssetId}:via:${anchorAssetId}@${this.referenceChainId}`,
      );
    }

    return null;
  }

  private async readDirectOrInverse(
    baseAssetId: string,
    quoteAssetId: string,
  ): Promise<RationalPrice | null> {
    const directFeed = this.feedsByPair.get(buildPairKey(baseAssetId, quoteAssetId));
    if (directFeed) {
      const observation = await this.readFeed(directFeed);
      if (!observation) return null;
      return {
        numerator: observation.answer,
        denominator: 10n ** BigInt(observation.decimals),
        observedAt: observation.updatedAt,
        derivationPath: [`direct:${directFeed.baseAssetId}/${directFeed.quoteAssetId}`],
        source: `oracle:direct:${directFeed.baseAssetId}/${directFeed.quoteAssetId}@${this.referenceChainId}`,
      };
    }

    const inverseFeed = this.feedsByPair.get(buildPairKey(quoteAssetId, baseAssetId));
    if (!inverseFeed) {
      return null;
    }
    const observation = await this.readFeed(inverseFeed);
    if (!observation) return null;

    return {
      numerator: 10n ** BigInt(observation.decimals),
      denominator: observation.answer,
      observedAt: observation.updatedAt,
      derivationPath: [`inverse:${inverseFeed.baseAssetId}/${inverseFeed.quoteAssetId}`],
      source: `oracle:inverse:${inverseFeed.baseAssetId}/${inverseFeed.quoteAssetId}@${this.referenceChainId}`,
    };
  }

  private async readFeed(
    feed: OracleMarketReferenceFeed,
  ): Promise<{ answer: bigint; decimals: number; updatedAt: number } | null> {
    const cacheKey = feed.feedAddress.toLowerCase();
    const decimals =
      this.decimalsCache.get(cacheKey) ??
      (await readAggregatorDecimals(this.publicClient, feed.feedAddress as `0x${string}`));
    this.decimalsCache.set(cacheKey, decimals);

    const latestRound = await readAggregatorLatestRoundData(
      this.publicClient,
      feed.feedAddress as `0x${string}`,
    );
    if (latestRound.answer <= 0n || latestRound.updatedAt <= 0) {
      return null;
    }

    return {
      answer: latestRound.answer,
      decimals,
      updatedAt: latestRound.updatedAt,
    };
  }
}
