import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import type { Candle, Timeframe } from '../src/types/trading.ts';
import { getEconomicCalendar, getMarketCandles, getMarketFeedHealth } from './marketData.ts';
import { evaluateMultiStrategyEngine } from './multiStrategyEngine.ts';
import { getStrategyEngineConfig } from './strategyConfigStore.ts';
import {
  AI_TOOL_KEYS,
  type AiChartToolKey,
  type AiToolExecutionStatus,
  applyBehaviorToToolConfig,
  getDefaultAiChartTools,
  getDefaultAiDrawingBehavior,
} from '../shared/aiChartTools.ts';
import {
  getUserPreferences,
  recordUserAiToolExecutionStats,
  type UserVisualPreferences,
} from './userPreferencesStore.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'ai_brain.json');

export type AiBrainRuleDirection = 'BUY' | 'SELL' | 'BOTH' | 'INVALIDATION';
export type AiBrainRuleMetric =
  | 'PRICE_VS_EMA'
  | 'RSI'
  | 'VOLUME_RATIO'
  | 'CHART_OBJECT_TOUCH'
  | 'CHART_OBJECT_BREAKOUT'
  | 'STRUCTURE_BOS'
  | 'SMC_OB_ZONE'
  | 'SMC_FVG_ZONE'
  | 'MULTI_STRATEGY_BIAS';

export interface AiBrainCondition {
  id: string;
  metric: AiBrainRuleMetric;
  operator: '>' | '<' | '>=' | '<=' | '==' | 'CONTAINS';
  value: number | string;
}

export interface AiBrainAnalysisRule {
  id: string;
  section: string;
  name: string;
  description: string;
  enabled: boolean;
  direction: AiBrainRuleDirection;
  weight: number;
  priority: number;
  symbols: string[]; // empty = all symbols
  timeframes: string[]; // empty = all timeframes
  logicOperator: 'AND' | 'OR';
  conditions: AiBrainCondition[];
  updatedAt: string;
}

export interface AiBrainSmcConfig {
  enabled: boolean;
  bosWeight: number;
  chochWeight: number;
  mssWeight: number;
  orderBlockEnabled: boolean;
  breakerBlockEnabled: boolean;
  mitigationBlockEnabled: boolean;
  fvgEnabled: boolean;
  ifvgEnabled: boolean;
  liquiditySweepEnabled: boolean;
  eqhEqlEnabled: boolean;
  idmEnabled: boolean;
  oteEnabled: boolean;
  premiumDiscountEnabled: boolean;
  supplyDemandEnabled: boolean;
  swingLookback: number;
}

