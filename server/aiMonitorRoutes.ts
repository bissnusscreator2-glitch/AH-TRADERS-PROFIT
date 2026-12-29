import type { Express } from 'express';
import { requireAdminPermission, type AuthedRequest } from './auth.ts';
import {
  addCustomAiProvider,
  computeCustomProviderHealthStatus,
  deleteCustomAiProvider,
  getActiveCustomAiProvider,
  getAdminSettings,
  getCustomAiProviderById,
  getFallbackCustomAiProvider,
  getProviderPriorityConfig,
  isBuiltinGeminiEnabled,
  listCustomAiProviderSummaries,
  recordCustomAiProviderTelemetry,
  setActiveCustomAiProvider,
  setBuiltinGeminiEnabled,
  setCustomAiProviderEnabled,
  setFallbackCustomAiProvider,
  updateCustomAiProvider,
  updateProviderPriorityConfig,
} from './store.ts';
import {
  cleanupProviderReferences,
  getAiSelectionsOverview,
  getModulesUsingProvider,
} from './aiSelectionsStore.ts';
import {
  AI_TEST_PROBE_PROMPT,
  AiProviderError,
  DEFAULT_PRIMARY_GEMINI_MODEL,
  PROVIDER_PRESETS,
  generateProviderText,
  normalizeProviderType,
  recordEngineCircuitOutcome,
  resetEngineCircuit,
  sanitizeAiSecretText,
  stripModelsPrefix,
  validateProviderBaseUrl,
} from './aiProviders.ts';
import {
  clearAiAnalysisCache,
  clearLocalProviderQuotaPause,
  getAiErrorMonitorCounts,
  getAiReliabilityControls,
  getProviderHealthList,
  getQuotaStatusSnapshot,
  listAiErrorMonitorEntries,
  recordAiProviderError,
  recordAiProviderSuccess,
  setAiErrorMonitorStatus,
  updateAiReliabilityControls,
} from './aiReliabilityStore.ts';
import { getAiHealthSummary } from './aiService.ts';
import type { AiProviderType } from '../src/types/trading.ts';

function normalizeTestBadge(ok: boolean, category?: string, httpStatus?: number | null): string {
  if (ok) return 'CONNECTION SUCCESSFUL';
  if (httpStatus === 401 || category === 'INVALID_API_KEY' || category === 'AUTHENTICATION_FAILED') {
    return 'INVALID API KEY';
  }
  if (httpStatus === 404 || category === 'MODEL_UNAVAILABLE' || category === 'MODEL_NOT_FOUND') {
    return 'MODEL UNAVAILABLE';
  }
  if (
    httpStatus === 429 ||
    category === 'RATE_LIMITED' ||
    category === 'QUOTA_EXCEEDED' ||
    category === 'DAILY_QUOTA_EXHAUSTED' ||
    category === 'RATE_LIMIT_EXCEEDED'
  ) {
    return 'RATE LIMIT EXCEEDED';
  }
  return 'CONNECTION FAILED';
}

