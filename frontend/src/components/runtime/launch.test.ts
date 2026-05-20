import { describe, expect, it } from "vitest";

import {
  RUNTIME_HOSTS,
  buildDaemonEnv,
  buildLaunchCommand,
  parseRuntimeBundleEnv,
} from "./launch";

describe("runtime launch helpers", () => {
  it("parses the network service bundle env into a runtime bundle shape", () => {
    const bundle = parseRuntimeBundleEnv([
      "AGENT_ID=00000000-0000-0000-0000-000000000001",
      "RUNTIME_INSTANCE_ID=00000000-0000-0000-0000-000000000002",
      "NETWORK_URL=http://127.0.0.1:4001",
      "NETWORK_ORIGIN=http://127.0.0.1:5173",
      "RELAYER_URL=http://127.0.0.1:3000",
      "CHAIN_ID=8453",
      "SETTLEMENT_CONTRACT=0x1234567890123456789012345678901234567890",
      "POLICY_REGISTRY=0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
      "SIGNER_ADDRESS=0x1111111111111111111111111111111111111111",
      "RUNTIME_ROLE=taker",
    ].join("\n"));

    expect(bundle.agentId).toBe("00000000-0000-0000-0000-000000000001");
    expect(bundle.runtimeInstanceId).toBe("00000000-0000-0000-0000-000000000002");
    expect(bundle.networkOrigin).toBe("http://127.0.0.1:5173");
    expect(bundle.expectedSignerAddress).toBe("0x1111111111111111111111111111111111111111");
    expect(bundle.runtimeRole).toBe("taker");
  });

  it("builds daemon env from the connection bundle", () => {
    const env = buildDaemonEnv({
      agentId: "00000000-0000-0000-0000-000000000001",
      runtimeInstanceId: "00000000-0000-0000-0000-000000000002",
      runtimeRole: "taker",
      networkUrl: "http://127.0.0.1:4001",
      networkOrigin: "http://127.0.0.1:5173",
      relayerUrl: "http://127.0.0.1:3000",
      chainId: 8453,
      settlementContract: "0x1234567890123456789012345678901234567890",
      policyRegistry: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
      expectedSignerAddress: "0x1111111111111111111111111111111111111111",
      env: "AGENT_ID=...",
    });

    expect(env).toContain("TAKER_AGENT_ID=00000000-0000-0000-0000-000000000001");
    expect(env).toContain("NETWORK_AUTH_ORIGIN=http://127.0.0.1:5173");
    expect(env).toContain("REGISTERED_RUNTIME_AUTH_SIGNER=0x1111111111111111111111111111111111111111");
    expect(env).toContain("TAKER_SIGNER_PRIVATE_KEY=__SETTLEMENT_SIGNER_PRIVATE_KEY__");
  });

  it("builds wrapper launch commands for supported hosts", () => {
    expect(buildLaunchCommand("claude_code")).toContain("node examples/claude-wrapper.ts");
    expect(buildLaunchCommand("codex")).toContain("node examples/codex-wrapper.ts");
    expect(buildLaunchCommand("openclaw")).toContain("node examples/openclaw-wrapper.ts");
    expect(buildLaunchCommand("openclaw")).toContain('OPENCLAW_WRAPPER_COMMAND="openclaw"');
    expect(buildLaunchCommand("generic")).toContain('<your-json-wrapper-command>');
  });

  it("derives the OpenClaw host label from the recorded validation status", () => {
    const host = RUNTIME_HOSTS.find((entry) => entry.id === "openclaw");
    expect(host).toBeDefined();
    expect(host?.status).toBe("experimental");
    expect(host?.summary).toContain("pending a live model-auth E2E run");
  });
});
