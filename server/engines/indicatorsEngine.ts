import {
  buildValidatedTradeLevels,
  calcAtrLast,
  calcEmaSeries,
  calcSmaSeries,
  calcStdDevSeries,
  clamp,
  percentileRank,
  roundPx,
} from './mathUtils.ts';
import type {
  EngineAnalysisReport,
  EngineEvidenceItem,
  SharedEngineContext,
} from './types.ts';

const DEFAULT_FULL_EMA_PERIODS = [5, 8, 9, 13, 16, 20, 21, 34, 50, 55, 100, 200, 250, 500, 1000];

/**
 * Full EMA Intelligence Engine (5, 8, 9, 13, 16, 20, 21, 34, 50, 55, 100, 200, 250, 500, 1000)
 * Evaluates crossovers, pullback/retest/reclaim/rejection, ribbon stack, slope, compression & breakout.
 */
export function evaluateFullEmaEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 25) {
    return {
      engineId: 'EMA',
      engineName: 'EMA Ribbon & Trend Engine',
      enabled: ctx.config.enabledEngines.EMA,
      symbol: ctx.symbol,
      timeframe: ctx.timeframe,
      direction: 'WAIT',
      setupState: 'DETECTED',
      bias: 'NEUTRAL',
      confidenceScore: 0,
      isConfirmedOnClosedBar: false,
      provisional: false,
      levels: null,
      invalidation: 'Need >= 25 closed candles for EMA evaluation.',
      evidence: [],
      conflicts: [],
      missingConditions: ['Insufficient candle history (<25 bars).'],
      dataQuality: { status: 'UNAVAILABLE', candlesUsed: candles.length, dataType: 'UNAVAILABLE', note: 'Insufficient candles.' },
      simpleExplanation: 'Insufficient candles for full EMA ribbon analysis.',
      romanUrduExplanation: 'EMA analysis ke liye kam az kam 25 closed candles chahiye.',
      metrics: {},
    };
  }

  const dec = ctx.decimals;
  const closes = candles.map((c) => c.close);
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);

  const periods = Array.from(new Set([...DEFAULT_FULL_EMA_PERIODS, ...(ctx.config.emaPeriods || [])])).sort((a, b) => a - b);
  const values: Array<{
    period: number;
    value: number | null;
    slope: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
    relation: 'ABOVE' | 'BELOW' | 'AT' | 'UNAVAILABLE';
    event: 'RECLAIM_BULL' | 'RECLAIM_BEAR' | 'PULLBACK_BOUNCE' | 'REJECTION_BEAR' | 'NONE';
  }> = [];
  const seriesMap = new Map<number, Array<number | null>>();

  for (const p of periods) {
    const s = calcEmaSeries(closes, p);
    seriesMap.set(p, s);
    const vNow = s[s.length - 1];
    const vPrev = s.length >= 4 ? s[s.length - 4] : s[s.length - 2];
    if (vNow === null) {
      values.push({ period: p, value: null, slope: 'UNAVAILABLE', relation: 'UNAVAILABLE', event: 'NONE' });
      continue;
    }
    const slopeDiff = vPrev !== null ? vNow - vPrev : 0;
    const slope = slopeDiff > atr * 0.04 ? 'RISING' : slopeDiff < -atr * 0.04 ? 'FALLING' : 'FLAT';
    const relation = Math.abs(price - vNow) <= atr * 0.12 ? 'AT' : price > vNow ? 'ABOVE' : 'BELOW';
    let event: 'RECLAIM_BULL' | 'RECLAIM_BEAR' | 'PULLBACK_BOUNCE' | 'REJECTION_BEAR' | 'NONE' = 'NONE';
    if (prev.close <= vNow && last.close > vNow) event = 'RECLAIM_BULL';
    else if (prev.close >= vNow && last.close < vNow) event = 'RECLAIM_BEAR';
    else if (last.low <= vNow + atr * 0.15 && last.close > vNow && last.close > last.open) event = 'PULLBACK_BOUNCE';
    else if (last.high >= vNow - atr * 0.15 && last.close < vNow && last.close < last.open) event = 'REJECTION_BEAR';

    values.push({ period: p, value: roundPx(vNow, dec), slope, relation, event });
  }

  const active = values.filter((v) => v.value !== null);
  let bullPairs = 0;
  let bearPairs = 0;
  for (let i = 0; i < active.length - 1; i++) {
    if ((active[i].value as number) > (active[i + 1].value as number)) bullPairs++;
    else if ((active[i].value as number) < (active[i + 1].value as number)) bearPairs++;
  }
  const totalPairs = Math.max(1, active.length - 1);
  const bullRatio = bullPairs / totalPairs;
  const bearRatio = bearPairs / totalPairs;

  // Compression check across 8/20/50
  const e8 = values.find((v) => v.period === 8)?.value ?? null;
  const e20 = values.find((v) => v.period === 20)?.value ?? null;
  const e50 = values.find((v) => v.period === 50)?.value ?? null;
  const e200 = values.find((v) => v.period === 200)?.value ?? null;
  const trio = [e8, e20, e50].filter((x): x is number => x !== null);
  const compressionPct = trio.length === 3 && e20 ? Number((((Math.max(...trio) - Math.min(...trio)) / e20) * 100).toFixed(3)) : null;
  const isCompressed = compressionPct !== null && compressionPct <= 0.35;

  const crossovers: string[] = [];
  for (const [f, s] of [[5, 13], [8, 21], [9, 21], [20, 50], [50, 200]]) {
    const sf = seriesMap.get(f);
    const ss = seriesMap.get(s);
    if (!sf || !ss) continue;
    const f1 = sf[sf.length - 1], f0 = sf[sf.length - 2];
    const s1 = ss[ss.length - 1], s0 = ss[ss.length - 2];
    if (f1 === null || f0 === null || s1 === null || s0 === null) continue;
    if (f0 <= s0 && f1 > s1) crossovers.push(`BULL_CROSS_${f}_${s}`);
    else if (f0 >= s0 && f1 < s1) crossovers.push(`BEAR_CROSS_${f}_${s}`);
  }

  const evidence: EngineEvidenceItem[] = [];
  const conflicts: string[] = [];
  const missingConditions: string[] = [];
  let bullPts = 0;
  let bearPts = 0;

  if (bullRatio >= 0.72) {
    bullPts += 28;
    evidence.push({ tag: 'EMA_STACK_BULL', label: `Bullish EMA Ribbon (${bullPairs}/${totalPairs} pairs stacked)`, direction: 'BULLISH', weight: 28, source: 'EMA', confirmed: true });
  } else if (bearRatio >= 0.72) {
    bearPts += 28;
    evidence.push({ tag: 'EMA_STACK_BEAR', label: `Bearish EMA Ribbon (${bearPairs}/${totalPairs} pairs stacked)`, direction: 'BEARISH', weight: 28, source: 'EMA', confirmed: true });
  }

  if (e200 !== null) {
    if (price > e200) { bullPts += 12; evidence.push({ tag: 'EMA200_ABOVE', label: `Price above 200 EMA (${e200})`, direction: 'BULLISH', weight: 12, source: 'EMA', confirmed: true }); }
    else { bearPts += 12; evidence.push({ tag: 'EMA200_BELOW', label: `Price below 200 EMA (${e200})`, direction: 'BEARISH', weight: 12, source: 'EMA', confirmed: true }); }
  }

  const bullCross = crossovers.some((c) => c.startsWith('BULL'));
  const bearCross = crossovers.some((c) => c.startsWith('BEAR'));
  if (bullCross) { bullPts += 18; evidence.push({ tag: 'EMA_CROSS_BULL', label: crossovers.filter((c) => c.startsWith('BULL')).join(', '), direction: 'BULLISH', weight: 18, source: 'EMA', confirmed: true }); }
  if (bearCross) { bearPts += 18; evidence.push({ tag: 'EMA_CROSS_BEAR', label: crossovers.filter((c) => c.startsWith('BEAR')).join(', '), direction: 'BEARISH', weight: 18, source: 'EMA', confirmed: true }); }

  const key20 = values.find((v) => v.period === 20);
  if (key20?.event === 'PULLBACK_BOUNCE' || key20?.event === 'RECLAIM_BULL') {
    bullPts += 18;
    evidence.push({ tag: 'EMA_REACTION_BULL', label: `EMA 20 ${key20.event} @ ${key20.value}`, direction: 'BULLISH', weight: 18, source: 'EMA', confirmed: true });
  } else if (key20?.event === 'REJECTION_BEAR' || key20?.event === 'RECLAIM_BEAR') {
    bearPts += 18;
    evidence.push({ tag: 'EMA_REACTION_BEAR', label: `EMA 20 ${key20.event} @ ${key20.value}`, direction: 'BEARISH', weight: 18, source: 'EMA', confirmed: true });
  }

  const isBullCandle = last.close > last.open;
  const isBearCandle = last.close < last.open;
  const edge = Math.abs(bullPts - bearPts);
  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = bullPts > bearPts + 8 ? 'BULLISH' : bearPts > bullPts + 8 ? 'BEARISH' : 'NEUTRAL';

  if (isCompressed && !bullCross && !bearCross) {
    missingConditions.push(`EMA ribbon compressed (${compressionPct}% spread) — wait for breakout expansion.`);
  } else if (bullPts >= 40 && bullPts >= bearPts + 16 && isBullCandle) {
    direction = 'BUY';
    bias = 'BULLISH';
  } else if (bearPts >= 40 && bearPts >= bullPts + 16 && isBearCandle) {
    direction = 'SELL';
    bias = 'BEARISH';
  } else {
    missingConditions.push('Awaiting clean EMA ribbon pullback/reclaim or crossover with closed candle confirmation.');
  }

  const levels =
    direction === 'BUY' || direction === 'SELL'
      ? buildValidatedTradeLevels({
          direction,
          entry: price,
          slAnchor:
            direction === 'BUY'
              ? Math.min(last.low, e20 ?? last.low, e50 ?? last.low) - atr * 0.25
              : Math.max(last.high, e20 ?? last.high, e50 ?? last.high) + atr * 0.25,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
        })
      : null;

  const quality = Math.round(clamp(Math.max(bullPts, bearPts) * 0.9 + edge * 0.2, 0, 95));

  return {
    engineId: 'EMA',
    engineName: 'EMA Ribbon & Trend Engine',
    enabled: ctx.config.enabledEngines.EMA,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: direction !== 'WAIT' ? 'CONFIRMED' : Math.max(bullPts, bearPts) >= 25 ? 'DEVELOPING' : 'DETECTED',
    bias,
    confidenceScore: quality,
    isConfirmedOnClosedBar: direction !== 'WAIT',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation:
      direction === 'BUY' && levels
        ? `Close below ${levels.stopLoss} breaks EMA bullish alignment.`
        : direction === 'SELL' && levels
        ? `Close above ${levels.stopLoss} breaks EMA bearish alignment.`
        : 'Awaiting EMA stack + pullback/crossover confirmation.',
    evidence,
    conflicts,
    missingConditions,
    dataQuality: {
      status: 'VERIFIED',
      candlesUsed: candles.length,
      dataType: 'REAL_OHLC',
      note: `${active.length}/${periods.length} EMA periods computed (${periods.filter((p) => values.find((v) => v.period === p)?.value !== null).join(', ')}).`,
    },
    simpleExplanation:
      direction !== 'WAIT'
        ? `EMA ${direction} (${quality}/100): ${evidence.slice(0, 3).map((e) => e.label).join(' | ')}.`
        : `EMA ${bias} (Stack ${bullPairs}B/${bearPairs}S, compression=${compressionPct ?? 'N/A'}%). ${missingConditions[0] || ''}`,
    romanUrduExplanation:
      direction !== 'WAIT'
        ? `EMA Ribbon ${direction} confirm (${quality}/100) — trend aur pullback aligned hain.`
        : `EMA abhi WAIT hai (${bias}). ${missingConditions[0] || ''}`,
    metrics: {
      activeCount: active.length,
      totalRequested: periods.length,
      bullPairs,
      bearPairs,
      compressionPct,
      isCompressed,
      crossovers,
      values,
    },
  };
}

