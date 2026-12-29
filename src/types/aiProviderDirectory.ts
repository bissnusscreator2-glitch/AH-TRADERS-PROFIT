import type { AiProviderType, PositionSizingSpec, Timeframe } from './trading.ts';

export type FreeTierClassification =
  | 'PERMANENT_FREE_TIER'
  | 'LIMITED_FREE_ALLOCATION'
  | 'TRIAL_CREDITS'
  | 'PROTOTYPE_ACCESS'
  | 'PAID_ONLY'
  | 'UNVERIFIED';

export type ModelCapability =
  | 'GENERAL_REASONING'
  | 'CODING'
  | 'JSON_STRUCTURED'
  | 'LONG_CONTEXT'
  | 'VISION'
  | 'TOOL_CALLING'
  | 'STREAMING';

export interface FreeProviderDirectoryEntry {
  providerType: AiProviderType;
  name: string;
  officialWebsite: string;
  apiDocsUrl: string;
  apiKeySetupUrl: string;
  protocol: 'gemini' | 'openai' | 'anthropic';
  defaultBaseUrl: string;
  freeTierClassification: FreeTierClassification;
  freeUsageRestrictions: string;
  supportsDynamicModelDiscovery: boolean;
  supportedCapabilities: ModelCapability[];
  pricingVerifiedAt: string;
  isRetired: boolean;
  notes: string;
  // Runtime status populated dynamically on backend (never contains raw keys)
  configured?: boolean;
  savedProviderId?: string | null;
  connectionStatus?: 'CONNECTED' | 'UNVERIFIED' | 'ERROR' | 'NOT_CONFIGURED';
  maskedKey?: string;
  discoveredModelCount?: number;
  lastErrorMessage?: string | null;
}

export interface AiUsageEntry {
  key: string; // `${providerId}::${modelId}`
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  totalRequests: number;
  successCount: number;
  failureCount: number;
  rateLimitCount: number;
  emptyResponseCount: number;
  jsonRecoveryCount: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  estimatedTokens: number;
  lastStatus: number | null;
  lastUsedAt: string;
  lastErrorMessage: string | null;
}

export interface AiUsageSummary {
  totalRequests: number;
  totalSuccess: number;
  totalFailures: number;
  totalRateLimits: number;
  totalEmptyResponses: number;
  totalJsonRecoveries: number;
  estimatedTokens: number;
  entries: AiUsageEntry[];
  updatedAt: string;
}

export type MultiStrategyId =
  | 'EMA_CROSSOVER'
  | 'SR_REJECTION'
  | 'VOLUME_BREAKOUT'
  | 'BREAKOUT_RETEST'
  | 'TREND_CONTINUATION'
  | 'MEAN_REVERSION'
  | 'MOMENTUM'
  | 'BOLLINGER_SETUP'
  | 'VWAP_MEAN_REV'
  | 'ATR_BREAKOUT'
  | 'WYCKOFF_STRUCTURE'
  | 'ICT_SMC';

export type ConfluenceGroupId =
  | 'TREND'
  | 'SUPPORT_RESISTANCE'
  | 'EMA_ALIGNMENT'
  | 'VOLUME'
  | 'MOMENTUM'
  | 'PRICE_ACTION'
  | 'MARKET_STRUCTURE'
  | 'VOLATILITY'
  | 'ORDER_FLOW'
  | 'ICT_SMC'
  | 'MTF_ALIGNMENT'
  | 'NEWS_SENTIMENT';

