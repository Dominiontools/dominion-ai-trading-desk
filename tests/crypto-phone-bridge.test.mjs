import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  sanitizeCryptoPhoneSnapshot,
  verifyCryptoPhoneSignature
} from "../src/cloudflare/crypto-phone-bridge.js";

globalThis.crypto ??= webcrypto;

async function sign(secret, timestamp, nonce, body) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const bytes = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(timestamp + "\n" + nonce + "\n" + body)
  );
  return [...new Uint8Array(bytes)].map((v) => v.toString(16).padStart(2, "0")).join("");
}

test("phone bridge accepts a fresh correctly signed request", async () => {
  const secret = "a".repeat(48);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = "n".repeat(40);
  const body = JSON.stringify({ engine: "running", mode: "PAPER_ONLY" });
  const signature = await sign(secret, timestamp, nonce, body);
  assert.equal(await verifyCryptoPhoneSignature({ secret, timestamp, nonce, signature, rawBody: body }), true);
});

test("phone bridge rejects altered body, stale timestamp, weak secret and malformed nonce", async () => {
  const secret = "b".repeat(48);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = "x".repeat(40);
  const body = JSON.stringify({ engine: "running" });
  const signature = await sign(secret, timestamp, nonce, body);
  assert.equal(await verifyCryptoPhoneSignature({ secret, timestamp, nonce, signature, rawBody: body + " " }), false);
  assert.equal(await verifyCryptoPhoneSignature({ secret, timestamp: String(Number(timestamp) - 600), nonce, signature, rawBody: body }), false);
  assert.equal(await verifyCryptoPhoneSignature({ secret: "short", timestamp, nonce, signature, rawBody: body }), false);
  assert.equal(await verifyCryptoPhoneSignature({ secret, timestamp, nonce: "bad", signature, rawBody: body }), false);
});

test("phone snapshot allowlist strips credentials, raw exchange data and order identifiers", () => {
  const safe = sanitizeCryptoPhoneSnapshot({
    engine: "running", mode: "BINANCE_SPOT_TESTNET", orders_enabled: true,
    api_key: "secret-key", api_secret: "secret", account: { balance: "999999" },
    arbitrage_universe: { status: "DYNAMIC_TOP_52", actual_count: 52 },
    arbitrage_scanner: {
      status: "NO_QUALIFYING_OPPORTUNITY", symbols_scanned: 52,
      fresh_quote_count: 180, symbols_with_two_venues: 52,
      fresh_exchanges: ["Binance", "Bitget", "HTX", "unknown"],
      opportunities: [{
        symbol: "BTCUSDT", buy_exchange: "binance", sell_exchange: "bitget",
        gross_edge_bps: 20, net_edge_bps: 12, estimated_net_profit: 0.24,
        order_list_id: "private-order", exchange_payload: { secret: "leak" }
      }]
    },
    binance_testnet_execution: { status: "ENABLED_TESTNET", halted: false, orders_enabled: true }
  });
  const serialized = JSON.stringify(safe);
  assert.equal(safe.mode, "BINANCE_SPOT_TESTNET");
  assert.equal(safe.orders_enabled, true);
  assert.deepEqual(safe.arbitrage_scanner.fresh_exchanges, ["Binance", "Bitget", "HTX"]);
  assert.equal(safe.arbitrage_scanner.opportunities[0].symbol, "BTCUSDT");
  assert.equal(serialized.includes("secret-key"), false);
  assert.equal(serialized.includes("private-order"), false);
  assert.equal(serialized.includes("exchange_payload"), false);
});

test("phone snapshot cannot claim enabled order routing in paper mode", () => {
  const safe = sanitizeCryptoPhoneSnapshot({ mode: "PAPER_ONLY", orders_enabled: true });
  assert.equal(safe.orders_enabled, false);
  assert.equal(safe.binance_testnet.orders_enabled, false);
  assert.equal(safe.binance_testnet.halted, true);
});
