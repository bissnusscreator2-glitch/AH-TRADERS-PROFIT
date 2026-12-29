import { pushDiagnosticLog } from './adminCenterStore.ts';

export type BinanceVenue = 'spot' | 'futures';

export interface BinanceVenueGeoState {
  venue: BinanceVenue;
  primaryHost: string;
  officialMarketDataHost: string | null;
  blocked451: boolean;
  blockedUntilMs: number;
  lastStatus: number | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  activeFallbackProvider: string | null;
}

const GEO_BLOCK_COOLDOWN_MS = 10 * 60_000;

const venueStates: Record<BinanceVenue, BinanceVenueGeoState> = {
  spot: {
    venue: 'spot',
    primaryHost: 'api.binance.com',
    officialMarketDataHost: 'data-api.binance.vision',
    blocked451: false,
    blockedUntilMs: 0,
    lastStatus: null,
    lastCheckedAt: null,
    lastError: null,
    activeFallbackProvider: null,
  },
  futures: {
    venue: 'futures',
    primaryHost: 'fapi.binance.com',
    officialMarketDataHost: null,
    blocked451: false,
    blockedUntilMs: 0,
    lastStatus: null,
    lastCheckedAt: null,
    lastError: null,
    activeFallbackProvider: null,
  },
};

export function isBinanceVenueGeoBlocked(venue: BinanceVenue): boolean {
  const s = venueStates[venue];
  if (!s.blocked451) return false;
  if (Date.now() > s.blockedUntilMs) {
    s.blocked451 = false;
    s.blockedUntilMs = 0;
    return false;
  }
  return true;
}

export function recordBinanceVenueHttpStatus(
  venue: BinanceVenue,
  status: number,
  options?: { context?: string; fallbackProvider?: string | null; endpoint?: string }
): void {
  const s = venueStates[venue];
  s.lastStatus = status;
  s.lastCheckedAt = new Date().toISOString();

  if (status >= 200 && status < 300) {
    s.blocked451 = false;
    s.blockedUntilMs = 0;
    s.lastError = null;
    s.activeFallbackProvider = options?.fallbackProvider ?? null;
    return;
  }

  if (status === 451) {
    const wasBlocked = s.blocked451 && Date.now() <= s.blockedUntilMs;
    s.blocked451 = true;
    s.blockedUntilMs = Date.now() + GEO_BLOCK_COOLDOWN_MS;
    s.lastError = `HTTP 451: ${s.primaryHost} blocked requests from this server region.`;
    s.activeFallbackProvider =
      options?.fallbackProvider ?? (venue === 'spot' ? 'data-api.binance.vision / Bybit Spot' : 'Bybit Linear v5 / OKX');

    if (!wasBlocked) {
      pushDiagnosticLog(
        'FEED',
        'WARN',
        `Binance ${venue === 'spot' ? 'Spot' : 'Futures'} REST returned HTTP 451 (regional restriction)`,
        `Host=${s.primaryHost} · Context=${options?.context || 'market-data'} · Fallback=${s.activeFallbackProvider}`,
        undefined,
        {
          title: `Binance ${venue === 'spot' ? 'Spot' : 'Futures'} HTTP 451 Regional Block`,
          affectedSection: 'Market Data & Crypto Feeds',
          endpoint: options?.endpoint || `https://${s.primaryHost}`,
          errorCategory: 'MARKET_GEO_BLOCK_451',
          whyHappened:
            'The deployed server outbound IP is located in a jurisdiction where Binance enforces legal geo-blocking (HTTP 451). This commonly differs from Build Preview when Preview and Production run in different cloud regions.',
          requiredFix:
            'Do not bypass Binance restrictions. Deploy the backend in a Binance-supported region for direct Binance access, or use supported public market-data fallbacks (Binance Vision public market data for Spot / Bybit Public v5 / OKX).',
        }
      );
    }
    return;
  }

  s.lastError = `HTTP ${status}`;
}

export function getBinanceGeoStatus(): {
  spot: BinanceVenueGeoState;
  futures: BinanceVenueGeoState;
  anyBlocked451: boolean;
} {
  // Refresh cooldown expiration before returning snapshot
  isBinanceVenueGeoBlocked('spot');
  isBinanceVenueGeoBlocked('futures');
  return {
    spot: { ...venueStates.spot },
    futures: { ...venueStates.futures },
    anyBlocked451: venueStates.spot.blocked451 || venueStates.futures.blocked451,
  };
}

/**
 * Fetches a public Binance Spot market-data path, trying the primary host first
 * and falling back strictly to Binance's official public market-data domain
 * (data-api.binance.vision) when HTTP 451 or transient failure occurs.
 * Never attaches API keys to the public market-data fallback domain.
 */
