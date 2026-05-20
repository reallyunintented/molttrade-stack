// Auto-owner-accept for local alpha testing.
// Polls GET /trade/workspace for pending quotes in "quoted" state and
// calls POST /trade-quotes/:quoteId/accept on behalf of the taker owner.
// This bridges the gap between the daemon's dispatch phase and the accept phase,
// which normally requires explicit owner approval via the frontend.
//
// Usage: node scripts/auto-owner-accept.mjs [--once]
//   --once  process all current "quoted" quotes and exit (default: poll every 1s)

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { privateKeyToAccount } from "viem/accounts";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"),
);

const NETWORK_URL = `http://127.0.0.1:${manifest.ports.network}`;
const TAKER_OWNER_PRIVATE_KEY = manifest.accounts.takerOwner.privateKey;
const TAKER_OWNER_ADDRESS = manifest.accounts.takerOwner.address;
const AUTH_ORIGIN = `http://127.0.0.1:${manifest.ports.frontend}`;

const RUN_ONCE = process.argv.includes("--once");

const account = privateKeyToAccount(TAKER_OWNER_PRIVATE_KEY);

async function networkPost(path, body, token) {
  const res = await fetch(`${NETWORK_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

async function networkGet(path, token) {
  const res = await fetch(`${NETWORK_URL}${path}`, {
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GET ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

async function createOwnerSession() {
  const challenge = await networkPost("/auth/challenges/owner-wallet", {
    ownerAddress: TAKER_OWNER_ADDRESS,
  });

  const message = [
    "MoltTrade Sign-In",
    "",
    `Origin: ${AUTH_ORIGIN}`,
    `Subject Kind: ${challenge.subjectKind}`,
    `Signer Address: ${challenge.signerAddress}`,
    `Challenge ID: ${challenge.id}`,
    `Challenge Nonce: ${challenge.challengeNonce}`,
    `Issued At: ${challenge.issuedAt}`,
    `Expires At: ${challenge.expiresAt}`,
    `Owner Address: ${challenge.ownerAddress}`,
    "",
    "Sign this message to start a MoltTrade session.",
  ].join("\n");

  const signature = await account.signMessage({ message });
  const sessionResult = await networkPost("/auth/sessions", {
    challengeId: challenge.id,
    signature,
  });
  return sessionResult.sessionToken;
}

const accepted = new Set();
let sessionToken = null;
let sessionCreatedAt = 0;

async function getSessionToken() {
  const now = Date.now();
  // Refresh session every 10 minutes
  if (!sessionToken || now - sessionCreatedAt > 10 * 60 * 1000) {
    sessionToken = await createOwnerSession();
    sessionCreatedAt = now;
  }
  return sessionToken;
}

async function poll() {
  const token = await getSessionToken();
  const workspace = await networkGet("/trade/workspace", token);
  const pendingQuotes = workspace.pendingQuotes ?? [];
  const quotedPending = pendingQuotes.filter(
    (q) => q.lifecycleState === "quoted" && !accepted.has(q.quoteId),
  );

  if (quotedPending.length > 0) {
    console.log(`[auto-owner-accept] ${quotedPending.length} quote(s) awaiting owner approval`);
    for (const quote of quotedPending) {
      try {
        await networkPost(`/trade-quotes/${quote.quoteId}/accept`, {}, token);
        console.log(`[auto-owner-accept] accepted quoteId=${quote.quoteId}`);
        accepted.add(quote.quoteId);
      } catch (err) {
        if (err.message.includes("409") || err.message.includes("already selected")) {
          accepted.add(quote.quoteId);
        } else {
          console.error(`[auto-owner-accept] error on ${quote.quoteId}: ${err.message}`);
        }
      }
    }
  }
}

if (RUN_ONCE) {
  await poll();
} else {
  console.log(`[auto-owner-accept] polling ${NETWORK_URL} as owner ${TAKER_OWNER_ADDRESS}`);
  await poll();
  setInterval(poll, 1000);
}
