import type { Context } from "hono";

import type {
  MarketplaceListing,
  MarketplacePriceMode,
} from "../../../api/src/schemas.js";
import { ListingSearchQuerySchema } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  findMarketplaceListingById,
  searchMarketplaceListings,
  type MarketplaceListingRow,
  type MarketplaceListingSearchFilters,
} from "../db/repository.js";

// ---------------------------------------------------------------------------
// Row → API response mapper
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
// GET /marketplace/listings — search
// ---------------------------------------------------------------------------

export function createListingSearchHandler(context: RelayerContext) {
  return async (c: Context) => {
    const parsed = ListingSearchQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "Invalid query parameters" }, 400);
    }

    const q = parsed.data;
    const filters: MarketplaceListingSearchFilters = {};

    if (q.ownerAddress) filters.ownerAddress = q.ownerAddress;
    if (q.direction) filters.direction = q.direction;
    if (q.sellToken) filters.sellToken = q.sellToken;
    if (q.buyToken) filters.buyToken = q.buyToken;
    if (q.desiredSize) filters.desiredSize = q.desiredSize;
    if (q.status) {
      filters.statuses = Array.isArray(q.status) ? q.status : [q.status];
    }
    if (q.visibilityScope) {
      filters.visibilityScopes = [q.visibilityScope];
    }
    // Requester visibility filtering happens at the search level
    // (searchMarketplaceListings already filters restricted listings)

    const rows = searchMarketplaceListings(context.db, filters);

    const limit = q.limit ?? 50;
    const offset = q.offset ?? 0;
    const paged = rows.slice(offset, offset + limit);

    return c.json({
      listings: paged.map(toListingResponse),
      total: rows.length,
    });
  };
}

// ---------------------------------------------------------------------------
// GET /marketplace/listings/:id — detail
// ---------------------------------------------------------------------------

export function createListingDetailHandler(context: RelayerContext) {
  return async (c: Context) => {
    const id = c.req.param("id");
    if (!id) {
      return c.json({ error: "Missing listing id" }, 400);
    }

    const row = findMarketplaceListingById(context.db, id);
    if (!row) {
      return c.json({ error: "Listing not found" }, 404);
    }

    return c.json(toListingResponse(row));
  };
}
