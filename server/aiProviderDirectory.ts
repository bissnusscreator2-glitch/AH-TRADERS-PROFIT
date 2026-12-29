import fs from 'node:fs';
import path from 'node:path';
import type {
  AiUsageEntry,
  AiUsageSummary,
  FreeProviderDirectoryEntry,
  ModelCapability,
} from '../src/types/aiProviderDirectory.ts';
import type { AiModuleId } from '../src/types/aiSelections.ts';
import type { AiProviderType } from '../src/types/trading.ts';
import { listCustomAiProviderSummaries } from './store.ts';
import { DEFAULT_PRIMARY_GEMINI_MODEL } from './aiProviders.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const USAGE_PATH = path.join(DATA_DIR, 'ai_usage_monitor.json');

/**
 * Verified Free & Extensible AI Provider Directory.
 * Free-tier statuses are classified honestly — paid-only services are NEVER labeled free.
 * No retired providers are registered as active integrations.
 */
export const FREE_AI_PROVIDER_DIRECTORY: readonly FreeProviderDirectoryEntry[] = [
  {
    providerType: 'gemini',
    name: 'Google Gemini',
    officialWebsite: 'https://ai.google.dev',
    apiDocsUrl: 'https://ai.google.dev/gemini-api/docs',
    apiKeySetupUrl: 'https://aistudio.google.com/apikey',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'Rate-limited free tier quotas vary by model (e.g., RPM/RPD caps; paid tier removes strict daily cap).',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'VISION', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Built-in or custom key. Supports native structured JSON schema output.',
  },
  {
    providerType: 'groq',
    name: 'Groq',
    officialWebsite: 'https://groq.com',
    apiDocsUrl: 'https://console.groq.com/docs/overview',
    apiKeySetupUrl: 'https://console.groq.com/keys',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'Free tier offers fast inference with per-minute and per-day token/request limits.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'OpenAI-compatible endpoint with dynamic /models discovery.',
  },
  {
    providerType: 'openrouter',
    name: 'OpenRouter',
    officialWebsite: 'https://openrouter.ai',
    apiDocsUrl: 'https://openrouter.ai/docs/overview',
    apiKeySetupUrl: 'https://openrouter.ai/keys',
    protocol: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'Free models (:free and openrouter/free router) carry upstream availability and daily rate limits.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'VISION', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Dynamic catalog from GET /api/v1/models. Supports automatic free router openrouter/free.',
  },
  {
    providerType: 'cloudflare',
    name: 'Cloudflare Workers AI',
    officialWebsite: 'https://developers.cloudflare.com/workers-ai',
    apiDocsUrl: 'https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility',
    apiKeySetupUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1',
    freeTierClassification: 'PERMANENT_FREE_TIER',
    freeUsageRestrictions: 'Free daily neuron allocation; requires replacing {ACCOUNT_ID} in Base URL.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Set Base URL to your Cloudflare account ID OpenAI-compatible endpoint.',
  },
  {
    providerType: 'sambanova',
    name: 'SambaNova',
    officialWebsite: 'https://cloud.sambanova.ai',
    apiDocsUrl: 'https://docs.sambanova.ai',
    apiKeySetupUrl: 'https://cloud.sambanova.ai/apis',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.sambanova.ai/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'Free developer tier with rate limits; verify current model availability via /models.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'OpenAI-compatible fast inference API.',
  },
  {
    providerType: 'cohere',
    name: 'Cohere',
    officialWebsite: 'https://cohere.com',
    apiDocsUrl: 'https://docs.cohere.com/docs/compatibility-api',
    apiKeySetupUrl: 'https://dashboard.cohere.com/api-keys',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cohere.ai/compatibility/v1',
    freeTierClassification: 'TRIAL_CREDITS',
    freeUsageRestrictions: 'Trial API keys are rate-limited for evaluation; production usage requires a paid plan.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Uses Cohere OpenAI-compatible endpoint.',
  },
  {
    providerType: 'nvidia',
    name: 'NVIDIA NIM',
    officialWebsite: 'https://build.nvidia.com',
    apiDocsUrl: 'https://docs.api.nvidia.com/nim',
    apiKeySetupUrl: 'https://build.nvidia.com/explore/discover',
    protocol: 'openai',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    freeTierClassification: 'PROTOTYPE_ACCESS',
    freeUsageRestrictions: 'Prototype/developer credits with per-minute rate limits; commercial deployment requires license/credits.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'VISION', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'OpenAI-compatible NVIDIA NIM catalog.',
  },
  {
    providerType: 'huggingface',
    name: 'Hugging Face Inference Providers',
    officialWebsite: 'https://huggingface.co/docs/inference-providers',
    apiDocsUrl: 'https://huggingface.co/docs/inference-providers/index',
    apiKeySetupUrl: 'https://huggingface.co/settings/tokens',
    protocol: 'openai',
    defaultBaseUrl: 'https://router.huggingface.co/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'Monthly free inference credits on free accounts; varies by routed backend provider.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Uses Hugging Face unified OpenAI-compatible router endpoint.',
  },
  {
    providerType: 'openai',
    name: 'OpenAI',
    officialWebsite: 'https://platform.openai.com',
    apiDocsUrl: 'https://platform.openai.com/docs/api-reference',
    apiKeySetupUrl: 'https://platform.openai.com/api-keys',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    freeTierClassification: 'PAID_ONLY',
    freeUsageRestrictions: 'Pay-as-you-go API billing required.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'VISION', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Paid API provider.',
  },
  {
    providerType: 'ollama',
    name: 'Ollama Local AI',
    officialWebsite: 'https://ollama.com',
    apiDocsUrl: 'https://github.com/ollama/ollama/blob/main/docs/api.md',
    apiKeySetupUrl: 'https://ollama.com',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    freeTierClassification: 'PERMANENT_FREE_TIER',
    freeUsageRestrictions: '100% free open-source local/self-hosted inference; zero API key or token charges for local usage.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'VISION', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-19',
    isRetired: false,
    notes: 'Default native Ollama Local AI (http://127.0.0.1:11434, no API key required): chat via POST /api/chat and automatic installed-model discovery via GET /api/tags. Supports remote HTTPS tunnel/bridge and Ollama Cloud (https://ollama.com/v1).',
  },
  {
    providerType: 'anthropic',
    name: 'Anthropic Claude',
    officialWebsite: 'https://www.anthropic.com',
    apiDocsUrl: 'https://docs.anthropic.com',
    apiKeySetupUrl: 'https://console.anthropic.com/settings/keys',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    freeTierClassification: 'PAID_ONLY',
    freeUsageRestrictions: 'Pay-as-you-go API billing required.',
    supportsDynamicModelDiscovery: false,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'VISION', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Paid API provider.',
  },
  {
    providerType: 'deepseek',
    name: 'DeepSeek',
    officialWebsite: 'https://platform.deepseek.com',
    apiDocsUrl: 'https://api-docs.deepseek.com',
    apiKeySetupUrl: 'https://platform.deepseek.com/api_keys',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    freeTierClassification: 'PAID_ONLY',
    freeUsageRestrictions: 'Pay-as-you-go API billing required (occasional promo credits may apply).',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'LONG_CONTEXT', 'STREAMING'],
    pricingVerifiedAt: '2026-12-01',
    isRetired: false,
    notes: 'Low-cost paid API provider.',
  },
  {
    providerType: 'kiosapi',
    name: 'KiosAPI',
    officialWebsite: 'https://kiosapi.com',
    apiDocsUrl: 'https://kiosapi.com',
    apiKeySetupUrl: 'https://kiosapi.com',
    protocol: 'openai',
    defaultBaseUrl: 'https://kiosapi.com/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'OpenAI-compatible multi-model API. Requires Bearer API key; available models are fetched dynamically via GET /v1/models.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-19',
    isRetired: false,
    notes: 'Chat endpoint: /chat/completions. Models endpoint: /models. Dynamic discovery preserves previous list on failure.',
  },
  {
    providerType: 'gurouter',
    name: 'GuRouter',
    officialWebsite: 'https://gurouter.com',
    apiDocsUrl: 'https://gurouter.com',
    apiKeySetupUrl: 'https://gurouter.com',
    protocol: 'openai',
    defaultBaseUrl: 'https://gurouter.com/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'OpenAI-compatible multi-model router. Requires Bearer API key; available models are fetched dynamically via GET /v1/models.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-19',
    isRetired: false,
    notes: 'Chat endpoint: /chat/completions. Models endpoint: /models. Dynamic discovery preserves previous list on failure.',
  },
  {
    providerType: 'xkiro',
    name: 'xKiro',
    officialWebsite: 'https://xkiro.com',
    apiDocsUrl: 'https://docs.xkiro.com/',
    apiKeySetupUrl: 'https://xkiro.com/dashboard/api/usage',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.xkiro.com/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'OpenAI-compatible multi-model API with daily free-token allocation, plan windows, and wallet balance. Models are fetched dynamically via GET /v1/models preserving full vendor-prefixed IDs (e.g. google/model-name).',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-20',
    isRetired: false,
    notes: 'Chat endpoint: /v1/chat/completions. Models endpoint: /v1/models. Usage endpoints: /v1/usage and /v1/usage/history (free/unmetered).',
  },
  {
    providerType: 'zhipu',
    name: 'Z AI / Zhipu AI',
    officialWebsite: 'https://z.ai',
    apiDocsUrl: 'https://docs.z.ai',
    apiKeySetupUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.z.ai/api/paas/v4',
    freeTierClassification: 'PERMANENT_FREE_TIER',
    freeUsageRestrictions: 'Permanent free GLM tier available with rate limits. International Base URL: https://api.z.ai/api/paas/v4; China Mainland Base URL: https://open.bigmodel.cn/api/paas/v4 (keys are region-specific and not interchangeable).',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-20',
    isRetired: false,
    notes: 'OpenAI-compatible /api/paas/v4 endpoint. Do not append /v1. Click Refresh Models with your key to load live GLM models.',
  },
  {
    providerType: 'kilocode',
    name: 'Kilo Code',
    officialWebsite: 'https://kilo.ai',
    apiDocsUrl: 'https://kilo.ai/docs',
    apiKeySetupUrl: 'https://app.kilo.ai/profile',
    protocol: 'openai',
    defaultBaseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    freeTierClassification: 'LIMITED_FREE_ALLOCATION',
    freeUsageRestrictions: 'OpenAI-compatible multi-model gateway offering free open-weight routing models alongside paid models. Requires Bearer API key for generation.',
    supportsDynamicModelDiscovery: true,
    supportedCapabilities: ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED', 'TOOL_CALLING', 'STREAMING'],
    pricingVerifiedAt: '2026-12-20',
    isRetired: false,
    notes: 'Primary gateway: https://ai-gateway.kilo.ai/api/v1 (alternative: https://api.kilo.ai/api/gateway). Live /models catalog is public.',
  },
] as const;

