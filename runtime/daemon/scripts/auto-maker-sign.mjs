// Signs marketplace handoffs on behalf of the maker (side B).
// Reads handoff IDs from the daemon audit log (marketplace_handoff_created events),
// then signs any that are still in awaiting_counterparty or awaiting_signatures state.
// Usage: node scripts/auto-maker-sign.mjs [--once]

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
const MAKER_AUTH_TOKEN = "184860d75b5bdd324743ab30748f4bd5cabf878bb6214a2782436b067ab1961a";
const MAKER_OWNER = manifest.accounts.makerOwner.address;
const MAKER_PRIVATE_KEY = "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"; // makerSigner key
const RPC_URL = manifest.rpcUrl ?? "http://127.0.0.1:8545";
const CHAIN_ID = manifest.chainId ?? 8453;
const SETTLEMENT_CONTRACT = manifest.contracts?.bilateralSettlement ?? "0xe7f1725e7734ce288f8367e1bb143e90bb3f0512";
const POLICY_REGISTRY = manifest.contracts?.policyRegistry ?? "0x5fbdb2315678afecb367f032d93f642f64180aa3";

const RUN_ONCE = process.argv.includes("--once");

const account = privateKeyToAccount(MAKER_PRIVATE_KEY);
const publicClient = createPublicClient({ transport: http(RPC_URL) });

const SETTLEMENT_ABI = [
  { name: "nonces", type: "function", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }], stateMutability: "view" },
  { name: "feeBps", type: "function", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" },
  { name: "feeRecipient", type: "function", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" },
];
const POLICY_ABI = [
  { name: "policyNonce", type: "function", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }], stateMutability: "view" },
];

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

const signed = new Set();

function readHandoffIdsFromAuditLog() {
  const auditPath = resolve(__dir, "../.daemon-audit.jsonl");
  try {
    const content = readFileSync(auditPath, "utf8");
    const handoffIds = [];
    for (const line of content.trim().split("\n")) {
      try {
        const entry = JSON.parse(line);
        if (entry.event === "marketplace_handoff_created" && entry.handoffId) {
          handoffIds.push(entry.handoffId);
        }
      } catch { /* skip */ }
    }
    return handoffIds;
  } catch {
    return [];
  }
}

async function poll() {
  const handoffIds = readHandoffIdsFromAuditLog();
  for (const handoffId of handoffIds) {
    if (signed.has(handoffId)) continue;
    let handoff;
    try {
      handoff = await relayerGet(`/marketplace/handoffs/${handoffId}`);
    } catch (err) {
      console.error(`[auto-maker-sign] error fetching handoff ${handoffId}: ${err.message}`);
      continue;
    }

    if (handoff.status !== "awaiting_counterparty" && handoff.status !== "awaiting_signatures") {
      // terminal or already ready
      signed.add(handoffId);
      continue;
    }

    // Get the offer to build the intent
    let threadDetail;
    try {
      threadDetail = await relayerGet(`/marketplace/threads/${handoff.threadId}`);
    } catch (err) {
      console.error(`[auto-maker-sign] error fetching thread ${handoff.threadId}: ${err.message}`);
      continue;
    }

    const offer = threadDetail.offer;
    if (!offer) {
      // try by offerId from handoff
      console.error(`[auto-maker-sign] no offer in thread detail for thread ${handoff.threadId}`);
      continue;
    }

    try {
      const signedIntent = await buildMakerSignedIntent(offer);
      await relayerPost(`/marketplace/handoffs/${handoffId}/sign`, {
        side: "B",
        signedIntent,
      });
      console.log(`[auto-maker-sign] signed handoff=${handoffId} for thread=${handoff.threadId} offer=${offer.id}`);
      signed.add(handoffId);
    } catch (err) {
      if (err.message.includes("409") || err.message.includes("already")) {
        signed.add(handoffId);
      } else {
        console.error(`[auto-maker-sign] error signing handoff ${handoffId}: ${err.message}`);
      }
    }
  }
}

async function buildMakerSignedIntent(offer) {
  // Maker's intent mirrors the taker's offer:
  //   maker sells offer.buyToken (what taker wants to receive)
  //   maker buys offer.sellToken  (what taker is paying)
  const takerAddress = offer.fromAddress;

  const [settlementNonce, policyNonce, feeBps] = await Promise.all([
    publicClient.readContract({ address: SETTLEMENT_CONTRACT, abi: SETTLEMENT_ABI, functionName: "nonces", args: [MAKER_OWNER] }),
    publicClient.readContract({ address: POLICY_REGISTRY, abi: POLICY_ABI, functionName: "policyNonce", args: [MAKER_OWNER] }),
    publicClient.readContract({ address: SETTLEMENT_CONTRACT, abi: SETTLEMENT_ABI, functionName: "feeBps", args: [] }),
  ]);

  const domain = {
    name: "BilateralSettlement",
    version: "1",
    chainId: CHAIN_ID,
    verifyingContract: SETTLEMENT_CONTRACT,
  };

  const message = {
    owner: MAKER_OWNER,
    sellToken: offer.buyToken,
    sellAmount: BigInt(offer.minBuyAmount),
    buyToken: offer.sellToken,
    minBuyAmount: BigInt(offer.sellAmount),
    counterparty: takerAddress,
    nonce: settlementNonce,
    deadline: BigInt(offer.deadline),
    policyNonce: policyNonce,
    maxFeeBps: feeBps,
  };

  const signature = await account.signTypedData({
    domain,
    types: INTENT_TYPES,
    primaryType: "SettlementIntent",
    message,
  });

  return {
    chainId: CHAIN_ID,
    settlementContract: SETTLEMENT_CONTRACT,
    intent: {
      owner: MAKER_OWNER,
      sellToken: offer.buyToken,
      sellAmount: String(offer.minBuyAmount),
      buyToken: offer.sellToken,
      minBuyAmount: String(offer.sellAmount),
      counterparty: takerAddress,
      nonce: String(settlementNonce),
      deadline: Number(offer.deadline),
      policyNonce: String(policyNonce),
      maxFeeBps: String(feeBps),
    },
    signature,
  };
}

if (RUN_ONCE) {
  await poll();
} else {
  console.log(`[auto-maker-sign] polling ${RELAYER_URL} as maker ${MAKER_OWNER}`);
  await poll();
  setInterval(poll, 2000);
}
