import type { Context } from "hono";

import {
  CreateHandoffRequestSchema,
  SignHandoffRequestSchema,
  type MarketplaceHandoff,
} from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  findMarketplaceActiveOfferByThread,
  findMarketplaceHandoffById,
  findMarketplaceHandoffByThread,
  findMarketplaceThreadById,
  insertMarketplaceHandoff,
  updateMarketplaceHandoffIntent,
  type MarketplaceHandoffRow,
} from "../db/repository.js";
import { submitMarketplaceHandoff } from "../settlement/marketplace-bridge.js";
import { parseJsonBody } from "./helpers.js";

// ---------------------------------------------------------------------------
// Row → API response mapper
// ---------------------------------------------------------------------------

function toHandoffResponse(row: MarketplaceHandoffRow): MarketplaceHandoff {
  return {
    id: row.id,
    threadId: row.threadId,
    offerId: row.offerId,
    status: row.status as MarketplaceHandoff["status"],
    settlementTxHash: row.settlementTxHash ?? null,
    failureReason: row.failureReason ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/handoffs — create handoff from an accepted offer
// ---------------------------------------------------------------------------

export function createCreateHandoffHandler(context: RelayerContext) {
  return async (c: Context) => {
    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, CreateHandoffRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;

    const thread = findMarketplaceThreadById(context.db, req.threadId);
    if (!thread) {
      return c.json({ error: "Thread not found" }, 404);
    }

    if (thread.status !== "accepted") {
      return c.json({ error: `Thread is not accepted (status: ${thread.status})` }, 409);
    }

    const offer = findMarketplaceActiveOfferByThread(context.db, req.threadId);
    if (!offer || offer.id !== req.offerId) {
      return c.json({ error: "Offer not found or not the accepted offer" }, 404);
    }

    if (offer.status !== "accepted") {
      return c.json({ error: "Offer is not accepted" }, 409);
    }

    // Check no handoff already exists for this thread
    const existing = findMarketplaceHandoffByThread(context.db, req.threadId);
    if (existing) {
      return c.json({ error: "Handoff already exists for this thread" }, 409);
    }

    const now = context.now();
    const handoff = insertMarketplaceHandoff(context.db, {
      threadId: req.threadId,
      offerId: req.offerId,
      status: "awaiting_signatures",
      createdAt: now,
    });

    return c.json(toHandoffResponse(handoff), 201);
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/handoffs/:id/sign — submit a signed intent
// ---------------------------------------------------------------------------

export function createSignHandoffHandler(context: RelayerContext) {
  return async (c: Context) => {
    const handoffId = c.req.param("id");
    if (!handoffId) {
      return c.json({ error: "Missing handoff id" }, 400);
    }

    const handoff = findMarketplaceHandoffById(context.db, handoffId);
    if (!handoff) {
      return c.json({ error: "Handoff not found" }, 404);
    }

    // Only accept signatures while awaiting them
    if (
      handoff.status !== "awaiting_signatures" &&
      handoff.status !== "awaiting_counterparty"
    ) {
      return c.json(
        { error: `Cannot sign handoff in state: ${handoff.status}` },
        409,
      );
    }

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, SignHandoffRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;
    updateMarketplaceHandoffIntent(
      context.db,
      handoffId,
      req.side,
      JSON.stringify(req.signedIntent),
    );

    // Re-fetch to check if both sides are signed → status may be "ready"
    const updated = findMarketplaceHandoffById(context.db, handoffId)!;

    // If both intents are present and status is "ready", trigger settlement
    if (updated.status === "ready") {
      // Fire-and-forget — the bridge handles all state transitions
      void submitMarketplaceHandoff(context, handoffId).catch((err) => {
        console.error(`Marketplace handoff submission failed: ${handoffId}`, err);
      });
    }

    return c.json(toHandoffResponse(updated));
  };
}

// ---------------------------------------------------------------------------
// GET /marketplace/handoffs/:id — handoff status
// ---------------------------------------------------------------------------

export function createHandoffStatusHandler(context: RelayerContext) {
  return async (c: Context) => {
    const handoffId = c.req.param("id");
    if (!handoffId) {
      return c.json({ error: "Missing handoff id" }, 400);
    }

    const handoff = findMarketplaceHandoffById(context.db, handoffId);
    if (!handoff) {
      return c.json({ error: "Handoff not found" }, 404);
    }

    return c.json(toHandoffResponse(handoff));
  };
}
