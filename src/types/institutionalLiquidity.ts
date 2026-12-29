// Shared Institutional Liquidity Intelligence Engine (ILIE) & Footprint Types

export type IlieEvidenceStatus = 'PASS' | 'ESTIMATED' | 'FAIL' | 'PENDING' | 'UNAVAILABLE' | 'STALE';

export type IlieWallStatus =
  | 'NEW'
  | 'STABLE'
  | 'INCREASING'
  | 'DECREASING'
  | 'MOVED'
  | 'CANCELLED'
  | 'CONSUMED'
  | 'SWEPT'
  | 'REAPPEARED';

export type IlieHistoryWindow = '5m' | '15m' | '30m' | '1H' | '4H' | '24H' | '7d';

export interface IlieOrderBookLevel {
  price: number;
  quantity: number;
  notionalUsd: number;
}

export interface IlieExchangeBookSnapshot {
  exchange: string;
  marketType: 'SPOT' | 'USDM_PERP' | 'COINM_PERP' | 'LINEAR_PERP';
  symbol: string;
  quoteCurrency: string;
  contractMultiplier: number;
  connected: boolean;
  timestamp: string;
  ageSec: number | null;
  lastUpdateId?: string | number | null;
  bestBid: number | null;
  bestAsk: number | null;
  spreadPct: number | null;
  bidDepthNotionalUsd: number;
  askDepthNotionalUsd: number;
  topOfBookImbalancePct: number | null;
  nearMarketImbalancePct: number | null;
  aggregatedImbalancePct: number | null;
  notionalWeightedImbalancePct: number | null;
  largestBidWall: IlieOrderBookLevel | null;
  largestAskWall: IlieOrderBookLevel | null;
  bids: IlieOrderBookLevel[];
  asks: IlieOrderBookLevel[];
  dataQuality: 'LIVE' | 'STALE' | 'UNAVAILABLE';
  error?: string | null;
}

export interface IlieTrackedWall {
  wallId: string;
  exchange: string;
  symbol: string;
  side: 'BID' | 'ASK';
  price: number;
  quantity: number;
  notionalUsd: number;
  firstDetectedAt: string;
  lastDetectedAt: string;
  currentQuantity: number;
  previousQuantity: number;
  sizeChangePct: number;
  distancePct: number;
  persistenceSec: number;
  movementDirection: 'UP' | 'DOWN' | 'STATIONARY' | 'NONE';
  status: IlieWallStatus;
  evidenceNote: string;
}

export interface IlieHistoricalSnapshot {
  sequence: number;
  exchange: string;
  symbol: string;
  timestamp: string;
  timestampMs: number;
  midPrice: number;
  bidNotionalUsd: number;
  askNotionalUsd: number;
  bids: Array<[number, number]>; // [price, qty]
  asks: Array<[number, number]>;
  dataSource: string;
  dataQuality: 'LIVE' | 'STALE';
}

export interface IlieHistoricalZoneComparison {
  priceLow: number;
  priceHigh: number;
  midPrice: number;
  side: 'BID' | 'ASK' | 'BALANCED';
  currentLiquidityUsd: number;
  previousLiquidityUsd: number;
  liquidityChangePct: number | null;
  wallPersistenceSec: number;
  historicalReactionCount: number;
  absorptionDetected: boolean;
  sweepCount: number;
  distancePct: number;
  zoneLabel: string;
}

export interface IlieAbsorptionEvent {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  price: number;
  absorptionQty: number;
  aggressiveVolumeUsd: number;
  passiveLiquidityChangePct: number | null;
  priceResponsePct: number;
  timeframe: string;
  detectedAt: string;
  confidence: number;
  evidenceQuality: 'CONFIRMED' | 'DEVELOPING' | 'UNCONFIRMED';
  explanation: string;
}

export interface IlieSweepEvent {
  id: string;
  type: 'BSL_SWEEP' | 'SSL_SWEEP' | 'EQH_SWEEP' | 'EQL_SWEEP' | 'PDH_SWEEP' | 'PDL_SWEEP' | 'SESSION_HIGH_SWEEP' | 'SESSION_LOW_SWEEP';
  levelPrice: number;
  sweepPrice: number;
  reclaimed: boolean;
  displacementConfirmed: boolean;
  volumeMultiple: number | null;
  timestamp: string;
  explanation: string;
}

