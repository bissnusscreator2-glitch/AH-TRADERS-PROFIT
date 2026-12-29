import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSharedAiRegistry,
  getAiSelectionsOverview,
  resolveModuleAiTarget,
  resolveRegistryTargetForTest,
} from './aiSelectionsStore.ts';
import { getAiUsageSummary } from './aiProviderDirectory.ts';
import {
  getModelHealthList,
  getProviderHealthList,
  listAiErrorMonitorEntries,
} from './aiReliabilityStore.ts';
import { generateProviderText, sanitizeAiSecretText } from './aiProviders.ts';
import {
  ALL_CONFLUENCE_GROUP_IDS,
  ALL_STRATEGY_IDS,
  getStrategyEngineConfig,
  updateStrategyEngineConfig,
} from './strategyConfigStore.ts';
import {
  getUniversalIndicatorRegistry,
  registerCustomUniversalIndicator,
  setUniversalIndicatorEnabled,
  updateUniversalIndicatorParams,
} from './universalIndicators.ts';
import {
  getEffectiveInstruments,
  getExnessIntegrationStatus,
  getMarketFeedHealth,
} from './marketData.ts';
import { runBacktestSimulation } from './backtestEngine.ts';
import { getPaperAccountState } from './paperTradingEngine.ts';
import {
  addAuditLog,
  listBacktestHistory,
  listJournalEntries,
  listSignals,
} from './store.ts';
import type { BacktestConfig, TradeSignal } from '../src/types/trading.ts';
import type { StrategyEngineConfig } from '../src/types/aiProviderDirectory.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const CUSTOM_STRATEGIES_PATH = path.join(DATA_DIR, 'perf_custom_strategies.json');
const VERSIONS_PATH = path.join(DATA_DIR, 'perf_versions.json');
const PROPOSALS_PATH = path.join(DATA_DIR, 'perf_change_proposals.json');

export interface CustomStrategyRecord {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  description: string;
  entryRules: string;
  exitRules: string;
  confirmations: string[];
  timeframes: string[];
  riskRewardMin: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

export interface ConfigVersionRecord {
  id: string;
  targetType: 'STRATEGY_CONFIG' | 'CUSTOM_STRATEGY' | 'INDICATOR' | 'CONFLUENCE' | 'RISK';
  targetId: string;
  label: string;
  snapshot: unknown;
  createdAt: string;
  createdBy: string;
  reason: string;
}

export interface ChangeProposalRecord {
  id: string;
  source: 'MANUAL' | 'AI_OPTIMIZER';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  title: string;
  targetType: 'STRATEGY_CONFIG' | 'INDICATOR' | 'CUSTOM_STRATEGY';
  targetId: string;
  problem: string;
  evidence: string;
  expectedBenefit: string;
  risk: string;
  beforeSnapshot: unknown;
  proposedPatch: Record<string, unknown>;
  createdAt: string;
  createdBy: string;
  decidedAt?: string;
  decidedBy?: string;
  decisionNote?: string;
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function recordVersion(
  targetType: ConfigVersionRecord['targetType'],
  targetId: string,
  label: string,
  snapshot: unknown,
  actor: string,
  reason: string
): ConfigVersionRecord {
  const list = readJson<ConfigVersionRecord[]>(VERSIONS_PATH, []);
  const rec: ConfigVersionRecord = {
    id: `ver-${crypto.randomBytes(5).toString('hex')}`,
    targetType,
    targetId,
    label,
    snapshot,
    createdAt: new Date().toISOString(),
    createdBy: actor,
    reason,
  };
  list.unshift(rec);
  writeJson(VERSIONS_PATH, list.slice(0, 150));
  return rec;
}

export function listConfigVersions(targetType?: string): ConfigVersionRecord[] {
  const list = readJson<ConfigVersionRecord[]>(VERSIONS_PATH, []);
  return targetType && targetType !== 'ALL' ? list.filter((v) => v.targetType === targetType) : list;
}

export function listChangeProposals(): ChangeProposalRecord[] {
  return readJson<ChangeProposalRecord[]>(PROPOSALS_PATH, []);
}

export function listCustomStrategies(): CustomStrategyRecord[] {
  return readJson<CustomStrategyRecord[]>(CUSTOM_STRATEGIES_PATH, []);
}

function classifyOutcome(s: TradeSignal): 'WIN' | 'LOSS' | 'BREAKEVEN' | 'OPEN' | 'WAIT_OR_REJECTED' {
  const status = String(s.status || '').toUpperCase();
  const dir = String(s.direction || '').toUpperCase();
  if (dir === 'WAIT' || dir === 'NO_TRADE' || dir === 'NEUTRAL' || status === 'EXPIRED' || status === 'CANCELLED' || status === 'INVALIDATED') {
    return 'WAIT_OR_REJECTED';
  }
  if (/TP|HIT_TP|WIN|TARGET/.test(status)) return 'WIN';
  if (/SL|HIT_SL|LOSS|STOPPED/.test(status)) return 'LOSS';
  if (/BE|BREAKEVEN/.test(status)) return 'BREAKEVEN';
  return 'OPEN';
}

function computeStatsFromSignals(signals: TradeSignal[]) {
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let open = 0;
  let waitOrRejected = 0;
  let sumRR = 0;
  let rrCount = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let runningR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;

  const sorted = [...signals].sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));