export function registerAiMonitorRoutes(
  app: Express,
  opts?: { broadcastAdminWs?: (ev: unknown) => void; broadcastWs?: (ev: unknown) => void }
): void {
  const emitEngineChanged = () => {
    clearAiAnalysisCache();
    opts?.broadcastWs?.({ type: 'ai:engine-updated', payload: getAiHealthSummary() });
    opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
  };

  // -------------------------------------------------------------------------
  // 1. AI ERROR MONITOR (ADMIN PANEL → LOCK AI → AI ERROR MONITOR)
  // -------------------------------------------------------------------------
  app.get('/api/admin/ai-monitor/errors', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'ALL';
    const category = typeof req.query.category === 'string' ? req.query.category : 'ALL';
    const providerId = typeof req.query.providerId === 'string' ? req.query.providerId : '';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json({
      errors: listAiErrorMonitorEntries({ status, category, providerId, q }),
      counts: getAiErrorMonitorCounts(),
      quota: getQuotaStatusSnapshot(getActiveCustomAiProvider()?.id || 'builtin-gemini'),
    });
  });

  app.post('/api/admin/ai-monitor/errors/:id/resolve', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const updated = setAiErrorMonitorStatus(id, 'RESOLVED', actor);
    if (!updated) {
      res.status(404).json({ error: 'AI error record not found.' });
      return;
    }
    res.json({ ok: true, entry: updated, counts: getAiErrorMonitorCounts() });
  });

  app.post('/api/admin/ai-monitor/errors/:id/reopen', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const actor = req.session!.displayName || req.session!.adminUserId || req.session!.sub;
    const updated = setAiErrorMonitorStatus(id, 'OPEN', actor);
    if (!updated) {
      res.status(404).json({ error: 'AI error record not found.' });
      return;
    }
    res.json({ ok: true, entry: updated, counts: getAiErrorMonitorCounts() });
  });

  // -------------------------------------------------------------------------
  // 2. PROVIDER LIST, QUOTA STATUS & RELIABILITY CONTROLS
  // -------------------------------------------------------------------------
  app.get('/api/admin/ai-monitor/providers', requireAdminPermission('lock.manage'), (_req, res) => {
    const activeCustom = getActiveCustomAiProvider();
    const fallbackCustom = getFallbackCustomAiProvider();
    const adminCfg = getAdminSettings();
    const healthRows = getProviderHealthList();
    const healthMap = new Map(healthRows.map((h) => [h.providerId, h]));

    const builtinModel =
      !adminCfg.aiModel || adminCfg.aiModel.toLowerCase() === 'gemini-3.5-flash-lite'
        ? DEFAULT_PRIMARY_GEMINI_MODEL
        : stripModelsPrefix(adminCfg.aiModel);

    const builtinHealth = healthMap.get('builtin-gemini') || null;
    const builtinKeyPresent = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 10 && !/^your[_-]/i.test(process.env.GEMINI_API_KEY.trim()));
    const builtinEnabled = isBuiltinGeminiEnabled();
    const builtinStatus =
      !builtinKeyPresent
        ? 'UNAVAILABLE'
        : builtinHealth?.quotaState === 'DAILY_QUOTA_EXHAUSTED' || builtinHealth?.quotaState === 'RATE_LIMITED_TEMP'
        ? 'QUOTA_EXCEEDED'
        : builtinHealth?.quotaState === 'AUTH_FAILED'
        ? 'AUTHENTICATION_FAILED'
        : builtinHealth?.lastSuccessAt
        ? 'HEALTHY'
        : 'UNVERIFIED';

    const customSummaries = listCustomAiProviderSummaries().map((p) => {
      const qh = healthMap.get(p.id) || null;
      return {
        ...p,
        isActive: activeCustom?.id === p.id,
        isFallback: fallbackCustom?.id === p.id,
        enabled: p.enabled !== false,
        configured: Boolean(p.configured),
        keyConfigured: Boolean(p.configured),
        healthStatus: computeCustomProviderHealthStatus(p as never),
        quotaHealth: qh,
      };
    });

    res.json({
      controls: getAiReliabilityControls(),
      providerPriority: getProviderPriorityConfig(),
      presets: Object.values(PROVIDER_PRESETS),
      activeProviderId: activeCustom?.id || 'builtin-gemini',
      fallbackProviderId: fallbackCustom?.id || null,
      builtin: {
        id: 'builtin-gemini',
        name: 'Built-in Gemini',
        providerType: 'gemini',
        modelId: builtinModel,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        keyConfigured: builtinKeyPresent,
        configured: builtinKeyPresent,
        enabled: builtinEnabled,
        healthStatus: builtinStatus,
        maskedKey: builtinKeyPresent ? 'AIza•••• (server env secret)' : 'Not configured',
        isActive: !activeCustom,
        quotaHealth: builtinHealth,
      },
      customProviders: customSummaries,
      quota: getQuotaStatusSnapshot(activeCustom?.id || 'builtin-gemini'),
    });
  });

  app.patch('/api/admin/ai-monitor/controls', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const controls = updateAiReliabilityControls({
      ...(typeof req.body?.autoFallbackEnabled === 'boolean'
        ? { autoFallbackEnabled: req.body.autoFallbackEnabled }
        : {}),
      ...(typeof req.body?.autoRequestsEnabled === 'boolean'
        ? { autoRequestsEnabled: req.body.autoRequestsEnabled }
        : {}),
      ...(typeof req.body?.dedupeCacheTtlSec === 'number'
        ? { dedupeCacheTtlSec: req.body.dedupeCacheTtlSec }
        : {}),
    });
    emitEngineChanged();
    res.json({ ok: true, controls });
  });

  // -------------------------------------------------------------------------
  // 3. HOT-SWAP PROVIDER (Preserves ALL prompts, strategies, ICT, charts, DB, history!)
  // -------------------------------------------------------------------------
  app.post('/api/admin/ai-monitor/providers/hot-swap', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    try {
      const id = typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim() : null;
      const name = String(req.body?.name || '').trim().slice(0, 60);
      const modelId = stripModelsPrefix(String(req.body?.modelId || '').trim());
      const rawKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
      const rawBaseUrl = String(req.body?.baseUrl || '').trim();
      const rawType = String(req.body?.providerType || 'gemini').trim().toLowerCase() as AiProviderType;
      const activateNow = req.body?.activate === true;
      const setAsFallback = req.body?.setAsFallback === true;

      if (!name || !modelId) {
        res.status(400).json({ error: 'Provider name and Model ID are required.' });
        return;
      }

      const routing = normalizeProviderType({
        providerType: rawType,
        baseUrl: rawBaseUrl,
        modelId,
        apiKey: rawKey,
      });
      const validatedBaseUrl = validateProviderBaseUrl(rawBaseUrl, routing.providerType);

      let summary;
      if (id && id !== 'builtin-gemini') {
        const updated = updateCustomAiProvider(id, {
          name,
          protocol: routing.protocol,
          providerType: routing.providerType,
          baseUrl: validatedBaseUrl,
          modelId,
          ...(rawKey ? { apiKey: rawKey } : {}),
        });
        if (!updated) {
          res.status(404).json({ error: 'Provider not found.' });
          return;
        }
        summary = updated;
        clearLocalProviderQuotaPause(id);
        resetEngineCircuit(id);
      } else {
        const isOllamaNew = routing.providerType === 'ollama' || /11434|ollama/i.test(rawBaseUrl);
        if (!rawKey && !isOllamaNew) {
          res.status(400).json({ error: 'API key is required when adding a new provider.' });
          return;
        }
        summary = addCustomAiProvider({
          name,
          protocol: routing.protocol,
          providerType: routing.providerType,
          baseUrl: validatedBaseUrl,
          modelId,
          apiKey: rawKey,
          activate: activateNow,
        });
      }

      if (activateNow) {
        setActiveCustomAiProvider(summary.id);
      }
      if (setAsFallback) {
        setFallbackCustomAiProvider(summary.id);
      }

      emitEngineChanged();
      res.json({
        ok: true,
        provider: summary,
        message: 'Provider configuration saved. Existing strategies, ICT/SMC rules, indicators, charts, and error history were preserved.',
      });
    } catch (err) {
      res.status(400).json({
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to save provider configuration.'),
      });
    }
  });

  app.post('/api/admin/ai-monitor/providers/:id/activate', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const role = req.body?.role === 'fallback' ? 'fallback' : 'primary';

    if (id === 'builtin-gemini') {
      if (role === 'primary') {
        setActiveCustomAiProvider(null);
      } else {
        setFallbackCustomAiProvider(null);
      }
    } else {
      const existing = getCustomAiProviderById(id);
      if (!existing) {
        res.status(404).json({ error: 'Provider not found.' });
        return;
      }
      if (role === 'primary') {
        setActiveCustomAiProvider(id);
      } else {
        setFallbackCustomAiProvider(id);
      }
    }
    emitEngineChanged();
    res.json({ ok: true, activeProviderId: getActiveCustomAiProvider()?.id || 'builtin-gemini', fallbackProviderId: getFallbackCustomAiProvider()?.id || null });
  });

  app.put('/api/admin/ai-monitor/providers/priority', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const next = updateProviderPriorityConfig({
      ...(typeof req.body?.localFirst === 'boolean' ? { localFirst: req.body.localFirst } : {}),
      ...(Array.isArray(req.body?.orderedProviderIds) ? { orderedProviderIds: req.body.orderedProviderIds } : {}),
      ...(typeof req.body?.autoFallbackOnQuota === 'boolean' ? { autoFallbackOnQuota: req.body.autoFallbackOnQuota } : {}),
      ...(typeof req.body?.quotaRecoveryCooldownSec === 'number' ? { quotaRecoveryCooldownSec: req.body.quotaRecoveryCooldownSec } : {}),
      ...(req.body?.ollamaExecutionMode === 'auto' || req.body?.ollamaExecutionMode === 'local_pc' || req.body?.ollamaExecutionMode === 'cloud'
        ? { ollamaExecutionMode: req.body.ollamaExecutionMode }
        : {}),
    });
    emitEngineChanged();
    res.json({ ok: true, providerPriority: next });
  });

  app.post('/api/admin/ai-monitor/providers/:id/toggle', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '').trim();
    const desired = typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined;
    if (id === 'builtin-gemini') {
      const next = desired ?? !isBuiltinGeminiEnabled();
      setBuiltinGeminiEnabled(next);
      emitEngineChanged();
      res.json({ ok: true, id, enabled: next });
      return;
    }
    const existing = getCustomAiProviderById(id);
    if (!existing) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    const next = desired ?? !(existing.enabled !== false);
    const updated = setCustomAiProviderEnabled(id, next);
    emitEngineChanged();
    res.json({ ok: true, id, enabled: next, provider: updated });
  });

  app.delete('/api/admin/ai-monitor/providers/:id', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    if (id === 'builtin-gemini') {
      res.status(400).json({ error: 'Built-in Gemini cannot be deleted.' });
      return;
    }
    const existing = getCustomAiProviderById(id);
    if (!existing) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    const dependentModules = getModulesUsingProvider(id);
    const forceDelete = req.query.force === 'true' || req.body?.confirm === true;
    if (dependentModules.length > 0 && !forceDelete) {
      res.status(409).json({
        ok: false,
        requiresConfirmation: true,
        dependentModules,
        error: `Provider "${existing.name}" is referenced by ${dependentModules.length} AI module(s): ${dependentModules.map((d) => d.moduleName).join(', ')}. Confirm to remove only this provider.`,
      });
      return;
    }
    cleanupProviderReferences(id);
    const deleted = deleteCustomAiProvider(id);
    if (!deleted) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    emitEngineChanged();
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // 4. REAL TEST CONNECTION PROBE (Bypasses local pause to verify true recovery)
  // -------------------------------------------------------------------------
  app.post('/api/admin/ai-monitor/providers/:id/test', requireAdminPermission('lock.manage'), async (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const startedAt = Date.now();
    let engineName = 'Built-in Gemini';
    let providerType: AiProviderType = 'gemini';
    let protocol: 'gemini' | 'openai' | 'anthropic' = 'gemini';
    let baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
    let modelId = DEFAULT_PRIMARY_GEMINI_MODEL;
    let apiKey = '';

    if (id === 'builtin-gemini') {
      apiKey = String(process.env.GEMINI_API_KEY || '').trim();
      const cfgModel = getAdminSettings().aiModel;
      modelId =
        !cfgModel || cfgModel.toLowerCase() === 'gemini-3.5-flash-lite'
          ? DEFAULT_PRIMARY_GEMINI_MODEL
          : stripModelsPrefix(cfgModel);
      if (!apiKey) {
        const entry = recordAiProviderError({
          providerId: 'builtin-gemini',
          providerName: engineName,
          providerType,
          modelId,
          endpointUrl: baseUrl,
          httpStatus: 401,
          legacyCategory: 'INVALID_API_KEY',
          rawMessage: 'Built-in GEMINI_API_KEY is not configured in server secrets.',
          affectedModule: 'Admin Test Connection',
        });
        res.status(401).json({
          ok: false,
          badge: 'INVALID API KEY',
          httpStatus: 401,
          latencyMs: Date.now() - startedAt,
          errorMessage: entry.exactProviderMessage,
          errorRecord: entry,
        });
        return;
      }
    } else {
      const custom = getCustomAiProviderById(id);
      if (!custom) {
        res.status(404).json({ error: 'Provider not found.' });
        return;
      }
      engineName = custom.name;
      providerType = custom.providerType || (custom.protocol === 'anthropic' ? 'anthropic' : custom.protocol === 'gemini' ? 'gemini' : 'openai');
      protocol = custom.protocol;
      baseUrl = custom.baseUrl;
      modelId = stripModelsPrefix(custom.modelId);
      apiKey = custom.apiKey;
    }

    try {
      const result = await generateProviderText(
        { id, name: engineName, protocol, providerType, baseUrl, modelId, apiKey },
        {
          systemInstruction: 'Connectivity test only. Reply with the exact confirmation string.',
          prompt: AI_TEST_PROBE_PROMPT,
          thinkingLevel: 'LOW',
          maxOutputTokens: 512,
          timeoutMs: 18_000,
          disableThinking: true,
        }
      );

      recordEngineCircuitOutcome(id, true, false);
      recordAiProviderSuccess({
        providerId: id,
        providerName: engineName,
        providerType: result.providerType,
        modelId,
        httpStatus: result.httpStatus,
      });
      if (id !== 'builtin-gemini') {
        recordCustomAiProviderTelemetry(id, {
          kind: 'TEST',
          ok: true,
          httpStatus: result.httpStatus,
          latencyMs: result.latencyMs,
        });
      }
      emitEngineChanged();
      res.json({
        ok: true,
        badge: 'CONNECTION SUCCESSFUL',
        providerName: engineName,
        modelId,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
        responsePreview: sanitizeAiSecretText(result.text).slice(0, 120),
      });
    } catch (err) {
      const isProv = err instanceof AiProviderError;
      const httpStatus = isProv ? err.statusCode : 502;
      const category = isProv ? err.aiCategory : 'PROVIDER_UNAVAILABLE';
      const rawMsg = sanitizeAiSecretText(err instanceof Error ? err.message : String(err));
      const latencyMs = Date.now() - startedAt;

      const errorRecord = recordAiProviderError({
        providerId: id,
        providerName: engineName,
        providerType,
        modelId,
        endpointUrl: baseUrl,
        httpStatus,
        legacyCategory: category,
        rawMessage: rawMsg,
        affectedModule: 'Admin Test Connection',
      });
      if (id !== 'builtin-gemini') {
        recordCustomAiProviderTelemetry(id, {
          kind: 'TEST',
          ok: false,
          httpStatus,
          latencyMs,
          errorCategory: category,
          errorMessage: rawMsg,
        });
      }
      emitEngineChanged();
      res.status(httpStatus >= 400 && httpStatus < 600 ? httpStatus : 502).json({
        ok: false,
        badge: normalizeTestBadge(false, errorRecord.errorCategory, httpStatus),
        providerName: engineName,
        modelId,
        httpStatus,
        latencyMs,
        errorCategory: errorRecord.errorCategory,
        errorMessage: errorRecord.exactProviderMessage,
        errorRecord,
      });
    }
  });

  // Explicit reset of LOCAL pause state ONLY (does NOT bypass Google's actual quota limits)
  app.post('/api/admin/ai-monitor/providers/:id/reset-local-quota', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    clearLocalProviderQuotaPause(id);
    resetEngineCircuit(id);
    emitEngineChanged();
    res.json({
      ok: true,
      message: 'Local pause guard cleared. Note: this does NOT bypass provider-side quota limits — run TEST CONNECTION to verify actual provider recovery.',
      quota: getQuotaStatusSnapshot(getActiveCustomAiProvider()?.id || 'builtin-gemini'),
    });
  });
}
