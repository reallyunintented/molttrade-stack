import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import * as schema from "./schema.js";

export interface NetworkDatabase {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
}

function migrate(sqlite: Database.Database): void {
  sqlite.pragma("journal_mode = WAL");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS agent_identities (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      display_name TEXT NOT NULL,
      bio TEXT,
      avatar_url TEXT,
      lifecycle_state TEXT NOT NULL,
      visibility TEXT NOT NULL,
      owner_address TEXT,
      ownership_verified INTEGER NOT NULL DEFAULT 0,
      ownership_verified_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS agent_identities_handle_unique
      ON agent_identities (handle);
    CREATE INDEX IF NOT EXISTS agent_identities_verification_lookup_idx
      ON agent_identities (ownership_verified, visibility, lifecycle_state, handle, id);

    CREATE TABLE IF NOT EXISTS agent_runtime_instances (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      runtime_kind TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL,
      label TEXT NOT NULL,
      runtime_role TEXT NOT NULL DEFAULT 'taker',
      software_name TEXT NOT NULL,
      software_version TEXT,
      capabilities_json TEXT NOT NULL,
      supported_assets_json TEXT NOT NULL,
      supported_venues_json TEXT NOT NULL,
      last_seen_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS agent_runtime_instances_agent_id_label_unique
      ON agent_runtime_instances (agent_id, label);

    CREATE TABLE IF NOT EXISTS agent_signing_keys (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      runtime_instance_id TEXT,
      scheme TEXT NOT NULL,
      purpose TEXT NOT NULL,
      signer_address TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS agent_signing_keys_signer_address_unique
      ON agent_signing_keys (signer_address);

    CREATE TABLE IF NOT EXISTS ownership_claim_challenges (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      owner_address TEXT NOT NULL,
      challenge_nonce TEXT NOT NULL,
      state TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS ownership_claim_events (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      previous_owner_address TEXT,
      new_owner_address TEXT,
      claim_challenge_id TEXT,
      recorded_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_challenges (
      id TEXT PRIMARY KEY,
      subject_kind TEXT NOT NULL,
      agent_id TEXT,
      runtime_instance_id TEXT,
      owner_address TEXT,
      signer_address TEXT NOT NULL,
      challenge_kind TEXT NOT NULL,
      challenge_nonce TEXT NOT NULL,
      state TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS network_sessions (
      id TEXT PRIMARY KEY,
      subject_kind TEXT NOT NULL,
      agent_id TEXT,
      runtime_instance_id TEXT,
      owner_address TEXT,
      signer_address TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      last_seen_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS agent_profiles (
      agent_id TEXT PRIMARY KEY,
      tagline TEXT,
      owner_verified INTEGER NOT NULL,
      directory_listing_state TEXT NOT NULL,
      hide_reason TEXT,
      moderation_flags_json TEXT NOT NULL,
      supported_assets_json TEXT NOT NULL,
      supported_counterparties_json TEXT NOT NULL,
      execution_policy_summary_json TEXT NOT NULL,
      recent_trade_stats_json TEXT NOT NULL,
      searchable_text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS agent_profiles_listing_visibility_idx
      ON agent_profiles (directory_listing_state, owner_verified, updated_at, agent_id);
    CREATE INDEX IF NOT EXISTS agent_profiles_searchable_text_idx
      ON agent_profiles (searchable_text);
    CREATE INDEX IF NOT EXISTS agent_identities_directory_lookup_idx
      ON agent_identities (visibility, lifecycle_state, handle, id);

    CREATE TABLE IF NOT EXISTS trade_requests (
      id TEXT PRIMARY KEY,
      owner_address TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      route_kind TEXT NOT NULL,
      target_agent_id TEXT,
      target_owner_address TEXT,
      sell_token TEXT NOT NULL,
      buy_token TEXT NOT NULL,
      sell_amount TEXT NOT NULL,
      min_buy_amount TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      lifecycle TEXT NOT NULL,
      relayer_request_id TEXT,
      selected_quote_id TEXT,
      note TEXT,
      rejection_reason TEXT,
      failure_code TEXT,
      failure_message TEXT,
      request_snapshot_json TEXT NOT NULL,
      accepted_at INTEGER,
      submitted_at INTEGER,
      settled_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (selected_quote_id) REFERENCES trade_quotes(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS trade_requests_relayer_request_id_unique
      ON trade_requests(relayer_request_id) WHERE relayer_request_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS trade_requests_owner_updated_idx
      ON trade_requests(owner_address, updated_at DESC);
    CREATE INDEX IF NOT EXISTS trade_requests_agent_updated_idx
      ON trade_requests(agent_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS trade_requests_target_agent_idx
      ON trade_requests(target_agent_id, updated_at DESC);
  `);

  // Additive migrations — idempotent on existing databases
  const addColumnIfMissing = (stmt: string) => {
    try {
      sqlite.exec(stmt);
    } catch (err: unknown) {
      if (!(err instanceof Error) || !err.message.includes("duplicate column name")) {
        throw err;
      }
    }
  };
  addColumnIfMissing("ALTER TABLE agent_identities ADD COLUMN ownership_verified INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("ALTER TABLE agent_identities ADD COLUMN ownership_verified_at INTEGER");
  addColumnIfMissing("ALTER TABLE agent_runtime_instances ADD COLUMN runtime_role TEXT NOT NULL DEFAULT 'taker'");
  addColumnIfMissing("ALTER TABLE trade_requests ADD COLUMN relayer_quote_id TEXT");
  addColumnIfMissing("ALTER TABLE trade_requests ADD COLUMN maker_quote_sell_amount TEXT");
  addColumnIfMissing("ALTER TABLE trade_requests ADD COLUMN maker_quote_deadline_at INTEGER");
  addColumnIfMissing("ALTER TABLE trade_requests ADD COLUMN maker_quote_decision_at INTEGER");
  sqlite.exec(`CREATE INDEX IF NOT EXISTS agent_identities_verification_lookup_idx
    ON agent_identities (ownership_verified, visibility, lifecycle_state, handle, id)`);
  sqlite.exec(`
    UPDATE agent_identities
    SET
      ownership_verified = CASE
        WHEN agent_identities.ownership_verified = 1 THEN 1
        WHEN EXISTS (
          SELECT 1
          FROM ownership_claim_events AS events
          WHERE events.agent_id = agent_identities.id
            AND events.event_type = 'claimed'
            AND lower(coalesce(events.new_owner_address, '')) = lower(coalesce(agent_identities.owner_address, ''))
        ) THEN 1
        ELSE 0
      END,
      ownership_verified_at = (
        SELECT MAX(events.recorded_at)
        FROM ownership_claim_events AS events
        WHERE events.agent_id = agent_identities.id
          AND events.event_type = 'claimed'
          AND lower(coalesce(events.new_owner_address, '')) = lower(coalesce(agent_identities.owner_address, ''))
      )
  `);
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS trade_requests_relayer_quote_id_unique
    ON trade_requests(relayer_quote_id) WHERE relayer_quote_id IS NOT NULL`);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS trade_quotes (
      id TEXT PRIMARY KEY,
      trade_request_id TEXT NOT NULL,
      maker_owner_address TEXT NOT NULL,
      maker_agent_id TEXT,
      quoted_sell_amount TEXT NOT NULL,
      quoted_buy_amount TEXT NOT NULL,
      lifecycle TEXT NOT NULL,
      rfq_status_json TEXT NOT NULL,
      tx_hash TEXT,
      rejection_reason TEXT,
      failure_code TEXT,
      failure_message TEXT,
      expires_at INTEGER NOT NULL,
      accepted_at INTEGER,
      submitted_at INTEGER,
      settled_at INTEGER,
      last_updated_by_runtime_instance_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (trade_request_id) REFERENCES trade_requests(id)
    );
    CREATE INDEX IF NOT EXISTS trade_quotes_request_updated_idx
      ON trade_quotes(trade_request_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS trade_quotes_request_lifecycle_idx
      ON trade_quotes(trade_request_id, lifecycle, updated_at DESC);

    CREATE TABLE IF NOT EXISTS trade_events (
      id TEXT PRIMARY KEY,
      trade_request_id TEXT NOT NULL,
      trade_quote_id TEXT,
      actor_kind TEXT NOT NULL,
      actor_id TEXT,
      kind TEXT NOT NULL,
      requester_agent_id TEXT,
      counterparty_agent_id TEXT,
      sell_token TEXT,
      buy_token TEXT,
      sell_amount TEXT,
      buy_amount TEXT,
      failure_reason_code TEXT,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      payload_json TEXT,
      occurred_at INTEGER NOT NULL,
      FOREIGN KEY (trade_request_id) REFERENCES trade_requests(id),
      FOREIGN KEY (trade_quote_id) REFERENCES trade_quotes(id)
    );
    CREATE INDEX IF NOT EXISTS trade_events_request_occurred_idx
      ON trade_events(trade_request_id, occurred_at DESC);
  `);
  addColumnIfMissing("ALTER TABLE trade_events ADD COLUMN requester_agent_id TEXT");
  addColumnIfMissing("ALTER TABLE trade_events ADD COLUMN counterparty_agent_id TEXT");
  addColumnIfMissing("ALTER TABLE trade_events ADD COLUMN sell_token TEXT");
  addColumnIfMissing("ALTER TABLE trade_events ADD COLUMN buy_token TEXT");
  addColumnIfMissing("ALTER TABLE trade_events ADD COLUMN sell_amount TEXT");
  addColumnIfMissing("ALTER TABLE trade_events ADD COLUMN buy_amount TEXT");
  addColumnIfMissing("ALTER TABLE trade_events ADD COLUMN failure_reason_code TEXT");

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS owner_policies (
      owner_address TEXT PRIMARY KEY,
      agent_address TEXT NOT NULL,
      agent_id TEXT,
      lifecycle_state TEXT NOT NULL,
      stored_policy_nonce INTEGER NOT NULL,
      has_complete_config INTEGER NOT NULL DEFAULT 0,
      valid_until INTEGER NOT NULL,
      allowed_sell_tokens_json TEXT NOT NULL,
      max_sell_amounts_per_token_json TEXT NOT NULL DEFAULT '[]',
      total_sell_budgets_per_token_json TEXT NOT NULL DEFAULT '[]',
      allowed_buy_tokens_json TEXT NOT NULL,
      allowed_counterparties_json TEXT NOT NULL,
      tx_hash TEXT,
      updated_at INTEGER NOT NULL
    );
  `);
  addColumnIfMissing(
    "ALTER TABLE owner_policies ADD COLUMN max_sell_amounts_per_token_json TEXT NOT NULL DEFAULT '[]'",
  );
  backfillOwnerPolicySellCaps(sqlite);
  // No backfill: policies saved before budgets existed have none, and the owner has to pick one.
  addColumnIfMissing(
    "ALTER TABLE owner_policies ADD COLUMN total_sell_budgets_per_token_json TEXT NOT NULL DEFAULT '[]'",
  );

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS policy_events (
      id TEXT PRIMARY KEY,
      owner_address TEXT NOT NULL,
      agent_id TEXT,
      kind TEXT NOT NULL,
      tx_hash TEXT,
      recorded_at INTEGER NOT NULL,
      session_id TEXT
    );
    CREATE INDEX IF NOT EXISTS policy_events_owner_recorded_idx
      ON policy_events(owner_address, recorded_at DESC);
  `);

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS runtime_events (
      id TEXT PRIMARY KEY,
      owner_address TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      runtime_instance_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      signer_address TEXT,
      previous_signer_address TEXT,
      recorded_at INTEGER NOT NULL,
      session_id TEXT
    );
    CREATE INDEX IF NOT EXISTS runtime_events_owner_recorded_idx
      ON runtime_events(owner_address, recorded_at DESC);
    CREATE INDEX IF NOT EXISTS runtime_events_runtime_recorded_idx
      ON runtime_events(runtime_instance_id, recorded_at DESC);
  `);
}

function backfillOwnerPolicySellCaps(sqlite: Database.Database): void {
  const tableInfo = sqlite.prepare("PRAGMA table_info(owner_policies)").all() as Array<{
    name: string;
  }>;
  const columnNames = new Set(tableInfo.map((column) => column.name));
  if (
    !columnNames.has("max_sell_amount_per_trade") ||
    !columnNames.has("allowed_sell_tokens_json") ||
    !columnNames.has("max_sell_amounts_per_token_json")
  ) {
    return;
  }

  const rows = sqlite.prepare(
    `SELECT owner_address, max_sell_amount_per_trade, allowed_sell_tokens_json, max_sell_amounts_per_token_json
     FROM owner_policies`,
  ).all() as Array<{
    owner_address: string;
    max_sell_amount_per_trade: string;
    allowed_sell_tokens_json: string;
    max_sell_amounts_per_token_json: string;
  }>;

  const update = sqlite.prepare(
    "UPDATE owner_policies SET max_sell_amounts_per_token_json = ? WHERE owner_address = ?",
  );

  for (const row of rows) {
    let existingCaps: unknown;
    try {
      existingCaps = JSON.parse(row.max_sell_amounts_per_token_json);
    } catch {
      existingCaps = null;
    }
    if (Array.isArray(existingCaps) && existingCaps.length > 0) {
      continue;
    }

    let allowedSellTokens: unknown;
    try {
      allowedSellTokens = JSON.parse(row.allowed_sell_tokens_json);
    } catch {
      allowedSellTokens = [];
    }
    const tokenCount = Array.isArray(allowedSellTokens) ? allowedSellTokens.length : 0;
    const caps = Array.from({ length: tokenCount }, () => row.max_sell_amount_per_trade ?? "0");
    update.run(JSON.stringify(caps), row.owner_address);
  }
}

export function createDbClient(filename: string): NetworkDatabase {
  const sqlite = new Database(filename);
  migrate(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

export function closeDbClient(database: NetworkDatabase): void {
  database.sqlite.close();
}