  for (const s of sorted) {
    const out = classifyOutcome(s);
    const rr = Number.isFinite(Number(s.riskReward)) && Number(s.riskReward) > 0 ? Number(s.riskReward) : null;
    if (rr !== null && out !== 'WAIT_OR_REJECTED') {
      sumRR += rr;
      rrCount += 1;
    }
    if (out === 'WIN') {
      wins += 1;
      const r = rr ?? 1;
      grossWinR += r;
      runningR += r;
    } else if (out === 'LOSS') {
      losses += 1;
      grossLossR += 1;
      runningR -= 1;
    } else if (out === 'BREAKEVEN') {
      breakeven += 1;
    } else if (out === 'OPEN') {
      open += 1;
    } else {
      waitOrRejected += 1;
    }
    if (runningR > peakR) peakR = runningR;
    const dd = peakR - runningR;
    if (dd > maxDrawdownR) maxDrawdownR = dd;
  }

  const closed = wins + losses;
  return {
    totalSignals: signals.length,
    tradeCount: wins + losses + breakeven + open,
    closedCount: closed,
    wins,
    losses,
    breakeven,
    open,
    waitOrRejected,
    winRate: closed > 0 ? Number(((wins / closed) * 100).toFixed(1)) : null,
    lossRate: closed > 0 ? Number(((losses / closed) * 100).toFixed(1)) : null,
    profitFactor: grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? null : null,
    avgRR: rrCount > 0 ? Number((sumRR / rrCount).toFixed(2)) : null,
    netR: Number((grossWinR - grossLossR).toFixed(2)),
    maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    expectancyR: closed > 0 ? Number(((grossWinR - grossLossR) / closed).toFixed(2)) : null,
  };
}

// --------------------- MODULE 1: Complete Engine Inventory ---------------------

export function getFullEngineInventory() {
  const registry = buildSharedAiRegistry();
  const selections = getAiSelectionsOverview();
  const usage = getAiUsageSummary();
  const feedHealth = getMarketFeedHealth();
  const exness = getExnessIntegrationStatus();
  const instruments = getEffectiveInstruments();
  const stratCfg = getStrategyEngineConfig();
  const customStrategies = listCustomStrategies();
  const indicators = getUniversalIndicatorRegistry({ limit: 500 });
  const signals = listSignals();
  const journal = listJournalEntries();
  const backtests = listBacktestHistory();
  const paper = getPaperAccountState();
  const aiErrors = listAiErrorMonitorEntries({ status: 'OPEN' });

  const unavailableSources: string[] = [];
  if (!exness.configured) unavailableSources.push(`Exness API: ${exness.message}`);
  if (signals.length === 0) unavailableSources.push('Historical trade signals store is currently empty (0 recorded signals).');
  if (backtests.length === 0) unavailableSources.push('Backtest history is currently empty (run a historical backtest to populate).');
  if (registry.providers.every((p) => !p.keyConfigured && p.providerType !== 'ollama')) {
    unavailableSources.push('No external AI provider API keys are currently configured.');
  }

  return {
    generatedAt: new Date().toISOString(),
    ai: {
      providerCount: registry.providers.length,
      configuredProviderCount: registry.providers.filter((p) => p.keyConfigured || p.providerType === 'ollama').length,
      totalModels: registry.models.length,
      activeAssignments: selections.modules.filter((m) => Boolean(m.providerId && m.modelId)).length,
      openAiErrors: aiErrors.length,
      usage,
      providers: registry.providers,
    },
    indicators: {
      totalDiscovered: indicators.totalCount,
      enabledCount: indicators.items.filter((i) => i.enabled).length,
      customCount: indicators.items.filter((i) => !i.isBuiltIn).length,
      categories: indicators.categories,
      corePeriods: stratCfg.indicatorPeriods,
      emaPeriods: stratCfg.emaPeriods,
    },
    strategies: {
      builtInCount: ALL_STRATEGY_IDS.length,
      builtInEnabledCount: ALL_STRATEGY_IDS.filter((id) => stratCfg.enabledStrategies[id]).length,
      customCount: customStrategies.length,
      confluenceGroupsCount: ALL_CONFLUENCE_GROUP_IDS.length,
      buyThreshold: stratCfg.buyThreshold,
      sellThreshold: stratCfg.sellThreshold,
      minRiskReward: stratCfg.minRiskReward,
      maxRiskPct: stratCfg.maxRiskPct,
      maxSpreadAtrRatio: stratCfg.maxSpreadAtrRatio,
      requireIctForAllStrategies: stratCfg.requireIctForAllStrategies,
      newsLockoutEnabled: stratCfg.newsLockoutEnabled,
      liveExecutionEnabled: stratCfg.liveExecutionEnabled,
    },
    marketData: {
      instrumentCount: instruments.length,
      feedHealth,
      exnessStatus: exness,
      enabledTimeframes: stratCfg.enabledTimeframes,
    },
    records: {
      signalCount: signals.length,
      journalCount: journal.length,
      backtestCount: backtests.length,
      paperBalanceUsd: paper.availableBalanceUsd,
      paperOpenPositions: paper.openPositions.length,
      paperClosedTrades: paper.closedTrades.length,
    },
    unavailableSources,
  };
}

