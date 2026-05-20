import { Hono } from "hono";
import type { AppDeps } from "../server.js";

export function chainRouter(deps: AppDeps): Hono {
  const app = new Hono();

  app.get("/chain-config", (c) =>
    c.json({
      chainId: deps.config.CHAIN_ID,
      rpcUrl: deps.config.RPC_URL,
      policyRegistry: deps.config.POLICY_REGISTRY,
      settlementContract: deps.config.SETTLEMENT_CONTRACT,
    }),
  );

  return app;
}
