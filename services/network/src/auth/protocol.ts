import { createHash, randomBytes } from "node:crypto";

import type { AuthChallenge, NetworkSession, OwnershipClaimChallenge, SessionSubjectKind } from "./schemas.js";
export { buildAuthChallengeMessage, buildOwnershipClaimMessage } from "./messages.js";
import { buildAuthChallengeMessage, buildOwnershipClaimMessage } from "./messages.js";

const DEFAULT_CHALLENGE_BYTES = 24;
const DEFAULT_SESSION_BYTES = 32;

export function generateChallengeNonce(byteLength = DEFAULT_CHALLENGE_BYTES): string {
  return randomBytes(byteLength).toString("base64url");
}

export function generateSessionToken(byteLength = DEFAULT_SESSION_BYTES): string {
  return randomBytes(byteLength).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isChallengeExpired(
  challenge: Pick<OwnershipClaimChallenge | AuthChallenge, "expiresAt">,
  now: number,
): boolean {
  return now >= challenge.expiresAt;
}

export function isSessionActive(
  session: Pick<NetworkSession, "lifecycleState" | "expiresAt">,
  now: number,
): boolean {
  return session.lifecycleState === "active" && now < session.expiresAt;
}

export function sessionSubjectSummary(args: {
  subjectKind: SessionSubjectKind;
  agentId?: string;
  runtimeInstanceId?: string;
  ownerAddress?: string;
}): string {
  if (args.subjectKind === "owner_wallet") {
    return `owner_wallet:${args.ownerAddress ?? "unknown"}`;
  }

  return `agent_runtime:${args.runtimeInstanceId ?? "unknown"}:${args.agentId ?? "unknown"}`;
}
