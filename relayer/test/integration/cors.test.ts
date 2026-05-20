import { afterEach, describe, expect, it } from "vitest";

import { createHarness } from "../helpers.js";

describe("relayer cors", () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()!.close();
    }
  });

  it("answers preflight for public marketplace reads", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const res = await harness.app.request("/marketplace/listings?limit=24", {
      method: "OPTIONS",
      headers: {
        origin: "http://127.0.0.1:5173",
        "access-control-request-method": "GET",
        "access-control-request-headers": "content-type",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5173");
    expect(res.headers.get("access-control-allow-methods")).toContain("GET");
    expect(res.headers.get("access-control-allow-headers")).toContain("Content-Type");
  });

  it("answers preflight for auth-gated marketplace writes without requiring auth", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const res = await harness.app.request("/marketplace/heartbeat", {
      method: "OPTIONS",
      headers: {
        origin: "http://127.0.0.1:5173",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5173");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
    expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect(res.headers.get("access-control-allow-headers")).toContain("Content-Type");
  });
});
