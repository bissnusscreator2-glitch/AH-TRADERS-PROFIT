import type { Candle, Timeframe } from '../../src/types/trading.ts';
import type { TradeLevelsSpec } from './types.ts';

export interface SwingPivot {
  index: number;
  time: number;
  price: number;
  open: number;
  close: number;
  kind: 'HIGH' | 'LOW';
  prominence: number;
  confirmedAtIndex: number; // strictly index + rightBars (zero look-ahead)
}

export function roundPx(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const d = Math.max(0, Math.min(8, Math.round(decimals)));
  const f = Math.pow(10, d);
  return Math.round(val * f) / f;
}

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function calcSmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function calcEmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function calcStdDevSeries(values: number[], period: number, population = true): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 1 || values.length < period) return out;
  const denom = population ? period : period - 1;
  for (let i = period - 1; i < values.length; i++) {
    let mean = 0;
    for (let j = i - period + 1; j <= i; j++) mean += values[j];
    mean /= period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = values[j] - mean;
      sq += diff * diff;
    }
    out[i] = Math.sqrt(Math.max(0, sq / denom));
  }
  return out;
}

export function calcTrueRanges(candles: Candle[]): number[] {
  if (candles.length === 0) return [];
  const trs: number[] = [Math.max(0, candles[0].high - candles[0].low)];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    trs.push(
      Math.max(
        c.high - c.low,
        Math.abs(c.high - prev.close),
        Math.abs(c.low - prev.close)
      )
    );
  }
  return trs;
}

export function calcAtrSeries(
  candles: Candle[],
  period = 14,
  method: 'RMA' | 'SMA' | 'EMA' = 'RMA'
): Array<number | null> {
  const out: Array<number | null> = new Array(candles.length).fill(null);
  if (period <= 0 || candles.length < period + 1) return out;
  const trs = calcTrueRanges(candles);
  if (method === 'SMA') return calcSmaSeries(trs, period);
  if (method === 'EMA') return calcEmaSeries(trs, period);

  // Wilder's RMA
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += trs[i];
  let rma = sum / period;
  out[period] = rma;
  for (let i = period + 1; i < trs.length; i++) {
    rma = (rma * (period - 1) + trs[i]) / period;
    out[i] = rma;
  }
  return out;
}

export function calcAtrLast(
  candles: Candle[],
  period = 14,
  method: 'RMA' | 'SMA' | 'EMA' = 'RMA'
): number | null {
  const s = calcAtrSeries(candles, period, method);
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] !== null && (s[i] as number) > 0) return s[i];
  }
  return null;
}

export function calcRsiLast(closes: number[], period = 14): number | null {
  if (closes.length < period + 2) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function calcAdxLast(
  candles: Candle[],
  period = 14
): { adx: number; plusDi: number; minusDi: number } | null {
  if (candles.length < period * 2 + 2) return null;
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const up = cur.high - prev.high;
    const dn = prev.low - cur.low;
    plusDm.push(up > dn && up > 0 ? up : 0);
    minusDm.push(dn > up && dn > 0 ? dn : 0);
    trs.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
  }
  let sTr = trs.slice(0, period).reduce((a, b) => a + b, 0);
  let sPlus = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let sMinus = minusDm.slice(0, period).reduce((a, b) => a + b, 0);
  const dxList: number[] = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;
  for (let i = period; i < trs.length; i++) {
    sTr = sTr - sTr / period + trs[i];
    sPlus = sPlus - sPlus / period + plusDm[i];
    sMinus = sMinus - sMinus / period + minusDm[i];
    const pDi = sTr > 0 ? (100 * sPlus) / sTr : 0;
    const mDi = sTr > 0 ? (100 * sMinus) / sTr : 0;
    const dx = pDi + mDi > 0 ? (100 * Math.abs(pDi - mDi)) / (pDi + mDi) : 0;
    dxList.push(dx);
    lastPlusDi = pDi;
    lastMinusDi = mDi;
  }
  if (dxList.length < period) return null;
  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxList.length; i++) {
    adx = (adx * (period - 1) + dxList[i]) / period;
  }
  return { adx, plusDi: lastPlusDi, minusDi: lastMinusDi };
}

/**
 * Strictly causal confirmed swing pivot detector.
 * A pivot at index i is only visible at confirmedAtIndex = i + rightBars (zero look-ahead).
 */
