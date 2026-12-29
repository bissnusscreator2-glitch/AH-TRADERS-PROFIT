import type {
  FootprintAnalysisSummary,
  FootprintCandle,
  FootprintPriceLevel,
  FootprintVolumeCluster,
} from '../src/types/institutionalLiquidity.ts';
import type { Candle, Timeframe } from '../src/types/trading.ts';
import { getMarketCandles, resolveDynamicBinancePair } from './marketData.ts';
import {
  fetchBinanceSpotPublic,
  isBinanceVenueGeoBlocked,
  recordBinanceVenueHttpStatus,
} from './binanceGeoGuard.ts';

const TF_SECONDS: Record<string, number> = {
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1H': 3600,
  '2H': 7200,
  '4H': 14400,
  '1D': 86400,
  '1W': 604800,
};

const IMBALANCE_RATIO_THRESHOLD = 3.0; // Classic 3:1 (300%) diagonal imbalance threshold
const STACKED_MIN_COUNT = 3;

const footprintCache = new Map<string, { at: number; result: FootprintAnalysisSummary }>();
const closedCandleFootprintCache = new Map<string, FootprintCandle>();
const MAX_CLOSED_CANDLE_CACHE = 600;

function cacheClosedFootprintCandle(key: string, candle: FootprintCandle) {
  if (closedCandleFootprintCache.size >= MAX_CLOSED_CANDLE_CACHE) {
    const firstKey = closedCandleFootprintCache.keys().next().value;
    if (firstKey) closedCandleFootprintCache.delete(firstKey);
  }
  closedCandleFootprintCache.set(key, candle);
}

function classifyAssetClass(symbol: string): 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX' {
  const s = symbol.toUpperCase();
  if (s === 'XAUUSD' || s === 'XAGUSD') return 'METAL';
  if (/^(NAS100|US30|SPX500|GER40|UK100|DXY)/.test(s)) return 'INDEX';
  if (resolveDynamicBinancePair(s)) return 'CRYPTO';
  return 'FOREX';
}

function isNonCryptoMarketWeekendClosed(nowDate = new Date()): boolean {
  const day = nowDate.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = nowDate.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 22) return true;
  if (day === 0 && hour < 22) return true;
  return false;
}

function detectCandleGapWarnings(
  candles: Array<{ timestamp: number }>,
  tfSec: number,
  timeframe: string,
  assetClass: 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX'
): string[] {
  const warnings: string[] = [];
  if (candles.length < 2 || tfSec <= 0) return warnings;
  for (let i = 1; i < candles.length; i++) {
    const prevTs = candles[i - 1].timestamp;
    const curTs = candles[i].timestamp;
    const diff = curTs - prevTs;
    if (diff > tfSec * 1.5) {
      // Allow normal ~48h FX/Metals weekend gap between Friday close and Sunday/Monday open
      const gapHours = diff / 3600;
      const prevDay = new Date(prevTs * 1000).getUTCDay();
      if (assetClass !== 'CRYPTO' && prevDay === 5 && gapHours >= 36 && gapHours <= 56) {
        continue;
      }
      const fromStr = new Date(prevTs * 1000).toISOString().slice(11, 16);
      const toStr = new Date(curTs * 1000).toISOString().slice(11, 16);
      const missedBars = Math.max(1, Math.round(diff / tfSec) - 1);
      warnings.push(
        `Missing ${missedBars} ${timeframe} bar(s) between ${fromStr} and ${toStr} UTC — no fabricated filler candles inserted.`
      );
    }
  }
  return warnings.slice(-4);
}

function chooseNicePriceStep(candles: Candle[], symbol: string): number {
  const s = symbol.toUpperCase();
  if (
    s === 'EURUSD' ||
    s === 'GBPUSD' ||
    s === 'AUDUSD' ||
    s === 'NZDUSD' ||
    s === 'USDCHF' ||
    s === 'USDCAD' ||
    s === 'EURGBP'
  ) {
    return 0.0002; // 2 pips
  }
  if (/JPY$/.test(s)) return 0.02; // 2 pips JPY
  if (s === 'XAUUSD') return 0.5;
  if (s === 'XAGUSD') return 0.02;
  const recent = candles.slice(-16);
  const avgRange =
    recent.reduce((acc, c) => acc + Math.max(0, c.high - c.low), 0) / Math.max(1, recent.length);
  const target = avgRange / 9;
  if (!Number.isFinite(target) || target <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(target)));
  const norm = target / mag;
  if (norm < 1.5) return mag;
  if (norm < 3) return 2 * mag;
  if (norm < 7) return 5 * mag;
  return 10 * mag;
}

function bucketPrice(price: number, step: number): number {
  const decimals = Math.max(0, Math.min(8, Math.ceil(-Math.log10(step)) + 1));
  return Number((Math.round(price / step) * step).toFixed(decimals));
}

function computeValueArea(
  levelsDesc: FootprintPriceLevel[],
  pocPrice: number,
  totalVol: number
): { vah: number; val: number } {
  if (levelsDesc.length === 0) return { vah: pocPrice, val: pocPrice };
  if (totalVol <= 0) {
    return {
      vah: levelsDesc[0].price,
      val: levelsDesc[levelsDesc.length - 1].price,
    };
  }
  const pocIdx = Math.max(
    0,
    levelsDesc.findIndex((l) => l.price === pocPrice)
  );
  let accVol = levelsDesc[pocIdx].total_volume;
  let upper = pocIdx;
  let lower = pocIdx;
  const targetVol = totalVol * 0.7; // Standard 70% Value Area
  while (accVol < targetVol && (upper > 0 || lower < levelsDesc.length - 1)) {
    const upVol = upper > 0 ? levelsDesc[upper - 1].total_volume : -1;
    const dnVol = lower < levelsDesc.length - 1 ? levelsDesc[lower + 1].total_volume : -1;
    if (upVol >= dnVol && upper > 0) {
      upper -= 1;
      accVol += levelsDesc[upper].total_volume;
    } else if (lower < levelsDesc.length - 1) {
      lower += 1;
      accVol += levelsDesc[lower].total_volume;
    } else {
      break;
    }
  }
  return {
    vah: levelsDesc[upper].price,
    val: levelsDesc[lower].price,
  };
}

