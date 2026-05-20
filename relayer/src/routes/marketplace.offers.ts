import type { Context } from "hono";

import {
  IssueOfferRequestSchema,
  type MarketplaceOffer,
} from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  findMarketplaceThreadById,
  insertMarketplaceOffer,
  supersedeMarketplaceOffer,
  findMarketplaceActiveOfferByThread,
  updateMarketplaceOfferStatus,
  updateMarketplaceThreadStatus,
  recordMarketplaceThreadResponded,
  type MarketplaceOfferRow,
} from "../db/repository.js";
import { sameAddress } from "../utils.js";
import { parseJsonBody } from "./helpers.js";

// ---------------------------------------------------------------------------
// Row → API response mapper
// ---------------------------------------------------------------------------

function toOfferResponse(row: MarketplaceOfferRow): MarketplaceOffer {
  return {
    id: row.id,
    threadId: row.threadId,
    fromAddress: row.fromAddress,
    sellToken: row.sellToken,
    buyToken: row.buyToken,
    sellAmount: row.sellAmount,
    minBuyAmount: row.minBuyAmount,
    deadline: row.deadline,
    expiresAt: row.expiresAt,
    status: row.status as MarketplaceOffer["status"],
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/threads/:id/offers — issue or counter an offer
// ---------------------------------------------------------------------------

export function createIssueOfferHandler(context: RelayerContext) {
  return async (c: Context) => {
    const threadId = c.req.param("id");
    if (!threadId) {
      return c.json({ error: "Missing thread id" }, 400);
    }

    const thread = findMarketplaceThreadById(context.db, threadId);
    if (!thread) {
      return c.json({ error: "Thread not found" }, 404);
    }

    // Offers only on open or quoted threads
    if (thread.status !== "open" && thread.status !== "quoted") {
      return c.json({ error: `Cannot issue offer on thread in state: ${thread.status}` }, 409);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, IssueOfferRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;
    const now = context.now();

    // Validate sender is a thread participant
    if (
      !sameAddress(req.fromAddress, thread.initiatorAddress) &&
      !sameAddress(req.fromAddress, thread.counterpartyAddress)
    ) {
      return c.json({ error: "Not a thread participant" }, 403);
    }

    if (req.expiresAt <= now) {
      return c.json({ error: "Offer has already expired" }, 400);
    }

    // If there's an active offer, supersede it (marks old one as "countered")
    const existingOffer = findMarketplaceActiveOfferByThread(context.db, threadId);
    let offer: MarketplaceOfferRow;

    if (existingOffer) {
      offer = supersedeMarketplaceOffer(context.db, threadId, {
        fromAddress: req.fromAddress,
        sellToken: req.sellToken,
        buyToken: req.buyToken,
        sellAmount: req.sellAmount,
        minBuyAmount: req.minBuyAmount,
        deadline: req.deadline,
        expiresAt: req.expiresAt,
        createdAt: now,
      });
    } else {
      offer = insertMarketplaceOffer(context.db, {
        threadId,
        fromAddress: req.fromAddress,
        sellToken: req.sellToken,
        buyToken: req.buyToken,
        sellAmount: req.sellAmount,
        minBuyAmount: req.minBuyAmount,
        deadline: req.deadline,
        expiresAt: req.expiresAt,
        status: "pending",
        createdAt: now,
      });
    }

    // Transition thread to "quoted"
    if (thread.status === "open") {
      updateMarketplaceThreadStatus(context.db, threadId, "quoted", now);
    }

    // Record response time for the counterparty (listing owner responding)
    if (sameAddress(req.fromAddress, thread.counterpartyAddress)) {
      const responseTimeMs = (now - thread.createdAt) * 1000;
      recordMarketplaceThreadResponded(
        context.db,
        thread.counterpartyAddress,
        threadId,
        responseTimeMs,
        now,
      );
    }

    return c.json(toOfferResponse(offer), 201);
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/threads/:id/offers/:offerId/accept
// ---------------------------------------------------------------------------

export function createAcceptOfferHandler(context: RelayerContext) {
  return async (c: Context) => {
    const threadId = c.req.param("id");
    const offerId = c.req.param("offerId");
    if (!threadId || !offerId) {
      return c.json({ error: "Missing thread or offer id" }, 400);
    }

    const thread = findMarketplaceThreadById(context.db, threadId);
    if (!thread) {
      return c.json({ error: "Thread not found" }, 404);
    }

    const offer = findMarketplaceActiveOfferByThread(context.db, threadId);
    if (!offer || offer.id !== offerId) {
      return c.json({ error: "Offer not found or not the active offer" }, 404);
    }

    if (offer.status !== "pending") {
      return c.json({ error: `Offer is not pending (status: ${offer.status})` }, 409);
    }

    const now = context.now();
    if (offer.expiresAt <= now) {
      return c.json({ error: "Offer has expired" }, 409);
    }

    updateMarketplaceOfferStatus(context.db, offerId, "accepted");
    updateMarketplaceThreadStatus(context.db, threadId, "accepted", now);

    const updated = findMarketplaceActiveOfferByThread(context.db, threadId)!;
    return c.json(toOfferResponse(updated));
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/threads/:id/offers/:offerId/reject
// ---------------------------------------------------------------------------

export function createRejectOfferHandler(context: RelayerContext) {
  return async (c: Context) => {
    const threadId = c.req.param("id");
    const offerId = c.req.param("offerId");
    if (!threadId || !offerId) {
      return c.json({ error: "Missing thread or offer id" }, 400);
    }

    const thread = findMarketplaceThreadById(context.db, threadId);
    if (!thread) {
      return c.json({ error: "Thread not found" }, 404);
    }

    const offer = findMarketplaceActiveOfferByThread(context.db, threadId);
    if (!offer || offer.id !== offerId) {
      return c.json({ error: "Offer not found or not the active offer" }, 404);
    }

    if (offer.status !== "pending") {
      return c.json({ error: `Offer is not pending (status: ${offer.status})` }, 409);
    }

    updateMarketplaceOfferStatus(context.db, offerId, "rejected");
    // Thread stays in "quoted" — parties can issue new offers

    const updated = findMarketplaceActiveOfferByThread(context.db, threadId);
    // After rejection there's no active offer, return the rejected one
    return c.json(toOfferResponse({ ...offer, status: "rejected" }));
  };
}
