import { z } from "zod";

import {
  AddressSchema,
  HexDigestSchema,
  NonceStringSchema,
  TimestampSchema,
  UuidSchema,
} from "../shared/primitives.js";

export const ChallengeLifecycleStateSchema = z.enum([
  "pending",
  "consumed",
  "expired",
  "cancelled",
]);
export type ChallengeLifecycleState = z.infer<typeof ChallengeLifecycleStateSchema>;

export const OwnershipClaimEventTypeSchema = z.enum([
  "claimed",
  "released",
  "transferred",
]);
export type OwnershipClaimEventType = z.infer<typeof OwnershipClaimEventTypeSchema>;

export const AuthChallengeKindSchema = z.enum([
  "human_wallet_sign_in",
  "agent_signer_sign_in",
]);
export type AuthChallengeKind = z.infer<typeof AuthChallengeKindSchema>;

export const SessionSubjectKindSchema = z.enum([
  "owner_wallet",
  "agent_runtime",
]);
export type SessionSubjectKind = z.infer<typeof SessionSubjectKindSchema>;

export const SessionLifecycleStateSchema = z.enum([
  "active",
  "revoked",
  "expired",
]);
export type SessionLifecycleState = z.infer<typeof SessionLifecycleStateSchema>;

export const OwnershipClaimChallengeSchema = z
  .object({
    id: UuidSchema,
    agentId: UuidSchema,
    ownerAddress: AddressSchema,
    challengeNonce: NonceStringSchema,
    state: ChallengeLifecycleStateSchema,
    issuedAt: TimestampSchema,
    expiresAt: TimestampSchema,
    consumedAt: TimestampSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.expiresAt <= value.issuedAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "Ownership claim challenge must expire after issuance",
      });
    }

    if (value.state === "consumed" && value.consumedAt === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["consumedAt"],
        message: "Consumed challenges must carry consumedAt",
      });
    }

    if (value.state !== "consumed" && value.consumedAt !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["consumedAt"],
        message: "Only consumed challenges may carry consumedAt",
      });
    }
  });
export type OwnershipClaimChallenge = z.infer<typeof OwnershipClaimChallengeSchema>;

export const OwnershipClaimEventSchema = z
  .object({
    id: UuidSchema,
    agentId: UuidSchema,
    eventType: OwnershipClaimEventTypeSchema,
    previousOwnerAddress: AddressSchema.optional(),
    newOwnerAddress: AddressSchema.optional(),
    claimChallengeId: UuidSchema.optional(),
    recordedAt: TimestampSchema,
  })
  .superRefine((value, ctx) => {
    if (value.eventType === "claimed") {
      if (!value.newOwnerAddress) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["newOwnerAddress"],
          message: "Claimed events must include newOwnerAddress",
        });
      }
      if (!value.claimChallengeId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["claimChallengeId"],
          message: "Claimed events must reference claimChallengeId",
        });
      }
    }

    if (value.eventType === "released" && !value.previousOwnerAddress) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["previousOwnerAddress"],
        message: "Released events must include previousOwnerAddress",
      });
    }

    if (value.eventType === "transferred") {
      if (!value.previousOwnerAddress) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["previousOwnerAddress"],
          message: "Transferred events must include previousOwnerAddress",
        });
      }
      if (!value.newOwnerAddress) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["newOwnerAddress"],
          message: "Transferred events must include newOwnerAddress",
        });
      }
    }
  });
export type OwnershipClaimEvent = z.infer<typeof OwnershipClaimEventSchema>;

export const AuthChallengeSchema = z
  .object({
    id: UuidSchema,
    subjectKind: SessionSubjectKindSchema,
    agentId: UuidSchema.optional(),
    runtimeInstanceId: UuidSchema.optional(),
    ownerAddress: AddressSchema.optional(),
    signerAddress: AddressSchema,
    challengeKind: AuthChallengeKindSchema,
    challengeNonce: NonceStringSchema,
    state: ChallengeLifecycleStateSchema,
    issuedAt: TimestampSchema,
    expiresAt: TimestampSchema,
    consumedAt: TimestampSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.expiresAt <= value.issuedAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "Auth challenge must expire after issuance",
      });
    }

    if (value.state === "consumed" && value.consumedAt === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["consumedAt"],
        message: "Consumed auth challenges must carry consumedAt",
      });
    }

    if (value.state !== "consumed" && value.consumedAt !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["consumedAt"],
        message: "Only consumed auth challenges may carry consumedAt",
      });
    }

    if (value.subjectKind === "owner_wallet") {
      if (!value.ownerAddress) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["ownerAddress"],
          message: "Owner wallet auth challenges must include ownerAddress",
        });
      }
      if (value.challengeKind !== "human_wallet_sign_in") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["challengeKind"],
          message: "Owner wallet auth challenges must use human_wallet_sign_in",
        });
      }
    }

    if (value.subjectKind === "agent_runtime") {
      if (!value.runtimeInstanceId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["runtimeInstanceId"],
          message: "Agent runtime auth challenges must include runtimeInstanceId",
        });
      }
      if (!value.agentId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["agentId"],
          message: "Agent runtime auth challenges must include agentId",
        });
      }
      if (value.challengeKind !== "agent_signer_sign_in") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["challengeKind"],
          message: "Agent runtime auth challenges must use agent_signer_sign_in",
        });
      }
    }
  });
export type AuthChallenge = z.infer<typeof AuthChallengeSchema>;

export const NetworkSessionSchema = z
  .object({
    id: UuidSchema,
    subjectKind: SessionSubjectKindSchema,
    agentId: UuidSchema.optional(),
    runtimeInstanceId: UuidSchema.optional(),
    ownerAddress: AddressSchema.optional(),
    signerAddress: AddressSchema,
    tokenHash: HexDigestSchema,
    lifecycleState: SessionLifecycleStateSchema,
    issuedAt: TimestampSchema,
    expiresAt: TimestampSchema,
    revokedAt: TimestampSchema.optional(),
    lastSeenAt: TimestampSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.expiresAt <= value.issuedAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "Sessions must expire after issuance",
      });
    }

    if (value.subjectKind === "owner_wallet" && !value.ownerAddress) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ownerAddress"],
        message: "Owner wallet sessions must include ownerAddress",
      });
    }

    if (value.subjectKind === "agent_runtime") {
      if (!value.runtimeInstanceId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["runtimeInstanceId"],
          message: "Agent runtime sessions must include runtimeInstanceId",
        });
      }
      if (!value.agentId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["agentId"],
          message: "Agent runtime sessions must include agentId",
        });
      }
    }

    if (value.lifecycleState === "active" && value.revokedAt !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["revokedAt"],
        message: "Active sessions must not have revokedAt set",
      });
    }

    if (value.lifecycleState === "revoked" && value.revokedAt === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["revokedAt"],
        message: "Revoked sessions must include revokedAt",
      });
    }
  });
export type NetworkSession = z.infer<typeof NetworkSessionSchema>;
