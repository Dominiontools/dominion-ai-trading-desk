import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCTraderDemoStrategyCycle } from "../src/cloudflare/ctrader-demo-strategy-cycle.js";

const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
const config = {
  environment: "demo", enabled: true, profile: "intraday",
  scoreThreshold: 6, useSessionFilter: true,
  riskPerTradePct: 0.5, dailyLossLimitPct: 2,
  symbols: ["EURUSD"]
};

function session(overrides = {}) {
  return {
    trader: async () => ({ moneyDigits: 2, balance: 100000, depositAssetId: 1 }),
    reconcile: async () => ({ positions: [], orders: [] }),
    symbols: async () => [{ symbolName: "EURUSD", symbolId: 10, quoteAssetId: "1", enabled: true }],
    assets: async () => [{ assetId: 1, name: "USD" }],
    deals: async () => ({ deals: [], hasMore: false }),
    cashFlows: async () => [],
    symbolDetails: async () => ({
      symbolId: 10, digits: 5, tradingMode: 0, distanceSetIn: 1,
      slDistance: 0, tpDistance: 0
    }),
    spot: async () => ({ bid: 110000, ask: 110002, timestamp: nowMs }),
    trendbars: async () => [],
    expectedMargin: async () => ({ margins: [{ volume: 1000, buyMargin: 1000, sellMargin: 1000 }], moneyDigits: 2 }),
    ...overrides
  };
}

test("strategy cycle refuses to evaluate a new entry while a broker position is open", async () => {
  const result = await evaluateCTraderDemoStrategyCycle({
    session: session({ reconcile: async () => ({ positions: [{ positionId: "99" }], orders: [] }) }),
    config, nowMs
  });
  assert.equal(result.safe, false);
  assert.equal(result.reason, "OPEN_POSITION_REQUIRES_RECONCILIATION_AND_MANAGEMENT");
});

test("strategy cycle blocks pending broker orders before reading market signals", async () => {
  const result = await evaluateCTraderDemoStrategyCycle({
    session: session({ reconcile: async () => ({ positions: [], orders: [{ orderId: "4" }] }) }),
    config, nowMs
  });
  assert.equal(result.safe, false);
  assert.equal(result.reason, "PENDING_BROKER_ORDER");
});

test("strategy cycle requires complete daily history and USD deposit asset", async () => {
  const wrongAsset = await evaluateCTraderDemoStrategyCycle({
    session: session({ assets: async () => [{ assetId: 1, name: "EUR" }] }),
    config, nowMs
  });
  assert.equal(wrongAsset.reason, "USD_DEPOSIT_ACCOUNT_REQUIRED_FOR_INITIAL_RISK_MODEL");

  const incomplete = await evaluateCTraderDemoStrategyCycle({
    session: session({ deals: async () => ({ deals: [], hasMore: true }) }),
    config, nowMs
  });
  assert.equal(incomplete.reason, "DAILY_DEAL_HISTORY_INCOMPLETE");
});

test("strategy cycle evaluates configured markets and returns no-entry when there is no signal", async () => {
  const result = await evaluateCTraderDemoStrategyCycle({ session: session(), config, nowMs });
  assert.equal(result.safe, true);
  assert.equal(result.status, "NO_QUALIFYING_SIGNAL");
  assert.deepEqual(result.symbolsChecked, ["EURUSD"]);
  assert.equal(result.equity, 1000);
});
