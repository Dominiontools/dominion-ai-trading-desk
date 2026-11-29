# cTrader Cloudflare port: dependency and safety review

Reviewed on 2026-11-27 from the existing cTrader service source. This is an engineering
checkpoint, not a claim that cTrader has been migrated or tested against a broker.

## Existing behavior that must be preserved

### OAuth callback

The current callback:
- Starts separate `view-only` and `trading` authorization flows.
- Uses the exact registered Netlify redirect URI and a 10-minute, one-time browser state.
- Exchanges the authorization code with the cTrader token endpoint.
- Verifies application authorization, requested permission scope, and an account whose
  `isLive` flag is explicitly false using the cTrader demo Open API.
- Encrypts access and refresh tokens with AES-256-GCM using a 32-byte base64 key.
- Stores view-only and trading tokens/status separately.
- Does not place an order during authorization.

A Cloudflare port must use a newly registered callback URI only after the new callback is
implemented and reviewed. Never change the Spotware redirect URI or existing Netlify callback
as part of this branch work.

### Status endpoint

The existing status endpoint:
- Reads the separate view-only or trading token record.
- Decrypts tokens only on the server.
- Re-verifies the cTrader demo account and permission scope when a status record is missing.
- Returns only safe connection metadata; it never returns tokens.
- Uses a strict origin allowlist for browser CORS.

### Engine control and execution

The control endpoint requires an HMAC signature, a recent timestamp, a unique nonce,
explicit confirmation before enabling demo automation, and a verified trading-scope demo
authorization. It validates profile, threshold, symbols and risk limits. Defaults are
disabled, 0.5% maximum risk per trade, 2% daily loss limit and one open position.

The execution cycle is a large dependency graph (approximately 48 KB in the current source)
that includes broker session handling, symbol metadata, sizing, protected order placement,
position monitoring, partial close, emergency close and recovery. The scheduled trigger is
one minute, not a high-frequency execution loop.

## Cloudflare port blockers

1. The Worker currently has no D1 binding or database ID. The D1 schema exists in source,
   but no database has been provisioned or migrated.
2. The existing encrypted token format is documented as AES-256-GCM, but ciphertext must
   not be copied until the exact key and record compatibility are confirmed through a
   secure migration procedure.
3. The cTrader service uses a long-lived outbound WebSocket session. Cloudflare Workers
   runtime support, session lifetime, execution limits and broker protocol compatibility
   must be tested before moving the execution cycle.
4. The current dashboard still calls the old Netlify URLs. Those URLs must remain in place
   until the Cloudflare replacements pass end-to-end checks.
5. The old Netlify Blob store and both Netlify projects are preservation-only. No deletion,
   overwrite, credential rotation or redeployment is part of this work.

## Next safe implementation sequence

1. Add and verify a Cloudflare D1 binding in a non-production environment, then apply
   `0001_initial_schema.sql`. The isolated D1 helper now includes atomic lease acquisition,
   owner-checked renewal, owner-checked release, and one-time request nonce insertion
   for replay protection; these are tested with a mocked D1 API,
   not yet against a provisioned Cloudflare database.
2. Implement atomic one-time OAuth state consumption and AES-GCM token encryption/decryption
   using Worker Web Crypto APIs.
3. Implement callback and safe status routes without exposing tokens; test with mocked cTrader
   responses before a real OAuth attempt.
4. Verify the cTrader WebSocket feasibility independently. If the Worker runtime cannot
   reliably host the session, keep the broker execution service on a suitable persistent
   runtime rather than forcing it into a Worker.
5. Port engine control only after the secure storage and replay-protection layer is verified.
6. Keep scheduled execution disabled until the user explicitly enables demo automation.
7. Do not merge or deploy to the production branch until the user approves the final release.


## Runtime finding: broker WebSocket must be reconnectable

Checked against Cloudflare's current Workers documentation on 2026-11-27:

- Workers support WebSocket connections, but runtime updates can terminate existing
  connections; Cloudflare explicitly requires clients to reconnect and restore state.
- A plain Worker isolate does not provide durable process state for a broker session.
- Durable Objects are the preferred Cloudflare primitive for reliable long-lived WebSocket
  coordination. However, outbound WebSockets do not use the WebSocket hibernation API; an
  open outbound connection prevents Durable Object eviction for up to 15 minutes, and
  subsequent I/O can extend its in-memory lifetime.
