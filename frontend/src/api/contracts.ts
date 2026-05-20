/**
 * Minimal PolicyRegistry ABI — only the functions used by the dashboard.
 *
 * PolicyConfig struct: { agent: address, validUntil: uint64 }
 * PolicyAddresses struct: { allowedSellTokens: address[], maxSellAmountsPerToken: uint256[], allowedBuyTokens: address[], allowedCounterparties: address[] }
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
