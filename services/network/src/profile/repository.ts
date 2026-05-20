import type { NetworkDatabase } from "../db/client.js";
import { getAgentIdentityById } from "../db/identity.js";

import {
  DirectoryPageSchema,
  DirectoryQuerySchema,
  PublicAgentProfileSchema,
  UpsertAgentProfileInputSchema,
  type DirectoryPage,
  type DirectoryQueryInput,
  type PublicAgentProfile,
  type UpsertAgentProfileInput,
} from "./schemas.js";

export interface RuntimeDirectoryProfileQueryInput {
  assetChainId?: number;
  assetTokenAddress?: string;
  venueKind?: "bilateral_settlement";
  ownerVerifiedOnly?: boolean;
  limit: number;
  cursor?: {
    handle: string;
    agentId: string;
  };
}

interface JoinedProfileRow {
  agentId: string;
  handle: string;
  displayName: string;
  bio: string | null;
  avatarUrl: string | null;
  lifecycleState: string;
  visibility: string;
  ownerAddress: string | null;
  tagline: string | null;
  ownerVerified: number;
  directoryListingState: string;
  hideReason: string | null;
  moderationFlagsJson: string;
  supportedAssetsJson: string;
  supportedCounterpartiesJson: string;
  executionPolicySummaryJson: string;
  recentTradeStatsJson: string;
  createdAt: number;
  updatedAt: number;
}

