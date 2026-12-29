import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  AiDiagnosticEvent,
  AiErrorCategory,
  AiProviderType,
  DiscoveredAiModel,
} from '../src/types/trading.ts';

export interface ProviderPresetMeta {
  providerType: AiProviderType;
  label: string;
  protocol: 'gemini' | 'openai' | 'anthropic';
  defaultBaseUrl: string;
  placeholderModel: string;
}

export const DEFAULT_PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
export const AI_TEST_PROBE_PROMPT = 'Reply with exactly: AH AI CONNECTION SUCCESSFUL';

export const PROVIDER_PRESETS: Record<AiProviderType, ProviderPresetMeta> = {
  gemini: {
    providerType: 'gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    placeholderModel: DEFAULT_PRIMARY_GEMINI_MODEL,
  },
  openai: {
    providerType: 'openai',
    label: 'OpenAI',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    placeholderModel: 'gpt-4o-mini',
  },
  anthropic: {
    providerType: 'anthropic',
    label: 'Anthropic Claude',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    placeholderModel: 'claude-sonnet-4-20250514',
  },
  deepseek: {
    providerType: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    placeholderModel: 'deepseek-chat',
  },
  groq: {
    providerType: 'groq',
    label: 'Groq',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    placeholderModel: 'llama-3.3-70b-versatile',
  },
  openrouter: {
    providerType: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    placeholderModel: 'openrouter/free',
  },
  cloudflare: {
    providerType: 'cloudflare',
    label: 'Cloudflare Workers AI',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1',
    placeholderModel: '@cf/meta/llama-3.1-8b-instruct',
  },
  sambanova: {
    providerType: 'sambanova',
    label: 'SambaNova',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.sambanova.ai/v1',
    placeholderModel: 'Meta-Llama-3.3-70B-Instruct',
  },
  cohere: {
    providerType: 'cohere',
    label: 'Cohere',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.cohere.ai/compatibility/v1',
    placeholderModel: 'command-a-03-2025',
  },
  nvidia: {
    providerType: 'nvidia',
    label: 'NVIDIA NIM',
    protocol: 'openai',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    placeholderModel: 'meta/llama-3.3-70b-instruct',
  },
  huggingface: {
    providerType: 'huggingface',
    label: 'Hugging Face Inference Providers',
    protocol: 'openai',
    defaultBaseUrl: 'https://router.huggingface.co/v1',
    placeholderModel: 'meta-llama/Llama-3.3-70B-Instruct',
  },
  custom_openai: {
    providerType: 'custom_openai',
    label: 'Custom OpenAI-Compatible API',
    protocol: 'openai',
    defaultBaseUrl: '',
    placeholderModel: 'model-id',
  },
  custom_gemini: {
    providerType: 'custom_gemini',
    label: 'Custom Gemini-Compatible API',
    protocol: 'gemini',
    defaultBaseUrl: '',
    placeholderModel: 'gemini-4-hydrogen',
  },
  ollama: {
    providerType: 'ollama',
    label: 'Ollama Local AI',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    placeholderModel: '',
  },
  kiosapi: {
    providerType: 'kiosapi',
    label: 'KiosAPI',
    protocol: 'openai',
    defaultBaseUrl: 'https://kiosapi.com/v1',
    placeholderModel: 'auto',
  },
  gurouter: {
    providerType: 'gurouter',
    label: 'GuRouter',
    protocol: 'openai',
    defaultBaseUrl: 'https://gurouter.com/v1',
    placeholderModel: 'auto',
  },
  xkiro: {
    providerType: 'xkiro',
    label: 'xKiro',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.xkiro.com/v1',
    placeholderModel: 'google/model-name',
  },
  zhipu: {
    providerType: 'zhipu',
    label: 'Z AI / Zhipu AI',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.z.ai/api/paas/v4',
    placeholderModel: 'Click Refresh Models to discover live GLM models',
  },
  kilocode: {
    providerType: 'kilocode',
    label: 'Kilo Code',
    protocol: 'openai',
    defaultBaseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    placeholderModel: 'Click Refresh Models to discover live models',
  },
};

export interface ProviderRequestConfig {
  id: string;
  name: string;
  protocol: 'openai' | 'anthropic' | 'gemini';
  providerType?: AiProviderType;
  baseUrl: string;
  modelId: string;
  apiKey: string;
}

export interface ProviderGenerationParams {
  systemInstruction: string;
  prompt: string;
  thinkingLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  expectJson?: boolean;
  responseSchema?: Record<string, unknown>;
  imageBase64?: string;
  imageMimeType?: string;
  maxOutputTokens?: number;
  timeoutMs?: number;
  connectionTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  onRetry?: (info: { attempt: number; maxRetries: number; waitMs: number; reason: string; httpStatus?: number | null }) => void;
  onProgress?: (info: { chunksReceived: number; charsReceived: number; reasoningChars: number; stage: 'CONNECTING' | 'STREAMING' | 'NON_STREAM_FALLBACK' | 'READING' }) => void;
  disableThinking?: boolean;
  tools?: Array<Record<string, unknown>>;
  toolChoice?: 'auto' | 'none' | 'required' | Record<string, unknown>;
  signal?: AbortSignal;
}

export interface ProviderGenerationResult {
  text: string;
  httpStatus: number;
  latencyMs: number;
  effectiveProtocol: 'gemini' | 'openai' | 'anthropic';
  providerType: AiProviderType;
  modelId: string;
  resolvedModel?: string;
  upstreamProvider?: string;
  finishReason?: string;
  usage?: Record<string, unknown> | null;
  endpointHost: string;
  attempts: number;
  retryCount: number;
  streamed?: boolean;
}

export interface ProviderDiscoveryResult {
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  providerType: AiProviderType;
  effectiveProtocol: 'gemini' | 'openai' | 'anthropic';
  models: DiscoveredAiModel[];
  errorCategory?: AiErrorCategory;
  errorMessage?: string;
}

export class AiProviderError extends Error {
  statusCode: number;
  aiCategory: AiErrorCategory;
  upstreamStatus?: number;
  providerName?: string;
  modelId?: string;
  selectedModel?: string;
  upstreamProvider?: string;
  finishReason?: string;
  retryAfterMs?: number;
  responseDiagnostic?: string;
  guidance?: string;
  attempts?: number;
  retryCount?: number;
  errorSource?: 'APP_TIMEOUT' | 'UPSTREAM_HTTP' | 'NETWORK' | 'STREAM';
  receivedChunks?: number;

  constructor(params: {
    message: string;
    statusCode: number;
    aiCategory: AiErrorCategory;
    upstreamStatus?: number;
    providerName?: string;
    modelId?: string;
    selectedModel?: string;
    upstreamProvider?: string;
    finishReason?: string;
    retryAfterMs?: number;
    responseDiagnostic?: string;
    guidance?: string;
    attempts?: number;
    retryCount?: number;
    errorSource?: 'APP_TIMEOUT' | 'UPSTREAM_HTTP' | 'NETWORK' | 'STREAM';
    receivedChunks?: number;
  }) {
    super(sanitizeAiSecretText(params.message));
    this.name = 'AiProviderError';
    this.statusCode = params.statusCode;
    this.aiCategory = params.aiCategory;
    this.upstreamStatus = params.upstreamStatus;
    this.providerName = params.providerName;
    this.modelId = params.modelId;
    this.selectedModel = params.selectedModel;
    this.upstreamProvider = params.upstreamProvider;
    this.finishReason = params.finishReason;
    this.retryAfterMs = params.retryAfterMs;
    this.responseDiagnostic = params.responseDiagnostic;
    this.guidance = params.guidance;
    this.attempts = params.attempts;
    this.retryCount = params.retryCount;
    this.errorSource = params.errorSource;
    this.receivedChunks = params.receivedChunks;
  }
}

