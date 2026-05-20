// In-memory sliding-window rate limiter.
// Key is typically the verified agentOwner address (lowercase).
// Evicts stale entries on write; no background GC needed.

const store = new Map<string, number[]>();

export function resetRateLimitStore(): void {
  store.clear();
}

export function checkRateLimit(key: string, windowSecs: number, maxRequests: number): boolean {
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - windowSecs;
  const recent = (store.get(key) ?? []).filter((t) => t > cutoff);
  if (recent.length >= maxRequests) {
    return false;
  }
  recent.push(now);
  store.set(key, recent);
  return true;
}
