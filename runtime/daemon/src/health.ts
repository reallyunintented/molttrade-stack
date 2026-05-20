import { Hono } from "hono";

export function createHealthApp(ownerAddress: string): Hono {
  const app = new Hono();

  app.get("/health", (c) =>
    c.json({ status: "ok", owner: ownerAddress }),
  );

  return app;
}
