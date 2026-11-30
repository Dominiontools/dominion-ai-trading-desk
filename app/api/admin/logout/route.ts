import { clearAdminSessionCookie, isSameOriginRequest } from "../../../../src/cloudflare/dominion-admin-auth.js";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ ok: false, error: "SAME_ORIGIN_REQUEST_REQUIRED" }, { status: 403 });
  }
  return Response.json({ ok: true, authenticated: false }, {
    headers: { "set-cookie": clearAdminSessionCookie(), "cache-control": "no-store" }
  });
}
