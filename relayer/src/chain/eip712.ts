import {
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";

import type {
  RFQRequest,
  SettlementIntentRef,
  SignedIntentEnvelope,
} from "../../../api/src/schemas.js";

import { asBigInt } from "../utils.js";

export const RFQ_REQUEST_TYPES = {
  RFQRequest: [
    { name: "requestId", type: "bytes32" },
    { name: "agentOwner", type: "address" },
    { name: "sellToken", type: "address" },
    { name: "sellAmount", type: "uint256" },
    { name: "buyToken", type: "address" },
    { name: "minBuyAmount", type: "uint256" },
    { name: "createdAt", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export const INTENT_TYPES = {
  SettlementIntent: [
    { name: "owner", type: "address" },
    { name: "sellToken", type: "address" },
    { name: "sellAmount", type: "uint256" },
    { name: "buyToken", type: "address" },
    { name: "minBuyAmount", type: "uint256" },
    { name: "counterparty", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "policyNonce", type: "uint256" },
    { name: "maxFeeBps", type: "uint256" },
  ],
} as const;

export function rfqRequestDomain(request: Pick<RFQRequest, "chainId" | "settlementContract">) {
  return {
    name: "MoltTradeRFQ",
    version: "1",
    chainId: request.chainId,
    verifyingContract: request.settlementContract as Address,
  } as const;
}

export function intentDomain(
  envelope: Pick<SignedIntentEnvelope, "chainId" | "settlementContract">,
) {
  return {
    name: "BilateralSettlement",
    version: "1",
    chainId: envelope.chainId,
    verifyingContract: envelope.settlementContract as Address,
  } as const;
}

export function toRFQRequestMessage(request: RFQRequest) {
  return {
    requestId: request.requestId as Hex,
    agentOwner: request.agentOwner as Address,
    sellToken: request.sellToken as Address,
    sellAmount: asBigInt(request.sellAmount),
    buyToken: request.buyToken as Address,
    minBuyAmount: asBigInt(request.minBuyAmount),
    createdAt: BigInt(request.createdAt),
    expiresAt: BigInt(request.expiresAt),
  } as const;
}

export function toIntentMessage(intent: SettlementIntentRef) {
  return {
    owner: intent.owner as Address,
    sellToken: intent.sellToken as Address,
    sellAmount: asBigInt(intent.sellAmount),
    buyToken: intent.buyToken as Address,
    minBuyAmount: asBigInt(intent.minBuyAmount),
    counterparty: intent.counterparty as Address,
    nonce: asBigInt(intent.nonce),
    deadline: BigInt(intent.deadline),
    policyNonce: asBigInt(intent.policyNonce),
    maxFeeBps: asBigInt(intent.maxFeeBps),
  } as const;
}

export function toIntentTuple(intent: SettlementIntentRef) {
  return toIntentMessage(intent);
}

export async function recoverRFQRequestSigner(request: RFQRequest): Promise<Address> {
  return recoverTypedDataAddress({
    domain: rfqRequestDomain(request),
    types: RFQ_REQUEST_TYPES,
    primaryType: "RFQRequest",
    message: toRFQRequestMessage(request),
    signature: request.requestSignature as Hex,
  });
}

export async function verifyRFQRequest(
  request: RFQRequest,
  expectedSigner: Address,
): Promise<boolean> {
  return (await recoverRFQRequestSigner(request)).toLowerCase() === expectedSigner.toLowerCase();
}

export async function recoverIntentSigner(
  envelope: SignedIntentEnvelope,
): Promise<Address> {
  return recoverTypedDataAddress({
    domain: intentDomain(envelope),
    types: INTENT_TYPES,
    primaryType: "SettlementIntent",
    message: toIntentMessage(envelope.intent),
    signature: envelope.signature as Hex,
  });
}

export async function verifyIntent(
  envelope: SignedIntentEnvelope,
  expectedSigner: Address,
): Promise<boolean> {
  return (await recoverIntentSigner(envelope)).toLowerCase() === expectedSigner.toLowerCase();
}
