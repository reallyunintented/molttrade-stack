import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  AcceptedQuoteSchema,
  FirmQuoteSchema,
  MMFirmQuoteSchema,
  RFQErrorCodeSchema,
  RFQRequestSchema,
  RFQStatusSchema,
  SettlementReceiptSchema,
  SignedIntentEnvelopeSchema,
  validateAcceptedQuoteDeadline,
  CreateListingRequestSchema,
  UpdateListingRequestSchema,
  OpenThreadRequestSchema,
  SendMessageRequestSchema,
  IssueOfferRequestSchema,
  CreateHandoffRequestSchema,
  SignHandoffRequestSchema,
  HeartbeatRequestSchema,
  ListingSearchQuerySchema,
  MarketplaceListingSchema,
  MarketplaceThreadSchema,
  MarketplaceOfferSchema,
  MarketplaceHandoffSchema,
  MarketplaceReputationSchema,
  MarketplacePresenceSchema,
  MarketplacePriceModeSchema,
  MarketplaceListingStateSchema,
  MarketplaceThreadStateSchema,
  MarketplaceHandoffStateSchema,
  type AcceptedQuote,
  type FirmQuote,
} from "./schemas.js";

// ---------------------------------------------------------------------------
// Shared test fixtures
// ---------------------------------------------------------------------------

const CHAIN_ID = 8453;
const SETTLEMENT_CONTRACT = "0x0000000000000000000000000000000000000001";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DAI = "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb";
const AGENT_OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const MM_OWNER = "0xcccccccccccccccccccccccccccccccccccccccc";
const FEE_RECIPIENT = "0xdddddddddddddddddddddddddddddddddddddddd";

const REQUEST_ID =
  "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";
const QUOTE_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const TX_HASH =
  "0x2222222222222222222222222222222222222222222222222222222222222222";

const SIGNATURE = "0x" + "aa".repeat(65);
const MM_SIGNATURE = "0x" + "bb".repeat(65);

const CREATED_AT = 1710000000;
const EXPIRES_AT = 1710003600;
const DEADLINE = 1710003600;

const validRFQRequest = {
  requestId: REQUEST_ID,
  chainId: CHAIN_ID,
  settlementContract: SETTLEMENT_CONTRACT,
  agentOwner: AGENT_OWNER,
  sellToken: USDC,
  buyToken: DAI,
  sellAmount: "1000000",
  minBuyAmount: "1000000000000000000",
  createdAt: CREATED_AT,
  expiresAt: EXPIRES_AT,
  requestSignature: SIGNATURE,
};

const agentIntent = {
  owner: AGENT_OWNER,
  sellToken: USDC,
  sellAmount: "1000000",
  buyToken: DAI,
  minBuyAmount: "1000000000000000000",
  counterparty: MM_OWNER,
  nonce: "0",
  deadline: DEADLINE,
  policyNonce: "0",
  maxFeeBps: "0",
};

const mmIntent = {
  owner: MM_OWNER,
  sellToken: DAI,
  sellAmount: "1000000000000000000",
  buyToken: USDC,
  minBuyAmount: "1000000",
  counterparty: AGENT_OWNER,
  nonce: "0",
  deadline: DEADLINE,
  policyNonce: "0",
  maxFeeBps: "0",
};

const agentSignedIntent = {
  chainId: CHAIN_ID,
  settlementContract: SETTLEMENT_CONTRACT,
  intent: agentIntent,
  signature: SIGNATURE,
};

const mmSignedIntent = {
  chainId: CHAIN_ID,
  settlementContract: SETTLEMENT_CONTRACT,
  intent: mmIntent,
  signature: MM_SIGNATURE,
};

const validFirmQuote: FirmQuote = {
  quoteId: QUOTE_ID,
  requestId: REQUEST_ID,
  mmOwner: MM_OWNER,
  mmSignedIntent,
  expiresAt: EXPIRES_AT,
};

