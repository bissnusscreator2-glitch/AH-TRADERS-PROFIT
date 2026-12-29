import { getMarketQuote } from '../marketData.ts';
import { getPaperAccountState } from '../paperTradingEngine.ts';
import { addAuditLog, getOrAssignAhUid } from '../store.ts';
import { recordOrderLifecycleEvent } from './aiSetupRegistry.ts';
import { broadcastTradingOverview, buildTradingOverviewForUser } from './chartPositionSyncService.ts';
import {
  cancelDemoPendingById,
  closeDemoPositionById,
  getDemoAccountSnapshot,
  modifyDemoPendingById,
  modifyDemoPositionSlTp,
  partialCloseDemoPositionById,
  placeDemoOrder,
} from './demoTradingAdapter.ts';
import { classifyAndLogMt5Error } from './errorLoggingService.ts';
import {
  cancelExnessPendingViaBridge,
  closeExnessPositionViaBridge,
  executeExnessOrderViaBridge,
  modifyExnessPendingViaBridge,
  modifyExnessSlTpViaBridge,
  partialCloseExnessViaBridge,
  syncExnessSnapshotViaBridge,
} from './exnessAdapter.ts';
import { decryptMt5Secret } from './mt5BridgeService.ts';
import {
  deleteRealAiManagementPlan,
  getBridgeConfigInternal,
  getRealAiManagementPlan,
  getUserMt5RecordInternal,
  updateUserRealSnapshot,
  upsertRealAiManagementPlan,
} from './realAccountDataService.ts';
import { validateOrderRiskAndParams } from './riskValidationService.ts';
import type {
  OrderDirection,
  OrderExecutionKind,
  TradingAccountType,
  TradingOverviewResponse,
} from './types.ts';

function assertRealReady(traderId: string) {
  const cfg = getBridgeConfigInternal();
  if (!cfg.integrationEnabled) {
    throw new Error('This feature is coming soon. Live Account integration is disabled by Admin.');
  }
  const rec = getUserMt5RecordInternal(traderId);
  if (!rec || rec.connectionState !== 'CONNECTED' || !rec.snapshot) {
    throw new Error(
      rec?.lastError ||
        'Real Exness MT5 account is not connected. Connect and verify your Real account first.'
    );
  }
  const password = decryptMt5Secret(rec.passwordEnc);
  if (!password) {
    throw new Error('Stored Real account password missing. Reconnect your Exness MT5 Real account.');
  }
  return { cfg, rec, password };
}

