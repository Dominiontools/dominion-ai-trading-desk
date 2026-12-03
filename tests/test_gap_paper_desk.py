from datetime import datetime, timezone, timedelta
import json

from engine.crypto_arbitrage import ExchangeQuote
from engine.gap_paper_desk import GapPaperDesk


NOW = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)


def quotes(*, age=0):
    stamp = NOW - timedelta(seconds=age)
    return (
        ExchangeQuote("Binance", "BTCUSDT", 99.8, 100.0, stamp, 2.0, 2.0),
        ExchangeQuote("Bitget", "BTCUSDT", 101.0, 101.2, stamp, 2.0, 2.0),
    )


def seeded_desk(tmp_path=None, **kwargs):
    desk = GapPaperDesk(
        journal=(tmp_path / "gap-paper.jsonl") if tmp_path else None,
        clock=lambda: NOW,
        min_net_edge_bps=10,
        estimated_slippage_bps=2,
        **kwargs,
    )
    result = desk.seed_inventory(
        {
            "Binance": {"quote_asset": "USDT", "quote_balance": 10.0,
                        "base_balances": {"BTCUSDT": 0.0}},
            "Bitget": {"quote_asset": "USDT", "quote_balance": 0.0,
                       "base_balances": {"BTCUSDT": 0.1}},
        },
        mark_prices={"BTCUSDT": 100.0},
    )
    assert result["event"] == "GAP_PAPER_SEEDED"
    return desk


def test_gap_paper_requires_explicit_inventory_before_trading():
    desk = GapPaperDesk(clock=lambda: NOW)
    buy, sell = quotes()
    result = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    assert result["reason"] == "INVENTORY_NOT_SEEDED"
    assert desk.snapshot()["seeded"] is False
    assert desk.snapshot()["orders_enabled"] is False


def test_two_leg_paper_fill_updates_both_venue_balances_and_charges_fees():
    desk = seeded_desk()
    buy, sell = quotes()
    result = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    assert result["event"] == "GAP_PAPER_FILL"
    assert result["buy_exchange"] == "Binance"
    assert result["sell_exchange"] == "Bitget"
    assert result["quantity"] > 0
    assert result["buy_fee_paid"] > 0
    assert result["sell_fee_paid"] > 0
    assert result["net_pnl"] > 0
    snapshot = desk.snapshot()
    assert snapshot["inventory"]["Binance"]["base_balances"]["BTCUSDT"] > 0
    assert snapshot["inventory"]["Bitget"]["base_balances"]["BTCUSDT"] < 0.1
    assert snapshot["realized_pnl"] == result["net_pnl"]
    assert snapshot["orders_enabled"] is False


def test_gap_paper_blocks_when_sell_venue_has_no_base_inventory():
    desk = seeded_desk()
    desk.balances["Bitget"]["base_balances"]["BTCUSDT"] = 0.0
    buy, sell = quotes()
    result = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    assert result["reason"] == "INSUFFICIENT_INVENTORY"


def test_gap_paper_blocks_stale_quotes():
    desk = seeded_desk()
    buy, sell = quotes(age=5)
    result = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    assert result["reason"] == "STALE_QUOTE"


def test_gap_paper_blocks_fee_erased_edge():
    desk = seeded_desk()
    buy, sell = quotes()
    result = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=80, sell_fee_bps=80, now=NOW,
    )
    assert result["reason"] == "NET_EDGE_BELOW_THRESHOLD"


def test_gap_paper_idempotency_prevents_replaying_same_quote_pair():
    desk = seeded_desk()
    buy, sell = quotes()
    kwargs = dict(symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
                  buy_fee_bps=1, sell_fee_bps=1, now=NOW)
    first = desk.execute_opportunity(**kwargs)
    second = desk.execute_opportunity(**kwargs)
    assert first["event"] == "GAP_PAPER_FILL"
    assert second["event"] == "GAP_PAPER_DUPLICATE_IGNORED"
    assert desk.snapshot()["executed_opportunity_count"] == 1