export interface SharedChartObject {
  id: string;
  symbol: string;
  timeframe: string;
  type:
    | 'RECTANGLE'
    | 'SUPPLY_DEMAND'
    | 'SUPPORT_RESISTANCE'
    | 'TRENDLINE'
    | 'CHANNEL'
    | 'FIBONACCI'
    | 'LABEL';
  label: string;
  priceLow: number;
  priceHigh: number;
  startTime?: number;
  endTime?: number;
  role: 'SUPPORT' | 'RESISTANCE' | 'SUPPLY' | 'DEMAND' | 'LIQUIDITY' | 'NEUTRAL';
  notes?: string;
  source: 'USER' | 'ADMIN' | 'AI';
  ownerId: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiBrainDecisionRecord {
  id: string;
  at: string;
  symbol: string;
  timeframe: string;
  decision: 'BUY' | 'SELL' | 'WAIT';
  buyScore: number;
  sellScore: number;
  confidence: number;
  dataStatus: 'LIVE' | 'STALE' | 'MISSING';
  evidence: string[];
  missingData: string[];
  rejectedRules: string[];
  chartObjectReactions: string[];
  smcFindings: string[];
  kind: 'ANALYSIS_PREDICTION' | 'CONFIRMED_SIGNAL';
  outcome?: 'WIN' | 'LOSS' | 'BREAKEVEN' | 'PENDING';
  realizedR?: number;
  resolvedAt?: string;
  toolExecutionStatus?: Partial<Record<AiChartToolKey, AiToolExecutionStatus>>;
}

export interface AiBrainVersionSnapshot {
  version: number;
  label: string;
  savedAt: string;
  savedBy: string;
  rules: AiBrainAnalysisRule[];
  smc: AiBrainSmcConfig;
  requireChartDataFresh: boolean;
  waitOnConflictGap: number;
}

export interface AiBrainStoreState {
  version: number;
  updatedAt: string;
  updatedBy: string;
  requireChartDataFresh: boolean;
  waitOnConflictGap: number;
  rules: AiBrainAnalysisRule[];
  smc: AiBrainSmcConfig;
  chartObjects: SharedChartObject[];
  versions: AiBrainVersionSnapshot[];
  decisionHistory: AiBrainDecisionRecord[];
}

function nowIso(): string {
  return new Date().toISOString();
}

export function createDefaultAiBrainState(): AiBrainStoreState {
  const ts = nowIso();
  const defaultRules: AiBrainAnalysisRule[] = [
    {
      id: 'rule_ema_trend',
      section: 'Trend & Moving Averages',
      name: 'Price Above/Below EMA 200',
      description: 'Requires directional alignment with the configured 200-period trend anchor.',
      enabled: true,
      direction: 'BOTH',
      weight: 15,
      priority: 1,
      symbols: [],
      timeframes: [],
      logicOperator: 'AND',
      conditions: [{ id: 'c1', metric: 'PRICE_VS_EMA', operator: '>', value: 200 }],
      updatedAt: ts,
    },
    {
      id: 'rule_rsi_momentum',
      section: 'Momentum & Oscillators',
      name: 'RSI Directional Impulse',
      description: 'Awards bullish score when RSI holds above 52, bearish when below 48.',
      enabled: true,
      direction: 'BOTH',
      weight: 12,
      priority: 2,
      symbols: [],
      timeframes: [],
      logicOperator: 'AND',
      conditions: [{ id: 'c2', metric: 'RSI', operator: '>', value: 52 }],
      updatedAt: ts,
    },
    {
      id: 'rule_chart_zone_reaction',
      section: 'Chart Drawing Intelligence',
      name: 'Shared Chart Zone Touch / Rejection',
      description: 'Reads active user/admin chart rectangles, S&R, and S&D zones for real proximity/rejection.',
      enabled: true,
      direction: 'BOTH',
      weight: 18,
      priority: 1,
      symbols: [],
      timeframes: [],
      logicOperator: 'OR',
      conditions: [
        { id: 'c3', metric: 'CHART_OBJECT_TOUCH', operator: '==', value: 1 },
        { id: 'c4', metric: 'CHART_OBJECT_BREAKOUT', operator: '==', value: 1 },
      ],
      updatedAt: ts,
    },
    {
      id: 'rule_volume_confirm',
      section: 'Volume & Participation',
      name: 'Above-Average Volume Confirmation',
      description: 'Confirms directional conviction when bar volume exceeds 1.15x its 20-bar average.',
      enabled: true,
      direction: 'BOTH',
      weight: 10,
      priority: 3,
      symbols: [],
      timeframes: [],
      logicOperator: 'AND',
      conditions: [{ id: 'c5', metric: 'VOLUME_RATIO', operator: '>=', value: 1.15 }],
      updatedAt: ts,
    },
    {
      id: 'rule_smc_bos',
      section: 'SMC / ICT Structure',
      name: 'Structure BOS / Liquidity Alignment',
      description: 'Awards confluence when recent candles break swing structure (BOS).',
      enabled: true,
      direction: 'BOTH',
      weight: 14,
      priority: 2,
      symbols: [],
      timeframes: [],
      logicOperator: 'AND',
      conditions: [{ id: 'c6', metric: 'STRUCTURE_BOS', operator: '==', value: 1 }],
      updatedAt: ts,
    },
  ];

  const defaultSmc: AiBrainSmcConfig = {
    enabled: true,
    bosWeight: 12,
    chochWeight: 14,
    mssWeight: 15,
    orderBlockEnabled: true,
    breakerBlockEnabled: true,
    mitigationBlockEnabled: true,
    fvgEnabled: true,
    ifvgEnabled: true,
    liquiditySweepEnabled: true,
    eqhEqlEnabled: true,
    idmEnabled: true,
    oteEnabled: true,
    premiumDiscountEnabled: true,
    supplyDemandEnabled: true,
    swingLookback: 5,
  };

  return {
    version: 1,
    updatedAt: ts,
    updatedBy: 'SYSTEM_DEFAULT',
    requireChartDataFresh: true,
    waitOnConflictGap: 10,
    rules: defaultRules,
    smc: defaultSmc,
    chartObjects: [],
    versions: [
      {
        version: 1,
        label: 'Initial AI Brain v1',
        savedAt: ts,
        savedBy: 'SYSTEM_DEFAULT',
        rules: defaultRules,
        smc: defaultSmc,
        requireChartDataFresh: true,
        waitOnConflictGap: 10,
      },
    ],
    decisionHistory: [],
  };
}

let cachedState: AiBrainStoreState | null = null;

function loadStore(): AiBrainStoreState {
  if (cachedState) return cachedState;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<AiBrainStoreState>;
      const def = createDefaultAiBrainState();
      cachedState = {
        ...def,
        ...parsed,
        rules: Array.isArray(parsed.rules) ? parsed.rules : def.rules,
        smc: { ...def.smc, ...(parsed.smc || {}) },
        chartObjects: Array.isArray(parsed.chartObjects) ? parsed.chartObjects : [],
        versions: Array.isArray(parsed.versions) ? parsed.versions : def.versions,
        decisionHistory: Array.isArray(parsed.decisionHistory) ? parsed.decisionHistory.slice(0, 300) : [],
      };
      return cachedState;
    }
  } catch {
    // Fallback cleanly
  }
  cachedState = createDefaultAiBrainState();
  return cachedState;
}

function saveStore(state: AiBrainStoreState): void {
  cachedState = state;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  } catch {
    // Keep memory state alive
  }
}

export function getAiBrainState(): AiBrainStoreState {
  return loadStore();
}