export function detectConfirmedSwings(
  candles: Candle[],
  leftBars = 3,
  rightBars = 3
): { highs: SwingPivot[]; lows: SwingPivot[]; chronological: SwingPivot[] } {
  const highs: SwingPivot[] = [];
  const lows: SwingPivot[] = [];
  const chronological: SwingPivot[] = [];
  if (candles.length < leftBars + rightBars + 3) return { highs, lows, chronological };

  for (let i = leftBars; i < candles.length - rightBars; i++) {
    const curr = candles[i];
    let isHigh = true;
    let isLow = true;
    let minLow = curr.low;
    let maxHigh = curr.high;
    for (let j = i - leftBars; j <= i + rightBars; j++) {
      if (j === i) continue;
      if (candles[j].high >= curr.high) isHigh = false;
      if (candles[j].low <= curr.low) isLow = false;
      if (candles[j].low < minLow) minLow = candles[j].low;
      if (candles[j].high > maxHigh) maxHigh = candles[j].high;
    }
    if (isHigh) {
      const p: SwingPivot = {
        index: i,
        time: curr.time,
        price: curr.high,
        open: curr.open,
        close: curr.close,
        kind: 'HIGH',
        prominence: Math.max(0, curr.high - minLow),
        confirmedAtIndex: i + rightBars,
      };
      highs.push(p);
      chronological.push(p);
    }
    if (isLow) {
      const p: SwingPivot = {
        index: i,
        time: curr.time,
        price: curr.low,
        open: curr.open,
        close: curr.close,
        kind: 'LOW',
        prominence: Math.max(0, maxHigh - curr.low),
        confirmedAtIndex: i + rightBars,
      };
      lows.push(p);
      chronological.push(p);
    }
  }
  return { highs, lows, chronological };
}

export function percentileRank(values: number[], target: number): number | null {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0 || !Number.isFinite(target)) return null;
  let below = 0;
  for (const v of clean) if (v <= target) below++;
  return Number(((below / clean.length) * 100).toFixed(1));
}

export function getTimeframeSec(tf: Timeframe): number {
  const m: Record<string, number> = {
    '1m': 60,
    '3m': 180,
    '5m': 300,
    '15m': 900,
    '30m': 1800,
    '1H': 3600,
    '2H': 7200,
    '4H': 14400,
    '6H': 21600,
    '12H': 43200,
    '1D': 86400,
    '1W': 604800,
    '1M': 2592000,
  };
  return m[String(tf)] || 3600;
}

const NY_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hour12: false,
});

export interface NyTimeParts {
  dateKey: string;
  monthKey: string;
  weekKey: string;
  hour: number;
  minute: number;
  totalMinutes: number;
  weekday: string;
}

export function getNyTimeParts(unixSec: number): NyTimeParts {
  const d = new Date(unixSec * 1000);
  const parts = NY_FMT.formatToParts(d);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = Number(map.hour === '24' ? '0' : map.hour || '0');
  const minute = Number(map.minute || '0');
  const year = map.year || '1970';
  const month = map.month || '01';
  const day = map.day || '01';
  // Approximate ISO week key in NY time
  const nyDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const dayNum = (nyDate.getUTCDay() + 6) % 7;
  nyDate.setUTCDate(nyDate.getUTCDate() - dayNum + 3);
  const firstThu = new Date(Date.UTC(nyDate.getUTCFullYear(), 0, 4));
  const weekNo =
    1 +
    Math.round(
      ((nyDate.getTime() - firstThu.getTime()) / 86_400_000 -
        3 +
        ((firstThu.getUTCDay() + 6) % 7)) /
        7
    );
  return {
    dateKey: `${year}-${month}-${day}`,
    monthKey: `${year}-${month}`,
    weekKey: `${nyDate.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`,
    hour: Number.isFinite(hour) ? hour : 0,
    minute: Number.isFinite(minute) ? minute : 0,
    totalMinutes: (Number.isFinite(hour) ? hour : 0) * 60 + (Number.isFinite(minute) ? minute : 0),
    weekday: map.weekday || 'Mon',
  };
}

