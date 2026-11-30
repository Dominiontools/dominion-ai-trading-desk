# Android phone-to-cloud crypto status bridge

## Security boundary

The phone remains responsible for continuous public market scanning and Binance Spot Testnet execution. The Cloudflare Worker is only a status/control-plane receiver; it does not poll Android localhost, place Binance orders, or receive Binance API keys.

The first relay is deliberately one-way: the phone sends a small allowlisted status snapshot and recent price-gap opportunity summaries to `POST /api/crypto/phone/status`. It never sends exchange credentials, account payloads, raw exchange responses, order-list IDs, order identifiers, or signed exchange requests. The server strips unknown fields before storing the snapshot in D1.

The phone authenticates each request with HMAC-SHA256 over:

```text
<unix_timestamp_seconds>\n<unique_nonce>\n<exact_raw_json_body>
```

Headers:
- `x-dominion-timestamp`: 10-digit Unix seconds; accepted within five minutes.
- `x-dominion-nonce`: unique random URL-safe value, at least 32 characters.
- `x-dominion-signature`: lowercase/uppercase hex HMAC-SHA256.

The HMAC secret is a separate bridge secret, never a Binance key or cTrader OAuth token. The Worker rejects missing/weak secrets, stale timestamps, malformed signatures, oversized bodies, and replayed nonces. A D1 nonce table prevents replays. The dashboard read endpoint is protected by Cloudflare Access and reports the last heartbeat as connected only when it is no older than three minutes.

## Cloudflare setup (after source validation)

1. Apply `0003_crypto_phone_bridge.sql` after the existing D1 migrations.
2. Generate a unique random bridge secret of at least 32 characters.
3. Add it as the Worker runtime secret `CRYPTO_PHONE_BRIDGE_SECRET`.
4. Keep the same secret in Android Keystore only. Do not put it in GitHub, a JavaScript bundle, local files, logs, or Binance credential fields.

The development branch now includes a Python HMAC sender, a 30-second optional heartbeat loop, Android Keystore storage using a dedicated encryption-key alias, and Settings controls to save/clear the HTTPS endpoint and bridge secret. The Android foreground service loads the secret natively and passes it only to the embedded Python sender; it is never returned to JavaScript. The app must be stopped and restarted after changing bridge settings. These source changes are not yet a verified phone connection: do not treat the bridge as connected until the APK builds and a real-device relay smoke test succeeds.

## API and Access boundary

- `POST /api/crypto/phone/status`: HMAC-authenticated phone snapshot receiver. Do **not** protect this route with Cloudflare Access; the phone cannot carry the administrator's Access browser session. Its HMAC, timestamp, nonce, payload allowlist and D1 replay checks are its authentication boundary.
- `GET /api/crypto/phone/read`: Cloudflare Access-protected dashboard read endpoint. Restrict Access to the single approved operator email.
- `/operator/ctrader` and cTrader control routes: protect with Cloudflare Access.

The write and read operations intentionally use different paths so an Access policy on the dashboard read endpoint cannot block phone heartbeats. Do not create a broad Access bypass for the Worker hostname and do not apply an Access-only policy to the HMAC POST endpoint.

A phone heartbeat is status telemetry only. It cannot enable/disable Testnet orders or change trading configuration. Binance Testnet order execution remains local to the Android foreground service and subject to its separate on-device safety gates.
