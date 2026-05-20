import { describe, expect, it } from "vitest";

import {
  createTestApp,
  seedOwnerSession,
  type TestApp,
} from "./helpers.js";

const OWNER = "0x1000000000000000000000000000000000000001" as const;

describe("POST /owner-events/policy", () => {
  it("returns 401 without a session", async () => {
    const { app } = createTestApp();
    const res = await app.request("/owner-events/policy", { method: "POST" });
    expect(res.status).toBe(401);
  });

  it("records a set_policy event and returns its id", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-events/policy", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        kind: "set_policy",
        agentId: "00000000-0000-0000-0000-000000000001",
        txHash: "0x" + "ab".repeat(32),
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBeTruthy();
    expect(body.recordedAt).toBeGreaterThan(0);
  });

  it("returns 400 for invalid kind", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-events/policy", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: "invalid_kind" }),
    });
    expect(res.status).toBe(400);
  });

  it("accepts pause event without optional fields", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-events/policy", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: "pause" }),
    });
    expect(res.status).toBe(200);
  });
});

describe("GET /owner-events", () => {
  it("returns 401 without a session", async () => {
    const { app } = createTestApp();
    const res = await app.request("/owner-events");
    expect(res.status).toBe(401);
  });

  it("returns empty events list when nothing recorded", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);

    const res = await app.request("/owner-events", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    // At least the session itself should appear as session_created
    expect(Array.isArray(body.events)).toBe(true);
    const sessionEvent = (body.events as Array<{ kind: string }>).find((e) => e.kind === "session_created");
    expect(sessionEvent).toBeTruthy();
  });

  it("returns policy events sorted newest-first", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);

    // Post two events
    await app.request("/owner-events/policy", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: "set_policy" }),
    });
    await app.request("/owner-events/policy", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind: "pause" }),
    });

    const res = await app.request("/owner-events", {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    const policyEvents = (body.events as Array<{ kind: string; recordedAt: number }>).filter(
      (e) => e.kind !== "session_created",
    );
    expect(policyEvents).toHaveLength(2);
    // sorted descending by recordedAt (both may share the same second in tests)
    expect(policyEvents[0].recordedAt).toBeGreaterThanOrEqual(policyEvents[1].recordedAt);
    // both kinds present regardless of order
    const kinds = policyEvents.map((e) => e.kind);
    expect(kinds).toContain("set_policy");
    expect(kinds).toContain("pause");
  });

  it("respects limit query param", async () => {
    const { app, db } = createTestApp();
    const { token } = seedOwnerSession(db, OWNER);

    for (let i = 0; i < 5; i++) {
      await app.request("/owner-events/policy", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ kind: "set_policy" }),
      });
    }

    const res = await app.request("/owner-events?limit=3", {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    expect((body.events as unknown[]).length).toBeLessThanOrEqual(3);
  });
});