const validMMFirmQuote = {
  requestId: REQUEST_ID,
  mmSignedIntent,
};

const validAcceptedQuote: AcceptedQuote = {
  quoteId: QUOTE_ID,
  agentSignedIntent,
};

const validReceipt = {
  txHash: TX_HASH,
  blockNumber: 12345678,
  logIndex: 0,
  ownerA: AGENT_OWNER,
  ownerB: MM_OWNER,
  tokenA: USDC,
  tokenB: DAI,
  amountA: "1000000",
  amountB: "1000000000000000000",
  feeAmountA: "0",
  feeAmountB: "0",
  feeRecipient: FEE_RECIPIENT,
  feeBps: "0",
  gasUsed: 120000,
  settledAt: CREATED_AT + 60,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("RFQRequest", () => {
  it("valid RFQRequest parses without error", () => {
    const result = RFQRequestSchema.safeParse(validRFQRequest);
    expect(result.success).toBe(true);
  });

  it("RFQRequest missing sellToken → ZodError", () => {
    const { sellToken: _omitted, ...noSellToken } = validRFQRequest;
    const result = RFQRequestSchema.safeParse(noSellToken);
    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(ZodError);
  });

  it("RFQRequest where createdAt > expiresAt → ZodError (invalid window)", () => {
    const bad = { ...validRFQRequest, createdAt: EXPIRES_AT, expiresAt: CREATED_AT };
    const result = RFQRequestSchema.safeParse(bad);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join("."));
      expect(paths).toContain("expiresAt");
    }
  });
});

describe("FirmQuote", () => {
  it("FirmQuote with wrong address format → ZodError", () => {
    const bad = {
      ...validFirmQuote,
      mmSignedIntent: {
        ...mmSignedIntent,
        settlementContract: "0xnotanaddress",
      },
    };
    const result = FirmQuoteSchema.safeParse(bad);
    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(ZodError);
  });

  it("valid FirmQuote parses without error", () => {
    const result = FirmQuoteSchema.safeParse(validFirmQuote);
    expect(result.success).toBe(true);
  });

  it("valid MM firm quote parses without error", () => {
    const result = MMFirmQuoteSchema.safeParse(validMMFirmQuote);
    expect(result.success).toBe(true);
  });
});

describe("validateAcceptedQuoteDeadline", () => {
  it("agent deadline > MM deadline → throws ZodError", () => {
    const laterDeadlineQuote: AcceptedQuote = {
      ...validAcceptedQuote,
      agentSignedIntent: {
        ...agentSignedIntent,
        intent: {
          ...agentIntent,
          deadline: mmIntent.deadline + 3600,
        },
      },
    };
    expect(() =>
      validateAcceptedQuoteDeadline(laterDeadlineQuote, validFirmQuote),
    ).toThrow(ZodError);
  });

  it("agent deadline === MM deadline → does not throw", () => {
    expect(() =>
      validateAcceptedQuoteDeadline(validAcceptedQuote, validFirmQuote),
    ).not.toThrow();
  });

  it("agent deadline < MM deadline → does not throw", () => {
    const earlierDeadlineQuote: AcceptedQuote = {
      ...validAcceptedQuote,
      agentSignedIntent: {
        ...agentSignedIntent,
        intent: {
          ...agentIntent,
          deadline: mmIntent.deadline - 60,
        },
      },
    };
    expect(() =>
      validateAcceptedQuoteDeadline(earlierDeadlineQuote, validFirmQuote),
    ).not.toThrow();
  });
});

