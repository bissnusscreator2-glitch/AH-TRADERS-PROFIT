import fs from 'node:fs';
import path from 'node:path';
import {
  addCustomAiProvider,
  deleteCustomAiProvider,
  getActiveCustomAiProvider,
  getAdminSettings,
  getCustomAiProviderById,
  getFallbackCustomAiProvider,
  getProviderPriorityConfig,
  isBuiltinGeminiEnabled,
  listCustomAiProviderSummaries,
  listEnabledCustomAiProviders,
  recordCustomAiProviderTelemetry,
  updateCustomAiProvider,
} from './store.ts';
import {
  AI_TEST_PROBE_PROMPT,
  AiProviderError,
  buildOllamaRootUrl,
  fetchWithBoundedRetry,
  generateProviderText,
  isNativeOllamaBaseUrl,
  recordEngineCircuitOutcome,
  sanitizeAiSecretText,
  stripModelsPrefix,
  validateProviderBaseUrl,
} from './aiProviders.ts';
import {
  getLastActualAiExecution,
  getProviderHealthList,
  recordAiProviderError,
  recordAiProviderSuccess,
} from './aiReliabilityStore.ts';
import type {
  DiscoveredAiModel,
  OllamaDetectionSnapshot,
  OllamaDetectionStatus,
  OllamaExecutionEnvironment,
} from '../src/types/trading.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const PROFILES_PATH = path.join(DATA_DIR, 'ollama_profiles.json');
const TELEMETRY_PATH = path.join(DATA_DIR, 'ollama_telemetry.json');

export type OllamaConnectionType = 'local' | 'remote' | 'cloud';
export type OllamaApiFormat = 'openai' | 'native';
export type OllamaAuthType = 'none' | 'bearer' | 'custom_header';

export type OllamaStatus =
  | 'CONNECTED'
  | 'MODEL_DISCOVERED'
  | 'GENERATION_SUCCESS'
  | 'CONNECTION_ERROR'
  | 'GENERATION_ERROR'
  | 'DISCONNECTED'
  | 'ERROR'
  | 'UNVERIFIED';

export type OllamaConnectionStatus = 'CONNECTED' | 'MODEL_DISCOVERED' | 'CONNECTION_ERROR' | 'UNVERIFIED';
export type OllamaGenerationStatus = 'GENERATION_SUCCESS' | 'GENERATION_ERROR' | 'NOT_TESTED';

export interface OllamaProfile {
  id: string;
  name: string;
  connectionType: OllamaConnectionType;
  baseUrl: string;
  apiFormat: OllamaApiFormat;
  authType: OllamaAuthType;
  apiKey?: string;
  customHeaderName?: string;
  customHeaderValue?: string;
  timeoutMs: number;
  assignedModel: string;
  availableModels: DiscoveredAiModel[];
  status: OllamaStatus;
  connectionStatus?: OllamaConnectionStatus;
  generationStatus?: OllamaGenerationStatus;
  serverVersion?: string | null;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  latencyMs: number | null;
  httpStatus: number | null;
  active: boolean;
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OllamaCatalogItem {
  name: string;
  tag: string;
  parameterSize: string;
  downloadSizeGb: number;
  minRamGb: number;
  description: string;
  tags: string[];
  recommendedHardware: string;
  supportsVision: boolean;
  supportsTools: boolean;
  supportsCoding: boolean;
  supportsReasoning: boolean;
}

export interface OllamaDownloadJob {
  jobId: string;
  profileId: string;
  modelName: string;
  status: 'QUEUED' | 'DOWNLOADING' | 'EXTRACTING' | 'INSTALLED' | 'DOWNLOAD_FAILED' | 'CANCELLED';
  progressPercent: number;
  completedBytes: number;
  totalBytes: number;
  digest: string | null;
  stageMessage: string;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface OllamaTelemetry {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  averageLatencyMs: number;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  activeRequests: number;
  queuedRequests: number;
  installedModelsCount: number;
  serverOnline: boolean;
}

/**
 * Official Curated Ollama Model Library Catalog.
 * Up-to-date specs, parameter counts, required RAM, and architectural tags.
 */
export const OLLAMA_MODEL_LIBRARY: readonly OllamaCatalogItem[] = [
  {
    name: 'deepseek-r1:7b',
    tag: '7b',
    parameterSize: '7B',
    downloadSizeGb: 4.7,
    minRamGb: 8,
    description: 'DeepSeek R1 reasoning model with open weights, state-of-the-art math and algorithmic chain-of-thought.',
    tags: ['reasoning', 'math', 'coding'],
    recommendedHardware: '8GB+ System RAM / 6GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'deepseek-r1:8b',
    tag: '8b',
    parameterSize: '8B',
    downloadSizeGb: 4.9,
    minRamGb: 8,
    description: 'DeepSeek R1 8B distilled from Llama 3.1 with calibrated reasoning and fast inference.',
    tags: ['reasoning', 'llama-base', 'fast'],
    recommendedHardware: '8GB+ System RAM / 6GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'deepseek-r1:14b',
    tag: '14b',
    parameterSize: '14B',
    downloadSizeGb: 9.0,
    minRamGb: 16,
    description: 'DeepSeek R1 14B distilled from Qwen 2.5 offering superior institutional analysis and multi-step logic.',
    tags: ['reasoning', 'qwen-base', 'complex-analysis'],
    recommendedHardware: '16GB+ System RAM / 12GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'deepseek-r1:32b',
    tag: '32b',
    parameterSize: '32B',
    downloadSizeGb: 20.0,
    minRamGb: 32,
    description: 'DeepSeek R1 32B high-capacity reasoning model approaching frontier closed-source benchmarks.',
    tags: ['reasoning', 'frontier', 'large'],
    recommendedHardware: '32GB+ System RAM / 24GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'qwen2.5:7b',
    tag: '7b',
    parameterSize: '7B',
    downloadSizeGb: 4.5,
    minRamGb: 8,
    description: 'Alibaba Qwen 2.5 general intelligence model with strong reasoning, instruction following, and multilingual support.',
    tags: ['general', 'multilingual', 'structured-json'],
    recommendedHardware: '8GB+ System RAM / 6GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: false,
  },
  {
    name: 'qwen2.5:14b',
    tag: '14b',
    parameterSize: '14B',
    downloadSizeGb: 9.0,
    minRamGb: 16,
    description: 'Qwen 2.5 14B sweet-spot model for complex trading setup verification and structured analysis.',
    tags: ['general', 'high-accuracy', 'structured-json'],
    recommendedHardware: '16GB+ System RAM / 12GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'qwen2.5-coder:7b',
    tag: '7b',
    parameterSize: '7B',
    downloadSizeGb: 4.5,
    minRamGb: 8,
    description: 'Qwen 2.5 Coder specialized for code generation, software diagnostics, and algorithmic precision.',
    tags: ['coding', 'diagnostics', 'tools'],
    recommendedHardware: '8GB+ System RAM / 6GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: false,
  },
  {
    name: 'qwen2.5-coder:14b',
    tag: '14b',
    parameterSize: '14B',
    downloadSizeGb: 9.0,
    minRamGb: 16,
    description: 'Qwen 2.5 Coder 14B top-tier code intelligence model with 128k context support.',
    tags: ['coding', 'advanced-logic', '128k'],
    recommendedHardware: '16GB+ System RAM / 12GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'llama3.3:70b',
    tag: '70b',
    parameterSize: '70B',
    downloadSizeGb: 43.0,
    minRamGb: 64,
    description: 'Meta Llama 3.3 flagship open model with 128K context window, matching previous 405B performance.',
    tags: ['flagship', '128k', 'general'],
    recommendedHardware: '64GB+ System RAM / Dual 24GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'llama3.2:3b',
    tag: '3b',
    parameterSize: '3B',
    downloadSizeGb: 2.0,
    minRamGb: 4,
    description: 'Meta Llama 3.2 compact 3B model optimized for ultra-fast local CPU inference and low latency.',
    tags: ['fast', 'edge', 'cpu-friendly'],
    recommendedHardware: '4GB+ System RAM (runs on any PC)',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: false,
    supportsReasoning: false,
  },
  {
    name: 'llama3.2:1b',
    tag: '1b',
    parameterSize: '1B',
    downloadSizeGb: 1.3,
    minRamGb: 2,
    description: 'Ultra-lightweight 1B model designed for mobile and resource-constrained background monitoring.',
    tags: ['ultra-light', 'fast'],
    recommendedHardware: '2GB+ System RAM',
    supportsVision: false,
    supportsTools: false,
    supportsCoding: false,
    supportsReasoning: false,
  },
  {
    name: 'llama3.2-vision:11b',
    tag: '11b',
    parameterSize: '11B',
    downloadSizeGb: 7.9,
    minRamGb: 16,
    description: 'Meta multimodal model capable of visual reasoning over chart screenshots and image data.',
    tags: ['vision', 'multimodal', 'chart-analysis'],
    recommendedHardware: '16GB+ System RAM / 10GB VRAM',
    supportsVision: true,
    supportsTools: true,
    supportsCoding: false,
    supportsReasoning: false,
  },
  {
    name: 'mistral:7b',
    tag: '7b',
    parameterSize: '7B',
    downloadSizeGb: 4.1,
    minRamGb: 8,
    description: 'Mistral 7B v0.3 versatile model with sliding window attention and native function calling.',
    tags: ['general', 'reasoning', 'tools'],
    recommendedHardware: '8GB+ System RAM / 6GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: false,
  },
  {
    name: 'phi4:14b',
    tag: '14b',
    parameterSize: '14B',
    downloadSizeGb: 9.1,
    minRamGb: 16,
    description: 'Microsoft Phi-4 cutting-edge reasoning model focused on mathematical rigor and synthetic data depth.',
    tags: ['reasoning', 'math', 'stem'],
    recommendedHardware: '16GB+ System RAM / 12GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'gemma2:9b',
    tag: '9b',
    parameterSize: '9B',
    downloadSizeGb: 5.5,
    minRamGb: 8,
    description: 'Google Gemma 2 built on Gemini technology with interleaved local-global attention.',
    tags: ['google', 'reasoning', 'general'],
    recommendedHardware: '8GB+ System RAM / 8GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: false,
  },
  {
    name: 'gemma2:27b',
    tag: '27b',
    parameterSize: '27B',
    downloadSizeGb: 16.0,
    minRamGb: 32,
    description: 'Google Gemma 2 27B high-performance model for deep research and market narrative synthesis.',
    tags: ['google', 'large', 'reasoning'],
    recommendedHardware: '32GB+ System RAM / 20GB VRAM',
    supportsVision: false,
    supportsTools: true,
    supportsCoding: true,
    supportsReasoning: true,
  },
  {
    name: 'starcoder2:7b',
    tag: '7b',
    parameterSize: '7B',
    downloadSizeGb: 4.0,
    minRamGb: 8,
    description: 'BigCode StarCoder 2 trained on 600+ programming languages for precision script inspection.',
    tags: ['coding', 'developer'],
    recommendedHardware: '8GB+ System RAM / 6GB VRAM',
    supportsVision: false,
    supportsTools: false,
    supportsCoding: true,
    supportsReasoning: false,
  },
] as const;

// ----------------- Profile Persistence & In-Memory State -----------------
let cachedProfiles: OllamaProfile[] | null = null;
let cachedTelemetry: OllamaTelemetry | null = null;
const activeDownloadControllers = new Map<string, AbortController>();
const activeDownloadJobs = new Map<string, OllamaDownloadJob>();

function loadProfilesFromDisk(): OllamaProfile[] {
  if (cachedProfiles) return cachedProfiles;
  try {
    if (!fs.existsSync(PROFILES_PATH)) {
      const defaultProfile: OllamaProfile = {
        id: 'ollama-local-pc',
        name: 'Ollama Local AI',
        connectionType: 'local',
        baseUrl: 'http://127.0.0.1:11434',
        apiFormat: 'native',
        authType: 'none',
        apiKey: '',
        timeoutMs: 30_000,
        assignedModel: '',
        availableModels: [],
        status: 'UNVERIFIED',
        connectionStatus: 'UNVERIFIED',
        generationStatus: 'NOT_TESTED',
        serverVersion: null,
        lastTestedAt: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastErrorMessage: null,
        latencyMs: null,
        httpStatus: null,
        active: false,
        isDefault: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      cachedProfiles = [defaultProfile];
      writeProfilesToDisk(cachedProfiles);
      syncProfileToCustomProviders(defaultProfile);
      return cachedProfiles;
    }
    const raw = JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf8')) as OllamaProfile[];
    cachedProfiles = Array.isArray(raw) ? raw : [];
    // Ensure all profiles are registered as custom providers
    for (const p of cachedProfiles) {
      syncProfileToCustomProviders(p);
    }
    return cachedProfiles;
  } catch {
    cachedProfiles = [];
    return cachedProfiles;
  }
}

function writeProfilesToDisk(profiles: OllamaProfile[]): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${PROFILES_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(profiles, null, 2), 'utf8');
    fs.renameSync(tmp, PROFILES_PATH);
    cachedProfiles = profiles;
  } catch {
    // Non-fatal write error
  }
}

function loadTelemetryFromDisk(): OllamaTelemetry {
  if (cachedTelemetry) return cachedTelemetry;
  try {
    if (fs.existsSync(TELEMETRY_PATH)) {
      cachedTelemetry = JSON.parse(fs.readFileSync(TELEMETRY_PATH, 'utf8')) as OllamaTelemetry;
      return cachedTelemetry!;
    }
  } catch {
    // fallback
  }
  cachedTelemetry = {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    averageLatencyMs: 0,
    lastTestedAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastErrorMessage: null,
    activeRequests: 0,
    queuedRequests: 0,
    installedModelsCount: 0,
    serverOnline: false,
  };
  return cachedTelemetry;
}

function writeTelemetryToDisk(t: OllamaTelemetry): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TELEMETRY_PATH, JSON.stringify(t, null, 2), 'utf8');
    cachedTelemetry = t;
  } catch {
    // Non-fatal
  }
}

