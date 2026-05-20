import { Hono } from "hono";
import type { AppDeps } from "../server.js";
import { listDirectoryProfiles } from "../profile/repository.js";

export function directoryRouter(deps: AppDeps): Hono {
  const app = new Hono();

  // GET /directory/agents
  app.get("/agents", (c) => {
    const q = c.req.query();
    const page = listDirectoryProfiles(deps.db, {
      query: q.query,
      assetChainId: q.assetChainId ? Number(q.assetChainId) : undefined,
      assetTokenAddress: q.assetTokenAddress,
      counterpartyAddress: q.counterpartyAddress,
      ownerVerifiedOnly: q.ownerVerifiedOnly === "true",
      includeHidden: q.includeHidden === "true",
      limit: q.limit ? Number(q.limit) : undefined,
      cursor:
        q.cursorHandle && q.cursorAgentId
          ? { handle: q.cursorHandle, agentId: q.cursorAgentId }
          : undefined,
    });
    // Return agents array + nextCursor for SDK compatibility
    return c.json({ agents: page.items, nextCursor: page.nextCursor });
  });

  return app;
}
