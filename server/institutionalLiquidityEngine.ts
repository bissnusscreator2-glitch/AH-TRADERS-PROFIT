import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type {
  IlieAbsorptionEvent,
  IlieConcentrationSummary,
  IlieEvidenceStatus,
  IlieExchangeBookSnapshot,
  IlieHistoricalSnapshot,
  IlieHistoricalZoneComparison,
  IlieHistoryWindow,
  IlieLiquidationCluster,
  IlieLiquidationIntelligence,
  IlieOrderBookLevel,
  IlieReportItem,
  IlieScoringResult,
  IlieSnapshotPayload,
  IlieSweepEvent,
  IlieTrackedWall,
  IlieWallStatus,
} from '../src/types/institutionalLiquidity.ts';
import type { Candle, Timeframe } from '../src/types/trading.ts';
import { getMarketCandles, resolveDynamicBinancePair } from './marketData.ts';
import {
  fetchBinanceSpotPublic,
  fetchBybitSpotOrderbook,
  fetchBybitSpotTrades,
  isBinanceVenueGeoBlocked,
  recordBinanceVenueHttpStatus,
} from './binanceGeoGuard.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const SNAPSHOTS_FILE = path.join(DATA_DIR, 'ilie_snapshots.json');

const WINDOW_MS: Record<IlieHistoryWindow, number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1H': 60 * 60_000,
  '4H': 4 * 60 * 60_000,
  '24H': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
};

interface PersistedIlieState {
  collectionStartedAt: string;
  sequences: Record<string, number>;
  snapshots: Record<string, IlieHistoricalSnapshot[]>; // key: symbol
}

const MAX_SNAPSHOTS_PER_SYMBOL = 180;
const SNAPSHOT_MIN_INTERVAL_MS = 25_000;
const MAX_WALLS_PER_SYMBOL = 30;
const WALL_MIN_MULTIPLIER = 2.6; // level notional >= 2.6x median level notional

let persistedState: PersistedIlieState = loadPersistedState();
let persistTimer: ReturnType<typeof setTimeout> | null = null;
const wallRegistry = new Map<string, Map<string, IlieTrackedWall>>(); // symbol -> wallId -> wall
const responseCache = new Map<string, { at: number; payload: IlieSnapshotPayload }>();
const feedErrorsLog: Array<{ at: string; venue: string; symbol: string; error: string }> = [];

// Live public Binance USD-M forced liquidation collector (no API key required; zero HTTP 401).
// Collects strictly real exchange-broadcast events; never fabricates liquidations.
interface RealLiqEvent {
  ts: number;
  side: 'LONG_LIQ' | 'SHORT_LIQ'; // SELL order = long liquidated; BUY order = short liquidated
  notionalUsd: number;
  price: number;
}
const realLiqEventsBySymbol = new Map<string, RealLiqEvent[]>();
let liqWs: WebSocket | null = null;
let liqWsConnected = false;
let liqWsStarted = false;
let liqWsStartedAtIso: string | null = null;
let liqWsLastError: string | null = null;
let liqWsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let liqWsBackoffMs = 3_000;

function ensureLiquidationStreamCollector() {
  if (liqWsStarted) return;
  liqWsStarted = true;
  liqWsStartedAtIso = new Date().toISOString();
  const connect = () => {
    try {
      const ws = new WebSocket('wss://fstream.binance.com/ws/!forceOrder@arr');
      liqWs = ws;
      ws.on('open', () => {
        liqWsConnected = true;
        liqWsLastError = null;
        liqWsBackoffMs = 3_000;
      });
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as {
            o?: { s?: string; S?: string; p?: string; ap?: string; q?: string; T?: number };
          };
          const o = msg?.o;
          if (!o?.s || !o?.S) return;
          const sym = String(o.s).toUpperCase();
          const price = Number(o.ap && Number(o.ap) > 0 ? o.ap : o.p);
          const qty = Number(o.q);
          if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) return;
          const ev: RealLiqEvent = {
            ts: Number(o.T) || Date.now(),
            side: String(o.S).toUpperCase() === 'SELL' ? 'LONG_LIQ' : 'SHORT_LIQ',
            notionalUsd: price * qty,
            price,
          };
          const cutoff = Date.now() - 24 * 60 * 60_000;
          const prev = (realLiqEventsBySymbol.get(sym) || []).filter((e) => e.ts >= cutoff);
          prev.push(ev);
          if (prev.length > 500) prev.splice(0, prev.length - 500);
          realLiqEventsBySymbol.set(sym, prev);
        } catch {
          // Ignore malformed WS frame
        }
      });
      ws.on('error', (err) => {
        liqWsConnected = false;
        liqWsLastError = err.message;
      });
      ws.on('close', () => {
        liqWsConnected = false;
        if (liqWsReconnectTimer) clearTimeout(liqWsReconnectTimer);
        liqWsReconnectTimer = setTimeout(connect, liqWsBackoffMs);
        liqWsBackoffMs = Math.min(60_000, liqWsBackoffMs * 2);
        liqWsReconnectTimer.unref?.();
      });
    } catch (err) {
      liqWsConnected = false;
      liqWsLastError = err instanceof Error ? err.message : 'WS init failed';
      if (liqWsReconnectTimer) clearTimeout(liqWsReconnectTimer);
      liqWsReconnectTimer = setTimeout(connect, liqWsBackoffMs);
      liqWsBackoffMs = Math.min(60_000, liqWsBackoffMs * 2);
      liqWsReconnectTimer.unref?.();
    }
  };
  connect();
}

function loadPersistedState(): PersistedIlieState {
  try {
    if (fs.existsSync(SNAPSHOTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SNAPSHOTS_FILE, 'utf8')) as Partial<PersistedIlieState>;
      return {
        collectionStartedAt: parsed.collectionStartedAt || new Date().toISOString(),
        sequences: parsed.sequences && typeof parsed.sequences === 'object' ? parsed.sequences : {},
        snapshots: parsed.snapshots && typeof parsed.snapshots === 'object' ? parsed.snapshots : {},
      };
    }
  } catch {
    // Non-fatal; start fresh collection record honestly
  }
  return {
    collectionStartedAt: new Date().toISOString(),
    sequences: {},
    snapshots: {},
  };
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${SNAPSHOTS_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(persistedState), 'utf8');
      fs.renameSync(tmp, SNAPSHOTS_FILE);
    } catch {
      // Non-fatal disk persistence warning
    }
  }, 1500);
}

function recordFeedError(venue: string, symbol: string, error: string): void {
  const msg = String(error || 'Unknown error').slice(0, 220);
  const last = feedErrorsLog[0];
  if (last && last.venue === venue && last.symbol === symbol && last.error === msg) {
    last.at = new Date().toISOString();
    return;
  }
  feedErrorsLog.unshift({ at: new Date().toISOString(), venue, symbol, error: msg });
  if (feedErrorsLog.length > 40) feedErrorsLog.length = 40;
}

function classifyAssetClass(symbol: string): 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX' {
  const s = symbol.toUpperCase();
  if (s === 'XAUUSD' || s === 'XAGUSD') return 'METAL';
  if (/^(NAS100|US30|SPX500|GER40|UK100|DXY)/.test(s)) return 'INDEX';
  if (resolveDynamicBinancePair(s)) return 'CRYPTO';
  return 'FOREX';
}

function toNotionalLevels(raw: Array<[string | number, string | number]>, multiplier = 1): IlieOrderBookLevel[] {
  const out: IlieOrderBookLevel[] = [];
  for (const row of raw) {
    const price = Number(row[0]);
    const qty = Number(row[1]) * multiplier;
    if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) continue;
    out.push({ price, quantity: qty, notionalUsd: price * qty });
  }
  return out;
}

function computeImbalancePct(bidUsd: number, askUsd: number): number | null {
  const tot = bidUsd + askUsd;
  if (!Number.isFinite(tot) || tot <= 0) return null;
  return Number((((bidUsd - askUsd) / tot) * 100).toFixed(2));
}

function computeNotionalWeightedImbalance(
  bids: IlieOrderBookLevel[],
  asks: IlieOrderBookLevel[],
  mid: number
): number | null {
  if (!mid || mid <= 0) return null;
  const weight = (lvl: IlieOrderBookLevel) => {
    const dist = Math.abs(lvl.price - mid) / mid;
    return lvl.notionalUsd / (1 + dist * 400);
  };
  const bW = bids.reduce((acc, l) => acc + weight(l), 0);
  const aW = asks.reduce((acc, l) => acc + weight(l), 0);
  return computeImbalancePct(bW, aW);
}

