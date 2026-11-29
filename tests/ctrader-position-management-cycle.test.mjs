import test from "node:test";
import assert from "node:assert/strict";
import { manageCTraderDemoPosition } from "../src/cloudflare/ctrader-position-management-cycle.js";

const nowMs = 1_800_000_000_000;
const savedPosition = {
  positionId: "88",
  management: {
    side: "BUY", symbol: "EURUSD", entryPrice: 1.1,
    initialRiskDistance: 0.01, target2R: 1.12, target3R: 1.13,
    partialTaken: false, breakEvenSet: false,
    minVolume: 1000, stepVolume: 1000
  }
};
const symbol = { symbolId: 10, digits: 5, minVolume: 1000, stepVolume: 1000 };
function broker({ bid = 1.105, volume = 10000, stopLoss = 1.09, takeProfit = 1.13 } = {}) {
  return {
    positionId: "88", price: 1.1, stopLoss, takeProfit,
    tradeData: { symbolId: 10, tradeSide: 1, volume }
  };
}
function harness({ current = broker(), afterClose = null, afterAmend = null } = {}) {
  const calls = [];
  let state = current;
  const session = {
    async reconcile() { return { positions: state ? [state] : [], orders: [] }; },
    async spot() { return { bid: 110500, ask: 110510, timestamp: nowMs }; },
    async closePosition(id, volume) {
      calls.push(["close", id, volume]);
      state = afterClose === undefined ? null : afterClose;
    },
    async amendProtection(id, sl, tp) {
      calls.push(["amend", id, sl, tp]);
      if (afterAmend) state = afterAmend;
      else if (state) state = { ...state, stopLoss: sl, takeProfit: tp };
    }
  };
  const writes = [];
  const services = {
    async persist(account, position, management) { writes.push(["persist", account, position, management]); },
    async clear(account, id) { writes.push(["clear", account, id]); },
    async recordEvent(account, type, event) { writes.push(["event", account, type, event]); }
  };
  return { session, calls, writes, getState: () => state, services };
}

test("keeps a protected position untouched when no management threshold is reached", async () => {
  const h = harness();
  const result = await manageCTraderDemoPosition({
    session: h.session, accountId: "123", savedPosition,
    brokerPosition: broker(), symbol, nowMs, services: h.services
  });
  assert.equal(result.status, "POSITION_OPEN_PROTECTED");
  assert.equal(h.calls.length, 0);
  assert.equal(h.writes.length, 0);
});

test("moves stop to break-even at 1R and verifies broker confirmation", async () => {
  const h = harness();
  h.session.spot = async () => ({ bid: 111100, ask: 111110, timestamp: nowMs });
  const result = await manageCTraderDemoPosition({
    session: h.session, accountId: "123", savedPosition,
    brokerPosition: broker(), symbol, nowMs, services: h.services
  });
  assert.equal(result.status, "BREAKEVEN_STOP_CONFIRMED");
  assert.deepEqual(h.calls[0], ["amend", 88, 1.1, 1.13]);
  assert.equal(h.writes.some((entry) => entry[0] === "persist"), true);
});

test("takes a single 2R partial close, then verifies break-even protection", async () => {
  const half = broker({ bid: 1.121, volume: 5000 });
  const h = harness({ afterClose: half });
  h.session.spot = async () => ({ bid: 112100, ask: 112110, timestamp: nowMs });
  const result = await manageCTraderDemoPosition({
    session: h.session, accountId: "123", savedPosition,
    brokerPosition: broker(), symbol, nowMs, services: h.services
  });
  assert.equal(result.status, "PARTIAL_TAKE_PROFIT_2R_AND_BREAKEVEN_CONFIRMED");
  assert.deepEqual(h.calls[0], ["close", 88, 5000]);
  assert.deepEqual(h.calls[1], ["amend", 88, 1.1, 1.13]);
  const persisted = h.writes.filter((entry) => entry[0] === "persist").at(-1);
  assert.equal(persisted[3].partialTaken, true);
  assert.equal(persisted[3].breakEvenSet, true);
});

test("closes the exact managed position at 3R and clears only after flat reconciliation", async () => {
  const h = harness();
  h.session.spot = async () => ({ bid: 113100, ask: 113110, timestamp: nowMs });
  const result = await manageCTraderDemoPosition({
    session: h.session, accountId: "123", savedPosition,
    brokerPosition: broker(), symbol, nowMs, services: h.services
  });
  assert.equal(result.status, "TAKE_PROFIT_3R_EXIT_CONFIRMED");
  assert.deepEqual(h.calls[0], ["close", 88, 10000]);
  assert.deepEqual(h.writes.find((entry) => entry[0] === "clear"), ["clear", "123", "88"]);
});

test("does not clear position state when close is not broker-confirmed", async () => {
  const h = harness({ afterClose: broker() });
  h.session.spot = async () => ({ bid: 113100, ask: 113110, timestamp: nowMs });
  const result = await manageCTraderDemoPosition({
    session: h.session, accountId: "123", savedPosition,
    brokerPosition: broker(), symbol, nowMs, services: h.services
  });
  assert.equal(result.status, "TAKE_PROFIT_3R_EXIT_CONFIRMED_PENDING");
  assert.equal(h.writes.some((entry) => entry[0] === "clear"), false);
});

test("blocks stale quotes and preserves broker-side protection", async () => {
  const h = harness();
  h.session.spot = async () => ({ bid: 110500, ask: 110510, timestamp: nowMs - 20000 });
  const result = await manageCTraderDemoPosition({
    session: h.session, accountId: "123", savedPosition,
    brokerPosition: broker(), symbol, nowMs, services: h.services
  });
  assert.equal(result.status, "POSITION_REMAINS_PROTECTED_STALE_QUOTE");
  assert.equal(h.calls.length, 0);
});

test("rejects a different broker position instead of managing it", async () => {
  const h = harness();
  await assert.rejects(manageCTraderDemoPosition({
    session: h.session, accountId: "123", savedPosition,
    brokerPosition: { ...broker(), positionId: "89" }, symbol, nowMs, services: h.services
  }), /EXACT_MANAGED_BROKER_POSITION_REQUIRED/);
});
