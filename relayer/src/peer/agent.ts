import { randomBytes } from "node:crypto";

import { Hono } from "hono";
import type { Address, Hex } from "viem";

import {
  AcceptedQuoteSchema,
  FirmQuoteSchema,
  MMFirmQuoteSchema,
  RFQFailureSchema,
  RFQRequestSchema,
  RFQStatusSchema,
  type AcceptedQuote,
  type FirmQuote,
  type MMFirmQuote,
  type RFQFailure,
  type RFQRequest,
  type RFQStatus,
  type SettlementIntentRef,
  type SignedIntentEnvelope,
} from "../../../api/src/schemas.js";
import { INTENT_TYPES, RFQ_REQUEST_TYPES, intentDomain, rfqRequestDomain, toIntentMessage, toRFQRequestMessage } from "../chain/eip712.js";
import { readPolicyNonce, readRemainingSellBudget, readSettlementFeeConfig } from "../chain/reads.js";
import { grossUpForFee, netAmountAfterFee, type SettlementFeeConfig } from "../fees.js";
import { IntentNonceAllocator } from "./nonce.js";

export interface TypedDataSigner {
  address: Address;
  signTypedData(args: unknown): Promise<Hex>;
}

export interface PeerAgentQuoteDecision {
  sellAmount: bigint;
  minBuyAmount?: bigint;
  deadline?: number;
}

export interface PeerAgentQuoteStrategy {
  (
    request: RFQRequest,
    feeConfig: SettlementFeeConfig,
  ): PeerAgentQuoteDecision | null | Promise<PeerAgentQuoteDecision | null>;
}

export interface CreatePeerAgentArgs {
  name: string;
  owner: Address;
  signer: TypedDataSigner;
  chainId: number;
  settlementContract: Address;
  policyRegistry: Address;
  publicClient: { readContract(args: unknown): Promise<unknown> };
  relayerBaseUrl?: string;
  relayerAuthToken?: string;
  defaultRequestLifetimeSeconds?: number;
  defaultQuoteLifetimeSeconds?: number;
  quoteStrategy?: PeerAgentQuoteStrategy;
}

export interface PeerAgentTradeRequest {
  sellToken: Address;
  buyToken: Address;
  sellAmount: bigint;
  minBuyAmount: bigint;
  targetPeer: Address;
  requestId?: Hex;
  createdAt?: number;
  expiresAt?: number;
  relayerBaseUrl?: string;
}

export interface WaitForTerminalStatusArgs {
  quoteId: string;
  relayerBaseUrl?: string;
  timeoutMs?: number;
  intervalMs?: number;
  onPoll?: () => void | Promise<void>;
}

export interface PeerAgentTradeResult {
  request: RFQRequest;
  firmQuote: FirmQuote;
  acceptedQuote: AcceptedQuote;
  acceptedStatus: RFQStatus;
}

export interface BoundedQuoteStrategyOptions {
  allowedCounterparties?: Address[];
  allowedSellTokens?: Address[];
  allowedBuyTokens?: Address[];
  maxSellAmount?: bigint;
  quoteTtlSeconds?: number;
  priceNumerator?: bigint;
  priceDenominator?: bigint;
}

export class PeerAgentHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly failure?: RFQFailure,
  ) {
    super(message);
  }
}

export class PeerAgent {
  readonly app: Hono;
  private readonly nonceAllocator: IntentNonceAllocator;

  constructor(private readonly args: CreatePeerAgentArgs) {
    this.nonceAllocator = new IntentNonceAllocator(
      this.args.publicClient,
      this.args.settlementContract,
      this.args.owner,
    );
    this.app = new Hono();
    this.app.get("/", (c) =>
      c.json({
        ok: true,
        agent: this.args.name,
      }),
    );
    this.app.post("/mm/rfq", async (c) => {
      const body = await c.req.json().catch(() => null);
      const parsed = RFQRequestSchema.safeParse(body);
      if (!parsed.success) {
        return c.json(
          {
            code: "intent_mismatch",
            message: "Invalid RFQ request body",
            retryable: false,
          } satisfies RFQFailure,
          400,
        );
      }

      const quote = await this.buildMakerQuote(parsed.data);
      if (!quote) {
        return c.json(
          {
            code: "no_maker_available",
            message: `${this.args.name} declined the RFQ`,
            retryable: true,
          } satisfies RFQFailure,
          503,
        );
      }

      return c.json(quote, 200);
    });
  }

