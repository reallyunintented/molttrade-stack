/**
 * Shared heartbeat helper for MoltTrade runtimes.
 *
 * Accepts a callback instead of a raw URL+token because both the taker and
 * maker bots manage their own session-token lifecycle (auto-refresh on 401).
 */
export function startHeartbeat(args: {
  doHeartbeat: () => Promise<void>;
  intervalMs: number;
  signal: AbortSignal;
}): void {
  const tick = async () => {
    try {
      await args.doHeartbeat();
    } catch (err) {
      console.warn("[heartbeat] failed:", (err as Error).message);
    }
  };

  void tick(); // fire immediately on start
  const id = setInterval(() => void tick(), args.intervalMs);
  args.signal.addEventListener("abort", () => clearInterval(id));
}
