import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseRetryAfterDurationMs, sanitizeAiSecretText } from './aiProviders.ts';
import type { ModelHealthState, ProviderModelHealthEntry } from '../src/types/aiSelections.ts';

export type AiMonitorErrorCategory =
  | 'INVALID_API_KEY'
  | 'AUTHENTICATION_FAILED'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMIT_EXCEEDED'
  | 'DAILY_QUOTA_EXHAUSTED'
  | 'MODEL_NOT_FOUND'
  | 'INVALID_API_ENDPOINT'
  | 'CONNECTION_FAILED'
  | 'REQUEST_TIMEOUT'
  | 'SERVER_ERROR'
  | 'INVALID_RESPONSE'
  | 'EMPTY_RESPONSE'
  | 'JSON_PARSING_ERROR'
  | 'PROVIDER_UNAVAILABLE'
  | 'BILLING_QUOTA_ERROR'
  | 'UNKNOWN_AI_ERROR';

export type ProviderQuotaState =
  | 'AVAILABLE'
  | 'RATE_LIMITED_TEMP'
  | 'DAILY_QUOTA_EXHAUSTED'
  | 'AUTH_FAILED'
  | 'UNAVAILABLE';

export interface PersistedProviderHealth {
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  quotaState: ProviderQuotaState;
  blockedUntilMs: number | null; // ONLY set for short temporary RPM limits, NEVER fake daily reset times
  lastHttpStatus: number | null;
  lastErrorCategory: AiMonitorErrorCategory | null;
  lastErrorMessage: string | null;
  lastSuccessAt: string | null;
  last429At: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  dailyQuotaObservedAt: string | null;
  updatedAt: string;
}

export interface AiErrorMonitorEntry {
  id: string;
  fingerprint: string;
  providerId: string;
  providerName: string;
  modelName: string;
  endpointMasked: string;
  httpStatus: number | null;
  exactProviderMessage: string;
  errorCategory: AiMonitorErrorCategory;
  requestId: string | null;
  affectedModule: string;
  frequency: number;
  firstOccurrenceAt: string;
  lastOccurrenceAt: string;
  status: 'OPEN' | 'RECOVERED' | 'RESOLVED';
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  recoveredAt?: string | null;
  history: Array<{ at: string; module: string; httpStatus: number | null; requestId?: string | null }>;
}

export interface AiReliabilityControls {
  autoFallbackEnabled: boolean;
  autoRequestsEnabled: boolean;
  dedupeCacheTtlSec: number;
}

interface AiReliabilityDiskState {
  controls: AiReliabilityControls;
  providers: Record<string, PersistedProviderHealth>;
  modelHealth?: Record<string, ProviderModelHealthEntry>;
  errors: AiErrorMonitorEntry[];
}

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'ai_reliability_store.json');

const DEFAULT_STATE: AiReliabilityDiskState = {
  controls: {
    autoFallbackEnabled: true,
    autoRequestsEnabled: true,
    dedupeCacheTtlSec: 90,
  },
  providers: {},
  modelHealth: {},
  errors: [],
};

let state: AiReliabilityDiskState = loadState();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

type ReliabilityEventHook = (event: { type: string; payload: unknown; adminOnly?: boolean }) => void;
let eventHook: ReliabilityEventHook | null = null;

export function setAiReliabilityEventHook(hook: ReliabilityEventHook | null): void {
  eventHook = hook;
}

function loadState(): AiReliabilityDiskState {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return {
        controls: { ...DEFAULT_STATE.controls },
        providers: {},
        modelHealth: {},
        errors: [],
      };
    }
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<AiReliabilityDiskState>;
    return {
      controls: {
        ...DEFAULT_STATE.controls,
        ...(raw.controls || {}),
      },
      providers: raw.providers && typeof raw.providers === 'object' ? raw.providers : {},
      modelHealth: raw.modelHealth && typeof raw.modelHealth === 'object' ? raw.modelHealth : {},
      errors: Array.isArray(raw.errors) ? raw.errors : [],
    };
  } catch {
    return {
      controls: { ...DEFAULT_STATE.controls },
      providers: {},
      modelHealth: {},
      errors: [],
    };
  }
}

export function flushAiReliabilityStoreSync(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  } catch {
    // Non-fatal persistence error
  }
}

function scheduleSave(immediate = false): void {
  if (immediate) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    flushAiReliabilityStoreSync();
    return;
  }
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushAiReliabilityStoreSync();
  }, 300);
}

