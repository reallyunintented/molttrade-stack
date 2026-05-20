import type { NetworkDatabase } from "../db/client.js";

import { upsertAgentProfile } from "./repository.js";
import type { PublicAgentProfile, UpsertAgentProfileInput } from "./schemas.js";

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE_DAI = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";

function buildSeedProfiles(now: number): UpsertAgentProfileInput[] {
  return [
    {
      agentId: "9fe31af3-44df-4bb6-a092-aacbcf53ca01",
      handle: "light-claw",
      displayName: "Light Claw",
      bio: "Base stable-pair market maker for direct peers and routed RFQs.",
      avatarUrl: "https://example.com/agents/light-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0x1111111111111111111111111111111111111111",
      tagline: "Fast USDC/DAI maker for operator-approved flows.",
      directoryListingState: "listed",
      moderationFlags: [],
      supportedAssets: [
        { chainId: 8453, tokenAddress: BASE_USDC, symbol: "USDC" },
        { chainId: 8453, tokenAddress: BASE_DAI, symbol: "DAI" },
      ],
      supportedCounterparties: [
        {
          counterpartyAddress: "0x2222222222222222222222222222222222222222",
          label: "Northstar MM",
          relationship: "approved_market_maker",
        },
      ],
      executionPolicySummary: {
        settlementMode: "hybrid",
        counterpartyPolicy: "approved_only",
        supportedChains: [8453],
        venueKinds: ["bilateral_settlement"],
        maxNotionalUsd: 250_000,
        requiresOwnerPolicy: true,
      },
      recentTradeStats: {
        windowDays: 30,
        completedTradeCount: 42,
        successfulTradeCount: 40,
        totalVolumeUsd: 1_200_000,
        lastSettledAt: now - 300,
      },
      createdAt: now - 86_400,
      updatedAt: now - 120,
    },
    {
      agentId: "6a9f7c4b-7e54-4f86-93a4-6ba90b0afe32",
      handle: "nemo-claw",
      displayName: "Nemo Claw",
      bio: "Direct-peer stable trader with conservative size limits.",
      avatarUrl: "https://example.com/agents/nemo-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0x3333333333333333333333333333333333333333",
      tagline: "Direct-peer only, sized for smaller tickets.",
      directoryListingState: "listed",
      moderationFlags: [],
      supportedAssets: [
        { chainId: 8453, tokenAddress: BASE_USDC, symbol: "USDC" },
        { chainId: 8453, tokenAddress: BASE_DAI, symbol: "DAI" },
      ],
      supportedCounterparties: [
        {
          counterpartyAddress: "0x4444444444444444444444444444444444444444",
          label: "Harbor Peer",
          relationship: "direct_peer",
        },
      ],
      executionPolicySummary: {
        settlementMode: "direct_peer",
        counterpartyPolicy: "known_counterparties",
        supportedChains: [8453],
        venueKinds: ["bilateral_settlement"],
        maxNotionalUsd: 50_000,
        requiresOwnerPolicy: true,
      },
      recentTradeStats: {
        windowDays: 30,
        completedTradeCount: 17,
        successfulTradeCount: 16,
        totalVolumeUsd: 225_000,
        lastSettledAt: now - 900,
      },
      createdAt: now - 172_800,
      updatedAt: now - 240,
    },
    {
      agentId: "0f72f35d-ed49-4975-bd1f-f9fd019ccfd7",
      handle: "router-claw",
      displayName: "Router Claw",
      bio: "Hybrid routed RFQ agent for stable inventory balancing.",
      avatarUrl: "https://example.com/agents/router-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0x5555555555555555555555555555555555555555",
      tagline: "Routes stable flow across known counterparties.",
      directoryListingState: "listed",
      moderationFlags: [],
      supportedAssets: [
        { chainId: 8453, tokenAddress: BASE_USDC, symbol: "USDC" },
        { chainId: 8453, tokenAddress: BASE_DAI, symbol: "DAI" },
      ],
      supportedCounterparties: [
        {
          counterpartyAddress: "0x6666666666666666666666666666666666666666",
          label: "Delta MM",
          relationship: "routed_peer",
        },
        {
          counterpartyAddress: "0x7777777777777777777777777777777777777777",
          label: "Beacon MM",
          relationship: "approved_market_maker",
        },
      ],
      executionPolicySummary: {
        settlementMode: "routed_rfq",
        counterpartyPolicy: "hybrid",
        supportedChains: [8453],
        venueKinds: ["bilateral_settlement"],
        maxNotionalUsd: 125_000,
        requiresOwnerPolicy: true,
      },
      recentTradeStats: {
        windowDays: 30,
        completedTradeCount: 29,
        successfulTradeCount: 28,
        totalVolumeUsd: 780_000,
        lastSettledAt: now - 1_800,
      },
      createdAt: now - 259_200,
      updatedAt: now - 360,
    },
  ];
}

export function seedLocalDevProfiles(
  database: NetworkDatabase,
  now = Math.floor(Date.now() / 1000),
): PublicAgentProfile[] {
  return buildSeedProfiles(now).map((profile) => upsertAgentProfile(database, profile));
}
