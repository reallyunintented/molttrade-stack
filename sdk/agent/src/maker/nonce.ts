import type { Address } from "viem";

import type { MinimalPublicClient } from "../chain/reads.js";
import { readSettlementNonce } from "../chain/reads.js";

export interface Reservation {
  nonce: bigint;
  deadline: number;
}

export class MakerBusyError extends Error {
  readonly retryable = true;
  constructor() {
    super("Maker already has a live quote outstanding");
    this.name = "MakerBusyError";
  }
}

type ManagerState =
  | { status: "none" }
  | { status: "reserved" | "active"; nonce: bigint; deadline: number };

/**
 * Quote reservation manager for long-running maker processes.
 *
 * Enforces the v1 rule: at most one live quote per maker owner at a time.
 * The settlement nonce is global per owner — multiple simultaneous live quotes
 * produce doomed intents that cannot all settle.
 *
 * Usage:
 *   const reservation = await manager.reserve(deadline); // throws MakerBusyError if live
 *   try {
 *     // build and sign the quote using reservation.nonce
 *     manager.commit(reservation);
 *   } catch {
 *     manager.cancel(reservation);
 *     throw;
 *   }
 */
export class QuoteReservationManager {
  private state: ManagerState = { status: "none" };

  constructor(
    private readonly publicClient: MinimalPublicClient,
    private readonly settlementContract: Address,
    private readonly owner: Address,
  ) {}

  async reserve(deadline: number): Promise<Reservation> {
    const now = Math.floor(Date.now() / 1000);

    // Expire stale reservation or active quote.
    if (this.state.status !== "none" && this.state.deadline < now) {
      this.state = { status: "none" };
    }

    if (this.state.status !== "none") {
      // Check whether the settlement nonce advanced past the reserved nonce
      // (i.e. the trade settled on-chain), which frees the maker for a new quote.
      const onChainNonce = await readSettlementNonce(
        this.publicClient,
        this.settlementContract,
        this.owner,
      );
      if (onChainNonce <= this.state.nonce) {
        throw new MakerBusyError();
      }
      // Settlement confirmed — use the already-fetched nonce for the new reservation.
      this.state = { status: "reserved", nonce: onChainNonce, deadline };
      return { nonce: onChainNonce, deadline };
    }

    const nonce = await readSettlementNonce(
      this.publicClient,
      this.settlementContract,
      this.owner,
    );

    this.state = { status: "reserved", nonce, deadline };
    return { nonce, deadline };
  }

  commit(reservation: Reservation): void {
    if (this.state.status === "reserved" && this.state.nonce === reservation.nonce) {
      this.state = { status: "active", nonce: reservation.nonce, deadline: reservation.deadline };
    }
  }

  cancel(reservation: Reservation): void {
    if (this.state.status === "reserved" && this.state.nonce === reservation.nonce) {
      this.state = { status: "none" };
    }
  }
}
