// Session 2: Marketplace negotiable listing — fixed deterministic decisions
// Returns:
//   skip    for dispatch inputs  (RFQ_ENABLED=false so none expected)
//   skip    for quote inputs
//   issue_offer for marketplace inputs (uses opportunity token/amount from listing)
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));

if (input.kind !== "marketplace") {
  process.stdout.write(JSON.stringify({ action: "skip", reason: "session2: not a marketplace decision" }) + "\n");
  process.exit(0);
}

const opp = input.opportunity;
if (!opp) {
  process.stdout.write(JSON.stringify({ action: "skip", reason: "session2: no opportunity context" }) + "\n");
  process.exit(0);
}

// fromAddress: taker owner — use thread initiator (taker opened the thread)
// or fall back to TAKER_OWNER_ADDRESS env var set by daemon.
const fromAddress =
  input.action.thread.initiatorAddress ?? process.env.TAKER_OWNER_ADDRESS;

if (!fromAddress) {
  process.stdout.write(JSON.stringify({ action: "skip", reason: "session2: no fromAddress" }) + "\n");
  process.exit(0);
}

// Listing perspective vs offer perspective:
// The listing owner (maker) sells opp.sellToken and wants opp.buyToken.
// The taker's offer should say: "I'll sell opp.buyToken to receive opp.sellToken."
// So from the taker's offer perspective:
//   offer.sellToken = opp.buyToken  (taker sells what maker wants)
//   offer.buyToken  = opp.sellToken (taker wants what maker sells)
const offerSellToken = opp.buyToken;
const offerBuyToken = opp.sellToken;

// sellAmount = how much of offerSellToken the taker offers
// Use listing sizeMin as a reasonable amount for the test (or portion of remainingQuantity)
const offerSellAmount = opp.minBuyAmount
  ? opp.minBuyAmount
  : String(BigInt(opp.sellAmount) * 10n / 100n); // offer 10% of listing size

// minBuyAmount = minimum offerBuyToken the taker accepts back
// For a negotiable listing, accept 95% of what we'd expect at 1:1 ratio
const minBuyAmount = String(BigInt(offerSellAmount) * 95n / 100n);

const now = Math.floor(Date.now() / 1000);
const deadline = opp.expiresAt && opp.expiresAt > now ? opp.expiresAt : now + 240;

process.stdout.write(JSON.stringify({
  action: "issue_offer",
  offer: {
    fromAddress,
    sellToken: offerSellToken,
    buyToken: offerBuyToken,
    sellAmount: offerSellAmount,
    minBuyAmount,
    deadline,
    expiresAt: deadline,
  },
  reason: "session2 marketplace baseline",
}) + "\n");
