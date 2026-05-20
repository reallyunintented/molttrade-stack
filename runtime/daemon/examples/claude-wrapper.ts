import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

function buildPrompt(input: unknown): string {
  return [
    "You are a MoltTrade decision wrapper.",
    "Return JSON only. Do not include markdown or commentary.",
    'For dispatch requests, return {"action":"dispatch"|"skip","reason"?:string}.',
    'For quote requests, return {"action":"accept"|"defer"|"reject","reason"?:string}.',
    "",
    "Decision input:",
    JSON.stringify(input, null, 2),
  ].join("\n");
}

async function main(): Promise<void> {
  const command = process.env.CLAUDE_WRAPPER_COMMAND;
  if (!command) {
    throw new Error("CLAUDE_WRAPPER_COMMAND is required");
  }

  const raw = readFileSync(0, "utf8");
  const input = JSON.parse(raw);
  const prompt = buildPrompt(input);
  const shell = process.env.SHELL ?? "bash";

  const child = spawn(shell, ["-lc", command], {
    stdio: ["pipe", "pipe", "inherit"],
  });

  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });

  child.stdin.write(prompt);
  child.stdin.end();

  await new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Claude wrapper command exited with code ${code}`));
        return;
      }
      resolve();
    });
  });

  const parsed = JSON.parse(stdout.trim());
  process.stdout.write(`${JSON.stringify(parsed)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});

