import type {
  ConfluenceGroupId,
  ConfluenceGroupScore,
  EmaIntelligenceReport,
  EmaSingleState,
  MtfMatrixEntry,
  MultiStrategyDecisionOutput,
  MultiStrategyId,
  StrategyEngineConfig,
  StrategyEvaluationResult,
} from '../src/types/aiProviderDirectory.ts';
import type { AssetCategory, Candle, PositionSizingSpec, TechnicalSnapshot } from '../src/types/trading.ts';
import { computePositionSizingSpec } from './institutionalEngine.ts';
import { getStrategyEngineConfig } from './strategyConfigStore.ts';

function roundPx(val: number, decimals = 4): number {
  const f = Math.pow(10, Math.max(0, Math.min(8, decimals)));
  return Math.round(val * f) / f;
}

function calcEmaSeriesLocal(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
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

function calcSmaLast(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  return sum / period;
}

function calcRsiLast(closes: number[], period = 14): number | null {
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

function calcAtrLast(candles: Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close)));
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr > 0 ? atr : null;
}

function calcBollingerLast(
  closes: number[],
  period = 20,
  stdDevMult = 2
): { upper: number; middle: number; lower: number; zScore: number; widthPct: number } | null {
  if (closes.length < period) return null;
  const slice = closes.slice(-period);
  const middle = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + Math.pow(b - middle, 2), 0) / period;
  const std = Math.sqrt(variance);
  const upper = middle + std * stdDevMult;
  const lower = middle - std * stdDevMult;
  const last = closes[closes.length - 1];
  const zScore = std > 0 ? (last - middle) / std : 0;
  const widthPct = middle > 0 ? ((upper - lower) / middle) * 100 : 0;
  return { upper, middle, lower, zScore, widthPct };
}

function calcMacdLast(
  closes: number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9
): { line: number; signal: number; histogram: number; prevHistogram: number } | null {
  if (closes.length < slow + signalPeriod + 2) return null;
  const fSeries = calcEmaSeriesLocal(closes, fast);
  const sSeries = calcEmaSeriesLocal(closes, slow);
  const macdLine: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (fSeries[i] !== null && sSeries[i] !== null) {
      macdLine.push((fSeries[i] as number) - (sSeries[i] as number));
    }
  }
  if (macdLine.length < signalPeriod + 2) return null;
  const sigSeries = calcEmaSeriesLocal(macdLine, signalPeriod);
  const lastIdx = macdLine.length - 1;
  const sigLast = sigSeries[lastIdx];
  const sigPrev = sigSeries[lastIdx - 1];
  if (sigLast === null || sigPrev === null) return null;
  return {
    line: macdLine[lastIdx],
    signal: sigLast,
    histogram: macdLine[lastIdx] - sigLast,
    prevHistogram: macdLine[lastIdx - 1] - sigPrev,
  };
}

function calcAdxLast(candles: Candle[], period = 14): { adx: number; plusDi: number; minusDi: number } | null {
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

function calcVwapLast(candles: Candle[], lookback = 32): { vwap: number; upper1: number; lower1: number; upper2: number; lower2: number; zScore: number } | null {
  const slice = candles.slice(-Math.min(lookback, candles.length));
  if (slice.length < 8) return null;
  let pvSum = 0;
  let vSum = 0;
  const tps: number[] = [];
  for (const c of slice) {
    const tp = (c.high + c.low + c.close) / 3;
    tps.push(tp);
    const w = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 1;
    pvSum += tp * w;
    vSum += w;
  }
  const vwap = vSum > 0 ? pvSum / vSum : slice[slice.length - 1].close;
  const variance = tps.reduce((acc, tp) => acc + Math.pow(tp - vwap, 2), 0) / tps.length;
  const std = Math.sqrt(variance);
  const lastClose = slice[slice.length - 1].close;
  const zScore = std > 0 ? (lastClose - vwap) / std : 0;
  return {
    vwap,
    upper1: vwap + std * 1.5,
    lower1: vwap - std * 1.5,
    upper2: vwap + std * 2.0,
    lower2: vwap - std * 2.0,
    zScore,
  };
}

/**
 * Independent EMA 8/13/20/50/100/200/500 Intelligence Engine.
 * Works completely independently of ICT.
 */
export function evaluateEmaIntelligence(
  candles: Candle[],
  periods: number[] = [8, 13, 20, 50, 100, 200, 500],
  decimals = 4
): EmaIntelligenceReport {
  if (!candles || candles.length < 15) {
    return {
      available: false,
      emas: periods.map((p) => ({
        period: p,
        value: null,
        slope: 'UNAVAILABLE',
        priceRelation: 'UNAVAILABLE',
        distancePct: null,
        pullbackRejection: 'NONE',
      })),
      alignment: 'UNAVAILABLE',
      crossovers: [],
      dynamicSupport: null,
      dynamicResistance: null,
      trendStrengthScore: 0,
      bias: 'NEUTRAL',
      summary: 'Insufficient OHLCV candles for EMA intelligence.',
    };
  }

  const closes = candles.map((c) => c.close);
  const last = candles[candles.length - 1];
  const lastClose = last.close;
  const seriesMap = new Map<number, (number | null)[]>();

  const emas: EmaSingleState[] = periods.map((period) => {
    const series = calcEmaSeriesLocal(closes, period);
    seriesMap.set(period, series);
    const val = series[series.length - 1];
    const prev = series.length >= 4 ? series[series.length - 4] : series[series.length - 2];
    if (val === null) {
      return {
        period,
        value: null,
        slope: 'UNAVAILABLE',
        priceRelation: 'UNAVAILABLE',
        distancePct: null,
        pullbackRejection: 'NONE',
      };
    }
    const distPct = val > 0 ? ((lastClose - val) / val) * 100 : 0;
    const slopePct = prev && prev > 0 ? ((val - prev) / prev) * 100 : 0;
    const slope: EmaSingleState['slope'] =
      slopePct > 0.015 ? 'RISING' : slopePct < -0.015 ? 'FALLING' : 'FLAT';
    const priceRelation: EmaSingleState['priceRelation'] =
      distPct > 0.03 ? 'ABOVE' : distPct < -0.03 ? 'BELOW' : 'AT_LEVEL';
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const upperWick = last.high - Math.max(last.open, last.close);
    const body = Math.max(Math.abs(last.close - last.open), lastClose * 0.0001);
    const touchesEma = last.low <= val * 1.0015 && last.high >= val * 0.9985;
    let pullbackRejection: EmaSingleState['pullbackRejection'] = 'NONE';
    if (touchesEma && last.close > val && lowerWick > body * 0.8) {
      pullbackRejection = 'BULLISH_BOUNCE';
    } else if (touchesEma && last.close < val && upperWick > body * 0.8) {
      pullbackRejection = 'BEARISH_REJECTION';
    }
    return {
      period,
      value: roundPx(val, decimals),
      slope,
      priceRelation,
      distancePct: Number(distPct.toFixed(3)),
      pullbackRejection,
    };
  });

  // Detect live crossovers on key pairs
  const crossovers: string[] = [];
  const checkCross = (fastP: number, slowP: number) => {
    const f = seriesMap.get(fastP);
    const s = seriesMap.get(slowP);
    if (!f || !s || f.length < 3 || s.length < 3) return;
    const fNow = f[f.length - 1];
    const sNow = s[s.length - 1];
    const fPrev = f[f.length - 2];
    const sPrev = s[s.length - 2];
    if (fNow === null || sNow === null || fPrev === null || sPrev === null) return;
    if (fPrev <= sPrev && fNow > sNow) crossovers.push(`BULLISH_CROSS_${fastP}_${slowP}`);
    else if (fPrev >= sPrev && fNow < sNow) crossovers.push(`BEARISH_CROSS_${fastP}_${slowP}`);
  };
  checkCross(8, 13);
  checkCross(8, 20);
  checkCross(20, 50);
  checkCross(50, 200);

  const valid = emas.filter((e) => e.value !== null);
  let bullPairs = 0;
  let bearPairs = 0;
  let totalPairs = 0;
  for (let i = 0; i < valid.length - 1; i++) {
    totalPairs++;
    if ((valid[i].value as number) > (valid[i + 1].value as number)) bullPairs++;
    else if ((valid[i].value as number) < (valid[i + 1].value as number)) bearPairs++;
  }
  const aboveCount = valid.filter((e) => e.priceRelation === 'ABOVE').length;
  const belowCount = valid.filter((e) => e.priceRelation === 'BELOW').length;
  const bullRatio = totalPairs > 0 ? bullPairs / totalPairs : 0;
  const bearRatio = totalPairs > 0 ? bearPairs / totalPairs : 0;

  let alignment: EmaIntelligenceReport['alignment'] = 'MIXED';
  let bias: EmaIntelligenceReport['bias'] = 'NEUTRAL';
  if (bullRatio >= 0.85 && aboveCount >= Math.ceil(valid.length * 0.7)) {
    alignment = 'STRONG_BULLISH';
    bias = 'BULLISH';
  } else if (bullRatio >= 0.65 && aboveCount >= belowCount) {
    alignment = 'BULLISH';
    bias = 'BULLISH';
  } else if (bearRatio >= 0.85 && belowCount >= Math.ceil(valid.length * 0.7)) {
    alignment = 'STRONG_BEARISH';
    bias = 'BEARISH';
  } else if (bearRatio >= 0.65 && belowCount >= aboveCount) {
    alignment = 'BEARISH';
    bias = 'BEARISH';
  }

  const belowEmas = valid.filter((e) => (e.value as number) < lastClose).map((e) => e.value as number);
  const aboveEmas = valid.filter((e) => (e.value as number) > lastClose).map((e) => e.value as number);
  const dynamicSupport = belowEmas.length > 0 ? Math.max(...belowEmas) : null;
  const dynamicResistance = aboveEmas.length > 0 ? Math.min(...aboveEmas) : null;

  const strength = Math.round(Math.max(bullRatio, bearRatio) * 70 + (Math.abs(aboveCount - belowCount) / Math.max(1, valid.length)) * 30);

  return {
    available: valid.length > 0,
    emas,
    alignment,
    crossovers,
    dynamicSupport: dynamicSupport !== null ? roundPx(dynamicSupport, decimals) : null,
    dynamicResistance: dynamicResistance !== null ? roundPx(dynamicResistance, decimals) : null,
    trendStrengthScore: Math.min(100, Math.max(0, strength)),
    bias,
    summary: `EMA ${alignment} (${valid.length}/${periods.length} active, strength ${strength}/100${crossovers.length ? `, crosses: ${crossovers.join(', ')}` : ''})`,
  };
}

function parseTfBias(raw?: string): 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE' {
  if (!raw || typeof raw !== 'string') return 'UNAVAILABLE';
  const u = raw.toUpperCase();
  if (/BULL/.test(u)) return 'BULLISH';
  if (/BEAR/.test(u)) return 'BEARISH';
  if (/RANG|NEUT|MIXED|FLAT/.test(u)) return 'NEUTRAL';
  return 'UNAVAILABLE';
}

