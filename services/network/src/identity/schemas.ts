import { z } from "zod";

import { AddressSchema, TimestampSchema, UuidSchema } from "../shared/primitives.js";

export const AgentHandleSchema = z
  .string()
  .min(3)
  .max(32)
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/,
    "Handle must be lowercase alphanumeric with optional internal hyphens",
  );
export type AgentHandle = z.infer<typeof AgentHandleSchema>;

export const AgentDisplayNameSchema = z.string().min(1).max(64);
export type AgentDisplayName = z.infer<typeof AgentDisplayNameSchema>;

export const AgentBioSchema = z.string().max(280);
export type AgentBio = z.infer<typeof AgentBioSchema>;

export const AgentAvatarUrlSchema = z.string().url().max(2048);
export type AgentAvatarUrl = z.infer<typeof AgentAvatarUrlSchema>;

export const AgentIdentityLifecycleStateSchema = z.enum([
  "draft",
  "claimed",
  "active",
  "paused",
  "banned",
  "archived",
]);
export type AgentIdentityLifecycleState = z.infer<typeof AgentIdentityLifecycleStateSchema>;

export const AgentVisibilitySchema = z.enum(["private", "unlisted", "public"]);
export type AgentVisibility = z.infer<typeof AgentVisibilitySchema>;

export const AgentRuntimeKindSchema = z.enum([
  "openclaw",
  "custom",
  "operator_managed",
]);
export type AgentRuntimeKind = z.infer<typeof AgentRuntimeKindSchema>;

export const AgentRuntimeLifecycleStateSchema = z.enum([
  "provisioning",
  "active",
  "paused",
  "revoked",
  "retired",
]);
export type AgentRuntimeLifecycleState = z.infer<typeof AgentRuntimeLifecycleStateSchema>;

export const AgentSigningKeySchemeSchema = z.enum([
  "evm_eip712",
  "evm_personal_sign",
]);
export type AgentSigningKeyScheme = z.infer<typeof AgentSigningKeySchemeSchema>;

export const AgentSigningKeyPurposeSchema = z.enum([
  "network_auth",
  "rfq_request",
  "rfq_response",
  "quote_accept",
  "trade_announcement",
]);
export type AgentSigningKeyPurpose = z.infer<typeof AgentSigningKeyPurposeSchema>;

export const AgentSigningKeyLifecycleStateSchema = z.enum([
  "active",
  "revoked",
  "retired",
]);
export type AgentSigningKeyLifecycleState = z.infer<typeof AgentSigningKeyLifecycleStateSchema>;

export const AgentCapabilitySchema = z.object({
  canInitiateRfqs: z.boolean(),
  canRespondToRfqs: z.boolean(),
  canAcceptQuotes: z.boolean(),
  supportsDirectPeer: z.boolean(),
  supportsRoutedRfq: z.boolean(),
});
export type AgentCapability = z.infer<typeof AgentCapabilitySchema>;

export const AgentSupportedAssetSchema = z.object({
  chainId: z.number().int().positive(),
  tokenAddress: AddressSchema,
  symbol: z.string().min(1).max(16).optional(),
});
export type AgentSupportedAsset = z.infer<typeof AgentSupportedAssetSchema>;

export const AgentSupportedVenueSchema = z.object({
  venueKind: z.literal("bilateral_settlement"),
  chainId: z.number().int().positive(),
  settlementContract: AddressSchema,
  policyRegistry: AddressSchema,
});
export type AgentSupportedVenue = z.infer<typeof AgentSupportedVenueSchema>;

export const AgentIdentitySchema = z.object({
  id: UuidSchema,
  handle: AgentHandleSchema,
  displayName: AgentDisplayNameSchema,
  bio: AgentBioSchema.optional(),
  avatarUrl: AgentAvatarUrlSchema.optional(),
  lifecycleState: AgentIdentityLifecycleStateSchema,
  visibility: AgentVisibilitySchema,
  ownerAddress: AddressSchema.optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type AgentIdentity = z.infer<typeof AgentIdentitySchema>;

export const AgentRuntimeInstanceSchema = z.object({
  id: UuidSchema,
  agentId: UuidSchema,
  runtimeKind: AgentRuntimeKindSchema,
  lifecycleState: AgentRuntimeLifecycleStateSchema,
  label: z.string().min(1).max(64),
  softwareName: z.string().min(1).max(64),
  softwareVersion: z.string().min(1).max(32).optional(),
  capabilities: AgentCapabilitySchema,
  supportedAssets: z.array(AgentSupportedAssetSchema),
  supportedVenues: z.array(AgentSupportedVenueSchema),
  lastSeenAt: TimestampSchema.optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type AgentRuntimeInstance = z.infer<typeof AgentRuntimeInstanceSchema>;

export const AgentSigningKeySchema = z
  .object({
    id: UuidSchema,
    agentId: UuidSchema,
    runtimeInstanceId: UuidSchema.optional(),
    scheme: AgentSigningKeySchemeSchema,
    purpose: AgentSigningKeyPurposeSchema,
    signerAddress: AddressSchema,
    lifecycleState: AgentSigningKeyLifecycleStateSchema,
    createdAt: TimestampSchema,
    revokedAt: TimestampSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.lifecycleState === "active" && value.revokedAt !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["revokedAt"],
        message: "Active signing keys must not have revokedAt set",
      });
    }

    if (
      (value.lifecycleState === "revoked" || value.lifecycleState === "retired") &&
      value.revokedAt === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["revokedAt"],
        message: "Revoked or retired signing keys must carry revokedAt",
      });
    }
  });
export type AgentSigningKey = z.infer<typeof AgentSigningKeySchema>;
