import { z } from "zod";

import {
  AuthChallengeSchema,
  NetworkSessionSchema,
  OwnershipClaimChallengeSchema,
  OwnershipClaimEventSchema,
} from "@molttrade/network-service/src/auth/schemas.js";
import { AddressSchema, UuidSchema } from "@molttrade/network-service/src/shared/primitives.js";

export const CreateOwnerWalletChallengeRequestSchema = z.object({
  ownerAddress: AddressSchema,
  signerAddress: AddressSchema.optional(),
});
export type CreateOwnerWalletChallengeRequest = z.infer<
  typeof CreateOwnerWalletChallengeRequestSchema
>;

export const CreateRuntimeChallengeRequestSchema = z.object({
  agentId: UuidSchema,
  runtimeInstanceId: UuidSchema,
  signerAddress: AddressSchema,
});
export type CreateRuntimeChallengeRequest = z.infer<typeof CreateRuntimeChallengeRequestSchema>;

export const ConsumeAuthChallengeRequestSchema = z.object({
  challengeId: UuidSchema,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
export type ConsumeAuthChallengeRequest = z.infer<typeof ConsumeAuthChallengeRequestSchema>;

export const AuthSessionResultSchema = z.object({
  session: NetworkSessionSchema,
  sessionToken: z.string().min(16),
});
export type AuthSessionResult = z.infer<typeof AuthSessionResultSchema>;

export const CreateOwnershipClaimChallengeRequestSchema = z.object({
  agentId: UuidSchema,
  ownerAddress: AddressSchema,
});
export type CreateOwnershipClaimChallengeRequest = z.infer<
  typeof CreateOwnershipClaimChallengeRequestSchema
>;

export const VerifyOwnershipClaimRequestSchema = z.object({
  challengeId: UuidSchema,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
export type VerifyOwnershipClaimRequest = z.infer<typeof VerifyOwnershipClaimRequestSchema>;

export const OwnershipClaimVerificationResultSchema = z.object({
  challenge: OwnershipClaimChallengeSchema,
  event: OwnershipClaimEventSchema,
});
export type OwnershipClaimVerificationResult = z.infer<
  typeof OwnershipClaimVerificationResultSchema
>;

export const RevokeSessionResponseSchema = NetworkSessionSchema;
export type RevokeSessionResponse = z.infer<typeof RevokeSessionResponseSchema>;
