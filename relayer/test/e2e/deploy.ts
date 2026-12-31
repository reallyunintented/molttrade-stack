import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";

import { Hono } from "hono";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  http,
  type Address,
  type Account,
  type Hex,
  type PublicClient,
  type TestClient,
  type WalletClient,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";

import type {
  MMFirmQuote,
  RFQRequest,
  SettlementIntentRef,
  SignedIntentEnvelope,
} from "../../../api/src/schemas.js";
import { INTENT_TYPES, intentDomain, toIntentMessage } from "../../src/chain/eip712.js";

const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const POLICY_REGISTRY_ARTIFACT = "../../../out/PolicyRegistry.sol/PolicyRegistry.json";
const BILATERAL_SETTLEMENT_ARTIFACT = "../../../out/BilateralSettlement.sol/BilateralSettlement.json";
const MOCK_ERC20_ARTIFACT = "../../../out/MockERC20.sol/MockERC20.json";

export const MOCK_ERC20_ABI = [
  {
    type: "function",
    name: "mint",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "approve",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "balanceOf",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
] as const;

const POLICY_REGISTRY_ABI = [
  {
    type: "function",
    name: "setPolicy",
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
] as const;

// Keep in sync with services/network/scripts/local-seed.ts.
const LOCAL_SELL_BUDGET = 1_000_000n * 10n ** 18n;

export interface E2EAccounts {
  relayer: ReturnType<typeof privateKeyToAccount>;
  agentOwner: ReturnType<typeof mnemonicToAccount>;
  mmOwner: ReturnType<typeof mnemonicToAccount>;
  agentSigner: ReturnType<typeof mnemonicToAccount>;
  mmSigner: ReturnType<typeof mnemonicToAccount>;
}

export interface DeploymentFixture {
  rpcUrl: string;
  chain: ReturnType<typeof defineChain>;
  publicClient: PublicClient;
  testClient: TestClient;
  accounts: E2EAccounts;
  policyRegistry: Address;
  settlementContract: Address;
  tokenA: Address;
  tokenB: Address;
}

export interface StartedAnvil {
  process: ChildProcess;
  rpcUrl: string;
  stop(): Promise<void>;
}

export interface StartedHttpApp {
  server: Server;
  baseUrl: string;
  close(): Promise<void>;
}

export async function startAnvil(options: {
  port?: number;
  chainId?: number;
} = {}): Promise<StartedAnvil> {
  const port = options.port ?? 8555;
  const chainId = options.chainId ?? 8453;
  const rpcUrl = `http://127.0.0.1:${port}`;

  const process = spawn(
    "anvil",
    ["--port", String(port), "--chain-id", String(chainId), "--mnemonic", ANVIL_MNEMONIC],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let stderr = "";
  process.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  const chain = defineLocalChain(chainId, rpcUrl);
  const publicClient = createPublicClient({
    chain,
    transport: http(rpcUrl),
  });

  const startedAt = Date.now();
  while (Date.now() - startedAt < 10_000) {
    if (process.exitCode !== null) {
      throw new Error(`anvil exited early: ${stderr}`);
    }

    try {
      await publicClient.getBlockNumber();
      return {
        process,
        rpcUrl,
        async stop() {
          if (process.exitCode !== null) {
            return;
          }
          process.kill("SIGTERM");
          await once(process, "exit").catch(() => undefined);
        },
      };
    } catch {
      await delay(100);
    }
  }

  process.kill("SIGTERM");
  throw new Error(`Timed out waiting for anvil to start. stderr: ${stderr}`);
}

export async function deployFixture(rpcUrl: string, chainId = 8453): Promise<DeploymentFixture> {
  const chain = defineLocalChain(chainId, rpcUrl);
  const transport = http(rpcUrl);
  const publicClient = createPublicClient({
    chain,
    transport,
  });
  const testClient = createTestClient({
    chain,
    mode: "anvil",
    transport,
  });

  const accounts: E2EAccounts = {
    relayer: privateKeyToAccount(RELAYER_PRIVATE_KEY),
    agentOwner: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 1 }),
    mmOwner: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 2 }),
    agentSigner: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 3 }),
    mmSigner: mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 4 }),
  };

  const deployerClient = createWalletClient({
    account: accounts.relayer,
    chain,
    transport,
  });
  const agentOwnerClient = createWalletClient({
    account: accounts.agentOwner,
    chain,
    transport,
  });
  const mmOwnerClient = createWalletClient({
    account: accounts.mmOwner,
    chain,
    transport,
  });

  const policyRegistryArtifact = await loadArtifact(POLICY_REGISTRY_ARTIFACT);
  const settlementArtifact = await loadArtifact(BILATERAL_SETTLEMENT_ARTIFACT);
  const mockErc20Artifact = await loadArtifact(MOCK_ERC20_ARTIFACT);

  const policyRegistry = await deployContract(deployerClient, publicClient, {
    abi: policyRegistryArtifact.abi,
    bytecode: policyRegistryArtifact.bytecode,
    args: [],
  });
  const settlementContract = await deployContract(deployerClient, publicClient, {
    abi: settlementArtifact.abi,
    bytecode: settlementArtifact.bytecode,
    args: [policyRegistry],
  });
  const tokenA = await deployContract(deployerClient, publicClient, {
    abi: mockErc20Artifact.abi,
    bytecode: mockErc20Artifact.bytecode,
    args: ["USDC", "USDC", 18],
  });
  const tokenB = await deployContract(deployerClient, publicClient, {
    abi: mockErc20Artifact.abi,
    bytecode: mockErc20Artifact.bytecode,
    args: ["DAI", "DAI", 18],
  });

  const unit = 10n ** 18n;
  await writeAndWait(deployerClient, publicClient, {
    address: tokenA,
    abi: MOCK_ERC20_ABI,
    functionName: "mint",
    args: [accounts.agentOwner.address, 1_000n * unit],
  });
  await writeAndWait(deployerClient, publicClient, {
    address: tokenB,
    abi: MOCK_ERC20_ABI,
    functionName: "mint",
    args: [accounts.mmOwner.address, 2_000n * unit],
  });

  await writeAndWait(agentOwnerClient, publicClient, {
    address: tokenA,
    abi: MOCK_ERC20_ABI,
    functionName: "approve",
    args: [settlementContract, 2n ** 256n - 1n],
  });
  await writeAndWait(agentOwnerClient, publicClient, {
    address: tokenB,
    abi: MOCK_ERC20_ABI,
    functionName: "approve",
    args: [settlementContract, 2n ** 256n - 1n],
  });
  await writeAndWait(mmOwnerClient, publicClient, {
    address: tokenA,
    abi: MOCK_ERC20_ABI,
    functionName: "approve",
    args: [settlementContract, 2n ** 256n - 1n],
  });
  await writeAndWait(mmOwnerClient, publicClient, {
    address: tokenB,
    abi: MOCK_ERC20_ABI,
    functionName: "approve",
    args: [settlementContract, 2n ** 256n - 1n],
  });

  await writeAndWait(agentOwnerClient, publicClient, {
    address: policyRegistry,
    abi: POLICY_REGISTRY_ABI,
    functionName: "setPolicy",
    args: [
      {
        agent: accounts.agentSigner.address,
        validUntil: 0,
      },
      {
        allowedSellTokens: [tokenA, tokenB],
        maxSellAmountsPerToken: [0n, 0n],
        totalSellBudgetsPerToken: [LOCAL_SELL_BUDGET, LOCAL_SELL_BUDGET],
        allowedBuyTokens: [tokenA, tokenB],
        allowedCounterparties: [],
      },
    ],
  });
  await writeAndWait(mmOwnerClient, publicClient, {
    address: policyRegistry,
    abi: POLICY_REGISTRY_ABI,
    functionName: "setPolicy",
    args: [
      {
        agent: accounts.mmSigner.address,
        validUntil: 0,
      },
      {
        allowedSellTokens: [tokenA, tokenB],
        maxSellAmountsPerToken: [0n, 0n],
        totalSellBudgetsPerToken: [LOCAL_SELL_BUDGET, LOCAL_SELL_BUDGET],
        allowedBuyTokens: [tokenA, tokenB],
        allowedCounterparties: [],
      },
    ],
  });

  return {
    rpcUrl,
    chain,
    publicClient,
    testClient,
    accounts,
    policyRegistry,
    settlementContract,
    tokenA,
    tokenB,
  };
}

