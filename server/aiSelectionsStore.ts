import fs from 'node:fs';
import path from 'node:path';
import type {
  AiModelAvailabilityStatus,
  AiModuleId,
  AiSelectionsOverviewResponse,
  AiSelectionStatus,
  FallbackModelTarget,
  ModuleAiAssignment,
  PreviousModuleAssignment,
  RegistryModelEntry,
  RegistryProviderEntry,
} from '../src/types/aiSelections.ts';
import type { AiProviderType, GranularProviderHealthStatus } from '../src/types/trading.ts';
import {
  getActiveCustomAiProvider,
  getAdminSettings,
  getCustomAiProviderById,
  getFallbackCustomAiProvider,
  getProviderPriorityConfig,
  getProviderSavedModels,
  isBuiltinGeminiEnabled,
  listBuiltinGeminiSavedModels,
  listCustomAiProviderSummaries,
  listEnabledCustomAiProviders,
} from './store.ts';
import {
  DEFAULT_PRIMARY_GEMINI_MODEL,
  PROVIDER_PRESETS,
  sanitizeAiSecretText,
  stripModelsPrefix,
} from './aiProviders.ts';
import { getOpenRouterProviderRecord } from './openRouterService.ts';
import { getModelHealthList, getProviderHealthList } from './aiReliabilityStore.ts';
import {
  getFreeTierClassificationForProvider,
  getRequiredCapabilitiesForModule,
  inferModelCapabilities,
} from './aiProviderDirectory.ts';

export const BUILTIN_GEMINI_PROVIDER_ID = 'builtin-gemini';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'ai_selections_store.json');

export interface AiModuleDefinition {
  moduleId: AiModuleId;
  moduleName: string;
  description: string;
  category: 'TRADING' | 'CHAT' | 'SUPPORT' | 'SYSTEM';
}

export const AI_MODULE_DEFINITIONS: readonly AiModuleDefinition[] = [
  {
    moduleId: 'ict_trading_engine',
    moduleName: 'ICT Trading Engine AI',
    description: 'Institutional ICT liquidity, order block, FVG, killzone, and trade setup engine.',
    category: 'TRADING',
  },
  {
    moduleId: 'error_monitor_auto_repair',
    moduleName: 'AH Error Monitor & Auto Repair AI',
    description: 'Automated root-cause diagnosis and safe surgical patch generation for application errors.',
    category: 'SYSTEM',
  },
  {
    moduleId: 'ai_support_assistant',
    moduleName: 'AI Support Assistant',
    description: 'Customer Support live chat assistant handling trader questions before human escalation.',
    category: 'SUPPORT',
  },
  {
    moduleId: 'ai_chat',
    moduleName: 'AI Chat',
    description: 'General trading Q&A, platform guidance, economic calendar explanation, and educational chat.',
    category: 'CHAT',
  },
  {
    moduleId: 'ai_chatbox',
    moduleName: 'AI Chatbox (Chart Trade Chat)',
    description: 'Structured chart screenshot & live-setup conversational chatbox with RRR levels.',
    category: 'CHAT',
  },
  {
    moduleId: 'vip_chat',
    moduleName: 'VIP Chat AI',
    description: 'Dedicated VIP Chat workspace powered by the active AI provider (Google Gemini default).',
    category: 'CHAT',
  },
  {
    moduleId: 'chart_ai_analysis',
    moduleName: 'Chart AI Analysis',
    description: 'Primary chart analysis button and streaming AI trade setup generation on Live Chart.',
    category: 'TRADING',
  },
  {
    moduleId: 'market_analysis_ai',
    moduleName: 'Market Analysis AI',
    description: 'Multi-asset opportunity scanning and structured market condition synthesis.',
    category: 'TRADING',
  },
  {
    moduleId: 'trading_decision_ai',
    moduleName: 'Trading Decision AI',
    description: 'Custom trader strategy parsing, rule confirmation, and trading decision normalization.',
    category: 'TRADING',
  },
  {
    moduleId: 'ai_diagnostics',
    moduleName: 'AI Diagnostics',
    description: 'Admin Error Assistant chat and interactive troubleshooting diagnostics.',
    category: 'SYSTEM',
  },
  {
    moduleId: 'universal_market_analysis',
    moduleName: 'Universal Market Analysis AI',
    description: 'Interprets deterministic multi-strategy confluence, EMA 8–500 matrix, and 9-timeframe outputs (ICT optional).',
    category: 'TRADING',
  },
  {
    moduleId: 'market_research_ai',
    moduleName: 'Market Research AI',
    description: 'Long-context macro, cross-asset, and strategy research synthesis from verified market snapshots.',
    category: 'TRADING',
  },
  {
    moduleId: 'ah_assistence',
    moduleName: 'AH ASSISTENCE',
    description: 'Dedicated AH ASSISTENCE institutional AI engine with independent connection and model routing.',
    category: 'TRADING',
  },
  {
    moduleId: 'login_signin_ai',
    moduleName: 'LOGIN + SIGN-IN AI',
    description: 'Routes Welcome Assistant, registration guidance, login troubleshooting, account support, recovery assistance, recovery request analysis, and suspicious activity analysis. Never receives OTPs, passwords, hashes, or recovery tokens.',
    category: 'SUPPORT',
  },
] as const;

const MODULE_DEF_MAP = new Map<AiModuleId, AiModuleDefinition>(
  AI_MODULE_DEFINITIONS.map((d) => [d.moduleId, d])
);

export function isValidAiModuleId(raw: string): raw is AiModuleId {
  return MODULE_DEF_MAP.has(raw as AiModuleId);
}

interface PersistedModuleRecord {
  moduleId: AiModuleId;
  providerId: string | null;
  providerName: string | null;
  providerType: AiProviderType | null;
  modelId: string | null;
  previousAssignment: PreviousModuleAssignment | null;
  fallbackEnabled?: boolean;
  fallbackModels?: FallbackModelTarget[];
  active: boolean;
  status: AiSelectionStatus;
  lastActualProviderName?: string | null;
  lastActualModelId?: string | null;
  lastUsedFallback?: boolean;
  lastFallbackReason?: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  lastLatencyMs: number | null;
  lastHttpStatus: number | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

interface PersistedSelectionsStore {
  version: 1;
  assignments: Partial<Record<AiModuleId, PersistedModuleRecord>>;
}

let storeState: PersistedSelectionsStore = loadStore();
let persistTimer: NodeJS.Timeout | null = null;

function loadStore(): PersistedSelectionsStore {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return { version: 1, assignments: {} };
    }
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<PersistedSelectionsStore>;
    return {
      version: 1,
      assignments: raw?.assignments && typeof raw.assignments === 'object' ? raw.assignments : {},
    };
  } catch {
    return { version: 1, assignments: {} };
  }
}