describe("RFQStatus discriminated union", () => {
  it('state "settled" validates all required fields including receipt', () => {
    const settled = {
      state: "settled" as const,
      quoteId: QUOTE_ID,
      requestId: REQUEST_ID,
      firmQuote: validFirmQuote,
      txHash: TX_HASH,
      receipt: validReceipt,
      updatedAt: CREATED_AT + 60,
    };
    const result = RFQStatusSchema.safeParse(settled);
    expect(result.success).toBe(true);
  });

  it('state "failed" has failure field', () => {
    const failed = {
      state: "failed" as const,
      quoteId: QUOTE_ID,
      requestId: REQUEST_ID,
      failure: {
        code: "tx_reverted",
        message: "Transaction reverted",
        retryable: false,
      },
      updatedAt: CREATED_AT + 30,
    };
    const result = RFQStatusSchema.safeParse(failed);
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data;
      expect(data.state).toBe("failed");
      if (data.state === "failed") {
        expect(data.failure.code).toBe("tx_reverted");
        expect(data.failure.retryable).toBe(false);
      }
    }
  });

  it('state "failed" missing failure field → ZodError', () => {
    const bad = {
      state: "failed" as const,
      quoteId: QUOTE_ID,
      requestId: REQUEST_ID,
      updatedAt: CREATED_AT + 30,
    };
    const result = RFQStatusSchema.safeParse(bad);
    expect(result.success).toBe(false);
  });
});

describe("SettlementReceipt", () => {
  it("has no state or status field (success-only shape)", () => {
    const result = SettlementReceiptSchema.safeParse(validReceipt);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).not.toHaveProperty("state");
      expect(result.data).not.toHaveProperty("status");
    }
  });
});

describe("RFQErrorCode", () => {
  it("enum values are valid strings", () => {
    const validCodes = [
      "no_maker_available",
      "quote_expired",
      "policy_failed",
      "policy_violation",
      "rate_limited",
      "nonce_stale",
      "simulation_failed",
      "intent_mismatch",
      "tx_reverted",
    ];
    for (const code of validCodes) {
      const result = RFQErrorCodeSchema.safeParse(code);
      expect(result.success).toBe(true);
    }
  });

  it("invalid error code → ZodError", () => {
    const result = RFQErrorCodeSchema.safeParse("unknown_error");
    expect(result.success).toBe(false);
  });
});

describe("SignedIntentEnvelope", () => {
  it("valid envelope parses correctly", () => {
    const result = SignedIntentEnvelopeSchema.safeParse(agentSignedIntent);
    expect(result.success).toBe(true);
  });

  it("signature with wrong length → ZodError", () => {
    const bad = { ...agentSignedIntent, signature: "0x" + "aa".repeat(64) };
    const result = SignedIntentEnvelopeSchema.safeParse(bad);
    expect(result.success).toBe(false);
  });
});

// ===========================================================================
// Marketplace schema tests
// ===========================================================================

const LISTING_OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const THREAD_INITIATOR = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = 1710000000;

const validListing = {
  id: "listing-1",
  ownerAddress: LISTING_OWNER,
  agentAddress: null,
  direction: "sell" as const,
  sellToken: USDC,
  buyToken: DAI,
  sizeMin: "100",
  sizeMax: "10000",
  remainingQuantity: "5000",
  priceMode: { type: "negotiable" as const },
  note: null,
  visibilityScope: "public" as const,
  allowedCounterparties: null,
  settlementChain: "base",
  maxDeadlineSeconds: 600,
  status: "active" as const,
  expiresAt: NOW + 86400,
  createdAt: NOW,
  updatedAt: NOW,
};

describe("MarketplacePriceMode", () => {
  it("negotiable variant parses", () => {
    expect(MarketplacePriceModeSchema.safeParse({ type: "negotiable" }).success).toBe(true);
  });

  it("fixed_ratio variant parses", () => {
    expect(MarketplacePriceModeSchema.safeParse({ type: "fixed_ratio", ratio: "1.05" }).success).toBe(true);
  });

  it("reference_bounded variant parses", () => {
    expect(MarketplacePriceModeSchema.safeParse({ type: "reference_bounded", min: "0.95", max: "1.05" }).success).toBe(true);
  });

  it("reference_plus_spread variant parses", () => {
    expect(MarketplacePriceModeSchema.safeParse({ type: "reference_plus_spread", reference: "chainlink", spreadBps: 50 }).success).toBe(true);
  });

  it("unknown variant fails", () => {
    expect(MarketplacePriceModeSchema.safeParse({ type: "oracle" }).success).toBe(false);
  });

  it("fixed_ratio missing ratio fails", () => {
    expect(MarketplacePriceModeSchema.safeParse({ type: "fixed_ratio" }).success).toBe(false);
  });
});

