import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiErrorCategory,
  AiProviderType,
  DiscoveredAiModel,
} from '../src/types/trading.ts';
import type {
  CustomRestMappingConfig,
  UniversalAuthMethod,
  UniversalFailoverLogEntry,
  UniversalProtocol,
  UniversalProviderTestStatus,
  UniversalProviderView,
  UniversalSavedModelItem,
  UniversalTestSnapshot,
} from '../src/types/universalProvider.ts';
import {
  AI_TEST_PROBE_PROMPT,
  AiProviderError,
  appendAiDiagnostic,
  discoverProviderModels,
  generateProviderText,
  isNonTextGenerationModel,
  sanitizeAiSecretText,
  validateProviderBaseUrl,
} from './aiProviders.ts';
import {
  type CustomAiProviderRecord,
  getCustomAiProviderById,
  listCustomAiProviderSummaries,
  recordCustomAiProviderTelemetry,
  updateCustomAiProvider,
} from './store.ts';
import { pushDiagnosticLog } from './adminCenterStore.ts';
import { recordAiProviderError, recordAiProviderSuccess } from './aiReliabilityStore.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const META_PATH = path.join(DATA_DIR, 'universal_provider_meta.json');

interface PersistedUniversalProviderMeta {
  protocol: UniversalProtocol;
  authMethod: UniversalAuthMethod;
  authHeaderName?: string;
  authQueryParam?: string;
  customHeaders: Record<string, string>; // Server-side ONLY; NEVER returned raw to browser
  organizationId?: string;
  apiVersion?: string;
  timeoutMs: number;
  customRestConfig?: CustomRestMappingConfig;
  disabledModelIds: string[];
  manualModelIds: string[];
  removedModelIds?: string[];
  manualSavedModels?: DiscoveredAiModel[];
  lastConnectionTest: UniversalTestSnapshot | null;
  lastGenerationTest: UniversalTestSnapshot | null;
  updatedAt: string;
}

interface PersistedUniversalStore {
  metaByProviderId: Record<string, PersistedUniversalProviderMeta>;
  failoverLogs: UniversalFailoverLogEntry[];
}

function loadStore(): PersistedUniversalStore {
  try {
    if (!fs.existsSync(META_PATH)) {
      return { metaByProviderId: {}, failoverLogs: [] };
    }
    const raw = JSON.parse(fs.readFileSync(META_PATH, 'utf8')) as Partial<PersistedUniversalStore>;
    return {
      metaByProviderId: raw.metaByProviderId && typeof raw.metaByProviderId === 'object' ? raw.metaByProviderId : {},
      failoverLogs: Array.isArray(raw.failoverLogs) ? raw.failoverLogs.slice(0, 200) : [],
    };
  } catch {
    return { metaByProviderId: {}, failoverLogs: [] };
  }
}

const store: PersistedUniversalStore = loadStore();

function saveStore(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(META_PATH, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Best-effort persistence
  }
}

export function clampProviderTimeoutMs(raw?: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 30_000;
  return Math.max(3_000, Math.min(120_000, Math.round(n)));
}

export function sanitizeCustomHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const blocked = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'cookie']);
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k || '').trim();
    const val = String(v ?? '').trim();
    if (!key || !val) continue;
    if (!/^[a-zA-Z0-9-]{2,64}$/.test(key)) continue;
    if (blocked.has(key.toLowerCase())) continue;
    if (/[\r\n]/.test(val)) continue; // Prevent CRLF header injection
    out[key] = val.slice(0, 512);
  }
  return out;
}

export function validateUniversalBaseUrl(rawUrl: string, providerType: AiProviderType): string {
  const safe = validateProviderBaseUrl(rawUrl, providerType);
  const parsed = new URL(safe);
  if (parsed.username || parsed.password) {
    throw new AiProviderError({
      message: 'Embedded credentials inside Base URL are not allowed. Use API Key / Auth Method fields.',
      statusCode: 400,
      aiCategory: 'PERMISSION_DENIED',
    });
  }
  if (providerType !== 'ollama' && parsed.protocol !== 'https:') {
    throw new AiProviderError({
      message: 'HTTPS is required for external AI providers to protect API keys in transit.',
      statusCode: 400,
      aiCategory: 'PERMISSION_DENIED',
    });
  }
  return safe;
}

export function sanitizeRestPath(rawPath: string, fallback = '/'): string {
  const p = String(rawPath || '').trim();
  if (!p) return fallback;
  if (/^https?:\/\//i.test(p) || p.includes('..') || p.includes('\\') || /[\r\n\0]/.test(p)) {
    throw new AiProviderError({
      message: 'Custom REST endpoint path must be a safe relative path (e.g., /v1/generate).',
      statusCode: 400,
      aiCategory: 'PERMISSION_DENIED',
    });
  }
  return p.startsWith('/') ? p : `/${p}`;
}

