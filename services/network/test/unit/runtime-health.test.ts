import { describe, it, expect } from "vitest";
import { projectHealth } from "../../src/runtime/health.js";

const DEFAULTS = { healthySecs: 120, staleSecs: 600 };

describe("projectHealth", () => {
  it("revoked always returns revoked", () => {
    expect(projectHealth({ lifecycleState: "revoked", lastSeenAt: Date.now(), now: Date.now(), ...DEFAULTS })).toBe("revoked");
  });

  it("null lastSeenAt returns disconnected", () => {
    expect(projectHealth({ lifecycleState: "active", lastSeenAt: null, now: 1000, ...DEFAULTS })).toBe("disconnected");
  });

  it("recent lastSeenAt returns healthy", () => {
    const now = 10000;
    expect(projectHealth({ lifecycleState: "active", lastSeenAt: now - 60, now, ...DEFAULTS })).toBe("healthy");
  });

  it("lastSeenAt at boundary returns healthy", () => {
    const now = 10000;
    expect(projectHealth({ lifecycleState: "active", lastSeenAt: now - 120, now, ...DEFAULTS })).toBe("healthy");
  });

  it("lastSeenAt past healthy threshold returns stale", () => {
    const now = 10000;
    expect(projectHealth({ lifecycleState: "active", lastSeenAt: now - 300, now, ...DEFAULTS })).toBe("stale");
  });

  it("lastSeenAt at stale boundary returns stale", () => {
    const now = 10000;
    expect(projectHealth({ lifecycleState: "active", lastSeenAt: now - 600, now, ...DEFAULTS })).toBe("stale");
  });

  it("lastSeenAt past stale threshold returns disconnected", () => {
    const now = 10000;
    expect(projectHealth({ lifecycleState: "active", lastSeenAt: now - 601, now, ...DEFAULTS })).toBe("disconnected");
  });

  it("provisioning with null lastSeenAt returns disconnected", () => {
    expect(projectHealth({ lifecycleState: "provisioning", lastSeenAt: null, now: 1000, ...DEFAULTS })).toBe("disconnected");
  });
});
