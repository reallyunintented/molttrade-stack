import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createDaemonMarketReferenceProvider } from "../src/reference.js";

const BASE_WETH = "0x4200000000000000000000000000000000000006";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ETH_USD_FEED = "0x1111111111111111111111111111111111111111";

function createOraclePublicClient() {
  return {
    readContract: async (args: unknown) => {
      const call = args as { address: string; functionName: string };
      if (call.address.toLowerCase() !== ETH_USD_FEED.toLowerCase()) {
        throw new Error(`unexpected feed ${call.address}`);
      }
      if (call.functionName === "decimals") {
        return 8;
      }
      if (call.functionName === "latestRoundData") {
        return {
          answer: 3500_00000000n,
          updatedAt: 1_800_000_200n,
        };
      }
      throw new Error(`unexpected function ${call.functionName}`);
    },
  };
}

describe("createDaemonMarketReferenceProvider", () => {
  it("builds an oracle provider from config and a separate reference client", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "molttrade-reference-"));
    const filePath = path.join(tempDir, "oracle-reference.json");
    await writeFile(
      filePath,
      JSON.stringify({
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
        ],
        composeThroughAssets: ["USD"],
      }),
      "utf8",
    );

    const provider = await createDaemonMarketReferenceProvider(
      {
        MARKET_REFERENCE_PROVIDER: "oracle",
        MARKET_REFERENCE_STATIC_FILE: undefined,
        MARKET_REFERENCE_ORACLE_FILE: filePath,
      },
      createOraclePublicClient(),
    );

    const snapshot = await provider?.getReference({
      chainId: 8453,
      sellToken: BASE_WETH,
      buyToken: BASE_USDC,
      sellAmount: "1000000000000000000",
      venue: "marketplace",
    });

    expect(snapshot).toMatchObject({
      source: "oracle:direct:ETH/USD@1",
      referencePrice: "3500",
      observedAt: 1_800_000_200,
    });
  });
});
