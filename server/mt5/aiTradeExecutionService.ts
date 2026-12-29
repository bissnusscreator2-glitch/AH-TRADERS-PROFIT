import { findInstrumentMeta, getMarketCandles, getMarketQuote, INSTRUMENTS, resolveMarketSymbol } from '../marketData.ts';
import { pushDiagnosticLog } from '../adminCenterStore.ts';
import {
  executeSignalAsPaperTrade,
  getPaperAccountState,
  updatePaperConfig,
} from '../paperTradingEngine.ts';
import { addAuditLog } from '../store.ts';
import type { Candle, MarketQuote, TradeSignal } from '../../src/types/trading.ts';
import { broadcastTradingOverview } from './chartPositionSyncService.ts';
import { classifyAndLogMt5Error } from './errorLoggingService.ts';
import {
  closeExnessPositionViaBridge,
  executeExnessOrderViaBridge,
  modifyExnessSlTpViaBridge,
  syncExnessSnapshotViaBridge,
} from './exnessAdapter.ts';
import { decryptMt5Secret } from './mt5BridgeService.ts';
import {
  deleteRealAiManagementPlan,
  getAllUserMt5RecordsInternal,
  getBridgeConfigInternal,
  getDemoAiAutoTradeEnabled,
  getRealAiManagementPlan,
  listAllRealAiManagementPlans,
  setDemoAiAutoTradeEnabled,
  setRealAiAutoTradeEnabled,
  updateUserRealSnapshot,
  upsertRealAiManagementPlan,
} from './realAccountDataService.ts';
import { validateOrderRiskAndParams } from './riskValidationService.ts';
import type { StoredRealAiManagementPlan, TradingAccountType } from './types.ts';
import {
  acquireAiExecutionLock,
  reconcileActiveAiSetups,
  recordOrderLifecycleEvent,
  registerAiSetupAtomic,
  releaseAiExecutionLock,
  updateAiSetupStatus,
  type AiSetupSource,
  type UnifiedAiSetupRecord,
} from './aiSetupRegistry.ts';

const executedSignalRealKeys = new Set<string>();
const inFlightManagementLocks = new Set<string>();
const inFlightManualExecutionKeys = new Set<string>();
const lastRealTickEvalByTicket = new Map<string, number>();

export function toggleUserAiAutoTrade(params: {
  traderId: string;
  accountType: TradingAccountType;
  enabled: boolean;
}): { aiAutoTradeEnabled: boolean; note: string } {
  if (params.accountType === 'DEMO') {
    const next = setDemoAiAutoTradeEnabled(params.traderId, params.enabled);
    updatePaperConfig({ mode: next ? 'AUTO_AI' : 'MANUAL' });
    return {
      aiAutoTradeEnabled: next,
      note: next
        ? 'Demo AI Auto Trade ON — validated AI setups will execute automatically on Demo.'
        : 'Demo AI Auto Trade OFF — paused. Existing open Demo positions remain untouched.',
    };
  }

  const next = setRealAiAutoTradeEnabled(params.traderId, params.enabled);
  return {
    aiAutoTradeEnabled: next,
    note: next
      ? 'Real AI Auto Trade ON — validated AI setups with Stop Loss will execute on your verified Exness MT5 Real account.'
      : 'Real AI Auto Trade OFF — paused. Open Real broker positions remain untouched.',
  };
}

export function validateSignalForExecution(signal: TradeSignal): {
  valid: boolean;
  reason?: string;
} {
  if (signal.direction !== 'LONG' && signal.direction !== 'SHORT') {
    return { valid: false, reason: 'Signal direction invalid (must be BUY/LONG or SELL/SHORT).' };
  }
  if (signal.executionStatus && signal.executionStatus !== 'CONFIRMED') {
    return {
      valid: false,
      reason: `Execution status is ${signal.executionStatus} — only CONFIRMED setups may execute.`,
    };
  }
  if (signal.aiStatus && signal.aiStatus !== 'AI_ANALYSIS_SUCCESSFUL') {
    return { valid: false, reason: `AI/Market Data status is ${signal.aiStatus}.` };
  }
  if (
    signal.setupClassification &&
    signal.setupClassification !== 'CONFIRMED BUY' &&
    signal.setupClassification !== 'CONFIRMED SELL'
  ) {
    return {
      valid: false,
      reason: `Setup is classified as ${signal.setupClassification}; only CONFIRMED setups can execute.`,
    };
  }
  if (signal.confirmationStatus !== 'CONFIRMED BUY' && signal.confirmationStatus !== 'CONFIRMED SELL') {
    return {
      valid: false,
      reason: `Waiting for closed-candle confirmation on ${signal.timeframe}.`,
    };
  }
  if (signal.standardizedDecisionReport && signal.standardizedDecisionReport.tradeValidation !== 'PASSED') {
    return {
      valid: false,
      reason: `Trade validation status is ${signal.standardizedDecisionReport.tradeValidation}.`,
    };
  }
  if (!signal.stopLoss || !Number.isFinite(signal.stopLoss) || signal.stopLoss <= 0) {
    return { valid: false, reason: 'INVALID PRICE: Mandatory Stop Loss is missing.' };
  }
  if (signal.entry > 0 && signal.direction === 'LONG' && signal.stopLoss >= signal.entry) {
    return { valid: false, reason: 'INVALID PRICE: BUY Stop Loss must be strictly below entry price.' };
  }
  if (signal.entry > 0 && signal.direction === 'SHORT' && signal.stopLoss <= signal.entry) {
    return { valid: false, reason: 'INVALID PRICE: SELL Stop Loss must be strictly above entry price.' };
  }
  if (!signal.tp1 || !Number.isFinite(signal.tp1) || signal.tp1 <= 0) {
    return { valid: false, reason: 'INVALID PRICE: Valid Take Profit target is missing.' };
  }
  if (signal.entry > 0 && signal.direction === 'LONG' && signal.tp1 <= signal.entry) {
    return { valid: false, reason: 'INVALID PRICE: BUY TP1 must be strictly above entry price.' };
  }
  if (signal.entry > 0 && signal.direction === 'SHORT' && signal.tp1 >= signal.entry) {
    return { valid: false, reason: 'INVALID PRICE: SELL TP1 must be strictly below entry price.' };
  }
  const rep = signal.standardizedDecisionReport;
  if (rep) {
    if (rep.executionStatus && rep.executionStatus !== 'CONFIRMED' && rep.executionStatus !== 'PAPER TRADING') {
      return { valid: false, reason: `Execution blocked: status is ${rep.executionStatus}.` };
    }
    if (rep.finalDecision === 'WAIT' || rep.finalDecision === 'NO TRADE') {
      return { valid: false, reason: `Execution blocked: legacy status ${rep.finalDecision}.` };
    }
    if (rep.blockingReason) {
      return { valid: false, reason: `Blocked: ${rep.blockingReason}` };
    }
  }
  return { valid: true };
}

