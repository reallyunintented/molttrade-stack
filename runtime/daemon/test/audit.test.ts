import { describe, it, expect, beforeEach } from "vitest";
import { readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuditLog } from "../src/audit.js";

describe("AuditLog", () => {
  let filePath: string;

  beforeEach(() => {
    filePath = path.join(os.tmpdir(), `audit-test-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`);
  });

  it("appends a single entry as JSON-lines", async () => {
    const log = new AuditLog(filePath);
    await log.log("test_event", { foo: "bar" });

    const content = await readFile(filePath, "utf8");
    const lines = content.trim().split("\n");
    expect(lines).toHaveLength(1);

    const entry = JSON.parse(lines[0]);
    expect(entry.event).toBe("test_event");
    expect(entry.foo).toBe("bar");
    expect(typeof entry.ts).toBe("number");
  });

  it("appends multiple entries on separate lines", async () => {
    const log = new AuditLog(filePath);
    await log.log("event_a");
    await log.log("event_b", { x: 1 });
    await log.log("event_c", { x: 2 });

    const content = await readFile(filePath, "utf8");
    const lines = content.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]).event).toBe("event_a");
    expect(JSON.parse(lines[1]).event).toBe("event_b");
    expect(JSON.parse(lines[2]).event).toBe("event_c");
  });

  it("each line is valid JSON", async () => {
    const log = new AuditLog(filePath);
    await log.append({ event: "structured", ts: 1000, nested: { a: 1 } });

    const content = await readFile(filePath, "utf8");
    expect(() => JSON.parse(content.trim())).not.toThrow();
  });

  it("writes to a nested directory that does not yet exist", async () => {
    const nested = path.join(
      os.tmpdir(),
      `audit-dir-${Date.now()}`,
      "subdir",
      "audit.jsonl",
    );
    const log = new AuditLog(nested);
    await log.log("nested_event");

    const content = await readFile(nested, "utf8");
    expect(JSON.parse(content.trim()).event).toBe("nested_event");

    await rm(path.dirname(path.dirname(nested)), { recursive: true });
  });
});
