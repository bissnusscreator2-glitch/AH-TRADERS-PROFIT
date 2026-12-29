import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AssetCategory,
  Candle,
  ForexLiquidityHeatmapResponse,
  MarketDataBundle,
  SentimentAnalysisBundle,
  Timeframe,
} from '../../src/types/trading.ts';
import type {
  FootprintAnalysisSummary,
  IlieSnapshotPayload,
} from '../../src/types/institutionalLiquidity.ts';
import {
  findInstrumentMeta,
  getEconomicCalendar,
  getMarketCandles,
  getMarketQuote,
  resolveMarketSymbol,
  type EconomicCalendarResult,
} from '../marketData.ts';
import { getMarketIntelligence } from '../marketIntelligence.ts';
import { getFootprintData } from '../footprintEngine.ts';
import { getForexLiquidityHeatmap } from '../forexLiquidity.ts';
import { getInstitutionalLiquidityIntelligence } from '../institutionalLiquidityEngine.ts';
import { getSentimentAnalysis } from '../sentimentService.ts';
import { listBacktestHistory } from '../store.ts';
import {
  buildValidatedTradeLevels,
  calcAtrLast,
  clamp,
  getTimeframeSec,
  roundPx,
} from './mathUtils.ts';
import { evaluateIctEngine, evaluateSmcEngine } from './smcIctEngine.ts';
import {
  evaluateBollingerAtrEngine,
  evaluateFullEmaEngine,
  evaluateVwapAndVolumeProfileEngine,
} from './indicatorsEngine.ts';
import {
  evaluateChartPatternsEngine,
  evaluateElliottWaveEngine,
  evaluateGannEngine,
  evaluateHarmonicsEngine,
  evaluatePriceActionEngine,
  evaluateWyckoffVsaEngine,
} from './structurePatternsEngine.ts';
import {
  buildNewsEngineReport,
  evaluateNewsTradingPlan,
  evaluatePreTradeGate,
  persistOriginalNewsStopLoss,
} from './newsAndPreTradeEngine.ts';
import type {
  AhFusionReport,
  CandidateTradeOpportunity,
  EngineAnalysisReport,
  EngineDirection,
  EngineEvidenceItem,
  EngineId,
  FusionConflictResolution,
  FusionEngineConfig,
  MarketOpportunityScanItem,
  SetupLifecycleState,
  SetupStyleTag,
  SharedEngineContext,
} from './types.ts';

const ALL_ENGINE_IDS: EngineId[] = [
  'SMC',
  'ICT',
  'EMA',
  'VWAP_VP',
  'BOLLINGER_ATR',
  'PRICE_ACTION',
  'CHART_PATTERNS',
  'HARMONICS',
  'ELLIOTT_WAVE',
  'GANN',
  'WYCKOFF_VSA',
  'NEWS_EVENT',
];

const DEFAULT_WEIGHTS: Record<EngineId, number> = {
  SMC: 1.6,
  ICT: 1.6,
  EMA: 1.1,
  VWAP_VP: 1.25,
  BOLLINGER_ATR: 0.9,
  PRICE_ACTION: 1.2,
  CHART_PATTERNS: 0.95,
  HARMONICS: 0.9,
  ELLIOTT_WAVE: 0.9,
  GANN: 0.75,
  WYCKOFF_VSA: 1.15,
  NEWS_EVENT: 1.2,
};

const DEFAULT_ENABLED: Record<EngineId, boolean> = {
  SMC: true,
  ICT: true,
  EMA: true,
  VWAP_VP: true,
  BOLLINGER_ATR: true,
  PRICE_ACTION: true,
  CHART_PATTERNS: true,
  HARMONICS: true,
  ELLIOTT_WAVE: true,
  GANN: true,
  WYCKOFF_VSA: true,
  NEWS_EVENT: true,
};

export const DEFAULT_FUSION_CONFIG: FusionEngineConfig = {
  strictPreTradeGate: true,
  allowProxyAsVerified: true,
  newsTp1OnlyMode: true,
  newsPrepMinutes: 15,
  newsLockoutPostMinutes: 30,
  minRiskReward: 1.5,
  minQualityScoreForEntry: 0, // Informational display only — never blocks setup generation
  minConflictGap: 10,
  maxDataAgeSec: 900,
  enabledEngines: { ...DEFAULT_ENABLED },
  engineWeights: { ...DEFAULT_WEIGHTS },
  emaPeriods: [5, 8, 9, 13, 16, 20, 21, 34, 50, 55, 100, 200, 250, 500, 1000],
  gannProfile: {
    priceScalePerBar: null,
    squareOfNineMode: 'DECIMAL_NORMALIZED',
    squareOfNineStepDegrees: 45,
  },
  harmonicTolerancePct: 0.08,
  updatedAt: new Date().toISOString(),
  updatedBy: 'system',
};

const CONFIG_FILE = path.resolve(
  process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'),
  'fusion_config.json'
);

let configCache: FusionEngineConfig | null = null;

function sanitizeConfig(raw: Partial<FusionEngineConfig>, base: FusionEngineConfig, updatedBy: string): FusionEngineConfig {
  const enabledEngines: Record<EngineId, boolean> = { ...base.enabledEngines };
  if (raw.enabledEngines && typeof raw.enabledEngines === 'object') {
    for (const id of ALL_ENGINE_IDS) {
      if (typeof raw.enabledEngines[id] === 'boolean') {
        enabledEngines[id] = raw.enabledEngines[id];
      }
    }
  }
  const engineWeights: Record<EngineId, number> = { ...base.engineWeights };
  if (raw.engineWeights && typeof raw.engineWeights === 'object') {
    for (const id of ALL_ENGINE_IDS) {
      const w = Number(raw.engineWeights[id]);
      if (Number.isFinite(w)) engineWeights[id] = Number(clamp(w, 0.1, 3.0).toFixed(2));
    }
  }
  const emaPeriods = Array.isArray(raw.emaPeriods)
    ? Array.from(
        new Set(
          raw.emaPeriods
            .map((p) => Math.round(Number(p)))
            .filter((p) => Number.isFinite(p) && p >= 2 && p <= 1000)
        )
      ).sort((a, b) => a - b)
    : [...base.emaPeriods];

  const gannIn = raw.gannProfile;
  const gannProfile: FusionEngineConfig['gannProfile'] = {
    priceScalePerBar:
      gannIn && gannIn.priceScalePerBar !== undefined
        ? gannIn.priceScalePerBar === null
          ? null
          : Number.isFinite(Number(gannIn.priceScalePerBar)) && Number(gannIn.priceScalePerBar) > 0
            ? Number(gannIn.priceScalePerBar)
            : base.gannProfile.priceScalePerBar
        : base.gannProfile.priceScalePerBar,
    squareOfNineMode:
      gannIn?.squareOfNineMode === 'STANDARD_SQRT' || gannIn?.squareOfNineMode === 'DECIMAL_NORMALIZED'
        ? gannIn.squareOfNineMode
        : base.gannProfile.squareOfNineMode,
    squareOfNineStepDegrees:
      gannIn && Number.isFinite(Number(gannIn.squareOfNineStepDegrees))
        ? Math.round(clamp(Number(gannIn.squareOfNineStepDegrees), 15, 180))
        : base.gannProfile.squareOfNineStepDegrees,
  };

  return {
    strictPreTradeGate: typeof raw.strictPreTradeGate === 'boolean' ? raw.strictPreTradeGate : base.strictPreTradeGate,
    allowProxyAsVerified: typeof raw.allowProxyAsVerified === 'boolean' ? raw.allowProxyAsVerified : base.allowProxyAsVerified,
    newsTp1OnlyMode: typeof raw.newsTp1OnlyMode === 'boolean' ? raw.newsTp1OnlyMode : base.newsTp1OnlyMode,
    newsPrepMinutes: Number.isFinite(Number(raw.newsPrepMinutes))
      ? Math.round(clamp(Number(raw.newsPrepMinutes), 5, 60))
      : base.newsPrepMinutes,
    newsLockoutPostMinutes: Number.isFinite(Number(raw.newsLockoutPostMinutes))
      ? Math.round(clamp(Number(raw.newsLockoutPostMinutes), 15, 180))
      : base.newsLockoutPostMinutes,
    minRiskReward: Number.isFinite(Number(raw.minRiskReward))
      ? Number(clamp(Number(raw.minRiskReward), 1.0, 5.0).toFixed(2))
      : base.minRiskReward,
    minQualityScoreForEntry: Number.isFinite(Number(raw.minQualityScoreForEntry))
      ? Math.round(clamp(Number(raw.minQualityScoreForEntry), 0, 95))
      : base.minQualityScoreForEntry,
    minConflictGap: Number.isFinite(Number(raw.minConflictGap))
      ? Math.round(clamp(Number(raw.minConflictGap), 5, 45))
      : base.minConflictGap,
    maxDataAgeSec: Number.isFinite(Number(raw.maxDataAgeSec))
      ? Math.round(clamp(Number(raw.maxDataAgeSec), 120, 7200))
      : base.maxDataAgeSec,
    enabledEngines,
    engineWeights,
    emaPeriods: emaPeriods.length >= 3 ? emaPeriods : [...DEFAULT_FUSION_CONFIG.emaPeriods],
    gannProfile,
    harmonicTolerancePct: Number.isFinite(Number(raw.harmonicTolerancePct))
      ? Number(clamp(Number(raw.harmonicTolerancePct), 0.02, 0.2).toFixed(3))
      : base.harmonicTolerancePct,
    updatedAt: new Date().toISOString(),
    updatedBy: String(updatedBy || 'admin').slice(0, 64),
  };
}

