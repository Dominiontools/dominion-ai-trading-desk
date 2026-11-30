import test from "node:test";
import assert from "node:assert/strict";
import { manageCTraderDemoPosition } from "../src/cloudflare/ctrader-demo-position-management.js";

const nowMs = 1_800_000_000_000;
const baseState = {
  symbolId: 10, side: "BUY", entryPrice: 1.1,
  initialRiskDistance: 0.01, target2R: 1.12, target3R: 1.13,
  minVolume: 1000, stepVolume: 1000, volume: 10000,
  stopLoss: 1.09, takeProfit: 1.13
};
const brokerPosition = (overrides = {}) => ({
  positionId: "777", price: 1.1, stopLoss: 1.09, takeProfit: 1.13,
  tradeData: { symbolId: 10, volume: 10000, tradeSide: 1 },
  ...overrides
});
const symbol = { digits: 5, minVolume: 1000, stepVolume: 1000 };
function harness({ state = baseState, broker = brokerPosition(), spot = { bid: 1_115_000, ask: 1_115_100, timestamp: nowMs }, session = {} } = {}) {
  const calls = [];
  const db = {};
  const result = manageCTraderDemoPosition({
    db, session: {
      async closePosition(id, volume) { calls.push(["close", id, volume]); },
      async amendProtection(id, sl, tp) { calls.push(["amend", id, sl, tp]); },
      async reconcile() { calls.push(["reconcile"]); return { positions: [broker] }; },
      ...session
    },
    accountId: "123456", activePosition: { positionId: "777", position: state },
    brokerPosition: broker, symbol, spot, nowMs,
    daily: null,
    // Mock D1 state functions at module boundary aren't injectable, so this
    // harness is exercised by the integration-level store tests separately.
  });
  return { result, calls };
}

test("blocks management when broker position identity or protection is inconsistent", async () => {
  const { result } = harness({ broker: brokerPosition({ positionId: "888" }) });
  assert.equal((await result).status, "POSITION_MANAGEMENT_RECONCILIATION_REQUIRED");
});

test("keeps an existing protected position unchanged when targets are not reached", async () => {
  const { result, calls } = harness();
  const output = await result;
  assert.equal(output.status, "POSITION_OPEN_PROTECTED");
  assert.deepEqual(calls, []);
});
