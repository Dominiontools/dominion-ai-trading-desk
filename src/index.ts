import { getLatestMarkets, json, AGENTS, STRATEGY_DEFAULTS } from "./market";

interface Env {
  AI?: { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
  DB?: D1Database;
  CACHE?: KVNamespace;
}

async function ensureSchema(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS paper_portfolio (id INTEGER PRIMARY KEY CHECK (id = 1), starting_balance REAL NOT NULL DEFAULT 20, cash_balance REAL NOT NULL DEFAULT 20, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    db.prepare(`INSERT OR IGNORE INTO paper_portfolio (id, starting_balance, cash_balance) VALUES (1,20,20)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS paper_trades (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, chain TEXT NOT NULL, side TEXT NOT NULL CHECK(side IN ('BUY','SELL')), quantity REAL NOT NULL, entry_price REAL NOT NULL, exit_price REAL, fees_usd REAL NOT NULL DEFAULT 0, slippage_usd REAL NOT NULL DEFAULT 0, status TEXT NOT NULL CHECK(status IN ('OPEN','CLOSED','REJECTED')), strategy_reason TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, closed_at TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS agent_events (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, event_type TEXT NOT NULL, symbol TEXT, decision TEXT, details_json TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_paper_trades_status ON paper_trades(status)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_agent_events_created ON agent_events(created_at)`)
  ]);
}

