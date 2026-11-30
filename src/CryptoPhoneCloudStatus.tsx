"use client";

import { useEffect, useState } from "react";

type PhoneStatus = {
  engine?: string;
  mode?: string;
  orders_enabled?: boolean;
  last_cycle_at?: string | null;
  arbitrage_universe?: { status?: string | null; actual_count?: number | null; target_count?: number };
  arbitrage_scanner?: {
    status?: string | null;
    symbols_scanned?: number | null;
    fresh_quote_count?: number | null;
    symbols_with_two_venues?: number | null;
    fresh_exchanges?: string[];
    opportunities?: Array<{ symbol?: string | null; buy_exchange?: string | null; sell_exchange?: string | null; net_edge_bps?: number | null; qualifies?: boolean }>;
  };
  binance_testnet?: { status?: string | null; halted?: boolean; orders_enabled?: boolean };
};

type ApiResponse = {
  ok?: boolean;
  connected?: boolean;
  ageSeconds?: number;
  status?: PhoneStatus | null;
  error?: string;
};

function ageLabel(seconds: number) {
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)}m ago`;
}

export default function CryptoPhoneCloudStatus() {
  const [data, setData] = useState<ApiResponse | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const response = await fetch("/api/crypto/phone/status", {
          method: "GET", cache: "no-store", credentials: "same-origin",
          headers: { "Accept": "application/json" }
        });
        const payload = await response.json() as ApiResponse;
        if (!response.ok) throw new Error(payload.error || `HTTP_${response.status}`);
        if (active) setData(payload);
      } catch (error) {
        if (active) setData({ ok: false, connected: false, error: error instanceof Error ? error.message : "STATUS_UNAVAILABLE" });
      } finally {
        if (active) {
          setCheckedAt(new Date().toISOString());
          setLoading(false);
        }
        busy = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const status = data?.status;
  const connected = data?.ok === true && data.connected === true;
  const scanner = status?.arbitrage_scanner;
  const opportunities = scanner?.opportunities ?? [];

  return (
    <section className="panel phone-cloud-panel" aria-live="polite">
      <div className="section-head">
        <div><span className="eyebrow">PHONE ENGINE LINK</span><h2>Crypto phone connection</h2></div>
        <span className={connected ? "phone-cloud-state connected" : "phone-cloud-state"}>
          {loading ? "CHECKING" : connected ? "CONNECTED" : "OFFLINE / STALE"}
        </span>
      </div>
      {!connected || !status ? (
        <div className="decision-empty">
          <div>
            <b>{loading ? "Checking the latest phone heartbeat…" : data?.error === "ACCESS_AUTH_REQUIRED" || data?.error === "ACCESS_TOKEN_INVALID" ? "Cloudflare Access authentication required" : "No fresh phone heartbeat"}</b>
            <span>{data?.error ? `Status endpoint: ${data.error}. ` : ""}The dashboard only reports connected when a signed phone heartbeat has arrived within the last 180 seconds. This panel does not start the phone engine or enable orders.</span>
          </div>
        </div>
      ) : (
        <>
          <div className="phone-cloud-metrics">
            <div><small>ENGINE</small><b>{status.engine || "unknown"}</b></div>
            <div><small>MODE</small><b>{status.mode || "PAPER_ONLY"}</b></div>
            <div><small>MARKETS</small><b>{scanner?.symbols_scanned ?? 0} / {status.arbitrage_universe?.target_count ?? 52}</b></div>
            <div><small>2-VENUE COVERAGE</small><b>{scanner?.symbols_with_two_venues ?? 0}</b></div>
            <div><small>FRESH QUOTES</small><b>{scanner?.fresh_quote_count ?? 0}</b></div>
            <div><small>HEARTBEAT</small><b>{ageLabel(data.ageSeconds ?? 0)}</b></div>
          </div>
          <div className="panel-foot">Universe: {status.arbitrage_universe?.status || "unknown"} · Scanner: {scanner?.status || "unknown"} · Venues: {(scanner?.fresh_exchanges || []).join(", ") || "none reported"}</div>
          <div className="decision-list">
            <div className="decision-list-head"><b>PHONE OPPORTUNITY SNAPSHOT</b><span>{opportunities.length} summaries</span></div>
            {opportunities.length ? opportunities.slice(0, 8).map((item, index) => (
              <div className="decision-row" key={String(item.symbol || index) + ":" + String(item.buy_exchange || "")}>
                <div><b>{item.symbol || "—"}</b><small>{item.buy_exchange || "—"} → {item.sell_exchange || "—"}</small></div>
                <span>{item.net_edge_bps == null ? "—" : `Net ${Number(item.net_edge_bps).toFixed(1)} bps`}</span>
                <small>{item.qualifies ? "Qualified on phone" : "Not qualified"}</small>
              </div>
            )) : <div className="panel-foot">No opportunity summaries in the latest heartbeat.</div>}
          </div>
          <div className="panel-foot">Binance Spot Testnet: {status.binance_testnet?.status || "unknown"} · Halted: {status.binance_testnet?.halted !== false ? "yes" : "no"} · Orders enabled: {status.binance_testnet?.orders_enabled === true && status.orders_enabled === true ? "yes" : "no"}. Live trading is not supported by this bridge.</div>
        </>
      )}
      <div className="phone-cloud-refresh">Last dashboard check: {checkedAt ? new Date(checkedAt).toLocaleTimeString() : "—"}</div>
    </section>
  );
}