function registerRealManagementPlanFromSignal(params: {
  traderId: string;
  ticket: string;
  signal: TradeSignal;
  entryPrice: number;
  volume: number;
}): StoredRealAiManagementPlan {
  const nowIso = new Date().toISOString();
  const plan: StoredRealAiManagementPlan = {
    traderId: params.traderId,
    ticket: params.ticket,
    symbol: params.signal.symbol.toUpperCase(),
    timeframe: String(params.signal.timeframe || '15m'),
    direction: params.signal.direction === 'LONG' ? 'BUY' : 'SELL',
    entryPrice: params.entryPrice,
    initialStopLoss: params.signal.stopLoss,
    currentStopLoss: params.signal.stopLoss,
    tp1: params.signal.tp1,
    tp2: params.signal.tp2 > 0 ? params.signal.tp2 : params.signal.tp1,
    tp3: params.signal.tp3 > 0 ? params.signal.tp3 : params.signal.tp2 > 0 ? params.signal.tp2 : params.signal.tp1,
    initialVolume: params.volume,
    tp1Hit: false,
    tp2Hit: false,
    tp3Hit: false,
    extendedProfitMode: false,
    trailingActive: false,
    trailingMode: 'NONE',
    trailingStopPrice: null,
    manualOverrideAt: null,
    signalId: params.signal.id,
    tradeCode: params.signal.tradeCode,
    lastDecisionReason: 'AI Trade Management initialized — monitoring TP1 -> BE, TP2 -> TP1, TP3',
    lastCheckedAt: nowIso,
    updatedAt: nowIso,
  };
  return upsertRealAiManagementPlan(plan);
}

async function executeSignalOnRealAccount(params: {
  rec: ReturnType<typeof getAllUserMt5RecordsInternal>[number];
  signal: TradeSignal;
  source: 'AI_AUTO' | 'MANUAL';
  volumeOverride?: number;
}): Promise<{ executed: boolean; ticket?: string; error?: string }> {
  const { rec, signal, source } = params;
  const cfg = getBridgeConfigInternal();
  if (!cfg.integrationEnabled) {
    return { executed: false, error: 'Live MT5 Bridge integration is disabled by Admin.' };
  }
  if (rec.connectionState !== 'CONNECTED' || !rec.snapshot) {
    return { executed: false, error: 'Real Exness MT5 account is not connected.' };
  }
  const password = decryptMt5Secret(rec.passwordEnc);
  if (!password) {
    return { executed: false, error: 'Real Exness MT5 credentials missing.' };
  }

  const direction = signal.direction === 'LONG' ? 'BUY' : 'SELL';
  if (source === 'AI_AUTO') {
    const dedupKey = `${rec.traderId}:${signal.id}`;
    if (executedSignalRealKeys.has(dedupKey)) {
      return { executed: false, error: 'Signal already executed on Real account.' };
    }
    const hasExistingAiSameDir = rec.snapshot.openPositions.some(
      (p) => p.symbol === signal.symbol && p.direction === direction && p.source === 'AI_AUTO'
    );
    if (hasExistingAiSameDir) {
      return { executed: false, error: `Open AI ${direction} position already exists on ${signal.symbol}.` };
    }
  }

  const quote = await getMarketQuote(signal.symbol).catch(() => null);
  const lotSize =
    params.volumeOverride && Number.isFinite(params.volumeOverride) && params.volumeOverride > 0
      ? Number(params.volumeOverride)
      : 0.01;

  try {
    const validated = validateOrderRiskAndParams({
      traderId: rec.traderId,
      accountType: 'REAL',
      symbol: signal.symbol,
      orderKind: 'MARKET',
      direction,
      volume: lotSize,
      stopLoss: signal.stopLoss,
      takeProfit: signal.tp1 > 0 ? signal.tp1 : null,
      source: source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
      quote,
      realSnapshot: rec.snapshot,
      idempotencyKey: `ai-${source}-${signal.id}`,
    });

    const beforeTickets = new Set(rec.snapshot.openPositions.map((p) => p.ticket));
    const res = await executeExnessOrderViaBridge({
      bridgeConfig: cfg,
      order: {
        accountId: rec.login,
        server: rec.server,
        password,
        symbol: validated.symbol,
        orderKind: 'MARKET',
        direction,
        volume: validated.volume,
        stopLoss: validated.stopLoss,
        takeProfit: signal.tp3 > 0 ? signal.tp3 : validated.takeProfit,
        source: source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
        comment: `AH_AI_${signal.tradeCode || signal.id.slice(0, 6)}`,
      },
    });

    if (source === 'AI_AUTO') {
      executedSignalRealKeys.add(`${rec.traderId}:${signal.id}`);
    }

    const latestSnap =
      res.snapshot ||
      (await syncExnessSnapshotViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
      }));
    updateUserRealSnapshot(rec.traderId, latestSnap);

    const matchedPos =
      (res.ticket ? latestSnap.openPositions.find((p) => p.ticket === res.ticket) : undefined) ||
      latestSnap.openPositions.find((p) => !beforeTickets.has(p.ticket) && p.symbol === validated.symbol);
    const ticket = res.ticket || matchedPos?.ticket;
    if (ticket) {
      registerRealManagementPlanFromSignal({
        traderId: rec.traderId,
        ticket,
        signal,
        entryPrice: matchedPos?.entryPrice || signal.entry,
        volume: matchedPos?.volume || validated.volume,
      });
    }

    addAuditLog(
      rec.ahUid,
      source === 'AI_AUTO' ? 'REAL_AI_AUTO_ORDER' : 'REAL_AI_MANUAL_EXECUTE',
      validated.symbol,
      `${signal.tradeCode} ${direction} ${validated.volume} (Ticket: ${ticket || 'OK'})`
    );
    broadcastTradingOverview(rec.traderId, validated.symbol);
    return { executed: true, ticket };
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: `aiExecuteReal(${signal.tradeCode} ${signal.symbol})`,
      err,
      traderId: rec.traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: '/api/ai/analyze',
      fallbackState: 'BROKER_REJECTED_ORDER',
    });
    return { executed: false, error: classified.message };
  }
}