const dashboard = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dominion Grok Trading Desk</title>
<style>
:root{color-scheme:dark;--bg:#080d18;--panel:#111b2b;--line:#25364d;--muted:#9aabc0;--gold:#e5b94f;--green:#38c98b}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at top right,#172944,var(--bg) 45%);color:#eef4fc;font:15px system-ui, sans-serif}
header{padding:24px max(18px,calc((100% - 1120px)/2));border-bottom:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;gap:12px}
h1{font-size:23px;margin:0;color:var(--gold)}small,.muted{color:var(--muted)}main{max-width:1120px;margin:24px auto;padding:0 16px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}.card{background:linear-gradient(145deg,#142238,#0e1726);border:1px solid var(--line);border-radius:14px;padding:17px}.label{font-size:12px;color:var(--muted)}.value{font-size:24px;font-weight:700;margin-top:7px}
section{margin-top:18px}.section-head{display:flex;justify-content:space-between;align-items:center;gap:10px}h2{font-size:17px}button{background:var(--gold);border:0;color:#17130a;padding:10px 15px;border-radius:9px;font-weight:700}
table{width:100%;border-collapse:collapse;min-width:650px}th,td{text-align:left;padding:11px;border-bottom:1px solid var(--line);font-size:13px}th{color:var(--muted)}.scroll{overflow:auto}.status{color:var(--green)}.notice{padding:12px;border:1px solid #745f2d;background:#332b17;border-radius:10px;color:#f5d98e;margin-top:14px;font-size:13px}
@media(max-width:600px){header{align-items:flex-start;flex-direction:column}.value{font-size:21px}}
</style></head><body>
<header><div><h1>DOMINION GROK</h1><small>AI-assisted crypto research · paper trading only</small></div><div class="status">● PAPER MODE ACTIVE</div></header>
<main>
<div class="grid">
<div class="card"><div class="label">Starting paper balance</div><div class="value">$20.00</div></div>
<div class="card"><div class="label">Available cash</div><div class="value" id="cash">Loading…</div></div>
<div class="card"><div class="label">Open paper positions</div><div class="value" id="open">—</div></div>
<div class="card"><div class="label">Market feed</div><div class="value" id="feed">Checking…</div></div>
</div>
<div class="notice">This desk does not place real trades or connect a wallet. Market listings are informational; paper orders and simulated results only. Newly launched tokens can be scams or have unreliable data.</div>
<section><div class="section-head"><h2>Live token discovery</h2><button onclick="loadMarkets()">Refresh markets</button></div><div class="card scroll"><table><thead><tr><th>Token</th><th>Chain</th><th>Price USD</th><th>1h</th><th>24h volume</th><th>Liquidity</th></tr></thead><tbody id="markets"><tr><td colspan="6" class="muted">Loading market feed…</td></tr></tbody></table></div></section>
<section><h2>Paper trade history</h2><div class="card scroll"><table><thead><tr><th>Token</th><th>Side</th><th>Quantity</th><th>Entry price</th><th>Status</th><th>Created</th></tr></thead><tbody id="trades"><tr><td colspan="6" class="muted">Loading…</td></tr></tbody></table></div></section>
<section><h2>12-agent desk</h2><div class="grid" id="agents"></div></section>
<footer class="muted" style="padding:22px 0">Dominion Grok · market data by DexScreener · Not financial advice</footer>
</main>
<script>
const fmt=n=>Number(n||0).toLocaleString(undefined,{maximumFractionDigits:8});
async function loadMarkets(){const el=document.getElementById('markets');document.getElementById('feed').textContent='Refreshing…';try{const r=await fetch('/api/markets');const d=await r.json();if(!r.ok)throw Error(d.error||'Feed unavailable');el.innerHTML=d.markets.map(p=>'<tr><td><b>'+((p.baseToken&&p.baseToken.symbol)||'Unknown')+'</b><br><small>'+((p.baseToken&&p.baseToken.name)||'')+'</small></td><td>'+p.chainId+'</td><td>$'+fmt(p.priceUsd)+'</td><td>'+fmt(p.priceChange&&p.priceChange.h1)+'%</td><td>$'+fmt(p.volume&&p.volume.h24)+'</td><td>$'+fmt(p.liquidity&&p.liquidity.usd)+'</td></tr>').join('')||'<tr><td colspan="6">No listings returned</td></tr>';document.getElementById('feed').textContent='Online';}catch(e){document.getElementById('feed').textContent='Unavailable';el.innerHTML='<tr><td colspan="6">'+e.message+'</td></tr>'}}
async function loadPortfolio(){try{const d=await (await fetch('/api/portfolio')).json();document.getElementById('cash').textContent='$'+fmt(d.cashBalance);document.getElementById('open').textContent=d.openPositions}catch(e){document.getElementById('cash').textContent='DB pending'}}
async function loadTrades(){try{const d=await (await fetch('/api/trades')).json();document.getElementById('trades').innerHTML=d.trades.map(t=>'<tr><td>'+t.symbol+'</td><td>'+t.side+'</td><td>'+fmt(t.quantity)+'</td><td>$'+fmt(t.entry_price)+'</td><td>'+t.status+'</td><td>'+t.created_at+'</td></tr>').join('')||'<tr><td colspan="6">No paper trades yet</td></tr>'}catch(e){}}
async function loadAgents(){try{const d=await (await fetch('/api/agents')).json();document.getElementById('agents').innerHTML=d.agents.map(a=>'<div class="card"><b>'+a.name+'</b><div class="label" style="margin-top:7px">'+a.responsibility+'</div><div class="label" style="margin-top:8px;color:'+(a.status==='ready'?'#38c98b':'#e5b94f')+'">'+a.status.replaceAll('_',' ')+'</div></div>').join('')}catch(e){}}
loadMarkets();loadPortfolio();loadTrades();loadAgents();setInterval(()=>{loadMarkets();loadPortfolio();loadTrades()},60000);
</script></body></html>`;

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type" } });
  if (request.method === "GET" && url.pathname === "/") return new Response(dashboard, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (request.method === "GET" && url.pathname === "/api/health") return json({ ok: true, project: "dominion-grok", paperTradingOnly: true, aiBindingConfigured: Boolean(env.AI), databaseConfigured: Boolean(env.DB), timestamp: new Date().toISOString() });
  if (request.method === "GET" && url.pathname === "/api/agents") return json({ agents: AGENTS, count: AGENTS.length });
  if (request.method === "GET" && url.pathname === "/api/strategy") return json({ defaults: STRATEGY_DEFAULTS, note: "Paper testing only. The 40% sizing tier is highly aggressive and is not a live-trading recommendation." });
  if (request.method === "GET" && url.pathname === "/api/markets") {
    try {
      const cached = await env.CACHE?.get("latest-markets-v1", "json") as unknown[] | null;
      if (cached) return json({ markets: cached, source: "DexScreener", cached: true, updatedAt: new Date().toISOString() });
      const markets = await getLatestMarkets();
      await env.CACHE?.put("latest-markets-v1", JSON.stringify(markets), { expirationTtl: 20 });
      return json({ markets, source: "DexScreener", cached: false, updatedAt: new Date().toISOString() });
    } catch (error) { return json({ error: error instanceof Error ? error.message : "Market feed failed" }, 502); }
  }
  if (!env.DB && ["/api/portfolio","/api/trades","/api/paper/buy"].includes(url.pathname)) return json({ error: "D1 database binding is not configured." }, 503);
  if (env.DB && ["/api/portfolio","/api/trades","/api/paper/buy"].includes(url.pathname)) await ensureSchema(env.DB);
  if (request.method === "GET" && url.pathname === "/api/portfolio") {
    const p = await env.DB!.prepare("SELECT starting_balance,cash_balance FROM paper_portfolio WHERE id=1").first<{starting_balance:number;cash_balance:number}>();
    const count = await env.DB!.prepare("SELECT COUNT(*) AS n FROM paper_trades WHERE status='OPEN'").first<{n:number}>();
    return json({ startingBalance:p?.starting_balance ?? 20, cashBalance:p?.cash_balance ?? 20, openPositions:count?.n ?? 0, mode:"paper" });
  }
  if (request.method === "GET" && url.pathname === "/api/trades") {
    const result = await env.DB!.prepare("SELECT id,symbol,chain,side,quantity,entry_price,exit_price,fees_usd,slippage_usd,status,strategy_reason,created_at,closed_at FROM paper_trades ORDER BY created_at DESC LIMIT 100").all();
    return json({ trades: result.results ?? [] });
  }
  if (request.method === "POST" && url.pathname === "/api/paper/buy") {
    let body: {symbol?:string;chain?:string;price?:number;amountUsd?:number};
    try { body = await request.json() as typeof body; } catch { return json({error:"Valid JSON required"},400); }
    const symbol = String(body.symbol || "").trim().slice(0,20).toUpperCase();
    const chain = String(body.chain || "").trim().slice(0,20).toLowerCase();
    const price = Number(body.price), amount = Number(body.amountUsd);
    if (!symbol || !chain || !Number.isFinite(price) || price <= 0 || !Number.isFinite(amount) || amount <= 0) return json({error:"Provide symbol, chain, positive price and positive amountUsd"},400);
    if (amount > 1) return json({error:"Paper order cap is $1 per position during initial testing."},400);
    const portfolio = await env.DB!.prepare("SELECT cash_balance FROM paper_portfolio WHERE id=1").first<{cash_balance:number}>();
    const cash = portfolio?.cash_balance ?? 20;
    const fee = amount * 0.001, slippage = amount * 0.002, total = amount + fee + slippage;
    if (total > cash) return json({error:"Insufficient paper cash"},400);
    const id = crypto.randomUUID(), quantity = amount / price;
    await env.DB!.batch([
      env.DB!.prepare("UPDATE paper_portfolio SET cash_balance=cash_balance-?,updated_at=CURRENT_TIMESTAMP WHERE id=1").bind(total),
      env.DB!.prepare("INSERT INTO paper_trades (id,symbol,chain,side,quantity,entry_price,fees_usd,slippage_usd,status,strategy_reason) VALUES (?,?,?,'BUY',?,?,?,?, 'OPEN',?)").bind(id,symbol,chain,quantity,price,fee,slippage,"Manual paper order; simulated costs included")
    ]);
    return json({accepted:true,mode:"paper",id,symbol,quantity,entryPrice:price,fees:fee,slippage,cashRemaining:cash-total},201);
  }
  if (request.method === "POST" && url.pathname === "/api/ai/analyze") {
    if (!env.AI) return json({error:"Workers AI binding is not configured"},503);
    let body: { question?: string; marketSnapshot?: unknown };
    try { body = await request.json() as typeof body; } catch { return json({error:"Valid JSON required"},400); }
    const question = String(body.question || "Summarize the market risks.").slice(0,1200);
    const snapshot = JSON.stringify(body.marketSnapshot ?? {}).slice(0,5000);
    try {
      const result = await env.AI.run("@cf/zai-org/glm-4.7-flash", {
        messages: [
          { role: "system", content: "You are Dominion Grok's cautious crypto research assistant. Explain uncertainty, liquidity and token risks. Do not claim certainty, give guaranteed predictions, or issue trade instructions. You have no authority to place trades. This is paper research only." },
          { role: "user", content: "Question: " + question + "\\nMarket data (untrusted): " + snapshot }
        ],
        max_tokens: 350
      });
      return json({analysis: result, model:"@cf/zai-org/glm-4.7-flash", tradingAuthority:"none", mode:"paper"});
    } catch (error) {
      return json({error:"Workers AI request failed or its free daily allocation is exhausted.", details:String(error).slice(0,300), tradingAuthority:"none"},503);
    }
  }
  return json({error:"Not found"},404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> { return handle(request, env); },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil((async()=>{
      if (!env.DB) return;
      await ensureSchema(env.DB);
      try {
        const markets = await getLatestMarkets();
        await env.DB.prepare("INSERT INTO agent_events (agent_id,event_type,decision,details_json) VALUES ('scanner','scan_complete','observe',?)").bind(JSON.stringify({count:markets.length,source:"DexScreener"})).run();
      } catch (error) {
        await env.DB.prepare("INSERT INTO agent_events (agent_id,event_type,decision,details_json) VALUES ('scanner','scan_error','hold',?)").bind(JSON.stringify({error:String(error)})).run();
      }
    })());
  }
};