export function getFusionConfig(): FusionEngineConfig {
  if (configCache) return configCache;
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        configCache = sanitizeConfig(parsed, DEFAULT_FUSION_CONFIG, String(parsed.updatedBy || 'persisted'));
        return configCache;
      }
    }
  } catch {
    // use defaults
  }
  configCache = {
    ...DEFAULT_FUSION_CONFIG,
    enabledEngines: { ...DEFAULT_ENABLED },
    engineWeights: { ...DEFAULT_WEIGHTS },
    emaPeriods: [...DEFAULT_FUSION_CONFIG.emaPeriods],
    gannProfile: { ...DEFAULT_FUSION_CONFIG.gannProfile },
  };
  return configCache;
}

export function updateFusionConfig(
  patch: Partial<FusionEngineConfig>,
  updatedBy = 'admin'
): FusionEngineConfig {
  const current = getFusionConfig();
  const next = sanitizeConfig(patch, current, updatedBy);
  configCache = next;
  try {
    const dir = path.dirname(CONFIG_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, CONFIG_FILE);
  } catch {
    // keep in memory if disk unavailable
  }
  return next;
}

const ICT_SMT_PEER_MAP: Record<string, string> = {
  EURUSD: 'GBPUSD',
  GBPUSD: 'EURUSD',
  BTCUSDT: 'ETHUSDT',
  BTCUSD: 'ETHUSD',
  ETHUSDT: 'BTCUSDT',
  ETHUSD: 'BTCUSD',
  XAUUSD: 'XAGUSD',
  XAGUSD: 'XAUUSD',
  NAS100: 'SPX500',
  SPX500: 'NAS100',
  US30: 'SPX500',
};

const SCAN_DEFAULT_SYMBOLS = [
  'XAUUSD',
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'NAS100',
];

function classifyAsset(symbol: string): AssetCategory {
  const meta = findInstrumentMeta(symbol);
  if (meta?.category) return meta.category;
  const s = symbol.toUpperCase();
  if (s.includes('XAU') || s.includes('XAG') || s.includes('GOLD') || s.includes('SILVER')) return 'GOLD';
  if (/(BTC|ETH|SOL|BNB|XRP|DOGE|ADA|AVAX|LINK|USDT)/.test(s)) return 'CRYPTO';
  if (/(NAS|SPX|US30|DAX|NDX|UK100|GER40|JP225)/.test(s)) return 'INDEX';
  return 'FOREX';
}

function getSymbolSpecs(symbol: string, assetClass: AssetCategory): {
  decimals: number;
  pipSize: number;
  contractSize: number;
} {
  const meta = findInstrumentMeta(symbol);
  if (meta) {
    return {
      decimals: meta.decimals ?? (assetClass === 'FOREX' ? 5 : 2),
      pipSize: meta.pipSize ?? (assetClass === 'FOREX' ? 0.0001 : 0.1),
      contractSize: meta.contractSize ?? 1,
    };
  }
  const s = symbol.toUpperCase();
  if (assetClass === 'FOREX') {
    const isJpy = s.includes('JPY');
    return { decimals: isJpy ? 3 : 5, pipSize: isJpy ? 0.01 : 0.0001, contractSize: 100000 };
  }
  if (assetClass === 'GOLD') return { decimals: 2, pipSize: 0.1, contractSize: 100 };
  if (assetClass === 'CRYPTO') return { decimals: s.includes('DOGE') || s.includes('XRP') ? 4 : 2, pipSize: 0.01, contractSize: 1 };
  return { decimals: 2, pipSize: 1, contractSize: 1 };
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]);
}

function splitClosedAndForming(candles: Candle[], timeframe: Timeframe): {
  closedCandles: Candle[];
  formingCandle: Candle | null;
} {
  if (candles.length === 0) return { closedCandles: [], formingCandle: null };
  const tfSec = getTimeframeSec(timeframe);
  const nowSec = Math.floor(Date.now() / 1000);
  const last = candles[candles.length - 1];
  if (nowSec - last.time < tfSec * 0.96 && candles.length > 2) {
    return {
      closedCandles: candles.slice(0, -1),
      formingCandle: last,
    };
  }
  return { closedCandles: candles, formingCandle: null };
}

export async function buildSharedEngineContext(
  rawSymbol: string,
  timeframe: Timeframe,
  config?: FusionEngineConfig
): Promise<SharedEngineContext> {
  const cfg = config ?? getFusionConfig();
  const symbol = resolveMarketSymbol(rawSymbol);
  const assetClass = classifyAsset(symbol);
  const specs = getSymbolSpecs(symbol, assetClass);
  const peerSymbol = ICT_SMT_PEER_MAP[symbol] || null;

  const [candleRes, quote, peerCandleRes] = await Promise.all([
    withTimeout(getMarketCandles(symbol, timeframe), 8000, { candles: [] } as { candles: Candle[] }).catch(
      () => ({ candles: [] as Candle[] })
    ),
    withTimeout(getMarketQuote(symbol), 4500, null).catch(() => null),
    peerSymbol
      ? withTimeout(getMarketCandles(peerSymbol, timeframe), 5000, { candles: [] } as { candles: Candle[] }).catch(
          () => ({ candles: [] as Candle[] })
        )
      : Promise.resolve({ candles: [] as Candle[] }),
  ]);

  const candles = Array.isArray(candleRes?.candles) ? candleRes.candles : [];
  const { closedCandles, formingCandle } = splitClosedAndForming(candles, timeframe);
  const livePrice =
    quote && Number.isFinite(quote.price) && quote.price > 0
      ? quote.price
      : candles.length > 0
        ? candles[candles.length - 1].close
        : 0;
  const spreadPrice =
    quote && Number.isFinite(quote.ask) && Number.isFinite(quote.bid) && quote.ask > quote.bid
      ? quote.ask - quote.bid
      : null;

  const volumeType: SharedEngineContext['volumeType'] =
    assetClass === 'CRYPTO'
      ? 'EXCHANGE_EXECUTED'
      : assetClass === 'FOREX' || assetClass === 'GOLD'
        ? 'TICK_VOLUME'
        : 'FUTURES_VOLUME';

  return {
    symbol,
    assetClass,
    timeframe,
    candles,
    closedCandles,
    formingCandle,
    livePrice,
    decimals: specs.decimals,
    pipSize: specs.pipSize,
    contractSize: specs.contractSize,
    spreadPrice,
    volumeType,
    config: cfg,
    peerCandles: Array.isArray(peerCandleRes?.candles) ? peerCandleRes.candles : undefined,
    peerSymbol,
  };
}