export function maskEndpointUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return 'unknown';
  try {
    const parsed = new URL(clean);
    const sensitiveParams = ['key', 'api_key', 'apikey', 'token', 'access_token', 'auth', 'secret'];
    for (const param of sensitiveParams) {
      if (parsed.searchParams.has(param)) {
        parsed.searchParams.set(param, '[REDACTED]');
      }
    }
    return sanitizeAiSecretText(parsed.toString());
  } catch {
    return sanitizeAiSecretText(clean).slice(0, 180);
  }
}

export function isDailyQuotaErrorMessage(rawMessage: string): boolean {
  return /requests per day|per-day|per day|daily limit|daily quota|quota exhausted|quota.*for today|resource_exhausted|free tier.*20|GenerateRequestsPerDay|PerDayPerProjectPerModel|exceeded your current quota/i.test(
    String(rawMessage || '')
  );
}

export function mapToMonitorErrorCategory(params: {
  httpStatus?: number | null;
  legacyCategory?: string;
  message: string;
}): AiMonitorErrorCategory {
  const status = params.httpStatus ?? null;
  const msg = String(params.message || '').toLowerCase();
  const leg = String(params.legacyCategory || '').toUpperCase();

  if (status === 429 || leg === 'RATE_LIMITED' || leg === 'QUOTA_EXCEEDED' || msg.includes('429') || msg.includes('quota') || msg.includes('rate limit')) {
    if (/billing|hard limit|insufficient_quota|payment required/i.test(msg)) return 'BILLING_QUOTA_ERROR';
    if (isDailyQuotaErrorMessage(msg) || leg === 'QUOTA_EXCEEDED') return 'DAILY_QUOTA_EXHAUSTED';
    return 'RATE_LIMIT_EXCEEDED';
  }
  if (status === 401 || leg === 'INVALID_API_KEY' || leg === 'API_AUTHENTICATION_FAILED') {
    if (msg.includes('invalid') && msg.includes('key')) return 'INVALID_API_KEY';
    return 'AUTHENTICATION_FAILED';
  }
  if (status === 403 || leg === 'PERMISSION_DENIED') {
    if (/billing/i.test(msg)) return 'BILLING_QUOTA_ERROR';
    return 'PERMISSION_DENIED';
  }
  if (status === 404 || leg === 'MODEL_UNAVAILABLE' || leg === 'AI_MODEL_UNAVAILABLE') {
    if (/endpoint|route|url/i.test(msg) && !/model/i.test(msg)) return 'INVALID_API_ENDPOINT';
    return 'MODEL_NOT_FOUND';
  }
  if (status === 504 || leg === 'TIMEOUT' || /timeout|timed out|abort/i.test(msg)) {
    return 'REQUEST_TIMEOUT';
  }
  if (
    /MALFORMED_FUNCTION_CALL|UNEXPECTED_TOOL_CALL|TOO_MANY_TOOL_CALLS|malformed function call/i.test(msg)
  ) {
    return 'INVALID_RESPONSE';
  }
  if (leg === 'EMPTY_RESPONSE' || /empty response|empty content|empty streaming response|empty payload|returned an empty/i.test(msg)) {
    return 'EMPTY_RESPONSE';
  }
  if (leg === 'JSON_PARSING_ERROR' || /invalid json|json parse|unexpected token|malformed json/i.test(msg)) {
    return 'JSON_PARSING_ERROR';
  }
  if (leg === 'INVALID_RESPONSE' || /missing required/i.test(msg)) {
    return 'INVALID_RESPONSE';
  }
  if (leg === 'NETWORK_ERROR' || /econnrefused|enotfound|fetch failed|network error/i.test(msg)) {
    return 'CONNECTION_FAILED';
  }
  if (status === 500 || status === 502 || status === 503) {
    return status === 503 ? 'PROVIDER_UNAVAILABLE' : 'SERVER_ERROR';
  }
  if (leg === 'PROVIDER_UNAVAILABLE') return 'PROVIDER_UNAVAILABLE';
  return 'UNKNOWN_AI_ERROR';
}

