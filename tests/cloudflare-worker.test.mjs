import test from "node:test";
import assert from "node:assert/strict";
import { handleScheduledCTraderCycle } from "../src/cloudflare/scheduled-ctrader-cycle.js";

function logger() {
  const calls = [];
  return {
    calls,
    warn(...args) { calls.push(["warn", ...args]); },
    info(...args) { calls.push(["info", ...args]); },
    error(...args) { calls.push(["error", ...args]); }
  };
}

test("scheduled handler skips safely when the D1 binding is missing", async () => {
  const logs = logger();
  let waited = false;
  const accepted = await handleScheduledCTraderCycle(
    { scheduledTime: 1_800_000_000_000 }, {},
    { waitUntil() { waited = true; } },
    { logger: logs }
  );
  assert.equal(accepted, false);
  assert.equal(waited, false);
  assert.equal(logs.calls[0][0], "warn");
});

test("scheduled handler uses actual wall-clock time, not the earlier cron scheduled time", async () => {
  const logs = logger();
  const db = {};
  const env = { CTRADER_DB: db, CTRADER_CLIENT_ID: "demo-client" };
  const promises = [];
  let received;
  const accepted = await handleScheduledCTraderCycle(
    { scheduledTime: 1_800_000_000_000 }, env,
    { waitUntil(promise) { promises.push(promise); } },
    {
      logger: logs,
      clock: () => 1_800_000_025_000,
      runCycle: async (input) => {
        received = input;
        return { safe: true, status: "NO_QUALIFYING_SIGNAL" };
      }
    }
  );
  assert.equal(accepted, true);
  assert.equal(promises.length, 1);
  await promises[0];
  assert.equal(received.db, db);
  assert.equal(received.env, env);
  assert.equal(received.nowMs, 1_800_000_025_000);
  assert.notEqual(received.nowMs, 1_800_000_000_000);
  assert.deepEqual(logs.calls[0], ["info", "cTrader demo cycle completed.", { status: "NO_QUALIFYING_SIGNAL" }]);
});

test("scheduled handler skips if its wall-clock provider returns an invalid timestamp", async () => {
  const logs = logger();
  let waited = false;
  const accepted = await handleScheduledCTraderCycle(
    { scheduledTime: 1_800_000_000_000 }, { CTRADER_DB: {} },
    { waitUntil() { waited = true; } },
    { logger: logs, clock: () => Number.NaN }
  );
  assert.equal(accepted, false);
  assert.equal(waited, false);
  assert.equal(logs.calls[0][0], "warn");
});

test("scheduled handler contains failures and logs only the error class", async () => {
  const logs = logger();
  const promises = [];
  await handleScheduledCTraderCycle(
    { scheduledTime: 1_800_000_000_000 }, { CTRADER_DB: {} },
    { waitUntil(promise) { promises.push(promise); } },
    { logger: logs, clock: () => 1_800_000_000_000, runCycle: async () => { throw new Error("secret-bearing broker response"); } }
  );
  await promises[0];
  assert.deepEqual(logs.calls[0], ["error", "cTrader scheduled cycle failed.", { error: "Error" }]);
  assert.equal(JSON.stringify(logs.calls).includes("secret-bearing"), false);
});
