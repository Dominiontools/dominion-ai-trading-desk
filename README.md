# Dominion Grok

A Cloudflare-based crypto market monitoring and **paper-trading** desk.

## Safety first
- Starts with a simulated USD 20 portfolio.
- Real-money trading, wallet signing, deposits and private-key handling are not implemented.
- All order decisions must pass deterministic risk validation.
- Paid services or plan upgrades require explicit owner approval.

## Current foundation
- Cloudflare Worker API scaffold
- Twelve agent definitions
- Initial D1 paper-portfolio schema
- Workers AI binding placeholder (advisory use only)

## Development

```bash
npm install
npm run dev
npm run typecheck
```

See [`docs/BUILD_PLAN.md`](docs/BUILD_PLAN.md) for architecture, staged delivery and operating constraints.

## Free-tier expectations
The project is designed around free tiers and public market-data endpoints, subject to their current quotas, rate limits and availability. It does not promise unlimited scans or millisecond execution.
