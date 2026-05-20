import { z } from "zod";

export const RuntimeRoleSchema = z.enum(["taker", "maker", "both"]);
export type RuntimeRole = z.infer<typeof RuntimeRoleSchema>;

export const RuntimeLifecycleSchema = z.enum(["provisioning", "active", "paused", "revoked", "retired"]);
export type RuntimeLifecycle = z.infer<typeof RuntimeLifecycleSchema>;

export const RuntimeHealthStateSchema = z.enum(["healthy", "stale", "disconnected", "revoked"]);
export type RuntimeHealthState = z.infer<typeof RuntimeHealthStateSchema>;

export const RuntimeKindSchema = z.literal("openclaw");

/** Owner-facing runtime record returned by GET /agents/:agentId/runtimes/:id */
export const RuntimeRecordSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  runtimeKind: z.string(),
  runtimeRole: RuntimeRoleSchema,
  lifecycleState: RuntimeLifecycleSchema,
  label: z.string(),
  softwareName: z.string(),
  softwareVersion: z.string().nullable(),
  healthState: RuntimeHealthStateSchema,
  lastSeenAt: z.number().nullable(),
  createdAt: z.number(),
});

/** Connection bundle returned by GET .../connection-bundle */
export const RuntimeConnectionBundleSchema = z.object({
  agentId: z.string(),
  runtimeInstanceId: z.string(),
  runtimeRole: RuntimeRoleSchema,
  networkUrl: z.string(),
  networkOrigin: z.string(),
  relayerUrl: z.string(),
  chainId: z.number(),
  settlementContract: z.string(),
  policyRegistry: z.string(),
  expectedSignerAddress: z.string(),
  env: z.string(),
});
