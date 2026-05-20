import { Hono } from "hono";

export function createHealthApp(owner: string) {
  const app = new Hono();
  app.get("/", (c) => c.json({ ok: true, role: "maker-sidecar", owner }));
  return app;
}
