import CTraderEngineControls from "../../../src/CTraderEngineControls";
import CTraderConnection from "../../../src/CTraderConnection";
import DominionAdminGate from "../../../src/DominionAdminGate";

export const dynamic = "force-dynamic";

export default function CTraderOperatorPage() {
  return <DominionAdminGate><main className="shell">
    <section className="content settings-page">
      <header className="topbar">
        <div><div className="eyebrow">DOMINION / SECURE OPERATOR</div><h1>cTrader demo controls</h1></div>
        <span className="muted">Protected by Dominion administrator login</span>
      </header>
      <div className="notice"><strong>Demo account only.</strong><span>Server-side checks verify demo trading permission, risk limits and the live-trading lock before any setting is accepted.</span></div>
      <CTraderConnection />
      <CTraderEngineControls />
      <footer>DOMINION AI TRADING DESK <span>SECURE OPERATOR · LIVE TRADING DISABLED</span></footer>
    </section>
  </main></DominionAdminGate>;
}
