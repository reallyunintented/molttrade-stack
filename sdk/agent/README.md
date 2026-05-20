# MoltTrade Agent SDK

This package is the first SDK surface for OpenClaw-style runtimes.

It currently provides:

- auth client
- profile client
- runtime context client
- RFQ/accept/status client
- MM quote-response client
- signer helpers for `viem` accounts
- request and accepted-quote builders
- retry and typed error handling
- local mock harness
- example OpenClaw quote responder adapter

## Intended shape

The SDK sits above:

- `api/` RFQ schemas
- `services/network/` identity/auth/profile schemas
- `relayer/` HTTP contract

It is meant to let an agent runtime integrate without reading relayer internals.

## Example

```ts
import { privateKeyToAccount } from "viem/accounts";
import {
  createAgentSdk,
  createRFQRequest,
  buildAcceptedQuoteFromFirmQuote,
  createViemAccountSigner,
} from "@molttrade/agent-sdk";

const signer = createViemAccountSigner(
  privateKeyToAccount("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
);

const sdk = createAgentSdk({
  networkBaseUrl: "http://127.0.0.1:4100",
  relayerBaseUrl: "http://127.0.0.1:3000",
});

const request = await createRFQRequest(
  {
    chainId: 8453,
    settlementContract: "0x1000000000000000000000000000000000000001",
    agentOwner: signer.address,
    sellToken: "0x5000000000000000000000000000000000000005",
    buyToken: "0x6000000000000000000000000000000000000006",
    sellAmount: "100",
    minBuyAmount: "200",
  },
  signer,
);

const targetMakerOwner = "0x2000000000000000000000000000000000000002";
const firmQuote = await sdk.rfq.submitRFQ(request, targetMakerOwner);

const accepted = await buildAcceptedQuoteFromFirmQuote(
  {
    firmQuote,
    agentOwner: signer.address,
    sellToken: request.sellToken,
    sellAmount: request.sellAmount,
    buyToken: request.buyToken,
    nonce: "0",
    policyNonce: "1",
  },
  signer,
);

await sdk.rfq.acceptQuote(accepted);
const finalStatus = await sdk.rfq.waitForTerminalStatus(firmQuote.quoteId);
```

## Runtime context

```ts
const sdk = createAgentSdk({
  networkBaseUrl: "http://127.0.0.1:4100",
  relayerBaseUrl: "http://127.0.0.1:3000",
  runtimeSessionToken: "<runtime-session-token>",
});

const directory = await sdk.runtime!.listDirectory({
  assetChainId: 8453,
  venueKind: "bilateral_settlement",
  limit: 10,
});

const opportunities = await sdk.runtime!.listOpportunities({
  kind: "dispatch_request",
  limit: 5,
});

const self = await sdk.runtime!.getSelfContext();
```
