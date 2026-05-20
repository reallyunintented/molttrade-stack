import { Hono } from "hono";
import { cors } from "hono/cors";
import type { NetworkDatabase } from "./db/client.js";
import type { Config } from "./config.js";
import type { ChainClient } from "./chain/reads.js";
import type { RelayerMarketplaceClient } from "./clients/relayer-marketplace.js";
import { agentsRouter } from "./routes/agents.js";
import { authRouter } from "./routes/auth.js";
import { ownershipRouter } from "./routes/ownership.js";
import { directoryRouter } from "./routes/directory.js";
import { tradeRouter } from "./routes/trade.js";
import { chainRouter } from "./routes/chain.js";
import { policyRouter } from "./routes/policy.js";
import { eventsRouter } from "./routes/events.js";
import { runtimesRouter, runtimeOpsRouter } from "./routes/runtimes.js";
import { runtimeDirectoryRouter } from "./routes/runtime.js";

export interface AppDeps {
  db: NetworkDatabase;
  config: Config;
  chainClient: ChainClient;
  relayerMarketplace: RelayerMarketplaceClient;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  app.use("*", cors({ origin: deps.config.ORIGIN }));
  app.get("/health", (c) => c.json({ ok: true }));
  app.route("/agents", agentsRouter(deps));
  app.route("/agents", runtimesRouter(deps));
  app.route("/auth", authRouter(deps));
  app.route("/ownership", ownershipRouter(deps));
  app.route("/directory", directoryRouter(deps));
  app.route("/runtime", runtimeOpsRouter(deps));
  app.route("/runtime", runtimeDirectoryRouter(deps));
  app.route("/", tradeRouter(deps));
  app.route("/", chainRouter(deps));
  app.route("/", policyRouter(deps));
  app.route("/", eventsRouter(deps));

  return app;
}