export async function executeUserOrder(params: {
  traderId: string;
  accountType: TradingAccountType;
  symbol: string;
  orderKind: OrderExecutionKind;
  direction: OrderDirection;
  volume: number;
  entryPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  expiresAt?: string | null;
  source: 'MANUAL' | 'ON_TAP';
  idempotencyKey?: string;
}): Promise<{ overview: TradingOverviewResponse; message: string }> {
  const quote = await getMarketQuote(params.symbol).catch(() => null);

  if (params.accountType === 'DEMO') {
    const demoSnap = getDemoAccountSnapshot();
    const validated = validateOrderRiskAndParams({
      traderId: params.traderId,
      accountType: 'DEMO',
      symbol: params.symbol,
      orderKind: params.orderKind,
      direction: params.direction,
      volume: params.volume,
      entryPrice: params.entryPrice,
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
      source: params.source,
      quote,
      demoFreeMargin: demoSnap.freeMargin,
      idempotencyKey: params.idempotencyKey,
    });

    await placeDemoOrder({
      symbol: validated.symbol,
      orderKind: params.orderKind,
      direction:
        params.orderKind === 'BUY_LIMIT' || params.orderKind === 'BUY_STOP'
          ? 'BUY'
          : params.orderKind === 'SELL_LIMIT' || params.orderKind === 'SELL_STOP'
          ? 'SELL'
          : params.direction,
      volume: validated.volume,
      entryPrice: validated.entryPrice ?? undefined,
      stopLoss: validated.stopLoss,
      takeProfit: validated.takeProfit,
      expiresAt: params.expiresAt,
      source: params.source,
    });

    recordOrderLifecycleEvent({
      internalOrderId: params.idempotencyKey || `demo-${Date.now()}`,
      brokerOrderId: null,
      userId: params.traderId,
      accountType: 'DEMO',
      symbol: validated.symbol,
      source: params.source,
      eventType: params.orderKind === 'MARKET' ? 'POSITION_OPENED' : 'PENDING_ORDER',
      detail: `DEMO ${params.orderKind} ${params.direction} ${validated.volume} lots executed`,
    });

    broadcastTradingOverview(params.traderId, validated.symbol);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      message: `Demo ${params.orderKind.replace('_', ' ')} executed on ${validated.symbol}.`,
    };
  }

  // Strictly REAL account (zero fallback to Demo!)
  const { cfg, rec, password } = assertRealReady(params.traderId);
  const validated = validateOrderRiskAndParams({
    traderId: params.traderId,
    accountType: 'REAL',
    symbol: params.symbol,
    orderKind: params.orderKind,
    direction: params.direction,
    volume: params.volume,
    entryPrice: params.entryPrice,
    stopLoss: params.stopLoss,
    takeProfit: params.takeProfit,
    source: params.source,
    quote,
    realSnapshot: rec.snapshot,
    idempotencyKey: params.idempotencyKey,
  });

  try {
    const res = await executeExnessOrderViaBridge({
      bridgeConfig: cfg,
      order: {
        accountId: rec.login,
        server: rec.server,
        password,
        symbol: validated.symbol,
        orderKind: params.orderKind,
        direction:
          params.orderKind === 'BUY_LIMIT' || params.orderKind === 'BUY_STOP'
            ? 'BUY'
            : params.orderKind === 'SELL_LIMIT' || params.orderKind === 'SELL_STOP'
            ? 'SELL'
            : params.direction,
        volume: validated.volume,
        ...(validated.entryPrice !== null ? { entryPrice: validated.entryPrice } : {}),
        stopLoss: validated.stopLoss,
        takeProfit: validated.takeProfit,
        source: params.source,
        comment: params.source === 'ON_TAP' ? 'AH_TAP' : 'AH_MANUAL',
      },
    });

    const latestSnap =
      res.snapshot ||
      (await syncExnessSnapshotViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
      }));
    updateUserRealSnapshot(params.traderId, latestSnap);
    addAuditLog(
      rec.ahUid,
      'REAL_ORDER_EXECUTED',
      validated.symbol,
      `${params.orderKind} ${params.direction} ${validated.volume} (Ticket: ${res.ticket || 'OK'})`
    );
    recordOrderLifecycleEvent({
      internalOrderId: params.idempotencyKey || `real-${Date.now()}`,
      brokerOrderId: res.ticket || null,
      userId: params.traderId,
      accountType: 'REAL',
      symbol: validated.symbol,
      source: params.source,
      eventType: params.orderKind === 'MARKET' ? 'POSITION_OPENED' : 'PENDING_ORDER',
      detail: `REAL ${params.orderKind} ${params.direction} ${validated.volume} lots (Ticket: ${res.ticket || 'OK'})`,
    });
    broadcastTradingOverview(params.traderId, validated.symbol);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      message: res.message || `Real Exness ${params.orderKind} executed.`,
    };
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: `executeRealOrder(${params.orderKind} ${validated.symbol})`,
      err,
      traderId: params.traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: '/api/trading/order',
      fallbackState: 'BROKER_REJECTED_ORDER',
    });
    const errorObj = new Error(`${classified.message} (${classified.romanUrdu})`) as Error & {
      httpStatus?: number;
      mt5State?: string;
    };
    errorObj.httpStatus = classified.httpStatus;
    errorObj.mt5State = classified.state;
    throw errorObj;
  }
}

