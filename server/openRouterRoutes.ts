import type { Express } from 'express';
import { requireAdminPermission } from './auth.ts';
import {
  deleteOpenRouterProvider,
  fetchOpenRouterModels,
  getOpenRouterStatusSnapshot,
  saveOpenRouterConfig,
  testOpenRouterModelHealth,
  verifyOpenRouterApiKey,
} from './openRouterService.ts';
import { clearAiAnalysisCache } from './aiReliabilityStore.ts';
import { getAiHealthSummary } from './aiService.ts';
import { sanitizeAiSecretText } from './aiProviders.ts';

export function registerOpenRouterRoutes(
  app: Express,
  opts?: { broadcastAdminWs?: (ev: unknown) => void; broadcastWs?: (ev: unknown) => void }
): void {
  const emitChanged = () => {
    clearAiAnalysisCache();
    opts?.broadcastWs?.({ type: 'ai:engine-updated', payload: getAiHealthSummary() });
    opts?.broadcastAdminWs?.({ type: 'ai:quota-updated', payload: getOpenRouterStatusSnapshot() });
  };

  app.get('/api/admin/openrouter/status', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json(getOpenRouterStatusSnapshot());
  });

  app.post('/api/admin/openrouter/verify-key', requireAdminPermission('lock.manage'), async (req, res) => {
    const candidate = typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()
      ? req.body.apiKey.trim()
      : undefined;
    const info = await verifyOpenRouterApiKey(candidate);
    res.status(info.valid ? 200 : info.httpStatus && info.httpStatus >= 400 ? info.httpStatus : 400).json({
      ok: info.valid,
      keyInfo: info,
    });
  });

  app.get('/api/admin/openrouter/models', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const force = req.query.force === '1' || req.query.force === 'true';
      const freeOnly = req.query.freeOnly === '1' || req.query.freeOnly === 'true';
      const search = typeof req.query.q === 'string' ? req.query.q : '';
      const result = await fetchOpenRouterModels({ force, freeOnly, search });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to fetch OpenRouter models.'),
      });
    }
  });

  app.post('/api/admin/openrouter/save', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
      const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : undefined;
      const rawRole = String(req.body?.role || 'keep');
      const role: 'fallback' | 'primary' | 'inactive' | 'keep' =
        rawRole === 'primary' || rawRole === 'fallback' || rawRole === 'inactive' ? rawRole : 'keep';

      const status = saveOpenRouterConfig({ apiKey, modelId, role });
      emitChanged();
      res.json({
        ok: true,
        status,
        message:
          role === 'primary'
            ? 'OpenRouter saved and explicitly activated as Primary AI.'
            : 'OpenRouter saved securely on server. Built-in Gemini remains Primary unless you explicitly switch it.',
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to save OpenRouter configuration.'),
      });
    }
  });

  app.post('/api/admin/openrouter/model', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const modelId = String(req.body?.modelId || '').trim();
      if (!modelId) {
        res.status(400).json({ ok: false, error: 'Model ID is required.' });
        return;
      }
      const status = saveOpenRouterConfig({ modelId, role: 'keep' });
      emitChanged();
      res.json({ ok: true, status, message: `Selected OpenRouter model: ${modelId}` });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to update OpenRouter model.'),
      });
    }
  });

  app.post('/api/admin/openrouter/role', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const rawRole = String(req.body?.role || 'fallback');
      if (rawRole !== 'primary' && rawRole !== 'fallback' && rawRole !== 'inactive') {
        res.status(400).json({ ok: false, error: 'Role must be primary, fallback, or inactive.' });
        return;
      }
      const status = saveOpenRouterConfig({ role: rawRole });
      emitChanged();
      res.json({
        ok: true,
        status,
        message:
          rawRole === 'primary'
            ? 'OpenRouter set as Primary AI by Admin.'
            : rawRole === 'fallback'
            ? 'OpenRouter set as Fallback AI (Built-in Gemini stays Primary).'
            : 'OpenRouter disabled from active routing.',
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to update OpenRouter role.'),
      });
    }
  });

  app.post('/api/admin/openrouter/test-model', requireAdminPermission('lock.manage'), async (req, res) => {
    const modelId = typeof req.body?.modelId === 'string' && req.body.modelId.trim()
      ? req.body.modelId.trim()
      : undefined;
    const probe = await testOpenRouterModelHealth(modelId);
    emitChanged();
    res.status(probe.ok ? 200 : probe.httpStatus && probe.httpStatus >= 400 ? probe.httpStatus : 502).json(probe);
  });

  app.delete('/api/admin/openrouter', requireAdminPermission('lock.manage'), (_req, res) => {
    const deleted = deleteOpenRouterProvider();
    emitChanged();
    res.json({ ok: deleted });
  });
}
