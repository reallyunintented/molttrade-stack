import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultNodeBin = "/tmp/openclaw-node/node_modules/node/bin/node";
const defaultCliPath = "/tmp/openclaw-install/node_modules/openclaw/openclaw.mjs";
const openclawStatusFile = path.resolve(
  repoRoot,
  "../../frontend/src/components/runtime/openclaw-status.json",
);
const simulateLive = process.env.OPENCLAW_VALIDATE_SIMULATE_LIVE === "1";

function line(message = "") {
  process.stdout.write(`${message}\n`);
}

function info(message) {
  line(`• ${message}`);
}

function ok(message) {
  line(`✓ ${message}`);
}

function warn(message) {
  line(`! ${message}`);
}

function fail(message) {
  line(`x ${message}`);
}

function quoteShellArg(value) {
  return `'${String(value).replace(/'/g, `'\"'\"'`)}'`;
}

async function writeReadyStatus() {
  const payload = {
    status: "ready",
    summary:
      "Validated against the daemon with real model auth, direct `agent --json`, and wrapper decisions.",
    validatedAt: new Date().toISOString().slice(0, 10),
    validationCommand:
      "cd runtime/daemon && OPENAI_API_KEY_FILE=/path/to/openai-key.txt npm run validate:openclaw",
  };
  await writeFile(openclawStatusFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

async function createSimulatedLiveCli() {
  const fakeDir = await mkdtemp(path.join(os.tmpdir(), "molttrade-openclaw-sim-live-"));
  const fakeCli = path.join(fakeDir, "fake-openclaw-live");
  await writeFile(
    fakeCli,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'cmd=\"${1:-}\"',
      "shift || true",
      'if [ \"$cmd\" = \"onboard\" ]; then',
      "  printf '%s\\n' '{\"ok\":true,\"mode\":\"local\",\"phase\":\"complete\",\"simulated\":true}'",
      "  exit 0",
      "fi",
      'if [ \"$cmd\" = \"agent\" ]; then',
      '  message=""',
      '  while [ \"$#\" -gt 0 ]; do',
      '    case \"$1\" in',
      "      --message)",
      "        shift",
      '        message=\"${1:-}\"',
      "        ;;",
      "    esac",
      "    shift || true",
      "  done",
      '  stdin=""',
      "  if [ ! -t 0 ]; then",
      '    stdin=\"$(cat)\"',
      "  fi",
      '  if printf \"%s\" \"$message$stdin\" | grep -q \"choose skip because it is the only allowed action\"; then',
      "    printf '%s\\n' '{\"runId\":\"sim-dispatch\",\"status\":\"completed\",\"summary\":\"ok\",\"result\":{\"payloads\":[{\"text\":\"{\\\"action\\\":\\\"skip\\\",\\\"reason\\\":\\\"simulated live validation\\\"}\"}]}}'",
      "    exit 0",
      "  fi",
      '  if printf \"%s\" \"$message$stdin\" | grep -q \"choose defer because it is the only allowed action\"; then',
      "    printf '%s\\n' '{\"runId\":\"sim-quote\",\"status\":\"completed\",\"summary\":\"ok\",\"result\":{\"payloads\":[{\"text\":\"{\\\"action\\\":\\\"defer\\\",\\\"reason\\\":\\\"simulated live validation\\\"}\"}]}}'",
      "    exit 0",
      "  fi",
      "  printf '%s\\n' '{\"runId\":\"sim-direct\",\"status\":\"completed\",\"summary\":\"ok\",\"result\":{\"payloads\":[{\"text\":\"{\\\"action\\\":\\\"defer\\\",\\\"reason\\\":\\\"live validation\\\"}\"}]}}'",
      "  exit 0",
      "fi",
      "echo 'unsupported simulated command' >&2",
      "exit 1",
    ].join("\n"),
    "utf8",
  );
  await chmod(fakeCli, 0o755);

  return {
    fakeDir,
    command: {
      command: fakeCli,
      argsPrefix: [],
      shellPrefix: quoteShellArg(fakeCli),
      label: `${fakeCli} (simulated live)`,
    },
  };
}

function resolveOpenClawCommand() {
  const explicitBin = process.env.OPENCLAW_BIN?.trim();
  if (explicitBin) {
    return {
      command: explicitBin,
      argsPrefix: [],
      shellPrefix: quoteShellArg(explicitBin),
      label: explicitBin,
    };
  }

  const nodeBin = process.env.OPENCLAW_NODE_BIN?.trim() || defaultNodeBin;
  const cliPath = process.env.OPENCLAW_CLI_PATH?.trim() || defaultCliPath;
  if (existsSync(nodeBin) && existsSync(cliPath)) {
    return {
      command: nodeBin,
      argsPrefix: [cliPath],
      shellPrefix: `${quoteShellArg(nodeBin)} ${quoteShellArg(cliPath)}`,
      label: `${nodeBin} ${cliPath}`,
    };
  }

  const pathBinary = process.env.PATH?.split(path.delimiter)
    .map((entry) => path.join(entry, "openclaw"))
    .find((candidate) => existsSync(candidate));
  if (pathBinary) {
    return {
      command: pathBinary,
      argsPrefix: [],
      shellPrefix: quoteShellArg(pathBinary),
      label: pathBinary,
    };
  }

  throw new Error(
    [
      "No usable OpenClaw command found.",
      `Checked OPENCLAW_BIN, OPENCLAW_NODE_BIN/OPENCLAW_CLI_PATH, openclaw on PATH, and defaults:`,
      `- ${nodeBin}`,
      `- ${cliPath}`,
    ].join("\n"),
  );
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      env: {
        ...process.env,
        ...options.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });

    if (options.stdin) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

async function runOpenClaw(commandConfig, args, options = {}) {
  return run(commandConfig.command, [...commandConfig.argsPrefix, ...args], options);
}

async function runShell(command, options = {}) {
  return run(process.env.SHELL ?? "bash", ["-lc", command], options);
}

function buildOpenClawShellCommand(commandConfig, args, env = {}) {
  const envPrefix = Object.entries(env)
    .map(([key, value]) => `${key}=${quoteShellArg(String(value))}`)
    .join(" ");
  const command = `${commandConfig.shellPrefix} ${args.map(quoteShellArg).join(" ")}`;
  return envPrefix ? `${envPrefix} ${command}` : command;
}

function parseShellCapture(stdout) {
  const match = stdout.match(
    /^__CODE__(\d+)\n__OUT_START__\n([\s\S]*?)\n__OUT_END__\n__ERR_START__\n([\s\S]*?)\n__ERR_END__\n?$/,
  );
  if (!match) {
    throw new Error("failed to parse shell capture envelope");
  }

  return {
    code: Number(match[1]),
    stdout: match[2],
    stderr: match[3],
  };
}

async function runOpenClawCaptured(commandConfig, args, options = {}) {
  const shellCommand = [
    "out=$(mktemp)",
    "err=$(mktemp)",
    `${buildOpenClawShellCommand(commandConfig, args, options.env)} >\"$out\" 2>\"$err\"`,
    "code=$?",
    "printf '__CODE__%s\\n' \"$code\"",
    "printf '__OUT_START__\\n'",
    "cat \"$out\"",
    "printf '\\n__OUT_END__\\n'",
    "printf '__ERR_START__\\n'",
    "cat \"$err\"",
    "printf '\\n__ERR_END__\\n'",
  ].join("; ");

  const result = await runShell(shellCommand, { cwd: options.cwd ?? repoRoot });
  return parseShellCapture(result.stdout);
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} was not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseJsonCaptured(result, label) {
  const stdout = result.stdout.trim();
  if (stdout.length > 0) {
    return parseJson(stdout, label);
  }

  const stderr = result.stderr.trim();
  if (stderr.length > 0) {
    const stderrLines = stderr.split("\n");
    const jsonStart = stderrLines.findIndex((line) => line.trim().startsWith("{"));
    if (jsonStart >= 0) {
      try {
        return parseJson(stderrLines.slice(jsonStart).join("\n"), `${label} (stderr fallback)`);
      } catch {
        // Fall through to the diagnostic error below.
      }
    }

    throw new Error(`${label} was empty on stdout; stderr was:\n${stderr}`);
  }

  throw new Error(`${label} was empty on stdout and stderr`);
}

async function loadSecret(name) {
  const direct = process.env[name]?.trim();
  if (direct) {
    return direct;
  }

  const filePath = process.env[`${name}_FILE`]?.trim();
  if (!filePath) {
    return null;
  }

  const loaded = (await readFile(filePath, "utf8")).trim();
  return loaded.length > 0 ? loaded : null;
}

async function createValidationHome(prefix) {
  const fixedPath = process.env.OPENCLAW_VALIDATION_HOME?.trim();
  if (fixedPath) {
    await mkdir(fixedPath, { recursive: true });
    return { path: fixedPath, keep: true };
  }

  return {
    path: await mkdtemp(path.join(os.tmpdir(), prefix)),
    keep: process.env.OPENCLAW_KEEP_HOME === "1",
  };
}

async function selectLiveProvider() {
  const openAiKey = await loadSecret("OPENAI_API_KEY");
  if (openAiKey) {
    return {
      label: "OpenAI",
      extraEnv: { OPENAI_API_KEY: openAiKey },
      args: [
        "onboard",
        "--non-interactive",
        "--mode",
        "local",
        "--auth-choice",
        "openai-api-key",
        "--secret-input-mode",
        "ref",
        "--accept-risk",
        "--gateway-port",
        "18789",
        "--gateway-bind",
        "loopback",
        "--skip-health",
        "--skip-skills",
        "--json",
      ],
    };
  }

  return null;
}

async function runWrapperProbe(wrapperCommand, input, env = {}) {
  const shellCommand = [
    "in=$(mktemp)",
    "out=$(mktemp)",
    "err=$(mktemp)",
    `printf '%s\\n' ${quoteShellArg(JSON.stringify(input))} >\"$in\"`,
    `${buildOpenClawShellCommand(
      {
        shellPrefix: `${quoteShellArg(process.execPath)} --import tsx examples/openclaw-wrapper.ts`,
      },
      [],
      {
        OPENCLAW_WRAPPER_COMMAND: wrapperCommand,
        ...env,
      },
    )} <\"$in\" >\"$out\" 2>\"$err\"`,
    "code=$?",
    "printf '__CODE__%s\\n' \"$code\"",
    "printf '__OUT_START__\\n'",
    "cat \"$out\"",
    "printf '\\n__OUT_END__\\n'",
    "printf '__ERR_START__\\n'",
    "cat \"$err\"",
    "printf '\\n__ERR_END__\\n'",
  ].join("; ");

  const result = await runShell(shellCommand, { cwd: repoRoot });
  return parseShellCapture(result.stdout);
}

async function main() {
  const openclaw = resolveOpenClawCommand();
  line("OpenClaw Validation");
  line("====================");
  info(`Using OpenClaw command: ${openclaw.label}`);
  line();

  info("Step 1: verify CLI help exposes the scriptable agent surface");
  const help = await runOpenClawCaptured(openclaw, ["agent", "--help"]);
  if (help.code !== 0) {
    throw new Error(help.stderr.trim() || help.stdout.trim() || "openclaw agent --help failed");
  }
  if (!`${help.stdout}\n${help.stderr}`.includes("--json")) {
    throw new Error("openclaw agent --help did not advertise --json");
  }
  ok("CLI help includes the agent JSON surface");

  info("Step 2: verify failure mode keeps stdout clean in --json mode");
  const emptyHome = await mkdtemp(path.join(os.tmpdir(), "molttrade-openclaw-empty-"));
  try {
    const failure = await runOpenClawCaptured(
      openclaw,
      ["agent", "--agent", "main", "--message", "hi", "--json"],
      {
        env: { HOME: emptyHome },
      },
    );

    if (failure.code === 0) {
      throw new Error("expected nonzero exit without onboarding/auth");
    }
    if (failure.stdout.trim().length !== 0) {
      throw new Error("expected empty stdout on failure in --json mode");
    }
    if (failure.stderr.trim().length === 0) {
      throw new Error("expected diagnostic stderr on failure");
    }
    ok("Failure path keeps stdout empty and reports diagnostics on stderr");
  } finally {
    await rm(emptyHome, { recursive: true, force: true });
  }

  info("Step 3: verify the MoltTrade OpenClaw wrapper against a fake CLI");
  const fakeDir = await mkdtemp(path.join(os.tmpdir(), "molttrade-openclaw-fake-"));
  const fakeCli = path.join(fakeDir, "fake-openclaw");
  try {
    await writeFile(
      fakeCli,
      [
        "#!/usr/bin/env bash",
        "printf '%s\\n' '{\"runId\":\"run-1\",\"status\":\"completed\",\"summary\":\"ok\",\"result\":{\"payloads\":[{\"text\":\"{\\\"action\\\":\\\"defer\\\",\\\"reason\\\":\\\"wrapper validation\\\"}\"}]}}'",
      ].join("\n"),
      "utf8",
    );
    await chmod(fakeCli, 0o755);

    const wrapper = await runWrapperProbe(fakeCli, {
      kind: "quote",
      allowedActions: ["defer"],
      generatedAt: Date.now(),
    });
    if (wrapper.code !== 0) {
      throw new Error(wrapper.stderr.trim() || "wrapper exited nonzero against fake CLI");
    }
    const parsed = parseJson(wrapper.stdout.trim(), "OpenClaw wrapper stdout");
    if (parsed.action !== "defer") {
      throw new Error(`expected defer action from wrapper, got ${JSON.stringify(parsed)}`);
    }
    ok("Wrapper normalizes the real OpenClaw response shape into daemon JSON");
  } finally {
    await rm(fakeDir, { recursive: true, force: true });
  }

  info("Step 4: attempt live OpenClaw onboarding and success-path validation");
  if (simulateLive) {
    warn(
      "Simulated live mode enabled via OPENCLAW_VALIDATE_SIMULATE_LIVE=1. This run proves validator control flow only and is not promotion-eligible.",
    );
    const simulated = await createSimulatedLiveCli();
    try {
      const onboard = await runOpenClawCaptured(simulated.command, ["onboard", "--non-interactive", "--json"]);
      if (onboard.code !== 0) {
        throw new Error(onboard.stderr.trim() || "Simulated OpenClaw onboarding failed");
      }
      parseJsonCaptured(onboard, "Simulated OpenClaw onboard --json stdout");
      ok("Simulated non-interactive onboarding succeeded");

      const direct = await runOpenClawCaptured(
        simulated.command,
        ["agent", "--agent", "main", "--local", "--message", "simulated live validation", "--json"],
      );
      if (direct.code !== 0) {
        throw new Error(direct.stderr.trim() || "Simulated OpenClaw direct agent run failed");
      }
      const directJson = parseJsonCaptured(direct, "Simulated OpenClaw direct agent stdout");
      const directPayloads = directJson?.result?.payloads;
      if (!Array.isArray(directPayloads) || directPayloads.length === 0) {
        throw new Error("Simulated OpenClaw direct agent run returned no payloads");
      }
      ok("Simulated direct OpenClaw agent turn returned structured JSON with payloads");

      const dispatchWrapper = await runWrapperProbe(
        simulated.command.shellPrefix,
        {
          kind: "dispatch",
          allowedActions: ["skip"],
          generatedAt: Date.now(),
          validationNote: "choose skip because it is the only allowed action",
        },
      );
      if (dispatchWrapper.code !== 0) {
        throw new Error(dispatchWrapper.stderr.trim() || "Simulated dispatch wrapper probe failed");
      }
      const dispatchDecision = parseJsonCaptured(dispatchWrapper, "Simulated dispatch wrapper stdout");
      if (dispatchDecision.action !== "skip") {
        throw new Error(
          `expected skip from simulated dispatch wrapper, got ${JSON.stringify(dispatchDecision)}`,
        );
      }
      ok("Simulated wrapper returned a valid dispatch decision");

      const quoteWrapper = await runWrapperProbe(
        simulated.command.shellPrefix,
        {
          kind: "quote",
          allowedActions: ["defer"],
          generatedAt: Date.now(),
          validationNote: "choose defer because it is the only allowed action",
        },
      );
      if (quoteWrapper.code !== 0) {
        throw new Error(quoteWrapper.stderr.trim() || "Simulated quote wrapper probe failed");
      }
      const quoteDecision = parseJsonCaptured(quoteWrapper, "Simulated quote wrapper stdout");
      if (quoteDecision.action !== "defer") {
        throw new Error(`expected defer from simulated quote wrapper, got ${JSON.stringify(quoteDecision)}`);
      }
      ok("Simulated wrapper returned a valid quote decision");
      line();
      info("Simulated live validation completed");
      info("promotionEligible=false");
      return;
    } finally {
      await rm(simulated.fakeDir, { recursive: true, force: true });
    }
  }

  const provider = await selectLiveProvider();
  if (!provider) {
    warn(
      "Skipping live success path: set OPENAI_API_KEY or OPENAI_API_KEY_FILE to run non-interactive onboarding.",
    );
    line();
    line("Next command when credentials are ready:");
    line("  cd runtime/daemon");
    line("  OPENAI_API_KEY=... npm run validate:openclaw");
    line("  # or");
    line("  OPENAI_API_KEY_FILE=/path/to/openai-key.txt npm run validate:openclaw");
    return;
  }

  const liveHome = await createValidationHome("molttrade-openclaw-live-");
  try {
    const onboard = await runOpenClawCaptured(openclaw, provider.args, {
      env: {
        HOME: liveHome.path,
        ...provider.extraEnv,
      },
    });
    if (onboard.code !== 0) {
      throw new Error(onboard.stderr.trim() || "OpenClaw onboarding failed");
    }
    parseJsonCaptured(onboard, "OpenClaw onboard --json stdout");
    ok(`Non-interactive onboarding succeeded with ${provider.label}`);

    const directPrompt =
      'Return exactly this JSON and nothing else: {"action":"defer","reason":"live validation"}';
    const direct = await runOpenClawCaptured(
      openclaw,
      ["agent", "--agent", "main", "--local", "--message", directPrompt, "--json"],
      {
        env: {
          HOME: liveHome.path,
          ...provider.extraEnv,
        },
      },
    );
    if (direct.code !== 0) {
      throw new Error(direct.stderr.trim() || "OpenClaw direct agent run failed");
    }
    const directJson = parseJsonCaptured(direct, "OpenClaw direct agent stdout");
    const directPayloads = directJson?.result?.payloads;
    if (!Array.isArray(directPayloads) || directPayloads.length === 0) {
      throw new Error("OpenClaw direct agent run returned no payloads");
    }
    ok("Direct OpenClaw agent turn returned structured JSON with payloads");

    const dispatchWrapper = await runWrapperProbe(
      openclaw.shellPrefix,
      {
        kind: "dispatch",
        allowedActions: ["skip"],
        generatedAt: Date.now(),
        validationNote: "choose skip because it is the only allowed action",
      },
      {
        HOME: liveHome.path,
        OPENCLAW_FORCE_LOCAL: "1",
        ...provider.extraEnv,
      },
    );
    if (dispatchWrapper.code !== 0) {
      throw new Error(dispatchWrapper.stderr.trim() || "Dispatch wrapper probe failed");
    }
    const dispatchDecision = parseJsonCaptured(dispatchWrapper, "Dispatch wrapper stdout");
    if (dispatchDecision.action !== "skip") {
      throw new Error(`expected skip from dispatch wrapper, got ${JSON.stringify(dispatchDecision)}`);
    }
    ok("Wrapper returned a valid dispatch decision through a real OpenClaw run");

    const quoteWrapper = await runWrapperProbe(
      openclaw.shellPrefix,
      {
        kind: "quote",
        allowedActions: ["defer"],
        generatedAt: Date.now(),
        validationNote: "choose defer because it is the only allowed action",
      },
      {
        HOME: liveHome.path,
        OPENCLAW_FORCE_LOCAL: "1",
        ...provider.extraEnv,
      },
    );
    if (quoteWrapper.code !== 0) {
      throw new Error(quoteWrapper.stderr.trim() || "Quote wrapper probe failed");
    }
    const quoteDecision = parseJsonCaptured(quoteWrapper, "Quote wrapper stdout");
    if (quoteDecision.action !== "defer") {
      throw new Error(`expected defer from quote wrapper, got ${JSON.stringify(quoteDecision)}`);
    }
    ok("Wrapper returned a valid quote decision through a real OpenClaw run");
    await writeReadyStatus();
    line();
    if (liveHome.keep) {
      info(`Keeping OpenClaw validation HOME at ${liveHome.path}`);
    }
    info(`Recorded OpenClaw readiness in ${openclawStatusFile}`);
    ok("OpenClaw live validation completed");
  } finally {
    if (!liveHome.keep) {
      await rm(liveHome.path, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  line();
  fail(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
