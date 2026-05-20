import type { Context } from "hono";

import { RFQRequestSchema, type RFQStatus } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  buildFirmQuote,
  findRequestByKey,
  findSelectedFirmQuoteByRequestDbId,
  insertRFQRequest,
  releasePairLock,
  tryAcquirePairLock,
} from "../db/repository.js";
import { verifyRFQRequest } from "../chain/eip712.js";
import { readActiveAgent } from "../chain/reads.js";
import { REQUEST_ID_REUSED_MESSAGE } from "../settlement/messages.js";
import { jsonFailure, parseJsonBody } from "./helpers.js";
import { isAddressLike, sameAddress, semanticRFQReplayMatches } from "../utils.js";
import { checkRateLimit } from "../middleware/rateLimit.js";

const PAIR_BUSY_MESSAGE =
  "A trade between this peer pair is already in progress, try again after it settles";

export function createPostRFQHandler(context: RelayerContext) {
  return async (c: Context) => {
    const targetPeerParam = c.req.param("peerOwner");
    if (!targetPeerParam) {
      return jsonFailure(c, 400, "intent_mismatch", "peerOwner path parameter is required", false);
    }
    if (!isAddressLike(targetPeerParam)) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid peerOwner path parameter", false);
    }
    const targetPeer: string = targetPeerParam.toLowerCase();

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, RFQRequestSchema);
    if (!parsed.success) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid RFQ request body", false);
    }

    const request = parsed.data;
    const now = context.now();

    if (request.chainId !== context.config.CHAIN_ID) {
      return jsonFailure(c, 422, "policy_failed", "RFQ chainId does not match relayer chain", false);
    }

    const allowedTokens = new Set(context.config.TOKEN_ALLOWLIST);
    if (
      !allowedTokens.has(request.sellToken.toLowerCase()) ||
      !allowedTokens.has(request.buyToken.toLowerCase())
    ) {
      return jsonFailure(c, 422, "policy_failed", "RFQ token is not allowed", false);
    }

    if (request.expiresAt <= now - context.config.CLOCK_GRACE_SECONDS) {
      return jsonFailure(c, 422, "quote_expired", "RFQ request has expired", true);
    }

    const existingRequest = findRequestByKey(
      context.db,
      request.settlementContract,
      request.agentOwner,
      request.requestId,
    );

    if (existingRequest) {
      const selectedQuote = findSelectedFirmQuoteByRequestDbId(context.db, existingRequest.id);
      if (selectedQuote) {
        if (targetPeer && !sameAddress(selectedQuote.mmOwner, targetPeer)) {
          return jsonFailure(
            c,
            422,
            "intent_mismatch",
            "This requestId is already bound to a different target peer",
            false,
          );
        }

        if (
          !semanticRFQReplayMatches(
            {
              requestId: existingRequest.requestId,
              chainId: existingRequest.chainId,
              settlementContract: existingRequest.settlementContract,
              agentOwner: existingRequest.agentOwner,
              sellToken: existingRequest.sellToken,
              buyToken: existingRequest.buyToken,
              sellAmount: existingRequest.sellAmount,
              minBuyAmount: existingRequest.minBuyAmount,
              createdAt: existingRequest.createdAt,
              expiresAt: existingRequest.expiresAt,
            },
            request,
          )
        ) {
          return jsonFailure(
            c,
            422,
            "intent_mismatch",
            "This requestId is already bound to a different RFQ payload",
            false,
          );
        }

        return c.json(buildFirmQuote(selectedQuote, existingRequest), 200);
      }

      // Async model: "requested" is normal pending_quote state — replay returns same quoteId
      if (existingRequest.state === "requested" && existingRequest.quoteId) {
        // Same binding checks as the selected-quote path
        if (existingRequest.targetPeer && !sameAddress(existingRequest.targetPeer, targetPeer)) {
          return jsonFailure(
            c,
            422,
            "intent_mismatch",
            "This requestId is already bound to a different target peer",
            false,
          );
        }
        if (
          !semanticRFQReplayMatches(
            {
              requestId: existingRequest.requestId,
              chainId: existingRequest.chainId,
              settlementContract: existingRequest.settlementContract,
              agentOwner: existingRequest.agentOwner,
              sellToken: existingRequest.sellToken,
              buyToken: existingRequest.buyToken,
              sellAmount: existingRequest.sellAmount,
              minBuyAmount: existingRequest.minBuyAmount,
              createdAt: existingRequest.createdAt,
              expiresAt: existingRequest.expiresAt,
            },
            request,
          )
        ) {
          return jsonFailure(
            c,
            422,
            "intent_mismatch",
            "This requestId is already bound to a different RFQ payload",
            false,
          );
        }
        return c.json({
          quoteId: existingRequest.quoteId,
          requestId: existingRequest.requestId,
          state: "pending_quote",
          updatedAt: existingRequest.receivedAt,
        } satisfies Extract<RFQStatus, { state: "pending_quote" }>, 200);
      }

      // Only 503 if the request is in a non-requestable state (failed/expired/etc.)
      return jsonFailure(c, 503, "no_maker_available", REQUEST_ID_REUSED_MESSAGE, true);
    }

    const agentAddress = await readActiveAgent(
      context.publicClient,
      context.config.POLICY_REGISTRY as `0x${string}`,
      request.agentOwner as `0x${string}`,
    );

    if (sameAddress(agentAddress, "0x0000000000000000000000000000000000000000")) {
      return jsonFailure(c, 422, "policy_failed", "Agent owner has no active policy", false);
    }

    if (!(await verifyRFQRequest(request, agentAddress))) {
      return jsonFailure(c, 422, "policy_failed", "RFQ signature does not match active agent", false);
    }

    if (context.config.MAX_RFQ_SELL_AMOUNT_WEI && context.config.MAX_RFQ_SELL_AMOUNT_WEI !== "") {
      if (BigInt(request.sellAmount) > BigInt(context.config.MAX_RFQ_SELL_AMOUNT_WEI)) {
        return jsonFailure(c, 422, "policy_violation", "Sell amount exceeds operator limit", false);
      }
    }

    if (
      !checkRateLimit(
        request.agentOwner.toLowerCase(),
        context.config.RFQ_RATE_LIMIT_WINDOW_SECS,
        context.config.RFQ_RATE_LIMIT_MAX_PER_WINDOW,
      )
    ) {
      return jsonFailure(c, 429, "rate_limited", "Too many RFQ requests", true);
    }

    if (!context.config.MM_ALLOWLIST.includes(targetPeer)) {
      return jsonFailure(c, 422, "policy_failed", "Target peer is not allowlisted", false);
    }

    if (!tryAcquirePairLock(context.db, request.agentOwner, targetPeer, now)) {
      return jsonFailure(c, 503, "no_maker_available", PAIR_BUSY_MESSAGE, true);
    }

    let storedRequest;
    try {
      storedRequest = insertRFQRequest(context.db, request, now, targetPeer);
    } catch (error) {
      releasePairLock(context.db, request.agentOwner, targetPeer);
      throw error;
    }

    // Return pending_quote immediately — sidecar will poll and respond asynchronously.
    return c.json({
      quoteId: storedRequest.quoteId!,
      requestId: request.requestId,
      state: "pending_quote",
      updatedAt: now,
    } satisfies Extract<RFQStatus, { state: "pending_quote" }>, 200);
  };
}