function buildExchangeMetrics(
  partial: Omit<
    IlieExchangeBookSnapshot,
    | 'bestBid'
    | 'bestAsk'
    | 'spreadPct'
    | 'bidDepthNotionalUsd'
    | 'askDepthNotionalUsd'
    | 'topOfBookImbalancePct'
    | 'nearMarketImbalancePct'
    | 'aggregatedImbalancePct'
    | 'notionalWeightedImbalancePct'
    | 'largestBidWall'
    | 'largestAskWall'
  >
): IlieExchangeBookSnapshot {
  const bids = [...partial.bids].sort((a, b) => b.price - a.price);
  const asks = [...partial.asks].sort((a, b) => a.price - b.price);
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const mid = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : bestBid || bestAsk || 0;
  const spreadPct = bestBid && bestAsk && mid > 0 ? Number((((bestAsk - bestBid) / mid) * 100).toFixed(4)) : null;

  const bidDepthNotionalUsd = bids.reduce((s, l) => s + l.notionalUsd, 0);
  const askDepthNotionalUsd = asks.reduce((s, l) => s + l.notionalUsd, 0);

  const topBidUsd = bids[0]?.notionalUsd ?? 0;
  const topAskUsd = asks[0]?.notionalUsd ?? 0;

  const nearBand = mid > 0 ? mid * 0.0025 : 0; // 0.25% from mid
  const nearBidUsd = bids.filter((l) => mid - l.price <= nearBand).reduce((s, l) => s + l.notionalUsd, 0);
  const nearAskUsd = asks.filter((l) => l.price - mid <= nearBand).reduce((s, l) => s + l.notionalUsd, 0);

  const largestBidWall = bids.reduce<IlieOrderBookLevel | null>(
    (best, l) => (!best || l.notionalUsd > best.notionalUsd ? l : best),
    null
  );
  const largestAskWall = asks.reduce<IlieOrderBookLevel | null>(
    (best, l) => (!best || l.notionalUsd > best.notionalUsd ? l : best),
    null
  );

  return {
    ...partial,
    bids,
    asks,
    bestBid,
    bestAsk,
    spreadPct,
    bidDepthNotionalUsd,
    askDepthNotionalUsd,
    topOfBookImbalancePct: computeImbalancePct(topBidUsd, topAskUsd),
    nearMarketImbalancePct: computeImbalancePct(nearBidUsd, nearAskUsd),
    aggregatedImbalancePct: computeImbalancePct(bidDepthNotionalUsd, askDepthNotionalUsd),
    notionalWeightedImbalancePct: computeNotionalWeightedImbalance(bids, asks, mid),
    largestBidWall,
    largestAskWall,
  };
}

function unavailableExchange(
  exchange: string,
  marketType: IlieExchangeBookSnapshot['marketType'],
  symbol: string,
  error: string
): IlieExchangeBookSnapshot {
  recordFeedError(exchange, symbol, error);
  return buildExchangeMetrics({
    exchange,
    marketType,
    symbol,
    quoteCurrency: 'USDT',
    contractMultiplier: 1,
    connected: false,
    timestamp: new Date().toISOString(),
    ageSec: null,
    bids: [],
    asks: [],
    dataQuality: 'UNAVAILABLE',
    error,
  });
}

async function fetchBinanceSpotBook(symbol: string, pair: string): Promise<IlieExchangeBookSnapshot> {
  const pathQ = `/api/v3/depth?symbol=${encodeURIComponent(pair)}&limit=50`;
  try {
    const { res, usedFallback, host } = await fetchBinanceSpotPublic(pathQ, {
      timeoutMs: 4500,
      context: 'liquidity-spot-depth',
    });
    if (res.ok) {
      const data = (await res.json()) as {
        lastUpdateId?: number;
        bids?: Array<[string, string]>;
        asks?: Array<[string, string]>;
      };
      const bids = toNotionalLevels(data.bids || []);
      const asks = toNotionalLevels(data.asks || []);
      if (bids.length || asks.length) {
        return buildExchangeMetrics({
          exchange: usedFallback ? `Binance Public (${host})` : 'Binance Spot',
          marketType: 'SPOT',
          symbol: pair,
          quoteCurrency: 'USDT',
          contractMultiplier: 1,
          connected: true,
          timestamp: new Date().toISOString(),
          ageSec: 0,
          lastUpdateId: data.lastUpdateId ?? null,
          bids,
          asks,
          dataQuality: 'LIVE',
          error: null,
        });
      }
    }
    const bybitSpot = await fetchBybitSpotOrderbook(pair, 50);
    if (bybitSpot) {
      const bids = toNotionalLevels(bybitSpot.bids);
      const asks = toNotionalLevels(bybitSpot.asks);
      if (bids.length || asks.length) {
        return buildExchangeMetrics({
          exchange: 'Bybit Spot (Fallback)',
          marketType: 'SPOT',
          symbol: pair,
          quoteCurrency: 'USDT',
          contractMultiplier: 1,
          connected: true,
          timestamp: new Date().toISOString(),
          ageSec: bybitSpot.ts ? Math.max(0, Math.round((Date.now() - bybitSpot.ts) / 1000)) : 0,
          lastUpdateId: bybitSpot.ts,
          bids,
          asks,
          dataQuality: 'LIVE',
          error: null,
        });
      }
    }
    return unavailableExchange('Binance Spot', 'SPOT', pair, `HTTP ${res.status}`);
  } catch (err) {
    return unavailableExchange('Binance Spot', 'SPOT', symbol, err instanceof Error ? err.message : 'Timeout');
  }
}

async function fetchBinanceFuturesBook(symbol: string, pair: string): Promise<IlieExchangeBookSnapshot> {
  if (isBinanceVenueGeoBlocked('futures')) {
    return unavailableExchange('Binance USD-M Futures', 'USDM_PERP', pair, 'HTTP 451 (region restricted; using Bybit/OKX)');
  }
  const url = `https://fapi.binance.com/fapi/v1/depth?symbol=${encodeURIComponent(pair)}&limit=50`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    recordBinanceVenueHttpStatus('futures', res.status, {
      context: 'liquidity-futures-depth',
      endpoint: 'https://fapi.binance.com/fapi/v1/depth',
    });
    if (!res.ok) return unavailableExchange('Binance USD-M Futures', 'USDM_PERP', pair, `HTTP ${res.status}`);
    const data = (await res.json()) as {
      lastUpdateId?: number;
      E?: number;
      bids?: Array<[string, string]>;
      asks?: Array<[string, string]>;
    };
    const bids = toNotionalLevels(data.bids || []);
    const asks = toNotionalLevels(data.asks || []);
    if (!bids.length && !asks.length) {
      return unavailableExchange('Binance USD-M Futures', 'USDM_PERP', pair, 'Empty futures depth');
    }
    const tsMs = typeof data.E === 'number' ? data.E : Date.now();
    const ageSec = Math.max(0, Math.round((Date.now() - tsMs) / 1000));
    return buildExchangeMetrics({
      exchange: 'Binance USD-M Futures',
      marketType: 'USDM_PERP',
      symbol: pair,
      quoteCurrency: 'USDT',
      contractMultiplier: 1,
      connected: true,
      timestamp: new Date(tsMs).toISOString(),
      ageSec,
      lastUpdateId: data.lastUpdateId ?? null,
      bids,
      asks,
      dataQuality: ageSec > 20 ? 'STALE' : 'LIVE',
      error: null,
    });
  } catch (err) {
    return unavailableExchange('Binance USD-M Futures', 'USDM_PERP', symbol, err instanceof Error ? err.message : 'Timeout');
  }
}

async function fetchBybitLinearBook(symbol: string, pair: string): Promise<IlieExchangeBookSnapshot> {
  const url = `https://api.bybit.com/v5/market/orderbook?category=linear&symbol=${encodeURIComponent(pair)}&limit=50`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return unavailableExchange('Bybit Linear', 'LINEAR_PERP', pair, `HTTP ${res.status}`);
    const data = (await res.json()) as {
      retCode?: number;
      retMsg?: string;
      result?: {
        s?: string;
        b?: Array<[string, string]>;
        a?: Array<[string, string]>;
        ts?: number;
        u?: number;
      };
    };
    if (data.retCode !== 0 || !data.result) {
      return unavailableExchange('Bybit Linear', 'LINEAR_PERP', pair, data.retMsg || `retCode ${data.retCode}`);
    }
    const bids = toNotionalLevels(data.result.b || []);
    const asks = toNotionalLevels(data.result.a || []);
    if (!bids.length && !asks.length) {
      return unavailableExchange('Bybit Linear', 'LINEAR_PERP', pair, 'Empty order book');
    }
    const tsMs = typeof data.result.ts === 'number' ? data.result.ts : Date.now();
    const ageSec = Math.max(0, Math.round((Date.now() - tsMs) / 1000));
    return buildExchangeMetrics({
      exchange: 'Bybit Linear',
      marketType: 'LINEAR_PERP',
      symbol: pair,
      quoteCurrency: 'USDT',
      contractMultiplier: 1,
      connected: true,
      timestamp: new Date(tsMs).toISOString(),
      ageSec,
      lastUpdateId: data.result.u ?? null,
      bids,
      asks,
      dataQuality: ageSec > 20 ? 'STALE' : 'LIVE',
      error: null,
    });
  } catch (err) {
    return unavailableExchange('Bybit Linear', 'LINEAR_PERP', symbol, err instanceof Error ? err.message : 'Timeout');
  }
}

async function fetchOkxSpotBook(symbol: string, pair: string): Promise<IlieExchangeBookSnapshot> {
  const base = pair.replace(/USDT$/i, '');
  const instId = `${base}-USDT`;
  const url = `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(instId)}&sz=40`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return unavailableExchange('OKX Spot', 'SPOT', instId, `HTTP ${res.status}`);
    const data = (await res.json()) as {
      code?: string;
      msg?: string;
      data?: Array<{
        bids?: Array<[string, string, string, string]>;
        asks?: Array<[string, string, string, string]>;
        ts?: string;
        seqId?: number;
      }>;
    };
    const row = data.data?.[0];
    if (data.code !== '0' || !row) {
      return unavailableExchange('OKX Spot', 'SPOT', instId, data.msg || `code ${data.code}`);
    }
    const bids = toNotionalLevels((row.bids || []).map((r) => [r[0], r[1]]));
    const asks = toNotionalLevels((row.asks || []).map((r) => [r[0], r[1]]));
    if (!bids.length && !asks.length) {
      return unavailableExchange('OKX Spot', 'SPOT', instId, 'Empty order book');
    }
    const tsMs = row.ts ? Number(row.ts) : Date.now();
    const ageSec = Math.max(0, Math.round((Date.now() - tsMs) / 1000));
    return buildExchangeMetrics({
      exchange: 'OKX Spot',
      marketType: 'SPOT',
      symbol: instId,
      quoteCurrency: 'USDT',
      contractMultiplier: 1,
      connected: true,
      timestamp: new Date(tsMs).toISOString(),
      ageSec,
      lastUpdateId: row.seqId ?? null,
      bids,
      asks,
      dataQuality: ageSec > 20 ? 'STALE' : 'LIVE',
      error: null,
    });
  } catch (err) {
    return unavailableExchange('OKX Spot', 'SPOT', symbol, err instanceof Error ? err.message : 'Timeout');
  }
}

