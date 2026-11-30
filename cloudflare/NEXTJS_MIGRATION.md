# Next.js + Cloudflare migration

## Target architecture

- One Next.js App Router application owns the dashboard and backend route handlers.
- Cloudflare Workers runs the Next.js server output through `@opennextjs/cloudflare`.
- Cloudflare D1 stores durable cTrader state; API credentials and encryption keys are Cloudflare runtime secrets.
- GitHub stores source and CI only. It must never contain broker credentials, exchange API keys, OAuth secrets, or production tokens.
- The Android crypto scanner remains a phone-local service for continuous market feeds and Binance Spot Testnet execution. The dashboard continues to reach it through the phone-local service; a request-lifecycle Worker is not a replacement for that persistent process.

## Migration status

1. [x] Add the Next.js App Router shell around the existing dashboard.
2. [x] Add the OpenNext Cloudflare adapter and Worker build configuration.
3. [x] Add Next.js health, cTrader OAuth start/callback, and status route handlers.
4. [x] Add Cloudflare Access JWT verification, operator-email allowlisting, same-origin checks, and D1 one-time nonce protection for cTrader settings.
5. [x] Add Access-protected, replay-resistant controls that allow demo automation only after verified cTrader trading permission and explicit confirmation; live trading remains locked.
6. [x] Port the cTrader demo strategy and risk precheck, one-shot durable order submission, exact broker fill confirmation, protected-position persistence, partial exits, break-even management, emergency close, and interrupted-fill recovery.
7. [x] Add a five-minute Cloudflare Cron entrypoint that invokes the short-lived cTrader demo cycle; the Worker opens and closes a broker WebSocket per cycle rather than relying on a persistent socket.
8. [~] Add the signed, replay-resistant phone status receiver, Access-protected dashboard read route, Python HMAC sender, 30-second heartbeat loop, separate Android Keystore secret, and Settings provisioning controls; the APK build and real-device relay smoke test remain outstanding.
9. [ ] Validate the full cTrader flow against the actual demo account and complete the Android crypto relay smoke test.
10. [ ] Configure Cloudflare D1, Access policy, and runtime secrets after source validation; obtain explicit approval before the one final production deployment.

## Cloudflare Access requirements for cTrader settings

The control route fails closed unless these runtime variables are configured in Cloudflare:

- `CF_ACCESS_ISSUER`: the HTTPS issuer URL for the Cloudflare Access team.
- `CF_ACCESS_AUD`: the Access application's audience tag.
- `CTRADER_CONTROL_EMAIL`: the one operator email allowed to change settings.

The Cloudflare Access application must protect the dashboard and inject its signed JWT. The route independently verifies the JWT signature, issuer, audience, expiry, and allowed email. It also requires a same-origin request and a unique D1 nonce. No Access settings or secrets have been configured yet.

The control route deliberately rejects `enabled: true` with `CTRADER_EXECUTION_RUNTIME_NOT_READY`. Do not enable automation until the full execution and recovery path is connected and tested.

## Android compatibility

The existing Capacitor/Vite build is retained temporarily as the Android compatibility build. `npm run build:legacy` validates the `dist/` bundle used by Capacitor; the production web application build is `npm run build` (Next.js). The APK workflow currently generates the Capacitor Android project and builds a debug APK from this legacy bundle. Do not remove the legacy entry point until the native bridge has a verified Next.js-compatible packaging strategy and an APK smoke test.

## Validation and deployment safety

GitHub Actions runs the test suite, the Next.js production build, and the Cloudflare OpenNext build. The `deploy` script is not used by CI. No Cloudflare deployment, D1 migration, Netlify deployment, or broker order is performed by this migration.


## cTrader scheduled runtime

The custom Worker entrypoint delegates HTTP requests to the generated OpenNext handler and runs the cTrader demo cycle from the configured five-minute Cron trigger. Each cycle obtains a short-lived authenticated cTrader WebSocket session, reconciles D1 and broker state, runs either the strategy/entry path or existing-position manager, and closes the session and releases its execution lease. Cloudflare Workers supports outbound WebSocket clients; see the [Cloudflare Workers WebSocket client documentation](https://developers.cloudflare.com/workers/examples/websockets/).

The cycle remains paused by default. The Access-protected control route can enable **demo automation only** after the server has verified the cTrader trading scope for a demo account and the operator explicitly confirms. Live trading is always forced false. A successful build does not mean a real broker test has passed.

Before the first deployment, create a Cloudflare D1 database and apply `cloudflare/migrations/0001_initial_schema.sql` followed by `0002_execution_recovery.sql`. Bind that database as `CTRADER_DB` in the Worker configuration. Configure the cTrader OAuth client ID, client secret, redirect URI, and token-encryption key as runtime secrets/variables, plus the Cloudflare Access issuer, audience, and operator email. None of these bindings or secrets have been configured by this migration work yet.
\n\n## Phone bridge receiver\n\nThe development branch now contains an HMAC-SHA256 authenticated phone status receiver at `POST /api/crypto/phone/status`, timestamp validation, D1 nonce replay protection and expired-nonce cleanup, a strict telemetry allowlist, and an Access-protected read route. The phone includes a Python HMAC sender and optional 30-second heartbeat; Android Settings stores the separate bridge secret with a dedicated Android Keystore key and passes it natively to the embedded sender. The APK build and real-device relay smoke test remain outstanding. Apply `0003_crypto_phone_bridge.sql` and configure `CRYPTO_PHONE_BRIDGE_SECRET` only after source validation. See `docs/CRYPTO_PHONE_CLOUD_BRIDGE.md`.\n