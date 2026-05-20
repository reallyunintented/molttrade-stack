import { Hono } from "hono";
import { cors } from "hono/cors";

import type { RelayerContext } from "./context.js";
import { bearerAuth } from "./middleware/auth.js";
import { createBookHandler } from "./routes/marketplace.book.js";
import { createCreateHandoffHandler, createSignHandoffHandler, createHandoffStatusHandler } from "./routes/marketplace.handoffs.js";
import { createListingSearchHandler, createListingDetailHandler } from "./routes/marketplace.listings.js";
import { createCreateListingHandler, createUpdateListingHandler } from "./routes/marketplace.listings.write.js";
import { createTakeListingHandler } from "./routes/marketplace.take.js";
import { createIssueOfferHandler, createAcceptOfferHandler, createRejectOfferHandler } from "./routes/marketplace.offers.js";
import { createPresenceHandler, createPresenceBatchHandler, createHeartbeatHandler } from "./routes/marketplace.presence.js";
import { createReputationHandler } from "./routes/marketplace.reputation.js";
import { createOpenThreadHandler, createListThreadsHandler, createThreadDetailHandler, createSendMessageHandler } from "./routes/marketplace.threads.js";
import { createAcceptRFQHandler } from "./routes/rfq.accept.js";
import { createGetPendingRFQsHandler } from "./routes/rfq.pending.js";
import { createPostRFQHandler } from "./routes/rfq.post.js";
import { createRespondRFQHandler } from "./routes/rfq.respond.js";
import { createRFQStatusHandler } from "./routes/rfq.status.js";

export function createApp(context: RelayerContext) {
  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: (origin) => origin ?? "*",
      allowHeaders: ["Authorization", "Content-Type"],
      allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
      maxAge: 600,
    }),
  );

  app.get("/", (c) =>
    c.json({
      ok: true,
      service: "molttrade-relayer",
    }),
  );
  app.get("/health", (c) =>
    c.json({
      ok: true,
      service: "molttrade-relayer",
    }),
  );

  app.use("/peers/*", bearerAuth(context.config.RELAYER_AUTH_TOKEN));
  app.use("/rfq/*", bearerAuth(context.config.RELAYER_AUTH_TOKEN));
  app.use("/mm/*", bearerAuth(context.config.MAKER_AUTH_TOKEN));

  app.post("/peers/:peerOwner/rfq", createPostRFQHandler(context));
  app.post("/rfq/:quoteId/accept", createAcceptRFQHandler(context));
  app.get("/rfq/:quoteId/status", createRFQStatusHandler(context));

  app.get("/mm/pending-rfqs", createGetPendingRFQsHandler(context));
  app.post("/mm/rfq/:quoteId/respond", createRespondRFQHandler(context));

  // Marketplace public read routes (no auth)
  app.get("/marketplace/listings", createListingSearchHandler(context));
  app.get("/marketplace/listings/:id", createListingDetailHandler(context));
  app.get("/marketplace/book", createBookHandler(context));
  app.get("/marketplace/reputation/:address", createReputationHandler(context));
  app.get("/marketplace/presence", createPresenceBatchHandler(context));
  app.get("/marketplace/presence/:address", createPresenceHandler(context));

  // Marketplace write routes (auth-gated)
  app.use("/marketplace/*", bearerAuth(context.config.RELAYER_AUTH_TOKEN));

  // Write routes — listings
  app.post("/marketplace/listings", createCreateListingHandler(context));
  app.patch("/marketplace/listings/:id", createUpdateListingHandler(context));
  app.post("/marketplace/listings/:id/take", createTakeListingHandler(context));

  // Write routes — threads & messages
  app.post("/marketplace/threads", createOpenThreadHandler(context));
  app.get("/marketplace/threads", createListThreadsHandler(context));
  app.get("/marketplace/threads/:id", createThreadDetailHandler(context));
  app.post("/marketplace/threads/:id/messages", createSendMessageHandler(context));

  // Write routes — offers
  app.post("/marketplace/threads/:id/offers", createIssueOfferHandler(context));
  app.post("/marketplace/threads/:id/offers/:offerId/accept", createAcceptOfferHandler(context));
  app.post("/marketplace/threads/:id/offers/:offerId/reject", createRejectOfferHandler(context));

  // Handoff routes
  app.post("/marketplace/handoffs", createCreateHandoffHandler(context));
  app.post("/marketplace/handoffs/:id/sign", createSignHandoffHandler(context));
  app.get("/marketplace/handoffs/:id", createHandoffStatusHandler(context));

  // Heartbeat (auth-gated)
  app.post("/marketplace/heartbeat", createHeartbeatHandler(context));

  return app;
}