/**
 * VWAP, Anchored VWAP & Volume Profile Intelligence Engine
 * Clearly labels real exchange volume vs broker tick-volume proxy!
 */
export function evaluateVwapAndVolumeProfileEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 20) {
    return {
      engineId: 'VWAP_VP',
      engineName: 'VWAP & Volume Profile Engine',
      enabled: ctx.config.enabledEngines.VWAP_VP,
      symbol: ctx.symbol,
      timeframe: ctx.timeframe,
      direction: 'WAIT',
      setupState: 'DETECTED',
      bias: 'NEUTRAL',
      confidenceScore: 0,
      isConfirmedOnClosedBar: false,
      provisional: false,
      levels: null,
      invalidation: 'Need >= 20 candles for VWAP/Volume Profile.',
      evidence: [],
      conflicts: [],
      missingConditions: ['Insufficient candles (<20).'],
      dataQuality: { status: 'UNAVAILABLE', candlesUsed: candles.length, dataType: 'UNAVAILABLE', note: 'Insufficient candles.' },
      simpleExplanation: 'Insufficient candles for VWAP and Volume Profile.',
      romanUrduExplanation: 'VWAP aur Volume Profile ke liye kam az kam 20 candles zaroori hain.',
      metrics: {},
    };
  }

  const dec = ctx.decimals;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);
  const isTickProxy = ctx.volumeType === 'TICK_VOLUME' || ctx.volumeType === 'UNAVAILABLE';

  const calcVwap = (slice: typeof candles) => {
    let pv = 0;
    let vSum = 0;
    for (const c of slice) {
      const tp = (c.high + c.low + c.close) / 3;
      const w = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
      pv += tp * w;
      vSum += w;
    }
    const vwap = vSum > 0 ? pv / vSum : price;
    let sq = 0;
    for (const c of slice) {
      const tp = (c.high + c.low + c.close) / 3;
      const w = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
      sq += w * Math.pow(tp - vwap, 2);
    }
    const sd = Math.sqrt(Math.max(0, sq / Math.max(1, vSum)));
    return {
      vwap: roundPx(vwap, dec),
      sd: roundPx(sd, dec),
      p1: roundPx(vwap + sd, dec),
      m1: roundPx(vwap - sd, dec),
      p2: roundPx(vwap + sd * 2, dec),
      m2: roundPx(vwap - sd * 2, dec),
      p3: roundPx(vwap + sd * 3, dec),
      m3: roundPx(vwap - sd * 3, dec),
      zScore: sd > 0 ? Number(((price - vwap) / sd).toFixed(2)) : 0,
    };
  };

  const sessionVwap = calcVwap(candles.slice(-24));
  const dailyVwap = calcVwap(candles.slice(-Math.min(48, candles.length)));
  const weeklyVwap = calcVwap(candles.slice(-Math.min(120, candles.length)));

  // Auto-Anchored VWAP from recent major swing low/high
  const look60 = candles.slice(-Math.min(60, candles.length));
  let hiIdx = 0;
  let loIdx = 0;
  for (let i = 1; i < look60.length; i++) {
    if (look60[i].high > look60[hiIdx].high) hiIdx = i;
    if (look60[i].low < look60[loIdx].low) loIdx = i;
  }
  const anchoredFromHigh = calcVwap(look60.slice(hiIdx));
  const anchoredFromLow = calcVwap(look60.slice(loIdx));

  // Volume Profile (32 bins, 70% Value Area -> POC, VAH, VAL, HVN, LVN)
  const vpSlice = candles.slice(-Math.min(80, candles.length));
  const minP = Math.min(...vpSlice.map((c) => c.low));
  const maxP = Math.max(...vpSlice.map((c) => c.high));
  const binCount = 32;
  const binSize = Math.max((maxP - minP) / binCount, 1e-9);
  const bins = new Array<number>(binCount).fill(0);
  for (const c of vpSlice) {
    const w = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
    const loB = clamp(Math.floor((c.low - minP) / binSize), 0, binCount - 1);
    const hiB = clamp(Math.floor((c.high - minP) / binSize), 0, binCount - 1);
    const share = w / Math.max(1, hiB - loB + 1);
    for (let b = loB; b <= hiB; b++) bins[b] += share;
  }
  const totalVol = bins.reduce((a, b) => a + b, 0) || 1;
  let pocIdx = 0;
  for (let i = 1; i < bins.length; i++) if (bins[i] > bins[pocIdx]) pocIdx = i;

  // Expand 70% Value Area around POC
  let vaVol = bins[pocIdx];
  let vaLo = pocIdx;
  let vaHi = pocIdx;
  while (vaVol < totalVol * 0.7 && (vaLo > 0 || vaHi < binCount - 1)) {
    const nextLo = vaLo > 0 ? bins[vaLo - 1] : -1;
    const nextHi = vaHi < binCount - 1 ? bins[vaHi + 1] : -1;
    if (nextHi >= nextLo) {
      vaHi++;
      vaVol += bins[vaHi];
    } else {
      vaLo--;
      vaVol += bins[vaLo];
    }
  }
  const poc = roundPx(minP + (pocIdx + 0.5) * binSize, dec);
  const vah = roundPx(minP + (vaHi + 1) * binSize, dec);
  const val = roundPx(minP + vaLo * binSize, dec);
  const avgBin = totalVol / binCount;
  const hvnLevels = bins
    .map((v, i) => ({ v, p: roundPx(minP + (i + 0.5) * binSize, dec) }))
    .filter((b) => b.v >= avgBin * 1.5)
    .sort((a, b) => b.v - a.v)
    .slice(0, 3)
    .map((b) => b.p);
  const lvnLevels = bins
    .map((v, i) => ({ v, p: roundPx(minP + (i + 0.5) * binSize, dec) }))
    .filter((b) => b.v > 0 && b.v <= avgBin * 0.45)
    .slice(0, 3)
    .map((b) => b.p);

  const evidence: EngineEvidenceItem[] = [];
  const missingConditions: string[] = [];
  let bullPts = 0;
  let bearPts = 0;

  // VWAP Reclaim / Rejection
  if (prev.close <= dailyVwap.vwap && last.close > dailyVwap.vwap) {
    bullPts += 24;
    evidence.push({ tag: 'VWAP_RECLAIM_BULL', label: `Reclaimed Daily VWAP (${dailyVwap.vwap})`, direction: 'BULLISH', weight: 24, source: 'VWAP_VP', confirmed: true });
  } else if (prev.close >= dailyVwap.vwap && last.close < dailyVwap.vwap) {
    bearPts += 24;
    evidence.push({ tag: 'VWAP_RECLAIM_BEAR', label: `Rejected below Daily VWAP (${dailyVwap.vwap})`, direction: 'BEARISH', weight: 24, source: 'VWAP_VP', confirmed: true });
  } else if (dailyVwap.zScore <= -1.4 && last.close > last.open) {
    bullPts += 20;
    evidence.push({ tag: 'VWAP_BAND_BULL', label: `Oversold VWAP band bounce (z=${dailyVwap.zScore})`, direction: 'BULLISH', weight: 20, source: 'VWAP_VP', confirmed: true });
  } else if (dailyVwap.zScore >= 1.4 && last.close < last.open) {
    bearPts += 20;
    evidence.push({ tag: 'VWAP_BAND_BEAR', label: `Overbought VWAP band rejection (z=${dailyVwap.zScore})`, direction: 'BEARISH', weight: 20, source: 'VWAP_VP', confirmed: true });
  }

  // Value Area strategies (VAL bounce / VAH reject / Break above VAH)
  if (last.low <= val + atr * 0.2 && last.close > val && last.close > last.open) {
    bullPts += 18;
    evidence.push({ tag: 'VP_VAL_BOUNCE', label: `VAL (${val}) absorption bounce`, direction: 'BULLISH', weight: 18, source: 'VWAP_VP', confirmed: true });
  } else if (last.high >= vah - atr * 0.2 && last.close < vah && last.close < last.open) {
    bearPts += 18;
    evidence.push({ tag: 'VP_VAH_REJECT', label: `VAH (${vah}) rejection`, direction: 'BEARISH', weight: 18, source: 'VWAP_VP', confirmed: true });
  } else if (price > poc) {
    bullPts += 8;
    evidence.push({ tag: 'VP_ABOVE_POC', label: `Trading above POC (${poc})`, direction: 'BULLISH', weight: 8, source: 'VWAP_VP', confirmed: true });
  } else if (price < poc) {
    bearPts += 8;
    evidence.push({ tag: 'VP_BELOW_POC', label: `Trading below POC (${poc})`, direction: 'BEARISH', weight: 8, source: 'VWAP_VP', confirmed: true });
  }

  const isBullCandle = last.close > last.open;
  const isBearCandle = last.close < last.open;
  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = bullPts > bearPts + 6 ? 'BULLISH' : bearPts > bullPts + 6 ? 'BEARISH' : 'NEUTRAL';

  if (bullPts >= 28 && bullPts >= bearPts + 12 && isBullCandle) {
    direction = 'BUY';
    bias = 'BULLISH';
  } else if (bearPts >= 28 && bearPts >= bullPts + 12 && isBearCandle) {
    direction = 'SELL';
    bias = 'BEARISH';
  } else {
    missingConditions.push('Price inside Value Area / near VWAP equilibrium without edge trigger.');
  }

  const levels =
    direction === 'BUY' || direction === 'SELL'
      ? buildValidatedTradeLevels({
          direction,
          entry: price,
          slAnchor: direction === 'BUY' ? Math.min(last.low, val, dailyVwap.m1) - atr * 0.2 : Math.max(last.high, vah, dailyVwap.p1) + atr * 0.2,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
          tp1Target: direction === 'BUY' ? Math.max(poc, price + atr) : Math.min(poc, price - atr),
          tp2Target: direction === 'BUY' ? vah : val,
        })
      : null;

  const quality = Math.round(clamp(Math.max(bullPts, bearPts) * 1.15, 0, 92));

  return {
    engineId: 'VWAP_VP',
    engineName: 'VWAP & Volume Profile Engine',
    enabled: ctx.config.enabledEngines.VWAP_VP,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: direction !== 'WAIT' ? 'CONFIRMED' : Math.max(bullPts, bearPts) >= 18 ? 'DEVELOPING' : 'DETECTED',
    bias,
    confidenceScore: quality,
    isConfirmedOnClosedBar: direction !== 'WAIT',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation:
      direction === 'BUY' && levels
        ? `Close below ${levels.stopLoss} loses VWAP/VAL value support.`
        : direction === 'SELL' && levels
        ? `Close above ${levels.stopLoss} reclaims VWAP/VAH value.`
        : 'Awaiting VWAP band reclaim or VAH/VAL rejection.',
    evidence,
    conflicts: [],
    missingConditions,
    dataQuality: {
      status: 'VERIFIED',
      candlesUsed: candles.length,
      dataType: isTickProxy ? 'BROKER_TICK_PROXY' : 'REAL_EXCHANGE',
      note: isTickProxy
        ? 'OTC FX/Metal volume is broker TICK VOLUME proxy — NOT centralized institutional notional volume.'
        : 'Exchange-reported volume profile & anchored VWAP.',
    },
    simpleExplanation: `VWAP=${dailyVwap.vwap} (z=${dailyVwap.zScore}) | POC=${poc}, VAL=${val}, VAH=${vah}${isTickProxy ? ' [Tick-Vol Proxy]' : ''}. Decision: ${direction}.`,
    romanUrduExplanation: `VWAP ${dailyVwap.vwap} aur POC ${poc} ke hisab se decision ${direction} hai${isTickProxy ? ' (Tick-volume proxy)' : ''}.`,
    metrics: {
      volumeType: ctx.volumeType,
      isTickProxy,
      sessionVwap,
      dailyVwap,
      weeklyVwap,
      anchoredFromHigh,
      anchoredFromLow,
      volumeProfile: { poc, vah, val, hvnLevels, lvnLevels, valueAreaPct: 70 },
    },
  };
}

