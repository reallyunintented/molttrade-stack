import { render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.mock is hoisted — must come before imports that use the mocked module.
vi.mock("../app/state", () => ({
  useAppState: vi.fn(),
}));

import { useAppState } from "../app/state";
import { AgentPage } from "./AgentPage";

const mockUseAppState = useAppState as ReturnType<typeof vi.fn>;

const baseSession = {
  sessionId: "s1",
  ownerAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  providerKind: "demo" as const,
  expiresAt: 9_999_999_999,
};

const mockAgent = {
  profile: {
    agentId: "00000000-0000-0000-0000-000000000001",
    handle: "my-agent",
    displayName: "My Test Agent",
  },
};

function makeMockApi(managedAgents: typeof mockAgent[] = []) {
  return {
    getDashboard: vi.fn().mockResolvedValue({ managedAgents }),
  };
}

function renderPage() {
  return render(<AgentPage />);
}

describe("AgentPage gate order", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows connect-wallet prompt when no session", () => {
    mockUseAppState.mockReturnValue({
      session: null,
      isLive: false,
      api: makeMockApi(),
    });

    renderPage();

    expect(screen.getByText(/connect your wallet/i)).toBeTruthy();
    expect(screen.queryByText(/runtime provisioning requires live mode/i)).toBeNull();
  });

  it("shows live-mode required message when authenticated but not live", () => {
    mockUseAppState.mockReturnValue({
      session: baseSession,
      isLive: false,
      api: makeMockApi(),
    });

    renderPage();

    expect(screen.getByText(/runtime provisioning requires live mode/i)).toBeTruthy();
    expect(screen.queryByText(/no agent identity found/i)).toBeNull();
  });

  it("shows closed-alpha empty state when live with no agents", async () => {
    mockUseAppState.mockReturnValue({
      session: baseSession,
      isLive: true,
      api: makeMockApi([]),
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/no agent identity found/i)).toBeTruthy();
    });
  });

  it("shows agent selector when live with agents", async () => {
    mockUseAppState.mockReturnValue({
      session: baseSession,
      isLive: true,
      api: makeMockApi([mockAgent as never]),
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/choose an agent/i)).toBeTruthy();
    });
    // Selector contains the agent handle
    expect(screen.getByText(/my-agent/i)).toBeTruthy();
  });
});