  private relayerHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.args.relayerAuthToken) {
      headers["authorization"] = `Bearer ${this.args.relayerAuthToken}`;
    }
    return headers;
  }

  async createRFQRequest(args: PeerAgentTradeRequest): Promise<RFQRequest> {
    const createdAt = args.createdAt ?? nowInSeconds();
    const expiresAt =
      args.expiresAt ?? createdAt + (this.args.defaultRequestLifetimeSeconds ?? 300);

    const request: Omit<RFQRequest, "requestSignature"> = {
      requestId: args.requestId ?? randomRequestId(),
      chainId: this.args.chainId,
      settlementContract: this.args.settlementContract,
      agentOwner: this.args.owner,
      sellToken: args.sellToken,
      sellAmount: args.sellAmount.toString(),
      buyToken: args.buyToken,
      minBuyAmount: args.minBuyAmount.toString(),
      createdAt,
      expiresAt,
    };

    const requestSignature = await this.args.signer.signTypedData({
      domain: rfqRequestDomain(request),
      types: RFQ_REQUEST_TYPES,
      primaryType: "RFQRequest",
      message: toRFQRequestMessage({
        ...request,
        requestSignature: zeroSignature(),
      }),
    });

    return RFQRequestSchema.parse({
      ...request,
      requestSignature,
    });
  }

  async buildMakerQuote(request: RFQRequest): Promise<MMFirmQuote | null> {
    const currentFeeConfig = await readSettlementFeeConfig(
      this.args.publicClient,
      this.args.settlementContract,
    );
    const decision = this.args.quoteStrategy
      ? await this.args.quoteStrategy(request, currentFeeConfig)
      : defaultQuoteDecision(request, this.args.defaultQuoteLifetimeSeconds, currentFeeConfig);

    if (!decision) {
      return null;
    }

    if (decision.sellAmount > (await this.remainingSellBudget(request.buyToken as Address))) {
      return null;
    }

    const [policyNonce, settlementNonce] = await Promise.all([
      readPolicyNonce(this.args.publicClient, this.args.policyRegistry, this.args.owner),
      this.nonceAllocator.allocate(),
    ]);

    const intent: SettlementIntentRef = {
      owner: this.args.owner,
      sellToken: request.buyToken,
      sellAmount: decision.sellAmount.toString(),
      buyToken: request.sellToken,
      minBuyAmount: (decision.minBuyAmount ?? BigInt(request.sellAmount)).toString(),
      counterparty: request.agentOwner,
      nonce: settlementNonce.toString(),
      deadline:
        decision.deadline ??
        request.expiresAt + (this.args.defaultQuoteLifetimeSeconds ?? 300),
      policyNonce: policyNonce.toString(),
      maxFeeBps: currentFeeConfig.feeBps.toString(),
    };

    return MMFirmQuoteSchema.parse({
      requestId: request.requestId,
      mmSignedIntent: await this.signIntent(intent),
    });
  }

  async buildAcceptedQuote(request: RFQRequest, firmQuote: FirmQuote): Promise<AcceptedQuote> {
    const remaining = await this.remainingSellBudget(request.sellToken as Address);
    if (BigInt(request.sellAmount) > remaining) {
      throw new Error(
        `Sell amount ${request.sellAmount} exceeds the remaining sell budget ${remaining}`,
      );
    }

    const [policyNonce, settlementNonce, currentFeeConfig] = await Promise.all([
      readPolicyNonce(this.args.publicClient, this.args.policyRegistry, this.args.owner),
      this.nonceAllocator.allocate(),
      readSettlementFeeConfig(this.args.publicClient, this.args.settlementContract),
    ]);

    const intent: SettlementIntentRef = {
      owner: this.args.owner,
      sellToken: request.sellToken,
      sellAmount: request.sellAmount,
      buyToken: request.buyToken,
      minBuyAmount: netAmountAfterFee(
        BigInt(firmQuote.mmSignedIntent.intent.sellAmount),
        currentFeeConfig.feeBps,
      ).toString(),
      counterparty: firmQuote.mmOwner,
      nonce: settlementNonce.toString(),
      deadline: Math.min(request.expiresAt, firmQuote.mmSignedIntent.intent.deadline),
      policyNonce: policyNonce.toString(),
      maxFeeBps: currentFeeConfig.feeBps.toString(),
    };

    return AcceptedQuoteSchema.parse({
      quoteId: firmQuote.quoteId,
      agentSignedIntent: await this.signIntent(intent),
    });
  }

  async requestQuote(
    request: RFQRequest,
    relayerBaseUrl: string | undefined,
    targetPeer: Address,
  ): Promise<RFQStatus> {
    const response = await fetch(
      new URL(buildRFQRoute(targetPeer), resolveRelayerBaseUrl(this.args, relayerBaseUrl)),
      {
        method: "POST",
        headers: this.relayerHeaders(),
        body: JSON.stringify(request),
      },
    );

    return parseSuccessResponse(response, RFQStatusSchema);
  }

  async waitForFirmQuote(quoteId: string, relayerBaseUrl?: string, timeoutMs = 30_000, intervalMs = 500): Promise<FirmQuote> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await this.getStatus(quoteId, relayerBaseUrl);
      if (
        status.state === "quoted" ||
        status.state === "accepted" ||
        status.state === "submitted" ||
        status.state === "settled"
      ) {
        return status.firmQuote;
      }
      if (status.state === "failed" || status.state === "expired") {
        throw new PeerAgentHttpError(
          `RFQ ${quoteId} reached terminal state "${status.state}" before firm quote was provided`,
          0,
        );
      }
      await sleep(intervalMs);
    }
    throw new Error(`Timed out waiting for firm quote for quote ${quoteId}`);
  }

  async acceptQuote(
    acceptedQuote: AcceptedQuote,
    relayerBaseUrl?: string,
  ): Promise<RFQStatus> {
    const response = await fetch(
      new URL(`/rfq/${acceptedQuote.quoteId}/accept`, resolveRelayerBaseUrl(this.args, relayerBaseUrl)),
      {
        method: "POST",
        headers: this.relayerHeaders(),
        body: JSON.stringify(acceptedQuote),
      },
    );

    return parseSuccessResponse(response, RFQStatusSchema);
  }

  async getStatus(quoteId: string, relayerBaseUrl?: string): Promise<RFQStatus> {
    const response = await fetch(
      new URL(`/rfq/${quoteId}/status`, resolveRelayerBaseUrl(this.args, relayerBaseUrl)),
      { headers: this.relayerHeaders() },
    );
    return parseSuccessResponse(response, RFQStatusSchema);
  }

  async waitForTerminalStatus(args: WaitForTerminalStatusArgs): Promise<RFQStatus> {
    const timeoutMs = args.timeoutMs ?? 30_000;
    const intervalMs = args.intervalMs ?? 250;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const status = await this.getStatus(args.quoteId, args.relayerBaseUrl);
      if (status.state === "settled" || status.state === "failed" || status.state === "expired") {
        return status;
      }

      await args.onPoll?.();
      await sleep(intervalMs);
    }

    throw new Error(`Timed out waiting for terminal RFQ status for quote ${args.quoteId}`);
  }

  async initiateTrade(args: PeerAgentTradeRequest): Promise<PeerAgentTradeResult> {
    const request = await this.createRFQRequest(args);
    const rfqStatus = await this.requestQuote(request, args.relayerBaseUrl, args.targetPeer);

    let firmQuote: FirmQuote;
    if (rfqStatus.state === "pending_quote") {
      firmQuote = await this.waitForFirmQuote(rfqStatus.quoteId, args.relayerBaseUrl);
    } else if (
      rfqStatus.state === "quoted" ||
      rfqStatus.state === "accepted" ||
      rfqStatus.state === "submitted" ||
      rfqStatus.state === "settled"
    ) {
      firmQuote = rfqStatus.firmQuote;
    } else {
      throw new PeerAgentHttpError(
        `Unexpected RFQ state after request: ${rfqStatus.state}`,
        0,
      );
    }

    const acceptedQuote = await this.buildAcceptedQuote(request, firmQuote);
    const acceptedStatus = await this.acceptQuote(acceptedQuote, args.relayerBaseUrl);

    return {
      request,
      firmQuote,
      acceptedQuote,
      acceptedStatus,
    };
  }

  private remainingSellBudget(token: Address): Promise<bigint> {
    return readRemainingSellBudget(
      this.args.publicClient,
      this.args.settlementContract,
      this.args.owner,
      token,
    );
  }

  private async signIntent(intent: SettlementIntentRef): Promise<SignedIntentEnvelope> {
    const signature = await this.args.signer.signTypedData({
      domain: intentDomain({
        chainId: this.args.chainId,
        settlementContract: this.args.settlementContract,
      }),
      types: INTENT_TYPES,
      primaryType: "SettlementIntent",
      message: toIntentMessage(intent),
    });

    return {
      chainId: this.args.chainId,
      settlementContract: this.args.settlementContract,
      intent,
      signature,
    };
  }
}

