# Cloudflare migration plan

This directory contains the Cloudflare replacement work for Dominion AI Trading Desk.
Migration work is isolated on `cloudflare-backend-migration`. The production Worker branch
remains `cloudflare-deploy`. Do not merge, push to the production branch, deploy, or alter the
existing Netlify projects without the user's explicit approval for the single final cutover.

## Actual repository build configuration

The checked-in configuration is `wrangler.jsonc` and the Worker entrypoint is
`src/worker.js`. It wraps the generated OpenNext handler and adds the scheduled cTrader
adapter. Static assets are served from `.open-next/assets` through the `ASSETS` binding.
Do not use the old `./dist` instruction.

Relevant package scripts:
- `npm run build`: Next.js application build.
- `npm run build:cloudflare`: OpenNext Cloudflare Worker build.
- `npm run preview`: builds and previews the Worker locally.
- `npm run deploy`: builds and deploys; this is production-affecting and must not be run
  without explicit final-cutover approval.
- `npm run check:cloudflare-worker`: Wrangler dry-run validation.

The migration CI currently validates the Android web bundle, Next.js build, OpenNext Worker
build, custom Worker entrypoint, and phone-bridge tests. These are build validations, not a
deployment or proof of live Cloudflare bindings/secrets.

## Actual Worker configuration

The current `wrangler.jsonc` declares:
- Worker name: `dominion-ai-trading-desk-api`
- Main entry: `src/worker.js`
- Assets: `.open-next/assets`, binding `ASSETS`
- D1 binding: `CTRADER_DB`
- D1 database: `dominion-ai-trading-desk-db`
- D1 database ID: `20d2cde7-dc0f-44ce-a517-452d50f83437`
- Migration directory: `cloudflare/migrations`
- Cron: `*/5 * * * *` (every five minutes)

Important: the cron currently runs every five minutes, not every minute. Do not change this
cadence until the scheduled execution design and runtime limits have been reviewed and tested.
The cTrader cycle is not approved for automated execution.

## Service boundaries and implementation status

The Worker entrypoint delegates HTTP requests to the generated OpenNext handler and delegates
scheduled events to `src/cloudflare/scheduled-ctrader-cycle.js`.

The repository contains Worker-native OAuth, token encryption, demo-account verification,
admin-session and HMAC helpers, D1 persistence primitives, and a scheduled-cycle adapter.
These source components and CI tests do not by themselves establish that the production D1
binding, migrations, Worker secrets, Spotware callback registration, or broker session are
configured and operational.

The scheduled adapter invokes `runCTraderDemoStrategyCycle` only when the D1 binding is
available. The complete broker execution dependency graph, reliable session lifecycle,
recovery, and end-to-end demo lifecycle still require review and acceptance testing. Keep
automation disabled by default and do not place an order during migration or deployment checks.

## Storage migration

The existing Netlify service stores OAuth state, encrypted view-only and trading token records,
engine configuration, engine status/events, replay nonces, and execution locks in its Blob store.

The Cloudflare replacement uses a separate D1 namespace for structured records and atomic
uniqueness/leases, with sensitive values in Worker secrets. It must NOT point at, overwrite, or
delete the Netlify Blob store. Existing encrypted token ciphertext is not assumed portable
until the encryption format and key are verified. Preserve separate view-only and trading
token records.

The checked-in D1 migrations are:
- `0001_initial_schema.sql`
- `0002_execution_recovery.sql`
- `0003_crypto_phone_bridge.sql`
- `0004_admin_login_limits.sql`

The presence of migration files and a D1 binding declaration does not prove migrations have
been applied to the target database. Verify migration history against the intended Cloudflare
environment before cutover. Never print or expose secret values while checking configuration.

## Required runtime configuration

The Worker implementation expects separately configured values for the cTrader client ID,
client secret, token encryption key, and exact Worker callback URL. Administrator/session and
crypto phone-bridge secrets must also be provisioned as secrets where their routes require them.
Do not copy secrets into Git, chat, frontend build variables, browser storage, or logs.

The exact OAuth callback URL must be registered with Spotware only after the complete Worker
callback is configured and reviewed. Keep the old Netlify callback and existing encrypted token
records intact until the replacement has passed acceptance.

## Security and trading safety

- Keep the cTrader demo endpoint hard-coded and reject live account identifiers.
- Preserve OAuth state validation, secure HttpOnly cookies, exact redirect URI checks, and
  separate view-only versus trading authorization.
- Use Worker Web Crypto for HMAC verification and constant-time comparison.
- Never return access/refresh tokens, encryption keys, or raw broker payloads to the browser.
- Keep scheduled automation disabled by default and require explicit dashboard enablement.
- Keep live trading disabled; do not add production trading endpoints.
- Do not place an order during OAuth, status verification, migration, or deployment checks.
- Treat a successful build as build validation only, not proof of a working broker connection.

## Known blockers

- The Netlify Blob store has no automatic Cloudflare equivalent. A safe, explicit data
  migration path is required; the old store must remain intact.
- The exact target D1 migration state must be verified in Cloudflare before cutover.
- Worker secrets and runtime variables must be verified by presence only, without revealing
  their values.
- The cTrader execution cycle has a large dependency graph and requires a complete audit of
  its legacy Blob/API dependencies.
- Cloudflare WebSocket support does not imply a permanent broker session. The design must
  handle disconnects, runtime restarts, re-authentication, state reconstruction, and duplicate
  scheduled delivery. If the Worker runtime cannot meet those requirements, keep execution on
  a suitable persistent runtime and use Cloudflare for stateless APIs/OAuth/storage.
- The Python crypto engine is a separate runtime and is not made operational by this Worker.
- Crypto cross-exchange scanning is currently a paper monitor; the Binance Testnet gap executor
  is not connected. Bitget and HTX are market-data sources only. HTX fee verification is still
  missing, so net-edge qualification involving HTX remains blocked.

## Release sequence

1. Finish code, dependency, OAuth, access-control, storage, and runtime review on the migration
   branch.
2. Verify the D1 migration history and required Worker secrets/variables in the intended
   Cloudflare environment without exposing their values.
3. Test OAuth and safe status endpoints without placing an order.
4. Verify the complete demo engine lifecycle, reconnect/recovery behavior, idempotency, risk
   gates, and emergency stop using mocks and then an explicitly approved demo test.
5. Verify the Android-to-Worker phone bridge and scanner status end to end.
6. Preserve the old Netlify projects, callback, and Blob data throughout acceptance.
7. Obtain explicit user approval before the single final production cutover.
