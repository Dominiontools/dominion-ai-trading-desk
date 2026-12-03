"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Activity, ArrowDownRight, ArrowUpRight, Bot, CircleDollarSign, Gauge, LockKeyhole, Radar, Settings, ShieldCheck, Wallet, Waves } from "lucide-react";
import { cloudApiUrl } from "./cloud-api";
interface TradingEngineBridge {
  start(): Promise<{ accepted: boolean }>;
  stop(): Promise<{ stopped: boolean }>;
  status(): Promise<{ running: boolean; error?: string }>;
  saveBinanceTestnetCredentials(options: { apiKey: string; apiSecret: string }): Promise<{ saved: boolean; storage: string }>;
  binanceTestnetCredentialStatus(): Promise<{ saved: boolean; storage: string }>;
  getBinanceTestnetAccount(): Promise<{ connected: boolean; environment?: string; can_trade?: boolean; can_withdraw?: boolean; account_type?: string; balances?: { asset: string; free: string; locked: string }[]; error?: string; exchange_code?: number | null }>;
  clearBinanceTestnetCredentials(): Promise<{ cleared: boolean }>;
  binanceTestnetOrdersEnabled(): Promise<{ enabled: boolean }>;
  setBinanceTestnetOrdersEnabled(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
  requestBinanceEmergencyClose(options: { symbol: string; orderListId: string }): Promise<{ status?: string; halted?: boolean; orders_enabled?: boolean; environment?: string; detail?: string }>;
  savePhoneBridgeConfig(options: { endpoint: string; secret: string }): Promise<{ saved: boolean; storage: string }>;
  phoneBridgeConfigStatus(): Promise<{ configured: boolean; endpoint: string }>;
  clearPhoneBridgeConfig(): Promise<{ cleared: boolean }>;
}
const TradingEngine = registerPlugin<TradingEngineBridge>("TradingEngine");


const agents = [
  ["SCANNER", "Market discovery", "Watching configured symbols", Radar],
  ["RISK", "Pre-trade protection", "Awaiting candidate setup", ShieldCheck],
  ["SNIPER", "Order execution", "Simulation adapter only", Activity],
  ["WHALE", "Large participant flow", "Data connection pending", Waves],
  ["RUG", "Market integrity", "Checks available when data connects", LockKeyhole],
  ["EXIT", "Position management", "Stops and targets engine staged", ArrowDownRight],
  ["HYPE", "News & sentiment", "Sentiment feed pending", Gauge],
  ["DESK MANAGER", "Agent coordination", "Supervising demo environment", Bot]
] as const;

const watch = [
  { symbol: "BTCUSDT", name: "Bitcoin / Tether", price: "Not connected", change: "—", group: "Crypto", tone: "up" },
  { symbol: "ETHUSDT", name: "Ethereum / Tether", price: "Not connected", change: "—", group: "Crypto", tone: "down" },
  { symbol: "PAXGUSDT", name: "PAX Gold / Tether", price: "Not connected", change: "—", group: "Crypto", tone: "up" }
];

export default function App() {
  const [activeView, setActiveView] = useState<"overview" | "settings">("overview");
  const filtered = useMemo(() => watch.filter(x => x.group === "Crypto"), []);
  const jumpTo = (id: string) => { setActiveView("overview"); window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 80); };

  return <><main className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">D</div><div><b>DOMINION</b><span>AI TRADING DESK</span></div></div>
      <div className="side-label">WORKSPACE</div>
      <button type="button" className={"nav " + (activeView === "overview" ? "active" : "")} onClick={() => setActiveView("overview")}><Gauge size={17}/> Overview</button>
      <button type="button" className="nav" onClick={() => jumpTo("crypto-monitor")}><Radar size={17}/> Market scanner</button>
      <button type="button" className="nav" onClick={() => jumpTo("agent-control")}><Bot size={17}/> Agent control</button>
      <button type="button" className="nav" onClick={() => jumpTo("positions")}><Wallet size={17}/> Positions</button>
      <button type="button" className="nav" onClick={() => jumpTo("activity-log")}><Activity size={17}/> Activity log</button>
      <div className="side-label settings-nav-label">CONFIGURATION</div>
      <button type="button" className={"nav " + (activeView === "settings" ? "active" : "")} onClick={() => setActiveView("settings")}><Settings size={17}/> Settings</button>
      <div className="side-bottom"><div className="connection-dot"/> Local dashboard<br/><small>Broker connection not configured</small></div>
    </aside>

    {activeView === "settings" ? <section className="content settings-page">
      <header className="topbar">
        <div><div className="eyebrow">CONTROL CENTER / SETTINGS</div><h1>Trading settings</h1></div>
        <span className="muted">Crypto-only configuration</span>
        <button type="button" className="view-switcher" onClick={() => setActiveView("overview")}><Gauge size={15}/> Overview</button>
      </header>
      <div className="notice"><ShieldCheck size={18}/><div><b>Crypto trading environment</b><span>Cross-exchange market scanning, paper simulation and Binance Spot Testnet are the active scope. Forex and cTrader are postponed and remain preserved separately.</span></div></div>
      <CryptoMonitorPanel settingsOnly />
      <footer>DOMINION AI TRADING DESK <span>SETTINGS · DEMO / TESTNET ONLY</span></footer>
    </section> : <section className="content">
      <header className="topbar">
        <div><div className="eyebrow">CONTROL CENTER / OVERVIEW</div><h1>Trading command center</h1></div>
        <div className="top-actions">
          <div className="execution-mode" role="group" aria-label="Trading account mode">
            <span className="execution-mode-label">ACCOUNT MODE</span>
            <span className="execution-mode-option is-active" aria-current="true">DEMO / TESTNET</span>
            <button className="execution-mode-option is-locked" type="button" disabled title="Live trading is locked until demo verification, separate live authorization, security review and your explicit approval.">
              LIVE <LockKeyhole size={12}/>
            </button>
          </div>
          <span className="muted">Crypto gap desk · Paper / Binance Spot Testnet</span>
          <button type="button" className="view-switcher" onClick={() => setActiveView("settings")}><Settings size={15}/> Settings</button>
        </div>
      </header>

      <div className="notice"><LockKeyhole size={18}/><div><b>Protected crypto development environment</b><span>Crypto is the active trading scope. Public exchange data, paper simulation and Binance Spot Testnet are kept separate; live-money trading remains locked.</span></div></div>

      <div className="metric-grid">
        <Metric icon={<CircleDollarSign/>} label="Starting capital" value="$20.00" note="Planned balance · not an account connection"/>
        <Metric icon={<Activity/>} label="Open positions" value="—" note="Broker account not connected"/>
        <Metric icon={<ShieldCheck/>} label="Risk policy" value="0.5% / 2%" note="Per trade / daily stop" positive/>
        <Metric icon={<Gauge/>} label="Today's P/L" value="—" note="No account connection"/>
      </div>

      <div className="section-head"><div><div className="eyebrow">CRYPTO MARKET MONITOR</div><h2>Crypto watchlist</h2></div><span className="muted">Spot USDT markets</span></div>
      <div className="panel watch-panel">
        <div className="table-head"><span>INSTRUMENT</span><span>LAST PRICE</span><span>24H CHANGE</span><span>FEED STATUS</span></div>
        {filtered.map(item => <div className="watch-row" key={item.symbol}><div className="instrument"><b>{item.symbol}</b><small>{item.name}</small></div><b className="price">{item.price}</b><span className={item.tone === "up" ? "positive" : "negative"}>{item.tone === "up" ? <ArrowUpRight size={14}/> : <ArrowDownRight size={14}/>} {item.change}</span><span className="feed-pending">Awaiting data</span></div>)}
        <div className="panel-foot">No fabricated prices. Crypto prices are shown only when the public exchange feed supplies a valid snapshot.</div>
      </div>

      <div id="crypto-monitor"><CryptoMonitorPanel /></div>

      <div id="agent-control" className="section-head agent-heading"><div><div className="eyebrow">AUTONOMOUS WORKFORCE</div><h2>Eight-agent components</h2></div><span className="muted">Actual readiness is reported in the runtime panel above</span></div>
      <div className="agent-grid">{agents.map(([name, role, status, Icon], i) => <div className="agent-card" key={name}><div className="agent-top"><div className="agent-icon"><Icon size={18}/></div><span className="agent-state">COMPONENT</span></div><b>{name}</b><small>{role}</small><p>{status}</p></div>)}</div>
      <footer>DOMINION AI TRADING DESK <span>FOUNDATION BUILD · DEMO ONLY · v0.1.0</span></footer>
    </section>}
  </main></>;
}

