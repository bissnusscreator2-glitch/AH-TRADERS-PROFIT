import crypto from 'node:crypto';
import type { PaperClosedTrade, PaperPosition, TradeSignal } from '../src/types/trading.ts';
import type {
  DemoAiJournalEntry,
  DemoAiTradeReview,
  DemoJournalCloseReason,
} from '../src/types/demoJournal.ts';
import {
  getDemoJournalEntryByTradeId,
  saveDemoJournalEntryIdempotent,
  updateDemoJournalReview,
} from './demoJournalStore.ts';
import { invokeActiveAiText } from './aiService.ts';
import { addAuditLog } from './store.ts';

function formatDuration(durationSec: number): string {
  const sec = Math.max(0, Math.round(durationSec));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m ${sec % 60}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return `${hrs}h ${remMins}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function classifyCloseReason(exitReason: string, isPartialClose: boolean): DemoJournalCloseReason {
  if (isPartialClose) return 'PARTIAL';
  const s = (exitReason || '').toUpperCase();
  if (s.includes('TP1') || s.includes('TP2') || s.includes('TP3') || s.includes('TARGET HIT') || s.includes('TAKE PROFIT')) {
    return 'TP';
  }
  if (s.includes('STOP LOSS') || s.includes('SL HIT') || s.includes('TRAILING SL') || s.includes('PROTECTED BREAK-EVEN') || s.includes('STOP HIT')) {
    return 'SL';
  }
  return 'MANUAL';
}

function extractEntryContext(signal?: TradeSignal): {
  setupType: string;
  marketStructureAtEntry: string;
  liquidityObservations: string;
  smcIctObservations: string;
  aiAnalysisAtEntry: string;
  hasOriginalMarketContext: boolean;
  hasOriginalAiAnalysis: boolean;
} {
  if (!signal) {
    return {
      setupType: 'MANUAL DEMO TRADE',
      marketStructureAtEntry: 'DATA UNAVAILABLE',
      liquidityObservations: 'DATA UNAVAILABLE',
      smcIctObservations: 'DATA UNAVAILABLE',
      aiAnalysisAtEntry: 'DATA UNAVAILABLE',
      hasOriginalMarketContext: false,
      hasOriginalAiAnalysis: false,
    };
  }
  const rep = signal.standardizedDecisionReport;
  const marketStructure =
    rep?.marketStructure ||
    rep?.marketStructureExplanation ||
    (rep?.marketDirection ? `Direction: ${rep.marketDirection}` : '') ||
    'DATA UNAVAILABLE';
  const liquidity =
    rep?.liquidity ||
    rep?.liquidityExplanation ||
    'DATA UNAVAILABLE';
  const smcParts = [
    rep?.smartMoneyAnalysis,
    rep?.ictSetupExplanation,
    signal.breakerBlocks?.length ? `Breaker: ${signal.breakerBlocks.slice(0, 2).join(', ')}` : '',
    signal.mitigationBlocks?.length ? `Mitigation: ${signal.mitigationBlocks.slice(0, 2).join(', ')}` : '',
    signal.ifvgZones?.length ? `IFVG: ${signal.ifvgZones.slice(0, 2).join(', ')}` : '',
    signal.detectedConcepts?.length ? `Concepts: ${signal.detectedConcepts.slice(0, 4).join(', ')}` : '',
  ].filter(Boolean);
  const smcIct = smcParts.length > 0 ? smcParts.join(' | ') : 'DATA UNAVAILABLE';
  const aiEntryText =
    signal.analysisSummary ||
    signal.reasonForEntry ||
    rep?.consistencyNote ||
    'DATA UNAVAILABLE';

  const hasMarket =
    marketStructure !== 'DATA UNAVAILABLE' ||
    liquidity !== 'DATA UNAVAILABLE' ||
    smcIct !== 'DATA UNAVAILABLE';
  const hasAi = aiEntryText !== 'DATA UNAVAILABLE';

  return {
    setupType: signal.selectedMethodology || rep?.selectedStrategy || 'AI SIGNAL SETUP',
    marketStructureAtEntry: marketStructure,
    liquidityObservations: liquidity,
    smcIctObservations: smcIct,
    aiAnalysisAtEntry: aiEntryText,
    hasOriginalMarketContext: hasMarket,
    hasOriginalAiAnalysis: hasAi,
  };
}

function buildPendingReview(): DemoAiTradeReview {
  return {
    status: 'PENDING',
    whyWonOrLost: 'AI review generation queued from actual recorded trade data...',
    entryQuality: 'PENDING',
    slPlacementReview: 'PENDING',
    tpRealismReview: 'PENDING',
    marketStructureAndLiquidityReview: 'PENDING',
    mistakesAndImprovements: 'PENDING',
    lessonsForFutureTrades: 'PENDING',
    generatedAt: null,
    errorNote: null,
  };
}

function safeParseReviewJson(raw: string): Partial<DemoAiTradeReview> | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Partial<DemoAiTradeReview>;
  } catch {
    return null;
  }
}

export async function generateAiReviewForDemoTrade(
  tradeId: string
): Promise<DemoAiJournalEntry | null> {
  const entry = getDemoJournalEntryByTradeId(tradeId);
  if (!entry) return null;

  const missingEntryContext =
    !entry.hasOriginalMarketContext && !entry.hasOriginalAiAnalysis;

  const systemInstruction = `You are a strict, factual trading journal reviewer for AH TRADING Demo Account.
You must ONLY analyze the exact recorded trade facts provided below.
CRITICAL ANTI-HALLUCINATION RULES:
- NEVER invent market structure, liquidity sweeps, order blocks, news, or AI analysis that is marked "DATA UNAVAILABLE".
- Whenever a field is "DATA UNAVAILABLE", state "DATA UNAVAILABLE" explicitly in your review of that factor.
- Return STRICT JSON only with exactly these string keys:
{
  "whyWonOrLost": "...",
  "entryQuality": "...",
  "slPlacementReview": "...",
  "tpRealismReview": "...",
  "marketStructureAndLiquidityReview": "...",
  "mistakesAndImprovements": "...",
  "lessonsForFutureTrades": "..."
}`;

  const prompt = `ACTUAL CLOSED DEMO TRADE RECORD (SIMULATED):
- Trade ID: ${entry.tradeId}
- Symbol: ${entry.symbol} | Direction: ${entry.direction} | Timeframe: ${entry.timeframe}
- Source: ${entry.source} | Setup Type: ${entry.setupType}
- Entry Price: ${entry.entryPrice} | Actual Exit Price: ${entry.exitPrice}
- Entry Time: ${entry.entryTimestamp} | Exit Time: ${entry.exitTimestamp} | Duration: ${entry.durationLabel}
- Lot Size: ${entry.lotSize} | Closed Volume: ${entry.closedVolume} | Remaining After Close: ${entry.remainingVolumeAfterClose}
- Stop Loss: ${entry.stopLoss ?? 'NONE'} | TP1: ${entry.takeProfit1 ?? 'NONE'} | TP2: ${entry.takeProfit2 ?? 'NONE'} | TP3: ${entry.takeProfit3 ?? 'NONE'}
- Actual Realized P/L: $${entry.realizedPnlUsd.toFixed(2)} (Gross: $${entry.grossPnlUsd.toFixed(2)}, Commission: $${entry.commissionUsd.toFixed(2)})
- Risk Amount: $${entry.riskAmountUsd.toFixed(2)} | Actual R:R Achieved: ${entry.actualRR.toFixed(2)}R
- Close Reason: ${entry.closeReason} (${entry.closeReasonDetail}) | Partial Close: ${entry.isPartialClose ? 'YES' : 'NO'}
- TP Hits: TP1=${entry.tp1Hit}, TP2=${entry.tp2Hit}, TP3=${entry.tp3Hit}
- Outcome: ${entry.outcome}
- Entry Reason: ${entry.entryReason}
- Market Structure at Entry: ${entry.marketStructureAtEntry}
- Liquidity Observations: ${entry.liquidityObservations}
- SMC/ICT Observations: ${entry.smcIctObservations}
- Original AI Analysis at Entry: ${entry.aiAnalysisAtEntry}`;

  try {
    let providerMeta: { providerName?: string; modelId?: string } = {};
    const raw = await invokeActiveAiText({
      systemInstruction,
      prompt,
      primaryModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      thinkingLevel: 'LOW',
      expectJson: true,
      timeoutMs: 30_000,
      maxOutputTokens: 1200,
      affectedModule: 'Demo AI Trade Journal',
      onMeta: (m) => {
        providerMeta = { providerName: m.provider, modelId: m.model };
      },
    });
    const parsed = safeParseReviewJson(raw);
    if (!parsed) {
      throw new Error('AI returned non-JSON review payload.');
    }
    const review: DemoAiTradeReview = {
      status: 'COMPLETED',
      whyWonOrLost: String(parsed.whyWonOrLost || 'DATA UNAVAILABLE').trim(),
      entryQuality: String(parsed.entryQuality || 'DATA UNAVAILABLE').trim(),
      slPlacementReview: String(parsed.slPlacementReview || 'DATA UNAVAILABLE').trim(),
      tpRealismReview: String(parsed.tpRealismReview || 'DATA UNAVAILABLE').trim(),
      marketStructureAndLiquidityReview: missingEntryContext
        ? 'DATA UNAVAILABLE — No original market structure or liquidity snapshot was recorded at trade entry.'
        : String(parsed.marketStructureAndLiquidityReview || 'DATA UNAVAILABLE').trim(),
      mistakesAndImprovements: String(parsed.mistakesAndImprovements || 'DATA UNAVAILABLE').trim(),
      lessonsForFutureTrades: String(parsed.lessonsForFutureTrades || 'DATA UNAVAILABLE').trim(),
      providerUsed: providerMeta.providerName,
      modelUsed: providerMeta.modelId,
      generatedAt: new Date().toISOString(),
      errorNote: null,
    };
    return updateDemoJournalReview(tradeId, review);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Configured AI provider unavailable.';
    // Strictly factual fallback: ZERO invented analysis; explicitly labels missing data.
    const slDist = entry.stopLoss !== null ? Math.abs(entry.entryPrice - entry.stopLoss) : null;
    const tp1Dist = entry.takeProfit1 !== null ? Math.abs(entry.takeProfit1 - entry.entryPrice) : null;
    const review: DemoAiTradeReview = {
      status: missingEntryContext ? 'DATA_UNAVAILABLE' : 'AI_UNAVAILABLE',
      whyWonOrLost: `Trade closed as ${entry.outcome} via ${entry.closeReason} (${entry.closeReasonDetail}) with realized P/L ${entry.realizedPnlUsd >= 0 ? '+' : ''}$${entry.realizedPnlUsd.toFixed(2)} (${entry.actualRR.toFixed(2)}R). Automated narrative AI review unavailable: ${msg}`,
      entryQuality: entry.hasOriginalAiAnalysis
        ? `Entry recorded at ${entry.entryPrice} (${entry.entryReason}). Full AI review unavailable.`
        : 'DATA UNAVAILABLE',
      slPlacementReview:
        slDist !== null && slDist > 0
          ? `Recorded SL at ${entry.stopLoss} (distance ${slDist.toFixed(5)} from entry). AI qualitative review unavailable.`
          : 'DATA UNAVAILABLE',
      tpRealismReview:
        tp1Dist !== null && tp1Dist > 0
          ? `Recorded TP1 at ${entry.takeProfit1} (distance ${tp1Dist.toFixed(5)}). TP1 hit=${entry.tp1Hit}, TP2 hit=${entry.tp2Hit}, TP3 hit=${entry.tp3Hit}. AI qualitative review unavailable.`
          : 'DATA UNAVAILABLE',
      marketStructureAndLiquidityReview: entry.hasOriginalMarketContext
        ? `Structure: ${entry.marketStructureAtEntry} | Liquidity: ${entry.liquidityObservations}`
        : 'DATA UNAVAILABLE',
      mistakesAndImprovements: 'DATA UNAVAILABLE',
      lessonsForFutureTrades: 'DATA UNAVAILABLE',
      generatedAt: null,
      errorNote: msg,
    };
    return updateDemoJournalReview(tradeId, review);
  }
}

export function createDemoJournalFromClosedTrade(
  closedTrade: PaperClosedTrade,
  positionId: string,
  options?: { triggerAiReview?: boolean; tradeIdOverride?: string }
): { entry: DemoAiJournalEntry; created: boolean } {
  const tradeId = options?.tradeIdOverride || `DEMO-${positionId || closedTrade.id}`;
  const closeReason = classifyCloseReason(closedTrade.exitReason, false);
  const ctx = extractEntryContext(closedTrade.signalSnapshot);
  const openMs = Date.parse(closedTrade.openedAt);
  const closeMs = Date.parse(closedTrade.closedAt);
  const durationSec = Number.isFinite(openMs) && Number.isFinite(closeMs) ? Math.max(0, (closeMs - openMs) / 1000) : 0;

  const entry: DemoAiJournalEntry = {
    id: crypto.randomUUID(),
    tradeId,
    positionId,
    accountType: 'DEMO',
    simulated: true,
    symbol: closedTrade.symbol.toUpperCase(),
    direction: closedTrade.direction === 'LONG' ? 'BUY' : 'SELL',
    source: closedTrade.source,
    timeframe: closedTrade.timeframe,
    entryPrice: closedTrade.entryPrice,
    exitPrice: closedTrade.exitPrice,
    entryTimestamp: closedTrade.openedAt,
    exitTimestamp: closedTrade.closedAt,
    lotSize: closedTrade.size,
    closedVolume: closedTrade.size,
    remainingVolumeAfterClose: 0,
    sizeLabel: closedTrade.sizeLabel,
    stopLoss: Number.isFinite(closedTrade.stopLoss) && closedTrade.stopLoss > 0 ? closedTrade.stopLoss : null,
    takeProfit1: Number.isFinite(closedTrade.tp1) && closedTrade.tp1 > 0 ? closedTrade.tp1 : null,
    takeProfit2: Number.isFinite(closedTrade.tp2) && closedTrade.tp2 > 0 ? closedTrade.tp2 : null,
    takeProfit3: Number.isFinite(closedTrade.tp3) && closedTrade.tp3 > 0 ? closedTrade.tp3 : null,
    riskAmountUsd: closedTrade.riskAmountUsd,
    commissionUsd: closedTrade.commissionUsd,
    grossPnlUsd: closedTrade.grossPnlUsd,
    realizedPnlUsd: closedTrade.netPnlUsd,
    actualRR: closedTrade.rMultiple,
    durationSec,
    durationLabel: formatDuration(durationSec),
    entryReason: closedTrade.entryReason || 'DATA UNAVAILABLE',
    setupType: ctx.setupType,
    marketStructureAtEntry: ctx.marketStructureAtEntry,
    liquidityObservations: ctx.liquidityObservations,
    smcIctObservations: ctx.smcIctObservations,
    aiAnalysisAtEntry: ctx.aiAnalysisAtEntry,
    signalId: closedTrade.signalId,
    signalTradeCode: closedTrade.signalTradeCode,
    closeReason,
    closeReasonDetail: closedTrade.exitReason,
    isPartialClose: false,
    tp1Hit: closedTrade.tp1Hit,
    tp2Hit: closedTrade.tp2Hit,
    tp3Hit: closedTrade.tp3Hit,
    outcome: closedTrade.outcome,
    hasOriginalMarketContext: ctx.hasOriginalMarketContext,
    hasOriginalAiAnalysis: ctx.hasOriginalAiAnalysis,
    aiReview: buildPendingReview(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const res = saveDemoJournalEntryIdempotent(entry);
  if (res.created) {
    addAuditLog(
      'DEMO_AI_JOURNAL',
      'JOURNAL_CREATED',
      entry.symbol,
      `${entry.tradeId} (${entry.closeReason}) | ${entry.outcome} | P/L ${entry.realizedPnlUsd >= 0 ? '+' : ''}$${entry.realizedPnlUsd.toFixed(2)}`
    );
    if (options?.triggerAiReview !== false) {
      void generateAiReviewForDemoTrade(entry.tradeId).catch(() => undefined);
    }
  }
  return res;
}

export function createDemoJournalFromPartialClose(params: {
  position: PaperPosition;
  closedVolume: number;
  remainingVolumeAfterClose: number;
  exitPrice: number;
  grossPnlUsd: number;
  exitTimestamp?: string;
  eventIdOverride?: string;
  triggerAiReview?: boolean;
}): { entry: DemoAiJournalEntry; created: boolean } {
  const { position, closedVolume, remainingVolumeAfterClose, exitPrice, grossPnlUsd } = params;
  const exitTs = params.exitTimestamp || new Date().toISOString();
  const proportion = position.initialSize > 0 ? Math.min(1, closedVolume / position.initialSize) : 0;
  const allocCommission = Number((position.commissionUsd * proportion).toFixed(2));
  const netPnlUsd = Number((grossPnlUsd - allocCommission).toFixed(2));
  const allocRisk = Number((position.riskAmountUsd * proportion).toFixed(2));
  const actualRR = allocRisk > 0 ? Number((netPnlUsd / allocRisk).toFixed(2)) : 0;
  const outcome: DemoAiJournalEntry['outcome'] =
    netPnlUsd > Math.max(0.5, allocRisk * 0.05)
      ? 'WIN'
      : netPnlUsd < -Math.max(0.5, allocRisk * 0.05)
      ? 'LOSS'
      : 'BREAKEVEN';

  const openMs = Date.parse(position.openedAt);
  const closeMs = Date.parse(exitTs);
  const durationSec = Number.isFinite(openMs) && Number.isFinite(closeMs) ? Math.max(0, (closeMs - openMs) / 1000) : 0;
  const ctx = extractEntryContext(position.signalSnapshot);
  const tradeId = params.eventIdOverride || `DEMO-PARTIAL-${position.id}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const entry: DemoAiJournalEntry = {
    id: crypto.randomUUID(),
    tradeId,
    positionId: position.id,
    accountType: 'DEMO',
    simulated: true,
    symbol: position.symbol.toUpperCase(),
    direction: position.direction === 'LONG' ? 'BUY' : 'SELL',
    source: position.source,
    timeframe: position.timeframe,
    entryPrice: position.entryPrice,
    exitPrice,
    entryTimestamp: position.openedAt,
    exitTimestamp: exitTs,
    lotSize: position.initialSize,
    closedVolume,
    remainingVolumeAfterClose,
    sizeLabel: `${closedVolume} (of ${position.initialSize})`,
    stopLoss: Number.isFinite(position.stopLoss) && position.stopLoss > 0 ? position.stopLoss : null,
    takeProfit1: Number.isFinite(position.tp1) && position.tp1 > 0 ? position.tp1 : null,
    takeProfit2: Number.isFinite(position.tp2) && position.tp2 > 0 ? position.tp2 : null,
    takeProfit3: Number.isFinite(position.tp3) && position.tp3 > 0 ? position.tp3 : null,
    riskAmountUsd: allocRisk,
    commissionUsd: allocCommission,
    grossPnlUsd: Number(grossPnlUsd.toFixed(2)),
    realizedPnlUsd: netPnlUsd,
    actualRR,
    durationSec,
    durationLabel: formatDuration(durationSec),
    entryReason: position.entryReason || 'DATA UNAVAILABLE',
    setupType: ctx.setupType,
    marketStructureAtEntry: ctx.marketStructureAtEntry,
    liquidityObservations: ctx.liquidityObservations,
    smcIctObservations: ctx.smcIctObservations,
    aiAnalysisAtEntry: ctx.aiAnalysisAtEntry,
    signalId: position.signalId,
    signalTradeCode: position.signalTradeCode,
    closeReason: 'PARTIAL',
    closeReasonDetail: `Partial Close: ${closedVolume} closed, ${remainingVolumeAfterClose} remaining`,
    isPartialClose: true,
    tp1Hit: position.tp1Hit,
    tp2Hit: position.tp2Hit,
    tp3Hit: Boolean(position.tp3Hit),
    outcome,
    hasOriginalMarketContext: ctx.hasOriginalMarketContext,
    hasOriginalAiAnalysis: ctx.hasOriginalAiAnalysis,
    aiReview: buildPendingReview(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const res = saveDemoJournalEntryIdempotent(entry);
  if (res.created) {
    addAuditLog(
      'DEMO_AI_JOURNAL',
      'PARTIAL_JOURNAL_CREATED',
      entry.symbol,
      `${entry.tradeId} (Vol ${closedVolume}) | ${entry.outcome} | P/L ${netPnlUsd >= 0 ? '+' : ''}$${netPnlUsd.toFixed(2)}`
    );
    if (params.triggerAiReview !== false) {
      void generateAiReviewForDemoTrade(entry.tradeId).catch(() => undefined);
    }
  }
  return res;
}
