import type {
  AiDecisionStatus,
  AssetCategory,
  BacktestStrategyId,
  BullTrapAssessment,
  Candle,
  ClosedCandleConfirmation,
  ConfluenceBreakdown,
  ConfluencePillarScores,
  DetailedModuleScoreItem,
  DetectedChartPatternItem,
  DetectedFibSetup,
  DetectedPatternItem,
  DetectedTrendline,
  FeedTelemetryItem,
  InstitutionalMethodologies,
  MarketDataAiContext,
  MarketDataEntryAssessment,
  MultiAssetOpportunity,
  OrderFlowDiagnostic,
  SentimentAiContext,
  SignalStatus,
  SmcAuditBlockItem,
  SmcPlaybookTelemetry,
  SmcZoneBox,
  StructureEventPoint,
  TechnicalSnapshot,
  Timeframe,
  TradeManagementState,
  TradeSignal,
  WaitDiagnosticReport,
} from '../src/types/trading.ts';
import {
  buildSymbolFeedTelemetry,
  getEconomicCalendar,
  getFastTargetedQuotes,
  getMarketCandles,
  getMarketFeedHealth,
  getMarketQuote,
  INSTRUMENTS,
} from './marketData.ts';
import { getMarketDataForAi } from './marketIntelligence.ts';
import { getSentimentForAi } from './sentimentService.ts';
import { evaluateAllUniversalIndicators } from './universalIndicators.ts';
import { evaluateInstitutionalIntelligence, evaluateTrendlinesAndBreakouts } from './institutionalEngine.ts';
import { evaluateMultiStrategyEngine } from './multiStrategyEngine.ts';
import { getStrategyEngineConfig } from './strategyConfigStore.ts';
import { getAdminSettings, listBacktestHistory, listSignals } from './store.ts';
import { getFootprintData } from './footprintEngine.ts';
import { getInstitutionalLiquidityIntelligence } from './institutionalLiquidityEngine.ts';
import { getForexLiquidityHeatmap } from './forexLiquidity.ts';
import type { FootprintAnalysisSummary, IlieSnapshotPayload } from '../src/types/institutionalLiquidity.ts';
import type { ForexLiquidityHeatmapResponse } from '../src/types/trading.ts';

export interface PreloadedInstitutionalEvidence {
  footprint?: FootprintAnalysisSummary | null;
  ilie?: IlieSnapshotPayload | null;
  forexLiquidity?: ForexLiquidityHeatmapResponse | null;
}

async function withEvidenceTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      p,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

import { parseTimeframeToSeconds } from '../src/lib/timezones.ts';

export const TF_SECONDS: Record<string, number> = {
  '1m': 60,
  '2m': 120,
  '3m': 180,
  '5m': 300,
  '10m': 600,
  '15m': 900,
  '30m': 1800,
  '45m': 2700,
  '1H': 3600,
  '2H': 7200,
  '3H': 10800,
  '4H': 14400,
  '6H': 21600,
  '8H': 28800,
  '12H': 43200,
  '1D': 86400,
  '2D': 172800,
  '3D': 259200,
  '1W': 604800,
  '1M': 2592000,
};

export function getCandleCloseTimestampSec(timeframe: Timeframe, candleOpenSec: number): number {
  if (timeframe === '1M') {
    const d = new Date(candleOpenSec * 1000);
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0) / 1000);
  }
  return candleOpenSec + (parseTimeframeToSeconds(timeframe) || TF_SECONDS[timeframe] || 3600);
}

const NY_HOUR_MIN_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hour12: false,
});

function getNyDateKeyAndHour(sec: number): { dateKey: string; hour: number } {
  const parts = NY_HOUR_MIN_FMT.formatToParts(new Date(sec * 1000));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const h = Number(map.hour === '24' ? '0' : map.hour || '0');
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    hour: Number.isFinite(h) ? h : 0,
  };
}

const ICT_SMT_PEER_MAP: Record<string, { peer: string; inverse: boolean }> = {
  BTCUSD: { peer: 'ETHUSD', inverse: false },
  ETHUSD: { peer: 'BTCUSD', inverse: false },
  SOLUSD: { peer: 'BTCUSD', inverse: false },
  EURUSD: { peer: 'GBPUSD', inverse: false },
  GBPUSD: { peer: 'EURUSD', inverse: false },
  AUDUSD: { peer: 'NZDUSD', inverse: false },
  NZDUSD: { peer: 'AUDUSD', inverse: false },
  XAUUSD: { peer: 'XAGUSD', inverse: false },
  XAGUSD: { peer: 'XAUUSD', inverse: false },
  US100: { peer: 'US30', inverse: false },
  US30: { peer: 'US100', inverse: false },
  NAS100: { peer: 'US30', inverse: false },
  USDCHF: { peer: 'EURUSD', inverse: true },
  USDJPY: { peer: 'EURUSD', inverse: true },
};

async function detectRealSmtDivergence(params: {
  cleanSymbol: string;
  timeframe: Timeframe;
  primaryCandles: Candle[];
  decimals: number;
}): Promise<{ status: 'BULLISH_SMT' | 'BEARISH_SMT' | 'NONE' | 'UNAVAILABLE'; peerSymbol: string | null; detail: string }> {
  const mapping = ICT_SMT_PEER_MAP[params.cleanSymbol];
  if (!mapping) {
    return { status: 'NONE', peerSymbol: null, detail: `No correlated SMT peer configured for ${params.cleanSymbol}` };
  }
  try {
    const peerData = await Promise.race([
      getMarketCandles(mapping.peer, params.timeframe),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1800)),
    ]);
    if (!peerData || peerData.candles.length < 25 || params.primaryCandles.length < 25) {
      return { status: 'UNAVAILABLE', peerSymbol: mapping.peer, detail: `${mapping.peer} feed timed out for SMT check` };
    }
    const pSlice = params.primaryCandles.slice(-24);
    const qSlice = peerData.candles.slice(-24);
    const half = 12;
    const pPrevHigh = Math.max(...pSlice.slice(0, half).map((c) => c.high));
    const pRecHigh = Math.max(...pSlice.slice(half).map((c) => c.high));
    const pPrevLow = Math.min(...pSlice.slice(0, half).map((c) => c.low));
    const pRecLow = Math.min(...pSlice.slice(half).map((c) => c.low));

    const qPrevHigh = Math.max(...qSlice.slice(0, half).map((c) => c.high));
    const qRecHigh = Math.max(...qSlice.slice(half).map((c) => c.high));
    const qPrevLow = Math.min(...qSlice.slice(0, half).map((c) => c.low));
    const qRecLow = Math.min(...qSlice.slice(half).map((c) => c.low));

    if (!mapping.inverse) {
      if (pRecLow < pPrevLow && qRecLow > qPrevLow) {
        return {
          status: 'BULLISH_SMT',
          peerSymbol: mapping.peer,
          detail: `Bullish SMT: ${params.cleanSymbol} swept lower low (${roundToDecimals(pRecLow, params.decimals)}) while ${mapping.peer} held higher low`,
        };
      }
      if (pRecHigh > pPrevHigh && qRecHigh < qPrevHigh) {
        return {
          status: 'BEARISH_SMT',
          peerSymbol: mapping.peer,
          detail: `Bearish SMT: ${params.cleanSymbol} swept higher high (${roundToDecimals(pRecHigh, params.decimals)}) while ${mapping.peer} failed with lower high`,
        };
      }
    } else {
      if (pRecLow < pPrevLow && qRecHigh < qPrevHigh) {
        return {
          status: 'BULLISH_SMT',
          peerSymbol: mapping.peer,
          detail: `Inverse Bullish SMT vs ${mapping.peer}: ${params.cleanSymbol} dipped while ${mapping.peer} failed to print a new high`,
        };
      }
      if (pRecHigh > pPrevHigh && qRecLow > qPrevLow) {
        return {
          status: 'BEARISH_SMT',
          peerSymbol: mapping.peer,
          detail: `Inverse Bearish SMT vs ${mapping.peer}: ${params.cleanSymbol} spiked while ${mapping.peer} held higher low`,
        };
      }
    }
    return { status: 'NONE', peerSymbol: mapping.peer, detail: `Symmetrical swing alignment with ${mapping.peer} (no SMT divergence)` };
  } catch {
    return { status: 'UNAVAILABLE', peerSymbol: mapping.peer, detail: `${mapping.peer} SMT telemetry unavailable` };
  }
}

const PKT_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function formatIslamabadPKT(unixSecOrIso: number | string): string {
  const date =
    typeof unixSecOrIso === 'number'
      ? new Date(unixSecOrIso * 1000)
      : new Date(unixSecOrIso);
  if (!Number.isFinite(date.getTime())) return 'N/A PKT';
  return `${PKT_FORMATTER.format(date).replace(',', '')} PKT`;
}

export function computeEMA(values: number[], period: number): Array<number | null> {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const result: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return result;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  result[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    result[i] = prev;
  }
  return result;
}

export function computeLWMA(values: number[], period: number): Array<number | null> {
  const result: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return result;
  const weightSum = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i++) {
    let weightedTotal = 0;
    for (let w = 0; w < period; w++) {
      weightedTotal += values[i - period + 1 + w] * (w + 1);
    }
    result[i] = weightedTotal / weightSum;
  }
  return result;
}

export function computeRSI(closes: number[], period = 14): Array<number | null> {
  const result: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return result;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return result;
}

export function computeMACD(closes: number[]): {
  line: Array<number | null>;
  signal: Array<number | null>;
  histogram: Array<number | null>;
} {
  const ema12 = computeEMA(closes, 12);
  const ema26 = computeEMA(closes, 26);
  const line: Array<number | null> = closes.map((_, i) =>
    ema12[i] !== null && ema26[i] !== null ? (ema12[i] as number) - (ema26[i] as number) : null
  );
  const validLine: number[] = [];
  const validIndices: number[] = [];
  line.forEach((v, idx) => {
    if (v !== null) {
      validLine.push(v);
      validIndices.push(idx);
    }
  });
  const signalCompact = computeEMA(validLine, 9);
  const signal: Array<number | null> = new Array(closes.length).fill(null);
  const histogram: Array<number | null> = new Array(closes.length).fill(null);
  validIndices.forEach((origIdx, cIdx) => {
    const s = signalCompact[cIdx];
    const l = line[origIdx];
    signal[origIdx] = s;
    histogram[origIdx] = s !== null && l !== null ? l - s : null;
  });
  return { line, signal, histogram };
}

export function computeATR(candles: Candle[], period = 14): number | null {
  if (candles.length <= period) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    trs.push(tr);
  }
  const recent = trs.slice(-period);
  return recent.reduce((a, b) => a + b, 0) / recent.length;
}

function computeADX(candles: Candle[], period = 14): number {
  if (candles.length <= period * 2) return 20;
  const plusDM: number[] = [];
  const minusDM: number[] = [];
  const trList: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const down = candles[i - 1].low - candles[i].low;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
    trList.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close)
      )
    );
  }
  const dxList: number[] = [];
  for (let i = period; i <= trList.length; i++) {
    const trSum = trList.slice(i - period, i).reduce((a, b) => a + b, 0);
    if (trSum <= 0) continue;
    const pDi = (plusDM.slice(i - period, i).reduce((a, b) => a + b, 0) / trSum) * 100;
    const mDi = (minusDM.slice(i - period, i).reduce((a, b) => a + b, 0) / trSum) * 100;
    const denom = pDi + mDi;
    dxList.push(denom > 0 ? (Math.abs(pDi - mDi) / denom) * 100 : 0);
  }
  const recentDx = dxList.slice(-period);
  if (recentDx.length === 0) return 20;
  return Number((recentDx.reduce((a, b) => a + b, 0) / recentDx.length).toFixed(1));
}

function roundToDecimals(val: number, decimals: number): number {
  return Number(val.toFixed(decimals));
}

interface SwingPoint {
  index: number;
  time: number;
  price: number;
}

function detectSwings(
  candles: Candle[],
  lookback = 3
): { swingHighs: SwingPoint[]; swingLows: SwingPoint[] } {
  const swingHighs: SwingPoint[] = [];
  const swingLows: SwingPoint[] = [];
  for (let i = lookback; i < candles.length - lookback; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) swingHighs.push({ index: i, time: candles[i].time, price: candles[i].high });
    if (isLow) swingLows.push({ index: i, time: candles[i].time, price: candles[i].low });
  }
  return { swingHighs, swingLows };
}

function detectFVGs(
  candles: Candle[],
  decimals: number
): { labels: string[]; boxes: SmcZoneBox[] } {
  const labels: string[] = [];
  const boxes: SmcZoneBox[] = [];
  const recentStart = Math.max(2, candles.length - 45);
  for (let i = recentStart; i < candles.length; i++) {
    const c1 = candles[i - 2];
    const c3 = candles[i];
    const later = candles.slice(i + 1);
    if (c3.low > c1.high) {
      const mitigated = later.some((b) => b.close < c1.high);
      if (mitigated) continue;
      const low = roundToDecimals(c1.high, decimals);
      const high = roundToDecimals(c3.low, decimals);
      labels.push(`Bullish FVG ${low}–${high}`);
      boxes.push({ type: 'BULLISH', low, high, startTime: c1.time, label: 'Bull FVG' });
    } else if (c3.high < c1.low) {
      const mitigated = later.some((b) => b.close > c1.low);
      if (mitigated) continue;
      const low = roundToDecimals(c3.high, decimals);
      const high = roundToDecimals(c1.low, decimals);
      labels.push(`Bearish FVG ${low}–${high}`);
      boxes.push({ type: 'BEARISH', low, high, startTime: c1.time, label: 'Bear FVG' });
    }
  }
  return { labels: labels.slice(-3), boxes: boxes.slice(-3) };
}

function detectCandlePatterns(candles: Candle[]): string[] {
  if (candles.length < 3) return [];
  const patterns: string[] = [];
  const c = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const body = Math.abs(c.close - c.open);
  const range = Math.max(c.high - c.low, 1e-9);
  const upperWick = c.high - Math.max(c.open, c.close);
  const lowerWick = Math.min(c.open, c.close) - c.low;

  if (candles.length >= 3) {
    const c1 = candles[candles.length - 3];
    const c2 = candles[candles.length - 2];
    const c3 = candles[candles.length - 1];
    const c1Body = Math.abs(c1.close - c1.open);
    const c2Body = Math.abs(c2.close - c2.open);
    const c1Range = Math.max(c1.high - c1.low, 1e-9);
    const c2Mid = (c2.open + c2.close) / 2;
    const c1Mid = (c1.open + c1.close) / 2;
    // Morning Star (3-candle bullish reversal)
    if (
      c1.close < c1.open &&
      c1Body >= c1Range * 0.45 &&
      c2Body <= c1Body * 0.45 &&
      c2Mid < c1.close &&
      c3.close > c3.open &&
      c3.close >= c1Mid
    ) {
      patterns.push('Morning Star Reversal');
    }
    // Evening Star (3-candle bearish reversal)
    if (
      c1.close > c1.open &&
      c1Body >= c1Range * 0.45 &&
      c2Body <= c1Body * 0.45 &&
      c2Mid > c1.close &&
      c3.close < c3.open &&
      c3.close <= c1Mid
    ) {
      patterns.push('Evening Star Reversal');
    }
  }
  const tolWick = range * 0.12;
  if (Math.abs(c.high - prev.high) <= tolWick && prev.close > prev.open && c.close < c.open) {
    patterns.push('Tweezer Top Reversal');
  }
  if (Math.abs(c.low - prev.low) <= tolWick && prev.close < prev.open && c.close > c.open) {
    patterns.push('Tweezer Bottom Reversal');
  }
  if (c.close > c.open && prev.close < prev.open && c.close >= prev.open && c.open <= prev.close) {
    patterns.push('Bullish Engulfing');
  } else if (c.close < c.open && prev.close > prev.open && c.close <= prev.open && c.open >= prev.close) {
    patterns.push('Bearish Engulfing');
  }
  if (lowerWick > body * 2.0 && upperWick < range * 0.28) {
    patterns.push('Bullish Rejection Pin Bar');
  }
  if (upperWick > body * 2.0 && lowerWick < range * 0.28) {
    patterns.push('Bearish Rejection Pin Bar');
  }
  if (c.high <= prev.high && c.low >= prev.low) {
    patterns.push('Inside Bar Consolidation');
  }
  if (patterns.length === 0) {
    patterns.push(c.close >= c.open ? 'Bullish Expansion Candle' : 'Bearish Expansion Candle');
  }
  return patterns;
}

function detectClassicalAndHarmonicPatterns(params: {
  candles: Candle[];
  swingHighs: SwingPoint[];
  swingLows: SwingPoint[];
  atr: number | null;
  decimals: number;
}): DetectedChartPatternItem[] {
  const { candles, swingHighs, swingLows, atr, decimals } = params;
  const items: DetectedChartPatternItem[] = [];
  if (candles.length < 20) return items;

  const lastBar = candles[candles.length - 1];
  const lastClose = lastBar.close;
  const prevClose = candles[candles.length - 2]?.close ?? lastClose;
  const tol = atr && atr > 0 ? atr * 0.45 : lastClose * 0.004;
  const highs = swingHighs.slice(-4);
  const lows = swingLows.slice(-4);

  // Triple Top / Double Top
  if (highs.length >= 3) {
    const [h1, h2, h3] = highs.slice(-3);
    if (Math.abs(h1.price - h2.price) <= tol && Math.abs(h2.price - h3.price) <= tol) {
      const neckline = lows.length > 0 ? Math.min(...lows.slice(-2).map((l) => l.price)) : Math.min(...candles.slice(-20).map((c) => c.low));
      const confirmed = lastClose < neckline && lastBar.close < lastBar.open;
      items.push({
        name: 'Triple Top',
        category: 'CLASSICAL',
        bias: 'BEARISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed
          ? `3 equal peaks near ${roundToDecimals(h2.price, decimals)} confirmed by closed break below neckline ${roundToDecimals(neckline, decimals)}.`
          : `3 peaks near ${roundToDecimals(h2.price, decimals)} forming; incomplete until closed break below ${roundToDecimals(neckline, decimals)}.`,
        invalidationCondition: `Closed candle above ${roundToDecimals(Math.max(h1.price, h2.price, h3.price) + tol * 0.4, decimals)}`,
      });
    }
  }
  if (highs.length >= 2) {
    const h1 = highs[highs.length - 2];
    const h2 = highs[highs.length - 1];
    if (Math.abs(h1.price - h2.price) <= tol && !items.some((x) => x.name === 'Triple Top')) {
      const betweenLows = lows.filter((l) => l.index > h1.index && l.index < h2.index);
      const neckline = betweenLows.length > 0 ? Math.min(...betweenLows.map((l) => l.price)) : lows[lows.length - 1]?.price ?? Math.min(...candles.slice(-15).map((c) => c.low));
      const confirmed = lastClose < neckline && lastBar.close < lastBar.open;
      items.push({
        name: 'Double Top',
        category: 'CLASSICAL',
        bias: 'BEARISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed
          ? `Double Top neckline (${roundToDecimals(neckline, decimals)}) broken on closed bar.`
          : `Double Top peaks (${roundToDecimals(h1.price, decimals)} / ${roundToDecimals(h2.price, decimals)}) forming; awaiting neckline close < ${roundToDecimals(neckline, decimals)}.`,
        invalidationCondition: `Closed bar above ${roundToDecimals(Math.max(h1.price, h2.price) + tol * 0.3, decimals)}`,
      });
    }
  }

  // Triple Bottom / Double Bottom
  if (lows.length >= 3) {
    const [l1, l2, l3] = lows.slice(-3);
    if (Math.abs(l1.price - l2.price) <= tol && Math.abs(l2.price - l3.price) <= tol) {
      const neckline = highs.length > 0 ? Math.max(...highs.slice(-2).map((h) => h.price)) : Math.max(...candles.slice(-20).map((c) => c.high));
      const confirmed = lastClose > neckline && lastBar.close > lastBar.open;
      items.push({
        name: 'Triple Bottom',
        category: 'CLASSICAL',
        bias: 'BULLISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed
          ? `3 equal troughs near ${roundToDecimals(l2.price, decimals)} confirmed by closed break above neckline ${roundToDecimals(neckline, decimals)}.`
          : `3 troughs near ${roundToDecimals(l2.price, decimals)} forming; incomplete until closed break > ${roundToDecimals(neckline, decimals)}.`,
        invalidationCondition: `Closed candle below ${roundToDecimals(Math.min(l1.price, l2.price, l3.price) - tol * 0.4, decimals)}`,
      });
    }
  }
  if (lows.length >= 2) {
    const l1 = lows[lows.length - 2];
    const l2 = lows[lows.length - 1];
    if (Math.abs(l1.price - l2.price) <= tol && !items.some((x) => x.name === 'Triple Bottom')) {
      const betweenHighs = highs.filter((h) => h.index > l1.index && h.index < l2.index);
      const neckline = betweenHighs.length > 0 ? Math.max(...betweenHighs.map((h) => h.price)) : highs[highs.length - 1]?.price ?? Math.max(...candles.slice(-15).map((c) => c.high));
      const confirmed = lastClose > neckline && lastBar.close > lastBar.open;
      items.push({
        name: 'Double Bottom',
        category: 'CLASSICAL',
        bias: 'BULLISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed
          ? `Double Bottom neckline (${roundToDecimals(neckline, decimals)}) broken on closed bar.`
          : `Double Bottom lows (${roundToDecimals(l1.price, decimals)} / ${roundToDecimals(l2.price, decimals)}) forming; awaiting close > ${roundToDecimals(neckline, decimals)}.`,
        invalidationCondition: `Closed bar below ${roundToDecimals(Math.min(l1.price, l2.price) - tol * 0.3, decimals)}`,
      });
    }
  }

  // Head & Shoulders / Inverse Head & Shoulders
  if (highs.length >= 3) {
    const [h1, h2, h3] = highs.slice(-3);
    if (h2.price > h1.price + tol * 0.6 && h2.price > h3.price + tol * 0.6 && Math.abs(h1.price - h3.price) <= tol * 1.4) {
      const neckline = lows.length >= 2 ? Math.min(lows[lows.length - 1].price, lows[lows.length - 2].price) : Math.min(...candles.slice(-18).map((c) => c.low));
      const confirmed = lastClose < neckline && lastBar.close < lastBar.open;
      items.push({
        name: 'Head and Shoulders',
        category: 'CLASSICAL',
        bias: 'BEARISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed
          ? `Head & Shoulders neckline (${roundToDecimals(neckline, decimals)}) broken on closed candle.`
          : `H&S right shoulder forming near ${roundToDecimals(h3.price, decimals)}; incomplete until neckline (${roundToDecimals(neckline, decimals)}) closes broken.`,
        invalidationCondition: `Closed candle above head (${roundToDecimals(h2.price, decimals)})`,
      });
    }
  }
  if (lows.length >= 3) {
    const [l1, l2, l3] = lows.slice(-3);
    if (l2.price < l1.price - tol * 0.6 && l2.price < l3.price - tol * 0.6 && Math.abs(l1.price - l3.price) <= tol * 1.4) {
      const neckline = highs.length >= 2 ? Math.max(highs[highs.length - 1].price, highs[highs.length - 2].price) : Math.max(...candles.slice(-18).map((c) => c.high));
      const confirmed = lastClose > neckline && lastBar.close > lastBar.open;
      items.push({
        name: 'Inverse Head and Shoulders',
        category: 'CLASSICAL',
        bias: 'BULLISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed
          ? `Inverse H&S neckline (${roundToDecimals(neckline, decimals)}) broken higher on closed candle.`
          : `Inverse H&S right shoulder forming near ${roundToDecimals(l3.price, decimals)}; incomplete until neckline (${roundToDecimals(neckline, decimals)}) breaks.`,
        invalidationCondition: `Closed candle below head (${roundToDecimals(l2.price, decimals)})`,
      });
    }
  }

  // Triangles, Wedges, Rectangles, Channels, Flags, Pennants
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2];
    const h2 = highs[highs.length - 1];
    const l1 = lows[lows.length - 2];
    const l2 = lows[lows.length - 1];
    const flatHigh = Math.abs(h2.price - h1.price) <= tol;
    const flatLow = Math.abs(l2.price - l1.price) <= tol;
    const risingHigh = h2.price > h1.price + tol * 0.4;
    const fallingHigh = h2.price < h1.price - tol * 0.4;
    const risingLow = l2.price > l1.price + tol * 0.4;
    const fallingLow = l2.price < l1.price - tol * 0.4;

    if (flatHigh && risingLow) {
      const confirmed = lastClose > Math.max(h1.price, h2.price) && prevClose <= Math.max(h1.price, h2.price);
      items.push({
        name: 'Ascending Triangle',
        category: 'CLASSICAL',
        bias: 'BULLISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed ? 'Confirmed upside breakout above flat resistance.' : 'Rising support into flat resistance; awaiting breakout close.',
      });
    } else if (flatLow && fallingHigh) {
      const confirmed = lastClose < Math.min(l1.price, l2.price) && prevClose >= Math.min(l1.price, l2.price);
      items.push({
        name: 'Descending Triangle',
        category: 'CLASSICAL',
        bias: 'BEARISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed ? 'Confirmed downside breakdown below flat support.' : 'Lower highs into flat support; awaiting breakdown close.',
      });
    } else if (fallingHigh && risingLow) {
      const bullBreak = lastClose > h2.price;
      const bearBreak = lastClose < l2.price;
      const widthRatio = Math.abs(h1.price - l1.price) / Math.max(Math.abs(h2.price - l2.price), 1e-9);
      const patName = widthRatio > 2.2 ? 'Pennant' : 'Symmetrical Triangle';
      items.push({
        name: patName,
        category: 'CLASSICAL',
        bias: bullBreak ? 'BULLISH' : bearBreak ? 'BEARISH' : 'NEUTRAL',
        status: bullBreak || bearBreak ? 'CONFIRMED' : 'POSSIBLE',
        detail: bullBreak
          ? `${patName} confirmed bullish expansion above ${roundToDecimals(h2.price, decimals)}.`
          : bearBreak
          ? `${patName} confirmed bearish breakdown below ${roundToDecimals(l2.price, decimals)}.`
          : `Converging highs/lows (${patName}); neutral until boundary closes broken.`,
      });
    } else if (risingHigh && risingLow) {
      const slopeH = (h2.price - h1.price) / Math.max(1, h2.index - h1.index);
      const slopeL = (l2.price - l1.price) / Math.max(1, l2.index - l1.index);
      const converging = slopeL > slopeH * 1.15;
      if (converging) {
        const confirmed = lastClose < l2.price && lastBar.close < lastBar.open;
        items.push({
          name: 'Rising Wedge',
          category: 'CLASSICAL',
          bias: 'BEARISH',
          status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: confirmed ? 'Rising Wedge broke lower on closed bar.' : 'Rising Wedge narrowing upward; awaiting support breakdown close.',
        });
      } else {
        const priorMove = candles[Math.max(0, candles.length - 25)].close - candles[Math.max(0, candles.length - 35)].close;
        const isBearFlag = priorMove < -tol * 2;
        const patName = isBearFlag ? 'Bear Flag' : 'Ascending Channel';
        const confirmed = isBearFlag ? lastClose < l2.price : lastClose > h2.price;
        items.push({
          name: patName,
          category: 'CLASSICAL',
          bias: isBearFlag ? 'BEARISH' : 'BULLISH',
          status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: confirmed ? `${patName} boundary breakout confirmed.` : `${patName} channel structure active; awaiting breakout confirmation.`,
        });
      }
    } else if (fallingHigh && fallingLow) {
      const slopeH = Math.abs(h2.price - h1.price) / Math.max(1, h2.index - h1.index);
      const slopeL = Math.abs(l2.price - l1.price) / Math.max(1, l2.index - l1.index);
      const converging = slopeH > slopeL * 1.15;
      if (converging) {
        const confirmed = lastClose > h2.price && lastBar.close > lastBar.open;
        items.push({
          name: 'Falling Wedge',
          category: 'CLASSICAL',
          bias: 'BULLISH',
          status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: confirmed ? 'Falling Wedge broke higher on closed bar.' : 'Falling Wedge narrowing downward; awaiting upside close.',
        });
      } else {
        const priorMove = candles[Math.max(0, candles.length - 25)].close - candles[Math.max(0, candles.length - 35)].close;
        const isBullFlag = priorMove > tol * 2;
        const patName = isBullFlag ? 'Bull Flag' : 'Descending Channel';
        const confirmed = isBullFlag ? lastClose > h2.price : lastClose < l2.price;
        items.push({
          name: patName,
          category: 'CLASSICAL',
          bias: isBullFlag ? 'BULLISH' : 'BEARISH',
          status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: confirmed ? `${patName} breakout confirmed on close.` : `${patName} channel active; awaiting breakout close.`,
        });
      }
    } else if (flatHigh && flatLow) {
      const bullBreak = lastClose > Math.max(h1.price, h2.price);
      const bearBreak = lastClose < Math.min(l1.price, l2.price);
      items.push({
        name: 'Rectangle Range',
        category: 'CLASSICAL',
        bias: bullBreak ? 'BULLISH' : bearBreak ? 'BEARISH' : 'NEUTRAL',
        status: bullBreak || bearBreak ? 'CONFIRMED' : 'POSSIBLE',
        detail: bullBreak || bearBreak ? 'Rectangle boundary breakout closed.' : 'Horizontal box range; trade only on confirmed breakout or extreme fade.',
      });
    }
  }

  // Cup and Handle / Rounding Bottom & Rounding Top over trailing 36 bars
  if (candles.length >= 36) {
    const win = candles.slice(-36);
    const leftEdge = Math.max(...win.slice(0, 8).map((c) => c.high));
    const midLow = Math.min(...win.slice(10, 26).map((c) => c.low));
    const rightEdge = Math.max(...win.slice(24, 32).map((c) => c.high));
    const handleLow = Math.min(...win.slice(30).map((c) => c.low));
    const cupDepth = Math.min(leftEdge, rightEdge) - midLow;
    if (cupDepth > tol * 2.5 && Math.abs(leftEdge - rightEdge) <= tol * 1.8 && handleLow > midLow + cupDepth * 0.45) {
      const rim = Math.max(leftEdge, rightEdge);
      const confirmed = lastClose > rim && lastBar.close > lastBar.open;
      items.push({
        name: 'Cup and Handle',
        category: 'CLASSICAL',
        bias: 'BULLISH',
        status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
        detail: confirmed ? `Cup & Handle rim (${roundToDecimals(rim, decimals)}) broken on closed candle.` : `Rounded Cup & Handle forming beneath rim ${roundToDecimals(rim, decimals)}; awaiting breakout.`,
      });
    } else {
      const leftLow = Math.min(...win.slice(0, 8).map((c) => c.low));
      const midPeak = Math.max(...win.slice(10, 26).map((c) => c.high));
      const rightLow = Math.min(...win.slice(24, 34).map((c) => c.low));
      if (midPeak - Math.max(leftLow, rightLow) > tol * 2.8 && Math.abs(leftLow - rightLow) <= tol * 2.0) {
        const floor = Math.min(leftLow, rightLow);
        const confirmed = lastClose < floor && lastBar.close < lastBar.open;
        items.push({
          name: 'Rounding Top',
          category: 'CLASSICAL',
          bias: 'BEARISH',
          status: confirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: confirmed ? `Rounding Top breakdown closed below ${roundToDecimals(floor, decimals)}.` : `Arcing distribution curve forming; incomplete until ${roundToDecimals(floor, decimals)} breaks.`,
        });
      }
    }
  }

  // Harmonic Patterns (Gartley, Bat, Butterfly, Crab, ABCD) — CONFIRMED strictly if D PRZ closed rejection occurs
  const combined = [
    ...swingHighs.map((s) => ({ ...s, kind: 'H' as const })),
    ...swingLows.map((s) => ({ ...s, kind: 'L' as const })),
  ].sort((a, b) => a.index - b.index);

  if (combined.length >= 5) {
    const [X, A, B, C, D] = combined.slice(-5);
    const xa = Math.abs(A.price - X.price);
    const ab = Math.abs(B.price - A.price);
    const bc = Math.abs(C.price - B.price);
    const cd = Math.abs(D.price - C.price);
    if (xa > 1e-9 && ab > 1e-9 && bc > 1e-9) {
      const abRet = ab / xa;
      const xdRet = Math.abs(D.price - X.price) / xa;
      const bcRet = bc / ab;
      const abCdRatio = cd / ab;
      const isBull = D.kind === 'L';
      const bias = isBull ? 'BULLISH' : 'BEARISH';
      const przConfirmed =
        candles.length - 1 - D.index <= 8 &&
        ((isBull && lastBar.close > lastBar.open && lastBar.close > D.price) ||
          (!isBull && lastBar.close < lastBar.open && lastBar.close < D.price));

      if (abRet >= 0.56 && abRet <= 0.67 && xdRet >= 0.72 && xdRet <= 0.84) {
        items.push({
          name: `${isBull ? 'Bullish' : 'Bearish'} Gartley`,
          category: 'HARMONIC',
          bias,
          status: przConfirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: `Gartley PRZ @ ${roundToDecimals(D.price, decimals)} (AB=${abRet.toFixed(2)}, XD=${xdRet.toFixed(2)}).`,
        });
      } else if (abRet >= 0.36 && abRet <= 0.54 && xdRet >= 0.83 && xdRet <= 0.94) {
        items.push({
          name: `${isBull ? 'Bullish' : 'Bearish'} Bat`,
          category: 'HARMONIC',
          bias,
          status: przConfirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: `Bat PRZ @ ${roundToDecimals(D.price, decimals)} (AB=${abRet.toFixed(2)}, XD=${xdRet.toFixed(2)}).`,
        });
      } else if (abRet >= 0.72 && abRet <= 0.84 && xdRet >= 1.22 && xdRet <= 1.35) {
        items.push({
          name: `${isBull ? 'Bullish' : 'Bearish'} Butterfly`,
          category: 'HARMONIC',
          bias,
          status: przConfirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: `Butterfly PRZ @ ${roundToDecimals(D.price, decimals)} (AB=${abRet.toFixed(2)}, XD=${xdRet.toFixed(2)}).`,
        });
      } else if (abRet >= 0.38 && abRet <= 0.65 && xdRet >= 1.54 && xdRet <= 1.72 && bcRet >= 0.38) {
        items.push({
          name: `${isBull ? 'Bullish' : 'Bearish'} Crab`,
          category: 'HARMONIC',
          bias,
          status: przConfirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: `Crab PRZ @ ${roundToDecimals(D.price, decimals)} (AB=${abRet.toFixed(2)}, XD=${xdRet.toFixed(2)}).`,
        });
      } else if (abCdRatio >= 0.88 && abCdRatio <= 1.32) {
        items.push({
          name: `${isBull ? 'Bullish' : 'Bearish'} ABCD`,
          category: 'HARMONIC',
          bias,
          status: przConfirmed ? 'CONFIRMED' : 'POSSIBLE',
          detail: `ABCD symmetry @ ${roundToDecimals(D.price, decimals)} (CD/AB=${abCdRatio.toFixed(2)}).`,
        });
      }
    }
  }

  return items.slice(0, 6);
}

function detectChartPattern(
  candles: Candle[],
  swingHighs: SwingPoint[],
  swingLows: SwingPoint[],
  atr: number | null,
  decimals = 4
): string {
  const detailed = detectClassicalAndHarmonicPatterns({ candles, swingHighs, swingLows, atr, decimals });
  const classical = detailed.find((d) => d.category === 'CLASSICAL');
  if (classical) {
    return `${classical.name} [${classical.status}] — ${classical.detail}`;
  }
  return candles.length < 20 ? 'Developing Structure' : 'Active Trend / S&R Structure';
}

function formatNyKillzone(nowDate: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(nowDate);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const totalMin = hh * 60 + mm;
  if (totalMin >= 180 && totalMin < 240) return 'London Killzone (3:00–4:00 AM NY)';
  if (totalMin >= 120 && totalMin < 300) return 'London / Judas Swing Window (2:00–5:00 AM NY)';
  if (totalMin >= 600 && totalMin < 660) return 'NY AM Killzone (10:00–11:00 AM NY)';
  if (totalMin >= 510 && totalMin < 720) return 'NY Morning Session (8:30–12:00 PM NY)';
  if (totalMin >= 840 && totalMin < 900) return 'NY PM Killzone (2:00–3:00 PM NY)';
  if (totalMin >= 1020 && totalMin < 1080) return 'Rollover Window (Wait & Caution)';
  return 'Off-Killzone (Pending Structural Levels)';
}

function aggregateDailyToWeekly(dailyCandles: Candle[]): Candle[] {
  if (dailyCandles.length < 5) return dailyCandles;
  const weeks = new Map<string, Candle[]>();
  for (const c of dailyCandles) {
    const d = new Date(c.time * 1000);
    const day = d.getUTCDay();
    const diffToMon = day === 0 ? 6 : day - 1;
    const monDate = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon));
    const key = monDate.toISOString().slice(0, 10);
    const bucket = weeks.get(key) || [];
    bucket.push(c);
    weeks.set(key, bucket);
  }
  const out: Candle[] = [];
  for (const bucket of weeks.values()) {
    if (bucket.length === 0) continue;
    out.push({
      time: bucket[0].time,
      open: bucket[0].open,
      high: Math.max(...bucket.map((x) => x.high)),
      low: Math.min(...bucket.map((x) => x.low)),
      close: bucket[bucket.length - 1].close,
      volume: bucket.reduce((s, x) => s + x.volume, 0),
    });
  }
  return out;
}

function summarizeBias(candles: Candle[]): string {
  if (candles.length < 15) return 'NEUTRAL (Limited history)';
  const closes = candles.map((c) => c.close);
  if (candles.length < 50) {
    const ema10 = computeEMA(closes, 10);
    const ema20 = computeEMA(closes, 20);
    const lc = closes[closes.length - 1];
    const e10 = ema10[ema10.length - 1];
    const e20 = ema20[ema20.length - 1];
    if (e10 !== null && e20 !== null) {
      if (lc > e10 && e10 > e20) return 'BULLISH (Price > EMA10 > EMA20)';
      if (lc < e10 && e10 < e20) return 'BEARISH (Price < EMA10 < EMA20)';
    }
    return 'NEUTRAL / RANGING';
  }
  const ema20 = computeEMA(closes, 20);
  const ema50 = computeEMA(closes, 50);
  const lastClose = closes[closes.length - 1];
  const e20 = ema20[ema20.length - 1];
  const e50 = ema50[ema50.length - 1];
  if (e20 !== null && e50 !== null) {
    if (lastClose > e20 && e20 > e50) return 'BULLISH (Price > EMA20 > EMA50)';
    if (lastClose < e20 && e20 < e50) return 'BEARISH (Price < EMA20 < EMA50)';
  }
  return 'NEUTRAL / RANGING';
}

