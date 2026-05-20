import type { Context } from "hono";

import { AcceptedQuoteSchema } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import {
  appendFailure,
  buildFirmQuote,
  getQuoteBundleByQuoteId,
  insertAcceptedQuote,
  parseAcceptedQuoteRow,
  transitionRequestState,
} from "../db/repository.js";
import { verifyIntent } from "../chain/eip712.js";
import { readActiveAgent, readPolicyNonce, readSettlementFeeConfig, readSettlementNonce } from "../chain/reads.js";
import { netAmountAfterFee } from "../fees.js";
import { buildRFQStatus } from "../state/status.js";
import { runSimulationPipeline } from "../settlement/simulate.js";
import { parseJsonBody, jsonFailure, isUuid, failure } from "./helpers.js";
import { nowInSeconds, sameAddress } from "../utils.js";

export function createAcceptRFQHandler(context: RelayerContext) {
  return async (c: Context) => {
    const quoteId = c.req.param("quoteId");
    if (!quoteId || !isUuid(quoteId)) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid quoteId path parameter", false);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, AcceptedQuoteSchema);
    if (!parsed.success) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid accepted quote body", false);
    }

    const acceptedQuote = parsed.data;
    if (acceptedQuote.quoteId !== quoteId) {
      return jsonFailure(c, 422, "intent_mismatch", "Path quoteId does not match request body", false);
    }

    let bundle = getQuoteBundleByQuoteId(context.db, quoteId);
    if (!bundle || !bundle.firmQuote?.selected) {
      return jsonFailure(c, 404, "intent_mismatch", "Quote not found", false);
    }

    const existingAccepted = bundle.acceptedQuote ? parseAcceptedQuoteRow(bundle.acceptedQuote) : null;
    if (existingAccepted) {
      if (
        JSON.stringify(existingAccepted.agentSignedIntent) ===
        JSON.stringify(acceptedQuote.agentSignedIntent)
      ) {
        return c.json(buildRFQStatus(bundle), 200);
      }

      return jsonFailure(c, 422, "intent_mismatch", "Accepted intent does not match existing quote acceptance", false);
    }

    if (bundle.request.state !== "quoted") {
      return c.json(buildRFQStatus(bundle), 409);
    }

    const now = context.now();
    if (bundle.request.expiresAt <= now) {
      transitionRequestState(context.db, bundle.request, "expired");
      return jsonFailure(c, 422, "quote_expired", "Quote has expired", true);
    }

    const agentAddress = await readActiveAgent(
      context.publicClient,
      context.config.POLICY_REGISTRY as `0x${string}`,
      bundle.request.agentOwner as `0x${string}`,
    );

    if (
      sameAddress(agentAddress, "0x0000000000000000000000000000000000000000") ||
      !(await verifyIntent(acceptedQuote.agentSignedIntent, agentAddress))
    ) {
      return jsonFailure(c, 422, "policy_failed", "Accepted intent does not match active agent", false);
    }

    const firmQuote = buildFirmQuote(bundle.firmQuote!, bundle.request);
    const agentIntent = acceptedQuote.agentSignedIntent.intent;
    const mmIntent = firmQuote.mmSignedIntent.intent;

    if (agentIntent.deadline > mmIntent.deadline) {
      return jsonFailure(c, 422, "quote_expired", "Agent deadline extends beyond maker deadline", false);
    }

    const intentMismatch =
      acceptedQuote.agentSignedIntent.chainId !== bundle.request.chainId ||
      !sameAddress(acceptedQuote.agentSignedIntent.settlementContract, bundle.request.settlementContract) ||
      !sameAddress(agentIntent.owner, bundle.request.agentOwner) ||
      !sameAddress(agentIntent.sellToken, bundle.request.sellToken) ||
      !sameAddress(agentIntent.buyToken, bundle.request.buyToken) ||
      BigInt(agentIntent.sellAmount) !== BigInt(bundle.request.sellAmount) ||
      !sameAddress(agentIntent.counterparty, firmQuote.mmOwner);

    if (intentMismatch) {
      return jsonFailure(c, 422, "intent_mismatch", "Accepted intent does not match stored firm quote", false);
    }

    const [agentPolicyNonce, agentSettlementNonce, mmActiveAgent, mmPolicyNonce, mmSettlementNonce, currentFeeConfig] =
      await Promise.all([
        readPolicyNonce(
          context.publicClient,
          context.config.POLICY_REGISTRY as `0x${string}`,
          bundle.request.agentOwner as `0x${string}`,
        ),
        readSettlementNonce(
          context.publicClient,
          bundle.request.settlementContract as `0x${string}`,
          bundle.request.agentOwner as `0x${string}`,
        ),
        readActiveAgent(
          context.publicClient,
          context.config.POLICY_REGISTRY as `0x${string}`,
          firmQuote.mmOwner as `0x${string}`,
        ),
        readPolicyNonce(
          context.publicClient,
          context.config.POLICY_REGISTRY as `0x${string}`,
          firmQuote.mmOwner as `0x${string}`,
        ),
        readSettlementNonce(
          context.publicClient,
          bundle.request.settlementContract as `0x${string}`,
          firmQuote.mmOwner as `0x${string}`,
        ),
        readSettlementFeeConfig(
          context.publicClient,
          bundle.request.settlementContract as `0x${string}`,
        ),
      ]);

    if (currentFeeConfig.feeBps > BigInt(agentIntent.maxFeeBps)) {
      return jsonFailure(c, 422, "intent_mismatch", "Current fee exceeds agent signed cap", false);
    }
    if (currentFeeConfig.feeBps > BigInt(mmIntent.maxFeeBps)) {
      return jsonFailure(c, 422, "intent_mismatch", "Current fee exceeds maker signed cap", false);
    }
    if (
      netAmountAfterFee(BigInt(mmIntent.sellAmount), currentFeeConfig.feeBps) < BigInt(agentIntent.minBuyAmount)
    ) {
      return jsonFailure(c, 422, "intent_mismatch", "Agent minBuyAmount not satisfiable at current fee", false);
    }

    insertAcceptedQuote(context.db, {
      acceptedQuote,
      snapshots: {
        activeAgent: agentAddress,
        policyNonce: agentPolicyNonce,
        settlementNonce: agentSettlementNonce,
      },
      acceptedAt: nowInSeconds(),
    });
    transitionRequestState(context.db, bundle.request, "accepted");

    bundle = getQuoteBundleByQuoteId(context.db, quoteId)!;
    const acceptedStatus = buildRFQStatus(bundle);

    void runSimulationPipeline(context, quoteId).catch((error) => {
      try {
        const refreshed = getQuoteBundleByQuoteId(context.db, quoteId);
        if (refreshed && refreshed.request.state !== "failed" && refreshed.request.state !== "settled") {
          appendFailure(context.db, {
            jobId: quoteId,
            requestId: refreshed.request.requestId,
            failure: failure("simulation_failed", "Simulation pipeline crashed", false),
            occurredAt: nowInSeconds(),
            detail: error instanceof Error ? error.message : "unknown pipeline error",
          });
          if (refreshed.request.state === "accepted" || refreshed.request.state === "simulating") {
            transitionRequestState(context.db, refreshed.request, "failed");
          }
        }
      } catch {
        // Test teardown or process shutdown can close the DB after the response returns.
      }
    });

    void mmActiveAgent;
    void mmPolicyNonce;
    void mmSettlementNonce;

    return c.json(acceptedStatus, 200);
  };
}
