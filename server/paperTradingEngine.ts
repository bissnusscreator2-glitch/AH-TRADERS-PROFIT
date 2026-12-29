import crypto from 'node:crypto';
import type {
  Candle,
  DemoBalanceActivityEntry,
  MarketInstrument,
  MarketQuote,
  MarketTick,
  PaperAccountConfig,
  PaperAccountState,
  PaperClosedTrade,
  PaperOrderInput,
  PaperPendingOrder,
  PaperPerformanceStats,
  PaperPosition,
  Timeframe,
  TradeSignal,
} from '../src/types/trading.ts';
import {
  findInstrumentMeta,
  getAllMarketQuotes,
  getMarketCandles,
  getMarketQuote,
  INSTRUMENTS,
  resolveMarketSymbol,
} from './marketData.ts';
import {
  addAuditLog,
  addJournalEntry,
  findJournalBySignalId,
  getPersistedPaperState,
  listJournalEntries,
  savePersistedPaperState,
  updateJournalEntry,
} from './store.ts';
import { pushDiagnosticLog } from './adminCenterStore.ts';
import { recordOrderLifecycleEvent } from './mt5/aiSetupRegistry.ts';
import {
  createDemoJournalFromClosedTrade,
  createDemoJournalFromPartialClose,
} from './demoJournalService.ts';

const DEFAULT_PAPER_CONFIG: PaperAccountConfig = {
  startingBalanceUsd: 10_000,
  mode: 'MANUAL',
  defaultRiskPct: 1,
  defaultLeverage: 30,
  slippagePipsOrBps: 0.5,
  commissionPerLotUsd: 7,
  cryptoFeePct: 0.05,
  partialTpEnabled: false,
  moveSlToBeOnTp1: true,
  autoExecuteMinConfidence: 68,
  maxDailyLossPct: 3,
  maxDrawdownPct: 10,
  maxOpenPositions: 5,
  maxCorrelatedExposure: 2,
  antiMartingale: true,
};

const DEFAULT_MAX_QUOTE_AGE_MS = 120_000;
const closingPositionIds = new Set<string>();

function resolveInstrumentMeta(symbol: string): MarketInstrument | undefined {
  const raw = String(symbol || '').trim().toUpperCase();
  if (!raw) return undefined;
  const canonical = resolveMarketSymbol(raw);
  return (
    findInstrumentMeta(canonical) ||
    findInstrumentMeta(raw) ||
    INSTRUMENTS.find((i) => i.symbol === canonical || i.symbol === raw)
  );
}

function getContractUnitSize(symbol: string, category: string, contractSize?: number): number {
  if (Number.isFinite(contractSize) && (contractSize as number) > 0) {
    return Number(contractSize);
  }
  const s = symbol.toUpperCase();
  if (category === 'FOREX') return 100_000;
  if (s === 'XAUUSD') return 100;
  if (s === 'XAGUSD') return 5_000;
  return 1;
}

function isQuoteFresh(timestamp?: string | null, maxAgeMs = DEFAULT_MAX_QUOTE_AGE_MS): boolean {
  if (!timestamp) return true;
  const ts = Date.parse(timestamp);
  if (!Number.isFinite(ts)) return true;
  return Date.now() - ts <= maxAgeMs;
}

function sanitizeBidAsk(
  markPrice: number,
  bidPrice?: number,
  askPrice?: number
): { bid: number; ask: number; mid: number; valid: boolean } {
  const validMark = Number.isFinite(markPrice) && markPrice > 0 ? markPrice : 0;
  let bid = Number.isFinite(bidPrice) && (bidPrice as number) > 0 ? (bidPrice as number) : validMark;
  let ask = Number.isFinite(askPrice) && (askPrice as number) > 0 ? (askPrice as number) : validMark;
  if (bid <= 0 && ask <= 0) return { bid: 0, ask: 0, mid: 0, valid: false };
  if (bid <= 0) bid = ask;
  if (ask <= 0) ask = bid;
  // Guard against inverted provider quotes (bid > ask)
  if (bid > ask) {
    const mid = (bid + ask) / 2;
    return { bid: mid, ask: mid, mid, valid: true };
  }
  const mid = validMark > 0 ? validMark : (bid + ask) / 2;
  return { bid, ask, mid, valid: true };
}

function getExecutableCloseQuote(
  direction: 'LONG' | 'SHORT',
  markPrice: number,
  bidPrice?: number,
  askPrice?: number
): { execExitPrice: number; bid: number; ask: number; mid: number; valid: boolean } {
  const q = sanitizeBidAsk(markPrice, bidPrice, askPrice);
  if (!q.valid) return { execExitPrice: 0, ...q };
  // Standard OTC FX/CFD semantics: BUY closes at Bid (sell side); SELL closes at Ask (buy side)
  const execExitPrice = direction === 'LONG' ? q.bid : q.ask;
  return { execExitPrice, ...q };
}

function getExecutableEntryQuote(
  direction: 'LONG' | 'SHORT',
  markPrice: number,
  bidPrice?: number,
  askPrice?: number
): { execEntryPrice: number; bid: number; ask: number; mid: number; valid: boolean } {
  const q = sanitizeBidAsk(markPrice, bidPrice, askPrice);
  if (!q.valid) return { execEntryPrice: 0, ...q };
  // BUY opens at Ask; SELL opens at Bid
  const execEntryPrice = direction === 'LONG' ? q.ask : q.bid;
  return { execEntryPrice, ...q };
}

function resolveQuoteToUsdRate(
  symbol: string,
  category: string,
  refPrice: number,
  quotesBySymbol?: Map<string, number>
): number {
  const s = symbol.toUpperCase();
  if (category !== 'FOREX' || s.endsWith('USD')) return 1;
  if (s.startsWith('USD') && refPrice > 0) return 1 / refPrice;

  const quoteCcy = s.slice(3, 6);
  const directUsdQuote = quotesBySymbol?.get(`USD${quoteCcy}`);
  if (directUsdQuote && directUsdQuote > 0) return 1 / directUsdQuote;

  const inverseUsdQuote = quotesBySymbol?.get(`${quoteCcy}USD`);
  if (inverseUsdQuote && inverseUsdQuote > 0) return inverseUsdQuote;

  if (quoteCcy === 'JPY') return 1 / 150;
  if (quoteCcy === 'CHF') return 1 / 0.88;
  if (quoteCcy === 'CAD') return 1 / 1.38;
  if (quoteCcy === 'GBP') return 1.27;
  if (quoteCcy === 'AUD') return 0.65;
  if (quoteCcy === 'NZD') return 0.60;
  return 1;
}

function getBaseToUsdRate(
  symbol: string,
  category: string,
  refPrice: number,
  quotesBySymbol?: Map<string, number>
): number {
  const s = symbol.toUpperCase();
  if (category !== 'FOREX') return refPrice;
  if (s.startsWith('USD')) return 1;
  if (s.endsWith('USD')) return refPrice;
  const baseCcy = s.slice(0, 3);
  const directUsdBase = quotesBySymbol?.get(`${baseCcy}USD`);
  if (directUsdBase && directUsdBase > 0) return directUsdBase;
  const invUsdBase = quotesBySymbol?.get(`USD${baseCcy}`);
  if (invUsdBase && invUsdBase > 0) return 1 / invUsdBase;
  return refPrice;
}

function computeStats(
  openPositions: PaperPosition[],
  closedTrades: PaperClosedTrade[],
  availableBalanceUsd: number,
  peakEquityUsd: number,
  prevMaxDdUsd: number,
  prevMaxDdPct: number
): {
  stats: PaperPerformanceStats;
  equityUsd: number;
  usedMarginUsd: number;
  peakEquityUsd: number;
} {
  const unrealizedPnlUsd = openPositions.reduce((s, p) => s + p.unrealizedPnlUsd + p.realizedPartialPnlUsd, 0);
  const realizedPnlUsd = closedTrades.reduce((s, t) => s + t.netPnlUsd, 0);
  const usedMarginUsd = openPositions.reduce((s, p) => s + p.marginUsedUsd, 0);
  const equityUsd = availableBalanceUsd + usedMarginUsd + unrealizedPnlUsd;

  const nextPeak = Math.max(peakEquityUsd, equityUsd);
  const curDdUsd = Math.max(0, nextPeak - equityUsd);
  const curDdPct = nextPeak > 0 ? (curDdUsd / nextPeak) * 100 : 0;
  const maxDrawdownUsd = Math.max(prevMaxDdUsd, curDdUsd);
  const maxDrawdownPct = Math.max(prevMaxDdPct, curDdPct);

  const winningTrades = closedTrades.filter((t) => t.outcome === 'WIN').length;
  const losingTrades = closedTrades.filter((t) => t.outcome === 'LOSS').length;
  const breakevenTrades = closedTrades.filter((t) => t.outcome === 'BREAKEVEN').length;
  const grossProfit = closedTrades.filter((t) => t.netPnlUsd > 0).reduce((s, t) => s + t.netPnlUsd, 0);
  const grossLoss = Math.abs(closedTrades.filter((t) => t.netPnlUsd < 0).reduce((s, t) => s + t.netPnlUsd, 0));
  const avgRiskReward =
    closedTrades.length > 0
      ? Number((closedTrades.reduce((s, t) => s + t.rMultiple, 0) / closedTrades.length).toFixed(2))
      : 0;

  return {
    equityUsd: Number(equityUsd.toFixed(2)),
    usedMarginUsd: Number(usedMarginUsd.toFixed(2)),
    peakEquityUsd: Number(nextPeak.toFixed(2)),
    stats: {
      totalClosedTrades: closedTrades.length,
      winningTrades,
      losingTrades,
      breakevenTrades,
      winRatePct:
        closedTrades.length > 0 ? Number(((winningTrades / closedTrades.length) * 100).toFixed(2)) : 0,
      realizedPnlUsd: Number(realizedPnlUsd.toFixed(2)),
      unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(2)),
      netPnlUsd: Number((realizedPnlUsd + unrealizedPnlUsd).toFixed(2)),
      profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : null,
      maxDrawdownUsd: Number(maxDrawdownUsd.toFixed(2)),
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      avgRiskReward,
    },
  };
}

function createInitialPaperState(startingBalanceUsd = DEFAULT_PAPER_CONFIG.startingBalanceUsd): PaperAccountState {
  const bal = Math.max(100, Number(startingBalanceUsd) || DEFAULT_PAPER_CONFIG.startingBalanceUsd);
  const now = new Date().toISOString();
  return {
    simulated: true,
    config: { ...DEFAULT_PAPER_CONFIG, startingBalanceUsd: bal },
    availableBalanceUsd: Number(bal.toFixed(2)),
    equityUsd: Number(bal.toFixed(2)),
    usedMarginUsd: 0,
    peakEquityUsd: Number(bal.toFixed(2)),
    openPositions: [],
    pendingOrders: [],
    closedTrades: [],
    balanceActivityLog: [],
    stats: {
      totalClosedTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      breakevenTrades: 0,
      winRatePct: 0,
      realizedPnlUsd: 0,
      unrealizedPnlUsd: 0,
      netPnlUsd: 0,
      profitFactor: null,
      maxDrawdownUsd: 0,
      maxDrawdownPct: 0,
      avgRiskReward: 0,
    },
    lastTickEvaluatedAt: null,
    updatedAt: now,
  };
}

let paperState: PaperAccountState = (() => {
  const loaded = getPersistedPaperState();
  if (loaded) {
    return {
      ...loaded,
      config: {
        ...loaded.config,
        // Enforce approved policy: no automatic 40/35/25 partial booking
        partialTpEnabled: false,
      },
      pendingOrders: Array.isArray(loaded.pendingOrders) ? loaded.pendingOrders : [],
      balanceActivityLog: Array.isArray(loaded.balanceActivityLog) ? loaded.balanceActivityLog : [],
    };
  }
  return createInitialPaperState();
})();
const lastQuotePriceMap = new Map<string, number>();

function persistAndRefreshPaperState(): PaperAccountState {
  const recalculated = computeStats(
    paperState.openPositions,
    paperState.closedTrades,
    paperState.availableBalanceUsd,
    paperState.peakEquityUsd,
    paperState.stats.maxDrawdownUsd,
    paperState.stats.maxDrawdownPct
  );
  paperState = {
    ...paperState,
    ...recalculated,
    pendingOrders: Array.isArray(paperState.pendingOrders) ? paperState.pendingOrders : [],
    balanceActivityLog: Array.isArray(paperState.balanceActivityLog) ? paperState.balanceActivityLog : [],
    updatedAt: new Date().toISOString(),
  };
  savePersistedPaperState(paperState);
  return paperState;
}

export function getPaperAccountState(): PaperAccountState {
  return {
    ...paperState,
    pendingOrders: Array.isArray(paperState.pendingOrders) ? paperState.pendingOrders : [],
    balanceActivityLog: Array.isArray(paperState.balanceActivityLog) ? paperState.balanceActivityLog : [],
  };
}