/**
 * Synchronizes an Ollama Profile into store.ts custom AI providers
 * so it immediately becomes selectable across all AI modules and agents.
 */
function getEffectiveRemoteCredential(profile: OllamaProfile): string {
  if (profile.connectionType === 'local') return '';
  const inlineKey = String(profile.apiKey || '').trim();
  if (inlineKey) return inlineKey;
  return String(process.env.OLLAMA_COMPANION_TOKEN || '').trim();
}

function syncProfileToCustomProviders(profile: OllamaProfile): void {
  try {
    const existing = getCustomAiProviderById(profile.id);
    const cleanModel = stripModelsPrefix(profile.assignedModel || '');
    const remoteCred = getEffectiveRemoteCredential(profile);
    if (!existing) {
      addCustomAiProvider({
        id: profile.id,
        name: profile.name,
        protocol: 'openai',
        providerType: 'ollama',
        baseUrl: profile.baseUrl,
        modelId: cleanModel,
        apiKey: remoteCred,
        activate: profile.active,
        enabled: true,
      });
    } else {
      updateCustomAiProvider(profile.id, {
        name: profile.name,
        baseUrl: profile.baseUrl,
        modelId: cleanModel,
        protocol: 'openai',
        providerType: 'ollama',
        apiKey: profile.connectionType === 'local' ? '' : remoteCred,
        availableModels: profile.availableModels,
      });
    }
  } catch {
    // Non-fatal
  }
}

export function listOllamaProfiles(): OllamaProfile[] {
  return loadProfilesFromDisk();
}

export function listPublicOllamaProfiles(): Array<
  Omit<OllamaProfile, 'apiKey' | 'customHeaderValue'> & {
    keyConfigured: boolean;
    keyMasked: string | null;
  }
> {
  return loadProfilesFromDisk().map((p) => {
    const eff = getEffectiveRemoteCredential(p);
    const masked =
      p.connectionType !== 'local' && eff
        ? `${eff.slice(0, 4)}••••${eff.slice(-2)}`
        : p.connectionType !== 'local' && p.customHeaderValue
        ? '•••• (header)'
        : null;
    const { apiKey: _k, customHeaderValue: _hv, ...safe } = p;
    return {
      ...safe,
      keyConfigured: Boolean(eff || p.customHeaderValue),
      keyMasked: masked,
    };
  });
}

export function getOllamaProfileById(id: string): OllamaProfile | null {
  const list = listOllamaProfiles();
  return list.find((p) => p.id === id) || null;
}

