import { Hono } from "hono";
import { z } from "zod";
import { hashMessage, recoverAddress } from "viem";
import type { AppDeps } from "../server.js";
import {
  generateChallengeNonce,
  buildOwnershipClaimMessage,
  isChallengeExpired,
} from "../auth/protocol.js";
import {
  insertOwnershipClaimChallenge,
  getOwnershipClaimChallengeById,
  consumeOwnershipClaimChallenge,
  insertOwnershipClaimEvent,
} from "../db/ownership.js";
import {
  getAgentIdentityById,
  markAgentOwnershipVerified,
  updateAgentOwner,
} from "../db/identity.js";
import { AddressSchema, UuidSchema } from "../shared/primitives.js";

const CreateClaimChallengeBodySchema = z.object({
  agentId: UuidSchema,
  ownerAddress: AddressSchema,
});

const VerifyClaimBodySchema = z.object({
  challengeId: UuidSchema,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});

function toOwnershipChallengeResponse(
  challenge: NonNullable<ReturnType<typeof getOwnershipClaimChallengeById>> | Parameters<typeof insertOwnershipClaimChallenge>[1],
) {
  return {
    ...challenge,
    consumedAt: challenge.consumedAt ?? undefined,
  };
}

function toOwnershipEventResponse(
  event: Parameters<typeof insertOwnershipClaimEvent>[1],
) {
  return {
    ...event,
    previousOwnerAddress: event.previousOwnerAddress ?? undefined,
    newOwnerAddress: event.newOwnerAddress ?? undefined,
    claimChallengeId: event.claimChallengeId ?? undefined,
  };
}

export function ownershipRouter(deps: AppDeps): Hono {
  const app = new Hono();

  // POST /ownership/challenges
  app.post("/challenges", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = CreateClaimChallengeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid request body", retryable: false }, 400);
    }

    const agent = getAgentIdentityById(deps.db.db, parsed.data.agentId);
    if (!agent) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }
    if (
      agent.ownerAddress &&
      agent.ownerAddress.toLowerCase() !== parsed.data.ownerAddress.toLowerCase()
    ) {
      return c.json(
        { code: "ownership_conflict", message: "Agent is already claimed by another owner", retryable: false },
        409,
      );
    }

    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    const row = {
      id,
      agentId: parsed.data.agentId,
      ownerAddress: parsed.data.ownerAddress,
      challengeNonce: generateChallengeNonce(),
      state: "pending" as const,
      issuedAt: now,
      expiresAt: now + deps.config.CHALLENGE_TTL_SECONDS,
      consumedAt: null,
    };
    insertOwnershipClaimChallenge(deps.db.db, row);
    return c.json(toOwnershipChallengeResponse(row));
  });

  // POST /ownership/claims — verify signature, record ownership
  app.post("/claims", async (c) => {
    const raw = await c.req.json().catch(() => null);
    const parsed = VerifyClaimBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid request body", retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const challenge = getOwnershipClaimChallengeById(deps.db.db, parsed.data.challengeId);
    if (!challenge) {
      return c.json({ code: "not_found", message: "Challenge not found", retryable: false }, 404);
    }
    if (challenge.state !== "pending") {
      return c.json({ code: "challenge_used", message: "Challenge already consumed", retryable: false }, 422);
    }
    if (isChallengeExpired(challenge, now)) {
      return c.json({ code: "challenge_expired", message: "Challenge expired", retryable: false }, 422);
    }

    const agent = getAgentIdentityById(deps.db.db, challenge.agentId);
    if (!agent) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }
    if (
      agent.ownerAddress &&
      agent.ownerAddress.toLowerCase() !== challenge.ownerAddress.toLowerCase()
    ) {
      return c.json(
        { code: "ownership_conflict", message: "Agent is already claimed by another owner", retryable: false },
        409,
      );
    }

    const message = buildOwnershipClaimMessage(
      challenge as Parameters<typeof buildOwnershipClaimMessage>[0],
      { origin: deps.config.ORIGIN, handle: agent.handle },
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

    if (recoveredAddress.toLowerCase() !== challenge.ownerAddress.toLowerCase()) {
      return c.json(
        { code: "bad_signature", message: "Signature does not match owner address", retryable: false },
        422,
      );
    }

    consumeOwnershipClaimChallenge(deps.db.db, challenge.id, now);

    const previousOwnerAddress = agent.ownerAddress;
    if (!agent.ownerAddress) {
      updateAgentOwner(deps.db.db, challenge.agentId, challenge.ownerAddress, now);
    }
    markAgentOwnershipVerified(deps.db.db, challenge.agentId, now, now);

    const eventId = crypto.randomUUID();
    const event = {
      id: eventId,
      agentId: challenge.agentId,
      eventType: "claimed" as const,
      previousOwnerAddress,
      newOwnerAddress: challenge.ownerAddress,
      claimChallengeId: challenge.id,
      recordedAt: now,
    };
    insertOwnershipClaimEvent(deps.db.db, event);

    return c.json({
      challenge: toOwnershipChallengeResponse({ ...challenge, state: "consumed", consumedAt: now }),
      event: toOwnershipEventResponse(event),
    });
  });

  return app;
}
