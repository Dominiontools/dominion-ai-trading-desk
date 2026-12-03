import test from "node:test";
import assert from "node:assert/strict";
import { reconcileCTraderDemoCycle } from "../src/cloudflare/ctrader-demo-cycle-preflight.js";
import { evaluateCTraderDemoSession } from "../src/cloudflare/ctrader-session-guard.js";
import { resolvePersistedCTraderFilledIntent } from "../src/cloudflare/ctrader-order-intent-recovery.js";

const config = {
  enabled: true, environment: "demo", profile: "intraday", scoreThreshold: 6,
  useSessionFilter: true, riskPerTradePct: 0.5, dailyLossLimitPct: 2,
  symbols: ["XAUUSD", "EURUSD", "GBPUSD"],
  maxRiskPerTradePct: 0.5, maxDailyLossPct: 2, maxOpenPositions: 1
};
const status = {
  connected: true, environment: "demo", isLive: false, access: "trading",
  permissionScope: 1, liveTradingEnabled: false
};
const token = {
  accessToken: "internal-test-token", accountId: "12345", access: "trading",
  environment: "demo", expiresAt: 1_900_000_000_000
};

function setup(overrides = {}) {
  const calls = [];
  const session = {
    lastMessageAt: 1_800_000_000_000,
    async connect() { calls.push("connect"); },
    async authorize(...args) { calls.push(["authorize", ...args.slice(1, 2)]); },
    async reconcile() { calls.push("reconcile"); return { positions: [], orders: [] }; },
    async close() { calls.push("close"); }
  };
  if (overrides.lastMessageAt !== undefined) session.lastMessageAt = overrides.lastMessageAt;
  const services = {
    async readConfig() { return { config }; },
    async readStatus() { return status; },
    async loadToken() { return token; },
    async acquireLock(_db, lockName, lockId) {
      calls.push("lock");
      return { lockName, lockId };
    },
    async renewLock(_db, lockName, lockId) { calls.push("renew-lock"); return { lockName, lockId }; },
    async releaseLock() { calls.push("unlock"); },
    async readPosition() { return null; },
    async readIntents() { return []; },
    async appendEvent(_db, event) { calls.push(["event", event.eventType]); },
    reconcilePosition: ({ brokerPositions, storedPosition }) =>
      brokerPositions.length === 0 && storedPosition === null
        ? { safe: true, state: "FLAT", position: null }
        : { safe: false, reason: "BROKER_D1_POSITION_MISMATCH" },
    assertNoUnresolved: (intents) => ({ safe: intents.length === 0 }),
    evaluateSession: () => ({ allowed: true })
  };
  Object.assign(services, overrides.services ?? {});
  if (overrides.brokerState) session.reconcile = async () => overrides.brokerState;
  const db = { prepare() { throw new Error("Injected service should own D1 access."); } };
  const resultPromise = reconcileCTraderDemoCycle({
    db,
    env: {
      CTRADER_TOKEN_ENCRYPTION_KEY: "test-encryption-key",
      CTRADER_CLIENT_ID: "test-client-id",
      CTRADER_CLIENT_SECRET: "test-client-secret"
    },
    nowMs: 1_800_000_000_000,
    clock: overrides.clock ?? (() => 1_800_000_000_000),
    sessionFactory: overrides.sessionFactory ?? (() => session),
    services,
    runCycle: overrides.runCycle ?? null
  });
  return { resultPromise, calls };
}

test("demo cycle preflight locks, authenticates, reconciles flat state, and releases", async () => {
  const { resultPromise, calls } = setup();
  const result = await resultPromise;
  assert.equal(result.safe, true);
  assert.equal(result.state, "FLAT");
  assert.ok(calls.includes("connect"));
  assert.ok(calls.includes("reconcile"));
  assert.ok(calls.includes("close"));
  assert.ok(calls.includes("unlock"));
  assert.ok(calls.some((item) => Array.isArray(item) && item[1] === "CYCLE_PREFLIGHT_RECONCILED"));
});


test("stale actual broker message timestamp blocks preflight", async () => {
  const { resultPromise, calls } = setup({
    lastMessageAt: 1_800_000_000_000 - 16_000,
    services: { evaluateSession: evaluateCTraderDemoSession }
  });
  const result = await resultPromise;
  assert.equal(result.safe, false);
  assert.equal(result.reason, "DEMO_SESSION_GUARD_REJECTED");
  assert.ok(calls.includes("close"));
  assert.ok(calls.includes("unlock"));
});