export function saveOllamaProfile(input: {
  id?: string;
  name: string;
  connectionType: OllamaConnectionType;
  baseUrl: string;
  apiFormat?: OllamaApiFormat;
  authType?: OllamaAuthType;
  apiKey?: string;
  customHeaderName?: string;
  customHeaderValue?: string;
  timeoutMs?: number;
  assignedModel?: string;
  active?: boolean;
}): { ok: true; profile: OllamaProfile } | { ok: false; error: string } {
  const profiles = loadProfilesFromDisk();
  const trimmedName = String(input.name || '').trim();
  if (!trimmedName) {
    return { ok: false, error: 'Connection profile name is required.' };
  }

  let rawUrl = String(input.baseUrl || '').trim().replace(/\/+$/, '');
  if (!rawUrl) {
    rawUrl = input.connectionType === 'cloud'
      ? 'https://ollama.com/v1'
      : 'http://127.0.0.1:11434';
  }

  // Enforce proper protocol
  if (!/^https?:\/\//i.test(rawUrl)) {
    rawUrl = input.connectionType === 'remote' || input.connectionType === 'cloud' ? `https://${rawUrl}` : `http://${rawUrl}`;
  }

  try {
    rawUrl = validateProviderBaseUrl(rawUrl, 'ollama');
  } catch (urlErr) {
    return { ok: false, error: urlErr instanceof Error ? urlErr.message : 'Invalid Ollama URL.' };
  }

  const cleanAssignedModel = stripModelsPrefix(input.assignedModel || '');
  const now = new Date().toISOString();
  const isLocal = input.connectionType === 'local';

  // Local PC Ollama MUST NEVER require or store an API key.
  // Remote companion / cloud tunnel supports optional Bearer / custom header auth.
  const nextAuthType: OllamaAuthType = isLocal
    ? 'none'
    : input.authType === 'bearer' || input.authType === 'custom_header'
    ? input.authType
    : input.apiKey?.trim()
    ? 'bearer'
    : 'none';
  const nextApiKey = isLocal ? '' : String(input.apiKey ?? '').trim();
  const nextHeaderName = isLocal ? undefined : input.customHeaderName?.trim() || undefined;
  const nextHeaderValue = isLocal ? undefined : input.customHeaderValue?.trim() || undefined;

  let profile: OllamaProfile;
  if (input.id) {
    const idx = profiles.findIndex((p) => p.id === input.id);
    if (idx === -1) {
      return { ok: false, error: `Profile "${input.id}" not found.` };
    }
    const prev = profiles[idx];
    const urlChanged = prev.baseUrl !== rawUrl;
    const modelChanged = prev.assignedModel !== cleanAssignedModel;
    profile = {
      ...prev,
      name: trimmedName,
      connectionType: input.connectionType,
      baseUrl: rawUrl,
      apiFormat: isNativeOllamaBaseUrl(rawUrl, 'ollama') ? 'native' : 'openai',
      authType: isLocal ? 'none' : input.authType ?? prev.authType ?? 'none',
      apiKey: isLocal ? '' : nextApiKey || prev.apiKey || '',
      customHeaderName: isLocal ? undefined : nextHeaderName ?? prev.customHeaderName,
      customHeaderValue: isLocal ? undefined : nextHeaderValue ?? prev.customHeaderValue,
      timeoutMs: input.timeoutMs ?? prev.timeoutMs,
      assignedModel: cleanAssignedModel,
      status: urlChanged ? 'UNVERIFIED' : modelChanged && prev.status === 'GENERATION_SUCCESS' ? (prev.connectionStatus || 'MODEL_DISCOVERED') : prev.status,
      connectionStatus: urlChanged ? 'UNVERIFIED' : prev.connectionStatus,
      generationStatus: urlChanged || modelChanged ? 'NOT_TESTED' : prev.generationStatus,
      serverVersion: urlChanged ? null : prev.serverVersion,
      lastErrorMessage: urlChanged ? null : prev.lastErrorMessage,
      active: input.active !== undefined ? input.active : prev.active,
      updatedAt: now,
    };
    profiles[idx] = profile;
  } else {
    const newId = `ollama-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    profile = {
      id: newId,
      name: trimmedName,
      connectionType: input.connectionType,
      baseUrl: rawUrl,
      apiFormat: isNativeOllamaBaseUrl(rawUrl, 'ollama') ? 'native' : 'openai',
      authType: nextAuthType,
      apiKey: nextApiKey,
      customHeaderName: nextHeaderName,
      customHeaderValue: nextHeaderValue,
      timeoutMs: input.timeoutMs ?? 30_000,
      assignedModel: cleanAssignedModel,
      availableModels: [],
      status: 'UNVERIFIED',
      connectionStatus: 'UNVERIFIED',
      generationStatus: 'NOT_TESTED',
      serverVersion: null,
      lastTestedAt: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastErrorMessage: null,
      latencyMs: null,
      httpStatus: null,
      active: Boolean(input.active),
      createdAt: now,
      updatedAt: now,
    };
    profiles.push(profile);
  }

  writeProfilesToDisk(profiles);
  syncProfileToCustomProviders(profile);
  return { ok: true, profile };
}

export function deleteOllamaProfile(id: string): { ok: true } | { ok: false; error: string } {
  const profiles = loadProfilesFromDisk();
  const idx = profiles.findIndex((p) => p.id === id);
  if (idx === -1) {
    return { ok: false, error: `Profile "${id}" not found.` };
  }
  if (profiles[idx].isDefault && profiles.length === 1) {
    return { ok: false, error: 'Cannot delete the only Ollama profile. You can edit its settings instead.' };
  }

  profiles.splice(idx, 1);
  writeProfilesToDisk(profiles);
  deleteCustomAiProvider(id);
  return { ok: true };
}

/**
 * Builds request headers for an Ollama server.
 * Local PC Ollama strictly sends zero API key headers; remote companion tunnels can use Bearer or custom header.
 */
function buildOllamaHeaders(profile: OllamaProfile): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (profile.connectionType === 'local') {
    return headers;
  }
  const token = getEffectiveRemoteCredential(profile);
  if ((profile.authType === 'bearer' || (!profile.authType && token)) && token) {
    headers.Authorization = `Bearer ${token}`;
  } else if (profile.authType === 'custom_header' && profile.customHeaderName && profile.customHeaderValue) {
    headers[profile.customHeaderName] = profile.customHeaderValue;
  }
  return headers;
}

/**
 * Extracts root host for native /api endpoints from configured baseUrl.
 */
function getOllamaRootUrl(baseUrl: string): string {
  return buildOllamaRootUrl(baseUrl || 'http://127.0.0.1:11434');
}

export function isLoopbackHost(urlOrHost: string): boolean {
  try {
    const raw = /^https?:\/\//i.test(urlOrHost) ? new URL(urlOrHost).hostname : urlOrHost;
    const h = raw.replace(/^\[|\]$/g, '').toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '0.0.0.0';
  } catch {
    return /127\.0\.0\.1|localhost|::1/i.test(urlOrHost);
  }
}

/**
 * Formats low-level fetch/network errors with underlying cause code (e.g. ECONNREFUSED).
 */
function formatOllamaNetworkError(err: unknown): string {
  if (!err) return 'Unknown network error';
  const base = err instanceof Error ? err.message : String(err);
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  const details: string[] = [];
  if (cause?.code && !base.includes(cause.code)) details.push(cause.code);
  if (cause?.message && !base.includes(cause.message) && cause.message !== cause.code) {
    details.push(cause.message);
  }
  return sanitizeAiSecretText(details.length > 0 ? `${base} (${details.join(': ')})` : base);
}

/**
 * Parses an Ollama native GET /api/tags payload strictly, requiring a valid `models` array.
 */
function parseOllamaTagsPayload(rawText: string): {
  ok: true;
  models: DiscoveredAiModel[];
} | {
  ok: false;
  error: string;
} {
  let data: unknown;
  try {
    data = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      error: `Invalid JSON returned from /api/tags: ${sanitizeAiSecretText(rawText).slice(0, 140)}`,
    };
  }
  const obj = data as { models?: unknown } | null;
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.models)) {
    return {
      ok: false,
      error: 'Ollama /api/tags returned an invalid response: missing "models" array.',
    };
  }
  const models: DiscoveredAiModel[] = (
    obj.models as Array<{
      name?: string;
      model?: string;
      details?: { parameter_size?: string; quantization_level?: string };
    }>
  )
    .filter((m) => Boolean(m && (m.name || m.model)))
    .map((m) => {
      const id = String(m.name || m.model || '').trim();
      const param = m.details?.parameter_size ? ` (${m.details.parameter_size})` : '';
      const quant = m.details?.quantization_level ? ` [${m.details.quantization_level}]` : '';
      return {
        id,
        displayName: `${id}${param}${quant}`,
        supportedMethods: ['api.chat', 'api.show', 'generate'],
        supportsGeneration: true,
        multimodal: /vision|llava|vl|multimodal/i.test(id),
        reasoning: /r1|deepseek|reasoner|thinking|qwen/i.test(id),
      };
    });
  return { ok: true, models };
}

/**
 * Health check for an Ollama server. Strictly verifies GET /api/tags returns HTTP 2xx
 * with a valid `models` array. Optionally fetches /api/version after /api/tags succeeds.
 * Never reports HTTP 503 due to API-key validation.
 */
export async function checkOllamaServer(profileId?: string): Promise<{
  ok: boolean;
  online: boolean;
  profileId: string;
  rootUrl: string;
  version: string | null;
  connectionStatus: OllamaConnectionStatus;
  generationStatus: OllamaGenerationStatus;
  installedModelsCount: number;
  models: DiscoveredAiModel[];
  latencyMs: number;
  httpStatus: number;
  errorMessage?: string;
}> {
  const profiles = loadProfilesFromDisk();
  const profile = profileId
    ? profiles.find((p) => p.id === profileId) || null
    : profiles.find((p) => p.isDefault) || profiles[0] || null;

  if (!profile) {
    return {
      ok: false,
      online: false,
      profileId: profileId || '',
      rootUrl: 'http://127.0.0.1:11434',
      version: null,
      connectionStatus: 'CONNECTION_ERROR',
      generationStatus: 'NOT_TESTED',
      installedModelsCount: 0,
      models: [],
      latencyMs: 0,
      httpStatus: 404,
      errorMessage: `Ollama profile "${profileId || 'default'}" not found.`,
    };
  }

  const startedAt = Date.now();
  let rootUrl = 'http://127.0.0.1:11434';
  try {
    rootUrl = getOllamaRootUrl(profile.baseUrl);
  } catch (urlErr) {
    const msg = urlErr instanceof Error ? urlErr.message : String(urlErr);
    recordAiProviderError({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: profile.assignedModel || 'ollama-server',
      endpointUrl: profile.baseUrl,
      httpStatus: 400,
      rawMessage: msg,
      affectedModule: 'Ollama Local AI',
    });
    return {
      ok: false,
      online: false,
      profileId: profile.id,
      rootUrl: profile.baseUrl,
      version: null,
      connectionStatus: 'CONNECTION_ERROR',
      generationStatus: profile.generationStatus || 'NOT_TESTED',
      installedModelsCount: 0,
      models: [],
      latencyMs: Date.now() - startedAt,
      httpStatus: 400,
      errorMessage: msg,
    };
  }

  if (detectOllamaEnvironment() === 'CLOUD_DEPLOYMENT' && isLoopbackHost(rootUrl)) {
    const cloudMsg =
      'LOCAL_ONLY_IN_CLOUD_PREVIEW: Local loopback Ollama (http://127.0.0.1:11434) is disabled in Cloud Deployment preview. Configure a remote HTTPS Ollama companion tunnel or use an active Cloud AI provider.';
    return {
      ok: false,
      online: false,
      profileId: profile.id,
      rootUrl,
      version: null,
      connectionStatus: profile.connectionStatus || 'UNVERIFIED',
      generationStatus: profile.generationStatus || 'NOT_TESTED',
      installedModelsCount: 0,
      models: [],
      latencyMs: Date.now() - startedAt,
      httpStatus: 400,
      errorMessage: cloudMsg,
    };
  }

  const headers = buildOllamaHeaders(profile);
  const tagsUrl = `${rootUrl}/api/tags`;
  let version: string | null = null;
  let online = false;
  let httpStatus = 0;
  let models: DiscoveredAiModel[] = [];
  let errMsg: string | undefined;

  // 1. Mandatory health check: native GET /api/tags must return HTTP 2xx + valid models array
  try {
    const { response } = await fetchWithBoundedRetry(
      tagsUrl,
      { method: 'GET', headers },
      { timeoutMs: 6_000, maxRetries: 0 }
    );
    httpStatus = response.status;
    const rawBody = await response.text().catch(() => '');
    if (response.ok) {
      const parsed = parseOllamaTagsPayload(rawBody);
      if (parsed.ok) {
        online = true;
        models = parsed.models;
      } else {
        errMsg = parsed.error;
      }
    } else {
      errMsg = `HTTP ${response.status} from ${tagsUrl}${rawBody ? `: ${sanitizeAiSecretText(rawBody).slice(0, 200)}` : ''}`;
    }
  } catch (err) {
    httpStatus = 0;
    errMsg = formatOllamaNetworkError(err);
  }

  // 2. Best-effort version check only after /api/tags succeeded
  if (online) {
    try {
      const { response } = await fetchWithBoundedRetry(
        `${rootUrl}/api/version`,
        { method: 'GET', headers },
        { timeoutMs: 3_000, maxRetries: 0 }
      );
      if (response.ok) {
        const verData = (await response.json().catch(() => ({}))) as { version?: string };
        if (verData.version) version = String(verData.version).trim();
      }
    } catch {
      // Optional metadata; do not fail health check
    }
  }

  const latencyMs = Date.now() - startedAt;
  const connectionStatus: OllamaConnectionStatus = online
    ? models.length > 0
      ? 'MODEL_DISCOVERED'
      : 'CONNECTED'
    : 'CONNECTION_ERROR';

  const finalError = online
    ? undefined
    : `Ollama Local AI health check failed at ${tagsUrl} (${httpStatus > 0 ? `HTTP ${httpStatus}` : 'Network Error'}: ${sanitizeAiSecretText(errMsg || 'Connection refused or timeout')}). Verify Ollama is running on the machine hosting this backend (or configure a secure tunnel/local bridge).`;

  const idx = profiles.findIndex((p) => p.id === profile.id);
  let nextGenerationStatus: OllamaGenerationStatus = profile.generationStatus || 'NOT_TESTED';
  if (idx !== -1) {
    const prev = profiles[idx];
    const autoAssigned =
      online && !prev.assignedModel && models.length > 0 ? models[0].id : prev.assignedModel;
    const assignedStillInstalled = Boolean(autoAssigned && models.some((m) => m.id === autoAssigned));
    nextGenerationStatus = prev.generationStatus || 'NOT_TESTED';
    const nextStatus: OllamaStatus = online
      ? nextGenerationStatus === 'GENERATION_SUCCESS' && assignedStillInstalled
        ? 'GENERATION_SUCCESS'
        : connectionStatus
      : 'CONNECTION_ERROR';

    profiles[idx] = {
      ...prev,
      status: nextStatus,
      connectionStatus,
      generationStatus: nextGenerationStatus,
      serverVersion: online ? (version ?? prev.serverVersion ?? null) : prev.serverVersion ?? null,
      assignedModel: autoAssigned,
      availableModels: online ? models : prev.availableModels,
      lastTestedAt: new Date().toISOString(),
      lastSuccessAt: online ? new Date().toISOString() : prev.lastSuccessAt,
      lastFailureAt: online ? prev.lastFailureAt : new Date().toISOString(),
      lastErrorMessage: finalError ? finalError.slice(0, 260) : null,
      latencyMs,
      httpStatus,
      updatedAt: new Date().toISOString(),
    };
    writeProfilesToDisk(profiles);
    syncProfileToCustomProviders(profiles[idx]);
  }

  const t = loadTelemetryFromDisk();
  t.serverOnline = online;
  t.installedModelsCount = online ? models.length : t.installedModelsCount;
  t.lastTestedAt = new Date().toISOString();
  if (online) t.lastSuccessAt = new Date().toISOString();
  else {
    t.lastFailureAt = new Date().toISOString();
    t.lastErrorMessage = finalError ? finalError.slice(0, 260) : 'Ollama offline';
  }
  writeTelemetryToDisk(t);

  if (!online && finalError && profile.active) {
    recordAiProviderError({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: profile.assignedModel || 'ollama-server',
      endpointUrl: tagsUrl,
      httpStatus,
      rawMessage: finalError,
      affectedModule: 'Ollama Local AI',
    });
  }

  return {
    ok: online,
    online,
    profileId: profile.id,
    rootUrl,
    version,
    connectionStatus,
    generationStatus: nextGenerationStatus,
    installedModelsCount: online ? models.length : 0,
    models: online ? models : [],
    latencyMs,
    httpStatus,
    errorMessage: finalError,
  };
}

/**
 * Discovers models installed on the specified Ollama server using native GET /api/tags.
 * Never falls back to /v1/models in native mode.
 */
export async function discoverOllamaModels(profileId: string): Promise<{
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  connectionStatus: OllamaConnectionStatus;
  models: DiscoveredAiModel[];
  errorMessage?: string;
}> {
  const profile = getOllamaProfileById(profileId);
  if (!profile) {
    return {
      ok: false,
      httpStatus: 404,
      latencyMs: 0,
      connectionStatus: 'CONNECTION_ERROR',
      models: [],
      errorMessage: `Profile "${profileId}" not found.`,
    };
  }

  const startedAt = Date.now();
  let rootUrl = 'http://127.0.0.1:11434';
  try {
    rootUrl = getOllamaRootUrl(profile.baseUrl);
  } catch (urlErr) {
    const msg = urlErr instanceof Error ? urlErr.message : String(urlErr);
    recordAiProviderError({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: profile.assignedModel || 'ollama-discovery',
      endpointUrl: profile.baseUrl,
      httpStatus: 400,
      rawMessage: msg,
      affectedModule: 'Ollama Local AI',
    });
    return {
      ok: false,
      httpStatus: 400,
      latencyMs: Date.now() - startedAt,
      connectionStatus: 'CONNECTION_ERROR',
      models: [],
      errorMessage: msg,
    };
  }

  if (detectOllamaEnvironment() === 'CLOUD_DEPLOYMENT' && isLoopbackHost(rootUrl)) {
    return {
      ok: false,
      httpStatus: 400,
      latencyMs: Date.now() - startedAt,
      connectionStatus: profile.connectionStatus || 'UNVERIFIED',
      models: [],
      errorMessage:
        'LOCAL_ONLY_IN_CLOUD_PREVIEW: Local loopback Ollama (http://127.0.0.1:11434) cannot be queried from Cloud Deployment preview.',
    };
  }

  const nativeTagsUrl = `${rootUrl}/api/tags`;
  const headers = buildOllamaHeaders(profile);
  const explicitV1 = profile.apiFormat === 'openai' || !isNativeOllamaBaseUrl(profile.baseUrl, 'ollama');
  const targetUrl = explicitV1 ? `${rootUrl}/v1/models` : nativeTagsUrl;

  let models: DiscoveredAiModel[] = [];
  let success = false;
  let httpStatus = 0;
  let errMsg: string | undefined;

  if (!explicitV1) {
    // Native Ollama mode: strictly GET /api/tags (no /v1/models fallback)
    try {
      const { response } = await fetchWithBoundedRetry(
        nativeTagsUrl,
        { method: 'GET', headers },
        { timeoutMs: 8_000, maxRetries: 0 }
      );
      httpStatus = response.status;
      const rawBody = await response.text().catch(() => '');
      if (response.ok) {
        const parsed = parseOllamaTagsPayload(rawBody);
        if (parsed.ok) {
          success = true;
          models = parsed.models;
        } else {
          errMsg = parsed.error;
        }
      } else {
        errMsg = `HTTP ${response.status} from ${nativeTagsUrl}${rawBody ? `: ${sanitizeAiSecretText(rawBody).slice(0, 200)}` : ''}`;
      }
    } catch (err) {
      httpStatus = 0;
      errMsg = formatOllamaNetworkError(err);
    }
  } else {
    // Explicit OpenAI-compatible /v1 baseUrl only
    try {
      const { response } = await fetchWithBoundedRetry(
        targetUrl,
        { method: 'GET', headers },
        { timeoutMs: 8_000, maxRetries: 0 }
      );
      httpStatus = response.status;
      const rawBody = await response.text().catch(() => '');
      if (response.ok) {
        const data = JSON.parse(rawBody) as { data?: Array<{ id?: string; name?: string }> };
        if (Array.isArray(data?.data)) {
          success = true;
          models = data.data
            .filter((m) => Boolean(m.id))
            .map((m) => {
              const id = String(m.id).trim();
              return {
                id,
                displayName: m.name || id,
                supportedMethods: ['chat.completions'],
                supportsGeneration: true,
                multimodal: /vision|llava|vl|multimodal/i.test(id),
                reasoning: /r1|deepseek|reasoner|thinking|qwen/i.test(id),
              };
            });
        } else {
          errMsg = 'OpenAI-compatible /v1/models response is missing a "data" array.';
        }
      } else {
        errMsg = `HTTP ${response.status} from ${targetUrl}${rawBody ? `: ${sanitizeAiSecretText(rawBody).slice(0, 200)}` : ''}`;
      }
    } catch (err) {
      httpStatus = 0;
      errMsg = formatOllamaNetworkError(err);
    }
  }

  const latencyMs = Date.now() - startedAt;
  const connectionStatus: OllamaConnectionStatus = success
    ? models.length > 0
      ? 'MODEL_DISCOVERED'
      : 'CONNECTED'
    : 'CONNECTION_ERROR';

  const finalError = success
    ? undefined
    : `Ollama model discovery failed at ${targetUrl} (${httpStatus > 0 ? `HTTP ${httpStatus}` : 'Network Error'}: ${sanitizeAiSecretText(errMsg || 'Connection refused or timeout')}). Verify Ollama is running on the backend host (or via a secure tunnel/local bridge).`;

  // Update profile status & actually installed models (never invent models)
  const profiles = loadProfilesFromDisk();
  const idx = profiles.findIndex((p) => p.id === profileId);
  if (idx !== -1) {
    const prev = profiles[idx];
    const autoAssigned =
      success && !prev.assignedModel && models.length > 0 ? models[0].id : prev.assignedModel;
    const assignedStillInstalled = Boolean(autoAssigned && models.some((m) => m.id === autoAssigned));
    const nextStatus: OllamaStatus = success
      ? prev.generationStatus === 'GENERATION_SUCCESS' && assignedStillInstalled
        ? 'GENERATION_SUCCESS'
        : connectionStatus
      : 'CONNECTION_ERROR';

    profiles[idx] = {
      ...prev,
      status: nextStatus,
      connectionStatus,
      assignedModel: autoAssigned,
      availableModels: success ? models : prev.availableModels,
      lastTestedAt: new Date().toISOString(),
      lastSuccessAt: success ? new Date().toISOString() : prev.lastSuccessAt,
      lastFailureAt: success ? prev.lastFailureAt : new Date().toISOString(),
      lastErrorMessage: finalError ? finalError.slice(0, 260) : null,
      latencyMs,
      httpStatus,
      updatedAt: new Date().toISOString(),
    };
    writeProfilesToDisk(profiles);
    syncProfileToCustomProviders(profiles[idx]);
  }

  // Update telemetry
  const t = loadTelemetryFromDisk();
  t.serverOnline = success;
  if (success) t.installedModelsCount = models.length;
  t.lastTestedAt = new Date().toISOString();
  if (success) t.lastSuccessAt = new Date().toISOString();
  else {
    t.lastFailureAt = new Date().toISOString();
    t.lastErrorMessage = finalError ? finalError.slice(0, 260) : 'Discovery failed';
  }
  writeTelemetryToDisk(t);

  if (!success && finalError && profile.active) {
    recordAiProviderError({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: profile.assignedModel || 'ollama-discovery',
      endpointUrl: targetUrl,
      httpStatus,
      rawMessage: finalError,
      affectedModule: 'Ollama Local AI',
    });
  }

  return {
    ok: success,
    httpStatus,
    latencyMs,
    connectionStatus,
    models,
    errorMessage: finalError,
  };
}

/**
 * Inspects an installed Ollama model using native POST /api/show.
 */
export async function inspectOllamaModel(
  profileId: string,
  modelName: string
): Promise<{
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  model: string;
  details?: Record<string, unknown>;
  parameters?: string;
  template?: string;
  modelfile?: string;
  capabilities?: string[];
  errorMessage?: string;
}> {
  const profile = getOllamaProfileById(profileId);
  if (!profile) {
    return { ok: false, httpStatus: 404, latencyMs: 0, model: modelName, errorMessage: `Profile "${profileId}" not found.` };
  }
  const cleanName = stripModelsPrefix(String(modelName || '').trim());
  if (!cleanName) {
    return { ok: false, httpStatus: 400, latencyMs: 0, model: '', errorMessage: 'Model name is required.' };
  }

  const startedAt = Date.now();
  let rootUrl = 'http://127.0.0.1:11434';
  try {
    rootUrl = getOllamaRootUrl(profile.baseUrl);
  } catch (urlErr) {
    const msg = urlErr instanceof Error ? urlErr.message : String(urlErr);
    return { ok: false, httpStatus: 400, latencyMs: Date.now() - startedAt, model: cleanName, errorMessage: msg };
  }

  if (detectOllamaEnvironment() === 'CLOUD_DEPLOYMENT' && isLoopbackHost(rootUrl)) {
    return {
      ok: false,
      httpStatus: 400,
      latencyMs: Date.now() - startedAt,
      model: cleanName,
      errorMessage:
        'LOCAL_ONLY_IN_CLOUD_PREVIEW: Local loopback Ollama cannot be inspected from Cloud Deployment preview.',
    };
  }

  const showUrl = `${rootUrl}/api/show`;
  try {
    const { response } = await fetchWithBoundedRetry(
      showUrl,
      {
        method: 'POST',
        headers: buildOllamaHeaders(profile),
        body: JSON.stringify({ name: cleanName }),
      },
      { timeoutMs: 8_000, maxRetries: 0 }
    );
    const latencyMs = Date.now() - startedAt;
    const rawBody = await response.text().catch(() => '');
    if (!response.ok) {
      const errorMessage = `Ollama /api/show failed for "${cleanName}" (HTTP ${response.status})${rawBody ? `: ${sanitizeAiSecretText(rawBody).slice(0, 200)}` : ''}`;
      recordAiProviderError({
        providerId: profile.id,
        providerName: profile.name,
        providerType: 'ollama',
        modelId: cleanName,
        endpointUrl: showUrl,
        httpStatus: response.status,
        rawMessage: errorMessage,
        affectedModule: 'Ollama Local AI',
      });
      return { ok: false, httpStatus: response.status, latencyMs, model: cleanName, errorMessage };
    }

    const data = JSON.parse(rawBody) as {
      details?: Record<string, unknown>;
      parameters?: string;
      template?: string;
      modelfile?: string;
      capabilities?: string[];
    };
    return {
      ok: true,
      httpStatus: response.status,
      latencyMs,
      model: cleanName,
      details: data.details,
      parameters: data.parameters,
      template: data.template,
      modelfile: data.modelfile ? data.modelfile.slice(0, 1200) : undefined,
      capabilities: Array.isArray(data.capabilities) ? data.capabilities : undefined,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const errorMessage = `Ollama /api/show failed for "${cleanName}": ${formatOllamaNetworkError(err)}`;
    recordAiProviderError({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: cleanName,
      endpointUrl: showUrl,
      httpStatus: 0,
      rawMessage: errorMessage,
      affectedModule: 'Ollama Local AI',
    });
    return { ok: false, httpStatus: 0, latencyMs, model: cleanName, errorMessage };
  }
}

/**
 * Tests live generation on an Ollama profile using native POST /api/chat.
 * Tracks generationStatus separately from connectionStatus and never alters other providers.
 */
export async function testOllamaGeneration(profileId: string): Promise<{
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  connectionStatus: OllamaConnectionStatus;
  generationStatus: OllamaGenerationStatus;
  model: string;
  reply: string;
  message: string;
  errorMessage?: string;
}> {
  const profile = getOllamaProfileById(profileId);
  if (!profile) {
    return {
      ok: false,
      httpStatus: 404,
      latencyMs: 0,
      connectionStatus: 'CONNECTION_ERROR',
      generationStatus: 'GENERATION_ERROR',
      model: '',
      reply: '',
      message: `Profile "${profileId}" not found.`,
    };
  }

  const startedAt = Date.now();
  const prevConnStatus: OllamaConnectionStatus = profile.connectionStatus || (profile.availableModels.length > 0 ? 'MODEL_DISCOVERED' : 'UNVERIFIED');
  if (detectOllamaEnvironment() === 'CLOUD_DEPLOYMENT' && isLoopbackHost(profile.baseUrl || '')) {
    const cloudMsg =
      'LOCAL_ONLY_IN_CLOUD_PREVIEW: Local loopback Ollama (http://127.0.0.1:11434) is disabled in Cloud Deployment preview. Activate a Cloud AI engine or configure a remote HTTPS tunnel.';
    return {
      ok: false,
      httpStatus: 400,
      latencyMs: Date.now() - startedAt,
      connectionStatus: prevConnStatus,
      generationStatus: 'NOT_TESTED',
      model: profile.assignedModel || '',
      reply: '',
      message: cloudMsg,
      errorMessage: cloudMsg,
    };
  }
  const cleanModel = stripModelsPrefix(profile.assignedModel || '') || stripModelsPrefix(profile.availableModels[0]?.id || '');
  if (!cleanModel) {
    const noModelMsg = 'No installed Ollama model is selected. Ensure Ollama is running and click Refresh Models.';
    recordAiProviderError({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: 'unselected',
      endpointUrl: `${getOllamaRootUrl(profile.baseUrl)}/api/chat`,
      httpStatus: 400,
      legacyCategory: 'MODEL_UNAVAILABLE',
      rawMessage: noModelMsg,
      affectedModule: 'Ollama Local AI',
    });
    return {
      ok: false,
      httpStatus: 400,
      latencyMs: Date.now() - startedAt,
      connectionStatus: prevConnStatus,
      generationStatus: 'GENERATION_ERROR',
      model: '',
      reply: '',
      message: noModelMsg,
      errorMessage: noModelMsg,
    };
  }

  const t = loadTelemetryFromDisk();
  t.totalRequests += 1;
  t.activeRequests += 1;

  try {
    const res = await generateProviderText(
      {
        id: profile.id,
        name: profile.name,
        providerType: 'ollama',
        protocol: 'openai',
        baseUrl: profile.baseUrl,
        modelId: cleanModel,
        apiKey: getEffectiveRemoteCredential(profile),
      },
      {
        systemInstruction: 'You are a test probe. Return only the requested text.',
        prompt: AI_TEST_PROBE_PROMPT,
        thinkingLevel: 'LOW',
        maxOutputTokens: 64,
        disableThinking: true,
        timeoutMs: Math.max(10_000, profile.timeoutMs),
      }
    );

    const latencyMs = Date.now() - startedAt;
    const nextConnStatus: OllamaConnectionStatus =
      prevConnStatus === 'MODEL_DISCOVERED' || profile.availableModels.length > 0 ? 'MODEL_DISCOVERED' : 'CONNECTED';

    t.activeRequests = Math.max(0, t.activeRequests - 1);
    t.successfulRequests += 1;
    t.serverOnline = true;
    t.averageLatencyMs = Math.round((t.averageLatencyMs * (t.successfulRequests - 1) + latencyMs) / t.successfulRequests);
    t.lastSuccessAt = new Date().toISOString();
    writeTelemetryToDisk(t);

    recordEngineCircuitOutcome(profile.id, true, false);
    recordAiProviderSuccess({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: cleanModel,
      httpStatus: res.httpStatus,
    });
    recordCustomAiProviderTelemetry(profile.id, {
      kind: 'TEST',
      ok: true,
      httpStatus: res.httpStatus,
      latencyMs,
    });

    const profiles = loadProfilesFromDisk();
    const idx = profiles.findIndex((p) => p.id === profileId);
    if (idx !== -1) {
      profiles[idx] = {
        ...profiles[idx],
        status: 'GENERATION_SUCCESS',
        connectionStatus: nextConnStatus,
        generationStatus: 'GENERATION_SUCCESS',
        lastTestedAt: new Date().toISOString(),
        lastSuccessAt: new Date().toISOString(),
        lastErrorMessage: null,
        latencyMs,
        httpStatus: res.httpStatus,
        updatedAt: new Date().toISOString(),
      };
      writeProfilesToDisk(profiles);
      syncProfileToCustomProviders(profiles[idx]);
    }

    return {
      ok: true,
      httpStatus: res.httpStatus,
      latencyMs,
      connectionStatus: nextConnStatus,
      generationStatus: 'GENERATION_SUCCESS',
      model: cleanModel,
      reply: res.text.slice(0, 100),
      message: `Ollama Local AI live generation test passed on model "${cleanModel}" (${latencyMs}ms).`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const isProvErr = err instanceof AiProviderError;
    const rawStatus = isProvErr ? err.statusCode : 0;
    const msg = isProvErr ? err.message : formatOllamaNetworkError(err);
    const isNetworkUnreachable =
      rawStatus === 0 ||
      /ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|ETIMEDOUT|fetch failed|unreachable/i.test(msg);
    const httpStatus = rawStatus > 0 ? rawStatus : 0;

    // Preserve connectionStatus when the server responded with a model-level error (e.g. HTTP 404/500 on /api/chat)
    const nextConnStatus: OllamaConnectionStatus = isNetworkUnreachable
      ? 'CONNECTION_ERROR'
      : prevConnStatus === 'UNVERIFIED'
        ? 'CONNECTED'
        : prevConnStatus;

    t.activeRequests = Math.max(0, t.activeRequests - 1);
    t.failedRequests += 1;
    if (isNetworkUnreachable) t.serverOnline = false;
    t.lastFailureAt = new Date().toISOString();
    t.lastErrorMessage = sanitizeAiSecretText(msg).slice(0, 260);
    writeTelemetryToDisk(t);

    recordEngineCircuitOutcome(profile.id, false, true);
    recordAiProviderError({
      providerId: profile.id,
      providerName: profile.name,
      providerType: 'ollama',
      modelId: cleanModel,
      endpointUrl: `${getOllamaRootUrl(profile.baseUrl)}/api/chat`,
      httpStatus,
      legacyCategory: isProvErr ? err.aiCategory : undefined,
      rawMessage: msg,
      affectedModule: 'Ollama Local AI',
    });
    recordCustomAiProviderTelemetry(profile.id, {
      kind: 'TEST',
      ok: false,
      httpStatus,
      latencyMs,
      errorMessage: msg,
    });

    const profiles = loadProfilesFromDisk();
    const idx = profiles.findIndex((p) => p.id === profileId);
    if (idx !== -1) {
      profiles[idx] = {
        ...profiles[idx],
        status: isNetworkUnreachable ? 'CONNECTION_ERROR' : 'GENERATION_ERROR',
        connectionStatus: nextConnStatus,
        generationStatus: 'GENERATION_ERROR',
        lastTestedAt: new Date().toISOString(),
        lastFailureAt: new Date().toISOString(),
        lastErrorMessage: sanitizeAiSecretText(msg).slice(0, 260),
        latencyMs,
        httpStatus,
        updatedAt: new Date().toISOString(),
      };
      writeProfilesToDisk(profiles);
      syncProfileToCustomProviders(profiles[idx]);
    }

    return {
      ok: false,
      httpStatus,
      latencyMs,
      connectionStatus: nextConnStatus,
      generationStatus: 'GENERATION_ERROR',
      model: cleanModel,
      reply: '',
      message: `Ollama Local AI generation test failed on "${cleanModel}"${httpStatus > 0 ? ` (HTTP ${httpStatus})` : ' (Network Error)'}: ${sanitizeAiSecretText(msg)}`,
      errorMessage: msg,
    };
  }
}

/**
 * Searches the official Ollama curated model library catalog.
 */
export function searchOllamaModelLibrary(params: {
  q?: string;
  tag?: string;
  maxRamGb?: number;
}): OllamaCatalogItem[] {
  const q = String(params.q || '').trim().toLowerCase();
  const tag = String(params.tag || '').trim().toLowerCase();
  const maxRam = typeof params.maxRamGb === 'number' && params.maxRamGb > 0 ? params.maxRamGb : null;

  return OLLAMA_MODEL_LIBRARY.filter((item) => {
    if (q) {
      const matchName = item.name.toLowerCase().includes(q);
      const matchDesc = item.description.toLowerCase().includes(q);
      const matchTags = item.tags.some((t) => t.toLowerCase().includes(q));
      if (!matchName && !matchDesc && !matchTags) return false;
    }
    if (tag && !item.tags.includes(tag)) {
      return false;
    }
    if (maxRam && item.minRamGb > maxRam) {
      return false;
    }
    return true;
  });
}

/**
 * Initiates pulling/downloading a model on the connected Ollama server.
 */
export async function pullOllamaModel(
  profileId: string,
  modelName: string
): Promise<{ ok: boolean; jobId: string; message: string }> {
  const profile = getOllamaProfileById(profileId);
  if (!profile) {
    return { ok: false, jobId: '', message: `Profile "${profileId}" not found.` };
  }

  const cleanName = modelName.trim();
  if (!cleanName) {
    return { ok: false, jobId: '', message: 'Model name is required to pull.' };
  }

  const rootUrl = getOllamaRootUrl(profile.baseUrl);
  const pullUrl = `${rootUrl}/api/pull`;
  const jobId = `pull-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const controller = new AbortController();
  activeDownloadControllers.set(jobId, controller);

  const job: OllamaDownloadJob = {
    jobId,
    profileId,
    modelName: cleanName,
    status: 'DOWNLOADING',
    progressPercent: 0,
    completedBytes: 0,
    totalBytes: 0,
    digest: null,
    stageMessage: 'Initiating download from Ollama registry...',
    errorMessage: null,
    startedAt: new Date().toISOString(),
    completedAt: null,
  };
  activeDownloadJobs.set(jobId, job);

  // Background streaming download reader
  (async () => {
    try {
      const headers = buildOllamaHeaders(profile);
      const response = await fetch(pullUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: cleanName, stream: true }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        job.status = 'DOWNLOAD_FAILED';
        job.errorMessage = sanitizeAiSecretText(body || `HTTP ${response.status}`).slice(0, 240);
        job.stageMessage = 'Download failed.';
        job.completedAt = new Date().toISOString();
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        job.status = 'INSTALLED';
        job.progressPercent = 100;
        job.stageMessage = 'Model installed successfully.';
        job.completedAt = new Date().toISOString();
        void discoverOllamaModels(profileId);
        return;
      }

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const data = JSON.parse(line) as {
              status?: string;
              digest?: string;
              total?: number;
              completed?: number;
              error?: string;
            };
            if (data.error) {
              job.status = 'DOWNLOAD_FAILED';
              job.errorMessage = sanitizeAiSecretText(data.error);
              job.stageMessage = data.error;
              job.completedAt = new Date().toISOString();
              return;
            }
            if (data.status) job.stageMessage = data.status;
            if (data.digest) job.digest = data.digest;
            if (typeof data.total === 'number' && data.total > 0) {
              job.totalBytes = data.total;
              job.completedBytes = data.completed || 0;
              job.progressPercent = Math.min(100, Math.round((job.completedBytes / job.totalBytes) * 100));
            }
            if (data.status === 'success') {
              job.status = 'INSTALLED';
              job.progressPercent = 100;
              job.stageMessage = 'Model installed successfully.';
              job.completedAt = new Date().toISOString();
              // Refresh installed models in registry
              void discoverOllamaModels(profileId);
            }
          } catch {
            // non-json progress fragment
          }
        }
      }

      if (job.status === 'DOWNLOADING') {
        job.status = 'INSTALLED';
        job.progressPercent = 100;
        job.stageMessage = 'Model installed successfully.';
        job.completedAt = new Date().toISOString();
        void discoverOllamaModels(profileId);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        job.status = 'CANCELLED';
        job.stageMessage = 'Download cancelled by administrator.';
        job.completedAt = new Date().toISOString();
      } else {
        job.status = 'DOWNLOAD_FAILED';
        job.errorMessage = err instanceof Error ? err.message : String(err);
        job.stageMessage = 'Download failed.';
        job.completedAt = new Date().toISOString();
      }
    } finally {
      activeDownloadControllers.delete(jobId);
    }
  })();

  return {
    ok: true,
    jobId,
    message: `Pulling model "${cleanName}" in background. Track progress via Job ID "${jobId}".`,
  };
}

