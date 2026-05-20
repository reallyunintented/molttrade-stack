// Creates a negotiable marketplace listing from the maker owner.
// Reads config from .local/local-manifest.json and bots/maker/.env.local.
// Usage: node scripts/seed-marketplace-listing.mjs [--fixed-ratio <ratio>]
//   --fixed-ratio 1.05   create fixed_ratio listing with given ratio (default: negotiable)
//
// Prints the created listing ID.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"),
);

const RELAYER_URL = `http://127.0.0.1:${manifest.ports.relayer}`;
// The relayer uses a single shared auth token for all /marketplace/* routes.
const RELAYER_AUTH_TOKEN = "184860d75b5bdd324743ab30748f4bd5cabf878bb6214a2782436b067ab1961a";
const MAKER_OWNER = manifest.accounts.makerOwner.address;
// Maker has tokenB (2000), taker has tokenA (1000)
// Listing: maker sells tokenB, buys tokenA
const TOKEN_A = manifest.contracts.tokenA; // taker has this; maker wants this
const TOKEN_B = manifest.contracts.tokenB; // maker has this; maker sells this

const ratioArg = process.argv.indexOf("--fixed-ratio");
const priceMode =
  ratioArg !== -1
    ? { type: "fixed_ratio", ratio: process.argv[ratioArg + 1] }
    : { type: "negotiable" };

const now = Math.floor(Date.now() / 1000);

const body = {
  ownerAddress: MAKER_OWNER,
  direction: "sell",            // maker is selling tokenB (what maker has)
  sellToken: TOKEN_B,
  buyToken: TOKEN_A,
  sizeMin: "10000000000000000000",   // 10 tokens
  sizeMax: "1000000000000000000000", // 1000 tokens
  priceMode,
  visibilityScope: "public",
  maxDeadlineSeconds: 300,
  expiresAt: now + 3600,            // listing valid for 1 hour
};

const res = await fetch(`${RELAYER_URL}/marketplace/listings`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${RELAYER_AUTH_TOKEN}`,
  },
  body: JSON.stringify(body),
});

if (!res.ok) {
  const text = await res.text();
  console.error(`Failed to create listing: ${res.status} ${text}`);
  process.exit(1);
}

const listing = await res.json();
console.log(`listing created: id=${listing.id} priceMode=${JSON.stringify(listing.priceMode)}`);
console.log(`  sellToken=${listing.sellToken} buyToken=${listing.buyToken}`);
console.log(`  sizeMin=${listing.sizeMin} sizeMax=${listing.sizeMax}`);