function deduplicateEvidence(engines: EngineAnalysisReport[]): AhFusionReport['deduplicatedEvidence'] {
  const bestByTag = new Map<string, EngineEvidenceItem>();
  let totalCount = 0;

  for (const eng of engines) {
    if (!eng.enabled) continue;
    for (const item of eng.evidence) {
      totalCount++;
      const existing = bestByTag.get(item.tag);
      if (!existing) {
        bestByTag.set(item.tag, item);
      } else {
        const takeNew =
          (item.confirmed && !existing.confirmed) ||
          (item.confirmed === existing.confirmed && item.weight > existing.weight);
        if (takeNew) bestByTag.set(item.tag, item);
      }
    }
  }

  const bullish: EngineEvidenceItem[] = [];
  const bearish: EngineEvidenceItem[] = [];
  const neutral: EngineEvidenceItem[] = [];
  for (const item of bestByTag.values()) {
    if (item.direction === 'BULLISH') bullish.push(item);
    else if (item.direction === 'BEARISH') bearish.push(item);
    else neutral.push(item);
  }
  bullish.sort((a, b) => b.weight - a.weight);
  bearish.sort((a, b) => b.weight - a.weight);

  return {
    bullish,
    bearish,
    neutral,
    duplicatesRemoved: Math.max(0, totalCount - bestByTag.size),
  };
}

export function resolveEngineConflicts(params: {
  engines: Record<EngineId, EngineAnalysisReport>;
  config: FusionEngineConfig;
  bullScore: number;
  bearScore: number;
  preTradeGatePassed: boolean;
  newsBlockedReason: string | null;
}): FusionConflictResolution {
  const { engines, config, bullScore, bearScore, preTradeGatePassed, newsBlockedReason } = params;
  const smc = engines.SMC.enabled ? engines.SMC.direction : 'WAIT';
  const ict = engines.ICT.enabled ? engines.ICT.direction : 'WAIT';

  let otherBuyCount = 0;
  let otherSellCount = 0;
  let otherWaitCount = 0;
  for (const id of ALL_ENGINE_IDS) {
    if (id === 'SMC' || id === 'ICT') continue;
    const e = engines[id];
    if (!e.enabled) continue;
    if (e.direction === 'BUY') otherBuyCount++;
    else if (e.direction === 'SELL') otherSellCount++;
    else otherWaitCount++;
  }

  const netEdge = bullScore - bearScore;

  if (!preTradeGatePassed) {
    return {
      scenario: 'BLOCKED_PRETRADE_DATA',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'WAIT',
      reason: 'Mandatory 4-category pre-trade verification gate did not pass.',
      romanUrduReason: '4-category pre-trade data verification pass nahi hui, is liye WAIT.',
    };
  }

  if (newsBlockedReason) {
    return {
      scenario: 'BLOCKED_NEWS_WINDOW',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'WAIT',
      reason: newsBlockedReason,
      romanUrduReason: `Bari news window guard active hai: ${newsBlockedReason}`,
    };
  }

  // Direct SMC vs ICT opposition — never force trade blindly
  if ((smc === 'BUY' && ict === 'SELL') || (smc === 'SELL' && ict === 'BUY')) {
    return {
      scenario: 'BUY_VS_SELL_CONFLICT',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'WAIT',
      reason: `Direct structural conflict: SMC=${smc} vs ICT=${ict}. Waiting for clean alignment.`,
      romanUrduReason: `SMC (${smc}) aur ICT (${ict}) ek doosray ke mukhalif hain. Confirmation tak WAIT karein.`,
    };
  }

  // Both SMC & ICT aligned
  if (smc === 'BUY' && ict === 'BUY') {
    if (otherSellCount > otherBuyCount + 1 && netEdge < config.minConflictGap) {
      return {
        scenario: 'BUY_VS_SELL_CONFLICT',
        smcDirection: smc,
        ictDirection: ict,
        otherBuyCount,
        otherSellCount,
        otherWaitCount,
        resolvedDirection: 'WAIT',
        reason: `SMC+ICT say BUY, but ${otherSellCount} supporting engines oppose BUY (net edge ${netEdge.toFixed(1)}).`,
        romanUrduReason: `SMC aur ICT BUY keh rahe hain magar ${otherSellCount} engines SELL mein hain.`,
      };
    }
    return {
      scenario: 'UNANIMOUS_BUY',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'BUY',
      reason: `SMC + ICT unanimously aligned BUY (${otherBuyCount} supporting BUY, net edge +${netEdge.toFixed(1)}).`,
      romanUrduReason: `SMC aur ICT dono BUY par muttafiq hain (+${otherBuyCount} aur engines sath hain).`,
    };
  }

  if (smc === 'SELL' && ict === 'SELL') {
    if (otherBuyCount > otherSellCount + 1 && Math.abs(netEdge) < config.minConflictGap) {
      return {
        scenario: 'BUY_VS_SELL_CONFLICT',
        smcDirection: smc,
        ictDirection: ict,
        otherBuyCount,
        otherSellCount,
        otherWaitCount,
        resolvedDirection: 'WAIT',
        reason: `SMC+ICT say SELL, but ${otherBuyCount} supporting engines oppose SELL (net edge ${netEdge.toFixed(1)}).`,
        romanUrduReason: `SMC aur ICT SELL keh rahe hain magar ${otherBuyCount} engines BUY mein hain.`,
      };
    }
    return {
      scenario: 'UNANIMOUS_SELL',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'SELL',
      reason: `SMC + ICT unanimously aligned SELL (${otherSellCount} supporting SELL, net edge ${netEdge.toFixed(1)}).`,
      romanUrduReason: `SMC aur ICT dono SELL par muttafiq hain (+${otherSellCount} aur engines sath hain).`,
    };
  }

  // One core engine directional + other WAIT (allow only when broad confluence backs it clearly)
  if ((smc === 'BUY' && ict === 'WAIT') || (smc === 'WAIT' && ict === 'BUY')) {
    const clearBacking = otherBuyCount >= 2 && otherSellCount === 0 && netEdge >= config.minConflictGap;
    return {
      scenario: 'BUY_WITH_WAIT',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: clearBacking ? 'BUY' : 'WAIT',
      reason: clearBacking
        ? `Partial core BUY backed by ${otherBuyCount} engines with zero opposition (net edge +${netEdge.toFixed(1)}).`
        : `One core engine signals BUY while the other is WAIT (need >=2 supporting engines, 0 opposing, gap >=${config.minConflictGap}).`,
      romanUrduReason: clearBacking
        ? `Ek core engine BUY aur ${otherBuyCount} supporting engines mukammal sath hain.`
        : `Ek core engine BUY hai magar doosra WAIT hai — abhi mukammal confirmation baki hai.`,
    };
  }

  if ((smc === 'SELL' && ict === 'WAIT') || (smc === 'WAIT' && ict === 'SELL')) {
    const clearBacking = otherSellCount >= 2 && otherBuyCount === 0 && -netEdge >= config.minConflictGap;
    return {
      scenario: 'SELL_WITH_WAIT',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: clearBacking ? 'SELL' : 'WAIT',
      reason: clearBacking
        ? `Partial core SELL backed by ${otherSellCount} engines with zero opposition (net edge ${netEdge.toFixed(1)}).`
        : `One core engine signals SELL while the other is WAIT (need >=2 supporting engines, 0 opposing, gap >=${config.minConflictGap}).`,
      romanUrduReason: clearBacking
        ? `Ek core engine SELL aur ${otherSellCount} supporting engines mukammal sath hain.`
        : `Ek core engine SELL hai magar doosra WAIT hai — abhi mukammal confirmation baki hai.`,
    };
  }

  // Both core engines WAIT — allow multi-engine breakout only on overwhelming non-conflicting consensus
  if (otherBuyCount >= 4 && otherSellCount === 0 && netEdge >= config.minConflictGap + 6) {
    return {
      scenario: 'BUY_WITH_WAIT',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'BUY',
      reason: `Strong consensus BUY across ${otherBuyCount} quantitative engines with zero opposing signals.`,
      romanUrduReason: `${otherBuyCount} quantitative engines BUY par muttafiq hain aur koi opposing signal nahi.`,
    };
  }
  if (otherSellCount >= 4 && otherBuyCount === 0 && -netEdge >= config.minConflictGap + 6) {
    return {
      scenario: 'SELL_WITH_WAIT',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'SELL',
      reason: `Strong consensus SELL across ${otherSellCount} quantitative engines with zero opposing signals.`,
      romanUrduReason: `${otherSellCount} quantitative engines SELL par muttafiq hain aur koi opposing signal nahi.`,
    };
  }

  if (otherBuyCount > 0 && otherSellCount > 0) {
    return {
      scenario: 'BUY_VS_SELL_CONFLICT',
      smcDirection: smc,
      ictDirection: ict,
      otherBuyCount,
      otherSellCount,
      otherWaitCount,
      resolvedDirection: 'WAIT',
      reason: `Mixed signals across engines (${otherBuyCount} BUY vs ${otherSellCount} SELL, ${otherWaitCount} WAIT).`,
      romanUrduReason: `Engines mein ikhtilaf hai (${otherBuyCount} BUY vs ${otherSellCount} SELL). Saf setup tak WAIT.`,
    };
  }

  return {
    scenario: 'ALL_WAIT',
    smcDirection: smc,
    ictDirection: ict,
    otherBuyCount,
    otherSellCount,
    otherWaitCount,
    resolvedDirection: 'WAIT',
    reason: 'All active engines are currently waiting for high-probability confirmed triggers.',
    romanUrduReason: 'Tamam active engines abhi clear confirmation trigger ka intezar kar rahe hain.',
  };
}

