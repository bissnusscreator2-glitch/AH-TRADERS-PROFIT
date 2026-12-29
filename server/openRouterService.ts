import fs from 'node:fs';
import path from 'node:path';
import {
  addCustomAiProvider,
  deleteCustomAiProvider,
  getActiveCustomAiProvider,
  getCustomAiProviderById,
  getFallbackCustomAiProvider,
  listCustomAiProviderSummaries,
  recordCustomAiProviderTelemetry,
  setActiveCustomAiProvider,
  setFallbackCustomAiProvider,
  updateCustomAiProvider,
} from './store.ts';
import {
  AI_TEST_PROBE_PROMPT,
  AiProviderError,
  generateProviderText,
  recordEngineCircuitOutcome,
  resetEngineCircuit,
  sanitizeAiSecretText,
} from './aiProviders.ts';
import {
  clearLocalProviderQuotaPause,
  recordAiProviderError,
  recordAiProviderSuccess,
} from './aiReliabilityStore.ts';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';
export const OPENROUTER_AUTO_FREE_MODEL = 'openrouter/free';
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const OPENROUTER_PROVIDER_NAME = 'OpenRouter';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const USAGE_STORE_PATH = path.join(DATA_DIR, 'openrouter_telemetry.json');

export interface OpenRouterCatalogModel {
  id: string;
  name: string;
  description?: string;
  contextLength: number | null;
  pricingPromptPerM: number | null;
  pricingCompletionPerM: number | null;
  pricingPromptRaw: string;
  pricingCompletionRaw: string;
  pricingDisplay: string;
  isFree: boolean;
  isAutoRouter: boolean;
  availability: 'AVAILABLE' | 'ROUTER';
  modality?: string;
  maxCompletionTokens?: number | null;
}

export interface OpenRouterKeyInfo {
  valid: boolean;
  label?: string | null;
  usageUsd?: number | null;
  limitUsd?: number | null;
  remainingUsd?: number | null;
  isFreeTier?: boolean | null;
  rateLimitText?: string | null;
  checkedAt: string;
  httpStatus?: number | null;
  errorMessage?: string | null;
}

export interface OpenRouterTelemetry {
  totalRequests: number;
  successCount: number;
  failureCount: number;
  rateLimit429Count: number;
  lastLatencyMs: number | null;
  lastModelUsed: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  lastHttpStatus: number | null;
  keyInfo: OpenRouterKeyInfo | null;
}

const DEFAULT_TELEMETRY: OpenRouterTelemetry = {
  totalRequests: 0,
  successCount: 0,
  failureCount: 0,
  rateLimit429Count: 0,
  lastLatencyMs: null,
  lastModelUsed: null,
  lastSuccessAt: null,
  lastFailureAt: null,
  lastErrorMessage: null,
  lastHttpStatus: null,
  keyInfo: null,
};

let telemetry: OpenRouterTelemetry = loadTelemetry();
let cachedModels: { fetchedAt: string; fetchedAtMs: number; models: OpenRouterCatalogModel[] } | null = null;

function loadTelemetry(): OpenRouterTelemetry {
  try {
    if (!fs.existsSync(USAGE_STORE_PATH)) return { ...DEFAULT_TELEMETRY };
    const raw = JSON.parse(fs.readFileSync(USAGE_STORE_PATH, 'utf8')) as Partial<OpenRouterTelemetry>;
    return { ...DEFAULT_TELEMETRY, ...raw };
  } catch {
    return { ...DEFAULT_TELEMETRY };
  }
}

function saveTelemetry(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${USAGE_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(telemetry, null, 2), 'utf8');
    fs.renameSync(tmp, USAGE_STORE_PATH);
  } catch {
    // Non-fatal telemetry write
  }
}

export function getOpenRouterProviderRecord() {
  const summaries = listCustomAiProviderSummaries();
  const match = summaries.find(
    (s) => s.providerType === 'openrouter' || /openrouter\.ai/i.test(s.baseUrl || '')
  );
  if (!match) return null;
  return getCustomAiProviderById(match.id);
}

export function getOpenRouterRole(providerId?: string | null): 'PRIMARY' | 'FALLBACK' | 'INACTIVE' | 'NOT_CONFIGURED' {
  if (!providerId) return 'NOT_CONFIGURED';
  const active = getActiveCustomAiProvider();
  if (active?.id === providerId) return 'PRIMARY';
  const fallback = getFallbackCustomAiProvider();
  if (fallback?.id === providerId) return 'FALLBACK';
  return 'INACTIVE';
}

