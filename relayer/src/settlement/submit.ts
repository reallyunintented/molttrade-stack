import { encodeFunctionData, keccak256, type Address, type Hex } from "viem";

import { BILATERAL_SETTLEMENT_ABI } from "../chain/abis.js";
import { toIntentTuple } from "../chain/eip712.js";
import type { RelayerContext } from "../context.js";
import {
  buildFirmQuote,
  parseAcceptedQuoteRow,
  type QuoteBundle,
} from "../db/repository.js";
import { errorMessage } from "../utils.js";

export interface SubmitSettlementArgs {
  jobId: string;
  settlementContract: Address;
  intentA: {
    owner: Address;
    sellToken: Address;
    sellAmount: bigint;
    buyToken: Address;
    minBuyAmount: bigint;
    counterparty: Address;
    nonce: bigint;
    deadline: bigint;
    policyNonce: bigint;
    maxFeeBps: bigint;
  };
  sigA: Hex;
  intentB: SubmitSettlementArgs["intentA"];
  sigB: Hex;
}

export interface RawSettlementTxParams {
  to: Address;
  data: Hex;
  nonce: number;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

export function encodeSettlementCalldata(args: SubmitSettlementArgs): Hex {
  return encodeFunctionData({
    abi: BILATERAL_SETTLEMENT_ABI,
    functionName: "settle",
    args: [args.intentA, args.sigA, args.intentB, args.sigB],
  });
}

export function buildSubmitSettlementArgs(bundle: QuoteBundle): SubmitSettlementArgs {
  if (!bundle.acceptedQuote) {
    throw new Error(`Quote ${bundle.firmQuote!.quoteId} has no accepted quote`);
  }

  const accepted = parseAcceptedQuoteRow(bundle.acceptedQuote);
  const firmQuote = buildFirmQuote(bundle.firmQuote!, bundle.request);

  return {
    jobId: bundle.firmQuote!.quoteId,
    settlementContract: bundle.request.settlementContract as Address,
    intentA: toIntentTuple(accepted.agentSignedIntent.intent),
    sigA: accepted.agentSignedIntent.signature as Hex,
    intentB: toIntentTuple(firmQuote.mmSignedIntent.intent),
    sigB: firmQuote.mmSignedIntent.signature as Hex,
  };
}

export async function prepareRawSettlementTransaction(
  context: RelayerContext,
  args: SubmitSettlementArgs,
  senderNonce: number,
): Promise<RawSettlementTxParams> {
  const now = context.now();
  if (
    Number(args.intentA.deadline) <= now + context.config.CLOCK_GRACE_SECONDS ||
    Number(args.intentB.deadline) <= now + context.config.CLOCK_GRACE_SECONDS
  ) {
    throw new Error("Intent deadline is too close to submit");
  }

  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  const maxPriorityFeePerGas = await context.publicClient.estimateMaxPriorityFeePerGas();
  const latestBlock = await context.publicClient.getBlock({ blockTag: "latest" });
  const baseFeePerGas = latestBlock.baseFeePerGas ?? 0n;
  const maxFeePerGas = baseFeePerGas * 2n + maxPriorityFeePerGas;
  const data = encodeSettlementCalldata(args);
  const estimatedGas = await context.publicClient.estimateContractGas({
    account: account.address,
    address: args.settlementContract,
    abi: BILATERAL_SETTLEMENT_ABI,
    functionName: "settle",
    args: [args.intentA, args.sigA, args.intentB, args.sigB],
  });

  return {
    to: args.settlementContract,
    data,
    nonce: senderNonce,
    gasLimit: (estimatedGas * 120n) / 100n,
    maxFeePerGas,
    maxPriorityFeePerGas,
  };
}

export async function signRawSettlementTransaction(
  context: RelayerContext,
  params: RawSettlementTxParams,
): Promise<{ signedTx: Hex; txHash: Hex }> {
  const account = context.walletClient.account;
  if (!account) {
    throw new Error("Wallet client account is not configured");
  }

  const signedTx = (await context.walletClient.signTransaction({
    account,
    to: params.to,
    data: params.data,
    nonce: params.nonce,
    gas: params.gasLimit,
    maxFeePerGas: params.maxFeePerGas,
    maxPriorityFeePerGas: params.maxPriorityFeePerGas,
    chainId: context.config.CHAIN_ID,
    type: "eip1559",
  })) as Hex;

  return {
    signedTx,
    txHash: keccak256(signedTx),
  };
}

export async function resendStoredAttempt(
  context: RelayerContext,
  params: RawSettlementTxParams,
): Promise<{ txHash: Hex; submittedAt: number }> {
  const signed = await signRawSettlementTransaction(context, params);
  try {
    await context.publicClient.sendRawTransaction({
      serializedTransaction: signed.signedTx,
    });
  } catch (error) {
    const message = errorMessage(error, "sendRawTransaction failed").toLowerCase();
    if (!message.includes("already known")) {
      throw error;
    }
  }

  return {
    txHash: signed.txHash,
    submittedAt: context.now(),
  };
}
