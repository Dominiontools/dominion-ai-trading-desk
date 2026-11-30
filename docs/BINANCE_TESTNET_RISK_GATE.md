# Binance Testnet Risk Gate

The engine.risk_execution module is a BUY-only Spot Testnet risk planner. It applies the project policy: maximum 0.5% planned loss per trade, a 2% daily loss stop, and one open position maximum. It requires a provider-issued verified account/risk snapshot, verified symbol filters, authenticated per-symbol commission rates, a fresh Binance quote, acceptable spread and slippage, and tick/step/minimum-notional compliance.

For $20 quote-currency equity, the planned per-trade risk ceiling is $0.10 and the daily loss ceiling is $0.40. Actual losses can exceed estimates because of gaps, slippage, fees, partial fills, and execution failures.

## Execution path

The Android local crypto service can construct the Binance Spot Testnet client, risk context provider, lifecycle journal, and signal router when the user explicitly enables Testnet automation and supplies credentials from the native credential vault. The client is pinned to https://testnet.binance.vision; production exchange hosts are rejected.

The router currently accepts validated crypto BUY setups only. Before enabling automation, the native app verifies that the Testnet account confirms Spot trading permission and explicitly reports withdrawal permission disabled. The risk-context provider repeats this check on every fresh account snapshot and fails closed if the permission is enabled or missing. It fetches symbol filters and authenticated commission rates, prepares a risk-sized plan, and submits a Binance OTOCO bracket: BUY LIMIT entry with FOK time-in-force, SELL LIMIT_MAKER take-profit, and SELL STOP_LOSS_LIMIT stop-loss.

A response is not treated as proof of protection. The lifecycle confirms the entry and both exit legs through exchange queries. It persists the order-list ID, symbol, and planned risk before submission, rejects duplicate IDs, and halts on uncertain or unresolved state.

## Emergency handling

When a known bot order returns an unprotected partial fill, unconfirmed protection, or uncertain submission, the router can request one narrowly scoped automatic emergency close. The lifecycle accepts that authorization only for the exact current order in its journal and only when the recorded state is a recognized protection failure. The close path rechecks exchange state, cancels the bot's relevant bracket legs, checks for other SELL orders and locked base funds, sizes from the confirmed free balance and exchange filters, and submits at most one uniquely identified MARKET SELL. Ambiguous submissions are never blindly retried.

A separate manual emergency-close action still requires a symbol-and-order-specific native Android confirmation. WebView input alone cannot authorize that manual action. Any uncertain close leaves execution halted for operator review.

## Remaining verification

- Automated tests and the full build must pass on the latest development commit.
- The Android APK must be built from the current branch and the native credential/approval flows verified on device.
- A user-authorized Binance Spot Testnet exercise must verify a real bracket placement, exchange-confirmed protection, position reconciliation, and emergency handling.
- No real Binance Testnet order is claimed as completed by this document.

Bitget and HTX remain public market-data sources only. Live-money trading remains locked.
