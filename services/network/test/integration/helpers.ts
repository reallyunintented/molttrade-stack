import { createDbClient, type NetworkDatabase } from "../../src/db/client.js";
import { createApp, type AppDeps } from "../../src/server.js";
import type { Hono } from "hono";
import { insertAgentIdentity } from "../../src/db/identity.js";
import {
  insertAgentRuntimeInstance,
  insertAgentSigningKey,
} from "../../src/db/runtime.js";
import { eq } from "drizzle-orm";
import * as schema from "../../src/db/schema.js";
import { insertNetworkSession } from "../../src/db/auth.js";
import { generateSessionToken, hashSessionToken } from "../../src/auth/protocol.js";
import { upsertAgentProfile } from "../../src/profile/repository.js";
import type { RelayerMarketplaceClient } from "../../src/clients/relayer-marketplace.js";

export interface TestApp {
  app: Hono;
  db: NetworkDatabase;
}

export type MockChainClient = {
  readActiveAgent: (ownerAddress: string) => Promise<string>;
  readPolicyNonce: (ownerAddress: string) => Promise<number>;
};

export function createTestApp(overrides?: {
  chainClient?: MockChainClient;
  configOverrides?: Partial<AppDeps["config"]>;
  relayerMarketplace?: RelayerMarketplaceClient;
}): TestApp {
  const db = createDbClient(":memory:");
  const deps: AppDeps = {
    db,
    config: {
      HOST: "127.0.0.1",
      PORT: 4001,
      DATABASE_URL: ":memory:",
      ORIGIN: "http://localhost:5173",
      CHALLENGE_TTL_SECONDS: 300,
      SESSION_TTL_SECONDS: 86400,
      CHAIN_ID: 8453,
      RPC_URL: "http://localhost:8545",
      POLICY_REGISTRY: "0x0000000000000000000000000000000000000001",
      SETTLEMENT_CONTRACT: "0x0000000000000000000000000000000000000002",
      RELAYER_URL: "http://localhost:4000",
      RUNTIME_HEALTHY_SECS: 120,
      RUNTIME_STALE_SECS: 600,
      AUTH_SESSION_RATE_LIMIT_WINDOW_SECS: 60,
      AUTH_SESSION_RATE_LIMIT_MAX: 20,
      RUNTIME_CHALLENGE_RATE_LIMIT_WINDOW_SECS: 60,
      RUNTIME_CHALLENGE_RATE_LIMIT_MAX: 10,
      RUNTIME_MGMT_RATE_LIMIT_WINDOW_SECS: 60,
      RUNTIME_MGMT_RATE_LIMIT_MAX: 10,
      AGENT_REG_RATE_LIMIT_WINDOW_SECS: 60,
      AGENT_REG_RATE_LIMIT_MAX: 5,
      TRADE_REQ_RATE_LIMIT_WINDOW_SECS: 60,
      TRADE_REQ_RATE_LIMIT_MAX: 10,
      ...overrides?.configOverrides,
    },
    chainClient: overrides?.chainClient ?? {
      readActiveAgent: async () => "0x0000000000000000000000000000000000000000",
      readPolicyNonce: async () => 0,
    },
    relayerMarketplace: overrides?.relayerMarketplace ?? {
      fetchListings: async () => [],
      fetchListingDetail: async () => null,
      fetchReputation: async () => null,
      fetchPresence: async () => null,
      fetchThreadsByParticipant: async () => [],
      fetchThreadDetail: async () => null,
      fetchHandoffByThread: async () => null,
      fetchHandoffStatus: async () => null,
    } satisfies RelayerMarketplaceClient,
  };
  const app = createApp(deps);
  return { app, db };
}

export function seedAgentIdentity(
  db: NetworkDatabase,
  args: {
    handle: string;
    displayName?: string;
    ownerAddress?: `0x${string}` | null;
    ownershipVerified?: boolean;
    ownershipVerifiedAt?: number;
  },
): string {
  const now = Math.floor(Date.now() / 1000);
  const id = crypto.randomUUID();

  insertAgentIdentity(db.db, {
    id,
    handle: args.handle,
    displayName: args.displayName ?? args.handle,
    bio: null,
    avatarUrl: null,
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: args.ownerAddress ?? null,
    ownershipVerified: args.ownershipVerified ? 1 : 0,
    ownershipVerifiedAt: args.ownershipVerified ? (args.ownershipVerifiedAt ?? now) : null,
    createdAt: now,
    updatedAt: now,
  });

  return id;
}

export function seedSigningKey(
  db: NetworkDatabase,
  args: {
    agentId: string;
    signerAddress?: `0x${string}`;
    purpose?: string;
    lifecycleState?: string;
  },
): string {
  const now = Math.floor(Date.now() / 1000);
  const id = crypto.randomUUID();
  insertAgentSigningKey(db.db, {
    id,
    agentId: args.agentId,
    runtimeInstanceId: null,
    scheme: "evm_personal_sign",
    purpose: args.purpose ?? "network_auth",
    signerAddress: args.signerAddress ?? `0x${id.replace(/-/g, "").slice(0, 40)}`,
    lifecycleState: args.lifecycleState ?? "active",
    createdAt: now,
    revokedAt: null,
  });
  return id;
}

export function getSigningKey(
  db: NetworkDatabase,
  keyId: string,
): typeof schema.agentSigningKeys.$inferSelect | undefined {
  return db.db.select().from(schema.agentSigningKeys).where(eq(schema.agentSigningKeys.id, keyId)).get();
}

