// Opens marketplace threads against available public listings on behalf of the taker.
// Bridges the listing_match → thread_reply_needed gap (listing_match is unsupported in daemon).
// Usage: node scripts/auto-thread-opener.mjs [--once]
//   --once  open threads for all current listings without a thread, then exit

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"),
);

const RELAYER_URL = `http://127.0.0.1:${manifest.ports.relayer}`;
const TAKER_AUTH_TOKEN = "184860d75b5bdd324743ab30748f4bd5cabf878bb6214a2782436b067ab1961a";
const TAKER_OWNER = manifest.accounts.takerOwner.address;

const RUN_ONCE = process.argv.includes("--once");

async function relayerGet(path) {
  const res = await fetch(`${RELAYER_URL}${path}`, {
    headers: { Authorization: `Bearer ${TAKER_AUTH_TOKEN}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GET ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

async function relayerPost(path, body) {
  const res = await fetch(`${RELAYER_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TAKER_AUTH_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

const opened = new Set();

async function poll() {
  // Get all public active listings
  const { listings } = await relayerGet("/marketplace/listings?status=active&visibilityScope=public");
  if (!listings || listings.length === 0) {
    return;
  }

  // Get existing threads where taker is a participant
  const { threads } = await relayerGet(`/marketplace/threads?participantAddress=${TAKER_OWNER}`);
  const TERMINAL_STATUSES = new Set(["expired", "settled", "rejected", "closed_lost"]);
  const threadedListingIds = new Set(
    (threads ?? [])
      .filter((t) => !TERMINAL_STATUSES.has(t.lifecycleState ?? t.status))
      .map((t) => t.listingId),
  );

  const toOpen = listings.filter(
    (l) =>
      l.ownerAddress.toLowerCase() !== TAKER_OWNER.toLowerCase() &&
      !threadedListingIds.has(l.id) &&
      !opened.has(l.id),
  );

  for (const listing of toOpen) {
    try {
      const now = Math.floor(Date.now() / 1000);
      const thread = await relayerPost("/marketplace/threads", {
        listingId: listing.id,
        initiatorAddress: TAKER_OWNER,
        expiresAt: now + Math.min(listing.maxDeadlineSeconds ?? 300, 300),
      });
      console.log(
        `[auto-thread-opener] opened thread=${thread.id} for listing=${listing.id} (${listing.priceMode.type})`,
      );
      opened.add(listing.id);
    } catch (err) {
      if (err.message.includes("409") || err.message.includes("already")) {
        opened.add(listing.id);
      } else {
        console.error(`[auto-thread-opener] error opening thread for listing=${listing.id}: ${err.message}`);
      }
    }
  }
}

if (RUN_ONCE) {
  await poll();
} else {
  console.log(`[auto-thread-opener] polling ${RELAYER_URL} as taker ${TAKER_OWNER}`);
  await poll();
  setInterval(poll, 2000);
}
