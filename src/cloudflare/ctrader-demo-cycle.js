import { reconcileCTraderDemoCycle } from "./ctrader-demo-cycle-preflight.js";
import { evaluateCTraderDemoStrategyCycle } from "./ctrader-demo-strategy-cycle.js";
import { submitAndConfirmCTraderDemoOrder } from "./ctrader-order-execution.js";
import { manageCTraderDemoPosition } from "./ctrader-demo-position-management.js";
import { calculateDailyRisk } from "./ctrader-risk.js";
import { readCTraderActivePosition } from "./ctrader-execution-recovery-store.js";

function utcDayStart(now) {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function makeClientOrderId() {
  return `dominion_${crypto.randomUUID().replace(/-/g, "")}`;
}

function orderFromCandidate(candidate) {
  const digits = Number(candidate?.digits);
  const entryPrice = Number(candidate?.entryPrice);
  const slippageCapBps = Number(candidate?.slippageCapBps);
  const point = 10 ** -digits;
  if (!candidate || !Number.isInteger(digits) || digits < 0 || digits > 10 ||
      !Number.isFinite(entryPrice) || entryPrice <= 0 ||
      !Number.isFinite(slippageCapBps) || slippageCapBps <= 0 ||
      !Number.isFinite(point) || point <= 0 ||
      !Number.isFinite(Number(candidate.symbolId)) || Number(candidate.symbolId) <= 0 ||
      !Number.isFinite(Number(candidate.volume)) || Number(candidate.volume) <= 0 ||
      !Number.isFinite(Number(candidate.stopLoss)) || Number(candidate.stopLoss) <= 0 ||
      !Number.isFinite(Number(candidate.takeProfit)) || Number(candidate.takeProfit) <= 0 ||
      !["BUY", "SELL"].includes(candidate.side)) {
    throw new Error("CTRADER_STRATEGY_CANDIDATE_INVALID");
  }
  const slippageInPoints = Math.max(1, Math.ceil((entryPrice * slippageCapBps / 10_000) / point));
  return {
    symbolId: Number(candidate.symbolId),
    side: candidate.side,
    volume: Number(candidate.volume),
    entryPrice,
    slippageInPoints,
    stopLoss: Number(candidate.stopLoss),
    takeProfit: Number(candidate.takeProfit)
  };
}

/**
 * Run strategy evaluation inside the authenticated, reconciled demo session.
 * A qualifying candidate is reserved in D1 before exactly one broker submission.
 * Only an account-matched ORDER_FILLED event and matching protected position
 * can be durably confirmed. Any uncertainty remains unresolved and blocks entry.
 */
export async function runCTraderDemoStrategyCycle({
  evaluateStrategy = evaluateCTraderDemoStrategyCycle,
  submitOrder = submitAndConfirmCTraderDemoOrder,
  createClientOrderId = makeClientOrderId,
  ...options
}) {
  return reconcileCTraderDemoCycle({
    ...options,
    runCycle: async ({ db, session, accountId, config, nowMs, position, brokerState }) => {
      if (position.state === "POSITION_RECONCILED") {
        const active = await readCTraderActivePosition(db, accountId);
        const brokerPosition = brokerState.positions[0];
        if (!active || active.positionId !== String(brokerPosition?.positionId ?? "")) {
          return { safe: false, status: "BLOCKED", reason: "ACTIVE_POSITION_RELOAD_MISMATCH" };
        }
        const symbolId = Number(active.position.symbolId);
        const dayStart = utcDayStart(new Date(nowMs));
        const [trader, assets, deals, cashFlows, symbol, spot] = await Promise.all([
          session.trader(), session.assets(), session.deals(dayStart, nowMs),
          session.cashFlows(dayStart, nowMs), session.symbolDetails(symbolId), session.spot(symbolId)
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
          db, session, accountId, activePosition: active, brokerPosition,
          symbol, spot, daily, dailyLossLimitPct: config.dailyLossLimitPct, nowMs
        });
      }
      const evaluation = await evaluateStrategy({ session, config, nowMs });
      if (!evaluation || typeof evaluation !== "object") {
        throw new Error("CTRADER_STRATEGY_EVALUATION_INVALID");
      }
      if (evaluation.safe !== true || evaluation.status !== "ORDER_PRECHECK_PASSED") {
        return evaluation;
      }
      const candidate = evaluation.candidate;
      const clientOrderId = createClientOrderId();
      const order = orderFromCandidate(candidate);
      const submission = await submitOrder({
        db,
        session,
        accountId,
        clientOrderId,
        intent: {
          strategy: "DOMINION_CTRADER_DEMO",
          profile: candidate.profile,
          symbol: candidate.symbol,
          symbolId: candidate.symbolId,
          side: candidate.side,
          score: candidate.score,
          volume: candidate.volume,
          entryPrice: candidate.entryPrice,
          stopLoss: candidate.stopLoss,
          takeProfit: candidate.takeProfit,
          target2R: candidate.target2R,
          takeProfit: candidate.takeProfit,
          riskAmount: candidate.riskAmount,
          riskPct: candidate.riskPct,
          environment: "demo"
        },
        order,
        management: {
          initialRiskDistance: Math.abs(candidate.entryPrice - candidate.stopLoss),
          initialStopLoss: candidate.stopLoss,
          target2R: candidate.target2R,
          target3R: candidate.target3R,
          estimatedRoundTripCommission: candidate.estimatedRoundTripCommission,
          minVolume: candidate.minVolume,
          stepVolume: candidate.stepVolume,
          partialTaken: false,
          breakEvenSet: false
        },
        nowMs
      });
      return {
        ...submission,
        candidate,
        daily: evaluation.daily,
        status: submission.status
      };
    }
  });
}
