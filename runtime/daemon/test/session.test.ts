import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";

// We test the auto-refresh behaviour in isolation by replacing the fetch global
// and stubbing out signIn.

async function makeSession() {
  const { SessionManager } = await import("../src/session.js");
  return new SessionManager({
    NETWORK_URL: "http://localhost:3000",
    NETWORK_AUTH_ORIGIN: "http://localhost:3000",
    TAKER_AGENT_ID: "00000000-0000-0000-0000-000000000001",
    TAKER_RUNTIME_INSTANCE_ID: "00000000-0000-0000-0000-000000000002",
    TAKER_RUNTIME_AUTH_PRIVATE_KEY: "0x" + "a".repeat(64),
  });
}

describe("SessionManager.networkRequest", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns parsed response on 200", async () => {
    const session = await makeSession();
    // Inject a token so signIn is not called
    (session as unknown as { sessionToken: string }).sessionToken = "tok1";

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({ result: "ok" }),
      }),
    );

    const result = await session.networkRequest(
      "GET",
      "/some/path",
      null,
      z.object({ result: z.string() }),
    );
    expect(result.result).toBe("ok");
  });

  it("refreshes session token on 401 and retries", async () => {
    const session = await makeSession();
    (session as unknown as { sessionToken: string }).sessionToken = "old-token";

    const signInSpy = vi.spyOn(session, "signIn").mockResolvedValue("new-token");

    let callCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return { status: 401, ok: false, json: async () => ({}) };
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({ value: 42 }),
        };
      }),
    );

    const result = await session.networkRequest(
      "GET",
      "/runtime/actions",
      null,
      z.object({ value: z.number() }),
    );

    expect(signInSpy).toHaveBeenCalledOnce();
    expect(result.value).toBe(42);
  });

  it("throws if both attempts return 401", async () => {
    const session = await makeSession();
    (session as unknown as { sessionToken: string }).sessionToken = "tok";

    vi.spyOn(session, "signIn").mockResolvedValue("new-tok");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ status: 401, ok: false, json: async () => ({}) }),
    );

    await expect(
      session.networkRequest("GET", "/x", null, z.unknown()),
    ).rejects.toThrow("Runtime session rejected");
  });

  it("throws on non-401 error status", async () => {
    const session = await makeSession();
    (session as unknown as { sessionToken: string }).sessionToken = "tok";

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        status: 500,
        ok: false,
        json: async () => ({ error: "server error" }),
      }),
    );

    await expect(
      session.networkRequest("GET", "/x", null, z.unknown()),
    ).rejects.toThrow("failed");
  });
});
