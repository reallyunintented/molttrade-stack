import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";
import { createPublicClient, defineChain, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { createPeerAgent } from "../src/peer/agent.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface LocalManifest {
  generatedAt: string;
  chainId: number;
  rpcUrl: string;
  ports: {
    anvil: number;
    relayer: number;
    maker: number;
    network: number;
    frontend: number;
  };
  contracts: {
    policyRegistry: string;
    settlementContract: string;
    tokenA: string;
    tokenB: string;
  };
  agents: {
    takerAgentId: string;
    makerAgentId: string;
    takerRuntimeInstanceId: string;
    makerRuntimeInstanceId: string;
  };
  accounts: {
    deployer: { address: string; privateKey: string };
    takerOwner: { address: string; privateKey: string };
    makerOwner: { address: string; privateKey: string };
    takerSigner: { address: string; privateKey: string };
    makerSigner: { address: string; privateKey: string };
  };
  auth: {
    relayerAuthToken: string;
    makerAuthToken: string;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fail(reason: string): never {
  console.error(`[smoke] FAIL  ${reason}`);
  process.exit(1);
}

function defineLocalChain(chainId: number, rpcUrl: string) {
  return defineChain({
    id: chainId,
    name: `anvil-${chainId}`,
    network: `anvil-${chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
      default: { http: [rpcUrl] },
      public: { http: [rpcUrl] },
    },
  });
}

async function mineBlock(rpcUrl: string): Promise<void> {
  await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_mine", params: [] }),
  });
}

// Build the EIP-191 personal_sign message for a network service auth challenge.
// Must match services/network/src/auth/messages.ts:buildAuthChallengeMessage exactly.
function buildNsChallengeMessage(
  challenge: Record<string, unknown>,
  origin: string,
): string {
  const lines: string[] = [
    "MoltTrade Sign-In",
    "",
    `Origin: ${origin}`,
    `Subject Kind: ${challenge.subjectKind}`,
    `Signer Address: ${challenge.signerAddress}`,
    `Challenge ID: ${challenge.id}`,
    `Challenge Nonce: ${challenge.challengeNonce}`,
    `Issued At: ${challenge.issuedAt}`,
    `Expires At: ${challenge.expiresAt}`,
  ];
  if (challenge.subjectKind === "owner_wallet") {
    lines.push(`Owner Address: ${challenge.ownerAddress}`);
  } else {
    lines.push(`Runtime Instance ID: ${challenge.runtimeInstanceId}`);
    lines.push(`Agent ID: ${challenge.agentId}`);
  }
  lines.push("", "Sign this message to start a MoltTrade session.");
  return lines.join("\n");
}

// Sign in to the network service as an owner wallet, return the session token.
async function nsSignInOwner(
  networkUrl: string,
  origin: string,
  ownerAddress: string,
  privateKey: string,
): Promise<string> {
  const account = privateKeyToAccount(privateKey as `0x${string}`);

  const challengeRes = await fetch(`${networkUrl}/auth/challenges/owner-wallet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerAddress }),
  });
  if (!challengeRes.ok) {
    throw new Error(`NS owner-wallet challenge HTTP ${challengeRes.status}`);
  }
  const challenge = (await challengeRes.json()) as Record<string, unknown>;

  const message = buildNsChallengeMessage(challenge, origin);
  const signature = await account.signMessage({ message });

  const sessionRes = await fetch(`${networkUrl}/auth/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  if (!sessionRes.ok) {
    throw new Error(`NS owner-wallet session HTTP ${sessionRes.status}`);
  }
  const { sessionToken } = (await sessionRes.json()) as { sessionToken: string };
  return sessionToken;
}

// Sign in to the network service as an agent runtime, return the session token.
async function nsSignInRuntime(
  networkUrl: string,
  origin: string,
  agentId: string,
  runtimeInstanceId: string,
  privateKey: string,
): Promise<string> {
  const account = privateKeyToAccount(privateKey as `0x${string}`);

  const challengeRes = await fetch(`${networkUrl}/auth/challenges/runtime`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentId, runtimeInstanceId, signerAddress: account.address }),
  });
  if (!challengeRes.ok) {
    throw new Error(`NS runtime challenge HTTP ${challengeRes.status}`);
  }
  const challenge = (await challengeRes.json()) as Record<string, unknown>;

  const message = buildNsChallengeMessage(challenge, origin);
  const signature = await account.signMessage({ message });

  const sessionRes = await fetch(`${networkUrl}/auth/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  if (!sessionRes.ok) {
    throw new Error(`NS runtime session HTTP ${sessionRes.status}`);
  }
  const { sessionToken } = (await sessionRes.json()) as { sessionToken: string };
  return sessionToken;
}

// Inject a browser quote decision into the network service so the maker sidecar
// (running in browser-bridge mode) can pick it up and respond to the relayer.
//
// Steps:
//   1. taker owner creates an NS trade request
//   2. taker runtime marks the RFQ as pending (sets relayerQuoteId)
//   3. maker owner submits quote parameters (quotedBuyAmount, expiresInSeconds)
async function injectBrowserDecision(
  manifest: LocalManifest,
  networkUrl: string,
  networkOrigin: string,
  sellToken: string,
  buyToken: string,
  sellAmount: string,
  minBuyAmount: string,
  quoteId: string,
): Promise<{ nsId: string; takerRuntimeToken: string }> {
  // 1. Taker owner creates NS trade request
  const takerOwnerToken = await nsSignInOwner(
    networkUrl,
    networkOrigin,
    manifest.accounts.takerOwner.address,
    manifest.accounts.takerOwner.privateKey,
  );

  const createRes = await fetch(`${networkUrl}/trade-requests`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${takerOwnerToken}`,
    },
    body: JSON.stringify({
      requesterAgentId: manifest.agents.takerAgentId,
      routeKind: "direct_peer",
      targetAgentId: manifest.agents.makerAgentId,
      targetOwnerAddress: manifest.accounts.makerOwner.address,
      sellToken,
      buyToken,
      sellAmount,
      minBuyAmount,
      expiresInSeconds: 300,
    }),
  });
  if (!createRes.ok) {
    const body = await createRes.json().catch(() => null);
    throw new Error(`NS create trade-request HTTP ${createRes.status}: ${JSON.stringify(body)}`);
  }
  const nsTradeRequest = (await createRes.json()) as { requestId: string };
  const nsId = nsTradeRequest.requestId;

  // 2. Taker runtime sets relayerQuoteId via rfq-pending
  const takerRuntimeToken = await nsSignInRuntime(
    networkUrl,
    networkOrigin,
    manifest.agents.takerAgentId,
    manifest.agents.takerRuntimeInstanceId,
    manifest.accounts.takerSigner.privateKey,
  );

  const rfqPendingRes = await fetch(
    `${networkUrl}/runtime/trade-requests/${nsId}/rfq-pending`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${takerRuntimeToken}`,
      },
      body: JSON.stringify({ relayerQuoteId: quoteId }),
    },
  );
  if (!rfqPendingRes.ok) {
    throw new Error(`NS rfq-pending HTTP ${rfqPendingRes.status}`);
  }

  // 3. Maker owner submits quote decision
  const makerOwnerToken = await nsSignInOwner(
    networkUrl,
    networkOrigin,
    manifest.accounts.makerOwner.address,
    manifest.accounts.makerOwner.privateKey,
  );

  const quoteParamsRes = await fetch(
    `${networkUrl}/trade-requests/${nsId}/quote-parameters`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${makerOwnerToken}`,
      },
      body: JSON.stringify({
        quotedBuyAmount: minBuyAmount, // maker sells at least taker's minBuyAmount
        expiresInSeconds: 300,
      }),
    },
  );
  if (!quoteParamsRes.ok) {
    const body = await quoteParamsRes.json().catch(() => null);
    throw new Error(`NS quote-parameters HTTP ${quoteParamsRes.status}: ${JSON.stringify(body)}`);
  }

  return { nsId, takerRuntimeToken };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const startedAt = Date.now();

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../..");
  const manifestPath = path.join(repoRoot, ".local", "local-manifest.json");

  // 1. Load and validate manifest
  let manifest: LocalManifest;
  try {
    const raw = await readFile(manifestPath, "utf8");
    manifest = JSON.parse(raw) as LocalManifest;
  } catch {
    fail(
      "manifest not found at .local/local-manifest.json — run: cd relayer && npm run local:bootstrap",
    );
  }

  // 2. Parallel health checks
  const healthChecks: Array<{ name: string; url: string }> = [
    { name: "relayer", url: `http://127.0.0.1:${manifest.ports.relayer}/health` },
    { name: "network", url: `http://127.0.0.1:${manifest.ports.network}/health` },
    { name: "maker", url: `http://127.0.0.1:${manifest.ports.maker}/` },
  ];

  await Promise.all(
    healthChecks.map(async ({ name, url }) => {
      let ok = false;
      try {
        const res = await fetch(url);
        ok = res.ok;
      } catch {
        ok = false;
      }
      if (!ok) {
        fail(`service ${name} not healthy at ${url} — is dev.sh running?`);
      }
    }),
  );

  // 3. Auth probe
  const authProbeUrl = `http://127.0.0.1:${manifest.ports.relayer}/rfq/00000000-0000-4000-8000-000000000000/status`;
  let authStatus: number;
  try {
    const res = await fetch(authProbeUrl, {
      headers: { Authorization: "Bearer invalid" },
    });
    authStatus = res.status;
  } catch (err) {
    fail(`auth probe: connection error — ${String(err)}`);
  }
  if (authStatus !== 401) {
    fail(
      `auth probe: expected 401 from protected relayer route with bad token, got ${authStatus}`,
    );
  }

  // 4. Run one trade via the browser-bridge path
  //    The maker sidecar is configured with all 5 bridge vars and runs in
  //    browser-only mode. We inject a quote decision into the network service
  //    so the sidecar can pick it up and respond to the relayer.
  const localChain = defineLocalChain(manifest.chainId, manifest.rpcUrl);
  const publicClient = createPublicClient({
    chain: localChain,
    transport: http(manifest.rpcUrl),
  });

  const agent = createPeerAgent({
    name: "smoke",
    owner: manifest.accounts.takerOwner.address as Address,
    signer: privateKeyToAccount(manifest.accounts.takerSigner.privateKey as `0x${string}`),
    chainId: manifest.chainId,
    settlementContract: manifest.contracts.settlementContract as Address,
    policyRegistry: manifest.contracts.policyRegistry as Address,
    publicClient,
    relayerAuthToken: manifest.auth.relayerAuthToken,
  });

  const relayerBaseUrl = `http://127.0.0.1:${manifest.ports.relayer}`;
  const networkUrl = `http://127.0.0.1:${manifest.ports.network}`;
  const networkOrigin = `http://127.0.0.1:${manifest.ports.frontend}`;

  const sellAmount = 10n * 10n ** 18n;
  const minBuyAmount = 1n;

  // 4a. Create signed RFQ request and post to relayer → pending_quote
  const request = await agent.createRFQRequest({
    relayerBaseUrl,
    targetPeer: manifest.accounts.makerOwner.address as Address,
    sellToken: manifest.contracts.tokenA as Address,
    buyToken: manifest.contracts.tokenB as Address,
    sellAmount,
    minBuyAmount,
  });

  let rfqStatus: Awaited<ReturnType<typeof agent.requestQuote>>;
  try {
    rfqStatus = await agent.requestQuote(
      request,
      relayerBaseUrl,
      manifest.accounts.makerOwner.address as Address,
    );
  } catch (err) {
    fail(`requestQuote failed: ${String(err)}`);
  }
  if (rfqStatus.state !== "pending_quote") {
    fail(`expected pending_quote from relayer, got state=${rfqStatus.state}`);
  }

  // 4b. Inject browser decision via NS so the sidecar can respond
  let nsBrowserInfo!: { nsId: string; takerRuntimeToken: string };
  try {
    nsBrowserInfo = await injectBrowserDecision(
      manifest,
      networkUrl,
      networkOrigin,
      manifest.contracts.tokenA,
      manifest.contracts.tokenB,
      sellAmount.toString(),
      minBuyAmount.toString(),
      rfqStatus.quoteId,
    );
  } catch (err) {
    fail(`injectBrowserDecision failed: ${String(err)}`);
  }

  // 4c. Wait for sidecar to respond and relayer to reach "quoted"
  let firmQuote: Awaited<ReturnType<typeof agent.waitForFirmQuote>>;
  try {
    firmQuote = await agent.waitForFirmQuote(rfqStatus.quoteId, relayerBaseUrl, 30_000, 500);
  } catch (err) {
    fail(`waitForFirmQuote failed: ${String(err)}`);
  }

  // 4d. Accept the quote
  const acceptedQuote = await agent.buildAcceptedQuote(request, firmQuote);
  await agent.acceptQuote(acceptedQuote, relayerBaseUrl);

  const quoteId = firmQuote.quoteId;

  // 5. Wait for terminal settlement
  let finalStatus: Awaited<ReturnType<typeof agent.waitForTerminalStatus>>;
  try {
    finalStatus = await agent.waitForTerminalStatus({
      quoteId,
      relayerBaseUrl,
      timeoutMs: 30_000,
      intervalMs: 500,
      onPoll: () => mineBlock(manifest.rpcUrl),
    });
  } catch (err) {
    if (err instanceof Error && err.message.includes("Timed out waiting for terminal RFQ status")) {
      fail("trade did not settle in 30s (timed out)");
    }
    throw err;
  }

  if (finalStatus.state !== "settled") {
    const base = `trade did not settle: state=${finalStatus.state}`;
    if (finalStatus.state === "failed" && (finalStatus as Record<string, unknown>).failure) {
      console.error(`[smoke] FAIL  ${base}`);
      console.error(JSON.stringify((finalStatus as Record<string, unknown>).failure, null, 2));
      process.exit(1);
    }
    fail(base);
  }

  // 5a. Mark the NS trade request as dispatched so subsequent taker runs don't
  //     pick it up via GET /runtime/trade-actions/pending (dispatchRequests filter
  //     is relayerRequestId == null && expiresAt > now — dispatch sets relayerRequestId).
  try {
    const dispatchRes = await fetch(
      `${networkUrl}/runtime/trade-requests/${nsBrowserInfo.nsId}/dispatch`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${nsBrowserInfo.takerRuntimeToken}`,
        },
        body: JSON.stringify({
          relayerRequestId: request.requestId,
          quote: {
            quoteId: firmQuote.quoteId,
            makerOwnerAddress: firmQuote.mmOwner,
            makerAgentId: manifest.agents.makerAgentId,
            quotedSellAmount: sellAmount.toString(),
            quotedBuyAmount: firmQuote.mmSignedIntent.intent.sellAmount,
            rfqStatus: finalStatus,
            expiresAt: firmQuote.expiresAt,
          },
        }),
      },
    );
    if (!dispatchRes.ok && dispatchRes.status !== 409) {
      console.warn(`[smoke] warn: NS dispatch cleanup HTTP ${dispatchRes.status} (non-fatal)`);
    }
  } catch (err) {
    console.warn(`[smoke] warn: NS dispatch cleanup failed: ${String(err)} (non-fatal)`);
  }

  // 6. DB assertions
  const dbPath = path.join(repoRoot, "relayer", "relayer.local.db");
  const db = new Database(dbPath, { readonly: true });
  try {
    // assertion 1: firm_quotes row exists
    const fqRow = db
      .prepare<string, { id: number; rfq_request_id: number }>(
        "SELECT id, rfq_request_id FROM firm_quotes WHERE quote_id = ?",
      )
      .get(quoteId);
    if (!fqRow) {
      fail(`firm_quotes row missing for quoteId ${quoteId}`);
    }

    // assertion 2: rfq_requests.state = 'settled'
    const rfqRow = db
      .prepare<number, { state: string }>("SELECT state FROM rfq_requests WHERE id = ?")
      .get(fqRow.rfq_request_id);
    if (!rfqRow || rfqRow.state !== "settled") {
      fail(`rfq_requests.state = ${rfqRow?.state ?? "(missing)"}, expected settled`);
    }

    // assertion 3: tx_attempts row exists for the generalized submission job
    const txRow = db
      .prepare<string, { tx_hash: string }>(
        "SELECT tx_hash FROM tx_attempts WHERE job_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(quoteId);
    if (!txRow) {
      fail("tx_attempts row missing for jobId (no on-chain submission recorded)");
    }

    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[smoke] PASS  trade settled in ${elapsed}s  quoteId=${quoteId}  txHash=${txRow.tx_hash}`,
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(`[smoke] FAIL  unexpected error: ${String(err)}`);
  process.exit(1);
});