export function createPeerAgent(args: CreatePeerAgentArgs): PeerAgent {
  return new PeerAgent(args);
}

export function createBoundedQuoteStrategy(
  options: BoundedQuoteStrategyOptions,
): PeerAgentQuoteStrategy {
  const allowedCounterparties = new Set(
    (options.allowedCounterparties ?? []).map((address) => address.toLowerCase()),
  );
  const allowedSellTokens = new Set(
    (options.allowedSellTokens ?? []).map((address) => address.toLowerCase()),
  );
  const allowedBuyTokens = new Set(
    (options.allowedBuyTokens ?? []).map((address) => address.toLowerCase()),
  );
  const quoteTtlSeconds = options.quoteTtlSeconds ?? 300;
  const priceNumerator = options.priceNumerator;
  const priceDenominator = options.priceDenominator ?? 1n;

  return (request, feeConfig) => {
    const feeBps = feeConfig.feeBps;
    if (allowedCounterparties.size > 0 && !allowedCounterparties.has(request.agentOwner.toLowerCase())) {
      return null;
    }
    if (allowedSellTokens.size > 0 && !allowedSellTokens.has(request.buyToken.toLowerCase())) {
      return null;
    }
    if (allowedBuyTokens.size > 0 && !allowedBuyTokens.has(request.sellToken.toLowerCase())) {
      return null;
    }

    const quotedSellAmount =
      priceNumerator == null
        ? grossUpForFee(BigInt(request.minBuyAmount), feeBps)
        : grossUpForFee((BigInt(request.sellAmount) * priceNumerator) / priceDenominator, feeBps);

    if (netAmountAfterFee(quotedSellAmount, feeBps) < BigInt(request.minBuyAmount)) {
      return null;
    }
    if (options.maxSellAmount != null && quotedSellAmount > options.maxSellAmount) {
      return null;
    }

    return {
      sellAmount: quotedSellAmount,
      minBuyAmount: netAmountAfterFee(BigInt(request.sellAmount), feeBps),
      deadline: request.expiresAt + quoteTtlSeconds,
    };
  };
}

