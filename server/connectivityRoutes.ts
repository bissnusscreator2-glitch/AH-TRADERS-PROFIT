import type { Express } from 'express';
import { requireAdminPermission, requireSession, type AuthedRequest } from './auth.ts';
import {
  addCustomBrokerAdapter,
  type BrokerAdapterId,
  type BrokerTestType,
  clearBrokerSecrets,
  disconnectBrokerAdapter,
  getAccountSummary,
  getConnectivitySnapshot,
  reconnectBrokerAdapter,
  saveBrokerSecrets,
  setAccountMode,
  setLiveTradingMasterLock,
  submitLiveOrderGuard,
  testBrokerConnection,
  updateBrokerAdapter,
  updateWebSocketFeed,
} from './connectivityStore.ts';

function getActor(req: AuthedRequest): string {
  return req.session?.displayName || req.session?.adminUserId || req.session?.sub || 'admin';
}

const VALID_TEST_TYPES = new Set<BrokerTestType>(['connection', 'account', 'market_data', 'positions']);
const VALID_PROVIDERS = new Set<BrokerAdapterId>([
  'oanda',
  'binance',
  'binance_spot',
  'binance_futures',
  'exness',
  'mt5',
  'custom',
]);

export function registerConnectivityRoutes(app: Express): void {
  // Admin Broker & Connectivity Manager
  app.get('/api/admin/connectivity', requireAdminPermission('providers.manage'), (_req, res) => {
    res.json({ ok: true, ...getConnectivitySnapshot() });
  });

  app.post('/api/admin/connectivity/live-trading-lock', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const enabled = Boolean(req.body?.enabled);
      const confirmationText = String(req.body?.confirmationText || '');
      res.json({ ok: true, ...setLiveTradingMasterLock(enabled, confirmationText, getActor(req)) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to update live trading lock.' });
    }
  });

  app.post('/api/admin/connectivity/brokers', requireAdminPermission('providers.manage'), (req: AuthedRequest, res) => {
    try {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ ok: false, error: 'Broker name is required.' });
        return;
      }
      const rawProvider = String(req.body?.provider || 'custom');
      const provider = (VALID_PROVIDERS.has(rawProvider as BrokerAdapterId) ? rawProvider : 'custom') as BrokerAdapterId;
      const requiredEnvVars = Array.isArray(req.body?.requiredEnvVars)
        ? req.body.requiredEnvVars.map(String)
        : [];
      res.status(201).json({
        ok: true,
        ...addCustomBrokerAdapter(
          {
            name,
            provider,
            endpointUrl: String(req.body?.endpointUrl || ''),
            requiredEnvVars,
            notes: typeof req.body?.notes === 'string' ? req.body.notes : '',
          },
          getActor(req)
        ),
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to add broker.' });
    }
  });

  app.patch('/api/admin/connectivity/brokers/:id', requireAdminPermission('providers.manage'), (req: AuthedRequest, res) => {
    try {
      res.json({ ok: true, ...updateBrokerAdapter(req.params.id, req.body || {}, getActor(req)) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to update broker.' });
    }
  });

  app.post('/api/admin/connectivity/brokers/:id/secrets', requireAdminPermission('providers.manage'), (req: AuthedRequest, res) => {
    try {
      const rawSecrets = req.body?.secrets;
      if (!rawSecrets || typeof rawSecrets !== 'object') {
        res.status(400).json({ ok: false, error: 'secrets object is required.' });
        return;
      }
      res.json({ ok: true, ...saveBrokerSecrets(req.params.id, rawSecrets as Record<string, string>, getActor(req)) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to save broker secrets.' });
    }
  });

  app.delete('/api/admin/connectivity/brokers/:id/secrets', requireAdminPermission('providers.manage'), (req: AuthedRequest, res) => {
    try {
      res.json({ ok: true, ...clearBrokerSecrets(req.params.id, getActor(req)) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to clear broker secrets.' });
    }
  });

  app.post('/api/admin/connectivity/brokers/:id/test', requireAdminPermission('providers.manage'), async (req: AuthedRequest, res) => {
    try {
      const rawType = String(req.body?.testType || 'connection') as BrokerTestType;
      const testType: BrokerTestType = VALID_TEST_TYPES.has(rawType) ? rawType : 'connection';
      const result = await testBrokerConnection(req.params.id, testType, getActor(req));
      res.json({ ok: true, testResult: result.testResult, ...result.snapshot });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Connection test failed.' });
    }
  });

  app.post('/api/admin/connectivity/brokers/:id/disconnect', requireAdminPermission('providers.manage'), (req: AuthedRequest, res) => {
    try {
      res.json({ ok: true, ...disconnectBrokerAdapter(req.params.id, getActor(req)) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to disconnect broker.' });
    }
  });

  app.post('/api/admin/connectivity/brokers/:id/reconnect', requireAdminPermission('providers.manage'), async (req: AuthedRequest, res) => {
    try {
      const result = await reconnectBrokerAdapter(req.params.id, getActor(req));
      res.json({ ok: true, testResult: result.testResult, ...result.snapshot });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to reconnect broker.' });
    }
  });

  app.patch('/api/admin/connectivity/websockets/:id', requireAdminPermission('providers.manage'), (req: AuthedRequest, res) => {
    try {
      res.json({ ok: true, ...updateWebSocketFeed(req.params.id, req.body || {}, getActor(req)) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to update WebSocket feed.' });
    }
  });

  // Dashboard Demo / Live Account Summary & Strict Mode Controls
  app.get('/api/account/summary', requireSession, (_req, res) => {
    res.json({ ok: true, ...getAccountSummary() });
  });

  app.post('/api/account/mode', requireSession, (req: AuthedRequest, res) => {
    try {
      const mode = String(req.body?.mode || '').toUpperCase();
      if (mode !== 'DEMO' && mode !== 'LIVE') {
        res.status(400).json({ ok: false, error: 'mode must be DEMO or LIVE.' });
        return;
      }
      const brokerId = typeof req.body?.brokerId === 'string' ? req.body.brokerId : null;
      const confirmationText = String(req.body?.confirmationText || '');
      res.json({ ok: true, ...setAccountMode(mode, brokerId, confirmationText, getActor(req)) });
    } catch (err) {
      res.status(403).json({ ok: false, error: err instanceof Error ? err.message : 'Failed to switch account mode.' });
    }
  });

  app.post('/api/account/live-order', requireSession, (req: AuthedRequest, res) => {
    const outcome = submitLiveOrderGuard(
      {
        symbol: req.body?.symbol,
        side: req.body?.side,
        quantity: req.body?.quantity,
        orderConfirmed: req.body?.orderConfirmed === true,
      },
      getActor(req)
    );
    res.status(outcome.status).json({ ok: false, error: outcome.error });
  });
}
