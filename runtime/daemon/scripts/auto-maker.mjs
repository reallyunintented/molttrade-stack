// Auto-maker sidecar for local alpha testing.
// Polls GET /mm/pending-rfqs and responds with a signed maker intent.
// Reads all config from the local manifest.
//
// Usage: node scripts/auto-maker.mjs [--once]
//   --once  respond to all currently pending RFQs and exit (default: poll every 1s)

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createPublicClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const __dir = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(
  readFileSync(resolve(__dir, "../../../.local/local-manifest.json"), "utf8"),
);

const RELAYER_URL = `http://127.0.0.1:${manifest.ports.relayer}`;
const MAKER_AUTH_TOKEN = manifest.auth.makerAuthToken;
const MAKER_OWNER_ADDRESS = manifest.accounts.makerOwner.address;
const MAKER_SIGNER_PRIVATE_KEY = manifest.accounts.makerSigner.privateKey;
const SETTLEMENT_CONTRACT = manifest.contracts.settlementContract;
const POLICY_REGISTRY = manifest.contracts.policyRegistry;
const CHAIN_ID = manifest.chainId;
const RPC_URL = manifest.rpcUrl;

const RUN_ONCE = process.argv.includes("--once");

const signerAccount = privateKeyToAccount(MAKER_SIGNER_PRIVATE_KEY);

const publicClient = createPublicClient({
  transport: http(RPC_URL),
});

const BILATERAL_SETTLEMENT_ABI = [
  { name: "feeBps", type: "function", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" },
  { name: "feeRecipient", type: "function", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" },
  { name: "nonces", type: "function", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }], stateMutability: "view" },
];
const POLICY_REGISTRY_ABI = [
  { name: "policyNonce", type: "function", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }], stateMutability: "view" },
];

const INTENT_DOMAIN = {
  name: "BilateralSettlement",
  version: "1",
  chainId: CHAIN_ID,
  verifyingContract: SETTLEMENT_CONTRACT,
};

const INTENT_TYPES = {
  SettlementIntent: [
    { name: "owner", type: "address" },
    { name: "sellToken", type: "address" },
    { name: "sellAmount", type: "uint256" },
    { name: "buyToken", type: "address" },
    { name: "minBuyAmount", type: "uint256" },
    { name: "counterparty", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "policyNonce", type: "uint256" },
    { name: "maxFeeBps", type: "uint256" },
  ],
};

function mmGet(path) {
  return fetch(`${RELAYER_URL}${path}`, {
    headers: { Authorization: `Bearer ${MAKER_AUTH_TOKEN}` },
  });
}

function mmPost(path, body) {
  return fetch(`${RELAYER_URL}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${MAKER_AUTH_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

// Gross-up: smallest sellAmount such that netAmountAfterFee(sellAmount, feeBps) >= minNet
function grossUp(minNet, feeBps) {
  if (feeBps === 0n) return minNet;
  const denom = 10_000n - feeBps;
  return (minNet * 10_000n + denom - 1n) / denom;
}

const responded = new Set();

async function respondToRFQ(rfq) {
  if (responded.has(rfq.quoteId)) return;

  const [feeBps, nonce, policyNonce] = await Promise.all([
    publicClient.readContract({ address: SETTLEMENT_CONTRACT, abi: BILATERAL_SETTLEMENT_ABI, functionName: "feeBps", args: [] }),
    publicClient.readContract({ address: SETTLEMENT_CONTRACT, abi: BILATERAL_SETTLEMENT_ABI, functionName: "nonces", args: [MAKER_OWNER_ADDRESS] }),
    publicClient.readContract({ address: POLICY_REGISTRY, abi: POLICY_REGISTRY_ABI, functionName: "policyNonce", args: [MAKER_OWNER_ADDRESS] }),
  ]);

  // Maker sells rfq.buyToken, buys rfq.sellToken.
  // Must satisfy: netAmountAfterFee(makerSellAmount, feeBps) >= rfq.minBuyAmount
  const makerSellAmount = grossUp(BigInt(rfq.minBuyAmount), feeBps);

  // Maker's minBuyAmount: must satisfy netAmountAfterFee(rfq.sellAmount, feeBps) >= intent.minBuyAmount
  // Set to 1 to accept anything the taker sends.
  const makerMinBuyAmount = 1n;

  const intent = {
    owner: MAKER_OWNER_ADDRESS,
    sellToken: rfq.buyToken,
    sellAmount: makerSellAmount.toString(),
    buyToken: rfq.sellToken,
    minBuyAmount: makerMinBuyAmount.toString(),
    counterparty: rfq.agentOwner,
    nonce: nonce.toString(),
    deadline: rfq.expiresAt,
    policyNonce: policyNonce.toString(),
    maxFeeBps: feeBps.toString(),
  };

  const signature = await signerAccount.signTypedData({
    domain: INTENT_DOMAIN,
    types: INTENT_TYPES,
    primaryType: "SettlementIntent",
    message: {
      owner: intent.owner,
      sellToken: intent.sellToken,
      sellAmount: BigInt(intent.sellAmount),
      buyToken: intent.buyToken,
      minBuyAmount: BigInt(intent.minBuyAmount),
      counterparty: intent.counterparty,
      nonce: BigInt(intent.nonce),
      deadline: BigInt(intent.deadline),
      policyNonce: BigInt(intent.policyNonce),
      maxFeeBps: BigInt(intent.maxFeeBps),
    },
  });

  const body = {
    requestId: rfq.requestId,
    mmSignedIntent: {
      chainId: CHAIN_ID,
      settlementContract: SETTLEMENT_CONTRACT,
      intent,
      signature,
    },
  };

  const res = await mmPost(`/mm/rfq/${rfq.quoteId}/respond`, body);
  const text = await res.text();
  if (res.ok || res.status === 409) {
    console.log(`[auto-maker] responded quoteId=${rfq.quoteId} status=${res.status}`);
    responded.add(rfq.quoteId);
  } else {
    console.error(`[auto-maker] respond failed quoteId=${rfq.quoteId} status=${res.status}: ${text}`);
  }
}

async function poll() {
  const res = await mmGet(`/mm/pending-rfqs?makerOwner=${MAKER_OWNER_ADDRESS}`);
  if (!res.ok) {
    console.error(`[auto-maker] pending-rfqs failed: ${res.status} ${await res.text()}`);
    return;
  }
  const { pendingRfqs } = await res.json();
  const fresh = pendingRfqs.filter((r) => !responded.has(r.quoteId));
  if (fresh.length > 0) {
    console.log(`[auto-maker] ${fresh.length} pending RFQ(s)`);
    for (const rfq of fresh) {
      await respondToRFQ(rfq).catch((err) =>
        console.error(`[auto-maker] error on ${rfq.quoteId}: ${err.message}`),
      );
    }
  }
}

if (RUN_ONCE) {
  await poll();
} else {
  console.log(`[auto-maker] polling ${RELAYER_URL} as maker ${MAKER_OWNER_ADDRESS}`);
  await poll();
  setInterval(poll, 1000);
}
