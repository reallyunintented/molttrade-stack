import { MMFirmQuoteSchema, type MMFirmQuote, type RFQRequest } from "@molttrade/api/src/schemas.js";

import { signSettlementIntentEnvelope } from "../eip712.js";
import type { TypedDataSigner } from "../signers.js";

export interface OpenClawQuoteDecision {
  sellAmount: string;
  minBuyAmount: string;
  nonce: string;
  policyNonce: string;
  deadline: number;
  maxFeeBps: string;
}

export interface OpenClawQuoteResponder {
  handleRFQ(request: RFQRequest): Promise<MMFirmQuote>;
}

export function createOpenClawQuoteResponder(args: {
  makerOwner: `0x${string}`;
  signer: TypedDataSigner;
  quoteStrategy: (request: RFQRequest) => Promise<OpenClawQuoteDecision | null> | OpenClawQuoteDecision | null;
}): OpenClawQuoteResponder {
  return {
    async handleRFQ(request) {
      const decision = await args.quoteStrategy(request);
      if (!decision) {
        throw new Error("Quote strategy declined the RFQ");
      }

      const mmSignedIntent = await signSettlementIntentEnvelope(
        {
          chainId: request.chainId,
          settlementContract: request.settlementContract,
          intent: {
            owner: args.makerOwner,
            sellToken: request.buyToken,
            sellAmount: decision.sellAmount,
            buyToken: request.sellToken,
            minBuyAmount: decision.minBuyAmount,
            counterparty: request.agentOwner,
            nonce: decision.nonce,
            deadline: decision.deadline,
            policyNonce: decision.policyNonce,
            maxFeeBps: decision.maxFeeBps,
          },
        },
        args.signer,
      );

      return MMFirmQuoteSchema.parse({
        requestId: request.requestId,
        mmSignedIntent,
      });
    },
  };
}
