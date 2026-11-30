# Binance Spot Testnet protected-order lifecycle

## Current implementation

The Binance Spot Testnet route is connected to the Android strategy service. It is an opt-in test environment only; it is not a production trading route.

- The adapter is pinned to `https://testnet.binance.vision`.
- Order placement requires both constructor authorization and the explicit `DOMINION_ENABLE_BINANCE_TESTNET_ORDERS=YES` runtime gate.
- The Android **Binance Testnet automation** switch is OFF by default and requires Testnet credentials saved in the Android credential vault.
- Credentials are used on-device by the local Python service. They are not sent to Netlify.
- The initial route accepts validated crypto BUY signals only. SELL signals and unsupported markets are skipped.
- Risk limits are shared with the strategy workflow: maximum 0.5% planned risk per trade, 2% daily loss stop, and one open position.
- The account must confirm Spot trading permission and explicitly report withdrawal permission disabled. The native app checks this before enabling automation, and each fresh risk snapshot repeats the check; missing or enabled withdrawal permission blocks orders.
- USDT equity and available balance, open holdings, symbol filters, fresh quotes, authenticated per-symbol commission rates, and daily-loss state must all be verified before an entry can be planned.

## Protected entry and exits

The adapter submits a Binance OTOCO order list. The working entry is a BUY LIMIT with FOK time-in-force. The pending exits are a SELL LIMIT_MAKER take-profit and a SELL STOP_LOSS_LIMIT stop-loss.

A placement response alone is not proof of protection. The lifecycle queries the entry and both exit legs. It reports `PROTECTED` only after the entry is FILLED and both exit legs are confirmed NEW. A stop-limit can fail to execute during a fast gap, so exchange-held protection does not guarantee a fill or cap realized losses.

## Restart recovery and daily loss

Before the network submission, the lifecycle writes the unique order-list ID, symbol and planned risk amount to an atomic local journal. On restart it queries every recorded order list and does not blindly resubmit uncertain entries.

Corrupt or incomplete journal state, unknown exchange states, unresolved protection, missing symbol mapping, or daily-loss ledger failures halt new entries and require operator review. Confirmed stop-loss exits are recorded idempotently in the append-only daily-loss ledger using planned risk as a conservative loss estimate; this is not a substitute for exact realized P&L.

The risk-context provider treats any non-zero non-USDT Spot balance as an unmanaged holding. This conservative rule blocks a new position until the holding is reviewed.

## Emergency boundary

A partial entry fill is explicitly classified as `UNPROTECTED_PARTIAL_FILL`. The lifecycle does not report it as protected, does not submit another entry, persists the halt across restarts, and requires operator review. Regression tests cover this state.

The Binance lifecycle fails closed when protection cannot be confirmed and halts new entries. The signal router now requests one narrowly scoped automatic emergency close for the exact journaled bot order when the current recorded result is an unprotected partial fill, unconfirmed protection, or uncertain submission. The lifecycle validates that recorded state before accepting the authorization. Manual emergency close remains gated by native Android confirmation. This automated path is covered by regression tests but still requires a real Spot Testnet exercise before end-to-end acceptance.

The separate cTrader demo engine does include emergency close handling for bot-owned positions found without protective SL/TP, and closes bot-owned positions when its daily-loss stop is reached. That cTrader capability does not apply to Binance.

## Verification status

The latest completed CI and Android debug APK workflows passed on commit `01a360b96a99994cc4ccd3fa6c98c1bfbd3f27df`. A further partial-fill regression-test commit has since been added; its CI and APK workflows must pass before that newer commit is considered verified. These are build and automated-test results; they do not prove a real Binance Testnet order has been placed or that the complete exchange lifecycle has been accepted.

No Binance Testnet order has been placed by this implementation. Actual demo-order verification requires the user to enable the Testnet switch in the Android app and use a valid Binance Spot Testnet key with Spot trading permission. No production keys or live orders are part of this route.

Bitget and HTX remain public market-data sources in the agreed scope. Their private/demo execution adapters are not prerequisites for this release stage. cTrader remains a separate demo route and still requires trading-scope authorization before a broker-confirmed demo-order test.

Live-money trading remains locked.


## Emergency flattening (Spot Testnet only)

When the router receives a known unprotected or partially filled entry result, it now attempts the separate emergency-close workflow:

1. The lifecycle writes an emergency-close-pending record and deterministic client order ID to its durable journal before exchange actions.
2. For a partial entry, it cancels the remaining OTOCO entry and requires the entry to be terminal and the order list to report `ALL_DONE`.
3. For a filled entry, it inspects both OTOCO exits. It cancels the list only if either exit is still active, then re-queries both legs and requires terminal statuses.
4. It checks that no other SELL order is open for the symbol and that base-asset funds are unlocked.
5. It sizes the market sell from the confirmed free base balance, capped at the bot entry's exchange-reported executed quantity and rounded down to `MARKET_LOT_SIZE`.
6. It checks the market minimum notional using a fresh Testnet ticker price, submits one uniquely identified MARKET SELL, requires the matching order response to be `FILLED` for the full requested quantity, and checks the remaining base balance.

Any missing response, open order, locked balance, filter problem, partial market execution, residual asset, or uncertain cancellation leaves execution halted for operator review. The emergency client ID is derived deterministically from the bot order-list ID; an ambiguous request is never blindly resubmitted. A confirmed flat result still leaves new entries halted until the operator reviews the event.

This workflow does not use production Binance hosts or live credentials. It has not yet been verified with an actual Binance Spot Testnet order; automated tests and the final end-to-end Testnet exercise remain required.


## Latest development verification

The Cloudflare migration workflow passed on commit d851457b6633446e55a231a1e1b3fae7d28d43fd. That run completed the automated route tests, phone-to-cloud HMAC tests, Android web bundle build, Next.js build, Cloudflare OpenNext build, and Worker dry-run validation. The conditional Android APK smoke-build steps were skipped in that run. An APK smoke build is being requested separately; it is not a production deployment and does not execute trades.