function defaultQuoteDecision(
  request: RFQRequest,
  quoteTtlSeconds = 300,
  feeConfig: SettlementFeeConfig,
): PeerAgentQuoteDecision {
  return {
    sellAmount: grossUpForFee(BigInt(request.minBuyAmount), feeConfig.feeBps),
    minBuyAmount: netAmountAfterFee(BigInt(request.sellAmount), feeConfig.feeBps),
    deadline: request.expiresAt + quoteTtlSeconds,
  };
}

function resolveRelayerBaseUrl(args: CreatePeerAgentArgs, override?: string): string {
  const baseUrl = override ?? args.relayerBaseUrl;
  if (!baseUrl) {
    throw new Error("relayerBaseUrl is not configured for this peer agent");
  }
  return baseUrl;
}

function buildRFQRoute(targetPeer: Address): string {
  return `/peers/${targetPeer}/rfq`;
}

function randomRequestId(): Hex {
  return `0x${randomBytes(32).toString("hex")}`;
}

function zeroSignature(): Hex {
  return `0x${"00".repeat(65)}`;
}

async function parseSuccessResponse<T>(
  response: Response,
  schema: { parse(input: unknown): T },
): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const failure = RFQFailureSchema.safeParse(body);
    throw new PeerAgentHttpError(
      failure.success
        ? failure.data.message
        : `HTTP ${response.status} while calling peer trading endpoint`,
      response.status,
      failure.success ? failure.data : undefined,
    );
  }
  return schema.parse(body);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000);
}
