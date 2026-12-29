import type { AssetCategory, Candle, GlobalExecutionStatus, Timeframe } from '../../src/types/trading.ts';

export type DataCategoryStatus =
  | 'VERIFIED'
  | 'CONFLICTED'
  | 'UNAVAILABLE'
  | 'STALE'
  | 'FAILED';

export type EngineDirection = 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';

export type SetupLifecycleState =
  | 'DETECTED'
  | 'DEVELOPING'
  | 'CONFIRMED'
  | 'ACTIVE'
  | 'PARTIAL_TP'
  | 'INVALIDATED'
  | 'COMPLETED'
  | 'EXPIRED';

export type SetupStyleTag =
  | 'CONFIRMED'
  | 'DEVELOPING'
  | 'COUNTERTREND'
  | 'CONTINUATION'
  | 'REVERSAL'
  | 'BREAKOUT'
  | 'PULLBACK';

export interface CandidateTradeOpportunity {
  id: string;
  direction: 'BUY' | 'SELL';
  setupStyle: SetupStyleTag;
  setupTags: SetupStyleTag[];
  isConfirmed: boolean;
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  originalStopLoss: number;
  tp1: number;
  tp2: number | null;
  tp3: number | null;
  riskRewardTp1: number;
  riskRewardTp2: number | null;
  riskRewardTp3: number | null;
  tp1OnlyMode: boolean;
  confidenceScore: number; // honest rule-based score, NOT win probability, NOT a gate
  sourceEngines: EngineId[];
  htfBias: string;
  ltfBias: string;
  marketStructure: string;
  liquiditySummary: string;
  sentimentSummary: string;
  footprintSummary: string;
  emaAlignment: string;
  supportingEvidence: string[];
  conflictingEvidence: string[];
  invalidation: string;
  entryCondition: string;
  riskWarnings: string[];
}

export type EngineId =
  | 'SMC'
  | 'ICT'
  | 'EMA'
  | 'VWAP_VP'
  | 'BOLLINGER_ATR'
  | 'PRICE_ACTION'
  | 'CHART_PATTERNS'
  | 'HARMONICS'
  | 'ELLIOTT_WAVE'
  | 'GANN'
  | 'WYCKOFF_VSA'
  | 'NEWS_EVENT';

export type DataHonestyType =
  | 'REAL_EXCHANGE'
  | 'REAL_OHLC'
  | 'BROKER_TICK_PROXY'
  | 'ALGORITHMIC_MODEL'
  | 'ESTIMATED'
  | 'UNAVAILABLE';

export interface PreTradeCategoryCheck {
  category:
    | 'TECHNICAL_INDICATORS'
    | 'SENTIMENTALS'
    | 'LIQUIDITY_HEATMAP'
    | 'FOOTPRINT_ORDERFLOW';
  label: string;
  status: DataCategoryStatus;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CONFLICTED' | 'UNAVAILABLE';
  score: number | null; // 0..100 directional lean or null if unavailable
  source: string;
  dataType: DataHonestyType;
  isProxy: boolean;
  timestamp: string | null;
  ageSec: number | null;
  freshnessOk: boolean;
  summary: string;
  findings: string[];
  limitations: string[];
  failureReason: string | null;
}

export interface PreTradeVerificationReport {
  overallStatus: 'PASS' | 'WAIT' | 'FAIL';
  strictMode: boolean;
  passedCount: number;
  requiredCount: number;
  categories: PreTradeCategoryCheck[];
  blockingCategories: string[];
  proxyWarnings: string[];
  conflictWarnings: string[];
  summary: string;
  romanUrduSummary: string;
  checkedAt: string;
}

export interface EngineEvidenceItem {
  tag: string; // root event tag for deduplication across engines (e.g., 'STRUCT_BOS_BULL', 'LIQ_SWEEP_SSL')
  label: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  weight: number;
  source: EngineId | 'PRETRADE';
  confirmed: boolean;
  detail?: string;
}

