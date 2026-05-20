import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const rfqRequests = sqliteTable(
  "rfq_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    chainId: integer("chain_id").notNull(),
    settlementContract: text("settlement_contract").notNull(),
    requestId: text("request_id").notNull(),
    agentOwner: text("agent_owner").notNull(),
    sellToken: text("sell_token").notNull(),
    sellAmount: text("sell_amount").notNull(),
    buyToken: text("buy_token").notNull(),
    minBuyAmount: text("min_buy_amount").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    requestSignature: text("request_signature").notNull(),
    receivedAt: integer("received_at").notNull(),
    state: text("state").notNull(),
    quoteId: text("quote_id"),      // assigned at insert; unique; used for polling + sidecar respond
    targetPeer: text("target_peer"), // lowercase mm owner address from the request path param
  },
  (table) => ({
    rfqRequestUnique: uniqueIndex("rfq_requests_unique").on(
      table.settlementContract,
      table.agentOwner,
      table.requestId,
    ),
  }),
);

export const firmQuotes = sqliteTable("firm_quotes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  quoteId: text("quote_id").notNull().unique(),
  rfqRequestId: integer("rfq_request_id").notNull(),
  requestId: text("request_id").notNull(),
  mmOwner: text("mm_owner").notNull(),
  mmSignedIntentJson: text("mm_signed_intent_json").notNull(),
  buyAmount: text("buy_amount").notNull(),
  mmDeadline: integer("mm_deadline").notNull(),
  mmPolicyNonce: text("mm_policy_nonce").notNull(),
  mmSettlementNonce: text("mm_settlement_nonce").notNull(),
  receivedAt: integer("received_at").notNull(),
  selected: integer("selected", { mode: "boolean" }).notNull().default(false),
});

export const acceptedQuotes = sqliteTable("accepted_quotes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  quoteId: text("quote_id").notNull().unique(),
  agentSignedIntentJson: text("agent_signed_intent_json").notNull(),
  agentIntentDeadline: integer("agent_intent_deadline").notNull(),
  agentPolicyNonce: text("agent_policy_nonce").notNull(),
  agentSettlementNonce: text("agent_settlement_nonce").notNull(),
  acceptedAt: integer("accepted_at").notNull(),
  snapshotActiveAgent: text("snapshot_active_agent"),
  snapshotPolicyNonce: text("snapshot_policy_nonce"),
  snapshotSettlementNonce: text("snapshot_settlement_nonce"),
});

export const txAttempts = sqliteTable("tx_attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  jobId: text("job_id").notNull(), // quoteId for rfq, handoffId for marketplace
  source: text("source").notNull().default("rfq"), // "rfq" | "marketplace"
  senderNonce: integer("sender_nonce").notNull(),
  calldata: text("calldata").notNull(),
  txHash: text("tx_hash").notNull(),
  gasLimit: text("gas_limit").notNull(), // gas units decimal string
  maxFeePerGas: text("max_fee_per_gas").notNull(),
  maxPriorityFeePerGas: text("max_priority_fee_per_gas").notNull(),
  submittedAt: integer("submitted_at"),
  outcome: text("outcome").notNull().default("pending"),
  receiptJson: text("receipt_json"),
});

export const senderNonceState = sqliteTable("sender_nonce_state", {
  sender: text("sender").primaryKey(),
  nextNonce: integer("next_nonce").notNull(),
  lastKnownChainPendingNonce: integer("last_known_chain_pending_nonce").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const submissionJobs = sqliteTable(
  "submission_jobs",
  {
    jobId: text("job_id").primaryKey(), // quoteId for rfq, handoffId for marketplace
    source: text("source").notNull().default("rfq"), // "rfq" | "marketplace"
    sender: text("sender").notNull(),
    status: text("status").notNull(),
    enqueuedAt: integer("enqueued_at").notNull(),
    claimedAt: integer("claimed_at"),
    completedAt: integer("completed_at"),
  },
  (table) => ({
    submissionJobsSenderStatusIdx: index("submission_jobs_sender_status_idx").on(
      table.sender,
      table.status,
      table.enqueuedAt,
    ),
  }),
);

export const submitWorkerLeases = sqliteTable("submit_worker_leases", {
  sender: text("sender").primaryKey(),
  workerId: text("worker_id").notNull(),
  acquiredAt: integer("acquired_at").notNull(),
  heartbeatAt: integer("heartbeat_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const pairLocks = sqliteTable("pair_locks", {
  pairKey: text("pair_key").primaryKey(),    // canonical: sort([addrA, addrB]).join(":")
  agentOwner: text("agent_owner").notNull(), // stored for orphan-detection queries
  mmOwner: text("mm_owner").notNull(),
  acquiredAt: integer("acquired_at").notNull(),
});

export const failures = sqliteTable("failures", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  jobId: text("job_id"), // quoteId for rfq, handoffId for marketplace
  source: text("source").notNull().default("rfq"), // "rfq" | "marketplace"
  requestId: text("request_id"), // kept for rfq backwards compat
  reason: text("reason").notNull(),
  detail: text("detail"),
  retryable: integer("retryable", { mode: "boolean" }).notNull(),
  occurredAt: integer("occurred_at").notNull().default(sql`(unixepoch())`),
});

export const marketplaceListings = sqliteTable(
  "marketplace_listings",
  {
    id: text("id").primaryKey(),
    ownerAddress: text("owner_address").notNull(),
    agentAddress: text("agent_address"),
    direction: text("direction").notNull(),
    sellToken: text("sell_token").notNull(),
    buyToken: text("buy_token").notNull(),
    sizeMin: text("size_min").notNull(),
    sizeMax: text("size_max").notNull(),
    remainingQuantity: text("remaining_quantity").notNull(),
    priceModeJson: text("price_mode_json").notNull(),
    note: text("note"),
    visibilityScope: text("visibility_scope").notNull(),
    allowedCounterparties: text("allowed_counterparties"),
    settlementChain: text("settlement_chain").notNull().default("base"),
    maxDeadlineSeconds: integer("max_deadline_seconds").notNull(),
    status: text("status").notNull(),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    marketplaceListingsOwnerStatusIdx: index("marketplace_listings_owner_status_idx").on(
      table.ownerAddress,
      table.status,
      table.createdAt,
    ),
    marketplaceListingsSearchIdx: index("marketplace_listings_search_idx").on(
      table.status,
      table.visibilityScope,
      table.sellToken,
      table.buyToken,
    ),
  }),
);

export const marketplaceThreads = sqliteTable(
  "marketplace_threads",
  {
    id: text("id").primaryKey(),
    listingId: text("listing_id"),
    initiatorAddress: text("initiator_address").notNull(),
    counterpartyAddress: text("counterparty_address").notNull(),
    status: text("status").notNull(),
    isTake: integer("is_take").notNull().default(0),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    marketplaceThreadsListingIdx: index("marketplace_threads_listing_idx").on(
      table.listingId,
      table.status,
      table.createdAt,
    ),
    marketplaceThreadsInitiatorIdx: index("marketplace_threads_initiator_idx").on(
      table.initiatorAddress,
      table.updatedAt,
    ),
    marketplaceThreadsCounterpartyIdx: index("marketplace_threads_counterparty_idx").on(
      table.counterpartyAddress,
      table.updatedAt,
    ),
  }),
);

