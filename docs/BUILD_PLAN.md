# Dominion Grok — Build Plan

## Operating boundary
- Paper trading only; initial simulated balance: USD 20.
- No private keys, wallet signing, deposits, or real-money order execution.
- No paid service or plan upgrade without explicit owner approval.
- Public market-data APIs must be rate-limited and stale data must disable new simulated entries.

## Architecture
- Cloudflare Worker: HTTP API, market-data orchestration, risk validation, paper execution.
- Cloudflare D1: portfolio, paper trades, agent events, watchlists and configuration.
- Cloudflare KV: short-lived market snapshots and cache metadata where appropriate.
- Workers AI: optional advisory analysis only; deterministic risk rules remain authoritative.
- Static dashboard: market scanner, agents, paper portfolio, trades and system health.

## Build stages
1. Account and repository audit.
2. Safe branch and project foundation.
3. Cloudflare resources and bindings.
4. Public market-data adapters (Solana token discovery plus BTC/ETH/SOL market data).
5. Twelve deterministic agent modules.
6. Configurable signal rules and risk controls.
7. Paper portfolio and order simulator with fees/slippage.
8. Optional Workers AI advisory endpoint.
9. Dashboard.
10. Scheduled scans and refresh strategy within free-tier limits.
11. Security and failure handling.
12. Deployment.
13. End-to-end tests and operational verification.
14. Handover.

## Strategy defaults for paper experiments
- Starting paper balance: $20.
- Public wallet activity threshold: $100 buy, treated as a signal to inspect, not an automatic copy instruction.
- Position tiers: 5% standard, 8% strong signal. The demonstrated 40% tier is disabled by default because it is highly concentrated risk.
- Demonstrated stop-loss: 20%, configurable for simulation.
- Broad-market warning: BTC hourly decline of 2.5% triggers a risk-off rule.
- Market-cap threshold remains unset until explicitly defined.

## Important constraints
Cloudflare Workers are request-driven and scheduled triggers have platform limits. The scanner must not promise millisecond execution or unlimited polling. Public APIs have their own rate limits and availability. Any dashboard must show source timestamps and stale-data warnings.

## Completion standard
A stage is complete only after the relevant resource or feature has been created and verified. A deployed URL alone is not proof that market data, persistence, or trading logic works.
