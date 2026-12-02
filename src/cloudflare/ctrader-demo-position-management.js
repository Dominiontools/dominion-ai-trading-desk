import {
  classifyPartialClose,
  planPartialClose
} from "./ctrader-risk.js";
import { closeAndVerify } from "./ctrader-close.js";
import {
  appendCTraderEngineEvent,
  clearCTraderActivePosition,
  saveCTraderActivePosition
} from "./ctrader-execution-recovery-store.js";

function num(value) { return Number(value); }
function positionFrom(snapshot) { return snapshot?.position ?? snapshot ?? {}; }

async function record(db, accountId, eventType, event, nowMs) {
  await appendCTraderEngineEvent(db, { accountId, eventType, event, nowMs });
}

async function persist(db, accountId, positionId, state, nowMs) {
  await saveCTraderActivePosition(db, {
    accountId, positionId, position: state, nowMs
  });
}

async function closeFully({ db, session, accountId, positionId, volume, state, reason, nowMs }) {
  const result = await closeAndVerify(session, positionId, volume);
  if (result.closed) {
    await clearCTraderActivePosition(db, accountId, positionId);
    await record(db, accountId, "POSITION_CLOSE_CONFIRMED", {
      positionId, reason, brokerConfirmed: true
    }, nowMs);
    return { safe: true, status: "POSITION_CLOSE_CONFIRMED", positionId, reason, brokerConfirmed: true };
  }
  const updated = { ...state, volume: result.remainingVolume, remainingVolume: result.remainingVolume };
  await persist(db, accountId, positionId, updated, nowMs);
  await record(db, accountId, "POSITION_CLOSE_PENDING", {
    positionId, reason, remainingVolume: result.remainingVolume
  }, nowMs);
  return { safe: false, status: "POSITION_CLOSE_PENDING", positionId, reason, remainingVolume: result.remainingVolume };
}

/**
 * Manage one already-reconciled cTrader demo position. Every close or
 * protection change is followed by a broker snapshot; durable state is only
 * advanced after the snapshot proves the result.
 */