function calcEmaLast(values: number[], period: number): number | null {
  if (values.length < period || period < 1) return null;
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) ema = values[i] * k + ema * (1 - k);
  return ema;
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
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function detectSmcSnapshot(
  candles: Candle[],
  cfg: AiBrainSmcConfig,
  userPrefs?: UserVisualPreferences
): {
  bullScore: number;
  bearScore: number;
  findings: string[];
  toolUpdates: Partial<Record<AiChartToolKey, Partial<AiToolExecutionStatus>>>;
} {
  const tools = userPrefs?.aiChartTools || getDefaultAiChartTools();
  const behavior = userPrefs?.aiDrawingBehavior || getDefaultAiDrawingBehavior();
  const eff = (key: AiChartToolKey) => applyBehaviorToToolConfig(tools, behavior, key);

  const bosCfg = eff('bos');
  const chochCfg = eff('choch');
  const mssCfg = eff('mss');
  const fvgCfg = eff('fvg');
  const bullFvgCfg = eff('bull_fvg');
  const bearFvgCfg = eff('bear_fvg');
  const pdCfg = eff('premium_discount');
  const liqCfg = eff('liquidity');
  const lookback = Math.max(
    3,
    bosCfg.params.swingLookback || cfg.swingLookback || 5
  );

  const toolUpdates: Partial<Record<AiChartToolKey, Partial<AiToolExecutionStatus>>> = {};
  const recordTool = (key: AiChartToolKey, detectedCount: number, detail: string) => {
    const t = eff(key);
    const ts = new Date().toISOString();
    if (!t.calcEnabled) {
      toolUpdates[key] = {
        calcEnabled: false,
        renderEnabled: t.renderEnabled,
        lastStatus: 'CALC_DISABLED',
        lastUpdatedAt: ts,
        detectedCount: 0,
        renderedCount: 0,
        detail: 'Calculation disabled (excluded from AI Brain scoring)',
      };
      return;
    }
    toolUpdates[key] = {
      calcEnabled: true,
      renderEnabled: t.renderEnabled,
      lastStatus: !t.renderEnabled
        ? detectedCount > 0
          ? 'HIDDEN_RENDER'
          : 'NOT_FOUND'
        : detectedCount > 0
        ? 'DETECTED'
        : 'NOT_FOUND',
      lastUpdatedAt: ts,
      detectedCount,
      renderedCount: t.renderEnabled ? detectedCount : 0,
      detail: !t.renderEnabled && detectedCount > 0
        ? `${detail} (Calculated in AI Brain; chart visual hidden)`
        : detail,
    };
  };

  if (!cfg.enabled || candles.length < Math.max(20, lookback * 3)) {
    return {
      bullScore: 0,
      bearScore: 0,
      findings: ['SMC/ICT disabled or insufficient candles'],
      toolUpdates,
    };
  }
  const findings: string[] = [];
  let bullScore = 0;
  let bearScore = 0;
  const last = candles[candles.length - 1];
  const prevWindow = candles.slice(-Math.max(15, lookback * 4), -1);
  const swingHigh = Math.max(...prevWindow.map((c) => c.high));
  const swingLow = Math.min(...prevWindow.map((c) => c.low));

  // BOS / CHoCH / MSS check (calculation controlled strictly by calcEnabled, NOT renderEnabled)
  let bosCount = 0;
  let chochCount = 0;
  let mssCount = 0;
  if (bosCfg.calcEnabled) {
    if (last.close > swingHigh) {
      bullScore += cfg.bosWeight;
      bosCount = 1;
      findings.push(`Bullish BOS: close ${last.close.toFixed(4)} broke swing high ${swingHigh.toFixed(4)}`);
    } else if (last.close < swingLow) {
      bearScore += cfg.bosWeight;
      bosCount = 1;
      findings.push(`Bearish BOS: close ${last.close.toFixed(4)} broke swing low ${swingLow.toFixed(4)}`);
    }
  }
  if (chochCfg.calcEnabled && prevWindow.length >= 6) {
    const midWindow = prevWindow.slice(-6);
    const localHi = Math.max(...midWindow.map((c) => c.high));
    const localLo = Math.min(...midWindow.map((c) => c.low));
    if (last.close > localHi && last.open < localHi) {
      bullScore += Math.round(cfg.chochWeight * 0.5);
      chochCount = 1;
    } else if (last.close < localLo && last.open > localLo) {
      bearScore += Math.round(cfg.chochWeight * 0.5);
      chochCount = 1;
    }
  }
  if (mssCfg.calcEnabled && (bosCount > 0 || chochCount > 0)) {
    mssCount = 1;
  }
  recordTool('bos', bosCount, bosCount ? 'Break of Structure detected' : 'No BOS break on latest bar');
  recordTool('choch', chochCount, chochCount ? 'CHoCH shift detected' : 'No CHoCH shift');
  recordTool('mss', mssCount, mssCount ? 'Market Structure Shift aligned' : 'No MSS trigger');

  // Liquidity sweep check
  let sweepCount = 0;
  if (cfg.liquiditySweepEnabled && liqCfg.calcEnabled) {
    if (last.low < swingLow && last.close > swingLow) {
      bullScore += cfg.mssWeight * 0.7;
      sweepCount = 1;
      findings.push(`Bullish Liquidity Sweep below ${swingLow.toFixed(4)}`);
    } else if (last.high > swingHigh && last.close < swingHigh) {
      bearScore += cfg.mssWeight * 0.7;
      sweepCount = 1;
      findings.push(`Bearish Liquidity Sweep above ${swingHigh.toFixed(4)}`);
    }
  }
  recordTool('liquidity', sweepCount, sweepCount ? 'Liquidity sweep detected' : 'Monitoring liquidity pools');

  // FVG check on last 3 bars (Bullish & Bearish independent calcEnabled)
  let fvgCount = 0;
  let bullFvgCount = 0;
  let bearFvgCount = 0;
  if (cfg.fvgEnabled && fvgCfg.calcEnabled && candles.length >= 4) {
    const a = candles[candles.length - 3];
    const c = candles[candles.length - 1];
    if (c.low > a.high && bullFvgCfg.calcEnabled) {
      bullScore += 6;
      fvgCount += 1;
      bullFvgCount = 1;
      findings.push(`Bullish FVG [${a.high.toFixed(4)} – ${c.low.toFixed(4)}]`);
    } else if (c.high < a.low && bearFvgCfg.calcEnabled) {
      bearScore += 6;
      fvgCount += 1;
      bearFvgCount = 1;
      findings.push(`Bearish FVG [${c.high.toFixed(4)} – ${a.low.toFixed(4)}]`);
    }
  }
  recordTool('fvg', fvgCount, fvgCount ? `${fvgCount} FVG gap(s) evaluated` : 'No fresh 3-bar FVG');
  recordTool('bull_fvg', bullFvgCount, bullFvgCount ? 'Bullish FVG detected' : 'No bullish FVG');
  recordTool('bear_fvg', bearFvgCount, bearFvgCount ? 'Bearish FVG detected' : 'No bearish FVG');

  // Premium / Discount check
  let pdCount = 0;
  if (cfg.premiumDiscountEnabled && pdCfg.calcEnabled && swingHigh > swingLow) {
    const mid = (swingHigh + swingLow) / 2;
    pdCount = 1;
    if (last.close < mid) {
      bullScore += 4;
      findings.push(`Price in Discount Zone (below mid ${mid.toFixed(4)})`);
    } else {
      bearScore += 4;
      findings.push(`Price in Premium Zone (above mid ${mid.toFixed(4)})`);
    }
  }
  recordTool('premium_discount', pdCount, pdCount ? 'Dealing range evaluated' : 'Range unavailable');

  if (findings.length === 0) findings.push('No fresh SMC structure triggers on latest bar');
  return { bullScore, bearScore, findings, toolUpdates };
}

