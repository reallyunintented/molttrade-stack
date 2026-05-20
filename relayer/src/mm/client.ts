import {
  MMFirmQuoteSchema,
  RFQFailureSchema,
  type MMFirmQuote,
  type RFQRequest,
} from "../../../api/src/schemas.js";
import { normalizeAddress } from "../utils.js";

export interface MMClient {
  resolvePeerBaseUrl(peerOwner: string): string;
  sendRFQToMM(request: RFQRequest, options: { peerOwner: string }): Promise<MMFirmQuote>;
}

export class MMClientError extends Error {
  constructor(message: string, readonly retryable = true) {
    super(message);
  }
}

export function createMMClient(config: {
  peerUrls: Record<string, string>;
  makerAuthToken: string;
  fetch?: typeof fetch;
}): MMClient {
  const peerUrls = config.peerUrls;
  const fetchFn = config.fetch ?? fetch;

  function resolvePeerBaseUrl(peerOwner: string): string {
    const resolved = peerUrls[normalizeAddress(peerOwner)];
    if (!resolved) {
      throw new MMClientError(`No route configured for target peer ${peerOwner}`, false);
    }
    return resolved;
  }

  return {
    resolvePeerBaseUrl,
    async sendRFQToMM(request, options) {
      const response = await fetchFn(new URL("/mm/rfq", resolvePeerBaseUrl(options.peerOwner)), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.makerAuthToken}`,
        },
        body: JSON.stringify(request),
      });

      const body = await response.json().catch(() => null);

      if (!response.ok) {
        const failure = RFQFailureSchema.safeParse(body);
        throw new MMClientError(
          failure.success ? failure.data.message : `MM request failed with status ${response.status}`,
          failure.success ? failure.data.retryable : true,
        );
      }

      return MMFirmQuoteSchema.parse(body);
    },
  };
}