export async function modifyUserPositionSlTp(params: {
  traderId: string;
  accountType: TradingAccountType;
  positionId: string;
  stopLoss?: number | null;
  takeProfit?: number | null;
}): Promise<{ overview: TradingOverviewResponse; paperState?: ReturnType<typeof getPaperAccountState> }> {
  if (params.accountType === 'DEMO') {
    const existing = getPaperAccountState().openPositions.find((p) => p.id === params.positionId);
    if (!existing) throw new Error('Demo position not found.');

    const nextSl = params.stopLoss;
    const nextTp = params.takeProfit;
    if (nextSl !== undefined && nextSl !== null && nextSl > 0) {
      if (existing.direction === 'LONG' && nextSl >= existing.currentPrice) {
        throw new Error(`BUY Stop Loss (${nextSl}) must stay below current price (${existing.currentPrice}).`);
      }
      if (existing.direction === 'SHORT' && nextSl <= existing.currentPrice) {
        throw new Error(`SELL Stop Loss (${nextSl}) must stay above current price (${existing.currentPrice}).`);
      }
    }
    if (nextTp !== undefined && nextTp !== null && nextTp > 0) {
      if (existing.direction === 'LONG' && nextTp <= existing.currentPrice) {
        throw new Error(`BUY Take Profit (${nextTp}) must stay above current price (${existing.currentPrice}).`);
      }
      if (existing.direction === 'SHORT' && nextTp >= existing.currentPrice) {
        throw new Error(`SELL Take Profit (${nextTp}) must stay below current price (${existing.currentPrice}).`);
      }
    }

    modifyDemoPositionSlTp({
      positionId: params.positionId,
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
    });
    if (params.stopLoss !== undefined) {
      recordOrderLifecycleEvent({
        internalOrderId: existing.id,
        brokerOrderId: null,
        userId: params.traderId,
        accountType: 'DEMO',
        symbol: existing.symbol,
        source: existing.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
        eventType: 'SL_MODIFIED',
        detail: `DEMO SL modified to ${params.stopLoss ?? 'NONE'}`,
      });
    }
    if (params.takeProfit !== undefined) {
      recordOrderLifecycleEvent({
        internalOrderId: existing.id,
        brokerOrderId: null,
        userId: params.traderId,
        accountType: 'DEMO',
        symbol: existing.symbol,
        source: existing.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
        eventType: 'TP_MODIFIED',
        detail: `DEMO TP modified to ${params.takeProfit ?? 'NONE'}`,
      });
    }
    broadcastTradingOverview(params.traderId, existing.symbol);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      paperState: getPaperAccountState(),
    };
  }

  // Strictly REAL account
  const { cfg, rec, password } = assertRealReady(params.traderId);
  const pos = rec.snapshot?.openPositions.find(
    (p) => p.id === params.positionId || p.ticket === params.positionId
  );
  if (!pos) {
    throw new Error('Real position ticket not found on your account.');
  }

  const nextSl = params.stopLoss !== undefined ? params.stopLoss : pos.stopLoss;
  const nextTp = params.takeProfit !== undefined ? params.takeProfit : pos.takeProfit;

  try {
    const res = await modifyExnessSlTpViaBridge({
      bridgeConfig: cfg,
      login: rec.login,
      server: rec.server,
      password,
      ticket: pos.ticket,
      stopLoss: nextSl,
      takeProfit: nextTp,
    });
    const latestSnap =
      res.snapshot ||
      (await syncExnessSnapshotViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
      }));
    updateUserRealSnapshot(params.traderId, latestSnap);
    const existingPlan = getRealAiManagementPlan(params.traderId, pos.ticket);
    if (existingPlan) {
      const nowIso = new Date().toISOString();
      upsertRealAiManagementPlan({
        ...existingPlan,
        currentStopLoss: nextSl ?? null,
        manualOverrideAt: nowIso,
        lastDecisionReason: 'User manually adjusted SL/TP',
        updatedAt: nowIso,
      });
    }
    addAuditLog(
      rec.ahUid,
      'REAL_POSITION_SL_TP_UPDATED',
      pos.symbol,
      `Ticket ${pos.ticket}: SL=${nextSl ?? 'NONE'} TP=${nextTp ?? 'NONE'}`
    );
    if (params.stopLoss !== undefined) {
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.ticket,
        userId: params.traderId,
        accountType: 'REAL',
        symbol: pos.symbol,
        source: pos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
        eventType: 'SL_MODIFIED',
        detail: `REAL Ticket ${pos.ticket} SL modified to ${nextSl ?? 'NONE'}`,
      });
    }
    if (params.takeProfit !== undefined) {
      recordOrderLifecycleEvent({
        internalOrderId: pos.id,
        brokerOrderId: pos.ticket,
        userId: params.traderId,
        accountType: 'REAL',
        symbol: pos.symbol,
        source: pos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
        eventType: 'TP_MODIFIED',
        detail: `REAL Ticket ${pos.ticket} TP modified to ${nextTp ?? 'NONE'}`,
      });
    }
    broadcastTradingOverview(params.traderId, pos.symbol);
    return { overview: buildTradingOverviewForUser(params.traderId) };
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: `modifyRealSlTp(Ticket ${pos.ticket})`,
      err,
      traderId: params.traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: `/api/trading/positions/${pos.id}/sl-tp`,
      fallbackState: 'BROKER_REJECTED_ORDER',
    });
    throw new Error(`${classified.message} (${classified.romanUrdu})`);
  }
}

