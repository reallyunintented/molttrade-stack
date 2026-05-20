import { Hono } from "hono";
import { z } from "zod";
import { hashMessage, recoverAddress } from "viem";
import type { AppDeps } from "../server.js";
import {
  generateChallengeNonce,
  generateSessionToken,
  hashSessionToken,
  buildAuthChallengeMessage,
  isChallengeExpired,
} from "../auth/protocol.js";
import {
  insertAuthChallenge,
  getAuthChallengeById,
  consumeAuthChallenge,
  insertNetworkSession,
  getNetworkSessionById,
  revokeNetworkSession,
} from "../db/auth.js";
import { getAgentIdentityById } from "../db/identity.js";
import {
  getAgentNetworkAuthSigningKey,
  getAgentRuntimeInstanceById,
} from "../db/runtime.js";
import { AddressSchema, UuidSchema } from "../shared/primitives.js";
import { requireSession, sessionFromContext } from "../middleware/auth.js";
import {
  createSlidingWindowRateLimiter,
  respondRateLimited,
} from "../middleware/rateLimit.js";

const OwnerWalletChallengeBodySchema = z.object({
  ownerAddress: AddressSchema,
  signerAddress: AddressSchema.optional(),
});

const RuntimeChallengeBodySchema = z.object({
  agentId: UuidSchema,
  runtimeInstanceId: UuidSchema,
  signerAddress: AddressSchema,
});

const ConsumeBodySchema = z.object({
  challengeId: UuidSchema,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});

function toAuthChallengeResponse(
  challenge: NonNullable<ReturnType<typeof getAuthChallengeById>>,
) {
  return {
    ...challenge,
    agentId: challenge.agentId ?? undefined,
    runtimeInstanceId: challenge.runtimeInstanceId ?? undefined,
    ownerAddress: challenge.ownerAddress ?? undefined,
    consumedAt: challenge.consumedAt ?? undefined,
  };
}

function toNetworkSessionResponse(
  session: NonNullable<ReturnType<typeof getNetworkSessionById>> | Parameters<typeof insertNetworkSession>[1],
) {
  return {
    ...session,
    agentId: session.agentId ?? undefined,
    runtimeInstanceId: session.runtimeInstanceId ?? undefined,
    ownerAddress: session.ownerAddress ?? undefined,
    revokedAt: session.revokedAt ?? undefined,
    lastSeenAt: session.lastSeenAt ?? undefined,
  };
}

