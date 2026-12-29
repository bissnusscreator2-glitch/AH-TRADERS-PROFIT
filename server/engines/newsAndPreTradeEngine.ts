import fs from 'node:fs';
import path from 'node:path';
import type {
  EconomicEvent,
  ForexLiquidityHeatmapResponse,
  MarketDataBundle,
  SentimentAnalysisBundle,
} from '../../src/types/trading.ts';
import type {
  FootprintAnalysisSummary,
  IlieSnapshotPayload,
} from '../../src/types/institutionalLiquidity.ts';
import type { EconomicCalendarResult } from '../marketData.ts';
import {
  calcAdxLast,
  calcAtrLast,
  calcEmaSeries,
  calcRsiLast,
  clamp,
  roundPx,
} from './mathUtils.ts';
import type {
  DataCategoryStatus,
  EngineAnalysisReport,
  EngineEvidenceItem,
  FusionEngineConfig,
  NewsEventTemplateMatch,
  NewsTradingPlan,
  PreTradeCategoryCheck,
  PreTradeVerificationReport,
  SharedEngineContext,
} from './types.ts';

interface PersistedNewsSlEntry {
  key: string;
  symbol: string;
  eventId: string;
  eventTitle: string;
  direction: 'BUY' | 'SELL';
  originalStopLoss: number;
  persistedAt: string;
  expiresAtMs: number;
}

const NEWS_SL_FILE = path.resolve(
  process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'),
  'fusion_news_sl.json'
);

let newsSlCache: Record<string, PersistedNewsSlEntry> | null = null;

