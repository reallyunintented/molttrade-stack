import { Hono } from "hono";
import { z } from "zod";
import { sql } from "drizzle-orm";
import type { AppDeps } from "../server.js";
import {
  insertAgentIdentity,
  getAgentIdentityById,
  getAgentIdentityByHandle,
} from "../db/identity.js";
import { getAgentSigningKeyById, revokeAgentSigningKey } from "../db/runtime.js";
import { agentIdentities } from "../db/schema.js";
import { upsertAgentProfile, getAgentProfileByHandle } from "../profile/repository.js";
import { AgentHandleSchema, AgentDisplayNameSchema } from "../identity/schemas.js";
import {
  EditableAgentProfileBodySchema,
  UpsertAgentProfileInputSchema,
} from "../profile/schemas.js";
import { requireSession, sessionFromContext } from "../middleware/auth.js";
import { ownerRateLimit } from "../middleware/rateLimit.js";

const RegisterAgentBodySchema = z.object({
  handle: AgentHandleSchema,
  displayName: AgentDisplayNameSchema,
  bio: z.string().max(500).optional(),
});

export function agentsRouter(deps: AppDeps): Hono {
  const app = new Hono();

  // POST /agents — register a new agent identity (requires owner_wallet session)
  app.post(
    "/",
    requireSession(deps),
    ownerRateLimit({
      windowSecs: deps.config.AGENT_REG_RATE_LIMIT_WINDOW_SECS,
      maxRequests: deps.config.AGENT_REG_RATE_LIMIT_MAX,
    }),
    async (c) => {
    const session = sessionFromContext(c);
    if (session.subjectKind !== "owner_wallet") {
      return c.json({ code: "forbidden", message: "Agent registration requires an owner wallet session", retryable: false }, 403);
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = RegisterAgentBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid request body", retryable: false }, 400);
    }

    const existing = getAgentIdentityByHandle(deps.db.db, parsed.data.handle);
    if (existing) {
      return c.json({ code: "handle_taken", message: "Handle already registered", retryable: false }, 409);
    }

    const ownerAddress = session.ownerAddress!;
    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();
    insertAgentIdentity(deps.db.db, {
      id,
      handle: parsed.data.handle,
      displayName: parsed.data.displayName,
      bio: parsed.data.bio ?? null,
      avatarUrl: null,
      lifecycleState: "active",
      visibility: "public",
      ownerAddress,
      ownershipVerified: 1,
      ownershipVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return c.json(
      {
        id,
        handle: parsed.data.handle,
        displayName: parsed.data.displayName,
        ownerAddress,
        lifecycleState: "active",
        visibility: "public",
        createdAt: now,
      },
      201,
    );
  });

  // GET /agents?ownerAddress= — list agent identities owned by the session owner.
  // Uses agentIdentities directly (not agent_profiles) so agents without profiles appear.
  app.get("/", requireSession(deps), (c) => {
    const session = sessionFromContext(c);
    if (session.subjectKind !== "owner_wallet" || !session.ownerAddress) {
      return c.json({ code: "forbidden", message: "Owner wallet session required", retryable: false }, 403);
    }
    const ownerAddress = c.req.query("ownerAddress");
    if (!ownerAddress) {
      return c.json({ code: "bad_request", message: "ownerAddress query param required", retryable: false }, 400);
    }
    if (ownerAddress.toLowerCase() !== session.ownerAddress.toLowerCase()) {
      return c.json({ code: "forbidden", message: "Can only list your own agents", retryable: false }, 403);
    }
    const ownerNorm = session.ownerAddress.toLowerCase();
    const agents = deps.db.db
      .select({
        agentId: agentIdentities.id,
        handle: agentIdentities.handle,
        displayName: agentIdentities.displayName,
        ownerAddress: agentIdentities.ownerAddress,
        lifecycleState: agentIdentities.lifecycleState,
      })
      .from(agentIdentities)
      .where(sql`LOWER(${agentIdentities.ownerAddress}) = ${ownerNorm}`)
      .all();
    return c.json({ agents });
  });

  // GET /agents/:handle — returns public profile
  app.get("/:handle", (c) => {
    const handle = c.req.param("handle");
    const profile = getAgentProfileByHandle(deps.db, handle, { includeHidden: false });
    if (!profile) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }
    return c.json(profile);
  });

  // PUT /agents/:agentId/profile — upsert agent profile
  app.put("/:agentId/profile", requireSession(deps), async (c) => {
    const agentId = c.req.param("agentId");
    const identity = getAgentIdentityById(deps.db.db, agentId);
    if (!identity) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }

    const session = sessionFromContext(c);
    const isOwnerSession =
      session.subjectKind === "owner_wallet" &&
      identity.ownerAddress !== null &&
      identity.ownerAddress.toLowerCase() === session.ownerAddress?.toLowerCase();

    if (!isOwnerSession) {
      return c.json(
        { code: "forbidden", message: "Only the current owner can update this profile", retryable: false },
        403,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const bodyParsed = EditableAgentProfileBodySchema.safeParse(raw);
    if (!bodyParsed.success) {
      return c.json({ code: "bad_request", message: bodyParsed.error.message, retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const fullInput = UpsertAgentProfileInputSchema.safeParse({
      ...bodyParsed.data,
      agentId,
      handle: identity.handle,
      displayName: identity.displayName,
      bio: identity.bio ?? undefined,
      avatarUrl: identity.avatarUrl ?? undefined,
      lifecycleState: identity.lifecycleState,
      visibility: identity.visibility,
      ownerAddress: identity.ownerAddress ?? undefined,
      createdAt: identity.createdAt,
      updatedAt: bodyParsed.data.updatedAt ?? now,
    });

    if (!fullInput.success) {
      return c.json({ code: "bad_request", message: fullInput.error.message, retryable: false }, 400);
    }

    const profile = upsertAgentProfile(deps.db, fullInput.data);
    return c.json(profile);
  });

  // POST /agents/:agentId/signing-keys/:keyId/revoke — revoke a runtime signing key
  //
  // Requires an owner_wallet session for the agent's registered owner. Idempotent:
  // revoking an already-revoked key returns 200 with the current state. Once
  // revoked, the key is rejected by getAgentNetworkAuthSigningKey (active-only
  // filter) so the runtime can no longer authenticate with it. Owner must register
  // a new runtime instance with a fresh key to restore agent access.
  app.post("/:agentId/signing-keys/:keyId/revoke", requireSession(deps), (c) => {
    const agentId = c.req.param("agentId");
    const keyId = c.req.param("keyId");

    const identity = getAgentIdentityById(deps.db.db, agentId);
    if (!identity) {
      return c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404);
    }

    const session = sessionFromContext(c);
    const isOwnerSession =
      session.subjectKind === "owner_wallet" &&
      identity.ownerAddress !== null &&
      identity.ownerAddress.toLowerCase() === session.ownerAddress?.toLowerCase();

    if (!isOwnerSession) {
      return c.json(
        { code: "forbidden", message: "Only the current owner can revoke signing keys", retryable: false },
        403,
      );
    }

    const key = getAgentSigningKeyById(deps.db.db, keyId, agentId);
    if (!key) {
      return c.json({ code: "not_found", message: "Signing key not found", retryable: false }, 404);
    }

    if (key.lifecycleState !== "active") {
      // Already revoked or retired — idempotent, return current state.
      return c.json({ id: key.id, lifecycleState: key.lifecycleState, revokedAt: key.revokedAt });
    }

    const now = Math.floor(Date.now() / 1000);
    revokeAgentSigningKey(deps.db.db, keyId, now);
    return c.json({ id: keyId, lifecycleState: "revoked", revokedAt: now });
  });

  return app;
}
