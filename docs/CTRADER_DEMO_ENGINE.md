# cTrader demo engine — Cloudflare migration

## Current architecture

The `cloudflare-backend-migration` branch moves the cTrader dashboard and execution backend to one Next.js application running through OpenNext on Cloudflare Workers.

- **Worker:** `dominion-ai-trading-desk-api`
- **Database:** Cloudflare D1, bound as `CTRADER_DB`
- **Scheduler:** Cloudflare Cron, every five minutes (`*/5 * * * *`)
- **Broker endpoint:** cTrader demo Open API only, `wss://demo.ctraderapi.com:5036`
- **Android crypto engine:** remains phone-local; the Worker receives only HMAC-authenticated, allowlisted status snapshots.
- **Existing Worker:** `dominion-ai-trading-desk` is a separate legacy service and must not be overwritten.

The Worker currently has a temporary starter deployment. The Dominion application source is in GitHub but has not yet been deployed to that Worker. Do not treat the starter deployment as the product.

## Authorization and secrets

The administrator signs in using a first-party, signed, HttpOnly, Secure session cookie. Login attempts are rate-limited in D1. cTrader OAuth is started from the authenticated dashboard and must request the separate `trading` permission. The callback:

1. Validates the administrator session and one-time OAuth state.
2. Exchanges the authorization code with cTrader.
3. Connects to the demo Open API and checks the granted permission scope.
4. Rejects live accounts and verifies the selected demo account by authenticating it.
5. Encrypts the token using AES-256-GCM before saving it in D1.
6. Records that authorization succeeded; OAuth itself does not place an order.

Configure these values privately in Cloudflare Worker settings. Never commit or send their values in chat.

| Name | Cloudflare type |
|---|---|
| `CTRADER_CLIENT_ID` | Variable |
| `CTRADER_CLIENT_SECRET` | Secret |
| `CTRADER_REDIRECT_URI` | Variable |
| `CTRADER_TOKEN_ENCRYPTION_KEY` | Secret — base64-encoded 32-byte key |
| `DOMINION_ADMIN_PASSWORD` | Secret — at least 16 characters |
| `DOMINION_SESSION_SECRET` | Secret — at least 32 characters |
| `CRYPTO_PHONE_BRIDGE_SECRET` | Secret — at least 32 characters |

The registered redirect URL must exactly match:

```
https://dominion-ai-trading-desk-api.ojuoluwamathew2022.workers.dev/api/ctrader/oauth/callback
```

## Scheduled demo cycle

The Cron handler calls `runCTraderDemoStrategyCycle`. The cycle is fail-closed and requires:

- D1 storage and a valid, enabled demo-only engine configuration.
- A separately authorized cTrader trading-scope token.
- A verified demo account and a valid account session.
- Reconciled broker positions and pending orders.
- Complete account, daily-deal, cash-flow and symbol-rule data.
- Fresh quotes and candle data.
- Risk, spread, slippage, margin, volume, commission and protective-distance checks.

A qualifying candidate is durably reserved in D1 before a single broker submission. A transport timeout or ambiguous response is marked unknown and must be reconciled; it is never blindly retried. A confirmed fill must match the authorized account and have verified broker-side stop-loss and take-profit protection.

When a bot-owned position exists, the cycle reconciles it and manages the position rather than opening another one. Emergency close, partial close and protection changes require broker-state confirmation before local state is advanced.

The five-minute Cron cadence is not second-by-second Forex execution. The engine must remain disabled until the user has completed trading-scope authorization and explicitly enables demo automation.

## Risk limits and boundaries

- Maximum planned risk including estimated commission: 0.5% of equity per trade; lower values are allowed.
- Daily realized plus bot-position mark-to-market loss stop: 2%; lower values are allowed.
- Maximum one open bot position.
- Maximum spread: 20 bps.
- Maximum market-range slippage: 15 bps.
- Expected margin must be returned and must not exceed 50% of equity.
- Broker volume, step, minimum stop-distance and short-selling rules are enforced.
- The initial risk model requires a USD-denominated account and compatible quote assets. Unsupported currency conversions block entries.
- Live account endpoints, live token storage and live order execution are not enabled.

These controls reduce risk but cannot guarantee fills, prevent gaps, or guarantee profitability.

## Release and acceptance gates

The source workflow builds and validates the Worker without deploying it. The following are still required before the single user-approved final deployment:

1. Configure and verify the seven runtime variables/secrets above.
2. Replace the temporary starter Worker with the Dominion OpenNext build and activate the D1 binding.
3. Verify administrator login and cTrader OAuth against the user's real demo account with trading permission.
4. Run a controlled demo order, verify its protective orders, and verify its close and restart/reconciliation behavior.
5. Complete the Android APK build, install it on the target phone, and verify the phone-to-Worker heartbeat.
6. Complete the separate Binance Spot Testnet order-and-close test from the phone-local engine.
7. Run the final acceptance suite and obtain the user's explicit approval before deployment.

No live-money execution is authorized. No claim of successful broker execution should be made until the relevant demo or Testnet action has been observed and reconciled at the broker.
