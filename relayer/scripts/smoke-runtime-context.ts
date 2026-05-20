import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPublicClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import {
  IntentNonceAllocator,
  buildAcceptedQuoteFromFirmQuote,
  createAgentSdk,
  createRFQRequest,
  createViemAccountSigner,
  readPolicyNonce,
  readSettlementFeeConfig,
} from "../../sdk/agent/src/index.ts";

interface LocalManifest {
  chainId: number;
  rpcUrl: string;
  ports: {
    relayer: number;
    maker: number;
    network: number;
    frontend: number;
  };
  contracts: {
    policyRegistry: `0x${string}`;
    settlementContract: `0x${string}`;
    tokenA: `0x${string}`;
    tokenB: `0x${string}`;
  };
  agents: {
    takerAgentId: string;
    makerAgentId: string;
    takerRuntimeInstanceId: string;
  };
  accounts: {
    takerOwner: { address: `0x${string}`; privateKey: `0x${string}` };
    makerOwner: { address: `0x${string}`; privateKey: `0x${string}` };
    takerSigner: { address: `0x${string}`; privateKey: `0x${string}` };
  };
  auth: {
    relayerAuthToken: string;
  };
}

function fail(message: string): never {
  console.error(`[runtime-smoke] FAIL  ${message}`);
  process.exit(1);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJson(response: Response): Promise<unknown> {
  const raw = await response.text();
  if (raw === "") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

async function expectOk(response: Response, label: string): Promise<unknown> {
  if (!response.ok) {
    fail(`${label} HTTP ${response.status}: ${JSON.stringify(await readJson(response))}`);
  }
  return readJson(response);
}

async function postJson(url: string, token: string | null, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function putJson(url: string, token: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

async function mineBlock(rpcUrl: string): Promise<void> {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "anvil_mine",
      params: [],
    }),
  });
  if (!response.ok) {
    fail(`anvil_mine HTTP ${response.status}`);
  }
}

