import test from "node:test";
import assert from "node:assert/strict";
import { runCTraderDemoStrategyCycle } from "../src/cloudflare/ctrader-demo-cycle.js";

const nowMs = 1_800_000_000_000;
const config = {
  enabled: true, environment: "demo", profile: "intraday", scoreThreshold: 6,
  useSessionFilter: true, riskPerTradePct: 0.5, dailyLossLimitPct: 2,
  symbols: ["EURUSD"], maxRiskPerTradePct: 0.5, maxDailyLossPct: 2,
  maxOpenPositions: 1
};
const status = {
  connected: true, environment: "demo", isLive: false, access: "trading",
  permissionScope: 1, liveTradingEnabled: false
};
const token = {
  accessToken: "test-token", accountId: "123456", access: "trading",
  environment: "demo", expiresAt: nowMs + 60_000
};
const candidate = {
  symbol: "EURUSD", symbolId: 10, side: "BUY", score: 12, profile: "intraday",
  entryPrice: 1.1, stopLoss: 1.09, target2R: 1.12, takeProfit: 1.13,
  target3R: 1.13, volume: 1000, riskAmount: 5, riskPct: 0.5,
  slippageCapBps: 15, digits: 5
};

function setup({ evaluation, submission } = {}) {
  const calls = [];
  const session = {
    lastMessageAt: nowMs,
    async connect() { calls.push("connect"); },
    async authorize() { calls.push("authorize"); },
    async reconcile() { calls.push("reconcile"); return { positions: [], orders: [] }; },
    async close() { calls.push("close"); }
  };
  const services = {
    async readConfig() { return { config }; },
    async readStatus() { return status; },
    async loadToken() { return token; },
    async acquireLock(_db, lockName, lockId) { calls.push("lock"); return { lockName, lockId }; },
    async renewLock(_db, lockName, lockId) { calls.push("renew"); return { lockName, lockId }; },
    async releaseLock() { calls.push("unlock"); },
    async readPosition() { return null; },
    async readIntents() { return []; },
    async appendEvent(_db, event) { calls.push(event.eventType); },
    reconcilePosition: () => ({ safe: true, state: "FLAT", position: null }),
    assertNoUnresolved: () => ({ safe: true }),
    evaluateSession: () => ({ allowed: true })
  };
  const db = { prepare() { throw new Error("D1 services should own database access."); } };
  return {
    calls,
    run: runCTraderDemoStrategyCycle({
      db, env: {
        CTRADER_TOKEN_ENCRYPTION_KEY: "test-key",
        CTRADER_CLIENT_ID: "client-id",
        CTRADER_CLIENT_SECRET: "client-secret"
      },
      nowMs,
      sessionFactory: () => session,
      services,
      evaluateStrategy: async () => evaluation ?? {
        safe: true, status: "ORDER_PRECHECK_PASSED", candidate, daily: { equity: 1000 }
      },
      submitOrder: async (input) => {
        calls.push("submit");
        if (submission) return submission;
        assert.equal(input.accountId, token.accountId);
        assert.equal(input.order.symbolId, candidate.symbolId);
        assert.equal(input.order.side, "BUY");
        assert.equal(input.order.volume, candidate.volume);
        assert.equal(input.order.stopLoss, candidate.stopLoss);
        assert.equal(input.order.takeProfit, candidate.takeProfit);
        assert.equal(input.order.slippageInPoints, 165);
        assert.equal(input.management.target2R, candidate.target2R);
        assert.equal(input.management.target3R, candidate.target3R);
        return { safe: true, status: "BROKER_FILLED_PROTECTED_POSITION_DURABLY_RECORDED", positionId: "77" };
      },
      createClientOrderId: () => "dominion_1234567890abcdef1234567890abcdef"
    })
  };
}

test("qualifying candidate is submitted once from the reconciled demo session with protected prices", async () => {
  const { run, calls } = setup();
  const result = await run;
  assert.equal(result.safe, true);
  assert.equal(result.status, "BROKER_FILLED_PROTECTED_POSITION_DURABLY_RECORDED");
  assert.equal(result.positionId, "77");
  assert.ok(calls.indexOf("submit") > calls.indexOf("reconcile"));
  assert.ok(calls.indexOf("close") > calls.indexOf("submit"));
  assert.ok(calls.indexOf("unlock") > calls.indexOf("close"));
});

test("no qualifying signal never reaches order submission", async () => {
  const { run, calls } = setup({ evaluation: { safe: true, status: "NO_QUALIFYING_SIGNAL" } });
  const result = await run;
  assert.equal(result.status, "NO_QUALIFYING_SIGNAL");
  assert.equal(calls.includes("submit"), false);
});

