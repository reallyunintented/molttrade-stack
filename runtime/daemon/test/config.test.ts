import { describe, it, expect } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { parseDaemonConfig } from "../src/config.js";

const validBase = {
  RPC_URL: "http://localhost:8545",
  CHAIN_ID: "8453",
  SETTLEMENT_CONTRACT: "0x1234567890123456789012345678901234567890",
  POLICY_REGISTRY: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
  TAKER_OWNER_ADDRESS: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  TAKER_SIGNER_PRIVATE_KEY: "0x" + "a".repeat(64),
  TAKER_RUNTIME_AUTH_PRIVATE_KEY: "0x" + "b".repeat(64),
  NETWORK_URL: "http://localhost:3000",
  NETWORK_AUTH_ORIGIN: "http://localhost:3000",
  TAKER_AGENT_ID: "00000000-0000-0000-0000-000000000001",
  TAKER_RUNTIME_INSTANCE_ID: "00000000-0000-0000-0000-000000000002",
  RELAYER_URL: "http://localhost:3100",
  RELAYER_AUTH_TOKEN: "a".repeat(64),
};

const ownerKey = "0x59c6995e998f97a5a0044976f6f73ec0f2cbf0f3bc0c63c5ef0a7b5a3bc8ab43";
const signerKey = "0x8b3a350cf5c34c9194ca3a545d3e0c89b46f7e5ad4d8f9b0c32d056d60f6f2d0";
const authKey = "0x0dbbe8c43c70fbcf8fb3b4d2a6d84c8f86cf0c8c1dcaf149048393ca5c7d072d";

