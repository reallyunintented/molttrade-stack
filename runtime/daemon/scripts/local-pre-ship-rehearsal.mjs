import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dir, "../../..");
const manifest = JSON.parse(
  readFileSync(resolve(repoRoot, ".local/local-manifest.json"), "utf8"),
);

const daemonDir = resolve(repoRoot, "runtime/daemon");
const alphaDir = resolve(repoRoot, "alpha");
const auditPath = resolve(daemonDir, ".daemon-audit.jsonl");
const statePath = resolve(daemonDir, ".daemon-state.json");
const summaryPath = resolve(alphaDir, "local-pre-ship.latest.json");

const RELAYER_URL = `http://127.0.0.1:${manifest.ports.relayer}`;
const RELAYER_AUTH_TOKEN = manifest.auth.relayerAuthToken;
const TAKER_OWNER = manifest.accounts.takerOwner.address;
const MAKER_OWNER = manifest.accounts.makerOwner.address;
const TOKEN_A = manifest.contracts.tokenA;
const TOKEN_B = manifest.contracts.tokenB;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function prefixedPipe(stream, label) {
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    for (const line of chunk.split("\n")) {
      if (line.length > 0) {
        console.log(`[${label}] ${line}`);
      }
    }
  });
}

function spawnLogged(label, command, args, options = {}) {
  const proc = spawn(command, args, {
    cwd: options.cwd ?? daemonDir,
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  prefixedPipe(proc.stdout, label);
  prefixedPipe(proc.stderr, label);
  return proc;
}

async function relayerJson(method, path, body) {
  const response = await fetch(`${RELAYER_URL}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${RELAYER_AUTH_TOKEN}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const raw = await response.text();
  const parsed = raw === "" ? null : JSON.parse(raw);

  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status} ${raw}`);
  }

  return parsed;
}

function readAuditEntries() {
  if (!existsSync(auditPath)) return [];
  const content = readFileSync(auditPath, "utf8").trim();
  if (content === "") return [];
  return content
    .split("\n")
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function findAuditEvent(predicate) {
  return readAuditEntries().find(predicate) ?? null;
}

async function waitFor(label, predicate, timeoutMs = 60_000, intervalMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function cleanupSentinels() {
  for (const path of [auditPath, statePath]) {
    if (existsSync(path)) {
      rmSync(path, { force: true });
    }
  }

  for (const entry of readdirSync("/tmp")) {
    if (entry.startsWith("s7-thread-")) {
      rmSync(resolve("/tmp", entry), { force: true });
    }
  }
}

function buildListingBody() {
  const now = Math.floor(Date.now() / 1000);
  return {
    ownerAddress: MAKER_OWNER,
    direction: "sell",
    sellToken: TOKEN_B,
    buyToken: TOKEN_A,
    sizeMin: "10000000000000000000",
    sizeMax: "1000000000000000000000",
    priceMode: {
      type: "fixed_ratio",
      ratio: "1",
    },
    visibilityScope: "public",
    maxDeadlineSeconds: 300,
    expiresAt: now + 3600,
  };
}

function buildThreadBody(listingId) {
  const now = Math.floor(Date.now() / 1000);
  return {
    listingId,
    initiatorAddress: TAKER_OWNER,
    expiresAt: now + 300,
  };
}

function buildTakerOfferBody() {
  const now = Math.floor(Date.now() / 1000);
  return {
    fromAddress: TAKER_OWNER,
    sellToken: TOKEN_A,
    buyToken: TOKEN_B,
    sellAmount: "100000000000000000000",
    minBuyAmount: "100000000000000000000",
    deadline: now + 240,
    expiresAt: now + 240,
  };
}

async function main() {
  mkdirSync(alphaDir, { recursive: true });
  cleanupSentinels();

  const daemon = spawnLogged(
    "daemon",
    process.execPath,
    ["--import", "tsx", "src/main.ts"],
    {
      cwd: daemonDir,
      env: {
        ...process.env,
        DOTENV_CONFIG_PATH: ".env.local",
        RFQ_ENABLED: "false",
        MARKETPLACE_ENABLED: "true",
        MARKETPLACE_POLL_INTERVAL_MS: "1000",
        INTERVAL_MS: "1000",
        DECISION_ENGINE: "command",
        DECISION_COMMAND: "node ./scripts/session7-decision.mjs",
      },
    },
  );
  const autoMakerSign = spawnLogged("maker-sign", "node", ["scripts/auto-maker-sign.mjs"], {
    cwd: daemonDir,
    env: process.env,
  });
  const autoMakerAccept = spawnLogged("maker-accept", "node", ["scripts/auto-maker-accept.mjs"], {
    cwd: daemonDir,
    env: process.env,
  });

  const children = [daemon, autoMakerSign, autoMakerAccept];
  const stopChildren = async () => {
    for (const child of children) {
      if (child.exitCode === null && !child.killed) {
        child.kill("SIGTERM");
      }
    }
    await Promise.all(
      children.map(
        (child) =>
          new Promise((resolve) => {
            if (child.exitCode !== null) return resolve();

            const finish = () => resolve();
            const forceKill = setTimeout(() => {
              if (child.exitCode === null && !child.killed) {
                child.kill("SIGKILL");
              }
            }, 2_000);
            const giveUp = setTimeout(finish, 5_000);

            child.once("exit", () => {
              clearTimeout(forceKill);
              clearTimeout(giveUp);
              resolve();
            });
          }),
      ),
    );
  };

  try {
    await sleep(3_000);

    const blockedListing = await relayerJson("POST", "/marketplace/listings", buildListingBody());
    const blockedThread = await relayerJson("POST", "/marketplace/threads", buildThreadBody(blockedListing.id));

    const blockedEvent = await waitFor(
      "marketplace guardrail block",
      async () =>
        findAuditEvent(
          (entry) =>
            entry.event === "marketplace_offer_guardrail_blocked" &&
            entry.threadId === blockedThread.id &&
            Array.isArray(entry.violations) &&
            entry.violations.some((violation) => violation.code === "price_deviation_exceeded"),
        ),
      90_000,
    );

    const settledListing = await relayerJson("POST", "/marketplace/listings", buildListingBody());
    const settledThread = await relayerJson("POST", "/marketplace/threads", buildThreadBody(settledListing.id));
    const seededOffer = await relayerJson(
      "POST",
      `/marketplace/threads/${settledThread.id}/offers`,
      buildTakerOfferBody(),
    );

    await waitFor(
      "counterparty offer acceptance",
      async () => {
        const threadDetail = await relayerJson("GET", `/marketplace/threads/${settledThread.id}`);
        return threadDetail?.offer?.id === seededOffer.id && threadDetail.offer.status === "accepted"
          ? threadDetail.offer
          : null;
      },
      60_000,
    );

    const createdEvent = await waitFor(
      "marketplace handoff creation",
      async () =>
        findAuditEvent(
          (entry) =>
            entry.event === "marketplace_handoff_created" &&
            entry.threadId === settledThread.id &&
            entry.offerId === seededOffer.id,
        ),
      60_000,
    );

    const signedEvent = await waitFor(
      "marketplace handoff signature",
      async () =>
        findAuditEvent(
          (entry) =>
            entry.event === "marketplace_handoff_signed" &&
            entry.threadId === settledThread.id &&
            entry.handoffId === createdEvent.handoffId,
        ),
      60_000,
    );

    const settledHandoff = await waitFor(
      "marketplace handoff settlement",
      async () => {
        const handoff = await relayerJson(
          "GET",
          `/marketplace/handoffs?threadId=${encodeURIComponent(settledThread.id)}`,
        );
        return handoff?.status === "settled" ? handoff : null;
      },
      90_000,
    );

    const summary = {
      generatedAt: new Date().toISOString(),
      guardrailThreadId: blockedThread.id,
      guardrailListingId: blockedListing.id,
      guardrailEvent: {
        event: blockedEvent.event,
        violations: blockedEvent.violations,
      },
      settledThreadId: settledThread.id,
      settledListingId: settledListing.id,
      acceptedOfferId: seededOffer.id,
      handoffId: createdEvent.handoffId,
      settlementTxHash: settledHandoff.settlementTxHash,
      signedSide: signedEvent.side,
      daemonAuditLogPath: auditPath,
    };

    writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(`[local-pre-ship] wrote summary: ${summaryPath}`);
  } finally {
    await stopChildren();
  }
}

main().catch((error) => {
  console.error(`[local-pre-ship] FAIL ${error.message}`);
  process.exit(1);
});
