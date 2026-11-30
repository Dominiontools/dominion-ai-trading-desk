import { createAdminSessionCookie, isSameOriginRequest, verifyAdminPassword } from "../../../../src/cloudflare/dominion-admin-auth.js";
import { getCTraderRuntimeEnv } from "../../../../src/cloudflare/next-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function hashIp(value: string) {
  const bytes = new TextEncoder().encode(value || "unknown");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ ok: false, error: "SAME_ORIGIN_REQUEST_REQUIRED" }, { status: 403 });
  }
  const env = getCTraderRuntimeEnv();
  if (!env.CTRADER_DB || !env.DOMINION_ADMIN_PASSWORD || !env.DOMINION_SESSION_SECRET) {
    return Response.json({ ok: false, error: "ADMIN_AUTH_NOT_CONFIGURED" }, { status: 503 });
  }

  let body: { password?: unknown };
  try {
    const raw = await request.text();
    if (raw.length > 2048) return Response.json({ ok: false, error: "LOGIN_REQUEST_TOO_LARGE" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return Response.json({ ok: false, error: "INVALID_LOGIN_REQUEST" }, { status: 400 });
  }

  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - 900;
  const lockedUntil = now + 900;
  const ipHash = await hashIp(request.headers.get("cf-connecting-ip") ?? "unknown");
  try {
    const limit = await env.CTRADER_DB.prepare(
      "INSERT INTO admin_login_limits (ip_hash, window_started_at, attempts, locked_until) VALUES (?, ?, 1, 0) ON CONFLICT(ip_hash) DO UPDATE SET attempts = CASE WHEN admin_login_limits.window_started_at <= ? THEN 1 ELSE admin_login_limits.attempts + 1 END, window_started_at = CASE WHEN admin_login_limits.window_started_at <= ? THEN excluded.window_started_at ELSE admin_login_limits.window_started_at END, locked_until = CASE WHEN (CASE WHEN admin_login_limits.window_started_at <= ? THEN 1 ELSE admin_login_limits.attempts + 1 END) >= 5 THEN ? ELSE admin_login_limits.locked_until END RETURNING attempts, locked_until"
    ).bind(ipHash, now, windowStart, windowStart, windowStart, lockedUntil).first();
    if (!limit || Number(limit.locked_until) > now || Number(limit.attempts) > 5) {
      return Response.json({ ok: false, error: "LOGIN_RATE_LIMITED" }, { status: 429, headers: { "retry-after": "900", "cache-control": "no-store" } });
    }
    const valid = await verifyAdminPassword(body.password as string, env.DOMINION_ADMIN_PASSWORD);
    if (!valid) {
      return Response.json({ ok: false, error: "INVALID_CREDENTIALS" }, { status: 401, headers: { "cache-control": "no-store" } });
    }
    await env.CTRADER_DB.prepare("DELETE FROM admin_login_limits WHERE ip_hash = ?").bind(ipHash).run();
    const cookie = await createAdminSessionCookie(env.DOMINION_SESSION_SECRET);
    return Response.json({ ok: true, authenticated: true }, {
      headers: { "set-cookie": cookie, "cache-control": "no-store", "x-content-type-options": "nosniff" }
    });
  } catch {
    return Response.json({ ok: false, error: "ADMIN_LOGIN_UNAVAILABLE" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
