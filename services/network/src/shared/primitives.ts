import { z } from "zod";

export const AddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "Invalid Ethereum address");

export const UuidSchema = z.string().uuid();

export const TimestampSchema = z.number().int().positive();

export const NonceStringSchema = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "Nonce must be URL-safe");

export const HexDigestSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/i, "Digest must be a 32-byte hex string without 0x prefix");
