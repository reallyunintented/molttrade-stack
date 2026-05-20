import type Database from "better-sqlite3";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { Address, Hex } from "viem";

import type { Config } from "./config.js";
import type * as schema from "./db/schema.js";

export interface PublicClientLike {
  readContract(args: unknown): Promise<unknown>;
  simulateContract(args: unknown): Promise<unknown>;
  estimateMaxPriorityFeePerGas(): Promise<bigint>;
  getBlock(args?: unknown): Promise<{ baseFeePerGas?: bigint | null }>;
  getTransactionCount(args: unknown): Promise<number>;
  estimateContractGas(args: unknown): Promise<bigint>;
  sendRawTransaction(args: { serializedTransaction: Hex }): Promise<Hex>;
  getTransactionReceipt(args: { hash: Hex }): Promise<
    | {
        transactionHash: Hex;
        blockNumber: bigint;
        gasUsed: bigint;
        logs: Array<{
          data: Hex;
          topics: readonly Hex[];
          logIndex: number;
          address: Address;
        }>;
        status: "success" | "reverted";
      }
    | null
  >;
  getBlockNumber(): Promise<bigint>;
}

export interface WalletClientLike {
  account?: { address: Address };
  signTransaction(args: unknown): Promise<Hex>;
}

export interface RelayerContext {
  config: Config;
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
  publicClient: PublicClientLike;
  walletClient: WalletClientLike;
  now: () => number;
  activeWatchers: Set<string>;
  shutdownRequested?: boolean;
  submitWorker?: {
    started: boolean;
    stopped: boolean;
    workerId: string;
    leaseExpiresAt: number;
    lastLeaseRenewedAt: number;
  };
  runWatcher?: (jobId: string) => void;
}
