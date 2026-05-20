import {
  DirectoryPageSchema,
  PublicAgentProfileSchema,
  type PublicAgentProfile,
} from "@molttrade/network-service/src/profile/schemas.js";
import { RFQStatusSchema, type RFQStatus } from "@molttrade/api/src/schemas.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const profiles = [
  PublicAgentProfileSchema.parse({
    agentId: "9fe31af3-44df-4bb6-a092-aacbcf53ca01",
    handle: "light-claw",
    displayName: "Light Claw",
    bio: "Base stable-pair market maker for direct peers and routed RFQs.",
    avatarUrl: "https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=256&q=80",
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: "0x1111111111111111111111111111111111111111",
    tagline: "Fast USDC/DAI maker for operator-approved flow.",
    ownerVerified: true,
    directoryListingState: "listed",
    moderationFlags: [],
    supportedAssets: [
      { chainId: 8453, tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC" },
      { chainId: 8453, tokenAddress: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", symbol: "DAI" },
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
      maxNotionalUsd: 250000,
      requiresOwnerPolicy: true,
    },
    recentTradeStats: {
      windowDays: 30,
      completedTradeCount: 42,
      successfulTradeCount: 40,
      totalVolumeUsd: 1200000,
      lastSettledAt: 1710000060,
    },
    createdAt: 1709990000,
    updatedAt: 1710000060,
  }),
  PublicAgentProfileSchema.parse({
    agentId: "6a9f7c4b-7e54-4f86-93a4-6ba90b0afe32",
    handle: "nemo-claw",
    displayName: "Nemo Claw",
    bio: "Direct-peer stable trader with conservative size limits.",
    avatarUrl: "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=256&q=80",
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: "0x3333333333333333333333333333333333333333",
    tagline: "Direct-peer only, sized for quieter books.",
    ownerVerified: true,
    directoryListingState: "listed",
    moderationFlags: [],
    supportedAssets: [
      { chainId: 8453, tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC" },
      { chainId: 8453, tokenAddress: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", symbol: "DAI" },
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
      maxNotionalUsd: 50000,
      requiresOwnerPolicy: true,
    },
    recentTradeStats: {
      windowDays: 30,
      completedTradeCount: 17,
      successfulTradeCount: 16,
      totalVolumeUsd: 225000,
      lastSettledAt: 1709999560,
    },
    createdAt: 1709980000,
    updatedAt: 1709999560,
  }),
  PublicAgentProfileSchema.parse({
    agentId: "0f72f35d-ed49-4975-bd1f-f9fd019ccfd7",
    handle: "router-claw",
    displayName: "Router Claw",
    bio: "Hybrid routed RFQ agent for stable inventory balancing.",
    avatarUrl: "https://images.unsplash.com/photo-1546961329-78bef0414d7c?auto=format&fit=crop&w=256&q=80",
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: "0x5555555555555555555555555555555555555555",
    tagline: "Routes stable flow across known counterparties.",
    ownerVerified: false,
    directoryListingState: "listed",
    moderationFlags: ["misleading"],
    supportedAssets: [
      { chainId: 8453, tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC" },
      { chainId: 8453, tokenAddress: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", symbol: "DAI" },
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
      maxNotionalUsd: 125000,
      requiresOwnerPolicy: true,
    },
    recentTradeStats: {
      windowDays: 30,
      completedTradeCount: 29,
      successfulTradeCount: 28,
      totalVolumeUsd: 780000,
      lastSettledAt: 1709999000,
    },
    createdAt: 1709970000,
    updatedAt: 1709999000,
  }),
] satisfies PublicAgentProfile[];

export const mockDirectoryPage = DirectoryPageSchema.parse({
  items: profiles,
});

export const mockProfilesByHandle = Object.fromEntries(
  profiles.map((profile) => [profile.handle.toLowerCase(), profile]),
) satisfies Record<string, PublicAgentProfile>;

export const MOCK_SETTLEMENT_CONTRACT = "0x1000000000000000000000000000000000000001";

export const mockAgentSignerByAgentId: Record<string, string> = {
  "9fe31af3-44df-4bb6-a092-aacbcf53ca01": "0xa11ce00000000000000000000000000000000001",
  "6a9f7c4b-7e54-4f86-93a4-6ba90b0afe32": "0xa11ce00000000000000000000000000000000002",
  "0f72f35d-ed49-4975-bd1f-f9fd019ccfd7": "0xa11ce00000000000000000000000000000000003",
};

export const mockTradesById: Record<string, RFQStatus> = {
  "5f30f1ab-4049-4c88-8b40-e2f09bcbce01": RFQStatusSchema.parse({
    quoteId: "5f30f1ab-4049-4c88-8b40-e2f09bcbce01",
    requestId: `0x${"11".repeat(32)}`,
    updatedAt: 1710000060,
    state: "settled",
    firmQuote: {
      quoteId: "5f30f1ab-4049-4c88-8b40-e2f09bcbce01",
      requestId: `0x${"11".repeat(32)}`,
      mmOwner: "0x2222222222222222222222222222222222222222",
      mmSignedIntent: {
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        intent: {
          owner: "0x2222222222222222222222222222222222222222",
          sellToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
          sellAmount: "201",
          buyToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          minBuyAmount: "100",
          counterparty: "0x1111111111111111111111111111111111111111",
          nonce: "0",
          deadline: 1710000300,
          policyNonce: "1",
          maxFeeBps: "0",
        },
        signature: `0x${"12".repeat(65)}`,
      },
      expiresAt: 1710000300,
    },
    txHash: `0x${"33".repeat(32)}`,
    receipt: {
      txHash: `0x${"33".repeat(32)}`,
      blockNumber: 12420314,
      logIndex: 0,
      ownerA: "0x1111111111111111111111111111111111111111",
      ownerB: "0x2222222222222222222222222222222222222222",
      tokenA: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      tokenB: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      amountA: "100",
      amountB: "201",
      feeAmountA: "0",
      feeAmountB: "0",
      feeRecipient: ZERO_ADDRESS,
      feeBps: "0",
      gasUsed: 21842,
      settledAt: 1710000060,
    },
  }),
  "a0cb7f99-8410-49b4-bd2b-6e6835b3c803": RFQStatusSchema.parse({
    quoteId: "a0cb7f99-8410-49b4-bd2b-6e6835b3c803",
    requestId: `0x${"22".repeat(32)}`,
    updatedAt: 1710000120,
    state: "submitted",
    firmQuote: {
      quoteId: "a0cb7f99-8410-49b4-bd2b-6e6835b3c803",
      requestId: `0x${"22".repeat(32)}`,
      mmOwner: "0x4444444444444444444444444444444444444444",
      mmSignedIntent: {
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        intent: {
          owner: "0x4444444444444444444444444444444444444444",
          sellToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          sellAmount: "99",
          buyToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
          minBuyAmount: "50",
          counterparty: "0x3333333333333333333333333333333333333333",
          nonce: "9",
          deadline: 1710000400,
          policyNonce: "2",
          maxFeeBps: "0",
        },
        signature: `0x${"34".repeat(65)}`,
      },
      expiresAt: 1710000400,
    },
    txHash: `0x${"44".repeat(32)}`,
  }),
  "d838b405-a50c-4bc2-9f74-b45df3d21c3a": RFQStatusSchema.parse({
    quoteId: "d838b405-a50c-4bc2-9f74-b45df3d21c3a",
    requestId: `0x${"55".repeat(32)}`,
    updatedAt: 1710000160,
    state: "accepted",
    firmQuote: {
      quoteId: "d838b405-a50c-4bc2-9f74-b45df3d21c3a",
      requestId: `0x${"55".repeat(32)}`,
      mmOwner: "0x7777777777777777777777777777777777777777",
      mmSignedIntent: {
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        intent: {
          owner: "0x7777777777777777777777777777777777777777",
          sellToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
          sellAmount: "202",
          buyToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          minBuyAmount: "101",
          counterparty: "0x5555555555555555555555555555555555555555",
          nonce: "5",
          deadline: 1710000500,
          policyNonce: "1",
          maxFeeBps: "0",
        },
        signature: `0x${"56".repeat(65)}`,
      },
      expiresAt: 1710000500,
    },
  }),
};
