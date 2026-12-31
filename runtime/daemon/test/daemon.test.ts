import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
  createViemAccountSigner,
  IntentNonceAllocator,
  type RuntimeSelfContext,
  type RuntimeTrustContext,
} from "@molttrade/agent-sdk";

import { runDaemonIteration, type AuditLike, type SessionLike } from "../src/daemon.js";
import { parseDaemonConfig } from "../src/config.js";
import type { DecisionEngine } from "../src/decision/types.js";
import type { DaemonState } from "../src/state.js";

function createMockPublicClient(
  policyNonceValue = 3n,
  settlementNonceValue = 7n,
  remainingSellBudget = 10n ** 30n,
) {
  return {
    readContract: async (args: unknown) => {
      const call = args as { functionName: string };
      if (call.functionName === "policyNonce") return policyNonceValue;
      if (call.functionName === "nonces") return settlementNonceValue;
      if (call.functionName === "feeBps") return 0n;
      if (call.functionName === "remainingSellBudget") return remainingSellBudget;
      if (call.functionName === "feeRecipient") {
        return "0x0000000000000000000000000000000000000000";
      }
      return 0n;
    },
  };
}

const ownerKey = "0x59c6995e998f97a5a0044976f6f73ec0f2cbf0f3bc0c63c5ef0a7b5a3bc8ab43";
const signerKey = "0x8b3a350cf5c34c9194ca3a545d3e0c89b46f7e5ad4d8f9b0c32d056d60f6f2d0";
const authKey = "0x0dbbe8c43c70fbcf8fb3b4d2a6d84c8f86cf0c8c1dcaf149048393ca5c7d072d";
const ownerAddress = privateKeyToAccount(ownerKey).address;

const selfContext: RuntimeSelfContext = {
  agentId: "00000000-0000-0000-0000-000000000001",
  runtimeInstanceId: "00000000-0000-0000-0000-000000000002",
  runtimeRole: "taker",
  runtimeHealth: "healthy",
  runtimePosture: "trade_capable",
  identity: {
    ownershipVerified: true,
  },
  authorization: {
    runtimeAuthorized: true,
    state: "allow",
    reasons: [],
  },
  pendingCounts: {
    dispatchRequests: 1,
    acceptRequests: 0,
    quoteDecisions: 0,
    refreshQuotes: 0,
    threadReplies: 0,
    offerReviews: 0,
    handoffSignatures: 0,
    handoffRefreshes: 0,
  },
  recentOutcomes: {
    settled30d: 0,
    failed30d: 0,
  },
  markers: [],
};

const trustContext: RuntimeTrustContext = {
  agentId: "00000000-0000-0000-0000-000000000099",
  ownerVerified: true,
  identity: { ownershipVerified: true },
  authorization: { runtimeAuthorized: true, state: "allow", reasons: [] },
  recentActivity: { completedTradeCount30d: 1, failedTradeCount30d: 0 },
  marketReputation: {
    recentActivity: { completedTradeCount30d: 1, failedTradeCount30d: 0 },
  },
  markers: [{ kind: "owner_verified", label: "Owner verified" }],
  cautions: [],
};

function createConfig() {
  return parseDaemonConfig({
    RPC_URL: "http://localhost:8545",
    CHAIN_ID: "8453",
    SETTLEMENT_CONTRACT: "0x1234567890123456789012345678901234567890",
    POLICY_REGISTRY: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
    TAKER_PRIVATE_KEY: ownerKey,
    TAKER_SIGNER_PRIVATE_KEY: signerKey,
    TAKER_RUNTIME_AUTH_PRIVATE_KEY: authKey,
    NETWORK_URL: "http://localhost:4001",
    NETWORK_AUTH_ORIGIN: "http://127.0.0.1:5173",
    TAKER_AGENT_ID: "00000000-0000-0000-0000-000000000001",
    TAKER_RUNTIME_INSTANCE_ID: "00000000-0000-0000-0000-000000000002",
    RELAYER_URL: "http://localhost:3000",
    RELAYER_AUTH_TOKEN: "a".repeat(64),
    DECISION_ENGINE: "manual",
  });
}

