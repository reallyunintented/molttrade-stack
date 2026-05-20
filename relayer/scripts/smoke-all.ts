import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

const SMOKES: Array<{ name: string; file: string }> = [
  { name: "smoke", file: "smoke.ts" },
  { name: "smoke:recovery-a", file: "smoke-recovery-a.ts" },
  { name: "smoke:recovery-b", file: "smoke-recovery-b.ts" },
  { name: "smoke:recovery-c", file: "smoke-recovery-c.ts" },
];

function runSmoke(file: string): Promise<{ ok: boolean; elapsedMs: number }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const proc = spawn(
      process.execPath,
      ["--import", "tsx", path.join(scriptDir, file)],
      { stdio: "inherit" },
    );
    proc.on("exit", (code) => resolve({ ok: code === 0, elapsedMs: Date.now() - start }));
  });
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  console.log(`[smoke:all] running ${SMOKES.length} smokes\n`);

  for (const smoke of SMOKES) {
    const { ok, elapsedMs } = await runSmoke(smoke.file);
    if (!ok) {
      console.error(`\n[smoke:all] FAIL  stopped at ${smoke.name}`);
      process.exit(1);
    }
    console.log(`[smoke:all] ✓ ${smoke.name} (${(elapsedMs / 1000).toFixed(1)}s)\n`);
  }

  const total = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`[smoke:all] PASS  ${SMOKES.length}/${SMOKES.length} in ${total}s`);
}

main().catch((err) => {
  console.error("[smoke:all] FAIL  unexpected error:", err);
  process.exit(1);
});
