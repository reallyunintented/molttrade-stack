import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

import { buildAuthChallengeMessage } from "../../src/auth/protocol.js";
import { AuthChallengeSchema, NetworkSessionSchema } from "../../src/auth/schemas.js";
import { createTestApp, seedAgentIdentity, seedRuntimeAuth } from "./helpers.js";

const OWNER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const OWNER_ACCOUNT = privateKeyToAccount(OWNER_PRIVATE_KEY);

const ALT_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945382dbd0a1c3b6b78690d1ff1f908db8b27c" as const;
const ALT_ACCOUNT = privateKeyToAccount(ALT_PRIVATE_KEY);

async function signInOwner(
  app: ReturnType<typeof createTestApp>["app"],
  ownerAddress: `0x${string}`,
  signer = OWNER_ACCOUNT,
) {
  const challengeRes = await app.request("/auth/challenges/owner-wallet", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerAddress, signerAddress: signer.address }),
  });
  const challenge = AuthChallengeSchema.parse(await challengeRes.json());
  const signature = await signer.signMessage({
    message: buildAuthChallengeMessage(challenge, { origin: "http://localhost:5173" }),
  });

  const sessionRes = await app.request("/auth/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  const body = await sessionRes.json();

  return {
    status: sessionRes.status,
    session: NetworkSessionSchema.parse(body.session),
    sessionToken: body.sessionToken as string,
  };
}

async function signInRuntime(
  app: ReturnType<typeof createTestApp>["app"],
  args: {
    agentId: string;
    runtimeInstanceId: string;
    signer: typeof OWNER_ACCOUNT;
  },
) {
  const challengeRes = await app.request("/auth/challenges/runtime", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      agentId: args.agentId,
      runtimeInstanceId: args.runtimeInstanceId,
      signerAddress: args.signer.address,
    }),
  });
  const challenge = AuthChallengeSchema.parse(await challengeRes.json());
  const signature = await args.signer.signMessage({
    message: buildAuthChallengeMessage(challenge, { origin: "http://localhost:5173" }),
  });

  const sessionRes = await app.request("/auth/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  const body = await sessionRes.json();

  return {
    status: sessionRes.status,
    session: NetworkSessionSchema.parse(body.session),
    sessionToken: body.sessionToken as string,
  };
}

describe("POST /auth/challenges/owner-wallet", () => {
  it("creates a schema-valid owner challenge", async () => {
    const { app } = createTestApp();
    const res = await app.request("/auth/challenges/owner-wallet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ownerAddress: OWNER_ACCOUNT.address }),
    });

    expect(res.status).toBe(200);
    const body = AuthChallengeSchema.parse(await res.json());
    expect(body.subjectKind).toBe("owner_wallet");
    expect(body.challengeKind).toBe("human_wallet_sign_in");
    expect(body.state).toBe("pending");
  });
});

describe("POST /auth/challenges/runtime", () => {
  it("creates a schema-valid runtime challenge for a registered auth signer", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "runtime-bot" });
    const runtimeInstanceId = seedRuntimeAuth(db, {
      agentId,
      signerAddress: OWNER_ACCOUNT.address,
    });

    const res = await app.request("/auth/challenges/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId,
        runtimeInstanceId,
        signerAddress: OWNER_ACCOUNT.address,
      }),
    });

    expect(res.status).toBe(200);
    const body = AuthChallengeSchema.parse(await res.json());
    expect(body.subjectKind).toBe("agent_runtime");
    expect(body.challengeKind).toBe("agent_signer_sign_in");
  });

  it("rejects an unregistered runtime signer", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, { handle: "runtime-locked-bot" });
    const runtimeInstanceId = seedRuntimeAuth(db, {
      agentId,
      signerAddress: OWNER_ACCOUNT.address,
    });

    const res = await app.request("/auth/challenges/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId,
        runtimeInstanceId,
        signerAddress: ALT_ACCOUNT.address,
      }),
    });

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "signer_not_registered" });
  });

  it("rate limits repeated runtime challenge requests for the same runtime signer", async () => {
    const { app, db } = createTestApp({
      configOverrides: {
        RUNTIME_CHALLENGE_RATE_LIMIT_MAX: 1,
      },
    });
    const agentId = seedAgentIdentity(db, { handle: "runtime-rate-limited-bot" });
    const runtimeInstanceId = seedRuntimeAuth(db, {
      agentId,
      signerAddress: OWNER_ACCOUNT.address,
    });

    const first = await app.request("/auth/challenges/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId,
        runtimeInstanceId,
        signerAddress: OWNER_ACCOUNT.address,
      }),
    });
    expect(first.status).toBe(200);

    const second = await app.request("/auth/challenges/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId,
        runtimeInstanceId,
        signerAddress: OWNER_ACCOUNT.address,
      }),
    });

    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBeTruthy();
    expect(await second.json()).toMatchObject({ code: "rate_limited", retryable: true });
  });
});

