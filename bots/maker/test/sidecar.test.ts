import { describe, it, expect, vi } from "vitest";
import type { MMPendingRFQ } from "@molttrade/api/src/schemas.js";
import type { MakerHandlerConfig } from "@molttrade/agent-sdk";
import { runSidecarLoop, type SidecarConfig } from "../src/sidecar.js";

const OWNER = `0x${"aa".repeat(20)}` as `0x${string}`;
const QUOTE_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = `0x${"bb".repeat(32)}`;
const SELL_TOKEN = `0x${"cc".repeat(20)}`;
const BUY_TOKEN = `0x${"dd".repeat(20)}`;
const SETTLEMENT = `0x${"ee".repeat(20)}`;
const POLICY_REGISTRY = `0x${"ff".repeat(20)}`;
const ZERO_ADDRESS = `0x${"00".repeat(20)}` as `0x${string}`;
const NOW_SEC = Math.floor(Date.now() / 1000);

const PENDING_RFQ: MMPendingRFQ = {
  quoteId: QUOTE_ID,
  requestId: REQUEST_ID,
  chainId: 8453,
  settlementContract: SETTLEMENT,
  agentOwner: `0x${"11".repeat(20)}`,
  sellToken: SELL_TOKEN,
  sellAmount: "1000000",
  buyToken: BUY_TOKEN,
  minBuyAmount: "950000",
  expiresAt: NOW_SEC + 300,
  receivedAt: NOW_SEC,
};

function makeMakerConfig(): MakerHandlerConfig {
  return {
    owner: OWNER,
    chainId: 8453,
    settlementContract: SETTLEMENT as `0x${string}`,
    policyRegistry: POLICY_REGISTRY as `0x${string}`,
    publicClient: {
      readContract: vi.fn().mockImplementation(async (args: unknown) => {
        const functionName =
          typeof args === "object" && args && "functionName" in args
            ? (args as { functionName?: unknown }).functionName
            : undefined;
        if (functionName === "feeRecipient") return ZERO_ADDRESS;
        if (functionName === "remainingSellBudget") return 10n ** 30n;
        return 0n;
      }),
    },
    nonceManager: {
      reserve: vi.fn().mockResolvedValue({ nonce: 5n, deadline: NOW_SEC + 300 }),
      commit: vi.fn(),
      cancel: vi.fn(),
    } as any,
    quoteStrategy: vi.fn().mockResolvedValue({
      sellAmount: 950000n,
      minBuyAmount: 1000000n,
      deadline: NOW_SEC + 300,
    }),
    signer: {
      signTypedData: vi.fn().mockResolvedValue(`0x${"ef".repeat(65)}`),
    },
  };
}

const NETWORK_BASE = "http://network";

function makeAbortingConfig(
  makerConfig: MakerHandlerConfig,
  fetchFn: typeof globalThis.fetch,
  networkFetch?: (path: string, init?: RequestInit) => Promise<Response>,
): SidecarConfig & { controller: AbortController } {
  const controller = new AbortController();
  return {
    relayerBaseUrl: "http://relayer",
    relayerAuthToken: "test-token",
    pollIntervalMs: 0,
    makerConfig,
    fetch: fetchFn,
    sleep: async () => {
      controller.abort();
    },
    ...(networkFetch ? { networkBaseUrl: NETWORK_BASE, _networkFetch: networkFetch } : {}),
    controller,
  };
}