function analyzeCandleLevels(
  levelsRaw: FootprintPriceLevel[],
  open: number,
  high: number,
  low: number,
  close: number,
  isEstimated: boolean
): {
  levels: FootprintPriceLevel[];
  totalBid: number;
  totalAsk: number;
  totalVol: number;
  totalDelta: number;
  pocPrice: number;
  vahPrice: number;
  valPrice: number;
  volumeClusters: FootprintVolumeCluster[];
  buyImbCount: number;
  sellImbCount: number;
  stackedBuy: number[];
  stackedSell: number[];
  absorption: FootprintCandle['absorption'];
  exhaustion: FootprintCandle['exhaustion'];
  unfinishedHigh: boolean | null;
  unfinishedLow: boolean | null;
  failedAuctionHigh: boolean | null;
  failedAuctionLow: boolean | null;
} {
  const levels = [...levelsRaw].sort((a, b) => b.price - a.price);
  let totalBid = 0;
  let totalAsk = 0;
  let pocPrice = levels[0]?.price ?? close;
  let maxVol = -1;
  let buyImbCount = 0;
  let sellImbCount = 0;

  for (let i = 0; i < levels.length; i++) {
    const cur = levels[i];
    cur.total_volume = Number((cur.bid_volume + cur.ask_volume).toFixed(4));
    cur.delta = Number((cur.ask_volume - cur.bid_volume).toFixed(4));
    totalBid += cur.bid_volume;
    totalAsk += cur.ask_volume;
    if (cur.total_volume > maxVol) {
      maxVol = cur.total_volume;
      pocPrice = cur.price;
    }

    const below = levels[i + 1];
    const above = levels[i - 1];
    const buyRatio =
      below && below.bid_volume > 0
        ? cur.ask_volume / below.bid_volume
        : cur.ask_volume > 0
          ? 4
          : 1;
    const sellRatio =
      above && above.ask_volume > 0
        ? cur.bid_volume / above.ask_volume
        : cur.bid_volume > 0
          ? 4
          : 1;
    cur.buy_imbalance = cur.ask_volume > 0 && buyRatio >= IMBALANCE_RATIO_THRESHOLD;
    cur.sell_imbalance = cur.bid_volume > 0 && sellRatio >= IMBALANCE_RATIO_THRESHOLD;
    if (cur.buy_imbalance) buyImbCount++;
    if (cur.sell_imbalance) sellImbCount++;
    cur.imbalance_ratio = Number(Math.max(buyRatio, sellRatio).toFixed(2));
  }

  const stackedBuy: number[] = [];
  const stackedSell: number[] = [];
  let buyRun: number[] = [];
  let sellRun: number[] = [];
  for (const lvl of levels) {
    if (lvl.buy_imbalance) buyRun.push(lvl.price);
    else {
      if (buyRun.length >= STACKED_MIN_COUNT) stackedBuy.push(...buyRun);
      buyRun = [];
    }
    if (lvl.sell_imbalance) sellRun.push(lvl.price);
    else {
      if (sellRun.length >= STACKED_MIN_COUNT) stackedSell.push(...sellRun);
      sellRun = [];
    }
  }
  if (buyRun.length >= STACKED_MIN_COUNT) stackedBuy.push(...buyRun);
  if (sellRun.length >= STACKED_MIN_COUNT) stackedSell.push(...sellRun);

  const totalVol = totalBid + totalAsk;
  const totalDelta = totalAsk - totalBid;
  const { vah, val } = computeValueArea(levels, pocPrice, totalVol);

  const volumeClusters: FootprintVolumeCluster[] = [...levels]
    .sort((a, b) => b.total_volume - a.total_volume)
    .slice(0, 5)
    .map((l) => ({
      price: l.price,
      volume: Number(l.total_volume.toFixed(4)),
      delta: Number(l.delta.toFixed(4)),
      sharePct: totalVol > 0 ? Number(((l.total_volume / totalVol) * 100).toFixed(1)) : 0,
    }));

  // Absorption: strong aggressive delta opposing candle close direction
  let absorption: FootprintCandle['absorption'] = 'NONE';
  if (totalVol > 0) {
    const deltaPct = (totalDelta / totalVol) * 100;
    if (deltaPct <= -14 && close >= open) absorption = 'BULLISH';
    else if (deltaPct >= 14 && close <= open) absorption = 'BEARISH';
  }

  // Exhaustion: thin volume tail at candle extreme
  let exhaustion: FootprintCandle['exhaustion'] = 'NONE';
  if (levels.length >= 4 && maxVol > 0) {
    const topLvl = levels[0];
    const botLvl = levels[levels.length - 1];
    if (topLvl.total_volume < maxVol * 0.14 && close < high) exhaustion = 'BUY_EXHAUSTION';
    else if (botLvl.total_volume < maxVol * 0.14 && close > low) exhaustion = 'SELL_EXHAUSTION';
  }

  // Unfinished & Failed auctions ONLY computed on real executed trades (never claimed on estimated FX!)
  let unfinishedHigh: boolean | null = null;
  let unfinishedLow: boolean | null = null;
  let failedAuctionHigh: boolean | null = null;
  let failedAuctionLow: boolean | null = null;
  if (!isEstimated && levels.length >= 2) {
    const top = levels[0];
    const bot = levels[levels.length - 1];
    unfinishedHigh = top.bid_volume > 0 && top.ask_volume > 0;
    unfinishedLow = bot.bid_volume > 0 && bot.ask_volume > 0;
    const range = Math.max(1e-9, high - low);
    failedAuctionHigh = top.bid_volume === 0 || (top.total_volume < maxVol * 0.18 && close <= high - range * 0.3);
    failedAuctionLow = bot.ask_volume === 0 || (bot.total_volume < maxVol * 0.18 && close >= low + range * 0.3);
  }

  return {
    levels,
    totalBid: Number(totalBid.toFixed(4)),
    totalAsk: Number(totalAsk.toFixed(4)),
    totalVol: Number(totalVol.toFixed(4)),
    totalDelta: Number(totalDelta.toFixed(4)),
    pocPrice,
    vahPrice: vah,
    valPrice: val,
    volumeClusters,
    buyImbCount,
    sellImbCount,
    stackedBuy,
    stackedSell,
    absorption,
    exhaustion,
    unfinishedHigh,
    unfinishedLow,
    failedAuctionHigh,
    failedAuctionLow,
  };
}