function mapCategoryToModelHealthState(category: AiMonitorErrorCategory): ModelHealthState {
  switch (category) {
    case 'DAILY_QUOTA_EXHAUSTED':
    case 'BILLING_QUOTA_ERROR':
      return 'QUOTA_EXHAUSTED';
    case 'RATE_LIMIT_EXCEEDED':
      return 'RATE_LIMITED';
    case 'REQUEST_TIMEOUT':
      return 'TIMEOUT';
    case 'INVALID_API_KEY':
    case 'AUTHENTICATION_FAILED':
    case 'PERMISSION_DENIED':
      return 'AUTH_FAILED';
    case 'EMPTY_RESPONSE':
      return 'EMPTY_RESPONSE';
    case 'PROVIDER_UNAVAILABLE':
    case 'SERVER_ERROR':
    case 'CONNECTION_FAILED':
    case 'MODEL_NOT_FOUND':
    case 'INVALID_API_ENDPOINT':
      return 'UPSTREAM_UNAVAILABLE';
    default:
      return 'UPSTREAM_UNAVAILABLE';
  }
}

function getOrCreateModelHealth(
  providerId: string,
  modelId: string,
  meta?: { providerName?: string; providerType?: string }
): ProviderModelHealthEntry {
  if (!state.modelHealth) state.modelHealth = {};
  const cleanModel = String(modelId || 'default').trim();
  const key = `${providerId}::${cleanModel}`;
  const existing = state.modelHealth[key];
  if (existing) {
    if (meta?.providerName) existing.providerName = meta.providerName;
    if (meta?.providerType) existing.providerType = meta.providerType;
    return existing;
  }
  const created: ProviderModelHealthEntry = {
    key,
    providerId,
    providerName: meta?.providerName || providerId,
    providerType: meta?.providerType || 'custom',
    modelId: cleanModel,
    healthState: 'AVAILABLE',
    blockedUntilMs: null,
    retryAfterSec: null,
    lastHttpStatus: null,
    lastErrorCategory: null,
    lastErrorMessage: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    last429At: null,
    emptyResponseCount: 0,
    rateLimitCount: 0,
    consecutiveFailures: 0,
    updatedAt: new Date().toISOString(),
  };
  state.modelHealth[key] = created;
  return created;
}

function getOrCreateProviderHealth(
  providerId: string,
  meta?: { providerName?: string; providerType?: string; modelId?: string }
): PersistedProviderHealth {
  const existing = state.providers[providerId];
  if (existing) {
    if (meta?.providerName) existing.providerName = meta.providerName;
    if (meta?.providerType) existing.providerType = meta.providerType;
    if (meta?.modelId) existing.modelId = meta.modelId;
    return existing;
  }
  const now = new Date().toISOString();
  const created: PersistedProviderHealth = {
    providerId,
    providerName: meta?.providerName || providerId,
    providerType: meta?.providerType || 'gemini',
    modelId: meta?.modelId || '',
    quotaState: 'AVAILABLE',
    blockedUntilMs: null,
    lastHttpStatus: null,
    lastErrorCategory: null,
    lastErrorMessage: null,
    lastSuccessAt: null,
    last429At: null,
    lastFailureAt: null,
    consecutiveFailures: 0,
    dailyQuotaObservedAt: null,
    updatedAt: now,
  };
  state.providers[providerId] = created;
  return created;
}

export function getAiReliabilityControls(): AiReliabilityControls {
  return { ...state.controls };
}

export function updateAiReliabilityControls(patch: Partial<AiReliabilityControls>): AiReliabilityControls {
  state.controls = {
    autoFallbackEnabled:
      typeof patch.autoFallbackEnabled === 'boolean'
        ? patch.autoFallbackEnabled
        : state.controls.autoFallbackEnabled,
    autoRequestsEnabled:
      typeof patch.autoRequestsEnabled === 'boolean'
        ? patch.autoRequestsEnabled
        : state.controls.autoRequestsEnabled,
    dedupeCacheTtlSec:
      typeof patch.dedupeCacheTtlSec === 'number' && Number.isFinite(patch.dedupeCacheTtlSec)
        ? Math.max(15, Math.min(600, Math.round(patch.dedupeCacheTtlSec)))
        : state.controls.dedupeCacheTtlSec,
  };
  scheduleSave(true);
  eventHook?.({ type: 'ai:quota-updated', payload: getQuotaStatusSnapshot() });
  return { ...state.controls };
}

const DEFAULT_DAILY_QUOTA_COOLDOWN_MS = 300_000;