export function buildNineTimeframeMatrix(
  mtf?: Partial<TechnicalSnapshot['mtfAlignment']> & { tf1mo?: string }
): MtfMatrixEntry[] {
  const specs: Array<{ tf: string; tier: MtfMatrixEntry['tier']; raw?: string }> = [
    { tf: '1M', tier: 'MACRO_REGIME', raw: mtf?.tf1mo },
    { tf: '1W', tier: 'MACRO_REGIME', raw: mtf?.tf1w },
    { tf: '1D', tier: 'MACRO_REGIME', raw: mtf?.tf1d },
    { tf: '4H', tier: 'STRUCTURE_SR', raw: mtf?.tf4h },
    { tf: '1H', tier: 'STRUCTURE_SR', raw: mtf?.tf1h },
    { tf: '30M', tier: 'STRUCTURE_SR', raw: mtf?.tf30m },
    { tf: '15M', tier: 'SETUP_CONFIRMATION', raw: mtf?.tf15m },
    { tf: '5M', tier: 'SETUP_CONFIRMATION', raw: mtf?.tf5m },
    { tf: '1m', tier: 'PRECISION_ENTRY', raw: mtf?.tf1m },
  ];
  return specs.map((s) => ({
    timeframe: s.tf,
    tier: s.tier,
    bias: parseTfBias(s.raw),
    detail: s.raw || 'UNAVAILABLE',
  }));
}

function buildLevels(params: {
  direction: 'BUY' | 'SELL';
  entry: number;
  slAnchor: number;
  atr: number;
  decimals: number;
  minRR: number;
}): { sl: number; tp1: number; tp2: number; tp3: number; rr: number } {
  const { direction, entry, slAnchor, atr, decimals, minRR } = params;
  const minRisk = Math.max(atr * 0.4, entry * 0.0005);
  if (direction === 'BUY') {
    const rawRisk = Math.max(entry - slAnchor, minRisk);
    const risk = Math.min(rawRisk, atr * 2.5);
    const sl = roundPx(entry - risk, decimals);
    const rrTarget = Math.max(minRR, 2.0);
    return {
      sl,
      tp1: roundPx(entry + risk * 1.2, decimals),
      tp2: roundPx(entry + risk * rrTarget, decimals),
      tp3: roundPx(entry + risk * 3.0, decimals),
      rr: Number(rrTarget.toFixed(2)),
    };
  }
  const rawRisk = Math.max(slAnchor - entry, minRisk);
  const risk = Math.min(rawRisk, atr * 2.5);
  const sl = roundPx(entry + risk, decimals);
  const rrTarget = Math.max(minRR, 2.0);
  return {
    sl,
    tp1: roundPx(entry - risk * 1.2, decimals),
    tp2: roundPx(entry - risk * rrTarget, decimals),
    tp3: roundPx(entry - risk * 3.0, decimals),
    rr: Number(rrTarget.toFixed(2)),
  };
}

export interface MultiStrategyInput {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  snapshot?: Partial<TechnicalSnapshot>;
  spreadPrice?: number | null;
  newsBlocked?: boolean;
  newsReason?: string | null;
  decimals?: number;
  assetClass?: AssetCategory;
  pipSize?: number;
  contractSize?: number;
  customStrategy?: { name: string; rules: string } | null;
  configOverride?: StrategyEngineConfig;
}

/**
 * Complete Deterministic Multi-Strategy Institutional Trading Engine.
 * Strictly separates Market Data -> Indicators -> Strategies -> Confluence -> Risk/Safety.
 * ICT is ONLY ONE optional strategy — NEVER mandatory for non-ICT strategies.
 */
