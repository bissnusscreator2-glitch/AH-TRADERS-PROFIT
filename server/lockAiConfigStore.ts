import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiTradeSetup,
  CandleLockRecord,
  ChartAiSettings,
  CustomChartIndicatorDef,
  CustomSentimentIndicator,
  EconomicCalendarSettings,
  LockAiConfigBundle,
  LockedChartValue,
  ManagedEconomicEvent,
  SentimentAnalysisSettings,
  SentimentSourceProvider,
} from '../src/types/lockAiConfig.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const LOCK_AI_CONFIG_PATH = path.join(DATA_DIR, 'lock_ai_config.json');
export const CANDLE_LOCKS_DIR = path.join(DATA_DIR, 'candle-locks');

export function createDefaultChartAiSettings(): ChartAiSettings {
  return {
    enabledIndicators: {
      ema9: true,
      ema20: true,
      ema50: true,
      ema100: true,
      ema200: true,
      sma: false,
      rsi: true,
      macd: true,
      bollinger: true,
      atr: true,
      adx: false,
      stochRsi: false,
      vwap: true,
      volumeProfile: true,
      obv: false,
      cvd: true,
    },
    indicatorPeriods: {
      ema9: 9,
      ema20: 20,
      ema50: 50,
      ema100: 100,
      ema200: 200,
      rsi: 14,
      atr: 14,
      bb: 20,
      macdFast: 12,
      macdSlow: 26,
      macdSignal: 9,
    },
    indicatorPriority: {
      ema: 85,
      priceAction: 90,
      sr: 85,
      liquidity: 85,
      ictSmc: 80,
      rsi: 70,
      macd: 65,
      bollinger: 60,
      vwap: 75,
      orderFlow: 75,
    },
    strategyWeights: {
      technicalIndicators: 25,
      priceAction: 25,
      supportResistance: 20,
      liquidity: 15,
      ictSmc: 15,
    },
    enabledStrategies: {
      technicalIndicators: true,
      priceAction: true,
      supportResistance: true,
      liquidity: true,
      ictSmc: true,
      marketAndInstitutional: true,
      multiTimeframe: true,
    },
    enabledTimeframes: ['5m', '15m', '30m', '1H', '4H', '1D'],
    enabledPriceActionPatterns: {
      engulfing: true,
      pinBar: true,
      rejectionCandle: true,
      insideBar: true,
      outsideBar: false,
      breakoutRetest: true,
      falseBreakout: true,
      displacement: true,
    },
    liquidityAnalysisEnabled: true,
    srDetectionEnabled: true,
    customCandleRecognitionEnabled: true,
    minConfirmationsRequired: 3,
    customIndicators: [],
    lockedValues: [],
    updatedAt: new Date().toISOString(),
  };
}

export function createDefaultTradeSetups(): AiTradeSetup[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'SETUP-EMA-20-50',
      name: 'EMA 20/50 Trend Alignment',
      indicatorOrPattern: 'EMA 20 / EMA 50',
      description: 'Directional bias and dynamic pullback alignment using EMA 20 and EMA 50.',
      enabled: true,
      priority: 85,
      applicableTimeframes: ['15m', '30m', '1H', '4H'],
      aiInstructions:
        'EMA 20 above EMA 50 indicates bullish alignment; below indicates bearish alignment. Require candle-close confirmation and avoid weak sideways chop.',
      longConditions: 'Price > EMA 50, EMA 20 > EMA 50, pullback into EMA 20/50 zone + bullish close.',
      shortConditions: 'Price < EMA 50, EMA 20 < EMA 50, pullback into EMA 20/50 zone + bearish close.',
      confirmationRequirements: 'Closed candle confirmation + volume or momentum alignment.',
      invalidationConditions: 'Decisive close back across EMA 50 against trade direction.',
      updatedAt: now,
    },
    {
      id: 'SETUP-RSI-MOMENTUM',
      name: 'RSI Momentum & Divergence Check',
      indicatorOrPattern: 'RSI (14)',
      description: 'Momentum confirmation and divergence filtering; never standalone.',
      enabled: true,
      priority: 70,
      applicableTimeframes: ['5m', '15m', '1H', '4H'],
      aiInstructions:
        'RSI above 50 supports bullish momentum; below 50 supports bearish momentum. Check divergence and market structure. Never generate a trade from RSI alone.',
      longConditions: 'RSI > 50 or bullish divergence at demand/support with price-action trigger.',
      shortConditions: 'RSI < 50 or bearish divergence at supply/resistance with rejection candle.',
      confirmationRequirements: 'Must align with structure/SR/EMA.',
      invalidationConditions: 'Momentum flips sharply across 50 against setup.',
      updatedAt: now,
    },
  ];
}

