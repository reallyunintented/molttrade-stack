import type { Context } from "hono";

import type { RelayerContext } from "../context.js";
import {
  getQuoteBundleByQuoteId,
  releasePairLock,
  releasePairLockForQuoteId,
  transitionRequestState,
} from "../db/repository.js";
import { buildRFQStatus } from "../state/status.js";
import { isUuid, jsonFailure } from "./helpers.js";

export function createRFQStatusHandler(context: RelayerContext) {
  return async (c: Context) => {
    const quoteId = c.req.param("quoteId");
    if (!quoteId || !isUuid(quoteId)) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid quoteId path parameter", false);
    }

    let bundle = getQuoteBundleByQuoteId(context.db, quoteId);
    if (!bundle) {
      return jsonFailure(c, 404, "intent_mismatch", "Quote not found", false);
    }

    if (
      (bundle.request.state === "quoted" || bundle.request.state === "requested") &&
      bundle.request.expiresAt <= context.now()
    ) {
      const prevState = bundle.request.state;
      transitionRequestState(context.db, bundle.request, "expired");
      if (prevState === "requested" && bundle.request.targetPeer) {
        // Pre-quote expiry: firm quote never exists, release lock directly.
        releasePairLock(context.db, bundle.request.agentOwner, bundle.request.targetPeer);
      } else if (prevState === "quoted") {
        // Post-quote expiry: firm quote exists, release lock via quoteId lookup.
        releasePairLockForQuoteId(context.db, quoteId);
      }
      bundle = getQuoteBundleByQuoteId(context.db, quoteId)!;
    }

    return c.json(buildRFQStatus(bundle), 200);
  };
}
