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
10. [ ] Configure Cloudflare Access policy and runtime secrets after source validation; obtain explicit approval before the one final production deployment.

## Cloudflare Access requirements for cTrader settings

The control route fails closed unless these runtime variables are configured in Cloudflare:

- `CF_ACCESS_ISSUER`: the HTTPS issuer URL for the Cloudflare Access team.
- `CF_ACCESS_AUD`: the Access application's audience tag.
- `CTRADER_CONTROL_EMAIL`: the one operator email allowed to change settings.

The Cloudflare Access application must protect the dashboard and inject its signed JWT. The route independently verifies the JWT signature, issuer, audience, expiry, and allowed email. It also requires a same-origin request and a unique D1 nonce. No Access settings or secrets have been configured yet.

The control route deliberately rejects `enabled: true` with `CTRADER_EXECUTION_RUNTIME_NOT_READY`. Do not enable automation until the full execution and recovery path is connected and tested.

## Android cTrader authorization and operator controls

The Capacitor APK is a local WebView, so its API requests must not assume that a browser Cloudflare Access cookie is available inside the app. Native cTrader authorization opens the HTTPS Worker URL in the system browser through Capacitor Browser. After cTrader verifies the demo permission and stores the encrypted token, the callback offers the custom Android deep link `com.dominion.aitradingdesk://ctrader-authorized`; the generated Android manifest registers it and the app refreshes its read-only status when it resumes.

Engine settings are not submitted directly from the APK. The app opens `/operator/ctrader` in the external browser. That page uses same-origin requests, so Cloudflare Access authentication and the server-side JWT, operator-email, same-origin, D1 nonce, demo-account and live-lock checks remain in force. Do not add a service token or reusable administrator secret to the APK.

The read-only `GET /api/ctrader/status` response contains only connection/engine state and strategy settings, not broker tokens, balances, or account identifiers. Its CORS response is restricted to the Capacitor Android origin `https://localhost`; configure Cloudflare Access to allow this one read-only endpoint to be reached by the app if the site-wide Access application would otherwise block it. Keep `/operator/ctrader` and all control routes protected by Access. Do not create a broad Access bypass.

The native APK requires `NEXT_PUBLIC_CLOUD_BACKEND_URL` to be set to the final HTTPS Worker origin at build time. Until that value exists, cTrader buttons remain intentionally disabled with a configuration message. Do not invent or hard-code a temporary hostname.

## Android compatibility

The existing Capacitor/Vite build is retained temporarily as the Android compatibility build. `npm run build:legacy` validates the `dist/` bundle used by Capacitor; the production web application build is `npm run build` (Next.js). The APK workflow currently generates the Capacitor Android project and builds a debug APK from this legacy bundle. Do not remove the legacy entry point until the native bridge has a verified Next.js-compatible packaging strategy and an APK smoke test.

## Validation and deployment safety

GitHub Actions runs the test suite, the Next.js production build, and the Cloudflare OpenNext build. The `deploy` script is not used by CI. No Cloudflare deployment, D1 migration, Netlify deployment, or broker order is performed by this migration.

## cTrader scheduled runtime

The custom Worker entrypoint delegates HTTP requests to the generated OpenNext handler and runs the cTrader demo cycle from the configured five-minute Cron trigger. Each cycle obtains a short-lived authenticated cTrader WebSocket session, reconciles D1 and broker state, runs either the strategy/entry path or existing-position manager, and closes the session and releases its execution lease. Cloudflare Workers supports outbound WebSocket clients; see the [Cloudflare Workers WebSocket client documentation](https://developers.cloudflare.com/workers/examples/websockets/).

The cycle remains paused by default. The Access-protected control route can enable **demo automation only** after the server has verified the cTrader trading scope for a demo account and the operator explicitly confirms. Live trading is always forced false. A successful build does not mean a real broker test has passed.

Before the first deployment, create a Cloudflare D1 database and apply `cloudflare/migrations/0001_initial_schema.sql` followed by `0002_execution_recovery.sql`. Bind that database as `CTRADER_DB` in the Worker configuration. Configure the cTrader OAuth client ID, client secret, redirect URI, and token-encryption key as runtime secrets/variables, plus the Cloudflare Access issuer, audience, and operator email. None of these bindings or secrets have been configured by this migration work yet.

## Phone bridge receiver

The development branch now contains an HMAC-SHA256 authenticated phone status receiver at `POST /api/crypto/phone/status`, timestamp validation, D1 nonce replay protection and expired-nonce cleanup, a strict telemetry allowlist, and an Access-protected read route. The phone includes a Python HMAC sender and optional 30-second heartbeat; Android Settings stores the separate bridge secret with a dedicated Android Keystore key and passes it natively to the embedded sender. The APK build and real-device relay smoke test remain outstanding. Apply `0003_crypto_phone_bridge.sql` and configure `CRYPTO_PHONE_BRIDGE_SECRET` only after source validation. See `docs/CRYPTO_PHONE_CLOUD_BRIDGE.md`.

## Validation checkpoint (2026-11-30)

The migration branch passed the Cloudflare security/route tests, phone bridge tests, legacy Android web bundle build, Next.js production build, OpenNext Worker build, and Worker dry-run validation on commit `1af4398`. This validates source compilation only; it does not validate a live cTrader demo connection, a phone-to-cloud relay session, or a production deployment. The Android APK smoke build is a separate one-time CI step.

## Android APK smoke build checkpoint (2026-11-30)

A previous one-time APK compile smoke run succeeded. It generated and synchronized the Capacitor Android project, configured the native credential vault, and compiled a debug APK. This is a build artifact only: it is not a production release and cannot complete cTrader authorization until the final HTTPS Cloudflare backend URL and runtime configuration are supplied.

## Cloudflare account discovery (2026-11-30)

- Cloudflare Workers account subdomain: `ojuoluwamathew2022.workers.dev`.
- Intended Next.js Worker origin from `wrangler.jsonc`: `https://dominion-ai-trading-desk-api.ojuoluwamathew2022.workers.dev`.
- The intended Worker service `dominion-ai-trading-desk-api` does not yet exist in Cloudflare. The existing service `dominion-ai-trading-desk` is separate and must not be overwritten.
- D1 database `dominion-ai-trading-desk-db` exists with ID `20d2cde7-dc0f-44ce-a517-452d50f83437`; migrations 0001, 0002 and 0003 were applied in the dashboard. The D1 binding is present in `wrangler.jsonc`.
- The latest Worker/dashboard validation run passed on 2026-11-30, but its APK steps were skipped. A previous separate APK smoke run passed. Neither run is evidence of a live broker connection or a phone relay test.
- Before configuring Access, split the phone bridge read endpoint from its HMAC-authenticated POST endpoint: Cloudflare Access must protect the operator UI/control route and phone-status read route, but must not block the phone's signed POST heartbeat. Do not apply a broad Access application to the entire Worker hostname.
- No Worker deployment, Access application, runtime secret configuration, or production branch change has been performed.
