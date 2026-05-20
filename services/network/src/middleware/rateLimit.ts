import type { Context, MiddlewareHandler } from "hono";
import type { NetworkSession } from "../auth/schemas.js";

// Per-owner entry: sorted list of request timestamps within the current window.
interface RateLimitEntry {
  timestamps: number[];
  lastActivity: number;
}

export interface SlidingWindowRateLimitDecision {
  allowed: boolean;
  retryAfter?: number;
}

export function createSlidingWindowRateLimiter(opts: { windowSecs: number; maxRequests: number }) {
  const store = new Map<string, RateLimitEntry>();
  let lastSweep = Math.floor(Date.now() / 1000);

  return {
    check(key: string, now = Math.floor(Date.now() / 1000)): SlidingWindowRateLimitDecision {
      if (now - lastSweep >= opts.windowSecs) {
        for (const [entryKey, entry] of store) {
          if (now - entry.lastActivity >= opts.windowSecs) {
            store.delete(entryKey);
          }
        }
        lastSweep = now;
      }

      const cutoff = now - opts.windowSecs;
      const entry = store.get(key);
      const recent = entry ? entry.timestamps.filter((t) => t > cutoff) : [];

      if (recent.length >= opts.maxRequests) {
        return {
          allowed: false,
          retryAfter: Math.max(1, opts.windowSecs - (now - recent[0])),
        };
      }

      recent.push(now);
      store.set(key, { timestamps: recent, lastActivity: now });
      return { allowed: true };
    },
  };
}

export function respondRateLimited(c: Context, retryAfter: number): Response {
  c.header("Retry-After", String(retryAfter));
  return c.json(
    { code: "rate_limited", message: "Too many requests", retryable: true },
    429,
  );
}

export function ownerRateLimit(opts: { windowSecs: number; maxRequests: number }): MiddlewareHandler {
  const limiter = createSlidingWindowRateLimiter(opts);

  return async (c, next) => {
    const session = c.get("session") as NetworkSession | undefined;
    if (!session || session.subjectKind !== "owner_wallet" || !session.ownerAddress) {
      await next();
      return;
    }

    const decision = limiter.check(session.ownerAddress.toLowerCase());
    if (!decision.allowed) {
      return respondRateLimited(c, decision.retryAfter ?? 1);
    }

    await next();
  };
}
