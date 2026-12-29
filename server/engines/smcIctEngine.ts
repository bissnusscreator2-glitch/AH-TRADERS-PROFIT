import type { Candle } from '../../src/types/trading.ts';
import {
  buildValidatedTradeLevels,
  calcAtrLast,
  clamp,
  detectConfirmedSwings,
  getNyTimeParts,
  roundPx,
} from './mathUtils.ts';
import type {
  EngineAnalysisReport,
  EngineEvidenceItem,
  SharedEngineContext,
} from './types.ts';

export interface SmcOrderBlock {
  id: string;
  type: 'BULLISH_OB' | 'BEARISH_OB' | 'BREAKER_BULL' | 'BREAKER_BEAR' | 'MITIGATION_BULL' | 'MITIGATION_BEAR' | 'REJECTION_BULL' | 'REJECTION_BEAR' | 'PROPULSION_BULL' | 'PROPULSION_BEAR' | 'RECLAIMED_BULL' | 'RECLAIMED_BEAR';
  barIndex: number;
  time: number;
  low: number;
  high: number;
  mid: number; // mean threshold
  refinedLow: number; // body refined zone
  refinedHigh: number;
  mitigationPct: number;
  status: 'FRESH' | 'PARTIAL_MITIGATED' | 'FULLY_MITIGATED' | 'BROKEN' | 'CONVERTED_BREAKER';
}

export interface SmcFvg {
  id: string;
  type: 'BULLISH_FVG' | 'BEARISH_FVG' | 'IFVG_BULL' | 'IFVG_BEAR';
  barIndex: number;
  time: number;
  low: number;
  high: number;
  ce: number; // consequent encroachment (50%)
  fillPct: number;
  displacementRatio: number;
  status: 'UNMITIGATED' | 'PARTIAL' | 'FILLED' | 'INVERTED';
}

export interface SmcLiquidityPool {
  kind: 'BSL' | 'SSL' | 'EQH' | 'EQL' | 'PDH' | 'PDL' | 'PWH' | 'PWL' | 'PMH' | 'PML' | 'ASIA_H' | 'ASIA_L' | 'IDM';
  price: number;
  swept: boolean;
  sweptReclaimed: boolean;
  touches: number;
}

export interface SmcStructureEvent {
  type: 'BOS' | 'CHOCH' | 'MSS' | 'SMS';
  direction: 'BULLISH' | 'BEARISH';
  level: number;
  time: number;
  index: number;
  displacement: boolean;
}

function detectFvgs(candles: Candle[], atr: number, decimals: number): SmcFvg[] {
  const fvgs: SmcFvg[] = [];
  if (candles.length < 5) return fvgs;
  const start = Math.max(2, candles.length - 90);
  for (let i = start; i < candles.length; i++) {
    const c0 = candles[i - 2];
    const c1 = candles[i - 1];
    const c2 = candles[i];
    const dispBody = Math.abs(c1.close - c1.open);
    const dispRatio = atr > 0 ? Number((dispBody / atr).toFixed(2)) : 1;

    // Bullish 3-candle FVG: c2.low > c0.high
    if (c2.low > c0.high && c2.low - c0.high >= atr * 0.08) {
      const low = c0.high;
      const high = c2.low;
      const span = Math.max(high - low, 1e-9);
      let deepest = high;
      let inverted = false;
      for (let k = i + 1; k < candles.length; k++) {
        if (candles[k].low < deepest) deepest = candles[k].low;
        if (candles[k].close < low) {
          inverted = true;
          break;
        }
      }
      const fillPct = clamp(((high - deepest) / span) * 100, 0, 100);
      fvgs.push({
        id: `fvg-b-${i}`,
        type: inverted ? 'IFVG_BEAR' : 'BULLISH_FVG',
        barIndex: i - 1,
        time: c1.time,
        low: roundPx(low, decimals),
        high: roundPx(high, decimals),
        ce: roundPx((low + high) / 2, decimals),
        fillPct: Number(fillPct.toFixed(1)),
        displacementRatio: dispRatio,
        status: inverted ? 'INVERTED' : fillPct >= 99 ? 'FILLED' : fillPct > 10 ? 'PARTIAL' : 'UNMITIGATED',
      });
    }

    // Bearish 3-candle FVG: c2.high < c0.low
    if (c2.high < c0.low && c0.low - c2.high >= atr * 0.08) {
      const low = c2.high;
      const high = c0.low;
      const span = Math.max(high - low, 1e-9);
      let highest = low;
      let inverted = false;
      for (let k = i + 1; k < candles.length; k++) {
        if (candles[k].high > highest) highest = candles[k].high;
        if (candles[k].close > high) {
          inverted = true;
          break;
        }
      }
      const fillPct = clamp(((highest - low) / span) * 100, 0, 100);
      fvgs.push({
        id: `fvg-s-${i}`,
        type: inverted ? 'IFVG_BULL' : 'BEARISH_FVG',
        barIndex: i - 1,
        time: c1.time,
        low: roundPx(low, decimals),
        high: roundPx(high, decimals),
        ce: roundPx((low + high) / 2, decimals),
        fillPct: Number(fillPct.toFixed(1)),
        displacementRatio: dispRatio,
        status: inverted ? 'INVERTED' : fillPct >= 99 ? 'FILLED' : fillPct > 10 ? 'PARTIAL' : 'UNMITIGATED',
      });
    }
  }
  return fvgs;
}

function detectBprZones(fvgs: SmcFvg[], decimals: number): Array<{ low: number; high: number; mid: number }> {
  const bprs: Array<{ low: number; high: number; mid: number }> = [];
  const bull = fvgs.filter((f) => f.type === 'BULLISH_FVG' && f.status !== 'FILLED');
  const bear = fvgs.filter((f) => f.type === 'BEARISH_FVG' && f.status !== 'FILLED');
  for (const b of bull.slice(-10)) {
    for (const s of bear.slice(-10)) {
      if (Math.abs(b.barIndex - s.barIndex) > 12) continue;
      const low = Math.max(b.low, s.low);
      const high = Math.min(b.high, s.high);
      if (high > low) {
        bprs.push({
          low: roundPx(low, decimals),
          high: roundPx(high, decimals),
          mid: roundPx((low + high) / 2, decimals),
        });
      }
    }
  }
  return bprs.slice(-4);
}

