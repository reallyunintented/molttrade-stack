import { describe, it, expect } from "vitest";
import { createHealthApp } from "../src/health.js";

describe("createHealthApp", () => {
  it("returns 200 with status and owner", async () => {
    const app = createHealthApp("0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef");
    const req = new Request("http://localhost/health");
    const res = await app.fetch(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.owner).toBe("0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef");
  });
});
