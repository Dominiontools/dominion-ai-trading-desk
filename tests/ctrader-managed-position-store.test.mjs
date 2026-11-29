import test from "node:test";
import assert from "node:assert/strict";
import {
  saveCTraderManagedPosition,
  readCTraderManagedPosition,
  clearCTraderManagedPosition
} from "../src/cloudflare/ctrader-managed-position-store.js";

function mockD1({ first = null, changes = 1 } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, values: [] }; calls.push(call);
      return {
        bind(...values) { call.values = values; return this; },
        async first() { return first; },
        async run() { return { success: true, meta: { changes } }; }
      };
    }
  };
}
const accountId = "123456789";
const brokerPosition = {
  positionId: "88", price: 1.1, stopLoss: 1.09, takeProfit: 1.13,
  tradeData: { symbolId: 10, tradeSide: 1, volume: 1000 }
};
const management = {
  side: "BUY", symbol: "EURUSD", entryPrice: 1.1,
  initialRiskDistance: 0.01, target2R: 1.12, target3R: 1.13,
  partialTaken: false, breakEvenSet: false,
  minVolume: 1000, stepVolume: 1000
};

test("managed position persists broker protection and strategy state in one D1 snapshot", async () => {
  const db = mockD1();
  const saved = await saveCTraderManagedPosition(db, {
    accountId, brokerPosition, management, nowMs: 1_800_000_000_000
  });
  assert.equal(saved.positionId, "88");
  const persisted = JSON.parse(db.calls[0].values[2]);
  assert.equal(persisted.stopLoss, 1.09);
  assert.equal(persisted.takeProfit, 1.13);
  assert.deepEqual(persisted.management, management);
});

test("managed position rejects side mismatch or missing protection before writing", async () => {
  const db = mockD1();
  await assert.rejects(saveCTraderManagedPosition(db, {
    accountId, brokerPosition: { ...brokerPosition, stopLoss: 0 },
    management
  }), /broker-confirmed position with SL\/TP/);
  await assert.rejects(saveCTraderManagedPosition(db, {
    accountId, brokerPosition, management: { ...management, side: "SELL" }
  }), /side does not match/);
  assert.equal(db.calls.length, 0);
});

test("managed position restores validated management metadata from D1", async () => {
  const saved = {
    symbolId: 10, side: "BUY", volume: 1000, stopLoss: 1.09,
    takeProfit: 1.13, entryPrice: 1.1, management
  };
  const db = mockD1({ first: {
    position_id: "88", position_json: JSON.stringify(saved), updated_at: 100
  } });
  const restored = await readCTraderManagedPosition(db, accountId);
  assert.equal(restored.positionId, "88");
  assert.deepEqual(restored.management, management);
  assert.equal(restored.brokerPosition.stopLoss, 1.09);
});

test("managed position rejects corrupt or incomplete persisted strategy state", async () => {
  const db = mockD1({ first: {
    position_id: "88", position_json: JSON.stringify({
      symbolId: 10, side: "BUY", volume: 1000, stopLoss: 1.09, takeProfit: 1.13
    }), updated_at: 100
  } });
  await assert.rejects(readCTraderManagedPosition(db, accountId), /management metadata/);
});

test("managed position clears only the exact broker-confirmed position ID", async () => {
  const db = mockD1({ changes: 1 });
  assert.equal(await clearCTraderManagedPosition(db, accountId, "88"), true);
  assert.match(db.calls[0].sql, /WHERE account_id = \\? AND position_id = \\?/);
  assert.deepEqual(db.calls[0].values, [accountId, "88"]);
});