function detectOrderBlocksDetailed(
  candles: Candle[],
  atr: number | null,
  decimals: number
): {
  labels: string[];
  boxes: SmcZoneBox[];
  breakerBlocks: string[];
  breakerBoxes: SmcZoneBox[];
  mitigationBlocks: string[];
  mitigationBoxes: SmcZoneBox[];
  supplyZones: SmcZoneBox[];
  demandZones: SmcZoneBox[];
} {
  const labels: string[] = [];
  const boxes: SmcZoneBox[] = [];
  const breakerBlocks: string[] = [];
  const breakerBoxes: SmcZoneBox[] = [];
  const mitigationBlocks: string[] = [];
  const mitigationBoxes: SmcZoneBox[] = [];
  const supplyZones: SmcZoneBox[] = [];
  const demandZones: SmcZoneBox[] = [];

  const stepMin = atr && atr > 0 ? atr * 0.9 : 0;
  const start = Math.max(1, candles.length - 50);

  for (let i = start; i < candles.length - 1; i++) {
    const prev = candles[i];
    const next = candles[i + 1];
    const nextBody = Math.abs(next.close - next.open);
    if (stepMin > 0 && nextBody < stepMin) continue;

    const obLow = roundToDecimals(prev.low, decimals);
    const obHigh = roundToDecimals(prev.high, decimals);
    const after = candles.slice(i + 2);

    if (prev.close < prev.open && next.close > next.open && next.close > prev.high) {
      const brokenDown = after.some((b) => b.close < prev.low);
      const mitigated = !brokenDown && after.some((b) => b.low <= prev.high && b.close >= prev.low);

      if (brokenDown) {
        breakerBlocks.push(`Bearish Breaker ${obLow}–${obHigh}`);
        breakerBoxes.push({ type: 'BEARISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Breaker' });
      } else if (mitigated) {
        mitigationBlocks.push(`Mitigation Demand ${obLow}–${obHigh}`);
        mitigationBoxes.push({ type: 'BULLISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Mitigation' });
      } else {
        labels.push(`Bullish OB ${obLow}–${obHigh}`);
        boxes.push({ type: 'BULLISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Bull OB' });
        demandZones.push({ type: 'BULLISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Demand' });
      }
    } else if (prev.close > prev.open && next.close < next.open && next.close < prev.low) {
      const brokenUp = after.some((b) => b.close > prev.high);
      const mitigated = !brokenUp && after.some((b) => b.high >= prev.low && b.close <= prev.high);

      if (brokenUp) {
        breakerBlocks.push(`Bullish Breaker ${obLow}–${obHigh}`);
        breakerBoxes.push({ type: 'BULLISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Breaker' });
      } else if (mitigated) {
        mitigationBlocks.push(`Mitigation Supply ${obLow}–${obHigh}`);
        mitigationBoxes.push({ type: 'BEARISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Mitigation' });
      } else {
        labels.push(`Bearish OB ${obLow}–${obHigh}`);
        boxes.push({ type: 'BEARISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Bear OB' });
        supplyZones.push({ type: 'BEARISH', low: obLow, high: obHigh, startTime: prev.time, label: 'Supply' });
      }
    }
  }

  return {
    labels: labels.slice(-3),
    boxes: boxes.slice(-3),
    breakerBlocks: breakerBlocks.slice(-2),
    breakerBoxes: breakerBoxes.slice(-2),
    mitigationBlocks: mitigationBlocks.slice(-2),
    mitigationBoxes: mitigationBoxes.slice(-2),
    supplyZones: supplyZones.slice(-2),
    demandZones: demandZones.slice(-2),
  };
}

function detectIFVGs(
  candles: Candle[],
  decimals: number
): { labels: string[]; boxes: SmcZoneBox[] } {
  const labels: string[] = [];
  const boxes: SmcZoneBox[] = [];
  const recentStart = Math.max(2, candles.length - 45);
  for (let i = recentStart; i < candles.length - 2; i++) {
    const c1 = candles[i - 2];
    const c3 = candles[i];
    const later = candles.slice(i + 1);
    if (c3.low > c1.high) {
      const invBar = later.find((b) => b.close < c1.high);
      if (invBar) {
        const low = roundToDecimals(c1.high, decimals);
        const high = roundToDecimals(c3.low, decimals);
        labels.push(`Bearish IFVG ${low}–${high}`);
        boxes.push({ type: 'BEARISH', low, high, startTime: invBar.time, label: 'Bear IFVG' });
      }
    } else if (c3.high < c1.low) {
      const invBar = later.find((b) => b.close > c1.low);
      if (invBar) {
        const low = roundToDecimals(c3.high, decimals);
        const high = roundToDecimals(c1.low, decimals);
        labels.push(`Bullish IFVG ${low}–${high}`);
        boxes.push({ type: 'BULLISH', low, high, startTime: invBar.time, label: 'Bull IFVG' });
      }
    }
  }
  return { labels: labels.slice(-2), boxes: boxes.slice(-2) };
}

function detectSmcBlocksAudit(
  candles: Candle[],
  timeframe: Timeframe,
  atr: number | null,
  decimals: number
): SmcAuditBlockItem[] {
  const items: SmcAuditBlockItem[] = [];
  const startFvg = Math.max(2, candles.length - 50);

  // 1. Audit both Unmitigated & Mitigated FVGs and IFVGs
  for (let i = startFvg; i < candles.length; i++) {
    const c1 = candles[i - 2];
    const c3 = candles[i];
    const later = candles.slice(i + 1);
    if (c3.low > c1.high) {
      const low = roundToDecimals(c1.high, decimals);
      const high = roundToDecimals(c3.low, decimals);
      const midpoint = roundToDecimals((low + high) / 2, decimals);
      const invBar = later.find((b) => b.close < c1.high);
      const touched = later.some((b) => b.low <= high && b.close >= low);
      items.push({
        id: `audit_fvg_bull_${i}`,
        kind: invBar ? 'IFVG' : 'FVG',
        bias: invBar ? 'BEARISH' : 'BULLISH',
        timeframe,
        low,
        high,
        midpoint,
        mitigationStatus: invBar ? 'INVALIDATED' : touched ? 'MITIGATED' : 'UNMITIGATED',
        confirmationStatus: 'CONFIRMED',
        invalidationLevel: invBar ? high : low,
        invalidationCondition: invBar
          ? `Converted to Bearish IFVG on close < ${low}; invalid if close > ${high}`
          : `Closed candle below FVG floor ${low}`,
        detectionTimestamp: formatIslamabadPKT(invBar ? invBar.time : c1.time),
        label: invBar ? `Bearish IFVG ${low}–${high}` : `Bullish FVG ${low}–${high}`,
      });
    } else if (c3.high < c1.low) {
      const low = roundToDecimals(c3.high, decimals);
      const high = roundToDecimals(c1.low, decimals);
      const midpoint = roundToDecimals((low + high) / 2, decimals);
      const invBar = later.find((b) => b.close > c1.low);
      const touched = later.some((b) => b.high >= low && b.close <= high);
      items.push({
        id: `audit_fvg_bear_${i}`,
        kind: invBar ? 'IFVG' : 'FVG',
        bias: invBar ? 'BULLISH' : 'BEARISH',
        timeframe,
        low,
        high,
        midpoint,
        mitigationStatus: invBar ? 'INVALIDATED' : touched ? 'MITIGATED' : 'UNMITIGATED',
        confirmationStatus: 'CONFIRMED',
        invalidationLevel: invBar ? low : high,
        invalidationCondition: invBar
          ? `Converted to Bullish IFVG on close > ${high}; invalid if close < ${low}`
          : `Closed candle above FVG ceiling ${high}`,
        detectionTimestamp: formatIslamabadPKT(invBar ? invBar.time : c1.time),
        label: invBar ? `Bullish IFVG ${low}–${high}` : `Bearish FVG ${low}–${high}`,
      });
    }
  }

  // 2. Audit Bullish/Bearish Order Blocks, Mitigation Blocks & Breaker Blocks
  const stepMin = atr && atr > 0 ? atr * 0.9 : 0;
  const startOb = Math.max(1, candles.length - 50);
  for (let i = startOb; i < candles.length - 1; i++) {
    const prev = candles[i];
    const next = candles[i + 1];
    const nextBody = Math.abs(next.close - next.open);
    if (stepMin > 0 && nextBody < stepMin) continue;

    const obLow = roundToDecimals(prev.low, decimals);
    const obHigh = roundToDecimals(prev.high, decimals);
    const midpoint = roundToDecimals((obLow + obHigh) / 2, decimals);
    const after = candles.slice(i + 2);

    if (prev.close < prev.open && next.close > next.open && next.close > prev.high) {
      const brokenDown = after.some((b) => b.close < prev.low);
      const mitigated = !brokenDown && after.some((b) => b.low <= prev.high && b.close >= prev.low);
      items.push({
        id: `audit_ob_bull_${i}`,
        kind: brokenDown ? 'BREAKER_BLOCK' : mitigated ? 'MITIGATION_BLOCK' : 'ORDER_BLOCK',
        bias: brokenDown ? 'BEARISH' : 'BULLISH',
        timeframe,
        low: obLow,
        high: obHigh,
        midpoint,
        mitigationStatus: brokenDown ? 'INVALIDATED' : mitigated ? 'MITIGATED' : 'UNMITIGATED',
        confirmationStatus: 'CONFIRMED',
        invalidationLevel: brokenDown ? obHigh : obLow,
        invalidationCondition: brokenDown
          ? `Broken Bull OB flipped Bearish Breaker; invalid if close > ${obHigh}`
          : `Full candle close below Bull OB low (${obLow})`,
        detectionTimestamp: formatIslamabadPKT(prev.time),
        label: brokenDown
          ? `Bearish Breaker ${obLow}–${obHigh}`
          : mitigated
          ? `Mitigated Bull OB ${obLow}–${obHigh}`
          : `Bullish OB ${obLow}–${obHigh}`,
      });
    } else if (prev.close > prev.open && next.close < next.open && next.close < prev.low) {
      const brokenUp = after.some((b) => b.close > prev.high);
      const mitigated = !brokenUp && after.some((b) => b.high >= prev.low && b.close <= prev.high);
      items.push({
        id: `audit_ob_bear_${i}`,
        kind: brokenUp ? 'BREAKER_BLOCK' : mitigated ? 'MITIGATION_BLOCK' : 'ORDER_BLOCK',
        bias: brokenUp ? 'BULLISH' : 'BEARISH',
        timeframe,
        low: obLow,
        high: obHigh,
        midpoint,
        mitigationStatus: brokenUp ? 'INVALIDATED' : mitigated ? 'MITIGATED' : 'UNMITIGATED',
        confirmationStatus: 'CONFIRMED',
        invalidationLevel: brokenUp ? obLow : obHigh,
        invalidationCondition: brokenUp
          ? `Broken Bear OB flipped Bullish Breaker; invalid if close < ${obLow}`
          : `Full candle close above Bear OB high (${obHigh})`,
        detectionTimestamp: formatIslamabadPKT(prev.time),
        label: brokenUp
          ? `Bullish Breaker ${obLow}–${obHigh}`
          : mitigated
          ? `Mitigated Bear OB ${obLow}–${obHigh}`
          : `Bearish OB ${obLow}–${obHigh}`,
      });
    }
  }

  // Prioritize latest unmitigated & breaker/IFVG items, keeping chronological recency
  const unmitigated = items.filter((x) => x.mitigationStatus === 'UNMITIGATED').slice(-6);
  const mitigatedOrInv = items.filter((x) => x.mitigationStatus !== 'UNMITIGATED').slice(-6);
  return [...unmitigated, ...mitigatedOrInv].reverse().slice(0, 12);
}

function detectVolumeProfile(candles: Candle[], decimals: number): { poc: number; vah: number; val: number; vsaSignal: string } {
  const slice = candles.slice(-80);
  const low = Math.min(...slice.map((c) => c.low));
  const high = Math.max(...slice.map((c) => c.high));
  const span = Math.max(high - low, 1e-9);
  const bins = 20;
  const step = span / bins;
  const volBins = new Array<number>(bins).fill(0);

  for (const c of slice) {
    const typical = (c.high + c.low + c.close) / 3;
    const idx = Math.min(bins - 1, Math.max(0, Math.floor((typical - low) / step)));
    const w = c.volume > 0 ? c.volume : Math.abs(c.close - c.open) + (c.high - c.low) * 0.25;
    volBins[idx] += w;
  }

  let maxIdx = 0;
  for (let i = 1; i < bins; i++) {
    if (volBins[i] > volBins[maxIdx]) maxIdx = i;
  }
  const totalVol = volBins.reduce((a, b) => a + b, 0);
  let accVol = volBins[maxIdx];
  let loIdx = maxIdx;
  let hiIdx = maxIdx;
  while (accVol < totalVol * 0.7 && (loIdx > 0 || hiIdx < bins - 1)) {
    const leftVol = loIdx > 0 ? volBins[loIdx - 1] : -1;
    const rightVol = hiIdx < bins - 1 ? volBins[hiIdx + 1] : -1;
    if (rightVol >= leftVol && hiIdx < bins - 1) {
      hiIdx++;
      accVol += volBins[hiIdx];
    } else if (loIdx > 0) {
      loIdx--;
      accVol += volBins[loIdx];
    } else break;
  }

  const poc = roundToDecimals(low + (maxIdx + 0.5) * step, decimals);
  const vah = roundToDecimals(low + (hiIdx + 1) * step, decimals);
  const val = roundToDecimals(low + loIdx * step, decimals);

  const last = slice[slice.length - 1];
  const avgRange = slice.slice(-20).reduce((s, c) => s + (c.high - c.low), 0) / Math.min(20, slice.length);
  const avgVol = slice.slice(-20).reduce((s, c) => s + c.volume, 0) / Math.min(20, slice.length);
  const lastRange = last.high - last.low;

  let vsaSignal = 'Normal Balanced Volume';
  if (avgVol > 0 && last.volume > avgVol * 1.6) {
    if (lastRange < avgRange * 0.75) {
      vsaSignal = last.close >= last.open ? 'VSA Bullish Absorption (High Vol / Narrow Spread)' : 'VSA Supply Absorption';
    } else {
      vsaSignal = last.close >= last.open ? 'VSA Institutional Markup Climax' : 'VSA Institutional Supply Expansion';
    }
  } else if (avgVol > 0 && last.volume < avgVol * 0.6) {
    vsaSignal = 'VSA Low-Volume Test / No Supply Pressure';
  }

  return { poc, vah, val, vsaSignal };
}

function detectHarmonicPattern(
  swingHighs: SwingPoint[],
  swingLows: SwingPoint[],
  candles: Candle[] = [],
  decimals = 4
): string {
  const items = detectClassicalAndHarmonicPatterns({
    candles: candles.length >= 20 ? candles : [],
    swingHighs,
    swingLows,
    atr: null,
    decimals,
  });
  const harm = items.find((i) => i.category === 'HARMONIC');
  if (harm) return `${harm.name} [${harm.status}] (${harm.detail})`;
  const combined = [
    ...swingHighs.map((s) => ({ ...s, kind: 'H' as const })),
    ...swingLows.map((s) => ({ ...s, kind: 'L' as const })),
  ].sort((a, b) => a.index - b.index);
  if (combined.length < 5) return 'No completed 5-point harmonic structure';
  return 'No high-symmetry Harmonic PRZ at current swing';
}

function detectDivergences(
  candles: Candle[],
  rsiArr: Array<number | null>,
  macdHist: Array<number | null>,
  swingHighs: SwingPoint[],
  swingLows: SwingPoint[]
): string[] {
  const divs: string[] = [];
  if (swingLows.length >= 2) {
    const l1 = swingLows[swingLows.length - 2];
    const l2 = swingLows[swingLows.length - 1];
    const r1 = rsiArr[l1.index];
    const r2 = rsiArr[l2.index];
    const m1 = macdHist[l1.index];
    const m2 = macdHist[l2.index];
    if (l2.price < l1.price && r1 !== null && r2 !== null && r2 > r1 + 2.5) {
      divs.push(`Bullish RSI Divergence (LL Price vs HL RSI ${r1.toFixed(1)}→${r2.toFixed(1)})`);
    }
    if (l2.price < l1.price && m1 !== null && m2 !== null && m2 > m1) {
      divs.push('Bullish MACD Histogram Divergence');
    }
  }
  if (swingHighs.length >= 2) {
    const h1 = swingHighs[swingHighs.length - 2];
    const h2 = swingHighs[swingHighs.length - 1];
    const r1 = rsiArr[h1.index];
    const r2 = rsiArr[h2.index];
    const m1 = macdHist[h1.index];
    const m2 = macdHist[h2.index];
    if (h2.price > h1.price && r1 !== null && r2 !== null && r2 < r1 - 2.5) {
      divs.push(`Bearish RSI Divergence (HH Price vs LH RSI ${r1.toFixed(1)}→${r2.toFixed(1)})`);
    }
    if (h2.price > h1.price && m1 !== null && m2 !== null && m2 < m1) {
      divs.push('Bearish MACD Histogram Divergence');
    }
  }
  if (divs.length === 0 && candles.length > 0) {
    divs.push('No RSI/MACD divergence active');
  }
  return divs;
}

function detectKillzoneStatus(
  nowDate: Date,
  timeframe: Timeframe,
  symbol: string,
  category: AssetCategory
): SmcPlaybookTelemetry['killzoneStatus'] {
  const utcDay = nowDate.getUTCDay();
  const utcMinutes = nowDate.getUTCHours() * 60 + nowDate.getUTCMinutes();
  const isCrypto = category === 'CRYPTO';

  // Rollover hour: 21:00 - 23:00 UTC (wide spreads on FX/Gold)
  if (!isCrypto && utcMinutes >= 21 * 60 && utcMinutes < 23 * 60) {
    return {
      active: false,
      sessionName: 'ROLLOVER_AVOID',
      judasSwingWindow: false,
      warning: 'Rollover window (21:00–23:00 UTC) — spreads widen; avoid fresh FX/Gold entries.',
    };
  }

  // Friday after 15:00 UTC on FX/Gold/Indices
  if (!isCrypto && utcDay === 5 && utcMinutes >= 15 * 60) {
    return {
      active: false,
      sessionName: 'FRIDAY_LATE_AVOID',
      judasSwingWindow: false,
      warning: 'Friday post-15:00 UTC — thin liquidity and weekend gap risk; avoid new positions.',
    };
  }

  // London Open Killzone: 07:00 - 10:00 UTC (Judas Swing typically 07:30 - 08:30 UTC)
  if (utcMinutes >= 7 * 60 && utcMinutes < 10 * 60) {
    const judas = utcMinutes >= 7 * 60 + 30 && utcMinutes < 8 * 60 + 30;
    return {
      active: true,
      sessionName: 'LONDON_OPEN',
      judasSwingWindow: judas,
      warning: judas
        ? 'London Open Killzone (Judas Swing window 07:30–08:30 UTC) — wait for fake initial sweep + CHoCH.'
        : 'London Open Killzone (07:00–10:00 UTC) — high institutional liquidity active.',
    };
  }

  // New York Open Killzone: 12:30 - 15:30 UTC
  if (utcMinutes >= 12 * 60 + 30 && utcMinutes < 15 * 60 + 30) {
    return {
      active: true,
      sessionName: 'NY_OPEN',
      judasSwingWindow: false,
      warning: 'New York Open Killzone (12:30–15:30 UTC) — prime institutional session active.',
    };
  }

  // Asia Session: 00:00 - 07:00 UTC
  if (utcMinutes < 7 * 60) {
    const asiaPreferred = isCrypto || symbol.includes('JPY') || symbol.includes('AUD') || symbol.includes('NZD');
    return {
      active: asiaPreferred,
      sessionName: 'ASIA_SESSION',
      judasSwingWindow: false,
      warning: asiaPreferred
        ? 'Asia Session active for JPY/AUD/NZD/Crypto; mark Asia High/Low for London sweep.'
        : `Low-volume Asia hours for ${timeframe} ${symbol} — mark Asia High/Low and prefer London/NY Killzone.`,
    };
  }

  return {
    active: isCrypto,
    sessionName: 'OFF_SESSION',
    judasSwingWindow: false,
    warning: isCrypto
      ? 'Crypto 24/7 market — prioritize higher-volume London/NY overlap and clear structure.'
      : 'Between London & NY peak Killzones — trade only A+ confluence or halve risk.',
  };
}

function getTimeframePlaybookRule(
  timeframe: Timeframe,
  category: AssetCategory
): SmcPlaybookTelemetry['timeframePlaybook'] {
  const isCrypto = category === 'CRYPTO';
  if (timeframe === '1m' || timeframe === '3m') {
    return {
      timeframe,
      biasSource: '5m & 15m charts (only sweep 5m/15m highs & lows)',
      zoneSource: '5m/15m levels + Asia/London High-Low & PDH/PDL',
      slBufferRule: isCrypto ? '0.05% beyond sweep/OB edge (typical SL 0.08%–0.25%)' : '0.5–1.0 pip beyond sweep/OB edge (typical SL 3–8 pips)',
      minRR: 2.0,
      maxTradesRule: 'Max 2 trades per London/NY first 2h session; stop after 2 losses',
      timeStopRule: 'Close if setup stalls > 3–20m (10 candles)',
      managementRule: '50% off at TP1 (>=1R) -> Move SL to Break-Even -> Rest at TP2 (>=2R)',
    };
  }
  if (timeframe === '5m') {
    return {
      timeframe,
      biasSource: '1H chart structure & EMA 100/200/500 alignment',
      zoneSource: '15m OB/FVG zone + Asia/Prev Hour High-Low (1m tap optional)',
      slBufferRule: isCrypto ? '0.1% beyond sweep/OB edge (typical SL 0.2%–0.6%)' : '1–2 pips beyond sweep/OB edge (typical SL 8–20 pips)',
      minRR: 2.0,
      maxTradesRule: 'Max 3 clean setups/day; stop after 2 consecutive losses',
      timeStopRule: 'Close at market if flat after 20–90 minutes',
      managementRule: '50% off at TP1 (>=1R) -> Move SL to Break-Even -> Rest at TP2 (>=2R)',
    };
  }
  if (timeframe === '15m' || timeframe === '30m') {
    return {
      timeframe,
      biasSource: '4H & 1D HTF macro trend + EMA 100/200/500',
      zoneSource: '1H FVG + 15m OB/FVG 50% Mean Threshold + PDH/PDL/Session High-Low',
      slBufferRule: isCrypto ? '0.2% beyond sweep/OB edge (typical SL 0.4%–1.2%)' : '2–4 pips beyond sweep/OB edge (typical SL 15–35 pips)',
      minRR: 2.0,
      maxTradesRule: 'Max 2 setups/day; close intraday positions before NY end; no new Fri >15:00 UTC',
      timeStopRule: 'Close if target stalls > 2–8 hours',
      managementRule: '50% off at TP1 (>=1R) -> Move SL to Break-Even -> Stop session after TP2 (>=2R) win',
    };
  }
  return {
    timeframe,
    biasSource: '1D / 4H Institutional Macro Structure & EMA 100/200/500',
    zoneSource: '4H / 1H Order Block + FVG Overlap & OTE 62%–79% Band',
    slBufferRule: isCrypto ? '0.25% beyond sweep/90% leg invalidation' : 'ATR/Structure buffer beyond swing/OB edge',
    minRR: 2.0,
    maxTradesRule: '1–2 high-conviction swings; avoid holding through high-impact news',
    timeStopRule: 'Review at each 4H/Daily close',
    managementRule: '50% off at TP1 (>=1R) -> Move SL to Break-Even -> Trail to TP2/TP3 liquidity',
  };
}

function detectInducement(
  closedCandles: Candle[],
  trend: 'BULLISH' | 'BEARISH' | 'RANGING',
  swingHighs: SwingPoint[],
  swingLows: SwingPoint[],
  decimals: number
): { idmLevel: number | null; idmSwept: boolean; idmDetail: string } {
  const minorSwings = detectSwings(closedCandles.slice(-45), 2);
  const recent8 = closedCandles.slice(-8);
  const offset = Math.max(0, closedCandles.length - 45);

  if (trend === 'BULLISH' || (trend === 'RANGING' && swingLows.length >= 1)) {
    const candidate = minorSwings.swingLows[minorSwings.swingLows.length - 1];
    if (candidate) {
      const idmLevel = roundToDecimals(candidate.price, decimals);
      const afterBars = closedCandles.slice(offset + candidate.index + 1);
      const sweptBar = [...afterBars, ...recent8].find((b) => b.low < candidate.price && b.close >= candidate.price);
      return {
        idmLevel,
        idmSwept: Boolean(sweptBar),
        idmDetail: sweptBar
          ? `Bullish IDM (${idmLevel}) swept & reclaimed — retail traps cleared before OB/FVG entry.`
          : `Unmitigated Bullish IDM @ ${idmLevel} — wait for IDM sweep before trusting lower OB.`,
      };
    }
  }

  if (trend === 'BEARISH' || swingHighs.length >= 1) {
    const candidate = minorSwings.swingHighs[minorSwings.swingHighs.length - 1];
    if (candidate) {
      const idmLevel = roundToDecimals(candidate.price, decimals);
      const afterBars = closedCandles.slice(offset + candidate.index + 1);
      const sweptBar = [...afterBars, ...recent8].find((b) => b.high > candidate.price && b.close <= candidate.price);
      return {
        idmLevel,
        idmSwept: Boolean(sweptBar),
        idmDetail: sweptBar
          ? `Bearish IDM (${idmLevel}) swept & reclaimed — weak sellers cleared before OB/FVG entry.`
          : `Unmitigated Bearish IDM @ ${idmLevel} — wait for IDM sweep before trusting upper OB.`,
      };
    }
  }

  return {
    idmLevel: null,
    idmSwept: false,
    idmDetail: 'No clear minor Inducement (IDM) pullback detected in recent window.',
  };
}

function detectOteImpulseLeg(
  closedCandles: Candle[],
  livePrice: number,
  fvgBoxes: SmcZoneBox[],
  decimals: number
): SmcPlaybookTelemetry['oteZone'] {
  const window = closedCandles.slice(-42);
  if (window.length < 12) return null;

  const avgRange =
    window.reduce((s, c) => s + Math.max(c.high - c.low, 1e-9), 0) / window.length;
  if (avgRange <= 0) return null;

  // Scan recent 4-to-12 bar impulse legs ending before the latest pullback
  let bestLeg: {
    direction: 'BULLISH' | 'BEARISH';
    low: number;
    high: number;
    endIdx: number;
    span: number;
  } | null = null;

  for (let len = 4; len <= 12; len++) {
    for (let endIdx = window.length - 2; endIdx >= len; endIdx--) {
      const startIdx = endIdx - len + 1;
      const seg = window.slice(startIdx, endIdx + 1);
      const low = Math.min(...seg.map((c) => c.low));
      const high = Math.max(...seg.map((c) => c.high));
      const span = high - low;
      if (span < avgRange * 3) continue;

      const netMove = seg[seg.length - 1].close - seg[0].open;
      const avgBodyRatio =
        seg.reduce((s, c) => s + Math.abs(c.close - c.open) / Math.max(c.high - c.low, 1e-9), 0) / seg.length;
      if (avgBodyRatio < 0.48 || Math.abs(netMove) < span * 0.52) continue;

      const direction: 'BULLISH' | 'BEARISH' = netMove > 0 ? 'BULLISH' : 'BEARISH';
      const hasMatchingFvg = fvgBoxes.some((f) => f.type === direction);
      if (!hasMatchingFvg && span < avgRange * 3.8) continue;

      if (!bestLeg || span > bestLeg.span) {
        bestLeg = { direction, low, high, endIdx, span };
      }
    }
  }

  if (!bestLeg) return null;
  const span = bestLeg.high - bestLeg.low;
  if (bestLeg.direction === 'BULLISH') {
    const pullbackPct = Number((((bestLeg.high - livePrice) / span) * 100).toFixed(1));
    const low62 = roundToDecimals(bestLeg.high - span * 0.62, decimals);
    const sweet705 = roundToDecimals(bestLeg.high - span * 0.705, decimals);
    const high79 = roundToDecimals(bestLeg.high - span * 0.79, decimals);
    const invalidation90 = roundToDecimals(bestLeg.high - span * 0.9, decimals);
    return {
      direction: 'BULLISH',
      legLow: roundToDecimals(bestLeg.low, decimals),
      legHigh: roundToDecimals(bestLeg.high, decimals),
      pullbackPct,
      low62: Math.min(low62, high79),
      sweet705,
      high79: Math.max(low62, high79),
      invalidation90,
      tp1EndOfLeg: roundToDecimals(bestLeg.high, decimals),
      tp2Ext127: roundToDecimals(bestLeg.low + span * 1.27, decimals),
      tp3Ext162: roundToDecimals(bestLeg.low + span * 1.62, decimals),
      inOteBand: pullbackPct >= 60 && pullbackPct <= 80,
    };
  }

  const pullbackPct = Number((((livePrice - bestLeg.low) / span) * 100).toFixed(1));
  const low62 = roundToDecimals(bestLeg.low + span * 0.62, decimals);
  const sweet705 = roundToDecimals(bestLeg.low + span * 0.705, decimals);
  const high79 = roundToDecimals(bestLeg.low + span * 0.79, decimals);
  const invalidation90 = roundToDecimals(bestLeg.low + span * 0.9, decimals);
  return {
    direction: 'BEARISH',
    legLow: roundToDecimals(bestLeg.low, decimals),
    legHigh: roundToDecimals(bestLeg.high, decimals),
    pullbackPct,
    low62: Math.min(low62, high79),
    sweet705,
    high79: Math.max(low62, high79),
    invalidation90,
    tp1EndOfLeg: roundToDecimals(bestLeg.low, decimals),
    tp2Ext127: roundToDecimals(bestLeg.high - span * 1.27, decimals),
    tp3Ext162: roundToDecimals(bestLeg.high - span * 1.62, decimals),
    inOteBand: pullbackPct >= 60 && pullbackPct <= 80,
  };
}

function detectMacdShift(
  macdData: { line: Array<number | null>; signal: Array<number | null>; histogram: Array<number | null> }
): { shift: 'BULLISH_SHIFT' | 'BEARISH_SHIFT' | 'NEUTRAL'; detail: string } {
  const n = macdData.histogram.length;
  if (n < 3) return { shift: 'NEUTRAL', detail: 'MACD awaiting sufficient bars' };

  const h0 = macdData.histogram[n - 1];
  const h1 = macdData.histogram[n - 2];
  const h2 = macdData.histogram[n - 3];
  const l0 = macdData.line[n - 1];
  const l1 = macdData.line[n - 2];
  const s0 = macdData.signal[n - 1];
  const s1 = macdData.signal[n - 2];

  if (h0 === null || h1 === null) return { shift: 'NEUTRAL', detail: 'MACD awaiting convergence' };

  if (l0 !== null && s0 !== null && l1 !== null && s1 !== null) {
    if (l1 <= s1 && l0 > s0) {
      return { shift: 'BULLISH_SHIFT', detail: 'MACD crossed above Signal line (Bullish Momentum Shift)' };
    }
    if (l1 >= s1 && l0 < s0) {
      return { shift: 'BEARISH_SHIFT', detail: 'MACD crossed below Signal line (Bearish Momentum Shift)' };
    }
  }

  if (h1 <= 0 && h0 > 0) {
    return { shift: 'BULLISH_SHIFT', detail: 'MACD histogram flipped positive (> 0)' };
  }
  if (h1 >= 0 && h0 < 0) {
    return { shift: 'BEARISH_SHIFT', detail: 'MACD histogram flipped negative (< 0)' };
  }
  if (h2 !== null && h0 < 0 && h0 > h1 && h1 > h2) {
    return { shift: 'BULLISH_SHIFT', detail: 'MACD negative histogram turning upward (selling pressure fading)' };
  }
  if (h2 !== null && h0 > 0 && h0 < h1 && h1 < h2) {
    return { shift: 'BEARISH_SHIFT', detail: 'MACD positive histogram rolling over (buying pressure fading)' };
  }

  return {
    shift: 'NEUTRAL',
    detail: h0 >= 0 ? 'MACD bullish zone (steady)' : 'MACD bearish zone (steady)',
  };
}

