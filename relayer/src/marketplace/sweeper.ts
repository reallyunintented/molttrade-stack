import type { RelayerContext } from "../context.js";
import {
  expireStaleMarketplaceListings,
  expireStaleMarketplaceOffers,
  expireStaleMarketplaceThreads,
  queryStaleTakeHandoffs,
  restoreListingQuantity,
  updateMarketplaceHandoffStatus,
  updateMarketplaceThreadStatus,
} from "../db/repository.js";

const SWEEP_INTERVAL_MS = 30_000; // 30 seconds

export function startMarketplaceSweeper(context: RelayerContext): NodeJS.Timeout {
  const timer = setInterval(() => {
    try {
      runSweep(context);
    } catch (error) {
      console.error("[marketplace-sweeper] sweep failed", error);
    }
  }, SWEEP_INTERVAL_MS);

  // Run once immediately on startup
  try {
    runSweep(context);
  } catch {
    // Non-fatal on startup
  }

  return timer;
}

function runSweep(context: RelayerContext): void {
  const now = context.now();

  // Close take-threads whose handoff is stuck in a pre-submission state past deadline.
  // Must run BEFORE expireStaleMarketplaceThreads so the thread is still in a non-terminal
  // state when we process it (we transition it to closed_lost and restore quantity).
  const stale = queryStaleTakeHandoffs(context.db, now);
  for (const { thread, handoff } of stale) {
    try {
      updateMarketplaceHandoffStatus(context.db, handoff.id, "failed");
      if (thread.listingId && handoff.intentBJson) {
        const intentB = JSON.parse(handoff.intentBJson) as { intent: { minBuyAmount: string } };
        restoreListingQuantity(context.db, thread.listingId, intentB.intent.minBuyAmount, now);
      }
      updateMarketplaceThreadStatus(context.db, thread.id, "closed_lost");
    } catch {
      // Non-fatal: concurrent state changes may have already handled this thread
    }
  }

  const expiredListings = expireStaleMarketplaceListings(context.db, now);
  const expiredThreads = expireStaleMarketplaceThreads(context.db, now);
  const expiredOffers = expireStaleMarketplaceOffers(context.db, now);

  const total = expiredListings.length + expiredThreads.length + expiredOffers.length + stale.length;
  if (total > 0) {
    console.info(
      `[marketplace-sweeper] expired ${expiredListings.length} listings, ${expiredThreads.length} threads, ${expiredOffers.length} offers, swept ${stale.length} stale take-handoffs`,
    );
  }
}
