import { AGENTS, STRATEGY_DEFAULTS } from "./agents";

interface Pair {
  chainId: string;
  dexId: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  quoteToken?: { symbol?: string };
  priceUsd?: string;
  priceChange?: { h1?: number; h24?: number };
  volume?: { h24?: number };
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" }
});

export async function getLatestMarkets(): Promise<Pair[]> {
  const response = await fetch("https://api.dexscreener.com/token-profiles/latest/v1", {
    headers: { "accept": "application/json" }, cf: { cacheTtl: 15, cacheEverything: true }
  } as RequestInit);
  if (!response.ok) throw new Error(`DexScreener returned ${response.status}`);
  const tokens = await response.json() as Array<{ chainId: string; tokenAddress: string }>;
  const selected = tokens.filter(t => ["solana", "ethereum", "bsc", "base"].includes(t.chainId)).slice(0, 25);
  const batches = await Promise.all(selected.map(async token => {
    try {
      const r = await fetch(`https://api.dexscreener.com/token-pairs/v1/${encodeURIComponent(token.chainId)}/${encodeURIComponent(token.tokenAddress)}`);
      if (!r.ok) return [];
      return await r.json() as Pair[];
    } catch { return []; }
  }));
  const seen = new Set<string>();
  return batches.flat().filter(pair => {
    const key = pair.pairAddress || pair.baseToken?.address || "";
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a,b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0)).slice(0, 50);
}

export { json, AGENTS, STRATEGY_DEFAULTS };
