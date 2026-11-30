// Custom OpenNext entrypoint: preserve the generated Next.js fetch handler
// and add a Cloudflare Cron handler for the demo-only cTrader cycle.
import { default as openNextHandler } from "../.open-next/worker.js";
import { runCTraderDemoStrategyCycle } from "./src/cloudflare/ctrader-demo-cycle.js";

export default {
  fetch: openNextHandler.fetch,

  async scheduled(controller, env, ctx) {
    if (!env.CTRADER_DB) {
      console.warn("cTrader scheduled cycle skipped: D1 binding is unavailable.");
      return;
    }
    const execution = runCTraderDemoStrategyCycle({
      db: env.CTRADER_DB,
      env,
      nowMs: controller.scheduledTime
    }).then((result) => {
      if (result?.safe !== true) {
        console.warn("cTrader demo cycle blocked.", {
          status: result?.status ?? "UNKNOWN",
          reason: result?.reason ?? "UNSPECIFIED"
        });
      } else {
        console.info("cTrader demo cycle completed.", {
          status: result.status ?? "UNKNOWN"
        });
      }
    }).catch((error) => {
      // Do not log tokens, broker payloads, or request secrets.
      console.error("cTrader scheduled cycle failed.", {
        error: error instanceof Error ? error.name : "UNKNOWN"
      });
    });
    ctx.waitUntil(execution);
  }
};
