import { confirmCTraderDemoOrderFromBroker } from "./ctrader-order-reconciliation.js";

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function numericId(value) {
  const id = String(value ?? "");
  return /^\\d{1,30}$/.test(id) ? id : "";
}

/**
 * Recover an uncertain submission only from cTrader's exact clientOrderId,
 * complete order details, matching execution deals, and a currently open
 * protected broker position. Incomplete history and partial fills stay blocked.
 */
export async function resolveCTraderIntentFromOrderHistory({
  db, session, accountId, intentRecord, brokerPositions, nowMs = Date.now()
}) {
  if (!session || typeof session.ordersHistory !== "function" ||
      typeof session.orderDetails !== "function" ||
      !Array.isArray(brokerPositions) || !intentRecord ||
      !["SUBMITTED", "UNKNOWN"].includes(intentRecord.state) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_ORDER_RECOVERY_INPUT_INVALID" };
  }
  const intent = intentRecord.intent;
  const clientOrderId = String(intentRecord.clientOrderId ?? "");
  const createdAtMs = Number(intentRecord.createdAt) * 1000;
  const expectedVolume = finitePositive(intent?.volume);
  const expectedSymbolId = finitePositive(intent?.symbolId);
  const expectedSide = intent?.side === "BUY" ? 1 : intent?.side === "SELL" ? 2 : 0;
  const expectedStop = finitePositive(intent?.stopLoss);
  const expectedTarget = finitePositive(intent?.takeProfit);
  if (!/^[A-Za-z0-9_-]{12,64}$/.test(clientOrderId) ||
      !Number.isSafeInteger(createdAtMs) || createdAtMs < 0 ||
      !expectedVolume || !expectedSymbolId || !expectedSide || !expectedStop || !expectedTarget) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_ORDER_INTENT_INCOMPLETE" };
  }

  // Search a bounded window around durable intent creation. Never interpret
  // a truncated history response as proof that an order does not exist.
  const fromTimestamp = Math.max(0, createdAtMs - 60_000);
  const toTimestamp = Math.min(nowMs, createdAtMs + 24 * 60 * 60 * 1000);
  if (toTimestamp < fromTimestamp) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_ORDER_WINDOW_INVALID" };
  }
  const history = await session.ordersHistory(fromTimestamp, toTimestamp);
  if (!history || history.hasMore === true || !Array.isArray(history.orders)) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_ORDER_HISTORY_INCOMPLETE" };
  }
  const matches = history.orders.filter((order) =>
    String(order?.clientOrderId ?? "") === clientOrderId
  );
  if (matches.length !== 1) {
    return {
      safe: false, resolved: 0,
      reason: matches.length > 1 ? "HISTORICAL_ORDER_ID_AMBIGUOUS" : "HISTORICAL_ORDER_NOT_CONFIRMED"
    };
  }

  const listedOrderId = numericId(matches[0].orderId);
  if (!listedOrderId) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_ORDER_ID_INVALID" };
  }
  const details = await session.orderDetails(listedOrderId);
  const order = details?.order;
  const deals = details?.deals;
  if (!order || !Array.isArray(deals) || !deals.length ||
      String(order.orderId ?? "") !== listedOrderId ||
      String(order.clientOrderId ?? "") !== clientOrderId) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_ORDER_DETAILS_INCOMPLETE" };
  }

  const orderVolume = finitePositive(order.volume);
  const executedVolume = finitePositive(order.executedVolume);
  const orderSymbolId = finitePositive(order.symbolId);
  const orderSide = Number(order.tradeSide);
  const executionPrice = finitePositive(order.executionPrice);
  if (orderSymbolId !== expectedSymbolId || orderSide !== expectedSide ||
      orderVolume !== expectedVolume || executedVolume !== expectedVolume || !executionPrice) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_ORDER_NOT_FULLY_FILLED" };
  }

  let filledVolume = 0;
  const positionIds = new Set();
  for (const deal of deals) {
    if (String(deal?.orderId ?? "") !== listedOrderId) {
      return { safe: false, resolved: 0, reason: "HISTORICAL_DEAL_ORDER_MISMATCH" };
    }
    const dealVolume = finitePositive(deal.filledVolume);
    const positionId = numericId(deal.positionId);
    if (!dealVolume || !positionId) {
      return { safe: false, resolved: 0, reason: "HISTORICAL_DEAL_INCOMPLETE" };
    }
    filledVolume += dealVolume;
    positionIds.add(positionId);
  }
  if (filledVolume !== expectedVolume || positionIds.size !== 1) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_DEAL_VOLUME_OR_POSITION_MISMATCH" };
  }

  const positionId = [...positionIds][0];
  const positionMatches = brokerPositions.filter((position) =>
    String(position?.positionId ?? "") === positionId
  );
  if (positionMatches.length !== 1 || brokerPositions.length !== 1) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_FILL_POSITION_NOT_UNIQUELY_OPEN" };
  }
  const brokerPosition = positionMatches[0];
  const trade = brokerPosition.tradeData ?? {};
  if (Number(trade.symbolId) !== expectedSymbolId ||
      Number(trade.tradeSide) !== expectedSide ||
      Number(trade.volume) !== expectedVolume ||
      Number(brokerPosition.stopLoss) !== expectedStop ||
      Number(brokerPosition.takeProfit) !== expectedTarget ||
      Number(brokerPosition.price) !== executionPrice) {
    return { safe: false, resolved: 0, reason: "HISTORICAL_FILL_POSITION_PROTECTION_MISMATCH" };
  }

  const confirmed = await confirmCTraderDemoOrderFromBroker({
    db, accountId, clientOrderId, fromState: intentRecord.state,
    brokerOrder: { ...order, clientOrderId },
    brokerPosition, management: { recoveredFromHistory: true }, nowMs
  });
  if (!confirmed.confirmed || !confirmed.safe) {
    return { safe: false, resolved: 0, reason: confirmed.status ?? "HISTORICAL_FILL_CONFIRMATION_FAILED" };
  }
  return {
    safe: true, resolved: 1, clientOrderId, positionId,
    status: "HISTORICAL_ORDER_AND_PROTECTED_POSITION_CONFIRMED"
  };
}