export function getFreeProviderDirectoryWithLiveStatus(): FreeProviderDirectoryEntry[] {
  const saved = listCustomAiProviderSummaries();
  const hasBuiltinGeminiKey = Boolean(String(process.env.GEMINI_API_KEY || '').trim());

  return FREE_AI_PROVIDER_DIRECTORY.map((entry) => {
    const match = saved.find((s) => s.providerType === entry.providerType);
    if (entry.providerType === 'gemini' && !match) {
      return {
        ...entry,
        configured: hasBuiltinGeminiKey,
        savedProviderId: hasBuiltinGeminiKey ? 'builtin-gemini' : null,
        connectionStatus: hasBuiltinGeminiKey ? 'UNVERIFIED' : 'NOT_CONFIGURED',
        maskedKey: hasBuiltinGeminiKey ? 'ENV_SECRET (Configured)' : '',
        discoveredModelCount: hasBuiltinGeminiKey ? 1 : 0,
        lastErrorMessage: null,
      };
    }
    if (!match) {
      return {
        ...entry,
        configured: false,
        savedProviderId: null,
        connectionStatus: 'NOT_CONFIGURED',
        maskedKey: '',
        discoveredModelCount: 0,
        lastErrorMessage: null,
      };
    }
    return {
      ...entry,
      configured: true,
      savedProviderId: match.id,
      connectionStatus: match.status || 'UNVERIFIED',
      maskedKey: match.keyMasked || 'Configured',
      discoveredModelCount: Array.isArray(match.availableModels) ? match.availableModels.length : 1,
      lastErrorMessage: match.lastErrorMessage || null,
    };
  });
}

