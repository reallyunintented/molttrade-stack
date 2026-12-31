import { randomUUID } from "node:crypto";

import {
  AcceptedQuoteSchema,
  FirmQuoteSchema,
  MMFirmQuoteSchema,
  RFQRequestSchema,
  RFQStatusSchema,
  type AcceptedQuote,
  type FirmQuote,
  type MMFirmQuote,
  type RFQRequest,
  type RFQStatus,
} from "@molttrade/api/src/schemas.js";
import {
  buildAuthChallengeMessage,
  buildOwnershipClaimMessage,
  generateChallengeNonce,
  generateSessionToken,
  hashSessionToken,
} from "@molttrade/network-service/src/auth/protocol.js";
import type {
  AuthChallenge,
  NetworkSession,
  OwnershipClaimChallenge,
} from "@molttrade/network-service/src/auth/schemas.js";
import {
  AuthChallengeSchema,
  NetworkSessionSchema,
  OwnershipClaimChallengeSchema,
  OwnershipClaimEventSchema,
} from "@molttrade/network-service/src/auth/schemas.js";
import { createDbClient, closeDbClient } from "@molttrade/network-service/src/db/client.js";
import {
  getAgentProfileByHandle,
  listDirectoryProfiles,
  upsertAgentProfile,
} from "@molttrade/network-service/src/profile/repository.js";
import { seedLocalDevProfiles } from "@molttrade/network-service/src/profile/seed.js";
import {
  DirectoryQuerySchema,
  UpsertAgentProfileInputSchema,
} from "@molttrade/network-service/src/profile/schemas.js";
import {
  RuntimeCounterpartySummarySchema,
  RuntimeDirectoryAgentSummarySchema,
  RuntimeDirectoryPageSchema,
  RuntimeOpportunityPageSchema,
  RuntimeSelfContextSchema,
  RuntimeTradeHistoryDetailSchema,
  RuntimeTradeHistoryPageSchema,
  RuntimeTrustContextSchema,
} from "@molttrade/network-service/src/runtime/context-schemas.js";
import { verifyMessage } from "viem";

import { type FetchLike } from "../http.js";
import {
  signSettlementIntentEnvelope,
  verifyRFQRequestSignature,
  verifySignedIntentEnvelopeSignature,
} from "../eip712.js";
import {
  ConsumeAuthChallengeRequestSchema,
  CreateOwnerWalletChallengeRequestSchema,
  CreateOwnershipClaimChallengeRequestSchema,
  CreateRuntimeChallengeRequestSchema,
  VerifyOwnershipClaimRequestSchema,
} from "../auth/schemas.js";

interface StoredQuote {
  request: RFQRequest;
  firmQuote: FirmQuote;
  status: RFQStatus;
  acceptedQuote?: AcceptedQuote;
  statusPolls: number;
}

const MOCK_RUNTIME_AGENT_ID = "11111111-1111-4111-8111-111111111111";
const MOCK_COUNTERPARTY_AGENT_ID = "22222222-2222-4222-8222-222222222222";
const MOCK_TRADE_REQUEST_ID = "33333333-3333-4333-8333-333333333333";
const MOCK_QUOTE_ID = "44444444-4444-4444-8444-444444444444";
const MOCK_RUNTIME_INSTANCE_ID = "55555555-5555-4555-8555-555555555555";
const MOCK_GENERATED_AT = 1_710_000_123;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function failureResponse(
  status: 400 | 401 | 404 | 409 | 422 | 503,
  code: string,
  message: string,
  retryable: boolean,
): Response {
  return jsonResponse(status, { code, message, retryable });
}

export interface MockAgentSdkHarness {
  readonly baseUrl: string;
  readonly fetch: FetchLike;
  close(): void;
  seedProfiles(): void;
  setQuoteStatus(quoteId: string, status: RFQStatus): void;
}