function buildEstimatedTickVolumeCandle(
  symbol: string,
  timeframe: string,
  c: Candle,
  step: number,
  sourceLabel: string
): FootprintCandle {
  const safeVol = Math.max(0, Number(c.volume || 0));
  const range = Math.max(step, c.high - c.low);
  const startB = bucketPrice(c.low, step);
  const endB = bucketPrice(c.high, step);
  const buckets: number[] = [];
  for (let p = startB; p <= endB + step * 0.01 && buckets.length < 18; p += step) {
    buckets.push(bucketPrice(p, step));
  }
  if (buckets.length === 0) buckets.push(bucketPrice(c.close, step));

  const midBody = (c.open + c.close) / 2;
  const bullish = c.close >= c.open;
  const rawWeights = buckets.map((p) => {
    const distFromMid = Math.abs(p - midBody) / range;
    return Math.max(0.25, 1.35 - distFromMid);
  });
  const sumW = rawWeights.reduce((a, b) => a + b, 0) || 1;

  const levelsRaw: FootprintPriceLevel[] = buckets.map((p, idx) => {
    const lvlVol = (safeVol * rawWeights[idx]) / sumW;
    const pos = (p - c.low) / range;
    const askRatio = bullish
      ? Math.max(0.2, Math.min(0.82, 0.52 + (pos - 0.5) * 0.35 + ((c.close - c.open) / range) * 0.16))
      : Math.max(0.18, Math.min(0.78, 0.46 + (pos - 0.5) * 0.35 - ((c.open - c.close) / range) * 0.16));
    const ask_volume = Number((lvlVol * askRatio).toFixed(2));
    const bid_volume = Number((lvlVol * (1 - askRatio)).toFixed(2));
    return {
      price: p,
      bid_volume,
      ask_volume,
      total_volume: ask_volume + bid_volume,
      delta: ask_volume - bid_volume,
      imbalance_ratio: 1,
      buy_imbalance: false,
      sell_imbalance: false,
      data_source: sourceLabel,
      is_estimated: true,
    };
  });

  const stats = analyzeCandleLevels(levelsRaw, c.open, c.high, c.low, c.close, true);
  return {
    symbol,
    timeframe,
    timestamp: c.time,
    isoTime: new Date(c.time * 1000).toISOString(),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    price_levels: stats.levels,
    total_bid_volume: stats.totalBid,
    total_ask_volume: stats.totalAsk,
    total_volume: stats.totalVol,
    total_delta: stats.totalDelta,
    poc_price: stats.pocPrice,
    vah_price: stats.vahPrice,
    val_price: stats.valPrice,
    aggressive_buy_volume: stats.totalAsk,
    aggressive_sell_volume: stats.totalBid,
    volume_clusters: stats.volumeClusters,
    trade_count: null,
    stacked_buy_imbalances: stats.stackedBuy,
    stacked_sell_imbalances: stats.stackedSell,
    buy_imbalance_count: stats.buyImbCount,
    sell_imbalance_count: stats.sellImbCount,
    absorption: stats.absorption,
    exhaustion: stats.exhaustion,
    unfinished_auction_high: null,
    unfinished_auction_low: null,
    failed_auction_high: null,
    failed_auction_low: null,
    data_source: sourceLabel,
    data_quality: safeVol > 0 ? 'ESTIMATED_TICK_VOLUME' : 'UNAVAILABLE',
    is_estimated: true,
    freshness: Date.now() / 1000 - c.time <= (TF_SECONDS[timeframe] || 3600) * 2 ? 'LIVE' : 'STALE',
  };
}

interface ExecutedTradeTick {
  p: number;
  q: number;
  T: number;
  m: boolean; // true = taker SELL (hits bid), false = taker BUY (lifts ask)
}

async function fetchBinanceSpotTrades(pair: string): Promise<{ venue: string; trades: ExecutedTradeTick[] }> {
  const { res, usedFallback } = await fetchBinanceSpotPublic(
    `/api/v3/aggTrades?symbol=${encodeURIComponent(pair)}&limit=1000`,
    { timeoutMs: 4500, context: 'footprint-spot-trades' }
  );
  if (!res.ok) throw new Error(`Binance Spot aggTrades HTTP ${res.status}`);
  const raw = (await res.json()) as Array<{ p: string; q: string; T: number; m: boolean }>;
  const trades = raw
    .map((t) => ({ p: Number(t.p), q: Number(t.q), T: Number(t.T), m: Boolean(t.m) }))
    .filter((t) => Number.isFinite(t.p) && Number.isFinite(t.q) && t.p > 0 && t.q > 0);
  if (trades.length === 0) throw new Error('Binance Spot returned 0 trades');
  return { venue: usedFallback ? 'Binance Public Data' : 'Binance Spot', trades };
}

