import type {
  GlobalExecutionStatus,
  TechnicalSnapshot,
  TradeSignal,
} from '../../src/types/trading.ts';

export type DominantDirection = 'BUY' | 'SELL';

export interface DirectionalScoreBreakdownItem {
  category: string;
  weight: number;
  available: boolean;
  bullishPoints: number; // 0..weight
  bearishPoints: number; // 0..weight
  summary: string;
}

export interface GlobalDirectionResult {
  dominantDirection: DominantDirection;
  tradeDirection: 'LONG' | 'SHORT';
  bullishScore: number; // 0..100 normalized across genuinely available evidence
  bearishScore: number; // 0..100 normalized across genuinely available evidence
  netEdge: number; // bullishScore - bearishScore
  directionalConfidence: number; // 0..95 honest edge-weighted score (NOT win probability)
  tieBreakApplied: boolean;
  tieBreakReason: string | null;
  activeWeightSum: number;
  totalPossibleWeight: number;
  dataCoveragePct: number;
  dataCoverageSummary: string;
  availableSources: string[];
  unavailableSources: string[];
  breakdown: DirectionalScoreBreakdownItem[];
}

export interface ExecutableLevelValidation {
  valid: boolean;
  executionStatus: GlobalExecutionStatus;
  error: string | null;
  riskDistance: number;
  riskRewardTp1: number;
  riskRewardTp2: number;
  riskRewardTp3: number;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function parseBias(raw?: string | null): 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE' {
  if (!raw) return 'UNAVAILABLE';
  const s = String(raw).toUpperCase();
  if (s.includes('UNAVAILABLE') || s === 'N/A' || s === 'NONE') return 'UNAVAILABLE';
  if (s.includes('BULL') || s.includes('BUY') || s.includes('LONG') || s.includes('ACCUMULATION')) {
    return 'BULLISH';
  }
  if (s.includes('BEAR') || s.includes('SELL') || s.includes('SHORT') || s.includes('DISTRIBUTION')) {
    return 'BEARISH';
  }
  return 'NEUTRAL';
}

/**
 * Pure, symbol-agnostic Global BUY/SELL Directional Scoring Engine.
 * Applies identically to ALL Forex pairs, Crypto assets, Metals/Gold, Indices, and Futures
 * across ALL supported timeframes.
 *
 * CRITICAL HONESTY RULES:
 * - Never emits NO_TRADE or WAIT as a final dominant direction.
 * - Computes independent Bullish (0..100) and Bearish (0..100) scores strictly from available evidence.
 * - Unavailable feeds (e.g., global order book/CVD/footprint on broker CFD feeds) are NEVER fabricated
 *   and are excluded from activeWeightSum so missing feeds never skew conviction.
 */