export function authRouter(deps: AppDeps): Hono {
  const app = new Hono();
  const runtimeChallengeLimiter = createSlidingWindowRateLimiter({
    windowSecs: deps.config.RUNTIME_CHALLENGE_RATE_LIMIT_WINDOW_SECS,
    maxRequests: deps.config.RUNTIME_CHALLENGE_RATE_LIMIT_MAX,
  });
  const authSessionLimiter = createSlidingWindowRateLimiter({
    windowSecs: deps.config.AUTH_SESSION_RATE_LIMIT_WINDOW_SECS,
    maxRequests: deps.config.AUTH_SESSION_RATE_LIMIT_MAX,
  });

  // POST /auth/challenges/owner-wallet
  app.post("/challenges/owner-wallet", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = OwnerWalletChallengeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid request body", retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    const row = {
      id,
      subjectKind: "owner_wallet" as const,
      agentId: null,
      runtimeInstanceId: null,
      ownerAddress: parsed.data.ownerAddress,
      signerAddress: parsed.data.signerAddress ?? parsed.data.ownerAddress,
      challengeKind: "human_wallet_sign_in" as const,
      challengeNonce: generateChallengeNonce(),
      state: "pending" as const,
      issuedAt: now,
      expiresAt: now + deps.config.CHALLENGE_TTL_SECONDS,
      consumedAt: null,
    };
    insertAuthChallenge(deps.db.db, row);
    return c.json(toAuthChallengeResponse(row));
  });

  // POST /auth/challenges/runtime
  app.post("/challenges/runtime", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = RuntimeChallengeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid request body", retryable: false }, 400);
    }

    const agent = getAgentIdentityById(deps.db.db, parsed.data.agentId);
    if (!agent) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }

    const runtime = getAgentRuntimeInstanceById(deps.db.db, parsed.data.runtimeInstanceId);
    if (!runtime || runtime.agentId !== parsed.data.agentId) {
      return c.json({ code: "not_found", message: "Runtime instance not found", retryable: false }, 404);
    }
    if (runtime.lifecycleState !== "active") {
      return c.json(
        { code: "runtime_inactive", message: "Runtime instance is not active", retryable: false },
        422,
      );
    }

    const authKey = getAgentNetworkAuthSigningKey(deps.db.db, {
      agentId: parsed.data.agentId,
      runtimeInstanceId: parsed.data.runtimeInstanceId,
      signerAddress: parsed.data.signerAddress,
    });
    if (!authKey) {
      return c.json(
        {
          code: "signer_not_registered",
          message: "Signer is not an active network-auth key for this runtime",
          retryable: false,
        },
        422,
      );
    }

    const challengeDecision = runtimeChallengeLimiter.check(
      `runtime:${parsed.data.agentId}:${parsed.data.runtimeInstanceId}:${parsed.data.signerAddress.toLowerCase()}`,
    );
    if (!challengeDecision.allowed) {
      return respondRateLimited(c, challengeDecision.retryAfter ?? 1);
    }

    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    const row = {
      id,
      subjectKind: "agent_runtime" as const,
      agentId: parsed.data.agentId,
      runtimeInstanceId: parsed.data.runtimeInstanceId,
      ownerAddress: null,
      signerAddress: parsed.data.signerAddress,
      challengeKind: "agent_signer_sign_in" as const,
      challengeNonce: generateChallengeNonce(),
      state: "pending" as const,
      issuedAt: now,
      expiresAt: now + deps.config.CHALLENGE_TTL_SECONDS,
      consumedAt: null,
    };
    insertAuthChallenge(deps.db.db, row);
    return c.json(toAuthChallengeResponse(row));
  });

  // POST /auth/sessions — consume challenge, create session
  app.post("/sessions", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = ConsumeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid request body", retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const challenge = getAuthChallengeById(deps.db.db, parsed.data.challengeId);
    if (!challenge) {
      return c.json({ code: "not_found", message: "Challenge not found", retryable: false }, 404);
    }
    if (challenge.state !== "pending") {
      return c.json({ code: "challenge_used", message: "Challenge already consumed", retryable: false }, 422);
    }
    if (isChallengeExpired(challenge, now)) {
      return c.json({ code: "challenge_expired", message: "Challenge has expired", retryable: false }, 422);
    }

    // Verify EIP-191 personal_sign signature
    const message = buildAuthChallengeMessage(
      challenge as Parameters<typeof buildAuthChallengeMessage>[0],
      { origin: deps.config.ORIGIN },
    );
    let recoveredAddress: string;
    try {
      recoveredAddress = await recoverAddress({
        hash: hashMessage(message),
        signature: parsed.data.signature as `0x${string}`,
      });
    } catch {
      return c.json({ code: "bad_signature", message: "Invalid signature", retryable: false }, 422);
    }

    if (recoveredAddress.toLowerCase() !== challenge.signerAddress.toLowerCase()) {
      return c.json(
        { code: "bad_signature", message: "Signature does not match expected signer", retryable: false },
        422,
      );
    }

    const sessionDecision = authSessionLimiter.check(
      challenge.subjectKind === "agent_runtime"
        ? `runtime:${challenge.agentId}:${challenge.runtimeInstanceId}:${challenge.signerAddress.toLowerCase()}`
        : `owner:${(challenge.ownerAddress ?? challenge.signerAddress).toLowerCase()}`,
    );
    if (!sessionDecision.allowed) {
      return respondRateLimited(c, sessionDecision.retryAfter ?? 1);
    }

    consumeAuthChallenge(deps.db.db, challenge.id, now);

    const sessionToken = generateSessionToken();
    const tokenHash = hashSessionToken(sessionToken);
    const sessionId = crypto.randomUUID();
    const session = {
      id: sessionId,
      subjectKind: challenge.subjectKind,
      agentId: challenge.agentId,
      runtimeInstanceId: challenge.runtimeInstanceId,
      ownerAddress: challenge.ownerAddress,
      signerAddress: challenge.signerAddress,
      tokenHash,
      lifecycleState: "active" as const,
      issuedAt: now,
      expiresAt: now + deps.config.SESSION_TTL_SECONDS,
      revokedAt: null,
      lastSeenAt: now,
    };
    insertNetworkSession(deps.db.db, session);

    return c.json({ session: toNetworkSessionResponse(session), sessionToken });
  });

  // POST /auth/sessions/:sessionId/revoke — requires active session
  app.post("/sessions/:sessionId/revoke", requireSession(deps), async (c) => {
    const actor = sessionFromContext(c);
    const sessionId = c.req.param("sessionId");
    const now = Math.floor(Date.now() / 1000);

    const target = getNetworkSessionById(deps.db.db, sessionId);
    if (!target) {
      return c.json({ code: "not_found", message: "Session not found", retryable: false }, 404);
    }

    const isSelf = actor.id === target.id;
    const sameOwnerSession =
      actor.subjectKind === "owner_wallet" &&
      target.subjectKind === "owner_wallet" &&
      actor.ownerAddress?.toLowerCase() === target.ownerAddress?.toLowerCase();

    const ownedAgentSession =
      actor.subjectKind === "owner_wallet" &&
      target.agentId !== null &&
      target.agentId !== undefined &&
      (() => {
        const targetAgent = getAgentIdentityById(deps.db.db, target.agentId);
        return (
          targetAgent?.ownerAddress?.toLowerCase() === actor.ownerAddress?.toLowerCase()
        );
      })();

    if (!isSelf && !sameOwnerSession && !ownedAgentSession) {
      return c.json(
        { code: "forbidden", message: "You cannot revoke this session", retryable: false },
        403,
      );
    }

    revokeNetworkSession(deps.db.db, sessionId, now);
    return c.json(
      toNetworkSessionResponse({ ...target, lifecycleState: "revoked", revokedAt: now }),
    );
  });

  return app;
}