describe("parseDaemonConfig", () => {
  it("parses valid config with defaults", () => {
    const config = parseDaemonConfig(validBase);
    expect(config.CHAIN_ID).toBe(8453);
    expect(config.INTERVAL_MS).toBe(5000);
    expect(config.HEARTBEAT_INTERVAL_MS).toBe(60_000);
    expect(config.RFQ_ENABLED).toBe(true);
    expect(config.MARKETPLACE_ENABLED).toBe(false);
    expect(config.MARKETPLACE_POLL_INTERVAL_MS).toBe(30_000);
    expect(config.MARKET_REFERENCE_PROVIDER).toBe("none");
    expect(config.MARKET_REFERENCE_MAX_AGE_SECONDS).toBeUndefined();
    expect(config.MAX_EXTERNAL_PRICE_DEVIATION_BPS).toBeUndefined();
    expect(config.DECISION_ENGINE).toBe("manual");
    expect(config.DECISION_TIMEOUT_MS).toBe(30_000);
    expect(config.HEALTH_PORT).toBe(4100);
    expect(config.ALLOWED_SELL_TOKENS).toEqual([]);
    expect(config.ALLOWED_BUY_TOKENS).toEqual([]);
    expect(config.ALLOWED_COUNTERPARTIES).toEqual([]);
    expect(config.MAX_SELL_AMOUNTS_PER_TOKEN).toEqual({});
    expect(config.DECISION_MANUAL_DIR).toBe(".daemon-decisions");
    expect(config.TAKER_SIGNER_ADDRESS).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(config.TAKER_RUNTIME_AUTH_ADDRESS).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it("parses token lists from comma-separated strings", () => {
    const config = parseDaemonConfig({
      ...validBase,
      ALLOWED_SELL_TOKENS: "0x1111111111111111111111111111111111111111,0x2222222222222222222222222222222222222222",
      ALLOWED_BUY_TOKENS: "0x3333333333333333333333333333333333333333",
    });
    expect(config.ALLOWED_SELL_TOKENS).toHaveLength(2);
    expect(config.ALLOWED_BUY_TOKENS).toHaveLength(1);
  });

  it("parses additive daemon feature flags from env strings", () => {
    const config = parseDaemonConfig({
      ...validBase,
      RFQ_ENABLED: "false",
      MARKETPLACE_ENABLED: "true",
      MARKETPLACE_POLL_INTERVAL_MS: "45000",
      MARKET_REFERENCE_PROVIDER: "static",
      MARKET_REFERENCE_STATIC_FILE: "./refs.json",
      MARKET_REFERENCE_MAX_AGE_SECONDS: "120",
      MAX_EXTERNAL_PRICE_DEVIATION_BPS: "75",
    });

    expect(config.RFQ_ENABLED).toBe(false);
    expect(config.MARKETPLACE_ENABLED).toBe(true);
    expect(config.MARKETPLACE_POLL_INTERVAL_MS).toBe(45_000);
    expect(config.MARKET_REFERENCE_PROVIDER).toBe("static");
    expect(config.MARKET_REFERENCE_STATIC_FILE).toBe("./refs.json");
    expect(config.MARKET_REFERENCE_MAX_AGE_SECONDS).toBe(120);
    expect(config.MAX_EXTERNAL_PRICE_DEVIATION_BPS).toBe(75);
  });

  it("parses oracle market-reference config and optional reference RPC url", () => {
    const config = parseDaemonConfig({
      ...validBase,
      MARKET_REFERENCE_PROVIDER: "oracle",
      MARKET_REFERENCE_ORACLE_FILE: "./oracle-reference.json",
      MARKET_REFERENCE_RPC_URL: "https://eth.example.invalid",
    });

    expect(config.MARKET_REFERENCE_PROVIDER).toBe("oracle");
    expect(config.MARKET_REFERENCE_ORACLE_FILE).toBe("./oracle-reference.json");
    expect(config.MARKET_REFERENCE_RPC_URL).toBe("https://eth.example.invalid");
  });

  it("parses MAX_SELL_AMOUNTS_PER_TOKEN as a bigint map", () => {
    const config = parseDaemonConfig({
      ...validBase,
      MAX_SELL_AMOUNTS_PER_TOKEN:
        '{"0x1111111111111111111111111111111111111111":"1000000000000000000"}',
    });
    expect(config.MAX_SELL_AMOUNTS_PER_TOKEN).toEqual({
      "0x1111111111111111111111111111111111111111": 1000000000000000000n,
    });
  });

  it("throws when DECISION_ENGINE=command and DECISION_COMMAND is missing", () => {
    expect(() =>
      parseDaemonConfig({ ...validBase, DECISION_ENGINE: "command" }),
    ).toThrow("DECISION_COMMAND");
  });

  it("accepts DECISION_ENGINE=command when DECISION_COMMAND is set", () => {
    const config = parseDaemonConfig({
      ...validBase,
      DECISION_ENGINE: "command",
      DECISION_COMMAND: "npx claude --print",
    });
    expect(config.DECISION_COMMAND).toBe("npx claude --print");
  });

  it("throws when MARKET_REFERENCE_PROVIDER=static and the file is missing", () => {
    expect(() =>
      parseDaemonConfig({
        ...validBase,
        MARKET_REFERENCE_PROVIDER: "static",
      }),
    ).toThrow("MARKET_REFERENCE_STATIC_FILE");
  });

  it("throws when MARKET_REFERENCE_PROVIDER=oracle and the file is missing", () => {
    expect(() =>
      parseDaemonConfig({
        ...validBase,
        MARKET_REFERENCE_PROVIDER: "oracle",
      }),
    ).toThrow("MARKET_REFERENCE_ORACLE_FILE");
  });

  it("throws on invalid SETTLEMENT_CONTRACT address", () => {
    expect(() =>
      parseDaemonConfig({ ...validBase, SETTLEMENT_CONTRACT: "not-an-address" }),
    ).toThrow();
  });

  it("throws on missing required field", () => {
    const { RPC_URL: _, ...missing } = validBase;
    expect(() => parseDaemonConfig(missing)).toThrow();
  });

  it("accepts runtime bundle aliases", () => {
    const config = parseDaemonConfig({
      ...validBase,
      TAKER_AGENT_ID: undefined,
      TAKER_RUNTIME_INSTANCE_ID: undefined,
      NETWORK_AUTH_ORIGIN: undefined,
      AGENT_ID: "00000000-0000-0000-0000-000000000011",
      RUNTIME_INSTANCE_ID: "00000000-0000-0000-0000-000000000022",
      NETWORK_ORIGIN: "http://127.0.0.1:5173",
    });

    expect(config.TAKER_AGENT_ID).toBe("00000000-0000-0000-0000-000000000011");
    expect(config.TAKER_RUNTIME_INSTANCE_ID).toBe("00000000-0000-0000-0000-000000000022");
    expect(config.NETWORK_AUTH_ORIGIN).toBe("http://127.0.0.1:5173");
  });

  it("prefers daemon-native keys over runtime bundle aliases", () => {
    const config = parseDaemonConfig({
      ...validBase,
      AGENT_ID: "00000000-0000-0000-0000-000000000011",
      RUNTIME_INSTANCE_ID: "00000000-0000-0000-0000-000000000022",
      NETWORK_ORIGIN: "http://127.0.0.1:9999",
    });

    expect(config.TAKER_AGENT_ID).toBe(validBase.TAKER_AGENT_ID);
    expect(config.TAKER_RUNTIME_INSTANCE_ID).toBe(validBase.TAKER_RUNTIME_INSTANCE_ID);
    expect(config.NETWORK_AUTH_ORIGIN).toBe(validBase.NETWORK_AUTH_ORIGIN);
  });

  it("derives TAKER_OWNER_ADDRESS from TAKER_PRIVATE_KEY compatibility input", () => {
    const config = parseDaemonConfig({
      ...validBase,
      TAKER_OWNER_ADDRESS: undefined,
      TAKER_PRIVATE_KEY: ownerKey,
      TAKER_SIGNER_PRIVATE_KEY: signerKey,
      TAKER_RUNTIME_AUTH_PRIVATE_KEY: authKey,
    });

    expect(config.TAKER_OWNER_ADDRESS).toBe(privateKeyToAccount(ownerKey).address);
  });

  it("throws when allowlist entries are not addresses", () => {
    expect(() =>
      parseDaemonConfig({
        ...validBase,
        ALLOWED_SELL_TOKENS: "0xPeer1",
      }),
    ).toThrow();
  });

  it("throws when signer key maps to the owner address", () => {
    expect(() =>
      parseDaemonConfig({
        ...validBase,
        TAKER_OWNER_ADDRESS: undefined,
        TAKER_PRIVATE_KEY: ownerKey,
        TAKER_SIGNER_PRIVATE_KEY: ownerKey,
        TAKER_RUNTIME_AUTH_PRIVATE_KEY: authKey,
      }),
    ).toThrow("TAKER_SIGNER_PRIVATE_KEY");
  });

  it("throws when auth key maps to the owner address", () => {
    expect(() =>
      parseDaemonConfig({
        ...validBase,
        TAKER_OWNER_ADDRESS: undefined,
        TAKER_PRIVATE_KEY: ownerKey,
        TAKER_SIGNER_PRIVATE_KEY: signerKey,
        TAKER_RUNTIME_AUTH_PRIVATE_KEY: ownerKey,
      }),
    ).toThrow("TAKER_RUNTIME_AUTH_PRIVATE_KEY");
  });
});
