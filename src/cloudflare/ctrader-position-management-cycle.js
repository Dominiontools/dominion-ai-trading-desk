import { classifyPartialClose, planPartialClose } from "./ctrader-risk.js";
import { saveCTraderManagedPosition, clearCTraderManagedPosition } from "./ctrader-managed-position-store.js";
import { appendCTraderEngineEvent } from "./ctrader-execution-recovery-store.js";

const MAX_QUOTE_AGE_SECONDS = 10;

function number(value) { return Number(value); }
function idOf(position) { return String(position?.positionId ?? ""); }
function volumeOf(position) { return number(position?.tradeData?.volume ?? position?.volume); }
function sideOf(position) {
  const side = number(position?.tradeData?.tradeSide);
  return side === 1 ? "BUY" : side === 2 ? "SELL" : String(position?.side ?? "");
}
function symbolIdOf(position) { return number(position?.tradeData?.symbolId ?? position?.symbolId); }
function isProtected(position) {
  return number(position?.stopLoss) > 0 && number(position?.takeProfit) > 0;
}
function requirePosition(position, saved) {
  if (!position || !saved || !/^\d{1,30}$/.test(idOf(position)) ||
      idOf(position) !== String(saved.positionId) ||
      !["BUY", "SELL"].includes(sideOf(position)) ||
      !(volumeOf(position) > 0) || !(symbolIdOf(position) > 0)) {
    throw new Error("EXACT_MANAGED_BROKER_POSITION_REQUIRED");
  }
}
async function reconcile(session, positionId) {
  const state = await session.reconcile();
  if (!Array.isArray(state?.positions)) throw new Error("BROKER_POSITION_RECONCILIATION_INVALID");
  return state.positions.find((item) => idOf(item) === String(positionId)) ?? null;
}
async function closeAndVerify(session, positionId, volume) {
  try { await session.closePosition(Number(positionId), volume); }
  catch { /* A close response failure is not proof the broker rejected the request. */ }
  const remaining = await reconcile(session, positionId);
  return remaining ? { closed: false, remaining } : { closed: true, remaining: null };
}
function eventPayload(status, positionId, extra = {}) {
  return { status, positionId: String(positionId), mode: "DEMO_ONLY", ...extra };
}

/**
 * Manages only the exact D1-recorded cTrader demo position. Every close/amend
 * is followed by broker reconciliation; uncertain outcomes remain persisted.
 */
