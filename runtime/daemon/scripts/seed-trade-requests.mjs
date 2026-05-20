// Seed N trade requests into the network service so the daemon has dispatch_request opportunities.
// Usage: node scripts/seed-trade-requests.mjs [count=5]
//
// Reads connection details from the local manifest at ../../.local/local-manifest.json.
// Uses the taker owner key to authenticate via SIWE, then POSTs trade requests.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { privateKeyToAccount } from "viem/accounts";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"),
);

const NETWORK_URL = `http://127.0.0.1:${manifest.ports.network}`;
const TAKER_PRIVATE_KEY = manifest.accounts.takerOwner.privateKey;
const TAKER_OWNER_ADDRESS = manifest.accounts.takerOwner.address;
const TAKER_AGENT_ID = manifest.agents.takerAgentId;
const MAKER_AGENT_ID = manifest.agents.makerAgentId;
const SELL_TOKEN = manifest.contracts.tokenA;
const BUY_TOKEN = manifest.contracts.tokenB;
const COUNT = parseInt(process.argv[2] ?? "5", 10);

const account = privateKeyToAccount(TAKER_PRIVATE_KEY);

async function post(path, body, token) {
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

// 1. Get owner challenge
const challenge = await post("/auth/challenges/owner-wallet", {
  ownerAddress: TAKER_OWNER_ADDRESS,
});
console.log(`challenge: ${challenge.id}`);

// 2. Build SIWE-style message and sign (EIP-191 personal_sign)
const message = [
  "MoltTrade Sign-In",
  "",
  `Origin: http://127.0.0.1:5173`,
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

// 3. Consume challenge → owner session
const sessionResult = await post("/auth/sessions", {
  challengeId: challenge.id,
  signature,
});
const token = sessionResult.sessionToken;
console.log(`owner session: ${sessionResult.session.id}`);

// 4. Create N trade requests
const now = Math.floor(Date.now() / 1000);
for (let i = 0; i < COUNT; i++) {
  const result = await post(
    "/trade-requests",
    {
      requesterAgentId: TAKER_AGENT_ID,
      targetAgentId: MAKER_AGENT_ID,
      targetOwnerAddress: manifest.accounts.makerOwner.address,
      routeKind: "direct_peer",
      sellToken: SELL_TOKEN,
      buyToken: BUY_TOKEN,
      sellAmount: "100000000000000000000",
      minBuyAmount: "95000000000000000000",
      expiresInSeconds: 300,
    },
    token,
  );
  console.log(`trade request ${i + 1}/${COUNT}: ${result.id}`);
}

console.log(`\nSeeded ${COUNT} trade requests. Daemon should see dispatch_request opportunities now.`);