- Cron Trigger and Durable Object Alarm invocations have a 15-minute wall-time limit.
  An HTTP request can remain active while its client remains connected, but this is not a
  substitute for a fault-tolerant background trading process.

Engineering decision:

1. Do not run the cTrader trading loop as an ordinary request handler or rely on one
   in-memory Worker WebSocket surviving indefinitely.
2. Prototype the cTrader broker connection inside a Durable Object, with explicit
   heartbeat, reconnect/backoff, broker re-authentication, state reconstruction from D1,
   duplicate-order protection and a fail-closed disconnect state.
3. Test broker disconnects, Worker runtime restarts, Durable Object eviction, stale quotes,
   and duplicate scheduler delivery before any demo order is permitted.
4. If the prototype cannot meet broker-session reliability and execution timing, retain
   the cTrader execution process on a persistent runtime and use Cloudflare for the
   stateless API, OAuth callback, encrypted storage and dashboard routing.

This is a design decision based on platform documentation, not proof that the cTrader
Open API session has passed a live connectivity test. No broker connection or order was
attempted by this review.


## Control authentication prototype

Added `src/cloudflare/ctrader-control-auth.js` as a Worker-native Web Crypto verifier for
the existing control request signature format:
`HMAC-SHA256(secret, timestampText + "." + nonce + "." + rawBody)`.
It rejects malformed or stale timestamps, malformed UUID-style nonces, weak/missing
secrets, oversized request bodies and invalid signatures. Tests cover valid signatures,
tampering, stale requests and malformed headers.

This helper does not consume or persist a nonce, parse/validate the control JSON, read
environment secrets, check cTrader account status, or enable automation. The route must
call the D1 one-time nonce primitive after signature verification and before processing
the request, then apply all existing demo-only/risk/explicit-confirmation checks. No
control route has been connected and no engine setting can be changed through this helper.


## OAuth URL and token validation primitives

Added `src/cloudflare/ctrader-oauth.js` with two isolated helpers:

- Builds the cTrader authorization URL for either view-only (`accounts`) or trading scope.
- Requires the redirect URI to be HTTPS, same-origin with the Worker request, and exactly
  `/api/ctrader/oauth/callback`; it rejects open redirects and malformed state.
- Validates the token exchange response before encryption or persistence, including both
  access and refresh tokens and a positive expiry.

Tests cover both access modes, callback-origin/path validation, malformed state, and
incomplete/error token responses.

These are primitives only. No OAuth start or callback route is enabled yet, no cTrader
credentials are configured in Cloudflare, and no authorization request has been sent.
The callback URI must be registered in the Spotware app only after the complete callback
route is implemented and reviewed. The old Netlify redirect remains unchanged.


## Cloudflare OAuth route implementation

The migration branch now contains:
- `GET /api/ctrader/oauth/start?mode=view-only|trading`: validates the requested mode and required public client/callback settings, creates a 32-byte random base64url state, stores only its SHA-256 hash in D1 with a 10-minute expiry, and redirects to cTrader.
- `GET /api/ctrader/oauth/callback`: consumes the one-time D1 state before exchanging the authorization code, validates the token response, verifies the granted permission scope against the cTrader demo Open API, authenticates a demo account, encrypts the token record with AES-256-GCM, and stores only encrypted tokens and safe demo status metadata.
- `src/cloudflare/ctrader-demo-verification.js`: demo-only app auth, account-list, permission-scope and account-auth sequence. It rejects missing demo accounts and mismatched account authentication.
- The callback returns a minimal no-store HTML result and does not expose tokens, account identifiers, authorization codes, or provider error detail.

Required Cloudflare Worker secrets/settings are `CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET`, `CTRADER_TOKEN_ENCRYPTION_KEY`; `CTRADER_REDIRECT_URI` is a non-secret URL setting. The D1 binding must be named `CTRADER_DB` and the migration in `cloudflare/migrations/0001_initial_schema.sql` must be applied. The registered Spotware callback must be the exact Worker URL plus `/api/ctrader/oauth/callback`.

This is source implementation only. No D1 database/binding or secrets have been provisioned, no Spotware callback has been changed, and no live cTrader authorization has been attempted. The old Netlify callback and deployments remain untouched. The route does not place orders or enable automation; demo trading control and the broker-session runtime remain separate unfinished work.


## Cloudflare outbound WebSocket runtime decision (verified Nov 27, 2026)