export interface IlieLiquidationCluster {
  price: number;
  side: 'LONG_LIQ' | 'SHORT_LIQ';
  estimatedNotionalUsd: number;
  leverageBand: string;
  distancePct: number;
  sourceType: 'ACTUAL_REPORTED' | 'ESTIMATED_MODEL';
}

export interface IlieLiquidationIntelligence {
  actualReportedStatus: IlieEvidenceStatus;
  actualReportedReason: string;
  actualLongLiquidationsUsd: number | null;
  actualShortLiquidationsUsd: number | null;
  actualEventsCount: number;
  estimatedStatus: IlieEvidenceStatus;
  estimatedClusters: IlieLiquidationCluster[];
  squeezeRisk: 'LONG_SQUEEZE' | 'SHORT_SQUEEZE' | 'BALANCED' | 'UNAVAILABLE';
}

export interface IlieConcentrationSummary {
  restingOrderNotionalUsd: number | null;
  executedMarketVolumeUsd: number | null;
  passiveAbsorptionCount: number;
  confirmedPriceResponse: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'NONE';
  replenishmentDetected: boolean;
  migrationDirection: 'UP' | 'DOWN' | 'STATIONARY' | 'UNKNOWN';
  summary: string;
}

export interface IlieScoringResult {
  buyerPressureScore: number | null; // 0..100
  sellerPressureScore: number | null; // 0..100
  buySellImbalancePct: number | null; // -100..+100
  absorptionScore: number | null; // 0..100
  liquidityQuality: 'HIGH' | 'MEDIUM' | 'LOW' | 'UNAVAILABLE';
  dataConfidence: number; // 0..100 (separate from directional confidence!)
  missingData: string[];
  directionalBias: 'BUYER_DOMINANT' | 'SELLER_DOMINANT' | 'BALANCED' | 'UNAVAILABLE';
}

export interface IlieReportItem {
  index: number;
  key: string;
  label: string;
  status: IlieEvidenceStatus;
  value: string;
  explanation: string;
}

export interface IlieSnapshotPayload {
  symbol: string;
  timeframe: string;
  assetClass: 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX';
  generatedAt: string;
  currentPrice: number | null;
  collectionStartedAt: string | null;
  historicalWindow: IlieHistoryWindow;
  historicalCoverageWindow: string;
  historicalSnapshotsCount: number;
  exchanges: IlieExchangeBookSnapshot[];
  combinedOrderBook: {
    bidDepthNotionalUsd: number;
    askDepthNotionalUsd: number;
    topOfBookImbalancePct: number | null;
    nearMarketImbalancePct: number | null;
    aggregatedImbalancePct: number | null;
    notionalWeightedImbalancePct: number | null;
    spreadPct: number | null;
    connectedVenues: number;
  };
  walls: IlieTrackedWall[];
  buyerConcentration: IlieConcentrationSummary;
  sellerConcentration: IlieConcentrationSummary;
  cvdSummary: {
    status: IlieEvidenceStatus;
    deltaUsd: number | null;
    buyVolumeUsd: number | null;
    sellVolumeUsd: number | null;
    slope: 'RISING' | 'FALLING' | 'FLAT' | 'UNAVAILABLE';
    source: string;
  };
  absorptionEvents: IlieAbsorptionEvent[];
  sweepEvents: IlieSweepEvent[];
  historicalZones: IlieHistoricalZoneComparison[];
  liquidations: IlieLiquidationIntelligence;
  liquidityAbove: { price: number | null; notionalUsd: number | null; distancePct: number | null };
  liquidityBelow: { price: number | null; notionalUsd: number | null; distancePct: number | null };
  nextLiquidityTarget: string;
  scoring: IlieScoringResult;
  reportItems: IlieReportItem[]; // Exactly 25 standardized items
  errors: string[];
  limitations: string[];
}

