import "dotenv/config";

import { serve } from "@hono/node-server";
import { config } from "./config.js";
import { createDbClient } from "./db/client.js";
import { createChainClient } from "./chain/reads.js";
import { createRelayerMarketplaceClient } from "./clients/relayer-marketplace.js";
import { createApp } from "./server.js";

const db = createDbClient(config.DATABASE_URL);
const chainClient = createChainClient(config);
const relayerMarketplace = createRelayerMarketplaceClient(config.RELAYER_URL, config.RELAYER_AUTH_TOKEN);
const app = createApp({ db, config, chainClient, relayerMarketplace });

serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.log(`[network] listening on http://${config.HOST}:${info.port}`);
});