function writeStoreSync(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(storeState, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  } catch {
    // Non-fatal persistence error
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    writeStoreSync();
  }, 120);
  persistTimer.unref?.();
}

export function flushAiSelectionsStoreSync(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  writeStoreSync();
}

function hasGeminiEnvKey(): boolean {
  const raw = String(process.env.GEMINI_API_KEY || '').trim();
  return raw.length > 8 && !/^your[_-]/i.test(raw);
}

function maskEnvGeminiKey(): string {
  const raw = String(process.env.GEMINI_API_KEY || '').trim();
  if (!hasGeminiEnvKey()) return 'Not configured';
  if (raw.length <= 10) return '••••••••';
  return `${raw.slice(0, 4)}••••${raw.slice(-4)}`;
}

function mapReliabilityToGranularHealth(
  quotaState: string | undefined,
  lastErrCat: string | null | undefined,
  hasSuccess: boolean,
  configured: boolean,
  fallbackHealth?: GranularProviderHealthStatus
): GranularProviderHealthStatus {
  if (!configured) return 'UNAVAILABLE';
  if (quotaState === 'DAILY_QUOTA_EXHAUSTED' || quotaState === 'RATE_LIMITED_TEMP') return 'QUOTA_EXCEEDED';
  if (quotaState === 'AUTH_FAILED') return 'AUTHENTICATION_FAILED';
  if (quotaState === 'UNAVAILABLE') return 'UNAVAILABLE';
  const cat = String(lastErrCat || '').toUpperCase();
  if (cat === 'MODEL_NOT_FOUND' || cat === 'MODEL_UNAVAILABLE') return 'MODEL_UNAVAILABLE';
  if (cat === 'CONNECTION_FAILED' || cat === 'NETWORK_ERROR' || cat === 'REQUEST_TIMEOUT' || cat === 'TIMEOUT') return 'NETWORK_ERROR';
  if (fallbackHealth) return fallbackHealth;
  return hasSuccess ? 'HEALTHY' : 'UNVERIFIED';
}

function mapProviderRawStatusToSelection(
  rawStatus: string | undefined,
  keyConfigured: boolean,
  enabled: boolean,
  isHealthyOrVerified: boolean,
  granularHealth: GranularProviderHealthStatus
): AiSelectionStatus {
  if (!keyConfigured) return 'NOT_CONFIGURED';
  if (
    granularHealth === 'AUTHENTICATION_FAILED' ||
    granularHealth === 'MODEL_UNAVAILABLE' ||
    granularHealth === 'NETWORK_ERROR' ||
    granularHealth === 'UNAVAILABLE' ||
    rawStatus === 'ERROR'
  ) {
    return 'ERROR';
  }
  if (!enabled) return 'INACTIVE';
  if (granularHealth === 'HEALTHY' || rawStatus === 'CONNECTED' || isHealthyOrVerified) return 'CONNECTED';
  return 'ACTIVE';
}

function availabilityFromProvider(
  keyConfigured: boolean,
  providerStatus: AiSelectionStatus,
  enabled: boolean,
  granularHealth: GranularProviderHealthStatus
): { status: AiModelAvailabilityStatus; label: string } {
  if (!keyConfigured) {
    return { status: 'UNAVAILABLE', label: 'Not Configured' };
  }
  if (granularHealth === 'QUOTA_EXCEEDED') {
    return { status: 'ERROR', label: 'Quota Exceeded' };
  }
  if (providerStatus === 'ERROR') {
    return { status: 'ERROR', label: granularHealth === 'MODEL_UNAVAILABLE' ? 'Model Unavailable' : 'Connection Error' };
  }
  if (!enabled) {
    return { status: 'INACTIVE', label: 'Configured (Disabled)' };
  }
  if (providerStatus === 'CONNECTED' || granularHealth === 'HEALTHY') {
    return { status: 'ACTIVE', label: 'Enabled & Healthy' };
  }
  return { status: 'ACTIVE', label: 'Enabled (Ready)' };
}

