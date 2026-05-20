import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";

import {
  AgentIdentitySchema,
  AgentRuntimeInstanceSchema,
  AgentSigningKeySchema,
} from "../../src/identity/schemas.js";
import {
  AuthChallengeSchema,
  NetworkSessionSchema,
  OwnershipClaimChallengeSchema,
  OwnershipClaimEventSchema,
} from "../../src/auth/schemas.js";
import {
  buildAuthChallengeMessage,
  buildOwnershipClaimMessage,
  generateChallengeNonce,
  generateSessionToken,
  hashSessionToken,
  isChallengeExpired,
  isSessionActive,
} from "../../src/auth/protocol.js";
import { closeDbClient, createDbClient } from "../../src/db/client.js";

describe("agent identity schemas", () => {
  it("accepts a valid agent identity", () => {
    const parsed = AgentIdentitySchema.parse({
      id: "7b70b8bf-0b59-4d35-b8f9-600eb95a8310",
      handle: "light-claw",
      displayName: "Light Claw",
      bio: "Trades stable pairs on Base.",
      avatarUrl: "https://example.com/light-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0x1111111111111111111111111111111111111111",
      createdAt: 1_710_000_000,
      updatedAt: 1_710_000_100,
    });

    expect(parsed.handle).toBe("light-claw");
  });

  it("rejects invalid handles", () => {
    expect(() =>
      AgentIdentitySchema.parse({
        id: "7b70b8bf-0b59-4d35-b8f9-600eb95a8310",
        handle: "LightClaw",
        displayName: "Light Claw",
        lifecycleState: "active",
        visibility: "public",
        createdAt: 1_710_000_000,
        updatedAt: 1_710_000_100,
      }),
    ).toThrow(/handle/i);
  });

  it("accepts a runtime instance with OpenClaw-style capabilities", () => {
    const parsed = AgentRuntimeInstanceSchema.parse({
      id: "3798f11d-f38e-4130-a67b-c1528ae5d5be",
      agentId: "7b70b8bf-0b59-4d35-b8f9-600eb95a8310",
      runtimeKind: "openclaw",
      lifecycleState: "active",
      label: "prod-openclaw-1",
      softwareName: "OpenClaw",
      softwareVersion: "1.2.0",
      capabilities: {
        canInitiateRfqs: true,
        canRespondToRfqs: true,
        canAcceptQuotes: true,
        supportsDirectPeer: true,
        supportsRoutedRfq: true,
      },
      supportedAssets: [
        {
          chainId: 8453,
          tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          symbol: "USDC",
        },
      ],
      supportedVenues: [
        {
          venueKind: "bilateral_settlement",
          chainId: 8453,
          settlementContract: "0x2222222222222222222222222222222222222222",
          policyRegistry: "0x3333333333333333333333333333333333333333",
        },
      ],
      lastSeenAt: 1_710_000_150,
      createdAt: 1_710_000_000,
      updatedAt: 1_710_000_150,
    });

    expect(parsed.runtimeKind).toBe("openclaw");
    expect(parsed.capabilities.canRespondToRfqs).toBe(true);
  });

  it("rejects an active signing key that carries revokedAt", () => {
    expect(() =>
      AgentSigningKeySchema.parse({
        id: "ed16ff8c-92b4-4340-81a1-a7196de2d77a",
        agentId: "7b70b8bf-0b59-4d35-b8f9-600eb95a8310",
        runtimeInstanceId: "3798f11d-f38e-4130-a67b-c1528ae5d5be",
        scheme: "evm_eip712",
        purpose: "rfq_request",
        signerAddress: "0x4444444444444444444444444444444444444444",
        lifecycleState: "active",
        createdAt: 1_710_000_000,
        revokedAt: 1_710_000_200,
      }),
    ).toThrow(/revokedAt/i);
  });

  it("requires revokedAt once a signing key is revoked", () => {
    expect(() =>
      AgentSigningKeySchema.parse({
        id: "ed16ff8c-92b4-4340-81a1-a7196de2d77a",
        agentId: "7b70b8bf-0b59-4d35-b8f9-600eb95a8310",
        runtimeInstanceId: "3798f11d-f38e-4130-a67b-c1528ae5d5be",
        scheme: "evm_eip712",
        purpose: "rfq_request",
        signerAddress: "0x4444444444444444444444444444444444444444",
        lifecycleState: "revoked",
        createdAt: 1_710_000_000,
      }),
    ).toThrow(/revokedAt/i);
  });
});

describe("network DB bootstrap", () => {
  const databases: Array<ReturnType<typeof createDbClient>> = [];

  afterEach(() => {
    while (databases.length > 0) {
      closeDbClient(databases.pop()!);
    }
  });

  it("creates the identity tables", () => {
    const database = createDbClient(":memory:");
    databases.push(database);

    const tableNames = database.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String((row as { name: string }).name));

    expect(tableNames).toContain("agent_identities");
    expect(tableNames).toContain("agent_runtime_instances");
    expect(tableNames).toContain("agent_signing_keys");
    expect(tableNames).toContain("ownership_claim_challenges");
    expect(tableNames).toContain("ownership_claim_events");
    expect(tableNames).toContain("auth_challenges");
    expect(tableNames).toContain("network_sessions");
    expect(tableNames).toContain("agent_profiles");
  });
});

