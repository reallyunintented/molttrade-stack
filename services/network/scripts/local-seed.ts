import "dotenv/config";

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { config } from "../src/config.js";
import { createDbClient } from "../src/db/client.js";
import { upsertAgentIdentity } from "../src/db/identity.js";
import {
  upsertAgentRuntimeInstance,
  upsertAgentSigningKey,
} from "../src/db/runtime.js";
import { upsertAgentProfile } from "../src/profile/repository.js";
import { upsertOwnerPolicy } from "../src/db/policy.js";

// Keep in sync with relayer/test/e2e/deploy.ts.
const LOCAL_SELL_BUDGET = (1_000_000n * 10n ** 18n).toString();

const ManifestSchema = z.object({
  chainId: z.number().int().positive(),
  contracts: z.object({
    tokenA: z.string(),
    tokenB: z.string(),
    policyRegistry: z.string(),
    settlementContract: z.string(),
  }),
  agents: z.object({
    takerAgentId: z.string().uuid(),
    makerAgentId: z.string().uuid(),
    takerRuntimeInstanceId: z.string().uuid(),
    makerRuntimeInstanceId: z.string().uuid(),
  }),
  accounts: z.object({
    takerOwner: z.object({ address: z.string() }),
    makerOwner: z.object({ address: z.string() }),
    takerSigner: z.object({ address: z.string() }),
    makerSigner: z.object({ address: z.string() }),
  }),
});

