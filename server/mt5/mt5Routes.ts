import type { Express } from 'express';
import { type AuthedRequest, requireAdminSession, requireSession } from '../auth.ts';
import {
  getAdminLiveAccountsOverview,
  setAdminLiveIntegrationEnabled,
  testAdminBridgeConnection,
  updateAdminBridgeSettings,
} from './adminMonitoringService.ts';
import {
  cancelAiSetupById,
  listAiSetupsForUser,
  listOrderLifecycleEventsForUser,
  reconcileActiveAiSetups,
} from './aiSetupRegistry.ts';
import {
  executeValidatedAiSetupManually,
  toggleUserAiAutoTrade,
} from './aiTradeExecutionService.ts';
import {
  broadcastTradingOverview,
  buildTradingOverviewForUser,
  getActivePositionsForChart,
} from './chartPositionSyncService.ts';
import {
  cancelUserPendingOrder,
  closeUserPosition,
  executeUserOrder,
  modifyUserPendingOrder,
  modifyUserPositionSlTp,
  partialCloseUserPosition,
} from './manualOrderExecutionService.ts';
import { getPaperAccountState } from '../paperTradingEngine.ts';
import { listSignals } from '../store.ts';
import {
  connectUserExnessRealAccount,
  disconnectUserExnessRealAccount,
  getAllUserMt5RecordsInternal,
  syncUserExnessRealAccount,
} from './realAccountDataService.ts';
import type { OrderDirection, OrderExecutionKind, TradingAccountType } from './types.ts';

function parseAccountType(raw: unknown): TradingAccountType {
  return String(raw || '').toUpperCase() === 'REAL' ? 'REAL' : 'DEMO';
}

