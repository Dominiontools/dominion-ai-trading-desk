# Dominion Grok

Cloudflare crypto market intelligence desk with a **$20 simulated portfolio** and paper-only execution boundary.

## Safety
- No live trading, wallet signing, deposits, private-key handling or exchange orders.
- Deterministic risk validation controls paper-entry eligibility; AI is advisory only.
- Paper entries remain blocked while holder distribution, token authority and minimum-liquidity evidence are missing.
- The 40% sizing tier is disabled. Demonstration defaults include 5%/8% paper tiers, a 20% simulated stop-loss and BTC 2.5% hourly risk-off trigger.

## Services
- Cloudflare Worker: API, scheduled market scan and dashboard.
- D1: $20 paper portfolio, simulated trades and agent events.
- KV: cached market snapshots and scan status.
- Workers AI: optional advisory analysis using a free-access model, subject to Cloudflare's daily neuron allowance.
- CoinPaprika: BTC/ETH/SOL major-market data.
- DexPaprika: Solana token discovery and market metrics. Keyless data can lag newly created tokens by up to one hour.

## Local development
```bash
npm install
npm run dev
npm run typecheck
```

## Deployment
The Cloudflare Worker is configured in `wrangler.jsonc`. The Git-connected deployment uses `npm install && npx wrangler deploy`. The dashboard is served from `public/index.html`.

## Main API
- `GET /api/health`
- `GET /api/agents` and `GET /api/agents/status`
- `GET /api/risk/rules` and `POST /api/risk/validate`
- `GET /api/paper/portfolio` and `GET /api/paper/trades`
- `GET /api/markets/majors`, `GET /api/markets/solana/latest`, `GET /api/markets/overview`
- `POST /api/ai/analyze` (advisory only)

Free public APIs and Cloudflare free allocations are rate-limited. No unlimited scanning or millisecond execution is promised.