export async function processConfirmedSignalForAiAutoTrade(
  signal: TradeSignal,
  triggerTraderId?: string,
  preferredAccountType?: TradingAccountType,
  setupSource: AiSetupSource = 'CHART_AI'
): Promise<{
  demoExecuted: boolean;
  realExecutedCount: number;
  executed: boolean;
  accountType: TradingAccountType;
  statusBadge: 'AUTO_EXECUTED' | 'WAITING_MANUAL' | 'BLOCKED' | 'SKIPPED' | 'CONFLICT_BLOCKED';
  reason: string;
  setup?: UnifiedAiSetupRecord;
  existingSetup?: UnifiedAiSetupRecord;
  brokerOrderId?: string | null;
}> {
  let demoExecuted = false;
  let realExecutedCount = 0;

  recordOrderLifecycleEvent({
    internalOrderId: signal.id,
    userId: triggerTraderId || 'SYSTEM',
    accountType: preferredAccountType || 'DEMO',
    symbol: String(signal.symbol || '').toUpperCase(),
    source: setupSource,
    eventType: 'SIGNAL_CREATED',
    detail: `AI signal ${signal.tradeCode} (${signal.direction === 'LONG' ? 'BUY' : 'SELL'} ${signal.symbol} ${signal.timeframe}) received`,
  });
  recordOrderLifecycleEvent({
    internalOrderId: signal.id,
    userId: triggerTraderId || 'SYSTEM',
    accountType: preferredAccountType || 'DEMO',
    symbol: String(signal.symbol || '').toUpperCase(),
    source: setupSource,
    eventType: 'VALIDATION_STARTED',
    detail: `Validating ${signal.tradeCode} for execution`,
  });

  const gate = validateSignalForExecution(signal);
  if (!gate.valid) {
    const reason = gate.reason || 'Validation conditions not met.';
    recordOrderLifecycleEvent({
      internalOrderId: signal.id,
      userId: triggerTraderId || 'SYSTEM',
      accountType: preferredAccountType || 'DEMO',
      symbol: String(signal.symbol || '').toUpperCase(),
      source: setupSource,
      eventType: 'VALIDATION_REJECTED',
      detail: reason,
    });
    pushDiagnosticLog('SERVER', 'WARN', `AI Signal Rejected (${signal.symbol}): ${reason}`, signal.tradeCode);
    return {
      demoExecuted: false,
      realExecutedCount: 0,
      executed: false,
      accountType: preferredAccountType || 'DEMO',
      statusBadge: 'BLOCKED',
      reason,
    };
  }

  recordOrderLifecycleEvent({
    internalOrderId: signal.id,
    userId: triggerTraderId || 'SYSTEM',
    accountType: preferredAccountType || 'DEMO',
    symbol: String(signal.symbol || '').toUpperCase(),
    source: setupSource,
    eventType: 'VALIDATION_PASSED',
    detail: `Signal ${signal.tradeCode} passed execution validation`,
  });

  // Strictly route to the active account when explicitly specified from Chart AI or Chatbox AI
  if (preferredAccountType && triggerTraderId) {
    const cleanSym = signal.symbol.toUpperCase();

    // Reconcile registry against actually open Demo/Real positions first so closed trades free the slot
    if (preferredAccountType === 'DEMO') {
      const openIds = new Set(getPaperAccountState().openPositions.map((p) => p.id));
      reconcileActiveAiSetups({
        userId: triggerTraderId,
        accountType: 'DEMO',
        openPositionIdsOrTickets: openIds,
      });
    } else {
      const rec = getAllUserMt5RecordsInternal().find((r) => r.traderId === triggerTraderId);
      const openTickets = new Set((rec?.snapshot?.openPositions || []).map((p) => p.ticket));
      reconcileActiveAiSetups({
        userId: triggerTraderId,
        accountType: 'REAL',
        openPositionIdsOrTickets: openTickets,
      });
    }

    if (!acquireAiExecutionLock(triggerTraderId, preferredAccountType, cleanSym)) {
      return {
        demoExecuted: false,
        realExecutedCount: 0,
        executed: false,
        accountType: preferredAccountType,
        statusBadge: 'CONFLICT_BLOCKED',
        reason: `EXISTING AI SETUP ACTIVE — execution already in progress on ${cleanSym}.`,
      };
    }

    try {
      const reg = registerAiSetupAtomic({
        userId: triggerTraderId,
        accountType: preferredAccountType,
        symbol: cleanSym,
        timeframe: String(signal.timeframe || '15m'),
        source: setupSource,
        signalId: signal.id,
        tradeCode: signal.tradeCode,
        direction: signal.direction === 'LONG' ? 'BUY' : 'SELL',
        entry: signal.entry,
        stopLoss: signal.stopLoss,
        tp1: signal.tp1,
        tp2: signal.tp2 || signal.tp1,
        tp3: signal.tp3 || signal.tp2 || signal.tp1,
        confidence: signal.confidenceScore ?? 0,
      });

      if (!reg.allowed) {
        return {
          demoExecuted: false,
          realExecutedCount: 0,
          executed: false,
          accountType: preferredAccountType,
          statusBadge: 'CONFLICT_BLOCKED',
          reason: reg.reason || 'EXISTING AI SETUP ACTIVE',
          existingSetup: reg.existingSetup,
        };
      }

      if (preferredAccountType === 'DEMO') {
        const enabled = getDemoAiAutoTradeEnabled(triggerTraderId) || getPaperAccountState().config.mode === 'AUTO_AI';
        if (!enabled) {
          return {
            demoExecuted: false,
            realExecutedCount: 0,
            executed: false,
            accountType: 'DEMO',
            statusBadge: 'WAITING_MANUAL',
            reason: `AUTO MODE DISABLED — MANUAL CONFIRMATION REQUIRED (${reg.setup.setupId}). Enable AI Auto Trade or click Execute Trade to place on Demo.`,
            setup: reg.setup,
          };
        }

        recordOrderLifecycleEvent({
          internalOrderId: reg.setup.setupId,
          userId: triggerTraderId,
          accountType: 'DEMO',
          symbol: cleanSym,
          source: setupSource,
          eventType: 'ORDER_SUBMITTED',
          detail: `${setupSource} ${reg.setup.direction} submitted on Demo (${signal.tradeCode})`,
        });

        try {
          const res = await executeSignalAsPaperTrade(signal, 'AI_AUTO');
          if (res.position) {
            updateAiSetupStatus(reg.setup.setupId, {
              executionStatus: 'EXECUTED',
              brokerOrderId: res.position.id,
              statusNote: `Auto-executed ${reg.setup.direction} on Demo (${res.position.id.slice(0, 8)})`,
            });
            recordOrderLifecycleEvent({
              internalOrderId: reg.setup.setupId,
              brokerOrderId: res.position.id,
              userId: triggerTraderId,
              accountType: 'DEMO',
              symbol: cleanSym,
              source: setupSource,
              eventType: 'POSITION_OPENED',
              detail: `Position opened on Demo @ ${res.position.entryPrice}`,
            });
            broadcastTradingOverview(triggerTraderId, signal.symbol);
            return {
              demoExecuted: true,
              realExecutedCount: 0,
              executed: true,
              accountType: 'DEMO',
              statusBadge: 'AUTO_EXECUTED',
              reason: `Executed ${reg.setup.direction} ${cleanSym} automatically on Demo (Setup ${reg.setup.setupId}).`,
              setup: reg.setup,
              brokerOrderId: res.position.id,
            };
          }
          updateAiSetupStatus(reg.setup.setupId, {
            executionStatus: 'REJECTED',
            statusNote: res.skippedReason || 'Skipped by Demo execution risk gate.',
          });
          recordOrderLifecycleEvent({
            internalOrderId: reg.setup.setupId,
            userId: triggerTraderId,
            accountType: 'DEMO',
            symbol: cleanSym,
            source: setupSource,
            eventType: 'ORDER_REJECTED',
            detail: res.skippedReason || 'Skipped by Demo execution risk gate.',
          });
          return {
            demoExecuted: false,
            realExecutedCount: 0,
            executed: false,
            accountType: 'DEMO',
            statusBadge: 'SKIPPED',
            reason: res.skippedReason || 'Skipped by Demo execution risk gate.',
            setup: reg.setup,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Demo auto execution skipped.';
          updateAiSetupStatus(reg.setup.setupId, { executionStatus: 'REJECTED', statusNote: msg });
          recordOrderLifecycleEvent({
            internalOrderId: reg.setup.setupId,
            userId: triggerTraderId,
            accountType: 'DEMO',
            symbol: cleanSym,
            source: setupSource,
            eventType: 'ORDER_REJECTED',
            detail: msg,
          });
          pushDiagnosticLog('SERVER', 'ERROR', `Demo Auto Execution Failed (${cleanSym}): ${msg}`, signal.tradeCode);
          return {
            demoExecuted: false,
            realExecutedCount: 0,
            executed: false,
            accountType: 'DEMO',
            statusBadge: 'SKIPPED',
            reason: msg,
            setup: reg.setup,
          };
        }
      }

      // preferredAccountType === 'REAL'
      const rec = getAllUserMt5RecordsInternal().find((r) => r.traderId === triggerTraderId);
      if (!rec || rec.connectionState !== 'CONNECTED' || !rec.snapshot) {
        updateAiSetupStatus(reg.setup.setupId, {
          executionStatus: 'REJECTED',
          statusNote: 'Real Exness MT5 account is not connected.',
        });
        return {
          demoExecuted: false,
          realExecutedCount: 0,
          executed: false,
          accountType: 'REAL',
          statusBadge: 'BLOCKED',
          reason: 'Real Exness MT5 account is not connected.',
          setup: reg.setup,
        };
      }
      if (!rec.aiAutoTradeEnabled) {
        return {
          demoExecuted: false,
          realExecutedCount: 0,
          executed: false,
          accountType: 'REAL',
          statusBadge: 'WAITING_MANUAL',
          reason: `AUTO MODE DISABLED — MANUAL CONFIRMATION REQUIRED (${reg.setup.setupId}). Enable Real AI Auto Trade or click Execute Trade to place on Real MT5.`,
          setup: reg.setup,
        };
      }

      recordOrderLifecycleEvent({
        internalOrderId: reg.setup.setupId,
        userId: triggerTraderId,
        accountType: 'REAL',
        symbol: cleanSym,
        source: setupSource,
        eventType: 'ORDER_SUBMITTED',
        detail: `${setupSource} ${reg.setup.direction} submitted to Real Exness MT5 (${signal.tradeCode})`,
      });

      const realRes = await executeSignalOnRealAccount({ rec, signal, source: 'AI_AUTO' });
      if (realRes.executed) {
        updateAiSetupStatus(reg.setup.setupId, {
          executionStatus: 'EXECUTED',
          brokerOrderId: realRes.ticket || null,
          statusNote: `Auto-executed on Real Exness MT5 (Ticket ${realRes.ticket || 'Confirmed'})`,
        });
        recordOrderLifecycleEvent({
          internalOrderId: reg.setup.setupId,
          brokerOrderId: realRes.ticket || null,
          userId: triggerTraderId,
          accountType: 'REAL',
          symbol: cleanSym,
          source: setupSource,
          eventType: 'POSITION_OPENED',
          detail: `Real position opened (Ticket ${realRes.ticket || 'Confirmed'})`,
        });
      } else {
        updateAiSetupStatus(reg.setup.setupId, {
          executionStatus: 'REJECTED',
          statusNote: realRes.error || 'Real broker rejected execution.',
        });
        recordOrderLifecycleEvent({
          internalOrderId: reg.setup.setupId,
          userId: triggerTraderId,
          accountType: 'REAL',
          symbol: cleanSym,
          source: setupSource,
          eventType: 'ORDER_REJECTED',
          detail: realRes.error || 'Real broker rejected execution.',
        });
      }
      return {
        demoExecuted: false,
        realExecutedCount: realRes.executed ? 1 : 0,
        executed: realRes.executed,
        accountType: 'REAL',
        statusBadge: realRes.executed ? 'AUTO_EXECUTED' : 'SKIPPED',
        reason: realRes.executed
          ? `Executed ${reg.setup.direction} ${cleanSym} automatically on Real Exness MT5 (Ticket ${realRes.ticket || 'Confirmed'}).`
          : realRes.error || 'Real MT5 auto execution skipped.',
        setup: reg.setup,
        brokerOrderId: realRes.ticket || null,
      };
    } finally {
      releaseAiExecutionLock(triggerTraderId, preferredAccountType, cleanSym);
    }
  }

  // Dual-subscriber broadcast evaluation (background analyzer)
  try {
    const demoAuto =
      (triggerTraderId ? getDemoAiAutoTradeEnabled(triggerTraderId) : false) ||
      getPaperAccountState().config.mode === 'AUTO_AI';
    if (demoAuto) {
      const demoRes = await executeSignalAsPaperTrade(signal, 'AI_AUTO');
      if (demoRes.position) {
        demoExecuted = true;
        if (triggerTraderId) broadcastTradingOverview(triggerTraderId, signal.symbol);
      }
    }
  } catch {
    // isolated from Real accounts
  }

  const cfg = getBridgeConfigInternal();
  if (cfg.integrationEnabled) {
    const candidates = getAllUserMt5RecordsInternal().filter(
      (rec) =>
        rec.connectionState === 'CONNECTED' &&
        rec.aiAutoTradeEnabled === true &&
        rec.snapshot !== null &&
        (!triggerTraderId || rec.traderId === triggerTraderId)
    );
    for (const rec of candidates) {
      const realRes = await executeSignalOnRealAccount({ rec, signal, source: 'AI_AUTO' });
      if (realRes.executed) realExecutedCount += 1;
    }
  }

  const executed = demoExecuted || realExecutedCount > 0;
  return {
    demoExecuted,
    realExecutedCount,
    executed,
    accountType: realExecutedCount > 0 ? 'REAL' : 'DEMO',
    statusBadge: executed ? 'AUTO_EXECUTED' : 'WAITING_MANUAL',
    reason: executed ? 'AI Auto Trade executed confirmed setup.' : 'Signal evaluated without auto execution.',
  };
}

export async function executeValidatedAiSetupManually(params: {
  traderId: string;
  accountType: TradingAccountType;
  signal: TradeSignal;
  volume?: number;
}): Promise<{ executed: boolean; message: string; ticket?: string }> {
  const gate = validateSignalForExecution(params.signal);
  if (!gate.valid) {
    throw new Error(gate.reason || 'Setup cannot be executed because trade validation did not pass.');
  }

  const lockKey = `${params.traderId}:${params.accountType}:${params.signal.id}`;
  if (inFlightManualExecutionKeys.has(lockKey)) {
    throw new Error('This AI setup is already being executed. Please wait.');
  }
  inFlightManualExecutionKeys.add(lockKey);

  try {
    if (params.accountType === 'DEMO') {
      const res = await executeSignalAsPaperTrade(params.signal, 'AI_MANUAL_IMPORT');
      if (!res.position) {
        throw new Error(res.skippedReason || 'Unable to execute Demo setup.');
      }
      // Keep unified AI setup registry synchronized with manual DEMO execution
      const cleanSym = res.position.symbol.toUpperCase();
      const reg = registerAiSetupAtomic({
        userId: params.traderId,
        accountType: 'DEMO',
        symbol: cleanSym,
        timeframe: String(params.signal.timeframe || '15m'),
        source: 'CHART_AI',
        signalId: params.signal.id,
        tradeCode: params.signal.tradeCode,
        direction: params.signal.direction === 'LONG' ? 'BUY' : 'SELL',
        entry: res.position.entryPrice,
        stopLoss: res.position.stopLoss,
        tp1: res.position.tp1,
        tp2: res.position.tp2 || res.position.tp1,
        tp3: res.position.tp3 || res.position.tp2 || res.position.tp1,
        confidence: params.signal.confidenceScore ?? 0,
      });
      if (reg.allowed && reg.setup) {
        updateAiSetupStatus(reg.setup.setupId, {
          executionStatus: 'EXECUTED',
          brokerOrderId: res.position.id,
          statusNote: `Manually executed on Demo (${res.position.id.slice(0, 8)})`,
        });
      }
      broadcastTradingOverview(params.traderId, res.position.symbol);
      return {
        executed: true,
        message: `Executed ${params.signal.direction} ${res.position.symbol} on Demo Account.`,
        ticket: res.position.id.slice(0, 8).toUpperCase(),
      };
    }

    const rec = getAllUserMt5RecordsInternal().find((r) => r.traderId === params.traderId);
    if (!rec) {
      throw new Error('Real Exness MT5 account is not connected.');
    }
    const realRes = await executeSignalOnRealAccount({
      rec,
      signal: params.signal,
      source: 'MANUAL',
      volumeOverride: params.volume,
    });
    if (!realRes.executed) {
      throw new Error(realRes.error || 'Real broker rejected execution.');
    }
    return {
      executed: true,
      message: `Executed ${params.signal.direction} ${params.signal.symbol} on Real Exness MT5 (Ticket ${realRes.ticket || 'Confirmed'}).`,
      ticket: realRes.ticket,
    };
  } finally {
    inFlightManualExecutionKeys.delete(lockKey);
  }
}

async function evaluateRealContinuation(
  plan: StoredRealAiManagementPlan,
  currentPrice: number,
  decimals: number
): Promise<{
  approved: boolean;
  mode: 'NONE' | 'ATR' | 'SWING' | 'STRUCTURE' | 'VOLATILITY';
  protectiveSl: number | null;
  reason: string;
}> {
  try {
    const candleRes = await getMarketCandles(plan.symbol, plan.timeframe || '15m', 40);
    const candles = candleRes?.candles || [];
    if (!candles || candles.length < 18) {
      return {
        approved: false,
        mode: 'NONE',
        protectiveSl: null,
        reason: 'Insufficient live candles for TP3 continuation verification — closing at TP3.',
      };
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
    const smaFast = recent.slice(-8).reduce((s: number, c: Candle) => s + c.close, 0) / Math.min(8, recent.length);
    const smaSlow = recent.reduce((s: number, c: Candle) => s + c.close, 0) / recent.length;

    if (plan.direction === 'BUY') {
      const swingLow = Math.min(...prev3.map((c: Candle) => c.low));
      const atrTrail = Number((last.close - atr * 1.15).toFixed(decimals));
      const candidateSl = Number(Math.max(plan.tp2 || plan.tp1, Math.min(atrTrail, swingLow)).toFixed(decimals));
      const strong =
        last.close > prev.close &&
        last.close > smaFast &&
        smaFast > smaSlow &&
        atr > 0 &&
        candidateSl > plan.entryPrice &&
        candidateSl >= plan.tp1 &&
        candidateSl < currentPrice;
      return {
        approved: strong,
        mode: strong ? 'ATR' : 'NONE',
        protectiveSl: strong ? candidateSl : null,
        reason: strong
          ? `Extended Profit confirmed: bullish momentum above EMA stack, protective SL @ ${candidateSl}`
          : 'TP3 momentum weakened — securing full TP3 close.',
      };
    }

    const swingHigh = Math.max(...prev3.map((c) => c.high));
    const atrTrail = Number((last.close + atr * 1.15).toFixed(decimals));
    const candidateSl = Number(Math.min(plan.tp2 || plan.tp1, Math.max(atrTrail, swingHigh)).toFixed(decimals));
    const strong =
      last.close < prev.close &&
      last.close < smaFast &&
      smaFast < smaSlow &&
      atr > 0 &&
      candidateSl < plan.entryPrice &&
      candidateSl <= plan.tp1 &&
      candidateSl > currentPrice;
    return {
      approved: strong,
      mode: strong ? 'ATR' : 'NONE',
      protectiveSl: strong ? candidateSl : null,
      reason: strong
        ? `Extended Profit confirmed: bearish momentum below EMA stack, protective SL @ ${candidateSl}`
        : 'TP3 momentum weakened — securing full TP3 close.',
    };
  } catch {
    return {
      approved: false,
      mode: 'NONE',
      protectiveSl: null,
      reason: 'Live continuation check unavailable — securing full TP3 close.',
    };
  }
}

export async function processRealAiTradeManagementQuotes(quotes: MarketQuote[]): Promise<void> {
  const cfg = getBridgeConfigInternal();
  if (!cfg.integrationEnabled) return;
  const plans = listAllRealAiManagementPlans();
  if (plans.length === 0) return;

  const quoteMap = new Map<string, MarketQuote>();
  for (const q of quotes) {
    if (q.price > 0) quoteMap.set(q.symbol.toUpperCase(), q);
  }

  for (const plan of plans) {
    const lockKey = `${plan.traderId}:${plan.ticket}`;
    if (inFlightManagementLocks.has(lockKey)) continue;
    const lastEval = lastRealTickEvalByTicket.get(lockKey) ?? 0;
    if (Date.now() - lastEval < 1800) continue;

    const q = quoteMap.get(plan.symbol);
    if (!q || q.price <= 0) continue;

    const rec = getAllUserMt5RecordsInternal().find((r) => r.traderId === plan.traderId);
    if (!rec || rec.connectionState !== 'CONNECTED' || !rec.snapshot) continue;

    const openPos = rec.snapshot.openPositions.find((p) => p.ticket === plan.ticket);
    if (!openPos) {
      deleteRealAiManagementPlan(plan.traderId, plan.ticket);
      continue;
    }

    if (plan.manualOverrideAt) continue;

    const password = decryptMt5Secret(rec.passwordEnc);
    if (!password) continue;

    const inst =
      findInstrumentMeta(resolveMarketSymbol(plan.symbol)) ||
      findInstrumentMeta(plan.symbol) ||
      INSTRUMENTS.find((i) => i.symbol === plan.symbol);
    const decimals = inst?.decimals ?? 4;
    const execExitPrice =
      plan.direction === 'BUY'
        ? q.bid > 0
          ? q.bid
          : q.price
        : q.ask > 0
        ? q.ask
        : q.price;

    lastRealTickEvalByTicket.set(lockKey, Date.now());
    inFlightManagementLocks.add(lockKey);

    try {
      const freshPlan = getRealAiManagementPlan(plan.traderId, plan.ticket) || plan;
      if (freshPlan.manualOverrideAt) continue;

      const curSl = openPos.stopLoss ?? freshPlan.currentStopLoss;
      const isBuy = freshPlan.direction === 'BUY';
      const nowIso = new Date().toISOString();

      // TP1 -> Move SL to Break Even (Entry)
      if (!freshPlan.tp1Hit && freshPlan.tp1 > 0 && ((isBuy && execExitPrice >= freshPlan.tp1) || (!isBuy && execExitPrice <= freshPlan.tp1))) {
        const targetSl = Number(freshPlan.entryPrice.toFixed(decimals));
        const shouldMove =
          (isBuy && (curSl === null || curSl < targetSl) && targetSl < execExitPrice) ||
          (!isBuy && (curSl === null || curSl > targetSl) && targetSl > execExitPrice);

        if (shouldMove) {
          const modRes = await modifyExnessSlTpViaBridge({
            bridgeConfig: cfg,
            login: rec.login,
            server: rec.server,
            password,
            ticket: freshPlan.ticket,
            stopLoss: targetSl,
            takeProfit: openPos.takeProfit ?? freshPlan.tp3 ?? freshPlan.tp1,
          });
          if (modRes.snapshot) updateUserRealSnapshot(rec.traderId, modRes.snapshot);
        }

        upsertRealAiManagementPlan({
          ...freshPlan,
          tp1Hit: true,
          currentStopLoss: shouldMove ? targetSl : curSl,
          lastDecisionReason: 'TP1 confirmed -> SL moved to Break Even',
          lastCheckedAt: nowIso,
          updatedAt: nowIso,
        });
        addAuditLog(rec.ahUid, 'REAL_AI_TP1_BE', freshPlan.symbol, `Ticket ${freshPlan.ticket}: SL -> ${targetSl}`);
        broadcastTradingOverview(rec.traderId, freshPlan.symbol);
        continue;
      }

      // TP2 -> Move SL to TP1
      if (
        freshPlan.tp1Hit &&
        !freshPlan.tp2Hit &&
        freshPlan.tp2 > 0 &&
        ((isBuy && execExitPrice >= freshPlan.tp2) || (!isBuy && execExitPrice <= freshPlan.tp2))
      ) {
        const targetSl = Number(freshPlan.tp1.toFixed(decimals));
        const shouldMove =
          (isBuy && (curSl === null || curSl < targetSl) && targetSl < execExitPrice) ||
          (!isBuy && (curSl === null || curSl > targetSl) && targetSl > execExitPrice);

        if (shouldMove) {
          const modRes = await modifyExnessSlTpViaBridge({
            bridgeConfig: cfg,
            login: rec.login,
            server: rec.server,
            password,
            ticket: freshPlan.ticket,
            stopLoss: targetSl,
            takeProfit: openPos.takeProfit ?? freshPlan.tp3 ?? freshPlan.tp2,
          });
          if (modRes.snapshot) updateUserRealSnapshot(rec.traderId, modRes.snapshot);
        }

        upsertRealAiManagementPlan({
          ...freshPlan,
          tp2Hit: true,
          currentStopLoss: shouldMove ? targetSl : curSl,
          lastDecisionReason: `TP2 confirmed -> SL moved to TP1 (${targetSl})`,
          lastCheckedAt: nowIso,
          updatedAt: nowIso,
        });
        addAuditLog(rec.ahUid, 'REAL_AI_TP2_SL_TP1', freshPlan.symbol, `Ticket ${freshPlan.ticket}: SL -> TP1 (${targetSl})`);
        broadcastTradingOverview(rec.traderId, freshPlan.symbol);
        continue;
      }

      // TP3 -> Default Close OR Verified Extended Profit Protection Mode
      if (
        freshPlan.tp2Hit &&
        !freshPlan.tp3Hit &&
        freshPlan.tp3 > 0 &&
        ((isBuy && execExitPrice >= freshPlan.tp3) || (!isBuy && execExitPrice <= freshPlan.tp3))
      ) {
        const cont = await evaluateRealContinuation(freshPlan, execExitPrice, decimals);
        if (cont.approved && cont.protectiveSl !== null) {
          const nextTrailSl = cont.protectiveSl;
          const strictImprove =
            (isBuy && (curSl === null || nextTrailSl > curSl) && nextTrailSl > freshPlan.entryPrice && nextTrailSl < execExitPrice) ||
            (!isBuy && (curSl === null || nextTrailSl < curSl) && nextTrailSl < freshPlan.entryPrice && nextTrailSl > execExitPrice);

          if (strictImprove) {
            const modRes = await modifyExnessSlTpViaBridge({
              bridgeConfig: cfg,
              login: rec.login,
              server: rec.server,
              password,
              ticket: freshPlan.ticket,
              stopLoss: nextTrailSl,
              takeProfit: null,
            });
            if (modRes.snapshot) updateUserRealSnapshot(rec.traderId, modRes.snapshot);

            upsertRealAiManagementPlan({
              ...freshPlan,
              tp3Hit: true,
              extendedProfitMode: true,
              trailingActive: true,
              trailingMode: cont.mode,
              trailingStopPrice: nextTrailSl,
              currentStopLoss: nextTrailSl,
              lastDecisionReason: cont.reason,
              lastCheckedAt: nowIso,
              updatedAt: nowIso,
            });
            addAuditLog(
              rec.ahUid,
              'REAL_AI_EXTENDED_PROFIT',
              freshPlan.symbol,
              `Ticket ${freshPlan.ticket}: TP3 passed -> Protective Trailing SL @ ${nextTrailSl}`
            );
            broadcastTradingOverview(rec.traderId, freshPlan.symbol);
            continue;
          }
        }

        const closeRes = await closeExnessPositionViaBridge({
          bridgeConfig: cfg,
          login: rec.login,
          server: rec.server,
          password,
          ticket: freshPlan.ticket,
        });
        if (closeRes.snapshot) updateUserRealSnapshot(rec.traderId, closeRes.snapshot);
        deleteRealAiManagementPlan(freshPlan.traderId, freshPlan.ticket);
        addAuditLog(
          rec.ahUid,
          'REAL_AI_TP3_CLOSED',
          freshPlan.symbol,
          `Ticket ${freshPlan.ticket} closed at TP3 (${freshPlan.tp3})`
        );
        broadcastTradingOverview(rec.traderId, freshPlan.symbol);
        continue;
      }

      // Extended Profit Mode: monotonic trailing tightening & invalidation exit
      if (freshPlan.extendedProfitMode && freshPlan.trailingActive) {
        const cont = await evaluateRealContinuation(freshPlan, execExitPrice, decimals);
        if (!cont.approved) {
          const closeRes = await closeExnessPositionViaBridge({
            bridgeConfig: cfg,
            login: rec.login,
            server: rec.server,
            password,
            ticket: freshPlan.ticket,
          });
          if (closeRes.snapshot) updateUserRealSnapshot(rec.traderId, closeRes.snapshot);
          deleteRealAiManagementPlan(freshPlan.traderId, freshPlan.ticket);
          addAuditLog(
            rec.ahUid,
            'REAL_AI_EXTENDED_EXIT',
            freshPlan.symbol,
            `Ticket ${freshPlan.ticket} closed — continuation weakened`
          );
          broadcastTradingOverview(rec.traderId, freshPlan.symbol);
          continue;
        }
        if (cont.protectiveSl !== null) {
          const curTrail = freshPlan.trailingStopPrice ?? curSl;
          const strictTighter =
            (isBuy && (curTrail === null || cont.protectiveSl > curTrail) && cont.protectiveSl < execExitPrice) ||
            (!isBuy && (curTrail === null || cont.protectiveSl < curTrail) && cont.protectiveSl > execExitPrice);
          if (strictTighter) {
            const modRes = await modifyExnessSlTpViaBridge({
              bridgeConfig: cfg,
              login: rec.login,
              server: rec.server,
              password,
              ticket: freshPlan.ticket,
              stopLoss: cont.protectiveSl,
              takeProfit: null,
            });
            if (modRes.snapshot) updateUserRealSnapshot(rec.traderId, modRes.snapshot);
            upsertRealAiManagementPlan({
              ...freshPlan,
              trailingStopPrice: cont.protectiveSl,
              currentStopLoss: cont.protectiveSl,
              lastDecisionReason: `Trailing SL tightened -> ${cont.protectiveSl}`,
              lastCheckedAt: nowIso,
              updatedAt: nowIso,
            });
            broadcastTradingOverview(rec.traderId, freshPlan.symbol);
          }
        }
      }
    } catch {
      // keep existing state cleanly without duplicate transitions on transient bridge errors
    } finally {
      inFlightManagementLocks.delete(lockKey);
    }
  }
}
