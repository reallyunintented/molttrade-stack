import type { Context } from "hono";

import {
  CreateListingRequestSchema,
  UpdateListingRequestSchema,
  type MarketplaceListing,
  type MarketplacePriceMode,
} from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  findMarketplaceListingById,
  insertMarketplaceListing,
  updateMarketplaceListingStatus,
  type MarketplaceListingRow,
} from "../db/repository.js";
import { parseJsonBody } from "./helpers.js";

// ---------------------------------------------------------------------------
// Row → API response mapper (shared with read routes)
// ---------------------------------------------------------------------------

function toListingResponse(row: MarketplaceListingRow): MarketplaceListing {
  return {
    id: row.id,
    ownerAddress: row.ownerAddress,
    agentAddress: row.agentAddress ?? null,
    direction: row.direction as "sell" | "buy",
    sellToken: row.sellToken,
    buyToken: row.buyToken,
    sizeMin: row.sizeMin,
    sizeMax: row.sizeMax,
    remainingQuantity: row.remainingQuantity,
    priceMode: JSON.parse(row.priceModeJson) as MarketplacePriceMode,
    note: row.note ?? null,
    visibilityScope: row.visibilityScope as MarketplaceListing["visibilityScope"],
    allowedCounterparties: row.allowedCounterparties
      ? (JSON.parse(row.allowedCounterparties) as string[])
      : null,
    settlementChain: row.settlementChain,
    maxDeadlineSeconds: row.maxDeadlineSeconds,
    status: row.status as MarketplaceListing["status"],
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/listings — create
// ---------------------------------------------------------------------------

export function createCreateListingHandler(context: RelayerContext) {
  return async (c: Context) => {
    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, CreateListingRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;
    const now = context.now();

    if (req.expiresAt <= now) {
      return c.json({ error: "expiresAt must be in the future" }, 400);
    }

    const row = insertMarketplaceListing(context.db, {
      ownerAddress: req.ownerAddress,
      direction: req.direction,
      sellToken: req.sellToken,
      buyToken: req.buyToken,
      sizeMin: req.sizeMin,
      sizeMax: req.sizeMax,
      priceMode: req.priceMode,
      note: req.note ?? null,
      visibilityScope: req.visibilityScope,
      allowedCounterparties: req.allowedCounterparties ?? null,
      settlementChain: req.settlementChain,
      maxDeadlineSeconds: req.maxDeadlineSeconds,
      expiresAt: req.expiresAt,
      createdAt: now,
    });

    return c.json(toListingResponse(row), 201);
  };
}

// ---------------------------------------------------------------------------
// PATCH /marketplace/listings/:id — update (pause/resume/cancel, edit fields)
// ---------------------------------------------------------------------------

export function createUpdateListingHandler(context: RelayerContext) {
  return async (c: Context) => {
    const id = c.req.param("id");
    if (!id) {
      return c.json({ error: "Missing listing id" }, 400);
    }

    const existing = findMarketplaceListingById(context.db, id);
    if (!existing) {
      return c.json({ error: "Listing not found" }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, UpdateListingRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;
    const now = context.now();

    // Status transition
    if (req.status) {
      try {
        updateMarketplaceListingStatus(context.db, id, req.status, now);
      } catch (error) {
        return c.json(
          { error: error instanceof Error ? error.message : "Invalid status transition" },
          409,
        );
      }
    }

    const updated = findMarketplaceListingById(context.db, id)!;
    return c.json(toListingResponse(updated));
  };
}
