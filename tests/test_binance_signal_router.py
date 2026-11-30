from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from engine.binance_signal_router import BinanceTestnetSignalRouter
from engine.risk_execution import SpotRiskContext, VerifiedFees


class FakeRulesClient:
    allow_orders = True

    def __init__(self):
        self.exchange_info_calls = 0

    def exchange_info(self, symbol):
        self.exchange_info_calls += 1
        return {"symbols": [{
            "symbol": symbol, "status": "TRADING",
            "filters": [
                {"filterType": "PRICE_FILTER", "tickSize": "0.01"},
                {"filterType": "LOT_SIZE", "stepSize": "0.001",
                 "minQty": "0.001", "maxQty": "1000"},
                {"filterType": "MIN_NOTIONAL", "minNotional": "5"},
            ],
        }]}

    def ticker_price(self, *, symbol):
        return {"symbol": symbol, "price": "100.0"}

    def account_commission(self, symbol):
        return {
            "symbol": symbol,
            "standardCommission": {
                "maker": "0.0008", "taker": "0.0010",
                "buyer": "0.0012", "seller": "0.0011",
            },
            "specialCommission": {
                "maker": "0", "taker": "0.0001",
                "buyer": "0", "seller": "0",
            },
            "taxCommission": {
                "maker": "0.000001", "taker": "0.000002",
                "buyer": "0.000003", "seller": "0.000002",
            },
        }


class FakeLifecycle:
    def __init__(self, protected=True):
        self.calls = []
        self.protected = protected

    def submit_and_verify(self, plan, *, list_client_order_id):
        self.calls.append((plan, list_client_order_id))
        return {
            "status": "PROTECTED" if self.protected else "PROTECTION_UNCONFIRMED",
            "protected": self.protected, "halted": not self.protected,
            "operator_action_required": not self.protected,
        }

    def emergency_flatten(
        self, *, symbol, list_client_order_id, reference_price,
        protection_failure_authorized=False,
    ):
        self.emergency_call = (
            symbol, list_client_order_id, reference_price,
            protection_failure_authorized,
        )
        return {
            "status": "EMERGENCY_FLAT_CONFIRMED",
            "halted": True,
            "operator_action_required": True,
        }


def fixtures(now=None):
    now = now or datetime.now(timezone.utc)
    client = FakeRulesClient()
    lifecycle = FakeLifecycle()
    router = BinanceTestnetSignalRouter(client, lifecycle)
    setup = SimpleNamespace(
        market="CRYPTO", side="BUY", symbol="BTCUSDT",
        stop_loss=99.0, target_2r=102.0,
    )
    from engine.crypto_arbitrage import ExchangeQuote
    quote = ExchangeQuote(
        exchange="Binance", symbol="BTCUSDT", bid=99.99, ask=100.01,
        timestamp=now,
    )
    context = SpotRiskContext(
        equity_quote=1000, available_quote=1000,
        daily_loss_quote=0, open_positions=0,
    )
    fees = VerifiedFees(taker_fee_bps=10, verified=True)
    return router, client, lifecycle, setup, quote, context, fees, now


def test_validated_buy_setup_becomes_risk_sized_protected_testnet_plan():
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    result = router.submit_setup(
        setup, quote, context=context, fees=fees,
        account_snapshot_verified=True, daily_loss_verified=True,
        list_client_order_id="dominion123", now=now,
    )
    assert result["environment"] == "BINANCE_SPOT_TESTNET"
    assert result["status"] == "PROTECTED"
    assert result["protected"] is True
    assert result["plan"]["quantity"]
    assert result["plan"]["stop_loss"] == "99.0"
    assert result["plan"]["take_profit"] == "102.0"
    assert client.exchange_info_calls == 1
    assert len(lifecycle.calls) == 1
    assert lifecycle.calls[0][1] == "dominion123"


@pytest.mark.parametrize("verified", [False, True])
def test_router_requires_both_account_and_daily_loss_verification(verified):
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    with pytest.raises(PermissionError, match="Verified account balance"):
        router.submit_setup(
            setup, quote, context=context, fees=fees,
            account_snapshot_verified=verified,
            daily_loss_verified=False, now=now,
        )
    assert client.exchange_info_calls == 0
    assert lifecycle.calls == []


def test_router_rejects_stale_binance_quote():
    now = datetime.now(timezone.utc)
    router, client, lifecycle, setup, quote, context, fees, _ = fixtures(now)
    from dataclasses import replace
    stale = replace(quote, timestamp=now - timedelta(seconds=10))
    with pytest.raises(PermissionError, match="stale"):
        router.submit_setup(
            setup, stale, context=context, fees=fees,
            account_snapshot_verified=True, daily_loss_verified=True,
            now=now,
        )
    assert lifecycle.calls == []


