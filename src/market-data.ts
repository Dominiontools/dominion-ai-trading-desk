export interface CachedPayload<T> {
  data: T;
  cachedAt: string;
  stale: boolean;
  source: string;
}

interface DexProfile {
  chainId?: string;
  tokenAddress?: string;
  url?: string;
  icon?: string;
  description?: string;
}

interface DexPair {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  quoteToken?: { symbol?: string };
  priceUsd?: string | null;
  priceChange?: Record<string, number>;
  txns?: Record<string, { buys?: number; sells?: number }>;
  volume?: Record<string, number>;
  liquidity?: { usd?: number };
  fdv?: number | null;
  marketCap?: number | null;
  pairCreatedAt?: number | null;
}

interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  highPrice: string;
  lowPrice: string;
  quoteVolume: string;
  closeTime: number;
}

export interface MajorMarket {
  symbol: string;
  pair: string;
  priceUsd: number;
  change24hPercent: number;
  high24h: number;
  low24h: number;
  volume24hUsd: number;
  updatedAt: string;
  source: "Binance public market data";
}

export interface SolanaTokenMarket {
  chain: "solana";
  address: string;
  name: string;
  symbol: string;
  dex: string | null;
  pairAddress: string | null;
  pairUrl: string | null;
  priceUsd: number | null;
  change24hPercent: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
  pairCreatedAt: number | null;
  profileUrl: string | null;
  icon: string | null;
}

type CacheBinding = {
  get<T = unknown>(key: string, type: "json"): Promise<T | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};

export interface MarketEnv {
  CACHE?: CacheBinding;
}

async function cached<T>(
  env: MarketEnv,
  key: string,
  ttlSeconds: number,
  source: string,
  load: () => Promise<T>
): Promise<CachedPayload<T>> {
  const cacheKey = `market:v1:${key}`;
  const previous = env.CACHE
    ? await env.CACHE.get<{ data: T; cachedAt: string }>(cacheKey, "json")
    : null;

  if (previous && Date.now() - Date.parse(previous.cachedAt) < ttlSeconds * 1000) {
    return { data: previous.data, cachedAt: previous.cachedAt, stale: false, source };
  }

  try {
    const data = await load();
    const cachedAt = new Date().toISOString();
    if (env.CACHE) {
      await env.CACHE.put(cacheKey, JSON.stringify({ data, cachedAt }), {
        expirationTtl: Math.max(ttlSeconds * 4, 300)
      });
    }
    return { data, cachedAt, stale: false, source };
  } catch (error) {
    if (previous) {
      return { data: previous.data, cachedAt: previous.cachedAt, stale: true, source };
    }
    throw error;
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "DominionGrok/0.1" }
  });
  if (!response.ok) {
    throw new Error(`Market source returned HTTP ${response.status}`);
  }
  return await response.json() as T;
}

export async function getMajorMarkets(env: MarketEnv): Promise<CachedPayload<MajorMarket[]>> {
  return cached<MajorMarket[]>(env, "majors:binance", 20, "Binance public market data", async () => {
    const symbols = encodeURIComponent(JSON.stringify(["BTCUSDT", "ETHUSDT", "SOLUSDT"]));
    const rows = await fetchJson<BinanceTicker[]>(
      `https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${symbols}`
    );
    return rows.map((row): MajorMarket => ({
      symbol: row.symbol.replace("USDT", ""),
      pair: row.symbol,
      priceUsd: Number(row.lastPrice),
      change24hPercent: Number(row.priceChangePercent),
      high24h: Number(row.highPrice),
      low24h: Number(row.lowPrice),
      volume24hUsd: Number(row.quoteVolume),
      updatedAt: new Date(row.closeTime).toISOString(),
      source: "Binance public market data"
    })).filter((row) => Number.isFinite(row.priceUsd) && row.priceUsd > 0);
  });
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function getLatestSolanaTokens(env: MarketEnv): Promise<CachedPayload<SolanaTokenMarket[]>> {
  return cached<SolanaTokenMarket[]>(env, "solana:latest-profiles", 60, "DEX Screener public API", async () => {
    const profiles = await fetchJson<DexProfile[]>(
      "https://api.dexscreener.com/token-profiles/latest/v1"
    );
    const seen = new Set<string>();
    const addresses = profiles
      .filter((profile) => profile.chainId?.toLowerCase() === "solana" && profile.tokenAddress)
      .map((profile) => profile.tokenAddress as string)
      .filter((address) => {
        if (seen.has(address)) return false;
        seen.add(address);
        return true;
      })
      .slice(0, 30);

    if (addresses.length === 0) return [];

    const [pairs] = await Promise.all([
      fetchJson<DexPair[]>(
        `https://api.dexscreener.com/tokens/v1/solana/${addresses.map(encodeURIComponent).join(",")}`
      )
    ]);

    const profileByAddress = new Map(
      profiles
        .filter((profile) => profile.chainId?.toLowerCase() === "solana" && profile.tokenAddress)
        .map((profile) => [profile.tokenAddress as string, profile])
    );

    const bestPair = new Map<string, DexPair>();
    for (const pair of pairs) {
      const address = pair.baseToken?.address;
      if (!address || !seen.has(address)) continue;
      const current = bestPair.get(address);
      if (!current || (pair.liquidity?.usd ?? 0) > (current.liquidity?.usd ?? 0)) {
        bestPair.set(address, pair);
      }
    }

    return addresses.map((address) => {
      const pair = bestPair.get(address);
      const profile = profileByAddress.get(address);
      const dayTxns = pair?.txns?.h24;
      return {
        chain: "solana" as const,
        address,
        name: pair?.baseToken?.name ?? "Unknown token",
        symbol: pair?.baseToken?.symbol ?? "UNKNOWN",
        dex: pair?.dexId ?? null,
        pairAddress: pair?.pairAddress ?? null,
        pairUrl: pair?.url ?? profile?.url ?? null,
        priceUsd: numberOrNull(pair?.priceUsd),
        change24hPercent: numberOrNull(pair?.priceChange?.h24),
        volume24hUsd: numberOrNull(pair?.volume?.h24),
        liquidityUsd: numberOrNull(pair?.liquidity?.usd),
        marketCapUsd: numberOrNull(pair?.marketCap),
        fdvUsd: numberOrNull(pair?.fdv),
        buys24h: numberOrNull(dayTxns?.buys),
        sells24h: numberOrNull(dayTxns?.sells),
        pairCreatedAt: numberOrNull(pair?.pairCreatedAt),
        profileUrl: profile?.url ?? null,
        icon: profile?.icon ?? null
      };
    }).sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  });
}

export function getMarketDataStatus(
  major: CachedPayload<MajorMarket[]>,
  solana: CachedPayload<SolanaTokenMarket[]>
) {
  return {
    ok: !major.stale && !solana.stale,
    staleSources: [
      ...(major.stale ? [major.source] : []),
      ...(solana.stale ? [solana.source] : [])
    ],
    updatedAt: {
      majors: major.cachedAt,
      solana: solana.cachedAt
    }
  };
}
