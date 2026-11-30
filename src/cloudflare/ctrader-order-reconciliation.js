import {
  readCTraderActivePosition,
  saveCTraderActivePosition,
  transitionCTraderOrderIntent
} from "./ctrader-execution-recovery-store.js";

function positive(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`Broker-confirmed order is missing valid ${field}.`);
  }
  return number;
}

/**
 * Resolve a submitted/unknown intent only when broker order evidence carries
 * the exact clientOrderId and a matching protected open position is present.
 * No matching-by-symbol/volume heuristic is allowed.
 */
export async function confirmCTraderDemoOrderFromBroker({
  db,
  accountId,
  clientOrderId,
  fromState,
  brokerOrder,
  brokerPosition,
  management = {},
  nowMs = Date.now()
}) {
  if (!["SUBMITTED", "UNKNOWN"].includes(fromState)) {
    throw new Error("Only submitted or unknown order intents can be broker-confirmed.");
  }
  if (String(brokerOrder?.clientOrderId ?? "") !== clientOrderId) {
    return { confirmed: false, safe: false, status: "BROKER_ORDER_IDENTITY_NOT_CONFIRMED" };
  }
  if (!brokerPosition || typeof brokerPosition !== "object") {
    return { confirmed: false, safe: false, status: "BROKER_POSITION_NOT_CONFIRMED" };
  }

  const positionId = String(brokerPosition.positionId ?? "");
  if (!/^\d{1,30}$/.test(positionId)) {
    throw new Error("Broker-confirmed position ID is invalid.");
  }
  const trade = brokerPosition.tradeData && typeof brokerPosition.tradeData === "object"
    ? brokerPosition.tradeData : {};
  const symbolId = positive(trade.symbolId, "symbol ID");
  const volume = positive(trade.volume, "volume");
  const side = Number(trade.tradeSide) === 1 ? "BUY" :
    Number(trade.tradeSide) === 2 ? "SELL" : "";
  if (!side) throw new Error("Broker-confirmed position side is invalid.");
  const stopLoss = positive(brokerPosition.stopLoss, "stop-loss");
  const takeProfit = positive(brokerPosition.takeProfit, "take-profit");
  const entryPrice = positive(brokerPosition.price, "entry price");

  const existing = await readCTraderActivePosition(db, accountId);
  if (existing && existing.positionId !== positionId) {
    return { confirmed: false, safe: false, status: "DIFFERENT_ACTIVE_POSITION_ALREADY_STORED" };
  }

  const canonical = {
    ...management,
    symbolId,
    side,
    volume,
    stopLoss,
    takeProfit,
    entryPrice,
    brokerConfirmed: true,
    clientOrderId
  };
  await saveCTraderActivePosition(db, {
    accountId, positionId, position: canonical, nowMs
  });

  const transitioned = await transitionCTraderOrderIntent(db, {
    clientOrderId, accountId, fromState, toState: "FILLED",
    brokerPositionId: positionId, nowMs
  });
  if (!transitioned) {
    return {
      confirmed: false,
      safe: false,
      status: "BROKER_POSITION_SAVED_ORDER_INTENT_TRANSITION_CONFLICT",
      positionId
    };
  }
  return {
    confirmed: true,
    safe: true,
    status: "BROKER_FILLED_PROTECTED_POSITION_DURABLY_RECORDED",
    positionId,
    position: canonical
  };
}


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
  const matches = intent.state === "SUBMITTED" &&
    stored?.brokerConfirmed === true &&
    String(stored?.clientOrderId ?? "") === String(intent.clientOrderId ?? "") &&
    /^\d{1,30}$/.test(storedId) && brokerId === storedId &&
    Number(trade.symbolId) === Number(stored.symbolId) &&
    Number(trade.symbolId) === Number(intentData.symbolId ?? intentData.symbol_id ?? stored.symbolId) &&
    Number(trade.tradeSide) === expectedSide &&
    Number(trade.volume) === Number(stored.volume) &&
    Number(trade.volume) === Number(intentData.volume) &&
    Math.abs(Number(broker.stopLoss) - Number(stored.stopLoss)) <= 1e-8 &&
    Math.abs(Number(broker.takeProfit) - Number(stored.takeProfit)) <= 1e-8 &&
    Math.abs(Number(broker.price) - Number(stored.entryPrice)) <= 1e-8;
  if (!matches) return { safe: false, resolved: 0, reason: "UNRESOLVED_ORDER_INTENT" };

  const transitioned = await transitionCTraderOrderIntent(db, {
    clientOrderId: intent.clientOrderId,
    accountId,
    fromState: "SUBMITTED",
    toState: "FILLED",
    brokerPositionId: storedId,
    nowMs
  });
  if (!transitioned) {
    return { safe: false, resolved: 0, reason: "ORDER_INTENT_RECOVERY_TRANSITION_CONFLICT" };
  }
  return { safe: true, resolved: 1, clientOrderId: intent.clientOrderId, positionId: storedId };
}
