import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  buildOpenClawPrompt,
  extractDecisionFromOpenClawResponse,
  type OpenClawResponse,
} from "../src/decision/openclaw.js";

function isEnabled(value: string | undefined): boolean {
  return value === "1" || value === "true" || value === "yes";
}

function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

function buildInvocation(prompt: string): string {
  const command = process.env.OPENCLAW_WRAPPER_COMMAND?.trim() || "openclaw";
  const args = ["agent", "--json", "--message", prompt];
  const sessionId = process.env.OPENCLAW_SESSION_ID?.trim();
  const to = process.env.OPENCLAW_TO?.trim();
  const agentId = process.env.OPENCLAW_AGENT_ID?.trim() || "main";
  const thinking = process.env.OPENCLAW_THINKING?.trim();
  const timeoutSeconds = process.env.OPENCLAW_TIMEOUT_SECONDS?.trim();

  if (sessionId) {
    args.push("--session-id", sessionId);
  } else if (to) {
    args.push("--to", to);
  } else {
    args.push("--agent", agentId);
  }

  if (thinking) {
    args.push("--thinking", thinking);
  }

  if (timeoutSeconds) {
    args.push("--timeout", timeoutSeconds);
  }

  if (isEnabled(process.env.OPENCLAW_FORCE_LOCAL)) {
    args.push("--local");
  }

  return `${command} ${args.map(quoteShellArg).join(" ")}`;
}

async function main(): Promise<void> {
  const raw = readFileSync(0, "utf8");
  const input = JSON.parse(raw);
  const prompt = buildOpenClawPrompt(input);
  const shell = process.env.SHELL ?? "bash";
  const invocation = buildInvocation(prompt);

  const child = spawn(shell, ["-lc", invocation], {
    stdio: ["ignore", "pipe", "inherit"],
  });

  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });

  await new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`OpenClaw CLI exited with code ${code}`));
        return;
      }
      resolve();
    });
  });

  const response = JSON.parse(stdout.trim()) as OpenClawResponse;
  const parsed = extractDecisionFromOpenClawResponse(response);
  process.stdout.write(`${JSON.stringify(parsed)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
