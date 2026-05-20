import { describe, expect, it } from "vitest";
import { createDbClient } from "../../src/db/client.js";
import { findPendingRFQs, findRequestByQuoteId, insertRFQRequest } from "../../src/db/repository.js";

const sampleRequest = {
  requestId: "0x" + "a".repeat(64),
  chainId: 8453,
  settlementContract: "0x" + "0".repeat(40),
  agentOwner: "0x" + "1".repeat(40),
  sellToken: "0x" + "2".repeat(40),
  buyToken: "0x" + "3".repeat(40),
  sellAmount: "1000000",
  minBuyAmount: "950000",
  createdAt: 1000,
  expiresAt: 2000,
  requestSignature: "0x" + "f".repeat(130),
};

describe("rfq_requests quoteId + targetPeer", () => {
  it("insertRFQRequest assigns quoteId and stores targetPeer", () => {
    const { db } = createDbClient(":memory:");
    const row = insertRFQRequest(db, sampleRequest, 1000, "0x" + "4".repeat(40));
    expect(row.quoteId).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.targetPeer).toBe("0x" + "4".repeat(40));
  });

  it("findRequestByQuoteId returns the request", () => {
    const { db } = createDbClient(":memory:");
    const row = insertRFQRequest(db, sampleRequest, 1000, "0x" + "4".repeat(40));
    const found = findRequestByQuoteId(db, row.quoteId!);
    expect(found?.id).toBe(row.id);
  });

  it("findPendingRFQs returns only requested-state rows that have not expired", () => {
    const { db } = createDbClient(":memory:");
    insertRFQRequest(db, sampleRequest, 1000, "0x" + "4".repeat(40));
    const pending = findPendingRFQs(db, 500); // now = 500, expires_at = 2000
    expect(pending).toHaveLength(1);
    const expired = findPendingRFQs(db, 3000); // now = 3000, expires_at = 2000
    expect(expired).toHaveLength(0);
  });
});
