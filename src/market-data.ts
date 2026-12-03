export interface CachedPayload<T> {
  data: T;
  cachedAt: string;
  stale: boolean;
  source: string;
}

interface CoinPaprikaQuote {
  price?: number;
  percent_change_1h?: number;
  percent_change_24h?: number;
  high_24h?: number;
  low_24h?: number;
  volume_24h?: number;
  market_cap?: number;
}

interface CoinPaprikaTicker {
  id: string;
  name: string;
  symbol: string;
  last_updated: string;
  quotes?: { USD?: CoinPaprikaQuote };
}

interface DexPaprikaToken {
  chain?: string;
  address?: string;
  price_usd?: number;
  price_change_percentage_24h?: number;
  volume_usd_24h?: number;
  liquidity_usd?: number;
  fdv_usd?: number;
  txns_24h?: number;
  created_at?: string;
  name?: string;
  symbol?: string;
  "24h"?: {
    volume_usd?: number;
    buys?: number;
    sells?: number;
    last_price_usd_change?: number;
  };
  "1h"?: { last_price_usd_change?: number };
  "5m"?: { last_price_usd_change?: number };
}

interface DexPaprikaTokenSearch {
  results?: DexPaprikaToken[];
}

export interface MajorMarket {
  symbol: string;
  pair: string;
  priceUsd: number;
  change1hPercent: number | null;
  change24hPercent: number;
  high24h: number | null;
  low24h: number | null;
  volume24hUsd: number;
  marketCapUsd: number | null;
  updatedAt: string;
  source: "CoinPaprika free public API";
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
  change5mPercent: number | null;
  change1hPercent: number | null;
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
        expirationTtl: Math.max(ttlSeconds * 4, 600)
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

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function getMajorMarkets(env: MarketEnv): Promise<CachedPayload<MajorMarket[]>> {
  // CoinPaprika's keyless personal-use tier allows 20,000 calls/month.
  // Ten-minute cache keeps the three per-coin requests within that allowance.
  return cached<MajorMarket[]>(env, "majors:coinpaprika", 600, "CoinPaprika free public API", async () => {
    const ids = ["btc-bitcoin", "eth-ethereum", "sol-solana"];
    const rows = await Promise.all(ids.map((id) =>
      fetchJson<CoinPaprikaTicker>(`https://api.coinpaprika.com/v1/tickers/${id}`)
    ));
    return rows.map((row): MajorMarket => {
      const usd = row.quotes?.USD ?? {};
      return {
        symbol: row.symbol,
        pair: `${row.symbol}/USD`,
        priceUsd: Number(usd.price ?? 0),
        change1hPercent: numberOrNull(usd.percent_change_1h),
        change24hPercent: Number(usd.percent_change_24h ?? 0),
        high24h: numberOrNull(usd.high_24h),
        low24h: numberOrNull(usd.low_24h),
        volume24hUsd: Number(usd.volume_24h ?? 0),
        marketCapUsd: numberOrNull(usd.market_cap),
        updatedAt: row.last_updated,
        source: "CoinPaprika free public API"
      };
    }).filter((row) => Number.isFinite(row.priceUsd) && row.priceUsd > 0);
  });
}

interface DexScreenerProfile {
  chainId?: string;
  tokenAddress?: string;
  url?: string;
  icon?: string;
}

interface DexScreenerPair {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  priceUsd?: string | null;
  priceChange?: Record<string, number>;
  txns?: Record<string, { buys?: number; sells?: number }>;
  volume?: Record<string, number>;
  liquidity?: { usd?: number };
  fdv?: number | null;
  marketCap?: number | null;
  pairCreatedAt?: number | null;
}

export async function getLatestSolanaTokens(env: MarketEnv): Promise<CachedPayload<SolanaTokenMarket[]>> {
  return cached<SolanaTokenMarket[]>(env, "solana:latest-token-profiles", 60, "DexScreener public API (DexPaprika fallback)", async () => {
    let dexError = "DexScreener unavailable";
    try {
      const profiles = await fetchJson<DexScreenerProfile[]>("https://api.dexscreener.com/token-profiles/latest/v1");
      const profileByAddress = new Map<string, DexScreenerProfile>();
      for (const profile of profiles) {
        if (profile.chainId?.toLowerCase() === "solana" && profile.tokenAddress) {
          profileByAddress.set(profile.tokenAddress, profile);
        }
      }
      const addresses = [...profileByAddress.keys()].slice(0, 30);
      if (addresses.length) {
        const pairs = await fetchJson<DexScreenerPair[]>(
          `https://api.dexscreener.com/tokens/v1/solana/${addresses.map(encodeURIComponent).join(",")}`
        );
        const bestPair = new Map<string, DexScreenerPair>();
        for (const pair of pairs) {
          const address = pair.baseToken?.address;
          if (!address || !profileByAddress.has(address)) continue;
          const current = bestPair.get(address);
          if (!current || (pair.liquidity?.usd ?? 0) > (current.liquidity?.usd ?? 0)) bestPair.set(address, pair);
        }
        if (bestPair.size) {
          return addresses.map((address): SolanaTokenMarket => {
            const pair = bestPair.get(address);
            const profile = profileByAddress.get(address);
            const day = pair?.txns?.h24;
            return {
              chain: "solana",
              address,
              name: pair?.baseToken?.name ?? "Unknown token",
              symbol: pair?.baseToken?.symbol ?? "UNKNOWN",
              dex: pair?.dexId ?? null,
              pairAddress: pair?.pairAddress ?? null,
              pairUrl: pair?.url ?? profile?.url ?? null,
              priceUsd: numberOrNull(pair?.priceUsd),
              change5mPercent: numberOrNull(pair?.priceChange?.m5),
              change1hPercent: numberOrNull(pair?.priceChange?.h1),
              change24hPercent: numberOrNull(pair?.priceChange?.h24),
              volume24hUsd: numberOrNull(pair?.volume?.h24),
              liquidityUsd: numberOrNull(pair?.liquidity?.usd),
              marketCapUsd: numberOrNull(pair?.marketCap),
              fdvUsd: numberOrNull(pair?.fdv),
              buys24h: numberOrNull(day?.buys),
              sells24h: numberOrNull(day?.sells),
              pairCreatedAt: numberOrNull(pair?.pairCreatedAt),
              profileUrl: profile?.url ?? null,
              icon: profile?.icon ?? null
            };
          }).sort((a,b)=>(b.liquidityUsd??0)-(a.liquidityUsd??0));
        }
      }
    } catch (error) {
      dexError = error instanceof Error ? error.message : String(error);
    }

    // DexPaprika is the secondary free source if DexScreener is rate-limited.
    try {
      const query = new URLSearchParams({ order_by: "created_at", sort: "desc", limit: "50", detailed: "true" });
      const response = await fetchJson<DexPaprikaTokenSearch>(
        `https://api.dexpaprika.com/networks/solana/tokens/search?${query.toString()}`
      );
      return (response.results ?? []).map((token): SolanaTokenMarket => ({
        chain: "solana",
        address: token.address ?? "",
        name: token.name ?? "Unknown token",
        symbol: token.symbol ?? "UNKNOWN",
        dex: null,
        pairAddress: null,
        pairUrl: null,
        priceUsd: numberOrNull(token.price_usd),
        change5mPercent: numberOrNull(token["5m"]?.last_price_usd_change),
        change1hPercent: numberOrNull(token["1h"]?.last_price_usd_change),
        change24hPercent: numberOrNull(token.price_change_percentage_24h),
        volume24hUsd: numberOrNull(token.volume_usd_24h ?? token["24h"]?.volume_usd),
        liquidityUsd: numberOrNull(token.liquidity_usd),
        marketCapUsd: null,
        fdvUsd: numberOrNull(token.fdv_usd),
        buys24h: numberOrNull(token["24h"]?.buys),
        sells24h: numberOrNull(token["24h"]?.sells),
        pairCreatedAt: token.created_at ? Date.parse(token.created_at) : null,
        profileUrl: null,
        icon: null
      })).filter(token=>token.address.length>0);
    } catch (fallbackError) {
      const paprikaError = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      // GeckoTerminal new-pools is the third free source; it refreshes near real-time and supplies token metadata.
      try {
        interface GtPool {
          attributes: {
            address?: string; name?: string; pool_created_at?: string;
            base_token_price_usd?: string; fdv_usd?: string; market_cap_usd?: string; reserve_in_usd?: string;
            price_change_percentage?: Record<string, string>;
            volume_usd?: Record<string, string>;
            transactions?: Record<string, { buys?: number; sells?: number }>;
          };
          relationships?: { base_token?: { data?: { id?: string } }; dex?: { data?: { id?: string } } };
        }
        interface GtIncluded {
          id: string; type: string;
          attributes: { address?: string; name?: string; symbol?: string; image_url?: string };
        }
        interface GtResponse { data?: GtPool[]; included?: GtIncluded[]; }
        const query = new URLSearchParams({ include: "base_token,quote_token,dex", page: "1" });
        const response = await fetchJson<GtResponse>(
          "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?" + query.toString()
        );
        const included = new Map((response.included ?? []).map(item => [item.id, item]));
        return (response.data ?? []).map((pool): SolanaTokenMarket => {
          const baseId = pool.relationships?.base_token?.data?.id;
          const dexId = pool.relationships?.dex?.data?.id;
          const token = baseId ? included.get(baseId) : undefined;
          const dex = dexId ? included.get(dexId) : undefined;
          const attrs = pool.attributes;
          const transactions = attrs.transactions?.h24;
          return {
            chain: "solana",
            address: token?.attributes.address ?? baseId?.replace(/^solana_/, "") ?? "",
            name: token?.attributes.name ?? attrs.name?.split("/")[0]?.trim() ?? "Unknown token",
            symbol: token?.attributes.symbol ?? "UNKNOWN",
            dex: dex?.attributes.name ?? dexId ?? null,
            pairAddress: attrs.address ?? null,
            pairUrl: null,
            priceUsd: numberOrNull(attrs.base_token_price_usd),
            change5mPercent: numberOrNull(attrs.price_change_percentage?.m5),
            change1hPercent: numberOrNull(attrs.price_change_percentage?.h1),
            change24hPercent: numberOrNull(attrs.price_change_percentage?.h24),
            volume24hUsd: numberOrNull(attrs.volume_usd?.h24),
            liquidityUsd: numberOrNull(attrs.reserve_in_usd),
            marketCapUsd: numberOrNull(attrs.market_cap_usd),
            fdvUsd: numberOrNull(attrs.fdv_usd),
            buys24h: numberOrNull(transactions?.buys),
            sells24h: numberOrNull(transactions?.sells),
            pairCreatedAt: attrs.pool_created_at ? Date.parse(attrs.pool_created_at) : null,
            profileUrl: null,
            icon: token?.attributes.image_url ?? null
          };
        }).filter(token => token.address.length > 0);
      } catch (geckoError) {
        throw new Error(
          "DexScreener: " + dexError + "; DexPaprika: " + paprikaError +
          "; GeckoTerminal: " + (geckoError instanceof Error ? geckoError.message : String(geckoError))
        );
      }
    }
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
