import {
  cancelPaperPendingOrder,
  closePaperPosition,
  getPaperAccountState,
  modifyPaperPendingOrder,
  modifyPaperPosition,
  partialClosePaperPosition,
  placeManualPaperOrder,
  placePaperPendingOrder,
} from '../paperTradingEngine.ts';
import type {
  AiTradeManagementStatus,
  DemoAccountSnapshot,
  OrderDirection,
  OrderExecutionKind,
  UnifiedPendingOrder,
  UnifiedPosition,
} from './types.ts';

export function getDemoAccountSnapshot(): DemoAccountSnapshot {
  const s = getPaperAccountState();
  const openPositions: UnifiedPosition[] = s.openPositions.map((p) => {
    const isAiManaged = p.source === 'AI_AUTO' || Boolean(p.signalId);
    const slStatus: AiTradeManagementStatus['slStatus'] = p.manualOverrideAt
      ? 'MANUAL_OVERRIDE'
      : p.trailingActive
      ? 'TRAILING_ACTIVE'
      : p.tp2Hit && p.breakEvenActive
      ? 'MOVED_TO_TP1'
      : p.tp1Hit && p.breakEvenActive
      ? 'MOVED_TO_BE'
      : 'ORIGINAL';

    const aiManagement: AiTradeManagementStatus = {
      active: isAiManaged && !p.manualOverrideAt,
      managedBy: p.source === 'AI_AUTO' ? 'AI_AUTO' : isAiManaged ? 'AI_AUTO' : 'MANUAL',
      entryStatus: 'CONFIRMED',
      tp1Status: p.tp1Hit ? 'HIT' : 'PENDING',
      tp2Status: p.tp2Hit ? 'HIT' : 'PENDING',
      tp3Status: p.tp3Hit ? 'HIT' : 'PENDING',
      slStatus,
      trailingMode: p.trailingMode || 'NONE',
      trailingActive: Boolean(p.trailingActive),
      trailingStopPrice: p.trailingStopPrice ?? null,
      extendedProfitMode: Boolean(p.extendedProfitMode),
      lastDecisionReason: p.lastManagementNote,
      lastCheckedAt: p.lastManagementAt || p.updatedAt,
    };

    return {
      id: p.id,
      ticket: p.id.slice(0, 8).toUpperCase(),
      accountType: 'DEMO',
      symbol: p.symbol,
      direction: p.direction === 'LONG' ? 'BUY' : 'SELL',
      volume: p.remainingSize,
      initialVolume: p.initialSize,
      entryPrice: p.entryPrice,
      currentPrice: p.currentPrice,
      stopLoss: p.effectiveStopLoss > 0 ? p.effectiveStopLoss : null,
      takeProfit:
        p.tpMode === 'SINGLE_TP' || (p.tp1 > 0 && p.tp2 <= 0 && p.tp3 <= 0)
          ? p.tp1 > 0 ? p.tp1 : null
          : p.tp3 > 0
          ? p.tp3
          : p.tp2 > 0
          ? p.tp2
          : p.tp1 > 0
          ? p.tp1
          : null,
      tp1: p.tp1 > 0 ? p.tp1 : null,
      tp2: p.tp2 > 0 ? p.tp2 : null,
      tp3: p.tp3 > 0 ? p.tp3 : null,
      unrealizedPnl: Number((p.unrealizedPnlUsd + p.realizedPartialPnlUsd).toFixed(2)),
      commission: p.commissionUsd,
      swap: 0,
      source: p.source === 'AI_AUTO' ? 'AI_AUTO' : p.entryReason.includes('ON_TAP') ? 'ON_TAP' : 'MANUAL',
      comment: p.entryReason,
      partialCloseSupported: true,
      aiManagement,
      openedAt: p.openedAt,
      updatedAt: p.updatedAt,
    };
  });

  const pendingOrders: UnifiedPendingOrder[] = (s.pendingOrders || []).map((o) => ({
    id: o.id,
    ticket: o.id.slice(0, 8).toUpperCase(),
    accountType: 'DEMO',
    symbol: o.symbol,
    orderKind: o.orderKind,
    direction: o.direction === 'LONG' ? 'BUY' : 'SELL',
    volume: o.volume,
    entryPrice: o.entryPrice,
    currentPrice: o.currentPrice,
    stopLoss: o.stopLoss,
    takeProfit: o.tp1,
    source: o.source,
    expiresAt: o.expiresAt,
    createdAt: o.createdAt,
    status: 'PENDING',
  }));

  const startOfDayMs = new Date().setUTCHours(0, 0, 0, 0);
  const todaysClosed = s.closedTrades.filter((t) => Date.parse(t.closedAt) >= startOfDayMs);
  const todaysRealized = todaysClosed.reduce((acc, t) => acc + t.netPnlUsd, 0);
  const floatingPnl = Number(s.stats.unrealizedPnlUsd.toFixed(2));
  const usedMargin = Number(s.usedMarginUsd.toFixed(2));
  const equity = Number(s.equityUsd.toFixed(2));

  return {
    currency: 'USD',
    balance: Number(s.availableBalanceUsd.toFixed(2)),
    equity,
    freeMargin: Number(Math.max(0, equity - usedMargin).toFixed(2)),
    usedMargin,
    marginLevelPct: usedMargin > 0 ? Number(((equity / usedMargin) * 100).toFixed(2)) : null,
    floatingPnl,
    todaysPnl: Number((todaysRealized + floatingPnl).toFixed(2)),
    todaysTradesCount: todaysClosed.length + openPositions.length,
    openPositions,
    pendingOrders,
    lastSyncAt: s.updatedAt,
  };
}

