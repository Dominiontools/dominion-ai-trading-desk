import { handleCTraderOAuthCallback } from "../../../../../src/cloudflare/ctrader-oauth-callback.js";
import { getCTraderRuntimeEnv } from "../../../../../src/cloudflare/next-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleCTraderOAuthCallback(request, getCTraderRuntimeEnv());
}