export function updatePaperConfig(patch: Partial<PaperAccountConfig>): PaperAccountState {
  const next: PaperAccountConfig = {
    ...paperState.config,
    ...(patch.mode === 'MANUAL' || patch.mode === 'AUTO_AI' ? { mode: patch.mode } : {}),
    ...(Number.isFinite(Number(patch.defaultRiskPct))
      ? { defaultRiskPct: Math.max(0.1, Math.min(10, Number(patch.defaultRiskPct))) }
      : {}),
    ...(Number.isFinite(Number(patch.defaultLeverage))
      ? { defaultLeverage: Math.max(1, Math.min(200, Number(patch.defaultLeverage))) }
      : {}),
    ...(Number.isFinite(Number(patch.slippagePipsOrBps))
      ? { slippagePipsOrBps: Math.max(0, Math.min(100, Number(patch.slippagePipsOrBps))) }
      : {}),
    ...(Number.isFinite(Number(patch.commissionPerLotUsd))
      ? { commissionPerLotUsd: Math.max(0, Math.min(50, Number(patch.commissionPerLotUsd))) }
      : {}),
    ...(Number.isFinite(Number(patch.cryptoFeePct))
      ? { cryptoFeePct: Math.max(0, Math.min(1, Number(patch.cryptoFeePct))) }
      : {}),
    ...(typeof patch.partialTpEnabled === 'boolean' ? { partialTpEnabled: false } : {}),
    ...(typeof patch.moveSlToBeOnTp1 === 'boolean' ? { moveSlToBeOnTp1: patch.moveSlToBeOnTp1 } : {}),
    ...(Number.isFinite(Number(patch.autoExecuteMinConfidence))
      ? { autoExecuteMinConfidence: Math.max(40, Math.min(95, Number(patch.autoExecuteMinConfidence))) }
      : {}),
    ...(Number.isFinite(Number(patch.maxDailyLossPct))
      ? { maxDailyLossPct: Math.max(0.5, Math.min(20, Number(patch.maxDailyLossPct))) }
      : {}),
    ...(Number.isFinite(Number(patch.maxDrawdownPct))
      ? { maxDrawdownPct: Math.max(2, Math.min(50, Number(patch.maxDrawdownPct))) }
      : {}),
    ...(Number.isFinite(Number(patch.maxOpenPositions))
      ? { maxOpenPositions: Math.max(1, Math.min(25, Math.round(Number(patch.maxOpenPositions)))) }
      : {}),
    ...(Number.isFinite(Number(patch.maxCorrelatedExposure))
      ? { maxCorrelatedExposure: Math.max(1, Math.min(10, Math.round(Number(patch.maxCorrelatedExposure)))) }
      : {}),
    ...(typeof patch.antiMartingale === 'boolean' ? { antiMartingale: patch.antiMartingale } : {}),
  };
  paperState.config = next;
  addAuditLog('PAPER_TRADING', 'CONFIG_UPDATED', next.mode, `Risk=${next.defaultRiskPct}%, Lev=${next.defaultLeverage}x, MaxDD=${next.maxDrawdownPct ?? 10}%`);
  return persistAndRefreshPaperState();
}

function getCorrelationBucket(symbol: string, category: string): string {
  const s = symbol.toUpperCase();
  if (category === 'CRYPTO') return 'CRYPTO_BETA';
  if (s.startsWith('XAU') || s.startsWith('XAG')) return 'PRECIOUS_METALS';
  if (category === 'INDEX') return 'EQUITY_INDEX';
  if (s.includes('USD')) return 'FX_USD';
  if (s.includes('JPY')) return 'FX_JPY';
  if (s.includes('EUR')) return 'FX_EUR';
  return `OTHER_${category}`;
}

export function evaluateCapitalPreservationGates(
  symbol: string,
  category: string,
  requestedRiskPct: number
): { allowed: boolean; effectiveRiskPct: number; reason?: string } {
  const cfg = paperState.config;
  const maxDailyLossPct = cfg.maxDailyLossPct ?? 3;
  const maxDrawdownPct = cfg.maxDrawdownPct ?? 10;
  const maxOpenPositions = cfg.maxOpenPositions ?? 5;
  const maxCorrelatedExposure = cfg.maxCorrelatedExposure ?? 2;
  const antiMartingale = cfg.antiMartingale !== false;

  if (paperState.openPositions.length >= maxOpenPositions) {
    return {
      allowed: false,
      effectiveRiskPct: requestedRiskPct,
      reason: `Capital Preservation Lock: Max open positions (${maxOpenPositions}) reached.`,
    };
  }

  const targetBucket = getCorrelationBucket(symbol, category);
  const sameBucketCount = paperState.openPositions.filter(
    (p) => getCorrelationBucket(p.symbol, p.category) === targetBucket
  ).length;
  if (sameBucketCount >= maxCorrelatedExposure) {
    return {
      allowed: false,
      effectiveRiskPct: requestedRiskPct,
      reason: `Capital Preservation Lock: Correlated exposure cap (${maxCorrelatedExposure}) reached for ${targetBucket}.`,
    };
  }

  const peakEq = Math.max(paperState.peakEquityUsd, cfg.startingBalanceUsd, 100);
  const currentDdPct = ((peakEq - paperState.equityUsd) / peakEq) * 100;
  if (currentDdPct >= maxDrawdownPct) {
    return {
      allowed: false,
      effectiveRiskPct: requestedRiskPct,
      reason: `Capital Preservation Circuit Breaker: Account drawdown (${currentDdPct.toFixed(2)}%) hit ${maxDrawdownPct}% max threshold.`,
    };
  }

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const todayRealized = paperState.closedTrades
    .filter((t) => t.closedAt.startsWith(todayPrefix))
    .reduce((sum, t) => sum + t.netPnlUsd, 0);
  const todayOpenUnrealized = paperState.openPositions.reduce((sum, p) => sum + p.unrealizedPnlUsd, 0);
  const dayStartEq = Math.max(paperState.equityUsd - todayRealized - todayOpenUnrealized, 100);
  const dailyPnlPct = ((todayRealized + todayOpenUnrealized) / dayStartEq) * 100;
  if (dailyPnlPct <= -maxDailyLossPct) {
    return {
      allowed: false,
      effectiveRiskPct: requestedRiskPct,
      reason: `Capital Preservation Daily Lock: Daily loss (${dailyPnlPct.toFixed(2)}%) reached -${maxDailyLossPct}% limit.`,
    };
  }

  // Anti-martingale: scale risk DOWN during consecutive losing streaks (never scale up after losses)
  let effectiveRiskPct = requestedRiskPct;
  if (antiMartingale && paperState.closedTrades.length > 0) {
    let lossStreak = 0;
    for (const t of paperState.closedTrades) {
      if (t.outcome === 'LOSS') lossStreak++;
      else break;
    }
    if (lossStreak >= 3) {
      effectiveRiskPct = Math.max(0.25, Number((requestedRiskPct * 0.4).toFixed(2)));
    } else if (lossStreak === 2) {
      effectiveRiskPct = Math.max(0.35, Number((requestedRiskPct * 0.6).toFixed(2)));
    }
  }

  return { allowed: true, effectiveRiskPct };
}

export function resetPaperAccount(startingBalanceUsd?: number, note?: string): PaperAccountState {
  const openCount = paperState.openPositions.length;
  const pendingCount = Array.isArray(paperState.pendingOrders) ? paperState.pendingOrders.length : 0;
  if (openCount > 0 || pendingCount > 0) {
    throw new Error(
      `Cannot reset Demo Account while ${openCount} open position(s) and ${pendingCount} pending order(s) exist. Please close all open positions and cancel pending orders first.`
    );
  }
  const previousBalanceUsd = Number(paperState.availableBalanceUsd.toFixed(2));
  const bal = Number.isFinite(Number(startingBalanceUsd))
    ? Math.max(100, Math.min(100_000_000, Number(startingBalanceUsd)))
    : paperState.config.startingBalanceUsd;
  const normalizedBal = Number(bal.toFixed(2));
  const prevClosedTrades = [...paperState.closedTrades];
  const prevActivityLog = Array.isArray(paperState.balanceActivityLog)
    ? [...paperState.balanceActivityLog]
    : [];
  const prevConfig = { ...paperState.config, startingBalanceUsd: normalizedBal, partialTpEnabled: false };

  const resetEntry: DemoBalanceActivityEntry = {
    id: crypto.randomUUID(),
    type: 'RESET',
    amountUsd: Number((normalizedBal - previousBalanceUsd).toFixed(2)),
    previousBalanceUsd,
    newBalanceUsd: normalizedBal,
    note: (note && note.trim()) || `Demo account reset to $${normalizedBal.toLocaleString('en-US')} (trade history & AI journal preserved)`,
    createdAt: new Date().toISOString(),
  };

  paperState = {
    ...paperState,
    config: prevConfig,
    availableBalanceUsd: normalizedBal,
    equityUsd: normalizedBal,
    usedMarginUsd: 0,
    peakEquityUsd: normalizedBal,
    openPositions: [],
    pendingOrders: [],
    closedTrades: prevClosedTrades,
    balanceActivityLog: [resetEntry, ...prevActivityLog].slice(0, 500),
  };
  addAuditLog(
    'PAPER_TRADING',
    'ACCOUNT_RESET',
    `$${normalizedBal}`,
    `Demo balance reset from $${previousBalanceUsd} to $${normalizedBal}. Trade history (${prevClosedTrades.length}) preserved.`
  );
  return persistAndRefreshPaperState();
}

export function adjustDemoBalance(params: {
  action: 'DEPOSIT' | 'WITHDRAWAL';
  amountUsd: number;
  note?: string;
}): { state: PaperAccountState; entry: DemoBalanceActivityEntry } {
  const action = params.action === 'WITHDRAWAL' ? 'WITHDRAWAL' : 'DEPOSIT';
  const amount = Number(params.amountUsd);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Adjustment amount must be a positive USD number.');
  }
  if (amount > 100_000_000) {
    throw new Error('Adjustment amount exceeds maximum simulated limit ($100,000,000).');
  }
  const roundedAmount = Number(amount.toFixed(2));
  const previousBalanceUsd = Number(paperState.availableBalanceUsd.toFixed(2));
  if (action === 'WITHDRAWAL' && roundedAmount > previousBalanceUsd) {
    throw new Error(
      `Insufficient available Demo balance ($${previousBalanceUsd.toFixed(2)}) for $${roundedAmount.toFixed(2)} withdrawal.`
    );
  }
  const newBalanceUsd = Number(
    (action === 'DEPOSIT' ? previousBalanceUsd + roundedAmount : previousBalanceUsd - roundedAmount).toFixed(2)
  );
  paperState.availableBalanceUsd = newBalanceUsd;
  if (action === 'DEPOSIT') {
    paperState.peakEquityUsd = Number(Math.max(paperState.peakEquityUsd + roundedAmount, newBalanceUsd).toFixed(2));
  } else {
    paperState.peakEquityUsd = Number(Math.max(0, paperState.peakEquityUsd - roundedAmount).toFixed(2));
  }

  const entry: DemoBalanceActivityEntry = {
    id: crypto.randomUUID(),
    type: action,
    amountUsd: roundedAmount,
    previousBalanceUsd,
    newBalanceUsd,
    note:
      params.note?.trim() ||
      (action === 'DEPOSIT' ? 'Simulated Demo Deposit (excluded from trading P/L)' : 'Simulated Demo Withdrawal (excluded from trading P/L)'),
    createdAt: new Date().toISOString(),
  };
  const prevLog = Array.isArray(paperState.balanceActivityLog) ? paperState.balanceActivityLog : [];
  paperState.balanceActivityLog = [entry, ...prevLog].slice(0, 500);
  addAuditLog(
    'PAPER_TRADING',
    action === 'DEPOSIT' ? 'DEMO_DEPOSIT' : 'DEMO_WITHDRAWAL',
    `$${roundedAmount}`,
    `Balance $${previousBalanceUsd} -> $${newBalanceUsd} (excluded from trading P/L)`
  );
  const state = persistAndRefreshPaperState();
  return { state, entry };
}

async function refreshQuoteLookupMap(): Promise<Map<string, number>> {
  try {
    const all = await getAllMarketQuotes();
    for (const q of all) {
      if (q.price > 0) lastQuotePriceMap.set(q.symbol.toUpperCase(), q.price);
    }
  } catch {
    // Keep existing cached prices
  }
  return lastQuotePriceMap;
}

function buildSizeAndRisk(params: {
  symbol: string;
  category: string;
  entryPrice: number;
  stopLoss: number;
  pipSize: number;
  equityUsd: number;
  riskPct: number;
  leverage: number;
  explicitOrderSize?: number;
  contractSize?: number;
}): {
  size: number;
  sizeLabel: string;
  riskAmountUsd: number;
  marginUsedUsd: number;
  commissionUsd: number;
} {
  const unitSize = getContractUnitSize(params.symbol, params.category, params.contractSize);
  const qToUsd = resolveQuoteToUsdRate(params.symbol, params.category, params.entryPrice, lastQuotePriceMap);
  const slDist = Math.max(Math.abs(params.entryPrice - params.stopLoss), params.pipSize * 2);

  let size = Number(params.explicitOrderSize || 0);
  if (!Number.isFinite(size) || size <= 0) {
    const targetRiskUsd = params.equityUsd * (params.riskPct / 100);
    size = targetRiskUsd / (slDist * unitSize * qToUsd);
  }

  if (params.category === 'CRYPTO') {
    size = Number(Math.max(0.0001, size).toFixed(4));
  } else {
    size = Number(Math.max(0.01, Math.min(100, size)).toFixed(2));
  }

  const riskAmountUsd = Number((slDist * size * unitSize * qToUsd).toFixed(2));
  const baseUsdPerUnit = getBaseToUsdRate(params.symbol, params.category, params.entryPrice, lastQuotePriceMap);
  const notionalUsd = size * unitSize * baseUsdPerUnit;
  const marginUsedUsd = Number((notionalUsd / Math.max(1, params.leverage)).toFixed(2));

  const commissionUsd =
    params.category === 'CRYPTO'
      ? Number((notionalUsd * (paperState.config.cryptoFeePct / 100) * 2).toFixed(2))
      : Number((size * paperState.config.commissionPerLotUsd).toFixed(2));

  const sizeLabel =
    params.category === 'CRYPTO'
      ? `${size} ${params.symbol.replace(/USD.*$/, '')}`
      : `${size.toFixed(2)} lots`;

  return { size, sizeLabel, riskAmountUsd, marginUsedUsd, commissionUsd };
}