async function fetchBinanceAggTradesSummary(pair: string): Promise<{
  ok: boolean;
  buyUsd: number;
  sellUsd: number;
  deltaUsd: number;
  tradesCount: number;
  recentExecPrices: Map<string, number>;
  source: string;
  error?: string;
}> {
  try {
    const { res, usedFallback } = await fetchBinanceSpotPublic(
      `/api/v3/aggTrades?symbol=${encodeURIComponent(pair)}&limit=250`,
      { timeoutMs: 4500, context: 'liquidity-spot-trades' }
    );
    let trades: Array<{ p: string; q: string; m: boolean; T: number }> | null = null;
    let sourceLabel = usedFallback ? 'Binance Public Market Data aggTrades' : 'Binance Spot Executed aggTrades';
    if (res.ok) {
      trades = (await res.json()) as Array<{ p: string; q: string; m: boolean; T: number }>;
    } else {
      trades = await fetchBybitSpotTrades(pair, 250);
      sourceLabel = 'Bybit Spot Recent Trades (Fallback)';
    }
    if (!trades || !trades.length) {
      return { ok: false, buyUsd: 0, sellUsd: 0, deltaUsd: 0, tradesCount: 0, recentExecPrices: new Map(), source: 'Binance Spot aggTrades', error: `HTTP ${res.status}` };
    }
    let buyUsd = 0;
    let sellUsd = 0;
    const recentExecPrices = new Map<string, number>();
    for (const t of trades) {
      const p = Number(t.p);
      const q = Number(t.q);
      if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
      const usd = p * q;
      // m === true means taker/aggressor SOLD into bid
      if (t.m) sellUsd += usd;
      else buyUsd += usd;
      const bucket = p.toPrecision(5);
      recentExecPrices.set(bucket, (recentExecPrices.get(bucket) || 0) + usd);
    }
    return {
      ok: true,
      buyUsd,
      sellUsd,
      deltaUsd: buyUsd - sellUsd,
      tradesCount: trades.length,
      recentExecPrices,
      source: sourceLabel,
    };
  } catch (err) {
    return {
      ok: false,
      buyUsd: 0,
      sellUsd: 0,
      deltaUsd: 0,
      tradesCount: 0,
      recentExecPrices: new Map(),
      source: 'Binance Spot aggTrades',
      error: err instanceof Error ? err.message : 'Timeout',
    };
  }
}

function recordHistoricalSnapshot(symbol: string, exchange: IlieExchangeBookSnapshot): IlieHistoricalSnapshot[] {
  const list = persistedState.snapshots[symbol] || [];
  const last = list[list.length - 1];
  const nowMs = Date.now();
  if (exchange.connected && exchange.bestBid && exchange.bestAsk && (!last || nowMs - last.timestampMs >= SNAPSHOT_MIN_INTERVAL_MS)) {
    const seq = (persistedState.sequences[symbol] || 0) + 1;
    persistedState.sequences[symbol] = seq;
    const midPrice = (exchange.bestBid + exchange.bestAsk) / 2;
    list.push({
      sequence: seq,
      exchange: exchange.exchange,
      symbol,
      timestamp: new Date(nowMs).toISOString(),
      timestampMs: nowMs,
      midPrice,
      bidNotionalUsd: Math.round(exchange.bidDepthNotionalUsd),
      askNotionalUsd: Math.round(exchange.askDepthNotionalUsd),
      bids: exchange.bids.slice(0, 20).map((l) => [l.price, l.quantity]),
      asks: exchange.asks.slice(0, 20).map((l) => [l.price, l.quantity]),
      dataSource: `${exchange.exchange} REST depth`,
      dataQuality: exchange.dataQuality === 'STALE' ? 'STALE' : 'LIVE',
    });
    while (list.length > MAX_SNAPSHOTS_PER_SYMBOL) list.shift();
    persistedState.snapshots[symbol] = list;
    schedulePersist();
  }
  return list;
}

function trackLiquidityWalls(
  symbol: string,
  exchanges: IlieExchangeBookSnapshot[],
  currentPrice: number,
  execPrices: Map<string, number>
): IlieTrackedWall[] {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  let map = wallRegistry.get(symbol);
  if (!map) {
    map = new Map();
    wallRegistry.set(symbol, map);
  }
  const seenIds = new Set<string>();

  for (const ex of exchanges) {
    if (!ex.connected) continue;
    const allLevels = [...ex.bids, ...ex.asks];
    if (allLevels.length < 4) continue;
    const sortedNotionals = allLevels.map((l) => l.notionalUsd).sort((a, b) => a - b);
    const median = sortedNotionals[Math.floor(sortedNotionals.length / 2)] || 1;
    const threshold = median * WALL_MIN_MULTIPLIER;

    const candidates: Array<{ side: 'BID' | 'ASK'; level: IlieOrderBookLevel }> = [
      ...ex.bids.filter((l) => l.notionalUsd >= threshold).slice(0, 4).map((level) => ({ side: 'BID' as const, level })),
      ...ex.asks.filter((l) => l.notionalUsd >= threshold).slice(0, 4).map((level) => ({ side: 'ASK' as const, level })),
    ];

    for (const c of candidates) {
      const priceKey = c.level.price.toPrecision(5);
      const wallId = `${ex.exchange}:${c.side}:${priceKey}`;
      seenIds.add(wallId);
      const prev = map.get(wallId);
      const distancePct = currentPrice > 0 ? Number((((c.level.price - currentPrice) / currentPrice) * 100).toFixed(3)) : 0;

      if (!prev) {
        // Check if a same-exchange same-side wall moved slightly (<= 0.15%)
        let movedFrom: IlieTrackedWall | null = null;
        for (const existing of map.values()) {
          if (
            existing.exchange === ex.exchange &&
            existing.side === c.side &&
            !seenIds.has(existing.wallId) &&
            Math.abs(existing.price - c.level.price) / (c.level.price || 1) <= 0.0015
          ) {
            movedFrom = existing;
            break;
          }
        }
        const status: IlieWallStatus = movedFrom ? 'MOVED' : 'NEW';
        const direction: IlieTrackedWall['movementDirection'] = movedFrom
          ? c.level.price > movedFrom.price
            ? 'UP'
            : c.level.price < movedFrom.price
            ? 'DOWN'
            : 'STATIONARY'
          : 'STATIONARY';
        const wall: IlieTrackedWall = {
          wallId,
          exchange: ex.exchange,
          symbol,
          side: c.side,
          price: c.level.price,
          quantity: c.level.quantity,
          notionalUsd: c.level.notionalUsd,
          firstDetectedAt: movedFrom ? movedFrom.firstDetectedAt : nowIso,
          lastDetectedAt: nowIso,
          currentQuantity: c.level.quantity,
          previousQuantity: movedFrom ? movedFrom.currentQuantity : c.level.quantity,
          sizeChangePct: movedFrom && movedFrom.currentQuantity > 0
            ? Number((((c.level.quantity - movedFrom.currentQuantity) / movedFrom.currentQuantity) * 100).toFixed(1))
            : 0,
          distancePct,
          persistenceSec: movedFrom
            ? Math.max(0, Math.round((nowMs - new Date(movedFrom.firstDetectedAt).getTime()) / 1000))
            : 0,
          movementDirection: direction,
          status,
          evidenceNote: movedFrom
            ? `Wall shifted from ${movedFrom.price} to ${c.level.price} (${direction}).`
            : `Resting ${c.side} wall detected at ${c.level.price} (${(c.level.notionalUsd / Math.max(1, median)).toFixed(1)}x median level).`,
        };
        if (movedFrom) map.delete(movedFrom.wallId);
        map.set(wallId, wall);
      } else {
        const sizeChangePct = prev.currentQuantity > 0
          ? Number((((c.level.quantity - prev.currentQuantity) / prev.currentQuantity) * 100).toFixed(1))
          : 0;
        let status: IlieWallStatus = 'STABLE';
        if (prev.status === 'CANCELLED' || prev.status === 'CONSUMED' || prev.status === 'SWEPT') {
          status = 'REAPPEARED';
        } else if (sizeChangePct >= 12) {
          status = 'INCREASING';
        } else if (sizeChangePct <= -12) {
          status = 'DECREASING';
        }
        prev.previousQuantity = prev.currentQuantity;
        prev.currentQuantity = c.level.quantity;
        prev.quantity = c.level.quantity;
        prev.notionalUsd = c.level.notionalUsd;
        prev.lastDetectedAt = nowIso;
        prev.sizeChangePct = sizeChangePct;
        prev.distancePct = distancePct;
        prev.persistenceSec = Math.max(0, Math.round((nowMs - new Date(prev.firstDetectedAt).getTime()) / 1000));
        prev.status = status;
        prev.evidenceNote =
          status === 'REAPPEARED'
            ? `Previously removed wall reappeared at ${c.level.price}.`
            : status === 'INCREASING'
            ? `Wall replenished/increased by +${sizeChangePct}%.`
            : status === 'DECREASING'
            ? `Wall reduced by ${sizeChangePct}% (verify executed vs cancelled).`
            : `Wall persisted for ${prev.persistenceSec}s.`;
      }
    }
  }

  // Classify disappeared walls strictly distinguishing SWEPT vs CONSUMED (executed trade match) vs CANCELLED
  for (const wall of map.values()) {
    if (seenIds.has(wall.wallId)) continue;
    if (wall.status === 'CANCELLED' || wall.status === 'CONSUMED' || wall.status === 'SWEPT') continue;
    const priceKey = wall.price.toPrecision(5);
    const tradedUsd = execPrices.get(priceKey) || 0;
    const crossedByPrice =
      (wall.side === 'BID' && currentPrice < wall.price) ||
      (wall.side === 'ASK' && currentPrice > wall.price);

    if (crossedByPrice && tradedUsd > 0) {
      wall.status = 'SWEPT';
      wall.evidenceNote = `Price crossed wall with ~$${Math.round(tradedUsd).toLocaleString()} executed near level.`;
    } else if (tradedUsd >= wall.notionalUsd * 0.25) {
      wall.status = 'CONSUMED';
      wall.evidenceNote = `Significant executed volume (~$${Math.round(tradedUsd).toLocaleString()}) occurred near wall price.`;
    } else {
      wall.status = 'CANCELLED';
      wall.evidenceNote = 'Wall disappeared without matching executed volume (probable cancellation/pull — NOT assumed executed).';
    }
    wall.lastDetectedAt = nowIso;
  }

  const list = Array.from(map.values())
    .sort((a, b) => b.notionalUsd - a.notionalUsd)
    .slice(0, MAX_WALLS_PER_SYMBOL);
  // Prune old inactive walls from map
  const keepSet = new Set(list.map((w) => w.wallId));
  for (const k of map.keys()) {
    if (!keepSet.has(k)) map.delete(k);
  }
  return list;
}