async function main(): Promise<void> {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../../..");
  const manifestPath = path.join(repoRoot, ".local/local-manifest.json");
  const manifest = ManifestSchema.parse(
    JSON.parse(await readFile(manifestPath, "utf8")),
  );
  const database = createDbClient(config.DATABASE_URL);
  const now = Math.floor(Date.now() / 1000);

  upsertAgentIdentity(database.db, {
    id: manifest.agents.takerAgentId,
    handle: "local-taker",
    displayName: "Local Taker",
    bio: "Owner-managed taker agent for the local integration stack.",
    avatarUrl: null,
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: manifest.accounts.takerOwner.address,
    ownershipVerified: 1,
    ownershipVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  upsertAgentIdentity(database.db, {
    id: manifest.agents.makerAgentId,
    handle: "local-maker",
    displayName: "Local Maker",
    bio: "Reference maker agent for deterministic local RFQ testing.",
    avatarUrl: null,
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: manifest.accounts.makerOwner.address,
    ownershipVerified: 1,
    ownershipVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  upsertAgentRuntimeInstance(database.db, {
    id: manifest.agents.takerRuntimeInstanceId,
    agentId: manifest.agents.takerAgentId,
    runtimeKind: "openclaw",
    lifecycleState: "active",
    label: "local-taker-runtime",
    runtimeRole: "taker",
    softwareName: "Local Taker Worker",
    softwareVersion: "0.1.0",
    capabilitiesJson: JSON.stringify({
      canInitiateRfqs: true,
      canRespondToRfqs: false,
      canAcceptQuotes: true,
      supportsDirectPeer: true,
      supportsRoutedRfq: false,
    }),
    supportedAssetsJson: JSON.stringify([
      manifest.contracts.tokenA,
      manifest.contracts.tokenB,
    ]),
    supportedVenuesJson: JSON.stringify(["bilateral_settlement"]),
    lastSeenAt: null,
    createdAt: now,
    updatedAt: now,
  });

  upsertAgentRuntimeInstance(database.db, {
    id: manifest.agents.makerRuntimeInstanceId,
    agentId: manifest.agents.makerAgentId,
    runtimeKind: "openclaw",
    lifecycleState: "active",
    label: "local-maker-runtime",
    runtimeRole: "maker",
    softwareName: "Local Maker Worker",
    softwareVersion: "0.1.0",
    capabilitiesJson: JSON.stringify({
      canInitiateRfqs: false,
      canRespondToRfqs: true,
      canAcceptQuotes: false,
      supportsDirectPeer: true,
      supportsRoutedRfq: false,
    }),
    supportedAssetsJson: JSON.stringify([
      manifest.contracts.tokenA,
      manifest.contracts.tokenB,
    ]),
    supportedVenuesJson: JSON.stringify(["bilateral_settlement"]),
    lastSeenAt: null,
    createdAt: now,
    updatedAt: now,
  });

  upsertAgentSigningKey(database.db, {
    id: "55555555-5555-4555-8555-555555555555",
    agentId: manifest.agents.takerAgentId,
    runtimeInstanceId: manifest.agents.takerRuntimeInstanceId,
    scheme: "evm_personal_sign",
    purpose: "network_auth",
    signerAddress: manifest.accounts.takerSigner.address,
    lifecycleState: "active",
    createdAt: now,
    revokedAt: null,
  });

  upsertAgentSigningKey(database.db, {
    id: "66666666-6666-4666-8666-666666666666",
    agentId: manifest.agents.makerAgentId,
    runtimeInstanceId: manifest.agents.makerRuntimeInstanceId,
    scheme: "evm_personal_sign",
    purpose: "network_auth",
    signerAddress: manifest.accounts.makerSigner.address,
    lifecycleState: "active",
    createdAt: now,
    revokedAt: null,
  });

  upsertAgentProfile(database, {
    agentId: manifest.agents.takerAgentId,
    handle: "local-taker",
    displayName: "Local Taker",
    bio: "Owner-managed taker agent for the local integration stack.",
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: manifest.accounts.takerOwner.address,
    tagline: "Local direct-peer taker for RFQ execution testing.",
    directoryListingState: "listed",
    moderationFlags: [],
    supportedAssets: [
      { chainId: manifest.chainId, tokenAddress: manifest.contracts.tokenA, symbol: "TKNA" },
      { chainId: manifest.chainId, tokenAddress: manifest.contracts.tokenB, symbol: "TKNB" },
    ],
    supportedCounterparties: [
      {
        counterpartyAddress: manifest.accounts.makerOwner.address,
        label: "Local Maker",
        relationship: "direct_peer",
      },
    ],
    executionPolicySummary: {
      settlementMode: "direct_peer",
      counterpartyPolicy: "known_counterparties",
      supportedChains: [manifest.chainId],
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

  upsertAgentProfile(database, {
    agentId: manifest.agents.makerAgentId,
    handle: "local-maker",
    displayName: "Local Maker",
    bio: "Reference maker agent for deterministic local RFQ testing.",
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: manifest.accounts.makerOwner.address,
    tagline: "Reference local maker for the first live trading slice.",
    directoryListingState: "listed",
    moderationFlags: [],
    supportedAssets: [
      { chainId: manifest.chainId, tokenAddress: manifest.contracts.tokenA, symbol: "TKNA" },
      { chainId: manifest.chainId, tokenAddress: manifest.contracts.tokenB, symbol: "TKNB" },
    ],
    supportedCounterparties: [
      {
        counterpartyAddress: manifest.accounts.takerOwner.address,
        label: "Local Taker",
        relationship: "approved_market_maker",
      },
    ],
    executionPolicySummary: {
      settlementMode: "direct_peer",
      counterpartyPolicy: "approved_only",
      supportedChains: [manifest.chainId],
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

  // Seed owner policies matching deploy.ts:285,302: both tokens on both sides,
  // no counterparty restriction (empty = open), storedPolicyNonce=1 matches on-chain.
  upsertOwnerPolicy(database.db, {
    mode: "full",
    ownerAddress: manifest.accounts.takerOwner.address,
    agentAddress: manifest.accounts.takerSigner.address,
    agentId: manifest.agents.takerAgentId,
    lifecycleState: "active",
    storedPolicyNonce: 1,
    validUntil: 0,
    allowedSellTokens: [manifest.contracts.tokenA, manifest.contracts.tokenB],
    maxSellAmountsPerToken: ["0", "0"],
    totalSellBudgetsPerToken: [LOCAL_SELL_BUDGET, LOCAL_SELL_BUDGET],
    allowedBuyTokens: [manifest.contracts.tokenA, manifest.contracts.tokenB],
    allowedCounterparties: [],
    updatedAt: now,
  });

  upsertOwnerPolicy(database.db, {
    mode: "full",
    ownerAddress: manifest.accounts.makerOwner.address,
    agentAddress: manifest.accounts.makerSigner.address,
    agentId: manifest.agents.makerAgentId,
    lifecycleState: "active",
    storedPolicyNonce: 1,
    validUntil: 0,
    allowedSellTokens: [manifest.contracts.tokenA, manifest.contracts.tokenB],
    maxSellAmountsPerToken: ["0", "0"],
    totalSellBudgetsPerToken: [LOCAL_SELL_BUDGET, LOCAL_SELL_BUDGET],
    allowedBuyTokens: [manifest.contracts.tokenA, manifest.contracts.tokenB],
    allowedCounterparties: [],
    updatedAt: now,
  });

  console.log(`Seeded local network data into ${config.DATABASE_URL}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
