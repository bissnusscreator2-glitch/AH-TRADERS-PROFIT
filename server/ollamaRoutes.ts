import type { Express } from 'express';
import { requireAdminPermission } from './auth.ts';
import {
  cancelOllamaDownload,
  checkOllamaServer,
  deleteOllamaModel,
  deleteOllamaProfile,
  detectOllamaStatusSnapshot,
  discoverOllamaModels,
  getOllamaDownloadStatus,
  getOllamaTelemetrySnapshot,
  inspectOllamaModel,
  listOllamaDownloadJobs,
  listPublicOllamaProfiles,
  pullOllamaModel,
  saveOllamaProfile,
  searchOllamaModelLibrary,
  testOllamaGeneration,
} from './ollamaService.ts';
import { getProviderPriorityConfig, updateProviderPriorityConfig } from './store.ts';
import { clearAiAnalysisCache } from './aiReliabilityStore.ts';
import { getAiHealthSummary } from './aiService.ts';
import { sanitizeAiSecretText } from './aiProviders.ts';

export function registerOllamaRoutes(
  app: Express,
  opts?: { broadcastAdminWs?: (ev: unknown) => void; broadcastWs?: (ev: unknown) => void }
): void {
  const emitChanged = () => {
    clearAiAnalysisCache();
    opts?.broadcastWs?.({ type: 'ai:engine-updated', payload: getAiHealthSummary() });
    opts?.broadcastAdminWs?.({ type: 'ai:ollama-updated', payload: getOllamaTelemetrySnapshot() });
  };

  // 1. List all saved Ollama connection profiles (remote credentials masked)
  app.get('/api/admin/ollama/profiles', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({
      ok: true,
      profiles: listPublicOllamaProfiles(),
      providerPriority: getProviderPriorityConfig(),
    });
  });

  // 2. Create or save new Ollama profile
  app.post('/api/admin/ollama/profiles', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const result = saveOllamaProfile(req.body || {});
      if (!result.ok) {
        res.status(400).json({ ok: false, error: result.error });
        return;
      }
      emitChanged();
      const safe = listPublicOllamaProfiles().find((p) => p.id === result.profile.id) || result.profile;
      res.status(201).json({ ok: true, profile: safe });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to save Ollama profile.'),
      });
    }
  });

  // 3. Update existing Ollama profile
  app.patch('/api/admin/ollama/profiles/:id', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const result = saveOllamaProfile({ ...req.body, id: req.params.id });
      if (!result.ok) {
        res.status(400).json({ ok: false, error: result.error });
        return;
      }
      emitChanged();
      const safe = listPublicOllamaProfiles().find((p) => p.id === result.profile.id) || result.profile;
      res.json({ ok: true, profile: safe });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to update Ollama profile.'),
      });
    }
  });

  // 4. Delete Ollama profile
  app.delete('/api/admin/ollama/profiles/:id', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const result = deleteOllamaProfile(req.params.id);
      if (!result.ok) {
        res.status(400).json({ ok: false, error: result.error });
        return;
      }
      emitChanged();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to delete Ollama profile.'),
      });
    }
  });

  // 5. Dynamic model discovery on a specific profile
  app.post('/api/admin/ollama/profiles/:id/discover', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const result = await discoverOllamaModels(req.params.id);
      emitChanged();
      res.status(result.ok ? 200 : result.httpStatus >= 400 ? result.httpStatus : 502).json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Ollama discovery failed.'),
      });
    }
  });

  // 5b. Check Ollama server reachability (/api/tags health check)
  app.get('/api/admin/ollama/status', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const profileId = typeof req.query.profileId === 'string' ? req.query.profileId.trim() : undefined;
      const result = await checkOllamaServer(profileId || undefined);
      emitChanged();
      res.status(result.ok ? 200 : result.httpStatus >= 400 ? result.httpStatus : 502).json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        online: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Ollama server check failed.'),
      });
    }
  });

  app.post('/api/admin/ollama/profiles/:id/check', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const result = await checkOllamaServer(req.params.id);
      emitChanged();
      res.status(result.ok ? 200 : result.httpStatus >= 400 ? result.httpStatus : 502).json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        online: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Ollama server check failed.'),
      });
    }
  });

  // 5c. Inspect installed model metadata via native POST /api/show
  app.post('/api/admin/ollama/profiles/:id/show', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const modelName = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
      if (!modelName) {
        res.status(400).json({ ok: false, error: 'model name is required.' });
        return;
      }
      const result = await inspectOllamaModel(req.params.id, modelName);
      res.status(result.ok ? 200 : result.httpStatus >= 400 ? result.httpStatus : 502).json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Ollama model inspection failed.'),
      });
    }
  });

  // 6. Live generation test on a specific profile
  app.post('/api/admin/ollama/profiles/:id/test', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const result = await testOllamaGeneration(req.params.id);
      emitChanged();
      res.status(result.ok ? 200 : result.httpStatus >= 400 ? result.httpStatus : 502).json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Ollama test failed.'),
      });
    }
  });

  // 7. Search Ollama official model library catalog
  app.get('/api/admin/ollama/library', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;
      const tag = typeof req.query.tag === 'string' ? req.query.tag : undefined;
      const maxRamGb = req.query.maxRamGb ? Number(req.query.maxRamGb) : undefined;
      const models = searchOllamaModelLibrary({ q, tag, maxRamGb });
      res.json({ ok: true, models, total: models.length });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Library search failed.'),
      });
    }
  });

  // 8. Pull / download model from library
  app.post('/api/admin/ollama/models/pull', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const profileId = typeof req.body?.profileId === 'string' ? req.body.profileId.trim() : '';
      const modelName = typeof req.body?.modelName === 'string' ? req.body.modelName.trim() : '';
      if (!profileId || !modelName) {
        res.status(400).json({ ok: false, error: 'profileId and modelName are required.' });
        return;
      }
      const result = await pullOllamaModel(profileId, modelName);
      emitChanged();
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Model pull request failed.'),
      });
    }
  });

  // 9. Check status of a download job
  app.get('/api/admin/ollama/models/pull/:jobId', requireAdminPermission('lock.manage'), (req, res) => {
    const job = getOllamaDownloadStatus(req.params.jobId);
    if (!job) {
      res.status(404).json({ ok: false, error: 'Download job not found.' });
      return;
    }
    res.json({ ok: true, job });
  });

  // 10. List all download jobs
  app.get('/api/admin/ollama/models/jobs', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ ok: true, jobs: listOllamaDownloadJobs() });
  });

  // 11. Cancel a download job
  app.post('/api/admin/ollama/models/pull/:jobId/cancel', requireAdminPermission('lock.manage'), (req, res) => {
    const result = cancelOllamaDownload(req.params.jobId);
    emitChanged();
    res.status(result.ok ? 200 : 400).json(result);
  });

  // 12. Delete an installed model from Ollama server
  app.delete('/api/admin/ollama/profiles/:profileId/models/:modelName', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const result = await deleteOllamaModel(req.params.profileId, req.params.modelName);
      emitChanged();
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Model deletion failed.'),
      });
    }
  });

  // 13. Central Ollama health & telemetry + full environment/fallback detection
  app.get('/api/admin/ollama/telemetry', requireAdminPermission('lock.manage'), async (req, res) => {
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
    const detection = await detectOllamaStatusSnapshot({ requestHost: hostHeader || undefined }).catch(() => null);
    res.json({
      ok: true,
      ...getOllamaTelemetrySnapshot(),
      detection,
      providerPriority: getProviderPriorityConfig(),
    });
  });

  // 14. Live Automatic Ollama Detection (Local PC vs Cloud Deployment + installed models + fallback state)
  app.get('/api/admin/ollama/detect', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const profileId = typeof req.query.profileId === 'string' ? req.query.profileId.trim() : undefined;
      const verifyGeneration = req.query.verifyGeneration === 'true';
      const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
      const detection = await detectOllamaStatusSnapshot({
        profileId: profileId || undefined,
        verifyGeneration,
        requestHost: hostHeader || undefined,
      });
      res.json({ ok: true, detection, providerPriority: getProviderPriorityConfig() });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Ollama environment detection failed.'),
      });
    }
  });

  // 15. Switch Ollama execution mode & Local-First priority
  app.post('/api/admin/ollama/mode', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const modeRaw = req.body?.ollamaExecutionMode;
      const localFirstRaw = req.body?.localFirst;
      const updated = updateProviderPriorityConfig({
        ...(modeRaw === 'auto' || modeRaw === 'local_pc' || modeRaw === 'cloud'
          ? { ollamaExecutionMode: modeRaw }
          : {}),
        ...(typeof localFirstRaw === 'boolean' ? { localFirst: localFirstRaw } : {}),
      });
      const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
      const detection = await detectOllamaStatusSnapshot({ requestHost: hostHeader || undefined });
      emitChanged();
      res.json({ ok: true, providerPriority: updated, detection });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to update Ollama execution mode.'),
      });
    }
  });
}