Cloudflare Workers officially supports outbound connections with `new WebSocket(url)`, so the short-lived OAuth demo-account verification helper can use the cTrader demo endpoint and close its socket after account authentication. See:
- https://developers.cloudflare.com/workers/examples/websockets/
- https://developers.cloudflare.com/workers/runtime-apis/websockets/

This does **not** make a permanently resident cTrader execution process safe by itself. Cloudflare's Durable Objects documentation states that outgoing WebSockets do not use WebSocket hibernation; an open outbound socket can prevent eviction for up to 15 minutes, after which normal eviction may occur. Runtime updates and crashes can also disconnect Worker WebSockets. See:
- https://developers.cloudflare.com/durable-objects/best-practices/websockets/

Therefore:
1. Use a short-lived Worker outbound WebSocket for OAuth/demo-account verification only.
2. Do not report a permanently connected trading engine merely because the OAuth verification succeeded.
3. Before demo execution is enabled, prototype a Durable Object session with bounded reconnect/backoff, broker re-authentication, heartbeat freshness, D1-backed state reconstruction, and duplicate-order protection.
4. Test forced disconnect, eviction/restart, stale heartbeat, duplicate scheduled invocation, and partially acknowledged order recovery.
5. If those tests cannot demonstrate safe recovery within Cloudflare's execution model, keep the broker execution process on a persistent runtime and use Cloudflare for OAuth, API, and secure storage.

No Durable Object namespace, D1 database, secrets, or live broker connection has been provisioned by this documentation change.


## Encrypted demo-token renewal

`src/cloudflare/ctrader-token-service.js` now provides a server-only token loader:
- Reads only the requested view-only or trading token record from D1.
- Decrypts the AES-256-GCM record and checks its demo environment, access kind, account binding, and expiry metadata.
- Returns a still-valid token without a network request.
- Refreshes a token when it is expired or within the configured 60-second safety window.
- Encrypts the replacement token before writing it back to D1.
- Never exposes tokens through the dashboard status response.

The helper is not yet wired to an execution route. Callers must keep its returned credentials in server memory only, never log them or serialize them to a client. The existing callback continues to leave automation and live trading disabled.


## cTrader WebSocket heartbeat requirement

The Cloudflare session client now sends cTrader `ProtoHeartbeatEvent` (payload type 51) every 10 seconds while its socket is open and clears the interval on close. Spotware's connection guide requires a heartbeat every 10 seconds to keep a connection alive; its common-messages reference identifies payload type 51:
- https://help.ctrader.com/open-api/connection/
- https://help.ctrader.com/open-api/common-messages/

This heartbeat is covered by a unit test. It does not prove a real broker connection or make the Worker session persistent. The execution-cycle design must still close sessions cleanly and recover from disconnects/restarts.

## Execution recovery migration (0002)

`cloudflare/migrations/0002_execution_recovery.sql` adds three D1 tables:

- `ctrader_active_positions`: one durable broker-confirmed active-position snapshot per demo account.
- `ctrader_order_intents`: immutable client order IDs and a constrained state machine (`PREPARED`, `SUBMITTED`, `FILLED`, `REJECTED`, `UNKNOWN`).
- `ctrader_engine_events`: bounded account-scoped recovery events.

`ctrader-execution-recovery-store.js` reserves each client order ID before broker submission, enforces state transitions, persists broker snapshots, and reads non-terminal intents. A `PREPARED`, `SUBMITTED`, or `UNKNOWN` intent blocks a fresh entry until broker reconciliation resolves it. An uncertain network result must never trigger a blind resubmission.

`ctrader-execution-reconciliation.js` compares the authoritative cTrader open-position list against the saved D1 snapshot. It allows a flat state only when both sources are flat. Untracked positions, missing broker positions, multiple positions, changed volume/side/symbol, or missing broker-side SL/TP protection fail closed.

**Operational status:** this migration is source-only. It has not been applied to a Cloudflare D1 database, no D1 binding or secrets have been configured, and no Worker deployment has been made. The reconciliation helpers are unit-tested only; they do not establish live broker connectivity or production readiness.
## Controlled demo-cycle preflight

`src/cloudflare/ctrader-demo-cycle-preflight.js` is the first orchestration layer for the future cTrader demo cycle. It reads the validated demo config and verified trading-scope status, loads/refreshes the encrypted demo token, acquires an account-scoped D1 execution lease, authenticates the exact selected demo account, and obtains a fresh broker reconciliation snapshot.