// --------------------- MODULE 2: Entry Performance Analyzer ---------------------

export function getEntryPerformanceAnalysis(filters?: {
  symbol?: string;
  timeframe?: string;
  direction?: string;
  strategy?: string;
  limit?: number;
}) {
  const signals = listSignals();
  const journal = listJournalEntries();
  const journalBySignal = new Map(journal.filter((j) => j.signalId).map((j) => [j.signalId!, j]));

  let filtered = [...signals];
  if (filters?.symbol && filters.symbol !== 'ALL') {
    filtered = filtered.filter((s) => s.symbol === filters.symbol);
  }
  if (filters?.timeframe && filters.timeframe !== 'ALL') {
    filtered = filtered.filter((s) => s.timeframe === filters.timeframe);
  }
  if (filters?.direction && filters.direction !== 'ALL') {
    filtered = filtered.filter((s) => String(s.direction).toUpperCase() === filters.direction!.toUpperCase());
  }
  if (filters?.strategy && filters.strategy !== 'ALL') {
    filtered = filtered.filter((s) => (s.strategyId || s.strategyName || 'UNSPECIFIED') === filters.strategy);
  }

  const limit = Math.max(1, Math.min(300, filters?.limit || 120));
  const summary = computeStatsFromSignals(filtered);

  const entries = filtered.slice(0, limit).map((s) => {
    const j = journalBySignal.get(s.id);
    const outcome = classifyOutcome(s);
    return {
      id: s.id,
      tradeCode: s.tradeCode || s.id,
      symbol: s.symbol,
      timeframe: s.timeframe,
      direction: s.direction,
      entry: s.entry,
      stopLoss: s.stopLoss,
      tp1: s.tp1,
      tp2: s.tp2,
      tp3: s.tp3,
      riskReward: s.riskReward,
      status: s.status,
      outcome,
      createdAt: s.createdAt,
      strategy: s.strategyName || s.strategyId || 'UNAVAILABLE',
      aiProvider: s.providerMeta?.provider || 'UNAVAILABLE',
      aiModel: s.providerMeta?.resolvedModel || s.providerMeta?.model || 'UNAVAILABLE',
      confidenceScore: s.confidenceScore ?? s.standardizedDecisionReport?.confidenceScore ?? null,
      marketStructure: s.standardizedDecisionReport?.marketStructure || 'UNAVAILABLE',
      liquidity: s.standardizedDecisionReport?.liquidity || 'UNAVAILABLE',
      marketSession: s.standardizedDecisionReport?.marketSession || 'UNAVAILABLE',
      indicatorConfluence: s.standardizedDecisionReport?.indicatorConfluence || 'UNAVAILABLE',
      ictConfirmations: s.detectedConcepts || s.breakerBlocks || [],
      evidence: s.evidence || [],
      conflictingFactors: s.conflictingFactors || [],
      reasonForEntry: s.reasonForEntry || s.analysisSummary || 'UNAVAILABLE',
      reasonForStopLoss: s.reasonForStopLoss || 'UNAVAILABLE',
      realizedPnl: j?.pnl ?? null,
      dataSource: s.dataSource || 'UNAVAILABLE',
    };
  });

  return {
    totalMatched: filtered.length,
    summary,
    entries,
    note: signals.length === 0
      ? 'No historical trade signals have been recorded yet. Metrics are never fabricated.'
      : 'Attribution is calculated strictly from persisted TradeSignal and JournalEntry records.',
  };
}

// --------------------- MODULE 3: Model Performance Manager ---------------------