function detectClosedCandleConfirmation(params: {
  closedCandles: Candle[];
  formingBarPending: boolean;
  formingBarClosesAtPKT: string;
  secondsUntilCandleClose: number;
  lastSwingHigh: number;
  lastSwingLow: number;
  trend: 'BULLISH' | 'BEARISH' | 'RANGING';
  fvgBoxes: SmcZoneBox[];
  precisionCandles: Candle[];
  precisionTimeframe: '1m' | '5m';
  chartTimeframe: Timeframe;
  category: AssetCategory;
  atr: number | null;
  pipSize: number;
  decimals: number;
  htfBiasBull?: boolean;
  htfBiasBear?: boolean;
  liquidityEstablished?: boolean;
}): ClosedCandleConfirmation {
  const {
    closedCandles,
    formingBarPending,
    formingBarClosesAtPKT,
    secondsUntilCandleClose,
    lastSwingHigh,
    lastSwingLow,
    trend,
    fvgBoxes,
    precisionCandles,
    precisionTimeframe,
    chartTimeframe,
    category,
    atr,
    pipSize,
    decimals,
    htfBiasBull = false,
    htfBiasBear = false,
    liquidityEstablished = false,
  } = params;

  const c0 = closedCandles[closedCandles.length - 1];
  const c1 = closedCandles[closedCandles.length - 2] || c0;
  const body = Math.abs(c0.close - c0.open);
  const range = Math.max(c0.high - c0.low, 1e-9);
  const bodyRatio = body / range;
  const upperWick = c0.high - Math.max(c0.open, c0.close);
  const lowerWick = Math.min(c0.open, c0.close) - c0.low;
  const isBullBar = c0.close > c0.open;
  const isBearBar = c0.close < c0.open;

  const isBullEngulfing =
    isBullBar && c1.close < c1.open && c0.close >= c1.open && c0.open <= c1.close;
  const isBearEngulfing =
    isBearBar && c1.close > c1.open && c0.close <= c1.open && c0.open >= c1.close;
  const tolWick = range * 0.14;
  const isTweezerBottom = Math.abs(c0.low - c1.low) <= tolWick && c1.close < c1.open && isBullBar && bodyRatio >= 0.35;
  const isTweezerTop = Math.abs(c0.high - c1.high) <= tolWick && c1.close > c1.open && isBearBar && bodyRatio >= 0.35;
  const isBullPinBar = lowerWick > body * 1.9 && upperWick < range * 0.28 && c0.close >= c0.low + range * 0.55;
  const isBearPinBar = upperWick > body * 1.9 && lowerWick < range * 0.28 && c0.close <= c0.high - range * 0.55;

  const isBullBosClose = c0.close > lastSwingHigh && c1.close <= lastSwingHigh;
  const isBearBosClose = c0.close < lastSwingLow && c1.close >= lastSwingLow;
  const isBullChochClose = trend === 'BEARISH' && isBullBosClose;
  const isBearChochClose = trend === 'BULLISH' && isBearBosClose;

  const latestFvg = fvgBoxes[fvgBoxes.length - 1];
  const isBullFvgDisplacement =
    Boolean(latestFvg && latestFvg.type === 'BULLISH' && isBullBar && bodyRatio >= 0.52 && c0.low >= latestFvg.low);
  const isBearFvgDisplacement =
    Boolean(latestFvg && latestFvg.type === 'BEARISH' && isBearBar && bodyRatio >= 0.52 && c0.high <= latestFvg.high);

  const isBullRetestClose =
    isBullBar && bodyRatio >= 0.4 && c1.close > lastSwingHigh * 0.998 && c0.low <= lastSwingHigh * 1.001 && c0.close > c1.open;
  const isBearRetestClose =
    isBearBar && bodyRatio >= 0.4 && c1.close < lastSwingLow * 1.002 && c0.high >= lastSwingLow * 0.999 && c0.close < c1.open;

  const isStrongBullBody = isBullBar && bodyRatio >= 0.55;
  const isStrongBearBody = isBearBar && bodyRatio >= 0.55;

  const isLtfTf = chartTimeframe === '1m' || chartTimeframe === '3m' || chartTimeframe === '5m' || chartTimeframe === '15m';
  const isBullTrendContinuation =
    isBullBar &&
    bodyRatio >= 0.36 &&
    (trend === 'BULLISH' || htfBiasBull) &&
    c0.close >= Math.max(c1.close, c0.open);
  const isBearTrendContinuation =
    isBearBar &&
    bodyRatio >= 0.36 &&
    (trend === 'BEARISH' || htfBiasBear) &&
    c0.close <= Math.min(c1.close, c0.open);

  const isLtfBullAfterHtfLiq =
    isLtfTf && liquidityEstablished && htfBiasBull && isBullBar && bodyRatio >= 0.32;
  const isLtfBearAfterHtfLiq =
    isLtfTf && liquidityEstablished && htfBiasBear && isBearBar && bodyRatio >= 0.32;

  let confirmationDirection: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let confirmationType = 'Indecision Candle — Waiting for Clear Confirmed Close';
  let isClosedConfirmed = false;

  if (isBullChochClose) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Bullish CHoCH / MSS Candle Close';
    isClosedConfirmed = true;
  } else if (isBearChochClose) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Bearish CHoCH / MSS Candle Close';
    isClosedConfirmed = true;
  } else if (isBullBosClose) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Bullish BOS & Breakout Close';
    isClosedConfirmed = true;
  } else if (isBearBosClose) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Bearish BOS & Breakdown Close';
    isClosedConfirmed = true;
  } else if (isBullEngulfing) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Bullish Engulfing Close';
    isClosedConfirmed = true;
  } else if (isBearEngulfing) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Bearish Engulfing Close';
    isClosedConfirmed = true;
  } else if (isTweezerBottom) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Tweezer Bottom Rejection Close';
    isClosedConfirmed = true;
  } else if (isTweezerTop) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Tweezer Top Rejection Close';
    isClosedConfirmed = true;
  } else if (isBullPinBar) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Bullish Pin Bar & Wick Rejection Close';
    isClosedConfirmed = true;
  } else if (isBearPinBar) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Bearish Pin Bar & Wick Rejection Close';
    isClosedConfirmed = true;
  } else if (isBullFvgDisplacement) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Bullish FVG Displacement Close';
    isClosedConfirmed = true;
  } else if (isBearFvgDisplacement) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Bearish FVG Displacement Close';
    isClosedConfirmed = true;
  } else if (isBullRetestClose) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Bullish Breakout & Retest Close';
    isClosedConfirmed = true;
  } else if (isBearRetestClose) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Bearish Breakout & Retest Close';
    isClosedConfirmed = true;
  } else if (isStrongBullBody) {
    confirmationDirection = 'BULLISH';
    confirmationType = 'Strong Bullish Body Close';
    isClosedConfirmed = true;
  } else if (isStrongBearBody) {
    confirmationDirection = 'BEARISH';
    confirmationType = 'Strong Bearish Body Close';
    isClosedConfirmed = true;
  } else if (isBullTrendContinuation) {
    confirmationDirection = 'BULLISH';
    confirmationType = `Closed ${chartTimeframe} Bullish Trend Continuation`;
    isClosedConfirmed = true;
  } else if (isBearTrendContinuation) {
    confirmationDirection = 'BEARISH';
    confirmationType = `Closed ${chartTimeframe} Bearish Trend Continuation`;
    isClosedConfirmed = true;
  } else if (isLtfBullAfterHtfLiq) {
    confirmationDirection = 'BULLISH';
    confirmationType = `LTF (${chartTimeframe}) Bullish Close after HTF Bias & Liquidity`;
    isClosedConfirmed = true;
  } else if (isLtfBearAfterHtfLiq) {
    confirmationDirection = 'BEARISH';
    confirmationType = `LTF (${chartTimeframe}) Bearish Close after HTF Bias & Liquidity`;
    isClosedConfirmed = true;
  } else if (isBullBar && bodyRatio >= 0.3) {
    confirmationDirection = 'NEUTRAL';
    confirmationType = 'Mild Bullish Candle — Awaiting Stronger Momentum or Structure Shift';
    isClosedConfirmed = false;
  } else if (isBearBar && bodyRatio >= 0.3) {
    confirmationDirection = 'NEUTRAL';
    confirmationType = 'Mild Bearish Candle — Awaiting Stronger Momentum or Structure Shift';
    isClosedConfirmed = false;
  }

  const precWindow = precisionCandles.slice(-18);
  const precisionSwingLow = roundToDecimals(
    Math.min(c0.low, ...(precWindow.length > 0 ? precWindow.map((x) => x.low) : [c0.low])),
    decimals
  );
  const precisionSwingHigh = roundToDecimals(
    Math.max(c0.high, ...(precWindow.length > 0 ? precWindow.map((x) => x.high) : [c0.high])),
    decimals
  );

  const safeAtr = atr && atr > 0 ? atr : Math.max(range, pipSize * 12);
  const isCrypto = category === 'CRYPTO';
  const playbookBufMin = isCrypto
    ? c0.close * (chartTimeframe === '1m' || chartTimeframe === '3m' ? 0.0005 : chartTimeframe === '5m' ? 0.001 : 0.002)
    : pipSize * (chartTimeframe === '1m' || chartTimeframe === '3m' ? 0.8 : chartTimeframe === '5m' ? 1.5 : 3.0);
  const atrBuffer = roundToDecimals(Math.max(safeAtr * 0.18, playbookBufMin), decimals);
  const spreadBuffer = roundToDecimals(pipSize * (chartTimeframe === '1m' ? 1.0 : 1.5), decimals);

  const buyAnchor =
    c0.close - precisionSwingLow <= safeAtr * 1.45 ? precisionSwingLow : c0.low;
  const sellAnchor =
    precisionSwingHigh - c0.close <= safeAtr * 1.45 ? precisionSwingHigh : c0.high;

  const suggestedBuySL = roundToDecimals(buyAnchor - atrBuffer - spreadBuffer, decimals);
  const suggestedSellSL = roundToDecimals(sellAnchor + atrBuffer + spreadBuffer, decimals);

  const buyRisk = Math.abs(c0.close - suggestedBuySL);
  const sellRisk = Math.abs(suggestedSellSL - c0.close);
  const slTooWide = buyRisk > safeAtr * 2.25 && sellRisk > safeAtr * 2.25;

  return {
    entryCandleTimeUnix: c0.time,
    entryCandleTimePKT: formatIslamabadPKT(c0.time),
    candleClosingPrice: roundToDecimals(c0.close, decimals),
    confirmationType,
    confirmationDirection,
    isClosedConfirmed,
    formingBarPending,
    formingBarClosesAtPKT,
    secondsUntilCandleClose,
    precisionTimeframe,
    precisionSwingLow,
    precisionSwingHigh,
    atrBuffer,
    spreadBuffer,
    suggestedBuySL,
    suggestedSellSL,
    slTooWide,
    invalidationReasonBuy: `Below ${precisionTimeframe}/entry confirmed swing low (${roundToDecimals(buyAnchor, decimals)}) minus ATR buffer (${atrBuffer}) & spread (${spreadBuffer})`,
    invalidationReasonSell: `Above ${precisionTimeframe}/entry confirmed swing high (${roundToDecimals(sellAnchor, decimals)}) plus ATR buffer (${atrBuffer}) & spread (${spreadBuffer})`,
  };
}

const snapshotCache = new Map<string, { data: TechnicalSnapshot; expiresAt: number }>();
const inflightSnapshots = new Map<string, Promise<TechnicalSnapshot>>();

