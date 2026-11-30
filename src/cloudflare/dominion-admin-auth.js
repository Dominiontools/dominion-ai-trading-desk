const encoder = new TextEncoder();
const COOKIE_NAME = "__Host-dominion_admin";
const SESSION_SECONDS = 8 * 60 * 60;

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch { return null; }
}
async function hmac(secret, value) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}
function safeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];
  return mismatch === 0;
}
export function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  return Boolean(origin && (origin === new URL(request.url).origin || origin === "https://localhost"));
}
export function adminCorsHeaders(request) {
  const origin = request.headers.get("origin");
  const allowed = origin === new URL(request.url).origin || origin === "https://localhost";
  const headers = new Headers({
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "vary": "Origin"
  });
  if (allowed && origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-credentials", "true");
    headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
    headers.set("access-control-allow-headers", "content-type");
  }
  return headers;
}
export async function verifyAdminPassword(password, configuredPassword) {
  if (typeof password !== "string" || typeof configuredPassword !== "string" ||
      configuredPassword.length < 16 || password.length < 16 || password.length > 256) return false;
  const [provided, expected] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(password)),
    crypto.subtle.digest("SHA-256", encoder.encode(configuredPassword))
  ]);
  return safeEqual(new Uint8Array(provided), new Uint8Array(expected));
}
export async function createAdminSessionCookie(sessionSecret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof sessionSecret !== "string" || sessionSecret.length < 32 || !Number.isSafeInteger(nowSeconds)) {
    throw new Error("Dominion administrator session secret is not configured.");
  }
  const payload = toBase64Url(encoder.encode(JSON.stringify({ sub: "dominion-admin", iat: nowSeconds, exp: nowSeconds + SESSION_SECONDS })));
  const signature = toBase64Url(await hmac(sessionSecret, payload));
  return `${COOKIE_NAME}=${payload}.${signature}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=None`;
}
export async function verifyAdminSession(request, sessionSecret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof sessionSecret !== "string" || sessionSecret.length < 32 || !Number.isSafeInteger(nowSeconds)) {
    return { ok: false, error: "ADMIN_AUTH_NOT_CONFIGURED" };
  }
  const cookieHeader = request.headers.get("cookie") ?? "";
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(COOKIE_NAME + "="));
  if (!cookie) return { ok: false, error: "ADMIN_AUTH_REQUIRED" };
  const value = cookie.slice(COOKIE_NAME.length + 1);
  const separator = value.lastIndexOf(".");
  if (separator <= 0) return { ok: false, error: "ADMIN_SESSION_INVALID" };
  const payload = value.slice(0, separator);
  const signature = fromBase64Url(value.slice(separator + 1));
  const payloadBytes = fromBase64Url(payload);
  if (!signature || !payloadBytes) return { ok: false, error: "ADMIN_SESSION_INVALID" };
  let claims;
  try { claims = JSON.parse(new TextDecoder().decode(payloadBytes)); }
  catch { return { ok: false, error: "ADMIN_SESSION_INVALID" }; }
  if (claims?.sub !== "dominion-admin" || !Number.isSafeInteger(claims.iat) ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= nowSeconds ||
      claims.iat > nowSeconds + 30 || claims.exp - claims.iat !== SESSION_SECONDS) {
    return { ok: false, error: "ADMIN_SESSION_EXPIRED" };
  }
  if (!safeEqual(signature, await hmac(sessionSecret, payload))) return { ok: false, error: "ADMIN_SESSION_INVALID" };
  return { ok: true, expiresAt: claims.exp };
}
export function clearAdminSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None`;
}
