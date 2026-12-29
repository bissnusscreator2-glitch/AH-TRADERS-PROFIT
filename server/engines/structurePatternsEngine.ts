import {
  buildValidatedTradeLevels,
  calcAtrLast,
  calcSmaSeries,
  clamp,
  detectConfirmedSwings,
  roundPx,
} from './mathUtils.ts';
import type {
  EngineAnalysisReport,
  EngineEvidenceItem,
  SharedEngineContext,
} from './types.ts';

function unavailableReport(
  ctx: SharedEngineContext,
  engineId: EngineAnalysisReport['engineId'],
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
    dataQuality: { status: 'UNAVAILABLE', candlesUsed: ctx.closedCandles.length, dataType: 'UNAVAILABLE', note: reason },
    simpleExplanation: reason,
    romanUrduExplanation: `${engineName}: ${reason}`,
    metrics: {},
  };
}

/**
 * Price Action & Supply/Demand Intelligence Engine
 * Covers: Candle anatomy, 1/2/3-candle patterns, S/R flips, breakouts/retests/traps,
 * Supply/Demand zones (RBR, DBD, RBD, DBR), trendlines/channels.
 */
export function evaluatePriceActionEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 25) {
    return unavailableReport(ctx, 'PRICE_ACTION', 'Price Action & Supply/Demand Engine', 'Need >= 25 closed candles.');
  }
  const dec = ctx.decimals;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const p2 = candles[candles.length - 3];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);

  const range0 = Math.max(last.high - last.low, 1e-9);
  const body0 = Math.abs(last.close - last.open);
  const upperWick0 = last.high - Math.max(last.open, last.close);
  const lowerWick0 = Math.min(last.open, last.close) - last.low;
  const isBull0 = last.close > last.open;
  const isBear0 = last.close < last.open;

  // Candlestick Patterns (1, 2, 3-bar)
  const patterns: Array<{ name: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' }> = [];
  if (lowerWick0 >= body0 * 2.0 && upperWick0 <= range0 * 0.25 && body0 / range0 >= 0.08) {
    patterns.push({ name: 'HAMMER_PINBAR', bias: 'BULLISH' });
  }
  if (upperWick0 >= body0 * 2.0 && lowerWick0 <= range0 * 0.25 && body0 / range0 >= 0.08) {
    patterns.push({ name: 'SHOOTING_STAR_PINBAR', bias: 'BEARISH' });
  }
  if (body0 / range0 <= 0.1) patterns.push({ name: 'DOJI', bias: 'NEUTRAL' });
  if (prev.close < prev.open && isBull0 && last.close >= prev.open && last.open <= prev.close) {
    patterns.push({ name: 'BULLISH_ENGULFING', bias: 'BULLISH' });
  }
  if (prev.close > prev.open && isBear0 && last.close <= prev.open && last.open >= prev.close) {
    patterns.push({ name: 'BEARISH_ENGULFING', bias: 'BEARISH' });
  }
  if (p2.close < p2.open && Math.abs(prev.close - prev.open) < Math.abs(p2.close - p2.open) * 0.4 && isBull0 && last.close > (p2.open + p2.close) / 2) {
    patterns.push({ name: 'MORNING_STAR', bias: 'BULLISH' });
  }
  if (p2.close > p2.open && Math.abs(prev.close - prev.open) < Math.abs(p2.close - p2.open) * 0.4 && isBear0 && last.close < (p2.open + p2.close) / 2) {
    patterns.push({ name: 'EVENING_STAR', bias: 'BEARISH' });
  }
  if (last.high <= prev.high && last.low >= prev.low) patterns.push({ name: 'INSIDE_BAR', bias: 'NEUTRAL' });

  // Supply & Demand Zones (RBR / DBR / DBD / RBD)
  const sdZones: Array<{ kind: 'RBR' | 'DBR' | 'DBD' | 'RBD'; side: 'DEMAND' | 'SUPPLY'; low: number; high: number; fresh: boolean }> = [];
  for (let i = Math.max(2, candles.length - 50); i < candles.length - 2; i++) {
    const legIn = candles[i - 1];
    const base = candles[i];
    const legOut = candles[i + 1];
    const baseRange = base.high - base.low;
    const outBody = Math.abs(legOut.close - legOut.open);
    if (baseRange <= atr * 0.9 && outBody >= atr * 0.75) {
      const inUp = legIn.close > legIn.open;
      const outUp = legOut.close > legOut.open;
      const testedLater = candles.slice(i + 2).some((c) => c.low <= base.high && c.high >= base.low);
      const kind = outUp ? (inUp ? 'RBR' : 'DBR') : inUp ? 'RBD' : 'DBD';
      sdZones.push({
        kind,
        side: outUp ? 'DEMAND' : 'SUPPLY',
        low: roundPx(base.low, dec),
        high: roundPx(base.high, dec),
        fresh: !testedLater,
      });
    }
  }

  const swings = detectConfirmedSwings(candles, 3, 3);
  const nearestSup = swings.lows.slice(-6).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0];
  const nearestRes = swings.highs.slice(-6).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0];

  const evidence: EngineEvidenceItem[] = [];
  const missingConditions: string[] = [];
  let bullPts = 0;
  let bearPts = 0;

  for (const pt of patterns) {
    if (pt.bias === 'BULLISH') { bullPts += 20; evidence.push({ tag: `PA_${pt.name}`, label: `Candle Pattern: ${pt.name}`, direction: 'BULLISH', weight: 20, source: 'PRICE_ACTION', confirmed: true }); }
    else if (pt.bias === 'BEARISH') { bearPts += 20; evidence.push({ tag: `PA_${pt.name}`, label: `Candle Pattern: ${pt.name}`, direction: 'BEARISH', weight: 20, source: 'PRICE_ACTION', confirmed: true }); }
  }

  const touchDemand = sdZones.find((z) => z.side === 'DEMAND' && last.low <= z.high + atr * 0.15 && last.close >= z.low);
  const touchSupply = sdZones.find((z) => z.side === 'SUPPLY' && last.high >= z.low - atr * 0.15 && last.close <= z.high);
  if (touchDemand) { bullPts += 20; evidence.push({ tag: 'SD_DEMAND_REACTION', label: `Demand Zone (${touchDemand.kind}: ${touchDemand.low}–${touchDemand.high})`, direction: 'BULLISH', weight: 20, source: 'PRICE_ACTION', confirmed: true }); }
  if (touchSupply) { bearPts += 20; evidence.push({ tag: 'SD_SUPPLY_REACTION', label: `Supply Zone (${touchSupply.kind}: ${touchSupply.low}–${touchSupply.high})`, direction: 'BEARISH', weight: 20, source: 'PRICE_ACTION', confirmed: true }); }

  // S/R Flip & Retest
  if (nearestRes && prev.close <= nearestRes.price && last.close > nearestRes.price && isBull0) {
    bullPts += 18;
    evidence.push({ tag: 'PA_SR_BREAK_BULL', label: `Resistance Breakout above ${roundPx(nearestRes.price, dec)}`, direction: 'BULLISH', weight: 18, source: 'PRICE_ACTION', confirmed: true });
  } else if (nearestSup && prev.close >= nearestSup.price && last.close < nearestSup.price && isBear0) {
    bearPts += 18;
    evidence.push({ tag: 'PA_SR_BREAK_BEAR', label: `Support Breakdown below ${roundPx(nearestSup.price, dec)}`, direction: 'BEARISH', weight: 18, source: 'PRICE_ACTION', confirmed: true });
  }

  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = bullPts > bearPts + 6 ? 'BULLISH' : bearPts > bullPts + 6 ? 'BEARISH' : 'NEUTRAL';
  if (bullPts >= 28 && bullPts >= bearPts + 12 && isBull0) { direction = 'BUY'; bias = 'BULLISH'; }
  else if (bearPts >= 28 && bearPts >= bullPts + 12 && isBear0) { direction = 'SELL'; bias = 'BEARISH'; }
  else missingConditions.push('Awaiting clean S/R flip, Supply/Demand reaction, or candlestick trigger.');

  const levels =
    direction !== 'WAIT'
      ? buildValidatedTradeLevels({
          direction: direction as 'BUY' | 'SELL',
          entry: price,
          slAnchor: direction === 'BUY' ? Math.min(last.low, touchDemand?.low ?? last.low) - atr * 0.25 : Math.max(last.high, touchSupply?.high ?? last.high) + atr * 0.25,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
        })
      : null;

  return {
    engineId: 'PRICE_ACTION',
    engineName: 'Price Action & Supply/Demand Engine',
    enabled: ctx.config.enabledEngines.PRICE_ACTION,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: direction !== 'WAIT' ? 'CONFIRMED' : Math.max(bullPts, bearPts) >= 18 ? 'DEVELOPING' : 'DETECTED',
    bias,
    confidenceScore: Math.round(clamp(Math.max(bullPts, bearPts) * 1.15, 0, 92)),
    isConfirmedOnClosedBar: direction !== 'WAIT',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation: direction !== 'WAIT' && levels ? `Close beyond ${levels.stopLoss} breaks price-action thesis.` : 'Awaiting Supply/Demand or S/R trigger.',
    evidence,
    conflicts: [],
    missingConditions,
    dataQuality: { status: 'VERIFIED', candlesUsed: candles.length, dataType: 'REAL_OHLC', note: `${patterns.length} pattern(s), ${sdZones.length} S/D zone(s).` },
    simpleExplanation: `PA ${direction} | Patterns: ${patterns.map((p) => p.name).join(', ') || 'None'} | S/D zones: ${sdZones.length}.`,
    romanUrduExplanation: `Price Action decision ${direction}. Patterns: ${patterns.map((p) => p.name).join(', ') || 'None'}.`,
    metrics: {
      candleAnatomy: { bodyPct: Number(((body0 / range0) * 100).toFixed(1)), upperWickPct: Number(((upperWick0 / range0) * 100).toFixed(1)), lowerWickPct: Number(((lowerWick0 / range0) * 100).toFixed(1)) },
      patterns,
      supplyDemandZones: sdZones.slice(-8),
    },
  };
}

