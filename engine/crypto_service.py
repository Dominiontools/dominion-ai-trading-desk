"""Phone-embedded crypto monitor with paper-first, opt-in Binance Spot Testnet routing.

Testnet order routing is disabled by default and requires an explicit Android
setting plus credentials stored in the native Keystore. Live exchange hosts and
wallet signing are not supported by this service.
"""
from __future__ import annotations

import json
import os
import signal
import threading
import time
from math import isfinite
from datetime import datetime, timezone
from pathlib import Path

from engine.crypto_api import create_server
from engine.agent_feeds import DexScreenerDiscovery, GeckoTerminalWhaleFeed, GoPlusSecurityFeed, PublicNewsRSS
from engine.specialist_agents import DeskCoordinator
from engine.crypto_feeds import PublicCryptoFeeds
from engine.crypto_universe import BinanceMarketUniverse
from engine.crypto_monitor import CryptoPaperMonitor
from engine.crypto_fee_policy import load_fee_policy, refresh_public_fee_policy, fee_refresh_interval_seconds
from engine.paper_workflow import PaperTradingDesk
from engine.gap_paper_desk import GapPaperDesk
from engine.crypto_strategy import BinancePublicCandleFeed, ConfluencePaperStrategy
from engine.confluence_strategy import TIMEFRAME_PROFILES
from engine.readiness import build_readiness
from engine.binance_testnet import BinanceSpotTestnetClient
from engine.binance_lifecycle import BinanceProtectedLifecycle
from engine.binance_daily_loss import BinanceDailyLossLedger
from engine.binance_risk_context import BinanceRiskContextProvider
from engine.binance_signal_router import BinanceTestnetSignalRouter
from engine.risk_execution import BinanceTestnetRiskGate
from engine.crypto_phone_bridge import heartbeat_loop

_runtime_lock = threading.RLock()
_runtime_stop: threading.Event | None = None
_runtime_server = None
_runtime_threads: list[threading.Thread] = []
_runtime_state: dict = {}


def _positive_float(name: str, default: float) -> float:
    raw = os.getenv(name, str(default)).strip()
    try:
        value = float(raw)
    except ValueError as exc:
        raise RuntimeError(f"{name} must be a number.") from exc
    if value <= 0:
        raise RuntimeError(f"{name} must be greater than zero.")
    return value


def _fee_config() -> dict[str, tuple[float, float]]:
    """Load conservative public estimates and verified Binance personal overrides."""
    fees, _sources = load_fee_policy()
    return fees


def _record_candidate(state: dict, candidate: dict) -> None:
    """Upsert a bounded, shared candidate record across scanner and agent threads."""
    candidate_id = str(candidate.get("candidate_id", "")).strip()
    if not candidate_id:
        return
    with _runtime_lock:
        queue = state.get("candidate_queue")
        if not isinstance(queue, list):
            queue = []
        for index, existing in enumerate(queue):
            if isinstance(existing, dict) and existing.get("candidate_id") == candidate_id:
                queue[index] = {**existing, **candidate}
                break
        else:
            queue.insert(0, candidate)
        state["candidate_queue"] = queue[:100]




def _apply_testnet_reconciliation(state: dict, result: dict) -> dict:
    """Publish a read-only lifecycle reconciliation; fail closed on uncertainty."""
    if not isinstance(result, dict):
        result = {"status": "INVALID_RECONCILIATION_RESULT", "halted": True}
    status = str(result.get("status", "UNKNOWN"))[:48]
    unresolved = result.get("unresolved", [])
    halted = (
        result.get("halted") is not False
        or status not in {"RECONCILED", "NO_JOURNALED_ORDERS"}
        or not isinstance(unresolved, list)
        or bool(unresolved)
    )
    orders = result.get("orders", [])
    if not isinstance(orders, list) or any(not isinstance(item, dict) for item in orders):
        orders = []
        halted = True
    try:
        reconciled_count = max(0, min(100, int(result.get("reconciled", 0) or 0)))
    except (TypeError, ValueError, OverflowError):
        reconciled_count = 0
        halted = True
    emergency_candidates = [
        {
            "symbol": str(item.get("symbol", ""))[:20],
            "order_list_id": str(item.get("order_list_id", ""))[:20],
            "state": str(item.get("state", ""))[:48],
        }
        for item in orders
        if isinstance(item, dict)
        and item.get("state") == "UNPROTECTED_PARTIAL_FILL"
        and item.get("safe") is False
        and item.get("symbol")
        and item.get("order_list_id")
    ]
    state["binance_testnet_monitor"] = {
        "status": status,
        "halted": halted,
        "reconciled": reconciled_count,
        "unresolved_count": len(unresolved) if isinstance(unresolved, list) else 1,
        "emergency_candidates": emergency_candidates[:5],
        "last_check_at": datetime.now(timezone.utc).isoformat(),
        "orders_enabled": False,
        "environment": "BINANCE_SPOT_TESTNET",
    }
    if emergency_candidates:
        state["agents"]["EXIT"] = {
            "status": "EMERGENCY_CLOSE_REQUIRES_OPERATOR_APPROVAL",
            "detail": (
                "Binance confirmed a partial entry without protection. New entries are halted. "
                "The one-shot emergency close is available only after explicit operator approval; "
                "the monitor will not submit or cancel orders."
            ),
        }
    if halted:
        state["binance_testnet_execution"].update({
            "status": "HALTED_REQUIRES_REVIEW",
            "halted": True,
            "orders_enabled": False,
        })
        state["orders_enabled"] = False
        state["agents"]["RISK"] = {
            "status": "BLOCKED",
            "detail": "Binance Testnet lifecycle reconciliation is uncertain; new entries are disabled pending review.",
        }
        state["agents"]["SNIPER"] = {
            "status": "PAUSED_REQUIRES_REVIEW",
            "detail": "No new Testnet entries are allowed while a protected order or position is unresolved.",
        }
        if not emergency_candidates:
            state["agents"]["EXIT"] = {
                "status": "RECONCILIATION_REQUIRED",
                "detail": "Exchange order state needs review. Existing exchange-held protection is not assumed safe until confirmed.",
            }
    elif any(item.get("state") == "PROTECTED" and item.get("safe") is True
             for item in orders if isinstance(item, dict)):
        state["agents"]["EXIT"] = {
            "status": "EXCHANGE_PROTECTED_TESTNET_POSITION",
            "detail": "Read-only reconciliation confirmed an exchange-held protected position and its OTOCO state.",
        }
    elif orders and all(
        item.get("safe") is True and item.get("state") in {
            "NO_POSITION", "EXITED_TAKE_PROFIT", "EXITED_STOP_LOSS",
        }
        for item in orders
    ):
        state["agents"]["EXIT"] = {
            "status": "TESTNET_POSITION_EXIT_RECONCILED",
            "detail": "The exchange confirms the journaled position has exited; no close order was submitted by the monitor.",
        }
    return dict(state["binance_testnet_monitor"])