function isDifferentUtcDay(isoTimestamp: string | null | undefined): boolean {
  if (!isoTimestamp) return false;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getUTCFullYear() !== now.getUTCFullYear() ||
    d.getUTCMonth() !== now.getUTCMonth() ||
    d.getUTCDate() !== now.getUTCDate()
  );
}

export function isProviderBlockedByQuota(providerId: string): {
  blocked: boolean;
  reason?: string;
  state: ProviderQuotaState;
  blockedUntilMs: number | null;
} {
  const rec = state.providers[providerId];
  if (!rec) return { blocked: false, state: 'AVAILABLE', blockedUntilMs: null };

  // Daily quota exhaustion blocks during its bounded cooldown / UTC day, then becomes probe-eligible
  // so healthy recovered providers (like Built-in Gemini) recover automatically without manual repair.
  if (rec.quotaState === 'DAILY_QUOTA_EXHAUSTED') {
    const cooldownElapsed = Boolean(rec.blockedUntilMs && Date.now() >= rec.blockedUntilMs);
    if (cooldownElapsed || isDifferentUtcDay(rec.dailyQuotaObservedAt)) {
      rec.quotaState = 'AVAILABLE';
      rec.blockedUntilMs = null;
      rec.updatedAt = new Date().toISOString();
      scheduleSave(false);
      return { blocked: false, state: 'AVAILABLE', blockedUntilMs: null };
    }
    return {
      blocked: true,
      state: 'DAILY_QUOTA_EXHAUSTED',
      blockedUntilMs: rec.blockedUntilMs,
      reason: `AI provider temporarily unavailable. ${rec.providerName} daily quota reached. Waiting for provider recovery.`,
    };
  }

  // Temporary RPM rate limit expires cleanly after cooldown window
  if (rec.quotaState === 'RATE_LIMITED_TEMP') {
    if (rec.blockedUntilMs && Date.now() < rec.blockedUntilMs) {
      return {
        blocked: true,
        state: 'RATE_LIMITED_TEMP',
        blockedUntilMs: rec.blockedUntilMs,
        reason: `${rec.providerName} is temporarily rate limited. Cooling down before retrying.`,
      };
    }
    // Temporary window expired; allow next attempt
    rec.quotaState = 'AVAILABLE';
    rec.blockedUntilMs = null;
    rec.updatedAt = new Date().toISOString();
    scheduleSave(false);
  }

  if (rec.quotaState === 'AUTH_FAILED') {
    return {
      blocked: true,
      state: 'AUTH_FAILED',
      blockedUntilMs: null,
      reason: `${rec.providerName} authentication failed. Update API key or switch provider in Admin AI Error Monitor.`,
    };
  }

  return { blocked: false, state: rec.quotaState, blockedUntilMs: rec.blockedUntilMs };
}

/**
 * Independent per-provider + per-model health/quota guard.
 * One model's HTTP 429 or empty response NEVER blocks a different model or provider.
 */
