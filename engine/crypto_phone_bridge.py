"""Authenticated, low-volume phone-to-cloud status heartbeat.

This module sends telemetry only. It never receives commands, reads exchange
credentials, or participates in Binance order routing.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit


ENDPOINT_PATH = "/api/crypto/phone/status"
HEARTBEAT_SECONDS = 30


def _text(value, limit=80):
    return value[:limit] if isinstance(value, str) else None


def _number(value, low=0, high=1_000_000_000):
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if not (low <= number <= high):
        return None
    return int(number) if number.is_integer() else number


def build_phone_snapshot(status: dict) -> dict:
    """Project engine state onto the cloud receiver's strict telemetry allowlist."""
    if not isinstance(status, dict):
        status = {}
    scanner = status.get("arbitrage_scanner")
    scanner = scanner if isinstance(scanner, dict) else {}
    universe = status.get("arbitrage_universe")
    universe = universe if isinstance(universe, dict) else {}
    execution = status.get("binance_testnet_execution")
    execution = execution if isinstance(execution, dict) else {}
    mode = "BINANCE_SPOT_TESTNET" if status.get("mode") == "BINANCE_SPOT_TESTNET" else "PAPER_ONLY"
    raw_opportunities = scanner.get("opportunities")
    opportunities = []
    if isinstance(raw_opportunities, list):
        for item in raw_opportunities[:20]:
            if not isinstance(item, dict):
                continue
            opportunities.append({
                "symbol": _text(item.get("symbol"), 20),
                "buy_exchange": _text(item.get("buy_exchange"), 16),
                "sell_exchange": _text(item.get("sell_exchange"), 16),
                "gross_edge_bps": _number(item.get("gross_edge_bps"), -100000, 100000),
                "net_edge_bps": _number(item.get("net_edge_bps"), -100000, 100000),
                "estimated_net_profit": _number(item.get("estimated_net_profit"), -1000000, 1000000),
                "qualifies": item.get("qualifies") is True,
            })
    venues = scanner.get("fresh_exchanges")
    if not isinstance(venues, list):
        venues = []
    return {
        "schema_version": 1,
        "engine": _text(status.get("engine"), 32) or "unknown",
        "mode": mode,
        "orders_enabled": mode == "BINANCE_SPOT_TESTNET" and status.get("orders_enabled") is True,
        "last_cycle_at": _text(status.get("last_cycle_at"), 40),
        "poll_interval_seconds": _number(status.get("poll_interval_seconds"), 1, 3600),
        "arbitrage_universe": {
            "status": _text(universe.get("status"), 40),
            "actual_count": _number(universe.get("actual_count"), 0, 100),
            "target_count": 52,
        },
        "arbitrage_scanner": {
            "status": _text(scanner.get("status"), 48),
            "symbols_scanned": _number(scanner.get("symbols_scanned"), 0, 100),
            "fresh_quote_count": _number(scanner.get("fresh_quote_count"), 0, 500),
            "symbols_with_two_venues": _number(scanner.get("symbols_with_two_venues"), 0, 100),
            "fresh_exchanges": [v for v in venues if v in {"Binance", "Bitget", "HTX", "OKX"}][:4],
            "opportunities": opportunities,
        },
        "binance_testnet_execution": {
            "status": _text(execution.get("status"), 48),
            "halted": execution.get("halted") is not False,
            "orders_enabled": mode == "BINANCE_SPOT_TESTNET" and execution.get("orders_enabled") is True,
        },
    }


def signature_headers(secret: str, raw_body: str, *, timestamp=None, nonce=None) -> dict:
    if not isinstance(secret, str) or not 32 <= len(secret) <= 512:
        raise ValueError("Phone bridge secret must contain 32 to 512 characters.")
    timestamp = str(int(time.time()) if timestamp is None else timestamp)
    nonce = nonce or secrets.token_urlsafe(32)
    if not timestamp.isdigit() or len(timestamp) != 10:
        raise ValueError("Phone bridge timestamp must be 10-digit Unix seconds.")
    if not isinstance(nonce, str) or not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", nonce):
        raise ValueError("Phone bridge nonce length is invalid.")
    message = (timestamp + "\n" + nonce + "\n" + raw_body).encode("utf-8")
    signature = hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()
    return {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Dominion-Timestamp": timestamp,
        "X-Dominion-Nonce": nonce,
        "X-Dominion-Signature": signature,
    }


def send_phone_snapshot(url: str, secret: str, status: dict, *, timeout=8, opener=None):
    """POST one signed heartbeat; reject non-HTTPS or redirected endpoints."""
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Phone bridge endpoint must be an HTTPS URL.")
    if parsed.path != ENDPOINT_PATH or parsed.query or parsed.fragment:
        raise ValueError("Phone bridge endpoint path is invalid.")
    raw_body = json.dumps(build_phone_snapshot(status), separators=(",", ":"), ensure_ascii=True)
    if len(raw_body.encode("utf-8")) > 24576:
        raise ValueError("Phone status snapshot exceeds the allowed size.")
    headers = signature_headers(secret, raw_body)
    request = urllib.request.Request(url, data=raw_body.encode("utf-8"), headers=headers, method="POST")
    class RejectRedirects(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, request, response, code, message, headers, new_url):
            raise urllib.error.HTTPError(request.full_url, code, "Redirects are not allowed for signed phone telemetry.", headers, response)

    client = opener or urllib.request.build_opener(RejectRedirects())
    try:
        response = client.open(request, timeout=timeout)
        with response:
            if response.status < 200 or response.status >= 300:
                raise RuntimeError("Phone bridge rejected the status heartbeat.")
            payload = json.loads(response.read(4096).decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 409:
            raise RuntimeError("Phone bridge rejected a replayed heartbeat nonce.") from exc
        raise RuntimeError("Phone bridge heartbeat failed with HTTP " + str(exc.code) + ".") from exc
    if not isinstance(payload, dict) or payload.get("saved") is not True:
        raise RuntimeError("Phone bridge did not confirm the heartbeat.")
    return {"sent": True, "received_at": payload.get("receivedAt")}


def heartbeat_loop(stop_event, status_provider, url: str, secret: str, *, interval=HEARTBEAT_SECONDS):
    """Send one heartbeat per interval, with fresh timestamp and nonce each time."""
    while not stop_event.is_set():
        try:
            send_phone_snapshot(url, secret, status_provider())
        except Exception:
            # Telemetry failure must never stop local scanning or trading safety.
            pass
        stop_event.wait(max(10, min(300, int(interval))))
