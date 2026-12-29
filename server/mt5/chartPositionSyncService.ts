import { getPaperAccountState } from '../paperTradingEngine.ts';
import { getDemoAccountSnapshot } from './demoTradingAdapter.ts';
import {
  getBridgeConfigInternal,
  getDemoAiAutoTradeEnabled,
  getPublicUserRealSummary,
  getRealAiManagementPlan,
  getUserMt5RecordInternal,
} from './realAccountDataService.ts';
import type {
  AiTradeManagementStatus,
  RealAccountSnapshot,
  TradingAccountType,
  TradingOverviewResponse,
  UnifiedPendingOrder,
  UnifiedPosition,
} from './types.ts';

type BroadcastFn = (message: { type: string; payload: unknown }) => void;
let wsBroadcaster: BroadcastFn | null = null;

export function registerTradingWsBroadcaster(fn: BroadcastFn): void {
  wsBroadcaster = fn;
}

function enrichRealPositions(traderId: string, positions: UnifiedPosition[]): UnifiedPosition[] {
  return positions.map((pos) => {
    const plan = getRealAiManagementPlan(traderId, pos.ticket);
    if (!plan) {
      return {
        ...pos,
        partialCloseSupported: true,
        aiManagement:
          pos.aiManagement || {
            active: false,
            managedBy: pos.source === 'AI_AUTO' ? 'AI_AUTO' : 'MANUAL',
            entryStatus: 'CONFIRMED',
            tp1Status: 'PENDING',
            tp2Status: 'PENDING',
            tp3Status: 'PENDING',
            slStatus: 'ORIGINAL',
            trailingMode: 'NONE',
            trailingActive: false,
            trailingStopPrice: null,
            extendedProfitMode: false,
          },
      };
    }

    const slStatus: AiTradeManagementStatus['slStatus'] = plan.manualOverrideAt
      ? 'MANUAL_OVERRIDE'
      : plan.trailingActive
      ? 'TRAILING_ACTIVE'
      : plan.tp2Hit
      ? 'MOVED_TO_TP1'
      : plan.tp1Hit
      ? 'MOVED_TO_BE'
      : 'ORIGINAL';

    return {
      ...pos,
      initialVolume: plan.initialVolume,
      tp1: plan.tp1,
      tp2: plan.tp2,
      tp3: plan.tp3,
      partialCloseSupported: true,
      aiManagement: {
        active: !plan.manualOverrideAt,
        managedBy: 'AI_AUTO',
        entryStatus: 'CONFIRMED',
        tp1Status: plan.tp1Hit ? 'HIT' : 'PENDING',
        tp2Status: plan.tp2Hit ? 'HIT' : 'PENDING',
        tp3Status: plan.tp3Hit ? 'HIT' : 'PENDING',
        slStatus,
        trailingMode: plan.trailingMode,
        trailingActive: plan.trailingActive,
        trailingStopPrice: plan.trailingStopPrice,
        extendedProfitMode: plan.extendedProfitMode,
        lastDecisionReason: plan.lastDecisionReason,
        lastCheckedAt: plan.lastCheckedAt,
      },
    };
  });
}

function enrichRealSnapshot(traderId: string, snap: RealAccountSnapshot | null): RealAccountSnapshot | null {
  if (!snap) return null;
  return {
    ...snap,
    openPositions: enrichRealPositions(traderId, snap.openPositions),
  };
}

export function buildTradingOverviewForUser(traderId: string): TradingOverviewResponse {
  const cfg = getBridgeConfigInternal();
  const demoSnap = getDemoAccountSnapshot();
  const realSummary = getPublicUserRealSummary(traderId);

  const bridgeStatus: TradingOverviewResponse['bridgeStatus'] = !cfg.bridgeHttpUrl
    ? 'NOT_CONFIGURED'
    : cfg.lastBridgeTestOk
    ? 'CONNECTED'
    : 'UNAVAILABLE';

  const bridgeMessage = !cfg.integrationEnabled
    ? 'This feature is coming soon.'
    : cfg.lastBridgeError || cfg.lastBridgeStatus || 'Bridge ready';

  return {
    liveIntegrationEnabled: cfg.integrationEnabled,
    bridgeStatus,
    bridgeMessage,
    demo: {
      aiAutoTradeEnabled: getDemoAiAutoTradeEnabled(traderId) || getPaperAccountState().config.mode === 'AUTO_AI',
      snapshot: demoSnap,
    },
    real: {
      ...realSummary,
      snapshot: enrichRealSnapshot(traderId, realSummary.snapshot),
    },
  };
}

export function getActivePositionsForChart(params: {
  traderId: string;
  accountType: TradingAccountType;
  symbol?: string;
}): {
  positions: UnifiedPosition[];
  pendingOrders: UnifiedPendingOrder[];
} {
  const sym = params.symbol ? params.symbol.trim().toUpperCase() : null;
  if (params.accountType === 'DEMO') {
    const snap = getDemoAccountSnapshot();
    return {
      positions: sym ? snap.openPositions.filter((p) => p.symbol === sym) : snap.openPositions,
      pendingOrders: sym ? snap.pendingOrders.filter((o) => o.symbol === sym) : snap.pendingOrders,
    };
  }

  const cfg = getBridgeConfigInternal();
  const rec = getUserMt5RecordInternal(params.traderId);
  if (!cfg.integrationEnabled || !rec || rec.connectionState !== 'CONNECTED' || !rec.snapshot) {
    return { positions: [], pendingOrders: [] };
  }
  const enriched = enrichRealPositions(params.traderId, rec.snapshot.openPositions);
  return {
    positions: sym ? enriched.filter((p) => p.symbol === sym) : enriched,
    pendingOrders: sym
      ? rec.snapshot.pendingOrders.filter((o) => o.symbol === sym)
      : rec.snapshot.pendingOrders,
  };
}

export function broadcastTradingOverview(traderId: string, symbol?: string): void {
  if (!wsBroadcaster) return;
  try {
    wsBroadcaster({
      type: 'trading:positions_updated',
      payload: {
        traderId,
        symbol: symbol || null,
        overview: buildTradingOverviewForUser(traderId),
      },
    });
  } catch {
    // non-fatal
  }
}
