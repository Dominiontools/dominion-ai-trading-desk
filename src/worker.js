// Custom OpenNext entrypoint: preserve the generated Next.js fetch handler
// and add the Cloudflare Cron handler for the demo-only cTrader cycle.
import { default as openNextHandler } from "../.open-next/worker.js";
import { handleScheduledCTraderCycle } from "./cloudflare/scheduled-ctrader-cycle.js";

export default {
  fetch: openNextHandler.fetch,
  scheduled: handleScheduledCTraderCycle
};
