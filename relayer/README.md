# MoltTrade Relayer — Operator Guide

The relayer is a stateful Node.js process that drives the RFQ lifecycle for
direct-peer bilateral swaps on Base. It receives RFQ requests from takers,
stores them as pending quotes for maker sidecars to poll, manages the
submission queue, and tracks on-chain finality.

---

## Prerequisites

- Node.js 22+
- A funded relayer wallet (pays gas for `settle()` transactions)
- An Ethereum JSON-RPC endpoint for Base (or Base Sepolia for testing)
- Deployed `BilateralSettlement` and `PolicyRegistry` contracts
- At least one maker owner address in `MM_ALLOWLIST`
- At least one maker sidecar polling the relayer for pending RFQs

---

## Quick Start

```bash
cd relayer
npm install
cp .env.example .env
# Edit .env — see Configuration below
npm run build
node dist/main.js
```

Logs `Relayer listening on http://localhost:3000` when ready.

For development with live reload:

```bash
npx tsx src/main.ts
```

---

## Configuration

All configuration is via environment variables. Copy `.env.example` as a
starting point.

| Variable              | Required | Default | Description |
|-----------------------|----------|---------|-------------|
| `RPC_URL`             | Yes      | —       | Base JSON-RPC endpoint |
| `RELAYER_PRIVATE_KEY` | Yes      | —       | `0x`-prefixed 32-byte hex key for the relayer wallet |
| `SETTLEMENT_CONTRACT` | Yes      | —       | `BilateralSettlement` contract address |
| `POLICY_REGISTRY`     | Yes      | —       | `PolicyRegistry` contract address |
| `MM_ALLOWLIST`        | Yes      | —       | Comma-separated maker owner addresses the relayer will accept quotes from |
| `TOKEN_ALLOWLIST`     | No       | USDC+DAI+WETH on Base | Comma-separated token addresses the relayer will trade |
| `CHAIN_ID`            | No       | `8453`  | EVM chain ID |
| `PORT`                | No       | `3000`  | HTTP listen port |
| `DATABASE_URL`        | No       | `./relayer.db` | SQLite file path |
| `CLOCK_GRACE_SECONDS` | No       | `30`    | Tolerance for timestamp comparisons |
| `FINALITY_BLOCKS`     | No       | `2`     | Blocks to wait after mining before marking settled |
| `GAS_BUMP_THRESHOLD_MS`| No      | `15000` | ms without confirmation before bumping gas |
| `TX_MAX_LIFETIME_MS`  | No       | `300000`| ms before abandoning a pending tx lineage |
| `MAX_RFQ_SELL_AMOUNT_WEI` | No   | unset   | Optional operator-side sell cap; empty means uncapped |
| `RFQ_RATE_LIMIT_WINDOW_SECS` | No | `60`  | Sliding-window rate-limit window for RFQ requests |
| `RFQ_RATE_LIMIT_MAX_PER_WINDOW` | No | `10` | Sliding-window RFQ cap per taker owner |
| `RELAYER_AUTH_TOKEN`  | Yes      | —       | 64-char hex token; taker must send `Authorization: Bearer <token>` |
| `MAKER_AUTH_TOKEN`    | Yes      | —       | 64-char hex token; maker must send `Authorization: Bearer <token>` when polling/responding |

### Registering Makers

The relayer does not forward RFQs to maker URLs directly in the current async
model. Instead:

- Takers submit RFQs to `POST /peers/{peerOwner}/rfq`.
- The relayer stores the RFQ as `pending_quote`.
- Maker sidecars poll `GET /mm/pending-rfqs?makerOwner=<owner>`.
- Makers answer with `POST /mm/rfq/{quoteId}/respond`.

`MM_ALLOWLIST` is the relayer-side routing gate. A taker can only target maker
owner addresses present in that allowlist, and maker responses are rejected if
their owner address is not allowlisted.

---

## Starting a Peer Agent

A peer agent is any process that:
1. Polls `GET /mm/pending-rfqs` and posts `POST /mm/rfq/{quoteId}/respond`
   (maker side), and/or
2. Calls `POST /peers/{peerOwner}/rfq` on the relayer (taker side).

See `docs/v1-contract.md` for the full wire protocol and signing details.

A reference implementation exists in `relayer/src/peer/agent.ts`
(`PeerAgent` class). Pass `relayerAuthToken` to `createPeerAgent` and it will
include `Authorization: Bearer <token>` on all outbound relayer requests.

---

## What Logs Matter

The relayer logs to stdout. Key messages to monitor:

| Message | Meaning |
|---------|---------|
| `Relayer listening on http://localhost:PORT` | Started successfully |
| `Submission queue worker crashed` | Worker loop threw — will retry automatically |
| `Submit worker no longer owns the lease — stopping` | Another process took the worker lease; this instance stopped |
| `Queued submission broadcast remains ambiguous for quote <id>` | Broadcast failed with an unclear result; manual inspection needed |
| `Watcher crashed for quote <id>` | Watcher threw unexpectedly; quote may be stuck |

There are no structured metrics in v1. See Phase 4 for planned
`/metrics` endpoint.

---

## Restart and Recovery

On startup, `recoverIncompleteFlows()` scans the database and resumes any
in-flight quotes:

| State at restart | Recovery action |
|-----------------|----------------|
| `simulating`    | Re-runs simulation from scratch (live chain re-read) |
| `queued` (with tx attempt) | Re-signs with stored params, re-broadcasts, moves to `submitted` |
| `queued` (no tx attempt) | Re-queues for submission |
| `submitting` (with tx attempt) | Re-broadcasts stored signed tx, moves to `submitted` |
| `submitting` (no tx attempt) | Resets to `queued` |
| `submitted`     | Restarts the chain watcher for the existing tx hash |

Recovery is safe to run on every startup. If a transaction was already mined,
the receipt lookup succeeds and the quote moves to `settled` or `failed`
normally.

**The relayer uses a single-process lease (`submit_worker_leases` table) to
prevent two relayer instances from submitting the same nonce concurrently.**
If you run multiple instances pointing at the same database, only one will
process submissions at a time. The other will exit its worker loop when it
detects the lease is held. This is not a supported HA configuration — treat
the relayer as a single-writer process in v1.

---

## Database

The relayer uses a SQLite database (default `./relayer.db`). The schema is
created automatically on first start via inline `CREATE TABLE IF NOT EXISTS`
statements in `src/db/client.ts`.

**Do not delete the database while the relayer is running.** In-flight quotes
will be lost and pair locks will need manual cleanup.

To reset state completely: stop the relayer, delete the `.db` file, restart.
Recovery will have nothing to resume.

---

## What Is Intentionally Out of Scope in v1

- **Per-identity authorization.** Bearer tokens protect the endpoints from
  public access (single-operator perimeter). Multi-operator per-peer identity
  is out of scope for v1.
- **Generic maker routing.** `POST /rfq` (without `/{peerOwner}`) does not
  exist. All requests must name the target maker.
- **Peer discovery.** The maker set is static, configured operationally via
  `MM_ALLOWLIST`. Adding or removing makers requires a restart.
- **Multi-maker fanout.** Each RFQ goes to exactly one maker.
- **Reorg handling.** Two-block finality on Base makes reorgs negligible.
  A reorg that invalidates a `settled` trade is not detected in v1.
- **On-chain custody.** No funds are held by the relayer or contracts at any
  point.
- **Metrics and health endpoints.** Planned for Phase 4.
- **Horizontal scaling.** Single-writer process only in v1.
