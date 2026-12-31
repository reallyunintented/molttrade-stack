import type { Address } from "viem";

import { SellBudgetExceededError } from "../errors.js";
import { BILATERAL_SETTLEMENT_ABI, POLICY_REGISTRY_ABI } from "./abis.js";

const ERC20_DECIMALS_ABI = [
  {
    type: "function",
    name: "decimals",
    inputs: [],
    outputs: [{ type: "uint8" }],
    stateMutability: "view",
  },
] as const;

const AGGREGATOR_V3_ABI = [
  {
    type: "function",
    name: "decimals",
    inputs: [],
    outputs: [{ type: "uint8" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "latestRoundData",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
    stateMutability: "view",
  },
] as const;

export type MinimalPublicClient = {
  readContract(args: unknown): Promise<unknown>;
};

export async function readTokenDecimals(
  publicClient: MinimalPublicClient,
  tokenAddress: Address,
): Promise<number> {
  return (await publicClient.readContract({
    address: tokenAddress,
    abi: ERC20_DECIMALS_ABI,
    functionName: "decimals",
    args: [],
  })) as number;
}

export async function readSettlementNonce(
  publicClient: MinimalPublicClient,
  settlementContract: Address,
  owner: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: settlementContract,
    abi: BILATERAL_SETTLEMENT_ABI,
    functionName: "nonces",
    args: [owner],
  })) as bigint;
}

/** What the owner's agent may still sell of `token` under the current policy. */
export async function readRemainingSellBudget(
  publicClient: MinimalPublicClient,
  settlementContract: Address,
  owner: Address,
  token: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: settlementContract,
    abi: BILATERAL_SETTLEMENT_ABI,
    functionName: "remainingSellBudget",
    args: [owner, token],
  })) as bigint;
}

/** Throws when a trade would not fit in the budget, so nothing is signed for it. */
export async function assertSellBudget(
  publicClient: MinimalPublicClient,
  settlementContract: Address,
  owner: Address,
  sellToken: Address,
  sellAmount: bigint,
): Promise<void> {
  const remaining = await readRemainingSellBudget(
    publicClient,
    settlementContract,
    owner,
    sellToken,
  );
  if (sellAmount > remaining) {
    throw new SellBudgetExceededError(sellToken, sellAmount, remaining);
  }
}

export async function readPolicyNonce(
  publicClient: MinimalPublicClient,
  policyRegistry: Address,
  owner: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: policyRegistry,
    abi: POLICY_REGISTRY_ABI,
    functionName: "policyNonce",
    args: [owner],
  })) as bigint;
}

export async function readSettlementFeeConfig(
  publicClient: MinimalPublicClient,
  settlementContract: Address,
): Promise<{ feeBps: bigint; feeRecipient: Address }> {
  const [feeBps, feeRecipient] = await Promise.all([
    publicClient.readContract({
      address: settlementContract,
      abi: BILATERAL_SETTLEMENT_ABI,
      functionName: "feeBps",
      args: [],
    }),
    publicClient.readContract({
      address: settlementContract,
      abi: BILATERAL_SETTLEMENT_ABI,
      functionName: "feeRecipient",
      args: [],
    }),
  ]);

  return {
    feeBps: feeBps as bigint,
    feeRecipient: feeRecipient as Address,
  };
}

export async function readAggregatorDecimals(
  publicClient: MinimalPublicClient,
  feedAddress: Address,
): Promise<number> {
  return (await publicClient.readContract({
    address: feedAddress,
    abi: AGGREGATOR_V3_ABI,
    functionName: "decimals",
    args: [],
  })) as number;
}

export async function readAggregatorLatestRoundData(
  publicClient: MinimalPublicClient,
  feedAddress: Address,
): Promise<{ answer: bigint; updatedAt: number }> {
  const result = (await publicClient.readContract({
    address: feedAddress,
    abi: AGGREGATOR_V3_ABI,
    functionName: "latestRoundData",
    args: [],
  })) as
    | {
        answer: bigint;
        updatedAt: bigint;
      }
    | readonly [bigint, bigint, bigint, bigint, bigint];

  if (Array.isArray(result)) {
    return {
      answer: result[1],
      updatedAt: Number(result[3]),
    };
  }

  const objectResult = result as { answer: bigint; updatedAt: bigint };
  return {
    answer: objectResult.answer,
    updatedAt: Number(objectResult.updatedAt),
  };
}