export function sanitizeAiSecretText(raw: string): string {
  return String(raw || '')
    .replace(/AIza[0-9A-Za-z_-]{8,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/sk-(?:ant-)?[0-9A-Za-z_-]{8,}/g, '[REDACTED_API_KEY]')
    .replace(/gsk_[0-9A-Za-z_-]{8,}/g, '[REDACTED_GROQ_KEY]')
    .replace(/AQ\.[0-9A-Za-z._-]{8,}/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[0-9A-Za-z._-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/x-goog-api-key\s*[:=]\s*\S+/gi, 'x-goog-api-key=[REDACTED]')
    .replace(/x-api-key\s*[:=]\s*\S+/gi, 'x-api-key=[REDACTED]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripModelsPrefix(modelId: string): string {
  return String(modelId || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/^models\//i, '')
    .replace(/:generateContent$/i, '')
    .trim();
}

export function isDeprecatedGeminiModel(modelId: string): boolean {
  const clean = stripModelsPrefix(modelId).toLowerCase();
  return /^gemini-(1\.0|1\.5|2\.0)\b/.test(clean) || clean === 'gemini-pro' || clean === 'gemini-pro-vision';
}

export function isNonTextGenerationModel(modelId: string): boolean {
  const clean = stripModelsPrefix(modelId).toLowerCase();
  if (!clean) return false;
  return /(-image(?:-preview)?\b|imagen-|veo-|lyria-|-tts\b|\baqa\b|embedding|native-audio|live-\d|whisper)/i.test(clean);
}

export function normalizeProviderType(input: {
  providerType?: string;
  protocol?: string;
  baseUrl?: string;
  modelId?: string;
  apiKey?: string;
}): { providerType: AiProviderType; protocol: 'gemini' | 'openai' | 'anthropic' } {
  const rawType = String(input.providerType || '').trim().toLowerCase() as AiProviderType;
  const rawUrl = String(input.baseUrl || '').trim().toLowerCase();
  const rawModel = stripModelsPrefix(input.modelId || '').toLowerCase();
  const rawKey = String(input.apiKey || '').trim();

  if (rawUrl.includes('generativelanguage.googleapis.com')) {
    return { providerType: rawType === 'custom_gemini' ? 'custom_gemini' : 'gemini', protocol: 'gemini' };
  }
  if (rawUrl.includes('api.anthropic.com')) {
    return { providerType: 'anthropic', protocol: 'anthropic' };
  }
  if (rawUrl.includes('api.deepseek.com')) {
    return { providerType: 'deepseek', protocol: 'openai' };
  }
  if (rawUrl.includes('api.groq.com')) {
    return { providerType: 'groq', protocol: 'openai' };
  }
  if (rawUrl.includes('openrouter.ai')) {
    return { providerType: 'openrouter', protocol: 'openai' };
  }
  if (rawUrl.includes('api.cloudflare.com')) {
    return { providerType: 'cloudflare', protocol: 'openai' };
  }
  if (rawUrl.includes('api.sambanova.ai')) {
    return { providerType: 'sambanova', protocol: 'openai' };
  }
  if (rawUrl.includes('api.cohere.ai') || rawUrl.includes('api.cohere.com')) {
    return { providerType: 'cohere', protocol: 'openai' };
  }
  if (rawUrl.includes('integrate.api.nvidia.com')) {
    return { providerType: 'nvidia', protocol: 'openai' };
  }
  if (rawUrl.includes('router.huggingface.co') || rawUrl.includes('api-inference.huggingface.co')) {
    return { providerType: 'huggingface', protocol: 'openai' };
  }
  if (rawUrl.includes('api.openai.com')) {
    return { providerType: 'openai', protocol: 'openai' };
  }
  if (rawType === 'ollama' || rawUrl.includes(':11434') || rawUrl.includes('ollama.com')) {
    return { providerType: 'ollama', protocol: 'openai' };
  }
  if (rawType === 'kiosapi' || rawUrl.includes('kiosapi.com')) {
    return { providerType: 'kiosapi', protocol: 'openai' };
  }
  if (rawType === 'gurouter' || rawUrl.includes('gurouter.com')) {
    return { providerType: 'gurouter', protocol: 'openai' };
  }
  if (rawType === 'xkiro' || rawUrl.includes('api.xkiro.com') || rawUrl.includes('xkiro.com')) {
    return { providerType: 'xkiro', protocol: 'openai' };
  }
  if (rawType === 'zhipu' || rawUrl.includes('api.z.ai') || rawUrl.includes('open.bigmodel.cn')) {
    return { providerType: 'zhipu', protocol: 'openai' };
  }
  if (rawType === 'kilocode' || rawUrl.includes('ai-gateway.kilo.ai') || rawUrl.includes('api.kilo.ai')) {
    return { providerType: 'kilocode', protocol: 'openai' };
  }

  if (rawType && rawType in PROVIDER_PRESETS) {
    // Guard against obvious mismatch: user picked openai without custom base URL for a Gemini/Claude model
    if (!rawUrl && rawType === 'openai') {
      if (/^gemini/i.test(rawModel) || /^(AIza|AQ\.Ab8)/i.test(rawKey)) {
        return { providerType: 'gemini', protocol: 'gemini' };
      }
      if (/^claude/i.test(rawModel) || /^sk-ant-/i.test(rawKey)) {
        return { providerType: 'anthropic', protocol: 'anthropic' };
      }
    }
    return { providerType: rawType, protocol: PROVIDER_PRESETS[rawType].protocol };
  }

  // Legacy 'protocol'-only records
  if (input.protocol === 'gemini') {
    return { providerType: rawUrl ? 'custom_gemini' : 'gemini', protocol: 'gemini' };
  }
  if (input.protocol === 'anthropic') {
    return { providerType: 'anthropic', protocol: 'anthropic' };
  }

  // Smart fallback for legacy 'openai' records that actually target Gemini or Anthropic
  if (/^gemini-/i.test(rawModel) && !rawUrl.includes('openrouter') && !rawUrl.includes('gateway')) {
    return { providerType: rawUrl ? 'custom_gemini' : 'gemini', protocol: 'gemini' };
  }
  if (/^(AIza|AQ\.Ab8)/i.test(rawKey) && (!rawUrl || rawUrl.includes('googleapis.com'))) {
    return { providerType: 'gemini', protocol: 'gemini' };
  }
  if ((/^claude-/i.test(rawModel) || /^sk-ant-/i.test(rawKey)) && !rawUrl.includes('openrouter')) {
    return { providerType: 'anthropic', protocol: 'anthropic' };
  }

  return { providerType: rawUrl ? 'custom_openai' : 'openai', protocol: 'openai' };
}

function isBlockedPrivateHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.startsWith('fc') ||
    h.startsWith('fd') ||
    h.startsWith('fe80:')
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validateProviderBaseUrl(rawBaseUrl: string, providerType: AiProviderType): string {
  const trimmed = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
  const fallback = PROVIDER_PRESETS[providerType]?.defaultBaseUrl || '';
  const effective = trimmed || fallback;
  if (!effective) {
    throw new AiProviderError({
      message: `Base URL is required for ${PROVIDER_PRESETS[providerType]?.label || providerType}.`,
      statusCode: 400,
      aiCategory: 'PROVIDER_UNAVAILABLE',
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(effective);
  } catch {
    throw new AiProviderError({
      message: `Invalid provider Base URL: "${sanitizeAiSecretText(effective).slice(0, 80)}". Include https://.`,
      statusCode: 400,
      aiCategory: 'PROVIDER_UNAVAILABLE',
    });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AiProviderError({
      message: 'Provider Base URL must use https:// (or http:// on public hosts).',
      statusCode: 400,
      aiCategory: 'PROVIDER_UNAVAILABLE',
    });
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isLocalOllama =
    providerType === 'ollama' &&
    (cleanHost === '127.0.0.1' || cleanHost === 'localhost' || cleanHost === '::1');
  if (!isLocalOllama && isBlockedPrivateHostname(parsed.hostname)) {
    throw new AiProviderError({
      message: 'Private, loopback, or metadata IP addresses are blocked for security.',
      statusCode: 400,
      aiCategory: 'PERMISSION_DENIED',
    });
  }
  return effective.replace(/\/+$/, '');
}

export function buildGeminiApiBase(rawBaseUrl: string): string {
  let clean = validateProviderBaseUrl(rawBaseUrl, 'gemini');
  // Strip accidental trailing /models/... or :generateContent pasted by admins
  clean = clean
    .replace(/\/models\/[^/]+(?::[a-zA-Z]+)?$/i, '')
    .replace(/\/models$/i, '')
    .replace(/\/+$/, '');
  if (!/\/v1(?:beta|alpha)?$/i.test(clean)) {
    clean = `${clean}/v1beta`;
  }
  return clean;
}

export function isNativeOllamaBaseUrl(rawBaseUrl: string, providerType: AiProviderType): boolean {
  if (providerType !== 'ollama') return false;
  const trimmed = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return true;
  // Use OpenAI-compatible path only when /v1 is explicitly configured (e.g., Ollama Cloud https://ollama.com/v1)
  return !/\/v\d+(?:\/chat\/completions|\/models)?$/i.test(trimmed);
}

export function buildOllamaRootUrl(rawBaseUrl: string): string {
  const clean = validateProviderBaseUrl(rawBaseUrl || 'http://127.0.0.1:11434', 'ollama');
  return clean
    .replace(/\/api\/(?:chat|generate|tags|version|pull|delete)\/?$/i, '')
    .replace(/\/api\/?$/i, '')
    .replace(/\/v\d+(?:\/chat\/completions|\/models)?\/?$/i, '')
    .replace(/\/+$/, '');
}

export function buildOllamaAuthHeaders(apiKey?: string): Record<string, string> {
  const cleanKey = String(apiKey || '').trim();
  // Never send placeholder 'ollama' token as a Bearer credential
  if (!cleanKey || cleanKey.toLowerCase() === 'ollama') return {};
  return { Authorization: `Bearer ${cleanKey}` };
}

export function buildOpenAiApiBase(rawBaseUrl: string, providerType: AiProviderType): string {
  if (providerType === 'cloudflare' && /\{account_id\}/i.test(rawBaseUrl || '')) {
    throw new AiProviderError({
      message: 'Cloudflare Workers AI Base URL still contains the {ACCOUNT_ID} placeholder. Replace {ACCOUNT_ID} with your real Cloudflare Account ID.',
      statusCode: 400,
      aiCategory: 'INVALID_RESPONSE',
      providerName: 'Cloudflare Workers AI',
      guidance: 'Copy your Account ID from Cloudflare Dashboard -> Workers & Pages and replace {ACCOUNT_ID} in the Base URL.',
    });
  }
  let clean = validateProviderBaseUrl(rawBaseUrl, providerType);
  clean = clean.replace(/\/chat\/completions$/i, '').replace(/\/models$/i, '').replace(/\/+$/, '');
  if (providerType === 'groq' && !/\/openai\/v1$/i.test(clean)) {
    clean = clean.replace(/\/v1$/i, '') + '/openai/v1';
  } else if (providerType === 'zhipu') {
    if (!/\/api\/paas\/v4$/i.test(clean)) {
      clean = clean.replace(/\/v\d+$/i, '') + '/api/paas/v4';
    }
  } else if (providerType === 'kilocode') {
    if (/\/api\/gateway$/i.test(clean)) {
      // Preserve alternative Kilo gateway URL verbatim
    } else if (!/\/api\/v1$/i.test(clean)) {
      clean = clean.replace(/\/(?:api|v1)$/i, '') + '/api/v1';
    }
  } else if (!/\/v\d+(?:beta)?$/i.test(clean) && !/\/openai$/i.test(clean)) {
    // Only append /v1 for standard known roots that omitted it
    if (
      /api\.openai\.com|api\.deepseek\.com|openrouter\.ai\/api|api\.sambanova\.ai|integrate\.api\.nvidia\.com|router\.huggingface\.co|api\.cohere\.(?:ai|com)\/compatibility/i.test(
        clean
      )
    ) {
      clean = `${clean}/v1`;
    }
  }
  return clean;
}

export function buildAnthropicApiBase(rawBaseUrl: string): string {
  let clean = validateProviderBaseUrl(rawBaseUrl, 'anthropic');
  clean = clean.replace(/\/messages$/i, '').replace(/\/models$/i, '').replace(/\/+$/, '');
  if (!/\/v1$/i.test(clean)) {
    clean = `${clean}/v1`;
  }
  return clean;
}

function extractUpstreamErrorMessage(rawBody: string): string {
  const trimmed = String(rawBody || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: string; status?: string; code?: number } | string;
      message?: string;
    };
    if (typeof parsed?.error === 'string') return parsed.error.trim();
    if (parsed?.error?.message) return String(parsed.error.message).split('\n')[0].trim();
    if (parsed?.message) return String(parsed.message).split('\n')[0].trim();
  } catch {
    // plain text
  }
  return trimmed.replace(/<[^>]+>/g, ' ').split('\n')[0].trim().slice(0, 220);
}

export function classifyUpstreamHttpError(params: {
  httpStatus: number;
  rawBody: string;
  engineName: string;
  modelId: string;
  providerType: AiProviderType;
}): AiProviderError {
  const { httpStatus, rawBody, engineName, modelId, providerType } = params;
  const extracted = sanitizeAiSecretText(extractUpstreamErrorMessage(rawBody));
  const lower = extracted.toLowerCase();

  if (
    httpStatus === 401 ||
    lower.includes('api key not valid') ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('invalid_api_key') ||
    lower.includes('incorrect api key') ||
    lower.includes('invalid x-api-key') ||
    lower.includes('unauthorized')
  ) {
    if (providerType === 'ollama') {
      return new AiProviderError({
        message: `Ollama endpoint rejected request (HTTP ${httpStatus || 401}) on "${engineName}": ${extracted || 'Unauthorized response from host/proxy.'}`,
        statusCode: httpStatus || 401,
        upstreamStatus: httpStatus || 401,
        aiCategory: 'PROVIDER_UNAVAILABLE',
        providerName: engineName,
        modelId,
        guidance: 'Ollama Local AI does not require an API key. If using a remote tunnel or reverse proxy, check proxy access restrictions.',
      });
    }
    return new AiProviderError({
      message: `API authentication failed (HTTP ${httpStatus || 401}) on "${engineName}": ${extracted || 'Invalid or revoked API key.'}`,
      statusCode: 401,
      upstreamStatus: httpStatus || 401,
      aiCategory: 'INVALID_API_KEY',
      providerName: engineName,
      modelId,
      guidance: `Verify that the API key for ${PROVIDER_PRESETS[providerType].label} is valid, active, and has no extra spaces or quotes.`,
    });
  }

  if (httpStatus === 403 || lower.includes('permission denied') || lower.includes('forbidden') || lower.includes('billing')) {
    if (providerType === 'ollama') {
      return new AiProviderError({
        message: `Ollama endpoint access forbidden (HTTP ${httpStatus || 403}) on "${engineName}": ${extracted || 'Request blocked by host or proxy policy.'}`,
        statusCode: httpStatus || 403,
        upstreamStatus: httpStatus || 403,
        aiCategory: 'PROVIDER_UNAVAILABLE',
        providerName: engineName,
        modelId,
        guidance: 'Ollama Local AI does not use API keys. Verify local server permissions or remote tunnel access policy.',
      });
    }
    return new AiProviderError({
      message: `Permission denied (HTTP ${httpStatus || 403}) on "${engineName}": ${extracted || 'API key lacks permission or billing access.'}`,
      statusCode: 403,
      upstreamStatus: httpStatus || 403,
      aiCategory: 'PERMISSION_DENIED',
      providerName: engineName,
      modelId,
      guidance: 'Check API key permissions, enabled APIs, project restrictions, and billing status.',
    });
  }

  if (
    httpStatus === 404 ||
    lower.includes('not found') ||
    lower.includes('does not exist') ||
    lower.includes('unknown model') ||
    lower.includes('no longer available') ||
    lower.includes('is not supported for')
  ) {
    return new AiProviderError({
      message: `Model or endpoint unavailable (HTTP ${httpStatus || 404}) for "${modelId}" on "${engineName}": ${extracted || 'Model ID was not found.'}`,
      statusCode: 404,
      upstreamStatus: httpStatus || 404,
      aiCategory: 'MODEL_UNAVAILABLE',
      providerName: engineName,
      modelId,
      guidance: 'Click "Discover Models" to load supported live models from this provider and select an available model.',
    });
  }

  if (httpStatus === 402) {
    return new AiProviderError({
      message: `Quota or credits exhausted (HTTP 402) on "${engineName}" (${modelId}): ${extracted || 'Insufficient account balance or credits.'}`,
      statusCode: 402,
      upstreamStatus: 402,
      aiCategory: 'QUOTA_EXCEEDED',
      providerName: engineName,
      modelId,
      guidance: 'Check account credits/billing on this provider, pick a free model, or switch to a verified fallback engine.',
    });
  }

  if (httpStatus === 429) {
    const isQuota = /insufficient_quota|exceeded your current quota|billing hard limit|quota exceeded/i.test(lower);
    return new AiProviderError({
      message: `${isQuota ? 'Quota exceeded' : 'Rate limit reached'} (HTTP 429) on "${engineName}" (${modelId}): ${extracted || 'Too many requests.'}`,
      statusCode: 429,
      upstreamStatus: 429,
      aiCategory: isQuota ? 'QUOTA_EXCEEDED' : 'RATE_LIMITED',
      providerName: engineName,
      modelId,
      guidance: isQuota
        ? 'Check provider quota/billing limits or switch to an active verified fallback engine.'
        : 'Temporary rate limit — retry after a brief pause.',
    });
  }

  if (httpStatus === 504) {
    return new AiProviderError({
      message: `Gateway timeout (HTTP 504) reaching "${engineName}": ${extracted || 'Upstream request timed out.'}`,
      statusCode: 504,
      upstreamStatus: 504,
      aiCategory: 'NETWORK_ERROR',
      providerName: engineName,
      modelId,
      guidance: 'Provider response timed out. Click Retry Connection or check provider status.',
    });
  }

  if (httpStatus === 500 || httpStatus === 502 || httpStatus === 503) {
    return new AiProviderError({
      message: `Provider error (HTTP ${httpStatus}) on "${engineName}" (${modelId}): ${extracted || 'Upstream service temporarily unavailable.'}`,
      statusCode: httpStatus,
      upstreamStatus: httpStatus,
      aiCategory: 'PROVIDER_UNAVAILABLE',
      providerName: engineName,
      modelId,
      guidance: `Temporary upstream HTTP ${httpStatus} error. Retry after a few seconds or switch to a verified fallback engine.`,
    });
  }

  return new AiProviderError({
    message: `Provider error (HTTP ${httpStatus || 502}) on "${engineName}" (${modelId}): ${extracted || 'Unexpected upstream failure.'}`,
    statusCode: httpStatus >= 400 && httpStatus < 600 ? httpStatus : 502,
    upstreamStatus: httpStatus,
    aiCategory: httpStatus === 400 ? 'INVALID_RESPONSE' : 'PROVIDER_UNAVAILABLE',
    providerName: engineName,
    modelId,
  });
}

// Circuit breaker & diagnostics ring buffer
interface CircuitBreakerEntry {
  consecutiveFailures: number;
  openUntilMs: number;
  lastState: 'closed' | 'open' | 'half-open';
}

const circuitBreakers = new Map<string, CircuitBreakerEntry>();
const diagnosticEvents: AiDiagnosticEvent[] = [];
const MAX_DIAGNOSTIC_EVENTS = 60;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30_000;

export function getEngineCircuitState(engineId: string): 'closed' | 'open' | 'half-open' {
  const entry = circuitBreakers.get(engineId);
  if (!entry) return 'closed';
  if (entry.openUntilMs > Date.now()) return 'open';
  if (entry.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) return 'half-open';
  return 'closed';
}

export function recordEngineCircuitOutcome(engineId: string, ok: boolean, transientFailure: boolean): void {
  if (ok) {
    circuitBreakers.set(engineId, { consecutiveFailures: 0, openUntilMs: 0, lastState: 'closed' });
    return;
  }
  if (!transientFailure) return;
  const prev = circuitBreakers.get(engineId) || { consecutiveFailures: 0, openUntilMs: 0, lastState: 'closed' as const };
  const nextFailures = prev.consecutiveFailures + 1;
  const openUntilMs = nextFailures >= CIRCUIT_FAILURE_THRESHOLD ? Date.now() + CIRCUIT_COOLDOWN_MS : 0;
  circuitBreakers.set(engineId, {
    consecutiveFailures: nextFailures,
    openUntilMs,
    lastState: openUntilMs > 0 ? 'open' : 'closed',
  });
}

export function resetEngineCircuit(engineId?: string): void {
  if (engineId) {
    circuitBreakers.delete(engineId);
  } else {
    circuitBreakers.clear();
  }
}

type AiDiagnosticSink = (event: AiDiagnosticEvent) => void;
let aiDiagnosticSink: AiDiagnosticSink | null = null;

export function setAiDiagnosticSink(sink: AiDiagnosticSink | null): void {
  aiDiagnosticSink = sink;
}

export function appendAiDiagnostic(event: Omit<AiDiagnosticEvent, 'id' | 'timestamp'>): AiDiagnosticEvent {
  const entry: AiDiagnosticEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...event,
    message: sanitizeAiSecretText(event.message).slice(0, 320),
  };
  diagnosticEvents.unshift(entry);
  if (diagnosticEvents.length > MAX_DIAGNOSTIC_EVENTS) {
    diagnosticEvents.length = MAX_DIAGNOSTIC_EVENTS;
  }
  if (!entry.ok && aiDiagnosticSink) {
    try {
      aiDiagnosticSink(entry);
    } catch {
      // Never let diagnostic sink break AI call flow
    }
  }
  return entry;
}

export function listAiDiagnostics(limit = 40): AiDiagnosticEvent[] {
  return diagnosticEvents.slice(0, Math.max(1, Math.min(60, limit)));
}

function toJsonSchemaLowercase(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return {};
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const isNullable = src.nullable === true;

  if (typeof src.type === 'string') {
    const lower = src.type.toLowerCase();
    out.type = isNullable ? [lower, 'null'] : lower;
  } else if (Array.isArray(src.type)) {
    out.type = src.type.map((t) => String(t).toLowerCase());
  }

  if (typeof src.description === 'string') out.description = src.description;
  if (Array.isArray(src.enum)) out.enum = [...src.enum];
  if (Array.isArray(src.required)) out.required = [...src.required];
  if (src.items && typeof src.items === 'object') {
    out.items = toJsonSchemaLowercase(src.items);
  }
  if (src.properties && typeof src.properties === 'object' && !Array.isArray(src.properties)) {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src.properties as Record<string, unknown>)) {
      props[k] = toJsonSchemaLowercase(v);
    }
    out.properties = props;
  }
  return out;
}

function mapInteractionThinkingLevel(
  level: 'LOW' | 'MEDIUM' | 'HIGH',
  modelId: string
): 'low' | 'medium' | 'high' | undefined {
  const clean = stripModelsPrefix(modelId).toLowerCase();
  if (!/^gemini-(3|4|helium)/.test(clean)) return undefined;
  if (level === 'LOW') return 'low';
  if (level === 'MEDIUM') return 'medium';
  return 'high';
}

function extractInteractionText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: string;
    steps?: Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  const collected: string[] = [];
  if (Array.isArray(obj.steps)) {
    for (const step of obj.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content) {
          if (block?.type === 'text' && typeof block.text === 'string') {
            collected.push(block.text);
          }
        }
      }
    }
  }
  return collected.join('').trim();
}

function extractSdkHttpStatus(err: unknown): number {
  if (!err || typeof err !== 'object') return 502;
  const e = err as { status?: number; statusCode?: number; code?: number | string; message?: string };
  if (typeof e.status === 'number' && e.status >= 400 && e.status < 600) return e.status;
  if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600) return e.statusCode;
  if (typeof e.code === 'number' && e.code >= 400 && e.code < 600) return e.code;
  const msg = String(e.message || '');
  const m = msg.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
  if (m) return Number(m[1]);
  if (/API_KEY_INVALID|invalid api key|unauthorized/i.test(msg)) return 401;
  if (/PERMISSION_DENIED|forbidden/i.test(msg)) return 403;
  if (/NOT_FOUND|does not exist/i.test(msg)) return 404;
  if (/RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) return 429;
  if (/timeout|timed out|abort/i.test(msg)) return 504;
  return 502;
}

