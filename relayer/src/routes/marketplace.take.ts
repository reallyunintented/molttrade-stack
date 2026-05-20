import type { Context } from "hono";
import type { Address } from "viem";

import {
  TakeListingRequestSchema,
  type MarketplaceHandoff,
  type MarketplaceOffer,
  type MarketplaceThread,
} from "../../../api/src/schemas.js";
import { verifyIntent } from "../chain/eip712.js";
import { readActiveAgent, readSettlementFeeConfig } from "../chain/reads.js";
import type { RelayerContext } from "../context.js";
import {
  findMarketplaceListingById,
  insertMarketplaceFill,
  insertMarketplaceHandoff,
  insertMarketplaceOffer,
  insertMarketplaceThread,
  recordMarketplaceThreadParticipation,
  recordMarketplaceThreadReceived,
  reserveListingQuantity,
  restoreListingQuantity,
  type MarketplaceHandoffRow,
  type MarketplaceOfferRow,
  type MarketplaceThreadRow,
} from "../db/repository.js";
import { sameAddress } from "../utils.js";
import { parseJsonBody } from "./helpers.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const DEADLINE_TOLERANCE_SECONDS = 5;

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
// POST /marketplace/listings/:id/take
// ---------------------------------------------------------------------------

export function createTakeListingHandler(context: RelayerContext) {
  return async (c: Context) => {
    const listingId = c.req.param("id");
    if (!listingId) {
      return c.json({ error: "Missing listing id" }, 400);
    }

    const listing = findMarketplaceListingById(context.db, listingId);
    if (!listing) {
      return c.json({ error: "Listing not found" }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, TakeListingRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const req = parsed.data;

    // Only fixed_ratio listings support fast-take
    const priceMode = JSON.parse(listing.priceModeJson) as { type: string; ratio?: string };
    if (priceMode.type !== "fixed_ratio") {
      return c.json({ error: "Listing is not fixed_ratio — use the negotiation flow" }, 409);
    }

    // Cannot take own listing
    if (sameAddress(listing.ownerAddress, req.takerAddress)) {
      return c.json({ error: "Cannot take own listing" }, 409);
    }

    // Counterparty allowlist check
    if (listing.allowedCounterparties) {
      const allowed: string[] = JSON.parse(listing.allowedCounterparties);
      if (!allowed.some((a) => sameAddress(a, req.takerAddress))) {
        return c.json({ error: "Not in allowed counterparties" }, 403);
      }
    }

    // Size bounds check
    const takeAmount = BigInt(req.takeAmount);
    if (takeAmount < BigInt(listing.sizeMin)) {
      return c.json({ error: `takeAmount ${req.takeAmount} is below sizeMin ${listing.sizeMin}` }, 400);
    }

    // Listing must be active (checked atomically in reserveListingQuantity too)
    if (listing.status !== "active") {
      return c.json({ error: "Listing is not active" }, 409);
    }

    const now = context.now();

    // Compute offer amounts from fixed ratio
    const ratio = BigInt(priceMode.ratio!);
    const takerPayAmount = (takeAmount * ratio).toString(); // buyToken taker pays
    const offerDeadline = now + listing.maxDeadlineSeconds;

    const intent = req.signedIntent.intent;

    // ---------------------------------------------------------------------------
    // Stage A — cheap validation (before reserveListingQuantity)
    // ---------------------------------------------------------------------------

    // Envelope checks
    if (req.signedIntent.chainId !== context.config.CHAIN_ID) {
      return c.json({ error: `signedIntent chainId ${req.signedIntent.chainId} does not match relayer chain ${context.config.CHAIN_ID}` }, 400);
    }
    if (!sameAddress(req.signedIntent.settlementContract, context.config.SETTLEMENT_CONTRACT)) {
      return c.json({ error: `signedIntent settlementContract does not match relayer settlement contract` }, 400);
    }

    // Identity check: taker must be the intent owner
    if (!sameAddress(intent.owner, req.takerAddress)) {
      return c.json({ error: `intent.owner ${intent.owner} must equal takerAddress ${req.takerAddress}` }, 400);
    }

    // Token checks (422 to match existing API contract)
    const intentErrors: string[] = [];
    if (!sameAddress(intent.sellToken, listing.buyToken)) {
      intentErrors.push(`intent.sellToken must be listing buyToken (${listing.buyToken})`);
    }
    if (!sameAddress(intent.buyToken, listing.sellToken)) {
      intentErrors.push(`intent.buyToken must be listing sellToken (${listing.sellToken})`);
    }
    if (intent.sellAmount !== takerPayAmount) {
      intentErrors.push(`intent.sellAmount ${intent.sellAmount} != computed ${takerPayAmount}`);
    }
    if (intent.minBuyAmount !== req.takeAmount) {
      intentErrors.push(`intent.minBuyAmount ${intent.minBuyAmount} != takeAmount ${req.takeAmount}`);
    }
    if (intentErrors.length > 0) {
      return c.json({ error: "signedIntent terms do not match listing", details: intentErrors }, 422);
    }

    // Counterparty check
    if (!sameAddress(intent.counterparty, ZERO_ADDRESS) && !sameAddress(intent.counterparty, listing.ownerAddress)) {
      return c.json({ error: `intent.counterparty must be address(0) or the listing owner (${listing.ownerAddress})` }, 400);
    }

    // Fee params check (chain read)
    const feeConfig = await readSettlementFeeConfig(
      context.publicClient,
      context.config.SETTLEMENT_CONTRACT as Address,
    );
    if (feeConfig.feeBps > BigInt(intent.maxFeeBps)) {
      return c.json({ error: "current fee exceeds intent signed cap" }, 400);
    }

    // Signature verification: recovered signer must be taker's active agent
    const activeAgent = await readActiveAgent(
      context.publicClient,
      context.config.POLICY_REGISTRY as Address,
      intent.owner as Address,
    );
    const signatureValid = await verifyIntent(req.signedIntent, activeAgent);
    if (!signatureValid) {
      return c.json({ error: "Invalid signature or signer is not the taker's active agent" }, 400);
    }

    // Atomically reserve quantity (returns null if insufficient)
    const reserved = reserveListingQuantity(context.db, listingId, req.takeAmount, now);
    if (!reserved) {
      return c.json({ error: "Insufficient quantity or listing no longer active" }, 409);
    }

    // ---------------------------------------------------------------------------
    // Stage B — time-sensitive check (after reserveListingQuantity)
    // ---------------------------------------------------------------------------

    const maxDeadline = now + listing.maxDeadlineSeconds + DEADLINE_TOLERANCE_SECONDS;
    if (intent.deadline > maxDeadline) {
      restoreListingQuantity(context.db, listingId, req.takeAmount, now);
      return c.json({ error: `intent.deadline ${intent.deadline} exceeds max ${maxDeadline}` }, 400);
    }

    // Create thread (taker is initiator, listing owner is counterparty)
    const thread = insertMarketplaceThread(context.db, {
      listingId,
      initiatorAddress: req.takerAddress,
      counterpartyAddress: listing.ownerAddress,
      status: "accepted",
      isTake: true,
      expiresAt: offerDeadline,
      createdAt: now,
    });

    // Create offer from listing owner's perspective (they sell sellToken, receive buyToken)
    const offer = insertMarketplaceOffer(context.db, {
      threadId: thread.id,
      fromAddress: listing.ownerAddress,
      sellToken: listing.sellToken,
      buyToken: listing.buyToken,
      sellAmount: req.takeAmount,
      minBuyAmount: takerPayAmount,
      deadline: offerDeadline,
      expiresAt: offerDeadline,
      status: "accepted",
      createdAt: now,
    });

    // Create handoff with taker's signed intent as side B (listing owner signs A later)
    const handoff = insertMarketplaceHandoff(context.db, {
      threadId: thread.id,
      offerId: offer.id,
      intentAJson: null,
      intentBJson: JSON.stringify(req.signedIntent),
      status: "awaiting_counterparty",
      createdAt: now,
    });

    // Fill audit record
    insertMarketplaceFill(context.db, {
      listingId,
      threadId: thread.id,
      takeAmount: req.takeAmount,
      unitPrice: ratio.toString(),
      takerAddress: req.takerAddress,
      createdAt: now,
    });

    // Record reputation events
    recordMarketplaceThreadParticipation(context.db, req.takerAddress, thread.id, now);
    recordMarketplaceThreadReceived(context.db, listing.ownerAddress, thread.id, now);

    return c.json(
      {
        thread: toThreadResponse(thread),
        offer: toOfferResponse(offer),
        handoff: toHandoffResponse(handoff),
      },
      201,
    );
  };
}