export function getFreeTierClassificationForProvider(providerType: AiProviderType): string {
  const entry = FREE_AI_PROVIDER_DIRECTORY.find((p) => p.providerType === providerType);
  return entry?.freeTierClassification || 'UNVERIFIED';
}

export function inferModelCapabilities(
  providerType: AiProviderType,
  modelId: string,
  contextLength?: number | null
): ModelCapability[] {
  const caps = new Set<ModelCapability>(['GENERAL_REASONING', 'STREAMING']);
  const lower = String(modelId || '').toLowerCase();
  const dirEntry = FREE_AI_PROVIDER_DIRECTORY.find((p) => p.providerType === providerType);
  if (dirEntry) {
    for (const c of dirEntry.supportedCapabilities) {
      if (c === 'JSON_STRUCTURED' || c === 'GENERAL_REASONING' || c === 'STREAMING') {
        caps.add(c);
      }
    }
  }
  if (/code|coder|codestral|starcoder|devstral|qwen.*code|gpt-4|claude|gemini|deepseek/i.test(lower)) {
    caps.add('CODING');
  }
  if (/vision|vl|multimodal|gemini|gpt-4o|claude|pixtral|llava|nemotron.*vl/i.test(lower)) {
    caps.add('VISION');
  }
  if (/(context|128k|200k|1m|gemini|claude|gpt-4o|qwen|llama-3\.[13]|nemotron)/i.test(lower) || (contextLength && contextLength >= 64000)) {
    caps.add('LONG_CONTEXT');
  }
  if (/gpt-4|claude|gemini|llama-3\.3|qwen|mistral|command|groq/i.test(lower)) {
    caps.add('TOOL_CALLING');
  }
  if (lower.includes('openrouter/free') || lower === DEFAULT_PRIMARY_GEMINI_MODEL) {
    caps.add('JSON_STRUCTURED');
  }
  return Array.from(caps);
}