export function createDefaultSentimentSettings(): SentimentAnalysisSettings {
  return {
    bullishThreshold: 62,
    bearishThreshold: 38,
    neutralBandLow: 38,
    neutralBandHigh: 62,
    weights: {
      institutional: 30,
      retail: 10,
      news: 20,
      social: 10,
      derivatives: 20,
      volume: 10,
    },
    conflictingHandling: 'REQUIRE_PRICE_ACTION',
    deduplicateSources: true,
    staleAfterSec: 900,
    customAiInstructions:
      'Evaluate extreme long/short crowding, funding rate, open interest, and retail vs institutional positioning alongside price action and market structure. Never generate a trade on sentiment alone.',
    enabledSources: {
      cryptoFearGreed: true,
      forexSentiment: true,
      cryptoSentiment: true,
      longShortRatio: true,
      retailPositioning: true,
      institutionalPositioning: true,
      fundingRate: true,
      openInterest: true,
      takerBuySellRatio: true,
      cvd: true,
      orderBookImbalance: true,
      liquidationData: true,
      socialSentiment: false,
      newsSentiment: true,
      volumeSentiment: true,
    },
    providers: [],
    customIndicators: [],
    history: [],
    updatedAt: new Date().toISOString(),
  };
}

export function createDefaultEconomicCalendarSettings(): EconomicCalendarSettings {
  return {
    categories: [
      'CPI',
      'Core CPI',
      'PPI',
      'Core PPI',
      'NFP',
      'Employment Change',
      'Unemployment Rate',
      'FOMC Meetings',
      'Federal Funds Rate',
      'Interest Rate Decisions',
      'FOMC Minutes',
      'GDP',
      'Retail Sales',
      'PMI',
      'ISM Manufacturing',
      'ISM Services',
      'Initial Jobless Claims',
      'Consumer Confidence',
      'PCE',
      'Core PCE',
      'Central Bank Speeches',
      'Custom Economic Events',
    ],
    newsGuard: {
      highImpactBeforeMin: 30,
      highImpactAfterMin: 15,
      mediumImpactBeforeMin: 10,
      mediumImpactAfterMin: 5,
      lowImpactAction: 'IGNORE',
      requireFreshClosedCandle: true,
      volatilityProtection: true,
      blockedCurrencies: ['USD', 'EUR', 'GBP', 'JPY'],
      blockedSymbols: [],
      manageExistingTradesRule: 'Tighten stop-loss to break-even or hold reduced risk during HIGH impact releases.',
    },
    feedConfig: {
      useForexFactory: true,
      customEndpointUrl: '',
      refreshIntervalSec: 300,
      autoSync: true,
      defaultTimezone: 'Asia/Karachi',
      lastStatus: 'UNCHECKED',
    },
    displaySettings: {
      visible: true,
      defaultSort: 'TIME_ASC',
      defaultCountryFilter: 'ALL',
      defaultCurrencyFilter: 'ALL',
      defaultImpactFilter: 'ALL',
      upcomingNotifications: true,
      showCountdown: true,
      showHistorical: false,
    },
    customAiNewsInstructions:
      'For high-impact events (US CPI, NFP, FOMC, PCE), compare actual vs forecast, check USD and XAUUSD reaction, verify liquidity and spread stability, and require fresh closed-candle confirmation. Positive news does not automatically mean BUY.',
    customEvents: [],
    history: [],
    updatedAt: new Date().toISOString(),
  };
}