export function buildSharedAiRegistry(): {
  providers: RegistryProviderEntry[];
  models: RegistryModelEntry[];
} {
  const providers: RegistryProviderEntry[] = [];
  const models: RegistryModelEntry[] = [];
  const seenModelUids = new Set<string>();
  const reliabilityRows = getProviderHealthList();
  const reliabilityMap = new Map(reliabilityRows.map((h) => [h.providerId, h]));
  const priorityConfig = getProviderPriorityConfig();

  const pushModel = (entry: RegistryModelEntry) => {
    if (!entry.providerId || !entry.modelId) return;
    const uid = `${entry.providerId}::${entry.modelId}`;
    if (seenModelUids.has(uid)) return;
    seenModelUids.add(uid);
    const capabilities =
      Array.isArray(entry.capabilities) && entry.capabilities.length > 0
        ? entry.capabilities
        : inferModelCapabilities(entry.providerType, entry.modelId);
    const freeTierClassification =
      entry.freeTierClassification || getFreeTierClassificationForProvider(entry.providerType);
    models.push({ ...entry, uid, capabilities, freeTierClassification });
  };

  // 1) Built-in Gemini (server secret GEMINI_API_KEY)
  // NEVER inject unconfigured default models into selectable registry when GEMINI_API_KEY is missing!
  const activeCustom = getActiveCustomAiProvider();
  const fallbackCustom = getFallbackCustomAiProvider();
  const adminCfg = getAdminSettings();
  const geminiKeyOk = hasGeminiEnvKey();
  const geminiEnabled = isBuiltinGeminiEnabled();
  const geminiGlobalActive = !activeCustom && geminiEnabled && geminiKeyOk;
  const geminiModelFromSettings = stripModelsPrefix(adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL);
  const effectiveGeminiPrimary =
    !geminiModelFromSettings || geminiModelFromSettings.toLowerCase() === 'gemini-3.5-flash-lite'
      ? DEFAULT_PRIMARY_GEMINI_MODEL
      : geminiModelFromSettings;

  const builtinRel = reliabilityMap.get(BUILTIN_GEMINI_PROVIDER_ID);
  const builtinHealthStatus = mapReliabilityToGranularHealth(
    builtinRel?.quotaState,
    builtinRel?.lastErrorCategory,
    Boolean(builtinRel?.lastSuccessAt),
    geminiKeyOk
  );
  const geminiConnStatus = mapProviderRawStatusToSelection(
    builtinHealthStatus === 'HEALTHY' ? 'CONNECTED' : undefined,
    geminiKeyOk,
    geminiEnabled,
    Boolean(builtinRel?.lastSuccessAt),
    builtinHealthStatus
  );

  const geminiModelsStart = models.length;
  if (geminiKeyOk) {
    const primaryGemAvail = availabilityFromProvider(
      geminiKeyOk,
      geminiConnStatus,
      geminiEnabled,
      builtinHealthStatus
    );
    // Emit ONLY models explicitly saved by the admin for Built-in Gemini (never auto-inject discovered lists)
    const savedGeminiList = listBuiltinGeminiSavedModels();
    const seenIds = new Set<string>();
    const emitGemini = (modelId: string, displayName?: string) => {
      const cleanId = stripModelsPrefix(modelId || '').trim();
      if (!cleanId || seenIds.has(cleanId)) return;
      seenIds.add(cleanId);
      pushModel({
        uid: `${BUILTIN_GEMINI_PROVIDER_ID}::${cleanId}`,
        providerId: BUILTIN_GEMINI_PROVIDER_ID,
        providerName: 'Built-in Gemini',
        providerType: 'gemini',
        protocol: 'gemini',
        modelId: cleanId,
        modelDisplayName: displayName || cleanId,
        label: `Built-in Gemini · ${displayName || cleanId}`,
        source: 'BUILTIN_GEMINI',
        isActiveGlobal: geminiGlobalActive && cleanId === effectiveGeminiPrimary,
        isConfigured: true,
        enabled: geminiEnabled,
        healthStatus: builtinHealthStatus,
        availabilityStatus: primaryGemAvail.status,
        availabilityLabel: primaryGemAvail.label,
        lastErrorMessage: builtinRel?.lastErrorMessage || null,
      });
    };
    for (const sm of savedGeminiList) {
      emitGemini(sm.id, sm.displayName);
    }
    if (seenIds.size === 0 && effectiveGeminiPrimary) {
      emitGemini(effectiveGeminiPrimary, effectiveGeminiPrimary);
    }
  }

  const builtinPrioIdx = priorityConfig.orderedProviderIds.indexOf(BUILTIN_GEMINI_PROVIDER_ID);
  providers.push({
    id: BUILTIN_GEMINI_PROVIDER_ID,
    name: 'Built-in Gemini',
    providerType: 'gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyConfigured: geminiKeyOk,
    configured: geminiKeyOk,
    enabled: geminiEnabled,
    maskedKey: maskEnvGeminiKey(),
    isActiveGlobal: geminiGlobalActive,
    isFallbackGlobal: false,
    priorityOrder: builtinPrioIdx >= 0 ? builtinPrioIdx + 1 : 99,
    healthStatus: builtinHealthStatus,
    connectionStatus: geminiConnStatus,
    rawStatus: !geminiKeyOk ? 'NOT_CONFIGURED' : geminiEnabled ? (builtinHealthStatus === 'HEALTHY' ? 'CONNECTED' : 'ACTIVE') : 'INACTIVE',
    savedModelCount: models.length - geminiModelsStart,
    lastTestedAt: builtinRel?.updatedAt ?? null,
    lastSuccessAt: builtinRel?.lastSuccessAt ?? null,
    lastFailureAt: builtinRel?.lastFailureAt ?? null,
    lastErrorMessage: geminiKeyOk
      ? builtinRel?.lastErrorMessage || null
      : 'GEMINI_API_KEY is not configured in server secrets.',
    sourceLabel: 'Built-in Server Engine',
  });

  // 2) ALL saved custom providers from store.ts — strict single-source-of-truth isolation!
  // Zero hardcoded injections; zero cross-provider model leakage; preserve exact Admin display names.
  const openRouterRec = getOpenRouterProviderRecord();
  const customSummaries = listCustomAiProviderSummaries();
  for (const s of customSummaries) {
    const full = getCustomAiProviderById(s.id);
    const isOllama =
      s.providerType === 'ollama' ||
      /11434|ollama/i.test(s.baseUrl || '');
    const keyConfigured = isOllama
      ? Boolean(s.baseUrl && s.baseUrl.trim())
      : Boolean(full?.apiKey && full.apiKey.trim().length > 0);
    const isEnabled = s.enabled !== false;
    const isActiveGlobal = Boolean(activeCustom && activeCustom.id === s.id);
    const isFallbackGlobal = Boolean(fallbackCustom && fallbackCustom.id === s.id);
    const isOpenRouter =
      s.providerType === 'openrouter' ||
      /openrouter\.ai/i.test(s.baseUrl || '') ||
      Boolean(openRouterRec && openRouterRec.id === s.id);
    const resolvedType: AiProviderType = isOpenRouter
      ? 'openrouter'
      : isOllama
      ? 'ollama'
      : s.providerType || (s.protocol === 'anthropic' ? 'anthropic' : s.protocol === 'gemini' ? 'gemini' : 'custom_openai');

    const rel = reliabilityMap.get(s.id);
    const granularHealth = mapReliabilityToGranularHealth(
      rel?.quotaState,
      rel?.lastErrorCategory || s.lastErrorCategory,
      Boolean(s.verified || rel?.lastSuccessAt),
      keyConfigured,
      s.healthStatus
    );

    const connStatus = mapProviderRawStatusToSelection(
      s.status,
      keyConfigured,
      isEnabled,
      Boolean(s.verified),
      granularHealth
    );
    const sanitizedErr = (s.lastErrorMessage || rel?.lastErrorMessage)
      ? sanitizeAiSecretText(s.lastErrorMessage || rel?.lastErrorMessage || '').slice(0, 320)
      : null;
    const provModelsStart = models.length;

    if (keyConfigured) {
      const avail = availabilityFromProvider(keyConfigured, connStatus, isEnabled, granularHealth);
      const cleanPrimaryModel = stripModelsPrefix(s.modelId || '');
      // STRICT RULE: AI Selection ONLY shows models explicitly saved by the admin under THIS exact provider ID.
      // NEVER auto-inject discovered s.availableModels (e.g. 75 Gemini / 443 OpenRouter models).
      const explicitSaved = getProviderSavedModels(s.id);
      const seenForProvider = new Set<string>();
      for (const sm of explicitSaved) {
        const cleanSaved = stripModelsPrefix(sm.id || '').trim();
        if (!cleanSaved || seenForProvider.has(cleanSaved)) continue;
        seenForProvider.add(cleanSaved);
        pushModel({
          uid: `${s.id}::${cleanSaved}`,
          providerId: s.id,
          providerName: s.name,
          providerType: resolvedType,
          protocol: s.protocol,
          modelId: cleanSaved,
          modelDisplayName: sm.displayName || cleanSaved,
          label: `${s.name} · ${sm.displayName || cleanSaved}`,
          source: 'SAVED_PROVIDER',
          isActiveGlobal: isActiveGlobal && cleanSaved === cleanPrimaryModel,
          isConfigured: true,
          enabled: isEnabled,
          healthStatus: granularHealth,
          availabilityStatus: avail.status,
          availabilityLabel: avail.label,
          lastErrorMessage: sanitizedErr,
        });
      }
    }

    const presetLabel = PROVIDER_PRESETS[resolvedType]?.label || resolvedType;
    providers.push({
      id: s.id,
      name: s.name,
      providerType: resolvedType,
      protocol: s.protocol,
      baseUrl: s.baseUrl,
      keyConfigured,
      configured: keyConfigured,
      enabled: isEnabled,
      maskedKey: isOllama ? 'Not Required' : s.keyMasked || (keyConfigured ? '••••••••' : 'Not configured'),
      isActiveGlobal,
      isFallbackGlobal,
      priorityOrder: s.priorityOrder ?? 100,
      healthStatus: granularHealth,
      connectionStatus: connStatus,
      rawStatus: String(s.status || 'UNVERIFIED'),
      savedModelCount: models.length - provModelsStart,
      lastTestedAt: s.lastTestedAt ?? null,
      lastSuccessAt: s.lastSuccessAt ?? null,
      lastFailureAt: s.lastFailureAt ?? null,
      lastErrorMessage: sanitizedErr,
      sourceLabel: isOpenRouter ? 'Saved OpenRouter Provider' : `Saved ${presetLabel} Provider`,
    });
  }

  return { providers, models };
}