export function getOpenRouterStatusSnapshot() {
  const rec = getOpenRouterProviderRecord();
  const summary = rec
    ? listCustomAiProviderSummaries().find((s) => s.id === rec.id) || null
    : null;
  return {
    configured: Boolean(rec && rec.apiKey),
    providerId: rec?.id || null,
    name: rec?.name || OPENROUTER_PROVIDER_NAME,
    modelId: rec?.modelId || OPENROUTER_AUTO_FREE_MODEL,
    baseUrl: rec?.baseUrl || OPENROUTER_BASE_URL,
    maskedKey: summary?.keyMasked || (rec?.apiKey ? 'sk-or-••••' : 'Not configured'),
    role: getOpenRouterRole(rec?.id),
    verified: Boolean(rec?.verified),
    status: rec?.status || 'UNVERIFIED',
    lastErrorMessage: rec?.lastErrorMessage || telemetry.lastErrorMessage || null,
    telemetry: { ...telemetry },
    catalogCachedAt: cachedModels?.fetchedAt || null,
    catalogCount: cachedModels?.models.length || 0,
    geminiIsPrimary: !getActiveCustomAiProvider(),
  };
}

export function recordOpenRouterCallOutcome(params: {
  ok: boolean;
  modelId: string;
  httpStatus?: number | null;
  latencyMs?: number;
  errorMessage?: string | null;
}): void {
  const now = new Date().toISOString();
  telemetry.totalRequests += 1;
  telemetry.lastModelUsed = params.modelId;
  telemetry.lastHttpStatus = params.httpStatus ?? null;
  if (typeof params.latencyMs === 'number') telemetry.lastLatencyMs = params.latencyMs;

  if (params.ok) {
    telemetry.successCount += 1;
    telemetry.lastSuccessAt = now;
    telemetry.lastErrorMessage = null;
  } else {
    telemetry.failureCount += 1;
    telemetry.lastFailureAt = now;
    if (params.httpStatus === 429) telemetry.rateLimit429Count += 1;
    telemetry.lastErrorMessage = sanitizeAiSecretText(params.errorMessage || 'OpenRouter request failed').slice(0, 600);
  }
  saveTelemetry();
}

function formatPricePerMillion(rawPrice: string | undefined | null): { num: number | null; label: string } {
  if (rawPrice === undefined || rawPrice === null || rawPrice === '') {
    return { num: null, label: 'N/A' };
  }
  const n = Number(rawPrice);
  if (!Number.isFinite(n) || n < 0) return { num: null, label: 'N/A' };
  if (n === 0) return { num: 0, label: 'Free' };
  const perM = n * 1_000_000;
  return { num: Number(perM.toFixed(4)), label: `$${perM < 0.01 ? perM.toFixed(4) : perM.toFixed(2)}/1M` };
}