test("failed strategy precheck never reaches order submission", async () => {
  const { run, calls } = setup({ evaluation: { safe: false, status: "BLOCKED", reason: "RISK_LIMIT_REJECTED" } });
  const result = await run;
  assert.equal(result.reason, "RISK_LIMIT_REJECTED");
  assert.equal(calls.includes("submit"), false);
});

test("unknown submission result remains unsafe and is not retried", async () => {
  const { run, calls } = setup({
    submission: { safe: false, status: "ORDER_RESULT_UNKNOWN_RECONCILIATION_REQUIRED" }
  });
  const result = await run;
  assert.equal(result.safe, false);
  assert.equal(result.status, "ORDER_RESULT_UNKNOWN_RECONCILIATION_REQUIRED");
  assert.equal(calls.filter((call) => call === "submit").length, 1);
});

test("existing reconciled position is managed before any new strategy evaluation", async () => {
  const calls = [];
  const stored = {
    symbolId: 10, side: "BUY", volume: 1000, entryPrice: 1.1,
    initialRiskDistance: 0.01, target2R: 1.12, target3R: 1.13,
    stopLoss: 1.09, takeProfit: 1.13,
    minVolume: 1000, stepVolume: 1000, breakEvenSet: false
  };
  const broker = {
    positionId: "77", price: 1.1, stopLoss: 1.09, takeProfit: 1.13,
    tradeData: { symbolId: 10, volume: 1000, tradeSide: 1 }
  };
  const db = {
    prepare(sql) {
      if (!sql.startsWith("SELECT position_id")) throw new Error("Unexpected D1 query in read-only position test.");
      return {
        bind() { return this; },
        async first() {
          return { position_id: "77", position_json: JSON.stringify(stored), updated_at: 1_800_000_000 };
        }
      };
    }
  };
  const session = {
    lastMessageAt: nowMs,
    async connect() { calls.push("connect"); },
    async authorize() { calls.push("authorize"); },
    async reconcile() { calls.push("reconcile"); return { positions: [broker], orders: [] }; },
    async trader() { return { moneyDigits: 2, balance: 100000, depositAssetId: 1 }; },
    async assets() { return [{ assetId: 1, name: "USD" }]; },
    async deals() { return { deals: [], hasMore: false }; },
    async cashFlows() { return []; },
    async symbolDetails() { return { symbolId: 10, digits: 5, minVolume: 1000, stepVolume: 1000 }; },
    async spot() { return { bid: 110500, ask: 110510, timestamp: nowMs }; },
    async close() { calls.push("close"); }
  };
  const services = {
    async readConfig() { return { config }; },
    async readStatus() { return status; },
    async loadToken() { return token; },
    async acquireLock(_db, lockName, lockId) { calls.push("lock"); return { lockName, lockId }; },
    async renewLock(_db, lockName, lockId) { calls.push("renew"); return { lockName, lockId }; },
    async releaseLock() { calls.push("unlock"); },
    async readPosition() { return { positionId: "77", position: stored }; },
    async readIntents() { return []; },
    async appendEvent() {},
    reconcilePosition: () => ({ safe: true, state: "POSITION_RECONCILED", positionId: "77" }),
    assertNoUnresolved: () => ({ safe: true }),
    evaluateSession: () => ({ allowed: true })
  };
  const result = await runCTraderDemoStrategyCycle({
    db,
    env: {
      CTRADER_TOKEN_ENCRYPTION_KEY: "test-key",
      CTRADER_CLIENT_ID: "client-id",
      CTRADER_CLIENT_SECRET: "client-secret"
    },
    nowMs,
    sessionFactory: () => session,
    services,
    evaluateStrategy: async () => {
      calls.push("strategy");
      throw new Error("A new entry must not be evaluated while a position is open.");
    },
    submitOrder: async () => {
      calls.push("submit");
      throw new Error("A second order must not be submitted.");
    }
  });
  assert.equal(result.status, "POSITION_OPEN_PROTECTED");
  assert.equal(result.safe, true);
  assert.equal(calls.includes("strategy"), false);
  assert.equal(calls.includes("submit"), false);
  assert.ok(calls.includes("close"));
  assert.ok(calls.includes("unlock"));
});

test("invalid candidate is rejected before any broker submission", async () => {
  const { run, calls } = setup({
    evaluation: {
      safe: true, status: "ORDER_PRECHECK_PASSED",
      candidate: { ...candidate, digits: -1 }
    }
  });
  const result = await run;
  assert.equal(result.safe, false);
  assert.equal(result.reason, "DEMO_CYCLE_PREFLIGHT_FAILED");
  assert.equal(calls.includes("submit"), false);
  assert.ok(calls.includes("unlock"));
});