export async function placeManualPaperOrder(
  input: PaperOrderInput
): Promise<{ state: PaperAccountState; position: PaperPosition }> {
  const inst = resolveInstrumentMeta(input.symbol);
  if (!inst) {
    throw new Error(`Unsupported symbol "${String(input.symbol || '').toUpperCase()}" for paper trading.`);
  }
  const symbol = inst.symbol;

  await refreshQuoteLookupMap();
  const quote = await getMarketQuote(symbol);
  if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) {
    throw new Error(`Live/delayed market price unavailable for ${symbol}. Cannot place simulated order.`);
  }
  lastQuotePriceMap.set(symbol, quote.price);

  const slipOffset =
    inst.category === 'CRYPTO'
      ? quote.price * (paperState.config.slippagePipsOrBps / 10_000)
      : paperState.config.slippagePipsOrBps * inst.pipSize;

  const entryQ = getExecutableEntryQuote(input.direction, quote.price, quote.bid, quote.ask);
  if (!entryQ.valid) {
    throw new Error(`Invalid market bid/ask quote for ${symbol}.`);
  }
  const { bid, ask } = entryQ;
  const spreadRaw = Math.max(0, ask - bid);

  const entryPrice = Number(
    (input.direction === 'LONG' ? ask + slipOffset : bid - slipOffset).toFixed(inst.decimals)
  );
  const fallbackSlDist = Math.max(inst.pipSize * 20, entryPrice * 0.008);
  const stopLoss = Number(
    (
      input.stopLoss && Number.isFinite(input.stopLoss) && input.stopLoss > 0
        ? input.stopLoss
        : input.direction === 'LONG'
        ? entryPrice - fallbackSlDist
        : entryPrice + fallbackSlDist
    ).toFixed(inst.decimals)
  );

  if (stopLoss === entryPrice || !Number.isFinite(stopLoss) || stopLoss <= 0) {
    throw new Error('Stop Loss must be a valid positive price distinct from entry.');
  }
  if (input.direction === 'LONG' && stopLoss >= entryPrice) {
    throw new Error('For a LONG paper trade, Stop Loss must be strictly below the entry price.');
  }
  if (input.direction === 'SHORT' && stopLoss <= entryPrice) {
    throw new Error('For a SHORT paper trade, Stop Loss must be strictly above the entry price.');
  }

  const riskDist = Math.abs(entryPrice - stopLoss);
  const explicitTp1 = input.tp1 !== undefined && input.tp1 !== null && Number.isFinite(Number(input.tp1)) && Number(input.tp1) > 0
    ? Number(Number(input.tp1).toFixed(inst.decimals))
    : 0;
  const explicitTp2 = input.tp2 !== undefined && input.tp2 !== null && Number.isFinite(Number(input.tp2)) && Number(input.tp2) > 0
    ? Number(Number(input.tp2).toFixed(inst.decimals))
    : 0;
  const explicitTp3 = input.tp3 !== undefined && input.tp3 !== null && Number.isFinite(Number(input.tp3)) && Number(input.tp3) > 0
    ? Number(Number(input.tp3).toFixed(inst.decimals))
    : 0;

  const isSingleTpOrder =
    input.singleTakeProfit === true ||
    (explicitTp1 > 0 && explicitTp2 === 0 && explicitTp3 === 0);

  let tp1 = 0;
  let tp2 = 0;
  let tp3 = 0;
  if (isSingleTpOrder) {
    tp1 = explicitTp1 > 0
      ? explicitTp1
      : Number((input.direction === 'LONG' ? entryPrice + riskDist * 1.5 : entryPrice - riskDist * 1.5).toFixed(inst.decimals));
    tp2 = 0;
    tp3 = 0;
  } else {
    tp1 = explicitTp1 > 0
      ? explicitTp1
      : Number((input.direction === 'LONG' ? entryPrice + riskDist * 1.2 : entryPrice - riskDist * 1.2).toFixed(inst.decimals));
    tp2 = explicitTp2 > 0
      ? explicitTp2
      : Number((input.direction === 'LONG' ? entryPrice + riskDist * 2.2 : entryPrice - riskDist * 2.2).toFixed(inst.decimals));
    tp3 = explicitTp3 > 0
      ? explicitTp3
      : Number((input.direction === 'LONG' ? entryPrice + riskDist * 3.3 : entryPrice - riskDist * 3.3).toFixed(inst.decimals));
  }

  if (tp1 > 0) {
    if (input.direction === 'LONG' && tp1 <= entryPrice) {
      throw new Error('For a LONG paper trade, Take Profit must be strictly above the entry price.');
    }
    if (input.direction === 'SHORT' && tp1 >= entryPrice) {
      throw new Error('For a SHORT paper trade, Take Profit must be strictly below the entry price.');
    }
  }
  if (tp2 > 0) {
    if (input.direction === 'LONG' && tp2 <= entryPrice) {
      throw new Error('For a LONG paper trade, TP2 must be strictly above the entry price.');
    }
    if (input.direction === 'SHORT' && tp2 >= entryPrice) {
      throw new Error('For a SHORT paper trade, TP2 must be strictly below the entry price.');
    }
  }
  if (tp3 > 0) {
    if (input.direction === 'LONG' && tp3 <= entryPrice) {
      throw new Error('For a LONG paper trade, TP3 must be strictly above the entry price.');
    }
    if (input.direction === 'SHORT' && tp3 >= entryPrice) {
      throw new Error('For a SHORT paper trade, TP3 must be strictly below the entry price.');
    }
  }

  const tpMode: 'SINGLE_TP' | 'MULTI_TP' = tp2 <= 0 && tp3 <= 0 ? 'SINGLE_TP' : 'MULTI_TP';
  const leverage = Math.max(1, Math.min(200, Number(input.leverage) || paperState.config.defaultLeverage));
  const rawRiskPct = Math.max(0.1, Math.min(10, Number(input.riskPct) || paperState.config.defaultRiskPct));

  const gate = evaluateCapitalPreservationGates(symbol, inst.category, rawRiskPct);
  if (!gate.allowed) {
    throw new Error(gate.reason || 'Blocked by Capital Preservation Engine.');
  }
  const riskPct = gate.effectiveRiskPct;

  const sizing = buildSizeAndRisk({
    symbol,
    category: inst.category,
    entryPrice,
    stopLoss,
    pipSize: inst.pipSize,
    equityUsd: paperState.equityUsd,
    riskPct,
    leverage,
    explicitOrderSize: input.orderSize,
    contractSize: inst.contractSize,
  });

  if (sizing.marginUsedUsd > paperState.availableBalanceUsd) {
    throw new Error(
      `Insufficient virtual margin ($${sizing.marginUsedUsd.toFixed(2)} required, $${paperState.availableBalanceUsd.toFixed(2)} available).`
    );
  }

  const nowIso = new Date().toISOString();
  const position: PaperPosition = {
    id: crypto.randomUUID(),
    simulated: true,
    symbol,
    category: inst.category,
    direction: input.direction,
    source: 'MANUAL',
    timeframe: input.timeframe || '1H',
    entryPrice,
    currentPrice: quote.price,
    stopLoss,
    effectiveStopLoss: stopLoss,
    tp1,
    tp2,
    tp3,
    tpMode,
    initialSize: sizing.size,
    remainingSize: sizing.size,
    sizeLabel: sizing.sizeLabel,
    leverage,
    marginUsedUsd: sizing.marginUsedUsd,
    spreadApplied: Number(spreadRaw.toFixed(inst.decimals)),
    slippageApplied: Number(slipOffset.toFixed(inst.decimals)),
    commissionUsd: sizing.commissionUsd,
    unrealizedPnlUsd: 0,
    realizedPartialPnlUsd: 0,
    tp1Hit: false,
    tp2Hit: false,
    breakEvenActive: false,
    riskAmountUsd: sizing.riskAmountUsd,
    entryReason: input.entryReason?.trim() || 'Manual Virtual Paper Order',
    marketSnapshot: {
      bid,
      ask,
      spread: Number(spreadRaw.toFixed(inst.decimals)),
      source: quote.source,
      timestamp: quote.timestamp,
    },
    openedAt: nowIso,
    updatedAt: nowIso,
  };

  paperState.availableBalanceUsd = Number(
    (paperState.availableBalanceUsd - position.marginUsedUsd - position.commissionUsd).toFixed(2)
  );
  paperState.openPositions.unshift(position);
  addAuditLog('PAPER_TRADING', 'OPEN_MANUAL', symbol, `${position.direction} ${position.sizeLabel} @ ${entryPrice} (${tpMode})`);
  recordOrderLifecycleEvent({
    internalOrderId: position.id,
    brokerOrderId: position.id,
    userId: 'DEMO',
    accountType: 'DEMO',
    symbol,
    source: 'MANUAL',
    eventType: 'POSITION_OPENED',
    detail: `Manual ${position.direction === 'LONG' ? 'BUY' : 'SELL'} ${position.sizeLabel} opened @ ${entryPrice} | SL=${stopLoss} TP1=${tp1}${tp2 > 0 ? ` TP2=${tp2}` : ''}${tp3 > 0 ? ` TP3=${tp3}` : ''}`,
  });
  const state = persistAndRefreshPaperState();
  return { state, position };
}

