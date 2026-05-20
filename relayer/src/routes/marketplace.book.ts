import type { Context } from "hono";

import type { RelayerContext } from "../context.js";
import { queryMarketplaceBook, type MarketplaceListingRow } from "../db/repository.js";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

// ---------------------------------------------------------------------------
// Row → book entry mapper
// ---------------------------------------------------------------------------

function toBookEntry(row: MarketplaceListingRow) {
  const pm = JSON.parse(row.priceModeJson) as { type: string; ratio: string };
  return {
    listingId: row.id,
    ownerAddress: row.ownerAddress,
    sellToken: row.sellToken,
    buyToken: row.buyToken,
    direction: row.direction,
    unitPrice: pm.ratio,
    remainingQuantity: row.remainingQuantity,
    sizeMin: row.sizeMin,
    maxDeadlineSeconds: row.maxDeadlineSeconds,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// GET /marketplace/book
// ---------------------------------------------------------------------------

export function createBookHandler(context: RelayerContext) {
  return (c: Context) => {
    const query = c.req.query();
    const sellToken = query.sellToken;
    const buyToken = query.buyToken;

    if (!sellToken || !buyToken || !ADDRESS_RE.test(sellToken) || !ADDRESS_RE.test(buyToken)) {
      return c.json({ error: "sellToken and buyToken query params are required and must be valid addresses" }, 400);
    }

    const { asks: askRows, bids: bidRows } = queryMarketplaceBook(context.db, {
      sellToken,
      buyToken,
    });

    // Sort asks ascending (cheapest first), bids descending (highest price first)
    const asks = askRows
      .map((r) => toBookEntry(r))
      .sort((a, b) => {
        const pa = parseFloat(a.unitPrice);
        const pb = parseFloat(b.unitPrice);
        return pa - pb;
      });

    const bids = bidRows
      .map((r) => toBookEntry(r))
      .sort((a, b) => {
        const pa = parseFloat(a.unitPrice);
        const pb = parseFloat(b.unitPrice);
        return pb - pa; // descending
      });

    return c.json({ asks, bids });
  };
}