function buildEffectiveModuleAssignment(
  def: AiModuleDefinition,
  providersById: Map<string, RegistryProviderEntry>,
  modelsByUid: Map<string, RegistryModelEntry>
): ModuleAiAssignment {
  const saved = storeState.assignments[def.moduleId];
  if (!saved || !saved.providerId || !saved.modelId) {
    return {
      moduleId: def.moduleId,
      moduleName: def.moduleName,
      description: def.description,
      category: def.category,
      requiredCapabilities: getRequiredCapabilitiesForModule(def.moduleId),
      providerId: null,
      providerName: null,
      providerType: null,
      modelId: null,
      previousAssignment: saved?.previousAssignment || null,
      fallbackEnabled: Boolean(saved?.fallbackEnabled),
      fallbackModels: Array.isArray(saved?.fallbackModels) ? saved!.fallbackModels : [],
      active: false,
      usingGlobalDefault: true,
      status: 'NOT_CONFIGURED',
      lastActualProviderName: saved?.lastActualProviderName ?? null,
      lastActualModelId: saved?.lastActualModelId ?? null,
      lastUsedFallback: Boolean(saved?.lastUsedFallback),
      lastFallbackReason: saved?.lastFallbackReason ?? null,
      lastSuccessAt: saved?.lastSuccessAt ?? null,
      lastFailureAt: saved?.lastFailureAt ?? null,
      lastErrorMessage: saved?.lastErrorMessage ?? null,
      lastLatencyMs: saved?.lastLatencyMs ?? null,
      lastHttpStatus: saved?.lastHttpStatus ?? null,
      updatedAt: saved?.updatedAt ?? null,
      updatedBy: saved?.updatedBy ?? null,
    };
  }

  const prov = providersById.get(saved.providerId);
  const modelUid = `${saved.providerId}::${saved.modelId}`;
  const modelEntry = modelsByUid.get(modelUid);

  let effectiveStatus: AiSelectionStatus = saved.status || 'INACTIVE';
  if (!prov || !prov.keyConfigured) {
    effectiveStatus = 'NOT_CONFIGURED';
  } else if (!modelEntry) {
    effectiveStatus = 'ERROR';
  } else if (!saved.active) {
    effectiveStatus = saved.lastErrorMessage && saved.status === 'ERROR' ? 'ERROR' : 'INACTIVE';
  } else if (saved.status === 'ERROR') {
    effectiveStatus = 'ERROR';
  } else if (saved.lastSuccessAt) {
    effectiveStatus = 'CONNECTED';
  } else {
    effectiveStatus = 'ACTIVE';
  }

  return {
    moduleId: def.moduleId,
    moduleName: def.moduleName,
    description: def.description,
    category: def.category,
    requiredCapabilities: getRequiredCapabilitiesForModule(def.moduleId),
    providerId: saved.providerId,
    providerName: prov?.name || saved.providerName || saved.providerId,
    providerType: prov?.providerType || saved.providerType || null,
    modelId: saved.modelId,
    previousAssignment: saved.previousAssignment || null,
    fallbackEnabled: Boolean(saved.fallbackEnabled),
    fallbackModels: Array.isArray(saved.fallbackModels) ? saved.fallbackModels : [],
    active: Boolean(saved.active),
    usingGlobalDefault: !saved.active,
    status: effectiveStatus,
    lastActualProviderName: saved.lastActualProviderName ?? null,
    lastActualModelId: saved.lastActualModelId ?? null,
    lastUsedFallback: Boolean(saved.lastUsedFallback),
    lastFallbackReason: saved.lastFallbackReason ?? null,
    lastSuccessAt: saved.lastSuccessAt ?? null,
    lastFailureAt: saved.lastFailureAt ?? null,
    lastErrorMessage: !prov
      ? `Assigned provider "${saved.providerId}" is no longer saved or registered.`
      : !prov.keyConfigured
      ? `Saved credentials missing for "${prov.name}".`
      : !prov.enabled
      ? `Assigned provider "${prov.name}" is currently disabled. Enable it or select another saved provider.`
      : !modelEntry
      ? `Assigned model "${saved.modelId}" is no longer saved under "${prov.name}". Select another saved model.`
      : saved.lastErrorMessage ?? null,
    lastLatencyMs: saved.lastLatencyMs ?? null,
    lastHttpStatus: saved.lastHttpStatus ?? null,
    updatedAt: saved.updatedAt ?? null,
    updatedBy: saved.updatedBy ?? null,
  };
}