export function computeGlobalDirectionalBias(
  snapshot: TechnicalSnapshot,
  extra?: {
    fusionBullScore?: number | null;
    fusionBearScore?: number | null;
  }
): GlobalDirectionResult {
  const breakdown: DirectionalScoreBreakdownItem[] = [];
  const availableSources: string[] = [];
  const unavailableSources: string[] = [];

  const add = (
    category: string,
    weight: number,
    available: boolean,
    bullRatio: number,
    bearRatio: number,
    summary: string
  ) => {
    if (available) {
      availableSources.push(category);
      breakdown.push({
        category,
        weight,
        available: true,
        bullishPoints: Number((weight * clamp(bullRatio, 0, 1)).toFixed(2)),
        bearishPoints: Number((weight * clamp(bearRatio, 0, 1)).toFixed(2)),
        summary,
      });
    } else {
      unavailableSources.push(category);
      breakdown.push({
        category,
        weight,
        available: false,
        bullishPoints: 0,
        bearishPoints: 0,
        summary: `UNAVAILABLE — ${summary}`,
      });
    }
  };

  // 1. Market Structure (HH/HL/LH/LL, BOS, CHoCH/MSS) — Weight 16
  const hasStructure = Boolean(snapshot.structure && snapshot.price > 0);
  if (hasStructure) {
    let b = 0.5;
    let s = 0.5;
    const trend = snapshot.structure.trend;
    const bosBias = parseBias(snapshot.structure.bos);
    const chochBias = parseBias(snapshot.structure.mss || snapshot.structure.choch);
    if (trend === 'BULLISH') { b = 0.78; s = 0.22; }
    else if (trend === 'BEARISH') { b = 0.22; s = 0.78; }
    if (bosBias === 'BULLISH') { b = clamp(b + 0.14, 0, 1); s = clamp(s - 0.14, 0, 1); }
    else if (bosBias === 'BEARISH') { s = clamp(s + 0.14, 0, 1); b = clamp(b - 0.14, 0, 1); }
    if (chochBias === 'BULLISH') { b = clamp(b + 0.10, 0, 1); s = clamp(s - 0.10, 0, 1); }
    else if (chochBias === 'BEARISH') { s = clamp(s + 0.10, 0, 1); b = clamp(b - 0.10, 0, 1); }
    add(
      'Market Structure (HH/HL/LH/LL, BOS, CHoCH)',
      16,
      true,
      b,
      s,
      `Trend=${trend}, BOS=${snapshot.structure.bos}, CHoCH=${snapshot.structure.mss || snapshot.structure.choch}`
    );
  } else {
    add('Market Structure (HH/HL/LH/LL, BOS, CHoCH)', 16, false, 0, 0, 'Insufficient OHLC structure');
  }

  // 2. EMA Stack (8/13/16/20/50/100/200/500) — Weight 14
  const emaVals = [
    snapshot.ema20,
    snapshot.ema50,
    snapshot.ema100,
    snapshot.ema200,
    snapshot.ema500,
  ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (emaVals.length >= 2 && snapshot.price > 0) {
    let bullHits = 0;
    let bearHits = 0;
    let checks = 0;
    for (const ema of emaVals) {
      checks++;
      if (snapshot.price > ema) bullHits++;
      else if (snapshot.price < ema) bearHits++;
    }
    const emaAlign = parseBias(snapshot.smcPlaybook?.emaAlignment);
    if (emaAlign === 'BULLISH') { bullHits += 1.5; checks += 1.5; }
    else if (emaAlign === 'BEARISH') { bearHits += 1.5; checks += 1.5; }
    const b = checks > 0 ? bullHits / checks : 0.5;
    const s = checks > 0 ? bearHits / checks : 0.5;
    add(
      'EMA Ribbon (20/50/100/200/500)',
      14,
      true,
      b,
      s,
      `Alignment=${snapshot.smcPlaybook?.emaAlignment || 'MIXED'} (${bullHits.toFixed(1)} bull / ${bearHits.toFixed(1)} bear)`
    );
  } else {
    add('EMA Ribbon (20/50/100/200/500)', 14, false, 0, 0, 'Not enough candles for EMA stack');
  }

  // 3. SMC / ICT Concepts (OB, FVG, IFVG, Breaker, Mitigation, Premium/Discount, OTE) — Weight 14
  const drZone = snapshot.structure?.dealingRange?.zone;
  const obs = snapshot.structure?.orderBlocks || [];
  const fvgs = snapshot.structure?.fvgZones || [];
  const ifvgs = snapshot.structure?.ifvgZones || [];
  const breakers = snapshot.structure?.breakerBlocks || [];
  const mitigations = snapshot.structure?.mitigationBlocks || [];
  const smcTexts = [...obs, ...fvgs, ...ifvgs, ...breakers, ...mitigations];
  if (smcTexts.length > 0 || drZone) {
    let bullCount = 0;
    let bearCount = 0;
    for (const t of smcTexts) {
      const bias = parseBias(t);
      if (bias === 'BULLISH') bullCount++;
      else if (bias === 'BEARISH') bearCount++;
    }
    if (drZone === 'DISCOUNT') bullCount += 1.25;
    else if (drZone === 'PREMIUM') bearCount += 1.25;
    if (snapshot.smcPlaybook?.oteZone?.inOteBand) {
      const oteBias = parseBias(snapshot.structure.trend);
      if (oteBias === 'BULLISH') bullCount += 0.75;
      else if (oteBias === 'BEARISH') bearCount += 0.75;
    }
    const tot = bullCount + bearCount;
    const b = tot > 0 ? bullCount / tot : 0.5;
    const s = tot > 0 ? bearCount / tot : 0.5;
    add(
      'SMC / ICT (OB, FVG, IFVG, Breaker, Zone, OTE)',
      14,
      true,
      b,
      s,
      `Zone=${drZone || 'EQUILIBRIUM'}, SMC items=${smcTexts.length} (${bullCount.toFixed(1)} bull / ${bearCount.toFixed(1)} bear)`
    );
  } else {
    add('SMC / ICT (OB, FVG, IFVG, Breaker, Zone, OTE)', 14, false, 0, 0, 'No active SMC/ICT zones');
  }

  // 4. Liquidity & Sweeps (BSL / SSL / IDM) — Weight 10
  const liqSummary = snapshot.institutionalIntelligence?.liquiditySweepSummary;
  const idmDetail = snapshot.smcPlaybook?.idmDetail;
  if (liqSummary || idmDetail || (snapshot.structure?.liquidityLevels?.length ?? 0) > 0) {
    let b = 0.5;
    let s = 0.5;
    const sweepBias = parseBias(`${liqSummary || ''} ${idmDetail || ''}`);
    if (sweepBias === 'BULLISH') { b = 0.78; s = 0.22; }
    else if (sweepBias === 'BEARISH') { b = 0.22; s = 0.78; }
    add(
      'Liquidity & Sweeps (BSL / SSL / IDM)',
      10,
      true,
      b,
      s,
      liqSummary || idmDetail || `${snapshot.structure.liquidityLevels.length} liquidity pools tracked`
    );
  } else {
    add('Liquidity & Sweeps (BSL / SSL / IDM)', 10, false, 0, 0, 'No liquidity sweep data');
  }

  // 5. Multi-Timeframe Alignment (1m..1W) — Weight 12
  const mtf = snapshot.mtfAlignment;
  const mtfList = mtf
    ? [
        { tf: '1m', val: mtf.tf1m, w: 0.7 },
        { tf: '5m', val: mtf.tf5m, w: 0.9 },
        { tf: '15m', val: mtf.tf15m, w: 1.0 },
        { tf: '30m', val: mtf.tf30m, w: 1.1 },
        { tf: '1H', val: mtf.tf1h, w: 1.4 },
        { tf: '4H', val: mtf.tf4h, w: 1.7 },
        { tf: '1D', val: mtf.tf1d, w: 1.9 },
        { tf: '1W', val: mtf.tf1w, w: 1.8 },
      ]
    : [];
  let mtfBullW = 0;
  let mtfBearW = 0;
  let mtfActiveW = 0;
  for (const item of mtfList) {
    const bias = parseBias(item.val);
    if (bias === 'UNAVAILABLE') continue;
    mtfActiveW += item.w;
    if (bias === 'BULLISH') mtfBullW += item.w;
    else if (bias === 'BEARISH') mtfBearW += item.w;
    else {
      mtfBullW += item.w * 0.5;
      mtfBearW += item.w * 0.5;
    }
  }
  if (mtfActiveW > 0) {
    add(
      'Multi-Timeframe Alignment (1m–1W)',
      12,
      true,
      mtfBullW / mtfActiveW,
      mtfBearW / mtfActiveW,
      `Weighted MTF: ${(mtfBullW / mtfActiveW * 100).toFixed(0)}% Bull / ${(mtfBearW / mtfActiveW * 100).toFixed(0)}% Bear`
    );
  } else {
    add('Multi-Timeframe Alignment (1m–1W)', 12, false, 0, 0, 'MTF snapshots unavailable');
  }

  // 6. Momentum Indicators (RSI / MACD / ATR regime) — Weight 10
  const hasRsi = typeof snapshot.rsi14 === 'number' && Number.isFinite(snapshot.rsi14);
  const hasMacd = typeof snapshot.macd?.histogram === 'number' && Number.isFinite(snapshot.macd.histogram);
  if (hasRsi || hasMacd) {
    let b = 0.5;
    let s = 0.5;
    if (hasRsi) {
      const rsi = snapshot.rsi14!;
      if (rsi >= 55) { b = 0.72; s = 0.28; }
      else if (rsi <= 45) { b = 0.28; s = 0.72; }
      else if (rsi > 50) { b = 0.56; s = 0.44; }
      else if (rsi < 50) { b = 0.44; s = 0.56; }
    }
    if (hasMacd) {
      const hist = snapshot.macd.histogram!;
      if (hist > 0) { b = clamp(b + 0.16, 0, 1); s = clamp(s - 0.16, 0, 1); }
      else if (hist < 0) { s = clamp(s + 0.16, 0, 1); b = clamp(b - 0.16, 0, 1); }
    }
    add(
      'Momentum (RSI / MACD)',
      10,
      true,
      b,
      s,
      `RSI=${hasRsi ? snapshot.rsi14 : 'N/A'}, MACD Hist=${hasMacd ? snapshot.macd.histogram : 'N/A'}`
    );
  } else {
    add('Momentum (RSI / MACD)', 10, false, 0, 0, 'RSI/MACD unavailable');
  }

  // 7. Price Action & Candle Formations — Weight 8
  const cc = snapshot.closedCandleConfirmation;
  const candleBias = parseBias(cc?.confirmationDirection);
  if (cc && candleBias !== 'UNAVAILABLE') {
    const b = candleBias === 'BULLISH' ? 0.82 : candleBias === 'BEARISH' ? 0.18 : 0.5;
    const s = 1 - b;
    add(
      'Price Action & Closed Candle',
      8,
      true,
      b,
      s,
      `${cc.confirmationType} (${cc.confirmationDirection})`
    );
  } else {
    add('Price Action & Closed Candle', 8, false, 0, 0, 'Closed candle confirmation unavailable');
  }

  // 8. Support/Resistance, Trendlines & Chart Patterns — Weight 6
  const patterns = snapshot.structure?.detectedPatterns || [];
  const chartPatterns = snapshot.structure?.chartPatternsDetailed || [];
  const supLevels = snapshot.structure?.supportLevels || [];
  const resLevels = snapshot.structure?.resistanceLevels || [];
  if (patterns.length > 0 || chartPatterns.length > 0 || supLevels.length > 0 || resLevels.length > 0) {
    let pb = 0;
    let ps = 0;
    for (const p of chartPatterns) {
      const dir = parseBias(p.bias);
      if (dir === 'BULLISH') pb++;
      else if (dir === 'BEARISH') ps++;
    }
    for (const p of patterns) {
      const dir = parseBias(`${p.patternName} ${p.reason}`);
      if (dir === 'BULLISH') pb++;
      else if (dir === 'BEARISH') ps++;
    }
    const tot = pb + ps;
    let b = tot > 0 ? pb / tot : 0.5;
    let s = tot > 0 ? ps / tot : 0.5;
    if (tot === 0 && snapshot.price > 0) {
      const nearestSup = [...supLevels].filter((v) => v <= snapshot.price).sort((x, y) => y - x)[0];
      const nearestRes = [...resLevels].filter((v) => v >= snapshot.price).sort((x, y) => x - y)[0];
      if (nearestSup && nearestRes && nearestRes > nearestSup) {
        const pos = (snapshot.price - nearestSup) / (nearestRes - nearestSup);
        // Closer to support -> mild bullish mean-reversion lean; closer to resistance -> mild bearish lean
        b = clamp(1 - pos, 0.25, 0.75);
        s = clamp(pos, 0.25, 0.75);
      }
    }
    add(
      'S/R, Trendlines & Chart Patterns',
      6,
      true,
      b,
      s,
      `Patterns=${patterns.length + chartPatterns.length} (${pb} bull / ${ps} bear), S=${supLevels.length}/R=${resLevels.length}`
    );
  } else {
    add('S/R, Trendlines & Chart Patterns', 6, false, 0, 0, 'No patterns/SR levels computed');
  }

  // 9. Volume & Volume Profile (only when genuine volume/profile available) — Weight 4
  const vp = snapshot.methodologies?.volumeProfile;
  if (vp && typeof vp.poc === 'number' && vp.poc > 0 && snapshot.price > 0) {
    const b = snapshot.price > vp.poc ? 0.68 : snapshot.price < vp.poc ? 0.32 : 0.5;
    const s = 1 - b;
    add(
      'Volume Profile & Wyckoff',
      4,
      true,
      b,
      s,
      `Price vs POC=${vp.poc}${vp.vsaSignal ? ` (${vp.vsaSignal})` : ''}`
    );
  } else {
    add('Volume Profile & Wyckoff', 4, false, 0, 0, 'Volume Profile unavailable');
  }

  // 10. Market Sentiment (only when genuinely available) — Weight 3
  const sent = snapshot.sentimentAnalysis;
  if (sent?.available && typeof sent.score === 'number' && Number.isFinite(sent.score)) {
    const b = clamp(sent.score / 100, 0, 1);
    const s = 1 - b;
    add(
      'Market Sentiment & News',
      3,
      true,
      b,
      s,
      `${sent.score}/100 ${sent.bias}`
    );
  } else {
    add('Market Sentiment & News', 3, false, 0, 0, 'Sentiment feed unavailable');
  }

  // 11. Order Book, Liquidity Heatmap, Footprint & CVD (strictly LIVE/available only — NEVER invented!) — Weight 3
  const mi = snapshot.marketIntelligence;
  const miLive = Boolean(mi?.available && mi.freshness?.status !== 'STALE');
  if (miLive && mi) {
    const bias = parseBias(mi.verdictLabel || mi.sentiment);
    const b = bias === 'BULLISH' ? 0.78 : bias === 'BEARISH' ? 0.22 : 0.5;
    const s = 1 - b;
    add(
      'Order Book / CVD / Footprint',
      3,
      true,
      b,
      s,
      `${mi.verdictLabel || mi.sentiment} (CVD: ${mi.metrics?.cvdSlope || 'N/A'})`
    );
  } else {
    add(
      'Order Book / CVD / Footprint',
      3,
      false,
      0,
      0,
      'Live order book/CVD/footprint unavailable on this market feed'
    );
  }

  const totalPossibleWeight = breakdown.reduce((sum, item) => sum + item.weight, 0);
  const activeWeightSum = breakdown
    .filter((item) => item.available)
    .reduce((sum, item) => sum + item.weight, 0);
  const rawBullPts = breakdown.reduce((sum, item) => sum + item.bullishPoints, 0);
  const rawBearPts = breakdown.reduce((sum, item) => sum + item.bearishPoints, 0);

  let bullishScore =
    activeWeightSum > 0 ? Number(clamp((rawBullPts / activeWeightSum) * 100, 0, 100).toFixed(1)) : 50;
  let bearishScore =
    activeWeightSum > 0 ? Number(clamp((rawBearPts / activeWeightSum) * 100, 0, 100).toFixed(1)) : 50;

  // Blend in Confluence Engine / Fusion scores when genuinely available (transparent weighted average)
  const confBull = snapshot.confluence?.bullishScore;
  const confBear = snapshot.confluence?.bearishScore;
  if (typeof confBull === 'number' && Number.isFinite(confBull) && typeof confBear === 'number' && Number.isFinite(confBear) && (confBull > 0 || confBear > 0)) {
    bullishScore = Number(clamp(bullishScore * 0.65 + confBull * 0.35, 0, 100).toFixed(1));
    bearishScore = Number(clamp(bearishScore * 0.65 + confBear * 0.35, 0, 100).toFixed(1));
  }
  if (
    typeof extra?.fusionBullScore === 'number' &&
    Number.isFinite(extra.fusionBullScore) &&
    typeof extra?.fusionBearScore === 'number' &&
    Number.isFinite(extra.fusionBearScore) &&
    (extra.fusionBullScore > 0 || extra.fusionBearScore > 0)
  ) {
    bullishScore = Number(clamp(bullishScore * 0.7 + extra.fusionBullScore * 0.3, 0, 100).toFixed(1));
    bearishScore = Number(clamp(bearishScore * 0.7 + extra.fusionBearScore * 0.3, 0, 100).toFixed(1));
  }

  const netEdge = Number((bullishScore - bearishScore).toFixed(1));
  let dominantDirection: DominantDirection;
  let tieBreakApplied = false;
  let tieBreakReason: string | null = null;

  if (bullishScore > bearishScore) {
    dominantDirection = 'BUY';
  } else if (bearishScore > bullishScore) {
    dominantDirection = 'SELL';
  } else {
    tieBreakApplied = true;
    const htfTie = parseBias(snapshot.mtfAlignment?.tf4h || snapshot.mtfAlignment?.tf1d);
    if (htfTie === 'BULLISH' || htfTie === 'BEARISH') {
      dominantDirection = htfTie === 'BULLISH' ? 'BUY' : 'SELL';
      tieBreakReason = `Exact score tie (${bullishScore}/${bearishScore}) broken by HTF bias (${htfTie}).`;
    } else if (snapshot.ema200 && snapshot.price > 0 && snapshot.price !== snapshot.ema200) {
      dominantDirection = snapshot.price > snapshot.ema200 ? 'BUY' : 'SELL';
      tieBreakReason = `Exact score tie (${bullishScore}/${bearishScore}) broken by price vs EMA200 (${snapshot.price} vs ${snapshot.ema200}).`;
    } else if (candleBias === 'BULLISH' || candleBias === 'BEARISH') {
      dominantDirection = candleBias === 'BULLISH' ? 'BUY' : 'SELL';
      tieBreakReason = `Exact score tie (${bullishScore}/${bearishScore}) broken by closed candle direction (${candleBias}).`;
    } else {
      dominantDirection = 'BUY';
      tieBreakReason = `Exact neutral tie (${bullishScore}/${bearishScore}) — baseline deterministic tilt BUY (execution remains gated).`;
    }
  }

  const dataCoveragePct =
    totalPossibleWeight > 0 ? Math.round((activeWeightSum / totalPossibleWeight) * 100) : 0;
  const edgeMagnitude = Math.abs(netEdge);
  const dominantScore = Math.max(bullishScore, bearishScore);
  // Honest directional confidence: reflects score strength, edge separation, and real data coverage (NOT win probability)
  const directionalConfidence = Math.round(
    clamp(dominantScore * 0.65 + edgeMagnitude * 0.55 + (dataCoveragePct - 60) * 0.2, 15, 95)
  );

  return {
    dominantDirection,
    tradeDirection: dominantDirection === 'BUY' ? 'LONG' : 'SHORT',
    bullishScore,
    bearishScore,
    netEdge,
    directionalConfidence,
    tieBreakApplied,
    tieBreakReason,
    activeWeightSum,
    totalPossibleWeight,
    dataCoveragePct,
    dataCoverageSummary: `${availableSources.length}/${breakdown.length} evidence categories available (${dataCoveragePct}% weight coverage)`,
    availableSources,
    unavailableSources,
    breakdown,
  };
}

/**
 * Strict executable price & risk validator.
 * Rejects entry === SL, zero-distance TP, non-positive/NaN prices, or inverted ordering.
 */
export function validateExecutableLevels(params: {
  direction: DominantDirection;
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  atr?: number | null;
  minRiskReward?: number;
}): ExecutableLevelValidation {
  const { direction, entry, stopLoss, tp1, tp2, tp3 } = params;
  const nums = [entry, stopLoss, tp1, tp2, tp3];
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) {
    return {
      valid: false,
      executionStatus: 'INVALID PRICE',
      error: 'One or more price levels (entry/SL/TP) are missing, zero, or non-numeric.',
      riskDistance: 0,
      riskRewardTp1: 0,
      riskRewardTp2: 0,
      riskRewardTp3: 0,
    };
  }
  if (entry === stopLoss) {
    return {
      valid: false,
      executionStatus: 'INVALID PRICE',
      error: 'Entry price equals Stop Loss (zero risk distance).',
      riskDistance: 0,
      riskRewardTp1: 0,
      riskRewardTp2: 0,
      riskRewardTp3: 0,
    };
  }
  const isBuy = direction === 'BUY';
  if (isBuy && !(stopLoss < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3)) {
    return {
      valid: false,
      executionStatus: 'INVALID PRICE',
      error: `Invalid BUY price order: requires SL (${stopLoss}) < Entry (${entry}) < TP1 (${tp1}) < TP2 (${tp2}) < TP3 (${tp3}).`,
      riskDistance: Math.abs(entry - stopLoss),
      riskRewardTp1: 0,
      riskRewardTp2: 0,
      riskRewardTp3: 0,
    };
  }
  if (!isBuy && !(stopLoss > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3)) {
    return {
      valid: false,
      executionStatus: 'INVALID PRICE',
      error: `Invalid SELL price order: requires SL (${stopLoss}) > Entry (${entry}) > TP1 (${tp1}) > TP2 (${tp2}) > TP3 (${tp3}).`,
      riskDistance: Math.abs(stopLoss - entry),
      riskRewardTp1: 0,
      riskRewardTp2: 0,
      riskRewardTp3: 0,
    };
  }

  const riskDistance = Math.abs(entry - stopLoss);
  const rr1 = Number((Math.abs(tp1 - entry) / riskDistance).toFixed(2));
  const rr2 = Number((Math.abs(tp2 - entry) / riskDistance).toFixed(2));
  const rr3 = Number((Math.abs(tp3 - entry) / riskDistance).toFixed(2));

  if (rr1 <= 0 || rr2 <= 0 || rr3 <= 0) {
    return {
      valid: false,
      executionStatus: 'INVALID PRICE',
      error: 'Zero-distance Take Profit target detected.',
      riskDistance,
      riskRewardTp1: rr1,
      riskRewardTp2: rr2,
      riskRewardTp3: rr3,
    };
  }

  if (params.atr && params.atr > 0 && riskDistance > params.atr * 2.5) {
    return {
      valid: false,
      executionStatus: 'RISK BLOCKED',
      error: `Stop Loss distance (${riskDistance.toFixed(5)}) exceeds 2.5x ATR volatility safety limit.`,
      riskDistance,
      riskRewardTp1: rr1,
      riskRewardTp2: rr2,
      riskRewardTp3: rr3,
    };
  }

  const minRr = params.minRiskReward ?? 1.5;
  if (rr2 < minRr) {
    return {
      valid: false,
      executionStatus: 'RISK BLOCKED',
      error: `Risk-to-Reward (1:${rr2}) is below minimum 1:${minRr}.`,
      riskDistance,
      riskRewardTp1: rr1,
      riskRewardTp2: rr2,
      riskRewardTp3: rr3,
    };
  }

  return {
    valid: true,
    executionStatus: 'CONFIRMED',
    error: null,
    riskDistance,
    riskRewardTp1: rr1,
    riskRewardTp2: rr2,
    riskRewardTp3: rr3,
  };
}