// === FOOTPRINT TYPES ===

export interface FootprintPriceLevel {
  price: number;
  bid_volume: number; // Executed sell volume at bid (or tick-volume estimate on FX)
  ask_volume: number; // Executed buy volume at ask (or tick-volume estimate on FX)
  total_volume: number;
  delta: number; // ask_volume - bid_volume
  imbalance_ratio: number; // max(ask/bid, bid/ask)
  buy_imbalance: boolean;
  sell_imbalance: boolean;
  data_source: string;
  is_estimated: boolean;
}

export interface FootprintVolumeCluster {
  price: number;
  volume: number;
  delta: number;
  sharePct: number;
}

export interface FootprintCandle {
  symbol: string;
  timeframe: string;
  timestamp: number; // Unix seconds
  isoTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  price_levels: FootprintPriceLevel[];
  total_bid_volume: number;
  total_ask_volume: number;
  total_volume: number;
  total_delta: number;
  poc_price: number;
  vah_price: number;
  val_price: number;
  aggressive_buy_volume: number;
  aggressive_sell_volume: number;
  volume_clusters: FootprintVolumeCluster[];
  trade_count: number | null;
  stacked_buy_imbalances: number[];
  stacked_sell_imbalances: number[];
  buy_imbalance_count: number;
  sell_imbalance_count: number;
  absorption: 'BULLISH' | 'BEARISH' | 'NONE';
  exhaustion: 'BUY_EXHAUSTION' | 'SELL_EXHAUSTION' | 'NONE';
  unfinished_auction_high: boolean | null;
  unfinished_auction_low: boolean | null;
  failed_auction_high: boolean | null;
  failed_auction_low: boolean | null;
  data_source: string;
  data_quality: 'LIVE_EXECUTED' | 'ESTIMATED_TICK_VOLUME' | 'STALE' | 'UNAVAILABLE';
  is_estimated: boolean;
  freshness: 'LIVE' | 'DELAYED' | 'STALE' | 'UNAVAILABLE';
}

export interface FootprintAnalysisSummary {
  status: IlieEvidenceStatus;
  symbol: string;
  timeframe: string;
  assetClass: 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX';
  exchange: string;
  dataSource: string;
  tradeDataKind: 'REAL_EXECUTED_TRADES' | 'ESTIMATED_TICK_VOLUME' | 'UNAVAILABLE';
  realCandlesCount: number;
  estimatedCandlesCount: number;
  isEstimated: boolean;
  freshness: 'LIVE' | 'DELAYED' | 'STALE' | 'EXPIRED' | 'HISTORICAL' | 'WEEKEND_CLOSED' | 'UNAVAILABLE';
  dataUpdatedAtMs?: number;
  lastCandleTimeSec?: number | null;
  marketHoursStatus?: 'OPEN' | 'WEEKEND_CLOSED' | 'UNKNOWN';
  gapWarnings?: string[];
  isHistoricalOnly?: boolean;
  generatedAt: string;
  candlesCount: number;
  priceStep: number;
  cumulativeDelta: number;
  latestDelta: number;
  deltaSlope: 'POSITIVE' | 'NEGATIVE' | 'FLAT';
  deltaDivergence: 'BULLISH_DIVERGENCE' | 'BEARISH_DIVERGENCE' | 'NONE';
  buyerDominancePct: number | null;
  sellerDominancePct: number | null;
  aggressiveBuyVolume: number;
  aggressiveSellVolume: number;
  totalBuyImbalances: number;
  totalSellImbalances: number;
  pocPrice: number | null;
  valueAreaHigh: number | null;
  valueAreaLow: number | null;
  pocMigration: 'UP' | 'DOWN' | 'FLAT' | 'UNKNOWN';
  volumeClusters: FootprintVolumeCluster[];
  failedAuctionHighCount: number | null;
  failedAuctionLowCount: number | null;
  activeStackedBuyLevels: number[];
  activeStackedSellLevels: number[];
  absorptionSignal: 'BULLISH' | 'BEARISH' | 'NONE';
  exhaustionSignal: 'BUY_EXHAUSTION' | 'SELL_EXHAUSTION' | 'NONE';
  entryEvidenceBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'UNAVAILABLE';
  limitations: string[];
  findings: string[];
  candles: FootprintCandle[];
}