function getRealHistoricalWinRate(symbol: string, timeframe: Timeframe): {
  winRatePct: number | null;
  sampleSize: number;
  note: string;
} {
  try {
    const history = listBacktestHistory().filter(
      (h) =>
        h.config.symbol.toUpperCase() === symbol.toUpperCase() &&
        h.config.timeframe === timeframe &&
        h.metrics.totalTrades >= 10
    );
    if (history.length === 0) {
      return {
        winRatePct: null,
        sampleSize: 0,
        note: 'No executed backtest sample (>=10 trades) stored for this symbol & timeframe. Quality score is rule-based, NOT win probability.',
      };
    }
    const latest = history[0];
    return {
      winRatePct: Number(latest.metrics.winRatePct.toFixed(1)),
      sampleSize: latest.metrics.totalTrades,
      note: `From simulated historical backtest (${latest.config.strategyId}, ${latest.config.startDate} to ${latest.config.endDate}, ${latest.metrics.totalTrades} trades). Past results do not guarantee future returns.`,
    };
  } catch {
    return {
      winRatePct: null,
      sampleSize: 0,
      note: 'Historical backtest lookup unavailable. Quality score is rule-based, NOT win probability.',
    };
  }
}

export function evaluateAllEnginesPure(params: {
  ctx: SharedEngineContext;
  calendar: EconomicCalendarResult | null;
  marketIntel: MarketDataBundle | null;
  sentiment: SentimentAnalysisBundle | null;
  footprint: FootprintAnalysisSummary | null;
  ilie: IlieSnapshotPayload | null;
  forexLiquidity: ForexLiquidityHeatmapResponse | null;
  nowMs?: number;
}): AhFusionReport {
  const { ctx, calendar, marketIntel, sentiment, footprint, ilie, forexLiquidity } = params;
  const nowMs = params.nowMs ?? Date.now();
  const cfg = ctx.config;

  // Evaluate 11 technical/quantitative engines
  const rawEngines: Record<EngineId, EngineAnalysisReport> = {
    SMC: evaluateSmcEngine(ctx),
    ICT: evaluateIctEngine(ctx),
    EMA: evaluateFullEmaEngine(ctx),
    VWAP_VP: evaluateVwapAndVolumeProfileEngine(ctx),
    BOLLINGER_ATR: evaluateBollingerAtrEngine(ctx),
    PRICE_ACTION: evaluatePriceActionEngine(ctx),
    CHART_PATTERNS: evaluateChartPatternsEngine(ctx),
    HARMONICS: evaluateHarmonicsEngine(ctx),
    ELLIOTT_WAVE: evaluateElliottWaveEngine(ctx),
    GANN: evaluateGannEngine(ctx),
    WYCKOFF_VSA: evaluateWyckoffVsaEngine(ctx),
    NEWS_EVENT: null as unknown as EngineAnalysisReport,
  };

  // Pre-compute news plan & gate
  const newsPlanInitial = evaluateNewsTradingPlan({ ctx, calendar, nowMs });
  rawEngines.NEWS_EVENT = buildNewsEngineReport(ctx, newsPlanInitial);

  // Respect config enabled flags
  for (const id of ALL_ENGINE_IDS) {
    rawEngines[id].enabled = cfg.enabledEngines[id] !== false;
  }

  const preTradeGate = evaluatePreTradeGate({
    ctx,
    marketIntel,
    sentiment,
    footprint,
    ilie,
    forexLiquidity,
    nowMs,
  });

  // Deduplicate evidence across engines by root tag
  const engineList = ALL_ENGINE_IDS.map((id) => rawEngines[id]);
  const dedup = deduplicateEvidence(engineList);

  // Weighted bull / bear scoring (strictly rule-based quality, NOT win probability)
  let bullWeighted = 0;
  let bearWeighted = 0;
  let weightSum = 0;
  let activeEngineCount = 0;
  for (const eng of engineList) {
    if (!eng.enabled) continue;
    activeEngineCount++;
    const w = cfg.engineWeights[eng.engineId] ?? 1.0;
    weightSum += w;
    if (eng.bias === 'BULLISH' || eng.direction === 'BUY') {
      bullWeighted += w * (eng.confidenceScore / 100);
    } else if (eng.bias === 'BEARISH' || eng.direction === 'SELL') {
      bearWeighted += w * (eng.confidenceScore / 100);
    }
  }
  const bullScore = weightSum > 0 ? Number(clamp((bullWeighted / weightSum) * 100, 0, 100).toFixed(1)) : 0;
  const bearScore = weightSum > 0 ? Number(clamp((bearWeighted / weightSum) * 100, 0, 100).toFixed(1)) : 0;
  const netEdge = Number((bullScore - bearScore).toFixed(1));

  const newsBlockedReason =
    newsPlanInitial.nearestEvent &&
    newsPlanInitial.nearestEvent.phase === 'ACTIVE_RELEASE_WINDOW' &&
    newsPlanInitial.nearestEvent.impact === 'HIGH' &&
    !newsPlanInitial.nearestEvent.releaseVerified
      ? `Active release window (${newsPlanInitial.nearestEvent.title}) awaiting verified print.`
      : null;

  const conflictResolution = resolveEngineConflicts({
    engines: rawEngines,
    config: cfg,
    bullScore,
    bearScore,
    preTradeGatePassed: preTradeGate.overallStatus === 'PASS',
    newsBlockedReason,
  });

  // Only corrupt/insufficient OHLC prevents generating defensible price levels.
  // Missing/conflicting supplementary feeds and confidence scores below 65 NEVER suppress identifiable setups.
  const ohclUsable =
    preTradeGate.overallStatus !== 'FAIL' &&
    ctx.closedCandles.length >= 20 &&
    ctx.livePrice > 0 &&
    Number.isFinite(ctx.livePrice);

  const atr = ohclUsable
    ? (calcAtrLast(ctx.closedCandles, 14, 'RMA') || Math.max(ctx.livePrice * 0.0025, ctx.pipSize * 5))
    : 0;
  const entryBase = ctx.livePrice > 0 ? ctx.livePrice : (ctx.closedCandles[ctx.closedCandles.length - 1]?.close ?? 0);

  const techCat = preTradeGate.categories.find((c) => c.category === 'TECHNICAL_INDICATORS');
  const sentCat = preTradeGate.categories.find((c) => c.category === 'SENTIMENTALS');
  const liqCat = preTradeGate.categories.find((c) => c.category === 'LIQUIDITY_HEATMAP');
  const fpCat = preTradeGate.categories.find((c) => c.category === 'FOOTPRINT_ORDERFLOW');

  const htfBiasRaw =
    ctx.mtfSnapshots?.['4H'] ||
    ctx.mtfSnapshots?.['1D'] ||
    (rawEngines.EMA.bias !== 'NEUTRAL' ? rawEngines.EMA.bias : 'UNKNOWN');
  const ltfBiasRaw =
    rawEngines.SMC.bias !== 'NEUTRAL'
      ? rawEngines.SMC.bias
      : rawEngines.PRICE_ACTION.bias !== 'NEUTRAL'
        ? rawEngines.PRICE_ACTION.bias
        : rawEngines.ICT.bias !== 'NEUTRAL'
          ? rawEngines.ICT.bias
          : 'NEUTRAL';

  let finalNewsPlan = newsPlanInitial;
  const candidateOpportunities: CandidateTradeOpportunity[] = [];

  const buildSideOpportunity = (dir: 'BUY' | 'SELL'): CandidateTradeOpportunity | null => {
    if (!ohclUsable) return null;
    const isBuy = dir === 'BUY';
    const sideBias = isBuy ? 'BULLISH' : 'BEARISH';
    const oppBias = isBuy ? 'BEARISH' : 'BULLISH';
    const sideEngines = engineList.filter((e) => e.enabled && (e.direction === dir || e.bias === sideBias));
    const exactEngines = engineList.filter((e) => e.enabled && e.direction === dir);
    const opposing = engineList.filter((e) => e.enabled && (e.direction === (isBuy ? 'SELL' : 'BUY') || e.bias === oppBias));
    const hasIdentifiable =
      exactEngines.length > 0 ||
      (sideEngines.length > 0 && (sideBias === 'BULLISH' ? bullScore >= bearScore : bearScore > bullScore));
    if (!hasIdentifiable) return null;

    const slCandidates = exactEngines.filter((e) => e.levels?.valid).map((e) => e.levels!.stopLoss);
    const fallbackSl = isBuy ? entryBase - atr * 1.4 : entryBase + atr * 1.4;
    const rawSlAnchor =
      rawEngines.SMC.direction === dir && rawEngines.SMC.levels?.valid
        ? rawEngines.SMC.levels.stopLoss
        : rawEngines.ICT.direction === dir && rawEngines.ICT.levels?.valid
          ? rawEngines.ICT.levels.stopLoss
          : slCandidates.length > 0
            ? slCandidates[Math.floor(slCandidates.length / 2)]
            : fallbackSl;

    let persistedOriginalSl: number | null = finalNewsPlan.permanentOriginalStopLoss;
    if (finalNewsPlan.tp1OnlyModeActive && finalNewsPlan.nearestEvent) {
      const saved = persistOriginalNewsStopLoss({
        symbol: ctx.symbol,
        eventId: finalNewsPlan.nearestEvent.eventId,
        eventTitle: finalNewsPlan.nearestEvent.title,
        direction: dir,
        originalStopLoss: rawSlAnchor,
      });
      if (saved) {
        persistedOriginalSl = saved.originalStopLoss;
        finalNewsPlan = {
          ...finalNewsPlan,
          permanentOriginalStopLoss: saved.originalStopLoss,
          slPersistedKey: saved.key,
        };
      }
    }

    const built = buildValidatedTradeLevels({
      direction: dir,
      entry: entryBase,
      slAnchor: rawSlAnchor,
      atr,
      decimals: ctx.decimals,
      minRR: cfg.minRiskReward,
      tp1OnlyMode: finalNewsPlan.tp1OnlyModeActive,
      persistedOriginalSl,
    });
    if (!built.valid) return null;

    // Classify setup style honestly (never disguise unconfirmed/countertrend as CONFIRMED)
    const isCountertrend =
      (isBuy && htfBiasRaw === 'BEARISH') || (!isBuy && htfBiasRaw === 'BULLISH');
    const isCleanConfirmed =
      conflictResolution.resolvedDirection === dir &&
      preTradeGate.overallStatus === 'PASS' &&
      !newsBlockedReason &&
      !isCountertrend &&
      opposing.length === 0;
    const tags: SetupStyleTag[] = [];
    if (isCleanConfirmed) tags.push('CONFIRMED');
    else tags.push('DEVELOPING');
    if (isCountertrend) tags.push('COUNTERTREND');
    if (rawEngines.CHART_PATTERNS.direction === dir || rawEngines.BOLLINGER_ATR.simpleExplanation.toLowerCase().includes('breakout')) {
      tags.push('BREAKOUT');
    }
    if (rawEngines.WYCKOFF_VSA.direction === dir || rawEngines.HARMONICS.direction === dir || rawEngines.SMC.simpleExplanation.toLowerCase().includes('sweep')) {
      tags.push('REVERSAL');
    }
    if (rawEngines.EMA.direction === dir && !isCountertrend) {
      tags.push('CONTINUATION');
    }
    if (rawEngines.VWAP_VP.direction === dir || rawEngines.PRICE_ACTION.simpleExplanation.toLowerCase().includes('pullback')) {
      tags.push('PULLBACK');
    }
    const primaryStyle: SetupStyleTag = isCountertrend
      ? 'COUNTERTREND'
      : isCleanConfirmed
        ? 'CONFIRMED'
        : tags.includes('REVERSAL')
          ? 'REVERSAL'
          : tags.includes('BREAKOUT')
            ? 'BREAKOUT'
            : tags.includes('CONTINUATION')
              ? 'CONTINUATION'
              : tags.includes('PULLBACK')
                ? 'PULLBACK'
                : 'DEVELOPING';

    const sideScoreRaw = isBuy ? bullScore : bearScore;
    const sideEvidence = isBuy ? dedup.bullish : dedup.bearish;
    const oppEvidence = isBuy ? dedup.bearish : dedup.bullish;
    const evidenceBonus = Math.min(18, sideEvidence.length * 2.5);
    const gateDrag = preTradeGate.overallStatus === 'PASS' ? 0 : 8;
    const oppConf = Math.round(clamp(sideScoreRaw * 0.85 + evidenceBonus - gateDrag + 12, 0, 100));

    const riskWarnings: string[] = [];
    if (isCountertrend) riskWarnings.push(`Countertrend vs HTF bias (${htfBiasRaw}). Reduce risk or wait for HTF shift.`);
    if (oppConf < 65) riskWarnings.push(`Confidence ${oppConf}/100 (moderate/lower tier — trader decides execution).`);
    if (opposing.length > 0) riskWarnings.push(`${opposing.length} engine(s) lean opposite (${opposing.map((e) => e.engineId).join(', ')}).`);
    if (preTradeGate.blockingCategories.length > 0) {
      riskWarnings.push(`Incomplete/conflicted supplementary data: ${preTradeGate.blockingCategories.join(', ')}.`);
    }
    if (preTradeGate.proxyWarnings.length > 0) {
      riskWarnings.push(`Proxy data disclosure: ${preTradeGate.proxyWarnings.join(' | ')}.`);
    }
    if (newsBlockedReason) riskWarnings.push(newsBlockedReason);
    if (finalNewsPlan.tp1OnlyModeActive) riskWarnings.push('News TP1-Only Mode active — TP2/TP3 disabled and original SL locked.');
    const effectiveRr = finalNewsPlan.tp1OnlyModeActive ? built.riskRewardTp1 : (built.riskRewardTp2 ?? built.riskRewardTp1);
    if (effectiveRr < cfg.minRiskReward) riskWarnings.push(`Risk/Reward ${effectiveRr} is below reference target ${cfg.minRiskReward}.`);

    const entryCondition = isCleanConfirmed
      ? `Market entry active near ${built.entryPrice} (zone ${built.entryZoneLow}–${built.entryZoneHigh}) with SL ${built.stopLoss}.`
      : `Conditional ${dir} near ${built.entryZoneLow}–${built.entryZoneHigh}: await closed ${ctx.timeframe} ${isBuy ? 'bullish' : 'bearish'} confirmation candle${isCountertrend ? ' (countertrend LTF scalp)' : ''}.`;

    return {
      id: `opp_${dir}_${crypto.randomBytes(4).toString('hex')}`,
      direction: dir,
      setupStyle: primaryStyle,
      setupTags: Array.from(new Set(tags)),
      isConfirmed: isCleanConfirmed,
      entryPrice: built.entryPrice,
      entryZoneLow: built.entryZoneLow,
      entryZoneHigh: built.entryZoneHigh,
      stopLoss: built.stopLoss,
      originalStopLoss: built.originalStopLoss,
      tp1: built.tp1,
      tp2: built.tp2,
      tp3: built.tp3,
      riskRewardTp1: built.riskRewardTp1,
      riskRewardTp2: built.riskRewardTp2,
      riskRewardTp3: built.riskRewardTp3,
      tp1OnlyMode: built.tp1OnlyMode,
      confidenceScore: oppConf,
      sourceEngines: sideEngines.map((e) => e.engineId),
      htfBias: String(htfBiasRaw),
      ltfBias: String(ltfBiasRaw),
      marketStructure: rawEngines.SMC.simpleExplanation,
      liquiditySummary: liqCat?.summary || 'UNAVAILABLE',
      sentimentSummary: sentCat?.summary || 'UNAVAILABLE',
      footprintSummary: fpCat?.summary || 'UNAVAILABLE',
      emaAlignment: rawEngines.EMA.simpleExplanation,
      supportingEvidence: sideEvidence.slice(0, 8).map((e) => `${e.source}: ${e.label}`),
      conflictingEvidence: oppEvidence.slice(0, 8).map((e) => `${e.source}: ${e.label}`),
      invalidation: `Invalidated beyond Stop Loss ${built.stopLoss}${finalNewsPlan.permanentOriginalStopLoss ? ' (permanent news SL locked)' : ''}.`,
      entryCondition,
      riskWarnings,
    };
  };

  const buyOpp = buildSideOpportunity('BUY');
  const sellOpp = buildSideOpportunity('SELL');
  if (buyOpp) candidateOpportunities.push(buyOpp);
  if (sellOpp) candidateOpportunities.push(sellOpp);
  candidateOpportunities.sort((a, b) => b.confidenceScore - a.confidenceScore);

  // Global BUY/SELL Decision Engine: NEVER emit NO_TRADE or WAIT as final directional output.
  // Direction is computed transparently from bullScore vs bearScore; Execution Status is strictly separated.
  const primaryOpp = candidateOpportunities[0] || null;
  const dominantDirection: 'BUY' | 'SELL' =
    bullScore > bearScore
      ? 'BUY'
      : bearScore > bullScore
        ? 'SELL'
        : conflictResolution.resolvedDirection === 'BUY' || conflictResolution.resolvedDirection === 'SELL'
          ? conflictResolution.resolvedDirection
          : htfBiasRaw === 'BEARISH'
            ? 'SELL'
            : primaryOpp?.direction || 'BUY';

  const blockingReasons: string[] = [];
  if (!ohclUsable) {
    blockingReasons.push('Corrupt or insufficient OHLC candle history — cannot compute defensible levels.');
  }
  if (preTradeGate.overallStatus !== 'PASS') {
    blockingReasons.push(
      `Mandatory pre-trade gate status is ${preTradeGate.overallStatus}: ${preTradeGate.blockingCategories.join(', ') || 'verification incomplete'}.`
    );
  }
  if (conflictResolution.resolvedDirection !== 'BUY' && conflictResolution.resolvedDirection !== 'SELL' && conflictResolution.reason) {
    blockingReasons.push(conflictResolution.reason);
  }
  if (!techCat || techCat.status !== 'VERIFIED') {
    blockingReasons.push('Technical OHLC data unavailable or invalid.');
  }

  const executionStatus: NonNullable<AhFusionReport['executionStatus']> =
    !ohclUsable || !techCat || techCat.status !== 'VERIFIED'
      ? 'INVALID PRICE'
      : newsBlockedReason || preTradeGate.overallStatus === 'FAIL' || conflictResolution.scenario === 'BUY_VS_SELL_CONFLICT'
        ? 'RISK BLOCKED'
        : primaryOpp?.isConfirmed && conflictResolution.resolvedDirection === dominantDirection && preTradeGate.overallStatus === 'PASS'
          ? 'CONFIRMED'
          : 'PENDING CONFIRMATION';

  const finalDecision: EngineDirection = dominantDirection;

  // Informational warnings (never silently erase failed mandatory gates)
  const riskWarnings: string[] = primaryOpp ? [...primaryOpp.riskWarnings] : [];

  const levels = primaryOpp
    ? {
        entryPrice: primaryOpp.entryPrice,
        entryZoneLow: primaryOpp.entryZoneLow,
        entryZoneHigh: primaryOpp.entryZoneHigh,
        stopLoss: primaryOpp.stopLoss,
        originalStopLoss: primaryOpp.originalStopLoss,
        tp1: primaryOpp.tp1,
        tp2: primaryOpp.tp2,
        tp3: primaryOpp.tp3,
        riskRewardTp1: primaryOpp.riskRewardTp1,
        riskRewardTp2: primaryOpp.riskRewardTp2,
        riskRewardTp3: primaryOpp.riskRewardTp3,
        tp1OnlyMode: primaryOpp.tp1OnlyMode,
        valid: true,
        validationError: null,
      }
    : null;

  // Honest rule-based quality score (informational ONLY — NOT a trade-generation switch!)
  const dominantScore = Math.max(bullScore, bearScore);
  const evidenceBonus = Math.min(
    18,
    (finalDecision === 'BUY' ? dedup.bullish.length : finalDecision === 'SELL' ? dedup.bearish.length : Math.max(dedup.bullish.length, dedup.bearish.length)) * 2.5
  );
  const gatePenalty = preTradeGate.overallStatus === 'PASS' ? 0 : preTradeGate.overallStatus === 'WAIT' ? 8 : 30;
  const qualityScore = primaryOpp
    ? primaryOpp.confidenceScore
    : Math.round(clamp(dominantScore * 0.85 + evidenceBonus - gatePenalty + 12, 0, 100));

  const agreeingEngines: EngineId[] = [];
  const opposingEngines: EngineId[] = [];
  const waitingEngines: EngineId[] = [];
  for (const id of ALL_ENGINE_IDS) {
    const e = rawEngines[id];
    if (!e.enabled) continue;
    if (finalDecision === 'BUY' || finalDecision === 'SELL') {
      if (e.direction === finalDecision || e.bias === (finalDecision === 'BUY' ? 'BULLISH' : 'BEARISH')) {
        agreeingEngines.push(id);
      } else if (e.direction === 'BUY' || e.direction === 'SELL') {
        opposingEngines.push(id);
      } else {
        waitingEngines.push(id);
      }
    } else {
      if (e.direction === 'BUY' || e.direction === 'SELL') agreeingEngines.push(id);
      else waitingEngines.push(id);
    }
  }

  const setupState: SetupLifecycleState = !ohclUsable
    ? 'INVALIDATED'
    : primaryOpp?.isConfirmed
      ? 'CONFIRMED'
      : primaryOpp
        ? 'DEVELOPING'
        : Math.max(bullScore, bearScore) >= 35
          ? 'DEVELOPING'
          : 'DETECTED';

  const setupStyle: SetupStyleTag | undefined = primaryOpp?.setupStyle;
  const setupTags: SetupStyleTag[] | undefined = primaryOpp?.setupTags;
  const entryCondition: string | undefined = primaryOpp?.entryCondition;

  const developingTriggers: string[] = [];
  if (setupState !== 'CONFIRMED') {
    for (const id of ['SMC', 'ICT', 'EMA', 'VWAP_VP', 'PRICE_ACTION'] as EngineId[]) {
      const m = rawEngines[id].missingConditions[0];
      if (m) developingTriggers.push(`${id}: ${m}`);
    }
    if (preTradeGate.blockingCategories.length > 0) {
      developingTriggers.unshift(`Data Warnings: ${preTradeGate.blockingCategories.join(', ')}`);
    }
  }

  const hist = getRealHistoricalWinRate(ctx.symbol, ctx.timeframe);

  const dataSources: AhFusionReport['dataSources'] = preTradeGate.categories.map((c) => ({
    name: c.label,
    status: c.status,
    dataType: c.dataType,
    detail: `${c.source}${c.isProxy ? ' [PROXY]' : ''} — ${c.summary}`,
  }));
  dataSources.push({
    name: 'Economic News Calendar',
    status:
      finalNewsPlan.status === 'CALENDAR_UNAVAILABLE'
        ? 'UNAVAILABLE'
        : finalNewsPlan.status === 'CALENDAR_STALE'
          ? 'STALE'
          : 'VERIFIED',
    dataType: finalNewsPlan.status === 'CALENDAR_UNAVAILABLE' ? 'UNAVAILABLE' : 'REAL_EXCHANGE',
    detail: finalNewsPlan.tradingGuidance,
  });

  const invalidation =
    primaryOpp
      ? primaryOpp.invalidation
      : 'No defensible entry or invalidation level available on current OHLC data.';

  const simpleSummary = `AH Fusion: ${dominantDirection} [${executionStatus}] ${ctx.symbol} (${ctx.timeframe}) | Bull ${bullScore}/100 vs Bear ${bearScore}/100 | Confidence ${qualityScore}/100 | ${agreeingEngines.length} aligned / ${opposingEngines.length} opposing${finalNewsPlan.tp1OnlyModeActive ? ' | NEWS TP1-ONLY ACTIVE' : ''}. ${conflictResolution.reason}`;

  const romanUrduSummary = `AH Fusion: ${dominantDirection} [${executionStatus}] ${ctx.symbol} (${ctx.timeframe}) | Bull ${bullScore}/100 vs Bear ${bearScore}/100 | Confidence ${qualityScore}/100 | ${agreeingEngines.length} engines sath / ${opposingEngines.length} mukhalif${finalNewsPlan.tp1OnlyModeActive ? ' | Sirf TP1 news guard active' : ''}.`;

  return {
    id: `fus_${crypto.randomBytes(6).toString('hex')}`,
    symbol: ctx.symbol,
    assetClass: ctx.assetClass,
    timeframe: ctx.timeframe,
    currentPrice: roundPx(ctx.livePrice, ctx.decimals),
    generatedAt: new Date(nowMs).toISOString(),
    finalDecision,
    dominantDirection,
    executionStatus,
    setupState,
    setupStyle,
    setupTags,
    entryCondition,
    riskWarnings,
    candidateOpportunities,
    qualityScore,
    bullScore,
    bearScore,
    netEdge,
    historicalWinRatePct: hist.winRatePct,
    historicalSampleSize: hist.sampleSize,
    historicalSourceNote: hist.note,
    levels,
    invalidation,
    preTradeGate,
    newsPlan: finalNewsPlan,
    conflictResolution,
    engines: rawEngines,
    deduplicatedEvidence: dedup,
    activeEngineCount,
    agreeingEngines,
    opposingEngines,
    waitingEngines,
    blockingReasons,
    developingTriggers: developingTriggers.slice(0, 6),
    simpleSummary,
    romanUrduSummary,
    dataSources,
    disclaimer:
      'Analysis is evidence-based setup generation — NOT financial advice and NOT a guarantee of profit. Confidence score is informational only and never blocks setup visibility. The user makes the final execution decision.',
  };
}