export function evaluateMultiStrategyEngine(input: MultiStrategyInput): MultiStrategyDecisionOutput {
  const cfg = input.configOverride || getStrategyEngineConfig();
  const decimals = input.decimals ?? 4;
  const candles = input.candles || [];
  const last = candles[candles.length - 1];
  const price =
    last && Number.isFinite(last.close) && last.close > 0
      ? last.close
      : Number(input.snapshot?.price || 0);

  const emaIntel = evaluateEmaIntelligence(candles, cfg.emaPeriods, decimals);
  const mtfMatrix = buildNineTimeframeMatrix(input.snapshot?.mtfAlignment);

  const emptyOutput = (reason: string): MultiStrategyDecisionOutput => ({
    instrument: input.symbol,
    timeframe: input.timeframe,
    direction: emaIntel.alignment?.includes('BEAR') ? 'SELL' : 'BUY',
    entryPrice: null,
    entryZone: null,
    stopLoss: null,
    tp1: null,
    tp2: null,
    tp3: null,
    riskReward: null,
    strategyName: emaIntel.alignment?.includes('BEAR') ? 'SELL BIAS (INSUFFICIENT DATA)' : 'BUY BIAS (INSUFFICIENT DATA)',
    strategyId: null,
    buyScore: 0,
    sellScore: 0,
    supportingIndicators: [],
    conflictingIndicators: [],
    marketCondition: 'INSUFFICIENT_DATA',
    reasoning: reason,
    blockingReasons: [reason],
    emaIntelligence: emaIntel,
    mtfMatrix,
    confluenceGroups: [],
    independentStrategies: [],
    evaluatedAt: new Date().toISOString(),
    engineLayers: {
      marketDataSource: input.snapshot?.source || 'OHLCV',
      indicatorCountEvaluated: input.snapshot?.universalIndicators?.analyzedCount ?? 0,
      deterministicOnly: true,
      liveExecutionAllowed: false,
    },
  });

  if (candles.length < 25 || !Number.isFinite(price) || price <= 0) {
    return emptyOutput(`INSUFFICIENT_DATA: Need at least 25 valid OHLCV candles for ${input.symbol} ${input.timeframe}.`);
  }

  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => (Number.isFinite(c.volume) && c.volume > 0 ? c.volume : 0));
  const atr = calcAtrLast(candles, cfg.indicatorPeriods.atr) || Math.max(price * 0.002, 0.0001);
  const rsi = calcRsiLast(closes, cfg.indicatorPeriods.rsi);
  const bb = calcBollingerLast(closes, cfg.indicatorPeriods.bb, cfg.indicatorPeriods.bbStdDev);
  const macd = calcMacdLast(
    closes,
    cfg.indicatorPeriods.macdFast,
    cfg.indicatorPeriods.macdSlow,
    cfg.indicatorPeriods.macdSignal
  );
  const adxObj = calcAdxLast(candles, cfg.indicatorPeriods.adx);
  const volSma = calcSmaLast(volumes.slice(0, -1), cfg.indicatorPeriods.volumeSma);
  const lastVol = volumes[volumes.length - 1] || 0;
  const volRatio = volSma && volSma > 0 ? lastVol / volSma : input.snapshot?.volumeRatio ?? null;

  // Derive real swing Support / Resistance from recent closed candles if snapshot doesn't provide them
  const lookback = candles.slice(-Math.min(40, candles.length - 1), -1);
  const recentHigh = lookback.length > 0 ? Math.max(...lookback.map((c) => c.high)) : price + atr;
  const recentLow = lookback.length > 0 ? Math.min(...lookback.map((c) => c.low)) : price - atr;
  const supportLevels =
    input.snapshot?.structure?.supportLevels && input.snapshot.structure.supportLevels.length > 0
      ? input.snapshot.structure.supportLevels
      : [recentLow];
  const resistanceLevels =
    input.snapshot?.structure?.resistanceLevels && input.snapshot.structure.resistanceLevels.length > 0
      ? input.snapshot.structure.resistanceLevels
      : [recentHigh];
  const nearestSup = supportLevels.reduce((best, s) => (Math.abs(s - price) < Math.abs(best - price) ? s : best), supportLevels[0]);
  const nearestRes = resistanceLevels.reduce((best, r) => (Math.abs(r - price) < Math.abs(best - price) ? r : best), resistanceLevels[0]);

  const body = last.close - last.open;
  const absBody = Math.abs(body);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);
  const isBullCandle = last.close > last.open;
  const isBearCandle = last.close < last.open;
  const isBullRejection = lowerWick >= Math.max(absBody * 1.2, atr * 0.25) && last.close >= (last.high + last.low) / 2;
  const isBearRejection = upperWick >= Math.max(absBody * 1.2, atr * 0.25) && last.close <= (last.high + last.low) / 2;

  const emaByPeriod = new Map<number, EmaSingleState>();
  for (const e of emaIntel.emas) emaByPeriod.set(e.period, e);
  const ema8 = emaByPeriod.get(8)?.value ?? null;
  const ema20 = emaByPeriod.get(20)?.value ?? null;
  const ema50 = emaByPeriod.get(50)?.value ?? null;
  const ema200 = emaByPeriod.get(200)?.value ?? null;

  // Determine market condition honestly
  const adxVal = adxObj?.adx ?? null;
  const marketCondition =
    adxVal !== null && adxVal >= 25
      ? emaIntel.bias === 'BULLISH'
        ? 'TRENDING_BULLISH'
        : emaIntel.bias === 'BEARISH'
        ? 'TRENDING_BEARISH'
        : 'TRENDING_MIXED'
      : bb && bb.widthPct < 1.2
      ? 'LOW_VOLATILITY_RANGE'
      : 'RANGING_CONSOLIDATION';

  // ---------------- 8 INDEPENDENT STRATEGIES (ICT is ONLY ONE of them!) ----------------
  const strategies: StrategyEvaluationResult[] = [];

  // 1. EMA Crossover Strategy (independent of ICT)
  {
    const enabled = cfg.enabledStrategies.EMA_CROSSOVER;
    const hasBullCross = emaIntel.crossovers.some((c) => c.startsWith('BULLISH_CROSS'));
    const hasBearCross = emaIntel.crossovers.some((c) => c.startsWith('BEARISH_CROSS'));
    const bullStack = ema8 !== null && ema20 !== null && ema8 > ema20 && (ema50 === null || ema20 >= ema50) && price > ema8;
    const bearStack = ema8 !== null && ema20 !== null && ema8 < ema20 && (ema50 === null || ema20 <= ema50) && price < ema8;
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (hasBullCross || (bullStack && isBullCandle)) {
      signal = 'BUY';
      conf = hasBullCross ? 78 : 62;
      supp.push(hasBullCross ? `EMA crossover: ${emaIntel.crossovers.join(', ')}` : 'Bullish EMA alignment (8>20>=50)');
    } else if (hasBearCross || (bearStack && isBearCandle)) {
      signal = 'SELL';
      conf = hasBearCross ? 78 : 62;
      supp.push(hasBearCross ? `EMA crossover: ${emaIntel.crossovers.join(', ')}` : 'Bearish EMA alignment (8<20<=50)');
    } else {
      block.push('No confirmed EMA crossover or directional stack.');
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.min(last.low, ema20 ?? last.low) - atr * 0.25 : Math.max(last.high, ema20 ?? last.high) + atr * 0.25,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'EMA_CROSSOVER',
      strategyName: 'EMA Crossover',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.EMA_CROSSOVER,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 2. Support / Resistance Rejection Strategy (independent of ICT)
  {
    const enabled = cfg.enabledStrategies.SR_REJECTION;
    const nearSup = last.low <= nearestSup + atr * 0.35 && last.close >= nearestSup;
    const nearRes = last.high >= nearestRes - atr * 0.35 && last.close <= nearestRes;
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (nearSup && (isBullRejection || isBullCandle)) {
      signal = 'BUY';
      conf = isBullRejection ? 76 : 61;
      supp.push(`Bullish rejection off support ${roundPx(nearestSup, decimals)}`);
    } else if (nearRes && (isBearRejection || isBearCandle)) {
      signal = 'SELL';
      conf = isBearRejection ? 76 : 61;
      supp.push(`Bearish rejection off resistance ${roundPx(nearestRes, decimals)}`);
    } else {
      block.push('Price not rejecting a verified support or resistance level.');
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.min(last.low, nearestSup) - atr * 0.3 : Math.max(last.high, nearestRes) + atr * 0.3,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'SR_REJECTION',
      strategyName: 'Support/Resistance Rejection',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.SR_REJECTION,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 3. Volume Breakout Strategy (independent of ICT)
  {
    const enabled = cfg.enabledStrategies.VOLUME_BREAKOUT;
    const prevLook = candles.slice(-21, -1);
    const rangeHigh = prevLook.length > 0 ? Math.max(...prevLook.map((c) => c.high)) : recentHigh;
    const rangeLow = prevLook.length > 0 ? Math.min(...prevLook.map((c) => c.low)) : recentLow;
    const highVol = volRatio !== null && volRatio >= 1.35;
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (last.close > rangeHigh && highVol) {
      signal = 'BUY';
      conf = 79;
      supp.push(`Bullish close above ${roundPx(rangeHigh, decimals)} with ${volRatio?.toFixed(2)}x volume`);
    } else if (last.close < rangeLow && highVol) {
      signal = 'SELL';
      conf = 79;
      supp.push(`Bearish close below ${roundPx(rangeLow, decimals)} with ${volRatio?.toFixed(2)}x volume`);
    } else {
      block.push(highVol ? 'No range breakout close.' : `Volume ratio (${volRatio?.toFixed(2) ?? 'N/A'}x) below 1.35x breakout confirmation.`);
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? rangeHigh - atr * 0.6 : rangeLow + atr * 0.6,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'VOLUME_BREAKOUT',
      strategyName: 'Volume Breakout',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.VOLUME_BREAKOUT,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 4. Breakout & Retest Strategy (independent of ICT)
  {
    const enabled = cfg.enabledStrategies.BREAKOUT_RETEST;
    const prior = candles.slice(-26, -6);
    const brokenHigh = prior.length > 0 ? Math.max(...prior.map((c) => c.high)) : null;
    const brokenLow = prior.length > 0 ? Math.min(...prior.map((c) => c.low)) : null;
    const recent5 = candles.slice(-6, -1);
    const bullBreak = brokenHigh !== null && recent5.some((c) => c.close > brokenHigh);
    const bearBreak = brokenLow !== null && recent5.some((c) => c.close < brokenLow);
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (bullBreak && brokenHigh !== null && last.low <= brokenHigh + atr * 0.35 && last.close > brokenHigh && isBullCandle) {
      signal = 'BUY';
      conf = 80;
      supp.push(`Breakout & bullish retest hold above ${roundPx(brokenHigh, decimals)}`);
    } else if (bearBreak && brokenLow !== null && last.high >= brokenLow - atr * 0.35 && last.close < brokenLow && isBearCandle) {
      signal = 'SELL';
      conf = 80;
      supp.push(`Breakdown & bearish retest hold below ${roundPx(brokenLow, decimals)}`);
    } else {
      block.push('No confirmed breakout + retest hold on latest closed bar.');
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? (brokenHigh ?? last.low) - atr * 0.45 : (brokenLow ?? last.high) + atr * 0.45,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'BREAKOUT_RETEST',
      strategyName: 'Breakout & Retest',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.BREAKOUT_RETEST,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 5. Trend Continuation Strategy (independent of ICT)
  {
    const enabled = cfg.enabledStrategies.TREND_CONTINUATION;
    const ema20State = emaByPeriod.get(20);
    const strongBull =
      (emaIntel.alignment === 'BULLISH' || emaIntel.alignment === 'STRONG_BULLISH') &&
      ema20 !== null &&
      (ema20State?.pullbackRejection === 'BULLISH_BOUNCE' || (last.low <= ema20 + atr * 0.3 && last.close > ema20 && isBullCandle));
    const strongBear =
      (emaIntel.alignment === 'BEARISH' || emaIntel.alignment === 'STRONG_BEARISH') &&
      ema20 !== null &&
      (ema20State?.pullbackRejection === 'BEARISH_REJECTION' || (last.high >= ema20 - atr * 0.3 && last.close < ema20 && isBearCandle));
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (strongBull) {
      signal = 'BUY';
      conf = 74;
      supp.push(`Bullish trend continuation pullback off EMA20 (${roundPx(ema20 as number, decimals)})`);
    } else if (strongBear) {
      signal = 'SELL';
      conf = 74;
      supp.push(`Bearish trend continuation pullback off EMA20 (${roundPx(ema20 as number, decimals)})`);
    } else {
      block.push('No confirmed EMA20 pullback in an established trend.');
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.min(last.low, (ema20 as number) - atr * 0.4) : Math.max(last.high, (ema20 as number) + atr * 0.4),
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'TREND_CONTINUATION',
      strategyName: 'Trend Continuation',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.TREND_CONTINUATION,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 6. Mean Reversion Strategy (independent of ICT)
  {
    const enabled = cfg.enabledStrategies.MEAN_REVERSION;
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    const trendNotRunaway = adxVal === null || adxVal < 38;
    if (trendNotRunaway && bb && rsi !== null) {
      if (bb.zScore <= -1.7 && rsi <= 34 && (isBullCandle || isBullRejection)) {
        signal = 'BUY';
        conf = 72;
        supp.push(`Oversold mean reversion (BB z=${bb.zScore.toFixed(2)}, RSI=${rsi.toFixed(1)})`);
      } else if (bb.zScore >= 1.7 && rsi >= 66 && (isBearCandle || isBearRejection)) {
        signal = 'SELL';
        conf = 72;
        supp.push(`Overbought mean reversion (BB z=${bb.zScore.toFixed(2)}, RSI=${rsi.toFixed(1)})`);
      } else {
        block.push('Price within normal deviation band.');
      }
    } else {
      block.push(trendNotRunaway ? 'Insufficient Bollinger/RSI data.' : `Strong trend (ADX ${adxVal?.toFixed(1)}) blocks counter-trend mean reversion.`);
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? last.low - atr * 0.4 : last.high + atr * 0.4,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'MEAN_REVERSION',
      strategyName: 'Mean Reversion',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.MEAN_REVERSION,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 7. Momentum Strategy (MACD + RSI + DMI/ADX — independent of ICT)
  {
    const enabled = cfg.enabledStrategies.MOMENTUM;
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    const bullMacd = macd && macd.histogram > 0 && macd.histogram >= macd.prevHistogram;
    const bearMacd = macd && macd.histogram < 0 && macd.histogram <= macd.prevHistogram;
    const bullRsi = rsi !== null && rsi >= 52 && rsi <= 74;
    const bearRsi = rsi !== null && rsi <= 48 && rsi >= 26;
    const bullDmi = !adxObj || adxObj.plusDi > adxObj.minusDi;
    const bearDmi = !adxObj || adxObj.minusDi > adxObj.plusDi;
    if (bullMacd && bullRsi && bullDmi && isBullCandle) {
      signal = 'BUY';
      conf = 75;
      supp.push(`Bullish momentum (MACD hist rising, RSI=${rsi?.toFixed(1)}, +DI>-DI)`);
    } else if (bearMacd && bearRsi && bearDmi && isBearCandle) {
      signal = 'SELL';
      conf = 75;
      supp.push(`Bearish momentum (MACD hist falling, RSI=${rsi?.toFixed(1)}, -DI>+DI)`);
    } else {
      block.push('MACD/RSI/DMI momentum not aligned.');
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? last.low - atr * 0.5 : last.high + atr * 0.5,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'MOMENTUM',
      strategyName: 'Momentum',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.MOMENTUM,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 8. ICT / SMC Strategy (strictly ONE optional strategy — never mandatory!)
  {
    const enabled = cfg.enabledStrategies.ICT_SMC;
    const st = input.snapshot?.structure;
    const bos = String(st?.bos || '').toUpperCase();
    const choch = String(st?.choch || '').toUpperCase();
    const zone = st?.dealingRange?.zone || input.snapshot?.ictTelemetry?.dealingRangeZone;
    const hasOb = Boolean(st?.orderBlocks && st.orderBlocks.length > 0);
    const hasFvg = Boolean(st?.fvgZones && st.fvgZones.length > 0);
    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (st && st.trend === 'BULLISH' && (/BULL/.test(bos) || /BULL/.test(choch)) && (zone === 'DISCOUNT' || hasOb || hasFvg)) {
      signal = 'BUY';
      conf = 74;
      supp.push(`Bullish ICT structure (BOS=${st.bos || 'N/A'}, Zone=${zone || 'N/A'})`);
    } else if (st && st.trend === 'BEARISH' && (/BEAR/.test(bos) || /BEAR/.test(choch)) && (zone === 'PREMIUM' || hasOb || hasFvg)) {
      signal = 'SELL';
      conf = 74;
      supp.push(`Bearish ICT structure (BOS=${st.bos || 'N/A'}, Zone=${zone || 'N/A'})`);
    } else {
      block.push('No verified ICT OB/FVG/BOS alignment in current snapshot (optional — does not block non-ICT strategies).');
    }
    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.min(last.low, nearestSup) - atr * 0.3 : Math.max(last.high, nearestRes) + atr * 0.3,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'ICT_SMC',
      strategyName: 'ICT / SMC',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.ICT_SMC,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 9. Bollinger 6-Setup Strategy (Squeeze Breakout, Mean-Reversion Band Bounce/Reject, Mid-Band Pullback)
  {
    const enabled = cfg.enabledStrategies.BOLLINGER_SETUP ?? true;
    const prev = candles[candles.length - 2];
    const isSqueezeBreakoutBull = Boolean(bb && bb.widthPct <= 2.4 && prev && prev.close <= bb.upper && last.close > bb.upper * 0.998 && isBullCandle);
    const isSqueezeBreakoutBear = Boolean(bb && bb.widthPct <= 2.4 && prev && prev.close >= bb.lower && last.close < bb.lower * 1.002 && isBearCandle);
    const isLowerBandReclaim = Boolean(bb && last.low <= bb.lower && last.close > bb.lower && (isBullCandle || isBullRejection) && (rsi === null || rsi <= 42));
    const isUpperBandReject = Boolean(bb && last.high >= bb.upper && last.close < bb.upper && (isBearCandle || isBearRejection) && (rsi === null || rsi >= 58));
    const isMidPullbackBull = Boolean(bb && emaIntel.bias === 'BULLISH' && Math.abs(last.low - bb.middle) <= atr * 0.5 && isBullCandle && last.close > bb.middle);
    const isMidPullbackBear = Boolean(bb && emaIntel.bias === 'BEARISH' && Math.abs(last.high - bb.middle) <= atr * 0.5 && isBearCandle && last.close < bb.middle);

    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];

    if (isSqueezeBreakoutBull || isLowerBandReclaim || isMidPullbackBull) {
      signal = 'BUY';
      conf = isSqueezeBreakoutBull ? 76 : isLowerBandReclaim ? 72 : 67;
      supp.push(
        isSqueezeBreakoutBull
          ? `Bollinger Squeeze Bullish Expansion (width ${bb?.widthPct.toFixed(2)}%)`
          : isLowerBandReclaim
          ? `Lower Bollinger Band Rejection/Reclaim (z=${bb?.zScore.toFixed(2)})`
          : 'Bollinger Middle-Band Bullish Continuation Pullback'
      );
    } else if (isSqueezeBreakoutBear || isUpperBandReject || isMidPullbackBear) {
      signal = 'SELL';
      conf = isSqueezeBreakoutBear ? 76 : isUpperBandReject ? 72 : 67;
      supp.push(
        isSqueezeBreakoutBear
          ? `Bollinger Squeeze Bearish Expansion (width ${bb?.widthPct.toFixed(2)}%)`
          : isUpperBandReject
          ? `Upper Bollinger Band Rejection (z=${bb?.zScore.toFixed(2)})`
          : 'Bollinger Middle-Band Bearish Continuation Pullback'
      );
    } else {
      block.push('Price mid-band neutral inside Bollinger envelope.');
    }

    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.min(last.low, bb?.lower ?? last.low) - atr * 0.2 : Math.max(last.high, bb?.upper ?? last.high) + atr * 0.2,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'BOLLINGER_SETUP',
      strategyName: 'Bollinger 6-Setup',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.BOLLINGER_SETUP ?? 1.0,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 10. VWAP Mean-Reversion & Reclaim Strategy
  const vwapObj = calcVwapLast(candles, 32);
  {
    const enabled = cfg.enabledStrategies.VWAP_MEAN_REV ?? true;
    const prev = candles[candles.length - 2];
    const vwapBullReclaim = Boolean(vwapObj && prev && prev.close <= vwapObj.vwap && last.close > vwapObj.vwap && isBullCandle);
    const vwapLowerBandBounce = Boolean(vwapObj && vwapObj.zScore <= -1.35 && (isBullCandle || isBullRejection));
    const vwapBearReject = Boolean(vwapObj && prev && prev.close >= vwapObj.vwap && last.close < vwapObj.vwap && isBearCandle);
    const vwapUpperBandFade = Boolean(vwapObj && vwapObj.zScore >= 1.35 && (isBearCandle || isBearRejection));

    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (vwapBullReclaim || vwapLowerBandBounce) {
      signal = 'BUY';
      conf = vwapLowerBandBounce && vwapBullReclaim ? 77 : 68;
      supp.push(
        vwapLowerBandBounce
          ? `VWAP -1.5σ/-2σ Oversold Reclaim (z=${vwapObj?.zScore.toFixed(2)}, VWAP=${roundPx(vwapObj!.vwap, decimals)})`
          : `Price reclaimed rolling VWAP (${roundPx(vwapObj!.vwap, decimals)})`
      );
    } else if (vwapBearReject || vwapUpperBandFade) {
      signal = 'SELL';
      conf = vwapUpperBandFade && vwapBearReject ? 77 : 68;
      supp.push(
        vwapUpperBandFade
          ? `VWAP +1.5σ/+2σ Overbought Rejection (z=${vwapObj?.zScore.toFixed(2)}, VWAP=${roundPx(vwapObj!.vwap, decimals)})`
          : `Price rejected below rolling VWAP (${roundPx(vwapObj!.vwap, decimals)})`
      );
    } else {
      block.push('Price trading within fair-value equilibrium around VWAP.');
    }

    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.min(last.low, vwapObj?.lower2 ?? last.low) - atr * 0.25 : Math.max(last.high, vwapObj?.upper2 ?? last.high) + atr * 0.25,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'VWAP_MEAN_REV',
      strategyName: 'VWAP Mean-Rev & Reclaim',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.VWAP_MEAN_REV ?? 0.95,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 11. ATR Volatility Expansion Breakout Strategy
  {
    const enabled = cfg.enabledStrategies.ATR_BREAKOUT ?? true;
    const rangeBars = candles.slice(-Math.min(18, candles.length - 1), -1);
    const donchianHigh = rangeBars.length > 0 ? Math.max(...rangeBars.map((c) => c.high)) : recentHigh;
    const donchianLow = rangeBars.length > 0 ? Math.min(...rangeBars.map((c) => c.low)) : recentLow;
    const barRange = last.high - last.low;
    const expansionRatio = atr > 0 ? barRange / atr : 1;
    const closeStrongBull = last.close > donchianHigh && absBody >= atr * 0.75 && isBullCandle && expansionRatio >= 1.2;
    const closeStrongBear = last.close < donchianLow && absBody >= atr * 0.75 && isBearCandle && expansionRatio >= 1.2;

    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (closeStrongBull && (volRatio === null || volRatio >= 1.05)) {
      signal = 'BUY';
      conf = volRatio && volRatio >= 1.35 ? 80 : 71;
      supp.push(`ATR Volatility Expansion Breakout above ${roundPx(donchianHigh, decimals)} (${expansionRatio.toFixed(2)}x ATR)`);
    } else if (closeStrongBear && (volRatio === null || volRatio >= 1.05)) {
      signal = 'SELL';
      conf = volRatio && volRatio >= 1.35 ? 80 : 71;
      supp.push(`ATR Volatility Expansion Breakdown below ${roundPx(donchianLow, decimals)} (${expansionRatio.toFixed(2)}x ATR)`);
    } else {
      block.push('No confirmed ATR volatility expansion breakout beyond Donchian channel.');
    }

    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.max(last.low, donchianHigh - atr * 0.85) : Math.min(last.high, donchianLow + atr * 0.85),
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'ATR_BREAKOUT',
      strategyName: 'ATR Volatility Breakout',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.ATR_BREAKOUT ?? 1.0,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // 12. Wyckoff Accumulation / Distribution (Spring / Upthrust & SOS / SOW)
  {
    const enabled = cfg.enabledStrategies.WYCKOFF_STRUCTURE ?? true;
    const wySlice = candles.slice(-Math.min(30, candles.length - 2), -2);
    const rangeCeiling = wySlice.length > 0 ? Math.max(...wySlice.map((c) => c.high)) : recentHigh;
    const rangeFloor = wySlice.length > 0 ? Math.min(...wySlice.map((c) => c.low)) : recentLow;
    const prevBar = candles[candles.length - 2];
    const wyckoffSpring = Boolean(
      prevBar &&
        ((prevBar.low < rangeFloor && last.close > rangeFloor) || (last.low < rangeFloor && last.close > rangeFloor)) &&
        isBullCandle
    );
    const wyckoffUtad = Boolean(
      prevBar &&
        ((prevBar.high > rangeCeiling && last.close < rangeCeiling) || (last.high > rangeCeiling && last.close < rangeCeiling)) &&
        isBearCandle
    );
    const wyckoffSos = Boolean(last.close > rangeCeiling && prevBar && prevBar.close > rangeCeiling * 0.998 && isBullCandle && (volRatio === null || volRatio >= 1.15));
    const wyckoffSow = Boolean(last.close < rangeFloor && prevBar && prevBar.close < rangeFloor * 1.002 && isBearCandle && (volRatio === null || volRatio >= 1.15));

    let signal: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
    let conf = 0;
    const supp: string[] = [];
    const block: string[] = [];
    if (wyckoffSpring || wyckoffSos) {
      signal = 'BUY';
      conf = wyckoffSpring ? 78 : 70;
      supp.push(
        wyckoffSpring
          ? `Wyckoff Spring Reclaim above range floor ${roundPx(rangeFloor, decimals)}`
          : `Wyckoff Sign-of-Strength (SOS) markup above ${roundPx(rangeCeiling, decimals)}`
      );
    } else if (wyckoffUtad || wyckoffSow) {
      signal = 'SELL';
      conf = wyckoffUtad ? 78 : 70;
      supp.push(
        wyckoffUtad
          ? `Wyckoff Upthrust-After-Distribution (UTAD) below ${roundPx(rangeCeiling, decimals)}`
          : `Wyckoff Sign-of-Weakness (SOW) markdown below ${roundPx(rangeFloor, decimals)}`
      );
    } else {
      block.push('No Wyckoff Spring, UTAD, SOS, or SOW structural phase transition.');
    }

    const lv =
      signal !== 'NEUTRAL'
        ? buildLevels({
            direction: signal,
            entry: price,
            slAnchor: signal === 'BUY' ? Math.min(last.low, prevBar?.low ?? last.low, rangeFloor) - atr * 0.25 : Math.max(last.high, prevBar?.high ?? last.high, rangeCeiling) + atr * 0.25,
            atr,
            decimals,
            minRR: cfg.minRiskReward,
          })
        : null;
    strategies.push({
      strategyId: 'WYCKOFF_STRUCTURE',
      strategyName: 'Wyckoff Spring / UTAD',
      enabled,
      signal,
      confidence: conf,
      entryConfirmed: signal !== 'NEUTRAL',
      weight: cfg.strategyWeights.WYCKOFF_STRUCTURE ?? 1.05,
      suggestedEntry: lv ? roundPx(price, decimals) : null,
      suggestedStopLoss: lv?.sl ?? null,
      suggestedTp1: lv?.tp1 ?? null,
      suggestedTp2: lv?.tp2 ?? null,
      suggestedTp3: lv?.tp3 ?? null,
      riskReward: lv?.rr ?? null,
      supportingReasons: supp,
      blockingReasons: block,
    });
  }

  // Optional Trader Custom Strategy Deterministic Evaluator
  let customStrategyResult: MultiStrategyDecisionOutput['customStrategyResult'] = undefined;
  if (input.customStrategy && input.customStrategy.rules.trim()) {
    const rText = input.customStrategy.rules.toLowerCase();
    const wantsEma = /ema|ma/.test(rText);
    const wantsRsi = /rsi/.test(rText);
    const wantsSr = /support|resistance|s\/r|zone|supply|demand/.test(rText);
    const wantsBb = /bollinger|bb/.test(rText);
    const wantsVwap = /vwap/.test(rText);
    const wantsIct = /ict|order block|ob|fvg|sweep|liquidity|bos|choch/.test(rText);

    let cBull = 0;
    let cBear = 0;
    const cReasons: string[] = [];
    if (!wantsEma || emaIntel.bias !== 'NEUTRAL') {
      if (emaIntel.bias === 'BULLISH') {
        cBull += 1;
        cReasons.push(`EMA ${emaIntel.alignment}`);
      } else if (emaIntel.bias === 'BEARISH') {
        cBear += 1;
        cReasons.push(`EMA ${emaIntel.alignment}`);
      }
    }
    if (wantsRsi && rsi !== null) {
      if (rsi < 40 || (rsi > 50 && rsi < 70 && emaIntel.bias === 'BULLISH')) {
        cBull += 1;
        cReasons.push(`RSI ${rsi.toFixed(1)} Bull`);
      }
      if (rsi > 60 || (rsi < 50 && rsi > 30 && emaIntel.bias === 'BEARISH')) {
        cBear += 1;
        cReasons.push(`RSI ${rsi.toFixed(1)} Bear`);
      }
    }
    if (wantsSr) {
      const srSig = strategies.find((s) => s.strategyId === 'SR_REJECTION');
      if (srSig?.signal === 'BUY') { cBull += 1; cReasons.push('S/R Support Rejection'); }
      if (srSig?.signal === 'SELL') { cBear += 1; cReasons.push('S/R Resistance Rejection'); }
    }
    if (wantsBb) {
      const bbSig = strategies.find((s) => s.strategyId === 'BOLLINGER_SETUP');
      if (bbSig?.signal === 'BUY') { cBull += 1; cReasons.push('Bollinger Bull Setup'); }
      if (bbSig?.signal === 'SELL') { cBear += 1; cReasons.push('Bollinger Bear Setup'); }
    }
    if (wantsVwap) {
      const vwSig = strategies.find((s) => s.strategyId === 'VWAP_MEAN_REV');
      if (vwSig?.signal === 'BUY') { cBull += 1; cReasons.push('VWAP Bull Reclaim'); }
      if (vwSig?.signal === 'SELL') { cBear += 1; cReasons.push('VWAP Bear Rejection'); }
    }
    if (wantsIct) {
      const ictSig = strategies.find((s) => s.strategyId === 'ICT_SMC');
      if (ictSig?.signal === 'BUY') { cBull += 1; cReasons.push('ICT Bull Alignment'); }
      if (ictSig?.signal === 'SELL') { cBear += 1; cReasons.push('ICT Bear Alignment'); }
    }
    if (isBullCandle) cBull += 0.5;
    if (isBearCandle) cBear += 0.5;

    const cSig: 'BUY' | 'SELL' | 'NEUTRAL' =
      cBull >= 2 && cBull > cBear + 0.5 && isBullCandle ? 'BUY' : cBear >= 2 && cBear > cBull + 0.5 && isBearCandle ? 'SELL' : 'NEUTRAL';
    customStrategyResult = {
      applied: true,
      name: input.customStrategy.name,
      signal: cSig,
      confidence: cSig !== 'NEUTRAL' ? 76 : 40,
      rationale: cReasons.length > 0 ? cReasons.join(' + ') : `Custom rules for "${input.customStrategy.name}" not satisfied on current candle.`,
    };
  }

  // ---------------- 12 CORRELATION-DEDUPED CONFLUENCE GROUPS ----------------
  const mkGroup = (
    groupId: ConfluenceGroupId,
    label: string,
    buyRaw: number,
    sellRaw: number,
    detail: string,
    unavailable = false
  ): ConfluenceGroupScore => ({
    groupId,
    label,
    enabled: cfg.enabledGroups[groupId],
    weight: cfg.groupWeights[groupId],
    buyContribution: Math.max(0, Math.min(100, Math.round(buyRaw))),
    sellContribution: Math.max(0, Math.min(100, Math.round(sellRaw))),
    bias: unavailable ? 'UNAVAILABLE' : buyRaw > sellRaw + 10 ? 'BULLISH' : sellRaw > buyRaw + 10 ? 'BEARISH' : 'NEUTRAL',
    detail,
  });

  const mtfBull = mtfMatrix.filter((m) => m.bias === 'BULLISH').length;
  const mtfBear = mtfMatrix.filter((m) => m.bias === 'BEARISH').length;
  const mtfValid = mtfMatrix.filter((m) => m.bias !== 'UNAVAILABLE').length;
  const sentAvail = Boolean(input.snapshot?.sentimentAnalysis?.available);
  const sentScore = sentAvail ? input.snapshot!.sentimentAnalysis!.score : 50;
  const structTrend = input.snapshot?.structure?.trend;

  const confluenceGroups: ConfluenceGroupScore[] = [
    mkGroup(
      'TREND',
      'Trend Regime',
      emaIntel.bias === 'BULLISH' ? emaIntel.trendStrengthScore : 15,
      emaIntel.bias === 'BEARISH' ? emaIntel.trendStrengthScore : 15,
      marketCondition
    ),
    mkGroup(
      'SUPPORT_RESISTANCE',
      'Support & Resistance',
      price <= nearestSup + atr * 0.6 ? 78 : 25,
      price >= nearestRes - atr * 0.6 ? 78 : 25,
      `Sup=${roundPx(nearestSup, decimals)} | Res=${roundPx(nearestRes, decimals)}`
    ),
    mkGroup(
      'EMA_ALIGNMENT',
      'EMA Alignment (8-500)',
      emaIntel.bias === 'BULLISH' ? emaIntel.trendStrengthScore : ema200 && price > ema200 ? 45 : 15,
      emaIntel.bias === 'BEARISH' ? emaIntel.trendStrengthScore : ema200 && price < ema200 ? 45 : 15,
      emaIntel.summary
    ),
    mkGroup(
      'VOLUME',
      'Volume Participation',
      volRatio !== null && volRatio >= 1.2 && isBullCandle ? 80 : volRatio !== null && volRatio >= 1.0 && isBullCandle ? 50 : 20,
      volRatio !== null && volRatio >= 1.2 && isBearCandle ? 80 : volRatio !== null && volRatio >= 1.0 && isBearCandle ? 50 : 20,
      volRatio !== null ? `Vol Ratio=${volRatio.toFixed(2)}x` : 'Volume feed unavailable',
      volRatio === null
    ),
    mkGroup(
      'MOMENTUM',
      'Momentum (MACD/RSI/ADX)',
      (macd && macd.histogram > 0 ? 45 : 0) + (rsi !== null && rsi > 52 ? 40 : 0) + (adxObj && adxObj.plusDi > adxObj.minusDi ? 15 : 0),
      (macd && macd.histogram < 0 ? 45 : 0) + (rsi !== null && rsi < 48 ? 40 : 0) + (adxObj && adxObj.minusDi > adxObj.plusDi ? 15 : 0),
      `RSI=${rsi?.toFixed(1) ?? 'N/A'} | ADX=${adxObj?.adx.toFixed(1) ?? 'N/A'}`
    ),
    mkGroup(
      'PRICE_ACTION',
      'Price Action & Candles',
      isBullRejection ? 85 : isBullCandle ? 60 : 15,
      isBearRejection ? 85 : isBearCandle ? 60 : 15,
      isBullRejection ? 'Bullish rejection wick' : isBearRejection ? 'Bearish rejection wick' : isBullCandle ? 'Bullish close' : 'Bearish close'
    ),
    mkGroup(
      'MARKET_STRUCTURE',
      'Market Structure',
      structTrend === 'BULLISH' ? 80 : last.close > recentHigh ? 75 : 20,
      structTrend === 'BEARISH' ? 80 : last.close < recentLow ? 75 : 20,
      structTrend ? `Trend=${structTrend}` : 'Derived from candle structure'
    ),
    mkGroup(
      'VOLATILITY',
      'Volatility Regime',
      bb && bb.zScore <= -1.2 ? 65 : 35,
      bb && bb.zScore >= 1.2 ? 65 : 35,
      bb ? `BB width=${bb.widthPct.toFixed(2)}%, z=${bb.zScore.toFixed(2)}` : 'ATR baseline'
    ),
    mkGroup(
      'ORDER_FLOW',
      'Order Flow / Delta',
      input.snapshot?.universalIndicators?.dominantBias === 'BULLISH' ? input.snapshot.universalIndicators.dedupedScore : 30,
      input.snapshot?.universalIndicators?.dominantBias === 'BEARISH' ? input.snapshot.universalIndicators.dedupedScore : 30,
      input.snapshot?.universalIndicators
        ? `${input.snapshot.universalIndicators.analyzedCount} indicators: ${input.snapshot.universalIndicators.dominantBias}`
        : 'Live order flow feed optional',
      !input.snapshot?.universalIndicators
    ),
    mkGroup(
      'ICT_SMC',
      'ICT / SMC (Optional)',
      strategies.find((s) => s.strategyId === 'ICT_SMC')?.signal === 'BUY' ? 80 : 20,
      strategies.find((s) => s.strategyId === 'ICT_SMC')?.signal === 'SELL' ? 80 : 20,
      strategies.find((s) => s.strategyId === 'ICT_SMC')?.supportingReasons[0] || 'No active ICT setup (optional)'
    ),
    mkGroup(
      'MTF_ALIGNMENT',
      'Multi-Timeframe Matrix',
      mtfValid > 0 ? Math.round((mtfBull / mtfValid) * 100) : 50,
      mtfValid > 0 ? Math.round((mtfBear / mtfValid) * 100) : 50,
      mtfValid > 0 ? `${mtfBull} Bull / ${mtfBear} Bear across ${mtfValid} TFs` : 'Single-TF evaluation',
      mtfValid === 0
    ),
    mkGroup(
      'NEWS_SENTIMENT',
      'News & Sentiment',
      sentAvail && typeof sentScore === 'number' ? sentScore : 50,
      sentAvail && typeof sentScore === 'number' ? 100 - sentScore : 50,
      input.newsBlocked ? `BLOCKED: ${input.newsReason || 'High-impact news'}` : sentAvail && typeof sentScore === 'number' ? `Sentiment ${sentScore}/100` : 'Sentiment unavailable',
      (!sentAvail || typeof sentScore !== 'number') && !input.newsBlocked
    ),
  ];

  // Weighted separate BUY and SELL scores (skip disabled and UNAVAILABLE groups honestly)
  let totalWeight = 0;
  let buySum = 0;
  let sellSum = 0;
  for (const g of confluenceGroups) {
    if (!g.enabled || g.weight <= 0 || g.bias === 'UNAVAILABLE') continue;
    totalWeight += g.weight;
    buySum += g.buyContribution * g.weight;
    sellSum += g.sellContribution * g.weight;
  }
  const buyScore = totalWeight > 0 ? Math.round(buySum / totalWeight) : 0;
  const sellScore = totalWeight > 0 ? Math.round(sellSum / totalWeight) : 0;

  const activeBuyStrategies = strategies.filter((s) => s.enabled && s.signal === 'BUY' && s.entryConfirmed);
  const activeSellStrategies = strategies.filter((s) => s.enabled && s.signal === 'SELL' && s.entryConfirmed);

  const hardBlockingReasons: string[] = [];
  const waitReasons: string[] = [];

  // Hard safety gates (news, spread, dead chop, optional ICT lock)
  const spreadRatio =
    typeof input.spreadPrice === 'number' && input.spreadPrice > 0 && atr > 0
      ? input.spreadPrice / atr
      : 0;
  if (cfg.newsLockoutEnabled && input.newsBlocked) {
    hardBlockingReasons.push(`High-impact news restriction: ${input.newsReason || 'Active news window'}`);
  }
  if (spreadRatio > cfg.maxSpreadAtrRatio) {
    hardBlockingReasons.push(`Spread too wide (${(spreadRatio * 100).toFixed(1)}% of ATR > max ${(cfg.maxSpreadAtrRatio * 100).toFixed(0)}%)`);
  }
  const deadChop = Boolean(adxVal !== null && adxVal < 13 && bb && bb.widthPct < 0.75);
  if (deadChop) {
    hardBlockingReasons.push(`Dead-chop / flat market (ADX=${adxVal?.toFixed(1)}, BB width=${bb?.widthPct.toFixed(2)}%)`);
  }
  const ictTriggered = strategies.find((s) => s.strategyId === 'ICT_SMC')?.signal !== 'NEUTRAL';
  if (cfg.requireIctForAllStrategies && !ictTriggered) {
    hardBlockingReasons.push('Admin policy requires ICT/SMC confirmation for all trades.');
  }

  // Global BUY/SELL engine: always emit dominant BUY or SELL direction.
  // Unconfirmed setups and hard safety blocks stay explicitly recorded in blockingReasons / waitReasons.
  const dominantBiasDir: 'BUY' | 'SELL' =
    buyScore > sellScore
      ? 'BUY'
      : sellScore > buyScore
      ? 'SELL'
      : emaIntel.alignment?.includes('BEAR')
      ? 'SELL'
      : 'BUY';
  let direction: 'BUY' | 'SELL' = dominantBiasDir;
  let chosen: StrategyEvaluationResult | null = null;
  let isConfirmedExecution = false;

  const pickBest = (list: StrategyEvaluationResult[]) =>
    list.sort((a, b) => b.confidence * b.weight - a.confidence * a.weight)[0] || null;

  const allBuyStrategies = strategies.filter((s) => s.enabled && s.signal === 'BUY');
  const allSellStrategies = strategies.filter((s) => s.enabled && s.signal === 'SELL');

  if (activeBuyStrategies.length > 0 || activeSellStrategies.length > 0) {
    // Pick strongest confirmed strategy opportunity regardless of fixed score threshold or opposing strategy.
    // Conflicting BUY vs SELL evidence is reported clearly in conflictingIndicators instead of hiding the setup.
    const bestBuy = pickBest([...activeBuyStrategies]);
    const bestSell = pickBest([...activeSellStrategies]);
    const buyStrength = buyScore + (bestBuy ? bestBuy.confidence * 0.25 : 0);
    const sellStrength = sellScore + (bestSell ? bestSell.confidence * 0.25 : 0);
    if (bestBuy && (!bestSell || buyStrength >= sellStrength)) {
      direction = 'BUY';
      chosen = bestBuy;
      isConfirmedExecution = hardBlockingReasons.length === 0;
      if (bestSell) {
        waitReasons.push(
          `Conflicting SELL strategy active (${activeSellStrategies.map((s) => s.strategyName).join(', ')}) — review both sides before executing.`
        );
      }
      if (buyScore < cfg.buyThreshold) {
        waitReasons.push(
          `Informational: BUY score ${buyScore}/100 is below reference tier ${cfg.buyThreshold} (setup surfaced for trader review).`
        );
      }
    } else if (bestSell) {
      direction = 'SELL';
      chosen = bestSell;
      isConfirmedExecution = hardBlockingReasons.length === 0;
      if (bestBuy) {
        waitReasons.push(
          `Conflicting BUY strategy active (${activeBuyStrategies.map((s) => s.strategyName).join(', ')}) — review both sides before executing.`
        );
      }
      if (sellScore < cfg.sellThreshold) {
        waitReasons.push(
          `Informational: SELL score ${sellScore}/100 is below reference tier ${cfg.sellThreshold} (setup surfaced for trader review).`
        );
      }
    }
  } else if (allBuyStrategies.length > 0 || allSellStrategies.length > 0) {
    // Developing / unconfirmed strategy signal — surface clearly with its developing warning rather than hiding direction
    const bestBuy = pickBest([...allBuyStrategies]);
    const bestSell = pickBest([...allSellStrategies]);
    if (bestBuy && (!bestSell || buyScore >= sellScore)) {
      direction = 'BUY';
      chosen = bestBuy;
      waitReasons.push(
        `Developing BUY setup from ${bestBuy.strategyName} (BUY=${buyScore} vs SELL=${sellScore}) — entry confirmation pending.`
      );
    } else if (bestSell) {
      direction = 'SELL';
      chosen = bestSell;
      waitReasons.push(
        `Developing SELL setup from ${bestSell.strategyName} (SELL=${sellScore} vs BUY=${buyScore}) — entry confirmation pending.`
      );
    }
  } else {
    direction = dominantBiasDir;
    if (hardBlockingReasons.length > 0) {
      waitReasons.push(
        `Directional bias is ${direction} (BUY=${buyScore} vs SELL=${sellScore}) — execution blocked by active safety gate(s).`
      );
    } else {
      waitReasons.push(
        `Directional bias leaning ${direction === 'BUY' ? 'BULLISH' : 'BEARISH'} (BUY=${buyScore} vs SELL=${sellScore}) — awaiting confirmed strategy trigger.`
      );
    }
  }

  const blockingReasons = [...hardBlockingReasons, ...waitReasons];
  const supportingIndicators: string[] = [];
  const conflictingIndicators: string[] = [];
  const waitingStrategies = strategies
    .filter((s) => s.enabled && (s.signal === 'NEUTRAL' || !s.entryConfirmed))
    .map((s) => (s.signal !== 'NEUTRAL' ? `${s.strategyName} (${s.signal} pending)` : s.strategyName));

  for (const s of strategies) {
    if (!s.enabled) continue;
    if (s.signal === 'BUY') {
      (direction === 'SELL' ? conflictingIndicators : supportingIndicators).push(`${s.strategyName}: BUY (${s.confidence}%)`);
    } else if (s.signal === 'SELL') {
      (direction === 'BUY' ? conflictingIndicators : supportingIndicators).push(`${s.strategyName}: SELL (${s.confidence}%)`);
    }
  }
  for (const g of confluenceGroups) {
    if (!g.enabled || g.bias === 'UNAVAILABLE' || g.bias === 'NEUTRAL') continue;
    if (direction === 'BUY' && g.bias === 'BULLISH') supportingIndicators.push(`${g.label}: BULLISH`);
    else if (direction === 'SELL' && g.bias === 'BEARISH') supportingIndicators.push(`${g.label}: BEARISH`);
    else if (direction === 'BUY' && g.bias === 'BEARISH') conflictingIndicators.push(`${g.label}: BEARISH`);
    else if (direction === 'SELL' && g.bias === 'BULLISH') conflictingIndicators.push(`${g.label}: BULLISH`);
  }

  const hasTradeLevels = (direction === 'BUY' || direction === 'SELL') && chosen?.suggestedEntry != null;
  const entryPrice = hasTradeLevels ? chosen!.suggestedEntry! : null;
  const entryZone =
    entryPrice !== null
      ? {
          low: roundPx(entryPrice - atr * 0.1, decimals),
          high: roundPx(entryPrice + atr * 0.1, decimals),
        }
      : null;

  const stopLossVal = hasTradeLevels ? chosen?.suggestedStopLoss ?? null : null;
  let positionSizing: PositionSizingSpec | null = null;
  if (entryPrice !== null && stopLossVal !== null && Math.abs(entryPrice - stopLossVal) > 0) {
    const guessedCategory: AssetCategory =
      input.assetClass ||
      (/^(XAU|XAG)/.test(input.symbol.toUpperCase())
        ? 'GOLD'
        : /(USDT|USDC|BTC|ETH|SOL)$/.test(input.symbol.toUpperCase())
        ? 'CRYPTO'
        : /^(US30|NAS100|SPX500|UK100|GER40)/.test(input.symbol.toUpperCase())
        ? 'INDEX'
        : 'FOREX');
    const defaultPip =
      input.pipSize ??
      (guessedCategory === 'GOLD'
        ? 0.1
        : input.symbol.toUpperCase().endsWith('JPY')
        ? 0.01
        : guessedCategory === 'CRYPTO'
        ? Math.max(price * 0.0001, 0.01)
        : 0.0001);
    const defaultContract =
      input.contractSize ??
      (input.symbol.toUpperCase().startsWith('XAU') ? 100 : guessedCategory === 'FOREX' ? 100000 : 1);
    positionSizing = computePositionSizingSpec({
      symbol: input.symbol,
      assetClass: guessedCategory,
      entryPrice,
      stopLoss: stopLossVal,
      pipSize: defaultPip,
      contractSize: defaultContract,
      decimals,
      riskPct: Math.min(1.0, cfg.maxRiskPct || 1.0),
    });
  }

  const expiryNote = hasTradeLevels
    ? `Valid on ${input.timeframe} confirmation; invalidates immediately if price closes beyond SL (${stopLossVal}) or opposite reversal closes.`
    : `${direction} bias on ${input.timeframe}; execution pending clean closed-candle & strategy confirmation.`;

  const reasoning =
    hasTradeLevels && chosen
      ? `${direction} via ${chosen.strategyName} (${input.symbol} ${input.timeframe}). BUY=${buyScore}, SELL=${sellScore}. ${chosen.supportingReasons.join('; ')}.`
      : `${direction} BIAS on ${input.symbol} ${input.timeframe} (BUY=${buyScore}, SELL=${sellScore}). ${blockingReasons.join(' | ')}`;

  return {
    instrument: input.symbol,
    timeframe: input.timeframe,
    direction,
    entryPrice,
    entryZone,
    stopLoss: stopLossVal,
    tp1: hasTradeLevels ? chosen?.suggestedTp1 ?? null : null,
    tp2: hasTradeLevels ? chosen?.suggestedTp2 ?? null : null,
    tp3: hasTradeLevels ? chosen?.suggestedTp3 ?? null : null,
    riskReward: hasTradeLevels ? chosen?.riskReward ?? null : null,
    strategyName:
      hasTradeLevels && chosen
        ? chosen.strategyName
        : `${direction} BIAS (${hardBlockingReasons.length > 0 ? 'RISK BLOCKED' : 'PENDING'})`,
    strategyId: hasTradeLevels && chosen ? chosen.strategyId : null,
    buyScore,
    sellScore,
    supportingIndicators,
    conflictingIndicators,
    waitingStrategies,
    marketCondition,
    reasoning,
    blockingReasons,
    positionSizing,
    expiryNote,
    customStrategyResult,
    emaIntelligence: emaIntel,
    mtfMatrix,
    confluenceGroups,
    independentStrategies: strategies,
    evaluatedAt: new Date().toISOString(),
    engineLayers: {
      marketDataSource: input.snapshot?.source || 'OHLCV',
      indicatorCountEvaluated: input.snapshot?.universalIndicators?.analyzedCount ?? 0,
      deterministicOnly: true,
      liveExecutionAllowed: cfg.liveExecutionEnabled && isConfirmedExecution && hasTradeLevels,
    },
  };
}
