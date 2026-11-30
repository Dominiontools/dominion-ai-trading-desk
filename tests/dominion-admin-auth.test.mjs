import test from "node:test";
import assert from "node:assert/strict";
import {
  adminCorsHeaders, clearAdminSessionCookie, createAdminSessionCookie,
  isSameOriginRequest, verifyAdminPassword, verifyAdminSession
} from "../src/cloudflare/dominion-admin-auth.js";

const secret = "test-session-secret-that-is-long-enough-for-hmac";
const now = 1_800_000_000;

test("issues and verifies an eight-hour signed administrator cookie", async () => {
  const cookie = await createAdminSessionCookie(secret, now);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=None/);
  const value = cookie.split(";")[0];
  const request = new Request("https://desk.example.com/api/admin/session", {
    headers: { cookie: value }
  });
  assert.deepEqual(await verifyAdminSession(request, secret, now + 60), {
    ok: true, expiresAt: now + 8 * 60 * 60
  });
});

test("rejects missing, modified, expired and wrong-secret sessions", async () => {
  const cookie = await createAdminSessionCookie(secret, now);
  const value = cookie.split(";")[0];
  const validRequest = () => new Request("https://desk.example.com", { headers: { cookie: value } });
  assert.equal((await verifyAdminSession(new Request("https://desk.example.com"), secret, now)).error, "ADMIN_AUTH_REQUIRED");
  const altered = new Request("https://desk.example.com", { headers: { cookie: value.replace(/.$/, "x") } });
  assert.equal((await verifyAdminSession(altered, secret, now)).ok, false);
  assert.equal((await verifyAdminSession(validRequest(), secret, now + 8 * 60 * 60)).error, "ADMIN_SESSION_EXPIRED");
  assert.equal((await verifyAdminSession(validRequest(), "another-session-secret-that-is-long-enough", now)).ok, false);
});

test("checks administrator password without accepting weak configured secrets", async () => {
  assert.equal(await verifyAdminPassword("correct-horse-battery-staple-42", "correct-horse-battery-staple-42"), true);
  assert.equal(await verifyAdminPassword("wrong-password-value-123456", "correct-horse-battery-staple-42"), false);
  assert.equal(await verifyAdminPassword("short", "weak"), false);
});

test("allows same-origin and the Capacitor localhost origin only", () => {
  assert.equal(isSameOriginRequest(new Request("https://desk.example.com/api/admin/login", { headers: { origin: "https://desk.example.com" } })), true);
  assert.equal(isSameOriginRequest(new Request("https://desk.example.com/api/admin/login", { headers: { origin: "https://localhost" } })), true);
  assert.equal(isSameOriginRequest(new Request("https://desk.example.com/api/admin/login", { headers: { origin: "https://evil.example" } })), false);
});

test("sets credentialed CORS only for same-origin and Capacitor localhost", () => {
  const allowed = adminCorsHeaders(new Request("https://desk.example.com/api/admin/session", { headers: { origin: "https://localhost" } }));
  assert.equal(allowed.get("access-control-allow-origin"), "https://localhost");
  assert.equal(allowed.get("access-control-allow-credentials"), "true");
  const denied = adminCorsHeaders(new Request("https://desk.example.com/api/admin/session", { headers: { origin: "https://evil.example" } }));
  assert.equal(denied.get("access-control-allow-origin"), null);
  assert.match(clearAdminSessionCookie(), /Max-Age=0/);
});

test("rejects sessions issued too far in the future and passwords beyond the input cap", async () => {
  const futureCookie = (await createAdminSessionCookie(secret, Math.floor(Date.now() / 1000) + 60)).split(";")[0];
  const request = new Request("https://desk.example.com/api/admin/session", { headers: { cookie: futureCookie } });
  assert.equal((await verifyAdminSession(request, secret)).error, "ADMIN_SESSION_EXPIRED");
  assert.equal(await verifyAdminPassword("x".repeat(257), "x".repeat(257)), false);
});
