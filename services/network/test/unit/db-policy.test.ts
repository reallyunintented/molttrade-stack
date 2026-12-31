import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { closeDbClient, createDbClient } from "../../src/db/client.js";
import { getOwnerPolicy } from "../../src/db/policy.js";

const OWNER = "0x1000000000000000000000000000000000000001";

describe("owner policy storage", () => {
  it("upgrades a database from before sell budgets without inventing a budget", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "molttrade-db-policy-"));
    const file = path.join(dir, "network.db");
    try {
      closeDbClient(createDbClient(file));
      const old = new Database(file);
      old.exec("ALTER TABLE owner_policies DROP COLUMN total_sell_budgets_per_token_json");
      old.prepare(
        `INSERT INTO owner_policies (owner_address, agent_address, lifecycle_state,
           stored_policy_nonce, has_complete_config, valid_until, allowed_sell_tokens_json,
           max_sell_amounts_per_token_json, allowed_buy_tokens_json, allowed_counterparties_json,
           updated_at)
         VALUES (?, '0xagent', 'active', 1, 1, 0, '["0xaaaa"]', '["500"]', '["0xbbbb"]', '[]', 1)`,
      ).run(OWNER);
      old.close();

      const upgraded = createDbClient(file);
      const row = getOwnerPolicy(upgraded.db, OWNER)!;
      closeDbClient(upgraded);
      expect(row.maxSellAmountsPerTokenJson).toBe('["500"]');
      expect(row.totalSellBudgetsPerTokenJson).toBe("[]");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
