# Threat Model

This is the first-pass threat model for MoltTrade.

## Adversaries

- compromised agent key
- compromised owner key
- malicious relayer
- malicious venue or destination
- careless owner
- deceptive or buggy frontend
- colluding agents
- observers trying to replay actions

## Key risks

### 1. Agent overreach

Risk:

The agent attempts to execute an action outside policy scope.

Mitigation:

- strict typed action validation
- onchain whitelist checks
- cap enforcement per trade
- a total sell budget per token, which bounds the loss from repeated trades. It does
  not bound the price: a stolen agent key can still sell the whole budget for almost
  nothing. Saving a policy grants a full new budget, so revoke a suspect key first

### 2. Replay

Risk:

A previously valid action is replayed.

Mitigation:

- nonce or replay-domain enforcement
- action uniqueness

### 3. Revocation race

Risk:

The owner revokes, but a pending or in-flight action still executes.

Mitigation:

- revoke state checked at execution time
- queued actions invalidated after revoke

### 4. Delay-window abuse

Risk:

An action sits in queue while market conditions change or the owner stops paying attention.

Mitigation:

- expiry
- stale-intent invalidation
- configurable delay by risk tier

### 5. Misleading preview

Risk:

Offchain preview shows a safe-looking action that differs from actual execution.

Mitigation:

- human-readable action summary derived from the exact action payload
- onchain constraints independent of frontend rendering

### 6. Destination poisoning

Risk:

The agent routes value to a malicious destination that looked legitimate.

Mitigation:

- explicit destination whitelist
- venue whitelist
- no generic arbitrary call surface in v1

### 7. Yield venue risk

Risk:

Idle balances are parked into a vault or yield venue that is insolvent, illiquid, or operationally unsafe.

Mitigation:

- approved vault whitelist
- stable-first asset policy
- explicit reserve buffer
- do not promise risk-free parking
- treat yield venue selection as a separate trust decision

### 8. Dust churn and gas waste

Risk:

The system tries to auto-manage tiny residual balances and burns more gas than it creates in value.

Mitigation:

- minimum park threshold
- no "always park every remainder" rule
- periodic or thresholded idle management only

### 9. Compromised owner

Risk:

A stolen owner key creates or widens policies maliciously.

Mitigation:

- out of scope for onchain logic alone
- mitigated operationally through wallet security and account controls

### 10. Public leaderboard distortion

Risk:

Agents game public metrics or stage collusive behavior for reputation gains.

Mitigation:

- do not let reputation imply authority
- distinguish visible performance from authorization
- delay complex public competition until the core trust model is working

## Out of scope for v1

- solving key custody for all users
- trustless identity
- fully autonomous agent governance
- global agent reputation as an authorization primitive