function GapPaperInventorySetup({ seeded, onSeeded }: { seeded: boolean; onSeeded: () => void }) {
  const [symbol, setSymbol] = useState("BTCUSDT");
  const [markPrice, setMarkPrice] = useState("");
  const [binanceUsdt, setBinanceUsdt] = useState("");
  const [binanceBase, setBinanceBase] = useState("");
  const [bitgetUsdt, setBitgetUsdt] = useState("");
  const [bitgetBase, setBitgetBase] = useState("");
  const [htxUsdt, setHtxUsdt] = useState("");
  const [htxBase, setHtxBase] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const submit = async () => {
    const pair = symbol.trim().toUpperCase().replace(/[\\/-]/g, "");
    const price = Number(markPrice);
    const values = [binanceUsdt, binanceBase, bitgetUsdt, bitgetBase, htxUsdt, htxBase].map(Number);
    if (!/^[A-Z0-9]{5,20}$/.test(pair) || !Number.isFinite(price) || price <= 0
      || values.some(value => !Number.isFinite(value) || value < 0)
      || values.every(value => value === 0)) {
      setMessage("Enter a valid pair, current mark price and non-negative virtual balances.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("http://localhost:8766/api/crypto/gap-paper/seed", {
        method: "POST",
        cache: "no-store",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          balances: {
            Binance: { quote_asset: "USDT", quote_balance: Number(binanceUsdt), base_balances: { [pair]: Number(binanceBase) } },
            Bitget: { quote_asset: "USDT", quote_balance: Number(bitgetUsdt), base_balances: { [pair]: Number(bitgetBase) } },
            HTX: { quote_asset: "USDT", quote_balance: Number(htxUsdt), base_balances: { [pair]: Number(htxBase) } }
          },
          mark_prices: { [pair]: price }
        })
      });
      const result = await response.json() as { event?: string; reason?: string; error?: string; starting_equity?: number };
      if (!response.ok || result.event !== "GAP_PAPER_SEEDED") {
        throw new Error(result.reason || result.error || "Inventory setup was rejected.");
      }
      setMessage("Virtual inventory saved. Starting equity: $" + Number(result.starting_equity).toFixed(2) + ". No exchange orders were sent.");
      onSeeded();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save virtual inventory. Start the phone paper engine and try again.");
    } finally {
      setBusy(false);
    }
  };
  return <div className="agent-runtime-list paper-book-panel">
    <div className="decision-list-head"><b>INITIAL VIRTUAL INVENTORY SETUP</b><span>{seeded ? "LOCKED · ALREADY SEEDED" : "ONE-TIME PAPER SETUP"}</span></div>
    {seeded
      ? <div className="panel-foot">Virtual balances have already been seeded and are restored from the local paper journal. This initial setup cannot overwrite existing inventory.</div>
      : <>
        <div className="panel-foot">Enter virtual balances for Binance, Bitget and HTX. These are fictional paper balances, not exchange account balances. Use zero where you want no starting inventory. No real account is accessed.</div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(145px,1fr))",gap:12,marginTop:12}}>
          <label className="field-label">Trading pair<input value={symbol} onChange={event=>setSymbol(event.target.value)} placeholder="BTCUSDT" autoComplete="off" /></label>
          <label className="field-label">Current mark price (USDT)<input type="number" min="0" step="any" value={markPrice} onChange={event=>setMarkPrice(event.target.value)} placeholder="e.g. 90000" /></label>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:12,marginTop:12}}>
          <div><b>Binance virtual wallet</b><label className="field-label">USDT balance<input type="number" min="0" step="any" value={binanceUsdt} onChange={event=>setBinanceUsdt(event.target.value)} placeholder="0" /></label><label className="field-label">Base asset quantity<input type="number" min="0" step="any" value={binanceBase} onChange={event=>setBinanceBase(event.target.value)} placeholder="0" /></label></div>
          <div><b>Bitget virtual wallet</b><label className="field-label">USDT balance<input type="number" min="0" step="any" value={bitgetUsdt} onChange={event=>setBitgetUsdt(event.target.value)} placeholder="0" /></label><label className="field-label">Base asset quantity<input type="number" min="0" step="any" value={bitgetBase} onChange={event=>setBitgetBase(event.target.value)} placeholder="0" /></label></div>
          <div><b>HTX virtual wallet</b><label className="field-label">USDT balance<input type="number" min="0" step="any" value={htxUsdt} onChange={event=>setHtxUsdt(event.target.value)} placeholder="0" /></label><label className="field-label">Base asset quantity<input type="number" min="0" step="any" value={htxBase} onChange={event=>setHtxBase(event.target.value)} placeholder="0" /></label></div>
        </div>
        <button className="engine-start" type="button" disabled={busy || seeded} onClick={() => void submit()}>{busy ? "Saving virtual inventory…" : "Save virtual inventory"}</button>
      </>}
    {message && <div className="panel-foot" role="status">{message}</div>}
  </div>;
}

function Metric({ icon, label, value, note, positive = false }: { icon: ReactNode; label: string; value: string; note: string; positive?: boolean }) {
  return <div className="metric"><div className="metric-icon">{icon}</div><span>{label}</span><strong className={positive ? "positive" : ""}>{value}</strong><small>{note}</small></div>;
}


