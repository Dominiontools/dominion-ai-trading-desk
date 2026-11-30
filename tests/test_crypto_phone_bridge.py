import hashlib
import hmac
import json
import re
import time

import pytest

from engine.crypto_phone_bridge import build_phone_snapshot, signature_headers, ENDPOINT_PATH


def test_snapshot_allowlist_removes_exchange_credentials_and_order_ids():
    safe = build_phone_snapshot({
        "engine": "running", "mode": "BINANCE_SPOT_TESTNET", "orders_enabled": True,
        "api_key": "do-not-send", "account": {"balance": "999"},
        "arbitrage_universe": {"status": "DYNAMIC_TOP_52", "actual_count": 52},
        "arbitrage_scanner": {
            "status": "OK", "symbols_scanned": 52, "fresh_quote_count": 100,
            "symbols_with_two_venues": 50, "fresh_exchanges": ["Binance", "Bitget", "HTX", "unknown"],
            "opportunities": [{"symbol": "BTCUSDT", "net_edge_bps": 12, "order_id": "private"}],
        },
        "binance_testnet_execution": {"status": "RUNNING", "halted": False, "orders_enabled": True},
    })
    serialized = json.dumps(safe)
    assert safe["orders_enabled"] is True
    assert safe["arbitrage_scanner"]["fresh_exchanges"] == ["Binance", "Bitget", "HTX"]
    assert "do-not-send" not in serialized
    assert "999" not in serialized
    assert "private" not in serialized
    assert "order_id" not in serialized


def test_paper_mode_cannot_report_orders_enabled():
    safe = build_phone_snapshot({"mode": "PAPER_ONLY", "orders_enabled": True,
                                 "binance_testnet_execution": {"orders_enabled": True}})
    assert safe["orders_enabled"] is False
    assert safe["binance_testnet_execution"]["orders_enabled"] is False


def test_hmac_headers_match_cloud_signature_format():
    timestamp = str(int(time.time()))
    nonce = "N" * 44
    headers = signature_headers("s" * 48, '{"mode":"PAPER_ONLY"}',
                               timestamp=timestamp, nonce=nonce)
    assert headers["X-Dominion-Timestamp"] == timestamp
    assert headers["X-Dominion-Nonce"] == nonce
    assert re.fullmatch(r"[0-9a-f]{64}", headers["X-Dominion-Signature"])
    message = (timestamp + "\\n" + nonce + "\\n" + '{"mode":"PAPER_ONLY"}').encode()
    expected = hmac.new(("s" * 48).encode(), message, hashlib.sha256).hexdigest()
    assert headers["X-Dominion-Signature"] == expected


def test_rejects_short_secret_and_invalid_endpoint_path():
    with pytest.raises(ValueError):
        signature_headers("short", "{}")
    assert ENDPOINT_PATH == "/api/crypto/phone/status"