export async function closeUserPosition(params: {
  traderId: string;
  accountType: TradingAccountType;
  positionId: string;
}): Promise<{ overview: TradingOverviewResponse; paperState?: ReturnType<typeof getPaperAccountState> }> {
  if (params.accountType === 'DEMO') {
    const existing = getPaperAccountState().openPositions.find((p) => p.id === params.positionId);
    await closeDemoPositionById(params.positionId);
    if (existing) {
      recordOrderLifecycleEvent({
        internalOrderId: existing.id,
        brokerOrderId: null,
        userId: params.traderId,
        accountType: 'DEMO',
        symbol: existing.symbol,
        source: existing.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
        eventType: 'POSITION_CLOSED',
        detail: `DEMO position ${existing.symbol} closed`,
      });
    }
    broadcastTradingOverview(params.traderId, existing?.symbol);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      paperState: getPaperAccountState(),
    };
  }

  const { cfg, rec, password } = assertRealReady(params.traderId);
  const pos = rec.snapshot?.openPositions.find(
    (p) => p.id === params.positionId || p.ticket === params.positionId
  );
  if (!pos) throw new Error('Real open position not found.');

  try {
    const res = await closeExnessPositionViaBridge({
      bridgeConfig: cfg,
      login: rec.login,
      server: rec.server,
      password,
      ticket: pos.ticket,
    });
    const latestSnap =
      res.snapshot ||
      (await syncExnessSnapshotViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
      }));
    updateUserRealSnapshot(params.traderId, latestSnap);
    deleteRealAiManagementPlan(params.traderId, pos.ticket);
    addAuditLog(rec.ahUid, 'REAL_POSITION_CLOSED', pos.symbol, `Closed ticket ${pos.ticket}`);
    recordOrderLifecycleEvent({
      internalOrderId: pos.id,
      brokerOrderId: pos.ticket,
      userId: params.traderId,
      accountType: 'REAL',
      symbol: pos.symbol,
      source: pos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
      eventType: 'POSITION_CLOSED',
      detail: `REAL Ticket ${pos.ticket} closed`,
    });
    broadcastTradingOverview(params.traderId, pos.symbol);
    return { overview: buildTradingOverviewForUser(params.traderId) };
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: `closeRealPosition(Ticket ${pos.ticket})`,
      err,
      traderId: params.traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: `/api/trading/positions/${pos.id}/close`,
      fallbackState: 'BROKER_REJECTED_ORDER',
    });
    throw new Error(`${classified.message} (${classified.romanUrdu})`);
  }
}

