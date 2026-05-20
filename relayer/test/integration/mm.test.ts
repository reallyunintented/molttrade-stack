import { afterEach, describe, expect, it } from "vitest";

import { createHarness, fixtures, makeRFQRequest, makeMakerQuote, postJson } from "../helpers.js";

const MAKER_AUTH = (harness: ReturnType<typeof createHarness>) =>
  `Bearer ${harness.context.config.MAKER_AUTH_TOKEN}`;

async function postRFQAndGetQuoteId(
  harness: ReturnType<typeof createHarness>,
  overrides: Partial<Parameters<typeof makeRFQRequest>[0]> = {},
): Promise<{ quoteId: string; request: Awaited<ReturnType<typeof makeRFQRequest>> }> {
  const request = await makeRFQRequest(overrides);
  const mmOwner = harness.context.config.MM_ALLOWLIST[0];
  const res = await postJson(harness, `/peers/${mmOwner}/rfq`, request);
  const body = await res.json();
  return { quoteId: body.quoteId as string, request };
}

describe("GET /mm/pending-rfqs", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("returns 401 without auth", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const res = await harness.app.request("/mm/pending-rfqs");
    expect(res.status).toBe(401);
  });

  it("returns 400 when makerOwner param is missing", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const res = await harness.app.request("/mm/pending-rfqs", {
      headers: { authorization: MAKER_AUTH(harness) },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("intent_mismatch");
  });

  it("returns 400 when makerOwner param is not a valid address", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const res = await harness.app.request("/mm/pending-rfqs?makerOwner=not-an-address", {
      headers: { authorization: MAKER_AUTH(harness) },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("intent_mismatch");
  });

  it("returns pending RFQs scoped to the requesting maker", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    await postRFQAndGetQuoteId(harness);

    const mmOwner = harness.context.config.MM_ALLOWLIST[0];
    const res = await harness.app.request(`/mm/pending-rfqs?makerOwner=${mmOwner}`, {
      headers: { authorization: MAKER_AUTH(harness) },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pendingRfqs).toHaveLength(1);
    expect(body.pendingRfqs[0].quoteId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(body.pendingRfqs[0].agentOwner.toLowerCase()).toBe(fixtures.agentOwner.toLowerCase());
  });

  it("returns empty list when makerOwner does not match any targetPeer", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    await postRFQAndGetQuoteId(harness);

    const otherAddr = "0x" + "9".repeat(40);
    const res = await harness.app.request(`/mm/pending-rfqs?makerOwner=${otherAddr}`, {
      headers: { authorization: MAKER_AUTH(harness) },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pendingRfqs).toHaveLength(0);
  });

  it("excludes expired requests", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const { insertRFQRequest } = await import("../../src/db/repository.js");
    const request = await makeRFQRequest({ expiresAt: harness.context.now() - 1 });
    // Insert directly to bypass the expiry gate in POST /rfq
    insertRFQRequest(
      harness.context.db,
      request,
      harness.context.now() - 2,
      harness.context.config.MM_ALLOWLIST[0],
    );

    const mmOwner = harness.context.config.MM_ALLOWLIST[0];
    const res = await harness.app.request(`/mm/pending-rfqs?makerOwner=${mmOwner}`, {
      headers: { authorization: MAKER_AUTH(harness) },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pendingRfqs).toHaveLength(0);
  });
});

describe("POST /mm/rfq/:quoteId/respond", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("transitions request from pending_quote to quoted", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const { quoteId, request } = await postRFQAndGetQuoteId(harness);
    const { mmFirmQuote } = await makeMakerQuote(request);

    const res = await harness.app.request(`/mm/rfq/${quoteId}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: MAKER_AUTH(harness) },
      body: JSON.stringify(mmFirmQuote),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.quoteId).toBe(quoteId);

    const statusRes = await harness.app.request(`/rfq/${quoteId}/status`, {
      headers: { authorization: `Bearer ${harness.context.config.RELAYER_AUTH_TOKEN}` },
    });
    const status = await statusRes.json();
    expect(status.state).toBe("quoted");
    expect(status.quoteId).toBe(quoteId);
    expect(status.firmQuote).toBeDefined();
  });

  it("returns 401 without auth", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const res = await harness.app.request(
      "/mm/rfq/00000000-0000-0000-0000-000000000000/respond",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    expect(res.status).toBe(401);
  });

  it("returns 404 for unknown quoteId", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const res = await harness.app.request(
      "/mm/rfq/00000000-0000-0000-0000-000000000000/respond",
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: MAKER_AUTH(harness) },
        body: "{}",
      },
    );
    expect(res.status).toBe(404);
  });

  it("returns 200 for identical respond replay (idempotent)", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const { quoteId, request } = await postRFQAndGetQuoteId(harness);
    const { mmFirmQuote } = await makeMakerQuote(request);

    const first = await harness.app.request(`/mm/rfq/${quoteId}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: MAKER_AUTH(harness) },
      body: JSON.stringify(mmFirmQuote),
    });
    expect(first.status).toBe(200);

    // Identical replay must return 200 (idempotent)
    const second = await harness.app.request(`/mm/rfq/${quoteId}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: MAKER_AUTH(harness) },
      body: JSON.stringify(mmFirmQuote),
    });
    expect(second.status).toBe(200);
    const body = await second.json();
    expect(body.quoteId).toBe(quoteId);
  });

  it("returns 409 when already quoted with a different intent", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const { quoteId, request } = await postRFQAndGetQuoteId(harness);
    const { mmFirmQuote: first } = await makeMakerQuote(request);
    const { mmFirmQuote: different } = await makeMakerQuote(request, { deadline: request.expiresAt + 120 });

    const firstRes = await harness.app.request(`/mm/rfq/${quoteId}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: MAKER_AUTH(harness) },
      body: JSON.stringify(first),
    });
    expect(firstRes.status).toBe(200);

    const secondRes = await harness.app.request(`/mm/rfq/${quoteId}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: MAKER_AUTH(harness) },
      body: JSON.stringify(different),
    });
    expect(secondRes.status).toBe(409);
    const body = await secondRes.json();
    expect(body.code).toBe("no_maker_available");
  });

  it("returns 422 when maker owner does not match targetPeer", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const { quoteId, request } = await postRFQAndGetQuoteId(harness);
    const { mmFirmQuote } = await makeMakerQuote(request, {
      owner: "0x" + "9".repeat(40),
    });

    const res = await harness.app.request(`/mm/rfq/${quoteId}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: MAKER_AUTH(harness) },
      body: JSON.stringify(mmFirmQuote),
    });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("intent_mismatch");
  });
});
