// Session 5 setup: deploys a 6-decimal MockERC20 (tokenC) for cross-decimal testing.
// Also updates taker and maker policies to include tokenC.
// Run once before starting session 5.
// Prints the tokenC address.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"));

const RPC_URL = manifest.rpcUrl ?? "http://127.0.0.1:8545";
const CHAIN_ID = manifest.chainId ?? 8453;
const SETTLEMENT_CONTRACT = manifest.contracts.settlementContract ?? "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512";
const POLICY_REGISTRY = manifest.contracts.policyRegistry ?? "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const TOKEN_A = manifest.contracts.tokenA;
const TOKEN_B = manifest.contracts.tokenB;

const ANVIL_DEPLOYER_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const DEPLOYER_PK = process.env.DEPLOYER_PRIVATE_KEY ?? ANVIL_DEPLOYER_PK;
const TAKER_PK = manifest.accounts.takerOwner.privateKey;
const MAKER_PK = manifest.accounts.makerOwner.privateKey;
const TAKER_ADDR = manifest.accounts.takerOwner.address;
const MAKER_ADDR = manifest.accounts.makerOwner.address;
const TAKER_SIGNER = manifest.accounts.takerSigner.address;
const MAKER_SIGNER = manifest.accounts.makerSigner.address;

const rpcHostname = new URL(RPC_URL).hostname;
const isLocalRpc = rpcHostname === "127.0.0.1" || rpcHostname === "localhost";
if (DEPLOYER_PK === ANVIL_DEPLOYER_PK && !isLocalRpc) {
  throw new Error(
    "Refusing to use the Anvil default deployer key against a non-local RPC_URL. " +
      "Set DEPLOYER_PRIVATE_KEY explicitly for hosted chains.",
  );
}

const chain = { id: CHAIN_ID, name: "local", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC_URL] } } };
const transport = http(RPC_URL);
const publicClient = createPublicClient({ chain, transport });
const deployerClient = createWalletClient({ account: privateKeyToAccount(DEPLOYER_PK), chain, transport });
const takerClient = createWalletClient({ account: privateKeyToAccount(TAKER_PK), chain, transport });
const makerClient = createWalletClient({ account: privateKeyToAccount(MAKER_PK), chain, transport });

// Load MockERC20 artifact
const artifactPath = resolve(__dir, "../../../out/MockERC20.sol/MockERC20.json");
const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
const bytecode = artifact.bytecode.object;

const ERC20_ABI = [
  { name: "mint", type: "function", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [], stateMutability: "nonpayable" },
  { name: "approve", type: "function", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }], stateMutability: "nonpayable" },
  { name: "balanceOf", type: "function", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }], stateMutability: "view" },
];

// Total the agent may sell of tokenA, tokenB (18 decimals) and tokenC (6 decimals).
// Keep in sync with session5-sync-policy.mjs.
const SELL_BUDGETS = [1_000_000n * 10n ** 18n, 1_000_000n * 10n ** 18n, 1_000_000n * 10n ** 6n];

const POLICY_ABI = [
  {
    name: "setPolicy",
    type: "function",
    inputs: [
      { name: "config", type: "tuple", components: [
        { name: "agent", type: "address" },
        { name: "validUntil", type: "uint64" },
      ]},
      { name: "addrs", type: "tuple", components: [
        { name: "allowedSellTokens", type: "address[]" },
        { name: "maxSellAmountsPerToken", type: "uint256[]" },
        { name: "totalSellBudgetsPerToken", type: "uint256[]" },
        { name: "allowedBuyTokens", type: "address[]" },
        { name: "allowedCounterparties", type: "address[]" },
      ]},
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
];

async function waitFor(hash) {
  return publicClient.waitForTransactionReceipt({ hash });
}

// 1. Deploy tokenC (6 decimals = "USDC6")
console.log("Deploying tokenC (6 dec)...");
const deployHash = await deployerClient.deployContract({
  abi: artifact.abi,
  bytecode: bytecode.startsWith("0x") ? bytecode : `0x${bytecode}`,
  args: ["USDC6", "USDC6", 6],
});
const deployReceipt = await waitFor(deployHash);
const tokenC = deployReceipt.contractAddress;
console.log("tokenC deployed at:", tokenC);

// 2. Mint tokenC to taker: 10_000 tokens (10000 * 10^6 = 10_000_000_000 raw)
const unit6 = 10n ** 6n;
const mintHash = await deployerClient.writeContract({
  address: tokenC,
  abi: ERC20_ABI,
  functionName: "mint",
  args: [TAKER_ADDR, 10_000n * unit6],
});
await waitFor(mintHash);
console.log("Minted 10000 tokenC to taker");

// 3. Approve settlement contract for tokenC from taker
const approveHash = await takerClient.writeContract({
  address: tokenC,
  abi: ERC20_ABI,
  functionName: "approve",
  args: [SETTLEMENT_CONTRACT, 2n ** 256n - 1n],
});
await waitFor(approveHash);
console.log("Taker approved settlement for tokenC");

// 4. Approve settlement for tokenC from maker (in case they receive it)
const approveHash2 = await makerClient.writeContract({
  address: tokenC,
  abi: ERC20_ABI,
  functionName: "approve",
  args: [SETTLEMENT_CONTRACT, 2n ** 256n - 1n],
});
await waitFor(approveHash2);
console.log("Maker approved settlement for tokenC");

// 5. Update taker policy to include tokenC
const takerPolicyHash = await takerClient.writeContract({
  address: POLICY_REGISTRY,
  abi: POLICY_ABI,
  functionName: "setPolicy",
  args: [
    { agent: TAKER_SIGNER, validUntil: 0n },
    {
      allowedSellTokens: [TOKEN_A, TOKEN_B, tokenC],
      maxSellAmountsPerToken: [0n, 0n, 0n],
      totalSellBudgetsPerToken: SELL_BUDGETS,
      allowedBuyTokens: [TOKEN_A, TOKEN_B, tokenC],
      allowedCounterparties: [],
    },
  ],
});
await waitFor(takerPolicyHash);
console.log("Taker policy updated to include tokenC");

// 6. Update maker policy to include tokenC
const makerPolicyHash = await makerClient.writeContract({
  address: POLICY_REGISTRY,
  abi: POLICY_ABI,
  functionName: "setPolicy",
  args: [
    { agent: MAKER_SIGNER, validUntil: 0n },
    {
      allowedSellTokens: [TOKEN_A, TOKEN_B, tokenC],
      maxSellAmountsPerToken: [0n, 0n, 0n],
      totalSellBudgetsPerToken: SELL_BUDGETS,
      allowedBuyTokens: [TOKEN_A, TOKEN_B, tokenC],
      allowedCounterparties: [],
    },
  ],
});
await waitFor(makerPolicyHash);
console.log("Maker policy updated to include tokenC");

console.log("\nSession 5 setup complete.");
console.log("tokenC (6 dec):", tokenC);
console.log("Add to .env.local: TOKEN_C_ADDRESS=" + tokenC);
