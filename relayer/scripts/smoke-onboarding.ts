import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";
import { createPublicClient, defineChain, http, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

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
// Helpers (same patterns as smoke.ts)
// ---------------------------------------------------------------------------

function fail(reason: string): never {
  console.error(`[onboarding] FAIL  ${reason}`);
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
  if (!challengeRes.ok) throw new Error(`NS owner challenge HTTP ${challengeRes.status}`);
  const challenge = (await challengeRes.json()) as Record<string, unknown>;

  const message = buildNsChallengeMessage(challenge, origin);
  const signature = await account.signMessage({ message });

  const sessionRes = await fetch(`${networkUrl}/auth/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  if (!sessionRes.ok) throw new Error(`NS owner session HTTP ${sessionRes.status}`);
  const { sessionToken } = (await sessionRes.json()) as { sessionToken: string };
  return sessionToken;
}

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
  if (!challengeRes.ok) throw new Error(`NS runtime challenge HTTP ${challengeRes.status}`);
  const challenge = (await challengeRes.json()) as Record<string, unknown>;

  const message = buildNsChallengeMessage(challenge, origin);
  const signature = await account.signMessage({ message });

  const sessionRes = await fetch(`${networkUrl}/auth/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  if (!sessionRes.ok) throw new Error(`NS runtime session HTTP ${sessionRes.status}`);
  const { sessionToken } = (await sessionRes.json()) as { sessionToken: string };
  return sessionToken;
}

async function nsPost(
  url: string,
  token: string,
  body: unknown,
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function nsGet(url: string, token: string): Promise<Response> {
  return fetch(url, { headers: { authorization: `Bearer ${token}` } });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const startedAt = Date.now();

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../..");
  const manifestPath = path.join(repoRoot, ".local", "local-manifest.json");

  // 1. Load manifest
  let manifest: LocalManifest;
  try {
    const raw = await readFile(manifestPath, "utf8");
    manifest = JSON.parse(raw) as LocalManifest;
  } catch {
    fail("manifest not found — run: cd relayer && npm run local:bootstrap");
  }

  const networkUrl = `http://127.0.0.1:${manifest.ports.network}`;
  const networkOrigin = `http://127.0.0.1:${manifest.ports.frontend}`;
  const relayerBaseUrl = `http://127.0.0.1:${manifest.ports.relayer}`;

  // 2. Health checks
  for (const { name, url } of [
    { name: "relayer", url: `${relayerBaseUrl}/health` },
    { name: "network", url: `${networkUrl}/health` },
    { name: "maker", url: `http://127.0.0.1:${manifest.ports.maker}/` },
  ]) {
    try {
      const res = await fetch(url);
      if (!res.ok) fail(`${name} not healthy at ${url}`);
    } catch {
      fail(`${name} not reachable at ${url} — is dev.sh running?`);
    }
  }

  // -----------------------------------------------------------------------
  // Phase 1: Onboarding lifecycle
  // -----------------------------------------------------------------------

  // 3. Owner sign-in (taker owner — has on-chain policy)
  const ownerToken = await nsSignInOwner(
    networkUrl,
    networkOrigin,
    manifest.accounts.takerOwner.address,
    manifest.accounts.takerOwner.privateKey,
  );

  // 4. Register a fresh agent identity (avoids touching seeded runtime)
  const handle = `smoke-ob-${Date.now()}`;
  const registerRes = await nsPost(`${networkUrl}/agents`, ownerToken, {
    handle,
    displayName: "Onboarding Smoke Agent",
  });
  if (!registerRes.ok) {
    const body = await registerRes.json().catch(() => null);
    fail(`agent registration HTTP ${registerRes.status}: ${JSON.stringify(body)}`);
  }
  const agent = (await registerRes.json()) as { id: string; handle: string };
  const agentId = agent.id;

  // 5. Create runtime
  const createRuntimeRes = await nsPost(
    `${networkUrl}/agents/${agentId}/runtimes`,
    ownerToken,
    { label: "smoke-onboarding-runtime", runtimeKind: "openclaw", runtimeRole: "taker" },
  );
  if (createRuntimeRes.status !== 201) {
    const body = await createRuntimeRes.json().catch(() => null);
    fail(`create runtime HTTP ${createRuntimeRes.status}: ${JSON.stringify(body)}`);
  }
  const runtime = (await createRuntimeRes.json()) as { id: string; lifecycleState: string };
  const runtimeId = runtime.id;
  if (runtime.lifecycleState !== "provisioning") {
    fail(`expected provisioning lifecycle, got ${runtime.lifecycleState}`);
  }

  // 6. Register auth key (activates the runtime).
  //    Generate a fresh ephemeral key so each smoke run has a unique signer address
  //    (the agent_signing_keys table has a global unique constraint on signer_address).
  const smokeAuthKey = generatePrivateKey();
  const smokeAuthAccount = privateKeyToAccount(smokeAuthKey);
  const authKeyRes = await nsPost(
    `${networkUrl}/agents/${agentId}/runtimes/${runtimeId}/auth-keys`,
    ownerToken,
    { signerAddress: smokeAuthAccount.address },
  );
  if (authKeyRes.status !== 201) {
    const body = await authKeyRes.json().catch(() => null);
    fail(`register auth key HTTP ${authKeyRes.status}: ${JSON.stringify(body)}`);
  }

  // 7. Fetch connection bundle
  const bundleRes = await nsGet(
    `${networkUrl}/agents/${agentId}/runtimes/${runtimeId}/connection-bundle`,
    ownerToken,
  );
  if (!bundleRes.ok) fail(`connection bundle HTTP ${bundleRes.status}`);
  const bundle = (await bundleRes.json()) as Record<string, unknown>;
  if (!bundle.env || typeof bundle.env !== "string") fail("bundle missing .env template");
  if (!bundle.networkUrl) fail("bundle missing networkUrl");
  if (!bundle.relayerUrl) fail("bundle missing relayerUrl");

  // 8. Runtime sign-in using the ephemeral auth key
  const runtimeToken = await nsSignInRuntime(
    networkUrl,
    networkOrigin,
    agentId,
    runtimeId,
    smokeAuthKey,
  );

  // 9. Heartbeat
  const hbRes = await fetch(`${networkUrl}/runtime/heartbeat`, {
    method: "POST",
    headers: { authorization: `Bearer ${runtimeToken}` },
  });
  if (!hbRes.ok) fail(`heartbeat HTTP ${hbRes.status}`);

  // 10. Verify health = "healthy"
  const runtimeDetailRes = await nsGet(
    `${networkUrl}/agents/${agentId}/runtimes/${runtimeId}`,
    ownerToken,
  );
  if (!runtimeDetailRes.ok) fail(`get runtime HTTP ${runtimeDetailRes.status}`);
  const runtimeDetail = (await runtimeDetailRes.json()) as { healthState: string; lifecycleState: string };
  if (runtimeDetail.healthState !== "healthy") {
    fail(`expected healthState=healthy, got ${runtimeDetail.healthState}`);
  }
  if (runtimeDetail.lifecycleState !== "active") {
    fail(`expected lifecycleState=active, got ${runtimeDetail.lifecycleState}`);
  }

  // -----------------------------------------------------------------------
  // Phase 2: Trade via the freshly onboarded runtime
  // -----------------------------------------------------------------------

  const localChain = defineLocalChain(manifest.chainId, manifest.rpcUrl);
  const publicClient = createPublicClient({
    chain: localChain,
    transport: http(manifest.rpcUrl),
  });

  const peerAgent = createPeerAgent({
    name: "onboarding-smoke",
    owner: manifest.accounts.takerOwner.address as Address,
    signer: privateKeyToAccount(manifest.accounts.takerSigner.privateKey as `0x${string}`),
    chainId: manifest.chainId,
    settlementContract: manifest.contracts.settlementContract as Address,
    policyRegistry: manifest.contracts.policyRegistry as Address,
    publicClient,
    relayerAuthToken: manifest.auth.relayerAuthToken,
  });

  const sellAmount = 10n * 10n ** 18n;
  const minBuyAmount = 1n;

  // 11a. Create NS trade request (owner creates, runtime will manage)
  const tradeReqRes = await nsPost(`${networkUrl}/trade-requests`, ownerToken, {
    requesterAgentId: agentId,
    routeKind: "direct_peer",
    targetAgentId: manifest.agents.makerAgentId,
    targetOwnerAddress: manifest.accounts.makerOwner.address,
    sellToken: manifest.contracts.tokenA,
    buyToken: manifest.contracts.tokenB,
    sellAmount: sellAmount.toString(),
    minBuyAmount: minBuyAmount.toString(),
    expiresInSeconds: 300,
  });
  if (!tradeReqRes.ok) {
    const body = await tradeReqRes.json().catch(() => null);
    fail(`create trade-request HTTP ${tradeReqRes.status}: ${JSON.stringify(body)}`);
  }
  const nsTradeReq = (await tradeReqRes.json()) as { requestId: string };
  const nsId = nsTradeReq.requestId;

  // 11b. Submit RFQ to relayer
  const rfqRequest = await peerAgent.createRFQRequest({
    relayerBaseUrl,
    targetPeer: manifest.accounts.makerOwner.address as Address,
    sellToken: manifest.contracts.tokenA as Address,
    buyToken: manifest.contracts.tokenB as Address,
    sellAmount,
    minBuyAmount,
  });

  const rfqStatus = await peerAgent.requestQuote(
    rfqRequest,
    relayerBaseUrl,
    manifest.accounts.makerOwner.address as Address,
  );
  if (rfqStatus.state !== "pending_quote") {
    fail(`expected pending_quote, got ${rfqStatus.state}`);
  }

  // 11c. Taker runtime marks rfq-pending (using freshly onboarded runtime session)
  const rfqPendingRes = await nsPost(
    `${networkUrl}/runtime/trade-requests/${nsId}/rfq-pending`,
    runtimeToken,
    { relayerQuoteId: rfqStatus.quoteId },
  );
  if (!rfqPendingRes.ok) {
    fail(`rfq-pending HTTP ${rfqPendingRes.status}`);
  }

  // 11d. Maker owner submits quote decision
  const makerOwnerToken = await nsSignInOwner(
    networkUrl,
    networkOrigin,
    manifest.accounts.makerOwner.address,
    manifest.accounts.makerOwner.privateKey,
  );

  const quoteParamsRes = await nsPost(
    `${networkUrl}/trade-requests/${nsId}/quote-parameters`,
    makerOwnerToken,
    { quotedBuyAmount: minBuyAmount.toString(), expiresInSeconds: 300 },
  );
  if (!quoteParamsRes.ok) {
    const body = await quoteParamsRes.json().catch(() => null);
    fail(`quote-parameters HTTP ${quoteParamsRes.status}: ${JSON.stringify(body)}`);
  }

  // 11e. Wait for firm quote from relayer
  let firmQuote: Awaited<ReturnType<typeof peerAgent.waitForFirmQuote>>;
  try {
    firmQuote = await peerAgent.waitForFirmQuote(rfqStatus.quoteId, relayerBaseUrl, 30_000, 500);
  } catch (err) {
    fail(`waitForFirmQuote: ${String(err)}`);
  }

  // 11f. Accept + settle
  const acceptedQuote = await peerAgent.buildAcceptedQuote(rfqRequest, firmQuote);
  await peerAgent.acceptQuote(acceptedQuote, relayerBaseUrl);

  const quoteId = firmQuote.quoteId;

  let finalStatus: Awaited<ReturnType<typeof peerAgent.waitForTerminalStatus>>;
  try {
    finalStatus = await peerAgent.waitForTerminalStatus({
      quoteId,
      relayerBaseUrl,
      timeoutMs: 30_000,
      intervalMs: 500,
      onPoll: () => mineBlock(manifest.rpcUrl),
    });
  } catch (err) {
    if (err instanceof Error && err.message.includes("Timed out")) {
      const latestStatusRes = await fetch(new URL(`/rfq/${quoteId}/status`, relayerBaseUrl), {
        headers: { authorization: `Bearer ${manifest.auth.relayerAuthToken}` },
      }).catch(() => null);
      const latestStatus = latestStatusRes?.ok
        ? await latestStatusRes.json().catch(() => null)
        : null;
      fail(
        `trade did not settle in 30s${
          latestStatus ? `; latest relayer status=${JSON.stringify(latestStatus)}` : ""
        }`,
      );
    }
    throw err;
  }

  if (finalStatus.state !== "settled") {
    fail(`trade did not settle: state=${finalStatus.state}`);
  }

  // 11g. Dispatch cleanup via new runtime (non-fatal 409 is fine)
  try {
    const dispatchRes = await nsPost(
      `${networkUrl}/runtime/trade-requests/${nsId}/dispatch`,
      runtimeToken,
      {
        relayerRequestId: rfqRequest.requestId,
        quote: {
          quoteId: firmQuote.quoteId,
          makerOwnerAddress: firmQuote.mmOwner,
          makerAgentId: manifest.agents.makerAgentId,
          quotedSellAmount: sellAmount.toString(),
          quotedBuyAmount: firmQuote.mmSignedIntent.intent.sellAmount,
          rfqStatus: finalStatus,
          expiresAt: firmQuote.expiresAt,
        },
      },
    );
    if (!dispatchRes.ok && dispatchRes.status !== 409) {
      console.warn(`[onboarding] warn: dispatch cleanup HTTP ${dispatchRes.status} (non-fatal)`);
    }
  } catch (err) {
    console.warn(`[onboarding] warn: dispatch cleanup failed: ${String(err)} (non-fatal)`);
  }

  // 12. DB assertions
  const dbPath = path.join(repoRoot, "relayer", "relayer.local.db");
  const db = new Database(dbPath, { readonly: true });
  try {
    const fqRow = db
      .prepare<string, { id: number; rfq_request_id: number }>(
        "SELECT id, rfq_request_id FROM firm_quotes WHERE quote_id = ?",
      )
      .get(quoteId);
    if (!fqRow) fail(`firm_quotes row missing for quoteId ${quoteId}`);

    const rfqRow = db
      .prepare<number, { state: string }>("SELECT state FROM rfq_requests WHERE id = ?")
      .get(fqRow.rfq_request_id);
    if (!rfqRow || rfqRow.state !== "settled") {
      fail(`rfq_requests.state = ${rfqRow?.state ?? "(missing)"}, expected settled`);
    }
  } finally {
    db.close();
  }

  // -----------------------------------------------------------------------
  // Phase 3: Revoke + verify session invalidation
  // -----------------------------------------------------------------------

  // 13. Revoke runtime
  const revokeRes = await nsPost(
    `${networkUrl}/agents/${agentId}/runtimes/${runtimeId}/revoke`,
    ownerToken,
    {},
  );
  if (!revokeRes.ok) {
    fail(`revoke HTTP ${revokeRes.status}`);
  }

  // 14. Verify heartbeat rejects the revoked runtime's session
  const hbAfterRevoke = await fetch(`${networkUrl}/runtime/heartbeat`, {
    method: "POST",
    headers: { authorization: `Bearer ${runtimeToken}` },
  });
  if (hbAfterRevoke.status !== 401) {
    fail(`expected 401 after revoke, got ${hbAfterRevoke.status}`);
  }

  // 15. Verify runtime detail shows revoked
  const revokedDetailRes = await nsGet(
    `${networkUrl}/agents/${agentId}/runtimes/${runtimeId}`,
    ownerToken,
  );
  if (!revokedDetailRes.ok) fail(`get revoked runtime HTTP ${revokedDetailRes.status}`);
  const revokedDetail = (await revokedDetailRes.json()) as { lifecycleState: string; healthState: string };
  if (revokedDetail.lifecycleState !== "revoked") {
    fail(`expected revoked lifecycle, got ${revokedDetail.lifecycleState}`);
  }
  if (revokedDetail.healthState !== "revoked") {
    fail(`expected revoked health, got ${revokedDetail.healthState}`);
  }

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[onboarding] PASS  full lifecycle in ${elapsed}s  agent=${handle}  runtime=${runtimeId}  quoteId=${quoteId}`,
  );
}

main().catch((err) => {
  console.error(`[onboarding] FAIL  unexpected error: ${String(err)}`);
  process.exit(1);
});
