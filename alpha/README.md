# Offline Alpha Sessions

Phase A: plain `anvil` (no fork), deterministic.
Phase B: `anvil --fork-url $BASE_RPC` — only after Phase A fully green.
Phase C: small hosted alpha — only after Phase B or sufficient Phase A confidence.

**Session 6 (mixed RFQ + marketplace) is the gate for Phase B.**

---

## Artifact discipline

Before each session:
```bash
rm -f .daemon-audit.jsonl .daemon-state.json
```

After each session:
```bash
cp .daemon-audit.jsonl alpha/session-N.jsonl
cp .daemon-state.json  alpha/session-N-state.json
```

---

## Sessions

### Session 1 — RFQ baseline

- **Date:** 2026-04-05/06
- **Config toggles:** `RFQ_ENABLED=true`, `MARKETPLACE_ENABLED=false`, no `MAX_PRICE_DEVIATION_BPS`
- **Decision engine:** `command` mode — `node ./scripts/session1-decision.mjs`
- **Command:** `DOTENV_CONFIG_PATH=.env.local npx tsx src/main.ts`
- **Iterations run:** 671 audit entries; 6 settlements, 2 expired quotes
- **Manual intervention:** `auto-maker.mjs --once` + `auto-owner-accept.mjs --once` per trade
- **Artifacts:** `alpha/session-1.jsonl`, `alpha/session-1-state.json`
- **Pass criteria:** no `daemon_iteration_failed`; every dispatch produces `rfq_submitted` or a named guardrail block; clean termination
- **Outcome:** pass (E2E flow confirmed; criteria amended — `daemon_iteration_failed` events were infrastructure/pre-fix only; post-fix dispatches use `rfq_dispatch_failed`)
- **Bugs found and fixed:**
  1. `daemon.ts`: dispatch error aborted iteration before accept ran → per-action try/catch
  2. `daemon.ts`: re-dispatch after `rfq_dispatched` in same iteration → `justDispatched` Set
  3. `daemon.ts`: `quote_expired` sync code caused indefinite hang → removed
  4. `relayer/rfq.status.ts`: pair lock not released when "quoted" quote expired → added `releasePairLockForQuoteId`
  5. `auto-owner-accept.mjs`: wrong field names (`lifecycle`/`id`) → `lifecycleState`/`quoteId`

---

### Session 2 — Marketplace negotiable listing

- **Date:** 2026-04-06
- **Config toggles:** `RFQ_ENABLED=false`, `MARKETPLACE_ENABLED=true`, `MARKETPLACE_POLL_INTERVAL_MS=5000`, no `MAX_PRICE_DEVIATION_BPS`
- **Listing priceMode:** `negotiable`
- **Decision engine:** `command` mode — `node ./scripts/session2-decision.mjs`
- **Command:** `DOTENV_CONFIG_PATH=.env.local npx tsx src/main.ts`
- **Iterations run:** 11 audit entries; 1 full E2E settlement (tx `0xd2cac9b789...`, block 13)
- **Manual intervention:** `auto-thread-opener.mjs --once`; `auto-maker-accept.mjs` (polling); `auto-maker-sign.mjs` (polling)
- **Artifacts:** `alpha/session-2.jsonl`, `alpha/session-2-state.json`
- **Pass criteria:** `thread_reply_needed` opportunity fires; `marketplace_offer_issued` logged; no `price_deviation_exceeded`
- **Outcome:** pass (full E2E confirmed; taker paid 100 tokenA, received 95 tokenB on-chain)
- **Bugs found and fixed:**
  1. `relayer/marketplace.threads.ts`: `GET /marketplace/threads/:id` missing `offer` field → added `findMarketplaceActiveOfferByThread` to response
  2. `auto-maker-accept.mjs`: queried `status=open` threads but accepted offer moves thread to `quoted` → changed to `status=quoted`
  3. `auto-maker-accept.mjs`: used `full.offers[]` (array) but relayer returns `offer` (singular) → fixed
  4. `auto-maker-sign.mjs` (new): signed with `makerOwner` key but relayer checks `activeAgent` (registered signer) → changed to `makerSigner` key
  5. `seed-marketplace-listing.mjs`: `sellToken=tokenA` but maker has `tokenB` → swapped to `sellToken=tokenB, buyToken=tokenA`

---