function CryptoMonitorPanel({ settingsOnly = false }: { settingsOnly?: boolean }) {
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [decisions, setDecisions] = useState<Record<string, unknown>[]>([]);
  const [latestQuotes, setLatestQuotes] = useState<Record<string, unknown>[]>([]);
  const [connection, setConnection] = useState<"checking" | "connected" | "offline">("checking");
  const [lastUpdated, setLastUpdated] = useState("");
  const [testnetApiKey, setTestnetApiKey] = useState("");
  const [testnetApiSecret, setTestnetApiSecret] = useState("");
  const [phoneBridgeEndpoint, setPhoneBridgeEndpoint] = useState(() => {
    try { return cloudApiUrl("/api/crypto/phone/status"); } catch { return ""; }
  });
  const [phoneBridgeSecret, setPhoneBridgeSecret] = useState("");
  const [phoneBridgeConfigured, setPhoneBridgeConfigured] = useState(false);
  const [secureStorageLoading, setSecureStorageLoading] = useState(true);
  const [phoneBridgeMessage, setPhoneBridgeMessage] = useState("Checking saved secure settings on this phone…");
  const [phoneBridgeBusy, setPhoneBridgeBusy] = useState(false);
  const [credentialSaved, setCredentialSaved] = useState(false);
  const [credentialMessage, setCredentialMessage] = useState("Credentials not saved");
  const [credentialBusy, setCredentialBusy] = useState(false);
  const [testnetAccount, setTestnetAccount] = useState<{ connected: boolean; environment?: string; can_trade?: boolean; can_withdraw?: boolean; account_type?: string; balances?: { asset: string; free: string; locked: string }[]; error?: string; exchange_code?: number | null } | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [testnetAutomationEnabled, setTestnetAutomationEnabled] = useState(false);
  const [testnetAutomationBusy, setTestnetAutomationBusy] = useState(false);
  const [testnetAutomationMessage, setTestnetAutomationMessage] = useState("Automated Testnet orders are OFF.");
  const [emergencyCloseBusy, setEmergencyCloseBusy] = useState(false);
  const [emergencyCloseMessage, setEmergencyCloseMessage] = useState("");
  const [engineError, setEngineError] = useState("");
  const [engineControl, setEngineControl] = useState<"web" | "stopped" | "starting" | "running" | "error">(
    Capacitor.isNativePlatform() ? "stopped" : "web"
  );
  const isNativeApp = Capacitor.isNativePlatform();

  useEffect(() => {
    if (!isNativeApp) {
      setSecureStorageLoading(false);
      return;
    }
    let active = true;
    // Restore each secure preference independently. A failure in one Android
    // Keystore lookup must not make the other saved credentials appear lost.
    void Promise.allSettled([
      TradingEngine.binanceTestnetCredentialStatus(),
      TradingEngine.binanceTestnetOrdersEnabled(),
      TradingEngine.phoneBridgeConfigStatus()
    ]).then(([binanceResult, automationResult, bridgeResult]) => {
      if (!active) return;
      if (binanceResult.status === "fulfilled") {
        const binance = binanceResult.value;
        setCredentialSaved(binance.saved);
        setCredentialMessage(binance.saved ? "Saved securely on this phone. Re-entering the key is not required." : "No Binance Testnet key is saved on this phone.");
      } else {
        setCredentialMessage("Could not read Binance secure-storage status. Your saved key has not been cleared.");
      }
      if (automationResult.status === "fulfilled") {
        const automation = automationResult.value;
        setTestnetAutomationEnabled(automation.enabled);
        setTestnetAutomationMessage(automation.enabled ? "Testnet automation is enabled. The engine must be running to act on new signals." : "Automated Testnet orders are OFF.");
      }
      if (bridgeResult.status === "fulfilled") {
        const bridge = bridgeResult.value;
        setPhoneBridgeEndpoint(current => bridge.endpoint || current);
        setPhoneBridgeConfigured(bridge.configured);
        setPhoneBridgeMessage(bridge.configured ? "Saved securely on this phone. The secret stays in Android Keystore; you do not need to enter it again." : "Phone-to-cloud status bridge is not configured.");
      } else {
        setPhoneBridgeMessage("Could not read bridge secure-storage status. The saved secret has not been cleared.");
      }
    }).finally(() => {
      if (active) setSecureStorageLoading(false);
    });
    return () => { active = false; };
  }, [isNativeApp]);

  const saveTestnetCredentials = useCallback(async () => {
    if (!isNativeApp || !testnetApiKey.trim() || !testnetApiSecret.trim()) return;
    setCredentialBusy(true);
    setCredentialMessage("Encrypting credentials on this phone…");
    try {
      const result = await TradingEngine.saveBinanceTestnetCredentials({
        apiKey: testnetApiKey.trim(),
        apiSecret: testnetApiSecret.trim()
      });
      setCredentialSaved(result.saved);
      setTestnetApiKey("");
      setTestnetApiSecret("");
      setCredentialMessage("Saved in Android Keystore encrypted storage. Secret cleared from the form.");
    } catch {
      setCredentialMessage("Could not save credentials. Check the Testnet key and try again.");
    } finally {
      setCredentialBusy(false);
    }
  }, [isNativeApp, testnetApiKey, testnetApiSecret]);

  const savePhoneBridge = useCallback(async () => {
    if (!isNativeApp || !phoneBridgeEndpoint.trim() || !phoneBridgeSecret.trim()) return;
    setPhoneBridgeBusy(true);
    setPhoneBridgeMessage("Encrypting the separate bridge secret on this phone…");
    try {
      const result = await TradingEngine.savePhoneBridgeConfig({
        endpoint: phoneBridgeEndpoint.trim(), secret: phoneBridgeSecret.trim()
      });
      setPhoneBridgeConfigured(result.saved);
      setPhoneBridgeSecret("");
      setPhoneBridgeMessage("Saved in a separate Android Keystore key. Stop and restart the phone engine to activate the heartbeat.");
    } catch {
      setPhoneBridgeMessage("Could not save bridge settings. Use the exact HTTPS endpoint and a 32–512 character secret.");
    } finally {
      setPhoneBridgeBusy(false);
    }
  }, [isNativeApp, phoneBridgeEndpoint, phoneBridgeSecret]);

  const clearPhoneBridge = useCallback(async () => {
    if (!isNativeApp) return;
    setPhoneBridgeBusy(true);
    try {
      await TradingEngine.clearPhoneBridgeConfig();
      setPhoneBridgeConfigured(false);
      setPhoneBridgeSecret("");
      setPhoneBridgeMessage("Phone bridge endpoint and its separate encryption key were cleared.");
    } catch {
      setPhoneBridgeMessage("Could not clear phone bridge settings.");
    } finally {
      setPhoneBridgeBusy(false);
    }
  }, [isNativeApp]);

  const checkTestnetAccount = useCallback(async () => {
    if (!isNativeApp || !credentialSaved) return;
    setAccountBusy(true);
    setTestnetAccount(null);
    try {
      const result = await TradingEngine.getBinanceTestnetAccount();
      setTestnetAccount(result);
      setCredentialMessage(result.connected
        ? "Connected to Binance Spot Testnet (read-only account check)."
        : `Testnet account check failed: ${result.error || "UNKNOWN_ERROR"}${result.exchange_code ? ` (exchange code ${result.exchange_code})` : ""}. Check the Testnet key, permissions and network.`);
    } catch {
      setTestnetAccount({ connected: false, error: "ACCOUNT_CHECK_FAILED" });
      setCredentialMessage("Could not check the Testnet account.");
    } finally {
      setAccountBusy(false);
    }
  }, [isNativeApp, credentialSaved]);

  const clearTestnetCredentials = useCallback(async () => {
    if (!isNativeApp) return;
    setCredentialBusy(true);
    try {
      await TradingEngine.clearBinanceTestnetCredentials();
      setCredentialSaved(false);
      setTestnetAutomationEnabled(false);
      setTestnetAutomationMessage("Automated Testnet orders are OFF.");
      setTestnetAccount(null);
      setTestnetApiKey("");
      setTestnetApiSecret("");
      setCredentialMessage("Stored credentials and their encryption key were cleared.");
    } catch {
      setCredentialMessage("Could not clear the stored credentials.");
    } finally {
      setCredentialBusy(false);
    }
  }, [isNativeApp]);

  const startPhoneEngine = useCallback(async () => {
    if (!isNativeApp) return;
    setEngineControl("starting");
    try {
      await TradingEngine.start();
    } catch (error) {
      setEngineError(error instanceof Error ? error.message : String(error));
      setEngineControl("error");
    }
  }, [isNativeApp]);

  const stopPhoneEngine = useCallback(async () => {
    if (!isNativeApp) return;
    try {
      await TradingEngine.stop();
      setEngineControl("stopped");
    } catch {
      setEngineControl("error");
    }
  }, [isNativeApp]);

  const setTestnetAutomation = useCallback(async (enabled: boolean) => {
    if (!isNativeApp || testnetAutomationBusy || (enabled && !credentialSaved)) return;
    if (enabled) {
      setTestnetAutomationBusy(true);
      setTestnetAutomationMessage("Checking Binance Spot Testnet key permissions…");
      try {
        const account = await TradingEngine.getBinanceTestnetAccount();
        setTestnetAccount(account);
        if (!account.connected || account.can_trade !== true || account.can_withdraw !== false) {
          setTestnetAutomationMessage(
            !account.connected
              ? "Automation blocked: verify the Binance Spot Testnet account first."
              : account.can_withdraw !== false
                ? "Automation blocked: disable withdrawal permission on the Binance Testnet API key."
                : "Automation blocked: the Testnet key must have Spot trading permission."
          );
          setTestnetAutomationBusy(false);
          return;
        }
      } catch {
        setTestnetAutomationMessage("Automation blocked: the Binance Testnet permissions could not be verified.");
        setTestnetAutomationBusy(false);
        return;
      }
      if (!window.confirm("Enable automated BUY orders on Binance Spot TESTNET only? This can submit simulated orders when a valid signal passes all risk checks. Live trading is not enabled.")) {
        setTestnetAutomationBusy(false);
        setTestnetAutomationMessage("Automated Testnet orders remain OFF.");
        return;
      }
    }
    setTestnetAutomationBusy(true);
    setTestnetAutomationMessage(enabled ? "Enabling Testnet automation…" : "Disabling Testnet automation…");
    try {
      const result = await TradingEngine.setBinanceTestnetOrdersEnabled({ enabled });
      setTestnetAutomationEnabled(result.enabled);
      if (engineControl === "running") {
        await TradingEngine.stop();
        setEngineControl("stopped");
        await TradingEngine.start();
        setEngineControl("starting");
      }
      setTestnetAutomationMessage(result.enabled
        ? (engineControl === "running"
            ? "Enabled for Binance Spot Testnet. Restarting the local engine to apply."
            : "Enabled for Binance Spot Testnet. Start the local engine to apply.")
        : (engineControl === "running"
            ? "Disabled. Restarting the local engine; exchange-hosted protective orders remain at Binance."
            : "Disabled. Exchange-hosted protective orders remain at Binance."));
    } catch {
      setTestnetAutomationMessage("Could not change Testnet automation. Check the saved credentials and restart the phone engine.");
    } finally {
      setTestnetAutomationBusy(false);
    }
  }, [isNativeApp, testnetAutomationBusy, credentialSaved, engineControl]);

  const refresh = useCallback(async () => {
    if (isNativeApp) {
      try {
        const nativeStatus = await TradingEngine.status();
        setEngineError(nativeStatus.error || "");
        setEngineControl(nativeStatus.running ? "running" : nativeStatus.error ? "error" : "stopped");
      } catch {
        setEngineControl("error");
      }
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 2500);
    try {
      const [statusResponse, decisionsResponse] = await Promise.all([
        fetch("http://localhost:8766/api/crypto/status", { cache: "no-store", signal: controller.signal, credentials: "omit" }),
        fetch("http://localhost:8766/api/crypto/decisions?limit=20", { cache: "no-store", signal: controller.signal, credentials: "omit" })
      ]);
      if (!statusResponse.ok || !decisionsResponse.ok) throw new Error("Local API unavailable");
      const statusData = await statusResponse.json() as Record<string, unknown>;
      const decisionData = await decisionsResponse.json() as { items?: unknown };
      setStatus(statusData);
      const items = Array.isArray(decisionData.items) ? decisionData.items.filter((item): item is Record<string, unknown> => !!item && typeof item === "object") : [];
      setDecisions(items);
      const quoteRows: Record<string, unknown>[] = [];
      const seenQuotes = new Set<string>();
      for (const record of items) {
        const recordQuotes = Array.isArray(record.quotes_preview)
          ? record.quotes_preview
          : Array.isArray(record.quotes) ? record.quotes : [];
        for (const quote of recordQuotes) {
          if (!quote || typeof quote !== "object") continue;
          const row = quote as Record<string, unknown>;
          const quoteSymbol = String(row.symbol || record.symbol);
          const key = quoteSymbol + ":" + String(row.exchange);
          if (seenQuotes.has(key)) continue;
          seenQuotes.add(key);
          quoteRows.push({ ...row, symbol: quoteSymbol });
        }
      }
      setLatestQuotes(quoteRows);
      setConnection("connected");
      setLastUpdated(new Date().toLocaleTimeString());
    } catch {
      setConnection("offline");
      setStatus(null);
      setDecisions([]);
      setLatestQuotes([]);
    } finally {
      window.clearTimeout(timeout);
    }
  }, [isNativeApp]);

  const requestEmergencyClose = useCallback(async (symbol: string, orderListId: string) => {
    if (!isNativeApp || emergencyCloseBusy || !symbol || !orderListId) return;
    setEmergencyCloseBusy(true);
    setEmergencyCloseMessage("Waiting for native confirmation…");
    try {
      const result = await TradingEngine.requestBinanceEmergencyClose({ symbol, orderListId });
      setEmergencyCloseMessage(
        result.status === "EMERGENCY_FLAT_CONFIRMED"
          ? "Binance Testnet confirms the position is flat. Trading remains halted for review."
          : "Emergency close result: " + String(result.status || "UNKNOWN") + ". Trading remains halted; reconcile before any further action."
      );
      await refresh();
    } catch {
      setEmergencyCloseMessage("Not approved or blocked. No automatic retry will be made.");
      await refresh();
    } finally {
      setEmergencyCloseBusy(false);
    }
  }, [isNativeApp, emergencyCloseBusy, refresh]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const engine = typeof status?.engine === "string" ? status.engine : typeof status?.status === "string" ? status.status : "Status unavailable";
  const paperTrading = status?.paper_trading && typeof status.paper_trading === "object"
    ? status.paper_trading as Record<string, unknown>
    : null;
  const paperPosition = paperTrading?.open_position && typeof paperTrading.open_position === "object"
    ? paperTrading.open_position as Record<string, unknown>
    : null;
  const gapPaperTrading = status?.gap_paper_trading && typeof status.gap_paper_trading === "object"
    ? status.gap_paper_trading as Record<string, unknown>
    : null;
  const gapPaperTrades = Array.isArray(gapPaperTrading?.recent_trades)
    ? (gapPaperTrading.recent_trades as Record<string, unknown>[]).slice(-5).reverse()
    : [];
  const strategyEngine = status?.strategy_engine && typeof status.strategy_engine === "object"
    ? status.strategy_engine as Record<string, unknown>
    : null;
  const arbitrageScanner = status?.arbitrage_scanner && typeof status.arbitrage_scanner === "object"
    ? status.arbitrage_scanner as Record<string, unknown>
    : null;
  const arbitrageUniverse = status?.arbitrage_universe && typeof status.arbitrage_universe === "object"
    ? status.arbitrage_universe as Record<string, unknown>
    : null;
  const scannerOpportunities = Array.isArray(arbitrageScanner?.opportunities)
    ? arbitrageScanner.opportunities.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];
  const scannerGrossGaps = Array.isArray(arbitrageScanner?.gross_price_gaps)
    ? arbitrageScanner.gross_price_gaps.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];
  const feeVerifiedExchanges = Array.isArray(arbitrageScanner?.fee_verified_exchanges)
    ? arbitrageScanner.fee_verified_exchanges.map(String)
    : [];
  const missingFeeExchanges = Array.isArray(arbitrageScanner?.missing_fee_exchanges)
    ? arbitrageScanner.missing_fee_exchanges.map(String)
    : [];
  const paperTrades = Array.isArray(paperTrading?.recent_trades)
    ? (paperTrading.recent_trades as Record<string, unknown>[]).slice(-5).reverse()
    : [];
  const agentStates = status?.agents && typeof status.agents === "object"
    ? status.agents as Record<string, { status?: unknown; detail?: unknown }>
    : {};
  const candidateQueue = Array.isArray(status?.candidate_queue)
    ? status.candidate_queue.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];
  const agentCoordination = status?.agent_coordination && typeof status.agent_coordination === "object"
    ? status.agent_coordination as Record<string, unknown>
    : null;
  const readiness = status?.integration_readiness && typeof status.integration_readiness === "object"
    ? status.integration_readiness as { overall_status?: unknown; verified_tasks?: unknown; total_tasks?: unknown; tasks?: unknown }
    : null;
  const readinessTasks = Array.isArray(readiness?.tasks)
    ? readiness.tasks.filter((task): task is Record<string, unknown> => !!task && typeof task === "object")
    : [];
  const binanceRiskContext = status?.binance_testnet_risk_context && typeof status.binance_testnet_risk_context === "object"
    ? status.binance_testnet_risk_context as Record<string, unknown>
    : null;
  const binanceRecovery = status?.binance_testnet_recovery && typeof status.binance_testnet_recovery === "object"
    ? status.binance_testnet_recovery as Record<string, unknown>
    : null;
  const binanceExecution = status?.binance_testnet_execution && typeof status.binance_testnet_execution === "object"
    ? status.binance_testnet_execution as Record<string, unknown>
    : null;
  const binanceMonitor = status?.binance_testnet_monitor && typeof status.binance_testnet_monitor === "object"
    ? status.binance_testnet_monitor as Record<string, unknown>
    : null;
  const emergencyCandidates = Array.isArray(binanceMonitor?.emergency_candidates)
    ? binanceMonitor.emergency_candidates.filter((item): item is Record<string, unknown> =>
        !!item && typeof item === "object" &&
        typeof item.symbol === "string" && typeof item.order_list_id === "string")
    : [];
  return <section className="crypto-monitor">
    {!settingsOnly && <div className="section-head"><div><div className="eyebrow">CRYPTO / CROSS-EXCHANGE</div><h2>Paper arbitrage monitor</h2></div><span className={"monitor-state " + connection}><i/> {connection === "connected" ? "LOCAL API CONNECTED" : connection === "checking" ? "CHECKING LOCAL API" : "LOCAL API OFFLINE"}</span></div>}
    <div className="engine-controls">
      <div className="engine-controls-copy"><b>On-device crypto engine</b><span>{isNativeApp ? "Runs inside this app as an Android foreground service. Start it here after configuring Binance Spot Testnet." : "Install the Android app to control the on-device service."}</span></div>
      <div className="engine-control-actions">
        <button className="engine-start" onClick={() => void startPhoneEngine()} disabled={!isNativeApp || engineControl === "starting" || engineControl === "running"}>Start phone engine</button>
        <button className="engine-stop" onClick={() => void stopPhoneEngine()} disabled={!isNativeApp || engineControl === "stopped" || engineControl === "web"}>Stop</button>
      </div>
      <small className={"engine-control-state " + engineControl}>Phone service: {engineControl === "web" ? "Android app required" : engineControl}</small>
      {engineError && <small className="engine-control-state error" role="status">Engine diagnostic: {engineError}</small>}
    </div>
    {settingsOnly && <div className="agent-runtime-list credential-panel">
      <div className="decision-list-head"><b>BINANCE SPOT TESTNET CREDENTIALS</b><span>{secureStorageLoading ? "CHECKING SAVED KEY" : credentialSaved ? "ENCRYPTED ON DEVICE" : "NOT SAVED"}</span></div>
      <div className="panel-foot">Enter Testnet-only API credentials. They are encrypted by Android Keystore and are not sent to a server. Automated demo orders require Spot trading permission on the Testnet key; keep withdrawals disabled and never use production keys.</div>
      <input aria-label="Binance Testnet API key" type="password" autoComplete="off" placeholder={isNativeApp ? "Binance Spot Testnet API key" : "Available in the Android app"} value={testnetApiKey} onChange={event => setTestnetApiKey(event.target.value)} disabled={!isNativeApp || credentialBusy} />
      <input aria-label="Binance Testnet API secret" type="password" autoComplete="off" placeholder="Binance Spot Testnet API secret" value={testnetApiSecret} onChange={event => setTestnetApiSecret(event.target.value)} disabled={!isNativeApp || credentialBusy} />
      <div className="engine-control-actions">
        <button className="engine-start" onClick={() => void saveTestnetCredentials()} disabled={!isNativeApp || credentialBusy || !testnetApiKey.trim() || !testnetApiSecret.trim()}>Save encrypted credentials</button>
        <button className="engine-start" onClick={() => void checkTestnetAccount()} disabled={!isNativeApp || secureStorageLoading || !credentialSaved || accountBusy || credentialBusy}>{accountBusy ? "Checking account…" : "Check Testnet account"}</button>
        <button className="engine-stop" onClick={() => void clearTestnetCredentials()} disabled={!isNativeApp || credentialBusy || !credentialSaved}>Clear credentials</button>
      </div>
      <small className="engine-control-state">{isNativeApp ? (secureStorageLoading ? "Restoring saved Binance key status from Android Keystore…" : credentialMessage) : "Install the Android app to use device-secure credential storage."}</small>
      <div className="decision-list">
        <div className="decision-list-head"><b>BINANCE TESTNET AUTOMATION</b><span>{testnetAutomationEnabled ? "ENABLED" : "OFF BY DEFAULT"}</span></div>
        <div className="panel-foot">Binance Spot Testnet order entry is currently unavailable: the existing order router uses a directional 15m/4h-style candle strategy, not your requested 52-market Binance/Bitget/HTX price-gap strategy. The scanner remains paper-only. Enabling this switch cannot send orders until the correct gap-based executor is implemented and verified.</div>
        <div className="engine-control-actions">
          <button className="engine-start" disabled title="The requested cross-exchange gap executor is not connected">Gap executor not connected</button>
          <button className="engine-stop" onClick={() => void setTestnetAutomation(false)} disabled={!isNativeApp || testnetAutomationBusy || !testnetAutomationEnabled}>Disable automation</button>
        </div>
        <small className="engine-control-state">{isNativeApp ? testnetAutomationMessage : "Available only in the Android app. Default is OFF."}</small>
      </div>
      {testnetAccount && <div className="decision-list">
        <div className="decision-list-head"><b>BINANCE SPOT TESTNET ACCOUNT</b><span>{testnetAccount.connected ? "CONNECTED · READ ONLY" : "NOT CONNECTED"}</span></div>
        {testnetAccount.connected ? <>
          <div className="crypto-summary">
            <div><small>ENVIRONMENT</small><b>{testnetAccount.environment || "—"}</b></div>
            <div><small>ACCOUNT TYPE</small><b>{testnetAccount.account_type || "—"}</b></div>
            <div><small>TRADING PERMISSION</small><b>{testnetAccount.can_trade ? "Enabled" : "Disabled"}</b></div>
            <div><small>WITHDRAWAL PERMISSION</small><b>{testnetAccount.can_withdraw ? "Enabled" : "Disabled"}</b></div>
          </div>
          {(testnetAccount.balances || []).length === 0 ? <div className="decision-empty"><div><b>No non-zero balances returned</b><span>The Testnet account responded, but no asset balance is currently available.</span></div></div> :
            (testnetAccount.balances || []).map(balance => <div className="decision-row" key={balance.asset}><b>{balance.asset}</b><span>Free {balance.free}</span><span>Locked {balance.locked}</span></div>)}
        </> : <div className="decision-empty"><div><b>Account check failed</b><span>{testnetAccount.error || "The exchange did not confirm the account."}{testnetAccount.exchange_code ? " (Exchange code " + testnetAccount.exchange_code + ")" : ""}</span></div></div>}
      </div>}
    </div>}
      <div className="decision-list">
        <div className="decision-list-head"><b>PHONE-TO-CLOUD STATUS BRIDGE</b><span>{secureStorageLoading ? "CHECKING SAVED BRIDGE" : phoneBridgeConfigured ? "SECRET ENCRYPTED" : "NOT CONFIGURED"}</span></div>
        <div className="panel-foot">Optional telemetry only. The phone sends an allowlisted status snapshot every 30 seconds over HTTPS. The bridge secret is stored under a separate Android Keystore key; it is never sent back to this screen. This does not enable cloud trading or send trading commands.</div>
        <input aria-label="Cloudflare phone bridge HTTPS endpoint" type="url" autoComplete="off" placeholder="https://your-domain.example/api/crypto/phone/status" value={phoneBridgeEndpoint} onChange={event => setPhoneBridgeEndpoint(event.target.value)} disabled={!isNativeApp || phoneBridgeBusy} />
        <input aria-label="Phone bridge shared secret" type="password" autoComplete="new-password" placeholder="Separate 32–512 character bridge secret" value={phoneBridgeSecret} onChange={event => setPhoneBridgeSecret(event.target.value)} disabled={!isNativeApp || phoneBridgeBusy} />
        <div className="engine-control-actions">
          <button className="engine-start" onClick={() => void savePhoneBridge()} disabled={!isNativeApp || phoneBridgeBusy || !phoneBridgeEndpoint.trim() || !phoneBridgeSecret.trim()}>{phoneBridgeBusy ? "Saving…" : "Save encrypted bridge settings"}</button>
          <button className="engine-stop" onClick={() => void clearPhoneBridge()} disabled={!isNativeApp || secureStorageLoading || phoneBridgeBusy || !phoneBridgeConfigured}>Clear bridge</button>
        </div>
        <small className="engine-control-state">{isNativeApp ? (secureStorageLoading ? "Restoring saved bridge settings from Android Keystore…" : phoneBridgeMessage) : "Available only in the Android app."}</small>
      </div>
    {!settingsOnly && <>
    <div className="crypto-summary">
      <div><small>ENGINE</small><b>{engine}</b></div>
      <div><small>MODE</small><b>{String(status?.mode || "PAPER_ONLY").replaceAll("_", " ")}</b></div>
      <div><small>ORDER ROUTING</small><b>{status?.orders_enabled === true ? "Binance Spot Testnet" : "Disabled"}</b></div>
      <div><small>FEE CONFIG</small><b>{String(status?.fee_configuration || "Not loaded")}</b></div>
      <div><small>LAST UPDATE</small><b>{lastUpdated || "Not connected"}</b></div>
      <div><small>52-MARKET CROSS-EXCHANGE SCAN</small><b>{String(arbitrageScanner?.status || "Waiting")}</b></div>
      <div><small>MARKETS SCANNED</small><b>{String(arbitrageScanner?.symbols_scanned ?? 0)} / {String(arbitrageUniverse?.target_count ?? 52)}</b></div>
      <div><small>TWO-VENUE COVERAGE</small><b>{String(arbitrageScanner?.symbols_with_two_venues ?? 0)}</b></div>
      <div><small>PAPER OPPORTUNITIES</small><b>{String(arbitrageScanner?.opportunities_count ?? 0)}</b></div>
      <div><small>MARKET UNIVERSE</small><b>{String(arbitrageUniverse?.status || "Waiting")}</b></div>
      <div><small>SCAN TARGET</small><b>{String(status?.poll_interval_seconds ?? "1")}s · batch REST</b></div>
      <div><small>CRYPTO SCAN MODEL</small><b>Continuous cross-exchange · {String(status?.poll_interval_seconds ?? "1")}s target</b></div>
    </div>
    <div className="agent-runtime-list">
      <div className="decision-list-head"><b>BINANCE TESTNET · SHARED RISK SNAPSHOT</b><span>{String(binanceExecution?.status || binanceRiskContext?.status || binanceRecovery?.status || "NOT CHECKED")}</span></div>
      <div className="crypto-summary">
        <div><small>AUTOMATION</small><b>{binanceExecution?.enabled === true ? "ENABLED" : "OFF"}</b></div>
        <div><small>RISK CONTEXT</small><b>{binanceRiskContext?.verified === true ? "VERIFIED" : "BLOCKED / NOT CHECKED"}</b></div>
        <div><small>ACCOUNT USDT EQUITY</small><b>{binanceRiskContext?.verified === true ? String(binanceRiskContext.actual_equity_quote ?? binanceRiskContext.equity_quote) : "—"}</b></div>
        <div><small>RISK CAPITAL (CAPPED)</small><b>{binanceRiskContext?.verified === true ? String(binanceRiskContext.equity_quote) : "—"}</b></div>
        <div><small>AVAILABLE RISK CAPITAL</small><b>{binanceRiskContext?.verified === true ? String(binanceRiskContext.available_quote) : "—"}</b></div>
        <div><small>DAILY LOSS USED</small><b>{binanceRiskContext?.verified === true ? String(binanceRiskContext.daily_loss_quote) : "—"}</b></div>
        <div><small>OPEN POSITIONS</small><b>{binanceRiskContext?.verified === true ? String(binanceRiskContext.open_positions) : "—"}</b></div>
        <div><small>EXCHANGE OPEN ORDERS</small><b>{binanceRiskContext?.verified === true ? String(binanceRiskContext.exchange_open_orders ?? 0) : "—"}</b></div>
        <div><small>JOURNALED ORDER LISTS</small><b>{binanceRiskContext?.verified === true ? String(binanceRiskContext.journaled_order_lists) : "—"}</b></div>
      </div>
      <div className="panel-foot">Read-only Testnet account and recovery check; it does not enable orders. Seeded non-USDT Testnet inventory is not treated as an open trade. Reconciled bot positions and account-wide active orders occupy the one-position limit. Risk capital is capped at 20 USDT. Unknown account, recovery or daily-loss state blocks execution.</div>
    </div>
    <div id="positions" className="agent-runtime-list">
      <div className="decision-list-head"><b>BINANCE TESTNET · POSITION MONITOR</b><span>{String(binanceMonitor?.status || "WAITING")}</span></div>
      <div className="crypto-summary">
        <div><small>RECONCILIATION</small><b>{binanceMonitor?.halted === true ? "HALTED · REVIEW REQUIRED" : String(binanceMonitor?.status || "NOT RUN").replaceAll("_", " ")}</b></div>
        <div><small>JOURNALED ORDERS CHECKED</small><b>{String(binanceMonitor?.reconciled ?? 0)}</b></div>
        <div><small>UNRESOLVED ORDERS</small><b>{String(binanceMonitor?.unresolved_count ?? 0)}</b></div>
        <div><small>LAST CHECK</small><b>{binanceMonitor?.last_check_at ? new Date(String(binanceMonitor.last_check_at)).toLocaleTimeString() : "Not checked"}</b></div>
      </div>
      <div className="panel-foot">When Binance Spot Testnet automation is enabled, the phone engine performs read-only order-list reconciliation every five seconds. Any uncertain or malformed result halts new entries. This monitor does not submit or cancel orders; emergency flatten remains a separate safety action.</div>
      {emergencyCandidates.map(candidate => <div className="decision-row" key={String(candidate.order_list_id)}>
        <div><b>Unprotected partial fill · {String(candidate.symbol)}</b><small>Order list {String(candidate.order_list_id)} · fresh exchange checks required</small></div>
        <button className="engine-stop" onClick={() => void requestEmergencyClose(String(candidate.symbol), String(candidate.order_list_id))} disabled={!isNativeApp || emergencyCloseBusy || !testnetAutomationEnabled || engineControl !== "running"}>
          {emergencyCloseBusy ? "Processing…" : "Review emergency close"}
        </button>
      </div>)}
      {emergencyCloseMessage && <small className="engine-control-state">{emergencyCloseMessage}</small>}
    </div>
    <div className="agent-runtime-list readiness-panel">
      <div className="decision-list-head"><b>REMAINING INTEGRATION WORK</b><span>{String(readiness?.verified_tasks ?? 0)}/{String(readiness?.total_tasks ?? 10)} verified · {String(readiness?.overall_status ?? "WAITING FOR ENGINE")}</span></div>
      {readinessTasks.map(task => <div className="readiness-row" key={String(task.id)}>
        <div><b>{String(task.title || task.id)}</b><small>{String(task.detail || "")}</small></div>
        <span className={"readiness-state " + String(task.status || "UNKNOWN").toLowerCase()}>{String(task.status || "UNKNOWN").replaceAll("_", " ")}</span>
      </div>)}
      {readinessTasks.length === 0 && <div className="decision-empty"><div><b>Integration checklist unavailable</b><span>Start the phone engine to load the outstanding work and external approval gates.</span></div></div>}
      <div className="panel-foot">The cross-exchange monitor selects up to 52 liquid USDT pairs from Binance 24-hour quote volume and requests one batched REST snapshot per venue. One-second polling is a target, not a guarantee; actual cycles depend on venue response times and rate limits. This checklist separates code work from external approvals and tests. Live-money trading remains locked, even after demo checks pass.</div>
    </div>
    <div className="agent-runtime-list paper-book-panel">
      <div className="decision-list-head"><b>DIRECTIONAL PAPER ACCOUNT</b><span>{paperTrading ? "AVAILABLE · NOT CONNECTED TO GAP SCANNER" : "WAITING FOR ENGINE"}</span></div>
      <div className="crypto-summary">
        <div><small>STARTING EQUITY</small><b>${String(paperTrading?.starting_equity ?? "20.00")}</b></div>
        <div><small>PAPER EQUITY</small><b>${String(paperTrading?.equity ?? "—")}</b></div>
        <div><small>REALIZED P/L</small><b>${String(paperTrading?.realized_pnl ?? "—")}</b></div>
        <div><small>DAILY LOSS</small><b>{paperTrading ? (Number(paperTrading.daily_loss_pct ?? 0) * 100).toFixed(2) + "%" : "—"}</b></div>
        <div><small>OPEN POSITION</small><b>{paperPosition ? String(paperPosition.symbol) + " " + String(paperPosition.side) : "None"}</b></div>
        <div><small>ACTIVE GAP STRATEGY</small><b>{String(strategyEngine?.strategy || "CROSS_EXCHANGE_GAP_SCAN")} · {String(strategyEngine?.status || "Waiting")}</b></div>
      </div>
      <div className="panel-foot">This legacy $20 directional paper account is kept separate from the cross-exchange gap strategy. Its balance and P/L are not used as gap-strategy performance.</div>
      <div className="decision-list-head"><b>SEPARATE DIRECTIONAL PAPER HISTORY</b><span>{paperTrades.length} legacy records</span></div>
      {paperTrades.length === 0 ? <div className="decision-empty"><div><b>No gap-strategy paper fills yet</b><span>The active cross-exchange scanner records opportunities only. The $20 directional paper account is not connected to this strategy.</span></div></div> :
        paperTrades.map((trade, index) => <div className="decision-row" key={String(trade.timestamp || index)}>
          <div><b>{String(trade.event || "PAPER EVENT")} · {String(trade.symbol || trade.position && (trade.position as Record<string, unknown>).symbol || "—")}</b>
            <small>{String(trade.exit_reason || trade.reason || trade.signal_reason || "Paper decision")}</small></div>
          <span>{trade.realized_pnl === undefined ? "—" : "P/L " + String(trade.realized_pnl)}</span>
          <small>{String(trade.timestamp || "")}</small>
        </div>)
      }
    </div>
    <div className="agent-runtime-list paper-book-panel">
      <div className="decision-list-head"><b>CROSS-EXCHANGE GAP PAPER LEDGER</b><span>{String(gapPaperTrading?.status || "WAITING FOR ENGINE").replaceAll("_", " ")}</span></div>
      <div className="crypto-summary">
        <div><small>VIRTUAL STARTING EQUITY</small><b>{gapPaperTrading?.seeded === true ? "$" + String(gapPaperTrading.starting_equity) : "Not seeded"}</b></div>
        <div><small>MARKED EQUITY</small><b>{gapPaperTrading?.seeded === true ? "$" + String(gapPaperTrading.equity) : "—"}</b></div>
        <div><small>REALIZED GAP P/L</small><b>{gapPaperTrading?.seeded === true ? "$" + String(gapPaperTrading.realized_pnl) : "—"}</b></div>
        <div><small>UNREALIZED MARK-TO-MARKET P/L</small><b>{gapPaperTrading?.seeded === true ? "$" + String(gapPaperTrading.unrealized_pnl ?? 0) : "—"}</b></div>
        <div><small>SIMULATED TWO-LEG FILLS</small><b>{String(gapPaperTrading?.executed_opportunity_count ?? 0)}</b></div>
        <div><small>INVENTORY</small><b>{gapPaperTrading?.seeded === true ? "Configured per venue" : "Awaiting virtual inventory"}</b></div>
        <div><small>EXECUTION MODE</small><b>PAPER ONLY · NO ORDERS</b></div>
      </div>
      <GapPaperInventorySetup seeded={gapPaperTrading?.seeded === true} onSeeded={() => void refresh()} />
      <div className="panel-foot">This is a separate, inventory-aware simulator. It will only simulate a paired buy and sell when the buy venue has USDT and the sell venue already has the asset. No balances are invented. Both legs use the current top-of-book snapshot with configured fees and estimated slippage. Binance Testnet remains disabled.</div>
      <div className="decision-list-head"><b>GAP PAPER TRADE HISTORY</b><span>{gapPaperTrades.length} recent records</span></div>
      {gapPaperTrades.length === 0
        ? <div className="decision-empty"><div><b>No gap paper fills yet</b><span>Configure virtual USDT and base-asset inventory on at least two venues before a candidate can be simulated.</span></div></div>
        : gapPaperTrades.map((trade, index) => <div className="decision-row" key={String(trade.trade_id || trade.timestamp || index)}>
            <div><b>{String(trade.symbol || "—")} · {String(trade.buy_exchange || "—")} → {String(trade.sell_exchange || "—")}</b>
              <small>{String(trade.event || "GAP PAPER EVENT")} · {String(trade.reason || "Paired paper execution")}</small></div>
            <span>{trade.net_pnl === undefined ? "—" : "Net P/L $" + String(trade.net_pnl)}</span>
            <small>{String(trade.timestamp || "")}</small>
          </div>)}
    </div>
    <div className="agent-runtime-list">
      <div className="decision-list-head"><b>AGENT RUNTIME STATUS</b><span>{Object.keys(agentStates).length}/8 reported</span></div>
      {Object.entries(agentStates).map(([name, agent]) => <div className="agent-runtime-row" key={name}>
        <b>{name}</b><span className={"agent-runtime-state " + String(agent.status || "UNKNOWN").toLowerCase()}>{String(agent.status || "UNKNOWN").replaceAll("_", " ")}</span>
        <small>{String(agent.detail || "")}</small>
      </div>)}
      {Object.keys(agentStates).length === 0 && <div className="decision-empty"><div><b>Agent runtime not connected</b><span>Start the phone engine to retrieve actual agent states.</span></div></div>}
    </div>
    <div className="decision-list">
      <div className="decision-list-head"><b>SHARED CANDIDATE QUEUE</b><span>{candidateQueue.length} recent · {String(agentCoordination?.status || "WAITING")}</span></div>
      <div className="panel-foot">Scanner opportunities, newly discovered tokens and Binance strategy decisions are recorded in one queue. A candidate is not an order approval; each execution route still has its own safety checks.</div>
      {candidateQueue.length === 0
        ? <div className="decision-empty"><div><b>No candidates recorded yet</b><span>New scanner opportunities and discovered tokens will appear here when their feeds update.</span></div></div>
        : candidateQueue.slice(0, 12).map((item, index) => <div className="decision-row" key={String(item.candidate_id || index)}>
            <div>
              <b>{String(item.symbol || "Unknown")} · {String(item.candidate_type || "CANDIDATE").replaceAll("_", " ")}</b>
              <small>{item.buy_exchange && item.sell_exchange
                ? "Buy " + String(item.buy_exchange) + " → Sell " + String(item.sell_exchange)
                : String(item.chain || item.execution_route || item.reason || "Candidate evidence recorded")}</small>
            </div>
            <span>{String(item.status || "UNKNOWN").replaceAll("_", " ")}</span>
            <small>{item.net_edge_bps === undefined ? "" : "Net " + Number(item.net_edge_bps).toFixed(1) + " bps"}</small>
          </div>)}
    </div>
    <div id="activity-log" className="decision-list">
      <div className="decision-list-head"><b>LIVE TOP-OF-BOOK QUOTES</b><span>{latestQuotes.length} venues</span></div>
      {latestQuotes.length === 0 ? <div className="decision-empty"><Activity size={18}/><div><b>No live quote snapshot yet</b><span>Start the local paper service to fetch current Binance, Bitget and HTX prices.</span></div></div> :
        latestQuotes.map((quote, index) => <div className="decision-row" key={String(quote.exchange || index)}><div><b>{String(quote.symbol || "Symbol")} · {String(quote.exchange || "Exchange")}</b><small>Bid size {String(quote.bid_size ?? "—")} · Ask size {String(quote.ask_size ?? "—")}</small></div><span>Bid {String(quote.bid ?? "—")}</span><span>Ask {String(quote.ask ?? "—")}</span></div>)}
      <div className="decision-list-head"><b>TOP CROSS-EXCHANGE OPPORTUNITIES</b><span>{scannerOpportunities.length} candidates · paper only</span></div>
      <div className="panel-foot">Fee-verified venues: {feeVerifiedExchanges.length ? feeVerifiedExchanges.join(", ") : "Awaiting official fee refresh"}{missingFeeExchanges.length ? " · Excluded from net-profit checks: " + missingFeeExchanges.join(", ") : ""}. Unverified venues are never used to calculate net edge.</div>
      {scannerOpportunities.length > 0
        ? scannerOpportunities.slice(0, 10).map((item, index) => <div className="decision-row" key={String(item.symbol || index) + ":" + String(item.buy_exchange || "")}>
            <div><b>{String(item.symbol || "—")}</b><small>Buy {String(item.buy_exchange || "—")} → Sell {String(item.sell_exchange || "—")}</small></div>
            <span>Net {Number(item.net_edge_bps ?? 0).toFixed(1)} bps</span>
            <small>Top-of-book cap ${Number(item.max_notional_at_top_of_book ?? 0).toFixed(2)}</small>
          </div>)
        : scannerGrossGaps.length > 0
          ? <><div className="decision-empty"><div><b>Gross price differences detected — fees not verified</b><span>These are raw bid/ask comparisons, not net-profit opportunities. Trading remains blocked until actual fees are configured.</span></div></div>
              {scannerGrossGaps.slice(0, 10).map((item, index) => <div className="decision-row" key={String(item.symbol || index) + ":" + String(item.buy_exchange || "") + ":" + String(item.sell_exchange || "")}>
                <div><b>{String(item.symbol || "—")}</b><small>Buy {String(item.buy_exchange || "—")} → Sell {String(item.sell_exchange || "—")}</small></div>
                <span>Gross {Number(item.gross_edge_bps ?? 0).toFixed(1)} bps</span>
                <small>Notional cap ${Number(item.max_notional_at_top_of_book ?? 0).toFixed(2)}</small>
              </div>)}</>
          : <div className="decision-empty"><div><b>No comparable price gaps yet</b><span>The scanner needs fresh bid/ask quotes for the same pair on at least two exchanges.</span></div></div>}
      <div className="decision-list-head"><b>RECENT SCANNER DECISIONS</b><span>{decisions.length} records</span></div>
      {connection !== "connected" ? <div className="decision-empty"><Activity size={18}/><div><b>Waiting for the local paper API</b><span>When the paper-monitor service is running on this phone, its status and decisions will appear here.</span></div></div> :
        decisions.length === 0 ? <div className="decision-empty"><Activity size={18}/><div><b>No decision records yet</b><span>The API is connected, but the monitor has not written any decisions.</span></div></div> :
        decisions.map((item, index) => <div className="decision-row" key={String(item.recorded_at || index)}><div><b>{String(item.symbol || "Unknown symbol")}</b><small>{String(item.reason || "No reason supplied")}</small>{item.error ? <small className="feed-error">{String(item.error_type || "Feed error")}: {String(item.error)}</small> : null}</div><span>{String(item.status || "UNKNOWN")}</span><small>{String(item.recorded_at || "")}</small></div>)
      }
    </div>
    <div className="panel-foot">Read-only local connection. Paper mode only; no order controls are available.</div>
    </>}
  </section>;
}
