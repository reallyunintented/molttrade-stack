import { describe, it, expect } from "vitest";
import { createTestApp } from "./helpers.js";

describe("health endpoint", () => {
  it("GET /health returns ok", async () => {
    const { app } = createTestApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });
});
