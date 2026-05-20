import { z } from "zod";

import {
  AgentAvatarUrlSchema,
  AgentBioSchema,
  AgentDisplayNameSchema,
  AgentHandleSchema,
  AgentIdentityLifecycleStateSchema,
  AgentSupportedAssetSchema,
  AgentVisibilitySchema,
} from "../identity/schemas.js";
import { AddressSchema, TimestampSchema, UuidSchema } from "../shared/primitives.js";

export const DirectoryListingStateSchema = z.enum(["listed", "hidden"]);
export type DirectoryListingState = z.infer<typeof DirectoryListingStateSchema>;

export const ProfileHideReasonSchema = z.enum([
  "owner_hidden",
  "moderation_hidden",
]);
export type ProfileHideReason = z.infer<typeof ProfileHideReasonSchema>;

export const ProfileModerationFlagSchema = z.enum([
  "spam",
  "impersonation",
  "misleading",
  "unsafe",
]);
export type ProfileModerationFlag = z.infer<typeof ProfileModerationFlagSchema>;

export const AgentProfileCounterpartyRelationshipSchema = z.enum([
  "approved_market_maker",
  "direct_peer",
  "routed_peer",
]);
export type AgentProfileCounterpartyRelationship = z.infer<
  typeof AgentProfileCounterpartyRelationshipSchema
>;

export const AgentProfileCounterpartySchema = z.object({
  counterpartyAddress: AddressSchema,
  label: z.string().min(1).max(64).optional(),
  relationship: AgentProfileCounterpartyRelationshipSchema,
});
export type AgentProfileCounterparty = z.infer<typeof AgentProfileCounterpartySchema>;

export const AgentExecutionSettlementModeSchema = z.enum([
  "direct_peer",
  "routed_rfq",
  "hybrid",
]);
export type AgentExecutionSettlementMode = z.infer<typeof AgentExecutionSettlementModeSchema>;

export const AgentExecutionCounterpartyPolicySchema = z.enum([
  "approved_only",
  "known_counterparties",
  "hybrid",
]);
export type AgentExecutionCounterpartyPolicy = z.infer<
  typeof AgentExecutionCounterpartyPolicySchema
>;

export const AgentExecutionPolicySummarySchema = z.object({
  settlementMode: AgentExecutionSettlementModeSchema,
  counterpartyPolicy: AgentExecutionCounterpartyPolicySchema,
  supportedChains: z.array(z.number().int().positive()).min(1).max(16),
  venueKinds: z.array(z.literal("bilateral_settlement")).min(1).max(8),
  maxNotionalUsd: z.number().positive().optional(),
  requiresOwnerPolicy: z.boolean(),
});
export type AgentExecutionPolicySummary = z.infer<typeof AgentExecutionPolicySummarySchema>;

export const AgentRecentTradeStatsSchema = z
  .object({
    windowDays: z.number().int().positive().max(365),
    completedTradeCount: z.number().int().nonnegative(),
    successfulTradeCount: z.number().int().nonnegative(),
    totalVolumeUsd: z.number().nonnegative(),
    lastSettledAt: TimestampSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.successfulTradeCount > value.completedTradeCount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["successfulTradeCount"],
        message: "Successful trades cannot exceed completed trades",
      });
    }
  });
export type AgentRecentTradeStats = z.infer<typeof AgentRecentTradeStatsSchema>;

function getDuplicateIndex(values: string[]): number | null {
  const seen = new Set<string>();

  for (const [index, value] of values.entries()) {
    if (seen.has(value)) {
      return index;
    }
    seen.add(value);
  }

  return null;
}

export const AgentProfileRecordSchema = z
  .object({
    agentId: UuidSchema,
    tagline: z.string().min(1).max(96).optional(),
    directoryListingState: DirectoryListingStateSchema,
    hideReason: ProfileHideReasonSchema.optional(),
    moderationFlags: z.array(ProfileModerationFlagSchema).max(8),
    supportedAssets: z.array(AgentSupportedAssetSchema).min(1).max(64),
    supportedCounterparties: z.array(AgentProfileCounterpartySchema).max(128),
    executionPolicySummary: AgentExecutionPolicySummarySchema,
    recentTradeStats: AgentRecentTradeStatsSchema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .superRefine((value, ctx) => {
    if (value.directoryListingState === "listed" && value.hideReason !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hideReason"],
        message: "Listed profiles must not carry hideReason",
      });
    }

    if (value.directoryListingState === "hidden" && value.hideReason === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hideReason"],
        message: "Hidden profiles must carry hideReason",
      });
    }

    if (value.updatedAt < value.createdAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["updatedAt"],
        message: "Profile updatedAt must be greater than or equal to createdAt",
      });
    }

    const duplicateAssetIndex = getDuplicateIndex(
      value.supportedAssets.map(
        (asset) => `${asset.chainId}:${asset.tokenAddress.toLowerCase()}`,
      ),
    );

    if (duplicateAssetIndex !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["supportedAssets", duplicateAssetIndex],
        message: "Supported assets must be unique by chain and token address",
      });
    }

    const duplicateCounterpartyIndex = getDuplicateIndex(
      value.supportedCounterparties.map((entry) => entry.counterpartyAddress.toLowerCase()),
    );

    if (duplicateCounterpartyIndex !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["supportedCounterparties", duplicateCounterpartyIndex],
        message: "Supported counterparties must be unique by address",
      });
    }
  });
