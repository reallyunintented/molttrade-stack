import type { Address, Hex } from "viem";

import { BILATERAL_SETTLEMENT_ABI } from "../chain/abis.js";
import { recoverIntentSigner, toIntentTuple } from "../chain/eip712.js";
import { readActiveAgent, readPolicyNonce, readSettlementFeeConfig, readSettlementNonce } from "../chain/reads.js";
import type { RelayerContext } from "../context.js";
import {
  appendFailure,
  buildFirmQuote,
  getQuoteBundleByQuoteId,
  parseAcceptedQuoteRow,
  releasePairLockForQuoteId,
  transitionRequestState,
} from "../db/repository.js";
import { failure } from "../routes/helpers.js";
import { errorMessage, nowInSeconds, sameAddress } from "../utils.js";
import { enqueueSimulatedQuote } from "./queue.js";

export async function runSimulationPipeline(
  context: RelayerContext,
  quoteId: string,
): Promise<void> {
  const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
  if (!bundle || !bundle.acceptedQuote) {
    return;
  }

  let request = bundle.request;
  if (request.state === "accepted") {
    request = transitionRequestState(context.db, request, "simulating");
  } else if (request.state !== "simulating") {
    return;
  }

  const accepted = parseAcceptedQuoteRow(bundle.acceptedQuote);
  const firmQuote = buildFirmQuote(bundle.firmQuote!, bundle.request);
  const agentEnvelope = accepted.agentSignedIntent;
  const mmEnvelope = firmQuote.mmSignedIntent;
  const settlementContract = bundle.request.settlementContract as Address;

  try {
    const [agentSigner, mmSigner] = await Promise.all([
      recoverIntentSigner(agentEnvelope),
      recoverIntentSigner(mmEnvelope),
    ]);

    const [agentActiveAgent, agentPolicyNonce, agentSettlementNonce, mmActiveAgent, mmPolicyNonce, mmSettlementNonce, currentFeeConfig] =
      await Promise.all([
        readActiveAgent(
          context.publicClient,
          context.config.POLICY_REGISTRY as Address,
          bundle.request.agentOwner as Address,
        ),
        readPolicyNonce(
          context.publicClient,
          context.config.POLICY_REGISTRY as Address,
          bundle.request.agentOwner as Address,
        ),
        readSettlementNonce(
          context.publicClient,
          settlementContract,
          bundle.request.agentOwner as Address,
        ),
        readActiveAgent(
          context.publicClient,
          context.config.POLICY_REGISTRY as Address,
          firmQuote.mmOwner as Address,
        ),
        readPolicyNonce(
          context.publicClient,
          context.config.POLICY_REGISTRY as Address,
          firmQuote.mmOwner as Address,
        ),
        readSettlementNonce(
          context.publicClient,
          settlementContract,
          firmQuote.mmOwner as Address,
        ),
        readSettlementFeeConfig(context.publicClient, settlementContract),
      ]);

    if (!sameAddress(agentActiveAgent, agentSigner) || !sameAddress(mmActiveAgent, mmSigner)) {
      return failSimulation(context, quoteId, bundle.request.requestId, "policy_failed", "Active agent changed before simulation", false);
    }

    if (
      agentPolicyNonce !== BigInt(agentEnvelope.intent.policyNonce) ||
      mmPolicyNonce !== BigInt(mmEnvelope.intent.policyNonce)
    ) {
      return failSimulation(context, quoteId, bundle.request.requestId, "policy_failed", "Policy nonce changed before simulation", false);
    }

    if (
      agentSettlementNonce !== BigInt(agentEnvelope.intent.nonce) ||
      mmSettlementNonce !== BigInt(mmEnvelope.intent.nonce)
    ) {
      return failSimulation(context, quoteId, bundle.request.requestId, "nonce_stale", "Settlement nonce changed before simulation", false);
    }

    if (
      currentFeeConfig.feeBps > BigInt(agentEnvelope.intent.maxFeeBps) ||
      currentFeeConfig.feeBps > BigInt(mmEnvelope.intent.maxFeeBps)
    ) {
      return failSimulation(
        context,
        quoteId,
        bundle.request.requestId,
        "simulation_failed",
        "Current fee exceeds a signer's cap before simulation",
        false,
      );
    }

    const now = context.now();
    if (
      agentEnvelope.intent.deadline <= now + context.config.CLOCK_GRACE_SECONDS ||
      mmEnvelope.intent.deadline <= now + context.config.CLOCK_GRACE_SECONDS
    ) {
      return failSimulation(context, quoteId, bundle.request.requestId, "quote_expired", "Intent deadline is too close for submission", false);
    }

    const intentA = toIntentTuple(agentEnvelope.intent);
    const intentB = toIntentTuple(mmEnvelope.intent);

    await context.publicClient.simulateContract({
      account: context.walletClient.account?.address,
      address: settlementContract,
      abi: BILATERAL_SETTLEMENT_ABI,
      functionName: "settle",
      args: [intentA, agentEnvelope.signature as Hex, intentB, mmEnvelope.signature as Hex],
    });

    enqueueSimulatedQuote(context, quoteId);
  } catch (error) {
    return failSimulation(
      context,
      quoteId,
      bundle.request.requestId,
      "simulation_failed",
      "Simulation failed",
      false,
      errorMessage(error, "simulateContract failed"),
    );
  }
}

function failSimulation(
  context: RelayerContext,
  quoteId: string,
  requestId: string,
  code: "policy_failed" | "nonce_stale" | "quote_expired" | "simulation_failed",
  message: string,
  retryable: boolean,
  detail?: string,
): void {
  const bundle = getQuoteBundleByQuoteId(context.db, quoteId);
  if (!bundle) {
    return;
  }

  appendFailure(context.db, {
    jobId: quoteId,
    requestId,
    failure: failure(code, message, retryable),
    occurredAt: nowInSeconds(),
    detail,
  });

  if (bundle.request.state === "simulating") {
    transitionRequestState(context.db, bundle.request, "failed");
    releasePairLockForQuoteId(context.db, quoteId);
  }
}