export function sanitizeDottedPath(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (!/^[a-zA-Z0-9_.\[\]-]{1,120}$/.test(clean)) {
    throw new AiProviderError({
      message: `Unsafe JSON mapping path "${sanitizeAiSecretText(clean).slice(0, 40)}". Use dotted field names only (e.g., choices.0.text).`,
      statusCode: 400,
      aiCategory: 'PERMISSION_DENIED',
    });
  }
  const blockedParts = new Set(['__proto__', 'constructor', 'prototype']);
  const parts = clean.split(/[.[\]]+/).filter(Boolean);
  if (parts.some((part) => blockedParts.has(part))) {
    throw new AiProviderError({
      message: 'Invalid JSON mapping path.',
      statusCode: 400,
      aiCategory: 'PERMISSION_DENIED',
    });
  }
  return clean;
}

function readJsonPath(obj: unknown, pathStr: string): unknown {
  if (!obj || typeof obj !== 'object' || !pathStr) return undefined;
  const parts = pathStr.split(/[.[\]]+/).filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return undefined;
    cur = Array.isArray(cur) ? cur[Number(part)] : (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function setJsonField(target: Record<string, unknown>, fieldPath: string, value: unknown): void {
  const clean = fieldPath.trim();
  if (!clean) return;
  if (!clean.includes('.')) {
    if (clean === '__proto__' || clean === 'constructor' || clean === 'prototype') return;
    target[clean] = value;
    return;
  }
  const parts = clean.split('.').filter(Boolean);
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) {
      cur[k] = {};
    }
    cur = cur[k] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1];
  if (last === '__proto__' || last === 'constructor' || last === 'prototype') return;
  cur[last] = value;
}

export function getOrInitUniversalMeta(provider: CustomAiProviderRecord): PersistedUniversalProviderMeta {
  const existing = store.metaByProviderId[provider.id];
  if (existing) return existing;
  const defaultAuth: UniversalAuthMethod =
    provider.providerType === 'ollama'
      ? 'none'
      : provider.protocol === 'anthropic'
      ? 'x-api-key'
      : provider.protocol === 'gemini'
      ? 'x-goog-api-key'
      : 'bearer';
  const created: PersistedUniversalProviderMeta = {
    protocol: provider.protocol,
    authMethod: defaultAuth,
    customHeaders: {},
    timeoutMs: 30_000,
    disabledModelIds: [],
    manualModelIds: [],
    lastConnectionTest: null,
    lastGenerationTest: null,
    updatedAt: new Date().toISOString(),
  };
  return created;
}

export function upsertUniversalMeta(
  providerId: string,
  patch: Partial<PersistedUniversalProviderMeta>
): PersistedUniversalProviderMeta {
  const base = store.metaByProviderId[providerId] || {
    protocol: 'openai' as UniversalProtocol,
    authMethod: 'bearer' as UniversalAuthMethod,
    customHeaders: {},
    timeoutMs: 30_000,
    disabledModelIds: [],
    manualModelIds: [],
    lastConnectionTest: null,
    lastGenerationTest: null,
    updatedAt: new Date().toISOString(),
  };
  const next: PersistedUniversalProviderMeta = {
    ...base,
    ...patch,
    timeoutMs: patch.timeoutMs !== undefined ? clampProviderTimeoutMs(patch.timeoutMs) : base.timeoutMs,
    customHeaders: patch.customHeaders !== undefined ? sanitizeCustomHeaders(patch.customHeaders) : base.customHeaders,
    updatedAt: new Date().toISOString(),
  };
  store.metaByProviderId[providerId] = next;
  saveStore();
  return next;
}

export function deleteUniversalMeta(providerId: string): void {
  if (store.metaByProviderId[providerId]) {
    delete store.metaByProviderId[providerId];
    saveStore();
  }
}

