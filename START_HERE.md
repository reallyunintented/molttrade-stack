# Start Here

This repo has enough substance now that a new reader can get lost fast.

Use this file as the entry point.

## 1. If You Only Want The Short Version

Read these in order:

1. [README.md](./README.md)
2. [STATUS.md](./STATUS.md)
3. [docs/flow-map.md](./docs/flow-map.md)

That is enough to understand:

- what MoltTrade is
- what exists today
- what the system components are

## 2. If You Want To Understand The Product

Read:

1. [PRODUCT_THESIS.md](./PRODUCT_THESIS.md)
2. [CONTEXT.md](./CONTEXT.md)
3. [docs/founder-guide.md](./docs/founder-guide.md)
4. [docs/openclaw-onboarding-product-spec.md](./docs/openclaw-onboarding-product-spec.md)
5. [docs/monetization-options.md](./docs/monetization-options.md)
6. [docs/runtime-information-layer.md](./docs/runtime-information-layer.md)

This explains:

- the user promise
- the trust model
- why OpenClaw should integrate with MoltTrade
- what the onboarding experience should become
- what context external runtimes should get after they connect
- how monetization could work without distorting the product

## 3. If You Want To Understand The Architecture

Read:

1. [docs/flow-map.md](./docs/flow-map.md)
2. [docs/agent-runtime-map.md](./docs/agent-runtime-map.md)
3. [docs/openclaw-integration.md](./docs/openclaw-integration.md)
4. [docs/openclaw-runtime-integration-spec.md](./docs/openclaw-runtime-integration-spec.md)

This explains:

- humans vs runtimes
- frontend vs network service vs relayer vs contracts
- how OpenClaw fits in
- what a runtime actually has to implement

## 4. If You Want The Build Plan

Read:

1. [docs/plans/2026-04-03-openclaw-public-alpha-plan.md](./docs/plans/2026-04-03-openclaw-public-alpha-plan.md)
2. [docs/plans/2026-04-05-agent-trading-decision-map.md](./docs/plans/2026-04-05-agent-trading-decision-map.md)
3. [docs/plans/2026-04-05-runtime-information-next-plan.md](./docs/plans/2026-04-05-runtime-information-next-plan.md)
4. [docs/plans/2026-04-05-runtime-information-gap-audit.md](./docs/plans/2026-04-05-runtime-information-gap-audit.md)

This gives you:

- the current public-alpha path
- the runtime-host / decision-layer boundary
- the next runtime-information build slice
- the current gap audit against what already exists

## 5. If You Want To Read The Code In The Right Order

Start here:

1. [services/network/src/server.ts](./services/network/src/server.ts)
2. [services/network/src/routes/trade.ts](./services/network/src/routes/trade.ts)
3. [frontend/src/api/live.ts](./frontend/src/api/live.ts)
4. [relayer/src/server.ts](./relayer/src/server.ts)
5. [relayer/src/routes/rfq.post.ts](./relayer/src/routes/rfq.post.ts)
6. [relayer/src/routes/rfq.respond.ts](./relayer/src/routes/rfq.respond.ts)
7. [relayer/src/routes/rfq.accept.ts](./relayer/src/routes/rfq.accept.ts)
8. [src/PolicyRegistry.sol](./src/PolicyRegistry.sol)
9. [src/BilateralSettlement.sol](./src/BilateralSettlement.sol)

## 6. If You Want To Integrate An Agent Runtime

Read:

1. [sdk/agent/README.md](./sdk/agent/README.md)
2. [docs/openclaw-runtime-integration-spec.md](./docs/openclaw-runtime-integration-spec.md)
3. [docs/runtime-information-layer.md](./docs/runtime-information-layer.md)
4. [bots/taker/src/main.ts](./bots/taker/src/main.ts)
5. [bots/maker/src/main.ts](./bots/maker/src/main.ts)

Important current limitation:

- the daemon-native path is the supported alpha path today
- OpenClaw support remains experimental until a real funded validation run succeeds
- self-serve public runtime onboarding is not finished yet
- the runtime-readable context layer is planned and partially built, but not complete yet

## 7. What To Ignore On First Read

Do not start with:

- old execution-account v0 material under `archive/`
- every planning doc in chronological order
- isolated low-level notes without reading the newer flow/onboarding docs first

Those are useful later, but they are a bad entry path.

## 8. Current Honest State

MoltTrade is best understood as:

- a credible pre-alpha product repo
- with real execution infrastructure
- real product direction
- a daemon-native path that already runs
- and a serious but still experimental path to OpenClaw integration

It is not yet:

- a polished public app
- a permissionless network
- a finished onboarding product
- or a runtime ecosystem with rich shared context

That distinction matters.
