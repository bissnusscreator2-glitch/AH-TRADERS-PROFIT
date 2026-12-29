import type { Candle } from '../types/trading';
import {
  calcEMA as computeEMA,
  calcSMA as computeSMA,
  calcATR as computeATR,
  calcRSI as computeRSI,
} from './indicators';
import type {
  CustomIndicatorBandOutput,
  CustomIndicatorDrawingOutput,
  CustomIndicatorLabelOutput,
  CustomIndicatorMarkerOutput,
  CustomIndicatorSeriesOutput,
} from './indicatorSandbox';

export interface IndicatorPoint {
  time: number;
  value: number;
}

// =============================================================================
// 1. TREND INDICATORS (EMA 16/1000, WMA, VWMA, HMA, Ichimoku, PSAR, ADX)
// =============================================================================

export function computeWMA(candles: Candle[], period: number): IndicatorPoint[] {
  const p = Math.max(1, Math.floor(period));
  const out: IndicatorPoint[] = [];
  const denom = (p * (p + 1)) / 2;
  for (let i = p - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = 0; j < p; j++) sum += candles[i - p + 1 + j].close * (j + 1);
    out.push({ time: candles[i].time, value: sum / denom });
  }
  return out;
}

export function computeVWMA(candles: Candle[], period = 20): IndicatorPoint[] {
  const p = Math.max(1, Math.floor(period));
  const out: IndicatorPoint[] = [];
  for (let i = p - 1; i < candles.length; i++) {
    let pv = 0;
    let vol = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const v = Number(candles[j].volume) || 0;
      pv += candles[j].close * v;
      vol += v;
    }
    if (vol > 0) out.push({ time: candles[i].time, value: pv / vol });
  }
  return out;
}

export function computeHMA(candles: Candle[], period = 20): IndicatorPoint[] {
  const p = Math.max(2, Math.floor(period));
  const closes = candles.map((c) => c.close);
  const wmaArr = (vals: number[], len: number): Array<number | null> => {
    const out: Array<number | null> = new Array(vals.length).fill(null);
    const l = Math.max(1, Math.floor(len));
    const denom = (l * (l + 1)) / 2;
    for (let i = l - 1; i < vals.length; i++) {
      let s = 0;
      for (let j = 0; j < l; j++) s += vals[i - l + 1 + j] * (j + 1);
      out[i] = s / denom;
    }
    return out;
  };
  const half = wmaArr(closes, Math.max(1, Math.floor(p / 2)));
  const full = wmaArr(closes, p);
  const diff: number[] = [];
  const offset = p - 1;
  for (let i = offset; i < closes.length; i++) {
    diff.push(2 * (half[i] ?? 0) - (full[i] ?? 0));
  }
  const h = wmaArr(diff, Math.max(1, Math.round(Math.sqrt(p))));
  const out: IndicatorPoint[] = [];
  for (let i = 0; i < h.length; i++) {
    const idx = i + offset;
    if (h[i] !== null && idx < candles.length) {
      out.push({ time: candles[idx].time, value: h[i]! });
    }
  }
  return out;
}

export function computeIchimoku(candles: Candle[], tenkanLen = 9, kijunLen = 26, senkouBLen = 52) {
  const midHL = (idx: number, len: number): number | null => {
    if (idx < len - 1) return null;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = idx - len + 1; j <= idx; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    return (hi + lo) / 2;
  };
  const tenkan: IndicatorPoint[] = [];
  const kijun: IndicatorPoint[] = [];
  const senkouA: IndicatorPoint[] = [];
  const senkouB: IndicatorPoint[] = [];
  const chikou: IndicatorPoint[] = [];

  for (let i = 0; i < candles.length; i++) {
    const t = midHL(i, tenkanLen);
    const k = midHL(i, kijunLen);
    const sb = midHL(i, senkouBLen);
    if (t !== null) tenkan.push({ time: candles[i].time, value: t });
    if (k !== null) kijun.push({ time: candles[i].time, value: k });
    if (t !== null && k !== null) senkouA.push({ time: candles[i].time, value: (t + k) / 2 });
    if (sb !== null) senkouB.push({ time: candles[i].time, value: sb });
    if (i >= kijunLen) chikou.push({ time: candles[i - kijunLen].time, value: candles[i].close });
  }
  return { tenkan, kijun, senkouA, senkouB, chikou };
}

