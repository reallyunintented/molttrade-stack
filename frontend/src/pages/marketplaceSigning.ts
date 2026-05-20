import {
  SignedIntentEnvelopeSchema,
  type SettlementIntentRef,
  type SignedIntentEnvelope,
} from "@molttrade/api/src/schemas.js";
import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
  type Address,
} from "viem";

import { POLICY_REGISTRY_ABI } from "../api/contracts";
import type { MarketplaceOffer } from "../api/marketplace-types";

const SETTLEMENT_INTENT_TYPES = {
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

const SETTLEMENT_INTENT_COMPONENTS = [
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

const BILATERAL_SETTLEMENT_ABI = [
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
] as const;

const MOCK_POLICY_REGISTRY = "0x0000000000000000000000000000000000000001";
const MOCK_SETTLEMENT_CONTRACT = "0x1000000000000000000000000000000000000001";
const MOCK_RPC_URL = "http://127.0.0.1:8545";

export type ChainConfig = {
  chainId: number;
  rpcUrl: string;
  policyRegistry: `0x${string}`;
  settlementContract: `0x${string}`;
};

interface EthereumProvider {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
}

function intentDomain(
  envelope: Pick<SignedIntentEnvelope, "chainId" | "settlementContract">,
) {
  return {
    name: "BilateralSettlement",
    version: "1",
    chainId: envelope.chainId,
    verifyingContract: envelope.settlementContract as Address,
  } as const;
}

function toIntentMessage(intent: SettlementIntentRef) {
  return {
    owner: intent.owner as Address,
    sellToken: intent.sellToken as Address,
    sellAmount: BigInt(intent.sellAmount),
    buyToken: intent.buyToken as Address,
    minBuyAmount: BigInt(intent.minBuyAmount),
    counterparty: intent.counterparty as Address,
    nonce: BigInt(intent.nonce),
    deadline: BigInt(intent.deadline),
    policyNonce: BigInt(intent.policyNonce),
    maxFeeBps: BigInt(intent.maxFeeBps),
  } as const;
}

async function readPolicyNonce(
  publicClient: ReturnType<typeof createPublicClient>,
  policyRegistry: Address,
  ownerAddress: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: policyRegistry,
    abi: POLICY_REGISTRY_ABI,
    functionName: "policyNonce",
    args: [ownerAddress],
  })) as bigint;
}

async function readSettlementNonce(
  publicClient: ReturnType<typeof createPublicClient>,
  settlementContract: Address,
  ownerAddress: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: settlementContract,
    abi: BILATERAL_SETTLEMENT_ABI,
    functionName: "nonces",
    args: [ownerAddress],
  })) as bigint;
}

async function readSettlementFeeConfig(
  publicClient: ReturnType<typeof createPublicClient>,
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

export async function loadMarketplaceChainConfig(isLive: boolean): Promise<ChainConfig> {
  if (!isLive) {
    return {
      chainId: 8453,
      rpcUrl: MOCK_RPC_URL,
      policyRegistry: MOCK_POLICY_REGISTRY as `0x${string}`,
      settlementContract: MOCK_SETTLEMENT_CONTRACT as `0x${string}`,
    };
  }

  const networkUrl = import.meta.env.VITE_NETWORK_URL as string | undefined;
  if (!networkUrl) {
    throw new Error("Missing VITE_NETWORK_URL for live marketplace signing");
  }

  const response = await fetch(`${networkUrl}/chain-config`);
  const raw = (await response.json().catch(() => null)) as Partial<ChainConfig> | null;
  if (!response.ok || !raw) {
    throw new Error("Unable to load chain config");
  }
  if (
    typeof raw.chainId !== "number" ||
    typeof raw.rpcUrl !== "string" ||
    typeof raw.policyRegistry !== "string" ||
    typeof raw.settlementContract !== "string"
  ) {
    throw new Error("Invalid chain config response");
  }

  return {
    chainId: raw.chainId,
    rpcUrl: raw.rpcUrl,
    policyRegistry: raw.policyRegistry as `0x${string}`,
    settlementContract: raw.settlementContract as `0x${string}`,
  };
}

export async function signMarketplaceIntent(args: {
  ownerAddress: string;
  counterpartyAddress: string;
  offer: MarketplaceOffer;
  chainConfig: ChainConfig;
  isLive: boolean;
}): Promise<SignedIntentEnvelope> {
  const envelope = {
    chainId: args.chainConfig.chainId,
    settlementContract: args.chainConfig.settlementContract,
    intent: {
      owner: args.ownerAddress as `0x${string}`,
      sellToken: args.offer.sellToken as `0x${string}`,
      sellAmount: args.offer.sellAmount,
      buyToken: args.offer.buyToken as `0x${string}`,
      minBuyAmount: args.offer.minBuyAmount,
      counterparty: args.counterpartyAddress as `0x${string}`,
      nonce: "0",
      deadline: args.offer.deadline,
      policyNonce: "0",
      maxFeeBps: "0",
    },
  };

  if (!args.isLive) {
    return SignedIntentEnvelopeSchema.parse({
      ...envelope,
      signature: `0x${"1".repeat(130)}` as `0x${string}`,
    });
  }

  const ethereum = (window as typeof window & { ethereum?: EthereumProvider }).ethereum;
  if (!ethereum) {
    throw new Error("No injected wallet available for marketplace signing");
  }

  const owner = args.ownerAddress as Address;
  const chain = defineChain({
    id: args.chainConfig.chainId,
    name: `molttrade-${args.chainConfig.chainId}`,
    network: `molttrade-${args.chainConfig.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
      default: { http: [args.chainConfig.rpcUrl] },
      public: { http: [args.chainConfig.rpcUrl] },
    },
  });
  const publicClient = createPublicClient({
    chain,
    transport: http(args.chainConfig.rpcUrl),
  });
  const walletClient = createWalletClient({
    account: owner,
    chain,
    transport: custom(ethereum),
  });
  const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
    readPolicyNonce(publicClient, args.chainConfig.policyRegistry as Address, owner),
    readSettlementNonce(publicClient, args.chainConfig.settlementContract as Address, owner),
    readSettlementFeeConfig(publicClient, args.chainConfig.settlementContract as Address),
  ]);

  const finalizedEnvelope = {
    ...envelope,
    intent: {
      ...envelope.intent,
      nonce: settlementNonce.toString(),
      policyNonce: policyNonce.toString(),
      maxFeeBps: feeConfig.feeBps.toString(),
    },
  };

  const signature = await walletClient.signTypedData({
    account: owner,
    domain: intentDomain(finalizedEnvelope),
    types: SETTLEMENT_INTENT_TYPES,
    primaryType: "SettlementIntent",
    message: toIntentMessage(finalizedEnvelope.intent),
  });

  return SignedIntentEnvelopeSchema.parse({
    ...finalizedEnvelope,
    signature,
  });
}