export async function executeSignalAsPaperTrade(
  signal: TradeSignal,
  source: 'AI_AUTO' | 'AI_MANUAL_IMPORT'
): Promise<{ state: PaperAccountState; position?: PaperPosition; skippedReason?: string }> {
  const reject = (reason: string) => {
    const lifecycleSource = source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL';
    recordOrderLifecycleEvent({
      internalOrderId: signal.id,
      userId: 'DEMO',
      accountType: 'DEMO',
      symbol: String(signal.symbol || '').toUpperCase(),
      source: lifecycleSource,
      eventType: 'ORDER_REJECTED',
      detail: reason,
    });
    pushDiagnosticLog('SERVER', 'WARN', `Demo Execution Rejected (${signal.symbol}): ${reason}`, signal.tradeCode);
    return { state: paperState, skippedReason: reason };
  };

  if (signal.direction !== 'LONG' && signal.direction !== 'SHORT') {
    return reject('Signal direction invalid (must be BUY/LONG or SELL/SHORT).');
  }
  if (signal.executionStatus && signal.executionStatus !== 'CONFIRMED') {
    return reject(`Execution blocked: ${signal.tradeCode} status is ${signal.executionStatus} (only CONFIRMED setups can execute on Demo).`);
  }
  if (
    !Number.isFinite(signal.entry) || signal.entry <= 0 ||
    !Number.isFinite(signal.stopLoss) || signal.stopLoss <= 0 ||
    !Number.isFinite(signal.tp1) || signal.tp1 <= 0 ||
    signal.entry === signal.stopLoss ||
    signal.tp1 === signal.entry
  ) {
    return reject(`INVALID PRICE: ${signal.tradeCode} has missing or zero-distance entry/SL/TP levels.`);
  }
  if (
    (signal.direction === 'LONG' && !(signal.stopLoss < signal.entry && signal.tp1 > signal.entry)) ||
    (signal.direction === 'SHORT' && !(signal.stopLoss > signal.entry && signal.tp1 < signal.entry))
  ) {
    return reject(`INVALID PRICE: ${signal.tradeCode} SL/TP directional ordering is invalid for ${signal.direction === 'LONG' ? 'BUY' : 'SELL'}.`);
  }
  if (signal.aiStatus && signal.aiStatus !== 'AI_ANALYSIS_SUCCESSFUL') {
    return reject(`Signal blocked from execution because AI/Market Data status is ${signal.aiStatus}.`);
  }
  if (
    signal.setupClassification &&
    signal.setupClassification !== 'CONFIRMED BUY' &&
    signal.setupClassification !== 'CONFIRMED SELL'
  ) {
    return reject(`Signal ${signal.tradeCode} is classified as ${signal.setupClassification} — only CONFIRMED setups can execute.`);
  }
  if (signal.confirmationStatus !== 'CONFIRMED BUY' && signal.confirmationStatus !== 'CONFIRMED SELL') {
    return reject(`Signal ${signal.tradeCode} is waiting for ${signal.timeframe} closed-candle confirmation before execution.`);
  }

  const inst = resolveInstrumentMeta(signal.symbol);
  if (!inst) {
    return reject(`Unsupported instrument ${signal.symbol}.`);
  }
  if (paperState.openPositions.some((p) => p.signalId === signal.id)) {
    return reject(`Signal ${signal.tradeCode} already has an open paper position.`);
  }
  if (
    source === 'AI_AUTO' &&
    paperState.openPositions.some((p) => p.symbol === inst.symbol && p.direction === signal.direction)
  ) {
    return reject(`Open ${signal.direction} paper position already exists for ${inst.symbol}.`);
  }

  recordOrderLifecycleEvent({
    internalOrderId: signal.id,
    userId: 'DEMO',
    accountType: 'DEMO',
    symbol: inst.symbol,
    source: source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
    eventType: 'EXECUTION_REQUESTED',
    detail: `Requesting Demo ${source} ${signal.direction === 'LONG' ? 'BUY' : 'SELL'} for ${signal.tradeCode}`,
  });

  await refreshQuoteLookupMap();
  const quote = await getMarketQuote(inst.symbol);
  if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) {
    return reject(`Live market price unavailable for ${inst.symbol}.`);
  }
  if (!isQuoteFresh(quote.timestamp)) {
    return reject(`Market quote for ${inst.symbol} is stale (>120s).`);
  }
  lastQuotePriceMap.set(inst.symbol, quote.price);

  const slipOffset =
    inst.category === 'CRYPTO'
      ? quote.price * (paperState.config.slippagePipsOrBps / 10_000)
      : paperState.config.slippagePipsOrBps * inst.pipSize;
  const entryQ = getExecutableEntryQuote(signal.direction, quote.price, quote.bid, quote.ask);
  if (!entryQ.valid) {
    return reject(`Invalid bid/ask quote for ${inst.symbol}.`);
  }
  const { bid, ask } = entryQ;
  const spreadRaw = Math.max(0, ask - bid);

  const entryPrice = Number(
    (signal.direction === 'LONG' ? ask + slipOffset : bid - slipOffset).toFixed(inst.decimals)
  );
  const stopLoss = Number(signal.stopLoss.toFixed(inst.decimals));
  const tp1 = Number(signal.tp1.toFixed(inst.decimals));
  const tp2 = Number.isFinite(signal.tp2) && signal.tp2 > 0 ? Number(signal.tp2.toFixed(inst.decimals)) : 0;
  const tp3 = Number.isFinite(signal.tp3) && signal.tp3 > 0 ? Number(signal.tp3.toFixed(inst.decimals)) : 0;

  if (
    (signal.direction === 'LONG' && stopLoss >= entryPrice) ||
    (signal.direction === 'SHORT' && stopLoss <= entryPrice)
  ) {
    return reject(`Live market fill (${entryPrice}) already moved past signal Stop Loss (${stopLoss}).`);
  }
  if (
    (signal.direction === 'LONG' && tp1 <= entryPrice) ||
    (signal.direction === 'SHORT' && tp1 >= entryPrice)
  ) {
    return reject(`Live market fill (${entryPrice}) already moved past signal TP1 (${tp1}).`);
  }
  const riskDist = Math.abs(entryPrice - stopLoss);
  const rewardDist = Math.abs(tp1 - entryPrice);
  if (riskDist <= 0 || rewardDist <= 0) {
    return reject(`Invalid risk/reward distance at live fill (${entryPrice}).`);
  }

  const cpGate = evaluateCapitalPreservationGates(inst.symbol, inst.category, paperState.config.defaultRiskPct);
  if (!cpGate.allowed) {
    return reject(cpGate.reason || 'Capital preservation gate blocked order.');
  }

  const sizing = buildSizeAndRisk({
    symbol: inst.symbol,
    category: inst.category,
    entryPrice,
    stopLoss,
    pipSize: inst.pipSize,
    equityUsd: paperState.equityUsd,
    riskPct: cpGate.effectiveRiskPct,
    leverage: paperState.config.defaultLeverage,
    contractSize: inst.contractSize,
  });

  if (sizing.marginUsedUsd > paperState.availableBalanceUsd) {
    return reject(`Insufficient virtual margin for AI paper trade ($${sizing.marginUsedUsd.toFixed(2)} needed, $${paperState.availableBalanceUsd.toFixed(2)} available).`);
  }

  const tpMode: 'SINGLE_TP' | 'MULTI_TP' = tp2 <= 0 && tp3 <= 0 ? 'SINGLE_TP' : 'MULTI_TP';
  const nowIso = new Date().toISOString();
  const position: PaperPosition = {
    id: crypto.randomUUID(),
    simulated: true,
    symbol: inst.symbol,
    category: inst.category,
    direction: signal.direction,
    source,
    signalId: signal.id,
    signalTradeCode: signal.tradeCode,
    timeframe: signal.timeframe,
    entryPrice,
    currentPrice: quote.price,
    stopLoss,
    effectiveStopLoss: stopLoss,
    tp1,
    tp2,
    tp3,
    tpMode,
    initialSize: sizing.size,
    remainingSize: sizing.size,
    sizeLabel: sizing.sizeLabel,
    leverage: paperState.config.defaultLeverage,
    marginUsedUsd: sizing.marginUsedUsd,
    spreadApplied: Number(spreadRaw.toFixed(inst.decimals)),
    slippageApplied: Number(slipOffset.toFixed(inst.decimals)),
    commissionUsd: sizing.commissionUsd,
    unrealizedPnlUsd: 0,
    realizedPartialPnlUsd: 0,
    tp1Hit: false,
    tp2Hit: false,
    breakEvenActive: false,
    riskAmountUsd: sizing.riskAmountUsd,
    entryReason: signal.reasonForEntry || signal.analysisSummary || signal.selectedMethodology || 'AH AI Signal',
    signalSnapshot: signal,
    marketSnapshot: {
      bid,
      ask,
      spread: Number(spreadRaw.toFixed(inst.decimals)),
      source: quote.source,
      timestamp: quote.timestamp,
    },
    openedAt: nowIso,
    updatedAt: nowIso,
  };

  paperState.availableBalanceUsd = Number(
    (paperState.availableBalanceUsd - position.marginUsedUsd - position.commissionUsd).toFixed(2)
  );
  paperState.openPositions.unshift(position);
  addAuditLog(
    'PAPER_TRADING',
    source === 'AI_AUTO' ? 'AUTO_AI_OPEN' : 'SIGNAL_IMPORT_OPEN',
    inst.symbol,
    `${signal.tradeCode} ${position.direction} ${position.sizeLabel} @ ${entryPrice} (${tpMode})`
  );
  recordOrderLifecycleEvent({
    internalOrderId: signal.id,
    brokerOrderId: position.id,
    userId: 'DEMO',
    accountType: 'DEMO',
    symbol: inst.symbol,
    source: source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
    eventType: 'ORDER_ACCEPTED',
    detail: `Demo order accepted for ${signal.tradeCode} -> position ${position.id.slice(0, 8)} @ ${entryPrice}`,
  });
  recordOrderLifecycleEvent({
    internalOrderId: position.id,
    brokerOrderId: position.id,
    userId: 'DEMO',
    accountType: 'DEMO',
    symbol: inst.symbol,
    source: source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
    eventType: 'POSITION_OPENED',
    detail: `Opened ${position.direction === 'LONG' ? 'BUY' : 'SELL'} ${position.sizeLabel} @ ${entryPrice} | SL=${stopLoss} TP1=${tp1}${tp2 > 0 ? ` TP2=${tp2}` : ''}${tp3 > 0 ? ` TP3=${tp3}` : ''}`,
  });
  const state = persistAndRefreshPaperState();
  return { state, position };
}

export async function maybeAutoExecutePaperSignal(
  signal: TradeSignal
): Promise<{ executed: boolean; state: PaperAccountState; position?: PaperPosition }> {
  if (paperState.config.mode !== 'AUTO_AI') {
    return { executed: false, state: paperState };
  }
  if (signal.direction !== 'LONG' && signal.direction !== 'SHORT') {
    return { executed: false, state: paperState };
  }
  if (
    signal.aiStatus &&
    signal.aiStatus !== 'AI_ANALYSIS_SUCCESSFUL'
  ) {
    return { executed: false, state: paperState };
  }
  if (
    signal.setupClassification &&
    signal.setupClassification !== 'CONFIRMED BUY' &&
    signal.setupClassification !== 'CONFIRMED SELL'
  ) {
    return { executed: false, state: paperState };
  }
  if (signal.confirmationStatus !== 'CONFIRMED BUY' && signal.confirmationStatus !== 'CONFIRMED SELL') {
    return { executed: false, state: paperState };
  }
  if (signal.standardizedDecisionReport?.tradeValidation !== 'PASSED') {
    return { executed: false, state: paperState };
  }
  if ((signal.confidenceScore ?? 0) < paperState.config.autoExecuteMinConfidence) {
    return { executed: false, state: paperState };
  }
  const res = await executeSignalAsPaperTrade(signal, 'AI_AUTO');
  return { executed: Boolean(res.position), state: res.state, position: res.position };
}

function finalizePositionClose(pos: PaperPosition, exitPrice: number, exitReason: string): PaperClosedTrade {
  // Idempotency guard: if already closed or currently being closed, return existing record without double-crediting
  const existingClosed = paperState.closedTrades.find((t) => t.positionId === pos.id);
  if (existingClosed) {
    return existingClosed;
  }
  const livePos = paperState.openPositions.find((p) => p.id === pos.id);
  if (!livePos || closingPositionIds.has(pos.id)) {
    const fallbackClosed = paperState.closedTrades.find((t) => t.positionId === pos.id);
    if (fallbackClosed) return fallbackClosed;
    throw new Error(`Position ${pos.id} is already closing or closed.`);
  }

  closingPositionIds.add(pos.id);
  try {
    const lifecycleSource: 'AI_AUTO' | 'MANUAL' =
      livePos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL';
    const inst = resolveInstrumentMeta(livePos.symbol);
    const decimals = inst?.decimals ?? 4;
    const unitSize = getContractUnitSize(livePos.symbol, livePos.category, inst?.contractSize);
    const safeExitPrice = Number.isFinite(exitPrice) && exitPrice > 0 ? exitPrice : livePos.currentPrice;
    const qToUsd = resolveQuoteToUsdRate(livePos.symbol, livePos.category, safeExitPrice, lastQuotePriceMap);

    recordOrderLifecycleEvent({
      internalOrderId: livePos.id,
      brokerOrderId: livePos.id,
      userId: 'DEMO',
      accountType: 'DEMO',
      symbol: livePos.symbol,
      source: lifecycleSource,
      eventType: 'CLOSE_REQUESTED',
      detail: `${exitReason} requested @ executable ${Number(safeExitPrice.toFixed(decimals))}`,
    });

    const remGross =
      (livePos.direction === 'LONG'
        ? (safeExitPrice - livePos.entryPrice) * livePos.remainingSize * unitSize
        : (livePos.entryPrice - safeExitPrice) * livePos.remainingSize * unitSize) * qToUsd;
    const totalGross = livePos.realizedPartialPnlUsd + remGross;
    const netPnlUsd = totalGross - livePos.commissionUsd;
    const rMultiple = livePos.riskAmountUsd > 0 ? Number((netPnlUsd / livePos.riskAmountUsd).toFixed(2)) : 0;
    const outcome: PaperClosedTrade['outcome'] =
      netPnlUsd > Math.max(0.5, livePos.riskAmountUsd * 0.05)
        ? 'WIN'
        : netPnlUsd < -Math.max(0.5, livePos.riskAmountUsd * 0.05)
        ? 'LOSS'
        : 'BREAKEVEN';

    const closedTrade: PaperClosedTrade = {
      id: crypto.randomUUID(),
      positionId: livePos.id,
      simulated: true,
      symbol: livePos.symbol,
      category: livePos.category,
      direction: livePos.direction,
      source: livePos.source,
      signalId: livePos.signalId,
      signalTradeCode: livePos.signalTradeCode,
      timeframe: livePos.timeframe,
      entryPrice: livePos.entryPrice,
      exitPrice: Number(safeExitPrice.toFixed(decimals)),
      stopLoss: livePos.stopLoss,
      tp1: livePos.tp1,
      tp2: livePos.tp2,
      tp3: livePos.tp3,
      size: livePos.initialSize,
      sizeLabel: livePos.sizeLabel,
      leverage: livePos.leverage,
      riskAmountUsd: livePos.riskAmountUsd,
      commissionUsd: livePos.commissionUsd,
      grossPnlUsd: Number(totalGross.toFixed(2)),
      netPnlUsd: Number(netPnlUsd.toFixed(2)),
      rMultiple,
      outcome,
      tp1Hit: livePos.tp1Hit,
      tp2Hit: livePos.tp2Hit,
      tp3Hit: /tp3/i.test(exitReason),
      entryReason: livePos.entryReason,
      exitReason,
      signalSnapshot: livePos.signalSnapshot,
      marketSnapshot: livePos.marketSnapshot,
      openedAt: livePos.openedAt,
      closedAt: new Date().toISOString(),
    };

    // Atomic state transition: remove from openPositions, append to closedTrades, credit margin + realized gross once
    const frozenClosedTrade = Object.freeze(closedTrade) as PaperClosedTrade;
    paperState.availableBalanceUsd = Number(
      (paperState.availableBalanceUsd + livePos.marginUsedUsd + remGross).toFixed(2)
    );
    paperState.openPositions = paperState.openPositions.filter((p) => p.id !== livePos.id);
    paperState.closedTrades.unshift(frozenClosedTrade);
    if (paperState.closedTrades.length > 300) paperState.closedTrades.pop();

    addAuditLog(
      'PAPER_TRADING',
      'POSITION_CLOSED',
      livePos.symbol,
      `${exitReason} @ ${closedTrade.exitPrice} | Net ${closedTrade.netPnlUsd >= 0 ? '+' : ''}$${closedTrade.netPnlUsd}`
    );

    try {
      const isSlHit = /stop loss|sl hit|trailing sl|break-even/i.test(exitReason);
      const isTpHit = /tp3|tp2|tp1|target hit/i.test(exitReason);
      const statusLabel = isSlHit
        ? 'SL HIT / CLOSED'
        : /tp3/i.test(exitReason)
        ? 'TP3 HIT / CLOSED'
        : isTpHit
        ? 'TP HIT / CLOSED'
        : 'CLOSED';

      recordOrderLifecycleEvent({
        internalOrderId: livePos.id,
        brokerOrderId: closedTrade.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: livePos.symbol,
        source: lifecycleSource,
        eventType: 'CLOSE_CONFIRMED',
        detail: `Fill confirmed @ ${closedTrade.exitPrice} | Gross ${closedTrade.grossPnlUsd >= 0 ? '+' : ''}$${closedTrade.grossPnlUsd.toFixed(2)}`,
      });
      recordOrderLifecycleEvent({
        internalOrderId: livePos.id,
        brokerOrderId: closedTrade.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: livePos.symbol,
        source: lifecycleSource,
        eventType: 'POSITION_CLOSED',
        detail: `${statusLabel}: ${exitReason} @ ${closedTrade.exitPrice} | Realized P/L ${closedTrade.netPnlUsd >= 0 ? '+' : ''}$${closedTrade.netPnlUsd.toFixed(2)}`,
      });

      // Dedicated automatic Demo AI Trade Journal (deterministic 1-to-1 idempotent key per closed position)
      const journalRes = createDemoJournalFromClosedTrade(frozenClosedTrade, livePos.id, {
        tradeIdOverride: `DEMO-${livePos.id}`,
      });
      if (journalRes.created) {
        recordOrderLifecycleEvent({
          internalOrderId: livePos.id,
          brokerOrderId: journalRes.entry.tradeId,
          userId: 'DEMO',
          accountType: 'DEMO',
          symbol: livePos.symbol,
          source: lifecycleSource,
          eventType: 'JOURNAL_SAVED',
          detail: `Auto Demo AI Journal saved (${journalRes.entry.tradeId})`,
        });
      }

      const existingBySignal = livePos.signalId ? findJournalBySignalId(livePos.signalId) : undefined;
      const existingByTradeCode = !existingBySignal
        ? listJournalEntries().find((j) => j.sourceTradeCode && j.sourceTradeCode === (livePos.signalTradeCode || livePos.id))
        : undefined;
      const existingJournal = existingBySignal || existingByTradeCode;
      const outcomeText = `${statusLabel} (${exitReason}) @ ${closedTrade.exitPrice} | Net P/L: ${closedTrade.netPnlUsd >= 0 ? '+' : ''}$${closedTrade.netPnlUsd.toFixed(2)}`;
      if (existingJournal) {
        const preservedNotes = existingJournal.notes?.includes('[OUTCOME:')
          ? existingJournal.notes
          : `${existingJournal.notes || ''}\n[OUTCOME: ${outcomeText}]`.trim();
        updateJournalEntry(existingJournal.id, {
          exitPrice: closedTrade.exitPrice,
          pnl: closedTrade.netPnlUsd,
          rMultiple: closedTrade.rMultiple,
          outcome: closedTrade.outcome,
          partialTp1Hit: closedTrade.tp1Hit,
          partialTp2Hit: closedTrade.tp2Hit,
          notes: preservedNotes,
        });
      } else {
        addJournalEntry({
          symbol: closedTrade.symbol,
          direction: closedTrade.direction,
          entryPrice: closedTrade.entryPrice,
          exitPrice: closedTrade.exitPrice,
          lotSize: closedTrade.size,
          pnl: closedTrade.netPnlUsd,
          rMultiple: closedTrade.rMultiple,
          outcome: closedTrade.outcome,
          timeframe: closedTrade.timeframe,
          setupTag: closedTrade.source === 'AI_AUTO' ? 'DEMO_AI_AUTO' : 'DEMO_MANUAL',
          notes: `[SOURCE: ${closedTrade.source === 'AI_AUTO' ? 'AI AUTO TRADE' : 'MANUAL TRADE'} | DEMO] ${closedTrade.entryReason || 'Demo execution'}\n[OUTCOME: ${outcomeText}]`,
          signalId: closedTrade.signalId,
          sourceTradeCode: closedTrade.signalTradeCode || livePos.id,
          partialTp1Hit: closedTrade.tp1Hit,
          partialTp2Hit: closedTrade.tp2Hit,
          tradeDate: closedTrade.closedAt.slice(0, 10),
        });
      }
    } catch {
      // Non-fatal: closing position must never fail due to secondary logging
    }
    return frozenClosedTrade;
  } finally {
    closingPositionIds.delete(pos.id);
  }
}

