import { describe, it, expect, vi } from "vitest";
import { createMMClient } from "../../src/mm/client.js";
import { fixtures, makeRFQRequest } from "../helpers.js";

const MAKER_TOKEN = "c".repeat(64);

describe("createMMClient", () => {
  it("includes Authorization header when forwarding an RFQ to the maker", async () => {
    const capturedAuth: string[] = [];
    const mockFetch = vi.fn().mockImplementation(async (_url: URL, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      capturedAuth.push(headers["authorization"] ?? "");
      return new Response("{}", { status: 500 }); // cause parse error, but header is captured
    });

    const client = createMMClient({
      peerUrls: { [fixtures.mmOwner.toLowerCase()]: "http://127.0.0.1:4000" },
      makerAuthToken: MAKER_TOKEN,
      fetch: mockFetch,
    });

    const request = await makeRFQRequest();
    await client
      .sendRFQToMM(request, { peerOwner: fixtures.mmOwner })
      .catch(() => {}); // intentional — 500 will throw, header already captured

    expect(capturedAuth[0]).toBe(`Bearer ${MAKER_TOKEN}`);
  });
});