function createDefaultBundle(): LockAiConfigBundle {
  return {
    chartAi: createDefaultChartAiSettings(),
    tradeSetups: createDefaultTradeSetups(),
    sentiment: createDefaultSentimentSettings(),
    economicCalendar: createDefaultEconomicCalendarSettings(),
  };
}

let bundle: LockAiConfigBundle = loadBundle();

function loadBundle(): LockAiConfigBundle {
  try {
    if (!fs.existsSync(LOCK_AI_CONFIG_PATH)) return createDefaultBundle();
    const raw = JSON.parse(fs.readFileSync(LOCK_AI_CONFIG_PATH, 'utf8')) as Partial<LockAiConfigBundle>;
    const defaults = createDefaultBundle();
    return {
      chartAi: { ...defaults.chartAi, ...(raw.chartAi || {}) },
      tradeSetups: Array.isArray(raw.tradeSetups) ? raw.tradeSetups : defaults.tradeSetups,
      sentiment: {
        ...defaults.sentiment,
        ...(raw.sentiment || {}),
        weights: { ...defaults.sentiment.weights, ...(raw.sentiment?.weights || {}) },
      },
      economicCalendar: {
        ...defaults.economicCalendar,
        ...(raw.economicCalendar || {}),
        newsGuard: { ...defaults.economicCalendar.newsGuard, ...(raw.economicCalendar?.newsGuard || {}) },
        feedConfig: { ...defaults.economicCalendar.feedConfig, ...(raw.economicCalendar?.feedConfig || {}) },
        displaySettings: {
          ...defaults.economicCalendar.displaySettings,
          ...(raw.economicCalendar?.displaySettings || {}),
        },
      },
    };
  } catch {
    return createDefaultBundle();
  }
}

function persistBundle(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${LOCK_AI_CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bundle, null, 2), 'utf8');
    fs.renameSync(tmp, LOCK_AI_CONFIG_PATH);
  } catch {
    // non-fatal disk write error
  }
}

export function getLockAiConfigBundle(): LockAiConfigBundle {
  return bundle;
}

export function updateChartAiSettings(patch: Partial<ChartAiSettings>, actor: string): ChartAiSettings {
  const lockedKeys = new Set(
    bundle.chartAi.lockedValues.filter((lv) => lv.locked).map((lv) => lv.key.toLowerCase())
  );

  // Enforce locked indicator periods so automated updates cannot silently overwrite locked values
  const nextPeriods = { ...bundle.chartAi.indicatorPeriods };
  if (patch.indicatorPeriods) {
    for (const [k, v] of Object.entries(patch.indicatorPeriods)) {
      if (lockedKeys.has(k.toLowerCase()) || lockedKeys.has(`period:${k.toLowerCase()}`)) {
        continue;
      }
      if (typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 1000) {
        nextPeriods[k] = Math.round(v);
      }
    }
  }

  bundle.chartAi = {
    ...bundle.chartAi,
    ...patch,
    indicatorPeriods: nextPeriods,
    enabledIndicators: { ...bundle.chartAi.enabledIndicators, ...(patch.enabledIndicators || {}) },
    indicatorPriority: { ...bundle.chartAi.indicatorPriority, ...(patch.indicatorPriority || {}) },
    strategyWeights: { ...bundle.chartAi.strategyWeights, ...(patch.strategyWeights || {}) },
    enabledStrategies: { ...bundle.chartAi.enabledStrategies, ...(patch.enabledStrategies || {}) },
    enabledPriceActionPatterns: {
      ...bundle.chartAi.enabledPriceActionPatterns,
      ...(patch.enabledPriceActionPatterns || {}),
    },
    lockedValues: Array.isArray(patch.lockedValues) ? patch.lockedValues : bundle.chartAi.lockedValues,
    customIndicators: Array.isArray(patch.customIndicators)
      ? patch.customIndicators
      : bundle.chartAi.customIndicators,
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  };
  persistBundle();
  return bundle.chartAi;
}