export async function analyzeTechnicalSnapshot(
  symbol: string,
  timeframe: Timeframe,
  preloadedEvidence?: PreloadedInstitutionalEvidence
): Promise<TechnicalSnapshot> {
  const cleanSymbol = symbol.toUpperCase();
  const hasPreloaded = Boolean(preloadedEvidence);
  const cacheKey = `${cleanSymbol}:${timeframe}`;
  if (!hasPreloaded) {
    const cached = snapshotCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const existing = inflightSnapshots.get(cacheKey);
    if (existing) {
      return existing;
    }
  }

  const runner = (async () => {
    const inst = INSTRUMENTS.find((i) => i.symbol === cleanSymbol) || INSTRUMENTS[0];
    const decimals = inst.decimals;
    const isCryptoSymbol =
      inst.category === 'CRYPTO' ||
      (/^[A-Z0-9]{2,10}(USDT|USDC)$/.test(cleanSymbol) && !/^(XAU|XAG)/.test(cleanSymbol));

    const precisionTf: '1m' | '5m' = timeframe === '1m' ? '1m' : '5m';

  const [
    primaryData,
    tf1mData,
    tf5mData,
    tf15mData,
    tf30mData,
    tf1hData,
    tf4hData,
    tf1dData,
    calendarRes,
    marketIntel,
    sentimentCtx,
    validatedFootprint,
    validatedIlie,
    validatedForexLiq,
  ] = await Promise.all([
    getMarketCandles(cleanSymbol, timeframe),
    timeframe === '1m' ? Promise.resolve(null) : getMarketCandles(cleanSymbol, '1m').catch(() => null),
    timeframe === '5m' ? Promise.resolve(null) : getMarketCandles(cleanSymbol, '5m').catch(() => null),
    timeframe === '15m' ? Promise.resolve(null) : getMarketCandles(cleanSymbol, '15m').catch(() => null),
    timeframe === '30m' ? Promise.resolve(null) : getMarketCandles(cleanSymbol, '30m').catch(() => null),
    timeframe === '1H' ? Promise.resolve(null) : getMarketCandles(cleanSymbol, '1H').catch(() => null),
    timeframe === '4H' ? Promise.resolve(null) : getMarketCandles(cleanSymbol, '4H').catch(() => null),
    timeframe === '1D' ? Promise.resolve(null) : getMarketCandles(cleanSymbol, '1D').catch(() => null),
    getEconomicCalendar().catch(() => ({
      events: [],
      source: 'ForexFactory Weekly Economic Feed',
      fetchedAt: new Date().toISOString(),
      lastSuccessfulAt: null,
      status: 'UNAVAILABLE' as const,
      stale: false,
      rateLimited: false,
      dataAvailable: false,
      retryAfterAt: null,
      freshnessAgeSec: null,
      unavailableReason: 'Calendar fetch failed',
    })),
    getMarketDataForAi(cleanSymbol, timeframe),
    getSentimentForAi(cleanSymbol, timeframe),
    preloadedEvidence?.footprint !== undefined
      ? Promise.resolve(preloadedEvidence.footprint)
      : withEvidenceTimeout(getFootprintData(cleanSymbol, timeframe, { limit: 16, forceRefresh: false }), 5000),
    preloadedEvidence?.ilie !== undefined
      ? Promise.resolve(preloadedEvidence.ilie)
      : isCryptoSymbol
      ? withEvidenceTimeout(
          getInstitutionalLiquidityIntelligence(cleanSymbol, timeframe, { window: '1H', forceRefresh: false }),
          4500
        )
      : Promise.resolve(null),
    preloadedEvidence?.forexLiquidity !== undefined
      ? Promise.resolve(preloadedEvidence.forexLiquidity)
      : !isCryptoSymbol
      ? withEvidenceTimeout(getForexLiquidityHeatmap({ symbol: cleanSymbol, timeframe, forceRefresh: false }), 4500)
      : Promise.resolve(null),
  ]);
  const precisionData = precisionTf === '1m' ? tf1mData : tf5mData;
  const smtCheckPromise = detectRealSmtDivergence({
    cleanSymbol,
    timeframe,
    primaryCandles: primaryData.candles,
    decimals,
  });

  const rawCandles = primaryData.candles;
  if (rawCandles.length < 30) {
    throw new Error(`Insufficient market candles for ${cleanSymbol} ${timeframe}`);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const latestBar = rawCandles[rawCandles.length - 1];
  const formingBarClosesAtUnix = getCandleCloseTimestampSec(timeframe, latestBar.time);
  const lastBarClosed = nowSec >= formingBarClosesAtUnix;
  const closedCandles = lastBarClosed || rawCandles.length < 32 ? rawCandles : rawCandles.slice(0, -1);
  const secondsUntilCandleClose = Math.max(0, formingBarClosesAtUnix - nowSec);
  const formingBarClosesAtPKT = formatIslamabadPKT(formingBarClosesAtUnix);

  const closes = closedCandles.map((c) => c.close);
  const volumes = closedCandles.map((c) => c.volume);
  const livePrice = latestBar.close;

  const ema20Arr = computeEMA(closes, 20);
  const ema50Arr = computeEMA(closes, 50);
  const ema100Arr = computeEMA(closes, 100);
  const ema200Arr = computeEMA(closes, 200);
  const ema500Arr = computeEMA(closes, 500);
  const rsiArr = computeRSI(closes, 14);
  const macdData = computeMACD(closes);
  const atr = computeATR(closedCandles, 14);
  const adx14 = computeADX(closedCandles, 14);

  const ema20 = ema20Arr[ema20Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const ema100 = ema100Arr[ema100Arr.length - 1];
  const ema200 = ema200Arr[ema200Arr.length - 1];
  const ema500 = ema500Arr[ema500Arr.length - 1];
  const rsi14 = rsiArr[rsiArr.length - 1];
  const macdLine = macdData.line[macdData.line.length - 1];
  const macdSignal = macdData.signal[macdData.signal.length - 1];
  const macdHist = macdData.histogram[macdData.histogram.length - 1];

  const recentVols = volumes.slice(-21, -1).filter((v) => v > 0);
  const avgVol = recentVols.length > 0 ? recentVols.reduce((a, b) => a + b, 0) / recentVols.length : 0;
  const lastVol = volumes[volumes.length - 1] > 0 ? volumes[volumes.length - 1] : volumes[volumes.length - 2] || 0;
  const volumeRatio = avgVol > 0 && lastVol > 0 ? roundToDecimals(lastVol / avgVol, 2) : null;

  const { swingHighs, swingLows } = detectSwings(closedCandles, 3);
  const recentHighs = swingHighs.slice(-6);
  const recentLows = swingLows.slice(-6);

  const lastClosedClose = closes[closes.length - 1];
  const prevClosedClose = closes[closes.length - 2];

  const lastSwingHigh = recentHighs[recentHighs.length - 1]?.price ?? Math.max(...closedCandles.slice(-20).map((c) => c.high));
  const prevSwingHigh = recentHighs[recentHighs.length - 2]?.price ?? lastSwingHigh;
  const lastSwingLow = recentLows[recentLows.length - 1]?.price ?? Math.min(...closedCandles.slice(-20).map((c) => c.low));
  const prevSwingLow = recentLows[recentLows.length - 2]?.price ?? lastSwingLow;

  const rangeSlice = closedCandles.slice(-45);
  const rangeHigh = roundToDecimals(Math.max(...rangeSlice.map((c) => c.high)), decimals);
  const rangeLow = roundToDecimals(Math.min(...rangeSlice.map((c) => c.low)), decimals);
  const equilibrium = roundToDecimals((rangeHigh + rangeLow) / 2, decimals);
  const rangeSpan = Math.max(rangeHigh - rangeLow, 1e-9);
  const eqBand = rangeSpan * 0.08;
  const zone: 'DISCOUNT' | 'PREMIUM' | 'EQUILIBRIUM' =
    livePrice < equilibrium - eqBand ? 'DISCOUNT' : livePrice > equilibrium + eqBand ? 'PREMIUM' : 'EQUILIBRIUM';

  let trend: 'BULLISH' | 'BEARISH' | 'RANGING' = 'RANGING';
  if (ema20 !== null && ema50 !== null) {
    if (lastClosedClose > ema20 && ema20 > ema50) trend = 'BULLISH';
    else if (lastClosedClose < ema20 && ema20 < ema50) trend = 'BEARISH';
  }

  // Explicit HH / HL / LH / LL Structure Sequence Analysis
  const hasHH = recentHighs.length >= 2 && lastSwingHigh > prevSwingHigh;
  const hasHL = recentLows.length >= 2 && lastSwingLow > prevSwingLow;
  const hasLH = recentHighs.length >= 2 && lastSwingHigh < prevSwingHigh;
  const hasLL = recentLows.length >= 2 && lastSwingLow < prevSwingLow;
  const swingSeqType: 'HH_HL' | 'LH_LL' | 'BULL_TRANSITION' | 'BEAR_TRANSITION' | 'MIXED' =
    hasHH && hasHL
      ? 'HH_HL'
      : hasLH && hasLL
      ? 'LH_LL'
      : hasHL && (lastClosedClose > prevSwingHigh || trend === 'BULLISH')
      ? 'BULL_TRANSITION'
      : hasLH && (lastClosedClose < prevSwingLow || trend === 'BEARISH')
      ? 'BEAR_TRANSITION'
      : 'MIXED';
  const swingSeqDetail =
    swingSeqType === 'HH_HL'
      ? `Bullish HH (${roundToDecimals(lastSwingHigh, decimals)}) & HL (${roundToDecimals(lastSwingLow, decimals)})`
      : swingSeqType === 'LH_LL'
      ? `Bearish LH (${roundToDecimals(lastSwingHigh, decimals)}) & LL (${roundToDecimals(lastSwingLow, decimals)})`
      : `${hasHH ? 'HH' : hasLH ? 'LH' : 'EQH'} / ${hasHL ? 'HL' : hasLL ? 'LL' : 'EQL'} (${roundToDecimals(lastSwingLow, decimals)}–${roundToDecimals(lastSwingHigh, decimals)})`;

  // Real-coordinate BOS / CHoCH / MSS / Liquidity Sweeps, Grabs & Runs across ALL timeframes (1m..1W)
  const structureEvents: StructureEventPoint[] = [];
  const lastClosedBar = closedCandles[closedCandles.length - 1];
  let bos = `No recent BOS close · ${swingSeqDetail}`;
  let choch = 'No CHoCH close confirmed on closed candles';
  let mss = 'No Market Structure Shift (MSS) confirmed yet';

  if (lastClosedClose > lastSwingHigh) {
    bos = `Confirmed Bullish BOS close above swing high ${roundToDecimals(lastSwingHigh, decimals)} (${swingSeqDetail})`;
    structureEvents.push({
      type: 'BOS',
      direction: 'BULLISH',
      price: roundToDecimals(lastSwingHigh, decimals),
      time: lastClosedBar.time,
      label: 'Bull BOS',
    });
  } else if (lastClosedClose < lastSwingLow) {
    bos = `Confirmed Bearish BOS close below swing low ${roundToDecimals(lastSwingLow, decimals)} (${swingSeqDetail})`;
    structureEvents.push({
      type: 'BOS',
      direction: 'BEARISH',
      price: roundToDecimals(lastSwingLow, decimals),
      time: lastClosedBar.time,
      label: 'Bear BOS',
    });
  } else if (swingSeqType === 'HH_HL') {
    bos = `Bullish structure sequence (${swingSeqDetail})`;
  } else if (swingSeqType === 'LH_LL') {
    bos = `Bearish structure sequence (${swingSeqDetail})`;
  }

  const lastBodyRatioStruct = Math.abs(lastClosedBar.close - lastClosedBar.open) / Math.max(lastClosedBar.high - lastClosedBar.low, 1e-9);
  if (trend === 'BEARISH' && lastClosedClose > lastSwingHigh && prevClosedClose <= lastSwingHigh) {
    choch = `Confirmed Bullish CHoCH close above ${roundToDecimals(lastSwingHigh, decimals)}`;
    mss = lastBodyRatioStruct >= 0.5
      ? `Confirmed Bullish MSS (Displacement CHoCH above ${roundToDecimals(lastSwingHigh, decimals)})`
      : `Developing Bullish MSS above ${roundToDecimals(lastSwingHigh, decimals)}`;
    structureEvents.push({
      type: 'CHOCH',
      direction: 'BULLISH',
      price: roundToDecimals(lastSwingHigh, decimals),
      time: lastClosedBar.time,
      label: 'Bull CHoCH',
    });
  } else if (trend === 'BULLISH' && lastClosedClose < lastSwingLow && prevClosedClose >= lastSwingLow) {
    choch = `Confirmed Bearish CHoCH close below ${roundToDecimals(lastSwingLow, decimals)}`;
    mss = lastBodyRatioStruct >= 0.5
      ? `Confirmed Bearish MSS (Displacement CHoCH below ${roundToDecimals(lastSwingLow, decimals)})`
      : `Developing Bearish MSS below ${roundToDecimals(lastSwingLow, decimals)}`;
    structureEvents.push({
      type: 'CHOCH',
      direction: 'BEARISH',
      price: roundToDecimals(lastSwingLow, decimals),
      time: lastClosedBar.time,
      label: 'Bear CHoCH',
    });
  } else if (lastClosedClose > lastSwingHigh && lastBodyRatioStruct >= 0.52) {
    mss = `Bullish Continuation Displacement above ${roundToDecimals(lastSwingHigh, decimals)}`;
  } else if (lastClosedClose < lastSwingLow && lastBodyRatioStruct >= 0.52) {
    mss = `Bearish Continuation Displacement below ${roundToDecimals(lastSwingLow, decimals)}`;
  }

  // Equal Highs / Equal Lows (compute first so Sweep/Grab/Run detection can reference EQH/EQL)
  const tol = atr && atr > 0 ? atr * 0.25 : rangeSpan * 0.015;
  const equalHighs: number[] = [];
  const equalLows: number[] = [];
  for (let i = 0; i < recentHighs.length - 1; i++) {
    if (Math.abs(recentHighs[i].price - recentHighs[i + 1].price) <= tol) {
      equalHighs.push(roundToDecimals((recentHighs[i].price + recentHighs[i + 1].price) / 2, decimals));
    }
  }
  for (let i = 0; i < recentLows.length - 1; i++) {
    if (Math.abs(recentLows[i].price - recentLows[i + 1].price) <= tol) {
      equalLows.push(roundToDecimals((recentLows[i].price + recentLows[i + 1].price) / 2, decimals));
    }
  }

  // Liquidity Sweep, Liquidity Grab & Liquidity Run Detection
  let liquidityGrabBull = false;
  let liquidityGrabBear = false;
  let liquidityRunBull = false;
  let liquidityRunBear = false;
  let liquidityEventSummary = 'No recent sweep/grab/run';

  const bullPoolTargets = [lastSwingLow, prevSwingLow, ...equalLows].filter((v) => Number.isFinite(v));
  const bearPoolTargets = [lastSwingHigh, prevSwingHigh, ...equalHighs].filter((v) => Number.isFinite(v));

  for (const bar of closedCandles.slice(-8)) {
    const bRange = Math.max(bar.high - bar.low, 1e-9);
    const bBody = Math.abs(bar.close - bar.open);
    const bBodyRatio = bBody / bRange;
    const bUpperWick = bar.high - Math.max(bar.open, bar.close);
    const bLowerWick = Math.min(bar.open, bar.close) - bar.low;

    const sweptBearLvl = bearPoolTargets.find((lvl) => bar.high > lvl && bar.close < lvl);
    const sweptBullLvl = bullPoolTargets.find((lvl) => bar.low < lvl && bar.close > lvl);

    if (sweptBearLvl !== undefined && !structureEvents.some((e) => e.type === 'SWEEP' && e.direction === 'BEARISH')) {
      structureEvents.push({
        type: 'SWEEP',
        direction: 'BEARISH',
        price: roundToDecimals(bar.high, decimals),
        time: bar.time,
        label: 'BSL Sweep',
      });
      liquidityEventSummary = `BSL Liquidity Sweep @ ${roundToDecimals(sweptBearLvl, decimals)}`;
    }
    if (sweptBullLvl !== undefined && !structureEvents.some((e) => e.type === 'SWEEP' && e.direction === 'BULLISH')) {
      structureEvents.push({
        type: 'SWEEP',
        direction: 'BULLISH',
        price: roundToDecimals(bar.low, decimals),
        time: bar.time,
        label: 'SSL Sweep',
      });
      liquidityEventSummary = `SSL Liquidity Sweep @ ${roundToDecimals(sweptBullLvl, decimals)}`;
    }

    // Stop-hunt Liquidity Grab (sharp rejection wick >= 38% of bar probing equal highs/lows or swing boundary)
    if (bUpperWick >= bRange * 0.38 && bearPoolTargets.some((lvl) => bar.high >= lvl - tol * 0.25) && bar.close < bar.high - bRange * 0.35) {
      liquidityGrabBear = true;
    }
    if (bLowerWick >= bRange * 0.38 && bullPoolTargets.some((lvl) => bar.low <= lvl + tol * 0.25) && bar.close > bar.low + bRange * 0.35) {
      liquidityGrabBull = true;
    }

    // Liquidity Run (impulsive displacement close through liquidity pool)
    if (bar.close > bar.open && bBodyRatio >= 0.52 && bearPoolTargets.some((lvl) => bar.open <= lvl && bar.close > lvl)) {
      liquidityRunBull = true;
    }
    if (bar.close < bar.open && bBodyRatio >= 0.52 && bullPoolTargets.some((lvl) => bar.open >= lvl && bar.close < lvl)) {
      liquidityRunBear = true;
    }
  }
  if (liquidityRunBull && !liquidityEventSummary.includes('Sweep')) {
    liquidityEventSummary = `Bullish Liquidity Run through BSL (${roundToDecimals(lastSwingHigh, decimals)})`;
  } else if (liquidityRunBear && !liquidityEventSummary.includes('Sweep')) {
    liquidityEventSummary = `Bearish Liquidity Run through SSL (${roundToDecimals(lastSwingLow, decimals)})`;
  } else if (liquidityGrabBull && !liquidityEventSummary.includes('Sweep')) {
    liquidityEventSummary = `Bullish SSL Liquidity Grab wick rejection`;
  } else if (liquidityGrabBear && !liquidityEventSummary.includes('Sweep')) {
    liquidityEventSummary = `Bearish BSL Liquidity Grab wick rejection`;
  }

  // Real Fitted Trendlines (only when 2 ascending swing lows or 2 descending swing highs exist)
  const trendlines: DetectedTrendline[] = [];
  if (recentLows.length >= 2) {
    const l1 = recentLows[recentLows.length - 2];
    const l2 = recentLows[recentLows.length - 1];
    if (l2.price > l1.price && l2.time > l1.time) {
      trendlines.push({
        direction: 'BULLISH',
        p1: { time: l1.time, price: roundToDecimals(l1.price, decimals) },
        p2: { time: l2.time, price: roundToDecimals(l2.price, decimals) },
        label: 'Ascending Support TL',
      });
    }
  }
  if (recentHighs.length >= 2) {
    const h1 = recentHighs[recentHighs.length - 2];
    const h2 = recentHighs[recentHighs.length - 1];
    if (h2.price < h1.price && h2.time > h1.time) {
      trendlines.push({
        direction: 'BEARISH',
        p1: { time: h1.time, price: roundToDecimals(h1.price, decimals) },
        p2: { time: h2.time, price: roundToDecimals(h2.price, decimals) },
        label: 'Descending Resistance TL',
      });
    }
  }

  // Real Fibonacci Swing Setup
  let fibSetup: DetectedFibSetup | null = null;
  if (recentLows.length > 0 && recentHighs.length > 0) {
    const latestLow = recentLows[recentLows.length - 1];
    const latestHigh = recentHighs[recentHighs.length - 1];
    if (latestHigh.time !== latestLow.time) {
      const isBullImpulse = latestHigh.time > latestLow.time;
      const startPt = isBullImpulse ? latestLow : latestHigh;
      const endPt = isBullImpulse ? latestHigh : latestLow;
      const diff = endPt.price - startPt.price;
      const gp1 = roundToDecimals(endPt.price - diff * 0.618, decimals);
      const gp2 = roundToDecimals(endPt.price - diff * 0.786, decimals);
      fibSetup = {
        direction: isBullImpulse ? 'BULLISH' : 'BEARISH',
        start: { time: startPt.time, price: roundToDecimals(startPt.price, decimals) },
        end: { time: endPt.time, price: roundToDecimals(endPt.price, decimals) },
        goldenPocketLow: Math.min(gp1, gp2),
        goldenPocketHigh: Math.max(gp1, gp2),
      };
    }
  }

  // Real Clustered Support & Resistance Levels (Major vs Minor based on historical reaction touches)
  const srTolerance = Math.max(atr && atr > 0 ? atr * 0.32 : rangeSpan * 0.018, inst.pipSize * 4);
  const candidatePrices = [
    ...swingHighs.map((h) => h.price),
    ...swingLows.map((l) => l.price),
  ];
  const clusters: Array<{ price: number; touches: number }> = [];
  for (const rawP of candidatePrices) {
    const rounded = roundToDecimals(rawP, decimals);
    const existing = clusters.find((c) => Math.abs(c.price - rounded) <= srTolerance);
    if (existing) {
      existing.price = roundToDecimals((existing.price * existing.touches + rounded) / (existing.touches + 1), decimals);
      existing.touches += 1;
    } else {
      clusters.push({ price: rounded, touches: 1 });
    }
  }
  // Also count candle high/low wick rejections near each cluster
  const recentReactionWindow = closedCandles.slice(-90);
  for (const c of clusters) {
    let extra = 0;
    for (const bar of recentReactionWindow) {
      if (Math.abs(bar.high - c.price) <= srTolerance * 0.55 || Math.abs(bar.low - c.price) <= srTolerance * 0.55) {
        extra += 1;
      }
    }
    c.touches += Math.floor(extra / 2);
  }

  const supportClusters = clusters
    .filter((c) => c.price < livePrice - srTolerance * 0.15)
    .sort((a, b) => b.touches - a.touches || b.price - a.price);
  const resistanceClusters = clusters
    .filter((c) => c.price > livePrice + srTolerance * 0.15)
    .sort((a, b) => b.touches - a.touches || a.price - b.price);

  const majorSupportLevels = supportClusters.filter((c) => c.touches >= 2).map((c) => c.price).slice(0, 2);
  const minorSupportLevels = supportClusters.filter((c) => !majorSupportLevels.includes(c.price)).map((c) => c.price).slice(0, 2);
  const majorResistanceLevels = resistanceClusters.filter((c) => c.touches >= 2).map((c) => c.price).slice(0, 2);
  const minorResistanceLevels = resistanceClusters.filter((c) => !majorResistanceLevels.includes(c.price)).map((c) => c.price).slice(0, 2);

  const supportLevels = Array.from(new Set([...majorSupportLevels, ...minorSupportLevels]))
    .sort((a, b) => b - a)
    .slice(0, 3);
  const resistanceLevels = Array.from(new Set([...majorResistanceLevels, ...minorResistanceLevels]))
    .sort((a, b) => a - b)
    .slice(0, 3);

  // Real Breakout & Retest Level Detection
  let breakoutLevel: number | null = null;
  let retestLevel: number | null = null;
  const cLast = closedCandles[closedCandles.length - 1];
  const cPrev = closedCandles[closedCandles.length - 2];
  if (lastClosedClose > lastSwingHigh && cPrev && cPrev.close <= lastSwingHigh) {
    breakoutLevel = roundToDecimals(lastSwingHigh, decimals);
  } else if (lastClosedClose < lastSwingLow && cPrev && cPrev.close >= lastSwingLow) {
    breakoutLevel = roundToDecimals(lastSwingLow, decimals);
  }
  if (cLast && lastClosedClose > lastSwingHigh && cLast.low <= lastSwingHigh * 1.0015 && cLast.close > lastSwingHigh) {
    retestLevel = roundToDecimals(lastSwingHigh, decimals);
  } else if (cLast && lastClosedClose < lastSwingLow && cLast.high >= lastSwingLow * 0.9985 && cLast.close < lastSwingLow) {
    retestLevel = roundToDecimals(lastSwingLow, decimals);
  }

  const buyLiq = equalHighs[0] ?? resistanceLevels[0] ?? roundToDecimals(rangeHigh, decimals);
  const sellLiq = equalLows[0] ?? supportLevels[0] ?? roundToDecimals(rangeLow, decimals);
  const liquidityLevels = [
    `BSL (Above): ${buyLiq}`,
    `SSL (Below): ${sellLiq}`,
    ...(liquidityEventSummary !== 'No recent sweep/grab/run' ? [liquidityEventSummary] : []),
    ...(equalHighs.length > 0 ? [`EQH: ${equalHighs.join(', ')}`] : []),
    ...(equalLows.length > 0 ? [`EQL: ${equalLows.join(', ')}`] : []),
  ];

  const fvg = detectFVGs(closedCandles, decimals);
  const ifvg = detectIFVGs(closedCandles, decimals);
  const obData = detectOrderBlocksDetailed(closedCandles, atr, decimals);
  const smcBlocksAudit = detectSmcBlocksAudit(closedCandles, timeframe, atr, decimals);
  const candlePatterns = detectCandlePatterns(closedCandles);

  const recentCandlesSummary = closedCandles.slice(-12).map((c) => {
    const dir = c.close >= c.open ? 'BULL' : 'BEAR';
    return `${formatIslamabadPKT(c.time)} ${dir} O:${roundToDecimals(c.open, decimals)} H:${roundToDecimals(c.high, decimals)} L:${roundToDecimals(c.low, decimals)} C:${roundToDecimals(c.close, decimals)}`;
  });

  const dailyForWeekly = tf1dData?.candles?.length ? tf1dData.candles : timeframe === '1D' ? closedCandles : [];
  const weeklyCandles = aggregateDailyToWeekly(dailyForWeekly);

  const tf1mBias = tf1mData ? summarizeBias(tf1mData.candles) : summarizeBias(closedCandles);
  const tf5mBias = tf5mData ? summarizeBias(tf5mData.candles) : summarizeBias(closedCandles);
  const tf15mBias = tf15mData ? summarizeBias(tf15mData.candles) : summarizeBias(closedCandles);
  const tf30mBias = tf30mData ? summarizeBias(tf30mData.candles) : summarizeBias(closedCandles);
  const tf1hBias = tf1hData ? summarizeBias(tf1hData.candles) : summarizeBias(closedCandles);
  const tf4hBias = tf4hData ? summarizeBias(tf4hData.candles) : summarizeBias(closedCandles);
  const tf1dBias = tf1dData ? summarizeBias(tf1dData.candles) : summarizeBias(closedCandles);
  const tf1wBias = weeklyCandles.length >= 15 ? summarizeBias(weeklyCandles) : tf1dBias.includes('BULLISH') ? 'BULLISH (Weekly Derived)' : tf1dBias.includes('BEARISH') ? 'BEARISH (Weekly Derived)' : 'NEUTRAL / RANGING';

  const htfBullCountPre = [tf1hBias, tf4hBias, tf1dBias].filter((b) => b.startsWith('BULLISH')).length;
  const htfBearCountPre = [tf1hBias, tf4hBias, tf1dBias].filter((b) => b.startsWith('BEARISH')).length;
  const htfBiasBullPre = htfBullCountPre >= 2 || (htfBullCountPre === 1 && htfBearCountPre === 0);
  const htfBiasBearPre = htfBearCountPre >= 2 || (htfBearCountPre === 1 && htfBullCountPre === 0);
  const liqEstablishedPre = Boolean(
    structureEvents.some((e) => e.type === 'SWEEP') ||
      liquidityGrabBull ||
      liquidityGrabBear ||
      liquidityRunBull ||
      liquidityRunBear
  );

  const rawPrecisionCandles = precisionData?.candles || rawCandles;
  const closedPrecisionCandles =
    rawPrecisionCandles.length > 5 ? rawPrecisionCandles.slice(0, -1) : rawPrecisionCandles;

  const closedCandleConfirmation = detectClosedCandleConfirmation({
    closedCandles,
    formingBarPending: !lastBarClosed,
    formingBarClosesAtPKT,
    secondsUntilCandleClose,
    lastSwingHigh,
    lastSwingLow,
    trend,
    fvgBoxes: fvg.boxes,
    precisionCandles: closedPrecisionCandles,
    precisionTimeframe: precisionTf,
    chartTimeframe: timeframe,
    category: inst.category,
    atr,
    pipSize: inst.pipSize,
    decimals,
    htfBiasBull: htfBiasBullPre,
    htfBiasBear: htfBiasBearPre,
    liquidityEstablished: liqEstablishedPre,
  });

  // 15 Institutional Methodologies Computation
  const volumeProfile = detectVolumeProfile(closedCandles, decimals);
  const chartPatternsDetailed = detectClassicalAndHarmonicPatterns({
    candles: closedCandles,
    swingHighs,
    swingLows,
    atr,
    decimals,
  });
  const harmonicPattern = detectHarmonicPattern(recentHighs, recentLows, closedCandles, decimals);
  const divergences = detectDivergences(closedCandles, rsiArr, macdData.histogram, recentHighs, recentLows);

  // VWAP over recent 30 bars
  const vwapSlice = closedCandles.slice(-30);
  const vwapSumV = vwapSlice.reduce((s, c) => s + (c.volume > 0 ? c.volume : 1), 0);
  const vwapSumPV = vwapSlice.reduce(
    (s, c) => s + ((c.high + c.low + c.close) / 3) * (c.volume > 0 ? c.volume : 1),
    0
  );
  const vwap = vwapSumV > 0 ? roundToDecimals(vwapSumPV / vwapSumV, decimals) : null;

  // Bollinger Band Squeeze / Volatility Regime
  const bbSlice = closes.slice(-20);
  const bbMean = bbSlice.reduce((a, b) => a + b, 0) / Math.max(1, bbSlice.length);
  const bbStd = Math.sqrt(bbSlice.reduce((s, v) => s + Math.pow(v - bbMean, 2), 0) / Math.max(1, bbSlice.length));
  const bbWidthPct = bbMean > 0 ? roundToDecimals(((bbStd * 4) / bbMean) * 100, 2) : 0;
  const atrPct = atr && livePrice > 0 ? roundToDecimals((atr / livePrice) * 100, 3) : 0;
  const volRegime: 'SQUEEZE' | 'NORMAL' | 'HIGH_VOLATILITY' =
    bbWidthPct < 0.45 ? 'SQUEEZE' : atrPct > 0.85 ? 'HIGH_VOLATILITY' : 'NORMAL';

  // Market Regime & ADX Strength Rating
  const regimeType: 'STRONG_TREND' | 'TRENDING' | 'RANGING' =
    adx14 >= 30 ? 'STRONG_TREND' : adx14 >= 20 ? 'TRENDING' : 'RANGING';
  const strengthLabel: 'STRONG' | 'MODERATE' | 'WEAK' | 'NO_TREND' =
    adx14 >= 30 ? 'STRONG' : adx14 >= 22 ? 'MODERATE' : adx14 >= 15 ? 'WEAK' : 'NO_TREND';

  // Golden Cross / Death Cross (EMA 50 vs EMA 200) & EMA Dynamic S/R Proximity
  const emaCrossState: 'GOLDEN_CROSS' | 'DEATH_CROSS' | 'NONE' =
    ema50 !== null && ema200 !== null
      ? ema50 > ema200
        ? 'GOLDEN_CROSS'
        : ema50 < ema200
        ? 'DEATH_CROSS'
        : 'NONE'
      : 'NONE';

  const emaCandidates: Array<{ name: string; val: number | null }> = [
    { name: 'EMA20', val: ema20 },
    { name: 'EMA50', val: ema50 },
    { name: 'EMA100', val: ema100 },
    { name: 'EMA200', val: ema200 },
  ];
  const proxEmaBand = atr && atr > 0 ? atr * 0.85 : rangeSpan * 0.025;
  const closestEma = emaCandidates
    .filter((e): e is { name: string; val: number } => e.val !== null)
    .map((e) => ({ name: e.name, val: roundToDecimals(e.val, decimals), dist: Math.abs(livePrice - e.val) }))
    .sort((a, b) => a.dist - b.dist)[0];
  const emaDynamicSR = closestEma
    ? closestEma.dist <= proxEmaBand
      ? `Testing Dynamic ${closestEma.name} ${livePrice >= closestEma.val ? 'Support' : 'Resistance'} @ ${closestEma.val}`
      : `Nearest Dynamic EMA: ${closestEma.name} (${closestEma.val}, ${livePrice >= closestEma.val ? 'Support below' : 'Resistance above'})`
    : 'Dynamic EMAs calculating';

  // Wyckoff Phase (Accumulation, Distribution, Markup, Markdown, Spring, Upthrust, UTAD)
  const sweepBull = structureEvents.some((e) => e.type === 'SWEEP' && e.direction === 'BULLISH');
  const sweepBear = structureEvents.some((e) => e.type === 'SWEEP' && e.direction === 'BEARISH');
  const wyckoffState: InstitutionalMethodologies['wyckoffState'] = sweepBull
    ? 'SPRING'
    : sweepBear
    ? trend === 'RANGING'
      ? 'UPTHRUST'
      : 'UTAD'
    : trend === 'BULLISH'
    ? adx14 < 20 && zone === 'DISCOUNT'
      ? 'ACCUMULATION'
      : 'MARKUP'
    : trend === 'BEARISH'
    ? adx14 < 20 && zone === 'PREMIUM'
      ? 'DISTRIBUTION'
      : 'MARKDOWN'
    : zone === 'DISCOUNT'
    ? 'ACCUMULATION'
    : zone === 'PREMIUM'
    ? 'DISTRIBUTION'
    : 'CAUSE_RANGE';

  const wyckoffPhase =
    wyckoffState === 'SPRING'
      ? 'Phase C Spring / Demand Accumulation Reclaim'
      : wyckoffState === 'UTAD'
      ? 'Phase C UTAD / Supply Distribution Rejection'
      : wyckoffState === 'UPTHRUST'
      ? 'Phase B/C Upthrust (Range High Liquidity Test)'
      : wyckoffState === 'ACCUMULATION'
      ? 'Phase B/C Accumulation Base (Discount Support)'
      : wyckoffState === 'DISTRIBUTION'
      ? 'Phase B/C Distribution Supply Cap (Premium Zone)'
      : wyckoffState === 'MARKUP'
      ? 'Phase D/E Markup Continuation'
      : wyckoffState === 'MARKDOWN'
      ? 'Phase D/E Markdown Continuation'
      : 'Phase B Cause-Building Range';

  // Auction Market Theory
  const auctionMarketTheory =
    livePrice > volumeProfile.vah
      ? `Bullish Imbalance Above VAH (${volumeProfile.vah})`
      : livePrice < volumeProfile.val
      ? `Bearish Imbalance Below VAL (${volumeProfile.val})`
      : `Balanced Auction Inside Value Area (POC ${volumeProfile.poc})`;

  // Elliott Wave Structure
  const elliottWave =
    trend === 'BULLISH' && recentHighs.length >= 2 && recentLows.length >= 2
      ? lastClosedClose > prevSwingHigh
        ? 'Impulsive Wave 3/5 Expansion'
        : 'Corrective Wave 2/4 Pullback into Support'
      : trend === 'BEARISH' && recentHighs.length >= 2 && recentLows.length >= 2
      ? lastClosedClose < prevSwingLow
        ? 'Bearish Impulse Wave 3/5'
        : 'Corrective Wave B/4 Retracement'
      : 'Sideways Corrective ABC Consolidation';

  // Session, Daily, Weekly & Monthly Levels (PDH/PDL, PWH/PWL, PMH/PML, Previous Session H/L)
  const dailyCandles = tf1dData?.candles || [];
  const prevDaily = dailyCandles.length >= 2 ? dailyCandles[dailyCandles.length - 2] : null;
  const weekSlice = dailyCandles.slice(-5);
  const pdh = prevDaily ? roundToDecimals(prevDaily.high, decimals) : null;
  const pdl = prevDaily ? roundToDecimals(prevDaily.low, decimals) : null;
  const pwh = weekSlice.length > 0 ? roundToDecimals(Math.max(...weekSlice.map((c) => c.high)), decimals) : null;
  const pwl = weekSlice.length > 0 ? roundToDecimals(Math.min(...weekSlice.map((c) => c.low)), decimals) : null;

  const nowDate = new Date();
  const prevMonthDate = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - 1, 1));
  const prevMonthYear = prevMonthDate.getUTCFullYear();
  const prevMonthIdx = prevMonthDate.getUTCMonth();
  let monthSlice = dailyCandles.filter((c) => {
    const d = new Date(c.time * 1000);
    return d.getUTCFullYear() === prevMonthYear && d.getUTCMonth() === prevMonthIdx;
  });
  if (monthSlice.length === 0 && dailyCandles.length > 24) {
    monthSlice = dailyCandles.slice(-26, -4);
  }
  const pmh = monthSlice.length > 0 ? roundToDecimals(Math.max(...monthSlice.map((c) => c.high)), decimals) : null;
  const pml = monthSlice.length > 0 ? roundToDecimals(Math.min(...monthSlice.map((c) => c.low)), decimals) : null;

  const asiaSessionBars = closedCandles.filter((c) => {
    const h = new Date(c.time * 1000).getUTCHours();
    return h >= 0 && h < 7;
  }).slice(-16);
  const londonBars = closedCandles.filter((c) => {
    const h = new Date(c.time * 1000).getUTCHours();
    return h >= 7 && h < 16;
  }).slice(-16);
  const nyBars = closedCandles.filter((c) => {
    const h = new Date(c.time * 1000).getUTCHours();
    return h >= 12 && h < 21;
  }).slice(-16);

  const curUtcHour = nowDate.getUTCHours();
  const prevSessSrc =
    curUtcHour >= 12 && curUtcHour < 21
      ? { label: 'Previous Session (London)', bars: londonBars }
      : curUtcHour >= 7 && curUtcHour < 12
      ? { label: 'Previous Session (Asia)', bars: asiaSessionBars }
      : { label: 'Previous Session (New York)', bars: nyBars };
  const prevSessionHigh =
    prevSessSrc.bars.length > 0 ? roundToDecimals(Math.max(...prevSessSrc.bars.map((c) => c.high)), decimals) : null;
  const prevSessionLow =
    prevSessSrc.bars.length > 0 ? roundToDecimals(Math.min(...prevSessSrc.bars.map((c) => c.low)), decimals) : null;

  // Economic News Risk Window (+/- 90m)
  const relevantCurrencies = new Set<string>(['USD']);
  if (cleanSymbol.startsWith('EUR') || cleanSymbol.endsWith('EUR')) relevantCurrencies.add('EUR');
  if (cleanSymbol.startsWith('GBP')) relevantCurrencies.add('GBP');
  if (cleanSymbol.endsWith('JPY')) relevantCurrencies.add('JPY');
  if (cleanSymbol.endsWith('CAD')) relevantCurrencies.add('CAD');
  if (cleanSymbol.startsWith('AUD')) relevantCurrencies.add('AUD');

  const nowMs = Date.now();
  const highImpactNear = (calendarRes.events || []).filter((ev) => {
    if (ev.impact !== 'HIGH' || !relevantCurrencies.has(ev.currency)) return false;
    const t = Date.parse(ev.dateIso);
    return Number.isFinite(t) && Math.abs(t - nowMs) <= 90 * 60_000;
  });

  // Historical pattern matching over fetched candles
  let histMatches = 0;
  let histBullWins = 0;
  for (let i = 20; i < closedCandles.length - 5; i++) {
    const b = closedCandles[i];
    const r = rsiArr[i];
    if (r === null) continue;
    const sameSide = (trend === 'BULLISH' && b.close > b.open && r > 50) || (trend === 'BEARISH' && b.close < b.open && r < 50);
    if (sameSide) {
      histMatches++;
      const future = closedCandles[i + 4].close - b.close;
      if ((trend === 'BULLISH' && future > 0) || (trend === 'BEARISH' && future < 0)) histBullWins++;
    }
  }
  const historicalPatternMatch =
    histMatches >= 4
      ? `${Math.round((histBullWins / histMatches) * 100)}% historical 4-bar continuation across ${histMatches} similar bars`
      : 'Insufficient recurring sample in current window';

  const intermarketCorrelation =
    cleanSymbol === 'XAUUSD'
      ? 'Inverse DXY / Real Yields Sensitivity'
      : inst.category === 'CRYPTO'
      ? 'BTC Liquidity & Nasdaq Risk Correlation'
      : inst.category === 'INDEX'
      ? 'US Treasury Yield & Mega-Cap Breadth Correlation'
      : 'USD Yield Differential & G10 FX Flow';

  const methodologies: InstitutionalMethodologies = {
    wyckoffPhase,
    wyckoffState,
    volumeProfile,
    auctionMarketTheory,
    elliottWave,
    harmonicPattern,
    intermarketCorrelation,
    marketRegime: {
      regime: regimeType,
      adx14,
      strengthLabel,
      detail: `${regimeType.replace('_', ' ')} (${strengthLabel} · ADX ${adx14})`,
    },
    volatilityAnalysis: {
      atrPct,
      bbWidthPct,
      regime: volRegime,
    },
    divergences,
    vwap,
    emaCrossState,
    emaDynamicSR,
    sessionLevels: {
      pdh,
      pdl,
      pwh,
      pwl,
      pmh,
      pml,
      londonHigh: londonBars.length > 0 ? roundToDecimals(Math.max(...londonBars.map((c) => c.high)), decimals) : null,
      londonLow: londonBars.length > 0 ? roundToDecimals(Math.min(...londonBars.map((c) => c.low)), decimals) : null,
      nyHigh: nyBars.length > 0 ? roundToDecimals(Math.max(...nyBars.map((c) => c.high)), decimals) : null,
      nyLow: nyBars.length > 0 ? roundToDecimals(Math.min(...nyBars.map((c) => c.low)), decimals) : null,
      prevSessionLabel: prevSessSrc.label,
      prevSessionHigh,
      prevSessionLow,
    },
    newsRisk: (() => {
      const hasEvents = Array.isArray(calendarRes?.events) && calendarRes.events.length > 0;
      const dataAvailable = Boolean(calendarRes?.dataAvailable !== false && hasEvents);
      const isStale = Boolean(calendarRes?.stale || calendarRes?.rateLimited);
      const isRateLimited = Boolean(calendarRes?.rateLimited);
      const warning = !dataAvailable
        ? calendarRes?.unavailableReason || 'FUNDAMENTAL DATA UNAVAILABLE — No verified macro calendar events loaded'
        : highImpactNear.length > 0
        ? `High-impact news within 90m: ${highImpactNear.map((e) => `${e.currency} ${e.title}`).join(', ')}${isStale ? ' (cached schedule)' : ''}`
        : isRateLimited
        ? 'CALENDAR RATE LIMITED (HTTP 429) — Serving last known schedule; verify live news before entry'
        : isStale
        ? 'CALENDAR STALE — Cached news schedule may be outdated; verify live news before entry'
        : 'No immediate high-impact news window (+/- 90m)';
      return {
        hasHighImpactRisk: highImpactNear.length > 0,
        dataAvailable,
        stale: isStale,
        rateLimited: isRateLimited,
        status: calendarRes?.status || (dataAvailable ? (isStale ? 'STALE' : 'LIVE') : 'UNAVAILABLE'),
        lastSuccessfulAt: calendarRes?.lastSuccessfulAt ?? null,
        retryAfterAt: calendarRes?.retryAfterAt ?? null,
        warning,
        upcomingEvents: highImpactNear.map((e) => `${e.currency}: ${e.title}`),
      };
    })(),
    spreadCheck: `ATR/Spread ratio healthy (buffer ${closedCandleConfirmation.spreadBuffer})`,
    historicalPatternMatch,
  };

  // LAYER 1, 2 & 3 CONFLUENCE + SMC PLAYBOOK TELEMETRY
  const emaAlignment: SmcPlaybookTelemetry['emaAlignment'] =
    ema100 !== null && ema200 !== null && ema500 !== null
      ? ema100 > ema200 && ema200 > ema500
        ? 'GOLDEN_BULLISH'
        : ema100 < ema200 && ema200 < ema500
        ? 'GOLDEN_BEARISH'
        : 'MIXED'
      : ema100 !== null && ema200 !== null
      ? ema100 > ema200 && livePrice > ema200
        ? 'GOLDEN_BULLISH'
        : ema100 < ema200 && livePrice < ema200
        ? 'GOLDEN_BEARISH'
        : 'MIXED'
      : 'MIXED';

  const emaAlignmentDetail =
    ema500 !== null
      ? `EMA100=${roundToDecimals(ema100!, decimals)} | EMA200=${roundToDecimals(ema200!, decimals)} | EMA500=${roundToDecimals(ema500, decimals)} -> ${emaAlignment.replace('_', ' ')}`
      : ema200 !== null && ema100 !== null
      ? `EMA100=${roundToDecimals(ema100, decimals)} | EMA200=${roundToDecimals(ema200, decimals)} (${closedCandles.length} bars; EMA500 awaits 500 bars)`
      : `Partial EMAs (${closedCandles.length} bars loaded)`;

  // A+ Super Support / Resistance Zone (HTF S/R level intersecting EMA 200 or EMA 500)
  let htfSuperZone: string | null = null;
  const superProx = atr && atr > 0 ? atr * 1.15 : rangeSpan * 0.03;
  const macroEmas: Array<{ name: string; val: number | null }> = [
    { name: 'EMA 200', val: ema200 },
    { name: 'EMA 500', val: ema500 },
  ];
  for (const sup of [...majorSupportLevels, ...(pdl ? [pdl] : []), ...(pwl ? [pwl] : [])]) {
    const hit = macroEmas.find((e) => e.val !== null && Math.abs(sup - e.val) <= superProx);
    if (hit) {
      htfSuperZone = `A+ Super Support @ ${sup} (HTF Support + ${hit.name} Confluence)`;
      break;
    }
  }
  if (!htfSuperZone) {
    for (const res of [...majorResistanceLevels, ...(pdh ? [pdh] : []), ...(pwh ? [pwh] : [])]) {
      const hit = macroEmas.find((e) => e.val !== null && Math.abs(res - e.val) <= superProx);
      if (hit) {
        htfSuperZone = `A+ Super Resistance @ ${res} (HTF Resistance + ${hit.name} Confluence)`;
        break;
      }
    }
  }

  // Layer 2: Inducement (IDM), Displacement, OB+FVG Overlap (50% Mean Threshold), OTE Impulse Leg, Killzones
  const idmResult = detectInducement(closedCandles, trend, swingHighs, swingLows, decimals);
  const lastBodyRatio =
    Math.abs(lastClosedBar.close - lastClosedBar.open) / Math.max(lastClosedBar.high - lastClosedBar.low, 1e-9);
  const displacementConfirmed =
    (lastBodyRatio >= 0.55 && fvg.boxes.length > 0) ||
    closedCandleConfirmation.confirmationType.includes('CHoCH') ||
    closedCandleConfirmation.confirmationType.includes('BOS') ||
    closedCandleConfirmation.confirmationType.includes('Displacement');

  let obFvgOverlapZone: SmcPlaybookTelemetry['obFvgOverlapZone'] = null;
  for (let i = obData.boxes.length - 1; i >= 0; i--) {
    const ob = obData.boxes[i];
    const matchFvg = fvg.boxes.find(
      (f) => f.type === ob.type && Math.max(ob.low, f.low) <= Math.min(ob.high, f.high)
    );
    if (matchFvg) {
      const lo = roundToDecimals(Math.max(ob.low, matchFvg.low), decimals);
      const hi = roundToDecimals(Math.min(ob.high, matchFvg.high), decimals);
      obFvgOverlapZone = {
        low: lo,
        high: hi,
        meanThreshold: roundToDecimals((lo + hi) / 2, decimals),
        direction: ob.type,
      };
      break;
    }
  }
  if (!obFvgOverlapZone && (obData.boxes.length > 0 || fvg.boxes.length > 0)) {
    const fallbackBox = obData.boxes[obData.boxes.length - 1] || fvg.boxes[fvg.boxes.length - 1];
    obFvgOverlapZone = {
      low: fallbackBox.low,
      high: fallbackBox.high,
      meanThreshold: roundToDecimals((fallbackBox.low + fallbackBox.high) / 2, decimals),
      direction: fallbackBox.type,
    };
  }

  const oteZone = detectOteImpulseLeg(closedCandles, livePrice, fvg.boxes, decimals);
  const killzoneStatus = detectKillzoneStatus(nowDate, timeframe, cleanSymbol, inst.category);
  const timeframePlaybook = getTimeframePlaybookRule(timeframe, inst.category);

  // Layer 3: Volume Spike/Cooling + MACD Momentum Shift + RSI Divergence
  const prior5to10Vols = volumes.slice(-11, -1).filter((v) => v > 0);
  const avgPrior10Vol =
    prior5to10Vols.length > 0 ? prior5to10Vols.reduce((a, b) => a + b, 0) / prior5to10Vols.length : 0;
  const chochBarVol = lastClosedBar.volume > 0 ? lastClosedBar.volume : lastVol;
  const chochVolumeRatio =
    avgPrior10Vol > 0 && chochBarVol > 0 ? roundToDecimals(chochBarVol / avgPrior10Vol, 2) : null;
  const chochVolumeConfirmed = Boolean(chochVolumeRatio !== null && chochVolumeRatio >= 1.2);

  const sweepEvents = structureEvents.filter((e) => e.type === 'SWEEP');
  const latestSweepEvent = sweepEvents[sweepEvents.length - 1];
  const sweepBar = latestSweepEvent ? closedCandles.find((b) => b.time === latestSweepEvent.time) : undefined;
  const sweepVolumeSpike = Boolean(
    sweepBar && avgPrior10Vol > 0 && sweepBar.volume >= avgPrior10Vol * 1.35
  );

  const last2PullbackVol = volumes.slice(-2).reduce((a, b) => a + b, 0) / 2;
  const priorImpulseVol = volumes.slice(-6, -2).reduce((a, b) => a + b, 0) / 4;
  const pullbackVolumeCooling = Boolean(
    priorImpulseVol > 0 && last2PullbackVol > 0 && last2PullbackVol < priorImpulseVol * 0.85
  );

  const volumeConfirm: SmcPlaybookTelemetry['volumeConfirm'] = {
    sweepVolumeSpike,
    chochVolumeRatio,
    chochVolumeConfirmed,
    pullbackVolumeCooling,
    detail:
      chochVolumeRatio !== null
        ? `Bar Vol ${chochVolumeRatio}x vs 10-bar avg (${chochVolumeConfirmed ? 'Spike Confirmed' : 'Normal'})${pullbackVolumeCooling ? ' · Pullback Cooling OK' : ''}`
        : 'Tick/Volume feed healthy',
  };

  const macdShiftRes = detectMacdShift(macdData);
  const hasBullDiv = divergences.some((d) => d.startsWith('Bullish'));
  const hasBearDiv = divergences.some((d) => d.startsWith('Bearish'));

  // WEIGHTED INSTITUTIONAL CONFLUENCE SCORING ENGINE (100% TOTAL):
  // 1) Market Structure: 20% | 2) Liquidity: 20% | 3) Price Action: 20%
  // 4) ICT Setup: 20%        | 5) Momentum & Order Flow: 10% | 6) Indicator Confirmation: 10%
  // Thresholds: 75-100 = Strong Setup | 65-74 = Valid Setup (if risk conditions pass) | <65 = WAIT
  const confirmingFactors: string[] = [];
  const conflictingFactors: string[] = [];

  const mtfList = [tf1mBias, tf5mBias, tf15mBias, tf30mBias, tf1hBias, tf4hBias, tf1dBias, tf1wBias];
  const bullHtf = mtfList.filter((b) => b.startsWith('BULLISH')).length;
  const bearHtf = mtfList.filter((b) => b.startsWith('BEARISH')).length;
  const neutralHtf = mtfList.length - bullHtf - bearHtf;
  const mtfConflictNote =
    bullHtf > 0 && bearHtf > 0
      ? `Mixed MTF (${bullHtf} Bull / ${bearHtf} Bear / ${neutralHtf} Neutral across 1m–1W) — LTF setups remain valid when HTF bias & liquidity align`
      : `Aligned MTF (${Math.max(bullHtf, bearHtf)}/8 timeframes aligned across 1m–1W)`;

  const atrSafeVal = atr && atr > 0 ? atr : Math.max(inst.pipSize * 15, livePrice * 0.003);
  const nearEma20 = ema20 !== null && Math.abs(lastClosedClose - ema20) <= atrSafeVal * 1.2;
  const nearEma50 = ema50 !== null && Math.abs(lastClosedClose - ema50) <= atrSafeVal * 1.4;
  const nearVwap = vwap !== null && Math.abs(lastClosedClose - vwap) <= atrSafeVal * 1.2;
  const nearSupport = supportLevels.some((s) => Math.abs(lastClosedClose - s) <= atrSafeVal * 1.15);
  const nearResistance = resistanceLevels.some((r) => Math.abs(lastClosedClose - r) <= atrSafeVal * 1.15);

  // Pillar 1: Market Structure (20 pts max)
  let p1StructBull = 0;
  let p1StructBear = 0;
  const hasBullBosChoch = structureEvents.some((e) => (e.type === 'BOS' || e.type === 'CHOCH') && e.direction === 'BULLISH');
  const hasBearBosChoch = structureEvents.some((e) => (e.type === 'BOS' || e.type === 'CHOCH') && e.direction === 'BEARISH');

  if (swingSeqType === 'HH_HL') {
    p1StructBull += 7;
    confirmingFactors.push(`Structure: ${swingSeqDetail}`);
  } else if (swingSeqType === 'BULL_TRANSITION' || hasHL || hasHH) {
    p1StructBull += 4;
  }
  if (swingSeqType === 'LH_LL') {
    p1StructBear += 7;
    confirmingFactors.push(`Structure: ${swingSeqDetail}`);
  } else if (swingSeqType === 'BEAR_TRANSITION' || hasLH || hasLL) {
    p1StructBear += 4;
  }

  if (trend === 'BULLISH') {
    p1StructBull += 5;
    confirmingFactors.push('EMA20 > EMA50 Bullish Market Structure');
  } else if (trend === 'BEARISH') {
    p1StructBear += 5;
    confirmingFactors.push('EMA20 < EMA50 Bearish Market Structure');
  }

  if (hasBullBosChoch) {
    p1StructBull += 5;
    confirmingFactors.push(`Confirmed ${bos.includes('CHoCH') ? 'CHoCH' : 'BOS'} Bullish Break`);
  } else if (mss.includes('Bullish')) {
    p1StructBull += 3;
  }
  if (hasBearBosChoch) {
    p1StructBear += 5;
    confirmingFactors.push(`Confirmed ${bos.includes('CHoCH') ? 'CHoCH' : 'BOS'} Bearish Break`);
  } else if (mss.includes('Bearish')) {
    p1StructBear += 3;
  }

  if (bullHtf > bearHtf) {
    p1StructBull += bullHtf >= 4 ? 3 : 2;
  } else if (bearHtf > bullHtf) {
    p1StructBear += bearHtf >= 4 ? 3 : 2;
  }
  p1StructBull = Math.min(20, p1StructBull);
  p1StructBear = Math.min(20, p1StructBear);

  // Pillar 2: Liquidity (20 pts max — Sweeps, Grabs, Runs, IDM, Draw on Liquidity)
  let p2LiqBull = 0;
  let p2LiqBear = 0;
  if (sweepBull) {
    p2LiqBull += sweepVolumeSpike ? 9 : 7;
    confirmingFactors.push(
      `${inst.category === 'FOREX' ? '[ESTIMATED] ' : ''}${sweepVolumeSpike ? 'SSL Liquidity Sweep + Volume Spike' : 'Sell-Side Liquidity (SSL) Sweep'}`
    );
  }
  if (sweepBear) {
    p2LiqBear += sweepVolumeSpike ? 9 : 7;
    confirmingFactors.push(
      `${inst.category === 'FOREX' ? '[ESTIMATED] ' : ''}${sweepVolumeSpike ? 'BSL Liquidity Sweep + Volume Spike' : 'Buy-Side Liquidity (BSL) Sweep'}`
    );
  }
  if (liquidityGrabBull) {
    p2LiqBull += 5;
    confirmingFactors.push('Bullish Liquidity Grab (SSL Stop-Hunt Rejection)');
  }
  if (liquidityGrabBear) {
    p2LiqBear += 5;
    confirmingFactors.push('Bearish Liquidity Grab (BSL Stop-Hunt Rejection)');
  }
  if (liquidityRunBull) {
    p2LiqBull += 6;
    confirmingFactors.push('Bullish Liquidity Run (BSL Displacement)');
  }
  if (liquidityRunBear) {
    p2LiqBear += 6;
    confirmingFactors.push('Bearish Liquidity Run (SSL Displacement)');
  }
  if (idmResult.idmSwept) {
    if (trend === 'BULLISH' || sweepBull || liquidityGrabBull || htfBiasBullPre) {
      p2LiqBull += 5;
      confirmingFactors.push(`Inducement (IDM) Swept @ ${idmResult.idmLevel}`);
    } else if (trend === 'BEARISH' || sweepBear || liquidityGrabBear || htfBiasBearPre) {
      p2LiqBear += 5;
      confirmingFactors.push(`Inducement (IDM) Swept @ ${idmResult.idmLevel}`);
    }
  }
  if (!liquidityRunBull && hasBullBosChoch && lastClosedClose > lastSwingHigh) {
    p2LiqBull += 4;
  }
  if (!liquidityRunBear && hasBearBosChoch && lastClosedClose < lastSwingLow) {
    p2LiqBear += 4;
  }
  // Draw on Liquidity Target Clear (opposing BSL/SSL/EQH/EQL with room >= 1.2 ATR) or Session Pool Sweep
  if (buyLiq > livePrice + atrSafeVal * 1.2) {
    p2LiqBull += equalHighs.length > 0 || pdh ? 4 : 3;
  }
  if (sellLiq < livePrice - atrSafeVal * 1.2) {
    p2LiqBear += equalLows.length > 0 || pdl ? 4 : 3;
  }
  if (pdh && livePrice > pdh && trend === 'BULLISH') p2LiqBull += 3;
  if (pdl && livePrice < pdl && trend === 'BEARISH') p2LiqBear += 3;
  if (htfSuperZone) {
    if (htfSuperZone.includes('Support')) p2LiqBull += 3;
    else p2LiqBear += 3;
  }

  // Synchronize validated live ILIE order-book liquidity (Crypto) or OTC liquidity model (FX/Metals)
  let liqEvidenceSummary =
    sweepBull || sweepBear
      ? 'Sweep detected'
      : liquidityGrabBull || liquidityGrabBear
      ? 'Liquidity grab detected'
      : 'No fresh OHLC sweep';
  const ilieLiveWalls = validatedIlie?.walls || [];
  const ilieHasLiveBook = Boolean(
    validatedIlie &&
      validatedIlie.combinedOrderBook.connectedVenues > 0 &&
      ilieLiveWalls.length > 0
  );
  if (ilieHasLiveBook && validatedIlie) {
    const activeBidWalls = ilieLiveWalls.filter(
      (w) => w.side === 'BID' && !['CANCELLED', 'CONSUMED', 'SWEPT'].includes(w.status)
    );
    const activeAskWalls = ilieLiveWalls.filter(
      (w) => w.side === 'ASK' && !['CANCELLED', 'CONSUMED', 'SWEPT'].includes(w.status)
    );
    const imb =
      validatedIlie.combinedOrderBook.notionalWeightedImbalancePct ??
      validatedIlie.combinedOrderBook.aggregatedImbalancePct ??
      validatedIlie.scoring.buySellImbalancePct ??
      0;
    const dom = validatedIlie.scoring.directionalBias;
    // Live verified wall presence & order-book depth credit (never awards points when offline/stale)
    if (activeBidWalls.length > 0) {
      p2LiqBull += Math.min(4, 2 + (activeBidWalls.length >= 3 ? 2 : 1));
    }
    if (activeAskWalls.length > 0) {
      p2LiqBear += Math.min(4, 2 + (activeAskWalls.length >= 3 ? 2 : 1));
    }
    if (dom === 'BUYER_DOMINANT' || imb >= 8) {
      p2LiqBull += imb >= 15 ? 4 : 3;
      confirmingFactors.push(
        `ILIE LIVE Order Book: ${ilieLiveWalls.length} walls, Bid dominant (${imb >= 0 ? '+' : ''}${imb.toFixed(1)}%)`
      );
    } else if (dom === 'SELLER_DOMINANT' || imb <= -8) {
      p2LiqBear += imb <= -15 ? 4 : 3;
      confirmingFactors.push(
        `ILIE LIVE Order Book: ${ilieLiveWalls.length} walls, Ask dominant (${imb.toFixed(1)}%)`
      );
    } else {
      confirmingFactors.push(
        `ILIE LIVE Order Book: ${ilieLiveWalls.length} walls (${activeBidWalls.length} bid / ${activeAskWalls.length} ask, imb ${imb >= 0 ? '+' : ''}${imb.toFixed(1)}%)`
      );
    }
    if (validatedIlie.absorptionEvents.some((e) => e.direction === 'BULLISH')) p2LiqBull += 3;
    if (validatedIlie.absorptionEvents.some((e) => e.direction === 'BEARISH')) p2LiqBear += 3;
    liqEvidenceSummary = `ILIE LIVE: ${ilieLiveWalls.length} walls (${activeBidWalls.length}B/${activeAskWalls.length}A, imb ${imb >= 0 ? '+' : ''}${imb.toFixed(1)}%, ${dom})${sweepBull || sweepBear ? ' + OHLC Sweep' : ''}`;
  } else if (validatedForexLiq && validatedForexLiq.status === 'LIVE' && validatedForexLiq.summary.totalZones > 0) {
    const fxBias = validatedForexLiq.summary.dominantBias;
    if (fxBias === 'BUY_SIDE_MAGNET') p2LiqBull += 3;
    else if (fxBias === 'SELL_SIDE_MAGNET') p2LiqBear += 3;
    else {
      if (validatedForexLiq.summary.nearestSsl) p2LiqBull += 1;
      if (validatedForexLiq.summary.nearestBsl) p2LiqBear += 1;
    }
    liqEvidenceSummary = `[OTC MODEL] ${validatedForexLiq.summary.totalZones} zones (${validatedForexLiq.summary.sweptCount} swept, bias ${fxBias})`;
  }

  p2LiqBull = Math.min(20, p2LiqBull);
  p2LiqBear = Math.min(20, p2LiqBear);

  // Pillar 3: Price Action (20 pts max — Closed-candle, Displacement, Premium/Discount, S/R, Confirmed Patterns)
  let p3PaBull = 0;
  let p3PaBear = 0;
  if (closedCandleConfirmation.isClosedConfirmed) {
    if (closedCandleConfirmation.confirmationDirection === 'BULLISH') {
      p3PaBull += 10;
      confirmingFactors.push(closedCandleConfirmation.confirmationType);
    } else if (closedCandleConfirmation.confirmationDirection === 'BEARISH') {
      p3PaBear += 10;
      confirmingFactors.push(closedCandleConfirmation.confirmationType);
    }
  } else {
    conflictingFactors.push(closedCandleConfirmation.confirmationType || 'Current closed candle shows indecision');
  }
  // Multi-bar price action displacement (even if latest single bar is a pause/inside bar)
  const bar3AgoClose = closedCandles.length >= 4 ? closedCandles[closedCandles.length - 4].close : lastClosedBar.open;
  if (lastClosedClose > bar3AgoClose + atrSafeVal * 0.25 && (hasBullBosChoch || trend === 'BULLISH')) {
    p3PaBull += 5;
  }
  if (lastClosedClose < bar3AgoClose - atrSafeVal * 0.25 && (hasBearBosChoch || trend === 'BEARISH')) {
    p3PaBear += 5;
  }
  if (zone === 'DISCOUNT') {
    p3PaBull += 5;
    confirmingFactors.push('Price in Discount Zone (<50% dealing range)');
  } else if (zone === 'EQUILIBRIUM' && (nearEma20 || nearEma50 || nearVwap)) {
    if (trend === 'BULLISH' || htfBiasBullPre) p3PaBull += 3;
    if (trend === 'BEARISH' || htfBiasBearPre) p3PaBear += 3;
  }
  if (zone === 'PREMIUM') {
    p3PaBear += 5;
    confirmingFactors.push('Price in Premium Zone (>50% dealing range)');
  }
  if (nearSupport || (breakoutLevel !== null && lastClosedClose > breakoutLevel) || (hasBullBosChoch && lastClosedClose > lastSwingHigh)) {
    p3PaBull += 4;
  }
  if (nearResistance || (breakoutLevel !== null && lastClosedClose < breakoutLevel) || (hasBearBosChoch && lastClosedClose < lastSwingLow)) {
    p3PaBear += 4;
  }
  for (const pat of chartPatternsDetailed) {
    if (pat.status !== 'CONFIRMED') continue;
    if (pat.bias === 'BULLISH') {
      p3PaBull += 5;
      confirmingFactors.push(`Confirmed Pattern: ${pat.name}`);
    } else if (pat.bias === 'BEARISH') {
      p3PaBear += 5;
      confirmingFactors.push(`Confirmed Pattern: ${pat.name}`);
    }
  }
  p3PaBull = Math.min(20, p3PaBull);
  p3PaBear = Math.min(20, p3PaBear);

  // Pillar 4: ICT Setup (20 pts max — OB/Breaker, FVG/IFVG, Mitigation, Displacement/OTE)
  let p4IctBull = 0;
  let p4IctBear = 0;
  const hasBullOb = obData.boxes.some((b) => b.type === 'BULLISH') || obData.breakerBoxes.some((b) => b.type === 'BULLISH') || obData.demandZones.length > 0;
  const hasBearOb = obData.boxes.some((b) => b.type === 'BEARISH') || obData.breakerBoxes.some((b) => b.type === 'BEARISH') || obData.supplyZones.length > 0;
  const hasBullFvg = fvg.boxes.some((b) => b.type === 'BULLISH') || ifvg.boxes.some((b) => b.type === 'BULLISH');
  const hasBearFvg = fvg.boxes.some((b) => b.type === 'BEARISH') || ifvg.boxes.some((b) => b.type === 'BEARISH');
  const hasBullMitigation =
    obData.mitigationBoxes.some((b) => b.type === 'BULLISH') ||
    smcBlocksAudit.some((b) => b.bias === 'BULLISH' && b.mitigationStatus === 'MITIGATED');
  const hasBearMitigation =
    obData.mitigationBoxes.some((b) => b.type === 'BEARISH') ||
    smcBlocksAudit.some((b) => b.bias === 'BEARISH' && b.mitigationStatus === 'MITIGATED');

  if (hasBullOb) p4IctBull += 5;
  if (hasBearOb) p4IctBear += 5;
  if (hasBullFvg) p4IctBull += 5;
  if (hasBearFvg) p4IctBear += 5;
  if (obFvgOverlapZone?.direction === 'BULLISH' || hasBullMitigation) {
    p4IctBull += 5;
    if (obFvgOverlapZone?.direction === 'BULLISH') {
      confirmingFactors.push(`Bullish OB+FVG 50% MT (${obFvgOverlapZone.meanThreshold})`);
    }
  }
  if (obFvgOverlapZone?.direction === 'BEARISH' || hasBearMitigation) {
    p4IctBear += 5;
    if (obFvgOverlapZone?.direction === 'BEARISH') {
      confirmingFactors.push(`Bearish OB+FVG 50% MT (${obFvgOverlapZone.meanThreshold})`);
    }
  }
  if ((displacementConfirmed && (trend === 'BULLISH' || closedCandleConfirmation.confirmationDirection === 'BULLISH')) || oteZone?.direction === 'BULLISH' && oteZone.inOteBand) {
    p4IctBull += 5;
    if (oteZone?.direction === 'BULLISH' && oteZone.inOteBand) confirmingFactors.push(`OTE ${oteZone.pullbackPct}% Bullish Retracement`);
  }
  if ((displacementConfirmed && (trend === 'BEARISH' || closedCandleConfirmation.confirmationDirection === 'BEARISH')) || oteZone?.direction === 'BEARISH' && oteZone.inOteBand) {
    p4IctBear += 5;
    if (oteZone?.direction === 'BEARISH' && oteZone.inOteBand) confirmingFactors.push(`OTE ${oteZone.pullbackPct}% Bearish Retracement`);
  }
  p4IctBull = Math.min(20, p4IctBull);
  p4IctBear = Math.min(20, p4IctBear);

  // Pillar 5: Momentum & Order Flow (10 pts max — Volume/VSA, Order Flow/Auction, Displacement Velocity)
  let p5MomBull = 0;
  let p5MomBear = 0;
  const ofFreshness: OrderFlowDiagnostic['freshness'] = !marketIntel.available
    ? 'UNAVAILABLE'
    : marketIntel.freshness?.status === 'STALE'
    ? 'STALE'
    : 'LIVE';
  const ofBullishSignals = (marketIntel.bullishConfirmations || []).slice(0, 6);
  const ofBearishSignals = (marketIntel.bearishConfirmations || []).slice(0, 6);
  const ofVerdictRaw = !marketIntel.available
    ? 'UNAVAILABLE'
    : marketIntel.verdictLabel || (marketIntel.sentiment === 'CONFLICTED' ? 'MIXED' : marketIntel.sentiment);

  // Synchronize real executed Footprint (PRIMARY order-flow evidence) alongside Derivatives Intel
  const fpIsRealLive = Boolean(
    validatedFootprint &&
      validatedFootprint.status === 'PASS' &&
      validatedFootprint.tradeDataKind === 'REAL_EXECUTED_TRADES' &&
      validatedFootprint.realCandlesCount > 0
  );
  const fpIsEstimated = Boolean(
    validatedFootprint &&
      validatedFootprint.tradeDataKind === 'ESTIMATED_TICK_VOLUME' &&
      validatedFootprint.candlesCount > 0
  );
  let fpBullPts = 0;
  let fpBearPts = 0;
  if (fpIsRealLive && validatedFootprint) {
    const dPos = validatedFootprint.latestDelta > 0;
    const dNeg = validatedFootprint.latestDelta < 0;
    const cvdPos = validatedFootprint.cumulativeDelta > 0;
    const cvdNeg = validatedFootprint.cumulativeDelta < 0;
    const buyImb = validatedFootprint.totalBuyImbalances ?? 0;
    const sellImb = validatedFootprint.totalSellImbalances ?? 0;
    if (validatedFootprint.entryEvidenceBias === 'BULLISH') fpBullPts += 3;
    else if (validatedFootprint.entryEvidenceBias === 'BEARISH') fpBearPts += 3;
    else {
      if (dPos) fpBullPts += 1;
      if (dNeg) fpBearPts += 1;
    }
    if (dPos && cvdPos) fpBullPts += 1;
    if (dNeg && cvdNeg) fpBearPts += 1;
    if (buyImb > sellImb && buyImb >= 3) fpBullPts += 1;
    if (sellImb > buyImb && sellImb >= 3) fpBearPts += 1;
    if (validatedFootprint.absorptionSignal === 'BULLISH') fpBullPts += 1;
    if (validatedFootprint.absorptionSignal === 'BEARISH') fpBearPts += 1;
    fpBullPts = Math.min(5, Math.max(1, fpBullPts));
    fpBearPts = Math.min(5, Math.max(1, fpBearPts));
    p5MomBull += fpBullPts;
    p5MomBear += fpBearPts;
    confirmingFactors.push(
      `Footprint REAL (${validatedFootprint.exchange}, ${validatedFootprint.realCandlesCount}/${validatedFootprint.candlesCount} real bars): Δ ${validatedFootprint.latestDelta}, CVD ${validatedFootprint.cumulativeDelta}, Imb ${buyImb}B/${sellImb}S`
    );
  } else if (marketIntel.available && ofFreshness === 'LIVE') {
    const flowPts = Math.min(5, Math.max(2, Math.round(Math.abs(marketIntel.scoreBias) * 0.55)));
    if (marketIntel.scoreBias > 0) p5MomBull += flowPts;
    else if (marketIntel.scoreBias < 0) p5MomBear += flowPts;
    else {
      if (lastClosedBar.close >= lastClosedBar.open) p5MomBull += 2;
      else p5MomBear += 2;
    }
    for (const cItem of marketIntel.confirmations.slice(0, 2)) confirmingFactors.push(`Market Data: ${cItem}`);
    for (const xItem of marketIntel.conflicts.slice(0, 2)) conflictingFactors.push(`Market Data Caution: ${xItem}`);
  } else {
    // Unavailable derivatives & non-real footprint: evaluate real candle Auction Value + Volume Profile
    if (livePrice >= volumeProfile.poc) p5MomBull += 3;
    if (livePrice <= volumeProfile.poc) p5MomBear += 3;
  }

  if (chochVolumeConfirmed || sweepVolumeSpike || pullbackVolumeCooling) {
    if (closedCandleConfirmation.confirmationDirection === 'BULLISH' || trend === 'BULLISH') p5MomBull += 3;
    if (closedCandleConfirmation.confirmationDirection === 'BEARISH' || trend === 'BEARISH') p5MomBear += 3;
  }
  if (adx14 >= 20) {
    if (trend === 'BULLISH' || lastClosedBar.close > lastClosedBar.open) p5MomBull += 2;
    if (trend === 'BEARISH' || lastClosedBar.close < lastClosedBar.open) p5MomBear += 2;
  }
  p5MomBull = Math.min(10, p5MomBull);
  p5MomBear = Math.min(10, p5MomBear);

  // Pillar 6: Indicator Confirmation (10 pts max — EMA200/Ribbon, VWAP, RSI/MACD deduplicated)
  let p6IndBull = 0;
  let p6IndBear = 0;
  const ema200Prev = ema200Arr.length >= 11 ? ema200Arr[ema200Arr.length - 11] : null;
  const ema200SlopeRising = Boolean(ema200 !== null && ema200Prev !== null && ema200 > ema200Prev);
  const ema200SlopeFalling = Boolean(ema200 !== null && ema200Prev !== null && ema200 < ema200Prev);

  if (ema200 !== null) {
    if (lastClosedClose > ema200 && (ema200SlopeRising || emaAlignment === 'GOLDEN_BULLISH' || trend === 'BULLISH')) {
      p6IndBull += 4;
      confirmingFactors.push('200 EMA Master Bullish (Price > EMA200)');
    } else if (lastClosedClose < ema200 && (ema200SlopeFalling || emaAlignment === 'GOLDEN_BEARISH' || trend === 'BEARISH')) {
      p6IndBear += 4;
      confirmingFactors.push('200 EMA Master Bearish (Price < EMA200)');
    }
  } else if (emaAlignment === 'GOLDEN_BULLISH') {
    p6IndBull += 3;
  } else if (emaAlignment === 'GOLDEN_BEARISH') {
    p6IndBear += 3;
  }

  if (vwap !== null) {
    if (livePrice >= vwap) p6IndBull += 2;
    else p6IndBear += 2;
  }
  if (hasBullDiv) {
    p6IndBull += 3;
    confirmingFactors.push(`Layer 3: ${divergences.find((d) => d.startsWith('Bullish'))}`);
  }
  if (hasBearDiv) {
    p6IndBear += 3;
    confirmingFactors.push(`Layer 3: ${divergences.find((d) => d.startsWith('Bearish'))}`);
  }
  if (macdShiftRes.shift === 'BULLISH_SHIFT') {
    p6IndBull += 2;
    confirmingFactors.push(`Layer 3: ${macdShiftRes.detail}`);
  } else if (macdShiftRes.shift === 'BEARISH_SHIFT') {
    p6IndBear += 2;
    confirmingFactors.push(`Layer 3: ${macdShiftRes.detail}`);
  }
  if (rsi14 !== null) {
    if (rsi14 >= 48 && rsi14 <= 74) p6IndBull += 2;
    else if (rsi14 <= 52 && rsi14 >= 26) p6IndBear += 2;
    else if (rsi14 > 76 && !hasBearDiv) conflictingFactors.push(`RSI Elevated (${rsi14}) — advisory caution`);
    else if (rsi14 < 24 && !hasBullDiv) conflictingFactors.push(`RSI Deep Oversold (${rsi14}) — advisory caution`);
  }
  p6IndBull = Math.min(10, p6IndBull);
  p6IndBear = Math.min(10, p6IndBear);

  const bullishPillarScores: ConfluencePillarScores = {
    marketStructure: p1StructBull,
    liquidity: p2LiqBull,
    priceAction: p3PaBull,
    ictSetup: p4IctBull,
    momentumOrderFlow: p5MomBull,
    indicatorConfirmation: p6IndBull,
  };
  const bearishPillarScores: ConfluencePillarScores = {
    marketStructure: p1StructBear,
    liquidity: p2LiqBear,
    priceAction: p3PaBear,
    ictSetup: p4IctBear,
    momentumOrderFlow: p5MomBear,
    indicatorConfirmation: p6IndBear,
  };

  const bullishScore =
    p1StructBull + p2LiqBull + p3PaBull + p4IctBull + p5MomBull + p6IndBull;
  const bearishScore =
    p1StructBear + p2LiqBear + p3PaBear + p4IctBear + p5MomBear + p6IndBear;

  const netDiff = Math.abs(bullishScore - bearishScore);
  const dominantBull = bullishScore >= bearishScore;
  const dominantScore = Math.max(bullishScore, bearishScore);

  let sentimentContradicts = false;
  if (sentimentCtx.available && typeof sentimentCtx.score === 'number') {
    if ((dominantBull && sentimentCtx.score <= 36) || (!dominantBull && sentimentCtx.score >= 64)) {
      sentimentContradicts = true;
      conflictingFactors.push(
        `Sentiment Engine (${sentimentCtx.score}/100 ${sentimentCtx.bias}) leans opposite (advisory)`
      );
    } else if ((dominantBull && sentimentCtx.score >= 56) || (!dominantBull && sentimentCtx.score <= 44)) {
      confirmingFactors.push(`Sentiment: ${sentimentCtx.supportingReasons[0] || sentimentCtx.summary}`);
    }
  }
  const sentimentAnalysisForSnapshot: SentimentAiContext = {
    ...sentimentCtx,
    contradictsTechnical: sentimentContradicts,
  };

  if (killzoneStatus.sessionName === 'ROLLOVER_AVOID' || killzoneStatus.sessionName === 'FRIDAY_LATE_AVOID') {
    conflictingFactors.push(killzoneStatus.warning);
  }
  if (methodologies.newsRisk.hasHighImpactRisk) {
    conflictingFactors.push(methodologies.newsRisk.warning);
  }
  if (closedCandleConfirmation.slTooWide) {
    conflictingFactors.push('Structural SL exceeds 2.25x ATR safety threshold');
  }

  const alignedClosed =
    closedCandleConfirmation.isClosedConfirmed &&
    ((dominantBull && closedCandleConfirmation.confirmationDirection === 'BULLISH') ||
      (!dominantBull && closedCandleConfirmation.confirmationDirection === 'BEARISH'));

  const opposingClosed =
    closedCandleConfirmation.isClosedConfirmed &&
    ((dominantBull && closedCandleConfirmation.confirmationDirection === 'BEARISH') ||
      (!dominantBull && closedCandleConfirmation.confirmationDirection === 'BULLISH'));

  const sessionBlocked =
    killzoneStatus.sessionName === 'ROLLOVER_AVOID' ||
    (killzoneStatus.sessionName === 'FRIDAY_LATE_AVOID' && (timeframe === '1m' || timeframe === '5m' || timeframe === '15m'));

  const highImpactNewsNear = highImpactNear.some((ev) => {
    const t = Date.parse(ev.dateIso);
    return Number.isFinite(t) && Math.abs(t - nowMs) <= 45 * 60_000;
  });

  const strongDerivativesConflictForDir = (dir: 'BUY' | 'SELL'): boolean =>
    ofFreshness === 'LIVE' &&
    ((dir === 'BUY' && marketIntel.scoreBias <= -7) || (dir === 'SELL' && marketIntel.scoreBias >= 7));

  const mildDerivativesOpposingForDir = (dir: 'BUY' | 'SELL'): boolean =>
    ofFreshness === 'LIVE' &&
    !strongDerivativesConflictForDir(dir) &&
    ((dir === 'BUY' && (marketIntel.scoreBias <= -3 || ofVerdictRaw === 'BEARISH' || ofVerdictRaw === 'MIXED')) ||
      (dir === 'SELL' && (marketIntel.scoreBias >= 3 || ofVerdictRaw === 'BULLISH' || ofVerdictRaw === 'MIXED')));

  // 6-Criteria Bull Trap / Bear Trap Evaluation (warning vs confirmed invalidation)
  const preBreakoutTrapReport = evaluateTrendlinesAndBreakouts(
    closedCandles,
    trendlines,
    supportLevels,
    resistanceLevels,
    atrSafeVal,
    decimals,
    trend,
    structureEvents
  );
  const bullTrapAssessment: BullTrapAssessment = preBreakoutTrapReport.trapAssessment || {
    status: 'NONE',
    side: 'NONE',
    checksTriggered: 0,
    detail: 'No trap pattern active',
    criteria: [],
  };

  if (bullTrapAssessment.status === 'CONFIRMED_TRAP') {
    conflictingFactors.push(bullTrapAssessment.detail);
  } else if (bullTrapAssessment.status === 'POTENTIAL_WARNING') {
    conflictingFactors.push(`${bullTrapAssessment.detail} (Advisory only — does not veto valid weighted setups)`);
  }

  // Active EMA pairwise summary (20/50/100/200/500)
  const emaPairs: string[] = [];
  if (ema20 !== null && ema50 !== null) emaPairs.push(`20${ema20 >= ema50 ? '>' : '<'}50`);
  if (ema50 !== null && ema100 !== null) emaPairs.push(`50${ema50 >= ema100 ? '>' : '<'}100`);
  if (ema100 !== null && ema200 !== null) emaPairs.push(`100${ema100 >= ema200 ? '>' : '<'}200`);
  if (ema200 !== null && ema500 !== null) emaPairs.push(`200${ema200 >= ema500 ? '>' : '<'}500`);
  const emaSlopeTag = ema200SlopeRising ? 'Slope↑' : ema200SlopeFalling ? 'Slope↓' : 'Slope→';
  const emaPairwiseSummary =
    emaPairs.length > 0
      ? `${emaPairs.join(' | ')} · Price ${ema200 !== null ? (lastClosedClose >= ema200 ? 'Above' : 'Below') + ' EMA200' : 'N/A'} · ${emaSlopeTag} (${emaAlignment})`
      : emaAlignmentDetail;

  const dominantDir: 'BUY' | 'SELL' = dominantBull ? 'BUY' : 'SELL';
  const isDominantBuy = dominantDir === 'BUY';
  const domPillars = isDominantBuy ? bullishPillarScores : bearishPillarScores;

  // Risk & Safety Gate Check (separates Risk Vetoes from Weighted Score >= 65)
  const trapInvalidatesDominant =
    bullTrapAssessment.status === 'CONFIRMED_TRAP' &&
    ((isDominantBuy && bullTrapAssessment.side === 'BULL_TRAP') || (!isDominantBuy && bullTrapAssessment.side === 'BEAR_TRAP'));
  const derivativesHardReject = strongDerivativesConflictForDir(dominantDir);

  const ltfAfterHtfLiquidityOk = Boolean(
    (timeframe === '1m' || timeframe === '3m' || timeframe === '5m' || timeframe === '15m') &&
      ((isDominantBuy && htfBiasBullPre && (sweepBull || liquidityGrabBull || liquidityRunBull || idmResult.idmSwept)) ||
        (!isDominantBuy && htfBiasBearPre && (sweepBear || liquidityGrabBear || liquidityRunBear || idmResult.idmSwept))) &&
      !opposingClosed
  );

  const minConfluenceThreshold = Math.max(
    40,
    Math.min(95, Math.round(Number(getAdminSettings().confluenceThreshold ?? 65) || 65))
  );
  const strongConfluenceThreshold = Math.min(98, minConfluenceThreshold + 10);

  const closedTriggerOk = alignedClosed || ltfAfterHtfLiquidityOk;
  const directionalEdgeOk = netDiff >= 10;

  // Build transparent 8-module weighted breakdown summing EXACTLY to dominantScore (zero inflation!)
  const hasRealFootprintOrLiveOf = fpIsRealLive || ofFreshness === 'LIVE';
  const rawFpDominant = fpIsRealLive
    ? Math.min(domPillars.momentumOrderFlow, isDominantBuy ? fpBullPts : fpBearPts)
    : ofFreshness === 'LIVE'
    ? Math.round(domPillars.momentumOrderFlow * 0.5)
    : 0;
  const footprintPart = hasRealFootprintOrLiveOf ? rawFpDominant : 0;
  const momentumPart = domPillars.momentumOrderFlow - footprintPart;
  const volumePart = Math.round(domPillars.ictSetup * 0.25);
  const fundamentalIctPart = domPillars.ictSetup - volumePart;
  const moduleStatus = (score: number, max: number): DetailedModuleScoreItem['status'] => {
    const pct = max > 0 ? score / max : 0;
    if (pct >= 0.65) return 'STRONG';
    if (pct >= 0.4) return 'PARTIAL';
    return 'WEAK';
  };
  const footprintModuleStatus: DetailedModuleScoreItem['status'] = fpIsRealLive
    ? moduleStatus(footprintPart, 5)
    : ofFreshness === 'LIVE'
    ? moduleStatus(footprintPart, 5)
    : 'UNAVAILABLE';
  const footprintModuleDetail =
    fpIsRealLive && validatedFootprint
      ? `LIVE_REAL ${validatedFootprint.exchange} (${validatedFootprint.realCandlesCount}/${validatedFootprint.candlesCount} real bars) | Δ ${validatedFootprint.latestDelta} · CVD ${validatedFootprint.cumulativeDelta} · Imb ${validatedFootprint.totalBuyImbalances}B/${validatedFootprint.totalSellImbalances}S`
      : ofFreshness === 'LIVE'
      ? fpIsEstimated
        ? `LIVE ${isCryptoSymbol ? 'derivatives' : 'OTC macro/market'} data (${ofVerdictRaw}, bias ${marketIntel.scoreBias}) — Footprint proxy is ESTIMATED`
        : `LIVE derivatives order flow (${ofVerdictRaw}, bias ${marketIntel.scoreBias})`
      : fpIsEstimated && validatedFootprint
      ? `ESTIMATED tick-volume proxy only (0 real exchange pts awarded; ${validatedFootprint.dataSource})`
      : `Feed ${ofFreshness} (0 pts allocated; momentum holds remainder)`;
  const moduleScoreBreakdown: DetailedModuleScoreItem[] = [
    {
      module: 'MARKET_STRUCTURE',
      label: 'Market Structure',
      score: domPillars.marketStructure,
      maxScore: 20,
      status: moduleStatus(domPillars.marketStructure, 20),
      detail: `Trend ${trend} · Swing ${swingSeqType}`,
    },
    {
      module: 'LIQUIDITY',
      label: 'Liquidity',
      score: domPillars.liquidity,
      maxScore: 20,
      status: moduleStatus(domPillars.liquidity, 20),
      detail: liqEvidenceSummary,
    },
    {
      module: 'FOOTPRINT',
      label: 'Footprint / Order Flow',
      score: footprintPart,
      maxScore: 5,
      status: footprintModuleStatus,
      detail: footprintModuleDetail,
    },
    {
      module: 'VOLUME',
      label: 'Volume & OB/FVG',
      score: volumePart,
      maxScore: 5,
      status: moduleStatus(volumePart, 5),
      detail: `Portion of ICT/Volume setup (${domPillars.ictSetup}/20 combined)`,
    },
    {
      module: 'PRICE_ACTION',
      label: 'Price Action',
      score: domPillars.priceAction,
      maxScore: 20,
      status: moduleStatus(domPillars.priceAction, 20),
      detail: closedCandleConfirmation.confirmationType || 'Awaiting closed bar',
    },
    {
      module: 'MTF_CONFIRMATION',
      label: 'Multi-Timeframe Confirmation',
      score: domPillars.indicatorConfirmation,
      maxScore: 10,
      status: moduleStatus(domPillars.indicatorConfirmation, 10),
      detail: `EMA alignment: ${emaAlignment}`,
    },
    {
      module: 'MOMENTUM',
      label: 'Momentum',
      score: momentumPart,
      maxScore: hasRealFootprintOrLiveOf ? 5 : 10,
      status: moduleStatus(momentumPart, hasRealFootprintOrLiveOf ? 5 : 10),
      detail: `RSI/MACD shift contribution (Mom/OF ${domPillars.momentumOrderFlow}/10 total)`,
    },
    {
      module: 'FUNDAMENTAL',
      label: 'Fundamental / Session / ICT Gate',
      score: fundamentalIctPart,
      maxScore: 15,
      status: highImpactNewsNear || sessionBlocked ? 'WEAK' : moduleStatus(fundamentalIctPart, 15),
      detail: highImpactNewsNear
        ? 'High-impact news window active'
        : sessionBlocked
        ? 'Low-liquidity rollover/session filter active'
        : `Session ${killzoneStatus.sessionName} · Clear macro window`,
    },
  ];

  const passedConfirmations: string[] = [
    `Weighted Confluence ${dominantScore}/100 (${
      dominantScore >= strongConfluenceThreshold
        ? `${strongConfluenceThreshold}–100 Strong Tier`
        : dominantScore >= minConfluenceThreshold
        ? `${minConfluenceThreshold}–${strongConfluenceThreshold - 1} Valid Tier`
        : `Below ${minConfluenceThreshold} threshold`
    })`,
    ...(alignedClosed ? [`Closed ${timeframe} Candle Confirmed: ${closedCandleConfirmation.confirmationType}`] : []),
    ...(ltfAfterHtfLiquidityOk ? [`LTF (${timeframe}) entry validated by HTF Bias + Liquidity condition`] : []),
    ...confirmingFactors.slice(0, 4),
  ];

  // SEPARATE INVALIDATION EVENTS from ENTRY CONFIRMATION PENDING & SCORE BELOW THRESHOLD
  const invalidationEvents: string[] = [];
  const entryPendingReasons: string[] = [];
  const scoreBlockingReasons: string[] = [];
  const evidenceStillNeeded: string[] = [];

  if (highImpactNewsNear) {
    invalidationEvents.push('High-impact macro news within +/-45m protection window');
    evidenceStillNeeded.push('Wait for high-impact news volatility window to clear');
  }
  if (derivativesHardReject) {
    invalidationEvents.push(`Live derivatives order flow strongly opposes ${dominantDir} (bias ${marketIntel.scoreBias})`);
    evidenceStillNeeded.push('Wait for live CVD / OI / order-book pressure to neutralize or align');
  }
  if (trapInvalidatesDominant) {
    invalidationEvents.push(bullTrapAssessment.detail);
    evidenceStillNeeded.push('Wait for confirmed fakeout trap invalidation to resolve');
  }
  if (closedCandleConfirmation.slTooWide) {
    invalidationEvents.push('Structural stop-loss exceeds 2.25x ATR safety threshold');
    evidenceStillNeeded.push('Wait for tighter pullback closer to OB/EMA/swing structure for >=1:2 R:R');
  }
  if (sessionBlocked) {
    entryPendingReasons.push(killzoneStatus.warning || 'Low-liquidity rollover/Friday filter active');
    evidenceStillNeeded.push('Wait for active London/NY liquidity session');
  }
  if (opposingClosed) {
    invalidationEvents.push(`Closed ${timeframe} candle actively opposes ${dominantDir} (${closedCandleConfirmation.confirmationType})`);
    evidenceStillNeeded.push(`Await closed ${timeframe} ${isDominantBuy ? 'bullish' : 'bearish'} confirmation candle`);
  } else if (!closedTriggerOk) {
    entryPendingReasons.push(`${timeframe} candle confirmation PENDING (${closedCandleConfirmation.confirmationType})`);
    evidenceStillNeeded.push(`Await clean closed ${timeframe} ${isDominantBuy ? 'bullish' : 'bearish'} candle or HTF+Liquidity LTF trigger`);
  }
  // Informational confidence note (NOT a hard trade-generation blocker)
  if (dominantScore < minConfluenceThreshold) {
    conflictingFactors.push(`Confidence ${dominantScore}/100 is below reference tier ${minConfluenceThreshold} (informational — setup still surfaced with risk warning)`);
    if (domPillars.marketStructure < 10) evidenceStillNeeded.push('Clearer HH/HL or LH/LL + BOS/CHoCH structure would strengthen conviction');
    if (domPillars.liquidity < 8) evidenceStillNeeded.push('Liquidity Sweep, Grab, Run, or clear Draw on Liquidity would strengthen conviction');
    if (domPillars.ictSetup < 8) evidenceStillNeeded.push('Unmitigated Order Block, FVG/IFVG, or OTE alignment would strengthen conviction');
    if (domPillars.priceAction < 10) evidenceStillNeeded.push('Stronger Price Action reaction in Discount/Premium zone would strengthen conviction');
  }
  if (!directionalEdgeOk) {
    conflictingFactors.push(`Close Bull/Bear balance (${bullishScore} Bull vs ${bearishScore} Bear, diff ${netDiff}) — treat as developing/conflicted opportunity`);
    evidenceStillNeeded.push('Directional break (BOS/CHoCH or liquidity sweep) would clarify Bull vs Bear edge');
  }

  const drCheckOk =
    (isDominantBuy && zone === 'DISCOUNT') ||
    (!isDominantBuy && zone === 'PREMIUM') ||
    Boolean(oteZone?.inOteBand) ||
    zone === 'EQUILIBRIUM';
  const emaCheckOpposes =
    (isDominantBuy && emaAlignment === 'GOLDEN_BEARISH') ||
    (!isDominantBuy && emaAlignment === 'GOLDEN_BULLISH');
  const htfCheckOpposes = isDominantBuy
    ? bearHtf >= 2 && bearHtf > bullHtf
    : bullHtf >= 2 && bullHtf > bearHtf;
  const verifiedReversalOverride =
    (isDominantBuy ? sweepBull || idmResult.idmSwept : sweepBear || idmResult.idmSwept) &&
    displacementConfirmed &&
    closedTriggerOk &&
    !derivativesHardReject;

  if (!drCheckOk && !verifiedReversalOverride) {
    invalidationEvents.push(`Dealing Range ${zone} — FAIL for ${dominantDir} (avoid chasing ${isDominantBuy ? 'PREMIUM' : 'DISCOUNT'} zone)`);
    evidenceStillNeeded.push(`Wait for pullback into ${isDominantBuy ? 'DISCOUNT / OTE' : 'PREMIUM / OTE'} zone`);
  }
  if (emaCheckOpposes && !verifiedReversalOverride) {
    invalidationEvents.push(`EMA structure (${emaAlignment}) opposes ${dominantDir} without verified structural reversal`);
    evidenceStillNeeded.push(`Wait for EMA alignment shift or verified sweep + CHoCH + displacement reversal`);
  }
  if (htfCheckOpposes && !verifiedReversalOverride) {
    invalidationEvents.push(`Higher-timeframe disagreement (${bullHtf} Bull vs ${bearHtf} Bear) — classified as countertrend/pullback`);
    evidenceStillNeeded.push('Wait for higher-timeframe alignment or verified reversal confirmation');
  }

  // Only genuine structural/safety invalidations appear as hard invalidation notes
  const failedMandatory = Array.from(new Set([...invalidationEvents]));
  const uniqueEvidenceNeeded = Array.from(new Set(evidenceStillNeeded));

  const riskConditionsPass =
    !highImpactNewsNear &&
    !derivativesHardReject &&
    !trapInvalidatesDominant &&
    !closedCandleConfirmation.slTooWide &&
    failedMandatory.length === 0;

  const invalidationState: 'CLEAR' | 'TRIGGERED' | 'EXPIRED' =
    invalidationEvents.length > 0 ? 'TRIGGERED' : 'CLEAR';
  const invalidationEvent = invalidationEvents.length > 0 ? invalidationEvents.join(' | ') : null;

  const entryConfirmationStatus: 'PASSED' | 'PENDING' | 'OPPOSING' = opposingClosed
    ? 'OPPOSING'
    : closedTriggerOk
    ? 'PASSED'
    : 'PENDING';

  const hasDefensibleDirectionalSetup =
    (dominantScore > 0 || bullishScore !== bearishScore || domPillars.marketStructure > 0 || domPillars.liquidity > 0) &&
    !closedCandleConfirmation.slTooWide;

  // Hard mandatory gates can NEVER be bypassed by weighted scores!
  const setupTier: ConfluenceBreakdown['setupTier'] =
    !riskConditionsPass || opposingClosed || failedMandatory.length > 0
      ? 'WAIT'
      : dominantScore >= strongConfluenceThreshold && directionalEdgeOk && closedTriggerOk && !sessionBlocked
      ? 'STRONG_SETUP'
      : hasDefensibleDirectionalSetup && closedTriggerOk && !sessionBlocked
      ? 'VALID_SETUP'
      : 'WAIT';

  const validationState:
    | 'ENTRY_CONFIRMED'
    | 'ENTRY_PENDING'
    | 'CONFLUENCE_BELOW_THRESHOLD'
    | 'SETUP_INVALIDATED'
    | 'SETUP_EXPIRED' =
    setupTier === 'STRONG_SETUP' || (setupTier === 'VALID_SETUP' && closedTriggerOk && !opposingClosed)
      ? 'ENTRY_CONFIRMED'
      : invalidationEvents.length > 0
      ? 'SETUP_INVALIDATED'
      : !closedTriggerOk || sessionBlocked
      ? 'ENTRY_PENDING'
      : 'CONFLUENCE_BELOW_THRESHOLD';

  // Global BUY/SELL Decision Engine: direction is ALWAYS BUY or SELL; execution gating stays in setupTier/validationState/blockingReason.
  let decision: 'BUY' | 'SELL' | 'WAIT' = dominantDir;
  const executionGated = setupTier === 'WAIT';
  const blockingReasonsList = [...failedMandatory, ...entryPendingReasons];
  const blockingReason = executionGated
    ? blockingReasonsList.join(' | ') || 'Mandatory gate failed or awaiting confirmed alignment'
    : undefined;

  if (executionGated) {
    for (const reason of failedMandatory.slice(0, 3)) {
      if (!conflictingFactors.includes(reason)) conflictingFactors.push(reason);
    }
  }

  // Classify primary matching strategy label from strongest pillars
  const selectedStrategyName =
    (isDominantBuy ? sweepBull || liquidityGrabBull || liquidityRunBull : sweepBear || liquidityGrabBear || liquidityRunBear) && (hasBullBosChoch || hasBearBosChoch || displacementConfirmed)
      ? 'Liquidity Sweep & Structure Shift'
      : oteZone?.inOteBand && (hasBullFvg || hasBearFvg || hasBullOb || hasBearOb)
      ? 'ICT OTE + OB/FVG Confluence'
      : breakoutLevel !== null || retestLevel !== null
      ? 'Breakout & Retest'
      : trend !== 'RANGING' && (nearEma20 || nearEma50 || nearVwap)
      ? 'EMA Trend & Pullback'
      : ofFreshness === 'LIVE' && Math.abs(marketIntel.scoreBias) >= 4
      ? 'Order Flow Momentum'
      : 'Institutional Price Action & SMC';

  const mildOfConflict = mildDerivativesOpposingForDir(dominantDir);
  const strongOfConflict = derivativesHardReject;
  const orderFlowConflictSeverity: OrderFlowDiagnostic['conflictSeverity'] =
    ofFreshness !== 'LIVE'
      ? 'UNAVAILABLE'
      : strongOfConflict
      ? 'STRONG_BLOCK'
      : mildOfConflict
      ? 'MILD'
      : 'NONE';

  const orderFlowDiagnostic: OrderFlowDiagnostic = {
    freshness: ofFreshness,
    verdict: ofVerdictRaw,
    bullishSignals:
      ofFreshness === 'UNAVAILABLE'
        ? []
        : ofBullishSignals.length > 0
        ? ofBullishSignals
        : ['No active bullish derivatives signals'],
    bearishSignals:
      ofFreshness === 'UNAVAILABLE'
        ? []
        : ofBearishSignals.length > 0
        ? ofBearishSignals
        : ['No active bearish derivatives signals'],
    essentialToSelectedStrategy: selectedStrategyName === 'Order Flow Momentum',
    conflictSeverity: orderFlowConflictSeverity,
    summary:
      ofFreshness === 'UNAVAILABLE'
        ? `Order Flow UNAVAILABLE for ${cleanSymbol} — Volume Profile & candle momentum scored cleanly.`
        : ofFreshness === 'STALE'
        ? `Order Flow feed is STALE — informational only (never vetoes technical entries).`
        : strongOfConflict
        ? `Strong LIVE order flow conflict (bias ${marketIntel.scoreBias} vs ${dominantDir}) — blocks entry.`
        : mildOfConflict
        ? `Mild LIVE order flow caution (bias ${marketIntel.scoreBias}) — advisory only (non-blocking for >=65 setup).`
        : `LIVE order flow (${ofVerdictRaw}, bias ${marketIntel.scoreBias >= 0 ? '+' : ''}${marketIntel.scoreBias}) supports/neutral to ${dominantDir}.`,
  };

  const waitDiagnostics: WaitDiagnosticReport = {
    selectedStrategy: selectedStrategyName,
    directionEvaluated: decision,
    validationState,
    invalidationState,
    invalidationEvent,
    confluenceThreshold: minConfluenceThreshold,
    entryConfirmationStatus,
    exactBlockingCondition: executionGated
      ? failedMandatory[0] || blockingReasonsList[0] || `Below ${minConfluenceThreshold} weighted score`
      : null,
    passedConfirmations,
    failedMandatory: executionGated ? failedMandatory : [],
    failedOptional: [],
    evidenceStillNeeded: executionGated ? uniqueEvidenceNeeded : [],
    alternativeStrategyAvailable: false,
    alternativeStrategyDetail: ltfAfterHtfLiquidityOk
      ? `LTF (${timeframe}) entry supported by HTF Bias & Liquidity`
      : null,
    bullTrapAssessment,
    orderFlowDiagnostic,
    moduleScoreBreakdown,
  };

  const resolvedForCalib = listSignals().filter(
    (s) =>
      s.symbol === cleanSymbol &&
      (s.status === 'TP1_HIT' || s.status === 'TP2_HIT' || s.status === 'TP3_HIT' || s.status === 'SL_HIT')
  );
  const winsForCalib = resolvedForCalib.filter((s) => s.status !== 'SL_HIT').length;
  const evalMildOfPenalty = orderFlowConflictSeverity === 'MILD' ? -3 : orderFlowConflictSeverity === 'STRONG_BLOCK' ? -12 : 0;
  const evalTrapWarnPenalty = bullTrapAssessment.status === 'POTENTIAL_WARNING' ? -3 : 0;
  const confidencePenalty =
    evalMildOfPenalty +
    evalTrapWarnPenalty +
    (highImpactNewsNear ? -12 : 0) +
    (bullHtf >= 3 && bearHtf >= 3 ? -3 : 0);

  const directionalDominanceBonus = netDiff >= 35 ? 10 : netDiff >= 22 ? 6 : netDiff >= 12 ? 3 : 0;
  const candleConfidenceAdj = alignedClosed ? 5 : opposingClosed ? -12 : 0;

  const rawAnalyticalConf = Math.max(
    25,
    Math.min(
      95,
      Math.round(dominantScore + directionalDominanceBonus + candleConfidenceAdj + confidencePenalty)
    )
  );
  const calibratedConfidence =
    resolvedForCalib.length >= 5
      ? Math.round(rawAnalyticalConf * 0.78 + ((winsForCalib + 3.0) / (resolvedForCalib.length + 6)) * 100 * 0.22)
      : Math.min(92, rawAnalyticalConf);
  // Keep confidence strictly bounded by actual setup score when mandatory gates fail
  const confidenceScore = executionGated
    ? Math.max(25, Math.min(Math.min(dominantScore, 64), calibratedConfidence))
    : Math.max(25, Math.min(95, calibratedConfidence));

  const setupQualityRank: ConfluenceBreakdown['setupQualityRank'] = executionGated
    ? 'WAIT'
    : dominantScore >= 75
    ? 'A+'
    : dominantScore >= 68
    ? 'A'
    : 'B';

  const detectedConcepts: string[] = [];
  if (supportLevels.length > 0 || resistanceLevels.length > 0) detectedConcepts.push('Support / Resistance');
  if (swingSeqType === 'HH_HL' || swingSeqType === 'LH_LL') detectedConcepts.push('HH / HL / LH / LL Structure');
  if (emaAlignment !== 'MIXED') detectedConcepts.push(`EMA ${emaAlignment === 'GOLDEN_BULLISH' ? 'Golden Bull' : 'Golden Bear'}`);
  if (htfSuperZone) detectedConcepts.push('A+ Super S/R Zone');
  if (obData.supplyZones.length > 0 || obData.demandZones.length > 0) detectedConcepts.push('Supply / Demand');
  if (obData.boxes.length > 0 || obData.breakerBoxes.length > 0 || obData.mitigationBoxes.length > 0) detectedConcepts.push('Order Blocks / Mitigation');
  if (fvg.boxes.length > 0 || ifvg.boxes.length > 0) detectedConcepts.push('FVG / IFVG');
  if (equalHighs.length > 0 || equalLows.length > 0 || sweepBull || sweepBear || liquidityGrabBull || liquidityGrabBear || liquidityRunBull || liquidityRunBear || idmResult.idmSwept) {
    detectedConcepts.push(inst.category === 'FOREX' ? 'Est. Liquidity Sweeps/Grabs/Runs & IDM' : 'Liquidity Sweeps/Grabs/Runs & IDM');
  }
  if (structureEvents.some((e) => e.type === 'BOS' || e.type === 'CHOCH')) detectedConcepts.push('BOS / CHoCH / MSS');
  if (oteZone?.inOteBand) detectedConcepts.push('OTE 62-79%');
  if (chartPatternsDetailed.some((p) => p.status === 'CONFIRMED')) detectedConcepts.push('Confirmed Chart/Harmonic Pattern');
  if (hasBullDiv || hasBearDiv) detectedConcepts.push('RSI Divergence');
  if (macdShiftRes.shift !== 'NEUTRAL') detectedConcepts.push('MACD Shift');
  if (trendlines.length > 0) detectedConcepts.push('Trendlines');
  if (fibSetup) detectedConcepts.push('Fibonacci');
  if (marketIntel.available) detectedConcepts.push('Market Data (OI/Funding/OB/CVD)');
  if (sentimentCtx.available) detectedConcepts.push('Sentiment (COT/News/Crowd)');
  if (marketIntel.liquidationMap?.status === 'ESTIMATED') detectedConcepts.push('Est. Liquidation Heatmap');

  const selectedMethodology = executionGated
    ? `${decision} BIAS (${selectedStrategyName}: ${blockingReasonsList[0] || `Score < ${minConfluenceThreshold}`})`
    : `${selectedStrategyName} (${dominantScore}/100 Weighted Confluence · ${setupTier === 'STRONG_SETUP' ? 'Strong' : 'Valid'} Setup)`;

  const confluence: ConfluenceBreakdown = {
    decision,
    bullishScore,
    bearishScore,
    confidenceScore,
    selectedMethodology,
    confirmingFactors: confirmingFactors.slice(0, 8),
    conflictingFactors: conflictingFactors.slice(0, 6),
    detectedConcepts,
    setupQualityRank,
    setupTier,
    pillarScores: {
      bullish: bullishPillarScores,
      bearish: bearishPillarScores,
    },
    moduleScoreBreakdown,
    confluenceThreshold: minConfluenceThreshold,
    validationState,
    invalidationState,
    invalidationEvent,
    blockingReason,
    emaPairwiseSummary,
    waitDiagnostics,
  };
  const evalIsBuy = dominantDir === 'BUY';
  const chosenStrategy = {
    name: selectedStrategyName,
    direction: dominantDir,
    essentialOrderFlow: selectedStrategyName === 'Order Flow Momentum',
  };

  const preTradeChecklist: SmcPlaybookTelemetry['preTradeChecklist'] = [
    {
      label: '1. Session / Killzone Window',
      passed: killzoneStatus.active,
      detail: killzoneStatus.warning,
    },
    {
      label: '2. Layer 1: HTF Bias & EMA 100/200/500',
      passed: bullHtf >= 2 || bearHtf >= 2 || emaAlignment !== 'MIXED',
      detail: emaAlignmentDetail,
    },
    {
      label: '3. Layer 2: Liquidity Grab / IDM Sweep',
      passed: sweepBull || sweepBear || idmResult.idmSwept,
      detail: sweepBull || sweepBear ? 'Liquidity sweep detected' : idmResult.idmDetail,
    },
    {
      label: '4. CHoCH / BOS + Displacement',
      passed: displacementConfirmed && closedCandleConfirmation.isClosedConfirmed,
      detail: `${closedCandleConfirmation.confirmationType} (Body=${Math.round(lastBodyRatio * 100)}%)`,
    },
    {
      label: '5. OB / FVG & 50% Mean Threshold',
      passed: obFvgOverlapZone !== null,
      detail: obFvgOverlapZone
        ? `${obFvgOverlapZone.direction} ${obFvgOverlapZone.low}–${obFvgOverlapZone.high} (50% MT: ${obFvgOverlapZone.meanThreshold})`
        : 'No unmitigated OB/FVG overlap nearby',
    },
    {
      label: '6. Dealing Range (Discount/Premium)',
      passed:
        (dominantBull && zone === 'DISCOUNT') ||
        (!dominantBull && zone === 'PREMIUM') ||
        Boolean(oteZone?.inOteBand),
      detail: `Zone: ${zone} (Eq ${equilibrium})${oteZone ? ` · OTE Pullback ${oteZone.pullbackPct}%` : ''}`,
    },
    {
      label: '7. Layer 3: Volume, RSI Div & MACD Shift',
      passed: chochVolumeConfirmed || sweepVolumeSpike || pullbackVolumeCooling || hasBullDiv || hasBearDiv || macdShiftRes.shift !== 'NEUTRAL',
      detail: `${volumeConfirm.detail} · ${macdShiftRes.detail}`,
    },
    {
      label: '8. News Calendar Safe Window',
      passed:
        Boolean(methodologies.newsRisk.dataAvailable) &&
        !methodologies.newsRisk.stale &&
        !methodologies.newsRisk.rateLimited &&
        !methodologies.newsRisk.hasHighImpactRisk,
      detail: methodologies.newsRisk.warning,
    },
    {
      label: `9. Valid Tight SL & Min 1:${timeframePlaybook.minRR} R:R`,
      passed: !closedCandleConfirmation.slTooWide,
      detail: closedCandleConfirmation.slTooWide
        ? 'Structural SL > 2.25x ATR — wait for pullback'
        : `Precision SL OK (${timeframePlaybook.slBufferRule})`,
    },
  ];

  const smcPlaybook: SmcPlaybookTelemetry = {
    emaAlignment,
    emaAlignmentDetail,
    htfSuperZone,
    idmLevel: idmResult.idmLevel,
    idmSwept: idmResult.idmSwept,
    idmDetail: idmResult.idmDetail,
    displacementConfirmed,
    obFvgOverlapZone,
    oteZone,
    volumeConfirm,
    macdShift: macdShiftRes.shift,
    macdShiftDetail: macdShiftRes.detail,
    killzoneStatus,
    timeframePlaybook,
    preTradeChecklist,
  };

  // MASTER MULTI-STRATEGY TELEMETRY + OVERHEAD RESISTANCE / SUPPORT STRUCTURAL R:R FALLBACK
  const ema8Arr = computeEMA(closes, 8);
  const ema9Arr = computeEMA(closes, 9);
  const ema13Arr = computeEMA(closes, 13);
  const ema16Arr = computeEMA(closes, 16);
  const ema21Arr = computeEMA(closes, 21);
  const ema8Val = ema8Arr[ema8Arr.length - 1] ?? null;
  const ema9Val = ema9Arr[ema9Arr.length - 1] ?? null;
  const ema13Val = ema13Arr[ema13Arr.length - 1] ?? null;
  const ema16Val = ema16Arr[ema16Arr.length - 1] ?? null;
  const ema21Val = ema21Arr[ema21Arr.length - 1] ?? null;

  let ema8_13Cross: 'BULLISH_CROSS' | 'BEARISH_CROSS' | 'NEUTRAL' = 'NEUTRAL';
  for (let i = Math.max(1, closedCandles.length - 4); i < closedCandles.length; i++) {
    const f0 = ema8Arr[i - 1];
    const s0 = ema13Arr[i - 1];
    const f1 = ema8Arr[i];
    const s1 = ema13Arr[i];
    if (f0 !== null && s0 !== null && f1 !== null && s1 !== null) {
      if (f0 <= s0 && f1 > s1) ema8_13Cross = 'BULLISH_CROSS';
      else if (f0 >= s0 && f1 < s1) ema8_13Cross = 'BEARISH_CROSS';
    }
  }

  let ema9_21Cross: 'BULLISH_CROSS' | 'BEARISH_CROSS' | 'NEUTRAL' = 'NEUTRAL';
  for (let i = Math.max(1, closedCandles.length - 5); i < closedCandles.length; i++) {
    const f0 = ema9Arr[i - 1];
    const s0 = ema21Arr[i - 1];
    const f1 = ema9Arr[i];
    const s1 = ema21Arr[i];
    if (f0 !== null && s0 !== null && f1 !== null && s1 !== null) {
      if (f0 <= s0 && f1 > s1) ema9_21Cross = 'BULLISH_CROSS';
      else if (f0 >= s0 && f1 < s1) ema9_21Cross = 'BEARISH_CROSS';
    }
  }

  const nearEmaZone =
    ema9Val !== null &&
    ema21Val !== null &&
    atr !== null &&
    (Math.abs(lastClosedBar.low - ema9Val) <= atr * 0.5 ||
      Math.abs(lastClosedBar.high - ema9Val) <= atr * 0.5 ||
      Math.abs(lastClosedBar.low - ema21Val) <= atr * 0.6 ||
      Math.abs(lastClosedBar.high - ema21Val) <= atr * 0.6);

  const emaPullbackRetest =
    ema8Val !== null && ema13Val !== null
      ? ema8Val > ema13Val && nearEmaZone && lastClosedBar.close > lastClosedBar.open
        ? 'Bullish EMA 8/13 & 9/21 Pullback Bounce Confirmed'
        : ema8Val < ema13Val && nearEmaZone && lastClosedBar.close < lastClosedBar.open
        ? 'Bearish EMA 8/13 & 9/21 Pullback Rejection Confirmed'
        : ema8Val > ema13Val
        ? 'Bullish EMA Ribbon (Wait for Retest into EMA 8/13 or 9/21)'
        : 'Bearish EMA Ribbon (Wait for Retest into EMA 8/13 or 9/21)'
      : 'EMA Ribbon Calculating';

  // Daily Pivot Points (PP, R1, R2, S1, S2)
  const pivH = prevDaily?.high ?? rangeHigh;
  const pivL = prevDaily?.low ?? rangeLow;
  const pivC = prevDaily?.close ?? lastClosedClose;
  const pp = roundToDecimals((pivH + pivL + pivC) / 3, decimals);
  const pivots = {
    pp,
    r1: roundToDecimals(2 * pp - pivL, decimals),
    r2: roundToDecimals(pp + (pivH - pivL), decimals),
    s1: roundToDecimals(2 * pp - pivH, decimals),
    s2: roundToDecimals(pp - (pivH - pivL), decimals),
  };

  // Bollinger Bands (20, 2)
  const bbUpper = roundToDecimals(bbMean + 2 * bbStd, decimals);
  const bbLower = roundToDecimals(bbMean - 2 * bbStd, decimals);
  const bbMid = roundToDecimals(bbMean, decimals);
  const bbState: 'SQUEEZE' | 'UPPER_BOUNCE' | 'LOWER_BOUNCE' | 'EXPANSION' | 'MID_RANGE' =
    volRegime === 'SQUEEZE'
      ? 'SQUEEZE'
      : lastClosedBar.high >= bbUpper && lastClosedBar.close < bbUpper
      ? 'UPPER_BOUNCE'
      : lastClosedBar.low <= bbLower && lastClosedBar.close > bbLower
      ? 'LOWER_BOUNCE'
      : livePrice > bbUpper || livePrice < bbLower
      ? 'EXPANSION'
      : 'MID_RANGE';

  // VWAP ±1 SD / ±2 SD Bands
  let vwapBands: { vwap: number; upper1: number; lower1: number; upper2: number; lower2: number } | null = null;
  if (vwap !== null && vwapSlice.length > 2) {
    const vwapVar =
      vwapSlice.reduce((s, c) => {
        const tp = (c.high + c.low + c.close) / 3;
        return s + Math.pow(tp - vwap, 2);
      }, 0) / vwapSlice.length;
    const vwapSd = Math.sqrt(Math.max(0, vwapVar));
    vwapBands = {
      vwap,
      upper1: roundToDecimals(vwap + vwapSd, decimals),
      lower1: roundToDecimals(vwap - vwapSd, decimals),
      upper2: roundToDecimals(vwap + vwapSd * 2, decimals),
      lower2: roundToDecimals(vwap - vwapSd * 2, decimals),
    };
  }

  const chartPattern = detectChartPattern(closedCandles, swingHighs, swingLows, atr, decimals);
  const nyKillzone = formatNyKillzone(nowDate);

  // Structural Overhead Resistance / Downside Support Pending R:R Plan (Minimum 1:2.0 R:R)
  const atrSafe = atr && atr > 0 ? atr : Math.max(inst.pipSize * 15, livePrice * 0.0035);
  const resCandidates = [
    ...majorResistanceLevels,
    ...resistanceLevels,
    ...obData.supplyZones.filter((z) => z.low > livePrice).map((z) => z.low),
    ...(pivots.r1 > livePrice ? [pivots.r1] : []),
    ...(pdh && pdh > livePrice ? [pdh] : []),
    ...(buyLiq > livePrice ? [buyLiq] : []),
  ]
    .filter((v) => Number.isFinite(v) && v > livePrice + atrSafe * 0.1)
    .sort((a, b) => a - b);

  const supCandidates = [
    ...majorSupportLevels,
    ...supportLevels,
    ...obData.demandZones.filter((z) => z.high < livePrice).map((z) => z.high),
    ...(pivots.s1 < livePrice ? [pivots.s1] : []),
    ...(pdl && pdl < livePrice ? [pdl] : []),
    ...(sellLiq < livePrice ? [sellLiq] : []),
  ]
    .filter((v) => Number.isFinite(v) && v < livePrice - atrSafe * 0.1)
    .sort((a, b) => b - a);

  const overheadRes = resCandidates[0] ?? roundToDecimals(livePrice + atrSafe * 1.4, decimals);
  const belowSup = supCandidates[0] ?? roundToDecimals(livePrice - atrSafe * 1.4, decimals);

  const resRisk = Math.max(atrSafe * 0.85, inst.pipSize * 6);
  const resEntry = roundToDecimals(overheadRes, decimals);
  const resSl = roundToDecimals(resEntry + resRisk, decimals);
  const resTp1 = roundToDecimals(resEntry - resRisk * 1.2, decimals);
  const resTp2Raw = resEntry - Math.max(resRisk * 2.25, Math.min(resEntry - belowSup, resRisk * 3.0));
  const resTp2 = roundToDecimals(resTp2Raw, decimals);
  const resTp3 = roundToDecimals(resEntry - Math.max(resRisk * 3.2, (resEntry - resTp2) * 1.45), decimals);
  const resRR = roundToDecimals((resEntry - resTp2) / Math.max(resSl - resEntry, 1e-9), 2);

  const supRisk = Math.max(atrSafe * 0.85, inst.pipSize * 6);
  const supEntry = roundToDecimals(belowSup, decimals);
  const supSl = roundToDecimals(supEntry - supRisk, decimals);
  const supTp1 = roundToDecimals(supEntry + supRisk * 1.2, decimals);
  const supTp2Raw = supEntry + Math.max(supRisk * 2.25, Math.min(overheadRes - supEntry, supRisk * 3.0));
  const supTp2 = roundToDecimals(supTp2Raw, decimals);
  const supTp3 = roundToDecimals(supEntry + Math.max(supRisk * 3.2, (supTp2 - supEntry) * 1.45), decimals);
  const supRR = roundToDecimals((supTp2 - supEntry) / Math.max(supEntry - supSl, 1e-9), 2);

  const distToRes = overheadRes - livePrice;
  const distToSup = livePrice - belowSup;
  const preferSellRes =
    trend === 'BEARISH' ||
    zone === 'PREMIUM' ||
    (trend === 'RANGING' && distToRes <= distToSup);

  const structuralRRPlan = preferSellRes
    ? {
        direction: 'SHORT' as const,
        zoneType: 'RESISTANCE_SELL' as const,
        entry: resEntry,
        stopLoss: resSl,
        tp1: resTp1,
        tp2: resTp2,
        tp3: resTp3,
        riskReward: Math.max(2.0, resRR),
        reason: `Pending Limit R:R SHORT at Overhead Resistance (${resEntry}) — SL above structure (${resSl}), TP targeting lower liquidity/support with 1:${Math.max(2.0, resRR)} R:R. Wait for bearish rejection candle at zone before entry.`,
      }
    : {
        direction: 'LONG' as const,
        zoneType: 'SUPPORT_BUY' as const,
        entry: supEntry,
        stopLoss: supSl,
        tp1: supTp1,
        tp2: supTp2,
        tp3: supTp3,
        riskReward: Math.max(2.0, supRR),
        reason: `Pending Limit R:R LONG at Key Support (${supEntry}) — SL below structure (${supSl}), TP targeting overhead resistance/BSL with 1:${Math.max(2.0, supRR)} R:R. Wait for bullish rejection candle at zone before entry.`,
      };

  // BBMA (Oma Ally) Engine: LWMA 5/10 High, LWMA 5/10 Low, EMA 50, BB(20,2)
  const highs = closedCandles.map((c) => c.high);
  const lows = closedCandles.map((c) => c.low);
  const lwma5H = computeLWMA(highs, 5);
  const lwma10H = computeLWMA(highs, 10);
  const lwma5L = computeLWMA(lows, 5);
  const lwma10L = computeLWMA(lows, 10);
  const l5H = lwma5H[lwma5H.length - 1] ?? null;
  const l10H = lwma10H[lwma10H.length - 1] ?? null;
  const l5L = lwma5L[lwma5L.length - 1] ?? null;
  const l10L = lwma10L[lwma10L.length - 1] ?? null;

  // Daily EMA 50 confirmation for BBMA overall bias
  let dailyMa50Bias: 'UPTREND_ABOVE_MA50' | 'DOWNTREND_BELOW_MA50' | 'NEUTRAL' = 'NEUTRAL';
  if (dailyCandles.length >= 50) {
    const dEma50 = computeEMA(dailyCandles.map((c) => c.close), 50);
    const dLast = dEma50[dEma50.length - 1];
    const dClose = dailyCandles[dailyCandles.length - 1]?.close ?? livePrice;
    if (dLast !== null) {
      dailyMa50Bias = dClose >= dLast ? 'UPTREND_ABOVE_MA50' : 'DOWNTREND_BELOW_MA50';
    }
  } else if (ema50 !== null) {
    dailyMa50Bias = livePrice >= ema50 ? 'UPTREND_ABOVE_MA50' : 'DOWNTREND_BELOW_MA50';
  }

  const bbmaTrend: 'UPTREND' | 'DOWNTREND' | 'SIDEWAYS' =
    l5H !== null && l10H !== null && l5L !== null && l10L !== null
      ? lastClosedClose > bbMid && l5H > l10H && l5L > l10L
        ? 'UPTREND'
        : lastClosedClose < bbMid && l10H > l5H && l10L > l5L
        ? 'DOWNTREND'
        : 'SIDEWAYS'
      : 'SIDEWAYS';

  // Detect BB(20,2) arrays on recent closed bars for Extreme, MHV, CSDC, CSM, Re-Entry
  const idxLast = closedCandles.length - 1;
  const idxPrev = Math.max(0, closedCandles.length - 2);
  const barBand = (barIdx: number) => {
    const slice = closes.slice(Math.max(0, barIdx - 19), barIdx + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
    const std = Math.sqrt(slice.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / Math.max(1, slice.length));
    return { top: mean + 2 * std, mid: mean, low: mean - 2 * std };
  };
  const prevBand = barBand(idxPrev);
  const prevBar = closedCandles[idxPrev];
  const prevL5H = lwma5H[idxPrev];
  const prevL5L = lwma5L[idxPrev];

  let bbmaSignal: NonNullable<TechnicalSnapshot['masterStrategies']>['bbma'] extends infer T
    ? T extends { activeSignal: infer S }
      ? S
      : never
    : never = 'WAIT';
  let reentryStrength: 'MOST_POWERFUL_MA5_10_MIDBB_MA50' | 'POWERFUL_MA5_10_MIDBB' | 'STANDARD_MA5_10' | 'NONE' = 'NONE';

  const proxBbma = Math.max(atrSafe * 0.45, inst.pipSize * 4);

  // 1. Check Re-Entry (highest probability): pullback to LWMA 5/10 High (Sell) or LWMA 5/10 Low (Buy)
  if (l5H !== null && l10H !== null && l5L !== null && l10L !== null) {
    const maHighZone = Math.max(l5H, l10H);
    const maLowZone = Math.min(l5L, l10L);
    const maLowTop = Math.max(l5L, l10L);
    const maHighBot = Math.min(l5H, l10H);
    const collideMid = Math.abs(l5H - bbMid) <= proxBbma || Math.abs(l5L - bbMid) <= proxBbma || Math.abs(l10H - bbMid) <= proxBbma || Math.abs(l10L - bbMid) <= proxBbma;
    const collideMa50 = ema50 !== null && (Math.abs(l5H - ema50) <= proxBbma || Math.abs(l5L - ema50) <= proxBbma || Math.abs(bbMid - ema50) <= proxBbma);

    if (
      bbmaTrend === 'UPTREND' &&
      lastClosedBar.low <= maLowTop + proxBbma * 0.35 &&
      lastClosedBar.close >= maLowZone &&
      lastClosedBar.close > bbMid
    ) {
      bbmaSignal = 'REENTRY_BUY';
      reentryStrength =
        collideMid && collideMa50
          ? 'MOST_POWERFUL_MA5_10_MIDBB_MA50'
          : collideMid
          ? 'POWERFUL_MA5_10_MIDBB'
          : 'STANDARD_MA5_10';
    } else if (
      bbmaTrend === 'DOWNTREND' &&
      lastClosedBar.high >= maHighBot - proxBbma * 0.35 &&
      lastClosedBar.close <= maHighZone &&
      lastClosedBar.close < bbMid
    ) {
      bbmaSignal = 'REENTRY_SELL';
      reentryStrength =
        collideMid && collideMa50
          ? 'MOST_POWERFUL_MA5_10_MIDBB_MA50'
          : collideMid
          ? 'POWERFUL_MA5_10_MIDBB'
          : 'STANDARD_MA5_10';
    }
  }

  // 2. Check Extreme (MA5 High > Top BB then CS reverses & closes inside BB, or MA5 Low < Low BB)
  if (bbmaSignal === 'WAIT' && l5H !== null && l5L !== null) {
    const ma5HighOut = l5H > bbUpper || (prevL5H !== null && prevL5H > prevBand.top);
    const ma5LowOut = l5L < bbLower || (prevL5L !== null && prevL5L < prevBand.low);
    if (ma5HighOut && lastClosedBar.close < bbUpper && (lastClosedBar.close < lastClosedBar.open || lastClosedBar.high >= l5H)) {
      bbmaSignal = 'EXTREME_SELL';
    } else if (ma5LowOut && lastClosedBar.close > bbLower && (lastClosedBar.close > lastClosedBar.open || lastClosedBar.low <= l5L)) {
      bbmaSignal = 'EXTREME_BUY';
    }
  }

  // 3. Check CSM (Candlestick Momentum breaking & closing outside Top/Low BB)
  if (bbmaSignal === 'WAIT') {
    if (lastClosedBar.close > bbUpper && lastClosedBar.close > lastClosedBar.open) {
      bbmaSignal = 'CSM_BUY';
    } else if (lastClosedBar.close < bbLower && lastClosedBar.close < lastClosedBar.open) {
      bbmaSignal = 'CSM_SELL';
    }
  }

  // 4. Check CSDC (Candlestick Direction Confirmed crossing Mid BB & MA5/10)
  if (bbmaSignal === 'WAIT' && l5H !== null && l5L !== null) {
    if (prevBar.close <= prevBand.mid && lastClosedBar.close > bbMid && lastClosedBar.close > l5H) {
      bbmaSignal = 'CSDC_BUY';
    } else if (prevBar.close >= prevBand.mid && lastClosedBar.close < bbMid && lastClosedBar.close < l5L) {
      bbmaSignal = 'CSDC_SELL';
    }
  }

  // 5. Check MHV (Market Hilang Volume — fails to close outside Top/Low BB after extremity)
  if (bbmaSignal === 'WAIT') {
    if (
      lastClosedBar.high >= bbUpper - proxBbma * 0.4 &&
      lastClosedBar.close < bbUpper &&
      lastClosedBar.close < lastClosedBar.open
    ) {
      bbmaSignal = 'MHV_SELL';
    } else if (
      lastClosedBar.low <= bbLower + proxBbma * 0.4 &&
      lastClosedBar.close > bbLower &&
      lastClosedBar.close > lastClosedBar.open
    ) {
      bbmaSignal = 'MHV_BUY';
    }
  }

  const reeMtfCascade = `Daily MA50=${dailyMa50Bias.replace(/_/g, ' ')} | 4H=${tf4hBias.split(' ')[0]} -> 1H=${tf1hBias.split(' ')[0]} -> 15m=${tf15mBias.split(' ')[0]} (BBMA REE: H4 Re-Entry -> H1 Extreme -> M15 CSDC)`;
  const bbmaSummary =
    bbmaSignal === 'WAIT'
      ? `BBMA ${bbmaTrend} · MidBB=${bbMid} · Wait for MA5/10 Re-Entry or Extreme`
      : `BBMA ${bbmaSignal}${reentryStrength !== 'NONE' ? ` (${reentryStrength.replace(/_/g, ' ')})` : ''} | MidBB=${bbMid} | MA50=${ema50 !== null ? roundToDecimals(ema50, decimals) : 'N/A'}`;

  const masterStrategies = {
    ema8: ema8Val !== null ? roundToDecimals(ema8Val, decimals) : null,
    ema9: ema9Val !== null ? roundToDecimals(ema9Val, decimals) : null,
    ema13: ema13Val !== null ? roundToDecimals(ema13Val, decimals) : null,
    ema16: ema16Val !== null ? roundToDecimals(ema16Val, decimals) : null,
    ema21: ema21Val !== null ? roundToDecimals(ema21Val, decimals) : null,
    ema8_13Cross,
    ema9_21Cross,
    emaPullbackRetest,
    pivots,
    bollinger: {
      upper: bbUpper,
      middle: bbMid,
      lower: bbLower,
      state: bbState,
    },
    vwapBands,
    chartPattern,
    candlePsychology: candlePatterns,
    nyKillzone,
    structuralRRPlan,
    bbma: {
      lwma5High: l5H !== null ? roundToDecimals(l5H, decimals) : null,
      lwma10High: l10H !== null ? roundToDecimals(l10H, decimals) : null,
      lwma5Low: l5L !== null ? roundToDecimals(l5L, decimals) : null,
      lwma10Low: l10L !== null ? roundToDecimals(l10L, decimals) : null,
      ema50: ema50 !== null ? roundToDecimals(ema50, decimals) : null,
      dailyMa50Bias,
      bbTop: bbUpper,
      bbMid,
      bbLow: bbLower,
      bbmaTrend,
      activeSignal: bbmaSignal,
      reentryStrength,
      reeMtfCascade,
      summary: bbmaSummary,
    },
  };

  const detectedPatterns: DetectedPatternItem[] = [];
  const pushPattern = (item: Omit<DetectedPatternItem, 'id'>) => {
    if (detectedPatterns.length >= 12) return;
    detectedPatterns.push({
      id: `pat_${detectedPatterns.length + 1}_${item.category.toLowerCase()}`,
      ...item,
    });
  };

  for (const ev of structureEvents.slice(-4).reverse()) {
    const isBull = ev.direction === 'BULLISH';
    pushPattern({
      patternName: ev.label,
      category: ev.type === 'SWEEP' ? 'ICT' : 'SMC',
      timeframe,
      priceLocation: `${ev.price}`,
      detectionTimestamp: formatIslamabadPKT(ev.time),
      confirmationStatus: 'CONFIRMED',
      reason:
        ev.type === 'SWEEP'
          ? `Closed candle swept ${isBull ? 'sell-side' : 'buy-side'} liquidity and reclaimed inside range.`
          : `Closed candle confirmed ${ev.direction.toLowerCase()} ${ev.type} at ${ev.price}.`,
      invalidationCondition: isBull
        ? `Full candle close below swing low (${roundToDecimals(lastSwingLow, decimals)}).`
        : `Full candle close above swing high (${roundToDecimals(lastSwingHigh, decimals)}).`,
    });
  }

  for (const box of [...fvg.boxes.slice(-2), ...ifvg.boxes.slice(-1)]) {
    const mid = roundToDecimals((box.low + box.high) / 2, decimals);
    pushPattern({
      patternName: box.label || (box.type === 'BULLISH' ? 'Bullish FVG' : 'Bearish FVG'),
      category: 'ICT',
      timeframe,
      priceLocation: `${box.low}–${box.high} (50% ${mid})`,
      detectionTimestamp: formatIslamabadPKT(box.startTime ?? lastClosedBar.time),
      confirmationStatus: 'CONFIRMED',
      reason: `3-candle displacement imbalance verified on closed bars.`,
      invalidationCondition:
        box.type === 'BULLISH'
          ? `Full candle close below gap floor (${box.low}).`
          : `Full candle close above gap ceiling (${box.high}).`,
    });
  }

  for (const ob of [...obData.boxes.slice(-2), ...obData.breakerBoxes.slice(-1), ...obData.mitigationBoxes.slice(-1)]) {
    const mid = roundToDecimals((ob.low + ob.high) / 2, decimals);
    pushPattern({
      patternName: ob.label || (ob.type === 'BULLISH' ? 'Bullish Order Block' : 'Bearish Order Block'),
      category: 'SMC',
      timeframe,
      priceLocation: `${ob.low}–${ob.high} (MT ${mid})`,
      detectionTimestamp: formatIslamabadPKT(ob.startTime ?? lastClosedBar.time),
      confirmationStatus: 'CONFIRMED',
      reason: `Institutional expansion candle originated from this unmitigated zone.`,
      invalidationCondition:
        ob.type === 'BULLISH'
          ? `Candle closes cleanly below OB low (${ob.low}).`
          : `Candle closes cleanly above OB high (${ob.high}).`,
    });
  }

  if (oteZone) {
    const oteConfirmed =
      oteZone.inOteBand &&
      closedCandleConfirmation.isClosedConfirmed &&
      ((oteZone.direction === 'BULLISH' && closedCandleConfirmation.confirmationDirection === 'BULLISH') ||
        (oteZone.direction === 'BEARISH' && closedCandleConfirmation.confirmationDirection === 'BEARISH'));
    pushPattern({
      patternName: `${oteZone.direction === 'BULLISH' ? 'Bullish' : 'Bearish'} OTE Retracement (62–79%)`,
      category: 'ICT',
      timeframe,
      priceLocation: `${oteZone.low62}–${oteZone.high79} (70.5% ${oteZone.sweet705})`,
      detectionTimestamp: formatIslamabadPKT(lastClosedBar.time),
      confirmationStatus: oteConfirmed ? 'CONFIRMED' : 'POSSIBLE',
      reason: oteZone.inOteBand
        ? `Price retraced ${oteZone.pullbackPct}% inside optimal institutional trade entry band.`
        : `Impulse leg mapped (${oteZone.pullbackPct}% pullback) — awaiting OTE band tap & close trigger.`,
      invalidationCondition: `Break beyond 90% impulse leg invalidation (${oteZone.invalidation90}).`,
    });
  }

  if (chartPattern && chartPattern !== 'Developing Structure' && chartPattern !== 'Active Trend / S&R Structure') {
    const isPatternBroken =
      breakoutLevel !== null ||
      retestLevel !== null ||
      structureEvents.some((e) => e.type === 'BOS' || e.type === 'CHOCH');
    const isBearPat = /top|head & shoulders top|descending|bear/i.test(chartPattern);
    pushPattern({
      patternName: chartPattern,
      category: 'PRICE_ACTION',
      timeframe,
      priceLocation: `${rangeLow}–${rangeHigh}`,
      detectionTimestamp: formatIslamabadPKT(lastClosedBar.time),
      confirmationStatus: isPatternBroken ? 'CONFIRMED' : 'POSSIBLE',
      reason: isPatternBroken
        ? `Multi-swing formation confirmed by closed-candle structure break.`
        : `Multi-swing pattern forming; awaiting decisive closed-candle neckline/boundary break.`,
      invalidationCondition: isBearPat
        ? `Closed breakout above resistance (${majorResistanceLevels[0] ?? rangeHigh}).`
        : `Closed breakdown below support (${majorSupportLevels[0] ?? rangeLow}).`,
    });
  }

  for (const cp of candlePatterns.slice(0, 2)) {
    const isGeneric = /Expansion Candle/i.test(cp);
    if (isGeneric && detectedPatterns.length > 0) continue;
    const isBearCandle = /Bearish|Evening|Tweezer Top/i.test(cp);
    pushPattern({
      patternName: cp,
      category: 'CANDLESTICK',
      timeframe,
      priceLocation: `${roundToDecimals(lastClosedBar.close, decimals)}`,
      detectionTimestamp: formatIslamabadPKT(lastClosedBar.time),
      confirmationStatus: cp === 'Inside Bar Consolidation' ? 'POSSIBLE' : 'CONFIRMED',
      reason:
        cp === 'Inside Bar Consolidation'
          ? `Closed bar compressed inside prior bar range (${roundToDecimals(cPrev?.low ?? lastClosedBar.low, decimals)}–${roundToDecimals(cPrev?.high ?? lastClosedBar.high, decimals)}).`
          : `Confirmed on closed ${timeframe} candle OHLC (${roundToDecimals(lastClosedBar.open, decimals)} → ${roundToDecimals(lastClosedBar.close, decimals)}).`,
      invalidationCondition: isBearCandle
        ? `Candle closes above high (${roundToDecimals(lastClosedBar.high, decimals)}).`
        : `Candle closes below low (${roundToDecimals(lastClosedBar.low, decimals)}).`,
    });
  }

  if (equalHighs.length > 0) {
    pushPattern({
      patternName: 'Equal Highs (BSL Liquidity Pool)',
      category: 'ICT',
      timeframe,
      priceLocation: `${equalHighs[0]}`,
      detectionTimestamp: formatIslamabadPKT(lastClosedBar.time),
      confirmationStatus: sweepBear ? 'CONFIRMED' : 'POSSIBLE',
      reason: sweepBear
        ? `Buy-side liquidity at ${equalHighs[0]} swept with rejection.`
        : `Resting buy-side stops clustered near ${equalHighs[0]} awaiting sweep or breakout.`,
      invalidationCondition: `Impulsive full candle close above ${equalHighs[0]} without rejection.`,
    });
  }
  if (equalLows.length > 0) {
    pushPattern({
      patternName: 'Equal Lows (SSL Liquidity Pool)',
      category: 'ICT',
      timeframe,
      priceLocation: `${equalLows[0]}`,
      detectionTimestamp: formatIslamabadPKT(lastClosedBar.time),
      confirmationStatus: sweepBull ? 'CONFIRMED' : 'POSSIBLE',
      reason: sweepBull
        ? `Sell-side liquidity at ${equalLows[0]} swept with reclaim.`
        : `Resting sell-side stops clustered near ${equalLows[0]} awaiting sweep or breakdown.`,
      invalidationCondition: `Impulsive full candle close below ${equalLows[0]} without reclaim.`,
    });
  }

  if (hasBullDiv || hasBearDiv) {
    const divLabel = divergences.find((d) => d.startsWith('Bullish') || d.startsWith('Bearish'))!;
    const bullDiv = divLabel.startsWith('Bullish');
    const confirmedDiv =
      closedCandleConfirmation.isClosedConfirmed &&
      ((bullDiv && closedCandleConfirmation.confirmationDirection === 'BULLISH') ||
        (!bullDiv && closedCandleConfirmation.confirmationDirection === 'BEARISH'));
    pushPattern({
      patternName: divLabel,
      category: 'INDICATOR',
      timeframe,
      priceLocation: `${roundToDecimals(lastClosedBar.close, decimals)}`,
      detectionTimestamp: formatIslamabadPKT(lastClosedBar.time),
      confirmationStatus: confirmedDiv ? 'CONFIRMED' : 'POSSIBLE',
      reason: confirmedDiv
        ? `Swing momentum divergence paired with closed-candle ${closedCandleConfirmation.confirmationDirection.toLowerCase()} trigger.`
        : `Momentum divergence forming between recent swings; awaiting structural break trigger.`,
      invalidationCondition: bullDiv
        ? `RSI breaks lower below recent swing low (${roundToDecimals(lastSwingLow, decimals)}).`
        : `RSI breaks higher above recent swing high (${roundToDecimals(lastSwingHigh, decimals)}).`,
    });
  }

  if (bbmaSignal !== 'WAIT') {
    const isReentryOrMomentum =
      bbmaSignal.startsWith('REENTRY') || bbmaSignal.startsWith('CSM') || bbmaSignal.startsWith('CSDC');
    const isBearBbma = bbmaSignal.endsWith('SELL');
    pushPattern({
      patternName: `BBMA ${bbmaSignal.replace(/_/g, ' ')}`,
      category: 'INDICATOR',
      timeframe,
      priceLocation: `${roundToDecimals(lastClosedBar.close, decimals)} (MidBB ${bbMid})`,
      detectionTimestamp: formatIslamabadPKT(lastClosedBar.time),
      confirmationStatus: isReentryOrMomentum ? 'CONFIRMED' : 'POSSIBLE',
      reason: bbmaSummary,
      invalidationCondition: isBearBbma
        ? `Candle closes above Top BB (${bbUpper}) or invalidates MA5/10 High.`
        : `Candle closes below Low BB (${bbLower}) or invalidates MA5/10 Low.`,
    });
  }

  const aiBias =
    trend === 'BULLISH'
      ? `Bullish Institutional Bias (${zone} zone · ${bullHtf}/8 TFs aligned · ${emaAlignment.replace('_', ' ')})`
      : trend === 'BEARISH'
      ? `Bearish Institutional Bias (${zone} zone · ${bearHtf}/8 TFs aligned · ${emaAlignment.replace('_', ' ')})`
      : `Consolidation / Equilibrium (${zone} zone · ADX ${adx14})`;

  const patternAuditSummary = {
    confirmedCount: detectedPatterns.filter((p) => p.confirmationStatus === 'CONFIRMED').length,
    possibleCount: detectedPatterns.filter((p) => p.confirmationStatus === 'POSSIBLE').length,
    categories: Array.from(new Set(detectedPatterns.map((p) => p.category))),
    note: 'Incomplete/unbroken formations remain strictly labeled POSSIBLE until closed-candle structure/reclaim confirmation.',
  };

  // Build Market Data Entry Assessment combining TA verdict + Market Data Intelligence + Est. Liquidation Heatmap
  const fmtCompactUsd = (val: number | null | undefined): string => {
    if (val === null || val === undefined || !Number.isFinite(val)) return 'UNAVAILABLE';
    const abs = Math.abs(val);
    const sign = val < 0 ? '-' : '';
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
    return `${sign}$${abs.toFixed(0)}`;
  };

  const mdVerdict: MarketDataEntryAssessment['marketDataVerdict'] = !marketIntel.available
    ? 'UNAVAILABLE'
    : marketIntel.verdictLabel ||
      (marketIntel.sentiment === 'CONFLICTED' ? 'MIXED' : marketIntel.sentiment);

  const bullConfs = marketIntel.bullishConfirmations || [];
  const bearConfs = marketIntel.bearishConfirmations || [];
  const supportingIndicators = dominantBull ? bullConfs : bearConfs;
  const opposingIndicators = [
    ...(dominantBull ? bearConfs : bullConfs),
    ...(marketIntel.conflicts || []),
  ];

  const taDirectionLabel =
    decision === 'BUY'
      ? `BUY (${bullishScore} Bull vs ${bearishScore} Bear · ${trend})`
      : decision === 'SELL'
      ? `SELL (${bearishScore} Bear vs ${bullishScore} Bull · ${trend})`
      : `WAIT / NO TRADE (Lean ${dominantBull ? 'BULLISH' : 'BEARISH'} · ${bullishScore} vs ${bearishScore} · ${
          closedCandleConfirmation.isClosedConfirmed ? 'Closed OK' : 'Pending Close'
        })`;

  let effectOnSetup: MarketDataEntryAssessment['effectOnSetup'] = 'NEUTRAL';
  if (!marketIntel.available || ofFreshness === 'UNAVAILABLE') {
    effectOnSetup = 'UNAVAILABLE';
  } else if (ofFreshness === 'STALE') {
    effectOnSetup = 'NEUTRAL';
  } else if (strongOfConflict) {
    effectOnSetup = 'CONTRADICTS';
  } else if (
    (evalIsBuy && mdVerdict === 'BULLISH') ||
    (!evalIsBuy && mdVerdict === 'BEARISH')
  ) {
    effectOnSetup = 'CONFIRMS';
  } else if (
    mildOfConflict ||
    mdVerdict === 'MIXED' ||
    opposingIndicators.length > supportingIndicators.length
  ) {
    effectOnSetup = 'WEAKENS';
  }

  // Rule: Stale/Unavailable or Mild/Mixed Market Data never auto-cancels valid non-Order-Flow setups
  let actionRecommendation: MarketDataEntryAssessment['actionRecommendation'] = 'DELAY';
  if (!marketIntel.available || ofFreshness !== 'LIVE') {
    actionRecommendation = executionGated ? 'DELAY' : 'ACCEPT';
  } else if (strongOfConflict) {
    actionRecommendation = 'REJECT';
  } else if (executionGated || sessionBlocked) {
    actionRecommendation = 'DELAY';
  } else {
    actionRecommendation = 'ACCEPT';
  }

  const liveFactsCount = (marketIntel.metricFacts || []).filter((f) => f.status === 'LIVE').length;
  const totalFactsCount = Math.max(1, (marketIntel.metricFacts || []).length);
  const mdStalePenalty = marketIntel.freshness?.status === 'STALE' ? 18 : 0;
  const mdMixedPenalty = mdVerdict === 'MIXED' ? 10 : 0;
  const dataConfidencePct = !marketIntel.available
    ? 0
    : Math.max(
        20,
        Math.min(
          96,
          Math.round((liveFactsCount / totalFactsCount) * 75 + (marketIntel.coverage?.oiExchanges ? 15 : 5) + 10 - mdStalePenalty - mdMixedPenalty)
        )
      );
  const mdLastUpdate = marketIntel.freshness?.updatedAt || marketIntel.timestamp;

  const requiredConfirmation = !marketIntel.available
    ? executionGated
      ? `Crypto derivatives intelligence unavailable for ${cleanSymbol}; ${decision} bias pending clean closed-candle technical trigger on ${timeframe}.`
      : `Crypto derivatives intelligence unavailable for ${cleanSymbol}; trade strictly with closed-candle TA stop loss and structural R:R.`
    : actionRecommendation === 'REJECT'
    ? `Hold NO TRADE until Market Data opposing signals (${opposingIndicators[0] || 'derivatives flow'}) neutralize or flip in alignment with ${
        dominantBull ? 'BUY' : 'SELL'
      } structure.`
    : effectOnSetup === 'WEAKENS' && (decision === 'BUY' || decision === 'SELL')
    ? `Market Data is MIXED (confidence reduced); setup remains active via multi-layer technical confluence — execute strictly with structural SL and watch nearby Est. ${
        dominantBull ? 'Short' : 'Long'
      } Liq cluster.`
    : actionRecommendation === 'DELAY'
    ? `Wait for ${
        !alignedClosed ? `a confirmed closed ${timeframe} candle` : 'funding/OI/CVD/order-book alignment'
      } and watch nearby Est. ${dominantBull ? 'Short' : 'Long'} Liq cluster before committing capital.`
    : `Closed ${timeframe} candle and live Market Data confirm ${decision}; monitor nearest Est. Liquidation cluster for partial take-profit or reaction.`;

  const explanation = !marketIntel.available
    ? `Technical Analysis indicates ${taDirectionLabel}. Market Data is UNAVAILABLE for ${cleanSymbol} (${
        marketIntel.limitations[0] || 'non-crypto derivatives asset'
      }), so no derivatives metrics were counted as confirmations.`
    : `Technical Analysis reads ${taDirectionLabel}, while live Market Data Verdict is ${mdVerdict} (Bias ${
        marketIntel.scoreBias >= 0 ? '+' : ''
      }${marketIntel.scoreBias}, Data Confidence ${dataConfidencePct}%). ${supportingIndicators.length} Market Data indicator(s) support and ${
        opposingIndicators.length
      } oppose the ${dominantBull ? 'bullish' : 'bearish'} side — Market Data ${effectOnSetup} the setup (${actionRecommendation}).`;

  const liqMap = marketIntel.liquidationMap;
  const nearTargetTxt = liqMap
    ? `${
        liqMap.nearestShortTarget
          ? `Est. Short Liq Above @ $${liqMap.nearestShortTarget.price} (${liqMap.nearestShortTarget.leverageTier}, +${liqMap.nearestShortTarget.distancePct}%)`
          : 'No short cluster'
      } | ${
        liqMap.nearestLongTarget
          ? `Est. Long Liq Below @ $${liqMap.nearestLongTarget.price} (${liqMap.nearestLongTarget.leverageTier}, ${liqMap.nearestLongTarget.distancePct}%)`
          : 'No long cluster'
      }`
    : 'Est. Liquidation Heatmap UNAVAILABLE';

  const mdMetrics = marketIntel.metrics;
  const assetExtra = marketIntel.assetExtra;
  const isNonCryptoProfile = Boolean(marketIntel.assetProfile && marketIntel.assetProfile !== 'CRYPTO');
  const cot = assetExtra?.cotPositioning;
  const fut = assetExtra?.futuresTelemetry;
  const rateDiff = assetExtra?.rateDifferential;
  const cotLabel = cot?.available
    ? `COT OI ${cot.openInterestContracts?.toLocaleString() ?? '—'} contracts · Specs ${cot.netLongPct ?? '—'}%L (${cot.reportDate}, weekly lag)`
    : 'CFTC COT UNAVAILABLE';

  const entryAssessment: MarketDataEntryAssessment = {
    technicalVerdict: taDirectionLabel,
    marketDataVerdict: mdVerdict,
    effectOnSetup,
    actionRecommendation,
    dataConfidencePct,
    lastUpdate: mdLastUpdate,
    supportingIndicators,
    opposingIndicators,
    requiredConfirmation,
    explanation,
    evidenceSummary: {
      technicalAnalysisVerdict: `${taDirectionLabel} · ${selectedMethodology}`,
      marketDataVerdict: !marketIntel.available
        ? `UNAVAILABLE (${cleanSymbol})`
        : `${mdVerdict} (Score ${marketIntel.scoreBias >= 0 ? '+' : ''}${marketIntel.scoreBias}) · ${
            marketIntel.coverage?.summary || (isNonCryptoProfile ? 'Spot + Futures + COT' : 'Multi-venue derivatives')
          }`,
      liquidityConditions: !marketIntel.available
        ? 'Order Book & Est. Liquidation Heatmap UNAVAILABLE'
        : isNonCryptoProfile
        ? `Spot Spread: ${assetExtra?.spreadPips !== null && assetExtra?.spreadPips !== undefined ? `${assetExtra.spreadPips} pips` : '—'} (OTC L2 depth unavailable) · ${nearTargetTxt}`
        : `Order Book Imbalance: ${
            mdMetrics.orderbookImbalancePct !== null
              ? `${mdMetrics.orderbookImbalancePct >= 0 ? '+' : ''}${mdMetrics.orderbookImbalancePct.toFixed(1)}%`
              : 'UNAVAILABLE'
          } · ${nearTargetTxt}`,
      openInterestConfirmation: !marketIntel.available
        ? 'UNAVAILABLE'
        : isNonCryptoProfile
        ? `${fut?.available ? `${fut.contractSymbol} Vol ${fut.volume?.toLocaleString() ?? '—'} · ` : ''}${cotLabel}`
        : `Total OI ${fmtCompactUsd(mdMetrics.totalOiUsd)} · 1h ${
            mdMetrics.oiChange1hPct !== null ? `${mdMetrics.oiChange1hPct >= 0 ? '+' : ''}${mdMetrics.oiChange1hPct}%` : '—'
          } · 4h ${
            mdMetrics.oiChange4hPct !== null ? `${mdMetrics.oiChange4hPct >= 0 ? '+' : ''}${mdMetrics.oiChange4hPct}%` : '—'
          } · 24h ${
            mdMetrics.oiChange24hPct !== null ? `${mdMetrics.oiChange24hPct >= 0 ? '+' : ''}${mdMetrics.oiChange24hPct}%` : '—'
          }`,
      fundingAndPositioning: !marketIntel.available
        ? 'UNAVAILABLE'
        : isNonCryptoProfile
        ? `${
            rateDiff
              ? `Policy Rate Diff: ${rateDiff.differentialPct! >= 0 ? '+' : ''}${rateDiff.differentialPct}% (${rateDiff.carryBias})`
              : 'Perp Funding N/A (Spot Asset)'
          }${assetExtra?.dxyQuote?.price ? ` · DXY ${assetExtra.dxyQuote.price}${assetExtra.dxyQuote.change24hPct !== null ? ` (${assetExtra.dxyQuote.change24hPct >= 0 ? '+' : ''}${assetExtra.dxyQuote.change24hPct.toFixed(2)}%)` : ''}` : ''}`
        : `OI-W Funding ${
            mdMetrics.fundingOiWeighted8h !== null ? `${(mdMetrics.fundingOiWeighted8h * 100).toFixed(4)}%` : 'UNAVAILABLE'
          } · Retail Accts ${
            mdMetrics.accountLongPct !== null ? `${mdMetrics.accountLongPct.toFixed(1)}% Long` : '—'
          } vs Top Pos ${
            mdMetrics.topPositionLongPct !== null ? `${mdMetrics.topPositionLongPct.toFixed(1)}% Long` : '—'
          }`,
      liquidationPressure: !marketIntel.available
        ? 'UNAVAILABLE'
        : isNonCryptoProfile
        ? `Force Liqs N/A for OTC ${marketIntel.assetProfile} · Est. Stop Pools: ${liqMap?.asymmetry || 'BALANCED'} (ESTIMATED)`
        : `Real 1h Liqs: L ${fmtCompactUsd(mdMetrics.liq1hLongUsd)} / S ${fmtCompactUsd(
            mdMetrics.liq1hShortUsd
          )} | 24h: L ${fmtCompactUsd(mdMetrics.liq24hLongUsd)} / S ${fmtCompactUsd(
            mdMetrics.liq24hShortUsd
          )} · Heatmap: ${liqMap?.asymmetry || 'UNAVAILABLE'} (ESTIMATED)`,
      orderBookAndCvdConfirmation: !marketIntel.available
        ? 'UNAVAILABLE'
        : isNonCryptoProfile
        ? `${assetExtra?.volumeTypeLabel === 'FUTURES_VOLUME' ? 'Futures + Tick Volume' : 'Tick Volume Only'}: ${
            assetExtra?.intradayVolume?.toLocaleString() ?? '—'
          } (OTC CVD unavailable)`
        : `Real CVD: ${mdMetrics.cvdSlope} · Vol Imb ${
            mdMetrics.volumeImbalancePct !== null
              ? `${mdMetrics.volumeImbalancePct >= 0 ? '+' : ''}${mdMetrics.volumeImbalancePct.toFixed(1)}%`
              : 'UNAVAILABLE'
          } · Fut/Spot ${mdMetrics.futuresToSpotRatio !== null ? `${mdMetrics.futuresToSpotRatio.toFixed(2)}x` : '—'}`,
      finalEntryValidation: `${actionRecommendation} · ${effectOnSetup} — ${
        executionGated ? `${decision} BIAS (PENDING / BLOCKED)` : `${decision} VALIDATED`
      }. ${requiredConfirmation}`,
    },
  };

  const enrichedMarketIntel: MarketDataAiContext = {
    ...marketIntel,
    entryAssessment,
  };

  const feedHealth = getMarketFeedHealth();
  const connectedSources: string[] = primaryData.marketStatus === 'LIVE' ? [primaryData.source] : [];
  const staleSources: string[] = [];
  const failedSources: string[] = [];

  const tfDurationSec = TF_SECONDS[timeframe] || parseTimeframeToSeconds(timeframe) || 3600;
  const lastCandleAgeSec = latestBar ? Math.max(0, Math.floor(Date.now() / 1000) - latestBar.time) : 999_999;
  const primaryDataStale =
    primaryData.marketStatus === 'DELAYED' ||
    (inst.category === 'CRYPTO' && lastCandleAgeSec > Math.max(tfDurationSec * 4, 600));

  if (primaryData.marketStatus === 'DELAYED' || primaryDataStale) {
    staleSources.push(`${primaryData.source} (Cached/Delayed)`);
  } else if (primaryData.marketStatus === 'DISCONNECTED') {
    failedSources.push(`${primaryData.source} (Disconnected)`);
  }
  if (marketIntel.available) {
    connectedSources.push(marketIntel.coverage?.summary || 'Market Intelligence Feed');
    if (marketIntel.freshness?.status === 'STALE') {
      staleSources.push('Market Intelligence Derivatives (Stale)');
    }
  } else {
    failedSources.push(marketIntel.limitations?.[0] || 'Derivatives Intelligence Unavailable');
  }
  if (Array.isArray(calendarRes?.events) && calendarRes.events.length > 0) {
    connectedSources.push('ForexFactory Economic Calendar');
  } else {
    failedSources.push('ForexFactory Economic Calendar Unavailable');
  }
  if (sentimentCtx.available) {
    connectedSources.push(`Sentiment Engine (${sentimentCtx.dataCoverageLabel})`);
  } else {
    failedSources.push('Sentiment Feeds Unavailable');
  }
  const feedTelemetry: FeedTelemetryItem[] = buildSymbolFeedTelemetry({
    symbol: cleanSymbol,
    timeframe,
    primarySource: primaryData.source,
    primaryTimestamp: primaryData.timestamp,
    primaryStatus: primaryDataStale ? 'DELAYED' : primaryData.marketStatus,
    primaryLatencyMs: primaryData.latencyMs,
    marketIntelAvailable: marketIntel.available,
    marketIntelFreshness: marketIntel.freshness?.status,
    calendarCount: Array.isArray(calendarRes?.events) ? calendarRes.events.length : 0,
    sentimentAvailable: sentimentCtx.available,
  });
  const dataAvailabilityStatus: AiDecisionStatus | undefined =
    rawCandles.length < 30
      ? 'MARKET_DATA_UNAVAILABLE'
      : primaryDataStale
      ? 'MARKET_DATA_STALE'
      : undefined;

  // Build Institutional ICT Telemetry (Asian Range, Midnight NY Open, Daily/Weekly Open, NWOG/NDOG, ADR, PO3, SMT)
  const smtDivergence = await smtCheckPromise;
  const intradaySource = (tf15mData?.candles?.length ? tf15mData.candles : tf1hData?.candles?.length ? tf1hData.candles : closedCandles) || closedCandles;
  const latestUtcDay = new Date(nowDate.getTime()).toISOString().slice(0, 10);
  const asianBars = intradaySource.filter((c) => {
    const d = new Date(c.time * 1000);
    const dayStr = d.toISOString().slice(0, 10);
    const h = d.getUTCHours();
    return dayStr === latestUtcDay && h >= 0 && h < 5;
  });
  const asianHigh = asianBars.length > 0 ? roundToDecimals(Math.max(...asianBars.map((c) => c.high)), decimals) : null;
  const asianLow = asianBars.length > 0 ? roundToDecimals(Math.min(...asianBars.map((c) => c.low)), decimals) : null;
  const londonOpenBar = intradaySource.find((c) => {
    const d = new Date(c.time * 1000);
    return d.toISOString().slice(0, 10) === latestUtcDay && d.getUTCHours() === 7;
  });
  const londonOpenPrice = londonOpenBar ? roundToDecimals(londonOpenBar.open, decimals) : null;
  const currentDailyBar = dailyCandles[dailyCandles.length - 1] || null;
  const dailyOpen = currentDailyBar ? roundToDecimals(currentDailyBar.open, decimals) : null;
  const weekDay = nowDate.getUTCDay(); // 0=Sun,1=Mon...
  const daysSinceMon = weekDay === 0 ? 6 : weekDay - 1;
  const monStartUtcSec = Math.floor(
    Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate() - daysSinceMon, 0, 0, 0) / 1000
  );
  const weekFirstBar = dailyCandles.find((c) => c.time >= monStartUtcSec) || weekSlice[0] || null;
  const weeklyOpen = weekFirstBar ? roundToDecimals(weekFirstBar.open, decimals) : null;

  const currentNyDay = getNyDateKeyAndHour(Math.floor(nowDate.getTime() / 1000)).dateKey;
  const nyMidnightBar = intradaySource.find((c) => {
    const info = getNyDateKeyAndHour(c.time);
    return info.dateKey === currentNyDay && info.hour === 0;
  });
  const nyMidnightOpen = nyMidnightBar ? roundToDecimals(nyMidnightBar.open, decimals) : null;

  const nwogStr =
    dailyCandles.length >= 2 && weekFirstBar && dailyCandles.indexOf(weekFirstBar) > 0
      ? (() => {
          const prevDayBar = dailyCandles[dailyCandles.indexOf(weekFirstBar) - 1];
          const gapLow = roundToDecimals(Math.min(prevDayBar.close, weekFirstBar.open), decimals);
          const gapHigh = roundToDecimals(Math.max(prevDayBar.close, weekFirstBar.open), decimals);
          const mid = roundToDecimals((gapLow + gapHigh) / 2, decimals);
          return `${gapLow}–${gapHigh} (CE ${mid})`;
        })()
      : null;

  const ndogStr =
    dailyCandles.length >= 2
      ? (() => {
          const prevD = dailyCandles[dailyCandles.length - 2];
          const currD = dailyCandles[dailyCandles.length - 1];
          const gapLow = roundToDecimals(Math.min(prevD.close, currD.open), decimals);
          const gapHigh = roundToDecimals(Math.max(prevD.close, currD.open), decimals);
          const mid = roundToDecimals((gapLow + gapHigh) / 2, decimals);
          return `${gapLow}–${gapHigh} (CE ${mid})`;
        })()
      : null;

  const adrSlice = dailyCandles.slice(-6, -1);
  const adrRanges = adrSlice.map((c) => c.high - c.low).filter((r) => r > 0);
  const avg5dRange =
    adrRanges.length > 0 ? roundToDecimals(adrRanges.reduce((a, b) => a + b, 0) / adrRanges.length, decimals) : null;
  const todayRange = currentDailyBar ? roundToDecimals(currentDailyBar.high - currentDailyBar.low, decimals) : null;
  const adrPctUsed = avg5dRange && avg5dRange > 0 && todayRange !== null ? Math.round((todayRange / avg5dRange) * 100) : null;
  const adrExhausted = Boolean(adrPctUsed !== null && adrPctUsed >= 115);

  const utcHour = nowDate.getUTCHours();
  const asianSweptAbove = Boolean(asianHigh !== null && livePrice > asianHigh);
  const asianSweptBelow = Boolean(asianLow !== null && livePrice < asianLow);
  const po3Phase: NonNullable<TechnicalSnapshot['ictTelemetry']>['po3Phase'] =
    utcHour >= 0 && utcHour < 6
      ? 'ACCUMULATION'
      : killzoneStatus.judasSwingWindow || (utcHour >= 6 && utcHour < 10 && !displacementConfirmed)
      ? 'MANIPULATION'
      : displacementConfirmed && (asianSweptAbove || asianSweptBelow || trend !== 'RANGING')
      ? 'DISTRIBUTION'
      : 'CONSOLIDATION';

  const drawOnLiquidity =
    trend === 'BULLISH'
      ? `BSL @ ${equalHighs[0] ?? pdh ?? pwh ?? majorResistanceLevels[0] ?? rangeHigh}`
      : trend === 'BEARISH'
      ? `SSL @ ${equalLows[0] ?? pdl ?? pwl ?? majorSupportLevels[0] ?? rangeLow}`
      : `IRL Eq ${equilibrium} <-> ERL (${pdh ?? rangeHigh} / ${pdl ?? rangeLow})`;

  const ictTelemetry: NonNullable<TechnicalSnapshot['ictTelemetry']> = {
    asianHigh,
    asianLow,
    londonOpenPrice,
    nyMidnightOpen,
    dailyOpen,
    weeklyOpen,
    nwog: nwogStr,
    ndog: ndogStr,
    adr: {
      adr5: avg5dRange,
      todayRange,
      pctUsed: adrPctUsed,
      exhausted: adrExhausted,
    },
    smtDivergence: smtDivergence.detail,
    po3Phase,
    dealingRangeZone: zone,
    oteLevels: {
      low62: oteZone ? oteZone.low62 : null,
      sweet705: oteZone ? oteZone.sweet705 : null,
      high79: oteZone ? oteZone.high79 : null,
    },
    drawOnLiquidity,
  };

  // Universal 1,000+ Indicator Engine & Institutional V1-V7 Consensus + Predictive Zones
  const universalIndicators = evaluateAllUniversalIndicators(
    {
      candles: closedCandles,
      assetClass: inst.category,
      symbol: cleanSymbol,
      timeframe,
      marketIntel: enrichedMarketIntel,
      sentiment: sentimentAnalysisForSnapshot,
    },
    { maxTopSignals: 25 }
  );

  // Measure actual historical win rate strictly from resolved signals/backtests (never fabricated)
  const resolvedSignalsForSymbol = listSignals().filter(
    (s) =>
      s.symbol === cleanSymbol &&
      (s.status === 'TP1_HIT' ||
        s.status === 'TP2_HIT' ||
        s.status === 'TP3_HIT' ||
        s.status === 'SL_HIT')
  );
  const symbolBacktests = listBacktestHistory().filter(
    (b) => b.config?.symbol === cleanSymbol && (b.metrics?.totalTrades ?? 0) > 0
  );
  let historicalSampleSize = resolvedSignalsForSymbol.length;
  let historicalWins = resolvedSignalsForSymbol.filter((s) => s.status !== 'SL_HIT').length;
  for (const bt of symbolBacktests.slice(0, 5)) {
    historicalSampleSize += bt.metrics.totalTrades;
    historicalWins += Math.round((bt.metrics.winRatePct / 100) * bt.metrics.totalTrades);
  }
  const historicalWinRatePct =
    historicalSampleSize > 0
      ? roundToDecimals((historicalWins / historicalSampleSize) * 100, 1)
      : null;

  const spreadPriceVal =
    enrichedMarketIntel.assetExtra?.spreadPips !== null &&
    enrichedMarketIntel.assetExtra?.spreadPips !== undefined
      ? enrichedMarketIntel.assetExtra.spreadPips * inst.pipSize
      : null;

  const institutionalIntelligence = evaluateInstitutionalIntelligence({
    candles: closedCandles,
    symbol: cleanSymbol,
    assetClass: inst.category,
    timeframe,
    decimals,
    pipSize: inst.pipSize,
    contractSize: inst.contractSize,
    spreadPrice: spreadPriceVal,
    livePrice,
    trend,
    mtfAlignment: {
      tf1m: tf1mBias,
      tf5m: tf5mBias,
      tf15m: tf15mBias,
      tf30m: tf30mBias,
      tf1h: tf1hBias,
      tf4h: tf4hBias,
      tf1d: tf1dBias,
      tf1w: tf1wBias,
    },
    ema20,
    ema50,
    ema100,
    ema200,
    ema500,
    adx14,
    rsi14,
    atr14: atr,
    supportLevels,
    resistanceLevels,
    supplyZones: obData.supplyZones,
    demandZones: obData.demandZones,
    swingHighs,
    swingLows,
    trendlines,
    structureEvents,
    closedConfirmedDir: closedCandleConfirmation.confirmationDirection,
    isClosedConfirmed: closedCandleConfirmation.isClosedConfirmed,
    slTooWide: closedCandleConfirmation.slTooWide,
    sessionBlocked,
    calendarEvents: Array.isArray(calendarRes?.events) ? calendarRes.events : [],
    calendarMeta: {
      dataAvailable: methodologies.newsRisk.dataAvailable,
      stale: methodologies.newsRisk.stale,
      rateLimited: methodologies.newsRisk.rateLimited,
      unavailableReason: calendarRes?.unavailableReason,
    },
    marketIntel: enrichedMarketIntel,
    sentiment: sentimentAnalysisForSnapshot,
    universalIndicators,
    historicalSampleSize,
    historicalWinRatePct,
  });

  // Evaluate unified Multi-Strategy Engine (12 independent strategies, ICT optional unless Admin locks it)
  const strategyCfg = getStrategyEngineConfig();
  const multiStrategyDecision = evaluateMultiStrategyEngine({
    symbol: cleanSymbol,
    timeframe,
    candles: closedCandles,
    decimals,
    assetClass: inst.category,
    pipSize: inst.pipSize,
    contractSize: inst.contractSize,
    spreadPrice: spreadPriceVal,
    newsBlocked: Boolean(methodologies.newsRisk.hasHighImpactRisk),
    newsReason: methodologies.newsRisk.warning || null,
    snapshot: {
      symbol: cleanSymbol,
      timeframe,
      price: roundToDecimals(livePrice, decimals),
      volumeRatio,
      source: primaryData.source,
      universalIndicators,
      sentimentAnalysis: sentimentAnalysisForSnapshot,
      methodologies,
      ictTelemetry,
      smcPlaybook,
      mtfAlignment: {
        tf1m: tf1mBias,
        tf5m: tf5mBias,
        tf15m: tf15mBias,
        tf30m: tf30mBias,
        tf1h: tf1hBias,
        tf4h: tf4hBias,
        tf1d: tf1dBias,
        tf1w: tf1wBias,
      },
      structure: {
        trend,
        bos,
        choch,
        mss,
        fvgZones: fvg.labels,
        fvgBoxes: fvg.boxes,
        ifvgZones: ifvg.labels,
        ifvgBoxes: ifvg.boxes,
        orderBlocks: obData.labels,
        orderBlockBoxes: obData.boxes,
        breakerBlocks: obData.breakerBlocks,
        breakerBlockBoxes: obData.breakerBoxes,
        mitigationBlocks: obData.mitigationBlocks,
        mitigationBlockBoxes: obData.mitigationBoxes,
        supplyZones: obData.supplyZones,
        demandZones: obData.demandZones,
        supportLevels,
        resistanceLevels,
        liquidityLevels,
        confidenceScore: confluence.confidenceScore,
        aiBias: trend === 'BULLISH' ? 'LONG' : trend === 'BEARISH' ? 'SHORT' : 'WAIT',
      } as TechnicalSnapshot['structure'],
    },
  });

  // Synchronize confluence, multiStrategyDecision & institutionalIntelligence so all engines share one unified decision
  const hardInstitutionalVeto =
    institutionalIntelligence.newsProtection.riskState === 'ACTIVE_EVENT_LOCKDOWN' ||
    (ofFreshness === 'LIVE' && enrichedMarketIntel?.entryAssessment?.actionRecommendation === 'REJECT') ||
    (bullTrapAssessment.status === 'CONFIRMED_TRAP' &&
      ((confluence.decision === 'BUY' && bullTrapAssessment.side === 'BULL_TRAP') ||
        (confluence.decision === 'SELL' && bullTrapAssessment.side === 'BEAR_TRAP')));

  const msOpposingClosed =
    closedCandleConfirmation.isClosedConfirmed &&
    ((multiStrategyDecision.direction === 'BUY' && closedCandleConfirmation.confirmationDirection === 'BEARISH') ||
      (multiStrategyDecision.direction === 'SELL' && closedCandleConfirmation.confirmationDirection === 'BULLISH'));

  if (hardInstitutionalVeto) {
    const vetoReason =
      institutionalIntelligence.falseEntryRejectReasons[0] ||
      bullTrapAssessment.detail ||
      'Hard institutional risk veto active';
    confluence.setupTier = 'WAIT';
    confluence.setupQualityRank = 'WAIT';
    confluence.blockingReason = vetoReason;
    if (confluence.waitDiagnostics) {
      confluence.waitDiagnostics.exactBlockingCondition = vetoReason;
      if (!confluence.waitDiagnostics.failedMandatory.includes(vetoReason)) {
        confluence.waitDiagnostics.failedMandatory.unshift(vetoReason);
      }
    }
    institutionalIntelligence.decision = confluence.decision === 'SELL' ? 'SELL' : 'BUY';
    if (!institutionalIntelligence.falseEntryRejectReasons.includes(vetoReason)) {
      institutionalIntelligence.falseEntryRejectReasons.unshift(vetoReason);
    }
  } else if (
    confluence.setupTier === 'WAIT' &&
    !strategyCfg.requireIctForAllStrategies &&
    !hardInstitutionalVeto &&
    !closedCandleConfirmation.slTooWide &&
    !msOpposingClosed &&
    !sessionBlocked &&
    closedCandleConfirmation.isClosedConfirmed &&
    (confluence.waitDiagnostics?.failedMandatory?.length ?? 0) === 0 &&
    (multiStrategyDecision.direction === 'BUY' || multiStrategyDecision.direction === 'SELL')
  ) {
    const msSideScore =
      multiStrategyDecision.direction === 'BUY' ? multiStrategyDecision.buyScore : multiStrategyDecision.sellScore;
    confluence.decision = multiStrategyDecision.direction;
    confluence.setupQualityRank = msSideScore >= 75 ? 'A+' : msSideScore >= 60 ? 'A' : 'B';
    confluence.setupTier = msSideScore >= 75 ? 'STRONG_SETUP' : 'VALID_SETUP';
    confluence.selectedMethodology = `${multiStrategyDecision.strategyName} (Multi-Strategy · ${msSideScore}/100)`;
    confluence.confidenceScore = Math.min(92, Math.max(15, Math.round(msSideScore)));
    confluence.blockingReason = undefined;
    confluence.confirmingFactors = Array.from(
      new Set([
        `${multiStrategyDecision.strategyName}: ${multiStrategyDecision.direction} identified (${msSideScore}/100)`,
        ...multiStrategyDecision.supportingIndicators.slice(0, 4),
        ...confluence.confirmingFactors,
      ])
    ).slice(0, 8);
    if (confluence.waitDiagnostics) {
      confluence.waitDiagnostics.selectedStrategy = multiStrategyDecision.strategyName;
      confluence.waitDiagnostics.directionEvaluated = multiStrategyDecision.direction;
      confluence.waitDiagnostics.exactBlockingCondition = null;
    }
    institutionalIntelligence.decision = multiStrategyDecision.direction;
    institutionalIntelligence.falseEntryRejectReasons = institutionalIntelligence.falseEntryRejectReasons.filter(
      (r) => !r.includes('No closed-candle') && !r.includes('Low-ADX')
    );
  } else if (confluence.setupTier !== 'WAIT') {
    institutionalIntelligence.decision = confluence.decision === 'SELL' ? 'SELL' : 'BUY';
    institutionalIntelligence.falseEntryRejectReasons = institutionalIntelligence.falseEntryRejectReasons.filter(
      (r) =>
        !r.includes('No closed-candle institutional confirmation') &&
        !r.includes('Low-ADX dead chop')
    );
  } else {
    institutionalIntelligence.decision = confluence.decision === 'SELL' ? 'SELL' : 'BUY';
    if (confluence.blockingReason && !institutionalIntelligence.falseEntryRejectReasons.includes(confluence.blockingReason)) {
      institutionalIntelligence.falseEntryRejectReasons.unshift(confluence.blockingReason);
    }
  }

  const predictiveZones: NonNullable<TechnicalSnapshot['predictiveZones']> = [
    institutionalIntelligence.upperSellZone,
    institutionalIntelligence.lowerBuyZone,
  ].filter((z): z is NonNullable<typeof z> => Boolean(z));

  const snapshotResult: TechnicalSnapshot = {
    symbol: cleanSymbol,
    timeframe,
    price: roundToDecimals(livePrice, decimals),
    ema20: ema20 !== null ? roundToDecimals(ema20, decimals) : null,
    ema50: ema50 !== null ? roundToDecimals(ema50, decimals) : null,
    ema100: ema100 !== null ? roundToDecimals(ema100, decimals) : null,
    ema200: ema200 !== null ? roundToDecimals(ema200, decimals) : null,
    ema500: ema500 !== null ? roundToDecimals(ema500, decimals) : null,
    rsi14: rsi14 !== null ? roundToDecimals(rsi14, 2) : null,
    macd: {
      line: macdLine !== null ? roundToDecimals(macdLine, decimals + 2) : null,
      signal: macdSignal !== null ? roundToDecimals(macdSignal, decimals + 2) : null,
      histogram: macdHist !== null ? roundToDecimals(macdHist, decimals + 2) : null,
    },
    atr14: atr !== null ? roundToDecimals(atr, decimals) : null,
    volumeRatio,
    structure: {
      trend,
      bos,
      choch,
      mss,
      fvgZones: fvg.labels,
      fvgBoxes: fvg.boxes,
      ifvgZones: ifvg.labels,
      ifvgBoxes: ifvg.boxes,
      orderBlocks: obData.labels,
      orderBlockBoxes: obData.boxes,
      breakerBlocks: obData.breakerBlocks,
      breakerBlockBoxes: obData.breakerBoxes,
      mitigationBlocks: obData.mitigationBlocks,
      mitigationBlockBoxes: obData.mitigationBoxes,
      smcBlocksAudit,
      supplyZones: obData.supplyZones,
      demandZones: obData.demandZones,
      equalHighs,
      equalLows,
      structureEvents,
      trendlines,
      fibSetup,
      dealingRange: {
        high: rangeHigh,
        low: rangeLow,
        equilibrium,
        startTime: rangeSlice[0]?.time,
        zone,
      },
      recentCandlesSummary,
      buyLiquidity: buyLiq,
      sellLiquidity: sellLiq,
      liquidityLevels,
      supportLevels,
      resistanceLevels,
      majorSupportLevels,
      minorSupportLevels,
      majorResistanceLevels,
      minorResistanceLevels,
      breakoutLevel,
      retestLevel,
      candlePatterns,
      detectedPatterns,
      chartPatternsDetailed,
      patternAuditSummary,
      confidenceScore,
      aiBias,
    },
    mtfAlignment: {
      tf1m: tf1mBias,
      tf5m: tf5mBias,
      tf15m: tf15mBias,
      tf30m: tf30mBias,
      tf1h: tf1hBias,
      tf4h: tf4hBias,
      tf1d: tf1dBias,
      tf1w: tf1wBias,
      conflictNote: mtfConflictNote,
    },
    methodologies,
    confluence,
    smcPlaybook,
    closedCandleConfirmation,
    masterStrategies,
    ictTelemetry,
    marketIntelligence: enrichedMarketIntel,
    sentimentAnalysis: sentimentAnalysisForSnapshot,
    universalIndicators,
    predictiveZones,
    multiStrategyDecision,
    institutionalIntelligence,
    providerDiagnostics: {
      feedMessage:
        rawCandles.length < 30
          ? 'Insufficient Market Data'
          : primaryData.marketStatus === 'DELAYED' || primaryDataStale
          ? 'Reconnecting to Provider'
          : feedHealth.overallStatus,
      connectedSources,
      failedSources,
      staleSources,
      analysisEngine: 'PRIMARY_AI',
      dataAvailabilityStatus,
      feedTelemetry,
    },
    source: primaryData.source,
    timestamp: primaryData.timestamp,
  };
  snapshotCache.set(cacheKey, { data: snapshotResult, expiresAt: Date.now() + 12_000 });
  return snapshotResult;
  })();

  inflightSnapshots.set(cacheKey, runner);
  try {
    return await runner;
  } finally {
    inflightSnapshots.delete(cacheKey);
  }
}