export function computeParabolicSAR(candles: Candle[], step = 0.02, maxAf = 0.2): IndicatorPoint[] {
  if (candles.length < 3) return [];
  const out: IndicatorPoint[] = [];
  let isUp = candles[1].close >= candles[0].close;
  let af = step;
  let ep = isUp ? candles[1].high : candles[1].low;
  let sar = isUp ? candles[0].low : candles[0].high;

  for (let i = 2; i < candles.length; i++) {
    sar = sar + af * (ep - sar);
    if (isUp) {
      sar = Math.min(sar, candles[i - 1].low, candles[i - 2].low);
      if (candles[i].low < sar) {
        isUp = false;
        sar = ep;
        ep = candles[i].low;
        af = step;
      } else if (candles[i].high > ep) {
        ep = candles[i].high;
        af = Math.min(maxAf, af + step);
      }
    } else {
      sar = Math.max(sar, candles[i - 1].high, candles[i - 2].high);
      if (candles[i].high > sar) {
        isUp = true;
        sar = ep;
        ep = candles[i].high;
        af = step;
      } else if (candles[i].low < ep) {
        ep = candles[i].low;
        af = Math.min(maxAf, af + step);
      }
    }
    out.push({ time: candles[i].time, value: sar });
  }
  return out;
}

export function computeADX(candles: Candle[], period = 14) {
  const p = Math.max(2, Math.floor(period));
  if (candles.length <= p * 2) return { adx: [] as IndicatorPoint[], plusDI: [] as IndicatorPoint[], minusDI: [] as IndicatorPoint[] };
  const tr: number[] = [0];
  const plusDM: number[] = [0];
  const minusDM: number[] = [0];

  for (let i = 1; i < candles.length; i++) {
    const up = candles[i].high - candles[i - 1].high;
    const dn = candles[i - 1].low - candles[i].low;
    plusDM.push(up > dn && up > 0 ? up : 0);
    minusDM.push(dn > up && dn > 0 ? dn : 0);
    tr.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
  }

  let smTR = tr.slice(1, p + 1).reduce((a, b) => a + b, 0);
  let smPlus = plusDM.slice(1, p + 1).reduce((a, b) => a + b, 0);
  let smMinus = minusDM.slice(1, p + 1).reduce((a, b) => a + b, 0);
  const dxList: Array<{ time: number; dx: number }> = [];
  const plusDI: IndicatorPoint[] = [];
  const minusDI: IndicatorPoint[] = [];

  for (let i = p; i < candles.length; i++) {
    if (i > p) {
      smTR = smTR - smTR / p + tr[i];
      smPlus = smPlus - smPlus / p + plusDM[i];
      smMinus = smMinus - smMinus / p + minusDM[i];
    }
    const pdi = smTR > 0 ? (smPlus / smTR) * 100 : 0;
    const mdi = smTR > 0 ? (smMinus / smTR) * 100 : 0;
    const denom = pdi + mdi;
    const dx = denom > 0 ? (Math.abs(pdi - mdi) / denom) * 100 : 0;
    plusDI.push({ time: candles[i].time, value: pdi });
    minusDI.push({ time: candles[i].time, value: mdi });
    dxList.push({ time: candles[i].time, dx });
  }

  const adx: IndicatorPoint[] = [];
  if (dxList.length >= p) {
    let val = dxList.slice(0, p).reduce((a, b) => a + b.dx, 0) / p;
    adx.push({ time: dxList[p - 1].time, value: val });
    for (let i = p; i < dxList.length; i++) {
      val = (val * (p - 1) + dxList[i].dx) / p;
      adx.push({ time: dxList[i].time, value: val });
    }
  }
  return { adx, plusDI, minusDI };
}

// =============================================================================
// 2. MOMENTUM INDICATORS (Stochastic, CCI, Williams %R, ROC, Momentum)
// =============================================================================

export function computeStochastic(candles: Candle[], kPeriod = 14, dPeriod = 3) {
  const kPts: IndicatorPoint[] = [];
  for (let i = kPeriod - 1; i < candles.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    const k = hi === lo ? 50 : ((candles[i].close - lo) / (hi - lo)) * 100;
    kPts.push({ time: candles[i].time, value: k });
  }
  const dPts: IndicatorPoint[] = [];
  for (let i = dPeriod - 1; i < kPts.length; i++) {
    let s = 0;
    for (let j = i - dPeriod + 1; j <= i; j++) s += kPts[j].value;
    dPts.push({ time: kPts[i].time, value: s / dPeriod });
  }
  return { k: kPts, d: dPts };
}

export function computeCCI(candles: Candle[], period = 20): IndicatorPoint[] {
  const p = Math.max(2, Math.floor(period));
  const tps = candles.map((c) => (c.high + c.low + c.close) / 3);
  const out: IndicatorPoint[] = [];
  for (let i = p - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - p + 1; j <= i; j++) sum += tps[j];
    const mean = sum / p;
    let md = 0;
    for (let j = i - p + 1; j <= i; j++) md += Math.abs(tps[j] - mean);
    md /= p;
    const val = md === 0 ? 0 : (tps[i] - mean) / (0.015 * md);
    out.push({ time: candles[i].time, value: val });
  }
  return out;
}

