import { describe, it, expect } from "vitest";
import { createHealthApp } from "../src/app.js";

const OWNER = `0x${"aa".repeat(20)}`;

describe("maker health endpoint", () => {
  it("GET / returns 200 with role and owner", async () => {
    const app = createHealthApp(OWNER);
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.role).toBe("maker-sidecar");
    expect(body.owner).toBe(OWNER);
  });
});