describe("MarketplaceListing", () => {
  it("valid listing parses", () => {
    expect(MarketplaceListingSchema.safeParse(validListing).success).toBe(true);
  });

  it("invalid address fails", () => {
    const bad = { ...validListing, ownerAddress: "not-an-address" };
    expect(MarketplaceListingSchema.safeParse(bad).success).toBe(false);
  });

  it("invalid status fails", () => {
    const bad = { ...validListing, status: "unknown_state" };
    expect(MarketplaceListingSchema.safeParse(bad).success).toBe(false);
  });
});

describe("CreateListingRequest", () => {
  const validCreate = {
    ownerAddress: LISTING_OWNER,
    direction: "sell" as const,
    sellToken: USDC,
    buyToken: DAI,
    sizeMin: "100",
    sizeMax: "10000",
    priceMode: { type: "negotiable" as const },
    visibilityScope: "public" as const,
    maxDeadlineSeconds: 600,
    expiresAt: NOW + 86400,
  };

  it("valid create request parses", () => {
    expect(CreateListingRequestSchema.safeParse(validCreate).success).toBe(true);
  });

  it("with optional fields parses", () => {
    const withOptionals = {
      ...validCreate,
      note: "USDC/DAI at market",
      allowedCounterparties: [THREAD_INITIATOR],
      settlementChain: "base",
    };
    expect(CreateListingRequestSchema.safeParse(withOptionals).success).toBe(true);
  });

  it("maxDeadlineSeconds > 86400 fails", () => {
    const bad = { ...validCreate, maxDeadlineSeconds: 86401 };
    expect(CreateListingRequestSchema.safeParse(bad).success).toBe(false);
  });

  it("missing required field fails", () => {
    const { sellToken: _, ...noSellToken } = validCreate;
    expect(CreateListingRequestSchema.safeParse(noSellToken).success).toBe(false);
  });
});

describe("UpdateListingRequest", () => {
  it("empty update is valid (no-op)", () => {
    expect(UpdateListingRequestSchema.safeParse({}).success).toBe(true);
  });

  it("status update to cancelled is valid", () => {
    expect(UpdateListingRequestSchema.safeParse({ status: "cancelled" }).success).toBe(true);
  });

  it("status update to filled is invalid (not a user action)", () => {
    expect(UpdateListingRequestSchema.safeParse({ status: "filled" }).success).toBe(false);
  });
});

describe("OpenThreadRequest", () => {
  it("valid open thread parses", () => {
    const valid = {
      listingId: "listing-1",
      initiatorAddress: THREAD_INITIATOR,
      expiresAt: NOW + 3600,
    };
    expect(OpenThreadRequestSchema.safeParse(valid).success).toBe(true);
  });

  it("with optional message parses", () => {
    const valid = {
      listingId: "listing-1",
      initiatorAddress: THREAD_INITIATOR,
      message: "Interested in 500 USDC",
      expiresAt: NOW + 3600,
    };
    expect(OpenThreadRequestSchema.safeParse(valid).success).toBe(true);
  });
});

describe("IssueOfferRequest", () => {
  const validOffer = {
    fromAddress: THREAD_INITIATOR,
    sellToken: DAI,
    buyToken: USDC,
    sellAmount: "1000000000000000000",
    minBuyAmount: "1000000",
    deadline: NOW + 300,
    expiresAt: NOW + 300,
  };

  it("valid offer parses", () => {
    expect(IssueOfferRequestSchema.safeParse(validOffer).success).toBe(true);
  });

  it("non-decimal sellAmount fails", () => {
    const bad = { ...validOffer, sellAmount: "1.5" };
    expect(IssueOfferRequestSchema.safeParse(bad).success).toBe(false);
  });
});