export function resetChartAiSettings(actor: string): ChartAiSettings {
  const preservedLocks = bundle.chartAi.lockedValues.filter((lv) => lv.locked);
  bundle.chartAi = {
    ...createDefaultChartAiSettings(),
    lockedValues: preservedLocks,
    updatedBy: actor,
  };
  persistBundle();
  return bundle.chartAi;
}

export function upsertCustomChartIndicator(
  input: Omit<CustomChartIndicatorDef, 'id' | 'updatedAt'> & { id?: string }
): CustomChartIndicatorDef {
  const now = new Date().toISOString();
  const id = input.id?.trim() || `CI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const rec: CustomChartIndicatorDef = { ...input, id, updatedAt: now };
  const idx = bundle.chartAi.customIndicators.findIndex((i) => i.id === id);
  if (idx >= 0) bundle.chartAi.customIndicators[idx] = rec;
  else bundle.chartAi.customIndicators.unshift(rec);
  bundle.chartAi.updatedAt = now;
  persistBundle();
  return rec;
}

export function deleteCustomChartIndicator(id: string): boolean {
  const before = bundle.chartAi.customIndicators.length;
  bundle.chartAi.customIndicators = bundle.chartAi.customIndicators.filter((i) => i.id !== id);
  if (bundle.chartAi.customIndicators.length !== before) {
    persistBundle();
    return true;
  }
  return false;
}

export function upsertLockedChartValue(
  input: Omit<LockedChartValue, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actor: string
): LockedChartValue {
  const now = new Date().toISOString();
  const id = input.id?.trim() || `LOCK-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const rec: LockedChartValue = { ...input, id, updatedBy: actor, updatedAt: now };
  const idx = bundle.chartAi.lockedValues.findIndex((lv) => lv.id === id);
  if (idx >= 0) bundle.chartAi.lockedValues[idx] = rec;
  else bundle.chartAi.lockedValues.unshift(rec);
  bundle.chartAi.updatedAt = now;
  persistBundle();
  return rec;
}

export function deleteLockedChartValue(id: string): boolean {
  const before = bundle.chartAi.lockedValues.length;
  bundle.chartAi.lockedValues = bundle.chartAi.lockedValues.filter((lv) => lv.id !== id);
  if (bundle.chartAi.lockedValues.length !== before) {
    persistBundle();
    return true;
  }
  return false;
}

export function upsertAiTradeSetup(
  input: Omit<AiTradeSetup, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actor: string
): AiTradeSetup {
  const now = new Date().toISOString();
  const id = input.id?.trim() || `SETUP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const rec: AiTradeSetup = { ...input, id, updatedBy: actor, updatedAt: now };
  const idx = bundle.tradeSetups.findIndex((s) => s.id === id);
  if (idx >= 0) bundle.tradeSetups[idx] = rec;
  else bundle.tradeSetups.unshift(rec);
  persistBundle();
  return rec;
}

export function deleteAiTradeSetup(id: string): boolean {
  const before = bundle.tradeSetups.length;
  bundle.tradeSetups = bundle.tradeSetups.filter((s) => s.id !== id);
  if (bundle.tradeSetups.length !== before) {
    persistBundle();
    return true;
  }
  return false;
}

export function updateSentimentSettings(
  patch: Partial<SentimentAnalysisSettings>,
  actor: string
): SentimentAnalysisSettings {
  const now = new Date().toISOString();
  bundle.sentiment = {
    ...bundle.sentiment,
    ...patch,
    weights: { ...bundle.sentiment.weights, ...(patch.weights || {}) },
    enabledSources: { ...bundle.sentiment.enabledSources, ...(patch.enabledSources || {}) },
    providers: Array.isArray(patch.providers) ? patch.providers : bundle.sentiment.providers,
    customIndicators: Array.isArray(patch.customIndicators)
      ? patch.customIndicators
      : bundle.sentiment.customIndicators,
    history: [
      { at: now, actor, summary: 'Updated Sentiment Analysis Settings' },
      ...bundle.sentiment.history,
    ].slice(0, 40),
    updatedAt: now,
    updatedBy: actor,
  };
  persistBundle();
  return bundle.sentiment;
}

export function resetSentimentSettings(actor: string): SentimentAnalysisSettings {
  bundle.sentiment = {
    ...createDefaultSentimentSettings(),
    history: [{ at: new Date().toISOString(), actor, summary: 'Reset Sentiment Analysis Settings to defaults' }],
    updatedBy: actor,
  };
  persistBundle();
  return bundle.sentiment;
}

export function upsertSentimentProvider(
  input: Omit<SentimentSourceProvider, 'id' | 'updatedAt'> & { id?: string },
  actor: string
): SentimentSourceProvider {
  const now = new Date().toISOString();
  const id = input.id?.trim() || `SPRV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const rec: SentimentSourceProvider = { ...input, id, updatedAt: now };
  const idx = bundle.sentiment.providers.findIndex((p) => p.id === id);
  if (idx >= 0) bundle.sentiment.providers[idx] = rec;
  else bundle.sentiment.providers.unshift(rec);
  bundle.sentiment.history = [
    { at: now, actor, summary: `Saved sentiment provider: ${rec.name}` },
    ...bundle.sentiment.history,
  ].slice(0, 40);
  persistBundle();
  return rec;
}