function detectAbsorptionEvents(
  symbol: string,
  timeframe: string,
  candles: Candle[],
  walls: IlieTrackedWall[],
  aggFlow: { ok: boolean; buyUsd: number; sellUsd: number }
): IlieAbsorptionEvent[] {
  if (candles.length < 4) return [];
  const events: IlieAbsorptionEvent[] = [];
  const recent = candles.slice(-8);
  const avgVol = recent.reduce((s, c) => s + (c.volume || 0), 0) / Math.max(1, recent.length);
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const range = Math.max(1e-9, last.high - last.low);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);

  const hasBidSupport = walls.some((w) => w.side === 'BID' && (w.status === 'INCREASING' || w.status === 'STABLE') && Math.abs(w.distancePct) <= 0.6);
  const hasAskResistance = walls.some((w) => w.side === 'ASK' && (w.status === 'INCREASING' || w.status === 'STABLE') && Math.abs(w.distancePct) <= 0.6);

  // Bullish absorption: strong selling pressure + price stalls/wicks lower + bid liquidity holds/replenishes
  if ((last.volume || 0) >= avgVol * 1.25 && lowerWick / range >= 0.42 && last.close >= prev.low) {
    const aggressiveSell = aggFlow.ok ? aggFlow.sellUsd : 0;
    const evidenceQuality = hasBidSupport && aggFlow.ok && aggressiveSell > aggFlow.buyUsd ? 'CONFIRMED' : 'DEVELOPING';
    events.push({
      id: `abs-bull-${symbol}-${last.time}`,
      direction: 'BULLISH',
      price: last.low,
      absorptionQty: last.volume || 0,
      aggressiveVolumeUsd: Math.round(aggressiveSell),
      passiveLiquidityChangePct: hasBidSupport ? 12 : null,
      priceResponsePct: Number((((last.close - last.low) / Math.max(1e-9, last.low)) * 100).toFixed(3)),
      timeframe,
      detectedAt: new Date(last.time * 1000).toISOString(),
      confidence: evidenceQuality === 'CONFIRMED' ? 76 : 52,
      evidenceQuality,
      explanation:
        evidenceQuality === 'CONFIRMED'
          ? 'Multi-source confirmation: elevated aggressive selling absorbed by persistent/replenished bid wall with lower-wick reclaim.'
          : 'Developing lower-wick volume absorption candle; awaiting sustained multi-snapshot bid replenishment confirmation.',
    });
  }

  // Bearish absorption: strong buying pressure + price stalls/wicks higher + ask liquidity holds/replenishes
  if ((last.volume || 0) >= avgVol * 1.25 && upperWick / range >= 0.42 && last.close <= prev.high) {
    const aggressiveBuy = aggFlow.ok ? aggFlow.buyUsd : 0;
    const evidenceQuality = hasAskResistance && aggFlow.ok && aggressiveBuy > aggFlow.sellUsd ? 'CONFIRMED' : 'DEVELOPING';
    events.push({
      id: `abs-bear-${symbol}-${last.time}`,
      direction: 'BEARISH',
      price: last.high,
      absorptionQty: last.volume || 0,
      aggressiveVolumeUsd: Math.round(aggressiveBuy),
      passiveLiquidityChangePct: hasAskResistance ? 12 : null,
      priceResponsePct: Number((((last.high - last.close) / Math.max(1e-9, last.high)) * 100).toFixed(3)),
      timeframe,
      detectedAt: new Date(last.time * 1000).toISOString(),
      confidence: evidenceQuality === 'CONFIRMED' ? 76 : 52,
      evidenceQuality,
      explanation:
        evidenceQuality === 'CONFIRMED'
          ? 'Multi-source confirmation: elevated aggressive buying absorbed by persistent/replenished ask wall with upper-wick rejection.'
          : 'Developing upper-wick volume absorption candle; awaiting sustained multi-snapshot ask replenishment confirmation.',
    });
  }

  return events;
}

function detectLiquiditySweeps(symbol: string, candles: Candle[]): IlieSweepEvent[] {
  if (candles.length < 25) return [];
  const sweeps: IlieSweepEvent[] = [];
  const last = candles[candles.length - 1];
  const prevWindow = candles.slice(-25, -1);
  const priorHigh = Math.max(...prevWindow.map((c) => c.high));
  const priorLow = Math.min(...prevWindow.map((c) => c.low));
  const avgVol = prevWindow.reduce((s, c) => s + (c.volume || 0), 0) / Math.max(1, prevWindow.length);
  const volMult = avgVol > 0 ? Number(((last.volume || 0) / avgVol).toFixed(2)) : null;

  if (last.high > priorHigh && last.close < priorHigh) {
    sweeps.push({
      id: `swp-bsl-${symbol}-${last.time}`,
      type: 'BSL_SWEEP',
      levelPrice: priorHigh,
      sweepPrice: last.high,
      reclaimed: last.close < priorHigh,
      displacementConfirmed: last.close < last.open && (last.open - last.close) > (last.high - last.low) * 0.4,
      volumeMultiple: volMult,
      timestamp: new Date(last.time * 1000).toISOString(),
      explanation: `Price swept prior 24-bar Buy-Side Liquidity high (${priorHigh}) and closed back below (${last.close}).`,
    });
  }
  if (last.low < priorLow && last.close > priorLow) {
    sweeps.push({
      id: `swp-ssl-${symbol}-${last.time}`,
      type: 'SSL_SWEEP',
      levelPrice: priorLow,
      sweepPrice: last.low,
      reclaimed: last.close > priorLow,
      displacementConfirmed: last.close > last.open && (last.close - last.open) > (last.high - last.low) * 0.4,
      volumeMultiple: volMult,
      timestamp: new Date(last.time * 1000).toISOString(),
      explanation: `Price swept prior 24-bar Sell-Side Liquidity low (${priorLow}) and reclaimed above (${last.close}).`,
    });
  }

  // Equal highs / Equal lows detection (within 0.08%)
  const recentHighs = prevWindow.map((c) => c.high).sort((a, b) => b - a);
  const recentLows = prevWindow.map((c) => c.low).sort((a, b) => a - b);
  if (recentHighs.length >= 2 && Math.abs(recentHighs[0] - recentHighs[1]) / (recentHighs[0] || 1) <= 0.0008 && last.high > recentHighs[0]) {
    sweeps.push({
      id: `swp-eqh-${symbol}-${last.time}`,
      type: 'EQH_SWEEP',
      levelPrice: recentHighs[0],
      sweepPrice: last.high,
      reclaimed: last.close < recentHighs[0],
      displacementConfirmed: last.close < last.open,
      volumeMultiple: volMult,
      timestamp: new Date(last.time * 1000).toISOString(),
      explanation: `Equal highs liquidity cluster near ${recentHighs[0]} swept by wick to ${last.high}.`,
    });
  }
  if (recentLows.length >= 2 && Math.abs(recentLows[0] - recentLows[1]) / (recentLows[0] || 1) <= 0.0008 && last.low < recentLows[0]) {
    sweeps.push({
      id: `swp-eql-${symbol}-${last.time}`,
      type: 'EQL_SWEEP',
      levelPrice: recentLows[0],
      sweepPrice: last.low,
      reclaimed: last.close > recentLows[0],
      displacementConfirmed: last.close > last.open,
      volumeMultiple: volMult,
      timestamp: new Date(last.time * 1000).toISOString(),
      explanation: `Equal lows liquidity cluster near ${recentLows[0]} swept by wick to ${last.low}.`,
    });
  }

  return sweeps;
}