function isOfficialGeminiBaseUrl(baseUrl: string): boolean {
  try {
    return /(^|\.)generativelanguage\.googleapis\.com$/i.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

function extractSdkRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const obj = err as {
    headers?: Headers | Record<string, string | string[] | undefined>;
    response?: { headers?: Headers | Record<string, string | string[] | undefined> };
    message?: string;
  };
  const headerContainers = [obj.headers, obj.response?.headers];
  for (const hdr of headerContainers) {
    if (!hdr) continue;
    if (typeof (hdr as Headers).get === 'function') {
      const val = (hdr as Headers).get('retry-after');
      const parsed = parseRetryAfterDurationMs(val);
      if (parsed) return parsed;
    } else if (typeof hdr === 'object') {
      const rec = hdr as Record<string, string | string[] | undefined>;
      const val = rec['retry-after'] ?? rec['Retry-After'];
      const str = Array.isArray(val) ? val[0] : val;
      const parsed = parseRetryAfterDurationMs(str);
      if (parsed) return parsed;
    }
  }
  return parseRetryAfterDurationMs(typeof obj.message === 'string' ? obj.message : '');
}

export function isGeminiThinkingModel(modelId: string): boolean {
  const m = stripModelsPrefix(modelId).toLowerCase();
  return (
    m.includes('gemini-helium') ||
    /^gemini-4(?:-|$)/.test(m) ||
    m.includes('gemini-3.5') ||
    m.includes('gemini-3') ||
    m.includes('gemini-2.5')
  );
}

export function buildSafeGeminiThinkingConfig(
  modelId: string,
  thinkingLevel: 'LOW' | 'MEDIUM' | 'HIGH',
  disableThinking?: boolean
): Record<string, unknown> | undefined {
  const m = stripModelsPrefix(modelId).toLowerCase();
  // gemini-helium / flash-lite models support 'minimal' (never send thinkingBudget)
  if (m.includes('gemini-helium') || m.includes('flash-lite')) {
    if (disableThinking) return { thinkingLevel: 'minimal' };
    if (thinkingLevel === 'HIGH') return { thinkingLevel: 'high' };
    if (thinkingLevel === 'MEDIUM') return { thinkingLevel: 'medium' };
    return { thinkingLevel: 'low' };
  }
  // gemini-4-* (hydrogen, neon, argon, carbon) do NOT support 'minimal' or thinkingBudget
  if (/^gemini-4(?:-|$)/.test(m)) {
    if (disableThinking || thinkingLevel === 'LOW') return { thinkingLevel: 'low' };
    if (thinkingLevel === 'HIGH') return { thinkingLevel: 'high' };
    return { thinkingLevel: 'medium' };
  }
  return undefined;
}

export function resolveGeminiMaxOutputTokens(
  modelId: string,
  requestedMaxTokens?: number
): number | undefined {
  if (typeof requestedMaxTokens !== 'number' || !Number.isFinite(requestedMaxTokens) || requestedMaxTokens <= 0) {
    return undefined;
  }
  // Thinking tokens count against maxOutputTokens on Gemini thinking models.
  // Never starve small probe requests (e.g. 40/48/64 tokens) of visible response text.
  if (isGeminiThinkingModel(modelId) && requestedMaxTokens < 512) {
    return 512;
  }
  return Math.round(requestedMaxTokens);
}

export interface GeminiInspectedResponse {
  ok: true;
  kind: 'text' | 'function_call';
  text: string;
  finishReason?: string;
  finishMessage?: string;
  usage: Record<string, unknown> | null;
  functionCalls?: Array<Record<string, unknown>>;
  diagnosticSummary: string;
}

export function inspectGeminiResponsePayload(
  payload: unknown,
  cleanModelId: string,
  providerName: string,
  meta: { httpStatus: number; attempts: number; retryCount: number; streamed?: boolean }
): GeminiInspectedResponse {
  if (!payload || typeof payload !== 'object') {
    throw new AiProviderError({
      message: `Gemini model "${cleanModelId}" returned an unexpected non-object response payload.`,
      statusCode: 502,
      upstreamStatus: meta.httpStatus,
      aiCategory: 'INVALID_RESPONSE',
      providerName,
      modelId: cleanModelId,
      responseDiagnostic: `payloadType=${typeof payload}`,
      guidance: 'Upstream response structure invalid tha. Retry karein ya provider endpoint verify karein.',
      attempts: meta.attempts,
      retryCount: meta.retryCount,
    });
  }

  const data = payload as {
    text?: string;
    functionCalls?: Array<Record<string, unknown>>;
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          thought?: boolean;
          functionCall?: Record<string, unknown>;
        }>;
      };
      finishReason?: string;
      finishMessage?: string;
      safetyRatings?: Array<Record<string, unknown>>;
    }>;
    promptFeedback?: {
      blockReason?: string;
      blockReasonMessage?: string;
      safetyRatings?: Array<Record<string, unknown>>;
    };
    usageMetadata?: Record<string, unknown>;
  };

  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const firstCandidate = candidates[0];
  const parts = Array.isArray(firstCandidate?.content?.parts) ? firstCandidate.content!.parts! : [];
  const finishReason = firstCandidate?.finishReason ? String(firstCandidate.finishReason) : undefined;
  const finishMessage =
    typeof firstCandidate?.finishMessage === 'string' && firstCandidate.finishMessage.trim()
      ? firstCandidate.finishMessage.trim()
      : undefined;
  const blockReason = data.promptFeedback?.blockReason ? String(data.promptFeedback.blockReason) : undefined;
  const usage = data.usageMetadata && typeof data.usageMetadata === 'object' ? data.usageMetadata : null;

  const thoughtsTokens =
    typeof usage?.thoughtsTokenCount === 'number' ? usage.thoughtsTokenCount : undefined;
  const outputTokens =
    typeof usage?.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : undefined;
  const promptTokens =
    typeof usage?.promptTokenCount === 'number' ? usage.promptTokenCount : undefined;
  const totalTokens =
    typeof usage?.totalTokenCount === 'number' ? usage.totalTokenCount : undefined;

  const visibleTextFromParts = parts
    .filter((p) => typeof p?.text === 'string' && !p.thought)
    .map((p) => p.text!)
    .join('')
    .trim();
  const sdkText = typeof data.text === 'string' ? data.text.trim() : '';
  const visibleText = visibleTextFromParts || sdkText;

  const partFunctionCalls = parts
    .filter((p) => p && typeof p.functionCall === 'object' && p.functionCall !== null)
    .map((p) => p.functionCall!);
  const topLevelFunctionCalls = Array.isArray(data.functionCalls)
    ? data.functionCalls.filter((fc) => fc && typeof fc === 'object')
    : [];
  const functionCalls = partFunctionCalls.length > 0 ? partFunctionCalls : topLevelFunctionCalls;

  const thoughtOnlyText = parts
    .filter((p) => typeof p?.text === 'string' && Boolean(p.thought))
    .map((p) => p.text!)
    .join('')
    .trim();

  const diagnosticParts = [
    `candidates=${candidates.length}`,
    `parts=${parts.length}`,
    `finishReason=${finishReason || 'none'}`,
    finishMessage ? `finishMessage=${sanitizeAiSecretText(finishMessage).slice(0, 180)}` : null,
    blockReason ? `blockReason=${blockReason}` : null,
    `visibleTextLen=${visibleText.length}`,
    thoughtOnlyText.length > 0 ? `thoughtTextLen=${thoughtOnlyText.length}` : null,
    functionCalls.length > 0 ? `functionCalls=${functionCalls.length}` : null,
    promptTokens !== undefined ? `promptTokens=${promptTokens}` : null,
    outputTokens !== undefined ? `candidatesTokens=${outputTokens}` : null,
    thoughtsTokens !== undefined ? `thoughtsTokens=${thoughtsTokens}` : null,
    totalTokens !== undefined ? `totalTokens=${totalTokens}` : null,
  ].filter(Boolean);
  const diagnosticSummary = diagnosticParts.join(', ');

  if (
    finishReason === 'MALFORMED_FUNCTION_CALL' ||
    finishReason === 'UNEXPECTED_TOOL_CALL' ||
    finishReason === 'TOO_MANY_TOOL_CALLS'
  ) {
    const detail = finishMessage ? ` (${sanitizeAiSecretText(finishMessage).slice(0, 220)})` : '';
    throw new AiProviderError({
      message: `Gemini model "${cleanModelId}" failed with finishReason: ${finishReason}${detail}.`,
      statusCode: 502,
      upstreamStatus: meta.httpStatus,
      aiCategory: 'INVALID_RESPONSE',
      providerName,
      modelId: cleanModelId,
      finishReason,
      responseDiagnostic: diagnosticSummary,
      guidance:
        'Model ne native function/tool call generate karne ki koshish ki jo declare nahi tha ya invalid arguments ke sath tha. Function calling mode NONE enforce karein ya valid JSON/text retry karein.',
      attempts: meta.attempts,
      retryCount: meta.retryCount,
    });
  }

  if (visibleText) {
    return {
      ok: true,
      kind: 'text',
      text: visibleText,
      finishReason,
      finishMessage,
      usage,
      ...(functionCalls.length > 0 ? { functionCalls } : {}),
      diagnosticSummary,
    };
  }

  // Valid function-call response MUST NOT be misclassified as an empty-response failure
  if (functionCalls.length > 0) {
    const invalidCall = functionCalls.find((fc) => {
      const hasValidName = typeof fc.name === 'string' && fc.name.trim().length > 0;
      const hasValidArgs =
        fc.args === undefined || (typeof fc.args === 'object' && fc.args !== null && !Array.isArray(fc.args));
      return !hasValidName || !hasValidArgs;
    });
    if (invalidCall) {
      throw new AiProviderError({
        message: `Gemini model "${cleanModelId}" returned a malformed function call payload (missing valid name or object args).`,
        statusCode: 502,
        upstreamStatus: meta.httpStatus,
        aiCategory: 'INVALID_RESPONSE',
        providerName,
        modelId: cleanModelId,
        finishReason: finishReason || 'MALFORMED_FUNCTION_CALL',
        responseDiagnostic: diagnosticSummary,
        guidance: 'Function call arguments invalid thay. Prompt aur schema verify karke dubara try karein.',
        attempts: meta.attempts,
        retryCount: meta.retryCount,
      });
    }
    return {
      ok: true,
      kind: 'function_call',
      text: JSON.stringify({ functionCalls }),
      finishReason,
      finishMessage,
      usage,
      functionCalls,
      diagnosticSummary,
    };
  }

  // Prompt-level or candidate-level safety/policy block
  if (
    blockReason ||
    finishReason === 'SAFETY' ||
    finishReason === 'RECITATION' ||
    finishReason === 'PROHIBITED_CONTENT' ||
    finishReason === 'BLOCKLIST' ||
    finishReason === 'SPII'
  ) {
    const reasonLabel = blockReason || finishReason || 'SAFETY';
    throw new AiProviderError({
      message: `Gemini model "${cleanModelId}" blocked the response (${reasonLabel}).`,
      statusCode: 502,
      upstreamStatus: meta.httpStatus,
      aiCategory: 'INVALID_RESPONSE',
      providerName,
      modelId: cleanModelId,
      finishReason: finishReason || reasonLabel,
      responseDiagnostic: diagnosticSummary,
      guidance: `Gemini ne response safety/policy filter (${reasonLabel}) ki wajah se block kar diya. Prompt ko simple aur neutral rakhein aur dubara test karein.`,
      attempts: meta.attempts,
      retryCount: meta.retryCount,
    });
  }

  // Token limit exhausted (very common when thinking tokens consume the entire maxOutputTokens budget)
  if (finishReason === 'MAX_TOKENS') {
    const detail =
      thoughtsTokens !== undefined
        ? ` Thinking consumed ${thoughtsTokens} token(s) before visible text was emitted.`
        : '';
    throw new AiProviderError({
      message: `Gemini model "${cleanModelId}" hit MAX_TOKENS before returning visible text.${detail}`,
      statusCode: 502,
      upstreamStatus: meta.httpStatus,
      aiCategory: 'EMPTY_RESPONSE',
      providerName,
      modelId: cleanModelId,
      finishReason,
      responseDiagnostic: diagnosticSummary,
      guidance:
        'Model ke thinking tokens ne poora maxOutputTokens budget khatam kar diya, is liye visible text khali raha. Thinking level low/minimal aur maxOutputTokens barha kar dubara test karein.',
      attempts: meta.attempts,
      retryCount: meta.retryCount,
    });
  }

  // Empty candidate list
  if (candidates.length === 0) {
    throw new AiProviderError({
      message: `Gemini model "${cleanModelId}" returned zero candidates (empty response).`,
      statusCode: 502,
      upstreamStatus: meta.httpStatus,
      aiCategory: 'EMPTY_RESPONSE',
      providerName,
      modelId: cleanModelId,
      finishReason,
      responseDiagnostic: diagnosticSummary,
      guidance:
        'Provider ne HTTP 200 diya lekin zero candidates wapas kiye. Model ID compatibility, quota aur prompt ko AH ERRORS logs mein check karein.',
      attempts: meta.attempts,
      retryCount: meta.retryCount,
    });
  }

  // Candidate present but zero visible text / zero function calls (possibly thought-only or truly empty)
  const extraHint =
    thoughtOnlyText.length > 0
      ? ' Only internal thought parts were returned without final output text.'
      : '';
  throw new AiProviderError({
    message: `Gemini model "${cleanModelId}" returned ${meta.streamed ? 'an empty streaming response' : 'an empty response text'} (finishReason: ${finishReason || 'unknown'}).${extraHint}`,
    statusCode: 502,
    upstreamStatus: meta.httpStatus,
    aiCategory: 'EMPTY_RESPONSE',
    providerName,
    modelId: cleanModelId,
    finishReason,
    responseDiagnostic: diagnosticSummary,
    guidance:
      'Gemini ne khaali jawab diya. Diagnostic metadata (finishReason, usageMetadata, candidates) AH ERRORS mein record ho gaya hai. Retry karein ya doosra saved model test karein.',
    attempts: meta.attempts,
    retryCount: meta.retryCount,
  });
}

async function runWithBoundedSdkRetry<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  options: { timeoutMs: number; maxRetries?: number; signal?: AbortSignal }
): Promise<{ result: T; attempts: number; retryCount: number; retryAfterMs?: number }> {
  const maxRetries = Math.min(3, Math.max(0, options.maxRetries ?? 3));
  let lastErr: unknown = null;
  let lastRetryAfterMs: number | undefined;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const attemptsDone = attempt + 1;
    if (options.signal?.aborted) {
      const abortErr = new Error('AI analysis request cancelled by user.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const { signal, cleanup } = buildCombinedSignal(options.timeoutMs, options.signal);
    try {
      const result = await fn(signal);
      return { result, attempts: attemptsDone, retryCount: attempt, retryAfterMs: lastRetryAfterMs };
    } catch (err) {
      lastErr = err;
      const isCancelled =
        Boolean(options.signal?.aborted) ||
        (err instanceof Error && err.name === 'AbortError' && /cancelled|canceled/i.test(err.message));
      const status = extractSdkHttpStatus(err);
      const rawMsg = err instanceof Error ? err.message : String(err);
      const isPermanentQuota =
        /insufficient_quota|exceeded your current quota|billing hard limit|paid api key|requests per day|per-day|per day|daily limit|daily quota|GenerateRequestsPerDay|PerDayPerProjectPerModel|free tier.*20|quota exhausted|retry in \d+\s*[hm]/i.test(
          rawMsg
        );
      const isPermanentClientError = status === 400 || status === 401 || status === 403 || status === 404;
      const isTimeout =
        (err instanceof Error && (err.name === 'TimeoutError' || /timed out|timeout/i.test(err.message))) ||
        status === 504;
      const retryable =
        !isCancelled &&
        !isPermanentQuota &&
        !isPermanentClientError &&
        (status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || isTimeout);
      const retryAfterMs = extractSdkRetryAfterMs(err);
      if (retryAfterMs) lastRetryAfterMs = retryAfterMs;
      const canRetry =
        retryable &&
        (isTimeout ? attempt < Math.min(1, maxRetries) : attempt < maxRetries) &&
        (!retryAfterMs || retryAfterMs <= 12_000);
      if (canRetry) {
        const expBackoffMs = Math.min(6000, 800 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        const waitMs = retryAfterMs ? Math.max(400, Math.min(12_000, retryAfterMs)) : expBackoffMs;
        await sleep(waitMs);
        continue;
      }
      if (err && typeof err === 'object') {
        const annotated = err as { retryCount?: number; attempts?: number; retryAfterMs?: number };
        annotated.retryCount = attempt;
        annotated.attempts = attemptsDone;
        if (lastRetryAfterMs) annotated.retryAfterMs = lastRetryAfterMs;
      }
      throw err;
    } finally {
      cleanup();
    }
  }
  throw lastErr || new Error('Gemini SDK request failed after bounded retries.');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseRetryAfterDurationMs(rawTextOrHeader: string | null | undefined): number | null {
  if (!rawTextOrHeader) return null;
  const trimmed = String(rawTextOrHeader).trim();
  if (!trimmed) return null;

  // Plain numeric seconds header
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(24 * 60 * 60 * 1000, Math.round(seconds * 1000));
    }
  }

  // HTTP date header
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(24 * 60 * 60 * 1000, diff);
  }

  // Google/OpenRouter inline messages: "Please retry in 13m48s", "retry in 45.2s", "retry in 2h5m"
  const m = /retry\s+(?:in|after)\s+(?:(\d+)\s*h(?:ours?)?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?\s*)?(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?)?/i.exec(
    trimmed
  );
  if (m && (m[1] || m[2] || m[3])) {
    const totalMs =
      (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) * 1000;
    if (totalMs > 0 && Number.isFinite(totalMs)) {
      return Math.min(24 * 60 * 60 * 1000, Math.round(totalMs));
    }
  }

  return null;
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  const full = parseRetryAfterDurationMs(headerVal);
  return full === null ? null : Math.min(5000, full);
}

interface OpenAiCompatRawResponse {
  id?: string;
  model?: string;
  provider?: string;
  output_text?: string;
  error?: { message?: string; code?: string | number; type?: string; metadata?: Record<string, unknown> } | string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    [key: string]: unknown;
  };
  choices?: Array<{
    index?: number;
    finish_reason?: string | null;
    native_finish_reason?: string | null;
    text?: string;
    message?: {
      role?: string;
      content?: string | Array<{ type?: string; text?: string }> | null;
      refusal?: string | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
      reasoning_details?: unknown;
      parsed?: unknown;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

interface ExtractedOpenAiResult {
  text: string;
  source: 'content' | 'tool_calls' | 'parsed' | 'output_text' | 'legacy_text' | 'reasoning_json' | 'empty';
  selectedModel?: string;
  upstreamProvider?: string;
  finishReason?: string;
  refusal?: string;
  reasoningLength: number;
  reasoningTokens: number;
  completionTokens: number;
  inlineError?: { message: string; code?: string | number };
  diagnosticSummary: string;
}

function extractBalancedJsonFromText(raw: string): string | null {
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  const candidate = raw.slice(firstBrace, lastBrace + 1).trim();
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return candidate;
    }
  } catch {
    // not valid JSON
  }
  return null;
}

