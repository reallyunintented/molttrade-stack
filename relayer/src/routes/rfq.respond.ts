import type { Context } from "hono";

import { MMFirmQuoteSchema } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  findRequestByQuoteId,
  findSelectedFirmQuoteByRequestDbId,
  insertFirmQuote,
  transitionRequestState,
} from "../db/repository.js";
import { verifyIntent } from "../chain/eip712.js";
import { readActiveAgent, readSettlementFeeConfig } from "../chain/reads.js";
import { netAmountAfterFee } from "../fees.js";
import { isUuid, jsonFailure, parseJsonBody } from "./helpers.js";
import { nowInSeconds, sameAddress } from "../utils.js";

function isIdenticalSignedIntent(storedJson: string, incomingSignature: string): boolean {
  try {
    const stored = JSON.parse(storedJson) as { signature?: string };
    return (
      typeof stored.signature === "string" &&
      stored.signature.toLowerCase() === incomingSignature.toLowerCase()
    );
  } catch {
    return false;
  }
}

export function createRespondRFQHandler(context: RelayerContext) {
  return async (c: Context) => {
    const quoteId = c.req.param("quoteId");
    if (!quoteId || !isUuid(quoteId)) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid quoteId", false);
    }

    const storedRequest = findRequestByQuoteId(context.db, quoteId);
    if (!storedRequest) {
      return jsonFailure(c, 404, "no_maker_available", "Quote not found", false);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, MMFirmQuoteSchema);
    if (!parsed.success) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid MMFirmQuote body", false);
    }
    const mmFirmQuote = parsed.data;

    // Idempotency: if already quoted, check whether this is the same intent
    if (storedRequest.state === "quoted") {
      const existing = findSelectedFirmQuoteByRequestDbId(context.db, storedRequest.id);
      if (
        existing &&
        isIdenticalSignedIntent(
          existing.mmSignedIntentJson,
          mmFirmQuote.mmSignedIntent.signature,
        )
      ) {
        return c.json({ ok: true, quoteId }, 200);
      }
      return jsonFailure(
        c,
        409,
        "no_maker_available",
        "Request is already quoted with a different intent",
        false,
      );
    }

    if (storedRequest.state !== "requested") {
      return jsonFailure(
        c,
        409,
        "no_maker_available",
        `Request already in state: ${storedRequest.state}`,
        false,
      );
    }

    if (storedRequest.expiresAt <= context.now()) {
      return jsonFailure(c, 422, "quote_expired", "Request has expired", true);
    }

    if (mmFirmQuote.requestId !== storedRequest.requestId) {
      return jsonFailure(c, 422, "intent_mismatch", "MMFirmQuote requestId does not match", false);
    }

    const mmSignedIntent = mmFirmQuote.mmSignedIntent;
    const mmOwner = mmSignedIntent.intent.owner;

    if (!sameAddress(mmOwner, storedRequest.targetPeer ?? "")) {
      return jsonFailure(c, 422, "intent_mismatch", "Maker owner does not match target peer", false);
    }

    if (!context.config.MM_ALLOWLIST.includes(mmOwner.toLowerCase())) {
      return jsonFailure(c, 422, "policy_failed", "Maker is not allowlisted", false);
    }

    if (mmSignedIntent.chainId !== storedRequest.chainId) {
      return jsonFailure(c, 422, "intent_mismatch", "Maker quote chainId mismatch", false);
    }
    if (!sameAddress(mmSignedIntent.settlementContract, storedRequest.settlementContract)) {
      return jsonFailure(c, 422, "intent_mismatch", "Maker quote settlement contract mismatch", false);
    }
    if (!sameAddress(mmSignedIntent.intent.buyToken, storedRequest.sellToken)) {
      return jsonFailure(c, 422, "intent_mismatch", "Maker quote buy token mismatch", false);
    }
    if (!sameAddress(mmSignedIntent.intent.sellToken, storedRequest.buyToken)) {
      return jsonFailure(c, 422, "intent_mismatch", "Maker quote sell token mismatch", false);
    }
    if (!sameAddress(mmSignedIntent.intent.counterparty, storedRequest.agentOwner)) {
      return jsonFailure(c, 422, "intent_mismatch", "Maker quote counterparty mismatch", false);
    }
    const currentFeeConfig = await readSettlementFeeConfig(
      context.publicClient,
      storedRequest.settlementContract as `0x${string}`,
    );
    if (currentFeeConfig.feeBps > BigInt(mmSignedIntent.intent.maxFeeBps)) {
      return jsonFailure(c, 422, "intent_mismatch", "Current fee exceeds maker signed cap", false);
    }
    if (
      netAmountAfterFee(BigInt(mmSignedIntent.intent.sellAmount), currentFeeConfig.feeBps)
      < BigInt(storedRequest.minBuyAmount)
    ) {
      return jsonFailure(
        c,
        422,
        "intent_mismatch",
        "Maker quote does not satisfy minimum buy amount",
        false,
      );
    }
    if (
      netAmountAfterFee(BigInt(storedRequest.sellAmount), currentFeeConfig.feeBps)
      < BigInt(mmSignedIntent.intent.minBuyAmount)
    ) {
      return jsonFailure(
        c,
        422,
        "intent_mismatch",
        "Agent sell amount does not satisfy maker minimum",
        false,
      );
    }
    if (mmSignedIntent.intent.deadline < storedRequest.expiresAt) {
      return jsonFailure(
        c,
        422,
        "intent_mismatch",
        "Maker deadline does not cover RFQ lifetime",
        false,
      );
    }

    const mmActiveAgent = await readActiveAgent(
      context.publicClient,
      context.config.POLICY_REGISTRY as `0x${string}`,
      mmOwner as `0x${string}`,
    );
    if (
      sameAddress(mmActiveAgent, "0x0000000000000000000000000000000000000000") ||
      !(await verifyIntent(mmSignedIntent, mmActiveAgent))
    ) {
      return jsonFailure(c, 422, "policy_failed", "Maker intent signature is invalid", false);
    }

    // Re-read state after async gap to guard against concurrent responds
    const freshRequest = findRequestByQuoteId(context.db, quoteId);
    if (freshRequest?.state === "quoted") {
      const existing = findSelectedFirmQuoteByRequestDbId(context.db, storedRequest.id);
      if (
        existing &&
        isIdenticalSignedIntent(
          existing.mmSignedIntentJson,
          mmFirmQuote.mmSignedIntent.signature,
        )
      ) {
        return c.json({ ok: true, quoteId }, 200);
      }
      return jsonFailure(
        c,
        409,
        "no_maker_available",
        "Request is already quoted with a different intent",
        false,
      );
    }
    if (!freshRequest || freshRequest.state !== "requested") {
      return jsonFailure(
        c,
        409,
        "no_maker_available",
        `Request state changed during processing`,
        false,
      );
    }

    insertFirmQuote(context.db, {
      rfqRequestId: freshRequest.id,
      firmQuote: {
        quoteId,
        requestId: storedRequest.requestId,
        mmOwner,
        mmSignedIntent,
        expiresAt: storedRequest.expiresAt,
      },
      receivedAt: nowInSeconds(),
    });
    transitionRequestState(context.db, freshRequest, "quoted");

    return c.json({ ok: true, quoteId }, 200);
  };
}
