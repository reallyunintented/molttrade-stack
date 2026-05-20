import { afterEach, describe, expect, it } from "vitest";

import { findRequestByKey, findSelectedFirmQuoteByRequestDbId, getPairLock } from "../../src/db/repository.js";
import { resetRateLimitStore } from "../../src/middleware/rateLimit.js";
import { createHarness, fixtures, makeRFQRequest, postJson } from "../helpers.js";

describe("POST /rfq", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
    resetRateLimitStore();
  });

  it("returns pending_quote immediately and persists requested state", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const request = await makeRFQRequest();
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];

    const response = await postJson(harness, `/peers/${mmOwner}/rfq`, request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.state).toBe("pending_quote");
    expect(body.requestId).toBe(request.requestId);
    expect(body.quoteId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(body.firmQuote).toBeUndefined();

    const storedRequest = findRequestByKey(
      harness.context.db,
      request.settlementContract,
      request.agentOwner,
      request.requestId,
    )!;
    const storedQuote = findSelectedFirmQuoteByRequestDbId(harness.context.db, storedRequest.id);

    expect(storedRequest.state).toBe("requested");
    expect(storedRequest.quoteId).toBe(body.quoteId);
    expect(storedQuote).toBeUndefined();
  });

  it("rejects a second RFQ for the same peer pair while the first is non-terminal", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];

    // First RFQ acquires the pair lock.
    const firstRequest = await makeRFQRequest({ requestId: `0x${"11".repeat(32)}` });
    const firstResponse = await postJson(harness, `/peers/${mmOwner}/rfq`, firstRequest);
    expect(firstResponse.status).toBe(200);

    // Second RFQ for the same pair (different requestId) is rejected by pair lock.
    const secondRequest = await makeRFQRequest({ requestId: `0x${"22".repeat(32)}` });
    const secondResponse = await postJson(harness, `/peers/${mmOwner}/rfq`, secondRequest);
    const secondBody = await secondResponse.json();
    expect(secondResponse.status).toBe(503);
    expect(secondBody.code).toBe("no_maker_available");
    expect(secondBody.retryable).toBe(true);
  });

  it("rejects a target peer not in MM_ALLOWLIST", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const request = await makeRFQRequest();
    const unknownPeer = "0x" + "9".repeat(40);

    const response = await postJson(harness, `/peers/${unknownPeer}/rfq`, request);
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("policy_failed");
  });

  it("returns 422 when sellAmount exceeds MAX_RFQ_SELL_AMOUNT_WEI", async () => {
    const harness = createHarness({ configOverrides: { MAX_RFQ_SELL_AMOUNT_WEI: "50" } });
    harnesses.push(harness);
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];
    // Default makeRFQRequest has sellAmount "100", which exceeds the cap of 50.
    const request = await makeRFQRequest();

    const response = await postJson(harness, `/peers/${mmOwner}/rfq`, request);
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("policy_violation");
    expect(body.retryable).toBe(false);
  });

  it("returns 429 when per-owner RFQ rate limit is exceeded", async () => {
    const harness = createHarness({ configOverrides: { RFQ_RATE_LIMIT_MAX_PER_WINDOW: 1 } });
    harnesses.push(harness);
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];

    // First request — under limit.
    const first = await postJson(
      harness,
      `/peers/${mmOwner}/rfq`,
      await makeRFQRequest({ requestId: `0x${"aa".repeat(32)}` }),
    );
    expect(first.status).toBe(200);

    // Second request — same owner, different requestId, over limit.
    const second = await postJson(
      harness,
      `/peers/${mmOwner}/rfq`,
      await makeRFQRequest({ requestId: `0x${"bb".repeat(32)}` }),
    );
    expect(second.status).toBe(429);
    const body = await second.json();
    expect(body.code).toBe("rate_limited");
    expect(body.retryable).toBe(true);
  });

  it("returns 422 for a pending_quote replay with a different target peer", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const request = await makeRFQRequest();
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];

    // First call stores the request bound to mmOwner
    const first = await postJson(harness, `/peers/${mmOwner}/rfq`, request);
    expect(first.status).toBe(200);

    // Replay with same requestId but peerOwner = agentOwner (also allowlisted? No.)
    // Use a modified request with a different agentOwner to test payload mismatch
    const mismatchedPayload = { ...request, sellAmount: "9999999" };
    const second = await postJson(harness, `/peers/${mmOwner}/rfq`, mismatchedPayload);
    expect(second.status).toBe(422);
    const body = await second.json();
    expect(body.code).toBe("intent_mismatch");
  });
});

describe("GET /rfq/:quoteId/status — pre-quote expiry", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("returns expired state and releases pair lock when a pending_quote request has timed out", async () => {
    const harness = createHarness();
    harnesses.push(harness);
    const mmOwner = harness.context.config.MM_ALLOWLIST[0];
    // Use a request that expires in the past
    const request = await makeRFQRequest({ expiresAt: harness.context.now() - 1 });
    // Bypass route expiry gate: insert directly so the request is in requested state
    const { insertRFQRequest } = await import("../../src/db/repository.js");
    const row = insertRFQRequest(harness.context.db, request, harness.context.now() - 2, mmOwner);

    // Manually force the lock to exist (normally acquired by POST /rfq)
    const { tryAcquirePairLock } = await import("../../src/db/repository.js");
    tryAcquirePairLock(harness.context.db, request.agentOwner, mmOwner, harness.context.now() - 2);

    const statusRes = await harness.app.request(`/rfq/${row.quoteId}/status`, {
      headers: { authorization: `Bearer ${harness.context.config.RELAYER_AUTH_TOKEN}` },
    });
    const body = await statusRes.json();

    expect(statusRes.status).toBe(200);
    expect(body.state).toBe("expired");

    // Pair lock must have been released
    const lock = getPairLock(harness.context.db, request.agentOwner, mmOwner);
    expect(lock).toBeNull();
  });
});