export function isModelBlockedByQuota(
  providerId: string,
  modelId: string
): {
  blocked: boolean;
  reason?: string;
  state: ModelHealthState;
  blockedUntilMs: number | null;
  retryAfterSec: number | null;
} {
  const key = `${providerId}::${String(modelId || 'default').trim()}`;
  const mRec = state.modelHealth?.[key];
  if (mRec) {
    if (mRec.healthState === 'QUOTA_EXHAUSTED') {
      const provRec = state.providers[providerId];
      if ((mRec.blockedUntilMs && Date.now() >= mRec.blockedUntilMs) || isDifferentUtcDay(mRec.last429At || provRec?.dailyQuotaObservedAt)) {
        mRec.healthState = 'AVAILABLE';
        mRec.blockedUntilMs = null;
        mRec.retryAfterSec = null;
        mRec.updatedAt = new Date().toISOString();
        scheduleSave(false);
        return { blocked: false, state: 'AVAILABLE', blockedUntilMs: null, retryAfterSec: null };
      }
      const waitSec = mRec.blockedUntilMs ? Math.max(1, Math.ceil((mRec.blockedUntilMs - Date.now()) / 1000)) : null;
      return {
        blocked: true,
        state: 'QUOTA_EXHAUSTED',
        blockedUntilMs: mRec.blockedUntilMs,
        retryAfterSec: waitSec,
        reason: `${mRec.providerName} (${mRec.modelId}) quota exhausted${waitSec ? ` — retry after ~${waitSec}s` : ' — waiting for provider quota reset'}.`,
      };
    }
    if (mRec.healthState === 'RATE_LIMITED') {
      if (mRec.blockedUntilMs && Date.now() < mRec.blockedUntilMs) {
        const waitSec = Math.max(1, Math.ceil((mRec.blockedUntilMs - Date.now()) / 1000));
        return {
          blocked: true,
          state: 'RATE_LIMITED',
          blockedUntilMs: mRec.blockedUntilMs,
          retryAfterSec: waitSec,
          reason: `${mRec.providerName} (${mRec.modelId}) temporarily rate limited — retry after ${waitSec}s.`,
        };
      }
      mRec.healthState = 'AVAILABLE';
      mRec.blockedUntilMs = null;
      mRec.retryAfterSec = null;
      mRec.updatedAt = new Date().toISOString();
      scheduleSave(false);
    }
    if (mRec.healthState === 'AUTH_FAILED') {
      return {
        blocked: true,
        state: 'AUTH_FAILED',
        blockedUntilMs: null,
        retryAfterSec: null,
        reason: `${mRec.providerName} (${mRec.modelId}) authentication failed.`,
      };
    }
    return { blocked: false, state: mRec.healthState, blockedUntilMs: mRec.blockedUntilMs, retryAfterSec: null };
  }

  // Fallback to provider-level persisted state ONLY when model-level record has not been created yet
  // (e.g. existing builtin-gemini DAILY_QUOTA_EXHAUSTED from prior restarts)
  const provRec = state.providers[providerId];
  if (provRec && provRec.modelId && provRec.modelId !== modelId) {
    return { blocked: false, state: 'AVAILABLE', blockedUntilMs: null, retryAfterSec: null };
  }
  const pCheck = isProviderBlockedByQuota(providerId);
  const mappedState: ModelHealthState =
    pCheck.state === 'DAILY_QUOTA_EXHAUSTED'
      ? 'QUOTA_EXHAUSTED'
      : pCheck.state === 'RATE_LIMITED_TEMP'
      ? 'RATE_LIMITED'
      : pCheck.state === 'AUTH_FAILED'
      ? 'AUTH_FAILED'
      : pCheck.state === 'UNAVAILABLE'
      ? 'UPSTREAM_UNAVAILABLE'
      : 'AVAILABLE';
  return {
    blocked: pCheck.blocked,
    reason: pCheck.reason,
    state: mappedState,
    blockedUntilMs: pCheck.blockedUntilMs,
    retryAfterSec: pCheck.blockedUntilMs ? Math.max(1, Math.ceil((pCheck.blockedUntilMs - Date.now()) / 1000)) : null,
  };
}

export function recordAiProviderSuccess(params: {
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  httpStatus?: number | null;
}): void {
  const now = new Date().toISOString();
  const rec = getOrCreateProviderHealth(params.providerId, params);
  const wasBlocked = rec.quotaState !== 'AVAILABLE';
  rec.quotaState = 'AVAILABLE';
  rec.blockedUntilMs = null;
  rec.lastHttpStatus = params.httpStatus ?? 200;
  rec.lastErrorCategory = null;
  rec.lastErrorMessage = null;
  rec.lastSuccessAt = now;
  rec.consecutiveFailures = 0;
  rec.dailyQuotaObservedAt = null;
  rec.updatedAt = now;

  // Update independent model health record
  const mRec = getOrCreateModelHealth(params.providerId, params.modelId, params);
  mRec.healthState = 'CONNECTED';
  mRec.blockedUntilMs = null;
  mRec.retryAfterSec = null;
  mRec.lastHttpStatus = params.httpStatus ?? 200;
  mRec.lastErrorCategory = null;
  mRec.lastErrorMessage = null;
  mRec.lastSuccessAt = now;
  mRec.consecutiveFailures = 0;
  mRec.updatedAt = now;

  // Automatically mark OPEN errors for this provider+model as RECOVERED ONLY after a real successful response
  let recoveredAny = false;
  for (const err of state.errors) {
    if (err.providerId === params.providerId && (!err.modelName || err.modelName === params.modelId) && err.status === 'OPEN') {
      err.status = 'RECOVERED';
      err.recoveredAt = now;
      recoveredAny = true;
    }
  }

  scheduleSave(true);
  if (wasBlocked || recoveredAny) {
    eventHook?.({ type: 'ai:quota-updated', payload: getQuotaStatusSnapshot() });
    eventHook?.({ type: 'ai:error-monitor', payload: { event: 'recovered', providerId: params.providerId }, adminOnly: true });
  }
}