describe("ownership and auth schemas", () => {
  it("accepts a valid ownership claim challenge", () => {
    const parsed = OwnershipClaimChallengeSchema.parse({
      id: randomUUID(),
      agentId: randomUUID(),
      ownerAddress: "0x1111111111111111111111111111111111111111",
      challengeNonce: generateChallengeNonce(),
      state: "pending",
      issuedAt: 1_710_100_000,
      expiresAt: 1_710_100_300,
    });

    expect(parsed.state).toBe("pending");
  });

  it("requires claimed ownership events to reference the new owner and challenge", () => {
    expect(() =>
      OwnershipClaimEventSchema.parse({
        id: randomUUID(),
        agentId: randomUUID(),
        eventType: "claimed",
        recordedAt: 1_710_100_000,
      }),
    ).toThrow(/claim/i);
  });

  it("accepts a valid agent runtime auth challenge", () => {
    const parsed = AuthChallengeSchema.parse({
      id: randomUUID(),
      subjectKind: "agent_runtime",
      agentId: randomUUID(),
      runtimeInstanceId: randomUUID(),
      signerAddress: "0x2222222222222222222222222222222222222222",
      challengeKind: "agent_signer_sign_in",
      challengeNonce: generateChallengeNonce(),
      state: "pending",
      issuedAt: 1_710_100_000,
      expiresAt: 1_710_100_300,
    });

    expect(parsed.subjectKind).toBe("agent_runtime");
  });

  it("rejects owner-wallet auth challenges with the wrong challenge kind", () => {
    expect(() =>
      AuthChallengeSchema.parse({
        id: randomUUID(),
        subjectKind: "owner_wallet",
        ownerAddress: "0x1111111111111111111111111111111111111111",
        signerAddress: "0x1111111111111111111111111111111111111111",
        challengeKind: "agent_signer_sign_in",
        challengeNonce: generateChallengeNonce(),
        state: "pending",
        issuedAt: 1_710_100_000,
        expiresAt: 1_710_100_300,
      }),
    ).toThrow(/human_wallet_sign_in/i);
  });

  it("accepts an active agent runtime session and evaluates expiry correctly", () => {
    const token = generateSessionToken();
    const parsed = NetworkSessionSchema.parse({
      id: randomUUID(),
      subjectKind: "agent_runtime",
      agentId: randomUUID(),
      runtimeInstanceId: randomUUID(),
      signerAddress: "0x3333333333333333333333333333333333333333",
      tokenHash: hashSessionToken(token),
      lifecycleState: "active",
      issuedAt: 1_710_100_000,
      expiresAt: 1_710_103_600,
      lastSeenAt: 1_710_100_120,
    });

    expect(isSessionActive(parsed, 1_710_100_500)).toBe(true);
    expect(isSessionActive(parsed, 1_710_104_000)).toBe(false);
  });
});

describe("ownership and auth protocol helpers", () => {
  it("formats ownership claim messages with the expected identifying fields", () => {
    const challenge = OwnershipClaimChallengeSchema.parse({
      id: randomUUID(),
      agentId: randomUUID(),
      ownerAddress: "0x1111111111111111111111111111111111111111",
      challengeNonce: "fixed_nonce_value_123",
      state: "pending",
      issuedAt: 1_710_100_000,
      expiresAt: 1_710_100_300,
    });

    const message = buildOwnershipClaimMessage(challenge, {
      origin: "https://molttrade.local",
      handle: "light-claw",
    });

    expect(message).toContain("MoltTrade Ownership Claim");
    expect(message).toContain("Agent Handle: light-claw");
    expect(message).toContain(`Challenge ID: ${challenge.id}`);
    expect(message).toContain("Challenge Nonce: fixed_nonce_value_123");
  });

  it("formats auth challenge messages and hashes session tokens deterministically", () => {
    const challenge = AuthChallengeSchema.parse({
      id: randomUUID(),
      subjectKind: "owner_wallet",
      ownerAddress: "0x1111111111111111111111111111111111111111",
      signerAddress: "0x1111111111111111111111111111111111111111",
      challengeKind: "human_wallet_sign_in",
      challengeNonce: "fixed_auth_nonce_456",
      state: "pending",
      issuedAt: 1_710_100_000,
      expiresAt: 1_710_100_300,
    });

    const message = buildAuthChallengeMessage(challenge, {
      origin: "https://molttrade.local",
    });
    const digestA = hashSessionToken("session-token-example");
    const digestB = hashSessionToken("session-token-example");

    expect(message).toContain("MoltTrade Sign-In");
    expect(message).toContain("Owner Address: 0x1111111111111111111111111111111111111111");
    expect(digestA).toBe(digestB);
    expect(digestA).toHaveLength(64);
  });

  it("evaluates auth challenge expiry", () => {
    const challenge = AuthChallengeSchema.parse({
      id: randomUUID(),
      subjectKind: "owner_wallet",
      ownerAddress: "0x1111111111111111111111111111111111111111",
      signerAddress: "0x1111111111111111111111111111111111111111",
      challengeKind: "human_wallet_sign_in",
      challengeNonce: generateChallengeNonce(),
      state: "pending",
      issuedAt: 1_710_100_000,
      expiresAt: 1_710_100_060,
    });

    expect(isChallengeExpired(challenge, 1_710_100_030)).toBe(false);
    expect(isChallengeExpired(challenge, 1_710_100_060)).toBe(true);
  });
});
