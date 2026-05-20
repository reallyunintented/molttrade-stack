import { createApp } from "../src/server.js";
import { createDbClient, closeDbClient } from "../src/db/client.js";
import type { RelayerContext } from "../src/context.js";
import type {
  AcceptedQuote,
  FirmQuote,
  MMFirmQuote,
  RFQRequest,
  SettlementIntentRef,
  SignedIntentEnvelope,
} from "../../api/src/schemas.js";
import {
  INTENT_TYPES,
  RFQ_REQUEST_TYPES,
  intentDomain,
  rfqRequestDomain,
  toIntentMessage,
  toRFQRequestMessage,
} from "../src/chain/eip712.js";
import {
  enqueueSubmissionJob,
  getQuoteBundleByQuoteId,
  insertAcceptedQuote,
  insertFirmQuote,
  insertRFQRequest,
  insertTxAttempt,
  transitionRequestState,
  type QuoteBundle,
} from "../src/db/repository.js";
import { rfqRequests } from "../src/db/schema.js";
import { BILATERAL_SETTLEMENT_ABI } from "../src/chain/abis.js";
import {
  startSubmissionQueueWorker,
  stopSubmissionQueueWorker,
} from "../src/settlement/queue.js";
import {
  buildSubmitSettlementArgs,
  prepareRawSettlementTransaction,
  signRawSettlementTransaction,
} from "../src/settlement/submit.js";
import { netAmountAfterFee } from "../src/fees.js";
import { createHash } from "node:crypto";
import { encodeAbiParameters, encodeEventTopics, keccak256, parseAbiParameters, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { eq } from "drizzle-orm";
import { vi } from "vitest";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

export const TEST_AUTH_TOKEN = "a".repeat(64);

export const testKeys = {
  agent: "0x1000000000000000000000000000000000000000000000000000000000000001",
  mm: "0x2000000000000000000000000000000000000000000000000000000000000002",
  relayer: "0x3000000000000000000000000000000000000000000000000000000000000003",
} as const;

export const accounts = {
  agentSigner: privateKeyToAccount(testKeys.agent),
  mmSigner: privateKeyToAccount(testKeys.mm),
  relayerSigner: privateKeyToAccount(testKeys.relayer),
};

export const fixtures = {
  chainId: 8453,
  settlementContract: "0x1000000000000000000000000000000000000001" as Address,
  policyRegistry: "0x2000000000000000000000000000000000000002" as Address,
  agentOwner: "0x3000000000000000000000000000000000000003" as Address,
  mmOwner: "0x4000000000000000000000000000000000000004" as Address,
  sellToken: "0x5000000000000000000000000000000000000005" as Address,
  buyToken: "0x6000000000000000000000000000000000000006" as Address,
  requestId: `0x${"11".repeat(32)}` as Hex,
  quoteId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
};

export interface MockChainState {
  activeAgents: Map<string, Address>;
  policyNonces: Map<string, bigint>;
  settlementNonces: Map<string, bigint>;
  feeBps: bigint;
  feeRecipient: Address;
  simulateError: Error | null;
  priorityFee: bigint;
  baseFee: bigint;
  txCount: number;
  gasEstimate: bigint;
  blockNumber: bigint;
  receipts: Map<string, Awaited<ReturnType<RelayerContext["publicClient"]["getTransactionReceipt"]>>>;
  sentRawTransactions: Hex[];
  sendRawTransactionErrors: Error[];
}

export interface TestHarness {
  app: ReturnType<typeof createApp>;
  context: RelayerContext;
  chain: MockChainState;
  close(): void;
}

export function createHarness(options: {
  databaseUrl?: string;
  startWorker?: boolean;
  configOverrides?: Partial<RelayerContext["config"]>;
} = {}): TestHarness {
  const database = createDbClient(options.databaseUrl ?? ":memory:");
  const chain: MockChainState = {
    activeAgents: new Map([
      [fixtures.agentOwner.toLowerCase(), accounts.agentSigner.address],
      [fixtures.mmOwner.toLowerCase(), accounts.mmSigner.address],
    ]),
    policyNonces: new Map([
      [fixtures.agentOwner.toLowerCase(), 1n],
      [fixtures.mmOwner.toLowerCase(), 1n],
    ]),
    settlementNonces: new Map([
      [fixtures.agentOwner.toLowerCase(), 0n],
      [fixtures.mmOwner.toLowerCase(), 0n],
    ]),
    feeBps: 0n,
    feeRecipient: ZERO_ADDRESS,
    simulateError: null,
    priorityFee: 1n,
    baseFee: 1n,
    txCount: 7,
    gasEstimate: 120_000n,
    blockNumber: 100n,
    receipts: new Map(),
    sentRawTransactions: [],
    sendRawTransactionErrors: [],
  };

  const publicClient: RelayerContext["publicClient"] = {
    readContract: vi.fn(async (args: any) => {
      const functionName = args.functionName as string;
      const owner = String(args.args[0]).toLowerCase();
      if (functionName === "activeAgent") {
        return chain.activeAgents.get(owner) ?? ZERO_ADDRESS;
      }
      if (functionName === "policyNonce") {
        return chain.policyNonces.get(owner) ?? 0n;
      }
      if (functionName === "nonces") {
        return chain.settlementNonces.get(owner) ?? 0n;
      }
      if (functionName === "feeBps") {
        return chain.feeBps;
      }
      if (functionName === "feeRecipient") {
        return chain.feeRecipient;
      }
      throw new Error(`Unexpected readContract call: ${functionName}`);
    }),
    simulateContract: vi.fn(async () => {
      if (chain.simulateError) {
        throw chain.simulateError;
      }
      return { result: undefined };
    }),
    estimateMaxPriorityFeePerGas: vi.fn(async () => chain.priorityFee),
    getBlock: vi.fn(async () => ({ baseFeePerGas: chain.baseFee })),
    getTransactionCount: vi.fn(async () => chain.txCount),
    estimateContractGas: vi.fn(async () => chain.gasEstimate),
    sendRawTransaction: vi.fn(async ({ serializedTransaction }) => {
      const error = chain.sendRawTransactionErrors.shift();
      if (error) {
        throw error;
      }
      chain.sentRawTransactions.push(serializedTransaction);
      return keccak256(serializedTransaction);
    }),
    getTransactionReceipt: vi.fn(async ({ hash }) => chain.receipts.get(hash) ?? null),
    getBlockNumber: vi.fn(async () => chain.blockNumber),
  };

  const walletClient: RelayerContext["walletClient"] = {
    account: { address: accounts.relayerSigner.address },
    signTransaction: vi.fn(async (args: any) => accounts.relayerSigner.signTransaction(args)),
  };

  const context: RelayerContext = {
    config: {
      HOST: "127.0.0.1",
      RPC_URL: "http://127.0.0.1:8555",
      RELAYER_PRIVATE_KEY: testKeys.relayer,
      SETTLEMENT_CONTRACT: fixtures.settlementContract,
      POLICY_REGISTRY: fixtures.policyRegistry,
      MM_ALLOWLIST: [fixtures.mmOwner.toLowerCase()],
      TOKEN_ALLOWLIST: [fixtures.sellToken.toLowerCase(), fixtures.buyToken.toLowerCase()],
      CHAIN_ID: fixtures.chainId,
      PORT: 3000,
      DATABASE_URL: options.databaseUrl ?? ":memory:",
      CLOCK_GRACE_SECONDS: 30,
      FINALITY_BLOCKS: 2,
      GAS_BUMP_THRESHOLD_MS: 1,
      TX_MAX_LIFETIME_MS: 60_000,
      RELAYER_AUTH_TOKEN: TEST_AUTH_TOKEN,
      MAKER_AUTH_TOKEN: TEST_AUTH_TOKEN,
      RFQ_RATE_LIMIT_WINDOW_SECS: 60,
      RFQ_RATE_LIMIT_MAX_PER_WINDOW: 100,
      ...options.configOverrides,
    },
    sqlite: database.sqlite,
    db: database.db,
    publicClient,
    walletClient,
    now: () => 1_700_000_000,
    activeWatchers: new Set<string>(),
  };

  try {
    if (options.startWorker !== false) {
      startSubmissionQueueWorker(context);
    }
  } catch (error) {
    closeDbClient(database);
    throw error;
  }

  return {
    app: createApp(context),
    context,
    chain,
    close() {
      context.shutdownRequested = true;
      stopSubmissionQueueWorker(context);
      closeDbClient(database);
    },
  };
}

export async function makeRFQRequest(
  overrides: Partial<RFQRequest> = {},
): Promise<RFQRequest> {
  const base: Omit<RFQRequest, "requestSignature"> = {
    requestId: fixtures.requestId,
    chainId: fixtures.chainId,
    settlementContract: fixtures.settlementContract,
    agentOwner: fixtures.agentOwner,
    sellToken: fixtures.sellToken,
    buyToken: fixtures.buyToken,
    sellAmount: "100",
    minBuyAmount: "200",
    createdAt: 1_700_000_000,
    expiresAt: 1_700_000_300,
    ...overrides,
  };

  const requestSignature = await accounts.agentSigner.signTypedData({
    domain: rfqRequestDomain(base),
    types: RFQ_REQUEST_TYPES,
    primaryType: "RFQRequest",
    message: toRFQRequestMessage({
      ...base,
      requestSignature: `0x${"00".repeat(65)}`,
    }),
  });

  return {
    ...base,
    requestSignature,
  };
}

export async function signIntent(
  intent: SettlementIntentRef,
  signer: typeof accounts.agentSigner | typeof accounts.mmSigner,
): Promise<SignedIntentEnvelope> {
  const envelope = {
    chainId: fixtures.chainId,
    settlementContract: fixtures.settlementContract,
    intent,
  };

  const signature = await signer.signTypedData({
    domain: intentDomain(envelope),
    types: INTENT_TYPES,
    primaryType: "SettlementIntent",
    message: toIntentMessage(intent),
  });

  return {
    ...envelope,
    signature,
  };
}

export async function makeMakerQuote(
  request: RFQRequest,
  overrides: Partial<SettlementIntentRef> = {},
): Promise<{ mmFirmQuote: MMFirmQuote; firmQuote: FirmQuote }> {
  const mmIntent: SettlementIntentRef = {
    owner: fixtures.mmOwner,
    sellToken: request.buyToken,
    sellAmount: request.minBuyAmount,
    buyToken: request.sellToken,
    minBuyAmount: request.sellAmount,
    counterparty: request.agentOwner,
    nonce: "0",
    deadline: request.expiresAt + 60,
    policyNonce: "1",
    maxFeeBps: "0",
    ...overrides,
  };
  const mmSignedIntent = await signIntent(mmIntent, accounts.mmSigner);
  const mmFirmQuote: MMFirmQuote = {
    requestId: request.requestId,
    mmSignedIntent,
  };
  return {
    mmFirmQuote,
    firmQuote: {
      quoteId: quoteIdForRequest(request.requestId),
      requestId: request.requestId,
      mmOwner: mmIntent.owner,
      mmSignedIntent,
      expiresAt: request.expiresAt,
    },
  };
}

export async function makeAcceptedQuote(
  request: RFQRequest,
  firmQuote: FirmQuote,
  overrides: Partial<SettlementIntentRef> = {},
): Promise<AcceptedQuote> {
  const intent: SettlementIntentRef = {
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
    ...overrides,
  };

  return {
    quoteId: firmQuote.quoteId,
    agentSignedIntent: await signIntent(intent, accounts.agentSigner),
  };
}

export async function postJson(harness: TestHarness, path: string, body: unknown): Promise<Response> {
  return harness.app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${harness.context.config.RELAYER_AUTH_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
}

export async function getJson(harness: TestHarness, path: string): Promise<Response> {
  return harness.app.request(path, {
    method: "GET",
    headers: {
      authorization: `Bearer ${harness.context.config.RELAYER_AUTH_TOKEN}`,
    },
  });
}

export async function patchJson(harness: TestHarness, path: string, body: unknown): Promise<Response> {
  return harness.app.request(path, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${harness.context.config.RELAYER_AUTH_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
}

export async function seedQuotedBundle(harness: TestHarness, requestOverrides: Partial<RFQRequest> = {}): Promise<{
  request: RFQRequest;
  firmQuote: FirmQuote;
}> {
  const request = await makeRFQRequest(requestOverrides);
  const requestRow = insertRFQRequest(harness.context.db, request, harness.context.now(), fixtures.mmOwner);
  const { firmQuote } = await makeMakerQuote(request);
  insertFirmQuote(harness.context.db, {
    rfqRequestId: requestRow.id,
    firmQuote,
    receivedAt: harness.context.now(),
  });
  transitionRequestState(harness.context.db, requestRow, "quoted");
  return { request, firmQuote };
}

export async function seedAcceptedBundle(harness: TestHarness, requestOverrides: Partial<RFQRequest> = {}): Promise<{
  request: RFQRequest;
  firmQuote: FirmQuote;
  acceptedQuote: AcceptedQuote;
}> {
  const { request, firmQuote } = await seedQuotedBundle(harness, requestOverrides);
  const requestRow = harness.context.db
    .select()
    .from(rfqRequests)
    .where(eq(rfqRequests.requestId, request.requestId))
    .get()!;
  const acceptedQuote = await makeAcceptedQuote(request, firmQuote);
  insertAcceptedQuote(harness.context.db, {
    acceptedQuote,
    snapshots: {
      activeAgent: accounts.agentSigner.address,
      policyNonce: 1n,
      settlementNonce: 0n,
    },
    acceptedAt: harness.context.now(),
  });
  transitionRequestState(harness.context.db, requestRow, "accepted");
  return { request, firmQuote, acceptedQuote };
}

export async function seedQueuedBundle(harness: TestHarness, requestOverrides: Partial<RFQRequest> = {}): Promise<QuoteBundle> {
  const { request, firmQuote } = await seedAcceptedBundle(harness, requestOverrides);
  let requestRow = harness.context.db
    .select()
    .from(rfqRequests)
    .where(eq(rfqRequests.requestId, request.requestId))
    .get()!;
  requestRow = transitionRequestState(harness.context.db, requestRow, "simulating");
  requestRow = transitionRequestState(harness.context.db, requestRow, "queued");
  enqueueSubmissionJob(harness.context.db, {
    jobId: firmQuote.quoteId,
    sender: accounts.relayerSigner.address,
    enqueuedAt: harness.context.now(),
  });
  return getQuoteBundleByQuoteId(harness.context.db, firmQuote.quoteId)!;
}

export async function seedSubmittingBundle(
  harness: TestHarness,
  options: {
    submittedAt?: number;
  } = {},
): Promise<QuoteBundle> {
  const queued = await seedQueuedBundle(harness);
  transitionRequestState(harness.context.db, queued.request, "submitting");
  const attemptParams = await buildStoredAttempt(harness, queued);

  insertTxAttempt(harness.context.db, {
    jobId: queued.firmQuote!.quoteId,
    senderNonce: harness.chain.txCount,
    calldata: attemptParams.calldata,
    txHash: attemptParams.txHash,
    gasLimit: attemptParams.gasLimit,
    maxFeePerGas: attemptParams.maxFeePerGas,
    maxPriorityFeePerGas: attemptParams.maxPriorityFeePerGas,
    submittedAt: options.submittedAt,
    outcome: "pending",
  });

  return getQuoteBundleByQuoteId(harness.context.db, queued.firmQuote!.quoteId)!;
}

export async function seedSubmittedBundle(harness: TestHarness): Promise<QuoteBundle> {
  const queued = await seedQueuedBundle(harness);
  let requestRow = transitionRequestState(harness.context.db, queued.request, "submitting");
  requestRow = transitionRequestState(harness.context.db, requestRow, "submitted");
  const attemptParams = await buildStoredAttempt(harness, queued);

  insertTxAttempt(harness.context.db, {
    jobId: queued.firmQuote!.quoteId,
    senderNonce: harness.chain.txCount,
    calldata: attemptParams.calldata,
    txHash: attemptParams.txHash,
    gasLimit: attemptParams.gasLimit,
    maxFeePerGas: attemptParams.maxFeePerGas,
    maxPriorityFeePerGas: attemptParams.maxPriorityFeePerGas,
    submittedAt: harness.context.now(),
    outcome: "pending",
  });

  return getQuoteBundleByQuoteId(harness.context.db, queued.firmQuote!.quoteId)!;
}

export function makeSettledReceiptLog(args: {
  ownerA: Address;
  ownerB: Address;
  tokenA: Address;
  tokenB: Address;
  amountA: bigint;
  amountB: bigint;
  feeAmountA?: bigint;
  feeAmountB?: bigint;
  feeRecipient?: Address;
  feeBps?: bigint;
}) {
  return {
    address: fixtures.settlementContract,
    topics: encodeEventTopics({
      abi: BILATERAL_SETTLEMENT_ABI,
      eventName: "Settled",
      args: {
        ownerA: args.ownerA,
        ownerB: args.ownerB,
      },
    }) as readonly Hex[],
    data: encodeAbiParameters(
      parseAbiParameters(
        "address tokenA, address tokenB, uint256 amountA, uint256 amountB, uint256 feeAmountA, uint256 feeAmountB, address feeRecipient, uint256 feeBps",
      ),
      [
        args.tokenA,
        args.tokenB,
        args.amountA,
        args.amountB,
        args.feeAmountA ?? 0n,
        args.feeAmountB ?? 0n,
        args.feeRecipient ?? ZERO_ADDRESS,
        args.feeBps ?? 0n,
      ],
    ),
    logIndex: 0,
  };
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function quoteIdForRequest(requestId: string): string {
  const hex = createHash("sha256").update(requestId).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `a${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

async function buildStoredAttempt(harness: TestHarness, bundle: QuoteBundle) {
  const submitArgs = buildSubmitSettlementArgs(bundle);
  const params = await prepareRawSettlementTransaction(
    harness.context,
    submitArgs,
    harness.chain.txCount,
  );
  const signed = await signRawSettlementTransaction(harness.context, params);

  return {
    calldata: params.data,
    txHash: signed.txHash,
    gasLimit: params.gasLimit,
    maxFeePerGas: params.maxFeePerGas,
    maxPriorityFeePerGas: params.maxPriorityFeePerGas,
  };
}
