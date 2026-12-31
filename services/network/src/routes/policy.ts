import { Hono } from "hono";
import { z } from "zod";
import type { AppDeps } from "../server.js";
import { requireSession, sessionFromContext } from "../middleware/auth.js";
import { getOwnerPolicy, upsertOwnerPolicy } from "../db/policy.js";
import { AddressSchema } from "../shared/primitives.js";
import type { OwnerPolicyRow } from "../db/policy.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

type OwnerSession = ReturnType<typeof sessionFromContext> & {
  subjectKind: "owner_wallet";
  ownerAddress: string;
};

function ownerSessionFromContext(c: Parameters<typeof sessionFromContext>[0]): OwnerSession | null {
  const session = sessionFromContext(c);
  if (session.subjectKind !== "owner_wallet" || !session.ownerAddress) {
    return null;
  }
  return session as OwnerSession;
}

const FullWriteSchema = z.object({
  mode: z.literal("full"),
  agentId: z.string().uuid().optional(),
  agentAddress: AddressSchema,
  lifecycleState: z.enum(["active", "paused", "revoked"]),
  policyNonce: z.number().int().nonnegative(),
  validUntil: z.number().int().nonnegative(),
  allowedSellTokens: z.array(AddressSchema),
  maxSellAmountsPerToken: z.array(
    z.string().regex(/^\d+$/, "Must be a non-negative integer string"),
  ),
  totalSellBudgetsPerToken: z.array(
    z.string().regex(/^[1-9]\d*$/, "Must be a positive integer string"),
  ),
  allowedBuyTokens: z.array(AddressSchema),
  allowedCounterparties: z.array(AddressSchema),
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
}).strict();

const LifecycleOnlyWriteSchema = z.object({
  mode: z.literal("lifecycle_only"),
  agentId: z.string().uuid().optional(),
  agentAddress: AddressSchema.optional(),
  lifecycleState: z.enum(["active", "paused", "revoked"]),
  policyNonce: z.number().int().nonnegative(),
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
}).strict();

const OwnerPolicyWriteSchema = z
  .discriminatedUnion("mode", [FullWriteSchema, LifecycleOnlyWriteSchema])
  .superRefine((value, ctx) => {
    if (value.mode !== "full") {
      return;
    }
    if (value.allowedSellTokens.length !== value.maxSellAmountsPerToken.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["maxSellAmountsPerToken"],
        message: "allowedSellTokens and maxSellAmountsPerToken must have the same length",
      });
    }
    if (value.allowedSellTokens.length !== value.totalSellBudgetsPerToken.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["totalSellBudgetsPerToken"],
        message: "allowedSellTokens and totalSellBudgetsPerToken must have the same length",
      });
    }
  });

function serializeOwnerPolicyRow(row: OwnerPolicyRow) {
  return {
    ownerAddress: row.ownerAddress,
    agentAddress: row.agentAddress,
    agentId: row.agentId,
    lifecycleState: row.lifecycleState,
    storedPolicyNonce: row.storedPolicyNonce,
    hasCompleteConfig: row.hasCompleteConfig,
    validUntil: row.validUntil,
    allowedSellTokens: JSON.parse(row.allowedSellTokensJson) as string[],
    maxSellAmountsPerToken: JSON.parse(row.maxSellAmountsPerTokenJson) as string[],
    totalSellBudgetsPerToken: JSON.parse(row.totalSellBudgetsPerTokenJson) as string[],
    allowedBuyTokens: JSON.parse(row.allowedBuyTokensJson) as string[],
    allowedCounterparties: JSON.parse(row.allowedCounterpartiesJson) as string[],
    txHash: row.txHash,
    updatedAt: row.updatedAt,
  };
}

