import type { Address, Hex } from "viem";

import type { TxAttemptRow, FailureRow } from "../db/repository.js";

export type SettlementSource =
  | { kind: "rfq"; quoteId: string }
  | { kind: "marketplace"; handoffId: string };

export interface SettlementIntentPair {
  settlementContract: Address;
  intentA: {
    owner: Address;
    sellToken: Address;
    sellAmount: bigint;
    buyToken: Address;
    minBuyAmount: bigint;
    counterparty: Address;
    nonce: bigint;
    deadline: bigint;
    policyNonce: bigint;
    feeBps: bigint;
    feeRecipient: Address;
  };
  sigA: Hex;
  intentB: SettlementIntentPair["intentA"];
  sigB: Hex;
}

export interface SettlementJobBundle {
  source: SettlementSource;
  jobId: string;
  intents: SettlementIntentPair;
  ownerA: Address;
  ownerB: Address;
  latestTxAttempt: TxAttemptRow | null;
  latestFailure: FailureRow | null;
}
