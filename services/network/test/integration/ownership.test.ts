import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

import { buildOwnershipClaimMessage } from "../../src/auth/protocol.js";
import {
  OwnershipClaimChallengeSchema,
  OwnershipClaimEventSchema,
} from "../../src/auth/schemas.js";
import { getAgentIdentityById, updateAgentOwner } from "../../src/db/identity.js";
import { createTestApp, seedAgentIdentity } from "./helpers.js";

const OWNER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const OWNER_ACCOUNT = privateKeyToAccount(OWNER_PRIVATE_KEY);

const ALT_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945382dbd0a1c3b6b78690d1ff1f908db8b27c" as const;
const ALT_ACCOUNT = privateKeyToAccount(ALT_PRIVATE_KEY);

describe("ownership claim flow", () => {
  it("creates a schema-valid claim challenge for an unowned agent", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "claimable-bot" });

    const res = await app.request("/ownership/challenges", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, ownerAddress: OWNER_ACCOUNT.address }),
    });

    expect(res.status).toBe(200);
    const body = OwnershipClaimChallengeSchema.parse(await res.json());
    expect(body.agentId).toBe(agentId);
    expect(body.state).toBe("pending");
  });

  it("verifies a valid ownership claim and emits a schema-valid claimed event", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "claimed-bot" });

    const challengeRes = await app.request("/ownership/challenges", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, ownerAddress: OWNER_ACCOUNT.address }),
    });
    const challenge = OwnershipClaimChallengeSchema.parse(await challengeRes.json());

    const message = buildOwnershipClaimMessage(challenge, {
      origin: "http://localhost:5173",
      handle: "claimed-bot",
    });
    const signature = await OWNER_ACCOUNT.signMessage({ message });

    const claimRes = await app.request("/ownership/claims", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: challenge.id, signature }),
    });
    const claimBody = await claimRes.json();

    expect(claimRes.status).toBe(200);
    expect(OwnershipClaimChallengeSchema.parse(claimBody.challenge).state).toBe("consumed");
    expect(OwnershipClaimEventSchema.parse(claimBody.event).eventType).toBe("claimed");
    const identity = getAgentIdentityById(db.db, agentId);
    expect(identity?.ownerAddress?.toLowerCase()).toBe(OWNER_ACCOUNT.address.toLowerCase());
    expect(identity?.ownershipVerified).toBe(1);
    expect(identity?.ownershipVerifiedAt).toBeTypeOf("number");
  });

  it("rejects a challenge for an already-owned agent", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "already-owned-bot",
      ownerAddress: OWNER_ACCOUNT.address,
    });

    const res = await app.request("/ownership/challenges", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, ownerAddress: ALT_ACCOUNT.address }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "ownership_conflict" });
  });

  it("rejects claim completion if the agent was claimed after challenge issuance", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "race-claim-bot" });

    const challengeRes = await app.request("/ownership/challenges", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, ownerAddress: ALT_ACCOUNT.address }),
    });
    const challenge = OwnershipClaimChallengeSchema.parse(await challengeRes.json());

    updateAgentOwner(db.db, agentId, OWNER_ACCOUNT.address, Math.floor(Date.now() / 1000) + 1);

    const message = buildOwnershipClaimMessage(challenge, {
      origin: "http://localhost:5173",
      handle: "race-claim-bot",
    });
    const signature = await ALT_ACCOUNT.signMessage({ message });

    const claimRes = await app.request("/ownership/claims", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: challenge.id, signature }),
    });

    expect(claimRes.status).toBe(409);
    expect(await claimRes.json()).toMatchObject({ code: "ownership_conflict" });
  });

  it("allows the same owner to reverify an existing agent", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "reverify-bot",
      ownerAddress: OWNER_ACCOUNT.address,
      ownershipVerified: false,
    });

    const challengeRes = await app.request("/ownership/challenges", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, ownerAddress: OWNER_ACCOUNT.address }),
    });
    const challenge = OwnershipClaimChallengeSchema.parse(await challengeRes.json());

    const message = buildOwnershipClaimMessage(challenge, {
      origin: "http://localhost:5173",
      handle: "reverify-bot",
    });
    const signature = await OWNER_ACCOUNT.signMessage({ message });

    const claimRes = await app.request("/ownership/claims", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: challenge.id, signature }),
    });

    expect(claimRes.status).toBe(200);
    const identity = getAgentIdentityById(db.db, agentId);
    expect(identity?.ownerAddress?.toLowerCase()).toBe(OWNER_ACCOUNT.address.toLowerCase());
    expect(identity?.ownershipVerified).toBe(1);
    expect(identity?.ownershipVerifiedAt).toBeTypeOf("number");
  });
});