export function getAiSelectionsOverview(): AiSelectionsOverviewResponse {
  const { providers, models } = buildSharedAiRegistry();
  const providersById = new Map(providers.map((p) => [p.id, p]));
  const modelsByUid = new Map(models.map((m) => [m.uid, m]));
  const modules = AI_MODULE_DEFINITIONS.map((def) =>
    buildEffectiveModuleAssignment(def, providersById, modelsByUid)
  );
  const modelHealth = getModelHealthList();

  return {
    ok: true,
    providers,
    models,
    modules,
    modelHealth,
    providerPriority: getProviderPriorityConfig(),
    summary: {
      totalProviders: providers.length,
      configuredProviders: providers.filter((p) => p.configured).length,
      enabledProviders: providers.filter((p) => p.configured && p.enabled).length,
      totalModels: models.length,
      activeModels: models.filter((m) => m.availabilityStatus === 'ACTIVE').length,
      inactiveModels: models.filter((m) => m.availabilityStatus === 'INACTIVE').length,
      errorModels: models.filter((m) => m.availabilityStatus === 'ERROR' || m.availabilityStatus === 'UNAVAILABLE').length,
      totalModules: modules.length,
      assignedActiveModules: modules.filter((m) => m.active && m.providerId && m.modelId).length,
      usingGlobalDefaultModules: modules.filter((m) => m.usingGlobalDefault).length,
      errorModules: modules.filter((m) => m.status === 'ERROR').length,
    },
    fetchedAt: new Date().toISOString(),
  };
}

export interface ResolvedModuleAiTarget {
  moduleId: AiModuleId;
  providerId: string;
  name: string;
  providerType: AiProviderType;
  protocol: 'gemini' | 'openai' | 'anthropic';
  baseUrl: string;
  modelId: string;
  apiKey: string;
  isBuiltin: boolean;
  explicit: true;
}

/**
 * Resolves a module's server-side execution target strictly from its saved active assignment.
 * Returns null if the module has no explicit active assignment (caller uses existing default routing).
 * Throws NO silent fallback to global Gemini when an explicit assignment is broken/missing credentials.
 */
export function resolveModuleAiTarget(moduleId: AiModuleId | undefined): ResolvedModuleAiTarget | null {
  if (!moduleId) return null;
  const saved = storeState.assignments[moduleId];
  if (!saved || !saved.active || !saved.providerId || !saved.modelId) return null;

  const cleanModel = stripModelsPrefix(saved.modelId);
  if (saved.providerId === BUILTIN_GEMINI_PROVIDER_ID) {
    const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
    return {
      moduleId,
      providerId: BUILTIN_GEMINI_PROVIDER_ID,
      name: 'Built-in Gemini',
      providerType: 'gemini',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      modelId: cleanModel,
      apiKey,
      isBuiltin: true,
      explicit: true,
    };
  }

  const rec = getCustomAiProviderById(saved.providerId);
  if (!rec) {
    return {
      moduleId,
      providerId: saved.providerId,
      name: saved.providerName || saved.providerId,
      providerType: saved.providerType || 'custom_openai',
      protocol: 'openai',
      baseUrl: '',
      modelId: cleanModel,
      apiKey: '',
      isBuiltin: false,
      explicit: true,
    };
  }

  const isOpenRouter = rec.providerType === 'openrouter' || /openrouter\.ai/i.test(rec.baseUrl || '');
  const isOllama = rec.providerType === 'ollama' || /11434|ollama/i.test(rec.baseUrl || '');
  return {
    moduleId,
    providerId: rec.id,
    name: rec.name,
    providerType: isOpenRouter
      ? 'openrouter'
      : isOllama
      ? 'ollama'
      : rec.providerType || (rec.protocol === 'anthropic' ? 'anthropic' : rec.protocol === 'gemini' ? 'gemini' : 'custom_openai'),
    protocol: rec.protocol,
    baseUrl: rec.baseUrl,
    modelId: cleanModel,
    apiKey: String(rec.apiKey || '').trim(),
    isBuiltin: false,
    explicit: true,
  };
}

/**
 * Resolves credentials for testing/validating a specific (providerId, modelId) pair strictly server-side
 * without mutating any saved ICT / Error Monitor / global provider configuration.
 */
export function resolveRegistryTargetForTest(providerId: string, modelId: string): {
  ok: true;
  target: Omit<ResolvedModuleAiTarget, 'moduleId' | 'explicit'>;
} | {
  ok: false;
  error: string;
} {
  const cleanModel = stripModelsPrefix(modelId);
  if (!providerId || !cleanModel) {
    return { ok: false, error: 'Provider ID and Model ID are required.' };
  }
  const { models } = buildSharedAiRegistry();
  const match = models.find((m) => m.providerId === providerId && m.modelId === cleanModel);
  if (!match) {
    return {
      ok: false,
      error: `Model "${cleanModel}" is not registered under provider "${providerId}". Select an existing saved model.`,
    };
  }

  if (providerId === BUILTIN_GEMINI_PROVIDER_ID) {
    const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
    if (!hasGeminiEnvKey()) {
      return {
        ok: false,
        error: 'Built-in GEMINI_API_KEY is not configured in server secrets.',
      };
    }
    return {
      ok: true,
      target: {
        providerId: BUILTIN_GEMINI_PROVIDER_ID,
        name: 'Built-in Gemini',
        providerType: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        modelId: cleanModel,
        apiKey,
        isBuiltin: true,
      },
    };
  }

  const rec = getCustomAiProviderById(providerId);
  if (!rec) {
    return { ok: false, error: `Saved provider "${providerId}" was not found.` };
  }
  const isOllamaRec = rec.providerType === 'ollama' || /11434|ollama/i.test(rec.baseUrl || '');
  if ((!rec.apiKey || !rec.apiKey.trim()) && !isOllamaRec) {
    return { ok: false, error: `Saved credentials are missing for provider "${rec.name}".` };
  }
  const isOpenRouter = rec.providerType === 'openrouter' || /openrouter\.ai/i.test(rec.baseUrl || '');
  return {
    ok: true,
    target: {
      providerId: rec.id,
      name: rec.name,
      providerType: isOpenRouter
        ? 'openrouter'
        : isOllamaRec
        ? 'ollama'
        : rec.providerType || (rec.protocol === 'anthropic' ? 'anthropic' : rec.protocol === 'gemini' ? 'gemini' : 'custom_openai'),
      protocol: rec.protocol,
      baseUrl: rec.baseUrl,
      modelId: cleanModel,
      apiKey: String(rec.apiKey || '').trim(),
      isBuiltin: false,
    },
  };
}

export function hasExplicitActiveModuleTarget(moduleId: AiModuleId | undefined): boolean {
  const t = resolveModuleAiTarget(moduleId);
  if (!t) return false;
  return t.providerType === 'ollama' || Boolean(t.apiKey);
}

