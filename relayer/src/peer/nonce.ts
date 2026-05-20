import type { Address } from "viem";

import { readSettlementNonce } from "../chain/reads.js";

export class IntentNonceAllocator {
  constructor(
    private readonly publicClient: { readContract(args: unknown): Promise<unknown> },
    private readonly settlementContract: Address,
    private readonly owner: Address,
  ) {}

  async allocate(): Promise<bigint> {
    return readSettlementNonce(this.publicClient, this.settlementContract, this.owner);
  }

  // sync() kept as no-op so existing call sites compile without changes.
  sync(_chainNonce: bigint): void {}
}
