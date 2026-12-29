import fs from 'node:fs';
import path from 'node:path';
import type {
  ConfluenceGroupId,
  MultiStrategyId,
  StrategyEngineConfig,
} from '../src/types/aiProviderDirectory.ts';
import type { Timeframe } from '../src/types/trading.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'strategy_engine_config.json');

export const ALL_STRATEGY_IDS: readonly MultiStrategyId[] = [
  'EMA_CROSSOVER',
  'SR_REJECTION',
  'VOLUME_BREAKOUT',
  'BREAKOUT_RETEST',
  'TREND_CONTINUATION',
  'MEAN_REVERSION',
  'MOMENTUM',
  'BOLLINGER_SETUP',
  'VWAP_MEAN_REV',
  'ATR_BREAKOUT',
  'WYCKOFF_STRUCTURE',
  'ICT_SMC',
] as const;

export const ALL_CONFLUENCE_GROUP_IDS: readonly ConfluenceGroupId[] = [
  'TREND',
  'SUPPORT_RESISTANCE',
  'EMA_ALIGNMENT',
  'VOLUME',
  'MOMENTUM',
  'PRICE_ACTION',
  'MARKET_STRUCTURE',
  'VOLATILITY',
  'ORDER_FLOW',
  'ICT_SMC',
  'MTF_ALIGNMENT',
  'NEWS_SENTIMENT',
] as const;

export function getDefaultStrategyEngineConfig(): StrategyEngineConfig {
  return {
    enabledStrategies: {
      EMA_CROSSOVER: true,
      SR_REJECTION: true,
      VOLUME_BREAKOUT: true,
      BREAKOUT_RETEST: true,
      TREND_CONTINUATION: true,
      MEAN_REVERSION: true,
      MOMENTUM: true,
      BOLLINGER_SETUP: true,
      VWAP_MEAN_REV: true,
      ATR_BREAKOUT: true,
      WYCKOFF_STRUCTURE: true,
      ICT_SMC: true,
    },
    strategyWeights: {
      EMA_CROSSOVER: 1.0,
      SR_REJECTION: 1.0,
      VOLUME_BREAKOUT: 1.0,
      BREAKOUT_RETEST: 1.1,
      TREND_CONTINUATION: 1.1,
      MEAN_REVERSION: 0.9,
      MOMENTUM: 0.95,
      BOLLINGER_SETUP: 1.0,
      VWAP_MEAN_REV: 0.95,
      ATR_BREAKOUT: 1.0,
      WYCKOFF_STRUCTURE: 1.05,
      ICT_SMC: 1.0,
    },
    enabledGroups: {
      TREND: true,
      SUPPORT_RESISTANCE: true,
      EMA_ALIGNMENT: true,
      VOLUME: true,
      MOMENTUM: true,
      PRICE_ACTION: true,
      MARKET_STRUCTURE: true,
      VOLATILITY: true,
      ORDER_FLOW: true,
      ICT_SMC: true,
      MTF_ALIGNMENT: true,
      NEWS_SENTIMENT: true,
    },
    groupWeights: {
      TREND: 12,
      SUPPORT_RESISTANCE: 10,
      EMA_ALIGNMENT: 10,
      VOLUME: 8,
      MOMENTUM: 9,
      PRICE_ACTION: 10,
      MARKET_STRUCTURE: 10,
      VOLATILITY: 5,
      ORDER_FLOW: 7,
      ICT_SMC: 8,
      MTF_ALIGNMENT: 7,
      NEWS_SENTIMENT: 4,
    },
    emaPeriods: [8, 13, 20, 50, 100, 200, 500],
    indicatorPeriods: {
      rsi: 14,
      adx: 14,
      atr: 14,
      bb: 20,
      bbStdDev: 2,
      macdFast: 12,
      macdSlow: 26,
      macdSignal: 9,
      volumeSma: 20,
    },
    buyThreshold: 55,
    sellThreshold: 55,
    minConflictGap: 10,
    minRiskReward: 1.5,
    maxRiskPct: 1.0,
    maxSpreadAtrRatio: 0.35,
    enabledTimeframes: ['1m', '5m', '15m', '30m', '1H', '4H', '1D', '1W'] as Timeframe[],
    newsLockoutEnabled: true,
    liveExecutionEnabled: false,
    requireIctForAllStrategies: false,
    updatedAt: new Date().toISOString(),
    updatedBy: 'SYSTEM_DEFAULT',
  };
}

let cachedConfig: StrategyEngineConfig | null = null;

