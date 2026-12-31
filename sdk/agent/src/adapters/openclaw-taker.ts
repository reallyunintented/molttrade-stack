import type { AcceptedQuote, FirmQuote, RFQRequest, RFQStatus } from "@molttrade/api/src/schemas.js";
import type { Address } from "viem";

import type { MinimalPublicClient } from "../chain/reads.js";
import { assertSellBudget, readPolicyNonce, readSettlementFeeConfig } from "../chain/reads.js";
import type { IntentNonceAllocator } from "../nonce.js";
import { buildAcceptedQuoteFromFirmQuote, createRFQRequest } from "../rfq/builders.js";
import type { RfqClient } from "../rfq/client.js";
import type {
  RuntimeContextClient,
  RuntimeDirectoryQueryInput,
  RuntimeHistoryQueryInput,
  RuntimeOpportunitiesQueryInput,
} from "../runtime/client.js";
import type {
  RuntimeDirectoryPage,
  RuntimeOpportunityPage,
  RuntimeSelfContext,
  RuntimeTradeHistoryPage,
  RuntimeTrustContext,
} from "../runtime/client.js";
import type { TypedDataSigner } from "../signers.js";

export interface OpenClawTakerConfig {
  agentOwner: Address;
  chainId: number;
  settlementContract: Address;
  policyRegistry: Address;
  signer: TypedDataSigner;
  publicClient: MinimalPublicClient;
  nonceAllocator: IntentNonceAllocator;
  rfqClient: RfqClient;
  runtimeClient: RuntimeContextClient;
}

export interface RequestQuoteInput {
  sellToken: Address;
  buyToken: Address;
  /** Decimal string, not bigint */
  sellAmount: string;
  /** Decimal string */
  minBuyAmount: string;
  /** Counterparty owner address */
  peerOwner: Address;
  /** Default: 60 */
  ttlSeconds?: number;
  /** Override polling timeout for waitForQuote. Default: 60_000ms. */
  timeoutMs?: number;
  /** Override polling interval for waitForQuote. Default: 1_000ms. */
  intervalMs?: number;
}

export interface RequestQuoteResult {
  quoteId: string;
  firmQuote: FirmQuote;
  request: RFQRequest;
}

export interface AcceptQuoteInput {
  /** The full result from requestQuote(). Trade terms are derived from this — cannot be overridden. */
  quoteResult: RequestQuoteResult;
  /** Override polling timeout for waitForTerminalStatus. Default: 60_000ms. */
  timeoutMs?: number;
  /** Override polling interval for waitForTerminalStatus. Default: 1_000ms. */
  intervalMs?: number;
}

export interface AcceptQuoteResult {
  acceptedQuote: AcceptedQuote;
  terminalStatus: RFQStatus;
}

export interface OpenClawTaker {
  listCounterparties(query?: RuntimeDirectoryQueryInput): Promise<RuntimeDirectoryPage>;
  listOpportunities(query?: RuntimeOpportunitiesQueryInput): Promise<RuntimeOpportunityPage>;
  getSelfContext(): Promise<RuntimeSelfContext>;
  getCounterpartyTrust(agentId: string): Promise<RuntimeTrustContext>;
  requestQuote(input: RequestQuoteInput): Promise<RequestQuoteResult>;
  acceptQuote(input: AcceptQuoteInput): Promise<AcceptQuoteResult>;
  getTradeHistory(query?: RuntimeHistoryQueryInput): Promise<RuntimeTradeHistoryPage>;
}

export function createOpenClawTaker(config: OpenClawTakerConfig): OpenClawTaker {
  return {
    listCounterparties(query) {
      return config.runtimeClient.listDirectory(query);
    },
    listOpportunities(query) {
      return config.runtimeClient.listOpportunities(query);
    },
    getSelfContext() {
      return config.runtimeClient.getSelfContext();
    },
    getCounterpartyTrust(agentId) {
      return config.runtimeClient.getAgentTrust(agentId);
    },
    getTradeHistory(query) {
      return config.runtimeClient.listHistory(query);
    },

    async requestQuote(input) {
      await assertSellBudget(
        config.publicClient,
        config.settlementContract,
        config.agentOwner,
        input.sellToken as `0x${string}`,
        BigInt(input.sellAmount),
      );
      const request = await createRFQRequest(
        {
          chainId: config.chainId,
          settlementContract: config.settlementContract,
          agentOwner: config.agentOwner,
          sellToken: input.sellToken,
          buyToken: input.buyToken,
          sellAmount: input.sellAmount,
          minBuyAmount: input.minBuyAmount,
          ttlSeconds: input.ttlSeconds ?? 60,
        },
        config.signer,
      );
      const rfqStatus = await config.rfqClient.submitRFQ(request, input.peerOwner);
      const firmQuote = await config.rfqClient.waitForQuote(rfqStatus.quoteId, {
        timeoutMs: input.timeoutMs,
        intervalMs: input.intervalMs,
      });
      return { quoteId: firmQuote.quoteId, firmQuote, request };
    },

    async acceptQuote(input) {
      const { firmQuote, request } = input.quoteResult;

      await assertSellBudget(
        config.publicClient,
        config.settlementContract,
        config.agentOwner,
        request.sellToken as `0x${string}`,
        BigInt(request.sellAmount),
      );
      const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
        readPolicyNonce(config.publicClient, config.policyRegistry, config.agentOwner),
        config.nonceAllocator.allocate(),
        readSettlementFeeConfig(config.publicClient, config.settlementContract),
      ]);
      const acceptedQuote = await buildAcceptedQuoteFromFirmQuote(
        {
          firmQuote,
          agentOwner: config.agentOwner,
          sellToken: request.sellToken,
          sellAmount: request.sellAmount,
          buyToken: request.buyToken,
          nonce: settlementNonce.toString(),
          policyNonce: policyNonce.toString(),
          maxFeeBps: feeConfig.feeBps.toString(),
        },
        config.signer,
      );
      await config.rfqClient.acceptQuote(acceptedQuote);
      const terminalStatus = await config.rfqClient.waitForTerminalStatus(
        firmQuote.quoteId,
        {
          timeoutMs: input.timeoutMs,
          intervalMs: input.intervalMs,
        },
      );

      if (terminalStatus.state !== "settled") {
        config.nonceAllocator.reset();
      }

      return { acceptedQuote, terminalStatus };
    },
  };
}
