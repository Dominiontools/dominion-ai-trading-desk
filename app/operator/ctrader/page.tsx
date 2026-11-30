import CTraderEngineControls from "../../../src/CTraderEngineControls";

export const dynamic = "force-dynamic";

export default function CTraderOperatorPage() {
  return <main className="shell">
    <section className="content settings-page">
      <header className="topbar">
        <div><div className="eyebrow">DOMINION / SECURE OPERATOR</div><h1>cTrader demo controls</h1></div>
        <span className="muted">Protected by Cloudflare Access</span>
      </header>
      <div className="notice"><strong>Demo account only.</strong><span>Cloudflare Access protects this control page. Server-side checks still verify demo trading permission, risk limits and the live-trading lock before any setting is accepted.</span></div>
      <CTraderEngineControls />
      <footer>DOMINION AI TRADING DESK <span>SECURE OPERATOR · LIVE TRADING DISABLED</span></footer>
    </section>
  </main>;
}