async function main(): Promise<void> {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../..");
  const manifest = JSON.parse(
    await readFile(path.join(repoRoot, ".local", "local-manifest.json"), "utf8"),
  ) as LocalManifest;

  const networkBaseUrl = `http://127.0.0.1:${manifest.ports.network}`;
  const relayerBaseUrl = `http://127.0.0.1:${manifest.ports.relayer}`;
  const origin = `http://127.0.0.1:${manifest.ports.frontend}`;

  const chain = defineChain({
    id: manifest.chainId,
    name: `anvil-${manifest.chainId}`,
    network: `anvil-${manifest.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
      default: { http: [manifest.rpcUrl] },
      public: { http: [manifest.rpcUrl] },
    },
  });
  const publicClient = createPublicClient({
    chain,
    transport: http(manifest.rpcUrl),
  });

  const ownerSigner = createViemAccountSigner(
    privateKeyToAccount(manifest.accounts.takerOwner.privateKey),
  );
  const runtimeSigner = createViemAccountSigner(
    privateKeyToAccount(manifest.accounts.takerSigner.privateKey),
  );
  const makerOwnerSigner = createViemAccountSigner(
    privateKeyToAccount(manifest.accounts.makerOwner.privateKey),
  );

  const sdk = createAgentSdk({
    networkBaseUrl,
    relayerBaseUrl,
  });
  const tradeSdk = createAgentSdk({
    networkBaseUrl,
    relayerBaseUrl,
    fetch: (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const request = input instanceof Request ? input : undefined;
      const headers = new Headers(init?.headers ?? request?.headers);
      if (url.startsWith(relayerBaseUrl)) {
        headers.set("authorization", `Bearer ${manifest.auth.relayerAuthToken}`);
      }
      return fetch(input, {
        ...init,
        headers,
      });
    },
  });

  console.log("[runtime-smoke] signing in owner and runtime");
  const ownerSession = await sdk.auth.signInOwnerWallet(
    { ownerAddress: manifest.accounts.takerOwner.address, origin },
    ownerSigner,
  );
  const makerOwnerSession = await sdk.auth.signInOwnerWallet(
    { ownerAddress: manifest.accounts.makerOwner.address, origin },
    makerOwnerSigner,
  );
  const runtimeSession = await sdk.auth.signInRuntime(
    {
      agentId: manifest.agents.takerAgentId,
      runtimeInstanceId: manifest.agents.takerRuntimeInstanceId,
      origin,
    },
    runtimeSigner,
  );

  const runtimeSdk = createAgentSdk({
    networkBaseUrl,
    relayerBaseUrl,
    runtimeSessionToken: runtimeSession.sessionToken,
  });

  await expectOk(
    await postJson(`${networkBaseUrl}/runtime/heartbeat`, runtimeSession.sessionToken, {}),
    "runtime heartbeat",
  );

  console.log("[runtime-smoke] reading initial runtime context");
  const directory = await runtimeSdk.runtime!.listDirectory({
    assetChainId: manifest.chainId,
    venueKind: "bilateral_settlement",
    limit: 10,
  });
  const selfBefore = await runtimeSdk.runtime!.getSelfContext();
  const trustBefore = await runtimeSdk.runtime!.getAgentTrust(manifest.agents.makerAgentId);
  const historyBefore = await runtimeSdk.runtime!.listHistory({ limit: 20 });
  const initialOpps = await runtimeSdk.runtime!.listOpportunities({ limit: 20 });

  console.log(
    `[runtime-smoke] directory=${directory.items.length} initialOpps=${initialOpps.items.length} history=${historyBefore.items.length} selfHealth=${selfBefore.runtimeHealth}`,
  );

  console.log("[runtime-smoke] creating owner trade request");
  const sellAmount = (10n * 10n ** 18n).toString();
  const minBuyAmount = "1";
  const created = (await expectOk(
    await postJson(`${networkBaseUrl}/trade-requests`, ownerSession.sessionToken, {
      requesterAgentId: manifest.agents.takerAgentId,
      routeKind: "direct_peer",
      targetAgentId: manifest.agents.makerAgentId,
      targetOwnerAddress: manifest.accounts.makerOwner.address,
      sellToken: manifest.contracts.tokenA,
      buyToken: manifest.contracts.tokenB,
      sellAmount,
      minBuyAmount,
      expiresInSeconds: 300,
    }),
    "create trade request",
  )) as { requestId: string };
  const tradeRequestId = created.requestId;

  const oppsAfterCreate = await runtimeSdk.runtime!.listOpportunities({ limit: 20 });
  if (
    !oppsAfterCreate.items.some(
      (item) => item.tradeRequestId === tradeRequestId && item.kind === "dispatch_request",
    )
  ) {
    fail("dispatch_request opportunity missing after owner request creation");
  }
  console.log("[runtime-smoke] dispatch_request visible");

  console.log("[runtime-smoke] creating and submitting RFQ");
  const rfqRequest = await createRFQRequest(
    {
      chainId: manifest.chainId,
      settlementContract: manifest.contracts.settlementContract,
      agentOwner: manifest.accounts.takerOwner.address,
      sellToken: manifest.contracts.tokenA,
      buyToken: manifest.contracts.tokenB,
      sellAmount,
      minBuyAmount,
      ttlSeconds: 60,
    },
    runtimeSigner,
  );
  const pendingStatus = await tradeSdk.rfq.submitRFQ(
    rfqRequest,
    manifest.accounts.makerOwner.address,
  );
  if (pendingStatus.state !== "pending_quote") {
    fail(`expected pending_quote, got ${pendingStatus.state}`);
  }

  await expectOk(
    await postJson(
      `${networkBaseUrl}/runtime/trade-requests/${tradeRequestId}/rfq-pending`,
      runtimeSession.sessionToken,
      { relayerQuoteId: pendingStatus.quoteId },
    ),
    "rfq-pending sync",
  );

  await expectOk(
    await postJson(
      `${networkBaseUrl}/trade-requests/${tradeRequestId}/quote-parameters`,
      makerOwnerSession.sessionToken,
      {
        quotedBuyAmount: minBuyAmount,
        expiresInSeconds: 300,
      },
    ),
    "maker quote parameters",
  );

  const firmQuote = await tradeSdk.rfq.waitForQuote(pendingStatus.quoteId, {
    timeoutMs: 30_000,
    intervalMs: 500,
  });
  const quotedStatus = await tradeSdk.rfq.getStatus(firmQuote.quoteId);
  if (quotedStatus.state !== "quoted") {
    fail(`expected quoted status, got ${quotedStatus.state}`);
  }

  await expectOk(
    await postJson(
      `${networkBaseUrl}/runtime/trade-requests/${tradeRequestId}/dispatch`,
      runtimeSession.sessionToken,
      {
        relayerRequestId: rfqRequest.requestId,
        quote: {
          quoteId: firmQuote.quoteId,
          makerOwnerAddress: firmQuote.mmOwner,
          makerAgentId: manifest.agents.makerAgentId,
          quotedSellAmount: sellAmount,
          quotedBuyAmount: firmQuote.mmSignedIntent.intent.sellAmount,
          rfqStatus: quotedStatus,
          expiresAt: firmQuote.expiresAt,
        },
      },
    ),
    "dispatch sync",
  );

  await expectOk(
    await postJson(
      `${networkBaseUrl}/trade-quotes/${firmQuote.quoteId}/accept`,
      ownerSession.sessionToken,
      {},
    ),
    "owner accept quote",
  );

  const oppsAfterAccept = await runtimeSdk.runtime!.listOpportunities({ limit: 20 });
  if (
    !oppsAfterAccept.items.some(
      (item) => item.tradeRequestId === tradeRequestId && item.kind === "accept_quote",
    )
  ) {
    fail("accept_quote opportunity missing after owner acceptance");
  }
  console.log("[runtime-smoke] accept_quote visible");

  const nonceAllocator = new IntentNonceAllocator(
    publicClient,
    manifest.contracts.settlementContract,
    manifest.accounts.takerOwner.address,
  );
  const [policyNonce, settlementNonce, feeConfig] = await Promise.all([
    readPolicyNonce(
      publicClient,
      manifest.contracts.policyRegistry,
      manifest.accounts.takerOwner.address,
    ),
    nonceAllocator.allocate(),
    readSettlementFeeConfig(publicClient, manifest.contracts.settlementContract),
  ]);
  const acceptedQuote = await buildAcceptedQuoteFromFirmQuote(
    {
      firmQuote,
      agentOwner: manifest.accounts.takerOwner.address,
      sellToken: manifest.contracts.tokenA,
      sellAmount,
      buyToken: manifest.contracts.tokenB,
      nonce: settlementNonce.toString(),
      policyNonce: policyNonce.toString(),
      maxFeeBps: feeConfig.feeBps.toString(),
    },
    runtimeSigner,
  );

  const syncedStates = new Set<string>();
  const syncQuoteStatus = async (status: unknown & { state: string }) => {
    if (syncedStates.has(status.state)) return;
    await expectOk(
      await putJson(
        `${networkBaseUrl}/runtime/trade-quotes/${firmQuote.quoteId}/status`,
        runtimeSession.sessionToken,
        { rfqStatus: status },
      ),
      `quote status sync (${status.state})`,
    );
    syncedStates.add(status.state);
  };

  console.log("[runtime-smoke] accepting quote through relayer");
  let status = await tradeSdk.rfq.acceptQuote(acceptedQuote);
  await syncQuoteStatus(status);

  const startedAt = Date.now();
  while (!["settled", "failed", "expired"].includes(status.state)) {
    if (Date.now() - startedAt > 30_000) {
      fail(`timed out waiting for terminal status, last=${status.state}`);
    }
    await mineBlock(manifest.rpcUrl);
    await sleep(500);
    status = await tradeSdk.rfq.getStatus(firmQuote.quoteId);
    await syncQuoteStatus(status);
  }
  if (status.state !== "settled") {
    fail(`expected settled terminal status, got ${status.state}`);
  }
  console.log("[runtime-smoke] trade settled");

  const oppsAfterTrade = await runtimeSdk.runtime!.listOpportunities({ limit: 20 });
  if (oppsAfterTrade.items.some((item) => item.tradeRequestId === tradeRequestId)) {
    fail("terminal trade still present in runtime opportunities");
  }

  const historyAfter = await runtimeSdk.runtime!.listHistory({ limit: 20 });
  const historyItem = historyAfter.items.find((item) => item.tradeRequestId === tradeRequestId);
  if (!historyItem || historyItem.outcomeCategory !== "settled") {
    fail("settled trade missing from runtime history");
  }

  const historyDetail = await runtimeSdk.runtime!.getTradeHistory(tradeRequestId);
  if (historyDetail.trade.outcomeCategory !== "settled") {
    fail("trade detail is not settled");
  }
  if (!historyDetail.transitions.some((transition) => transition.kind === "settled")) {
    fail("trade detail missing settled transition");
  }

  const selfAfter = await runtimeSdk.runtime!.getSelfContext();
  const trustAfter = await runtimeSdk.runtime!.getAgentTrust(manifest.agents.makerAgentId);
  const counterparty = await runtimeSdk.runtime!.getCounterpartyHistory(
    manifest.agents.makerAgentId,
  );

  console.log("[runtime-smoke] PASS");
  console.log(
    JSON.stringify(
      {
        tradeRequestId,
        quoteId: firmQuote.quoteId,
        directoryCount: directory.items.length,
        selfBeforeHealth: selfBefore.runtimeHealth,
        selfAfterHealth: selfAfter.runtimeHealth,
        trustMarkersBefore: trustBefore.markers.map((marker) => marker.kind),
        trustMarkersAfter: trustAfter.markers.map((marker) => marker.kind),
        counterpartyCompleted30d: counterparty.completedTradeCount30d,
        historyCountBefore: historyBefore.items.length,
        historyCountAfter: historyAfter.items.length,
        finalState: status.state,
      },
      null,
      2,
    ),
  );
}

void main().catch((error) => {
  fail(String(error));
});
