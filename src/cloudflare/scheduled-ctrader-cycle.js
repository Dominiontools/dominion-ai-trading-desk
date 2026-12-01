import { runCTraderDemoStrategyCycle } from "./ctrader-demo-cycle.js";

/**
 * Cloudflare Cron adapter. The engine itself enforces demo authorization,
 * D1 recovery, account lock, risk checks and one-shot broker submission.
 */
export async function handleScheduledCTraderCycle(
  controller,
  env,
  ctx,
  { runCycle = runCTraderDemoStrategyCycle, logger = console, clock = Date.now } = {}
) {
  if (!env?.CTRADER_DB) {
    logger.warn("cTrader scheduled cycle skipped: D1 binding is unavailable.");
    return false;
  }
  // scheduledTime is the cron's intended fire time, not the current wall clock.
  // Broker heartbeat and token-expiry checks must use actual execution time.
  const nowMs = clock();
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
    logger.warn("cTrader scheduled cycle skipped: wall-clock timestamp is invalid.");
    return false;
  }
  const execution = Promise.resolve().then(() => runCycle({
    db: env.CTRADER_DB,
    env,
    nowMs
  })).then((result) => {
    if (result?.safe !== true) {
      logger.warn("cTrader demo cycle blocked.", {
        status: result?.status ?? "UNKNOWN",
        reason: result?.reason ?? "UNSPECIFIED"
      });
    } else {
      logger.info("cTrader demo cycle completed.", {
        status: result.status ?? "UNKNOWN"
      });
    }
  }).catch((error) => {
    logger.error("cTrader scheduled cycle failed.", {
      error: error instanceof Error ? error.name : "UNKNOWN"
    });
  });
  ctx.waitUntil(execution);
  return true;
}
