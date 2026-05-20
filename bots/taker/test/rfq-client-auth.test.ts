import { it, expect, vi } from "vitest";
import { RfqClient } from "@molttrade/agent-sdk";

const TOKEN = "a".repeat(64);

it("RfqClient sends Authorization header on every relayer call", async () => {
  const capturedAuth: string[] = [];
  const mockFetch = vi.fn().mockImplementation(async (_url: URL, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    capturedAuth.push(headers["authorization"] ?? "");
    return new Response("{}", { status: 500 });
  });

  const client = new RfqClient({
    baseUrl: "http://127.0.0.1:3000",
    defaultHeaders: { authorization: `Bearer ${TOKEN}` },
    fetch: mockFetch,
  });

  // submitRFQ will throw on 500, but the header is already captured
  await client.submitRFQ({} as never, `0x${"00".repeat(20)}`).catch(() => {});

  expect(capturedAuth[0]).toBe(`Bearer ${TOKEN}`);
});