test("disabled automation stops before acquiring a lock or connecting", async () => {
  const { resultPromise, calls } = setup({
    services: { async readConfig() { return { config: { ...config, enabled: false } }; } }
  });
  const result = await resultPromise;
  assert.equal(result.reason, "DEMO_AUTOMATION_NOT_ENABLED_OR_CONFIG_INVALID");
  assert.equal(calls.includes("lock"), false);
  assert.equal(calls.includes("connect"), false);
});

test("missing trading scope blocks before token use", async () => {
  const { resultPromise, calls } = setup({
    services: { async readStatus() { return { ...status, permissionScope: 0 }; } }
  });
  const result = await resultPromise;
  assert.equal(result.reason, "VERIFIED_DEMO_TRADING_AUTHORIZATION_REQUIRED");
  assert.equal(calls.includes("lock"), false);
});

test("execution lock contention prevents a broker connection", async () => {
  const { resultPromise, calls } = setup({
    services: { async acquireLock() { calls.push("lock"); return null; } }
  });
  const result = await resultPromise;
  assert.equal(result.reason, "EXECUTION_LOCKED");
  assert.equal(calls.includes("connect"), false);
});

test("broker and D1 position disagreement blocks the cycle", async () => {
  const { resultPromise, calls } = setup({
    brokerState: { positions: [{ positionId: "99" }], orders: [] },
    services: {
      async readPosition() { return null; },
      reconcilePosition: () => ({ safe: false, reason: "UNTRACKED_BROKER_POSITION" })
    }
  });
  const result = await resultPromise;
  assert.equal(result.safe, false);
  assert.equal(result.reason, "UNTRACKED_BROKER_POSITION");
  assert.ok(calls.some((item) => Array.isArray(item) && item[1] === "BROKER_D1_MISMATCH"));
  assert.ok(calls.includes("unlock"));
});

test("unresolved intents and pending broker orders both block entries", async () => {
  const unresolved = setup({
    services: {
      async readIntents() { return [{ clientOrderId: "dominion_order_123" }]; },
      assertNoUnresolved: () => ({ safe: false })
    }
  });
  assert.equal((await unresolved.resultPromise).reason, "UNRESOLVED_ORDER_INTENT");

  const pending = setup({ brokerState: { positions: [], orders: [{ orderId: "1" }] } });
  assert.equal((await pending.resultPromise).reason, "PENDING_BROKER_ORDER");
});

test("expired or wrong-environment token blocks without connecting", async () => {
  const { resultPromise, calls } = setup({
    services: { async loadToken() { return { ...token, expiresAt: 1 }; } }
  });
  const result = await resultPromise;
  assert.equal(result.reason, "DEMO_TRADING_TOKEN_UNAVAILABLE");
  assert.equal(calls.includes("connect"), false);
});


test("strategy callback runs only after reconciliation while the session and lock are held", async () => {
  const calls = [];
  const result = await reconcileCTraderDemoCycle({
    db: { prepare() { throw new Error("Injected service should own D1 access."); } },
    env: {
      CTRADER_TOKEN_ENCRYPTION_KEY: "test-encryption-key",
      CTRADER_CLIENT_ID: "test-client-id",
      CTRADER_CLIENT_SECRET: "test-client-secret"
    },
    nowMs: 1_800_000_000_000,
    sessionFactory: () => ({
      lastMessageAt: 1_800_000_000_000,
      async connect() { calls.push("connect"); },
      async authorize() { calls.push("authorize"); },
      async reconcile() { calls.push("reconcile"); return { positions: [], orders: [] }; },
      async close() { calls.push("close"); }
    }),
    services: {
      async readConfig() { return { config }; },
      async readStatus() { return status; },
      async loadToken() { return token; },
      async acquireLock(_db, lockName, lockId) { calls.push("lock"); return { lockName, lockId }; },
      async renewLock(_db, lockName, lockId) { calls.push("renew-lock"); return { lockName, lockId }; },
      async releaseLock() { calls.push("unlock"); },
      async readPosition() { return null; },
      async readIntents() { return []; },
      async appendEvent(_db, event) { calls.push(["event", event.eventType]); },
      reconcilePosition: () => ({ safe: true, state: "FLAT", position: null }),
      assertNoUnresolved: () => ({ safe: true }),
      evaluateSession: () => ({ allowed: true })
    },
    runCycle: async ({ session: activeSession, config: activeConfig, position }) => {
      assert.equal(typeof activeSession.reconcile, "function");
      assert.equal(activeConfig.environment, "demo");
      assert.equal(position.state, "FLAT");
      calls.push("cycle");
      return { safe: true, status: "NO_QUALIFYING_SIGNAL" };
    }
  });
  assert.equal(result.status, "NO_QUALIFYING_SIGNAL");
  assert.equal(result.preflight.state, "FLAT");
  assert.ok(calls.indexOf("cycle") > calls.indexOf("reconcile"));
  assert.ok(calls.indexOf("renew-lock") > calls.indexOf("reconcile"));
  assert.ok(calls.indexOf("renew-lock") < calls.indexOf("cycle"));
  assert.ok(calls.indexOf("close") > calls.indexOf("cycle"));
  assert.ok(calls.indexOf("unlock") > calls.indexOf("close"));
});

