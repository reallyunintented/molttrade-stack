import type { PersistentWorkerState } from "./state.js";

export interface OutboxNetworkClient {
  post(path: string, body: unknown): Promise<void>;
  put(path: string, body: unknown): Promise<void>;
}

export async function flushPendingDispatches(
  state: PersistentWorkerState,
  network: OutboxNetworkClient,
  onFlushed: (tradeRequestId: string) => Promise<void>,
): Promise<void> {
  for (const pending of Object.values(state.pendingDispatches)) {
    await network.post(`/runtime/trade-requests/${pending.tradeRequestId}/dispatch`, {
      relayerRequestId: pending.relayerRequestId,
      quote: pending.quote,
    });
    await onFlushed(pending.tradeRequestId);
  }
}

export async function flushPendingQuoteStatuses(
  state: PersistentWorkerState,
  network: OutboxNetworkClient,
  onFlushed: (quoteId: string) => Promise<void>,
): Promise<void> {
  for (const pending of Object.values(state.pendingQuoteStatuses)) {
    await network.put(`/runtime/trade-quotes/${pending.quoteId}/status`, {
      rfqStatus: pending.rfqStatus,
    });
    await onFlushed(pending.quoteId);
  }
}
