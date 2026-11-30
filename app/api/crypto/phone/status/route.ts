import {
  sanitizeCryptoPhoneSnapshot,
  saveCryptoPhoneSnapshot,
  verifyCryptoPhoneSignature
} from "../../../../../src/cloudflare/crypto-phone-bridge.js";
import { getCTraderRuntimeEnv } from "../../../../../src/cloudflare/next-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const env = getCTraderRuntimeEnv() as typeof getCTraderRuntimeEnv extends () => infer T ? T & {
    CRYPTO_PHONE_BRIDGE_SECRET?: string;
  } : never;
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