test("lost execution lease blocks the strategy callback before any broker action", async () => {
  let cycleCalled = false;
  const { resultPromise, calls } = setup({
    runCycle: async () => { cycleCalled = true; return { safe: true }; },
    services: { async renewLock() { calls.push("lease-lost"); return null; } }
  });
  const result = await resultPromise;
  assert.equal(result.reason, "EXECUTION_LOCK_LEASE_LOST");
  assert.equal(cycleCalled, false);
  assert.ok(calls.includes("close"));
  assert.ok(calls.includes("unlock"));
});

test("broker connection failure closes the session and releases the execution lock", async () => {
  const cleanup = [];
  const { resultPromise } = setup({
    sessionFactory: () => ({
      lastMessageAt: 1_800_000_000_000,
      async connect() { throw new Error("simulated websocket failure"); },
      async authorize() { throw new Error("must not authorize after failed connect"); },
      async reconcile() { throw new Error("must not reconcile after failed connect"); },
      async close() { cleanup.push("session-close"); }
    }),
    services: {
      async acquireLock(_db, lockName, lockId) { return { lockName, lockId }; },
      async releaseLock() { cleanup.push("lock-release"); }
    }
  });
  const result = await resultPromise;
  assert.equal(result.safe, false);
  assert.equal(result.reason, "DEMO_CYCLE_PREFLIGHT_FAILED");
  assert.equal(result.failureStage, "CONNECT_AND_AUTHORIZE_DEMO_SESSION");
  assert.deepEqual(cleanup, ["session-close", "lock-release"]);
});


test("persisted exact-ID fill intent is repaired before broker-D1 mismatch gate", async () => {
  const calls = [];
  let intentReads = 0;
  const storedPosition = {
    positionId: "99",
    position: {
      brokerConfirmed: true,
      clientOrderId: "dominion_order_123",
      symbolId: 7,
      side: "BUY",
      volume: 100,
      stopLoss: 1.05,
      takeProfit: 1.15,
      entryPrice: 1.1
    }
  };
  const { resultPromise } = setup({
    brokerState: {
      positions: [{
        positionId: "99",
        tradeData: { symbolId: 7, tradeSide: 1, volume: 100 },
        stopLoss: 1.05,
        takeProfit: 1.15,
        price: 1.1
      }],
      orders: []
    },
    services: {
      async readPosition() { return storedPosition; },
      async readIntents() {
        intentReads += 1;
        return intentReads === 1
          ? [{ clientOrderId: "dominion_order_123", state: "SUBMITTED" }]
          : [];
      },
      assertNoUnresolved(intents) {
        calls.push("assert-intents");
        return { safe: intents.length === 0 };
      },
      async resolvePersistedFilledIntent(args) {
        calls.push("recover-exact-id");
        assert.equal(args.storedPosition.positionId, "99");
        assert.equal(args.brokerPositions[0].positionId, "99");
        return {
          safe: true, resolved: 1,
          clientOrderId: "dominion_order_123", positionId: "99"
        };
      },
      reconcilePosition() {
        calls.push("reconcile-position");
        return { safe: true, state: "POSITION_RECONCILED" };
      }
    }
  });
  const result = await resultPromise;
  assert.equal(result.safe, true);
  assert.ok(calls.indexOf("recover-exact-id") < calls.indexOf("reconcile-position"));
  assert.ok(calls.includes("reconcile-position"));
});


