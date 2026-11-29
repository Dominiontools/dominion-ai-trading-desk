import { reconcileCTraderDemoCycle } from "./ctrader-demo-cycle-preflight.js";
import { evaluateCTraderDemoStrategyCycle } from "./ctrader-demo-strategy-cycle.js";

/**
 * Run the read-only strategy/risk evaluation while the authenticated cTrader
 * demo session and D1 execution lock from preflight are still held.
 * Order submission remains a separate, explicitly guarded stage.
 */
export async function runCTraderDemoStrategyCycle(options) {
  return reconcileCTraderDemoCycle({
    ...options,
    runCycle: ({ session, config, nowMs }) =>
      evaluateCTraderDemoStrategyCycle({ session, config, nowMs })
  });
}