export function deleteSentimentProvider(id: string, actor: string): boolean {
  const before = bundle.sentiment.providers.length;
  bundle.sentiment.providers = bundle.sentiment.providers.filter((p) => p.id !== id);
  if (bundle.sentiment.providers.length !== before) {
    bundle.sentiment.history = [
      { at: new Date().toISOString(), actor, summary: `Deleted sentiment provider ${id}` },
      ...bundle.sentiment.history,
    ].slice(0, 40);
    persistBundle();
    return true;
  }
  return false;
}

export function upsertCustomSentimentIndicator(
  input: Omit<CustomSentimentIndicator, 'id' | 'updatedAt'> & { id?: string },
  actor: string
): CustomSentimentIndicator {
  const now = new Date().toISOString();
  const id = input.id?.trim() || `CSI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const rec: CustomSentimentIndicator = { ...input, id, updatedAt: now };
  const idx = bundle.sentiment.customIndicators.findIndex((i) => i.id === id);
  if (idx >= 0) bundle.sentiment.customIndicators[idx] = rec;
  else bundle.sentiment.customIndicators.unshift(rec);
  bundle.sentiment.history = [
    { at: now, actor, summary: `Saved sentiment indicator: ${rec.name}` },
    ...bundle.sentiment.history,
  ].slice(0, 40);
  persistBundle();
  return rec;
}

export function deleteCustomSentimentIndicator(id: string): boolean {
  const before = bundle.sentiment.customIndicators.length;
  bundle.sentiment.customIndicators = bundle.sentiment.customIndicators.filter((i) => i.id !== id);
  if (bundle.sentiment.customIndicators.length !== before) {
    persistBundle();
    return true;
  }
  return false;
}

export function updateEconomicCalendarSettings(
  patch: Partial<EconomicCalendarSettings>,
  actor: string
): EconomicCalendarSettings {
  const now = new Date().toISOString();
  bundle.economicCalendar = {
    ...bundle.economicCalendar,
    ...patch,
    newsGuard: { ...bundle.economicCalendar.newsGuard, ...(patch.newsGuard || {}) },
    feedConfig: { ...bundle.economicCalendar.feedConfig, ...(patch.feedConfig || {}) },
    displaySettings: { ...bundle.economicCalendar.displaySettings, ...(patch.displaySettings || {}) },
    categories: Array.isArray(patch.categories) ? patch.categories : bundle.economicCalendar.categories,
    customEvents: Array.isArray(patch.customEvents) ? patch.customEvents : bundle.economicCalendar.customEvents,
    history: [
      { at: now, actor, summary: 'Updated Economic Calendar Settings' },
      ...bundle.economicCalendar.history,
    ].slice(0, 40),
    updatedAt: now,
    updatedBy: actor,
  };
  persistBundle();
  return bundle.economicCalendar;
}

export function resetEconomicCalendarSettings(actor: string): EconomicCalendarSettings {
  bundle.economicCalendar = {
    ...createDefaultEconomicCalendarSettings(),
    history: [{ at: new Date().toISOString(), actor, summary: 'Reset Economic Calendar Settings to defaults' }],
    updatedBy: actor,
  };
  persistBundle();
  return bundle.economicCalendar;
}

export function upsertManagedEconomicEvent(
  input: Omit<ManagedEconomicEvent, 'id' | 'updatedAt'> & { id?: string },
  actor: string
): ManagedEconomicEvent {
  const now = new Date().toISOString();
  const id = input.id?.trim() || `EVT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const rec: ManagedEconomicEvent = { ...input, id, updatedAt: now };
  const idx = bundle.economicCalendar.customEvents.findIndex((e) => e.id === id);
  if (idx >= 0) bundle.economicCalendar.customEvents[idx] = rec;
  else bundle.economicCalendar.customEvents.unshift(rec);
  bundle.economicCalendar.history = [
    { at: now, actor, summary: `Saved economic event: ${rec.title} (${rec.currency} ${rec.impact})` },
    ...bundle.economicCalendar.history,
  ].slice(0, 40);
  persistBundle();
  return rec;
}

