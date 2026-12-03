"""Inventory-aware cross-exchange gap paper ledger.

This module simulates both legs atomically against explicitly seeded virtual
exchange balances. It never connects to exchanges or submits orders. A paper
trade is blocked unless the buy venue has quote currency and the sell venue
already holds the base asset; it never invents inventory or borrows assets.
"""
from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from uuid import uuid4

from .crypto_arbitrage import ExchangeQuote, quote_age_seconds


class GapPaperDesk:
    VERSION = 1

    def __init__(
        self,
        *,
        journal: str | Path | None = None,
        max_quote_age_seconds: float = 2.0,
        max_trade_notional: float = 8.0,
        min_net_edge_bps: float = 10.0,
        estimated_slippage_bps: float = 5.0,
        max_daily_loss_pct: float = 0.02,
        clock: Callable[[], datetime] | None = None,
    ):
        limits = (max_quote_age_seconds, max_trade_notional, min_net_edge_bps,
                  estimated_slippage_bps, max_daily_loss_pct)
        if any(not isinstance(value, (int, float)) or not __import__("math").isfinite(value)
               for value in limits):
            raise ValueError("Gap paper limits must be finite numbers.")
        if (max_quote_age_seconds <= 0 or max_trade_notional <= 0
                or min_net_edge_bps < 0 or estimated_slippage_bps < 0
                or not 0 < max_daily_loss_pct <= 1):
            raise ValueError("Gap paper limits are outside the allowed range.")
        self.journal = Path(journal) if journal else None
        self.max_quote_age_seconds = float(max_quote_age_seconds)
        self.max_trade_notional = float(max_trade_notional)
        self.min_net_edge_bps = float(min_net_edge_bps)
        self.estimated_slippage_bps = float(estimated_slippage_bps)
        self.max_daily_loss_pct = float(max_daily_loss_pct)
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        self._lock = threading.RLock()
        self.balances: dict[str, dict] = {}
        self.mark_prices: dict[str, float] = {}
        self.starting_equity = 0.0
        self.realized_pnl = 0.0
        self.daily_realized_pnl = 0.0
        self._day = self._now().date()
        self.trades: list[dict] = []
        self.executed_keys: set[str] = set()
        self.seeded = False
        self.journal_invalid = False
        self._restore()

    def _now(self) -> datetime:
        value = self.clock()
        if not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Gap paper clock must return a timezone-aware datetime.")
        return value.astimezone(timezone.utc)

    def _roll_day(self) -> None:
        today = self._now().date()
        if today != self._day:
            self._day = today
            self.daily_realized_pnl = 0.0

    @staticmethod
    def _finite_positive(value, *, allow_zero=False) -> bool:
        try:
            number = float(value)
        except (TypeError, ValueError, OverflowError):
            return False
        return __import__("math").isfinite(number) and (number >= 0 if allow_zero else number > 0)

    def _record(self, event: str, **fields) -> dict:
        row = {
            "timestamp": self._now().isoformat(),
            "event": event,
            "mode": "GAP_PAPER_ONLY",
            "orders_enabled": False,
            **fields,
        }
        self.trades.append(row)
        self.trades = self.trades[-100:]
        if self.journal:
            self.journal.parent.mkdir(parents=True, exist_ok=True)
            with self.journal.open("a", encoding="utf-8") as stream:
                stream.write(json.dumps(row, sort_keys=True, separators=(",", ":")) + "\n")
                stream.flush()
        return row

    def _restore(self) -> None:
        if not self.journal or not self.journal.exists():
            return
        try:
            rows = []
            with self.journal.open("r", encoding="utf-8") as stream:
                for line in stream:
                    item = json.loads(line)
                    if not isinstance(item, dict):
                        raise ValueError("Invalid gap paper journal row.")
                    rows.append(item)
            seed = next((row for row in rows if row.get("event") == "GAP_PAPER_SEED"), None)
            if seed is None:
                if rows:
                    raise ValueError("Gap paper journal has events without a seed.")
                return
            balances = seed.get("balances")
            marks = seed.get("mark_prices")
            if not isinstance(balances, dict) or not isinstance(marks, dict):
                raise ValueError("Gap paper seed is malformed.")
            self.balances = balances
            self.mark_prices = {str(k): float(v) for k, v in marks.items()}
            self.starting_equity = float(seed["starting_equity"])
            self.seeded = True
            for row in rows:
                if row.get("event") == "GAP_PAPER_MARKS":
                    marks = row.get("mark_prices", {})
                    if not isinstance(marks, dict):
                        raise ValueError("Gap paper mark update is malformed.")
                    self.mark_prices.update({str(k): float(v) for k, v in marks.items()})
                elif row.get("event") == "GAP_PAPER_FILL":
                    self.balances = row["balances_after"]
                    self.mark_prices.update({str(k): float(v) for k, v in row.get("mark_prices", {}).items()})
                    self.realized_pnl += float(row["net_pnl"])
                    stamp = datetime.fromisoformat(str(row["timestamp"]).replace("Z", "+00:00"))
                    if stamp.astimezone(timezone.utc).date() == self._day:
                        self.daily_realized_pnl += float(row["net_pnl"])
                    self.executed_keys.add(str(row["idempotency_key"]))
            self.trades = rows[-100:]
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, TypeError,
                ValueError, KeyError, OverflowError):
            self.journal_invalid = True
            self.seeded = False
            self.balances = {}
            self.mark_prices = {}
            self.starting_equity = 0.0
            self.realized_pnl = 0.0
            self.daily_realized_pnl = 0.0
            self.executed_keys.clear()
            self.trades = []

    def seed_inventory(
        self,
        balances: dict[str, dict],
        *,
        mark_prices: dict[str, float],
    ) -> dict:
        """Set explicit virtual balances once; no inventory is fabricated."""
        with self._lock:
            if self.journal_invalid:
                return self._record("GAP_PAPER_BLOCKED", reason="JOURNAL_INVALID")
            if self.seeded:
                return self._record("GAP_PAPER_BLOCKED", reason="ALREADY_SEEDED")
            if not isinstance(balances, dict) or len(balances) < 2 or not isinstance(mark_prices, dict):
                return self._record("GAP_PAPER_BLOCKED", reason="INVALID_SEED")
            clean_marks = {}
            for symbol, price in mark_prices.items():
                normalized = str(symbol).upper().replace("/", "").replace("-", "")
                if not normalized or not self._finite_positive(price):
                    return self._record("GAP_PAPER_BLOCKED", reason="INVALID_MARK_PRICE")
                clean_marks[normalized] = float(price)
            clean_balances = {}
            for exchange, entry in balances.items():
                if not isinstance(exchange, str) or not exchange.strip() or not isinstance(entry, dict):
                    return self._record("GAP_PAPER_BLOCKED", reason="INVALID_EXCHANGE_BALANCE")
                quote_asset = str(entry.get("quote_asset", "USDT")).upper()
                quote_balance = entry.get("quote_balance")
                base_balances = entry.get("base_balances", {})
                if quote_asset != "USDT" or not self._finite_positive(quote_balance, allow_zero=True) or not isinstance(base_balances, dict):
                    return self._record("GAP_PAPER_BLOCKED", reason="INVALID_EXCHANGE_BALANCE")
                clean_base = {}
                for symbol, quantity in base_balances.items():
                    normalized = str(symbol).upper().replace("/", "").replace("-", "")
                    if normalized not in clean_marks or not self._finite_positive(quantity, allow_zero=True):
                        return self._record("GAP_PAPER_BLOCKED", reason="INVALID_BASE_INVENTORY")
                    clean_base[normalized] = float(quantity)
                clean_balances[exchange] = {
                    "quote_asset": "USDT",
                    "quote_balance": float(quote_balance),
                    "base_balances": clean_base,
                }
            equity = sum(item["quote_balance"] for item in clean_balances.values())
            equity += sum(
                quantity * clean_marks[symbol]
                for item in clean_balances.values()
                for symbol, quantity in item["base_balances"].items()
            )
            if not self._finite_positive(equity):
                return self._record("GAP_PAPER_BLOCKED", reason="EMPTY_PAPER_EQUITY")
            self.balances = clean_balances
            self.mark_prices = clean_marks
            self.starting_equity = round(equity, 10)
            self.seeded = True
            self._record("GAP_PAPER_SEED", balances=self.balances,
                         mark_prices=self.mark_prices,
                         starting_equity=self.starting_equity)
            return {"event": "GAP_PAPER_SEEDED", "starting_equity": self.starting_equity,
                    "mode": "GAP_PAPER_ONLY", "orders_enabled": False}

    def execute_opportunity(
        self,
        *,
        symbol: str,
        buy_quote: ExchangeQuote,
        sell_quote: ExchangeQuote,
        buy_fee_bps: float,
        sell_fee_bps: float,
        now: datetime | None = None,
        idempotency_key: str | None = None,
    ) -> dict:
        """Simulate both legs atomically using existing quote/base inventory."""
        with self._lock:
            self._roll_day()
            symbol = str(symbol).upper().replace("/", "").replace("-", "")
            key = str(idempotency_key or "").strip()
            if not key:
                key = "|".join((symbol, buy_quote.exchange, sell_quote.exchange,
                                buy_quote.timestamp.isoformat(), sell_quote.timestamp.isoformat()))
            if self.journal_invalid:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="JOURNAL_INVALID")
            if not self.seeded:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="INVENTORY_NOT_SEEDED")
            if key in self.executed_keys:
                return self._record("GAP_PAPER_DUPLICATE_IGNORED", symbol=symbol,
                                    idempotency_key=key)
            if buy_quote.exchange == sell_quote.exchange or buy_quote.symbol.upper().replace("/", "").replace("-", "") != symbol or sell_quote.symbol.upper().replace("/", "").replace("-", "") != symbol:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="INVALID_VENUE_OR_SYMBOL_PAIR")
            if not self._finite_positive(buy_fee_bps, allow_zero=True) or not self._finite_positive(sell_fee_bps, allow_zero=True):
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="INVALID_FEE_POLICY")
            current = now or self._now()
            try:
                buy_age = quote_age_seconds(buy_quote, now=current)
                sell_age = quote_age_seconds(sell_quote, now=current)
            except (TypeError, ValueError):
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="INVALID_QUOTE_TIME")
            if max(buy_age, sell_age) > self.max_quote_age_seconds:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="STALE_QUOTE")
            if buy_quote.ask_size <= 0 or sell_quote.bid_size <= 0:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="INSUFFICIENT_TOP_OF_BOOK_DEPTH")
            buy_balance = self.balances.get(buy_quote.exchange)
            sell_balance = self.balances.get(sell_quote.exchange)
            if not isinstance(buy_balance, dict) or not isinstance(sell_balance, dict):
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="VENUE_INVENTORY_NOT_SEEDED")
            buy_cash = float(buy_balance["quote_balance"])
            sell_base = float(sell_balance["base_balances"].get(symbol, 0.0))
            slip = self.estimated_slippage_bps / 10_000
            effective_buy = buy_quote.ask * (1 + slip)
            effective_sell = sell_quote.bid * (1 - slip)
            buy_fee = float(buy_fee_bps) / 10_000
            sell_fee = float(sell_fee_bps) / 10_000
            gross_edge_bps = (effective_sell - effective_buy) / effective_buy * 10_000
            net_edge_bps = gross_edge_bps - (buy_fee + sell_fee) * 10_000
            if net_edge_bps < self.min_net_edge_bps:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol,
                                    reason="NET_EDGE_BELOW_THRESHOLD",
                                    gross_edge_bps=round(gross_edge_bps, 4),
                                    net_edge_bps=round(net_edge_bps, 4))
            max_notional = min(
                self.max_trade_notional,
                effective_buy * buy_quote.ask_size,
                effective_sell * sell_quote.bid_size,
                buy_cash / (1 + buy_fee),
                effective_sell * sell_base,
            )
            if max_notional <= 0:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="INSUFFICIENT_INVENTORY")
            quantity = min(
                buy_quote.ask_size, sell_quote.bid_size, sell_base,
                max_notional / effective_buy,
                buy_cash / (effective_buy * (1 + buy_fee)),
            )
            if quantity <= 0:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="INSUFFICIENT_INVENTORY")
            buy_notional = quantity * effective_buy
            sell_notional = quantity * effective_sell
            buy_fee_paid = buy_notional * buy_fee
            sell_fee_paid = sell_notional * sell_fee
            buy_total = buy_notional + buy_fee_paid
            sell_net = sell_notional - sell_fee_paid
            net_pnl = sell_net - buy_total
            if net_pnl <= 0:
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="NON_POSITIVE_NET_PNL",
                                    net_pnl=round(net_pnl, 10))
            if self.daily_realized_pnl <= -(self.starting_equity * self.max_daily_loss_pct):
                return self._record("GAP_PAPER_BLOCKED", symbol=symbol, reason="DAILY_LOSS_LIMIT_REACHED")
            after = json.loads(json.dumps(self.balances))
            after[buy_quote.exchange]["quote_balance"] = round(buy_cash - buy_total, 10)
            after[buy_quote.exchange]["base_balances"][symbol] = round(
                float(after[buy_quote.exchange]["base_balances"].get(symbol, 0.0)) + quantity, 12
            )
            after[sell_quote.exchange]["quote_balance"] = round(
                float(after[sell_quote.exchange]["quote_balance"]) + sell_net, 10
            )
            after[sell_quote.exchange]["base_balances"][symbol] = round(sell_base - quantity, 12)
            mid = (buy_quote.ask + sell_quote.bid) / 2
            self.mark_prices[symbol] = mid
            trade = {
                "trade_id": str(uuid4()),
                "idempotency_key": key,
                "symbol": symbol,
                "buy_exchange": buy_quote.exchange,
                "sell_exchange": sell_quote.exchange,
                "quantity": round(quantity, 12),
                "buy_price": round(effective_buy, 12),
                "sell_price": round(effective_sell, 12),
                "buy_fee_paid": round(buy_fee_paid, 10),
                "sell_fee_paid": round(sell_fee_paid, 10),
                "gross_pnl": round(sell_notional - buy_notional, 10),
                "net_pnl": round(net_pnl, 10),
                "gross_edge_bps": round(gross_edge_bps, 4),
                "net_edge_bps": round(net_edge_bps, 4),
                "buy_notional": round(buy_notional, 10),
                "sell_notional": round(sell_notional, 10),
            }
            self.balances = after
            self.realized_pnl = round(self.realized_pnl + net_pnl, 10)
            self.daily_realized_pnl = round(self.daily_realized_pnl + net_pnl, 10)
            self.executed_keys.add(key)
            return self._record(
                "GAP_PAPER_FILL", **trade, balances_after=self.balances,
                mark_prices={symbol: mid},
                equity=self.snapshot()["equity"],
            )

    def update_mark_prices(self, mark_prices: dict[str, float]) -> dict:
        """Persist fresh market marks without changing balances or recording a fill."""
        with self._lock:
            if self.journal_invalid:
                return {"event": "GAP_PAPER_BLOCKED", "reason": "JOURNAL_INVALID"}
            if not self.seeded:
                return {"event": "GAP_PAPER_BLOCKED", "reason": "INVENTORY_NOT_SEEDED"}
            if not isinstance(mark_prices, dict) or not mark_prices:
                return {"event": "GAP_PAPER_BLOCKED", "reason": "INVALID_MARK_PRICES"}
            clean = {}
            for symbol, price in mark_prices.items():
                normalized = str(symbol).upper().replace("/", "").replace("-", "")
                if not normalized or not self._finite_positive(price):
                    return {"event": "GAP_PAPER_BLOCKED", "reason": "INVALID_MARK_PRICE"}
                clean[normalized] = float(price)
            changed = {
                symbol: price for symbol, price in clean.items()
                if symbol not in self.mark_prices
                or abs(price - self.mark_prices[symbol]) / self.mark_prices[symbol] >= 0.0001
            }
            if not changed:
                return {"event": "GAP_PAPER_MARKS_UNCHANGED"}
            self.mark_prices.update(changed)
            return self._record("GAP_PAPER_MARKS", mark_prices=changed)

    def snapshot(self) -> dict:
        with self._lock:
            self._roll_day()
            equity = sum(float(item["quote_balance"]) for item in self.balances.values())
            equity += sum(
                float(quantity) * self.mark_prices.get(symbol, 0.0)
                for item in self.balances.values()
                for symbol, quantity in item["base_balances"].items()
            )
            return {
                "mode": "GAP_PAPER_ONLY",
                "orders_enabled": False,
                "status": "JOURNAL_INVALID" if self.journal_invalid else (
                    "READY" if self.seeded else "AWAITING_VIRTUAL_INVENTORY_SEED"
                ),
                "seeded": self.seeded,
                "starting_equity": round(self.starting_equity, 10),
                "equity": round(equity, 10),
                "realized_pnl": round(self.realized_pnl, 10),
                "unrealized_pnl": round(equity - self.starting_equity - self.realized_pnl, 10) if self.seeded else 0.0,
                "daily_realized_pnl": round(self.daily_realized_pnl, 10),
                "daily_loss_limit_pct": self.max_daily_loss_pct,
                "inventory": self.balances,
                "mark_prices": self.mark_prices,
                "recent_trades": [
                    row for row in self.trades if row.get("event") == "GAP_PAPER_FILL"
                ][-20:],
                "executed_opportunity_count": len(self.executed_keys),
            }