export async function manageCTraderDemoPosition({
  db, session, accountId, savedPosition, brokerPosition, symbol,
  nowMs = Date.now(), dailyStopReached = false, oppositeSignal = null,
  services = {}
}) {
  const api = {
    persist: (id, position, management, timestamp) => saveCTraderManagedPosition(db, {
      accountId: id, brokerPosition: position, management, nowMs: timestamp
    }),
    clear: (id, positionId) => clearCTraderManagedPosition(db, id, positionId),
    recordEvent: (id, eventType, event, timestamp) => appendCTraderEngineEvent(db, {
      accountId: id, eventType, event, nowMs: timestamp
    }),
    ...services
  };
  if (!db && (!services.persist || !services.clear || !services.recordEvent)) {
    throw new Error("D1 persistence or complete test services are required.");
  }
  const positionId = String(savedPosition?.positionId ?? "");
  requirePosition(brokerPosition, savedPosition);
  const management = savedPosition.management ?? {};
  if (management.side !== sideOf(brokerPosition) ||
      String(management.symbol ?? "") === "" ||
      !(number(management.entryPrice) > 0) ||
      !(number(management.initialRiskDistance) > 0) ||
      !(number(management.target2R) > 0) ||
      !(number(management.target3R) > 0) ||
      typeof management.partialTaken !== "boolean" ||
      typeof management.breakEvenSet !== "boolean") {
    throw new Error("MANAGED_POSITION_METADATA_INVALID");
  }

  const finishFlat = async (status, extra = {}) => {
    const result = eventPayload(status, positionId, extra);
    await api.clear(accountId, positionId);
    await api.recordEvent(accountId, status, result, nowMs);
    return { safe: true, ...result, brokerConfirmedFlat: true };
  };
  const closeAndFinish = async (status, volume, extra = {}) => {
    const result = await closeAndVerify(session, positionId, volume);
    if (result.closed) return finishFlat(status, extra);
    const pending = eventPayload(status + "_PENDING", positionId, {
      remainingVolume: volumeOf(result.remaining), ...extra
    });
    await api.recordEvent(accountId, status + "_PENDING", pending, nowMs);
    return { safe: false, ...pending, brokerConfirmedFlat: false };
  };

  let current = await reconcile(session, positionId);
  if (!current) return finishFlat("BROKER_POSITION_ALREADY_CLOSED");
  requirePosition(current, savedPosition);
  if (dailyStopReached || management.emergencyClosePending === true) {
    return closeAndFinish(dailyStopReached ? "DAILY_STOP_CLOSE_CONFIRMED" : "EMERGENCY_CLOSE_CONFIRMED",
      volumeOf(current));
  }
  if (!isProtected(current)) {
    return closeAndFinish("UNPROTECTED_POSITION_CLOSE_CONFIRMED", volumeOf(current));
  }
  if (!symbol || number(symbol.symbolId) !== symbolIdOf(current)) {
    return { safe: false, status: "MANAGED_POSITION_SYMBOL_DETAILS_MISSING", positionId, mode: "DEMO_ONLY" };
  }

  const spot = await session.spot(symbolIdOf(current));
  const bid = number(spot?.bid) / 100000;
  const ask = number(spot?.ask) / 100000;
  const quoteTimestamp = number(spot?.timestamp);
  const quoteAgeSeconds = (nowMs - quoteTimestamp) / 1000;
  if (!(bid > 0) || !(ask >= bid) || !Number.isFinite(quoteAgeSeconds) ||
      quoteAgeSeconds < 0 || quoteAgeSeconds > MAX_QUOTE_AGE_SECONDS) {
    return { safe: false, status: "POSITION_REMAINS_PROTECTED_STALE_QUOTE", positionId,
      quoteAgeSeconds, mode: "DEMO_ONLY" };
  }

  const side = management.side;
  const currentPrice = side === "BUY" ? bid : ask;
  const reached3R = side === "BUY"
    ? currentPrice >= number(management.target3R)
    : currentPrice <= number(management.target3R);
  if (reached3R) return closeAndFinish("TAKE_PROFIT_3R_EXIT_CONFIRMED", volumeOf(current));

  if (oppositeSignal && oppositeSignal !== side) {
    return closeAndFinish("OPPOSITE_SIGNAL_EXIT_CONFIRMED", volumeOf(current), { oppositeSignal });
  }

  const reached2R = side === "BUY"
    ? currentPrice >= number(management.target2R)
    : currentPrice <= number(management.target2R);
  if (!management.partialTaken && reached2R) {
    const minVolume = number(management.minVolume ?? symbol.minVolume);
    const stepVolume = number(management.stepVolume ?? symbol.stepVolume);
    const plan = planPartialClose({
      currentVolume: volumeOf(current), minVolume, stepVolume,
      pendingTargetVolume: number(management.partialClosePendingTargetVolume ?? 0)
    });
    if (plan.action === "FULL_CLOSE") {
      return closeAndFinish("TAKE_PROFIT_2R_FULL_EXIT_CONFIRMED", volumeOf(current));
    }

    const pendingManagement = {
      ...management,
      partialClosePendingTargetVolume: plan.requestedVolume
    };
    await api.persist(accountId, current, pendingManagement, nowMs);
    try { await session.closePosition(Number(positionId), plan.requestedVolume); }
    catch { /* Reconcile before deciding whether any action is still needed. */ }
    current = await reconcile(session, positionId);
    if (!current) return finishFlat("POSITION_CLOSED_DURING_2R_SCALE_OUT");
    const remainingVolume = volumeOf(current);
    const closeResult = classifyPartialClose({
      originalVolume: volumeOf(brokerPosition),
      remainingVolume,
      requestedCloseVolume: plan.requestedVolume,
      stepVolume,
      minVolume
    });
    if (closeResult.status === "PARTIAL_CLOSE_INCOMPLETE") {
      const incomplete = {
        ...pendingManagement,
        partialClosePendingTargetVolume: closeResult.outstandingVolume
      };
      await api.persist(accountId, current, incomplete, nowMs);
      const result = eventPayload("PARTIAL_TAKE_PROFIT_CLOSE_PENDING", positionId, {
        remainingVolume, outstandingCloseVolume: closeResult.outstandingVolume
      });
      await api.recordEvent(accountId, result.status, result, nowMs);
      return { safe: false, ...result };
    }
    if (closeResult.status === "REMAINDER_BELOW_MINIMUM") {
      const result = eventPayload("PARTIAL_TAKE_PROFIT_REMAINDER_REQUIRES_REVIEW", positionId, {
        remainingVolume
      });
      await api.persist(accountId, current, {
        ...pendingManagement, partialClosePendingTargetVolume: closeResult.outstandingVolume
      }, nowMs);
      await api.recordEvent(accountId, result.status, result, nowMs);
      return { safe: false, ...result };
    }
    if (!isProtected(current)) {
      return closeAndFinish("PARTIAL_CLOSE_UNPROTECTED_REMAINDER_FLATTENED", remainingVolume);
    }

    const digits = number(symbol.digits);
    const breakEven = Number(number(management.entryPrice).toFixed(digits));
    try { await session.amendProtection(Number(positionId), breakEven, number(management.target3R)); }
    catch { /* Verify broker state below; never assume the amend succeeded. */ }
    current = await reconcile(session, positionId);
    if (!current) return finishFlat("POSITION_CLOSED_DURING_PROTECTION_UPDATE");
    const breakEvenVerified = Math.abs(number(current.stopLoss) - breakEven) <= 10 ** -digits &&
      number(current.takeProfit) > 0;
    const updated = {
      ...management,
      partialTaken: true,
      partialClosePendingTargetVolume: 0,
      breakEvenSet: breakEvenVerified
    };
    await api.persist(accountId, current, updated, nowMs);
    const status = breakEvenVerified
      ? "PARTIAL_TAKE_PROFIT_2R_AND_BREAKEVEN_CONFIRMED"
      : "PARTIAL_TAKE_PROFIT_2R_CONFIRMED";
    const result = eventPayload(status, positionId, {
      closedVolume: closeResult.closedVolume,
      remainingVolume: volumeOf(current),
      breakEvenSet: breakEvenVerified
    });
    await api.recordEvent(accountId, status, result, nowMs);
    return { safe: true, ...result };
  }

  const favorableMove = side === "BUY"
    ? currentPrice - number(management.entryPrice)
    : number(management.entryPrice) - currentPrice;
  if (!management.breakEvenSet && favorableMove >= number(management.initialRiskDistance)) {
    const digits = number(symbol.digits);
    const breakEven = Number(number(management.entryPrice).toFixed(digits));
    try { await session.amendProtection(Number(positionId), breakEven, number(management.target3R)); }
    catch { /* Broker reconciliation decides whether the amendment succeeded. */ }
    current = await reconcile(session, positionId);
    if (!current) return finishFlat("POSITION_CLOSED_DURING_BREAKEVEN_UPDATE");
    const verified = Math.abs(number(current.stopLoss) - breakEven) <= 10 ** -digits &&
      number(current.takeProfit) > 0;
    const updated = { ...management, breakEvenSet: verified };
    await api.persist(accountId, current, updated, nowMs);
    const status = verified ? "BREAKEVEN_STOP_CONFIRMED" : "BREAKEVEN_UPDATE_PENDING";
    const result = eventPayload(status, positionId);
    await api.recordEvent(accountId, status, result, nowMs);
    return { safe: verified, ...result };
  }

  return {
    safe: true, status: "POSITION_OPEN_PROTECTED", positionId,
    currentPrice, stopLoss: number(current.stopLoss), takeProfit: number(current.takeProfit),
    partialTaken: management.partialTaken, breakEvenSet: management.breakEvenSet,
    mode: "DEMO_ONLY"
  };
}
