import type { Context } from "hono";
import { z } from "zod";

import type { RFQErrorCode, RFQFailure } from "../../../api/src/schemas.js";

export function failure(code: RFQErrorCode, message: string, retryable: boolean): RFQFailure {
  return { code, message, retryable };
}

export function jsonFailure(
  c: Context,
  status: number,
  code: RFQErrorCode,
  message: string,
  retryable: boolean,
) {
  return c.json(failure(code, message, retryable), status as 400 | 404 | 409 | 422 | 503);
}

export function parseJsonBody<T>(value: unknown, schema: z.ZodSchema<T>): { success: true; data: T } | { success: false } {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return { success: false };
  }

  return { success: true, data: parsed.data };
}

export function isUuid(value: string): boolean {
  return z.string().uuid().safeParse(value).success;
}