export function getRequiredCapabilitiesForModule(moduleId: AiModuleId): ModelCapability[] {
  switch (moduleId) {
    case 'ict_trading_engine':
    case 'chart_ai_analysis':
    case 'market_analysis_ai':
    case 'trading_decision_ai':
    case 'universal_market_analysis':
      return ['GENERAL_REASONING', 'JSON_STRUCTURED'];
    case 'error_monitor_auto_repair':
      return ['GENERAL_REASONING', 'CODING', 'JSON_STRUCTURED'];
    case 'ai_chatbox':
      return ['GENERAL_REASONING', 'STREAMING'];
    case 'market_research_ai':
      return ['GENERAL_REASONING', 'LONG_CONTEXT'];
    case 'ai_support_assistant':
    case 'ai_chat':
    case 'vip_chat':
    case 'ai_diagnostics':
    case 'ah_assistence':
    case 'login_signin_ai':
    default:
      return ['GENERAL_REASONING'];
  }
}

export function validateModelCompatibility(
  moduleId: AiModuleId,
  capabilities: ModelCapability[]
): { compatible: boolean; missing: ModelCapability[] } {
  const required = getRequiredCapabilitiesForModule(moduleId);
  const set = new Set(capabilities);
  const missing = required.filter((r) => !set.has(r));
  return { compatible: missing.length === 0, missing };
}