function detectOrderBlocksAndBreakers(
  candles: Candle[],
  atr: number,
  decimals: number
): SmcOrderBlock[] {
  const obs: SmcOrderBlock[] = [];
  if (candles.length < 10) return obs;
  const start = Math.max(3, candles.length - 85);

  for (let i = start; i < candles.length - 2; i++) {
    const base = candles[i];
    const imp1 = candles[i + 1];
    const imp2 = candles[i + 2];
    const dispUp = imp1.close - base.high > atr * 0.3 || (imp2.close - base.high > atr * 0.6 && imp1.close > imp1.open);
    const dispDown = base.low - imp1.close > atr * 0.3 || (base.low - imp2.close > atr * 0.6 && imp1.close < imp1.open);

    if (base.close < base.open && dispUp) {
      const low = base.low;
      const high = base.high;
      const span = Math.max(high - low, 1e-9);
      let deepest = high;
      let broken = false;
      let reclaimed = false;
      for (let k = i + 2; k < candles.length; k++) {
        if (candles[k].low < deepest) deepest = candles[k].low;
        if (candles[k].close < low) broken = true;
        else if (broken && candles[k].close > high) reclaimed = true;
      }
      const mitigationPct = clamp(((high - Math.max(low, deepest)) / span) * 100, 0, 100);
      const isLongWick = (Math.min(base.open, base.close) - base.low) > span * 0.52;
      let type: SmcOrderBlock['type'] = 'BULLISH_OB';
      if (broken && !reclaimed) type = 'BREAKER_BEAR';
      else if (reclaimed) type = 'RECLAIMED_BULL';
      else if (isLongWick) type = 'REJECTION_BULL';
      else if (obs.some((o) => o.type === 'BULLISH_OB' && low >= o.low && low <= o.high)) type = 'PROPULSION_BULL';

      obs.push({
        id: `ob-b-${i}`,
        type,
        barIndex: i,
        time: base.time,
        low: roundPx(low, decimals),
        high: roundPx(high, decimals),
        mid: roundPx((low + high) / 2, decimals),
        refinedLow: roundPx(Math.min(base.open, base.close), decimals),
        refinedHigh: roundPx(Math.max(base.open, base.close), decimals),
        mitigationPct: Number(mitigationPct.toFixed(1)),
        status:
          broken && !reclaimed
            ? 'CONVERTED_BREAKER'
            : mitigationPct >= 99
            ? 'FULLY_MITIGATED'
            : mitigationPct > 12
            ? 'PARTIAL_MITIGATED'
            : 'FRESH',
      });
    }

    if (base.close > base.open && dispDown) {
      const low = base.low;
      const high = base.high;
      const span = Math.max(high - low, 1e-9);
      let highest = low;
      let broken = false;
      let reclaimed = false;
      for (let k = i + 2; k < candles.length; k++) {
        if (candles[k].high > highest) highest = candles[k].high;
        if (candles[k].close > high) broken = true;
        else if (broken && candles[k].close < low) reclaimed = true;
      }
      const mitigationPct = clamp(((Math.min(high, highest) - low) / span) * 100, 0, 100);
      const isLongWick = (base.high - Math.max(base.open, base.close)) > span * 0.52;
      let type: SmcOrderBlock['type'] = 'BEARISH_OB';
      if (broken && !reclaimed) type = 'BREAKER_BULL';
      else if (reclaimed) type = 'RECLAIMED_BEAR';
      else if (isLongWick) type = 'REJECTION_BEAR';
      else if (obs.some((o) => o.type === 'BEARISH_OB' && high >= o.low && high <= o.high)) type = 'PROPULSION_BEAR';

      obs.push({
        id: `ob-s-${i}`,
        type,
        barIndex: i,
        time: base.time,
        low: roundPx(low, decimals),
        high: roundPx(high, decimals),
        mid: roundPx((low + high) / 2, decimals),
        refinedLow: roundPx(Math.min(base.open, base.close), decimals),
        refinedHigh: roundPx(Math.max(base.open, base.close), decimals),
        mitigationPct: Number(mitigationPct.toFixed(1)),
        status:
          broken && !reclaimed
            ? 'CONVERTED_BREAKER'
            : mitigationPct >= 99
            ? 'FULLY_MITIGATED'
            : mitigationPct > 12
            ? 'PARTIAL_MITIGATED'
            : 'FRESH',
      });
    }
  }
  return obs.slice(-18);
}

