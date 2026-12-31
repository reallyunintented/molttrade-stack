// Syncs the taker's on-chain policy nonce with the network service after session5-setup.mjs
// updated the policy to include tokenC.
// Must be run after any setPolicy tx that changes the policy nonce.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"));

const NETWORK_URL = "http://127.0.0.1:4001";
const NETWORK_ORIGIN = "http://127.0.0.1:5173";
const POLICY_REGISTRY = manifest.contracts.policyRegistry;
const TAKER_OWNER = manifest.accounts.takerOwner.address;
const TAKER_OWNER_PK = manifest.accounts.takerOwner.privateKey;
const TAKER_SIGNER = manifest.accounts.takerSigner.address;
const TAKER_AGENT_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN_A = manifest.contracts.tokenA;
const TOKEN_B = manifest.contracts.tokenB;
const TOKEN_C = process.env.TOKEN_C_ADDRESS ?? "0x610178da211fef7d417bc0e6fed39f05609ad788";

const chain = {
  id: manifest.chainId,
  name: "local",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [manifest.rpcUrl] } },
};
const publicClient = createPublicClient({ chain, transport: http(manifest.rpcUrl) });

// Read current policy nonce from chain
const policyNonce = await publicClient.readContract({
  address: POLICY_REGISTRY,
  abi: [{ name: "policyNonce", type: "function", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }], stateMutability: "view" }],
  functionName: "policyNonce",
  args: [TAKER_OWNER],
});
console.log("On-chain policy nonce:", policyNonce.toString());

// Owner sign-in
function buildChallengeMessage(challenge) {
  const lines = [
    "MoltTrade Sign-In",
    "",
    `Origin: ${NETWORK_ORIGIN}`,
    `Subject Kind: ${challenge.subjectKind}`,
    `Signer Address: ${challenge.signerAddress}`,
    `Challenge ID: ${challenge.id}`,
    `Challenge Nonce: ${challenge.challengeNonce}`,
    `Issued At: ${challenge.issuedAt}`,
    `Expires At: ${challenge.expiresAt}`,
    `Owner Address: ${challenge.ownerAddress}`,
    "",
    "Sign this message to start a MoltTrade session.",
  ];
  return lines.join("\n");
}

const challengeRes = await fetch(`${NETWORK_URL}/auth/challenges/owner-wallet`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ ownerAddress: TAKER_OWNER }),
});
if (!challengeRes.ok) throw new Error(`Challenge HTTP ${challengeRes.status}: ${await challengeRes.text()}`);
const challenge = await challengeRes.json();

const account = privateKeyToAccount(TAKER_OWNER_PK);
const message = buildChallengeMessage(challenge);
const signature = await account.signMessage({ message });

const sessionRes = await fetch(`${NETWORK_URL}/auth/sessions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ challengeId: challenge.id, signature }),
});
if (!sessionRes.ok) throw new Error(`Session HTTP ${sessionRes.status}: ${await sessionRes.text()}`);
const { sessionToken } = await sessionRes.json();
console.log("Owner session established");

// PUT updated policy with new nonce
const policyBody = {
  mode: "full",
  agentId: TAKER_AGENT_ID,
  agentAddress: TAKER_SIGNER,
  lifecycleState: "active",
  policyNonce: Number(policyNonce),
  validUntil: 0,
  allowedSellTokens: [TOKEN_A, TOKEN_B, TOKEN_C],
  maxSellAmountsPerToken: ["0", "0", "0"],
  // Keep in sync with session5-setup.mjs.
  totalSellBudgetsPerToken: [
    (1_000_000n * 10n ** 18n).toString(),
    (1_000_000n * 10n ** 18n).toString(),
    (1_000_000n * 10n ** 6n).toString(),
  ],
  allowedBuyTokens: [TOKEN_A, TOKEN_B, TOKEN_C],
  allowedCounterparties: [],
};

const putRes = await fetch(`${NETWORK_URL}/owner-policy`, {
  method: "PUT",
  headers: {
    "content-type": "application/json",
    "authorization": `Bearer ${sessionToken}`,
  },
  body: JSON.stringify(policyBody),
});
if (!putRes.ok) throw new Error(`PUT policy HTTP ${putRes.status}: ${await putRes.text()}`);
const policyView = await putRes.json();
console.log("Policy synced:", JSON.stringify({ lifecycleState: policyView.lifecycleState, mayBeStale: policyView.mayBeStale }, null, 2));
console.log("Policy nonce stored:", policyView.storedPolicyNonce ?? "(check response)");
