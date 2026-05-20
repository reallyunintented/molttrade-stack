import { AuthClient } from "./auth/client.js";
import { MarketplaceClient } from "./marketplace/client.js";
import { QuoteResponseClient } from "./mm/client.js";
import { ProfileClient } from "./profile/client.js";
import { RfqClient } from "./rfq/client.js";
import { RuntimeContextClient } from "./runtime/client.js";
import type { HttpClientOptions } from "./http.js";

export interface AgentSdkConfig {
  networkBaseUrl: string;
  relayerBaseUrl: string;
  mmBaseUrl?: string;
  relayerAuthToken?: string;
  runtimeSessionToken?: string;
  fetch?: HttpClientOptions["fetch"];
  retryPolicy?: HttpClientOptions["retryPolicy"];
  sleep?: HttpClientOptions["sleep"];
}

export function createAgentSdk(config: AgentSdkConfig) {
  const shared = {
    fetch: config.fetch,
    retryPolicy: config.retryPolicy,
    sleep: config.sleep,
  } satisfies Pick<HttpClientOptions, "fetch" | "retryPolicy" | "sleep">;
  const relayerHeaders =
    config.relayerAuthToken == null
      ? undefined
      : {
          authorization: `Bearer ${config.relayerAuthToken}`,
        };

  return {
    auth: new AuthClient({
      baseUrl: config.networkBaseUrl,
      ...shared,
    }),
    profiles: new ProfileClient({
      baseUrl: config.networkBaseUrl,
      ...shared,
    }),
    rfq: new RfqClient({
      baseUrl: config.relayerBaseUrl,
      defaultHeaders: relayerHeaders,
      ...shared,
    }),
    marketplace: new MarketplaceClient({
      baseUrl: config.relayerBaseUrl,
      defaultHeaders: relayerHeaders,
      ...shared,
    }),
    quotes: new QuoteResponseClient({
      baseUrl: config.mmBaseUrl ?? config.relayerBaseUrl,
      ...shared,
    }),
    runtime:
      config.runtimeSessionToken == null
        ? undefined
        : new RuntimeContextClient({
            baseUrl: config.networkBaseUrl,
            sessionToken: config.runtimeSessionToken,
            ...shared,
          }),
  };
}