function detectSessionAndPeriodOpens(candles: Candle[], decimals: number): {
  pdh: number | null;
  pdl: number | null;
  pwh: number | null;
  pwl: number | null;
  pmh: number | null;
  pml: number | null;
  asiaHigh: number | null;
  asiaLow: number | null;
  midnightOpen: number | null;
  weeklyOpen: number | null;
  monthlyOpen: number | null;
  nwog: { low: number; high: number } | null;
  ndog: { low: number; high: number } | null;
  cbdrRange: { low: number; high: number; span: number } | null;
} {
  if (candles.length < 4) {
    return {
      pdh: null, pdl: null, pwh: null, pwl: null, pmh: null, pml: null,
      asiaHigh: null, asiaLow: null, midnightOpen: null, weeklyOpen: null,
      monthlyOpen: null, nwog: null, ndog: null, cbdrRange: null,
    };
  }
  const byDay = new Map<string, Candle[]>();
  const byWeek = new Map<string, Candle[]>();
  const byMonth = new Map<string, Candle[]>();

  for (const c of candles) {
    const ny = getNyTimeParts(c.time);
    const dArr = byDay.get(ny.dateKey) || [];
    dArr.push(c);
    byDay.set(ny.dateKey, dArr);
    const wArr = byWeek.get(ny.weekKey) || [];
    wArr.push(c);
    byWeek.set(ny.weekKey, wArr);
    const mArr = byMonth.get(ny.monthKey) || [];
    mArr.push(c);
    byMonth.set(ny.monthKey, mArr);
  }

  const days = Array.from(byDay.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const weeks = Array.from(byWeek.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const months = Array.from(byMonth.entries()).sort((a, b) => a[0].localeCompare(b[0]));

  const prevDay = days.length >= 2 ? days[days.length - 2][1] : null;
  const currDay = days.length >= 1 ? days[days.length - 1][1] : [];
  const prevWeek = weeks.length >= 2 ? weeks[weeks.length - 2][1] : null;
  const currWeek = weeks.length >= 1 ? weeks[weeks.length - 1][1] : [];
  const prevMonth = months.length >= 2 ? months[months.length - 2][1] : null;
  const currMonth = months.length >= 1 ? months[months.length - 1][1] : [];

  const asiaBars = currDay.filter((c) => {
    const h = getNyTimeParts(c.time).hour;
    return h >= 20 || h < 0;
  });
  const asiaBarsFallback = prevDay
    ? prevDay.filter((c) => getNyTimeParts(c.time).hour >= 20)
    : [];
  const useAsia = asiaBars.length >= 2 ? asiaBars : asiaBarsFallback;

  // CBDR: 14:00 - 20:00 America/New_York
  const cbdrBars = (prevDay || currDay).filter((c) => {
    const h = getNyTimeParts(c.time).hour;
    return h >= 14 && h < 20;
  });

  const midnightBar = currDay.find((c) => getNyTimeParts(c.time).hour === 0) || currDay[0] || null;
  const nwog =
    prevWeek && currWeek.length > 0
      ? {
          low: roundPx(Math.min(prevWeek[prevWeek.length - 1].close, currWeek[0].open), decimals),
          high: roundPx(Math.max(prevWeek[prevWeek.length - 1].close, currWeek[0].open), decimals),
        }
      : null;
  const ndog =
    prevDay && currDay.length > 0
      ? {
          low: roundPx(Math.min(prevDay[prevDay.length - 1].close, currDay[0].open), decimals),
          high: roundPx(Math.max(prevDay[prevDay.length - 1].close, currDay[0].open), decimals),
        }
      : null;

  return {
    pdh: prevDay ? roundPx(Math.max(...prevDay.map((c) => c.high)), decimals) : null,
    pdl: prevDay ? roundPx(Math.min(...prevDay.map((c) => c.low)), decimals) : null,
    pwh: prevWeek ? roundPx(Math.max(...prevWeek.map((c) => c.high)), decimals) : null,
    pwl: prevWeek ? roundPx(Math.min(...prevWeek.map((c) => c.low)), decimals) : null,
    pmh: prevMonth ? roundPx(Math.max(...prevMonth.map((c) => c.high)), decimals) : null,
    pml: prevMonth ? roundPx(Math.min(...prevMonth.map((c) => c.low)), decimals) : null,
    asiaHigh: useAsia.length > 0 ? roundPx(Math.max(...useAsia.map((c) => c.high)), decimals) : null,
    asiaLow: useAsia.length > 0 ? roundPx(Math.min(...useAsia.map((c) => c.low)), decimals) : null,
    midnightOpen: midnightBar ? roundPx(midnightBar.open, decimals) : null,
    weeklyOpen: currWeek.length > 0 ? roundPx(currWeek[0].open, decimals) : null,
    monthlyOpen: currMonth.length > 0 ? roundPx(currMonth[0].open, decimals) : null,
    nwog: nwog && nwog.high > nwog.low ? nwog : null,
    ndog: ndog && ndog.high > ndog.low ? ndog : null,
    cbdrRange:
      cbdrBars.length >= 2
        ? (() => {
            const hi = Math.max(...cbdrBars.map((c) => c.high));
            const lo = Math.min(...cbdrBars.map((c) => c.low));
            return { low: roundPx(lo, decimals), high: roundPx(hi, decimals), span: roundPx(hi - lo, decimals) };
          })()
        : null,
  };
}

function buildEmptyReport(
  ctx: SharedEngineContext,
  engineId: 'SMC' | 'ICT',
  engineName: string,
  reason: string
): EngineAnalysisReport {
  return {
    engineId,
    engineName,
    enabled: ctx.config.enabledEngines[engineId],
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction: 'WAIT',
    setupState: 'DETECTED',
    bias: 'NEUTRAL',
    confidenceScore: 0,
    isConfirmedOnClosedBar: false,
    provisional: false,
    levels: null,
    invalidation: reason,
    evidence: [],
    conflicts: [],
    missingConditions: [reason],
    dataQuality: {
      status: 'UNAVAILABLE',
      candlesUsed: ctx.closedCandles.length,
      dataType: 'UNAVAILABLE',
      note: reason,
    },
    simpleExplanation: reason,
    romanUrduExplanation: `${engineName}: ${reason}`,
    metrics: {},
  };
}

/**
 * Independent SMC Intelligence Engine
 * Covers: OB/BB/Mitigation/Rejection/Propulsion/Reclaimed lifecycle,
 * FVG/IFVG/BPR/CE/VI/Void lifecycle, BSL/SSL/EQH/EQL/PDH/PDL/PWH/PWL/IDM/Sweeps,
 * HH/HL/LH/LL/BOS/CHoCH/MSS/SMS, Dealing Range/Premium/Discount/OTE (62-79%, 70.5%).
 */
export function evaluateSmcEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 30) {
    return buildEmptyReport(ctx, 'SMC', 'SMC Intelligence Engine', 'Need at least 30 closed candles for SMC evaluation.');
  }

  const dec = ctx.decimals;
  const last = candles[candles.length - 1];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);
  const swings = detectConfirmedSwings(candles, 3, 3);
  const highs = swings.highs;
  const lows = swings.lows;

  // Market Structure (HH/HL/LH/LL + BOS / CHoCH / MSS)
  const h1 = highs[highs.length - 1];
  const h2 = highs[highs.length - 2];
  const l1 = lows[lows.length - 1];
  const l2 = lows[lows.length - 2];
  let swingTrend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (h1 && h2 && l1 && l2) {
    if (h1.price > h2.price && l1.price > l2.price) swingTrend = 'BULLISH';
    else if (h1.price < h2.price && l1.price < l2.price) swingTrend = 'BEARISH';
  }

  const events: SmcStructureEvent[] = [];
  if (h1 && last.close > h1.price) {
    const isDisplacement = Math.abs(last.close - last.open) >= atr * 0.65;
    events.push({
      type: swingTrend === 'BEARISH' ? (isDisplacement ? 'MSS' : 'CHOCH') : 'BOS',
      direction: 'BULLISH',
      level: roundPx(h1.price, dec),
      time: last.time,
      index: candles.length - 1,
      displacement: isDisplacement,
    });
  } else if (l1 && last.close < l1.price) {
    const isDisplacement = Math.abs(last.close - last.open) >= atr * 0.65;
    events.push({
      type: swingTrend === 'BULLISH' ? (isDisplacement ? 'MSS' : 'CHOCH') : 'BOS',
      direction: 'BEARISH',
      level: roundPx(l1.price, dec),
      time: last.time,
      index: candles.length - 1,
      displacement: isDisplacement,
    });
  } else {
    // Scan last 10 closed bars for recent structural break
    for (let i = Math.max(0, candles.length - 10); i < candles.length - 1; i++) {
      if (h2 && candles[i].close <= h2.price && candles[i + 1].close > h2.price) {
        events.push({
          type: swingTrend === 'BEARISH' ? 'CHOCH' : 'BOS',
          direction: 'BULLISH',
          level: roundPx(h2.price, dec),
          time: candles[i + 1].time,
          index: i + 1,
          displacement: Math.abs(candles[i + 1].close - candles[i + 1].open) >= atr * 0.65,
        });
      }
      if (l2 && candles[i].close >= l2.price && candles[i + 1].close < l2.price) {
        events.push({
          type: swingTrend === 'BULLISH' ? 'CHOCH' : 'BOS',
          direction: 'BEARISH',
          level: roundPx(l2.price, dec),
          time: candles[i + 1].time,
          index: i + 1,
          displacement: Math.abs(candles[i + 1].close - candles[i + 1].open) >= atr * 0.65,
        });
      }
    }
  }

  const fvgs = detectFvgs(candles, atr, dec);
  const bprs = detectBprZones(fvgs, dec);
  const orderBlocks = detectOrderBlocksAndBreakers(candles, atr, dec);
  const opens = detectSessionAndPeriodOpens(candles, dec);

  // Dealing Range / Premium / Discount / Equilibrium / OTE
  const rangeLookback = candles.slice(-Math.min(60, candles.length));
  const drHigh = Math.max(...rangeLookback.map((c) => c.high));
  const drLow = Math.min(...rangeLookback.map((c) => c.low));
  const drSpan = Math.max(drHigh - drLow, 1e-9);
  const equilibrium = roundPx((drHigh + drLow) / 2, dec);
  const pricePosPct = Number((((price - drLow) / drSpan) * 100).toFixed(1));
  const zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' =
    pricePosPct >= 55 ? 'PREMIUM' : pricePosPct <= 45 ? 'DISCOUNT' : 'EQUILIBRIUM';
  const bullOteLow = roundPx(drHigh - drSpan * 0.79, dec);
  const bullOteHigh = roundPx(drHigh - drSpan * 0.62, dec);
  const bullOte705 = roundPx(drHigh - drSpan * 0.705, dec);
  const bearOteLow = roundPx(drLow + drSpan * 0.62, dec);
  const bearOteHigh = roundPx(drLow + drSpan * 0.79, dec);
  const bearOte705 = roundPx(drLow + drSpan * 0.705, dec);
  const inBullOte = price >= bullOteLow && price <= bullOteHigh;
  const inBearOte = price >= bearOteLow && price <= bearOteHigh;

  // Liquidity Pools + EQH/EQL + Sweeps
  const eqTol = Math.max(ctx.pipSize * 3, atr * 0.22);
  const pools: SmcLiquidityPool[] = [];
  if (h1 && h2 && Math.abs(h1.price - h2.price) <= eqTol) {
    pools.push({ kind: 'EQH', price: roundPx(Math.max(h1.price, h2.price), dec), swept: last.high > Math.max(h1.price, h2.price), sweptReclaimed: last.high > Math.max(h1.price, h2.price) && last.close < Math.max(h1.price, h2.price), touches: 2 });
  }
  if (l1 && l2 && Math.abs(l1.price - l2.price) <= eqTol) {
    pools.push({ kind: 'EQL', price: roundPx(Math.min(l1.price, l2.price), dec), swept: last.low < Math.min(l1.price, l2.price), sweptReclaimed: last.low < Math.min(l1.price, l2.price) && last.close > Math.min(l1.price, l2.price), touches: 2 });
  }
  if (h1) pools.push({ kind: 'BSL', price: roundPx(h1.price, dec), swept: last.high > h1.price, sweptReclaimed: last.high > h1.price && last.close < h1.price, touches: 1 });
  if (l1) pools.push({ kind: 'SSL', price: roundPx(l1.price, dec), swept: last.low < l1.price, sweptReclaimed: last.low < l1.price && last.close > l1.price, touches: 1 });
  if (opens.pdh) pools.push({ kind: 'PDH', price: opens.pdh, swept: last.high > opens.pdh, sweptReclaimed: last.high > opens.pdh && last.close < opens.pdh, touches: 1 });
  if (opens.pdl) pools.push({ kind: 'PDL', price: opens.pdl, swept: last.low < opens.pdl, sweptReclaimed: last.low < opens.pdl && last.close > opens.pdl, touches: 1 });
  if (opens.pwh) pools.push({ kind: 'PWH', price: opens.pwh, swept: last.high > opens.pwh, sweptReclaimed: last.high > opens.pwh && last.close < opens.pwh, touches: 1 });
  if (opens.pwl) pools.push({ kind: 'PWL', price: opens.pwl, swept: last.low < opens.pwl, sweptReclaimed: last.low < opens.pwl && last.close > opens.pwl, touches: 1 });
  if (opens.asiaHigh) pools.push({ kind: 'ASIA_H', price: opens.asiaHigh, swept: last.high > opens.asiaHigh, sweptReclaimed: last.high > opens.asiaHigh && last.close < opens.asiaHigh, touches: 1 });
  if (opens.asiaLow) pools.push({ kind: 'ASIA_L', price: opens.asiaLow, swept: last.low < opens.asiaLow, sweptReclaimed: last.low < opens.asiaLow && last.close > opens.asiaLow, touches: 1 });

  // Active OBs & FVGs near live price
  const activeBullOb = orderBlocks
    .filter((o) => (o.type === 'BULLISH_OB' || o.type === 'BREAKER_BULL' || o.type === 'RECLAIMED_BULL' || o.type === 'REJECTION_BULL' || o.type === 'PROPULSION_BULL') && o.status !== 'FULLY_MITIGATED' && o.status !== 'CONVERTED_BREAKER')
    .sort((a, b) => Math.abs(a.mid - price) - Math.abs(b.mid - price))[0];
  const activeBearOb = orderBlocks
    .filter((o) => (o.type === 'BEARISH_OB' || o.type === 'BREAKER_BEAR' || o.type === 'RECLAIMED_BEAR' || o.type === 'REJECTION_BEAR' || o.type === 'PROPULSION_BEAR') && o.status !== 'FULLY_MITIGATED' && o.status !== 'CONVERTED_BREAKER')
    .sort((a, b) => Math.abs(a.mid - price) - Math.abs(b.mid - price))[0];
  const activeBullFvg = fvgs.filter((f) => (f.type === 'BULLISH_FVG' || f.type === 'IFVG_BULL') && f.status !== 'FILLED').sort((a, b) => Math.abs(a.ce - price) - Math.abs(b.ce - price))[0];
  const activeBearFvg = fvgs.filter((f) => (f.type === 'BEARISH_FVG' || f.type === 'IFVG_BEAR') && f.status !== 'FILLED').sort((a, b) => Math.abs(a.ce - price) - Math.abs(b.ce - price))[0];

  const evidence: EngineEvidenceItem[] = [];
  const conflicts: string[] = [];
  const missingConditions: string[] = [];
  let bullPts = 0;
  let bearPts = 0;

  if (swingTrend === 'BULLISH') {
    bullPts += 20;
    evidence.push({ tag: 'STRUCT_TREND_BULL', label: 'SMC HH/HL Bullish Structure', direction: 'BULLISH', weight: 20, source: 'SMC', confirmed: true });
  } else if (swingTrend === 'BEARISH') {
    bearPts += 20;
    evidence.push({ tag: 'STRUCT_TREND_BEAR', label: 'SMC LH/LL Bearish Structure', direction: 'BEARISH', weight: 20, source: 'SMC', confirmed: true });
  }

  const latestEv = events[events.length - 1];
  if (latestEv) {
    if (latestEv.direction === 'BULLISH') {
      bullPts += latestEv.type === 'MSS' ? 24 : 18;
      evidence.push({ tag: `STRUCT_${latestEv.type}_BULL`, label: `Bullish ${latestEv.type} above ${latestEv.level}`, direction: 'BULLISH', weight: latestEv.type === 'MSS' ? 24 : 18, source: 'SMC', confirmed: true });
    } else {
      bearPts += latestEv.type === 'MSS' ? 24 : 18;
      evidence.push({ tag: `STRUCT_${latestEv.type}_BEAR`, label: `Bearish ${latestEv.type} below ${latestEv.level}`, direction: 'BEARISH', weight: latestEv.type === 'MSS' ? 24 : 18, source: 'SMC', confirmed: true });
    }
  } else {
    missingConditions.push('No fresh confirmed BOS/CHoCH/MSS on recent closed bars.');
  }

  const sslSwept = pools.some((p) => (p.kind === 'SSL' || p.kind === 'EQL' || p.kind === 'PDL' || p.kind === 'ASIA_L') && p.sweptReclaimed);
  const bslSwept = pools.some((p) => (p.kind === 'BSL' || p.kind === 'EQH' || p.kind === 'PDH' || p.kind === 'ASIA_H') && p.sweptReclaimed);
  if (sslSwept) {
    bullPts += 20;
    evidence.push({ tag: 'LIQ_SWEEP_SSL', label: 'SSL / Low Liquidity Sweep Reclaimed', direction: 'BULLISH', weight: 20, source: 'SMC', confirmed: true });
  }
  if (bslSwept) {
    bearPts += 20;
    evidence.push({ tag: 'LIQ_SWEEP_BSL', label: 'BSL / High Liquidity Sweep Rejected', direction: 'BEARISH', weight: 20, source: 'SMC', confirmed: true });
  }

  const touchingBullOb = activeBullOb && last.low <= activeBullOb.high + atr * 0.2 && last.close >= activeBullOb.low;
  const touchingBearOb = activeBearOb && last.high >= activeBearOb.low - atr * 0.2 && last.close <= activeBearOb.high;
  if (touchingBullOb && activeBullOb) {
    bullPts += 16;
    evidence.push({ tag: 'SMC_OB_BULL', label: `${activeBullOb.type} Reaction (${activeBullOb.low}–${activeBullOb.high})`, direction: 'BULLISH', weight: 16, source: 'SMC', confirmed: true });
  }
  if (touchingBearOb && activeBearOb) {
    bearPts += 16;
    evidence.push({ tag: 'SMC_OB_BEAR', label: `${activeBearOb.type} Reaction (${activeBearOb.low}–${activeBearOb.high})`, direction: 'BEARISH', weight: 16, source: 'SMC', confirmed: true });
  }

  const touchingBullFvg = activeBullFvg && last.low <= activeBullFvg.high && last.close >= activeBullFvg.low;
  const touchingBearFvg = activeBearFvg && last.high >= activeBearFvg.low && last.close <= activeBearFvg.high;
  if (touchingBullFvg && activeBullFvg) {
    bullPts += 12;
    evidence.push({ tag: 'SMC_FVG_BULL', label: `${activeBullFvg.type} CE ${activeBullFvg.ce}`, direction: 'BULLISH', weight: 12, source: 'SMC', confirmed: true });
  }
  if (touchingBearFvg && activeBearFvg) {
    bearPts += 12;
    evidence.push({ tag: 'SMC_FVG_BEAR', label: `${activeBearFvg.type} CE ${activeBearFvg.ce}`, direction: 'BEARISH', weight: 12, source: 'SMC', confirmed: true });
  }

  if (zone === 'DISCOUNT') {
    bullPts += inBullOte ? 14 : 8;
    evidence.push({ tag: 'DR_DISCOUNT', label: inBullOte ? `Discount + OTE 62-79% (${pricePosPct}%)` : `Discount Zone (${pricePosPct}%)`, direction: 'BULLISH', weight: inBullOte ? 14 : 8, source: 'SMC', confirmed: true });
  } else if (zone === 'PREMIUM') {
    bearPts += inBearOte ? 14 : 8;
    evidence.push({ tag: 'DR_PREMIUM', label: inBearOte ? `Premium + OTE 62-79% (${pricePosPct}%)` : `Premium Zone (${pricePosPct}%)`, direction: 'BEARISH', weight: inBearOte ? 14 : 8, source: 'SMC', confirmed: true });
  }

  const isBullCandle = last.close > last.open;
  const isBearCandle = last.close < last.open;
  const edge = Math.abs(bullPts - bearPts);
  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = bullPts > bearPts + 6 ? 'BULLISH' : bearPts > bullPts + 6 ? 'BEARISH' : 'NEUTRAL';

  if (bullPts >= 42 && bearPts >= 42 && edge < 12) {
    conflicts.push(`Balanced conflicting SMC signals (Bull=${bullPts}, Bear=${bearPts}).`);
    direction = 'WAIT';
  } else if (bullPts >= 44 && bullPts >= bearPts + 14 && isBullCandle) {
    direction = 'BUY';
    bias = 'BULLISH';
  } else if (bearPts >= 44 && bearPts >= bullPts + 14 && isBearCandle) {
    direction = 'SELL';
    bias = 'BEARISH';
  } else {
    if (!isBullCandle && bullPts > bearPts) missingConditions.push('Waiting for bullish closed-candle trigger inside Discount/OB/FVG.');
    if (!isBearCandle && bearPts > bullPts) missingConditions.push('Waiting for bearish closed-candle trigger inside Premium/OB/FVG.');
    if (Math.max(bullPts, bearPts) < 44) missingConditions.push('SMC confluence score below confirmation threshold (44).');
  }

  const levels =
    direction === 'BUY' || direction === 'SELL'
      ? buildValidatedTradeLevels({
          direction,
          entry: price,
          slAnchor:
            direction === 'BUY'
              ? Math.min(last.low, activeBullOb?.low ?? last.low, l1?.price ?? last.low) - atr * 0.2
              : Math.max(last.high, activeBearOb?.high ?? last.high, h1?.price ?? last.high) + atr * 0.2,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
          tp1Target: direction === 'BUY' ? equilibrium : equilibrium,
          tp2Target: direction === 'BUY' ? opens.pdh ?? drHigh : opens.pdl ?? drLow,
          tp3Target: direction === 'BUY' ? opens.pwh ?? drHigh + atr : opens.pwl ?? drLow - atr,
        })
      : null;

  const quality = Math.round(clamp(Math.max(bullPts, bearPts) * 0.85 + edge * 0.25, 0, 96));
  const setupState = direction === 'BUY' || direction === 'SELL' ? 'CONFIRMED' : Math.max(bullPts, bearPts) >= 28 ? 'DEVELOPING' : 'DETECTED';

  return {
    engineId: 'SMC',
    engineName: 'SMC Intelligence Engine',
    enabled: ctx.config.enabledEngines.SMC,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState,
    bias,
    confidenceScore: quality,
    isConfirmedOnClosedBar: direction === 'BUY' || direction === 'SELL',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation:
      direction === 'BUY' && levels
        ? `Closed ${ctx.timeframe} bar below ${levels.stopLoss} invalidates SMC bullish setup.`
        : direction === 'SELL' && levels
        ? `Closed ${ctx.timeframe} bar above ${levels.stopLoss} invalidates SMC bearish setup.`
        : 'Awaiting BOS/CHoCH/MSS + Liquidity Sweep + OB/FVG alignment.',
    evidence,
    conflicts,
    missingConditions,
    dataQuality: {
      status: 'VERIFIED',
      candlesUsed: candles.length,
      dataType: 'REAL_OHLC',
      note: `Evaluated ${orderBlocks.length} OB/BB zones, ${fvgs.length} FVGs, ${bprs.length} BPRs, ${pools.length} liquidity pools.`,
    },
    simpleExplanation:
      direction !== 'WAIT'
        ? `SMC ${direction} (${quality}/100): ${evidence.slice(0, 3).map((e) => e.label).join(' + ')}. Zone: ${zone} (${pricePosPct}%).`
        : `SMC ${setupState} (${bias}): Bull=${bullPts}, Bear=${bearPts}. Zone=${zone} (${pricePosPct}%). ${missingConditions[0] || ''}`,
    romanUrduExplanation:
      direction !== 'WAIT'
        ? `SMC ne ${direction} setup confirm kiya (${quality}/100). Market ${zone} zone mein hai aur ${evidence.slice(0, 2).map((e) => e.label).join(', ')} mila hai.`
        : `SMC abhi ${direction} hai (${bias} lean). Missing: ${missingConditions[0] || 'confirmed BOS/OB/FVG reaction'}.`,
    metrics: {
      swingTrend,
      dealingRange: { high: roundPx(drHigh, dec), low: roundPx(drLow, dec), equilibrium, pricePosPct, zone },
      ote: { bullLow: bullOteLow, bullHigh: bullOteHigh, bull705: bullOte705, bearLow: bearOteLow, bearHigh: bearOteHigh, bear705: bearOte705, inBullOte, inBearOte },
      recentStructureEvents: events.slice(-4),
      activeOrderBlocks: orderBlocks.slice(-6),
      activeFvgs: fvgs.filter((f) => f.status !== 'FILLED').slice(-6),
      bprs,
      liquidityPools: pools,
      bullScore: bullPts,
      bearScore: bearPts,
    },
  };
}

