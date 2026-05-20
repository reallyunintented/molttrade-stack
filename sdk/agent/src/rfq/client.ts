import { z } from "zod";

import {
  AcceptedQuoteSchema,
  FirmQuoteSchema,
  RFQStatusSchema,
  type AcceptedQuote,
  type FirmQuote,
  type RFQRequest,
  type RFQStatus,
} from "@molttrade/api/src/schemas.js";

import { JsonHttpClient, type HttpClientOptions } from "../http.js";
import { AgentSdkPollingTimeoutError } from "../errors.js";
import { defaultSleep } from "../retry.js";

const TerminalRFQStateSchema = z.enum(["settled", "failed", "expired"]);
export type TerminalRFQState = z.infer<typeof TerminalRFQStateSchema>;

export class RfqClient extends JsonHttpClient {
  constructor(options: HttpClientOptions) {
    super(options);
  }

  submitRFQ(request: RFQRequest, peerOwner: `0x${string}`): Promise<RFQStatus> {
    return this.request({
      method: "POST",
      path: `/peers/${peerOwner}/rfq`,
      body: request,
      schema: RFQStatusSchema,
      operation: "submitRFQ",
    });
  }

  async waitForQuote(
    quoteId: string,
    options?: { timeoutMs?: number; intervalMs?: number },
  ): Promise<FirmQuote> {
    const timeoutMs = options?.timeoutMs ?? 60_000;
    const intervalMs = options?.intervalMs ?? 1_000;
    const startedAt = Date.now();

    for (;;) {
      const status = await this.getStatus(quoteId);
      if (status.state === "quoted" || status.state === "accepted") {
        return (status as Extract<RFQStatus, { state: "quoted" }>).firmQuote;
      }
      if (status.state === "failed" || status.state === "expired") {
        throw new AgentSdkPollingTimeoutError(quoteId, timeoutMs);
      }
      if (Date.now() - startedAt >= timeoutMs) {
        throw new AgentSdkPollingTimeoutError(quoteId, timeoutMs);
      }
      await (this.sleep ?? defaultSleep)(intervalMs);
    }
  }

  acceptQuote(acceptedQuote: AcceptedQuote): Promise<RFQStatus> {
    return this.request({
      method: "POST",
      path: `/rfq/${AcceptedQuoteSchema.parse(acceptedQuote).quoteId}/accept`,
      body: acceptedQuote,
      schema: RFQStatusSchema,
      operation: "acceptQuote",
    });
  }

  getStatus(quoteId: string): Promise<RFQStatus> {
    return this.request({
      method: "GET",
      path: `/rfq/${quoteId}/status`,
      schema: RFQStatusSchema,
      operation: "getStatus",
    });
  }

  async waitForTerminalStatus(
    quoteId: string,
    options?: {
      intervalMs?: number;
      timeoutMs?: number;
      onUpdate?: (status: RFQStatus) => void;
      terminalStates?: readonly TerminalRFQState[];
    },
  ): Promise<RFQStatus> {
    const intervalMs = options?.intervalMs ?? 1_000;
    const timeoutMs = options?.timeoutMs ?? 60_000;
    const terminalStates = new Set(options?.terminalStates ?? ["settled", "failed", "expired"]);
    const startedAt = Date.now();

    for (;;) {
      const status = await this.getStatus(quoteId);
      options?.onUpdate?.(status);

      if (terminalStates.has(status.state as TerminalRFQState)) {
        return status;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        throw new AgentSdkPollingTimeoutError(quoteId, timeoutMs);
      }

      await (this.sleep ?? defaultSleep)(intervalMs);
    }
  }
}