export async function fetchOpenRouterModels(options?: {
  force?: boolean;
  freeOnly?: boolean;
  search?: string;
}): Promise<{
  models: OpenRouterCatalogModel[];
  totalCount: number;
  freeCount: number;
  fetchedAt: string;
  fromCache: boolean;
}> {
  const now = Date.now();
  const force = Boolean(options?.force);

  if (!force && cachedModels && now - cachedModels.fetchedAtMs < MODELS_CACHE_TTL_MS) {
    return filterModels(cachedModels.models, cachedModels.fetchedAt, true, options);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const rec = getOpenRouterProviderRecord();
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (rec?.apiKey) {
      headers.Authorization = `Bearer ${rec.apiKey}`;
    }

    const res = await fetch(OPENROUTER_MODELS_URL, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      throw new Error(`OpenRouter models fetch failed (HTTP ${res.status}): ${sanitizeAiSecretText(bodyText).slice(0, 260)}`);
    }

    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        description?: string;
        context_length?: number | null;
        pricing?: {
          prompt?: string;
          completion?: string;
          request?: string;
          image?: string;
        };
        architecture?: { modality?: string };
        top_provider?: { max_completion_tokens?: number | null };
      }>;
    };

    const rawList = Array.isArray(json.data) ? json.data : [];
    const parsed: OpenRouterCatalogModel[] = [];

    for (const item of rawList) {
      const id = String(item.id || '').trim();
      if (!id) continue;
      const pPrompt = formatPricePerMillion(item.pricing?.prompt);
      const pComp = formatPricePerMillion(item.pricing?.completion);
      const reqFee = Number(item.pricing?.request || 0);
      const isAutoRouter = id === OPENROUTER_AUTO_FREE_MODEL;
      const isFree =
        isAutoRouter ||
        (pPrompt.num === 0 && pComp.num === 0 && (!Number.isFinite(reqFee) || reqFee === 0));

      parsed.push({
        id,
        name: String(item.name || id).trim(),
        description: item.description ? String(item.description).slice(0, 220) : undefined,
        contextLength: typeof item.context_length === 'number' ? item.context_length : null,
        pricingPromptPerM: pPrompt.num,
        pricingCompletionPerM: pComp.num,
        pricingPromptRaw: String(item.pricing?.prompt ?? ''),
        pricingCompletionRaw: String(item.pricing?.completion ?? ''),
        pricingDisplay: isAutoRouter
          ? 'Free (Auto Router)'
          : isFree
          ? 'Free ($0 / $0)'
          : `In ${pPrompt.label} · Out ${pComp.label}`,
        isFree,
        isAutoRouter,
        availability: isAutoRouter ? 'ROUTER' : 'AVAILABLE',
        modality: item.architecture?.modality,
        maxCompletionTokens:
          typeof item.top_provider?.max_completion_tokens === 'number'
            ? item.top_provider.max_completion_tokens
            : null,
      });
    }

    // Ensure the dynamic auto-router openrouter/free is always selectable first
    if (!parsed.some((m) => m.id === OPENROUTER_AUTO_FREE_MODEL)) {
      parsed.unshift({
        id: OPENROUTER_AUTO_FREE_MODEL,
        name: 'OpenRouter Free Models Router',
        description: 'Automatically routes requests to currently available free models on OpenRouter.',
        contextLength: null,
        pricingPromptPerM: 0,
        pricingCompletionPerM: 0,
        pricingPromptRaw: '0',
        pricingCompletionRaw: '0',
        pricingDisplay: 'Free (Auto Router)',
        isFree: true,
        isAutoRouter: true,
        availability: 'ROUTER',
      });
    }

    parsed.sort((a, b) => {
      if (a.isAutoRouter !== b.isAutoRouter) return a.isAutoRouter ? -1 : 1;
      if (a.isFree !== b.isFree) return a.isFree ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const fetchedAt = new Date().toISOString();
    cachedModels = { fetchedAt, fetchedAtMs: Date.now(), models: parsed };
    return filterModels(parsed, fetchedAt, false, options);
  } finally {
    clearTimeout(timer);
  }
}

function filterModels(
  all: OpenRouterCatalogModel[],
  fetchedAt: string,
  fromCache: boolean,
  options?: { freeOnly?: boolean; search?: string }
) {
  const freeCount = all.filter((m) => m.isFree).length;
  let rows = all;
  if (options?.freeOnly) {
    rows = rows.filter((m) => m.isFree);
  }
  const q = String(options?.search || '').trim().toLowerCase();
  if (q) {
    rows = rows.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        (m.description || '').toLowerCase().includes(q)
    );
  }
  return {
    models: rows,
    totalCount: all.length,
    freeCount,
    fetchedAt,
    fromCache,
  };
}

