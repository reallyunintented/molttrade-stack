import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppDeps } from "../server.js";
import { getAgentIdentityById } from "../db/identity.js";
import {
  insertRuntimeInstance,
  listRuntimesByAgent,
  getRuntimeInstanceById,
  insertSigningKey,
  getActiveAuthKey,
  updateRuntimeLifecycle,
  updateRuntimeLastSeen,
  revokeAllKeysForRuntime,
  revokeSessionsForRuntime,
  type RuntimeInstanceRow,
} from "../db/runtime.js";
import { requireSession, sessionFromContext } from "../middleware/auth.js";
import { insertRuntimeEvent } from "../db/events.js";
import { ownerRateLimit } from "../middleware/rateLimit.js";
import {
  RuntimeConnectionBundleSchema,
  RuntimeRoleSchema,
  RuntimeRecordSchema,
} from "../runtime/schemas.js";
import { projectHealth } from "../runtime/health.js";

const CreateRuntimeBodySchema = z.object({
  label: z.string().min(1).max(64),
  runtimeKind: z.literal("openclaw"),
  runtimeRole: RuntimeRoleSchema,
  softwareName: z.string().min(1).max(64).default("OpenClaw"),
  softwareVersion: z.string().max(32).optional(),
  capabilities: z.record(z.boolean()).default({}),
  supportedAssets: z
    .array(
      z.object({
        chainId: z.number().int().positive(),
        tokenAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
        symbol: z.string().max(16),
      }),
    )
    .default([]),
  supportedVenues: z.array(z.string().max(64)).default([]),
});

const RegisterAuthKeyBodySchema = z.object({
  signerAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  scheme: z.literal("evm_personal_sign").default("evm_personal_sign"),
});

function checkOwnership(
  deps: AppDeps,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: Context<any>,
  agentId: string,
): { ok: true } | { ok: false; response: Response } {
  const identity = getAgentIdentityById(deps.db.db, agentId);
  if (!identity) {
    return {
      ok: false,
      response: c.json({ code: "not_found", message: "Agent not found", retryable: false }, 404),
    };
  }
  const session = sessionFromContext(c);
  if (
    session.subjectKind !== "owner_wallet" ||
    !identity.ownerAddress ||
    identity.ownerAddress.toLowerCase() !== session.ownerAddress?.toLowerCase()
  ) {
    return {
      ok: false,
      response: c.json(
        { code: "forbidden", message: "Only the agent owner can manage runtimes", retryable: false },
        403,
      ),
    };
  }
  return { ok: true };
}

function toRuntimeRecord(row: RuntimeInstanceRow, config: { RUNTIME_HEALTHY_SECS: number; RUNTIME_STALE_SECS: number }) {
  return RuntimeRecordSchema.parse({
    id: row.id,
    agentId: row.agentId,
    runtimeKind: row.runtimeKind,
    runtimeRole: row.runtimeRole,
    lifecycleState: row.lifecycleState,
    label: row.label,
    softwareName: row.softwareName,
    softwareVersion: row.softwareVersion ?? null,
    healthState: projectHealth({
      lifecycleState: row.lifecycleState,
      lastSeenAt: row.lastSeenAt ?? null,
      now: Math.floor(Date.now() / 1000),
      healthySecs: config.RUNTIME_HEALTHY_SECS,
      staleSecs: config.RUNTIME_STALE_SECS,
    }),
    lastSeenAt: row.lastSeenAt ?? null,
    createdAt: row.createdAt,
  });
}

