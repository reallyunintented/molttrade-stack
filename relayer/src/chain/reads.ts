import type { Address } from "viem";

import { BILATERAL_SETTLEMENT_ABI, POLICY_REGISTRY_ABI } from "./abis.js";

export async function readActiveAgent(
  publicClient: { readContract: (args: unknown) => Promise<unknown> },
  policyRegistry: Address,
  owner: Address,
): Promise<Address> {
  return (await publicClient.readContract({
    address: policyRegistry,
    abi: POLICY_REGISTRY_ABI,
    functionName: "activeAgent",
    args: [owner],
  })) as Address;
}

export async function readPolicyNonce(
  publicClient: { readContract: (args: unknown) => Promise<unknown> },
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

export async function readSettlementNonce(
  publicClient: { readContract: (args: unknown) => Promise<unknown> },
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
  publicClient: { readContract: (args: unknown) => Promise<unknown> },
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

export async function readSettlementFeeConfig(
  publicClient: { readContract: (args: unknown) => Promise<unknown> },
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
