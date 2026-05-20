import type { RFQFailure, RFQStatus, SettlementReceipt } from "../../../api/src/schemas.js";
import { RFQFailureSchema } from "../../../api/src/schemas.js";

import type { QuoteBundle } from "../db/repository.js";
import { buildFirmQuote, parseSettlementReceipt } from "../db/repository.js";
import { type InternalState, toPublicState } from "./transitions.js";

export function buildRFQStatus(bundle: QuoteBundle): RFQStatus {
  const internalState = bundle.request.state as InternalState;

  // Pre-quote: return pending_quote without a firmQuote
  if (internalState === "requested") {
    return {
      quoteId: bundle.request.quoteId!,
      requestId: bundle.request.requestId,
      state: "pending_quote",
      updatedAt: bundle.request.receivedAt,
    };
  }

  // Pre-quote expiry or failure: firmQuote is null but state is terminal
  if (!bundle.firmQuote) {
    if (internalState === "expired") {
      return {
        quoteId: bundle.request.quoteId!,
        requestId: bundle.request.requestId,
        state: "expired",
        updatedAt: bundle.request.expiresAt,
      };
    }
    throw new Error(`Expected firmQuote for state ${internalState}`);
  }

  const publicState = toPublicState(internalState, Boolean(bundle.latestTxAttempt?.txHash));
  const firmQuote = buildFirmQuote(bundle.firmQuote, bundle.request);
  const base = {
    quoteId: bundle.firmQuote.quoteId,
    requestId: bundle.request.requestId,
    updatedAt: resolveUpdatedAt(bundle),
  };

  switch (publicState) {
    case "quoted":
      return {
        ...base,
        state: "quoted",
        firmQuote,
      };
    case "accepted":
      return {
        ...base,
        state: "accepted",
        firmQuote,
      };
    case "submitted":
      return {
        ...base,
        state: "submitted",
        firmQuote,
        txHash: bundle.latestTxAttempt!.txHash as `0x${string}`,
      };
    case "settled": {
      const receipt = parseSettlementReceipt(bundle.latestTxAttempt!.receiptJson!);
      return {
        ...base,
        state: "settled",
        firmQuote,
        txHash: bundle.latestTxAttempt!.txHash as `0x${string}`,
        receipt,
      };
    }
    case "failed": {
      const failure = resolveFailure(bundle);
      const receiptMeta = parseReceiptMeta(bundle.latestTxAttempt?.receiptJson ?? null);
      return {
        ...base,
        state: "failed",
        txHash: bundle.latestTxAttempt?.txHash as `0x${string}` | undefined,
        blockNumber: receiptMeta?.blockNumber,
        gasUsed: receiptMeta?.gasUsed,
        failure,
      };
    }
    case "expired":
      return {
        ...base,
        state: "expired",
      };
    case "pending_quote":
      // Unreachable: pre-quote bundles return early before the switch
      throw new Error("pending_quote state reached post-quote switch — should have returned early");
  }
}

function resolveUpdatedAt(bundle: QuoteBundle): number {
  // firmQuote is non-null for all post-quote states; null only for "requested"
  const fq = bundle.firmQuote;
  switch (bundle.request.state) {
    case "quoted":
      return fq!.receivedAt;
    case "accepted":
    case "simulating":
    case "queued":
    case "submitting":
      return bundle.acceptedQuote?.acceptedAt ?? fq!.receivedAt;
    case "submitted":
      return bundle.latestTxAttempt?.submittedAt ?? bundle.acceptedQuote?.acceptedAt ?? fq!.receivedAt;
    case "settled": {
      const receipt = bundle.latestTxAttempt?.receiptJson
        ? parseSettlementReceipt(bundle.latestTxAttempt.receiptJson)
        : null;
      return receipt?.settledAt ?? bundle.latestTxAttempt?.submittedAt ?? fq!.receivedAt;
    }
    case "failed":
      return bundle.latestFailure?.occurredAt ?? bundle.latestTxAttempt?.submittedAt ?? fq!.receivedAt;
    case "expired":
      return bundle.request.expiresAt;
    case "requested":
      return bundle.request.receivedAt;
    default:
      return bundle.request.receivedAt;
  }
}

function resolveFailure(bundle: QuoteBundle): RFQFailure {
  if (bundle.latestFailure) {
    return RFQFailureSchema.parse({
      code: bundle.latestFailure.reason,
      message: bundle.latestFailure.detail ?? defaultFailureMessage(bundle.latestFailure.reason),
      retryable: bundle.latestFailure.retryable,
    });
  }

  return {
    code: "simulation_failed",
    message: "RFQ failed",
    retryable: false,
  };
}

function defaultFailureMessage(code: string): string {
  switch (code) {
    case "tx_reverted":
      return "Transaction reverted on-chain";
    case "no_maker_available":
      return "No maker available";
    case "quote_expired":
      return "Quote expired";
    case "policy_failed":
      return "Policy check failed";
    case "policy_violation":
      return "Policy violation";
    case "rate_limited":
      return "Rate limited";
    case "nonce_stale":
      return "Nonce is stale";
    case "intent_mismatch":
      return "Intent mismatch";
    case "simulation_failed":
    default:
      return "Simulation failed";
  }
}

function parseReceiptMeta(
  json: string | null,
): { blockNumber?: number; gasUsed?: string } | null {
  if (!json) {
    return null;
  }

  try {
    const parsed = JSON.parse(json) as SettlementReceipt | { blockNumber?: number; gasUsed?: string };
    return {
      blockNumber: typeof parsed.blockNumber === "number" ? parsed.blockNumber : undefined,
      gasUsed:
        typeof (parsed as { gasUsed?: string }).gasUsed === "string"
          ? (parsed as { gasUsed?: string }).gasUsed
          : undefined,
    };
  } catch {
    return null;
  }
}
