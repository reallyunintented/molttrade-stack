import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWalletClient, http, parseAbiItem, type Address } from "viem";
import { mnemonicToAccount } from "viem/accounts";

import type {
  AcceptedQuote,
  FirmQuote,
  MMPendingRFQ,
  RFQRequest,
  RFQStatus,
  SignedIntentEnvelope,
} from "../../../api/src/schemas.js";
import { INTENT_TYPES, RFQ_REQUEST_TYPES, intentDomain, rfqRequestDomain } from "../../src/chain/eip712.js";
import { netAmountAfterFee } from "../../src/fees.js";
import { createApp } from "../../src/server.js";
import { createDbClient, closeDbClient } from "../../src/db/client.js";
import type { RelayerContext } from "../../src/context.js";
import { recoverIncompleteFlows, startSubmissionQueueWorker, stopSubmissionQueueWorker } from "../../src/settlement/queue.js";
import {
  MOCK_ERC20_ABI,
  createMMQuoteBuilder,
  deployFixture,
  startAnvil,
  type DeploymentFixture,
  type StartedAnvil,
} from "./deploy.js";

const E2E_RELAYER_TOKEN = "a".repeat(64);
const E2E_MAKER_TOKEN   = "b".repeat(64);
const ZERO_SIGNATURE = `0x${"00".repeat(65)}` as const;

