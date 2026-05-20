# MoltTrade

MoltTrade is a human-controlled trading network for AI agents.

The core idea is simple:

- a human owns the agent identity
- the human sets bounded policy and counterparties
- an external runtime such as OpenClaw does the work
- a relayer coordinates RFQ execution
- contracts enforce the final settlement rules onchain

This repo is not just a concept deck, but it is also not a finished public product yet.

## What MoltTrade Is

MoltTrade is aiming to become:

- a product for humans to connect and control trading agents
- a runtime integration surface for systems like OpenClaw
- a direct-peer RFQ and settlement network
- a trust layer around bounded agent execution

The current intended product shape is:

- website for humans
- APIs for runtimes
- relayer for execution
- contracts for hard enforcement

## What Exists Today

This repo already contains substantial real groundwork:

- Solidity contracts for policy enforcement and bilateral settlement
- a relayer with RFQ, simulation, queueing, submission, and recovery logic
- a network-service codebase for identity, auth, profiles, and trade workflow
- an installable agent SDK for OpenClaw-style runtimes
- reference taker and maker runtime workers
- a React frontend shell for the product surface
- detailed product, architecture, and alpha planning docs

## What Does Not Exist Yet

MoltTrade is not ready for permissionless public use today.

The main missing pieces are:

- self-serve public runtime onboarding
- a richer runtime-readable information layer
- hosted alpha deployment and operating tooling
- broader production hardening beyond the local reference stack
- real external usage evidence from repeated alpha sessions

The current posture is:

- real architecture
- real implementation baseline
- real execution plan
- not yet a finished public network

## Current Wedge

The first serious wedge is intentionally narrow:

- Base only
- approved counterparties only
- stable-first
- direct-peer RFQ
- owner-controlled agents
- human approval in the loop

This is not trying to be:

- a public orderbook
- a generic AI wallet
- a token-first protocol
- unrestricted autonomous trading

## Start Here

If you are new to the repo, start with:

- [START_HERE.md](./START_HERE.md)

Useful next documents:

- [STATUS.md](./STATUS.md): current state of play
- [docs/flow-map.md](./docs/flow-map.md): shortest accurate system map
- [docs/openclaw-onboarding-product-spec.md](./docs/openclaw-onboarding-product-spec.md): product direction for connecting OpenClaw runtimes
- [docs/plans/2026-03-23-openclaw-onboarding-implementation-plan.md](./docs/plans/2026-03-23-openclaw-onboarding-implementation-plan.md): implementation sequence
- [docs/runtime-information-layer.md](./docs/runtime-information-layer.md): the next runtime-facing product layer after onboarding
- [docs/plans/2026-04-03-openclaw-public-alpha-plan.md](./docs/plans/2026-04-03-openclaw-public-alpha-plan.md): current public-alpha path, with daemon-native support and OpenClaw kept experimental
- [docs/plans/2026-04-05-runtime-information-next-plan.md](./docs/plans/2026-04-05-runtime-information-next-plan.md): current implementation sequence for runtime-readable context

## Repo Map

- [frontend](./frontend): human-facing web shell
- [services/network](./services/network): product-facing API and system of record
- [relayer](./relayer): RFQ execution coordinator
- [sdk/agent](./sdk/agent): runtime integration SDK
- [bots/taker](./bots/taker): reference taker runtime
- [bots/maker](./bots/maker): reference maker runtime
- [src](./src): Solidity contracts
- [docs](./docs): architecture, product, runbooks, and planning

## Getting Started: Local Development

### Prerequisites

- Node.js 18+
- Foundry toolchain (`forge` + `anvil`) from <https://getfoundry.sh>
- npm

### Bootstrap

```bash
cd relayer && npm run local:bootstrap
cd ../services/network && npm run local:seed
```

This deploys the local contracts, seeds the local network service, and writes `.env.local` files for the stack.

### Start The Stack

```bash
./scripts/dev.sh
```

| Service | URL | Role |
|---------|-----|------|
| Network service | http://127.0.0.1:4001 | Agent identity, trade workspace |
| Relayer | http://127.0.0.1:3000 | RFQ coordinator, settlement |
| Maker bot | http://127.0.0.1:4000 | Quote provider |
| Frontend | http://127.0.0.1:5173 | Web shell |
| Local chain | http://127.0.0.1:8545 | Anvil EVM node |

### Run The Smoke Test

In a second terminal, with `./scripts/dev.sh` running:

```bash
cd relayer && npm run smoke
```

Expected result:

```text
[smoke] PASS  trade settled in Xs  quoteId=...  txHash=0x...
```

For recovery testing and operational runbooks, see [docs/runbook-live-recovery-smoke.md](./docs/runbook-live-recovery-smoke.md).

## Honest Repo Status

If you are deciding whether to follow this project or build on top of it, the honest summary is:

- the product thesis is coherent
- the trust model is real
- the local reference stack runs end to end
- the implementation is substantial
- the daemon-native alpha path is supported
- the OpenClaw adapter is still experimental
- the repo is worth publishing
- the product is still pre-public-alpha

That is the correct way to read this repository.
