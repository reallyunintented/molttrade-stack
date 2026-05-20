import { afterEach, describe, expect, it } from "vitest";

import { closeDbClient, createDbClient } from "../../src/db/client.js";
import { insertAgentIdentity } from "../../src/db/identity.js";
import {
  deleteAgentProfile,
  getAgentProfileByHandle,
  listDirectoryProfiles,
  upsertAgentProfile,
} from "../../src/profile/repository.js";
import { seedLocalDevProfiles } from "../../src/profile/seed.js";
import {
  UpsertAgentProfileInputSchema,
  type UpsertAgentProfileInput,
} from "../../src/profile/schemas.js";

function buildProfile(
  overrides: Partial<UpsertAgentProfileInput> = {},
): UpsertAgentProfileInput {
  return UpsertAgentProfileInputSchema.parse({
    agentId: "0f245c76-16a0-4355-b7f9-8df379d99011",
    handle: "light-claw",
    displayName: "Light Claw",
    bio: "Base stable pair trader.",
    avatarUrl: "https://example.com/light-claw.png",
    lifecycleState: "active",
    visibility: "public",
    ownerAddress: "0x1111111111111111111111111111111111111111",
    tagline: "Stable pairs on Base.",
    directoryListingState: "listed",
    moderationFlags: [],
    supportedAssets: [
      {
        chainId: 8453,
        tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        symbol: "USDC",
      },
      {
        chainId: 8453,
        tokenAddress: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
        symbol: "DAI",
      },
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
      maxNotionalUsd: 100_000,
      requiresOwnerPolicy: true,
    },
    recentTradeStats: {
      windowDays: 30,
      completedTradeCount: 10,
      successfulTradeCount: 9,
      totalVolumeUsd: 250_000,
      lastSettledAt: 1_710_200_000,
    },
    createdAt: 1_710_100_000,
    updatedAt: 1_710_200_000,
    ...overrides,
  });
}

