import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

export function bearerAuth(token: string): MiddlewareHandler {
  const expected = Buffer.from(token, "utf8");
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const [scheme, provided = ""] = header.split(" ");
    let authorized = false;
    if (scheme?.toLowerCase() === "bearer") {
      const got = Buffer.from(provided, "utf8");
      if (got.length === expected.length) {
        authorized = timingSafeEqual(got, expected);
      }
    }
    if (!authorized) {
      return c.json(
        { code: "unauthorized", message: "Invalid or missing auth token", retryable: false },
        401,
      );
    }
    await next();
  };
}
