import {
  MMFirmQuoteSchema,
  RFQRequestSchema,
  type MMFirmQuote,
  type RFQRequest,
} from "@molttrade/api/src/schemas.js";
import type { Address } from "viem";

import type { MinimalPublicClient } from "../chain/reads.js";
import { assertSellBudget, readPolicyNonce, readSettlementFeeConfig } from "../chain/reads.js";
import { signSettlementIntentEnvelope } from "../eip712.js";
import { SellBudgetExceededError } from "../errors.js";
import type { TypedDataSigner } from "../signers.js";
import { MakerBusyError, type QuoteReservationManager, type Reservation } from "./nonce.js";
import type { BoundedQuoteDecision, BoundedQuoteStrategy } from "./strategy.js";

export interface MakerHandlerConfig {
  owner: Address;
  signer: TypedDataSigner;
  chainId: number;
  settlementContract: Address;
  policyRegistry: Address;
  publicClient: MinimalPublicClient;
  nonceManager: QuoteReservationManager;
  quoteStrategy: BoundedQuoteStrategy;
}

/**
 * Build a signed maker quote given a pre-allocated nonce and deadline.
 * Reads policyNonce from chain. Does not touch the nonce manager.
 * Throws SellBudgetExceededError when the quote does not fit in the owner's sell budget.
 */
export async function buildMakerQuote(
  request: RFQRequest,
  decision: BoundedQuoteDecision,
  nonce: bigint,
  deadline: number,
  config: Omit<MakerHandlerConfig, "nonceManager" | "quoteStrategy">,
): Promise<MMFirmQuote> {
  await assertSellBudget(
    config.publicClient,
    config.settlementContract,
    config.owner,
    request.buyToken as Address,
    decision.sellAmount,
  );
  const [policyNonce, feeConfig] = await Promise.all([
    readPolicyNonce(
      config.publicClient,
      config.policyRegistry,
      config.owner,
    ),
    readSettlementFeeConfig(config.publicClient, config.settlementContract),
  ]);

  const mmSignedIntent = await signSettlementIntentEnvelope(
    {
      chainId: config.chainId,
      settlementContract: config.settlementContract,
      intent: {
        owner: config.owner,
        sellToken: request.buyToken,
        sellAmount: decision.sellAmount.toString(),
        buyToken: request.sellToken,
        minBuyAmount: (decision.minBuyAmount ?? BigInt(request.sellAmount)).toString(),
        counterparty: request.agentOwner as Address,
        nonce: nonce.toString(),
        deadline,
        policyNonce: policyNonce.toString(),
        maxFeeBps: feeConfig.feeBps.toString(),
      },
    },
    config.signer,
  );

  return MMFirmQuoteSchema.parse({
    requestId: request.requestId,
    mmSignedIntent,
  });
}

/**
 * Framework-agnostic HTTP handler for POST /mm/rfq.
 *
 * Usage with Hono:
 *   app.post('/mm/rfq', (c) => handleMakerRFQRequest(c.req.raw, config))
 *
 * Quote build is transactional: reserve() → build → commit(); cancel() on any
 * post-reserve error. A second concurrent request while a live quote exists
 * returns 503 immediately without touching the nonce.
 */
export async function handleMakerRFQRequest(
  httpRequest: Request,
  config: MakerHandlerConfig,
): Promise<Response> {
  const body = await httpRequest.json().catch(() => null);
  const parsed = RFQRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(400, {
      code: "intent_mismatch",
      message: "Invalid RFQ request body",
      retryable: false,
    });
  }

  // Validate chain and settlement contract before touching the nonce manager.
  if (parsed.data.chainId !== config.chainId) {
    return jsonResponse(422, {
      code: "policy_failed",
      message: "RFQ chainId does not match this maker",
      retryable: false,
    });
  }
  if (parsed.data.settlementContract.toLowerCase() !== config.settlementContract.toLowerCase()) {
    return jsonResponse(422, {
      code: "policy_failed",
      message: "RFQ settlementContract does not match this maker",
      retryable: false,
    });
  }

  let decision: BoundedQuoteDecision | null;
  try {
    const feeConfig = await readSettlementFeeConfig(
      config.publicClient,
      config.settlementContract,
    );
    decision = await config.quoteStrategy(parsed.data, feeConfig);
  } catch {
    return jsonResponse(503, {
      code: "no_maker_available",
      message: "Quote strategy error",
      retryable: true,
    });
  }
  if (!decision) {
    return jsonResponse(503, {
      code: "no_maker_available",
      message: "Quote strategy declined",
      retryable: true,
    });
  }

  const deadline = decision.deadline ?? parsed.data.expiresAt;

  let reservation: Reservation;
  try {
    reservation = await config.nonceManager.reserve(deadline);
  } catch (err) {
    if (err instanceof MakerBusyError) {
      return jsonResponse(503, {
        code: "no_maker_available",
        message: err.message,
        retryable: true,
      });
    }
    return jsonResponse(503, {
      code: "no_maker_available",
      message: "Nonce reservation failed",
      retryable: true,
    });
  }

  let quote: MMFirmQuote;
  try {
    quote = await buildMakerQuote(parsed.data, decision, reservation.nonce, deadline, config);
    config.nonceManager.commit(reservation);
  } catch (err) {
    config.nonceManager.cancel(reservation);
    if (err instanceof SellBudgetExceededError) {
      return jsonResponse(503, {
        code: "no_maker_available",
        message: "Not enough sell budget left for this quote",
        retryable: false,
      });
    }
    return jsonResponse(503, {
      code: "no_maker_available",
      message: "Quote build failed",
      retryable: true,
    });
  }

  return jsonResponse(200, quote);
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