export function saveModuleAssignment(params: {
  moduleId: AiModuleId;
  providerId: string;
  modelId: string;
  active: boolean;
  updatedBy: string;
  testMeta?: { ok: boolean; httpStatus?: number | null; latencyMs?: number | null; errorMessage?: string | null };
}): { ok: true; assignment: ModuleAiAssignment } | { ok: false; error: string } {
  const def = MODULE_DEF_MAP.get(params.moduleId);
  if (!def) {
    return { ok: false, error: `Unknown AI module "${params.moduleId}".` };
  }
  const cleanModel = stripModelsPrefix(params.modelId);
  const resolved = resolveRegistryTargetForTest(params.providerId, cleanModel);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  const prev = storeState.assignments[params.moduleId];
  const now = new Date().toISOString();
  const isChangingSelection =
    !prev || prev.providerId !== params.providerId || prev.modelId !== cleanModel;

  const previousAssignment: PreviousModuleAssignment | null =
    prev && prev.providerId && prev.modelId && isChangingSelection
      ? {
          providerId: prev.providerId,
          providerName: prev.providerName || prev.providerId,
          modelId: prev.modelId,
          active: Boolean(prev.active),
          savedAt: prev.updatedAt || now,
        }
      : prev?.previousAssignment || null;

  const nextStatus: AiSelectionStatus =
    params.testMeta?.ok === false
      ? 'ERROR'
      : !params.active
      ? 'INACTIVE'
      : params.testMeta?.ok === true
      ? 'CONNECTED'
      : 'ACTIVE';

  storeState.assignments[params.moduleId] = {
    moduleId: params.moduleId,
    providerId: resolved.target.providerId,
    providerName: resolved.target.name,
    providerType: resolved.target.providerType,
    modelId: cleanModel,
    previousAssignment,
    fallbackEnabled: Boolean(prev?.fallbackEnabled),
    fallbackModels: Array.isArray(prev?.fallbackModels) ? prev!.fallbackModels : [],
    active: params.active,
    status: nextStatus,
    lastActualProviderName: params.testMeta?.ok === true ? resolved.target.name : isChangingSelection ? null : prev?.lastActualProviderName ?? null,
    lastActualModelId: params.testMeta?.ok === true ? cleanModel : isChangingSelection ? null : prev?.lastActualModelId ?? null,
    lastUsedFallback: false,
    lastFallbackReason: null,
    lastSuccessAt: params.testMeta?.ok === true ? now : isChangingSelection ? null : prev?.lastSuccessAt ?? null,
    lastFailureAt: params.testMeta?.ok === false ? now : isChangingSelection ? null : prev?.lastFailureAt ?? null,
    lastErrorMessage:
      params.testMeta?.ok === false
        ? sanitizeAiSecretText(params.testMeta.errorMessage || 'Test failed').slice(0, 400)
        : params.testMeta?.ok === true
        ? null
        : isChangingSelection
        ? null
        : prev?.lastErrorMessage ?? null,
    lastLatencyMs:
      typeof params.testMeta?.latencyMs === 'number'
        ? params.testMeta.latencyMs
        : isChangingSelection
        ? null
        : prev?.lastLatencyMs ?? null,
    lastHttpStatus:
      typeof params.testMeta?.httpStatus === 'number'
        ? params.testMeta.httpStatus
        : isChangingSelection
        ? null
        : prev?.lastHttpStatus ?? null,
    updatedAt: now,
    updatedBy: params.updatedBy,
  };
  schedulePersist();

  const { providers, models } = buildSharedAiRegistry();
  const assignment = buildEffectiveModuleAssignment(
    def,
    new Map(providers.map((p) => [p.id, p])),
    new Map(models.map((m) => [m.uid, m]))
  );
  return { ok: true, assignment };
}

export function setModuleAssignmentActive(
  moduleId: AiModuleId,
  active: boolean,
  updatedBy: string
): { ok: true; assignment: ModuleAiAssignment } | { ok: false; error: string } {
  const def = MODULE_DEF_MAP.get(moduleId);
  if (!def) return { ok: false, error: `Unknown AI module "${moduleId}".` };
  const prev = storeState.assignments[moduleId];
  if (!prev || !prev.providerId || !prev.modelId) {
    return { ok: false, error: 'Select and save an AI model for this module before activating.' };
  }
  if (active) {
    const check = resolveRegistryTargetForTest(prev.providerId, prev.modelId);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
  }
  const now = new Date().toISOString();
  storeState.assignments[moduleId] = {
    ...prev,
    active,
    status: active ? (prev.lastSuccessAt ? 'CONNECTED' : 'ACTIVE') : 'INACTIVE',
    updatedAt: now,
    updatedBy,
  };
  schedulePersist();

  const { providers, models } = buildSharedAiRegistry();
  return {
    ok: true,
    assignment: buildEffectiveModuleAssignment(
      def,
      new Map(providers.map((p) => [p.id, p])),
      new Map(models.map((m) => [m.uid, m]))
    ),
  };
}

export function resetModuleToPrevious(
  moduleId: AiModuleId,
  updatedBy: string
): { ok: true; assignment: ModuleAiAssignment } | { ok: false; error: string } {
  const def = MODULE_DEF_MAP.get(moduleId);
  if (!def) return { ok: false, error: `Unknown AI module "${moduleId}".` };
  const current = storeState.assignments[moduleId];
  const targetPrev = current?.previousAssignment;
  if (!targetPrev || !targetPrev.providerId || !targetPrev.modelId) {
    // If no previous saved model exists, clear back to global default cleanly
    if (current) {
      delete storeState.assignments[moduleId];
      schedulePersist();
    }
    const { providers, models } = buildSharedAiRegistry();
    return {
      ok: true,
      assignment: buildEffectiveModuleAssignment(
        def,
        new Map(providers.map((p) => [p.id, p])),
        new Map(models.map((m) => [m.uid, m]))
      ),
    };
  }

  const now = new Date().toISOString();
  storeState.assignments[moduleId] = {
    moduleId,
    providerId: targetPrev.providerId,
    providerName: targetPrev.providerName,
    providerType: null,
    modelId: targetPrev.modelId,
    previousAssignment: current?.providerId && current?.modelId
      ? {
          providerId: current.providerId,
          providerName: current.providerName || current.providerId,
          modelId: current.modelId,
          active: Boolean(current.active),
          savedAt: current.updatedAt || now,
        }
      : null,
    active: targetPrev.active,
    status: targetPrev.active ? 'ACTIVE' : 'INACTIVE',
    lastSuccessAt: null,
    lastFailureAt: null,
    lastErrorMessage: null,
    lastLatencyMs: null,
    lastHttpStatus: null,
    updatedAt: now,
    updatedBy,
  };
  schedulePersist();

  const { providers, models } = buildSharedAiRegistry();
  return {
    ok: true,
    assignment: buildEffectiveModuleAssignment(
      def,
      new Map(providers.map((p) => [p.id, p])),
      new Map(models.map((m) => [m.uid, m]))
    ),
  };
}

