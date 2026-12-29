import type { ForexLiquidityHeatmapResponse, MarketDataAiContext } from '../../src/types/trading.ts';
import type {
  CentralAiDataPackage,
  DataFreshnessItem,
  FootprintAnalysisSummary,
  IlieSnapshotPayload,
} from '../../src/types/institutionalLiquidity.ts';

function calcAge(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((nowMs - ms) / 1000));
}

export function buildCentralAiDataPackage(params: {
  symbol: string;
  assetClass: 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX';
  timeframe: string;
  currentPrice: number | null;
  ilie: IlieSnapshotPayload | null;
  forexLiquidity: ForexLiquidityHeatmapResponse | null;
  footprint: FootprintAnalysisSummary | null;
  marketIntel: MarketDataAiContext | null;
  sentimentSummary: {
    bias: string;
    score: number | null;
    connectedSourcesCount: number;
    freshnessStatus?: 'LIVE' | 'STALE' | 'ESTIMATED' | 'UNAVAILABLE';
    fearGreedLabel?: string | null;
    newsMood?: string | null;
    source: string;
    updatedAt: string | null;
    summary: string;
  } | null;
  nowMs?: number;
}): CentralAiDataPackage {
  const nowMs = params.nowMs ?? Date.now();
  const { symbol, assetClass, timeframe, currentPrice, ilie, forexLiquidity, footprint, marketIntel, sentimentSummary } = params;
  const isCrypto = assetClass === 'CRYPTO';
  const missingDataFields: string[] = [];
  const includedModules: string[] = [];
  const dataSourcesAndFreshness: DataFreshnessItem[] = [];

  // A. LIQUIDITY HEATMAP ANALYSIS
  let liquidityHeatmap: CentralAiDataPackage['liquidityHeatmap'];
  if (isCrypto && (ilie?.combinedOrderBook.connectedVenues || marketIntel?.liquidationMap)) {
    const updatedAt = ilie?.generatedAt || marketIntel?.timestamp || null;
    const ageSec = calcAge(updatedAt, nowMs);
    const hasRealBook = Boolean(ilie && ilie.combinedOrderBook.connectedVenues > 0);
    const quality: DataFreshnessItem['quality'] = hasRealBook ? 'LIVE_REAL' : 'LIVE_MODEL';
    liquidityHeatmap = {
      available: true,
      source: hasRealBook
        ? `ILIE (${ilie!.combinedOrderBook.connectedVenues} exchange order books) + Est. Liquidation Heatmap`
        : 'Estimated Liquidation Heatmap Model',
      dataQuality: quality,
      updatedAt,
      dominantBias: marketIntel?.liquidationMap?.asymmetry || ilie?.scoring.directionalBias || 'BALANCED',
      nearestBsl: ilie?.liquidityAbove?.price ?? marketIntel?.liquidationMap?.nearestShortTarget?.price ?? null,
      nearestSsl: ilie?.liquidityBelow?.price ?? marketIntel?.liquidationMap?.nearestLongTarget?.price ?? null,
      pdh: null,
      pdl: null,
      pwh: null,
      pwl: null,
      totalZones: (ilie?.walls.length ?? 0) + (ilie?.liquidations.estimatedClusters.length ?? 0),
      sweptCount: ilie?.sweepEvents.length ?? 0,
      estimatedLiqAsymmetry: marketIntel?.liquidationMap?.asymmetry ?? null,
      summary: ilie
        ? `${ilie.nextLiquidityTarget} | Walls: ${ilie.walls.length}, Sweeps: ${ilie.sweepEvents.length}, Est. Liq: ${marketIntel?.liquidationMap?.asymmetry || 'N/A'}`
        : `Estimated liquidation asymmetry: ${marketIntel?.liquidationMap?.asymmetry || 'UNAVAILABLE'}`,
      sentToAi: true,
      usedInReasoning: true,
    };
    includedModules.push('LIQUIDITY_HEATMAP');
    dataSourcesAndFreshness.push({
      module: 'Liquidity / Liquidation Heatmap',
      source: liquidityHeatmap.source,
      updatedAt,
      ageSec,
      quality,
      sentToAi: true,
      usedInReasoning: true,
      note: hasRealBook ? 'Live multi-exchange depth + estimated liquidation model.' : 'Model-only liquidation clusters.',
    });
  } else if (!isCrypto && forexLiquidity && forexLiquidity.status !== 'UNAVAILABLE' && forexLiquidity.zones.length > 0) {
    const updatedAt = forexLiquidity.lastUpdated;
    const ageSec = calcAge(updatedAt, nowMs);
    const s = forexLiquidity.summary;
    liquidityHeatmap = {
      available: true,
      source: `${forexLiquidity.source} (Algorithmic OTC Liquidity Model)`,
      dataQuality: 'LIVE_MODEL',
      updatedAt,
      dominantBias: s.dominantBias,
      nearestBsl: s.nearestBsl?.price ?? null,
      nearestSsl: s.nearestSsl?.price ?? null,
      pdh: s.pdh,
      pdl: s.pdl,
      pwh: s.pwh,
      pwl: s.pwl,
      totalZones: s.totalZones,
      sweptCount: s.sweptCount,
      estimatedLiqAsymmetry: null,
      summary: `${s.totalZones} algorithmic zones (${s.highIntensityCount} high, ${s.sweptCount} swept) | Dominant: ${s.dominantBias} | BSL ${s.nearestBsl?.price ?? 'N/A'} / SSL ${s.nearestSsl?.price ?? 'N/A'}`,
      sentToAi: true,
      usedInReasoning: true,
    };
    includedModules.push('LIQUIDITY_HEATMAP');
    dataSourcesAndFreshness.push({
      module: 'Forex / Metals Liquidity Heatmap',
      source: liquidityHeatmap.source,
      updatedAt,
      ageSec,
      quality: 'LIVE_MODEL',
      sentToAi: true,
      usedInReasoning: true,
      note: 'OHLC-derived algorithmic stop/swing clusters (NOT centralized L2 resting orders).',
    });
  } else {
    missingDataFields.push('LIQUIDITY_HEATMAP');
    liquidityHeatmap = {
      available: false,
      source: 'NOT AVAILABLE',
      dataQuality: 'UNAVAILABLE',
      updatedAt: null,
      dominantBias: 'UNAVAILABLE',
      nearestBsl: null,
      nearestSsl: null,
      pdh: null,
      pdl: null,
      pwh: null,
      pwl: null,
      totalZones: 0,
      sweptCount: 0,
      estimatedLiqAsymmetry: null,
      summary: 'NOT AVAILABLE — Liquidity heatmap feed did not return usable data.',
      sentToAi: false,
      usedInReasoning: false,
    };
    dataSourcesAndFreshness.push({
      module: 'Liquidity / Liquidation Heatmap',
      source: 'NOT AVAILABLE',
      updatedAt: null,
      ageSec: null,
      quality: 'UNAVAILABLE',
      sentToAi: false,
      usedInReasoning: false,
      note: 'Feed unavailable or unsupported symbol.',
    });
  }

  // B. CRYPTO / FOREX FOOTPRINT ANALYSIS
  let fpOut: CentralAiDataPackage['footprint'];
  if (footprint && footprint.candlesCount > 0 && footprint.tradeDataKind !== 'UNAVAILABLE') {
    const updatedAt = footprint.generatedAt;
    const ageSec = calcAge(updatedAt, nowMs);
    const isReal = footprint.tradeDataKind === 'REAL_EXECUTED_TRADES';
    const quality: DataFreshnessItem['quality'] =
      footprint.freshness === 'STALE'
        ? 'STALE'
        : isReal
          ? 'LIVE_REAL'
          : 'ESTIMATED_PROXY';
    fpOut = {
      available: true,
      tradeDataKind: footprint.tradeDataKind,
      source: footprint.dataSource,
      exchange: footprint.exchange,
      dataQuality: quality,
      updatedAt,
      realCandlesCount: footprint.realCandlesCount,
      estimatedCandlesCount: footprint.estimatedCandlesCount,
      latestDelta: footprint.latestDelta,
      cumulativeDelta: footprint.cumulativeDelta,
      deltaSlope: footprint.deltaSlope,
      deltaDivergence: footprint.deltaDivergence,
      buyerDominancePct: footprint.buyerDominancePct,
      sellerDominancePct: footprint.sellerDominancePct,
      pocPrice: footprint.pocPrice,
      valueAreaHigh: footprint.valueAreaHigh,
      valueAreaLow: footprint.valueAreaLow,
      pocMigration: footprint.pocMigration,
      buyImbalanceCount: footprint.totalBuyImbalances,
      sellImbalanceCount: footprint.totalSellImbalances,
      stackedBuyLevels: footprint.activeStackedBuyLevels,
      stackedSellLevels: footprint.activeStackedSellLevels,
      absorption: footprint.absorptionSignal,
      exhaustion: footprint.exhaustionSignal,
      failedAuctionHighCount: footprint.failedAuctionHighCount,
      failedAuctionLowCount: footprint.failedAuctionLowCount,
      volumeClusters: footprint.volumeClusters.slice(0, 5),
      entryEvidenceBias: footprint.entryEvidenceBias,
      disclosure: isReal
        ? `Real executed trades from ${footprint.exchange} (${footprint.realCandlesCount}/${footprint.candlesCount} candles live executed).`
        : 'ESTIMATED TICK-VOLUME PROXY ONLY — decentralized OTC FX/Metals do not provide centralized executed bid/ask contracts.',
      sentToAi: true,
      usedInReasoning: true,
    };
    includedModules.push(isReal ? 'FOOTPRINT_REAL_EXECUTED' : 'FOOTPRINT_ESTIMATED_PROXY');
    if (!isReal) missingDataFields.push('CENTRALIZED_EXECUTED_BID_ASK_FOOTPRINT');
    dataSourcesAndFreshness.push({
      module: isCrypto ? 'Crypto Footprint' : 'Forex / Metals Footprint',
      source: footprint.dataSource,
      updatedAt,
      ageSec,
      quality,
      sentToAi: true,
      usedInReasoning: true,
      note: fpOut.disclosure,
    });
  } else {
    missingDataFields.push('FOOTPRINT');
    fpOut = {
      available: false,
      tradeDataKind: 'UNAVAILABLE',
      source: 'NOT AVAILABLE',
      exchange: 'NOT AVAILABLE',
      dataQuality: 'UNAVAILABLE',
      updatedAt: null,
      realCandlesCount: 0,
      estimatedCandlesCount: 0,
      latestDelta: null,
      cumulativeDelta: null,
      deltaSlope: 'UNAVAILABLE',
      deltaDivergence: 'UNAVAILABLE',
      buyerDominancePct: null,
      sellerDominancePct: null,
      pocPrice: null,
      valueAreaHigh: null,
      valueAreaLow: null,
      pocMigration: 'UNAVAILABLE',
      buyImbalanceCount: 0,
      sellImbalanceCount: 0,
      stackedBuyLevels: [],
      stackedSellLevels: [],
      absorption: 'NONE',
      exhaustion: 'NONE',
      failedAuctionHighCount: null,
      failedAuctionLowCount: null,
      volumeClusters: [],
      entryEvidenceBias: 'UNAVAILABLE',
      disclosure: 'NOT AVAILABLE — Footprint data unavailable.',
      sentToAi: false,
      usedInReasoning: false,
    };
    dataSourcesAndFreshness.push({
      module: 'Footprint Analysis',
      source: 'NOT AVAILABLE',
      updatedAt: null,
      ageSec: null,
      quality: 'UNAVAILABLE',
      sentToAi: false,
      usedInReasoning: false,
      note: 'No executed trade tape or usable tick-volume candles.',
    });
  }

  // C. ORDER FLOW ANALYSIS
  const hasRealIlie = Boolean(ilie && ilie.combinedOrderBook.connectedVenues > 0);
  const hasDerivs = Boolean(marketIntel?.available && (marketIntel.metricFacts?.length ?? 0) > 0);
  let orderFlow: CentralAiDataPackage['orderFlow'];
  if (hasRealIlie || hasDerivs) {
    const updatedAt = ilie?.generatedAt || marketIntel?.timestamp || null;
    const ageSec = calcAge(updatedAt, nowMs);
    orderFlow = {
      available: true,
      source: hasRealIlie
        ? `ILIE (${ilie!.combinedOrderBook.connectedVenues} exchanges)${hasDerivs ? ' + Derivatives Feed' : ''}`
        : 'Market Intelligence Derivatives Feed',
      dataQuality: hasRealIlie ? 'LIVE_REAL' : 'LIVE_MODEL',
      updatedAt,
      connectedVenues: ilie?.combinedOrderBook.connectedVenues ?? 0,
      orderBookImbalancePct: ilie?.combinedOrderBook.aggregatedImbalancePct ?? null,
      cvdDeltaUsd: ilie?.cvdSummary?.deltaUsd ?? null,
      cvdSlope: ilie?.cvdSummary?.slope ?? 'UNAVAILABLE',
      openInterestUsd: null,
      fundingRate8h: null,
      accountLongShortRatio: null,
      activeWallsCount: ilie?.walls.length ?? 0,
      absorptionEventsCount: ilie?.absorptionEvents.length ?? 0,
      sweepEventsCount: ilie?.sweepEvents.length ?? 0,
      directionalBias: ilie?.scoring.directionalBias || marketIntel?.sentiment || 'NEUTRAL',
      summary: ilie
        ? `Venues: ${ilie.combinedOrderBook.connectedVenues} | Imb: ${ilie.combinedOrderBook.aggregatedImbalancePct?.toFixed(1) ?? 'N/A'}% | CVD: ${ilie.cvdSummary.deltaUsd ?? 'N/A'} (${ilie.cvdSummary.slope}) | Walls: ${ilie.walls.length} | Abs: ${ilie.absorptionEvents.length}`
        : marketIntel?.compactSummary?.slice(0, 220) || 'Derivatives telemetry available.',
      sentToAi: true,
      usedInReasoning: true,
    };
    includedModules.push('ORDER_FLOW');
    dataSourcesAndFreshness.push({
      module: 'Order Flow & Market Depth',
      source: orderFlow.source,
      updatedAt,
      ageSec,
      quality: orderFlow.dataQuality,
      sentToAi: true,
      usedInReasoning: true,
      note: orderFlow.summary,
    });
  } else {
    missingDataFields.push('ORDER_BOOK_MARKET_DEPTH');
    orderFlow = {
      available: false,
      source: 'NOT AVAILABLE',
      dataQuality: 'UNAVAILABLE',
      updatedAt: null,
      connectedVenues: 0,
      orderBookImbalancePct: null,
      cvdDeltaUsd: null,
      cvdSlope: 'UNAVAILABLE',
      openInterestUsd: null,
      fundingRate8h: null,
      accountLongShortRatio: null,
      activeWallsCount: 0,
      absorptionEventsCount: 0,
      sweepEventsCount: 0,
      directionalBias: 'UNAVAILABLE',
      summary: isCrypto
        ? 'NOT AVAILABLE — Exchange order-book/depth feeds unreachable.'
        : 'NOT AVAILABLE — Centralized order-book depth does not exist for OTC Forex/Metals.',
      sentToAi: false,
      usedInReasoning: false,
    };
    dataSourcesAndFreshness.push({
      module: 'Order Flow & Market Depth',
      source: 'NOT AVAILABLE',
      updatedAt: null,
      ageSec: null,
      quality: 'UNAVAILABLE',
      sentToAi: false,
      usedInReasoning: false,
      note: orderFlow.summary,
    });
  }

  // D. MARKET SENTIMENT ANALYSIS
  let sentiment: CentralAiDataPackage['sentiment'];
  if (sentimentSummary && sentimentSummary.connectedSourcesCount > 0) {
    const ageSec = calcAge(sentimentSummary.updatedAt, nowMs);
    const dataQuality =
      sentimentSummary.freshnessStatus === 'LIVE'
        ? 'LIVE_REAL'
        : sentimentSummary.freshnessStatus === 'STALE'
        ? 'STALE'
        : sentimentSummary.freshnessStatus === 'UNAVAILABLE'
        ? 'UNAVAILABLE'
        : sentimentSummary.freshnessStatus === 'ESTIMATED'
        ? 'ESTIMATED_PROXY'
        : sentimentSummary.connectedSourcesCount >= 3
        ? 'LIVE_REAL'
        : 'ESTIMATED_PROXY';
    sentiment = {
      available: true,
      source: sentimentSummary.source,
      dataQuality,
      updatedAt: sentimentSummary.updatedAt,
      overallBias: sentimentSummary.bias,
      score: sentimentSummary.score,
      connectedSourcesCount: sentimentSummary.connectedSourcesCount,
      fearGreedLabel: sentimentSummary.fearGreedLabel ?? null,
      newsMood: sentimentSummary.newsMood ?? null,
      summary: sentimentSummary.summary,
      sentToAi: true,
      usedInReasoning: true,
    };
    includedModules.push('SENTIMENT');
    dataSourcesAndFreshness.push({
      module: 'Market Sentiment',
      source: sentimentSummary.source,
      updatedAt: sentimentSummary.updatedAt,
      ageSec,
      quality: sentiment.dataQuality,
      sentToAi: true,
      usedInReasoning: true,
      note: sentimentSummary.summary,
    });
  } else {
    missingDataFields.push('MARKET_SENTIMENT');
    sentiment = {
      available: false,
      source: 'NOT AVAILABLE',
      dataQuality: 'UNAVAILABLE',
      updatedAt: null,
      overallBias: 'UNAVAILABLE',
      score: null,
      connectedSourcesCount: 0,
      fearGreedLabel: null,
      newsMood: null,
      summary: 'NOT AVAILABLE — Sentiment feeds returned no live sources.',
      sentToAi: false,
      usedInReasoning: false,
    };
    dataSourcesAndFreshness.push({
      module: 'Market Sentiment',
      source: 'NOT AVAILABLE',
      updatedAt: null,
      ageSec: null,
      quality: 'UNAVAILABLE',
      sentToAi: false,
      usedInReasoning: false,
      note: 'No live sentiment sources returned data.',
    });
  }

  return {
    generatedAt: new Date(nowMs).toISOString(),
    asset: symbol,
    assetClass,
    timeframe,
    currentPrice,
    primarySourceSummary: `Included: ${includedModules.join(', ') || 'NONE'} | Missing: ${missingDataFields.join(', ') || 'NONE'}`,
    liquidityHeatmap,
    footprint: fpOut,
    orderFlow,
    sentiment,
    dataSourcesAndFreshness,
    aiEvidenceUtilization: {
      packageSentToAi: includedModules.length > 0,
      aiUsedInReasoning: includedModules.length > 0,
      weightingHierarchy: [
        '1. Liquidity & Liquidation Heatmap (real depth / algorithmic stop pools)',
        '2. Footprint & Order-Flow (executed exchange trades when available; OTC proxy clearly disclosed)',
        '3. Order-Book Depth, Imbalance, CVD, OI & Funding',
        '4. Market Sentiment & Macro Positioning',
        '5. Multi-Timeframe Structure',
        '6. Price Action & Technical Indicators (EMA, VWAP, ATR, RSI, MACD)',
        '7. ICT / SMC Concepts (BOS, CHoCH, IDM, OB, FVG, OTE — supplementary)',
      ],
      includedModules,
      missingDataFields,
      primaryEvidenceSummary: `Liquidity=${liquidityHeatmap.dominantBias} (${liquidityHeatmap.dataQuality}) | Footprint=${fpOut.entryEvidenceBias} (${fpOut.tradeDataKind}) | OrderFlow=${orderFlow.directionalBias} | Sentiment=${sentiment.overallBias}`,
      honestyNote:
        'Missing or estimated OTC feeds are explicitly disclosed as NOT AVAILABLE or ESTIMATED_PROXY — never fabricated as centralized executed orders or PASSED checks.',
    },
  };
}

