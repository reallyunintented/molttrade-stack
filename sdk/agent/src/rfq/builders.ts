import type {
  AcceptedQuote,
  FirmQuote,
  RFQRequest,
  SignedIntentEnvelope,
} from "@molttrade/api/src/schemas.js";
import { AcceptedQuoteSchema } from "@molttrade/api/src/schemas.js";

import { generateRequestId, signRFQRequest, signSettlementIntentEnvelope } from "../eip712.js";
import { netAmountAfterFee } from "../fees.js";
import type { TypedDataSigner } from "../signers.js";

export interface CreateRFQRequestInput {
  requestId?: `0x${string}`;
  chainId: number;
  settlementContract: `0x${string}`;
  agentOwner: `0x${string}`;
  sellToken: `0x${string}`;
  buyToken: `0x${string}`;
  sellAmount: string;
  minBuyAmount: string;
  createdAt?: number;
  expiresAt?: number;
  ttlSeconds?: number;
}

export async function createRFQRequest(
  input: CreateRFQRequestInput,
  signer: TypedDataSigner,
): Promise<RFQRequest> {
  const createdAt = input.createdAt ?? Math.floor(Date.now() / 1000);
  const expiresAt = input.expiresAt ?? createdAt + (input.ttlSeconds ?? 60);

  return signRFQRequest(
    {
      requestId: input.requestId ?? generateRequestId(),
      chainId: input.chainId,
      settlementContract: input.settlementContract,
      agentOwner: input.agentOwner,
      sellToken: input.sellToken,
      buyToken: input.buyToken,
      sellAmount: input.sellAmount,
      minBuyAmount: input.minBuyAmount,
      createdAt,
      expiresAt,
    },
    signer,
  );
}

export interface BuildAcceptedQuoteInput {
  quoteId: string;
  chainId: number;
  settlementContract: string;
  intent: SignedIntentEnvelope["intent"];
}

export async function createAcceptedQuote(
  input: BuildAcceptedQuoteInput,
  signer: TypedDataSigner,
): Promise<AcceptedQuote> {
  const agentSignedIntent = await signSettlementIntentEnvelope(
    {
      chainId: input.chainId,
      settlementContract: input.settlementContract,
      intent: input.intent,
    },
    signer,
  );

  return AcceptedQuoteSchema.parse({
    quoteId: input.quoteId,
    agentSignedIntent,
  });
}

export async function buildAcceptedQuoteFromFirmQuote(
  args: {
    firmQuote: FirmQuote;
    agentOwner: string;
    sellToken: string;
    sellAmount: string;
    buyToken: string;
    nonce: string;
    policyNonce: string;
    maxFeeBps: string;
    deadline?: number;
  },
  signer: TypedDataSigner,
): Promise<AcceptedQuote> {
  const makerIntent = args.firmQuote.mmSignedIntent.intent;

  return createAcceptedQuote(
    {
      quoteId: args.firmQuote.quoteId,
      chainId: args.firmQuote.mmSignedIntent.chainId,
      settlementContract: args.firmQuote.mmSignedIntent.settlementContract,
      intent: {
        owner: args.agentOwner,
        sellToken: args.sellToken,
        sellAmount: args.sellAmount,
        buyToken: args.buyToken,
        minBuyAmount: netAmountAfterFee(
          BigInt(makerIntent.sellAmount),
          BigInt(args.maxFeeBps),
        ).toString(),
        counterparty: args.firmQuote.mmOwner as `0x${string}`,
        nonce: args.nonce,
        deadline:
          args.deadline ??
          Math.min(args.firmQuote.expiresAt, args.firmQuote.mmSignedIntent.intent.deadline),
        policyNonce: args.policyNonce,
        maxFeeBps: args.maxFeeBps,
      },
    },
    signer,
  );
}