export async function placeDemoOrder(params: {
  symbol: string;
  orderKind: OrderExecutionKind;
  direction: OrderDirection;
  volume: number;
  entryPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  expiresAt?: string | null;
  source: 'MANUAL' | 'AI_AUTO' | 'ON_TAP';
}): Promise<DemoAccountSnapshot> {
  if (params.orderKind === 'MARKET') {
    await placeManualPaperOrder({
      symbol: params.symbol,
      direction: params.direction === 'BUY' ? 'LONG' : 'SHORT',
      orderSize: params.volume,
      stopLoss: params.stopLoss && params.stopLoss > 0 ? params.stopLoss : undefined,
      tp1: params.takeProfit && params.takeProfit > 0 ? params.takeProfit : undefined,
      singleTakeProfit: true,
      entryReason:
        params.source === 'ON_TAP'
          ? 'ON_TAP Demo Market Execution'
          : 'Manual Demo Market Execution',
    });
  } else {
    if (!params.entryPrice || !Number.isFinite(params.entryPrice) || params.entryPrice <= 0) {
      throw new Error('Entry price is required for Pending Limit/Stop orders.');
    }
    await placePaperPendingOrder({
      symbol: params.symbol,
      orderKind: params.orderKind,
      entryPrice: params.entryPrice,
      volume: params.volume,
      stopLoss: params.stopLoss ?? null,
      tp1: params.takeProfit ?? null,
      expiresAt: params.expiresAt || null,
      entryReason: `Manual Demo ${params.orderKind.replace('_', ' ')}`,
    });
  }
  return getDemoAccountSnapshot();
}

export function modifyDemoPositionSlTp(params: {
  positionId: string;
  stopLoss?: number | null;
  takeProfit?: number | null;
}): DemoAccountSnapshot {
  modifyPaperPosition(params.positionId, {
    ...(params.stopLoss !== undefined ? { stopLoss: params.stopLoss } : {}),
    ...(params.takeProfit !== undefined ? { tp1: params.takeProfit } : {}),
  });
  return getDemoAccountSnapshot();
}

export async function closeDemoPositionById(positionId: string): Promise<DemoAccountSnapshot> {
  await closePaperPosition(positionId);
  return getDemoAccountSnapshot();
}

export async function partialCloseDemoPositionById(
  positionId: string,
  volume: number
): Promise<{
  snapshot: DemoAccountSnapshot;
  closedVolume: number;
  remainingVolume: number;
  realizedGrossUsd: number;
  closedFull: boolean;
}> {
  const res = await partialClosePaperPosition(positionId, volume);
  return {
    snapshot: getDemoAccountSnapshot(),
    closedVolume: res.closedVolume,
    remainingVolume: res.remainingVolume,
    realizedGrossUsd: res.realizedGrossUsd,
    closedFull: res.closedFull,
  };
}

export function cancelDemoPendingById(orderId: string): DemoAccountSnapshot {
  cancelPaperPendingOrder(orderId);
  return getDemoAccountSnapshot();
}

export async function modifyDemoPendingById(params: {
  orderId: string;
  entryPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
}): Promise<DemoAccountSnapshot> {
  await modifyPaperPendingOrder(params.orderId, {
    ...(params.entryPrice !== undefined ? { entryPrice: params.entryPrice } : {}),
    ...(params.stopLoss !== undefined ? { stopLoss: params.stopLoss } : {}),
    ...(params.takeProfit !== undefined ? { takeProfit: params.takeProfit } : {}),
  });
  return getDemoAccountSnapshot();
}
