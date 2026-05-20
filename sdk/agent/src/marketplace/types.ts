import type { z } from "zod";

import type {
  CreateHandoffRequest,
  CreateListingRequest,
  HeartbeatRequest,
  IssueOfferRequest,
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceMessage,
  MarketplaceOffer,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
  OpenThreadRequest,
  SendMessageRequest,
  SignHandoffRequest,
  UpdateListingRequest,
} from "@molttrade/api/src/schemas.js";

import type {
  MarketplaceListingFiltersSchema,
  MarketplaceListingsPageSchema,
  MarketplacePresenceBatchSchema,
  MarketplaceThreadDetailSchema,
  MarketplaceThreadFiltersSchema,
  MarketplaceThreadsPageSchema,
} from "./schemas.js";

export type {
  CreateHandoffRequest,
  CreateListingRequest,
  HeartbeatRequest,
  IssueOfferRequest,
  MarketplaceHandoff,
  MarketplaceListing,
  MarketplaceMessage,
  MarketplaceOffer,
  MarketplacePresence,
  MarketplaceReputation,
  MarketplaceThread,
  OpenThreadRequest,
  SendMessageRequest,
  SignHandoffRequest,
  UpdateListingRequest,
};

export type MarketplaceListingFilters = z.input<typeof MarketplaceListingFiltersSchema>;
export type MarketplaceThreadFilters = z.input<typeof MarketplaceThreadFiltersSchema>;
export type MarketplaceListingsPage = z.infer<typeof MarketplaceListingsPageSchema>;
export type MarketplaceThreadsPage = z.infer<typeof MarketplaceThreadsPageSchema>;
export type MarketplaceThreadDetail = z.infer<typeof MarketplaceThreadDetailSchema>;
export type MarketplacePresenceBatch = z.infer<typeof MarketplacePresenceBatchSchema>;