REQUIRED_CRYPTO_MARKET_VENUES = frozenset({"Binance", "Bitget", "HTX"})


def _cross_exchange_scan_verified(scanner: dict) -> bool:
    """Verify the requested Binance/Bitget/HTX coverage without requiring optional OKX."""
    if not isinstance(scanner, dict):
        return False
    status = str(scanner.get("status", ""))
    completed_status = (
        status in {"PAPER_OPPORTUNITY", "NO_QUALIFYING_OPPORTUNITY"}
        or status.endswith("_PAPER_OPPORTUNITY")
        or status.endswith("_NO_QUALIFYING_OPPORTUNITY")
    )
    fresh_exchanges = set(scanner.get("fresh_exchanges", []))
    venue_errors = scanner.get("venue_errors", {})
    if not isinstance(venue_errors, dict):
        return False
    required_venue_errors = REQUIRED_CRYPTO_MARKET_VENUES.intersection(venue_errors)
    return (
        completed_status
        and scanner.get("symbols_scanned", 0) >= 52
        and scanner.get("fresh_quote_count", 0) > 0
        and scanner.get("symbols_with_two_venues", 0) >= 52
        and REQUIRED_CRYPTO_MARKET_VENUES.issubset(fresh_exchanges)
        and not required_venue_errors
        and scanner.get("reason") not in {
            "FEE_CONFIG_MISSING", "INSUFFICIENT_INDEPENDENT_MARKET_QUOTES",
            "BATCH_MARKET_DATA_FETCH_FAILED",
        }
    )