export function deleteManagedEconomicEvent(id: string): boolean {
  const before = bundle.economicCalendar.customEvents.length;
  bundle.economicCalendar.customEvents = bundle.economicCalendar.customEvents.filter((e) => e.id !== id);
  if (bundle.economicCalendar.customEvents.length !== before) {
    persistBundle();
    return true;
  }
  return false;
}

// Candle Lock storage inside existing .data/candle-locks folder (never overwrites existing files)
export function saveCandleLockRecord(params: {
  symbol: string;
  timeframe: string;
  candleType: CandleLockRecord['candleType'];
  lockedBy: string;
  note?: string;
  candles: CandleLockRecord['candles'];
}): CandleLockRecord {
  fs.mkdirSync(CANDLE_LOCKS_DIR, { recursive: true });
  const id = `CLOCK-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const safeSym = params.symbol.replace(/[^A-Za-z0-9_-]/g, '_');
  const safeTf = params.timeframe.replace(/[^A-Za-z0-9_-]/g, '_');
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${safeSym}_${safeTf}_${params.candleType}_${ts}_v1_${id}.json`;
  const rec: CandleLockRecord = {
    id,
    filename,
    symbol: params.symbol,
    timeframe: params.timeframe,
    candleType: params.candleType,
    lockedBy: params.lockedBy,
    note: params.note?.slice(0, 240),
    version: 1,
    candlesCount: params.candles.length,
    candles: params.candles,
    createdAt: new Date().toISOString(),
  };
  const target = path.resolve(CANDLE_LOCKS_DIR, filename);
  if (!target.startsWith(CANDLE_LOCKS_DIR + path.sep)) {
    throw new Error('Invalid candle lock storage path.');
  }
  fs.writeFileSync(target, JSON.stringify(rec, null, 2), 'utf8');
  return rec;
}

export function listCandleLockRecords(): Array<Omit<CandleLockRecord, 'candles'>> {
  try {
    if (!fs.existsSync(CANDLE_LOCKS_DIR)) return [];
    const files = fs.readdirSync(CANDLE_LOCKS_DIR).filter((f) => f.endsWith('.json'));
    const out: Array<Omit<CandleLockRecord, 'candles'>> = [];
    for (const f of files) {
      const target = path.resolve(CANDLE_LOCKS_DIR, path.basename(f));
      if (!target.startsWith(CANDLE_LOCKS_DIR + path.sep)) continue;
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8')) as CandleLockRecord;
      const { candles: _omitted, ...meta } = parsed;
      out.push(meta);
    }
    return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  } catch {
    return [];
  }
}

