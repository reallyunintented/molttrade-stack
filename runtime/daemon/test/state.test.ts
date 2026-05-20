import { describe, it, expect, beforeEach } from "vitest";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  loadDaemonState,
  saveDaemonState,
  DaemonStateSchema,
  type DaemonState,
} from "../src/state.js";

function tmpPath(): string {
  return path.join(
    os.tmpdir(),
    `daemon-state-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
}

const emptyState: DaemonState = {
  version: 2,
  pendingDispatches: {},
  pendingQuoteStatuses: {},
  pendingRFQs: {},
  marketplaceThreads: {},
};

describe("loadDaemonState", () => {
  it("returns empty state when file does not exist", async () => {
    const state = await loadDaemonState(tmpPath());
    expect(state).toEqual(emptyState);
    expect(state.version).toBe(2);
  });

  it("loads saved state from disk", async () => {
    const p = tmpPath();
    await saveDaemonState(p, emptyState);
    const loaded = await loadDaemonState(p);
    expect(loaded).toEqual(emptyState);
  });
});

describe("saveDaemonState", () => {
  it("writes valid JSON with version field", async () => {
    const p = tmpPath();
    await saveDaemonState(p, emptyState);
    const raw = await readFile(p, "utf8");
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(2);
    expect(parsed.pendingDispatches).toEqual({});
    expect(parsed.marketplaceThreads).toEqual({});
  });

  it("is atomic (writes via .tmp)", async () => {
    // After save, no .tmp file should remain
    const p = tmpPath();
    await saveDaemonState(p, emptyState);

    let tmpExists = false;
    try {
      await readFile(`${p}.tmp`, "utf8");
      tmpExists = true;
    } catch {
      // expected
    }
    expect(tmpExists).toBe(false);
  });

  it("round-trips schema validation on save", async () => {
    const p = tmpPath();
    // Parsing an object with extra fields should strip them on save
    const state = DaemonStateSchema.parse({ version: 2 });
    await saveDaemonState(p, state);
    const loaded = await loadDaemonState(p);
    expect(loaded.version).toBe(2);
  });
});
