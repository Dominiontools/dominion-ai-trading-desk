import { adminCorsHeaders, clearAdminSessionCookie, isSameOriginRequest } from "../../../../src/cloudflare/dominion-admin-auth.js";
export const runtime = "nodejs";
export async function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: adminCorsHeaders(request) });
}
export async function POST(request: Request) {
  const headers = adminCorsHeaders(request);
  if (!isSameOriginRequest(request)) return Response.json({ ok: false, error: "SAME_ORIGIN_REQUEST_REQUIRED" }, { status: 403, headers });
  headers.append("set-cookie", clearAdminSessionCookie());
  return Response.json({ ok: true, authenticated: false }, { headers });
}