export interface StrategyEngineConfig {
  enabledStrategies: Record<MultiStrategyId, boolean>;
  strategyWeights: Record<MultiStrategyId, number>;
  enabledGroups: Record<ConfluenceGroupId, boolean>;
  groupWeights: Record<ConfluenceGroupId, number>;
  emaPeriods: number[]; // default [8, 13, 20, 50, 100, 200, 500]
  indicatorPeriods: {
    rsi: number;
    adx: number;
    atr: number;
    bb: number;
    bbStdDev: number;
    macdFast: number;
    macdSlow: number;
    macdSignal: number;
    volumeSma: number;
  };
  buyThreshold: number; // minimum buyScore when strategy valid
  sellThreshold: number; // minimum sellScore when strategy valid
  minConflictGap: number; // min |buyScore - sellScore| to avoid conflicting trades
  minRiskReward: number;
  maxRiskPct: number;
  maxSpreadAtrRatio: number;
  enabledTimeframes: Timeframe[];
  newsLockoutEnabled: boolean;
  liveExecutionEnabled: boolean;
  requireIctForAllStrategies: false | boolean; // defaults to false — ICT is NEVER mandatory for non-ICT strategies
  updatedAt: string;
  updatedBy: string;
}

export interface EmaSingleState {
  period: number;
  value: number | null;
  slope: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
  priceRelation: 'ABOVE' | 'BELOW' | 'AT_LEVEL' | 'UNAVAILABLE';
  distancePct: number | null;
  pullbackRejection: 'BULLISH_BOUNCE' | 'BEARISH_REJECTION' | 'NONE';
}

export interface EmaIntelligenceReport {
  available: boolean;
  emas: EmaSingleState[];
  alignment: 'STRONG_BULLISH' | 'BULLISH' | 'STRONG_BEARISH' | 'BEARISH' | 'MIXED' | 'UNAVAILABLE';
  crossovers: string[];
  dynamicSupport: number | null;
  dynamicResistance: number | null;
  trendStrengthScore: number; // 0..100
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  summary: string;
}

export interface MtfMatrixEntry {
  timeframe: string;
  tier: 'MACRO_REGIME' | 'STRUCTURE_SR' | 'SETUP_CONFIRMATION' | 'PRECISION_ENTRY';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  detail: string;
}

export interface StrategyEvaluationResult {
  strategyId: MultiStrategyId;
  strategyName: string;
  enabled: boolean;
  signal: 'BUY' | 'SELL' | 'NEUTRAL';
  confidence: number; // 0..100
  entryConfirmed: boolean;
  weight: number;
  suggestedEntry: number | null;
  suggestedStopLoss: number | null;
  suggestedTp1: number | null;
  suggestedTp2: number | null;
  suggestedTp3: number | null;
  riskReward: number | null;
  supportingReasons: string[];
  blockingReasons: string[];
}

export interface ConfluenceGroupScore {
  groupId: ConfluenceGroupId;
  label: string;
  enabled: boolean;
  weight: number;
  buyContribution: number; // 0..100 raw group score
  sellContribution: number; // 0..100 raw group score
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  detail: string;
}

export interface MultiStrategyDecisionOutput {
  instrument: string;
  timeframe: string;
  direction: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
  entryPrice: number | null;
  entryZone: { low: number; high: number } | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  riskReward: number | null;
  strategyName: string;
  strategyId: MultiStrategyId | null;
  buyScore: number;
  sellScore: number;
  supportingIndicators: string[];
  conflictingIndicators: string[];
  waitingStrategies?: string[];
  marketCondition: string;
  reasoning: string;
  blockingReasons: string[];
  positionSizing?: PositionSizingSpec | null;
  expiryNote?: string;
  customStrategyResult?: {
    applied: boolean;
    name: string;
    signal: 'BUY' | 'SELL' | 'NEUTRAL';
    confidence: number;
    rationale: string;
  };
  emaIntelligence: EmaIntelligenceReport;
  mtfMatrix: MtfMatrixEntry[];
  confluenceGroups: ConfluenceGroupScore[];
  independentStrategies: StrategyEvaluationResult[];
  evaluatedAt: string;
  engineLayers: {
    marketDataSource: string;
    indicatorCountEvaluated: number;
    deterministicOnly: true;
    liveExecutionAllowed: boolean;
  };
}
