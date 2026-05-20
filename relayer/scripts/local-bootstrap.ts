import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPublicClient, defineChain, http } from "viem";
import { mnemonicToAccount } from "viem/accounts";

import { deployFixture } from "../test/e2e/deploy.js";

const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
const DEFAULT_CHAIN_ID = 8453;
const DEFAULT_ANVIL_PORT = 8545;
const DEFAULT_RELAYER_PORT = 3000;
const DEFAULT_MAKER_PORT = 4000;
const DEFAULT_NETWORK_PORT = 4001;
const DEFAULT_FRONTEND_PORT = 5173;
const LOCAL_TAKER_AGENT_ID = "11111111-1111-4111-8111-111111111111";
const LOCAL_MAKER_AGENT_ID = "22222222-2222-4222-8222-222222222222";
const LOCAL_TAKER_RUNTIME_INSTANCE_ID = "33333333-3333-4333-8333-333333333333";
const LOCAL_MAKER_RUNTIME_INSTANCE_ID = "44444444-4444-4444-8444-444444444444";

interface DerivedAccount {
  address: `0x${string}`;
  privateKey: `0x${string}`;
}

interface LocalManifest {
  generatedAt: string;
  chainId: number;
  rpcUrl: string;
  ports: {
    anvil: number;
    relayer: number;
    maker: number;
    network: number;
    frontend: number;
  };
  contracts: {
    policyRegistry: `0x${string}`;
    settlementContract: `0x${string}`;
    tokenA: `0x${string}`;
    tokenB: `0x${string}`;
  };
  agents: {
    takerAgentId: string;
    makerAgentId: string;
    takerRuntimeInstanceId: string;
    makerRuntimeInstanceId: string;
  };
  accounts: {
    deployer: DerivedAccount;
    takerOwner: DerivedAccount;
    makerOwner: DerivedAccount;
    takerSigner: DerivedAccount;
    makerSigner: DerivedAccount;
  };
  auth: {
    relayerAuthToken: string;
    makerAuthToken: string;
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../..");
  const localDir = path.join(repoRoot, ".local");
  const anvilPort = args.port ?? DEFAULT_ANVIL_PORT;
  const chainId = args.chainId ?? DEFAULT_CHAIN_ID;
  const rpcUrl = args.rpcUrl ?? `http://127.0.0.1:${anvilPort}`;
  const relayerPort = args.relayerPort ?? DEFAULT_RELAYER_PORT;
  const makerPort = args.makerPort ?? DEFAULT_MAKER_PORT;
  const networkPort = args.networkPort ?? DEFAULT_NETWORK_PORT;
  const frontendPort = args.frontendPort ?? DEFAULT_FRONTEND_PORT;

  await mkdir(localDir, { recursive: true });
  await resetLocalState(repoRoot);

  const rpcReady = await isRpcReady(rpcUrl, chainId);
  if (!rpcReady) {
    if (args.reuseAnvil) {
      throw new Error(`No Anvil node reachable at ${rpcUrl} but --reuse-anvil was requested.`);
    }
    await startDetachedAnvil({
      localDir,
      port: anvilPort,
      chainId,
    });
    const started = await waitForRpc(rpcUrl, chainId, 10_000);
    if (!started) {
      throw new Error(`Timed out waiting for Anvil at ${rpcUrl}`);
    }
  }

  const fixture = await deployFixture(rpcUrl, chainId);

  const manifestPath = path.join(localDir, "local-manifest.json");
  let relayerAuthToken: string;
  let makerAuthToken: string;
  try {
    const existing = JSON.parse(await readFile(manifestPath, "utf8")) as Partial<LocalManifest>;
    relayerAuthToken =
      typeof existing.auth?.relayerAuthToken === "string" && existing.auth.relayerAuthToken !== ""
        ? existing.auth.relayerAuthToken
        : randomBytes(32).toString("hex");
    makerAuthToken =
      typeof existing.auth?.makerAuthToken === "string" && existing.auth.makerAuthToken !== ""
        ? existing.auth.makerAuthToken
        : randomBytes(32).toString("hex");
  } catch {
    relayerAuthToken = randomBytes(32).toString("hex");
    makerAuthToken = randomBytes(32).toString("hex");
  }

  const manifest: LocalManifest = {
    generatedAt: new Date().toISOString(),
    chainId,
    rpcUrl,
    ports: {
      anvil: anvilPort,
      relayer: relayerPort,
      maker: makerPort,
      network: networkPort,
      frontend: frontendPort,
    },
    contracts: {
      policyRegistry: fixture.policyRegistry,
      settlementContract: fixture.settlementContract,
      tokenA: fixture.tokenA,
      tokenB: fixture.tokenB,
    },
    agents: {
      takerAgentId: LOCAL_TAKER_AGENT_ID,
      makerAgentId: LOCAL_MAKER_AGENT_ID,
      takerRuntimeInstanceId: LOCAL_TAKER_RUNTIME_INSTANCE_ID,
      makerRuntimeInstanceId: LOCAL_MAKER_RUNTIME_INSTANCE_ID,
    },
    accounts: {
      deployer: deriveAccount(0),
      takerOwner: deriveAccount(1),
      makerOwner: deriveAccount(2),
      takerSigner: deriveAccount(3),
      makerSigner: deriveAccount(4),
    },
    auth: {
      relayerAuthToken,
      makerAuthToken,
    },
  };

  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  await writeEnvFile(
    path.join(repoRoot, "relayer/.env.local"),
    [
      "HOST=127.0.0.1",
      `RPC_URL=${rpcUrl}`,
      `RELAYER_PRIVATE_KEY=${manifest.accounts.deployer.privateKey}`,
      `SETTLEMENT_CONTRACT=${manifest.contracts.settlementContract}`,
      `POLICY_REGISTRY=${manifest.contracts.policyRegistry}`,
      `PEER_URLS=${manifest.accounts.makerOwner.address.toLowerCase()}=http://127.0.0.1:${makerPort}`,
      `MM_ALLOWLIST=${manifest.accounts.makerOwner.address.toLowerCase()}`,
      `TOKEN_ALLOWLIST=${manifest.contracts.tokenA.toLowerCase()},${manifest.contracts.tokenB.toLowerCase()}`,
      `CHAIN_ID=${chainId}`,
      `PORT=${relayerPort}`,
      "DATABASE_URL=./relayer.local.db",
      "CLOCK_GRACE_SECONDS=30",
      "FINALITY_BLOCKS=0",
      "GAS_BUMP_THRESHOLD_MS=15000",
      "TX_MAX_LIFETIME_MS=300000",
      `RELAYER_AUTH_TOKEN=${manifest.auth.relayerAuthToken}`,
      `MAKER_AUTH_TOKEN=${manifest.auth.makerAuthToken}`,
      "MAX_RFQ_SELL_AMOUNT_WEI=",
      "RFQ_RATE_LIMIT_WINDOW_SECS=60",
      "RFQ_RATE_LIMIT_MAX_PER_WINDOW=20",
    ],
  );

  await writeEnvFile(
    path.join(repoRoot, "bots/maker/.env.local"),
    [
      "HOST=127.0.0.1",
      `RPC_URL=${rpcUrl}`,
      `MAKER_PRIVATE_KEY=${manifest.accounts.makerOwner.privateKey}`,
      `MAKER_SIGNER_PRIVATE_KEY=${manifest.accounts.makerSigner.privateKey}`,
      `SETTLEMENT_CONTRACT=${manifest.contracts.settlementContract}`,
      `POLICY_REGISTRY=${manifest.contracts.policyRegistry}`,
      `RELAYER_URL=http://127.0.0.1:${relayerPort}`,
      `NETWORK_URL=http://127.0.0.1:${networkPort}`,
      `MAKER_AGENT_ID=${manifest.agents.makerAgentId}`,
      `MAKER_RUNTIME_INSTANCE_ID=${manifest.agents.makerRuntimeInstanceId}`,
      `MAKER_RUNTIME_AUTH_PRIVATE_KEY=${manifest.accounts.makerSigner.privateKey}`,
      `NETWORK_AUTH_ORIGIN=http://127.0.0.1:${frontendPort}`,
      `PORT=${makerPort}`,
      `CHAIN_ID=${chainId}`,
      "QUOTE_TTL_SECONDS=300",
      "MAX_SELL_AMOUNT=",
      `ALLOWED_SELL_TOKENS=${manifest.contracts.tokenB.toLowerCase()}`,
      `ALLOWED_BUY_TOKENS=${manifest.contracts.tokenA.toLowerCase()}`,
      `ALLOWED_COUNTERPARTIES=${manifest.accounts.takerOwner.address.toLowerCase()}`,
      "PRICE_NUMERATOR=",
      "PRICE_DENOMINATOR=",
      `MAKER_AUTH_TOKEN=${manifest.auth.makerAuthToken}`,
    ],
  );

  await writeEnvFile(
    path.join(repoRoot, "bots/taker/.env.local"),
    [
      `RPC_URL=${rpcUrl}`,
      `TAKER_PRIVATE_KEY=${manifest.accounts.takerOwner.privateKey}`,
      `TAKER_SIGNER_PRIVATE_KEY=${manifest.accounts.takerSigner.privateKey}`,
      `TAKER_RUNTIME_AUTH_PRIVATE_KEY=${manifest.accounts.takerSigner.privateKey}`,
      `TAKER_AGENT_ID=${manifest.agents.takerAgentId}`,
      `TAKER_RUNTIME_INSTANCE_ID=${manifest.agents.takerRuntimeInstanceId}`,
      `SETTLEMENT_CONTRACT=${manifest.contracts.settlementContract}`,
      `POLICY_REGISTRY=${manifest.contracts.policyRegistry}`,
      `RELAYER_URL=http://127.0.0.1:${relayerPort}`,
      `NETWORK_URL=http://127.0.0.1:${networkPort}`,
      `NETWORK_AUTH_ORIGIN=http://127.0.0.1:${frontendPort}`,
      `TARGET_PEER=${manifest.accounts.makerOwner.address.toLowerCase()}`,
      `SELL_TOKEN=${manifest.contracts.tokenA.toLowerCase()}`,
      `BUY_TOKEN=${manifest.contracts.tokenB.toLowerCase()}`,
      "SELL_AMOUNT=100000000000000000000",
      "MIN_BUY_AMOUNT=200000000000000000000",
      `CHAIN_ID=${chainId}`,
      "TRADE_TTL_SECONDS=60",
      "INTERVAL_MS=5000",
      "POLL_INTERVAL_MS=500",
      "POLL_TIMEOUT_MS=30000",
      `RELAYER_AUTH_TOKEN=${manifest.auth.relayerAuthToken}`,
    ],
  );

  await writeEnvFile(
    path.join(repoRoot, "frontend/.env.local"),
    [
      `VITE_NETWORK_URL=http://127.0.0.1:${networkPort}`,
      `VITE_RELAYER_URL=http://127.0.0.1:${relayerPort}`,
      `VITE_RELAYER_AUTH_TOKEN=${manifest.auth.relayerAuthToken}`,
      `VITE_DEMO_OWNER_ADDRESS=${manifest.accounts.takerOwner.address}`,
      `VITE_DEMO_OWNER_PRIVATE_KEY=${manifest.accounts.takerOwner.privateKey}`,
    ],
  );

  await writeEnvFile(
    path.join(repoRoot, "services/network/.env.local"),
    [
      "HOST=127.0.0.1",
      `PORT=${networkPort}`,
      "DATABASE_URL=./network.local.db",
      `ORIGIN=http://127.0.0.1:${frontendPort}`,
      "CHALLENGE_TTL_SECONDS=300",
      "SESSION_TTL_SECONDS=604800",
      `CHAIN_ID=${chainId}`,
      `RPC_URL=${rpcUrl}`,
      `POLICY_REGISTRY=${manifest.contracts.policyRegistry}`,
      `SETTLEMENT_CONTRACT=${manifest.contracts.settlementContract}`,
      `RELAYER_URL=http://127.0.0.1:${relayerPort}`,
      `TAKER_AGENT_ID=${manifest.agents.takerAgentId}`,
      `MAKER_AGENT_ID=${manifest.agents.makerAgentId}`,
      `TAKER_RUNTIME_INSTANCE_ID=${manifest.agents.takerRuntimeInstanceId}`,
      `MAKER_RUNTIME_INSTANCE_ID=${manifest.agents.makerRuntimeInstanceId}`,
    ],
  );

  const summaryPath = path.join(localDir, "README.local.txt");
  await writeFile(
    summaryPath,
    [
      `Local bootstrap completed at ${manifest.generatedAt}`,
      `Manifest: ${manifestPath}`,
      `Anvil RPC: ${rpcUrl}`,
      "",
      "Generated env files:",
      "  relayer/.env.local",
      "  bots/maker/.env.local",
      "  bots/taker/.env.local",
      "  frontend/.env.local",
      "  services/network/.env.local",
    ].join("\n") + "\n",
    "utf8",
  );

  console.log(`Local bootstrap complete.`);
  console.log(`Manifest: ${manifestPath}`);
  console.log(`RPC URL: ${rpcUrl}`);
  console.log(`Settlement: ${manifest.contracts.settlementContract}`);
  console.log(`PolicyRegistry: ${manifest.contracts.policyRegistry}`);
}

function parseArgs(argv: string[]) {
  const result: {
    help: boolean;
    reuseAnvil: boolean;
    port?: number;
    chainId?: number;
    rpcUrl?: string;
    relayerPort?: number;
    makerPort?: number;
    networkPort?: number;
    frontendPort?: number;
  } = {
    help: false,
    reuseAnvil: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    switch (arg) {
      case "--help":
      case "-h":
        result.help = true;
        break;
      case "--reuse-anvil":
        result.reuseAnvil = true;
        break;
      case "--port":
        result.port = Number(next);
        index += 1;
        break;
      case "--chain-id":
        result.chainId = Number(next);
        index += 1;
        break;
      case "--rpc-url":
        result.rpcUrl = next;
        index += 1;
        break;
      case "--relayer-port":
        result.relayerPort = Number(next);
        index += 1;
        break;
      case "--maker-port":
        result.makerPort = Number(next);
        index += 1;
        break;
      case "--network-port":
        result.networkPort = Number(next);
        index += 1;
        break;
      case "--frontend-port":
        result.frontendPort = Number(next);
        index += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return result;
}

function printHelp(): void {
  console.log(`Usage: npm run local:bootstrap -- [options]

Options:
  --reuse-anvil          Reuse an already-running RPC instead of spawning Anvil
  --port <number>        Anvil port (default: 8545)
  --chain-id <number>    Chain id (default: 8453)
  --rpc-url <url>        Explicit RPC URL to deploy against
  --relayer-port <n>     Relayer port (default: 3000)
  --maker-port <n>       Maker bot port (default: 4000)
  --network-port <n>     Network service port (default: 4001)
  --frontend-port <n>    Frontend port (default: 5173)
`);
}

function deriveAccount(addressIndex: number): DerivedAccount {
  const account = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex });
  const privKey = account.getHdKey().privKeyBytes;
  if (!privKey) {
    throw new Error(`Missing private key for address index ${addressIndex}`);
  }
  const privateKey = `0x${Array.from(privKey)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}` as `0x${string}`;

  return {
    address: account.address,
    privateKey,
  };
}

async function writeEnvFile(filePath: string, lines: string[]): Promise<void> {
  await writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
}

async function resetLocalState(repoRoot: string): Promise<void> {
  const paths = [
    "relayer/relayer.local.db",
    "relayer/relayer.local.db-shm",
    "relayer/relayer.local.db-wal",
    "services/network/network.local.db",
    "services/network/network.local.db-shm",
    "services/network/network.local.db-wal",
    "bots/taker/.taker-state.json",
    "bots/taker/.taker-state.json.tmp",
  ];

  await Promise.all(
    paths.map((relativePath) =>
      rm(path.join(repoRoot, relativePath), { force: true }),
    ),
  );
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

async function isRpcReady(rpcUrl: string, chainId: number): Promise<boolean> {
  try {
    const publicClient = createPublicClient({
      chain: defineLocalChain(chainId, rpcUrl),
      transport: http(rpcUrl),
    });
    await publicClient.getBlockNumber();
    return true;
  } catch {
    return false;
  }
}

async function waitForRpc(rpcUrl: string, chainId: number, timeoutMs: number): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await isRpcReady(rpcUrl, chainId)) {
      return true;
    }
    await delay(100);
  }
  return false;
}

async function startDetachedAnvil(args: {
  localDir: string;
  port: number;
  chainId: number;
}): Promise<void> {
  const logPath = path.join(args.localDir, "anvil.log");
  const pidPath = path.join(args.localDir, "anvil.pid");
  const logFile = await open(logPath, "a");
  const child = spawn(
    "anvil",
    [
      "--port",
      String(args.port),
      "--chain-id",
      String(args.chainId),
      "--mnemonic",
      ANVIL_MNEMONIC,
    ],
    {
      detached: true,
      stdio: ["ignore", logFile.fd, logFile.fd],
    },
  );

  child.unref();
  await writeFile(pidPath, `${child.pid ?? ""}\n`, "utf8");
  await logFile.close();
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