/**
 * Chart Pattern Intelligence Engine
 * Detects: Double/Triple Top/Bottom, Head & Shoulders / Inverse H&S, Triangles, Wedges, Rectangles, Flags.
 */
export function evaluateChartPatternsEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 35) {
    return unavailableReport(ctx, 'CHART_PATTERNS', 'Chart Pattern Engine', 'Need >= 35 closed candles for classical chart patterns.');
  }
  const dec = ctx.decimals;
  const last = candles[candles.length - 1];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);
  const swings = detectConfirmedSwings(candles, 3, 3);
  const H = swings.highs.slice(-4);
  const L = swings.lows.slice(-4);
  const tol = atr * 0.65;

  const detected: Array<{ pattern: string; bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL'; status: 'CONFIRMED_BREAKOUT' | 'DEVELOPING'; neckline?: number }> = [];

  // Double Top / Double Bottom
  if (H.length >= 2 && Math.abs(H[H.length - 1].price - H[H.length - 2].price) <= tol) {
    const neck = L.length ? L[L.length - 1].price : Math.min(...candles.slice(H[H.length - 2].index, H[H.length - 1].index).map((c) => c.low));
    detected.push({ pattern: 'DOUBLE_TOP', bias: 'BEARISH', status: last.close < neck ? 'CONFIRMED_BREAKOUT' : 'DEVELOPING', neckline: roundPx(neck, dec) });
  }
  if (L.length >= 2 && Math.abs(L[L.length - 1].price - L[L.length - 2].price) <= tol) {
    const neck = H.length ? H[H.length - 1].price : Math.max(...candles.slice(L[L.length - 2].index, L[L.length - 1].index).map((c) => c.high));
    detected.push({ pattern: 'DOUBLE_BOTTOM', bias: 'BULLISH', status: last.close > neck ? 'CONFIRMED_BREAKOUT' : 'DEVELOPING', neckline: roundPx(neck, dec) });
  }

  // Head & Shoulders / Inverse H&S
  if (H.length >= 3) {
    const [ls, hd, rs] = H.slice(-3);
    if (hd.price > ls.price + atr * 0.4 && hd.price > rs.price + atr * 0.4 && Math.abs(ls.price - rs.price) <= atr * 1.1) {
      const neck = L.length >= 2 ? (L[L.length - 1].price + L[L.length - 2].price) / 2 : hd.price - atr * 2.5;
      detected.push({ pattern: 'HEAD_AND_SHOULDERS', bias: 'BEARISH', status: last.close < neck ? 'CONFIRMED_BREAKOUT' : 'DEVELOPING', neckline: roundPx(neck, dec) });
    }
  }
  if (L.length >= 3) {
    const [ls, hd, rs] = L.slice(-3);
    if (hd.price < ls.price - atr * 0.4 && hd.price < rs.price - atr * 0.4 && Math.abs(ls.price - rs.price) <= atr * 1.1) {
      const neck = H.length >= 2 ? (H[H.length - 1].price + H[H.length - 2].price) / 2 : hd.price + atr * 2.5;
      detected.push({ pattern: 'INVERSE_HEAD_AND_SHOULDERS', bias: 'BULLISH', status: last.close > neck ? 'CONFIRMED_BREAKOUT' : 'DEVELOPING', neckline: roundPx(neck, dec) });
    }
  }

  // Triangle / Wedge / Rectangle geometry from last 2 highs and 2 lows
  if (H.length >= 2 && L.length >= 2) {
    const hSlope = (H[H.length - 1].price - H[H.length - 2].price) / Math.max(1, H[H.length - 1].index - H[H.length - 2].index);
    const lSlope = (L[L.length - 1].price - L[L.length - 2].price) / Math.max(1, L[L.length - 1].index - L[L.length - 2].index);
    if (Math.abs(hSlope) <= atr * 0.03 && lSlope > atr * 0.04) detected.push({ pattern: 'ASCENDING_TRIANGLE', bias: 'BULLISH', status: last.close > H[H.length - 1].price ? 'CONFIRMED_BREAKOUT' : 'DEVELOPING' });
    else if (Math.abs(lSlope) <= atr * 0.03 && hSlope < -atr * 0.04) detected.push({ pattern: 'DESCENDING_TRIANGLE', bias: 'BEARISH', status: last.close < L[L.length - 1].price ? 'CONFIRMED_BREAKOUT' : 'DEVELOPING' });
    else if (hSlope < -atr * 0.03 && lSlope > atr * 0.03) detected.push({ pattern: 'SYMMETRICAL_TRIANGLE', bias: 'NEUTRAL', status: 'DEVELOPING' });
    else if (hSlope > atr * 0.02 && lSlope > hSlope * 1.2) detected.push({ pattern: 'RISING_WEDGE', bias: 'BEARISH', status: 'DEVELOPING' });
    else if (hSlope < -atr * 0.02 && lSlope < 0 && Math.abs(hSlope) > Math.abs(lSlope) * 1.2) detected.push({ pattern: 'FALLING_WEDGE', bias: 'BULLISH', status: 'DEVELOPING' });
    else if (Math.abs(hSlope) <= atr * 0.025 && Math.abs(lSlope) <= atr * 0.025) detected.push({ pattern: 'RECTANGLE_RANGE', bias: 'NEUTRAL', status: 'DEVELOPING' });
  }

  const confirmed = detected.find((d) => d.status === 'CONFIRMED_BREAKOUT' && d.bias !== 'NEUTRAL');
  const evidence: EngineEvidenceItem[] = detected.map((d) => ({
    tag: `PATTERN_${d.pattern}`,
    label: `${d.pattern} (${d.status})`,
    direction: d.bias,
    weight: d.status === 'CONFIRMED_BREAKOUT' ? 32 : 12,
    source: 'CHART_PATTERNS',
    confirmed: d.status === 'CONFIRMED_BREAKOUT',
  }));

  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = confirmed ? confirmed.bias : detected[0]?.bias || 'NEUTRAL';
  const missingConditions: string[] = [];
  if (confirmed) {
    direction = confirmed.bias === 'BULLISH' ? 'BUY' : 'SELL';
  } else {
    missingConditions.push(detected.length ? `Pattern(s) developing (${detected.map((d) => d.pattern).join(', ')}) — awaiting neckline breakout.` : 'No classical chart pattern confirmed.');
  }

  const levels =
    direction !== 'WAIT'
      ? buildValidatedTradeLevels({
          direction: direction as 'BUY' | 'SELL',
          entry: price,
          slAnchor: direction === 'BUY' ? (L[L.length - 1]?.price ?? last.low) - atr * 0.25 : (H[H.length - 1]?.price ?? last.high) + atr * 0.25,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
        })
      : null;

  return {
    engineId: 'CHART_PATTERNS',
    engineName: 'Chart Pattern Intelligence Engine',
    enabled: ctx.config.enabledEngines.CHART_PATTERNS,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: confirmed ? 'CONFIRMED' : detected.length > 0 ? 'DEVELOPING' : 'DETECTED',
    bias,
    confidenceScore: confirmed ? 76 : detected.length > 0 ? 45 : 20,
    isConfirmedOnClosedBar: Boolean(confirmed),
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation: confirmed && levels ? `Close back inside neckline invalidates ${confirmed.pattern} (SL ${levels.stopLoss}).` : 'Awaiting neckline breakout close.',
    evidence,
    conflicts: [],
    missingConditions,
    dataQuality: { status: 'VERIFIED', candlesUsed: candles.length, dataType: 'REAL_OHLC', note: `${detected.length} geometric pattern(s) evaluated.` },
    simpleExplanation: detected.length ? `Patterns: ${detected.map((d) => `${d.pattern} [${d.status}]`).join(', ')}. Decision: ${direction}.` : 'No classical chart pattern currently active.',
    romanUrduExplanation: detected.length ? `Chart patterns: ${detected.map((d) => d.pattern).join(', ')}. Decision: ${direction}.` : 'Abhi koi clear chart pattern confirm nahi hai.',
    metrics: { detectedPatterns: detected },
  };
}