export async function verifyOpenRouterApiKey(candidateKey?: string): Promise<OpenRouterKeyInfo> {
  const existing = getOpenRouterProviderRecord();
  const key = String(candidateKey || existing?.apiKey || '').trim();
  const checkedAt = new Date().toISOString();

  if (!key) {
    return {
      valid: false,
      checkedAt,
      httpStatus: 401,
      errorMessage: 'OpenRouter API key is required.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(OPENROUTER_KEY_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    let parsed: {
      data?: {
        label?: string;
        usage?: number;
        limit?: number | null;
        limit_remaining?: number | null;
        is_free_tier?: boolean;
        rate_limit?: { requests?: number; interval?: string };
      };
      error?: { message?: string };
    } = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      // non-JSON response
    }

    if (!res.ok) {
      const info: OpenRouterKeyInfo = {
        valid: false,
        checkedAt,
        httpStatus: res.status,
        errorMessage: sanitizeAiSecretText(
          parsed.error?.message || text || `OpenRouter key verification failed (HTTP ${res.status})`
        ).slice(0, 320),
      };
      if (!candidateKey || candidateKey === existing?.apiKey) {
        telemetry.keyInfo = info;
        saveTelemetry();
      }
      return info;
    }

    const d = parsed.data || {};
    const info: OpenRouterKeyInfo = {
      valid: true,
      checkedAt,
      httpStatus: res.status,
      label: d.label || null,
      usageUsd: typeof d.usage === 'number' ? Number(d.usage.toFixed(6)) : null,
      limitUsd: typeof d.limit === 'number' ? Number(d.limit.toFixed(6)) : null,
      remainingUsd: typeof d.limit_remaining === 'number' ? Number(d.limit_remaining.toFixed(6)) : null,
      isFreeTier: typeof d.is_free_tier === 'boolean' ? d.is_free_tier : null,
      rateLimitText:
        d.rate_limit?.requests && d.rate_limit?.interval
          ? `${d.rate_limit.requests} req / ${d.rate_limit.interval}`
          : null,
      errorMessage: null,
    };
    telemetry.keyInfo = info;
    saveTelemetry();
    return info;
  } catch (err) {
    return {
      valid: false,
      checkedAt,
      httpStatus: null,
      errorMessage: sanitizeAiSecretText(
        err instanceof Error ? err.message : 'Unable to reach OpenRouter key verification endpoint.'
      ).slice(0, 320),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function saveOpenRouterConfig(params: {
  apiKey?: string;
  modelId?: string;
  role?: 'fallback' | 'primary' | 'inactive' | 'keep';
}) {
  const existing = getOpenRouterProviderRecord();
  const cleanKey = typeof params.apiKey === 'string' ? params.apiKey.trim() : '';
  const modelId = String(params.modelId || existing?.modelId || OPENROUTER_AUTO_FREE_MODEL).trim();

  if (!modelId) {
    throw new Error('OpenRouter model ID cannot be empty.');
  }

  let savedId: string;
  if (existing) {
    const updated = updateCustomAiProvider(existing.id, {
      name: OPENROUTER_PROVIDER_NAME,
      protocol: 'openai',
      providerType: 'openrouter',
      baseUrl: OPENROUTER_BASE_URL,
      modelId,
      ...(cleanKey ? { apiKey: cleanKey } : {}),
    });
    if (!updated) throw new Error('Failed to update OpenRouter configuration.');
    savedId = updated.id;
    clearLocalProviderQuotaPause(savedId);
    resetEngineCircuit(savedId);
  } else {
    if (!cleanKey) {
      throw new Error('OpenRouter API key is required for initial setup.');
    }
    const created = addCustomAiProvider({
      name: OPENROUTER_PROVIDER_NAME,
      protocol: 'openai',
      providerType: 'openrouter',
      baseUrl: OPENROUTER_BASE_URL,
      modelId,
      apiKey: cleanKey,
      activate: false, // NEVER replace Gemini as primary unless Admin explicitly chooses role === 'primary'
    });
    savedId = created.id;
  }

  // Apply explicit role ONLY as instructed by Admin (default: fallback when creating new!)
  const targetRole = params.role === 'keep' ? undefined : params.role || (!existing ? 'fallback' : undefined);
  if (targetRole === 'primary') {
    setActiveCustomAiProvider(savedId);
  } else if (targetRole === 'fallback') {
    if (getActiveCustomAiProvider()?.id === savedId) {
      setActiveCustomAiProvider(null); // Restore Built-in Gemini as primary when moving OpenRouter to fallback
    }
    setFallbackCustomAiProvider(savedId);
  } else if (targetRole === 'inactive') {
    if (getActiveCustomAiProvider()?.id === savedId) setActiveCustomAiProvider(null);
    if (getFallbackCustomAiProvider()?.id === savedId) setFallbackCustomAiProvider(null);
  }

  return getOpenRouterStatusSnapshot();
}

export async function testOpenRouterModelHealth(modelOverride?: string): Promise<{
  ok: boolean;
  badge: string;
  modelId: string;
  httpStatus: number | null;
  latencyMs: number;
  responsePreview?: string;
  errorMessage?: string;
  attempts: number;
}> {
  const rec = getOpenRouterProviderRecord();
  if (!rec || !rec.apiKey) {
    return {
      ok: false,
      badge: 'INVALID API KEY',
      modelId: modelOverride || OPENROUTER_AUTO_FREE_MODEL,
      httpStatus: 401,
      latencyMs: 0,
      errorMessage: 'OpenRouter API key is not configured. Enter and save your key first.',
      attempts: 0,
    };
  }

  const targetModel = String(modelOverride || rec.modelId || OPENROUTER_AUTO_FREE_MODEL).trim();
  const delays = [0, 600]; // Controlled retry with short backoff on transient 5xx/timeout only
  let lastErr: unknown = null;
  const startedAt = Date.now();
  let attempts = 0;

  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await new Promise((r) => setTimeout(r, delays[i]));
    attempts += 1;
    try {
      const result = await generateProviderText(
        {
          id: rec.id,
          name: OPENROUTER_PROVIDER_NAME,
          protocol: 'openai',
          providerType: 'openrouter',
          baseUrl: OPENROUTER_BASE_URL,
          modelId: targetModel,
          apiKey: rec.apiKey,
        },
        {
          systemInstruction: 'Connectivity test only. Reply with the exact confirmation string.',
          prompt: AI_TEST_PROBE_PROMPT,
          thinkingLevel: 'LOW',
          maxOutputTokens: 512,
          timeoutMs: 22_000,
          disableThinking: true,
        }
      );

      const latencyMs = Date.now() - startedAt;
      recordEngineCircuitOutcome(rec.id, true, false);
      recordOpenRouterCallOutcome({
        ok: true,
        modelId: targetModel,
        httpStatus: result.httpStatus,
        latencyMs,
      });
      recordAiProviderSuccess({
        providerId: rec.id,
        providerName: OPENROUTER_PROVIDER_NAME,
        providerType: 'openrouter',
        modelId: targetModel,
        httpStatus: result.httpStatus,
      });
      recordCustomAiProviderTelemetry(rec.id, {
        kind: 'TEST',
        ok: true,
        httpStatus: result.httpStatus,
        latencyMs,
      });
      return {
        ok: true,
        badge: 'HEALTHY',
        modelId: targetModel,
        httpStatus: result.httpStatus,
        latencyMs,
        responsePreview: sanitizeAiSecretText(result.text).slice(0, 120),
        attempts,
      };
    } catch (err) {
      lastErr = err;
      const isProv = err instanceof AiProviderError;
      const status = isProv ? err.statusCode : 502;
      const retryable = status === 500 || status === 502 || status === 503 || status === 504 || status === 408;
      if (!retryable) break;
    }
  }

  const latencyMs = Date.now() - startedAt;
  const provErr = lastErr instanceof AiProviderError ? lastErr : null;
  const httpStatus = provErr ? provErr.statusCode : 502;
  const category = provErr ? provErr.aiCategory : 'PROVIDER_UNAVAILABLE';
  const errMsg = sanitizeAiSecretText(lastErr instanceof Error ? lastErr.message : String(lastErr)).slice(0, 400);

  recordOpenRouterCallOutcome({
    ok: false,
    modelId: targetModel,
    httpStatus,
    latencyMs,
    errorMessage: errMsg,
  });
  recordAiProviderError({
    providerId: rec.id,
    providerName: OPENROUTER_PROVIDER_NAME,
    providerType: 'openrouter',
    modelId: targetModel,
    endpointUrl: `${OPENROUTER_BASE_URL}/chat/completions`,
    httpStatus,
    legacyCategory: category,
    rawMessage: errMsg,
    affectedModule: 'OpenRouter Health Check',
  });
  recordCustomAiProviderTelemetry(rec.id, {
    kind: 'TEST',
    ok: false,
    httpStatus,
    latencyMs,
    errorCategory: category,
    errorMessage: errMsg,
  });

  const badge =
    httpStatus === 401 || httpStatus === 403
      ? 'INVALID API KEY'
      : httpStatus === 429
      ? 'RATE LIMIT EXCEEDED'
      : httpStatus === 404
      ? 'MODEL UNAVAILABLE'
      : httpStatus === 408 || /timeout|abort/i.test(errMsg)
      ? 'TIMEOUT'
      : 'CONNECTION FAILED';

  return {
    ok: false,
    badge,
    modelId: targetModel,
    httpStatus,
    latencyMs,
    errorMessage: errMsg,
    attempts,
  };
}

export function deleteOpenRouterProvider(): boolean {
  const rec = getOpenRouterProviderRecord();
  if (!rec) return false;
  const ok = deleteCustomAiProvider(rec.id);
  if (ok) {
    telemetry.keyInfo = null;
    saveTelemetry();
  }
  return ok;
}