export interface TradeLevelsSpec {
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  originalStopLoss: number;
  tp1: number;
  tp2: number | null; // null when News TP1-only mode is enforced
  tp3: number | null; // null when News TP1-only mode is enforced
  riskRewardTp1: number;
  riskRewardTp2: number | null;
  riskRewardTp3: number | null;
  tp1OnlyMode: boolean;
  valid: boolean;
  validationError: string | null;
}

export interface EngineAnalysisReport {
  engineId: EngineId;
  engineName: string;
  enabled: boolean;
  symbol: string;
  timeframe: Timeframe;
  direction: EngineDirection;
  setupState: SetupLifecycleState;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  confidenceScore: number; // 0..100 rule-based quality score (NOT win probability)
  isConfirmedOnClosedBar: boolean;
  provisional: boolean;
  levels: TradeLevelsSpec | null;
  invalidation: string;
  evidence: EngineEvidenceItem[];
  conflicts: string[];
  missingConditions: string[];
  dataQuality: {
    status: DataCategoryStatus;
    candlesUsed: number;
    dataType: DataHonestyType;
    note: string;
  };
  simpleExplanation: string;
  romanUrduExplanation: string;
  metrics: Record<string, unknown>;
}

export interface NewsEventTemplateMatch {
  eventId: string;
  title: string;
  currency: string;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  category:
    | 'FOMC_RATE'
    | 'CPI_INFLATION'
    | 'PPI_INFLATION'
    | 'NFP_EMPLOYMENT'
    | 'GDP_GROWTH'
    | 'CENTRAL_BANK'
    | 'PMI_ACTIVITY'
    | 'RETAIL_SALES'
    | 'OTHER';
  scheduledIso: string;
  minutesToEvent: number;
  phase:
    | 'NORMAL'
    | 'PRE_EVENT_T5_PREP'
    | 'ACTIVE_RELEASE_WINDOW'
    | 'POST_EVENT_REACTION'
    | 'COOLING';
  actual: string | null;
  forecast: string | null;
  previous: string | null;
  releaseVerified: boolean;
  surpriseBias: 'BULLISH_CCY' | 'BEARISH_CCY' | 'INLINE' | 'PENDING' | 'UNAVAILABLE';
  pairImpactBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  tp1OnlyRequired: boolean;
  slProtectionNote: string;
}

export interface NewsTradingPlan {
  status: 'SAFE' | 'PRE_EVENT_WATCH' | 'NEWS_TP1_ONLY_ACTIVE' | 'POST_NEWS_REACTION' | 'CALENDAR_UNAVAILABLE' | 'CALENDAR_STALE';
  tp1OnlyModeActive: boolean;
  permanentOriginalStopLoss: number | null;
  slPersistedKey: string | null;
  nearestEvent: NewsEventTemplateMatch | null;
  upcomingHighImpactCount: number;
  activeEvents: NewsEventTemplateMatch[];
  countdownSeconds: number | null;
  reactionMetrics: {
    preReleasePrice: number | null;
    postReleaseMovePct: number | null;
    volatilityExpansionRatio: number | null;
  };
  tradingGuidance: string;
  romanUrduGuidance: string;
}

export interface FusionConflictResolution {
  scenario:
    | 'UNANIMOUS_BUY'
    | 'UNANIMOUS_SELL'
    | 'BUY_VS_SELL_CONFLICT'
    | 'BUY_WITH_WAIT'
    | 'SELL_WITH_WAIT'
    | 'ALL_WAIT'
    | 'BLOCKED_PRETRADE_DATA'
    | 'BLOCKED_NEWS_WINDOW'
    | 'BLOCKED_INVALID_LEVELS'
    | 'BLOCKED_LOW_RR';
  smcDirection: EngineDirection;
  ictDirection: EngineDirection;
  otherBuyCount: number;
  otherSellCount: number;
  otherWaitCount: number;
  resolvedDirection: EngineDirection;
  reason: string;
  romanUrduReason: string;
}