def test_gap_paper_restores_balances_profit_and_idempotency_after_restart(tmp_path):
    desk = seeded_desk(tmp_path)
    buy, sell = quotes()
    first = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    restored = GapPaperDesk(journal=tmp_path / "gap-paper.jsonl", clock=lambda: NOW)
    assert restored.snapshot()["realized_pnl"] == first["net_pnl"]
    assert restored.snapshot()["inventory"] == desk.snapshot()["inventory"]
    duplicate = restored.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    assert duplicate["event"] == "GAP_PAPER_DUPLICATE_IGNORED"


def test_gap_paper_journal_corruption_fails_closed(tmp_path):
    path = tmp_path / "broken.jsonl"
    path.write_text("{bad json\n")
    desk = GapPaperDesk(journal=path, clock=lambda: NOW)
    buy, sell = quotes()
    result = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    assert desk.snapshot()["status"] == "JOURNAL_INVALID"
    assert result["reason"] == "JOURNAL_INVALID"


def test_gap_paper_rejects_invalid_seed_without_marking_ready():
    desk = GapPaperDesk(clock=lambda: NOW)
    result = desk.seed_inventory(
        {"Binance": {"quote_balance": -1}, "Bitget": {"quote_balance": 1}},
        mark_prices={"BTCUSDT": 100},
    )
    assert result["event"] == "GAP_PAPER_BLOCKED"
    assert desk.snapshot()["seeded"] is False


def test_gap_paper_mark_to_market_updates_equity_without_changing_inventory():
    desk = seeded_desk()
    before = desk.snapshot()
    result = desk.update_mark_prices({"BTCUSDT": 110.0})
    after = desk.snapshot()
    assert result["event"] == "GAP_PAPER_MARKS"
    assert after["equity"] == 21.0
    assert after["realized_pnl"] == 0.0
    assert after["unrealized_pnl"] == 1.0
    assert after["inventory"] == before["inventory"]


def test_gap_paper_mark_updates_restore_after_restart(tmp_path):
    desk = seeded_desk(tmp_path)
    desk.update_mark_prices({"BTCUSDT": 110.0})
    restored = GapPaperDesk(journal=tmp_path / "gap-paper.jsonl", clock=lambda: NOW)
    assert restored.snapshot()["mark_prices"]["BTCUSDT"] == 110.0
    assert restored.snapshot()["unrealized_pnl"] == 1.0


def test_gap_paper_mark_update_rejects_invalid_price():
    desk = seeded_desk()
    result = desk.update_mark_prices({"BTCUSDT": float("nan")})
    assert result["reason"] == "INVALID_MARK_PRICE"
    assert desk.snapshot()["mark_prices"]["BTCUSDT"] == 100.0


def test_gap_paper_can_seed_and_simulate_using_htx_inventory():
    desk = GapPaperDesk(
        clock=lambda: NOW, min_net_edge_bps=10, estimated_slippage_bps=2,
    )
    seeded = desk.seed_inventory(
        {
            "Binance": {"quote_asset": "USDT", "quote_balance": 10.0,
                        "base_balances": {"BTCUSDT": 0.0}},
            "Bitget": {"quote_asset": "USDT", "quote_balance": 0.0,
                       "base_balances": {"BTCUSDT": 0.0}},
            "HTX": {"quote_asset": "USDT", "quote_balance": 0.0,
                    "base_balances": {"BTCUSDT": 0.1}},
        },
        mark_prices={"BTCUSDT": 100.0},
    )
    assert seeded["event"] == "GAP_PAPER_SEEDED"
    buy = ExchangeQuote("Binance", "BTCUSDT", 99.8, 100.0, NOW, 2.0, 2.0)
    sell = ExchangeQuote("HTX", "BTCUSDT", 101.0, 101.2, NOW, 2.0, 2.0)
    result = desk.execute_opportunity(
        symbol="BTCUSDT", buy_quote=buy, sell_quote=sell,
        buy_fee_bps=1, sell_fee_bps=1, now=NOW,
    )
    assert result["event"] == "GAP_PAPER_FILL"
    assert result["sell_exchange"] == "HTX"
    assert desk.snapshot()["inventory"]["HTX"]["base_balances"]["BTCUSDT"] < 0.1
    assert desk.snapshot()["orders_enabled"] is False
