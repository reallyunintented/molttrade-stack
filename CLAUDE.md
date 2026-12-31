# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working in this repository.

## Commands

```bash
forge build          # Compile contracts (solc 0.8.24, evm: cancun)
forge test           # Run all tests
forge test -vvv      # Run tests with full traces
forge test --match-test <TestName>   # Run a single test
forge fmt            # Format Solidity source
forge fmt --check    # Check formatting without writing
```

### Frontend (`frontend/`)
```bash
cd frontend
npm run dev
npm run build
npm run test
```

### API package (`api/`)
```bash
cd api
npm run build
npm run test
```

### Relayer (`relayer/`)
```bash
cd relayer
npm run build
npm run test
npm run test:e2e
npm run local:bootstrap
npm run smoke:all   # live gate: requires dev.sh running without --with-taker
```

### Network service (`services/network/`)
```bash
cd services/network
npm run dev
npm run build
npm run test
npm run test:all
npm run local:seed
```

## Workflow Guardrails

- **Run tests after every change.** For Solidity: `forge test` then `forge fmt --check`. For TS packages: `npm run test` in the changed package. Do not proceed to the next task if tests are failing.
- **Local smoke gate**: after any change touching settlement flow, taker queue worker, or relayer submission queue — run `cd relayer && npm run smoke:all` (requires `dev.sh` running without `--with-taker`).
- Keep work bounded by surface: contracts, `api`, `relayer`, `services/network`, and `frontend` all have different verification needs.
- Verify the package you changed and every directly affected downstream package before closing the task.
- Frontend work should preserve the existing `src/styles.css` design system and primitives from `frontend/src/components/primitives.tsx`. Do not introduce a second styling framework or CSS-in-JS layer.
- Settlement and policy invariants matter more than convenience. Do not "fix" failures by weakening checks, widening types, or bypassing policy validation without an explicit architectural reason.
- When changes touch signed payloads, policy checks, nonce handling, or route contracts, add or update tests in the same task.

## Architecture

MoltTrade is a non-custodial peer-to-peer settlement layer for AI agents. The central invariant: `1 owner : 1 active agent : 1 active policy`. Owners register policies constraining what their agent can trade; agents negotiate offchain; the contract verifies both policies and atomically swaps tokens between wallets. No funds are ever held by the contracts.

### Execution flow

```
Owner → PolicyRegistry.setPolicy(config, addresses)
  → config: agent address, expiry
  → addresses: allowed sell tokens with a per-trade cap and a total budget each,
               buy tokens, counterparties (empty = open)

Agent A + Agent B negotiate offchain → sign SettlementIntents (EIP-712)

Anyone → BilateralSettlement.settle(intentA, sigA, intentB, sigB)
  → validates: deadlines → nonces → agent signatures → token compatibility
               → amount floors → counterparty binding → both policies
  → SafeToken.safeTransferFrom: A's tokens → B's wallet, B's tokens → A's wallet
  → no custody, no external protocols
```

### Key files

| File | Role |
|---|---|
| `src/types/MoltTradeTypes.sol` | Three structs: `PolicyConfig`, `PolicyAddresses`, `SettlementIntent` |
| `src/PolicyRegistry.sol` | Owner registers/revokes/pauses policies. Settlement reads `activeAgent()`, `policyNonce()`, `checkTrade()` and `sellBudget()`. |
| `src/BilateralSettlement.sol` | Core settlement contract. EIP-712 intent verification, policy enforcement, atomic token swap. |
| `src/interfaces/IPolicyRegistry.sol` | Interface for PolicyRegistry — use this type in any contract that reads registry state. |
| `src/interfaces/IBilateralSettlement.sol` | Interface including `intentDigest()` — agents call this to construct the EIP-712 digest for signing. |
| `src/libraries/SafeToken.sol` | All ERC20 transfers go through here. `safeTransferFrom(address token, address from, address to, uint256 amount)`. |
| `test/TestBase.sol` | Shared test scaffolding. |
| `test/mocks/MockERC20.sol` | ERC20 mock used in tests. |