export function toUniversalProviderView(providerId: string): UniversalProviderView | null {
  const summary = listCustomAiProviderSummaries().find((p) => p.id === providerId);
  const record = getCustomAiProviderById(providerId);
  if (!summary || !record) return null;
  const meta = getOrInitUniversalMeta(record);
  const disabledSet = new Set(meta.disabledModelIds || []);
  const manualSet = new Set(meta.manualModelIds || []);
  const removedSet = new Set(meta.removedModelIds || []);

  const mergedMap = new Map<string, DiscoveredAiModel>();
  for (const m of summary.savedModels || []) {
    if (!removedSet.has(m.id)) mergedMap.set(m.id, m);
  }
  for (const m of record.availableModels || []) {
    if (!removedSet.has(m.id) && !mergedMap.has(m.id)) mergedMap.set(m.id, m);
  }
  for (const m of meta.manualSavedModels || []) {
    if (!removedSet.has(m.id)) mergedMap.set(m.id, m);
  }
  const models: UniversalSavedModelItem[] = Array.from(mergedMap.values()).map((m) => ({
    id: m.id,
    displayName: m.displayName || m.id,
    enabled: !disabledSet.has(m.id),
    isDefault: m.id === record.modelId,
    source: manualSet.has(m.id) ? 'MANUAL' : 'DISCOVERED',
    capabilities: Array.isArray(m.supportedMethods) ? m.supportedMethods : [],
    inputTokenLimit: m.inputTokenLimit,
    outputTokenLimit: m.outputTokenLimit,
  }));

  if (record.modelId && !models.some((m) => m.id === record.modelId)) {
    models.unshift({
      id: record.modelId,
      displayName: record.modelId,
      enabled: !disabledSet.has(record.modelId),
      isDefault: true,
      source: 'MANUAL',
      capabilities: [],
    });
  }

  return {
    id: summary.id,
    name: summary.name,
    providerType: summary.providerType || 'custom_openai',
    protocol: meta.protocol || summary.protocol,
    baseUrl: summary.baseUrl,
    keyMasked: summary.keyMasked,
    configured: summary.configured,
    enabled: summary.enabled,
    active: summary.active,
    isFallback: Boolean(summary.isFallback),
    authMethod: meta.authMethod,
    authHeaderName: meta.authHeaderName,
    authQueryParam: meta.authQueryParam,
    customHeaderKeys: Object.keys(meta.customHeaders || {}),
    organizationId: meta.organizationId,
    apiVersion: meta.apiVersion,
    timeoutMs: meta.timeoutMs,
    customRestConfig: meta.customRestConfig,
    defaultModelId: record.modelId,
    models,
    savedModelCount: models.length,
    connectionStatus:
      meta.lastConnectionTest?.status ||
      (summary.verified ? 'CONNECTED' : summary.status || 'UNVERIFIED'),
    lastConnectionTest: meta.lastConnectionTest,
    lastGenerationTest: meta.lastGenerationTest,
    lastLatencyMs: summary.lastLatencyMs ?? meta.lastGenerationTest?.latencyMs ?? meta.lastConnectionTest?.latencyMs ?? null,
    lastErrorMessage: summary.lastErrorMessage ?? null,
    createdAt: summary.createdAt,
    updatedAt: meta.updatedAt || summary.updatedAt || summary.createdAt,
  };
}

export function listUniversalProviderViews(): UniversalProviderView[] {
  return listCustomAiProviderSummaries()
    .map((p) => toUniversalProviderView(p.id))
    .filter((v): v is UniversalProviderView => Boolean(v));
}

export function toRomanUrduExplanation(
  status: UniversalProviderTestStatus,
  httpStatus: number | null,
  rawError?: string | null
): { romanUrdu: string; suggestedFix: string } {
  const errLower = String(rawError || '').toLowerCase();
  if (errLower.includes('{account_id}') || errLower.includes('account_id')) {
    return {
      romanUrdu: 'Cloudflare Base URL mein "{ACCOUNT_ID}" placeholder abhi replace nahi hua.',
      suggestedFix: 'Apna asli Cloudflare Account ID Base URL mein daalein aur dubara Test Connection karein.',
    };
  }
  if (httpStatus === 402) {
    return {
      romanUrdu: 'Is provider account ka credit ya balance khatam ho gaya hai (HTTP 402).',
      suggestedFix: 'Account credits check karein, free model select karein, ya dusra working provider use karein.',
    };
  }
  switch (status) {
    case 'AUTHENTICATION FAILED':
      if (errLower.includes('1001') || errLower.includes('z.ai') || errLower.includes('bigmodel')) {
        return {
          romanUrdu: 'Z AI / Zhipu API key missing/invalid hai ya region Base URL mismatch hai (api.z.ai vs open.bigmodel.cn keys alag hoti hain).',
          suggestedFix: 'International key ke liye https://api.z.ai/api/paas/v4 aur China key ke liye https://open.bigmodel.cn/api/paas/v4 use karein.',
        };
      }
      return {
        romanUrdu: 'API key ghalat hai ya expire ho chuki hai. Provider ne access reject kar diya.',
        suggestedFix: 'Admin Panel mein sahi API key dubara save karein aur Auth Method check karein.',
      };
    case 'MODEL NOT FOUND':
      return {
        romanUrdu: 'Diya gaya Model ID provider ke paas maujood nahi ya aap ke account ke liye available nahi.',
        suggestedFix: 'Refresh Models karein ya exact supported Model ID manually add karein.',
      };
    case 'RATE LIMITED':
      return {
        romanUrdu: 'Provider ki request speed limit (HTTP 429) poori ho chuki hai.',
        suggestedFix: 'Thori der baad retry karein ya secondary backup provider enable karein.',
      };
    case 'QUOTA EXHAUSTED':
      return {
        romanUrdu: 'Is API key ka balance / free quota khatam ho gaya hai.',
        suggestedFix: 'Billing/quota check karein ya dusra working provider activate karein.',
      };
    case 'TIMEOUT':
      return {
        romanUrdu: 'Provider ne waqt par jawab nahi diya (request timeout).',
        suggestedFix: 'Timeout limit barhayein ya chhota/tez model select karein.',
      };
    case 'UNSUPPORTED PROTOCOL':
      return {
        romanUrdu: 'Yeh provider selected API protocol support nahi karta.',
        suggestedFix: 'OpenAI-compatible, Responses API, Anthropic, Gemini ya Custom REST protocol select karein.',
      };
    case 'NETWORK ERROR':
      return {
        romanUrdu: 'Provider URL tak connection nahi ban saka. Base URL ya internet check karein.',
        suggestedFix: 'HTTPS Base URL verify karein aur Test Connection dubara chalayein.',
      };
    default:
      if (/empty response|invalid json|malformed/i.test(errLower)) {
        return {
          romanUrdu: `Provider ne khaali ya invalid JSON jawab diya (HTTP ${httpStatus ?? 'N/A'}).`,
          suggestedFix: 'Doosra saved model test karein ya structured JSON compatibility verify karein.',
        };
      }
      return {
        romanUrdu: `AI provider request fail hui (HTTP ${httpStatus ?? 'N/A'}): ${sanitizeAiSecretText(rawError || 'Unknown error').slice(0, 120)}`,
        suggestedFix: 'Model ID, Base URL, API key aur provider status AH ERRORS mein verify karein.',
      };
  }
}