export function getModelPerformanceProfiles() {
  const registry = buildSharedAiRegistry();
  const providerHealth = getProviderHealthList();
  const modelHealth = getModelHealthList();
  const errors = listAiErrorMonitorEntries();
  const signals = listSignals();

  const pHealthMap = new Map(providerHealth.map((p) => [p.providerId, p]));
  const mHealthMap = new Map(modelHealth.map((m) => [`${m.providerId}::${m.modelId}`, m]));

  const profiles = registry.models.map((m) => {
    const ph = pHealthMap.get(m.providerId);
    const mh = mHealthMap.get(m.uid);
    const modelErrors = errors.filter((e) => e.providerId === m.providerId && (!e.modelName || e.modelName === m.modelId));
    const attributedSignals = signals.filter(
      (s) =>
        s.providerMeta?.model === m.modelId ||
        s.providerMeta?.resolvedModel === m.modelId ||
        (s.providerMeta?.provider || '').toLowerCase() === m.providerName.toLowerCase()
    );
    const tradeStats = computeStatsFromSignals(attributedSignals);

    return {
      uid: m.uid,
      providerId: m.providerId,
      providerName: m.providerName,
      providerType: m.providerType,
      modelId: m.modelId,
      label: m.label,
      isConfigured: m.isConfigured,
      isActiveGlobal: m.isActiveGlobal,
      availabilityStatus: m.availabilityStatus,
      availabilityLabel: m.availabilityLabel,
      capabilities: m.capabilities || [],
      healthState: mh?.healthState || ph?.quotaState || 'UNKNOWN',
      consecutiveFailures: ph?.consecutiveFailures ?? 0,
      lastSuccessAt: ph?.lastSuccessAt || null,
      lastFailureAt: ph?.lastFailureAt || null,
      lastErrorMessage: mh?.lastErrorMessage || ph?.lastErrorMessage || m.lastErrorMessage || null,
      errorCount: modelErrors.reduce((acc, e) => acc + (e.frequency || 1), 0),
      openErrorCount: modelErrors.filter((e) => e.status === 'OPEN').length,
      // Explicitly SEPARATE AI response reliability from trading profitability!
      tradeAttribution: {
        sampleSize: attributedSignals.length,
        closedCount: tradeStats.closedCount,
        wins: tradeStats.wins,
        losses: tradeStats.losses,
        winRate: tradeStats.winRate,
        expectancyR: tradeStats.expectancyR,
      },
    };
  });

  return {
    totalModels: profiles.length,
    profiles,
    note: 'AI provider reliability (API success/errors) is intentionally separated from trading outcome metrics (win rate requires closed attributed signals).',
  };
}

// --------------------- MODULE 4: Indicator Performance Analyzer ---------------------

export function getIndicatorPerformanceAnalysis(search?: string, category?: string) {
  const reg = getUniversalIndicatorRegistry({
    limit: 500,
    search: search?.trim() || undefined,
    category: (category && category !== 'ALL' ? category : 'ALL') as never,
  });
  const signals = listSignals();

  const items = reg.items.map((ind) => {
    const token = ind.code.toLowerCase();
    const nameTok = ind.name.toLowerCase();
    let buyHits = 0;
    let sellHits = 0;
    let conflictHits = 0;

    for (const s of signals) {
      const text = `${(s.evidence || []).join(' ')} ${s.analysisSummary || ''} ${s.standardizedDecisionReport?.indicatorConfluence || ''}`.toLowerCase();
      if (text.includes(token) || (nameTok.length > 3 && text.includes(nameTok))) {
        const dir = String(s.direction).toUpperCase();
        if (dir.includes('BUY') || dir === 'LONG') buyHits += 1;
        else if (dir.includes('SELL') || dir === 'SHORT') sellHits += 1;
      }
      const conflictText = (s.conflictingFactors || []).join(' ').toLowerCase();
      if (conflictText.includes(token)) conflictHits += 1;
    }

    return {
      ...ind,
      signalUsage: {
        totalMentions: buyHits + sellHits,
        buyContribution: buyHits,
        sellContribution: sellHits,
        conflictingObservations: conflictHits,
      },
    };
  });

  return {
    totalCount: reg.totalCount,
    filteredCount: reg.filteredCount,
    categories: reg.categories,
    corePeriods: getStrategyEngineConfig().indicatorPeriods,
    emaPeriods: getStrategyEngineConfig().emaPeriods,
    items,
  };
}

export function toggleIndicatorSafe(id: string, enabled: boolean, actor: string) {
  const reg = getUniversalIndicatorRegistry({ limit: 500 });
  const before = reg.items.find((i) => i.id === id);
  if (!before) throw new Error(`Indicator "${id}" not found.`);
  recordVersion('INDICATOR', id, `Indicator ${before.name}`, { ...before }, actor, `Before toggle enabled=${enabled}`);
  const updated = setUniversalIndicatorEnabled(id, enabled);
  addAuditLog(actor, 'PERF_INDICATOR_TOGGLE', id, `enabled=${enabled}`);
  return updated;
}

export function updateIndicatorParamsSafe(id: string, params: Record<string, number | string | boolean>, actor: string) {
  const reg = getUniversalIndicatorRegistry({ limit: 500 });
  const before = reg.items.find((i) => i.id === id);
  if (!before) throw new Error(`Indicator "${id}" not found.`);
  recordVersion('INDICATOR', id, `Indicator ${before.name}`, { ...before }, actor, 'Before parameter update');
  const updated = updateUniversalIndicatorParams(id, params);
  addAuditLog(actor, 'PERF_INDICATOR_UPDATE', id, JSON.stringify(params).slice(0, 120));
  return updated;
}

export function addCustomIndicatorSafe(input: Parameters<typeof registerCustomUniversalIndicator>[0], actor: string) {
  const created = registerCustomUniversalIndicator(input);
  recordVersion('INDICATOR', created.id, `Custom Indicator ${created.name}`, created, actor, 'Created custom indicator');
  addAuditLog(actor, 'PERF_INDICATOR_ADD', created.id, created.name);
  return created;
}

// --------------------- MODULE 5: Strategy Performance Center ---------------------