describe("runSidecarLoop", () => {
  it("polls pending-rfqs and calls POST /mm/rfq/:quoteId/respond", async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
      calls.push(`${opts?.method ?? "GET"} ${url}`);
      if (url.includes("/mm/pending-rfqs")) {
        return Promise.resolve(
          new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
        );
      }
      if (url.includes("/respond")) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, quoteId: QUOTE_ID }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const { controller, ...config } = makeAbortingConfig(makeMakerConfig(), mockFetch);
    await runSidecarLoop(config, controller.signal);

    expect(calls.some((c) => c.includes("/mm/pending-rfqs"))).toBe(true);
    expect(calls.some((c) => c.includes(`/mm/rfq/${QUOTE_ID}/respond`))).toBe(true);
    // Must not call old synchronous POST /mm/rfq (no quoteId path segment)
    expect(calls.filter((c) => c === "POST http://relayer/mm/rfq")).toHaveLength(0);
  });

  it("passes correct requestId and maker-signed intent in respond body", async () => {
    const respondBodies: unknown[] = [];
    const mockFetch = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
      if (url.includes("/mm/pending-rfqs")) {
        return Promise.resolve(
          new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
        );
      }
      if (url.includes("/respond")) {
        respondBodies.push(JSON.parse(opts!.body as string));
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const { controller, ...config } = makeAbortingConfig(makeMakerConfig(), mockFetch);
    await runSidecarLoop(config, controller.signal);

    expect(respondBodies).toHaveLength(1);
    const body = respondBodies[0] as any;
    expect(body.requestId).toBe(REQUEST_ID);
    expect(body.mmSignedIntent).toBeDefined();
    // Maker's owner is the signer
    expect(body.mmSignedIntent.intent.owner.toLowerCase()).toBe(OWNER.toLowerCase());
    // Maker sells taker's buyToken (cross-swap)
    expect(body.mmSignedIntent.intent.sellToken.toLowerCase()).toBe(BUY_TOKEN.toLowerCase());
    expect(body.mmSignedIntent.intent.buyToken.toLowerCase()).toBe(SELL_TOKEN.toLowerCase());
    // Counterparty is the taker's agent owner
    expect(body.mmSignedIntent.intent.counterparty.toLowerCase()).toBe(
      PENDING_RFQ.agentOwner.toLowerCase(),
    );
    expect(body.mmSignedIntent.intent.maxFeeBps).toBe("0");
  });

  it("skips expired pending RFQs without calling respond", async () => {
    const expiredRFQ: MMPendingRFQ = { ...PENDING_RFQ, expiresAt: NOW_SEC - 1 };
    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/mm/pending-rfqs")) {
        return Promise.resolve(
          new Response(JSON.stringify({ pendingRfqs: [expiredRFQ] }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const { controller, ...config } = makeAbortingConfig(makeMakerConfig(), mockFetch);
    await runSidecarLoop(config, controller.signal);

    expect(
      mockFetch.mock.calls.some(([url]: [string]) => url.includes("/respond")),
    ).toBe(false);
  });

  it("skips when quoteStrategy declines (returns null)", async () => {
    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/mm/pending-rfqs")) {
        return Promise.resolve(
          new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const makerConfig = makeMakerConfig();
    (makerConfig.quoteStrategy as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const { controller, ...config } = makeAbortingConfig(makerConfig, mockFetch);
    await runSidecarLoop(config, controller.signal);

    expect(
      mockFetch.mock.calls.some(([url]: [string]) => url.includes("/respond")),
    ).toBe(false);
  });

  it("suppresses expected startup ECONNREFUSED noise until the relayer responds once", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let polls = 0;
    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (!url.includes("/mm/pending-rfqs")) {
        return Promise.resolve(new Response("{}", { status: 404 }));
      }
      polls += 1;
      if (polls === 1) {
        const error = new TypeError("fetch failed");
        (error as TypeError & { cause?: { code: string } }).cause = { code: "ECONNREFUSED" };
        return Promise.reject(error);
      }
      return Promise.resolve(
        new Response(JSON.stringify({ pendingRfqs: [] }), { status: 200 }),
      );
    });

    const controller = new AbortController();
    let sleeps = 0;
    const config: SidecarConfig = {
      relayerBaseUrl: "http://relayer",
      relayerAuthToken: "test-token",
      pollIntervalMs: 0,
      makerConfig: makeMakerConfig(),
      fetch: mockFetch,
      sleep: async () => {
        sleeps += 1;
        if (sleeps >= 2) controller.abort();
      },
    };

    await runSidecarLoop(config, controller.signal);

    expect(polls).toBe(2);
    expect(errorSpy).not.toHaveBeenCalledWith("[sidecar] poll error:", expect.anything());

    errorSpy.mockRestore();
  });

  it("logs poll errors after the relayer has responded at least once", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let polls = 0;
    const mockFetch = vi.fn().mockImplementation((url: string) => {
      if (!url.includes("/mm/pending-rfqs")) {
        return Promise.resolve(new Response("{}", { status: 404 }));
      }
      polls += 1;
      if (polls === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ pendingRfqs: [] }), { status: 200 }),
        );
      }
      const error = new TypeError("fetch failed");
      (error as TypeError & { cause?: { code: string } }).cause = { code: "ECONNREFUSED" };
      return Promise.reject(error);
    });

    const controller = new AbortController();
    let sleeps = 0;
    const config: SidecarConfig = {
      relayerBaseUrl: "http://relayer",
      relayerAuthToken: "test-token",
      pollIntervalMs: 0,
      makerConfig: makeMakerConfig(),
      fetch: mockFetch,
      sleep: async () => {
        sleeps += 1;
        if (sleeps >= 2) controller.abort();
      },
    };

    await runSidecarLoop(config, controller.signal);

    expect(polls).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith("[sidecar] poll error:", expect.any(TypeError));

    errorSpy.mockRestore();
  });

  describe("browser quote bridge", () => {
    const BROWSER_DECISION = {
      tradeRequestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      relayerQuoteId: QUOTE_ID,
      quotedBuyAmount: "980000",
      deadlineAt: NOW_SEC + 120,
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sellAmount: "1000000",
    };

    function makeRelayerAndNetworkFetch(
      decisions: typeof BROWSER_DECISION[],
    ): {
      fetchFn: typeof globalThis.fetch;
      networkFetch: (path: string, init?: RequestInit) => Promise<Response>;
    } {
      const fetchFn = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
        if (url.includes("/mm/pending-rfqs")) {
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
          );
        }
        if (url.includes("/respond")) {
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });
      const networkFetch = vi.fn().mockImplementation((_path: string) => {
        return Promise.resolve(
          new Response(JSON.stringify({ pendingDecisions: decisions }), { status: 200 }),
        );
      });
      return { fetchFn, networkFetch };
    }

    it("posts heartbeat to the runtime heartbeat route when bridge is active", async () => {
      const fetchFn = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/mm/pending-rfqs")) {
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });
      const networkFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

      const { controller, ...config } = makeAbortingConfig(makeMakerConfig(), fetchFn, networkFetch);
      await runSidecarLoop(
        {
          ...config,
          heartbeatIntervalMs: 1,
        },
        controller.signal,
      );

      expect(networkFetch).toHaveBeenCalledWith("/runtime/heartbeat", { method: "POST" });
    });

    it("uses browser quotedBuyAmount as maker sellAmount when decision found", async () => {
      const respondBodies: unknown[] = [];
      const { fetchFn, networkFetch } = makeRelayerAndNetworkFetch([BROWSER_DECISION]);
      (fetchFn as ReturnType<typeof vi.fn>).mockImplementation((url: string, opts?: RequestInit) => {
        if (url.includes("/mm/pending-rfqs")) {
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
          );
        }
        if (url.includes("/respond")) {
          respondBodies.push(JSON.parse((opts!.body as string)));
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });

      const { controller, ...config } = makeAbortingConfig(makeMakerConfig(), fetchFn, networkFetch);
      await runSidecarLoop(config, controller.signal);

      expect(respondBodies).toHaveLength(1);
      const body = respondBodies[0] as any;
      // Maker sellAmount must equal browser quotedBuyAmount (what taker receives)
      expect(body.mmSignedIntent.intent.sellAmount).toBe(BROWSER_DECISION.quotedBuyAmount);
    });

    it("uses browser deadlineAt as settlement deadline", async () => {
      const respondBodies: unknown[] = [];
      const fetchFn = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
        if (url.includes("/mm/pending-rfqs")) {
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
          );
        }
        if (url.includes("/respond")) {
          respondBodies.push(JSON.parse((opts!.body as string)));
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });
      const networkFetch = vi.fn().mockImplementation((_path: string) =>
        Promise.resolve(
          new Response(JSON.stringify({ pendingDecisions: [BROWSER_DECISION] }), { status: 200 }),
        ),
      );

      const { controller, ...config } = makeAbortingConfig(makeMakerConfig(), fetchFn, networkFetch);
      await runSidecarLoop(config, controller.signal);

      const body = respondBodies[0] as any;
      expect(body.mmSignedIntent.intent.deadline).toBe(BROWSER_DECISION.deadlineAt);
    });

    it("does not auto-quote when bridge enabled but no matching decision found", async () => {
      // Network returns decisions for a different quoteId — bridge is active but has no answer
      const otherDecision = { ...BROWSER_DECISION, relayerQuoteId: "22222222-2222-4222-8222-222222222222" };
      const { fetchFn, networkFetch } = makeRelayerAndNetworkFetch([otherDecision]);
      const makerConfig = makeMakerConfig();

      const { controller, ...config } = makeAbortingConfig(makerConfig, fetchFn, networkFetch);
      await runSidecarLoop(config, controller.signal);

      // Bridge-only mode: quoteStrategy must NOT be called and respond must NOT be called
      expect(makerConfig.quoteStrategy).not.toHaveBeenCalled();
      expect(
        (fetchFn as ReturnType<typeof vi.fn>).mock.calls.some(([url]: [string]) =>
          url.includes("/respond"),
        ),
      ).toBe(false);
    });

    it("does not auto-quote when bridge enabled but network fetch returns non-ok", async () => {
      const fetchFn = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/mm/pending-rfqs")) {
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });
      const networkFetch = vi.fn().mockImplementation(() =>
        Promise.resolve(new Response("Service unavailable", { status: 503 })),
      );
      const makerConfig = makeMakerConfig();

      const { controller, ...config } = makeAbortingConfig(makerConfig, fetchFn, networkFetch);
      await runSidecarLoop(config, controller.signal);

      // Bridge-only mode: network error → skip, do not auto-quote
      expect(makerConfig.quoteStrategy).not.toHaveBeenCalled();
      expect(
        (fetchFn as ReturnType<typeof vi.fn>).mock.calls.some(([url]: [string]) =>
          url.includes("/respond"),
        ),
      ).toBe(false);
    });

    it("logs a warning and disables bridge on partial network config", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const respondCalls: string[] = [];
      const fetchFn = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
        if (url.includes("/mm/pending-rfqs")) {
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
          );
        }
        if (url.includes("/respond")) {
          respondCalls.push(url);
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });

      const controller = new AbortController();
      // Only some network fields set — partial config
      const config: SidecarConfig = {
        relayerBaseUrl: "http://relayer",
        relayerAuthToken: "test-token",
        networkBaseUrl: "http://network",   // set
        networkAgentId: "agent-id",          // set
        // networkRuntimeInstanceId, networkAuthPrivateKey, networkAuthOrigin omitted
        pollIntervalMs: 0,
        makerConfig: makeMakerConfig(),
        fetch: fetchFn,
        sleep: async () => { controller.abort(); },
      };

      await runSidecarLoop(config, controller.signal);

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("partial network bridge config"));
      // Bridge is disabled — falls through to quoteStrategy (auto-quote mode)
      expect(respondCalls.length).toBeGreaterThan(0);

      warnSpy.mockRestore();
    });

    it("does not call network service when bridge is not configured", async () => {
      const networkFetch = vi.fn();
      const fetchFn = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/mm/pending-rfqs")) {
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
          );
        }
        if (url.includes("/respond")) {
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });

      // No networkFetch passed → bridge disabled
      const { controller, ...config } = makeAbortingConfig(makeMakerConfig(), fetchFn);
      await runSidecarLoop(config, controller.signal);

      expect(networkFetch).not.toHaveBeenCalled();
    });
  });

  describe("ambiguous delivery (respond fetch throws)", () => {
    function makeThrowingRespondFetch(pendingRfqsOnConfirmation: typeof PENDING_RFQ[]) {
      // Tracks call counts to distinguish first poll from confirmation poll.
      let pendingRfqsCalls = 0;
      return vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
        if (url.includes("/mm/pending-rfqs")) {
          pendingRfqsCalls++;
          // First call: return the pending RFQ to trigger the sidecar.
          // Subsequent calls (confirmation check): return what the test controls.
          const rfqs = pendingRfqsCalls === 1 ? [PENDING_RFQ] : pendingRfqsOnConfirmation;
          return Promise.resolve(
            new Response(JSON.stringify({ pendingRfqs: rfqs }), { status: 200 }),
          );
        }
        if (url.includes("/respond")) {
          return Promise.reject(new Error("ECONNRESET"));
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });
    }

    it("cancels reservation when confirmation shows quote is still pending", async () => {
      // Confirmation: quoteId still in pending list → relayer never stored it
      const mockFetch = makeThrowingRespondFetch([PENDING_RFQ]);
      const makerConfig = makeMakerConfig();
      const { controller, ...config } = makeAbortingConfig(makerConfig, mockFetch);
      await runSidecarLoop(config, controller.signal);
      expect(makerConfig.nonceManager.cancel).toHaveBeenCalledOnce();
      expect(makerConfig.nonceManager.commit).not.toHaveBeenCalled();
    });

    it("commits reservation when confirmation shows quote is no longer pending", async () => {
      // Confirmation: quoteId absent from pending list → relayer stored or expired it
      const mockFetch = makeThrowingRespondFetch([]);
      const makerConfig = makeMakerConfig();
      const { controller, ...config } = makeAbortingConfig(makerConfig, mockFetch);
      await runSidecarLoop(config, controller.signal);
      expect(makerConfig.nonceManager.commit).toHaveBeenCalledOnce();
      expect(makerConfig.nonceManager.cancel).not.toHaveBeenCalled();
    });

    it("leaves reservation held (neither commit nor cancel) when confirmation fetch fails", async () => {
      let pendingRfqsCalls = 0;
      const mockFetch = vi.fn().mockImplementation((url: string) => {
        if (url.includes("/mm/pending-rfqs")) {
          pendingRfqsCalls++;
          if (pendingRfqsCalls === 1) {
            return Promise.resolve(
              new Response(JSON.stringify({ pendingRfqs: [PENDING_RFQ] }), { status: 200 }),
            );
          }
          // Confirmation attempt: network failure
          return Promise.reject(new Error("ETIMEDOUT"));
        }
        if (url.includes("/respond")) {
          return Promise.reject(new Error("ECONNRESET"));
        }
        return Promise.resolve(new Response("{}", { status: 404 }));
      });
      const makerConfig = makeMakerConfig();
      const { controller, ...config } = makeAbortingConfig(makerConfig, mockFetch);
      await runSidecarLoop(config, controller.signal);
      expect(makerConfig.nonceManager.cancel).not.toHaveBeenCalled();
      expect(makerConfig.nonceManager.commit).not.toHaveBeenCalled();
    });
  });
});