export function evaluateAiBrainDeterministic(params: {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  stateOverride?: AiBrainStoreState;
  persistHistory?: boolean;
  traderId?: string;
  userPrefs?: UserVisualPreferences;
}): AiBrainDecisionRecord {
  const st = params.stateOverride || loadStore();
  const sym = params.symbol.toUpperCase();
  const tf = params.timeframe;
  const userPrefs = params.userPrefs || (params.traderId ? getUserPreferences(params.traderId) : undefined);
  const evidence: string[] = [];
  const missingData: string[] = [];
  const rejectedRules: string[] = [];
  const chartObjectReactions: string[] = [];

  if (!Array.isArray(params.candles) || params.candles.length < 15) {
    const waitRec: AiBrainDecisionRecord = {
      id: `DEC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      at: nowIso(),
      symbol: sym,
      timeframe: tf,
      decision: 'WAIT',
      buyScore: 0,
      sellScore: 0,
      confidence: 0,
      dataStatus: 'MISSING',
      evidence: [],
      missingData: ['Insufficient candle history (< 15 bars) — refusing to fabricate signal.'],
      rejectedRules: [],
      chartObjectReactions: [],
      smcFindings: [],
      kind: 'ANALYSIS_PREDICTION',
      outcome: 'PENDING',
    };
    if (params.persistHistory) {
      st.decisionHistory.unshift(waitRec);
      if (st.decisionHistory.length > 300) st.decisionHistory.length = 300;
      saveStore(st);
    }
    return waitRec;
  }

  const closes = params.candles.map((c) => c.close);
  const volumes = params.candles.map((c) => c.volume || 0);
  const last = params.candles[params.candles.length - 1];
  const prev = params.candles[params.candles.length - 2];
  const price = last.close;
  const avgVol = volumes.slice(-21, -1).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(20, volumes.length - 1));
  const volRatio = avgVol > 0 ? (last.volume || 0) / avgVol : 0;
  const strategyCfg = getStrategyEngineConfig();
  const rsi = calcRsiLast(closes, strategyCfg.indicatorPeriods.rsi || 14);

  // Run existing Multi-Strategy Engine deterministically
  const multiEval = evaluateMultiStrategyEngine({
    symbol: sym,
    timeframe: tf as Timeframe,
    assetClass: sym.includes('XAU') ? 'GOLD' : sym.includes('USDT') || sym.includes('BTC') ? 'CRYPTO' : 'FOREX',
    candles: params.candles,
    configOverride: strategyCfg,
  });

  // Base scores come from real multi-strategy engine (scaled 0-50) + active AI Brain rules
  let buyScore = multiEval.buyScore * 0.45;
  let sellScore = multiEval.sellScore * 0.45;
  evidence.push(
    `Multi-Strategy Engine (${multiEval.strategyName}): BUY ${multiEval.buyScore} / SELL ${multiEval.sellScore} -> ${multiEval.direction}`
  );

  // Shared Chart Object Intelligence
  const matchingObjects = st.chartObjects.filter(
    (o) =>
      o.active &&
      o.symbol.toUpperCase() === sym &&
      (!o.timeframe || o.timeframe === tf || o.timeframe === 'ALL')
  );
  let chartBullHit = false;
  let chartBearHit = false;
  for (const obj of matchingObjects) {
    const low = Math.min(obj.priceLow, obj.priceHigh);
    const high = Math.max(obj.priceLow, obj.priceHigh);
    const pad = Math.max((high - low) * 0.15, price * 0.0015);
    const touched = last.low <= high + pad && last.high >= low - pad;
    const brokeUp = prev.close <= high && last.close > high;
    const brokeDown = prev.close >= low && last.close < low;
    if (touched || brokeUp || brokeDown) {
      const action = brokeUp ? 'BREAKOUT_UP' : brokeDown ? 'BREAKOUT_DOWN' : 'TOUCH/RETEST';
      chartObjectReactions.push(`${obj.type} "${obj.label}" (${obj.role}) -> ${action}`);
      if (obj.role === 'SUPPORT' || obj.role === 'DEMAND' || brokeUp) chartBullHit = true;
      if (obj.role === 'RESISTANCE' || obj.role === 'SUPPLY' || brokeDown) chartBearHit = true;
    }
  }
  if (matchingObjects.length === 0) {
    missingData.push('No active shared chart objects registered for this symbol/timeframe.');
  }

  // SMC / ICT engine (reads userPrefs calcEnabled & parameters independently from renderEnabled)
  const smcRes = detectSmcSnapshot(params.candles, st.smc, userPrefs);
  buyScore += smcRes.bullScore;
  sellScore += smcRes.bearScore;

  // Evaluate editable AI Brain rules (AND/OR groups)
  let invalidated = false;
  for (const rule of st.rules) {
    if (!rule.enabled) {
      rejectedRules.push(`[DISABLED] ${rule.name}`);
      continue;
    }
    if (rule.symbols.length > 0 && !rule.symbols.map((s) => s.toUpperCase()).includes(sym)) continue;
    if (rule.timeframes.length > 0 && !rule.timeframes.includes(tf)) continue;

    let bullMatchCount = 0;
    let bearMatchCount = 0;
    let condTotal = 0;
    for (const cond of rule.conditions) {
      condTotal += 1;
      if (cond.metric === 'PRICE_VS_EMA') {
        const period = Math.max(2, Math.min(500, Number(cond.value) || 200));
        const emaVal = calcEmaLast(closes, period);
        if (emaVal === null) {
          missingData.push(`EMA(${period}) unavailable (< ${period} bars)`);
          continue;
        }
        if (price > emaVal) bullMatchCount += 1;
        else if (price < emaVal) bearMatchCount += 1;
      } else if (cond.metric === 'RSI') {
        if (rsi === null) {
          missingData.push('RSI unavailable');
          continue;
        }
        const thresh = Number(cond.value) || 52;
        if (rsi >= thresh) bullMatchCount += 1;
        else if (rsi <= 100 - thresh) bearMatchCount += 1;
      } else if (cond.metric === 'VOLUME_RATIO') {
        const minR = Number(cond.value) || 1.15;
        if (avgVol <= 0) {
          missingData.push('Volume data unavailable on candle feed');
          continue;
        }
        if (volRatio >= minR) {
          if (last.close >= last.open) bullMatchCount += 1;
          else bearMatchCount += 1;
        }
      } else if (cond.metric === 'CHART_OBJECT_TOUCH' || cond.metric === 'CHART_OBJECT_BREAKOUT') {
        if (chartBullHit) bullMatchCount += 1;
        if (chartBearHit) bearMatchCount += 1;
      } else if (cond.metric === 'STRUCTURE_BOS' || cond.metric === 'SMC_OB_ZONE' || cond.metric === 'SMC_FVG_ZONE') {
        if (smcRes.bullScore > smcRes.bearScore) bullMatchCount += 1;
        else if (smcRes.bearScore > smcRes.bullScore) bearMatchCount += 1;
      } else if (cond.metric === 'MULTI_STRATEGY_BIAS') {
        if (multiEval.direction === 'BUY') bullMatchCount += 1;
        else if (multiEval.direction === 'SELL') bearMatchCount += 1;
      }
    }

    const bullPassed = rule.logicOperator === 'AND' ? condTotal > 0 && bullMatchCount === condTotal : bullMatchCount > 0;
    const bearPassed = rule.logicOperator === 'AND' ? condTotal > 0 && bearMatchCount === condTotal : bearMatchCount > 0;

    if (rule.direction === 'INVALIDATION' && (bullPassed || bearPassed)) {
      invalidated = true;
      rejectedRules.push(`[INVALIDATION TRIGGERED] ${rule.name}`);
      continue;
    }
    if ((rule.direction === 'BUY' || rule.direction === 'BOTH') && bullPassed) {
      buyScore += rule.weight;
      evidence.push(`[+${rule.weight} BUY] ${rule.section} · ${rule.name}`);
    }
    if ((rule.direction === 'SELL' || rule.direction === 'BOTH') && bearPassed) {
      sellScore += rule.weight;
      evidence.push(`[+${rule.weight} SELL] ${rule.section} · ${rule.name}`);
    }
  }

  buyScore = Math.round(Math.min(100, Math.max(0, buyScore)));
  sellScore = Math.round(Math.min(100, Math.max(0, sellScore)));
  const gap = Math.abs(buyScore - sellScore);

  let decision: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  if (invalidated) {
    decision = 'WAIT';
    rejectedRules.push('Final decision forced to WAIT by active invalidation rule.');
  } else if (gap < st.waitOnConflictGap) {
    decision = 'WAIT';
    rejectedRules.push(`Conflicting BUY (${buyScore}) vs SELL (${sellScore}) scores within conflict gap (${st.waitOnConflictGap}).`);
  } else if (buyScore >= strategyCfg.buyThreshold && buyScore > sellScore) {
    decision = 'BUY';
  } else if (sellScore >= strategyCfg.sellThreshold && sellScore > buyScore) {
    decision = 'SELL';
  } else {
    decision = 'WAIT';
    rejectedRules.push(
      `Scores below strategy threshold (BUY=${buyScore}/${strategyCfg.buyThreshold}, SELL=${sellScore}/${strategyCfg.sellThreshold}).`
    );
  }

  let persistedToolStats: Record<AiChartToolKey, AiToolExecutionStatus> | undefined;
  if (userPrefs) {
    const updated = recordUserAiToolExecutionStats(userPrefs.traderId, smcRes.toolUpdates);
    persistedToolStats = updated.aiToolExecutionStats;
  }

  const record: AiBrainDecisionRecord = {
    id: `DEC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    at: nowIso(),
    symbol: sym,
    timeframe: tf,
    decision,
    buyScore,
    sellScore,
    confidence: decision === 'WAIT' ? Math.max(0, 50 - gap) : Math.max(buyScore, sellScore),
    dataStatus: 'LIVE',
    evidence,
    missingData,
    rejectedRules,
    chartObjectReactions,
    smcFindings: smcRes.findings,
    kind: decision === 'WAIT' ? 'ANALYSIS_PREDICTION' : 'CONFIRMED_SIGNAL',
    outcome: 'PENDING',
    ...(persistedToolStats ? { toolExecutionStatus: persistedToolStats } : {}),
  };

  if (params.persistHistory) {
    st.decisionHistory.unshift(record);
    if (st.decisionHistory.length > 300) st.decisionHistory.length = 300;
    saveStore(st);
  }

  return record;
}

export function computeAiBrainPerformance(history: AiBrainDecisionRecord[]) {
  const resolved = history.filter((h) => h.outcome === 'WIN' || h.outcome === 'LOSS' || h.outcome === 'BREAKEVEN');
  if (resolved.length === 0) {
    return {
      totalEvaluations: history.length,
      resolvedCount: 0,
      wins: 0,
      losses: 0,
      breakevens: 0,
      winRatePct: null,
      profitFactor: null,
      expectancyR: null,
      maxDrawdownR: null,
      note: 'No resolved trade outcomes recorded yet. Accuracy is never fabricated.',
    };
  }
  const wins = resolved.filter((r) => r.outcome === 'WIN');
  const losses = resolved.filter((r) => r.outcome === 'LOSS');
  const breakevens = resolved.filter((r) => r.outcome === 'BREAKEVEN');
  const grossWin = wins.reduce((s, r) => s + Math.max(0, Number(r.realizedR) || 1), 0);
  const grossLoss = losses.reduce((s, r) => s + Math.abs(Number(r.realizedR) || -1), 0);

  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const r of [...resolved].reverse()) {
    const delta = r.outcome === 'WIN' ? Math.max(0, Number(r.realizedR) || 1) : r.outcome === 'LOSS' ? -Math.abs(Number(r.realizedR) || 1) : 0;
    equity += delta;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }

  return {
    totalEvaluations: history.length,
    resolvedCount: resolved.length,
    wins: wins.length,
    losses: losses.length,
    breakevens: breakevens.length,
    winRatePct: Number(((wins.length / resolved.length) * 100).toFixed(1)),
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null,
    expectancyR: Number(((grossWin - grossLoss) / resolved.length).toFixed(2)),
    maxDrawdownR: Number(maxDd.toFixed(2)),
    note: 'Calculated strictly from recorded resolved outcomes. No auto-modifications applied.',
  };
}

