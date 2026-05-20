import {
  buildAuthChallengeMessage,
  buildOwnershipClaimMessage,
} from "@molttrade/network-service/src/auth/protocol.js";
import {
  AuthChallengeSchema,
  OwnershipClaimChallengeSchema,
} from "@molttrade/network-service/src/auth/schemas.js";
import type {
  AuthChallenge,
  NetworkSession,
  OwnershipClaimChallenge,
} from "@molttrade/network-service/src/auth/schemas.js";

import { JsonHttpClient, type HttpClientOptions } from "../http.js";
import type { MessageSigner } from "../signers.js";
import {
  AuthSessionResultSchema,
  type AuthSessionResult,
  ConsumeAuthChallengeRequestSchema,
  CreateOwnerWalletChallengeRequestSchema,
  CreateOwnershipClaimChallengeRequestSchema,
  CreateRuntimeChallengeRequestSchema,
  OwnershipClaimVerificationResultSchema,
  RevokeSessionResponseSchema,
  VerifyOwnershipClaimRequestSchema,
} from "./schemas.js";

export class AuthClient extends JsonHttpClient {
  constructor(options: HttpClientOptions) {
    super(options);
  }

  createOwnerWalletChallenge(args: {
    ownerAddress: `0x${string}`;
    signerAddress?: `0x${string}`;
  }): Promise<AuthChallenge> {
    return this.request({
      method: "POST",
      path: "/auth/challenges/owner-wallet",
      body: CreateOwnerWalletChallengeRequestSchema.parse(args),
      schema: AuthChallengeSchema,
      operation: "createOwnerWalletChallenge",
    });
  }

  createRuntimeChallenge(args: {
    agentId: string;
    runtimeInstanceId: string;
    signerAddress: `0x${string}`;
  }): Promise<AuthChallenge> {
    return this.request({
      method: "POST",
      path: "/auth/challenges/runtime",
      body: CreateRuntimeChallengeRequestSchema.parse(args),
      schema: AuthChallengeSchema,
      operation: "createRuntimeChallenge",
    });
  }

  consumeChallenge(args: {
    challengeId: string;
    signature: `0x${string}`;
  }): Promise<AuthSessionResult> {
    return this.request({
      method: "POST",
      path: "/auth/sessions",
      body: ConsumeAuthChallengeRequestSchema.parse(args),
      schema: AuthSessionResultSchema,
      operation: "consumeChallenge",
    });
  }

  createOwnershipClaimChallenge(args: {
    agentId: string;
    ownerAddress: `0x${string}`;
  }): Promise<OwnershipClaimChallenge> {
    return this.request({
      method: "POST",
      path: "/ownership/challenges",
      body: CreateOwnershipClaimChallengeRequestSchema.parse(args),
      schema: OwnershipClaimChallengeSchema,
      operation: "createOwnershipClaimChallenge",
    });
  }

  verifyOwnershipClaim(args: {
    challengeId: string;
    signature: `0x${string}`;
  }) {
    return this.request({
      method: "POST",
      path: "/ownership/claims",
      body: VerifyOwnershipClaimRequestSchema.parse(args),
      schema: OwnershipClaimVerificationResultSchema,
      operation: "verifyOwnershipClaim",
    });
  }

  revokeSession(sessionId: string): Promise<NetworkSession> {
    return this.request({
      method: "POST",
      path: `/auth/sessions/${sessionId}/revoke`,
      schema: RevokeSessionResponseSchema,
      operation: "revokeSession",
    });
  }

  async signInOwnerWallet(
    args: {
      ownerAddress: `0x${string}`;
      origin: string;
    },
    signer: MessageSigner,
  ): Promise<AuthSessionResult> {
    const challenge = await this.createOwnerWalletChallenge({
      ownerAddress: args.ownerAddress,
      signerAddress: signer.address,
    });
    const message = buildAuthChallengeMessage(challenge, {
      origin: args.origin,
    });
    const signature = await signer.signMessage(message);

    return this.consumeChallenge({
      challengeId: challenge.id,
      signature,
    });
  }

  async signInRuntime(
    args: {
      agentId: string;
      runtimeInstanceId: string;
      origin: string;
    },
    signer: MessageSigner,
  ): Promise<AuthSessionResult> {
    const challenge = await this.createRuntimeChallenge({
      agentId: args.agentId,
      runtimeInstanceId: args.runtimeInstanceId,
      signerAddress: signer.address,
    });
    const message = buildAuthChallengeMessage(challenge, {
      origin: args.origin,
    });
    const signature = await signer.signMessage(message);

    return this.consumeChallenge({
      challengeId: challenge.id,
      signature,
    });
  }

  async claimOwnership(
    args: {
      agentId: string;
      ownerAddress: `0x${string}`;
      origin: string;
      handle: string;
    },
    signer: MessageSigner,
  ) {
    const challenge = await this.createOwnershipClaimChallenge({
      agentId: args.agentId,
      ownerAddress: args.ownerAddress,
    });
    const message = buildOwnershipClaimMessage(challenge, {
      origin: args.origin,
      handle: args.handle,
    });
    const signature = await signer.signMessage(message);

    return this.verifyOwnershipClaim({
      challengeId: challenge.id,
      signature,
    });
  }
}
