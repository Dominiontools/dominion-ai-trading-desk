import { verifyCloudflareAccessRequest } from "../../../../../src/cloudflare/cloudflare-access-auth.js";
import { getCTraderRuntimeEnv } from "../../../../../src/cloudflare/next-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Dashboard-only read endpoint. Protect this route with Cloudflare Access. */
export async function GET(request: Request) {
  const env = getCTraderRuntimeEnv();
  if (!env.CTRADER_DB) {
    return Response.json({ ok: false, error: "PHONE_BRIDGE_STORAGE_UNAVAILABLE" }, {
      status: 503, headers: { "cache-control": "no-store" }
    });
  }
  const auth = await verifyCloudflareAccessRequest({
    request,
    issuer: env.CF_ACCESS_ISSUER ?? "",
    audience: env.CF_ACCESS_AUD ?? "",
    allowedEmail: env.CTRADER_CONTROL_EMAIL ?? ""
  });
  if (!auth.ok) {
    return Response.json({ ok: false, error: auth.error }, {
      status: auth.error === "ACCESS_AUTH_REQUIRED" ? 401 : 403,
      headers: { "cache-control": "no-store" }
    });
  }
  try {
    const row = await env.CTRADER_DB.prepare(
      "SELECT status_json, source_timestamp, received_at FROM crypto_phone_status WHERE id = 1"
    ).first();
    if (!row) {
      return Response.json({ ok: true, connected: false, status: null }, {
        headers: { "cache-control": "no-store" }
      });
    }
    let status;
    try { status = JSON.parse(row.status_json); } catch { throw new Error("Invalid stored phone status."); }
    const ageSeconds = Math.max(0, Math.floor(Date.now() / 1000) - Number(row.received_at));
    return Response.json({
      ok: true, connected: ageSeconds <= 180, ageSeconds,
      sourceTimestamp: row.source_timestamp, receivedAt: row.received_at, status
    }, { headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch {
    return Response.json({ ok: false, error: "PHONE_STATUS_READ_FAILED" }, {
      status: 503, headers: { "cache-control": "no-store" }
    });
  }
}