### Settlement validation order (BilateralSettlement)

`settle()` checks in this order, reverting with a typed error at each gate:

1. Deadlines not expired (`Expired`)
2. Nonces match current per-owner nonces, then incremented (`BadNonce`)
3. `registry.activeAgent()` returns non-zero for each owner; agent signatures verify (`PolicyCheckFailed`, `BadSignature`)
4. `intentA.sellToken == intentB.buyToken` and vice versa (`IncompatibleIntents`)
5. Each side's `sellAmount >= counterparty.minBuyAmount` (`AmountNotMet`)
6. Counterparty binding if either intent specifies a non-zero counterparty (`IncompatibleIntents`)
7. `registry.checkTrade()` passes for both owners (`PolicyCheckFailed`)
8. Sell amounts fit in both remaining total budgets (`SellBudgetExceeded`)
9. Atomic `safeTransferFrom` both directions, emit `Settled`

### Coding discipline

Vyper-style Solidity: flat over inheritance, explicit over implicit. All external ERC20 transfers use `SafeToken`. Use custom errors (not revert strings). `BilateralSettlement` depends on `IPolicyRegistry` (interface), not the concrete type — keep this loose coupling. The old custody-based `ExecutionAccount` design is archived in `archive/execution-account-v0/`.

### TypeScript stack conventions

All TS packages share these patterns:
- **HTTP framework**: Hono (servers) or fetch (clients). No Express.
- **Config**: Zod schemas parsed from `process.env`, validated at startup. Each package has `src/config.ts`.
- **Chain/RPC**: viem throughout — `publicClient`, `walletClient`, `privateKeyToAccount`.
- **DB**: SQLite (relayer, network service) or persistent JSON file (taker bot).
- **Testing**: Vitest. Integration tests use harness factories (`createHarness()` in test helpers). Unit tests mock with `vi.fn()`.
- **Auth**: Bearer tokens (relayer), session tokens + OAuth (network service frontend).
- **Owner/signer split**: Both bots use separate owner and signer private keys. The signer (agent) is the on-chain registered address; the owner holds the wallet.

### Bot architecture

**Maker** (`bots/maker/`): Hono health server + async polling sidecar. Sidecar polls relayer `GET /mm/pending-rfqs` at `MAKER_POLL_INTERVAL_MS`, quotes, and responds via `POST /mm/rfq/:quoteId/respond`. Graceful shutdown on SIGTERM via AbortController.

**Taker** (`bots/taker/`): Queue worker mode (network service integration) or legacy polling loop. Persistent state file (JSON outbox pattern). Single-live gate: only one accepted/submitted trade at a time. Uses `IntentNonceAllocator` for settlement nonces.

### Network service (`services/network/`)

Hono app with `AppDeps` pattern (`{ db, config, chainClient }`). Modular routers: agents, trade, policy, chain, auth. DB is `NetworkDatabase` wrapper over SQLite. Routes follow factory pattern returning Hono handlers.

### Relayer internals

Hono app with `RelayerContext` passed to route handler factories. In-memory SQLite. Settlement queue worker runs separately from the HTTP server. Rate limiting middleware in `src/middleware/rateLimit.ts`.

### Frontend structure

The frontend uses plain React + Vite with a project-local CSS system (`src/styles.css`). **No Tailwind, no CSS-in-JS, no inline styles.** Reuse `Shell`, `Panel`, `MetricCard`, `Badge`, `LoadingState`, and `EmptyState` from `frontend/src/components/primitives.tsx` before inventing new primitives.

State management: React Context (`AppStateProvider`). API layer has two modes: `createMockAppApi()` (localStorage-backed demo) and `createLiveAppApi(networkUrl, token)` (real network service). Mode selected via `VITE_NETWORK_URL` env var.

### Planning docs

`docs/plans/` contains implementation plans. `MEMORY.md` has settled architectural decisions. `SPEC.md` is the normative spec (needs update to reflect bilateral model).