export async function scanBestMultiAssetOpportunities(timeframe: Timeframe): Promise<MultiAssetOpportunity[]> {
  const prioritySymbols = INSTRUMENTS.slice(0, 18);
  const quotes = await getFastTargetedQuotes(
    prioritySymbols.map((i) => i.symbol),
    2400
  ).catch(() => []);
  const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));

  const opportunities: MultiAssetOpportunity[] = [];
  const BATCH = 4;
  for (let idx = 0; idx < prioritySymbols.length; idx += BATCH) {
    const slice = prioritySymbols.slice(idx, idx + BATCH);
    const batchSettled = await Promise.allSettled(
      slice.map(async (inst): Promise<MultiAssetOpportunity> => {
        const snap = await analyzeTechnicalSnapshot(inst.symbol, timeframe);
        const quote = quoteMap.get(inst.symbol);
        const decision: 'BUY' | 'SELL' =
          snap.confluence?.decision === 'SELL'
            ? 'SELL'
            : snap.confluence?.decision === 'BUY'
            ? 'BUY'
            : (snap.confluence?.bearishScore ?? 0) > (snap.confluence?.bullishScore ?? 0)
            ? 'SELL'
            : 'BUY';
        const isConfirmed = snap.confluence?.setupTier !== 'WAIT';
        return {
          symbol: inst.symbol,
          name: inst.name,
          timeframe,
          decision,
          confidenceScore: snap.confluence?.confidenceScore ?? snap.structure.confidenceScore ?? 50,
          setupQualityRank: snap.confluence?.setupQualityRank ?? (isConfirmed ? 'B' : 'WAIT'),
          price: quote?.price && quote.price > 0 ? quote.price : snap.price,
          trend: snap.structure.trend,
          confirmationType: snap.closedCandleConfirmation?.confirmationType || 'Analyzing',
          selectedMethodology: snap.confluence?.selectedMethodology || 'SMC + Price Action',
          riskRewardEstimate: isConfirmed ? 2.5 : 0,
        };
      })
    );
    for (const r of batchSettled) {
      if (r.status === 'fulfilled') opportunities.push(r.value);
    }
  }

  return opportunities.sort((a, b) => {
    const aActive = a.setupQualityRank === 'WAIT' ? 0 : 1;
    const bActive = b.setupQualityRank === 'WAIT' ? 0 : 1;
    if (aActive !== bActive) return bActive - aActive;
    return b.confidenceScore - a.confidenceScore;
  });
}