export function getStrategyPerformanceAnalysis() {
  const cfg = getStrategyEngineConfig();
  const custom = listCustomStrategies();
  const signals = listSignals();
  const backtests = listBacktestHistory();

  const builtIn = ALL_STRATEGY_IDS.map((id) => {
    const matching = signals.filter(
      (s) =>
        (s.strategyId || '').toUpperCase().includes(id) ||
        (s.strategyName || '').toUpperCase().includes(id.replace(/_/g, ' '))
    );
    return {
      id,
      name: id.replace(/_/g, ' '),
      type: 'BUILT_IN' as const,
      version: 'Engine Live',
      enabled: Boolean(cfg.enabledStrategies[id]),
      weight: cfg.strategyWeights[id],
      liveStats: computeStatsFromSignals(matching),
    };
  });

  const customAnalyzed = custom.map((cs) => {
    const matching = signals.filter((s) => s.strategyId === cs.id || s.strategyName === cs.name);
    return {
      ...cs,
      type: 'CUSTOM' as const,
      weight: 1.0,
      liveStats: computeStatsFromSignals(matching),
    };
  });

  return {
    config: cfg,
    confluenceGroups: ALL_CONFLUENCE_GROUP_IDS.map((g) => ({
      id: g,
      enabled: Boolean(cfg.enabledGroups[g]),
      weight: cfg.groupWeights[g],
    })),
    builtInStrategies: builtIn,
    customStrategies: customAnalyzed,
    backtestHistory: backtests.slice(0, 25),
    note: 'Live recorded TradeSignal metrics and Historical Backtest simulations are reported separately.',
  };
}

export function createOrUpdateCustomStrategy(
  input: Omit<CustomStrategyRecord, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'> & { id?: string },
  actor: string
): CustomStrategyRecord {
  const list = listCustomStrategies();
  const now = new Date().toISOString();
  if (input.id) {
    const idx = list.findIndex((s) => s.id === input.id);
    if (idx === -1) throw new Error(`Custom strategy "${input.id}" not found.`);
    recordVersion('CUSTOM_STRATEGY', input.id, list[idx].name, list[idx], actor, 'Before edit');
    const updated: CustomStrategyRecord = {
      ...list[idx],
      ...input,
      id: list[idx].id,
      updatedAt: now,
    };
    list[idx] = updated;
    writeJson(CUSTOM_STRATEGIES_PATH, list);
    addAuditLog(actor, 'PERF_STRATEGY_UPDATE', updated.id, updated.name);
    return updated;
  }

  const created: CustomStrategyRecord = {
    id: `strat-${crypto.randomBytes(5).toString('hex')}`,
    name: input.name.trim(),
    version: input.version || '1.0.0',
    enabled: Boolean(input.enabled),
    description: input.description || '',
    entryRules: input.entryRules || '',
    exitRules: input.exitRules || '',
    confirmations: Array.isArray(input.confirmations) ? input.confirmations : [],
    timeframes: Array.isArray(input.timeframes) && input.timeframes.length > 0 ? input.timeframes : ['15m', '1H', '4H'],
    riskRewardMin: Number(input.riskRewardMin) || 1.5,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
  };
  list.unshift(created);
  writeJson(CUSTOM_STRATEGIES_PATH, list);
  recordVersion('CUSTOM_STRATEGY', created.id, created.name, created, actor, 'Created strategy');
  addAuditLog(actor, 'PERF_STRATEGY_CREATE', created.id, created.name);
  return created;
}

export function deleteCustomStrategySafe(id: string, confirmed: boolean, actor: string) {
  if (!confirmed) throw new Error('Explicit confirmation required before deleting a strategy.');
  const list = listCustomStrategies();
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) throw new Error(`Custom strategy "${id}" not found.`);
  const removed = list[idx];
  const affectedSignals = listSignals().filter((s) => s.strategyId === id).length;
  recordVersion('CUSTOM_STRATEGY', removed.id, removed.name, removed, actor, 'Backup before delete');
  list.splice(idx, 1);
  writeJson(CUSTOM_STRATEGIES_PATH, list);
  addAuditLog(actor, 'PERF_STRATEGY_DELETE', removed.id, `${removed.name} (historical signals preserved: ${affectedSignals})`);
  return { ok: true, deletedId: id, preservedHistoricalSignals: affectedSignals };
}

export async function runStrategyBacktestSafe(rawConfig: BacktestConfig, actor: string) {
  const result = await runBacktestSimulation(rawConfig);
  addAuditLog(actor, 'PERF_BACKTEST_RUN', rawConfig.symbol, `${rawConfig.timeframe} ${rawConfig.strategyId}`);
  return result;
}

// --------------------- MODULE 6: Real Interactive Heatmaps ---------------------