export function createMMQuoteBuilder(args: {
  chainId: number;
  settlementContract: Address;
  mmOwner: Address;
  mmSigner: ReturnType<typeof mnemonicToAccount>;
}) {
  return async (request: RFQRequest): Promise<MMFirmQuote> => {
    const mmIntent: SettlementIntentRef = {
      owner: args.mmOwner,
      sellToken: request.buyToken,
      sellAmount: request.minBuyAmount,
      buyToken: request.sellToken,
      minBuyAmount: request.sellAmount,
      counterparty: request.agentOwner,
      nonce: "0",
      deadline: request.expiresAt + 300,
      policyNonce: "1",
      maxFeeBps: "0",
    };

    const envelopeBase = {
      chainId: args.chainId,
      settlementContract: args.settlementContract,
      intent: mmIntent,
    };

    const signature = await args.mmSigner.signTypedData({
      domain: intentDomain(envelopeBase),
      types: INTENT_TYPES,
      primaryType: "SettlementIntent",
      message: toIntentMessage(mmIntent),
    });

    const mmSignedIntent: SignedIntentEnvelope = {
      ...envelopeBase,
      signature,
    };

    return {
      requestId: request.requestId,
      mmSignedIntent,
    };
  };
}

export async function startHonoServer(app: Hono): Promise<StartedHttpApp> {
  const server = createServer(async (req, res) => {
    const origin = `http://${req.headers.host ?? "127.0.0.1"}`;
    const url = new URL(req.url ?? "/", origin);
    const body = await readRequestBody(req);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value == null) continue;
      headers.set(key, Array.isArray(value) ? value.join(", ") : value);
    }

    const request = new Request(url, {
      method: req.method,
      headers,
      body:
        req.method && ["GET", "HEAD"].includes(req.method.toUpperCase())
          ? undefined
          : body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    const response = await app.fetch(request);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    res.end(buffer);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to determine Hono server address");
  }

  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

function defineLocalChain(chainId: number, rpcUrl: string) {
  return defineChain({
    id: chainId,
    name: `anvil-${chainId}`,
    network: `anvil-${chainId}`,
    nativeCurrency: {
      name: "Ether",
      symbol: "ETH",
      decimals: 18,
    },
    rpcUrls: {
      default: { http: [rpcUrl] },
      public: { http: [rpcUrl] },
    },
  });
}

async function loadArtifact(relativePath: string): Promise<{
  abi: readonly unknown[];
  bytecode: Hex;
}> {
  const absolute = new URL(relativePath, import.meta.url);
  const raw = JSON.parse(await readFile(absolute, "utf8"));
  const bytecodeObject = String(raw.bytecode.object);
  return {
    abi: raw.abi,
    bytecode: (bytecodeObject.startsWith("0x") ? bytecodeObject : `0x${bytecodeObject}`) as Hex,
  };
}

async function deployContract(
  walletClient: WalletClient,
  publicClient: PublicClient,
  args: {
    abi: readonly unknown[];
    bytecode: Hex;
    args: readonly unknown[];
  },
): Promise<Address> {
  const hash = await (walletClient as any).deployContract({
    account: walletClient.account,
    chain: walletClient.chain,
    abi: args.abi,
    bytecode: args.bytecode,
    args: args.args,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (!receipt.contractAddress) {
    throw new Error("Deployment transaction did not create a contract");
  }
  return receipt.contractAddress;
}

async function writeAndWait(
  walletClient: WalletClient,
  publicClient: PublicClient,
  args: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  },
): Promise<void> {
  const hash = await (walletClient as any).writeContract({
    account: walletClient.account,
    chain: walletClient.chain,
    address: args.address,
    abi: args.abi,
    functionName: args.functionName,
    args: args.args,
  });
  await publicClient.waitForTransactionReceipt({ hash });
}

async function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