async function fetchBinanceFuturesTrades(pair: string): Promise<{ venue: string; trades: ExecutedTradeTick[] }> {
  if (isBinanceVenueGeoBlocked('futures')) {
    throw new Error('Binance Futures aggTrades HTTP 451 (region restricted)');
  }
  const res = await fetch(`https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(pair)}&limit=1000`, {
    signal: AbortSignal.timeout(4500),
  });
  recordBinanceVenueHttpStatus('futures', res.status, {
    context: 'footprint-futures-trades',
    endpoint: 'https://fapi.binance.com/fapi/v1/aggTrades',
  });
  if (!res.ok) throw new Error(`Binance Futures aggTrades HTTP ${res.status}`);
  const raw = (await res.json()) as Array<{ p: string; q: string; T: number; m: boolean }>;
  const trades = raw
    .map((t) => ({ p: Number(t.p), q: Number(t.q), T: Number(t.T), m: Boolean(t.m) }))
    .filter((t) => Number.isFinite(t.p) && Number.isFinite(t.q) && t.p > 0 && t.q > 0);
  if (trades.length === 0) throw new Error('Binance Futures returned 0 trades');
  return { venue: 'Binance Futures', trades };
}

async function fetchBybitPublicTrades(pair: string): Promise<{ venue: string; trades: ExecutedTradeTick[] }> {
  const res = await fetch(
    `https://api.bybit.com/v5/market/recent-trade?category=linear&symbol=${encodeURIComponent(pair)}&limit=1000`,
    { signal: AbortSignal.timeout(4500) }
  );
  if (!res.ok) throw new Error(`Bybit recent-trade HTTP ${res.status}`);
  const body = (await res.json()) as {
    result?: { list?: Array<{ price: string; size: string; time: string; side: string }> };
  };
  const list = body?.result?.list || [];
  const trades = list
    .map((t) => ({
      p: Number(t.price),
      q: Number(t.size),
      T: Number(t.time),
      m: String(t.side).toLowerCase() === 'sell',
    }))
    .filter((t) => Number.isFinite(t.p) && Number.isFinite(t.q) && t.p > 0 && t.q > 0);
  if (trades.length === 0) throw new Error('Bybit returned 0 trades');
  return { venue: 'Bybit Linear', trades };
}

async function fetchOkxPublicTrades(pair: string): Promise<{ venue: string; trades: ExecutedTradeTick[] }> {
  const base = pair.replace(/USDT$/, '');
  const instId = `${base}-USDT-SWAP`;
  const res = await fetch(
    `https://www.okx.com/api/v5/market/trades?instId=${encodeURIComponent(instId)}&limit=500`,
    { signal: AbortSignal.timeout(4500) }
  );
  if (!res.ok) throw new Error(`OKX trades HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: Array<{ px: string; sz: string; ts: string; side: string }>;
  };
  const list = body?.data || [];
  const trades = list
    .map((t) => ({
      p: Number(t.px),
      q: Number(t.sz),
      T: Number(t.ts),
      m: String(t.side).toLowerCase() === 'sell',
    }))
    .filter((t) => Number.isFinite(t.p) && Number.isFinite(t.q) && t.p > 0 && t.q > 0);
  if (trades.length === 0) throw new Error('OKX returned 0 trades');
  return { venue: 'OKX Swap', trades };
}

async function fetchBestRealCryptoTrades(pair: string): Promise<{
  venue: string;
  trades: ExecutedTradeTick[];
  errors: string[];
}> {
  const errors: string[] = [];
  const fetchers = [
    fetchBinanceSpotTrades,
    fetchBinanceFuturesTrades,
    fetchBybitPublicTrades,
    fetchOkxPublicTrades,
  ];
  for (const fn of fetchers) {
    try {
      const result = await fn(pair);
      if (result.trades.length > 0) {
        return { ...result, errors };
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Exchange feed failed');
    }
  }
  return { venue: 'UNAVAILABLE', trades: [], errors };
}

async function fetchBinanceHistoricalCandleTrades(
  pair: string,
  startMs: number,
  endMs: number,
  venueHint: string
): Promise<{ venue: string; trades: ExecutedTradeTick[]; capped: boolean } | null> {
  const safeEnd = Math.min(Date.now(), endMs);
  if (!Number.isFinite(startMs) || !Number.isFinite(safeEnd) || safeEnd <= startMs) return null;
  const maxSpan = 55 * 60_000; // Binance aggTrades startTime-endTime max span is 1 hour
  const clampedStart = Math.max(startMs, safeEnd - maxSpan);
  const endpoints =
    venueHint === 'Binance Futures'
      ? [
          ...(isBinanceVenueGeoBlocked('futures')
            ? []
            : [{ venue: 'Binance Futures', isFutures: true, pathQ: `/fapi/v1/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000`, url: `https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000` }]),
          { venue: 'Binance Spot', isFutures: false, pathQ: `/api/v3/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000`, url: `https://api.binance.com/api/v3/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000` },
        ]
      : [
          { venue: 'Binance Spot', isFutures: false, pathQ: `/api/v3/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000`, url: `https://api.binance.com/api/v3/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000` },
          ...(isBinanceVenueGeoBlocked('futures')
            ? []
            : [{ venue: 'Binance Futures', isFutures: true, pathQ: `/fapi/v1/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000`, url: `https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(pair)}&startTime=${clampedStart}&endTime=${safeEnd}&limit=1000` }]),
        ];
  for (const ep of endpoints) {
    try {
      let res: Response;
      if (ep.isFutures) {
        res = await fetch(ep.url, { signal: AbortSignal.timeout(3500) });
        recordBinanceVenueHttpStatus('futures', res.status, { context: 'footprint-history-futures' });
      } else {
        const result = await fetchBinanceSpotPublic(ep.pathQ, { timeoutMs: 3500, context: 'footprint-history-spot' });
        res = result.res;
      }
      if (!res.ok) continue;
      const raw = (await res.json()) as Array<{ p: string; q: string; T: number; m: boolean }>;
      if (!Array.isArray(raw) || raw.length === 0) continue;
      const trades = raw
        .map((t) => ({ p: Number(t.p), q: Number(t.q), T: Number(t.T), m: Boolean(t.m) }))
        .filter((t) => Number.isFinite(t.p) && Number.isFinite(t.q) && t.p > 0 && t.q > 0);
      if (trades.length > 0) {
        return { venue: ep.venue, trades, capped: raw.length >= 1000 };
      }
    } catch {
      // Try next endpoint cleanly
    }
  }
  return null;
}

