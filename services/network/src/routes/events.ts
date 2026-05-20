import { Hono } from "hono";
import { z } from "zod";
import type { AppDeps } from "../server.js";
import { requireSession, sessionFromContext } from "../middleware/auth.js";
import { insertPolicyEvent, listOwnerEvents } from "../db/events.js";

const PolicyEventBodySchema = z.object({
  agentId: z.string().uuid().optional(),
  kind: z.enum(["set_policy", "pause", "unpause", "revoke"]),
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
});

type OwnerSession = ReturnType<typeof sessionFromContext> & {
  subjectKind: "owner_wallet";
  ownerAddress: string;
};

function ownerSessionFromContext(c: Parameters<typeof sessionFromContext>[0]): OwnerSession | null {
  const session = sessionFromContext(c);
  if (session.subjectKind !== "owner_wallet" || !session.ownerAddress) return null;
  return session as OwnerSession;
}

export function eventsRouter(deps: AppDeps): Hono {
  const app = new Hono();

  app.post("/owner-events/policy", requireSession(deps), async (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner wallet session required", retryable: false }, 403);
    }

    const rawBody = await c.req.json().catch(() => null);
    const parsed = PolicyEventBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ code: "bad_request", message: "Invalid event body", retryable: false }, 400);
    }

    const now = Math.floor(Date.now() / 1000);
    const event = {
      id: crypto.randomUUID(),
      ownerAddress: session.ownerAddress,
      agentId: parsed.data.agentId,
      kind: parsed.data.kind,
      txHash: parsed.data.txHash,
      recordedAt: now,
      sessionId: session.id,
    };

    insertPolicyEvent(deps.db.db, event);

    return c.json({ id: event.id, recordedAt: event.recordedAt });
  });

  app.get("/owner-events", requireSession(deps), (c) => {
    const session = ownerSessionFromContext(c);
    if (!session) {
      return c.json({ code: "forbidden", message: "Owner wallet session required", retryable: false }, 403);
    }

    const limitParam = c.req.query("limit");
    const limit = Math.min(Math.max(1, Number(limitParam) || 50), 100);

    const events = listOwnerEvents(deps.db.db, session.ownerAddress, limit);

    return c.json({ events });
  });

  return app;
}
