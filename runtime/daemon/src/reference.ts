import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  OracleMarketReferenceConfigSchema,
  OracleMarketReferenceProvider,
  StaticMarketReferenceMapSchema,
  StaticMarketReferenceProvider,
  type MinimalPublicClient,
  type MarketReferenceProvider,
} from "@molttrade/agent-sdk";

import type { DaemonConfig } from "./config.js";

export async function createDaemonMarketReferenceProvider(
  config: Pick<
    DaemonConfig,
    "MARKET_REFERENCE_PROVIDER" | "MARKET_REFERENCE_STATIC_FILE" | "MARKET_REFERENCE_ORACLE_FILE"
  >,
  marketReferencePublicClient?: MinimalPublicClient,
): Promise<MarketReferenceProvider | undefined> {
  if (config.MARKET_REFERENCE_PROVIDER === "none") {
    return undefined;
  }

  if (config.MARKET_REFERENCE_PROVIDER === "static") {
    const filePath = path.resolve(config.MARKET_REFERENCE_STATIC_FILE!);
    const raw = await readFile(filePath, "utf8");
    return new StaticMarketReferenceProvider(StaticMarketReferenceMapSchema.parse(JSON.parse(raw)));
  }

  if (!marketReferencePublicClient) {
    throw new Error("oracle market reference provider requires a reference public client");
  }

  const filePath = path.resolve(config.MARKET_REFERENCE_ORACLE_FILE!);
  const raw = await readFile(filePath, "utf8");
  return new OracleMarketReferenceProvider({
    config: OracleMarketReferenceConfigSchema.parse(JSON.parse(raw)),
    publicClient: marketReferencePublicClient,
  });
}
