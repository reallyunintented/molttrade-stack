import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const agentIdentities = sqliteTable(
  "agent_identities",
  {
    id: text("id").primaryKey(),
    handle: text("handle").notNull(),
    displayName: text("display_name").notNull(),
    bio: text("bio"),
    avatarUrl: text("avatar_url"),
    lifecycleState: text("lifecycle_state").notNull(),
    visibility: text("visibility").notNull(),
    ownerAddress: text("owner_address"),
    ownershipVerified: integer("ownership_verified").notNull().default(0),
    ownershipVerifiedAt: integer("ownership_verified_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    agentIdentitiesHandleUnique: uniqueIndex("agent_identities_handle_unique").on(table.handle),
    agentIdentitiesVerificationLookupIdx: index("agent_identities_verification_lookup_idx").on(
      table.ownershipVerified,
      table.visibility,
      table.lifecycleState,
      table.handle,
      table.id,
    ),
  }),
);

export const agentRuntimeInstances = sqliteTable(
  "agent_runtime_instances",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    runtimeKind: text("runtime_kind").notNull(),
    lifecycleState: text("lifecycle_state").notNull(),
    label: text("label").notNull(),
    runtimeRole: text("runtime_role").notNull(), // "taker" | "maker" | "both"
    softwareName: text("software_name").notNull(),
    softwareVersion: text("software_version"),
    capabilitiesJson: text("capabilities_json").notNull(),
    supportedAssetsJson: text("supported_assets_json").notNull(),
    supportedVenuesJson: text("supported_venues_json").notNull(),
    lastSeenAt: integer("last_seen_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    agentRuntimeInstancesAgentIdLabelUnique: uniqueIndex(
      "agent_runtime_instances_agent_id_label_unique",
    ).on(table.agentId, table.label),
  }),
);

export const agentSigningKeys = sqliteTable(
  "agent_signing_keys",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    runtimeInstanceId: text("runtime_instance_id"),
    scheme: text("scheme").notNull(),
    purpose: text("purpose").notNull(),
    signerAddress: text("signer_address").notNull(),
    lifecycleState: text("lifecycle_state").notNull(),
    createdAt: integer("created_at").notNull(),
    revokedAt: integer("revoked_at"),
  },
  (table) => ({
    agentSigningKeysSignerAddressUnique: uniqueIndex(
      "agent_signing_keys_signer_address_unique",
    ).on(table.signerAddress),
  }),
);