export async function partialCloseUserPosition(params: {
  traderId: string;
  accountType: TradingAccountType;
  positionId: string;
  volume: number;
}): Promise<{
  overview: TradingOverviewResponse;
  paperState?: ReturnType<typeof getPaperAccountState>;
  message: string;
  closedVolume: number;
  remainingVolume: number;
  closedFull: boolean;
}> {
  if (params.accountType === 'DEMO') {
    const existing = getPaperAccountState().openPositions.find((p) => p.id === params.positionId);
    if (!existing) throw new Error('Demo position not found.');
    const res = await partialCloseDemoPositionById(params.positionId, params.volume);
    recordOrderLifecycleEvent({
      internalOrderId: existing.id,
      brokerOrderId: null,
      userId: params.traderId,
      accountType: 'DEMO',
      symbol: existing.symbol,
      source: existing.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
      eventType: res.closedFull ? 'POSITION_CLOSED' : 'PARTIAL_CLOSED',
      detail: res.closedFull
        ? `DEMO ${existing.symbol} closed in full via partial close`
        : `DEMO ${existing.symbol} partial closed ${res.closedVolume} (remaining ${res.remainingVolume})`,
    });
    broadcastTradingOverview(params.traderId, existing.symbol);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      paperState: getPaperAccountState(),
      message: res.closedFull
        ? `Closed full remaining volume on ${existing.symbol}.`
        : `Partially closed ${res.closedVolume} on ${existing.symbol} (${res.remainingVolume} remaining).`,
      closedVolume: res.closedVolume,
      remainingVolume: res.remainingVolume,
      closedFull: res.closedFull,
    };
  }

  const { cfg, rec, password } = assertRealReady(params.traderId);
  const pos = rec.snapshot?.openPositions.find(
    (p) => p.id === params.positionId || p.ticket === params.positionId
  );
  if (!pos) throw new Error('Real open position not found.');

  const isCrypto = /BTC|ETH|SOL|XRP|BNB|ADA|DOGE|AVAX|LINK|DOT|LTC/i.test(pos.symbol);
  const stepDecimals = isCrypto ? 4 : 2;
  const minLot = isCrypto ? 0.0001 : 0.01;
  const closeVol = Number(Number(params.volume).toFixed(stepDecimals));
  if (!Number.isFinite(closeVol) || closeVol < minLot) {
    throw new Error(`Partial close volume must be at least ${minLot} lots.`);
  }
  if (closeVol > pos.volume + 1e-9) {
    throw new Error(`Partial close volume (${closeVol}) cannot exceed open volume (${pos.volume}).`);
  }

  try {
    const closedFull = Math.abs(closeVol - pos.volume) <= minLot * 0.25;
    if (closedFull) {
      const res = await closeExnessPositionViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
        ticket: pos.ticket,
      });
      const latestSnap =
        res.snapshot ||
        (await syncExnessSnapshotViaBridge({
          bridgeConfig: cfg,
          login: rec.login,
          server: rec.server,
          password,
        }));
      updateUserRealSnapshot(params.traderId, latestSnap);
      deleteRealAiManagementPlan(params.traderId, pos.ticket);
      addAuditLog(rec.ahUid, 'REAL_POSITION_CLOSED', pos.symbol, `Closed ticket ${pos.ticket} via partial 100%`);
      broadcastTradingOverview(params.traderId, pos.symbol);
      return {
        overview: buildTradingOverviewForUser(params.traderId),
        message: `Closed full position on ${pos.symbol} (Ticket ${pos.ticket}).`,
        closedVolume: pos.volume,
        remainingVolume: 0,
        closedFull: true,
      };
    }

    const res = await partialCloseExnessViaBridge({
      bridgeConfig: cfg,
      login: rec.login,
      server: rec.server,
      password,
      ticket: pos.ticket,
      volume: closeVol,
    });
    const latestSnap =
      res.snapshot ||
      (await syncExnessSnapshotViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
      }));
    updateUserRealSnapshot(params.traderId, latestSnap);
    const updatedPos = latestSnap.openPositions.find((p) => p.ticket === pos.ticket);
    const remainingVolume = updatedPos ? updatedPos.volume : Number(Math.max(0, pos.volume - closeVol).toFixed(stepDecimals));
    addAuditLog(
      rec.ahUid,
      'REAL_POSITION_PARTIAL_CLOSE',
      pos.symbol,
      `Ticket ${pos.ticket}: partial closed ${closeVol} (remaining ${remainingVolume})`
    );
    recordOrderLifecycleEvent({
      internalOrderId: pos.id,
      brokerOrderId: pos.ticket,
      userId: params.traderId,
      accountType: 'REAL',
      symbol: pos.symbol,
      source: pos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
      eventType: 'PARTIAL_CLOSED',
      detail: `REAL Ticket ${pos.ticket} partial closed ${closeVol} (remaining ${remainingVolume})`,
    });
    broadcastTradingOverview(params.traderId, pos.symbol);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      message: res.message || `Partially closed ${closeVol} lots on Ticket ${pos.ticket}.`,
      closedVolume: closeVol,
      remainingVolume,
      closedFull: false,
    };
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: `partialCloseRealPosition(Ticket ${pos.ticket}, vol=${closeVol})`,
      err,
      traderId: params.traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: `/api/trading/positions/${pos.id}/partial-close`,
      fallbackState: 'BROKER_REJECTED_ORDER',
    });
    throw new Error(`${classified.message} (${classified.romanUrdu})`);
  }
}

