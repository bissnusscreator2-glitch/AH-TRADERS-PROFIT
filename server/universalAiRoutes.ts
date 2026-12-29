import type { Express, Request } from 'express';
import { requireAdminPermission } from './auth.ts';
import {
  getAiUsageSummary,
  getFreeProviderDirectoryWithLiveStatus,
  getRequiredCapabilitiesForModule,
  validateModelCompatibility,
} from './aiProviderDirectory.ts';
import { getAiSelectionsOverview, isValidAiModuleId } from './aiSelectionsStore.ts';
import { getModelHealthList, getProviderHealthList } from './aiReliabilityStore.ts';
import {
  ALL_CONFLUENCE_GROUP_IDS,
  ALL_STRATEGY_IDS,
  getDefaultStrategyEngineConfig,
  getStrategyEngineConfig,
  updateStrategyEngineConfig,
} from './strategyConfigStore.ts';
import { evaluateMultiStrategyEngine } from './multiStrategyEngine.ts';
import { findInstrumentMeta, getMarketCandles, resolveMarketSymbol } from './marketData.ts';
import { analyzeTechnicalSnapshot } from './taEngine.ts';
import {
  addCustomAiProvider,
  addAuditLog,
  deleteCustomAiProvider,
  getCustomAiProviderById,
  setActiveCustomAiProvider,
  updateCustomAiProvider,
} from './store.ts';
import {
  AiProviderError,
  discoverProviderModels,
  normalizeProviderType,
  sanitizeAiSecretText,
} from './aiProviders.ts';
import {
  addManualModelToProvider,
  deleteUniversalMeta,
  listUniversalFailoverLogs,
  listUniversalProviderViews,
  mergeDiscoveredModelsForProvider,
  removeModelFromProvider,
  runUniversalConnectionTest,
  runUniversalGenerationTest,
  sanitizeCustomHeaders,
  sanitizeDottedPath,
  sanitizeRestPath,
  toUniversalProviderView,
  updateModelInProvider,
  upsertUniversalMeta,
  validateUniversalBaseUrl,
} from './universalProviderStore.ts';
import type {
  CustomRestMappingConfig,
  UniversalAuthMethod,
  UniversalProtocol,
} from '../src/types/universalProvider.ts';
import type { Timeframe } from '../src/types/trading.ts';
import type {
  ModelCapability,
  StrategyEngineConfig,
} from '../src/types/aiProviderDirectory.ts';

function getAdminActor(req: Request): string {
  const r = req as Request & { adminUser?: { email?: string; displayName?: string; id?: string } };
  return r.adminUser?.displayName || r.adminUser?.email || r.adminUser?.id || 'ADMIN';
}

const VALID_TIMEFRAMES = new Set<string>(['1m', '3m', '5m', '15m', '30m', '1H', '4H', '1D', '1W', '1M']);