export const ownershipClaimChallenges = sqliteTable("ownership_claim_challenges", {
  id: text("id").primaryKey(),
  agentId: text("agent_id").notNull(),
  ownerAddress: text("owner_address").notNull(),
  challengeNonce: text("challenge_nonce").notNull(),
  state: text("state").notNull(),
  issuedAt: integer("issued_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  consumedAt: integer("consumed_at"),
});

export const ownershipClaimEvents = sqliteTable("ownership_claim_events", {
  id: text("id").primaryKey(),
  agentId: text("agent_id").notNull(),
  eventType: text("event_type").notNull(),
  previousOwnerAddress: text("previous_owner_address"),
  newOwnerAddress: text("new_owner_address"),
  claimChallengeId: text("claim_challenge_id"),
  recordedAt: integer("recorded_at").notNull(),
});

export const authChallenges = sqliteTable("auth_challenges", {
  id: text("id").primaryKey(),
  subjectKind: text("subject_kind").notNull(),
  agentId: text("agent_id"),
  runtimeInstanceId: text("runtime_instance_id"),
  ownerAddress: text("owner_address"),
  signerAddress: text("signer_address").notNull(),
  challengeKind: text("challenge_kind").notNull(),
  challengeNonce: text("challenge_nonce").notNull(),
  state: text("state").notNull(),
  issuedAt: integer("issued_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  consumedAt: integer("consumed_at"),
});

export const networkSessions = sqliteTable("network_sessions", {
  id: text("id").primaryKey(),
  subjectKind: text("subject_kind").notNull(),
  agentId: text("agent_id"),
  runtimeInstanceId: text("runtime_instance_id"),
  ownerAddress: text("owner_address"),
  signerAddress: text("signer_address").notNull(),
  tokenHash: text("token_hash").notNull(),
  lifecycleState: text("lifecycle_state").notNull(),
  issuedAt: integer("issued_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  revokedAt: integer("revoked_at"),
  lastSeenAt: integer("last_seen_at"),
});

export const agentProfiles = sqliteTable(
  "agent_profiles",
  {
    agentId: text("agent_id").primaryKey(),
    tagline: text("tagline"),
    ownerVerified: integer("owner_verified").notNull(),
    directoryListingState: text("directory_listing_state").notNull(),
    hideReason: text("hide_reason"),
    moderationFlagsJson: text("moderation_flags_json").notNull(),
    supportedAssetsJson: text("supported_assets_json").notNull(),
    supportedCounterpartiesJson: text("supported_counterparties_json").notNull(),
    executionPolicySummaryJson: text("execution_policy_summary_json").notNull(),
    recentTradeStatsJson: text("recent_trade_stats_json").notNull(),
    searchableText: text("searchable_text").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    agentProfilesListingVisibilityIdx: index("agent_profiles_listing_visibility_idx").on(
      table.directoryListingState,
      table.ownerVerified,
      table.updatedAt,
      table.agentId,
    ),
    agentProfilesSearchableTextIdx: index("agent_profiles_searchable_text_idx").on(
      table.searchableText,
    ),
  }),
);

export const tradeRequests = sqliteTable(
  "trade_requests",
  {
    id: text("id").primaryKey(),
    ownerAddress: text("owner_address").notNull(),
    agentId: text("agent_id").notNull(),
    routeKind: text("route_kind").notNull(),
    targetAgentId: text("target_agent_id"),
    targetOwnerAddress: text("target_owner_address"),
    sellToken: text("sell_token").notNull(),
    buyToken: text("buy_token").notNull(),
    sellAmount: text("sell_amount").notNull(),
    minBuyAmount: text("min_buy_amount").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lifecycle: text("lifecycle").notNull(),
    relayerRequestId: text("relayer_request_id"),
    relayerQuoteId: text("relayer_quote_id"),
    selectedQuoteId: text("selected_quote_id"),
    makerQuoteSellAmount: text("maker_quote_sell_amount"),
    makerQuoteDeadlineAt: integer("maker_quote_deadline_at"),
    makerQuoteDecisionAt: integer("maker_quote_decision_at"),
    note: text("note"),
    rejectionReason: text("rejection_reason"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    requestSnapshotJson: text("request_snapshot_json").notNull(),
    acceptedAt: integer("accepted_at"),
    submittedAt: integer("submitted_at"),
    settledAt: integer("settled_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    tradeRequestsOwnerUpdatedIdx: index("trade_requests_owner_updated_idx").on(
      table.ownerAddress,
      table.updatedAt,
    ),
    tradeRequestsAgentUpdatedIdx: index("trade_requests_agent_updated_idx").on(
      table.agentId,
      table.updatedAt,
    ),
    tradeRequestsTargetAgentIdx: index("trade_requests_target_agent_idx").on(
      table.targetAgentId,
      table.updatedAt,
    ),
    tradeRequestsRelayerRequestIdUnique: uniqueIndex(
      "trade_requests_relayer_request_id_unique",
    ).on(table.relayerRequestId),
  }),
);

export const tradeQuotes = sqliteTable(
  "trade_quotes",
  {
    id: text("id").primaryKey(),
    tradeRequestId: text("trade_request_id").notNull(),
    makerOwnerAddress: text("maker_owner_address").notNull(),
    makerAgentId: text("maker_agent_id"),
    quotedSellAmount: text("quoted_sell_amount").notNull(),
    quotedBuyAmount: text("quoted_buy_amount").notNull(),
    lifecycle: text("lifecycle").notNull(),
    rfqStatusJson: text("rfq_status_json").notNull(),
    txHash: text("tx_hash"),
    rejectionReason: text("rejection_reason"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    expiresAt: integer("expires_at").notNull(),
    acceptedAt: integer("accepted_at"),
    submittedAt: integer("submitted_at"),
    settledAt: integer("settled_at"),
    lastUpdatedByRuntimeInstanceId: text("last_updated_by_runtime_instance_id"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    tradeQuotesRequestUpdatedIdx: index("trade_quotes_request_updated_idx").on(
      table.tradeRequestId,
      table.updatedAt,
    ),
    tradeQuotesRequestLifecycleIdx: index("trade_quotes_request_lifecycle_idx").on(
      table.tradeRequestId,
      table.lifecycle,
      table.updatedAt,
    ),
  }),
);

// Future-safe analytics contract:
// keep lifecycle events append-only and typed enough that reliability,
// counterparty history, and later aggregate read models can be derived without
// re-parsing freeform strings or reconstructing trading context from UI copy.
export const tradeEvents = sqliteTable(
  "trade_events",
  {
    id: text("id").primaryKey(),
    tradeRequestId: text("trade_request_id").notNull(),
    tradeQuoteId: text("trade_quote_id"),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id"),
    kind: text("kind").notNull(),
    requesterAgentId: text("requester_agent_id"),
    counterpartyAgentId: text("counterparty_agent_id"),
    sellToken: text("sell_token"),
    buyToken: text("buy_token"),
    sellAmount: text("sell_amount"),
    buyAmount: text("buy_amount"),
    failureReasonCode: text("failure_reason_code"),
    title: text("title").notNull(),
    detail: text("detail").notNull(),
    payloadJson: text("payload_json"),
    occurredAt: integer("occurred_at").notNull(),
  },
  (table) => ({
    tradeEventsRequestOccurredIdx: index("trade_events_request_occurred_idx").on(
      table.tradeRequestId,
      table.occurredAt,
    ),
  }),
);

export const ownerPolicies = sqliteTable("owner_policies", {
  ownerAddress: text("owner_address").primaryKey(),
  agentAddress: text("agent_address").notNull(),
  agentId: text("agent_id"),
  lifecycleState: text("lifecycle_state").notNull(), // "active" | "paused" | "revoked"
  storedPolicyNonce: integer("stored_policy_nonce").notNull(),
  hasCompleteConfig: integer("has_complete_config", { mode: "boolean" }).notNull().default(false),
  validUntil: integer("valid_until").notNull(),
  allowedSellTokensJson: text("allowed_sell_tokens_json").notNull(),
  maxSellAmountsPerTokenJson: text("max_sell_amounts_per_token_json").notNull(),
  totalSellBudgetsPerTokenJson: text("total_sell_budgets_per_token_json").notNull(),
  allowedBuyTokensJson: text("allowed_buy_tokens_json").notNull(),
  allowedCounterpartiesJson: text("allowed_counterparties_json").notNull(),
  txHash: text("tx_hash"),
  updatedAt: integer("updated_at").notNull(),
});

export const policyEvents = sqliteTable(
  "policy_events",
  {
    id: text("id").primaryKey(),
    ownerAddress: text("owner_address").notNull(),
    agentId: text("agent_id"),
    kind: text("kind").notNull(), // "set_policy" | "pause" | "unpause" | "revoke"
    txHash: text("tx_hash"),
    recordedAt: integer("recorded_at").notNull(),
    sessionId: text("session_id"),
  },
  (table) => ({
    policyEventsOwnerRecordedIdx: index("policy_events_owner_recorded_idx").on(
      table.ownerAddress,
      table.recordedAt,
    ),
  }),
);

export const runtimeEvents = sqliteTable(
  "runtime_events",
  {
    id: text("id").primaryKey(),
    ownerAddress: text("owner_address").notNull(),
    agentId: text("agent_id").notNull(),
    runtimeInstanceId: text("runtime_instance_id").notNull(),
    kind: text("kind").notNull(), // "runtime_created" | "auth_key_registered" | "auth_key_rotated" | "runtime_revoked"
    signerAddress: text("signer_address"),
    previousSignerAddress: text("previous_signer_address"),
    recordedAt: integer("recorded_at").notNull(),
    sessionId: text("session_id"),
  },
  (table) => ({
    runtimeEventsOwnerRecordedIdx: index("runtime_events_owner_recorded_idx").on(
      table.ownerAddress,
      table.recordedAt,
    ),
    runtimeEventsRuntimeRecordedIdx: index("runtime_events_runtime_recorded_idx").on(
      table.runtimeInstanceId,
      table.recordedAt,
    ),
  }),
);
