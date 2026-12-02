import { transitionCTraderOrderIntent } from "./ctrader-execution-recovery-store.js";

/**
 * Repair the narrow crash window where the protected broker position was
 * durably saved after an exact ORDER_FILLED event, but the following D1 intent
 * transition failed. This does not infer fills from symbol/volume alone:
 * the stored brokerConfirmed flag and exact clientOrderId must match.
 */
export async function resolvePersistedCTraderFilledIntent({
  db, accountId, unresolvedIntents, storedPosition, brokerPositions, nowMs = Date.now()
}) {
  if (!Array.isArray(unresolvedIntents) || !Array.isArray(brokerPositions)) {
    throw new Error("Verified cTrader recovery snapshots are required.");
  }
  if (unresolvedIntents.length === 0) return { safe: true, resolved: 0 };
  if (unresolvedIntents.length !== 1 || !storedPosition || brokerPositions.length !== 1) {
    return { safe: false, resolved: 0, reason: "UNRESOLVED_ORDER_INTENT" };
  }

  const intent = unresolvedIntents[0];
  const stored = storedPosition.position;
  const broker = brokerPositions[0];
  const trade = broker?.tradeData ?? {};
  const intentData = intent?.intent ?? {};
  const brokerId = String(broker?.positionId ?? "");
  const storedId = String(storedPosition.positionId ?? "");
  const expectedSide = intentData.side === "BUY" ? 1 : intentData.side === "SELL" ? 2 : 0;
  const matches = ["SUBMITTED", "UNKNOWN"].includes(intent.state) &&
    stored?.brokerConfirmed === true &&
    String(stored?.clientOrderId ?? "") === String(intent.clientOrderId ?? "") &&
    /^\d{1,30}$/.test(storedId) && brokerId === storedId &&
    Number(trade.symbolId) === Number(stored.symbolId) &&
    Number(trade.symbolId) === Number(intentData.symbolId) &&
    Number(trade.tradeSide) === expectedSide &&
    Number(trade.volume) === Number(stored.volume) &&
    Number(trade.volume) === Number(intentData.volume) &&
    Math.abs(Number(broker.stopLoss) - Number(stored.stopLoss)) <= 1e-8 &&
    Math.abs(Number(broker.stopLoss) - Number(intentData.stopLoss)) <= 1e-8 &&
    Math.abs(Number(broker.takeProfit) - Number(stored.takeProfit)) <= 1e-8 &&
    Math.abs(Number(broker.takeProfit) - Number(intentData.takeProfit)) <= 1e-8 &&
    Math.abs(Number(broker.price) - Number(stored.entryPrice)) <= 1e-8 &&
    Math.abs(Number(broker.price) - Number(intentData.entryPrice)) <= 1e-8;
  if (!matches) return { safe: false, resolved: 0, reason: "UNRESOLVED_ORDER_INTENT" };

  const transitioned = await transitionCTraderOrderIntent(db, {
    clientOrderId: intent.clientOrderId,
    accountId,
    fromState: intent.state,
    toState: "FILLED",
    brokerPositionId: storedId,
    nowMs
  });
  if (!transitioned) {
    return { safe: false, resolved: 0, reason: "ORDER_INTENT_RECOVERY_TRANSITION_CONFLICT" };
  }
  return { safe: true, resolved: 1, clientOrderId: intent.clientOrderId, positionId: storedId };
}