// ----------------- Persistent AI Usage Monitor -----------------
let usageStore: Record<string, AiUsageEntry> | null = null;

function loadUsageStore(): Record<string, AiUsageEntry> {
  if (usageStore) return usageStore;
  try {
    if (fs.existsSync(USAGE_PATH)) {
      usageStore = JSON.parse(fs.readFileSync(USAGE_PATH, 'utf8')) as Record<string, AiUsageEntry>;
      return usageStore;
    }
  } catch {
    // ignore corrupt cache
  }
  usageStore = {};
  return usageStore;
}

function persistUsageStore(): void {
  if (!usageStore) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${USAGE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(usageStore, null, 2), 'utf8');
    fs.renameSync(tmp, USAGE_PATH);
  } catch {
    // non-fatal
  }
}

export function recordAiUsageMetric(params: {
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  ok: boolean;
  httpStatus?: number | null;
  latencyMs?: number;
  estimatedTokens?: number;
  isRateLimit?: boolean;
  isEmptyResponse?: boolean;
  isJsonRecovery?: boolean;
  errorMessage?: string | null;
}): void {
  const store = loadUsageStore();
  const key = `${params.providerId}::${params.modelId}`;
  const existing = store[key] || {
    key,
    providerId: params.providerId,
    providerName: params.providerName,
    providerType: params.providerType,
    modelId: params.modelId,
    totalRequests: 0,
    successCount: 0,
    failureCount: 0,
    rateLimitCount: 0,
    emptyResponseCount: 0,
    jsonRecoveryCount: 0,
    totalLatencyMs: 0,
    avgLatencyMs: 0,
    estimatedTokens: 0,
    lastStatus: null,
    lastUsedAt: new Date().toISOString(),
    lastErrorMessage: null,
  };

  existing.totalRequests += 1;
  if (params.ok) existing.successCount += 1;
  else existing.failureCount += 1;
  if (params.isRateLimit || params.httpStatus === 429) existing.rateLimitCount += 1;
  if (params.isEmptyResponse) existing.emptyResponseCount += 1;
  if (params.isJsonRecovery) existing.jsonRecoveryCount += 1;
  const lat = typeof params.latencyMs === 'number' && params.latencyMs > 0 ? Math.round(params.latencyMs) : 0;
  existing.totalLatencyMs += lat;
  existing.avgLatencyMs = existing.totalRequests > 0 ? Math.round(existing.totalLatencyMs / existing.totalRequests) : 0;
  if (typeof params.estimatedTokens === 'number' && params.estimatedTokens > 0) {
    existing.estimatedTokens += Math.round(params.estimatedTokens);
  }
  existing.lastStatus = params.httpStatus ?? existing.lastStatus;
  existing.lastUsedAt = new Date().toISOString();
  if (!params.ok && params.errorMessage) {
    existing.lastErrorMessage = String(params.errorMessage).slice(0, 220);
  }
  store[key] = existing;
  persistUsageStore();
}

export function getAiUsageSummary(): AiUsageSummary {
  const store = loadUsageStore();
  const entries = Object.values(store).sort((a, b) => b.totalRequests - a.totalRequests);
  return {
    totalRequests: entries.reduce((s, e) => s + e.totalRequests, 0),
    totalSuccess: entries.reduce((s, e) => s + e.successCount, 0),
    totalFailures: entries.reduce((s, e) => s + e.failureCount, 0),
    totalRateLimits: entries.reduce((s, e) => s + e.rateLimitCount, 0),
    totalEmptyResponses: entries.reduce((s, e) => s + e.emptyResponseCount, 0),
    totalJsonRecoveries: entries.reduce((s, e) => s + e.jsonRecoveryCount, 0),
    estimatedTokens: entries.reduce((s, e) => s + e.estimatedTokens, 0),
    entries,
    updatedAt: new Date().toISOString(),
  };
}
