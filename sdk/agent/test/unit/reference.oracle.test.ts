import { describe, expect, it } from "vitest";

import { OracleMarketReferenceProvider } from "../../src/reference/oracle.js";

const BASE_WETH = "0x4200000000000000000000000000000000000006";
const BASE_CBBTC = "0xcbb7c0000ab88b473b1f5afd9ea1f4f3dd4f3f7e";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ETH_USD_FEED = "0x1111111111111111111111111111111111111111";
const BTC_USD_FEED = "0x2222222222222222222222222222222222222222";

function createOraclePublicClient() {
  const feeds = {
    [ETH_USD_FEED.toLowerCase()]: {
      decimals: 8,
      answer: 3500_00000000n,
      updatedAt: 1_800_000_200n,
    },
    [BTC_USD_FEED.toLowerCase()]: {
      decimals: 8,
      answer: 70000_00000000n,
      updatedAt: 1_800_000_150n,
    },
  } as const;

  return {
    readContract: async (args: unknown) => {
      const call = args as { address: string; functionName: string };
      const feed = feeds[call.address.toLowerCase() as keyof typeof feeds];
      if (!feed) {
        throw new Error(`unexpected feed ${call.address}`);
      }
      if (call.functionName === "decimals") {
        return feed.decimals;
      }
      if (call.functionName === "latestRoundData") {
        return {
          answer: feed.answer,
          updatedAt: feed.updatedAt,
        };
      }
      throw new Error(`unexpected function ${call.functionName}`);
    },
  };
}

function createProvider() {
  return new OracleMarketReferenceProvider({
    publicClient: createOraclePublicClient(),
    config: {
      referenceChainId: 1,
      assets: [
        {
          chainId: 8453,
          token: BASE_WETH,
          assetId: "WETH",
          kind: "wrapped",
          referenceAssetId: "ETH",
        },
        {
          chainId: 8453,
          token: BASE_CBBTC,
          assetId: "cbBTC",
          kind: "wrapped",
          referenceAssetId: "BTC",
        },
        {
          chainId: 8453,
          token: BASE_USDC,
          assetId: "USDC",
          kind: "stable",
          pegReferenceAssetId: "USD",
        },
      ],
      feeds: [
        {
          baseAssetId: "ETH",
          quoteAssetId: "USD",
          feedAddress: ETH_USD_FEED,
        },
        {
          baseAssetId: "BTC",
          quoteAssetId: "USD",
          feedAddress: BTC_USD_FEED,
        },
      ],
      composeThroughAssets: ["USD"],
    },
  });
}

describe("OracleMarketReferenceProvider", () => {
  it("resolves a direct fair-value reference through wrapped and pegged assets", async () => {
    const provider = createProvider();

    const snapshot = await provider.getReference({
      chainId: 8453,
      sellToken: BASE_WETH,
      buyToken: BASE_USDC,
      sellAmount: "1000000000000000000",
      venue: "marketplace",
    });

    expect(snapshot).toMatchObject({
      source: "oracle:direct:ETH/USD@1",
      sellToken: BASE_WETH,
      buyToken: BASE_USDC,
      referencePrice: "3500",
      observedAt: 1_800_000_200,
    });
  });

  it("resolves inverse fair-value references", async () => {
    const provider = createProvider();

    const snapshot = await provider.getReference({
      chainId: 8453,
      sellToken: BASE_USDC,
      buyToken: BASE_WETH,
      sellAmount: "3500000000",
      venue: "rfq",
    });

    expect(snapshot?.source).toBe("oracle:inverse:ETH/USD@1");
    expect(snapshot?.referencePrice).toBe("0.000285714285714285");
  });

  it("resolves composed ETH/BTC fair-value references via USD anchors", async () => {
    const provider = createProvider();

    const snapshot = await provider.getReference({
      chainId: 8453,
      sellToken: BASE_WETH,
      buyToken: BASE_CBBTC,
      sellAmount: "1000000000000000000",
      venue: "marketplace",
    });

    expect(snapshot).toMatchObject({
      source: "oracle:compose:eth/btc:via:usd@1",
      referencePrice: "0.05",
      observedAt: 1_800_000_150,
    });
  });

  it("returns null when the pair cannot be resolved from configured assets and feeds", async () => {
    const provider = createProvider();

    const snapshot = await provider.getReference({
      chainId: 8453,
      sellToken: BASE_CBBTC,
      buyToken: "0x9999999999999999999999999999999999999999",
      sellAmount: "100000000",
      venue: "marketplace",
    });

    expect(snapshot).toBeNull();
  });
});