Before returning a safe reconciliation result, it compares broker positions with the D1 recovery snapshot, blocks any unresolved order intent or pending broker order, applies the demo session guard, records a bounded event, and releases the lease/session in `finally`.

**Important boundary:** this preflight does not place, amend, or close orders and is not yet connected to a public Worker route or scheduler. A successful preflight only means broker/D1 state is reconciled and no unresolved order exists. The legacy strategy, risk sizing, protected order submission, position management, and restart recovery still need a complete Cloudflare port and broker demo integration tests before any execution cycle can be enabled.
## Strategy and risk helper port

The existing `ctrader-risk.mjs` logic has been ported to `src/cloudflare/ctrader-risk.js`: broker money precision, daily realized P/L and cash-flow accounting, fee-aware round-trip commission, 0.5% hard-capped position sizing, and partial-close planning/reconciliation.

The existing `ctrader-strategy.mts` logic has been ported to `src/cloudflare/ctrader-strategy.js`, retaining the scalp (5m/1h), intraday (15m/4h), and swing (4h/1d) profiles and its EMA/RSI/MACD, ATR, structure, liquidity sweep, order-block, fair-value-gap, Fibonacci, and London/New York session confluence checks. The session filter is in `ctrader-session.js` and retains IANA timezone/DST handling.

These are strategy/risk primitives only. They have not yet been wired to a Cloudflare order cycle. The next port must preserve the legacy checks for USD deposit currency, symbol quote currency, verified broker fee metadata, minimum stop/target distances, price direction, slippage, margin, broker-side protection, daily stop, one-position limit, partial fills, and emergency close. No order route should call these primitives until that full flow and its restart/failure tests are in place.
## Broker-confirmed close helper

`src/cloudflare/ctrader-close.js` ports the legacy close helper. It treats a close request or timeout as inconclusive, re-reads the broker position list, rejects ambiguous duplicate matches, and reports `closed: true` only when the broker no longer reports that exact position. This helper is not yet wired into an execution route.

## One-shot durable demo order submission guard

Added `src/cloudflare/ctrader-order-submission.js` as a narrow execution primitive. It
atomically reserves the client order ID in D1, advances the intent to `SUBMITTED`
before making the single broker request, and never retries that request automatically.
If the broker call throws or times out, it records `UNKNOWN` and returns
`ORDER_RESULT_UNKNOWN_RECONCILIATION_REQUIRED`. A successful response remains
`SUBMITTED_AWAITING_BROKER_RECONCILIATION`; this helper deliberately does not mark
an order filled based only on the submit response.

Tests cover reserve-before-submit ordering, duplicate intent rejection without a broker
call, and uncertain result handling. This helper is not yet connected to the strategy
cycle. The next integration must reconcile the broker's exact order/position state and
only then transition the intent to `FILLED` or `REJECTED`, persist the canonical
protected-position snapshot, and release the execution lock. No live or demo order has
been submitted by this source change.


## Exact broker confirmation and durable position recovery

- `src/cloudflare/ctrader-order-reconciliation.js` adds a separate confirmation step after an order submission returns or an uncertain result is reconciled.
- It accepts only a broker order carrying the exact submitted `clientOrderId`; it does not infer identity from symbol, side, volume, label, or timing.
- It requires a broker position ID, symbol ID, side, volume, entry price, stop-loss, and take-profit before persisting a canonical D1 active-position snapshot.
- The active-position snapshot is saved before the order intent transitions from `SUBMITTED` or `UNKNOWN` to `FILLED`. If the state transition fails, the saved broker position remains durable and the unresolved intent continues to block new entries.
- An already-stored different active position prevents an overwrite.
- The helper is not yet wired to the execution cycle. The broker API response must first be proven to expose the exact client order ID in a field that can be trusted; otherwise the intent stays unresolved and execution remains blocked.


## Execution-event account and fill validation

The order orchestration helper now requires the execution event account ID to match the
selected demo account and executionType to equal ORDER_FILLED (numeric value 3) before
position recovery or fill confirmation. Accepted, partial-fill, missing, and other event
types remain unresolved. Exact clientOrderId and linked protected-position checks still
apply. Tests cover wrong/missing account identity and accepted/partial-fill events.

This is still a source-level primitive, not a complete trading cycle. It is not yet wired
to strategy, risk and position management, has not been exercised against a real cTrader
demo account, and does not enable automated trading.
