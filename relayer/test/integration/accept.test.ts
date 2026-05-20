import { afterEach, describe, expect, it, vi } from "vitest";

import { getQuoteBundleByQuoteId } from "../../src/db/repository.js";
import { createHarness, makeAcceptedQuote, postJson, seedQuotedBundle } from "../helpers.js";

describe("POST /rfq/:quoteId/accept", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("accepts a stored quote and returns accepted status", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    harness.chain.simulateError = new Error("stop after acceptance");
    const { request, firmQuote } = await seedQuotedBundle(harness);
    const acceptedQuote = await makeAcceptedQuote(request, firmQuote);

    const response = await postJson(
      harness,
      `/rfq/${firmQuote.quoteId}/accept`,
      acceptedQuote,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.state).toBe("accepted");
    expect(body.quoteId).toBe(firmQuote.quoteId);

    const bundle = getQuoteBundleByQuoteId(harness.context.db, firmQuote.quoteId)!;
    expect(bundle.acceptedQuote).not.toBeNull();
  });
});
