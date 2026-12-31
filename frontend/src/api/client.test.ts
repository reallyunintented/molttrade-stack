import { beforeEach, describe, expect, it } from "vitest";

import { createMockAppApi } from "./client";

const OWNER = "0x1111111111111111111111111111111111111111";
const NEXT_OWNER = "0x9999999999999999999999999999999999999999";

describe("mock app api controls", () => {
  beforeEach(() => {
    window.localStorage.removeItem("molttrade.control-store");
  });

  it("updates policy state and token approval state with transaction progress", async () => {
    const api = createMockAppApi();
    const initial = await api.getDashboard(OWNER);
    const managed = initial.managedAgents[0];
    if (!managed.policy) {
      throw new Error("Expected managed agent to have a policy in the mock dashboard");
    }
    const progress: string[] = [];
    const daiToken = managed.profile.supportedAssets[1].tokenAddress;

    await api.savePolicy(
      OWNER,
      managed.profile.agentId,
      {
        agentAddress: managed.policy.agentAddress,
        validUntil: 0,
        allowedSellTokens: [managed.profile.supportedAssets[0].tokenAddress, daiToken],
        maxSellAmountsPerToken: ["0", "350000"],
        totalSellBudgetsPerToken: ["5000", "700000"],
        allowedBuyTokens: managed.policy.allowedBuyTokens,
        allowedCounterparties: [...managed.policy.allowedCounterparties],
      },
      (tx) => progress.push(tx.status),
    );

    await api.setTokenApproval(OWNER, managed.profile.agentId, daiToken, "100", (tx) =>
      progress.push(tx.status),
    );

    const updated = await api.getDashboard(OWNER);
    const updatedManaged = updated.managedAgents[0];
    if (!updatedManaged.policy) {
      throw new Error("Expected updated managed agent to retain a policy");
    }
    const daiApproval = updatedManaged.approvals.find(
      (approval) => approval.tokenAddress === daiToken,
    );

    expect(progress).toEqual([
      "awaiting_wallet",
      "broadcasting",
      "confirmed",
      "awaiting_wallet",
      "broadcasting",
      "confirmed",
    ]);
    expect(updatedManaged.policy.validUntil).toBe(0);
    expect(updatedManaged.policy.maxSellAmountsPerToken).toEqual(["0", "350000"]);
    expect(updatedManaged.policy.totalSellBudgetsPerToken).toEqual(["5000", "700000"]);
    expect(updatedManaged.approvals[0]?.requiredAmount).toBe("5000");
    expect(updatedManaged.policy.policyNonce).toBe(managed.policy.policyNonce + 1);
    expect(daiApproval?.requiredAmount).toBe("350000");
    expect(daiApproval?.approvedAmount).toBe("100");
    expect(daiApproval?.status).toBe("limited");
    expect(updated.transactionFeed[0].kind).toBe("approve_token");
  });

  it("creates and cancels a pending ownership transfer request", async () => {
    const api = createMockAppApi();
    const initial = await api.getDashboard(OWNER);
    const managed = initial.managedAgents[0];

    await api.requestOwnershipTransfer(OWNER, managed.profile.agentId, NEXT_OWNER);
    let updated = await api.getDashboard(OWNER);
    expect(updated.managedAgents[0].ownership.pendingNewOwnerAddress).toBe(NEXT_OWNER.toLowerCase());

    await api.cancelOwnershipTransfer(OWNER, managed.profile.agentId);
    updated = await api.getDashboard(OWNER);
    expect(updated.managedAgents[0].ownership.pendingNewOwnerAddress).toBeUndefined();
    expect(updated.transactionFeed[0].kind).toBe("cancel_transfer");
  });

  it("creates a direct trade intent, accepts a quote, and reaches settlement", async () => {
    const api = createMockAppApi();
    const workspace = await api.getTradingWorkspace(OWNER);
    const requester = workspace.managedAgents[0];
    const counterparty = workspace.discoverableAgents[0];

    const request = await api.createTradeIntent(OWNER, {
      requesterAgentId: requester.agentId,
      routeKind: "direct_peer",
      targetAgentId: counterparty.agentId,
      sellToken: requester.supportedAssets[0].tokenAddress,
      buyToken: requester.supportedAssets[1].tokenAddress,
      sellAmount: "125",
      minBuyAmount: "120",
      expiresInSeconds: 120,
    });

    let updatedWorkspace = await api.getTradingWorkspace(OWNER);
    const liveQuote = updatedWorkspace.pendingQuotes.find((quote) => quote.requestId === request.requestId);
    expect(liveQuote).toBeTruthy();

    await api.acceptQuote(OWNER, liveQuote!.quoteId);
    await new Promise((resolve) => setTimeout(resolve, 2200));

    const thread = await api.getTradeThread(request.requestId);
    expect(thread?.request.lifecycleState).toBe("settled");
    expect(thread?.currentStatus?.state).toBe("settled");
    expect(thread?.relatedEvents.map((event) => event.kind)).toContain("settled");
  });

  it("creates a routed RFQ with multiple quote options and supports rejecting one", async () => {
    const api = createMockAppApi();
    const workspace = await api.getTradingWorkspace(OWNER);
    const requester = workspace.managedAgents[0];

    const request = await api.createTradeIntent(OWNER, {
      requesterAgentId: requester.agentId,
      routeKind: "routed_rfq",
      sellToken: requester.supportedAssets[0].tokenAddress,
      buyToken: requester.supportedAssets[1].tokenAddress,
      sellAmount: "180",
      minBuyAmount: "175",
      expiresInSeconds: 120,
    });

    await api.getTradingWorkspace(OWNER);
    let thread = await api.getTradeThread(request.requestId);
    expect(thread?.quotes).toHaveLength(2);

    const quoteToReject = thread?.quotes.find((quote) => quote.lifecycleState === "quoted");
    expect(quoteToReject).toBeTruthy();
    await api.rejectQuote(OWNER, quoteToReject!.quoteId);

    thread = await api.getTradeThread(request.requestId);
    expect(thread?.quotes.find((quote) => quote.quoteId === quoteToReject!.quoteId)?.lifecycleState).toBe(
      "rejected",
    );
    expect(thread?.request.lifecycleState).toBe("quoted");
  });

  it("supports inbound quote responses and expires unanswered requests", async () => {
    const api = createMockAppApi();
    const workspace = await api.getTradingWorkspace(OWNER);
    const inbound = workspace.inboundRequests.find((request) => request.lifecycleState === "pending");
    expect(inbound).toBeTruthy();

    await api.quoteInboundRequest(OWNER, inbound!.requestId, { quotedBuyAmount: "205", expiresInSeconds: 60 });
    let refreshedWorkspace = await api.getTradingWorkspace(OWNER);
    expect(
      refreshedWorkspace.inboundRequests.find((request) => request.requestId === inbound!.requestId)?.lifecycleState,
    ).toBe("quoted");

    const requester = workspace.managedAgents[0];
    const expiringRequest = await api.createTradeIntent(OWNER, {
      requesterAgentId: requester.agentId,
      routeKind: "direct_peer",
      targetAgentId: workspace.discoverableAgents[0].agentId,
      sellToken: requester.supportedAssets[0].tokenAddress,
      buyToken: requester.supportedAssets[1].tokenAddress,
      sellAmount: "75",
      minBuyAmount: "73",
      expiresInSeconds: 1,
    });

    await new Promise((resolve) => setTimeout(resolve, 1200));
    const thread = await api.getTradeThread(expiringRequest.requestId);
    expect(thread?.request.lifecycleState).toBe("expired");
  });

  it("builds a filterable activity feed plus agent and owner history views", async () => {
    const api = createMockAppApi();
    const workspace = await api.getTradingWorkspace(OWNER);
    const requester = workspace.managedAgents[0];
    const counterparty = workspace.discoverableAgents[0];

    const request = await api.createTradeIntent(OWNER, {
      requesterAgentId: requester.agentId,
      routeKind: "direct_peer",
      targetAgentId: counterparty.agentId,
      sellToken: requester.supportedAssets[0].tokenAddress,
      buyToken: requester.supportedAssets[1].tokenAddress,
      sellAmount: "140",
      minBuyAmount: "138",
      expiresInSeconds: 120,
    });

    const quote = (await api.getTradingWorkspace(OWNER)).pendingQuotes.find(
      (entry) => entry.requestId === request.requestId,
    );
    expect(quote).toBeTruthy();
    await api.acceptQuote(OWNER, quote!.quoteId);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    await api.getTradeThread(request.requestId);

    const feed = await api.listActivityFeed({
      status: "settled",
      agentId: requester.agentId,
    });
    expect(feed.items.some((item) => item.status === "settled")).toBe(true);

    const profileHistory = await api.getAgentActivity(requester.agentId);
    expect(profileHistory.length).toBeGreaterThan(0);

    const ownerHistory = await api.getOwnerActivity(OWNER);
    expect(ownerHistory.some((item) => item.requestId === request.requestId)).toBe(true);
  });

  it("derives trust summaries with policy discipline and moderation signals", async () => {
    const api = createMockAppApi();
    const directory = await api.listDirectory();
    const lightClaw = directory.items.find((profile) => profile.handle === "light-claw");
    const routerClaw = directory.items.find((profile) => profile.handle === "router-claw");

    const trusted = await api.getAgentTrustSummary(lightClaw!.agentId);
    const flagged = await api.getAgentTrustSummary(routerClaw!.agentId);

    expect(trusted?.ownerVerified).toBe(true);
    expect(trusted?.policyDiscipline.lifecycleState).toBe("active");
    expect(trusted?.policyDiscipline.requiredApprovalCount).toBeGreaterThan(0);
    expect(trusted?.highlights.length).toBeGreaterThan(0);

    expect(flagged?.ownerVerified).toBe(false);
    expect(flagged?.moderationFlags).toContain("misleading");
  });

  it("supports operations dashboards, kill switches, rate limits, alerts, and moderation actions", async () => {
    const api = createMockAppApi();

    let ops = await api.getOperationsDashboard();
    expect(ops.alerts.length).toBeGreaterThan(0);
    expect(ops.moderationCases.length).toBeGreaterThan(0);

    const alertId = ops.alerts[0].id;
    await api.acknowledgeAlert(alertId);
    ops = await api.getOperationsDashboard();
    expect(ops.alerts.find((alert) => alert.id === alertId)?.state).toBe("acknowledged");

    await api.updateRateLimit("rfq_requests", 5);
    ops = await api.getOperationsDashboard();
    expect(ops.rateLimits.find((rule) => rule.key === "rfq_requests")?.limit).toBe(5);

    await api.updateKillSwitch({
      rfqIngressEnabled: false,
      reason: "Manual pause for ops review",
    });
    const workspace = await api.getTradingWorkspace(OWNER);
    const requester = workspace.managedAgents[0];
    await expect(
      api.createTradeIntent(OWNER, {
        requesterAgentId: requester.agentId,
        routeKind: "direct_peer",
        targetAgentId: workspace.discoverableAgents[0].agentId,
        sellToken: requester.supportedAssets[0].tokenAddress,
        buyToken: requester.supportedAssets[1].tokenAddress,
        sellAmount: "100",
        minBuyAmount: "99",
        expiresInSeconds: 120,
      }),
    ).rejects.toThrow(/pause|kill switch/i);

    await api.updateKillSwitch({
      rfqIngressEnabled: true,
      reason: "Recovered after review",
    });

    const moderationCase = ops.moderationCases[0];
    const updatedCase = await api.updateModerationCase(
      moderationCase.id,
      "resolved",
      "Reviewed and closed by operator",
    );
    expect(updatedCase.state).toBe("resolved");
  });

  it("supports marketplace listing, thread, offer, handoff, reputation, presence, and heartbeat flows in mock mode", async () => {
    const api = createMockAppApi();
    const directory = await api.listDirectory();
    const ownerAddress = directory.items[0].ownerAddress ?? OWNER;
    const counterpartyAddress = directory.items[1].ownerAddress ?? NEXT_OWNER;

    const initialListings = await api.getMarketplaceListings({
      direction: "sell",
    });
    expect(initialListings.listings.length).toBeGreaterThan(0);

    const listing = await api.createMarketplaceListing({
      ownerAddress,
      direction: "sell",
      sellToken: directory.items[0].supportedAssets[0].tokenAddress,
      buyToken: directory.items[0].supportedAssets[1].tokenAddress,
      sizeMin: "100",
      sizeMax: "1000",
      priceMode: { type: "negotiable" },
      visibilityScope: "public",
      maxDeadlineSeconds: 600,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    expect(listing.ownerAddress).toBe(ownerAddress.toLowerCase());

    const updatedListing = await api.updateMarketplaceListing(listing.id, {
      status: "paused",
      note: "Paused for review",
    });
    expect(updatedListing.status).toBe("paused");

    const resumedListing = await api.updateMarketplaceListing(listing.id, {
      status: "active",
    });
    expect(resumedListing.status).toBe("active");

    const thread = await api.openMarketplaceThread({
      listingId: resumedListing.id,
      initiatorAddress: counterpartyAddress,
      message: "Can you quote 200 units?",
      expiresAt: Math.floor(Date.now() / 1000) + 1800,
    });
    expect(thread.status).toBe("open");

    const message = await api.sendMarketplaceMessage(thread.id, {
      fromAddress: ownerAddress,
      content: "Yes, sending terms now.",
    });
    expect(message.threadId).toBe(thread.id);

    const offer = await api.issueMarketplaceOffer(thread.id, {
      fromAddress: ownerAddress,
      sellToken: resumedListing.sellToken,
      buyToken: resumedListing.buyToken,
      sellAmount: "200",
      minBuyAmount: "201",
      deadline: Math.floor(Date.now() / 1000) + 900,
      expiresAt: Math.floor(Date.now() / 1000) + 900,
    });
    expect(offer.status).toBe("pending");

    const accepted = await api.acceptMarketplaceOffer(thread.id, offer.id);
    expect(accepted.status).toBe("accepted");

    const handoff = await api.createMarketplaceHandoff({
      threadId: thread.id,
      offerId: offer.id,
    });
    expect(handoff.status).toBe("awaiting_signatures");

    const signedA = await api.signMarketplaceHandoff(handoff.id, {
      side: "A",
      signedIntent: {
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        intent: {
          owner: ownerAddress,
          sellToken: resumedListing.sellToken,
          sellAmount: "200",
          buyToken: resumedListing.buyToken,
          minBuyAmount: "201",
          counterparty: counterpartyAddress,
          nonce: "0",
          deadline: Math.floor(Date.now() / 1000) + 900,
          policyNonce: "1",
          maxFeeBps: "0",
        },
        signature: `0x${"12".repeat(65)}`,
      },
    });
    expect(signedA.status).toBe("awaiting_counterparty");

    const signedB = await api.signMarketplaceHandoff(handoff.id, {
      side: "B",
      signedIntent: {
        chainId: 8453,
        settlementContract: "0x1000000000000000000000000000000000000001",
        intent: {
          owner: counterpartyAddress,
          sellToken: resumedListing.buyToken,
          sellAmount: "201",
          buyToken: resumedListing.sellToken,
          minBuyAmount: "200",
          counterparty: ownerAddress,
          nonce: "0",
          deadline: Math.floor(Date.now() / 1000) + 900,
          policyNonce: "1",
          maxFeeBps: "0",
        },
        signature: `0x${"34".repeat(65)}`,
      },
    });
    expect(signedB.status).toBe("ready");

    const threadDetail = await api.getMarketplaceThread(thread.id);
    expect(threadDetail.thread.status).toBe("accepted");
    expect(threadDetail.messages.length).toBe(2);

    const threadPage = await api.getMarketplaceThreads({
      participantAddress: ownerAddress,
      status: "accepted",
    });
    expect(threadPage.threads.some((entry) => entry.id === thread.id)).toBe(true);

    const reputation = await api.getMarketplaceReputation(ownerAddress);
    expect(reputation.address).toBe(ownerAddress.toLowerCase());

    const presence = await api.heartbeatMarketplace({ address: ownerAddress });
    expect(presence.status).toBe("online");

    const batchPresence = await api.getMarketplacePresenceBatch([ownerAddress, counterpartyAddress]);
    expect(batchPresence.presence).toHaveLength(2);

    const storedHandoff = await api.getMarketplaceHandoff(handoff.id);
    expect(storedHandoff.status).toBe("settled");
    expect(storedHandoff.settlementTxHash).toMatch(/^0x/);
  });
});
