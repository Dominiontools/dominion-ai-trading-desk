import test from "node:test";
import assert from "node:assert/strict";
import { resolveCTraderIntentFromOrderHistory } from "../src/cloudflare/ctrader-historical-order-recovery.js";

const nowMs = 1_800_000_060_000;
const intentRecord = {
  clientOrderId: "dominion_order_123",
  state: "UNKNOWN",
  createdAt: 1_800_000_000,
  intent: {
    symbolId: 7, side: "BUY", volume: 1000,
    stopLoss: 1.05, takeProfit: 1.15
  }
};
const order = {
  orderId: 987, clientOrderId: intentRecord.clientOrderId,
  symbolId: 7, tradeSide: 1, volume: 1000,
  executedVolume: 1000, executionPrice: 1.1
};
const deals = [{
  orderId: 987, positionId: 99, filledVolume: 1000
}];
const positions = [{
  positionId: 99,
  tradeData: { symbolId: 7, tradeSide: 1, volume: 1000 },
  stopLoss: 1.05, takeProfit: 1.15, price: 1.1
}];

function database() {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...args) {
          calls.push({ sql, args });
          return {
            async first() {
              if (sql.includes("SELECT position_id")) return null;
              if (sql.includes("UPDATE ctrader_order_intents")) {
                return { client_order_id: args[3], state: "FILLED", broker_position_id: args[1] };
              }
              return null;
            },
            async run() { return { meta: { changes: 1 } }; }
          };
        }
      };
    }
  };
}

function session(overrides = {}) {
  const calls = [];
  return {
    calls,
    async ordersHistory(from, to) {
      calls.push(["history", from, to]);
      return { orders: [{ orderId: 987, clientOrderId: intentRecord.clientOrderId }], hasMore: false, ...overrides.history };
    },
    async orderDetails(id) {
      calls.push(["details", id]);
      return { order, deals, ...overrides.details };
    }
  };
}

test("recovers UNKNOWN only from exact historical order, complete deals and protected open position", async () => {
  const db = database();
  const broker = session();
  const result = await resolveCTraderIntentFromOrderHistory({
    db, session: broker, accountId: "12345", intentRecord,
    brokerPositions: positions, nowMs
  });
  assert.equal(result.safe, true);
  assert.equal(result.resolved, 1);
  assert.equal(result.positionId, "99");
  assert.deepEqual(broker.calls.map((call) => call[0]), ["history", "details"]);
  assert.ok(db.calls.some((call) => call.sql.includes("INSERT INTO ctrader_active_positions")));
  assert.ok(db.calls.some((call) => call.sql.includes("UPDATE ctrader_order_intents")));
});

test("incomplete history never resolves an order even when a matching row is present", async () => {
  const db = database();
  const broker = session({ history: { hasMore: true } });
  const result = await resolveCTraderIntentFromOrderHistory({
    db, session: broker, accountId: "12345", intentRecord,
    brokerPositions: positions, nowMs
  });
  assert.equal(result.safe, false);
  assert.equal(result.reason, "HISTORICAL_ORDER_HISTORY_INCOMPLETE");
  assert.equal(broker.calls.length, 1);
  assert.equal(db.calls.length, 0);
});

test("partial fills remain unresolved", async () => {
  const db = database();
  const broker = session({ details: {
    order: { ...order, executedVolume: 500 },
    deals: [{ orderId: 987, positionId: 99, filledVolume: 500 }]
  } });
  const result = await resolveCTraderIntentFromOrderHistory({
    db, session: broker, accountId: "12345", intentRecord,
    brokerPositions: positions, nowMs
  });
  assert.equal(result.safe, false);
  assert.equal(result.reason, "HISTORICAL_ORDER_NOT_FULLY_FILLED");
  assert.equal(db.calls.length, 0);
});

test("does not infer order ownership from symbol and volume when clientOrderId is absent", async () => {
  const db = database();
  const broker = session({ history: {
    orders: [{ orderId: 987, symbolId: 7, volume: 1000 }]
  } });
  const result = await resolveCTraderIntentFromOrderHistory({
    db, session: broker, accountId: "12345", intentRecord,
    brokerPositions: positions, nowMs
  });
  assert.equal(result.safe, false);
  assert.equal(result.reason, "HISTORICAL_ORDER_NOT_CONFIRMED");
  assert.equal(db.calls.length, 0);
});

test("does not resolve when historical deal records point to multiple positions", async () => {
  const db = database();
  const broker = session({ details: {
    deals: [
      { orderId: 987, positionId: 99, filledVolume: 500 },
      { orderId: 987, positionId: 100, filledVolume: 500 }
    ]
  } });
  const result = await resolveCTraderIntentFromOrderHistory({
    db, session: broker, accountId: "12345", intentRecord,
    brokerPositions: positions, nowMs
  });
  assert.equal(result.safe, false);
  assert.equal(result.reason, "HISTORICAL_DEAL_VOLUME_OR_POSITION_MISMATCH");
  assert.equal(db.calls.length, 0);
});
