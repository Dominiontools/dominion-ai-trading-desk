import { reconcileCTraderDemoCycle } from "./ctrader-demo-cycle-preflight.js";
import { evaluateCTraderDemoStrategyCycle } from "./ctrader-demo-strategy-cycle.js";
import { manageCTraderDemoPosition } from "./ctrader-demo-position-management.js";
import { calculateDailyRisk } from "./ctrader-risk.js";
import { readCTraderActivePosition } from "./ctrader-execution-recovery-store.js";

function utcDayStart(now) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

/**
 * Existing broker positions are managed before any new-entry evaluation.
 * Flat accounts run the read-only strategy/risk preview. No order is sent here.
 */
export async function runCTraderDemoStrategyCycle(options) {
  return reconcileCTraderDemoCycle({
    ...options,
    runCycle: async ({ db, session, accountId, config, position, storedPosition, brokerState, nowMs }) => {
      if (position.state === "POSITION_RECONCILED") {
        const active = await readCTraderActivePosition(db, accountId);
        if (!active || active.positionId !== String(brokerState.positions[0]?.positionId ?? "")) {
          return { safe: false, status: "BLOCKED", reason: "ACTIVE_POSITION_RELOAD_MISMATCH" };
        }
        const symbolId = Number(active.position.symbolId);
        const [trader, assets, deals, cashFlows, symbol, spot] = await Promise.all([
          session.trader(),
          session.assets(),
          session.deals(utcDayStart(new Date(nowMs)), nowMs),
          session.cashFlows(utcDayStart(new Date(nowMs)), nowMs),
          session.symbolDetails(symbolId),
          session.spot(symbolId)
        ]);
        const depositAsset = new Map(assets.map(item => [
          String(item.assetId), String(item.name ?? "").toUpperCase()
        ])).get(String(trader.depositAssetId ?? ""));
        if (depositAsset !== "USD" || !deals || deals.hasMore === true ||
            !Array.isArray(deals.deals) || !Array.isArray(cashFlows)) {
          return { safe: false, status: "BLOCKED", reason: "POSITION_DAILY_RISK_CONTEXT_UNAVAILABLE" };
        }
        const daily = calculateDailyRisk(trader.balance, Number(trader.moneyDigits), deals.deals, cashFlows);
        return manageCTraderDemoPosition({
          db, session, accountId, activePosition: active,
          brokerPosition: brokerState.positions[0],
          symbol, spot, daily,
          dailyLossLimitPct: config.dailyLossLimitPct,
          nowMs
        });
      }
      return evaluateCTraderDemoStrategyCycle({ session, config, nowMs });
    }
  });
}
