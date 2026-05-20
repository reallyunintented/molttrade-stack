// Accepts taker offers on behalf of the maker.
// Polls for open threads where the maker is a participant and an offer is pending.
// Usage: node scripts/auto-maker-accept.mjs [--once]

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"),
);

const RELAYER_URL = `http://127.0.0.1:${manifest.ports.relayer}`;
const MAKER_AUTH_TOKEN = "184860d75b5bdd324743ab30748f4bd5cabf878bb6214a2782436b067ab1961a";
const MAKER_OWNER = manifest.accounts.makerOwner.address;

const RUN_ONCE = process.argv.includes("--once");

async function relayerGet(path) {
  const res = await fetch(`${RELAYER_URL}${path}`, {
    headers: { Authorization: `Bearer ${MAKER_AUTH_TOKEN}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GET ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

async function relayerPost(path, body = {}) {
  const res = await fetch(`${RELAYER_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${MAKER_AUTH_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST ${path} → ${res.status}: ${text}`);
  }
  return res.json();
}

const accepted = new Set();

async function poll() {
  // quoted = thread has a pending offer waiting for maker acceptance
  const { threads } = await relayerGet(
    `/marketplace/threads?participantAddress=${MAKER_OWNER}&status=quoted`,
  );
  if (!threads || threads.length === 0) return;

  for (const thread of threads) {
    let full;
    try {
      full = await relayerGet(`/marketplace/threads/${thread.id}`);
    } catch (err) {
      console.error(`[auto-maker-accept] error fetching thread ${thread.id}: ${err.message}`);
      continue;
    }

    const offer = full.offer;
    if (!offer || offer.status !== "pending" || accepted.has(offer.id)) continue;

    try {
      await relayerPost(`/marketplace/threads/${thread.id}/offers/${offer.id}/accept`);
      console.log(
        `[auto-maker-accept] accepted offer=${offer.id} in thread=${thread.id}`,
      );
      accepted.add(offer.id);
    } catch (err) {
      if (err.message.includes("409") || err.message.includes("already")) {
        accepted.add(offer.id);
      } else {
        console.error(
          `[auto-maker-accept] error accepting offer=${offer.id}: ${err.message}`,
        );
      }
    }
  }
}

if (RUN_ONCE) {
  await poll();
} else {
  console.log(`[auto-maker-accept] polling ${RELAYER_URL} as maker ${MAKER_OWNER}`);
  await poll();
  setInterval(poll, 1000);
}
