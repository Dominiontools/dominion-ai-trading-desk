# Dominion AI Trading Desk — Crypto-Only Phase

## Active scope

The active product is the crypto trading desk. The forex/cTrader product is postponed to a later phase and must remain preserved in the repository. This phase does not delete its source files or broker configuration modules; it only removes them from the active crypto dashboard entry point.

## Crypto product requirements

- Dynamic universe of up to 52 liquid USDT spot markets.
- Public price comparison across Binance, Bitget and HTX.
- Cross-exchange gap detection with fresh independent quotes.
- Net-edge calculation only when fees and estimated execution costs are verified.
- Token integrity and rug-risk screening before any candidate is approved.
- Eight specialist agents coordinated around discovery, risk, execution, whale flow, rug screening, exits, sentiment and desk management.
- A dedicated gap-strategy paper ledger with balances, inventory, fees, slippage, fills, open positions, realized/unrealized P&L and restart recovery.
- Binance Spot Testnet is the initial execution venue, only after a dedicated gap executor and all account, symbol, fee, risk, protection, reconciliation and recovery checks are verified.
- Bitget and HTX remain public market-data comparison venues; they are not treated as funded execution venues.
- No production/live trading is enabled by this phase.

## Separation rules

- Do not mount cTrader/forex controls in the active crypto dashboard.
- Do not delete or rewrite existing cTrader source files; they are preserved for the later forex phase.
- Do not mix the legacy directional $20 paper ledger with gap-strategy paper performance.
- Do not label a cross-exchange price difference as executable arbitrage unless both execution legs, inventory, fees and fills are supported.
- Do not claim WebSocket streaming or guaranteed one-second updates when the feed uses REST polling.
- Do not invent fees, prices, fills, account permissions or test results.

## Delivery and safety constraints

- Keep the existing repository and development branch.
- Do not deploy while work is in progress.
- Do not place demo, testnet or live orders without separate explicit authorization.
- Complete implementation and verification first; production deployment remains a single final step after explicit approval.
