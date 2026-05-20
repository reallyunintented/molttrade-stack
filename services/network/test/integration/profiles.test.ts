import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

import { buildAuthChallengeMessage } from "../../src/auth/protocol.js";
import { AuthChallengeSchema } from "../../src/auth/schemas.js";
import { seedAgentIdentity, createTestApp } from "./helpers.js";

const OWNER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const OWNER_ACCOUNT = privateKeyToAccount(OWNER_PRIVATE_KEY);

const ALT_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945382dbd0a1c3b6b78690d1ff1f908db8b27c" as const;
const ALT_ACCOUNT = privateKeyToAccount(ALT_PRIVATE_KEY);

async function signInOwner(
  app: ReturnType<typeof createTestApp>["app"],
  account: typeof OWNER_ACCOUNT,
) {
  const challengeRes = await app.request("/auth/challenges/owner-wallet", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerAddress: account.address, signerAddress: account.address }),
  });
  const challenge = AuthChallengeSchema.parse(await challengeRes.json());
  const signature = await account.signMessage({
    message: buildAuthChallengeMessage(challenge, { origin: "http://localhost:5173" }),
  });

  const sessionRes = await app.request("/auth/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  const body = await sessionRes.json();
  return body.sessionToken as string;
}

const sampleProfileBody = () => ({
  directoryListingState: "listed" as const,
  moderationFlags: [],
  supportedAssets: [
    {
      chainId: 8453,
      tokenAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
    },
  ],
  supportedCounterparties: [],
  executionPolicySummary: {
    settlementMode: "direct_peer" as const,
    counterpartyPolicy: "approved_only" as const,
    supportedChains: [8453],
    venueKinds: ["bilateral_settlement" as const],
    requiresOwnerPolicy: false,
  },
  recentTradeStats: {
    windowDays: 30,
    completedTradeCount: 0,
    successfulTradeCount: 0,
    totalVolumeUsd: 0,
  },
  updatedAt: Math.floor(Date.now() / 1000),
});

describe("PUT /agents/:agentId/profile", () => {
  it("requires an authenticated session", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "profile-bot",
      ownerAddress: OWNER_ACCOUNT.address,
    });

    const res = await app.request(`/agents/${agentId}/profile`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...sampleProfileBody(), tagline: "I trade stables" }),
    });

    expect(res.status).toBe(401);
  });

  it("rejects updates from a non-owner session", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "protected-profile-bot",
      ownerAddress: OWNER_ACCOUNT.address,
    });
    const outsiderToken = await signInOwner(app, ALT_ACCOUNT);

    const res = await app.request(`/agents/${agentId}/profile`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${outsiderToken}`,
      },
      body: JSON.stringify({ ...sampleProfileBody(), tagline: "I should not be allowed" }),
    });

    expect(res.status).toBe(403);
  });

  it("allows the current owner to upsert a profile", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "owned-profile-bot",
      ownerAddress: OWNER_ACCOUNT.address,
    });
    const ownerToken = await signInOwner(app, OWNER_ACCOUNT);

    const res = await app.request(`/agents/${agentId}/profile`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ ...sampleProfileBody(), tagline: "I trade stables" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.agentId).toBe(agentId);
    expect(body.tagline).toBe("I trade stables");
  });

  it("rejects attempts to set ownerVerified through profile updates", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "strict-profile-bot",
      ownerAddress: OWNER_ACCOUNT.address,
      ownershipVerified: false,
    });
    const ownerToken = await signInOwner(app, OWNER_ACCOUNT);

    const res = await app.request(`/agents/${agentId}/profile`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        ...sampleProfileBody(),
        ownerVerified: true,
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "bad_request",
    });
  });
});

describe("GET /directory/agents", () => {
  it("returns an empty result when no profiles exist", async () => {
    const { app } = createTestApp();
    const res = await app.request("/directory/agents");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.agents)).toBe(true);
    expect(body.agents.length).toBe(0);
  });

  it("returns profiles after an authorized upsert", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "dir-bot",
      ownerAddress: OWNER_ACCOUNT.address,
    });
    const ownerToken = await signInOwner(app, OWNER_ACCOUNT);

    await app.request(`/agents/${agentId}/profile`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify(sampleProfileBody()),
    });

    const res = await app.request("/directory/agents");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.agents.length).toBeGreaterThan(0);
  });
});
