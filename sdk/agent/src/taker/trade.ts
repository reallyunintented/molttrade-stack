import type { AcceptedQuote, FirmQuote, RFQRequest, RFQStatus } from "@molttrade/api/src/schemas.js";
import type { Address } from "viem";

import type { MinimalPublicClient } from "../chain/reads.js";
import { assertSellBudget, readPolicyNonce, readSettlementFeeConfig } from "../chain/reads.js";
import type { IntentNonceAllocator } from "../nonce.js";
import { buildAcceptedQuoteFromFirmQuote, createRFQRequest } from "../rfq/builders.js";
import type { RfqClient } from "../rfq/client.js";
import type { TypedDataSigner } from "../signers.js";

export interface TakerTradeInput {
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
  minBuyAmount: bigint;
  targetPeer: Address;
  /** RFQ lifetime in seconds. Default 60. */
  ttlSeconds?: number;
}

export interface TakerTradeConfig {
  agentOwner: Address;
  chainId: number;
  settlementContract: Address;
  policyRegistry: Address;
  signer: TypedDataSigner;
  publicClient: MinimalPublicClient;
  nonceAllocator: IntentNonceAllocator;
  rfqClient: RfqClient;
}

export interface TakerTradeResult {
  request: RFQRequest;
  firmQuote: FirmQuote;
  acceptedQuote: AcceptedQuote;
  acceptedStatus: RFQStatus;
}

/**
 * Run a complete taker trade flow:
 * Throws SellBudgetExceededError, before signing, when the trade does not fit in the
 * owner's sell budget.
 *
 *   1. Creates and signs the RFQ request
 *   2. Submits to the relayer (POST /peers/{targetPeer}/rfq)
 *   3. Reads settlement nonce and policy nonce from chain
 *   4. Builds and signs the accepted quote
 *   5. Accepts the quote (POST /rfq/{quoteId}/accept)
 *
 * Does NOT poll for terminal status — call rfqClient.waitForTerminalStatus
 * on the returned firmQuote.quoteId after this returns.
 */
export async function runTrade(
  input: TakerTradeInput,
  config: TakerTradeConfig,
): Promise<TakerTradeResult> {
  const checkBudget = () =>
    assertSellBudget(
      config.publicClient,
      config.settlementContract,
      config.agentOwner,
      input.sellToken,
      input.sellAmount,
    );

  await checkBudget();
  const request = await createRFQRequest(
    {
      chainId: config.chainId,
      settlementContract: config.settlementContract,
      agentOwner: config.agentOwner,
      sellToken: input.sellToken,
      buyToken: input.buyToken,
      sellAmount: input.sellAmount.toString(),
      minBuyAmount: input.minBuyAmount.toString(),
      ttlSeconds: input.ttlSeconds ?? 60,
    },
    config.signer,
  );

  const rfqStatus = await config.rfqClient.submitRFQ(request, input.targetPeer);
  const firmQuote = await config.rfqClient.waitForQuote(rfqStatus.quoteId);

  // Again, because the budget can shrink while waiting for the quote.
  await checkBudget();
  const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
    readPolicyNonce(config.publicClient, config.policyRegistry, config.agentOwner),
    config.nonceAllocator.allocate(),
    readSettlementFeeConfig(config.publicClient, config.settlementContract),
  ]);

  const acceptedQuote = await buildAcceptedQuoteFromFirmQuote(
    {
      firmQuote,
      agentOwner: config.agentOwner,
      sellToken: input.sellToken,
      sellAmount: input.sellAmount.toString(),
      buyToken: input.buyToken,
      nonce: settlementNonce.toString(),
      policyNonce: policyNonce.toString(),
      maxFeeBps: feeConfig.feeBps.toString(),
    },
    config.signer,
  );

  const acceptedStatus = await config.rfqClient.acceptQuote(acceptedQuote);

  return { request, firmQuote, acceptedQuote, acceptedStatus };
}