def _runtime_config(
    data_dir: str | Path, port: int | None = None,
    binance_api_key: str = "", binance_api_secret: str = "",
    binance_testnet_orders_enabled: bool = False,
):
    symbols = tuple(
        item.strip().upper().replace("/", "")
        for item in os.getenv("DOMINION_CRYPTO_SYMBOLS", "BTCUSDT,ETHUSDT,PAXGUSDT").split(",")
        if item.strip()
    )
    if not symbols or any(not item.isalnum() for item in symbols):
        raise RuntimeError("DOMINION_CRYPTO_SYMBOLS must contain valid pairs such as BTCUSDT.")
    raw_arbitrage_symbols = os.getenv("DOMINION_ARBITRAGE_SYMBOLS", "").strip()
    universe_feed = BinanceMarketUniverse(timeout=8.0)
    universe_error = None
    if raw_arbitrage_symbols:
        arbitrage_symbols = tuple(
            item.strip().upper().replace("/", "")
            for item in raw_arbitrage_symbols.split(",")
            if item.strip()
        )
        universe_status = "USER_CONFIGURED"
        universe_source = "DOMINION_ARBITRAGE_SYMBOLS"
    else:
        try:
            min_quote_volume = _positive_float("DOMINION_ARBITRAGE_MIN_QUOTE_VOLUME", 1_000_000.0)
            arbitrage_symbols = universe_feed.top_usdt_symbols(limit=52, min_quote_volume=min_quote_volume)
            if not arbitrage_symbols:
                raise RuntimeError("Binance returned no eligible liquid USDT markets.")
            universe_status = "DYNAMIC_TOP_52" if len(arbitrage_symbols) == 52 else "DYNAMIC_UNDER_52"
            universe_source = "BINANCE_24H_QUOTE_VOLUME"
        except Exception as exc:
            arbitrage_symbols = ("BTCUSDT",)
            universe_status = "FALLBACK_SINGLE_SYMBOL"
            universe_source = "STATIC_SAFETY_FALLBACK"
            universe_error = type(exc).__name__
    if not arbitrage_symbols or len(arbitrage_symbols) > 100 or any(not item.isalnum() for item in arbitrage_symbols):
        raise RuntimeError("DOMINION_ARBITRAGE_SYMBOLS must contain 1–100 valid pairs such as BTCUSDT.")
    interval = _positive_float("DOMINION_CRYPTO_INTERVAL_SECONDS", 1.0)
    if interval < 1.0:
        raise RuntimeError("Polling interval cannot be below one second.")
    log_path = Path(data_dir) / "crypto_decisions.jsonl"
    fees, fee_sources = load_fee_policy()
    feeds = PublicCryptoFeeds(timeout=5.0)
    paper_desk = PaperTradingDesk(
        starting_equity=20.0,
        journal=Path(data_dir) / "paper_trades.jsonl",
    )
    # Independent inventory-aware ledger for paired exchange-gap simulations.
    # It starts unseeded: no exchange balances or base inventory are invented.
    gap_paper_desk = GapPaperDesk(
        journal=Path(data_dir) / "gap_paper_trades.jsonl",
        max_trade_notional=8.0,
        max_quote_age_seconds=2.0,
        min_net_edge_bps=10.0,
        estimated_slippage_bps=5.0,
        max_daily_loss_pct=0.02,
    )
    monitor = CryptoPaperMonitor(
        feeds,
        decision_log=log_path,
        costs_by_exchange=fees,
        interval_seconds=interval,
        max_quote_age_seconds=2.0,
        min_net_edge_bps=10.0,
        max_notional=8.0,
        gap_paper_desk=gap_paper_desk,
    )
    candle_feed = BinancePublicCandleFeed(timeout=8.0)
    strategy_profile = os.getenv("DOMINION_CRYPTO_STRATEGY_PROFILE", "intraday").strip().lower()
    score_threshold = int(os.getenv("DOMINION_STRATEGY_SCORE_THRESHOLD", "6"))
    confluence_strategy = ConfluencePaperStrategy(
        profile=strategy_profile,
        score_threshold=score_threshold,
        max_notional_fraction=0.40,
    )
    # The current Binance Testnet router consumes MTF candle-confluence signals.
    # That is NOT the requested cross-exchange gap strategy. Keep all new Testnet
    # entries disabled until a separately validated gap-based executor is wired.
    testnet_execution_requested = bool(
        binance_testnet_orders_enabled and binance_api_key and binance_api_secret
    )
    testnet_execution_enabled = False
    os.environ["DOMINION_ENABLE_BINANCE_TESTNET_ORDERS"] = "NO"
    testnet_router = None
    testnet_risk_context = None
    testnet_lifecycle = None
    if testnet_execution_enabled:
        testnet_client = BinanceSpotTestnetClient(
            binance_api_key, binance_api_secret, allow_orders=True
        )
        daily_loss_ledger = BinanceDailyLossLedger(Path(data_dir) / "binance-daily-loss.jsonl")
        testnet_lifecycle = BinanceProtectedLifecycle(
            BinanceTestnetRiskGate(), testnet_client,
            journal_path=Path(data_dir) / "binance-lifecycle.json",
            daily_loss_ledger=daily_loss_ledger,
        )
        testnet_risk_context = BinanceRiskContextProvider(
            testnet_client, testnet_lifecycle, daily_loss_ledger, quote_asset="USDT"
        )
        testnet_router = BinanceTestnetSignalRouter(
            testnet_client, testnet_lifecycle, BinanceTestnetRiskGate()
        )
    state = {
        "engine": "starting",
        "mode": "BINANCE_SPOT_TESTNET" if testnet_execution_enabled else "PAPER_ONLY",
        "orders_enabled": testnet_execution_enabled,
        "binance_testnet_monitor": {
            "status": "WAITING_FOR_TESTNET_ENABLEMENT" if not testnet_execution_enabled else "STARTING",
            "halted": not testnet_execution_enabled,
            "reconciled": 0,
            "unresolved_count": 0,
            "last_check_at": None,
            "orders_enabled": False,
            "environment": "BINANCE_SPOT_TESTNET",
        },
        "binance_testnet_execution": {
            "enabled": testnet_execution_enabled,
            "status": "GAP_EXECUTOR_NOT_CONNECTED" if testnet_execution_requested
                      else "DISABLED_OR_CREDENTIALS_MISSING",
            "requested_by_operator": testnet_execution_requested,
            "orders_enabled": False,
            "halted": False,
            "environment": "BINANCE_SPOT_TESTNET",
        },
        "symbols": list(symbols),
        "arbitrage_symbols": list(arbitrage_symbols),
        "arbitrage_universe": {
            "status": universe_status, "source": universe_source,
            "target_count": 52, "actual_count": len(arbitrage_symbols),
            "last_refreshed_at": datetime.now(timezone.utc).isoformat(),
            "error": universe_error,
        },
        "exchanges": ["Binance", "Bitget", "HTX", "OKX"],
        "poll_interval_seconds": interval,
        "market_data_mode": "PUBLIC_REST_SNAPSHOT_LOCAL_RECEIPT_TIME",
        "market_data_note": "Dynamic top-52 liquid USDT cross-exchange scan uses one batched REST snapshot per venue; one-second polling is a target, not a guaranteed execution time.",
        "fee_configuration": "complete" if len(fees) == 4 else "partial",
        "fee_policy": {
            "rates_bps": {venue: {"maker": rates[0], "taker": rates[1]} for venue, rates in fees.items()},
            "sources": fee_sources,
            "net_profit_qualification": "BLOCKED_FOR_UNCONFIGURED_VENUES",
            "note": "Public rates are estimates; Binance personal rates override only when explicitly verified.",
        },
        "arbitrage_scanner": {
            "status": "STARTING", "symbol": arbitrage_symbols[0],
            "symbols_scanned": len(arbitrage_symbols),
            "mode": "PAPER_ONLY", "orders_enabled": False,
            "detail": f"Waiting for one batched public quote snapshot per venue across {len(arbitrage_symbols)} symbols and verified fee settings.",
        },
        "last_cycle_at": None,
        "last_error": None,
        "candidate_queue": [],
        "agent_coordination": {"status": "WAITING_FOR_FEEDS", "mode": "PAPER_ONLY", "orders_enabled": False},
        "strategy_engine": {"status": "WAITING_FOR_CROSS_EXCHANGE_QUOTES", "strategy": "CROSS_EXCHANGE_GAP_SCAN", "profile": "52_MARKET_BINANCE_BITGET_HTX", "score_threshold": None, "detail": "The active crypto strategy compares fresh Binance, Bitget and HTX quotes across the 52-market universe. Directional candle-confluence trading is not the active crypto strategy; Binance Testnet entries remain blocked until a gap-based executor is implemented and verified."},
        "agents": {
            "SCANNER": {"status": "RUNNING", "detail": "Public crypto price-gap scanner runs with the phone monitor."},
            "RISK": {"status": "PAPER_READY", "detail": "Paper execution gate enforces 0.5% maximum risk per trade, 2% daily loss stop, one open position, quote age, spread and slippage limits."},
            "SNIPER": {"status": "READY_FOR_VALIDATED_SIGNALS", "detail": "Risk-gated paper entry lifecycle is available. No directional strategy signal source or real order route is connected."},
            "WHALE": {"status": "WAITING_FOR_FEED", "detail": "Large-trade analysis is implemented; a trade-flow feed is not connected."},
            "RUG": {"status": "WAITING_FOR_EVIDENCE", "detail": "Token safety checklist is implemented; on-chain contract/liquidity evidence is not connected."},
            "EXIT": {"status": "PAPER_BOOK_EMPTY", "detail": "Paper position book is connected to stop-loss, take-profit and trailing-stop management; waiting for a validated paper entry."},
            "HYPE": {"status": "WAITING_FOR_FEED", "detail": "Text sentiment analysis is implemented; social/news collection is not connected."},
            "DESK MANAGER": {"status": "COORDINATOR_READY", "detail": "Specialist coordination component is implemented; full live workflow is not enabled."},
        },
    }
    stop_event = threading.Event()
    discovery_feed = DexScreenerDiscovery(timeout=8.0)
    whale_feed = GeckoTerminalWhaleFeed(timeout=8.0, min_notional_usd=100_000.0)
    security_feed = GoPlusSecurityFeed(token=os.getenv("DOMINION_GOPLUS_TOKEN", "").strip() or None, timeout=8.0)
    news_feed = PublicNewsRSS(timeout=8.0)
    desk_coordinator = DeskCoordinator()
    network_map = {"ethereum":"eth", "bsc":"bsc", "base":"base", "solana":"solana", "polygon":"polygon_pos", "arbitrum":"arbitrum", "optimism":"optimism", "avalanche":"avax", "avax":"avax", "fantom":"fantom", "cronos":"cronos"}

    def agent_feed_loop() -> None:
        while not stop_event.is_set():
            try:
                discovered = discovery_feed.discover(limit=8)
                state["agents"]["SCANNER"] = {
                    "status": "CONNECTED" if discovered else "CONNECTED_NO_NEW_TOKENS",
                    "detail": f"DEX Screener enriched {len(discovered)} recent pools. The independent dynamic top-52 cross-exchange REST scan targets a one-second cycle."
                }
                whale_trades = []
                whale_errors = 0
                for token in discovered[:5]:
                    network = network_map.get(token["chain_id"].lower())
                    if not network or not token.get("pair_address"):
                        continue
                    try:
                        whale_trades.extend(whale_feed.trades(network, token["pair_address"], token["symbol"]))
                    except Exception:
                        whale_errors += 1
                security_results = []
                supported_candidates = [
                    token for token in discovered
                    if GoPlusSecurityFeed.supports_contract(token.get("chain_id", ""), token.get("token_address", ""))
                ]
                unsupported_count = len(discovered) - len(supported_candidates)
                # Do not let unsupported networks at the top hide supported EVM tokens later in the feed.
                for token in supported_candidates[:5]:
                    try:
                        result = security_feed.assess(token["chain_id"], token["token_address"])
                        result.update({"symbol": token.get("symbol"), "chain": token.get("chain_id"),
                                       "token_address": token.get("token_address")})
                        security_results.append(result)
                    except Exception as exc:
                        security_results.append({"status":"FEED_ERROR", "error":type(exc).__name__,
                                                 "symbol":token.get("symbol"), "chain":token.get("chain_id")})
                risk_count = sum(item.get("status") == "RISK_FLAGS_FOUND" for item in security_results)
                error_count = sum(item.get("status") == "FEED_ERROR" for item in security_results)
                checked_count = sum(
                    item.get("status") not in {"FEED_ERROR", "UNSUPPORTED_CHAIN", "INVALID_CONTRACT_ADDRESS"}
                    for item in security_results
                )
                if not discovered:
                    rug_status = "WAITING_FOR_TOKENS"
                elif checked_count == 0 and not supported_candidates:
                    rug_status = "UNSUPPORTED_TOKENS"
                elif error_count and checked_count:
                    rug_status = "PARTIAL"
                elif error_count:
                    rug_status = "FEED_ERROR"
                elif checked_count == 0:
                    rug_status = "WAITING_FOR_SECURITY_CHECKS"
                else:
                    rug_status = "CONNECTED"
                state["agents"]["RUG"] = {
                    "status": rug_status,
                    "detail": (f"DEX Screener discovered {len(discovered)} tokens: {len(supported_candidates)} have a supported EVM chain and valid contract address; "
                               f"{unsupported_count} are unsupported or have invalid addresses. GoPlus checked {checked_count}/"
                               f"{min(len(supported_candidates), 5)}; {risk_count} returned explicit risk flags and {error_count} requests failed. "
                               "No result is a safety guarantee; missing fields remain unknown."),
                    "checked_tokens": security_results[:5],
                    "risk_flags": [item for item in security_results if item.get("risks")][:5],
                    "unsupported_tokens": unsupported_count,
                    "errors": error_count,
                }
                headlines = news_feed.headlines(limit=20)
                # Feed actual public evidence into the shared specialist coordinator.
                # Unknown token-safety fields remain unknown; the coordinator must
                # never treat a partial GoPlus response as a clean safety clearance.
                rug_evidence = None
                if security_results:
                    security = security_results[0]
                    honeypot_flag = security.get("is_honeypot")
                    rug_evidence = {
                        "liquidity_usd": security.get("liquidity_usd"),
                        "liquidity_locked": None,
                        "contract_verified": None,
                        "mint_authority_disabled": None,
                        "freeze_authority_disabled": None,
                        "top_holder_pct": security.get("top_holder_pct"),
                        "honeypot_check_passed": (
                            True if honeypot_flag == "0"
                            else False if honeypot_flag == "1"
                            else None
                        ),
                    }
                coordination = desk_coordinator.analyse(
                    trades=whale_trades,
                    rug_evidence=rug_evidence,
                    posts=headlines,
                )
                coordinated_agents = coordination.get("agents", {})
                whale_summary = coordinated_agents.get("WHALE", {})
                hype_summary = coordinated_agents.get("HYPE", {})
                state["agents"]["WHALE"] = {
                    "status": "PARTIAL" if whale_errors else (
                        "CONNECTED" if whale_summary.get("status") == "ANALYSED"
                        else "CONNECTED_NO_ALERT"
                    ),
                    "detail": (
                        f"GeckoTerminal checked {min(len(discovered), 5)} pools; "
                        f"{len(whale_summary.get('findings', []))} large-trade alerts reached Desk Manager."
                    ),
                    "alerts": list(whale_summary.get("findings", [])[:5]),
                }
                state["agents"]["HYPE"] = {
                    "status": "CONNECTED" if headlines else "CONNECTED_NO_HEADLINES",
                    "detail": (
                        f"Public Cointelegraph RSS checked; {len(headlines)} headlines "
                        "were analysed and forwarded to Desk Manager. Keyword sentiment is a rough signal."
                    ),
                    "summary": hype_summary.get("summary", "No usable headline data."),
                }
                state["agent_coordination"] = {
                    **coordination,
                    "last_cycle_at": datetime.now(timezone.utc).isoformat(),
                    "token_execution": "NOT_CONNECTED_NO_DEX_EXECUTOR",
                    "note": "Discovery, whale, rug and hype evidence is coordinated for review. DEX token orders are not routed to Binance Spot.",
                }
                rug_coordination = coordinated_agents.get("RUG", {})
                now_text = datetime.now(timezone.utc).isoformat()
                security_by_address = {
                    str(item.get("token_address", "")).lower(): item
                    for item in security_results if item.get("token_address")
                }
                for token in discovered:
                    token_address = str(token.get("token_address", "")).strip()
                    token_security = security_by_address.get(token_address.lower())
                    if token_security and token_security.get("risks"):
                        candidate_status = "BLOCKED_RISK_FLAGS"
                    elif token_security:
                        candidate_status = "REVIEW_REQUIRED_INCOMPLETE_EVIDENCE"
                    elif not GoPlusSecurityFeed.supports_contract(
                        token.get("chain_id", ""), token_address
                    ):
                        candidate_status = "BLOCKED_UNSUPPORTED_SECURITY_CHAIN"
                    else:
                        candidate_status = "WAITING_FOR_SECURITY_EVIDENCE"
                    _record_candidate(state, {
                        "candidate_id": f"token:{str(token.get('chain_id', '')).lower()}:{token_address.lower()}",
                        "candidate_type": "DEX_TOKEN_DISCOVERY",
                        "symbol": str(token.get("symbol", ""))[:24],
                        "chain": str(token.get("chain_id", ""))[:32],
                        "token_address": token_address[:128],
                        "pair_address": str(token.get("pair_address", ""))[:128],
                        "source": "DEXSCREENER",
                        "status": candidate_status,
                        "risk_gate": "BLOCKED_OR_REVIEW_REQUIRED",
                        "execution_route": "NO_DEX_EXECUTOR_CONNECTED",
                        "security_evidence": token_security,
                        "last_seen_at": now_text,
                    })
                state["agent_coordination"] = {
                    **coordination,
                    "status": "COORDINATED",
                    "last_cycle_at": now_text,
                    "token_execution": "NOT_CONNECTED_NO_DEX_EXECUTOR",
                    "note": "Discovery, whale, rug and hype evidence is coordinated for review. DEX token orders are not routed to Binance Spot.",
                }
                queue_count = len(state.get("candidate_queue", []))
                state["agents"]["DESK MANAGER"] = {
                    "status": "RUNNING",
                    "detail": (
                        "Shared coordinator consumed Whale and Hype feed results and "
                        f"Rug evidence ({rug_coordination.get('status', 'UNKNOWN')}); "
                        f"{queue_count} recent candidates are in the shared queue. "
                        "Unknown safety evidence remains blocked; no DEX token order is sent."
                    ),
                }
                state["agent_feed_last_cycle"] = now_text
                state["agent_feed_error"] = None
            except Exception as exc:
                state["agent_feed_error"] = type(exc).__name__
                state["agents"]["DESK MANAGER"] = {"status":"PARTIAL", "detail":f"Agent feed cycle encountered {type(exc).__name__}; individual feed states are retained."}
            stop_event.wait(60.0)

    def status_provider() -> dict:
        with _runtime_lock:
            snapshot = dict(state)
            snapshot["paper_trading"] = paper_desk.snapshot()
            snapshot["gap_paper_trading"] = gap_paper_desk.snapshot()
            scanner = snapshot.get("arbitrage_scanner")
            scanner = scanner if isinstance(scanner, dict) else {}
            scanner_verified = _cross_exchange_scan_verified(scanner)
            snapshot["integration_readiness"] = build_readiness(
                phone_engine_running=state.get("engine") == "running",
                verified_fee_exchanges=tuple(
                    venue for venue, source in state.get("fee_policy", {}).get("sources", {}).items()
                    if isinstance(source, dict) and source.get("verified") is True
                ),
                cross_exchange_scan_verified=scanner_verified,
            )
            return snapshot

    def monitor_loop() -> None:
        state["engine"] = "running"
        active_symbols = tuple(arbitrage_symbols)
        last_universe_refresh = datetime.now(timezone.utc)
        last_fee_refresh = None
        while not stop_event.is_set():
            cycle_started = datetime.now(timezone.utc)
            if (last_fee_refresh is None or
                    (cycle_started - last_fee_refresh).total_seconds() >= fee_refresh_interval_seconds()):
                try:
                    refreshed_policy = refresh_public_fee_policy()
                    refreshed_fees = refreshed_policy.get("fees", {})
                    personal_policy_fees, personal_policy_sources = load_fee_policy()
                    if (personal_policy_sources.get("Binance", {}).get("rate_type")
                            == "personal_account_rate"):
                        refreshed_fees["Binance"] = personal_policy_fees["Binance"]
                        refreshed_policy.setdefault("sources", {})["Binance"] = personal_policy_sources["Binance"]
                    if isinstance(refreshed_fees, dict):
                        fees.clear()
                        fees.update(refreshed_fees)
                        if hasattr(monitor, "costs_by_exchange"):
                            monitor.costs_by_exchange.clear()
                            monitor.costs_by_exchange.update(refreshed_fees)
                    with _runtime_lock:
                        state["fee_configuration"] = "complete" if len(fees) == 4 else "partial"
                        state["fee_policy"] = {
                            "rates_bps": {
                                venue: {"maker": rates[0], "taker": rates[1]}
                                for venue, rates in fees.items()
                            },
                            "sources": refreshed_policy.get("sources", fee_sources),
                            "net_profit_qualification": "BLOCKED_FOR_UNCONFIGURED_VENUES",
                            "last_refresh_at": refreshed_policy.get("last_refresh_at"),
                            "next_refresh_in_seconds": refreshed_policy.get("next_refresh_in_seconds"),
                            "note": "Official public schedules refresh every six hours. Binance personal rates override only when authenticated and verified; HTX remains blocked until its public base rate is verifiable.",
                        }
                    last_fee_refresh = cycle_started
                except Exception as exc:
                    state["fee_policy"]["refresh_error"] = type(exc).__name__
                    state["fee_policy"]["refresh_status"] = "FAILED_USING_LAST_KNOWN_RATES"
                    last_fee_refresh = cycle_started
            if not raw_arbitrage_symbols and (cycle_started - last_universe_refresh).total_seconds() >= 3600:
                try:
                    refreshed = universe_feed.top_usdt_symbols(
                        limit=52,
                        min_quote_volume=_positive_float("DOMINION_ARBITRAGE_MIN_QUOTE_VOLUME", 1_000_000.0),
                    )
                    if refreshed:
                        active_symbols = refreshed
                        state["arbitrage_symbols"] = list(active_symbols)
                        state["arbitrage_universe"] = {
                            "status": "DYNAMIC_TOP_52" if len(active_symbols) == 52 else "DYNAMIC_UNDER_52",
                            "source": "BINANCE_24H_QUOTE_VOLUME",
                            "target_count": 52,
                            "actual_count": len(active_symbols),
                            "last_refreshed_at": cycle_started.isoformat(),
                            "error": None,
                        }
                    last_universe_refresh = cycle_started
                except Exception as exc:
                    state["arbitrage_universe"]["error"] = type(exc).__name__
                    state["arbitrage_universe"]["status"] = "REFRESH_FAILED_USING_LAST_UNIVERSE"
            try:
                scan = monitor.poll_many_once(active_symbols)
                state["arbitrage_scanner"] = {
                    "status": scan.get("status", "UNKNOWN"),
                    "reason": scan.get("reason"),
                    "symbol": "MULTI_MARKET",
                    "symbols_scanned": scan.get("symbols_requested", len(active_symbols)),
                    "symbols_with_any_quotes": scan.get("symbols_with_any_quotes", scan.get("symbols_with_quotes", 0)),
                    "symbols_with_quotes": scan.get("symbols_with_quotes", 0),
                    "symbols_with_two_venues": scan.get("symbols_with_two_venues", 0),
                    "quote_count": scan.get("quote_count", 0),
                    "fresh_quote_count": scan.get("fresh_quote_count", 0),
                    "fresh_exchanges": scan.get("fresh_exchanges", []),
                    "fee_verified_exchanges": scan.get("fee_verified_exchanges", []),
                    "missing_fee_exchanges": scan.get("missing_fee_exchanges", []),
                    "quotes_by_exchange": scan.get("quotes_by_exchange", {}),
                    "opportunities": scan.get("opportunities", []),
                    "opportunities_count": scan.get("opportunities_count", 0),
                    "gap_paper_status": scan.get("gap_paper_status", gap_paper_desk.snapshot().get("status")),
                    "gap_paper_events": scan.get("gap_paper_events", []),
                    "available_exchanges": scan.get("available_exchanges", []),
                    "venue_errors": scan.get("venue_errors", {}),
                    "collection_duration_ms": scan.get("collection_duration_ms"),
                    "last_cycle_at": scan.get("recorded_at"),
                    "mode": "PAPER_ONLY",
                    "orders_enabled": False,
                }
                state["strategy_engine"] = {
                    "status": "GAP_OPPORTUNITY_FOUND" if scan.get("opportunities") else (
                        "SCANNING_NO_QUALIFYING_GAP" if scan.get("status") in {
                            "NO_QUALIFYING_OPPORTUNITY", "PAPER_NO_QUALIFYING_OPPORTUNITY"
                        } else "SCANNER_PARTIAL_OR_BLOCKED"
                    ),
                    "strategy": "CROSS_EXCHANGE_GAP_SCAN",
                    "profile": "52_MARKET_BINANCE_BITGET_HTX",
                    "score_threshold": None,
                    "detail": (
                        f"Cross-exchange gap scan checked {scan.get('symbols_requested', len(active_symbols))} markets; "
                        f"{scan.get('symbols_with_two_venues', 0)} have at least two venue quotes. "
                        "Paper opportunity only; no exchange order is routed."
                    ),
                    "last_cycle_at": scan.get("recorded_at"),
                }
                for opportunity in scan.get("opportunities", []):
                    symbol = str(opportunity.get("symbol", "")).upper()
                    buy_exchange = str(opportunity.get("buy_exchange", "")).lower()
                    sell_exchange = str(opportunity.get("sell_exchange", "")).lower()
                    _record_candidate(state, {
                        "candidate_id": f"arb:{symbol}:{buy_exchange}:{sell_exchange}",
                        "candidate_type": "CROSS_EXCHANGE_ARBITRAGE",
                        "symbol": symbol,
                        "buy_exchange": buy_exchange,
                        "sell_exchange": sell_exchange,
                        "net_edge_bps": opportunity.get("net_edge_bps"),
                        "estimated_cost_bps": opportunity.get("estimated_cost_bps"),
                        "status": "PAPER_OPPORTUNITY_AWAITING_MULTI_EXCHANGE_EXECUTION",
                        "risk_gate": "NOT_ROUTED",
                        "execution_blocked": True,
                        "execution_block_reason": "MULTI_EXCHANGE_EXECUTION_KEYS_AND_FUNDS_NOT_CONNECTED",
                        "last_seen_at": cycle_started.isoformat(),
                    })
                state["last_error"] = None
            except Exception as exc:
                state["last_error"] = type(exc).__name__
            state["last_cycle_at"] = cycle_started.isoformat()
            stop_event.wait(interval)
        state["engine"] = "stopped"


    def testnet_position_monitor_loop() -> None:
        """Continuously reconcile Binance Testnet brackets using read-only queries."""
        if not testnet_execution_enabled or testnet_lifecycle is None:
            return
        while not stop_event.is_set():
            try:
                reconciliation = testnet_lifecycle.reconcile_after_restart()
                _apply_testnet_reconciliation(state, reconciliation)
            except Exception as exc:
                _apply_testnet_reconciliation(state, {
                    "status": "RECONCILIATION_QUERY_FAILED",
                    "halted": True,
                    "unresolved": [{"reason": type(exc).__name__}],
                })
            stop_event.wait(5.0)

    def strategy_loop() -> None:
        while not stop_event.is_set():
            for symbol in symbols:
                if stop_event.is_set():
                    break
                event = "FEED_ERROR"
                try:
                    execution_tf, context_tf = TIMEFRAME_PROFILES[strategy_profile]
                    execution_candles = candle_feed.candles(symbol, timeframe=execution_tf, limit=220)
                    context_candles = candle_feed.candles(symbol, timeframe=context_tf, limit=220)
                    quote = feeds.binance(symbol)
                    cycle_now = datetime.now(timezone.utc)
                    if testnet_execution_enabled and testnet_router is not None and testnet_risk_context is not None:
                        if (state["binance_testnet_execution"].get("halted") is True
                                or state["binance_testnet_execution"].get("orders_enabled") is not True):
                            result = {
                                "event": "TESTNET_BLOCKED",
                                "reason": "LIFECYCLE_HALTED_OR_EXECUTION_DISABLED",
                                "halted": True,
                                "mode": "BINANCE_SPOT_TESTNET",
                                "orders_enabled": False,
                            }
                        elif paper_desk.position is not None:
                            result = {
                                "event": "TESTNET_BLOCKED",
                                "reason": "PAPER_POSITION_OPEN",
                                "mode": "BINANCE_SPOT_TESTNET",
                                "orders_enabled": False,
                            }
                        else:
                            result = confluence_strategy.run_testnet_once(
                                execution_candles, context_candles, quote,
                                router=testnet_router,
                                risk_context_provider=testnet_risk_context,
                                now=cycle_now,
                            )
                    else:
                        result = confluence_strategy.run_once(
                            execution_candles, context_candles, quote, paper_desk,
                            now=cycle_now,
                        )
                    event = result.get("event", result.get("status", "UNKNOWN"))
                    if event in {"TESTNET_ORDER", "TESTNET_BLOCKED", "TESTNET_POSITION_OPEN",
                                 "PAPER_ENTRY", "PAPER_EXIT", "ENTRY_BLOCKED"}:
                        candidate_stamp = execution_candles[-1].timestamp.isoformat()
                        candidate_status = {
                            "TESTNET_ORDER": "TESTNET_ORDER_PROTECTED",
                            "TESTNET_BLOCKED": "TESTNET_BLOCKED",
                            "TESTNET_POSITION_OPEN": "POSITION_LIMIT_ACTIVE",
                            "PAPER_ENTRY": "PAPER_ENTRY_ACCEPTED",
                            "PAPER_EXIT": "PAPER_POSITION_CLOSED",
                            "ENTRY_BLOCKED": "RISK_BLOCKED",
                        }.get(event, str(event))
                        _record_candidate(state, {
                            "candidate_id": f"binance:{symbol}:{candidate_stamp}",
                            "candidate_type": "BINANCE_DIRECTIONAL_SPOT",
                            "symbol": symbol,
                            "side": result.get("side") or result.get("position", {}).get("side"),
                            "score": result.get("score"),
                            "status": candidate_status,
                            "risk_gate": "APPROVED" if event in {"TESTNET_ORDER", "PAPER_ENTRY"} else "BLOCKED_OR_POSITION_MANAGED",
                            "execution_route": "BINANCE_SPOT_TESTNET" if event.startswith("TESTNET_") else "PAPER",
                            "reason": result.get("reason") or result.get("signal_reason") or event,
                            "last_seen_at": datetime.now(timezone.utc).isoformat(),
                        })
                    state["strategy_engine"] = {
                        "status": str(event), "strategy": "MTF_CONFLUENCE",
                        "profile": strategy_profile, "symbol": symbol,
                        "score": result.get("score"),
                        "score_threshold": result.get("score_threshold", score_threshold),
                        "execution_timeframe": result.get("execution_timeframe", execution_tf),
                        "context_timeframe": result.get("context_timeframe", context_tf),
                        "detail": str(result.get("reason") or result.get("signal_reason") or event),
                        "last_cycle_at": datetime.now(timezone.utc).isoformat(),
                    }
                    if event == "TESTNET_ORDER":
                        state["binance_testnet_execution"]["status"] = "PROTECTED_POSITION_OPEN"
                        state["agents"]["RISK"] = {"status": "APPROVED_TESTNET", "detail": "Binance Testnet order passed the verified 0.5% risk cap, daily-loss ledger, account balance, symbol filters and fee checks."}
                        state["agents"]["SNIPER"] = {"status": "TESTNET_ORDER_PROTECTED", "detail": f"Binance Spot Testnet BUY order for {symbol} was confirmed with exchange-held stop-loss and take-profit legs."}
                        state["agents"]["EXIT"] = {"status": "EXCHANGE_PROTECTED_TESTNET_POSITION", "detail": "Binance holds the protective stop-loss and take-profit orders; restart reconciliation checks their state before another entry."}
                    elif event == "TESTNET_POSITION_OPEN":
                        state["binance_testnet_execution"]["status"] = "PROTECTED_POSITION_OPEN"
                        state["agents"]["RISK"] = {"status": "POSITION_LIMIT_ACTIVE", "detail": "An existing or unmanaged Spot holding is present; no additional Testnet entry is permitted."}
                        state["agents"]["SNIPER"] = {"status": "WAITING_FOR_EXIT", "detail": "The one-position rule blocks new entries while the current holding remains open."}
                        state["agents"]["EXIT"] = {"status": "EXCHANGE_PROTECTED_TESTNET_POSITION", "detail": "Existing exchange-held protection remains responsible for the open Testnet position."}
                    elif event == "TESTNET_BLOCKED":
                        if result.get("halted") is True:
                            state["binance_testnet_execution"]["status"] = "HALTED_REQUIRES_REVIEW"
                            state["binance_testnet_execution"]["halted"] = True
                            state["binance_testnet_execution"]["orders_enabled"] = False
                            state["orders_enabled"] = False
                        else:
                            state["binance_testnet_execution"]["status"] = "ENTRY_BLOCKED"
                        state["agents"]["RISK"] = {"status": "BLOCKED", "detail": f"Testnet entry blocked: {result.get('reason', 'risk or protection gate')}."}
                        state["agents"]["SNIPER"] = {"status": "TESTNET_ENTRY_BLOCKED", "detail": "No new Testnet order was accepted by the execution gates."}
                    elif event == "PAPER_ENTRY":
                        side = result.get("position", {}).get("side", "")
                        state["agents"]["RISK"] = {"status": "APPROVED_PAPER", "detail": "Signal passed the 0.5% risk cap, daily stop, spread, slippage and quote-age checks."}
                        state["agents"]["SNIPER"] = {"status": "PAPER_ENTRY", "detail": f"Opened a paper-only {side} position in {symbol}; no broker order was sent."}
                        state["agents"]["EXIT"] = {"status": "MANAGING_PAPER_POSITION", "detail": "Monitoring the paper position for stop-loss, take-profit and trailing-stop conditions."}
                    elif event == "PAPER_EXIT":
                        state["agents"]["EXIT"] = {"status": "PAPER_POSITION_CLOSED", "detail": f"Paper position closed: {result.get('exit_reason')}; realized P/L {result.get('realized_pnl')}."}
                        state["agents"]["SNIPER"] = {"status": "PAPER_CLOSED", "detail": "Paper position has been closed; no real order was sent."}
                        state["agents"]["RISK"] = {"status": "PAPER_READY", "detail": "Risk gate is ready for the next validated signal; daily loss and position limits remain active."}
                    elif event == "ENTRY_BLOCKED":
                        reasons = result.get("reasons", [str(result.get("reason", "risk gate"))])
                        state["agents"]["RISK"] = {"status": "BLOCKED", "detail": "Paper entry rejected: " + ", ".join(reasons)}
                        state["agents"]["SNIPER"] = {"status": "ENTRY_BLOCKED", "detail": "No paper position was opened because a validation gate rejected the candidate."}
                    elif event == "NO_SIGNAL":
                        if paper_desk.position is None:
                            state["agents"]["EXIT"] = {"status": "PAPER_BOOK_EMPTY", "detail": "No open paper position; waiting for a validated strategy entry."}
                            state["agents"]["RISK"] = {"status": "PAPER_READY", "detail": "0.5% trade-risk and 2% daily-loss checks are active; waiting for a strategy candidate."}
                            state["agents"]["SNIPER"] = {"status": "WAITING_FOR_SIGNAL", "detail": "No entry signal passed to the paper execution desk in this cycle."}
                except Exception as exc:
                    state["strategy_engine"] = {"status": "FEED_ERROR", "strategy": "MTF_CONFLUENCE", "profile": strategy_profile, "symbol": symbol, "detail": type(exc).__name__, "last_cycle_at": datetime.now(timezone.utc).isoformat()}
                if (testnet_execution_enabled and event == "TESTNET_BLOCKED"
                        and result.get("reason") == "UNSUPPORTED_SPOT_SIDE_OR_MARKET"):
                    continue
                if testnet_execution_enabled and event in {"TESTNET_ORDER", "TESTNET_POSITION_OPEN", "TESTNET_BLOCKED"}:
                    break
            stop_event.wait(60.0)
    api_port = port if port is not None else int(os.getenv("DOMINION_CRYPTO_API_PORT", "8766"))
    server = create_server(
        str(log_path), status_provider=status_provider,
        gap_paper_desk=gap_paper_desk,
        host="127.0.0.1", port=api_port,
    )
    return stop_event, server, monitor_loop, agent_feed_loop, strategy_loop, state, symbols, arbitrage_symbols, interval, testnet_position_monitor_loop, status_provider