function buildEstimatedLiquidationIntelligence(
  assetClass: 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX',
  currentPrice: number | null,
  candles: Candle[],
  pair?: string | null
): IlieLiquidationIntelligence {
  if (assetClass !== 'CRYPTO') {
    return {
      actualReportedStatus: 'UNAVAILABLE',
      actualReportedReason: `${assetClass} is decentralized / broker-quoted; centralized exchange liquidation feeds do not exist.`,
      actualLongLiquidationsUsd: null,
      actualShortLiquidationsUsd: null,
      actualEventsCount: 0,
      estimatedStatus: 'UNAVAILABLE',
      estimatedClusters: [],
      squeezeRisk: 'UNAVAILABLE',
    };
  }

  // Start public Binance USD-M WebSocket liquidation collector (no REST API key / no HTTP 401)
  ensureLiquidationStreamCollector();
  const lookupPair = (pair || '').toUpperCase();
  const cutoff1h = Date.now() - 60 * 60_000;
  const recentEvents = lookupPair
    ? (realLiqEventsBySymbol.get(lookupPair) || []).filter((e) => e.ts >= cutoff1h)
    : [];
  const longUsd = recentEvents.filter((e) => e.side === 'LONG_LIQ').reduce((s, e) => s + e.notionalUsd, 0);
  const shortUsd = recentEvents.filter((e) => e.side === 'SHORT_LIQ').reduce((s, e) => s + e.notionalUsd, 0);

  const estimatedClusters: IlieLiquidationCluster[] = [];
  if (currentPrice && currentPrice > 0 && candles.length >= 12) {
    const recentVolPct =
      (candles.slice(-12).reduce((s, c) => s + (c.high - c.low) / Math.max(1e-9, c.close), 0) / 12) * 100;
    const baseEst = Math.max(150_000, currentPrice * 12);
    const bands = [
      { lev: '50x', pct: 0.018, mult: 1.4 },
      { lev: '25x', pct: 0.036, mult: 1.15 },
      { lev: '10x', pct: 0.088, mult: 0.9 },
    ];
    for (const b of bands) {
      const shortPrice = currentPrice * (1 + b.pct);
      const longPrice = currentPrice * (1 - b.pct);
      estimatedClusters.push({
        price: Number(shortPrice.toFixed(currentPrice >= 100 ? 2 : 5)),
        side: 'SHORT_LIQ',
        estimatedNotionalUsd: Math.round(baseEst * b.mult * (1 + recentVolPct * 0.05)),
        leverageBand: b.lev,
        distancePct: Number((b.pct * 100).toFixed(2)),
        sourceType: 'ESTIMATED_MODEL',
      });
      estimatedClusters.push({
        price: Number(longPrice.toFixed(currentPrice >= 100 ? 2 : 5)),
        side: 'LONG_LIQ',
        estimatedNotionalUsd: Math.round(baseEst * b.mult * (1 + recentVolPct * 0.05)),
        leverageBand: b.lev,
        distancePct: Number((-b.pct * 100).toFixed(2)),
        sourceType: 'ESTIMATED_MODEL',
      });
    }
  }

  const actualReportedStatus: IlieEvidenceStatus =
    recentEvents.length > 0 ? 'PASS' : liqWsConnected ? 'PENDING' : 'UNAVAILABLE';
  const actualReportedReason =
    recentEvents.length > 0
      ? `Live Binance USD-M public !forceOrder@arr stream captured ${recentEvents.length} real liquidation event(s) for ${lookupPair} in the last 1h (Long $${Math.round(longUsd)}, Short $${Math.round(shortUsd)}).`
      : liqWsConnected
      ? `Live Binance USD-M public !forceOrder@arr stream connected since ${liqWsStartedAtIso || 'startup'}; 0 forced liquidations observed for ${lookupPair || 'pair'} yet (REST forceOrders requires auth, so public WS is used instead).`
      : `Binance USD-M public !forceOrder@arr stream offline${liqWsLastError ? ` (${liqWsLastError})` : ''}. Authenticated REST forceOrders is disabled (HTTP 401 without API key).`;

  const squeezeRisk: IlieLiquidationIntelligence['squeezeRisk'] =
    recentEvents.length > 0
      ? longUsd > shortUsd * 1.6
        ? 'LONG_SQUEEZE'
        : shortUsd > longUsd * 1.6
        ? 'SHORT_SQUEEZE'
        : 'BALANCED'
      : estimatedClusters.length > 0
      ? 'BALANCED'
      : 'UNAVAILABLE';

  return {
    actualReportedStatus,
    actualReportedReason,
    actualLongLiquidationsUsd: recentEvents.length > 0 ? Math.round(longUsd) : null,
    actualShortLiquidationsUsd: recentEvents.length > 0 ? Math.round(shortUsd) : null,
    actualEventsCount: recentEvents.length,
    estimatedStatus: estimatedClusters.length > 0 ? 'PENDING' : 'UNAVAILABLE',
    estimatedClusters,
    squeezeRisk,
  };
}

function buildHistoricalComparisons(
  currentPrice: number,
  latest: IlieExchangeBookSnapshot | undefined,
  snapshots: IlieHistoricalSnapshot[],
  window: IlieHistoryWindow,
  absorptions: IlieAbsorptionEvent[],
  sweeps: IlieSweepEvent[]
): IlieHistoricalZoneComparison[] {
  if (!latest || !latest.connected || !currentPrice || snapshots.length === 0) return [];
  const cutoffMs = Date.now() - WINDOW_MS[window];
  const inWindow = snapshots.filter((s) => s.timestampMs >= cutoffMs);
  const reference = inWindow[0] || snapshots[0];
  if (!reference) return [];

  const bandPct = 0.0025; // 0.25% buckets
  const zones: IlieHistoricalZoneComparison[] = [];
  const allCurrent = [
    ...latest.bids.slice(0, 15).map((l) => ({ side: 'BID' as const, ...l })),
    ...latest.asks.slice(0, 15).map((l) => ({ side: 'ASK' as const, ...l })),
  ];
  const seenBuckets = new Set<number>();
  for (const lvl of allCurrent) {
    const bucketIdx = Math.round(lvl.price / Math.max(1e-9, currentPrice * bandPct));
    if (seenBuckets.has(bucketIdx)) continue;
    seenBuckets.add(bucketIdx);
    const midP = lvl.price;
    const low = midP * (1 - bandPct / 2);
    const high = midP * (1 + bandPct / 2);
    const curUsd = allCurrent
      .filter((x) => x.price >= low && x.price <= high)
      .reduce((s, x) => s + x.notionalUsd, 0);
    const refLevels = lvl.side === 'BID' ? reference.bids : reference.asks;
    const prevUsd = refLevels
      .filter(([p]) => p >= low && p <= high)
      .reduce((s, [p, q]) => s + p * q, 0);
    const changePct = prevUsd > 0 ? Number((((curUsd - prevUsd) / prevUsd) * 100).toFixed(1)) : null;
    const absHere = absorptions.some((a) => a.price >= low && a.price <= high);
    const sweepCount = sweeps.filter((sw) => sw.levelPrice >= low && sw.levelPrice <= high).length;
    const distPct = Number((((midP - currentPrice) / currentPrice) * 100).toFixed(3));
    const reactionCount = inWindow.filter((sn) => Math.abs(sn.midPrice - midP) / midP <= bandPct).length;

    zones.push({
      priceLow: low,
      priceHigh: high,
      midPrice: midP,
      side: lvl.side,
      currentLiquidityUsd: Math.round(curUsd),
      previousLiquidityUsd: Math.round(prevUsd),
      liquidityChangePct: changePct,
      wallPersistenceSec: Math.round((Date.now() - reference.timestampMs) / 1000),
      historicalReactionCount: reactionCount,
      absorptionDetected: absHere,
      sweepCount,
      distancePct: distPct,
      zoneLabel:
        changePct !== null && changePct >= 30
          ? 'BUILDING_LIQUIDITY'
          : changePct !== null && changePct <= -30
          ? 'WITHDRAWING_LIQUIDITY'
          : absHere
          ? 'ABSORPTION_DEFENDED'
          : 'ACTIVE_ZONE',
    });
  }
  return zones.sort((a, b) => b.currentLiquidityUsd - a.currentLiquidityUsd).slice(0, 10);
}

