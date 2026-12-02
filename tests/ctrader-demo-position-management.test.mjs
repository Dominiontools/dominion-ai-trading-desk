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
function harness({ state = baseState, broker = brokerPosition(), activePositionId = "777", spot = { bid: 110_500, ask: 110_510, timestamp: nowMs }, session = {} } = {}) {
  const calls = [];
  const db = {};
  const result = manageCTraderDemoPosition({
    db, session: {
      async closePosition(id, volume) { calls.push(["close", id, volume]); },
      async amendProtection(id, sl, tp) { calls.push(["amend", id, sl, tp]); },
      async reconcile() { calls.push(["reconcile"]); return { positions: [broker] }; },
      ...session
    },
    accountId: "123456", activePosition: { positionId: activePositionId, position: state },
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

test("blocks unsafe int64 position IDs before any broker management action", async () => {
  const unsafeId = "9007199254740993";
  const { result, calls } = harness({
    broker: brokerPosition({ positionId: unsafeId }),
    activePositionId: unsafeId,
    state: baseState
  });
  const output = await result;
  assert.equal(output.status, "POSITION_MANAGEMENT_RECONCILIATION_REQUIRED");
  assert.deepEqual(calls, []);
});

test("keeps an existing protected position unchanged when targets are not reached", async () => {
  const { result, calls } = harness();
  const output = await result;
  assert.equal(output.status, "POSITION_OPEN_PROTECTED");
  assert.deepEqual(calls, []);
});

function fakeD1() {
  return {
    prepare() {
      return {
        bind() {
          return {
            async run() { return { meta: { changes: 1 } }; }
          };
        }
      };
    }
  };
}

test("resumes an emergency flatten when broker protection is missing", async () => {
  const broker = brokerPosition({ stopLoss: null, takeProfit: null });
  const calls = [];
  const result = await manageCTraderDemoPosition({
    db: fakeD1(),
    session: {
      async closePosition(id, volume) { calls.push(["close", id, volume]); },
      async reconcile() { return { positions: [] }; }
    },
    accountId: "123456",
    activePosition: {
      positionId: "777",
      position: { ...baseState, emergencyClosePending: true }
    },
    brokerPosition: broker,
    symbol,
    spot: { bid: 110_000, ask: 110_010, timestamp: nowMs },
    nowMs
  });
  assert.equal(result.status, "POSITION_CLOSE_CONFIRMED");
  assert.equal(result.brokerConfirmed, true);
  assert.deepEqual(calls, [["close", 777, 10000]]);
});

test("moves stop to break-even only after broker confirms the protection amendment", async () => {
  const broker = brokerPosition();
  const calls = [];
  const result = await manageCTraderDemoPosition({
    db: fakeD1(),
    session: {
      async amendProtection(id, stop, target) {
        calls.push(["amend", id, stop, target]);
        broker.stopLoss = stop;
        broker.takeProfit = target;
      },
      async reconcile() { return { positions: [broker] }; }
    },
    accountId: "123456",
    activePosition: { positionId: "777", position: baseState },
    brokerPosition: broker,
    symbol,
    spot: { bid: 111_500, ask: 111_510, timestamp: nowMs },
    nowMs
  });
  assert.equal(result.status, "BREAKEVEN_PROTECTION_CONFIRMED");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], 1.1);
});

test("persists a 2R scale-out target before closing and verifies the remainder", async () => {
  const broker = brokerPosition();
  const calls = [];
  const result = await manageCTraderDemoPosition({
    db: fakeD1(),
    session: {
      async closePosition(id, volume) {
        calls.push(["close", id, volume]);
        broker.tradeData.volume -= volume;
      },
      async amendProtection(id, stop, target) {
        calls.push(["amend", id, stop, target]);
        broker.stopLoss = stop;
        broker.takeProfit = target;
      },
      async reconcile() { return { positions: [broker] }; }
    },
    accountId: "123456",
    activePosition: { positionId: "777", position: baseState },
    brokerPosition: broker,
    symbol,
    spot: { bid: 112_000, ask: 112_010, timestamp: nowMs },
    nowMs
  });
  assert.equal(result.status, "PARTIAL_CLOSE_AND_BREAKEVEN_CONFIRMED");
  assert.equal(result.closedVolume, 5000);
  assert.equal(result.remainingVolume, 5000);
  assert.deepEqual(calls.map(call => call[0]), ["close", "amend"]);
});

test("confirms a 3R exit only after broker reconciliation shows the position is flat", async () => {
  const broker = brokerPosition();
  const calls = [];
  const result = await manageCTraderDemoPosition({
    db: fakeD1(),
    session: {
      async closePosition(id, volume) { calls.push(["close", id, volume]); },
      async reconcile() { return { positions: [] }; }
    },
    accountId: "123456",
    activePosition: { positionId: "777", position: baseState },
    brokerPosition: broker,
    symbol,
    spot: { bid: 113_500, ask: 113_510, timestamp: nowMs },
    nowMs
  });
  assert.equal(result.status, "POSITION_CLOSE_CONFIRMED");
  assert.equal(result.brokerConfirmed, true);
  assert.equal(calls.length, 1);
});