/**
 * Harmonic Pattern Engine (XABCD: Gartley, Bat, Butterfly, Crab, Deep Crab, Cypher, Shark, ABCD, 5-0)
 */
export function evaluateHarmonicsEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 35) {
    return unavailableReport(ctx, 'HARMONICS', 'Harmonic XABCD Engine', 'Need >= 35 closed candles for XABCD detection.');
  }
  const dec = ctx.decimals;
  const price = ctx.livePrice > 0 ? ctx.livePrice : candles[candles.length - 1].close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);
  const swings = detectConfirmedSwings(candles, 3, 3);
  const piv = swings.chronological.slice(-5);

  const tol = (ctx.config.harmonicTolerancePct || 6) / 100;
  const near = (val: number, target: number) => Math.abs(val - target) <= tol;
  const inRange = (val: number, lo: number, hi: number) => val >= lo - tol && val <= hi + tol;

  let match: {
    name: string;
    bias: 'BULLISH' | 'BEARISH';
    przLow: number;
    przHigh: number;
    ratios: { ab_xa: number; bc_ab: number; cd_bc: number; xd_xa: number };
  } | null = null;

  if (piv.length === 5) {
    const [X, A, B, C, D] = piv;
    const alt = X.kind !== A.kind && A.kind !== B.kind && B.kind !== C.kind && C.kind !== D.kind;
    if (alt) {
      const xa = Math.abs(A.price - X.price);
      const ab = Math.abs(B.price - A.price);
      const bc = Math.abs(C.price - B.price);
      const cd = Math.abs(D.price - C.price);
      const xd = Math.abs(D.price - X.price);
      if (xa > 0 && ab > 0 && bc > 0) {
        const ab_xa = ab / xa;
        const bc_ab = bc / ab;
        const cd_bc = cd / bc;
        const xd_xa = xd / xa;
        const isBull = X.kind === 'LOW' && D.price < C.price;
        const bias: 'BULLISH' | 'BEARISH' = isBull ? 'BULLISH' : 'BEARISH';
        const ratios = {
          ab_xa: Number(ab_xa.toFixed(3)),
          bc_ab: Number(bc_ab.toFixed(3)),
          cd_bc: Number(cd_bc.toFixed(3)),
          xd_xa: Number(xd_xa.toFixed(3)),
        };

        let name: string | null = null;
        if (near(ab_xa, 0.618) && inRange(bc_ab, 0.382, 0.886) && near(xd_xa, 0.786)) name = 'GARTLEY';
        else if (inRange(ab_xa, 0.382, 0.5) && inRange(bc_ab, 0.382, 0.886) && near(xd_xa, 0.886)) name = 'BAT';
        else if (near(ab_xa, 0.786) && inRange(bc_ab, 0.382, 0.886) && inRange(xd_xa, 1.272, 1.618)) name = 'BUTTERFLY';
        else if (inRange(ab_xa, 0.382, 0.618) && inRange(bc_ab, 0.382, 0.886) && near(xd_xa, 1.618)) name = 'CRAB';
        else if (near(ab_xa, 0.886) && inRange(bc_ab, 0.382, 0.886) && near(xd_xa, 1.618)) name = 'DEEP_CRAB';
        else if (inRange(ab_xa, 0.382, 0.618) && inRange(cd_bc, 1.13, 1.618) && near(xd_xa, 0.786)) name = 'CYPHER';
        else if (inRange(bc_ab, 1.13, 1.618) && inRange(cd_bc, 1.618, 2.24) && inRange(xd_xa, 0.886, 1.13)) name = 'SHARK';
        else if (inRange(bc_ab, 0.382, 0.886) && inRange(cd_bc, 1.13, 2.618)) name = 'ABCD';

        if (name) {
          match = {
            name,
            bias,
            przLow: roundPx(D.price - atr * 0.35, dec),
            przHigh: roundPx(D.price + atr * 0.35, dec),
            ratios,
          };
        }
      }
    }
  }

  const last = candles[candles.length - 1];
  const inPrz = match ? price >= match.przLow - atr * 0.3 && price <= match.przHigh + atr * 0.3 : false;
  const triggerOk = match && inPrz && ((match.bias === 'BULLISH' && last.close > last.open) || (match.bias === 'BEARISH' && last.close < last.open));
  const direction: EngineAnalysisReport['direction'] = triggerOk && match ? (match.bias === 'BULLISH' ? 'BUY' : 'SELL') : 'WAIT';

  const levels =
    direction !== 'WAIT' && match
      ? buildValidatedTradeLevels({
          direction: direction as 'BUY' | 'SELL',
          entry: price,
          slAnchor: direction === 'BUY' ? match.przLow - atr * 0.5 : match.przHigh + atr * 0.5,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
        })
      : null;

  return {
    engineId: 'HARMONICS',
    engineName: 'Harmonic XABCD Engine',
    enabled: ctx.config.enabledEngines.HARMONICS,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: triggerOk ? 'CONFIRMED' : match ? 'DEVELOPING' : 'DETECTED',
    bias: match ? match.bias : 'NEUTRAL',
    confidenceScore: triggerOk ? 75 : match ? 50 : 15,
    isConfirmedOnClosedBar: Boolean(triggerOk),
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation: match ? `Close beyond PRZ boundary (${match.bias === 'BULLISH' ? match.przLow : match.przHigh}).` : 'No valid XABCD ratio template matched.',
    evidence: match ? [{ tag: `HARM_${match.name}_${match.bias}`, label: `${match.bias} ${match.name} PRZ ${match.przLow}–${match.przHigh}`, direction: match.bias, weight: triggerOk ? 28 : 14, source: 'HARMONICS', confirmed: Boolean(triggerOk) }] : [],
    conflicts: [],
    missingConditions: match ? (triggerOk ? [] : ['Harmonic PRZ detected — awaiting reversal candle trigger inside PRZ.']) : ['No alternating 5-pivot XABCD pattern within Fibonacci tolerance.'],
    dataQuality: { status: 'VERIFIED', candlesUsed: candles.length, dataType: 'REAL_OHLC', note: `Tolerance ±${(tol * 100).toFixed(1)}%.` },
    simpleExplanation: match ? `${match.bias} ${match.name} (PRZ ${match.przLow}–${match.przHigh}). Decision: ${direction}.` : 'No valid Harmonic XABCD pattern active.',
    romanUrduExplanation: match ? `Harmonic ${match.name} (${match.bias}) PRZ mein detect hua. Decision: ${direction}.` : 'Abhi koi Harmonic XABCD pattern match nahi hua.',
    metrics: { match, tolerancePct: Number((tol * 100).toFixed(1)) },
  };
}