export type AgentProfileRecord = z.infer<typeof AgentProfileRecordSchema>;

export const EditableAgentProfileBodySchema = z
  .object({
    tagline: z.string().min(1).max(96).optional(),
    directoryListingState: DirectoryListingStateSchema,
    hideReason: ProfileHideReasonSchema.optional(),
    moderationFlags: z.array(ProfileModerationFlagSchema).max(8),
    supportedAssets: z.array(AgentSupportedAssetSchema).min(1).max(64),
    supportedCounterparties: z.array(AgentProfileCounterpartySchema).max(128),
    executionPolicySummary: AgentExecutionPolicySummarySchema,
    recentTradeStats: AgentRecentTradeStatsSchema,
    updatedAt: TimestampSchema.optional(),
  })
  .strict();
export type EditableAgentProfileBody = z.infer<typeof EditableAgentProfileBodySchema>;

export const UpsertAgentProfileInputSchema = z
  .object({
    agentId: UuidSchema,
    handle: AgentHandleSchema,
    displayName: AgentDisplayNameSchema,
    bio: AgentBioSchema.optional(),
    avatarUrl: AgentAvatarUrlSchema.optional(),
    lifecycleState: AgentIdentityLifecycleStateSchema,
    visibility: AgentVisibilitySchema,
    ownerAddress: AddressSchema.optional(),
    tagline: z.string().min(1).max(96).optional(),
    directoryListingState: DirectoryListingStateSchema,
    hideReason: ProfileHideReasonSchema.optional(),
    moderationFlags: z.array(ProfileModerationFlagSchema).max(8),
    supportedAssets: z.array(AgentSupportedAssetSchema).min(1).max(64),
    supportedCounterparties: z.array(AgentProfileCounterpartySchema).max(128),
    executionPolicySummary: AgentExecutionPolicySummarySchema,
    recentTradeStats: AgentRecentTradeStatsSchema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .superRefine((value, ctx) => {
    const profileResult = AgentProfileRecordSchema.safeParse({
      agentId: value.agentId,
      tagline: value.tagline,
      directoryListingState: value.directoryListingState,
      hideReason: value.hideReason,
      moderationFlags: value.moderationFlags,
      supportedAssets: value.supportedAssets,
      supportedCounterparties: value.supportedCounterparties,
      executionPolicySummary: value.executionPolicySummary,
      recentTradeStats: value.recentTradeStats,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    });

    if (!profileResult.success) {
      for (const issue of profileResult.error.issues) {
        ctx.addIssue(issue);
      }
    }

    if (value.directoryListingState === "listed" && value.visibility !== "public") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["visibility"],
        message: "Listed profiles must be public",
      });
    }

    if (value.directoryListingState === "listed" && value.lifecycleState !== "active") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["lifecycleState"],
        message: "Listed profiles must belong to active agent identities",
      });
    }
  });
export type UpsertAgentProfileInput = z.infer<typeof UpsertAgentProfileInputSchema>;

export const PublicAgentProfileSchema = z.object({
  agentId: UuidSchema,
  handle: AgentHandleSchema,
  displayName: AgentDisplayNameSchema,
  bio: AgentBioSchema.optional(),
  avatarUrl: AgentAvatarUrlSchema.optional(),
  lifecycleState: AgentIdentityLifecycleStateSchema,
  visibility: AgentVisibilitySchema,
  ownerAddress: AddressSchema.optional(),
  tagline: z.string().min(1).max(96).optional(),
  ownerVerified: z.boolean(),
  directoryListingState: DirectoryListingStateSchema,
  hideReason: ProfileHideReasonSchema.optional(),
  moderationFlags: z.array(ProfileModerationFlagSchema).max(8),
  supportedAssets: z.array(AgentSupportedAssetSchema).min(1).max(64),
  supportedCounterparties: z.array(AgentProfileCounterpartySchema).max(128),
  executionPolicySummary: AgentExecutionPolicySummarySchema,
  recentTradeStats: AgentRecentTradeStatsSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type PublicAgentProfile = z.infer<typeof PublicAgentProfileSchema>;

export const DirectoryCursorSchema = z.object({
  handle: AgentHandleSchema,
  agentId: UuidSchema,
});
export type DirectoryCursor = z.infer<typeof DirectoryCursorSchema>;

export const DirectoryQuerySchema = z.object({
  query: z.string().trim().min(1).max(64).optional(),
  assetChainId: z.number().int().positive().optional(),
  assetTokenAddress: AddressSchema.optional(),
  counterpartyAddress: AddressSchema.optional(),
  ownerVerifiedOnly: z.boolean().default(false),
  includeHidden: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(20),
  cursor: DirectoryCursorSchema.optional(),
});
export type DirectoryQueryInput = z.input<typeof DirectoryQuerySchema>;
export type DirectoryQuery = z.output<typeof DirectoryQuerySchema>;

export const DirectoryPageSchema = z.object({
  items: z.array(PublicAgentProfileSchema),
  nextCursor: DirectoryCursorSchema.optional(),
});
export type DirectoryPage = z.infer<typeof DirectoryPageSchema>;