describe("SignHandoffRequest", () => {
  it("valid sign request parses", () => {
    const valid = {
      side: "A" as const,
      signedIntent: agentSignedIntent,
    };
    expect(SignHandoffRequestSchema.safeParse(valid).success).toBe(true);
  });

  it("invalid side fails", () => {
    const bad = { side: "C", signedIntent: agentSignedIntent };
    expect(SignHandoffRequestSchema.safeParse(bad).success).toBe(false);
  });
});

describe("MarketplaceReputation", () => {
  const validReputation = {
    address: LISTING_OWNER,
    settledTrades: 15,
    attemptedSettlements: 18,
    settlementSuccessRate: 0.833,
    cancellationRate: 0.05,
    responseRate: 0.95,
    medianFirstResponseMs: 2500,
    lastActiveAt: NOW,
    settledVolumeUsd: "125000",
    typicalSizeBand: { min: "100", max: "5000" },
    activePairs: ["USDC/DAI", "WETH/USDC"],
    memberSince: NOW - 86400 * 30,
    updatedAt: NOW,
  };

  it("valid reputation parses", () => {
    expect(MarketplaceReputationSchema.safeParse(validReputation).success).toBe(true);
  });

  it("nullable fields accept null", () => {
    const withNulls = {
      ...validReputation,
      medianFirstResponseMs: null,
      lastActiveAt: null,
      typicalSizeBand: null,
      memberSince: null,
    };
    expect(MarketplaceReputationSchema.safeParse(withNulls).success).toBe(true);
  });

  it("success rate > 1 fails", () => {
    const bad = { ...validReputation, settlementSuccessRate: 1.5 };
    expect(MarketplaceReputationSchema.safeParse(bad).success).toBe(false);
  });
});

describe("MarketplacePresence", () => {
  it("valid presence parses", () => {
    expect(MarketplacePresenceSchema.safeParse({ address: LISTING_OWNER, status: "online" }).success).toBe(true);
  });

  it("invalid status fails", () => {
    expect(MarketplacePresenceSchema.safeParse({ address: LISTING_OWNER, status: "away" }).success).toBe(false);
  });
});

describe("ListingSearchQuery", () => {
  it("empty query is valid", () => {
    expect(ListingSearchQuerySchema.safeParse({}).success).toBe(true);
  });

  it("query with filters parses", () => {
    const query = {
      direction: "sell",
      sellToken: USDC,
      buyToken: DAI,
      status: "active",
      limit: 20,
      offset: 0,
    };
    expect(ListingSearchQuerySchema.safeParse(query).success).toBe(true);
  });

  it("status array parses", () => {
    const query = { status: ["active", "paused"] };
    expect(ListingSearchQuerySchema.safeParse(query).success).toBe(true);
  });

  it("limit > 100 fails", () => {
    expect(ListingSearchQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});

describe("marketplace state enums", () => {
  it("listing states are exhaustive", () => {
    for (const s of ["active", "paused", "filled", "expired", "cancelled"]) {
      expect(MarketplaceListingStateSchema.safeParse(s).success).toBe(true);
    }
    expect(MarketplaceListingStateSchema.safeParse("deleted").success).toBe(false);
  });

  it("thread states are exhaustive", () => {
    for (const s of ["open", "quoted", "accepted", "settling", "settled", "expired", "rejected", "closed_lost"]) {
      expect(MarketplaceThreadStateSchema.safeParse(s).success).toBe(true);
    }
  });

  it("handoff states are exhaustive", () => {
    for (const s of ["awaiting_signatures", "awaiting_counterparty", "ready", "simulating", "submitting", "settled", "failed"]) {
      expect(MarketplaceHandoffStateSchema.safeParse(s).success).toBe(true);
    }
  });
});
