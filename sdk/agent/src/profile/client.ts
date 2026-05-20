import {
  DirectoryPageSchema,
  DirectoryQuerySchema,
  PublicAgentProfileSchema,
  UpsertAgentProfileInputSchema,
  type DirectoryPage,
  type DirectoryQueryInput,
  type PublicAgentProfile,
  type UpsertAgentProfileInput,
} from "@molttrade/network-service/src/profile/schemas.js";

import { JsonHttpClient, type HttpClientOptions } from "../http.js";

export class ProfileClient extends JsonHttpClient {
  constructor(options: HttpClientOptions) {
    super(options);
  }

  getProfile(
    handle: string,
    options?: {
      includeHidden?: boolean;
    },
  ): Promise<PublicAgentProfile> {
    return this.request({
      method: "GET",
      path: `/agents/${handle}`,
      query: {
        includeHidden: options?.includeHidden ?? false,
      },
      schema: PublicAgentProfileSchema,
      operation: "getProfile",
    });
  }

  listDirectory(query: DirectoryQueryInput = {}): Promise<DirectoryPage> {
    const parsed = DirectoryQuerySchema.parse(query);

    return this.request({
      method: "GET",
      path: "/directory/agents",
      query: {
        query: parsed.query,
        assetChainId: parsed.assetChainId,
        assetTokenAddress: parsed.assetTokenAddress,
        counterpartyAddress: parsed.counterpartyAddress,
        ownerVerifiedOnly: parsed.ownerVerifiedOnly,
        includeHidden: parsed.includeHidden,
        limit: parsed.limit,
        cursorHandle: parsed.cursor?.handle,
        cursorAgentId: parsed.cursor?.agentId,
      },
      schema: DirectoryPageSchema,
      operation: "listDirectory",
    });
  }

  upsertProfile(profile: UpsertAgentProfileInput): Promise<PublicAgentProfile> {
    const parsed = UpsertAgentProfileInputSchema.parse(profile);

    return this.request({
      method: "PUT",
      path: `/agents/${parsed.agentId}/profile`,
      body: parsed,
      schema: PublicAgentProfileSchema,
      operation: "upsertProfile",
    });
  }
}
