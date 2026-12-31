import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWalletClient, http, parseAbiItem, type Address } from "viem";

import type { MMPendingRFQ, RFQRequest } from "../../../api/src/schemas.js";
import { createApp } from "../../src/server.js";
import { createDbClient, closeDbClient } from "../../src/db/client.js";
import { createMMClient } from "../../src/mm/client.js";
import { createPeerAgent, createBoundedQuoteStrategy, PeerAgentHttpError, type PeerAgent } from "../../src/peer/agent.js";
import type { RelayerContext } from "../../src/context.js";
import { recoverIncompleteFlows, startSubmissionQueueWorker, stopSubmissionQueueWorker } from "../../src/settlement/queue.js";
import {
  MOCK_ERC20_ABI,
  deployFixture,
  startAnvil,
  startHonoServer,
  type DeploymentFixture,
  type StartedAnvil,
  type StartedHttpApp,
} from "./deploy.js";

const E2E_RELAYER_TOKEN = "a".repeat(64);
const E2E_MAKER_TOKEN   = "b".repeat(64);
const ZERO_SIGNATURE = `0x${"00".repeat(65)}` as const;

describe.skipIf(process.env.RUN_E2E !== "1")("peer agent bilateral trading", () => {
  let anvil: StartedAnvil;
  let fixture: DeploymentFixture;
  let agentA: PeerAgent;
  let agentB: PeerAgent;
  let agentAServer: StartedHttpApp;
  let agentBServer: StartedHttpApp;
  let relayer: StartedRelayer;
  let makerSidecars: StartedMakerSidecar[] = [];
  let makerClient: ReturnType<typeof createMMClient>;

  beforeAll(async () => {
    anvil = await startAnvil({ port: 8556, chainId: 8453 });
    fixture = await deployFixture(anvil.rpcUrl, 8453);

    agentA = createPeerAgent({
      name: "agent-a",
      owner: fixture.accounts.agentOwner.address,
      signer: fixture.accounts.agentSigner,
      chainId: fixture.chain.id,
      settlementContract: fixture.settlementContract,
      policyRegistry: fixture.policyRegistry,
      publicClient: fixture.publicClient as { readContract(args: unknown): Promise<unknown> },
      quoteStrategy: createBoundedQuoteStrategy({
        allowedCounterparties: [fixture.accounts.mmOwner.address],
        allowedSellTokens: [fixture.tokenA, fixture.tokenB],
        allowedBuyTokens: [fixture.tokenA, fixture.tokenB],
        maxSellAmount: 500n * 10n ** 18n,
        priceNumerator: 2n,
        priceDenominator: 1n,
      }),
      relayerAuthToken: E2E_RELAYER_TOKEN,
    });

    agentB = createPeerAgent({
      name: "agent-b",
      owner: fixture.accounts.mmOwner.address,
      signer: fixture.accounts.mmSigner,
      chainId: fixture.chain.id,
      settlementContract: fixture.settlementContract,
      policyRegistry: fixture.policyRegistry,
      publicClient: fixture.publicClient as { readContract(args: unknown): Promise<unknown> },
      quoteStrategy: createBoundedQuoteStrategy({
        allowedCounterparties: [fixture.accounts.agentOwner.address],
        allowedSellTokens: [fixture.tokenA, fixture.tokenB],
        allowedBuyTokens: [fixture.tokenA, fixture.tokenB],
        maxSellAmount: 500n * 10n ** 18n,
        priceNumerator: 2n,
        priceDenominator: 1n,
      }),
      relayerAuthToken: E2E_RELAYER_TOKEN,
    });

    agentAServer = await startHonoServer(agentA.app);
    agentBServer = await startHonoServer(agentB.app);

    makerClient = createMMClient({
      peerUrls: {
        [fixture.accounts.agentOwner.address.toLowerCase()]: agentAServer.baseUrl,
        [fixture.accounts.mmOwner.address.toLowerCase()]: agentBServer.baseUrl,
      },
      makerAuthToken: E2E_MAKER_TOKEN,
    });

    relayer = await startRelayerServer({
      fixture,
      peerUrls: {
        [fixture.accounts.agentOwner.address.toLowerCase()]: agentAServer.baseUrl,
        [fixture.accounts.mmOwner.address.toLowerCase()]: agentBServer.baseUrl,
      },
      allowlist: [fixture.accounts.agentOwner.address, fixture.accounts.mmOwner.address],
      relayerAuthToken: E2E_RELAYER_TOKEN,
      makerAuthToken: E2E_MAKER_TOKEN,
    });

    makerSidecars = [
      startMakerSidecar(fixture.accounts.agentOwner.address),
      startMakerSidecar(fixture.accounts.mmOwner.address),
    ];
  }, 60_000);

  afterAll(async () => {
    for (const sidecar of makerSidecars) {
      await sidecar.stop();
    }
    await relayer?.close();
    await agentAServer?.close();
    await agentBServer?.close();
    await anvil?.stop();
  });

  it("agents refuse to sign for more than the budget left on the real contract", async () => {
    const budget = 1_000_000n * 10n ** 18n; // LOCAL_SELL_BUDGET in deploy.ts
    const agent = createPeerAgent({
      name: "agent-without-own-limits",
      owner: fixture.accounts.mmOwner.address,
      signer: fixture.accounts.mmSigner,
      chainId: fixture.chain.id,
      settlementContract: fixture.settlementContract,
      policyRegistry: fixture.policyRegistry,
      publicClient: fixture.publicClient as { readContract(args: unknown): Promise<unknown> },
    });
    const ask = async (minBuyAmount: bigint) =>
      agent.buildMakerQuote(
        await agentA.createRFQRequest({
          sellToken: fixture.tokenA,
          buyToken: fixture.tokenB,
          sellAmount: 1n,
          targetPeer: fixture.accounts.mmOwner.address,
          minBuyAmount,
        }),
      );

    expect(await ask(budget + 1n)).toBeNull();
    expect((await ask(budget))?.mmSignedIntent.intent.sellAmount).toBe(budget.toString());
  });

  it(
    "lets two independent agents both quote and initiate direct trades",
    async () => {
      const unit = 10n ** 18n;
      assertMakerSidecarsHealthy();

      const balanceSnapshot = {
        agentA: {
          tokenA: await readBalance(fixture.tokenA, fixture.accounts.agentOwner.address),
          tokenB: await readBalance(fixture.tokenB, fixture.accounts.agentOwner.address),
        },
        agentB: {
          tokenA: await readBalance(fixture.tokenA, fixture.accounts.mmOwner.address),
          tokenB: await readBalance(fixture.tokenB, fixture.accounts.mmOwner.address),
        },
      };

      const firstTrade = await agentA.initiateTrade({
        relayerBaseUrl: relayer.server.baseUrl,
        targetPeer: fixture.accounts.mmOwner.address,
        sellToken: fixture.tokenA,
        buyToken: fixture.tokenB,
        sellAmount: 100n * unit,
        minBuyAmount: 200n * unit,
      });
      expect(firstTrade.acceptedStatus.state).toBe("accepted");

      const firstFinalStatus = await agentA.waitForTerminalStatus({
        quoteId: firstTrade.firmQuote.quoteId,
        relayerBaseUrl: relayer.server.baseUrl,
        timeoutMs: 30_000,
        intervalMs: 200,
        onPoll: async () => {
          assertMakerSidecarsHealthy();
          await mineBlocks(1);
        },
      });
      expect(firstFinalStatus.state).toBe("settled");

      const secondTrade = await agentB.initiateTrade({
        relayerBaseUrl: relayer.server.baseUrl,
        targetPeer: fixture.accounts.agentOwner.address,
        sellToken: fixture.tokenA,
        buyToken: fixture.tokenB,
        sellAmount: 40n * unit,
        minBuyAmount: 80n * unit,
      });
      expect(secondTrade.acceptedStatus.state).toBe("accepted");

      const secondFinalStatus = await agentB.waitForTerminalStatus({
        quoteId: secondTrade.firmQuote.quoteId,
        relayerBaseUrl: relayer.server.baseUrl,
        timeoutMs: 30_000,
        intervalMs: 200,
        onPoll: async () => {
          assertMakerSidecarsHealthy();
          await mineBlocks(1);
        },
      });
      expect(secondFinalStatus.state).toBe("settled");

      const settledLogs = await fixture.publicClient.getLogs({
        address: fixture.settlementContract,
        event: parseAbiItem(
          "event Settled(address indexed ownerA, address indexed ownerB, address tokenA, address tokenB, uint256 amountA, uint256 amountB, uint256 feeAmountA, uint256 feeAmountB, address feeRecipient, uint256 feeBps)",
        ),
        fromBlock: 0n,
      });
      expect(settledLogs).toHaveLength(2);
      expect(settledLogs[0].args.ownerA?.toLowerCase()).toBe(fixture.accounts.agentOwner.address.toLowerCase());
      expect(settledLogs[0].args.ownerB?.toLowerCase()).toBe(fixture.accounts.mmOwner.address.toLowerCase());
      expect(settledLogs[1].args.ownerA?.toLowerCase()).toBe(fixture.accounts.mmOwner.address.toLowerCase());
      expect(settledLogs[1].args.ownerB?.toLowerCase()).toBe(fixture.accounts.agentOwner.address.toLowerCase());

      const finalBalances = {
        agentA: {
          tokenA: await readBalance(fixture.tokenA, fixture.accounts.agentOwner.address),
          tokenB: await readBalance(fixture.tokenB, fixture.accounts.agentOwner.address),
        },
        agentB: {
          tokenA: await readBalance(fixture.tokenA, fixture.accounts.mmOwner.address),
          tokenB: await readBalance(fixture.tokenB, fixture.accounts.mmOwner.address),
        },
      };

      expect(finalBalances.agentA.tokenA).toBe(balanceSnapshot.agentA.tokenA - 100n * unit + 40n * unit);
      expect(finalBalances.agentA.tokenB).toBe(balanceSnapshot.agentA.tokenB + 200n * unit - 80n * unit);
      expect(finalBalances.agentB.tokenA).toBe(balanceSnapshot.agentB.tokenA + 100n * unit - 40n * unit);
      expect(finalBalances.agentB.tokenB).toBe(balanceSnapshot.agentB.tokenB - 200n * unit + 80n * unit);
    },
    60_000,
  );

  it(
    "rejects the second concurrent direct trade for the same peer pair (one-trade-per-pair constraint)",
    async () => {
      const unit = 10n ** 18n;
      assertMakerSidecarsHealthy();

      // Both initiateTrade calls race to the relayer. The pair lock ensures that
      // whichever arrives second gets 503 no_maker_available (retryable: true).
      const results = await Promise.allSettled([
        agentA.initiateTrade({
          relayerBaseUrl: relayer.server.baseUrl,
          targetPeer: fixture.accounts.mmOwner.address,
          sellToken: fixture.tokenA,
          buyToken: fixture.tokenB,
          sellAmount: 25n * unit,
          minBuyAmount: 50n * unit,
        }),
        agentB.initiateTrade({
          relayerBaseUrl: relayer.server.baseUrl,
          targetPeer: fixture.accounts.agentOwner.address,
          sellToken: fixture.tokenA,
          buyToken: fixture.tokenB,
          sellAmount: 30n * unit,
          minBuyAmount: 60n * unit,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof agentA.initiateTrade>>>[];
      const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];

      // Exactly one trade is accepted; the other is rejected with no_maker_available.
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(PeerAgentHttpError);
      const err = rejected[0].reason as PeerAgentHttpError;
      expect(err.status).toBe(503);
      expect(err.failure?.code).toBe("no_maker_available");
      expect(err.failure?.retryable).toBe(true);

      // The accepted trade settles normally.
      const winner = fulfilled[0].value;
      expect(winner.acceptedStatus.state).toBe("accepted");

      const finalStatus = await (winner.firmQuote.mmOwner.toLowerCase() === fixture.accounts.mmOwner.address.toLowerCase()
        ? agentA
        : agentB
      ).waitForTerminalStatus({
        quoteId: winner.firmQuote.quoteId,
        relayerBaseUrl: relayer.server.baseUrl,
        timeoutMs: 30_000,
        intervalMs: 200,
        onPoll: async () => {
          assertMakerSidecarsHealthy();
          await mineBlocks(1);
        },
      });
      expect(finalStatus.state).toBe("settled");
    },
    60_000,
  );

  async function readBalance(token: Address, owner: Address): Promise<bigint> {
    return (await fixture.publicClient.readContract({
      address: token,
      abi: MOCK_ERC20_ABI,
      functionName: "balanceOf",
      args: [owner],
    })) as bigint;
  }

  async function mineBlocks(blocks: number): Promise<void> {
    const rpcResponse = await fetch(fixture.rpcUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "anvil_mine",
        params: [`0x${blocks.toString(16)}`],
      }),
    });

    if (!rpcResponse.ok) {
      throw new Error(`anvil_mine failed with status ${rpcResponse.status}`);
    }
  }

  function startMakerSidecar(makerOwner: Address): StartedMakerSidecar {
    let stopped = false;
    let failure: Error | null = null;

    const loop = (async () => {
      while (!stopped) {
        try {
          await respondPendingRFQs(makerOwner);
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
          stopped = true;
          return;
        }
        await delay(50);
      }
    })();

    return {
      assertHealthy() {
        if (failure) {
          throw failure;
        }
      },
      async stop() {
        stopped = true;
        await loop;
        if (failure) {
          throw failure;
        }
      },
    };
  }

  async function respondPendingRFQs(makerOwner: Address): Promise<void> {
    const response = await fetch(
      new URL(`/mm/pending-rfqs?makerOwner=${makerOwner}`, relayer.server.baseUrl),
      {
        headers: { authorization: `Bearer ${E2E_MAKER_TOKEN}` },
      },
    );
    if (!response.ok) {
      throw new Error(`pending RFQ poll failed for ${makerOwner}: ${response.status}`);
    }

    const body = (await response.json()) as { pendingRfqs: MMPendingRFQ[] };
    for (const pending of body.pendingRfqs) {
      const mmFirmQuote = await makerClient.sendRFQToMM(pendingToRFQRequest(pending), {
        peerOwner: makerOwner,
      });
      const respondResponse = await fetch(
        new URL(`/mm/rfq/${pending.quoteId}/respond`, relayer.server.baseUrl),
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${E2E_MAKER_TOKEN}`,
          },
          body: JSON.stringify(mmFirmQuote),
        },
      );
      if (!respondResponse.ok && respondResponse.status !== 409) {
        const detail = await respondResponse.text();
        throw new Error(
          `respond failed for ${makerOwner} quote ${pending.quoteId}: ${respondResponse.status} ${detail}`,
        );
      }
    }
  }

  function assertMakerSidecarsHealthy(): void {
    for (const sidecar of makerSidecars) {
      sidecar.assertHealthy();
    }
  }
});

interface StartedMakerSidecar {
  assertHealthy(): void;
  stop(): Promise<void>;
}

function pendingToRFQRequest(pending: MMPendingRFQ): RFQRequest {
  return {
    requestId: pending.requestId,
    chainId: pending.chainId,
    settlementContract: pending.settlementContract,
    agentOwner: pending.agentOwner,
    sellToken: pending.sellToken,
    sellAmount: pending.sellAmount,
    buyToken: pending.buyToken,
    minBuyAmount: pending.minBuyAmount,
    createdAt: pending.receivedAt,
    expiresAt: pending.expiresAt,
    requestSignature: ZERO_SIGNATURE,
  };
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

interface StartedRelayer {
  server: StartedHttpApp;
  close(): Promise<void>;
}

async function startRelayerServer(args: {
  fixture: DeploymentFixture;
  peerUrls: Record<string, string>;
  allowlist: Address[];
  relayerAuthToken: string;
  makerAuthToken: string;
}): Promise<StartedRelayer> {
  const database = createDbClient(":memory:");
  const walletClient = createWalletClient({
    account: args.fixture.accounts.relayer,
    chain: args.fixture.chain,
    transport: http(args.fixture.rpcUrl),
  });

  const context: RelayerContext = {
    config: {
      HOST: "127.0.0.1",
      RPC_URL: args.fixture.rpcUrl,
      RELAYER_PRIVATE_KEY:
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      SETTLEMENT_CONTRACT: args.fixture.settlementContract,
      POLICY_REGISTRY: args.fixture.policyRegistry,
      MM_ALLOWLIST: args.allowlist.map((address) => address.toLowerCase()),
      TOKEN_ALLOWLIST: [args.fixture.tokenA.toLowerCase(), args.fixture.tokenB.toLowerCase()],
      CHAIN_ID: args.fixture.chain.id,
      PORT: 3000,
      DATABASE_URL: ":memory:",
      CLOCK_GRACE_SECONDS: 30,
      FINALITY_BLOCKS: 2,
      GAS_BUMP_THRESHOLD_MS: 15_000,
      TX_MAX_LIFETIME_MS: 300_000,
      RELAYER_AUTH_TOKEN: args.relayerAuthToken,
      MAKER_AUTH_TOKEN:   args.makerAuthToken,
      RFQ_RATE_LIMIT_WINDOW_SECS: 60,
      RFQ_RATE_LIMIT_MAX_PER_WINDOW: 20,
    },
    sqlite: database.sqlite,
    db: database.db,
    publicClient: args.fixture.publicClient as RelayerContext["publicClient"],
    walletClient: walletClient as RelayerContext["walletClient"],
    now: () => Math.floor(Date.now() / 1000),
    activeWatchers: new Set<string>(),
  };

  await recoverIncompleteFlows(context);
  startSubmissionQueueWorker(context);
  const server = await startHonoServer(createApp(context));

  return {
    server,
    async close() {
      context.shutdownRequested = true;
      stopSubmissionQueueWorker(context);
      closeDbClient(database);
      await server.close();
    },
  };
}