export function computeWilliamsR(candles: Candle[], period = 14): IndicatorPoint[] {
  const p = Math.max(2, Math.floor(period));
  const out: IndicatorPoint[] = [];
  for (let i = p - 1; i < candles.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    out.push({ time: candles[i].time, value: hi === lo ? -50 : ((hi - candles[i].close) / (hi - lo)) * -100 });
  }
  return out;
}

export function computeROC(candles: Candle[], period = 12): IndicatorPoint[] {
  const p = Math.max(1, Math.floor(period));
  const out: IndicatorPoint[] = [];
  for (let i = p; i < candles.length; i++) {
    const prev = candles[i - p].close;
    out.push({ time: candles[i].time, value: prev !== 0 ? ((candles[i].close - prev) / prev) * 100 : 0 });
  }
  return out;
}

export function computeMomentum(candles: Candle[], period = 10): IndicatorPoint[] {
  const p = Math.max(1, Math.floor(period));
  const out: IndicatorPoint[] = [];
  for (let i = p; i < candles.length; i++) {
    out.push({ time: candles[i].time, value: candles[i].close - candles[i - p].close });
  }
  return out;
}

// =============================================================================
// 3. VOLATILITY INDICATORS (Keltner Channels, Donchian Channels, StdDev)
// =============================================================================

export function computeKeltnerChannels(candles: Candle[], period = 20, mult = 2) {
  const mid = computeEMA(candles, period);
  const atr = computeATR(candles, period);
  const atrMap = new Map(atr.map((a) => [a.time, a.value]));
  const upper: IndicatorPoint[] = [];
  const lower: IndicatorPoint[] = [];
  const middle: IndicatorPoint[] = [];
  for (const m of mid) {
    const a = atrMap.get(m.time);
    if (a === undefined) continue;
    middle.push(m);
    upper.push({ time: m.time, value: m.value + mult * a });
    lower.push({ time: m.time, value: m.value - mult * a });
  }
  return { upper, middle, lower };
}

export function computeDonchianChannels(candles: Candle[], period = 20) {
  const p = Math.max(2, Math.floor(period));
  const upper: IndicatorPoint[] = [];
  const middle: IndicatorPoint[] = [];
  const lower: IndicatorPoint[] = [];
  for (let i = p - 1; i < candles.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    upper.push({ time: candles[i].time, value: hi });
    lower.push({ time: candles[i].time, value: lo });
    middle.push({ time: candles[i].time, value: (hi + lo) / 2 });
  }
  return { upper, middle, lower };
}

export function computeStdDev(candles: Candle[], period = 20): IndicatorPoint[] {
  const p = Math.max(2, Math.floor(period));
  const out: IndicatorPoint[] = [];
  for (let i = p - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - p + 1; j <= i; j++) sum += candles[j].close;
    const mean = sum / p;
    let sq = 0;
    for (let j = i - p + 1; j <= i; j++) sq += (candles[j].close - mean) ** 2;
    out.push({ time: candles[i].time, value: Math.sqrt(sq / p) });
  }
  return out;
}

// =============================================================================
// 4. VOLUME INDICATORS (OBV, MFI, Volume Profile, Honest CVD Gate)
// =============================================================================

export function computeOBV(candles: Candle[]): IndicatorPoint[] {
  if (candles.length === 0) return [];
  let obv = 0;
  const out: IndicatorPoint[] = [{ time: candles[0].time, value: 0 }];
  for (let i = 1; i < candles.length; i++) {
    const v = Number(candles[i].volume) || 0;
    if (candles[i].close > candles[i - 1].close) obv += v;
    else if (candles[i].close < candles[i - 1].close) obv -= v;
    out.push({ time: candles[i].time, value: obv });
  }
  return out;
}

export function computeMFI(candles: Candle[], period = 14): IndicatorPoint[] {
  const p = Math.max(2, Math.floor(period));
  const out: IndicatorPoint[] = [];
  if (candles.length <= p) return out;
  for (let i = p; i < candles.length; i++) {
    let pos = 0;
    let neg = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const tp = (candles[j].high + candles[j].low + candles[j].close) / 3;
      const ptp = (candles[j - 1].high + candles[j - 1].low + candles[j - 1].close) / 3;
      const mf = tp * (Number(candles[j].volume) || 0);
      if (tp > ptp) pos += mf;
      else if (tp < ptp) neg += mf;
    }
    const mfi = neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
    out.push({ time: candles[i].time, value: mfi });
  }
  return out;
}