export interface FusionEngineConfig {
  strictPreTradeGate: boolean;
  allowProxyAsVerified: boolean; // if true, labeled broker tick-volume/model proxies pass with explicit warning
  newsTp1OnlyMode: boolean;
  newsPrepMinutes: number;
  newsLockoutPostMinutes: number;
  minRiskReward: number;
  minQualityScoreForEntry: number;
  minConflictGap: number;
  maxDataAgeSec: number;
  enabledEngines: Record<EngineId, boolean>;
  engineWeights: Record<EngineId, number>;
  emaPeriods: number[];
  gannProfile: {
    priceScalePerBar: number | null; // null = auto fixed ATR scale anchored at first pivot
    squareOfNineMode: 'STANDARD_SQRT' | 'DECIMAL_NORMALIZED';
    squareOfNineStepDegrees: number;
  };
  harmonicTolerancePct: number;
  updatedAt: string;
  updatedBy: string;
}

export interface AhFusionReport {
  id: string;
  symbol: string;
  assetClass: AssetCategory;
  timeframe: Timeframe;
  currentPrice: number;
  generatedAt: string;
  finalDecision: EngineDirection;
  dominantDirection?: 'BUY' | 'SELL';
  executionStatus?: GlobalExecutionStatus;
  setupState: SetupLifecycleState;
  setupStyle?: SetupStyleTag;
  setupTags?: SetupStyleTag[];
  entryCondition?: string;
  riskWarnings?: string[];
  candidateOpportunities?: CandidateTradeOpportunity[];
  qualityScore: number; // 0..100 rule-based confluence quality (strictly NOT win probability, NOT a blocking threshold)
  bullScore: number;
  bearScore: number;
  netEdge: number;
  historicalWinRatePct: number | null; // strictly null unless backed by real executed backtest sample
  historicalSampleSize: number;
  historicalSourceNote: string;
  levels: TradeLevelsSpec | null;
  invalidation: string;
  preTradeGate: PreTradeVerificationReport;
  newsPlan: NewsTradingPlan;
  conflictResolution: FusionConflictResolution;
  engines: Record<EngineId, EngineAnalysisReport>;
  deduplicatedEvidence: {
    bullish: EngineEvidenceItem[];
    bearish: EngineEvidenceItem[];
    neutral: EngineEvidenceItem[];
    duplicatesRemoved: number;
  };
  activeEngineCount: number;
  agreeingEngines: EngineId[];
  opposingEngines: EngineId[];
  waitingEngines: EngineId[];
  blockingReasons: string[];
  developingTriggers: string[];
  simpleSummary: string;
  romanUrduSummary: string;
  dataSources: Array<{
    name: string;
    status: DataCategoryStatus;
    dataType: DataHonestyType;
    detail: string;
  }>;
  disclaimer: string;
}

export interface MarketOpportunityScanItem {
  symbol: string;
  assetClass: AssetCategory;
  timeframe: Timeframe;
  currentPrice: number;
  finalDecision: EngineDirection;
  dominantDirection?: 'BUY' | 'SELL';
  executionStatus?: GlobalExecutionStatus;
  setupState: SetupLifecycleState;
  qualityScore: number;
  bullScore: number;
  bearScore: number;
  preTradeStatus: PreTradeVerificationReport['overallStatus'];
  newsStatus: NewsTradingPlan['status'];
  riskReward: number | null;
  topReason: string;
  blockingReason: string | null;
  evaluatedAt: string;
}

export interface SharedEngineContext {
  symbol: string;
  assetClass: AssetCategory;
  timeframe: Timeframe;
  candles: Candle[]; // closed confirmed candles + optional forming last candle flagged
  closedCandles: Candle[]; // strictly closed candles for zero look-ahead signals
  formingCandle: Candle | null;
  livePrice: number;
  decimals: number;
  pipSize: number;
  contractSize: number;
  spreadPrice: number | null;
  volumeType: 'EXCHANGE_EXECUTED' | 'FUTURES_VOLUME' | 'TICK_VOLUME' | 'UNAVAILABLE';
  config: FusionEngineConfig;
  mtfSnapshots?: Partial<Record<string, 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE'>>;
  peerCandles?: Candle[]; // for ICT SMT divergence
  peerSymbol?: string | null;
}
