import type { Address } from "viem";

export interface SettlementFeeConfig {
  feeBps: bigint;
  feeRecipient: Address;
}

const BPS_DENOMINATOR = 10_000n;

export function feeAmount(amount: bigint, feeBps: bigint): bigint {
  return (amount * feeBps) / BPS_DENOMINATOR;
}

export function netAmountAfterFee(amount: bigint, feeBps: bigint): bigint {
  return amount - feeAmount(amount, feeBps);
}

export function grossUpForFee(minNetAmount: bigint, feeBps: bigint): bigint {
  if (feeBps === 0n) {
    return minNetAmount;
  }

  const denominator = BPS_DENOMINATOR - feeBps;
  return (minNetAmount * BPS_DENOMINATOR + denominator - 1n) / denominator;
}