export async function closePaperPosition(
  positionId: string
): Promise<{ state: PaperAccountState; closedTrade: PaperClosedTrade }> {
  const initialPos = paperState.openPositions.find((p) => p.id === positionId);
  if (!initialPos) {
    throw new Error('Open paper position not found.');
  }
  await refreshQuoteLookupMap();
  const quote = await getMarketQuote(initialPos.symbol).catch(() => null);

  // Re-fetch after async quote await to prevent double-close race conditions with live WS ticks
  const pos = paperState.openPositions.find((p) => p.id === positionId);
  if (!pos) {
    const alreadyClosed = paperState.closedTrades.find((t) => t.positionId === positionId);
    if (alreadyClosed) {
      return { state: paperState, closedTrade: alreadyClosed };
    }
    throw new Error('Open paper position not found (already closed).');
  }
  const closeQ = quote && quote.price > 0
    ? getExecutableCloseQuote(pos.direction, quote.price, quote.bid, quote.ask)
    : { execExitPrice: pos.currentPrice, valid: pos.currentPrice > 0 };
  const exitPrice = closeQ.valid ? closeQ.execExitPrice : pos.currentPrice;

  const closedTrade = finalizePositionClose(pos, exitPrice, 'Manual Market Close');
  const state = persistAndRefreshPaperState();
  return { state, closedTrade };
}

export async function partialClosePaperPosition(
  positionId: string,
  requestedVolume: number
): Promise<{
  state: PaperAccountState;
  closedVolume: number;
  remainingVolume: number;
  realizedGrossUsd: number;
  closedFull: boolean;
  closedTrade?: PaperClosedTrade;
}> {
  const initialPos = paperState.openPositions.find((p) => p.id === positionId);
  if (!initialPos) {
    throw new Error('Open paper position not found.');
  }
  const inst = resolveInstrumentMeta(initialPos.symbol);
  const decimals = inst?.decimals ?? 4;
  const isCrypto = initialPos.category === 'CRYPTO';
  const minLot = isCrypto ? 0.0001 : 0.01;
  const lotDecimals = isCrypto ? 4 : 2;

  const cleanVol = Number(Number(requestedVolume).toFixed(lotDecimals));
  if (!Number.isFinite(cleanVol) || cleanVol < minLot) {
    throw new Error(`Partial close volume must be at least ${minLot}.`);
  }
  if (cleanVol > initialPos.remainingSize + 1e-9) {
    throw new Error(`Partial close volume (${cleanVol}) exceeds open volume (${initialPos.remainingSize}).`);
  }

  await refreshQuoteLookupMap();
  const quote = await getMarketQuote(initialPos.symbol).catch(() => null);

  // Re-fetch after async quote await to prevent race conditions with concurrent close/tick
  const pos = paperState.openPositions.find((p) => p.id === positionId);
  if (!pos) {
    throw new Error('Open paper position was already closed while processing partial close.');
  }
  if (cleanVol > pos.remainingSize + 1e-9) {
    throw new Error(`Partial close volume (${cleanVol}) exceeds remaining open volume (${pos.remainingSize}).`);
  }

  const closeQ = quote && quote.price > 0
    ? getExecutableCloseQuote(pos.direction, quote.price, quote.bid, quote.ask)
    : { execExitPrice: pos.currentPrice, valid: pos.currentPrice > 0 };
  const exitPrice = closeQ.valid ? closeQ.execExitPrice : pos.currentPrice;

  if (Math.abs(cleanVol - pos.remainingSize) <= minLot * 0.25) {
    const closingVol = pos.remainingSize;
    const closedTrade = finalizePositionClose(pos, exitPrice, 'Full Close (Partial Close 100%)');
    const state = persistAndRefreshPaperState();
    return {
      state,
      closedVolume: closingVol,
      remainingVolume: 0,
      realizedGrossUsd: closedTrade.grossPnlUsd,
      closedFull: true,
      closedTrade,
    };
  }

  const unitSize = getContractUnitSize(pos.symbol, pos.category, inst?.contractSize);
  const qToUsd = resolveQuoteToUsdRate(pos.symbol, pos.category, exitPrice, lastQuotePriceMap);
  const partGross =
    (pos.direction === 'LONG'
      ? (exitPrice - pos.entryPrice) * cleanVol * unitSize
      : (pos.entryPrice - exitPrice) * cleanVol * unitSize) * qToUsd;
  const fraction = cleanVol / Math.max(pos.remainingSize, minLot);
  const releasedMargin = Number((pos.marginUsedUsd * fraction).toFixed(2));

  pos.marginUsedUsd = Number(Math.max(0, pos.marginUsedUsd - releasedMargin).toFixed(2));
  pos.realizedPartialPnlUsd = Number((pos.realizedPartialPnlUsd + partGross).toFixed(2));
  pos.remainingSize = Number(Math.max(0, pos.remainingSize - cleanVol).toFixed(lotDecimals));
  pos.sizeLabel = isCrypto
    ? `${pos.remainingSize} ${pos.symbol.replace(/USD.*$/, '')}`
    : `${pos.remainingSize.toFixed(2)} lots`;
  pos.currentPrice = Number(exitPrice.toFixed(decimals));
  pos.lastManagementNote = `Partial close: ${cleanVol} closed @ ${pos.currentPrice} (${partGross >= 0 ? '+' : ''}$${partGross.toFixed(2)})`;
  pos.lastManagementAt = new Date().toISOString();
  pos.updatedAt = pos.lastManagementAt;

  paperState.availableBalanceUsd = Number(
    (paperState.availableBalanceUsd + releasedMargin + partGross).toFixed(2)
  );
  addAuditLog(
    'PAPER_TRADING',
    'PARTIAL_CLOSE',
    pos.symbol,
    `Closed ${cleanVol} / Rem ${pos.remainingSize} @ ${pos.currentPrice} (${partGross >= 0 ? '+' : ''}$${partGross.toFixed(2)})`
  );
  recordOrderLifecycleEvent({
    internalOrderId: pos.id,
    brokerOrderId: pos.id,
    userId: 'DEMO',
    accountType: 'DEMO',
    symbol: pos.symbol,
    source: pos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
    eventType: 'PARTIAL_CLOSED',
    detail: `Partial close ${cleanVol} @ ${pos.currentPrice} | Remaining ${pos.remainingSize} | Gross ${partGross >= 0 ? '+' : ''}$${partGross.toFixed(2)}`,
  });
  try {
    createDemoJournalFromPartialClose({
      position: pos,
      closedVolume: cleanVol,
      remainingVolumeAfterClose: pos.remainingSize,
      exitPrice: Number(exitPrice.toFixed(decimals)),
      grossPnlUsd: partGross,
      exitTimestamp: pos.lastManagementAt,
    });
  } catch {
    // Non-fatal: partial close execution must never fail due to secondary journal write
  }
  const state = persistAndRefreshPaperState();
  return {
    state,
    closedVolume: cleanVol,
    remainingVolume: pos.remainingSize,
    realizedGrossUsd: Number(partGross.toFixed(2)),
    closedFull: false,
  };
}

export async function placePaperPendingOrder(input: {
  symbol: string;
  orderKind: 'BUY_LIMIT' | 'SELL_LIMIT' | 'BUY_STOP' | 'SELL_STOP';
  entryPrice: number;
  volume: number;
  stopLoss?: number | null;
  tp1?: number | null;
  leverage?: number;
  expiresAt?: string | null;
  entryReason?: string;
}): Promise<{ state: PaperAccountState; order: PaperPendingOrder }> {
  const inst = resolveInstrumentMeta(input.symbol);
  if (!inst) {
    throw new Error(`Unsupported trading instrument: ${String(input.symbol || '').trim().toUpperCase()}`);
  }
  const symbol = inst.symbol;
  await refreshQuoteLookupMap();
  const quote = await getMarketQuote(symbol);
  if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) {
    throw new Error(`Live market price unavailable for ${symbol}.`);
  }
  const q = sanitizeBidAsk(quote.price, quote.bid, quote.ask);
  const bid = q.bid;
  const ask = q.ask;
  const entry = Number(Number(input.entryPrice).toFixed(inst.decimals));
  if (!Number.isFinite(entry) || entry <= 0) {
    throw new Error('Pending order price must be greater than zero.');
  }

  if (input.orderKind === 'BUY_LIMIT' && entry >= ask) {
    throw new Error(`BUY LIMIT price (${entry}) must be strictly below current Ask (${ask}).`);
  }
  if (input.orderKind === 'SELL_LIMIT' && entry <= bid) {
    throw new Error(`SELL LIMIT price (${entry}) must be strictly above current Bid (${bid}).`);
  }
  if (input.orderKind === 'BUY_STOP' && entry <= ask) {
    throw new Error(`BUY STOP price (${entry}) must be strictly above current Ask (${ask}).`);
  }
  if (input.orderKind === 'SELL_STOP' && entry >= bid) {
    throw new Error(`SELL STOP price (${entry}) must be strictly below current Bid (${bid}).`);
  }

  const direction: 'LONG' | 'SHORT' =
    input.orderKind === 'BUY_LIMIT' || input.orderKind === 'BUY_STOP' ? 'LONG' : 'SHORT';

  const sl =
    input.stopLoss && Number.isFinite(input.stopLoss) && input.stopLoss > 0
      ? Number(input.stopLoss.toFixed(inst.decimals))
      : null;
  const tp1 =
    input.tp1 && Number.isFinite(input.tp1) && input.tp1 > 0
      ? Number(input.tp1.toFixed(inst.decimals))
      : null;

  if (sl !== null) {
    if (direction === 'LONG' && sl >= entry) {
      throw new Error('BUY Stop Loss must be strictly below pending entry price.');
    }
    if (direction === 'SHORT' && sl <= entry) {
      throw new Error('SELL Stop Loss must be strictly above pending entry price.');
    }
  }
  if (tp1 !== null) {
    if (direction === 'LONG' && tp1 <= entry) {
      throw new Error('BUY Take Profit must be strictly above pending entry price.');
    }
    if (direction === 'SHORT' && tp1 >= entry) {
      throw new Error('SELL Take Profit must be strictly below pending entry price.');
    }
  }

  const volume = Number(input.volume);
  if (!Number.isFinite(volume) || volume <= 0) {
    throw new Error('Order lot size / volume must be positive.');
  }

  const order: PaperPendingOrder = {
    id: crypto.randomUUID(),
    simulated: true,
    symbol,
    category: inst.category,
    orderKind: input.orderKind,
    direction,
    volume,
    entryPrice: entry,
    currentPrice: quote.price,
    stopLoss: sl,
    tp1,
    tp2: null,
    tp3: null,
    leverage: Math.max(1, Math.min(200, Number(input.leverage) || paperState.config.defaultLeverage)),
    source: 'MANUAL',
    expiresAt: input.expiresAt || null,
    entryReason: input.entryReason?.trim() || `Manual ${input.orderKind.replace('_', ' ')}`,
    createdAt: new Date().toISOString(),
  };

  paperState.pendingOrders = [order, ...(paperState.pendingOrders || [])];
  addAuditLog('PAPER_TRADING', 'PENDING_PLACED', symbol, `${order.orderKind} ${volume} @ ${entry}`);
  const state = persistAndRefreshPaperState();
  return { state, order };
}

export function cancelPaperPendingOrder(orderId: string): PaperAccountState {
  const list = paperState.pendingOrders || [];
  const target = list.find((o) => o.id === orderId);
  if (!target) {
    throw new Error('Pending demo order not found.');
  }
  paperState.pendingOrders = list.filter((o) => o.id !== orderId);
  addAuditLog('PAPER_TRADING', 'PENDING_CANCELLED', target.symbol, `${target.orderKind} @ ${target.entryPrice}`);
  return persistAndRefreshPaperState();
}