export async function cancelUserPendingOrder(params: {
  traderId: string;
  accountType: TradingAccountType;
  orderId: string;
}): Promise<{ overview: TradingOverviewResponse; paperState?: ReturnType<typeof getPaperAccountState> }> {
  if (params.accountType === 'DEMO') {
    const existingPending = (getPaperAccountState().pendingOrders || []).find((o) => o.id === params.orderId);
    cancelDemoPendingById(params.orderId);
    if (existingPending) {
      recordOrderLifecycleEvent({
        internalOrderId: existingPending.id,
        brokerOrderId: null,
        userId: params.traderId,
        accountType: 'DEMO',
        symbol: existingPending.symbol,
        source: existingPending.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
        eventType: 'PENDING_CANCELLED',
        detail: `DEMO pending ${existingPending.orderKind} ${existingPending.symbol} cancelled`,
      });
    }
    broadcastTradingOverview(params.traderId);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      paperState: getPaperAccountState(),
    };
  }

  const { cfg, rec, password } = assertRealReady(params.traderId);
  const ord = rec.snapshot?.pendingOrders.find(
    (o) => o.id === params.orderId || o.ticket === params.orderId
  );
  if (!ord) throw new Error('Real pending order not found.');

  try {
    const res = await cancelExnessPendingViaBridge({
      bridgeConfig: cfg,
      login: rec.login,
      server: rec.server,
      password,
      ticket: ord.ticket,
    });
    const latestSnap =
      res.snapshot ||
      (await syncExnessSnapshotViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
      }));
    updateUserRealSnapshot(params.traderId, latestSnap);
    addAuditLog(getOrAssignAhUid(params.traderId), 'REAL_PENDING_CANCELLED', ord.symbol, `Ticket ${ord.ticket}`);
    recordOrderLifecycleEvent({
      internalOrderId: ord.id,
      brokerOrderId: ord.ticket,
      userId: params.traderId,
      accountType: 'REAL',
      symbol: ord.symbol,
      source: ord.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
      eventType: 'PENDING_CANCELLED',
      detail: `REAL pending ${ord.orderKind} Ticket ${ord.ticket} cancelled`,
    });
    broadcastTradingOverview(params.traderId, ord.symbol);
    return { overview: buildTradingOverviewForUser(params.traderId) };
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: `cancelRealPendingOrder(Ticket ${ord.ticket})`,
      err,
      traderId: params.traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: `/api/trading/pending/${ord.id}`,
      fallbackState: 'BROKER_REJECTED_ORDER',
    });
    throw new Error(`${classified.message} (${classified.romanUrdu})`);
  }
}