function ensureDataDir(): void {
  const dir = path.dirname(NEWS_SL_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function loadNewsSlStore(): Record<string, PersistedNewsSlEntry> {
  if (newsSlCache) return newsSlCache;
  try {
    if (fs.existsSync(NEWS_SL_FILE)) {
      const raw = JSON.parse(fs.readFileSync(NEWS_SL_FILE, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const now = Date.now();
        const cleaned: Record<string, PersistedNewsSlEntry> = {};
        for (const [k, v] of Object.entries(raw as Record<string, PersistedNewsSlEntry>)) {
          if (
            v &&
            typeof v.originalStopLoss === 'number' &&
            Number.isFinite(v.originalStopLoss) &&
            v.originalStopLoss > 0 &&
            typeof v.expiresAtMs === 'number' &&
            v.expiresAtMs > now
          ) {
            cleaned[k] = v;
          }
        }
        newsSlCache = cleaned;
        return cleaned;
      }
    }
  } catch {
    // start fresh if unreadable
  }
  newsSlCache = {};
  return newsSlCache;
}

function saveNewsSlStore(store: Record<string, PersistedNewsSlEntry>): void {
  try {
    ensureDataDir();
    const tmpPath = `${NEWS_SL_FILE}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmpPath, NEWS_SL_FILE);
  } catch {
    // non-fatal filesystem error; cache remains active in memory
  }
}

export function buildNewsSlKey(symbol: string, eventId: string): string {
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cleanEvt = eventId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return `${cleanSym}:${cleanEvt}`;
}

export function getPersistedOriginalNewsStopLoss(
  symbol: string,
  eventId: string
): PersistedNewsSlEntry | null {
  const store = loadNewsSlStore();
  const key = buildNewsSlKey(symbol, eventId);
  const entry = store[key];
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    delete store[key];
    saveNewsSlStore(store);
    return null;
  }
  return entry;
}

/**
 * Permanently locks the first valid originalStopLoss for an active symbol+eventId news setup.
 * Never overwrites an already-persisted stop loss for the same active news window.
 */
export function persistOriginalNewsStopLoss(params: {
  symbol: string;
  eventId: string;
  eventTitle: string;
  direction: 'BUY' | 'SELL';
  originalStopLoss: number;
  ttlHours?: number;
}): PersistedNewsSlEntry | null {
  if (!Number.isFinite(params.originalStopLoss) || params.originalStopLoss <= 0) return null;
  const existing = getPersistedOriginalNewsStopLoss(params.symbol, params.eventId);
  if (existing) {
    // Immutable original SL rule: never overwrite while news setup is active
    return existing;
  }
  const store = loadNewsSlStore();
  const key = buildNewsSlKey(params.symbol, params.eventId);
  const ttlMs = Math.max(1, Math.min(24, params.ttlHours ?? 6)) * 3_600_000;
  const entry: PersistedNewsSlEntry = {
    key,
    symbol: params.symbol.toUpperCase().replace(/[^A-Z0-9]/g, ''),
    eventId: params.eventId,
    eventTitle: params.eventTitle.slice(0, 140),
    direction: params.direction,
    originalStopLoss: params.originalStopLoss,
    persistedAt: new Date().toISOString(),
    expiresAtMs: Date.now() + ttlMs,
  };
  store[key] = entry;
  saveNewsSlStore(store);
  return entry;
}

export function clearExpiredNewsSlRecords(): number {
  const store = loadNewsSlStore();
  const now = Date.now();
  let removed = 0;
  for (const [k, v] of Object.entries(store)) {
    if (!v || v.expiresAtMs <= now) {
      delete store[k];
      removed++;
    }
  }
  if (removed > 0) saveNewsSlStore(store);
  return removed;
}

function classifyNewsCategory(title: string): NewsEventTemplateMatch['category'] {
  const t = title.toUpperCase();
  if (/\b(FOMC|FED FUNDS|INTEREST RATE|RATE DECISION|FEDERAL RESERVE)\b/.test(t)) return 'FOMC_RATE';
  if (/\b(CPI|CONSUMER PRICE|CORE CPI|INFLATION)\b/.test(t)) return 'CPI_INFLATION';
  if (/\b(PPI|PRODUCER PRICE)\b/.test(t)) return 'PPI_INFLATION';
  if (/\b(NFP|NON-FARM|NONFARM|PAYROLL|UNEMPLOYMENT|JOBLESS|EMPLOYMENT CHANGE)\b/.test(t)) {
    return 'NFP_EMPLOYMENT';
  }
  if (/\b(GDP|GROSS DOMESTIC)\b/.test(t)) return 'GDP_GROWTH';
  if (/\b(ECB|BOE|BOJ|RBA|RBNZ|BOC|SNB|POWELL|LAGARDE|BAILEY|MONETARY POLICY|PRESS CONFERENCE)\b/.test(t)) {
    return 'CENTRAL_BANK';
  }
  if (/\b(PMI|ISM|MANUFACTURING|SERVICES INDEX)\b/.test(t)) return 'PMI_ACTIVITY';
  if (/\b(RETAIL SALES)\b/.test(t)) return 'RETAIL_SALES';
  return 'OTHER';
}

function getRelevantCurrencies(symbol: string, assetClass: SharedEngineContext['assetClass']): {
  baseCurrencies: string[];
  quoteCurrencies: string[];
  all: Set<string>;
} {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const baseCurrencies: string[] = [];
  const quoteCurrencies: string[] = [];
  const all = new Set<string>(['USD']);

  if (assetClass === 'FOREX' && s.length === 6) {
    const base = s.slice(0, 3);
    const quote = s.slice(3, 6);
    baseCurrencies.push(base);
    quoteCurrencies.push(quote);
    all.add(base);
    all.add(quote);
  } else if (assetClass === 'GOLD' || s.startsWith('XAU') || s.startsWith('XAG')) {
    baseCurrencies.push(s.slice(0, 3));
    quoteCurrencies.push('USD');
    all.add('USD');
  } else if (assetClass === 'CRYPTO') {
    quoteCurrencies.push('USD');
    all.add('USD');
  } else if (assetClass === 'INDEX') {
    if (s.includes('DAX') || s.includes('DE40') || s.includes('EU50')) all.add('EUR');
    if (s.includes('FTSE') || s.includes('UK100')) all.add('GBP');
    if (s.includes('NIKKEI') || s.includes('JP225')) all.add('JPY');
    quoteCurrencies.push('USD');
    all.add('USD');
  }
  return { baseCurrencies, quoteCurrencies, all };
}

function parseNumericRelease(val?: string | null): number | null {
  if (!val) return null;
  const cleaned = val.trim().replace(/[,$%\s]/g, '').toUpperCase();
  if (!cleaned || cleaned === 'N/A' || cleaned === '-' || cleaned === 'TBD') return null;
  const multMatch = cleaned.match(/^(-?\d+(?:\.\d+)?)([KMBT]?)$/);
  if (!multMatch) return null;
  const num = Number(multMatch[1]);
  if (!Number.isFinite(num)) return null;
  const suffix = multMatch[2];
  if (suffix === 'K') return num * 1e3;
  if (suffix === 'M') return num * 1e6;
  if (suffix === 'B') return num * 1e9;
  if (suffix === 'T') return num * 1e12;
  return num;
}

function evaluateSurprise(
  title: string,
  actualStr: string | null,
  forecastStr: string | null
): { verified: boolean; bias: NewsEventTemplateMatch['surpriseBias'] } {
  const actual = parseNumericRelease(actualStr);
  const forecast = parseNumericRelease(forecastStr);
  if (actual === null || forecast === null) {
    return {
      verified: actual !== null,
      bias: actualStr ? 'UNAVAILABLE' : 'PENDING',
    };
  }
  const diff = actual - forecast;
  const absBase = Math.max(Math.abs(forecast), 0.05);
  if (Math.abs(diff) <= absBase * 0.015) {
    return { verified: true, bias: 'INLINE' };
  }
  const inverseMetric = /\b(UNEMPLOYMENT|JOBLESS CLAIMS|INITIAL CLAIMS|CONTINUING CLAIMS)\b/i.test(title);
  const bullishCcy = inverseMetric ? diff < 0 : diff > 0;
  return { verified: true, bias: bullishCcy ? 'BULLISH_CCY' : 'BEARISH_CCY' };
}

function mapCcyBiasToPair(
  ccy: string,
  surprise: NewsEventTemplateMatch['surpriseBias'],
  currencies: ReturnType<typeof getRelevantCurrencies>,
  assetClass: SharedEngineContext['assetClass']
): NewsEventTemplateMatch['pairImpactBias'] {
  if (surprise === 'PENDING' || surprise === 'UNAVAILABLE') return 'UNAVAILABLE';
  if (surprise === 'INLINE') return 'NEUTRAL';
  const ccyUp = ccy.toUpperCase();
  if (currencies.baseCurrencies.includes(ccyUp)) {
    return surprise === 'BULLISH_CCY' ? 'BULLISH' : 'BEARISH';
  }
  if (currencies.quoteCurrencies.includes(ccyUp) || (assetClass === 'CRYPTO' && ccyUp === 'USD')) {
    return surprise === 'BULLISH_CCY' ? 'BEARISH' : 'BULLISH';
  }
  if (assetClass === 'INDEX' && ccyUp === 'USD') {
    // Stronger inflation/hawkish surprise often pressures risk assets modestly, while strong growth helps — keep neutral without macro sub-model
    return 'NEUTRAL';
  }
  return 'NEUTRAL';
}

export function evaluateNewsTradingPlan(params: {
  ctx: SharedEngineContext;
  calendar: EconomicCalendarResult | null;
  nowMs?: number;
  proposedDirection?: 'BUY' | 'SELL' | null;
  proposedStopLoss?: number | null;
}): NewsTradingPlan {
  const { ctx, calendar } = params;
  const nowMs = params.nowMs ?? Date.now();
  const prepMin = Math.max(5, Math.min(60, ctx.config.newsPrepMinutes || 15));
  const postMin = Math.max(15, Math.min(180, ctx.config.newsLockoutPostMinutes || 30));

  if (!calendar || !calendar.dataAvailable || calendar.status === 'UNAVAILABLE') {
    return {
      status: 'CALENDAR_UNAVAILABLE',
      tp1OnlyModeActive: false,
      permanentOriginalStopLoss: null,
      slPersistedKey: null,
      nearestEvent: null,
      upcomingHighImpactCount: 0,
      activeEvents: [],
      countdownSeconds: null,
      reactionMetrics: {
        preReleasePrice: null,
        postReleaseMovePct: null,
        volatilityExpansionRatio: null,
      },
      tradingGuidance:
        'Economic calendar feed is currently unavailable. Do not assume news-free conditions around scheduled macro windows.',
      romanUrduGuidance:
        'Economic calendar data is waqt dastiyab nahi hai. Bara news event check kiye baghair aggressive trade na lein.',
    };
  }

  const currencies = getRelevantCurrencies(ctx.symbol, ctx.assetClass);
  const events: EconomicEvent[] = Array.isArray(calendar.events) ? calendar.events : [];

  const matched: NewsEventTemplateMatch[] = [];
  for (const evt of events) {
    const ccy = String(evt.currency || '').toUpperCase();
    if (!currencies.all.has(ccy)) continue;
    const schedMs = Date.parse(evt.dateIso);
    if (!Number.isFinite(schedMs)) continue;
    const minutesToEvent = (schedMs - nowMs) / 60_000;
    // Focus on events within [-120 min, +24 hours]
    if (minutesToEvent < -120 || minutesToEvent > 24 * 60) continue;

    let phase: NewsEventTemplateMatch['phase'] = 'NORMAL';
    if (minutesToEvent > 0 && minutesToEvent <= prepMin) {
      phase = 'PRE_EVENT_T5_PREP';
    } else if (minutesToEvent <= 0 && minutesToEvent >= -5) {
      phase = 'ACTIVE_RELEASE_WINDOW';
    } else if (minutesToEvent < -5 && minutesToEvent >= -postMin) {
      phase = 'POST_EVENT_REACTION';
    } else if (minutesToEvent < -postMin && minutesToEvent >= -60) {
      phase = 'COOLING';
    }

    const actualStr = evt.actual && evt.actual.trim() ? evt.actual.trim() : null;
    const forecastStr = evt.forecast && evt.forecast.trim() ? evt.forecast.trim() : null;
    const previousStr = evt.previous && evt.previous.trim() ? evt.previous.trim() : null;
    const surprise = evaluateSurprise(evt.title, actualStr, forecastStr);
    const pairImpactBias = mapCcyBiasToPair(ccy, surprise.bias, currencies, ctx.assetClass);
    const isHigh = evt.impact === 'HIGH';
    const tp1OnlyRequired =
      Boolean(ctx.config.newsTp1OnlyMode) &&
      isHigh &&
      (phase === 'PRE_EVENT_T5_PREP' ||
        phase === 'ACTIVE_RELEASE_WINDOW' ||
        phase === 'POST_EVENT_REACTION');

    matched.push({
      eventId: evt.id || `${ccy}_${Math.round(schedMs / 60_000)}`,
      title: evt.title,
      currency: ccy,
      impact: evt.impact,
      category: classifyNewsCategory(evt.title),
      scheduledIso: evt.dateIso,
      minutesToEvent: Number(minutesToEvent.toFixed(1)),
      phase,
      actual: actualStr,
      forecast: forecastStr,
      previous: previousStr,
      releaseVerified: surprise.verified,
      surpriseBias: surprise.bias,
      pairImpactBias,
      tp1OnlyRequired,
      slProtectionNote: tp1OnlyRequired
        ? 'TP1-Only Mode active: original SL is permanently locked and cannot be widened during the news window.'
        : 'Standard SL/TP management applies outside active high-impact news window.',
    });
  }

  matched.sort((a, b) => Math.abs(a.minutesToEvent) - Math.abs(b.minutesToEvent));
  const highImpact = matched.filter((e) => e.impact === 'HIGH');
  const activeHigh = highImpact.filter(
    (e) =>
      e.phase === 'PRE_EVENT_T5_PREP' ||
      e.phase === 'ACTIVE_RELEASE_WINDOW' ||
      e.phase === 'POST_EVENT_REACTION'
  );
  const nearest = highImpact[0] || matched[0] || null;
  const activeNearest = activeHigh[0] || null;

  // Reaction metrics from real candles (no fabricated values)
  const bars = ctx.closedCandles;
  let preReleasePrice: number | null = null;
  let postReleaseMovePct: number | null = null;
  let volatilityExpansionRatio: number | null = null;
  if (bars.length >= 20) {
    const atr = calcAtrLast(bars, 14, 'RMA');
    const last = bars[bars.length - 1];
    const recentRange = last.high - last.low;
    if (atr && atr > 0) {
      volatilityExpansionRatio = Number((recentRange / atr).toFixed(2));
    }
    if (activeNearest) {
      const schedSec = Math.floor(Date.parse(activeNearest.scheduledIso) / 1000);
      const preBar = [...bars].reverse().find((b) => b.time <= schedSec);
      if (preBar && preBar.close > 0) {
        preReleasePrice = roundPx(preBar.close, ctx.decimals);
        postReleaseMovePct = Number((((ctx.livePrice - preBar.close) / preBar.close) * 100).toFixed(3));
      }
    }
  }

  const tp1OnlyModeActive = Boolean(activeNearest && ctx.config.newsTp1OnlyMode);
  let permanentOriginalStopLoss: number | null = null;
  let slPersistedKey: string | null = null;

  if (activeNearest) {
    const existing = getPersistedOriginalNewsStopLoss(ctx.symbol, activeNearest.eventId);
    if (existing) {
      permanentOriginalStopLoss = existing.originalStopLoss;
      slPersistedKey = existing.key;
    } else if (
      params.proposedDirection &&
      params.proposedStopLoss &&
      Number.isFinite(params.proposedStopLoss) &&
      params.proposedStopLoss > 0
    ) {
      const saved = persistOriginalNewsStopLoss({
        symbol: ctx.symbol,
        eventId: activeNearest.eventId,
        eventTitle: activeNearest.title,
        direction: params.proposedDirection,
        originalStopLoss: params.proposedStopLoss,
      });
      if (saved) {
        permanentOriginalStopLoss = saved.originalStopLoss;
        slPersistedKey = saved.key;
      }
    }
  }

  const countdownSeconds =
    nearest && nearest.minutesToEvent > 0
      ? Math.max(0, Math.round(nearest.minutesToEvent * 60))
      : nearest && nearest.minutesToEvent <= 0 && nearest.minutesToEvent >= -postMin
        ? 0
        : null;

  if (calendar.stale || calendar.status === 'STALE') {
    return {
      status: 'CALENDAR_STALE',
      tp1OnlyModeActive,
      permanentOriginalStopLoss,
      slPersistedKey,
      nearestEvent: nearest,
      upcomingHighImpactCount: highImpact.filter((e) => e.minutesToEvent >= -5).length,
      activeEvents: activeHigh,
      countdownSeconds,
      reactionMetrics: { preReleasePrice, postReleaseMovePct, volatilityExpansionRatio },
      tradingGuidance:
        'Economic calendar cache is stale. Actual/Forecast figures may lag live releases — verify before trading into news.',
      romanUrduGuidance:
        'Economic calendar data purana (stale) hai. Release number live verify kiye baghair news entry na lein.',
    };
  }

  if (activeNearest) {
    const status: NewsTradingPlan['status'] =
      activeNearest.phase === 'POST_EVENT_REACTION'
        ? 'POST_NEWS_REACTION'
        : tp1OnlyModeActive
          ? 'NEWS_TP1_ONLY_ACTIVE'
          : 'PRE_EVENT_WATCH';
    const tpMsg = tp1OnlyModeActive
      ? 'TP1-Only Mode is active (TP2/TP3 disabled) and original Stop Loss is locked permanently.'
      : 'High-impact news window active — widen caution and respect spread spikes.';
    return {
      status,
      tp1OnlyModeActive,
      permanentOriginalStopLoss,
      slPersistedKey,
      nearestEvent: activeNearest,
      upcomingHighImpactCount: highImpact.filter((e) => e.minutesToEvent >= -5).length,
      activeEvents: activeHigh,
      countdownSeconds,
      reactionMetrics: { preReleasePrice, postReleaseMovePct, volatilityExpansionRatio },
      tradingGuidance: `${activeNearest.currency} ${activeNearest.title} (${activeNearest.phase}, T${activeNearest.minutesToEvent >= 0 ? '-' : '+'}${Math.abs(activeNearest.minutesToEvent).toFixed(1)}m). ${tpMsg}`,
      romanUrduGuidance: `${activeNearest.currency} ki bari news "${activeNearest.title}" (${activeNearest.phase}) chal rahi hai. ${tp1OnlyModeActive ? 'Sirf TP1 mode on hai (TP2/TP3 band) aur original SL permanently lock hai.' : 'Volatility bohat tez ho sakti hai, ehtiyat karein.'}`,
    };
  }

  if (highImpact.length > 0 && highImpact[0].minutesToEvent <= 180 && highImpact[0].minutesToEvent > 0) {
    return {
      status: 'PRE_EVENT_WATCH',
      tp1OnlyModeActive: false,
      permanentOriginalStopLoss: null,
      slPersistedKey: null,
      nearestEvent: highImpact[0],
      upcomingHighImpactCount: highImpact.filter((e) => e.minutesToEvent >= -5).length,
      activeEvents: [],
      countdownSeconds,
      reactionMetrics: { preReleasePrice, postReleaseMovePct, volatilityExpansionRatio },
      tradingGuidance: `Upcoming high-impact event: ${highImpact[0].currency} ${highImpact[0].title} in ${highImpact[0].minutesToEvent.toFixed(0)} min. TP1-Only protection arms automatically at T-${prepMin}m.`,
      romanUrduGuidance: `Agli bari news: ${highImpact[0].currency} ${highImpact[0].title} (${highImpact[0].minutesToEvent.toFixed(0)} min baad). T-${prepMin}m par TP1-Only protection khud on ho jayegi.`,
    };
  }

  return {
    status: 'SAFE',
    tp1OnlyModeActive: false,
    permanentOriginalStopLoss: null,
    slPersistedKey: null,
    nearestEvent: nearest,
    upcomingHighImpactCount: highImpact.filter((e) => e.minutesToEvent >= -5).length,
    activeEvents: [],
    countdownSeconds,
    reactionMetrics: { preReleasePrice, postReleaseMovePct, volatilityExpansionRatio },
    tradingGuidance: 'No high-impact news lockout currently active for this instrument.',
    romanUrduGuidance: 'Is pair ke liye filhal koi bari news window active nahi hai.',
  };
}

export function buildNewsEngineReport(
  ctx: SharedEngineContext,
  newsPlan: NewsTradingPlan
): EngineAnalysisReport {
  const nearest = newsPlan.nearestEvent;
  const evidence: EngineEvidenceItem[] = [];
  let direction: EngineAnalysisReport['direction'] = 'WAIT';
  let bias: EngineAnalysisReport['bias'] = 'NEUTRAL';
  let score = 50;
  const missingConditions: string[] = [];
  const conflicts: string[] = [];

  if (newsPlan.status === 'CALENDAR_UNAVAILABLE' || newsPlan.status === 'CALENDAR_STALE') {
    missingConditions.push(
      newsPlan.status === 'CALENDAR_UNAVAILABLE'
        ? 'Economic calendar feed unavailable'
        : 'Economic calendar data stale'
    );
    score = 35;
  } else if (nearest && nearest.pairImpactBias === 'BULLISH' && nearest.releaseVerified) {
    direction = newsPlan.status === 'POST_NEWS_REACTION' ? 'BUY' : 'WAIT';
    bias = 'BULLISH';
    score = 68;
    evidence.push({
      tag: 'MACRO_NEWS_BULL',
      label: `${nearest.currency} surprise favors upside`,
      direction: 'BULLISH',
      weight: 1.4,
      source: 'NEWS_EVENT',
      confirmed: true,
      detail: `${nearest.title}: Actual ${nearest.actual} vs Forecast ${nearest.forecast}`,
    });
  } else if (nearest && nearest.pairImpactBias === 'BEARISH' && nearest.releaseVerified) {
    direction = newsPlan.status === 'POST_NEWS_REACTION' ? 'SELL' : 'WAIT';
    bias = 'BEARISH';
    score = 68;
    evidence.push({
      tag: 'MACRO_NEWS_BEAR',
      label: `${nearest.currency} surprise favors downside`,
      direction: 'BEARISH',
      weight: 1.4,
      source: 'NEWS_EVENT',
      confirmed: true,
      detail: `${nearest.title}: Actual ${nearest.actual} vs Forecast ${nearest.forecast}`,
    });
  } else if (newsPlan.tp1OnlyModeActive && nearest) {
    conflicts.push(`Active high-impact release (${nearest.title}) — TP1-Only guard engaged`);
    missingConditions.push('Verified Actual vs Forecast release figure');
    score = 45;
  } else {
    missingConditions.push('No verified high-impact news catalyst driving direction');
    score = 50;
  }

  return {
    engineId: 'NEWS_EVENT',
    engineName: 'Global News Event & TP1-Only Guard',
    enabled: ctx.config.enabledEngines.NEWS_EVENT,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe,
    direction,
    setupState: newsPlan.tp1OnlyModeActive
      ? 'ACTIVE'
      : direction === 'BUY' || direction === 'SELL'
        ? 'CONFIRMED'
        : 'DETECTED',
    bias,
    confidenceScore: score,
    isConfirmedOnClosedBar: Boolean(nearest?.releaseVerified),
    provisional: !nearest?.releaseVerified,
    levels: null,
    invalidation: newsPlan.permanentOriginalStopLoss
      ? `Permanent news Stop Loss locked at ${newsPlan.permanentOriginalStopLoss}`
      : 'Release surprise invalidated if price fully retraces pre-news anchor.',
    evidence,
    conflicts,
    missingConditions,
    dataQuality: {
      status:
        newsPlan.status === 'CALENDAR_UNAVAILABLE'
          ? 'UNAVAILABLE'
          : newsPlan.status === 'CALENDAR_STALE'
            ? 'STALE'
            : 'VERIFIED',
      candlesUsed: ctx.closedCandles.length,
      dataType:
        newsPlan.status === 'CALENDAR_UNAVAILABLE' ? 'UNAVAILABLE' : 'REAL_EXCHANGE',
      note: newsPlan.tradingGuidance,
    },
    simpleExplanation: newsPlan.tradingGuidance,
    romanUrduExplanation: newsPlan.romanUrduGuidance,
    metrics: {
      status: newsPlan.status,
      tp1OnlyModeActive: newsPlan.tp1OnlyModeActive,
      permanentOriginalStopLoss: newsPlan.permanentOriginalStopLoss,
      upcomingHighImpactCount: newsPlan.upcomingHighImpactCount,
      countdownSeconds: newsPlan.countdownSeconds,
      nearestEvent: nearest ? { title: nearest.title, currency: nearest.currency, phase: nearest.phase, minutesToEvent: nearest.minutesToEvent } : null,
      reactionMetrics: newsPlan.reactionMetrics,
    },
  };
}

function calcAgeSec(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((nowMs - ms) / 1000));
}

export function evaluatePreTradeGate(params: {
  ctx: SharedEngineContext;
  marketIntel: MarketDataBundle | null;
  sentiment: SentimentAnalysisBundle | null;
  footprint: FootprintAnalysisSummary | null;
  ilie: IlieSnapshotPayload | null;
  forexLiquidity: ForexLiquidityHeatmapResponse | null;
  nowMs?: number;
}): PreTradeVerificationReport {
  const { ctx, marketIntel, sentiment, footprint, ilie, forexLiquidity } = params;
  const nowMs = params.nowMs ?? Date.now();
  const maxAge = Math.max(60, ctx.config.maxDataAgeSec || 600);
  const categories: PreTradeCategoryCheck[] = [];

  // 1. TECHNICAL INDICATORS
  const bars = ctx.closedCandles;
  const invalidOhlc = bars.some(
    (b) =>
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.high < b.low ||
      b.close <= 0
  );
  if (bars.length < 30 || invalidOhlc) {
    categories.push({
      category: 'TECHNICAL_INDICATORS',
      label: 'Technical Indicators',
      status: invalidOhlc ? 'FAILED' : 'UNAVAILABLE',
      bias: 'UNAVAILABLE',
      score: null,
      source: 'Market OHLC Candle Feed',
      dataType: invalidOhlc ? 'UNAVAILABLE' : 'REAL_OHLC',
      isProxy: false,
      timestamp: bars.length ? new Date(bars[bars.length - 1].time * 1000).toISOString() : null,
      ageSec: null,
      freshnessOk: false,
      summary: invalidOhlc
        ? 'OHLC validation failed (corrupt or inverted high/low values).'
        : `Insufficient closed candles (${bars.length}/30 required).`,
      findings: [],
      limitations: ['Minimum 30 closed bars needed for reliable EMA/ATR/RSI/ADX.'],
      failureReason: invalidOhlc ? 'Corrupt OHLC data' : 'Insufficient closed history',
    });
  } else {
    const closes = bars.map((b) => b.close);
    const ema20 = calcEmaSeries(closes, 20)[closes.length - 1];
    const ema50 = calcEmaSeries(closes, 50)[closes.length - 1];
    const rsi = calcRsiLast(closes, 14);
    const atr = calcAtrLast(bars, 14, 'RMA');
    const adx = calcAdxLast(bars, 14);
    const lastPrice = closes[closes.length - 1];
    const lastBarIso = new Date(bars[bars.length - 1].time * 1000).toISOString();
    const tfFreshCap =
      ctx.timeframe === '1D' || ctx.timeframe === '1W' || ctx.timeframe === '1M'
        ? Math.max(maxAge, 7 * 86_400)
        : ctx.timeframe === '4H' || ctx.timeframe === '6H' || ctx.timeframe === '12H'
          ? Math.max(maxAge, 2 * 86_400)
          : Math.max(maxAge, 7500);
    const ageSec = calcAgeSec(lastBarIso, nowMs);
    const freshOk = ageSec !== null ? ageSec <= tfFreshCap : true;

    let techLean = 50;
    const findings: string[] = [];
    if (ema20 !== null && lastPrice > ema20) {
      techLean += 12;
      findings.push(`Price above EMA20 (${roundPx(ema20, ctx.decimals)})`);
    } else if (ema20 !== null) {
      techLean -= 12;
      findings.push(`Price below EMA20 (${roundPx(ema20, ctx.decimals)})`);
    }
    if (ema20 !== null && ema50 !== null) {
      if (ema20 > ema50) {
        techLean += 12;
        findings.push('EMA20 > EMA50 bullish alignment');
      } else {
        techLean -= 12;
        findings.push('EMA20 < EMA50 bearish alignment');
      }
    }
    if (rsi !== null) {
      findings.push(`RSI(14): ${rsi.toFixed(1)}`);
      if (rsi >= 55 && rsi <= 72) techLean += 6;
      else if (rsi <= 45 && rsi >= 28) techLean -= 6;
    }
    if (atr !== null) findings.push(`ATR(14): ${roundPx(atr, ctx.decimals)}`);
    if (adx !== null) findings.push(`ADX(14): ${adx.adx.toFixed(1)}`);

    const bias: PreTradeCategoryCheck['bias'] =
      techLean >= 58 ? 'BULLISH' : techLean <= 42 ? 'BEARISH' : 'NEUTRAL';

    categories.push({
      category: 'TECHNICAL_INDICATORS',
      label: 'Technical Indicators',
      status: freshOk ? 'VERIFIED' : 'STALE',
      bias,
      score: Math.round(clamp(techLean, 0, 100)),
      source: `Closed OHLC (${bars.length} bars)`,
      dataType: 'REAL_OHLC',
      isProxy: false,
      timestamp: lastBarIso,
      ageSec,
      freshnessOk: freshOk,
      summary: freshOk
        ? `Technical baseline verified (${bias}, score ${Math.round(clamp(techLean, 0, 100))}/100).`
        : `Latest closed bar appears stale (${ageSec}s old).`,
      findings,
      limitations: [],
      failureReason: freshOk ? null : 'Technical candle feed stale',
    });
  }

  // 2. SENTIMENTALS
  if (!sentiment) {
    categories.push({
      category: 'SENTIMENTALS',
      label: 'Sentimentals',
      status: 'UNAVAILABLE',
      bias: 'UNAVAILABLE',
      score: null,
      source: 'Sentiment Service',
      dataType: 'UNAVAILABLE',
      isProxy: false,
      timestamp: null,
      ageSec: null,
      freshnessOk: false,
      summary: 'Sentiment intelligence feed unavailable for this request.',
      findings: [],
      limitations: ['Could not fetch Fear & Greed / News / COT / Positioning bundle.'],
      failureReason: 'Sentiment service unavailable',
    });
  } else {
    const ageSec = calcAgeSec(sentiment.updatedAt, nowMs);
    const freshOk = ageSec !== null ? ageSec <= Math.max(maxAge, 1800) : true;
    const rawBias = sentiment.dashboard.overallBias;
    const connected = sentiment.dashboard.connectedSourcesCount;
    const miSent = marketIntel?.overview?.sentiment;
    let status: DataCategoryStatus = 'VERIFIED';
    let bias: PreTradeCategoryCheck['bias'] = 'NEUTRAL';
    if (connected === 0) {
      status = 'UNAVAILABLE';
      bias = 'UNAVAILABLE';
    } else if (!freshOk) {
      status = 'STALE';
    } else if (
      miSent === 'CONFLICTED' ||
      (miSent === 'BULLISH' && rawBias === 'BEARISH') ||
      (miSent === 'BEARISH' && rawBias === 'BULLISH')
    ) {
      status = 'CONFLICTED';
      bias = 'CONFLICTED';
    } else if (rawBias === 'BULLISH') {
      bias = 'BULLISH';
    } else if (rawBias === 'BEARISH') {
      bias = 'BEARISH';
    } else {
      bias = 'NEUTRAL';
    }
    const findings = [
      `Overall bias: ${rawBias} (${sentiment.dashboard.score}/100)`,
      `Sources connected: ${connected}/${sentiment.dashboard.totalSourcesCount} (${sentiment.dashboard.coveragePct}%)`,
    ];
    if (sentiment.retail?.longPct != null && sentiment.retail?.shortPct != null) {
      findings.push(`Retail L/S: ${sentiment.retail.longPct.toFixed(0)}% / ${sentiment.retail.shortPct.toFixed(0)}%`);
    }
    if (miSent && miSent !== 'UNAVAILABLE') {
      findings.push(`Derivatives mood: ${miSent}`);
    }
    if (sentiment.divergences?.length > 0) {
      findings.push(`Active sentiment divergences: ${sentiment.divergences.length}`);
    }
    const isProxy = connected < 3;
    categories.push({
      category: 'SENTIMENTALS',
      label: 'Sentimentals',
      status,
      bias,
      score: connected > 0 ? Math.round(clamp(sentiment.dashboard.score, 0, 100)) : null,
      source: `Sentiment Hub (${connected} live sources)`,
      dataType: isProxy ? 'ESTIMATED' : 'REAL_EXCHANGE',
      isProxy,
      timestamp: sentiment.updatedAt,
      ageSec,
      freshnessOk: freshOk,
      summary:
        status === 'VERIFIED'
          ? `Sentiment verified (${bias}, ${connected} sources connected).`
          : status === 'CONFLICTED'
            ? 'Sentiment sources disagree (retail vs institutional/news conflict).'
            : status === 'STALE'
              ? `Sentiment data stale (${ageSec}s old).`
              : 'No live sentiment sources returned data.',
      findings,
      limitations: [
        'Sentiment is contextual confirmation only; never a standalone entry trigger.',
      ],
      failureReason:
        status === 'VERIFIED' ? null : `Sentiment status: ${status}`,
    });
  }

  // 3. LIQUIDITY / HEATMAP
  if (ctx.assetClass === 'CRYPTO') {
    const hm = marketIntel?.liquidationHeatmap;
    const ilieOk = Boolean(ilie && ilie.combinedOrderBook.connectedVenues > 0);
    const hmOk = Boolean(hm && hm.meta.status === 'LIVE' && hm.bands.length > 0);
    if (!ilieOk && !hmOk) {
      categories.push({
        category: 'LIQUIDITY_HEATMAP',
        label: 'Liquidity & Heatmap',
        status: 'UNAVAILABLE',
        bias: 'UNAVAILABLE',
        score: null,
        source: 'Crypto Order Book / Liquidation Model',
        dataType: 'UNAVAILABLE',
        isProxy: false,
        timestamp: null,
        ageSec: null,
        freshnessOk: false,
        summary: 'Neither multi-exchange order book nor liquidation heatmap returned live data.',
        findings: [],
        limitations: ['Crypto liquidity feed offline or unsupported pair.'],
        failureReason: 'Crypto liquidity/heatmap unavailable',
      });
    } else {
      const ts = ilie?.generatedAt || hm?.meta.timestamp || null;
      const ageSec = calcAgeSec(ts, nowMs);
      const freshOk = ageSec !== null ? ageSec <= Math.max(maxAge, 300) : true;
      const findings: string[] = [];
      let score = 50;
      let bias: PreTradeCategoryCheck['bias'] = 'NEUTRAL';
      let conflicted = false;

      if (ilieOk && ilie) {
        findings.push(
          `Order book venues: ${ilie.combinedOrderBook.connectedVenues} | Imbalance: ${ilie.combinedOrderBook.aggregatedImbalancePct?.toFixed(1) ?? 'N/A'}%`
        );
        if (ilie.scoring.directionalBias === 'BUYER_DOMINANT') score += 15;
        else if (ilie.scoring.directionalBias === 'SELLER_DOMINANT') score -= 15;
        if (ilie.absorptionEvents.length > 0) findings.push(`Absorption events: ${ilie.absorptionEvents.length}`);
        if (ilie.sweepEvents.length > 0) findings.push(`Sweep events: ${ilie.sweepEvents.length}`);
      }
      if (hmOk && hm) {
        findings.push(`Liquidation heatmap asymmetry: ${hm.summary.asymmetry} (estimated model)`);
        if (hm.summary.asymmetry === 'UPSIDE_SHORT_HEAVY') score += 10;
        else if (hm.summary.asymmetry === 'DOWNSIDE_LONG_HEAVY') score -= 10;
        if (
          ilieOk &&
          ilie?.scoring.directionalBias === 'BUYER_DOMINANT' &&
          hm.summary.asymmetry === 'DOWNSIDE_LONG_HEAVY'
        ) {
          conflicted = true;
        }
        if (
          ilieOk &&
          ilie?.scoring.directionalBias === 'SELLER_DOMINANT' &&
          hm.summary.asymmetry === 'UPSIDE_SHORT_HEAVY'
        ) {
          conflicted = true;
        }
      }
      if (score >= 58) bias = 'BULLISH';
      else if (score <= 42) bias = 'BEARISH';

      const status: DataCategoryStatus = !freshOk
        ? 'STALE'
        : conflicted
          ? 'CONFLICTED'
          : 'VERIFIED';
      const isProxy = !ilieOk && hmOk;
      categories.push({
        category: 'LIQUIDITY_HEATMAP',
        label: 'Liquidity & Heatmap',
        status,
        bias: conflicted ? 'CONFLICTED' : bias,
        score: Math.round(clamp(score, 0, 100)),
        source: ilieOk
          ? `ILIE (${ilie!.combinedOrderBook.connectedVenues} exchanges) + Est. Liq Heatmap`
          : 'Estimated Liquidation Heatmap Model',
        dataType: ilieOk ? 'REAL_EXCHANGE' : 'ALGORITHMIC_MODEL',
        isProxy,
        timestamp: ts,
        ageSec,
        freshnessOk: freshOk,
        summary:
          status === 'VERIFIED'
            ? `Liquidity & heatmap verified (${bias}).`
            : status === 'CONFLICTED'
              ? 'Order book dominance conflicts with estimated liquidation magnet.'
              : `Liquidity snapshot stale (${ageSec}s old).`,
        findings,
        limitations: [
          'Liquidation heatmap bands are modeled leverage estimates; order book depth reflects connected spot/perp venues only.',
        ],
        failureReason: status === 'VERIFIED' ? null : `Liquidity status: ${status}`,
      });
    }
  } else {
    // FOREX / GOLD / INDEX — Honest OTC disclosure
    if (!forexLiquidity || forexLiquidity.status === 'UNAVAILABLE' || forexLiquidity.zones.length === 0) {
      categories.push({
        category: 'LIQUIDITY_HEATMAP',
        label: 'Liquidity & Heatmap',
        status: 'UNAVAILABLE',
        bias: 'UNAVAILABLE',
        score: null,
        source: 'Forex Algorithmic Liquidity Map',
        dataType: 'UNAVAILABLE',
        isProxy: true,
        timestamp: forexLiquidity?.lastUpdated || null,
        ageSec: null,
        freshnessOk: false,
        summary: 'OTC liquidity map unavailable for this symbol.',
        findings: [],
        limitations: ['Centralized exchange order book does not exist for OTC Forex/Spot Metals.'],
        failureReason: 'Forex liquidity heatmap unavailable',
      });
    } else {
      const ageSec = calcAgeSec(forexLiquidity.lastUpdated, nowMs);
      const freshOk = ageSec !== null ? ageSec <= Math.max(maxAge, 600) : true;
      const dom = forexLiquidity.summary.dominantBias;
      const bias: PreTradeCategoryCheck['bias'] =
        dom === 'BUY_SIDE_MAGNET'
          ? 'BULLISH'
          : dom === 'SELL_SIDE_MAGNET'
            ? 'BEARISH'
            : 'NEUTRAL';
      const status: DataCategoryStatus =
        forexLiquidity.status === 'DELAYED' && !freshOk
          ? 'STALE'
          : !freshOk
            ? 'STALE'
            : 'VERIFIED';
      categories.push({
        category: 'LIQUIDITY_HEATMAP',
        label: 'Liquidity & Heatmap',
        status,
        bias,
        score: bias === 'BULLISH' ? 64 : bias === 'BEARISH' ? 36 : 50,
        source: 'Algorithmic OTC Liquidity Estimation (OHLC-based)',
        dataType: 'ALGORITHMIC_MODEL',
        isProxy: true,
        timestamp: forexLiquidity.lastUpdated,
        ageSec,
        freshnessOk: freshOk,
        summary: `OTC algorithmic liquidity map (${forexLiquidity.summary.totalZones} zones, ${bias}). Explicitly modeled proxy — not centralized exchange resting orders.`,
        findings: [
          `Total zones: ${forexLiquidity.summary.totalZones} (${forexLiquidity.summary.highIntensityCount} high-intensity)`,
          `Swept zones: ${forexLiquidity.summary.sweptCount}`,
          `Nearest BSL: ${forexLiquidity.summary.nearestBsl?.price ?? 'N/A'} | SSL: ${forexLiquidity.summary.nearestSsl?.price ?? 'N/A'}`,
        ],
        limitations: [
          'Spot Forex/Gold is decentralized OTC; zones represent algorithmic stop/swing clusters from OHLC, not true L2 resting orders.',
        ],
        failureReason: status === 'VERIFIED' ? null : `Liquidity status: ${status}`,
      });
    }
  }

  // 4. FOOTPRINT / ORDER FLOW
  if (!footprint || footprint.status === 'UNAVAILABLE' || footprint.candlesCount === 0) {
    categories.push({
      category: 'FOOTPRINT_ORDERFLOW',
      label: 'Footprint & Order Flow',
      status: 'UNAVAILABLE',
      bias: 'UNAVAILABLE',
      score: null,
      source: 'Footprint Engine',
      dataType: 'UNAVAILABLE',
      isProxy: false,
      timestamp: footprint?.generatedAt || null,
      ageSec: null,
      freshnessOk: false,
      summary: 'Footprint / order flow data unavailable for this instrument.',
      findings: [],
      limitations: ['No executed trade tape or usable tick-volume candles available.'],
      failureReason: 'Footprint/order-flow unavailable',
    });
  } else {
    const ageSec = calcAgeSec(footprint.generatedAt, nowMs);
    const freshOk = footprint.freshness !== 'STALE' && (ageSec === null || ageSec <= Math.max(maxAge, 600));
    const isProxy = footprint.isEstimated;
    const rawBias = footprint.entryEvidenceBias;
    const bias: PreTradeCategoryCheck['bias'] =
      rawBias === 'BULLISH'
        ? 'BULLISH'
        : rawBias === 'BEARISH'
          ? 'BEARISH'
          : rawBias === 'NEUTRAL'
            ? 'NEUTRAL'
            : 'UNAVAILABLE';
    const status: DataCategoryStatus = !freshOk ? 'STALE' : 'VERIFIED';
    const buyDom = footprint.buyerDominancePct ?? 50;
    const findings = [
      `CVD: ${footprint.cumulativeDelta.toFixed(2)} | Slope: ${footprint.deltaSlope}`,
      `Buyer dominance: ${buyDom.toFixed(1)}% | POC migration: ${footprint.pocMigration}`,
    ];
    if (footprint.activeStackedBuyLevels.length > 0) {
      findings.push(`Stacked BUY imbalances: ${footprint.activeStackedBuyLevels.length}`);
    }
    if (footprint.activeStackedSellLevels.length > 0) {
      findings.push(`Stacked SELL imbalances: ${footprint.activeStackedSellLevels.length}`);
    }
    if (footprint.absorptionSignal !== 'NONE') findings.push(`Absorption: ${footprint.absorptionSignal}`);
    if (footprint.deltaDivergence !== 'NONE') findings.push(`Delta divergence: ${footprint.deltaDivergence}`);

    categories.push({
      category: 'FOOTPRINT_ORDERFLOW',
      label: 'Footprint & Order Flow',
      status,
      bias,
      score: Math.round(clamp(buyDom, 0, 100)),
      source: footprint.dataSource,
      dataType: isProxy ? 'BROKER_TICK_PROXY' : 'REAL_EXCHANGE',
      isProxy,
      timestamp: footprint.generatedAt,
      ageSec,
      freshnessOk: freshOk,
      summary: isProxy
        ? `Tick-volume proxy footprint (${bias}). Explicitly labeled proxy — NOT centralized exchange bid/ask tape.`
        : `Real executed footprint verified (${bias}, ${footprint.exchange}).`,
      findings,
      limitations: footprint.limitations.length
        ? footprint.limitations
        : isProxy
          ? ['OTC Forex/Metals lack a single centralized exchange bid/ask print stream.']
          : ['Represents connected exchange executed trades only.'],
      failureReason: status === 'VERIFIED' ? null : `Footprint status: ${status}`,
    });
  }

  // Evaluate overall gate status
  const blockingCategories: string[] = [];
  const proxyWarnings: string[] = [];
  const conflictWarnings: string[] = [];
  let hasFailed = false;
  let passedCount = 0;

  for (const cat of categories) {
    if (cat.isProxy && cat.status === 'VERIFIED') {
      proxyWarnings.push(`${cat.label}: ${cat.dataType} proxy (${cat.source})`);
    }
    if (cat.status === 'FAILED') {
      hasFailed = true;
      blockingCategories.push(`${cat.label} [FAILED]`);
      continue;
    }
    if (cat.status === 'CONFLICTED') {
      conflictWarnings.push(`${cat.label}: ${cat.summary}`);
      if (ctx.config.strictPreTradeGate) {
        blockingCategories.push(`${cat.label} [CONFLICTED]`);
      } else {
        passedCount++;
      }
      continue;
    }
    if (cat.status === 'VERIFIED') {
      if (cat.isProxy && !ctx.config.allowProxyAsVerified && ctx.config.strictPreTradeGate) {
        blockingCategories.push(`${cat.label} [PROXY_NOT_ALLOWED_IN_STRICT]`);
      } else {
        passedCount++;
      }
    } else {
      blockingCategories.push(`${cat.label} [${cat.status}]`);
    }
  }

  // Cross-category directional conflict check (e.g. Technical strongly bullish vs Footprint strongly bearish)
  const tech = categories[0];
  const fp = categories[3];
  if (
    tech.status === 'VERIFIED' &&
    fp.status === 'VERIFIED' &&
    !fp.isProxy &&
    ((tech.bias === 'BULLISH' && fp.bias === 'BEARISH') ||
      (tech.bias === 'BEARISH' && fp.bias === 'BULLISH'))
  ) {
    conflictWarnings.push(
      `Direct conflict: Technicals (${tech.bias}) vs Executed Footprint (${fp.bias}).`
    );
  }

  let overallStatus: PreTradeVerificationReport['overallStatus'] = 'PASS';
  if (hasFailed) {
    overallStatus = 'FAIL';
  } else if (blockingCategories.length > 0 && ctx.config.strictPreTradeGate) {
    overallStatus = 'WAIT';
  } else if (tech.status !== 'VERIFIED') {
    overallStatus = 'WAIT';
  }

  const summary =
    overallStatus === 'PASS'
      ? `Pre-trade 4-category gate PASSED (${passedCount}/4 verified${proxyWarnings.length ? `, ${proxyWarnings.length} labeled proxy` : ''}).`
      : overallStatus === 'FAIL'
        ? `Pre-trade gate FAILED due to invalid core data: ${blockingCategories.join(', ')}.`
        : `Pre-trade gate WAIT — blocking categories: ${blockingCategories.join(', ')}.`;

  const romanUrduSummary =
    overallStatus === 'PASS'
      ? `Chaaroon pre-trade checks pass hain (${passedCount}/4 verified${proxyWarnings.length ? `, ${proxyWarnings.length} proxy warning` : ''}).`
      : overallStatus === 'FAIL'
        ? `Core data kharab hone ki wajah se pre-trade gate FAIL ho gaya: ${blockingCategories.join(', ')}.`
        : `Pre-trade verification incomplete/conflicted hai, is liye WAIT: ${blockingCategories.join(', ')}.`;

  return {
    overallStatus,
    strictMode: ctx.config.strictPreTradeGate,
    passedCount,
    requiredCount: 4,
    categories,
    blockingCategories,
    proxyWarnings,
    conflictWarnings,
    summary,
    romanUrduSummary,
    checkedAt: new Date(nowMs).toISOString(),
  };
}
