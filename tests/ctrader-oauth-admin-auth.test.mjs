import test from "node:test";
import assert from "node:assert/strict";
import { createAdminSessionCookie } from "../src/cloudflare/dominion-admin-auth.js";
import { handleCTraderOAuthCallback } from "../src/cloudflare/ctrader-oauth-callback.js";

const secret = "test-session-secret-for-ctrader-oauth-that-is-long";
const now = 1_800_000_000;

test("rejects cTrader OAuth callback when Dominion administrator is not signed in", async () => {
  const request = new Request("https://desk.example/api/ctrader/oauth/callback?code=sample&state=" + "s".repeat(48));
  const response = await handleCTraderOAuthCallback(request, { DOMINION_SESSION_SECRET: secret });
  assert.equal(response.status, 401);
  assert.match(await response.text(), /Administrator sign-in required/);
});

test("does not reveal cTrader storage setup until admin session is valid", async () => {
  const cookie = (await createAdminSessionCookie(secret, now)).split(";")[0];
  const request = new Request("https://desk.example/api/ctrader/oauth/callback?code=sample&state=" + "s".repeat(48), {
    headers: { cookie }
  });
  const response = await handleCTraderOAuthCallback(request, { DOMINION_SESSION_SECRET: secret });
  assert.equal(response.status, 503);
  assert.match(await response.text(), /Secure cTrader storage is not configured/);
});
