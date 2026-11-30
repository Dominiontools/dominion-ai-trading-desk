import { readCTraderEngineConfig } from "../../../../src/cloudflare/ctrader-engine-config-store.js";
import { readCTraderEngineStatus } from "../../../../src/cloudflare/ctrader-engine-status-store.js";
import { getCTraderRuntimeEnv } from "../../../../src/cloudflare/next-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NATIVE_ORIGIN = "https://localhost";
function json(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("access-control-allow-origin", NATIVE_ORIGIN);
  headers.set("vary", "Origin");
  return Response.json(body, { ...init, headers });
}

export async function OPTIONS(request: Request) {
  if (request.headers.get("origin") !== NATIVE_ORIGIN) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: {
    "access-control-allow-origin": NATIVE_ORIGIN,
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
    "vary": "Origin"
  }});
}

export async function GET() {
  const env = getCTraderRuntimeEnv();
  if (!env.CTRADER_DB) return json({ error: "CTRADER_STORAGE_UNAVAILABLE", status: "NOT_CONFIGURED", reason: "ENGINE_HAS_NOT_RUN", enabled: false, tradingAuthorized: false, environment: "demo", liveTradingEnabled: false }, { status: 503 });
  try {
    const [brokerStatus, saved] = await Promise.all([readCTraderEngineStatus(env.CTRADER_DB), readCTraderEngineConfig(env.CTRADER_DB)]);
    const config = saved?.config ?? null;
    return json({
      status: brokerStatus.status, reason: brokerStatus.reason, connected: brokerStatus.connected === true,
      access: brokerStatus.access, demoAccountCount: brokerStatus.demoAccountCount, enabled: config?.enabled === true,
      profile: config?.profile ?? "intraday", scoreThreshold: config?.scoreThreshold ?? 6,
      useSessionFilter: config?.useSessionFilter !== false, riskPerTradePct: config?.riskPerTradePct ?? 0.5,
      dailyLossLimitPct: config?.dailyLossLimitPct ?? 2, symbols: config?.symbols ?? ["XAUUSD", "EURUSD", "GBPUSD"],
      tradingAuthorized: brokerStatus.connected === true && brokerStatus.environment === "demo" && brokerStatus.access === "trading" && brokerStatus.permissionScope === 1,
      tradingAccountCount: brokerStatus.demoAccountCount ?? 0, environment: "demo", liveTradingEnabled: false,
      lastUpdatedAt: brokerStatus.updatedAt == null ? null : new Date(brokerStatus.updatedAt * 1000).toISOString()
    });
  } catch {
    return json({ error: "CTRADER_STATUS_UNAVAILABLE", status: "ERROR", enabled: false, tradingAuthorized: false, environment: "demo", liveTradingEnabled: false }, { status: 503 });
  }
}