def test_router_rejects_sell_and_non_crypto_setups():
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    setup.side = "SELL"
    with pytest.raises(PermissionError, match="BUY"):
        router.submit_setup(
            setup, quote, context=context, fees=fees,
            account_snapshot_verified=True, daily_loss_verified=True, now=now,
        )
    setup.side = "BUY"
    setup.market = "FOREX"
    with pytest.raises(PermissionError, match="crypto Spot"):
        router.submit_setup(
            setup, quote, context=context, fees=fees,
            account_snapshot_verified=True, daily_loss_verified=True, now=now,
        )
    assert client.exchange_info_calls == 0
    assert lifecycle.calls == []


def test_router_rejects_open_position_through_shared_risk_gate():
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    from dataclasses import replace
    context = replace(context, open_positions=1)
    with pytest.raises(PermissionError, match="open-position"):
        router.submit_setup(
            setup, quote, context=context, fees=fees,
            account_snapshot_verified=True, daily_loss_verified=True, now=now,
        )
    assert lifecycle.calls == []


def test_router_never_reports_protected_when_lifecycle_cannot_confirm_it():
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    lifecycle.protected = False
    result = router.submit_setup(
        setup, quote, context=context, fees=fees,
        account_snapshot_verified=True, daily_loss_verified=True,
        list_client_order_id="dominion123", now=now,
    )
    assert result["status"] == "EMERGENCY_FLAT_CONFIRMED"
    assert result["protected"] is False
    assert result["halted"] is True
    assert result["operator_action_required"] is True
    assert result["emergency_close"]["status"] == "EMERGENCY_FLAT_CONFIRMED"
    assert lifecycle.emergency_call == ("BTCUSDT", "dominion123", "100.0", True)



def test_router_refuses_to_route_when_testnet_order_gate_is_disabled():
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    client.allow_orders = False
    with pytest.raises(PermissionError, match="order gate is disabled"):
        router.submit_setup(
            setup, quote, context=context, fees=fees,
            account_snapshot_verified=True, daily_loss_verified=True, now=now,
        )
    assert client.exchange_info_calls == 0
    assert lifecycle.calls == []


def test_router_rejects_forged_snapshot_with_true_verification_flags():
    from types import SimpleNamespace
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    snapshot = SimpleNamespace(
        context=context,
        account_snapshot_verified=True,
        daily_loss_verified=True,
    )
    with pytest.raises(PermissionError, match="provider-issued BinanceRiskSnapshot"):
        router.submit_verified_setup(
            setup, quote, snapshot=snapshot, fees=fees,
            list_client_order_id="dominion321", now=now,
        )
    assert client.exchange_info_calls == 0
    assert lifecycle.calls == []




def test_router_rejects_stale_provider_issued_risk_snapshot():
    from dataclasses import replace
    from datetime import timedelta
    from engine.binance_risk_context import BinanceRiskSnapshot
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    snapshot = BinanceRiskSnapshot(
        context=context, account_snapshot_verified=True, daily_loss_verified=True,
        quote_asset="USDT", journaled_order_lists=0, recovery_status="NO_JOURNALED_ORDERS",
        actual_equity_quote=__import__("decimal").Decimal("100"),
        risk_capital_cap_quote=__import__("decimal").Decimal("20"),
        exchange_open_orders=0, captured_at=now - timedelta(seconds=10),
    )
    with pytest.raises(PermissionError, match="snapshot is stale"):
        router.submit_verified_setup(setup, quote, snapshot=snapshot, fees=fees, now=now)
    assert client.exchange_info_calls == 0
    assert lifecycle.calls == []


def test_router_rejects_future_dated_provider_issued_risk_snapshot():
    from datetime import timedelta
    from decimal import Decimal
    from engine.binance_risk_context import BinanceRiskSnapshot
    router, client, lifecycle, setup, quote, context, fees, now = fixtures()
    snapshot = BinanceRiskSnapshot(
        context=context, account_snapshot_verified=True, daily_loss_verified=True,
        quote_asset="USDT", journaled_order_lists=0, recovery_status="NO_JOURNALED_ORDERS",
        actual_equity_quote=Decimal("100"), risk_capital_cap_quote=Decimal("20"),
        exchange_open_orders=0, captured_at=now + timedelta(seconds=1),
    )
    with pytest.raises(PermissionError, match="snapshot is stale"):
        router.submit_verified_setup(setup, quote, snapshot=snapshot, fees=fees, now=now)
    assert client.exchange_info_calls == 0
    assert lifecycle.calls == []

def test_router_fetches_authenticated_symbol_fees_when_not_supplied():
    router, client, lifecycle, setup, quote, context, _fees, now = fixtures()
    result = router.submit_setup(
        setup, quote, context=context, fees=None,
        account_snapshot_verified=True, daily_loss_verified=True,
        list_client_order_id="dominion654", now=now,
    )
    assert result["protected"] is True
    assert lifecycle.calls[0][0].estimated_round_trip_fee_quote