function buildSearchableText(profile: UpsertAgentProfileInput): string {
  return [
    profile.handle,
    profile.displayName,
    profile.bio,
    profile.tagline,
    ...profile.supportedAssets.map((asset) => asset.symbol),
    ...profile.supportedCounterparties.map((counterparty) => counterparty.label),
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join(" ")
    .toLowerCase();
}

function mapRowToPublicAgentProfile(row: JoinedProfileRow): PublicAgentProfile {
  return PublicAgentProfileSchema.parse({
    agentId: row.agentId,
    handle: row.handle,
    displayName: row.displayName,
    bio: row.bio ?? undefined,
    avatarUrl: row.avatarUrl ?? undefined,
    lifecycleState: row.lifecycleState,
    visibility: row.visibility,
    ownerAddress: row.ownerAddress ?? undefined,
    tagline: row.tagline ?? undefined,
    ownerVerified: row.ownerVerified === 1,
    directoryListingState: row.directoryListingState,
    hideReason: row.hideReason ?? undefined,
    moderationFlags: JSON.parse(row.moderationFlagsJson),
    supportedAssets: JSON.parse(row.supportedAssetsJson),
    supportedCounterparties: JSON.parse(row.supportedCounterpartiesJson),
    executionPolicySummary: JSON.parse(row.executionPolicySummaryJson),
    recentTradeStats: JSON.parse(row.recentTradeStatsJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

function getAgentProfileByAgentIdInternal(
  database: NetworkDatabase,
  agentId: string,
): PublicAgentProfile | null {
  const row = database.sqlite
    .prepare(
      `
        SELECT
          i.id AS agentId,
          i.handle AS handle,
          i.display_name AS displayName,
          i.bio AS bio,
          i.avatar_url AS avatarUrl,
          i.lifecycle_state AS lifecycleState,
          i.visibility AS visibility,
          i.owner_address AS ownerAddress,
          p.tagline AS tagline,
          i.ownership_verified AS ownerVerified,
          p.directory_listing_state AS directoryListingState,
          p.hide_reason AS hideReason,
          p.moderation_flags_json AS moderationFlagsJson,
          p.supported_assets_json AS supportedAssetsJson,
          p.supported_counterparties_json AS supportedCounterpartiesJson,
          p.execution_policy_summary_json AS executionPolicySummaryJson,
          p.recent_trade_stats_json AS recentTradeStatsJson,
          i.created_at AS createdAt,
          p.updated_at AS updatedAt
        FROM agent_profiles p
        JOIN agent_identities i ON i.id = p.agent_id
        WHERE i.id = ?
      `,
    )
    .get(agentId) as JoinedProfileRow | undefined;

  return row ? mapRowToPublicAgentProfile(row) : null;
}

export function getAgentProfileByAgentId(
  database: NetworkDatabase,
  agentId: string,
): PublicAgentProfile | null {
  return getAgentProfileByAgentIdInternal(database, agentId);
}

export function upsertAgentProfile(
  database: NetworkDatabase,
  input: UpsertAgentProfileInput,
): PublicAgentProfile {
  const profile = UpsertAgentProfileInputSchema.parse(input);
  const searchableText = buildSearchableText(profile);
  const existingIdentity = getAgentIdentityById(database.db, profile.agentId);

  const transaction = database.sqlite.transaction((value: UpsertAgentProfileInput) => {
    database.sqlite
      .prepare(
        `
          INSERT INTO agent_identities (
            id,
            handle,
            display_name,
            bio,
            avatar_url,
            lifecycle_state,
            visibility,
            owner_address,
            ownership_verified,
            ownership_verified_at,
            created_at,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            handle = excluded.handle,
            display_name = excluded.display_name,
            bio = excluded.bio,
            avatar_url = excluded.avatar_url,
            lifecycle_state = excluded.lifecycle_state,
            visibility = excluded.visibility,
            owner_address = excluded.owner_address,
            updated_at = excluded.updated_at
        `,
      )
      .run(
        value.agentId,
        value.handle,
        value.displayName,
        value.bio ?? null,
        value.avatarUrl ?? null,
        value.lifecycleState,
        value.visibility,
        value.ownerAddress ?? null,
        existingIdentity?.ownershipVerified ?? 0,
        existingIdentity?.ownershipVerifiedAt ?? null,
        value.createdAt,
        value.updatedAt,
      );

    database.sqlite
      .prepare(
        `
          INSERT INTO agent_profiles (
            agent_id,
            tagline,
            owner_verified,
            directory_listing_state,
            hide_reason,
            moderation_flags_json,
            supported_assets_json,
            supported_counterparties_json,
            execution_policy_summary_json,
            recent_trade_stats_json,
            searchable_text,
            created_at,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(agent_id) DO UPDATE SET
            tagline = excluded.tagline,
            owner_verified = excluded.owner_verified,
            directory_listing_state = excluded.directory_listing_state,
            hide_reason = excluded.hide_reason,
            moderation_flags_json = excluded.moderation_flags_json,
            supported_assets_json = excluded.supported_assets_json,
            supported_counterparties_json = excluded.supported_counterparties_json,
            execution_policy_summary_json = excluded.execution_policy_summary_json,
            recent_trade_stats_json = excluded.recent_trade_stats_json,
            searchable_text = excluded.searchable_text,
            updated_at = excluded.updated_at
        `,
      )
      .run(
        value.agentId,
        value.tagline ?? null,
        0,
        value.directoryListingState,
        value.hideReason ?? null,
        JSON.stringify(value.moderationFlags),
        JSON.stringify(value.supportedAssets),
        JSON.stringify(value.supportedCounterparties),
        JSON.stringify(value.executionPolicySummary),
        JSON.stringify(value.recentTradeStats),
        searchableText,
        value.createdAt,
        value.updatedAt,
      );
  });

  transaction(profile);

  const stored = getAgentProfileByAgentIdInternal(database, profile.agentId);

  if (!stored) {
    throw new Error(`Agent profile missing after upsert: ${profile.agentId}`);
  }

  return stored;
}

export function getAgentProfileByHandle(
  database: NetworkDatabase,
  handle: string,
  args?: {
    includeHidden?: boolean;
  },
): PublicAgentProfile | null {
  const includeHidden = args?.includeHidden ?? false;

  const row = database.sqlite
    .prepare(
      `
        SELECT
          i.id AS agentId,
          i.handle AS handle,
          i.display_name AS displayName,
          i.bio AS bio,
          i.avatar_url AS avatarUrl,
          i.lifecycle_state AS lifecycleState,
          i.visibility AS visibility,
          i.owner_address AS ownerAddress,
          p.tagline AS tagline,
          i.ownership_verified AS ownerVerified,
          p.directory_listing_state AS directoryListingState,
          p.hide_reason AS hideReason,
          p.moderation_flags_json AS moderationFlagsJson,
          p.supported_assets_json AS supportedAssetsJson,
          p.supported_counterparties_json AS supportedCounterpartiesJson,
          p.execution_policy_summary_json AS executionPolicySummaryJson,
          p.recent_trade_stats_json AS recentTradeStatsJson,
          i.created_at AS createdAt,
          p.updated_at AS updatedAt
        FROM agent_profiles p
        JOIN agent_identities i ON i.id = p.agent_id
        WHERE i.handle = ?
          AND (? = 1 OR (
            i.lifecycle_state = 'active'
            AND i.visibility = 'public'
            AND p.directory_listing_state = 'listed'
          ))
      `,
    )
    .get(handle, includeHidden ? 1 : 0) as JoinedProfileRow | undefined;

  return row ? mapRowToPublicAgentProfile(row) : null;
}

export function deleteAgentProfile(database: NetworkDatabase, agentId: string): boolean {
  const result = database.sqlite
    .prepare("DELETE FROM agent_profiles WHERE agent_id = ?")
    .run(agentId);

  return result.changes > 0;
}

export function listDirectoryProfiles(
  database: NetworkDatabase,
  input: DirectoryQueryInput,
): DirectoryPage {
  const query = DirectoryQuerySchema.parse(input);
  const conditions: string[] = [];
  const params: Array<number | string> = [];

  if (!query.includeHidden) {
    conditions.push("i.lifecycle_state = 'active'");
    conditions.push("i.visibility = 'public'");
    conditions.push("p.directory_listing_state = 'listed'");
  }

  if (query.ownerVerifiedOnly) {
    conditions.push("i.ownership_verified = 1");
  }

  if (query.query) {
    conditions.push("p.searchable_text LIKE ?");
    params.push(`%${query.query.toLowerCase()}%`);
  }

  if (query.assetChainId !== undefined || query.assetTokenAddress !== undefined) {
    const assetConditions: string[] = [];

    if (query.assetChainId !== undefined) {
      assetConditions.push("json_extract(asset.value, '$.chainId') = ?");
      params.push(query.assetChainId);
    }

    if (query.assetTokenAddress !== undefined) {
      assetConditions.push("lower(json_extract(asset.value, '$.tokenAddress')) = lower(?)");
      params.push(query.assetTokenAddress);
    }

    conditions.push(
      `EXISTS (
        SELECT 1
        FROM json_each(p.supported_assets_json) AS asset
        WHERE ${assetConditions.join(" AND ")}
      )`,
    );
  }

  if (query.counterpartyAddress !== undefined) {
    conditions.push(
      `EXISTS (
        SELECT 1
        FROM json_each(p.supported_counterparties_json) AS counterparty
        WHERE lower(json_extract(counterparty.value, '$.counterpartyAddress')) = lower(?)
      )`,
    );
    params.push(query.counterpartyAddress);
  }

  if (query.cursor) {
    conditions.push("(i.handle > ? OR (i.handle = ? AND i.id > ?))");
    params.push(query.cursor.handle, query.cursor.handle, query.cursor.agentId);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = database.sqlite
    .prepare(
      `
        SELECT
          i.id AS agentId,
          i.handle AS handle,
          i.display_name AS displayName,
          i.bio AS bio,
          i.avatar_url AS avatarUrl,
          i.lifecycle_state AS lifecycleState,
          i.visibility AS visibility,
          i.owner_address AS ownerAddress,
          p.tagline AS tagline,
          i.ownership_verified AS ownerVerified,
          p.directory_listing_state AS directoryListingState,
          p.hide_reason AS hideReason,
          p.moderation_flags_json AS moderationFlagsJson,
          p.supported_assets_json AS supportedAssetsJson,
          p.supported_counterparties_json AS supportedCounterpartiesJson,
          p.execution_policy_summary_json AS executionPolicySummaryJson,
          p.recent_trade_stats_json AS recentTradeStatsJson,
          i.created_at AS createdAt,
          p.updated_at AS updatedAt
        FROM agent_profiles p
        JOIN agent_identities i ON i.id = p.agent_id
        ${whereClause}
        ORDER BY i.handle ASC, i.id ASC
        LIMIT ?
      `,
    )
    .all(...params, query.limit + 1) as JoinedProfileRow[];

  const pageRows = rows.slice(0, query.limit);
  const items = pageRows.map(mapRowToPublicAgentProfile);
  const next = rows.length > query.limit ? pageRows[pageRows.length - 1] : undefined;

  return DirectoryPageSchema.parse({
    items,
    nextCursor: next
      ? {
          handle: next.handle,
          agentId: next.agentId,
        }
      : undefined,
  });
}

export function listAgentProfilesByOwner(
  database: NetworkDatabase,
  ownerAddress: string,
): PublicAgentProfile[] {
  const rows = database.sqlite
    .prepare(
      `
        SELECT
          i.id AS agentId,
          i.handle AS handle,
          i.display_name AS displayName,
          i.bio AS bio,
          i.avatar_url AS avatarUrl,
          i.lifecycle_state AS lifecycleState,
          i.visibility AS visibility,
          i.owner_address AS ownerAddress,
          p.tagline AS tagline,
          i.ownership_verified AS ownerVerified,
          p.directory_listing_state AS directoryListingState,
          p.hide_reason AS hideReason,
          p.moderation_flags_json AS moderationFlagsJson,
          p.supported_assets_json AS supportedAssetsJson,
          p.supported_counterparties_json AS supportedCounterpartiesJson,
          p.execution_policy_summary_json AS executionPolicySummaryJson,
          p.recent_trade_stats_json AS recentTradeStatsJson,
          i.created_at AS createdAt,
          p.updated_at AS updatedAt
        FROM agent_profiles p
        JOIN agent_identities i ON i.id = p.agent_id
        WHERE lower(i.owner_address) = lower(?)
        ORDER BY p.updated_at DESC, i.id ASC
      `,
    )
    .all(ownerAddress) as JoinedProfileRow[];

  return rows.map(mapRowToPublicAgentProfile);
}

export function listRuntimeDirectoryProfiles(
  database: NetworkDatabase,
  query: RuntimeDirectoryProfileQueryInput,
): DirectoryPage {
  const conditions: string[] = [
    "i.lifecycle_state = 'active'",
    "i.visibility = 'public'",
    "p.directory_listing_state = 'listed'",
  ];
  const params: Array<number | string> = [];

  if (query.ownerVerifiedOnly) {
    conditions.push("i.ownership_verified = 1");
  }

  if (query.assetChainId !== undefined || query.assetTokenAddress !== undefined) {
    const assetConditions: string[] = [];

    if (query.assetChainId !== undefined) {
      assetConditions.push("json_extract(asset.value, '$.chainId') = ?");
      params.push(query.assetChainId);
    }

    if (query.assetTokenAddress !== undefined) {
      assetConditions.push("lower(json_extract(asset.value, '$.tokenAddress')) = lower(?)");
      params.push(query.assetTokenAddress);
    }

    conditions.push(
      `EXISTS (
        SELECT 1
        FROM json_each(p.supported_assets_json) AS asset
        WHERE ${assetConditions.join(" AND ")}
      )`,
    );
  }

  if (query.venueKind !== undefined) {
    conditions.push(
      `EXISTS (
        SELECT 1
        FROM json_each(json_extract(p.execution_policy_summary_json, '$.venueKinds')) AS venue
        WHERE venue.value = ?
      )`,
    );
    params.push(query.venueKind);
  }

  if (query.cursor) {
    conditions.push("(i.handle > ? OR (i.handle = ? AND i.id > ?))");
    params.push(query.cursor.handle, query.cursor.handle, query.cursor.agentId);
  }

  const whereClause = `WHERE ${conditions.join(" AND ")}`;
  const rows = database.sqlite
    .prepare(
      `
        SELECT
          i.id AS agentId,
          i.handle AS handle,
          i.display_name AS displayName,
          i.bio AS bio,
          i.avatar_url AS avatarUrl,
          i.lifecycle_state AS lifecycleState,
          i.visibility AS visibility,
          i.owner_address AS ownerAddress,
          p.tagline AS tagline,
          i.ownership_verified AS ownerVerified,
          p.directory_listing_state AS directoryListingState,
          p.hide_reason AS hideReason,
          p.moderation_flags_json AS moderationFlagsJson,
          p.supported_assets_json AS supportedAssetsJson,
          p.supported_counterparties_json AS supportedCounterpartiesJson,
          p.execution_policy_summary_json AS executionPolicySummaryJson,
          p.recent_trade_stats_json AS recentTradeStatsJson,
          i.created_at AS createdAt,
          p.updated_at AS updatedAt
        FROM agent_profiles p
        JOIN agent_identities i ON i.id = p.agent_id
        ${whereClause}
        ORDER BY i.handle ASC, i.id ASC
        LIMIT ?
      `,
    )
    .all(...params, query.limit + 1) as JoinedProfileRow[];

  const pageRows = rows.slice(0, query.limit);
  const items = pageRows.map(mapRowToPublicAgentProfile);
  const next = rows.length > query.limit ? pageRows[pageRows.length - 1] : undefined;

  return DirectoryPageSchema.parse({
    items,
    nextCursor: next
      ? {
          handle: next.handle,
          agentId: next.agentId,
        }
      : undefined,
  });
}

export function getRuntimeDirectoryProfileByAgentId(
  database: NetworkDatabase,
  agentId: string,
): PublicAgentProfile | null {
  const row = database.sqlite
    .prepare(
      `
        SELECT
          i.id AS agentId,
          i.handle AS handle,
          i.display_name AS displayName,
          i.bio AS bio,
          i.avatar_url AS avatarUrl,
          i.lifecycle_state AS lifecycleState,
          i.visibility AS visibility,
          i.owner_address AS ownerAddress,
          p.tagline AS tagline,
          i.ownership_verified AS ownerVerified,
          p.directory_listing_state AS directoryListingState,
          p.hide_reason AS hideReason,
          p.moderation_flags_json AS moderationFlagsJson,
          p.supported_assets_json AS supportedAssetsJson,
          p.supported_counterparties_json AS supportedCounterpartiesJson,
          p.execution_policy_summary_json AS executionPolicySummaryJson,
          p.recent_trade_stats_json AS recentTradeStatsJson,
          i.created_at AS createdAt,
          p.updated_at AS updatedAt
        FROM agent_profiles p
        JOIN agent_identities i ON i.id = p.agent_id
        WHERE i.id = ?
          AND i.lifecycle_state = 'active'
          AND i.visibility = 'public'
          AND p.directory_listing_state = 'listed'
      `,
    )
    .get(agentId) as JoinedProfileRow | undefined;

  return row ? mapRowToPublicAgentProfile(row) : null;
}