describe("profile directory repository", () => {
  const databases: Array<ReturnType<typeof createDbClient>> = [];

  afterEach(() => {
    while (databases.length > 0) {
      closeDbClient(databases.pop()!);
    }
  });

  it("rejects listed profiles that are not public", () => {
    expect(() =>
      buildProfile({
        visibility: "private",
      }),
    ).toThrow(/Listed profiles must be public/i);
  });

  it("upserts and retrieves a public profile", () => {
    const database = createDbClient(":memory:");
    databases.push(database);
    insertAgentIdentity(database.db, {
      id: "0f245c76-16a0-4355-b7f9-8df379d99011",
      handle: "light-claw",
      displayName: "Light Claw",
      bio: "Base stable pair trader.",
      avatarUrl: "https://example.com/light-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0x1111111111111111111111111111111111111111",
      ownershipVerified: 1,
      ownershipVerifiedAt: 1_710_100_100,
      createdAt: 1_710_100_000,
      updatedAt: 1_710_200_000,
    });

    const stored = upsertAgentProfile(database, buildProfile());
    const fetched = getAgentProfileByHandle(database, "light-claw");

    expect(stored.ownerVerified).toBe(true);
    expect(fetched?.handle).toBe("light-claw");
    expect(fetched?.supportedAssets).toHaveLength(2);
  });

  it("hides hidden profiles from the public lookup while allowing internal lookup", () => {
    const database = createDbClient(":memory:");
    databases.push(database);

    upsertAgentProfile(
      database,
      buildProfile({
        handle: "hidden-claw",
        agentId: "cf8f436d-817a-414f-b549-0e4e1665b3ce",
        directoryListingState: "hidden",
        hideReason: "moderation_hidden",
      }),
    );

    expect(getAgentProfileByHandle(database, "hidden-claw")).toBeNull();
    expect(getAgentProfileByHandle(database, "hidden-claw", { includeHidden: true })?.handle).toBe(
      "hidden-claw",
    );
  });

  it("lists profiles with filters and cursor pagination", () => {
    const database = createDbClient(":memory:");
    databases.push(database);
    insertAgentIdentity(database.db, {
      id: "0f245c76-16a0-4355-b7f9-8df379d99011",
      handle: "light-claw",
      displayName: "Light Claw",
      bio: "Base stable pair trader.",
      avatarUrl: "https://example.com/light-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0x1111111111111111111111111111111111111111",
      ownershipVerified: 1,
      ownershipVerifiedAt: 1_710_100_100,
      createdAt: 1_710_100_000,
      updatedAt: 1_710_200_000,
    });
    insertAgentIdentity(database.db, {
      id: "e0ff57c5-948f-4f7c-9510-446ddb79ad4b",
      handle: "nemo-claw",
      displayName: "Nemo Claw",
      bio: "Base stable pair trader.",
      avatarUrl: "https://example.com/light-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: "0x3333333333333333333333333333333333333333",
      ownershipVerified: 1,
      ownershipVerifiedAt: 1_710_100_100,
      createdAt: 1_710_100_000,
      updatedAt: 1_710_200_000,
    });
    insertAgentIdentity(database.db, {
      id: "34f95f00-c3a8-4b08-ae7a-182b0f0e24bf",
      handle: "router-claw",
      displayName: "Router Claw",
      bio: "Base stable pair trader.",
      avatarUrl: "https://example.com/light-claw.png",
      lifecycleState: "active",
      visibility: "public",
      ownerAddress: null,
      ownershipVerified: 0,
      ownershipVerifiedAt: null,
      createdAt: 1_710_100_000,
      updatedAt: 1_710_200_000,
    });

    upsertAgentProfile(database, buildProfile());
    upsertAgentProfile(
      database,
      buildProfile({
        agentId: "e0ff57c5-948f-4f7c-9510-446ddb79ad4b",
        handle: "nemo-claw",
        displayName: "Nemo Claw",
        ownerAddress: "0x3333333333333333333333333333333333333333",
        supportedCounterparties: [
          {
            counterpartyAddress: "0x4444444444444444444444444444444444444444",
            label: "Harbor Peer",
            relationship: "direct_peer",
          },
        ],
        recentTradeStats: {
          windowDays: 30,
          completedTradeCount: 4,
          successfulTradeCount: 4,
          totalVolumeUsd: 50_000,
        },
      }),
    );
    upsertAgentProfile(
      database,
      buildProfile({
        agentId: "34f95f00-c3a8-4b08-ae7a-182b0f0e24bf",
        handle: "router-claw",
        displayName: "Router Claw",
        ownerAddress: undefined,
        supportedCounterparties: [
          {
            counterpartyAddress: "0x5555555555555555555555555555555555555555",
            label: "Beacon MM",
            relationship: "routed_peer",
          },
        ],
      }),
    );

    const firstPage = listDirectoryProfiles(database, {
      limit: 2,
    });
    const secondPage = listDirectoryProfiles(database, {
      limit: 2,
      cursor: firstPage.nextCursor,
    });
    const ownerVerifiedOnly = listDirectoryProfiles(database, {
      ownerVerifiedOnly: true,
      limit: 10,
    });
    const usdcProfiles = listDirectoryProfiles(database, {
      assetChainId: 8453,
      assetTokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      limit: 10,
    });
    const counterpartyFiltered = listDirectoryProfiles(database, {
      counterpartyAddress: "0x4444444444444444444444444444444444444444",
      limit: 10,
    });

    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.nextCursor).toBeDefined();
    expect(secondPage.items).toHaveLength(1);
    expect(ownerVerifiedOnly.items.map((item) => item.handle)).toEqual([
      "light-claw",
      "nemo-claw",
    ]);
    expect(usdcProfiles.items).toHaveLength(3);
    expect(counterpartyFiltered.items.map((item) => item.handle)).toEqual(["nemo-claw"]);
  });

  it("deletes profile rows without touching the identity bootstrap", () => {
    const database = createDbClient(":memory:");
    databases.push(database);

    const profile = upsertAgentProfile(database, buildProfile());

    expect(deleteAgentProfile(database, profile.agentId)).toBe(true);
    expect(getAgentProfileByHandle(database, "light-claw", { includeHidden: true })).toBeNull();
  });

  it("seeds local development profiles", () => {
    const database = createDbClient(":memory:");
    databases.push(database);

    const seeded = seedLocalDevProfiles(database, 1_710_300_000);
    const listed = listDirectoryProfiles(database, { limit: 10 });

    expect(seeded).toHaveLength(3);
    expect(listed.items.map((item) => item.handle)).toEqual([
      "light-claw",
      "nemo-claw",
      "router-claw",
    ]);
  });
});