export interface DataFreshnessItem {
  module: string;
  source: string;
  updatedAt: string | null;
  ageSec: number | null;
  quality: 'LIVE_REAL' | 'LIVE_MODEL' | 'ESTIMATED_PROXY' | 'STALE' | 'UNAVAILABLE';
  sentToAi: boolean;
  usedInReasoning: boolean;
  note: string;
}

export interface CentralAiDataPackage {
  generatedAt: string;
  asset: string;
  assetClass: 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX';
  timeframe: string;
  currentPrice: number | null;
  primarySourceSummary: string;
  // Section A: Liquidity Heatmap Analysis
  liquidityHeatmap: {
    available: boolean;
    source: string;
    dataQuality: DataFreshnessItem['quality'];
    updatedAt: string | null;
    dominantBias: string;
    nearestBsl: number | null;
    nearestSsl: number | null;
    pdh: number | null;
    pdl: number | null;
    pwh: number | null;
    pwl: number | null;
    totalZones: number;
    sweptCount: number;
    estimatedLiqAsymmetry: string | null;
    summary: string;
    sentToAi: boolean;
    usedInReasoning: boolean;
  };
  // Section B: Crypto / Forex Footprint Analysis
  footprint: {
    available: boolean;
    tradeDataKind: FootprintAnalysisSummary['tradeDataKind'];
    source: string;
    exchange: string;
    dataQuality: DataFreshnessItem['quality'];
    updatedAt: string | null;
    realCandlesCount: number;
    estimatedCandlesCount: number;
    latestDelta: number | null;
    cumulativeDelta: number | null;
    deltaSlope: string;
    deltaDivergence: string;
    buyerDominancePct: number | null;
    sellerDominancePct: number | null;
    pocPrice: number | null;
    valueAreaHigh: number | null;
    valueAreaLow: number | null;
    pocMigration: string;
    buyImbalanceCount: number;
    sellImbalanceCount: number;
    stackedBuyLevels: number[];
    stackedSellLevels: number[];
    absorption: string;
    exhaustion: string;
    failedAuctionHighCount: number | null;
    failedAuctionLowCount: number | null;
    volumeClusters: FootprintVolumeCluster[];
    entryEvidenceBias: string;
    disclosure: string;
    sentToAi: boolean;
    usedInReasoning: boolean;
  };
  // Section C: Order Flow Analysis
  orderFlow: {
    available: boolean;
    source: string;
    dataQuality: DataFreshnessItem['quality'];
    updatedAt: string | null;
    connectedVenues: number;
    orderBookImbalancePct: number | null;
    cvdDeltaUsd: number | null;
    cvdSlope: string;
    openInterestUsd: number | null;
    fundingRate8h: number | null;
    accountLongShortRatio: number | null;
    activeWallsCount: number;
    absorptionEventsCount: number;
    sweepEventsCount: number;
    directionalBias: string;
    summary: string;
    sentToAi: boolean;
    usedInReasoning: boolean;
  };
  // Section D: Market Sentiment Analysis
  sentiment: {
    available: boolean;
    source: string;
    dataQuality: DataFreshnessItem['quality'];
    updatedAt: string | null;
    overallBias: string;
    score: number | null;
    connectedSourcesCount: number;
    fearGreedLabel: string | null;
    newsMood: string | null;
    summary: string;
    sentToAi: boolean;
    usedInReasoning: boolean;
  };
  // Section E: Data Source & Freshness
  dataSourcesAndFreshness: DataFreshnessItem[];
  // Section F: AI Evidence Utilization
  aiEvidenceUtilization: {
    packageSentToAi: boolean;
    aiUsedInReasoning: boolean;
    weightingHierarchy: string[];
    includedModules: string[];
    missingDataFields: string[];
    primaryEvidenceSummary: string;
    honestyNote: string;
  };
}