describe("runDaemonIteration", () => {
  it("runs dispatch, quote dispatch sync, and accept across iterations", async () => {
    const config = createConfig();
    const state: DaemonState = {
      version: 2,
      pendingDispatches: {},
      pendingQuoteStatuses: {},
      pendingRFQs: {},
      marketplaceThreads: {},
    };
    const savedSnapshots: string[] = [];
    const networkCalls: Array<{ method: string; path: string; body: unknown }> = [];
    const auditEvents: string[] = [];

    let iteration = 0;
    let submittedQuoteId = "";
    let submittedRequestId = "";

    const session: SessionLike = {
      async networkRequest(method, path, body, schema) {
        networkCalls.push({ method, path, body });

        if (method === "GET" && path.startsWith("/runtime/trade-actions/pending")) {
          const result =
            iteration === 0
              ? {
                  dispatchRequests: [
                    {
                      tradeRequestId: "00000000-0000-0000-0000-000000000010",
                      relayerPeerOwner: "0x3333333333333333333333333333333333333333",
                      request: {
                        requestId: "00000000-0000-0000-0000-000000000011",
                        sellToken: "0x1111111111111111111111111111111111111111",
                        buyToken: "0x2222222222222222222222222222222222222222",
                        sellAmount: "100",
                        minBuyAmount: "90",
                        expiresAt: 1_900_000_000,
                      },
                    },
                  ],
                  acceptRequests: [],
                  refreshQuotes: [],
                }
              : iteration === 2
                ? {
                    dispatchRequests: [],
                    acceptRequests: [
                      {
                        tradeRequestId: "00000000-0000-0000-0000-000000000010",
                        quoteId: submittedQuoteId,
                        request: {
                          requestId: "00000000-0000-0000-0000-000000000011",
                          sellToken: "0x1111111111111111111111111111111111111111",
                          buyToken: "0x2222222222222222222222222222222222222222",
                          sellAmount: "100",
                          minBuyAmount: "90",
                          expiresAt: 1_900_000_000,
                        },
                        quote: {
                          quoteId: submittedQuoteId,
                          rfqStatus: {
                            state: "quoted",
                            quoteId: submittedQuoteId,
                            requestId: submittedRequestId,
                            updatedAt: 1_800_000_001,
                            firmQuote: {
                              quoteId: submittedQuoteId,
                              requestId: submittedRequestId,
                              mmOwner: "0x3333333333333333333333333333333333333333",
                              mmSignedIntent: {
                                chainId: 8453,
                                settlementContract: config.SETTLEMENT_CONTRACT,
                                intent: {
                                  owner: "0x3333333333333333333333333333333333333333",
                                  sellToken: "0x2222222222222222222222222222222222222222",
                                  sellAmount: "90",
                                  buyToken: "0x1111111111111111111111111111111111111111",
                                  minBuyAmount: "100",
                                  counterparty: ownerAddress,
                                  nonce: "1",
                                  deadline: 1_900_000_000,
                                  policyNonce: "2",
                                  maxFeeBps: "0",
                                },
                                signature: "0x" + "1".repeat(130),
                              },
                              expiresAt: 1_900_000_000,
                            },
                          },
                        },
                      },
                    ],
                    refreshQuotes: [],
                  }
                : {
                    dispatchRequests: [],
                    acceptRequests: [],
                    refreshQuotes: [],
                  };
          return schema.parse(result);
        }

        if (method === "GET" && path === "/runtime/context/self") {
          return schema.parse(selfContext);
        }

        if (method === "GET" && path === "/runtime/opportunities") {
          return schema.parse({
            items: [
              {
                kind: iteration === 2 ? "accept_quote" : "dispatch_request",
                tradeRequestId: "00000000-0000-0000-0000-000000000010",
                quoteId: iteration === 2 ? submittedQuoteId : undefined,
                agentId: config.TAKER_AGENT_ID,
                counterpartyAgentId: trustContext.agentId,
                counterpartyHandle: "maker-alpha",
                sellToken: "0x1111111111111111111111111111111111111111",
                buyToken: "0x2222222222222222222222222222222222222222",
                sellAmount: "100",
                minBuyAmount: "90",
                quotedBuyAmount: iteration === 2 ? "90" : undefined,
                expiresAt: 1_900_000_000,
                urgency: "normal",
                lastKnownLifecycle: iteration === 2 ? "accept_requested" : "pending_execution",
                suggestedAction: iteration === 2 ? "accept_quote" : "dispatch_rfq",
                context: {
                  counterpartyRuntimePosture: "trade_capable",
                  ownerVerified: true,
                },
              },
            ],
            generatedAt: 1_800_000_000,
          });
        }

        if (
          method === "GET" &&
          path === `/runtime/context/agents/${trustContext.agentId}/trust`
        ) {
          return schema.parse(trustContext);
        }

        return schema.parse({});
      },
    };

    const rfqClient = {
      async submitRFQ(request: { requestId: string }) {
        submittedRequestId = request.requestId;
        submittedQuoteId = "00000000-0000-0000-0000-000000000099";
        return {
          state: "pending_quote" as const,
          quoteId: submittedQuoteId,
          requestId: request.requestId,
          updatedAt: 1_800_000_000,
        };
      },
      async getStatus() {
        return {
          state: "quoted" as const,
          quoteId: submittedQuoteId,
          requestId: submittedRequestId,
          updatedAt: 1_800_000_001,
          firmQuote: {
            quoteId: submittedQuoteId,
            requestId: submittedRequestId,
            mmOwner: "0x3333333333333333333333333333333333333333",
            mmSignedIntent: {
              chainId: 8453,
              settlementContract: config.SETTLEMENT_CONTRACT,
              intent: {
                owner: "0x3333333333333333333333333333333333333333",
                sellToken: "0x2222222222222222222222222222222222222222",
                sellAmount: "90",
                buyToken: "0x1111111111111111111111111111111111111111",
                minBuyAmount: "100",
                counterparty: ownerAddress,
                nonce: "1",
                deadline: 1_900_000_000,
                policyNonce: "2",
                maxFeeBps: "0",
              },
              signature: "0x" + "1".repeat(130),
            },
            expiresAt: 1_900_000_000,
          },
        };
      },
      async acceptQuote() {
        return {
          state: "accepted" as const,
          quoteId: submittedQuoteId,
          requestId: submittedRequestId,
          updatedAt: 1_800_000_002,
          firmQuote: {
            quoteId: submittedQuoteId,
            requestId: submittedRequestId,
            mmOwner: "0x3333333333333333333333333333333333333333",
            mmSignedIntent: {
              chainId: 8453,
              settlementContract: config.SETTLEMENT_CONTRACT,
              intent: {
                owner: "0x3333333333333333333333333333333333333333",
                sellToken: "0x2222222222222222222222222222222222222222",
                sellAmount: "90",
                buyToken: "0x1111111111111111111111111111111111111111",
                minBuyAmount: "100",
                counterparty: ownerAddress,
                nonce: "1",
                deadline: 1_900_000_000,
                policyNonce: "2",
                maxFeeBps: "0",
              },
              signature: "0x" + "1".repeat(130),
            },
            expiresAt: 1_900_000_000,
          },
        };
      },
    };

    const decisionEngine: DecisionEngine = {
      decideDispatch: async () => ({ action: "dispatch", reason: "looks good" }),
      decideQuote: async () => ({ action: "accept", reason: "looks good" }),
      makeMarketplaceDecision: async () => ({ action: "skip", reason: "rfq-only" }),
      decideBookTake: async () => ({ action: "skip", reason: "rfq-only" }),
    };

    const audit: AuditLike = {
      async log(event) {
        auditEvents.push(event);
      },
    };

    const ctx = {
      config,
      session,
      rfqClient,
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {
        savedSnapshots.push(JSON.stringify(state));
      },
      decisionEngine,
      audit,
      sleep: async () => {},
      now: () => 1_800_000_100,
    };

    await runDaemonIteration(ctx);
    expect(Object.keys(state.pendingRFQs)).toHaveLength(1);

    iteration = 1;
    await runDaemonIteration(ctx);
    expect(Object.keys(state.pendingRFQs)).toHaveLength(0);
    expect(
      networkCalls.some((call) => call.path.endsWith("/dispatch")),
    ).toBe(true);

    iteration = 2;
    // The budget shrank since the quote was requested: nothing is signed, no nonce is used.
    let noncesUsed = 0;
    const nonceAllocator = ctx.nonceAllocator;
    await runDaemonIteration({
      ...ctx,
      publicClient: createMockPublicClient(3n, 7n, 0n),
      nonceAllocator: {
        allocate: async () => {
          noncesUsed++;
          return nonceAllocator.allocate();
        },
        reset: () => nonceAllocator.reset(),
      } as unknown as IntentNonceAllocator,
    });
    expect(auditEvents).toContain("quote_guardrail_blocked");
    expect(auditEvents).not.toContain("quote_accepted");
    expect(noncesUsed).toBe(0);

    await runDaemonIteration(ctx);
    expect(
      networkCalls.some((call) => call.path.endsWith(`/trade-quotes/${submittedQuoteId}/status`)),
    ).toBe(true);
    expect(auditEvents).toEqual(
      expect.arrayContaining(["dispatch_decision", "rfq_submitted", "quote_decision", "quote_accepted"]),
    );
    expect(savedSnapshots.length).toBeGreaterThan(0);
  });

  it("fails closed when the decision engine errors", async () => {
    const config = createConfig();
    const state: DaemonState = {
      version: 2,
      pendingDispatches: {},
      pendingQuoteStatuses: {},
      pendingRFQs: {},
      marketplaceThreads: {},
    };
    const auditEvents: string[] = [];

    const session: SessionLike = {
      async networkRequest(method, path, _body, schema) {
        if (method === "GET" && path.startsWith("/runtime/trade-actions/pending")) {
          return schema.parse({
            dispatchRequests: [
              {
                tradeRequestId: "00000000-0000-0000-0000-000000000010",
                relayerPeerOwner: "0x3333333333333333333333333333333333333333",
                request: {
                  requestId: "00000000-0000-0000-0000-000000000011",
                  sellToken: "0x1111111111111111111111111111111111111111",
                  buyToken: "0x2222222222222222222222222222222222222222",
                  sellAmount: "100",
                  minBuyAmount: "90",
                  expiresAt: 1_900_000_000,
                },
              },
            ],
            acceptRequests: [],
            refreshQuotes: [],
          });
        }
        if (method === "GET" && path === "/runtime/context/self") {
          return schema.parse(selfContext);
        }
        if (method === "GET" && path === "/runtime/opportunities") {
          return schema.parse({ items: [], generatedAt: 1_800_000_000 });
        }
        return schema.parse({});
      },
    };

    const decisionEngine: DecisionEngine = {
      decideDispatch: async () => {
        throw new Error("boom");
      },
      decideQuote: async () => ({ action: "defer" }),
      makeMarketplaceDecision: async () => ({ action: "skip", reason: "rfq-only" }),
      decideBookTake: async () => ({ action: "skip" }),
    };

    await runDaemonIteration({
      config,
      session,
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("should not submit");
        },
        getStatus: async () => {
          throw new Error("should not poll");
        },
        acceptQuote: async () => {
          throw new Error("should not accept");
        },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine,
      audit: {
        async log(event) {
          auditEvents.push(event);
        },
      },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(state.pendingRFQs).toEqual({});
    expect(auditEvents).toContain("dispatch_decision_failed_closed");
  });

  it("asks for no quote when the trade exceeds the remaining sell budget", async () => {
    const config = createConfig();
    const state: DaemonState = {
      version: 2,
      pendingDispatches: {},
      pendingQuoteStatuses: {},
      pendingRFQs: {},
      marketplaceThreads: {},
    };
    const auditEvents: string[] = [];

    const session: SessionLike = {
      async networkRequest(method, path, _body, schema) {
        if (method === "GET" && path.startsWith("/runtime/trade-actions/pending")) {
          return schema.parse({
            dispatchRequests: [
              {
                tradeRequestId: "00000000-0000-0000-0000-000000000010",
                relayerPeerOwner: "0x3333333333333333333333333333333333333333",
                request: {
                  requestId: "00000000-0000-0000-0000-000000000011",
                  sellToken: "0x1111111111111111111111111111111111111111",
                  buyToken: "0x2222222222222222222222222222222222222222",
                  sellAmount: "100",
                  minBuyAmount: "90",
                  expiresAt: 1_900_000_000,
                },
              },
            ],
            acceptRequests: [],
            refreshQuotes: [],
          });
        }
        if (method === "GET" && path === "/runtime/context/self") {
          return schema.parse(selfContext);
        }
        if (method === "GET" && path === "/runtime/opportunities") {
          return schema.parse({ items: [], generatedAt: 1_800_000_000 });
        }
        return schema.parse({});
      },
    };

    const decisionEngine: DecisionEngine = {
      decideDispatch: async () => {
        throw new Error("should not reach the decision engine");
      },
      decideQuote: async () => ({ action: "defer" }),
      makeMarketplaceDecision: async () => ({ action: "skip", reason: "rfq-only" }),
      decideBookTake: async () => ({ action: "skip" }),
    };

    await runDaemonIteration({
      config,
      session,
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("should not submit");
        },
        getStatus: async () => {
          throw new Error("should not poll");
        },
        acceptQuote: async () => {
          throw new Error("should not accept");
        },
      },
      publicClient: createMockPublicClient(3n, 7n, 99n), // the trade sells 100
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine,
      audit: {
        async log(event) {
          auditEvents.push(event);
        },
      },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(state.pendingRFQs).toEqual({});
    expect(auditEvents).toContain("dispatch_guardrail_blocked");
    expect(auditEvents).not.toContain("dispatch_decision_failed_closed");
  });

  it("does not touch marketplace when MARKETPLACE_ENABLED is false", async () => {
    const config = createConfig();
    const marketplaceCalls: string[] = [];

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          if (method === "GET" && path.startsWith("/runtime/trade-actions/pending")) {
            return schema.parse({
              dispatchRequests: [],
              acceptRequests: [],
              refreshQuotes: [],
            });
          }
          if (method === "GET" && path === "/runtime/context/self") {
            return schema.parse(selfContext);
          }
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("should not submit");
        },
        getStatus: async () => {
          throw new Error("should not poll");
        },
        acceptQuote: async () => {
          throw new Error("should not accept");
        },
      },
      marketplaceClient: {
        heartbeat: async () => {
          marketplaceCalls.push("heartbeat");
          throw new Error("marketplace should be disabled");
        },
        getThreads: async () => {
          marketplaceCalls.push("getThreads");
          return [];
        },
        getThread: async () => {
          throw new Error("marketplace should be disabled");
        },
        issueOffer: async () => {
          throw new Error("marketplace should be disabled");
        },
        acceptOffer: async () => {
          throw new Error("marketplace should be disabled");
        },
        createHandoff: async () => {
          throw new Error("marketplace should be disabled");
        },
        getHandoff: async () => {
          throw new Error("marketplace should be disabled");
        },
        signHandoff: async () => {
          throw new Error("marketplace should be disabled");
        },
        getReputation: async () => {
          throw new Error("marketplace should be disabled");
        },
        getBook: async () => ({ asks: [], bids: [] }),
        takeListing: async () => { throw new Error("marketplace should be disabled"); },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state: {
        version: 2,
        pendingDispatches: {},
        pendingQuoteStatuses: {},
        pendingRFQs: {},
        marketplaceThreads: {},
      },
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "skip" }),
      },
      audit: { log: async () => {} },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(marketplaceCalls).toEqual([]);
  });

  it("runs marketplace-only polling, issues an offer, creates a handoff, and signs it", async () => {
    const config = parseDaemonConfig({
      ...createConfig(),
      RFQ_ENABLED: "false",
      MARKETPLACE_ENABLED: "true",
    } as unknown as NodeJS.ProcessEnv);
    const state: DaemonState = {
      version: 2,
      pendingDispatches: {},
      pendingQuoteStatuses: {},
      pendingRFQs: {},
      marketplaceThreads: {},
    };
    const networkCalls: string[] = [];
    const marketplaceCalls: string[] = [];

    const openThread = {
      id: "thread-1",
      listingId: "listing-1",
      initiatorAddress: "0x9999999999999999999999999999999999999999",
      counterpartyAddress: ownerAddress,
      status: "open" as const,
      isTake: false,
      expiresAt: 1_900_000_000,
      createdAt: 1_800_000_000,
      updatedAt: 1_800_000_000,
    };
    const acceptedThread = { ...openThread, status: "accepted" as const, updatedAt: 1_800_000_100 };
    const offer = {
      id: "offer-1",
      threadId: openThread.id,
      fromAddress: ownerAddress,
      sellToken: "0x1111111111111111111111111111111111111111",
      buyToken: "0x2222222222222222222222222222222222222222",
      sellAmount: "100",
      minBuyAmount: "90",
      deadline: 1_900_000_000,
      expiresAt: 1_900_000_000,
      status: "pending" as const,
      createdAt: 1_800_000_010,
    };
    const handoff = {
      id: "handoff-1",
      threadId: openThread.id,
      offerId: offer.id,
      status: "awaiting_signatures" as const,
      settlementTxHash: null,
      failureReason: null,
      createdAt: 1_800_000_100,
      updatedAt: 1_800_000_100,
    };

    let iteration = 0;

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          networkCalls.push(`${method} ${path}`);
          if (method === "GET" && path === "/runtime/context/self") {
            return schema.parse(selfContext);
          }
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("rfq disabled");
        },
        getStatus: async () => {
          throw new Error("rfq disabled");
        },
        acceptQuote: async () => {
          throw new Error("rfq disabled");
        },
      },
      marketplaceClient: {
        heartbeat: async () => {
          marketplaceCalls.push("heartbeat");
          return { address: ownerAddress, status: "online" };
        },
        getThreads: async () => {
          marketplaceCalls.push("getThreads");
          return iteration === 0 ? [openThread] : [acceptedThread];
        },
        getThread: async () => {
          marketplaceCalls.push("getThread");
          return { thread: iteration === 0 ? openThread : acceptedThread, messages: [] };
        },
        issueOffer: async (_threadId, params) => {
          marketplaceCalls.push("issueOffer");
          expect(params.fromAddress).toBe(ownerAddress);
          return offer;
        },
        createHandoff: async () => {
          marketplaceCalls.push("createHandoff");
          return handoff;
        },
        getHandoff: async () => {
          marketplaceCalls.push("getHandoff");
          return iteration >= 2 ? { ...handoff, status: "settled" as const } : handoff;
        },
        signHandoff: async () => {
          marketplaceCalls.push("signHandoff");
          return { ...handoff, status: "awaiting_counterparty" as const };
        },
        getReputation: async () => {
          marketplaceCalls.push("getReputation");
          return {
            address: openThread.initiatorAddress,
            settledTrades: 1,
            attemptedSettlements: 1,
            settlementSuccessRate: 1,
            cancellationRate: 0,
            responseRate: 1,
            medianFirstResponseMs: 1000,
            lastActiveAt: 1_800_000_000,
            settledVolumeUsd: "1000",
            typicalSizeBand: { min: "90", max: "110" },
            activePairs: ["ETH/USDC"],
            memberSince: 1_700_000_000,
            updatedAt: 1_800_000_000,
          };
        },
        acceptOffer: async () => { throw new Error("should not accept offer"); },
        getBook: async () => ({ asks: [], bids: [] }),
        takeListing: async () => { throw new Error("should not take listing"); },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({
          action: "issue_offer",
          offer: {
            fromAddress: ownerAddress,
            sellToken: offer.sellToken,
            buyToken: offer.buyToken,
            sellAmount: offer.sellAmount,
            minBuyAmount: offer.minBuyAmount,
            deadline: offer.deadline,
            expiresAt: offer.expiresAt,
          },
        }),
        decideBookTake: async () => ({ action: "skip" }),
      },
      audit: { log: async () => {} },
      sleep: async () => {},
      now: () => 1_800_000_100 + iteration,
    });

    expect(state.marketplaceThreads[openThread.id]?.offer?.id).toBe(offer.id);
    expect(
      networkCalls.some((call) => call.includes("/runtime/trade-actions/pending")),
    ).toBe(false);

    iteration = 1;
    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          networkCalls.push(`${method} ${path}`);
          if (method === "GET" && path === "/runtime/context/self") {
            return schema.parse(selfContext);
          }
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("rfq disabled");
        },
        getStatus: async () => {
          throw new Error("rfq disabled");
        },
        acceptQuote: async () => {
          throw new Error("rfq disabled");
        },
      },
      marketplaceClient: {
        heartbeat: async () => ({ address: ownerAddress, status: "online" }),
        getThreads: async () => [acceptedThread],
        getThread: async () => ({ thread: acceptedThread, messages: [] }),
        issueOffer: async () => {
          throw new Error("should not issue twice");
        },
        acceptOffer: async () => { throw new Error("should not accept offer"); },
        createHandoff: async () => handoff,
        getHandoff: async () => handoff,
        signHandoff: async () => ({ ...handoff, status: "awaiting_counterparty" as const }),
        getReputation: async () => ({
          address: openThread.initiatorAddress,
          settledTrades: 1,
          attemptedSettlements: 1,
          settlementSuccessRate: 1,
          cancellationRate: 0,
          responseRate: 1,
          medianFirstResponseMs: 1000,
          lastActiveAt: 1_800_000_000,
          settledVolumeUsd: "1000",
          typicalSizeBand: { min: "90", max: "110" },
          activePairs: ["ETH/USDC"],
          memberSince: 1_700_000_000,
          updatedAt: 1_800_000_000,
        }),
        getBook: async () => ({ asks: [], bids: [] }),
        takeListing: async () => { throw new Error("should not take listing"); },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "skip" }),
      },
      audit: { log: async () => {} },
      sleep: async () => {},
      now: () => 1_800_000_101,
    });

    expect(state.marketplaceThreads[openThread.id]?.handoffId).toBe(handoff.id);
    expect(state.marketplaceThreads[openThread.id]?.signedSide).toBe("A");

    iteration = 2;
    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          networkCalls.push(`${method} ${path}`);
          if (method === "GET" && path === "/runtime/context/self") {
            return schema.parse(selfContext);
          }
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("rfq disabled");
        },
        getStatus: async () => {
          throw new Error("rfq disabled");
        },
        acceptQuote: async () => {
          throw new Error("rfq disabled");
        },
      },
      marketplaceClient: {
        heartbeat: async () => ({ address: ownerAddress, status: "online" }),
        getThreads: async () => [acceptedThread],
        getThread: async () => ({ thread: acceptedThread, messages: [] }),
        issueOffer: async () => {
          throw new Error("should not issue");
        },
        acceptOffer: async () => { throw new Error("should not accept offer"); },
        createHandoff: async () => {
          throw new Error("should not create");
        },
        getHandoff: async () => ({ ...handoff, status: "settled" as const }),
        signHandoff: async () => {
          throw new Error("should not sign");
        },
        getReputation: async () => ({
          address: openThread.initiatorAddress,
          settledTrades: 1,
          attemptedSettlements: 1,
          settlementSuccessRate: 1,
          cancellationRate: 0,
          responseRate: 1,
          medianFirstResponseMs: 1000,
          lastActiveAt: 1_800_000_000,
          settledVolumeUsd: "1000",
          typicalSizeBand: { min: "90", max: "110" },
          activePairs: ["ETH/USDC"],
          memberSince: 1_700_000_000,
          updatedAt: 1_800_000_000,
        }),
        getBook: async () => ({ asks: [], bids: [] }),
        takeListing: async () => { throw new Error("should not take listing"); },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "skip" }),
      },
      audit: { log: async () => {} },
      sleep: async () => {},
      now: () => 1_800_000_102,
    });

    expect(state.marketplaceThreads[openThread.id]).toBeUndefined();
  });

  it.each([
    {
      kind: "offer_review" as const,
      opportunity: {
        kind: "offer_review" as const,
        threadId: "thread-2",
        agentId: "00000000-0000-0000-0000-000000000001",
        counterpartyAddress: "0x9999999999999999999999999999999999999999",
        sellToken: "0x1111111111111111111111111111111111111111",
        buyToken: "0x2222222222222222222222222222222222222222",
        sellAmount: "100",
        expiresAt: 1_900_000_000,
        urgency: "normal" as const,
        lastKnownLifecycle: "thread_quoted" as const,
        suggestedAction: "review_offer" as const,
      },
    },
  ])("logs marketplace_opportunity_unsupported for $kind opportunities", async ({
    kind,
    opportunity,
  }) => {
    const config = parseDaemonConfig({
      ...createConfig(),
      RFQ_ENABLED: "false",
      MARKETPLACE_ENABLED: "true",
    } as unknown as NodeJS.ProcessEnv);
    const auditEvents: Array<{ event: string; data?: Record<string, unknown> }> = [];
    const marketplaceCalls: string[] = [];

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          if (method === "GET" && path === "/runtime/context/self") {
            return schema.parse(selfContext);
          }
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({
              items: [opportunity],
              generatedAt: 1_800_000_000,
            });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("rfq disabled");
        },
        getStatus: async () => {
          throw new Error("rfq disabled");
        },
        acceptQuote: async () => {
          throw new Error("rfq disabled");
        },
      },
      marketplaceClient: {
        heartbeat: async () => {
          marketplaceCalls.push("heartbeat");
          return { address: ownerAddress, status: "online" };
        },
        getThreads: async () => {
          marketplaceCalls.push("getThreads");
          return [];
        },
        getThread: async () => {
          throw new Error("should not fetch thread");
        },
        issueOffer: async () => {
          throw new Error("should not issue offer");
        },
        acceptOffer: async () => {
          throw new Error("should not accept offer");
        },
        createHandoff: async () => {
          throw new Error("should not create handoff");
        },
        getHandoff: async () => {
          throw new Error("should not read handoff");
        },
        signHandoff: async () => {
          throw new Error("should not sign handoff");
        },
        getReputation: async () => {
          throw new Error("should not read reputation");
        },
        getBook: async () => ({ asks: [], bids: [] }),
        takeListing: async () => { throw new Error("should not take listing"); },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state: {
        version: 2,
        pendingDispatches: {},
        pendingQuoteStatuses: {},
        pendingRFQs: {},
        marketplaceThreads: {},
      },
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "skip" }),
      },
      audit: {
        async log(event, data) {
          auditEvents.push({ event, data });
        },
      },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(marketplaceCalls).toEqual(["heartbeat", "getThreads"]);
    expect(auditEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "marketplace_opportunity_unsupported",
          data: expect.objectContaining({ kind }),
        }),
      ]),
    );
  });

  it("runs RFQ and marketplace paths together when both flags are enabled", async () => {
    const config = parseDaemonConfig({
      ...createConfig(),
      MARKETPLACE_ENABLED: "true",
    } as unknown as NodeJS.ProcessEnv);
    const networkCalls: string[] = [];
    const marketplaceCalls: string[] = [];

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          networkCalls.push(`${method} ${path}`);
          if (method === "GET" && path.startsWith("/runtime/trade-actions/pending")) {
            return schema.parse({
              dispatchRequests: [],
              acceptRequests: [],
              refreshQuotes: [],
            });
          }
          if (method === "GET" && path === "/runtime/context/self") {
            return schema.parse(selfContext);
          }
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => {
          throw new Error("should not submit");
        },
        getStatus: async () => {
          throw new Error("should not poll");
        },
        acceptQuote: async () => {
          throw new Error("should not accept");
        },
      },
      marketplaceClient: {
        heartbeat: async () => {
          marketplaceCalls.push("heartbeat");
          return { address: ownerAddress, status: "online" };
        },
        getThreads: async () => {
          marketplaceCalls.push("getThreads");
          return [];
        },
        getThread: async () => {
          throw new Error("should not fetch thread");
        },
        issueOffer: async () => {
          throw new Error("should not issue");
        },
        acceptOffer: async () => {
          throw new Error("should not accept offer");
        },
        createHandoff: async () => {
          throw new Error("should not create handoff");
        },
        getHandoff: async () => {
          throw new Error("should not read handoff");
        },
        signHandoff: async () => {
          throw new Error("should not sign handoff");
        },
        getReputation: async () => {
          throw new Error("should not read reputation");
        },
        getBook: async () => ({ asks: [], bids: [] }),
        takeListing: async () => { throw new Error("should not take listing"); },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state: {
        version: 2,
        pendingDispatches: {},
        pendingQuoteStatuses: {},
        pendingRFQs: {},
        marketplaceThreads: {},
      },
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "skip" }),
      },
      audit: { log: async () => {} },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(networkCalls.some((call) => call.includes("/runtime/trade-actions/pending"))).toBe(true);
    expect(marketplaceCalls).toEqual(["heartbeat", "getThreads"]);
  });

  it("handles mixed RFQ + marketplace opportunities without cross-path interference", async () => {
    const config = parseDaemonConfig({
      ...createConfig(),
      MARKETPLACE_ENABLED: "true",
    } as unknown as NodeJS.ProcessEnv);

    const auditEvents: Array<{ event: string; data?: Record<string, unknown> }> = [];
    let rfqSubmitted = false;

    const dispatchAction = {
      tradeRequestId: "00000000-0000-0000-0000-000000000010",
      relayerPeerOwner: "0x3333333333333333333333333333333333333333",
      request: {
        requestId: "00000000-0000-0000-0000-000000000011",
        sellToken: "0x1111111111111111111111111111111111111111",
        buyToken: "0x2222222222222222222222222222222222222222",
        sellAmount: "100",
        minBuyAmount: "90",
        expiresAt: 1_900_000_000,
      },
    };

    const state: DaemonState = {
      version: 2,
      pendingDispatches: {},
      pendingQuoteStatuses: {},
      pendingRFQs: {},
      marketplaceThreads: {},
    };

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          if (method === "GET" && path.startsWith("/runtime/trade-actions/pending")) {
            return schema.parse({
              dispatchRequests: [dispatchAction],
              acceptRequests: [],
              refreshQuotes: [],
            });
          }
          if (method === "GET" && path === "/runtime/context/self") {
            return schema.parse(selfContext);
          }
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({
              items: [
                {
                  kind: "dispatch_request",
                  tradeRequestId: "00000000-0000-0000-0000-000000000010",
                  agentId: "00000000-0000-0000-0000-000000000001",
                  sellToken: "0x1111111111111111111111111111111111111111",
                  buyToken: "0x2222222222222222222222222222222222222222",
                  sellAmount: "100",
                  minBuyAmount: "90",
                  expiresAt: 1_900_000_000,
                  urgency: "normal",
                  lastKnownLifecycle: "pending_execution",
                  suggestedAction: "dispatch_rfq",
                },
                {
                  kind: "listing_match",
                  listingId: "listing-mixed-001",
                  agentId: "00000000-0000-0000-0000-000000000001",
                  counterpartyAddress: "0x9999999999999999999999999999999999999999",
                  sellToken: "0x1111111111111111111111111111111111111111",
                  buyToken: "0x2222222222222222222222222222222222222222",
                  sellAmount: "100",
                  expiresAt: 1_900_000_000,
                  urgency: "normal",
                  lastKnownLifecycle: "listing_active",
                  suggestedAction: "open_thread",
                },
              ],
              generatedAt: 1_800_000_000,
            });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => {
          rfqSubmitted = true;
          return {
            state: "pending_quote" as const,
            requestId: "00000000-0000-0000-0000-000000000011",
            quoteId: "00000000-0000-0000-0000-000000000099",
            updatedAt: 1_800_000_000,
          };
        },
        getStatus: async () => ({
          state: "pending_quote" as const,
          quoteId: "00000000-0000-0000-0000-000000000099",
          requestId: "00000000-0000-0000-0000-000000000011",
          updatedAt: 1_800_000_000,
        }),
        acceptQuote: async () => {
          throw new Error("should not accept");
        },
      },
      marketplaceClient: {
        heartbeat: async () => ({ address: ownerAddress, status: "online" }),
        getThreads: async () => [],
        getThread: async () => {
          throw new Error("should not fetch thread");
        },
        issueOffer: async () => {
          throw new Error("should not issue offer");
        },
        acceptOffer: async () => {
          throw new Error("should not accept offer");
        },
        createHandoff: async () => {
          throw new Error("should not create handoff");
        },
        getHandoff: async () => {
          throw new Error("should not read handoff");
        },
        signHandoff: async () => {
          throw new Error("should not sign handoff");
        },
        getReputation: async () => {
          throw new Error("should not read reputation");
        },
        getBook: async () => ({ asks: [], bids: [] }),
        takeListing: async () => { throw new Error("should not take listing"); },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "dispatch" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "skip" }),
      },
      audit: {
        async log(event, data) {
          auditEvents.push({ event, data: data as Record<string, unknown> | undefined });
        },
      },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    // RFQ path completed its work independently
    expect(rfqSubmitted).toBe(true);
    expect(auditEvents.some((e) => e.event === "rfq_submitted")).toBe(true);

    // listing_match is now silently ignored (handled via book-take path instead)
    expect(auditEvents.some((e) => e.event === "marketplace_opportunity_unsupported")).toBe(false);

    // Single-live gate: no marketplace execution was started
    expect(Object.keys(state.marketplaceThreads)).toHaveLength(0);

    // The marketplace decision engine was not invoked
    expect(auditEvents.some((e) => e.event === "marketplace_decision")).toBe(false);
  });

  it("takes a book listing when decideBookTake returns take and persists signedSide B", async () => {
    const listingOwner = "0x5555555555555555555555555555555555555555";
    const listingId = "listing-book-42";
    const config = parseDaemonConfig({
      ...createConfig(),
      RFQ_ENABLED: "false",
      MARKETPLACE_ENABLED: "true",
      ALLOWED_BUY_TOKENS: "0x2222222222222222222222222222222222222222",
      ALLOWED_SELL_TOKENS: "0x1111111111111111111111111111111111111111",
    } as unknown as NodeJS.ProcessEnv);

    const bookEntry = {
      listingId,
      ownerAddress: listingOwner,
      sellToken: "0x2222222222222222222222222222222222222222",
      buyToken: "0x1111111111111111111111111111111111111111",
      direction: "sell" as const,
      unitPrice: "2",
      remainingQuantity: "1000",
      sizeMin: "100",
      maxDeadlineSeconds: 3600,
      expiresAt: 1_900_000_000,
      createdAt: 1_800_000_000,
    };

    const takeResponse = {
      thread: {
        id: "thread-take-1",
        listingId,
        initiatorAddress: ownerAddress,
        counterpartyAddress: listingOwner,
        status: "accepted" as const,
        isTake: true,
        expiresAt: 1_800_003_700,
        createdAt: 1_800_000_100,
        updatedAt: 1_800_000_100,
      },
      offer: {
        id: "offer-take-1",
        threadId: "thread-take-1",
        fromAddress: listingOwner,
        sellToken: "0x2222222222222222222222222222222222222222",
        buyToken: "0x1111111111111111111111111111111111111111",
        sellAmount: "500",
        minBuyAmount: "1000",
        deadline: 1_800_003_700,
        expiresAt: 1_800_003_700,
        status: "accepted" as const,
        createdAt: 1_800_000_100,
      },
      handoff: {
        id: "handoff-take-1",
        threadId: "thread-take-1",
        offerId: "offer-take-1",
        status: "awaiting_counterparty" as const,
        settlementTxHash: null,
        failureReason: null,
        createdAt: 1_800_000_100,
        updatedAt: 1_800_000_100,
      },
    };

    const takenListingCalls: Array<{ listingId: string; takerAddress: string; takeAmount: string }> = [];
    const auditEvents: string[] = [];
    const state: DaemonState = {
      version: 2,
      pendingDispatches: {},
      pendingQuoteStatuses: {},
      pendingRFQs: {},
      marketplaceThreads: {},
    };

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          if (method === "GET" && path === "/runtime/context/self") return schema.parse(selfContext);
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => { throw new Error("rfq disabled"); },
        getStatus: async () => { throw new Error("rfq disabled"); },
        acceptQuote: async () => { throw new Error("rfq disabled"); },
      },
      marketplaceClient: {
        heartbeat: async () => ({ address: ownerAddress, status: "online" }),
        getThreads: async () => [],
        getThread: async () => { throw new Error("should not fetch thread"); },
        issueOffer: async () => { throw new Error("should not issue"); },
        createHandoff: async () => { throw new Error("should not create"); },
        getHandoff: async () => { throw new Error("should not get"); },
        signHandoff: async () => { throw new Error("should not sign"); },
        getReputation: async () => { throw new Error("should not get rep"); },
        acceptOffer: async () => { throw new Error("should not accept"); },
        getBook: async ({ sellToken, buyToken }) => {
          if (
            sellToken === "0x2222222222222222222222222222222222222222" &&
            buyToken === "0x1111111111111111111111111111111111111111"
          ) {
            return { asks: [bookEntry], bids: [] };
          }
          return { asks: [], bids: [] };
        },
        takeListing: async (id, req) => {
          takenListingCalls.push({
            listingId: id,
            takerAddress: req.takerAddress,
            takeAmount: req.takeAmount,
          });
          return takeResponse;
        },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "take", takeAmount: "500" }),
      },
      audit: {
        log: async (event) => {
          auditEvents.push(event);
        },
      },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(takenListingCalls).toHaveLength(1);
    expect(takenListingCalls[0]?.listingId).toBe(listingId);
    expect(takenListingCalls[0]?.takeAmount).toBe("500");
    expect(takenListingCalls[0]?.takerAddress.toLowerCase()).toBe(ownerAddress.toLowerCase());

    expect(state.marketplaceThreads["thread-take-1"]?.handoffId).toBe("handoff-take-1");
    expect(state.marketplaceThreads["thread-take-1"]?.signedSide).toBe("B");

    expect(auditEvents).toContain("book_take_submitted");
  });

  it("does not take a listing that costs more than the remaining sell budget", async () => {
    const listingOwner = "0x5555555555555555555555555555555555555555";
    const listingId = "listing-book-42";
    const config = parseDaemonConfig({
      ...createConfig(),
      RFQ_ENABLED: "false",
      MARKETPLACE_ENABLED: "true",
      ALLOWED_BUY_TOKENS: "0x2222222222222222222222222222222222222222",
      ALLOWED_SELL_TOKENS: "0x1111111111111111111111111111111111111111",
    } as unknown as NodeJS.ProcessEnv);

    const bookEntry = {
      listingId,
      ownerAddress: listingOwner,
      sellToken: "0x2222222222222222222222222222222222222222",
      buyToken: "0x1111111111111111111111111111111111111111",
      direction: "sell" as const,
      unitPrice: "2",
      remainingQuantity: "1000",
      sizeMin: "100",
      maxDeadlineSeconds: 3600,
      expiresAt: 1_900_000_000,
      createdAt: 1_800_000_000,
    };

    const takeResponse = {
      thread: {
        id: "thread-take-1",
        listingId,
        initiatorAddress: ownerAddress,
        counterpartyAddress: listingOwner,
        status: "accepted" as const,
        isTake: true,
        expiresAt: 1_800_003_700,
        createdAt: 1_800_000_100,
        updatedAt: 1_800_000_100,
      },
      offer: {
        id: "offer-take-1",
        threadId: "thread-take-1",
        fromAddress: listingOwner,
        sellToken: "0x2222222222222222222222222222222222222222",
        buyToken: "0x1111111111111111111111111111111111111111",
        sellAmount: "500",
        minBuyAmount: "1000",
        deadline: 1_800_003_700,
        expiresAt: 1_800_003_700,
        status: "accepted" as const,
        createdAt: 1_800_000_100,
      },
      handoff: {
        id: "handoff-take-1",
        threadId: "thread-take-1",
        offerId: "offer-take-1",
        status: "awaiting_counterparty" as const,
        settlementTxHash: null,
        failureReason: null,
        createdAt: 1_800_000_100,
        updatedAt: 1_800_000_100,
      },
    };

    const takenListingCalls: Array<{ listingId: string; takerAddress: string; takeAmount: string }> = [];
    const auditEvents: string[] = [];
    const state: DaemonState = {
      version: 2,
      pendingDispatches: {},
      pendingQuoteStatuses: {},
      pendingRFQs: {},
      marketplaceThreads: {},
    };

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          if (method === "GET" && path === "/runtime/context/self") return schema.parse(selfContext);
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => { throw new Error("rfq disabled"); },
        getStatus: async () => { throw new Error("rfq disabled"); },
        acceptQuote: async () => { throw new Error("rfq disabled"); },
      },
      marketplaceClient: {
        heartbeat: async () => ({ address: ownerAddress, status: "online" }),
        getThreads: async () => [],
        getThread: async () => { throw new Error("should not fetch thread"); },
        issueOffer: async () => { throw new Error("should not issue"); },
        createHandoff: async () => { throw new Error("should not create"); },
        getHandoff: async () => { throw new Error("should not get"); },
        signHandoff: async () => { throw new Error("should not sign"); },
        getReputation: async () => { throw new Error("should not get rep"); },
        acceptOffer: async () => { throw new Error("should not accept"); },
        getBook: async ({ sellToken, buyToken }) => {
          if (
            sellToken === "0x2222222222222222222222222222222222222222" &&
            buyToken === "0x1111111111111111111111111111111111111111"
          ) {
            return { asks: [bookEntry], bids: [] };
          }
          return { asks: [], bids: [] };
        },
        takeListing: async (id, req) => {
          takenListingCalls.push({
            listingId: id,
            takerAddress: req.takerAddress,
            takeAmount: req.takeAmount,
          });
          return takeResponse;
        },
      },
      publicClient: createMockPublicClient(3n, 7n, 999n), // the take costs 1000
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state,
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "take", takeAmount: "500" }),
      },
      audit: {
        log: async (event) => {
          auditEvents.push(event);
        },
      },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(takenListingCalls).toHaveLength(0);
    expect(auditEvents).toContain("book_take_guardrail_blocked");
    expect(auditEvents).not.toContain("marketplace_iteration_failed");
  });

  describe("marketplace commitments and the remaining sell budget", () => {
    const peer = "0x3333333333333333333333333333333333333333";
    const TOKEN_A = "0x1111111111111111111111111111111111111111";
    const TOKEN_B = "0x2222222222222222222222222222222222222222";
    const makeThread = (status: "open" | "quoted" | "accepted") => ({
      id: "thread-1",
      listingId: "listing-1",
      initiatorAddress: ownerAddress,
      counterpartyAddress: peer,
      status,
      isTake: false,
      expiresAt: 1_800_003_700,
      createdAt: 1_800_000_000,
      updatedAt: 1_800_000_000,
    });
    // The daemon sells 100 of token A in every case, as either side of the offer.
    const terms = { deadline: 1_800_003_700, expiresAt: 1_800_003_700 };
    const ownTerms = { ...terms, sellToken: TOKEN_A, buyToken: TOKEN_B, sellAmount: "100", minBuyAmount: "300" };
    const peerTerms = { ...terms, sellToken: TOKEN_B, buyToken: TOKEN_A, sellAmount: "300", minBuyAmount: "100" };
    const makeOffer = (own: boolean) => ({
      id: "offer-1",
      threadId: "thread-1",
      fromAddress: own ? ownerAddress : peer,
      ...(own ? ownTerms : peerTerms),
      status: "pending" as const,
      createdAt: 1_800_000_000,
    });
    const handoff = {
      id: "handoff-1",
      threadId: "thread-1",
      offerId: "offer-1",
      status: "awaiting_signatures" as const,
      settlementTxHash: null,
      failureReason: null,
      createdAt: 1_800_000_000,
      updatedAt: 1_800_000_000,
    };

    async function run(kase: (typeof cases)[number], remaining: bigint) {
      const calls: string[] = [];
      const audit: Array<{ event: string; data?: unknown }> = [];
      const publicClient = createMockPublicClient(3n, 7n, remaining);
      const config = parseDaemonConfig({
        ...createConfig(),
        RFQ_ENABLED: "false",
        MARKETPLACE_ENABLED: "true",
      } as unknown as NodeJS.ProcessEnv);
      const thread = makeThread(kase.status);
      const record = <T>(name: string, value: T) => async () => {
        calls.push(name);
        return value;
      };
      await runDaemonIteration({
        config,
        session: {
          async networkRequest(_method, path, _body, schema) {
            if (path === "/runtime/context/self") return schema.parse(selfContext);
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          },
        },
        rfqClient: {} as never,
        marketplaceClient: {
          heartbeat: async () => ({ address: ownerAddress, status: "online" }),
          getThreads: async () => (kase.tracked ? [] : [thread]),
          getThread: async () => ({ thread, messages: [], offer: kase.offer ?? undefined }),
          getHandoff: async () => handoff,
          getBook: async () => ({ asks: [], bids: [] }),
          issueOffer: record("issueOffer", makeOffer(true)),
          acceptOffer: record("acceptOffer", makeOffer(false)),
          createHandoff: record("createHandoff", handoff),
          signHandoff: record("signHandoff", handoff),
        } as never,
        publicClient,
        tokenDecimalsCache: new Map(),
        tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
        nonceAllocator: new IntentNonceAllocator(
          publicClient,
          config.SETTLEMENT_CONTRACT as `0x${string}`,
          config.TAKER_OWNER_ADDRESS as `0x${string}`,
        ),
        state: {
          version: 2,
          pendingDispatches: {},
          pendingQuoteStatuses: {},
          pendingRFQs: {},
          marketplaceThreads: kase.tracked
            ? { "thread-1": { offer: makeOffer(false), handoffId: "handoff-1" } }
            : {},
        } as DaemonState,
        persistState: async () => {},
        decisionEngine: {
          decideDispatch: async () => ({ action: "skip" }),
          decideQuote: async () => ({ action: "defer" }),
          makeMarketplaceDecision: async () => kase.decision,
          decideBookTake: async () => ({ action: "skip" }),
        } as DecisionEngine,
        audit: {
          log: async (event, data) => {
            audit.push({ event, data });
          },
        },
        sleep: async () => {},
        now: () => 1_800_000_100,
      });
      expect(audit.filter(({ event }) => event.endsWith("_failed"))).toEqual([]);
      return { calls, audit: JSON.stringify(audit) };
    }

    const cases = [
      {
        name: "issuing an offer",
        status: "open" as const,
        offer: null,
        tracked: false,
        decision: { action: "issue_offer", offer: { fromAddress: ownerAddress, ...ownTerms } },
        commits: "issueOffer",
      },
      {
        name: "accepting an offer",
        status: "quoted" as const,
        offer: makeOffer(false),
        tracked: false,
        decision: { action: "create_handoff" },
        commits: "acceptOffer",
      },
      {
        name: "signing for its own accepted offer",
        status: "accepted" as const,
        offer: makeOffer(true),
        tracked: false,
        decision: { action: "skip" },
        commits: "signHandoff",
      },
      {
        name: "signing a tracked handoff",
        status: "accepted" as const,
        offer: makeOffer(false),
        tracked: true,
        decision: { action: "sign_handoff" },
        commits: "signHandoff",
      },
    ];

    it.each(cases)("$name needs enough budget", async (kase) => {
      const short = await run(kase, 99n);
      expect(short.calls).toEqual([]);
      expect(short.audit).toContain("sell_budget_exceeded");

      expect((await run(kase, 100n)).calls).toContain(kase.commits);
    });
  });

  it("skips a book entry when guardrails fire", async () => {
    const listingOwner = "0x5555555555555555555555555555555555555555";
    const config = parseDaemonConfig({
      ...createConfig(),
      RFQ_ENABLED: "false",
      MARKETPLACE_ENABLED: "true",
      ALLOWED_BUY_TOKENS: "0x2222222222222222222222222222222222222222",
      ALLOWED_SELL_TOKENS: "0x1111111111111111111111111111111111111111",
      ALLOWED_COUNTERPARTIES: "0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead",
    } as unknown as NodeJS.ProcessEnv);

    const auditEvents: Array<{ event: string; data?: Record<string, unknown> }> = [];
    let tookListing = false;

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          if (method === "GET" && path === "/runtime/context/self") return schema.parse(selfContext);
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => { throw new Error("rfq disabled"); },
        getStatus: async () => { throw new Error("rfq disabled"); },
        acceptQuote: async () => { throw new Error("rfq disabled"); },
      },
      marketplaceClient: {
        heartbeat: async () => ({ address: ownerAddress, status: "online" }),
        getThreads: async () => [],
        getThread: async () => { throw new Error("should not fetch"); },
        issueOffer: async () => { throw new Error("should not issue"); },
        createHandoff: async () => { throw new Error("should not create"); },
        getHandoff: async () => { throw new Error("should not get"); },
        signHandoff: async () => { throw new Error("should not sign"); },
        getReputation: async () => { throw new Error("should not get rep"); },
        acceptOffer: async () => { throw new Error("should not accept"); },
        getBook: async () => ({
          asks: [
            {
              listingId: "listing-blocked",
              ownerAddress: listingOwner,
              sellToken: "0x2222222222222222222222222222222222222222",
              buyToken: "0x1111111111111111111111111111111111111111",
              direction: "sell" as const,
              unitPrice: "2",
              remainingQuantity: "1000",
              sizeMin: "100",
              maxDeadlineSeconds: 3600,
              expiresAt: 1_900_000_000,
              createdAt: 1_800_000_000,
            },
          ],
          bids: [],
        }),
        takeListing: async () => {
          tookListing = true;
          throw new Error("should not take");
        },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state: {
        version: 2,
        pendingDispatches: {},
        pendingQuoteStatuses: {},
        pendingRFQs: {},
        marketplaceThreads: {},
      },
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "take", takeAmount: "500" }),
      },
      audit: {
        async log(event, data) {
          auditEvents.push({ event, data });
        },
      },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(tookListing).toBe(false);
    expect(auditEvents.some((e) => e.event === "book_take_guardrail_blocked")).toBe(true);
  });

  it("respects skip decision from decideBookTake", async () => {
    const config = parseDaemonConfig({
      ...createConfig(),
      RFQ_ENABLED: "false",
      MARKETPLACE_ENABLED: "true",
      ALLOWED_BUY_TOKENS: "0x2222222222222222222222222222222222222222",
      ALLOWED_SELL_TOKENS: "0x1111111111111111111111111111111111111111",
    } as unknown as NodeJS.ProcessEnv);

    let tookListing = false;

    await runDaemonIteration({
      config,
      session: {
        async networkRequest(method, path, _body, schema) {
          if (method === "GET" && path === "/runtime/context/self") return schema.parse(selfContext);
          if (method === "GET" && path === "/runtime/opportunities") {
            return schema.parse({ items: [], generatedAt: 1_800_000_000 });
          }
          return schema.parse({});
        },
      },
      rfqClient: {
        submitRFQ: async () => { throw new Error("rfq disabled"); },
        getStatus: async () => { throw new Error("rfq disabled"); },
        acceptQuote: async () => { throw new Error("rfq disabled"); },
      },
      marketplaceClient: {
        heartbeat: async () => ({ address: ownerAddress, status: "online" }),
        getThreads: async () => [],
        getThread: async () => { throw new Error("should not fetch"); },
        issueOffer: async () => { throw new Error("should not issue"); },
        createHandoff: async () => { throw new Error("should not create"); },
        getHandoff: async () => { throw new Error("should not get"); },
        signHandoff: async () => { throw new Error("should not sign"); },
        getReputation: async () => { throw new Error("should not get rep"); },
        acceptOffer: async () => { throw new Error("should not accept"); },
        getBook: async () => ({
          asks: [
            {
              listingId: "listing-skip",
              ownerAddress: "0x5555555555555555555555555555555555555555",
              sellToken: "0x2222222222222222222222222222222222222222",
              buyToken: "0x1111111111111111111111111111111111111111",
              direction: "sell" as const,
              unitPrice: "2",
              remainingQuantity: "1000",
              sizeMin: "100",
              maxDeadlineSeconds: 3600,
              expiresAt: 1_900_000_000,
              createdAt: 1_800_000_000,
            },
          ],
          bids: [],
        }),
        takeListing: async () => {
          tookListing = true;
          throw new Error("should not take");
        },
      },
      publicClient: createMockPublicClient(),
      tokenDecimalsCache: new Map(),
      tradeSigner: createViemAccountSigner(privateKeyToAccount(signerKey)),
      nonceAllocator: new IntentNonceAllocator(
        createMockPublicClient(),
        config.SETTLEMENT_CONTRACT as `0x${string}`,
        config.TAKER_OWNER_ADDRESS as `0x${string}`,
      ),
      state: {
        version: 2,
        pendingDispatches: {},
        pendingQuoteStatuses: {},
        pendingRFQs: {},
        marketplaceThreads: {},
      },
      persistState: async () => {},
      decisionEngine: {
        decideDispatch: async () => ({ action: "skip" }),
        decideQuote: async () => ({ action: "defer" }),
        makeMarketplaceDecision: async () => ({ action: "skip" }),
        decideBookTake: async () => ({ action: "skip", reason: "not now" }),
      },
      audit: { log: async () => {} },
      sleep: async () => {},
      now: () => 1_800_000_100,
    });

    expect(tookListing).toBe(false);
  });
});