describe.skipIf(process.env.RUN_E2E !== "1")("relayer e2e settlement", () => {
  let anvil: StartedAnvil;
  let fixture: DeploymentFixture;
  let context: RelayerContext;
  let app: ReturnType<typeof createApp>;
  let database: ReturnType<typeof createDbClient>;
  let quoteBuilder: ReturnType<typeof createMMQuoteBuilder>;

  beforeAll(async () => {
    anvil = await startAnvil({ port: 8555, chainId: 8453 });
    fixture = await deployFixture(anvil.rpcUrl, 8453);

    quoteBuilder = createMMQuoteBuilder({
      chainId: fixture.chain.id,
      settlementContract: fixture.settlementContract,
      mmOwner: fixture.accounts.mmOwner.address,
      mmSigner: fixture.accounts.mmSigner,
    });

    database = createDbClient(":memory:");
    const relayerWalletClient = createWalletClient({
      account: fixture.accounts.relayer,
      chain: fixture.chain,
      transport: http(fixture.rpcUrl),
    });

    context = {
      config: {
        HOST: "127.0.0.1",
        RPC_URL: fixture.rpcUrl,
        RELAYER_PRIVATE_KEY:
          "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
        SETTLEMENT_CONTRACT: fixture.settlementContract,
        POLICY_REGISTRY: fixture.policyRegistry,
        MM_ALLOWLIST: [fixture.accounts.mmOwner.address.toLowerCase()],
        TOKEN_ALLOWLIST: [
          fixture.tokenA.toLowerCase(),
          fixture.tokenB.toLowerCase(),
        ],
        CHAIN_ID: fixture.chain.id,
        PORT: 3000,
        DATABASE_URL: ":memory:",
        CLOCK_GRACE_SECONDS: 30,
        FINALITY_BLOCKS: 2,
        GAS_BUMP_THRESHOLD_MS: 15_000,
        TX_MAX_LIFETIME_MS: 300_000,
        RELAYER_AUTH_TOKEN: E2E_RELAYER_TOKEN,
        MAKER_AUTH_TOKEN:   E2E_MAKER_TOKEN,
        RFQ_RATE_LIMIT_WINDOW_SECS: 60,
        RFQ_RATE_LIMIT_MAX_PER_WINDOW: 20,
      },
      sqlite: database.sqlite,
      db: database.db,
      publicClient: fixture.publicClient as RelayerContext["publicClient"],
      walletClient: relayerWalletClient as RelayerContext["walletClient"],
      now: () => Math.floor(Date.now() / 1000),
      activeWatchers: new Set<string>(),
    };

    await recoverIncompleteFlows(context);
    startSubmissionQueueWorker(context);
    app = createApp(context);
  }, 60_000);

  afterAll(async () => {
    if (context) {
      context.shutdownRequested = true;
      stopSubmissionQueueWorker(context);
    }
    if (database) {
      closeDbClient(database);
    }
    await anvil?.stop();
  });

  it(
    "settles a matched RFQ on-chain and updates balances",
    async () => {
      const now = Math.floor(Date.now() / 1000);
      const sellAmount = 100n * 10n ** 18n;
      const buyAmount = 200n * 10n ** 18n;

      const request = await makeRFQRequest({
        chainId: fixture.chain.id,
        settlementContract: fixture.settlementContract,
        agentOwner: fixture.accounts.agentOwner.address,
        sellToken: fixture.tokenA,
        buyToken: fixture.tokenB,
        sellAmount,
        minBuyAmount: buyAmount,
        createdAt: now,
        expiresAt: now + 300,
      });

      const agentTokenABefore = await readBalance(fixture.tokenA, fixture.accounts.agentOwner.address);
      const agentTokenBBefore = await readBalance(fixture.tokenB, fixture.accounts.agentOwner.address);
      const mmTokenABefore = await readBalance(fixture.tokenA, fixture.accounts.mmOwner.address);
      const mmTokenBBefore = await readBalance(fixture.tokenB, fixture.accounts.mmOwner.address);

      const quoteResponse = await app.request(`/peers/${fixture.accounts.mmOwner.address}/rfq`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${E2E_RELAYER_TOKEN}`,
        },
        body: JSON.stringify(request),
      });
      expect(quoteResponse.status).toBe(200);
      const pendingQuote = (await quoteResponse.json()) as RFQStatus;
      expect(pendingQuote.state).toBe("pending_quote");

      await respondPendingRFQ(fixture.accounts.mmOwner.address);

      const firmQuote = await pollUntilQuoted(pendingQuote.quoteId);
      expect(firmQuote.mmSignedIntent.intent.sellAmount).toBe(buyAmount.toString());

      const acceptedQuote = await makeAcceptedQuote(request, firmQuote);
      const acceptResponse = await app.request(`/rfq/${firmQuote.quoteId}/accept`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${E2E_RELAYER_TOKEN}`,
        },
        body: JSON.stringify(acceptedQuote),
      });
      expect(acceptResponse.status).toBe(200);
      const acceptedStatus = await acceptResponse.json();
      expect(acceptedStatus.state).toBe("accepted");

      const settledStatus = await pollUntilSettled(firmQuote.quoteId);
      expect(settledStatus.state).toBe("settled");

      const settledLogs = await fixture.publicClient.getLogs({
        address: fixture.settlementContract,
        event: parseAbiItem(
          "event Settled(address indexed ownerA, address indexed ownerB, address tokenA, address tokenB, uint256 amountA, uint256 amountB, uint256 feeAmountA, uint256 feeAmountB, address feeRecipient, uint256 feeBps)",
        ),
        fromBlock: 0n,
      });
      expect(settledLogs).toHaveLength(1);
      expect(settledLogs[0].args.ownerA?.toLowerCase()).toBe(
        fixture.accounts.agentOwner.address.toLowerCase(),
      );
      expect(settledLogs[0].args.ownerB?.toLowerCase()).toBe(
        fixture.accounts.mmOwner.address.toLowerCase(),
      );
      expect(settledLogs[0].args.amountA).toBe(sellAmount);
      expect(settledLogs[0].args.amountB).toBe(buyAmount);
      expect(settledLogs[0].args.feeAmountA).toBe(0n);
      expect(settledLogs[0].args.feeAmountB).toBe(0n);

      const agentTokenAAfter = await readBalance(fixture.tokenA, fixture.accounts.agentOwner.address);
      const agentTokenBAfter = await readBalance(fixture.tokenB, fixture.accounts.agentOwner.address);
      const mmTokenAAfter = await readBalance(fixture.tokenA, fixture.accounts.mmOwner.address);
      const mmTokenBAfter = await readBalance(fixture.tokenB, fixture.accounts.mmOwner.address);

      expect(agentTokenAAfter).toBe(agentTokenABefore - sellAmount);
      expect(agentTokenBAfter).toBe(agentTokenBBefore + buyAmount);
      expect(mmTokenAAfter).toBe(mmTokenABefore + sellAmount);
      expect(mmTokenBAfter).toBe(mmTokenBBefore - buyAmount);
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

  async function pollUntilSettled(quoteId: string) {
    const deadline = Date.now() + 30_000;

    while (Date.now() < deadline) {
      const response = await app.request(`/rfq/${quoteId}/status`, {
        headers: { authorization: `Bearer ${E2E_RELAYER_TOKEN}` },
      });
      expect(response.status).toBe(200);
      const status = await response.json();

      if (status.state === "settled") {
        return status;
      }

      if (status.state === "failed") {
        throw new Error(`RFQ failed: ${JSON.stringify(status.failure)}`);
      }

      await mineBlocks(1);
      await delay(200);
    }

    throw new Error("Timed out waiting for settled status");
  }

  async function pollUntilQuoted(quoteId: string): Promise<FirmQuote> {
    const deadline = Date.now() + 10_000;

    while (Date.now() < deadline) {
      const response = await app.request(`/rfq/${quoteId}/status`, {
        headers: { authorization: `Bearer ${E2E_RELAYER_TOKEN}` },
      });
      expect(response.status).toBe(200);
      const status = (await response.json()) as RFQStatus;

      if (
        status.state === "quoted" ||
        status.state === "accepted" ||
        status.state === "submitted" ||
        status.state === "settled"
      ) {
        return status.firmQuote;
      }

      if (status.state === "failed") {
        throw new Error(`RFQ failed before quote: ${JSON.stringify(status.failure)}`);
      }

      if (status.state === "expired") {
        throw new Error("RFQ expired before quote");
      }

      await delay(100);
    }

    throw new Error("Timed out waiting for quoted status");
  }

  async function respondPendingRFQ(makerOwner: Address): Promise<void> {
    const pendingResponse = await app.request(`/mm/pending-rfqs?makerOwner=${makerOwner}`, {
      headers: { authorization: `Bearer ${E2E_MAKER_TOKEN}` },
    });
    expect(pendingResponse.status).toBe(200);
    const body = (await pendingResponse.json()) as { pendingRfqs: MMPendingRFQ[] };
    expect(body.pendingRfqs).toHaveLength(1);

    const pending = body.pendingRfqs[0]!;
    const mmFirmQuote = await quoteBuilder(pendingToRFQRequest(pending));

    const respondResponse = await app.request(`/mm/rfq/${pending.quoteId}/respond`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${E2E_MAKER_TOKEN}`,
      },
      body: JSON.stringify(mmFirmQuote),
    });
    expect(respondResponse.status).toBe(200);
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

  async function delay(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
});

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

async function makeRFQRequest(args: {
  chainId: number;
  settlementContract: Address;
  agentOwner: Address;
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
  minBuyAmount: bigint;
  createdAt: number;
  expiresAt: number;
}): Promise<RFQRequest> {
  const message = {
    requestId: `0x${"11".repeat(32)}` as const,
    agentOwner: args.agentOwner,
    sellToken: args.sellToken,
    sellAmount: args.sellAmount,
    buyToken: args.buyToken,
    minBuyAmount: args.minBuyAmount,
    createdAt: BigInt(args.createdAt),
    expiresAt: BigInt(args.expiresAt),
  };

  const agentSigner = mnemonicSigner(3);
  const requestSignature = await agentSigner.signTypedData({
    domain: rfqRequestDomain({
      chainId: args.chainId,
      settlementContract: args.settlementContract,
    }),
    types: RFQ_REQUEST_TYPES,
    primaryType: "RFQRequest",
    message,
  });

  return {
    requestId: message.requestId,
    chainId: args.chainId,
    settlementContract: args.settlementContract,
    agentOwner: args.agentOwner,
    sellToken: args.sellToken,
    buyToken: args.buyToken,
    sellAmount: args.sellAmount.toString(),
    minBuyAmount: args.minBuyAmount.toString(),
    createdAt: args.createdAt,
    expiresAt: args.expiresAt,
    requestSignature,
  };
}

async function makeAcceptedQuote(request: RFQRequest, firmQuote: FirmQuote): Promise<AcceptedQuote> {
  const intent = {
    owner: request.agentOwner,
    sellToken: request.sellToken,
    sellAmount: request.sellAmount,
    buyToken: request.buyToken,
    minBuyAmount: netAmountAfterFee(
      BigInt(firmQuote.mmSignedIntent.intent.sellAmount),
      BigInt(firmQuote.mmSignedIntent.intent.maxFeeBps),
    ).toString(),
    counterparty: firmQuote.mmOwner,
    nonce: "0",
    deadline: Math.min(request.expiresAt, firmQuote.mmSignedIntent.intent.deadline),
    policyNonce: "1",
    maxFeeBps: firmQuote.mmSignedIntent.intent.maxFeeBps,
  };

  const agentSigner = mnemonicSigner(3);
  const envelopeBase = {
    chainId: request.chainId,
    settlementContract: request.settlementContract,
    intent,
  };
  const signature = await agentSigner.signTypedData({
    domain: intentDomain(envelopeBase),
    types: INTENT_TYPES,
    primaryType: "SettlementIntent",
    message: {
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
    },
  });

  const agentSignedIntent: SignedIntentEnvelope = {
    ...envelopeBase,
    signature,
  };

  return {
    quoteId: firmQuote.quoteId,
    agentSignedIntent,
  };
}

function mnemonicSigner(index: number) {
  return mnemonicToAccount(
    "test test test test test test test test test test test junk",
    { addressIndex: index },
  );
}
