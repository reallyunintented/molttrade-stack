# Runtime Daemon Wrapper Examples

These scripts show the contract expected by `DECISION_ENGINE=command`:

- stdin: one JSON decision request
- stdout: one JSON decision response
- exit `0` only when stdout is valid JSON

The Claude/Codex wrappers are intentionally thin. You still need to provide a
non-interactive host command through an environment variable that:

1. accepts a prompt on stdin
2. returns JSON only on stdout
3. exits nonzero on failure

The OpenClaw wrapper is now more specific: it calls `openclaw agent --json`
directly and normalizes the reply payload into the daemon's smaller decision
schema.

Examples:

- `OPENCLAW_WRAPPER_COMMAND`
- `CLAUDE_WRAPPER_COMMAND`
- `CODEX_WRAPPER_COMMAND`

The daemon itself stays host-agnostic. These wrappers are where host-specific
CLI prompt shaping belongs.

## OpenClaw Notes

The OpenClaw wrapper expects a scriptable CLI surface:

- `openclaw onboard --non-interactive` for setup
- `openclaw agent --json` for one-shot decisions

Useful environment variables:

- `OPENCLAW_WRAPPER_COMMAND`
  Default: `openclaw`
  You can override this with a full command prefix such as
  `"/path/to/node24 /path/to/openclaw.mjs"`.
- `OPENCLAW_AGENT_ID`
  Default: `main`
- `OPENCLAW_SESSION_ID`
- `OPENCLAW_TO`
- `OPENCLAW_THINKING`
- `OPENCLAW_TIMEOUT_SECONDS`
- `OPENCLAW_FORCE_LOCAL`

Validation so far:

- `openclaw agent --help` works under Node 24
- `openclaw agent --json` keeps stdout empty on failure and writes diagnostics
  to stderr
- the CLI returns a structured gateway response containing `runId`, `status`,
  `summary`, and `result.payloads`

## Oracle Shadow Probe

The daemon can now load live oracle-backed market references without moving the
settlement plane off Base.

Current ready-made probe configs:

- `../market-reference.oracle.weth-usdc.json`
- `../market-reference.oracle.cbbtc-weth.json`
- `../market-reference.oracle.usdt-usdc.json`

Recommended first probe:

- `WETH/USDC`

Why:

- it stays inside the current alpha asset boundary
- it uses the official Ethereum mainnet `ETH/USD` Chainlink feed
- it is the easiest path from local probe to a real hosted shadow run

Suggested setup:

```bash
cd /home/notprinted/fi/molttrade/runtime/daemon
cp .env.oracle.example .env.oracle
```

Then edit:

- `MARKET_REFERENCE_RPC_URL`
- the normal daemon connection values such as `NETWORK_URL`, `RELAYER_URL`,
  agent IDs, and keys

Run in shadow mode:

```bash
cd /home/notprinted/fi/molttrade/runtime/daemon
npm run start:oracle:shadow
```

Shadow mode means:

- `MARKET_REFERENCE_PROVIDER=oracle`
- reference data is loaded and passed into decisions
- stale references remain audit-only
- fresh references can be blocked by `MAX_EXTERNAL_PRICE_DEVIATION_BPS`

Recommended first guarded rollout:

```bash
MARKET_REFERENCE_MAX_AGE_SECONDS=7200
MAX_EXTERNAL_PRICE_DEVIATION_BPS=100
```

This matches the current daemon behavior:

- stale oracle references are audited but do not block
- external deviation blocks only when the reference is fresh