export const marketplaceFills = sqliteTable(
  "marketplace_fills",
  {
    id: text("id").primaryKey(),
    listingId: text("listing_id").notNull(),
    threadId: text("thread_id").notNull(),
    takeAmount: text("take_amount").notNull(),
    unitPrice: text("unit_price").notNull(),
    takerAddress: text("taker_address").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    marketplaceFillsListingIdx: index("marketplace_fills_listing_idx").on(
      table.listingId,
      table.createdAt,
    ),
  }),
);

export const marketplaceMessages = sqliteTable(
  "marketplace_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    fromAddress: text("from_address").notNull(),
    content: text("content").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    marketplaceMessagesThreadIdx: index("marketplace_messages_thread_idx").on(
      table.threadId,
      table.createdAt,
    ),
  }),
);

export const marketplaceOffers = sqliteTable(
  "marketplace_offers",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    fromAddress: text("from_address").notNull(),
    sellToken: text("sell_token").notNull(),
    buyToken: text("buy_token").notNull(),
    sellAmount: text("sell_amount").notNull(),
    minBuyAmount: text("min_buy_amount").notNull(),
    deadline: integer("deadline").notNull(),
    expiresAt: integer("expires_at").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    marketplaceOffersThreadStatusIdx: index("marketplace_offers_thread_status_idx").on(
      table.threadId,
      table.status,
      table.createdAt,
    ),
  }),
);

export const marketplaceHandoffs = sqliteTable(
  "marketplace_handoffs",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    offerId: text("offer_id").notNull(),
    intentAJson: text("intent_a_json"),
    intentBJson: text("intent_b_json"),
    status: text("status").notNull(),
    settlementTxHash: text("settlement_tx_hash"),
    failureReason: text("failure_reason"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    marketplaceHandoffsOfferUnique: uniqueIndex("marketplace_handoffs_offer_unique").on(table.offerId),
    marketplaceHandoffsThreadIdx: index("marketplace_handoffs_thread_idx").on(
      table.threadId,
      table.status,
      table.updatedAt,
    ),
  }),
);

export const marketplaceHeartbeats = sqliteTable("marketplace_heartbeats", {
  address: text("address").primaryKey(),
  lastHeartbeatAt: integer("last_heartbeat_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const marketplaceReputationEvents = sqliteTable(
  "marketplace_reputation_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    address: text("address").notNull(),
    eventType: text("event_type").notNull(),
    threadId: text("thread_id"),
    handoffId: text("handoff_id"),
    pair: text("pair"),
    tradeSize: text("trade_size"),
    volumeUsd: text("volume_usd"),
    responseTimeMs: integer("response_time_ms"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => ({
    marketplaceReputationEventsAddressIdx: index("marketplace_reputation_events_address_idx").on(
      table.address,
      table.createdAt,
    ),
    marketplaceReputationEventsTypeIdx: index("marketplace_reputation_events_type_idx").on(
      table.address,
      table.eventType,
      table.createdAt,
    ),
  }),
);

export const marketplaceReputationSnapshots = sqliteTable(
  "marketplace_reputation_snapshots",
  {
    address: text("address").primaryKey(),
    snapshotJson: text("snapshot_json").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => ({
    marketplaceReputationSnapshotsUpdatedIdx: index("marketplace_reputation_snapshots_updated_idx").on(
      table.updatedAt,
    ),
  }),
);
