import { calculateDailyRisk, moneyScale, sizeVolume } from "./ctrader-risk.js";
import { evaluateConfluence, TIMEFRAME_PROFILES } from "./ctrader-strategy.js";
import { trendbarsToCandles } from "./ctrader-demo-session.js";

const MAX_SPREAD_BPS = 20;
const MAX_SLIPPAGE_BPS = 15;
const MAX_QUOTE_AGE_SECONDS = 10;
const MAX_MARGIN_FRACTION = 0.5;

function numeric(value) {
  return Number(value);
}

function normalizeSymbol(value) {
  return String(value ?? "").replace(/[\s/_.-]/g, "").toUpperCase();
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function validateConfig(config) {
  if (!config || config.environment !== "demo" || config.enabled !== true ||
      !Object.hasOwn(TIMEFRAME_PROFILES, config.profile) ||
      !Number.isInteger(config.scoreThreshold) || config.scoreThreshold < 1 || config.scoreThreshold > 15 ||
      typeof config.useSessionFilter !== "boolean" ||
      !Number.isFinite(config.riskPerTradePct) || config.riskPerTradePct < 0.05 || config.riskPerTradePct > 0.5 ||
      !Number.isFinite(config.dailyLossLimitPct) || config.dailyLossLimitPct < 0.5 || config.dailyLossLimitPct > 2 ||
      !Array.isArray(config.symbols) || config.symbols.length < 1 || config.symbols.length > 20 ||
      config.symbols.some((item) => typeof item !== "string" || !/^[A-Z0-9]{3,20}$/.test(item)) ||
      new Set(config.symbols).size !== config.symbols.length) {
    throw new Error("INVALID_DEMO_STRATEGY_CONFIG");
  }
}

function candidateFor({ requested, light, symbol, spot, executionBars, contextBars, config, now }) {
  const symbolId = numeric(light.symbolId);
  const digits = numeric(symbol.digits);
  const bid = numeric(spot.bid) / 100000;
  const ask = numeric(spot.ask) / 100000;
  const quoteTimestamp = numeric(spot.timestamp);
  if (!(symbolId > 0) || !(digits >= 0) || !(bid > 0) || !(ask >= bid) ||
      !Number.isFinite(quoteTimestamp)) throw new Error("INVALID_CTRADER_SPOT");
  const quoteAgeSeconds = (now.getTime() - quoteTimestamp) / 1000;
  if (quoteAgeSeconds < 0 || quoteAgeSeconds > MAX_QUOTE_AGE_SECONDS) throw new Error("STALE_CTRADER_QUOTE");
  const spreadBps = ((ask - bid) / ((ask + bid) / 2)) * 10000;
  if (spreadBps > MAX_SPREAD_BPS) throw new Error("CTRADER_SPREAD_TOO_WIDE");
  if (numeric(symbol.tradingMode ?? 0) !== 0) throw new Error("CTRADER_SYMBOL_NOT_TRADABLE");
  if (numeric(symbol.distanceSetIn ?? 1) !== 1) throw new Error("UNSUPPORTED_STOP_DISTANCE_UNIT");

  const profile = TIMEFRAME_PROFILES[config.profile];
  const market = requested.startsWith("XAU") ? "GOLD" : "FOREX";
  const setup = evaluateConfluence(
    trendbarsToCandles(requested, market, profile.execution, executionBars, profile.executionSeconds, now.getTime()),
    trendbarsToCandles(requested, market, profile.context, contextBars, profile.contextSeconds, now.getTime()),
    config.profile, now, config.scoreThreshold, config.useSessionFilter
  );
  if (!setup) return null;
  return { symbol: requested, symbolId, symbolDetails: symbol, setup, bid, ask, spreadBps, quoteTimestamp };
}

/**
 * Evaluate the legacy cTrader strategy against a verified, already-authorized
 * demo session. This is intentionally evaluation-only: it never places orders.
 * A separate durable submission/reconciliation stage must consume the preview.
 */
export async function evaluateCTraderDemoStrategyCycle({ session, config, nowMs = Date.now() }) {
  validateConfig(config);
  if (!session || typeof session.reconcile !== "function" || !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    throw new Error("CTRADER_STRATEGY_SESSION_REQUIRED");
  }
  const now = new Date(nowMs);
  const [trader, accountState, symbols, assets] = await Promise.all([
    session.trader(), session.reconcile(), session.symbols(), session.assets()
  ]);
  if (!Array.isArray(accountState?.positions) || !Array.isArray(accountState?.orders) ||
      !Array.isArray(symbols) || !Array.isArray(assets)) {
    throw new Error("CTRADER_ACCOUNT_SNAPSHOT_INCOMPLETE");
  }
  if (accountState.positions.length > 0) {
    return { safe: false, status: "BLOCKED", reason: "OPEN_POSITION_REQUIRES_RECONCILIATION_AND_MANAGEMENT" };
  }
  if (accountState.orders.length > 0) {
    return { safe: false, status: "BLOCKED", reason: "PENDING_BROKER_ORDER" };
  }

  const moneyDigits = numeric(trader.moneyDigits);
  const balance = numeric(trader.balance);
  const assetById = new Map(assets.map((asset) => [String(asset.assetId), String(asset.name ?? "").toUpperCase()]));
  const depositAssetId = String(trader.depositAssetId ?? "");
  if (assetById.get(depositAssetId) !== "USD") {
    return { safe: false, status: "BLOCKED", reason: "USD_DEPOSIT_ACCOUNT_REQUIRED_FOR_INITIAL_RISK_MODEL" };
  }

  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const [deals, cashFlows] = await Promise.all([
    session.deals(dayStart, nowMs), session.cashFlows(dayStart, nowMs)
  ]);
  if (!deals || deals.hasMore === true || !Array.isArray(deals.deals) || !Array.isArray(cashFlows)) {
    return { safe: false, status: "BLOCKED", reason: "DAILY_DEAL_HISTORY_INCOMPLETE" };
  }
  const daily = calculateDailyRisk(balance, moneyDigits, deals.deals, cashFlows);
  const dailyLossLimitFraction = config.dailyLossLimitPct / 100;
  if (daily.dailyLossFraction >= dailyLossLimitFraction) {
    return {
      safe: false, status: "DAILY_STOP", reason: "DAILY_LOSS_LIMIT_REACHED",
      equity: daily.equity, dailyLossPct: daily.dailyLossFraction * 100
    };
  }

  const symbolByName = new Map(symbols.map((item) => [normalizeSymbol(item.symbolName), item]));
  const errors = [];
  const results = await mapWithConcurrency(config.symbols, 4, async (requested) => {
    try {
      const light = symbolByName.get(requested);
      if (!light || light.enabled === false) throw new Error("SYMBOL_NOT_AVAILABLE_OR_DISABLED");
      if (String(light.quoteAssetId ?? "") !== depositAssetId) {
        throw new Error("QUOTE_ASSET_MUST_MATCH_DEPOSIT_CURRENCY");
      }
      const symbolId = numeric(light.symbolId);
      const symbol = await session.symbolDetails(symbolId);
      const profile = TIMEFRAME_PROFILES[config.profile];
      const [spot, executionBars, contextBars] = await Promise.all([
        session.spot(symbolId),
        session.trendbars(symbolId, profile.executionPeriod, 220),
        session.trendbars(symbolId, profile.contextPeriod, 220)
      ]);
      return candidateFor({ requested, light, symbol, spot, executionBars, contextBars, config, now });
    } catch (error) {
      errors.push({ symbol: requested, reason: error instanceof Error ? error.message : "UNKNOWN_SYMBOL_ERROR" });
      return null;
    }
  });

  const candidates = results.filter(Boolean).sort((a, b) => b.setup.score - a.setup.score);
  const best = candidates[0];
  if (!best) {
    return {
      safe: true, status: "NO_QUALIFYING_SIGNAL", profile: config.profile,
      symbolsChecked: config.symbols, symbolErrors: errors.slice(0, 10),
      equity: daily.equity, dailyLossPct: daily.dailyLossFraction * 100,
      daily, candidates: []
    };
  }
  if (best.setup.side === "SELL" && best.symbolDetails.enableShortSelling === false) {
    return { safe: false, status: "BLOCKED", reason: "SHORT_SELLING_DISABLED_FOR_SYMBOL", symbol: best.symbol };
  }

  const entryPrice = best.setup.side === "BUY" ? best.ask : best.bid;
  const digits = numeric(best.symbolDetails.digits);
  const point = 10 ** -digits;
  const slippagePrice = entryPrice * MAX_SLIPPAGE_BPS / 10000;
  const riskDistanceForSizing = best.setup.riskDistance + slippagePrice;
  const target2Distance = 2 * best.setup.riskDistance + 3 * slippagePrice;
  const target3Distance = 3 * best.setup.riskDistance + 4 * slippagePrice;
  const stopLoss = Number((best.setup.side === "BUY"
    ? entryPrice - best.setup.riskDistance : entryPrice + best.setup.riskDistance).toFixed(digits));
  const target2R = Number((best.setup.side === "BUY"
    ? entryPrice + target2Distance : entryPrice - target2Distance).toFixed(digits));
  const takeProfit = Number((best.setup.side === "BUY"
    ? entryPrice + target3Distance : entryPrice - target3Distance).toFixed(digits));
  const minStopDistance = numeric(best.symbolDetails.slDistance ?? 0) * point;
  const minTakeDistance = numeric(best.symbolDetails.tpDistance ?? 0) * point;
  if (Math.abs(entryPrice - stopLoss) < minStopDistance ||
      Math.abs(takeProfit - entryPrice) < minTakeDistance) {
    return { safe: false, status: "BLOCKED", reason: "BROKER_MINIMUM_PROTECTION_DISTANCE_NOT_MET", symbol: best.symbol };
  }
  if (best.setup.side === "BUY" ? !(stopLoss < best.bid && takeProfit > best.ask)
      : !(stopLoss > best.ask && takeProfit < best.bid)) {
    return { safe: false, status: "BLOCKED", reason: "PROTECTIVE_PRICE_DIRECTION_INVALID", symbol: best.symbol };
  }

  const sized = sizeVolume(
    best.symbolDetails, entryPrice * (1 + MAX_SLIPPAGE_BPS / 10000),
    riskDistanceForSizing, daily.equity, config.riskPerTradePct / 100
  );
  const marginResponse = await session.expectedMargin(best.symbolId, sized.volume);
  const marginRow = marginResponse.margins.find((item) => numeric(item.volume) === sized.volume) ??
    marginResponse.margins[0];
  if (!marginRow) return { safe: false, status: "BLOCKED", reason: "EXPECTED_MARGIN_NOT_RETURNED" };
  const marginDigits = numeric(marginResponse.moneyDigits || moneyDigits);
  const margin = numeric(best.setup.side === "BUY" ? marginRow.buyMargin : marginRow.sellMargin) /
    moneyScale(marginDigits);
  if (!Number.isFinite(margin) || margin <= 0 || margin > daily.equity * MAX_MARGIN_FRACTION) {
    return { safe: false, status: "BLOCKED", reason: "MARGIN_GUARD_REJECTED" };
  }
  const riskPct = ((sized.riskAmount + sized.commission) / daily.equity) * 100;
  if (riskPct > config.riskPerTradePct + 1e-8) {
    return { safe: false, status: "BLOCKED", reason: "RISK_LIMIT_REJECTED" };
  }

  return {
    safe: true, status: "ORDER_PRECHECK_PASSED",
    candidate: {
      symbol: best.symbol, symbolId: best.symbolId, side: best.setup.side,
      score: best.setup.score, scoreThreshold: config.scoreThreshold,
      profile: config.profile, entryPrice, stopLoss, target2R, takeProfit,
      target3R: takeProfit, volume: sized.volume, riskAmount: sized.riskAmount,
      estimatedRoundTripCommission: sized.commission, riskPct, margin,
      spreadBps: best.spreadBps, slippageCapBps: MAX_SLIPPAGE_BPS,
      digits,
      minVolume: numeric(best.symbolDetails.minVolume),
      stepVolume: numeric(best.symbolDetails.stepVolume),
      dailyLossPct: daily.dailyLossFraction * 100,
      environment: "demo", liveTradingEnabled: false
    },
    daily
  };
}