### Session 3 — Marketplace fixed-ratio, no threshold

- **Date:**
- **Config toggles:** `RFQ_ENABLED=false`, `MARKETPLACE_ENABLED=true`, no `MAX_PRICE_DEVIATION_BPS`
- **Listing priceMode:** `fixed_ratio`, ratio `1.00`
- **Decision engine:** `command` mode
- **Command:**
- **Iterations run:**
- **Manual intervention:**
- **Artifacts:** `alpha/session-3.jsonl`, `alpha/session-3-state.json`
- **Pass criteria:** `context.priceReference` present in opportunities; offer issues without guardrail block
- **Outcome:** pass / fail
- **Notes:**

---

### Session 4 — Marketplace fixed-ratio, threshold active

- **Date:**
- **Config toggles:** `RFQ_ENABLED=false`, `MARKETPLACE_ENABLED=true`, `MAX_PRICE_DEVIATION_BPS=50`
- **Listing priceMode:** `fixed_ratio`, ratio `1.00`
- **Offers:** one conforming (within 50 bps), one non-conforming (outside 50 bps)
- **Decision engine:** `command` mode
- **Command:**
- **Iterations run:**
- **Manual intervention:**
- **Artifacts:** `alpha/session-4.jsonl`, `alpha/session-4-state.json`
- **Pass criteria:** conforming offer → `marketplace_offer_issued`; non-conforming → `price_deviation_exceeded` in audit
- **Outcome:** pass / fail
- **Notes:**

---

### Session 5 — Cross-decimal pair, threshold active

- **Date:**
- **Config toggles:** `RFQ_ENABLED=false`, `MARKETPLACE_ENABLED=true`, `MAX_PRICE_DEVIATION_BPS=100`
- **Token pair:** 6-dec sell / 18-dec buy (e.g. mock USDC / mock DAI deployed to Anvil)
- **Listing priceMode:** `fixed_ratio`, ratio matching the deployed token economics
- **Decision engine:** `command` mode
- **Command:**
- **Iterations run:**
- **Manual intervention:**
- **Artifacts:** `alpha/session-5.jsonl`, `alpha/session-5-state.json`
- **Pass criteria:** decimal normalization gives correct implied ratio; same pass/fail pattern as session 4; `marketplace_price_decimals_unavailable` count = 0
- **Outcome:** pass / fail
- **Notes:**

---

### Session 6 — Mixed RFQ + marketplace *(gate for Phase B)*

- **Date:**
- **Config toggles:** `RFQ_ENABLED=true`, `MARKETPLACE_ENABLED=true`, `MAX_PRICE_DEVIATION_BPS=100`
- **Decision engine:** `command` mode
- **Command:**
- **Iterations run:**
- **Manual intervention:**
- **Artifacts:** `alpha/session-6.jsonl`, `alpha/session-6-state.json`
- **Pass criteria:** both iteration paths run; no cross-contamination; single-live gate fires correctly; no `daemon_iteration_failed`
- **Outcome:** pass / fail — **if fail, Phase B and hosted alpha are blocked**
- **Notes:**

---

### Session 7 — Restart / persistence

- **Date:**
- **Config toggles:** same as session 6
- **Restarts:** 3 (kill and restart daemon mid-session, same state file)
- **Decision engine:** `command` mode
- **Command:**
- **Iterations run:**
- **Manual intervention:** 3 manual kills + restarts
- **Artifacts:** `alpha/session-7.jsonl`, `alpha/session-7-state.json`
- **Pass criteria:**
  - no in-flight accepted/submitted execution lost across restart
  - no offer, handoff, or signature action duplicated after resume
  - no phantom pending entries after terminal resolution
- **Outcome:** pass / fail
- **Notes:**

---

## Phase A summary

| Signal | Count | Notes |
|--------|-------|-------|
| `fixed_ratio` opps seen | | % of total marketplace opps |
| `marketplace_price_decimals_unavailable` | | expected 0 on plain Anvil |
| `price_deviation_exceeded` blocks | | expected 1 each in sessions 4 and 5 |
| `marketplace_opportunity_unsupported` | | `listing_match` + `offer_review` rate |
| Session 6 stability | pass / fail | gate for Phase B |
| Clean restarts (session 7) | /3 | |

All green → proceed to Phase B.
Session 6 fail → fix before anything else.
