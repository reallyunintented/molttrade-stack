import type { Address } from "viem";

import type { MinimalPublicClient } from "./chain/reads.js";
import { readSettlementNonce } from "./chain/reads.js";

export class IntentNonceAllocator {
  constructor(
    private readonly publicClient: MinimalPublicClient,
    private readonly settlementContract: Address,
    private readonly owner: Address,
  ) {}

  async allocate(): Promise<bigint> {
    return readSettlementNonce(this.publicClient, this.settlementContract, this.owner);
  }

  // sync() and reset() kept as no-ops so existing call sites compile without changes.
  sync(_chainNonce: bigint): void {}
  reset(): void {}
}