def start_embedded(
    data_dir: str, port: int = 8766,
    binance_recovery_json: str = "", binance_api_key: str = "",
    binance_api_secret: str = "", binance_testnet_orders_enabled: bool = False,
    phone_bridge_url: str = "", phone_bridge_secret: str = "",
) -> dict:
    """Start the Python engine for the Android foreground service; return immediately."""
    global _runtime_stop, _runtime_server, _runtime_threads, _runtime_state
    with _runtime_lock:
        if _runtime_stop is not None and not _runtime_stop.is_set():
            return {"started": True, "already_running": True, "port": _runtime_server.server_address[1]}
        Path(data_dir).mkdir(parents=True, exist_ok=True)
        try:
            stop_event, server, monitor_loop, agent_feed_loop, strategy_loop, state, symbols, arbitrage_symbols, interval, testnet_position_monitor_loop, status_provider = _runtime_config(
                data_dir, port, binance_api_key,
                binance_api_secret, binance_testnet_orders_enabled,
            )
        except Exception:
            os.environ["DOMINION_ENABLE_BINANCE_TESTNET_ORDERS"] = "NO"
            raise
        try:
            recovery = json.loads(binance_recovery_json) if binance_recovery_json else {}
            if not isinstance(recovery, dict):
                raise ValueError("Recovery status must be an object.")
            state["binance_testnet_recovery"] = {
                "status": str(recovery.get("status", "NOT_RUN"))[:48],
                "halted": bool(recovery.get("halted", True)),
                "reconciled": int(recovery.get("reconciled", 0) or 0),
                "unresolved_count": len(recovery.get("unresolved", []))
                    if isinstance(recovery.get("unresolved", []), list) else 1,
                "operator_action_required": bool(recovery.get("operator_action_required", False)),
                "orders_enabled": False,
                "environment": "BINANCE_SPOT_TESTNET",
            }
            if state["binance_testnet_execution"]["enabled"] and recovery.get("halted") is True:
                state["binance_testnet_execution"]["status"] = "HALTED_REQUIRES_REVIEW"
                state["binance_testnet_execution"]["halted"] = True
                state["binance_testnet_execution"]["orders_enabled"] = False
                state["orders_enabled"] = False
            risk_context = recovery.get("risk_context", {})
            if isinstance(risk_context, dict):
                state["binance_testnet_risk_context"] = {
                    "verified": risk_context.get("verified") is True,
                    "status": str(risk_context.get("status", "NOT_AVAILABLE"))[:32],
                    "quote_asset": str(risk_context.get("quote_asset", "USDT"))[:12],
                    "equity_quote": str(risk_context.get("equity_quote", "0"))[:32],
                    "available_quote": str(risk_context.get("available_quote", "0"))[:32],
                    "actual_equity_quote": str(risk_context.get("actual_equity_quote", risk_context.get("equity_quote", "0")))[:32],
                    "risk_capital_cap_quote": str(risk_context.get("risk_capital_cap_quote", "20"))[:32],
                    "daily_loss_quote": str(risk_context.get("daily_loss_quote", "0"))[:32],
                    "open_positions": max(0, min(100, int(risk_context.get("open_positions", 0) or 0))),
                    "exchange_open_orders": max(0, min(100, int(risk_context.get("exchange_open_orders", 0) or 0))),
                    "journaled_order_lists": max(0, min(100, int(risk_context.get("journaled_order_lists", 0) or 0))),
                    "orders_enabled": False,
                    "environment": "BINANCE_SPOT_TESTNET",
                }
            else:
                state["binance_testnet_risk_context"] = {
                    "verified": False, "status": "INVALID",
                    "quote_asset": "USDT", "orders_enabled": False,
                    "environment": "BINANCE_SPOT_TESTNET",
                }
        except (TypeError, ValueError, json.JSONDecodeError):
            state["binance_testnet_recovery"] = {
                "status": "RECOVERY_STATUS_INVALID", "halted": True,
                "reconciled": 0, "unresolved_count": 1,
                "operator_action_required": True, "orders_enabled": False,
                "environment": "BINANCE_SPOT_TESTNET",
            }
        worker = threading.Thread(target=monitor_loop, name="dominion-crypto-paper", daemon=True)
        agent_worker = threading.Thread(target=agent_feed_loop, name="dominion-agent-feeds", daemon=True)
        # Do not start the legacy directional MTF candle loop. The active crypto
        # strategy is the cross-exchange gap scanner in monitor_loop above.
        testnet_monitor_worker = threading.Thread(
            target=testnet_position_monitor_loop,
            name="dominion-binance-testnet-position-monitor",
            daemon=True,
        )
        api_thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.5}, daemon=True)
        phone_bridge_worker = None
        if phone_bridge_url and phone_bridge_secret:
            phone_bridge_worker = threading.Thread(
                target=heartbeat_loop,
                args=(stop_event, status_provider, phone_bridge_url, phone_bridge_secret),
                name="dominion-phone-cloud-heartbeat", daemon=True,
            )
        _runtime_stop, _runtime_server = stop_event, server
        _runtime_threads = [worker, agent_worker, testnet_monitor_worker, api_thread]
        if phone_bridge_worker is not None:
            _runtime_threads.append(phone_bridge_worker)
        _runtime_state = state
        worker.start()
        agent_worker.start()
        # Legacy MTF strategy thread intentionally remains stopped.
        if state["binance_testnet_execution"]["enabled"]:
            testnet_monitor_worker.start()
        api_thread.start()
        if phone_bridge_worker is not None:
            phone_bridge_worker.start()
        return {"started": True, "already_running": False,
                "port": server.server_address[1], "symbols": list(symbols),
                "arbitrage_symbols": list(arbitrage_symbols),
                "interval_seconds": interval, "orders_enabled": state["orders_enabled"],
                "mode": state["mode"]}


