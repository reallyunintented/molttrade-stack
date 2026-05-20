import { createPublicClient, http } from "viem";
import type { Config } from "../config.js";

const POLICY_REGISTRY_ABI = [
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

export interface ChainClient {
  readActiveAgent(ownerAddress: string): Promise<string>;
  readPolicyNonce(ownerAddress: string): Promise<number>;
}

export function createChainClient(config: Config): ChainClient {
  const client = createPublicClient({ transport: http(config.RPC_URL) });
  const registry = config.POLICY_REGISTRY as `0x${string}`;

  return {
    async readActiveAgent(ownerAddress: string): Promise<string> {
      const result = await client.readContract({
        address: registry,
        abi: POLICY_REGISTRY_ABI,
        functionName: "activeAgent",
        args: [ownerAddress as `0x${string}`],
      });
      return (result as string).toLowerCase();
    },

    async readPolicyNonce(ownerAddress: string): Promise<number> {
      const result = await client.readContract({
        address: registry,
        abi: POLICY_REGISTRY_ABI,
        functionName: "policyNonce",
        args: [ownerAddress as `0x${string}`],
      });
      return Number(result as bigint);
    },
  };
}