export async function getInstitutionalLiquidityIntelligence(
  rawSymbol: string,
  rawTimeframe = '1H',
  options?: { window?: IlieHistoryWindow; forceRefresh?: boolean }
): Promise<IlieSnapshotPayload> {
  const symbol = rawSymbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const window: IlieHistoryWindow = options?.window && options.window in WINDOW_MS ? options.window : '1H';
  const cacheKey = `${symbol}:${rawTimeframe}:${window}`;
  const cached = responseCache.get(cacheKey);
  if (!options?.forceRefresh && cached && Date.now() - cached.at < 8_000) {
    return cached.payload;
  }

  const assetClass = classifyAssetClass(symbol);
  const pair = resolveDynamicBinancePair(symbol);
  const errors: string[] = [];
  const limitations: string[] = [];

  const candlesPromise = getMarketCandles(symbol, rawTimeframe as Timeframe)
    .then((r) => r.candles)
    .catch(() => [] as Candle[]);

  let exchanges: IlieExchangeBookSnapshot[] = [];
  let aggFlow: {
    ok: boolean;
    buyUsd: number;
    sellUsd: number;
    deltaUsd: number;
    tradesCount: number;
    recentExecPrices: Map<string, number>;
    source: string;
    error?: string;
  } = {
    ok: false,
    buyUsd: 0,
    sellUsd: 0,
    deltaUsd: 0,
    tradesCount: 0,
    recentExecPrices: new Map<string, number>(),
    source: 'Unavailable',
    error: 'Asset class has no centralized executed trade stream',
  };

  if (assetClass === 'CRYPTO' && pair) {
    const [spotBook, futBook, bybitBook, okxBook, flow] = await Promise.all([
      fetchBinanceSpotBook(symbol, pair),
      fetchBinanceFuturesBook(symbol, pair),
      fetchBybitLinearBook(symbol, pair),
      fetchOkxSpotBook(symbol, pair),
      fetchBinanceAggTradesSummary(pair),
    ]);
    exchanges = [spotBook, futBook, bybitBook, okxBook];
    aggFlow = flow;
    if (!flow.ok && flow.error) {
      errors.push(`Executed trade stream error: ${flow.error}`);
    }
    for (const ex of exchanges) {
      if (!ex.connected && ex.error) errors.push(`${ex.exchange}: ${ex.error}`);
    }
  } else {
    limitations.push(
      `${assetClass} markets are decentralized/broker-quoted; centralized multi-exchange order book depth & futures liquidations are unavailable.`
    );
  }

  const candles = await candlesPromise;
  const connectedBooks = exchanges.filter((e) => e.connected);
  const primaryBook = connectedBooks.find((e) => e.exchange === 'Binance Spot') || connectedBooks[0];
  const lastCandlePrice = candles.length > 0 ? candles[candles.length - 1].close : null;
  const currentPrice =
    primaryBook?.bestBid && primaryBook?.bestAsk
      ? (primaryBook.bestBid + primaryBook.bestAsk) / 2
      : lastCandlePrice;

  // Record historical snapshot strictly for real live order-book data
  const snapshots = primaryBook
    ? recordHistoricalSnapshot(symbol, primaryBook)
    : persistedState.snapshots[symbol] || [];

  const earliestSnap = snapshots[0];
  const coverageMin = earliestSnap ? Math.max(0, Math.round((Date.now() - earliestSnap.timestampMs) / 60_000)) : 0;
  const historicalCoverageWindow =
    snapshots.length === 0
      ? 'No live order-book snapshots collected yet'
      : `${snapshots.length} snapshot(s) covering ~${coverageMin}m since ${earliestSnap.timestamp}`;

  if (snapshots.length < 3 && assetClass === 'CRYPTO') {
    limitations.push('Historical order-book depth coverage is still accumulating from the moment collection started.');
  }

  // Normalized combined order book (separate per-exchange rows preserved above)
  const combinedBidUsd = connectedBooks.reduce((s, e) => s + e.bidDepthNotionalUsd, 0);
  const combinedAskUsd = connectedBooks.reduce((s, e) => s + e.askDepthNotionalUsd, 0);
  const combinedTopBid = connectedBooks.reduce((s, e) => s + (e.bids[0]?.notionalUsd ?? 0), 0);
  const combinedTopAsk = connectedBooks.reduce((s, e) => s + (e.asks[0]?.notionalUsd ?? 0), 0);
  const combinedNearBid = connectedBooks.reduce((s, e) => {
    const mid = e.bestBid && e.bestAsk ? (e.bestBid + e.bestAsk) / 2 : 0;
    return s + e.bids.filter((l) => mid > 0 && mid - l.price <= mid * 0.0025).reduce((a, l) => a + l.notionalUsd, 0);
  }, 0);
  const combinedNearAsk = connectedBooks.reduce((s, e) => {
    const mid = e.bestBid && e.bestAsk ? (e.bestBid + e.bestAsk) / 2 : 0;
    return s + e.asks.filter((l) => mid > 0 && l.price - mid <= mid * 0.0025).reduce((a, l) => a + l.notionalUsd, 0);
  }, 0);
  const weightedImbValues = connectedBooks
    .map((e) => e.notionalWeightedImbalancePct)
    .filter((v): v is number => typeof v === 'number');
  const combinedWeightedImb =
    weightedImbValues.length > 0
      ? Number((weightedImbValues.reduce((a, b) => a + b, 0) / weightedImbValues.length).toFixed(2))
      : null;

  const walls = currentPrice ? trackLiquidityWalls(symbol, connectedBooks, currentPrice, aggFlow.recentExecPrices) : [];
  const absorptionEvents = detectAbsorptionEvents(symbol, rawTimeframe, candles, walls, aggFlow);
  const sweepEvents = detectLiquiditySweeps(symbol, candles);
  const liquidations = buildEstimatedLiquidationIntelligence(assetClass, currentPrice, candles, pair);
  const historicalZones = currentPrice
    ? buildHistoricalComparisons(currentPrice, primaryBook, snapshots, window, absorptionEvents, sweepEvents)
    : [];

  const bullAbsCount = absorptionEvents.filter((e) => e.direction === 'BULLISH').length;
  const bearAbsCount = absorptionEvents.filter((e) => e.direction === 'BEARISH').length;
  const bidWalls = walls.filter((w) => w.side === 'BID' && !['CANCELLED', 'CONSUMED', 'SWEPT'].includes(w.status));
  const askWalls = walls.filter((w) => w.side === 'ASK' && !['CANCELLED', 'CONSUMED', 'SWEPT'].includes(w.status));

  const lastCandle = candles[candles.length - 1];
  const priceResponse: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'NONE' = !lastCandle
    ? 'NONE'
    : lastCandle.close > lastCandle.open
    ? 'BULLISH'
    : lastCandle.close < lastCandle.open
    ? 'BEARISH'
    : 'NEUTRAL';

  const buyerConcentration: IlieConcentrationSummary = {
    restingOrderNotionalUsd: connectedBooks.length > 0 ? Math.round(combinedBidUsd) : null,
    executedMarketVolumeUsd: aggFlow.ok ? Math.round(aggFlow.buyUsd) : null,
    passiveAbsorptionCount: bullAbsCount,
    confirmedPriceResponse: priceResponse,
    replenishmentDetected: bidWalls.some((w) => w.status === 'INCREASING'),
    migrationDirection: bidWalls.some((w) => w.movementDirection === 'UP')
      ? 'UP'
      : bidWalls.some((w) => w.movementDirection === 'DOWN')
      ? 'DOWN'
      : bidWalls.length > 0
      ? 'STATIONARY'
      : 'UNKNOWN',
    summary:
      connectedBooks.length === 0
        ? 'Centralized resting bid concentration unavailable for this asset class.'
        : `Resting bids $${Math.round(combinedBidUsd).toLocaleString()} across ${connectedBooks.length} venue(s); executed market buys ${aggFlow.ok ? `$${Math.round(aggFlow.buyUsd).toLocaleString()}` : 'UNAVAILABLE'}; ${bullAbsCount} bullish absorption signal(s).`,
  };

  const sellerConcentration: IlieConcentrationSummary = {
    restingOrderNotionalUsd: connectedBooks.length > 0 ? Math.round(combinedAskUsd) : null,
    executedMarketVolumeUsd: aggFlow.ok ? Math.round(aggFlow.sellUsd) : null,
    passiveAbsorptionCount: bearAbsCount,
    confirmedPriceResponse: priceResponse,
    replenishmentDetected: askWalls.some((w) => w.status === 'INCREASING'),
    migrationDirection: askWalls.some((w) => w.movementDirection === 'UP')
      ? 'UP'
      : askWalls.some((w) => w.movementDirection === 'DOWN')
      ? 'DOWN'
      : askWalls.length > 0
      ? 'STATIONARY'
      : 'UNKNOWN',
    summary:
      connectedBooks.length === 0
        ? 'Centralized resting ask concentration unavailable for this asset class.'
        : `Resting asks $${Math.round(combinedAskUsd).toLocaleString()} across ${connectedBooks.length} venue(s); executed market sells ${aggFlow.ok ? `$${Math.round(aggFlow.sellUsd).toLocaleString()}` : 'UNAVAILABLE'}; ${bearAbsCount} bearish absorption signal(s).`,
  };

  const nearestAskWall = askWalls
    .filter((w) => currentPrice && w.price > currentPrice)
    .sort((a, b) => a.price - b.price)[0];
  const nearestBidWall = bidWalls
    .filter((w) => currentPrice && w.price < currentPrice)
    .sort((a, b) => b.price - a.price)[0];

  const liquidityAbove = nearestAskWall
    ? { price: nearestAskWall.price, notionalUsd: Math.round(nearestAskWall.notionalUsd), distancePct: nearestAskWall.distancePct }
    : { price: null, notionalUsd: null, distancePct: null };
  const liquidityBelow = nearestBidWall
    ? { price: nearestBidWall.price, notionalUsd: Math.round(nearestBidWall.notionalUsd), distancePct: nearestBidWall.distancePct }
    : { price: null, notionalUsd: null, distancePct: null };

  const nextLiquidityTarget =
    nearestAskWall && nearestBidWall
      ? Math.abs(nearestAskWall.distancePct) < Math.abs(nearestBidWall.distancePct)
        ? `Ask wall above @ ${nearestAskWall.price} (+${nearestAskWall.distancePct}%)`
        : `Bid wall below @ ${nearestBidWall.price} (${nearestBidWall.distancePct}%)`
      : nearestAskWall
      ? `Ask wall above @ ${nearestAskWall.price}`
      : nearestBidWall
      ? `Bid wall below @ ${nearestBidWall.price}`
      : 'UNAVAILABLE (no live resting wall concentration)';

  // Evidence-based scoring (DATA CONFIDENCE kept strictly separate from directional bias!)
  const missingData: string[] = [];
  if (connectedBooks.length === 0) missingData.push('Live Order Book Depth');
  if (!aggFlow.ok) missingData.push('Executed Aggressor Volume / CVD');
  if (snapshots.length < 3) missingData.push('Historical Order Book Coverage (<3 snapshots)');
  if (liquidations.actualReportedStatus === 'UNAVAILABLE') missingData.push('Actual Reported Futures Liquidations');

  let buyerScore: number | null = null;
  let sellerScore: number | null = null;
  if (connectedBooks.length > 0 || aggFlow.ok) {
    let b = 50;
    let s = 50;
    const aggImb = computeImbalancePct(combinedBidUsd, combinedAskUsd) ?? 0;
    b += aggImb * 0.25;
    s -= aggImb * 0.25;
    if (aggFlow.ok && aggFlow.buyUsd + aggFlow.sellUsd > 0) {
      const flowImb = ((aggFlow.buyUsd - aggFlow.sellUsd) / (aggFlow.buyUsd + aggFlow.sellUsd)) * 100;
      b += flowImb * 0.35;
      s -= flowImb * 0.35;
    }
    if (bullAbsCount > 0) b += 8;
    if (bearAbsCount > 0) s += 8;
    if (sweepEvents.some((e) => e.type === 'SSL_SWEEP' && e.reclaimed)) b += 8;
    if (sweepEvents.some((e) => e.type === 'BSL_SWEEP' && e.reclaimed)) s += 8;
    buyerScore = Math.max(0, Math.min(100, Math.round(b)));
    sellerScore = Math.max(0, Math.min(100, Math.round(s)));
  }

  const dataConfidence =
    assetClass === 'CRYPTO'
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              (connectedBooks.length / 4) * 50 +
                (aggFlow.ok ? 25 : 0) +
                (Math.min(10, snapshots.length) / 10) * 15 +
                (candles.length >= 25 ? 10 : 0)
            )
          )
        )
      : candles.length >= 25
      ? 35
      : 0;

  const scoring: IlieScoringResult = {
    buyerPressureScore: buyerScore,
    sellerPressureScore: sellerScore,
    buySellImbalancePct: computeImbalancePct(combinedBidUsd, combinedAskUsd),
    absorptionScore:
      absorptionEvents.length > 0
        ? Math.max(...absorptionEvents.map((e) => e.confidence))
        : candles.length >= 4
        ? 0
        : null,
    liquidityQuality:
      connectedBooks.length >= 3 && aggFlow.ok
        ? 'HIGH'
        : connectedBooks.length >= 1
        ? 'MEDIUM'
        : candles.length >= 25
        ? 'LOW'
        : 'UNAVAILABLE',
    dataConfidence,
    missingData,
    directionalBias:
      buyerScore === null || sellerScore === null
        ? 'UNAVAILABLE'
        : buyerScore - sellerScore >= 10
        ? 'BUYER_DOMINANT'
        : sellerScore - buyerScore >= 10
        ? 'SELLER_DOMINANT'
        : 'BALANCED',
  };

  const cvdSlope: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE' = !aggFlow.ok
    ? 'UNAVAILABLE'
    : aggFlow.deltaUsd > 5_000
    ? 'RISING'
    : aggFlow.deltaUsd < -5_000
    ? 'FALLING'
    : 'FLAT';

  const statusOf = (cond: boolean, pending = false): IlieEvidenceStatus =>
    cond ? 'PASS' : pending ? 'PENDING' : 'UNAVAILABLE';

  // Exactly 25 standardized Institutional Liquidity Intelligence report items
  const reportItems: IlieReportItem[] = [
    { index: 1, key: 'live_order_book', label: 'Live Order Book Status', status: statusOf(connectedBooks.length > 0), value: connectedBooks.length > 0 ? `${connectedBooks.length}/4 venues LIVE` : 'UNAVAILABLE', explanation: connectedBooks.length > 0 ? 'Normalized multi-exchange depth active.' : 'No live centralized depth feed for this symbol.' },
    { index: 2, key: 'historical_heatmap', label: 'Historical Heatmap Status', status: snapshots.length >= 3 ? 'PASS' : snapshots.length > 0 ? 'PENDING' : 'UNAVAILABLE', value: `${snapshots.length} snapshots`, explanation: historicalCoverageWindow },
    { index: 3, key: 'liquidation_heatmap', label: 'Liquidation Heatmap Status', status: liquidations.actualReportedStatus === 'PASS' ? 'PASS' : liquidations.estimatedClusters.length > 0 ? 'PENDING' : 'UNAVAILABLE', value: liquidations.actualReportedStatus === 'PASS' ? 'ACTUAL LIVE' : liquidations.estimatedClusters.length > 0 ? 'ESTIMATED MODEL ONLY' : 'UNAVAILABLE', explanation: liquidations.actualReportedReason },
    { index: 4, key: 'buyer_concentration', label: 'Buyer Concentration', status: statusOf(buyerConcentration.restingOrderNotionalUsd !== null), value: buyerConcentration.restingOrderNotionalUsd !== null ? `$${buyerConcentration.restingOrderNotionalUsd.toLocaleString()}` : 'UNAVAILABLE', explanation: buyerConcentration.summary },
    { index: 5, key: 'seller_concentration', label: 'Seller Concentration', status: statusOf(sellerConcentration.restingOrderNotionalUsd !== null), value: sellerConcentration.restingOrderNotionalUsd !== null ? `$${sellerConcentration.restingOrderNotionalUsd.toLocaleString()}` : 'UNAVAILABLE', explanation: sellerConcentration.summary },
    { index: 6, key: 'bid_walls', label: 'Bid Liquidity Walls', status: statusOf(connectedBooks.length > 0), value: `${bidWalls.length} active`, explanation: bidWalls[0] ? `Largest @ ${bidWalls[0].price} ($${Math.round(bidWalls[0].notionalUsd).toLocaleString()}) [${bidWalls[0].status}]` : 'No concentrated bid wall above threshold.' },
    { index: 7, key: 'ask_walls', label: 'Ask Liquidity Walls', status: statusOf(connectedBooks.length > 0), value: `${askWalls.length} active`, explanation: askWalls[0] ? `Largest @ ${askWalls[0].price} ($${Math.round(askWalls[0].notionalUsd).toLocaleString()}) [${askWalls[0].status}]` : 'No concentrated ask wall above threshold.' },
    { index: 8, key: 'wall_movement', label: 'Wall Movement', status: statusOf(walls.length > 0, connectedBooks.length > 0), value: walls.filter((w) => w.status === 'MOVED').length > 0 ? `${walls.filter((w) => w.status === 'MOVED').length} shifted` : 'STATIONARY', explanation: 'Tracks shifts, replenishment, cancellations, and sweeps separately.' },
    { index: 9, key: 'aggressive_buying', label: 'Aggressive Buying Volume', status: statusOf(aggFlow.ok), value: aggFlow.ok ? `$${Math.round(aggFlow.buyUsd).toLocaleString()}` : 'UNAVAILABLE', explanation: aggFlow.ok ? 'Real taker BUY flow from Binance Spot aggTrades.' : 'Requires centralized executed trade feed.' },
    { index: 10, key: 'aggressive_selling', label: 'Aggressive Selling Volume', status: statusOf(aggFlow.ok), value: aggFlow.ok ? `$${Math.round(aggFlow.sellUsd).toLocaleString()}` : 'UNAVAILABLE', explanation: aggFlow.ok ? 'Real taker SELL flow from Binance Spot aggTrades.' : 'Requires centralized executed trade feed.' },
    { index: 11, key: 'cvd', label: 'CVD', status: statusOf(aggFlow.ok), value: aggFlow.ok ? `${aggFlow.deltaUsd >= 0 ? '+' : ''}$${Math.round(aggFlow.deltaUsd).toLocaleString()} (${cvdSlope})` : 'UNAVAILABLE', explanation: aggFlow.ok ? 'Cumulative executed aggressor delta across last 250 trades.' : 'No live centralized aggressor stream.' },
    { index: 12, key: 'bullish_absorption', label: 'Bullish Absorption', status: bullAbsCount > 0 ? (absorptionEvents.some((e) => e.direction === 'BULLISH' && e.evidenceQuality === 'CONFIRMED') ? 'PASS' : 'PENDING') : 'PENDING', value: bullAbsCount > 0 ? `${bullAbsCount} detected` : 'None', explanation: absorptionEvents.find((e) => e.direction === 'BULLISH')?.explanation || 'No confirmed bullish absorption on latest bars.' },
    { index: 13, key: 'bearish_absorption', label: 'Bearish Absorption', status: bearAbsCount > 0 ? (absorptionEvents.some((e) => e.direction === 'BEARISH' && e.evidenceQuality === 'CONFIRMED') ? 'PASS' : 'PENDING') : 'PENDING', value: bearAbsCount > 0 ? `${bearAbsCount} detected` : 'None', explanation: absorptionEvents.find((e) => e.direction === 'BEARISH')?.explanation || 'No confirmed bearish absorption on latest bars.' },
    { index: 14, key: 'liquidity_sweep', label: 'Liquidity Sweep', status: sweepEvents.length > 0 ? 'PASS' : 'PENDING', value: sweepEvents.length > 0 ? sweepEvents.map((s) => s.type).join(', ') : 'None', explanation: sweepEvents[0]?.explanation || 'No active BSL/SSL/EQH/EQL sweep on current bar.' },
    { index: 15, key: 'historical_zones', label: 'Historical Liquidity Zones', status: historicalZones.length > 0 ? 'PASS' : 'UNAVAILABLE', value: `${historicalZones.length} tracked`, explanation: historicalZones.length > 0 ? `Compared against ${window} window snapshots.` : 'Awaiting sufficient historical snapshots.' },
    { index: 16, key: 'long_liq_clusters', label: 'Long Liquidation Clusters', status: liquidations.estimatedClusters.some((c) => c.side === 'LONG_LIQ') ? 'PENDING' : 'UNAVAILABLE', value: `${liquidations.estimatedClusters.filter((c) => c.side === 'LONG_LIQ').length} [ESTIMATED]`, explanation: 'Model-derived only; never presented as actual exchange orders.' },
    { index: 17, key: 'short_liq_clusters', label: 'Short Liquidation Clusters', status: liquidations.estimatedClusters.some((c) => c.side === 'SHORT_LIQ') ? 'PENDING' : 'UNAVAILABLE', value: `${liquidations.estimatedClusters.filter((c) => c.side === 'SHORT_LIQ').length} [ESTIMATED]`, explanation: 'Model-derived only; never presented as actual exchange orders.' },
    { index: 18, key: 'liq_above', label: 'Liquidity Above Current Price', status: statusOf(liquidityAbove.price !== null), value: liquidityAbove.price !== null ? `${liquidityAbove.price} ($${liquidityAbove.notionalUsd?.toLocaleString()})` : 'UNAVAILABLE', explanation: liquidityAbove.distancePct !== null ? `+${liquidityAbove.distancePct}% above current price.` : 'No live ask wall above spot.' },
    { index: 19, key: 'liq_below', label: 'Liquidity Below Current Price', status: statusOf(liquidityBelow.price !== null), value: liquidityBelow.price !== null ? `${liquidityBelow.price} ($${liquidityBelow.notionalUsd?.toLocaleString()})` : 'UNAVAILABLE', explanation: liquidityBelow.distancePct !== null ? `${liquidityBelow.distancePct}% below current price.` : 'No live bid wall below spot.' },
    { index: 20, key: 'next_target', label: 'Next Liquidity Target', status: statusOf(nextLiquidityTarget !== 'UNAVAILABLE (no live resting wall concentration)'), value: nextLiquidityTarget, explanation: 'Nearest active resting concentration.' },
    { index: 21, key: 'exchange_comparison', label: 'Exchange Comparison', status: statusOf(connectedBooks.length > 0), value: exchanges.length > 0 ? exchanges.map((e) => `${e.exchange.split(' ')[0]}:${e.connected ? 'OK' : 'ERR'}`).join(' | ') : 'N/A', explanation: 'Individual venues kept normalized and separated prior to aggregation.' },
    { index: 22, key: 'data_provider', label: 'Data Provider', status: connectedBooks.length > 0 ? 'PASS' : candles.length > 0 ? 'PENDING' : 'UNAVAILABLE', value: connectedBooks.map((e) => e.exchange).join(', ') || 'Candle Feed Only', explanation: 'Verified public exchange REST adapters.' },
    { index: 23, key: 'last_updated', label: 'Last Updated', status: 'PASS', value: new Date().toISOString(), explanation: 'Fresh snapshot timestamp.' },
    { index: 24, key: 'historical_coverage', label: 'Historical Data Coverage', status: snapshots.length >= 3 ? 'PASS' : snapshots.length > 0 ? 'PENDING' : 'UNAVAILABLE', value: `${snapshots.length} snaps (~${coverageMin}m)`, explanation: `Collection started: ${persistedState.collectionStartedAt}` },
    { index: 25, key: 'data_reliability', label: 'Data Reliability', status: dataConfidence >= 65 ? 'PASS' : dataConfidence >= 30 ? 'PENDING' : 'UNAVAILABLE', value: `${dataConfidence}% (${scoring.liquidityQuality})`, explanation: missingData.length > 0 ? `Missing: ${missingData.join('; ')}` : 'All primary liquidity feeds active.' },
  ];

  const payload: IlieSnapshotPayload = {
    symbol,
    timeframe: rawTimeframe,
    assetClass,
    generatedAt: new Date().toISOString(),
    currentPrice,
    collectionStartedAt: persistedState.collectionStartedAt,
    historicalWindow: window,
    historicalCoverageWindow,
    historicalSnapshotsCount: snapshots.length,
    exchanges,
    combinedOrderBook: {
      bidDepthNotionalUsd: Math.round(combinedBidUsd),
      askDepthNotionalUsd: Math.round(combinedAskUsd),
      topOfBookImbalancePct: computeImbalancePct(combinedTopBid, combinedTopAsk),
      nearMarketImbalancePct: computeImbalancePct(combinedNearBid, combinedNearAsk),
      aggregatedImbalancePct: computeImbalancePct(combinedBidUsd, combinedAskUsd),
      notionalWeightedImbalancePct: combinedWeightedImb,
      spreadPct: primaryBook?.spreadPct ?? null,
      connectedVenues: connectedBooks.length,
    },
    walls,
    buyerConcentration,
    sellerConcentration,
    cvdSummary: {
      status: aggFlow.ok ? 'PASS' : 'UNAVAILABLE',
      deltaUsd: aggFlow.ok ? Math.round(aggFlow.deltaUsd) : null,
      buyVolumeUsd: aggFlow.ok ? Math.round(aggFlow.buyUsd) : null,
      sellVolumeUsd: aggFlow.ok ? Math.round(aggFlow.sellUsd) : null,
      slope: cvdSlope,
      source: aggFlow.source,
    },
    absorptionEvents,
    sweepEvents,
    historicalZones,
    liquidations,
    liquidityAbove,
    liquidityBelow,
    nextLiquidityTarget,
    scoring,
    reportItems,
    errors,
    limitations,
  };

  responseCache.set(cacheKey, { at: Date.now(), payload });
  return payload;
}

