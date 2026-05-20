import { readFile, rm } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";
import { createPublicClient, defineChain, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { createPeerAgent } from "../src/peer/agent.js";
import { buildAuthChallengeMessage } from "../../services/network/src/auth/messages.js";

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
  console.error(`[recovery-a] FAIL  ${reason}`);
  process.exit(1);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) fail(message);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function assertNoTakerRunning(takerAgentId: string): void {
  const search = `TAKER_AGENT_ID=${takerAgentId}`;
  const pids = readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/environ`).toString().includes(search);
      } catch {
        return false;
      }
    });
  if (pids.length > 0) {
    fail(`a taker is already running (pid ${pids.join(", ")}) — stop it first`);
  }
}

function buildTakerEnv(manifest: LocalManifest, statePath: string): Record<string, string> {
  return {
    RPC_URL: manifest.rpcUrl,
    TAKER_PRIVATE_KEY: manifest.accounts.takerOwner.privateKey,
    TAKER_SIGNER_PRIVATE_KEY: manifest.accounts.takerSigner.privateKey,
    TAKER_RUNTIME_AUTH_PRIVATE_KEY: manifest.accounts.takerSigner.privateKey,
    TAKER_AGENT_ID: manifest.agents.takerAgentId,
    TAKER_RUNTIME_INSTANCE_ID: manifest.agents.takerRuntimeInstanceId,
    SETTLEMENT_CONTRACT: manifest.contracts.settlementContract,
    POLICY_REGISTRY: manifest.contracts.policyRegistry,
    RELAYER_URL: `http://127.0.0.1:${manifest.ports.relayer}`,
    NETWORK_URL: `http://127.0.0.1:${manifest.ports.network}`,
    NETWORK_AUTH_ORIGIN: `http://127.0.0.1:${manifest.ports.frontend}`,
    CHAIN_ID: String(manifest.chainId),
    INTERVAL_MS: "3000",
    POLL_INTERVAL_MS: "500",
    POLL_TIMEOUT_MS: "30000",
    RELAYER_AUTH_TOKEN: manifest.auth.relayerAuthToken,
    TAKER_STATE_PATH: statePath,
  };
}

function killAndWait(proc: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      resolve();
      return;
    }
    proc.once("exit", () => resolve());
    proc.kill("SIGTERM");
  });
}

