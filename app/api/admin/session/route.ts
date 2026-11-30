import { adminCorsHeaders, verifyAdminSession } from "../../../../src/cloudflare/dominion-admin-auth.js";
import { getCTraderRuntimeEnv } from "../../../../src/cloudflare/next-runtime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: adminCorsHeaders(request) });
}
export async function GET(request: Request) {
  const env = getCTraderRuntimeEnv();
  const result = await verifyAdminSession(request, env.DOMINION_SESSION_SECRET ?? "");
  return Response.json({ ok: result.ok, authenticated: result.ok, error: result.ok ? undefined : result.error }, {
    status: result.ok ? 200 : result.error === "ADMIN_AUTH_NOT_CONFIGURED" ? 503 : 401,
    headers: adminCorsHeaders(request)
  });
}
