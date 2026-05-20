import { randomBytes } from "node:crypto";

import type {
  RFQRequest,
  SettlementIntentRef,
  SignedIntentEnvelope,
} from "@molttrade/api/src/schemas.js";
import { RFQRequestSchema, SignedIntentEnvelopeSchema } from "@molttrade/api/src/schemas.js";
import { recoverTypedDataAddress, type Address, type Hex } from "viem";

import type { TypedDataSigner } from "./signers.js";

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

export type UnsignedRFQRequest = Omit<RFQRequest, "requestSignature">;
export type UnsignedSignedIntentEnvelope = Omit<SignedIntentEnvelope, "signature">;

export function generateRequestId(): Hex {
  return `0x${randomBytes(32).toString("hex")}` as Hex;
}

function decimalToBigInt(value: string): bigint {
  return BigInt(value);
}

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

export function toRFQRequestMessage(request: RFQRequest | UnsignedRFQRequest) {
  return {
    requestId: request.requestId as Hex,
    agentOwner: request.agentOwner as Address,
    sellToken: request.sellToken as Address,
    sellAmount: decimalToBigInt(request.sellAmount),
    buyToken: request.buyToken as Address,
    minBuyAmount: decimalToBigInt(request.minBuyAmount),
    createdAt: BigInt(request.createdAt),
    expiresAt: BigInt(request.expiresAt),
  } as const;
}

export function toIntentMessage(intent: SettlementIntentRef) {
  return {
    owner: intent.owner as Address,
    sellToken: intent.sellToken as Address,
    sellAmount: decimalToBigInt(intent.sellAmount),
    buyToken: intent.buyToken as Address,
    minBuyAmount: decimalToBigInt(intent.minBuyAmount),
    counterparty: intent.counterparty as Address,
    nonce: decimalToBigInt(intent.nonce),
    deadline: BigInt(intent.deadline),
    policyNonce: decimalToBigInt(intent.policyNonce),
    maxFeeBps: decimalToBigInt(intent.maxFeeBps),
  } as const;
}

export async function signRFQRequest(
  request: UnsignedRFQRequest,
  signer: TypedDataSigner,
): Promise<RFQRequest> {
  const requestSignature = await signer.signTypedData({
    domain: rfqRequestDomain(request),
    types: RFQ_REQUEST_TYPES,
    primaryType: "RFQRequest",
    message: toRFQRequestMessage(request),
  });

  return RFQRequestSchema.parse({
    ...request,
    requestSignature,
  });
}

export async function signSettlementIntentEnvelope(
  envelope: UnsignedSignedIntentEnvelope,
  signer: TypedDataSigner,
): Promise<SignedIntentEnvelope> {
  const signature = await signer.signTypedData({
    domain: intentDomain(envelope),
    types: INTENT_TYPES,
    primaryType: "SettlementIntent",
    message: toIntentMessage(envelope.intent),
  });

  return SignedIntentEnvelopeSchema.parse({
    ...envelope,
    signature,
  });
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

export async function verifyRFQRequestSignature(
  request: RFQRequest,
  expectedSigner: Address,
): Promise<boolean> {
  return (await recoverRFQRequestSigner(request)).toLowerCase() === expectedSigner.toLowerCase();
}

export async function recoverSignedIntentEnvelopeSigner(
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

export async function verifySignedIntentEnvelopeSignature(
  envelope: SignedIntentEnvelope,
  expectedSigner: Address,
): Promise<boolean> {
  return (
    (await recoverSignedIntentEnvelopeSigner(envelope)).toLowerCase() ===
    expectedSigner.toLowerCase()
  );
}