function mergeWithDefaults(raw: Partial<StrategyEngineConfig> | null | undefined): StrategyEngineConfig {
  const def = getDefaultStrategyEngineConfig();
  if (!raw || typeof raw !== 'object') return def;
  return {
    ...def,
    ...raw,
    enabledStrategies: { ...def.enabledStrategies, ...(raw.enabledStrategies || {}) },
    strategyWeights: { ...def.strategyWeights, ...(raw.strategyWeights || {}) },
    enabledGroups: { ...def.enabledGroups, ...(raw.enabledGroups || {}) },
    groupWeights: { ...def.groupWeights, ...(raw.groupWeights || {}) },
    indicatorPeriods: { ...def.indicatorPeriods, ...(raw.indicatorPeriods || {}) },
    emaPeriods:
      Array.isArray(raw.emaPeriods) && raw.emaPeriods.length > 0
        ? Array.from(
            new Set(
              raw.emaPeriods
                .map((n) => Math.round(Number(n)))
                .filter((n) => Number.isFinite(n) && n >= 2 && n <= 1000)
            )
          ).sort((a, b) => a - b)
        : def.emaPeriods,
    enabledTimeframes:
      Array.isArray(raw.enabledTimeframes) && raw.enabledTimeframes.length > 0
        ? (raw.enabledTimeframes.filter((t) => typeof t === 'string' && t.trim()) as Timeframe[])
        : def.enabledTimeframes,
    requireIctForAllStrategies: Boolean(raw.requireIctForAllStrategies),
    newsLockoutEnabled: raw.newsLockoutEnabled !== false,
    liveExecutionEnabled: Boolean(raw.liveExecutionEnabled),
  };
}

export function getStrategyEngineConfig(): StrategyEngineConfig {
  if (cachedConfig) return cachedConfig;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<StrategyEngineConfig>;
      cachedConfig = mergeWithDefaults(parsed);
      return cachedConfig;
    }
  } catch {
    // fall back to safe defaults without corrupting store
  }
  cachedConfig = getDefaultStrategyEngineConfig();
  return cachedConfig;
}

export function updateStrategyEngineConfig(
  patch: Partial<StrategyEngineConfig>,
  updatedBy = 'ADMIN'
): StrategyEngineConfig {
  const current = getStrategyEngineConfig();
  const clampNum = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };

  const next: StrategyEngineConfig = mergeWithDefaults({
    ...current,
    ...patch,
    enabledStrategies: {
      ...current.enabledStrategies,
      ...(patch.enabledStrategies || {}),
    },
    strategyWeights: Object.fromEntries(
      ALL_STRATEGY_IDS.map((id) => [
        id,
        clampNum(patch.strategyWeights?.[id], 0, 5, current.strategyWeights[id]),
      ])
    ) as Record<MultiStrategyId, number>,
    enabledGroups: {
      ...current.enabledGroups,
      ...(patch.enabledGroups || {}),
    },
    groupWeights: Object.fromEntries(
      ALL_CONFLUENCE_GROUP_IDS.map((id) => [
        id,
        clampNum(patch.groupWeights?.[id], 0, 40, current.groupWeights[id]),
      ])
    ) as Record<ConfluenceGroupId, number>,
    indicatorPeriods: {
      rsi: Math.round(clampNum(patch.indicatorPeriods?.rsi, 2, 100, current.indicatorPeriods.rsi)),
      adx: Math.round(clampNum(patch.indicatorPeriods?.adx, 2, 100, current.indicatorPeriods.adx)),
      atr: Math.round(clampNum(patch.indicatorPeriods?.atr, 2, 100, current.indicatorPeriods.atr)),
      bb: Math.round(clampNum(patch.indicatorPeriods?.bb, 5, 100, current.indicatorPeriods.bb)),
      bbStdDev: clampNum(patch.indicatorPeriods?.bbStdDev, 0.5, 5, current.indicatorPeriods.bbStdDev),
      macdFast: Math.round(clampNum(patch.indicatorPeriods?.macdFast, 2, 50, current.indicatorPeriods.macdFast)),
      macdSlow: Math.round(clampNum(patch.indicatorPeriods?.macdSlow, 5, 100, current.indicatorPeriods.macdSlow)),
      macdSignal: Math.round(clampNum(patch.indicatorPeriods?.macdSignal, 2, 50, current.indicatorPeriods.macdSignal)),
      volumeSma: Math.round(clampNum(patch.indicatorPeriods?.volumeSma, 2, 200, current.indicatorPeriods.volumeSma)),
    },
    buyThreshold: clampNum(patch.buyThreshold, 20, 95, current.buyThreshold),
    sellThreshold: clampNum(patch.sellThreshold, 20, 95, current.sellThreshold),
    minConflictGap: clampNum(patch.minConflictGap, 0, 40, current.minConflictGap),
    minRiskReward: clampNum(patch.minRiskReward, 1.0, 10.0, current.minRiskReward),
    maxRiskPct: clampNum(patch.maxRiskPct, 0.1, 5.0, current.maxRiskPct),
    maxSpreadAtrRatio: clampNum(patch.maxSpreadAtrRatio, 0.05, 1.5, current.maxSpreadAtrRatio),
    updatedAt: new Date().toISOString(),
    updatedBy,
  });

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  } catch {
    // keep in-memory config usable even if fs write fails temporarily
  }
  cachedConfig = next;
  return next;
}