export function runtimesRouter(deps: AppDeps): Hono {
  const app = new Hono();
  const runtimeCreateRateLimit = ownerRateLimit({
    windowSecs: deps.config.RUNTIME_MGMT_RATE_LIMIT_WINDOW_SECS,
    maxRequests: deps.config.RUNTIME_MGMT_RATE_LIMIT_MAX,
  });
  const runtimeKeyMgmtRateLimit = ownerRateLimit({
    windowSecs: deps.config.RUNTIME_MGMT_RATE_LIMIT_WINDOW_SECS,
    maxRequests: deps.config.RUNTIME_MGMT_RATE_LIMIT_MAX,
  });

  // POST /agents/:agentId/runtimes — create runtime instance
  app.post("/:agentId/runtimes", requireSession(deps), runtimeCreateRateLimit, async (c) => {
    const agentId = c.req.param("agentId");
    const ownership = checkOwnership(deps, c, agentId);
    if (!ownership.ok) return ownership.response;
    const session = sessionFromContext(c);

    const raw = await c.req.json().catch(() => null);
    const parsed = CreateRuntimeBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: parsed.error.message, retryable: false }, 400);
    }

    // v1: one active runtime per agent (block both active and provisioning)
    const existing = listRuntimesByAgent(deps.db.db, agentId);
    const hasActive = existing.some(
      (r) => r.lifecycleState === "active" || r.lifecycleState === "provisioning",
    );
    if (hasActive) {
      return c.json(
        { code: "conflict", message: "Agent already has an active runtime. Revoke it before creating a new one.", retryable: false },
        409,
      );
    }

    const now = Math.floor(Date.now() / 1000);
    const id = crypto.randomUUID();

    try {
      insertRuntimeInstance(deps.db.db, {
        id,
        agentId,
        runtimeKind: parsed.data.runtimeKind,
        lifecycleState: "provisioning",
        label: parsed.data.label,
        runtimeRole: parsed.data.runtimeRole,
        softwareName: parsed.data.softwareName,
        softwareVersion: parsed.data.softwareVersion ?? null,
        capabilitiesJson: JSON.stringify(parsed.data.capabilities),
        supportedAssetsJson: JSON.stringify(parsed.data.supportedAssets),
        supportedVenuesJson: JSON.stringify(parsed.data.supportedVenues),
        lastSeenAt: null,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
        return c.json(
          { code: "conflict", message: "A runtime with that label already exists for this agent", retryable: false },
          409,
        );
      }
      throw err;
    }

    insertRuntimeEvent(deps.db.db, {
      id: crypto.randomUUID(),
      ownerAddress: session.ownerAddress!,
      agentId,
      runtimeInstanceId: id,
      kind: "runtime_created",
      recordedAt: now,
      sessionId: session.id,
    });

    const record = getRuntimeInstanceById(deps.db.db, id)!;
    return c.json(toRuntimeRecord(record, deps.config), 201);
  });

  // GET /agents/:agentId/runtimes — list runtimes for agent
  app.get("/:agentId/runtimes", requireSession(deps), (c) => {
    const agentId = c.req.param("agentId");
    const ownership = checkOwnership(deps, c, agentId);
    if (!ownership.ok) return ownership.response;

    const runtimes = listRuntimesByAgent(deps.db.db, agentId);
    return c.json({ runtimes: runtimes.map((r) => toRuntimeRecord(r, deps.config)) });
  });

  // GET /agents/:agentId/runtimes/:runtimeInstanceId — get single runtime
  app.get("/:agentId/runtimes/:runtimeInstanceId", requireSession(deps), (c) => {
    const agentId = c.req.param("agentId");
    const runtimeInstanceId = c.req.param("runtimeInstanceId");
    const ownership = checkOwnership(deps, c, agentId);
    if (!ownership.ok) return ownership.response;

    const runtime = getRuntimeInstanceById(deps.db.db, runtimeInstanceId);
    if (!runtime || runtime.agentId !== agentId) {
      return c.json({ code: "not_found", message: "Runtime not found", retryable: false }, 404);
    }

    return c.json(toRuntimeRecord(runtime, deps.config));
  });

  // POST /agents/:agentId/runtimes/:runtimeInstanceId/auth-keys — register auth signer
  app.post("/:agentId/runtimes/:runtimeInstanceId/auth-keys", requireSession(deps), runtimeKeyMgmtRateLimit, async (c) => {
    const agentId = c.req.param("agentId");
    const runtimeInstanceId = c.req.param("runtimeInstanceId");
    const ownership = checkOwnership(deps, c, agentId);
    if (!ownership.ok) return ownership.response;
    const session = sessionFromContext(c);

    const runtime = getRuntimeInstanceById(deps.db.db, runtimeInstanceId);
    if (!runtime || runtime.agentId !== agentId) {
      return c.json({ code: "not_found", message: "Runtime not found", retryable: false }, 404);
    }

    // Only provisioning or active runtimes can receive auth keys
    if (runtime.lifecycleState !== "provisioning" && runtime.lifecycleState !== "active") {
      return c.json(
        { code: "conflict", message: "Cannot register auth key on a runtime that is not provisioning or active", retryable: false },
        409,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = RegisterAuthKeyBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: parsed.error.message, retryable: false }, 400);
    }

    // v1: one active auth key per runtime
    const existingKey = getActiveAuthKey(deps.db.db, runtimeInstanceId);
    if (existingKey) {
      return c.json(
        { code: "conflict", message: "Runtime already has an active auth key. Rotate or revoke it first.", retryable: false },
        409,
      );
    }

    const now = Math.floor(Date.now() / 1000);
    const keyId = crypto.randomUUID();

    try {
      insertSigningKey(deps.db.db, {
        id: keyId,
        agentId,
        runtimeInstanceId,
        scheme: parsed.data.scheme,
        purpose: "network_auth",
        signerAddress: parsed.data.signerAddress,
        lifecycleState: "active",
        createdAt: now,
        revokedAt: null,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
        return c.json(
          { code: "conflict", message: "Signer address already registered", retryable: false },
          409,
        );
      }
      throw err;
    }

    // Transition provisioning → active on first auth key
    if (runtime.lifecycleState === "provisioning") {
      updateRuntimeLifecycle(deps.db.db, runtimeInstanceId, "active", Math.floor(Date.now() / 1000));
    }

    insertRuntimeEvent(deps.db.db, {
      id: crypto.randomUUID(),
      ownerAddress: session.ownerAddress!,
      agentId,
      runtimeInstanceId,
      kind: "auth_key_registered",
      signerAddress: parsed.data.signerAddress,
      recordedAt: now,
      sessionId: session.id,
    });

    return c.json(
      { id: keyId, agentId, runtimeInstanceId, signerAddress: parsed.data.signerAddress, lifecycleState: "active", createdAt: now },
      201,
    );
  });

  // GET /agents/:agentId/runtimes/:runtimeInstanceId/connection-bundle — generate connection bundle
  app.get("/:agentId/runtimes/:runtimeInstanceId/connection-bundle", requireSession(deps), (c) => {
    const agentId = c.req.param("agentId");
    const runtimeInstanceId = c.req.param("runtimeInstanceId");
    const ownership = checkOwnership(deps, c, agentId);
    if (!ownership.ok) return ownership.response;

    const runtime = getRuntimeInstanceById(deps.db.db, runtimeInstanceId);
    if (!runtime || runtime.agentId !== agentId) {
      return c.json({ code: "not_found", message: "Runtime not found", retryable: false }, 404);
    }
    if (runtime.lifecycleState !== "active") {
      return c.json(
        { code: "conflict", message: "Connection bundle is only available for active runtimes", retryable: false },
        409,
      );
    }

    const authKey = getActiveAuthKey(deps.db.db, runtimeInstanceId);
    if (!authKey) {
      return c.json(
        { code: "bad_request", message: "No active auth key registered for this runtime. Register an auth key first.", retryable: false },
        400,
      );
    }

    const { config } = deps;
    const networkUrl = `http://localhost:${config.PORT}`;
    const envLines = [
      `AGENT_ID=${agentId}`,
      `RUNTIME_INSTANCE_ID=${runtimeInstanceId}`,
      `NETWORK_URL=${networkUrl}`,
      `NETWORK_ORIGIN=${config.ORIGIN}`,
      `RELAYER_URL=${config.RELAYER_URL}`,
      `CHAIN_ID=${config.CHAIN_ID}`,
      `SETTLEMENT_CONTRACT=${config.SETTLEMENT_CONTRACT}`,
      `POLICY_REGISTRY=${config.POLICY_REGISTRY}`,
      `SIGNER_ADDRESS=${authKey.signerAddress}`,
      `RUNTIME_ROLE=${runtime.runtimeRole}`,
    ];

    return c.json(RuntimeConnectionBundleSchema.parse({
      agentId,
      runtimeInstanceId,
      runtimeRole: runtime.runtimeRole,
      networkUrl,
      networkOrigin: config.ORIGIN,
      relayerUrl: config.RELAYER_URL,
      chainId: config.CHAIN_ID,
      settlementContract: config.SETTLEMENT_CONTRACT,
      policyRegistry: config.POLICY_REGISTRY,
      expectedSignerAddress: authKey.signerAddress,
      env: envLines.join("\n"),
    }));
  });

  // POST /agents/:agentId/runtimes/:runtimeInstanceId/revoke — revoke runtime
  app.post("/:agentId/runtimes/:runtimeInstanceId/revoke", requireSession(deps), (c) => {
    const agentId = c.req.param("agentId");
    const runtimeInstanceId = c.req.param("runtimeInstanceId");
    const ownership = checkOwnership(deps, c, agentId);
    if (!ownership.ok) return ownership.response;
    const session = sessionFromContext(c);

    const runtime = getRuntimeInstanceById(deps.db.db, runtimeInstanceId);
    if (!runtime || runtime.agentId !== agentId) {
      return c.json({ code: "not_found", message: "Runtime not found", retryable: false }, 404);
    }

    // Idempotent — already revoked is a no-op
    if (runtime.lifecycleState === "revoked") {
      return c.json(toRuntimeRecord(runtime, deps.config));
    }

    const now = Math.floor(Date.now() / 1000);
    const activeAuthKey = getActiveAuthKey(deps.db.db, runtimeInstanceId);
    updateRuntimeLifecycle(deps.db.db, runtimeInstanceId, "revoked", now);
    revokeAllKeysForRuntime(deps.db.db, runtimeInstanceId, now);
    revokeSessionsForRuntime(deps.db.db, runtimeInstanceId, now);
    insertRuntimeEvent(deps.db.db, {
      id: crypto.randomUUID(),
      ownerAddress: session.ownerAddress!,
      agentId,
      runtimeInstanceId,
      kind: "runtime_revoked",
      signerAddress: activeAuthKey?.signerAddress ?? null,
      recordedAt: now,
      sessionId: session.id,
    });

    const updated = getRuntimeInstanceById(deps.db.db, runtimeInstanceId)!;
    return c.json(toRuntimeRecord(updated, deps.config));
  });

  // POST /agents/:agentId/runtimes/:runtimeInstanceId/rotate-auth-key — rotate auth key
  app.post("/:agentId/runtimes/:runtimeInstanceId/rotate-auth-key", requireSession(deps), runtimeKeyMgmtRateLimit, async (c) => {
    const agentId = c.req.param("agentId");
    const runtimeInstanceId = c.req.param("runtimeInstanceId");
    const ownership = checkOwnership(deps, c, agentId);
    if (!ownership.ok) return ownership.response;
    const session = sessionFromContext(c);

    const runtime = getRuntimeInstanceById(deps.db.db, runtimeInstanceId);
    if (!runtime || runtime.agentId !== agentId) {
      return c.json({ code: "not_found", message: "Runtime not found", retryable: false }, 404);
    }

    if (runtime.lifecycleState !== "active") {
      return c.json(
        { code: "conflict", message: "Can only rotate auth key on an active runtime", retryable: false },
        409,
      );
    }

    const raw = await c.req.json().catch(() => null);
    const parsed = RegisterAuthKeyBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: parsed.error.message, retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const previousAuthKey = getActiveAuthKey(deps.db.db, runtimeInstanceId);

    // Revoke old key(s)
    revokeAllKeysForRuntime(deps.db.db, runtimeInstanceId, now);

    // Register new key
    const keyId = crypto.randomUUID();
    try {
      insertSigningKey(deps.db.db, {
        id: keyId,
        agentId,
        runtimeInstanceId,
        scheme: parsed.data.scheme,
        purpose: "network_auth",
        signerAddress: parsed.data.signerAddress,
        lifecycleState: "active",
        createdAt: now,
        revokedAt: null,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) {
        return c.json(
          { code: "conflict", message: "Signer address already registered", retryable: false },
          409,
        );
      }
      throw err;
    }

    insertRuntimeEvent(deps.db.db, {
      id: crypto.randomUUID(),
      ownerAddress: session.ownerAddress!,
      agentId,
      runtimeInstanceId,
      kind: "auth_key_rotated",
      signerAddress: parsed.data.signerAddress,
      previousSignerAddress: previousAuthKey?.signerAddress ?? null,
      recordedAt: now,
      sessionId: session.id,
    });

    return c.json(
      { id: keyId, agentId, runtimeInstanceId, signerAddress: parsed.data.signerAddress, lifecycleState: "active", createdAt: now },
      201,
    );
  });

  return app;
}

/** Runtime-authenticated operational routes (mounted at /runtime) */
export function runtimeOpsRouter(deps: AppDeps): Hono {
  const app = new Hono();

  // POST /runtime/heartbeat — runtime reports it is alive
  app.post("/heartbeat", requireSession(deps), (c) => {
    const session = sessionFromContext(c);
    if (session.subjectKind !== "agent_runtime" || !session.runtimeInstanceId) {
      return c.json({ code: "forbidden", message: "Runtime session required", retryable: false }, 403);
    }

    const runtime = getRuntimeInstanceById(deps.db.db, session.runtimeInstanceId);
    if (!runtime || runtime.lifecycleState === "revoked") {
      return c.json({ code: "forbidden", message: "Runtime is revoked", retryable: false }, 403);
    }

    const now = Math.floor(Date.now() / 1000);
    updateRuntimeLastSeen(deps.db.db, session.runtimeInstanceId, now);

    const healthState = projectHealth({
      lifecycleState: runtime.lifecycleState,
      lastSeenAt: now,
      now,
      healthySecs: deps.config.RUNTIME_HEALTHY_SECS,
      staleSecs: deps.config.RUNTIME_STALE_SECS,
    });

    return c.json({ healthState, lastSeenAt: now });
  });

  return app;
}
