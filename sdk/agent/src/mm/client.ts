import { MMFirmQuoteSchema, type MMFirmQuote, type RFQRequest } from "@molttrade/api/src/schemas.js";

import { JsonHttpClient, type HttpClientOptions } from "../http.js";

export class QuoteResponseClient extends JsonHttpClient {
  constructor(options: HttpClientOptions) {
    super(options);
  }

  requestQuote(request: RFQRequest): Promise<MMFirmQuote> {
    return this.request({
      method: "POST",
      path: "/mm/rfq",
      body: request,
      schema: MMFirmQuoteSchema,
      operation: "requestQuote",
    });
  }
}
