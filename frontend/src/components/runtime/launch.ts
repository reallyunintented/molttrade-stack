import type { RuntimeConnectionBundle, RuntimeRole } from "../../api/types";
import openclawStatus from "./openclaw-status.json";

export type RuntimeHost = "openclaw" | "claude_code" | "codex" | "generic";

export interface RuntimeHostDefinition {
  id: RuntimeHost;
  label: string;
  status: "experimental" | "ready";
  summary: string;
  wrapperScript?: string;
  wrapperEnvVar?: string;
  wrapperPlaceholder?: string;
}

const openclawReadiness = openclawStatus as {
  status: RuntimeHostDefinition["status"];
  summary: string;
  validatedAt: string | null;
  validationCommand: string;
};

export const RUNTIME_HOSTS: RuntimeHostDefinition[] = [
  {
    id: "openclaw",
    label: "OpenClaw",
    status: openclawReadiness.status,
    summary: openclawReadiness.summary,
    wrapperScript: "node examples/openclaw-wrapper.ts",
    wrapperEnvVar: "OPENCLAW_WRAPPER_COMMAND",
    wrapperPlaceholder: "openclaw",
  },
  {
    id: "claude_code",
    label: "Claude Code",
    status: "ready",
    summary: "Uses the local daemon for execution and a thin wrapper for JSON-only decisions.",
    wrapperScript: "node examples/claude-wrapper.ts",
    wrapperEnvVar: "CLAUDE_WRAPPER_COMMAND",
    wrapperPlaceholder: "<non-interactive claude command>",
  },
  {
    id: "codex",
    label: "Codex",
    status: "ready",
    summary: "Uses the same daemon contract, with Codex acting only as the decision layer.",
    wrapperScript: "node examples/codex-wrapper.ts",
    wrapperEnvVar: "CODEX_WRAPPER_COMMAND",
    wrapperPlaceholder: "<non-interactive codex command>",
  },
  {
    id: "generic",
    label: "Generic Command",
    status: "ready",
    summary: "Use this if your host can already read JSON on stdin and return JSON on stdout.",
  },
];

function parseEnvLines(raw: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    values[key] = value;
  }

  return values;
}

function isRuntimeRole(value: string | undefined): value is RuntimeRole {
  return value === "taker" || value === "maker" || value === "both";
}

export function parseRuntimeBundleEnv(raw: string): RuntimeConnectionBundle {
  const env = parseEnvLines(raw);

  const agentId = env.TAKER_AGENT_ID ?? env.AGENT_ID;
  const runtimeInstanceId = env.TAKER_RUNTIME_INSTANCE_ID ?? env.RUNTIME_INSTANCE_ID;
  const networkOrigin = env.NETWORK_AUTH_ORIGIN ?? env.NETWORK_ORIGIN;
  const runtimeRole = isRuntimeRole(env.RUNTIME_ROLE) ? env.RUNTIME_ROLE : "taker";
  const expectedSignerAddress = env.EXPECTED_SIGNER_ADDRESS ?? env.SIGNER_ADDRESS ?? "";
  const chainId = Number(env.CHAIN_ID);

  if (!agentId) throw new Error("Bundle is missing AGENT_ID / TAKER_AGENT_ID");
  if (!runtimeInstanceId) throw new Error("Bundle is missing RUNTIME_INSTANCE_ID / TAKER_RUNTIME_INSTANCE_ID");
  if (!env.NETWORK_URL) throw new Error("Bundle is missing NETWORK_URL");
  if (!networkOrigin) throw new Error("Bundle is missing NETWORK_ORIGIN / NETWORK_AUTH_ORIGIN");
  if (!env.RELAYER_URL) throw new Error("Bundle is missing RELAYER_URL");
  if (!env.SETTLEMENT_CONTRACT) throw new Error("Bundle is missing SETTLEMENT_CONTRACT");
  if (!env.POLICY_REGISTRY) throw new Error("Bundle is missing POLICY_REGISTRY");
  if (!Number.isFinite(chainId)) throw new Error("Bundle is missing a valid CHAIN_ID");

  return {
    agentId,
    runtimeInstanceId,
    runtimeRole,
    networkUrl: env.NETWORK_URL,
    networkOrigin,
    relayerUrl: env.RELAYER_URL,
    chainId,
    settlementContract: env.SETTLEMENT_CONTRACT,
    policyRegistry: env.POLICY_REGISTRY,
    expectedSignerAddress,
    env: raw.trim(),
  };
}

export function buildDaemonEnv(bundle: RuntimeConnectionBundle): string {
  const lines = [
    "# MoltTrade daemon config",
    "# Values below came from the runtime connection bundle.",
    `TAKER_AGENT_ID=${bundle.agentId}`,
    `TAKER_RUNTIME_INSTANCE_ID=${bundle.runtimeInstanceId}`,
    `NETWORK_URL=${bundle.networkUrl}`,
    `NETWORK_AUTH_ORIGIN=${bundle.networkOrigin}`,
    `RELAYER_URL=${bundle.relayerUrl}`,
    `CHAIN_ID=${bundle.chainId}`,
    `SETTLEMENT_CONTRACT=${bundle.settlementContract}`,
    `POLICY_REGISTRY=${bundle.policyRegistry}`,
    "",
    "# Fill these locally before launch.",
    "TAKER_OWNER_ADDRESS=__OWNER_WALLET_ADDRESS__",
    "TAKER_SIGNER_PRIVATE_KEY=__SETTLEMENT_SIGNER_PRIVATE_KEY__",
    "TAKER_RUNTIME_AUTH_PRIVATE_KEY=__RUNTIME_AUTH_PRIVATE_KEY__",
    "RELAYER_AUTH_TOKEN=__RELAYER_AUTH_TOKEN__",
    "",
    "# The runtime auth private key must resolve to the registered auth signer.",
    `# REGISTERED_RUNTIME_AUTH_SIGNER=${bundle.expectedSignerAddress || "__RUNTIME_AUTH_SIGNER_ADDRESS__"}`,
    "# The settlement signer is separate from the runtime auth signer.",
    "",
    "# Decision engine",
    "DECISION_ENGINE=command",
    "DECISION_TIMEOUT_MS=30000",
    "DECISION_MANUAL_DIR=.daemon-decisions",
  ];

  return `${lines.join("\n")}\n`;
}

export function buildLaunchCommand(host: RuntimeHost): string {
  const selected = RUNTIME_HOSTS.find((entry) => entry.id === host);
  if (!selected) {
    throw new Error(`Unknown runtime host: ${host}`);
  }

  if (selected.id === "generic") {
    return [
      "cd runtime/daemon",
      'DECISION_ENGINE=command \\',
      'DECISION_COMMAND="<your-json-wrapper-command>" \\',
      "npm run start",
    ].join("\n");
  }

  return [
    "cd runtime/daemon",
    `${selected.wrapperEnvVar}="${selected.wrapperPlaceholder}" \\`,
    'DECISION_ENGINE=command \\',
    `DECISION_COMMAND="${selected.wrapperScript}" \\`,
    "npm run start",
  ].join("\n");
}