export function recordAiProviderError(params: {
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  endpointUrl: string;
  httpStatus?: number | null;
  legacyCategory?: string;
  retryAfterMs?: number | null;
  rawMessage: string;
  requestId?: string | null;
  affectedModule: string;
}): AiErrorMonitorEntry {
  const now = new Date().toISOString();
  const safeMsg = sanitizeAiSecretText(params.rawMessage).slice(0, 600);
  const maskedEndpoint = maskEndpointUrl(params.endpointUrl);
  const category = mapToMonitorErrorCategory({
    httpStatus: params.httpStatus,
    legacyCategory: params.legacyCategory,
    message: safeMsg,
  });
  const parsedRetryMs =
    typeof params.retryAfterMs === 'number' && params.retryAfterMs > 0
      ? params.retryAfterMs
      : parseRetryAfterDurationMs(safeMsg);

  // Update independent per-model health record (isolated per providerId::modelId!)
  const mRec = getOrCreateModelHealth(params.providerId, params.modelId, params);
  mRec.lastHttpStatus = params.httpStatus ?? null;
  mRec.lastErrorCategory = category;
  mRec.lastErrorMessage = safeMsg;
  mRec.lastFailureAt = now;
  mRec.consecutiveFailures += 1;
  mRec.healthState = mapCategoryToModelHealthState(category);
  mRec.updatedAt = now;
  if (category === 'EMPTY_RESPONSE') {
    mRec.emptyResponseCount += 1;
  }
  if (category === 'DAILY_QUOTA_EXHAUSTED' || category === 'BILLING_QUOTA_ERROR') {
    mRec.last429At = now;
    mRec.rateLimitCount += 1;
    const quotaCooldownMs = parsedRetryMs ?? DEFAULT_DAILY_QUOTA_COOLDOWN_MS;
    mRec.blockedUntilMs = Date.now() + quotaCooldownMs;
    mRec.retryAfterSec = Math.ceil(quotaCooldownMs / 1000);
  } else if (category === 'RATE_LIMIT_EXCEEDED') {
    mRec.last429At = now;
    mRec.rateLimitCount += 1;
    const waitMs = parsedRetryMs ?? 60_000;
    mRec.blockedUntilMs = Date.now() + waitMs;
    mRec.retryAfterSec = Math.ceil(waitMs / 1000);
  } else if (category === 'INVALID_API_KEY' || category === 'AUTHENTICATION_FAILED' || category === 'PERMISSION_DENIED') {
    mRec.blockedUntilMs = null;
    mRec.retryAfterSec = null;
  } else {
    mRec.blockedUntilMs = null;
    mRec.retryAfterSec = null;
  }

  // Update persistent provider-level health summary (for quota/auth compatibility)
  const rec = getOrCreateProviderHealth(params.providerId, params);
  rec.lastHttpStatus = params.httpStatus ?? null;
  rec.lastErrorCategory = category;
  rec.lastErrorMessage = safeMsg;
  rec.lastFailureAt = now;
  rec.consecutiveFailures += 1;
  rec.updatedAt = now;

  if (category === 'DAILY_QUOTA_EXHAUSTED' || category === 'BILLING_QUOTA_ERROR') {
    rec.quotaState = 'DAILY_QUOTA_EXHAUSTED';
    const quotaCooldownMs = parsedRetryMs ?? DEFAULT_DAILY_QUOTA_COOLDOWN_MS;
    rec.blockedUntilMs = Date.now() + quotaCooldownMs;
    rec.last429At = now;
    rec.dailyQuotaObservedAt = rec.dailyQuotaObservedAt || now;
  } else if (category === 'RATE_LIMIT_EXCEEDED') {
    rec.quotaState = 'RATE_LIMITED_TEMP';
    rec.blockedUntilMs = Date.now() + (parsedRetryMs ?? 60_000);
    rec.last429At = now;
  } else if (category === 'INVALID_API_KEY' || category === 'AUTHENTICATION_FAILED' || category === 'PERMISSION_DENIED') {
    rec.quotaState = 'AUTH_FAILED';
    rec.blockedUntilMs = null;
  } else if (category !== 'EMPTY_RESPONSE' && rec.consecutiveFailures >= 3) {
    rec.quotaState = 'UNAVAILABLE';
  }

  // Group recurring identical errors instead of flooding Admin Panel with duplicates
  const normalizedKey = safeMsg.toLowerCase().replace(/\d+/g, '#').slice(0, 120);
  const fingerprint = `${params.providerId}|${params.modelId}|${category}|${params.httpStatus ?? 'NA'}|${normalizedKey}`;
  const existing = state.errors.find((e) => e.fingerprint === fingerprint && e.status === 'OPEN');

  let entry: AiErrorMonitorEntry;
  let eventType: 'created' | 'grouped';
  if (existing) {
    existing.frequency += 1;
    existing.lastOccurrenceAt = now;
    existing.exactProviderMessage = safeMsg;
    existing.affectedModule = params.affectedModule;
    if (params.requestId) existing.requestId = params.requestId;
    existing.history.unshift({
      at: now,
      module: params.affectedModule,
      httpStatus: params.httpStatus ?? null,
      requestId: params.requestId ?? null,
    });
    if (existing.history.length > 30) existing.history.length = 30;
    entry = existing;
    eventType = 'grouped';
  } else {
    entry = {
      id: `AIE-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      fingerprint,
      providerId: params.providerId,
      providerName: params.providerName,
      modelName: params.modelId,
      endpointMasked: maskedEndpoint,
      httpStatus: params.httpStatus ?? null,
      exactProviderMessage: safeMsg,
      errorCategory: category,
      requestId: params.requestId ?? null,
      affectedModule: params.affectedModule,
      frequency: 1,
      firstOccurrenceAt: now,
      lastOccurrenceAt: now,
      status: 'OPEN',
      history: [
        {
          at: now,
          module: params.affectedModule,
          httpStatus: params.httpStatus ?? null,
          requestId: params.requestId ?? null,
        },
      ],
    };
    state.errors.unshift(entry);
    if (state.errors.length > 300) state.errors.length = 300;
    eventType = 'created';
  }

  scheduleSave(true);
  eventHook?.({
    type: 'ai:error-monitor',
    payload: { event: eventType, entry },
    adminOnly: true,
  });
  eventHook?.({
    type: 'ai:quota-updated',
    payload: getQuotaStatusSnapshot(),
  });
  return entry;
}

export function clearLocalProviderQuotaPause(providerId: string): PersistedProviderHealth | null {
  const rec = state.providers[providerId];
  if (state.modelHealth) {
    for (const [k, mRec] of Object.entries(state.modelHealth)) {
      if (mRec.providerId === providerId) {
        state.modelHealth[k] = {
          ...mRec,
          healthState: 'AVAILABLE',
          blockedUntilMs: null,
          retryAfterSec: null,
          consecutiveFailures: 0,
          updatedAt: new Date().toISOString(),
        };
      }
    }
  }
  if (!rec) return null;
  rec.quotaState = 'AVAILABLE';
  rec.blockedUntilMs = null;
  rec.consecutiveFailures = 0;
  rec.updatedAt = new Date().toISOString();
  scheduleSave(true);
  eventHook?.({ type: 'ai:quota-updated', payload: getQuotaStatusSnapshot() });
  return { ...rec };
}

export function listAiErrorMonitorEntries(filter?: {
  status?: string;
  category?: string;
  providerId?: string;
  q?: string;
}): AiErrorMonitorEntry[] {
  const status = (filter?.status || 'ALL').toUpperCase();
  const category = (filter?.category || 'ALL').toUpperCase();
  const providerId = (filter?.providerId || '').trim();
  const q = (filter?.q || '').trim().toLowerCase();

  return state.errors.filter((e) => {
    if (status !== 'ALL' && e.status !== status) return false;
    if (category !== 'ALL' && e.errorCategory !== category) return false;
    if (providerId && e.providerId !== providerId) return false;
    if (!q) return true;
    return `${e.id} ${e.providerName} ${e.modelName} ${e.errorCategory} ${e.exactProviderMessage} ${e.affectedModule} ${e.httpStatus ?? ''}`
      .toLowerCase()
      .includes(q);
  });
}

export function getAiErrorMonitorCounts() {
  return {
    total: state.errors.length,
    open: state.errors.filter((e) => e.status === 'OPEN').length,
    recovered: state.errors.filter((e) => e.status === 'RECOVERED').length,
    resolved: state.errors.filter((e) => e.status === 'RESOLVED').length,
    quotaExhausted: state.errors.filter(
      (e) => e.status === 'OPEN' && e.errorCategory === 'DAILY_QUOTA_EXHAUSTED'
    ).length,
  };
}

export function setAiErrorMonitorStatus(
  id: string,
  status: 'RESOLVED' | 'OPEN',
  actor: string
): AiErrorMonitorEntry | null {
  const entry = state.errors.find((e) => e.id === id);
  if (!entry) return null;
  entry.status = status;
  if (status === 'RESOLVED') {
    entry.resolvedAt = new Date().toISOString();
    entry.resolvedBy = actor;
  } else {
    entry.resolvedAt = null;
    entry.resolvedBy = null;
  }
  scheduleSave(true);
  eventHook?.({
    type: 'ai:error-monitor',
    payload: { event: 'updated', entry },
    adminOnly: true,
  });
  return { ...entry };
}

export function getProviderHealthList(): PersistedProviderHealth[] {
  return Object.values(state.providers).map((p) => ({ ...p }));
}

export function getProviderHealthById(providerId: string): PersistedProviderHealth | null {
  const rec = state.providers[providerId];
  return rec ? { ...rec } : null;
}

export function getModelHealthList(): ProviderModelHealthEntry[] {
  const now = Date.now();
  return Object.values(state.modelHealth || {}).map((m) => ({
    ...m,
    retryAfterSec:
      m.blockedUntilMs && m.blockedUntilMs > now
        ? Math.max(1, Math.ceil((m.blockedUntilMs - now) / 1000))
        : null,
  }));
}

export function getQuotaStatusSnapshot(primaryId = 'builtin-gemini') {
  const primary = state.providers[primaryId] || null;
  return {
    controls: getAiReliabilityControls(),
    primaryQuotaState: primary?.quotaState || 'AVAILABLE',
    isDailyQuotaExhausted: primary?.quotaState === 'DAILY_QUOTA_EXHAUSTED',
    isTemporarilyRateLimited:
      primary?.quotaState === 'RATE_LIMITED_TEMP' &&
      Boolean(primary.blockedUntilMs && Date.now() < primary.blockedUntilMs),
    lastSuccessAt: primary?.lastSuccessAt || null,
    last429At: primary?.last429At || null,
    lastFailureAt: primary?.lastFailureAt || null,
    lastErrorMessage: primary?.lastErrorMessage || null,
    providers: getProviderHealthList(),
    modelHealth: getModelHealthList(),
  };
}

// ---------------------------------------------------------------------------
// In-flight request deduplication + short unchanged-snapshot response cache
// ---------------------------------------------------------------------------
const inFlightRequests = new Map<string, Promise<unknown>>();
const responseCache = new Map<string, { value: unknown; expiresAt: number }>();

export async function runDeduplicatedAiRequest<T>(
  key: string,
  executor: () => Promise<T>,
  options?: { cacheTtlMs?: number; skipCache?: boolean }
): Promise<{ result: T; deduplicated: boolean; cached: boolean }> {
  if (!options?.skipCache && (options?.cacheTtlMs ?? 0) > 0) {
    const cached = responseCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return { result: cached.value as T, deduplicated: false, cached: true };
    }
  }

  const existing = inFlightRequests.get(key);
  if (existing) {
    const result = (await existing) as T;
    return { result, deduplicated: true, cached: false };
  }

  const promise = executor();
  inFlightRequests.set(key, promise);
  try {
    const result = await promise;
    if (!options?.skipCache && (options?.cacheTtlMs ?? 0) > 0) {
      responseCache.set(key, {
        value: result,
        expiresAt: Date.now() + (options!.cacheTtlMs as number),
      });
      if (responseCache.size > 80) {
        const firstKey = responseCache.keys().next().value;
        if (firstKey) responseCache.delete(firstKey);
      }
    }
    return { result, deduplicated: false, cached: false };
  } finally {
    inFlightRequests.delete(key);
  }
}

export function clearAiAnalysisCache(): void {
  responseCache.clear();
}

export interface LastActualAiExecution {
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  usedFallback: boolean;
  fallbackFromModel: string | null;
  executedAt: string;
}

let lastActualExecution: LastActualAiExecution | null = null;

export function recordLastActualAiExecution(exec: LastActualAiExecution): void {
  lastActualExecution = { ...exec };
}

export function getLastActualAiExecution(): LastActualAiExecution | null {
  return lastActualExecution ? { ...lastActualExecution } : null;
}