export function registerUniversalAiRoutes(
  app: Express,
  opts?: { broadcastAdminWs?: (ev: unknown) => void }
): void {
  // 1. Free AI Provider Directory (with live configured status, NEVER exposes raw API keys)
  app.get('/api/admin/ai-management/directory', requireAdminPermission('lock.manage'), (_req, res) => {
    const directory = getFreeProviderDirectoryWithLiveStatus();
    res.json({
      ok: true,
      providers: directory,
      total: directory.length,
      fetchedAt: new Date().toISOString(),
    });
  });

  // 2. AI Usage Monitor
  app.get('/api/admin/ai-management/usage', requireAdminPermission('lock.manage'), (_req, res) => {
    const usage = getAiUsageSummary();
    res.json({
      ok: true,
      usage,
    });
  });

  // 3. Unified Provider & Model Health Monitor (8-state visibility)
  app.get('/api/admin/ai-management/health', requireAdminPermission('lock.manage'), (_req, res) => {
    const overview = getAiSelectionsOverview();
    const providerHealth = getProviderHealthList();
    const modelHealth = getModelHealthList();
    res.json({
      ok: true,
      providers: overview.providers,
      providerHealth,
      modelHealth,
      summary: overview.summary,
      fetchedAt: new Date().toISOString(),
    });
  });

  // 4. Filterable Model Registry with capability & free-tier filters + module compatibility check
  app.get('/api/admin/ai-management/models', requireAdminPermission('lock.manage'), (req, res) => {
    const overview = getAiSelectionsOverview();
    const capabilityFilter = String(req.query.capability || '').trim().toUpperCase();
    const providerTypeFilter = String(req.query.providerType || '').trim().toLowerCase();
    const freeOnly = String(req.query.freeOnly || '').toLowerCase() === 'true';
    const q = String(req.query.q || '').trim().toLowerCase();
    const moduleIdParam = String(req.query.moduleId || '').trim();
    const validModuleId = isValidAiModuleId(moduleIdParam) ? moduleIdParam : null;

    const freeClassifications = new Set([
      'PERMANENT_FREE_TIER',
      'LIMITED_FREE_ALLOCATION',
      'TRIAL_CREDITS',
      'PROTOTYPE_ACCESS',
    ]);

    const models = overview.models
      .filter((m) => {
        if (providerTypeFilter && m.providerType.toLowerCase() !== providerTypeFilter) return false;
        if (freeOnly) {
          const isFreeOrFreeRouter =
            freeClassifications.has(String(m.freeTierClassification || '')) ||
            /:free$/i.test(m.modelId) ||
            m.modelId === 'openrouter/free';
          if (!isFreeOrFreeRouter) return false;
        }
        if (capabilityFilter) {
          const caps = Array.isArray(m.capabilities) ? m.capabilities : [];
          if (!caps.includes(capabilityFilter)) return false;
        }
        if (q) {
          const hay = `${m.providerName} ${m.providerType} ${m.modelId} ${m.label}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((m) => ({
        ...m,
        compatibility: validModuleId
          ? validateModelCompatibility(
              validModuleId,
              (m.capabilities || []) as ModelCapability[]
            )
          : undefined,
      }));

    res.json({
      ok: true,
      models,
      total: models.length,
      requiredCapabilities: validModuleId ? getRequiredCapabilitiesForModule(validModuleId) : undefined,
      fetchedAt: new Date().toISOString(),
    });
  });

  // 5. Strategy Engine Configuration — Read
  app.get('/api/admin/strategy-engine/config', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({
      ok: true,
      config: getStrategyEngineConfig(),
      defaults: getDefaultStrategyEngineConfig(),
      strategyIds: ALL_STRATEGY_IDS,
      confluenceGroupIds: ALL_CONFLUENCE_GROUP_IDS,
    });
  });

  // 6. Strategy Engine Configuration — Save (validated + audited)
  app.post('/api/admin/strategy-engine/config', requireAdminPermission('lock.manage'), (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Partial<StrategyEngineConfig>;
    const actor = getAdminActor(req);
    const prev = getStrategyEngineConfig();
    const updated = updateStrategyEngineConfig(body, actor);

    const riskOrLiveChanged =
      prev.liveExecutionEnabled !== updated.liveExecutionEnabled ||
      prev.maxRiskPct !== updated.maxRiskPct ||
      prev.newsLockoutEnabled !== updated.newsLockoutEnabled;

    addAuditLog(
      actor,
      riskOrLiveChanged ? 'STRATEGY_RISK_CONFIG_UPDATED' : 'STRATEGY_ENGINE_CONFIG_UPDATED',
      'MULTI_STRATEGY_ENGINE',
      `Live=${updated.liveExecutionEnabled ? 'ENABLED' : 'LOCKED_OFF'}, MaxRisk=${updated.maxRiskPct}%, BuyTh=${updated.buyThreshold}, SellTh=${updated.sellThreshold}, RequireICT=${updated.requireIctForAllStrategies}`
    );

    opts?.broadcastAdminWs?.({
      type: 'strategy-engine:config-updated',
      payload: updated,
    });

    res.json({
      ok: true,
      config: updated,
      message: riskOrLiveChanged
        ? 'Multi-Strategy Engine & risk safety controls saved and audited.'
        : 'Multi-Strategy Engine configuration saved.',
    });
  });

  // 7. Live Deterministic Multi-Strategy Evaluation (ZERO AI tokens used!)
  app.post('/api/admin/strategy-engine/evaluate', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const rawSymbol = String(req.body?.symbol || 'BTCUSDT').trim();
      const rawTf = String(req.body?.timeframe || '15m').trim();
      const symbol = resolveMarketSymbol(rawSymbol);
      const timeframe = (VALID_TIMEFRAMES.has(rawTf) ? rawTf : '15m') as Timeframe;
      const inst = findInstrumentMeta(symbol);

      const candlePack = await getMarketCandles(symbol, timeframe);
      let snapshot;
      try {
        snapshot = await analyzeTechnicalSnapshot(symbol, timeframe);
      } catch {
        snapshot = undefined;
      }

      const evaluation = evaluateMultiStrategyEngine({
        symbol,
        timeframe,
        candles: candlePack.candles,
        snapshot,
        decimals: inst?.decimals ?? 4,
        newsBlocked: Boolean(snapshot?.methodologies?.newsRisk?.hasHighImpactRisk),
        newsReason: snapshot?.methodologies?.newsRisk?.warning || null,
      });

      res.json({
        ok: true,
        source: candlePack.source,
        candleCount: candlePack.candles.length,
        evaluation,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Deterministic evaluation failed.',
      });
    }
  });

  // =========================================================================
  // 8. UNIVERSAL AI PROVIDER MANAGER (Extends existing Custom Providers)
  // =========================================================================

  const ALLOWED_PROTOCOLS = new Set<UniversalProtocol>([
    'openai',
    'openai_responses',
    'anthropic',
    'gemini',
    'custom_rest',
  ]);
  const ALLOWED_AUTH_METHODS = new Set<UniversalAuthMethod>([
    'bearer',
    'x-api-key',
    'x-goog-api-key',
    'custom_header',
    'query_param',
    'none',
  ]);

  const toBaseProtocol = (proto: UniversalProtocol): 'openai' | 'anthropic' | 'gemini' =>
    proto === 'anthropic' ? 'anthropic' : proto === 'gemini' ? 'gemini' : 'openai';

  const parseCustomRest = (raw: unknown): CustomRestMappingConfig | undefined => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const o = raw as Record<string, unknown>;
    const endpointPath = sanitizeRestPath(String(o.endpointPath || '/'), '/');
    const promptField = sanitizeDottedPath(String(o.promptField || 'prompt'));
    const textPath = sanitizeDottedPath(String(o.textPath || 'text'));
    return {
      endpointPath,
      promptField,
      textPath,
      ...(o.systemField ? { systemField: sanitizeDottedPath(String(o.systemField)) } : {}),
      ...(o.modelField ? { modelField: sanitizeDottedPath(String(o.modelField)) } : {}),
      ...(o.maxTokensField ? { maxTokensField: sanitizeDottedPath(String(o.maxTokensField)) } : {}),
      ...(o.modelListPath ? { modelListPath: sanitizeRestPath(String(o.modelListPath), '') } : {}),
    };
  };

  app.get('/api/admin/universal-providers', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({
      ok: true,
      providers: listUniversalProviderViews(),
      failoverLogs: listUniversalFailoverLogs(50),
      supportedProtocols: [
        { id: 'openai', label: 'OpenAI-Compatible Chat Completions' },
        { id: 'openai_responses', label: 'OpenAI-Compatible Responses API' },
        { id: 'anthropic', label: 'Anthropic Messages API' },
        { id: 'gemini', label: 'Google Gemini Native API' },
        { id: 'custom_rest', label: 'Custom REST API (Safe JSON Mapping)' },
      ],
      fetchedAt: new Date().toISOString(),
    });
  });

  app.post('/api/admin/universal-providers', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const name = String(body.name || '').trim();
      const rawBaseUrl = String(body.baseUrl || '').trim();
      const rawApiKey = String(body.apiKey || '').trim().replace(/^['"]|['"]$/g, '');
      const rawProtocol = String(body.protocol || 'openai').trim() as UniversalProtocol;
      const rawAuthMethod = String(body.authMethod || 'bearer').trim() as UniversalAuthMethod;
      const modelId = String(body.modelId || '').trim();
      const enabled = body.enabled !== false;

      if (!name || !rawBaseUrl) {
        res.status(400).json({ ok: false, error: 'Provider Display Name and Base URL are required.' });
        return;
      }
      if (!ALLOWED_PROTOCOLS.has(rawProtocol)) {
        res.status(400).json({ ok: false, error: 'Unsupported API protocol. A dedicated adapter may be required.' });
        return;
      }
      if (!ALLOWED_AUTH_METHODS.has(rawAuthMethod)) {
        res.status(400).json({ ok: false, error: 'Unsupported authentication method.' });
        return;
      }

      const baseProtocol = toBaseProtocol(rawProtocol);
      const routing = normalizeProviderType({
        providerType: typeof body.providerType === 'string' ? body.providerType : undefined,
        protocol: baseProtocol,
        baseUrl: rawBaseUrl,
        modelId,
        apiKey: rawApiKey,
      });

      const safeBaseUrl = validateUniversalBaseUrl(rawBaseUrl, routing.providerType);
      const customHeaders = sanitizeCustomHeaders(body.customHeaders);
      const customRestConfig = rawProtocol === 'custom_rest' ? parseCustomRest(body.customRestConfig) : undefined;

      // Save strictly inactive so adding a new provider never overwrites the working active engine
      const created = addCustomAiProvider({
        name,
        protocol: baseProtocol,
        providerType: routing.providerType,
        baseUrl: safeBaseUrl,
        modelId,
        apiKey: rawAuthMethod === 'none' ? '' : rawApiKey,
        activate: false,
      });
      if (!enabled) {
        updateCustomAiProvider(created.id, { enabled: false });
      }
      upsertUniversalMeta(created.id, {
        protocol: rawProtocol,
        authMethod: rawAuthMethod,
        authHeaderName: typeof body.authHeaderName === 'string' ? body.authHeaderName.trim().slice(0, 64) : undefined,
        authQueryParam: typeof body.authQueryParam === 'string' ? body.authQueryParam.trim().slice(0, 64) : undefined,
        customHeaders,
        organizationId: typeof body.organizationId === 'string' ? body.organizationId.trim().slice(0, 128) : undefined,
        apiVersion: typeof body.apiVersion === 'string' ? body.apiVersion.trim().slice(0, 64) : undefined,
        timeoutMs: Number(body.timeoutMs) || 30_000,
        customRestConfig,
        manualModelIds: modelId ? [modelId] : [],
      });

      const actor = getAdminActor(req);
      addAuditLog(actor, 'UNIVERSAL_PROVIDER_ADDED', name, `${rawProtocol} · ${safeBaseUrl} · model=${modelId || '(none)'}`);
      opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
      res.status(201).json({ ok: true, provider: toUniversalProviderView(created.id) });
    } catch (err) {
      const status = err instanceof AiProviderError ? err.statusCode : 400;
      res.status(status).json({ ok: false, error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to add provider.') });
    }
  });

  app.patch('/api/admin/universal-providers/:id', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const existing = getCustomAiProviderById(req.params.id);
      if (!existing) {
        res.status(404).json({ ok: false, error: 'Provider not found.' });
        return;
      }
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const nextProto = (typeof body.protocol === 'string' ? body.protocol.trim() : undefined) as UniversalProtocol | undefined;
      if (nextProto && !ALLOWED_PROTOCOLS.has(nextProto)) {
        res.status(400).json({ ok: false, error: 'Unsupported API protocol.' });
        return;
      }
      const nextAuth = (typeof body.authMethod === 'string' ? body.authMethod.trim() : undefined) as UniversalAuthMethod | undefined;
      if (nextAuth && !ALLOWED_AUTH_METHODS.has(nextAuth)) {
        res.status(400).json({ ok: false, error: 'Unsupported auth method.' });
        return;
      }

      const rawBaseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : existing.baseUrl;
      const baseProtocol = nextProto ? toBaseProtocol(nextProto) : existing.protocol;
      const routing = normalizeProviderType({
        providerType: typeof body.providerType === 'string' ? body.providerType : existing.providerType,
        protocol: baseProtocol,
        baseUrl: rawBaseUrl,
        modelId: typeof body.modelId === 'string' ? body.modelId.trim() : existing.modelId,
        apiKey: existing.apiKey,
      });
      const safeBaseUrl = validateUniversalBaseUrl(rawBaseUrl, routing.providerType);
      const nextApiKey = typeof body.apiKey === 'string' && body.apiKey.trim()
        ? body.apiKey.trim().replace(/^['"]|['"]$/g, '')
        : '';

      updateCustomAiProvider(existing.id, {
        ...(typeof body.name === 'string' && body.name.trim() ? { name: body.name.trim() } : {}),
        protocol: baseProtocol,
        providerType: routing.providerType,
        baseUrl: safeBaseUrl,
        ...(typeof body.modelId === 'string' ? { modelId: body.modelId.trim() } : {}),
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(nextApiKey ? { apiKey: nextApiKey } : {}),
      });

      const metaPatch: Record<string, unknown> = {};
      if (nextProto) metaPatch.protocol = nextProto;
      if (nextAuth) metaPatch.authMethod = nextAuth;
      if (typeof body.authHeaderName === 'string') metaPatch.authHeaderName = body.authHeaderName.trim().slice(0, 64);
      if (typeof body.authQueryParam === 'string') metaPatch.authQueryParam = body.authQueryParam.trim().slice(0, 64);
      if (body.customHeaders !== undefined) metaPatch.customHeaders = sanitizeCustomHeaders(body.customHeaders);
      if (typeof body.organizationId === 'string') metaPatch.organizationId = body.organizationId.trim().slice(0, 128);
      if (typeof body.apiVersion === 'string') metaPatch.apiVersion = body.apiVersion.trim().slice(0, 64);
      if (body.timeoutMs !== undefined) metaPatch.timeoutMs = Number(body.timeoutMs);
      if (body.customRestConfig !== undefined) metaPatch.customRestConfig = parseCustomRest(body.customRestConfig);
      upsertUniversalMeta(existing.id, metaPatch);

      addAuditLog(getAdminActor(req), 'UNIVERSAL_PROVIDER_UPDATED', existing.name, `Updated protocol=${nextProto || baseProtocol}`);
      opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
      res.json({ ok: true, provider: toUniversalProviderView(existing.id) });
    } catch (err) {
      const status = err instanceof AiProviderError ? err.statusCode : 400;
      res.status(status).json({ ok: false, error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Update failed.') });
    }
  });

  app.delete('/api/admin/universal-providers/:id', requireAdminPermission('lock.manage'), (req, res) => {
    const existing = getCustomAiProviderById(req.params.id);
    if (!existing) {
      res.status(404).json({ ok: false, error: 'Provider not found.' });
      return;
    }
    deleteCustomAiProvider(existing.id);
    deleteUniversalMeta(existing.id);
    addAuditLog(getAdminActor(req), 'UNIVERSAL_PROVIDER_DELETED', existing.name, `Removed ${existing.baseUrl}`);
    opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
    res.json({ ok: true, deletedId: existing.id });
  });

  app.post('/api/admin/universal-providers/:id/toggle', requireAdminPermission('lock.manage'), (req, res) => {
    const existing = getCustomAiProviderById(req.params.id);
    if (!existing) {
      res.status(404).json({ ok: false, error: 'Provider not found.' });
      return;
    }
    const nextEnabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : existing.enabled === false;
    updateCustomAiProvider(existing.id, { enabled: nextEnabled });
    addAuditLog(getAdminActor(req), 'UNIVERSAL_PROVIDER_TOGGLED', existing.name, `enabled=${nextEnabled}`);
    opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
    res.json({ ok: true, provider: toUniversalProviderView(existing.id) });
  });

  app.post('/api/admin/universal-providers/:id/activate', requireAdminPermission('lock.manage'), (req, res) => {
    const existing = getCustomAiProviderById(req.params.id);
    if (!existing) {
      res.status(404).json({ ok: false, error: 'Provider not found.' });
      return;
    }
    if (existing.enabled === false) {
      res.status(400).json({ ok: false, error: 'Enable this provider before activating it.' });
      return;
    }
    if (!existing.verified && req.body?.force !== true) {
      res.status(400).json({ ok: false, error: 'Run a passing Test Generation before activating this provider as the main engine.' });
      return;
    }
    setActiveCustomAiProvider(existing.id);
    addAuditLog(getAdminActor(req), 'UNIVERSAL_PROVIDER_ACTIVATED', existing.name, `model=${existing.modelId}`);
    opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
    res.json({ ok: true, provider: toUniversalProviderView(existing.id) });
  });

  app.post('/api/admin/universal-providers/:id/deactivate', requireAdminPermission('lock.manage'), (req, res) => {
    setActiveCustomAiProvider(null);
    addAuditLog(getAdminActor(req), 'UNIVERSAL_PROVIDER_DEACTIVATED', req.params.id, 'Returned main engine to default Google Gemini.');
    opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
    res.json({ ok: true, activeEngine: 'builtin-gemini' });
  });

  app.post('/api/admin/universal-providers/:id/test-connection', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const result = await runUniversalConnectionTest(req.params.id);
      res.json({ ok: result.ok, result, provider: toUniversalProviderView(req.params.id) });
    } catch (err) {
      res.status(400).json({ ok: false, error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Connection test failed.') });
    }
  });

  app.post('/api/admin/universal-providers/:id/test-generation', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const modelId = typeof req.body?.modelId === 'string' && req.body.modelId.trim() ? req.body.modelId.trim() : undefined;
      const result = await runUniversalGenerationTest(req.params.id, modelId);
      res.json({ ok: result.ok, result, provider: toUniversalProviderView(req.params.id) });
    } catch (err) {
      res.status(400).json({ ok: false, error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Generation test failed.') });
    }
  });

  app.post('/api/admin/universal-providers/:id/models/discover', requireAdminPermission('lock.manage'), async (req, res) => {
    const existing = getCustomAiProviderById(req.params.id);
    if (!existing) {
      res.status(404).json({ ok: false, error: 'Provider not found.' });
      return;
    }
    const disc = await discoverProviderModels({
      providerType: existing.providerType || 'custom_openai',
      protocol: existing.protocol,
      baseUrl: existing.baseUrl,
      apiKey: existing.apiKey,
    });
    if (!disc.ok) {
      res.status(502).json({
        ok: false,
        httpStatus: disc.httpStatus,
        error: sanitizeAiSecretText(disc.errorMessage || 'Model discovery unavailable — add Model ID manually.'),
        provider: toUniversalProviderView(existing.id),
      });
      return;
    }
    const updated = mergeDiscoveredModelsForProvider(existing.id, disc.models);
    res.json({ ok: true, count: disc.models.length, provider: updated });
  });

  app.post('/api/admin/universal-providers/:id/models', requireAdminPermission('lock.manage'), (req, res) => {
    try {
      const modelId = String(req.body?.modelId || '').trim();
      const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : undefined;
      const setDefault = req.body?.setDefault === true;
      const updated = addManualModelToProvider(req.params.id, modelId, displayName, setDefault);
      if (!updated) {
        res.status(404).json({ ok: false, error: 'Provider not found.' });
        return;
      }
      addAuditLog(getAdminActor(req), 'UNIVERSAL_MODEL_ADDED', updated.name, `Added model=${modelId}`);
      opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
      res.status(201).json({ ok: true, provider: updated });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Invalid model.' });
    }
  });

  app.patch('/api/admin/universal-providers/:id/models/:modelId', requireAdminPermission('lock.manage'), (req, res) => {
    const modelId = decodeURIComponent(req.params.modelId || '');
    const updated = updateModelInProvider(req.params.id, modelId, {
      ...(typeof req.body?.displayName === 'string' ? { displayName: req.body.displayName } : {}),
      ...(typeof req.body?.enabled === 'boolean' ? { enabled: req.body.enabled } : {}),
      ...(req.body?.isDefault === true ? { isDefault: true } : {}),
    });
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Provider not found.' });
      return;
    }
    opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
    res.json({ ok: true, provider: updated });
  });

  app.delete('/api/admin/universal-providers/:id/models/:modelId', requireAdminPermission('lock.manage'), (req, res) => {
    const modelId = decodeURIComponent(req.params.modelId || '');
    const updated = removeModelFromProvider(req.params.id, modelId);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Provider not found.' });
      return;
    }
    opts?.broadcastAdminWs?.({ type: 'ai:selections-updated', payload: getAiSelectionsOverview() });
    res.json({ ok: true, provider: updated });
  });

  const ALLOWED_XKIRO_HOSTS = new Set(['api.xkiro.com']);
  const ALLOWED_XKIRO_PERIODS = new Set(['24h', '7d', '30d']);

  const resolveValidatedXkiroTarget = (providerId: string): { base: string; apiKey: string } => {
    const existing = getCustomAiProviderById(providerId);
    if (!existing) {
      throw new AiProviderError({ message: 'Provider not found.', statusCode: 404, aiCategory: 'MODEL_UNAVAILABLE' });
    }
    const routing = normalizeProviderType({
      providerType: existing.providerType,
      protocol: existing.protocol,
      baseUrl: existing.baseUrl,
      modelId: existing.modelId,
      apiKey: existing.apiKey,
    });
    if (routing.providerType !== 'xkiro') {
      throw new AiProviderError({
        message: 'Usage Monitor is only available for xKiro providers.',
        statusCode: 400,
        aiCategory: 'INVALID_RESPONSE',
      });
    }
    const apiKey = String(existing.apiKey || '').trim();
    if (!apiKey) {
      throw new AiProviderError({
        message: 'xKiro API key is missing. Add a valid API key in provider settings.',
        statusCode: 400,
        aiCategory: 'INVALID_API_KEY',
      });
    }
    const rawBase = validateUniversalBaseUrl(existing.baseUrl || 'https://api.xkiro.com/v1', 'xkiro');
    const parsed = new URL(rawBase);
    if (parsed.protocol !== 'https:' || !ALLOWED_XKIRO_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new AiProviderError({
        message: 'xKiro usage requests are strictly restricted to https://api.xkiro.com/v1.',
        statusCode: 400,
        aiCategory: 'PERMISSION_DENIED',
      });
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const apiBase = cleanPath.endsWith('/v1') ? `${parsed.origin}${cleanPath}` : `${parsed.origin}/v1`;
    return { base: apiBase, apiKey };
  };

  app.get('/api/admin/universal-providers/:id/xkiro-usage', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const { base, apiKey } = resolveValidatedXkiroTarget(req.params.id);
      const upstream = await fetch(`${base}/usage`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!upstream.ok) {
        const body = await upstream.text().catch(() => '');
        res.status(upstream.status === 401 || upstream.status === 403 ? upstream.status : 502).json({
          ok: false,
          httpStatus: upstream.status,
          error: sanitizeAiSecretText(body || `xKiro /v1/usage returned HTTP ${upstream.status}.`).slice(0, 300),
        });
        return;
      }
      const data = (await upstream.json()) as Record<string, unknown>;
      res.json({
        ok: true,
        fetchedAt: new Date().toISOString(),
        usage: {
          plan: data.plan ?? null,
          wallet: data.wallet ?? null,
          free_tokens: data.free_tokens ?? null,
          key_spend_limit: data.key_spend_limit ?? null,
        },
      });
    } catch (err) {
      const status = err instanceof AiProviderError ? err.statusCode : 502;
      res.status(status).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to load xKiro usage.'),
      });
    }
  });

  app.get('/api/admin/universal-providers/:id/xkiro-usage-history', requireAdminPermission('lock.manage'), async (req, res) => {
    try {
      const { base, apiKey } = resolveValidatedXkiroTarget(req.params.id);
      const rawPeriod = String(req.query?.period || '7d').trim().toLowerCase();
      const period = ALLOWED_XKIRO_PERIODS.has(rawPeriod) ? rawPeriod : '7d';
      const headers = {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      };
      const [histRes, modelRes] = await Promise.allSettled([
        fetch(`${base}/usage/history?period=${encodeURIComponent(period)}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(10_000),
        }),
        fetch(`${base}/usage/by-model?period=${encodeURIComponent(period)}`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(10_000),
        }),
      ]);

      if (histRes.status !== 'fulfilled') {
        res.status(502).json({
          ok: false,
          error: sanitizeAiSecretText(histRes.reason instanceof Error ? histRes.reason.message : 'Failed to reach /v1/usage/history.'),
        });
        return;
      }
      if (!histRes.value.ok) {
        const body = await histRes.value.text().catch(() => '');
        res.status(histRes.value.status === 401 || histRes.value.status === 403 ? histRes.value.status : 502).json({
          ok: false,
          httpStatus: histRes.value.status,
          error: sanitizeAiSecretText(body || `xKiro /v1/usage/history returned HTTP ${histRes.value.status}.`).slice(0, 300),
        });
        return;
      }
      const histData = (await histRes.value.json()) as Record<string, unknown>;
      let byModel: Array<Record<string, unknown>> = [];
      if (modelRes.status === 'fulfilled' && modelRes.value.ok) {
        try {
          const mData = (await modelRes.value.json()) as Record<string, unknown>;
          const list = mData.data ?? mData.models ?? mData.items ?? mData.by_model;
          if (Array.isArray(list)) {
            byModel = list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')).slice(0, 50);
          }
        } catch {
          // Optional breakdown unavailable
        }
      }
      const rawPoints = histData.data ?? histData.points ?? histData.buckets ?? histData.history;
      res.json({
        ok: true,
        fetchedAt: new Date().toISOString(),
        object: typeof histData.object === 'string' ? histData.object : 'usage.history',
        period: typeof histData.period === 'string' ? histData.period : period,
        bucket: typeof histData.bucket === 'string' ? histData.bucket : undefined,
        total: histData.total && typeof histData.total === 'object' ? histData.total : undefined,
        points: Array.isArray(rawPoints) ? rawPoints.slice(0, 200) : [],
        byModel,
      });
    } catch (err) {
      const status = err instanceof AiProviderError ? err.statusCode : 502;
      res.status(status).json({
        ok: false,
        error: sanitizeAiSecretText(err instanceof Error ? err.message : 'Failed to load xKiro usage history.'),
      });
    }
  });
}
