import "dotenv/config";

import { serve } from "@hono/node-server";

import { createChainClients } from "./chain/clients.js";
import { config } from "./config.js";
import type { RelayerContext } from "./context.js";
import { createDbClient } from "./db/client.js";
import { startMarketplaceSweeper } from "./marketplace/sweeper.js";
import { recoverIncompleteFlows, startSubmissionQueueWorker } from "./settlement/queue.js";
import { createApp } from "./server.js";

async function main() {
  const database = createDbClient(config.DATABASE_URL);
  const chain = createChainClients(config);

  const context: RelayerContext = {
    config,
    sqlite: database.sqlite,
    db: database.db,
    publicClient: chain.publicClient,
    walletClient: chain.walletClient,
    now: () => Math.floor(Date.now() / 1000),
    activeWatchers: new Set<string>(),
  };

  await recoverIncompleteFlows(context);
  startSubmissionQueueWorker(context);
  startMarketplaceSweeper(context);

  const app = createApp(context);
  serve(
    {
      fetch: app.fetch,
      port: config.PORT,
      hostname: config.HOST,
    },
    (info) => {
      console.log(`Relayer listening on http://${config.HOST}:${info.port}`);
    },
  );
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