test("exact broker-confirmed protected position can repair an UNKNOWN intent after restart", async () => {
  let transitionArgs;
  const db = {
    prepare(sql) {
      assert.match(sql, /UPDATE ctrader_order_intents/);
      return {
        bind(...args) {
          transitionArgs = args;
          return {
            async first() {
              return {
                client_order_id: "dominion_order_123",
                state: "FILLED",
                broker_position_id: "99"
              };
            }
          };
        }
      };
    }
  };
  const intent = {
    clientOrderId: "dominion_order_123",
    state: "UNKNOWN",
    intent: {
      symbolId: 7, side: "BUY", volume: 100,
      stopLoss: 1.05, takeProfit: 1.15, entryPrice: 1.1
    }
  };
  const storedPosition = {
    positionId: "99",
    position: {
      brokerConfirmed: true,
      clientOrderId: "dominion_order_123",
      symbolId: 7, side: "BUY", volume: 100,
      stopLoss: 1.05, takeProfit: 1.15, entryPrice: 1.1
    }
  };
  const brokerPositions = [{
    positionId: "99",
    tradeData: { symbolId: 7, tradeSide: 1, volume: 100 },
    stopLoss: 1.05, takeProfit: 1.15, price: 1.1
  }];
  const result = await resolvePersistedCTraderFilledIntent({
    db, accountId: "12345", unresolvedIntents: [intent],
    storedPosition, brokerPositions, nowMs: 1_800_000_000_000
  });
  assert.equal(result.safe, true);
  assert.equal(result.resolved, 1);
  assert.equal(transitionArgs[5], "UNKNOWN");
  assert.equal(transitionArgs[0], "FILLED");
});

test("UNKNOWN intent is not repaired from symbol and volume without exact saved client order ID", async () => {
  const db = { prepare() { throw new Error("No transition should be attempted."); } };
  const result = await resolvePersistedCTraderFilledIntent({
    db, accountId: "12345",
    unresolvedIntents: [{
      clientOrderId: "dominion_order_123", state: "UNKNOWN",
      intent: { symbolId: 7, side: "BUY", volume: 100, stopLoss: 1.05, takeProfit: 1.15, entryPrice: 1.1 }
    }],
    storedPosition: {
      positionId: "99",
      position: {
        brokerConfirmed: true, clientOrderId: "different_order_456",
        symbolId: 7, side: "BUY", volume: 100,
        stopLoss: 1.05, takeProfit: 1.15, entryPrice: 1.1
      }
    },
    brokerPositions: [{
      positionId: "99",
      tradeData: { symbolId: 7, tradeSide: 1, volume: 100 },
      stopLoss: 1.05, takeProfit: 1.15, price: 1.1
    }],
    nowMs: 1_800_000_000_000
  });
  assert.equal(result.safe, false);
  assert.equal(result.reason, "UNRESOLVED_ORDER_INTENT");
});


test("historical exact-order recovery runs before the broker-D1 mismatch gate", async () => {
  const calls = [];
  let intentReads = 0;
  const { resultPromise } = setup({
    services: {
      async readIntents() {
        intentReads += 1;
        return intentReads === 1
          ? [{
              clientOrderId: "dominion_order_123", state: "UNKNOWN",
              createdAt: 1_800_000_000,
              intent: {
                symbolId: 7, side: "BUY", volume: 1000,
                stopLoss: 1.05, takeProfit: 1.15
              }
            }]
          : [];
      },
      assertNoUnresolved(intents) { return { safe: intents.length === 0 }; },
      async resolveHistoricalOrderIntent(args) {
        calls.push("historical-recovery");
        assert.equal(args.intentRecord.clientOrderId, "dominion_order_123");
        assert.equal(args.session !== null, true);
        return {
          safe: true, resolved: 1,
          clientOrderId: "dominion_order_123", positionId: "99"
        };
      },
      async appendEvent(_db, event) { calls.push(event.eventType); },
      reconcilePosition() {
        calls.push("position-reconcile");
        return { safe: true, state: "FLAT" };
      }
    }
  });
  const result = await resultPromise;
  assert.equal(result.safe, true);
  assert.ok(calls.indexOf("historical-recovery") < calls.indexOf("position-reconcile"));
  assert.ok(calls.includes("ORDER_INTENT_RECOVERED_FROM_HISTORICAL_ORDER"));
});

test("execution lease acquisition and renewal use the injected wall clock", async () => {
  const leaseTimes = [];
  const { resultPromise } = setup({
    clock: () => {
      const value = 1_800_000_000_000 + leaseTimes.length * 1_000;
      leaseTimes.push(value);
      return value;
    },
    services: {
      async acquireLock(_db, lockName, lockId, nowMs) {
        leaseTimes.push(nowMs);
        return { lockName, lockId };
      },
      async renewLock(_db, lockName, lockId, nowMs) {
        leaseTimes.push(nowMs);
        return { lockName, lockId };
      }
    },
    runCycle: async () => ({ safe: true, status: "NO_QUALIFYING_SIGNAL" })
  });
  const result = await resultPromise;
  assert.equal(result.status, "NO_QUALIFYING_SIGNAL");
  assert.equal(leaseTimes[1], 1_800_000_000_000);
  assert.equal(leaseTimes[3], 1_800_000_001_000);
});