export function seedRuntimeAuth(
  db: NetworkDatabase,
  args: {
    agentId: string;
    signerAddress: `0x${string}`;
    runtimeInstanceId?: string;
    runtimeRole?: "taker" | "maker" | "both";
    lastSeenAt?: number | null;
    lifecycleState?: "provisioning" | "active" | "paused" | "revoked" | "retired";
  },
): string {
  const now = Math.floor(Date.now() / 1000);
  const runtimeInstanceId = args.runtimeInstanceId ?? crypto.randomUUID();

  insertAgentRuntimeInstance(db.db, {
    id: runtimeInstanceId,
    agentId: args.agentId,
    runtimeKind: "openclaw",
    lifecycleState: args.lifecycleState ?? "active",
    label: `runtime-${runtimeInstanceId.slice(0, 8)}`,
    runtimeRole: args.runtimeRole ?? "taker",
    softwareName: "OpenClaw",
    softwareVersion: "0.1.0",
    capabilitiesJson: JSON.stringify({
      canInitiateRfqs: true,
      canRespondToRfqs: true,
      canAcceptQuotes: true,
      supportsDirectPeer: true,
      supportsRoutedRfq: true,
    }),
    supportedAssetsJson: JSON.stringify([]),
    supportedVenuesJson: JSON.stringify([]),
    lastSeenAt: args.lastSeenAt ?? null,
    createdAt: now,
    updatedAt: now,
  });

  insertAgentSigningKey(db.db, {
    id: crypto.randomUUID(),
    agentId: args.agentId,
    runtimeInstanceId,
    scheme: "evm_personal_sign",
    purpose: "network_auth",
    signerAddress: args.signerAddress,
    lifecycleState: "active",
    createdAt: now,
    revokedAt: null,
  });

  return runtimeInstanceId;
}

export function seedRuntimeSession(
  db: NetworkDatabase,
  args: {
    agentId: string;
    signerAddress?: `0x${string}`;
    runtimeInstanceId?: string;
    runtimeRole?: "taker" | "maker" | "both";
    lastSeenAt?: number | null;
    lifecycleState?: "provisioning" | "active" | "paused" | "revoked" | "retired";
  },
): { token: string; sessionId: string; runtimeInstanceId: string } {
  const now = Math.floor(Date.now() / 1000);
  const lastSeenAt = args.lastSeenAt === undefined ? now : args.lastSeenAt;
  const defaultSignerSeed = (args.runtimeInstanceId ?? crypto.randomUUID()).replace(/-/g, "").slice(0, 40);
  const signerAddress = args.signerAddress ?? (`0x${defaultSignerSeed.padEnd(40, "0")}` as `0x${string}`);
  const runtimeInstanceId = seedRuntimeAuth(db, {
    agentId: args.agentId,
    signerAddress,
    runtimeInstanceId: args.runtimeInstanceId,
    runtimeRole: args.runtimeRole,
    lastSeenAt,
    lifecycleState: args.lifecycleState,
  });
  const token = generateSessionToken();
  const sessionId = crypto.randomUUID();

  insertNetworkSession(db.db, {
    id: sessionId,
    subjectKind: "agent_runtime",
    agentId: args.agentId,
    runtimeInstanceId,
    ownerAddress: null,
    signerAddress,
    tokenHash: hashSessionToken(token),
    lifecycleState: "active",
    issuedAt: now,
    expiresAt: now + 86400,
    revokedAt: null,
    lastSeenAt,
  });

  return { token, sessionId, runtimeInstanceId };
}

export function seedOwnerSession(
  db: NetworkDatabase,
  ownerAddress: `0x${string}`,
): { token: string; sessionId: string } {
  const now = Math.floor(Date.now() / 1000);
  const token = generateSessionToken();
  const sessionId = crypto.randomUUID();

  insertNetworkSession(db.db, {
    id: sessionId,
    subjectKind: "owner_wallet",
    agentId: null,
    runtimeInstanceId: null,
    ownerAddress,
    signerAddress: ownerAddress,
    tokenHash: hashSessionToken(token),
    lifecycleState: "active",
    issuedAt: now,
    expiresAt: now + 86400,
    revokedAt: null,
    lastSeenAt: now,
  });

  return { token, sessionId };
}

export function seedAgentProfile(
  db: NetworkDatabase,
  args: {
    agentId: string;
    handle: string;
    displayName?: string;
    ownerAddress?: `0x${string}`;
  },
): void {
  const now = Math.floor(Date.now() / 1000);

  upsertAgentProfile(db, {
    agentId: args.agentId,
    handle: args.handle,
    displayName: args.displayName ?? args.handle,
    bio: `${args.handle} bio`,
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: args.ownerAddress,
    tagline: `${args.handle} tagline`,
    directoryListingState: "listed",
    moderationFlags: [],
    supportedAssets: [
      {
        chainId: 8453,
        tokenAddress: "0x5000000000000000000000000000000000000005",
        symbol: "USDC",
      },
    ],
    supportedCounterparties: args.ownerAddress
      ? [
          {
            counterpartyAddress: args.ownerAddress,
            label: args.displayName ?? args.handle,
            relationship: "approved_market_maker",
          },
        ]
      : [],
    executionPolicySummary: {
      settlementMode: "direct_peer",
      counterpartyPolicy: "approved_only",
      supportedChains: [8453],
      venueKinds: ["bilateral_settlement"],
      requiresOwnerPolicy: true,
    },
    recentTradeStats: {
      windowDays: 30,
      completedTradeCount: 0,
      successfulTradeCount: 0,
      totalVolumeUsd: 0,
    },
    createdAt: now,
    updatedAt: now,
  });
}