export function computeVolumeProfile(candles: Candle[], bins = 24) {
  if (candles.length === 0) return { bins: [], poc: null as number | null, vah: null as number | null, val: null as number | null, available: false };
  const totalVol = candles.reduce((s, c) => s + (Number(c.volume) || 0), 0);
  if (totalVol <= 0) return { bins: [], poc: null, vah: null, val: null, available: false };

  let hi = -Infinity;
  let lo = Infinity;
  for (const c of candles) {
    if (c.high > hi) hi = c.high;
    if (c.low < lo) lo = c.low;
  }
  if (hi <= lo) return { bins: [], poc: hi, vah: hi, val: lo, available: true };

  const step = (hi - lo) / bins;
  const volBins = new Array(bins).fill(0);
  for (const c of candles) {
    const mid = (c.high + c.low + c.close) / 3;
    const idx = Math.max(0, Math.min(bins - 1, Math.floor((mid - lo) / step)));
    volBins[idx] += Number(c.volume) || 0;
  }

  let pocIdx = 0;
  for (let i = 1; i < bins; i++) {
    if (volBins[i] > volBins[pocIdx]) pocIdx = i;
  }
  const poc = lo + (pocIdx + 0.5) * step;

  // Value Area (70% of volume centered around POC)
  let vaVol = volBins[pocIdx];
  let upIdx = pocIdx;
  let dnIdx = pocIdx;
  const targetVol = totalVol * 0.7;
  while (vaVol < targetVol && (upIdx < bins - 1 || dnIdx > 0)) {
    const nextUp = upIdx < bins - 1 ? volBins[upIdx + 1] : -1;
    const nextDn = dnIdx > 0 ? volBins[dnIdx - 1] : -1;
    if (nextUp >= nextDn) {
      upIdx++;
      vaVol += volBins[upIdx];
    } else {
      dnIdx--;
      vaVol += volBins[dnIdx];
    }
  }

  return {
    available: true,
    poc,
    vah: lo + (upIdx + 1) * step,
    val: lo + dnIdx * step,
    bins: volBins.map((volume, idx) => ({
      low: lo + idx * step,
      high: lo + (idx + 1) * step,
      mid: lo + (idx + 0.5) * step,
      volume,
      isPoc: idx === pocIdx,
    })),
  };
}

export function evaluateCVD(_candles: Candle[]): { available: boolean; reason: string } {
  return {
    available: false,
    reason: 'Cumulative Volume Delta (CVD) requires tick-level buy/sell aggressor order-flow data, which is not present in OHLCV candles.',
  };
}

// =============================================================================
// 5. SMC & ICT COMPLETE OVERLAY ENGINE (Causal, Zero Lookahead Fabrications)
// =============================================================================

export interface SmcIctStyleMap {
  bullObColor?: string;
  bearObColor?: string;
  bullFvgColor?: string;
  bearFvgColor?: string;
  ifvgColor?: string;
  bosColor?: string;
  chochColor?: string;
  idmColor?: string;
  bslColor?: string;
  sslColor?: string;
  eqhEqlColor?: string;
  premiumColor?: string;
  discountColor?: string;
  oteColor?: string;
  pdhPdlColor?: string;
  pwhPwlColor?: string;
  sessionColor?: string;
  opacity?: number;
}

