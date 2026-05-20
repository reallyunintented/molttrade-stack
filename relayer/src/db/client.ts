import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import * as schema from "./schema.js";

export interface RelayerDatabase {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
}

function migrate(sqlite: Database.Database): void {
  sqlite.pragma("journal_mode = WAL");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS rfq_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chain_id INTEGER NOT NULL,
      settlement_contract TEXT NOT NULL,
      request_id TEXT NOT NULL,
      agent_owner TEXT NOT NULL,
      sell_token TEXT NOT NULL,
      sell_amount TEXT NOT NULL,
      buy_token TEXT NOT NULL,
      min_buy_amount TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      request_signature TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      state TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS rfq_requests_unique
      ON rfq_requests (settlement_contract, agent_owner, request_id);

    CREATE TABLE IF NOT EXISTS firm_quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id TEXT NOT NULL UNIQUE,
      rfq_request_id INTEGER NOT NULL,
      request_id TEXT NOT NULL,
      mm_owner TEXT NOT NULL,
      mm_signed_intent_json TEXT NOT NULL,
      buy_amount TEXT NOT NULL,
      mm_deadline INTEGER NOT NULL,
      mm_policy_nonce TEXT NOT NULL,
      mm_settlement_nonce TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      selected INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS accepted_quotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id TEXT NOT NULL UNIQUE,
      agent_signed_intent_json TEXT NOT NULL,
      agent_intent_deadline INTEGER NOT NULL,
      agent_policy_nonce TEXT NOT NULL,
      agent_settlement_nonce TEXT NOT NULL,
      accepted_at INTEGER NOT NULL,
      snapshot_active_agent TEXT,
      snapshot_policy_nonce TEXT,
      snapshot_settlement_nonce TEXT
    );

    CREATE TABLE IF NOT EXISTS tx_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'rfq',
      sender_nonce INTEGER NOT NULL,
      calldata TEXT NOT NULL,
      tx_hash TEXT NOT NULL,
      gas_limit TEXT NOT NULL,
      max_fee_per_gas TEXT NOT NULL,
      max_priority_fee_per_gas TEXT NOT NULL,
      submitted_at INTEGER,
      outcome TEXT NOT NULL DEFAULT 'pending',
      receipt_json TEXT
    );

    CREATE TABLE IF NOT EXISTS sender_nonce_state (
      sender TEXT PRIMARY KEY,
      next_nonce INTEGER NOT NULL,
      last_known_chain_pending_nonce INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS submission_jobs (
      job_id TEXT PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'rfq',
      sender TEXT NOT NULL,
      status TEXT NOT NULL,
      enqueued_at INTEGER NOT NULL,
      claimed_at INTEGER,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS submission_jobs_sender_status_idx
      ON submission_jobs (sender, status, enqueued_at);

    CREATE TABLE IF NOT EXISTS submit_worker_leases (
      sender TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL,
      acquired_at INTEGER NOT NULL,
      heartbeat_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT,
      source TEXT NOT NULL DEFAULT 'rfq',
      request_id TEXT,
      reason TEXT NOT NULL,
      detail TEXT,
      retryable INTEGER NOT NULL,
      occurred_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS pair_locks (
      pair_key TEXT PRIMARY KEY,
      agent_owner TEXT NOT NULL,
      mm_owner TEXT NOT NULL,
      acquired_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS marketplace_listings (
      id TEXT PRIMARY KEY,
      owner_address TEXT NOT NULL,
      agent_address TEXT,
      direction TEXT NOT NULL,
      sell_token TEXT NOT NULL,
      buy_token TEXT NOT NULL,
      size_min TEXT NOT NULL,
      size_max TEXT NOT NULL,
      remaining_quantity TEXT NOT NULL,
      price_mode_json TEXT NOT NULL,
      note TEXT,
      visibility_scope TEXT NOT NULL,
      allowed_counterparties TEXT,
      settlement_chain TEXT NOT NULL DEFAULT 'base',
      max_deadline_seconds INTEGER NOT NULL,
      status TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketplace_listings_owner_status_idx
      ON marketplace_listings (owner_address, status, created_at);
    CREATE INDEX IF NOT EXISTS marketplace_listings_search_idx
      ON marketplace_listings (status, visibility_scope, sell_token, buy_token);

    CREATE TABLE IF NOT EXISTS marketplace_threads (
      id TEXT PRIMARY KEY,
      listing_id TEXT,
      initiator_address TEXT NOT NULL,
      counterparty_address TEXT NOT NULL,
      status TEXT NOT NULL,
      is_take INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS marketplace_fills (
      id TEXT PRIMARY KEY,
      listing_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      take_amount TEXT NOT NULL,
      unit_price TEXT NOT NULL,
      taker_address TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketplace_fills_listing_idx
      ON marketplace_fills (listing_id, created_at);
    CREATE INDEX IF NOT EXISTS marketplace_threads_listing_idx
      ON marketplace_threads (listing_id, status, created_at);
    CREATE INDEX IF NOT EXISTS marketplace_threads_initiator_idx
      ON marketplace_threads (initiator_address, updated_at);
    CREATE INDEX IF NOT EXISTS marketplace_threads_counterparty_idx
      ON marketplace_threads (counterparty_address, updated_at);

    CREATE TABLE IF NOT EXISTS marketplace_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      from_address TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketplace_messages_thread_idx
      ON marketplace_messages (thread_id, created_at);

    CREATE TABLE IF NOT EXISTS marketplace_offers (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      from_address TEXT NOT NULL,
      sell_token TEXT NOT NULL,
      buy_token TEXT NOT NULL,
      sell_amount TEXT NOT NULL,
      min_buy_amount TEXT NOT NULL,
      deadline INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketplace_offers_thread_status_idx
      ON marketplace_offers (thread_id, status, created_at);

    CREATE TABLE IF NOT EXISTS marketplace_handoffs (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      offer_id TEXT NOT NULL,
      intent_a_json TEXT,
      intent_b_json TEXT,
      status TEXT NOT NULL,
      settlement_tx_hash TEXT,
      failure_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS marketplace_handoffs_offer_unique
      ON marketplace_handoffs (offer_id);
    CREATE INDEX IF NOT EXISTS marketplace_handoffs_thread_idx
      ON marketplace_handoffs (thread_id, status, updated_at);

    CREATE TABLE IF NOT EXISTS marketplace_heartbeats (
      address TEXT PRIMARY KEY,
      last_heartbeat_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS marketplace_reputation_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      address TEXT NOT NULL,
      event_type TEXT NOT NULL,
      thread_id TEXT,
      handoff_id TEXT,
      pair TEXT,
      trade_size TEXT,
      volume_usd TEXT,
      response_time_ms INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketplace_reputation_events_address_idx
      ON marketplace_reputation_events (address, created_at);
    CREATE INDEX IF NOT EXISTS marketplace_reputation_events_type_idx
      ON marketplace_reputation_events (address, event_type, created_at);

    CREATE TABLE IF NOT EXISTS marketplace_reputation_snapshots (
      address TEXT PRIMARY KEY,
      snapshot_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketplace_reputation_snapshots_updated_idx
      ON marketplace_reputation_snapshots (updated_at);
  `);

  // Idempotent column additions for Phase A passive order book (added 2026-04-12)
  const threadCols = (sqlite.prepare("PRAGMA table_info(marketplace_threads)").all() as { name: string }[]).map((c) => c.name);
  if (!threadCols.includes("is_take")) {
    sqlite.exec("ALTER TABLE marketplace_threads ADD COLUMN is_take INTEGER NOT NULL DEFAULT 0");
  }

  // Create marketplace_fills if it doesn't exist (in case of pre-existing DB)
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS marketplace_fills (
      id TEXT PRIMARY KEY,
      listing_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      take_amount TEXT NOT NULL,
      unit_price TEXT NOT NULL,
      taker_address TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketplace_fills_listing_idx
      ON marketplace_fills (listing_id, created_at);
  `);

  // Idempotent column additions for async quote transport (added 2026-03-22)
  const rfqCols = (sqlite.prepare("PRAGMA table_info(rfq_requests)").all() as { name: string }[]).map((c) => c.name);
  if (!rfqCols.includes("quote_id")) {
    sqlite.exec("ALTER TABLE rfq_requests ADD COLUMN quote_id TEXT");
    sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS rfq_requests_quote_id_unique ON rfq_requests (quote_id) WHERE quote_id IS NOT NULL");
  }
  if (!rfqCols.includes("target_peer")) {
    sqlite.exec("ALTER TABLE rfq_requests ADD COLUMN target_peer TEXT");
  }

  // Idempotent renames for settlement pipeline generalization (added 2026-04-01)
  // tx_attempts: quote_id → job_id, add source
  const txAttemptCols = (sqlite.prepare("PRAGMA table_info(tx_attempts)").all() as { name: string }[]).map((c) => c.name);
  if (txAttemptCols.includes("quote_id") && !txAttemptCols.includes("job_id")) {
    sqlite.exec("ALTER TABLE tx_attempts RENAME COLUMN quote_id TO job_id");
  }
  if (!txAttemptCols.includes("source") && !txAttemptCols.includes("job_id")) {
    // Fresh DB — columns already correct from CREATE TABLE
  } else if (!txAttemptCols.includes("source")) {
    sqlite.exec("ALTER TABLE tx_attempts ADD COLUMN source TEXT NOT NULL DEFAULT 'rfq'");
  }

  // submission_jobs: quote_id → job_id, add source
  const submissionJobsCols = (sqlite.prepare("PRAGMA table_info(submission_jobs)").all() as { name: string }[]).map((c) => c.name);
  if (submissionJobsCols.includes("quote_id") && !submissionJobsCols.includes("job_id")) {
    sqlite.exec("ALTER TABLE submission_jobs RENAME COLUMN quote_id TO job_id");
  }
  if (!submissionJobsCols.includes("source") && submissionJobsCols.includes("quote_id")) {
    sqlite.exec("ALTER TABLE submission_jobs ADD COLUMN source TEXT NOT NULL DEFAULT 'rfq'");
  }

  // failures: quote_id → job_id, add source
  const failuresCols = (sqlite.prepare("PRAGMA table_info(failures)").all() as { name: string }[]).map((c) => c.name);
  if (failuresCols.includes("quote_id") && !failuresCols.includes("job_id")) {
    sqlite.exec("ALTER TABLE failures RENAME COLUMN quote_id TO job_id");
  }
  if (!failuresCols.includes("source") && failuresCols.includes("quote_id")) {
    sqlite.exec("ALTER TABLE failures ADD COLUMN source TEXT NOT NULL DEFAULT 'rfq'");
  }
}

export function createDbClient(filename: string): RelayerDatabase {
  const sqlite = new Database(filename);
  migrate(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

export function closeDbClient(database: RelayerDatabase): void {
  database.sqlite.close();
}
