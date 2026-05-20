import { describe, it, expect, vi, afterEach } from "vitest";
import { createPeerAgent } from "../../src/peer/agent.js";
import { fixtures, makeRFQRequest } from "../helpers.js";

const RELAYER_TOKEN = "d".repeat(64);

const mockPublicClient = {
  readContract: vi.fn().mockResolvedValue(0n),
};

const mockSigner = {
  address: fixtures.agentOwner,
  signTypedData: vi.fn().mockResolvedValue(`0x${"00".repeat(65)}`),
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PeerAgent relayer auth headers", () => {
  it("includes Authorization header on requestQuote when relayerAuthToken is set", async () => {
    const capturedHeaders: Record<string, string>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
      return new Response("{}", { status: 500 });
    });

    const agent = createPeerAgent({
      name: "test",
      owner: fixtures.agentOwner,
      signer: mockSigner,
      chainId: fixtures.chainId,
      settlementContract: fixtures.settlementContract,
      policyRegistry: fixtures.policyRegistry,
      publicClient: mockPublicClient,
      relayerAuthToken: RELAYER_TOKEN,
    });

    const request = await makeRFQRequest();
    await agent
      .requestQuote(request, "http://127.0.0.1:9999", fixtures.mmOwner)
      .catch(() => {});

    expect(capturedHeaders[0]?.["authorization"]).toBe(`Bearer ${RELAYER_TOKEN}`);
  });

  it("omits Authorization header on requestQuote when relayerAuthToken is not set", async () => {
    const capturedHeaders: Record<string, string>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
      return new Response("{}", { status: 500 });
    });

    const agent = createPeerAgent({
      name: "test",
      owner: fixtures.agentOwner,
      signer: mockSigner,
      chainId: fixtures.chainId,
      settlementContract: fixtures.settlementContract,
      policyRegistry: fixtures.policyRegistry,
      publicClient: mockPublicClient,
      // no relayerAuthToken
    });

    const request = await makeRFQRequest();
    await agent
      .requestQuote(request, "http://127.0.0.1:9999", fixtures.mmOwner)
      .catch(() => {});

    expect(capturedHeaders[0]?.["authorization"]).toBeUndefined();
  });
});
