# Cloudflare runtime configuration checklist

This guide is for the separate Worker service `dominion-ai-trading-desk-api`.
Do not attach these settings to, rename, or overwrite the existing `dominion-ai-trading-desk` Worker.

## Service and database

- Worker service name: `dominion-ai-trading-desk-api`
- Worker URL: `https://dominion-ai-trading-desk-api.ojuoluwamathew2022.workers.dev`
- D1 database: `dominion-ai-trading-desk-db`
- D1 database ID: `20d2cde7-dc0f-44ce-a517-452d50f83437`
- D1 binding: `CTRADER_DB`
- Migration `0004_admin_login_limits.sql`: applied and verified; both the table and index exist.

The checked-in `wrangler.jsonc` already declares the service name, D1 binding, migrations directory, OpenNext assets, and five-minute cTrader cron schedule.

## Required Worker secrets

Set these as encrypted Worker secrets in the Cloudflare dashboard. Never put their values in GitHub, source files, build arguments, the APK, or ChatGPT messages.

| Secret | Required value / format |
|---|---|
| `DOMINION_ADMIN_PASSWORD` | A unique administrator password, 16–256 characters. Keep it in a password manager. |
| `DOMINION_SESSION_SECRET` | A separately generated random secret, at least 32 characters. Do not reuse the admin password. |
| `CRYPTO_PHONE_BRIDGE_SECRET` | A newly rotated random secret of at least 32 characters. Prefer 64 random hexadecimal characters. Rotate any value previously pasted into chat or source control. |
| `CTRADER_CLIENT_ID` | Client ID from the user's cTrader Open API application. |
| `CTRADER_CLIENT_SECRET` | Client secret from that same cTrader application. |
| `CTRADER_REDIRECT_URI` | Exactly `https://dominion-ai-trading-desk-api.ojuoluwamathew2022.workers.dev/api/ctrader/oauth/callback`. Register this exact HTTPS URL in the cTrader application. |
| `CTRADER_TOKEN_ENCRYPTION_KEY` | Base64 encoding of exactly 32 cryptographically random bytes (AES-256-GCM key). Generate a fresh key and keep a secure backup. |

The application intentionally fails closed when required secrets or the D1 binding are missing. Do not substitute placeholders.

## Safe configuration sequence

1. Confirm the new Worker service name is `dominion-ai-trading-desk-api`; preserve the existing `dominion-ai-trading-desk` service.
2. Confirm the `CTRADER_DB` D1 binding points to the database ID above.
3. Add the seven secrets listed above through the Worker Settings > Variables and Secrets page.
4. Register the exact callback URL in the cTrader Open API application.
5. Only after the user approves the single final deployment, publish the built Worker and verify the administrator login, cTrader demo OAuth, and phone status endpoint.
6. Do not enable cTrader demo automation until the callback verifies a demo account with trading permission and all demo safety checks pass.
7. Keep Binance Spot Testnet execution on the Android phone. Bitget and HTX remain public market-data sources only. Live trading stays locked.

## Release and APK gates

- Run the complete GitHub validation workflow.
- Build and inspect the OpenNext Worker without deploying.
- Verify cTrader demo authorization, protected demo order placement, position recovery, and emergency close.
- Verify the phone bridge with the rotated HMAC secret.
- Verify the 52-market phone scanner against fresh Binance, Bitget, and HTX public quotes; do not report coverage that has not been observed.
- Exercise a small Binance Spot Testnet order and close, with withdrawals disabled on the API key.
- Build the final APK with the exact HTTPS Worker URL, install it on the target Android phone, and verify the phone-local service and heartbeat.
- Perform one final coordinated production deployment only after explicit user approval.

Compilation, dry-run validation, or a testnet fill does not prove live-market profitability or authorize live trading.
