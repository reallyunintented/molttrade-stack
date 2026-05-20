import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import type { Config } from "../config.js";

export function createChainClients(config: Config) {
  const chain = defineChain({
    id: config.CHAIN_ID,
    name: `Configured-${config.CHAIN_ID}`,
    network: `configured-${config.CHAIN_ID}`,
    nativeCurrency: {
      name: "Ether",
      symbol: "ETH",
      decimals: 18,
    },
    rpcUrls: {
      default: {
        http: [config.RPC_URL],
      },
      public: {
        http: [config.RPC_URL],
      },
    },
  });

  const account = privateKeyToAccount(config.RELAYER_PRIVATE_KEY as `0x${string}`);
  const transport = http(config.RPC_URL);

  const publicClient = createPublicClient({
    chain,
    transport,
  });

  const walletClient = createWalletClient({
    account,
    chain,
    transport,
  });

  return {
    chain,
    account,
    publicClient,
    walletClient,
  };
}