export function computePerformanceHeatmaps(filters?: {
  dateFrom?: string;
  dateTo?: string;
  symbol?: string;
  timeframe?: string;
  strategy?: string;
  model?: string;
  session?: string;
}) {
  let signals = listSignals();
  if (filters?.dateFrom) {
    const fromMs = Date.parse(filters.dateFrom);
    if (Number.isFinite(fromMs)) signals = signals.filter((s) => Date.parse(s.createdAt) >= fromMs);
  }
  if (filters?.dateTo) {
    const toMs = Date.parse(filters.dateTo);
    if (Number.isFinite(toMs)) signals = signals.filter((s) => Date.parse(s.createdAt) <= toMs);
  }
  if (filters?.symbol && filters.symbol !== 'ALL') signals = signals.filter((s) => s.symbol === filters.symbol);
  if (filters?.timeframe && filters.timeframe !== 'ALL') signals = signals.filter((s) => s.timeframe === filters.timeframe);
  if (filters?.strategy && filters.strategy !== 'ALL') {
    signals = signals.filter((s) => (s.strategyName || s.strategyId || 'UNSPECIFIED') === filters.strategy);
  }
  if (filters?.model && filters.model !== 'ALL') {
    signals = signals.filter((s) => (s.providerMeta?.resolvedModel || s.providerMeta?.model || 'UNSPECIFIED') === filters.model);
  }
  if (filters?.session && filters.session !== 'ALL') {
    signals = signals.filter((s) => (s.standardizedDecisionReport?.marketSession || 'UNSPECIFIED') === filters.session);
  }

  const bucketBy = (labelFn: (s: TradeSignal) => string) => {
    const map = new Map<string, TradeSignal[]>();
    for (const s of signals) {
      const k = labelFn(s) || 'UNSPECIFIED';
      const arr = map.get(k) || [];
      arr.push(s);
      map.set(k, arr);
    }
    return Array.from(map.entries())
      .map(([key, arr]) => ({ key, ...computeStatsFromSignals(arr) }))
      .sort((a, b) => b.totalSignals - a.totalSignals);
  };

  return {
    totalSampleSize: signals.length,
    dimensions: {
      byStrategy: bucketBy((s) => s.strategyName || s.strategyId || 'UNSPECIFIED'),
      byModel: bucketBy((s) => s.providerMeta?.resolvedModel || s.providerMeta?.model || 'UNSPECIFIED'),
      bySymbol: bucketBy((s) => s.symbol),
      byTimeframe: bucketBy((s) => s.timeframe),
      bySession: bucketBy((s) => s.standardizedDecisionReport?.marketSession || 'UNSPECIFIED'),
      byDirection: bucketBy((s) => String(s.direction || 'UNSPECIFIED').toUpperCase()),
      byConfluence: bucketBy((s) => {
        const c = s.confidenceScore ?? s.standardizedDecisionReport?.confidenceScore;
        if (typeof c !== 'number') return 'UNKNOWN';
        if (c >= 80) return '80-100%';
        if (c >= 65) return '65-79%';
        if (c >= 50) return '50-64%';
        return '<50%';
      }),
      byRR: bucketBy((s) => {
        const r = Number(s.riskReward);
        if (!Number.isFinite(r) || r <= 0) return 'UNKNOWN';
        if (r >= 3) return '3.0R+';
        if (r >= 2) return '2.0-2.9R';
        if (r >= 1.5) return '1.5-1.9R';
        return '<1.5R';
      }),
      byOutcome: bucketBy((s) => classifyOutcome(s)),
    },
    availableFilters: {
      symbols: Array.from(new Set(listSignals().map((s) => s.symbol))).sort(),
      timeframes: Array.from(new Set(listSignals().map((s) => s.timeframe))).sort(),
      strategies: Array.from(new Set(listSignals().map((s) => s.strategyName || s.strategyId || 'UNSPECIFIED'))).sort(),
      models: Array.from(new Set(listSignals().map((s) => s.providerMeta?.resolvedModel || s.providerMeta?.model || 'UNSPECIFIED'))).sort(),
      sessions: Array.from(new Set(listSignals().map((s) => s.standardizedDecisionReport?.marketSession || 'UNSPECIFIED'))).sort(),
    },
  };
}

// --------------------- MODULE 8 & 10: Proposals, Approval Workflow & Rollback ---------------------

export function createConfigChangeProposal(params: {
  source: 'MANUAL' | 'AI_OPTIMIZER';
  title: string;
  targetType: ChangeProposalRecord['targetType'];
  targetId: string;
  problem: string;
  evidence: string;
  expectedBenefit: string;
  risk: string;
  proposedPatch: Record<string, unknown>;
  actor: string;
}): ChangeProposalRecord {
  const beforeSnapshot =
    params.targetType === 'STRATEGY_CONFIG'
      ? getStrategyEngineConfig()
      : params.targetType === 'INDICATOR'
        ? getUniversalIndicatorRegistry({ limit: 500 }).items.find((i) => i.id === params.targetId) || null
        : listCustomStrategies().find((s) => s.id === params.targetId) || null;

  const list = listChangeProposals();
  const rec: ChangeProposalRecord = {
    id: `prop-${crypto.randomBytes(5).toString('hex')}`,
    source: params.source,
    status: 'PENDING',
    title: params.title.slice(0, 140),
    targetType: params.targetType,
    targetId: params.targetId,
    problem: params.problem,
    evidence: params.evidence,
    expectedBenefit: params.expectedBenefit,
    risk: params.risk,
    beforeSnapshot,
    proposedPatch: params.proposedPatch,
    createdAt: new Date().toISOString(),
    createdBy: params.actor,
  };
  list.unshift(rec);
  writeJson(PROPOSALS_PATH, list.slice(0, 120));
  addAuditLog(params.actor, 'PERF_PROPOSAL_CREATE', rec.id, `${rec.source}: ${rec.title}`);
  return rec;
}

