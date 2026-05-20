import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { bearerAuth } from "../../src/middleware/auth.js";

const TOKEN = "a".repeat(64);

function makeApp() {
  const app = new Hono();
  app.use("/protected/*", bearerAuth(TOKEN));
  app.get("/protected/ping", (c) => c.json({ ok: true }));
  app.get("/health", (c) => c.json({ ok: true }));
  return app;
}

describe("bearerAuth", () => {
  it("returns 401 with no Authorization header", async () => {
    const res = await makeApp().request("/protected/ping");
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("unauthorized");
    expect(body.message).toBe("Invalid or missing auth token");
    expect(body.retryable).toBe(false);
  });

  it("returns 401 with wrong token", async () => {
    const res = await makeApp().request("/protected/ping", {
      headers: { authorization: `Bearer ${"b".repeat(64)}` },
    });
    expect(res.status).toBe(401);
  });

  it("returns 401 with non-Bearer scheme", async () => {
    const res = await makeApp().request("/protected/ping", {
      headers: { authorization: `Basic ${TOKEN}` },
    });
    expect(res.status).toBe(401);
  });

  it("returns 401 with token of different length (timing safety)", async () => {
    const res = await makeApp().request("/protected/ping", {
      headers: { authorization: `Bearer ${"a".repeat(63)}` },
    });
    expect(res.status).toBe(401);
  });

  it("passes with correct token", async () => {
    const res = await makeApp().request("/protected/ping", {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
  });

  it("does not protect unguarded routes", async () => {
    const res = await makeApp().request("/health");
    expect(res.status).toBe(200);
  });
});