/**
 * Elliott Wave Intelligence Engine
 * Enforces hard rules:
 *  - Wave 2 never retraces >100% of Wave 1
 *  - Wave 3 is never the shortest of Waves 1, 3, 5
 *  - Wave 4 never overlaps Wave 1 price territory (standard impulse)
 * Provides Primary + Alternative count & invalidation level.
 */
export function evaluateElliottWaveEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 40) {
    return unavailableReport(ctx, 'ELLIOTT_WAVE', 'Elliott Wave Engine', 'Need >= 40 closed candles for wave counting.');
  }
  const dec = ctx.decimals;
  const price = ctx.livePrice > 0 ? ctx.livePrice : candles[candles.length - 1].close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);
  const swings = detectConfirmedSwings(candles, 3, 3);
  const pts = swings.chronological.slice(-6);

  let primaryCount: {
    structure: 'IMPULSE_BULL' | 'IMPULSE_BEAR' | 'DIAGONAL' | 'ABC_ZIGZAG_BULL' | 'ABC_ZIGZAG_BEAR' | 'COMPLEX_UNRESOLVED';
    waveLabel: string;
    hardRulesPassed: boolean;
    ruleViolations: string[];
    invalidationLevel: number | null;
    alternativeCount: string;
  } = {
    structure: 'COMPLEX_UNRESOLVED',
    waveLabel: 'Unresolved / Developing',
    hardRulesPassed: false,
    ruleViolations: ['Insufficient alternating 5-wave pivot sequence.'],
    invalidationLevel: null,
    alternativeCount: 'Corrective consolidation / WXY complex',
  };

  if (pts.length >= 6) {
    const [p0, p1, p2, p3, p4, p5] = pts.slice(-6);
    const bullImpulse = p0.kind === 'LOW' && p1.kind === 'HIGH' && p2.kind === 'LOW' && p3.kind === 'HIGH' && p4.kind === 'LOW' && p5.kind === 'HIGH';
    const bearImpulse = p0.kind === 'HIGH' && p1.kind === 'LOW' && p2.kind === 'HIGH' && p3.kind === 'LOW' && p4.kind === 'HIGH' && p5.kind === 'LOW';

    if (bullImpulse || bearImpulse) {
      const w1 = Math.abs(p1.price - p0.price);
      const w3 = Math.abs(p3.price - p2.price);
      const w5 = Math.abs(p5.price - p4.price);
      const violations: string[] = [];
      if (bullImpulse) {
        if (p2.price <= p0.price) violations.push('Rule 1 violated: Wave 2 retraced >100% of Wave 1.');
        if (w3 < w1 && w3 < w5) violations.push('Rule 2 violated: Wave 3 is shortest of 1-3-5.');
        if (p4.price <= p1.price) violations.push('Rule 3 violated: Wave 4 overlapped Wave 1 territory.');
      } else {
        if (p2.price >= p0.price) violations.push('Rule 1 violated: Wave 2 retraced >100% of Wave 1.');
        if (w3 < w1 && w3 < w5) violations.push('Rule 2 violated: Wave 3 is shortest of 1-3-5.');
        if (p4.price >= p1.price) violations.push('Rule 3 violated: Wave 4 overlapped Wave 1 territory.');
      }
      if (violations.length === 0) {
        primaryCount = {
          structure: bullImpulse ? 'IMPULSE_BULL' : 'IMPULSE_BEAR',
          waveLabel: bullImpulse ? 'Completed/Extending Bullish 1-2-3-4-5 Impulse' : 'Completed/Extending Bearish 1-2-3-4-5 Impulse',
          hardRulesPassed: true,
          ruleViolations: [],
          invalidationLevel: roundPx(p4.price, dec),
          alternativeCount: bullImpulse ? 'Leading/Ending Diagonal or ABC Flat' : 'Bearish Diagonal or ABC Zigzag',
        };
      } else if (violations.length === 1 && violations[0].includes('Rule 3')) {
        primaryCount = {
          structure: 'DIAGONAL',
          waveLabel: 'Diagonal Candidate (Wave 4 overlaps Wave 1)',
          hardRulesPassed: false,
          ruleViolations: violations,
          invalidationLevel: roundPx(p0.price, dec),
          alternativeCount: 'Double/Triple Three corrective structure',
        };
      } else {
        primaryCount = {
          structure: bullImpulse ? 'ABC_ZIGZAG_BULL' : 'ABC_ZIGZAG_BEAR',
          waveLabel: 'Corrective / Invalid Impulse (Rules failed)',
          hardRulesPassed: false,
          ruleViolations: violations,
          invalidationLevel: roundPx(p2.price, dec),
          alternativeCount: 'Complex WXY correction',
        };
      }
    }
  }

  // Only emit directional bias if hard Elliott rules pass (zero repainting / forced wave counts)
  const bias: EngineAnalysisReport['bias'] =
    primaryCount.structure === 'IMPULSE_BULL' ? 'BULLISH' : primaryCount.structure === 'IMPULSE_BEAR' ? 'BEARISH' : 'NEUTRAL';
  const last = candles[candles.length - 1];
  const direction: EngineAnalysisReport['direction'] =
    primaryCount.hardRulesPassed && bias === 'BULLISH' && last.close > last.open
      ? 'BUY'
      : primaryCount.hardRulesPassed && bias === 'BEARISH' && last.close < last.open
      ? 'SELL'
      : 'WAIT';

  const levels =
    direction !== 'WAIT' && primaryCount.invalidationLevel !== null
      ? buildValidatedTradeLevels({
          direction: direction as 'BUY' | 'SELL',
          entry: price,
          slAnchor: primaryCount.invalidationLevel,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
        })
      : null;

  return {
    engineId: 'ELLIOTT_WAVE',
    engineName: 'Elliott Wave Engine',
    enabled: ctx.config.enabledEngines.ELLIOTT_WAVE,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: primaryCount.hardRulesPassed ? (direction !== 'WAIT' ? 'CONFIRMED' : 'DEVELOPING') : 'DETECTED',
    bias,
    confidenceScore: primaryCount.hardRulesPassed ? 72 : 30,
    isConfirmedOnClosedBar: primaryCount.hardRulesPassed && direction !== 'WAIT',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation: primaryCount.invalidationLevel ? `Wave invalidation at ${primaryCount.invalidationLevel}.` : 'Hard Elliott rules not satisfied on current swings.',
    evidence: primaryCount.hardRulesPassed ? [{ tag: `EW_${primaryCount.structure}`, label: primaryCount.waveLabel, direction: bias, weight: 22, source: 'ELLIOTT_WAVE', confirmed: true }] : [],
    conflicts: [],
    missingConditions: primaryCount.ruleViolations,
    dataQuality: { status: 'VERIFIED', candlesUsed: candles.length, dataType: 'REAL_OHLC', note: `Hard rules passed=${primaryCount.hardRulesPassed}.` },
    simpleExplanation: `Primary: ${primaryCount.waveLabel} | Alt: ${primaryCount.alternativeCount}. Decision: ${direction}.`,
    romanUrduExplanation: `Elliott Wave primary count: ${primaryCount.waveLabel}. Hard rules: ${primaryCount.hardRulesPassed ? 'PASS' : 'FAIL'}.`,
    metrics: primaryCount,
  };
}

