import { describe, expect, it } from "vitest";

import { parseTakerConfig } from "../src/config.js";

const baseEnv = {
  RPC_URL: "http://127.0.0.1:8545",
  TAKER_PRIVATE_KEY: `0x${"11".repeat(32)}`,
  SETTLEMENT_CONTRACT: `0x${"22".repeat(20)}`,
  POLICY_REGISTRY: `0x${"33".repeat(20)}`,
  RELAYER_URL: "http://127.0.0.1:3000",
  RELAYER_AUTH_TOKEN: "a".repeat(64),
};

describe("parseTakerConfig", () => {
  it("selects queue mode when the full runtime config is present", () => {
    const parsed = parseTakerConfig({
      ...baseEnv,
      NETWORK_URL: "http://127.0.0.1:4001",
      NETWORK_AUTH_ORIGIN: "http://127.0.0.1:5173",
      TAKER_AGENT_ID: "11111111-1111-4111-8111-111111111111",
      TAKER_RUNTIME_INSTANCE_ID: "33333333-3333-4333-8333-333333333333",
      TAKER_SIGNER_PRIVATE_KEY: `0x${"44".repeat(32)}`,
      TAKER_RUNTIME_AUTH_PRIVATE_KEY: `0x${"55".repeat(32)}`,
    });

    expect(parsed.mode).toBe("queue");
  });

  it("fails closed on partial runtime config instead of falling back to legacy mode", () => {
    expect(() =>
      parseTakerConfig({
        ...baseEnv,
        NETWORK_URL: "http://127.0.0.1:4001",
        TAKER_AGENT_ID: "11111111-1111-4111-8111-111111111111",
      }),
    ).toThrow(/Partial taker runtime config/);
  });

  it("falls back to legacy mode when no queue-worker fields are present", () => {
    const parsed = parseTakerConfig({
      ...baseEnv,
      TARGET_PEER: `0x${"66".repeat(20)}`,
      SELL_TOKEN: `0x${"77".repeat(20)}`,
      BUY_TOKEN: `0x${"88".repeat(20)}`,
      SELL_AMOUNT: "1000",
      MIN_BUY_AMOUNT: "900",
    });

    expect(parsed.mode).toBe("legacy");
  });
});
