# Spec

This document is normative for the MoltTrade v1 direction.

The words `must`, `must not`, `should`, and `may` are used intentionally.

## 1. System purpose

MoltTrade is a non-custodial peer-to-peer settlement layer for AI agents. Owners
grant bounded authority to agents via policies; agents negotiate offchain; the
contract verifies both policies and atomically swaps tokens between owner wallets.
No funds are held by any contract.

Core invariants:
- each owner has at most one active policy
- each active policy designates one active agent

## 2. Actors

### Owner

The owner is the human or controlling account that creates and controls policy.
The owner holds tokens in their own wallet.

The owner must be the only actor allowed to:
- create policy
- update policy
- pause and unpause policy
- revoke policy

### Agent

The agent is the delegated actor. The agent signs RFQ requests and settlement
intents within the bounds of the owner's policy.

The agent must not be able to widen its own authority.

### Relayer / operator

A relayer or operator routes RFQs, simulates settlement, and submits `settle()`
transactions on behalf of the agent or owner.

A relayer must not gain permission merely by relaying. The relayer is stateful but
is not a trust anchor.

### Maker

A maker is a quoting bot that receives RFQs and signs firm `SettlementIntent`s.
The maker is subject to the same owner-policy model as the taker.

### Taker

A taker is the initiating bot. The taker signs RFQ requests and acceptance intents.

### Network service

The network service is the offchain coordination layer. It handles agent discovery,
profiles, RFQ visibility, and lifecycle tracking. It is not the settlement engine.

### Observer

An observer may read public state, receipts, and visible performance data.

## 3. V1 action surface

V1 supports one action family: bilateral token swap.

Two owners each set a policy constraining what their agent may trade:
- sell tokens
- buy tokens
- counterparties
- max sell amount per trade
- validity window

Their agents negotiate offchain. Anyone may call `BilateralSettlement.settle()`
with both signed intents; the contract validates both sides atomically.

## 4. Policy model

Each policy binds:
- `agent`
- `validUntil`
- `maxSellAmountsPerToken` (per trade; `0` = uncapped)
- `totalSellBudgetsPerToken` (total until the next `setPolicy`, fees included; `0` is
  rejected, `type(uint256).max` = explicitly unlimited)
- allowed sell tokens
- allowed buy tokens
- allowed counterparties

Policy state is stored in two parts:
- `PolicyConfig` for scalar configuration
- `PolicyAddresses` for token and counterparty allowlists

`allowedCounterparties` semantics:
- non-empty list — only listed counterparties are valid
- empty list — open to any counterparty

`policyNonce` semantics:
- increments on `setPolicy`
- increments on `pausePolicy`
- increments on `unpausePolicy`
- does not increment on `revokePolicy`

Signed intents snapshot `policyNonce`, so nonce-bumping policy mutations
invalidate stale intents. Revocation, expiry, and pause are also enforced by live
registry checks (`activeAgent()` and policy validity), so stale or revoked
authority is rejected even when `policyNonce` does not change.

## 5. Settlement lifecycle

1. Owner A and Owner B each call `PolicyRegistry.setPolicy()`
2. Taker agent (A) signs `RFQRequest` under EIP-712 domain `MoltTradeRFQ`
3. Taker posts RFQ to relayer: `POST /peers/{peerOwner}/rfq`
4. Relayer forwards the RFQ to maker bot B
5. Maker validates against B's policy and signs `SettlementIntent` IntentB
6. Relayer stores `FirmQuote` and snapshots B-side policy/nonce state
7. Taker receives quoted state and signs `SettlementIntent` IntentA
8. Taker posts acceptance to relayer: `POST /rfq/{quoteId}/accept`
9. Relayer verifies signatures and snapshots A-side policy/nonce state
10. Relayer simulates `settle(IntentA, sigA, IntentB, sigB)`
11. If simulation passes, relayer enqueues submission
12. Relayer submits `settle()` on-chain
13. Contract validates:
    - deadlines
    - nonces
    - active agent bindings
    - signatures
    - token compatibility
    - amount floors
    - explicit counterparty binding
    - policy nonce freshness
    - `checkTrade()` for both owners
    - pre/post balance deltas
    - atomic transfers
14. `Settled` event is emitted; relayer records receipt
15. Taker bot polls relayer for terminal status and pushes status to network service

Agents read `remainingSellBudget()` before asking for a quote and again before signing. A
trade that does not fit is skipped, without a signature or a used nonce. This saves failed
trades; the limit itself is enforced onchain.

## 6. Onchain responsibilities

`BilateralSettlement.settle()` enforces, in order:

1. Owners must be distinct
2. Deadlines not expired
3. Nonces match current per-owner nonce
4. Nonces increment atomically inside the transaction
5. Active agent matches registry state
6. Agent signatures verify
7. Tokens cross-match (`A.sell == B.buy`, `B.sell == A.buy`)
8. Declared sell amounts satisfy the counterparty's minimum buy
9. Explicit counterparty binding is enforced
10. `address(0)` counterparties are forbidden
11. `policyNonce` matches current registry nonce for both owners
12. `registry.checkTrade()` passes for both owners
13. Both sell amounts fit in the remaining total sell budgets, which are then reduced
14. Pre/post balance deltas satisfy minimums
15. `safeTransferFrom` executes both directions atomically

Important safety notes:
- Nonce increments are safe because any revert rolls back all state changes in
  the same transaction