export function buildCentralAiDataPackagePrompt(pkg: CentralAiDataPackage): string {
  const lines = [
    `=== CENTRAL AI MARKET-INTELLIGENCE DATA PACKAGE (PRIMARY EVIDENCE) ===`,
    `Asset: ${pkg.asset} (${pkg.assetClass}) | TF: ${pkg.timeframe} | Price: ${pkg.currentPrice ?? 'N/A'} | Generated: ${pkg.generatedAt}`,
    `Evidence Weighting Hierarchy (MANDATORY):`,
    ...pkg.aiEvidenceUtilization.weightingHierarchy.map((w) => `  ${w}`),
    `[A] LIQUIDITY HEATMAP: ${pkg.liquidityHeatmap.available ? `${pkg.liquidityHeatmap.dataQuality} | Source=${pkg.liquidityHeatmap.source} | ${pkg.liquidityHeatmap.summary}` : 'NOT AVAILABLE'}`,
    `[B] FOOTPRINT (${pkg.footprint.tradeDataKind}): ${pkg.footprint.available ? `${pkg.footprint.dataQuality} | ${pkg.footprint.exchange} | Δ=${pkg.footprint.latestDelta} CVD=${pkg.footprint.cumulativeDelta} POC=${pkg.footprint.pocPrice} VAH=${pkg.footprint.valueAreaHigh} VAL=${pkg.footprint.valueAreaLow} BuyImb=${pkg.footprint.buyImbalanceCount} SellImb=${pkg.footprint.sellImbalanceCount} Bias=${pkg.footprint.entryEvidenceBias} | ${pkg.footprint.disclosure}` : 'NOT AVAILABLE'}`,
    `[C] ORDER FLOW & DEPTH: ${pkg.orderFlow.available ? `${pkg.orderFlow.dataQuality} | ${pkg.orderFlow.summary}` : `NOT AVAILABLE (${pkg.orderFlow.summary})`}`,
    `[D] MARKET SENTIMENT: ${pkg.sentiment.available ? `${pkg.sentiment.dataQuality} | Bias=${pkg.sentiment.overallBias} Score=${pkg.sentiment.score ?? 'N/A'} Sources=${pkg.sentiment.connectedSourcesCount} | ${pkg.sentiment.summary}` : 'NOT AVAILABLE'}`,
    `[E] MISSING / UNAVAILABLE FIELDS: ${pkg.aiEvidenceUtilization.missingDataFields.length ? pkg.aiEvidenceUtilization.missingDataFields.join(', ') : 'None'}`,
    `RULE: Prioritize REAL Liquidity, Footprint, Order-Flow, and Sentiment numerical evidence ahead of standalone candlestick or ICT/SMC rules. NEVER fabricate missing fields or claim OTC tick-volume estimates are centralized executed trades.`,
  ];
  return lines.join('\n');
}