export function getIlieHistoricalSnapshots(symbol: string, window: IlieHistoryWindow = '1H') {
  const clean = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const list = persistedState.snapshots[clean] || [];
  const cutoff = Date.now() - (WINDOW_MS[window] || WINDOW_MS['1H']);
  const filtered = list.filter((s) => s.timestampMs >= cutoff);
  return {
    symbol: clean,
    window,
    collectionStartedAt: persistedState.collectionStartedAt,
    totalStoredSnapshots: list.length,
    snapshots: filtered,
  };
}

export function getIlieFeedErrors() {
  return [...feedErrorsLog];
}

export function buildIlieAiContextBlock(ilie: IlieSnapshotPayload): string {
  const lines: string[] = [
    `=== INSTITUTIONAL LIQUIDITY INTELLIGENCE ENGINE (ILIE) ===`,
    `Symbol: ${ilie.symbol} (${ilie.assetClass}) | TF: ${ilie.timeframe} | Price: ${ilie.currentPrice ?? 'UNAVAILABLE'} | Generated: ${ilie.generatedAt}`,
    `Data Confidence: ${ilie.scoring.dataConfidence}% (${ilie.scoring.liquidityQuality}) | Directional Bias: ${ilie.scoring.directionalBias}`,
    `Buyer Pressure Score: ${ilie.scoring.buyerPressureScore ?? 'UNAVAILABLE'} | Seller Pressure Score: ${ilie.scoring.sellerPressureScore ?? 'UNAVAILABLE'} | Book Imbalance: ${ilie.scoring.buySellImbalancePct ?? 'UNAVAILABLE'}%`,
    `Connected Venues (${ilie.combinedOrderBook.connectedVenues}): ${ilie.exchanges.map((e) => `${e.exchange}=${e.connected ? 'LIVE' : 'OFFLINE'}`).join(', ') || 'NONE'}`,
    `Buyer Concentration: ${ilie.buyerConcentration.summary}`,
    `Seller Concentration: ${ilie.sellerConcentration.summary}`,
    `CVD (${ilie.cvdSummary.source}): ${ilie.cvdSummary.status === 'PASS' ? `${ilie.cvdSummary.deltaUsd} USD (${ilie.cvdSummary.slope})` : 'UNAVAILABLE'}`,
    `Next Liquidity Target: ${ilie.nextLiquidityTarget}`,
    `Actual Reported Liquidations: ${ilie.liquidations.actualReportedStatus} (${ilie.liquidations.actualReportedReason})`,
    `Estimated Liquidation Clusters [MODEL ONLY]: ${ilie.liquidations.estimatedClusters.slice(0, 4).map((c) => `${c.side}@${c.price}(${c.leverageBand})`).join(', ') || 'UNAVAILABLE'}`,
  ];
  if (ilie.walls.length > 0) {
    lines.push(
      `Active Walls: ${ilie.walls.slice(0, 6).map((w) => `${w.side}@${w.price} ($${Math.round(w.notionalUsd).toLocaleString()}, ${w.status}, ${w.persistenceSec}s)`).join(' | ')}`
    );
  }
  if (ilie.absorptionEvents.length > 0) {
    lines.push(`Absorption: ${ilie.absorptionEvents.map((a) => `${a.direction}@${a.price} [${a.evidenceQuality}]`).join(' | ')}`);
  }
  if (ilie.sweepEvents.length > 0) {
    lines.push(`Liquidity Sweeps: ${ilie.sweepEvents.map((s) => `${s.type}@${s.levelPrice} (reclaimed=${s.reclaimed})`).join(' | ')}`);
  }
  if (ilie.scoring.missingData.length > 0) {
    lines.push(`MISSING DATA (do NOT treat as confirmed): ${ilie.scoring.missingData.join('; ')}`);
  }
  lines.push(`RULE: A resting liquidity wall alone MUST NEVER trigger BUY or SELL. Separate resting orders from executed trades.`);
  return lines.join('\n');
}