export function classifyFailureStatus(httpStatus: number | null, category?: AiErrorCategory | null, msg = ''): UniversalProviderTestStatus {
  const lower = msg.toLowerCase();
  if (category === 'INVALID_API_KEY' || category === 'API_AUTHENTICATION_FAILED' || category === 'PERMISSION_DENIED' || httpStatus === 401 || httpStatus === 403) {
    return 'AUTHENTICATION FAILED';
  }
  if (category === 'MODEL_UNAVAILABLE' || httpStatus === 404 || /model.*not.*found|does not exist|unknown model/i.test(lower)) {
    return 'MODEL NOT FOUND';
  }
  if (category === 'QUOTA_EXCEEDED' || /quota|insufficient_quota|billing|credit/i.test(lower)) {
    return 'QUOTA EXHAUSTED';
  }
  if (category === 'RATE_LIMITED' || httpStatus === 429) {
    return 'RATE LIMITED';
  }
  if (httpStatus === 408 || /timeout|timed out|abort/i.test(lower)) {
    return 'TIMEOUT';
  }
  if (/unsupported protocol|dedicated adapter/i.test(lower)) {
    return 'UNSUPPORTED PROTOCOL';
  }
  if (category === 'NETWORK_ERROR' || httpStatus === 0 || /enotfound|econnrefused|fetch failed|network/i.test(lower)) {
    return 'NETWORK ERROR';
  }
  return 'GENERATION FAILED';
}

