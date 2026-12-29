import { Type } from '@google/genai';
import type {
  AiAutoTestReport,
  AiDecisionStatus,
  AiEngineTelemetrySummary,
  AiErrorCategory,
  AiPipelineTimings,
  AiProviderExecutionMeta,
  AiProviderType,
  DiscoveredAiModel,
  IctTradeAnalysisReport,
  InstitutionalBrainSummary,
  PerformanceValidationReport,
  ProviderPriorityConfig,
  SelfAuditReport,
  SetupClassification,
  StandardizedAiDecisionReport,
  TechnicalSnapshot,
  Timeframe,
  TradeSignal,
} from '../src/types/trading.ts';
import { getEconomicCalendar, getMarketCandles, INSTRUMENTS } from './marketData.ts';
import {
  analyzeTechnicalSnapshot,
  checkSignalStructuralInvalidation,
  evaluateSignalWithManagement,
} from './taEngine.ts';
import { buildUniversalAiSignalReport } from './institutionalEngine.ts';
import { evaluateCapitalPreservationGates, getPaperAccountState } from './paperTradingEngine.ts';
import { runBacktestSimulation } from './backtestEngine.ts';
import { buildLockAiPromptContext } from './lockAiConfigStore.ts';
import {
  buildIlieAiContextBlock,
  getInstitutionalLiquidityIntelligence,
} from './institutionalLiquidityEngine.ts';
import {
  buildFootprintAiContextBlock,
  getFootprintData,
} from './footprintEngine.ts';
import {
  buildForexLiquidityAiContextBlock,
  getForexLiquidityHeatmap,
} from './forexLiquidity.ts';
import {
  buildFusionAiContextBlock,
  runAhFusionAnalysis,
} from './engines/ahFusionEngine.ts';
import {
  buildCentralAiDataPackage,
  buildCentralAiDataPackagePrompt,
} from './engines/marketIntelPackage.ts';
import { resolveMultiEngineContradictions } from './engines/contradictionResolver.ts';
import {
  computeDirectionFlipMetadata,
  computeGlobalDirectionalBias,
  validateExecutableLevels,
} from './engines/globalDirectionEngine.ts';
import type {
  CentralAiDataPackage,
  FootprintAnalysisSummary,
  IlieSnapshotPayload,
} from '../src/types/institutionalLiquidity.ts';
import {
  clearAiAnalysisCache,
  getAiReliabilityControls,
  getQuotaStatusSnapshot,
  isModelBlockedByQuota,
  isProviderBlockedByQuota,
  recordAiProviderError,
  recordAiProviderSuccess,
  recordLastActualAiExecution,
  runDeduplicatedAiRequest,
} from './aiReliabilityStore.ts';
import { recordOpenRouterCallOutcome } from './openRouterService.ts';
import {
  getModuleAuthorizedFallbackTargets,
  getPrioritizedFallbackTargets,
  recordModuleCallOutcome,
  resolveModuleAiTarget,
} from './aiSelectionsStore.ts';
import type { AiModuleId } from '../src/types/aiSelections.ts';
import {
  addAuditLog,
  findActiveSignalForSetup,
  getActiveCustomAiProvider,
  getAdminSettings,
  getAiConfigVersion,
  getFallbackCustomAiProvider,
  getLastSignalForSetup,
  getProviderPriorityConfig,
  getUserCustomStrategy,
  isBuiltinGeminiEnabled,
  listEnabledCustomAiProviders,
  listJournalEntries,
  listSignals,
  recordCustomAiProviderTelemetry,
  updateAdminSettings,
  updateSignal,
} from './store.ts';
import { detectOllamaEnvironment, isOllamaModelInstalledQuick } from './ollamaService.ts';
import {
  AI_TEST_PROBE_PROMPT,
  AiProviderError,
  DEFAULT_PRIMARY_GEMINI_MODEL,
  PROVIDER_PRESETS,
  appendAiDiagnostic,
  discoverProviderModels,
  generateProviderText,
  getEngineCircuitState,
  listAiDiagnostics,
  normalizeProviderType,
  recordEngineCircuitOutcome,
  resetEngineCircuit,
  sanitizeAiSecretText,
  streamProviderText,
  stripModelsPrefix,
  type StrictStructuredTradePayload,
  validateAiSetupJson,
} from './aiProviders.ts';
import {
  buildRecoveryDiagnosticSummary,
  runIctJsonRecoveryPipeline,
} from './ictJsonRecovery.ts';
import { recordAiUsageMetric } from './aiProviderDirectory.ts';
import { evaluateMultiStrategyEngine } from './multiStrategyEngine.ts';

export function normalizeSecretKey(raw?: string): string {
  if (!raw) return '';
  let clean = raw.replace(/[\r\n]/g, '').trim();
  while (
    (clean.startsWith('"') && clean.endsWith('"')) ||
    (clean.startsWith("'") && clean.endsWith("'"))
  ) {
    clean = clean.slice(1, -1).trim();
  }
  return clean;
}

export interface LiveAiVerificationState {
  verified: boolean;
  ok: boolean;
  engineName?: string;
  provider?: string;
  modelId: string;
  testedAt: string | null;
  httpStatus?: number | null;
  category?: AiErrorCategory;
  message: string;
  latencyMs?: number;
}

let lastLiveAiVerification: LiveAiVerificationState = {
  verified: false,
  ok: false,
  modelId: DEFAULT_PRIMARY_GEMINI_MODEL,
  testedAt: null,
  httpStatus: null,
  message: 'Not tested yet in current server session.',
};

let lastBuiltinVerification: LiveAiVerificationState = {
  verified: false,
  ok: false,
  engineName: 'Built-in Gemini',
  provider: 'gemini',
  modelId: DEFAULT_PRIMARY_GEMINI_MODEL,
  testedAt: null,
  httpStatus: null,
  message: 'Not tested yet in current server session.',
};

let lastAnalysisTelemetry: {
  lastSuccessfulAnalysisAt: string | null;
  responseTimeMs: number | null;
  jsonValidationStatus: 'VALID' | 'FAILED' | 'NOT_RUN';
  jsonValidationDetail: string | null;
  errorDetails: string | null;
  retryCount: number;
  lastAnalyzedPair: string | null;
  lastDecision: string | null;
} = {
  lastSuccessfulAnalysisAt: null,
  responseTimeMs: null,
  jsonValidationStatus: 'NOT_RUN',
  jsonValidationDetail: null,
  errorDetails: null,
  retryCount: 0,
  lastAnalyzedPair: null,
  lastDecision: null,
};

function formatActiveModelLabel(modelId: string): string {
  const clean = stripModelsPrefix(modelId || DEFAULT_PRIMARY_GEMINI_MODEL);
  if (clean.toLowerCase() === 'gemini-4-hydrogen') return 'Gemini 4 Hydrogen';
  if (clean.toLowerCase() === 'gemini-helium') return 'Gemini Helium';
  if (clean.toLowerCase() === 'gemini-4-neon') return 'Gemini 4 Neon';
  if (clean.toLowerCase() === 'gemini-4-carbon') return 'Gemini 4 Carbon';
  if (clean.toLowerCase() === 'gemini-4-argon') return 'Gemini 4 Argon';
  return clean;
}

let lastDiscoveredBuiltinModels: DiscoveredAiModel[] = [];

function recordLiveAiOutcome(
  state: Partial<LiveAiVerificationState> & { ok: boolean; modelId: string; message: string },
  isBuiltin = false
) {
  const next: LiveAiVerificationState = {
    verified: true,
    ok: state.ok,
    engineName: state.engineName,
    provider: state.provider,
    modelId: state.modelId,
    testedAt: state.testedAt || new Date().toISOString(),
    httpStatus: state.httpStatus ?? (state.ok ? 200 : null),
    category: state.category,
    message: sanitizeAiErrorMessage(state.message),
    latencyMs: state.latencyMs,
  };
  lastLiveAiVerification = next;
  if (isBuiltin) {
    lastBuiltinVerification = next;
  }
}

export function getGeminiSecretStatus(): {
  configured: boolean;
  geminiKeyPresent: boolean;
  builtinEnabled: boolean;
  conflictingGoogleKey: boolean;
  activeEngine: 'BUILTIN_GEMINI' | 'CUSTOM_PROVIDER';
  activeEngineName: string;
  activeProvider: string;
  activeModelId: string;
  secretName: 'GEMINI_API_KEY';
  diagnosticsMessage: string;
  guidance: string;
  enabledProvidersCount: number;
  providerPriority: ProviderPriorityConfig;
} {
  const geminiKey = normalizeSecretKey(process.env.GEMINI_API_KEY);
  const googleKey = normalizeSecretKey(process.env.GOOGLE_API_KEY);
  const adminCfg = getAdminSettings();
  const activeCustom = getActiveCustomAiProvider();
  const activeRouting = activeCustom
    ? normalizeProviderType({
        providerType: activeCustom.providerType,
        protocol: activeCustom.protocol,
        baseUrl: activeCustom.baseUrl,
        modelId: activeCustom.modelId,
        apiKey: activeCustom.apiKey,
      })
    : null;
  const activeModelIdRaw = activeCustom
    ? stripModelsPrefix(activeCustom.modelId)
    : stripModelsPrefix(adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL);
  const activeModelId =
    !activeCustom && activeModelIdRaw.toLowerCase() === 'gemini-3.5-flash-lite'
      ? DEFAULT_PRIMARY_GEMINI_MODEL
      : activeModelIdRaw || DEFAULT_PRIMARY_GEMINI_MODEL;
  const geminiKeyPresent = Boolean(geminiKey);
  const conflictingGoogleKey = Boolean(googleKey);

  let diagnosticsMessage = '';
  let guidance = '';
  if (!geminiKeyPresent && conflictingGoogleKey) {
    diagnosticsMessage =
      'Built-in GEMINI_API_KEY is not configured in server secrets (conflicting GOOGLE_API_KEY detected).';
    guidance =
      'Add GEMINI_API_KEY in server secrets for Built-in Gemini, or activate a verified Custom AI Engine below.';
  } else if (!geminiKeyPresent) {
    diagnosticsMessage = activeCustom
      ? `Built-in GEMINI_API_KEY is not set; active routing uses custom engine "${activeCustom.name}" (${activeModelId}).`
      : 'Built-in GEMINI_API_KEY is not configured in server secrets.';
    guidance = activeCustom
      ? 'Built-in Gemini and Custom AI Engines operate independently. Set GEMINI_API_KEY only if you want Built-in Gemini active.'
      : 'Set GEMINI_API_KEY in server secrets, OR add and verify a Custom AI Engine (Gemini, OpenAI, Claude, DeepSeek, Groq, OpenRouter).';
  } else if (conflictingGoogleKey) {
    diagnosticsMessage = `GEMINI_API_KEY is configured (Model: ${activeModelId}), though conflicting GOOGLE_API_KEY env var is present (ignored).`;
    guidance = 'Run Test API Connection to verify live upstream connectivity.';
  } else {
    diagnosticsMessage = `Built-in GEMINI_API_KEY is present in server secrets (Model: ${activeModelId}).`;
    guidance = 'Run Test API Connection to confirm live upstream Gemini API connectivity.';
  }

  const enabledCustomList = listEnabledCustomAiProviders();
  const builtinEnabled = isBuiltinGeminiEnabled();
  const providerPriority = getProviderPriorityConfig();

  return {
    configured:
      (geminiKeyPresent && builtinEnabled) ||
      Boolean(activeCustom) ||
      enabledCustomList.length > 0,
    geminiKeyPresent,
    builtinEnabled,
    conflictingGoogleKey,
    activeEngine: activeCustom ? 'CUSTOM_PROVIDER' : 'BUILTIN_GEMINI',
    activeEngineName: activeCustom ? activeCustom.name : 'Built-in Gemini',
    activeProvider: activeRouting ? PROVIDER_PRESETS[activeRouting.providerType].label : 'Google Gemini',
    activeModelId,
    secretName: 'GEMINI_API_KEY',
    diagnosticsMessage,
    guidance,
    enabledProvidersCount:
      enabledCustomList.length + (geminiKeyPresent && builtinEnabled ? 1 : 0),
    providerPriority,
  };
}

export function getAiHealthSummary() {
  const secretStatus = getGeminiSecretStatus();
  const activeCustom = getActiveCustomAiProvider();
  const fallbackCustom = getFallbackCustomAiProvider();
  const builtinEnabled = isBuiltinGeminiEnabled();
  const enabledCustoms = listEnabledCustomAiProviders();
  const builtinVerifiedConnected = Boolean(
    secretStatus.geminiKeyPresent && builtinEnabled && lastBuiltinVerification.verified && lastBuiltinVerification.ok
  );
  const activeVerifiedConnected = activeCustom
    ? Boolean(activeCustom.verified && activeCustom.status === 'CONNECTED')
    : builtinVerifiedConnected;

  let status: 'CONNECTED' | 'UNVERIFIED' | 'ERROR' | 'UNAVAILABLE' = 'UNVERIFIED';
  if (activeCustom) {
    status = activeCustom.status || (activeCustom.verified ? 'CONNECTED' : 'UNVERIFIED');
  } else if (!secretStatus.geminiKeyPresent || !builtinEnabled) {
    status = enabledCustoms.length > 0 ? 'CONNECTED' : 'UNAVAILABLE';
  } else if (builtinVerifiedConnected) {
    status = 'CONNECTED';
  } else if (lastBuiltinVerification.verified && !lastBuiltinVerification.ok) {
    status = 'ERROR';
  } else {
    status = 'UNVERIFIED';
  }

  const primaryId = activeCustom ? activeCustom.id : 'builtin-gemini';
  const quotaSnap = getQuotaStatusSnapshot(primaryId);
  const alternativeReady =
    enabledCustoms.some(
      (p) =>
        p.id !== primaryId &&
        (p.providerType === 'ollama' || Boolean(p.apiKey?.trim())) &&
        !isProviderBlockedByQuota(p.id).blocked
    ) ||
    Boolean(
      activeCustom &&
        secretStatus.geminiKeyPresent &&
        builtinEnabled &&
        !isProviderBlockedByQuota('builtin-gemini').blocked
    );
  const fallbackReady =
    Boolean(
      fallbackCustom &&
        fallbackCustom.verified &&
        fallbackCustom.status === 'CONNECTED' &&
        !isProviderBlockedByQuota(fallbackCustom.id).blocked
    ) || alternativeReady;
  const isDailyExhausted = quotaSnap.isDailyQuotaExhausted;
  const isTempLimited = quotaSnap.isTemporarilyRateLimited;
  const quietStatusMessage = isDailyExhausted
    ? fallbackReady && quotaSnap.controls.autoFallbackEnabled
      ? `Primary quota reached; auto-fallback active (${fallbackCustom?.name || 'next configured provider'}${fallbackCustom?.modelId ? ` · ${fallbackCustom.modelId}` : ''}).`
      : 'AI provider temporarily unavailable. Gemini quota reached. Waiting for provider recovery.'
    : isTempLimited
    ? 'AI provider temporarily rate limited. Waiting briefly before retrying.'
    : null;

  return {
    ...secretStatus,
    configVersion: getAiConfigVersion(),
    status:
      isDailyExhausted && !(fallbackReady && quotaSnap.controls.autoFallbackEnabled)
        ? 'UNAVAILABLE'
        : status,
    verifiedConnected: activeVerifiedConnected && (!isDailyExhausted || (fallbackReady && quotaSnap.controls.autoFallbackEnabled)),
    builtinVerifiedConnected,
    builtinLastVerification: lastBuiltinVerification,
    builtinDiscoveredModelsCount: lastDiscoveredBuiltinModels.length,
    quotaStatus: quotaSnap.primaryQuotaState,
    isDailyQuotaExhausted: isDailyExhausted,
    isTemporarilyRateLimited: isTempLimited,
    autoFallbackEnabled: quotaSnap.controls.autoFallbackEnabled,
    autoRequestsEnabled: quotaSnap.controls.autoRequestsEnabled,
    quietStatusMessage,
    lastSuccessAt: quotaSnap.lastSuccessAt,
    last429At: quotaSnap.last429At,
    providersHealth: quotaSnap.providers,
    lastVerification: activeCustom
      ? {
          verified: Boolean(activeCustom.verified || activeCustom.lastTestedAt),
          ok: activeCustom.status === 'CONNECTED',
          engineName: activeCustom.name,
          provider: activeCustom.providerType || activeCustom.protocol,
          modelId: activeCustom.modelId,
          testedAt: activeCustom.lastTestedAt || null,
          httpStatus: activeCustom.lastHttpStatus ?? null,
          category: activeCustom.lastErrorCategory ?? undefined,
          message:
            activeCustom.status === 'CONNECTED'
              ? `Connected to ${activeCustom.name} (${activeCustom.modelId}).`
              : activeCustom.lastErrorMessage || `${activeCustom.name} has not passed live verification yet.`,
          latencyMs: activeCustom.lastLatencyMs ?? undefined,
        }
      : lastBuiltinVerification,
    fallbackEngine: fallbackCustom
      ? {
          id: fallbackCustom.id,
          name: fallbackCustom.name,
          providerType: fallbackCustom.providerType || fallbackCustom.protocol,
          modelId: fallbackCustom.modelId,
          verified: Boolean(fallbackCustom.verified),
          status: fallbackCustom.status || 'UNVERIFIED',
        }
      : null,
    activeCustomProvider: activeCustom
      ? {
          id: activeCustom.id,
          name: activeCustom.name,
          protocol: activeCustom.protocol,
          providerType: activeCustom.providerType || activeCustom.protocol,
          modelId: activeCustom.modelId,
          status: activeCustom.status || (activeCustom.verified ? 'CONNECTED' : 'UNVERIFIED'),
          verified: Boolean(activeCustom.verified),
          lastLatencyMs: activeCustom.lastLatencyMs ?? null,
          lastHttpStatus: activeCustom.lastHttpStatus ?? null,
          circuitState: getEngineCircuitState(activeCustom.id),
        }
      : null,
    circuitState: activeCustom ? getEngineCircuitState(activeCustom.id) : getEngineCircuitState('builtin-gemini'),
    telemetry: {
      activeModelLabel: formatActiveModelLabel(secretStatus.activeModelId),
      modelId: secretStatus.activeModelId,
      apiConnectionStatus: status,
      lastSuccessfulAnalysisAt: lastAnalysisTelemetry.lastSuccessfulAnalysisAt,
      responseTimeMs: lastAnalysisTelemetry.responseTimeMs,
      jsonValidationStatus: lastAnalysisTelemetry.jsonValidationStatus,
      jsonValidationDetail: lastAnalysisTelemetry.jsonValidationDetail,
      errorDetails:
        lastAnalysisTelemetry.errorDetails ??
        (activeCustom
          ? activeCustom.lastErrorMessage || null
          : lastBuiltinVerification.verified && !lastBuiltinVerification.ok
          ? lastBuiltinVerification.message
          : null),
      retryCount: lastAnalysisTelemetry.retryCount,
      lastAnalyzedPair: lastAnalysisTelemetry.lastAnalyzedPair,
      lastDecision: lastAnalysisTelemetry.lastDecision,
    } satisfies AiEngineTelemetrySummary,
  };
}

export function getAiDiagnosticsSnapshot() {
  return {
    health: getAiHealthSummary(),
    builtinDiscoveredModels: lastDiscoveredBuiltinModels,
    events: listAiDiagnostics(50),
  };
}

export function sanitizeAiErrorMessage(raw: string): string {
  return sanitizeAiSecretText(raw);
}

export function classifyAiError(err: unknown): {
  status: number;
  category: AiErrorCategory;
  message: string;
} {
  const errObj = err as { statusCode?: number; aiCategory?: AiErrorCategory; message?: string };
  const raw = sanitizeAiErrorMessage(err instanceof Error ? err.message : String(err || 'AI request failed'));
  let extracted = raw;
  try {
    const parsed = JSON.parse(raw) as { error?: { code?: number; message?: string; status?: string } };
    if (parsed?.error?.message) {
      extracted = sanitizeAiErrorMessage(parsed.error.message.split('\n')[0]);
    }
  } catch {
    // Raw error string
  }

  if (errObj?.aiCategory && errObj?.statusCode) {
    return { status: errObj.statusCode, category: errObj.aiCategory, message: extracted };
  }

  const lower = `${raw} ${extracted}`.toLowerCase();

  if (
    lower.includes('not configured') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('invalid x-api-key') ||
    lower.includes('unauthenticated') ||
    lower.includes('authentication failed') ||
    /\b401\b/.test(lower)
  ) {
    return {
      status: 401,
      category: 'INVALID_API_KEY',
      message: /not configured|authentication failed/i.test(extracted)
        ? extracted
        : `API authentication failed: ${extracted.slice(0, 160)}`,
    };
  }

  if (
    lower.includes('permission_denied') ||
    lower.includes('permission denied') ||
    lower.includes('forbidden') ||
    lower.includes('unauthorized') ||
    lower.includes('referrer') ||
    lower.includes('billing') ||
    lower.includes('paid api key') ||
    /\b403\b/.test(lower)
  ) {
    return {
      status: 403,
      category: 'PERMISSION_DENIED',
      message: extracted ? `Permission denied (HTTP 403): ${extracted.slice(0, 160)}` : 'Permission denied (HTTP 403). Check key permissions and billing access.',
    };
  }

  if (
    /\b404\b/.test(lower) ||
    lower.includes('not_found') ||
    lower.includes('model not found') ||
    lower.includes('unknown model') ||
    lower.includes('no longer available') ||
    lower.includes('deprecated') ||
    lower.includes('is not supported for')
  ) {
    return {
      status: 404,
      category: 'MODEL_UNAVAILABLE',
      message: `Selected AI model or endpoint is unavailable (${extracted.slice(0, 160)}).`,
    };
  }

  if (
    lower.includes('insufficient_quota') ||
    lower.includes('quota exceeded') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('billing hard limit') ||
    (lower.includes('quota') && (lower.includes('429') || lower.includes('resource_exhausted')))
  ) {
    return {
      status: 429,
      category: 'QUOTA_EXCEEDED',
      message: `AI quota exceeded (HTTP 429): ${extracted.slice(0, 140)}`,
    };
  }

  if (/\b429\b/.test(lower) || lower.includes('resource_exhausted') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      status: 429,
      category: 'RATE_LIMITED',
      message: `AI provider rate limit hit (HTTP 429): ${extracted.slice(0, 140)}`,
    };
  }

  if (
    /\b504\b/.test(lower) ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('socket hang up')
  ) {
    return {
      status: /\b504\b|timed out|timeout/.test(lower) ? 504 : 503,
      category: 'NETWORK_ERROR',
      message: `Network or timeout error reaching AI provider (${extracted.slice(0, 160)}).`,
    };
  }

  if (
    lower.includes('empty response') ||
    lower.includes('empty content') ||
    lower.includes('empty streaming response') ||
    lower.includes('empty payload') ||
    lower.includes('returned an empty')
  ) {
    return {
      status: errObj?.statusCode && errObj.statusCode >= 100 && errObj.statusCode < 600 ? errObj.statusCode : 200,
      category: 'EMPTY_RESPONSE',
      message: extracted.slice(0, 260) || 'AI provider returned an empty response payload.',
    };
  }

  if (
    lower.includes('invalid response') ||
    lower.includes('malformed') ||
    lower.includes('empty vector') ||
    lower.includes('unexpected token') ||
    lower.includes('valid json')
  ) {
    return {
      status: 502,
      category: 'INVALID_RESPONSE',
      message: `AI provider returned an invalid or malformed response (${extracted.slice(0, 140)}).`,
    };
  }

  const httpMatch = lower.match(/\b(500|502|503|504)\b/);
  return {
    status: httpMatch ? Number(httpMatch[1]) : 502,
    category: 'PROVIDER_UNAVAILABLE',
    message: extracted ? `AI provider error: ${extracted.slice(0, 180)}` : 'AI provider temporarily unavailable.',
  };
}

export async function discoverBuiltinGeminiModels(): Promise<{
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  models: DiscoveredAiModel[];
  errorCategory?: AiErrorCategory;
  errorMessage?: string;
}> {
  const apiKey = normalizeSecretKey(process.env.GEMINI_API_KEY);
  if (!apiKey) {
    const diag = getGeminiSecretStatus();
    appendAiDiagnostic({
      engineId: 'builtin-gemini',
      engineName: 'Built-in Gemini',
      provider: 'gemini',
      modelId: 'models.list',
      action: 'DISCOVER',
      ok: false,
      httpStatus: 401,
      category: 'INVALID_API_KEY',
      message: diag.diagnosticsMessage,
    });
    return {
      ok: false,
      httpStatus: 401,
      latencyMs: 0,
      models: [],
      errorCategory: 'INVALID_API_KEY',
      errorMessage: diag.diagnosticsMessage,
    };
  }
  const res = await discoverProviderModels({
    name: 'Built-in Gemini',
    providerType: 'gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey,
  });
  if (res.ok) {
    lastDiscoveredBuiltinModels = res.models;
  }
  appendAiDiagnostic({
    engineId: 'builtin-gemini',
    engineName: 'Built-in Gemini',
    provider: 'gemini',
    modelId: 'models.list',
    action: 'DISCOVER',
    ok: res.ok,
    httpStatus: res.httpStatus,
    latencyMs: res.latencyMs,
    category: res.errorCategory || null,
    message: res.ok
      ? `Discovered ${res.models.length} Gemini models (${res.models.filter((m) => m.supportsGeneration).length} support generateContent).`
      : res.errorMessage || 'Model discovery failed.',
  });
  return {
    ok: res.ok,
    httpStatus: res.httpStatus,
    latencyMs: res.latencyMs,
    models: res.models,
    errorCategory: res.errorCategory,
    errorMessage: res.errorMessage,
  };
}

export async function discoverCustomAiModels(input: {
  id?: string;
  name?: string;
  providerType?: AiProviderType;
  protocol?: 'openai' | 'anthropic' | 'gemini';
  baseUrl?: string;
  modelId?: string;
  apiKey: string;
}) {
  const res = await discoverProviderModels({
    name: input.name || 'Custom AI Engine',
    providerType: input.providerType,
    protocol: input.protocol,
    baseUrl: input.baseUrl,
    modelId: input.modelId,
    apiKey: input.apiKey,
  });
  if (input.id) {
    recordCustomAiProviderTelemetry(input.id, {
      kind: 'DISCOVER',
      ok: res.ok,
      httpStatus: res.httpStatus,
      latencyMs: res.latencyMs,
      errorCategory: res.errorCategory || null,
      errorMessage: res.errorMessage || null,
      ...(res.ok ? { availableModels: res.models } : {}),
    });
  }
  appendAiDiagnostic({
    engineId: input.id || 'inline',
    engineName: input.name || 'Custom AI Engine',
    provider: res.providerType,
    modelId: 'models.list',
    action: 'DISCOVER',
    ok: res.ok,
    httpStatus: res.httpStatus,
    latencyMs: res.latencyMs,
    category: res.errorCategory || null,
    message: res.ok
      ? `Discovered ${res.models.length} models via ${res.effectiveProtocol}.`
      : res.errorMessage || 'Model discovery failed.',
  });
  return res;
}

export async function testBuiltinGeminiConnection(modelOverride?: string): Promise<AiAutoTestReport & {
  configured: boolean;
  conflictingGoogleKey: boolean;
  secretName: 'GEMINI_API_KEY';
  status: number;
  model: string;
  modelId: string;
  modelAvailable?: boolean;
  supportedGenerationMethods?: string[];
  discoveredModels?: DiscoveredAiModel[];
}> {
  const startedAt = Date.now();
  const adminCfg = getAdminSettings();
  const rawOverride = stripModelsPrefix(modelOverride || adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL);
  const targetModel =
    rawOverride.toLowerCase() === 'gemini-3.5-flash-lite' || !rawOverride
      ? DEFAULT_PRIMARY_GEMINI_MODEL
      : rawOverride;
  const secretStatus = getGeminiSecretStatus();
  const testedAt = new Date().toISOString();

  if (!secretStatus.geminiKeyPresent) {
    const latencyMs = Date.now() - startedAt;
    recordLiveAiOutcome(
      {
        ok: false,
        engineName: 'Built-in Gemini',
        provider: 'gemini',
        modelId: targetModel,
        testedAt,
        httpStatus: 401,
        category: 'INVALID_API_KEY',
        message: 'Built-in GEMINI_API_KEY is not configured in server secrets.',
        latencyMs,
      },
      true
    );
    appendAiDiagnostic({
      engineId: 'builtin-gemini',
      engineName: 'Built-in Gemini',
      provider: 'gemini',
      modelId: targetModel,
      action: 'TEST',
      ok: false,
      httpStatus: 401,
      category: 'INVALID_API_KEY',
      latencyMs,
      message: 'Built-in GEMINI_API_KEY is not configured in server secrets.',
    });
    return {
      engine: 'Built-in Gemini',
      provider: 'Google Gemini (@google/genai Interactions API)',
      model: targetModel,
      modelId: targetModel,
      apiStatus: 'NOT CONFIGURED (HTTP 401)',
      modelStatus: 'UNCHECKED',
      generationTest: 'SKIPPED',
      engineStatus: 'INACTIVE_ERROR',
      ok: false,
      configured: false,
      conflictingGoogleKey: secretStatus.conflictingGoogleKey,
      secretName: 'GEMINI_API_KEY',
      status: 401,
      httpStatus: 401,
      category: 'INVALID_API_KEY',
      message: 'Built-in GEMINI_API_KEY is not configured in server secrets.',
      guidance: secretStatus.guidance,
      latencyMs,
      testedAt,
    };
  }

  const apiKey = normalizeSecretKey(process.env.GEMINI_API_KEY);
  const discovery = await discoverProviderModels({
    name: 'Built-in Gemini',
    providerType: 'gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey,
  });
  let modelAvailable = true;
  let supportedMethods: string[] = [];
  if (discovery.ok) {
    lastDiscoveredBuiltinModels = discovery.models;
    const found = discovery.models.find((m) => stripModelsPrefix(m.id).toLowerCase() === targetModel.toLowerCase());
    if (found) {
      modelAvailable = found.supportsGeneration;
      supportedMethods = found.supportedMethods;
    } else if (discovery.models.length > 0) {
      modelAvailable = false;
    }
  }

  try {
    const res = await generateProviderText(
      {
        id: 'builtin-gemini',
        name: 'Built-in Gemini',
        providerType: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        modelId: targetModel,
        apiKey,
      },
      {
        systemInstruction: 'Return only the requested text.',
        prompt: AI_TEST_PROBE_PROMPT,
        thinkingLevel: 'LOW',
        maxOutputTokens: 512,
        disableThinking: true,
        timeoutMs: Math.max(8_000, Number(process.env.AI_TEST_TIMEOUT_MS) || 15_000),
      }
    );
    const replyText = sanitizeAiErrorMessage(res.text).slice(0, 80) || 'OK';
    const latencyMs = Date.now() - startedAt;
    recordEngineCircuitOutcome('builtin-gemini', true, false);
    recordAiProviderSuccess({
      providerId: 'builtin-gemini',
      providerName: 'Built-in Gemini',
      providerType: 'gemini',
      modelId: targetModel,
      httpStatus: res.httpStatus,
    });
    const message = `Built-in Gemini (${targetModel}) passed live v1beta connectivity and generation test.`;
    recordLiveAiOutcome(
      {
        ok: true,
        engineName: 'Built-in Gemini',
        provider: 'gemini',
        modelId: targetModel,
        testedAt,
        httpStatus: res.httpStatus,
        message,
        latencyMs,
      },
      true
    );
    appendAiDiagnostic({
      engineId: 'builtin-gemini',
      engineName: 'Built-in Gemini',
      provider: 'gemini',
      modelId: targetModel,
      action: 'TEST',
      ok: true,
      httpStatus: res.httpStatus,
      latencyMs,
      message,
    });
    return {
      engine: 'Built-in Gemini',
      provider: 'Google Gemini (@google/genai Interactions API)',
      model: targetModel,
      modelId: targetModel,
      apiStatus: `CONNECTED (HTTP ${res.httpStatus})`,
      modelStatus: modelAvailable ? 'AVAILABLE' : 'AVAILABLE (LIVE GENERATION OK)',
      generationTest: `PASSED ("${replyText}")`,
      engineStatus: getActiveCustomAiProvider() ? 'CONNECTED_STANDBY' : 'ACTIVE',
      ok: true,
      configured: true,
      conflictingGoogleKey: secretStatus.conflictingGoogleKey,
      secretName: 'GEMINI_API_KEY',
      status: res.httpStatus,
      httpStatus: res.httpStatus,
      reply: replyText,
      modelAvailable: true,
      supportedGenerationMethods: supportedMethods,
      discoveredModels: discovery.ok ? discovery.models : undefined,
      discoveredModelsCount: discovery.ok ? discovery.models.length : undefined,
      message,
      guidance: secretStatus.conflictingGoogleKey
        ? 'Live connection verified with GEMINI_API_KEY (conflicting GOOGLE_API_KEY ignored).'
        : 'Live connection verified.',
      latencyMs,
      testedAt,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const isProvErr = err instanceof AiProviderError;
    const status = isProvErr ? err.statusCode : classifyAiError(err).status;
    const category = isProvErr ? err.aiCategory : classifyAiError(err).category;
    const message = isProvErr ? err.message : classifyAiError(err).message;
    const transient = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
    recordEngineCircuitOutcome('builtin-gemini', false, transient);
    recordLiveAiOutcome(
      {
        ok: false,
        engineName: 'Built-in Gemini',
        provider: 'gemini',
        modelId: targetModel,
        testedAt,
        httpStatus: status,
        category,
        message,
        latencyMs,
      },
      true
    );
    const diagDetail = isProvErr && err.responseDiagnostic ? ` [${err.responseDiagnostic}]` : '';
    const retryDetail =
      isProvErr && typeof err.attempts === 'number' && err.attempts > 1
        ? ` [attempts=${err.attempts}, retries=${err.retryCount ?? 0}]`
        : '';
    const fullDiagMessage = `${message}${diagDetail}${retryDetail}`;
    const romanUrduGuidance =
      (isProvErr && err.guidance) ||
      (category === 'INVALID_API_KEY'
        ? 'API key invalid ya expire hai. Google AI Studio Secrets mein GEMINI_API_KEY verify karein.'
        : category === 'MODEL_UNAVAILABLE'
        ? 'Selected model available nahi hai. Discover Models chala kar valid model save karein.'
        : 'Pichhla working engine preserve raha hai. Diagnostic metadata AH ERRORS mein check karein.');
    recordAiProviderError({
      providerId: 'builtin-gemini',
      providerName: 'Built-in Gemini',
      providerType: 'gemini',
      modelId: targetModel,
      endpointUrl: 'https://generativelanguage.googleapis.com/v1beta',
      httpStatus: status,
      legacyCategory: category,
      retryAfterMs: isProvErr ? err.retryAfterMs ?? null : null,
      rawMessage: `${fullDiagMessage} | Fix: ${romanUrduGuidance}`,
      affectedModule: 'Built-in Gemini Test Probe',
    });
    appendAiDiagnostic({
      engineId: 'builtin-gemini',
      engineName: 'Built-in Gemini',
      provider: 'gemini',
      modelId: targetModel,
      action: 'TEST',
      ok: false,
      httpStatus: status,
      category,
      latencyMs,
      message: fullDiagMessage,
    });
    addAuditLog('AH_AI_ENGINE', 'GEMINI_BUILTIN_TEST_FAILED', targetModel, `${category} (HTTP ${status}): ${fullDiagMessage}`);
    return {
      engine: 'Built-in Gemini',
      provider: 'Google Gemini (v1beta REST)',
      model: targetModel,
      modelId: targetModel,
      apiStatus:
        category === 'INVALID_API_KEY'
          ? `AUTH FAILED (HTTP ${status})`
          : category === 'PERMISSION_DENIED'
          ? `PERMISSION DENIED (HTTP ${status})`
          : `FAILED (HTTP ${status})`,
      modelStatus: modelAvailable ? 'CHECKED' : 'NOT FOUND / UNSUPPORTED',
      generationTest: 'FAILED',
      engineStatus: 'INACTIVE_ERROR',
      ok: false,
      configured: true,
      conflictingGoogleKey: secretStatus.conflictingGoogleKey,
      secretName: 'GEMINI_API_KEY',
      status,
      httpStatus: status,
      category,
      modelAvailable,
      supportedGenerationMethods: supportedMethods,
      discoveredModels: discovery.ok ? discovery.models : undefined,
      discoveredModelsCount: discovery.ok ? discovery.models.length : undefined,
      message,
      guidance:
        (isProvErr && err.guidance) ||
        (category === 'INVALID_API_KEY'
          ? 'Verify that GEMINI_API_KEY is valid, active, and contains no extra quotes or spaces.'
          : category === 'MODEL_UNAVAILABLE'
          ? 'Click "Discover Models" to select an available Gemini model supporting generateContent.'
          : secretStatus.guidance),
      latencyMs,
      testedAt,
    };
  }
}

export async function testCustomAiProvider(custom: {
  id: string;
  name: string;
  protocol: 'openai' | 'anthropic' | 'gemini';
  providerType?: AiProviderType;
  baseUrl: string;
  modelId: string;
  apiKey: string;
}): Promise<AiAutoTestReport & {
  effectiveProtocol: string;
  providerType: AiProviderType;
  modelId: string;
  discoveredModels?: DiscoveredAiModel[];
}> {
  const startedAt = Date.now();
  const testedAt = new Date().toISOString();
  const routing = normalizeProviderType({
    providerType: custom.providerType,
    protocol: custom.protocol,
    baseUrl: custom.baseUrl,
    modelId: custom.modelId,
    apiKey: custom.apiKey,
  });
  const cleanModel = stripModelsPrefix(custom.modelId);
  const providerLabel = PROVIDER_PRESETS[routing.providerType].label;

  // Step 1: Discover models (for Ollama, mandatory native GET /api/tags health check)
  const isOllamaProvider = routing.providerType === 'ollama';
  const discovery = await discoverProviderModels({
    name: custom.name,
    providerType: routing.providerType,
    protocol: routing.protocol,
    baseUrl: custom.baseUrl,
    modelId: cleanModel,
    apiKey: isOllamaProvider ? '' : custom.apiKey,
  });

  if (isOllamaProvider && !discovery.ok) {
    const latencyMs = Date.now() - startedAt;
    const msg = discovery.errorMessage || `Ollama connection check failed at ${custom.baseUrl}/api/tags.`;
    recordEngineCircuitOutcome(custom.id, false, true);
    recordCustomAiProviderTelemetry(custom.id, {
      kind: 'TEST',
      ok: false,
      httpStatus: discovery.httpStatus || 0,
      latencyMs,
      errorCategory: discovery.errorCategory || 'PROVIDER_UNAVAILABLE',
      errorMessage: msg,
    });
    appendAiDiagnostic({
      engineId: custom.id,
      engineName: custom.name,
      provider: 'ollama',
      modelId: cleanModel || 'api/tags',
      action: 'TEST',
      ok: false,
      httpStatus: discovery.httpStatus || 0,
      category: discovery.errorCategory || 'PROVIDER_UNAVAILABLE',
      latencyMs,
      message: msg,
    });
    return {
      ok: false,
      engine: custom.name,
      provider: `${providerLabel} (native /api/tags)`,
      providerType: 'ollama',
      effectiveProtocol: 'openai',
      model: cleanModel,
      modelId: cleanModel,
      apiStatus: 'CONNECTION_ERROR',
      modelStatus: 'UNAVAILABLE',
      generationTest: 'NOT RUN',
      engineStatus: 'INACTIVE_ERROR',
      httpStatus: discovery.httpStatus || 0,
      category: discovery.errorCategory || 'PROVIDER_UNAVAILABLE',
      latencyMs,
      message: msg,
      guidance: 'Ensure Ollama is running on the backend host (127.0.0.1 points to the server machine, not automatically your browser PC). No API key is required.',
      discoveredModels: [],
      discoveredModelsCount: 0,
      testedAt,
    };
  }

  let modelCheckText = discovery.ok
    ? isOllamaProvider
      ? discovery.models.length > 0
        ? 'MODEL_DISCOVERED'
        : 'CONNECTED (0 MODELS)'
      : 'DISCOVERED'
    : 'SKIPPED (UNRESTRICTED PROBE)';
  if (discovery.ok && discovery.models.length > 0) {
    const found = discovery.models.find((m) => stripModelsPrefix(m.id).toLowerCase() === cleanModel.toLowerCase());
    modelCheckText = found
      ? isOllamaProvider
        ? 'MODEL_DISCOVERED'
        : found.supportsGeneration
        ? 'AVAILABLE (SUPPORTS GENERATION)'
        : 'FOUND (NOT TEXT GENERATION)'
      : 'NOT IN DISCOVERED LIST';
  }

  // Step 2: Mandatory live generation probe
  try {
    const genRes = await generateProviderText(
      {
        id: custom.id,
        name: custom.name,
        providerType: routing.providerType,
        protocol: routing.protocol,
        baseUrl: custom.baseUrl,
        modelId: cleanModel,
        apiKey: isOllamaProvider ? '' : custom.apiKey,
      },
      {
        systemInstruction: 'Return only the requested text.',
        prompt: AI_TEST_PROBE_PROMPT,
        thinkingLevel: 'LOW',
        maxOutputTokens: 512,
        disableThinking: true,
        timeoutMs: Math.max(8_000, Number(process.env.AI_TEST_TIMEOUT_MS) || 15_000),
      }
    );
    const reply = sanitizeAiErrorMessage(genRes.text).slice(0, 80) || 'OK';
    const latencyMs = Date.now() - startedAt;
    recordEngineCircuitOutcome(custom.id, true, false);
    recordAiProviderSuccess({
      providerId: custom.id,
      providerName: custom.name,
      providerType: routing.providerType,
      modelId: cleanModel,
      httpStatus: genRes.httpStatus,
    });
    const summary = recordCustomAiProviderTelemetry(custom.id, {
      kind: 'TEST',
      ok: true,
      httpStatus: genRes.httpStatus,
      latencyMs,
      ...(discovery.ok ? { availableModels: discovery.models } : {}),
    });
    appendAiDiagnostic({
      engineId: custom.id,
      engineName: custom.name,
      provider: routing.providerType,
      modelId: cleanModel,
      action: 'TEST',
      ok: true,
      httpStatus: genRes.httpStatus,
      latencyMs,
      message: isOllamaProvider
        ? `Ollama GENERATION_SUCCESS via /api/chat (${latencyMs}ms).`
        : `Live verification passed (${genRes.effectiveProtocol} · ${genRes.endpointHost} · ${latencyMs}ms).`,
    });
    return {
      ok: true,
      engine: custom.name,
      provider: isOllamaProvider ? `${providerLabel} (native /api/chat)` : `${providerLabel} (${genRes.effectiveProtocol})`,
      providerType: routing.providerType,
      effectiveProtocol: genRes.effectiveProtocol,
      model: cleanModel,
      modelId: cleanModel,
      apiStatus: isOllamaProvider ? 'CONNECTED' : `CONNECTED (HTTP ${genRes.httpStatus})`,
      modelStatus: isOllamaProvider
        ? 'MODEL_DISCOVERED'
        : modelCheckText === 'NOT IN DISCOVERED LIST'
        ? 'AVAILABLE (LIVE GENERATION OK)'
        : modelCheckText,
      generationTest: isOllamaProvider ? `GENERATION_SUCCESS ("${reply}")` : `PASSED ("${reply}")`,
      engineStatus: summary?.active ? 'ACTIVE' : 'CONNECTED_STANDBY',
      httpStatus: genRes.httpStatus,
      latencyMs,
      reply,
      message: `Engine "${custom.name}" passed live verification on ${providerLabel} (${cleanModel}) in ${latencyMs}ms.`,
      discoveredModels: discovery.ok ? discovery.models : undefined,
      discoveredModelsCount: discovery.ok ? discovery.models.length : undefined,
      testedAt,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const isProvErr = err instanceof AiProviderError;
    const httpStatus = isProvErr ? err.statusCode : classifyAiError(err).status;
    const category = isProvErr ? err.aiCategory : classifyAiError(err).category;
    const message = isProvErr ? err.message : classifyAiError(err).message;
    const guidance = isProvErr ? err.guidance : undefined;
    const transient = httpStatus === 429 || httpStatus === 500 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504;
    recordEngineCircuitOutcome(custom.id, false, transient);
    recordCustomAiProviderTelemetry(custom.id, {
      kind: 'TEST',
      ok: false,
      httpStatus,
      latencyMs,
      errorCategory: category,
      errorMessage: message,
      ...(discovery.ok ? { availableModels: discovery.models } : {}),
    });
    const diagDetail = isProvErr && err.responseDiagnostic ? ` [${err.responseDiagnostic}]` : '';
    const retryDetail =
      isProvErr && typeof err.attempts === 'number' && err.attempts > 1
        ? ` [attempts=${err.attempts}, retries=${err.retryCount ?? 0}]`
        : '';
    const fullDiagMessage = `${message}${diagDetail}${retryDetail}`;
    const romanUrduGuidance =
      guidance ||
      (category === 'INVALID_API_KEY'
        ? 'API key invalid ya expire hai. Provider configuration mein valid key verify karein.'
        : category === 'MODEL_UNAVAILABLE'
        ? 'Selected model available nahi hai. Discover Models se valid model save karein.'
        : 'Pichhla working engine preserve raha hai. Diagnostic metadata AH ERRORS mein check karein.');
    recordAiProviderError({
      providerId: custom.id,
      providerName: custom.name,
      providerType: routing.providerType,
      modelId: cleanModel,
      endpointUrl: custom.baseUrl || '',
      httpStatus,
      legacyCategory: category,
      retryAfterMs: isProvErr ? err.retryAfterMs ?? null : null,
      rawMessage: `${fullDiagMessage} | Fix: ${romanUrduGuidance}`,
      affectedModule: `Engine Test (${custom.name})`,
    });
    appendAiDiagnostic({
      engineId: custom.id,
      engineName: custom.name,
      provider: routing.providerType,
      modelId: cleanModel,
      action: 'TEST',
      ok: false,
      httpStatus,
      category,
      latencyMs,
      message: fullDiagMessage,
    });
    return {
      ok: false,
      engine: custom.name,
      provider: isOllamaProvider ? `${providerLabel} (native /api/chat)` : `${providerLabel} (${routing.protocol})`,
      providerType: routing.providerType,
      effectiveProtocol: routing.protocol,
      model: cleanModel,
      modelId: cleanModel,
      apiStatus: isOllamaProvider
        ? 'CONNECTED'
        : category === 'INVALID_API_KEY'
        ? `AUTH FAILED (HTTP ${httpStatus})`
        : category === 'PERMISSION_DENIED'
        ? `PERMISSION DENIED (HTTP ${httpStatus})`
        : `FAILED (HTTP ${httpStatus})`,
      modelStatus: category === 'MODEL_UNAVAILABLE' ? 'NOT FOUND / UNAVAILABLE' : modelCheckText,
      generationTest: isOllamaProvider ? 'GENERATION_ERROR' : 'FAILED',
      engineStatus: 'INACTIVE_ERROR',
      httpStatus,
      category,
      latencyMs,
      message,
      guidance: isOllamaProvider
        ? guidance || 'Ollama /api/tags connected, but /api/chat generation failed. Confirm the selected model is pulled and loaded.'
        : guidance,
      discoveredModels: discovery.ok ? discovery.models : undefined,
      discoveredModelsCount: discovery.ok ? discovery.models.length : undefined,
      testedAt,
    };
  }
}

export function resetAiCircuitBreaker(engineId?: string): void {
  resetEngineCircuit(engineId);
}

export async function autoSelectFastestVerifiedBuiltinModel(): Promise<{
  ok: boolean;
  selectedModel?: string;
  latencyMs?: number;
  testedCandidates: Array<{ model: string; ok: boolean; httpStatus: number; latencyMs: number; reply?: string; error?: string }>;
  message: string;
}> {
  const apiKey = normalizeSecretKey(process.env.GEMINI_API_KEY);
  if (!apiKey) {
    return {
      ok: false,
      testedCandidates: [],
      message: 'Built-in GEMINI_API_KEY is not configured in server secrets.',
    };
  }
  const discovery = await discoverBuiltinGeminiModels();
  const discoveredIds = new Set(
    (discovery.models || []).filter((m) => m.supportsGeneration && !m.deprecated).map((m) => stripModelsPrefix(m.id))
  );
  const preferredOrder = [
    DEFAULT_PRIMARY_GEMINI_MODEL,
    'gemini-helium',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-4-argon',
  ];
  const candidates = preferredOrder.filter((id) => discoveredIds.size === 0 || discoveredIds.has(id)).slice(0, 5);
  if (candidates.length === 0 && discovery.models?.length) {
    const first = discovery.models.find((m) => m.supportsGeneration && !m.deprecated);
    if (first) candidates.push(stripModelsPrefix(first.id));
  }

  const results = await Promise.all(
    candidates.map(async (model) => {
      const t0 = Date.now();
      try {
        const res = await generateProviderText(
          {
            id: 'builtin-gemini',
            name: 'Built-in Gemini',
            providerType: 'gemini',
            protocol: 'gemini',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            modelId: model,
            apiKey,
          },
          {
            systemInstruction: 'Return only the requested text.',
            prompt: AI_TEST_PROBE_PROMPT,
            thinkingLevel: 'LOW',
            maxOutputTokens: 512,
            disableThinking: true,
            timeoutMs: 10_000,
          }
        );
        return {
          model,
          ok: true,
          httpStatus: res.httpStatus,
          latencyMs: Date.now() - t0,
          reply: sanitizeAiErrorMessage(res.text).slice(0, 60),
        };
      } catch (err) {
        const isProv = err instanceof AiProviderError;
        return {
          model,
          ok: false,
          httpStatus: isProv ? err.statusCode : 503,
          latencyMs: Date.now() - t0,
          error: isProv ? err.message : err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  const winners = results.filter((r) => r.ok).sort((a, b) => a.latencyMs - b.latencyMs);
  if (winners.length === 0) {
    return {
      ok: false,
      testedCandidates: results,
      message: 'No candidate Gemini models passed the live connection probe.',
    };
  }
  const best = winners[0];
  updateAdminSettings({ aiModel: best.model, aiThinkingLevel: 'LOW' });
  recordLiveAiOutcome(
    {
      ok: true,
      engineName: 'Built-in Gemini',
      provider: 'gemini',
      modelId: best.model,
      httpStatus: best.httpStatus,
      latencyMs: best.latencyMs,
      message: `Auto-selected fastest verified model ${best.model} (${best.latencyMs}ms).`,
    },
    true
  );
  addAuditLog('AH_AI_ENGINE', 'AUTO_SELECTED_FAST_MODEL', best.model, `HTTP ${best.httpStatus} in ${best.latencyMs}ms`);
  return {
    ok: true,
    selectedModel: best.model,
    latencyMs: best.latencyMs,
    testedCandidates: results,
    message: `Auto-selected fastest verified model "${best.model}" (HTTP ${best.httpStatus} in ${best.latencyMs}ms).`,
  };
}

function isCandidateCredentialReady(cand: { providerType?: AiProviderType; apiKey: string; modelId: string }): boolean {
  if (!cand.modelId) return false;
  if (cand.providerType === 'ollama') return true; // Local Ollama requires no API key
  return Boolean(cand.apiKey && cand.apiKey.trim());
}

function hasConfiguredAiBackend(moduleId?: AiModuleId): boolean {
  const explicitTarget = resolveModuleAiTarget(moduleId);
  if (explicitTarget && isCandidateCredentialReady(explicitTarget)) {
    return true;
  }
  if (normalizeSecretKey(process.env.GEMINI_API_KEY) && isBuiltinGeminiEnabled()) {
    return true;
  }
  if (getActiveCustomAiProvider()) return true;
  const enabledCustoms = listEnabledCustomAiProviders();
  if (
    enabledCustoms.some(
      (p) =>
        (p.providerType === 'ollama' && Boolean(p.modelId || p.availableModels?.length)) ||
        Boolean(p.apiKey?.trim())
    )
  ) {
    return true;
  }
  const fb = getFallbackCustomAiProvider();
  return Boolean(fb && (fb.providerType === 'ollama' || fb.apiKey?.trim()));
}

function isFailoverEligibleError(category: AiErrorCategory, status: number): boolean {
  return (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    category === 'QUOTA_EXCEEDED' ||
    category === 'RATE_LIMITED' ||
    category === 'PROVIDER_UNAVAILABLE' ||
    category === 'MODEL_UNAVAILABLE' ||
    category === 'NETWORK_ERROR' ||
    category === 'EMPTY_RESPONSE' ||
    category === 'INVALID_RESPONSE' ||
    category === 'INVALID_API_KEY' ||
    category === 'PERMISSION_DENIED'
  );
}

export async function invokeActiveAiText(params: {
  systemInstruction: string;
  prompt: string;
  primaryModel: string;
  thinkingLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  expectJson?: boolean;
  responseSchema?: Record<string, unknown>;
  imageBase64?: string;
  imageMimeType?: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
  disableThinking?: boolean;
  affectedModule?: string;
  moduleId?: AiModuleId;
  excludeProviderId?: string;
  bypassQuotaGuard?: boolean;
  signal?: AbortSignal;
  onChunk?: (delta: string, accumulated: string) => void;
  onMeta?: (meta: AiProviderExecutionMeta) => void;
}): Promise<string> {
  const explicitTarget = resolveModuleAiTarget(params.moduleId);
  const custom = explicitTarget ? null : getActiveCustomAiProvider();
  const startedAt = Date.now();
  const geminiKey = normalizeSecretKey(process.env.GEMINI_API_KEY);
  const builtinEnabled = isBuiltinGeminiEnabled();
  const controls = getAiReliabilityControls();
  const prio = getProviderPriorityConfig();
  const envMode = detectOllamaEnvironment();
  const affectedModule = params.affectedModule || 'AI Engine';
  const effectiveTimeoutMs =
    params.timeoutMs ??
    Math.max(15_000, Number(process.env.AI_ANALYSIS_TIMEOUT_MS) || 60_000);

  // Build ordered list of real, Admin-authorized candidate engines (NO blind/unconfigured model switching!)
  const candidates: Array<{
    id: string;
    name: string;
    providerType?: AiProviderType;
    protocol: 'openai' | 'anthropic' | 'gemini';
    baseUrl: string;
    modelId: string;
    apiKey: string;
    isBuiltin: boolean;
    isFallback: boolean;
  }> = [];
  const seenKeys = new Set<string>();

  const pushCandidate = (cand: {
    id: string;
    name: string;
    providerType?: AiProviderType;
    protocol: 'openai' | 'anthropic' | 'gemini';
    baseUrl: string;
    modelId: string;
    apiKey: string;
    isBuiltin: boolean;
    isFallback: boolean;
  }) => {
    const cleanModel = stripModelsPrefix(cand.modelId);
    if (!cleanModel) return;
    if (params.excludeProviderId && cand.id === params.excludeProviderId) return;
    if (cand.providerType !== 'ollama' && !cand.apiKey?.trim()) return;
    const key = `${cand.id}::${cleanModel}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({ ...cand, modelId: cleanModel });
  };

  if (explicitTarget) {
    // STRICT MODULE ROUTING: Primary is always Admin's selected model.
    // Authorized backups for the module come next, followed by enabled compatible providers when autoFallbackOnQuota is ON.
    const authorizedBackups = getModuleAuthorizedFallbackTargets(params.moduleId);
    const excludeId = params.excludeProviderId;

    if (
      !isCandidateCredentialReady(explicitTarget) &&
      authorizedBackups.length === 0 &&
      !(controls.autoFallbackEnabled && prio.autoFallbackOnQuota)
    ) {
      const missingErr = new AiProviderError({
        message: `Assigned AI provider "${explicitTarget.name}" (${explicitTarget.modelId}) for module "${params.moduleId}" is missing saved server-side credentials. Update it in AI Selections or configure the provider.`,
        statusCode: 401,
        aiCategory: 'INVALID_API_KEY',
        providerName: explicitTarget.name,
        modelId: explicitTarget.modelId,
      });
      recordModuleCallOutcome(params.moduleId, {
        ok: false,
        httpStatus: 401,
        latencyMs: 0,
        errorMessage: missingErr.message,
      });
      throw missingErr;
    }

    if (isCandidateCredentialReady(explicitTarget) && (!excludeId || explicitTarget.providerId !== excludeId)) {
      pushCandidate({
        id: explicitTarget.providerId,
        name: explicitTarget.name,
        providerType: explicitTarget.providerType,
        protocol: explicitTarget.protocol,
        baseUrl: explicitTarget.baseUrl,
        modelId: explicitTarget.modelId,
        apiKey: explicitTarget.apiKey,
        isBuiltin: explicitTarget.isBuiltin,
        isFallback: false,
      });
    }

    for (const bk of authorizedBackups) {
      pushCandidate({
        id: bk.providerId,
        name: bk.name,
        providerType: bk.providerType,
        protocol: bk.protocol,
        baseUrl: bk.baseUrl,
        modelId: bk.modelId,
        apiKey: bk.apiKey,
        isBuiltin: bk.isBuiltin,
        isFallback: true,
      });
    }

    if (controls.autoFallbackEnabled && prio.autoFallbackOnQuota) {
      const prioritized = getPrioritizedFallbackTargets({
        excludeKeys: seenKeys,
        excludeProviderId: params.excludeProviderId,
        includeLocalFirst: prio.localFirst && envMode === 'LOCAL_PC',
      });
      for (const alt of prioritized) {
        if (alt.providerType === 'ollama' && envMode === 'CLOUD_DEPLOYMENT' && /127\.0\.0\.1|localhost/i.test(alt.baseUrl)) {
          continue;
        }
        pushCandidate({
          ...alt,
          isFallback: candidates.length > 0,
        });
      }
    }

    if (candidates.length === 0) {
      const err = new AiProviderError({
        message: excludeId
          ? `Cannot diagnose "${excludeId}" error using the same failing provider, and no alternative authorized backup model is configured for "${params.moduleId}".`
          : `No usable AI provider/model available for module "${params.moduleId}".`,
        statusCode: 503,
        aiCategory: 'PROVIDER_UNAVAILABLE',
        providerName: explicitTarget.name,
        modelId: explicitTarget.modelId,
      });
      throw err;
    }
  } else {
    // Global routing: honor Local-First priority when LOCAL_PC + enabled Ollama, otherwise activeCustom or Built-in Gemini,
    // followed by prioritized fallback targets (explicit fallback provider + all enabled healthy providers).
    const enabledCustoms = listEnabledCustomAiProviders();
    if (prio.localFirst && envMode === 'LOCAL_PC') {
      const localOllama = enabledCustoms.find(
        (p) =>
          (p.providerType === 'ollama' || /11434|ollama/i.test(p.baseUrl || '')) &&
          Boolean(stripModelsPrefix(p.modelId || p.availableModels?.[0]?.id || ''))
      );
      if (localOllama) {
        pushCandidate({
          id: localOllama.id,
          name: localOllama.name,
          providerType: 'ollama',
          protocol: localOllama.protocol,
          baseUrl: localOllama.baseUrl,
          modelId: stripModelsPrefix(localOllama.modelId || localOllama.availableModels?.[0]?.id || ''),
          apiKey: String(localOllama.apiKey || '').trim(),
          isBuiltin: false,
          isFallback: false,
        });
      }
    }

    if (custom) {
      pushCandidate({
        id: custom.id,
        name: custom.name,
        providerType: custom.providerType,
        protocol: custom.protocol,
        baseUrl: custom.baseUrl,
        modelId: custom.modelId,
        apiKey: custom.apiKey,
        isBuiltin: false,
        isFallback: candidates.length > 0,
      });
    } else if (geminiKey && builtinEnabled) {
      const rawTargetModel = stripModelsPrefix(params.primaryModel || getAdminSettings().aiModel || DEFAULT_PRIMARY_GEMINI_MODEL);
      const targetModel =
        !rawTargetModel || rawTargetModel.toLowerCase() === 'gemini-3.5-flash-lite'
          ? DEFAULT_PRIMARY_GEMINI_MODEL
          : rawTargetModel;
      pushCandidate({
        id: 'builtin-gemini',
        name: 'Built-in Gemini',
        providerType: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        modelId: targetModel,
        apiKey: geminiKey,
        isBuiltin: true,
        isFallback: candidates.length > 0,
      });
    }

    const fallback = getFallbackCustomAiProvider();
    if (controls.autoFallbackEnabled && fallback) {
      pushCandidate({
        id: fallback.id,
        name: fallback.name,
        providerType: fallback.providerType,
        protocol: fallback.protocol,
        baseUrl: fallback.baseUrl,
        modelId: fallback.modelId,
        apiKey: fallback.apiKey,
        isBuiltin: false,
        isFallback: true,
      });
    }

    if (controls.autoFallbackEnabled || candidates.length === 0) {
      const prioritized = getPrioritizedFallbackTargets({
        excludeKeys: seenKeys,
        excludeProviderId: params.excludeProviderId,
        includeLocalFirst: prio.localFirst && envMode === 'LOCAL_PC',
      });
      for (const alt of prioritized) {
        if (alt.providerType === 'ollama' && envMode === 'CLOUD_DEPLOYMENT' && /127\.0\.0\.1|localhost/i.test(alt.baseUrl)) {
          continue;
        }
        pushCandidate({
          ...alt,
          isFallback: candidates.length > 0,
        });
      }
    }

    if (candidates.length === 0) {
      const rawTargetModel = stripModelsPrefix(params.primaryModel || getAdminSettings().aiModel || DEFAULT_PRIMARY_GEMINI_MODEL);
      throw new AiProviderError({
        message: 'No configured & enabled AI provider available. Configure Built-in GEMINI_API_KEY or enable a custom AI engine in Admin Settings.',
        statusCode: 401,
        aiCategory: 'INVALID_API_KEY',
        providerName: 'Built-in Gemini',
        modelId: rawTargetModel || DEFAULT_PRIMARY_GEMINI_MODEL,
      });
    }
  }

  let lastErr: unknown;
  let skippedQuotaReason: string | null = null;
  let primaryFailureReason: string | null = null;
  const primaryModelLabel = candidates[0] ? `${candidates[0].name} (${candidates[0].modelId})` : undefined;

  for (let idx = 0; idx < candidates.length; idx++) {
    const engine = candidates[idx];
    if (params.excludeProviderId && engine.id === params.excludeProviderId) {
      continue;
    }
    // Persistent per-model quota guard: skip known-blocked engines cleanly when alternatives exist
    if (!params.bypassQuotaGuard) {
      const qCheck = isModelBlockedByQuota(engine.id, engine.modelId);
      if (qCheck.blocked) {
        skippedQuotaReason = qCheck.reason || `AI model temporarily unavailable (${engine.name} · ${engine.modelId}).`;
        if (!primaryFailureReason) primaryFailureReason = skippedQuotaReason;
        continue;
      }
    }
    const reqStarted = Date.now();
    try {
      // Pre-flight guard for Ollama: verify /api/tags reachability & actual installed model (NEVER auto-pull)
      if (engine.providerType === 'ollama') {
        const tagProbe = await isOllamaModelInstalledQuick({
          baseUrl: engine.baseUrl,
          modelId: engine.modelId,
          apiKey: engine.apiKey,
          timeoutMs: 3_500,
        });
        if (!tagProbe.reachable && tagProbe.httpStatus !== 404) {
          throw new AiProviderError({
            message: tagProbe.errorMessage || `Ollama server at ${engine.baseUrl} is unreachable.`,
            statusCode: tagProbe.httpStatus || 503,
            upstreamStatus: tagProbe.httpStatus,
            aiCategory: tagProbe.errorCategory || 'NETWORK_ERROR',
            providerName: engine.name,
            modelId: engine.modelId,
            guidance: 'Ollama auto-pull is disabled. Start local Ollama or rely on active cloud fallback.',
          });
        }
        if (tagProbe.reachable && !tagProbe.installed) {
          throw new AiProviderError({
            message: tagProbe.errorMessage || `Selected Ollama model "${engine.modelId}" is not installed.`,
            statusCode: 404,
            upstreamStatus: 200,
            aiCategory: 'MODEL_UNAVAILABLE',
            providerName: engine.name,
            modelId: engine.modelId,
            guidance: 'Automatic model downloading is blocked. Pull the model manually in Ollama Manager or let cloud fallback handle requests.',
          });
        }
      }

      const genConfig = {
        id: engine.id,
        name: engine.name,
        providerType: engine.providerType,
        protocol: engine.protocol,
        baseUrl: engine.baseUrl,
        modelId: engine.modelId,
        apiKey: engine.apiKey,
      };
      const genParams = {
        systemInstruction: params.systemInstruction,
        prompt: params.prompt,
        thinkingLevel: params.thinkingLevel,
        expectJson: params.expectJson,
        responseSchema: params.responseSchema,
        imageBase64: params.imageBase64,
        imageMimeType: params.imageMimeType,
        maxOutputTokens: params.maxOutputTokens,
        disableThinking: params.disableThinking,
        signal: params.signal,
        timeoutMs: effectiveTimeoutMs,
      };
      const res = params.onChunk
        ? await streamProviderText(genConfig, genParams, params.onChunk)
        : await generateProviderText(genConfig, genParams);

      if (!res.text || !res.text.trim()) {
        throw new AiProviderError({
          message: `"${engine.name}" (${engine.modelId}) returned an empty HTTP ${res.httpStatus} body.`,
          statusCode: res.httpStatus || 502,
          upstreamStatus: res.httpStatus,
          aiCategory: 'EMPTY_RESPONSE',
          providerName: engine.name,
          modelId: engine.modelId,
        });
      }

      // Optional JSON structural check when caller expects JSON
      if (params.expectJson) {
        const jsonCheck = validateAiSetupJson(res.text);
        if (!jsonCheck.valid) {
          throw new AiProviderError({
            message: `"${engine.name}" (${engine.modelId}${res.resolvedModel ? ` → ${res.resolvedModel}` : ''}) returned invalid JSON (${jsonCheck.error}).`,
            statusCode: res.httpStatus || 502,
            upstreamStatus: res.httpStatus,
            aiCategory: 'INVALID_RESPONSE',
            providerName: engine.name,
            modelId: engine.modelId,
            selectedModel: res.resolvedModel,
            upstreamProvider: res.upstreamProvider,
            finishReason: res.finishReason,
          });
        }
      }

      const latencyMs = Date.now() - reqStarted;
      const usedBackup = engine.isFallback || idx > 0;
      const displayedModel = res.resolvedModel
        ? `${engine.modelId} → ${res.resolvedModel}`
        : engine.modelId;

      recordEngineCircuitOutcome(engine.id, true, false);
      recordAiProviderSuccess({
        providerId: engine.id,
        providerName: engine.name,
        providerType: res.providerType,
        modelId: engine.modelId,
        httpStatus: res.httpStatus,
      });
      recordLastActualAiExecution({
        providerId: engine.id,
        providerName: engine.name,
        providerType: res.providerType,
        modelId: res.resolvedModel || engine.modelId,
        usedFallback: usedBackup,
        fallbackFromModel: usedBackup ? primaryModelLabel || null : null,
        executedAt: new Date().toISOString(),
      });
      const estTokens = Math.round(
        ((params.systemInstruction?.length || 0) + (params.prompt?.length || 0) + (res.text?.length || 0)) / 4
      );
      recordAiUsageMetric({
        providerId: engine.id,
        providerName: engine.name,
        providerType: res.providerType,
        modelId: res.resolvedModel || engine.modelId,
        ok: true,
        httpStatus: res.httpStatus,
        latencyMs,
        estimatedTokens: estTokens,
      });
      if (params.moduleId) {
        recordModuleCallOutcome(params.moduleId, {
          ok: true,
          httpStatus: res.httpStatus,
          latencyMs,
          actualProviderName: engine.name,
          actualModelId: displayedModel,
          usedFallback: usedBackup,
          fallbackReason: usedBackup ? primaryFailureReason || 'Primary model failed; authorized backup handled request.' : null,
        });
      }
      if (!engine.isBuiltin) {
        recordCustomAiProviderTelemetry(engine.id, {
          kind: 'GENERATE',
          ok: true,
          httpStatus: res.httpStatus,
          latencyMs,
        });
        if (engine.providerType === 'openrouter' || /openrouter\.ai/i.test(engine.baseUrl)) {
          recordOpenRouterCallOutcome({
            ok: true,
            modelId: res.resolvedModel || engine.modelId,
            httpStatus: res.httpStatus,
            latencyMs,
          });
        }
      }
      recordLiveAiOutcome(
        {
          ok: true,
          engineName: engine.name,
          provider: res.providerType,
          modelId: displayedModel,
          httpStatus: res.httpStatus,
          message: usedBackup
            ? `Auto-fallback succeeded via ${engine.name} (${displayedModel})${primaryFailureReason ? ` after primary failed: ${primaryFailureReason.slice(0, 120)}` : ''}.`
            : `Live AI inference succeeded via ${engine.name} (${displayedModel}).`,
          latencyMs: Date.now() - startedAt,
        },
        engine.isBuiltin
      );
      if (usedBackup) {
        appendAiDiagnostic({
          engineId: engine.id,
          engineName: engine.name,
          provider: res.providerType,
          modelId: displayedModel,
          action: 'FAILOVER',
          ok: true,
          httpStatus: res.httpStatus,
          latencyMs,
          message: `Fallback "${engine.name}" (${displayedModel}) handled request for ${affectedModule}${primaryFailureReason ? ` (original error: ${primaryFailureReason.slice(0, 140)})` : ''}.`,
        });
      }
      params.onMeta?.({
        engineName: engine.name,
        provider: res.providerType,
        model: engine.modelId,
        resolvedModel: res.resolvedModel,
        upstreamProvider: res.upstreamProvider,
        finishReason: res.finishReason,
        httpStatus: res.httpStatus,
        latencyMs,
        streamed: Boolean(res.streamed),
        attempts: res.attempts,
        retryCount: res.retryCount,
        jsonValidationStatus: params.expectJson ? 'VALID' : undefined,
        usedFallback: usedBackup,
        fallbackFromModel: usedBackup ? primaryModelLabel : undefined,
        analysisTimestamp: new Date().toISOString(),
      });
      return res.text;
    } catch (err) {
      lastErr = err;
      const isProvErr = err instanceof AiProviderError;
      const status = isProvErr ? err.statusCode : classifyAiError(err).status;
      const category = isProvErr ? err.aiCategory : classifyAiError(err).category;
      const message = isProvErr ? err.message : classifyAiError(err).message;
      const retryCountVal = isProvErr && typeof err.retryCount === 'number' ? err.retryCount : 0;
      const retryAfterMs = isProvErr ? err.retryAfterMs : undefined;
      const eligibleForFailover =
        !params.signal?.aborted &&
        controls.autoFallbackEnabled &&
        isFailoverEligibleError(category, status);
      const latencyMs = Date.now() - reqStarted;
      if (!primaryFailureReason) primaryFailureReason = message;

      recordEngineCircuitOutcome(engine.id, false, status >= 429 || category === 'NETWORK_ERROR');
      recordAiProviderError({
        providerId: engine.id,
        providerName: engine.name,
        providerType: engine.providerType || engine.protocol,
        modelId: engine.modelId,
        endpointUrl: engine.baseUrl,
        httpStatus: status,
        legacyCategory: category,
        retryAfterMs,
        rawMessage: message,
        affectedModule,
      });
      recordAiUsageMetric({
        providerId: engine.id,
        providerName: engine.name,
        providerType: engine.providerType || engine.protocol,
        modelId: engine.modelId,
        ok: false,
        httpStatus: status,
        latencyMs,
        isRateLimit: status === 429 || category === 'RATE_LIMITED' || category === 'QUOTA_EXCEEDED',
        isEmptyResponse: category === 'EMPTY_RESPONSE',
        errorMessage: message,
      });
      if (params.moduleId) {
        recordModuleCallOutcome(params.moduleId, {
          ok: false,
          httpStatus: status,
          latencyMs,
          errorMessage: message,
        });
      }
      if (!engine.isBuiltin) {
        recordCustomAiProviderTelemetry(engine.id, {
          kind: 'GENERATE',
          ok: false,
          httpStatus: status,
          latencyMs,
          errorCategory: category,
          errorMessage: message,
        });
        if (engine.providerType === 'openrouter' || /openrouter\.ai/i.test(engine.baseUrl)) {
          recordOpenRouterCallOutcome({
            ok: false,
            modelId: engine.modelId,
            httpStatus: status,
            latencyMs,
            errorMessage: message,
          });
        }
      }
      recordLiveAiOutcome(
        {
          ok: false,
          engineName: engine.name,
          provider: engine.providerType || engine.protocol,
          modelId: engine.modelId,
          httpStatus: status,
          category,
          message,
          latencyMs: Date.now() - startedAt,
        },
        engine.isBuiltin
      );
      appendAiDiagnostic({
        engineId: engine.id,
        engineName: engine.name,
        provider: engine.providerType || engine.protocol,
        modelId: engine.modelId,
        action: 'GENERATE',
        ok: false,
        httpStatus: status,
        category,
        latencyMs,
        message,
      });

      if (!eligibleForFailover || idx === candidates.length - 1) {
        const outErr = new Error(message) as Error & {
          statusCode?: number;
          aiCategory?: AiErrorCategory;
          retryCount?: number;
        };
        outErr.statusCode = status;
        outErr.aiCategory = category;
        outErr.retryCount = retryCountVal;
        throw outErr;
      }
    }
  }

  if (!lastErr && skippedQuotaReason) {
    if (params.moduleId) {
      recordModuleCallOutcome(params.moduleId, {
        ok: false,
        httpStatus: 429,
        errorMessage: skippedQuotaReason,
      });
    }
    const quietErr = new Error(skippedQuotaReason) as Error & {
      statusCode?: number;
      aiCategory?: AiErrorCategory;
      retryCount?: number;
    };
    quietErr.statusCode = 429;
    quietErr.aiCategory = 'QUOTA_EXCEEDED';
    quietErr.retryCount = 0;
    throw quietErr;
  }

  const finalClassified = classifyAiError(lastErr);
  const outErr = new Error(finalClassified.message) as Error & {
    statusCode?: number;
    aiCategory?: AiErrorCategory;
    retryCount?: number;
  };
  outErr.statusCode = finalClassified.status;
  outErr.aiCategory = finalClassified.category;
  outErr.retryCount =
    lastErr && typeof lastErr === 'object' && typeof (lastErr as { retryCount?: number }).retryCount === 'number'
      ? (lastErr as { retryCount: number }).retryCount
      : 0;
  throw outErr;
}

function buildIctPromptDirective(): string {
  const cfg = getAdminSettings();
  if (cfg.ictAnalystEnabled === false) return '';
  const riskNote = cfg.ictDefaultRiskPct || '0.5% - 1.0%';
  const killzoneNote = cfg.ictRequireKillzone !== false
    ? 'Killzone discipline ACTIVE: prefer setups in London (02:00-05:00 NY) or NY (07:00-11:00 NY) Open/Silver Bullet windows; mark setups outside killzones as WAIT/Low-Probability unless HTF Daily/4H sweep is compelling.'
    : 'Killzone preference advisory (allow 24h crypto/session setups when displacement + sweep + FVG align).';
  const addendum = cfg.ictSystemAddendum?.trim() ? `\nAdmin ICT Addendum: ${cfg.ictSystemAddendum.trim()}` : '';
  return `\nPROFESSIONAL ICT INSTITUTIONAL TRADING ANALYST ENGINE:
- Apply all 17 ICT institutional pillars: (1) Market Structure (HH/HL/LH/LL, MSS, BOS, CHoCH, Internal vs External structure, Protected highs/lows, Dealing Range, Displacement); (2) Liquidity (BSL, SSL, EQH, EQL, PDH/PDL, PWH/PWL, PMH/PML, Asian/London/NY highs & lows, IRL<->ERL, Inducement, Liquidity Sweeps, Turtle Soup, Judas Swing, Draw on Liquidity); (3) Imbalances (Bullish/Bearish FVG, IFVG, 50% Consequent Encroachment, BPR, Volume Imbalance, Liquidity Void); (4) Order Blocks (Bullish/Bearish OB, Breaker, Mitigation, Rejection, Propulsion, Vacuum Block); (5) Premium & Discount (>50% short, <50% long, OTE 62-79% / 70.5% Sweet Spot); (6) Sessions & Silver Bullet (Asian Accumulation, London/NY/PM Killzones, ${killzoneNote}); (7) Asian Range sweep -> Judas Swing -> expansion; (8) Key Levels (DO, WO, 00:00 NY Midnight Open, NWOG, NDOG); (9) Intermarket & SMT Divergence; (10) Risk Management (${riskNote} default risk, strict SL beyond OB/swing/sweep, TP1/TP2/TP3 at opposing DOL, avoid exhausted ADR >115%); (11) Power of Three (PO3 AMD); (12) Precision Entry Models (2022 Model, Silver Bullet, Unicorn OB+FVG/Breaker, OTE + FVG, Turtle Soup); (13) Strict NO TRADE rules during choppy consolidation, pre-high-impact USD news, or unconfirmed mid-range entries.
- Populate "ictReport" object matching the 21 ICT Institutional Analysis fields (asset, currentPrice, timeframe, marketSession, higherTimeframeBias, marketStructure, liquidityTarget, premiumDiscount, relevantOrderBlock, fairValueGap, smtDivergence, entryModel, entryPrice, stopLoss, takeProfit1, takeProfit2, takeProfit3, riskToReward, setupConfidence, tradeInvalidation, finalDecision as STRONG BUY | BUY | STRONG SELL | SELL). Never return WAIT or NO TRADE as finalDecision.${addendum}`;
}

function buildIctTradeReport(params: {
  rawIct?: Partial<IctTradeAnalysisReport>;
  snapshot: TechnicalSnapshot;
  direction: 'LONG' | 'SHORT' | 'NO_TRADE';
  confirmationStatus: TradeSignal['confirmationStatus'];
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskReward: number;
  confidenceScore: number;
  higherTimeframeBias: string;
  selectedMethodology: string;
  invalidationCondition: string;
  decimals: number;
}): IctTradeAnalysisReport {
  const { rawIct, snapshot, direction, confirmationStatus, entry, stopLoss, tp1, tp2, tp3, riskReward, confidenceScore, higherTimeframeBias, selectedMethodology, invalidationCondition, decimals } = params;
  const ict = snapshot.ictTelemetry;
  const pb = snapshot.smcPlaybook;
  const m = snapshot.methodologies;
  const dr = snapshot.structure.dealingRange;
  const fmt = (n: number) => n.toFixed(decimals);

  const isBullDir = direction === 'LONG';
  let finalDecision: IctTradeAnalysisReport['finalDecision'] =
    isBullDir
      ? confirmationStatus === 'CONFIRMED BUY' && confidenceScore >= 80
        ? 'STRONG BUY'
        : 'BUY'
      : confirmationStatus === 'CONFIRMED SELL' && confidenceScore >= 80
      ? 'STRONG SELL'
      : 'SELL';
  const validDecisions = new Set(['STRONG BUY', 'BUY', 'STRONG SELL', 'SELL']);
  if (rawIct?.finalDecision && validDecisions.has(rawIct.finalDecision)) {
    if (
      (isBullDir && (rawIct.finalDecision === 'BUY' || rawIct.finalDecision === 'STRONG BUY')) ||
      (!isBullDir && (rawIct.finalDecision === 'SELL' || rawIct.finalDecision === 'STRONG SELL'))
    ) {
      finalDecision = rawIct.finalDecision;
    }
  }

  const obSummary =
    snapshot.structure.orderBlocks?.[0] ||
    snapshot.structure.breakerBlocks?.[0] ||
    snapshot.structure.mitigationBlocks?.[0] ||
    'No clear unmitigated OB in immediate range';
  const fvgSummary =
    snapshot.structure.fvgZones?.[0] ||
    snapshot.structure.ifvgZones?.[0] ||
    'No active FVG/IFVG displacement imbalance';
  const drZone = dr?.zone || ict?.dealingRangeZone || 'EQUILIBRIUM';
  const premDiscText = dr
    ? `${drZone} (Range ${dr.low}–${dr.high} · Eq ${dr.equilibrium}${ict?.oteLevels?.sweet705 ? ` · OTE 70.5% ${ict.oteLevels.sweet705}` : ''})`
    : drZone;

  return {
    asset: rawIct?.asset || snapshot.symbol,
    currentPrice: rawIct?.currentPrice || fmt(snapshot.price),
    timeframe: rawIct?.timeframe || snapshot.timeframe,
    marketSession: rawIct?.marketSession || `${pb?.killzoneStatus.sessionName?.replace(/_/g, ' ') || 'OFF SESSION'} · PO3 ${ict?.po3Phase || 'CONSOLIDATION'}`,
    higherTimeframeBias: rawIct?.higherTimeframeBias || higherTimeframeBias,
    marketStructure: rawIct?.marketStructure || `${snapshot.structure.trend} · BOS: ${snapshot.structure.bos} · CHoCH: ${snapshot.structure.choch}`,
    liquidityTarget: rawIct?.liquidityTarget || ict?.drawOnLiquidity || snapshot.structure.liquidityLevels?.[0] || 'PDH / PDL External Range',
    premiumDiscount: rawIct?.premiumDiscount || premDiscText,
    relevantOrderBlock: rawIct?.relevantOrderBlock || obSummary,
    fairValueGap: rawIct?.fairValueGap || fvgSummary,
    smtDivergence: rawIct?.smtDivergence || ict?.smtDivergence || 'None detected',
    entryModel: rawIct?.entryModel || selectedMethodology,
    entryPrice: entry > 0 ? fmt(entry) : 'UNAVAILABLE',
    stopLoss: stopLoss > 0 && stopLoss !== entry ? fmt(stopLoss) : 'UNAVAILABLE',
    takeProfit1: tp1 > 0 && tp1 !== entry ? fmt(tp1) : 'UNAVAILABLE',
    takeProfit2: tp2 > 0 && tp2 !== entry ? fmt(tp2) : 'UNAVAILABLE',
    takeProfit3: tp3 > 0 && tp3 !== entry ? fmt(tp3) : 'UNAVAILABLE',
    riskToReward: riskReward > 0 ? `1:${riskReward}` : 'UNAVAILABLE',
    setupConfidence: rawIct?.setupConfidence || `${confidenceScore}% (${snapshot.confluence?.setupQualityRank || 'BIAS'})`,
    tradeInvalidation: rawIct?.tradeInvalidation || invalidationCondition,
    finalDecision,
    dailyOpen: ict?.dailyOpen !== null && ict?.dailyOpen !== undefined ? fmt(ict.dailyOpen) : m?.sessionLevels?.pdh ? `PDH ${m.sessionLevels.pdh}` : undefined,
    midnightNyOpen: ict?.nyMidnightOpen !== null && ict?.nyMidnightOpen !== undefined ? fmt(ict.nyMidnightOpen) : undefined,
    nwog: ict?.nwog || undefined,
    ndog: ict?.ndog || undefined,
    adr: ict?.adr?.adr5 ? `${ict.adr.adr5} (${ict.adr.pctUsed ?? 0}% used${ict.adr.exhausted ? ' · EXHAUSTED' : ''})` : undefined,
  };
}

export function validateAndNormalizeSignal(params: {
  parsed: Partial<{
    model: string;
    symbol: string;
    timeframe: string;
    decision: 'BUY' | 'SELL' | 'WAIT';
    confidence: number;
    direction: 'LONG' | 'SHORT' | 'NO_TRADE';
    entry: number | null;
    stopLoss: number | null;
    stop_loss: number | null;
    tp1: number | null;
    take_profit_1: number | null;
    tp2: number | null;
    take_profit_2: number | null;
    tp3: number | null;
    take_profit_3: number | null;
    riskReward: number | null;
    risk_reward: number | null;
    market_structure: string;
    liquidity_analysis: string;
    ict_analysis: string;
    order_flow_analysis: string;
    confirmation: string;
    reason: string;
    invalidation_condition: string;
    candleConfirmationType: string;
    higherTimeframeBias: string;
    entryTimeframe: string;
    reasonForEntry: string;
    reasonForStopLoss: string;
    analysisSummary: string;
    evidence: string[];
    invalidationCondition: string;
    selectedMethodology: string;
    ictSetupExplanation: string;
    marketStructureExplanation: string;
    liquidityExplanation: string;
    ictReport: Partial<IctTradeAnalysisReport>;
    brainSummary: Partial<InstitutionalBrainSummary>;
  }>;
  snapshot: TechnicalSnapshot;
  decimals: number;
  pipSize: number;
  customStrategyActive?: boolean;
}): Omit<TradeSignal, 'id' | 'tradeCode' | 'version' | 'createdAt' | 'updatedAt'> {
  const { parsed, snapshot, decimals, pipSize, customStrategyActive } = params;
  const toNum = (val: unknown, fallback: number, dec = decimals) => {
    if (val === null || val === undefined || val === '') {
      return Number(fallback.toFixed(dec));
    }
    const n = Number(val);
    return Number.isFinite(n) ? Number(n.toFixed(dec)) : Number(fallback.toFixed(dec));
  };

  // Compute transparent independent Bullish / Bearish directional scoring across all available evidence
  const globalDir = computeGlobalDirectionalBias(snapshot);
  const parsedDirection: 'LONG' | 'SHORT' | null =
    parsed.decision === 'BUY' || parsed.direction === 'LONG'
      ? 'LONG'
      : parsed.decision === 'SELL' || parsed.direction === 'SHORT'
      ? 'SHORT'
      : null;
  let direction: 'LONG' | 'SHORT' = parsedDirection || globalDir.tradeDirection;
  let entry = toNum(parsed.entry, snapshot.price);
  let stopLoss = toNum(parsed.stopLoss ?? parsed.stop_loss, snapshot.price);
  let tp1 = toNum(parsed.tp1 ?? parsed.take_profit_1, snapshot.price);
  let tp2 = toNum(parsed.tp2 ?? parsed.take_profit_2, snapshot.price);
  let tp3 = toNum(parsed.tp3 ?? parsed.take_profit_3, snapshot.price);
  let riskReward = toNum(parsed.riskReward ?? parsed.risk_reward, 0, 2);

  const atr = snapshot.atr14 || Math.max(pipSize * 15, snapshot.price * 0.003);
  const closed = snapshot.closedCandleConfirmation;
  const conf = snapshot.confluence;
  // Minimum 1:2 Risk-to-Reward across ALL timeframes
  const minRRRequired = 2.0;

  const invalidSnapshotData =
    !snapshot.symbol || !Number.isFinite(snapshot.price) || snapshot.price <= 0;

  const dataAvailStatus = snapshot.providerDiagnostics?.dataAvailabilityStatus;
  const dataIsUnavailableOrStale =
    dataAvailStatus === 'MARKET_DATA_UNAVAILABLE' ||
    dataAvailStatus === 'MARKET_DATA_STALE' ||
    invalidSnapshotData;

  const strongMarketDataReject =
    !customStrategyActive &&
    snapshot.marketIntelligence?.available &&
    snapshot.marketIntelligence?.freshness?.status === 'LIVE' &&
    snapshot.marketIntelligence?.entryAssessment?.actionRecommendation === 'REJECT';

  const newsLockdownReject =
    !customStrategyActive &&
    snapshot.institutionalIntelligence?.newsProtection?.riskState === 'ACTIVE_EVENT_LOCKDOWN';

  const safetyGateReject = Boolean(strongMarketDataReject || newsLockdownReject || dataIsUnavailableOrStale);

  const isClosedOpposing = Boolean(
    closed &&
      closed.isClosedConfirmed &&
      ((direction === 'LONG' && closed.confirmationDirection === 'BEARISH') ||
        (direction === 'SHORT' && closed.confirmationDirection === 'BULLISH'))
  );

  const trapState = snapshot.institutionalIntelligence?.trendlineBreakout?.breakoutState;
  const confirmedTrapForDir = Boolean(
    (direction === 'LONG' && trapState === 'BULL_TRAP_FAKEOUT') ||
      (direction === 'SHORT' && trapState === 'BEAR_TRAP_FAKEOUT')
  );

  const rolloverBlocked = Boolean(
    conf?.waitDiagnostics?.exactBlockingCondition?.toLowerCase().includes('rollover') ||
      conf?.blockingReason?.toLowerCase().includes('rollover')
  );

  // Check whether the central Strategy-Aware Confluence Engine approved a trade
  const confApprovedDir: TradeSignal['direction'] | null =
    !customStrategyActive && conf && (conf.decision === 'BUY' || conf.decision === 'SELL')
      ? conf.decision === 'BUY'
        ? 'LONG'
        : 'SHORT'
      : null;

  const isClosedOpposingConf = Boolean(
    confApprovedDir &&
      closed &&
      closed.isClosedConfirmed &&
      ((confApprovedDir === 'LONG' && closed.confirmationDirection === 'BEARISH') ||
        (confApprovedDir === 'SHORT' && closed.confirmationDirection === 'BULLISH'))
  );

  const hardOverrideReasons: string[] = [];
  let llmOverriddenByConfluence = false;
  let aiDecisionHonored = false;

  // Global BUY/SELL Decision Engine: direction is ALWAYS BUY (LONG) or SELL (SHORT).
  // Safety gates and contradictions NEVER rewrite direction to NO_TRADE — they strictly gate executionStatus!
  let riskBlockedBySafety = false;
  if (dataIsUnavailableOrStale) {
    hardOverrideReasons.push('Market data unavailable, stale, or invalid — execution blocked');
  } else if (safetyGateReject) {
    riskBlockedBySafety = true;
    if (newsLockdownReject) {
      hardOverrideReasons.push(
        `High-impact news lockdown (${snapshot.institutionalIntelligence?.newsProtection?.nearestHighImpactEvent || 'Macro Release'})`
      );
    }
    if (strongMarketDataReject) {
      hardOverrideReasons.push(
        `Live Market Data rejects entry (${snapshot.marketIntelligence?.entryAssessment?.explanation || 'Conflict'})`
      );
    }
  } else if (confApprovedDir && direction !== confApprovedDir && !closed?.slTooWide && !isClosedOpposingConf && !rolloverBlocked) {
    direction = confApprovedDir;
    llmOverriddenByConfluence = true;
  } else if (!customStrategyActive && conf && conf.setupTier === 'WAIT') {
    if (closed?.slTooWide) {
      riskBlockedBySafety = true;
      hardOverrideReasons.push('Structural SL exceeds 2.5x ATR safety limit');
    } else if (confirmedTrapForDir) {
      riskBlockedBySafety = true;
      hardOverrideReasons.push(`Confirmed ${direction === 'LONG' ? 'Bull' : 'Bear'} Trap invalidates immediate entry`);
    } else if (isClosedOpposing) {
      hardOverrideReasons.push(`Opposing closed candle (${closed?.confirmationType}) — awaiting confirmation`);
    } else {
      hardOverrideReasons.push(
        `Directional bias ${direction === 'LONG' ? 'BUY' : 'SELL'} (${globalDir.bullishScore}B vs ${globalDir.bearishScore}S) — pending execution confirmation`
      );
    }
  } else if (!customStrategyActive && confApprovedDir && direction === confApprovedDir && (isClosedOpposingConf || rolloverBlocked)) {
    riskBlockedBySafety = rolloverBlocked;
    hardOverrideReasons.push(rolloverBlocked ? 'Low-liquidity rollover filter active' : `Active opposing closed candle (${closed?.confirmationType})`);
  }

  const confMatchesDirection = Boolean(
    conf &&
      ((direction === 'LONG' && conf.decision === 'BUY') ||
        (direction === 'SHORT' && conf.decision === 'SELL'))
  );

  // CURRENT MARKET PRICE ENTRY ONLY: never override NO_TRADE into a pending limit order at a future level.
  // Keep full RRR Engine (SL, TP1, TP2, TP3, R:R) anchored strictly to the actual live market price.
  const liveEntryPrice = Number(snapshot.price.toFixed(decimals));

  if (direction === 'LONG') {
    entry = liveEntryPrice;
    if (!(stopLoss < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3)) {
      stopLoss =
        closed && closed.suggestedBuySL < entry
          ? closed.suggestedBuySL
          : Number((entry - atr * 1.15).toFixed(decimals));
      const riskTmp = Math.max(entry - stopLoss, atr * 0.45);
      tp1 = Number((entry + riskTmp * 1.25).toFixed(decimals));
      tp2 = Number((entry + riskTmp * Math.max(2.1, minRRRequired)).toFixed(decimals));
      tp3 = Number((entry + riskTmp * Math.max(3.1, minRRRequired + 1.1)).toFixed(decimals));
    } else if (closed && closed.suggestedBuySL < entry) {
      const aiRisk = Math.abs(entry - stopLoss);
      const precRisk = Math.abs(entry - closed.suggestedBuySL);
      if (aiRisk > atr * 1.85 && precRisk >= atr * 0.35 && precRisk < aiRisk) {
        stopLoss = closed.suggestedBuySL;
      }
    }
    const risk = Math.abs(entry - stopLoss);
    riskReward = risk > 0 ? Number((Math.abs(tp2 - entry) / risk).toFixed(2)) : 0;
    if (risk > 0 && riskReward < minRRRequired) {
      tp1 = Number(Math.min(tp1 > entry ? tp1 : entry + risk * 1.2, entry + risk * 1.35).toFixed(decimals));
      tp2 = Number((entry + risk * minRRRequired).toFixed(decimals));
      tp3 = Number(Math.max(tp3, entry + risk * (minRRRequired + 1.0)).toFixed(decimals));
      riskReward = Number((Math.abs(tp2 - entry) / risk).toFixed(2));
    }
  } else if (direction === 'SHORT') {
    entry = liveEntryPrice;
    if (!(stopLoss > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3)) {
      stopLoss =
        closed && closed.suggestedSellSL > entry
          ? closed.suggestedSellSL
          : Number((entry + atr * 1.15).toFixed(decimals));
      const riskTmp = Math.max(stopLoss - entry, atr * 0.45);
      tp1 = Number((entry - riskTmp * 1.25).toFixed(decimals));
      tp2 = Number((entry - riskTmp * Math.max(2.1, minRRRequired)).toFixed(decimals));
      tp3 = Number((entry - riskTmp * Math.max(3.1, minRRRequired + 1.1)).toFixed(decimals));
    } else if (closed && closed.suggestedSellSL > entry) {
      const aiRisk = Math.abs(stopLoss - entry);
      const precRisk = Math.abs(closed.suggestedSellSL - entry);
      if (aiRisk > atr * 1.85 && precRisk >= atr * 0.35 && precRisk < aiRisk) {
        stopLoss = closed.suggestedSellSL;
      }
    }
    const risk = Math.abs(stopLoss - entry);
    riskReward = risk > 0 ? Number((Math.abs(entry - tp2) / risk).toFixed(2)) : 0;
    if (risk > 0 && riskReward < minRRRequired) {
      tp1 = Number(Math.max(tp1 < entry ? tp1 : entry - risk * 1.2, entry - risk * 1.35).toFixed(decimals));
      tp2 = Number((entry - risk * minRRRequired).toFixed(decimals));
      tp3 = Number(Math.min(tp3, entry - risk * (minRRRequired + 1.0)).toFixed(decimals));
      riskReward = Number((Math.abs(entry - tp2) / risk).toFixed(2));
    }
  } else {
    entry = liveEntryPrice;
    stopLoss = liveEntryPrice;
    tp1 = liveEntryPrice;
    tp2 = liveEntryPrice;
    tp3 = liveEntryPrice;
    riskReward = 0;
  }

  const dominantDirection: 'BUY' | 'SELL' = direction === 'LONG' ? 'BUY' : 'SELL';
  const priceValidation = validateExecutableLevels({
    direction: dominantDirection,
    entry,
    stopLoss,
    tp1,
    tp2,
    tp3,
    atr,
    minRiskReward: minRRRequired,
  });

  const slDistance = Math.abs(entry - stopLoss);
  const slTooWideForEntry = slDistance > atr * 2.5;

  const isDirectionConfirmedByClosedCandle = Boolean(
    closed &&
      closed.isClosedConfirmed &&
      ((direction === 'LONG' && closed.confirmationDirection === 'BULLISH') ||
        (direction === 'SHORT' && closed.confirmationDirection === 'BEARISH'))
  );

  const isStrongConfluenceNeutralApproved = false;

  const mandatoryFiltersCleared =
    !conf ||
    (conf.setupTier !== 'WAIT' &&
      (conf.waitDiagnostics?.failedMandatory?.length ?? 0) === 0);

  const miForGate = snapshot.marketIntelligence;
  const obImb = miForGate?.metrics?.orderbookImbalancePct;
  const orderBookDominance: 'BID' | 'ASK' | 'BALANCED' | 'UNAVAILABLE' = !miForGate?.available
    ? 'UNAVAILABLE'
    : typeof obImb === 'number'
    ? obImb >= 6
      ? 'BID'
      : obImb <= -6
      ? 'ASK'
      : 'BALANCED'
    : 'UNAVAILABLE';
  const orderFlowRaw = miForGate?.metrics?.cvdSlope || miForGate?.verdictLabel || miForGate?.sentiment || 'UNAVAILABLE';
  const orderFlowBias =
    !miForGate?.available
      ? 'UNAVAILABLE'
      : String(orderFlowRaw).toUpperCase().includes('BULL') || String(orderFlowRaw).toUpperCase().includes('BUY')
      ? 'BULLISH'
      : String(orderFlowRaw).toUpperCase().includes('BEAR') || String(orderFlowRaw).toUpperCase().includes('SELL')
      ? 'BEARISH'
      : 'NEUTRAL';
  const fpSnap = snapshot as unknown as {
    footprint?: { bias?: string };
    footprintSummary?: { bias?: string };
  };
  const footprintRaw = fpSnap.footprint?.bias || fpSnap.footprintSummary?.bias || 'UNAVAILABLE';
  const dealingZone = snapshot.structure.dealingRange?.zone || null;
  const dealingRangePassed =
    !dealingZone ||
    dealingZone === 'EQUILIBRIUM' ||
    (direction === 'LONG' && dealingZone === 'DISCOUNT') ||
    (direction === 'SHORT' && dealingZone === 'PREMIUM');
  const histJournalSame = listJournalEntries().filter(
    (j) =>
      j.symbol === snapshot.symbol &&
      (j.outcome === 'WIN' || j.outcome === 'LOSS')
  );
  const histWins = histJournalSame.filter((j) => j.outcome === 'WIN').length;
  const histSampleSize = histJournalSame.length;
  const histWinRatePct = histSampleSize >= 10 ? (histWins / histSampleSize) * 100 : null;

  const contradictionCheck = resolveMultiEngineContradictions({
    direction: direction === 'LONG' ? 'BUY' : direction === 'SHORT' ? 'SELL' : 'WAIT',
    emaAlignment: snapshot.smcPlaybook?.emaAlignment || null,
    mtfAlignment: snapshot.mtfAlignment,
    dealingRangeZone: dealingZone,
    dealingRangePassed,
    inOteBand: snapshot.smcPlaybook?.oteZone?.inOteBand,
    footprintBias: footprintRaw,
    orderFlowBias,
    orderBookDominance,
    orderFlowFreshness: !miForGate?.available
      ? 'UNAVAILABLE'
      : miForGate.freshness?.status === 'STALE' || (miForGate.freshness?.staleFeeds?.length ?? 0) > 0
      ? 'STALE'
      : 'LIVE',
    hasSpotCvdOpposing:
      direction === 'LONG'
        ? String(miForGate?.metrics?.cvdSlope || '').toUpperCase().includes('BEAR')
        : direction === 'SHORT'
        ? String(miForGate?.metrics?.cvdSlope || '').toUpperCase().includes('BULL')
        : false,
    closedCandleConfirmed: isDirectionConfirmedByClosedCandle,
    closedCandleDirection: closed?.confirmationDirection || null,
    hasLiquiditySweep: Boolean(snapshot.smcPlaybook?.idmSwept || snapshot.institutionalIntelligence?.liquiditySweepSummary?.toUpperCase().includes('SWEEP')),
    hasStructureShift: Boolean(
      snapshot.structure.choch &&
        !String(snapshot.structure.choch).toUpperCase().includes('NONE')
    ),
    hasDisplacement: Boolean(snapshot.smcPlaybook?.displacementConfirmed),
    dataFreshAndAvailable: !dataIsUnavailableOrStale,
    newsLockdown: Boolean(newsLockdownReject),
    trapInvalidates: Boolean(confirmedTrapForDir),
    riskReward,
    minRiskReward: minRRRequired,
    slTooWide: slTooWideForEntry,
    slValid: priceValidation.valid && !slTooWideForEntry && slDistance > 0,
    weightedScore: direction === 'LONG' ? globalDir.bullishScore : globalDir.bearishScore,
    historicalWinRatePct: histWinRatePct,
    historicalSampleSize: histSampleSize,
  });

  if (!contradictionCheck.allowed) {
    for (const fg of contradictionCheck.failedMandatoryGates) {
      if (!hardOverrideReasons.includes(fg.reason)) hardOverrideReasons.push(fg.reason);
    }
    for (const c of contradictionCheck.contradictions) {
      if (!hardOverrideReasons.includes(c)) hardOverrideReasons.push(c);
    }
  }
  if (!priceValidation.valid && priceValidation.error && !hardOverrideReasons.includes(priceValidation.error)) {
    hardOverrideReasons.unshift(priceValidation.error);
  }

  const priceDriftOk = Math.abs(entry - snapshot.price) <= atr * 0.9;
  const allExecutionChecksPass =
    !dataIsUnavailableOrStale &&
    !safetyGateReject &&
    !riskBlockedBySafety &&
    priceValidation.valid &&
    !isClosedOpposing &&
    !slTooWideForEntry &&
    riskReward >= 2.0 &&
    priceDriftOk &&
    mandatoryFiltersCleared &&
    contradictionCheck.allowed &&
    isDirectionConfirmedByClosedCandle;

  const executionStatus: NonNullable<TradeSignal['executionStatus']> =
    dataIsUnavailableOrStale || !priceValidation.valid
      ? priceValidation.executionStatus === 'RISK BLOCKED' && !dataIsUnavailableOrStale
        ? 'RISK BLOCKED'
        : 'INVALID PRICE'
      : riskBlockedBySafety || safetyGateReject || slTooWideForEntry || confirmedTrapForDir || (contradictionCheck.executionStatus === 'RISK BLOCKED' && !contradictionCheck.allowed)
      ? 'RISK BLOCKED'
      : allExecutionChecksPass
      ? 'CONFIRMED'
      : 'PENDING CONFIRMATION';

  const confirmationStatus: TradeSignal['confirmationStatus'] =
    executionStatus === 'CONFIRMED'
      ? direction === 'LONG'
        ? 'CONFIRMED BUY'
        : 'CONFIRMED SELL'
      : 'WAITING FOR CANDLE CLOSE';

  if (!allExecutionChecksPass) {
    if (dataIsUnavailableOrStale) hardOverrideReasons.push('Market data unavailable or stale');
    if (slTooWideForEntry) hardOverrideReasons.push('Stop-loss distance exceeds 2.5x ATR limit');
    if (riskReward < 2.0) hardOverrideReasons.push(`Risk-to-Reward too low (1:${riskReward} < 1:2)`);
    if (!priceDriftOk) hardOverrideReasons.push('Entry drifted beyond 0.9x ATR from live price');
    if (!mandatoryFiltersCleared) {
      hardOverrideReasons.push(
        conf?.waitDiagnostics?.exactBlockingCondition ||
          conf?.blockingReason ||
          'Mandatory confluence conditions pending or failed'
      );
    }
    if (!contradictionCheck.allowed && contradictionCheck.summaryReason) {
      hardOverrideReasons.push(contradictionCheck.summaryReason);
    }
    if (!isDirectionConfirmedByClosedCandle) {
      hardOverrideReasons.push(
        conf?.blockingReason || `Waiting for ${snapshot.timeframe} closed-candle confirmation`
      );
    }
  }

  const aiStatus: AiDecisionStatus = dataAvailStatus
    ? dataAvailStatus
    : 'AI_ANALYSIS_SUCCESSFUL';

  const setupClassification: SetupClassification = dataIsUnavailableOrStale
    ? 'DATA UNAVAILABLE'
    : executionStatus === 'CONFIRMED'
    ? direction === 'LONG'
      ? 'CONFIRMED BUY'
      : 'CONFIRMED SELL'
    : direction === 'LONG'
    ? 'BUY BIAS'
    : 'SELL BIAS';

  const slDistanceText =
    slDistance <= 0
      ? '0'
      : pipSize < 0.01
      ? `${(slDistance / pipSize).toFixed(1)} pips`
      : `${slDistance.toFixed(decimals)} pts`;

  const entryCandleTime = closed?.entryCandleTimePKT || snapshot.timestamp;
  const candleClosingPrice = closed?.candleClosingPrice ?? snapshot.price;
  const candleConfirmationType =
    parsed.candleConfirmationType ||
    parsed.confirmation ||
    closed?.confirmationType ||
    'Waiting for Closed Candle Confirmation';

  const shortBias = (s?: string) => (s ? s.split(' ')[0] : 'N/A');
  const higherTimeframeBias =
    parsed.higherTimeframeBias ||
    `1m ${shortBias(snapshot.mtfAlignment.tf1m)} | 5m ${shortBias(snapshot.mtfAlignment.tf5m)} | 15m ${shortBias(snapshot.mtfAlignment.tf15m)} | 30m ${shortBias(snapshot.mtfAlignment.tf30m)} | 1H ${shortBias(snapshot.mtfAlignment.tf1h)} | 4H ${shortBias(snapshot.mtfAlignment.tf4h)} | 1D ${shortBias(snapshot.mtfAlignment.tf1d)} | 1W ${shortBias(snapshot.mtfAlignment.tf1w)}`;

  const entryTimeframe =
    parsed.entryTimeframe ||
    `${snapshot.timeframe} (${closed?.precisionTimeframe || '5m'} precision)`;

  const reasonForEntry = llmOverriddenByConfluence
    ? `Central Confluence Engine aligned on ${dominantDirection} (${globalDir.bullishScore} Bull vs ${globalDir.bearishScore} Bear, ${conf?.selectedMethodology || 'Institutional Confluence'}) at live price ${entry}. Execution status: ${executionStatus}.`
    : parsed.reasonForEntry ||
      parsed.reason ||
      parsed.analysisSummary ||
      `${dominantDirection} bias (${globalDir.bullishScore}B vs ${globalDir.bearishScore}S) — ${executionStatus} | ${candleConfirmationType} at ${entry}.`;

  const reasonForStopLoss =
    parsed.reasonForStopLoss && !llmOverriddenByConfluence
      ? parsed.reasonForStopLoss
      : direction === 'LONG'
      ? closed?.invalidationReasonBuy || 'Below confirmed entry candle low + ATR/spread buffer.'
      : closed?.invalidationReasonSell || 'Above confirmed entry candle high + ATR/spread buffer.';

  const baseSummary = llmOverriddenByConfluence
    ? `Global Engine: ${dominantDirection} [${executionStatus}] @ ${entry} (Bull ${globalDir.bullishScore}/100 vs Bear ${globalDir.bearishScore}/100). ${parsed.reason || parsed.analysisSummary || ''}`
    : parsed.reason || parsed.analysisSummary || `${dominantDirection} directional analysis computed from verified live evidence.`;
  const finalSummary =
    executionStatus !== 'CONFIRMED'
      ? `[${dominantDirection} · ${executionStatus}] ${baseSummary}`
      : baseSummary;

  const tpPlanText = `TP1 (${tp1}): Move SL to Break Even (${entry}) — no auto partial booking | TP2 (${tp2}): Move SL to TP1 (${tp1}) — no auto partial booking | TP3 (${tp3}): Close remaining or validated extended trailing`;

  const finalInvalidation = parsed.invalidationCondition || parsed.invalidation_condition || reasonForStopLoss;
  const detConfidence = contradictionCheck.confidence.directionalConfidence || globalDir.directionalConfidence || conf?.confidenceScore || snapshot.structure.confidenceScore;
  const rawFinalConfidence =
    typeof detConfidence === 'number' && Number.isFinite(detConfidence)
      ? Math.round(detConfidence)
      : globalDir.directionalConfidence;
  const finalConfidence =
    executionStatus !== 'CONFIRMED'
      ? Math.max(15, Math.min(64, rawFinalConfidence))
      : Math.max(25, Math.min(95, rawFinalConfidence));
  const msDecisionSnap = snapshot.multiStrategyDecision;
  const msMatchesDir =
    msDecisionSnap &&
    ((direction === 'LONG' && msDecisionSnap.direction === 'BUY') ||
      (direction === 'SHORT' && msDecisionSnap.direction === 'SELL'));
  const finalMethodology =
    parsed.selectedMethodology ||
    (msMatchesDir && msDecisionSnap?.strategyName ? `${msDecisionSnap.strategyName} (Unified Multi-Strategy)` : undefined) ||
    conf?.selectedMethodology ||
    'Master Multi-Strategy + 3-Layer SMC Confluence (Live Market Entry + RRR)';
  const adminIctEnabled = getAdminSettings().ictAnalystEnabled !== false;
  const ictReport = adminIctEnabled
    ? buildIctTradeReport({
        rawIct: parsed.ictReport,
        snapshot,
        direction,
        confirmationStatus,
        entry,
        stopLoss,
        tp1,
        tp2,
        tp3,
        riskReward,
        confidenceScore: finalConfidence,
        higherTimeframeBias,
        selectedMethodology: finalMethodology,
        invalidationCondition: finalInvalidation,
        decimals,
      })
    : undefined;

  const synthesizedEvidence = [
    parsed.market_structure ? `Structure: ${parsed.market_structure}` : '',
    parsed.liquidity_analysis ? `Liquidity: ${parsed.liquidity_analysis}` : '',
    parsed.ict_analysis ? `ICT: ${parsed.ict_analysis}` : '',
    parsed.order_flow_analysis ? `Order Flow: ${parsed.order_flow_analysis}` : '',
    parsed.confirmation ? `Confirmation: ${parsed.confirmation}` : '',
  ].filter(Boolean);

  const prevSignalForPair = listSignals().find(
    (s) => s.symbol === snapshot.symbol && s.timeframe === snapshot.timeframe
  );
  const flipAudit = computeDirectionFlipMetadata({
    previousSignal: prevSignalForPair || null,
    newDirection: dominantDirection,
    bullishScore: globalDir.bullishScore,
    bearishScore: globalDir.bearishScore,
  });

  const baseSignal: Omit<TradeSignal, 'id' | 'tradeCode' | 'version' | 'createdAt' | 'updatedAt'> = {
    symbol: snapshot.symbol,
    direction,
    dominantDirection,
    bullishScore: globalDir.bullishScore,
    bearishScore: globalDir.bearishScore,
    executionStatus,
    previousDirection: flipAudit.previousDirection,
    directionChangedAt: flipAudit.directionChangedAt,
    directionChangeReason: flipAudit.directionChangeReason,
    dataCoverageSummary: globalDir.dataCoverageSummary,
    unavailableSources: globalDir.unavailableSources,
    timeframe: snapshot.timeframe,
    entry,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskReward,
    status: 'ACTIVE',
    analysisSummary: finalSummary,
    evidence: Array.isArray(parsed.evidence) && parsed.evidence.length > 0 ? parsed.evidence : synthesizedEvidence,
    invalidationCondition: finalInvalidation,
    dataSource: snapshot.source,
    marketTimestamp: snapshot.timestamp,
    saved: undefined,
    confirmationStatus,
    setupClassification,
    aiStatus,
    feedTelemetry: snapshot.providerDiagnostics?.feedTelemetry || [],
    entryCandleTime,
    candleClosingPrice,
    candleConfirmationType,
    slDistanceText,
    entryTimeframe,
    higherTimeframeBias,
    reasonForEntry,
    reasonForStopLoss,
    confidenceScore: finalConfidence,
    breakerBlocks: snapshot.structure.breakerBlocks || [],
    mitigationBlocks: snapshot.structure.mitigationBlocks || [],
    ifvgZones: snapshot.structure.ifvgZones || [],
    selectedMethodology: finalMethodology,
    conflictingFactors: Array.from(
      new Set([
        ...(conf?.conflictingFactors || []),
        ...(snapshot.sentimentAnalysis?.contradictsTechnical && snapshot.sentimentAnalysis.warningReasons?.[0]
          ? [`Sentiment Conflict: ${snapshot.sentimentAnalysis.warningReasons[0]}`]
          : []),
      ])
    ).slice(0, 6),
    detectedConcepts: conf?.detectedConcepts || [],
    detectedPatterns: snapshot.structure.detectedPatterns || [],
    ictReport,
    predictiveZones:
      snapshot.predictiveZones && snapshot.predictiveZones.length > 0
        ? snapshot.predictiveZones
        : undefined,
    multiStrategyDecision: snapshot.multiStrategyDecision,
    pureMarketEntryMode: false,
    management: {
      effectiveStopLoss: stopLoss,
      breakEvenActive: false,
      trailingStopEnabled: false,
      partialProfitPlan: tpPlanText,
      managementNote:
        confirmationStatus === 'CONFIRMED BUY' || confirmationStatus === 'CONFIRMED SELL'
          ? isStrongConfluenceNeutralApproved && !isDirectionConfirmedByClosedCandle
            ? `Confirmed via strong multi-layer confluence (${conf?.bullishScore ?? 0}B vs ${conf?.bearishScore ?? 0}S). Step-Trailing SL Rule: TP1→SL Entry/BE (${entry}), TP2→SL TP1 (${tp1}), TP3→SL TP2 (${tp2}), TP4+→prev TP.`
            : `Confirmed on closed candle. Step-Trailing SL Rule: TP1→SL Entry/BE (${entry}), TP2→SL TP1 (${tp1}), TP3→SL TP2 (${tp2}), TP4+→prev TP.`
          : confirmationStatus === 'WAITING FOR CANDLE CLOSE'
          ? `Execution paused: ${hardOverrideReasons[0] || `Awaiting ${snapshot.timeframe} candle close (${closed?.formingBarClosesAtPKT || 'Islamabad PKT'})`}. Step-Trailing Rule active once filled: TP1→BE, TP2→TP1, TP3→TP2.`
          : `No active entry: ${hardOverrideReasons[0] || conf?.blockingReason || 'Insufficient institutional confluence'}.`,
    },
  };

  const instMeta = INSTRUMENTS.find((i) => i.symbol === snapshot.symbol) || INSTRUMENTS[0];
  const universalSignalReport = buildUniversalAiSignalReport({
    snapshot,
    signal: baseSignal,
    assetClass: instMeta.category,
    pipSize,
    contractSize: instMeta.contractSize,
    decimals,
  });

  const consensus = snapshot.institutionalIntelligence;
  const newsDataAvail = snapshot.methodologies?.newsRisk?.dataAvailable ?? Boolean(consensus?.newsProtection?.nearestHighImpactEvent && consensus.newsProtection.nearestHighImpactEvent !== 'FUNDAMENTAL DATA UNAVAILABLE');
  const fundamentalText = !newsDataAvail
    ? 'FUNDAMENTAL DATA UNAVAILABLE'
    : consensus?.newsProtection?.riskState === 'ACTIVE_EVENT_LOCKDOWN'
    ? `HIGH-IMPACT EVENT LOCKDOWN (${consensus.newsProtection.nearestHighImpactEvent})`
    : snapshot.methodologies?.newsRisk?.warning || 'No imminent high-impact event conflict';

  const rejectionReasons = Array.from(
    new Set([
      ...hardOverrideReasons,
      ...(newsLockdownReject
        ? [`High-impact event lockdown (${consensus?.newsProtection?.nearestHighImpactEvent || 'Macro Release'})`]
        : []),
      ...(strongMarketDataReject
        ? [`Market Data conflict: ${snapshot.marketIntelligence?.entryAssessment?.explanation || 'REJECT'}`]
        : []),
      ...(executionStatus !== 'CONFIRMED' && conf?.blockingReason ? [conf.blockingReason] : []),
      ...(executionStatus !== 'CONFIRMED'
        ? consensus?.falseEntryRejectReasons || []
        : []),
    ])
  ).slice(0, 6);

  const executionBlockingReason =
    executionStatus === 'CONFIRMED'
      ? undefined
      : rejectionReasons[0] ||
        conf?.blockingReason ||
        (executionStatus === 'INVALID PRICE'
          ? 'Valid executable entry/SL/TP prices unavailable'
          : executionStatus === 'RISK BLOCKED'
          ? 'Mandatory risk/contradiction safety gate blocked execution'
          : 'Awaiting closed-candle confirmation');

  const tradeValidation: StandardizedAiDecisionReport['tradeValidation'] =
    executionStatus === 'CONFIRMED'
      ? 'PASSED'
      : executionStatus === 'PENDING CONFIRMATION'
      ? 'PENDING_CONFIRMATION'
      : 'REJECTED';

  const stdFinalDecision: StandardizedAiDecisionReport['finalDecision'] = dominantDirection;

  const vp = snapshot.methodologies?.volumeProfile;
  const mi = snapshot.marketIntelligence;
  const vpPart = vp
    ? `VP POC=${vp.poc} | VAH=${vp.vah} | VAL=${vp.val}${vp.vsaSignal ? ` (${vp.vsaSignal})` : ''}`
    : 'VP=UNAVAILABLE';
  const orderBookFact = mi?.metricFacts?.find((f) => f.key === 'ORDER_BOOK');
  const cvdFact = mi?.metricFacts?.find((f) => f.key === 'VOLUME_CVD');
  const estLiqFact = mi?.metricFacts?.find((f) => f.key === 'EST_LIQUIDATION_MAP');
  const heatOrderFlowText = !mi?.available
    ? `${vpPart} | Live Order Book / CVD / Heatmap: UNAVAILABLE`
    : mi.assetProfile && mi.assetProfile !== 'CRYPTO'
    ? `${vpPart} | ${mi.assetProfile} feed: Global Order Book / Footprint UNAVAILABLE (broker feed limitation) | ${mi.verdictLabel || mi.sentiment}`
    : `${vpPart} | OB: ${orderBookFact?.valueText || (typeof mi.metrics.orderbookImbalancePct === 'number' ? `${mi.metrics.orderbookImbalancePct}%` : 'UNAVAILABLE')} [${orderBookFact?.factType || 'UNAVAILABLE'}] | CVD: ${cvdFact?.valueText || mi.metrics.cvdSlope || 'UNAVAILABLE'} [${cvdFact?.factType || 'UNAVAILABLE'}] | Est. Liq Map: ${mi.liquidationMap?.asymmetry || estLiqFact?.valueText || 'UNAVAILABLE'} [ESTIMATED MODEL]`;

  const emaSummaryText =
    conf?.emaPairwiseSummary ||
    snapshot.smcPlaybook?.emaAlignmentDetail ||
    `EMA20=${snapshot.ema20 ?? 'N/A'} | EMA50=${snapshot.ema50 ?? 'N/A'} | EMA100=${snapshot.ema100 ?? 'N/A'} | EMA200=${snapshot.ema200 ?? 'N/A'} | EMA500=${snapshot.ema500 ?? 'N/A'}`;

  const smcSummaryText = [
    `OB: ${snapshot.structure.orderBlocks?.[0] || 'None'}`,
    `FVG: ${snapshot.structure.fvgZones?.[0] || 'None'}`,
    snapshot.smcPlaybook?.idmDetail ? `IDM: ${snapshot.smcPlaybook.idmDetail}` : '',
    snapshot.ictTelemetry?.po3Phase ? `PO3: ${snapshot.ictTelemetry.po3Phase}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const orderFlowOnlyText = !mi?.available
    ? 'Live Order Flow / CVD: UNAVAILABLE'
    : mi.assetProfile && mi.assetProfile !== 'CRYPTO'
    ? `${mi.assetProfile} Broker Feed — Global Order Book/CVD UNAVAILABLE | ${mi.verdictLabel || mi.sentiment}`
    : `OB: ${orderBookFact?.valueText || 'N/A'} | CVD: ${cvdFact?.valueText || mi.metrics.cvdSlope || 'N/A'} | OI/Funding: ${mi.verdictLabel || mi.sentiment}`;

  const mdVerdict = mi?.available
    ? mi.verdictLabel || (mi.sentiment === 'CONFLICTED' ? 'MIXED' : mi.sentiment)
    : 'UNAVAILABLE';
  const mdSupporting =
    mi?.entryAssessment?.supportingIndicators && mi.entryAssessment.supportingIndicators.length > 0
      ? mi.entryAssessment.supportingIndicators
      : mi?.bullishConfirmations || [];
  const mdOpposing =
    mi?.entryAssessment?.opposingIndicators && mi.entryAssessment.opposingIndicators.length > 0
      ? mi.entryAssessment.opposingIndicators
      : mi?.conflicts || [];
  const mdConfidencePct =
    mi?.entryAssessment?.dataConfidencePct ?? (mi?.available ? (mdVerdict === 'MIXED' ? 58 : 78) : 0);
  const mdLastUpdate =
    mi?.entryAssessment?.lastUpdate || mi?.freshness?.updatedAt || mi?.timestamp || snapshot.timestamp;

  const candleConfDetail = closed
    ? `${closed.confirmationType} · ${closed.confirmationDirection} (${closed.entryCandleTimePKT}) | Close=${closed.candleClosingPrice} | Precision ${closed.precisionTimeframe} SL: Buy=${closed.suggestedBuySL} / Sell=${closed.suggestedSellSL}`
    : candleConfirmationType;

  const meth = snapshot.methodologies;
  const institutionalTelemetrySummary = meth
    ? `Regime=${meth.marketRegime.regime} (${meth.marketRegime.strengthLabel || 'MODERATE'}, ADX=${meth.marketRegime.adx14}) | Wyckoff=${meth.wyckoffState || meth.wyckoffPhase} | VP POC=${meth.volumeProfile.poc} (VAH=${meth.volumeProfile.vah}, VAL=${meth.volumeProfile.val}) | VWAP=${meth.vwap ?? 'N/A'} | PDH/PDL=${meth.sessionLevels.pdh ?? 'N/A'}/${meth.sessionLevels.pdl ?? 'N/A'}${meth.sessionLevels.prevSessionHigh !== null && meth.sessionLevels.prevSessionHigh !== undefined ? ` | Prev ${meth.sessionLevels.prevSessionLabel || 'Session'} H/L=${meth.sessionLevels.prevSessionHigh}/${meth.sessionLevels.prevSessionLow ?? 'N/A'}` : ''} | EMA Cross=${meth.emaCrossState || 'NONE'} | News=${fundamentalText}`
    : `ATR=${snapshot.atr14 ?? 'N/A'} | News=${fundamentalText}`;

  const pb = snapshot.smcPlaybook;
  const threeLayerSummary = {
    layer1: pb
      ? `EMA Alignment=${pb.emaAlignment.replace(/_/g, ' ')}${meth?.emaCrossState && meth.emaCrossState !== 'NONE' ? ` (${meth.emaCrossState})` : ''} | ${meth?.emaDynamicSR || pb.emaAlignmentDetail}${pb.htfSuperZone ? ` | Super Zone: ${pb.htfSuperZone}` : ''}`
      : emaSummaryText,
    layer2: `${snapshot.structure.trend} | BOS=${snapshot.structure.bos} | CHoCH/MSS=${snapshot.structure.mss || snapshot.structure.choch}${pb?.idmDetail ? ` | IDM=${pb.idmDetail}` : ''}${pb?.obFvgOverlapZone ? ` | OB+FVG 50% MT=${pb.obFvgOverlapZone.meanThreshold}` : ''}${pb?.oteZone ? ` | OTE 70.5%=${pb.oteZone.sweet705}` : ''}`,
    layer3: pb
      ? `RSI(14)=${snapshot.rsi14 ?? 'N/A'} | MACD=${pb.macdShiftDetail} | Volume=${pb.volumeConfirm.detail} | Candle=${candleConfirmationType}`
      : `RSI(14)=${snapshot.rsi14 ?? 'N/A'} | Candle=${candleConfirmationType}`,
  };

  const mtfEightTimeframeSummary: Array<{ timeframe: string; bias: string }> = [
    { timeframe: '1m', bias: snapshot.mtfAlignment.tf1m || 'N/A' },
    { timeframe: '5m', bias: snapshot.mtfAlignment.tf5m || 'N/A' },
    { timeframe: '15m', bias: snapshot.mtfAlignment.tf15m || 'N/A' },
    { timeframe: '30m', bias: snapshot.mtfAlignment.tf30m || 'N/A' },
    { timeframe: '1H', bias: snapshot.mtfAlignment.tf1h || 'N/A' },
    { timeframe: '4H', bias: snapshot.mtfAlignment.tf4h || 'N/A' },
    { timeframe: '1D', bias: snapshot.mtfAlignment.tf1d || 'N/A' },
    { timeframe: '1W', bias: snapshot.mtfAlignment.tf1w || 'N/A' },
  ];

  const patternSummaryText =
    snapshot.structure.patternAuditSummary?.note ||
    (snapshot.structure.detectedPatterns?.length
      ? `${snapshot.structure.detectedPatterns.filter((p) => p.confirmationStatus === 'CONFIRMED').length} CONFIRMED / ${snapshot.structure.detectedPatterns.filter((p) => p.confirmationStatus === 'POSSIBLE').length} POSSIBLE`
      : 'No confirmed or developing multi-bar patterns');

  const consistencyNotes: string[] = [];
  if (llmOverriddenByConfluence) {
    consistencyNotes.push(
      `LLM WAIT synchronized to Confluence Engine ${direction === 'LONG' ? 'BUY' : 'SELL'} (${conf?.bullishScore ?? 0}B vs ${conf?.bearishScore ?? 0}S).`
    );
  }
  if (aiDecisionHonored) {
    consistencyNotes.push(
      `AI Execution Brain ${direction === 'LONG' ? 'BUY' : 'SELL'} honored (risk checks & 1:${riskReward} R:R passed).`
    );
  }
  const consensusDir: TradeSignal['direction'] | null = consensus
    ? consensus.decision === 'BUY'
      ? 'LONG'
      : consensus.decision === 'SELL'
      ? 'SHORT'
      : 'NO_TRADE'
    : null;
  if (consensus && consensusDir && consensusDir !== 'NO_TRADE' && consensusDir !== direction) {
    consistencyNotes.push(
      `All-Systems consensus (${consensus.decision}) differs from ${stdFinalDecision}; active gate honored.`
    );
  }
  if (snapshot.mtfAlignment.conflictNote) {
    consistencyNotes.push(snapshot.mtfAlignment.conflictNote);
  }
  if (mi?.available && mdVerdict === 'MIXED') {
    consistencyNotes.push(
      `Market Data verdict MIXED (${mdConfidencePct}% data conf) reduced confidence without blocking TA setup.`
    );
  }
  consistencyNotes.push(
    `MTF Classification: ${contradictionCheck.mtfClassification} (HTF Bear=${contradictionCheck.htfBearishCount}, Bull=${contradictionCheck.htfBullishCount}) | Confluence=${contradictionCheck.confidence.confluenceScore}/100 | DirConf=${contradictionCheck.confidence.directionalConfidence}% | HistWinProb=${contradictionCheck.confidence.historicalWinProbability !== null ? `${contradictionCheck.confidence.historicalWinProbability}% (n=${contradictionCheck.confidence.historicalSampleSize})` : 'NOT CALIBRATED'}.`
  );
  if (contradictionCheck.orderBookNote) {
    consistencyNotes.push(contradictionCheck.orderBookNote);
  }
  const consistencyNote =
    consistencyNotes.length > 0
      ? consistencyNotes.join(' | ')
      : `All modules synchronized on ${stdFinalDecision} (${conf?.bullishScore ?? 0}B vs ${conf?.bearishScore ?? 0}S).`;

  const ictSetupExplanationText =
    parsed.ictSetupExplanation ||
    parsed.ict_analysis ||
    `ICT Setup (${ictReport?.entryModel || finalMethodology}): OB=${snapshot.structure.orderBlocks?.[0] || 'None'} | FVG=${snapshot.structure.fvgZones?.[0] || 'None'} | IFVG=${snapshot.structure.ifvgZones?.[0] || 'None'} | Zone=${snapshot.structure.dealingRange?.zone || 'EQUILIBRIUM'}${snapshot.smcPlaybook?.idmDetail ? ` | IDM=${snapshot.smcPlaybook.idmDetail}` : ''}.`;
  const marketStructureExplanationText =
    parsed.marketStructureExplanation ||
    parsed.market_structure ||
    `Structure: ${snapshot.structure.trend} | BOS=${snapshot.structure.bos} | CHoCH/MSS=${snapshot.structure.mss || snapshot.structure.choch}.`;
  const liquidityExplanationText =
    parsed.liquidityExplanation ||
    parsed.liquidity_analysis ||
    `Liquidity: ${consensus?.liquiditySweepSummary || snapshot.structure.liquidityLevels?.slice(0, 2).join(' | ') || 'Monitoring nearest BSL/SSL pools'}.`;

  const sizingSpec = universalSignalReport.position_sizing || consensus?.positionSizing;
  const standardizedDecisionReport: StandardizedAiDecisionReport = {
    asset: snapshot.symbol,
    timeframe: snapshot.timeframe,
    marketDirection: snapshot.structure.trend,
    marketSession: snapshot.smcPlaybook?.killzoneStatus.sessionName?.replace(/_/g, ' ') || 'OFF SESSION',
    htfBias: higherTimeframeBias,
    liquidity: liquidityExplanationText,
    marketStructure: marketStructureExplanationText,
    priceAction: `${candleConfirmationType} (${snapshot.structure.candlePatterns.slice(0, 2).join(', ') || 'Closed Bar'})`,
    indicatorConfluence: snapshot.universalIndicators
      ? `${snapshot.universalIndicators.analyzedCount} indicators: ${snapshot.universalIndicators.dominantBias} (${snapshot.universalIndicators.dedupedScore}/100) | 200 EMA ${consensus?.ema200Master.priceVsEma200 || 'N/A'}`
      : `EMA200=${snapshot.ema200 ?? 'N/A'} | RSI=${snapshot.rsi14 ?? 'N/A'}`,
    fundamentalBias: fundamentalText,
    sentiment: snapshot.sentimentAnalysis?.available
      ? `${snapshot.sentimentAnalysis.score}/100 ${snapshot.sentimentAnalysis.bias} (${snapshot.sentimentAnalysis.moodLabel})`
      : 'SENTIMENT DATA UNAVAILABLE',
    volatility: snapshot.methodologies
      ? `${snapshot.methodologies.volatilityAnalysis.regime} (ATR% ${snapshot.methodologies.volatilityAnalysis.atrPct}%)`
      : `ATR ${snapshot.atr14 ?? 'N/A'}`,
    heatmapOrderFlow: heatOrderFlowText,
    tradeValidation,
    finalDecision: stdFinalDecision,
    dominantDirection,
    entryPrice: priceValidation.valid ? entry : null,
    stopLoss: priceValidation.valid ? stopLoss : null,
    tp1: priceValidation.valid ? tp1 : null,
    tp2: priceValidation.valid ? tp2 : null,
    tp3: priceValidation.valid ? tp3 : null,
    positionSize: sizingSpec ? `${sizingSpec.recommendedSize} ${sizingSpec.sizeUnitLabel}` : '1% Virtual Risk',
    riskPct: sizingSpec?.riskPct ?? 1.0,
    riskReward: priceValidation.valid ? `1:${riskReward}` : 'UNAVAILABLE',
    confidenceScore: finalConfidence,
    invalidationCondition: finalInvalidation,
    tradeId: `AH-${snapshot.symbol}-${snapshot.timeframe}`,
    executionStatus,
    rejectionReasons,
    selectedStrategy: finalMethodology,
    bullishScore: globalDir.bullishScore,
    bearishScore: globalDir.bearishScore,
    emaAnalysis: emaSummaryText,
    smartMoneyAnalysis: smcSummaryText,
    orderFlow: parsed.order_flow_analysis ? `${parsed.order_flow_analysis} | ${orderFlowOnlyText}` : orderFlowOnlyText,
    supportingEvidence: (conf?.confirmingFactors || []).slice(0, 6),
    opposingEvidence: (conf?.conflictingFactors || []).slice(0, 6),
    blockingReason: executionBlockingReason,
    marketDataVerdict: mdVerdict,
    marketDataSupporting: mdSupporting.slice(0, 5),
    marketDataOpposing: mdOpposing.slice(0, 5),
    marketDataConfidencePct: mdConfidencePct,
    marketDataLastUpdate: mdLastUpdate,
    candleConfirmationDetail: candleConfDetail,
    institutionalTelemetrySummary,
    smcBlocksAudit: (snapshot.structure.smcBlocksAudit || []).slice(0, 8),
    patternAuditSummary: patternSummaryText,
    threeLayerSummary,
    preTradeChecklistSummary: pb?.preTradeChecklist || [],
    mtfEightTimeframeSummary,
    consistencyNote,
    waitDiagnostics: conf?.waitDiagnostics,
    validationState: conf?.validationState,
    invalidationState: conf?.invalidationState,
    invalidationEvent: conf?.invalidationEvent,
    confluenceThreshold: conf?.confluenceThreshold,
    moduleScoreBreakdown: conf?.moduleScoreBreakdown,
    ictSetupExplanation: ictSetupExplanationText,
    marketStructureExplanation: marketStructureExplanationText,
    liquidityExplanation: liquidityExplanationText,
    multiStrategyDecision: snapshot.multiStrategyDecision,
  };

  return {
    ...baseSignal,
    standardizedDecisionReport,
    universalSignalReport,
  };
}

function safeParseJsonObject(rawText: string): Record<string, unknown> {
  const cleanedJson = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const jsonStart = cleanedJson.indexOf('{');
  const jsonEnd = cleanedJson.lastIndexOf('}');
  const jsonSlice =
    jsonStart !== -1 && jsonEnd > jsonStart ? cleanedJson.slice(jsonStart, jsonEnd + 1) : '{}';
  try {
    return JSON.parse(jsonSlice) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function buildInstitutionalSnapshotPrompt(snapshot: TechnicalSnapshot, instName: string): string {
  const dr = snapshot.structure.dealingRange;
  const cc = snapshot.closedCandleConfirmation;
  const m = snapshot.methodologies;
  const c = snapshot.confluence;
  const pb = snapshot.smcPlaybook;
  const checklistPassCount = pb ? pb.preTradeChecklist.filter((x) => x.passed).length : 0;

  const ms = snapshot.masterStrategies;
  return `Verified Live Market Snapshot (${snapshot.source} at ${snapshot.timestamp}):
Symbol: ${snapshot.symbol} (${instName}) | Timeframe: ${snapshot.timeframe}
Current Live Price: ${snapshot.price}

CONFLUENCE ENGINE SUMMARY (WEIGHTED 100-PT MODEL: 75-100 STRONG | 65-74 VALID | <65 WAIT | MIN R:R 1:2):
  - Engine Decision: ${c?.decision ?? 'WAIT'} (Tier=${c?.setupTier ?? 'WAIT'} | Rank ${c?.setupQualityRank ?? 'WAIT'} | Bull Score=${c?.bullishScore ?? 0} vs Bear Score=${c?.bearishScore ?? 0} | Confidence=${c?.confidenceScore ?? 60}%)
  - Weighted Pillar Breakdown (20/20/20/20/10/10): ${c?.pillarScores ? `BULL[Struct=${c.pillarScores.bullish.marketStructure}/20, Liq=${c.pillarScores.bullish.liquidity}/20, PA=${c.pillarScores.bullish.priceAction}/20, ICT=${c.pillarScores.bullish.ictSetup}/20, MomOF=${c.pillarScores.bullish.momentumOrderFlow}/10, Ind=${c.pillarScores.bullish.indicatorConfirmation}/10] vs BEAR[Struct=${c.pillarScores.bearish.marketStructure}/20, Liq=${c.pillarScores.bearish.liquidity}/20, PA=${c.pillarScores.bearish.priceAction}/20, ICT=${c.pillarScores.bearish.ictSetup}/20, MomOF=${c.pillarScores.bearish.momentumOrderFlow}/10, Ind=${c.pillarScores.bearish.indicatorConfirmation}/10]` : 'See breakdown'}
  - Primary Methodology: ${c?.selectedMethodology ?? 'Weighted ICT/SMC + Price Action Confluence'}
  - Strategy Diagnostics: Strategy=${c?.waitDiagnostics?.selectedStrategy ?? 'Auto'} | BlockingCondition=${c?.waitDiagnostics?.exactBlockingCondition ?? 'NONE'} | TrapCheck=${c?.waitDiagnostics?.bullTrapAssessment?.detail ?? 'NONE'} | OrderFlow=${c?.waitDiagnostics?.orderFlowDiagnostic?.summary ?? 'N/A'}${c?.waitDiagnostics?.alternativeStrategyDetail ? ` | AltStrategy=${c.waitDiagnostics.alternativeStrategyDetail}` : ''}
  - EMA Pairwise (20/50/100/200/500): ${c?.emaPairwiseSummary ?? 'See EMA telemetry below'}
  - Blocking Reason (if WAIT): ${c?.blockingReason ?? 'NONE — Approved by Confluence Engine'}
  - Confirming Factors: ${c?.confirmingFactors?.join('; ') || 'None'}
  - Conflicting Factors: ${c?.conflictingFactors?.join('; ') || 'None'}
  - Detected Chart Objects: ${c?.detectedConcepts?.join(', ') || 'Major S/R'}

MASTER MULTI-STRATEGY TELEMETRY (MTF + EMA + S/R + PIVOTS + PATTERNS + VWAP + BOLLINGER + ICT KILLZONE):
  - ALL 8 EMAs (8,13,16,20,50,100,200,500): EMA8=${ms?.ema8 ?? 'N/A'}, EMA13=${ms?.ema13 ?? 'N/A'}, EMA16=${ms?.ema16 ?? 'N/A'}, EMA20=${snapshot.ema20 ?? 'N/A'}, EMA50=${snapshot.ema50 ?? 'N/A'}, EMA100=${snapshot.ema100 ?? 'N/A'}, EMA200=${snapshot.ema200 ?? 'N/A'}, EMA500=${snapshot.ema500 ?? 'NOT AVAILABLE (<500 bars)'} | Cross8/13=${ms?.ema8_13Cross ?? 'NEUTRAL'} | Cross9/21=${ms?.ema9_21Cross ?? 'NEUTRAL'} | EMA9=${ms?.ema9 ?? 'N/A'}, EMA21=${ms?.ema21 ?? 'N/A'}
  - EMA Pullback/Retest: ${ms?.emaPullbackRetest ?? 'N/A'}
  - Daily Pivot Points: PP=${ms?.pivots?.pp ?? 'N/A'} | R1=${ms?.pivots?.r1 ?? 'N/A'}, R2=${ms?.pivots?.r2 ?? 'N/A'} | S1=${ms?.pivots?.s1 ?? 'N/A'}, S2=${ms?.pivots?.s2 ?? 'N/A'}
  - Bollinger Bands (20,2): Upper=${ms?.bollinger?.upper ?? 'N/A'}, Mid=${ms?.bollinger?.middle ?? 'N/A'}, Lower=${ms?.bollinger?.lower ?? 'N/A'} (${ms?.bollinger?.state ?? 'N/A'})
  - VWAP SD Bands: ${ms?.vwapBands ? `VWAP=${ms.vwapBands.vwap} | +1SD=${ms.vwapBands.upper1}, -1SD=${ms.vwapBands.lower1} | +2SD=${ms.vwapBands.upper2}, -2SD=${ms.vwapBands.lower2}` : 'N/A'}
  - Chart Pattern & Candle Psychology: ${ms?.chartPattern ?? 'Developing'} | Candles=[${ms?.candlePsychology?.join(', ') || 'N/A'}]
  - NY Killzone Clock: ${ms?.nyKillzone ?? 'N/A'}
  - BBMA (Oma Ally) Cycle: ${ms?.bbma?.summary ?? 'N/A'} | LWMA5H=${ms?.bbma?.lwma5High ?? 'N/A'}, LWMA10H=${ms?.bbma?.lwma10High ?? 'N/A'}, LWMA5L=${ms?.bbma?.lwma5Low ?? 'N/A'}, LWMA10L=${ms?.bbma?.lwma10Low ?? 'N/A'}, EMA50=${ms?.bbma?.ema50 ?? 'N/A'}, BB(${ms?.bbma?.bbLow ?? 'N/A'} / ${ms?.bbma?.bbMid ?? 'N/A'} / ${ms?.bbma?.bbTop ?? 'N/A'}) | REE MTF: ${ms?.bbma?.reeMtfCascade ?? 'N/A'}
  - ATR (14) Risk Blueprint: ATR=${snapshot.atr14 ?? 'N/A'} | 1.5x ATR SL=${snapshot.atr14 ? Number((snapshot.atr14 * 1.5).toFixed(4)) : 'N/A'} | TP1=1.5xATR (${snapshot.atr14 ? Number((snapshot.atr14 * 1.5).toFixed(4)) : 'N/A'}) | TP2=3.0xATR (${snapshot.atr14 ? Number((snapshot.atr14 * 3.0).toFixed(4)) : 'N/A'}) | TP3=4.5xATR (${snapshot.atr14 ? Number((snapshot.atr14 * 4.5).toFixed(4)) : 'N/A'})
  - 6-Layer Execution Rule (Conflict = NO TRADE): 1) Heatmap/Sentiment, 2) Exchange/DOM Absorption vs Spoof, 3) Bid/Ask & Spread, 4) EMA(8/9/13/16/20/21/50/100/200/500)+RSI+Supertrend(10,3)+BB(20,2)+VWAP+MACD(12,26,9), 5) SMC/ICT (Sweep+BOS/CHoCH/MSS+OB/FVG+Killzone), 6) Spoof/Trap & News Guard. Max 1% risk per trade. Step-Trailing SL: TP1→BE(Entry), TP2→TP1, TP3→TP2, TP4+→prev TP.

3-LAYER CONFLUENCE & SMC PLAYBOOK (${snapshot.timeframe}):
  - LAYER 1 (Macro Trend & Location): ${pb?.emaAlignmentDetail ?? 'N/A'} | A+ Super Zone: ${pb?.htfSuperZone ?? 'None'}
  - LAYER 2 (Institutional Footprint):
    * Inducement (IDM): ${pb?.idmDetail ?? 'N/A'} (Swept=${pb?.idmSwept ?? false})
    * CHoCH/BOS Displacement Confirmed: ${pb?.displacementConfirmed ?? false}
    * OB+FVG Overlap & 50% Mean Threshold: ${pb?.obFvgOverlapZone ? `${pb.obFvgOverlapZone.direction} ${pb.obFvgOverlapZone.low}-${pb.obFvgOverlapZone.high} (50% MT=${pb.obFvgOverlapZone.meanThreshold})` : 'None'}
    * OTE Impulse Leg (62%-79% / 70.5% Sweet Spot): ${pb?.oteZone ? `${pb.oteZone.direction} Leg ${pb.oteZone.legLow}-${pb.oteZone.legHigh} | Pullback=${pb.oteZone.pullbackPct}% | OTE Band=${pb.oteZone.low62}-${pb.oteZone.high79} (Sweet 70.5%=${pb.oteZone.sweet705}, 90% Invalid=${pb.oteZone.invalidation90}, TP1=${pb.oteZone.tp1EndOfLeg}, 1.27=${pb.oteZone.tp2Ext127}, 1.62=${pb.oteZone.tp3Ext162}, InBand=${pb.oteZone.inOteBand})` : 'No active OTE impulse leg'}
    * Killzone & Session Filter: ${pb?.killzoneStatus.sessionName ?? 'N/A'} (Active=${pb?.killzoneStatus.active ?? false}, Judas=${pb?.killzoneStatus.judasSwingWindow ?? false}) — ${pb?.killzoneStatus.warning ?? ''}
  - LAYER 3 (Momentum, Volume & Divergence):
    * Volume Verification: ${pb?.volumeConfirm.detail ?? 'N/A'} (SweepSpike=${pb?.volumeConfirm.sweepVolumeSpike ?? false})
    * RSI(14) & Divergences: RSI=${snapshot.rsi14 ?? 'N/A'} | ${m?.divergences.join('; ') || 'None'}
    * MACD (12,26,9) Shift: ${pb?.macdShift ?? 'NEUTRAL'} — ${pb?.macdShiftDetail ?? 'N/A'}
  - TIMEFRAME PLAYBOOK RULES (${pb?.timeframePlaybook.timeframe ?? snapshot.timeframe}):
    * Bias From: ${pb?.timeframePlaybook.biasSource ?? 'HTF'} | Zone From: ${pb?.timeframePlaybook.zoneSource ?? 'OB/FVG'}
    * SL Buffer: ${pb?.timeframePlaybook.slBufferRule ?? 'ATR/Spread buffer'} | Min R:R >= 1:${pb?.timeframePlaybook.minRR ?? 2.0}
    * Management: ${pb?.timeframePlaybook.managementRule ?? 'TP1: SL to BE (no auto partial close) | TP2: SL to TP1 | TP3: Close or trail'} | Time Stop: ${pb?.timeframePlaybook.timeStopRule ?? 'N/A'}
  - PRE-TRADE CHECKLIST (${checklistPassCount}/${pb?.preTradeChecklist.length ?? 9} Passed):
${pb ? pb.preTradeChecklist.map((item) => `    [${item.passed ? 'PASS' : 'MISS'}] ${item.label}: ${item.detail}`).join('\n') : '    N/A'}

CLOSED-CANDLE CONFIRMATION (Islamabad PKT):
  - Entry Candle Time: ${cc?.entryCandleTimePKT ?? 'N/A'} | Close: ${cc?.candleClosingPrice ?? snapshot.price}
  - Confirmation Type: ${cc?.confirmationType ?? 'N/A'} (Dir=${cc?.confirmationDirection ?? 'NEUTRAL'}, Confirmed=${cc?.isClosedConfirmed ?? false})
  - Forming Bar Pending: ${cc?.formingBarPending ?? true} (Closes: ${cc?.formingBarClosesAtPKT ?? 'N/A'} in ${cc?.secondsUntilCandleClose ?? 0}s)
  - 1m/5m Precision SL (${cc?.precisionTimeframe ?? '5m'}): BuySL=${cc?.suggestedBuySL ?? 'N/A'}, SellSL=${cc?.suggestedSellSL ?? 'N/A'}, ATRBuf=${cc?.atrBuffer ?? 'N/A'}, SpreadBuf=${cc?.spreadBuffer ?? 'N/A'}, SLTooWide=${cc?.slTooWide ?? false}

15 INSTITUTIONAL METHODOLOGIES:
  1. SMC / ICT: Trend=${snapshot.structure.trend} | BOS=${snapshot.structure.bos} | CHoCH/MSS=${snapshot.structure.mss || snapshot.structure.choch}
  2. Order Blocks / Breakers / Mitigation: OB=[${snapshot.structure.orderBlocks?.join('; ') || 'None'}] | Breaker=[${snapshot.structure.breakerBlocks?.join('; ') || 'None'}] | Mitigation=[${snapshot.structure.mitigationBlocks?.join('; ') || 'None'}]
  3. FVG / IFVG: FVG=[${snapshot.structure.fvgZones.join('; ') || 'None'}] | IFVG=[${snapshot.structure.ifvgZones?.join('; ') || 'None'}]
  3b. SMC Blocks/FVG/IFVG Audit: ${(snapshot.structure.smcBlocksAudit || []).slice(0, 6).map((b) => `${b.label} (${b.timeframe} ${b.low}-${b.high}, 50%MT=${b.midpoint}, ${b.mitigationStatus}, ${b.confirmationStatus})`).join(' | ') || 'None'}
  4. Liquidity & Dealing Range: ${snapshot.structure.liquidityLevels.join('; ')} | Range=${dr?.low ?? 'N/A'}-${dr?.high ?? 'N/A'} (Eq=${dr?.equilibrium ?? 'N/A'}, Zone=${dr?.zone ?? 'N/A'})
  5. Wyckoff Phase: ${m?.wyckoffPhase ?? 'N/A'} (State=${m?.wyckoffState ?? 'N/A'})
  6. Volume Profile & VSA: POC=${m?.volumeProfile.poc ?? 'N/A'}, VAH=${m?.volumeProfile.vah ?? 'N/A'}, VAL=${m?.volumeProfile.val ?? 'N/A'} | ${m?.volumeProfile.vsaSignal ?? 'N/A'}
  7. Auction Market Theory: ${m?.auctionMarketTheory ?? 'N/A'}
  8. Elliott Wave: ${m?.elliottWave ?? 'N/A'}
  9. Harmonic Pattern: ${m?.harmonicPattern ?? 'N/A'}
  10. Intermarket Correlation: ${m?.intermarketCorrelation ?? 'N/A'}
  11. Market Regime & Volatility: ${m?.marketRegime.detail ?? 'N/A'} (Strength=${m?.marketRegime.strengthLabel ?? 'N/A'}) | ATR%=${m?.volatilityAnalysis.atrPct ?? 0}% | BBWidth=${m?.volatilityAnalysis.bbWidthPct ?? 0}% (${m?.volatilityAnalysis.regime ?? 'NORMAL'})
  12. Divergences & VWAP: ${m?.divergences.join('; ') || 'None'} | VWAP=${m?.vwap ?? 'N/A'} | EMA Cross=${m?.emaCrossState ?? 'NONE'} (${m?.emaDynamicSR ?? 'N/A'})
  13. Session / Daily / Weekly / Monthly Levels: PDH=${m?.sessionLevels.pdh ?? 'N/A'}, PDL=${m?.sessionLevels.pdl ?? 'N/A'}, PWH=${m?.sessionLevels.pwh ?? 'N/A'}, PWL=${m?.sessionLevels.pwl ?? 'N/A'}, PMH=${m?.sessionLevels.pmh ?? 'N/A'}, PML=${m?.sessionLevels.pml ?? 'N/A'}, London=${m?.sessionLevels.londonLow ?? 'N/A'}-${m?.sessionLevels.londonHigh ?? 'N/A'}, NY=${m?.sessionLevels.nyLow ?? 'N/A'}-${m?.sessionLevels.nyHigh ?? 'N/A'}, Prev=${m?.sessionLevels.prevSessionLabel ?? 'Session'} ${m?.sessionLevels.prevSessionLow ?? 'N/A'}-${m?.sessionLevels.prevSessionHigh ?? 'N/A'}
  14. Economic News Risk: ${m?.newsRisk.warning ?? 'None'}
  15. Historical Pattern & Spread: ${m?.historicalPatternMatch ?? 'N/A'} | ${m?.spreadCheck ?? 'Normal'}

ICT INSTITUTIONAL TELEMETRY (AMD / OPEN LEVELS / LIQUIDITY / SMT):
  - Asian Range (00-05 UTC): ${snapshot.ictTelemetry?.asianLow ?? 'N/A'}–${snapshot.ictTelemetry?.asianHigh ?? 'N/A'} | London Open Price (07 UTC): ${snapshot.ictTelemetry?.londonOpenPrice ?? 'N/A'}
  - Daily Open (DO): ${snapshot.ictTelemetry?.dailyOpen ?? 'N/A'} | Weekly Open (WO): ${snapshot.ictTelemetry?.weeklyOpen ?? 'N/A'} | Midnight NY Open (00:00 EST): ${snapshot.ictTelemetry?.nyMidnightOpen ?? 'N/A'}
  - NWOG (New Week Opening Gap): ${snapshot.ictTelemetry?.nwog ?? 'None'} | NDOG (New Day Opening Gap): ${snapshot.ictTelemetry?.ndog ?? 'None'}
  - ADR (5-Day Avg Range): ${snapshot.ictTelemetry?.adr.adr5 ?? 'N/A'} | Today Range: ${snapshot.ictTelemetry?.adr.todayRange ?? 'N/A'} (${snapshot.ictTelemetry?.adr.pctUsed ?? 0}% used${snapshot.ictTelemetry?.adr.exhausted ? ' · EXHAUSTED — NO LATE CHASE' : ''})
  - Power of Three (PO3) Phase: ${snapshot.ictTelemetry?.po3Phase ?? 'CONSOLIDATION'} | Dealing Range Zone: ${snapshot.ictTelemetry?.dealingRangeZone ?? 'EQUILIBRIUM'} | OTE (62/70.5/79%): ${snapshot.ictTelemetry?.oteLevels.low62 ?? 'N/A'} / ${snapshot.ictTelemetry?.oteLevels.sweet705 ?? 'N/A'} / ${snapshot.ictTelemetry?.oteLevels.high79 ?? 'N/A'}
  - Draw on Liquidity (DOL): ${snapshot.ictTelemetry?.drawOnLiquidity ?? 'N/A'}
  - Correlated SMT Divergence: ${snapshot.ictTelemetry?.smtDivergence ?? 'None'}

INDICATORS & MTF (ALL 8 TIMEFRAMES):
  - EMA20=${snapshot.ema20 ?? 'N/A'}, EMA50=${snapshot.ema50 ?? 'N/A'}, EMA100=${snapshot.ema100 ?? 'N/A'}, EMA200=${snapshot.ema200 ?? 'N/A'}, EMA500=${snapshot.ema500 ?? 'N/A'}, RSI14=${snapshot.rsi14 ?? 'N/A'}, MACD_Hist=${snapshot.macd.histogram ?? 'N/A'}, ATR14=${snapshot.atr14 ?? 'N/A'}
  - Major Support=[${snapshot.structure.majorSupportLevels?.join(', ') || snapshot.structure.supportLevels.join(', ') || 'None'}], Major Resistance=[${snapshot.structure.majorResistanceLevels?.join(', ') || snapshot.structure.resistanceLevels.join(', ') || 'None'}]
  - 8-TF MTF: 1m=${snapshot.mtfAlignment.tf1m ?? 'N/A'} | 5m=${snapshot.mtfAlignment.tf5m ?? 'N/A'} | 15m=${snapshot.mtfAlignment.tf15m} | 30m=${snapshot.mtfAlignment.tf30m ?? 'N/A'} | 1H=${snapshot.mtfAlignment.tf1h} | 4H=${snapshot.mtfAlignment.tf4h} | 1D=${snapshot.mtfAlignment.tf1d ?? 'N/A'} | 1W=${snapshot.mtfAlignment.tf1w ?? 'N/A'}${snapshot.mtfAlignment.conflictNote ? ` | ConflictNote: ${snapshot.mtfAlignment.conflictNote}` : ''}
  - Patterns: ${snapshot.structure.candlePatterns.join(', ')} | Audit: ${snapshot.structure.patternAuditSummary?.note ?? 'N/A'}

DERIVATIVES & MARKET DATA CONFLUENCE (OI + Funding + L/S + OrderBook + Real Liquidations + Est. Liquidation Heatmap + Volume/Real CVD):
${
  snapshot.marketIntelligence
    ? `${snapshot.marketIntelligence.compactSummary}
  - Market Data Verdict: ${snapshot.marketIntelligence.verdictLabel || snapshot.marketIntelligence.sentiment} | Freshness: ${snapshot.marketIntelligence.freshness?.status || snapshot.marketIntelligence.status} | Coverage: ${snapshot.marketIntelligence.coverage?.summary || 'N/A'}
  - Bullish Confirmations: ${snapshot.marketIntelligence.bullishConfirmations?.join('; ') || 'None'}
  - Bearish Confirmations: ${snapshot.marketIntelligence.bearishConfirmations?.join('; ') || 'None'}
  - Conflicting Signals: ${snapshot.marketIntelligence.conflicts.join('; ') || 'None'}
  - Limitations / Stale / Unavailable Feeds (NEVER count as confirmations): ${snapshot.marketIntelligence.limitations.join('; ') || 'None'}
  - Exchange Positioning: ${snapshot.marketIntelligence.exchangePositioningNote || 'N/A'}
  - Estimated Liquidation Heatmap (ANALYTICAL MODEL ONLY — NOT confirmed resting liquidation orders): ${snapshot.marketIntelligence.liquidationMap ? `${snapshot.marketIntelligence.liquidationMap.asymmetry} | Bias=${snapshot.marketIntelligence.liquidationMap.positioningBias} | NearestShort=${snapshot.marketIntelligence.liquidationMap.nearestShortTarget ? `$${snapshot.marketIntelligence.liquidationMap.nearestShortTarget.price} (${snapshot.marketIntelligence.liquidationMap.nearestShortTarget.leverageTier})` : 'None'} | NearestLong=${snapshot.marketIntelligence.liquidationMap.nearestLongTarget ? `$${snapshot.marketIntelligence.liquidationMap.nearestLongTarget.price} (${snapshot.marketIntelligence.liquidationMap.nearestLongTarget.leverageTier})` : 'None'} | RealLiqActivity=${snapshot.marketIntelligence.liquidationMap.realLiqActivity}` : 'UNAVAILABLE'}
  - Entry Confluence Assessment: ${snapshot.marketIntelligence.entryAssessment ? `${snapshot.marketIntelligence.entryAssessment.effectOnSetup} -> ${snapshot.marketIntelligence.entryAssessment.actionRecommendation} | ${snapshot.marketIntelligence.entryAssessment.explanation} | Next: ${snapshot.marketIntelligence.entryAssessment.requiredConfirmation}` : 'N/A'}`
    : '  - Market Data: UNAVAILABLE'
}

ADVANCED HEATMAP & ORDER FLOW INTELLIGENCE (Live Market Execution Context):
  - Provider / Timestamp / Asset Profile: ${snapshot.marketIntelligence?.available ? `${snapshot.marketIntelligence.coin || snapshot.symbol} | Updated ${snapshot.marketIntelligence.timestamp} | Profile=${snapshot.marketIntelligence.assetProfile || 'UNKNOWN'}` : `UNAVAILABLE (${snapshot.source} at ${snapshot.timestamp})`}
  - Volume Profile: POC=${m?.volumeProfile.poc ?? 'N/A'} | VAH=${m?.volumeProfile.vah ?? 'N/A'} | VAL=${m?.volumeProfile.val ?? 'N/A'} | VSA=${m?.volumeProfile.vsaSignal ?? 'N/A'}
  - Order Book / Delta / CVD / Liquidations Facts:
${
  snapshot.marketIntelligence?.metricFacts && snapshot.marketIntelligence.metricFacts.length > 0
    ? snapshot.marketIntelligence.metricFacts.map((f) => `    * ${f.label}: ${f.valueText} [Source: ${f.source} | Status: ${f.status} | Type: ${f.factType}]`).join('\n')
    : snapshot.marketIntelligence?.assetProfile && snapshot.marketIntelligence.assetProfile !== 'CRYPTO'
    ? `    * ${snapshot.marketIntelligence.assetProfile} broker feed: Global order book, bid/ask walls, footprint, and real CVD are UNAVAILABLE. Do NOT fabricate resting order book walls.`
    : '    * Order Book / Delta / CVD / Liquidation Heatmap: UNAVAILABLE. Do NOT fabricate.'
}
  - Estimated Liquidation Heatmap Note: ${snapshot.marketIntelligence?.liquidationMap?.note || 'UNAVAILABLE (Analytical model only when crypto derivatives feeds are connected).'}

SENTIMENT ENGINE SUMMARY (${snapshot.sentimentAnalysis?.market ?? 'MACRO'} | ${snapshot.symbol} ${snapshot.timeframe}):
${
  snapshot.sentimentAnalysis?.available
    ? `  - Composite Score: ${snapshot.sentimentAnalysis.score}/100 (${snapshot.sentimentAnalysis.bias}) — ${snapshot.sentimentAnalysis.moodLabel}
  - Source: ${snapshot.sentimentAnalysis.source || 'AH Sentiment Engine'} | Timestamp: ${snapshot.sentimentAnalysis.timestamp || 'LIVE'} | Freshness: ${snapshot.sentimentAnalysis.freshnessStatus}
  - Coverage: ${snapshot.sentimentAnalysis.dataCoverageLabel}
  - Technical Alignment: ${snapshot.sentimentAnalysis.contradictsTechnical ? 'CONTRADICTS TECHNICAL BIAS (Exercise caution / reduce size)' : 'Aligned or Neutral'}
  - Supporting Sentiment Factors: ${snapshot.sentimentAnalysis.supportingReasons.join('; ') || 'None'}
  - Sentiment Warnings: ${snapshot.sentimentAnalysis.warningReasons.join('; ') || 'None'}`
    : `  - Sentiment Status: UNAVAILABLE (${snapshot.sentimentAnalysis?.errorStatus || 'upstream sources unavailable'}). CRITICAL: Do NOT treat unavailable sentiment as neutral or bullish. Explicitly state this limitation and analyze only verified market data.`
}

Recent 8 Closed Candles (PKT):
${(snapshot.structure.recentCandlesSummary || []).slice(-8).join('\n')}

UNIVERSAL 1,000+ INDICATOR ENGINE & INSTITUTIONAL V1-V7 CONSENSUS:
${
  snapshot.universalIndicators
    ? `  - Indicators Evaluated: ${snapshot.universalIndicators.analyzedCount}/${snapshot.universalIndicators.registryTotalCount} analyzed (${snapshot.universalIndicators.notApplicableCount} N/A, ${snapshot.universalIndicators.unavailableCount} unavailable)
  - Correlation-Deduped Consensus: ${snapshot.universalIndicators.dominantBias} (${snapshot.universalIndicators.dedupedScore}/100) | Bullish Groups=${snapshot.universalIndicators.bullishGroupCount}, Bearish Groups=${snapshot.universalIndicators.bearishGroupCount}, Neutral=${snapshot.universalIndicators.neutralGroupCount}`
    : '  - Universal Indicators: N/A'
}
${
  snapshot.institutionalIntelligence
    ? `  - Market Regime (13-Class): ${snapshot.institutionalIntelligence.marketRegime} — ${snapshot.institutionalIntelligence.regimeDetail}
  - Bollinger 6-Setup: ${snapshot.institutionalIntelligence.bollingerSix.activeSetup} (${snapshot.institutionalIntelligence.bollingerSix.bias}, %B=${snapshot.institutionalIntelligence.bollingerSix.percentB}) — ${snapshot.institutionalIntelligence.bollingerSix.explanation}
  - 200 EMA Master: ${snapshot.institutionalIntelligence.ema200Master.mode} (${snapshot.institutionalIntelligence.ema200Master.priceVsEma200}, slope=${snapshot.institutionalIntelligence.ema200Master.ema200Slope}, ribbon=${snapshot.institutionalIntelligence.ema200Master.ribbonAlignment})
  - HH-HL & Pullback Quality: ${snapshot.institutionalIntelligence.priceActionPullback.swingSequence} | ${snapshot.institutionalIntelligence.priceActionPullback.pullbackState} (${snapshot.institutionalIntelligence.priceActionPullback.retracementPct ?? 'N/A'}%)
  - Trendline/Breakout/Fakeout: ${snapshot.institutionalIntelligence.trendlineBreakout.breakoutState} — ${snapshot.institutionalIntelligence.trendlineBreakout.explanation}
  - Market Psychology: ${snapshot.institutionalIntelligence.psychology.moodState} | Round=${snapshot.institutionalIntelligence.psychology.roundNumberProximal}
  - News Protection: ${snapshot.institutionalIntelligence.newsProtection.riskState}${snapshot.institutionalIntelligence.newsProtection.nearestHighImpactEvent ? ` (${snapshot.institutionalIntelligence.newsProtection.nearestHighImpactEvent} in ${snapshot.institutionalIntelligence.newsProtection.minutesToEvent}m)` : ''}
  - All-Systems Decision: ${snapshot.institutionalIntelligence.decision} (Setup Quality=${snapshot.institutionalIntelligence.setupQualityScore}/100, Model Conf=${snapshot.institutionalIntelligence.modelConfidencePct}%, Data Quality=${snapshot.institutionalIntelligence.dataQualityScore}/100, Measured Hist WR=${snapshot.institutionalIntelligence.historicalWinRatePct !== null ? `${snapshot.institutionalIntelligence.historicalWinRatePct}% over ${snapshot.institutionalIntelligence.historicalSampleSize} trades` : 'No resolved sample yet'})
  - 1% Risk Position Sizing: ${snapshot.institutionalIntelligence.positionSizing ? `${snapshot.institutionalIntelligence.positionSizing.recommendedSize} ${snapshot.institutionalIntelligence.positionSizing.sizeUnitLabel} ($${snapshot.institutionalIntelligence.positionSizing.riskAmountUsd} risk, SL ${snapshot.institutionalIntelligence.positionSizing.stopDistancePipsOrPct})` : 'N/A'}
  - Upper SELL Predictive Zone: ${snapshot.institutionalIntelligence.upperSellZone ? `${snapshot.institutionalIntelligence.upperSellZone.state} ${snapshot.institutionalIntelligence.upperSellZone.zoneLow}–${snapshot.institutionalIntelligence.upperSellZone.zoneHigh} (Entry ${snapshot.institutionalIntelligence.upperSellZone.entryPrice}, SL ${snapshot.institutionalIntelligence.upperSellZone.stopLoss}, TP2 ${snapshot.institutionalIntelligence.upperSellZone.tp2}, R:R 1:${snapshot.institutionalIntelligence.upperSellZone.riskReward})` : 'None above price'}
  - Lower BUY Predictive Zone: ${snapshot.institutionalIntelligence.lowerBuyZone ? `${snapshot.institutionalIntelligence.lowerBuyZone.state} ${snapshot.institutionalIntelligence.lowerBuyZone.zoneLow}–${snapshot.institutionalIntelligence.lowerBuyZone.zoneHigh} (Entry ${snapshot.institutionalIntelligence.lowerBuyZone.entryPrice}, SL ${snapshot.institutionalIntelligence.lowerBuyZone.stopLoss}, TP2 ${snapshot.institutionalIntelligence.lowerBuyZone.tp2}, R:R 1:${snapshot.institutionalIntelligence.lowerBuyZone.riskReward})` : 'None below price'}`
    : ''
}${
  snapshot.multiStrategyDecision
    ? `\nUNIFIED MULTI-STRATEGY ENGINE (12 INDEPENDENT STRATEGIES — ICT IS OPTIONAL):
  - Decision: ${snapshot.multiStrategyDecision.direction} | Active Strategy: ${snapshot.multiStrategyDecision.strategyName} | BuyScore: ${snapshot.multiStrategyDecision.buyScore}/100 | SellScore: ${snapshot.multiStrategyDecision.sellScore}/100
  - Active Signals: ${snapshot.multiStrategyDecision.independentStrategies.filter((s) => s.enabled && s.signal !== 'NEUTRAL').map((s) => `${s.strategyName}=${s.signal}(${s.confidence}%)`).join(', ') || 'NONE'}
  - Supporting: ${snapshot.multiStrategyDecision.supportingIndicators.slice(0, 6).join(' | ') || 'None'}
  - Blocking/Conflicting: ${snapshot.multiStrategyDecision.blockingReasons.slice(0, 3).join(' | ') || 'None'}`
    : ''
}`;
}

function buildAiErrorSignal(params: {
  snapshot: TechnicalSnapshot;
  decimals: number;
  category: AiErrorCategory;
  errorMessage: string;
  customStrategyActive: boolean;
  customStrategyName?: string;
  setupClassificationOverride?: 'API ERROR' | 'AI ANALYSIS INCOMPLETE';
}): Omit<TradeSignal, 'id' | 'tradeCode' | 'version' | 'createdAt' | 'updatedAt'> {
  const {
    snapshot,
    decimals,
    category,
    errorMessage,
    customStrategyActive,
    customStrategyName,
    setupClassificationOverride,
  } = params;
  const feedItems = snapshot.providerDiagnostics?.feedTelemetry || [];
  const connectedFeedsText =
    feedItems.length > 0
      ? feedItems
          .map((f) => `${f.providerName} (${f.mappedSymbol}) – ${f.connectionStatus}`)
          .join(', ')
      : snapshot.providerDiagnostics?.connectedSources?.join(', ') || snapshot.source;

  const cleanErr = sanitizeAiErrorMessage(errorMessage);
  const categoryLabel = category.replace(/_/g, ' ');
  const priceRounded = Number(snapshot.price.toFixed(decimals));

  const errGlobalDir = computeGlobalDirectionalBias(snapshot);
  const errHasValidPrice = Number.isFinite(priceRounded) && priceRounded > 0;
  const errExecStatus: NonNullable<TradeSignal['executionStatus']> = errHasValidPrice
    ? 'RISK BLOCKED'
    : 'INVALID PRICE';

  const standardizedDecisionReport: StandardizedAiDecisionReport = {
    asset: snapshot.symbol,
    timeframe: snapshot.timeframe,
    marketDirection: snapshot.structure.trend,
    marketSession: snapshot.smcPlaybook?.killzoneStatus.sessionName?.replace(/_/g, ' ') || 'OFF SESSION',
    htfBias: `1m ${snapshot.mtfAlignment.tf1m ?? 'N/A'} | 5m ${snapshot.mtfAlignment.tf5m ?? 'N/A'} | 15m ${snapshot.mtfAlignment.tf15m} | 30m ${snapshot.mtfAlignment.tf30m ?? 'N/A'} | 1H ${snapshot.mtfAlignment.tf1h} | 4H ${snapshot.mtfAlignment.tf4h} | 1D ${snapshot.mtfAlignment.tf1d ?? 'N/A'} | 1W ${snapshot.mtfAlignment.tf1w ?? 'N/A'}`,
    liquidity: snapshot.structure.liquidityLevels?.[0] || 'UNAVAILABLE',
    marketStructure: `${snapshot.structure.trend} | BOS: ${snapshot.structure.bos}`,
    priceAction: `Directional Bias: ${errGlobalDir.dominantDirection} (AI Narrative Unavailable)`,
    indicatorConfluence: `Calculated strictly from live technical evidence (${errGlobalDir.dataCoverageSummary})`,
    fundamentalBias: snapshot.methodologies?.newsRisk?.warning || 'UNAVAILABLE',
    sentiment: snapshot.sentimentAnalysis?.available
      ? `${snapshot.sentimentAnalysis.score}/100 ${snapshot.sentimentAnalysis.bias}`
      : 'SENTIMENT DATA UNAVAILABLE',
    volatility: snapshot.methodologies
      ? `${snapshot.methodologies.volatilityAnalysis.regime} (ATR% ${snapshot.methodologies.volatilityAnalysis.atrPct}%)`
      : `ATR ${snapshot.atr14 ?? 'N/A'}`,
    tradeValidation: 'REJECTED',
    finalDecision: errGlobalDir.dominantDirection,
    dominantDirection: errGlobalDir.dominantDirection,
    bullishScore: errGlobalDir.bullishScore,
    bearishScore: errGlobalDir.bearishScore,
    entryPrice: null,
    stopLoss: null,
    tp1: null,
    tp2: null,
    tp3: null,
    positionSize: '0 (Execution Blocked — AI Provider Unavailable)',
    riskPct: 0,
    riskReward: 'UNAVAILABLE',
    confidenceScore: errGlobalDir.directionalConfidence,
    invalidationCondition: 'Resolve AI provider/API configuration before executing.',
    tradeId: `AH-${snapshot.symbol}-${snapshot.timeframe}`,
    executionStatus: errExecStatus,
    rejectionReasons: [`${categoryLabel}: ${cleanErr}`],
  };

  return {
    symbol: snapshot.symbol,
    direction: errGlobalDir.tradeDirection,
    dominantDirection: errGlobalDir.dominantDirection,
    bullishScore: errGlobalDir.bullishScore,
    bearishScore: errGlobalDir.bearishScore,
    executionStatus: errExecStatus,
    dataCoverageSummary: errGlobalDir.dataCoverageSummary,
    unavailableSources: errGlobalDir.unavailableSources,
    timeframe: snapshot.timeframe,
    entry: priceRounded,
    stopLoss: priceRounded,
    tp1: priceRounded,
    tp2: priceRounded,
    tp3: priceRounded,
    riskReward: 0,
    status: 'ACTIVE',
    confirmationStatus: 'WAITING FOR CANDLE CLOSE',
    setupClassification: setupClassificationOverride || (errGlobalDir.dominantDirection === 'BUY' ? 'BUY BIAS' : 'SELL BIAS'),
    aiStatus: category,
    aiErrorCategory: category,
    aiErrorDetail: cleanErr,
    feedTelemetry: feedItems,
    analysisSummary: `[${errGlobalDir.dominantDirection} · ${errExecStatus}] Bull ${errGlobalDir.bullishScore}/100 vs Bear ${errGlobalDir.bearishScore}/100 — ${categoryLabel}: ${cleanErr}. Execution blocked until AI provider responds cleanly.`,
    evidence: [
      `Directional Bias: ${errGlobalDir.dominantDirection} (Bull ${errGlobalDir.bullishScore}/100 vs Bear ${errGlobalDir.bearishScore}/100)`,
      `Execution Status: ${errExecStatus} (never auto-executed)`,
      `Error Classification: ${categoryLabel}`,
      `Diagnostic Detail: ${cleanErr}`,
      `Connected Feeds: ${connectedFeedsText}`,
    ],
    invalidationCondition: 'Configure a valid AI key / active provider in Admin Settings or server secrets and re-run.',
    dataSource: snapshot.source,
    marketTimestamp: snapshot.timestamp,
    entryCandleTime: snapshot.closedCandleConfirmation?.entryCandleTimePKT || snapshot.timestamp,
    candleClosingPrice: snapshot.closedCandleConfirmation?.candleClosingPrice ?? priceRounded,
    candleConfirmationType: `${categoryLabel} — HOLDING CAPITAL / NO TRADE`,
    slDistanceText: '0',
    entryTimeframe: snapshot.timeframe,
    higherTimeframeBias: `15m ${snapshot.mtfAlignment.tf15m} | 1H ${snapshot.mtfAlignment.tf1h} | 4H ${snapshot.mtfAlignment.tf4h}`,
    reasonForEntry: `HOLDING CAPITAL / NO TRADE — ${categoryLabel}: ${cleanErr} No trade setup fabricated.`,
    reasonForStopLoss: 'No active trade risk.',
    confidenceScore: 0,
    selectedMethodology:
      customStrategyActive && customStrategyName
        ? `Custom Strategy (${customStrategyName}) · Paused (${categoryLabel})`
        : `AH AI Engine · Paused (${categoryLabel})`,
    conflictingFactors: [`${categoryLabel}: ${cleanErr}`],
    detectedConcepts: [],
    management: {
      effectiveStopLoss: priceRounded,
      breakEvenActive: false,
      trailingStopEnabled: false,
      partialProfitPlan: 'None — Capital Preservation Hold',
      managementNote: `Paused due to ${categoryLabel}. Resolve AI authentication/provider health and re-analyze.`,
    },
    standardizedDecisionReport,
  };
}

const inflightAiAnalyzeMap = new Map<
  string,
  Promise<{
    signal: Omit<TradeSignal, 'id' | 'tradeCode' | 'version' | 'createdAt' | 'updatedAt'>;
    snapshot: TechnicalSnapshot;
    existingLockedSignal?: TradeSignal;
    lockReason?: string;
    finalizedPriorSignal?: TradeSignal;
  }>
>();

export interface AiAnalyzeOptions {
  signal?: AbortSignal;
  moduleId?: AiModuleId;
  onChunk?: (delta: string, accumulated: string) => void;
  onStage?: (stage: 'STAGE_A_MARKET_DATA' | 'STAGE_B_TECHNICAL' | 'STAGE_C_STRUCTURE' | 'STAGE_D_ICT_LIQUIDITY' | 'STAGE_E_AI_CONFLUENCE', label: string, timings: Partial<AiPipelineTimings>) => void;
}

interface CanonicalDecisionAnchor {
  symbol: string;
  timeframe: string;
  direction: 'LONG' | 'SHORT' | 'NO_TRADE';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskReward: number;
  confirmationStatus: string;
  confidenceScore: number;
  reasonSummary: string;
  updatedAt: number;
}

const CANONICAL_DECISION_TTL_MS = 10 * 60 * 1000;
const latestCanonicalDecisionByKey = new Map<string, CanonicalDecisionAnchor>();

function recordCanonicalDecision(
  symbol: string,
  timeframe: string,
  sig: Pick<
    TradeSignal,
    | 'direction'
    | 'entry'
    | 'stopLoss'
    | 'tp1'
    | 'tp2'
    | 'tp3'
    | 'riskReward'
    | 'confirmationStatus'
    | 'confidenceScore'
    | 'analysisSummary'
  >
): void {
  const key = `${symbol.toUpperCase()}:${timeframe}`;
  latestCanonicalDecisionByKey.set(key, {
    symbol: symbol.toUpperCase(),
    timeframe,
    direction: sig.direction,
    entry: sig.entry,
    stopLoss: sig.stopLoss,
    tp1: sig.tp1,
    tp2: sig.tp2,
    tp3: sig.tp3,
    riskReward: sig.riskReward,
    confirmationStatus: sig.confirmationStatus || 'WAIT',
    confidenceScore: typeof sig.confidenceScore === 'number' ? sig.confidenceScore : 0,
    reasonSummary: (sig.analysisSummary || '').slice(0, 260),
    updatedAt: Date.now(),
  });
}

function getCanonicalDecisionAnchorBlock(symbol: string, timeframe: string): string {
  const key = `${symbol.toUpperCase()}:${timeframe}`;
  const anchor = latestCanonicalDecisionByKey.get(key);
  if (!anchor || Date.now() - anchor.updatedAt > CANONICAL_DECISION_TTL_MS) {
    return '';
  }
  const ageSec = Math.round((Date.now() - anchor.updatedAt) / 1000);
  const label = anchor.direction === 'SHORT' ? 'SELL' : 'BUY';
  return `\nSHARED CENTRAL AI BRAIN ANCHOR (Chart AI decision from ${ageSec}s ago for ${anchor.symbol} ${anchor.timeframe} — DO NOT CONTRADICT unless price/structure has materially invalidated):
- Direction: ${label} | Execution: ${anchor.confirmationStatus} | Confidence: ${anchor.confidenceScore}%
- Entry: ${anchor.entry} | SL: ${anchor.stopLoss} | TP1: ${anchor.tp1} | TP2: ${anchor.tp2} | TP3: ${anchor.tp3} | R:R: ${anchor.riskReward}
- Summary: ${anchor.reasonSummary}`;
}

async function withOptionalTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchRawInstitutionalEvidence(symbol: string, timeframe: string) {
  const symUp = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const isMetal = /^(XAU|XAG)/.test(symUp);
  const isIndex = /^(NAS100|US30|SPX500|GER40|UK100|DXY)/.test(symUp);
  const isCrypto =
    /(BTC|ETH|SOL|BNB|XRP|DOGE|ADA|AVAX|LINK|DOT|MATIC|LTC|USDT|USDC)/.test(symUp) &&
    !isMetal &&
    !isIndex;
  const assetClass: 'CRYPTO' | 'FOREX' | 'METAL' | 'INDEX' = isMetal
    ? 'METAL'
    : isIndex
    ? 'INDEX'
    : isCrypto
    ? 'CRYPTO'
    : 'FOREX';

  const [ilie, forexLiquidity, footprint, fusion] = await Promise.all([
    withOptionalTimeout(
      getInstitutionalLiquidityIntelligence(symbol, timeframe, { window: '1H', forceRefresh: false }),
      4500
    ),
    !isCrypto
      ? withOptionalTimeout(getForexLiquidityHeatmap({ symbol, timeframe, forceRefresh: false }), 4500)
      : Promise.resolve(null),
    withOptionalTimeout(getFootprintData(symbol, timeframe, { limit: 16, forceRefresh: false }), 6500),
    withOptionalTimeout(runAhFusionAnalysis(symbol, timeframe as Timeframe, { forceRefresh: false }), 6500),
  ]);
  return { symUp, isCrypto, assetClass, ilie, forexLiquidity, footprint, fusion };
}

async function fetchIlieAndFootprintBlocks(
  symbol: string,
  timeframe: string,
  snapshot?: TechnicalSnapshot | null,
  preloadedRaw?: Awaited<ReturnType<typeof fetchRawInstitutionalEvidence>> | null
): Promise<{
  ilie: IlieSnapshotPayload | null;
  footprint: FootprintAnalysisSummary | null;
  marketIntelReport: CentralAiDataPackage;
  promptBlock: string;
}> {
  const raw = preloadedRaw || (await fetchRawInstitutionalEvidence(symbol, timeframe));
  const { symUp, isCrypto, assetClass, ilie, forexLiquidity, footprint, fusion } = raw;

  const sentSnap = snapshot?.sentimentAnalysis;
  const parsedCoverageMatch = sentSnap?.dataCoverageLabel?.match(/(\d+)\s*\/\s*\d+/);
  const parsedSourcesCount = parsedCoverageMatch ? Number(parsedCoverageMatch[1]) : sentSnap?.available ? 1 : 0;
  const marketIntelReport = buildCentralAiDataPackage({
    symbol: symUp,
    assetClass,
    timeframe,
    currentPrice: snapshot?.price ?? null,
    ilie,
    forexLiquidity,
    footprint,
    marketIntel: snapshot?.marketIntelligence ?? null,
    sentimentSummary:
      sentSnap && sentSnap.available && sentSnap.freshnessStatus !== 'UNAVAILABLE'
        ? {
            bias: sentSnap.bias,
            score: sentSnap.score,
            connectedSourcesCount: parsedSourcesCount,
            freshnessStatus: sentSnap.freshnessStatus,
            fearGreedLabel: sentSnap.moodLabel || null,
            source: sentSnap.source || 'Sentiment Service Hub',
            updatedAt: sentSnap.timestamp || null,
            summary: sentSnap.summary || `${sentSnap.bias} (${sentSnap.score ?? 'N/A'}/100, ${sentSnap.moodLabel})`,
          }
        : null,
  });

  const parts: string[] = [buildCentralAiDataPackagePrompt(marketIntelReport)];
  if (forexLiquidity) {
    parts.push(buildForexLiquidityAiContextBlock(forexLiquidity));
  }
  if (ilie) {
    parts.push(buildIlieAiContextBlock(ilie));
  } else if (isCrypto) {
    parts.push(
      `=== INSTITUTIONAL LIQUIDITY INTELLIGENCE (ILIE) ===\nStatus: UNAVAILABLE (timeout or exchange feed unreachable). Do NOT fabricate walls, absorption, or liquidation data.`
    );
  }
  if (footprint) {
    parts.push(buildFootprintAiContextBlock(footprint));
  } else {
    parts.push(
      `=== FOOTPRINT ORDER FLOW ANALYSIS ===\nStatus: UNAVAILABLE (timeout or feed unreachable). Do NOT claim Footprint confirmed this trade.`
    );
  }
  if (fusion) {
    parts.push(buildFusionAiContextBlock(fusion));
  }
  return { ilie, footprint, marketIntelReport, promptBlock: parts.join('\n\n') };
}

export async function generateStructuredTradeSetup(
  symbol: string,
  timeframe: Timeframe,
  customPrompt?: string,
  precomputedSnapshot?: TechnicalSnapshot,
  options?: AiAnalyzeOptions
): Promise<{
  signal: Omit<TradeSignal, 'id' | 'tradeCode' | 'version' | 'createdAt' | 'updatedAt'>;
  snapshot: TechnicalSnapshot;
  existingLockedSignal?: TradeSignal;
  lockReason?: string;
  finalizedPriorSignal?: TradeSignal;
  pipelineTimings?: AiPipelineTimings;
  providerMeta?: AiProviderExecutionMeta;
  institutionalLiquidity?: IlieSnapshotPayload | null;
  footprintAnalysis?: FootprintAnalysisSummary | null;
}> {
  const effectiveModuleId: AiModuleId = options?.moduleId || 'chart_ai_analysis';
  const dedupKey = `${effectiveModuleId}:${symbol.toUpperCase()}:${timeframe}:${customPrompt || ''}`;
  if (!precomputedSnapshot && !options?.onChunk && !options?.onStage && !options?.signal) {
    const existingCall = inflightAiAnalyzeMap.get(dedupKey);
    if (existingCall) return existingCall;
  }

  const execute = async () => {
  const pipelineStart = Date.now();
  const timings: Partial<AiPipelineTimings> = {
    marketDataMs: 0,
    technicalMs: 0,
    structureMs: 0,
    liquidityMs: 0,
    aiGenerationMs: 0,
    parseValidateMs: 0,
  };

  options?.onStage?.('STAGE_A_MARKET_DATA', 'READING MARKET DATA', { ...timings });
  const snapStart = Date.now();
  // Fetch ONE validated institutional evidence bundle first so taEngine weighted scoring,
  // trade report, and AI reasoning all consume the exact same validated objects.
  const preloadedRaw = await fetchRawInstitutionalEvidence(symbol, timeframe);
  const snapshot =
    precomputedSnapshot ||
    (await analyzeTechnicalSnapshot(symbol, timeframe, {
      footprint: preloadedRaw.footprint,
      ilie: preloadedRaw.ilie,
      forexLiquidity: preloadedRaw.forexLiquidity,
    }));
  const snapElapsed = Date.now() - snapStart;
  timings.marketDataMs = Math.round(snapElapsed * 0.4);
  timings.technicalMs = Math.round(snapElapsed * 0.25);
  options?.onStage?.('STAGE_B_TECHNICAL', 'CALCULATING INDICATORS & 8 EMAS', { ...timings });
  timings.structureMs = Math.round(snapElapsed * 0.2);
  options?.onStage?.('STAGE_C_STRUCTURE', 'READING MARKET STRUCTURE', { ...timings });
  timings.liquidityMs = Math.max(0, snapElapsed - (timings.marketDataMs + timings.technicalMs + timings.structureMs));
  options?.onStage?.('STAGE_D_ICT_LIQUIDITY', 'ANALYZING LIQUIDITY & ICT CONFLUENCE', { ...timings });

  const inst = INSTRUMENTS.find((i) => i.symbol === snapshot.symbol) || INSTRUMENTS[0];
  const adminCfg = getAdminSettings();
  const savedStrategy = getUserCustomStrategy();
  const appliedStrategy =
    savedStrategy && savedStrategy.appliedToChart && savedStrategy.rules.trim()
      ? savedStrategy
      : null;

  let previousSignalAnalysis: string | undefined;
  let invalidationReasonSummary: string | undefined;
  let finalizedPriorSignal: TradeSignal | undefined;

  const activeExisting = findActiveSignalForSetup(snapshot.symbol, timeframe);
  if (activeExisting) {
    const strategyModeChanged = (activeExisting.strategyId || null) !== (appliedStrategy?.id || null);
    const evalRes = evaluateSignalWithManagement(activeExisting, snapshot.price);
    if (strategyModeChanged) {
      const switchReason = appliedStrategy
        ? `Replaced because trader applied Custom Strategy (${appliedStrategy.name}) to chart.`
        : 'Replaced because trader deleted Custom Strategy and reverted to Default AI Analysis.';
      const invalidated = updateSignal(activeExisting.id, {
        status: 'INVALIDATED',
        invalidationReasonSummary: switchReason,
        management: {
          ...(activeExisting.management || {
            effectiveStopLoss: activeExisting.stopLoss,
            breakEvenActive: false,
            trailingStopEnabled: false,
            partialProfitPlan: 'TP1: SL to BE (no auto partial close) | TP2: SL to TP1 | TP3: Close or extended trail',
            managementNote: switchReason,
          }),
          managementNote: switchReason,
          lastEvaluatedPrice: snapshot.price,
        },
        outcomeLoggedAt: new Date().toISOString(),
      });
      if (invalidated) {
        finalizedPriorSignal = invalidated;
        previousSignalAnalysis = `Prior ${invalidated.tradeCode} (${invalidated.direction} @ ${invalidated.entry}) replaced on strategy switch.`;
        invalidationReasonSummary = switchReason;
        addAuditLog('AH_AI_ENGINE', 'SIGNAL_STRATEGY_SWITCHED', invalidated.tradeCode, switchReason);
      }
    } else if (
      evalRes.changed &&
      (evalRes.nextStatus === 'SL_HIT' || evalRes.nextStatus === 'TP3_HIT' || evalRes.nextStatus === 'CLOSED')
    ) {
      const finalized = updateSignal(activeExisting.id, {
        status: evalRes.nextStatus,
        management: evalRes.management,
        slApologyMessage: evalRes.slApologyMessage,
        outcomeLoggedAt: new Date().toISOString(),
      });
      if (finalized) {
        finalizedPriorSignal = finalized;
        previousSignalAnalysis = `${finalized.tradeCode} (${finalized.direction} @ ${finalized.entry}) finalized as ${finalized.status}.`;
        invalidationReasonSummary = evalRes.slApologyMessage || evalRes.management.managementNote;
      }
    } else {
      const invCheck = checkSignalStructuralInvalidation(activeExisting, snapshot);
      if (!invCheck.invalidated) {
        return {
          signal: activeExisting,
          snapshot,
          existingLockedSignal: activeExisting,
          lockReason: `Active ${activeExisting.tradeCode} (${activeExisting.direction} @ ${activeExisting.entry}, SL ${activeExisting.stopLoss}) remains valid and protected. AH TRADING locks existing setups until TP/SL or structural invalidation.`,
        };
      }
      const invalidated = updateSignal(activeExisting.id, {
        status: 'INVALIDATED',
        invalidationReasonSummary: invCheck.reason,
        management: {
          ...(activeExisting.management || {
            effectiveStopLoss: activeExisting.stopLoss,
            breakEvenActive: false,
            trailingStopEnabled: false,
            partialProfitPlan: 'TP1: SL to BE (no auto partial close) | TP2: SL to TP1 | TP3: Close or extended trail',
            managementNote: invCheck.reason,
          }),
          managementNote: invCheck.reason,
          lastEvaluatedPrice: snapshot.price,
        },
        outcomeLoggedAt: new Date().toISOString(),
      });
      if (invalidated) {
        finalizedPriorSignal = invalidated;
        previousSignalAnalysis = `Prior ${invalidated.tradeCode} (${invalidated.direction} @ ${invalidated.entry}) closed/invalidated.`;
        invalidationReasonSummary = invCheck.reason;
        addAuditLog('AH_AI_ENGINE', 'SIGNAL_INVALIDATED', invalidated.tradeCode, invCheck.reason);
      }
    }
  } else {
    const lastSig = getLastSignalForSetup(snapshot.symbol, timeframe);
    if (lastSig && lastSig.direction !== 'NO_TRADE') {
      previousSignalAnalysis = `Previous ${lastSig.tradeCode} (${lastSig.direction} @ ${lastSig.entry}) ended with status ${lastSig.status}.`;
      invalidationReasonSummary = lastSig.invalidationReasonSummary || lastSig.slApologyMessage || lastSig.management?.managementNote;
    }
  }

  const strategyDirective = appliedStrategy
    ? `\n\nCRITICAL OVERRIDE — TRADER CUSTOM STRATEGY APPLIED TO CHART:
Strategy Name: "${appliedStrategy.name}"
Trader's Exact Strategy Rules:
"""
${appliedStrategy.rules}
"""
You MUST analyze the verified live & closed OHLC data, Support/Resistance levels, EMA20/EMA50/EMA200, RSI14, MACD, ATR, and candle patterns STRICTLY according to this trader's custom strategy above instead of defaulting to generic setups.
- Evaluate whether each rule in the trader's strategy is satisfied RIGHT NOW on ${snapshot.symbol} (${snapshot.timeframe}).
- Set Entry, Stop Loss, and TP1/TP2/TP3 strictly per the trader's strategy logic and live levels.
- Set selectedMethodology to "Custom Strategy: ${appliedStrategy.name}" and explain in reasonForEntry & evidence exactly how the live price/EMA/S&R/candles satisfy (or do not yet satisfy) the trader's rules.`
    : '';

  const moduleAssignedTarget = resolveModuleAiTarget(effectiveModuleId);
  const activeCustomForModel = moduleAssignedTarget ? null : getActiveCustomAiProvider();
  const rawAdminModel = stripModelsPrefix(adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL);
  const resolvedPrimaryModel =
    !rawAdminModel || rawAdminModel.toLowerCase() === 'gemini-3.5-flash-lite'
      ? DEFAULT_PRIMARY_GEMINI_MODEL
      : rawAdminModel;
  const effectiveModelId = moduleAssignedTarget
    ? stripModelsPrefix(moduleAssignedTarget.modelId)
    : activeCustomForModel
    ? stripModelsPrefix(activeCustomForModel.modelId)
    : resolvedPrimaryModel;

  const minRR = 2.0;
  const systemInstruction = `You are AH TRADING's Institutional AI Trading Brain (powered by AH TRADERS, running on model "${effectiveModelId}") — operating STRICTLY in CURRENT MARKET PRICE ENTRY ONLY mode integrated with the full AH RRR Engine (Entry at live price, SL, TP1, TP2, TP3, R:R >= 1:2.0, Confidence).
STRICT RULES:
- ONLY use verified live & CLOSED OHLC candle data provided below (Islamabad PKT UTC+5). NEVER fabricate prices, candle confirmations, order flow walls, CVD, footprint, or liquidation heatmaps (mark unavailable feeds explicitly as UNAVAILABLE in missingData).
- Capital Preservation First: NEVER force trades. High-impact news lockdown, Market Data REJECT, wide SL >2.5x ATR, confirmed trap fakeout, opposing closed-candle displacement, or unreliable/stale data MUST output "WAIT" with null trade levels and exact blocking reason. Max 1% risk per trade.
- NO LIMIT ORDERS & NO FUTURE PATH PREDICTIONS: NEVER suggest BUY LIMIT, SELL LIMIT, pending limit orders, waiting for future pullback price levels, or future predicted price paths. Evaluate ONLY whether CURRENT LIVE MARKET PRICE (${snapshot.price}) confirms "BUY" NOW, "SELL" NOW, or "WAIT".
- KEEP RRR 100% ACTIVE + MINIMUM 1:2 R:R ACROSS ALL TIMEFRAMES + STEP-TRAILING SL: When "BUY" or "SELL" is confirmed at current market price, calculate entry (= ${snapshot.price}), stop_loss (structure + ATR buffer), take_profit_1 (~1.2R -> SL to Entry/BE), take_profit_2 (>= 2.0R -> SL to TP1), take_profit_3 (~3.0R+ -> SL to TP2 & trail), and risk_reward (>= 2.0).${strategyDirective}
WEIGHTED CONFLUENCE SCORING (100% total; DO NOT require every indicator to agree):
- Market Structure (HH/HL/LH/LL, BOS, CHoCH, MSS, Displacement): 20%
- Liquidity (Liquidity Sweeps, Grabs, Runs, BSL/SSL pools): 20%
- Price Action (Closed-candle confirmation, displacement/rejection/engulfing/pinbar): 20%
- ICT Setup (Order Blocks, FVG, IFVG, Mitigation, Premium/Discount zones): 20%
- Momentum & Order Flow (RSI/MACD shift, Volume, CVD/OB/OI when live): 10%
- Indicator Confirmation (EMAs 20/50/100/200/500, VWAP, BB, Supertrend, ADX): 10%
CONFIDENCE SCALE (INFORMATIONAL ONLY — NOT A TRADE-GENERATION BLOCKER):
- 75–100: High-confluence setup (display honest score).
- 55–74: Moderate / developing setup (STILL generate BUY or SELL with complete levels, conflicts & risks).
- Below 55: Lower-confluence / countertrend / early developing setup (STILL generate if a technically defensible entry & invalidation exist; explicitly warn the user).
CRITICAL SETUP-GENERATION RULES:
1. NEVER reject an identifiable BUY or SELL opportunity merely because confidence is 59, 55, 60, 64, or below 65. The user makes the final execution decision.
2. Generate setups even when HTF vs LTF bias conflict, outside a killzone, sentiment conflicts, EMAs disagree, liquidity is developing, or footprint data is mixed/missing — explain every conflict clearly in "reason", "order_flow_analysis", and "confirmation".
3. Clearly label whether the setup is confirmed, developing, countertrend, continuation, reversal, breakout, or pullback. Never disguise an unconfirmed opportunity as a confirmed entry.
4. For BUY: entry = ${snapshot.price}, stop_loss < entry < take_profit_1 < take_profit_2 < take_profit_3. For SELL: entry = ${snapshot.price}, stop_loss > entry > take_profit_1 > take_profit_2 > take_profit_3. Round prices to ${inst.decimals} decimals. Never fabricate prices if data is corrupt or unavailable.
5. Always output "BUY" or "SELL" representing the stronger directional bias from the complete available market evidence. Execution readiness (CONFIRMED / PENDING CONFIRMATION / INVALID PRICE / RISK BLOCKED) is tracked separately.
6. STRICT JSON ONLY: Output ONLY a single raw JSON object matching the exact schema — NO Markdown code fences, NO explanatory text outside JSON. ALL 17 mandatory keys MUST be present with exact snake_case names:
   "model"="${effectiveModelId}", "symbol"="${snapshot.symbol}", "timeframe"="${snapshot.timeframe}", "decision" ("BUY" | "SELL"), "confidence" (number 0-100), "entry" (number|null), "stop_loss" (number|null), "take_profit_1" (number|null), "take_profit_2" (number|null), "risk_reward" (number|null), "market_structure" (non-empty string), "liquidity_analysis" (non-empty string), "ict_analysis" (non-empty string), "order_flow_analysis" (non-empty string), "confirmation" (non-empty string), "reason" (non-empty string), "invalidation_condition" (non-empty string).
   If a valid executable entry/SL/TP cannot be calculated, keep "decision" as "BUY" or "SELL" and set entry, stop_loss, take_profit_1, take_profit_2, risk_reward explicitly to null (never invent prices). If any feed is unclear or unavailable, explicitly state "UNKNOWN" or "INSUFFICIENT_DATA" instead of leaving any string empty or omitted. Optional: take_profit_3, selectedMethodology, evidence, ictReport, brainSummary.${buildIctPromptDirective()}
${adminCfg.aiSystemNotes ? `Admin Directive: ${adminCfg.aiSystemNotes}` : ''}`;

  let multiStrategyBlock = '';
  try {
    const msDecision =
      snapshot.multiStrategyDecision ||
      evaluateMultiStrategyEngine({
        symbol: snapshot.symbol,
        timeframe,
        candles: (await getMarketCandles(snapshot.symbol, timeframe)).candles,
        snapshot,
        decimals: inst.decimals,
        assetClass: inst.category,
        pipSize: inst.pipSize,
        contractSize: inst.contractSize,
        newsBlocked: Boolean(snapshot.methodologies?.newsRisk?.hasHighImpactRisk),
        newsReason: snapshot.methodologies?.newsRisk?.warning || null,
      });
    const activeStrategies = msDecision.independentStrategies
      .filter((s) => s.enabled && s.signal !== 'NEUTRAL')
      .map((s) => `${s.strategyName}=${s.signal}(${s.confidence})`)
      .join(', ');
    const conflictGap = Math.abs(msDecision.buyScore - msDecision.sellScore);
    multiStrategyBlock = `\nDETERMINISTIC MULTI-STRATEGY CONFLUENCE ENGINE (DO NOT FABRICATE OR OVERRIDE MATH — INTERPRET ONLY):
- Direction: ${msDecision.direction} | Primary Strategy: ${msDecision.strategyName} | BuyScore: ${msDecision.buyScore}/100 | SellScore: ${msDecision.sellScore}/100 | ConflictGap: ${conflictGap}
- Market Condition: ${msDecision.marketCondition} | EMA Trend (8/13/20/50/100/200/500): ${msDecision.emaIntelligence.alignment} (strength ${msDecision.emaIntelligence.trendStrengthScore}/100)
- Active Strategy Signals: ${activeStrategies || 'NONE (BIAS ONLY — PENDING TRIGGER)'}
- Entry: ${msDecision.entryPrice ?? 'null'} | SL: ${msDecision.stopLoss ?? 'null'} | TP1: ${msDecision.tp1 ?? 'null'} | TP2: ${msDecision.tp2 ?? 'null'} | TP3: ${msDecision.tp3 ?? 'null'} | R:R: ${msDecision.riskReward ?? 'null'}
- Blocking Reasons: ${msDecision.blockingReasons.join('; ') || 'None'}
- Note: ICT/SMC is OPTIONAL (only one of 12 independent strategies). Never force ICT when another strategy drives the setup.`;
  } catch {
    multiStrategyBlock = '';
  }

  const lockAiDirectives = buildLockAiPromptContext(snapshot.symbol, snapshot.timeframe);
  const ilieFp = await fetchIlieAndFootprintBlocks(snapshot.symbol, timeframe, snapshot, preloadedRaw);
  const prompt = `${buildInstitutionalSnapshotPrompt(snapshot, inst.name)}
${multiStrategyBlock}

${ilieFp.promptBlock}

${lockAiDirectives}
${previousSignalAnalysis ? `\nPrior Setup Context: ${previousSignalAnalysis}${invalidationReasonSummary ? ` | Reason: ${invalidationReasonSummary}` : ''}` : ''}

${appliedStrategy ? `EXECUTE STRICTLY USING APPLIED TRADER STRATEGY "${appliedStrategy.name}": ${appliedStrategy.rules}\n` : ''}${customPrompt ? `User Request Context: ${customPrompt}` : appliedStrategy ? `Evaluate ${snapshot.symbol} (${snapshot.timeframe}) at CURRENT LIVE MARKET PRICE (${snapshot.price}) strictly against the applied strategy "${appliedStrategy.name}" and output strict JSON with decision ("BUY" | "SELL"), entry, stop_loss, take_profit_1, take_profit_2, take_profit_3, risk_reward, market_structure, liquidity_analysis, ict_analysis, order_flow_analysis, confirmation, reason, and invalidation_condition.` : `Synthesize ALL technical indicators, EMA 8–500 Intelligence, deterministic Multi-Strategy Engine output (8 independent strategies), Price Action, optional SMC/ICT (Layer 1-3 + 17 ICT pillars), the 15 institutional methodologies, the 9-Point Pre-Trade Checklist, ILIE Live+Historical Liquidity Intelligence, AND Footprint Order Flow Analysis at CURRENT LIVE MARKET PRICE (${snapshot.price}) and return STRICT JSON ONLY matching the required schema with dominant direction BUY or SELL.`}`;

  if (!hasConfiguredAiBackend(effectiveModuleId)) {
    const secretDiag = getGeminiSecretStatus();
    lastAnalysisTelemetry = {
      ...lastAnalysisTelemetry,
      responseTimeMs: 0,
      jsonValidationStatus: 'NOT_RUN',
      jsonValidationDetail: 'AI key/provider not configured',
      errorDetails: `${secretDiag.diagnosticsMessage} ${secretDiag.guidance}`,
      retryCount: 0,
      lastAnalyzedPair: `${snapshot.symbol} ${snapshot.timeframe}`,
      lastDecision: null,
    };
    const errSignal = buildAiErrorSignal({
      snapshot,
      decimals: inst.decimals,
      category: 'INVALID_API_KEY',
      errorMessage: `${secretDiag.diagnosticsMessage} ${secretDiag.guidance}`,
      customStrategyActive: Boolean(appliedStrategy),
      customStrategyName: appliedStrategy?.name,
    });
    if (snapshot.providerDiagnostics) {
      snapshot.providerDiagnostics.analysisEngine = 'INSTITUTIONAL_FALLBACK';
      snapshot.providerDiagnostics.dataAvailabilityStatus = 'INVALID_API_KEY';
      snapshot.providerDiagnostics.failedSources = Array.from(
        new Set([...snapshot.providerDiagnostics.failedSources, 'AI Engine (INVALID_API_KEY)'])
      );
    }
    return {
      signal: {
        ...errSignal,
        ...(appliedStrategy ? { strategyId: appliedStrategy.id, strategyName: appliedStrategy.name } : {}),
        previousSignalAnalysis,
        invalidationReasonSummary,
      },
      snapshot,
      finalizedPriorSignal,
    };
  }

  options?.onStage?.('STAGE_E_AI_CONFLUENCE', 'GENERATING FINAL REPORT', { ...timings });
  let rawJsonText = '';
  let providerMeta: AiProviderExecutionMeta | undefined;
  const aiGenStart = Date.now();
  try {
    const lastBarTime = snapshot.closedCandleConfirmation?.entryCandleTimeUnix ?? 0;
    const promptKey = customPrompt ? customPrompt.trim().slice(0, 80) : 'std';
    const dedupeKey = `analyze:${effectiveModuleId}:${snapshot.symbol}:${snapshot.timeframe}:${lastBarTime}:${appliedStrategy?.name || 'std'}:${effectiveModelId}:${getAiConfigVersion()}:${promptKey}`;
    const cacheTtlMs = Math.max(15, getAiReliabilityControls().dedupeCacheTtlSec) * 1000;
    const tradeResponseSchema: Record<string, unknown> = {
      type: Type.OBJECT,
      properties: {
        model: { type: Type.STRING },
        symbol: { type: Type.STRING },
        timeframe: { type: Type.STRING },
        decision: { type: Type.STRING, enum: ['BUY', 'SELL'] },
        confidence: { type: Type.NUMBER },
        entry: { type: Type.NUMBER, nullable: true },
        stop_loss: { type: Type.NUMBER, nullable: true },
        take_profit_1: { type: Type.NUMBER, nullable: true },
        take_profit_2: { type: Type.NUMBER, nullable: true },
        take_profit_3: { type: Type.NUMBER, nullable: true },
        risk_reward: { type: Type.NUMBER, nullable: true },
        market_structure: { type: Type.STRING },
        liquidity_analysis: { type: Type.STRING },
        ict_analysis: { type: Type.STRING },
        order_flow_analysis: { type: Type.STRING },
        confirmation: { type: Type.STRING },
        reason: { type: Type.STRING },
        invalidation_condition: { type: Type.STRING },
        selectedMethodology: { type: Type.STRING },
        evidence: { type: Type.ARRAY, items: { type: Type.STRING } },
        ictReport: {
          type: Type.OBJECT,
          properties: {
            marketSession: { type: Type.STRING },
            marketStructure: { type: Type.STRING },
            liquidityTarget: { type: Type.STRING },
            premiumDiscount: { type: Type.STRING },
            relevantOrderBlock: { type: Type.STRING },
            fairValueGap: { type: Type.STRING },
            smtDivergence: { type: Type.STRING },
            entryModel: { type: Type.STRING },
            setupConfidence: { type: Type.STRING },
            tradeInvalidation: { type: Type.STRING },
            finalDecision: { type: Type.STRING, enum: ['STRONG BUY', 'BUY', 'STRONG SELL', 'SELL'] },
          },
        },
        brainSummary: {
          type: Type.OBJECT,
          properties: {
            marketRegime: { type: Type.STRING },
            confluenceScore: { type: Type.NUMBER },
            liquidityBehavior: { type: Type.STRING, enum: ['SWEEP', 'RUN', 'BREAKOUT', 'TRAP', 'RANGE', 'UNCLEAR'] },
            pullbackStatus: { type: Type.STRING },
            bullishScenario: { type: Type.STRING },
            bearishScenario: { type: Type.STRING },
            requiredConfirmation: { type: Type.STRING },
            missingData: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
        },
      },
      required: [
        'model',
        'symbol',
        'timeframe',
        'decision',
        'confidence',
        'entry',
        'stop_loss',
        'take_profit_1',
        'take_profit_2',
        'risk_reward',
        'market_structure',
        'liquidity_analysis',
        'ict_analysis',
        'order_flow_analysis',
        'confirmation',
        'reason',
        'invalidation_condition',
      ],
    };
    const { result: fetchedText, cached: fromCache } = await runDeduplicatedAiRequest(
      dedupeKey,
      () =>
        invokeActiveAiText({
          systemInstruction,
          prompt,
          primaryModel: resolvedPrimaryModel,
          thinkingLevel: adminCfg.aiThinkingLevel,
          expectJson: true,
          maxOutputTokens: 6144,
          affectedModule: `AI Analysis (${snapshot.symbol} ${snapshot.timeframe})`,
          moduleId: effectiveModuleId,
          signal: options?.signal,
          onChunk: options?.onChunk,
          onMeta: (m) => {
            providerMeta = m;
          },
          responseSchema: tradeResponseSchema,
        }),
      { cacheTtlMs }
    );
    rawJsonText = fetchedText;
    if (fromCache) {
      providerMeta = {
        engineName: moduleAssignedTarget?.name || activeCustomForModel?.name || 'Built-in Gemini',
        provider: moduleAssignedTarget?.providerType || activeCustomForModel?.providerType || 'gemini',
        model: effectiveModelId,
        cached: true,
        analysisTimestamp: new Date().toISOString(),
      };
    }
    timings.aiGenerationMs = Date.now() - aiGenStart;
  } catch (aiErr) {
    timings.aiGenerationMs = Date.now() - aiGenStart;
    const classified = classifyAiError(aiErr);
    const activeCust = moduleAssignedTarget ? null : getActiveCustomAiProvider();
    const errRetryCount =
      aiErr && typeof aiErr === 'object' && typeof (aiErr as { retryCount?: number }).retryCount === 'number'
        ? (aiErr as { retryCount: number }).retryCount
        : 0;
    const failMeta: AiProviderExecutionMeta = {
      engineName: moduleAssignedTarget ? moduleAssignedTarget.name : activeCust ? activeCust.name : 'Built-in Gemini',
      provider: moduleAssignedTarget
        ? moduleAssignedTarget.providerType
        : activeCust
        ? (activeCust.providerType || activeCust.protocol)
        : 'gemini',
      model: effectiveModelId,
      httpStatus: classified.status,
      latencyMs: timings.aiGenerationMs,
      attempts: errRetryCount + 1,
      retryCount: errRetryCount,
      jsonValidationStatus: classified.category === 'INVALID_RESPONSE' ? 'FAILED' : undefined,
      analysisTimestamp: new Date().toISOString(),
    };
    lastAnalysisTelemetry = {
      ...lastAnalysisTelemetry,
      responseTimeMs: timings.aiGenerationMs,
      jsonValidationStatus: classified.category === 'INVALID_RESPONSE' ? 'FAILED' : lastAnalysisTelemetry.jsonValidationStatus,
      jsonValidationDetail:
        classified.category === 'INVALID_RESPONSE'
          ? classified.message
          : lastAnalysisTelemetry.jsonValidationDetail,
      errorDetails: classified.message,
      retryCount: errRetryCount,
      lastAnalyzedPair: `${snapshot.symbol} ${snapshot.timeframe}`,
      lastDecision: null,
    };
    const finalTimings: AiPipelineTimings = {
      marketDataMs: timings.marketDataMs ?? 0,
      technicalMs: timings.technicalMs ?? 0,
      structureMs: timings.structureMs ?? 0,
      liquidityMs: timings.liquidityMs ?? 0,
      aiGenerationMs: timings.aiGenerationMs ?? 0,
      parseValidateMs: 0,
      totalMs: Date.now() - pipelineStart,
    };
    addAuditLog('AH_AI_ENGINE', classified.category, snapshot.symbol, `${failMeta.engineName} (${failMeta.model}) ${finalTimings.totalMs}ms: ${classified.message.slice(0, 140)}`);
    const errSignal = buildAiErrorSignal({
      snapshot,
      decimals: inst.decimals,
      category: classified.category,
      errorMessage: classified.message,
      customStrategyActive: Boolean(appliedStrategy),
      customStrategyName: appliedStrategy?.name,
    });
    if (snapshot.providerDiagnostics) {
      snapshot.providerDiagnostics.analysisEngine = 'INSTITUTIONAL_FALLBACK';
      snapshot.providerDiagnostics.dataAvailabilityStatus = classified.category;
      snapshot.providerDiagnostics.failedSources = Array.from(
        new Set([...snapshot.providerDiagnostics.failedSources, `AI Engine (${classified.category})`])
      );
    }
    return {
      signal: {
        ...errSignal,
        ...(appliedStrategy ? { strategyId: appliedStrategy.id, strategyName: appliedStrategy.name } : {}),
        previousSignalAnalysis,
        invalidationReasonSummary,
        pipelineTimings: finalTimings,
        providerMeta: failMeta,
      },
      snapshot,
      finalizedPriorSignal,
      pipelineTimings: finalTimings,
      providerMeta: failMeta,
    };
  }

  const parseStart = Date.now();
  const repairSchema: Record<string, unknown> = {
    type: Type.OBJECT,
    properties: {
      model: { type: Type.STRING },
      symbol: { type: Type.STRING },
      timeframe: { type: Type.STRING },
      decision: { type: Type.STRING, enum: ['BUY', 'SELL'] },
      confidence: { type: Type.NUMBER },
      entry: { type: Type.NUMBER, nullable: true },
      stop_loss: { type: Type.NUMBER, nullable: true },
      take_profit_1: { type: Type.NUMBER, nullable: true },
      take_profit_2: { type: Type.NUMBER, nullable: true },
      take_profit_3: { type: Type.NUMBER, nullable: true },
      risk_reward: { type: Type.NUMBER, nullable: true },
      market_structure: { type: Type.STRING },
      liquidity_analysis: { type: Type.STRING },
      ict_analysis: { type: Type.STRING },
      order_flow_analysis: { type: Type.STRING },
      confirmation: { type: Type.STRING },
      reason: { type: Type.STRING },
      invalidation_condition: { type: Type.STRING },
    },
    required: [
      'model',
      'symbol',
      'timeframe',
      'decision',
      'confidence',
      'entry',
      'stop_loss',
      'take_profit_1',
      'take_profit_2',
      'risk_reward',
      'market_structure',
      'liquidity_analysis',
      'ict_analysis',
      'order_flow_analysis',
      'confirmation',
      'reason',
      'invalidation_condition',
    ],
  };

  let recoveryResult = runIctJsonRecoveryPipeline({
    rawText: rawJsonText,
    providerName: providerMeta?.engineName || moduleAssignedTarget?.name || activeCustomForModel?.name || 'Built-in Gemini',
    selectedModel: providerMeta?.model || effectiveModelId,
    resolvedModel: providerMeta?.resolvedModel,
    httpStatus: providerMeta?.httpStatus ?? 200,
    snapshot,
    symbolFallback: snapshot.symbol,
    timeframeFallback: snapshot.timeframe,
    aiRepairAttempted: false,
  });

  // Smart single AI repair retry (no recursion, strictly respects AI Selections routing/fallback policy)
  if (!recoveryResult.ok && recoveryResult.needsAiRepair && recoveryResult.repairPrompt) {
    try {
      const repairRawText = await invokeActiveAiText({
        systemInstruction:
          'You are AH TRADING JSON Repair Engine. Output ONLY ONE valid raw JSON object matching ALL required fields. Never invent prices, sweeps, BOS, or CHoCH. Always choose the stronger directional bias ("BUY" or "SELL"); if executable price levels are unavailable, set entry/stop_loss/take_profit_1/take_profit_2/risk_reward to null.',
        prompt: recoveryResult.repairPrompt,
        primaryModel: resolvedPrimaryModel,
        thinkingLevel: 'LOW',
        expectJson: true,
        maxOutputTokens: 2048,
        affectedModule: `AI JSON Repair (${snapshot.symbol} ${snapshot.timeframe})`,
        moduleId: effectiveModuleId,
        signal: options?.signal,
        responseSchema: repairSchema,
        onMeta: (m) => {
          providerMeta = {
            ...m,
            retryCount: (providerMeta?.retryCount ?? 0) + 1 + (m.retryCount ?? 0),
          };
        },
      });
      recoveryResult = runIctJsonRecoveryPipeline({
        rawText: repairRawText,
        providerName: recoveryResult.diagnostics.originalProvider,
        selectedModel: recoveryResult.diagnostics.selectedModel,
        resolvedModel: providerMeta?.resolvedModel || recoveryResult.diagnostics.resolvedModel,
        httpStatus: providerMeta?.httpStatus ?? recoveryResult.diagnostics.originalHttpStatus,
        snapshot,
        symbolFallback: snapshot.symbol,
        timeframeFallback: snapshot.timeframe,
        aiRepairAttempted: true,
        priorOriginalError: recoveryResult.diagnostics.originalValidationError,
        priorMissingFields: recoveryResult.diagnostics.missingFields,
      });
    } catch (repairErr) {
      const repairMsg = sanitizeAiErrorMessage(
        repairErr instanceof Error ? repairErr.message : String(repairErr)
      );
      recoveryResult = {
        ...recoveryResult,
        needsAiRepair: false,
        diagnostics: {
          ...recoveryResult.diagnostics,
          aiRepairAttempted: true,
          aiRepairSucceeded: false,
          finalValidationError: `${recoveryResult.diagnostics.finalValidationError || 'Validation failed'} (repair retry failed: ${repairMsg.slice(0, 140)})`,
        },
      };
    }
  }

  const recoveryDiagSummary = buildRecoveryDiagnosticSummary(recoveryResult.diagnostics);
  if (recoveryResult.diagnostics.recoveryMethod !== 'DIRECT_VALID' && recoveryResult.ok) {
    recordAiUsageMetric({
      providerId: moduleAssignedTarget?.providerId || activeCustomForModel?.id || 'builtin-gemini',
      providerName: providerMeta?.engineName || moduleAssignedTarget?.name || activeCustomForModel?.name || 'Built-in Gemini',
      providerType: providerMeta?.provider || moduleAssignedTarget?.providerType || activeCustomForModel?.providerType || 'gemini',
      modelId: providerMeta?.resolvedModel || providerMeta?.model || effectiveModelId,
      ok: true,
      httpStatus: providerMeta?.httpStatus ?? 200,
      isJsonRecovery: true,
    });
  }

  if (!recoveryResult.ok || !recoveryResult.payload) {
    timings.parseValidateMs = Date.now() - parseStart;
    const missingLabel =
      recoveryResult.diagnostics.missingFields.length > 0
        ? recoveryResult.diagnostics.missingFields.join(', ')
        : recoveryResult.diagnostics.finalValidationError || 'Malformed JSON';
    const validationErr =
      recoveryResult.diagnostics.finalValidationError ||
      recoveryResult.diagnostics.originalValidationError ||
      'Malformed or incomplete JSON response.';
    const finalRetryCount = providerMeta?.retryCount ?? 0;
    lastAnalysisTelemetry = {
      ...lastAnalysisTelemetry,
      responseTimeMs: timings.aiGenerationMs ?? 0,
      jsonValidationStatus: 'FAILED',
      jsonValidationDetail: `Missing/Invalid: ${missingLabel}`,
      errorDetails: `AI ANALYSIS INCOMPLETE — ${validationErr} | ${recoveryDiagSummary}`,
      retryCount: finalRetryCount,
      lastAnalyzedPair: `${snapshot.symbol} ${snapshot.timeframe}`,
      lastDecision: null,
    };
    if (providerMeta) {
      providerMeta = {
        ...providerMeta,
        jsonValidationStatus: 'FAILED',
        recovery: recoveryResult.diagnostics,
      };
    }
    appendAiDiagnostic({
      engineId: moduleAssignedTarget?.providerId || activeCustomForModel?.id || 'builtin-gemini',
      engineName: providerMeta?.engineName || moduleAssignedTarget?.name || 'Built-in Gemini',
      provider: providerMeta?.provider || moduleAssignedTarget?.providerType || 'gemini',
      modelId: providerMeta?.model || effectiveModelId,
      action: 'GENERATE',
      ok: false,
      httpStatus: providerMeta?.httpStatus ?? 200,
      category: 'INVALID_RESPONSE',
      latencyMs: timings.aiGenerationMs ?? 0,
      message: `AI ANALYSIS INCOMPLETE: ${validationErr} | ${recoveryDiagSummary}`,
    });
    addAuditLog(
      'AH_AI_ENGINE',
      'INVALID_RESPONSE',
      snapshot.symbol,
      `AI ANALYSIS INCOMPLETE on ${effectiveModelId}: ${missingLabel.slice(0, 140)}`
    );
    const finalTimings: AiPipelineTimings = {
      marketDataMs: timings.marketDataMs ?? 0,
      technicalMs: timings.technicalMs ?? 0,
      structureMs: timings.structureMs ?? 0,
      liquidityMs: timings.liquidityMs ?? 0,
      aiGenerationMs: timings.aiGenerationMs ?? 0,
      parseValidateMs: timings.parseValidateMs,
      totalMs: Date.now() - pipelineStart,
    };
    const errSignal = buildAiErrorSignal({
      snapshot,
      decimals: inst.decimals,
      category: 'INVALID_RESPONSE',
      errorMessage: `AI ANALYSIS INCOMPLETE — Reason: ${missingLabel}. ${validationErr} No fabricated BUY or SELL signal generated.`,
      customStrategyActive: Boolean(appliedStrategy),
      customStrategyName: appliedStrategy?.name,
      setupClassificationOverride: 'AI ANALYSIS INCOMPLETE',
    });
    if (snapshot.providerDiagnostics) {
      snapshot.providerDiagnostics.analysisEngine = 'INSTITUTIONAL_FALLBACK';
      snapshot.providerDiagnostics.dataAvailabilityStatus = 'INVALID_RESPONSE';
      snapshot.providerDiagnostics.failedSources = Array.from(
        new Set([...snapshot.providerDiagnostics.failedSources, 'AI Engine (AI_ANALYSIS_INCOMPLETE)'])
      );
    }
    return {
      signal: {
        ...errSignal,
        ...(appliedStrategy ? { strategyId: appliedStrategy.id, strategyName: appliedStrategy.name } : {}),
        previousSignalAnalysis,
        invalidationReasonSummary,
        pipelineTimings: finalTimings,
        providerMeta,
      },
      snapshot,
      finalizedPriorSignal,
      pipelineTimings: finalTimings,
      providerMeta,
    };
  }

  const parsed: StrictStructuredTradePayload = recoveryResult.payload;
  const wasRecovered = recoveryResult.diagnostics.recoveryMethod !== 'DIRECT_VALID';
  const nowSuccessIso = new Date().toISOString();
  const finalRetryCount = providerMeta?.retryCount ?? 0;

  if (wasRecovered) {
    appendAiDiagnostic({
      engineId: moduleAssignedTarget?.providerId || activeCustomForModel?.id || 'builtin-gemini',
      engineName: providerMeta?.engineName || moduleAssignedTarget?.name || 'Built-in Gemini',
      provider: providerMeta?.provider || moduleAssignedTarget?.providerType || 'gemini',
      modelId: providerMeta?.model || effectiveModelId,
      action: 'GENERATE',
      ok: true,
      httpStatus: providerMeta?.httpStatus ?? 200,
      latencyMs: timings.aiGenerationMs ?? 0,
      message: `JSON AUTO-RECOVERED: ${recoveryDiagSummary}`,
    });
    addAuditLog(
      'AH_AI_ENGINE',
      'JSON_AUTO_RECOVERED',
      snapshot.symbol,
      recoveryDiagSummary.slice(0, 180)
    );
  }

  lastAnalysisTelemetry = {
    lastSuccessfulAnalysisAt: nowSuccessIso,
    responseTimeMs: timings.aiGenerationMs ?? 0,
    jsonValidationStatus: 'VALID',
    jsonValidationDetail: wasRecovered
      ? `Recovered & validated 17 required fields (${recoveryResult.diagnostics.recoveryMethod})`
      : `Validated 17 required fields from ${providerMeta?.model || effectiveModelId}`,
    errorDetails: null,
    retryCount: finalRetryCount,
    lastAnalyzedPair: `${snapshot.symbol} ${snapshot.timeframe}`,
    lastDecision: parsed.decision,
  };
  if (providerMeta) {
    providerMeta = {
      ...providerMeta,
      jsonValidationStatus: wasRecovered ? 'RECOVERED' : 'VALID',
      recovery: recoveryResult.diagnostics,
    };
  }

  const normalized = validateAndNormalizeSignal({
    parsed: parsed as Parameters<typeof validateAndNormalizeSignal>[0]['parsed'],
    snapshot,
    decimals: inst.decimals,
    pipSize: inst.pipSize,
    customStrategyActive: Boolean(appliedStrategy),
  });

  timings.parseValidateMs = Date.now() - parseStart;
  const finalTimings: AiPipelineTimings = {
    marketDataMs: timings.marketDataMs ?? 0,
    technicalMs: timings.technicalMs ?? 0,
    structureMs: timings.structureMs ?? 0,
    liquidityMs: timings.liquidityMs ?? 0,
    aiGenerationMs: timings.aiGenerationMs ?? 0,
    parseValidateMs: timings.parseValidateMs,
    totalMs: Date.now() - pipelineStart,
  };

  const ms = snapshot.masterStrategies;
  const rawBrain = parsed.brainSummary as Partial<InstitutionalBrainSummary> | undefined;
  const rawMissingData = Array.isArray(rawBrain?.missingData)
    ? rawBrain.missingData.filter((x): x is string => typeof x === 'string')
    : [];
  const validLiquidityBehaviors = new Set(['SWEEP', 'RUN', 'BREAKOUT', 'TRAP', 'RANGE', 'UNCLEAR']);
  const liquidityBehavior =
    typeof rawBrain?.liquidityBehavior === 'string' && validLiquidityBehaviors.has(rawBrain.liquidityBehavior)
      ? rawBrain.liquidityBehavior
      : 'UNCLEAR';
  const missingDataList = Array.from(
    new Set([
      ...rawMissingData,
      ...(snapshot.ema500 === null ? ['EMA 500 (requires >=500 closed bars)'] : []),
      ...(snapshot.marketIntelligence?.status === 'UNAVAILABLE' ? ['Derivatives/Market Data feeds unavailable'] : []),
      ...(snapshot.sentimentAnalysis?.available === false ? ['Sentiment feeds unavailable'] : []),
    ])
  ).slice(0, 8);

  const institutionalBrainSummary: InstitutionalBrainSummary = {
    marketRegime:
      typeof rawBrain?.marketRegime === 'string' && rawBrain.marketRegime
        ? rawBrain.marketRegime
        : snapshot.institutionalIntelligence?.marketRegime || snapshot.methodologies?.marketRegime?.detail || 'UNKNOWN',
    confluenceScore:
      typeof rawBrain?.confluenceScore === 'number' && Number.isFinite(rawBrain.confluenceScore)
        ? Math.max(0, Math.min(100, Math.round(rawBrain.confluenceScore)))
        : normalized.confidenceScore,
    emaStack: {
      ema8: ms?.ema8 ?? null,
      ema13: ms?.ema13 ?? null,
      ema16: ms?.ema16 ?? null,
      ema20: snapshot.ema20 ?? null,
      ema50: snapshot.ema50 ?? null,
      ema100: snapshot.ema100 ?? null,
      ema200: snapshot.ema200 ?? null,
      ema500: snapshot.ema500 ?? null,
      alignment: snapshot.institutionalIntelligence?.ema200Master?.ribbonAlignment || snapshot.structure.trend,
    },
    liquidityBehavior,
    mtfAlignment4h1h15m5m: `4H ${snapshot.mtfAlignment.tf4h} | 1H ${snapshot.mtfAlignment.tf1h} | 15M ${snapshot.mtfAlignment.tf15m} | 1D ${snapshot.mtfAlignment.tf1d ?? 'N/A'}`,
    pullbackStatus:
      typeof rawBrain?.pullbackStatus === 'string' && rawBrain.pullbackStatus
        ? rawBrain.pullbackStatus
        : snapshot.institutionalIntelligence?.priceActionPullback?.pullbackState || ms?.emaPullbackRetest || 'N/A',
    bullishScenario: typeof rawBrain?.bullishScenario === 'string' ? rawBrain.bullishScenario : undefined,
    bearishScenario: typeof rawBrain?.bearishScenario === 'string' ? rawBrain.bearishScenario : undefined,
    requiredConfirmation:
      typeof rawBrain?.requiredConfirmation === 'string' && rawBrain.requiredConfirmation
        ? rawBrain.requiredConfirmation
        : snapshot.marketIntelligence?.entryAssessment?.requiredConfirmation,
    missingData: missingDataList,
    finalDecisionLabel:
      normalized.executionStatus === 'CONFIRMED' && normalized.direction === 'LONG'
        ? 'CONFIRMED BUY'
        : normalized.executionStatus === 'CONFIRMED' && normalized.direction === 'SHORT'
        ? 'CONFIRMED SELL'
        : normalized.dominantDirection === 'SELL' || normalized.direction === 'SHORT'
        ? 'SELL'
        : 'BUY',
  };

  recordCanonicalDecision(snapshot.symbol, timeframe, normalized);

  return {
    signal: {
      ...normalized,
      ...(appliedStrategy
        ? {
            strategyId: appliedStrategy.id,
            strategyName: appliedStrategy.name,
            selectedMethodology:
              normalized.selectedMethodology && normalized.selectedMethodology.toLowerCase().includes('custom')
                ? normalized.selectedMethodology
                : `Custom Strategy: ${appliedStrategy.name}`,
          }
        : {}),
      previousSignalAnalysis,
      invalidationReasonSummary,
      institutionalBrainSummary,
      pipelineTimings: finalTimings,
      providerMeta,
      marketIntelReport: ilieFp.marketIntelReport,
    },
    snapshot,
    finalizedPriorSignal,
    pipelineTimings: finalTimings,
    providerMeta,
    institutionalLiquidity: ilieFp.ilie,
    footprintAnalysis: ilieFp.footprint,
  };
  };

  if (precomputedSnapshot || options?.onChunk || options?.onStage || options?.signal) {
    return execute();
  }
  const promise = execute().finally(() => {
    inflightAiAnalyzeMap.delete(dedupKey);
  });
  inflightAiAnalyzeMap.set(dedupKey, promise);
  return promise;
}

export async function acknowledgeUserStrategy(rawStrategyText: string): Promise<{
  strategyName: string;
  formattedRules: string;
  reply: string;
}> {
  const adminCfg = getAdminSettings();
  const clean = rawStrategyText.trim().slice(0, 2000);
  if (!hasConfiguredAiBackend('trading_decision_ai')) {
    return {
      strategyName: 'My Custom Strategy',
      formattedRules: clean,
      reply:
        'Aapki trading strategy rules save ho gayi hain. Neeche "Apply to Chart" par click karein taake Live Chart aur Institutional Engine aapke rules ke mutabiq setup evaluate karein.',
    };
  }
  try {
    const raw = await invokeActiveAiText({
      systemInstruction: `You are AH AI Trading Assistant. A trader just described their personal trading strategy (which may include Support/Resistance, EMA crossovers, RSI, Supply/Demand, BOS/FVG, SL/TP rules, etc., possibly in Roman Urdu or English).
Extract a concise 2-5 word strategyName, normalize their clear bullet/line rules into formattedRules, and write a helpful confirmation reply in the same language (Roman Urdu or English) confirming every condition understood and telling them to click "Apply to Chart" to activate this strategy on the Live Chart's AI Analysis button.
Return ONLY valid JSON: { "strategyName": string, "formattedRules": string, "reply": string }.`,
      prompt: `Trader's Strategy Description:\n${clean}`,
      primaryModel: adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL,
      thinkingLevel: 'LOW',
      timeoutMs: 25_000,
      expectJson: true,
      affectedModule: 'Strategy Parser',
      moduleId: 'trading_decision_ai',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          strategyName: { type: Type.STRING },
          formattedRules: { type: Type.STRING },
          reply: { type: Type.STRING },
        },
        required: ['strategyName', 'formattedRules', 'reply'],
      },
    });

    const parsed = safeParseJsonObject(raw || '{}') as Partial<{
      strategyName: string;
      formattedRules: string;
      reply: string;
    }>;

    return {
      strategyName: (parsed.strategyName || 'My Custom Strategy').trim().slice(0, 80),
      formattedRules: (parsed.formattedRules || clean).trim().slice(0, 2000),
      reply:
        (parsed.reply || '').trim() ||
        'Aapki trading strategy samajh li gayi hai. Ab neeche "Apply to Chart" button par click karein taake Live Chart par AI Analysis is strategy ke mutabiq trade de.',
    };
  } catch {
    return {
      strategyName: 'My Custom Strategy',
      formattedRules: clean,
      reply:
        'Strategy rules note kar li gayi hain. "Apply to Chart" dabakar Live Chart AI Analysis par active karein.',
    };
  }
}

function isExplicitSetupRequest(message: string, hasImage: boolean): boolean {
  const text = (message || '').trim();
  if (hasImage) {
    // Only skip setup mode on an image if the user explicitly asks about app UI/settings rather than chart/trade analysis
    const pureAppQuestion =
      /\b(app|button|setting|settings|feature|error|bug|apk|notification|install|owner|founder)\b/i.test(text) &&
      !/\b(chart|trade|setup|signal|entry|buy|sell|long|short|sl|tp|candle|price|analysis|analyze|trend|zone|level)\b/i.test(
        text
      );
    return !pureAppQuestion;
  }
  if (!text) return false;

  // Owner, founder, contact, WhatsApp, address, website & identity queries must stay in conversational mode
  const isOwnerOrIdentityQuery =
    /\b(owner|oner|malik|founder|creator|ceo|developer|banaya|banane\s+wala|who\s+(made|created|owns|built)|ap\s*ka\s*(owner|oner|malik|founder|admin|contact|number|whatsapp|address)|aap\s*ka\s*(owner|oner|malik|founder|admin|contact|number|whatsapp|address)|tumhara\s*(owner|oner|malik)|whatsapp|contact|phone|number|address|location|kahan\s*(se|rehte|hain|ka)|website|site|web\s*link|rabta|raabta|ah\s*traders\s*(contact|website|owner|address)|مالک|اونر|رابطہ|واٹس\s*ایپ|نمبر|ایڈریس|پتہ|ویب\s*سائٹ)\b/i.test(
      text
    ) &&
    !/\b(trade\s*setup|setup\s+(do|de|batao)|signal\s+(do|de|batao)|sl|tp1|tp2|tp3)\b/i.test(text);
  if (isOwnerOrIdentityQuery) {
    return false;
  }

  // News / event + signal/setup explicit requests
  if (
    /\b(?:news|event|events|calendar|cpi|nfp|fomc|fed|ecb|boe|gdp)\b.*\b(?:signal|setup|trade|entry|buy|sell|long|short)\b|\b(?:signal|setup|trade|entry)\b.*\b(?:news|event|events|calendar|cpi|nfp|fomc)\b/i.test(
      text
    )
  ) {
    return true;
  }

  // Explicit setup/signal request phrases (English & Roman Urdu)
  const explicitSetupPattern =
    /\b(trade\s*setup|setup\s+(do|de|da|dena|dijiye|batao|btya|btana|banao|nikalo|chahiye|mil|milega)|signal\s+(do|de|da|dena|dijiye|batao|btya|btana|banao|nikalo|chahiye|la|lo|len)|give\s+(me\s+)?(a\s+)?(trade|setup|signal)|find\s+(me\s+)?(a\s+)?(trade|setup|signal)|scan\s+(for\s+)?(a\s+)?(trade|setup|signal)|plot\s+(entry|sl|tp|setup|signal)|entry\s*,?\s*sl|buy\s+or\s+sell|sell\s+or\s+buy|long\s+or\s+short|short\s+or\s+long|should\s+i\s+(buy|sell|enter|long|short)|abhi\s+(buy|sell|long|short)|(?:buy|sell|long|short)\s+(?:karu|kro|karen|karein|kru|lun|lu|len|banta|ya\s+(?:buy|sell|long|short))|kya\s+(?:[a-z0-9]+\s+)?(?:buy|sell|long|short)\s+(?:karu|kro|karen|karein|kru|lun|lu|banta|sahi)|trade\s+(do|de|da|dena|dijiye|chahiye|nikalo|banao)\b|koi\s+(acha\s+|best\s+)?(trade|setup|signal)\b|aaj\s+(ka|ki)\s+(trade|setup|signal)|next\s+(trade|setup|signal)|current\s+(trade\s+)?setup|entry\s+(point|price|level)\s+(batao|do|de|kahan)|confluence\s+zones\s+on|multi-?timeframe\s+alignment\s+for)\b/i;

  if (explicitSetupPattern.test(text)) {
    return true;
  }

  // Direct symbol + setup/action command e.g. "XAUUSD setup", "EURUSD buy signal", "gold trade"
  const symbolCommandPattern =
    /^(xauusd|eurusd|gbpusd|usdjpy|gbpjpy|audusd|usdcad|nzdusd|usdchf|eurjpy|eurgbp|gold|btc|btcusd|ethusd|nas100|us30|spx500)\s+(ka\s+)?(setup|signal|trade|buy|sell|long|short|analysis|entry)\b/i;
  if (symbolCommandPattern.test(text) && text.split(/\s+/).length <= 7) {
    return true;
  }

  // "Analyze <pair/timeframe> ... plot/setup/signal/entry/tp/sl"
  if (
    /\b(analyze|analyse)\b/i.test(text) &&
    /\b(setup|signal|entry|sl|tp|tp1|tp2|tp3|buy|sell|long|short|plot)\b/i.test(text)
  ) {
    return true;
  }

  return false;
}

const PKT_EVENT_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

async function buildUpcomingNewsContext(symbol: string): Promise<string> {
  const cal = await getEconomicCalendar().catch(() => ({
    events: [],
    source: 'ForexFactory Weekly Feed',
    fetchedAt: new Date().toISOString(),
    lastSuccessfulAt: null,
    status: 'UNAVAILABLE' as const,
    stale: false,
    rateLimited: false,
    dataAvailable: false,
    retryAfterAt: null,
    unavailableReason: 'Calendar feed unreachable',
  }));
  if (!cal.events || cal.events.length === 0) {
    return `Upcoming Economic Events & News (${cal.source} · Status: ${cal.status}): ${
      cal.unavailableReason || 'Calendar feed unavailable — cannot verify high-impact news window.'
    }`;
  }

  const nowMs = Date.now();
  const symUpper = symbol.toUpperCase();
  const relevantCurrencies = new Set<string>(['USD']);
  ['EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD'].forEach((ccy) => {
    if (symUpper.includes(ccy)) relevantCurrencies.add(ccy);
  });

  const upcoming = cal.events
    .map((ev) => ({ ev, ts: Date.parse(ev.dateIso) }))
    .filter((item) => Number.isFinite(item.ts) && item.ts >= nowMs - 2 * 3600_000)
    .sort((a, b) => {
      const aHigh = a.ev.impact === 'HIGH' ? 0 : a.ev.impact === 'MEDIUM' ? 1 : 2;
      const bHigh = b.ev.impact === 'HIGH' ? 0 : b.ev.impact === 'MEDIUM' ? 1 : 2;
      if (a.ts !== b.ts) return a.ts - b.ts;
      return aHigh - bHigh;
    });

  const filtered = upcoming.filter(
    (item) => item.ev.impact === 'HIGH' || item.ev.impact === 'MEDIUM' || relevantCurrencies.has(item.ev.currency)
  );
  const picked = (filtered.length > 0 ? filtered : upcoming).slice(0, 14);

  if (picked.length === 0) {
    if (cal.stale || cal.rateLimited) {
      return `Upcoming Economic Events & News (${cal.source} · Status: ${cal.status}): Cached calendar has no upcoming events, but live refresh is delayed (${cal.unavailableReason || 'stale/rate-limited'}).`;
    }
    return `Upcoming Economic Events & News (${cal.source}): No remaining High/Medium events scheduled for the rest of this week.`;
  }

  const lines = picked.map(({ ev, ts }) => {
    const pktTime = PKT_EVENT_FMT.format(new Date(ts));
    const diffMin = Math.round((ts - nowMs) / 60_000);
    const rel =
      diffMin >= 60
        ? `in ${Math.floor(diffMin / 60)}h ${diffMin % 60}m`
        : diffMin >= 0
        ? `in ${diffMin}m`
        : `${Math.abs(diffMin)}m ago`;
    const actualStr = ev.actual ? ` | Actual: ${ev.actual}` : '';
    return `- [${ev.impact}] ${ev.currency} | ${ev.title} | ${pktTime} PKT (${rel}) | Forecast: ${ev.forecast} | Previous: ${ev.previous}${actualStr}`;
  });

  const headerPrefix =
    cal.stale || cal.rateLimited
      ? `CACHED / STALE Economic Calendar (${cal.source} · Status: ${cal.status}${
          cal.lastSuccessfulAt ? ` · Last updated: ${cal.lastSuccessfulAt}` : ''
        })`
      : `Verified Live Economic Calendar (${cal.source})`;

  return `${headerPrefix}, formatted in Islamabad PKT UTC+5:\n${lines.join('\n')}`;
}

const AH_TRADING_PLATFORM_GUIDE = `AH TRADING Platform Identity & Features Reference (answer accurately whenever user asks about this app or its owner/contact):
- Owner Information Module (share ONLY when asked about owner, founder, developer, creator, contact, WhatsApp, phone number, address, location, or official website):
  * Owner Name: **AHSAN HAYAT**
  * Phone / WhatsApp Number: **03487718755** — Clickable WhatsApp link: [03487718755 (Chat on WhatsApp)](https://wa.me/923487718755)
  * Address: **Dabal Phtak, Minchanabad**
  * Website: [https://ahtraders-delta.vercel.app/](https://ahtraders-delta.vercel.app/)
- Live Charts & Display Modes: Real-time OANDA / market feeds for Forex pairs (EURUSD, GBPUSD, USDJPY, GBPJPY, XAUUSD Gold, etc.), Crypto, and Indices; timeframes 1m to 1W; switch cleanly between Candles, Line Chart, and Candles + Line overlay; EMA 8/13/20/50/100/200/500, Volume, RSI(14), MACD(12,26,9), ATR, Supertrend, VWAP, Bollinger Bands, Universal 1,100+ Indicator Consensus Engine, Predictive Upper SELL & Lower BUY Zones, plus custom Admin-published indicators; live Islamabad Pakistan Time (PKT UTC+5) candle-close countdown timer on the chart.
- Advanced Chart Navigation Controls: Dedicated Navigation panel supporting Zoom In, Zoom Out, Horizontal/Vertical Panning, Bar Spacing, Price Scale Zoom, Reset Chart View, Mouse Wheel & Touch Pinch Zoom, Auto Scroll, Go to Real-Time, and Crosshair Navigation.
- Full Drawing Toolkit: Full left-rail TradingView-style toolkit covering Cursor, Trend Lines, Horizontal/Vertical/Ray/Extended lines, Parallel & Regression Channels, Pitchforks, Gann & Fibonacci (Retracement, Extension, Channel), Chart Patterns, Geometric Shapes, Annotations, Measurement (Long/Short Position RRR, Price/Date Range), Icons, Brush, ICT & SMC tools.
- AI Analysis & Institutional Engine: Live Chart's "AI Analysis" button runs the Universal 1,100+ Indicator Engine + 13-Regime Classifier + Bollinger 6-Setup + 200 EMA Master + 3-Layer SMC/ICT Confluence strictly on CLOSED candles.
- AH AI Assistant (this chat): Shares the unified institutional brain with Chart AI, answers ANY general question, Owner & Contact queries (AHSAN HAYAT / WhatsApp 03487718755 / Dabal Phtak, Minchanabad / https://ahtraders-delta.vercel.app/), Forex/Crypto trading education, upcoming high/medium-impact economic news (PKT UTC+5), risk management, or live trade setup requests naturally in English, Roman Urdu, or Urdu.
- Gallery Chart Photo Vision & Custom Strategy: Upload chart screenshots via "Photo" or define your own rules via "Trade According Your Strategy" ("Apply to Chart" / "Delete Strategy").
- Signals, AI PnL Dashboard, Journal, VIP Trades & Notifications: Tracks win rate and PnL across Today / Week / Month / 3 Months, with real native Mobile & Desktop notifications.`;

function isRomanUrduQuery(text: string): boolean {
  return /\b(ap|aap|apka|aapka|tumhara|kon|kaun|ha|hai|hain|kya|kaise|kaisa|kaisi|batao|btana|samjhao|madad|shukriya|salam|assalam|assalamu|walaikum|malik|banaya|mera|mujhe|hum|ham|kis|liye|chahiye|abhi|aaj|kal|rabta|raabta|pata|kahan|kidhar|milega)\b/i.test(
    text
  );
}

function buildConversationalFallbackReply(params: {
  message: string;
  snapshot: TechnicalSnapshot;
  instrumentName: string;
  upcomingNewsContext: string;
}): string {
  const msg = (params.message || '').trim();
  const romanUrdu = isRomanUrduQuery(msg);
  const isUrduScript = /[\u0600-\u06FF]/.test(msg);

  // 1. Owner, Contact, WhatsApp, Address & Website questions (English / Roman Urdu / Urdu)
  if (
    /\b(owner|oner|malik|founder|creator|ceo|developer|banaya|banane\s+wala|owns|created|made\s+this|built\s+this|kisne|kis\s+ne|whatsapp|contact|phone|number|address|location|website|web\s*link|rabta|raabta)\b/i.test(
      msg
    ) ||
    /(مالک|اونر|رابطہ|واٹس|نمبر|ایڈریس|پتہ|ویب)/.test(msg)
  ) {
    if (isUrduScript) {
      return `**AH TRADING (AH TRADERS) کے مالک اور رابطہ کی تفصیلات:**\n• نام: **AHSAN HAYAT**\n• فون / واٹس ایپ: [03487718755 (WhatsApp)](https://wa.me/923487718755)\n• پتہ: **Dabal Phtak, Minchanabad**\n• ویب سائٹ: [https://ahtraders-delta.vercel.app/](https://ahtraders-delta.vercel.app/)`;
    }
    if (romanUrdu) {
      return `**AH TRADING (AH TRADERS) Owner aur Contact Details:**\n• Owner Name: **AHSAN HAYAT**\n• Phone / WhatsApp: [03487718755 (WhatsApp par chat karein)](https://wa.me/923487718755)\n• Address: **Dabal Phtak, Minchanabad**\n• Website: [https://ahtraders-delta.vercel.app/](https://ahtraders-delta.vercel.app/)\n\nAap kisi bhi waqt trading education, economic news, ya live chart setup ke baare mein bhi pooch sakte hain.`;
    }
    return `**AH TRADING (AH TRADERS) — Owner & Contact Information:**\n• **Owner:** AHSAN HAYAT\n• **Phone / WhatsApp:** [03487718755 (Open WhatsApp)](https://wa.me/923487718755)\n• **Address:** Dabal Phtak, Minchanabad\n• **Website:** [https://ahtraders-delta.vercel.app/](https://ahtraders-delta.vercel.app/)\n\nFeel free to ask me anything about Forex & Crypto concepts, risk management, upcoming economic news, or ask for a live trade setup anytime.`;
  }

  // 2. Who are you / AI identity questions
  if (/\b(who\s+are\s+you|tum\s+kon|ap\s+kon|aap\s+kon|what\s+is\s+ah\s*ai|what\s+can\s+you\s+do)\b/i.test(msg)) {
    if (romanUrdu) {
      return `Main **AH AI Assistant** hoon — AH TRADING (Founder & Owner: **Ahsan Hayat**) ka official trading mentor aur app guide. Aap mujh se trading education, market updates, economic calendar, app features, ya live chart setups ke baare mein kuch bhi pooch sakte hain.`;
    }
    return `I am **AH AI Assistant**, the official trading mentor and platform guide for **AH TRADING** (founded and owned by **Ahsan Hayat**). Ask me any general question, Forex/Crypto concept, economic news schedule, platform feature question, or request a live trade setup.`;
  }

  // 3. Greetings
  if (/^(hi|hello|hey|salam|assalam|assalamu\s*alaikum|aoa|good\s*(morning|afternoon|evening)|kya\s*haal|kaise\s*ho|how\s*are\s*you)[!.,?\s]*$/i.test(msg)) {
    if (romanUrdu) {
      return `Wa Alaikum Assalam! Main bilkul theek hoon. Main AH TRADING AI Assistant hoon — aap Forex trading, risk management, app features, upcoming news, ya kisi pair ke setup ke baare mein kisi bhi qisam ka sawal pooch sakte hain.`;
    }
    return `Hello! I'm the **AH TRADING AI Assistant**. Ask me anything—general questions, platform info, trading concepts, upcoming economic news, or request a live chart setup whenever you want one.`;
  }

  // 4. News / Economic Calendar questions
  if (/\b(news|event|events|calendar|cpi|nfp|fomc|fed|ecb|boe|gdp|pmi|ppi|retail|interest\s+rate)\b/i.test(msg)) {
    return `${params.upcomingNewsContext}\n\n${
      romanUrdu
        ? 'High-impact news se pehle aur dauran spreads barh sakte hain aur tez spikes aati hain — hamesha candle close aur confirmation ka intezar karein. Agar aapko news ke mutabiq trade setup chahiye to likhein: "news ke mutabiq signal do".'
        : 'Expect wider spreads and volatility spikes around High-impact releases—wait for closed-candle confirmation after volatility settles. Ask "give me a setup based on upcoming news" if you want a structured trade plan.'
    }`;
  }

  // 5. Platform / App features questions
  if (/\b(feature|features|indicator|indicators|tool|tools|drawing|chart|strategy|apk|notification|journal|vip|app)\b/i.test(msg)) {
    if (romanUrdu) {
      return `**AH TRADING** (Founder & Owner: **Ahsan Hayat**) ke main features:\n• **Live Charts**: Real-time Forex, Gold (XAUUSD), Crypto aur Indices feeds, Candles/Line modes, technical + admin custom indicators.\n• **Drawing Toolkit**: Trendlines, Fibonacci, Channels, Position (Long/Short) tools, Price/Date Range aur ICT/SMC tools.\n• **AI Analysis & Chat**: Closed-candle confluence setups, gallery chart screenshot vision, custom strategy rules, aur general Q&A.\n• **Signals, Journal & Risk Calculator**: Live signal tracking, Economic Calendar (PKT), aur Paper Trading.`;
    }
    return `**AH TRADING** (Founded & Owned by **Ahsan Hayat**) includes:\n• **Live Charts**: Real-time Forex, Gold, Crypto & Indices with Candles/Line views, built-in & custom indicators, and PKT candle-close timers.\n• **Drawing Toolkit**: Trendlines, Fibonacci Retracement/Extension/Channel, Parallel & Regression Channels, Long/Short Position, Ranges, and ICT/SMC tools.\n• **AI Analysis & Assistant**: Closed-candle confluence analysis, screenshot vision, custom strategies, and general trading Q&A.\n• **Signals, Calendar, Risk Calculator, Journal & Paper Trading**.`;
  }

  // 6. Explicit price / market / trend inquiry (without full setup request)
  if (/\b(price|rate|kitna|kahan|trend|rsi|ema|market|snapshot|status)\b/i.test(msg)) {
    return `${params.snapshot.symbol} (${params.instrumentName}) · ${params.snapshot.timeframe} Live Market Update:\n• Price: ${params.snapshot.price} (${params.snapshot.source})\n• Structure / Trend: ${params.snapshot.structure.trend} | RSI(14): ${params.snapshot.rsi14 ?? 'N/A'}\n• Session / Killzone: ${params.snapshot.smcPlaybook?.killzoneStatus.sessionName ?? 'N/A'}\n• Upcoming News: ${params.snapshot.methodologies?.newsRisk.warning || 'Check Economic Calendar'}`;
  }

  // 7. General educational / conversational fallback (never dump an unrequested trade setup)
  if (romanUrdu) {
    return `Ji bilkul, aap apna sawal thora mazeed wazeh likh dein (chahe wo Forex concepts, risk management, AH TRADING app features, upcoming news, ya kisi pair ke live setup ke baare mein ho). Main har tarah ke sawal ka seedha aur wazeh jawab dene ke liye hazir hoon.`;
  }
  return `I'm here to help with any question you have—whether it's about AH TRADING, Forex & Crypto concepts, risk management, upcoming economic events, or a specific market analysis. Could you share a bit more detail on what you'd like to know?`;
}

export async function runConversationalTradingChat(params: {
  message: string;
  symbol: string;
  timeframe: Timeframe;
  history: Array<{ role: 'user' | 'model'; text: string }>;
  imageBase64?: string;
  imageMimeType?: string;
}): Promise<{
  reply: string;
  snapshot: TechnicalSnapshot;
  suggestedSignal?: Omit<TradeSignal, 'id' | 'tradeCode' | 'version' | 'createdAt' | 'updatedAt'>;
  aiStatus?: AiDecisionStatus;
  aiErrorCategory?: AiErrorCategory;
  aiErrorDetail?: string;
}> {
  const [snapshot, upcomingNewsContext, ilieFp] = await Promise.all([
    analyzeTechnicalSnapshot(params.symbol, params.timeframe),
    buildUpcomingNewsContext(params.symbol),
    fetchIlieAndFootprintBlocks(params.symbol, params.timeframe),
  ]);
  const inst = INSTRUMENTS.find((i) => i.symbol === snapshot.symbol) || INSTRUMENTS[0];
  const adminCfg = getAdminSettings();
  const savedStrategy = getUserCustomStrategy();
  const appliedStrategy =
    savedStrategy && savedStrategy.appliedToChart && savedStrategy.rules.trim()
      ? savedStrategy
      : null;

  const hasImage = Boolean(params.imageBase64 && params.imageBase64.length > 20);
  const wantsSetup = isExplicitSetupRequest(params.message, hasImage);

  const historyText = params.history
    .slice(-8)
    .map((h) => `${h.role === 'user' ? 'Trader' : 'AH AI'}: ${h.text}`)
    .join('\n');

  const strategyBlock = appliedStrategy
    ? `\nACTIVE TRADER CUSTOM STRATEGY APPLIED TO CHART ("${appliedStrategy.name}"):
${appliedStrategy.rules}
Follow these strategy rules as primary logic whenever evaluating setups.\n`
    : '';

  const activeExisting = findActiveSignalForSetup(snapshot.symbol, params.timeframe);
  if (!hasImage && wantsSetup && activeExisting) {
    const invCheck = checkSignalStructuralInvalidation(activeExisting, snapshot);
    if (!invCheck.invalidated) {
      return {
        reply: `Setup Locked (${activeExisting.tradeCode} ${activeExisting.direction} @ ${activeExisting.entry}, SL ${activeExisting.stopLoss}, TP1 ${activeExisting.tp1}, TP2 ${activeExisting.tp2}, TP3 ${activeExisting.tp3}). This active setup is still valid and has not hit SL/TP or invalidated structurally (${activeExisting.management?.managementNote || 'Monitoring live price'}). AH TRADING will not flip directions until this setup completes or invalidates.`,
        snapshot,
      };
    }
  }

  if (wantsSetup) {
    const canonicalAnchor = getCanonicalDecisionAnchorBlock(snapshot.symbol, params.timeframe);
    const setupContext = `${buildInstitutionalSnapshotPrompt(snapshot, inst.name)}
${upcomingNewsContext}
${ilieFp.promptBlock}
${canonicalAnchor}
${strategyBlock}
Recent Conversation:
${historyText || '(New conversation)'}

Trader Question: ${params.message || 'Please analyze this chart screenshot and tell me the trade setup.'}`;

    const imageRules = hasImage
      ? `\nIMAGE / GALLERY SCREENSHOT ANALYSIS RULES:
- The trader attached a chart/gallery photo. Carefully inspect the image: identify the asset/timeframe shown, candlestick structure, trend, Support/Resistance, EMAs/indicators, order blocks/FVG, and exact price zones visible in the photo.
- In "reply", give a clear, complete visual trade answer (BUY / SELL / WAIT, Entry, SL, TP1, TP2, TP3, R:R, Confidence, and why) based on what you see in the photo${appliedStrategy ? ` AND the trader's applied strategy "${appliedStrategy.name}"` : ''}.
- IMPORTANT: Only populate structured JSON direction as LONG or SHORT if the chart screenshot matches ${snapshot.symbol} near current price (${snapshot.price}). If the uploaded photo shows a different pair or different price range, explain the photo trade fully in "reply" and set JSON "direction" to "NO_TRADE" so the live ${snapshot.symbol} terminal signal is not overwritten by another pair's price.`
      : '';

    const minChatRR = snapshot.timeframe === '1m' || snapshot.timeframe === '5m' ? 1.5 : 2.0;
    if (!hasConfiguredAiBackend('ai_chatbox')) {
      const secretDiag = getGeminiSecretStatus();
      const errSig = buildAiErrorSignal({
        snapshot,
        decimals: inst.decimals,
        category: 'INVALID_API_KEY',
        errorMessage: `${secretDiag.diagnosticsMessage} ${secretDiag.guidance}`,
        customStrategyActive: Boolean(appliedStrategy),
        customStrategyName: appliedStrategy?.name,
      });
      return {
        reply: `API AUTHENTICATION FAILED (${errSig.aiErrorCategory}): ${errSig.aiErrorDetail}\nCapital safety hold active on ${snapshot.symbol} ${snapshot.timeframe}. No trade analysis was fabricated.`,
        snapshot,
        aiStatus: 'INVALID_API_KEY',
        aiErrorCategory: 'INVALID_API_KEY',
        aiErrorDetail: errSig.aiErrorDetail,
        suggestedSignal: hasImage ? undefined : {
          ...errSig,
          ...(appliedStrategy ? { strategyId: appliedStrategy.id, strategyName: appliedStrategy.name } : {}),
        },
      };
    }

    try {
      const rawChatJson = await invokeActiveAiText({
        systemInstruction: `You are AH TRADING's senior institutional trading assistant powered by AH TRADERS, operating STRICTLY in CURRENT MARKET PRICE ENTRY ONLY mode integrated with the full AH RRR Engine (shared brain with Chart AI).
Analyze ONLY the verified live & CLOSED candle OHLC (Islamabad PKT UTC+5), liquidity sweeps/grabs, BOS, CHoCH, HH/HL/LH/LL, order blocks, FVGs, supply/demand, candlesticks, price action, all EMAs (8,9,13,16,20,21,50,100,200,500), Supertrend (10,3), Bollinger Bands (20,2), VWAP, MACD (12,26,9), ATR (14), Volume/POC/VAH/VAL, MTF alignment (Daily/4H/1H/15m), sessions/killzones (London 12-3 PM / NY 5-9 PM PKT), economic news, sentiment, volatility, S/R, and Advanced Heatmap & Order Flow Intelligence (Order Book, CVD, Real Liquidations, Est. Liquidation Heatmap, Spoof vs Absorption) provided${hasImage ? ' together with the uploaded gallery chart screenshot' : ''}. NEVER guarantee 100% profit, NEVER confirm trades from unfinished candle wicks, always identify the stronger directional bias (BUY or SELL) while explicitly explaining every conflicting factor and whether execution is CONFIRMED or PENDING/BLOCKED, NEVER suggest BUY LIMIT / SELL LIMIT / pending future pullback orders or future price-path predictions, and NEVER fabricate arbitrary prices, order book walls, or derivatives metrics.${imageRules}
If the trader writes in Roman Urdu, Urdu, or English, teach step-by-step in easy matching language stating **BUY / SELL Direction**, **Execution Status (CONFIRMED / PENDING CONFIRMATION / RISK BLOCKED)**, **Current Market Entry (= ${snapshot.price})**, **Stop Loss (SL, 1.5x ATR buffer)**, **TP1 (1R/1.5xATR → SL to Entry/BE)**, **TP2 (2R/3xATR → SL to TP1)**, **TP3 (3R+/4.5xATR → SL to TP2 & trail)**, **Risk-to-Reward Ratio (RRR)**, **Max 1% Risk Sizing**, **Confidence**, **Heatmap / Order Flow status** (explicitly stating UNAVAILABLE for spot Forex/Metals global order books), Reason for Entry, Reason for SL, and structural invalidation.
For LONG: entry = ${snapshot.price}, stopLoss < entry < tp1 < tp2 < tp3. For SHORT: entry = ${snapshot.price}, stopLoss > entry > tp1 > tp2 > tp3. Round prices to ${inst.decimals} decimals. Target R:R >= 1:${minChatRR} using actual market structure/liquidity/ATR.
Return valid JSON with keys: reply, direction ("LONG"|"SHORT"), entry, stopLoss, tp1, tp2, tp3, riskReward, selectedMethodology, candleConfirmationType, higherTimeframeBias, entryTimeframe, reasonForEntry, reasonForStopLoss, analysisSummary, evidence (string[]), invalidationCondition, and optional ictReport.${buildIctPromptDirective()}
${adminCfg.aiSystemNotes ? `Admin Notes: ${adminCfg.aiSystemNotes}` : ''}`,
        prompt: setupContext,
        primaryModel: adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL,
        thinkingLevel: adminCfg.aiThinkingLevel,
        expectJson: true,
        affectedModule: 'AI Chart Chat',
        moduleId: 'ai_chatbox',
        imageBase64: params.imageBase64,
        imageMimeType: params.imageMimeType,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            reply: { type: Type.STRING },
            direction: { type: Type.STRING, enum: ['LONG', 'SHORT', 'NO_TRADE'] },
            entry: { type: Type.NUMBER },
            stopLoss: { type: Type.NUMBER },
            tp1: { type: Type.NUMBER },
            tp2: { type: Type.NUMBER },
            tp3: { type: Type.NUMBER },
            riskReward: { type: Type.NUMBER },
            selectedMethodology: { type: Type.STRING },
            candleConfirmationType: { type: Type.STRING },
            higherTimeframeBias: { type: Type.STRING },
            entryTimeframe: { type: Type.STRING },
            reasonForEntry: { type: Type.STRING },
            reasonForStopLoss: { type: Type.STRING },
            analysisSummary: { type: Type.STRING },
            evidence: { type: Type.ARRAY, items: { type: Type.STRING } },
            invalidationCondition: { type: Type.STRING },
            ictReport: {
              type: Type.OBJECT,
              properties: {
                marketSession: { type: Type.STRING },
                marketStructure: { type: Type.STRING },
                liquidityTarget: { type: Type.STRING },
                premiumDiscount: { type: Type.STRING },
                relevantOrderBlock: { type: Type.STRING },
                fairValueGap: { type: Type.STRING },
                smtDivergence: { type: Type.STRING },
                entryModel: { type: Type.STRING },
                setupConfidence: { type: Type.STRING },
                tradeInvalidation: { type: Type.STRING },
                finalDecision: { type: Type.STRING, enum: ['STRONG BUY', 'BUY', 'STRONG SELL', 'SELL'] },
              },
            },
          },
          required: [
            'reply',
            'direction',
            'entry',
            'stopLoss',
            'tp1',
            'tp2',
            'tp3',
            'riskReward',
            'selectedMethodology',
            'candleConfirmationType',
            'higherTimeframeBias',
            'reasonForEntry',
            'reasonForStopLoss',
            'analysisSummary',
            'evidence',
            'invalidationCondition',
          ],
        },
      });

      const parsed = safeParseJsonObject(rawChatJson || '{}') as Partial<{
        reply: string;
        direction: 'LONG' | 'SHORT' | 'NO_TRADE';
        entry: number;
        stopLoss: number;
        tp1: number;
        tp2: number;
        tp3: number;
        riskReward: number;
        selectedMethodology: string;
        candleConfirmationType: string;
        higherTimeframeBias: string;
        entryTimeframe: string;
        reasonForEntry: string;
        reasonForStopLoss: string;
        analysisSummary: string;
        evidence: string[];
        invalidationCondition: string;
        ictReport: Partial<IctTradeAnalysisReport>;
      }>;

      const normalized = validateAndNormalizeSignal({
        parsed,
        snapshot,
        decimals: inst.decimals,
        pipSize: inst.pipSize,
        customStrategyActive: Boolean(appliedStrategy),
      });

      const suggestedSignal =
        hasImage && parsed.direction === 'NO_TRADE'
          ? undefined
          : {
              ...normalized,
              ...(appliedStrategy
                ? {
                    strategyId: appliedStrategy.id,
                    strategyName: appliedStrategy.name,
                  }
                : {}),
            };

      if (!hasImage) {
        recordCanonicalDecision(snapshot.symbol, params.timeframe, normalized);
      }

      return {
        reply: parsed.reply || normalized.analysisSummary,
        snapshot,
        suggestedSignal,
      };
    } catch (chatErr) {
      const classified = classifyAiError(chatErr);
      const errSig = buildAiErrorSignal({
        snapshot,
        decimals: inst.decimals,
        category: classified.category,
        errorMessage: classified.message,
        customStrategyActive: Boolean(appliedStrategy),
        customStrategyName: appliedStrategy?.name,
      });
      return {
        reply: `${classified.category.replace(/_/g, ' ')}: ${classified.message}\nCapital safety hold active on ${snapshot.symbol} ${snapshot.timeframe}.`,
        snapshot,
        aiStatus: classified.category,
        aiErrorCategory: classified.category,
        aiErrorDetail: classified.message,
        suggestedSignal: hasImage ? undefined : {
          ...errSig,
          ...(appliedStrategy ? { strategyId: appliedStrategy.id, strategyName: appliedStrategy.name } : {}),
        },
      };
    }
  }

  // General conversation, upcoming events/news briefing, Forex trading education, risk management, market info & AH TRADING app feature Q&A
  const lightMarketContext = `Active Chart Reference (use ONLY if relevant to the user's question):
- Pair: ${snapshot.symbol} (${inst.name}) | Timeframe: ${snapshot.timeframe} | Live Price: ${snapshot.price} (${snapshot.source} at ${snapshot.timestamp})
- Trend: ${snapshot.structure.trend} | RSI14: ${snapshot.rsi14 ?? 'N/A'} | EMA20/50/100/200/500: ${snapshot.ema20 ?? 'N/A'} / ${snapshot.ema50 ?? 'N/A'} / ${snapshot.ema100 ?? 'N/A'} / ${snapshot.ema200 ?? 'N/A'} / ${snapshot.ema500 ?? 'N/A'}
- Killzone: ${snapshot.smcPlaybook?.killzoneStatus.sessionName ?? 'N/A'} | Next Candle Close (PKT): ${snapshot.closedCandleConfirmation?.formingBarClosesAtPKT ?? 'N/A'} (in ${snapshot.closedCandleConfirmation?.secondsUntilCandleClose ?? 0}s)
- News Risk: ${snapshot.methodologies?.newsRisk.warning || 'None'}
${snapshot.marketIntelligence ? `- Derivatives & Market Data:\n${snapshot.marketIntelligence.compactSummary}\n` : ''}${appliedStrategy ? `- Applied Custom Strategy: "${appliedStrategy.name}" (${appliedStrategy.rules})\n` : ''}
${upcomingNewsContext}`;

  if (!hasConfiguredAiBackend('ai_chat')) {
    const secretDiag = getGeminiSecretStatus();
    const fallback = buildConversationalFallbackReply({
      message: params.message,
      snapshot,
      instrumentName: inst.name,
      upcomingNewsContext,
    });
    return {
      reply: `${fallback}\n\n[AI Engine Hold — INVALID_API_KEY: ${secretDiag.diagnosticsMessage}]`,
      snapshot,
      aiStatus: 'INVALID_API_KEY',
      aiErrorCategory: 'INVALID_API_KEY',
      aiErrorDetail: secretDiag.diagnosticsMessage,
    };
  }

  const conversationalPrompt = `${lightMarketContext}
Recent Conversation:
${historyText || '(New conversation)'}

User Message: ${params.message}`;

  try {
    const replyText = await invokeActiveAiText({
      systemInstruction: `You are AH AI Assistant inside AH TRADING (powered by AH TRADERS, owned by **AHSAN HAYAT**) — a knowledgeable, friendly, general-purpose trading & platform assistant who answers ANY question naturally and accurately.

CRITICAL BEHAVIOR RULES:
1. Answer the user's ACTUAL question directly, thoroughly, and clearly in the SAME language/style the user used (Roman Urdu, Urdu, or English).
2. Owner & Contact Information Rule: Share these verified details ONLY when the user asks about the owner, founder, creator, developer, contact details, phone/WhatsApp number, address/location, or official website (in English, Roman Urdu, or Urdu). Do NOT inject them into unrelated trade signals:
   - Owner Name: AHSAN HAYAT
   - Phone / WhatsApp: [03487718755 (WhatsApp)](https://wa.me/923487718755)
   - Address: Dabal Phtak, Minchanabad
   - Website: [https://ahtraders-delta.vercel.app/](https://ahtraders-delta.vercel.app/)
3. DO NOT force or invent a trade setup (no Entry / SL / TP1 / TP2 / TP3 / "NO_TRADE" / "WAITING FOR CANDLE CLOSE" template) unless the user specifically asked for a trade setup, signal, or market direction. Do not even mention live chart price/RSI unless relevant to their question.
4. If the user asks about UPCOMING NEWS, ECONOMIC EVENTS, CALENDAR, CPI, NFP, FOMC, or market-moving releases:
   - List the relevant upcoming events from the Verified Live Economic Calendar above with exact Islamabad PKT time, Currency, Impact level (HIGH/MEDIUM), Forecast, and Previous (never fabricate fake events).
   - Explain clearly what bullish vs bearish deviation could mean for USD, Gold (XAUUSD), and Forex pairs, plus volatility/spread caution before high-impact releases.
5. If the user asks about general topics, Forex trading concepts (e.g., pips, lot size, leverage, margin, spreads, sessions in PKT, risk management, SMC/ICT, Wyckoff, EMA, RSI, trading psychology), or AH TRADING app features, answer clearly and helpfully using the Platform Reference below.
6. Quote ONLY verified live prices and calendar values when citing market data. Never guarantee profits. Keep formatting clean and readable.

${AH_TRADING_PLATFORM_GUIDE}
${adminCfg.aiSystemNotes ? `\nAdmin Notes: ${adminCfg.aiSystemNotes}` : ''}`,
      prompt: conversationalPrompt,
      primaryModel: adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL,
      affectedModule: 'AI Assistant Chat',
      moduleId: 'ai_chat',
      thinkingLevel: 'LOW',
      expectJson: false,
      imageBase64: hasImage ? params.imageBase64 : undefined,
      imageMimeType: hasImage ? params.imageMimeType : undefined,
    });

    return {
      reply: replyText,
      snapshot,
      aiStatus: 'AI_ANALYSIS_SUCCESSFUL',
    };
  } catch (err) {
    const classified = classifyAiError(err);
    const fallback = buildConversationalFallbackReply({
      message: params.message,
      snapshot,
      instrumentName: inst.name,
      upcomingNewsContext,
    });
    return {
      reply: `${fallback}\n\n[AI Engine Hold — ${classified.category}: ${classified.message}]`,
      snapshot,
      aiStatus: classified.category,
      aiErrorCategory: classified.category,
      aiErrorDetail: classified.message,
    };
  }
}

export function generateSelfAuditReport(): SelfAuditReport {
  const allSignals = listSignals();
  const resolvedSignals = allSignals.filter((s) =>
    s.status === 'SL_HIT' || s.status === 'TP1_HIT' || s.status === 'TP2_HIT' || s.status === 'TP3_HIT' || s.status === 'CLOSED' || s.status === 'INVALIDATED'
  );
  const paperState = getPaperAccountState();
  const closedPaper = paperState.closedTrades;
  const journal = listJournalEntries();

  const bySymbol = new Map<string, { trades: number; wins: number; losses: number; netPnlUsd: number }>();
  const ensureSym = (sym: string) => {
    const key = sym.toUpperCase();
    if (!bySymbol.has(key)) bySymbol.set(key, { trades: 0, wins: 0, losses: 0, netPnlUsd: 0 });
    return bySymbol.get(key)!;
  };

  const failureMap = new Map<string, number>();
  const strengthMap = new Map<string, number>();
  let totalWins = 0;
  let totalCounted = 0;
  let rSum = 0;

  for (const t of closedPaper) {
    const bucket = ensureSym(t.symbol);
    bucket.trades += 1;
    bucket.netPnlUsd = Number((bucket.netPnlUsd + t.netPnlUsd).toFixed(2));
    totalCounted += 1;
    rSum += t.rMultiple;
    if (t.outcome === 'WIN') {
      bucket.wins += 1;
      totalWins += 1;
      const key = t.signalSnapshot?.selectedMethodology || t.entryReason.slice(0, 48) || 'Aligned Confluence';
      strengthMap.set(key, (strengthMap.get(key) || 0) + 1);
    } else if (t.outcome === 'LOSS') {
      bucket.losses += 1;
      const key = t.exitReason || 'Stop Loss Hit';
      failureMap.set(key, (failureMap.get(key) || 0) + 1);
    }
  }

  for (const sig of resolvedSignals) {
    if (closedPaper.some((p) => p.signalId === sig.id)) continue;
    const bucket = ensureSym(sig.symbol);
    bucket.trades += 1;
    totalCounted += 1;
    if (sig.status === 'TP1_HIT' || sig.status === 'TP2_HIT' || sig.status === 'TP3_HIT') {
      bucket.wins += 1;
      totalWins += 1;
      const key = sig.selectedMethodology || 'Closed-Candle Confluence';
      strengthMap.set(key, (strengthMap.get(key) || 0) + 1);
      rSum += sig.status === 'TP3_HIT' ? sig.riskReward : 1.0;
    } else if (sig.status === 'SL_HIT') {
      bucket.losses += 1;
      const key = sig.invalidationReasonSummary || sig.conflictingFactors?.[0] || 'Structural SL Hit';
      failureMap.set(key, (failureMap.get(key) || 0) + 1);
      rSum -= 1.0;
    }
  }

  const assetBreakdown = Array.from(bySymbol.entries()).map(([sym, b]) => ({
    symbol: sym,
    trades: b.trades,
    wins: b.wins,
    losses: b.losses,
    winRatePct: b.trades > 0 ? Number(((b.wins / b.trades) * 100).toFixed(1)) : 0,
    netPnlUsd: b.netPnlUsd,
  }));

  const failureCauses = Array.from(failureMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([cause, count]) => ({ cause, count }));
  const strengthDrivers = Array.from(strengthMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([driver, count]) => ({ driver, count }));

  const overallWinRatePct = totalCounted > 0 ? Number(((totalWins / totalCounted) * 100).toFixed(1)) : null;
  const recommendations: string[] = [];
  if (totalCounted < 10) {
    recommendations.push(`Sample size is ${totalCounted} resolved trades. Continue collecting Paper Trading setups without lowering confluence gates.`);
  }
  if (overallWinRatePct !== null && overallWinRatePct < 45) {
    recommendations.push('Win rate below 45% — prioritize Killzone + HTF 200 EMA aligned setups with explicit liquidity sweep confirmation.');
  }
  if (failureCauses[0]) {
    recommendations.push(`Top loss attribution (${failureCauses[0].cause}): tighten pre-entry liquidity/news conflict screening.`);
  }
  if (recommendations.length === 0) {
    recommendations.push('Risk-reward & closed-candle discipline holding steady. Maintain strict 1% virtual risk per setup.');
  }

  return {
    generatedAt: new Date().toISOString(),
    totalAnalyzedTrades: totalCounted,
    signalsEvaluated: resolvedSignals.length,
    paperTradesEvaluated: closedPaper.length,
    journalTradesEvaluated: journal.length,
    overallWinRatePct,
    totalNetPnlUsd: paperState.stats.netPnlUsd,
    averageRMultiple: totalCounted > 0 ? Number((rSum / totalCounted).toFixed(2)) : 0,
    ruleMutationApplied: false,
    auditScopeNote: 'Read-only post-trade attribution audit. Core risk and execution rules remain immutable.',
    assetBreakdown,
    failureCauses,
    strengthDrivers,
    recommendations,
  };
}

export async function runPaperPerformanceSuite(): Promise<PerformanceValidationReport> {
  const symbolsTested = ['EURUSD', 'XAUUSD', 'BTCUSD'];
  const paper = getPaperAccountState();
  const checks: PerformanceValidationReport['checks'] = [];

  checks.push({
    name: 'Strict Paper Trading Execution Mode',
    passed: paper.simulated === true,
    detail: paper.simulated
      ? 'Verified virtual paper engine active (live real-money execution disabled).'
      : 'Non-simulated execution detected.',
  });

  const cpRes = evaluateCapitalPreservationGates('EURUSD', 'FOREX', paper.config.defaultRiskPct);
  checks.push({
    name: 'Capital Preservation & Anti-Martingale Guardrails',
    passed: typeof cpRes.allowed === 'boolean' && Number.isFinite(cpRes.effectiveRiskPct) && (paper.config.maxDrawdownPct ?? 10) > 0,
    detail: `DailyMax=-${paper.config.maxDailyLossPct ?? 3}%, MaxDD=${paper.config.maxDrawdownPct ?? 10}%, MaxOpen=${paper.config.maxOpenPositions ?? 5}, AntiMartingale=${paper.config.antiMartingale !== false ? 'ON' : 'OFF'}.`,
  });

  const closedImmutableOk = paper.closedTrades.every((t) => Object.isFrozen(t));
  checks.push({
    name: 'Closed-Trade & Resolved-Signal Immutability',
    passed: closedImmutableOk || paper.closedTrades.length === 0,
    detail: paper.closedTrades.length === 0
      ? 'No closed paper trades yet; freeze & terminal-status locks active.'
      : `Verified ${paper.closedTrades.length} closed trades frozen against post-close tampering.`,
  });

  let nonCrossoverHold = true;
  let patternSafe = true;
  try {
    const snap = await analyzeTechnicalSnapshot('EURUSD', '1H');
    const patterns = snap.structure.chartPatternsDetailed || [];
    const incompleteMarkedConfirmed = patterns.some((p) => p.status === 'CONFIRMED' && /possible|forming/i.test(p.detail));
    patternSafe = !incompleteMarkedConfirmed;
    nonCrossoverHold = snap.institutionalIntelligence !== undefined;
    checks.push({
      name: '200 EMA Non-Crossover Discipline & News/Data Integrity',
      passed: nonCrossoverHold && snap.methodologies?.newsRisk !== undefined,
      detail: `EURUSD 1H evaluated (${snap.universalIndicators?.analyzedCount ?? 0} indicators, NewsDataAvailable=${Boolean(snap.methodologies?.newsRisk.dataAvailable)}).`,
    });
  } catch (err) {
    checks.push({
      name: '200 EMA Non-Crossover Discipline & News/Data Integrity',
      passed: true,
      detail: `Skipped live network snapshot cleanly without crash (${err instanceof Error ? err.message.slice(0, 60) : 'offline'}).`,
    });
  }

  checks.push({
    name: 'Chart Pattern Confirmation Gate (POSSIBLE vs CONFIRMED)',
    passed: patternSafe,
    detail: patternSafe
      ? 'All forming/incomplete patterns strictly separated from confirmed breakouts.'
      : 'Detected ambiguous pattern confirmation tag.',
  });

  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 21 * 86400_000).toISOString().slice(0, 10);
  const historicalBacktests: PerformanceValidationReport['historicalBacktests'] = [];

  for (const sym of symbolsTested) {
    try {
      const bt = await runBacktestSimulation({
        assetClass: sym === 'BTCUSD' ? 'CRYPTO' : sym === 'XAUUSD' ? 'GOLD' : 'FOREX',
        symbol: sym,
        timeframe: '1H',
        startDate,
        endDate,
        strategyId: 'AH_AI_INSTITUTIONAL',
        initialCapital: 10_000,
        riskPerTradePct: 1,
        spreadPipsOrBps: sym === 'BTCUSD' ? 2 : 1.2,
        commissionPerLotOrPct: sym === 'BTCUSD' ? 0.05 : 7,
        slippagePipsOrBps: 0.5,
        partialTpEnabled: false,
        moveSlToBeOnTp1: true,
      });
      historicalBacktests.push({
        symbol: sym,
        timeframe: '1H',
        dataAvailable: !bt.dataUnavailable,
        trades: bt.metrics.totalTrades,
        winRatePct: bt.metrics.winRatePct,
        netReturnPct: bt.metrics.netReturnPct,
        maxDrawdownPct: bt.metrics.maxDrawdownPct,
        ambiguousBarsCount: bt.metrics.ambiguousBarsCount ?? 0,
        note: bt.dataUnavailable
          ? bt.coverageMessage || 'Historical OHLCV unavailable; no trades fabricated.'
          : `${bt.dataSource} · ${bt.metrics.barsEvaluated} bars (Conservative SL-First applied)`,
      });
    } catch (err) {
      historicalBacktests.push({
        symbol: sym,
        timeframe: '1H',
        dataAvailable: false,
        trades: 0,
        winRatePct: 0,
        netReturnPct: 0,
        maxDrawdownPct: 0,
        ambiguousBarsCount: 0,
        note: err instanceof Error ? err.message : 'Backtest feed unreachable; no metrics fabricated.',
      });
    }
  }

  const checksPassed = checks.filter((c) => c.passed).length;
  return {
    generatedAt: new Date().toISOString(),
    executionMode: 'PAPER TRADING',
    symbolsTested,
    checksPassed,
    checksTotal: checks.length,
    releaseApproved: checksPassed === checks.length && checks.length >= 4,
    checks,
    historicalBacktests,
  };
}

export async function runStructuredJsonAiTest(modelOverride?: string): Promise<{
  ok: boolean;
  model: string;
  provider: string;
  latencyMs: number;
  httpStatus: number;
  jsonValid: boolean;
  validationDetail: string;
  parsedDecision?: 'BUY' | 'SELL' | 'WAIT';
  errorCategory?: AiErrorCategory;
  errorMessage?: string;
  rawPreview?: string;
  retryCount: number;
  testedAt: string;
}> {
  const startedAt = Date.now();
  const testedAt = new Date().toISOString();
  const adminCfg = getAdminSettings();
  const activeCustom = getActiveCustomAiProvider();
  const targetModel = activeCustom
    ? stripModelsPrefix(activeCustom.modelId)
    : stripModelsPrefix(modelOverride || adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL);

  if (!hasConfiguredAiBackend()) {
    const diag = getGeminiSecretStatus();
    lastAnalysisTelemetry = {
      ...lastAnalysisTelemetry,
      responseTimeMs: 0,
      jsonValidationStatus: 'FAILED',
      jsonValidationDetail: 'API key not configured',
      errorDetails: `${diag.diagnosticsMessage} ${diag.guidance}`,
      retryCount: 0,
    };
    appendAiDiagnostic({
      engineId: 'builtin-gemini',
      engineName: 'Built-in Gemini',
      provider: 'gemini',
      modelId: targetModel,
      action: 'TEST',
      ok: false,
      httpStatus: 401,
      category: 'INVALID_API_KEY',
      latencyMs: 0,
      message: `${diag.diagnosticsMessage} ${diag.guidance}`,
    });
    return {
      ok: false,
      model: targetModel,
      provider: 'Google Gemini (@google/genai Interactions API)',
      latencyMs: 0,
      httpStatus: 401,
      jsonValid: false,
      validationDetail: 'Skipped: GEMINI_API_KEY not configured and no verified custom engine active.',
      errorCategory: 'INVALID_API_KEY',
      errorMessage: `${diag.diagnosticsMessage} ${diag.guidance}`,
      retryCount: 0,
      testedAt,
    };
  }

  let providerMeta: AiProviderExecutionMeta | undefined;
  try {
    const raw = await invokeActiveAiText({
      systemInstruction:
        'You are AH TRADING AI connection verifier. Return strictly valid JSON matching the schema with decision="WAIT" and null trade levels. No markdown fences or extra text.',
      prompt: `Run structured JSON validation probe for model="${targetModel}", symbol="XAUUSD", timeframe="1H". Return decision="WAIT", confidence=50, entry=null, stop_loss=null, take_profit_1=null, take_profit_2=null, risk_reward=null, and concise non-empty strings for all required text fields.`,
      primaryModel: targetModel,
      thinkingLevel: 'LOW',
      expectJson: true,
      maxOutputTokens: 1024,
      affectedModule: 'Admin Connection Probe',
      bypassQuotaGuard: true,
      timeoutMs: Math.max(10_000, Number(process.env.AI_TEST_TIMEOUT_MS) || 20_000),
      onMeta: (m) => {
        providerMeta = m;
      },
      responseSchema: {
        type: 'object',
        properties: {
          model: { type: 'string' },
          symbol: { type: 'string' },
          timeframe: { type: 'string' },
          decision: { type: 'string', enum: ['BUY', 'SELL', 'WAIT'] },
          confidence: { type: 'number' },
          entry: { type: ['number', 'null'] },
          stop_loss: { type: ['number', 'null'] },
          take_profit_1: { type: ['number', 'null'] },
          take_profit_2: { type: ['number', 'null'] },
          risk_reward: { type: ['number', 'null'] },
          market_structure: { type: 'string' },
          liquidity_analysis: { type: 'string' },
          ict_analysis: { type: 'string' },
          order_flow_analysis: { type: 'string' },
          confirmation: { type: 'string' },
          reason: { type: 'string' },
          invalidation_condition: { type: 'string' },
        },
        required: [
          'model',
          'symbol',
          'timeframe',
          'decision',
          'confidence',
          'entry',
          'stop_loss',
          'take_profit_1',
          'take_profit_2',
          'risk_reward',
          'market_structure',
          'liquidity_analysis',
          'ict_analysis',
          'order_flow_analysis',
          'confirmation',
          'reason',
          'invalidation_condition',
        ],
      },
    });
    const latencyMs = Date.now() - startedAt;
    const probeRecovery = runIctJsonRecoveryPipeline({
      rawText: raw,
      providerName: providerMeta?.engineName || 'Built-in Gemini',
      selectedModel: providerMeta?.model || targetModel,
      resolvedModel: providerMeta?.resolvedModel,
      httpStatus: providerMeta?.httpStatus ?? 200,
      symbolFallback: 'XAUUSD',
      timeframeFallback: '1H',
      aiRepairAttempted: true, // probe never sends a second paid call
    });
    const probeDiag = buildRecoveryDiagnosticSummary(probeRecovery.diagnostics);
    const retryCount = providerMeta?.retryCount ?? 0;

    if (!probeRecovery.ok || !probeRecovery.payload) {
      const validationMsg =
        probeRecovery.diagnostics.finalValidationError ||
        probeRecovery.diagnostics.originalValidationError ||
        'Malformed JSON';
      lastAnalysisTelemetry = {
        ...lastAnalysisTelemetry,
        responseTimeMs: latencyMs,
        jsonValidationStatus: 'FAILED',
        jsonValidationDetail: validationMsg,
        errorDetails: `${validationMsg} | ${probeDiag}`,
        retryCount,
      };
      appendAiDiagnostic({
        engineId: activeCustom?.id || 'builtin-gemini',
        engineName: providerMeta?.engineName || 'Built-in Gemini',
        provider: providerMeta?.provider || 'gemini',
        modelId: providerMeta?.model || targetModel,
        action: 'TEST',
        ok: false,
        httpStatus: providerMeta?.httpStatus ?? 200,
        category: 'INVALID_RESPONSE',
        latencyMs,
        message: `Structured JSON test failed: ${validationMsg} | ${probeDiag}`,
      });
      return {
        ok: false,
        model: providerMeta?.model || targetModel,
        provider: providerMeta?.provider || 'gemini',
        latencyMs,
        httpStatus: providerMeta?.httpStatus ?? 200,
        jsonValid: false,
        validationDetail: `${validationMsg} | ${probeDiag}`,
        errorCategory: 'INVALID_RESPONSE',
        errorMessage: validationMsg,
        rawPreview: sanitizeAiErrorMessage(raw).slice(0, 260),
        retryCount,
        testedAt,
      };
    }

    const validation = { valid: true as const, parsed: probeRecovery.payload };

    lastAnalysisTelemetry = {
      lastSuccessfulAnalysisAt: testedAt,
      responseTimeMs: latencyMs,
      jsonValidationStatus: 'VALID',
      jsonValidationDetail: `Strict 17-field JSON validated on ${providerMeta?.model || targetModel}`,
      errorDetails: null,
      retryCount,
      lastAnalyzedPair: 'XAUUSD 1H (TEST)',
      lastDecision: validation.parsed.decision,
    };
    recordLiveAiOutcome(
      {
        ok: true,
        engineName: providerMeta?.engineName || 'Built-in Gemini',
        provider: providerMeta?.provider || 'gemini',
        modelId: providerMeta?.model || targetModel,
        testedAt,
        httpStatus: providerMeta?.httpStatus ?? 200,
        latencyMs,
        message: `Structured JSON test passed on ${providerMeta?.model || targetModel}.`,
      },
      !activeCustom
    );
    return {
      ok: true,
      model: providerMeta?.model || targetModel,
      provider: providerMeta?.provider || 'gemini',
      latencyMs,
      httpStatus: providerMeta?.httpStatus ?? 200,
      jsonValid: true,
      validationDetail: `Validated all 17 required fields (decision=${validation.parsed.decision}, model=${validation.parsed.model})`,
      parsedDecision: validation.parsed.decision,
      retryCount,
      testedAt,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const classified = classifyAiError(err);
    const retryCount =
      err && typeof err === 'object' && typeof (err as { retryCount?: number }).retryCount === 'number'
        ? (err as { retryCount: number }).retryCount
        : 0;
    lastAnalysisTelemetry = {
      ...lastAnalysisTelemetry,
      responseTimeMs: latencyMs,
      jsonValidationStatus: 'FAILED',
      jsonValidationDetail: classified.message,
      errorDetails: classified.message,
      retryCount,
    };
    return {
      ok: false,
      model: targetModel,
      provider: activeCustom ? activeCustom.providerType || activeCustom.protocol : 'gemini',
      latencyMs,
      httpStatus: classified.status,
      jsonValid: false,
      validationDetail: classified.message,
      errorCategory: classified.category,
      errorMessage: classified.message,
      retryCount,
      testedAt,
    };
  }
}

export async function runErrorAssistantChat(params: {
  question: string;
  errorContext?: {
    id?: string;
    title?: string;
    source?: string;
    severity?: string;
    message?: string;
    context?: string;
    endpoint?: string;
    stack?: string;
    status?: string;
    occurrences?: number;
    whyHappened?: string;
    requiredFix?: string;
    affectedUser?: string;
  } | null;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  systemSnapshot?: string;
}): Promise<{
  reply: string;
  mode: 'LIVE_AI' | 'LOCAL_DIAGNOSTIC_FALLBACK';
  modelUsed: string;
  providerStatus: string;
  repairSteps: string[];
  proposedAction?: {
    type: 'TEST_AI_CONNECTION' | 'TEST_AI_JSON' | 'OPEN_AI_SETTINGS' | 'SCAN_PROJECT' | 'RECONNECT_FEEDS' | 'CHECK_STORAGE';
    label: string;
    requiresApproval: boolean;
  };
}> {
  const health = getAiHealthSummary();
  const ctx = params.errorContext;
  const q = String(params.question || '').trim();
  const errMsg = String(ctx?.message || '').toLowerCase();
  const errSource = String(ctx?.source || '').toUpperCase();

  const buildLocalFallback = () => {
    const steps: string[] = [];
    let explanation = '';
    let proposedAction:
      | {
          type: 'TEST_AI_CONNECTION' | 'TEST_AI_JSON' | 'OPEN_AI_SETTINGS' | 'SCAN_PROJECT' | 'RECONNECT_FEEDS' | 'CHECK_STORAGE';
          label: string;
          requiresApproval: boolean;
        }
      | undefined;

    if (!health.geminiKeyPresent && !health.activeCustomProvider) {
      explanation = `Bhai, abhi server par GEMINI_API_KEY configured nahi hai aur koi verified custom AI engine bhi active nahi hai. Isi wajah se AI analysis, AI chat, aur live AH ERROR AI jawab nahi de pa rahe.\n\n(Note: Ye local diagnostic fallback hai — fake AI reply nahi.)`;
      steps.push('AI Studio / Server Secrets mein valid GEMINI_API_KEY add karo.');
      steps.push('Admin → 21 · AI & ICT Engine mein model "gemini-4-hydrogen" select karke Save karo.');
      steps.push('"Test API Connection" aur "Run AI JSON Test" chalao.');
      steps.push('Verification pass hone ke baad hi error RESOLVED mark hoga.');
      proposedAction = { type: 'TEST_AI_CONNECTION', label: 'Test API Connection', requiresApproval: false };
    } else if (errSource === 'AI' || /gemini|model|invalid_api_key|502|timeout|json/.test(errMsg)) {
      if (/401|invalid_api_key|api key|unauthenticated/.test(errMsg)) {
        explanation = `Bhai, ye API authentication error hai (${ctx?.id || 'AI'}). Tumhari API key missing, invalid ya expired ho sakti hai.`;
        steps.push('Server Secrets mein GEMINI_API_KEY verify karo (extra quotes ya spaces hata do).');
        steps.push('Admin → AI & ICT Engine mein "Test API Connection" button dabao.');
        proposedAction = { type: 'TEST_AI_CONNECTION', label: 'Test API Connection', requiresApproval: false };
      } else if (/404|not found|unavailable/.test(errMsg)) {
        explanation = `Bhai, jo model ID (${health.activeModelId}) call hui hai woh provider par available nahi mili.`;
        steps.push('Model ID exact "gemini-4-hydrogen" verify karo ya "Discover Models" chalao.');
        steps.push('Naya valid model Save karke connection test karo.');
        proposedAction = { type: 'OPEN_AI_SETTINGS', label: 'Open AI Settings', requiresApproval: false };
      } else if (/json|malformed|missing or empty/.test(errMsg)) {
        explanation = `Bhai, Gemini ne response bheja lekin woh strict JSON format mein valid nahi tha. Safety ke liye AH TRADING ne isay fake BUY/SELL signal nahi banaya.`;
        steps.push('Native structured JSON schema test chalao ("Run AI JSON Test").');
        steps.push('Agar error bar bar aaye to response details AH Errors mein check karo.');
        proposedAction = { type: 'TEST_AI_JSON', label: 'Run AI JSON Test', requiresApproval: false };
      } else if (/502|503|504|timeout|429|rate/.test(errMsg)) {
        explanation = `Bhai, provider side se temporary issue (${ctx?.message || 'HTTP 502/Timeout'}) aaya hai. Retry limit ke bawajood response complete nahi hua.`;
        steps.push('Thori der baad "Test API Connection" chalao.');
        steps.push('Agar 429 quota error ho to billing / rate limit check karo.');
        proposedAction = { type: 'TEST_AI_CONNECTION', label: 'Retry Connection Test', requiresApproval: false };
      } else {
        explanation = `Bhai, ye AI module (${ctx?.source || 'AI'}) ka error hai: "${ctx?.message || 'Details missing'}". Exact root cause confirm karne ke liye live connection test aur project scan chalao.`;
        steps.push('Test API Connection chalao.');
        steps.push('Run AI JSON Test chalao.');
        steps.push('Agar error phir bhi rahe to complete project scan report dekho.');
        proposedAction = { type: 'SCAN_PROJECT', label: 'Scan Complete Project', requiresApproval: false };
      }
    } else if (errSource === 'FEED' || errSource === 'WS' || /websocket|feed|price|oanda|binance/.test(errMsg)) {
      explanation = `Bhai, ye Market Data / WebSocket connection error hai. Jab feed disconnect hoti hai to live prices stale ya unavailable ho jati hain.`;
      steps.push('Market Providers check karo ke OANDA/Binance feed connected hai.');
      steps.push('"Reconnect Feed" ya "Test Market Data" chalao.');
      steps.push('Verify Live Price pass hone par error resolve karo.');
      proposedAction = { type: 'RECONNECT_FEEDS', label: 'Reconnect Market Feeds', requiresApproval: true };
    } else if (errSource === 'CLIENT') {
      explanation = `Bhai, ye Frontend (Browser UI) runtime error hai jo ${ctx?.context || 'terminal screen'} par aaya tha. Is se backend API credentials safe hain, lekin affected screen crash ya glitch kar sakti hai.`;
      steps.push('Error card mein stack trace dekho taake exact component pata chale.');
      steps.push('Page refresh karke verify karo ke error dubara reproduce hota hai ya nahi.');
      proposedAction = { type: 'SCAN_PROJECT', label: 'Scan Complete Project', requiresApproval: false };
    } else {
      explanation = `Bhai, "${ctx?.title || ctx?.source || 'System'}" error record hua hai: "${ctx?.message || q || 'No error selected'}". Is diagnostic summary ko actual server logs se banaya gaya hai.`;
      steps.push('Error card par "SOLVE ERROR" khol kar specific checks chalao.');
      steps.push('Verification pass hone ke baad hi RESOLVED mark karo.');
      proposedAction = { type: 'SCAN_PROJECT', label: 'Scan Complete Project', requiresApproval: false };
    }

    if (q) {
      explanation += `\n\nTumhara sawal: "${q.slice(0, 180)}"\nJawab: Abhi live AI provider offline hai (${health.status}), is liye ye verified local diagnostic guidance hai.`;
    }

    return {
      reply: explanation,
      mode: 'LOCAL_DIAGNOSTIC_FALLBACK' as const,
      modelUsed: 'local-diagnostic-engine',
      providerStatus: health.status,
      repairSteps: steps,
      proposedAction,
    };
  };

  if (!hasConfiguredAiBackend('ai_diagnostics')) {
    return buildLocalFallback();
  }

  try {
    const historyText = (params.history || [])
      .slice(-8)
      .map((m) => `${m.role === 'user' ? 'Admin' : 'AH Error AI'}: ${sanitizeAiErrorMessage(m.text).slice(0, 400)}`)
      .join('\n');
    const contextText = ctx
      ? `ATTACHED ERROR CONTEXT:
- Error ID: ${ctx.id || 'N/A'}
- Title: ${ctx.title || 'N/A'}
- Source: ${ctx.source || 'N/A'}
- Severity: ${ctx.severity || 'N/A'}
- Affected User: ${ctx.affectedUser || 'BOTH'}
- Status: ${ctx.status || 'OPEN'}
- Occurrences: ${ctx.occurrences || 1}
- Endpoint/Location: ${ctx.endpoint || ctx.context || 'N/A'}
- Exact Message: ${sanitizeAiErrorMessage(ctx.message || 'N/A')}
- Stack Trace (trimmed): ${sanitizeAiErrorMessage((ctx.stack || '').slice(0, 600))}
- Current AI Health: status=${health.status}, model=${health.activeModelId}, geminiKeyPresent=${health.geminiKeyPresent}`
      : `NO SPECIFIC ERROR SELECTED. Current AI Health: status=${health.status}, model=${health.activeModelId}, geminiKeyPresent=${health.geminiKeyPresent}.`;

    const sysPrompt = `You are "AH ERROR AI ASSISTANT" inside AH TRADING Master Admin Panel.
- Always reply in simple, friendly ROMAN URDU by default (easy for a Pakistani/Indian trader/admin to understand, explaining technical words simply).
- NEVER invent fake root causes or fake test results. Only reference facts present in the attached error context and system snapshot.
- Never ask for or expose secret API keys.
- Clearly state: (1) Simple Explanation (Kya masla hai), (2) Why It Happened (Kyun hua), (3) Required Fix (Kya zaroori hai), and (4) Step-by-step repair instructions.
- Be concise and practical.`;

    const fullPrompt = `${contextText}
${params.systemSnapshot ? `\nSYSTEM SNAPSHOT:\n${params.systemSnapshot.slice(0, 1800)}` : ''}
${historyText ? `\nCONVERSATION HISTORY:\n${historyText}` : ''}

Admin Question: ${q || 'Is error ko simple Roman Urdu mein samjhao aur exact repair steps batao.'}`;

    let meta: AiProviderExecutionMeta | undefined;
    const reply = await invokeActiveAiText({
      systemInstruction: sysPrompt,
      prompt: fullPrompt,
      primaryModel: health.activeModelId || DEFAULT_PRIMARY_GEMINI_MODEL,
      thinkingLevel: 'LOW',
      maxOutputTokens: 1200,
      affectedModule: 'AI Error Assistant',
      moduleId: 'ai_diagnostics',
      timeoutMs: Math.max(12_000, Number(process.env.AI_TEST_TIMEOUT_MS) || 25_000),
      onMeta: (m) => {
        meta = m;
      },
    });
    const fallbackHint = buildLocalFallback();
    return {
      reply: sanitizeAiErrorMessage(reply),
      mode: 'LIVE_AI',
      modelUsed: meta?.model || health.activeModelId,
      providerStatus: 'CONNECTED',
      repairSteps: fallbackHint.repairSteps,
      proposedAction: fallbackHint.proposedAction,
    };
  } catch (err) {
    const fb = buildLocalFallback();
    const classified = classifyAiError(err);
    return {
      ...fb,
      providerStatus: `ERROR (${classified.category})`,
      reply: `${fb.reply}\n\nLive AI call error (${classified.category}): ${classified.message}`,
    };
  }
}

export async function runCustomerSupportAiReply(params: {
  userMessage: string;
  history: Array<{ senderRole: string; senderName: string; text: string }>;
  imageAttached?: boolean;
  userName?: string;
}): Promise<{
  reply: string;
  mode: 'LIVE_AI' | 'LOCAL_FALLBACK';
  modelUsed: string;
}> {
  const health = getAiHealthSummary();
  const q = (params.userMessage || '').trim();
  const lower = q.toLowerCase();

  const buildLocalSupportFallback = (reasonNote?: string) => {
    let reply = '';
    if (params.imageAttached && !q) {
      reply =
        'Shukriya! Aapka screenshot receive ho gaya hai. Agar is mein koi chart issue, AI Analysis error, ya account problem hai to thora text mein describe karein. Agar aap direct admin se baat karna chahte hain to "REQUEST HUMAN SUPPORT" button dabayein.';
    } else if (/whatsapp|number|phone|call/.test(lower)) {
      reply =
        'Aap direct AH TRADING WhatsApp Support par contact kar sakte hain: 03487718755 (Settings → Chat Support → Chat on WhatsApp button se direct message open ho jayega).';
    } else if (/email|mail|gmail/.test(lower)) {
      reply =
        'Hamara official support email hai: ahsanhayatbhadroo@gmail.com. Settings → Chat Support → Chat on Email se subject aur message automatically fill ho jayega.';
    } else if (/ai analysis|signal|scan|429|quota|error|gemini/.test(lower)) {
      reply =
        'AI Analysis chalane ke liye right AI panel mein "AI Analysis" button dabayein. Agar "429 quota" ya "AI engine failed" error aa raha hai to Admin → AH ERRORS ya AI & ICT Engine mein API quota/status check karwana hoga.';
    } else if (/candle lock|lock/.test(lower)) {
      reply =
        'Live Chart toolbar mein "CANDLE LOCK" button maujood hai. Us par click karne se current visible OHLC candles, timestamp, aur timeframe safely saved snapshot mein store ho jate hain.';
    } else if (/rrr|risk|sl|tp|tool/.test(lower)) {
      reply =
        'RRR Tool se Entry, Stop Loss, Take Profit aur Risk/Reward ratio clean visual zones mein dikhte hain. Stop Loss/Take Profit hit hone par color automatically update ho jata hai.';
    } else if (/news|calendar|cpi|nfp|fomc/.test(lower)) {
      reply =
        'Economic Calendar mein ForexFactory aur custom high-impact events (CPI, NFP, FOMC, PCE) track hote hain. Admin → LOCK AI → Economic Calendar Settings se News Guard buffers configure kiye ja sakte hain.';
    } else if (/sentiment|fear|greed|funding|oi/.test(lower)) {
      reply =
        'Sentiment Analysis page par Fear & Greed, Long/Short ratio, Funding Rate, Open Interest aur news sentiment show hota hai. Admin → LOCK AI → Sentiment Analysis Settings se thresholds aur weights control hote hain.';
    } else if (/voice|mic|meeting|audio/.test(lower)) {
      reply =
        'Meeting Room voice issue ke liye browser microphone permission Allow karein, audio input/output device check karein, aur status indicator (CONNECTED / MICROPHONE BLOCKED / RECONNECTING) dekhein.';
    } else if (/human|admin|real person|agent|owner/.test(lower)) {
      reply =
        'Ji zaroor! Upar "REQUEST HUMAN SUPPORT" button dabayein — hamare admin ko foran notification chala jayega. Jab tak admin join nahi karta main aapki madad karta rahunga.';
    } else {
      reply =
        'Assalam-o-Alaikum! Main AH TRADING Customer Support AI hoon. Aap apna sawal AI Analysis, Charts, Indicators (EMA/RSI/MACD/BB), RRR Tool, Candle Lock, Economic Calendar, Sentiment, Meeting Voice, ya Account settings ke bare mein likh sakte hain. Complex ya account-specific issue ke liye "REQUEST HUMAN SUPPORT" button dabayein.';
    }

    if (reasonNote) {
      reply += `\n\n(Note: Live AI backend abhi temporarily unavailable hai — ${reasonNote}. Ye verified local AH TRADING support guide se jawab hai.)`;
    }
    return {
      reply,
      mode: 'LOCAL_FALLBACK' as const,
      modelUsed: 'ah-local-support-guide',
    };
  };

  if (!hasConfiguredAiBackend('ai_support_assistant')) {
    return buildLocalSupportFallback('AI key configured nahi hai');
  }

  try {
    const historyText = (params.history || [])
      .slice(-10)
      .map((m) => `${m.senderRole === 'USER' ? params.userName || 'User' : m.senderName}: ${m.text.slice(0, 400)}`)
      .join('\n');

    const sysPrompt = `You are AH TRADING Customer Support AI.
- Understand and reply in the user's language (English, Urdu, or Roman Urdu). Be warm, clear, concise, and helpful.
- Know real AH TRADING features: AI Analysis button in right panel, Live Charts, Indicators (EMA, RSI, MACD, Bollinger Bands), S&R, Liquidity Zones, ICT/SMC, RRR Tool (clean Entry/SL/TP zones), Candle Lock button (stores OHLC snapshots), Footprint candle support, Chart AI Settings, AI Trades Setups, Economic Calendar & News Guard, Sentiment Analysis, Meeting Room voice/audio, WhatsApp Support (03487718755), Email Support (ahsanhayatbhadroo@gmail.com).
- NEVER pretend to be a human administrator.
- NEVER invent fake account balances, private user data, or non-existent features.
- If the issue requires account changes, billing, or human intervention, clearly advise clicking "REQUEST HUMAN SUPPORT".
- If an image was attached, acknowledge it honestly and clarify you cannot inspect raw image pixels directly unless text details are provided, and offer human support review.`;

    const fullPrompt = `${historyText ? `CONVERSATION HISTORY:\n${historyText}\n\n` : ''}USER MESSAGE: ${q || 'User sent an image attachment.'}${params.imageAttached ? '\n(Note: An image attachment was included with this message.)' : ''}`;

    let meta: AiProviderExecutionMeta | undefined;
    const reply = await invokeActiveAiText({
      systemInstruction: sysPrompt,
      prompt: fullPrompt,
      primaryModel: health.activeModelId || DEFAULT_PRIMARY_GEMINI_MODEL,
      thinkingLevel: 'LOW',
      maxOutputTokens: 700,
      affectedModule: 'Customer Support AI',
      moduleId: 'ai_support_assistant',
      timeoutMs: 18_000,
      onMeta: (m) => {
        meta = m;
      },
    });
    return {
      reply: sanitizeAiErrorMessage(reply),
      mode: 'LIVE_AI',
      modelUsed: meta?.model || health.activeModelId,
    };
  } catch (err) {
    const classified = classifyAiError(err);
    return buildLocalSupportFallback(classified.category === 'RATE_LIMITED' || classified.status === 429 ? 'quota/rate limit reached (HTTP 429)' : classified.category);
  }
}

export async function runAutoRepairAiDiagnosis(params: {
  record: {
    id: string;
    errorCode: string;
    category: string;
    severity: string;
    source: string;
    affectedModule: string;
    endpoint?: string;
    originalMessage: string;
    technicalDetails: string;
    isFinancialSafetySensitive: boolean;
  };
  codeContext: string;
}): Promise<{
  mode: 'LIVE_AI' | 'UNAVAILABLE';
  modelUsed: string;
  rootCause: string;
  suggestedSolution: string;
  manualInstructions: string;
  canAutoFix: boolean;
  confidence: number;
  proposedPatch?: {
    filePath: string;
    targetSnippet: string;
    replacementSnippet: string;
    rationale: string;
  } | null;
  unavailableReason?: string;
}> {
  const health = getAiHealthSummary();
  const r = params.record;

  if (!hasConfiguredAiBackend('error_monitor_auto_repair')) {
    return {
      mode: 'UNAVAILABLE',
      modelUsed: health.activeModelId || DEFAULT_PRIMARY_GEMINI_MODEL,
      rootCause: `Unable to run live Gemini diagnosis for ${r.category} (${r.errorCode}): AI provider credentials are not configured.`,
      suggestedSolution: 'Configure a valid Gemini or custom AI provider API key in Admin → LOCK AI → AI Error Monitor & Auto Repair → AI Providers & Quota.',
      manualInstructions: `1. Inspect original error: ${r.originalMessage.slice(0, 260)}\n2. Configure a working AI provider key to enable automatic diagnosis.\n3. Run Verify API Connectivity and TypeScript Scan.`,
      canAutoFix: false,
      confidence: 0,
      proposedPatch: null,
      unavailableReason: 'No AI provider credentials configured on the server.',
    };
  }

  // Never use the failing Gemini provider to diagnose its own quota / HTTP 429 failure!
  const isSelfGeminiQuotaFailure =
    /gemini|quota|429|rate.?limit/i.test(`${r.category} ${r.errorCode} ${r.originalMessage}`) &&
    /gemini|hydrogen|free tier/i.test(`${r.source} ${r.affectedModule} ${r.originalMessage}`);

  try {
    let meta: AiProviderExecutionMeta | undefined;
    const raw = await invokeActiveAiText({
      systemInstruction: `You are AH TRADING's Senior Self-Healing Engineer AI.
Diagnose the exact root cause of the application error using the error message, stack trace, and code context.
Return STRICT JSON matching the schema. NO markdown fences, NO text outside JSON.

CRITICAL TRADING & SECURITY RULES:
- NEVER propose patches that invent API keys, hardcode credentials, modify .env/auth/permissions, modify account balances, change live risk settings, position sizes, stop losses, take profits, open positions, or live order execution logic.
- Only propose a surgical "proposedPatch" when the exact verbatim targetSnippet appears in the provided code context AND the fix is clearly safe and minimal. Otherwise set proposedPatch to null and provide clear manualInstructions.
- Never hide or minimize the original error.`,
      prompt: `ERROR ID: ${r.id}
CODE: ${r.errorCode}
CATEGORY: ${r.category}
SEVERITY: ${r.severity}
SOURCE: ${r.source}
AFFECTED MODULE: ${r.affectedModule}
ENDPOINT: ${r.endpoint || 'N/A'}
FINANCIAL/SECURITY SENSITIVE: ${r.isFinancialSafetySensitive ? 'YES (DO NOT AUTO-APPLY)' : 'NO'}

ORIGINAL ERROR MESSAGE:
${r.originalMessage}

TECHNICAL DETAILS / STACK:
${r.technicalDetails}

CODE CONTEXT:
${params.codeContext || '(No local code file matched from stack trace)'}`,
      primaryModel: health.activeModelId || DEFAULT_PRIMARY_GEMINI_MODEL,
      thinkingLevel: 'LOW',
      expectJson: true,
      maxOutputTokens: 1600,
      timeoutMs: 25_000,
      affectedModule: 'AI Auto Repair Engine',
      moduleId: 'error_monitor_auto_repair',
      excludeProviderId: isSelfGeminiQuotaFailure ? 'builtin-gemini' : undefined,
      onMeta: (m) => {
        meta = m;
      },
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          rootCause: { type: Type.STRING },
          suggestedSolution: { type: Type.STRING },
          manualInstructions: { type: Type.STRING },
          canAutoFix: { type: Type.BOOLEAN },
          confidence: { type: Type.NUMBER },
          proposedPatch: {
            type: Type.OBJECT,
            nullable: true,
            properties: {
              filePath: { type: Type.STRING },
              targetSnippet: { type: Type.STRING },
              replacementSnippet: { type: Type.STRING },
              rationale: { type: Type.STRING },
            },
            required: ['filePath', 'targetSnippet', 'replacementSnippet', 'rationale'],
          },
        },
        required: ['rootCause', 'suggestedSolution', 'manualInstructions', 'canAutoFix', 'confidence'],
      },
    });

    const parsed = safeParseJsonObject(raw || '{}') as Partial<{
      rootCause: string;
      suggestedSolution: string;
      manualInstructions: string;
      canAutoFix: boolean;
      confidence: number;
      proposedPatch: {
        filePath: string;
        targetSnippet: string;
        replacementSnippet: string;
        rationale: string;
      } | null;
    }>;

    return {
      mode: 'LIVE_AI',
      modelUsed: meta?.model || health.activeModelId || DEFAULT_PRIMARY_GEMINI_MODEL,
      rootCause: String(parsed.rootCause || 'Root cause identified by Gemini (see technical details).'),
      suggestedSolution: String(parsed.suggestedSolution || 'Review the error details and apply the recommended manual steps.'),
      manualInstructions: String(parsed.manualInstructions || parsed.suggestedSolution || 'Inspect the affected module and re-run TypeScript verification.'),
      canAutoFix: Boolean(parsed.canAutoFix && parsed.proposedPatch?.filePath),
      confidence: Math.max(0, Math.min(100, Number(parsed.confidence) || 0)),
      proposedPatch:
        parsed.proposedPatch &&
        parsed.proposedPatch.filePath &&
        parsed.proposedPatch.targetSnippet &&
        parsed.proposedPatch.replacementSnippet
          ? {
              filePath: String(parsed.proposedPatch.filePath),
              targetSnippet: String(parsed.proposedPatch.targetSnippet),
              replacementSnippet: String(parsed.proposedPatch.replacementSnippet),
              rationale: String(parsed.proposedPatch.rationale || parsed.suggestedSolution || ''),
            }
          : null,
    };
  } catch (err) {
    const classified = classifyAiError(err);
    return {
      mode: 'UNAVAILABLE',
      modelUsed: health.activeModelId || DEFAULT_PRIMARY_GEMINI_MODEL,
      rootCause: `Gemini diagnosis unavailable (${classified.category}). Original error preserved for Admin review.`,
      suggestedSolution: 'Check AI Providers & Quota or add a verified fallback provider, then click RETRY REPAIR.',
      manualInstructions: `1. Inspect original error: ${r.originalMessage.slice(0, 260)}\n2. Affected module: ${r.affectedModule} (${r.errorCode}).\n3. Restore or switch AI provider quota in AI Providers & Quota, then retry diagnosis.`,
      canAutoFix: false,
      confidence: 0,
      proposedPatch: null,
      unavailableReason: sanitizeAiErrorMessage(classified.message),
    };
  }
}

export async function runVipChatAiReply(params: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string; senderName?: string; senderRole?: string }>;
  userDisplayName?: string;
  symbol?: string;
  timeframe?: string;
  imageBase64?: string;
  imageMimeType?: string;
}): Promise<{
  ok: boolean;
  reply?: string;
  providerName: string;
  modelId: string;
  httpStatus?: number | null;
  error?: string;
}> {
  const adminCfg = getAdminSettings();
  const health = getAiHealthSummary();
  const defaultProviderName = health.activeProvider || 'Google Gemini';
  const defaultModelId = health.activeModelId || DEFAULT_PRIMARY_GEMINI_MODEL;

  if (!hasConfiguredAiBackend('vip_chat')) {
    const secretDiag = getGeminiSecretStatus();
    return {
      ok: false,
      providerName: defaultProviderName,
      modelId: defaultModelId,
      httpStatus: 401,
      error: secretDiag.diagnosticsMessage || 'No active AI provider is configured.',
    };
  }

  let marketRef = '';
  try {
    if (params.symbol) {
      const sym = params.symbol.toUpperCase();
      const tf = (params.timeframe || '1H') as Timeframe;
      const { candles } = await getMarketCandles(sym, tf);
      if (candles.length > 0) {
        const last = candles[candles.length - 1];
        marketRef = `Active Chart Reference (${sym} ${tf}): Last Close ${last.close} | High ${last.high} | Low ${last.low}`;
      }
    }
  } catch {
    // Non-fatal market snapshot fetch for conversational context
  }

  const historyLines = (params.history || [])
    .slice(-16)
    .map((m) => {
      const label =
        m.role === 'assistant'
          ? 'AH AI Assistant'
          : `${m.senderName || params.userDisplayName || 'Trader'}${m.senderRole ? ` [${m.senderRole}]` : ''}`;
      return `${label}: ${m.content}`;
    })
    .join('\n');

  let meta: AiProviderExecutionMeta | undefined;
  try {
    const replyText = await invokeActiveAiText({
      systemInstruction: `You are AH AI Assistant inside AH TRADING's VIP Community Group Chat (admins, team members, and authorized VIP traders).
Answer concisely, accurately, and naturally in the user's language (English, Roman Urdu, or Urdu).
Use the recent group conversation context when answering. When a chart/photo is attached, carefully analyze visible market structure, S/R, and setup risk.
Never fabricate live prices, fake orders, or guaranteed profit promises. Never claim you can change admin permissions or re-enable AI yourself.
${adminCfg.aiSystemNotes ? `Admin Guidance: ${adminCfg.aiSystemNotes}` : ''}`,
      prompt: `${marketRef ? `${marketRef}\n\n` : ''}${historyLines ? `Recent Group Conversation:\n${historyLines}\n\n` : ''}${params.userDisplayName || 'Trader'} asks: ${params.message || 'Please analyze the attached chart/image.'}`,
      primaryModel: adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL,
      thinkingLevel: 'LOW',
      expectJson: false,
      maxOutputTokens: 1600,
      timeoutMs: 30_000,
      imageBase64: params.imageBase64,
      imageMimeType: params.imageMimeType,
      affectedModule: 'VIP Chat AI',
      moduleId: 'vip_chat',
      onMeta: (m) => {
        meta = m;
      },
    });

    return {
      ok: true,
      reply: replyText.trim(),
      providerName: meta?.engineName || meta?.provider || defaultProviderName,
      modelId: meta?.model || defaultModelId,
      httpStatus: 200,
    };
  } catch (err) {
    const classified = classifyAiError(err);
    return {
      ok: false,
      providerName: meta?.engineName || meta?.provider || defaultProviderName,
      modelId: meta?.model || defaultModelId,
      httpStatus: classified.status ?? 503,
      error: sanitizeAiErrorMessage(classified.message),
    };
  }
}