/**
 * Bollinger Bands (20,2 / 20,2.5 / 50,2 / 20,1), ATR (7/10/14/20/50 RMA/SMA/EMA),
 * Keltner Squeeze & Volatility Regime Intelligence Engine.
 */
export function evaluateBollingerAtrEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 30) {
    return {
      engineId: 'BOLLINGER_ATR',
      engineName: 'Bollinger, ATR & Volatility Engine',
      enabled: ctx.config.enabledEngines.BOLLINGER_ATR,
      symbol: ctx.symbol,
      timeframe: ctx.timeframe,
      direction: 'WAIT',
      setupState: 'DETECTED',
      bias: 'NEUTRAL',
      confidenceScore: 0,
      isConfirmedOnClosedBar: false,
      provisional: false,
      levels: null,
      invalidation: 'Need >= 30 candles for BB/ATR volatility regime.',
      evidence: [],
      conflicts: [],
      missingConditions: ['Insufficient candles (<30).'],
      dataQuality: { status: 'UNAVAILABLE', candlesUsed: candles.length, dataType: 'UNAVAILABLE', note: 'Insufficient candles.' },
      simpleExplanation: 'Insufficient candles for Bollinger & ATR analysis.',
      romanUrduExplanation: 'Bollinger aur ATR ke liye kam az kam 30 candles chahiye.',
      metrics: {},
    };
  }

  const dec = ctx.decimals;
  const closes = candles.map((c) => c.close);
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;

  const bbAt = (period: number, mult: number) => {
    const sma = calcSmaSeries(closes, period);
    const sd = calcStdDevSeries(closes, period, true);
    const m = sma[sma.length - 1];
    const s = sd[sd.length - 1];
    if (m === null || s === null) return null;
    const upper = m + mult * s;
    const lower = m - mult * s;
    return {
      upper: roundPx(upper, dec),
      middle: roundPx(m, dec),
      lower: roundPx(lower, dec),
      widthPct: m > 0 ? Number((((upper - lower) / m) * 100).toFixed(3)) : 0,
      percentB: upper > lower ? Number(((price - lower) / (upper - lower)).toFixed(3)) : 0.5,
    };
  };

  const bb20_2 = bbAt(20, 2)!;
  const bb20_25 = bbAt(20, 2.5);
  const bb20_1 = bbAt(20, 1);
  const bb50_2 = bbAt(50, 2);

  // Bandwidth history for percentile rank
  const sma20Series = calcSmaSeries(closes, 20);
  const sd20Series = calcStdDevSeries(closes, 20, true);
  const bwHist: number[] = [];
  for (let i = 19; i < closes.length; i++) {
    if (sma20Series[i] && sd20Series[i] !== null) {
      bwHist.push(((4 * (sd20Series[i] as number)) / (sma20Series[i] as number)) * 100);
    }
  }
  const bwPercentile = percentileRank(bwHist.slice(-60), bb20_2.widthPct);

  // ATR Suite (7, 10, 14, 20, 50) + Keltner Channel Squeeze
  const atr7 = calcAtrLast(candles, 7, 'RMA');
  const atr10 = calcAtrLast(candles, 10, 'RMA');
  const atr14 = calcAtrLast(candles, 14, 'RMA') || Math.max(price * 0.002, ctx.pipSize * 10);
  const atr14Sma = calcAtrLast(candles, 14, 'SMA');
  const atr14Ema = calcAtrLast(candles, 14, 'EMA');
  const atr20 = calcAtrLast(candles, 20, 'RMA');
  const atr50 = calcAtrLast(candles, 50, 'RMA');
  const atrPct = price > 0 ? Number(((atr14 / price) * 100).toFixed(3)) : 0;

  const kcMid = calcEmaSeries(closes, 20)[closes.length - 1] ?? bb20_2.middle;
  const kcUpper = roundPx(kcMid + atr14 * 1.5, dec);
  const kcLower = roundPx(kcMid - atr14 * 1.5, dec);
  const bbKcSqueeze = bb20_2.upper < kcUpper && bb20_2.lower > kcLower;

  // Chandelier Exit (22-bar HH/LL +/- 3 * ATR14)
  const last22 = candles.slice(-22);
  const chandelierLong = roundPx(Math.max(...last22.map((c) => c.high)) - atr14 * 3, dec);
  const chandelierShort = roundPx(Math.min(...last22.map((c) => c.low)) + atr14 * 3, dec);

  const volatilityRegime = bbKcSqueeze || (bwPercentile !== null && bwPercentile <= 20)
    ? 'COMPRESSED_SQUEEZE'
    : bwPercentile !== null && bwPercentile >= 80
    ? 'HIGH_EXPANSION'
    : 'NORMAL';

  const evidence: EngineEvidenceItem[] = [];
  const missingConditions: string[] = [];
  let bullPts = 0;
  let bearPts = 0;

  const isBullCandle = last.close > last.open;
  const isBearCandle = last.close < last.open;

  if (bbKcSqueeze || (bwPercentile !== null && bwPercentile <= 28)) {
    if (last.close > bb20_2.upper && isBullCandle) {
      bullPts += 32;
      evidence.push({ tag: 'VOL_SQUEEZE_BULL', label: `BB/KC Squeeze Bullish Breakout (BW pctl ${bwPercentile}%)`, direction: 'BULLISH', weight: 32, source: 'BOLLINGER_ATR', confirmed: true });
    } else if (last.close < bb20_2.lower && isBearCandle) {
      bearPts += 32;
      evidence.push({ tag: 'VOL_SQUEEZE_BEAR', label: `BB/KC Squeeze Bearish Breakdown (BW pctl ${bwPercentile}%)`, direction: 'BEARISH', weight: 32, source: 'BOLLINGER_ATR', confirmed: true });
    } else {
      missingConditions.push(`Volatility squeeze active (BW percentile ${bwPercentile}%) — awaiting expansion close outside BB.`);
    }
  }

  // Snap-back / Mean Reversion
  if (prev.close < bb20_2.lower && last.close > bb20_2.lower && isBullCandle) {
    bullPts += 26;
    evidence.push({ tag: 'BB_RECLAIM_BULL', label: `Lower BB (${bb20_2.lower}) snap-back reclaim`, direction: 'BULLISH', weight: 26, source: 'BOLLINGER_ATR', confirmed: true });
  } else if (prev.close > bb20_2.upper && last.close < bb20_2.upper && isBearCandle) {
    bearPts += 26;
    evidence.push({ tag: 'BB_RECLAIM_BEAR', label: `Upper BB (${bb20_2.upper}) false-break rejection`, direction: 'BEARISH', weight: 26, source: 'BOLLINGER_ATR', confirmed: true });
  }

  // Band Walk continuation (inner 20,1 band)
  if (bb20_1 && last.close > bb20_1.upper && prev.close > bb20_1.upper && isBullCandle) {
    bullPts += 16;
    evidence.push({ tag: 'BB_WALK_BULL', label: `Bullish Band Walk above inner +1σ (${bb20_1.upper})`, direction: 'BULLISH', weight: 16, source: 'BOLLINGER_ATR', confirmed: true });
  } else if (bb20_1 && last.close < bb20_1.lower && prev.close < bb20_1.lower && isBearCandle) {
    bearPts += 16;
    evidence.push({ tag: 'BB_WALK_BEAR', label: `Bearish Band Walk below inner -1σ (${bb20_1.lower})`, direction: 'BEARISH', weight: 16, source: 'BOLLINGER_ATR', confirmed: true });
  }

  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = bullPts > bearPts + 6 ? 'BULLISH' : bearPts > bullPts + 6 ? 'BEARISH' : 'NEUTRAL';
  if (bullPts >= 26 && bullPts >= bearPts + 12 && isBullCandle) {
    direction = 'BUY';
    bias = 'BULLISH';
  } else if (bearPts >= 26 && bearPts >= bullPts + 12 && isBearCandle) {
    direction = 'SELL';
    bias = 'BEARISH';
  } else if (missingConditions.length === 0) {
    missingConditions.push('No Bollinger Squeeze breakout, band reclaim, or Double-BB band walk triggered.');
  }

  const levels =
    direction === 'BUY' || direction === 'SELL'
      ? buildValidatedTradeLevels({
          direction,
          entry: price,
          slAnchor: direction === 'BUY' ? Math.max(price - atr14 * 2.2, Math.min(last.low - atr14 * 0.3, chandelierLong)) : Math.min(price + atr14 * 2.2, Math.max(last.high + atr14 * 0.3, chandelierShort)),
          atr: atr14,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
        })
      : null;

  const quality = Math.round(clamp(Math.max(bullPts, bearPts) * 1.3, 0, 92));

  return {
    engineId: 'BOLLINGER_ATR',
    engineName: 'Bollinger, ATR & Volatility Engine',
    enabled: ctx.config.enabledEngines.BOLLINGER_ATR,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: direction !== 'WAIT' ? 'CONFIRMED' : bbKcSqueeze ? 'DEVELOPING' : 'DETECTED',
    bias,
    confidenceScore: quality,
    isConfirmedOnClosedBar: direction !== 'WAIT',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation: direction !== 'WAIT' && levels ? `Close beyond Chandelier/ATR stop ${levels.stopLoss}.` : 'Awaiting volatility breakout or band rejection.',
    evidence,
    conflicts: [],
    missingConditions,
    dataQuality: { status: 'VERIFIED', candlesUsed: candles.length, dataType: 'REAL_OHLC', note: `Regime: ${volatilityRegime}, BB/KC Squeeze=${bbKcSqueeze}.` },
    simpleExplanation: `Regime=${volatilityRegime} | BB(20,2) %B=${bb20_2.percentB}, BW=${bb20_2.widthPct}% (pctl ${bwPercentile ?? 'N/A'}%) | ATR14=${roundPx(atr14, dec)} (${atrPct}%). Decision: ${direction}.`,
    romanUrduExplanation: `Volatility regime ${volatilityRegime} hai (BB squeeze=${bbKcSqueeze ? 'YES' : 'NO'}). Decision: ${direction}.`,
    metrics: {
      volatilityRegime,
      bbKcSqueeze,
      bwPercentile,
      bb20_2,
      bb20_25,
      bb20_1,
      bb50_2,
      keltner: { upper: kcUpper, middle: roundPx(kcMid, dec), lower: kcLower },
      atrSuite: {
        atr7: atr7 ? roundPx(atr7, dec) : null,
        atr10: atr10 ? roundPx(atr10, dec) : null,
        atr14Rma: roundPx(atr14, dec),
        atr14Sma: atr14Sma ? roundPx(atr14Sma, dec) : null,
        atr14Ema: atr14Ema ? roundPx(atr14Ema, dec) : null,
        atr20: atr20 ? roundPx(atr20, dec) : null,
        atr50: atr50 ? roundPx(atr50, dec) : null,
        atrPct,
      },
      chandelierExit: { longStop: chandelierLong, shortStop: chandelierShort },
    },
  };
}
