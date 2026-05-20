import type { Context } from "hono";
import { z } from "zod";

import type { MarketplaceReputation } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  getMarketplaceReputationSnapshot,
  type MarketplaceReputationSnapshotData,
} from "../db/repository.js";

const AddressParam = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

// ---------------------------------------------------------------------------
// Snapshot → API response mapper
// ---------------------------------------------------------------------------

function toReputationResponse(snap: MarketplaceReputationSnapshotData): MarketplaceReputation {
  return {
    address: snap.address,
    settledTrades: snap.settledTrades,
    attemptedSettlements: snap.attemptedSettlements,
    settlementSuccessRate: snap.settlementSuccessRate,
    cancellationRate: snap.cancellationRate,
    responseRate: snap.responseRate,
    medianFirstResponseMs: snap.medianFirstResponseMs,
    lastActiveAt: snap.lastActiveAt,
    settledVolumeUsd: snap.settledVolumeUsd,
    typicalSizeBand: snap.typicalSizeBand,
    activePairs: snap.activePairs,
    memberSince: snap.memberSince,
    updatedAt: snap.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// GET /marketplace/reputation/:address
// ---------------------------------------------------------------------------

export function createReputationHandler(context: RelayerContext) {
  return async (c: Context) => {
    const address = c.req.param("address");
    if (!address || !AddressParam.safeParse(address).success) {
      return c.json({ error: "Invalid address" }, 400);
    }

    const snap = getMarketplaceReputationSnapshot(context.db, address);
    if (!snap) {
      // Return a zero-state reputation for unknown addresses
      return c.json({
        address: address.toLowerCase(),
        settledTrades: 0,
        attemptedSettlements: 0,
        settlementSuccessRate: 0,
        cancellationRate: 0,
        responseRate: 0,
        medianFirstResponseMs: null,
        lastActiveAt: null,
        settledVolumeUsd: "0",
        typicalSizeBand: null,
        activePairs: [],
        memberSince: null,
        updatedAt: context.now(),
      } satisfies MarketplaceReputation);
    }

    return c.json(toReputationResponse(snap));
  };
}