function buildAuthHeadersAndUrl(
  baseUrl: string,
  endpointPath: string,
  apiKey: string,
  meta: PersistedUniversalProviderMeta
): { url: string; headers: Record<string, string> } {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const safePath = sanitizeRestPath(endpointPath, '/');
  let fullUrl = `${cleanBase}${safePath.startsWith('/') ? '' : '/'}${safePath}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...meta.customHeaders,
  };
  if (meta.organizationId) {
    headers['OpenAI-Organization'] = meta.organizationId;
  }
  if (meta.apiVersion) {
    if (meta.protocol === 'anthropic') headers['anthropic-version'] = meta.apiVersion;
    else headers['X-API-Version'] = meta.apiVersion;
  }
  const key = (apiKey || '').trim();
  if (key) {
    switch (meta.authMethod) {
      case 'bearer':
        headers.Authorization = `Bearer ${key}`;
        break;
      case 'x-api-key':
        headers['x-api-key'] = key;
        break;
      case 'x-goog-api-key':
        headers['x-goog-api-key'] = key;
        break;
      case 'custom_header':
        headers[meta.authHeaderName?.trim() || 'X-API-Key'] = key;
        break;
      case 'query_param': {
        const param = encodeURIComponent(meta.authQueryParam?.trim() || 'key');
        fullUrl += `${fullUrl.includes('?') ? '&' : '?'}${param}=${encodeURIComponent(key)}`;
        break;
      }
      case 'none':
        break;
    }
  }
  return { url: fullUrl, headers };
}

function recordUniversalErrorToAhErrors(params: {
  provider: CustomAiProviderRecord;
  meta: PersistedUniversalProviderMeta;
  modelId: string;
  action: 'DISCOVER' | 'TEST' | 'GENERATE';
  status: UniversalProviderTestStatus;
  httpStatus: number | null;
  latencyMs: number;
  errorMessage: string;
  featureId?: string;
}): { romanUrdu: string; suggestedFix: string } {
  const safeErr = sanitizeAiSecretText(params.errorMessage).slice(0, 400);
  const { romanUrdu, suggestedFix } = toRomanUrduExplanation(params.status, params.httpStatus, safeErr);
  const safeEndpoint = params.provider.baseUrl.replace(/([?&](?:key|api_key|token)=)[^&]+/gi, '$1[REDACTED]');
  const cat: AiErrorCategory =
    params.status === 'AUTHENTICATION FAILED'
      ? 'API_AUTHENTICATION_FAILED'
      : params.status === 'MODEL NOT FOUND'
      ? 'MODEL_UNAVAILABLE'
      : params.status === 'RATE LIMITED'
      ? 'RATE_LIMITED'
      : params.status === 'QUOTA EXHAUSTED'
      ? 'QUOTA_EXCEEDED'
      : params.status === 'NETWORK ERROR'
      ? 'NETWORK_ERROR'
      : 'PROVIDER_UNAVAILABLE';

  appendAiDiagnostic({
    engineId: params.provider.id,
    engineName: params.provider.name,
    provider: params.provider.providerType || params.meta.protocol,
    modelId: params.modelId,
    action: params.action,
    ok: false,
    httpStatus: params.httpStatus,
    category: cat,
    latencyMs: params.latencyMs,
    message: `[${params.featureId || 'UNIVERSAL_MANAGER'}] ${safeErr} | Endpoint: ${safeEndpoint} | Roman Urdu: ${romanUrdu} | Fix: ${suggestedFix}`,
  });

  recordAiProviderError({
    providerId: params.provider.id,
    providerName: params.provider.name,
    providerType: params.provider.providerType || 'custom_openai',
    modelId: params.modelId,
    endpointUrl: safeEndpoint,
    httpStatus: params.httpStatus ?? 0,
    legacyCategory: cat,
    rawMessage: `${safeErr} | Roman Urdu: ${romanUrdu} | Fix: ${suggestedFix}`,
    affectedModule: params.featureId || 'universal_provider_manager',
  });

  try {
    pushDiagnosticLog(
      'AI',
      'ERROR',
      `[${params.provider.name} / ${params.modelId}] ${params.status} (HTTP ${params.httpStatus ?? 'N/A'}): ${safeErr} | Roman Urdu: ${romanUrdu} | Fix: ${suggestedFix}`
    );
  } catch {
    // Non-fatal
  }

  return { romanUrdu, suggestedFix };
}

export async function runUniversalConnectionTest(providerId: string): Promise<UniversalTestSnapshot> {
  const provider = getCustomAiProviderById(providerId);
  if (!provider) throw new Error('Provider not found.');
  const meta = getOrInitUniversalMeta(provider);
  const started = Date.now();
  const testedAt = new Date().toISOString();
  const protocol = meta.protocol;

  if (protocol === 'custom_rest') {
    const base = validateUniversalBaseUrl(provider.baseUrl, provider.providerType || 'custom_openai');
    const cfg = meta.customRestConfig;
    const ep = sanitizeRestPath(cfg?.endpointPath || '/', '/');
    const modelListPath = cfg?.modelListPath ? sanitizeRestPath(cfg.modelListPath, '') : '';
    const testPath = modelListPath || ep;
    const { url, headers } = buildAuthHeadersAndUrl(base, testPath, provider.apiKey, meta);
    try {
      const res = await fetch(url, {
        method: modelListPath ? 'GET' : 'OPTIONS',
        headers,
        signal: AbortSignal.timeout(Math.min(meta.timeoutMs, 15_000)),
      });
      const latencyMs = Date.now() - started;
      const ok = res.status < 400 || res.status === 405;
      const status: UniversalProviderTestStatus = ok
        ? 'CONNECTED'
        : classifyFailureStatus(res.status, null, `HTTP ${res.status}`);
      const errMsg = ok ? null : `Endpoint returned HTTP ${res.status}`;
      const expl = errMsg
        ? recordUniversalErrorToAhErrors({
            provider,
            meta,
            modelId: provider.modelId,
            action: 'TEST',
            status,
            httpStatus: res.status,
            latencyMs,
            errorMessage: errMsg,
          })
        : null;
      const snap: UniversalTestSnapshot = {
        kind: 'CONNECTION',
        status,
        ok,
        providerName: provider.name,
        modelId: provider.modelId,
        protocol,
        httpStatus: res.status,
        latencyMs,
        testedEndpointLabel: `${modelListPath ? 'GET' : 'OPTIONS'} ${testPath} (Custom REST reachability check)`,
        errorMessage: errMsg,
        romanUrduExplanation: expl?.romanUrdu ?? null,
        suggestedFix: expl?.suggestedFix ?? null,
        testedAt,
      };
      upsertUniversalMeta(provider.id, { lastConnectionTest: snap });
      return snap;
    } catch (err) {
      const latencyMs = Date.now() - started;
      const errMsg = sanitizeAiSecretText(err instanceof Error ? err.message : 'Network error');
      const status = classifyFailureStatus(0, null, errMsg);
      const expl = recordUniversalErrorToAhErrors({
        provider,
        meta,
        modelId: provider.modelId,
        action: 'TEST',
        status,
        httpStatus: 0,
        latencyMs,
        errorMessage: errMsg,
      });
      const snap: UniversalTestSnapshot = {
        kind: 'CONNECTION',
        status,
        ok: false,
        providerName: provider.name,
        modelId: provider.modelId,
        protocol,
        httpStatus: 0,
        latencyMs,
        testedEndpointLabel: `${testPath} (Custom REST reachability check)`,
        errorMessage: errMsg,
        romanUrduExplanation: expl.romanUrdu,
        suggestedFix: expl.suggestedFix,
        testedAt,
      };
      upsertUniversalMeta(provider.id, { lastConnectionTest: snap });
      return snap;
    }
  }

  // OpenAI / OpenAI Responses / Anthropic / Gemini: use real model discovery endpoint when supported
  const disc = await discoverProviderModels({
    providerType: provider.providerType || (protocol === 'gemini' ? 'custom_gemini' : protocol === 'anthropic' ? 'anthropic' : 'custom_openai'),
    protocol: protocol === 'openai_responses' ? 'openai' : protocol,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
  });
  const latencyMs = Date.now() - started;

  if (disc.ok) {
    recordAiProviderSuccess({
      providerId: provider.id,
      providerName: provider.name,
      providerType: provider.providerType || 'custom_openai',
      modelId: provider.modelId,
      httpStatus: disc.httpStatus,
    });
    const snap: UniversalTestSnapshot = {
      kind: 'CONNECTION',
      status: 'CONNECTED',
      ok: true,
      providerName: provider.name,
      modelId: provider.modelId,
      protocol,
      httpStatus: disc.httpStatus,
      latencyMs,
      testedEndpointLabel: `Models discovery endpoint (${disc.models.length} models returned)`,
      previewText: `Authenticated & discovered ${disc.models.length} model(s).`,
      testedAt,
    };
    upsertUniversalMeta(provider.id, { lastConnectionTest: snap });
    return snap;
  }

  const status = classifyFailureStatus(disc.httpStatus, disc.errorCategory, disc.errorMessage || '');
  const expl = recordUniversalErrorToAhErrors({
    provider,
    meta,
    modelId: provider.modelId,
    action: 'TEST',
    status,
    httpStatus: disc.httpStatus,
    latencyMs,
    errorMessage: disc.errorMessage || 'Connection test failed',
  });
  const snap: UniversalTestSnapshot = {
    kind: 'CONNECTION',
    status,
    ok: false,
    providerName: provider.name,
    modelId: provider.modelId,
    protocol,
    httpStatus: disc.httpStatus,
    latencyMs,
    testedEndpointLabel: 'Models discovery / auth endpoint',
    errorMessage: sanitizeAiSecretText(disc.errorMessage || 'Connection failed'),
    romanUrduExplanation: expl.romanUrdu,
    suggestedFix: expl.suggestedFix,
    testedAt,
  };
  upsertUniversalMeta(provider.id, { lastConnectionTest: snap });
  return snap;
}

export async function runUniversalGenerationTest(
  providerId: string,
  modelIdOverride?: string
): Promise<UniversalTestSnapshot> {
  const provider = getCustomAiProviderById(providerId);
  if (!provider) throw new Error('Provider not found.');
  const meta = getOrInitUniversalMeta(provider);
  const modelId = (modelIdOverride || provider.modelId || '').trim();
  const started = Date.now();
  const testedAt = new Date().toISOString();
  const protocol = meta.protocol;

  if (!modelId) {
    throw new AiProviderError({
      message: 'Please select or manually add a Model ID before running Test Generation.',
      statusCode: 400,
      aiCategory: 'MODEL_UNAVAILABLE',
    });
  }
  if (isNonTextGenerationModel(modelId)) {
    throw new AiProviderError({
      message: `Model "${modelId}" is an image/audio/embedding model and does not support text or JSON generation tests.`,
      statusCode: 400,
      aiCategory: 'MODEL_UNAVAILABLE',
      modelId,
    });
  }

  try {
    let text = '';
    let httpStatus = 200;
    let endpointLabel = '';

    if (protocol === 'openai_responses') {
      const base = validateUniversalBaseUrl(provider.baseUrl, provider.providerType || 'custom_openai').replace(/\/responses$/i, '');
      const ep = /\/v\d+$/i.test(base) ? '/responses' : '/v1/responses';
      endpointLabel = `POST ${ep}`;
      const { url, headers } = buildAuthHeadersAndUrl(base, ep, provider.apiKey, meta);
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelId,
          input: AI_TEST_PROBE_PROMPT,
          max_output_tokens: 64,
        }),
        signal: AbortSignal.timeout(meta.timeoutMs),
      });
      httpStatus = res.status;
      const bodyText = await res.text();
      if (!res.ok) {
        throw new AiProviderError({
          message: sanitizeAiSecretText(bodyText.slice(0, 260) || `HTTP ${res.status}`),
          statusCode: res.status,
          aiCategory: res.status === 401 || res.status === 403 ? 'API_AUTHENTICATION_FAILED' : res.status === 404 ? 'MODEL_UNAVAILABLE' : res.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE',
        });
      }
      const parsed = JSON.parse(bodyText) as {
        output_text?: string;
        output?: Array<{ content?: Array<{ text?: string }> }>;
      };
      text =
        parsed.output_text ||
        parsed.output?.flatMap((o) => o.content || []).map((c) => c.text || '').join(' ').trim() ||
        '';
      if (!text) {
        throw new AiProviderError({
          message: `Responses API returned empty text for model "${modelId}".`,
          statusCode: 502,
          aiCategory: 'PROVIDER_UNAVAILABLE',
        });
      }
    } else if (protocol === 'custom_rest') {
      const cfg = meta.customRestConfig;
      if (!cfg?.endpointPath || !cfg?.promptField || !cfg?.textPath) {
        throw new AiProviderError({
          message: 'Custom REST adapter requires endpointPath, promptField, and textPath mapping (or a dedicated adapter for proprietary protocols).',
          statusCode: 400,
          aiCategory: 'PROVIDER_UNAVAILABLE',
        });
      }
      const base = validateUniversalBaseUrl(provider.baseUrl, provider.providerType || 'custom_openai');
      const ep = sanitizeRestPath(cfg.endpointPath, '/');
      endpointLabel = `POST ${ep} (Custom REST)`;
      const payload: Record<string, unknown> = {};
      setJsonField(payload, sanitizeDottedPath(cfg.promptField), AI_TEST_PROBE_PROMPT);
      if (cfg.systemField) setJsonField(payload, sanitizeDottedPath(cfg.systemField), 'Reply concisely.');
      if (cfg.modelField) setJsonField(payload, sanitizeDottedPath(cfg.modelField), modelId);
      if (cfg.maxTokensField) setJsonField(payload, sanitizeDottedPath(cfg.maxTokensField), 64);

      const { url, headers } = buildAuthHeadersAndUrl(base, ep, provider.apiKey, meta);
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(meta.timeoutMs),
      });
      httpStatus = res.status;
      const bodyText = await res.text();
      if (!res.ok) {
        throw new AiProviderError({
          message: sanitizeAiSecretText(bodyText.slice(0, 260) || `HTTP ${res.status}`),
          statusCode: res.status,
          aiCategory: res.status === 401 || res.status === 403 ? 'API_AUTHENTICATION_FAILED' : res.status === 404 ? 'MODEL_UNAVAILABLE' : res.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE',
        });
      }
      const parsed = JSON.parse(bodyText) as Record<string, unknown>;
      const extracted = readJsonPath(parsed, sanitizeDottedPath(cfg.textPath));
      text = typeof extracted === 'string' ? extracted.trim() : extracted !== undefined ? JSON.stringify(extracted) : '';
      if (!text) {
        throw new AiProviderError({
          message: `No text found at response mapping path "${cfg.textPath}".`,
          statusCode: 502,
          aiCategory: 'PROVIDER_UNAVAILABLE',
        });
      }
    } else {
      endpointLabel = `${protocol.toUpperCase()} generation probe`;
      const result = await generateProviderText(
        {
          id: provider.id,
          name: provider.name,
          protocol,
          providerType: provider.providerType,
          baseUrl: provider.baseUrl,
          modelId,
          apiKey: provider.apiKey,
        },
        {
          systemInstruction: 'You are an AH TRADING connectivity verifier. Reply concisely.',
          prompt: AI_TEST_PROBE_PROMPT,
          thinkingLevel: 'LOW',
          expectJson: false,
          maxOutputTokens: 128,
          disableThinking: true,
          timeoutMs: meta.timeoutMs,
        }
      );
      text = result.text;
      httpStatus = result.httpStatus;
    }

    const latencyMs = Date.now() - started;
    recordCustomAiProviderTelemetry(provider.id, {
      kind: 'GENERATE',
      ok: true,
      httpStatus,
      latencyMs,
    });
    recordAiProviderSuccess({
      providerId: provider.id,
      providerName: provider.name,
      providerType: provider.providerType || 'custom_openai',
      modelId,
      httpStatus,
    });

    const snap: UniversalTestSnapshot = {
      kind: 'GENERATION',
      status: 'TEST PASSED',
      ok: true,
      providerName: provider.name,
      modelId,
      protocol,
      httpStatus,
      latencyMs,
      testedEndpointLabel: endpointLabel,
      previewText: sanitizeAiSecretText(text).slice(0, 180),
      testedAt,
    };
    upsertUniversalMeta(provider.id, { lastGenerationTest: snap });
    return snap;
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isProv = err instanceof AiProviderError;
    const httpStatus = isProv ? err.statusCode : 0;
    const aiCat = isProv ? err.aiCategory : null;
    const rawMsg = sanitizeAiSecretText(err instanceof Error ? err.message : 'Generation failed');
    const status = classifyFailureStatus(httpStatus, aiCat, rawMsg);

    // IMPORTANT: Never overwrite the currently active engine when a test fails!
    recordCustomAiProviderTelemetry(provider.id, {
      kind: 'GENERATE',
      ok: false,
      httpStatus: httpStatus || null,
      latencyMs,
      errorCategory: aiCat || 'PROVIDER_UNAVAILABLE',
      errorMessage: rawMsg,
    });

    const expl = recordUniversalErrorToAhErrors({
      provider,
      meta,
      modelId,
      action: 'GENERATE',
      status,
      httpStatus: httpStatus || null,
      latencyMs,
      errorMessage: rawMsg,
    });

    const snap: UniversalTestSnapshot = {
      kind: 'GENERATION',
      status,
      ok: false,
      providerName: provider.name,
      modelId,
      protocol,
      httpStatus: httpStatus || null,
      latencyMs,
      testedEndpointLabel: `${protocol.toUpperCase()} generation probe`,
      errorMessage: rawMsg,
      romanUrduExplanation: expl.romanUrdu,
      suggestedFix: expl.suggestedFix,
      testedAt,
    };
    upsertUniversalMeta(provider.id, { lastGenerationTest: snap });
    return snap;
  }
}

export function mergeDiscoveredModelsForProvider(
  providerId: string,
  discovered: DiscoveredAiModel[]
): UniversalProviderView | null {
  const provider = getCustomAiProviderById(providerId);
  if (!provider) return null;
  updateCustomAiProvider(providerId, {
    availableModels: discovered.slice(0, 500),
  });
  return toUniversalProviderView(providerId);
}

export function addManualModelToProvider(
  providerId: string,
  modelIdRaw: string,
  displayNameRaw?: string,
  setDefault = false
): UniversalProviderView | null {
  const provider = getCustomAiProviderById(providerId);
  if (!provider) return null;
  const modelId = modelIdRaw.trim();
  if (!modelId) throw new Error('Model ID is required.');
  const meta = getOrInitUniversalMeta(provider);
  const manualList = [...(meta.manualSavedModels || [])];
  const entry: DiscoveredAiModel = {
    id: modelId,
    displayName: (displayNameRaw || modelId).trim(),
    supportedMethods: ['generateContent'],
    supportsGeneration: true,
    multimodal: false,
    reasoning: false,
  };
  const idx = manualList.findIndex((m) => m.id === modelId);
  if (idx >= 0) manualList[idx] = { ...manualList[idx], displayName: entry.displayName };
  else manualList.push(entry);

  const manualIds = Array.from(new Set([...(meta.manualModelIds || []), modelId]));
  const removedIds = (meta.removedModelIds || []).filter((id) => id !== modelId);
  upsertUniversalMeta(providerId, { manualModelIds: manualIds, removedModelIds: removedIds, manualSavedModels: manualList });
  if (setDefault || !provider.modelId) {
    updateCustomAiProvider(providerId, { modelId });
  }
  return toUniversalProviderView(providerId);
}

export function updateModelInProvider(
  providerId: string,
  modelId: string,
  patch: { displayName?: string; enabled?: boolean; isDefault?: boolean }
): UniversalProviderView | null {
  const provider = getCustomAiProviderById(providerId);
  if (!provider) return null;
  const meta = getOrInitUniversalMeta(provider);
  const manualList = [...(meta.manualSavedModels || [])];
  const idx = manualList.findIndex((m) => m.id === modelId);
  if (idx >= 0 && patch.displayName?.trim()) {
    manualList[idx] = { ...manualList[idx], displayName: patch.displayName.trim() };
  }
  const disabledSet = new Set(meta.disabledModelIds || []);
  if (typeof patch.enabled === 'boolean') {
    if (patch.enabled) disabledSet.delete(modelId);
    else disabledSet.add(modelId);
  }
  upsertUniversalMeta(providerId, {
    disabledModelIds: Array.from(disabledSet),
    manualSavedModels: manualList,
  });
  if (patch.isDefault) {
    updateCustomAiProvider(providerId, { modelId });
  }
  return toUniversalProviderView(providerId);
}

export function removeModelFromProvider(providerId: string, modelId: string): UniversalProviderView | null {
  const provider = getCustomAiProviderById(providerId);
  if (!provider) return null;
  const meta = getOrInitUniversalMeta(provider);
  const manualList = (meta.manualSavedModels || []).filter((m) => m.id !== modelId);
  const manualIds = (meta.manualModelIds || []).filter((id) => id !== modelId);
  const disabledIds = (meta.disabledModelIds || []).filter((id) => id !== modelId);
  const removedIds = Array.from(new Set([...(meta.removedModelIds || []), modelId]));
  const nextAvail = (provider.availableModels || []).filter((m) => m.id !== modelId);
  upsertUniversalMeta(providerId, {
    manualModelIds: manualIds,
    disabledModelIds: disabledIds,
    removedModelIds: removedIds,
    manualSavedModels: manualList,
  });
  const nextDefault = provider.modelId === modelId ? manualList[0]?.id || nextAvail[0]?.id || '' : provider.modelId;
  updateCustomAiProvider(providerId, { availableModels: nextAvail, modelId: nextDefault });
  return toUniversalProviderView(providerId);
}

export function appendUniversalFailoverLog(entry: Omit<UniversalFailoverLogEntry, 'id' | 'timestamp'>): void {
  store.failoverLogs.unshift({
    id: `uf-${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    ...entry,
    failureReason: sanitizeAiSecretText(entry.failureReason).slice(0, 260),
  });
  store.failoverLogs = store.failoverLogs.slice(0, 200);
  saveStore();
}

export function listUniversalFailoverLogs(limit = 50): UniversalFailoverLogEntry[] {
  return store.failoverLogs.slice(0, Math.max(1, Math.min(200, limit)));
}
