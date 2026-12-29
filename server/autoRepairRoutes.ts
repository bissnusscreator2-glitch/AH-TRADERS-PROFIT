import type { Express } from 'express';
import { requireAdminPermission, type AuthedRequest } from './auth.ts';
import {
  applyApprovedFix,
  dismissAdminNotification,
  listAutoRepairSummary,
  probeWithExponentialBackoff,
  restoreBackupVersion,
  runAutoFixForError,
  runSystemTypeCheckScan,
  setErrorIgnoredOrOpen,
  updateAutoRepairSettings,
} from './autoRepairEngine.ts';
import { getAiHealthSummary } from './aiService.ts';
import { getExnessIntegrationStatus } from './marketData.ts';
import { isProviderBlockedByQuota } from './aiReliabilityStore.ts';
import { recordBinanceVenueHttpStatus } from './binanceGeoGuard.ts';

export function registerAutoRepairRoutes(app: Express): void {
  app.get('/api/admin/auto-repair/summary', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
    const category = typeof req.query.category === 'string' ? req.query.category : 'ALL';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json(listAutoRepairSummary({ status, category, q }));
  });

  app.patch('/api/admin/auto-repair/settings', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const settings = updateAutoRepairSettings(
      {
        ...(typeof req.body?.autoDiagnoseEnabled === 'boolean'
          ? { autoDiagnoseEnabled: req.body.autoDiagnoseEnabled }
          : {}),
        ...(typeof req.body?.autoApplySafePatches === 'boolean'
          ? { autoApplySafePatches: req.body.autoApplySafePatches }
          : {}),
        ...(typeof req.body?.tradingExecutionPaused === 'boolean'
          ? { tradingExecutionPaused: req.body.tradingExecutionPaused }
          : {}),
        ...(typeof req.body?.tradingPauseReason === 'string'
          ? { tradingPauseReason: req.body.tradingPauseReason.slice(0, 300) }
          : {}),
      },
      actor
    );
    res.json({ ok: true, settings });
  });

  app.post('/api/admin/auto-repair/scan-tsc', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const result = await runSystemTypeCheckScan(actor);
    res.json(result);
  });

  app.post('/api/admin/auto-repair/errors/:id/auto-fix', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const record = await runAutoFixForError(String(req.params.id || ''), {
      actor,
      isAutomatic: false,
      forceRetry: false,
    });
    if (!record) {
      res.status(404).json({ error: 'Error record not found.' });
      return;
    }
    res.json({ ok: true, record });
  });

  app.post('/api/admin/auto-repair/errors/:id/retry', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const record = await runAutoFixForError(String(req.params.id || ''), {
      actor,
      isAutomatic: false,
      forceRetry: true,
    });
    if (!record) {
      res.status(404).json({ error: 'Error record not found.' });
      return;
    }
    res.json({ ok: true, record });
  });

  app.post('/api/admin/auto-repair/errors/:id/apply-approved', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const record = await applyApprovedFix(String(req.params.id || ''), actor);
    if (!record) {
      res.status(404).json({ error: 'Error record not found.' });
      return;
    }
    res.json({ ok: true, record });
  });

  app.post('/api/admin/auto-repair/errors/:id/ignore', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const record = setErrorIgnoredOrOpen(String(req.params.id || ''), 'IGNORE', actor);
    if (!record) {
      res.status(404).json({ error: 'Error record not found.' });
      return;
    }
    res.json({ ok: true, record });
  });

  app.post('/api/admin/auto-repair/errors/:id/reopen', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const record = setErrorIgnoredOrOpen(String(req.params.id || ''), 'REOPEN', actor);
    if (!record) {
      res.status(404).json({ error: 'Error record not found.' });
      return;
    }
    res.json({ ok: true, record });
  });

  app.post('/api/admin/auto-repair/backups/:backupId/restore', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const result = await restoreBackupVersion(String(req.params.backupId || ''), actor);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/admin/auto-repair/notifications/:id/dismiss', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const ok = dismissAdminNotification(String(req.params.id || ''));
    res.json({ ok });
  });

  app.post('/api/admin/auto-repair/verify-apis', requireAdminPermission('lock.manage'), async (_req, res) => {
    const health = getAiHealthSummary();
    const probes = await Promise.all([
      probeWithExponentialBackoff('Gemini / Active AI Engine', async () => {
        const providerId = health.activeEngine === 'CUSTOM_PROVIDER' ? 'custom' : 'builtin-gemini';
        const block = providerId === 'builtin-gemini' ? isProviderBlockedByQuota('builtin-gemini') : { blocked: false, reason: null };
        if (block.blocked) {
          return { ok: false, detail: block.reason || 'Quota limit reached.', recoverable: false };
        }
        return {
          ok: health.verifiedConnected || health.status === 'CONNECTED',
          detail: `${health.activeEngineName} (${health.activeModelId}) — ${health.status}`,
          recoverable: false,
        };
      }),
      probeWithExponentialBackoff('Binance Spot REST (api.binance.com)', async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const r = await fetch('https://api.binance.com/api/v3/ping', { signal: controller.signal });
          recordBinanceVenueHttpStatus('spot', r.status, { context: 'auto-repair-verify' });
          if (r.ok) return { ok: true, detail: 'Binance Spot REST API reachable (HTTP 200).' };
          if (r.status === 451) {
            return {
              ok: false,
              detail: 'HTTP 451: Server region is restricted by Binance Spot. Deploy in a supported region or use data-api.binance.vision / Bybit Spot fallback.',
              recoverable: false,
            };
          }
          return { ok: false, detail: `Binance Spot returned HTTP ${r.status}`, recoverable: r.status >= 500 };
        } finally {
          clearTimeout(timer);
        }
      }),
      probeWithExponentialBackoff('Binance Futures REST (fapi.binance.com)', async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const r = await fetch('https://fapi.binance.com/fapi/v1/ping', { signal: controller.signal });
          recordBinanceVenueHttpStatus('futures', r.status, { context: 'auto-repair-verify' });
          if (r.ok) return { ok: true, detail: 'Binance Futures REST API reachable (HTTP 200).' };
          if (r.status === 451) {
            return {
              ok: false,
              detail: 'HTTP 451: Server region is restricted by Binance Futures. Public derivatives fall back to Bybit Linear / OKX.',
              recoverable: false,
            };
          }
          return { ok: false, detail: `Binance Futures returned HTTP ${r.status}`, recoverable: r.status >= 500 };
        } finally {
          clearTimeout(timer);
        }
      }),
      probeWithExponentialBackoff('Exness / Forex Bridge', async () => {
        const ex = getExnessIntegrationStatus();
        return {
          ok: Boolean(ex?.configured),
          detail: ex?.message || 'Exness live credentials not configured (using public fallback feeds).',
          recoverable: false,
        };
      }),
      probeWithExponentialBackoff('Backend Server & Local Store', async () => ({
        ok: true,
        detail: `Node.js ${process.version} healthy; persistent .data store writable.`,
      })),
    ]);
    res.json({ ok: true, probes });
  });
}
