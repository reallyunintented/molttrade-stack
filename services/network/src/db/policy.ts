import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

import * as schema from "./schema.js";
import { ownerPolicies } from "./schema.js";

export type OwnerPolicyRow = typeof ownerPolicies.$inferSelect;

export function getOwnerPolicy(
  db: BetterSQLite3Database<typeof schema>,
  ownerAddress: string,
): OwnerPolicyRow | undefined {
  return db
    .select()
    .from(ownerPolicies)
    .where(eq(ownerPolicies.ownerAddress, ownerAddress.toLowerCase()))
    .get();
}

export interface FullPolicyWrite {
  mode: "full";
  ownerAddress: string;
  agentAddress: string;
  agentId?: string;
  lifecycleState: "active" | "paused" | "revoked";
  storedPolicyNonce: number;
  validUntil: number;
  allowedSellTokens: string[];
  maxSellAmountsPerToken: string[];
  totalSellBudgetsPerToken: string[];
  allowedBuyTokens: string[];
  allowedCounterparties: string[];
  txHash?: string;
  updatedAt: number;
}

export interface LifecycleOnlyWrite {
  mode: "lifecycle_only";
  ownerAddress: string;
  agentAddress?: string;
  agentId?: string;
  lifecycleState: "active" | "paused" | "revoked";
  storedPolicyNonce: number;
  txHash?: string;
  updatedAt: number;
}

export function upsertOwnerPolicy(
  db: BetterSQLite3Database<typeof schema>,
  write: FullPolicyWrite | LifecycleOnlyWrite,
): OwnerPolicyRow {
  const ownerAddressNorm = write.ownerAddress.toLowerCase();
  const existing = getOwnerPolicy(db, ownerAddressNorm);

  if (write.mode === "full") {
    const row = {
      ownerAddress: ownerAddressNorm,
      agentAddress: write.agentAddress.toLowerCase(),
      agentId: write.agentId ?? null,
      lifecycleState: write.lifecycleState,
      storedPolicyNonce: write.storedPolicyNonce,
      hasCompleteConfig: true,
      validUntil: write.validUntil,
      allowedSellTokensJson: JSON.stringify(write.allowedSellTokens.map((a) => a.toLowerCase())),
      maxSellAmountsPerTokenJson: JSON.stringify(write.maxSellAmountsPerToken),
      totalSellBudgetsPerTokenJson: JSON.stringify(write.totalSellBudgetsPerToken),
      allowedBuyTokensJson: JSON.stringify(write.allowedBuyTokens.map((a) => a.toLowerCase())),
      allowedCounterpartiesJson: JSON.stringify(write.allowedCounterparties.map((a) => a.toLowerCase())),
      txHash: write.txHash ?? null,
      updatedAt: write.updatedAt,
    };
    db.insert(ownerPolicies).values(row).onConflictDoUpdate({
      target: ownerPolicies.ownerAddress,
      set: row,
    }).run();
    return getOwnerPolicy(db, ownerAddressNorm)!;
  }

  // lifecycle_only — preserve existing config fields if a row already exists.
  const base = existing ?? {
    ownerAddress: ownerAddressNorm,
    agentAddress: (write.agentAddress ?? "0x0000000000000000000000000000000000000000").toLowerCase(),
    agentId: write.agentId ?? null,
    hasCompleteConfig: false,
    validUntil: 0,
    allowedSellTokensJson: "[]",
    maxSellAmountsPerTokenJson: "[]",
    totalSellBudgetsPerTokenJson: "[]",
    allowedBuyTokensJson: "[]",
    allowedCounterpartiesJson: "[]",
    txHash: null,
  };

  const row = {
    ...base,
    lifecycleState: write.lifecycleState,
    storedPolicyNonce: write.storedPolicyNonce,
    agentAddress: write.agentAddress ? write.agentAddress.toLowerCase() : base.agentAddress,
    agentId: write.agentId ?? base.agentId ?? null,
    txHash: write.txHash ?? null,
    updatedAt: write.updatedAt,
  };

  db.insert(ownerPolicies).values(row).onConflictDoUpdate({
    target: ownerPolicies.ownerAddress,
    set: row,
  }).run();
  return getOwnerPolicy(db, ownerAddressNorm)!;
}
