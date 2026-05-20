import { readFile, rm } from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";
import { createPublicClient, defineChain, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { createBoundedQuoteStrategy, createPeerAgent } from "../src/peer/agent.js";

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

const ISOLATED_RELAYER_PORT = 3099;

function fail(reason: string): never {
  console.error(`[recovery-c] FAIL  ${reason}`);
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

async function waitForRelayerHealth(
  port: number,
  opts: { timeoutMs: number; intervalMs: number },
): Promise<void> {
  const deadline = Date.now() + opts.timeoutMs;
  const url = `http://127.0.0.1:${port}/health`;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await delay(opts.intervalMs);
  }
  fail(`isolated relayer at port ${port} did not become healthy in ${opts.timeoutMs}ms`);
}

async function waitForPortFree(
  port: number,
  opts: { timeoutMs: number; intervalMs: number },
): Promise<void> {
  const deadline = Date.now() + opts.timeoutMs;
  while (Date.now() < deadline) {
    const free = await new Promise<boolean>((resolve) => {
      const srv = createServer();
      srv.once("error", () => resolve(false));
      srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
    });
    if (free) return;
    await delay(opts.intervalMs);
  }
  fail(`port ${port} did not become free in ${opts.timeoutMs}ms`);
}

function buildIsolatedRelayerEnv(
  manifest: LocalManifest,
  dbPath: string,
  faultInjection?: string,
): Record<string, string> {
  const env: Record<string, string> = {
    RPC_URL: manifest.rpcUrl,
    RELAYER_PRIVATE_KEY: manifest.accounts.deployer.privateKey,
    SETTLEMENT_CONTRACT: manifest.contracts.settlementContract,
    POLICY_REGISTRY: manifest.contracts.policyRegistry,
    PEER_URLS: `${manifest.accounts.makerOwner.address.toLowerCase()}=http://127.0.0.1:${manifest.ports.maker}`,
    MM_ALLOWLIST: manifest.accounts.makerOwner.address.toLowerCase(),
    TOKEN_ALLOWLIST: `${manifest.contracts.tokenA.toLowerCase()},${manifest.contracts.tokenB.toLowerCase()}`,
    CHAIN_ID: String(manifest.chainId),
    PORT: String(ISOLATED_RELAYER_PORT),
    DATABASE_URL: dbPath,
    CLOCK_GRACE_SECONDS: "30",
    FINALITY_BLOCKS: "0",
    GAS_BUMP_THRESHOLD_MS: "999999999",
    TX_MAX_LIFETIME_MS: "999999999",
    RELAYER_AUTH_TOKEN: manifest.auth.relayerAuthToken,
    MAKER_AUTH_TOKEN: manifest.auth.makerAuthToken,
  };
  if (faultInjection != null) {
    env.RELAYER_FAULT_INJECTION = faultInjection;
  }
  return env;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const startedAt = Date.now();

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../..");
  const manifestPath = path.join(repoRoot, ".local", "local-manifest.json");
  const relayerDir = path.join(repoRoot, "relayer");

  // Step 1: Load manifest
  let manifest: LocalManifest;
  try {
    const raw = await readFile(manifestPath, "utf8");
    manifest = JSON.parse(raw) as LocalManifest;
  } catch {
    fail("manifest not found at .local/local-manifest.json — run: cd relayer && npm run local:bootstrap");
  }

  // Step 2: Health checks (confirm dev stack is up)
  const healthChecks: Array<{ name: string; url: string }> = [
    { name: "relayer", url: `http://127.0.0.1:${manifest.ports.relayer}/health` },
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

  // Step 3: Create temp dir for isolated relayer DB
  const tempDir = mkdtempSync(path.join(tmpdir(), "molttrade-recovery-c-"));
  const tempDbPath = path.join(tempDir, "relayer.db");

  // Step 4: Delete stale DB from prior run (mkdtempSync guarantees unique dir,
  //         but explicit cleanup is good hygiene)
  await rm(tempDbPath, { force: true });

  const isolatedRelayerUrl = `http://127.0.0.1:${ISOLATED_RELAYER_PORT}`;
  const localChain = defineLocalChain(manifest.chainId, manifest.rpcUrl);
  const publicClient = createPublicClient({
    chain: localChain,
    transport: http(manifest.rpcUrl),
  });
  const takerSignerAccount = privateKeyToAccount(
    manifest.accounts.takerSigner.privateKey as `0x${string}`,
  );
  const makerSignerAccount = privateKeyToAccount(
    manifest.accounts.makerSigner.privateKey as `0x${string}`,
  );

  // Steps 5–8: Spawn faulted relayer, trade, wait for fault exit
  const faultedRelayer = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: relayerDir,
    env: {
      ...process.env,
      ...buildIsolatedRelayerEnv(manifest, tempDbPath, "after_submit_before_watcher"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let firmQuoteQuoteId: string;

  try {
    // Step 6: Wait for isolated relayer to become healthy
    await waitForRelayerHealth(ISOLATED_RELAYER_PORT, { timeoutMs: 15_000, intervalMs: 200 });

    // Step 7: Initiate trade against isolated relayer
    const agent = createPeerAgent({
      name: "recovery-c",
      owner: manifest.accounts.takerOwner.address as Address,
      signer: takerSignerAccount,
      chainId: manifest.chainId,
      settlementContract: manifest.contracts.settlementContract as Address,
      policyRegistry: manifest.contracts.policyRegistry as Address,
      publicClient,
      relayerAuthToken: manifest.auth.relayerAuthToken,
    });

    // Build RFQ request and submit to isolated relayer
    const sellAmount = 10n * 10n ** 18n;
    const minBuyAmount = 1n;
    const makerOwner = manifest.accounts.makerOwner.address as Address;

    const request = await agent.createRFQRequest({
      relayerBaseUrl: isolatedRelayerUrl,
      targetPeer: makerOwner,
      sellToken: manifest.contracts.tokenA as Address,
      buyToken: manifest.contracts.tokenB as Address,
      sellAmount,
      minBuyAmount,
    });

    let rfqStatus: Awaited<ReturnType<typeof agent.requestQuote>>;
    try {
      rfqStatus = await agent.requestQuote(request, isolatedRelayerUrl, makerOwner);
    } catch (err) {
      fail(`requestQuote failed: ${String(err)}`);
    }
    assert(
      rfqStatus.state === "pending_quote",
      `expected pending_quote after requestQuote, got "${rfqStatus.state}"`,
    );

    // Build maker quote in-process and POST directly to isolated relayer.
    // The sidecar only polls the main relayer — it will never see this isolated
    // relayer's pending RFQs, so we drive the maker side here.
    const makerAgent = createPeerAgent({
      name: "recovery-c-maker",
      owner: makerOwner,
      signer: makerSignerAccount,
      chainId: manifest.chainId,
      settlementContract: manifest.contracts.settlementContract as Address,
      policyRegistry: manifest.contracts.policyRegistry as Address,
      publicClient,
      quoteStrategy: createBoundedQuoteStrategy({
        allowedCounterparties: [manifest.accounts.takerOwner.address as Address],
        allowedSellTokens: [manifest.contracts.tokenB as Address],
        allowedBuyTokens: [manifest.contracts.tokenA as Address],
      }),
    });

    let mmFirmQuote: Awaited<ReturnType<typeof makerAgent.buildMakerQuote>>;
    try {
      mmFirmQuote = await makerAgent.buildMakerQuote(request);
    } catch (err) {
      fail(`buildMakerQuote failed: ${String(err)}`);
    }
    assert(mmFirmQuote != null, "makerAgent.buildMakerQuote returned null — quote strategy declined");

    const respondRes = await fetch(
      `${isolatedRelayerUrl}/mm/rfq/${rfqStatus.quoteId}/respond`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${manifest.auth.makerAuthToken}`,
        },
        body: JSON.stringify(mmFirmQuote),
      },
    );
    assert(
      respondRes.ok,
      `POST /mm/rfq/${rfqStatus.quoteId}/respond failed: ${respondRes.status}`,
    );

    let firmQuote: Awaited<ReturnType<typeof agent.waitForFirmQuote>>;
    try {
      firmQuote = await agent.waitForFirmQuote(rfqStatus.quoteId, isolatedRelayerUrl, 15_000, 300);
    } catch (err) {
      fail(`waitForFirmQuote failed: ${String(err)}`);
    }

    const acceptedQuote = await agent.buildAcceptedQuote(request, firmQuote);
    try {
      await agent.acceptQuote(acceptedQuote, isolatedRelayerUrl);
    } catch (err) {
      fail(`acceptQuote failed: ${String(err)}`);
    }

    firmQuoteQuoteId = firmQuote.quoteId;

    // Step 8: Wait for faulted relayer to exit with code 0 (fault fires after submit)
    const exitCode = await Promise.race([
      new Promise<number>((resolve) => faultedRelayer.on("exit", (code) => resolve(code ?? 1))),
      delay(30_000).then(() => -1),
    ]);
    if (exitCode !== 0) {
      faultedRelayer.kill();
      fail(`faulted relayer did not exit cleanly (code=${exitCode})`);
    }
  } finally {
    await killAndWait(faultedRelayer);
  }

  // Step 9: Pre-restart assertions
  const preDb = new Database(tempDbPath, { readonly: true });
  let capturedTxHash: string;
  try {
    const fq = preDb
      .prepare<[string], { id: number; rfq_request_id: number }>(
        "SELECT id, rfq_request_id FROM firm_quotes WHERE quote_id = ?",
      )
      .get(firmQuoteQuoteId);
    assert(fq, "firm_quotes row missing pre-restart");

    const req = preDb
      .prepare<[number], { state: string }>("SELECT state FROM rfq_requests WHERE id = ?")
      .get(fq.rfq_request_id);
    assert(req?.state === "submitted",
      `rfq_requests.state should be "submitted" pre-restart, got "${req?.state}"`);

    const txCountPre = preDb
      .prepare<[string], { count: number }>(
        "SELECT COUNT(*) as count FROM tx_attempts WHERE quote_id = ?",
      )
      .get(firmQuoteQuoteId);
    assert(txCountPre?.count === 1,
      `expected exactly 1 tx_attempt pre-restart, got ${txCountPre?.count}`);

    const tx = preDb
      .prepare<[string], { tx_hash: string; submitted_at: number | null }>(
        "SELECT tx_hash, submitted_at FROM tx_attempts WHERE quote_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(firmQuoteQuoteId);
    assert(tx, "tx_attempts row missing pre-restart");
    assert(tx.submitted_at != null, "tx_attempts.submitted_at should be set pre-restart");
    capturedTxHash = tx.tx_hash;
  } finally {
    preDb.close();
  }

  // Steps 10–12: Spawn clean relayer, wait for settled
  // Wait for port to be released before the clean relayer tries to bind it.
  await waitForPortFree(ISOLATED_RELAYER_PORT, { timeoutMs: 5_000, intervalMs: 100 });

  const cleanRelayer = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: relayerDir,
    env: {
      ...process.env,
      ...buildIsolatedRelayerEnv(manifest, tempDbPath),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const cleanRelayerStderr: string[] = [];
  cleanRelayer.stderr?.on("data", (chunk: Buffer) => cleanRelayerStderr.push(chunk.toString()));

  const cleanRelayerExitError = new Promise<never>((_, reject) =>
    cleanRelayer.on("exit", (code) => {
      const detail = cleanRelayerStderr.join("").trim();
      reject(new Error(
        `[recovery-c] clean relayer exited unexpectedly (code=${code})${detail ? `\n${detail}` : ""}`,
      ));
    }),
  );
  // Suppress unhandled rejection if clean relayer is killed after success
  cleanRelayerExitError.catch(() => undefined);

  try {
    // Step 11: Wait for clean relayer to be healthy (recoverIncompleteFlows has run by then)
    await Promise.race([
      waitForRelayerHealth(ISOLATED_RELAYER_PORT, { timeoutMs: 15_000, intervalMs: 200 }),
      cleanRelayerExitError,
    ]);

    // Step 12: Wait for terminal settled status
    const agent2 = createPeerAgent({
      name: "recovery-c-check",
      owner: manifest.accounts.takerOwner.address as Address,
      signer: takerSignerAccount,
      chainId: manifest.chainId,
      settlementContract: manifest.contracts.settlementContract as Address,
      policyRegistry: manifest.contracts.policyRegistry as Address,
      publicClient,
      relayerAuthToken: manifest.auth.relayerAuthToken,
    });

    let finalStatus: Awaited<ReturnType<typeof agent2.waitForTerminalStatus>>;
    try {
      finalStatus = await Promise.race([
        agent2.waitForTerminalStatus({
          quoteId: firmQuoteQuoteId,
          relayerBaseUrl: isolatedRelayerUrl,
          timeoutMs: 30_000,
          intervalMs: 500,
          onPoll: () => mineBlock(manifest.rpcUrl),
        }),
        cleanRelayerExitError,
      ]);
    } catch (err) {
      if (err instanceof Error && err.message.includes("Timed out waiting for terminal RFQ status")) {
        fail("trade did not settle in 30s (timed out)");
      }
      throw err;
    }
    assert(finalStatus.state === "settled",
      `trade did not settle: state=${finalStatus.state}`);

    // Step 13: Post-restart assertions
    const postDb = new Database(tempDbPath, { readonly: true });
    try {
      const fqPost = postDb
        .prepare<[string], { rfq_request_id: number }>(
          "SELECT rfq_request_id FROM firm_quotes WHERE quote_id = ?",
        )
        .get(firmQuoteQuoteId);
      assert(fqPost, "firm_quotes row missing post-restart");

      const reqPost = postDb
        .prepare<[number], { state: string }>("SELECT state FROM rfq_requests WHERE id = ?")
        .get(fqPost.rfq_request_id);
      assert(reqPost?.state === "settled",
        `rfq_requests.state = "${reqPost?.state}", expected "settled"`);

      const txCount = postDb
        .prepare<[string], { count: number }>(
          "SELECT COUNT(*) as count FROM tx_attempts WHERE quote_id = ?",
        )
        .get(firmQuoteQuoteId);
      assert(txCount?.count === 1,
        `expected exactly 1 tx_attempt (no re-submission), got ${txCount?.count}`);

      const txPost = postDb
        .prepare<[string], { tx_hash: string }>(
          "SELECT tx_hash FROM tx_attempts WHERE quote_id = ? ORDER BY id DESC LIMIT 1",
        )
        .get(firmQuoteQuoteId);
      assert(txPost?.tx_hash === capturedTxHash,
        `tx_hash changed after restart: ${txPost?.tx_hash} != ${capturedTxHash}`);
    } finally {
      postDb.close();
    }

    // Step 14: Cleanup temp dir (intentionally inside try — on failure the db is
    //          preserved at tempDir for post-mortem inspection)
    rmSync(tempDir, { recursive: true, force: true });

    // Step 15: Summary
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `[recovery-c] PASS  submitted & recovered in ${elapsed}s  quoteId=${firmQuoteQuoteId}  txHash=${capturedTxHash}`,
    );
  } finally {
    await killAndWait(cleanRelayer);
  }
}

main().catch((err) => {
  console.error(`[recovery-c] FAIL  unexpected error: ${String(err)}`);
  process.exit(1);
});
