import type { Context } from "hono";

import type { MMPendingRFQ } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import { findPendingRFQs } from "../db/repository.js";
import { isAddressLike, sameAddress } from "../utils.js";
import { jsonFailure } from "./helpers.js";

export function createGetPendingRFQsHandler(context: RelayerContext) {
  return (c: Context) => {
    const makerOwnerParam = c.req.query("makerOwner");
    if (!makerOwnerParam) {
      return jsonFailure(c, 400, "intent_mismatch", "makerOwner query parameter is required", false);
    }
    if (!isAddressLike(makerOwnerParam)) {
      return jsonFailure(c, 400, "intent_mismatch", "Invalid makerOwner address", false);
    }

    const now = context.now();
    const rows = findPendingRFQs(context.db, now);
    const pendingRfqs: MMPendingRFQ[] = rows
      .filter((row) => row.targetPeer != null && sameAddress(row.targetPeer, makerOwnerParam))
      .map((row) => ({
        quoteId: row.quoteId!,
        requestId: row.requestId,
        chainId: row.chainId,
        settlementContract: row.settlementContract,
        agentOwner: row.agentOwner,
        sellToken: row.sellToken,
        sellAmount: row.sellAmount,
        buyToken: row.buyToken,
        minBuyAmount: row.minBuyAmount,
        expiresAt: row.expiresAt,
        receivedAt: row.receivedAt,
      }));

    return c.json({ pendingRfqs });
  };
}