export function getModuleAuthorizedFallbackTargets(
  moduleId: AiModuleId | undefined
): ResolvedModuleAiTarget[] {
  if (!moduleId) return [];
  const saved = storeState.assignments[moduleId];
  if (!saved || !saved.fallbackEnabled || !Array.isArray(saved.fallbackModels)) return [];

  const targets: ResolvedModuleAiTarget[] = [];
  const seen = new Set<string>();
  if (saved.providerId && saved.modelId) {
    seen.add(`${saved.providerId}::${stripModelsPrefix(saved.modelId)}`);
  }

  for (const fb of saved.fallbackModels) {
    const cleanModel = stripModelsPrefix(fb?.modelId || '');
    const pid = String(fb?.providerId || '').trim();
    if (!pid || !cleanModel) continue;
    const key = `${pid}::${cleanModel}`;
    if (seen.has(key)) continue;
    const resolved = resolveRegistryTargetForTest(pid, cleanModel);
    if (!resolved.ok) continue;
    seen.add(key);
    targets.push({
      moduleId,
      ...resolved.target,
      explicit: true,
    });
  }
  return targets;
}

export function saveModuleFallbackPolicy(params: {
  moduleId: AiModuleId;
  fallbackEnabled: boolean;
  fallbackModels: FallbackModelTarget[];
  updatedBy: string;
}): { ok: true; assignment: ModuleAiAssignment } | { ok: false; error: string } {
  const def = MODULE_DEF_MAP.get(params.moduleId);
  if (!def) return { ok: false, error: `Unknown AI module "${params.moduleId}".` };

  const validated: FallbackModelTarget[] = [];
  const seen = new Set<string>();
  for (const fb of params.fallbackModels || []) {
    const pid = String(fb?.providerId || '').trim();
    const cleanModel = stripModelsPrefix(fb?.modelId || '');
    if (!pid || !cleanModel) continue;
    const key = `${pid}::${cleanModel}`;
    if (seen.has(key)) continue;
    const check = resolveRegistryTargetForTest(pid, cleanModel);
    if (!check.ok) {
      return { ok: false, error: `Backup model "${cleanModel}" invalid: ${check.error}` };
    }
    seen.add(key);
    validated.push({ providerId: pid, modelId: cleanModel });
  }

  const prev = storeState.assignments[params.moduleId];
  const now = new Date().toISOString();
  storeState.assignments[params.moduleId] = {
    moduleId: params.moduleId,
    providerId: prev?.providerId ?? null,
    providerName: prev?.providerName ?? null,
    providerType: prev?.providerType ?? null,
    modelId: prev?.modelId ?? null,
    previousAssignment: prev?.previousAssignment ?? null,
    fallbackEnabled: Boolean(params.fallbackEnabled),
    fallbackModels: validated,
    active: Boolean(prev?.active),
    status: prev?.status || 'NOT_CONFIGURED',
    lastActualProviderName: prev?.lastActualProviderName ?? null,
    lastActualModelId: prev?.lastActualModelId ?? null,
    lastUsedFallback: Boolean(prev?.lastUsedFallback),
    lastFallbackReason: prev?.lastFallbackReason ?? null,
    lastSuccessAt: prev?.lastSuccessAt ?? null,
    lastFailureAt: prev?.lastFailureAt ?? null,
    lastErrorMessage: prev?.lastErrorMessage ?? null,
    lastLatencyMs: prev?.lastLatencyMs ?? null,
    lastHttpStatus: prev?.lastHttpStatus ?? null,
    updatedAt: now,
    updatedBy: params.updatedBy,
  };
  schedulePersist();

  const { providers, models } = buildSharedAiRegistry();
  return {
    ok: true,
    assignment: buildEffectiveModuleAssignment(
      def,
      new Map(providers.map((p) => [p.id, p])),
      new Map(models.map((m) => [m.uid, m]))
    ),
  };
}

export function recordModuleCallOutcome(
  moduleId: AiModuleId | undefined,
  outcome: {
    ok: boolean;
    httpStatus?: number | null;
    latencyMs?: number | null;
    errorMessage?: string | null;
    actualProviderName?: string | null;
    actualModelId?: string | null;
    usedFallback?: boolean;
    fallbackReason?: string | null;
  }
): void {
  if (!moduleId) return;
  const saved = storeState.assignments[moduleId];
  if (!saved || !saved.providerId || !saved.modelId) return;

  const now = new Date().toISOString();
  storeState.assignments[moduleId] = {
    ...saved,
    status: outcome.ok ? 'CONNECTED' : 'ERROR',
    lastActualProviderName:
      outcome.ok && outcome.actualProviderName
        ? outcome.actualProviderName
        : saved.lastActualProviderName ?? null,
    lastActualModelId:
      outcome.ok && outcome.actualModelId
        ? outcome.actualModelId
        : saved.lastActualModelId ?? null,
    lastUsedFallback: outcome.ok ? Boolean(outcome.usedFallback) : Boolean(saved.lastUsedFallback),
    lastFallbackReason:
      outcome.ok && outcome.usedFallback
        ? sanitizeAiSecretText(outcome.fallbackReason || 'Primary failed; authorized backup handled request.').slice(0, 300)
        : outcome.ok
        ? null
        : saved.lastFallbackReason ?? null,
    lastSuccessAt: outcome.ok ? now : saved.lastSuccessAt,
    lastFailureAt: outcome.ok ? saved.lastFailureAt : now,
    lastErrorMessage: outcome.ok
      ? null
      : sanitizeAiSecretText(outcome.errorMessage || 'Module AI request failed').slice(0, 420),
    lastLatencyMs: typeof outcome.latencyMs === 'number' ? outcome.latencyMs : saved.lastLatencyMs,
    lastHttpStatus: typeof outcome.httpStatus === 'number' ? outcome.httpStatus : saved.lastHttpStatus,
  };
  schedulePersist();
}

export interface PrioritizedCandidateTarget {
  id: string;
  name: string;
  providerType: AiProviderType;
  protocol: 'openai' | 'anthropic' | 'gemini';
  baseUrl: string;
  modelId: string;
  apiKey: string;
  isBuiltin: boolean;
  isFallback: boolean;
}

/**
 * Returns priority-ordered, configured, enabled alternative AI provider targets
 * for resilient failover (e.g., when Built-in Gemini hits quota or Local Ollama is unavailable).
 */