/**
 * Gann Theory Intelligence Engine
 * Uses fixed price/time scaling (independent of chart zoom!),
 * Gann Angles (1x8..8x1), Square of Nine configurable profile, Gann Box 1/8 & 1/3 divisions, Time Cycles.
 */
export function evaluateGannEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 25) {
    return unavailableReport(ctx, 'GANN', 'Gann Theory Engine', 'Need >= 25 closed candles for Gann price/time analysis.');
  }
  const dec = ctx.decimals;
  const price = ctx.livePrice > 0 ? ctx.livePrice : candles[candles.length - 1].close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);
  const swings = detectConfirmedSwings(candles, 3, 3);
  const anchorLow = swings.lows.slice(-1)[0] || { index: candles.length - 20, price: Math.min(...candles.slice(-20).map((c) => c.low)), time: candles[Math.max(0, candles.length - 20)].time };
  const barsElapsed = Math.max(1, candles.length - 1 - anchorLow.index);

  // Fixed price/time scale (NEVER chart zoom dependent)
  const scalePerBar = ctx.config.gannProfile.priceScalePerBar && ctx.config.gannProfile.priceScalePerBar > 0
    ? ctx.config.gannProfile.priceScalePerBar
    : Math.max(atr * 0.25, ctx.pipSize);

  const gann1x1 = roundPx(anchorLow.price + scalePerBar * barsElapsed, dec);
  const gann2x1 = roundPx(anchorLow.price + scalePerBar * 2 * barsElapsed, dec);
  const gann1x2 = roundPx(anchorLow.price + scalePerBar * 0.5 * barsElapsed, dec);
  const gann4x1 = roundPx(anchorLow.price + scalePerBar * 4 * barsElapsed, dec);
  const gann1x4 = roundPx(anchorLow.price + scalePerBar * 0.25 * barsElapsed, dec);

  // Square of Nine (explicit configurable formula)
  const sqMode = ctx.config.gannProfile.squareOfNineMode;
  const deg = ctx.config.gannProfile.squareOfNineStepDegrees || 90;
  const mult = deg / 180;
  const normPrice = sqMode === 'DECIMAL_NORMALIZED' && price < 10 ? price * 1000 : price;
  const root = Math.sqrt(Math.max(0.0001, normPrice));
  const sqResRaw = Math.pow(root + mult, 2);
  const sqSupRaw = Math.pow(Math.max(0.01, root - mult), 2);
  const sqScale = sqMode === 'DECIMAL_NORMALIZED' && price < 10 ? 1000 : 1;
  const sqResistance = roundPx(sqResRaw / sqScale, dec);
  const sqSupport = roundPx(sqSupRaw / sqScale, dec);

  // Gann Box 1/8 and 1/3 divisions over last 60 bars
  const boxSlice = candles.slice(-Math.min(60, candles.length));
  const boxHigh = Math.max(...boxSlice.map((c) => c.high));
  const boxLow = Math.min(...boxSlice.map((c) => c.low));
  const boxSpan = boxHigh - boxLow;
  const gann50 = roundPx(boxLow + boxSpan * 0.5, dec);
  const gann33 = roundPx(boxLow + boxSpan / 3, dec);
  const gann66 = roundPx(boxLow + (boxSpan * 2) / 3, dec);

  // Price-Time Squaring check (barsElapsed matches normalized price move)
  const priceMoveUnits = Math.abs(price - anchorLow.price) / Math.max(scalePerBar, 1e-9);
  const isSquared = Math.abs(priceMoveUnits - barsElapsed) <= Math.max(2, barsElapsed * 0.15);

  const cycleHits = [30, 45, 60, 90, 120, 144, 180].filter((c) => Math.abs(barsElapsed - c) <= 2);
  const last = candles[candles.length - 1];
  const bias: EngineAnalysisReport['bias'] = price > gann1x1 ? 'BULLISH' : price < gann1x1 ? 'BEARISH' : 'NEUTRAL';
  const nearSqSup = Math.abs(price - sqSupport) <= atr * 0.5;
  const nearSqRes = Math.abs(price - sqResistance) <= atr * 0.5;

  const evidence: EngineEvidenceItem[] = [
    { tag: bias === 'BULLISH' ? 'GANN_ABOVE_1X1' : 'GANN_BELOW_1X1', label: `Price ${bias === 'BULLISH' ? 'above' : 'below'} Gann 1x1 (${gann1x1})`, direction: bias, weight: 14, source: 'GANN', confirmed: true },
  ];
  if (isSquared) evidence.push({ tag: 'GANN_PRICE_TIME_SQUARE', label: `Price/Time Squared (~${barsElapsed} bars)`, direction: 'NEUTRAL', weight: 8, source: 'GANN', confirmed: true });
  if (cycleHits.length) evidence.push({ tag: 'GANN_TIME_CYCLE', label: `Gann Time Cycle window: ${cycleHits.join('/')} bars`, direction: 'NEUTRAL', weight: 6, source: 'GANN', confirmed: true });

  // Gann provides confluence/targets; only triggers standalone BUY/SELL at clear Square-of-Nine / 1x1 rejection
  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  if (nearSqSup && last.close > last.open && bias === 'BULLISH') direction = 'BUY';
  else if (nearSqRes && last.close < last.open && bias === 'BEARISH') direction = 'SELL';

  const levels =
    direction !== 'WAIT'
      ? buildValidatedTradeLevels({
          direction: direction as 'BUY' | 'SELL',
          entry: price,
          slAnchor: direction === 'BUY' ? Math.min(last.low, sqSupport) - atr * 0.3 : Math.max(last.high, sqResistance) + atr * 0.3,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
          tp1Target: direction === 'BUY' ? sqResistance : sqSupport,
        })
      : null;

  return {
    engineId: 'GANN',
    engineName: 'Gann Theory Engine',
    enabled: ctx.config.enabledEngines.GANN,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: direction !== 'WAIT' ? 'CONFIRMED' : isSquared || cycleHits.length ? 'DEVELOPING' : 'DETECTED',
    bias,
    confidenceScore: direction !== 'WAIT' ? 68 : isSquared ? 50 : 35,
    isConfirmedOnClosedBar: direction !== 'WAIT',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation: `Fixed scale ${roundPx(scalePerBar, dec + 2)}/bar (independent of zoom). 1x1 pivot @ ${gann1x1}.`,
    evidence,
    conflicts: [],
    missingConditions: direction === 'WAIT' ? ['Gann Square-of-Nine/1x1 confluence active as context; awaiting reaction trigger at key level.'] : [],
    dataQuality: { status: 'VERIFIED', candlesUsed: candles.length, dataType: 'ALGORITHMIC_MODEL', note: `Square of Nine mode=${sqMode} (${deg}°).` },
    simpleExplanation: `Gann 1x1=${gann1x1} (${bias}) | Sq9 Sup=${sqSupport} / Res=${sqResistance} | Box 50%=${gann50}${isSquared ? ' [SQUARED]' : ''}.`,
    romanUrduExplanation: `Gann 1x1 angle ${gann1x1} hai (${bias}). Square of Nine support ${sqSupport}, resistance ${sqResistance}.`,
    metrics: {
      scalePerBar: roundPx(scalePerBar, dec + 2),
      barsElapsed,
      angles: { gann4x1, gann2x1, gann1x1, gann1x2, gann1x4 },
      squareOfNine: { mode: sqMode, stepDegrees: deg, support: sqSupport, resistance: sqResistance },
      gannBox: { high: roundPx(boxHigh, dec), low: roundPx(boxLow, dec), div33: gann33, div50: gann50, div66: gann66 },
      isSquared,
      cycleHits,
    },
  };
}

