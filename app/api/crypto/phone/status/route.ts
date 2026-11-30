import {
  sanitizeCryptoPhoneSnapshot,
  saveCryptoPhoneSnapshot,
  verifyCryptoPhoneSignature
} from "../../../../../src/cloudflare/crypto-phone-bridge.js";
import { verifyCloudflareAccessRequest } from "../../../../../src/cloudflare/cloudflare-access-auth.js";
import { getCTraderRuntimeEnv } from "../../../../../src/cloudflare/next-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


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
      sourceTimestamp: row.source_timestamp, receivedAt: row.received_at,
      status
    }, { headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch {
    return Response.json({ ok: false, error: "PHONE_STATUS_READ_FAILED" }, {
      status: 503, headers: { "cache-control": "no-store" }
    });
  }
}

export async function POST(request: Request) {
  const env = getCTraderRuntimeEnv();
  if (!env.CTRADER_DB || !env.CRYPTO_PHONE_BRIDGE_SECRET) {
    return Response.json({ ok: false, error: "PHONE_BRIDGE_NOT_CONFIGURED" }, {
      status: 503, headers: { "cache-control": "no-store" }
    });
  }

  const timestamp = request.headers.get("x-dominion-timestamp") ?? "";
  const nonce = request.headers.get("x-dominion-nonce") ?? "";
  const signature = request.headers.get("x-dominion-signature") ?? "";
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return Response.json({ ok: false, error: "INVALID_PHONE_SNAPSHOT" }, { status: 400 });
  }
  if (rawBody.length > 24_576) {
    return Response.json({ ok: false, error: "PHONE_SNAPSHOT_TOO_LARGE" }, { status: 413 });
  }

  const authenticated = await verifyCryptoPhoneSignature({
    secret: env.CRYPTO_PHONE_BRIDGE_SECRET, timestamp, nonce, signature, rawBody
  });
  if (!authenticated) {
    return Response.json({ ok: false, error: "PHONE_BRIDGE_AUTH_FAILED" }, {
      status: 401, headers: { "cache-control": "no-store" }
    });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return Response.json({ ok: false, error: "INVALID_PHONE_SNAPSHOT" }, { status: 400 });
  }
  const snapshot = sanitizeCryptoPhoneSnapshot(body);
  if (!snapshot) {
    return Response.json({ ok: false, error: "INVALID_PHONE_SNAPSHOT" }, { status: 400 });
  }

  try {
    const result = await saveCryptoPhoneSnapshot(
      env.CTRADER_DB, snapshot, nonce, timestamp
    );
    if (result.replay) {
      return Response.json({ ok: false, error: "PHONE_REQUEST_REPLAY_REJECTED" }, {
        status: 409, headers: { "cache-control": "no-store" }
      });
    }
    return Response.json({ ok: true, saved: true, receivedAt: result.receivedAt }, {
      headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }
    });
  } catch {
    return Response.json({ ok: false, error: "PHONE_STATUS_SAVE_FAILED" }, {
      status: 503, headers: { "cache-control": "no-store" }
    });
  }
}
