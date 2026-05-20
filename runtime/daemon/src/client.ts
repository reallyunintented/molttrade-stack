import { MarketplaceClient } from "@molttrade/agent-sdk";

import type { DaemonConfig } from "./config.js";

export type DaemonMarketplaceClient = Pick<
  MarketplaceClient,
  | "heartbeat"
  | "getThreads"
  | "getThread"
  | "issueOffer"
  | "acceptOffer"
  | "createHandoff"
  | "getHandoff"
  | "signHandoff"
  | "getReputation"
  | "getBook"
  | "takeListing"
>;

export function createDaemonMarketplaceClient(
  config: Pick<DaemonConfig, "RELAYER_URL" | "RELAYER_AUTH_TOKEN">,
): DaemonMarketplaceClient {
  return new MarketplaceClient({
    baseUrl: config.RELAYER_URL,
    defaultHeaders: {
      authorization: `Bearer ${config.RELAYER_AUTH_TOKEN}`,
    },
  });
}