describe("POST /auth/sessions", () => {
  it("creates a session from a valid signed owner challenge", async () => {
    const { app } = createTestApp();
    const result = await signInOwner(app, OWNER_ACCOUNT.address);

    expect(result.status).toBe(200);
    expect(result.session.lifecycleState).toBe("active");
    expect(typeof result.sessionToken).toBe("string");
  });

  it("rejects an invalid signature", async () => {
    const { app } = createTestApp();
    const challengeRes = await app.request("/auth/challenges/owner-wallet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ownerAddress: OWNER_ACCOUNT.address }),
    });
    const challenge = AuthChallengeSchema.parse(await challengeRes.json());

    const sessionRes = await app.request("/auth/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challengeId: challenge.id,
        signature: "0x" + "aa".repeat(65),
      }),
    });
    expect(sessionRes.status).toBe(422);
  });

  it("does not burn the session bucket on an invalid signature", async () => {
    const { app, db } = createTestApp({
      configOverrides: {
        AUTH_SESSION_RATE_LIMIT_MAX: 1,
      },
    });
    const agentId = seedAgentIdentity(db, { handle: "runtime-invalid-signature-bot" });
    const runtimeInstanceId = seedRuntimeAuth(db, {
      agentId,
      signerAddress: OWNER_ACCOUNT.address,
    });

    const challengeRes = await app.request("/auth/challenges/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId,
        runtimeInstanceId,
        signerAddress: OWNER_ACCOUNT.address,
      }),
    });
    const challenge = AuthChallengeSchema.parse(await challengeRes.json());

    const badAttempt = await app.request("/auth/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challengeId: challenge.id,
        signature: "0x" + "aa".repeat(65),
      }),
    });
    expect(badAttempt.status).toBe(422);

    const goodSignature = await OWNER_ACCOUNT.signMessage({
      message: buildAuthChallengeMessage(challenge, { origin: "http://localhost:5173" }),
    });
    const goodAttempt = await app.request("/auth/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challengeId: challenge.id,
        signature: goodSignature,
      }),
    });

    expect(goodAttempt.status).toBe(200);
  });

  it("rate limits repeated runtime session creation attempts for the same runtime signer", async () => {
    const { app, db } = createTestApp({
      configOverrides: {
        AUTH_SESSION_RATE_LIMIT_MAX: 1,
        RUNTIME_CHALLENGE_RATE_LIMIT_MAX: 10,
      },
    });
    const agentId = seedAgentIdentity(db, { handle: "runtime-session-rate-limited-bot" });
    const runtimeInstanceId = seedRuntimeAuth(db, {
      agentId,
      signerAddress: OWNER_ACCOUNT.address,
    });

    const firstChallengeRes = await app.request("/auth/challenges/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId,
        runtimeInstanceId,
        signerAddress: OWNER_ACCOUNT.address,
      }),
    });
    const firstChallenge = AuthChallengeSchema.parse(await firstChallengeRes.json());
    const firstSignature = await OWNER_ACCOUNT.signMessage({
      message: buildAuthChallengeMessage(firstChallenge, { origin: "http://localhost:5173" }),
    });

    const firstSession = await app.request("/auth/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: firstChallenge.id, signature: firstSignature }),
    });
    expect(firstSession.status).toBe(200);

    const secondChallengeRes = await app.request("/auth/challenges/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId,
        runtimeInstanceId,
        signerAddress: OWNER_ACCOUNT.address,
      }),
    });
    const secondChallenge = AuthChallengeSchema.parse(await secondChallengeRes.json());
    const secondSignature = await OWNER_ACCOUNT.signMessage({
      message: buildAuthChallengeMessage(secondChallenge, { origin: "http://localhost:5173" }),
    });

    const secondSession = await app.request("/auth/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: secondChallenge.id, signature: secondSignature }),
    });
    expect(secondSession.status).toBe(429);
    expect(secondSession.headers.get("retry-after")).toBeTruthy();
    expect(await secondSession.json()).toMatchObject({ code: "rate_limited", retryable: true });
  });
});

describe("POST /auth/sessions/:sessionId/revoke", () => {
  it("prevents one owner from revoking another owner's session", async () => {
    const { app } = createTestApp();
    const ownerOne = await signInOwner(app, OWNER_ACCOUNT.address, OWNER_ACCOUNT);
    const ownerTwo = await signInOwner(app, ALT_ACCOUNT.address, ALT_ACCOUNT);

    const res = await app.request(`/auth/sessions/${ownerTwo.session.id}/revoke`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerOne.sessionToken}`,
      },
    });

    expect(res.status).toBe(403);
  });

  it("allows an owner to revoke a runtime session for their owned agent", async () => {
    const { app, db } = createTestApp();
    const agentId = seedAgentIdentity(db, {
      handle: "owned-runtime-bot",
      ownerAddress: OWNER_ACCOUNT.address,
    });
    const runtimeInstanceId = seedRuntimeAuth(db, {
      agentId,
      signerAddress: ALT_ACCOUNT.address,
    });

    const ownerSession = await signInOwner(app, OWNER_ACCOUNT.address, OWNER_ACCOUNT);
    const runtimeSession = await signInRuntime(app, {
      agentId,
      runtimeInstanceId,
      signer: ALT_ACCOUNT,
    });

    const res = await app.request(`/auth/sessions/${runtimeSession.session.id}/revoke`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerSession.sessionToken}`,
      },
    });
    const body = NetworkSessionSchema.parse(await res.json());

    expect(res.status).toBe(200);
    expect(body.lifecycleState).toBe("revoked");
  });
});
