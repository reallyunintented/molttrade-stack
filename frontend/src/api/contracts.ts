const MAX_UINT256 = 2n ** 256n - 1n;

/** The contract has no "0 = unlimited" for budgets; unlimited is this explicit value. */
export const UNLIMITED_SELL_BUDGET = MAX_UINT256.toString();

export function isValidSellBudget(value: string | undefined): value is string {
  return value !== undefined && /^[1-9]\d*$/.test(value) && BigInt(value) <= MAX_UINT256;
}

export function describeSellBudget(value: string | undefined): string {
  if (!isValidSellBudget(value)) {
    return "no total budget set";
  }
  return value === UNLIMITED_SELL_BUDGET ? "UNLIMITED in total" : `${value} smallest units in total`;
}

/**
 * Minimal PolicyRegistry ABI — only the functions used by the dashboard.
 *
 * PolicyConfig struct: { agent: address, validUntil: uint64 }
 * PolicyAddresses struct: { allowedSellTokens: address[], maxSellAmountsPerToken: uint256[], totalSellBudgetsPerToken: uint256[], allowedBuyTokens: address[], allowedCounterparties: address[] }
 */
export const POLICY_REGISTRY_ABI = [
  {
    name: "setPolicy",
    type: "function",
    inputs: [
      {
        name: "config",
        type: "tuple",
        components: [
          { name: "agent", type: "address" },
          { name: "validUntil", type: "uint64" },
        ],
      },
      {
        name: "addrs",
        type: "tuple",
        components: [
          { name: "allowedSellTokens", type: "address[]" },
          { name: "maxSellAmountsPerToken", type: "uint256[]" },
          { name: "totalSellBudgetsPerToken", type: "uint256[]" },
          { name: "allowedBuyTokens", type: "address[]" },
          { name: "allowedCounterparties", type: "address[]" },
        ],
      },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "pausePolicy",
    type: "function",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "unpausePolicy",
    type: "function",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "revokePolicy",
    type: "function",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "policyNonce",
    type: "function",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
] as const;