export async function modifyPaperPendingOrder(
  orderId: string,
  patch: {
    entryPrice?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
  }
): Promise<PaperAccountState> {
  const list = paperState.pendingOrders || [];
  const target = list.find((o) => o.id === orderId);
  if (!target) {
    throw new Error('Pending demo order not found.');
  }

  const inst = resolveInstrumentMeta(target.symbol);
  const decimals = inst?.decimals ?? 4;
  await refreshQuoteLookupMap();
  const quote = await getMarketQuote(target.symbol).catch(() => null);
  const fallbackPrice = target.currentPrice > 0 ? target.currentPrice : target.entryPrice;
  const q = sanitizeBidAsk(
    quote?.price && quote.price > 0 ? quote.price : fallbackPrice,
    quote?.bid,
    quote?.ask
  );

  const nextEntry =
    patch.entryPrice !== undefined && Number.isFinite(Number(patch.entryPrice)) && Number(patch.entryPrice) > 0
      ? Number(Number(patch.entryPrice).toFixed(decimals))
      : target.entryPrice;

  if (patch.entryPrice !== undefined) {
    if (target.orderKind === 'BUY_LIMIT' && nextEntry >= q.ask) {
      throw new Error(`BUY LIMIT price (${nextEntry}) must be strictly below current Ask (${q.ask}).`);
    }
    if (target.orderKind === 'SELL_LIMIT' && nextEntry <= q.bid) {
      throw new Error(`SELL LIMIT price (${nextEntry}) must be strictly above current Bid (${q.bid}).`);
    }
    if (target.orderKind === 'BUY_STOP' && nextEntry <= q.ask) {
      throw new Error(`BUY STOP price (${nextEntry}) must be strictly above current Ask (${q.ask}).`);
    }
    if (target.orderKind === 'SELL_STOP' && nextEntry >= q.bid) {
      throw new Error(`SELL STOP price (${nextEntry}) must be strictly below current Bid (${q.bid}).`);
    }
  }

  let nextSl = target.stopLoss;
  if (patch.stopLoss === null || patch.stopLoss === 0) {
    nextSl = null;
  } else if (patch.stopLoss !== undefined && Number.isFinite(Number(patch.stopLoss)) && Number(patch.stopLoss) > 0) {
    nextSl = Number(Number(patch.stopLoss).toFixed(decimals));
  }

  let nextTp = target.tp1;
  if (patch.takeProfit === null || patch.takeProfit === 0) {
    nextTp = null;
  } else if (patch.takeProfit !== undefined && Number.isFinite(Number(patch.takeProfit)) && Number(patch.takeProfit) > 0) {
    nextTp = Number(Number(patch.takeProfit).toFixed(decimals));
  }

  if (nextSl !== null) {
    if (target.direction === 'LONG' && nextSl >= nextEntry) {
      throw new Error(`Invalid Stop Loss (${nextSl}): Must stay below BUY pending entry (${nextEntry}).`);
    }
    if (target.direction === 'SHORT' && nextSl <= nextEntry) {
      throw new Error(`Invalid Stop Loss (${nextSl}): Must stay above SELL pending entry (${nextEntry}).`);
    }
  }

  if (nextTp !== null) {
    if (target.direction === 'LONG' && nextTp <= nextEntry) {
      throw new Error(`Invalid Take Profit (${nextTp}): Must stay above BUY pending entry (${nextEntry}).`);
    }
    if (target.direction === 'SHORT' && nextTp >= nextEntry) {
      throw new Error(`Invalid Take Profit (${nextTp}): Must stay below SELL pending entry (${nextEntry}).`);
    }
  }

  target.entryPrice = nextEntry;
  target.currentPrice = quote?.price && quote.price > 0 ? quote.price : target.currentPrice;
  target.stopLoss = nextSl;
  target.tp1 = nextTp;

  addAuditLog(
    'PAPER_TRADING',
    'PENDING_MODIFIED',
    target.symbol,
    `${target.orderKind} Entry=${nextEntry} SL=${nextSl ?? 'NONE'} TP=${nextTp ?? 'NONE'}`
  );
  return persistAndRefreshPaperState();
}

export function modifyPaperPosition(
  positionId: string,
  patch: { stopLoss?: number | null; tp1?: number | null; tp2?: number | null; tp3?: number | null },
  options?: { internalAiUpdate?: boolean }
): PaperAccountState {
  const pos = paperState.openPositions.find((p) => p.id === positionId);
  if (!pos) {
    throw new Error('Open paper position not found.');
  }
  const inst = resolveInstrumentMeta(pos.symbol);
  const decimals = inst?.decimals ?? 4;
  const refPrice = pos.currentPrice > 0 ? pos.currentPrice : pos.entryPrice;

  if (patch.stopLoss === null || patch.stopLoss === 0) {
    pos.stopLoss = 0;
    pos.effectiveStopLoss = 0;
  } else if (patch.stopLoss !== undefined && Number.isFinite(Number(patch.stopLoss)) && Number(patch.stopLoss) > 0) {
    const nextSl = Number(Number(patch.stopLoss).toFixed(decimals));
    if (!options?.internalAiUpdate) {
      if (pos.direction === 'LONG' && nextSl >= refPrice) {
        throw new Error(`Invalid Stop Loss (${nextSl}): Must be strictly below current BUY price (${refPrice.toFixed(decimals)}).`);
      }
      if (pos.direction === 'SHORT' && nextSl <= refPrice) {
        throw new Error(`Invalid Stop Loss (${nextSl}): Must be strictly above current SELL price (${refPrice.toFixed(decimals)}).`);
      }
    }
    pos.stopLoss = nextSl;
    pos.effectiveStopLoss = nextSl;
  }

  const explicitTp2Provided = patch.tp2 !== undefined;
  const explicitTp3Provided = patch.tp3 !== undefined;

  if (patch.tp1 === null || patch.tp1 === 0) {
    pos.tp1 = 0;
    pos.tp2 = 0;
    pos.tp3 = 0;
    pos.tpMode = 'SINGLE_TP';
  } else if (patch.tp1 !== undefined && Number.isFinite(Number(patch.tp1)) && Number(patch.tp1) > 0) {
    const nextTp1 = Number(Number(patch.tp1).toFixed(decimals));
    if (!options?.internalAiUpdate) {
      if (pos.direction === 'LONG' && nextTp1 <= refPrice) {
        throw new Error(`Invalid Take Profit (${nextTp1}): Must be strictly above current BUY price (${refPrice.toFixed(decimals)}).`);
      }
      if (pos.direction === 'SHORT' && nextTp1 >= refPrice) {
        throw new Error(`Invalid Take Profit (${nextTp1}): Must be strictly below current SELL price (${refPrice.toFixed(decimals)}).`);
      }
    }
    pos.tp1 = nextTp1;
    // When user edits single TP line without specifying TP2/TP3, clear stale hidden targets so TP closes cleanly at nextTp1
    if (!explicitTp2Provided && !explicitTp3Provided) {
      pos.tp2 = 0;
      pos.tp3 = 0;
      pos.tpMode = 'SINGLE_TP';
    }
  }
  if (explicitTp2Provided) {
    if (patch.tp2 === null || patch.tp2 === 0) {
      pos.tp2 = 0;
    } else if (Number.isFinite(Number(patch.tp2)) && Number(patch.tp2) > 0) {
      pos.tp2 = Number(Number(patch.tp2).toFixed(decimals));
    }
  }
  if (explicitTp3Provided) {
    if (patch.tp3 === null || patch.tp3 === 0) {
      pos.tp3 = 0;
    } else if (Number.isFinite(Number(patch.tp3)) && Number(patch.tp3) > 0) {
      pos.tp3 = Number(Number(patch.tp3).toFixed(decimals));
    }
  }
  if (pos.tp2 <= 0 && pos.tp3 <= 0) {
    pos.tpMode = 'SINGLE_TP';
  } else {
    pos.tpMode = 'MULTI_TP';
  }

  const nowIso = new Date().toISOString();
  if (!options?.internalAiUpdate) {
    pos.manualOverrideAt = nowIso;
    pos.lastManagementNote = 'Manual SL/TP update confirmed';
    pos.lastManagementAt = nowIso;
    if (patch.stopLoss !== undefined) {
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: 'MANUAL',
        eventType: 'SL_MODIFIED',
        detail: `Stop Loss modified to ${pos.effectiveStopLoss || 'NONE'}`,
      });
    }
    if (patch.tp1 !== undefined || patch.tp2 !== undefined || patch.tp3 !== undefined) {
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: 'MANUAL',
        eventType: 'TP_MODIFIED',
        detail: `Take Profit modified: TP1=${pos.tp1 || 'NONE'} TP2=${pos.tp2 || 'NONE'} TP3=${pos.tp3 || 'NONE'} (${pos.tpMode})`,
      });
    }
  }
  pos.updatedAt = nowIso;
  return persistAndRefreshPaperState();
}

interface ContinuationAssessmentCache {
  approved: boolean;
  mode: 'NONE' | 'SWING' | 'ATR' | 'STRUCTURE' | 'VOLATILITY';
  protectiveSl: number | null;
  reason: string;
  checkedAtMs: number;
}
const demoContinuationCache = new Map<string, ContinuationAssessmentCache>();
const demoContinuationInFlight = new Set<string>();

function triggerAsyncContinuationRefresh(pos: PaperPosition, decimals: number): void {
  if (demoContinuationInFlight.has(pos.id)) return;
  const cached = demoContinuationCache.get(pos.id);
  if (cached && Date.now() - cached.checkedAtMs < 6_000) return;

  demoContinuationInFlight.add(pos.id);
  void (async () => {
    try {
      const candleRes = await getMarketCandles(pos.symbol, pos.timeframe || '15m', 40);
      const candles = candleRes?.candles || [];
      if (!candles || candles.length < 18) {
        demoContinuationCache.set(pos.id, {
          approved: false,
          mode: 'NONE',
          protectiveSl: null,
          reason: 'Insufficient live candles for TP3 continuation verification — default TP3 close.',
          checkedAtMs: Date.now(),
        });
        return;
      }
      const recent = candles.slice(-16);
      const trs: number[] = [];
      for (let i = 1; i < recent.length; i++) {
        const c = recent[i];
        const prevClose = recent[i - 1].close;
        trs.push(Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose)));
      }
      const atr = trs.reduce((a, b) => a + b, 0) / Math.max(1, trs.length);
      const last = recent[recent.length - 1];
      const prev = recent[recent.length - 2];
      const prev3 = recent.slice(-4, -1);

      let sumFast = 0;
      for (const c of recent.slice(-8)) sumFast += c.close;
      const smaFast = sumFast / Math.min(8, recent.length);
      let sumSlow = 0;
      for (const c of recent.slice(-16)) sumSlow += c.close;
      const smaSlow = sumSlow / recent.length;

      if (pos.direction === 'LONG') {
        const swingLow = Math.min(...prev3.map((c: Candle) => c.low));
        const atrTrail = Number((last.close - atr * 1.15).toFixed(decimals));
        const candidateSl = Number(Math.max(pos.tp2 || pos.tp1, Math.min(atrTrail, swingLow)).toFixed(decimals));
        const strongMomentum =
          last.close > prev.close &&
          last.close > smaFast &&
          smaFast > smaSlow &&
          atr > 0 &&
          candidateSl > pos.entryPrice &&
          candidateSl >= (pos.tp1 || pos.entryPrice) &&
          candidateSl < pos.currentPrice;
        demoContinuationCache.set(pos.id, {
          approved: strongMomentum,
          mode: strongMomentum ? 'ATR' : 'NONE',
          protectiveSl: strongMomentum ? candidateSl : null,
          reason: strongMomentum
            ? `Extended Profit confirmed: bullish momentum above EMA stack, protective SL @ ${candidateSl}`
            : 'TP3 momentum unconfirmed — taking full TP3 profit.',
          checkedAtMs: Date.now(),
        });
      } else {
        const swingHigh = Math.max(...prev3.map((c) => c.high));
        const atrTrail = Number((last.close + atr * 1.15).toFixed(decimals));
        const candidateSl = Number(Math.min(pos.tp2 || pos.tp1, Math.max(atrTrail, swingHigh)).toFixed(decimals));
        const strongMomentum =
          last.close < prev.close &&
          last.close < smaFast &&
          smaFast < smaSlow &&
          atr > 0 &&
          candidateSl < pos.entryPrice &&
          candidateSl <= (pos.tp1 || pos.entryPrice) &&
          candidateSl > pos.currentPrice;
        demoContinuationCache.set(pos.id, {
          approved: strongMomentum,
          mode: strongMomentum ? 'ATR' : 'NONE',
          protectiveSl: strongMomentum ? candidateSl : null,
          reason: strongMomentum
            ? `Extended Profit confirmed: bearish momentum below EMA stack, protective SL @ ${candidateSl}`
            : 'TP3 momentum unconfirmed — taking full TP3 profit.',
          checkedAtMs: Date.now(),
        });
      }
    } catch {
      demoContinuationCache.set(pos.id, {
        approved: false,
        mode: 'NONE',
        protectiveSl: null,
        reason: 'Live continuation check unavailable — taking TP3 profit.',
        checkedAtMs: Date.now(),
      });
    } finally {
      demoContinuationInFlight.delete(pos.id);
    }
  })();
}

function tightenStopLossMonotonic(pos: PaperPosition, candidateSl: number, decimals: number): number | null {
  const clean = Number(candidateSl.toFixed(decimals));
  if (!Number.isFinite(clean) || clean <= 0) return null;
  if (pos.direction === 'LONG') {
    if (clean >= pos.currentPrice) return null;
    if (pos.effectiveStopLoss > 0 && clean <= pos.effectiveStopLoss) return pos.effectiveStopLoss;
    return clean;
  }
  if (clean <= pos.currentPrice) return null;
  if (pos.effectiveStopLoss > 0 && clean >= pos.effectiveStopLoss) return pos.effectiveStopLoss;
  return clean;
}