export function decideChangeProposal(params: {
  proposalId: string;
  decision: 'APPROVED' | 'REJECTED';
  note?: string;
  actor: string;
}): ChangeProposalRecord {
  const list = listChangeProposals();
  const prop = list.find((p) => p.id === params.proposalId);
  if (!prop) throw new Error('Change proposal not found.');
  if (prop.status !== 'PENDING') throw new Error(`Proposal already ${prop.status}.`);

  if (params.decision === 'APPROVED') {
    if (prop.targetType === 'STRATEGY_CONFIG') {
      const cur = getStrategyEngineConfig();
      recordVersion('STRATEGY_CONFIG', 'global', 'Strategy Engine Config', cur, params.actor, `Backup before approving ${prop.id}`);
      updateStrategyEngineConfig(prop.proposedPatch as Partial<StrategyEngineConfig>, params.actor);
    } else if (prop.targetType === 'INDICATOR') {
      updateIndicatorParamsSafe(prop.targetId, prop.proposedPatch as Record<string, number | string | boolean>, params.actor);
    }
  }

  prop.status = params.decision;
  prop.decidedAt = new Date().toISOString();
  prop.decidedBy = params.actor;
  prop.decisionNote = params.note || '';
  writeJson(PROPOSALS_PATH, list);
  addAuditLog(params.actor, `PERF_PROPOSAL_${params.decision}`, prop.id, prop.title);
  return prop;
}

export function rollbackConfigVersion(versionId: string, actor: string) {
  const list = readJson<ConfigVersionRecord[]>(VERSIONS_PATH, []);
  const ver = list.find((v) => v.id === versionId);
  if (!ver) throw new Error('Version snapshot not found.');

  if (ver.targetType === 'STRATEGY_CONFIG' && ver.snapshot && typeof ver.snapshot === 'object') {
    recordVersion('STRATEGY_CONFIG', 'global', 'Strategy Engine Config', getStrategyEngineConfig(), actor, `Backup before rollback to ${versionId}`);
    const restored = updateStrategyEngineConfig(ver.snapshot as Partial<StrategyEngineConfig>, actor);
    addAuditLog(actor, 'PERF_ROLLBACK', ver.id, `Restored Strategy Engine Config from ${ver.createdAt}`);
    return { ok: true, restored };
  }
  if (ver.targetType === 'INDICATOR' && ver.snapshot && typeof ver.snapshot === 'object') {
    const snap = ver.snapshot as { enabled?: boolean; defaultParams?: Record<string, number | string | boolean> };
    if (typeof snap.enabled === 'boolean') setUniversalIndicatorEnabled(ver.targetId, snap.enabled);
    if (snap.defaultParams) updateUniversalIndicatorParams(ver.targetId, snap.defaultParams);
    addAuditLog(actor, 'PERF_ROLLBACK', ver.id, `Restored Indicator ${ver.targetId}`);
    return { ok: true, targetId: ver.targetId };
  }
  if (ver.targetType === 'CUSTOM_STRATEGY' && ver.snapshot && typeof ver.snapshot === 'object') {
    const snap = ver.snapshot as CustomStrategyRecord;
    const restored = createOrUpdateCustomStrategy(snap, actor);
    addAuditLog(actor, 'PERF_ROLLBACK', ver.id, `Restored Custom Strategy ${snap.name}`);
    return { ok: true, restored };
  }
  throw new Error(`Unsupported rollback target type: ${ver.targetType}`);
}

// --------------------- MODULE 8B: Real AI Optimization Analysis ---------------------