export function computeSmcIctOverlay(
  candles: Candle[],
  options?: {
    swingLen?: number;
    maxZones?: number;
    styles?: SmcIctStyleMap;
  }
): {
  lines: CustomIndicatorSeriesOutput[];
  bands: CustomIndicatorBandOutput[];
  labels: CustomIndicatorLabelOutput[];
  markers: CustomIndicatorMarkerOutput[];
  drawings: CustomIndicatorDrawingOutput[];
  priceLines: Array<{ price: number; title?: string; color?: string; lineStyle?: 'solid' | 'dashed' | 'dotted' }>;
} {
  const swingLen = Math.max(2, Math.min(10, Math.floor(options?.swingLen ?? 3)));
  const maxZones = Math.max(2, Math.min(12, Math.floor(options?.maxZones ?? 6)));
  const s = options?.styles || {};
  const op = s.opacity ?? 0.16;

  const bands: CustomIndicatorBandOutput[] = [];
  const labels: CustomIndicatorLabelOutput[] = [];
  const markers: CustomIndicatorMarkerOutput[] = [];
  const drawings: CustomIndicatorDrawingOutput[] = [];
  const priceLines: Array<{ price: number; title?: string; color?: string; lineStyle?: 'solid' | 'dashed' | 'dotted' }> = [];

  if (candles.length < swingLen * 2 + 5) {
    return { lines: [], bands, labels, markers, drawings, priceLines };
  }

  const lastCandle = candles[candles.length - 1];
  const lastTime = lastCandle.time;

  // 1) Causal Swing Highs / Lows (only confirmed once `swingLen` right bars exist)
  type SwingPt = { index: number; time: number; price: number; type: 'HIGH' | 'LOW'; broken: boolean };
  const swings: SwingPt[] = [];
  for (let i = swingLen; i < candles.length - swingLen; i++) {
    let isH = true;
    let isL = true;
    for (let j = i - swingLen; j <= i + swingLen; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isH = false;
      if (candles[j].low <= candles[i].low) isL = false;
    }
    if (isH) swings.push({ index: i, time: candles[i].time, price: candles[i].high, type: 'HIGH', broken: false });
    if (isL) swings.push({ index: i, time: candles[i].time, price: candles[i].low, type: 'LOW', broken: false });
  }

  // 2) Market Structure (HH/HL/LH/LL), BOS, CHoCH, IDM, Order Blocks, Breaker/Mitigation Blocks
  let prevHigh: SwingPt | null = null;
  let prevLow: SwingPt | null = null;
  let trend: 'BULL' | 'BEAR' | null = null;
  const recentBosChoch: CustomIndicatorDrawingOutput[] = [];
  const bullObs: CustomIndicatorBandOutput[] = [];
  const bearObs: CustomIndicatorBandOutput[] = [];

  for (const sw of swings) {
    if (sw.type === 'HIGH') {
      if (prevHigh) {
        const tag = sw.price > prevHigh.price ? 'HH' : 'LH';
        labels.push({
          time: sw.time,
          price: sw.price,
          text: tag,
          color: tag === 'HH' ? s.bosColor || '#00D68F' : s.bearObColor || '#FF4D5A',
          position: 'aboveBar',
        });
        // Check EQH (within 0.08% tolerance)
        if (Math.abs(sw.price - prevHigh.price) / Math.max(1e-9, prevHigh.price) < 0.0008) {
          drawings.push({
            type: 'line',
            fromTime: prevHigh.time,
            fromPrice: prevHigh.price,
            toTime: sw.time,
            toPrice: sw.price,
            color: s.eqhEqlColor || '#F5D76E',
            lineStyle: 'dotted',
            lineWidth: 1.3,
            label: 'EQH',
          });
        }
      }
      prevHigh = sw;
    } else {
      if (prevLow) {
        const tag = sw.price > prevLow.price ? 'HL' : 'LL';
        labels.push({
          time: sw.time,
          price: sw.price,
          text: tag,
          color: tag === 'HL' ? s.bosColor || '#00D68F' : s.bearObColor || '#FF4D5A',
          position: 'belowBar',
        });
        if (Math.abs(sw.price - prevLow.price) / Math.max(1e-9, prevLow.price) < 0.0008) {
          drawings.push({
            type: 'line',
            fromTime: prevLow.time,
            fromPrice: prevLow.price,
            toTime: sw.time,
            toPrice: sw.price,
            color: s.eqhEqlColor || '#F5D76E',
            lineStyle: 'dotted',
            lineWidth: 1.3,
            label: 'EQL',
          });
        }
      }
      prevLow = sw;
    }
  }

  // BOS / CHoCH + Order Blocks + Breaker Blocks + Liquidity Sweeps
  let activeHigh: SwingPt | null = null;
  let activeLow: SwingPt | null = null;
  let swCursor = 0;

  for (let i = swingLen * 2; i < candles.length; i++) {
    while (swCursor < swings.length && swings[swCursor].index + swingLen <= i) {
      const sPt = swings[swCursor++];
      if (sPt.type === 'HIGH') activeHigh = sPt;
      else activeLow = sPt;
    }
    const c = candles[i];

    // Bullish break of swing high
    if (activeHigh && !activeHigh.broken && c.close > activeHigh.price) {
      const isChoch = trend === 'BEAR';
      activeHigh.broken = true;
      recentBosChoch.push({
        type: 'line',
        fromTime: activeHigh.time,
        fromPrice: activeHigh.price,
        toTime: c.time,
        toPrice: activeHigh.price,
        color: isChoch ? s.chochColor || '#38BDF8' : s.bosColor || '#00D68F',
        lineStyle: 'dashed',
        lineWidth: 1.4,
        label: isChoch ? 'CHoCH' : 'BOS',
      });
      markers.push({
        time: c.time,
        price: c.low,
        shape: 'arrowUp',
        color: isChoch ? s.chochColor || '#38BDF8' : s.bosColor || '#00D68F',
        position: 'belowBar',
        size: 6,
      });
      // Last opposing bearish candle prior to break = Bullish Order Block
      for (let k = i - 1; k >= Math.max(0, activeHigh.index - 2); k--) {
        if (candles[k].close < candles[k].open) {
          bullObs.push({
            fromTime: candles[k].time,
            toTime: lastTime,
            high: candles[k].high,
            low: candles[k].low,
            color: s.bullObColor || '#00D68F',
            opacity: op,
            label: isChoch ? 'Bull OB (Breaker)' : 'Bull OB',
            kind: 'bull_ob',
          });
          break;
        }
      }
      trend = 'BULL';
    } else if (activeHigh && !activeHigh.broken && c.high > activeHigh.price && c.close < activeHigh.price) {
      // BSL Liquidity Sweep
      activeHigh.broken = true;
      labels.push({
        time: c.time,
        price: c.high,
        text: 'BSL Sweep',
        color: s.bslColor || '#F5D76E',
        position: 'aboveBar',
      });
    }

    // Bearish break of swing low
    if (activeLow && !activeLow.broken && c.close < activeLow.price) {
      const isChoch = trend === 'BULL';
      activeLow.broken = true;
      recentBosChoch.push({
        type: 'line',
        fromTime: activeLow.time,
        fromPrice: activeLow.price,
        toTime: c.time,
        toPrice: activeLow.price,
        color: isChoch ? s.chochColor || '#FB923C' : s.bearObColor || '#FF4D5A',
        lineStyle: 'dashed',
        lineWidth: 1.4,
        label: isChoch ? 'CHoCH' : 'BOS',
      });
      markers.push({
        time: c.time,
        price: c.high,
        shape: 'arrowDown',
        color: isChoch ? s.chochColor || '#FB923C' : s.bearObColor || '#FF4D5A',
        position: 'aboveBar',
        size: 6,
      });
      for (let k = i - 1; k >= Math.max(0, activeLow.index - 2); k--) {
        if (candles[k].close > candles[k].open) {
          bearObs.push({
            fromTime: candles[k].time,
            toTime: lastTime,
            high: candles[k].high,
            low: candles[k].low,
            color: s.bearObColor || '#FF4D5A',
            opacity: op,
            label: isChoch ? 'Bear OB (Breaker)' : 'Bear OB',
            kind: 'bear_ob',
          });
          break;
        }
      }
      trend = 'BEAR';
    } else if (activeLow && !activeLow.broken && c.low < activeLow.price && c.close > activeLow.price) {
      // SSL Liquidity Sweep
      activeLow.broken = true;
      labels.push({
        time: c.time,
        price: c.low,
        text: 'SSL Sweep',
        color: s.sslColor || '#A78BFA',
        position: 'belowBar',
      });
    }
  }

  // Keep most recent BOS/CHoCH & OBs clean
  drawings.push(...recentBosChoch.slice(-12));
  bands.push(...bullObs.slice(-maxZones), ...bearObs.slice(-maxZones));

  // 3) Fair Value Gaps (FVG) & Inverse FVG (mitigated FVGs)
  const fvgBands: CustomIndicatorBandOutput[] = [];
  for (let i = Math.max(2, candles.length - 120); i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c2 = candles[i];
    if (c2.low > c0.high) {
      const mitigated = candles.slice(i + 1).some((f) => f.close < c0.high);
      fvgBands.push({
        fromTime: c0.time,
        toTime: lastTime,
        high: c2.low,
        low: c0.high,
        color: mitigated ? s.ifvgColor || '#A78BFA' : s.bullFvgColor || '#22C55E',
        opacity: mitigated ? op * 0.65 : op * 0.85,
        label: mitigated ? 'iFVG (Bear)' : 'Bull FVG',
        kind: mitigated ? 'ifvg' : 'bull_fvg',
      });
    } else if (c2.high < c0.low) {
      const mitigated = candles.slice(i + 1).some((f) => f.close > c0.low);
      fvgBands.push({
        fromTime: c0.time,
        toTime: lastTime,
        high: c0.low,
        low: c2.high,
        color: mitigated ? s.ifvgColor || '#A78BFA' : s.bearFvgColor || '#EF4444',
        opacity: mitigated ? op * 0.65 : op * 0.85,
        label: mitigated ? 'iFVG (Bull)' : 'Bear FVG',
        kind: mitigated ? 'ifvg' : 'bear_fvg',
      });
    }
  }
  bands.push(...fvgBands.slice(-maxZones));

  // 4) IDM (nearest internal pivot before current price)
  if (swings.length >= 2) {
    const idmSwing = swings[swings.length - 2];
    drawings.push({
      type: 'line',
      fromTime: idmSwing.time,
      fromPrice: idmSwing.price,
      toTime: lastTime,
      toPrice: idmSwing.price,
      color: s.idmColor || '#F59E0B',
      lineStyle: 'dotted',
      lineWidth: 1.2,
      label: 'IDM',
    });
  }

  // 5) Premium / Discount & OTE (0.618 - 0.786) from recent range
  const rangeLookback = candles.slice(-80);
  const rangeHigh = Math.max(...rangeLookback.map((c) => c.high));
  const rangeLow = Math.min(...rangeLookback.map((c) => c.low));
  const eq = (rangeHigh + rangeLow) / 2;
  const rangeStartTime = rangeLookback[0].time;
  if (rangeHigh > rangeLow) {
    bands.push({
      fromTime: rangeStartTime,
      toTime: lastTime,
      high: rangeHigh,
      low: eq,
      color: s.premiumColor || '#FF4D5A',
      opacity: 0.05,
      borderWidth: 0,
      label: 'Premium Zone',
      kind: 'premium',
    });
    bands.push({
      fromTime: rangeStartTime,
      toTime: lastTime,
      high: eq,
      low: rangeLow,
      color: s.discountColor || '#00D68F',
      opacity: 0.05,
      borderWidth: 0,
      label: 'Discount Zone',
      kind: 'discount',
    });
    const oteHigh = trend === 'BEAR' ? rangeLow + (rangeHigh - rangeLow) * 0.786 : rangeHigh - (rangeHigh - rangeLow) * 0.618;
    const oteLow = trend === 'BEAR' ? rangeLow + (rangeHigh - rangeLow) * 0.618 : rangeHigh - (rangeHigh - rangeLow) * 0.786;
    bands.push({
      fromTime: candles[Math.max(0, candles.length - 30)].time,
      toTime: lastTime,
      high: Math.max(oteHigh, oteLow),
      low: Math.min(oteHigh, oteLow),
      color: s.oteColor || '#D4AF37',
      opacity: 0.14,
      borderColor: s.oteColor || '#D4AF37',
      borderWidth: 1,
      label: 'OTE (0.618–0.786)',
      kind: 'ote',
    });
    priceLines.push({
      price: eq,
      title: 'EQ (50%)',
      color: s.oteColor || '#D4AF37',
      lineStyle: 'dotted',
    });
  }

  // 6) PDH/PDL, PWH/PWL & Session High/Low (UTC calendar buckets)
  const byDay = new Map<string, { hi: number; lo: number; openT: number }>();
  const byWeek = new Map<string, { hi: number; lo: number }>();
  for (const c of candles) {
    const dt = new Date(c.time * 1000);
    const dayKey = `${dt.getUTCFullYear()}-${dt.getUTCMonth()}-${dt.getUTCDate()}`;
    const dRec = byDay.get(dayKey);
    if (!dRec) byDay.set(dayKey, { hi: c.high, lo: c.low, openT: c.time });
    else {
      if (c.high > dRec.hi) dRec.hi = c.high;
      if (c.low < dRec.lo) dRec.lo = c.low;
    }
    const weekStart = new Date(dt);
    weekStart.setUTCDate(dt.getUTCDate() - dt.getUTCDay());
    const wKey = `${weekStart.getUTCFullYear()}-${weekStart.getUTCMonth()}-${weekStart.getUTCDate()}`;
    const wRec = byWeek.get(wKey);
    if (!wRec) byWeek.set(wKey, { hi: c.high, lo: c.low });
    else {
      if (c.high > wRec.hi) wRec.hi = c.high;
      if (c.low < wRec.lo) wRec.lo = c.low;
    }
  }
  const days = Array.from(byDay.values());
  if (days.length >= 2) {
    const prevDay = days[days.length - 2];
    priceLines.push({ price: prevDay.hi, title: 'PDH', color: s.pdhPdlColor || '#38BDF8', lineStyle: 'dashed' });
    priceLines.push({ price: prevDay.lo, title: 'PDL', color: s.pdhPdlColor || '#38BDF8', lineStyle: 'dashed' });
  }
  const weeks = Array.from(byWeek.values());
  if (weeks.length >= 2) {
    const prevWeek = weeks[weeks.length - 2];
    priceLines.push({ price: prevWeek.hi, title: 'PWH', color: s.pwhPwlColor || '#A78BFA', lineStyle: 'dotted' });
    priceLines.push({ price: prevWeek.lo, title: 'PWL', color: s.pwhPwlColor || '#A78BFA', lineStyle: 'dotted' });
  }

  // Opening Range (first 2 bars of latest UTC day)
  if (days.length >= 1) {
    const curDayOpen = days[days.length - 1].openT;
    const orBars = candles.filter((c) => c.time >= curDayOpen).slice(0, 2);
    if (orBars.length >= 1) {
      bands.push({
        fromTime: orBars[0].time,
        toTime: lastTime,
        high: Math.max(...orBars.map((b) => b.high)),
        low: Math.min(...orBars.map((b) => b.low)),
        color: s.sessionColor || '#D4AF37',
        opacity: 0.08,
        borderColor: s.sessionColor || '#D4AF37',
        borderWidth: 1,
        label: 'Opening Range',
        kind: 'opening_range',
      });
    }
  }

  // BSL / SSL nearest unbroken swings
  const highSwings = swings.filter((x) => x.type === 'HIGH' && !x.broken);
  const lowSwings = swings.filter((x) => x.type === 'LOW' && !x.broken);
  if (highSwings.length > 0) {
    const bsl = highSwings[highSwings.length - 1];
    priceLines.push({ price: bsl.price, title: 'BSL', color: s.bslColor || '#F5D76E', lineStyle: 'dotted' });
  }
  if (lowSwings.length > 0) {
    const ssl = lowSwings[lowSwings.length - 1];
    priceLines.push({ price: ssl.price, title: 'SSL', color: s.sslColor || '#A78BFA', lineStyle: 'dotted' });
  }

  // Keep labels/markers bounded for clean chart performance
  return {
    lines: [],
    bands: bands.slice(-36),
    labels: labels.slice(-45),
    markers: markers.slice(-30),
    drawings: drawings.slice(-24),
    priceLines: priceLines.slice(0, 12),
  };
}