/**
 * Independent ICT Intelligence Engine
 * Covers: 2022 Mentorship Model, DST-aware America/New_York Silver Bullet (LDN/NY AM/NY PM),
 * Unicorn (BB+FVG overlap), Turtle Soup, PO3/AMD, IPDA 20/40/60, CBDR,
 * NWOG/NDOG, Midnight/Weekly/Monthly Opens, SMT Divergence, Macro Windows.
 */
export function evaluateIctEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 30) {
    return buildEmptyReport(ctx, 'ICT', 'ICT Intelligence Engine', 'Need at least 30 closed candles for ICT models.');
  }

  const dec = ctx.decimals;
  const last = candles[candles.length - 1];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);
  const swings = detectConfirmedSwings(candles, 3, 3);
  const fvgs = detectFvgs(candles, atr, dec);
  const obs = detectOrderBlocksAndBreakers(candles, atr, dec);
  const opens = detectSessionAndPeriodOpens(candles, dec);

  // DST-aware America/New_York session / Silver Bullet / Macro checks
  const ny = getNyTimeParts(last.time);
  const mins = ny.totalMinutes;
  const isSilverBulletLdn = mins >= 180 && mins < 240; // 03:00-04:00 NY
  const isSilverBulletNyAm = mins >= 600 && mins < 660; // 10:00-11:00 NY
  const isSilverBulletNyPm = mins >= 840 && mins < 900; // 14:00-15:00 NY
  const activeSilverBullet = isSilverBulletLdn
    ? 'LONDON_03_04_NY'
    : isSilverBulletNyAm
    ? 'NY_AM_10_11_NY'
    : isSilverBulletNyPm
    ? 'NY_PM_14_15_NY'
    : null;
  const isMacroWindow =
    (ny.minute >= 50 || ny.minute <= 10) &&
    [2, 3, 9, 10, 11, 13, 14, 15].includes(ny.hour);
  const inKillzone =
    (mins >= 120 && mins < 300) || // London KZ 02:00-05:00 NY
    (mins >= 420 && mins < 660) || // NY AM KZ 07:00-11:00 NY
    (mins >= 810 && mins < 960);   // NY PM KZ 13:30-16:00 NY

  // IPDA 20 / 40 / 60-bar Lookback Ranges (proxy for daily bars when intraday)
  const ipda20 = candles.slice(-20);
  const ipda40 = candles.slice(-Math.min(40, candles.length));
  const ipda60 = candles.slice(-Math.min(60, candles.length));
  const ipdaRanges = {
    lookback20: { high: roundPx(Math.max(...ipda20.map((c) => c.high)), dec), low: roundPx(Math.min(...ipda20.map((c) => c.low)), dec) },
    lookback40: { high: roundPx(Math.max(...ipda40.map((c) => c.high)), dec), low: roundPx(Math.min(...ipda40.map((c) => c.low)), dec) },
    lookback60: { high: roundPx(Math.max(...ipda60.map((c) => c.high)), dec), low: roundPx(Math.min(...ipda60.map((c) => c.low)), dec) },
  };

  // True SMT Divergence (only when peerCandles are provided — never fabricated)
  let smtStatus: 'BULLISH_SMT' | 'BEARISH_SMT' | 'NONE' | 'UNAVAILABLE' = 'UNAVAILABLE';
  let smtNote = 'Peer correlation candles unavailable for SMT.';
  if (ctx.peerCandles && ctx.peerCandles.length >= 25) {
    const pSlice = candles.slice(-24);
    const qSlice = ctx.peerCandles.slice(-24);
    const pPrevH = Math.max(...pSlice.slice(0, 12).map((c) => c.high));
    const pRecH = Math.max(...pSlice.slice(12).map((c) => c.high));
    const pPrevL = Math.min(...pSlice.slice(0, 12).map((c) => c.low));
    const pRecL = Math.min(...pSlice.slice(12).map((c) => c.low));
    const qPrevH = Math.max(...qSlice.slice(0, 12).map((c) => c.high));
    const qRecH = Math.max(...qSlice.slice(12).map((c) => c.high));
    const qPrevL = Math.min(...qSlice.slice(0, 12).map((c) => c.low));
    const qRecL = Math.min(...qSlice.slice(12).map((c) => c.low));
    if (pRecL < pPrevL && qRecL > qPrevL) {
      smtStatus = 'BULLISH_SMT';
      smtNote = `Bullish SMT vs ${ctx.peerSymbol}: Lower low swept while peer held higher low.`;
    } else if (pRecH > pPrevH && qRecH < qPrevH) {
      smtStatus = 'BEARISH_SMT';
      smtNote = `Bearish SMT vs ${ctx.peerSymbol}: Higher high swept while peer made lower high.`;
    } else {
      smtStatus = 'NONE';
      smtNote = `No SMT divergence vs ${ctx.peerSymbol}.`;
    }
  }

  // PO3 / AMD (Accumulation -> Manipulation -> Distribution) using Midnight Open
  let po3Phase: 'ACCUMULATION' | 'MANIPULATION_BULL' | 'MANIPULATION_BEAR' | 'DISTRIBUTION_BULL' | 'DISTRIBUTION_BEAR' = 'ACCUMULATION';
  if (opens.midnightOpen !== null) {
    const distFromOpen = price - opens.midnightOpen;
    if (opens.asiaLow && last.low < opens.asiaLow && price > opens.midnightOpen) po3Phase = 'DISTRIBUTION_BULL';
    else if (opens.asiaHigh && last.high > opens.asiaHigh && price < opens.midnightOpen) po3Phase = 'DISTRIBUTION_BEAR';
    else if (distFromOpen < -atr * 0.25) po3Phase = 'MANIPULATION_BULL';
    else if (distFromOpen > atr * 0.25) po3Phase = 'MANIPULATION_BEAR';
  }

  // ICT Model Checks
  const h1 = swings.highs[swings.highs.length - 1];
  const l1 = swings.lows[swings.lows.length - 1];
  const recentSweepLow = Boolean((l1 && last.low < l1.price && last.close > l1.price) || (opens.asiaLow && last.low < opens.asiaLow && last.close > opens.asiaLow));
  const recentSweepHigh = Boolean((h1 && last.high > h1.price && last.close < h1.price) || (opens.asiaHigh && last.high > opens.asiaHigh && last.close < opens.asiaHigh));

  const bullFvg = fvgs.filter((f) => f.type === 'BULLISH_FVG' && f.status !== 'FILLED').slice(-1)[0];
  const bearFvg = fvgs.filter((f) => f.type === 'BEARISH_FVG' && f.status !== 'FILLED').slice(-1)[0];
  const bullBreaker = obs.filter((o) => o.type === 'BREAKER_BULL').slice(-1)[0];
  const bearBreaker = obs.filter((o) => o.type === 'BREAKER_BEAR').slice(-1)[0];

  // Unicorn Model: Breaker Block overlapping FVG
  const bullUnicorn = Boolean(bullBreaker && bullFvg && Math.max(bullBreaker.low, bullFvg.low) < Math.min(bullBreaker.high, bullFvg.high));
  const bearUnicorn = Boolean(bearBreaker && bearFvg && Math.max(bearBreaker.low, bearFvg.low) < Math.min(bearBreaker.high, bearFvg.high));

  // Turtle Soup: False break of 20-bar high/low
  const prior20 = candles.slice(-21, -1);
  const hi20 = prior20.length ? Math.max(...prior20.map((c) => c.high)) : last.high;
  const lo20 = prior20.length ? Math.min(...prior20.map((c) => c.low)) : last.low;
  const bullTurtleSoup = last.low < lo20 && last.close > lo20;
  const bearTurtleSoup = last.high > hi20 && last.close < hi20;

  // 2022 Mentorship Model: Sweep + Displacement + FVG
  const recentDispUp = candles.slice(-4).some((c) => c.close - c.open >= atr * 0.7);
  const recentDispDn = candles.slice(-4).some((c) => c.open - c.close >= atr * 0.7);
  const bull2022 = (recentSweepLow || bullTurtleSoup) && recentDispUp && Boolean(bullFvg);
  const bear2022 = (recentSweepHigh || bearTurtleSoup) && recentDispDn && Boolean(bearFvg);

  const evidence: EngineEvidenceItem[] = [];
  const conflicts: string[] = [];
  const missingConditions: string[] = [];
  const activeModels: string[] = [];
  let bullPts = 0;
  let bearPts = 0;

  if (bull2022) { bullPts += 28; activeModels.push('ICT_2022_BULL'); evidence.push({ tag: 'ICT_2022_BULL', label: 'ICT 2022 Model (Sweep + Displacement + FVG)', direction: 'BULLISH', weight: 28, source: 'ICT', confirmed: true }); }
  if (bear2022) { bearPts += 28; activeModels.push('ICT_2022_BEAR'); evidence.push({ tag: 'ICT_2022_BEAR', label: 'ICT 2022 Model (Sweep + Displacement + FVG)', direction: 'BEARISH', weight: 28, source: 'ICT', confirmed: true }); }
  if (bullUnicorn) { bullPts += 22; activeModels.push('UNICORN_BULL'); evidence.push({ tag: 'ICT_UNICORN_BULL', label: 'ICT Unicorn (Bullish Breaker + FVG)', direction: 'BULLISH', weight: 22, source: 'ICT', confirmed: true }); }
  if (bearUnicorn) { bearPts += 22; activeModels.push('UNICORN_BEAR'); evidence.push({ tag: 'ICT_UNICORN_BEAR', label: 'ICT Unicorn (Bearish Breaker + FVG)', direction: 'BEARISH', weight: 22, source: 'ICT', confirmed: true }); }
  if (bullTurtleSoup) { bullPts += 20; activeModels.push('TURTLE_SOUP_BULL'); evidence.push({ tag: 'LIQ_SWEEP_SSL', label: 'Turtle Soup Long (20-bar Low Sweep)', direction: 'BULLISH', weight: 20, source: 'ICT', confirmed: true }); }
  if (bearTurtleSoup) { bearPts += 20; activeModels.push('TURTLE_SOUP_BEAR'); evidence.push({ tag: 'LIQ_SWEEP_BSL', label: 'Turtle Soup Short (20-bar High Sweep)', direction: 'BEARISH', weight: 20, source: 'ICT', confirmed: true }); }

  if (smtStatus === 'BULLISH_SMT') { bullPts += 16; evidence.push({ tag: 'ICT_SMT_BULL', label: smtNote, direction: 'BULLISH', weight: 16, source: 'ICT', confirmed: true }); }
  if (smtStatus === 'BEARISH_SMT') { bearPts += 16; evidence.push({ tag: 'ICT_SMT_BEAR', label: smtNote, direction: 'BEARISH', weight: 16, source: 'ICT', confirmed: true }); }

  if (activeSilverBullet) {
    if (bullPts > bearPts) bullPts += 12;
    else if (bearPts > bullPts) bearPts += 12;
    evidence.push({ tag: 'ICT_SILVER_BULLET', label: `Silver Bullet Window Active (${activeSilverBullet})`, direction: bullPts > bearPts ? 'BULLISH' : bearPts > bullPts ? 'BEARISH' : 'NEUTRAL', weight: 12, source: 'ICT', confirmed: true });
  }
  if (opens.midnightOpen !== null) {
    if (price < opens.midnightOpen && po3Phase !== 'DISTRIBUTION_BEAR') {
      bullPts += 8;
      evidence.push({ tag: 'ICT_PO3_DISCOUNT', label: `Below NY Midnight Open (${opens.midnightOpen}) — PO3 Buy Discount`, direction: 'BULLISH', weight: 8, source: 'ICT', confirmed: true });
    } else if (price > opens.midnightOpen && po3Phase !== 'DISTRIBUTION_BULL') {
      bearPts += 8;
      evidence.push({ tag: 'ICT_PO3_PREMIUM', label: `Above NY Midnight Open (${opens.midnightOpen}) — PO3 Sell Premium`, direction: 'BEARISH', weight: 8, source: 'ICT', confirmed: true });
    }
  }
  if (inKillzone) {
    evidence.push({ tag: 'ICT_KILLZONE', label: `NY DST Killzone Active (${ny.hour}:${String(ny.minute).padStart(2, '0')} NY)`, direction: 'NEUTRAL', weight: 5, source: 'ICT', confirmed: true });
  }

  const isBullCandle = last.close > last.open;
  const isBearCandle = last.close < last.open;
  const edge = Math.abs(bullPts - bearPts);
  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = bullPts > bearPts + 6 ? 'BULLISH' : bearPts > bullPts + 6 ? 'BEARISH' : 'NEUTRAL';

  if (bullPts >= 36 && bearPts >= 36 && edge < 12) {
    conflicts.push(`Conflicting ICT models active (Bull=${bullPts}, Bear=${bearPts}).`);
  } else if (bullPts >= 36 && bullPts >= bearPts + 14 && isBullCandle) {
    direction = 'BUY';
    bias = 'BULLISH';
  } else if (bearPts >= 36 && bearPts >= bullPts + 14 && isBearCandle) {
    direction = 'SELL';
    bias = 'BEARISH';
  } else {
    if (activeModels.length === 0) missingConditions.push('No active ICT 2022 / Unicorn / Turtle Soup model triggered yet.');
    if (!isBullCandle && bullPts > bearPts) missingConditions.push('Awaiting bullish closed displacement candle.');
    if (!isBearCandle && bearPts > bullPts) missingConditions.push('Awaiting bearish closed displacement candle.');
  }

  const levels =
    direction === 'BUY' || direction === 'SELL'
      ? buildValidatedTradeLevels({
          direction,
          entry: price,
          slAnchor:
            direction === 'BUY'
              ? Math.min(last.low, bullFvg?.low ?? last.low, l1?.price ?? last.low) - atr * 0.2
              : Math.max(last.high, bearFvg?.high ?? last.high, h1?.price ?? last.high) + atr * 0.2,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
          tp1Target: direction === 'BUY' ? opens.asiaHigh ?? ipdaRanges.lookback20.high : opens.asiaLow ?? ipdaRanges.lookback20.low,
          tp2Target: direction === 'BUY' ? opens.pdh ?? ipdaRanges.lookback40.high : opens.pdl ?? ipdaRanges.lookback40.low,
          tp3Target: direction === 'BUY' ? opens.pwh ?? ipdaRanges.lookback60.high : opens.pwl ?? ipdaRanges.lookback60.low,
        })
      : null;

  const quality = Math.round(clamp(Math.max(bullPts, bearPts) * 0.85 + edge * 0.2, 0, 96));
  const setupState = direction !== 'WAIT' ? 'CONFIRMED' : activeModels.length > 0 || Math.max(bullPts, bearPts) >= 24 ? 'DEVELOPING' : 'DETECTED';

  return {
    engineId: 'ICT',
    engineName: 'ICT Intelligence Engine',
    enabled: ctx.config.enabledEngines.ICT,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState,
    bias,
    confidenceScore: quality,
    isConfirmedOnClosedBar: direction === 'BUY' || direction === 'SELL',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation:
      direction === 'BUY' && levels
        ? `Closed ${ctx.timeframe} bar below ${levels.stopLoss} invalidates ICT bullish delivery.`
        : direction === 'SELL' && levels
        ? `Closed ${ctx.timeframe} bar above ${levels.stopLoss} invalidates ICT bearish delivery.`
        : 'Awaiting liquidity sweep + displacement + FVG/Unicorn confirmation.',
    evidence,
    conflicts,
    missingConditions,
    dataQuality: {
      status: 'VERIFIED',
      candlesUsed: candles.length,
      dataType: 'REAL_OHLC',
      note: `DST-aware America/New_York clock (${ny.dateKey} ${ny.hour}:${String(ny.minute).padStart(2, '0')} NY). SMT=${smtStatus}.`,
    },
    simpleExplanation:
      direction !== 'WAIT'
        ? `ICT ${direction} (${quality}/100): ${activeModels.join(', ') || bias}${activeSilverBullet ? ` · Silver Bullet ${activeSilverBullet}` : ''}.`
        : `ICT ${setupState} (${bias}): PO3=${po3Phase}${inKillzone ? ', Killzone ACTIVE' : ''}. ${missingConditions[0] || ''}`,
    romanUrduExplanation:
      direction !== 'WAIT'
        ? `ICT ne ${direction} signal diya (${quality}/100). Models: ${activeModels.join(', ') || 'ICT Structure'}.`
        : `ICT abhi WAIT hai (${po3Phase}). Missing: ${missingConditions[0] || 'confirmed sweep + displacement + FVG'}.`,
    metrics: {
      nyTime: `${ny.dateKey} ${String(ny.hour).padStart(2, '0')}:${String(ny.minute).padStart(2, '0')} America/New_York`,
      inKillzone,
      activeSilverBullet,
      isMacroWindow,
      po3Phase,
      activeModels,
      smtStatus,
      smtNote,
      ipdaRanges,
      opens,
      bullScore: bullPts,
      bearScore: bearPts,
    },
  };
}