export function registerMt5Routes(app: Express): void {
  // ============================================================================
  // ADMIN PANEL: LIVE ACCOUNTS CONFIGURATION & READ-ONLY MONITORING
  // Zero endpoints for placing/closing trades, editing SL/TP/lots, withdrawals,
  // viewing user passwords, or toggling user AI Auto Trade.
  // ============================================================================

  app.get('/api/admin/live-accounts/overview', requireAdminSession, (_req: AuthedRequest, res) => {
    res.json(getAdminLiveAccountsOverview());
  });

  app.patch('/api/admin/live-accounts/config', requireAdminSession, (req: AuthedRequest, res) => {
    const adminId = req.session!.adminUserId || req.session!.sub;
    try {
      const updated = updateAdminBridgeSettings({
        adminId,
        bridgeHttpUrl: typeof req.body?.bridgeHttpUrl === 'string' ? req.body.bridgeHttpUrl : undefined,
        bridgeWsUrl: typeof req.body?.bridgeWsUrl === 'string' ? req.body.bridgeWsUrl : undefined,
        bridgeSecret: typeof req.body?.bridgeSecret === 'string' ? req.body.bridgeSecret : undefined,
        defaultExnessServer:
          typeof req.body?.defaultExnessServer === 'string' ? req.body.defaultExnessServer : undefined,
        exnessDemoServer:
          typeof req.body?.exnessDemoServer === 'string' ? req.body.exnessDemoServer : undefined,
        requestTimeoutMs: req.body?.requestTimeoutMs !== undefined ? Number(req.body.requestTimeoutMs) : undefined,
        reconnectIntervalMs:
          req.body?.reconnectIntervalMs !== undefined ? Number(req.body.reconnectIntervalMs) : undefined,
        syncIntervalMs: req.body?.syncIntervalMs !== undefined ? Number(req.body.syncIntervalMs) : undefined,
      });
      res.json({ ok: true, config: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid bridge configuration.' });
    }
  });

  app.post('/api/admin/live-accounts/test-bridge', requireAdminSession, async (req: AuthedRequest, res) => {
    const adminId = req.session!.adminUserId || req.session!.sub;
    const result = await testAdminBridgeConnection(adminId);
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/admin/live-accounts/toggle', requireAdminSession, async (req: AuthedRequest, res) => {
    const adminId = req.session!.adminUserId || req.session!.sub;
    const enabled = Boolean(req.body?.enabled);
    const result = await setAdminLiveIntegrationEnabled(enabled, adminId);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // ============================================================================
  // USER TRADING ROUTES (Demo + Verified Real Exness MT5 Account)
  // Always scoped strictly to req.session!.sub (account owner only).
  // ============================================================================

  app.get('/api/trading/account-overview', requireSession, (req: AuthedRequest, res) => {
    res.json(buildTradingOverviewForUser(req.session!.sub));
  });

  app.get('/api/trading/chart-positions', requireSession, (req: AuthedRequest, res) => {
    const accountType = parseAccountType(req.query.accountType);
    const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : undefined;
    res.json(
      getActivePositionsForChart({
        traderId: req.session!.sub,
        accountType,
        symbol,
      })
    );
  });

  app.post('/api/trading/real-account/connect', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const login = String(req.body?.login || '').trim();
    const server = String(req.body?.server || '').trim();
    const password = String(req.body?.password || '');

    try {
      await connectUserExnessRealAccount({ traderId, login, server, password });
      broadcastTradingOverview(traderId);
      res.json({ ok: true, overview: buildTradingOverviewForUser(traderId) });
    } catch (err) {
      const e = err as Error & {
        httpStatus?: number;
        mt5State?: string;
        romanUrdu?: string;
        suggestedFix?: string;
      };
      res.status(e.httpStatus || 400).json({
        error: e.message || 'Failed to connect Exness MT5 Real account.',
        state: e.mt5State || 'BRIDGE_UNAVAILABLE',
        romanUrdu: e.romanUrdu,
        suggestedFix: e.suggestedFix,
        overview: buildTradingOverviewForUser(traderId),
      });
    }
  });

  app.post('/api/trading/real-account/disconnect', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    disconnectUserExnessRealAccount(traderId);
    broadcastTradingOverview(traderId);
    res.json({ ok: true, overview: buildTradingOverviewForUser(traderId) });
  });

  app.post('/api/trading/real-account/sync', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    try {
      await syncUserExnessRealAccount(traderId);
      broadcastTradingOverview(traderId);
      res.json({ ok: true, overview: buildTradingOverviewForUser(traderId) });
    } catch (err) {
      const e = err as Error & { httpStatus?: number; mt5State?: string; romanUrdu?: string; suggestedFix?: string };
      res.status(e.httpStatus || 502).json({
        error: e.message || 'Sync failed.',
        state: e.mt5State || 'BRIDGE_UNAVAILABLE',
        romanUrdu: e.romanUrdu,
        suggestedFix: e.suggestedFix,
        overview: buildTradingOverviewForUser(traderId),
      });
    }
  });

  app.post('/api/trading/ai-auto-trade', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType);
    const enabled = Boolean(req.body?.enabled);
    try {
      const result = toggleUserAiAutoTrade({ traderId, accountType, enabled });
      broadcastTradingOverview(traderId);
      res.json({
        ok: true,
        ...result,
        overview: buildTradingOverviewForUser(traderId),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to toggle AI Auto Trade.' });
    }
  });

  app.post('/api/trading/order', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType);
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    const rawKind = String(req.body?.orderKind || 'MARKET').toUpperCase();
    const validKinds: OrderExecutionKind[] = ['MARKET', 'BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP'];
    const orderKind = validKinds.includes(rawKind as OrderExecutionKind)
      ? (rawKind as OrderExecutionKind)
      : 'MARKET';
    const rawDir = String(req.body?.direction || 'BUY').toUpperCase();
    const direction: OrderDirection = rawDir === 'SELL' || rawDir === 'SHORT' ? 'SELL' : 'BUY';

    try {
      const result = await executeUserOrder({
        traderId,
        accountType,
        symbol,
        orderKind,
        direction,
        volume: Number(req.body?.volume ?? req.body?.lotSize ?? 0.01),
        entryPrice: req.body?.entryPrice !== undefined ? Number(req.body.entryPrice) : undefined,
        stopLoss:
          req.body?.stopLoss !== undefined && req.body?.stopLoss !== null && req.body?.stopLoss !== ''
            ? Number(req.body.stopLoss)
            : null,
        takeProfit:
          req.body?.takeProfit !== undefined && req.body?.takeProfit !== null && req.body?.takeProfit !== ''
            ? Number(req.body.takeProfit)
            : null,
        expiresAt: typeof req.body?.expiresAt === 'string' ? req.body.expiresAt : null,
        source: 'MANUAL',
        idempotencyKey: typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined,
      });
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      const e = err as Error & { httpStatus?: number; mt5State?: string };
      res.status(e.httpStatus || 400).json({
        error: e.message || 'Order execution rejected.',
        state: e.mt5State || 'BROKER_REJECTED_ORDER',
      });
    }
  });

  app.post('/api/trading/on-tap', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType);
    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    const rawDir = String(req.body?.direction || 'BUY').toUpperCase();
    const direction: OrderDirection = rawDir === 'SELL' || rawDir === 'SHORT' ? 'SELL' : 'BUY';

    try {
      const result = await executeUserOrder({
        traderId,
        accountType,
        symbol,
        orderKind: 'MARKET',
        direction,
        volume: Number(req.body?.volume ?? req.body?.lotSize ?? 0.01),
        stopLoss:
          req.body?.stopLoss !== undefined && req.body?.stopLoss !== null && req.body?.stopLoss !== ''
            ? Number(req.body.stopLoss)
            : null,
        takeProfit:
          req.body?.takeProfit !== undefined && req.body?.takeProfit !== null && req.body?.takeProfit !== ''
            ? Number(req.body.takeProfit)
            : null,
        source: 'ON_TAP',
        idempotencyKey: typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined,
      });
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      const e = err as Error & { httpStatus?: number; mt5State?: string };
      res.status(e.httpStatus || 400).json({
        error: e.message || 'On Tap execution rejected.',
        state: e.mt5State || 'BROKER_REJECTED_ORDER',
      });
    }
  });

  app.patch('/api/trading/positions/:id/sl-tp', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType);
    const slProvided = req.body?.stopLoss !== undefined;
    const tpProvided = req.body?.takeProfit !== undefined;

    try {
      const result = await modifyUserPositionSlTp({
        traderId,
        accountType,
        positionId: req.params.id,
        ...(slProvided
          ? { stopLoss: req.body.stopLoss === null || req.body.stopLoss === 0 ? null : Number(req.body.stopLoss) }
          : {}),
        ...(tpProvided
          ? {
              takeProfit:
                req.body.takeProfit === null || req.body.takeProfit === 0 ? null : Number(req.body.takeProfit),
            }
          : {}),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'SL/TP modification rejected.' });
    }
  });

  app.post('/api/trading/positions/:id/close', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType);
    try {
      const result = await closeUserPosition({
        traderId,
        accountType,
        positionId: req.params.id,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to close position.' });
    }
  });

  app.post('/api/trading/positions/:id/partial-close', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType);
    const volume = Number(req.body?.volume);
    try {
      const result = await partialCloseUserPosition({
        traderId,
        accountType,
        positionId: req.params.id,
        volume,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Partial close rejected.' });
    }
  });

  app.post('/api/ai/execute-setup', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType);
    const signalId = String(req.body?.signalId || '').trim();
    const volume = req.body?.volume !== undefined ? Number(req.body.volume) : undefined;
    try {
      const signal = signalId ? listSignals().find((s) => s.id === signalId) : undefined;
      if (!signal) {
        res.status(404).json({ error: 'Validated AI trade setup not found. Please run a fresh AI Analysis.' });
        return;
      }
      const execRes = await executeValidatedAiSetupManually({
        traderId,
        accountType,
        signal,
        volume,
      });
      res.status(201).json({
        ok: true,
        ...execRes,
        overview: buildTradingOverviewForUser(traderId),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to execute AI trade setup.' });
    }
  });

  app.patch('/api/trading/pending/:id', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.body?.accountType || req.query.accountType);
    const entryProvided = req.body?.entryPrice !== undefined && req.body?.entryPrice !== '';
    const slProvided = req.body?.stopLoss !== undefined;
    const tpProvided = req.body?.takeProfit !== undefined;
    try {
      const result = await modifyUserPendingOrder({
        traderId,
        accountType,
        orderId: req.params.id,
        ...(entryProvided ? { entryPrice: Number(req.body.entryPrice) } : {}),
        ...(slProvided
          ? { stopLoss: req.body.stopLoss === null || req.body.stopLoss === 0 || req.body.stopLoss === '' ? null : Number(req.body.stopLoss) }
          : {}),
        ...(tpProvided
          ? { takeProfit: req.body.takeProfit === null || req.body.takeProfit === 0 || req.body.takeProfit === '' ? null : Number(req.body.takeProfit) }
          : {}),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to modify pending order.' });
    }
  });

  app.delete('/api/trading/pending/:id', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const accountType = parseAccountType(req.query.accountType || req.body?.accountType);
    try {
      const result = await cancelUserPendingOrder({
        traderId,
        accountType,
        orderId: req.params.id,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to cancel pending order.' });
    }
  });

  app.get('/api/trading/ai-setups', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const acctParam = String(req.query.accountType || '').toUpperCase();
    const accountType = acctParam === 'REAL' ? 'REAL' : acctParam === 'DEMO' ? 'DEMO' : undefined;

    // Reconcile executed setups against actually open Demo/Real positions
    reconcileActiveAiSetups({
      userId: traderId,
      accountType: 'DEMO',
      openPositionIdsOrTickets: new Set(getPaperAccountState().openPositions.map((p) => p.id)),
    });
    const realRec = getAllUserMt5RecordsInternal().find((r) => r.traderId === traderId);
    reconcileActiveAiSetups({
      userId: traderId,
      accountType: 'REAL',
      openPositionIdsOrTickets: new Set((realRec?.snapshot?.openPositions || []).map((p) => p.ticket)),
    });

    res.json({
      setups: listAiSetupsForUser(traderId, accountType),
    });
  });

  app.post('/api/trading/ai-setups/:setupId/cancel', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    try {
      const updated = cancelAiSetupById(traderId, req.params.setupId);
      if (!updated) {
        res.status(404).json({ error: 'AI setup not found.' });
        return;
      }
      res.json({ ok: true, setup: updated, setups: listAiSetupsForUser(traderId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to cancel AI setup.' });
    }
  });

  app.get('/api/trading/lifecycle-events', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const acctParam = String(req.query.accountType || '').toUpperCase();
    const accountType = acctParam === 'REAL' ? 'REAL' : acctParam === 'DEMO' ? 'DEMO' : undefined;
    res.json({
      events: listOrderLifecycleEventsForUser(traderId, accountType),
    });
  });
}