function extractOpenAiCompatiblePayload(
  data: OpenAiCompatRawResponse,
  expectJson: boolean
): ExtractedOpenAiResult {
  const selectedModel = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : undefined;
  const upstreamProvider =
    typeof data.provider === 'string' && data.provider.trim() ? data.provider.trim() : undefined;
  const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
  const finishReason =
    (typeof choice?.finish_reason === 'string' && choice.finish_reason) ||
    (typeof choice?.native_finish_reason === 'string' && choice.native_finish_reason) ||
    undefined;
  const usage = data.usage;
  const completionTokens = typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : 0;
  const reasoningTokens =
    typeof usage?.completion_tokens_details?.reasoning_tokens === 'number'
      ? usage.completion_tokens_details.reasoning_tokens
      : 0;
  const msg = choice?.message;
  const reasoningStr =
    (typeof msg?.reasoning === 'string' ? msg.reasoning : '') ||
    (typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : '');
  const refusal = typeof msg?.refusal === 'string' && msg.refusal.trim() ? msg.refusal.trim() : undefined;

  const baseDiag = [
    selectedModel ? `model=${selectedModel}` : null,
    upstreamProvider ? `upstream=${upstreamProvider}` : null,
    finishReason ? `finish_reason=${finishReason}` : null,
    completionTokens > 0 ? `completion_tokens=${completionTokens}` : null,
    reasoningTokens > 0 ? `reasoning_tokens=${reasoningTokens}` : null,
    reasoningStr.length > 0 ? `reasoning_chars=${reasoningStr.length}` : null,
    refusal ? `refusal=true` : null,
    Array.isArray(data.choices) ? `choices=${data.choices.length}` : 'choices=missing',
  ]
    .filter(Boolean)
    .join(', ');

  // 1. OpenRouter/OpenAI inline error inside HTTP 200 payload
  if (data.error) {
    const errMsg =
      typeof data.error === 'string'
        ? data.error
        : String(data.error.message || JSON.stringify(data.error)).slice(0, 420);
    const errCode = typeof data.error === 'object' ? data.error.code : undefined;
    return {
      text: '',
      source: 'empty',
      selectedModel,
      upstreamProvider,
      finishReason,
      refusal,
      reasoningLength: reasoningStr.length,
      reasoningTokens,
      completionTokens,
      inlineError: { message: sanitizeAiSecretText(errMsg), code: errCode },
      diagnosticSummary: baseDiag,
    };
  }

  // 2. Standard message.content (string or content-part array)
  const rawContent = msg?.content;
  const contentText = Array.isArray(rawContent)
    ? rawContent
        .map((c) => (c && typeof c.text === 'string' ? c.text : ''))
        .join('\n')
        .trim()
    : typeof rawContent === 'string'
    ? rawContent.trim()
    : '';
  if (contentText) {
    return {
      text: contentText,
      source: 'content',
      selectedModel,
      upstreamProvider,
      finishReason,
      refusal,
      reasoningLength: reasoningStr.length,
      reasoningTokens,
      completionTokens,
      diagnosticSummary: baseDiag,
    };
  }

  // 3. Structured tool_calls arguments fallback (when a model responds via function/tool call)
  if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) {
    for (const tc of msg.tool_calls) {
      const args = tc?.function?.arguments;
      if (typeof args === 'string' && args.trim()) {
        return {
          text: args.trim(),
          source: 'tool_calls',
          selectedModel,
          upstreamProvider,
          finishReason,
          refusal,
          reasoningLength: reasoningStr.length,
          reasoningTokens,
          completionTokens,
          diagnosticSummary: baseDiag,
        };
      }
    }
  }

  // 4. Structured message.parsed / output_text / legacy choices[0].text
  if (msg?.parsed && typeof msg.parsed === 'object') {
    return {
      text: JSON.stringify(msg.parsed),
      source: 'parsed',
      selectedModel,
      upstreamProvider,
      finishReason,
      refusal,
      reasoningLength: reasoningStr.length,
      reasoningTokens,
      completionTokens,
      diagnosticSummary: baseDiag,
    };
  }
  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    return {
      text: data.output_text.trim(),
      source: 'output_text',
      selectedModel,
      upstreamProvider,
      finishReason,
      refusal,
      reasoningLength: reasoningStr.length,
      reasoningTokens,
      completionTokens,
      diagnosticSummary: baseDiag,
    };
  }
  if (typeof choice?.text === 'string' && choice.text.trim()) {
    return {
      text: choice.text.trim(),
      source: 'legacy_text',
      selectedModel,
      upstreamProvider,
      finishReason,
      refusal,
      reasoningLength: reasoningStr.length,
      reasoningTokens,
      completionTokens,
      diagnosticSummary: baseDiag,
    };
  }

  // 5. If caller expected JSON and a reasoning model put a complete valid JSON object inside reasoning,
  // extract it ONLY when it parses cleanly as a JSON object (never fabricate data).
  if (expectJson && reasoningStr.trim()) {
    const jsonInReasoning = extractBalancedJsonFromText(reasoningStr);
    if (jsonInReasoning) {
      return {
        text: jsonInReasoning,
        source: 'reasoning_json',
        selectedModel,
        upstreamProvider,
        finishReason,
        refusal,
        reasoningLength: reasoningStr.length,
        reasoningTokens,
        completionTokens,
        diagnosticSummary: baseDiag,
      };
    }
  }

  return {
    text: '',
    source: 'empty',
    selectedModel,
    upstreamProvider,
    finishReason,
    refusal,
    reasoningLength: reasoningStr.length,
    reasoningTokens,
    completionTokens,
    diagnosticSummary: baseDiag,
  };
}

function buildCombinedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
  timeoutMessage?: string
): {
  signal: AbortSignal;
  cleanup: () => void;
  resetTimer: (nextMs?: number, nextMessage?: string) => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const arm = (ms: number, msg?: string) => {
    if (timer) clearTimeout(timer);
    if (!Number.isFinite(ms) || ms <= 0) return;
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error(msg || `Request timed out after ${Math.round(ms / 1000)}s`);
      err.name = 'TimeoutError';
      controller.abort(err);
    }, ms);
  };

  arm(timeoutMs, timeoutMessage);

  const onExternalAbort = () => {
    const err = new Error('AI analysis request cancelled by user.');
    err.name = 'AbortError';
    controller.abort(err);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
    resetTimer: (nextMs?: number, nextMessage?: string) => {
      if (timedOut || controller.signal.aborted) return;
      arm(nextMs ?? timeoutMs, nextMessage ?? timeoutMessage);
    },
    didTimeout: () => timedOut,
  };
}

export async function fetchWithBoundedRetry(
  url: string,
  init: RequestInit,
  options: {
    timeoutMs: number;
    maxRetries?: number;
    retryDelayMs?: number;
    signal?: AbortSignal;
    onRetry?: (info: { attempt: number; maxRetries: number; waitMs: number; reason: string; httpStatus?: number | null }) => void;
  }
): Promise<{ response: Response; attempts: number; retryCount: number }> {
  const maxRetries = Math.min(5, Math.max(0, options.maxRetries ?? 2));
  const baseDelayMs = Math.max(250, Math.min(15_000, options.retryDelayMs ?? 800));
  let lastNetworkErr: unknown = null;
  let attemptsDone = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    attemptsDone = attempt + 1;
    if (options.signal?.aborted) {
      const abortErr = new Error('AI analysis request cancelled by user.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const { signal, cleanup, didTimeout } = buildCombinedSignal(options.timeoutMs, options.signal);
    try {
      const response = await fetch(url, {
        ...init,
        signal,
      });
      if (response.ok) {
        return { response, attempts: attemptsDone, retryCount: attempt };
      }
      // Retry ONLY transient 408/429 (non-quota) and 500/502/503/504 — NEVER 400/401/402/403/404/413/422
      const retryableStatus =
        response.status === 408 ||
        response.status === 429 ||
        response.status === 500 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;
      if (retryableStatus && attempt < maxRetries) {
        const clonedText = await response.clone().text().catch(() => '');
        const isPermanentQuota =
          /insufficient_quota|exceeded your current quota|billing hard limit|paid api key|requests per day|per-day|free tier|quota exceeded|retry in \d+\s*[hm]/i.test(clonedText);
        if (!isPermanentQuota) {
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
          const expBackoffMs = Math.min(15_000, baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
          const backoffMs = retryAfterMs !== null ? Math.max(retryAfterMs, expBackoffMs) : expBackoffMs;
          options.onRetry?.({
            attempt: attempt + 1,
            maxRetries,
            waitMs: backoffMs,
            reason: `HTTP ${response.status} transient failure`,
            httpStatus: response.status,
          });
          await sleep(backoffMs);
          continue;
        }
      }
      return { response, attempts: attemptsDone, retryCount: attempt };
    } catch (err) {
      lastNetworkErr = err;
      const isCancelled = Boolean(options.signal?.aborted) || (err instanceof Error && err.name === 'AbortError' && /cancelled|canceled/i.test(err.message));
      const isTimeout = didTimeout() || (err instanceof Error && (err.name === 'TimeoutError' || /timed out|timeout/i.test(err.message)));
      const canRetry = !isCancelled && (isTimeout ? attempt < Math.min(1, maxRetries) : attempt < maxRetries);
      if (canRetry) {
        const expBackoffMs = Math.min(12_000, baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        options.onRetry?.({
          attempt: attempt + 1,
          maxRetries,
          waitMs: expBackoffMs,
          reason: isTimeout ? `App timeout (${Math.round(options.timeoutMs / 1000)}s)` : err instanceof Error ? err.message : 'Network error',
          httpStatus: isTimeout ? 504 : null,
        });
        await sleep(expBackoffMs);
        continue;
      }
      if (err && typeof err === 'object') {
        (err as { retryCount?: number; attempts?: number; errorSource?: string }).retryCount = attempt;
        (err as { retryCount?: number; attempts?: number; errorSource?: string }).attempts = attemptsDone;
        if (didTimeout()) (err as { errorSource?: string }).errorSource = 'APP_TIMEOUT';
      }
      throw err;
    } finally {
      cleanup();
    }
  }
  if (lastNetworkErr && typeof lastNetworkErr === 'object') {
    (lastNetworkErr as { retryCount?: number; attempts?: number }).retryCount = Math.max(0, attemptsDone - 1);
    (lastNetworkErr as { retryCount?: number; attempts?: number }).attempts = attemptsDone;
  }
  throw lastNetworkErr || new Error('Network error reaching AI provider.');
}

function classifyGeminiModelCapabilities(modelId: string, supportedMethods: string[]): {
  supportsGeneration: boolean;
  multimodal: boolean;
  reasoning: boolean;
  deprecated: boolean;
} {
  const clean = stripModelsPrefix(modelId).toLowerCase();
  const nonTextModel = isNonTextGenerationModel(clean);
  const supportsGeneration =
    !nonTextModel &&
    (supportedMethods.length === 0
      ? true
      : supportedMethods.some((m) => m === 'generateContent' || m === 'streamGenerateContent'));
  const multimodal = /gemini-(3|4|2\.5)|vision|flash|pro/i.test(clean) && !/embedding|tts/i.test(clean);
  const reasoning = /hydrogen|carbon|argon|neon|thinking|reasoning|pro|r1|o1|o3|o4|sonnet-4|opus-4/i.test(clean);
  return {
    supportsGeneration,
    multimodal,
    reasoning,
    deprecated: isDeprecatedGeminiModel(clean),
  };
}

export async function discoverProviderModels(provider: {
  name?: string;
  providerType?: AiProviderType;
  protocol?: 'openai' | 'anthropic' | 'gemini';
  baseUrl?: string;
  modelId?: string;
  apiKey: string;
}): Promise<ProviderDiscoveryResult> {
  const startedAt = Date.now();
  const engineName = provider.name || 'AI Provider';
  const routing = normalizeProviderType({
    providerType: provider.providerType,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelId: provider.modelId,
    apiKey: provider.apiKey,
  });

  const isOllama = routing.providerType === 'ollama' || Boolean(provider.baseUrl && (provider.baseUrl.includes(':11434') || provider.baseUrl.includes('ollama')));
  const supportsPublicModelCatalog =
    routing.providerType === 'nvidia' ||
    routing.providerType === 'openrouter' ||
    routing.providerType === 'kilocode';

  if (!provider.apiKey?.trim() && !isOllama && !supportsPublicModelCatalog) {
    return {
      ok: false,
      httpStatus: 401,
      latencyMs: 0,
      providerType: routing.providerType,
      effectiveProtocol: routing.protocol,
      models: [],
      errorCategory: 'INVALID_API_KEY',
      errorMessage: 'API key is required to discover models.',
    };
  }

  try {
    if (routing.protocol === 'gemini') {
      const base = buildGeminiApiBase(provider.baseUrl || '');
      const url = `${base}/models?pageSize=200`;
      const { response } = await fetchWithBoundedRetry(
        url,
        {
          method: 'GET',
          headers: {
            'x-goog-api-key': provider.apiKey.trim(),
            'User-Agent': 'aistudio-build',
          },
        },
        { timeoutMs: 12_000, maxRetries: 1 }
      );
      const latencyMs = Date.now() - startedAt;
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const err = classifyUpstreamHttpError({
          httpStatus: response.status,
          rawBody: body,
          engineName,
          modelId: provider.modelId || 'models.list',
          providerType: routing.providerType,
        });
        return {
          ok: false,
          httpStatus: response.status,
          latencyMs,
          providerType: routing.providerType,
          effectiveProtocol: routing.protocol,
          models: [],
          errorCategory: err.aiCategory,
          errorMessage: err.message,
        };
      }
      const data = (await response.json()) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
          inputTokenLimit?: number;
          outputTokenLimit?: number;
        }>;
      };
      const models: DiscoveredAiModel[] = (data.models || [])
        .map((m) => {
          const cleanId = stripModelsPrefix(m.name || '');
          const supportedMethods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
          const caps = classifyGeminiModelCapabilities(cleanId, supportedMethods);
          return {
            id: cleanId,
            displayName: m.displayName || cleanId,
            supportedMethods,
            supportsGeneration: caps.supportsGeneration,
            multimodal: caps.multimodal,
            reasoning: caps.reasoning,
            inputTokenLimit: m.inputTokenLimit,
            outputTokenLimit: m.outputTokenLimit,
            deprecated: caps.deprecated,
          };
        })
        .filter((m) => Boolean(m.id))
        .sort((a, b) => {
          if (a.deprecated !== b.deprecated) return a.deprecated ? 1 : -1;
          if (a.supportsGeneration !== b.supportsGeneration) return a.supportsGeneration ? -1 : 1;
          return a.id.localeCompare(b.id);
        });
      return {
        ok: true,
        httpStatus: response.status,
        latencyMs,
        providerType: routing.providerType,
        effectiveProtocol: routing.protocol,
        models,
      };
    }

    if (routing.protocol === 'anthropic') {
      const base = buildAnthropicApiBase(provider.baseUrl || '');
      const { response } = await fetchWithBoundedRetry(
        `${base}/models`,
        {
          method: 'GET',
          headers: {
            'x-api-key': provider.apiKey.trim(),
            'anthropic-version': '2023-06-01',
          },
        },
        { timeoutMs: 12_000, maxRetries: 1 }
      );
      const latencyMs = Date.now() - startedAt;
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const err = classifyUpstreamHttpError({
          httpStatus: response.status,
          rawBody: body,
          engineName,
          modelId: provider.modelId || 'models.list',
          providerType: routing.providerType,
        });
        return {
          ok: false,
          httpStatus: response.status,
          latencyMs,
          providerType: routing.providerType,
          effectiveProtocol: routing.protocol,
          models: [],
          errorCategory: err.aiCategory,
          errorMessage: err.message,
        };
      }
      const data = (await response.json()) as {
        data?: Array<{ id?: string; display_name?: string }>;
      };
      const models: DiscoveredAiModel[] = (data.data || [])
        .filter((m) => Boolean(m.id))
        .map((m) => {
          const id = String(m.id).trim();
          return {
            id,
            displayName: m.display_name || id,
            supportedMethods: ['messages'],
            supportsGeneration: true,
            multimodal: /claude-(3|4|sonnet|opus|haiku)/i.test(id),
            reasoning: /sonnet-4|opus-4|3-7-sonnet/i.test(id),
          };
        });
      return {
        ok: true,
        httpStatus: response.status,
        latencyMs,
        providerType: routing.providerType,
        effectiveProtocol: routing.protocol,
        models,
      };
    }

    if (routing.providerType === 'ollama') {
      const rawBase = String(provider.baseUrl || '').trim() || 'http://127.0.0.1:11434';
      const rootUrl = buildOllamaRootUrl(rawBase);
      const nativeTagsUrl = `${rootUrl}/api/tags`;
      const isNative = isNativeOllamaBaseUrl(rawBase, 'ollama');
      const authHeaders = isNative ? {} : buildOllamaAuthHeaders(provider.apiKey);

      let models: DiscoveredAiModel[] = [];
      let ok = false;
      let httpStatus = 0;
      let lastErrMsg = '';
      let errorCategory: AiErrorCategory = 'PROVIDER_UNAVAILABLE';

      // Strictly use native GET /api/tags in native Ollama mode (no /v1/models fallback)
      try {
        const { response } = await fetchWithBoundedRetry(
          nativeTagsUrl,
          {
            method: 'GET',
            headers: authHeaders,
          },
          { timeoutMs: 6_000, maxRetries: 0 }
        );
        httpStatus = response.status;
        if (response.ok) {
          const rawText = await response.text();
          let data: {
            models?: Array<{
              name?: string;
              model?: string;
              size?: number;
              modified_at?: string;
              details?: {
                family?: string;
                parameter_size?: string;
                quantization_level?: string;
                format?: string;
              };
            }>;
          };
          try {
            data = JSON.parse(rawText) as typeof data;
          } catch {
            errorCategory = 'INVALID_RESPONSE';
            lastErrMsg = `Invalid JSON returned from ${nativeTagsUrl} (HTTP ${response.status}).`;
            data = {};
          }
          if (Array.isArray(data.models)) {
            ok = true;
            models = data.models
              .filter((m) => Boolean(m.name || m.model))
              .map((m) => {
                const id = String(m.name || m.model || '').trim();
                const paramSize = m.details?.parameter_size ? ` (${m.details.parameter_size})` : '';
                const quant = m.details?.quantization_level ? ` [${m.details.quantization_level}]` : '';
                return {
                  id,
                  displayName: `${id}${paramSize}${quant}`,
                  supportedMethods: ['api.chat', 'api.show', 'generate'],
                  supportsGeneration: true,
                  multimodal: /vision|llava|vl|multimodal/i.test(id),
                  reasoning: /r1|deepseek|reasoner|thinking|qwen/i.test(id),
                };
              });
          } else if (!lastErrMsg) {
            errorCategory = 'INVALID_RESPONSE';
            lastErrMsg = `Expected a "models" array from ${nativeTagsUrl} (HTTP ${response.status}), but none was returned.`;
          }
        } else {
          const body = await response.text().catch(() => '');
          lastErrMsg = `HTTP ${response.status} from ${nativeTagsUrl}${body ? `: ${sanitizeAiSecretText(body).slice(0, 180)}` : ''}`;
        }
      } catch (err) {
        const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
        const detail = cause?.code || cause?.message || (err instanceof Error ? err.message : String(err));
        errorCategory = 'NETWORK_ERROR';
        lastErrMsg = `${err instanceof Error ? err.message : String(err)}${detail && detail !== (err instanceof Error ? err.message : '') ? ` (${detail})` : ''}`;
      }

      // Only use /v1/models when the user explicitly configured an OpenAI-compatible /v1 URL (e.g. Ollama Cloud)
      if (!ok && !isNative) {
        const openAiModelsUrl = `${rootUrl}/v1/models`;
        try {
          const { response } = await fetchWithBoundedRetry(
            openAiModelsUrl,
            {
              method: 'GET',
              headers: authHeaders,
            },
            { timeoutMs: 6_000, maxRetries: 0 }
          );
          httpStatus = response.status;
          if (response.ok) {
            const data = (await response.json()) as {
              data?: Array<{ id?: string; name?: string }>;
            };
            if (Array.isArray(data.data)) {
              ok = true;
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
            }
          }
        } catch (v1Err) {
          if (!lastErrMsg) lastErrMsg = v1Err instanceof Error ? v1Err.message : String(v1Err);
        }
      }

      const latencyMs = Date.now() - startedAt;
      if (!ok) {
        return {
          ok: false,
          httpStatus: httpStatus >= 400 ? httpStatus : 0,
          latencyMs,
          providerType: routing.providerType,
          effectiveProtocol: routing.protocol,
          models: [],
          errorCategory,
          errorMessage: `Ollama Local AI connection failed at ${nativeTagsUrl}: ${sanitizeAiSecretText(lastErrMsg || 'Unreachable')}. Confirm Ollama is running on the backend host (127.0.0.1 refers to the server machine, not automatically your browser PC).`,
        };
      }

      return {
        ok: true,
        httpStatus,
        latencyMs,
        providerType: routing.providerType,
        effectiveProtocol: routing.protocol,
        models,
      };
    }

    // OpenAI-compatible discovery (OpenAI, DeepSeek, Groq, OpenRouter, Z AI, Kilo Code, NVIDIA NIM, Cohere, etc.)
    const base = buildOpenAiApiBase(provider.baseUrl || '', routing.providerType);
    const trimmedKey = provider.apiKey?.trim() || '';
    const { response } = await fetchWithBoundedRetry(
      `${base}/models`,
      {
        method: 'GET',
        headers: {
          ...(trimmedKey ? { Authorization: `Bearer ${trimmedKey}` } : {}),
          ...(routing.providerType === 'openrouter'
            ? { 'HTTP-Referer': 'https://ah-trading.app', 'X-Title': 'AH TRADING' }
            : {}),
        },
      },
      { timeoutMs: 12_000, maxRetries: 1 }
    );
    const latencyMs = Date.now() - startedAt;
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const err = classifyUpstreamHttpError({
        httpStatus: response.status,
        rawBody: body,
        engineName,
        modelId: provider.modelId || 'models.list',
        providerType: routing.providerType,
      });
      return {
        ok: false,
        httpStatus: response.status,
        latencyMs,
        providerType: routing.providerType,
        effectiveProtocol: routing.protocol,
        models: [],
        errorCategory: err.aiCategory,
        errorMessage: err.message,
      };
    }
    const data = (await response.json()) as {
      data?: Array<{ id?: string; name?: string; display_name?: string; context_length?: number }>;
    };
    const models: DiscoveredAiModel[] = (data.data || [])
      .filter((m) => Boolean(m.id))
      .map((m) => {
        const id = String(m.id).trim();
        const nonText = /embedding|whisper|tts-|dall-e|moderation|audio-preview/i.test(id);
        return {
          id,
          displayName: m.display_name || m.name || id,
          supportedMethods: nonText ? [] : ['chat.completions'],
          supportsGeneration: !nonText,
          multimodal: /gpt-4o|gpt-4\.1|gpt-5|vision|gemini|claude|vl/i.test(id),
          reasoning: /o1|o3|o4|r1|reasoner|thinking|hydrogen|carbon|argon|neon/i.test(id),
          inputTokenLimit: m.context_length,
        };
      })
      .sort((a, b) => {
        if (a.supportsGeneration !== b.supportsGeneration) return a.supportsGeneration ? -1 : 1;
        return a.id.localeCompare(b.id);
      });
    return {
      ok: true,
      httpStatus: response.status,
      latencyMs,
      providerType: routing.providerType,
      effectiveProtocol: routing.protocol,
      models,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    if (err instanceof AiProviderError) {
      return {
        ok: false,
        httpStatus: err.statusCode,
        latencyMs,
        providerType: routing.providerType,
        effectiveProtocol: routing.protocol,
        models: [],
        errorCategory: err.aiCategory,
        errorMessage: err.message,
      };
    }
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|timed out/i.test(err.message));
    return {
      ok: false,
      httpStatus: isTimeout ? 504 : 503,
      latencyMs,
      providerType: routing.providerType,
      effectiveProtocol: routing.protocol,
      models: [],
      errorCategory: 'NETWORK_ERROR',
      errorMessage: sanitizeAiSecretText(
        isTimeout
          ? `Timeout discovering models from "${engineName}".`
          : `Network error discovering models from "${engineName}": ${err instanceof Error ? err.message : String(err)}`
      ),
    };
  }
}

