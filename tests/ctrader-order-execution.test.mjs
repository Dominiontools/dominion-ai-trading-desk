import test from "node:test";
import assert from "node:assert/strict";
import { submitAndConfirmCTraderDemoOrder } from "../src/cloudflare/ctrader-order-execution.js";

const base = {
  db: {},
  session: { reconcile: async () => ({ positions: [] }) },
  accountId: "123456",
  clientOrderId: "dominion-123456789abc",
  intent: { symbol: "EURUSD", side: "BUY", volume: 1000 },
  order: { symbolId: 1, side: "BUY", volume: 1000, stopLoss: 1.08, takeProfit: 1.12 },
  management: { initialRiskDistance: 0.01, target3R: 1.12 },
  nowMs: 1_800_000_000_000
};

function execution(positionId = "777") {
  return {
    ctidTraderAccountId: base.accountId,
    executionType: 3,
    order: { clientOrderId: base.clientOrderId, positionId },
    position: {
      positionId,
      price: 1.1,
      stopLoss: 1.08,
      takeProfit: 1.12,
      tradeData: { symbolId: 1, volume: 1000, tradeSide: 1 }
    }
  };
}

const submitted = async () => ({
  submitted: true,
  status: "SUBMITTED_AWAITING_BROKER_RECONCILIATION",
  brokerResponse: execution()
});

test("confirms only the exact broker clientOrderId and linked protected position", async () => {
  let confirmation;
  const result = await submitAndConfirmCTraderDemoOrder({
    ...base,
    submitOnce: submitted,
    confirmFromBroker: async (input) => {
      confirmation = input;
      return { confirmed: true, safe: true, status: "BROKER_FILLED_PROTECTED_POSITION_DURABLY_RECORDED", positionId: "777" };
    }
  });
  assert.equal(result.safe, true);
  assert.equal(confirmation.brokerOrder.clientOrderId, base.clientOrderId);
  assert.equal(confirmation.brokerPosition.positionId, "777");
  assert.equal(confirmation.fromState, "SUBMITTED");
});

test("rejects execution events from another account", async () => {
  const response = execution();
  response.ctidTraderAccountId = "999999";
  let confirmed = false;
  const result = await submitAndConfirmCTraderDemoOrder({
    ...base,
    submitOnce: async () => ({ submitted: true, brokerResponse: response }),
    confirmFromBroker: async () => { confirmed = true; return { confirmed: true, safe: true }; }
  });
  assert.equal(result.status, "SUBMITTED_EXECUTION_ACCOUNT_UNCONFIRMED");
  assert.equal(confirmed, false);
});

test("rejects execution events without an account identity", async () => {
  const response = execution();
  delete response.ctidTraderAccountId;
  const result = await submitAndConfirmCTraderDemoOrder({
    ...base,
    submitOnce: async () => ({ submitted: true, brokerResponse: response }),
    confirmFromBroker: async () => { throw new Error("must not run"); }
  });
  assert.equal(result.status, "SUBMITTED_EXECUTION_ACCOUNT_UNCONFIRMED");
});

test("does not confirm accepted or partial-fill execution events", async (t) => {
  for (const executionType of [2, 11, undefined]) {
    await t.test(String(executionType), async () => {
      const response = execution();
      if (executionType === undefined) delete response.executionType;
      else response.executionType = executionType;
      let confirmed = false;
      const result = await submitAndConfirmCTraderDemoOrder({
        ...base,
        submitOnce: async () => ({ submitted: true, brokerResponse: response }),
        confirmFromBroker: async () => { confirmed = true; return { confirmed: true, safe: true }; }
      });
      assert.equal(result.status, "SUBMITTED_EXECUTION_NOT_FILLED");
      assert.equal(confirmed, false);
    });
  }
});

test("reconciles by the exact broker-linked position ID when execution position is omitted", async () => {
  let reconciled = false;
  let confirmed = false;
  const result = await submitAndConfirmCTraderDemoOrder({
    ...base,
    session: {
      reconcile: async () => {
        reconciled = true;
        return { positions: [execution().position] };
      }
    },
    submitOnce: async () => ({
      submitted: true,
      status: "SUBMITTED_AWAITING_BROKER_RECONCILIATION",
      brokerResponse: { ...execution(), position: undefined }
    }),
    confirmFromBroker: async ({ brokerPosition }) => {
      confirmed = brokerPosition.positionId === "777";
      return { confirmed, safe: confirmed, status: "BROKER_FILLED_PROTECTED_POSITION_DURABLY_RECORDED", positionId: "777" };
    }
  });
  assert.equal(reconciled, true);
  assert.equal(confirmed, true);
  assert.equal(result.safe, true);
});

test("leaves the submitted intent unresolved when broker order identity is missing", async () => {
  let confirmCalled = false;
  const result = await submitAndConfirmCTraderDemoOrder({
    ...base,
    submitOnce: async () => ({
      submitted: true,
      status: "SUBMITTED_AWAITING_BROKER_RECONCILIATION",
      brokerResponse: { ...execution(), order: { positionId: "777" } }
    }),
    confirmFromBroker: async () => { confirmCalled = true; return { confirmed: true, safe: true }; }
  });
  assert.equal(result.status, "SUBMITTED_BROKER_ORDER_IDENTITY_UNCONFIRMED");
  assert.equal(confirmCalled, false);
});

test("rejects a position that does not match the broker order's linked position ID", async () => {
  let confirmCalled = false;
  const response = execution("777");
  response.position.positionId = "888";
  const result = await submitAndConfirmCTraderDemoOrder({
    ...base,
    submitOnce: async () => ({ submitted: true, brokerResponse: response }),
    confirmFromBroker: async () => { confirmCalled = true; return { confirmed: true, safe: true }; }
  });
  assert.equal(result.status, "SUBMITTED_BROKER_POSITION_LINK_MISMATCH");
  assert.equal(confirmCalled, false);
});

test("rejects a broker position whose symbol, side, volume, or protection differs from the submitted order", async (t) => {
  const cases = [
    ["symbol", (response) => { response.position.tradeData.symbolId = 2; }],
    ["side", (response) => { response.position.tradeData.tradeSide = 2; }],
    ["volume", (response) => { response.position.tradeData.volume = 2000; }],
    ["stop loss", (response) => { response.position.stopLoss = 1.07; }],
    ["take profit", (response) => { response.position.takeProfit = 1.14; }]
  ];
  for (const [name, mutate] of cases) {
    await t.test(name, async () => {
      const response = execution();
      mutate(response);
      let confirmCalled = false;
      const result = await submitAndConfirmCTraderDemoOrder({
        ...base,
        submitOnce: async () => ({ submitted: true, brokerResponse: response }),
        confirmFromBroker: async () => { confirmCalled = true; return { confirmed: true, safe: true }; }
      });
      assert.equal(result.status, "SUBMITTED_BROKER_POSITION_DOES_NOT_MATCH_ORDER");
      assert.equal(confirmCalled, false);
    });
  }
});

test("does not reconcile or confirm when submission outcome is unknown", async () => {
  let reconcileCalled = false;
  const result = await submitAndConfirmCTraderDemoOrder({
    ...base,
    session: { reconcile: async () => { reconcileCalled = true; return { positions: [] }; } },
    submitOnce: async () => ({
      submitted: false,
      safe: false,
      status: "ORDER_RESULT_UNKNOWN_RECONCILIATION_REQUIRED"
    }),
    confirmFromBroker: async () => { throw new Error("must not run"); }
  });
  assert.equal(result.status, "ORDER_RESULT_UNKNOWN_RECONCILIATION_REQUIRED");
  assert.equal(reconcileCalled, false);
});