async function pollUntil<T>(
  fn: () => Promise<T | null>,
  opts: { timeoutMs: number; intervalMs: number },
): Promise<T | null> {
  const deadline = Date.now() + opts.timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result !== null) return result;
    await delay(opts.intervalMs);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const startedAt = Date.now();

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../..");
  const manifestPath = path.join(repoRoot, ".local", "local-manifest.json");

  // Step 1: Load manifest
  let manifest: LocalManifest;
  try {
    const raw = await readFile(manifestPath, "utf8");
    manifest = JSON.parse(raw) as LocalManifest;
  } catch {
    fail("manifest not found at .local/local-manifest.json — run: cd relayer && npm run local:bootstrap");
  }

  const networkUrl = `http://127.0.0.1:${manifest.ports.network}`;
  const origin = `http://127.0.0.1:${manifest.ports.frontend}`;
  const relayerBaseUrl = `http://127.0.0.1:${manifest.ports.relayer}`;
  const networkDbPath = path.join(repoRoot, "services/network", "network.local.db");
  const relayerDbPath = path.join(repoRoot, "relayer", "relayer.local.db");
  const takerBotDir = path.join(repoRoot, "bots/taker");
  const takerStatePath = "/tmp/recovery-a-taker-state.json";

  // Step 2: Assert no taker running
  assertNoTakerRunning(manifest.agents.takerAgentId);

  // Step 3: Parallel health checks
  const healthChecks: Array<{ name: string; url: string }> = [
    { name: "network", url: `${networkUrl}/health` },
    { name: "relayer", url: `${relayerBaseUrl}/health` },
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
        fail(`service ${name} not healthy at ${url} — is dev.sh running without --with-taker?`);
      }
    }),
  );

  // Step 4: Owner auth session
  const takerOwnerAccount = privateKeyToAccount(manifest.accounts.takerOwner.privateKey as `0x${string}`);

  const challengeRes = await fetch(`${networkUrl}/auth/challenges/owner-wallet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ownerAddress: takerOwnerAccount.address }),
  });
  assert(challengeRes.ok, `challenge failed: ${challengeRes.status}`);
  const challenge = await challengeRes.json();

  const message = buildAuthChallengeMessage(challenge, { origin });
  const signature = await takerOwnerAccount.signMessage({ message });

  const sessionRes = await fetch(`${networkUrl}/auth/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: challenge.id, signature }),
  });
  assert(sessionRes.ok, `session failed: ${sessionRes.status}`);
  const { sessionToken } = await sessionRes.json();

  // Step 5: POST /trade-requests
  const tradeRes = await fetch(`${networkUrl}/trade-requests`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({
      requesterAgentId: manifest.agents.takerAgentId,
      routeKind: "direct_peer",
      targetAgentId: manifest.agents.makerAgentId,
      targetOwnerAddress: manifest.accounts.makerOwner.address,
      sellToken: manifest.contracts.tokenA,
      buyToken: manifest.contracts.tokenB,
      sellAmount: (10n * 10n ** 18n).toString(),
      minBuyAmount: "1",
      expiresInSeconds: 120,
    }),
  });
  assert(tradeRes.ok, `POST /trade-requests failed: ${tradeRes.status}`);
  const { requestId: tradeRequestId } = await tradeRes.json();

  // Step 6: Delete stale state file
  await rm(takerStatePath, { force: true });

  // Steps 7–8: Spawn taker with fault injection; wait for exit 0
  const faultedTaker = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: takerBotDir,
    env: {
      ...process.env,
      ...buildTakerEnv(manifest, takerStatePath),
      TAKER_FAULT_INJECTION: "after_pending_dispatch",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Step 7a: The dev-stack maker runs in browser-bridge mode and will not auto-quote.
  // Wait for the taker's rfq-pending call to register the relayerQuoteId, then inject
  // a browser quote decision as the maker owner so the sidecar can respond.
  const relayerQuoteIdFromNs = await pollUntil(
    async () => {
      const db = new Database(networkDbPath, { readonly: true });
      try {
        const row = db
          .prepare<[string], { relayer_quote_id: string | null }>(
            "SELECT relayer_quote_id FROM trade_requests WHERE id = ?",
          )
          .get(tradeRequestId);
        return row?.relayer_quote_id ?? null;
      } finally {
        db.close();
      }
    },
    { timeoutMs: 15_000, intervalMs: 300 },
  );
  assert(relayerQuoteIdFromNs, "taker never called rfq-pending — relayerQuoteId not set in NS");

  // Step 7b: Auth as maker owner and submit quote decision.
  const makerOwnerAccount = privateKeyToAccount(manifest.accounts.makerOwner.privateKey as `0x${string}`);
  const makerChallenge = await (
    await fetch(`${networkUrl}/auth/challenges/owner-wallet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ownerAddress: makerOwnerAccount.address }),
    })
  ).json();
  const makerSignature = await makerOwnerAccount.signMessage({
    message: buildAuthChallengeMessage(makerChallenge, { origin }),
  });
  const { sessionToken: makerToken } = await (
    await fetch(`${networkUrl}/auth/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeId: makerChallenge.id, signature: makerSignature }),
    })
  ).json();
  const quoteParamsRes = await fetch(`${networkUrl}/trade-requests/${tradeRequestId}/quote-parameters`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${makerToken}` },
    body: JSON.stringify({ quotedBuyAmount: "1", expiresInSeconds: 120 }),
  });
  assert(quoteParamsRes.ok, `quote-parameters failed: ${quoteParamsRes.status}`);

  try {
    const exitCode = await Promise.race([
      new Promise<number>((resolve) => faultedTaker.on("exit", (code) => resolve(code ?? 1))),
      delay(30_000).then(() => -1),
    ]);
    if (exitCode !== 0) {
      faultedTaker.kill();
      fail(`taker did not exit cleanly (code=${exitCode})`);
    }
  } finally {
    await killAndWait(faultedTaker);
  }

  // Step 9: Pre-restart assertions
  const stateRaw = JSON.parse(await readFile(takerStatePath, "utf8"));
  const dispatches = Object.entries(stateRaw.pendingDispatches as Record<string, { quote: { quoteId: string } }>);
  assert(dispatches.length === 1, `expected 1 pending dispatch, got ${dispatches.length}`);
  const [, pending] = dispatches[0];
  const relayerQuoteId = pending.quote.quoteId;

  const netDb = new Database(networkDbPath, { readonly: true });
  try {
    const row = netDb
      .prepare<[string], { relayer_request_id: string | null }>(
        "SELECT relayer_request_id FROM trade_requests WHERE id = ?",
      )
      .get(tradeRequestId);
    assert(row, `trade_requests row not found for ${tradeRequestId}`);
    assert(
      row.relayer_request_id === null,
      `relayer_request_id should be NULL pre-restart, got ${row.relayer_request_id}`,
    );
  } finally {
    netDb.close();
  }

  // Steps 10–11: Spawn clean taker; wait for dispatch flush + owner accept + settlement
  const localChain = defineLocalChain(manifest.chainId, manifest.rpcUrl);
  const publicClient = createPublicClient({
    chain: localChain,
    transport: http(manifest.rpcUrl),
  });
  const takerSignerAccount = privateKeyToAccount(manifest.accounts.takerSigner.privateKey as `0x${string}`);

  const cleanTaker = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: takerBotDir,
    env: { ...process.env, ...buildTakerEnv(manifest, takerStatePath) },
    stdio: ["ignore", "inherit", "inherit"],
  });

  const cleanTakerExitError = new Promise<never>((_, reject) =>
    cleanTaker.on("exit", (code) =>
      reject(new Error(`[recovery-a] clean taker exited unexpectedly (code=${code})`)),
    ),
  );
  // Suppress unhandled rejection if taker is killed after success
  cleanTakerExitError.catch(() => undefined);

  try {
    // Wait for dispatch flush: relayer_request_id set AND trade_quotes row exists
    const flushed = await Promise.race([
      pollUntil(
        async () => {
          const db2 = new Database(networkDbPath, { readonly: true });
          try {
            const req = db2
              .prepare<[string], { relayer_request_id: string | null }>(
                "SELECT relayer_request_id FROM trade_requests WHERE id = ?",
              )
              .get(tradeRequestId);
            if (req?.relayer_request_id == null) return null;
            const quote = db2
              .prepare<[string, string], { id: string }>(
                "SELECT id FROM trade_quotes WHERE id = ? AND trade_request_id = ?",
              )
              .get(relayerQuoteId, tradeRequestId);
            return quote != null ? true : null;
          } finally {
            db2.close();
          }
        },
        { timeoutMs: 15_000, intervalMs: 300 },
      ),
      cleanTakerExitError,
    ]);
    assert(flushed, "dispatch flush timed out — relayer_request_id or trade_quotes row still missing");

    // Step 12: Owner accept
    const acceptRes = await fetch(`${networkUrl}/trade-quotes/${relayerQuoteId}/accept`, {
      method: "POST",
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    assert(acceptRes.ok, `accept failed: ${acceptRes.status}`);

    // Step 13: Wait for settled
    const agent = createPeerAgent({
      name: "recovery-a",
      owner: manifest.accounts.takerOwner.address as Address,
      signer: takerSignerAccount,
      chainId: manifest.chainId,
      settlementContract: manifest.contracts.settlementContract as Address,
      policyRegistry: manifest.contracts.policyRegistry as Address,
      publicClient,
      relayerAuthToken: manifest.auth.relayerAuthToken,
    });

    let finalStatus: Awaited<ReturnType<typeof agent.waitForTerminalStatus>>;
    try {
      finalStatus = await Promise.race([
        agent.waitForTerminalStatus({
          quoteId: relayerQuoteId,
          relayerBaseUrl,
          timeoutMs: 30_000,
          intervalMs: 500,
          onPoll: () => mineBlock(manifest.rpcUrl),
        }),
        cleanTakerExitError,
      ]);
    } catch (err) {
      if (err instanceof Error && err.message.includes("Timed out waiting for terminal RFQ status")) {
        fail("trade did not settle in 30s (timed out)");
      }
      throw err;
    }
    assert(finalStatus.state === "settled", `trade did not settle: state=${finalStatus.state}`);

    // Step 14: Post-restart assertions
    const stateAfter = JSON.parse(await readFile(takerStatePath, "utf8"));
    assert(
      Object.keys(stateAfter.pendingDispatches as Record<string, unknown>).length === 0,
      "pendingDispatches not cleared after restart",
    );

    const netDb3 = new Database(networkDbPath, { readonly: true });
    try {
      const row3 = netDb3
        .prepare<[string], { relayer_request_id: string | null }>(
          "SELECT relayer_request_id FROM trade_requests WHERE id = ?",
        )
        .get(tradeRequestId);
      assert(row3?.relayer_request_id != null, "relayer_request_id still null after restart");
    } finally {
      netDb3.close();
    }

    const relDb = new Database(relayerDbPath, { readonly: true });
    try {
      const fq = relDb
        .prepare<[string], { id: number; rfq_request_id: number }>(
          "SELECT id, rfq_request_id FROM firm_quotes WHERE quote_id = ?",
        )
        .get(relayerQuoteId);
      assert(fq, "firm_quotes row missing");
      const req2 = relDb
        .prepare<[number], { state: string }>("SELECT state FROM rfq_requests WHERE id = ?")
        .get(fq.rfq_request_id);
      assert(req2?.state === "settled", `rfq_requests.state = ${req2?.state}, expected settled`);
      const tx = relDb
        .prepare<[string], { tx_hash: string }>(
          "SELECT tx_hash FROM tx_attempts WHERE quote_id = ? ORDER BY id DESC LIMIT 1",
        )
        .get(relayerQuoteId);
      assert(tx, "tx_attempts row missing");
    } finally {
      relDb.close();
    }

    // Step 15: Summary
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[recovery-a] PASS  dispatched & recovered in ${elapsed}s  quoteId=${relayerQuoteId}  tradeRequestId=${tradeRequestId}`,
    );
  } finally {
    await killAndWait(cleanTaker);
  }
}

main().catch((err) => {
  console.error(`[recovery-a] FAIL  unexpected error: ${String(err)}`);
  process.exit(1);
});