export async function manageCTraderDemoPosition({
  db, session, accountId, activePosition, brokerPosition,
  symbol, spot, daily = null, dailyLossLimitPct = 2, nowMs = Date.now()
}) {
  const positionId = String(activePosition?.positionId ?? "");
  const state = positionFrom(activePosition);
  const trade = brokerPosition?.tradeData ?? {};
  const numericPositionId = Number(positionId);
  if (!/^\d{1,30}$/.test(positionId) || !Number.isSafeInteger(numericPositionId) || numericPositionId <= 0 ||
      String(brokerPosition?.positionId ?? "") !== positionId ||
      !["BUY", "SELL"].includes(state.side) ||
      num(trade.volume) <= 0 || num(trade.symbolId) !== num(state.symbolId) ||
      (state.emergencyClosePending !== true &&
        (num(brokerPosition.stopLoss) <= 0 || num(brokerPosition.takeProfit) <= 0))) {
    return { safe: false, status: "POSITION_MANAGEMENT_RECONCILIATION_REQUIRED", positionId };
  }
  const volume = num(trade.volume);
  const entryPrice = num(brokerPosition.price ?? state.entryPrice);
  const initialRiskDistance = num(state.initialRiskDistance);
  const target2R = num(state.target2R);
  const target3R = num(state.target3R ?? state.takeProfit);
  if (!(entryPrice > 0) || !(initialRiskDistance > 0) ||
      !(target2R > 0) || !(target3R > 0)) {
    return { safe: false, status: "POSITION_MANAGEMENT_STATE_INCOMPLETE", positionId };
  }

  if (state.emergencyClosePending === true) {
    return closeFully({
      db, session, accountId, positionId, volume, state,
      reason: "RESUME_EMERGENCY_CLOSE", nowMs
    });
  }

  const bid = num(spot?.bid) / 100000;
  const ask = num(spot?.ask) / 100000;
  const quoteTimestamp = num(spot?.timestamp);
  const quoteAge = (nowMs - quoteTimestamp) / 1000;
  if (!(bid > 0) || !(ask >= bid) || quoteAge < 0 || quoteAge > 10) {
    return { safe: false, status: "POSITION_OPEN_PROTECTED_STALE_QUOTE", positionId, quoteAgeSeconds: quoteAge };
  }
  const currentPrice = state.side === "BUY" ? bid : ask;
  const favorableMove = state.side === "BUY" ? currentPrice - entryPrice : entryPrice - currentPrice;
  const commission = num(state.estimatedRoundTripCommission ?? 0);
  if (daily && Number.isFinite(daily.dailyNetPnl) && Number.isFinite(daily.startingEquity) &&
      daily.startingEquity > 0) {
    const unrealized = (state.side === "BUY" ? currentPrice - entryPrice : entryPrice - currentPrice) *
      (volume / 100) - commission;
    const lossFraction = Math.max(0, -(daily.dailyNetPnl + unrealized) / daily.startingEquity);
    if (lossFraction >= dailyLossLimitPct / 100) {
      return closeFully({
        db, session, accountId, positionId, volume, state,
        reason: "DAILY_LOSS_LIMIT_WITH_UNREALIZED_PNL", nowMs
      });
    }
  }

  const reached3R = state.side === "BUY" ? currentPrice >= target3R : currentPrice <= target3R;
  if (reached3R) {
    return closeFully({
      db, session, accountId, positionId, volume, state,
      reason: "THREE_R_TARGET_REACHED", nowMs
    });
  }

  const reached2R = state.side === "BUY" ? currentPrice >= target2R : currentPrice <= target2R;
  if (!state.partialTaken && reached2R) {
    const minVolume = num(state.minVolume ?? symbol.minVolume);
    const stepVolume = num(state.stepVolume ?? symbol.stepVolume);
    const plan = planPartialClose({
      currentVolume: volume, minVolume, stepVolume,
      pendingTargetVolume: num(state.partialClosePendingTargetVolume ?? 0)
    });
    if (plan.action === "FULL_CLOSE") {
      return closeFully({
        db, session, accountId, positionId, volume, state,
        reason: "MINIMUM_VOLUME_PREVENTS_PARTIAL_SCALE_OUT", nowMs
      });
    }

    const pendingState = { ...state, partialClosePendingTargetVolume: plan.requestedVolume };
    await persist(db, accountId, positionId, pendingState, nowMs);
    let closeError = null;
    try { await session.closePosition(Number(positionId), plan.requestedVolume); }
    catch (error) { closeError = error instanceof Error ? error.name : "UnknownError"; }
    const snapshot = await session.reconcile();
    const remaining = snapshot.positions.find(item => String(item.positionId) === positionId);
    if (!remaining) {
      await clearCTraderActivePosition(db, accountId, positionId);
      await record(db, accountId, "PARTIAL_CLOSE_POSITION_FLAT", {
        positionId, closeError, brokerConfirmed: true
      }, nowMs);
      return { safe: true, status: "POSITION_CLOSED_DURING_PARTIAL_EXIT", positionId };
    }
    const remainingVolume = num(remaining.tradeData?.volume);
    const classified = classifyPartialClose({
      originalVolume: volume, remainingVolume,
      requestedCloseVolume: plan.requestedVolume, stepVolume, minVolume
    });
    if (classified.status === "PARTIAL_CLOSE_INCOMPLETE" ||
        classified.status === "REMAINDER_BELOW_MINIMUM") {
      const updated = {
        ...pendingState,
        volume: remainingVolume,
        remainingVolume,
        partialClosePendingTargetVolume: classified.outstandingVolume
      };
      await persist(db, accountId, positionId, updated, nowMs);
      await record(db, accountId, "PARTIAL_CLOSE_REQUIRES_RECONCILIATION", {
        positionId, classification: classified.status,
        outstandingVolume: classified.outstandingVolume, closeError
      }, nowMs);
      return {
        safe: false,
        status: classified.status === "REMAINDER_BELOW_MINIMUM"
          ? "PARTIAL_CLOSE_REMAINDER_BELOW_MINIMUM"
          : "PARTIAL_CLOSE_INCOMPLETE",
        positionId, remainingVolume, outstandingVolume: classified.outstandingVolume
      };
    }

    if (!(num(remaining.stopLoss) > 0) || !(num(remaining.takeProfit) > 0)) {
      const emergency = await closeAndVerify(session, positionId, remainingVolume);
      if (emergency.closed) {
        await clearCTraderActivePosition(db, accountId, positionId);
        await record(db, accountId, "UNPROTECTED_REMAINDER_FLATTENED", { positionId }, nowMs);
        return { safe: true, status: "UNPROTECTED_REMAINDER_FLATTENED", positionId };
      }
      const updated = {
        ...pendingState, volume: emergency.remainingVolume,
        remainingVolume: emergency.remainingVolume, emergencyClosePending: true
      };
      await persist(db, accountId, positionId, updated, nowMs);
      return { safe: false, status: "EMERGENCY_CLOSE_PENDING", positionId, remainingVolume: emergency.remainingVolume };
    }

    const digits = num(symbol.digits);
    const breakEven = Number(entryPrice.toFixed(digits));
    let afterAmend = remaining;
    try {
      await session.amendProtection(Number(positionId), breakEven, target3R);
      const verified = await session.reconcile();
      afterAmend = verified.positions.find(item => String(item.positionId) === positionId) ?? null;
    } catch {
      // The last broker-confirmed protection remains authoritative.
    }
    const breakEvenSet = Boolean(afterAmend &&
      num(afterAmend.stopLoss) > 0 &&
      Math.abs(num(afterAmend.stopLoss) - breakEven) <= 10 ** -digits &&
      num(afterAmend.takeProfit) > 0);
    const finalVolume = num(afterAmend?.tradeData?.volume ?? remainingVolume);
    const updated = {
      ...pendingState, volume: finalVolume, remainingVolume: finalVolume,
      partialTaken: true, partialClosePendingTargetVolume: 0,
      breakEvenSet, breakEvenPrice: breakEven,
      stopLoss: num(afterAmend?.stopLoss ?? remaining.stopLoss),
      takeProfit: num(afterAmend?.takeProfit ?? remaining.takeProfit),
      partialClosedAt: new Date(nowMs).toISOString()
    };
    await persist(db, accountId, positionId, updated, nowMs);
    await record(db, accountId, "PARTIAL_CLOSE_CONFIRMED", {
      positionId, closedVolume: classified.closedVolume,
      remainingVolume: finalVolume, breakEvenSet
    }, nowMs);
    return {
      safe: true,
      status: breakEvenSet ? "PARTIAL_CLOSE_AND_BREAKEVEN_CONFIRMED" : "PARTIAL_CLOSE_CONFIRMED",
      positionId, closedVolume: classified.closedVolume,
      remainingVolume: finalVolume, breakEvenSet
    };
  }

  if (state.breakEvenSet !== true && favorableMove >= initialRiskDistance) {
    const digits = num(symbol.digits);
    const breakEven = Number(entryPrice.toFixed(digits));
    try { await session.amendProtection(Number(positionId), breakEven, target3R); }
    catch { /* Verify broker state below; request errors are ambiguous. */ }
    const snapshot = await session.reconcile();
    const verified = snapshot.positions.find(item => String(item.positionId) === positionId);
    const confirmed = Boolean(verified && num(verified.stopLoss) > 0 &&
      Math.abs(num(verified.stopLoss) - breakEven) <= 10 ** -digits &&
      num(verified.takeProfit) > 0);
    if (!confirmed) {
      return { safe: false, status: "BREAKEVEN_UPDATE_NOT_CONFIRMED", positionId };
    }
    const updated = {
      ...state, volume: num(verified.tradeData?.volume ?? volume),
      breakEvenSet: true, breakEvenPrice: breakEven,
      stopLoss: num(verified.stopLoss), takeProfit: num(verified.takeProfit)
    };
    await persist(db, accountId, positionId, updated, nowMs);
    await record(db, accountId, "BREAKEVEN_PROTECTION_CONFIRMED", { positionId, breakEven }, nowMs);
    return { safe: true, status: "BREAKEVEN_PROTECTION_CONFIRMED", positionId };
  }

  return {
    safe: true, status: "POSITION_OPEN_PROTECTED", positionId,
    currentPrice, stopLoss: num(brokerPosition.stopLoss),
    takeProfit: num(brokerPosition.takeProfit),
    partialTaken: state.partialTaken === true,
    breakEvenSet: state.breakEvenSet === true
  };
}
