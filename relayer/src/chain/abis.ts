export const SETTLEMENT_INTENT_COMPONENTS = [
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
] as const;

export const BILATERAL_SETTLEMENT_ABI = [
  {
    name: "feeBps",
    type: "function",
    inputs: [],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
  {
    name: "feeRecipient",
    type: "function",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    name: "nonces",
    type: "function",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
  {
    name: "remainingSellBudget",
    type: "function",
    inputs: [
      { name: "owner", type: "address" },
      { name: "token", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
  {
    name: "intentDigest",
    type: "function",
    inputs: [{ name: "intent", type: "tuple", components: SETTLEMENT_INTENT_COMPONENTS }],
    outputs: [{ type: "bytes32" }],
    stateMutability: "view",
  },
  {
    name: "settle",
    type: "function",
    inputs: [
      { name: "intentA", type: "tuple", components: SETTLEMENT_INTENT_COMPONENTS },
      { name: "sigA", type: "bytes" },
      { name: "intentB", type: "tuple", components: SETTLEMENT_INTENT_COMPONENTS },
      { name: "sigB", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    anonymous: false,
    type: "event",
    name: "Settled",
    inputs: [
      { indexed: true, name: "ownerA", type: "address" },
      { indexed: true, name: "ownerB", type: "address" },
      { indexed: false, name: "tokenA", type: "address" },
      { indexed: false, name: "tokenB", type: "address" },
      { indexed: false, name: "amountA", type: "uint256" },
      { indexed: false, name: "amountB", type: "uint256" },
      { indexed: false, name: "feeAmountA", type: "uint256" },
      { indexed: false, name: "feeAmountB", type: "uint256" },
      { indexed: false, name: "feeRecipient", type: "address" },
      { indexed: false, name: "feeBps", type: "uint256" },
    ],
  },
] as const;

export const POLICY_REGISTRY_ABI = [
  {
    name: "activeAgent",
    type: "function",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
  {
    name: "policyNonce",
    type: "function",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
] as const;