export function deleteCandleLockRecord(id: string): boolean {
  try {
    if (!fs.existsSync(CANDLE_LOCKS_DIR)) return false;
    const files = fs.readdirSync(CANDLE_LOCKS_DIR).filter((f) => f.endsWith('.json') && f.includes(id));
    for (const f of files) {
      const target = path.resolve(CANDLE_LOCKS_DIR, path.basename(f));
      if (target.startsWith(CANDLE_LOCKS_DIR + path.sep) && fs.existsSync(target)) {
        fs.unlinkSync(target);
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

// Live prompt directive builder connected directly into server/aiService.ts
export function buildLockAiPromptContext(symbol: string, timeframe: string): string {
  const { chartAi, tradeSetups, sentiment, economicCalendar } = bundle;
  const activeIndicators = Object.entries(chartAi.enabledIndicators)
    .filter(([, on]) => on)
    .map(([k]) => `${k}${chartAi.indicatorPeriods[k] ? `(${chartAi.indicatorPeriods[k]})` : ''}`)
    .join(', ');
  const activeStrategies = Object.entries(chartAi.enabledStrategies)
    .filter(([, on]) => on)
    .map(([k]) => `${k}:${chartAi.strategyWeights[k] ?? 15}%`)
    .join(', ');
  const lockedText = chartAi.lockedValues
    .filter((lv) => lv.locked && (!lv.symbol || lv.symbol.toUpperCase() === symbol.toUpperCase()))
    .map((lv) => `${lv.category} "${lv.label}"=${lv.value}`)
    .join('; ');
  const activeSetups = tradeSetups
    .filter((s) => s.enabled && (!s.applicableTimeframes.length || s.applicableTimeframes.includes(timeframe)))
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 6)
    .map(
      (s) =>
        `  - ${s.name} [P${s.priority}]: ${s.aiInstructions} | LONG: ${s.longConditions} | SHORT: ${s.shortConditions} | INV: ${s.invalidationConditions}`
    )
    .join('\n');
  const activeSentSources = Object.entries(sentiment.enabledSources)
    .filter(([, on]) => on)
    .map(([k]) => k)
    .join(', ');
  const customSentInd = sentiment.customIndicators
    .filter((ci) => ci.enabled)
    .map((ci) => `${ci.name}: ${ci.aiInstructions}`)
    .join(' | ');
  const customChartInd = chartAi.customIndicators
    .filter((ci) => ci.enabled)
    .map((ci) => `${ci.name}: ${ci.aiInstructions}`)
    .join(' | ');

  return `ADMIN LOCK AI RUNTIME DIRECTIVES (Apply strictly for ${symbol} ${timeframe}):
- Enabled Strategies & Weights: ${activeStrategies || 'All default strategies'}
- Enabled Indicators: ${activeIndicators || 'EMA, RSI, MACD, BB, ATR, VWAP'} (Min Confirmations: ${chartAi.minConfirmationsRequired})
- Multi-Strategy Rule: Do NOT rely exclusively on ICT. Combine Technical Indicators, Price Action, Support/Resistance, Liquidity, ICT/SMC, and Market Data. Conflicting evidence => WAIT / NO TRADE.
${customChartInd ? `- Custom Indicators: ${customChartInd}\n` : ''}${lockedText ? `- LOCKED VALUES (Do NOT overwrite): ${lockedText}\n` : ''}${activeSetups ? `- Enabled Admin AI Trade Setups:\n${activeSetups}\n` : ''}- Sentiment Engine: Bull>=${sentiment.bullishThreshold}, Bear<=${sentiment.bearishThreshold}, Conflict=${sentiment.conflictingHandling}, ActiveSources=[${activeSentSources}]. Instructions: ${sentiment.customAiInstructions}${customSentInd ? ` | Custom: ${customSentInd}` : ''}
- Economic News Guard: HIGH impact avoid ${economicCalendar.newsGuard.highImpactBeforeMin}m before / wait ${economicCalendar.newsGuard.highImpactAfterMin}m after. MEDIUM ${economicCalendar.newsGuard.mediumImpactBeforeMin}m/${economicCalendar.newsGuard.mediumImpactAfterMin}m. Blocked currencies=[${economicCalendar.newsGuard.blockedCurrencies.join(',')}]. Instructions: ${economicCalendar.customAiNewsInstructions}`;
}