/**
 * Wyckoff & VSA Intelligence Engine
 * Covers: Trading Range, Accumulation/Distribution Phase A-E estimate, Spring/UTAD/SOS/SOW,
 * Effort vs Result, No Demand, No Supply, Stopping Volume, Buying/Selling Climax.
 */
export function evaluateWyckoffVsaEngine(ctx: SharedEngineContext): EngineAnalysisReport {
  const candles = ctx.closedCandles;
  if (candles.length < 30) {
    return unavailableReport(ctx, 'WYCKOFF_VSA', 'Wyckoff & VSA Engine', 'Need >= 30 closed candles for Wyckoff/VSA.');
  }
  const dec = ctx.decimals;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const price = ctx.livePrice > 0 ? ctx.livePrice : last.close;
  const atr = calcAtrLast(candles, 14) || Math.max(price * 0.002, ctx.pipSize * 10);

  const vols = candles.map((c) => (Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0));
  const volSma = calcSmaSeries(vols, 20)[vols.length - 1] || 0;
  const volRatio = volSma > 0 ? Number((last.volume / volSma).toFixed(2)) : null;

  const trSlice = candles.slice(-31, -1);
  const trHigh = Math.max(...trSlice.map((c) => c.high));
  const trLow = Math.min(...trSlice.map((c) => c.low));
  const isBull0 = last.close > last.open;
  const isBear0 = last.close < last.open;
  const spread0 = Math.max(last.high - last.low, 1e-9);
  const lowerWick0 = Math.min(last.open, last.close) - last.low;
  const upperWick0 = last.high - Math.max(last.open, last.close);

  const events: string[] = [];
  let bullPts = 0;
  let bearPts = 0;
  let phase = 'PHASE_B_RANGE';

  // Spring (Phase C Accumulation) / UTAD (Phase C Distribution)
  if ((last.low < trLow && last.close > trLow) || (prev.low < trLow && last.close > trLow && isBull0)) {
    bullPts += 32;
    phase = 'PHASE_C_SPRING';
    events.push('WYCKOFF_SPRING');
  } else if ((last.high > trHigh && last.close < trHigh) || (prev.high > trHigh && last.close < trHigh && isBear0)) {
    bearPts += 32;
    phase = 'PHASE_C_UTAD';
    events.push('WYCKOFF_UTAD');
  } else if (last.close > trHigh && isBull0 && (volRatio === null || volRatio >= 1.2)) {
    bullPts += 28;
    phase = 'PHASE_D_SOS';
    events.push('SIGN_OF_STRENGTH_SOS');
  } else if (last.close < trLow && isBear0 && (volRatio === null || volRatio >= 1.2)) {
    bearPts += 28;
    phase = 'PHASE_D_SOW';
    events.push('SIGN_OF_WEAKNESS_SOW');
  }

  // VSA Signals (Effort vs Result, Stopping Volume, No Demand, No Supply, Climax)
  if (volRatio !== null) {
    if (volRatio >= 1.6 && lowerWick0 >= spread0 * 0.45 && last.close > (last.low + last.high) / 2) {
      bullPts += 18;
      events.push('STOPPING_VOLUME_BULL');
      if (phase === 'PHASE_B_RANGE') phase = 'PHASE_A_SC';
    }
    if (volRatio >= 1.6 && upperWick0 >= spread0 * 0.45 && last.close < (last.low + last.high) / 2) {
      bearPts += 18;
      events.push('BUYING_CLIMAX_BEAR');
      if (phase === 'PHASE_B_RANGE') phase = 'PHASE_A_BC';
    }
    if (volRatio <= 0.65 && isBear0 && spread0 < atr * 0.75) {
      bullPts += 10;
      events.push('NO_SUPPLY');
    }
    if (volRatio <= 0.65 && isBull0 && spread0 < atr * 0.75) {
      bearPts += 10;
      events.push('NO_DEMAND');
    }
    if (volRatio >= 1.5 && Math.abs(last.close - last.open) < atr * 0.35) {
      events.push('EFFORT_VS_RESULT_ABSORPTION');
    }
  }

  const evidence: EngineEvidenceItem[] = events.map((ev) => ({
    tag: `WYCKOFF_${ev}`,
    label: ev.replace(/_/g, ' '),
    direction: /SPRING|SOS|STOPPING|NO_SUPPLY/.test(ev) ? 'BULLISH' : /UTAD|SOW|CLIMAX|NO_DEMAND/.test(ev) ? 'BEARISH' : 'NEUTRAL',
    weight: /SPRING|UTAD/.test(ev) ? 30 : 18,
    source: 'WYCKOFF_VSA',
    confirmed: true,
  }));

  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = bullPts > bearPts + 6 ? 'BULLISH' : bearPts > bullPts + 6 ? 'BEARISH' : 'NEUTRAL';
  if (bullPts >= 28 && bullPts >= bearPts + 14 && isBull0) { direction = 'BUY'; bias = 'BULLISH'; }
  else if (bearPts >= 28 && bearPts >= bullPts + 14 && isBear0) { direction = 'SELL'; bias = 'BEARISH'; }

  const levels =
    direction !== 'WAIT'
      ? buildValidatedTradeLevels({
          direction: direction as 'BUY' | 'SELL',
          entry: price,
          slAnchor: direction === 'BUY' ? Math.min(last.low, trLow) - atr * 0.25 : Math.max(last.high, trHigh) + atr * 0.25,
          atr,
          decimals: dec,
          minRR: ctx.config.minRiskReward,
          tp1Target: direction === 'BUY' ? roundPx((trHigh + trLow) / 2, dec) : roundPx((trHigh + trLow) / 2, dec),
          tp2Target: direction === 'BUY' ? roundPx(trHigh, dec) : roundPx(trLow, dec),
        })
      : null;

  return {
    engineId: 'WYCKOFF_VSA',
    engineName: 'Wyckoff & VSA Engine',
    enabled: ctx.config.enabledEngines.WYCKOFF_VSA,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: direction !== 'WAIT' ? 'CONFIRMED' : events.length > 0 ? 'DEVELOPING' : 'DETECTED',
    bias,
    confidenceScore: Math.round(clamp(Math.max(bullPts, bearPts) * 1.15, 0, 92)),
    isConfirmedOnClosedBar: direction !== 'WAIT',
    provisional: Boolean(ctx.formingCandle),
    levels: levels && levels.valid ? levels : null,
    invalidation: direction !== 'WAIT' && levels ? `Close beyond TR invalidation ${levels.stopLoss}.` : 'Awaiting Wyckoff Spring/UTAD/SOS/SOW or VSA confirmation.',
    evidence,
    conflicts: [],
    missingConditions: direction === 'WAIT' ? ['No confirmed Wyckoff phase transition (Spring/UTAD/SOS/SOW) with closed candle.'] : [],
    dataQuality: {
      status: 'VERIFIED',
      candlesUsed: candles.length,
      dataType: ctx.volumeType === 'TICK_VOLUME' ? 'BROKER_TICK_PROXY' : 'REAL_OHLC',
      note: `TR [${roundPx(trLow, dec)} – ${roundPx(trHigh, dec)}], VolRatio=${volRatio ?? 'N/A'}x.`,
    },
    simpleExplanation: `Wyckoff ${phase} | Events: ${events.join(', ') || 'None'} | VolRatio=${volRatio ?? 'N/A'}x. Decision: ${direction}.`,
    romanUrduExplanation: `Wyckoff phase ${phase} (${events.join(', ') || 'None'}). Decision: ${direction}.`,
    metrics: { phase, tradingRange: { low: roundPx(trLow, dec), high: roundPx(trHigh, dec) }, volRatio, events },
  };
}