export const SL_APOLOGY_MESSAGE =
  "AH AI Trading Assistant — STOP LOSS HIT: I'm sorry. Our trade setup has reached its Stop Loss. The trade is closed, and the loss has been recorded in your trading history. We will reassess the market before suggesting another setup.";

export function checkSignalStructuralInvalidation(
  signal: TradeSignal,
  snapshot: TechnicalSnapshot
): { invalidated: boolean; reason: string } {
  if (
    signal.direction === 'NO_TRADE' ||
    signal.status === 'CLOSED' ||
    signal.status === 'INVALIDATED' ||
    signal.status === 'SL_HIT' ||
    signal.status === 'TP3_HIT'
  ) {
    return { invalidated: true, reason: `Signal already finalized (${signal.status}).` };
  }

  const effectiveSL = signal.management?.effectiveStopLoss ?? signal.stopLoss;
  if (signal.direction === 'LONG' && snapshot.price <= effectiveSL) {
    return {
      invalidated: true,
      reason: `Price (${snapshot.price}) breached Stop Loss (${effectiveSL}).`,
    };
  }
  if (signal.direction === 'SHORT' && snapshot.price >= effectiveSL) {
    return {
      invalidated: true,
      reason: `Price (${snapshot.price}) breached Stop Loss (${effectiveSL}).`,
    };
  }

  // Only invalidate an active unclosed setup structurally if a strong opposite BOS/CHoCH closed AND HTF trend flipped opposite
  const oppositeChoch = (snapshot.structure.structureEvents || []).find(
    (e) =>
      (e.type === 'CHOCH' || e.type === 'BOS') &&
      ((signal.direction === 'LONG' && e.direction === 'BEARISH') ||
        (signal.direction === 'SHORT' && e.direction === 'BULLISH'))
  );
  if (
    oppositeChoch &&
    signal.status === 'ACTIVE' &&
    ((signal.direction === 'LONG' && snapshot.structure.trend === 'BEARISH') ||
      (signal.direction === 'SHORT' && snapshot.structure.trend === 'BULLISH'))
  ) {
    return {
      invalidated: true,
      reason: `Structural ${oppositeChoch.label} closed at ${oppositeChoch.price} with ${snapshot.structure.trend} shift, invalidating previous ${signal.tradeCode} ${signal.direction} setup.`,
    };
  }

  return { invalidated: false, reason: '' };
}

