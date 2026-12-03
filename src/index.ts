import { AGENTS, STRATEGY_DEFAULTS } from "./agents";
import { evaluateAgents } from "./agent-engine";
import {
  getLatestSolanaTokens,
  getMajorMarkets,
  getMarketDataStatus
} from "./market-data";

interface Env {
  AI?: { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
  DB?: D1Database;
  CACHE?: KVNamespace;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    }
  });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type"
        }
      });
    }

    if (request.method === "GET" && url.pathname === "/") {
      return json({
        name: "Dominion Grok",
        status: "market_data_integration",
        mode: "paper_trading_only",
        message: "Market data adapters are connected. Trading remains simulated only."
      });
    }

    if (request.method === "GET" && url.pathname === "/api/health") {
      return json({
        ok: true,
        project: "dominion-grok",
        paperTradingOnly: true,
        aiBindingConfigured: Boolean(env.AI),
        databaseConfigured: Boolean(env.DB),
        cacheConfigured: Boolean(env.CACHE),
        timestamp: new Date().toISOString()
      });
    }

    if (request.method === "GET" && url.pathname === "/api/agents") {
      return json({ agents: AGENTS, count: AGENTS.length });
    }

    if (request.method === "GET" && url.pathname === "/api/agents/status") {
      try {
        const [major, solana] = await Promise.all([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        let openPaperPositions = 0;
        if (env.DB) {
          const row = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM paper_trades WHERE status = 'OPEN'"
          ).first<{ count: number }>();
          openPaperPositions = row?.count ?? 0;
        }
        const marketStatus = getMarketDataStatus(major, solana);
        return json({
          ...evaluateAgents({
            majors: major.data,
            solana: solana.data,
            marketDataStale: !marketStatus.ok,
            databaseConfigured: Boolean(env.DB),
            openPaperPositions
          }),
          marketStatus
        });
      } catch (error) {
        return json({
          error: "Agent status could not be evaluated because market data is unavailable.",
          detail: error instanceof Error ? error.message : "Unknown agent status error"
        }, 502);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/strategy") {
      return json({
        defaults: STRATEGY_DEFAULTS,
        note: "Demonstration settings are preserved for paper testing. The 40% sizing tier is highly aggressive and must never be enabled for real-money trading by default. Market-cap threshold remains unset pending confirmation."
      });
    }

    if (request.method === "GET" && url.pathname === "/api/markets/majors") {
      try {
        const result = await getMajorMarkets(env);
        return json({
          source: result.source,
          updatedAt: result.cachedAt,
          stale: result.stale,
          markets: result.data
        });
      } catch (error) {
        return json({
          error: "Major-market data is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown market-data error"
        }, 502);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/markets/solana/latest") {
      try {
        const result = await getLatestSolanaTokens(env);
        return json({
          source: result.source,
          updatedAt: result.cachedAt,
          stale: result.stale,
          count: result.data.length,
          markets: result.data
        });
      } catch (error) {
        return json({
          error: "Solana token discovery is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown market-data error"
        }, 502);
      }
    }

    if (request.method === "GET" && url.pathname === "/api/markets/overview") {
      try {
        const [major, solana] = await Promise.all([
          getMajorMarkets(env),
          getLatestSolanaTokens(env)
        ]);
        return json({
          status: getMarketDataStatus(major, solana),
          majors: major.data,
          solana: {
            count: solana.data.length,
            markets: solana.data
          },
          tradingMode: "paper_only"
        });
      } catch (error) {
        return json({
          error: "Market overview is temporarily unavailable.",
          detail: error instanceof Error ? error.message : "Unknown market-data error"
        }, 502);
      }
    }

    if (request.method === "POST" && url.pathname === "/api/ai/analyze") {
      if (!env.AI) return json({ error: "Workers AI binding is not configured yet." }, 503);
      let body: Record<string, unknown>;
      try {
        body = await request.json() as Record<string, unknown>;
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400);
      }
      return json({
        error: "AI model selection and prompt are intentionally pending a verified free-tier model choice.",
        receivedFields: Object.keys(body),
        tradingAuthority: "none"
      }, 501);
    }

    return json({ error: "Not found" }, 404);
  }
};
