import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { createMockAppApi, type AppSession } from "../api/client";
import { useAppState } from "../app/state";
import { TradingPage } from "./TradingPage";
import { readMarketplaceTracker } from "./marketplaceTracker";

vi.mock("../app/state", async () => {
  const actual = await vi.importActual<typeof import("../app/state")>("../app/state");
  return {
    ...actual,
    useAppState: vi.fn(),
  };
});

const useAppStateMock = vi.mocked(useAppState);

const OWNER = "0x1111111111111111111111111111111111111111";
const COUNTERPARTY = "0x3333333333333333333333333333333333333333";

function fakeSignedIntent(counterparty: string) {
  return {
    chainId: 8453,
    settlementContract: "0x1000000000000000000000000000000000000001",
    intent: {
      owner: counterparty,
      sellToken: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      sellAmount: "99",
      buyToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      minBuyAmount: "100",
      counterparty: OWNER,
      nonce: "1",
      deadline: Math.floor(Date.now() / 1000) + 1800,
      policyNonce: "0",
      maxFeeBps: "0",
    },
    signature: `0x${"2".repeat(130)}`,
  } as const;
}

async function renderTradingPage() {
  const api = createMockAppApi();
  const session = (await api.signInOwnerWallet(OWNER, "demo")) as AppSession;

  useAppStateMock.mockReturnValue({
    api,
    isLive: false,
    wallet: { address: OWNER, providerKind: "demo" },
    session,
    walletError: null,
    connectWallet: vi.fn(),
    disconnectWallet: vi.fn(),
  });

  render(
    <MemoryRouter>
      <TradingPage />
    </MemoryRouter>,
  );

  return { api };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("TradingPage marketplace flow", () => {
  it("creates a listing, discovers a listing, opens a thread, negotiates, creates a handoff, and watches settlement resolve", async () => {
    const user = userEvent.setup({
      advanceTimers: async (ms) => {
        await vi.advanceTimersByTimeAsync(ms);
      },
    });
    const { api } = await renderTradingPage();

    await screen.findByText("Listings, threads, and tracked handoffs");

    const createListingPanel = screen.getByRole("heading", { name: "Create listing" }).closest("section");
    if (!createListingPanel) {
      throw new Error("Create listing panel not found");
    }

    await user.clear(within(createListingPanel).getByLabelText("Note"));
    await user.type(
      within(createListingPanel).getByLabelText("Note"),
      "Browser posted test listing",
    );
    await user.click(within(createListingPanel).getByRole("button", { name: "Create listing" }));
    await vi.advanceTimersByTimeAsync(500);

    await screen.findAllByText("Browser posted test listing");
    await screen.findByText("Looking for quieter fills with verified owners.");

    const listingCard = screen
      .getByText("Looking for quieter fills with verified owners.")
      .closest("article");
    if (!listingCard) {
      throw new Error("Selected listing card not found");
    }

    await user.click(within(listingCard).getByRole("button", { name: /Use for thread/i }));
    await user.click(screen.getByRole("button", { name: "Open thread" }));
    await vi.advanceTimersByTimeAsync(500);

    await screen.findByRole("button", { name: "Send message" });

    await user.click(screen.getByRole("button", { name: "Send message" }));
    await vi.advanceTimersByTimeAsync(500);
    await screen.findByText("I can move quickly once terms line up.");

    await user.click(screen.getByRole("button", { name: "Issue offer" }));
    await vi.advanceTimersByTimeAsync(500);

    const trackerAfterOffer = readMarketplaceTracker(OWNER);
    const trackedThreadId = Object.keys(trackerAfterOffer.offersByThread).find(
      (threadId) => !threadId.startsWith("thread-seed"),
    );
    if (!trackedThreadId) {
      throw new Error("Expected a tracked offer thread");
    }
    const trackedOffer = trackerAfterOffer.offersByThread[trackedThreadId]!;

    await api.acceptMarketplaceOffer(trackedThreadId, trackedOffer.id);
    await vi.advanceTimersByTimeAsync(5_000);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Create handoff" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Create handoff" }));
    await vi.advanceTimersByTimeAsync(500);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Sign handoff" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Sign handoff" }));
    await vi.advanceTimersByTimeAsync(500);
    await screen.findByText(/Signed side A/i);

    const trackerAfterSign = readMarketplaceTracker(OWNER);
    const handoffId = trackerAfterSign.handoffsByThread[trackedThreadId]?.handoffId;
    if (!handoffId) {
      throw new Error("Expected tracked handoff id");
    }

    await api.signMarketplaceHandoff(handoffId, {
      side: "B",
      signedIntent: fakeSignedIntent(COUNTERPARTY),
    });
    await vi.advanceTimersByTimeAsync(5_000);

    await waitFor(() => {
      expect(screen.getAllByText("settled").length).toBeGreaterThan(0);
    });
  });
});