// Re-export helpers for convenience in Studio & Chart registries
export { computeEMA, computeSMA, computeATR, computeRSI };

export const SMC_ICT_STUDIO_TEMPLATE_TS = `export function calculate(ctx: IndicatorContext): IndicatorOutput {
  const { candles, helpers, style, params } = ctx;
  const swingLen = Math.max(2, Math.floor(Number(params.swingLen) || 3));
  const bands: IndicatorBandOutput[] = [];
  const labels: IndicatorLabelOutput[] = [];
  const markers: IndicatorMarkerOutput[] = [];
  const drawings: IndicatorDrawingOutput[] = [];
  const priceLines: Array<{ price: number; title?: string; color?: string; lineStyle?: 'solid' | 'dashed' | 'dotted' }> = [];

  if (candles.length < swingLen * 2 + 5) return { lines: [], bands, labels, markers, drawings, priceLines };
  const lastTime = candles[candles.length - 1].time;

  // 1) Causal swing pivots -> BOS / CHoCH + Order Blocks
  const swings = helpers.pivots(candles, swingLen, swingLen);
  let activeHigh = null as { index: number; time: number; price: number; type: 'HIGH' | 'LOW'; broken?: boolean } | null;
  let activeLow = null as { index: number; time: number; price: number; type: 'HIGH' | 'LOW'; broken?: boolean } | null;
  let trend: 'BULL' | 'BEAR' | null = null;
  let cur = 0;

  for (let i = swingLen * 2; i < candles.length; i++) {
    while (cur < swings.length && swings[cur].index + swingLen <= i) {
      const sw = swings[cur++];
      if (sw.type === 'HIGH') activeHigh = { ...sw, broken: false };
      else activeLow = { ...sw, broken: false };
    }
    const c = candles[i];
    if (activeHigh && !activeHigh.broken && c.close > activeHigh.price) {
      const isChoch = trend === 'BEAR';
      activeHigh.broken = true;
      drawings.push({
        type: 'line',
        fromTime: activeHigh.time,
        fromPrice: activeHigh.price,
        toTime: c.time,
        toPrice: activeHigh.price,
        color: isChoch ? '#38BDF8' : '#00D68F',
        lineStyle: 'dashed',
        lineWidth: 1.5,
        label: isChoch ? 'CHoCH' : 'BOS',
      });
      markers.push({ time: c.time, price: c.low, shape: 'arrowUp', color: '#00D68F', position: 'belowBar', size: 6 });
      for (let k = i - 1; k >= Math.max(0, activeHigh.index - 2); k--) {
        if (candles[k].close < candles[k].open) {
          bands.push({ fromTime: candles[k].time, toTime: lastTime, high: candles[k].high, low: candles[k].low, color: '#00D68F', opacity: 0.16, label: 'Bull OB' });
          break;
        }
      }
      trend = 'BULL';
    }
    if (activeLow && !activeLow.broken && c.close < activeLow.price) {
      const isChoch = trend === 'BULL';
      activeLow.broken = true;
      drawings.push({
        type: 'line',
        fromTime: activeLow.time,
        fromPrice: activeLow.price,
        toTime: c.time,
        toPrice: activeLow.price,
        color: isChoch ? '#FB923C' : '#FF4D5A',
        lineStyle: 'dashed',
        lineWidth: 1.5,
        label: isChoch ? 'CHoCH' : 'BOS',
      });
      markers.push({ time: c.time, price: c.high, shape: 'arrowDown', color: '#FF4D5A', position: 'aboveBar', size: 6 });
      for (let k = i - 1; k >= Math.max(0, activeLow.index - 2); k--) {
        if (candles[k].close > candles[k].open) {
          bands.push({ fromTime: candles[k].time, toTime: lastTime, high: candles[k].high, low: candles[k].low, color: '#FF4D5A', opacity: 0.16, label: 'Bear OB' });
          break;
        }
      }
      trend = 'BEAR';
    }
  }

  // 2) Fair Value Gaps (FVG)
  for (let i = Math.max(2, candles.length - 80); i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c2 = candles[i];
    if (c2.low > c0.high) {
      bands.push({ fromTime: c0.time, toTime: lastTime, high: c2.low, low: c0.high, color: '#22C55E', opacity: 0.12, label: 'Bull FVG' });
    } else if (c2.high < c0.low) {
      bands.push({ fromTime: c0.time, toTime: lastTime, high: c0.low, low: c2.high, color: '#EF4444', opacity: 0.12, label: 'Bear FVG' });
    }
  }

  return {
    lines: [],
    bands: bands.slice(-24),
    labels: labels.slice(-30),
    markers: markers.slice(-24),
    drawings: drawings.slice(-16),
    priceLines,
  };
}
`;