export async function getFootprintData(
  rawSymbol: string,
  rawTimeframe = '15m',
  options?: { limit?: number; forceRefresh?: boolean }
): Promise<FootprintAnalysisSummary> {
  const symbol = rawSymbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const timeframe = rawTimeframe in TF_SECONDS ? rawTimeframe : '15m';
  const limit = Math.max(4, Math.min(28, options?.limit ?? 12));
  const cacheKey = `${symbol}:${timeframe}:${limit}`;
  const cached = footprintCache.get(cacheKey);
  if (!options?.forceRefresh && cached && Date.now() - cached.at < 4_000) {
    return cached.result;
  }

  const assetClass = classifyAssetClass(symbol);
  const marketClosed = assetClass !== 'CRYPTO' && isNonCryptoMarketWeekendClosed();
  const pair = resolveDynamicBinancePair(symbol);
  const candles = await getMarketCandles(symbol, timeframe as Timeframe)
    .then((r) => r.candles)
    .catch(() => [] as Candle[]);
  const recentCandles = candles.slice(-limit);
  const limitations: string[] = [];
  const findings: string[] = [];

  if (recentCandles.length === 0) {
    return {
      status: 'UNAVAILABLE',
      symbol,
      timeframe,
      assetClass,
      exchange: assetClass === 'CRYPTO' ? 'Multi-Exchange Crypto Tape' : 'OANDA / Broker Feed',
      dataSource: 'UNAVAILABLE',
      tradeDataKind: 'UNAVAILABLE',
      realCandlesCount: 0,
      estimatedCandlesCount: 0,
      isEstimated: assetClass !== 'CRYPTO',
      freshness: marketClosed ? 'WEEKEND_CLOSED' : 'UNAVAILABLE',
      dataUpdatedAtMs: Date.now(),
      lastCandleTimeSec: null,
      marketHoursStatus: assetClass === 'CRYPTO' ? 'OPEN' : marketClosed ? 'WEEKEND_CLOSED' : 'OPEN',
      gapWarnings: [],
      isHistoricalOnly: true,
      generatedAt: new Date().toISOString(),
      candlesCount: 0,
      priceStep: 0,
      cumulativeDelta: 0,
      latestDelta: 0,
      deltaSlope: 'FLAT',
      deltaDivergence: 'NONE',
      buyerDominancePct: null,
      sellerDominancePct: null,
      aggressiveBuyVolume: 0,
      aggressiveSellVolume: 0,
      totalBuyImbalances: 0,
      totalSellImbalances: 0,
      pocPrice: null,
      valueAreaHigh: null,
      valueAreaLow: null,
      pocMigration: 'UNKNOWN',
      volumeClusters: [],
      failedAuctionHighCount: null,
      failedAuctionLowCount: null,
      activeStackedBuyLevels: [],
      activeStackedSellLevels: [],
      absorptionSignal: 'NONE',
      exhaustionSignal: 'NONE',
      entryEvidenceBias: 'UNAVAILABLE',
      limitations: [
        marketClosed
          ? 'Spot FX / Metals markets are closed for the weekend (Fri 22:00 UTC – Sun 22:00 UTC) and no historical candles were returned.'
          : 'No candle data available for footprint reconstruction.',
      ],
      findings: [],
      candles: [],
    };
  }

  const step = chooseNicePriceStep(recentCandles, symbol);
  const tfSec = TF_SECONDS[timeframe] || 900;
  let fpCandles: FootprintCandle[] = [];
  let primarySource = 'Tick-Volume Quote Estimate (Decentralized FX)';
  let exchangeLabel = 'OANDA / Decentralized FX';
  let isEstimatedGlobal = assetClass !== 'CRYPTO';
  let realCandlesUsed = 0;
  let estimatedCandlesUsed = 0;

  if (assetClass === 'CRYPTO' && pair) {
    const tradeResult = await fetchBestRealCryptoTrades(pair);
    if (tradeResult.errors.length > 0) {
      limitations.push(...tradeResult.errors.slice(0, 2));
    }
    exchangeLabel = tradeResult.venue !== 'UNAVAILABLE' ? tradeResult.venue : 'Binance / Bybit / OKX (Offline)';

    const tradesByCandle = new Map<number, { venue: string; trades: ExecutedTradeTick[]; capped: boolean }>();
    for (const tr of tradeResult.trades) {
      const candleTs = Math.floor(tr.T / 1000 / tfSec) * tfSec;
      const cur = tradesByCandle.get(candleTs) || {
        venue: tradeResult.venue,
        trades: [],
        capped: false,
      };
      cur.trades.push(tr);
      tradesByCandle.set(candleTs, cur);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    // Backfill historical candles using genuine exchange aggTrades (<= 1H timeframe fits Binance 1h window).
    const candlesToBackfill: Candle[] = [];
    if (tfSec <= 3600) {
      for (const c of recentCandles) {
        const closedCacheKey = `${symbol}:${timeframe}:${c.time}:${step}`;
        const isClosed = nowSec >= c.time + tfSec;
        if (isClosed && closedCandleFootprintCache.has(closedCacheKey)) continue;
        const existingBucket = tradesByCandle.get(c.time);
        if (existingBucket && existingBucket.trades.length >= 3) continue;
        if (nowSec - c.time <= 36 * 3600) {
          candlesToBackfill.push(c);
        }
      }
    }

    let cappedHistoricalCandles = 0;
    let backfilledRealCandles = 0;
    if (candlesToBackfill.length > 0) {
      const CONCURRENCY = 4;
      for (let i = 0; i < candlesToBackfill.length; i += CONCURRENCY) {
        const batch = candlesToBackfill.slice(i, i + CONCURRENCY);
        const results = await Promise.all(
          batch.map((c) =>
            fetchBinanceHistoricalCandleTrades(
              pair,
              c.time * 1000,
              (c.time + tfSec) * 1000 - 1,
              tradeResult.venue
            ).then((r) => ({ c, r }))
          )
        );
        for (const { c, r } of results) {
          if (r && r.trades.length >= 3) {
            tradesByCandle.set(c.time, r);
            backfilledRealCandles += 1;
            if (r.capped) cappedHistoricalCandles += 1;
          }
        }
      }
    }

    let cachedClosedUsed = 0;
    for (const c of recentCandles) {
      const closedCacheKey = `${symbol}:${timeframe}:${c.time}:${step}`;
      const isClosed = nowSec >= c.time + tfSec;
      const cachedClosed = isClosed ? closedCandleFootprintCache.get(closedCacheKey) : undefined;
      if (cachedClosed) {
        realCandlesUsed += 1;
        cachedClosedUsed += 1;
        fpCandles.push(cachedClosed);
        continue;
      }

      const bucket = tradesByCandle.get(c.time);
      if (bucket && bucket.trades.length >= 3) {
        realCandlesUsed += 1;
        const levelMap = new Map<number, { bid: number; ask: number }>();
        for (const tr of bucket.trades) {
          const bp = bucketPrice(tr.p, step);
          const cur = levelMap.get(bp) || { bid: 0, ask: 0 };
          if (tr.m) cur.bid += tr.q;
          else cur.ask += tr.q;
          levelMap.set(bp, cur);
        }
        const sourceTag = `${bucket.venue} executed trades (${pair}${bucket.capped ? ', sampled 1000' : ''})`;
        const levelsRaw: FootprintPriceLevel[] = Array.from(levelMap.entries()).map(([price, v]) => ({
          price,
          bid_volume: Number(v.bid.toFixed(4)),
          ask_volume: Number(v.ask.toFixed(4)),
          total_volume: Number((v.bid + v.ask).toFixed(4)),
          delta: Number((v.ask - v.bid).toFixed(4)),
          imbalance_ratio: 1,
          buy_imbalance: false,
          sell_imbalance: false,
          data_source: sourceTag,
          is_estimated: false,
        }));
        const stats = analyzeCandleLevels(levelsRaw, c.open, c.high, c.low, c.close, false);
        const built: FootprintCandle = {
          symbol,
          timeframe,
          timestamp: c.time,
          isoTime: new Date(c.time * 1000).toISOString(),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          price_levels: stats.levels,
          total_bid_volume: stats.totalBid,
          total_ask_volume: stats.totalAsk,
          total_volume: stats.totalVol,
          total_delta: stats.totalDelta,
          poc_price: stats.pocPrice,
          vah_price: stats.vahPrice,
          val_price: stats.valPrice,
          aggressive_buy_volume: stats.totalAsk,
          aggressive_sell_volume: stats.totalBid,
          volume_clusters: stats.volumeClusters,
          trade_count: bucket.trades.length,
          stacked_buy_imbalances: stats.stackedBuy,
          stacked_sell_imbalances: stats.stackedSell,
          buy_imbalance_count: stats.buyImbCount,
          sell_imbalance_count: stats.sellImbCount,
          absorption: stats.absorption,
          exhaustion: stats.exhaustion,
          unfinished_auction_high: stats.unfinishedHigh,
          unfinished_auction_low: stats.unfinishedLow,
          failed_auction_high: stats.failedAuctionHigh,
          failed_auction_low: stats.failedAuctionLow,
          data_source: sourceTag,
          data_quality: 'LIVE_EXECUTED',
          is_estimated: false,
          freshness: nowSec - c.time <= tfSec * 2 ? 'LIVE' : 'STALE',
        };
        if (isClosed) {
          cacheClosedFootprintCandle(closedCacheKey, built);
        }
        fpCandles.push(built);
      } else {
        estimatedCandlesUsed += 1;
        fpCandles.push(
          buildEstimatedTickVolumeCandle(
            symbol,
            timeframe,
            c,
            step,
            `Estimated OHLCV Profile (${pair} — historical executed trades unavailable)`
          )
        );
      }
    }

    if (realCandlesUsed > 0) {
      const pct = Math.round((realCandlesUsed / Math.max(1, recentCandles.length)) * 100);
      primarySource = `${tradeResult.venue} Executed Trades (${realCandlesUsed}/${recentCandles.length} candles real executed [${pct}%]; ${estimatedCandlesUsed} estimated)`;
      isEstimatedGlobal = false;
      limitations.push(
        `Single-venue tape attribution: ${tradeResult.venue} (${pair}) reflects connected venue executed trades only, NOT global aggregated volume.`
      );
      if (cappedHistoricalCandles > 0) {
        limitations.push(
          `${cappedHistoricalCandles} active candle(s) hit the 1,000 aggTrade per-window sample cap (real executed prints only — never fabricated).`
        );
      }
      if (backfilledRealCandles > 0 || cachedClosedUsed > 0) {
        findings.push(
          `Historical trade coverage: ${realCandlesUsed}/${recentCandles.length} candles built from real executed prints (${backfilledRealCandles} backfilled, ${cachedClosedUsed} cached closed).`
        );
      }
    } else {
      primarySource = `Estimated OHLCV Profile (${pair} — no executed trades matched current candle window)`;
      isEstimatedGlobal = true;
      limitations.push('All live crypto trade endpoints were unreachable or outside the window; bars are explicitly flagged ESTIMATED.');
    }
  } else {
    primarySource = 'Broker Tick-Volume Estimate (Decentralized OTC FX/Metals — NOT centralized bid/ask executed contracts)';
    estimatedCandlesUsed = recentCandles.length;
    limitations.push(
      'Spot Forex & Metals are decentralized OTC markets with no single centralized exchange bid/ask trade tape. Displayed delta and imbalances are explicitly labeled TICK-VOLUME ESTIMATES — NOT real executed institutional orders.'
    );
    fpCandles = recentCandles.map((c) =>
      buildEstimatedTickVolumeCandle(symbol, timeframe, c, step, primarySource)
    );
  }

  const latest = fpCandles[fpCandles.length - 1];
  const prev = fpCandles.length >= 2 ? fpCandles[fpCandles.length - 2] : null;
  const cumulativeDelta = Number(fpCandles.reduce((s, c) => s + c.total_delta, 0).toFixed(4));
  const totalBidSum = fpCandles.reduce((s, c) => s + c.total_bid_volume, 0);
  const totalAskSum = fpCandles.reduce((s, c) => s + c.total_ask_volume, 0);
  const totalSum = totalBidSum + totalAskSum;

  const buyerDominancePct = totalSum > 0 ? Number(((totalAskSum / totalSum) * 100).toFixed(1)) : null;
  const sellerDominancePct = totalSum > 0 ? Number(((totalBidSum / totalSum) * 100).toFixed(1)) : null;

  const totalBuyImbalances = fpCandles.reduce((s, c) => s + c.buy_imbalance_count, 0);
  const totalSellImbalances = fpCandles.reduce((s, c) => s + c.sell_imbalance_count, 0);

  const deltaSlope: FootprintAnalysisSummary['deltaSlope'] =
    latest.total_delta > 0 ? 'POSITIVE' : latest.total_delta < 0 ? 'NEGATIVE' : 'FLAT';

  let deltaDivergence: FootprintAnalysisSummary['deltaDivergence'] = 'NONE';
  if (prev) {
    if (latest.close > prev.close && latest.total_delta < 0) deltaDivergence = 'BEARISH_DIVERGENCE';
    else if (latest.close < prev.close && latest.total_delta > 0) deltaDivergence = 'BULLISH_DIVERGENCE';
  }

  const pocMigration: FootprintAnalysisSummary['pocMigration'] = !prev
    ? 'UNKNOWN'
    : latest.poc_price > prev.poc_price
      ? 'UP'
      : latest.poc_price < prev.poc_price
        ? 'DOWN'
        : 'FLAT';

  const failedAuctionHighCount = !isEstimatedGlobal
    ? fpCandles.filter((c) => c.failed_auction_high === true).length
    : null;
  const failedAuctionLowCount = !isEstimatedGlobal
    ? fpCandles.filter((c) => c.failed_auction_low === true).length
    : null;

  if (deltaDivergence !== 'NONE') {
    findings.push(`Delta divergence detected: ${deltaDivergence.replace('_', ' ')} on latest ${timeframe} bar.`);
  }
  if (latest.stacked_buy_imbalances.length > 0) {
    findings.push(`Stacked buy imbalances (${latest.stacked_buy_imbalances.length} levels) near ${latest.stacked_buy_imbalances[0]}.`);
  }
  if (latest.stacked_sell_imbalances.length > 0) {
    findings.push(`Stacked sell imbalances (${latest.stacked_sell_imbalances.length} levels) near ${latest.stacked_sell_imbalances[0]}.`);
  }
  if (latest.absorption !== 'NONE') {
    findings.push(`${latest.absorption} absorption detected on latest candle (delta vs close direction).`);
  }
  if (latest.exhaustion !== 'NONE') {
    findings.push(`${latest.exhaustion} detected at candle extreme.`);
  }
  if (pocMigration !== 'UNKNOWN') {
    findings.push(`POC migrated ${pocMigration} to ${latest.poc_price} (VAH ${latest.vah_price} / VAL ${latest.val_price}).`);
  }
  if (!isEstimatedGlobal && (failedAuctionHighCount || failedAuctionLowCount)) {
    findings.push(`Failed auctions (real executed tape): high=${failedAuctionHighCount}, low=${failedAuctionLowCount}.`);
  }

  let biasScore = 0;
  if (latest.total_delta > 0) biasScore += 1;
  else if (latest.total_delta < 0) biasScore -= 1;
  if (latest.stacked_buy_imbalances.length > latest.stacked_sell_imbalances.length) biasScore += 1;
  else if (latest.stacked_sell_imbalances.length > latest.stacked_buy_imbalances.length) biasScore -= 1;
  if (latest.absorption === 'BULLISH') biasScore += 1;
  else if (latest.absorption === 'BEARISH') biasScore -= 1;
  if (pocMigration === 'UP') biasScore += 0.5;
  else if (pocMigration === 'DOWN') biasScore -= 0.5;

  const entryEvidenceBias: FootprintAnalysisSummary['entryEvidenceBias'] =
    biasScore >= 1.5 ? 'BULLISH' : biasScore <= -1.5 ? 'BEARISH' : 'NEUTRAL';

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const gapWarnings = detectCandleGapWarnings(fpCandles, tfSec, timeframe, assetClass);
  const isHistoricalOnly =
    marketClosed || nowSec - latest.timestamp > Math.max(tfSec * 2, 120);
  const resolvedFreshness: FootprintAnalysisSummary['freshness'] = marketClosed
    ? 'WEEKEND_CLOSED'
    : latest.freshness === 'LIVE'
      ? 'LIVE'
      : 'HISTORICAL';

  if (marketClosed) {
    limitations.unshift(
      'Spot Forex & Metals markets are closed for the weekend (Fri 22:00 UTC – Sun 22:00 UTC). Closed session candles are marked HISTORICAL.'
    );
  }
  if (gapWarnings.length > 0) {
    limitations.push(...gapWarnings);
  }

  // CRITICAL HONESTY FIX:
  // Estimated OTC tick-volume footprint MUST report status 'ESTIMATED', NEVER 'PASS'!
  const tradeDataKind: FootprintAnalysisSummary['tradeDataKind'] =
    realCandlesUsed > 0 ? 'REAL_EXECUTED_TRADES' : totalSum > 0 ? 'ESTIMATED_TICK_VOLUME' : 'UNAVAILABLE';
  const status: FootprintAnalysisSummary['status'] =
    resolvedFreshness === 'WEEKEND_CLOSED' || latest.freshness !== 'LIVE'
      ? 'STALE'
      : tradeDataKind === 'REAL_EXECUTED_TRADES'
        ? 'PASS'
        : tradeDataKind === 'ESTIMATED_TICK_VOLUME'
          ? 'ESTIMATED'
          : 'UNAVAILABLE';

  const result: FootprintAnalysisSummary = {
    status,
    symbol,
    timeframe,
    assetClass,
    exchange: exchangeLabel,
    dataSource: primarySource,
    tradeDataKind,
    realCandlesCount: realCandlesUsed,
    estimatedCandlesCount: estimatedCandlesUsed,
    isEstimated: isEstimatedGlobal,
    freshness: resolvedFreshness,
    dataUpdatedAtMs: nowMs,
    lastCandleTimeSec: latest.timestamp,
    marketHoursStatus: assetClass === 'CRYPTO' ? 'OPEN' : marketClosed ? 'WEEKEND_CLOSED' : 'OPEN',
    gapWarnings,
    isHistoricalOnly,
    generatedAt: new Date(nowMs).toISOString(),
    candlesCount: fpCandles.length,
    priceStep: step,
    cumulativeDelta,
    latestDelta: latest.total_delta,
    deltaSlope,
    deltaDivergence,
    buyerDominancePct,
    sellerDominancePct,
    aggressiveBuyVolume: Number(totalAskSum.toFixed(4)),
    aggressiveSellVolume: Number(totalBidSum.toFixed(4)),
    totalBuyImbalances,
    totalSellImbalances,
    pocPrice: latest.poc_price,
    valueAreaHigh: latest.vah_price,
    valueAreaLow: latest.val_price,
    pocMigration,
    volumeClusters: latest.volume_clusters,
    failedAuctionHighCount,
    failedAuctionLowCount,
    activeStackedBuyLevels: latest.stacked_buy_imbalances,
    activeStackedSellLevels: latest.stacked_sell_imbalances,
    absorptionSignal: latest.absorption,
    exhaustionSignal: latest.exhaustion,
    entryEvidenceBias,
    limitations,
    findings,
    candles: fpCandles,
  };

  footprintCache.set(cacheKey, { at: nowMs, result });
  return result;
}

export function buildFootprintAiContextBlock(fp: FootprintAnalysisSummary): string {
  const lines = [
    `=== FOOTPRINT & ORDER-FLOW ANALYSIS (${fp.tradeDataKind}) ===`,
    `Symbol: ${fp.symbol} (${fp.assetClass}) | TF: ${fp.timeframe} | Exchange: ${fp.exchange} | Status: ${fp.status} | Freshness: ${fp.freshness}`,
    `Data Source: ${fp.dataSource}`,
    `Candles: ${fp.realCandlesCount} LIVE_EXECUTED / ${fp.estimatedCandlesCount} ESTIMATED_TICK_VOLUME | Is Estimated: ${fp.isEstimated ? 'YES (OTC TICK-VOLUME PROXY — NOT centralized executed contracts)' : 'NO (REAL Executed Exchange Trades)'}`,
    `Latest Delta: ${fp.latestDelta} (${fp.deltaSlope}) | Cumulative Delta: ${fp.cumulativeDelta} | Divergence: ${fp.deltaDivergence}`,
    `Aggressive Buy Vol: ${fp.aggressiveBuyVolume} (${fp.buyerDominancePct ?? 'N/A'}%) vs Aggressive Sell Vol: ${fp.aggressiveSellVolume} (${fp.sellerDominancePct ?? 'N/A'}%)`,
    `Value Area: POC=${fp.pocPrice ?? 'N/A'} (Migration: ${fp.pocMigration}) | VAH=${fp.valueAreaHigh ?? 'N/A'} | VAL=${fp.valueAreaLow ?? 'N/A'}`,
    `Diagonal Imbalances (3:1): Buy=${fp.totalBuyImbalances} / Sell=${fp.totalSellImbalances} | Stacked Buy=${fp.activeStackedBuyLevels.length ? fp.activeStackedBuyLevels.join(', ') : 'None'} | Stacked Sell=${fp.activeStackedSellLevels.length ? fp.activeStackedSellLevels.join(', ') : 'None'}`,
    `Absorption: ${fp.absorptionSignal} | Exhaustion: ${fp.exhaustionSignal} | Failed Auctions: ${fp.failedAuctionHighCount !== null ? `High=${fp.failedAuctionHighCount}, Low=${fp.failedAuctionLowCount}` : 'N/A (not computable on estimated FX tick volume)'}`,
    `Top Volume Clusters: ${fp.volumeClusters.slice(0, 4).map((c) => `${c.price}(${c.sharePct}%, Δ${c.delta})`).join(' | ') || 'None'}`,
    `Footprint Evidence Bias: ${fp.entryEvidenceBias}`,
  ];
  if (fp.findings.length > 0) lines.push(`Key Findings: ${fp.findings.join(' | ')}`);
  if (fp.limitations.length > 0) lines.push(`Limitations: ${fp.limitations.join(' | ')}`);
  lines.push(
    fp.isEstimated
      ? `DISCLOSURE: Treat tick-volume footprint strictly as an OTC proxy estimate — NEVER label it as centralized executed bid/ask order flow.`
      : `PRIMARY WEIGHT: Real executed footprint data is PRIMARY market-intelligence evidence; prioritize it ahead of standalone candlestick or ICT patterns.`
  );
  return lines.join('\n');
}