export async function modifyUserPendingOrder(params: {
  traderId: string;
  accountType: TradingAccountType;
  orderId: string;
  entryPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
}): Promise<{ overview: TradingOverviewResponse; paperState?: ReturnType<typeof getPaperAccountState> }> {
  if (params.accountType === 'DEMO') {
    const existingPending = (getPaperAccountState().pendingOrders || []).find((o) => o.id === params.orderId);
    if (!existingPending) throw new Error('Demo pending order not found.');
    await modifyDemoPendingById({
      orderId: params.orderId,
      ...(params.entryPrice !== undefined ? { entryPrice: params.entryPrice } : {}),
      ...(params.stopLoss !== undefined ? { stopLoss: params.stopLoss } : {}),
      ...(params.takeProfit !== undefined ? { takeProfit: params.takeProfit } : {}),
    });
    recordOrderLifecycleEvent({
      internalOrderId: existingPending.id,
      brokerOrderId: null,
      userId: params.traderId,
      accountType: 'DEMO',
      symbol: existingPending.symbol,
      source: existingPending.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
      eventType: 'PENDING_ORDER',
      detail: `DEMO pending ${existingPending.orderKind} modified (Entry=${params.entryPrice ?? existingPending.entryPrice})`,
    });
    broadcastTradingOverview(params.traderId, existingPending.symbol);
    return {
      overview: buildTradingOverviewForUser(params.traderId),
      paperState: getPaperAccountState(),
    };
  }

  const { cfg, rec, password } = assertRealReady(params.traderId);
  const ord = rec.snapshot?.pendingOrders.find(
    (o) => o.id === params.orderId || o.ticket === params.orderId
  );
  if (!ord) throw new Error('Real pending order not found.');

  const nextEntry =
    params.entryPrice !== undefined && Number.isFinite(params.entryPrice) && params.entryPrice > 0
      ? params.entryPrice
      : ord.entryPrice;
  const nextSl = params.stopLoss !== undefined ? params.stopLoss : ord.stopLoss;
  const nextTp = params.takeProfit !== undefined ? params.takeProfit : ord.takeProfit;

  if (nextSl !== null) {
    if (ord.direction === 'BUY' && nextSl >= nextEntry) {
      throw new Error(`BUY Stop Loss (${nextSl}) must stay below Entry (${nextEntry}).`);
    }
    if (ord.direction === 'SELL' && nextSl <= nextEntry) {
      throw new Error(`SELL Stop Loss (${nextSl}) must stay above Entry (${nextEntry}).`);
    }
  }
  if (nextTp !== null) {
    if (ord.direction === 'BUY' && nextTp <= nextEntry) {
      throw new Error(`BUY Take Profit (${nextTp}) must stay above Entry (${nextEntry}).`);
    }
    if (ord.direction === 'SELL' && nextTp >= nextEntry) {
      throw new Error(`SELL Take Profit (${nextTp}) must stay below Entry (${nextEntry}).`);
    }
  }

  try {
    const res = await modifyExnessPendingViaBridge({
      bridgeConfig: cfg,
      login: rec.login,
      server: rec.server,
      password,
      ticket: ord.ticket,
      entryPrice: nextEntry,
      stopLoss: nextSl,
      takeProfit: nextTp,
    });
    const latestSnap =
      res.snapshot ||
      (await syncExnessSnapshotViaBridge({
        bridgeConfig: cfg,
        login: rec.login,
        server: rec.server,
        password,
      }));
    updateUserRealSnapshot(params.traderId, latestSnap);
    addAuditLog(
      getOrAssignAhUid(params.traderId),
      'REAL_PENDING_MODIFIED',
      ord.symbol,
      `Ticket ${ord.ticket}: Entry=${nextEntry} SL=${nextSl ?? 'NONE'} TP=${nextTp ?? 'NONE'}`
    );
    recordOrderLifecycleEvent({
      internalOrderId: ord.id,
      brokerOrderId: ord.ticket,
      userId: params.traderId,
      accountType: 'REAL',
      symbol: ord.symbol,
      source: ord.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
      eventType: 'PENDING_ORDER',
      detail: `REAL pending ${ord.orderKind} Ticket ${ord.ticket} modified (Entry=${nextEntry})`,
    });
    broadcastTradingOverview(params.traderId, ord.symbol);
    return { overview: buildTradingOverviewForUser(params.traderId) };
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: `modifyRealPendingOrder(Ticket ${ord.ticket})`,
      err,
      traderId: params.traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: `/api/trading/pending/${ord.id}`,
      fallbackState: 'BROKER_REJECTED_ORDER',
    });
    throw new Error(`${classified.message} (${classified.romanUrdu})`);
  }
}
