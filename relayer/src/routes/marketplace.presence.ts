import type { Context } from "hono";
import { z } from "zod";

import { HeartbeatRequestSchema, type MarketplacePresence } from "../../../api/src/schemas.js";
import type { RelayerContext } from "../context.js";
import { getMarketplacePresenceStatus, upsertMarketplaceHeartbeat } from "../db/repository.js";
import { parseJsonBody } from "./helpers.js";

const AddressParam = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

const BatchPresenceQuerySchema = z.object({
  addresses: z.string().transform((s) => s.split(",").map((a) => a.trim())),
});

// ---------------------------------------------------------------------------
// GET /marketplace/presence/:address
// ---------------------------------------------------------------------------

export function createPresenceHandler(context: RelayerContext) {
  return async (c: Context) => {
    const address = c.req.param("address");
    if (!address || !AddressParam.safeParse(address).success) {
      return c.json({ error: "Invalid address" }, 400);
    }

    const status = getMarketplacePresenceStatus(context.db, address, context.now());
    return c.json({ address: address.toLowerCase(), status } satisfies MarketplacePresence);
  };
}

// ---------------------------------------------------------------------------
// GET /marketplace/presence?addresses=0x...,0x...
// ---------------------------------------------------------------------------

export function createPresenceBatchHandler(context: RelayerContext) {
  return async (c: Context) => {
    const parsed = BatchPresenceQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "Provide ?addresses=0x...,0x..." }, 400);
    }

    const addresses = parsed.data.addresses;
    if (addresses.length > 50) {
      return c.json({ error: "Max 50 addresses per batch" }, 400);
    }
    for (const addr of addresses) {
      if (!AddressParam.safeParse(addr).success) {
        return c.json({ error: `Invalid address: ${addr}` }, 400);
      }
    }

    const now = context.now();
    const results: MarketplacePresence[] = addresses.map((addr) => ({
      address: addr.toLowerCase(),
      status: getMarketplacePresenceStatus(context.db, addr, now),
    }));

    return c.json({ presence: results });
  };
}

// ---------------------------------------------------------------------------
// POST /marketplace/heartbeat
// ---------------------------------------------------------------------------

export function createHeartbeatHandler(context: RelayerContext) {
  return async (c: Context) => {
    const body = await c.req.json().catch(() => null);
    const parsed = parseJsonBody(body, HeartbeatRequestSchema);
    if (!parsed.success) {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const now = context.now();
    upsertMarketplaceHeartbeat(context.db, parsed.data.address, now);
    const status = getMarketplacePresenceStatus(context.db, parsed.data.address, now);

    return c.json({
      address: parsed.data.address.toLowerCase(),
      status,
    } satisfies MarketplacePresence);
  };
}