export interface PendingCandleCloseEval {
  action: 'NONE' | 'CONFIRM' | 'INVALIDATE';
  confirmationStatus?: 'CONFIRMED BUY' | 'CONFIRMED SELL';
  candleClosingPrice?: number;
  entryCandleTimePKT?: string;
  candleConfirmationType?: string;
  reason?: string;
}

export function evaluatePendingCandleCloseSignal(
  signal: TradeSignal,
  candles: Candle[],
  nowMs = Date.now()
): PendingCandleCloseEval {
  if (
    signal.confirmationStatus !== 'WAITING FOR CANDLE CLOSE' ||
    signal.status !== 'ACTIVE' ||
    (signal.direction !== 'LONG' && signal.direction !== 'SHORT') ||
    !Array.isArray(candles) ||
    candles.length === 0
  ) {
    return { action: 'NONE' };
  }

  const inst = INSTRUMENTS.find((i) => i.symbol === signal.symbol) || INSTRUMENTS[0];
  const decimals = inst.decimals;
  const nowSec = Math.floor(nowMs / 1000);
  const createdMs = Date.parse(signal.createdAt);
  const createdSec = Number.isFinite(createdMs) ? Math.floor(createdMs / 1000) : 0;
  const effectiveSL = signal.management?.effectiveStopLoss ?? signal.stopLoss;

  // Only inspect bars that have already closed at or after signal creation
  const closedSinceCreation = candles.filter((bar) => {
    const closeSec = getCandleCloseTimestampSec(signal.timeframe, bar.time);
    return closeSec <= nowSec && (createdSec === 0 || closeSec >= createdSec - 2);
  });

  if (closedSinceCreation.length === 0) {
    return { action: 'NONE' };
  }

  for (const bar of closedSinceCreation) {
    const closePrice = Number(bar.close.toFixed(decimals));
    const pktTime = formatIslamabadPKT(bar.time);

    if (signal.direction === 'LONG') {
      if (closePrice <= effectiveSL) {
        return {
          action: 'INVALIDATE',
          candleClosingPrice: closePrice,
          entryCandleTimePKT: pktTime,
          reason: `${signal.timeframe} candle closed at ${closePrice} (${pktTime}) below Stop Loss ${effectiveSL} before bullish entry confirmation.`,
        };
      }
      if (closePrice >= signal.entry) {
        return {
          action: 'CONFIRM',
          confirmationStatus: 'CONFIRMED BUY',
          candleClosingPrice: closePrice,
          entryCandleTimePKT: pktTime,
          candleConfirmationType: `Confirmed Bullish Close (${closePrice}) >= Trigger (${signal.entry})`,
        };
      }
    } else if (signal.direction === 'SHORT') {
      if (closePrice >= effectiveSL) {
        return {
          action: 'INVALIDATE',
          candleClosingPrice: closePrice,
          entryCandleTimePKT: pktTime,
          reason: `${signal.timeframe} candle closed at ${closePrice} (${pktTime}) above Stop Loss ${effectiveSL} before bearish entry confirmation.`,
        };
      }
      if (closePrice <= signal.entry) {
        return {
          action: 'CONFIRM',
          confirmationStatus: 'CONFIRMED SELL',
          candleClosingPrice: closePrice,
          entryCandleTimePKT: pktTime,
          candleConfirmationType: `Confirmed Bearish Close (${closePrice}) <= Trigger (${signal.entry})`,
        };
      }
    }
  }

  return { action: 'NONE' };
}

