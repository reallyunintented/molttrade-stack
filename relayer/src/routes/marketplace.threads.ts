import type { Context } from "hono";

import {
  OpenThreadRequestSchema,
  SendMessageRequestSchema,
  ThreadListQuerySchema,
  type MarketplaceMessage,
  type MarketplaceOffer,
  type MarketplaceThread,
} from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  findMarketplaceActiveOfferByThread,
  findMarketplaceListingById,
  findMarketplaceMessagesByThread,
  findMarketplaceThreadById,
  findMarketplaceThreadsByListing,
  findMarketplaceThreadsByParticipant,
  insertMarketplaceMessage,
  insertMarketplaceThread,
  recordMarketplaceThreadParticipation,
  recordMarketplaceThreadReceived,
  type MarketplaceMessageRow,
  type MarketplaceOfferRow,
  type MarketplaceThreadRow,
} from "../db/repository.js";
import { sameAddress } from "../utils.js";
import { parseJsonBody } from "./helpers.js";

// ---------------------------------------------------------------------------
// Row → API response mappers
// ---------------------------------------------------------------------------

function toThreadResponse(row: MarketplaceThreadRow): MarketplaceThread {
  return {
    id: row.id,
    listingId: row.listingId ?? null,
    initiatorAddress: row.initiatorAddress,
    counterpartyAddress: row.counterpartyAddress,
    status: row.status as MarketplaceThread["status"],
    isTake: row.isTake === 1,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toMessageResponse(row: MarketplaceMessageRow): MarketplaceMessage {
  return {
    id: row.id,
    threadId: row.threadId,
    fromAddress: row.fromAddress,
    content: row.content,
    createdAt: row.createdAt,
  };
}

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
// POST /marketplace/threads — open a thread on a listing
// ---------------------------------------------------------------------------

export function createOpenThreadHandler(context: RelayerContext) {
  return async (c: Context) => {
    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, OpenThreadRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;
    const listing = findMarketplaceListingById(context.db, req.listingId);
    if (!listing) {
      return c.json({ error: "Listing not found" }, 404);
    }

    if (listing.status !== "active") {
      return c.json({ error: "Listing is not active" }, 409);
    }

    if (sameAddress(listing.ownerAddress, req.initiatorAddress)) {
      return c.json({ error: "Cannot open thread on own listing" }, 400);
    }

    // Check allowed counterparties
    if (listing.allowedCounterparties) {
      const allowed: string[] = JSON.parse(listing.allowedCounterparties);
      if (!allowed.some((a) => sameAddress(a, req.initiatorAddress))) {
        return c.json({ error: "Not in allowed counterparties" }, 403);
      }
    }

    const now = context.now();
    const thread = insertMarketplaceThread(context.db, {
      listingId: req.listingId,
      initiatorAddress: req.initiatorAddress,
      counterpartyAddress: listing.ownerAddress,
      status: "open",
      expiresAt: req.expiresAt,
      createdAt: now,
    });

    // Record reputation events
    recordMarketplaceThreadParticipation(context.db, req.initiatorAddress, thread.id, now);
    recordMarketplaceThreadReceived(context.db, listing.ownerAddress, thread.id, now);

    // Optional opening message
    if (req.message) {
      insertMarketplaceMessage(context.db, {
        threadId: thread.id,
        fromAddress: req.initiatorAddress,
        content: req.message,
        createdAt: now,
      });
    }

    return c.json(toThreadResponse(thread), 201);
  };
}

// ---------------------------------------------------------------------------
// GET /marketplace/threads — list by participant or listing
// ---------------------------------------------------------------------------

export function createListThreadsHandler(context: RelayerContext) {
  return async (c: Context) => {
    const parsed = ThreadListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "Invalid query parameters" }, 400);
    }

    const q = parsed.data;
    let rows: MarketplaceThreadRow[];

    if (q.listingId) {
      rows = findMarketplaceThreadsByListing(context.db, q.listingId);
    } else if (q.participantAddress) {
      rows = findMarketplaceThreadsByParticipant(context.db, q.participantAddress);
    } else {
      return c.json({ error: "Provide participantAddress or listingId" }, 400);
    }

    // Filter by status if specified
    if (q.status) {
      const statuses = Array.isArray(q.status) ? q.status : [q.status];
      rows = rows.filter((r) => statuses.includes(r.status as any));
    }

    const limit = q.limit ?? 50;
    const offset = q.offset ?? 0;
    const paged = rows.slice(offset, offset + limit);

    return c.json({
      threads: paged.map(toThreadResponse),
      total: rows.length,
    });
  };
}

// ---------------------------------------------------------------------------
// GET /marketplace/threads/:id — thread detail with messages
// ---------------------------------------------------------------------------

export function createThreadDetailHandler(context: RelayerContext) {
  return async (c: Context) => {
    const id = c.req.param("id");
    if (!id) {
      return c.json({ error: "Missing thread id" }, 400);
    }

    const thread = findMarketplaceThreadById(context.db, id);
    if (!thread) {
      return c.json({ error: "Thread not found" }, 404);
    }

    const messages = findMarketplaceMessagesByThread(context.db, id);
    const activeOffer = findMarketplaceActiveOfferByThread(context.db, id);

    return c.json({
      thread: toThreadResponse(thread),
      messages: messages.map(toMessageResponse),
      offer: activeOffer ? toOfferResponse(activeOffer) : null,
    });
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/threads/:id/messages — send a message
// ---------------------------------------------------------------------------

export function createSendMessageHandler(context: RelayerContext) {
  return async (c: Context) => {
    const threadId = c.req.param("id");
    if (!threadId) {
      return c.json({ error: "Missing thread id" }, 400);
    }

    const thread = findMarketplaceThreadById(context.db, threadId);
    if (!thread) {
      return c.json({ error: "Thread not found" }, 404);
    }

    // Only allow messages on non-terminal threads
    const terminalStates = new Set(["settled", "expired", "rejected", "closed_lost"]);
    if (terminalStates.has(thread.status)) {
      return c.json({ error: "Thread is closed" }, 409);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, SendMessageRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;

    // Validate sender is a thread participant
    if (
      !sameAddress(req.fromAddress, thread.initiatorAddress) &&
      !sameAddress(req.fromAddress, thread.counterpartyAddress)
    ) {
      return c.json({ error: "Not a thread participant" }, 403);
    }

    const now = context.now();
    const message = insertMarketplaceMessage(context.db, {
      threadId,
      fromAddress: req.fromAddress,
      content: req.content,
      createdAt: now,
    });

    return c.json(toMessageResponse(message), 201);
  };
}
