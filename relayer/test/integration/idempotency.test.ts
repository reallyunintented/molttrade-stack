import { afterEach, describe, expect, it } from "vitest";

import { findRequestByKey, insertRFQRequest, transitionRequestState } from "../../src/db/repository.js";
import { createHarness, makeAcceptedQuote, makeRFQRequest, postJson, seedQuotedBundle } from "../helpers.js";

describe("idempotency", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("returns the same firm quote for an exact replay even when the signature bytes differ", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const request = await makeRFQRequest();
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];

    const first = await postJson(harness, `/peers/${mmOwner}/rfq`, request);
    const firstBody = await first.json();
    const replay = {
      ...request,
      requestSignature: `0x${"aa".repeat(65)}`,
    };

    const second = await postJson(harness, `/peers/${mmOwner}/rfq`, replay);
    const secondBody = await second.json();

    expect(second.status).toBe(200);
    expect(secondBody.quoteId).toBe(firstBody.quoteId);
  });

  it("returns pending_quote for a duplicate requestId while the original is still in requested state", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const request = await makeRFQRequest();
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];
    const seeded = insertRFQRequest(harness.context.db, request, harness.context.now(), mmOwner);

    const response = await postJson(harness, `/peers/${mmOwner}/rfq`, request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.state).toBe("pending_quote");
    expect(body.quoteId).toBe(seeded.quoteId);
  });

  it("returns current status when accept is replayed with the same intent", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.chain.simulateError = new Error("stop after acceptance");
    const { request, firmQuote } = await seedQuotedBundle(harness);
    const acceptedQuote = await makeAcceptedQuote(request, firmQuote);

    const first = await postJson(harness, `/rfq/${firmQuote.quoteId}/accept`, acceptedQuote);
    const second = await postJson(harness, `/rfq/${firmQuote.quoteId}/accept`, acceptedQuote);
    const body = await second.json();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(body.quoteId).toBe(firmQuote.quoteId);
  });

  it("rejects accept replay with a different signed intent", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.chain.simulateError = new Error("stop after acceptance");
    const { request, firmQuote } = await seedQuotedBundle(harness);
    const acceptedQuote = await makeAcceptedQuote(request, firmQuote);
    await postJson(harness, `/rfq/${firmQuote.quoteId}/accept`, acceptedQuote);

    const mismatched = await makeAcceptedQuote(request, firmQuote, { nonce: "1" });
    const response = await postJson(harness, `/rfq/${firmQuote.quoteId}/accept`, mismatched);
    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.code).toBe("intent_mismatch");
  });
});
