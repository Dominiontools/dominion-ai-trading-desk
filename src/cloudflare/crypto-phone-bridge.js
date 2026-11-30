const encoder = new TextEncoder();

function hexToBytes(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export async function verifyCryptoPhoneSignature({
  secret, timestamp, nonce, signature, rawBody, nowMs = Date.now()
}) {
  if (typeof secret !== "string" || secret.length < 32 || secret.length > 512) return false;
  if (typeof timestamp !== "string" || !/^\d{10}$/.test(timestamp)) return false;
  const timestampMs = Number(timestamp) * 1000;
  if (!Number.isSafeInteger(timestampMs) || Math.abs(nowMs - timestampMs) > 300_000) return false;
  if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(nonce)) return false;
  const supplied = hexToBytes(signature);
  if (!supplied || typeof rawBody !== "string" || rawBody.length > 24_576) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
    );
    const message = encoder.encode(timestamp + "\n" + nonce + "\n" + rawBody);
    return await crypto.subtle.verify("HMAC", key, supplied, message);
  } catch {
    return false;
  }
}

function finiteNumber(value, min = -1_000_000_000, max = 1_000_000_000) {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function shortText(value, max = 80) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max) : null;
}

/** Allowlist only dashboard-safe phone telemetry; never accept credentials or raw broker payloads. */
export function sanitizeCryptoPhoneSnapshot(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const mode = input.mode === "BINANCE_SPOT_TESTNET" ? "BINANCE_SPOT_TESTNET" : "PAPER_ONLY";
  const scanner = input.arbitrage_scanner && typeof input.arbitrage_scanner === "object"
    ? input.arbitrage_scanner : {};
  const universe = input.arbitrage_universe && typeof input.arbitrage_universe === "object"
    ? input.arbitrage_universe : {};
  const opportunities = Array.isArray(scanner.opportunities) ? scanner.opportunities.slice(0, 20) : [];
  const safeOpportunities = opportunities.map((item) => {
    if (!item || typeof item !== "object") return null;
    return {
      symbol: shortText(item.symbol, 20),
      buy_exchange: shortText(item.buy_exchange, 16),
      sell_exchange: shortText(item.sell_exchange, 16),
      gross_edge_bps: finiteNumber(item.gross_edge_bps, -100_000, 100_000),
      net_edge_bps: finiteNumber(item.net_edge_bps, -100_000, 100_000),
      estimated_net_profit: finiteNumber(item.estimated_net_profit, -1_000_000, 1_000_000),
      qualifies: item.qualifies === true
    };
  }).filter(Boolean);
  return {
    schema_version: 1,
    engine: shortText(input.engine, 32) ?? "unknown",
    mode,
    orders_enabled: mode === "BINANCE_SPOT_TESTNET" && input.orders_enabled === true,
    last_cycle_at: shortText(input.last_cycle_at, 40),
    poll_interval_seconds: finiteNumber(input.poll_interval_seconds, 1, 3600),
    arbitrage_universe: {
      status: shortText(universe.status, 40),
      actual_count: finiteNumber(universe.actual_count, 0, 100),
      target_count: 52
    },
    arbitrage_scanner: {
      status: shortText(scanner.status, 48),
      symbols_scanned: finiteNumber(scanner.symbols_scanned, 0, 100),
      fresh_quote_count: finiteNumber(scanner.fresh_quote_count, 0, 500),
      symbols_with_two_venues: finiteNumber(scanner.symbols_with_two_venues, 0, 100),
      fresh_exchanges: Array.isArray(scanner.fresh_exchanges)
        ? scanner.fresh_exchanges.filter((v) => ["Binance", "Bitget", "HTX", "OKX"].includes(v)).slice(0, 4)
        : [],
      opportunities: safeOpportunities
    },
    binance_testnet: {
      status: shortText(input.binance_testnet_execution?.status, 48),
      halted: input.binance_testnet_execution?.halted !== false,
      orders_enabled: mode === "BINANCE_SPOT_TESTNET" && input.binance_testnet_execution?.orders_enabled === true,
      environment: "BINANCE_SPOT_TESTNET"
    },
    received_source_at: shortText(input.last_cycle_at, 40)
  };
}

export async function saveCryptoPhoneSnapshot(db, snapshot, nonce, timestampSeconds, nowMs = Date.now()) {
  if (!db || typeof db.prepare !== "function") throw new Error("Cloudflare D1 binding is required.");
  if (!snapshot || snapshot.schema_version !== 1) throw new Error("A sanitized phone snapshot is required.");
  const now = Math.floor(nowMs / 1000);
  const expires = now + 600;
  // Keep the replay table bounded; expired nonces cannot pass the timestamp window.
  await db.prepare("DELETE FROM crypto_phone_nonces WHERE expires_at < ?").bind(now).run();
  const accepted = await db.prepare(
    "INSERT INTO crypto_phone_nonces (nonce, accepted_at, expires_at) VALUES (?, ?, ?) ON CONFLICT(nonce) DO NOTHING RETURNING nonce"
  ).bind(nonce, now, expires).first();
  if (!accepted || accepted.nonce !== nonce) return { replay: true };
  await db.prepare(
    "INSERT INTO crypto_phone_status (id, status_json, source_timestamp, received_at) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status_json = excluded.status_json, source_timestamp = excluded.source_timestamp, received_at = excluded.received_at"
  ).bind(JSON.stringify(snapshot), Number(timestampSeconds), now).run();
  return { saved: true, receivedAt: now };
}
