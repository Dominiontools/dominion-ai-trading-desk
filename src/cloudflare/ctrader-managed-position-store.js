import {
  saveCTraderActivePosition,
  readCTraderActivePosition,
  clearCTraderActivePosition
} from "./ctrader-execution-recovery-store.js";

function requireManagement(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !["BUY", "SELL"].includes(value.side) ||
      typeof value.symbol !== "string" || !/^[A-Z0-9]{3,20}$/.test(value.symbol) ||
      !Number.isFinite(Number(value.entryPrice)) || Number(value.entryPrice) <= 0 ||
      !Number.isFinite(Number(value.initialRiskDistance)) || Number(value.initialRiskDistance) <= 0 ||
      !Number.isFinite(Number(value.target2R)) || Number(value.target2R) <= 0 ||
      !Number.isFinite(Number(value.target3R)) || Number(value.target3R) <= 0 ||
      typeof value.partialTaken !== "boolean" ||
      typeof value.breakEvenSet !== "boolean") {
    throw new Error("Complete cTrader position-management metadata is required.");
  }
  return {
    ...value,
    side: value.side,
    symbol: value.symbol,
    entryPrice: Number(value.entryPrice),
    initialRiskDistance: Number(value.initialRiskDistance),
    target2R: Number(value.target2R),
    target3R: Number(value.target3R),
    partialTaken: value.partialTaken,
    breakEvenSet: value.breakEvenSet
  };
}

function brokerSnapshot(position) {
  const tradeData = position?.tradeData ?? {};
  const snapshot = {
    symbolId: Number(tradeData.symbolId ?? position?.symbolId),
    side: Number(tradeData.tradeSide) === 1 ? "BUY" :
      Number(tradeData.tradeSide) === 2 ? "SELL" : position?.side,
    volume: Number(tradeData.volume ?? position?.volume),
    stopLoss: Number(position?.stopLoss),
    takeProfit: Number(position?.takeProfit),
    entryPrice: Number(position?.price ?? position?.entryPrice)
  };
  if (!Number.isFinite(snapshot.symbolId) || snapshot.symbolId <= 0 ||
      !["BUY", "SELL"].includes(snapshot.side) ||
      !Number.isFinite(snapshot.volume) || snapshot.volume <= 0 ||
      !Number.isFinite(snapshot.stopLoss) || snapshot.stopLoss <= 0 ||
      !Number.isFinite(snapshot.takeProfit) || snapshot.takeProfit <= 0 ||
      !Number.isFinite(snapshot.entryPrice) || snapshot.entryPrice <= 0) {
    throw new Error("A broker-confirmed position with SL/TP and volume is required.");
  }
  return snapshot;
}

/**
 * Persist the broker snapshot and strategy-management metadata together.
 * This is the D1 replacement for the legacy active-position blob record.
 */
export async function saveCTraderManagedPosition(db, {
  accountId, brokerPosition, management, nowMs = Date.now()
}) {
  const positionId = String(brokerPosition?.positionId ?? "");
  if (!/^\\d{1,30}$/.test(positionId)) throw new Error("A broker position ID is required.");
  const snapshot = brokerSnapshot(brokerPosition);
  const managed = requireManagement(management);
  if (snapshot.side !== managed.side) throw new Error("Broker position side does not match management state.");
  const record = { ...snapshot, management: managed };
  return saveCTraderActivePosition(db, { accountId, positionId, position: record, nowMs });
}

/** Restore the exact broker position and its durable management plan. */
export async function readCTraderManagedPosition(db, accountId) {
  const saved = await readCTraderActivePosition(db, accountId);
  if (!saved) return null;
  const position = saved.position;
  const management = requireManagement(position.management);
  if (String(position.side) !== management.side ||
      !Number.isFinite(Number(position.symbolId)) ||
      !Number.isFinite(Number(position.volume)) ||
      !Number.isFinite(Number(position.stopLoss)) ||
      !Number.isFinite(Number(position.takeProfit))) {
    throw new Error("Stored cTrader managed position does not match its broker snapshot.");
  }
  return { ...saved, brokerPosition: position, management };
}

/** Clear management state only after the exact broker position is confirmed flat. */
export async function clearCTraderManagedPosition(db, accountId, confirmedPositionId) {
  return clearCTraderActivePosition(db, accountId, confirmedPositionId);
}
