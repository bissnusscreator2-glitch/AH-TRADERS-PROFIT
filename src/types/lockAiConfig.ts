export interface CustomChartIndicatorDef {
  id: string;
  name: string;
  description: string;
  logicSummary: string;
  paramsJson: string;
  outputs: string[];
  applicableTimeframes: string[];
  enabled: boolean;
  aiInstructions: string;
  priority: number;
  updatedAt: string;
}

export interface LockedChartValue {
  id: string;
  category: 'INDICATOR' | 'EMA_PERIOD' | 'PRICE_LEVEL' | 'SR_LEVEL' | 'LIQUIDITY_ZONE' | 'PARAMETER' | 'STRATEGY' | 'TOOL';
  label: string;
  key: string;
  value: string;
  symbol?: string;
  locked: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface ChartAiSettings {
  enabledIndicators: Record<string, boolean>;
  indicatorPeriods: Record<string, number>;
  indicatorPriority: Record<string, number>;
  strategyWeights: Record<string, number>;
  enabledStrategies: Record<string, boolean>;
  enabledTimeframes: string[];
  enabledPriceActionPatterns: Record<string, boolean>;
  liquidityAnalysisEnabled: boolean;
  srDetectionEnabled: boolean;
  customCandleRecognitionEnabled: boolean;
  minConfirmationsRequired: number;
  customIndicators: CustomChartIndicatorDef[];
  lockedValues: LockedChartValue[];
  updatedAt: string;
  updatedBy?: string;
}

export interface AiTradeSetup {
  id: string;
  name: string;
  indicatorOrPattern: string;
  description: string;
  enabled: boolean;
  priority: number;
  applicableTimeframes: string[];
  aiInstructions: string;
  longConditions: string;
  shortConditions: string;
  confirmationRequirements: string;
  invalidationConditions: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface SentimentSourceProvider {
  id: string;
  name: string;
  sourceType: string;
  endpointUrl: string;
  authMethod: 'NONE' | 'BEARER_ENV' | 'HEADER_ENV' | 'QUERY_ENV';
  secretEnvName?: string;
  refreshIntervalSec: number;
  priority: number;
  reliabilityWeight: number;
  enabled: boolean;
  isFallback?: boolean;
  lastStatus: 'UNCHECKED' | 'CONNECTED' | 'ERROR';
  lastCheckedAt?: string | null;
  lastError?: string | null;
  updatedAt: string;
}

export interface CustomSentimentIndicator {
  id: string;
  name: string;
  description: string;
  dataSource: string;
  calculationLogic: string;
  bullishCondition: string;
  bearishCondition: string;
  neutralCondition: string;
  applicableSymbols: string[];
  applicableTimeframes: string[];
  weight: number;
  priority: number;
  enabled: boolean;
  aiInstructions: string;
  updatedAt: string;
}

export interface SentimentAnalysisSettings {
  bullishThreshold: number;
  bearishThreshold: number;
  neutralBandLow: number;
  neutralBandHigh: number;
  weights: {
    institutional: number;
    retail: number;
    news: number;
    social: number;
    derivatives: number;
    volume: number;
  };
  conflictingHandling: 'WAIT' | 'REDUCE_CONFIDENCE' | 'REQUIRE_PRICE_ACTION';
  deduplicateSources: boolean;
  staleAfterSec: number;
  customAiInstructions: string;
  enabledSources: Record<string, boolean>;
  providers: SentimentSourceProvider[];
  customIndicators: CustomSentimentIndicator[];
  history: Array<{ at: string; actor: string; summary: string }>;
  updatedAt: string;
  updatedBy?: string;
}

export interface ManagedEconomicEvent {
  id: string;
  title: string;
  category: string;
  country: string;
  currency: string;
  impact: 'HIGH' | 'MEDIUM' | 'LOW' | 'CUSTOM';
  eventTimeIso: string;
  timezone: string;
  previousValue?: string;
  forecastValue?: string;
  actualValue?: string;
  description?: string;
  enabled: boolean;
  isHistorical?: boolean;
  updatedAt: string;
}

export interface EconomicCalendarSettings {
  categories: string[];
  newsGuard: {
    highImpactBeforeMin: number;
    highImpactAfterMin: number;
    mediumImpactBeforeMin: number;
    mediumImpactAfterMin: number;
    lowImpactAction: 'IGNORE' | 'CAUTION' | 'WAIT';
    requireFreshClosedCandle: boolean;
    volatilityProtection: boolean;
    blockedCurrencies: string[];
    blockedSymbols: string[];
    manageExistingTradesRule: string;
  };
  feedConfig: {
    useForexFactory: boolean;
    customEndpointUrl: string;
    secretEnvName?: string;
    refreshIntervalSec: number;
    autoSync: boolean;
    defaultTimezone: string;
    lastSyncAt?: string | null;
    lastStatus: 'UNCHECKED' | 'CONNECTED' | 'ERROR';
    lastError?: string | null;
  };
  displaySettings: {
    visible: boolean;
    defaultSort: 'TIME_ASC' | 'TIME_DESC' | 'IMPACT';
    defaultCountryFilter: string;
    defaultCurrencyFilter: string;
    defaultImpactFilter: 'ALL' | 'HIGH' | 'MEDIUM' | 'LOW';
    upcomingNotifications: boolean;
    showCountdown: boolean;
    showHistorical: boolean;
  };
  customAiNewsInstructions: string;
  customEvents: ManagedEconomicEvent[];
  history: Array<{ at: string; actor: string; summary: string }>;
  updatedAt: string;
  updatedBy?: string;
}

export interface CandleLockRecord {
  id: string;
  filename: string;
  symbol: string;
  timeframe: string;
  candleType: 'STANDARD' | 'FOOTPRINT' | 'HEIKIN_ASHI' | 'CUSTOM';
  lockedBy: string;
  note?: string;
  version: number;
  candlesCount: number;
  candles: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    footprintMeta?: Record<string, unknown>;
  }>;
  createdAt: string;
}

export interface LockAiConfigBundle {
  chartAi: ChartAiSettings;
  tradeSetups: AiTradeSetup[];
  sentiment: SentimentAnalysisSettings;
  economicCalendar: EconomicCalendarSettings;
}