export async function runAiOptimizationAnalysis(params: {
  providerId?: string;
  modelId?: string;
  focus?: string;
  actor: string;
}) {
  const resolved =
    params.providerId && params.modelId
      ? resolveRegistryTargetForTest(params.providerId, params.modelId)
      : null;
  const target = resolved?.ok
    ? resolved.target
    : resolveModuleAiTarget('ai_diagnostics') || resolveModuleAiTarget('ai_chatbox') || resolveModuleAiTarget('ai_chat');

  if (!target) {
    throw new Error('No configured AI provider is available for optimization analysis. Configure a provider in AI Providers first.');
  }

  const inventory = getFullEngineInventory();
  const entries = getEntryPerformanceAnalysis({ limit: 40 });
  const heatmaps = computePerformanceHeatmaps();
  const modelProfiles = getModelPerformanceProfiles();
  const errors = listAiErrorMonitorEntries({ status: 'OPEN' }).slice(0, 15);
  const stratCfg = getStrategyEngineConfig();

  const digest = {
    focus: params.focus || 'overall trading decision quality, confluence weights, risk rules, and AI reliability',
    strategyConfig: {
      buyThreshold: stratCfg.buyThreshold,
      sellThreshold: stratCfg.sellThreshold,
      minConflictGap: stratCfg.minConflictGap,
      minRiskReward: stratCfg.minRiskReward,
      maxRiskPct: stratCfg.maxRiskPct,
      maxSpreadAtrRatio: stratCfg.maxSpreadAtrRatio,
      requireIctForAllStrategies: stratCfg.requireIctForAllStrategies,
      enabledStrategies: stratCfg.enabledStrategies,
      strategyWeights: stratCfg.strategyWeights,
      groupWeights: stratCfg.groupWeights,
    },
    recordsSummary: entries.summary,
    sampleStrategies: heatmaps.dimensions.byStrategy.slice(0, 8),
    sampleSymbols: heatmaps.dimensions.bySymbol.slice(0, 8),
    aiModels: modelProfiles.profiles.slice(0, 12).map((p) => ({
      provider: p.providerName,
      model: p.modelId,
      health: p.healthState,
      openErrors: p.openErrorCount,
      tradeSample: p.tradeAttribution.sampleSize,
    })),
    openErrors: errors.map((e) => ({ provider: e.providerName, category: e.errorCategory, msg: e.exactProviderMessage.slice(0, 120) })),
    unavailableSources: inventory.unavailableSources,
  };

  const systemPrompt = [
    'You are an honest quantitative systems auditor reviewing AH TRADING.',
    'ONLY use the real data provided. NEVER claim profitability or guaranteed gains when sample size is small or 0.',
    'Return ONLY a JSON object with keys:',
    '{ "summary": string, "recommendations": [{ "title": string, "problem": string, "evidence": string, "affectedComponent": string, "proposedImprovement": string, "expectedBenefit": string, "risk": string, "strategyConfigPatch": object | null }] }',
  ].join('\n');

  const res = await generateProviderText(
    {
      id: target.providerId,
      name: target.name,
      providerType: target.providerType as never,
      protocol: target.protocol as never,
      baseUrl: target.baseUrl,
      modelId: target.modelId,
      apiKey: target.apiKey,
    },
    {
      systemInstruction: systemPrompt,
      prompt: JSON.stringify(digest, null, 2),
      thinkingLevel: 'LOW',
      maxOutputTokens: 2048,
      timeoutMs: 50_000,
    }
  );

  if (!res.text || !res.text.trim()) {
    throw new Error('AI provider returned an empty optimization response.');
  }

  let summary = sanitizeAiSecretText(res.text);
  let recommendations: Array<{
    title: string;
    problem: string;
    evidence: string;
    affectedComponent: string;
    proposedImprovement: string;
    expectedBenefit: string;
    risk: string;
    strategyConfigPatch?: Record<string, unknown> | null;
  }> = [];

  try {
    const match = res.text.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]) as { summary?: string; recommendations?: typeof recommendations };
      if (typeof parsed.summary === 'string') summary = parsed.summary;
      if (Array.isArray(parsed.recommendations)) recommendations = parsed.recommendations.slice(0, 8);
    }
  } catch {
    // plain text summary fallback
  }

  addAuditLog(params.actor, 'PERF_AI_OPTIMIZE', `${target.name}/${target.modelId}`, `${recommendations.length} recommendation(s)`);

  return {
    ok: true,
    providerName: target.name,
    modelId: target.modelId,
    summary,
    recommendations,
    sampleSizeWarning: entries.summary.closedCount < 20
      ? `Small live closed-trade sample (${entries.summary.closedCount}). Treat recommendations as structural hypotheses until validated with more data.`
      : null,
  };
}

// --------------------- MODULE 11: Real Report Export (JSON / CSV) ---------------------

export function buildPerformanceReportExport(format: 'json' | 'csv') {
  const inventory = getFullEngineInventory();
  const entries = getEntryPerformanceAnalysis({ limit: 500 });
  const models = getModelPerformanceProfiles();
  const strategies = getStrategyPerformanceAnalysis();
  const heatmaps = computePerformanceHeatmaps();

  if (format === 'json') {
    return {
      mime: 'application/json; charset=utf-8',
      filename: `ah-performance-report-${Date.now()}.json`,
      content: JSON.stringify({ inventory, entries, models, strategies, heatmaps }, null, 2),
    };
  }

  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const headers = ['TradeCode', 'Symbol', 'Timeframe', 'Direction', 'Entry', 'StopLoss', 'TP1', 'RR', 'Outcome', 'Strategy', 'AIModel', 'Confidence', 'RealizedPnL', 'CreatedAt'];
  const rows = entries.entries.map((e) =>
    [e.tradeCode, e.symbol, e.timeframe, e.direction, e.entry, e.stopLoss, e.tp1, e.riskReward, e.outcome, e.strategy, e.aiModel, e.confidenceScore ?? '', e.realizedPnl ?? '', e.createdAt]
      .map(esc)
      .join(',')
  );
  return {
    mime: 'text/csv; charset=utf-8',
    filename: `ah-performance-entries-${Date.now()}.csv`,
    content: [headers.join(','), ...rows].join('\n'),
  };
}
