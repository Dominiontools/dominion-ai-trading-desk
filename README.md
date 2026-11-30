# DOMINION AI TRADING DESK

A demo-first automated trading platform for Forex, Gold, and Crypto. One central Desk Manager coordinates eight specialist agents while separate market adapters enforce market-specific data, risk, and execution rules.

## Current delivery status

The `cloudflare-backend-migration` branch contains the Next.js App Router application, OpenNext Cloudflare Worker entrypoint, D1 persistence, first-party Dominion administrator authentication, protected cTrader demo controls, a scheduled cTrader demo-cycle handler, and the authenticated Android phone-status bridge.

**This is not yet a completed or deployed product.** Source validation has passed, but the following acceptance gates remain:
- Create the separate Cloudflare Worker service `dominion-ai-trading-desk-api` without replacing the existing `dominion-ai-trading-desk` Worker.
- Configure runtime secrets and bindings privately in Cloudflare.
- Complete cTrader OAuth against the user's actual demo account and verify demo trading permission.
- Exercise the scheduled cTrader engine against the broker demo environment, including order protection, recovery, and emergency close.
- Build the final Android APK with the actual HTTPS Worker URL and complete a real-device install and phone-to-cloud heartbeat test.
- Verify the phone-local crypto scanner against live public exchange feeds and safely exercise Binance Spot Testnet order placement and close.
- Run final acceptance checks before the user's one approved production deployment.

No production deployment, live trading, or production broker order is authorized by this branch.

## Eight agents

1. **SCANNER** — identifies configured market conditions and candidate setups.
2. **RISK** — validates risk, sizing, exposure, and safety limits.
3. **SNIPER** — routes eligible demo/testnet execution requests through the relevant market adapter.
4. **WHALE** — monitors large-participant activity only where reliable data is connected.
5. **RUG** — checks crypto contract/liquidity/developer-wallet risks; for Forex it monitors feed and broker anomalies.
6. **EXIT** — manages protective stops, targets, trailing stops, partial exits, and emergency close.
7. **HYPE** — evaluates social sentiment for crypto and economic/news sentiment for Forex.
8. **DESK MANAGER** — coordinates agents and records decisions; it never places orders.

## Trading and safety boundaries

- cTrader execution is restricted to the broker demo environment; live accounts are rejected.
- Binance Spot Testnet is the initial crypto execution venue. Bitget and HTX are market-data sources only until separately reviewed and explicitly authorized.
- Live trading remains disabled and locked.
- The Android phone-local service owns continuous crypto market scanning and Binance Testnet execution. The Cloudflare Worker is a control/status backend, not a persistent replacement for the phone process.
- The Cloudflare Cron handler runs the cTrader demo cycle on its configured five-minute schedule. This is not second-by-second Forex execution.
- Demo automation remains disabled until the separate cTrader trading authorization is verified and an administrator explicitly enables it.
- Never enable withdrawals on exchange API keys. Do not put broker credentials, exchange API keys, OAuth secrets, or encryption keys in source control, the APK, or chat.
- Keep live-money credentials separate from demo/testnet credentials. No live-trading implementation or deployment without explicit user approval.
- Simulated fills and testnet fills do not guarantee equivalent live execution or profitability.

## Cloudflare architecture

- Next.js App Router owns the dashboard and backend route handlers.
- Cloudflare Workers runs the Next.js output through `@opennextjs/cloudflare`.
- D1 database `dominion-ai-trading-desk-db` is bound as `CTRADER_DB`.
- Worker service name: `dominion-ai-trading-desk-api`.
- The existing Worker service `dominion-ai-trading-desk` must remain untouched.
- Administrator authentication uses a first-party signed, HttpOnly, Secure session cookie and D1 login rate limits; no paid Cloudflare Zero Trust application is required.
- Runtime secrets are configured only in Cloudflare after source review. Never commit secret values.

## Android app

The Capacitor Android app contains the phone-local crypto service and a native credential vault. The phone-to-cloud bridge sends only allowlisted status telemetry authenticated with HMAC; it does not send Binance keys, exchange account payloads, or order credentials to Cloudflare.

The final APK must be built with the actual HTTPS Worker URL and installed and tested on a real device. A successful APK compilation alone is not proof of a working backend connection or trading engine.

## Development and validation

```bash
npm install
npm test
npm run build:legacy
npm run build
npm run build:cloudflare
npm run check:cloudflare-worker
```

GitHub Actions validates the source and builds the Worker without deploying it. The manual APK workflow is separate. Do not run the deploy script during development.

## Cloudflare Workers Builds

The `dominion-ai-trading-desk-api` Worker is connected to this repository on `cloudflare-backend-migration`. Workers Builds uses `npm run build:cloudflare` followed by `npx wrangler deploy`, with repository root `/`. This integration is configured separately from the existing `dominion-ai-trading-desk` Worker.

## Release rule

All remaining integrations and acceptance tests must be completed first. The user requires one coordinated final deployment only, after explicitly approving it. Until then, preserve existing Netlify and Cloudflare production services and keep all live-money execution disabled.
