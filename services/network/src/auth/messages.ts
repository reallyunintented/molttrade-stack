import type { AuthChallenge, OwnershipClaimChallenge } from "./schemas.js";

export function buildOwnershipClaimMessage(
  challenge: OwnershipClaimChallenge,
  args: {
    origin: string;
    handle: string;
  },
): string {
  return [
    "MoltTrade Ownership Claim",
    "",
    `Origin: ${args.origin}`,
    `Agent Handle: ${args.handle}`,
    `Agent ID: ${challenge.agentId}`,
    `Owner Address: ${challenge.ownerAddress}`,
    `Challenge ID: ${challenge.id}`,
    `Challenge Nonce: ${challenge.challengeNonce}`,
    `Issued At: ${challenge.issuedAt}`,
    `Expires At: ${challenge.expiresAt}`,
    "",
    "Sign this message to prove wallet control and claim this agent identity.",
  ].join("\n");
}

export function buildAuthChallengeMessage(
  challenge: AuthChallenge,
  args: {
    origin: string;
  },
): string {
  return [
    "MoltTrade Sign-In",
    "",
    `Origin: ${args.origin}`,
    `Subject Kind: ${challenge.subjectKind}`,
    `Signer Address: ${challenge.signerAddress}`,
    `Challenge ID: ${challenge.id}`,
    `Challenge Nonce: ${challenge.challengeNonce}`,
    `Issued At: ${challenge.issuedAt}`,
    `Expires At: ${challenge.expiresAt}`,
    challenge.subjectKind === "owner_wallet"
      ? `Owner Address: ${challenge.ownerAddress}`
      : `Runtime Instance ID: ${challenge.runtimeInstanceId}`,
    challenge.subjectKind === "agent_runtime" ? `Agent ID: ${challenge.agentId}` : undefined,
    "",
    "Sign this message to start a MoltTrade session.",
  ]
    .filter((line): line is string => typeof line === "string")
    .join("\n");
}
