import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const statusFile = path.join(
  repoRoot,
  "../../frontend/src/components/runtime/openclaw-status.json",
);
const nodeBin = process.execPath;

async function createFakeOpenClawBin() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "molttrade-fake-openclaw-"));
  const binPath = path.join(tempDir, "fake-openclaw");
  await writeFile(
    binPath,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'cmd=\"${1:-}\"',
      "shift || true",
      'if [ \"$cmd\" = \"agent\" ]; then',
      '  if [ \"${1:-}\" = \"--help\" ]; then',
      "    echo 'Usage: fake-openclaw agent --json'",
      "    exit 0",
      "  fi",
      "  echo 'simulated failure path' >&2",
      "  exit 1",
      "fi",
      "echo 'unsupported fake command' >&2",
      "exit 1",
    ].join("\n"),
    "utf8",
  );
  await chmod(binPath, 0o755);
  return { tempDir, binPath };
}

describe("validate-openclaw simulated live mode", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("passes in simulated mode without provider credentials", async () => {
    const { tempDir, binPath } = await createFakeOpenClawBin();
    tempDirs.push(tempDir);

    const result = await execFileAsync(nodeBin, ["scripts/validate-openclaw.mjs"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        OPENCLAW_BIN: binPath,
        OPENCLAW_VALIDATE_SIMULATE_LIVE: "1",
      },
    });

    expect(result).toBeDefined();
  });

  it("does not write the ready artifact in simulated mode", async () => {
    const before = await readFile(statusFile, "utf8");
    const { tempDir, binPath } = await createFakeOpenClawBin();
    tempDirs.push(tempDir);

    await execFileAsync(nodeBin, ["scripts/validate-openclaw.mjs"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        OPENCLAW_BIN: binPath,
        OPENCLAW_VALIDATE_SIMULATE_LIVE: "1",
      },
    });

    const after = await readFile(statusFile, "utf8");
    expect(after).toBe(before);
    expect(after).toContain('"status": "experimental"');
  });
});