/**
 * Tracks direction flips across automatic reassessments on the same (symbol, timeframe).
 */
export function computeDirectionFlipMetadata(params: {
  previousSignal?: TradeSignal | null;
  newDirection: DominantDirection;
  bullishScore: number;
  bearishScore: number;
  reason?: string;
}): {
  previousDirection: DominantDirection | null;
  directionChangedAt: string | null;
  directionChangeReason: string | null;
} {
  const prev = params.previousSignal;
  if (!prev) {
    return { previousDirection: null, directionChangedAt: null, directionChangeReason: null };
  }
  const prevDir: DominantDirection | null =
    prev.dominantDirection ||
    (prev.direction === 'LONG' ? 'BUY' : prev.direction === 'SHORT' ? 'SELL' : null);

  if (!prevDir || prevDir === params.newDirection) {
    return {
      previousDirection: prev.previousDirection ?? prevDir,
      directionChangedAt: prev.directionChangedAt ?? null,
      directionChangeReason: prev.directionChangeReason ?? null,
    };
  }

  return {
    previousDirection: prevDir,
    directionChangedAt: new Date().toISOString(),
    directionChangeReason:
      params.reason ||
      `Reassessment flipped ${prevDir} → ${params.newDirection} (Bull ${params.bullishScore}/100 vs Bear ${params.bearishScore}/100).`,
  };
}