export async function runAhFusionAnalysis(
  rawSymbol: string,
  timeframe: Timeframe = '1H',
  options?: { forceRefresh?: boolean }
): Promise<AhFusionReport> {
  const config = getFusionConfig();
  const ctx = await buildSharedEngineContext(rawSymbol, timeframe, config);
  const forceRefresh = Boolean(options?.forceRefresh);

  const [marketIntel, sentRes, footprint, calendar, ilie, forexLiquidity] = await Promise.all([
    withTimeout(
      getMarketIntelligence(ctx.symbol, { interval: timeframe, forceRefresh }),
      6500,
      null
    ).catch(() => null),
    withTimeout(
      getSentimentAnalysis({ symbol: ctx.symbol, analysisTimeframe: timeframe, forceRefresh }),
      6500,
      null
    ).catch(() => null),
    withTimeout(
      getFootprintData(ctx.symbol, timeframe, { limit: 12, forceRefresh }),
      6500,
      null
    ).catch(() => null),
    withTimeout(getEconomicCalendar(), 4500, null).catch(() => null),
    ctx.assetClass === 'CRYPTO'
      ? withTimeout(
          getInstitutionalLiquidityIntelligence(ctx.symbol, timeframe, { forceRefresh }),
          6500,
          null
        ).catch(() => null)
      : Promise.resolve(null),
    ctx.assetClass !== 'CRYPTO'
      ? withTimeout(
          getForexLiquidityHeatmap({ symbol: ctx.symbol, timeframe, forceRefresh }),
          6500,
          null
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

  return evaluateAllEnginesPure({
    ctx,
    calendar,
    marketIntel,
    sentiment: sentRes?.bundle ?? null,
    footprint,
    ilie,
    forexLiquidity,
  });
}

export async function runSingleEngineAnalysis(
  engineId: EngineId,
  rawSymbol: string,
  timeframe: Timeframe = '1H'
): Promise<EngineAnalysisReport> {
  const report = await runAhFusionAnalysis(rawSymbol, timeframe);
  return report.engines[engineId];
}

export async function scanMarketOpportunities(
  symbols?: string[],
  timeframe: Timeframe = '1H',
  limit = 8
): Promise<MarketOpportunityScanItem[]> {
  const list = (symbols && symbols.length > 0 ? symbols : SCAN_DEFAULT_SYMBOLS).slice(0, Math.max(1, Math.min(12, limit)));
  const results = await Promise.all(
    list.map(async (sym): Promise<MarketOpportunityScanItem | null> => {
      try {
        const r = await runAhFusionAnalysis(sym, timeframe);
        return {
          symbol: r.symbol,
          assetClass: r.assetClass,
          timeframe: r.timeframe,
          currentPrice: r.currentPrice,
          finalDecision: r.finalDecision,
          dominantDirection: r.dominantDirection,
          executionStatus: r.executionStatus,
          setupState: r.setupState,
          qualityScore: r.qualityScore,
          bullScore: r.bullScore,
          bearScore: r.bearScore,
          preTradeStatus: r.preTradeGate.overallStatus,
          newsStatus: r.newsPlan.status,
          riskReward: r.levels ? (r.levels.tp1OnlyMode ? r.levels.riskRewardTp1 : r.levels.riskRewardTp2 ?? r.levels.riskRewardTp1) : null,
          topReason: r.conflictResolution.reason,
          blockingReason: r.blockingReasons[0] ?? null,
          evaluatedAt: r.generatedAt,
        };
      } catch {
        return null;
      }
    })
  );
  return results
    .filter((x): x is MarketOpportunityScanItem => x !== null)
    .sort((a, b) => {
      const aAct = a.executionStatus === 'CONFIRMED' ? 2 : a.executionStatus === 'PENDING CONFIRMATION' ? 1 : 0;
      const bAct = b.executionStatus === 'CONFIRMED' ? 2 : b.executionStatus === 'PENDING CONFIRMATION' ? 1 : 0;
      if (bAct !== aAct) return bAct - aAct;
      return b.qualityScore - a.qualityScore;
    });
}

export function buildFusionAiContextBlock(report: AhFusionReport): string {
  const lines: string[] = [
    `=== AH FUSION 12-ENGINE INSTITUTIONAL VERIFICATION (${report.symbol} ${report.timeframe}) ===`,
    `Dominant Direction: ${report.dominantDirection || report.finalDecision} | Execution Status: ${report.executionStatus || 'PENDING CONFIRMATION'} | Setup State: ${report.setupState} | Rule-Based Quality Score: ${report.qualityScore}/100 (NOT win probability)`,
    `Bull Score: ${report.bullScore} | Bear Score: ${report.bearScore} | Net Edge: ${report.netEdge}`,
    `Historical Backtest Win Rate: ${report.historicalWinRatePct !== null ? `${report.historicalWinRatePct}% (n=${report.historicalSampleSize})` : 'N/A (no backtest sample >=10 trades)'}`,
    `Conflict Resolution: [${report.conflictResolution.scenario}] ${report.conflictResolution.reason}`,
    `4-Category Pre-Trade Gate: ${report.preTradeGate.overallStatus} (${report.preTradeGate.passedCount}/4)`,
  ];
  for (const cat of report.preTradeGate.categories) {
    lines.push(
      `  - ${cat.label}: ${cat.status} | bias=${cat.bias} | source=${cat.source}${cat.isProxy ? ' [PROXY]' : ''} | ${cat.summary}`
    );
  }
  lines.push(
    `News Plan: ${report.newsPlan.status} | TP1-Only=${report.newsPlan.tp1OnlyModeActive ? 'ACTIVE' : 'OFF'}${report.newsPlan.permanentOriginalStopLoss ? ` | Locked Original SL=${report.newsPlan.permanentOriginalStopLoss}` : ''}`
  );
  lines.push('Engines Matrix:');
  for (const id of ALL_ENGINE_IDS) {
    const e = report.engines[id];
    if (!e.enabled) continue;
    lines.push(
      `  - ${id}: ${e.direction} (bias=${e.bias}, q=${e.confidenceScore}, state=${e.setupState}) — ${e.simpleExplanation}`
    );
  }
  if (report.levels) {
    lines.push(
      `Validated Levels: Entry=${report.levels.entryPrice} SL=${report.levels.stopLoss} (orig=${report.levels.originalStopLoss}) TP1=${report.levels.tp1} TP2=${report.levels.tp2 ?? 'DISABLED(TP1-ONLY)'} TP3=${report.levels.tp3 ?? 'DISABLED(TP1-ONLY)'} RR1=${report.levels.riskRewardTp1}`
    );
  }
  lines.push(
    `Deduplicated Evidence: ${report.deduplicatedEvidence.bullish.length} bull / ${report.deduplicatedEvidence.bearish.length} bear (${report.deduplicatedEvidence.duplicatesRemoved} duplicates removed)`
  );
  if (report.candidateOpportunities && report.candidateOpportunities.length > 0) {
    lines.push('Candidate Opportunities (No Hard Confidence Blocking — User Decides Execution):');
    for (const opp of report.candidateOpportunities) {
      lines.push(
        `  * ${opp.direction} [${opp.setupStyle}] q=${opp.confidenceScore}/100 confirmed=${opp.isConfirmed} Entry=${opp.entryPrice} SL=${opp.stopLoss} TP1=${opp.tp1} TP2=${opp.tp2 ?? 'TP1-ONLY'} TP3=${opp.tp3 ?? 'TP1-ONLY'} RR1=${opp.riskRewardTp1} | HTF=${opp.htfBias} LTF=${opp.ltfBias} | Trigger: ${opp.entryCondition}`
      );
      if (opp.riskWarnings.length > 0) {
        lines.push(`    Risks: ${opp.riskWarnings.join(' ; ')}`);
      }
    }
  }
  if (report.blockingReasons.length > 0) {
    lines.push(`Hard Data Errors: ${report.blockingReasons.join(' | ')}`);
  }
  lines.push(
    'HONESTY RULE: Confidence score is informational only — NEVER suppress an identifiable setup just because score < 65. Respect TP1-Only news SL lock and never fabricate missing data, proxies, or win probabilities.'
  );
  return lines.join('\n');
}