def stop_embedded() -> dict:
    """Stop the embedded monitor and local API safely."""
    global _runtime_stop, _runtime_server, _runtime_threads, _runtime_state
    with _runtime_lock:
        stop_event, server, threads = _runtime_stop, _runtime_server, list(_runtime_threads)
        if stop_event is None:
            os.environ["DOMINION_ENABLE_BINANCE_TESTNET_ORDERS"] = "NO"
            return {"stopped": True, "already_stopped": True}
        stop_event.set()
    if server is not None:
        server.shutdown()
        server.server_close()
    for thread in threads:
        if thread.is_alive():
            thread.join(timeout=5)
    with _runtime_lock:
        _runtime_stop = None
        _runtime_server = None
        _runtime_threads = []
        _runtime_state = {}
        os.environ["DOMINION_ENABLE_BINANCE_TESTNET_ORDERS"] = "NO"
    return {"stopped": True, "orders_enabled": False}


def main() -> None:
    data_dir = os.getenv("DOMINION_DATA_DIR", "data")
    result = start_embedded(data_dir)
    print(f"Dominion paper API listening on http://127.0.0.1:{result['port']}")
    print(f"Strategy symbols: {', '.join(result['symbols'])} | BTC/market scan: {', '.join(result['arbitrage_symbols'])} | interval: {result['interval_seconds']}s | orders: disabled")
    stop_event = _runtime_stop
    if stop_event is None:
        return

    def request_stop(_signum=None, _frame=None):
        stop_event.set()

    signal.signal(signal.SIGINT, request_stop)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, request_stop)
    try:
        while not stop_event.wait(0.5):
            pass
    finally:
        stop_embedded()


if __name__ == "__main__":
    main()