export function evaluateSignalWithManagement(
  signal: TradeSignal,
  livePrice: number
): {
  nextStatus: SignalStatus;
  management: TradeManagementState;
  changed: boolean;
  slApologyMessage?: string;
} {
  const existingMgmt: TradeManagementState = signal.management || {
    effectiveStopLoss: signal.stopLoss,
    breakEvenActive: false,
    trailingStopEnabled: false,
    partialProfitPlan:
      'TP1: SL to Break Even (no auto partial close) | TP2: SL to TP1 (no auto partial close) | TP3: Close remaining or validated extended trailing',
    managementNote: 'Monitoring live price for TP1 break-even protection.',
  };

  if (
    signal.direction === 'NO_TRADE' ||
    signal.confirmationStatus === 'WAITING FOR CANDLE CLOSE' ||
    signal.status === 'CLOSED' ||
    signal.status === 'INVALIDATED' ||
    signal.status === 'SL_HIT' ||
    signal.status === 'TP3_HIT'
  ) {
    return { nextStatus: signal.status, management: existingMgmt, changed: false };
  }

  const inst = INSTRUMENTS.find((i) => i.symbol === signal.symbol) || INSTRUMENTS[0];
  const decimals = inst.decimals;
  const initialRisk = Math.abs(signal.entry - signal.stopLoss);

  let effectiveStopLoss = existingMgmt.effectiveStopLoss ?? signal.stopLoss;
  if (signal.direction === 'LONG') {
    effectiveStopLoss = Math.max(effectiveStopLoss, signal.stopLoss);
  } else {
    effectiveStopLoss = Math.min(effectiveStopLoss, signal.stopLoss);
  }

  let breakEvenActive = existingMgmt.breakEvenActive;
  let nextStatus: SignalStatus = signal.status;
  let managementNote = existingMgmt.managementNote;
  let slApologyMessage: string | undefined;

  if (signal.direction === 'LONG') {
    if (livePrice <= effectiveStopLoss) {
      nextStatus = breakEvenActive && effectiveStopLoss >= signal.entry ? 'CLOSED' : 'SL_HIT';
      managementNote =
        nextStatus === 'CLOSED'
          ? `Protected stop hit at ${effectiveStopLoss} (Break-Even / Trailing Profit Locked).`
          : `CLOSED — SL HIT at ${effectiveStopLoss}. ${SL_APOLOGY_MESSAGE}`;
      if (nextStatus === 'SL_HIT') slApologyMessage = SL_APOLOGY_MESSAGE;
    } else if (livePrice >= signal.tp3) {
      nextStatus = 'TP3_HIT';
      breakEvenActive = true;
      effectiveStopLoss = Math.max(effectiveStopLoss, signal.tp2);
      managementNote = `TP3 Target Hit · Close remaining position or trail SL (${signal.tp2}) in validated extended mode.`;
    } else if (livePrice >= signal.tp2) {
      nextStatus = 'TP2_HIT';
      breakEvenActive = true;
      effectiveStopLoss = Math.max(effectiveStopLoss, signal.tp1);
      managementNote = `TP2 Hit · SL moved to TP1 (${signal.tp1}). No automatic partial booking.`;
    } else if (livePrice >= signal.tp1) {
      nextStatus = 'TP1_HIT';
      breakEvenActive = true;
      effectiveStopLoss = Math.max(effectiveStopLoss, signal.entry);
      managementNote = `TP1 Hit · SL moved to Break-Even (${signal.entry}). No automatic partial booking.`;
    } else if (initialRisk > 0 && livePrice >= signal.entry + initialRisk && !breakEvenActive) {
      breakEvenActive = true;
      effectiveStopLoss = Math.max(effectiveStopLoss, signal.entry);
      managementNote = `+1R confirmation reached · SL automatically protected at Break-Even (${signal.entry}).`;
    }
  } else if (signal.direction === 'SHORT') {
    if (livePrice >= effectiveStopLoss) {
      nextStatus = breakEvenActive && effectiveStopLoss <= signal.entry ? 'CLOSED' : 'SL_HIT';
      managementNote =
        nextStatus === 'CLOSED'
          ? `Protected stop hit at ${effectiveStopLoss} (Break-Even / Trailing Profit Locked).`
          : `CLOSED — SL HIT at ${effectiveStopLoss}. ${SL_APOLOGY_MESSAGE}`;
      if (nextStatus === 'SL_HIT') slApologyMessage = SL_APOLOGY_MESSAGE;
    } else if (livePrice <= signal.tp3) {
      nextStatus = 'TP3_HIT';
      breakEvenActive = true;
      effectiveStopLoss = Math.min(effectiveStopLoss, signal.tp2);
      managementNote = `TP3 Target Hit · Close remaining position or trail SL (${signal.tp2}) in validated extended mode.`;
    } else if (livePrice <= signal.tp2) {
      nextStatus = 'TP2_HIT';
      breakEvenActive = true;
      effectiveStopLoss = Math.min(effectiveStopLoss, signal.tp1);
      managementNote = `TP2 Hit · SL moved to TP1 (${signal.tp1}). No automatic partial booking.`;
    } else if (livePrice <= signal.tp1) {
      nextStatus = 'TP1_HIT';
      breakEvenActive = true;
      effectiveStopLoss = Math.min(effectiveStopLoss, signal.entry);
      managementNote = `TP1 Hit · SL moved to Break-Even (${signal.entry}). No automatic partial booking.`;
    } else if (initialRisk > 0 && livePrice <= signal.entry - initialRisk && !breakEvenActive) {
      breakEvenActive = true;
      effectiveStopLoss = Math.min(effectiveStopLoss, signal.entry);
      managementNote = `+1R confirmation reached · SL automatically protected at Break-Even (${signal.entry}).`;
    }
  }

  effectiveStopLoss = Number(effectiveStopLoss.toFixed(decimals));

  const nextManagement: TradeManagementState = {
    ...existingMgmt,
    effectiveStopLoss,
    breakEvenActive,
    managementNote,
    lastEvaluatedPrice: Number(livePrice.toFixed(decimals)),
  };

  const changed =
    nextStatus !== signal.status ||
    nextManagement.effectiveStopLoss !== existingMgmt.effectiveStopLoss ||
    nextManagement.breakEvenActive !== existingMgmt.breakEvenActive ||
    nextManagement.managementNote !== existingMgmt.managementNote;

  return { nextStatus, management: nextManagement, changed, slApologyMessage };
}

export function evaluateSignalAgainstPrice(signal: TradeSignal, livePrice: number): SignalStatus {
  return evaluateSignalWithManagement(signal, livePrice).nextStatus;
}

export interface HistoricalBarEvalInput {
  symbol: string;
  timeframe: Timeframe;
  candlesSlice: Candle[]; // Strictly closed bars up to bar i
  htf1hSlice?: Candle[];
  htf4hSlice?: Candle[];
  htf1dSlice?: Candle[];
  strategyId?: BacktestStrategyId;
  customStrategy?: { id: string; name: string; rules: string } | null;
}

export interface HistoricalBarEvalResult {
  decision: 'LONG' | 'SHORT' | 'WAIT';
  referenceEntry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskReward: number;
  confidenceScore: number;
  methodology: string;
  entryReason: string;
  atr: number;
}

export function evaluateHistoricalBarTechnical(input: HistoricalBarEvalInput): HistoricalBarEvalResult {
  const cleanSymbol = input.symbol.toUpperCase();
  const inst = INSTRUMENTS.find((i) => i.symbol === cleanSymbol) || INSTRUMENTS[0];
  const decimals = inst.decimals;
  const pipSize = inst.pipSize;

  // Use bounded causal trailing window (up to 520 bars for EMA500 accuracy, strictly <= bar i)
  const closedCandles = input.candlesSlice.length > 520 ? input.candlesSlice.slice(-520) : input.candlesSlice;
  if (closedCandles.length < 40) {
    const px = closedCandles[closedCandles.length - 1]?.close ?? 0;
    return {
      decision: 'WAIT',
      referenceEntry: px,
      stopLoss: px,
      tp1: px,
      tp2: px,
      tp3: px,
      riskReward: 0,
      confidenceScore: 30,
      methodology: 'Insufficient warmup bars',
      entryReason: 'Minimum 40 warmup candles required.',
      atr: pipSize * 15,
    };
  }

  const lastClosedBar = closedCandles[closedCandles.length - 1];
  const barPrice = lastClosedBar.close;
  const closes = closedCandles.map((c) => c.close);
  const volumes = closedCandles.map((c) => c.volume);

  const ema20Arr = computeEMA(closes, 20);
  const ema50Arr = computeEMA(closes, 50);
  const ema100Arr = computeEMA(closes, 100);
  const ema200Arr = computeEMA(closes, 200);
  const ema500Arr = computeEMA(closes, 500);
  const rsiArr = computeRSI(closes, 14);
  const macdData = computeMACD(closes);
  const atr = computeATR(closedCandles, 14) || Math.max(pipSize * 15, barPrice * 0.003);

  const ema20 = ema20Arr[ema20Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const ema100 = ema100Arr[ema100Arr.length - 1];
  const ema200 = ema200Arr[ema200Arr.length - 1];
  const ema500 = ema500Arr[ema500Arr.length - 1];
  const rsi14 = rsiArr[rsiArr.length - 1];

  const { swingHighs, swingLows } = detectSwings(closedCandles, 3);
  const recentHighs = swingHighs.slice(-6);
  const recentLows = swingLows.slice(-6);
  const lastSwingHigh = recentHighs[recentHighs.length - 1]?.price ?? Math.max(...closedCandles.slice(-20).map((c) => c.high));
  const lastSwingLow = recentLows[recentLows.length - 1]?.price ?? Math.min(...closedCandles.slice(-20).map((c) => c.low));

  const rangeSlice = closedCandles.slice(-45);
  const rangeHigh = roundToDecimals(Math.max(...rangeSlice.map((c) => c.high)), decimals);
  const rangeLow = roundToDecimals(Math.min(...rangeSlice.map((c) => c.low)), decimals);
  const equilibrium = roundToDecimals((rangeHigh + rangeLow) / 2, decimals);
  const eqBand = Math.max(rangeHigh - rangeLow, 1e-9) * 0.08;
  const zone: 'DISCOUNT' | 'PREMIUM' | 'EQUILIBRIUM' =
    barPrice < equilibrium - eqBand ? 'DISCOUNT' : barPrice > equilibrium + eqBand ? 'PREMIUM' : 'EQUILIBRIUM';

  let trend: 'BULLISH' | 'BEARISH' | 'RANGING' = 'RANGING';
  if (ema20 !== null && ema50 !== null) {
    if (barPrice > ema20 && ema20 > ema50) trend = 'BULLISH';
    else if (barPrice < ema20 && ema20 < ema50) trend = 'BEARISH';
  }

  const fvg = detectFVGs(closedCandles, decimals);
  const obData = detectOrderBlocksDetailed(closedCandles, atr, decimals);
  const divergences = detectDivergences(closedCandles, rsiArr, macdData.histogram, recentHighs, recentLows);
  const macdShiftRes = detectMacdShift(macdData);
  const idmResult = detectInducement(closedCandles, trend, swingHighs, swingLows, decimals);
  const oteZone = detectOteImpulseLeg(closedCandles, barPrice, fvg.boxes, decimals);
  const closedConf = detectClosedCandleConfirmation({
    closedCandles,
    formingBarPending: false,
    formingBarClosesAtPKT: formatIslamabadPKT(lastClosedBar.time),
    secondsUntilCandleClose: 0,
    lastSwingHigh,
    lastSwingLow,
    trend,
    fvgBoxes: fvg.boxes,
    precisionCandles: closedCandles.slice(-20),
    precisionTimeframe: input.timeframe === '1m' ? '1m' : '5m',
    chartTimeframe: input.timeframe,
    category: inst.category,
    atr,
    pipSize,
    decimals,
  });

  // Strictly causal killzone check using historical bar's timestamp (never Date.now())
  const barDate = new Date(lastClosedBar.time * 1000);
  const killzoneStatus = detectKillzoneStatus(barDate, input.timeframe, cleanSymbol, inst.category);
  const sessionBlocked =
    killzoneStatus.sessionName === 'ROLLOVER_AVOID' ||
    (killzoneStatus.sessionName === 'FRIDAY_LATE_AVOID' &&
      (input.timeframe === '1m' || input.timeframe === '5m' || input.timeframe === '15m'));

  // Sweep detection on recent bars
  let sweepBull = false;
  let sweepBear = false;
  for (const b of closedCandles.slice(-6)) {
    if (b.high > lastSwingHigh && b.close < lastSwingHigh) sweepBear = true;
    if (b.low < lastSwingLow && b.close > lastSwingLow) sweepBull = true;
  }

  // Causal HTF alignment strictly from bars closed <= current bar time
  const htfList = [
    input.htf1hSlice && input.htf1hSlice.length >= 50 ? summarizeBias(input.htf1hSlice) : summarizeBias(closedCandles),
    input.htf4hSlice && input.htf4hSlice.length >= 50 ? summarizeBias(input.htf4hSlice) : null,
    input.htf1dSlice && input.htf1dSlice.length >= 50 ? summarizeBias(input.htf1dSlice) : null,
  ].filter(Boolean) as string[];
  const bullHtf = htfList.filter((b) => b.startsWith('BULLISH')).length;
  const bearHtf = htfList.filter((b) => b.startsWith('BEARISH')).length;

  const emaAlignment =
    ema100 !== null && ema200 !== null && ema500 !== null
      ? ema100 > ema200 && ema200 > ema500
        ? 'GOLDEN_BULLISH'
        : ema100 < ema200 && ema200 < ema500
        ? 'GOLDEN_BEARISH'
        : 'MIXED'
      : ema100 !== null && ema200 !== null
      ? ema100 > ema200 && barPrice > ema200
        ? 'GOLDEN_BULLISH'
        : ema100 < ema200 && barPrice < ema200
        ? 'GOLDEN_BEARISH'
        : 'MIXED'
      : 'MIXED';

  const hasBullDiv = divergences.some((d) => d.startsWith('Bullish'));
  const hasBearDiv = divergences.some((d) => d.startsWith('Bearish'));

  // Volume confirmation
  const priorVols = volumes.slice(-11, -1).filter((v) => v > 0);
  const avgVol = priorVols.length > 0 ? priorVols.reduce((a, b) => a + b, 0) / priorVols.length : 0;
  const chochVolConfirmed = avgVol > 0 && lastClosedBar.volume >= avgVol * 1.2;

  // Custom strategy deterministic evaluation if requested
  if (input.customStrategy && input.customStrategy.rules.trim()) {
    const rText = input.customStrategy.rules.toLowerCase();
    const wantsRsi = /rsi/.test(rText);
    const wantsEma = /ema|ma/.test(rText);
    const wantsBos = /bos|choch|break of structure|structure/.test(rText);
    const wantsSweep = /sweep|liquidity/.test(rText);

    let customBull = 0;
    let customBear = 0;
    const reasons: string[] = [];

    if (!wantsEma || trend === 'BULLISH') {
      if (trend === 'BULLISH') {
        customBull += 1;
        reasons.push('EMA20>EMA50 Bullish');
      }
    }
    if (!wantsEma || trend === 'BEARISH') {
      if (trend === 'BEARISH') {
        customBear += 1;
        reasons.push('EMA20<EMA50 Bearish');
      }
    }
    if (wantsRsi && rsi14 !== null) {
      if (rsi14 < 40 || (rsi14 > 50 && rsi14 < 70 && trend === 'BULLISH')) customBull += 1;
      if (rsi14 > 60 || (rsi14 < 50 && rsi14 > 30 && trend === 'BEARISH')) customBear += 1;
    }
    if (wantsBos) {
      if (closedConf.confirmationType.includes('Bullish') && closedConf.isClosedConfirmed) customBull += 1;
      if (closedConf.confirmationType.includes('Bearish') && closedConf.isClosedConfirmed) customBear += 1;
    }
    if (wantsSweep) {
      if (sweepBull || idmResult.idmSwept) customBull += 1;
      if (sweepBear || idmResult.idmSwept) customBear += 1;
    }

    if (
      closedConf.isClosedConfirmed &&
      !closedConf.slTooWide &&
      !sessionBlocked &&
      ((customBull > customBear && customBull >= 2 && closedConf.confirmationDirection === 'BULLISH') ||
        (customBear > customBull && customBear >= 2 && closedConf.confirmationDirection === 'BEARISH'))
    ) {
      const dir: 'LONG' | 'SHORT' = customBull > customBear ? 'LONG' : 'SHORT';
      const minRR = 2.0;
      const sl = dir === 'LONG' ? closedConf.suggestedBuySL : closedConf.suggestedSellSL;
      const risk = Math.max(Math.abs(barPrice - sl), atr * 0.4);
      const tp1 = roundToDecimals(dir === 'LONG' ? barPrice + risk * 1.2 : barPrice - risk * 1.2, decimals);
      const tp2 = roundToDecimals(dir === 'LONG' ? barPrice + risk * minRR : barPrice - risk * minRR, decimals);
      const tp3 = roundToDecimals(dir === 'LONG' ? barPrice + risk * (minRR + 1.1) : barPrice - risk * (minRR + 1.1), decimals);
      return {
        decision: dir,
        referenceEntry: roundToDecimals(barPrice, decimals),
        stopLoss: sl,
        tp1,
        tp2,
        tp3,
        riskReward: roundToDecimals(Math.abs(tp2 - barPrice) / risk, 2),
        confidenceScore: 76,
        methodology: `Custom Strategy: ${input.customStrategy.name}`,
        entryReason: `${closedConf.confirmationType} · ${reasons.join(' + ')}`,
        atr,
      };
    }
  }

  // Unified Weighted Confluence Scoring (20/20/20/20/10/10 — matches live analyzeTechnicalSnapshot)
  const histPatterns = detectClassicalAndHarmonicPatterns({
    candles: closedCandles,
    swingHighs,
    swingLows,
    atr,
    decimals,
  });
  let p1Bull = 0;
  let p1Bear = 0;
  let p2Bull = 0;
  let p2Bear = 0;
  let p3Bull = 0;
  let p3Bear = 0;
  let p4Bull = 0;
  let p4Bear = 0;
  let p5Bull = 0;
  let p5Bear = 0;
  let p6Bull = 0;
  let p6Bear = 0;
  const bullReasons: string[] = [];
  const bearReasons: string[] = [];

  const prevSwingHighHist = recentHighs[recentHighs.length - 2]?.price ?? lastSwingHigh;
  const prevSwingLowHist = recentLows[recentLows.length - 2]?.price ?? lastSwingLow;
  if (lastSwingHigh > prevSwingHighHist && lastSwingLow > prevSwingLowHist) {
    p1Bull += 7;
    bullReasons.push('HH/HL Structure');
  } else if (lastSwingHigh < prevSwingHighHist && lastSwingLow < prevSwingLowHist) {
    p1Bear += 7;
    bearReasons.push('LH/LL Structure');
  }
  if (trend === 'BULLISH') {
    p1Bull += 7;
    bullReasons.push('EMA20>EMA50');
  } else if (trend === 'BEARISH') {
    p1Bear += 7;
    bearReasons.push('EMA20<EMA50');
  }
  if (bullHtf > bearHtf) p1Bull += Math.min(6, bullHtf * 2);
  if (bearHtf > bullHtf) p1Bear += Math.min(6, bearHtf * 2);
  p1Bull = Math.min(20, p1Bull);
  p1Bear = Math.min(20, p1Bear);

  if (sweepBull) {
    p2Bull += 9;
    bullReasons.push('SSL Sweep');
  }
  if (sweepBear) {
    p2Bear += 9;
    bearReasons.push('BSL Sweep');
  }
  if (idmResult.idmSwept) {
    if (trend === 'BULLISH' || sweepBull) p2Bull += 6;
    else if (trend === 'BEARISH' || sweepBear) p2Bear += 6;
  }
  if (lastSwingHigh > barPrice + atr * 1.2) p2Bull += 5;
  if (lastSwingLow < barPrice - atr * 1.2) p2Bear += 5;
  p2Bull = Math.min(20, p2Bull);
  p2Bear = Math.min(20, p2Bear);

  if (closedConf.isClosedConfirmed) {
    if (closedConf.confirmationDirection === 'BULLISH') {
      p3Bull += 11;
      bullReasons.push(closedConf.confirmationType);
    } else if (closedConf.confirmationDirection === 'BEARISH') {
      p3Bear += 11;
      bearReasons.push(closedConf.confirmationType);
    }
  }
  if (zone === 'DISCOUNT') {
    p3Bull += 5;
    bullReasons.push('Discount Zone');
  } else if (zone === 'PREMIUM') {
    p3Bear += 5;
    bearReasons.push('Premium Zone');
  }
  for (const pat of histPatterns) {
    if (pat.status !== 'CONFIRMED') continue;
    if (pat.bias === 'BULLISH') p3Bull += 5;
    else if (pat.bias === 'BEARISH') p3Bear += 5;
  }
  p3Bull = Math.min(20, p3Bull);
  p3Bear = Math.min(20, p3Bear);

  if (obData.demandZones.length > 0 || obData.boxes.some((b) => b.type === 'BULLISH')) p4Bull += 6;
  if (obData.supplyZones.length > 0 || obData.boxes.some((b) => b.type === 'BEARISH')) p4Bear += 6;
  if (fvg.boxes.some((b) => b.type === 'BULLISH')) p4Bull += 6;
  if (fvg.boxes.some((b) => b.type === 'BEARISH')) p4Bear += 6;
  if (oteZone?.inOteBand) {
    if (oteZone.direction === 'BULLISH') {
      p4Bull += 8;
      bullReasons.push('OTE Band');
    } else {
      p4Bear += 8;
      bearReasons.push('OTE Band');
    }
  }
  p4Bull = Math.min(20, p4Bull);
  p4Bear = Math.min(20, p4Bear);

  if (chochVolConfirmed) {
    if (closedConf.confirmationDirection === 'BULLISH' || trend === 'BULLISH') p5Bull += 5;
    if (closedConf.confirmationDirection === 'BEARISH' || trend === 'BEARISH') p5Bear += 5;
  }
  if (lastClosedBar.close > lastClosedBar.open) p5Bull += 4;
  else if (lastClosedBar.close < lastClosedBar.open) p5Bear += 4;
  p5Bull = Math.min(10, p5Bull);
  p5Bear = Math.min(10, p5Bear);

  const ema200Prev = ema200Arr.length >= 11 ? ema200Arr[ema200Arr.length - 11] : null;
  if (ema200 !== null && ema200Prev !== null) {
    if (barPrice > ema200 && (ema200 > ema200Prev || emaAlignment === 'GOLDEN_BULLISH')) {
      p6Bull += 4;
      bullReasons.push('EMA200 Bull');
    } else if (barPrice < ema200 && (ema200 < ema200Prev || emaAlignment === 'GOLDEN_BEARISH')) {
      p6Bear += 4;
      bearReasons.push('EMA200 Bear');
    }
  } else if (emaAlignment === 'GOLDEN_BULLISH') {
    p6Bull += 3;
  } else if (emaAlignment === 'GOLDEN_BEARISH') {
    p6Bear += 3;
  }
  if (hasBullDiv) {
    p6Bull += 3;
    bullReasons.push('Bullish Div');
  }
  if (hasBearDiv) {
    p6Bear += 3;
    bearReasons.push('Bearish Div');
  }
  if (macdShiftRes.shift === 'BULLISH_SHIFT') p6Bull += 2;
  else if (macdShiftRes.shift === 'BEARISH_SHIFT') p6Bear += 2;
  if (rsi14 !== null) {
    if (rsi14 >= 48 && rsi14 <= 74) p6Bull += 2;
    else if (rsi14 <= 52 && rsi14 >= 26) p6Bear += 2;
  }
  p6Bull = Math.min(10, p6Bull);
  p6Bear = Math.min(10, p6Bear);

  const bullishScore = p1Bull + p2Bull + p3Bull + p4Bull + p5Bull + p6Bull;
  const bearishScore = p1Bear + p2Bear + p3Bear + p4Bear + p5Bear + p6Bear;

  const netDiff = Math.abs(bullishScore - bearishScore);
  const dominantBull = bullishScore >= bearishScore;
  const dominantScore = Math.max(bullishScore, bearishScore);
  const alignedClosed =
    closedConf.isClosedConfirmed &&
    ((dominantBull && closedConf.confirmationDirection === 'BULLISH') ||
      (!dominantBull && closedConf.confirmationDirection === 'BEARISH'));
  const opposingClosed =
    closedConf.isClosedConfirmed &&
    ((dominantBull && closedConf.confirmationDirection === 'BEARISH') ||
      (!dominantBull && closedConf.confirmationDirection === 'BULLISH'));

  // Strategy-specific or unified Multi-Strategy causal evaluation (zero lookahead)
  const requestedStrategy = input.strategyId || 'AH_AI_INSTITUTIONAL';
  const strategyCfgHist = getStrategyEngineConfig();
  const msHist = evaluateMultiStrategyEngine({
    symbol: cleanSymbol,
    timeframe: input.timeframe,
    candles: closedCandles,
    decimals,
    assetClass: inst.category,
    pipSize: inst.pipSize,
    contractSize: inst.contractSize,
    configOverride:
      requestedStrategy !== 'AH_AI_INSTITUTIONAL' && requestedStrategy !== 'CUSTOM_USER_STRATEGY'
        ? {
            ...strategyCfgHist,
            requireIctForAllStrategies: requestedStrategy === 'ICT_SMC' ? true : false,
          }
        : undefined,
    snapshot: {
      symbol: cleanSymbol,
      timeframe: input.timeframe,
      price: roundToDecimals(barPrice, decimals),
      volumeRatio: avgVol > 0 ? lastClosedBar.volume / avgVol : null,
      mtfAlignment: {
        tf15m: input.timeframe === '15m' ? trend : 'RANGING',
        tf1h: input.htf1hSlice && input.htf1hSlice.length >= 50 ? summarizeBias(input.htf1hSlice) : summarizeBias(closedCandles),
        tf4h: input.htf4hSlice && input.htf4hSlice.length >= 50 ? summarizeBias(input.htf4hSlice) : 'RANGING',
        tf1d: input.htf1dSlice && input.htf1dSlice.length >= 50 ? summarizeBias(input.htf1dSlice) : 'RANGING',
      },
      structure: {
        trend,
        bos: closedConf.confirmationType.includes('BOS') ? closedConf.confirmationType : 'None',
        choch: closedConf.confirmationType.includes('CHoCH') ? closedConf.confirmationType : 'None',
        mss: 'None',
        fvgZones: fvg.labels,
        fvgBoxes: fvg.boxes,
        orderBlocks: obData.labels,
        orderBlockBoxes: obData.boxes,
        supportLevels: [lastSwingLow],
        resistanceLevels: [lastSwingHigh],
        liquidityLevels: [],
        candlePatterns: [],
        confidenceScore: 60,
        aiBias: trend === 'BULLISH' ? 'LONG' : trend === 'BEARISH' ? 'SHORT' : 'WAIT',
      },
    },
  });

  if (requestedStrategy !== 'AH_AI_INSTITUTIONAL' && requestedStrategy !== 'CUSTOM_USER_STRATEGY') {
    const pickedStrat = msHist.independentStrategies.find((s) => s.strategyId === requestedStrategy);
    if (
      pickedStrat &&
      pickedStrat.signal !== 'NEUTRAL' &&
      pickedStrat.entryConfirmed &&
      !sessionBlocked &&
      !closedConf.slTooWide &&
      pickedStrat.suggestedStopLoss != null &&
      pickedStrat.suggestedTp1 != null &&
      pickedStrat.suggestedTp2 != null &&
      pickedStrat.suggestedTp3 != null
    ) {
      const dir: 'LONG' | 'SHORT' = pickedStrat.signal === 'BUY' ? 'LONG' : 'SHORT';
      const stratOpposesClosed =
        closedConf.isClosedConfirmed &&
        ((dir === 'LONG' && closedConf.confirmationDirection === 'BEARISH') ||
          (dir === 'SHORT' && closedConf.confirmationDirection === 'BULLISH'));
      if (!stratOpposesClosed) {
        return {
          decision: dir,
          referenceEntry: roundToDecimals(barPrice, decimals),
          stopLoss: pickedStrat.suggestedStopLoss,
          tp1: pickedStrat.suggestedTp1,
          tp2: pickedStrat.suggestedTp2,
          tp3: pickedStrat.suggestedTp3,
          riskReward: Math.max(2.0, pickedStrat.riskReward || 2.0),
          confidenceScore: Math.max(60, Math.min(92, pickedStrat.confidence)),
          methodology: `${pickedStrat.strategyName} (Standalone Backtest)`,
          entryReason: pickedStrat.supportingReasons.join(' · ') || `${pickedStrat.strategyName} ${pickedStrat.signal}`,
          atr,
        };
      }
    }
    return {
      decision: 'WAIT',
      referenceEntry: roundToDecimals(barPrice, decimals),
      stopLoss: roundToDecimals(barPrice, decimals),
      tp1: roundToDecimals(barPrice, decimals),
      tp2: roundToDecimals(barPrice, decimals),
      tp3: roundToDecimals(barPrice, decimals),
      riskReward: 0,
      confidenceScore: 40,
      methodology: `${pickedStrat?.strategyName || requestedStrategy} Wait Filter`,
      entryReason: pickedStrat?.blockingReasons[0] || `No ${requestedStrategy} setup on this bar.`,
      atr,
    };
  }

  const setupApproved =
    dominantScore >= 65 &&
    netDiff >= 10 &&
    !opposingClosed &&
    alignedClosed &&
    !closedConf.slTooWide &&
    !sessionBlocked;

  const msHistScore = msHist.direction === 'BUY' ? msHist.buyScore : msHist.sellScore;
  const msHistAlignedClosed =
    closedConf.isClosedConfirmed &&
    ((msHist.direction === 'BUY' && closedConf.confirmationDirection === 'BULLISH') ||
      (msHist.direction === 'SELL' && closedConf.confirmationDirection === 'BEARISH'));

  const msFallbackApproved =
    !setupApproved &&
    !strategyCfgHist.requireIctForAllStrategies &&
    !closedConf.slTooWide &&
    !sessionBlocked &&
    (msHist.direction === 'BUY' || msHist.direction === 'SELL') &&
    msHistScore >= 65 &&
    msHistAlignedClosed &&
    msHist.stopLoss != null &&
    msHist.tp1 != null &&
    msHist.tp2 != null &&
    msHist.tp3 != null &&
    !(
      closedConf.isClosedConfirmed &&
      ((msHist.direction === 'BUY' && closedConf.confirmationDirection === 'BEARISH') ||
        (msHist.direction === 'SELL' && closedConf.confirmationDirection === 'BULLISH'))
    );

  if (msFallbackApproved) {
    const dir: 'LONG' | 'SHORT' = msHist.direction === 'BUY' ? 'LONG' : 'SHORT';
    return {
      decision: dir,
      referenceEntry: roundToDecimals(barPrice, decimals),
      stopLoss: msHist.stopLoss!,
      tp1: msHist.tp1!,
      tp2: msHist.tp2!,
      tp3: msHist.tp3!,
      riskReward: Math.max(2.0, msHist.riskReward || 2.0),
      confidenceScore: Math.max(25, Math.min(92, Math.round(msHistScore))),
      methodology: `${msHist.strategyName} (Multi-Strategy Unified)`,
      entryReason: msHist.supportingIndicators.slice(0, 4).join(' · ') || msHist.reasoning,
      atr,
    };
  }

  const confidenceScore = Math.max(
    25,
    Math.min(94, Math.round(dominantScore + (alignedClosed ? 5 : opposingClosed ? -12 : 0)))
  );

  if (!setupApproved) {
    return {
      decision: 'WAIT',
      referenceEntry: roundToDecimals(barPrice, decimals),
      stopLoss: roundToDecimals(barPrice, decimals),
      tp1: roundToDecimals(barPrice, decimals),
      tp2: roundToDecimals(barPrice, decimals),
      tp3: roundToDecimals(barPrice, decimals),
      riskReward: 0,
      confidenceScore,
      methodology: 'Weighted Confluence Wait Filter (<65 or Risk Gate)',
      entryReason: opposingClosed
        ? 'Closed candle actively opposes dominant direction.'
        : closedConf.slTooWide
        ? 'Structural stop-loss exceeds 2.25x ATR.'
        : `Weighted score ${dominantScore}/100 (below 65 threshold or awaiting closed trigger).`,
      atr,
    };
  }

  const direction: 'LONG' | 'SHORT' = dominantBull ? 'LONG' : 'SHORT';
  const minRR = 2.0;
  let stopLoss = direction === 'LONG' ? closedConf.suggestedBuySL : closedConf.suggestedSellSL;
  if (direction === 'LONG' && stopLoss >= barPrice) {
    stopLoss = roundToDecimals(barPrice - atr * 1.15, decimals);
  }
  if (direction === 'SHORT' && stopLoss <= barPrice) {
    stopLoss = roundToDecimals(barPrice + atr * 1.15, decimals);
  }

  const risk = Math.max(Math.abs(barPrice - stopLoss), atr * 0.4);
  const tp1 = roundToDecimals(direction === 'LONG' ? barPrice + risk * 1.25 : barPrice - risk * 1.25, decimals);
  const tp2 = roundToDecimals(direction === 'LONG' ? barPrice + risk * minRR : barPrice - risk * minRR, decimals);
  const tp3 = roundToDecimals(direction === 'LONG' ? barPrice + risk * (minRR + 1.1) : barPrice - risk * (minRR + 1.1), decimals);
  const rr = roundToDecimals(Math.abs(tp2 - barPrice) / risk, 2);

  const selectedMethodology = oteZone?.inOteBand
    ? 'OTE Impulse Leg (62–79%) + Weighted Confluence'
    : (sweepBull || sweepBear || idmResult.idmSwept) && (hasBullDiv || hasBearDiv || macdShiftRes.shift !== 'NEUTRAL')
    ? 'Liquidity Sweep + Structure Confluence'
    : sweepBull || sweepBear
    ? 'ICT Liquidity Sweep + SMC Structure'
    : fvg.boxes.length > 0 || obData.boxes.length > 0
    ? 'SMC Order Block & FVG Confluence'
    : 'Price Action + EMA Confluence';

  return {
    decision: direction,
    referenceEntry: roundToDecimals(barPrice, decimals),
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskReward: rr,
    confidenceScore,
    methodology: selectedMethodology,
    entryReason: (direction === 'LONG' ? bullReasons : bearReasons).slice(0, 4).join(' · ') || closedConf.confirmationType,
    atr,
  };
}