export function getOllamaDownloadStatus(jobId: string): OllamaDownloadJob | null {
  return activeDownloadJobs.get(jobId) || null;
}

export function listOllamaDownloadJobs(): OllamaDownloadJob[] {
  return Array.from(activeDownloadJobs.values()).sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
  );
}

export function cancelOllamaDownload(jobId: string): { ok: boolean; message: string } {
  const controller = activeDownloadControllers.get(jobId);
  const job = activeDownloadJobs.get(jobId);
  if (!controller || !job) {
    return { ok: false, message: 'Active download job not found.' };
  }
  controller.abort();
  job.status = 'CANCELLED';
  job.stageMessage = 'Download cancelled by administrator.';
  job.completedAt = new Date().toISOString();
  activeDownloadControllers.delete(jobId);
  return { ok: true, message: `Download for "${job.modelName}" cancelled.` };
}

/**
 * Deletes an installed model from the Ollama server.
 */
export async function deleteOllamaModel(
  profileId: string,
  modelName: string
): Promise<{ ok: boolean; message: string }> {
  const profile = getOllamaProfileById(profileId);
  if (!profile) {
    return { ok: false, message: `Profile "${profileId}" not found.` };
  }

  const cleanName = modelName.trim();
  const rootUrl = getOllamaRootUrl(profile.baseUrl);
  const deleteUrl = `${rootUrl}/api/delete`;
  const headers = buildOllamaHeaders(profile);

  try {
    const response = await fetch(deleteUrl, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ name: cleanName }),
    });

    if (!response.ok && response.status !== 404) {
      const body = await response.text().catch(() => '');
      return {
        ok: false,
        message: `Failed to delete model "${cleanName}": ${sanitizeAiSecretText(body || `HTTP ${response.status}`)}`,
      };
    }

    // Refresh model list after deletion
    void discoverOllamaModels(profileId);
    return { ok: true, message: `Model "${cleanName}" deleted successfully.` };
  } catch (err) {
    return {
      ok: false,
      message: `Error deleting model: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Returns overall telemetry and health metrics for Ollama.
 */
export function getOllamaTelemetrySnapshot(): OllamaTelemetry & {
  profiles: Array<{
    id: string;
    name: string;
    baseUrl: string;
    connectionType: OllamaConnectionType;
    status: string;
    connectionStatus: OllamaConnectionStatus;
    generationStatus: OllamaGenerationStatus;
    serverVersion: string | null;
    modelCount: number;
    assignedModel: string;
    latencyMs: number | null;
  }>;
} {
  const telemetry = loadTelemetryFromDisk();
  const profiles = loadProfilesFromDisk();

  return {
    ...telemetry,
    profiles: profiles.map((p) => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      connectionType: p.connectionType,
      status: p.status,
      connectionStatus: p.connectionStatus || 'UNVERIFIED',
      generationStatus: p.generationStatus || 'NOT_TESTED',
      serverVersion: p.serverVersion || null,
      modelCount: p.availableModels.length,
      assignedModel: p.assignedModel,
      latencyMs: p.latencyMs,
    })),
  };
}

/**
 * Determines whether the backend is executing in Local PC mode or Cloud Deployment mode.
 * Never assumes container 127.0.0.1 is the user's Windows PC when running in Cloud mode.
 */
export function detectOllamaEnvironment(
  requestHost?: string,
  modeOverride?: 'auto' | 'local_pc' | 'cloud'
): OllamaExecutionEnvironment {
  const prio = getProviderPriorityConfig();
  const effectiveMode = modeOverride || prio.ollamaExecutionMode || 'auto';
  if (effectiveMode === 'local_pc') return 'LOCAL_PC';
  if (effectiveMode === 'cloud') return 'CLOUD_DEPLOYMENT';

  const envMode = String(process.env.AH_DEPLOYMENT_MODE || '').trim().toLowerCase();
  if (envMode === 'local' || envMode === 'local_pc') return 'LOCAL_PC';
  if (envMode === 'cloud' || envMode === 'cloud_deployment') return 'CLOUD_DEPLOYMENT';

  if (
    process.env.K_SERVICE ||
    process.env.CLOUD_RUN_JOB ||
    process.env.VERCEL ||
    process.env.FLY_APP_NAME ||
    process.env.RAILWAY_ENVIRONMENT ||
    process.env.RENDER
  ) {
    return 'CLOUD_DEPLOYMENT';
  }

  const hostStr = String(requestHost || '').split(':')[0].replace(/^\[|\]$/g, '').toLowerCase();
  if (hostStr) {
    if (hostStr === '127.0.0.1' || hostStr === 'localhost' || hostStr === '::1' || hostStr === '0.0.0.0') {
      return 'LOCAL_PC';
    }
    if (
      /\.(run\.app|a\.run\.app|vercel\.app|onrender\.com|fly\.dev|railway\.app|googleusercontent\.com)$/i.test(
        hostStr
      )
    ) {
      return 'CLOUD_DEPLOYMENT';
    }
    return 'CLOUD_DEPLOYMENT';
  }

  const appUrl = String(process.env.APP_URL || '').trim();
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    try {
      const h = new URL(appUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (h !== '127.0.0.1' && h !== 'localhost' && h !== '::1') {
        return 'CLOUD_DEPLOYMENT';
      }
    } catch {
      // ignore invalid APP_URL
    }
  }

  return 'LOCAL_PC';
}

export function isOllamaModelNameMatch(installedModels: string[], requestedModel: string): boolean {
  const cleanReq = stripModelsPrefix(requestedModel || '').trim().toLowerCase();
  if (!cleanReq) return false;
  const reqHasTag = cleanReq.includes(':');
  for (const raw of installedModels) {
    const cleanInst = stripModelsPrefix(raw || '').trim().toLowerCase();
    if (!cleanInst) continue;
    if (cleanInst === cleanReq) return true;
    if (!reqHasTag && cleanInst === `${cleanReq}:latest`) return true;
  }
  return false;
}

/**
 * Fast live check verifying Ollama /api/tags reachability and whether the selected model is actually installed.
 * NEVER triggers model downloads or auto-pull.
 */
export async function isOllamaModelInstalledQuick(params: {
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  timeoutMs?: number;
}): Promise<{
  reachable: boolean;
  installed: boolean;
  installedModels: string[];
  httpStatus: number;
  errorCategory?: 'NETWORK_ERROR' | 'PROVIDER_UNAVAILABLE' | 'MODEL_UNAVAILABLE' | 'INVALID_RESPONSE';
  errorMessage?: string;
}> {
  const rootUrl = getOllamaRootUrl(params.baseUrl || 'http://127.0.0.1:11434');
  const tagsUrl = `${rootUrl}/api/tags`;
  const cleanKey = String(params.apiKey || '').trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(cleanKey && cleanKey.toLowerCase() !== 'ollama' ? { Authorization: `Bearer ${cleanKey}` } : {}),
  };

  try {
    const { response } = await fetchWithBoundedRetry(
      tagsUrl,
      { method: 'GET', headers },
      { timeoutMs: params.timeoutMs ?? 3_500, maxRetries: 0 }
    );
    const rawBody = await response.text().catch(() => '');
    if (!response.ok) {
      return {
        reachable: false,
        installed: false,
        installedModels: [],
        httpStatus: response.status,
        errorCategory: 'PROVIDER_UNAVAILABLE',
        errorMessage: `HTTP ${response.status} from ${tagsUrl}${rawBody ? `: ${sanitizeAiSecretText(rawBody).slice(0, 140)}` : ''}`,
      };
    }
    const parsed = parseOllamaTagsPayload(rawBody);
    if (!parsed.ok) {
      return {
        reachable: false,
        installed: false,
        installedModels: [],
        httpStatus: response.status,
        errorCategory: 'INVALID_RESPONSE',
        errorMessage: parsed.error,
      };
    }
    const installedModels = parsed.models.map((m) => m.id);
    const installed = isOllamaModelNameMatch(installedModels, params.modelId);
    return {
      reachable: true,
      installed,
      installedModels,
      httpStatus: response.status,
      ...(installed
        ? {}
        : {
            errorCategory: 'MODEL_UNAVAILABLE' as const,
            errorMessage: `Model "${params.modelId}" is not installed on Ollama at ${rootUrl} (installed: ${installedModels.join(', ') || 'none'}).`,
          }),
    };
  } catch (err) {
    return {
      reachable: false,
      installed: false,
      installedModels: [],
      httpStatus: 0,
      errorCategory: 'NETWORK_ERROR',
      errorMessage: formatOllamaNetworkError(err),
    };
  }
}

function findBestCloudFallbackSummary(): {
  available: boolean;
  providerName: string | null;
  modelId: string | null;
} {
  const healthMap = new Map(getProviderHealthList().map((h) => [h.providerId, h]));
  const activeCustom = getActiveCustomAiProvider();
  const fallbackCustom = getFallbackCustomAiProvider();
  const enabledClouds = listEnabledCustomAiProviders().filter(
    (p) => p.providerType !== 'ollama' && !/11434|ollama/i.test(p.baseUrl || '') && Boolean(p.apiKey?.trim())
  );

  const isHealthyCloud = (id: string) => {
    const h = healthMap.get(id);
    return !h || (h.quotaState !== 'DAILY_QUOTA_EXHAUSTED' && h.quotaState !== 'AUTH_FAILED');
  };

  if (
    activeCustom &&
    activeCustom.providerType !== 'ollama' &&
    activeCustom.enabled !== false &&
    Boolean(activeCustom.apiKey?.trim()) &&
    isHealthyCloud(activeCustom.id)
  ) {
    return {
      available: true,
      providerName: activeCustom.name,
      modelId: stripModelsPrefix(activeCustom.modelId),
    };
  }

  if (
    fallbackCustom &&
    fallbackCustom.providerType !== 'ollama' &&
    fallbackCustom.enabled !== false &&
    Boolean(fallbackCustom.apiKey?.trim()) &&
    isHealthyCloud(fallbackCustom.id)
  ) {
    return {
      available: true,
      providerName: fallbackCustom.name,
      modelId: stripModelsPrefix(fallbackCustom.modelId),
    };
  }

  const healthyEnabled = enabledClouds.find((c) => isHealthyCloud(c.id)) || enabledClouds[0];
  if (healthyEnabled && isHealthyCloud(healthyEnabled.id)) {
    return {
      available: true,
      providerName: healthyEnabled.name,
      modelId: stripModelsPrefix(healthyEnabled.modelId),
    };
  }

  const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (geminiKey && !/^your[_-]/i.test(geminiKey) && isBuiltinGeminiEnabled() && isHealthyCloud('builtin-gemini')) {
    const cfg = getAdminSettings();
    return {
      available: true,
      providerName: 'Built-in Gemini',
      modelId: stripModelsPrefix(cfg.aiModel || 'gemini-2.5-flash'),
    };
  }

  return { available: false, providerName: null, modelId: null };
}

/**
 * Full real-time Ollama Local & Cloud Provider detection snapshot.
 * Strictly verifies /api/tags, installed model availability, optional /api/chat generation,
 * and Local PC vs Cloud Deployment mode without ever auto-downloading models.
 */
export async function detectOllamaStatusSnapshot(opts?: {
  profileId?: string;
  verifyGeneration?: boolean;
  requestHost?: string;
  modeOverride?: 'auto' | 'local_pc' | 'cloud';
}): Promise<OllamaDetectionSnapshot> {
  const checkedAt = new Date().toISOString();
  const environment = detectOllamaEnvironment(opts?.requestHost, opts?.modeOverride);
  const profiles = loadProfilesFromDisk();
  const cloudFallback = findBestCloudFallbackSummary();
  const lastExec = getLastActualAiExecution();
  const companionUrl = String(process.env.OLLAMA_COMPANION_URL || '').trim();

  // Select target profile: explicit -> remote if in cloud mode -> default local
  let targetProfile: OllamaProfile | null = null;
  if (opts?.profileId) {
    targetProfile = profiles.find((p) => p.id === opts.profileId) || null;
  } else if (environment === 'CLOUD_DEPLOYMENT') {
    targetProfile =
      profiles.find((p) => p.connectionType === 'remote' && p.active) ||
      profiles.find((p) => p.connectionType === 'remote') ||
      profiles.find((p) => p.isDefault) ||
      profiles[0] ||
      null;
  } else {
    targetProfile =
      profiles.find((p) => p.active && p.connectionType === 'local') ||
      profiles.find((p) => p.isDefault) ||
      profiles[0] ||
      null;
  }

  // Ad-hoc companion profile from OLLAMA_COMPANION_URL env var if in Cloud mode and no remote profile exists
  if (
    environment === 'CLOUD_DEPLOYMENT' &&
    (!targetProfile || targetProfile.connectionType === 'local') &&
    companionUrl
  ) {
    targetProfile = {
      id: 'ollama-env-companion',
      name: 'Remote Ollama Companion Tunnel',
      connectionType: 'remote',
      baseUrl: companionUrl,
      apiFormat: isNativeOllamaBaseUrl(companionUrl, 'ollama') ? 'native' : 'openai',
      authType: process.env.OLLAMA_COMPANION_TOKEN ? 'bearer' : 'none',
      apiKey: process.env.OLLAMA_COMPANION_TOKEN || '',
      timeoutMs: 15_000,
      assignedModel: targetProfile?.assignedModel || '',
      availableModels: [],
      status: 'UNVERIFIED',
      lastTestedAt: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastErrorMessage: null,
      latencyMs: null,
      httpStatus: null,
      active: false,
      createdAt: checkedAt,
      updatedAt: checkedAt,
    };
  }

  const endpointUrl = targetProfile?.baseUrl || 'http://127.0.0.1:11434';
  const isRemote = targetProfile?.connectionType === 'remote';
  const isCloudLocalBlindness =
    environment === 'CLOUD_DEPLOYMENT' &&
    (!targetProfile || targetProfile.connectionType === 'local');

  // When running in Cloud Deployment mode and only local 127.0.0.1 is configured without a remote tunnel,
  // never falsely pretend the container's 127.0.0.1 is the user's Windows PC!
  if (isCloudLocalBlindness) {
    const status: OllamaDetectionStatus = cloudFallback.available
      ? 'CLOUD PROVIDER ACTIVE'
      : 'LOCAL OLLAMA UNAVAILABLE';
    return {
      environment,
      status,
      reachable: false,
      endpointUrl,
      serverVersion: null,
      installedModels: [],
      selectedModel: targetProfile?.assignedModel || null,
      selectedModelInstalled: false,
      generationVerified: false,
      latencyMs: null,
      httpStatus: null,
      cloudFallbackAvailable: cloudFallback.available,
      activeCloudProviderName: cloudFallback.providerName,
      activeProviderUsed: lastExec?.providerName || cloudFallback.providerName || null,
      activeModelUsed: lastExec?.modelId || cloudFallback.modelId || null,
      autoPullBlocked: true,
      detailMessage: cloudFallback.available
        ? `Running in Cloud Deployment mode — backend cannot directly reach a local Windows 127.0.0.1 Ollama server without a remote companion HTTPS tunnel. Using active cloud AI (${cloudFallback.providerName}${cloudFallback.modelId ? ` · ${cloudFallback.modelId}` : ''}).`
        : 'Running in Cloud Deployment mode — backend cannot reach local Windows 127.0.0.1 Ollama directly. Configure a remote Ollama companion HTTPS tunnel or enable a cloud AI provider.',
      checkedAt,
    };
  }

  if (!targetProfile) {
    const status: OllamaDetectionStatus = cloudFallback.available
      ? 'CLOUD PROVIDER ACTIVE'
      : 'ALL PROVIDERS UNAVAILABLE';
    return {
      environment,
      status,
      reachable: false,
      endpointUrl,
      serverVersion: null,
      installedModels: [],
      selectedModel: null,
      selectedModelInstalled: false,
      generationVerified: false,
      latencyMs: null,
      httpStatus: null,
      cloudFallbackAvailable: cloudFallback.available,
      activeCloudProviderName: cloudFallback.providerName,
      activeProviderUsed: lastExec?.providerName || cloudFallback.providerName || null,
      activeModelUsed: lastExec?.modelId || cloudFallback.modelId || null,
      autoPullBlocked: true,
      detailMessage: 'No Ollama connection profile configured.',
      checkedAt,
    };
  }

  // Probe live /api/tags (strictly without auto-pulling any models)
  const startedAt = Date.now();
  let rootUrl = endpointUrl;
  try {
    rootUrl = getOllamaRootUrl(endpointUrl);
  } catch (urlErr) {
    const msg = urlErr instanceof Error ? urlErr.message : String(urlErr);
    return {
      environment,
      status: isRemote
        ? 'REMOTE OLLAMA UNAVAILABLE'
        : cloudFallback.available
        ? 'CLOUD PROVIDER ACTIVE'
        : 'ALL PROVIDERS UNAVAILABLE',
      reachable: false,
      endpointUrl,
      serverVersion: null,
      installedModels: [],
      selectedModel: targetProfile.assignedModel || null,
      selectedModelInstalled: false,
      generationVerified: false,
      latencyMs: Date.now() - startedAt,
      httpStatus: 400,
      cloudFallbackAvailable: cloudFallback.available,
      activeCloudProviderName: cloudFallback.providerName,
      activeProviderUsed: lastExec?.providerName || cloudFallback.providerName || null,
      activeModelUsed: lastExec?.modelId || cloudFallback.modelId || null,
      autoPullBlocked: true,
      detailMessage: msg,
      checkedAt,
    };
  }

  const headers = buildOllamaHeaders(targetProfile);
  const tagsUrl = `${rootUrl}/api/tags`;
  let reachable = false;
  let httpStatus = 0;
  let installedModels: string[] = [];
  let serverVersion: string | null = null;
  let probeError = '';
  let isConnRefused = false;

  try {
    const { response } = await fetchWithBoundedRetry(
      tagsUrl,
      { method: 'GET', headers },
      { timeoutMs: 4_500, maxRetries: 0 }
    );
    httpStatus = response.status;
    const rawBody = await response.text().catch(() => '');
    if (response.ok) {
      const parsed = parseOllamaTagsPayload(rawBody);
      if (parsed.ok) {
        reachable = true;
        installedModels = parsed.models.map((m) => m.id);
      } else {
        probeError = parsed.error;
      }
    } else {
      probeError = `HTTP ${response.status} from ${tagsUrl}${rawBody ? `: ${sanitizeAiSecretText(rawBody).slice(0, 140)}` : ''}`;
    }
  } catch (err) {
    httpStatus = 0;
    probeError = formatOllamaNetworkError(err);
    isConnRefused = /ECONNREFUSED|ENOENT|connection refused/i.test(probeError);
  }

  if (reachable) {
    try {
      const { response: vRes } = await fetchWithBoundedRetry(
        `${rootUrl}/api/version`,
        { method: 'GET', headers },
        { timeoutMs: 2_500, maxRetries: 0 }
      );
      if (vRes.ok) {
        const vJson = (await vRes.json().catch(() => ({}))) as { version?: string };
        if (vJson.version) serverVersion = String(vJson.version).trim();
      }
    } catch {
      // optional
    }
  }

  const latencyMs = Date.now() - startedAt;

  if (!reachable) {
    let status: OllamaDetectionStatus;
    if (isRemote) {
      status = 'REMOTE OLLAMA UNAVAILABLE';
    } else if (isConnRefused) {
      status = 'LOCAL OLLAMA NOT INSTALLED';
    } else if (!cloudFallback.available) {
      status = 'ALL PROVIDERS UNAVAILABLE';
    } else {
      status = 'LOCAL OLLAMA UNAVAILABLE';
    }

    return {
      environment,
      status,
      reachable: false,
      endpointUrl: rootUrl,
      serverVersion: null,
      installedModels: [],
      selectedModel: targetProfile.assignedModel || null,
      selectedModelInstalled: false,
      generationVerified: false,
      latencyMs,
      httpStatus,
      cloudFallbackAvailable: cloudFallback.available,
      activeCloudProviderName: cloudFallback.providerName,
      activeProviderUsed: lastExec?.providerName || cloudFallback.providerName || null,
      activeModelUsed: lastExec?.modelId || cloudFallback.modelId || null,
      autoPullBlocked: true,
      detailMessage: isRemote
        ? `Remote Ollama companion (${rootUrl}) unavailable: ${probeError}${cloudFallback.available ? ` Falling back to ${cloudFallback.providerName}.` : ''}`
        : isConnRefused
        ? `Local Ollama not detected at ${rootUrl} (${probeError}).${cloudFallback.available ? ` Cloud provider "${cloudFallback.providerName}" is active and ready.` : ' Start Ollama locally or configure a cloud AI provider.'}`
        : `Local Ollama unavailable at ${rootUrl} (${probeError}).`,
      checkedAt,
    };
  }

  const selectedModel = stripModelsPrefix(targetProfile.assignedModel || '') || null;
  const selectedModelInstalled = selectedModel
    ? isOllamaModelNameMatch(installedModels, selectedModel)
    : installedModels.length > 0;

  if (selectedModel && !selectedModelInstalled) {
    return {
      environment,
      status: 'MODEL NOT INSTALLED',
      reachable: true,
      endpointUrl: rootUrl,
      serverVersion,
      installedModels,
      selectedModel,
      selectedModelInstalled: false,
      generationVerified: false,
      latencyMs,
      httpStatus,
      cloudFallbackAvailable: cloudFallback.available,
      activeCloudProviderName: cloudFallback.providerName,
      activeProviderUsed: lastExec?.providerName || cloudFallback.providerName || null,
      activeModelUsed: lastExec?.modelId || cloudFallback.modelId || null,
      autoPullBlocked: true,
      detailMessage: `Ollama is reachable at ${rootUrl}, but selected model "${selectedModel}" is NOT installed locally (installed: ${installedModels.join(', ') || 'none'}). Automatic downloads are disabled; fallback to cloud AI applies cleanly.`,
      checkedAt,
    };
  }

  let generationVerified =
    targetProfile.generationStatus === 'GENERATION_SUCCESS' && selectedModelInstalled;

  if (opts?.verifyGeneration) {
    const modelToTest = selectedModel || installedModels[0];
    if (modelToTest) {
      try {
        const res = await generateProviderText(
          {
            id: targetProfile.id,
            name: targetProfile.name,
            providerType: 'ollama',
            protocol: 'openai',
            baseUrl: rootUrl,
            modelId: modelToTest,
            apiKey: getEffectiveRemoteCredential(targetProfile),
          },
          {
            systemInstruction: 'Return only the requested confirmation.',
            prompt: AI_TEST_PROBE_PROMPT,
            thinkingLevel: 'LOW',
            maxOutputTokens: 32,
            disableThinking: true,
            timeoutMs: 12_000,
          }
        );
        generationVerified = Boolean(res.text && res.text.trim().length > 0);
      } catch (genErr) {
        const msg = genErr instanceof Error ? genErr.message : String(genErr);
        generationVerified = false;
        return {
          environment,
          status: isRemote ? 'REMOTE OLLAMA UNAVAILABLE' : 'LOCAL OLLAMA UNAVAILABLE',
          reachable: true,
          endpointUrl: rootUrl,
          serverVersion,
          installedModels,
          selectedModel: modelToTest,
          selectedModelInstalled,
          generationVerified: false,
          latencyMs: Date.now() - startedAt,
          httpStatus: genErr instanceof AiProviderError ? genErr.statusCode : 502,
          cloudFallbackAvailable: cloudFallback.available,
          activeCloudProviderName: cloudFallback.providerName,
          activeProviderUsed: lastExec?.providerName || cloudFallback.providerName || null,
          activeModelUsed: lastExec?.modelId || cloudFallback.modelId || null,
          autoPullBlocked: true,
          detailMessage: `Ollama /api/tags reachable, but live generation failed on "${modelToTest}": ${sanitizeAiSecretText(msg)}`,
          checkedAt,
        };
      }
    }
  }

  const status: OllamaDetectionStatus = isRemote
    ? 'REMOTE OLLAMA CONNECTED'
    : 'LOCAL OLLAMA CONNECTED';

  return {
    environment,
    status,
    reachable: true,
    endpointUrl: rootUrl,
    serverVersion,
    installedModels,
    selectedModel: selectedModel || installedModels[0] || null,
    selectedModelInstalled,
    generationVerified,
    latencyMs: Date.now() - startedAt,
    httpStatus,
    cloudFallbackAvailable: cloudFallback.available,
    activeCloudProviderName: cloudFallback.providerName,
    activeProviderUsed: lastExec?.providerName || targetProfile.name,
    activeModelUsed: lastExec?.modelId || selectedModel || installedModels[0] || null,
    autoPullBlocked: true,
    detailMessage: `${isRemote ? 'Remote' : 'Local'} Ollama connected at ${rootUrl} with ${installedModels.length} installed model(s).${generationVerified ? ' Live generation verified.' : ''}`,
    checkedAt,
  };
}