export async function generateProviderText(
  provider: ProviderRequestConfig,
  params: ProviderGenerationParams
): Promise<ProviderGenerationResult> {
  const startedAt = Date.now();
  const timeoutMs = params.timeoutMs ?? 25_000;
  const routing = normalizeProviderType({
    providerType: provider.providerType,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelId: provider.modelId,
    apiKey: provider.apiKey,
  });
  const cleanModelId = stripModelsPrefix(provider.modelId);
  if (!cleanModelId) {
    throw new AiProviderError({
      message: `Model ID is missing for "${provider.name}".`,
      statusCode: 400,
      aiCategory: 'MODEL_UNAVAILABLE',
      providerName: provider.name,
    });
  }
  if (isNonTextGenerationModel(cleanModelId)) {
    throw new AiProviderError({
      message: `Model "${cleanModelId}" on "${provider.name}" is a non-text/image/audio/embedding model and cannot be used for text/JSON trading analysis. Select a text-generation model (e.g. gemini-3.5-flash-lite or gemini-4-hydrogen).`,
      statusCode: 400,
      aiCategory: 'MODEL_UNAVAILABLE',
      providerName: provider.name,
      modelId: cleanModelId,
    });
  }
  const hasImage = Boolean(params.imageBase64 && params.imageBase64.length > 20);
  const mime = params.imageMimeType || 'image/jpeg';

  try {
    if (routing.protocol === 'gemini') {
      const base = buildGeminiApiBase(provider.baseUrl || '');
      const endpointHost = new URL(base).host;

      // Use official @google/genai SDK ai.models.generateContent for Google Gemini
      if (isOfficialGeminiBaseUrl(base)) {
        const ai = new GoogleGenAI({
          apiKey: provider.apiKey.trim(),
          httpOptions: {
            timeout: timeoutMs,
            retryOptions: { attempts: 1 },
            headers: { 'User-Agent': 'aistudio-build' },
          },
        });

        const contents = hasImage
          ? [
              { inlineData: { mimeType: mime, data: params.imageBase64! } },
              { text: params.prompt },
            ]
          : params.prompt;

        const config: Record<string, unknown> = {};
        if (params.systemInstruction) {
          config.systemInstruction = params.systemInstruction;
        }
        const safeMaxTokens = resolveGeminiMaxOutputTokens(cleanModelId, params.maxOutputTokens);
        if (safeMaxTokens) {
          config.maxOutputTokens = safeMaxTokens;
        }
        const thinkingConfig = buildSafeGeminiThinkingConfig(
          cleanModelId,
          params.thinkingLevel,
          params.disableThinking
        );
        if (thinkingConfig) {
          config.thinkingConfig = thinkingConfig;
        }
        if (params.expectJson) {
          config.responseMimeType = 'application/json';
          if (params.responseSchema) {
            config.responseSchema = params.responseSchema;
          }
        }
        // Prevent Gemini models from attempting undeclared native function calls
        // when prompts describe text-based tools (e.g. ```ah-tool blocks).
        config.toolConfig = { functionCallingConfig: { mode: 'NONE' } };

        try {
          const { result: genRes, attempts, retryCount } = await runWithBoundedSdkRetry(
            async () =>
              ai.models.generateContent({
                model: cleanModelId,
                contents,
                config,
              }),
            { timeoutMs, maxRetries: 3, signal: params.signal }
          );
          const latencyMs = Date.now() - startedAt;
          const inspected = inspectGeminiResponsePayload(genRes, cleanModelId, provider.name, {
            httpStatus: 200,
            attempts,
            retryCount,
          });
          return {
            text: inspected.text,
            httpStatus: 200,
            latencyMs,
            effectiveProtocol: routing.protocol,
            providerType: routing.providerType,
            modelId: cleanModelId,
            finishReason: inspected.finishReason,
            usage: inspected.usage,
            endpointHost,
            attempts,
            retryCount,
          };
        } catch (sdkErr) {
          if (sdkErr instanceof AiProviderError) throw sdkErr;
          const status = extractSdkHttpStatus(sdkErr);
          const rawMsg = sdkErr instanceof Error ? sdkErr.message : String(sdkErr);
          const retryCountMeta =
            typeof (sdkErr as { retryCount?: number })?.retryCount === 'number'
              ? (sdkErr as { retryCount: number }).retryCount
              : 0;
          const attemptsMeta =
            typeof (sdkErr as { attempts?: number })?.attempts === 'number'
              ? (sdkErr as { attempts: number }).attempts
              : retryCountMeta + 1;
          const retryAfterMeta =
            typeof (sdkErr as { retryAfterMs?: number })?.retryAfterMs === 'number'
              ? (sdkErr as { retryAfterMs: number }).retryAfterMs
              : extractSdkRetryAfterMs(sdkErr) ?? undefined;
          const err = classifyUpstreamHttpError({
            httpStatus: status,
            rawBody: rawMsg,
            engineName: provider.name,
            modelId: cleanModelId,
            providerType: routing.providerType,
          });
          err.attempts = attemptsMeta;
          err.retryCount = retryCountMeta;
          if (retryAfterMeta && !err.retryAfterMs) err.retryAfterMs = retryAfterMeta;
          throw err;
        }
      }

      // Custom third-party Gemini-compatible REST endpoints
      const endpoint = `${base}/models/${encodeURIComponent(cleanModelId)}:generateContent`;

      const parts: Array<Record<string, unknown>> = [];
      if (hasImage) {
        parts.push({ inlineData: { mimeType: mime, data: params.imageBase64! } });
      }
      parts.push({ text: params.prompt });

      const generationConfig: Record<string, unknown> = {};
      const safeRestMaxTokens = resolveGeminiMaxOutputTokens(cleanModelId, params.maxOutputTokens);
      if (safeRestMaxTokens) generationConfig.maxOutputTokens = safeRestMaxTokens;
      if (params.expectJson) {
        generationConfig.responseMimeType = 'application/json';
        if (params.responseSchema) {
          generationConfig.responseSchema = params.responseSchema;
        }
      }
      const restThinkingConfig = buildSafeGeminiThinkingConfig(
        cleanModelId,
        params.thinkingLevel,
        params.disableThinking
      );
      if (restThinkingConfig) {
        generationConfig.thinkingConfig = restThinkingConfig;
      }

      const sendGemini = async (cfg: Record<string, unknown>) => {
        const body: Record<string, unknown> = {
          contents: [{ role: 'user', parts }],
          ...(params.systemInstruction
            ? { systemInstruction: { parts: [{ text: params.systemInstruction }] } }
            : {}),
          ...(Object.keys(cfg).length > 0 ? { generationConfig: cfg } : {}),
          toolConfig: { functionCallingConfig: { mode: 'NONE' } },
        };
        return fetchWithBoundedRetry(
          endpoint,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': provider.apiKey.trim(),
              'User-Agent': 'aistudio-build',
            },
            body: JSON.stringify(body),
          },
          {
            timeoutMs,
            maxRetries: params.maxRetries ?? 2,
            retryDelayMs: params.retryDelayMs,
            onRetry: params.onRetry,
            signal: params.signal,
          }
        );
      };

      const { response, attempts, retryCount } = await sendGemini(generationConfig);
      const latencyMs = Date.now() - startedAt;
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const err = classifyUpstreamHttpError({
          httpStatus: response.status,
          rawBody: errBody,
          engineName: provider.name,
          modelId: cleanModelId,
          providerType: routing.providerType,
        });
        err.attempts = attempts;
        err.retryCount = retryCount;
        throw err;
      }

      const data = await response.json();
      const inspected = inspectGeminiResponsePayload(data, cleanModelId, provider.name, {
        httpStatus: response.status,
        attempts,
        retryCount,
      });
      return {
        text: inspected.text,
        httpStatus: response.status,
        latencyMs,
        effectiveProtocol: routing.protocol,
        providerType: routing.providerType,
        modelId: cleanModelId,
        finishReason: inspected.finishReason,
        usage: inspected.usage,
        endpointHost,
        attempts,
        retryCount,
      };
    }

    if (routing.protocol === 'anthropic') {
      const base = buildAnthropicApiBase(provider.baseUrl || '');
      const endpointHost = new URL(base).host;
      const endpoint = `${base}/messages`;
      const sysPrompt = params.expectJson
        ? `${params.systemInstruction}\n\nIMPORTANT: Output ONLY a single valid JSON object with no markdown fences.`
        : params.systemInstruction;
      const anthropicContent = hasImage
        ? [
            { type: 'image', source: { type: 'base64', media_type: mime, data: params.imageBase64! } },
            { type: 'text', text: params.prompt },
          ]
        : params.prompt;

      const { response, attempts, retryCount } = await fetchWithBoundedRetry(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': provider.apiKey.trim(),
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: cleanModelId,
            max_tokens: params.maxOutputTokens || 2048,
            system: sysPrompt,
            messages: [{ role: 'user', content: anthropicContent }],
          }),
        },
        {
          timeoutMs,
          maxRetries: params.maxRetries ?? 2,
          retryDelayMs: params.retryDelayMs,
          onRetry: params.onRetry,
          signal: params.signal,
        }
      );
      const latencyMs = Date.now() - startedAt;
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const err = classifyUpstreamHttpError({
          httpStatus: response.status,
          rawBody: errBody,
          engineName: provider.name,
          modelId: cleanModelId,
          providerType: routing.providerType,
        });
        err.attempts = attempts;
        err.retryCount = retryCount;
        throw err;
      }
      const data = (await response.json()) as { content?: Array<{ type?: string; text?: string }> };
      const text = (data.content || [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n')
        .trim();
      if (!text) {
        throw new AiProviderError({
          message: `Anthropic model "${cleanModelId}" returned an empty response payload.`,
          statusCode: 502,
          upstreamStatus: response.status,
          aiCategory: 'INVALID_RESPONSE',
          providerName: provider.name,
          modelId: cleanModelId,
          attempts,
          retryCount,
        });
      }
      return {
        text,
        httpStatus: response.status,
        latencyMs,
        effectiveProtocol: routing.protocol,
        providerType: routing.providerType,
        modelId: cleanModelId,
        endpointHost,
        attempts,
        retryCount,
      };
    }

    // Native Ollama Local AI protocol: POST {rootUrl}/api/chat
    if (isNativeOllamaBaseUrl(provider.baseUrl || '', routing.providerType)) {
      const rootUrl = buildOllamaRootUrl(provider.baseUrl || 'http://127.0.0.1:11434');
      const endpointHost = new URL(rootUrl).host;
      const endpoint = `${rootUrl}/api/chat`;
      const schemaDirective = params.expectJson ? formatJsonSchemaDirective(params.responseSchema) : '';
      const sysPrompt = params.expectJson
        ? `${params.systemInstruction}\n\n${schemaDirective}`
        : params.systemInstruction;
      const messages: Array<Record<string, unknown>> = [
        ...(sysPrompt ? [{ role: 'system', content: sysPrompt }] : []),
        {
          role: 'user',
          content: params.prompt,
          ...(hasImage ? { images: [params.imageBase64] } : {}),
        },
      ];
      const payload: Record<string, unknown> = {
        model: cleanModelId,
        messages,
        stream: false,
        options: {
          temperature: 0.2,
          ...(params.maxOutputTokens ? { num_predict: params.maxOutputTokens } : {}),
        },
      };
      if (params.expectJson) {
        payload.format = 'json';
      }
      if (params.disableThinking) {
        payload.think = false;
      }

      const { response, attempts, retryCount } = await fetchWithBoundedRetry(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...buildOllamaAuthHeaders(provider.apiKey),
          },
          body: JSON.stringify(payload),
        },
        {
          timeoutMs,
          maxRetries: params.maxRetries ?? 1,
          retryDelayMs: params.retryDelayMs,
          onRetry: params.onRetry,
          signal: params.signal,
        }
      );

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const err = classifyUpstreamHttpError({
          httpStatus: response.status,
          rawBody: errBody,
          engineName: provider.name,
          modelId: cleanModelId,
          providerType: 'ollama',
        });
        err.attempts = attempts;
        err.retryCount = retryCount;
        throw err;
      }

      const rawBodyText = await response.text();
      let parsed: {
        model?: string;
        message?: { role?: string; content?: string; thinking?: string };
        response?: string;
        error?: string;
      };
      try {
        parsed = JSON.parse(rawBodyText) as typeof parsed;
      } catch {
        throw new AiProviderError({
          message: `"${provider.name}" (${cleanModelId}) returned non-JSON HTTP ${response.status} body from /api/chat.`,
          statusCode: response.status,
          upstreamStatus: response.status,
          aiCategory: 'INVALID_RESPONSE',
          providerName: provider.name,
          modelId: cleanModelId,
          attempts,
          retryCount,
        });
      }

      if (parsed.error) {
        throw new AiProviderError({
          message: `"${provider.name}" (${cleanModelId}) Ollama error: ${sanitizeAiSecretText(parsed.error)}`,
          statusCode: 502,
          upstreamStatus: 502,
          aiCategory: 'PROVIDER_UNAVAILABLE',
          providerName: provider.name,
          modelId: cleanModelId,
          attempts,
          retryCount,
        });
      }

      const text = String(parsed.message?.content ?? parsed.response ?? '').trim();
      if (!text) {
        throw new AiProviderError({
          message: `"${provider.name}" (${cleanModelId}) returned an empty response from /api/chat.`,
          statusCode: response.status,
          upstreamStatus: response.status,
          aiCategory: 'EMPTY_RESPONSE',
          providerName: provider.name,
          modelId: cleanModelId,
          attempts,
          retryCount,
        });
      }

      return {
        text,
        httpStatus: response.status,
        latencyMs: Date.now() - startedAt,
        effectiveProtocol: 'openai',
        providerType: 'ollama',
        modelId: cleanModelId,
        endpointHost,
        attempts,
        retryCount,
      };
    }

    // OpenAI-compatible protocol
    const base = buildOpenAiApiBase(provider.baseUrl || '', routing.providerType);
    const endpointHost = new URL(base).host;
    const endpoint = `${base}/chat/completions`;
    const schemaDirective = params.expectJson ? formatJsonSchemaDirective(params.responseSchema) : '';
    const sysPrompt = params.expectJson
      ? `${params.systemInstruction}\n\n${schemaDirective}`
      : params.systemInstruction;
    const openAiUserContent = hasImage
      ? [
          { type: 'text', text: params.prompt },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${params.imageBase64}` } },
        ]
      : params.prompt;

    const isOpenRouter = routing.providerType === 'openrouter';
    const isReasoningModel = /^(o1|o3|o4|deepseek-reasoner)/i.test(cleanModelId);

    const sendOpenAi = async (opts: {
      withJsonFormat: boolean;
      withTemp: boolean;
      withTools?: boolean;
      disableReasoning?: boolean;
      maxRetriesOverride?: number;
    }) => {
      const payload: Record<string, unknown> = {
        model: cleanModelId,
        messages: [
          ...(sysPrompt ? [{ role: 'system', content: sysPrompt }] : []),
          { role: 'user', content: openAiUserContent },
        ],
      };
      if (opts.withTemp) payload.temperature = 0.2;
      if (params.maxOutputTokens) payload.max_tokens = params.maxOutputTokens;
      if (opts.withJsonFormat && params.expectJson) {
        payload.response_format = { type: 'json_object' };
      }
      if (opts.withTools && Array.isArray(params.tools) && params.tools.length > 0) {
        payload.tools = params.tools;
        if (params.toolChoice !== undefined) {
          payload.tool_choice = params.toolChoice;
        }
      }
      if (isOpenRouter && opts.disableReasoning) {
        payload.reasoning = { enabled: false };
      }
      return fetchWithBoundedRetry(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(routing.providerType === 'ollama'
              ? buildOllamaAuthHeaders(provider.apiKey)
              : { Authorization: `Bearer ${provider.apiKey?.trim() || ''}` }),
            ...(isOpenRouter
              ? { 'HTTP-Referer': 'https://ah-trading.app', 'X-Title': 'AH TRADING' }
              : {}),
          },
          body: JSON.stringify(payload),
        },
        {
          timeoutMs,
          maxRetries: opts.maxRetriesOverride ?? params.maxRetries ?? 2,
          retryDelayMs: params.retryDelayMs,
          onRetry: params.onRetry,
          signal: params.signal,
        }
      );
    };

    // For OpenRouter, disable reasoning by default on JSON/probe requests so free reasoning models
    // don't consume 100% of max_tokens on hidden reasoning and return content: null.
    const preferDisableReasoning = isOpenRouter && Boolean(params.expectJson || params.disableThinking);
    const preferJsonFormat = Boolean(params.expectJson) && !(isOpenRouter && cleanModelId === 'openrouter/free');
    const preferTools = Array.isArray(params.tools) && params.tools.length > 0;

    let { response, attempts, retryCount } = await sendOpenAi({
      withJsonFormat: preferJsonFormat,
      withTemp: !isReasoningModel,
      withTools: preferTools,
      disableReasoning: preferDisableReasoning,
    });

    if (!response.ok && response.status === 400) {
      const errText = await response.clone().text().catch(() => '');
      if (/response_format|temperature|json_object|reasoning|tools|tool_choice/i.test(errText)) {
        const retryRes = await sendOpenAi({
          withJsonFormat: preferJsonFormat && !/response_format|json_object/i.test(errText),
          withTemp: !isReasoningModel && !/temperature/i.test(errText),
          withTools: preferTools && !/tools|tool_choice/i.test(errText),
          disableReasoning: preferDisableReasoning && !/reasoning/i.test(errText),
          maxRetriesOverride: 0,
        });
        response = retryRes.response;
        attempts += retryRes.attempts;
        retryCount = attempts - 1;
      }
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      const retryAfterHeaderMs = parseRetryAfterDurationMs(response.headers.get('retry-after'));
      const err = classifyUpstreamHttpError({
        httpStatus: response.status,
        rawBody: errBody,
        engineName: provider.name,
        modelId: cleanModelId,
        providerType: routing.providerType,
      });
      if (retryAfterHeaderMs !== null) err.retryAfterMs = retryAfterHeaderMs;
      else {
        const parsedInline = parseRetryAfterDurationMs(err.message);
        if (parsedInline !== null) err.retryAfterMs = parsedInline;
      }
      err.attempts = attempts;
      err.retryCount = retryCount;
      throw err;
    }

    const rawBodyText = await response.text();
    let parsedJson: OpenAiCompatRawResponse;
    try {
      parsedJson = JSON.parse(rawBodyText) as OpenAiCompatRawResponse;
    } catch {
      throw new AiProviderError({
        message: `"${provider.name}" (${cleanModelId}) returned non-JSON HTTP ${response.status} body: ${sanitizeAiSecretText(rawBodyText).slice(0, 220)}`,
        statusCode: response.status,
        upstreamStatus: response.status,
        aiCategory: 'INVALID_RESPONSE',
        providerName: provider.name,
        modelId: cleanModelId,
        attempts,
        retryCount,
      });
    }

    let extracted = extractOpenAiCompatiblePayload(parsedJson, Boolean(params.expectJson));

    // Inline error inside HTTP 200 payload (common on OpenRouter when an upstream free provider fails)
    if (extracted.inlineError) {
      const inlineStatus = Number(extracted.inlineError.code);
      const effectiveStatus =
        Number.isFinite(inlineStatus) && inlineStatus >= 400 && inlineStatus < 600
          ? inlineStatus
          : response.status;
      const isRate = inlineStatus === 429 || /rate limit|quota/i.test(extracted.inlineError.message);
      throw new AiProviderError({
        message: `"${provider.name}" (${cleanModelId}${extracted.selectedModel ? ` → ${extracted.selectedModel}` : ''}) upstream error: ${extracted.inlineError.message}`,
        statusCode: effectiveStatus,
        upstreamStatus: effectiveStatus,
        aiCategory: isRate ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE',
        providerName: provider.name,
        modelId: cleanModelId,
        selectedModel: extracted.selectedModel,
        upstreamProvider: extracted.upstreamProvider,
        finishReason: extracted.finishReason,
        responseDiagnostic: extracted.diagnosticSummary,
        attempts,
        retryCount,
      });
    }

    // Controlled single retry when HTTP 200 returns an empty usable payload
    if (!extracted.text && !extracted.refusal) {
      await sleep(900);
      const retryAttempt = await sendOpenAi({
        withJsonFormat: false,
        withTemp: !isReasoningModel,
        disableReasoning: isOpenRouter,
        maxRetriesOverride: 0,
      });
      attempts += retryAttempt.attempts;
      retryCount = attempts - 1;
      if (retryAttempt.response.ok) {
        const retryBody = await retryAttempt.response.text();
        try {
          const retryParsed = JSON.parse(retryBody) as OpenAiCompatRawResponse;
          const retryExtracted = extractOpenAiCompatiblePayload(retryParsed, Boolean(params.expectJson));
          if (retryExtracted.inlineError) {
            extracted = retryExtracted;
          } else if (retryExtracted.text || retryExtracted.refusal) {
            parsedJson = retryParsed;
            extracted = retryExtracted;
            response = retryAttempt.response;
          } else {
            extracted = retryExtracted;
            response = retryAttempt.response;
          }
        } catch {
          // preserve original empty diagnosis
        }
      } else {
        const retryErrBody = await retryAttempt.response.text().catch(() => '');
        const retryErr = classifyUpstreamHttpError({
          httpStatus: retryAttempt.response.status,
          rawBody: retryErrBody,
          engineName: provider.name,
          modelId: cleanModelId,
          providerType: routing.providerType,
        });
        retryErr.attempts = attempts;
        retryErr.retryCount = retryCount;
        throw retryErr;
      }
    }

    const latencyMs = Date.now() - startedAt;

    if (extracted.inlineError) {
      const inlineStatus = Number(extracted.inlineError.code);
      const effectiveStatus =
        Number.isFinite(inlineStatus) && inlineStatus >= 400 && inlineStatus < 600
          ? inlineStatus
          : response.status;
      throw new AiProviderError({
        message: `"${provider.name}" (${cleanModelId}${extracted.selectedModel ? ` → ${extracted.selectedModel}` : ''}) upstream error: ${extracted.inlineError.message}`,
        statusCode: effectiveStatus,
        upstreamStatus: effectiveStatus,
        aiCategory: inlineStatus === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE',
        providerName: provider.name,
        modelId: cleanModelId,
        selectedModel: extracted.selectedModel,
        upstreamProvider: extracted.upstreamProvider,
        finishReason: extracted.finishReason,
        responseDiagnostic: extracted.diagnosticSummary,
        attempts,
        retryCount,
      });
    }

    if (!extracted.text) {
      const routeLabel = extracted.selectedModel
        ? `${cleanModelId} → ${extracted.selectedModel}${extracted.upstreamProvider ? ` via ${extracted.upstreamProvider}` : ''}`
        : cleanModelId;
      const reasonDetail = extracted.refusal
        ? `Model refused request: ${extracted.refusal.slice(0, 180)}`
        : extracted.reasoningTokens > 0 && extracted.finishReason === 'length'
        ? `Model exhausted token budget on hidden reasoning (${extracted.reasoningTokens}/${extracted.completionTokens} tokens, finish_reason: length) and returned empty content.`
        : `HTTP ${response.status} returned empty content (${extracted.diagnosticSummary}).`;

      throw new AiProviderError({
        message: `"${provider.name}" (${routeLabel}) empty response: ${reasonDetail}`,
        statusCode: response.status, // Preserve real upstream HTTP status (e.g. 200), NEVER fake 502!
        upstreamStatus: response.status,
        aiCategory: 'EMPTY_RESPONSE',
        providerName: provider.name,
        modelId: cleanModelId,
        selectedModel: extracted.selectedModel,
        upstreamProvider: extracted.upstreamProvider,
        finishReason: extracted.finishReason,
        responseDiagnostic: extracted.diagnosticSummary,
        guidance: isOpenRouter && cleanModelId === 'openrouter/free'
          ? 'Select a specific non-reasoning OpenRouter model or enable an authorized backup model in AI Selections.'
          : 'Check model availability or enable an authorized backup model in AI Selections.',
        attempts,
        retryCount,
      });
    }

    return {
      text: extracted.text,
      httpStatus: response.status,
      latencyMs,
      effectiveProtocol: routing.protocol,
      providerType: routing.providerType,
      modelId: cleanModelId,
      resolvedModel: extracted.selectedModel,
      upstreamProvider: extracted.upstreamProvider,
      finishReason: extracted.finishReason,
      usage: parsedJson.usage || null,
      endpointHost,
      attempts,
      retryCount,
    };
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    const retryCountMeta = typeof (err as { retryCount?: number })?.retryCount === 'number' ? (err as { retryCount: number }).retryCount : 0;
    const attemptsMeta = typeof (err as { attempts?: number })?.attempts === 'number' ? (err as { attempts: number }).attempts : retryCountMeta + 1;
    const isCancelled = Boolean(params.signal?.aborted) || (err instanceof Error && err.name === 'AbortError' && /cancelled|canceled/i.test(err.message));
    if (isCancelled) {
      throw new AiProviderError({
        message: `AI request cancelled for "${provider.name}" (${cleanModelId}).`,
        statusCode: 499,
        aiCategory: 'NETWORK_ERROR',
        providerName: provider.name,
        modelId: cleanModelId,
        guidance: 'Analysis was cancelled before completion.',
        attempts: attemptsMeta,
        retryCount: retryCountMeta,
      });
    }
    const isTimeout =
      (err as { errorSource?: string })?.errorSource === 'APP_TIMEOUT' ||
      (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|timed out/i.test(err.message)));
    throw new AiProviderError({
      message: isTimeout
        ? `Request timed out after ${Math.round(timeoutMs / 1000)}s waiting for "${provider.name}" (${cleanModelId}).`
        : `Network error reaching "${provider.name}": ${err instanceof Error ? err.message : String(err)}`,
      statusCode: isTimeout ? 504 : 503,
      aiCategory: 'NETWORK_ERROR',
      providerName: provider.name,
      modelId: cleanModelId,
      guidance: isTimeout
        ? 'AH IDE request timeout exceeded. Increase Request/Coding Task Timeout in IDE Request Monitor settings or enable Streaming.'
        : `Check network connectivity, base URL, or retry ${DEFAULT_PRIMARY_GEMINI_MODEL}.`,
      attempts: attemptsMeta,
      retryCount: retryCountMeta,
      errorSource: isTimeout ? 'APP_TIMEOUT' : 'NETWORK',
    });
  }
}

export async function streamProviderText(
  provider: ProviderRequestConfig,
  params: ProviderGenerationParams,
  onChunk: (delta: string, accumulated: string) => void
): Promise<ProviderGenerationResult> {
  const startedAt = Date.now();
  const timeoutMs = params.timeoutMs ?? 180_000;
  const idleTimeoutMs = params.idleTimeoutMs ?? Math.min(timeoutMs, 120_000);
  const connectionTimeoutMs = params.connectionTimeoutMs ?? Math.min(timeoutMs, 45_000);
  const routing = normalizeProviderType({
    providerType: provider.providerType,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelId: provider.modelId,
    apiKey: provider.apiKey,
  });
  const cleanModelId = stripModelsPrefix(provider.modelId);
  if (!cleanModelId) {
    return generateProviderText(provider, params);
  }
  if (isNonTextGenerationModel(cleanModelId)) {
    throw new AiProviderError({
      message: `Model "${cleanModelId}" on "${provider.name}" is a non-text/image/audio/embedding model and cannot be used for streaming text/JSON trading analysis.`,
      statusCode: 400,
      aiCategory: 'MODEL_UNAVAILABLE',
      providerName: provider.name,
      modelId: cleanModelId,
    });
  }

  params.onProgress?.({ chunksReceived: 0, charsReceived: 0, reasoningChars: 0, stage: 'CONNECTING' });

  // Fallback to non-streaming for Anthropic (marked explicitly as non-stream fallback)
  if (routing.protocol === 'anthropic') {
    params.onProgress?.({ chunksReceived: 0, charsReceived: 0, reasoningChars: 0, stage: 'NON_STREAM_FALLBACK' });
    const res = await generateProviderText(provider, params);
    if (res.text) onChunk(res.text, res.text);
    return { ...res, streamed: false };
  }

  const hasImage = Boolean(params.imageBase64 && params.imageBase64.length > 20);
  const mime = params.imageMimeType || 'image/jpeg';
  const { signal, cleanup, resetTimer, didTimeout } = buildCombinedSignal(
    Math.max(connectionTimeoutMs, idleTimeoutMs),
    params.signal,
    `Connection/first-token timeout after ${Math.round(Math.max(connectionTimeoutMs, idleTimeoutMs) / 1000)}s waiting for "${provider.name}" (${cleanModelId}).`
  );
  let totalChunksReceived = 0;
  let totalCharsReceived = 0;
  let totalReasoningChars = 0;
  const hardDeadlineAt = startedAt + timeoutMs;

  try {
    let response: Response;
    let endpointHost: string;

    if (routing.protocol === 'gemini') {
      const base = buildGeminiApiBase(provider.baseUrl || '');
      endpointHost = new URL(base).host;

      // Stream official Google Gemini calls through @google/genai SDK ai.models.generateContentStream
      if (isOfficialGeminiBaseUrl(base)) {
        const ai = new GoogleGenAI({
          apiKey: provider.apiKey.trim(),
          httpOptions: {
            timeout: timeoutMs,
            retryOptions: { attempts: 1 },
            headers: { 'User-Agent': 'aistudio-build' },
          },
        });
        const contents = hasImage
          ? [
              { inlineData: { mimeType: mime, data: params.imageBase64! } },
              { text: params.prompt },
            ]
          : params.prompt;
        const config: Record<string, unknown> = {};
        if (params.systemInstruction) config.systemInstruction = params.systemInstruction;
        const safeStreamMaxTokens = resolveGeminiMaxOutputTokens(cleanModelId, params.maxOutputTokens);
        if (safeStreamMaxTokens) config.maxOutputTokens = safeStreamMaxTokens;
        const streamThinkingConfig = buildSafeGeminiThinkingConfig(
          cleanModelId,
          params.thinkingLevel,
          params.disableThinking
        );
        if (streamThinkingConfig) config.thinkingConfig = streamThinkingConfig;
        if (params.expectJson) {
          config.responseMimeType = 'application/json';
          if (params.responseSchema) config.responseSchema = params.responseSchema;
        }
        // Prevent Gemini models from attempting undeclared native function calls during streaming
        config.toolConfig = { functionCallingConfig: { mode: 'NONE' } };

        try {
          const streamResult = await ai.models.generateContentStream({
            model: cleanModelId,
            contents,
            config,
          });
          let accumulated = '';
          let lastFinishReason: string | undefined;
          let lastFinishMessage: string | undefined;
          let lastUsage: Record<string, unknown> | undefined;
          let lastPromptFeedback: Record<string, unknown> | undefined;
          let sawAnyCandidate = false;
          const collectedParts: Array<Record<string, unknown>> = [];
          const collectedFunctionCalls: Array<Record<string, unknown>> = [];
          for await (const chunk of streamResult) {
            if (params.signal?.aborted) {
              throw new AiProviderError({
                message: `AI streaming analysis cancelled for "${provider.name}" (${cleanModelId}).`,
                statusCode: 499,
                aiCategory: 'NETWORK_ERROR',
                providerName: provider.name,
                modelId: cleanModelId,
              });
            }
            const cObj = chunk as {
              text?: string;
              functionCalls?: Array<Record<string, unknown>>;
              candidates?: Array<{
                finishReason?: string;
                finishMessage?: string;
                content?: { parts?: Array<Record<string, unknown>> };
              }>;
              promptFeedback?: Record<string, unknown>;
              usageMetadata?: Record<string, unknown>;
            };
            let chunkText = '';
            if (Array.isArray(cObj.candidates) && cObj.candidates.length > 0) {
              sawAnyCandidate = true;
              const c0 = cObj.candidates[0];
              if (c0.finishReason) lastFinishReason = String(c0.finishReason);
              if (typeof c0.finishMessage === 'string' && c0.finishMessage.trim()) {
                lastFinishMessage = c0.finishMessage.trim();
              }
              if (Array.isArray(c0.content?.parts)) {
                collectedParts.push(...c0.content.parts);
                chunkText = c0.content.parts
                  .filter((p) => typeof p?.text === 'string' && !p.thought)
                  .map((p) => p.text as string)
                  .join('');
              }
            }
            if (Array.isArray(cObj.functionCalls) && cObj.functionCalls.length > 0) {
              collectedFunctionCalls.push(...cObj.functionCalls);
            }
            if (cObj.promptFeedback) lastPromptFeedback = cObj.promptFeedback;
            if (cObj.usageMetadata) lastUsage = cObj.usageMetadata;
            if (chunkText) {
              totalChunksReceived += 1;
              totalCharsReceived += chunkText.length;
              accumulated += chunkText;
              const remainingMs = Math.max(5_000, hardDeadlineAt - Date.now());
              resetTimer(
                Math.min(idleTimeoutMs, remainingMs),
                remainingMs <= idleTimeoutMs
                  ? `Request timed out after ${Math.round(timeoutMs / 1000)}s waiting for "${provider.name}" (${cleanModelId}).`
                  : `No response chunk for ${Math.round(idleTimeoutMs / 1000)}s from "${provider.name}" (${cleanModelId}).`
              );
              params.onProgress?.({
                chunksReceived: totalChunksReceived,
                charsReceived: totalCharsReceived,
                reasoningChars: totalReasoningChars,
                stage: 'STREAMING',
              });
              onChunk(chunkText, accumulated);
            }
          }
          const inspected = inspectGeminiResponsePayload(
            {
              text: accumulated.trim(),
              functionCalls: collectedFunctionCalls,
              candidates: sawAnyCandidate
                ? [
                    {
                      finishReason: lastFinishReason,
                      ...(lastFinishMessage ? { finishMessage: lastFinishMessage } : {}),
                      content: { parts: collectedParts },
                    },
                  ]
                : [],
              promptFeedback: lastPromptFeedback,
              usageMetadata: lastUsage,
            },
            cleanModelId,
            provider.name,
            { httpStatus: 200, attempts: 1, retryCount: 0, streamed: true }
          );
          return {
            text: inspected.text,
            httpStatus: 200,
            latencyMs: Date.now() - startedAt,
            effectiveProtocol: routing.protocol,
            providerType: routing.providerType,
            modelId: cleanModelId,
            finishReason: inspected.finishReason,
            usage: inspected.usage,
            endpointHost,
            attempts: 1,
            retryCount: 0,
            streamed: true,
          };
        } catch (sdkErr) {
          if (sdkErr instanceof AiProviderError) throw sdkErr;
          const status = extractSdkHttpStatus(sdkErr);
          const rawMsg = sdkErr instanceof Error ? sdkErr.message : String(sdkErr);
          const retryAfterMeta = extractSdkRetryAfterMs(sdkErr) ?? undefined;
          const err = classifyUpstreamHttpError({
            httpStatus: status,
            rawBody: rawMsg,
            engineName: provider.name,
            modelId: cleanModelId,
            providerType: routing.providerType,
          });
          if (retryAfterMeta && !err.retryAfterMs) err.retryAfterMs = retryAfterMeta;
          throw err;
        }
      }

      const endpoint = `${base}/models/${encodeURIComponent(cleanModelId)}:streamGenerateContent?alt=sse`;
      const parts: Array<Record<string, unknown>> = [];
      if (hasImage) parts.push({ inlineData: { mimeType: mime, data: params.imageBase64! } });
      parts.push({ text: params.prompt });

      const generationConfig: Record<string, unknown> = {};
      const safeRestStreamMaxTokens = resolveGeminiMaxOutputTokens(cleanModelId, params.maxOutputTokens);
      if (safeRestStreamMaxTokens) generationConfig.maxOutputTokens = safeRestStreamMaxTokens;
      if (params.expectJson) {
        generationConfig.responseMimeType = 'application/json';
        if (params.responseSchema) generationConfig.responseSchema = params.responseSchema;
      }
      const restStreamThinkingConfig = buildSafeGeminiThinkingConfig(
        cleanModelId,
        params.thinkingLevel,
        params.disableThinking
      );
      if (restStreamThinkingConfig) {
        generationConfig.thinkingConfig = restStreamThinkingConfig;
      }

      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': provider.apiKey.trim(),
          'User-Agent': 'aistudio-build',
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          ...(params.systemInstruction
            ? { systemInstruction: { parts: [{ text: params.systemInstruction }] } }
            : {}),
          ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
          toolConfig: { functionCallingConfig: { mode: 'NONE' } },
        }),
        signal,
      });
    } else if (isNativeOllamaBaseUrl(provider.baseUrl || '', routing.providerType)) {
      const rootUrl = buildOllamaRootUrl(provider.baseUrl || 'http://127.0.0.1:11434');
      endpointHost = new URL(rootUrl).host;
      const endpoint = `${rootUrl}/api/chat`;
      const schemaDirective = params.expectJson ? formatJsonSchemaDirective(params.responseSchema) : '';
      const sysPrompt = params.expectJson
        ? `${params.systemInstruction}\n\n${schemaDirective}`
        : params.systemInstruction;
      const messages: Array<Record<string, unknown>> = [
        ...(sysPrompt ? [{ role: 'system', content: sysPrompt }] : []),
        {
          role: 'user',
          content: params.prompt,
          ...(hasImage ? { images: [params.imageBase64] } : {}),
        },
      ];
      const payload: Record<string, unknown> = {
        model: cleanModelId,
        messages,
        stream: true,
        options: {
          temperature: 0.2,
          ...(params.maxOutputTokens ? { num_predict: params.maxOutputTokens } : {}),
        },
      };
      if (params.expectJson) payload.format = 'json';
      if (params.disableThinking) payload.think = false;

      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...buildOllamaAuthHeaders(provider.apiKey),
        },
        body: JSON.stringify(payload),
        signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        if (response.status === 400 && /stream|think|format/i.test(errBody)) {
          cleanup();
          const fallback = await generateProviderText(provider, params);
          if (fallback.text) onChunk(fallback.text, fallback.text);
          return { ...fallback, streamed: false };
        }
        throw classifyUpstreamHttpError({
          httpStatus: response.status,
          rawBody: errBody,
          engineName: provider.name,
          modelId: cleanModelId,
          providerType: 'ollama',
        });
      }

      if (!response.body) {
        cleanup();
        const fallback = await generateProviderText(provider, params);
        if (fallback.text) onChunk(fallback.text, fallback.text);
        return { ...fallback, streamed: false };
      }

      const ndReader = response.body.getReader();
      const ndDecoder = new TextDecoder();
      let ndBuffer = '';
      let ndAccumulated = '';
      let ndError: string | undefined;

      while (true) {
        const { value, done } = await ndReader.read();
        if (done) break;
        ndBuffer += ndDecoder.decode(value, { stream: true });
        const ndLines = ndBuffer.split(/\r?\n/);
        ndBuffer = ndLines.pop() || '';
        for (const rawLine of ndLines) {
          const line = rawLine.trim();
          if (!line) continue;
          try {
            const obj = JSON.parse(line) as {
              message?: { content?: string };
              response?: string;
              error?: string;
              done?: boolean;
            };
            if (obj.error) {
              ndError = sanitizeAiSecretText(obj.error);
              continue;
            }
            const delta = typeof obj.message?.content === 'string'
              ? obj.message.content
              : typeof obj.response === 'string'
              ? obj.response
              : '';
            if (delta) {
              ndAccumulated += delta;
              onChunk(delta, ndAccumulated);
            }
          } catch {
            // Ignore partial NDJSON line fragment
          }
        }
      }

      if (ndBuffer.trim()) {
        try {
          const obj = JSON.parse(ndBuffer.trim()) as {
            message?: { content?: string };
            response?: string;
            error?: string;
          };
          if (obj.error) ndError = sanitizeAiSecretText(obj.error);
          const tail = typeof obj.message?.content === 'string'
            ? obj.message.content
            : typeof obj.response === 'string'
            ? obj.response
            : '';
          if (tail) {
            ndAccumulated += tail;
            onChunk(tail, ndAccumulated);
          }
        } catch {
          // Ignore incomplete trailing buffer
        }
      }

      if (ndError && !ndAccumulated.trim()) {
        throw new AiProviderError({
          message: `"${provider.name}" (${cleanModelId}) Ollama streaming error: ${ndError}`,
          statusCode: 502,
          upstreamStatus: 502,
          aiCategory: 'PROVIDER_UNAVAILABLE',
          providerName: provider.name,
          modelId: cleanModelId,
          attempts: 1,
          retryCount: 0,
        });
      }

      const finalText = ndAccumulated.trim();
      if (!finalText) {
        cleanup();
        const fallback = await generateProviderText(provider, { ...params, disableThinking: true });
        if (fallback.text) onChunk(fallback.text, fallback.text);
        return { ...fallback, streamed: false };
      }

      return {
        text: finalText,
        httpStatus: response.status,
        latencyMs: Date.now() - startedAt,
        effectiveProtocol: 'openai',
        providerType: 'ollama',
        modelId: cleanModelId,
        endpointHost,
        attempts: 1,
        retryCount: 0,
        streamed: true,
      };
    } else {
      const base = buildOpenAiApiBase(provider.baseUrl || '', routing.providerType);
      endpointHost = new URL(base).host;
      const endpoint = `${base}/chat/completions`;
      const schemaDirective = params.expectJson ? formatJsonSchemaDirective(params.responseSchema) : '';
      const sysPrompt = params.expectJson
        ? `${params.systemInstruction}\n\n${schemaDirective}`
        : params.systemInstruction;
      const openAiUserContent = hasImage
        ? [
            { type: 'text', text: params.prompt },
            { type: 'image_url', image_url: { url: `data:${mime};base64,${params.imageBase64}` } },
          ]
        : params.prompt;
      const isOpenRouterStream = routing.providerType === 'openrouter';
      const isReasoningModel = /^(o1|o3|o4|deepseek-reasoner)/i.test(cleanModelId);
      const payload: Record<string, unknown> = {
        model: cleanModelId,
        stream: true,
        messages: [
          ...(sysPrompt ? [{ role: 'system', content: sysPrompt }] : []),
          { role: 'user', content: openAiUserContent },
        ],
      };
      if (!isReasoningModel) payload.temperature = 0.2;
      if (params.maxOutputTokens) payload.max_tokens = params.maxOutputTokens;
      if (params.expectJson && !(isOpenRouterStream && cleanModelId === 'openrouter/free')) {
        payload.response_format = { type: 'json_object' };
      }
      if (Array.isArray(params.tools) && params.tools.length > 0) {
        payload.tools = params.tools;
        if (params.toolChoice !== undefined) {
          payload.tool_choice = params.toolChoice;
        }
      }
      if (isOpenRouterStream && (params.expectJson || params.disableThinking)) {
        payload.reasoning = { enabled: false };
      }

      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(routing.providerType === 'ollama'
            ? buildOllamaAuthHeaders(provider.apiKey)
            : { Authorization: `Bearer ${provider.apiKey?.trim() || ''}` }),
          ...(isOpenRouterStream
            ? { 'HTTP-Referer': 'https://ah-trading.app', 'X-Title': 'AH TRADING' }
            : {}),
        },
        body: JSON.stringify(payload),
        signal,
      });
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      // Graceful non-streaming retry if endpoint rejects stream/schema/thinking parameters (400)
      if (response.status === 400 && /stream|sse|thinking|responseSchema|response_format|temperature/i.test(errBody)) {
        cleanup();
        const fallback = await generateProviderText(provider, params);
        if (fallback.text) onChunk(fallback.text, fallback.text);
        return { ...fallback, streamed: false };
      }
      throw classifyUpstreamHttpError({
        httpStatus: response.status,
        rawBody: errBody,
        engineName: provider.name,
        modelId: cleanModelId,
        providerType: routing.providerType,
      });
    }

    const contentType = response.headers.get('content-type') || '';
    if (!response.body || !contentType.includes('text/event-stream')) {
      const textBody = await response.text();
      if (routing.protocol === 'gemini') {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(textBody);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === 'object') {
          const inspected = inspectGeminiResponsePayload(parsed, cleanModelId, provider.name, {
            httpStatus: response.status,
            attempts: 1,
            retryCount: 0,
            streamed: false,
          });
          onChunk(inspected.text, inspected.text);
          return {
            text: inspected.text,
            httpStatus: response.status,
            latencyMs: Date.now() - startedAt,
            effectiveProtocol: routing.protocol,
            providerType: routing.providerType,
            modelId: cleanModelId,
            finishReason: inspected.finishReason,
            usage: inspected.usage,
            endpointHost,
            attempts: 1,
            retryCount: 0,
            streamed: false,
          };
        }
      }
      cleanup();
      const fallback = await generateProviderText(provider, params);
      if (fallback.text) onChunk(fallback.text, fallback.text);
      return { ...fallback, streamed: false };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';
    let fallbackAll = '';

    let streamSelectedModel: string | undefined;
    let streamUpstreamProvider: string | undefined;
    let streamFinishReason: string | undefined;
    let streamFinishMessage: string | undefined;
    let streamInlineError: string | undefined;
    let streamInlineCode: number | undefined;
    let streamReasoningChars = 0;
    let geminiSawCandidate = false;
    let geminiPromptFeedback: Record<string, unknown> | undefined;
    let geminiUsage: Record<string, unknown> | undefined;
    const geminiParts: Array<Record<string, unknown>> = [];

    while (true) {
      if (Date.now() > hardDeadlineAt) {
        const deadlineErr = new Error(
          `Request timed out after ${Math.round(timeoutMs / 1000)}s waiting for "${provider.name}" (${cleanModelId}).`
        );
        deadlineErr.name = 'TimeoutError';
        throw deadlineErr;
      }
      const { value, done } = await reader.read();
      if (done) break;
      // Reset idle timeout on ANY received byte (keeps alive during reasoning or slow SSE heartbeats)
      const remainingMs = Math.max(5_000, hardDeadlineAt - Date.now());
      resetTimer(
        Math.min(idleTimeoutMs, remainingMs),
        remainingMs <= idleTimeoutMs
          ? `Request timed out after ${Math.round(timeoutMs / 1000)}s waiting for "${provider.name}" (${cleanModelId}).`
          : `No response chunk for ${Math.round(idleTimeoutMs / 1000)}s from "${provider.name}" (${cleanModelId}).`
      );
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') continue;
        try {
          const obj = JSON.parse(dataStr) as {
            model?: string;
            provider?: string;
            error?: { message?: string; code?: number | string } | string;
            promptFeedback?: Record<string, unknown>;
            usageMetadata?: Record<string, unknown>;
            candidates?: Array<{
              finishReason?: string;
              finishMessage?: string;
              content?: { parts?: Array<{ text?: string; thought?: boolean; functionCall?: Record<string, unknown> }> };
            }>;
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string | Array<{ text?: string }> | null;
                reasoning?: string | null;
                reasoning_content?: string | null;
                tool_calls?: Array<{ function?: { arguments?: string } }>;
              };
            }>;
          };
          if (obj.model && !streamSelectedModel) streamSelectedModel = obj.model;
          if (obj.provider && !streamUpstreamProvider) streamUpstreamProvider = obj.provider;
          if (obj.error) {
            streamInlineError = sanitizeAiSecretText(
              typeof obj.error === 'string' ? obj.error : obj.error.message || JSON.stringify(obj.error)
            );
            const c = typeof obj.error === 'object' ? Number(obj.error.code) : NaN;
            if (Number.isFinite(c) && c >= 400 && c < 600) streamInlineCode = c;
            continue;
          }
          let delta = '';
          if (routing.protocol === 'gemini') {
            if (obj.promptFeedback) geminiPromptFeedback = obj.promptFeedback;
            if (obj.usageMetadata) geminiUsage = obj.usageMetadata;
            const c0 = obj.candidates?.[0];
            if (c0) {
              geminiSawCandidate = true;
              if (c0.finishReason) streamFinishReason = String(c0.finishReason);
              if (typeof c0.finishMessage === 'string' && c0.finishMessage.trim()) {
                streamFinishMessage = c0.finishMessage.trim();
              }
              const parts = Array.isArray(c0.content?.parts) ? c0.content.parts : [];
              geminiParts.push(...parts);
              delta = parts
                .filter((p) => typeof p.text === 'string' && !p.thought)
                .map((p) => p.text)
                .join('');
            }
          } else {
            const ch = obj.choices?.[0];
            if (ch?.finish_reason) streamFinishReason = ch.finish_reason;
            const d = ch?.delta;
            if (typeof d?.reasoning === 'string') {
              streamReasoningChars += d.reasoning.length;
              totalReasoningChars = streamReasoningChars;
            }
            if (typeof d?.reasoning_content === 'string') {
              streamReasoningChars += d.reasoning_content.length;
              totalReasoningChars = streamReasoningChars;
            }
            if (Array.isArray(d?.content)) {
              delta = d.content.map((part) => part?.text || '').join('');
            } else if (typeof d?.content === 'string') {
              delta = d.content;
            } else if (Array.isArray(d?.tool_calls)) {
              delta = d.tool_calls.map((tc) => tc?.function?.arguments || '').join('');
            }
          }
          if (delta) {
            totalChunksReceived += 1;
            totalCharsReceived += delta.length;
            accumulated += delta;
            params.onProgress?.({
              chunksReceived: totalChunksReceived,
              charsReceived: totalCharsReceived,
              reasoningChars: totalReasoningChars,
              stage: 'STREAMING',
            });
            onChunk(delta, accumulated);
          } else if (streamReasoningChars > 0) {
            params.onProgress?.({
              chunksReceived: totalChunksReceived,
              charsReceived: totalCharsReceived,
              reasoningChars: totalReasoningChars,
              stage: 'STREAMING',
            });
          }
        } catch {
          // ignore partial/non-JSON SSE heartbeat lines
        }
      }
    }

    if (streamInlineError && !accumulated.trim()) {
      const effectiveStatus = streamInlineCode || response.status;
      throw new AiProviderError({
        message: `"${provider.name}" (${cleanModelId}${streamSelectedModel ? ` → ${streamSelectedModel}` : ''}) streaming error: ${streamInlineError}`,
        statusCode: effectiveStatus,
        upstreamStatus: effectiveStatus,
        aiCategory: streamInlineCode === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE',
        providerName: provider.name,
        modelId: cleanModelId,
        selectedModel: streamSelectedModel,
        upstreamProvider: streamUpstreamProvider,
        finishReason: streamFinishReason,
        attempts: 1,
        retryCount: 0,
      });
    }

    if (routing.protocol === 'gemini') {
      const inspected = inspectGeminiResponsePayload(
        {
          text: accumulated.trim(),
          candidates: geminiSawCandidate
            ? [
                {
                  finishReason: streamFinishReason,
                  ...(streamFinishMessage ? { finishMessage: streamFinishMessage } : {}),
                  content: { parts: geminiParts },
                },
              ]
            : [],
          promptFeedback: geminiPromptFeedback,
          usageMetadata: geminiUsage,
        },
        cleanModelId,
        provider.name,
        { httpStatus: response.status, attempts: 1, retryCount: 0, streamed: true }
      );
      return {
        text: inspected.text,
        httpStatus: response.status,
        latencyMs: Date.now() - startedAt,
        effectiveProtocol: routing.protocol,
        providerType: routing.providerType,
        modelId: cleanModelId,
        finishReason: inspected.finishReason,
        usage: inspected.usage,
        endpointHost,
        attempts: 1,
        retryCount: 0,
        streamed: true,
      };
    }

    const finalText = (accumulated || fallbackAll).trim();
    if (!finalText) {
      // Controlled non-streaming retry once (disabling reasoning & response_format for OpenRouter)
      cleanup();
      const nonStreamFallback = await generateProviderText(provider, {
        ...params,
        disableThinking: true,
      });
      if (nonStreamFallback.text) {
        onChunk(nonStreamFallback.text, nonStreamFallback.text);
        return { ...nonStreamFallback, streamed: false };
      }
      const routeLabel = streamSelectedModel
        ? `${cleanModelId} → ${streamSelectedModel}${streamUpstreamProvider ? ` via ${streamUpstreamProvider}` : ''}`
        : cleanModelId;
      throw new AiProviderError({
        message: `"${provider.name}" (${routeLabel}) returned an empty streaming response (finish_reason: ${streamFinishReason || 'unknown'}, reasoning_chars: ${streamReasoningChars}).`,
        statusCode: response.status,
        upstreamStatus: response.status,
        aiCategory: 'EMPTY_RESPONSE',
        providerName: provider.name,
        modelId: cleanModelId,
        selectedModel: streamSelectedModel,
        upstreamProvider: streamUpstreamProvider,
        finishReason: streamFinishReason,
        attempts: 1,
        retryCount: 0,
      });
    }

    return {
      text: finalText,
      httpStatus: response.status,
      latencyMs: Date.now() - startedAt,
      effectiveProtocol: routing.protocol,
      providerType: routing.providerType,
      modelId: cleanModelId,
      resolvedModel: streamSelectedModel,
      upstreamProvider: streamUpstreamProvider,
      finishReason: streamFinishReason,
      endpointHost,
      attempts: 1,
      retryCount: 0,
      streamed: true,
    };
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    const isCancelled = Boolean(params.signal?.aborted) || (err instanceof Error && err.name === 'AbortError' && /cancelled|canceled/i.test(err.message));
    if (isCancelled) {
      throw new AiProviderError({
        message: `AI streaming analysis cancelled for "${provider.name}" (${cleanModelId}).`,
        statusCode: 499,
        aiCategory: 'NETWORK_ERROR',
        providerName: provider.name,
        modelId: cleanModelId,
      });
    }
    const isTimeout = didTimeout() || (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|timed out/i.test(err.message)));
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const interruptedAfterChunks = totalChunksReceived > 0;
    throw new AiProviderError({
      message: interruptedAfterChunks
        ? `Streaming interrupted after ${totalChunksReceived} chunks (${totalCharsReceived} chars, ${elapsedSec}s) waiting for "${provider.name}" (${cleanModelId}): ${err instanceof Error ? err.message : String(err)}`
        : isTimeout
        ? `Request timed out after ${elapsedSec}s waiting for "${provider.name}" (${cleanModelId}) [configured limit: ${Math.round(timeoutMs / 1000)}s, idle: ${Math.round(idleTimeoutMs / 1000)}s].`
        : `Streaming error reaching "${provider.name}": ${err instanceof Error ? err.message : String(err)}`,
      statusCode: interruptedAfterChunks ? 502 : isTimeout ? 504 : 503,
      aiCategory: 'NETWORK_ERROR',
      providerName: provider.name,
      modelId: cleanModelId,
      guidance: interruptedAfterChunks
        ? 'Partial output was preserved. Resume Task or retry with Streaming OFF if the upstream connection keeps dropping.'
        : isTimeout
        ? 'AH IDE timeout reached. Increase Coding Task Timeout or Model Response Timeout in Request Monitor settings, or choose a faster model.'
        : `Check provider uptime or retry ${DEFAULT_PRIMARY_GEMINI_MODEL}.`,
      errorSource: interruptedAfterChunks ? 'STREAM' : isTimeout ? 'APP_TIMEOUT' : 'NETWORK',
      receivedChunks: totalChunksReceived,
    });
  } finally {
    cleanup();
  }
}

export function formatJsonSchemaDirective(responseSchema?: Record<string, unknown>): string {
  if (!responseSchema || typeof responseSchema !== 'object') {
    return 'IMPORTANT: Return ONLY a single raw JSON object matching the requested schema. No markdown fences or prose outside JSON.';
  }
  const props =
    responseSchema.properties && typeof responseSchema.properties === 'object'
      ? (responseSchema.properties as Record<string, Record<string, unknown>>)
      : null;
  const reqList = Array.isArray(responseSchema.required)
    ? responseSchema.required.filter((k): k is string => typeof k === 'string')
    : [];

  if (!props || reqList.length === 0) {
    return 'IMPORTANT: Return ONLY a single raw JSON object matching the requested schema. No markdown fences or prose outside JSON.';
  }

  const lines = reqList.map((key) => {
    const spec = props[key];
    if (!spec) return `"${key}": required`;
    const rawType = spec.type;
    const typeLabel = Array.isArray(rawType)
      ? rawType.map((t) => String(t).toLowerCase()).join('|')
      : String(rawType || 'any').toLowerCase();
    const nullable = spec.nullable === true && !typeLabel.includes('null') ? '|null' : '';
    const enumPart = Array.isArray(spec.enum)
      ? ` (${spec.enum.map((v) => JSON.stringify(v)).join(' | ')})`
      : '';
    const nonEmptyNote = typeLabel === 'string' && !enumPart ? ' (non-empty string)' : '';
    return `"${key}": ${typeLabel}${nullable}${enumPart}${nonEmptyNote}`;
  });

  return [
    'IMPORTANT: Return ONLY a single raw JSON object (no markdown fences, no commentary outside JSON).',
    'ALL of the following keys are MANDATORY with exact snake_case names:',
    `{ ${lines.join(', ')} }`,
    'If decision is "WAIT", set entry, stop_loss, take_profit_1, take_profit_2, risk_reward explicitly to null (never omit them).',
    'If market structure or any feed is uncertain/unavailable, write an explicit "UNKNOWN" or "INSUFFICIENT_DATA" explanation string — NEVER leave required string fields empty or omitted.',
  ].join('\n');
}

export interface StrictStructuredTradePayload {
  model: string;
  symbol: string;
  timeframe: string;
  decision: 'BUY' | 'SELL' | 'WAIT';
  confidence: number;
  entry: number | null;
  stop_loss: number | null;
  take_profit_1: number | null;
  take_profit_2: number | null;
  take_profit_3?: number | null;
  risk_reward: number | null;
  market_structure: string;
  liquidity_analysis: string;
  ict_analysis: string;
  order_flow_analysis: string;
  confirmation: string;
  reason: string;
  invalidation_condition: string;
  selectedMethodology?: string;
  candleConfirmationType?: string;
  higherTimeframeBias?: string;
  entryTimeframe?: string;
  reasonForStopLoss?: string;
  evidence?: string[];
  ictReport?: Record<string, unknown>;
  brainSummary?: Record<string, unknown>;
}

export function validateStrictStructuredTradeJson(rawText: string): {
  valid: boolean;
  parsed?: StrictStructuredTradePayload;
  error?: string;
} {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Empty AI response' };
  }
  if (/```/.test(trimmed)) {
    return { valid: false, error: 'Malformed response: Markdown code fences are forbidden in structured JSON output' };
  }
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return { valid: false, error: 'Malformed response: unexpected explanatory text outside JSON object' };
  }

  let rawObj: unknown;
  try {
    rawObj = JSON.parse(trimmed);
  } catch (err) {
    return {
      valid: false,
      error: `Malformed JSON (${err instanceof Error ? err.message : 'parse failed'})`,
    };
  }
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    return { valid: false, error: 'AI response is not a JSON object' };
  }

  const obj = rawObj as Record<string, unknown>;
  const reqStrings = [
    'model',
    'symbol',
    'timeframe',
    'market_structure',
    'liquidity_analysis',
    'ict_analysis',
    'order_flow_analysis',
    'confirmation',
    'reason',
    'invalidation_condition',
  ] as const;

  for (const field of reqStrings) {
    const val = obj[field];
    if (typeof val !== 'string' || !val.trim()) {
      return { valid: false, error: `Missing or empty required string field "${field}"` };
    }
  }

  if (obj.decision !== 'BUY' && obj.decision !== 'SELL' && obj.decision !== 'WAIT') {
    return { valid: false, error: `Invalid "decision" value: expected BUY | SELL | WAIT` };
  }

  if (typeof obj.confidence !== 'number' || !Number.isFinite(obj.confidence) || obj.confidence < 0 || obj.confidence > 100) {
    return { valid: false, error: `Invalid "confidence" field: expected finite number 0..100` };
  }

  const nullableNumberFields = [
    'entry',
    'stop_loss',
    'take_profit_1',
    'take_profit_2',
    'risk_reward',
  ] as const;

  for (const field of nullableNumberFields) {
    if (!(field in obj)) {
      return { valid: false, error: `Missing required nullable field "${field}"` };
    }
    const val = obj[field];
    if (val !== null && (typeof val !== 'number' || !Number.isFinite(val))) {
      return { valid: false, error: `Invalid "${field}" type: expected number or null` };
    }
    if ((obj.decision === 'BUY' || obj.decision === 'SELL') && (val === null || val <= 0)) {
      return { valid: false, error: `Actionable ${obj.decision} signal requires numeric > 0 "${field}"` };
    }
  }

  if ('take_profit_3' in obj && obj.take_profit_3 !== undefined && obj.take_profit_3 !== null) {
    if (typeof obj.take_profit_3 !== 'number' || !Number.isFinite(obj.take_profit_3)) {
      return { valid: false, error: `Invalid "take_profit_3" type: expected number or null` };
    }
  }

  return {
    valid: true,
    parsed: obj as unknown as StrictStructuredTradePayload,
  };
}

export function validateAiSetupJson(rawText: string): { valid: boolean; parsed?: Record<string, unknown>; error?: string } {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return { valid: false, error: 'Empty AI response' };
  if (/```/.test(trimmed)) {
    return { valid: false, error: 'Markdown code fences are not permitted in structured JSON' };
  }
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return { valid: false, error: 'Explanatory text outside JSON object is not permitted' };
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, error: 'AI response is not a JSON object' };
    }
    return { valid: true, parsed: parsed as Record<string, unknown> };
  } catch (err) {
    return {
      valid: false,
      error: `AI response is malformed JSON (${err instanceof Error ? err.message : 'parse error'})`,
    };
  }
}
