import type { Context, MiddlewareHandler } from "hono";
import { hashSessionToken, isSessionActive } from "../auth/protocol.js";
import type { NetworkSession } from "../auth/schemas.js";
import { getNetworkSessionByTokenHash } from "../db/auth.js";
import { updateRuntimeLastSeen } from "../db/runtime.js";
import type { AppDeps } from "../server.js";

export function requireSession(deps: AppDeps): MiddlewareHandler {
  return async (c: Context, next) => {
    const authHeader = c.req.header("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return c.json({ code: "unauthorized", message: "Missing bearer token", retryable: false }, 401);
    }

    const token = authHeader.slice(7);
    const tokenHash = hashSessionToken(token);
    const now = Math.floor(Date.now() / 1000);

    const row = getNetworkSessionByTokenHash(deps.db.db, tokenHash);
    // Drizzle infers text() columns as string; cast to the Zod-typed NetworkSession for protocol functions
    const session = row as unknown as NetworkSession | null;
    if (!session || !isSessionActive(session, now)) {
      return c.json({ code: "unauthorized", message: "Session invalid or expired", retryable: false }, 401);
    }

    // Refresh lastSeenAt on every runtime-authenticated request
    if (session.subjectKind === "agent_runtime" && session.runtimeInstanceId) {
      updateRuntimeLastSeen(deps.db.db, session.runtimeInstanceId, now);
    }

    c.set("session", session);
    await next();
  };
}

export function sessionFromContext(c: Context): NetworkSession {
  return c.get("session") as NetworkSession;
}
