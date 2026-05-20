import { createHash, randomUUID } from "node:crypto";

import type { RFQRequest } from "../../api/src/schemas.js";

export function normalizeAddress(address: string): string {
  return address.toLowerCase();
}

export function isAddressLike(address: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(address);
}

export function sameAddress(left: string, right: string): boolean {
  return normalizeAddress(left) === normalizeAddress(right);
}

export function asBigInt(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value;
  return BigInt(value);
}

export function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function uuid(): string {
  return randomUUID();
}

export function semanticRFQReplayMatches(
  stored: Pick<
    RFQRequest,
    | "requestId"
    | "chainId"
    | "settlementContract"
    | "agentOwner"
    | "sellToken"
    | "buyToken"
    | "sellAmount"
    | "minBuyAmount"
    | "createdAt"
    | "expiresAt"
  >,
  incoming: Pick<
    RFQRequest,
    | "requestId"
    | "chainId"
    | "settlementContract"
    | "agentOwner"
    | "sellToken"
    | "buyToken"
    | "sellAmount"
    | "minBuyAmount"
    | "createdAt"
    | "expiresAt"
  >,
): boolean {
  return (
    stored.requestId === incoming.requestId &&
    stored.chainId === incoming.chainId &&
    sameAddress(stored.settlementContract, incoming.settlementContract) &&
    sameAddress(stored.agentOwner, incoming.agentOwner) &&
    sameAddress(stored.sellToken, incoming.sellToken) &&
    sameAddress(stored.buyToken, incoming.buyToken) &&
    stored.sellAmount === incoming.sellAmount &&
    stored.minBuyAmount === incoming.minBuyAmount &&
    stored.createdAt === incoming.createdAt &&
    stored.expiresAt === incoming.expiresAt
  );
}

export function sha256Hex(value: string): string {
  return `0x${createHash("sha256").update(value).digest("hex")}`;
}

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}