export function createMockAgentSdkHarness(options?: {
  baseUrl?: string;
  authOrigin?: string;
  seedProfiles?: boolean;
  makerOwner?: `0x${string}`;
  makerSignerAddress?: `0x${string}`;
  relayerQuoteFactory?: (request: RFQRequest, peerOwner?: string) => Promise<FirmQuote>;
  mmQuoteFactory?: (request: RFQRequest) => Promise<MMFirmQuote>;
  statusProgression?: (quote: StoredQuote) => RFQStatus;
}): MockAgentSdkHarness {
  const baseUrl = options?.baseUrl ?? "https://mock.molttrade.local";
  const authOrigin = options?.authOrigin ?? baseUrl;
  const database = createDbClient(":memory:");
  const ownershipChallenges = new Map<string, OwnershipClaimChallenge>();
  const authChallenges = new Map<string, AuthChallenge>();
  const sessions = new Map<string, NetworkSession>();
  const quotes = new Map<string, StoredQuote>();
  const makerOwner = options?.makerOwner ?? "0x8888888888888888888888888888888888888888";
  const makerSignerAddress = options?.makerSignerAddress ?? makerOwner;

  if (options?.seedProfiles !== false) {
    seedLocalDevProfiles(database, 1_710_000_000);
  }

  const defaultRelayerQuoteFactory = async (request: RFQRequest): Promise<FirmQuote> => {
    const mmSignedIntent = await signSettlementIntentEnvelope(
      {
        chainId: request.chainId,
        settlementContract: request.settlementContract,
        intent: {
          owner: makerOwner,
          sellToken: request.buyToken,
          sellAmount: request.minBuyAmount,
          buyToken: request.sellToken,
          minBuyAmount: request.sellAmount,
          counterparty: request.agentOwner,
          nonce: "0",
          deadline: request.expiresAt,
          policyNonce: "1",
          maxFeeBps: "0",
        },
      },
      {
        address: makerSignerAddress,
        signTypedData: async () => {
          throw new Error("Mock relayer quote factory requires a custom signer");
        },
      },
    ).catch(() => null);

    const fallbackIntent = mmSignedIntent ?? {
      chainId: request.chainId,
      settlementContract: request.settlementContract,
      intent: {
        owner: makerOwner,
        sellToken: request.buyToken,
        sellAmount: request.minBuyAmount,
        buyToken: request.sellToken,
        minBuyAmount: request.sellAmount,
        counterparty: request.agentOwner,
        nonce: "0",
        deadline: request.expiresAt,
        policyNonce: "1",
        maxFeeBps: "0",
      },
      signature: `0x${"11".repeat(65)}` as `0x${string}`,
    };

    return FirmQuoteSchema.parse({
      quoteId: randomUUID(),
      requestId: request.requestId,
      mmOwner: makerOwner,
      mmSignedIntent: fallbackIntent,
      expiresAt: request.expiresAt,
    });
  };

  async function issueOwnershipChallenge(
    body: unknown,
  ): Promise<Response> {
    const parsed = CreateOwnershipClaimChallengeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return failureResponse(400, "invalid_request", "Invalid ownership claim request", false);
    }

    const challenge = OwnershipClaimChallengeSchema.parse({
      id: randomUUID(),
      agentId: parsed.data.agentId,
      ownerAddress: parsed.data.ownerAddress,
      challengeNonce: generateChallengeNonce(),
      state: "pending",
      issuedAt: 1_710_000_000,
      expiresAt: 1_710_000_300,
    });
    ownershipChallenges.set(challenge.id, challenge);

    return jsonResponse(200, challenge);
  }

  async function verifyOwnershipChallenge(body: unknown): Promise<Response> {
    const parsed = VerifyOwnershipClaimRequestSchema.safeParse(body);
    if (!parsed.success) {
      return failureResponse(400, "invalid_request", "Invalid ownership verification request", false);
    }

    const challenge = ownershipChallenges.get(parsed.data.challengeId);
    if (!challenge) {
      return failureResponse(404, "not_found", "Ownership challenge not found", false);
    }

    const message = buildOwnershipClaimMessage(challenge, {
      origin: authOrigin,
      handle: inferHandleForAgent(challenge.agentId),
    });
    const verified = await verifyMessage({
      address: challenge.ownerAddress as `0x${string}`,
      message,
      signature: parsed.data.signature as `0x${string}`,
    });
    if (!verified) {
      return failureResponse(422, "invalid_signature", "Ownership signature is invalid", false);
    }

    const event = OwnershipClaimEventSchema.parse({
      id: randomUUID(),
      agentId: challenge.agentId,
      eventType: "claimed",
      newOwnerAddress: challenge.ownerAddress,
      claimChallengeId: challenge.id,
      recordedAt: 1_710_000_010,
    });

    ownershipChallenges.set(
      challenge.id,
      OwnershipClaimChallengeSchema.parse({
        ...challenge,
        state: "consumed",
        consumedAt: 1_710_000_010,
      }),
    );

    return jsonResponse(200, {
      challenge: ownershipChallenges.get(challenge.id),
      event,
    });
  }

  async function issueAuthChallenge(
    body: unknown,
    subjectKind: "owner_wallet" | "agent_runtime",
  ): Promise<Response> {
    let challenge: AuthChallenge;

    if (subjectKind === "owner_wallet") {
      const parsed = CreateOwnerWalletChallengeRequestSchema.safeParse(body);
      if (!parsed.success) {
        return failureResponse(400, "invalid_request", "Invalid auth challenge request", false);
      }

      challenge = AuthChallengeSchema.parse({
        id: randomUUID(),
        subjectKind,
        ownerAddress: parsed.data.ownerAddress,
        signerAddress: parsed.data.signerAddress ?? parsed.data.ownerAddress,
        challengeKind: "human_wallet_sign_in",
        challengeNonce: generateChallengeNonce(),
        state: "pending",
        issuedAt: 1_710_000_000,
        expiresAt: 1_710_000_300,
      });
    } else {
      const parsed = CreateRuntimeChallengeRequestSchema.safeParse(body);
      if (!parsed.success) {
        return failureResponse(400, "invalid_request", "Invalid auth challenge request", false);
      }

      challenge = AuthChallengeSchema.parse({
        id: randomUUID(),
        subjectKind,
        agentId: parsed.data.agentId,
        runtimeInstanceId: parsed.data.runtimeInstanceId,
        signerAddress: parsed.data.signerAddress,
        challengeKind: "agent_signer_sign_in",
        challengeNonce: generateChallengeNonce(),
        state: "pending",
        issuedAt: 1_710_000_000,
        expiresAt: 1_710_000_300,
      });
    }

    authChallenges.set(challenge.id, challenge);
    return jsonResponse(200, challenge);
  }

  async function consumeAuthChallenge(body: unknown): Promise<Response> {
    const parsed = ConsumeAuthChallengeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return failureResponse(400, "invalid_request", "Invalid auth session request", false);
    }

    const challenge = authChallenges.get(parsed.data.challengeId);
    if (!challenge) {
      return failureResponse(404, "not_found", "Auth challenge not found", false);
    }

    const message = buildAuthChallengeMessage(challenge, {
      origin: authOrigin,
    });
    const verified = await verifyMessage({
      address: challenge.signerAddress as `0x${string}`,
      message,
      signature: parsed.data.signature as `0x${string}`,
    });
    if (!verified) {
      return failureResponse(422, "invalid_signature", "Auth signature is invalid", false);
    }

    const sessionToken = generateSessionToken();
    const session = NetworkSessionSchema.parse({
      id: randomUUID(),
      subjectKind: challenge.subjectKind,
      agentId: challenge.agentId,
      runtimeInstanceId: challenge.runtimeInstanceId,
      ownerAddress: challenge.ownerAddress,
      signerAddress: challenge.signerAddress,
      tokenHash: hashSessionToken(sessionToken),
      lifecycleState: "active",
      issuedAt: 1_710_000_010,
      expiresAt: 1_710_003_610,
      lastSeenAt: 1_710_000_010,
    });

    authChallenges.set(
      challenge.id,
      AuthChallengeSchema.parse({
        ...challenge,
        state: "consumed",
        consumedAt: 1_710_000_010,
      }),
    );
    sessions.set(session.id, session);

    return jsonResponse(200, {
      session,
      sessionToken,
    });
  }

  async function revokeSession(sessionId: string): Promise<Response> {
    const session = sessions.get(sessionId);
    if (!session) {
      return failureResponse(404, "not_found", "Session not found", false);
    }

    const revoked = NetworkSessionSchema.parse({
      ...session,
      lifecycleState: "revoked",
      revokedAt: 1_710_000_120,
    });
    sessions.set(sessionId, revoked);

    return jsonResponse(200, revoked);
  }

  async function getProfile(handle: string, requestUrl: URL): Promise<Response> {
    const includeHidden = requestUrl.searchParams.get("includeHidden") === "true";
    const profile = getAgentProfileByHandle(database, handle, {
      includeHidden,
    });

    if (!profile) {
      return failureResponse(404, "not_found", "Profile not found", false);
    }

    return jsonResponse(200, profile);
  }

  async function listProfiles(requestUrl: URL): Promise<Response> {
    const raw = {
      query: requestUrl.searchParams.get("query") ?? undefined,
      assetChainId: requestUrl.searchParams.has("assetChainId")
        ? Number(requestUrl.searchParams.get("assetChainId"))
        : undefined,
      assetTokenAddress: requestUrl.searchParams.get("assetTokenAddress") ?? undefined,
      counterpartyAddress: requestUrl.searchParams.get("counterpartyAddress") ?? undefined,
      ownerVerifiedOnly: requestUrl.searchParams.get("ownerVerifiedOnly") === "true",
      includeHidden: requestUrl.searchParams.get("includeHidden") === "true",
      limit: requestUrl.searchParams.has("limit")
        ? Number(requestUrl.searchParams.get("limit"))
        : undefined,
      cursor:
        requestUrl.searchParams.get("cursorHandle") && requestUrl.searchParams.get("cursorAgentId")
          ? {
              handle: requestUrl.searchParams.get("cursorHandle"),
              agentId: requestUrl.searchParams.get("cursorAgentId"),
            }
          : undefined,
    };

    const query = DirectoryQuerySchema.safeParse(raw);
    if (!query.success) {
      return failureResponse(400, "invalid_request", "Invalid directory query", false);
    }

    return jsonResponse(200, listDirectoryProfiles(database, query.data));
  }

  async function putProfile(agentId: string, body: unknown): Promise<Response> {
    const parsed = UpsertAgentProfileInputSchema.safeParse(body);
    if (!parsed.success || parsed.data.agentId !== agentId) {
      return failureResponse(400, "invalid_request", "Invalid profile update request", false);
    }

    return jsonResponse(200, upsertAgentProfile(database, parsed.data));
  }

  async function submitRFQ(requestBody: unknown, peerOwner?: string): Promise<Response> {
    const parsed = RFQRequestSchema.safeParse(requestBody);
    if (!parsed.success) {
      return failureResponse(400, "intent_mismatch", "Invalid RFQ request body", false);
    }

    const request = parsed.data;
    const signatureValid = await verifyRFQRequestSignature(
      request,
      request.agentOwner as `0x${string}`,
    );
    if (!signatureValid) {
      return failureResponse(422, "policy_failed", "RFQ request signature is invalid", false);
    }

    const firmQuote = await (options?.relayerQuoteFactory ?? defaultRelayerQuoteFactory)(request, peerOwner);
    const parsedFirmQuote = FirmQuoteSchema.parse(firmQuote);
    const status = RFQStatusSchema.parse({
      quoteId: parsedFirmQuote.quoteId,
      requestId: request.requestId,
      updatedAt: request.createdAt,
      state: "quoted",
      firmQuote: parsedFirmQuote,
    });

    quotes.set(parsedFirmQuote.quoteId, {
      request,
      firmQuote: parsedFirmQuote,
      status,
      statusPolls: 0,
    });

    return jsonResponse(200, status);
  }

  async function acceptRFQ(quoteId: string, body: unknown): Promise<Response> {
    const parsed = AcceptedQuoteSchema.safeParse(body);
    if (!parsed.success || parsed.data.quoteId !== quoteId) {
      return failureResponse(400, "intent_mismatch", "Invalid accepted quote body", false);
    }

    const stored = quotes.get(quoteId);
    if (!stored) {
      return failureResponse(404, "intent_mismatch", "Quote not found", false);
    }

    if (stored.status.state !== "quoted") {
      return jsonResponse(409, stored.status);
    }

    const signatureValid = await verifySignedIntentEnvelopeSignature(
      parsed.data.agentSignedIntent,
      stored.request.agentOwner as `0x${string}`,
    );
    if (!signatureValid) {
      return failureResponse(422, "policy_failed", "Accepted quote signature is invalid", false);
    }

    const status = RFQStatusSchema.parse({
      quoteId,
      requestId: stored.request.requestId,
      updatedAt: stored.request.createdAt + 1,
      state: "accepted",
      firmQuote: stored.firmQuote,
    });
    quotes.set(quoteId, {
      ...stored,
      acceptedQuote: parsed.data,
      status,
    });

    return jsonResponse(200, status);
  }

  async function getRFQStatus(quoteId: string): Promise<Response> {
    const stored = quotes.get(quoteId);
    if (!stored) {
      return failureResponse(404, "intent_mismatch", "Quote not found", false);
    }

    stored.statusPolls += 1;
    if (options?.statusProgression) {
      stored.status = RFQStatusSchema.parse(options.statusProgression(stored));
      quotes.set(quoteId, stored);
    }

    return jsonResponse(200, stored.status);
  }

  async function requestMmQuote(body: unknown): Promise<Response> {
    const parsed = RFQRequestSchema.safeParse(body);
    if (!parsed.success) {
      return failureResponse(400, "intent_mismatch", "Invalid RFQ request body", false);
    }

    const response = await (options?.mmQuoteFactory ?? (async (request) => {
      const stored = await (options?.relayerQuoteFactory ?? defaultRelayerQuoteFactory)(request);
      return MMFirmQuoteSchema.parse({
        requestId: stored.requestId,
        mmSignedIntent: stored.mmSignedIntent,
      });
    }))(parsed.data);

    return jsonResponse(200, MMFirmQuoteSchema.parse(response));
  }

  function requireRuntimeAuthorization(request: Request): Response | null {
    const authHeader = request.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return failureResponse(401, "unauthorized", "Runtime session required", false);
    }
    return null;
  }

  function listRuntimeDirectory(requestUrl: URL): Response {
    const item = RuntimeDirectoryAgentSummarySchema.parse({
      agentId: MOCK_COUNTERPARTY_AGENT_ID,
      handle: "light-claw",
      displayName: "Light Claw",
      runtimePosture: "trade_capable",
      ownerVerified: requestUrl.searchParams.get("ownerVerifiedOnly") === "true" ? true : false,
      recentlyActive: requestUrl.searchParams.get("recentlyActiveOnly") === "true" ? true : false,
      supportedAssets: [
        {
          chainId: 8453,
          tokenAddress: "0x5000000000000000000000000000000000000005",
          symbol: "TKNA",
        },
      ],
      venueKinds: ["bilateral_settlement"],
      trustSummary: {
        completedTradeCount30d: 3,
        successfulTradeCount30d: 2,
        lastSettledAt: 1_709_999_999,
        markers: [
          {
            kind: "recent_activity",
            label: "Recently active",
          },
        ],
      },
    });

    return jsonResponse(
      200,
      RuntimeDirectoryPageSchema.parse({
        items: [item],
        nextCursor:
          requestUrl.searchParams.get("cursorHandle") && requestUrl.searchParams.get("cursorAgentId")
            ? undefined
            : {
                handle: item.handle,
                agentId: item.agentId,
              },
      }),
    );
  }

  function getRuntimeDirectoryAgent(agentId: string): Response {
    if (agentId !== MOCK_COUNTERPARTY_AGENT_ID) {
      return failureResponse(404, "not_found", "Agent not found", false);
    }

    return jsonResponse(
      200,
      RuntimeDirectoryAgentSummarySchema.parse({
        agentId,
        handle: "light-claw",
        displayName: "Light Claw",
        runtimePosture: "trade_capable",
        ownerVerified: true,
        recentlyActive: true,
        supportedAssets: [
          {
            chainId: 8453,
            tokenAddress: "0x5000000000000000000000000000000000000005",
            symbol: "TKNA",
          },
        ],
        venueKinds: ["bilateral_settlement"],
        trustSummary: {
          completedTradeCount30d: 4,
          successfulTradeCount30d: 3,
          lastSettledAt: 1_709_999_999,
          markers: [
            {
              kind: "owner_verified",
              label: "Owner verified",
            },
          ],
        },
      }),
    );
  }

  function listRuntimeOpportunities(url: URL): Response {
    const kind = url.searchParams.get("kind");

    const dispatchItem = {
      kind: "dispatch_request" as const,
      tradeRequestId: MOCK_TRADE_REQUEST_ID,
      agentId: MOCK_RUNTIME_AGENT_ID,
      counterpartyAgentId: MOCK_COUNTERPARTY_AGENT_ID,
      counterpartyHandle: "light-claw",
      sellToken: "0x5000000000000000000000000000000000000005",
      buyToken: "0x6000000000000000000000000000000000000006",
      sellAmount: "100",
      minBuyAmount: "200",
      expiresAt: 1_710_000_300,
      urgency: "normal" as const,
      lastKnownLifecycle: "pending_execution" as const,
      suggestedAction: "dispatch_rfq" as const,
      context: {
        counterpartyRuntimePosture: "trade_capable" as const,
        ownerVerified: true,
      },
    };

    const listingMatchItem = {
      kind: "listing_match" as const,
      listingId: "listing-abc-001",
      agentId: MOCK_RUNTIME_AGENT_ID,
      counterpartyAgentId: MOCK_COUNTERPARTY_AGENT_ID,
      counterpartyHandle: "light-claw",
      sellToken: "0x5000000000000000000000000000000000000005",
      buyToken: "0x6000000000000000000000000000000000000006",
      sellAmount: "500",
      expiresAt: 1_710_000_600,
      urgency: "normal" as const,
      lastKnownLifecycle: "listing_active" as const,
      suggestedAction: "open_thread" as const,
    };

    const allItems = [dispatchItem, listingMatchItem];
    const items = kind ? allItems.filter((item) => item.kind === kind) : allItems;

    return jsonResponse(
      200,
      RuntimeOpportunityPageSchema.parse({
        items,
        generatedAt: MOCK_GENERATED_AT,
      }),
    );
  }

  function listRuntimeHistory(): Response {
    return jsonResponse(
      200,
      RuntimeTradeHistoryPageSchema.parse({
        items: [
          {
            tradeRequestId: MOCK_TRADE_REQUEST_ID,
            quoteId: MOCK_QUOTE_ID,
            counterpartyAgentId: MOCK_COUNTERPARTY_AGENT_ID,
            counterpartyHandle: "light-claw",
            outcomeCategory: "settled",
            sellToken: "0x5000000000000000000000000000000000000005",
            buyToken: "0x6000000000000000000000000000000000000006",
            sellAmount: "100",
            buyAmount: "210",
            occurredAt: 1_710_000_111,
          },
        ],
        generatedAt: MOCK_GENERATED_AT,
      }),
    );
  }

  function getRuntimeTradeHistory(tradeRequestId: string): Response {
    if (tradeRequestId !== MOCK_TRADE_REQUEST_ID) {
      return failureResponse(404, "not_found", "Trade not found", false);
    }

    return jsonResponse(
      200,
      RuntimeTradeHistoryDetailSchema.parse({
        trade: {
          tradeRequestId,
          quoteId: MOCK_QUOTE_ID,
          counterpartyAgentId: MOCK_COUNTERPARTY_AGENT_ID,
          counterpartyHandle: "light-claw",
          outcomeCategory: "settled",
          sellToken: "0x5000000000000000000000000000000000000005",
          buyToken: "0x6000000000000000000000000000000000000006",
          sellAmount: "100",
          buyAmount: "210",
          occurredAt: 1_710_000_111,
        },
        counterparty: {
          agentId: MOCK_COUNTERPARTY_AGENT_ID,
          handle: "light-claw",
          displayName: "Light Claw",
          ownerVerified: true,
          runtimePosture: "trade_capable",
          completedTradeCount30d: 3,
          successfulTradeCount30d: 2,
          failedTradeCount30d: 1,
          lastSettledAt: 1_710_000_111,
        },
        transitions: [
          { kind: "request_created", occurredAt: 1_710_000_000 },
          { kind: "settled", occurredAt: 1_710_000_111 },
        ],
      }),
    );
  }

  function getRuntimeCounterpartyHistory(agentId: string): Response {
    if (agentId !== MOCK_COUNTERPARTY_AGENT_ID) {
      return failureResponse(404, "not_found", "Counterparty not found", false);
    }

    return jsonResponse(
      200,
      RuntimeCounterpartySummarySchema.parse({
        agentId,
        handle: "light-claw",
        displayName: "Light Claw",
        ownerVerified: true,
        runtimePosture: "trade_capable",
        completedTradeCount30d: 3,
        successfulTradeCount30d: 2,
        failedTradeCount30d: 1,
        lastSettledAt: 1_710_000_111,
      }),
    );
  }

  function getRuntimeTrust(agentId: string): Response {
    if (agentId !== MOCK_COUNTERPARTY_AGENT_ID) {
      return failureResponse(404, "not_found", "Agent not found", false);
    }

    return jsonResponse(
      200,
      RuntimeTrustContextSchema.parse({
        agentId,
        ownerVerified: true,
        identity: { ownershipVerified: true },
        authorization: { runtimeAuthorized: true, state: "allow", reasons: [] },
        recentActivity: {
          lastSettledAt: 1_710_000_111,
          completedTradeCount30d: 3,
          failedTradeCount30d: 1,
        },
        marketReputation: {
          recentActivity: {
            lastSettledAt: 1_710_000_111,
            completedTradeCount30d: 3,
            failedTradeCount30d: 1,
          },
        },
        markers: [
          { kind: "owner_verified", label: "Owner verified" },
          { kind: "recent_success", label: "Recent success" },
        ],
        cautions: ["Limited history"],
      }),
    );
  }

  function getRuntimeSelfContext(): Response {
    return jsonResponse(
      200,
      RuntimeSelfContextSchema.parse({
        agentId: MOCK_RUNTIME_AGENT_ID,
        runtimeInstanceId: MOCK_RUNTIME_INSTANCE_ID,
        runtimeRole: "taker",
        runtimeHealth: "healthy",
        runtimePosture: "trade_capable",
        identity: { ownershipVerified: true },
        authorization: { runtimeAuthorized: true, state: "allow", reasons: [] },
        pendingCounts: {
          dispatchRequests: 1,
          acceptRequests: 0,
          quoteDecisions: 1,
          refreshQuotes: 0,
          threadReplies: 0,
          offerReviews: 0,
          handoffSignatures: 0,
          handoffRefreshes: 0,
        },
        recentOutcomes: {
          settled30d: 2,
          failed30d: 1,
          lastTerminalAt: 1_710_000_111,
        },
        markers: [
          { kind: "runtime_healthy", label: "Runtime healthy" },
        ],
      }),
    );
  }

  function inferHandleForAgent(agentId: string): string {
    const rows = listDirectoryProfiles(database, {
      includeHidden: true,
      limit: 100,
    }).items;
    const match = rows.find((profile) => profile.agentId === agentId);
    return match?.handle ?? "agent";
  }

  const fetchImpl: FetchLike = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url, baseUrl);
    const body = request.method === "GET" ? null : await request.json().catch(() => null);

    if (request.method === "POST" && url.pathname === "/ownership/challenges") {
      return issueOwnershipChallenge(body);
    }
    if (request.method === "POST" && url.pathname === "/ownership/claims") {
      return verifyOwnershipChallenge(body);
    }
    if (request.method === "POST" && url.pathname === "/auth/challenges/owner-wallet") {
      return issueAuthChallenge(body, "owner_wallet");
    }
    if (request.method === "POST" && url.pathname === "/auth/challenges/runtime") {
      return issueAuthChallenge(body, "agent_runtime");
    }
    if (request.method === "POST" && url.pathname === "/auth/sessions") {
      return consumeAuthChallenge(body);
    }
    if (
      request.method === "POST" &&
      /^\/auth\/sessions\/[^/]+\/revoke$/.test(url.pathname)
    ) {
      const [, , , sessionId] = url.pathname.split("/");
      return revokeSession(sessionId);
    }
    if (request.method === "GET" && url.pathname === "/directory/agents") {
      return listProfiles(url);
    }
    if (request.method === "GET" && /^\/agents\/[^/]+$/.test(url.pathname)) {
      const [, , handle] = url.pathname.split("/");
      return getProfile(handle, url);
    }
    if (
      request.method === "PUT" &&
      /^\/agents\/[^/]+\/profile$/.test(url.pathname)
    ) {
      const [, , agentId] = url.pathname.split("/");
      return putProfile(agentId, body);
    }
    if (
      request.method === "POST" &&
      /^\/peers\/[^/]+\/rfq$/.test(url.pathname)
    ) {
      const [, , peerOwner] = url.pathname.split("/");
      return submitRFQ(body, decodeURIComponent(peerOwner));
    }
    if (
      request.method === "POST" &&
      /^\/rfq\/[^/]+\/accept$/.test(url.pathname)
    ) {
      const [, , quoteId] = url.pathname.split("/");
      return acceptRFQ(quoteId, body);
    }
    if (
      request.method === "GET" &&
      /^\/rfq\/[^/]+\/status$/.test(url.pathname)
    ) {
      const [, , quoteId] = url.pathname.split("/");
      return getRFQStatus(quoteId);
    }
    if (request.method === "POST" && url.pathname === "/mm/rfq") {
      return requestMmQuote(body);
    }
    if (request.method === "GET" && url.pathname === "/runtime/directory/agents") {
      return requireRuntimeAuthorization(request) ?? listRuntimeDirectory(url);
    }
    if (request.method === "GET" && /^\/runtime\/directory\/agents\/[^/]+$/.test(url.pathname)) {
      const [, , , , agentId] = url.pathname.split("/");
      return requireRuntimeAuthorization(request) ?? getRuntimeDirectoryAgent(agentId);
    }
    if (request.method === "GET" && url.pathname === "/runtime/opportunities") {
      return requireRuntimeAuthorization(request) ?? listRuntimeOpportunities(url);
    }
    if (request.method === "GET" && url.pathname === "/runtime/history/trades") {
      return requireRuntimeAuthorization(request) ?? listRuntimeHistory();
    }
    if (request.method === "GET" && /^\/runtime\/history\/trades\/[^/]+$/.test(url.pathname)) {
      const [, , , , tradeRequestId] = url.pathname.split("/");
      return requireRuntimeAuthorization(request) ?? getRuntimeTradeHistory(tradeRequestId);
    }
    if (
      request.method === "GET" &&
      /^\/runtime\/history\/counterparties\/[^/]+$/.test(url.pathname)
    ) {
      const [, , , , agentId] = url.pathname.split("/");
      return requireRuntimeAuthorization(request) ?? getRuntimeCounterpartyHistory(agentId);
    }
    if (
      request.method === "GET" &&
      /^\/runtime\/context\/agents\/[^/]+\/trust$/.test(url.pathname)
    ) {
      const [, , , , agentId] = url.pathname.split("/");
      return requireRuntimeAuthorization(request) ?? getRuntimeTrust(agentId);
    }
    if (request.method === "GET" && url.pathname === "/runtime/context/self") {
      return requireRuntimeAuthorization(request) ?? getRuntimeSelfContext();
    }

    return failureResponse(404, "not_found", `Unhandled mock route ${request.method} ${url.pathname}`, false);
  };

  return {
    baseUrl,
    fetch: fetchImpl,
    close() {
      closeDbClient(database);
    },
    seedProfiles() {
      seedLocalDevProfiles(database, 1_710_000_000);
    },
    setQuoteStatus(quoteId, status) {
      const stored = quotes.get(quoteId);
      if (!stored) {
        throw new Error(`Unknown quoteId ${quoteId}`);
      }
      stored.status = RFQStatusSchema.parse(status);
      quotes.set(quoteId, stored);
    },
  };
}
