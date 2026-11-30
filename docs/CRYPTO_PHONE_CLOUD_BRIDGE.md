# Android phone-to-cloud crypto status bridge

## Security boundary

The phone remains responsible for continuous public market scanning and Binance Spot Testnet execution. The Cloudflare Worker is only a status/control-plane receiver; it does not poll Android localhost, place Binance orders, or receive Binance API keys.

The phone sends a small allowlisted status snapshot and recent price-gap opportunity summaries to `POST /api/crypto/phone/status`. It never sends exchange credentials, account payloads, raw exchange responses, order-list IDs, order identifiers, or signed exchange requests. The server strips unknown fields before storing the snapshot in D1.

The phone authenticates each request with HMAC-SHA256 over:

```text
<unix_timestamp_seconds>\n<unique_nonce>\n<exact_raw_json_body>
```

Headers:
- `x-dominion-timestamp`: 10-digit Unix seconds; accepted within five minutes.
- `x-dominion-nonce`: unique random URL-safe value, at least 32 characters.
- `x-dominion-signature`: lowercase/uppercase hex HMAC-SHA256.

The HMAC secret is separate from the Binance key and cTrader OAuth token. The Worker rejects missing/weak secrets, stale timestamps, malformed signatures, oversized bodies, and replayed nonces. A D1 nonce table prevents replays. The dashboard read endpoint requires a signed Dominion administrator session and reports the last heartbeat as connected only when it is no older than three minutes.

## Cloudflare setup (after source validation)

1. Apply migrations `0001` through `0004` in order.
2. Configure `CRYPTO_PHONE_BRIDGE_SECRET` as a Worker secret and keep the same secret in Android Keystore only.
3. Configure `DOMINION_ADMIN_PASSWORD` as a unique random password of at least 16 characters.
4. Configure `DOMINION_SESSION_SECRET` as an independent random secret of at least 32 characters.
5. Do not put any of these secrets in GitHub, a JavaScript bundle, local files, logs, or Binance credential fields.

The administrator password and session secret are separate. The password is checked only by the server; the session secret signs an eight-hour HttpOnly, Secure cookie. Login attempts are rate-limited per source IP in D1. The app provides login and logout screens. No paid Cloudflare Access application is required.

The development branch also includes a Python HMAC sender, a 30-second optional heartbeat loop, Android Keystore storage using a dedicated encryption-key alias, and Settings controls to save/clear the HTTPS endpoint and bridge secret. The Android foreground service loads the secret natively and passes it only to the embedded Python sender; it is never returned to JavaScript. These source changes are not yet a verified phone connection: do not treat the bridge as connected until the APK builds and a real-device relay smoke test succeeds.

## API boundary

- `POST /api/crypto/phone/status`: HMAC-authenticated phone snapshot receiver. It does not use the administrator cookie; its HMAC, timestamp, nonce, payload allowlist and D1 replay checks are its authentication boundary.
- `GET /api/crypto/phone/read`: requires a valid Dominion administrator session.
- `/operator/ctrader` and cTrader control routes: require the same signed administrator session and same-origin checks.

The phone heartbeat is status telemetry only. It cannot enable/disable Testnet orders or change trading configuration. Binance Testnet order execution remains local to the Android foreground service and subject to its separate on-device safety gates.
