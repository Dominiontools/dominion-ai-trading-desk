# Dominion Grok

Cloudflare Worker-based crypto market research desk with **paper trading only**.

## Current capabilities
- Live token discovery from DexScreener's public latest-token feed (Solana, Ethereum, BNB Chain and Base).
- Twelve rule-based agent modules for scanning, wallet activity observation, holder concentration, liquidity, contract-risk signals, sizing, exits, broad-market risk, trend, validation, paper execution and reporting.
- Dashboard at the Worker root URL.
- D1-backed $20 paper portfolio, trade history and scan events.
- Five-minute scheduled market scan.
- No wallet connection, private keys, deposits or real-money order execution.

## Deploy
1. Connect this repository to Cloudflare Workers & Pages.
2. Build command: `npm install && npx wrangler deploy`.
3. Leave the build output directory blank (Worker deployment).
4. Ensure the D1 binding named `DB` points to `dominion-grok-db`.
5. Workers AI binding `AI` is configured in `wrangler.jsonc`. AI advisory analysis remains disabled until the currently available model and free allowance are verified.

## Data setup
The Worker creates its paper-trading tables on first use. `schema.sql` is also supplied for manual inspection or migration workflows.

## API
- `GET /` dashboard
- `GET /api/health`
- `GET /api/agents`
- `GET /api/strategy`
- `GET /api/markets`
- `GET /api/portfolio`
- `GET /api/trades`
- `POST /api/paper/buy` (paper only; maximum $1 per initial test position)

## Safety
All order records are simulations. Market feeds may be delayed, incomplete or rate-limited. Token discovery is not a safety guarantee. The default paper order cap is deliberately small. Do not add wallet signing or live execution without a separate security and risk review.