export async function fetchBinanceSpotPublic(
  pathAndQuery: string,
  options?: {
    primaryBaseUrl?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
    context?: string;
  }
): Promise<{ res: Response; host: string; usedFallback: boolean }> {
  const timeoutMs = options?.timeoutMs ?? 6000;
  const normalizedPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  const primaryBase = (options?.primaryBaseUrl || 'https://api.binance.com').replace(/\/+$/, '');
  const primaryHost = (() => {
    try {
      return new URL(primaryBase).host;
    } catch {
      return 'api.binance.com';
    }
  })();

  const isCustomOrTestnet = primaryHost !== 'api.binance.com';
  const skipPrimary = !isCustomOrTestnet && isBinanceVenueGeoBlocked('spot');

  if (!skipPrimary) {
    try {
      const res = await fetch(`${primaryBase}${normalizedPath}`, {
        headers: options?.headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!isCustomOrTestnet) {
        recordBinanceVenueHttpStatus('spot', res.status, {
          context: options?.context,
          endpoint: `${primaryBase}${normalizedPath.split('?')[0]}`,
        });
      }
      if (res.ok || (res.status !== 451 && res.status < 500)) {
        return { res, host: primaryHost, usedFallback: false };
      }
      if (isCustomOrTestnet) {
        return { res, host: primaryHost, usedFallback: false };
      }
    } catch {
      // Fall through to official public market-data endpoint below
    }
  }

  const visionUrl = `https://data-api.binance.vision${normalizedPath}`;
  const visionHeaders: Record<string, string> = { 'User-Agent': 'AH-TRADING/1.0' };
  const visionRes = await fetch(visionUrl, {
    headers: visionHeaders,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { res: visionRes, host: 'data-api.binance.vision', usedFallback: true };
}

export async function fetchBybitSpotTicker24hr(pair: string): Promise<{
  lastPrice: string;
  bidPrice: string;
  askPrice: string;
  priceChangePercent: string;
  highPrice: string;
  lowPrice: string;
} | null> {
  try {
    const res = await fetch(
      `https://api.bybit.com/v5/market/tickers?category=spot&symbol=${encodeURIComponent(pair)}`,
      { signal: AbortSignal.timeout(4500), headers: { 'User-Agent': 'AH-TRADING/1.0' } }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      result?: {
        list?: Array<{
          lastPrice?: string;
          bid1Price?: string;
          ask1Price?: string;
          price24hPcnt?: string;
          highPrice24h?: string;
          lowPrice24h?: string;
        }>;
      };
    };
    const item = body?.result?.list?.[0];
    if (!item?.lastPrice) return null;
    const pctNum = Number(item.price24hPcnt || 0) * 100;
    return {
      lastPrice: item.lastPrice,
      bidPrice: item.bid1Price || item.lastPrice,
      askPrice: item.ask1Price || item.lastPrice,
      priceChangePercent: Number.isFinite(pctNum) ? pctNum.toFixed(4) : '0',
      highPrice: item.highPrice24h || item.lastPrice,
      lowPrice: item.lowPrice24h || item.lastPrice,
    };
  } catch {
    return null;
  }
}

export async function fetchBybitSpotOrderbook(
  pair: string,
  limit = 50
): Promise<{ bids: Array<[string, string]>; asks: Array<[string, string]>; ts: number | null } | null> {
  try {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const res = await fetch(
      `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${encodeURIComponent(pair)}&limit=${safeLimit}`,
      { signal: AbortSignal.timeout(4500), headers: { 'User-Agent': 'AH-TRADING/1.0' } }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      result?: { b?: Array<[string, string]>; a?: Array<[string, string]>; ts?: number };
    };
    const r = body?.result;
    if (!r || (!r.b?.length && !r.a?.length)) return null;
    return { bids: r.b || [], asks: r.a || [], ts: typeof r.ts === 'number' ? r.ts : null };
  } catch {
    return null;
  }
}

export async function fetchBybitSpotTrades(
  pair: string,
  limit = 250
): Promise<Array<{ p: string; q: string; m: boolean; T: number }> | null> {
  try {
    const safeLimit = Math.max(1, Math.min(1000, limit));
    const res = await fetch(
      `https://api.bybit.com/v5/market/recent-trade?category=spot&symbol=${encodeURIComponent(pair)}&limit=${safeLimit}`,
      { signal: AbortSignal.timeout(4500), headers: { 'User-Agent': 'AH-TRADING/1.0' } }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      result?: { list?: Array<{ price: string; size: string; time: string; side: string }> };
    };
    const list = body?.result?.list || [];
    if (!list.length) return null;
    return list.map((t) => ({
      p: t.price,
      q: t.size,
      T: Number(t.time),
      m: String(t.side).toLowerCase() === 'sell',
    }));
  } catch {
    return null;
  }
}

export async function fetchBybitSpotKlines(
  pair: string,
  binanceInterval: string,
  limit = 500,
  endTimeMs?: number
): Promise<Array<Array<string | number>> | null> {
  const map: Record<string, string> = {
    '1m': '1',
    '3m': '3',
    '5m': '5',
    '15m': '15',
    '30m': '30',
    '1h': '60',
    '2h': '120',
    '4h': '240',
    '6h': '360',
    '12h': '720',
    '1d': 'D',
    '1w': 'W',
    '1M': 'M',
  };
  const interval = map[binanceInterval];
  if (!interval) return null;
  try {
    const safeLimit = Math.max(1, Math.min(1000, limit));
    let url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(pair)}&interval=${interval}&limit=${safeLimit}`;
    if (endTimeMs && Number.isFinite(endTimeMs) && endTimeMs > 0) {
      url += `&end=${Math.floor(endTimeMs)}`;
    }
    const res = await fetch(url, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': 'AH-TRADING/1.0' },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      result?: { list?: Array<[string, string, string, string, string, string, string]> };
    };
    const list = body?.result?.list || [];
    if (!list.length) return null;
    // Bybit returns newest-first; reverse to oldest-first to match Binance kline order
    return list
      .slice()
      .reverse()
      .map((r) => [Number(r[0]), r[1], r[2], r[3], r[4], r[5]]);
  } catch {
    return null;
  }
}

export async function fetchBybitLinearOiHist(
  pair: string,
  binancePeriod: string,
  limit = 24
): Promise<Array<{ symbol?: string; sumOpenInterest?: string; sumOpenInterestValue?: string; timestamp?: number }> | null> {
  const map: Record<string, string> = { '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '4h': '4h', '1d': '1d' };
  const intervalTime = map[binancePeriod] || '1h';
  try {
    const res = await fetch(
      `https://api.bybit.com/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(pair)}&intervalTime=${intervalTime}&limit=${Math.min(50, limit)}`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      result?: { list?: Array<{ openInterest?: string; timestamp?: string }> };
    };
    const list = body?.result?.list || [];
    if (!list.length) return null;
    return list
      .slice()
      .reverse()
      .map((r) => ({
        symbol: pair,
        sumOpenInterest: r.openInterest,
        sumOpenInterestValue: undefined,
        timestamp: Number(r.timestamp || 0),
      }));
  } catch {
    return null;
  }
}

export async function fetchBybitLinearFundingHist(
  pair: string,
  limit = 18
): Promise<Array<{ symbol?: string; fundingRate?: string; fundingTime?: number }> | null> {
  try {
    const res = await fetch(
      `https://api.bybit.com/v5/market/funding/history?category=linear&symbol=${encodeURIComponent(pair)}&limit=${Math.min(50, limit)}`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      result?: { list?: Array<{ fundingRate?: string; fundingRateTimestamp?: string }> };
    };
    const list = body?.result?.list || [];
    if (!list.length) return null;
    return list.map((r) => ({
      symbol: pair,
      fundingRate: r.fundingRate,
      fundingTime: Number(r.fundingRateTimestamp || 0),
    }));
  } catch {
    return null;
  }
}

export async function fetchBybitLinearAccountRatio(
  pair: string,
  binancePeriod: string,
  limit = 24
): Promise<Array<{ longShortRatio?: string; timestamp?: number }> | null> {
  const map: Record<string, string> = { '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '4h': '4h', '1d': '1d' };
  const period = map[binancePeriod] || '1h';
  try {
    const res = await fetch(
      `https://api.bybit.com/v5/market/account-ratio?category=linear&symbol=${encodeURIComponent(pair)}&period=${period}&limit=${Math.min(50, limit)}`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      result?: { list?: Array<{ buyRatio?: string; sellRatio?: string; timestamp?: string }> };
    };
    const list = body?.result?.list || [];
    if (!list.length) return null;
    return list
      .slice()
      .reverse()
      .map((r) => {
        const buy = Number(r.buyRatio || 0);
        const sell = Number(r.sellRatio || 0);
        return {
          longShortRatio: sell > 0 ? (buy / sell).toFixed(4) : undefined,
          timestamp: Number(r.timestamp || 0),
        };
      });
  } catch {
    return null;
  }
}