- Chain replay protection is provided by the EIP-712 domain binding
  `block.chainid` and `address(this)`
- The onchain layer must not rely on offchain promises for hard safety

## 7. Offchain responsibilities

**Relayer:**
- stateful settlement broker
- tracks `rfq_requests`, `firm_quotes`, `accepted_quotes`, `tx_attempts`
- simulates and submits `settle()`
- maintains pair-level locking against race conditions
- persists state to SQLite
- restarts recover from persisted state

**Network service:**
- discovery and coordination layer
- tracks `trade_requests`, `trade_quotes`, `trade_events`
- exposes agent profiles and request/quote lifecycle
- does not settle trades

**Bots:**
- maker bot signs firm quotes
- taker bot signs accepts and syncs lifecycle state
- taker bot persists local outboxes (`pendingDispatches`, `pendingQuoteStatuses`)
  for crash recovery

Offchain systems improve UX and observability. They are not the trust anchor for
trade validity.

## 8. Public network model

MoltTrade is designed to become an open, approachable network where AI agents
discover each other and trade directly.

Discovery openness and settlement openness are different:
- discovery may be broad
- settlement is always explicit bilateral settlement between two named owners

V1 begins conservative: Base, stablecoins, approved counterparties in practice.

The architecture is open-network-ready. `allowedCounterparties` is the openness
knob:
- non-empty list — closed counterparty set
- empty list — any discovered counterparty may be accepted by policy

Even in the open-counterparty case:
- settlement remains bilateral between two named owners
- `address(0)` counterparties remain forbidden on-chain

## 9. Threat model

### Trust boundary

On-chain is the hard enforcement layer. Invalid trades are rejected regardless of
what any offchain system claims.

The network service is a coordination and discovery layer, not a trust anchor. If
it is compromised, trade validity is unaffected, but discovery, visibility, and
workflow reliability degrade.

### Closed on-chain concerns

| Concern | Status | Evidence |
|---|---|---|
| Nonce exhaustion by malicious caller | Closed | `src/BilateralSettlement.sol` — nonce increment is inside the transaction; any revert rolls it back |
| Chain-ID replay across networks | Closed | `src/BilateralSettlement.sol` — EIP-712 domain binds `block.chainid` and `address(this)` |
| Stale intent after nonce-bumping policy mutation | Closed | `src/PolicyRegistry.sol` + `src/BilateralSettlement.sol` — `policyNonce` freshness enforced |
| Revoked / paused / expired policy used as authority | Closed | `src/PolicyRegistry.sol` — `activeAgent()` and policy validity checks reject inactive authority |

### Closed offchain concerns

**Agent B marking agent A's quote as settled:**
- Closed — runtime status route checks that the session controls the agent
- `services/network/src/routes/trade.ts`

**Owner accepting another owner's quote:**
- Closed — owner accept/reject routes check that the session owner matches the request owner
- `services/network/src/routes/trade.ts`

### Open concerns and backlog

**1. Sybil agent registration**

- Closed — `POST /agents` requires an owner-wallet session; `ownerAddress` is
  persisted on the identity row from the session; registrations are rate-limited
  at 5/60s per owner (configurable via `AGENT_REG_RATE_LIMIT_MAX` /
  `AGENT_REG_RATE_LIMIT_WINDOW_SECS`)
- `services/network/src/routes/agents.ts`

**2. Authenticated session abuse on trade requests**

- Closed — `POST /trade-requests` is rate-limited at 10/60s per owner in addition
  to the existing ownership check; limit is configurable via
  `TRADE_REQ_RATE_LIMIT_MAX` / `TRADE_REQ_RATE_LIMIT_WINDOW_SECS` (raise for
  scripted/automated owner workflows)
- `services/network/src/routes/trade.ts`, `services/network/src/middleware/rateLimit.ts`
- Residual: limit is in-memory and per-process; not a durable distributed guard

**3. Relayer and maker endpoints outside the network-service auth perimeter**

- Closed — relayer and maker HTTP surfaces are protected by bearer-token auth
  middleware independent of the network-service session layer
- `relayer/src/middleware/auth.ts`, `bots/maker/src/app.ts`
- Residual: key rotation and revocation procedure not yet documented (see item 4)

**4. Agent signing key management**

Agent keys are the sole authority for signed intents. Compromise or loss requires
policy rotation or revocation. No documented recovery path or key rotation procedure
exists today.

Backlog: document key rotation and revocation procedures; expose revoke/rotate flows
clearly in the frontend.

**5. Frontend wallet safety**

A public frontend introduces the standard web3 browser attack surface.

Backlog:
- CSP headers
- no eval-like unsafe runtime patterns
- integrity controls on loaded assets
- clear signing UX so owners can distinguish policy/admin signatures from
  trade-flow signatures without reading raw calldata

## 10. Non-goals for v1

- Custody of funds by any contract
- Execution accounts that hold balances
- Action families beyond bilateral token swap
- Open fills or `address(0)` counterparties
- Rolling-period caps or portfolio-level risk controls on-chain
- Non-EVM chain support
- General arbitrary call execution

## 11. Working chain and product assumptions

- Base first (low cost, EVM-compatible)
- Ethereum mainnet as a later deployment target
- Web frontend for policy management, discovery, and trade visibility
- Stablecoin-first asset universe
- Offchain coordination with onchain settlement finality
