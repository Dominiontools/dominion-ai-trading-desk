import { AGENTS, STRATEGY_DEFAULTS } from "./agents";

interface Env {
  AI?: { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
  DB?: D1Database;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return json({
        name: "Dominion Grok",
        status: "scaffold_ready",
        mode: "paper_trading_only",
        message: "The backend is online. Market feeds and persistent storage still need configuration."
      });
    }

    if (request.method === "GET" && url.pathname === "/api/health") {
      return json({
        ok: true,
        project: "dominion-grok",
        paperTradingOnly: true,
        aiBindingConfigured: Boolean(env.AI),
        databaseConfigured: Boolean(env.DB),
        timestamp: new Date().toISOString()
      });
    }

    if (request.method === "GET" && url.pathname === "/api/agents") {
      return json({ agents: AGENTS, count: AGENTS.length });
    }

    if (request.method === "GET" && url.pathname === "/api/strategy") {
      return json({
        defaults: STRATEGY_DEFAULTS,
        note: "Demonstration settings are preserved for paper testing. The 40% sizing tier is highly aggressive and must never be enabled for real-money trading by default. Market-cap threshold remains unset pending confirmation."
      });
    }

    if (request.method === "POST" && url.pathname === "/api/ai/analyze") {
      if (!env.AI) return json({ error: "Workers AI binding is not configured yet." }, 503);
      let body: Record<string, unknown>;
      try {
        body = await request.json() as Record<string, unknown>;
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400);
      }
      // AI is advisory only. Rule-based risk validation remains authoritative.
      return json({
        error: "AI model selection and prompt are intentionally pending a verified free-tier model choice.",
        receivedFields: Object.keys(body),
        tradingAuthority: "none"
      }, 501);
    }

    return json({ error: "Not found" }, 404);
  }
};