export function buildValidatedTradeLevels(params: {
  direction: 'BUY' | 'SELL';
  entry: number;
  slAnchor: number;
  atr: number;
  decimals: number;
  minRR: number;
  tp1Target?: number | null;
  tp2Target?: number | null;
  tp3Target?: number | null;
  tp1OnlyMode?: boolean;
  persistedOriginalSl?: number | null;
}): TradeLevelsSpec {
  const {
    direction,
    entry,
    slAnchor,
    atr,
    decimals,
    minRR,
    tp1OnlyMode = false,
  } = params;
  const safeAtr = atr > 0 && Number.isFinite(atr) ? atr : Math.max(entry * 0.002, 0.0001);
  const minRisk = Math.max(safeAtr * 0.35, entry * 0.0004);
  const maxRisk = safeAtr * 3.0;
  const e = roundPx(entry, decimals);

  if (!Number.isFinite(e) || e <= 0) {
    return {
      entryPrice: 0,
      entryZoneLow: 0,
      entryZoneHigh: 0,
      stopLoss: 0,
      originalStopLoss: 0,
      tp1: 0,
      tp2: null,
      tp3: null,
      riskRewardTp1: 0,
      riskRewardTp2: null,
      riskRewardTp3: null,
      tp1OnlyMode,
      valid: false,
      validationError: 'Invalid non-positive entry price.',
    };
  }

  let sl: number;
  let tp1: number;
  let tp2: number | null;
  let tp3: number | null;

  if (direction === 'BUY') {
    const rawRisk = clamp(e - slAnchor, minRisk, maxRisk);
    sl = roundPx(e - rawRisk, decimals);
    if (params.persistedOriginalSl && params.persistedOriginalSl < e) {
      sl = roundPx(params.persistedOriginalSl, decimals);
    }
    const risk = e - sl;
    const defaultTp1 = e + risk * (tp1OnlyMode ? Math.max(1.25, Math.min(minRR, 1.8)) : 1.25);
    tp1 = roundPx(
      params.tp1Target && params.tp1Target > e + risk * 0.6 ? params.tp1Target : defaultTp1,
      decimals
    );
    if (tp1OnlyMode) {
      tp2 = null;
      tp3 = null;
    } else {
      const targetRR2 = Math.max(minRR, 2.0);
      const rawTp2 =
        params.tp2Target && params.tp2Target > tp1 ? params.tp2Target : e + risk * targetRR2;
      tp2 = roundPx(rawTp2, decimals);
      const rawTp3 =
        params.tp3Target && params.tp3Target > tp2 ? params.tp3Target : e + risk * Math.max(3.0, targetRR2 + 1.0);
      tp3 = roundPx(rawTp3, decimals);
    }
  } else {
    const rawRisk = clamp(slAnchor - e, minRisk, maxRisk);
    sl = roundPx(e + rawRisk, decimals);
    if (params.persistedOriginalSl && params.persistedOriginalSl > e) {
      sl = roundPx(params.persistedOriginalSl, decimals);
    }
    const risk = sl - e;
    const defaultTp1 = e - risk * (tp1OnlyMode ? Math.max(1.25, Math.min(minRR, 1.8)) : 1.25);
    tp1 = roundPx(
      params.tp1Target && params.tp1Target < e - risk * 0.6 ? params.tp1Target : defaultTp1,
      decimals
    );
    if (tp1OnlyMode) {
      tp2 = null;
      tp3 = null;
    } else {
      const targetRR2 = Math.max(minRR, 2.0);
      const rawTp2 =
        params.tp2Target && params.tp2Target < tp1 ? params.tp2Target : e - risk * targetRR2;
      tp2 = roundPx(rawTp2, decimals);
      const rawTp3 =
        params.tp3Target && params.tp3Target < tp2 ? params.tp3Target : e - risk * Math.max(3.0, targetRR2 + 1.0);
      tp3 = roundPx(rawTp3, decimals);
    }
  }

  const finalRisk = Math.abs(e - sl);
  const rr1 = finalRisk > 0 ? Number((Math.abs(tp1 - e) / finalRisk).toFixed(2)) : 0;
  const rr2 = !tp1OnlyMode && tp2 !== null && finalRisk > 0 ? Number((Math.abs(tp2 - e) / finalRisk).toFixed(2)) : null;
  const rr3 = !tp1OnlyMode && tp3 !== null && finalRisk > 0 ? Number((Math.abs(tp3 - e) / finalRisk).toFixed(2)) : null;

  let valid = false;
  let validationError: string | null = null;
  if (finalRisk <= 0) {
    validationError = 'Stop loss equals entry price (zero risk distance).';
  } else if (direction === 'BUY') {
    if (tp1OnlyMode) {
      valid = sl < e && e < tp1;
    } else {
      valid = sl < e && e < tp1 && tp2 !== null && tp1 < tp2 && tp3 !== null && tp2 < tp3;
    }
    if (!valid) validationError = 'Invalid BUY geometry: requires SL < Entry < TP1 < TP2 < TP3.';
  } else {
    if (tp1OnlyMode) {
      valid = sl > e && e > tp1;
    } else {
      valid = sl > e && e > tp1 && tp2 !== null && tp1 > tp2 && tp3 !== null && tp2 > tp3;
    }
    if (!valid) validationError = 'Invalid SELL geometry: requires SL > Entry > TP1 > TP2 > TP3.';
  }

  const zoneHalf = safeAtr * 0.12;
  return {
    entryPrice: e,
    entryZoneLow: roundPx(e - zoneHalf, decimals),
    entryZoneHigh: roundPx(e + zoneHalf, decimals),
    stopLoss: sl,
    originalStopLoss: params.persistedOriginalSl ? roundPx(params.persistedOriginalSl, decimals) : sl,
    tp1,
    tp2,
    tp3,
    riskRewardTp1: rr1,
    riskRewardTp2: rr2,
    riskRewardTp3: rr3,
    tp1OnlyMode,
    valid,
    validationError,
  };
}
