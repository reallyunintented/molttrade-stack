import type { RuntimeHealthState } from "./schemas.js";

export function projectHealth(args: {
  lifecycleState: string;
  lastSeenAt: number | null;
  now: number;
  healthySecs: number;
  staleSecs: number;
}): RuntimeHealthState {
  if (args.lifecycleState === "revoked") return "revoked";
  if (args.lastSeenAt === null) return "disconnected";
  const age = args.now - args.lastSeenAt;
  if (age <= args.healthySecs) return "healthy";
  if (age <= args.staleSecs) return "stale";
  return "disconnected";
}