function evaluatePositionPrice(
  pos: PaperPosition,
  markPrice: number,
  bidPrice?: number,
  askPrice?: number
): { closed?: PaperClosedTrade; changed: boolean } {
  const inst = resolveInstrumentMeta(pos.symbol);
  const decimals = inst?.decimals ?? 4;
  const unitSize = getContractUnitSize(pos.symbol, pos.category, inst?.contractSize);
  const qToUsd = resolveQuoteToUsdRate(pos.symbol, pos.category, markPrice, lastQuotePriceMap);

  const closeQ = getExecutableCloseQuote(pos.direction, markPrice, bidPrice, askPrice);
  if (!closeQ.valid) {
    return { changed: false };
  }
  const execExitPrice = closeQ.execExitPrice;
  const lifecycleSource: 'AI_AUTO' | 'MANUAL' = pos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL';

  let changed = Math.abs(pos.currentPrice - execExitPrice) > 1e-8;
  pos.currentPrice = Number(execExitPrice.toFixed(decimals));
  pos.updatedAt = new Date().toISOString();

  const isAiManaged = (pos.source === 'AI_AUTO' || Boolean(pos.signalId)) && !pos.manualOverrideAt;
  const isSingleTp = pos.tpMode === 'SINGLE_TP' || (pos.tp1 > 0 && pos.tp2 <= 0 && pos.tp3 <= 0);

  // 1. Always enforce active protective Stop Loss / Trailing Stop first (fill at actual executable quote)
  if (pos.direction === 'LONG') {
    if (pos.effectiveStopLoss > 0 && execExitPrice <= pos.effectiveStopLoss) {
      const reason = pos.trailingActive
        ? 'Extended Profit Trailing SL Hit'
        : pos.breakEvenActive && pos.effectiveStopLoss >= pos.entryPrice
        ? 'Protected Break-Even / TP1 Stop Hit'
        : 'Stop Loss Hit';
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'SL_TRIGGERED',
        detail: `${reason}: Bid ${pos.currentPrice} <= SL ${pos.effectiveStopLoss}`,
      });
      return { closed: finalizePositionClose(pos, execExitPrice, reason), changed: true };
    }

    // 2. Single-TP Mode (or terminal TP1 with no TP2/TP3): CLOSE immediately at executable Bid when TP1 reached
    if (isSingleTp && pos.tp1 > 0 && execExitPrice >= pos.tp1) {
      pos.tp1Hit = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP1 Final Target triggered: Bid ${pos.currentPrice} >= TP1 ${pos.tp1}`,
      });
      return { closed: finalizePositionClose(pos, execExitPrice, 'TP1 Final Target Hit'), changed: true };
    }

    // 3. Multi-TP TP1 Milestone — Approved rule: move SL to Break Even, NO automatic partial booking
    if (!pos.tp1Hit && pos.tp1 > 0 && execExitPrice >= pos.tp1) {
      pos.tp1Hit = true;
      changed = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP1 milestone hit: Bid ${pos.currentPrice} >= TP1 ${pos.tp1}`,
      });
      if (!pos.manualOverrideAt && (paperState.config.moveSlToBeOnTp1 || isAiManaged)) {
        const moved = tightenStopLossMonotonic(pos, pos.entryPrice, decimals);
        if (moved !== null) {
          pos.breakEvenActive = true;
          pos.effectiveStopLoss = moved;
          pos.lastManagementNote = 'TP1 hit -> SL moved to Break Even (no auto partial close)';
          pos.lastManagementAt = pos.updatedAt;
          addAuditLog('AI_MANAGEMENT', 'TP1_BE', pos.symbol, `SL moved to Entry (${moved}) — full position retained`);
        }
      }
    }

    // 4. Multi-TP TP2 Milestone — If TP3 is absent, close immediately at executable Bid
    if (pos.tp2 > 0 && pos.tp3 <= 0 && execExitPrice >= pos.tp2) {
      pos.tp2Hit = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP2 Final Target triggered: Bid ${pos.currentPrice} >= TP2 ${pos.tp2}`,
      });
      return { closed: finalizePositionClose(pos, execExitPrice, 'TP2 Final Target Hit'), changed: true };
    }

    if (pos.tp1Hit && !pos.tp2Hit && pos.tp2 > 0 && execExitPrice >= pos.tp2) {
      pos.tp2Hit = true;
      changed = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP2 milestone hit: Bid ${pos.currentPrice} >= TP2 ${pos.tp2}`,
      });
      if (!pos.manualOverrideAt && pos.tp1 > 0) {
        const movedToTp1 = tightenStopLossMonotonic(pos, pos.tp1, decimals);
        if (movedToTp1 !== null) {
          pos.breakEvenActive = true;
          pos.effectiveStopLoss = movedToTp1;
          pos.lastManagementNote = `TP2 hit -> SL moved to TP1 (${movedToTp1}) (no auto partial close)`;
          pos.lastManagementAt = pos.updatedAt;
          addAuditLog('AI_MANAGEMENT', 'TP2_SL_TP1', pos.symbol, `SL moved to TP1 (${movedToTp1}) — full position retained`);
        }
      }
      if (isAiManaged) {
        triggerAsyncContinuationRefresh(pos, decimals);
      }
    }

    // 5. TP3 Milestone (requires TP2 hit; either default close at executable Bid or verified Extended Profit Mode)
    if (pos.tp2Hit && !pos.tp3Hit && pos.tp3 > 0 && execExitPrice >= pos.tp3) {
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP3 Final Target triggered: Bid ${pos.currentPrice} >= TP3 ${pos.tp3}`,
      });
      if (isAiManaged) {
        triggerAsyncContinuationRefresh(pos, decimals);
        const cont = demoContinuationCache.get(pos.id);
        if (cont?.approved && cont.protectiveSl && cont.protectiveSl > pos.entryPrice && cont.protectiveSl < execExitPrice) {
          const tightened = tightenStopLossMonotonic(pos, cont.protectiveSl, decimals);
          if (tightened !== null && tightened > pos.entryPrice) {
            pos.tp3Hit = true;
            pos.extendedProfitMode = true;
            pos.trailingActive = true;
            pos.trailingMode = cont.mode;
            pos.trailingStopPrice = tightened;
            pos.effectiveStopLoss = tightened;
            pos.lastManagementNote = cont.reason;
            pos.lastManagementAt = pos.updatedAt;
            changed = true;
            addAuditLog('AI_MANAGEMENT', 'EXTENDED_PROFIT_ACTIVE', pos.symbol, `TP3 passed -> Trailing SL @ ${tightened}`);
          } else {
            return { closed: finalizePositionClose(pos, execExitPrice, 'TP3 Final Target Hit'), changed: true };
          }
        } else {
          return { closed: finalizePositionClose(pos, execExitPrice, 'TP3 Final Target Hit'), changed: true };
        }
      } else {
        return { closed: finalizePositionClose(pos, execExitPrice, 'TP3 Final Target Hit'), changed: true };
      }
    }

    // 6. Continuous Extended Profit Trailing SL Tightening & Invalidation Guard
    if (pos.extendedProfitMode && pos.trailingActive && !pos.manualOverrideAt) {
      triggerAsyncContinuationRefresh(pos, decimals);
      const cont = demoContinuationCache.get(pos.id);
      if (cont && !cont.approved && cont.checkedAtMs > Date.parse(pos.lastManagementAt || pos.openedAt)) {
        return {
          closed: finalizePositionClose(pos, execExitPrice, 'Extended Profit Continuation Invalidated — Profit Secured'),
          changed: true,
        };
      }
      const trailStep = cont?.protectiveSl ?? (execExitPrice - Math.max(Math.abs(pos.tp3 - pos.tp2), inst?.pipSize ? inst.pipSize * 15 : 0));
      const tightened = tightenStopLossMonotonic(pos, trailStep, decimals);
      if (tightened !== null && tightened > (pos.trailingStopPrice ?? pos.effectiveStopLoss)) {
        pos.trailingStopPrice = tightened;
        pos.effectiveStopLoss = tightened;
        pos.lastManagementNote = `Trailing SL tightened -> ${tightened}`;
        pos.lastManagementAt = pos.updatedAt;
        changed = true;
      }
    }
  } else {
    // SHORT position management (executable exit quote = Ask)
    if (pos.effectiveStopLoss > 0 && execExitPrice >= pos.effectiveStopLoss) {
      const reason = pos.trailingActive
        ? 'Extended Profit Trailing SL Hit'
        : pos.breakEvenActive && pos.effectiveStopLoss <= pos.entryPrice
        ? 'Protected Break-Even / TP1 Stop Hit'
        : 'Stop Loss Hit';
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'SL_TRIGGERED',
        detail: `${reason}: Ask ${pos.currentPrice} >= SL ${pos.effectiveStopLoss}`,
      });
      return { closed: finalizePositionClose(pos, execExitPrice, reason), changed: true };
    }

    // Single-TP Mode (or terminal TP1 with no TP2/TP3): CLOSE immediately at executable Ask when TP1 reached
    if (isSingleTp && pos.tp1 > 0 && execExitPrice <= pos.tp1) {
      pos.tp1Hit = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP1 Final Target triggered: Ask ${pos.currentPrice} <= TP1 ${pos.tp1}`,
      });
      return { closed: finalizePositionClose(pos, execExitPrice, 'TP1 Final Target Hit'), changed: true };
    }

    if (!pos.tp1Hit && pos.tp1 > 0 && execExitPrice <= pos.tp1) {
      pos.tp1Hit = true;
      changed = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP1 milestone hit: Ask ${pos.currentPrice} <= TP1 ${pos.tp1}`,
      });
      if (!pos.manualOverrideAt && (paperState.config.moveSlToBeOnTp1 || isAiManaged)) {
        const moved = tightenStopLossMonotonic(pos, pos.entryPrice, decimals);
        if (moved !== null) {
          pos.breakEvenActive = true;
          pos.effectiveStopLoss = moved;
          pos.lastManagementNote = 'TP1 hit -> SL moved to Break Even (no auto partial close)';
          pos.lastManagementAt = pos.updatedAt;
          addAuditLog('AI_MANAGEMENT', 'TP1_BE', pos.symbol, `SL moved to Entry (${moved}) — full position retained`);
        }
      }
    }

    // Multi-TP TP2 terminal closure when TP3 is absent
    if (pos.tp2 > 0 && pos.tp3 <= 0 && execExitPrice <= pos.tp2) {
      pos.tp2Hit = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP2 Final Target triggered: Ask ${pos.currentPrice} <= TP2 ${pos.tp2}`,
      });
      return { closed: finalizePositionClose(pos, execExitPrice, 'TP2 Final Target Hit'), changed: true };
    }

    if (pos.tp1Hit && !pos.tp2Hit && pos.tp2 > 0 && execExitPrice <= pos.tp2) {
      pos.tp2Hit = true;
      changed = true;
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP2 milestone hit: Ask ${pos.currentPrice} <= TP2 ${pos.tp2}`,
      });
      if (!pos.manualOverrideAt && pos.tp1 > 0) {
        const movedToTp1 = tightenStopLossMonotonic(pos, pos.tp1, decimals);
        if (movedToTp1 !== null) {
          pos.breakEvenActive = true;
          pos.effectiveStopLoss = movedToTp1;
          pos.lastManagementNote = `TP2 hit -> SL moved to TP1 (${movedToTp1}) (no auto partial close)`;
          pos.lastManagementAt = pos.updatedAt;
          addAuditLog('AI_MANAGEMENT', 'TP2_SL_TP1', pos.symbol, `SL moved to TP1 (${movedToTp1}) — full position retained`);
        }
      }
      if (isAiManaged) {
        triggerAsyncContinuationRefresh(pos, decimals);
      }
    }

    if (pos.tp2Hit && !pos.tp3Hit && pos.tp3 > 0 && execExitPrice <= pos.tp3) {
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.id,
        userId: 'DEMO',
        accountType: 'DEMO',
        symbol: pos.symbol,
        source: lifecycleSource,
        eventType: 'TP_TRIGGERED',
        detail: `TP3 Final Target triggered: Ask ${pos.currentPrice} <= TP3 ${pos.tp3}`,
      });
      if (isAiManaged) {
        triggerAsyncContinuationRefresh(pos, decimals);
        const cont = demoContinuationCache.get(pos.id);
        if (cont?.approved && cont.protectiveSl && cont.protectiveSl < pos.entryPrice && cont.protectiveSl > execExitPrice) {
          const tightened = tightenStopLossMonotonic(pos, cont.protectiveSl, decimals);
          if (tightened !== null && tightened < pos.entryPrice) {
            pos.tp3Hit = true;
            pos.extendedProfitMode = true;
            pos.trailingActive = true;
            pos.trailingMode = cont.mode;
            pos.trailingStopPrice = tightened;
            pos.effectiveStopLoss = tightened;
            pos.lastManagementNote = cont.reason;
            pos.lastManagementAt = pos.updatedAt;
            changed = true;
            addAuditLog('AI_MANAGEMENT', 'EXTENDED_PROFIT_ACTIVE', pos.symbol, `TP3 passed -> Trailing SL @ ${tightened}`);
          } else {
            return { closed: finalizePositionClose(pos, execExitPrice, 'TP3 Final Target Hit'), changed: true };
          }
        } else {
          return { closed: finalizePositionClose(pos, execExitPrice, 'TP3 Final Target Hit'), changed: true };
        }
      } else {
        return { closed: finalizePositionClose(pos, execExitPrice, 'TP3 Final Target Hit'), changed: true };
      }
    }

    if (pos.extendedProfitMode && pos.trailingActive && !pos.manualOverrideAt) {
      triggerAsyncContinuationRefresh(pos, decimals);
      const cont = demoContinuationCache.get(pos.id);
      if (cont && !cont.approved && cont.checkedAtMs > Date.parse(pos.lastManagementAt || pos.openedAt)) {
        return {
          closed: finalizePositionClose(pos, execExitPrice, 'Extended Profit Continuation Invalidated — Profit Secured'),
          changed: true,
        };
      }
      const trailStep = cont?.protectiveSl ?? (execExitPrice + Math.max(Math.abs(pos.tp2 - pos.tp3), inst?.pipSize ? inst.pipSize * 15 : 0));
      const tightened = tightenStopLossMonotonic(pos, trailStep, decimals);
      if (tightened !== null && tightened < (pos.trailingStopPrice ?? pos.effectiveStopLoss)) {
        pos.trailingStopPrice = tightened;
        pos.effectiveStopLoss = tightened;
        pos.lastManagementNote = `Trailing SL tightened -> ${tightened}`;
        pos.lastManagementAt = pos.updatedAt;
        changed = true;
      }
    }
  }

  const nextUnrealized = Number(
    (
      (pos.direction === 'LONG'
        ? (execExitPrice - pos.entryPrice) * pos.remainingSize * unitSize
        : (pos.entryPrice - execExitPrice) * pos.remainingSize * unitSize) * qToUsd
    ).toFixed(2)
  );
  if (Math.abs(pos.unrealizedPnlUsd - nextUnrealized) >= 0.01) {
    pos.unrealizedPnlUsd = nextUnrealized;
    changed = true;
  }

  return { changed };
}

function evaluatePendingOrderTick(
  order: PaperPendingOrder,
  markPrice: number,
  bidPrice?: number,
  askPrice?: number
): 'KEEP' | 'EXPIRED' | 'TRIGGERED' {
  if (order.expiresAt && Date.parse(order.expiresAt) <= Date.now()) {
    return 'EXPIRED';
  }
  const ask = askPrice && askPrice > 0 ? askPrice : markPrice;
  const bid = bidPrice && bidPrice > 0 ? bidPrice : markPrice;
  order.currentPrice = markPrice;

  const triggered =
    (order.orderKind === 'BUY_LIMIT' && ask <= order.entryPrice) ||
    (order.orderKind === 'SELL_LIMIT' && bid >= order.entryPrice) ||
    (order.orderKind === 'BUY_STOP' && ask >= order.entryPrice) ||
    (order.orderKind === 'SELL_STOP' && bid <= order.entryPrice);

  if (!triggered) return 'KEEP';

  const inst = resolveInstrumentMeta(order.symbol);
  if (!inst) return 'EXPIRED';

  const sizing = buildSizeAndRisk({
    symbol: inst.symbol,
    category: inst.category,
    entryPrice: order.entryPrice,
    stopLoss: order.stopLoss || (order.direction === 'LONG' ? order.entryPrice * 0.992 : order.entryPrice * 1.008),
    pipSize: inst.pipSize,
    equityUsd: paperState.equityUsd,
    riskPct: paperState.config.defaultRiskPct,
    leverage: order.leverage,
    explicitOrderSize: order.volume,
    contractSize: inst.contractSize,
  });

  if (sizing.marginUsedUsd > paperState.availableBalanceUsd) {
    return 'EXPIRED';
  }

  const nowIso = new Date().toISOString();
  const sl = order.stopLoss ?? 0;
  const tp1 = order.tp1 ?? 0;
  const position: PaperPosition = {
    id: crypto.randomUUID(),
    simulated: true,
    symbol: inst.symbol,
    category: inst.category,
    direction: order.direction,
    source: order.source,
    timeframe: '1H',
    entryPrice: order.entryPrice,
    currentPrice: markPrice,
    stopLoss: sl,
    effectiveStopLoss: sl,
    tp1,
    tp2: 0,
    tp3: 0,
    tpMode: 'SINGLE_TP',
    initialSize: sizing.size,
    remainingSize: sizing.size,
    sizeLabel: sizing.sizeLabel,
    leverage: order.leverage,
    marginUsedUsd: sizing.marginUsedUsd,
    spreadApplied: Number(Math.abs(ask - bid).toFixed(inst.decimals)),
    slippageApplied: 0,
    commissionUsd: sizing.commissionUsd,
    unrealizedPnlUsd: 0,
    realizedPartialPnlUsd: 0,
    tp1Hit: false,
    tp2Hit: false,
    breakEvenActive: false,
    riskAmountUsd: sizing.riskAmountUsd,
    entryReason: `Pending Triggered (${order.orderKind.replace('_', ' ')})`,
    openedAt: nowIso,
    updatedAt: nowIso,
  };

  paperState.availableBalanceUsd = Number(
    (paperState.availableBalanceUsd - position.marginUsedUsd - position.commissionUsd).toFixed(2)
  );
  paperState.openPositions.unshift(position);
  addAuditLog('PAPER_TRADING', 'PENDING_TRIGGERED', inst.symbol, `${order.orderKind} ${order.volume} @ ${order.entryPrice} (SINGLE_TP)`);
  recordOrderLifecycleEvent({
    internalOrderId: order.id,
    brokerOrderId: position.id,
    userId: 'DEMO',
    accountType: 'DEMO',
    symbol: inst.symbol,
    source: 'MANUAL',
    eventType: 'PENDING_TRIGGERED',
    detail: `Pending ${order.orderKind} filled @ ${order.entryPrice} -> Position ${position.id.slice(0, 8)}`,
  });
  return 'TRIGGERED';
}

export function processPaperMarketTick(
  tick: MarketTick,
  options?: { enforceFreshness?: boolean }
): {
  state: PaperAccountState;
  changed: boolean;
  closedTrades: PaperClosedTrade[];
} {
  const sym = resolveMarketSymbol(String(tick.symbol || '').toUpperCase());
  const sanitized = sanitizeBidAsk(tick.price, tick.bid, tick.ask);
  if (!sanitized.valid) {
    return { state: paperState, changed: false, closedTrades: [] };
  }
  if (options?.enforceFreshness && !isQuoteFresh(tick.timestamp)) {
    return { state: paperState, changed: false, closedTrades: [] };
  }
  lastQuotePriceMap.set(sym, sanitized.mid);

  const matching = paperState.openPositions.filter((p) => resolveMarketSymbol(p.symbol) === sym);
  const matchingPending = (paperState.pendingOrders || []).filter((o) => resolveMarketSymbol(o.symbol) === sym);
  if (matching.length === 0 && matchingPending.length === 0) {
    return { state: paperState, changed: false, closedTrades: [] };
  }

  let anyChanged = false;
  const closedTrades: PaperClosedTrade[] = [];
  for (const pos of matching) {
    const res = evaluatePositionPrice(pos, sanitized.mid, sanitized.bid, sanitized.ask);
    if (res.changed) anyChanged = true;
    if (res.closed) closedTrades.push(res.closed);
  }

  if (matchingPending.length > 0 && paperState.pendingOrders) {
    const remaining: PaperPendingOrder[] = [];
    for (const order of paperState.pendingOrders) {
      if (resolveMarketSymbol(order.symbol) !== sym) {
        remaining.push(order);
        continue;
      }
      const status = evaluatePendingOrderTick(order, sanitized.mid, sanitized.bid, sanitized.ask);
      if (status === 'KEEP') {
        remaining.push(order);
      } else {
        anyChanged = true;
      }
    }
    paperState.pendingOrders = remaining;
  }

  if (anyChanged || closedTrades.length > 0) {
    paperState.lastTickEvaluatedAt = tick.timestamp || new Date().toISOString();
    persistAndRefreshPaperState();
  }
  return { state: paperState, changed: anyChanged || closedTrades.length > 0, closedTrades };
}

export function processPaperQuotes(
  quotes: MarketQuote[],
  options?: { enforceFreshness?: boolean }
): {
  state: PaperAccountState;
  changed: boolean;
  closedTrades: PaperClosedTrade[];
} {
  const bySym = new Map<string, MarketQuote>();
  for (const q of quotes) {
    const sym = resolveMarketSymbol(String(q.symbol || '').toUpperCase());
    if (q.price > 0) {
      lastQuotePriceMap.set(sym, q.price);
      bySym.set(sym, q);
    }
  }
  const hasPending = Boolean(paperState.pendingOrders && paperState.pendingOrders.length > 0);
  if (paperState.openPositions.length === 0 && !hasPending) {
    return { state: paperState, changed: false, closedTrades: [] };
  }

  let anyChanged = false;
  const closedTrades: PaperClosedTrade[] = [];
  for (const pos of [...paperState.openPositions]) {
    const q = bySym.get(resolveMarketSymbol(pos.symbol));
    if (!q) continue;
    if (options?.enforceFreshness && !isQuoteFresh(q.timestamp)) continue;
    const sanitized = sanitizeBidAsk(q.price, q.bid, q.ask);
    if (!sanitized.valid) continue;
    const res = evaluatePositionPrice(pos, sanitized.mid, sanitized.bid, sanitized.ask);
    if (res.changed) anyChanged = true;
    if (res.closed) closedTrades.push(res.closed);
  }

  if (hasPending && paperState.pendingOrders) {
    const remaining: PaperPendingOrder[] = [];
    for (const order of paperState.pendingOrders) {
      const q = bySym.get(resolveMarketSymbol(order.symbol));
      if (!q) {
        remaining.push(order);
        continue;
      }
      if (options?.enforceFreshness && !isQuoteFresh(q.timestamp)) {
        remaining.push(order);
        continue;
      }
      const sanitized = sanitizeBidAsk(q.price, q.bid, q.ask);
      if (!sanitized.valid) {
        remaining.push(order);
        continue;
      }
      const status = evaluatePendingOrderTick(order, sanitized.mid, sanitized.bid, sanitized.ask);
      if (status === 'KEEP') {
        remaining.push(order);
      } else {
        anyChanged = true;
      }
    }
    paperState.pendingOrders = remaining;
  }

  if (anyChanged || closedTrades.length > 0) {
    paperState.lastTickEvaluatedAt = new Date().toISOString();
    persistAndRefreshPaperState();
  }
  return { state: paperState, changed: anyChanged || closedTrades.length > 0, closedTrades };
}

/**
 * Reconciles open DEMO positions against an OHLC candle after feed interruption or in historical simulation.
 * Conservative ambiguity rule: if BOTH Stop Loss and Take Profit are touched within the same OHLC bar
 * and intrabar tick order is unknown, Stop Loss executes FIRST (never fabricates optimistic TP-first fills).
 */
export function reconcilePaperPositionsWithCandle(
  symbol: string,
  candle: Candle
): {
  state: PaperAccountState;
  changed: boolean;
  closedTrades: PaperClosedTrade[];
  ambiguityPolicy: 'CONSERVATIVE_SL_FIRST';
} {
  const sym = resolveMarketSymbol(String(symbol || '').toUpperCase());
  const matching = paperState.openPositions.filter((p) => resolveMarketSymbol(p.symbol) === sym);
  if (matching.length === 0 || !candle || !Number.isFinite(candle.high) || !Number.isFinite(candle.low)) {
    return { state: paperState, changed: false, closedTrades: [], ambiguityPolicy: 'CONSERVATIVE_SL_FIRST' };
  }

  const closedTrades: PaperClosedTrade[] = [];
  let changed = false;

  for (const pos of [...matching]) {
    if (pos.direction === 'LONG') {
      const slTouched = pos.effectiveStopLoss > 0 && candle.low <= pos.effectiveStopLoss;
      const terminalTp =
        pos.tpMode === 'SINGLE_TP' || (pos.tp1 > 0 && pos.tp2 <= 0 && pos.tp3 <= 0)
          ? pos.tp1
          : pos.tp3 > 0
          ? pos.tp3
          : pos.tp2 > 0
          ? pos.tp2
          : pos.tp1;
      const tpTouched = terminalTp > 0 && candle.high >= terminalTp;

      if (slTouched) {
        const note = tpTouched
          ? 'Stop Loss Hit (OHLC Ambiguity Policy: SL First)'
          : 'Stop Loss Hit (Candle Reconciliation)';
        closedTrades.push(finalizePositionClose(pos, pos.effectiveStopLoss, note));
        changed = true;
      } else if (tpTouched) {
        pos.tp1Hit = pos.tp1 > 0 && candle.high >= pos.tp1 ? true : pos.tp1Hit;
        pos.tp2Hit = pos.tp2 > 0 && candle.high >= pos.tp2 ? true : pos.tp2Hit;
        closedTrades.push(finalizePositionClose(pos, terminalTp, 'TP Final Target Hit (Candle Reconciliation)'));
        changed = true;
      }
    } else {
      const slTouched = pos.effectiveStopLoss > 0 && candle.high >= pos.effectiveStopLoss;
      const terminalTp =
        pos.tpMode === 'SINGLE_TP' || (pos.tp1 > 0 && pos.tp2 <= 0 && pos.tp3 <= 0)
          ? pos.tp1
          : pos.tp3 > 0
          ? pos.tp3
          : pos.tp2 > 0
          ? pos.tp2
          : pos.tp1;
      const tpTouched = terminalTp > 0 && candle.low <= terminalTp;

      if (slTouched) {
        const note = tpTouched
          ? 'Stop Loss Hit (OHLC Ambiguity Policy: SL First)'
          : 'Stop Loss Hit (Candle Reconciliation)';
        closedTrades.push(finalizePositionClose(pos, pos.effectiveStopLoss, note));
        changed = true;
      } else if (tpTouched) {
        pos.tp1Hit = pos.tp1 > 0 && candle.low <= pos.tp1 ? true : pos.tp1Hit;
        pos.tp2Hit = pos.tp2 > 0 && candle.low <= pos.tp2 ? true : pos.tp2Hit;
        closedTrades.push(finalizePositionClose(pos, terminalTp, 'TP Final Target Hit (Candle Reconciliation)'));
        changed = true;
      }
    }
  }

  if (changed) {
    paperState.lastTickEvaluatedAt = new Date().toISOString();
    persistAndRefreshPaperState();
  }
  return { state: paperState, changed, closedTrades, ambiguityPolicy: 'CONSERVATIVE_SL_FIRST' };
}