export function getPrioritizedFallbackTargets(params?: {
  excludeKeys?: Set<string>;
  excludeProviderId?: string;
  includeLocalFirst?: boolean;
}): PrioritizedCandidateTarget[] {
  const prio = getProviderPriorityConfig();
  const activeCustom = getActiveCustomAiProvider();
  const fallbackCustom = getFallbackCustomAiProvider();
  const enabledCustoms = listEnabledCustomAiProviders();
  const relMap = new Map(getProviderHealthList().map((h) => [h.providerId, h]));

  const pool: Array<PrioritizedCandidateTarget & { score: number }> = [];
  const seenKeys = new Set<string>(params?.excludeKeys ? Array.from(params.excludeKeys) : []);

  const pushCandidate = (cand: PrioritizedCandidateTarget, baseScore: number) => {
    const cleanModel = stripModelsPrefix(cand.modelId);
    if (!cleanModel) return;
    if (params?.excludeProviderId && cand.id === params.excludeProviderId) return;
    const key = `${cand.id}::${cleanModel}`;
    if (seenKeys.has(key)) return;
    // Skip providers with definitively invalid credentials unless nothing else exists
    const rel = relMap.get(cand.id);
    if (rel?.quotaState === 'AUTH_FAILED') return;
    seenKeys.add(key);
    pool.push({ ...cand, modelId: cleanModel, score: baseScore });
  };

  for (const rec of enabledCustoms) {
    const isOllama = rec.providerType === 'ollama' || /11434|ollama/i.test(rec.baseUrl || '');
    const apiKey = isOllama ? String(rec.apiKey || '').trim() : String(rec.apiKey || '').trim();
    if (!isOllama && !apiKey) continue;
    const cleanModel =
      stripModelsPrefix(rec.modelId || '') ||
      stripModelsPrefix(rec.availableModels?.[0]?.id || '');
    if (!cleanModel) continue;

    const isOpenRouter = rec.providerType === 'openrouter' || /openrouter\.ai/i.test(rec.baseUrl || '');
    const resolvedType: AiProviderType = isOpenRouter
      ? 'openrouter'
      : isOllama
      ? 'ollama'
      : rec.providerType || (rec.protocol === 'anthropic' ? 'anthropic' : rec.protocol === 'gemini' ? 'gemini' : 'custom_openai');

    const explicitOrderIdx = prio.orderedProviderIds.indexOf(rec.id);
    let score = explicitOrderIdx >= 0 ? explicitOrderIdx * 10 : 500 + (rec.priorityOrder ?? 100);
    if (prio.localFirst && params?.includeLocalFirst !== false && isOllama) {
      score -= 1000;
    }
    if (activeCustom && activeCustom.id === rec.id) score -= 200;
    if (fallbackCustom && fallbackCustom.id === rec.id) score -= 120;
    if (rec.verified && rec.status === 'CONNECTED') score -= 40;
    if (rec.status === 'ERROR') score += 80;

    pushCandidate(
      {
        id: rec.id,
        name: rec.name,
        providerType: resolvedType,
        protocol: rec.protocol,
        baseUrl: rec.baseUrl,
        modelId: cleanModel,
        apiKey,
        isBuiltin: false,
        isFallback: true,
      },
      score
    );
  }

  // Built-in Gemini as eligible cloud fallback if configured & enabled
  const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (geminiKey && isBuiltinGeminiEnabled() && !/^your[_-]/i.test(geminiKey)) {
    const adminCfg = getAdminSettings();
    const gModel = stripModelsPrefix(adminCfg.aiModel || DEFAULT_PRIMARY_GEMINI_MODEL) || DEFAULT_PRIMARY_GEMINI_MODEL;
    const gOrderIdx = prio.orderedProviderIds.indexOf(BUILTIN_GEMINI_PROVIDER_ID);
    const gRel = relMap.get(BUILTIN_GEMINI_PROVIDER_ID);
    let gScore = gOrderIdx >= 0 ? gOrderIdx * 10 : 650;
    if (gRel?.quotaState === 'DAILY_QUOTA_EXHAUSTED') gScore += 400;
    pushCandidate(
      {
        id: BUILTIN_GEMINI_PROVIDER_ID,
        name: 'Built-in Gemini',
        providerType: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        modelId: gModel,
        apiKey: geminiKey,
        isBuiltin: true,
        isFallback: true,
      },
      gScore
    );
  }

  pool.sort((a, b) => a.score - b.score);
  return pool.map(({ score: _score, ...rest }) => rest);
}

/**
 * Checks which AI modules currently depend on a given providerId (primary or fallback)
 * before deletion, so the Admin UI can confirm safely without corrupting unrelated providers.
 */
export function getModulesUsingProvider(providerId: string): Array<{
  moduleId: AiModuleId;
  moduleName: string;
  role: 'primary' | 'fallback';
  modelId: string;
}> {
  const deps: Array<{ moduleId: AiModuleId; moduleName: string; role: 'primary' | 'fallback'; modelId: string }> = [];
  for (const def of AI_MODULE_DEFINITIONS) {
    const saved = storeState.assignments[def.moduleId];
    if (!saved) continue;
    if (saved.providerId === providerId) {
      deps.push({
        moduleId: def.moduleId,
        moduleName: def.moduleName,
        role: 'primary',
        modelId: saved.modelId || '',
      });
    }
    if (Array.isArray(saved.fallbackModels)) {
      for (const fb of saved.fallbackModels) {
        if (fb.providerId === providerId) {
          deps.push({
            moduleId: def.moduleId,
            moduleName: def.moduleName,
            role: 'fallback',
            modelId: fb.modelId || '',
          });
        }
      }
    }
  }
  return deps;
}

/**
 * Cleanly detaches references to a deleted provider without mutating any other provider's settings.
 */
export function cleanupProviderReferences(providerId: string): void {
  let changed = false;
  for (const def of AI_MODULE_DEFINITIONS) {
    const saved = storeState.assignments[def.moduleId];
    if (!saved) continue;

    if (Array.isArray(saved.fallbackModels) && saved.fallbackModels.some((f) => f.providerId === providerId)) {
      saved.fallbackModels = saved.fallbackModels.filter((f) => f.providerId !== providerId);
      changed = true;
    }
    if (saved.previousAssignment?.providerId === providerId) {
      saved.previousAssignment = null;
      changed = true;
    }
    if (saved.providerId === providerId) {
      if (saved.previousAssignment && saved.previousAssignment.providerId !== providerId) {
        const prev = saved.previousAssignment;
        saved.providerId = prev.providerId;
        saved.providerName = prev.providerName;
        saved.modelId = prev.modelId;
        saved.active = prev.active;
        saved.previousAssignment = null;
        saved.status = prev.active ? 'ACTIVE' : 'INACTIVE';
      } else {
        delete storeState.assignments[def.moduleId];
      }
      changed = true;
    }
  }
  if (changed) {
    schedulePersist();
  }
}

export function getModuleDisplayModelHint(moduleId: AiModuleId | undefined): string | null {
  const target = resolveModuleAiTarget(moduleId);
  return target ? target.modelId : null;
}
