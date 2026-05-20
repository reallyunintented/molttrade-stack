import { describe, expect, it } from "vitest";

import type { MinimalPublicClient } from "../../src/chain/reads.js";
import { MakerBusyError, QuoteReservationManager } from "../../src/maker/nonce.js";
import { IntentNonceAllocator } from "../../src/nonce.js";

const CONTRACT = "0x1000000000000000000000000000000000000001" as `0x${string}`;
const OWNER = "0x2000000000000000000000000000000000000002" as `0x${string}`;

const FUTURE = Math.floor(Date.now() / 1000) + 3600;
const PAST = Math.floor(Date.now() / 1000) - 100;

function makeClient(nonce: bigint): { client: MinimalPublicClient; reads: bigint[] } {
  let current = nonce;
  const reads: bigint[] = [];
  return {
    client: { readContract: async () => { reads.push(current); return current; } },
    reads,
    set chainNonce(v: bigint) { current = v; },
  } as { client: MinimalPublicClient; reads: bigint[]; chainNonce: bigint };
}

describe("IntentNonceAllocator", () => {
  it("reads from chain on every allocate", async () => {
    let chainNonce = 5n;
    let reads = 0;
    const client: MinimalPublicClient = {
      readContract: async () => { reads++; return chainNonce; },
    };
    const allocator = new IntentNonceAllocator(client, CONTRACT, OWNER);

    expect(await allocator.allocate()).toBe(5n);
    expect(reads).toBe(1);

    chainNonce = 9n; // e.g., cancelNonce called out-of-band
    expect(await allocator.allocate()).toBe(9n);
    expect(reads).toBe(2);
  });

  it("sync and reset are no-ops but do not throw", () => {
    const client: MinimalPublicClient = { readContract: async () => 0n };
    const allocator = new IntentNonceAllocator(client, CONTRACT, OWNER);
    expect(() => allocator.sync(5n)).not.toThrow();
    expect(() => allocator.reset()).not.toThrow();
  });
});

describe("QuoteReservationManager", () => {
  it("reserve() reads chain nonce and returns it", async () => {
    const { client, reads } = makeClient(3n);
    const manager = new QuoteReservationManager(client, CONTRACT, OWNER);

    const reservation = await manager.reserve(FUTURE);

    expect(reservation.nonce).toBe(3n);
    expect(reservation.deadline).toBe(FUTURE);
    expect(reads).toHaveLength(1);
  });

  it("reserve() throws MakerBusyError if a reservation is already live", async () => {
    const { client } = makeClient(3n);
    const manager = new QuoteReservationManager(client, CONTRACT, OWNER);

    await manager.reserve(FUTURE);

    await expect(manager.reserve(FUTURE)).rejects.toBeInstanceOf(MakerBusyError);
  });

  it("reserve() throws MakerBusyError if an active quote is live", async () => {
    const { client } = makeClient(3n);
    const manager = new QuoteReservationManager(client, CONTRACT, OWNER);

    const reservation = await manager.reserve(FUTURE);
    manager.commit(reservation);

    await expect(manager.reserve(FUTURE)).rejects.toBeInstanceOf(MakerBusyError);
  });

  it("reserve() clears an expired state and allows a new reservation", async () => {
    let reads = 0;
    const client: MinimalPublicClient = {
      readContract: async () => { reads++; return BigInt(reads) + 4n; },
    };
    const manager = new QuoteReservationManager(client, CONTRACT, OWNER);

    const first = await manager.reserve(PAST);
    manager.commit(first); // active, but deadline already past

    // Second reserve should expire the active state and succeed.
    const second = await manager.reserve(FUTURE);
    expect(second.nonce).toBe(6n); // second chain read
    expect(reads).toBe(2);
  });

  it("reserve() clears active state when on-chain nonce advances past the reserved nonce", async () => {
    const mock = makeClient(3n) as ReturnType<typeof makeClient> & { chainNonce: bigint };
    const manager = new QuoteReservationManager(mock.client, CONTRACT, OWNER);

    const reservation = await manager.reserve(FUTURE);
    manager.commit(reservation); // active, nonce = 3n

    // Simulate the trade settling on-chain.
    mock.chainNonce = 4n;

    const second = await manager.reserve(FUTURE);
    expect(second.nonce).toBe(4n); // uses the nonce read during the busy-check
  });

  it("reserve() still throws MakerBusyError when active and on-chain nonce has not advanced", async () => {
    const { client } = makeClient(3n); // chain stays at 3n
    const manager = new QuoteReservationManager(client, CONTRACT, OWNER);

    const reservation = await manager.reserve(FUTURE);
    manager.commit(reservation);

    await expect(manager.reserve(FUTURE)).rejects.toBeInstanceOf(MakerBusyError);
  });

  it("cancel() releases the reservation so the next reserve succeeds", async () => {
    const { client } = makeClient(3n);
    const manager = new QuoteReservationManager(client, CONTRACT, OWNER);

    const reservation = await manager.reserve(FUTURE);
    manager.cancel(reservation);

    // Should not throw.
    const second = await manager.reserve(FUTURE);
    expect(second.nonce).toBe(3n); // chain re-read after cancel returns same nonce (not settled)
  });

  it("cancel() reuses the same chain nonce on next reserve when chain did not advance", async () => {
    let reads = 0;
    const client: MinimalPublicClient = {
      readContract: async () => { reads++; return 5n; }, // chain never advances
    };
    const manager = new QuoteReservationManager(client, CONTRACT, OWNER);

    const first = await manager.reserve(FUTURE);
    expect(first.nonce).toBe(5n);
    manager.cancel(first);

    const second = await manager.reserve(FUTURE);
    expect(second.nonce).toBe(5n); // same nonce recycled
    expect(reads).toBe(2);
  });
});