function saveVersionSnapshot(st: AiBrainStoreState, label: string, actor: string): void {
  st.version += 1;
  st.updatedAt = nowIso();
  st.updatedBy = actor;
  st.versions.unshift({
    version: st.version,
    label: label.slice(0, 80),
    savedAt: st.updatedAt,
    savedBy: actor,
    rules: structuredClone(st.rules),
    smc: structuredClone(st.smc),
    requireChartDataFresh: st.requireChartDataFresh,
    waitOnConflictGap: st.waitOnConflictGap,
  });
  if (st.versions.length > 40) st.versions.length = 40;
  saveStore(st);
}

export function mountAiBrainRoutes(deps: {
  app: Express;
  requireSession: (req: Request, res: Response, next: () => void) => void;
  requireAdminSession: (req: Request, res: Response, next: () => void) => void;
  addAuditLog: (actor: string, action: string, target: string, detail: string) => void;
}): void {
  const { app, requireSession, requireAdminSession, addAuditLog } = deps;

  // Shared persistent chart-object registry (User + Admin)
  app.get('/api/chart/objects', requireSession, (req: Request & { session?: { sub: string; role: string } }, res) => {
    const st = loadStore();
    const sym = String(req.query.symbol || '').toUpperCase();
    const items = st.chartObjects.filter(
      (o) => o.active && (!sym || o.symbol.toUpperCase() === sym)
    );
    res.json({ ok: true, objects: items });
  });

  app.post('/api/chart/objects', requireSession, (req: Request & { session?: { sub: string; role: string } }, res) => {
    const st = loadStore();
    const b = req.body || {};
    const symbol = String(b.symbol || '').trim().toUpperCase().slice(0, 20);
    const low = Number(b.priceLow);
    const high = Number(b.priceHigh);
    if (!symbol || !Number.isFinite(low) || !Number.isFinite(high)) {
      res.status(400).json({ error: 'Valid symbol, priceLow, and priceHigh are required.' });
      return;
    }
    const validTypes = ['RECTANGLE', 'SUPPLY_DEMAND', 'SUPPORT_RESISTANCE', 'TRENDLINE', 'CHANNEL', 'FIBONACCI', 'LABEL'];
    const validRoles = ['SUPPORT', 'RESISTANCE', 'SUPPLY', 'DEMAND', 'LIQUIDITY', 'NEUTRAL'];
    const obj: SharedChartObject = {
      id: `OBJ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      symbol,
      timeframe: String(b.timeframe || 'ALL').slice(0, 12),
      type: (validTypes.includes(b.type) ? b.type : 'RECTANGLE') as SharedChartObject['type'],
      label: String(b.label || `${symbol} Zone`).trim().slice(0, 80),
      priceLow: Math.min(low, high),
      priceHigh: Math.max(low, high),
      startTime: Number.isFinite(Number(b.startTime)) ? Number(b.startTime) : undefined,
      endTime: Number.isFinite(Number(b.endTime)) ? Number(b.endTime) : undefined,
      role: (validRoles.includes(b.role) ? b.role : 'NEUTRAL') as SharedChartObject['role'],
      notes: b.notes ? String(b.notes).trim().slice(0, 240) : undefined,
      source: req.session?.role === 'ADMIN' ? 'ADMIN' : 'USER',
      ownerId: req.session?.sub || 'UNKNOWN',
      active: true,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    st.chartObjects.unshift(obj);
    if (st.chartObjects.length > 500) st.chartObjects.length = 500;
    saveStore(st);
    res.status(201).json({ ok: true, object: obj });
  });

  app.delete('/api/chart/objects/:id', requireSession, (req: Request & { session?: { sub: string; role: string } }, res) => {
    const st = loadStore();
    const idx = st.chartObjects.findIndex((o) => o.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Chart object not found.' });
      return;
    }
    const obj = st.chartObjects[idx];
    if (req.session?.role !== 'ADMIN' && obj.ownerId !== req.session?.sub) {
      res.status(403).json({ error: 'Only the owner or admin can remove this chart object.' });
      return;
    }
    st.chartObjects.splice(idx, 1);
    saveStore(st);
    res.json({ ok: true });
  });

  // Public authenticated AI Brain tool config + live status summary
  app.get('/api/ai-brain/tools-status', requireSession, (req: Request & { session?: { sub: string } }, res) => {
    const traderId = req.session?.sub || 'TRADER';
    const prefs = getUserPreferences(traderId);
    const st = loadStore();
    const tools = AI_TOOL_KEYS.map((key) => {
      const cfg = applyBehaviorToToolConfig(prefs.aiChartTools, prefs.aiDrawingBehavior, key);
      const stat = prefs.aiToolExecutionStats[key];
      return {
        key,
        label: cfg.label,
        category: cfg.category,
        calcEnabled: cfg.calcEnabled,
        renderEnabled: cfg.renderEnabled,
        params: cfg.params,
        visual: {
          color: cfg.color,
          fillColor: cfg.fillColor,
          borderColor: cfg.borderColor,
          textColor: cfg.textColor,
          opacity: cfg.opacity,
          fillOpacity: cfg.fillOpacity,
          lineThickness: cfg.lineThickness,
          lineStyle: cfg.lineStyle,
          borderVisible: cfg.borderVisible,
          labelVisible: cfg.labelVisible,
          extendLeft: cfg.extendLeft,
          extendRight: cfg.extendRight,
        },
        execution: stat,
      };
    });
    res.json({
      ok: true,
      smcEnabled: st.smc.enabled,
      behavior: prefs.aiDrawingBehavior,
      rrrThemes: prefs.rrrThemes,
      tools,
      updatedAt: prefs.updatedAt,
    });
  });

  // Public authenticated AI Brain evaluation read-only snapshot
  app.post('/api/ai-brain/evaluate', requireSession, async (req: Request & { session?: { sub: string } }, res) => {
    try {
      const symbol = String(req.body?.symbol || 'BTCUSDT').trim().toUpperCase();
      const timeframe = String(req.body?.timeframe || '15m').trim();
      const candlesRes = await getMarketCandles(symbol, timeframe as Timeframe, 180);
      const traderId = req.session?.sub;
      const result = evaluateAiBrainDeterministic({
        symbol,
        timeframe,
        candles: candlesRes.candles,
        persistHistory: false,
        traderId,
      });
      res.json({ ok: true, source: candlesRes.source, candleCount: candlesRes.candles.length, result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'AI Brain evaluation failed.' });
    }
  });

  // Admin AI Brain overview
  app.get('/api/admin/ai-brain', requireAdminSession, async (_req, res) => {
    const st = loadStore();
    const feedHealth = getMarketFeedHealth();
    let calendarMeta: { available: boolean; count: number; updatedAt?: string } = { available: false, count: 0 };
    try {
      const cal = await getEconomicCalendar();
      calendarMeta = {
        available: Array.isArray(cal.events) && cal.events.length > 0,
        count: cal.events?.length || 0,
        updatedAt: cal.fetchedAt,
      };
    } catch {
      // Honest unavailable status
    }
    const hourUtc = new Date().getUTCHours();
    const activeSession =
      hourUtc >= 13 && hourUtc < 16
        ? 'London / New York Overlap'
        : hourUtc >= 7 && hourUtc < 16
        ? 'London Session'
        : hourUtc >= 13 && hourUtc < 21
        ? 'New York Session'
        : 'Asian Session';

    res.json({
      ok: true,
      state: st,
      performance: computeAiBrainPerformance(st.decisionHistory),
      marketIntelligence: {
        activeSession,
        priceFeedHealth: feedHealth,
        economicCalendar: calendarMeta,
        orderBookDepth: { available: false, note: 'External L2 order book / heatmap provider not configured.' },
        openInterestFunding: { available: false, note: 'Futures OI/Funding feed requires external derivatives API.' },
        cvdTickOrderFlow: { available: false, note: 'Tick-level aggressor feed unavailable in OHLCV candles.' },
      },
    });
  });

  // Admin rule CRUD
  app.post('/api/admin/ai-brain/rules', requireAdminSession, (req: Request & { session?: { sub: string; adminUserId?: string } }, res) => {
    const st = loadStore();
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 100);
    const section = String(b.section || 'Custom Rules').trim().slice(0, 60);
    if (!name) {
      res.status(400).json({ error: 'Rule name is required.' });
      return;
    }
    const actor = req.session?.adminUserId || req.session?.sub || 'ADMIN';
    const validDirs: AiBrainRuleDirection[] = ['BUY', 'SELL', 'BOTH', 'INVALIDATION'];
    const rule: AiBrainAnalysisRule = {
      id: b.id ? String(b.id) : `rule_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      section,
      name,
      description: String(b.description || '').trim().slice(0, 260),
      enabled: b.enabled !== false,
      direction: validDirs.includes(b.direction) ? b.direction : 'BOTH',
      weight: Math.max(0, Math.min(50, Number(b.weight) || 10)),
      priority: Math.max(1, Math.min(10, Math.floor(Number(b.priority) || 2))),
      symbols: Array.isArray(b.symbols) ? b.symbols.map((x: unknown) => String(x).trim().toUpperCase()).filter(Boolean) : [],
      timeframes: Array.isArray(b.timeframes) ? b.timeframes.map((x: unknown) => String(x).trim()).filter(Boolean) : [],
      logicOperator: b.logicOperator === 'OR' ? 'OR' : 'AND',
      conditions: Array.isArray(b.conditions)
        ? b.conditions.map((c: any, idx: number) => ({
            id: String(c?.id || `c_${idx}`),
            metric: (c?.metric || 'RSI') as AiBrainRuleMetric,
            operator: (c?.operator || '>') as AiBrainCondition['operator'],
            value: typeof c?.value === 'number' || typeof c?.value === 'string' ? c.value : 50,
          }))
        : [],
      updatedAt: nowIso(),
    };
    const existingIdx = st.rules.findIndex((r) => r.id === rule.id);
    if (existingIdx >= 0) st.rules[existingIdx] = rule;
    else st.rules.push(rule);
    saveVersionSnapshot(st, existingIdx >= 0 ? `Updated rule: ${rule.name}` : `Added rule: ${rule.name}`, actor);
    addAuditLog(actor, 'AI_BRAIN_RULE_SAVED', rule.id, `${rule.section} · ${rule.name}`);
    res.json({ ok: true, rule, state: st });
  });

  app.delete('/api/admin/ai-brain/rules/:id', requireAdminSession, (req: Request & { session?: { sub: string; adminUserId?: string } }, res) => {
    const st = loadStore();
    const actor = req.session?.adminUserId || req.session?.sub || 'ADMIN';
    st.rules = st.rules.filter((r) => r.id !== req.params.id);
    saveVersionSnapshot(st, `Deleted rule: ${req.params.id}`, actor);
    addAuditLog(actor, 'AI_BRAIN_RULE_DELETED', req.params.id, 'Removed AI Brain rule');
    res.json({ ok: true, state: st });
  });

  // Admin SMC & safety settings
  app.patch('/api/admin/ai-brain/smc', requireAdminSession, (req: Request & { session?: { sub: string; adminUserId?: string } }, res) => {
    const st = loadStore();
    const actor = req.session?.adminUserId || req.session?.sub || 'ADMIN';
    const b = req.body || {};
    st.smc = { ...st.smc, ...(b.smc || {}) };
    if (typeof b.waitOnConflictGap === 'number') {
      st.waitOnConflictGap = Math.max(0, Math.min(40, Math.round(b.waitOnConflictGap)));
    }
    if (typeof b.requireChartDataFresh === 'boolean') {
      st.requireChartDataFresh = b.requireChartDataFresh;
    }
    saveVersionSnapshot(st, 'Updated SMC/ICT & conflict controls', actor);
    addAuditLog(actor, 'AI_BRAIN_SMC_UPDATED', 'smc_config', `enabled=${st.smc.enabled} conflictGap=${st.waitOnConflictGap}`);
    res.json({ ok: true, state: st });
  });

  // Version rollback
  app.post('/api/admin/ai-brain/rollback/:version', requireAdminSession, (req: Request & { session?: { sub: string; adminUserId?: string } }, res) => {
    const st = loadStore();
    const targetVer = Number(req.params.version);
    const snap = st.versions.find((v) => v.version === targetVer);
    if (!snap) {
      res.status(404).json({ error: 'Version snapshot not found.' });
      return;
    }
    const actor = req.session?.adminUserId || req.session?.sub || 'ADMIN';
    st.rules = structuredClone(snap.rules);
    st.smc = structuredClone(snap.smc);
    st.requireChartDataFresh = snap.requireChartDataFresh;
    st.waitOnConflictGap = snap.waitOnConflictGap;
    saveVersionSnapshot(st, `Rollback to v${targetVer}`, actor);
    addAuditLog(actor, 'AI_BRAIN_ROLLBACK', `v${targetVer}`, `Restored snapshot v${targetVer}`);
    res.json({ ok: true, state: st });
  });

  // JSON export & import
  app.get('/api/admin/ai-brain/export', requireAdminSession, (_req, res) => {
    const st = loadStore();
    res.json({
      exportedAt: nowIso(),
      version: st.version,
      rules: st.rules,
      smc: st.smc,
      waitOnConflictGap: st.waitOnConflictGap,
      requireChartDataFresh: st.requireChartDataFresh,
    });
  });

  app.post('/api/admin/ai-brain/import', requireAdminSession, (req: Request & { session?: { sub: string; adminUserId?: string } }, res) => {
    const st = loadStore();
    const b = req.body || {};
    if (!Array.isArray(b.rules)) {
      res.status(400).json({ error: 'Import JSON must contain a rules array.' });
      return;
    }
    const actor = req.session?.adminUserId || req.session?.sub || 'ADMIN';
    st.rules = b.rules.slice(0, 100);
    if (b.smc && typeof b.smc === 'object') st.smc = { ...st.smc, ...b.smc };
    if (typeof b.waitOnConflictGap === 'number') st.waitOnConflictGap = Math.max(0, Math.min(40, b.waitOnConflictGap));
    saveVersionSnapshot(st, 'Imported AI Brain JSON config', actor);
    addAuditLog(actor, 'AI_BRAIN_IMPORTED', 'rules', `count=${st.rules.length}`);
    res.json({ ok: true, state: st });
  });

  // Admin live deterministic evaluator (persists decision history)
  app.post('/api/admin/ai-brain/evaluate', requireAdminSession, async (req, res) => {
    try {
      const symbol = String(req.body?.symbol || 'BTCUSDT').trim().toUpperCase();
      const timeframe = String(req.body?.timeframe || '15m').trim();
      const candlesRes = await getMarketCandles(symbol, timeframe as Timeframe, 200);
      const record = evaluateAiBrainDeterministic({
        symbol,
        timeframe,
        candles: candlesRes.candles,
        persistHistory: true,
      });
      res.json({
        ok: true,
        source: candlesRes.source,
        candleCount: candlesRes.candles.length,
        decision: record,
        performance: computeAiBrainPerformance(loadStore().decisionHistory),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Evaluation failed.' });
    }
  });

  // Record real resolved outcome (never auto-modifies strategies)
  app.post('/api/admin/ai-brain/decisions/:id/outcome', requireAdminSession, (req: Request & { session?: { sub: string; adminUserId?: string } }, res) => {
    const st = loadStore();
    const rec = st.decisionHistory.find((d) => d.id === req.params.id);
    if (!rec) {
      res.status(404).json({ error: 'Decision record not found.' });
      return;
    }
    const outcome = String(req.body?.outcome || '').toUpperCase();
    if (!['WIN', 'LOSS', 'BREAKEVEN'].includes(outcome)) {
      res.status(400).json({ error: 'Outcome must be WIN, LOSS, or BREAKEVEN.' });
      return;
    }
    rec.outcome = outcome as 'WIN' | 'LOSS' | 'BREAKEVEN';
    rec.realizedR = Number.isFinite(Number(req.body?.realizedR)) ? Number(req.body.realizedR) : outcome === 'WIN' ? 1 : outcome === 'LOSS' ? -1 : 0;
    rec.resolvedAt = nowIso();
    saveStore(st);
    addAuditLog(req.session?.adminUserId || req.session?.sub || 'ADMIN', 'AI_BRAIN_OUTCOME_RECORDED', rec.id, `${outcome} (${rec.realizedR}R)`);
    res.json({ ok: true, decision: rec, performance: computeAiBrainPerformance(st.decisionHistory) });
  });
}
