# Binance Spot Testnet adapter (development only)

The project now includes an isolated signed REST adapter for **Binance Spot Testnet**.

- Fixed host: `https://testnet.binance.vision`; production Binance hosts are rejected.
- Account query and order query are supported.
- Order placement and cancellation are limited to GTC limit orders and are disabled by default.
- Both an explicit constructor opt-in and `DOMINION_ENABLE_BINANCE_TESTNET_ORDERS=YES` are required before testnet order actions are permitted.
- Credentials are passed at runtime and are not written to the repository, journal, dashboard, or local config files.
- The adapter is present in the Android service code, but automated new-entry routing is deliberately disabled. The only existing signal router consumes directional candle-confluence signals, not the requested cross-exchange gap strategy.
- The active crypto strategy is the 52-market Binance/Bitget/HTX public quote scanner. It records paper opportunities only; it does not submit orders.
- A dedicated Binance Spot Testnet gap-based executor, plus verified fees, balance and symbol filters, idempotent retry/reconciliation, position monitoring, protected exits, restart recovery and failure-injection tests, must be implemented before Testnet automation can be enabled.
- No testnet order has been sent as part of this migration work.
- Do not reuse testnet credentials on production. Live endpoints are deliberately unsupported by this adapter.

This is a development building block, not a completed exchange integration or a claim that a strategy is profitable.