export function policyRouter(deps: AppDeps): Hono {
  const app = new Hono();

  // GET /owner-policy — returns current policy view with live chain cross-check.
  //
  // Freshness: snapshot is fresh only when chainNonce === storedPolicyNonce AND
  // chainActiveAgent matches stored agent (or chain is already inactive).
  //
  // Critical edge: revokePolicy() does NOT increment nonce (PolicyRegistry.sol:36),
  // so a stored "active" snapshot can remain nonce-aligned after an out-of-band revoke.
  // A stored "active" row with chainActiveAgent==0 is therefore "stale", not "active".
  //
  // Also: PolicyRegistry.sol:63 returns 0 for BOTH revoked AND expired policies,
  // so "stale" is the safest classification when we can't distinguish them.
  app.get("/owner-policy", requireSession(deps), async (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner wallet session required", retryable: false }, 403);
    }
    const owner = session.ownerAddress.toLowerCase();

    const [chainActiveAgent, chainNonce] = await Promise.all([
      deps.chainClient.readActiveAgent(owner),
      deps.chainClient.readPolicyNonce(owner),
    ]);

    const chainInactive = chainActiveAgent === ZERO_ADDRESS;
    const row = getOwnerPolicy(deps.db.db, owner);

    if (!row) {
      if (chainInactive) {
        return c.json({
          mode: "missing_inactive",
          snapshot: null,
          chainNonce,
          chainActiveAgent: null,
          mayBeStale: true,
        });
      }
      return c.json({
        mode: "missing_active",
        snapshot: null,
        chainNonce,
        chainActiveAgent,
        mayBeStale: true,
      });
    }

    const agentMatches =
      chainInactive || chainActiveAgent.toLowerCase() === row.agentAddress.toLowerCase();
    const isFresh = chainNonce === row.storedPolicyNonce && agentMatches;

    let derivedLifecycleState: "active" | "paused" | "revoked" | "stale";
    if (!isFresh) {
      derivedLifecycleState = "stale";
    } else if (!chainInactive) {
      derivedLifecycleState = "active";
    } else if (row.lifecycleState === "paused") {
      derivedLifecycleState = "paused";
    } else if (row.lifecycleState === "revoked") {
      derivedLifecycleState = "revoked";
    } else {
      // Stored "active" + chainInactive: nonce-silent expiry or revoke (PolicyRegistry.sol:36/63).
      // Cannot distinguish without chain events — report stale for safety.
      derivedLifecycleState = "stale";
    }

    return c.json({
      mode: "cached",
      snapshot: serializeOwnerPolicyRow(row),
      derivedLifecycleState,
      chainNonce,
      chainActiveAgent: chainInactive ? null : chainActiveAgent,
      mayBeStale: !isFresh,
      hasCompleteConfig: row.hasCompleteConfig,
    });
  });

  // PUT /owner-policy — write a policy snapshot for the authenticated owner.
  // mode: "full" — full snapshot from a setPolicy tx, sets hasCompleteConfig=true.
  // mode: "lifecycle_only" — emergency pause/revoke; preserves existing config fields.
  app.put("/owner-policy", requireSession(deps), async (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner wallet session required", retryable: false }, 403);
    }
    const owner = session.ownerAddress;

    const raw = await c.req.json().catch(() => null);
    const parsed = OwnerPolicyWriteSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: parsed.error.message, retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const body = parsed.data;

    if (body.mode === "full") {
      const row = upsertOwnerPolicy(deps.db.db, {
        mode: "full",
        ownerAddress: owner,
        agentAddress: body.agentAddress,
        agentId: body.agentId,
        lifecycleState: body.lifecycleState,
        storedPolicyNonce: body.policyNonce,
        validUntil: body.validUntil,
        allowedSellTokens: body.allowedSellTokens,
        maxSellAmountsPerToken: body.maxSellAmountsPerToken,
        totalSellBudgetsPerToken: body.totalSellBudgetsPerToken,
        allowedBuyTokens: body.allowedBuyTokens,
        allowedCounterparties: body.allowedCounterparties,
        txHash: body.txHash,
        updatedAt: now,
      });
      return c.json(serializeOwnerPolicyRow(row));
    }

    const row = upsertOwnerPolicy(deps.db.db, {
      mode: "lifecycle_only",
      ownerAddress: owner,
      agentAddress: body.agentAddress,
      agentId: body.agentId,
      lifecycleState: body.lifecycleState,
      storedPolicyNonce: body.policyNonce,
      txHash: body.txHash,
      updatedAt: now,
    });
    return c.json(serializeOwnerPolicyRow(row));
  });

  return app;
}
