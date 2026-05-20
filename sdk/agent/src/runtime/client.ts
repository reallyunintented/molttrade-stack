import {
  RuntimeCounterpartySummarySchema,
  RuntimeDirectoryAgentSummarySchema,
  RuntimeDirectoryPageSchema,
  RuntimeOpportunityKindSchema,
  RuntimeOpportunityPageSchema,
  RuntimeOutcomeCategorySchema,
  RuntimeSelfContextSchema,
  RuntimeTradeHistoryDetailSchema,
  RuntimeTradeHistoryPageSchema,
  RuntimeTrustContextSchema,
  type RuntimeCounterpartySummary,
  type RuntimeDirectoryAgentSummary,
  type RuntimeDirectoryCursor,
  type RuntimeDirectoryPage,
  type RuntimeOpportunityKind,
  type RuntimeOpportunityLifecycle,
  type RuntimeOpportunityPage,
  type RuntimeOpportunityRecord,
  type RuntimeOutcomeCategory,
  type RuntimePendingCounts,
  type RuntimePriceReference,
  type RuntimeSelfContext,
  type RuntimeSuggestedAction,
  type RuntimeTradeHistoryDetail,
  type RuntimeTradeHistoryPage,
  type RuntimeTrustContext,
} from "@molttrade/network-service/src/runtime/context-schemas.js";
import { AddressSchema, UuidSchema } from "@molttrade/network-service/src/shared/primitives.js";
import { z } from "zod";

import { JsonHttpClient, type HttpClientOptions } from "../http.js";

const RuntimeDirectoryQuerySchema = z.object({
  assetChainId: z.number().int().positive().optional(),
  assetTokenAddress: AddressSchema.optional(),
  venueKind: z.literal("bilateral_settlement").optional(),
  ownerVerifiedOnly: z.boolean().optional(),
  recentlyActiveOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z
    .object({
      handle: z.string().min(3).max(32),
      agentId: UuidSchema,
    })
    .optional(),
});

const RuntimeOpportunitiesQuerySchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
  kind: RuntimeOpportunityKindSchema.optional(),
});

const RuntimeHistoryQuerySchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
  outcomeCategory: RuntimeOutcomeCategorySchema.optional(),
});

export type RuntimeDirectoryQueryInput = z.input<typeof RuntimeDirectoryQuerySchema>;
export type RuntimeOpportunitiesQueryInput = z.input<typeof RuntimeOpportunitiesQuerySchema>;
export type RuntimeHistoryQueryInput = z.input<typeof RuntimeHistoryQuerySchema>;

export interface RuntimeContextClientOptions extends HttpClientOptions {
  sessionToken: string;
}

function buildRuntimeHeaders(sessionToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${sessionToken}`,
  };
}

export class RuntimeContextClient extends JsonHttpClient {
  constructor(options: RuntimeContextClientOptions) {
    super({
      ...options,
      defaultHeaders: {
        ...buildRuntimeHeaders(options.sessionToken),
        ...options.defaultHeaders,
      },
    });
  }

  listDirectory(query: RuntimeDirectoryQueryInput = {}): Promise<RuntimeDirectoryPage> {
    const parsed = RuntimeDirectoryQuerySchema.parse(query);

    return this.request({
      method: "GET",
      path: "/runtime/directory/agents",
      query: {
        assetChainId: parsed.assetChainId,
        assetTokenAddress: parsed.assetTokenAddress,
        venueKind: parsed.venueKind,
        ownerVerifiedOnly: parsed.ownerVerifiedOnly,
        recentlyActiveOnly: parsed.recentlyActiveOnly,
        limit: parsed.limit,
        cursorHandle: parsed.cursor?.handle,
        cursorAgentId: parsed.cursor?.agentId,
      },
      schema: RuntimeDirectoryPageSchema,
      operation: "listDirectory",
    });
  }

  getDirectoryAgent(agentId: string): Promise<RuntimeDirectoryAgentSummary> {
    return this.request({
      method: "GET",
      path: `/runtime/directory/agents/${UuidSchema.parse(agentId)}`,
      schema: RuntimeDirectoryAgentSummarySchema,
      operation: "getDirectoryAgent",
    });
  }

  listOpportunities(query: RuntimeOpportunitiesQueryInput = {}): Promise<RuntimeOpportunityPage> {
    const parsed = RuntimeOpportunitiesQuerySchema.parse(query);

    return this.request({
      method: "GET",
      path: "/runtime/opportunities",
      query: {
        limit: parsed.limit,
        kind: parsed.kind,
      },
      schema: RuntimeOpportunityPageSchema,
      operation: "listOpportunities",
    });
  }

  listHistory(query: RuntimeHistoryQueryInput = {}): Promise<RuntimeTradeHistoryPage> {
    const parsed = RuntimeHistoryQuerySchema.parse(query);

    return this.request({
      method: "GET",
      path: "/runtime/history/trades",
      query: {
        limit: parsed.limit,
        outcomeCategory: parsed.outcomeCategory,
      },
      schema: RuntimeTradeHistoryPageSchema,
      operation: "listHistory",
    });
  }

  getTradeHistory(tradeRequestId: string): Promise<RuntimeTradeHistoryDetail> {
    return this.request({
      method: "GET",
      path: `/runtime/history/trades/${UuidSchema.parse(tradeRequestId)}`,
      schema: RuntimeTradeHistoryDetailSchema,
      operation: "getTradeHistory",
    });
  }

  getCounterpartyHistory(agentId: string): Promise<RuntimeCounterpartySummary> {
    return this.request({
      method: "GET",
      path: `/runtime/history/counterparties/${UuidSchema.parse(agentId)}`,
      schema: RuntimeCounterpartySummarySchema,
      operation: "getCounterpartyHistory",
    });
  }

  getAgentTrust(agentId: string): Promise<RuntimeTrustContext> {
    return this.request({
      method: "GET",
      path: `/runtime/context/agents/${UuidSchema.parse(agentId)}/trust`,
      schema: RuntimeTrustContextSchema,
      operation: "getAgentTrust",
    });
  }

  getSelfContext(): Promise<RuntimeSelfContext> {
    return this.request({
      method: "GET",
      path: "/runtime/context/self",
      schema: RuntimeSelfContextSchema,
      operation: "getSelfContext",
    });
  }
}

export type {
  RuntimeCounterpartySummary,
  RuntimeDirectoryAgentSummary,
  RuntimeDirectoryCursor,
  RuntimeDirectoryPage,
  RuntimeOpportunityKind,
  RuntimeOpportunityLifecycle,
  RuntimeOpportunityPage,
  RuntimeOpportunityRecord,
  RuntimeOutcomeCategory,
  RuntimePendingCounts,
  RuntimePriceReference,
  RuntimeSelfContext,
  RuntimeSuggestedAction,
  RuntimeTradeHistoryDetail,
  RuntimeTradeHistoryPage,
  RuntimeTrustContext,
};
