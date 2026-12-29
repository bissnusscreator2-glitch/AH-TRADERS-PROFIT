import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeAiSecretText } from './aiProviders.ts';
import type { IdeProposedAction, IdeToolTrace } from './ideAiTools.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const TASKS_STORE_PATH = path.join(DATA_DIR, 'ide_coding_tasks.json');

export interface TimeoutOverride {
  requestTimeoutMs?: number;
  codingTaskTimeoutMs?: number;
  modelResponseTimeoutMs?: number;
  connectionTimeoutMs?: number;
  streamingEnabled?: boolean;
  maxRetryAttempts?: number;
  retryDelayMs?: number;
}

export interface IdeRequestSettings {
  requestTimeoutMs: number;
  codingTaskTimeoutMs: number;
  modelResponseTimeoutMs: number;
  connectionTimeoutMs: number;
  streamingEnabled: boolean;
  maxRetryAttempts: number;
  retryDelayMs: number;
  allowRequestCancellation: boolean;
  providerOverrides: Record<string, TimeoutOverride>;
  modelOverrides: Record<string, TimeoutOverride>;
}

export const DEFAULT_IDE_REQUEST_SETTINGS: IdeRequestSettings = {
  requestTimeoutMs: 180_000,       // 3 minutes for normal requests
  codingTaskTimeoutMs: 300_000,    // 5 minutes for complex multi-file coding tasks
  modelResponseTimeoutMs: 120_000, // 2 minutes idle/between-chunk timeout
  connectionTimeoutMs: 30_000,     // 30s initial connection / TTFB timeout
  streamingEnabled: true,
  maxRetryAttempts: 2,
  retryDelayMs: 1_500,
  allowRequestCancellation: true,
  providerOverrides: {},
  modelOverrides: {},
};

export interface EffectiveRequestPolicy {
  requestTimeoutMs: number;
  codingTaskTimeoutMs: number;
  modelResponseTimeoutMs: number;
  connectionTimeoutMs: number;
  streamingEnabled: boolean;
  maxRetryAttempts: number;
  retryDelayMs: number;
  allowRequestCancellation: boolean;
  overrideSource: 'DEFAULT' | 'PROVIDER' | 'MODEL' | 'PROVIDER+MODEL';
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeOverride(raw: unknown): TimeoutOverride {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: TimeoutOverride = {};
  if (obj.requestTimeoutMs !== undefined) out.requestTimeoutMs = clampInt(obj.requestTimeoutMs, 15_000, 900_000, 180_000);
  if (obj.codingTaskTimeoutMs !== undefined) out.codingTaskTimeoutMs = clampInt(obj.codingTaskTimeoutMs, 30_000, 1_200_000, 300_000);
  if (obj.modelResponseTimeoutMs !== undefined) out.modelResponseTimeoutMs = clampInt(obj.modelResponseTimeoutMs, 15_000, 600_000, 120_000);
  if (obj.connectionTimeoutMs !== undefined) out.connectionTimeoutMs = clampInt(obj.connectionTimeoutMs, 5_000, 120_000, 30_000);
  if (typeof obj.streamingEnabled === 'boolean') out.streamingEnabled = obj.streamingEnabled;
  if (obj.maxRetryAttempts !== undefined) out.maxRetryAttempts = clampInt(obj.maxRetryAttempts, 0, 5, 2);
  if (obj.retryDelayMs !== undefined) out.retryDelayMs = clampInt(obj.retryDelayMs, 250, 15_000, 1_500);
  return out;
}

export function normalizeIdeRequestSettings(raw?: Partial<IdeRequestSettings> | null): IdeRequestSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const providerOverrides: Record<string, TimeoutOverride> = {};
  if (src.providerOverrides && typeof src.providerOverrides === 'object') {
    for (const [k, v] of Object.entries(src.providerOverrides)) {
      const key = k.trim();
      if (!key) continue;
      const cleaned = sanitizeOverride(v);
      if (Object.keys(cleaned).length > 0) providerOverrides[key] = cleaned;
    }
  }
  const modelOverrides: Record<string, TimeoutOverride> = {};
  if (src.modelOverrides && typeof src.modelOverrides === 'object') {
    for (const [k, v] of Object.entries(src.modelOverrides)) {
      const key = k.trim();
      if (!key) continue;
      const cleaned = sanitizeOverride(v);
      if (Object.keys(cleaned).length > 0) modelOverrides[key] = cleaned;
    }
  }
  return {
    requestTimeoutMs: clampInt(src.requestTimeoutMs, 15_000, 900_000, DEFAULT_IDE_REQUEST_SETTINGS.requestTimeoutMs),
    codingTaskTimeoutMs: clampInt(src.codingTaskTimeoutMs, 30_000, 1_200_000, DEFAULT_IDE_REQUEST_SETTINGS.codingTaskTimeoutMs),
    modelResponseTimeoutMs: clampInt(src.modelResponseTimeoutMs, 15_000, 600_000, DEFAULT_IDE_REQUEST_SETTINGS.modelResponseTimeoutMs),
    connectionTimeoutMs: clampInt(src.connectionTimeoutMs, 5_000, 120_000, DEFAULT_IDE_REQUEST_SETTINGS.connectionTimeoutMs),
    streamingEnabled: typeof src.streamingEnabled === 'boolean' ? src.streamingEnabled : DEFAULT_IDE_REQUEST_SETTINGS.streamingEnabled,
    maxRetryAttempts: clampInt(src.maxRetryAttempts, 0, 5, DEFAULT_IDE_REQUEST_SETTINGS.maxRetryAttempts),
    retryDelayMs: clampInt(src.retryDelayMs, 250, 15_000, DEFAULT_IDE_REQUEST_SETTINGS.retryDelayMs),
    allowRequestCancellation:
      typeof src.allowRequestCancellation === 'boolean'
        ? src.allowRequestCancellation
        : DEFAULT_IDE_REQUEST_SETTINGS.allowRequestCancellation,
    providerOverrides,
    modelOverrides,
  };
}

export function resolveEffectiveRequestPolicy(
  settings: IdeRequestSettings,
  providerId: string,
  modelId: string,
  isCodingTask: boolean
): EffectiveRequestPolicy {
  const norm = normalizeIdeRequestSettings(settings);
  const provOvr = norm.providerOverrides[providerId];
  const modelOvr = norm.modelOverrides[modelId] || norm.modelOverrides[`${providerId}::${modelId}`];
  const overrideSource: EffectiveRequestPolicy['overrideSource'] =
    provOvr && modelOvr ? 'PROVIDER+MODEL' : modelOvr ? 'MODEL' : provOvr ? 'PROVIDER' : 'DEFAULT';

  const merged = {
    requestTimeoutMs: modelOvr?.requestTimeoutMs ?? provOvr?.requestTimeoutMs ?? norm.requestTimeoutMs,
    codingTaskTimeoutMs: modelOvr?.codingTaskTimeoutMs ?? provOvr?.codingTaskTimeoutMs ?? norm.codingTaskTimeoutMs,
    modelResponseTimeoutMs: modelOvr?.modelResponseTimeoutMs ?? provOvr?.modelResponseTimeoutMs ?? norm.modelResponseTimeoutMs,
    connectionTimeoutMs: modelOvr?.connectionTimeoutMs ?? provOvr?.connectionTimeoutMs ?? norm.connectionTimeoutMs,
    streamingEnabled: modelOvr?.streamingEnabled ?? provOvr?.streamingEnabled ?? norm.streamingEnabled,
    maxRetryAttempts: modelOvr?.maxRetryAttempts ?? provOvr?.maxRetryAttempts ?? norm.maxRetryAttempts,
    retryDelayMs: modelOvr?.retryDelayMs ?? provOvr?.retryDelayMs ?? norm.retryDelayMs,
    allowRequestCancellation: norm.allowRequestCancellation,
    overrideSource,
  };

  if (isCodingTask) {
    merged.requestTimeoutMs = Math.max(merged.requestTimeoutMs, merged.codingTaskTimeoutMs);
  }
  return merged;
}

// ============================================================================
// UNIVERSAL ERROR CLASSIFICATION & ROMAN URDU GUIDANCE
// ============================================================================

export type UniversalErrorSource =
  | 'APP_TIMEOUT'
  | 'UPSTREAM_HTTP'
  | 'NETWORK'
  | 'STREAM'
  | 'PARSE'
  | 'VALIDATION'
  | 'USER_ABORT'
  | 'UNKNOWN';

export interface StructuredIdeAiError {
  errorCode: string;
  httpStatus: number | null;
  category: string;
  source: UniversalErrorSource;
  providerName: string;
  modelId: string;
  message: string;
  romanUrduExplanation: string;
  suggestedSolution: string;
  retryable: boolean;
  failureStage: string;
  durationMs: number;
  timestamp: string;
  retryAfterMs?: number;
  aborted: boolean;
}

export function isRetryableStructuredError(err: StructuredIdeAiError): boolean {
  if (err.aborted || !err.retryable) return false;
  return true;
}

export function computeRetryBackoffMs(attempt: number, baseDelayMs: number, retryAfterMs?: number): number {
  const safeBase = Math.max(250, Math.min(15_000, baseDelayMs || 1_500));
  const exp = Math.min(20_000, safeBase * Math.pow(2, Math.max(0, attempt)));
  const jitter = Math.floor(Math.random() * Math.max(150, Math.round(safeBase * 0.35)));
  const computed = exp + jitter;
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    // Cap inline retry wait to 15s so we never block indefinitely
    return Math.min(15_000, Math.max(computed, Math.round(retryAfterMs)));
  }
  return computed;
}

export function classifyUniversalAiError(
  err: unknown,
  ctx: {
    providerName?: string;
    modelId?: string;
    failureStage?: string;
    durationMs?: number;
    wasAborted?: boolean;
    receivedChunks?: number;
  } = {}
): StructuredIdeAiError {
  const providerName = ctx.providerName || 'Unknown Provider';
  const modelId = ctx.modelId || 'unknown';
  const failureStage = ctx.failureStage || 'MODEL_CALL';
  const durationMs = Math.max(0, Math.round(ctx.durationMs || 0));
  const timestamp = new Date().toISOString();

  const rawName = err instanceof Error ? err.name : '';
  const rawMsg = err instanceof Error ? err.message : String(err || 'Unknown AI provider error.');
  const msg = sanitizeAiSecretText(rawMsg);
  const lower = msg.toLowerCase();

  const errObj = (err && typeof err === 'object' ? err : {}) as {
    upstreamStatus?: number | null;
    statusCode?: number | null;
    httpStatus?: number | null;
    status?: number | null;
    aiCategory?: string;
    retryAfterMs?: number;
    errorSource?: string;
  };

  const retryAfterMs = typeof errObj.retryAfterMs === 'number' && errObj.retryAfterMs > 0 ? errObj.retryAfterMs : undefined;

  // User-initiated cancel
  if (ctx.wasAborted || (rawName === 'AbortError' && /cancel|stopped by user|client aborted/i.test(msg))) {
    return {
      errorCode: 'USER_CANCELLED',
      httpStatus: 499,
      category: 'ABORTED',
      source: 'USER_ABORT',
      providerName,
      modelId,
      message: 'Request cancelled by user.',
      romanUrduExplanation: 'Aap ne yeh AI request khud cancel kar di thi.',
      suggestedSolution: 'Dobara bhejne ke liye Retry Request ya naya prompt istemal karein.',
      retryable: false,
      failureStage,
      durationMs,
      timestamp,
      aborted: true,
    };
  }

  let httpStatus: number | null =
    typeof errObj.upstreamStatus === 'number' && errObj.upstreamStatus >= 400
      ? errObj.upstreamStatus
      : typeof errObj.statusCode === 'number' && errObj.statusCode >= 400
      ? errObj.statusCode
      : typeof errObj.httpStatus === 'number' && errObj.httpStatus >= 400
      ? errObj.httpStatus
      : typeof errObj.status === 'number' && errObj.status >= 400
      ? errObj.status
      : null;

  if (httpStatus === null) {
    const m =
      msg.match(/\bHTTP\s+(400|401|402|403|404|408|413|422|429|500|502|503|504)\b/i) ||
      msg.match(/\bstatus(?:\s*code)?[:=\s]+(400|401|402|403|404|408|413|422|429|500|502|503|504)\b/i) ||
      msg.match(/\b(400|401|402|403|404|408|413|422|429|500|502|503|504)\b/);
    if (m) httpStatus = Number(m[1]);
  }

  const isLocalTimeout =
    errObj.errorSource === 'APP_TIMEOUT' ||
    rawName === 'TimeoutError' ||
    /request timed out after \d+s|connection timed out after \d+s|no response chunk for \d+s|app-level timeout/i.test(msg);

  // Context Length Exceeded
  if (/context[\s_-]*length|maximum context|too many tokens|prompt is too long|token limit exceeded/i.test(lower)) {
    return {
      errorCode: 'CONTEXT_LENGTH_EXCEEDED',
      httpStatus: httpStatus ?? 400,
      category: 'CONTEXT_LENGTH_EXCEEDED',
      source: 'UPSTREAM_HTTP',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: 'Prompt ya open files ka size model ki context limit se zyada ho gaya hai.',
      suggestedSolution: 'Chhoti file select karein, task ko chhote steps mein torein, ya bade context window wala model choose karein.',
      retryable: false,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // Quota Exhausted (non-retryable billing/daily limit)
  if (
    /insufficient_quota|exceeded your current quota|billing hard limit|daily limit|daily quota|requests per day|quota exhausted|payment required|no credits|balance.*insufficient/i.test(
      lower
    ) ||
    httpStatus === 402
  ) {
    return {
      errorCode: httpStatus === 402 ? 'HTTP_402_PAYMENT_REQUIRED' : 'QUOTA_EXHAUSTED',
      httpStatus: httpStatus ?? 402,
      category: 'QUOTA_EXHAUSTED',
      source: 'UPSTREAM_HTTP',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation:
        httpStatus === 402
          ? `${providerName} par credits ya billing balance khatam ho gaya hai (HTTP 402).`
          : `${providerName} ka daily ya account quota khatam ho chuka hai.`,
      suggestedSolution: 'Provider account ka balance/quota check karein ya koi doosra available provider/free model select karein.',
      retryable: false,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // Malformed Tool Call
  if (/malformed_function_call|unexpected_tool_call|too_many_tool_calls|malformed.*tool|invalid tool call/i.test(lower)) {
    return {
      errorCode: 'MALFORMED_TOOL_CALL',
      httpStatus: httpStatus ?? 502,
      category: 'MALFORMED_TOOL_CALL',
      source: 'PARSE',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: 'Model ne ghalat format mein tool call bheja jo IDE accept nahi karta.',
      suggestedSolution: 'Prompt simplify karein ya better instruction-following coding model select karein (blind auto-retry band rakha gaya hai).',
      retryable: false,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // Streaming Interrupted (after chunks already started)
  if (
    /stream.*interrupt|stream.*aborted|stream.*closed|premature close|terminated.*stream|body.*unusable/i.test(lower) ||
    (ctx.receivedChunks && ctx.receivedChunks > 0 && /network|fetch failed|econnreset|timeout|socket/i.test(lower))
  ) {
    return {
      errorCode: 'STREAMING_INTERRUPTED',
      httpStatus: httpStatus ?? 502,
      category: 'STREAMING_INTERRUPTED',
      source: 'STREAM',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: `Streaming jawab beech mein toot gaya (${ctx.receivedChunks || 0} chunks receive hone ke baad).`,
      suggestedSolution: 'Saved partial output check karein, Resume Task dabayein, ya slow model ke liye Streaming OFF karke retry karein.',
      retryable: true,
      failureStage: 'STREAM_READ',
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // Empty response
  if (/empty response|empty streaming|empty content|returned an empty/i.test(lower)) {
    return {
      errorCode: 'EMPTY_RESPONSE',
      httpStatus: httpStatus ?? 502,
      category: 'EMPTY_RESPONSE',
      source: 'PARSE',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: `${providerName} (${modelId}) ne HTTP 200 ke saath khaali jawab bheja.`,
      suggestedSolution: 'Model overload ya reasoning token limit ki wajah ho sakti hai. Retry karein ya doosra model test karein.',
      retryable: true,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // Invalid JSON
  if (/invalid json|malformed json|unexpected token|json\.parse|json parse/i.test(lower)) {
    return {
      errorCode: 'INVALID_JSON',
      httpStatus: httpStatus ?? 502,
      category: 'INVALID_JSON',
      source: 'PARSE',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: 'Provider se milne wala jawab valid JSON format mein nahi tha.',
      suggestedSolution: 'Response truncate hua ho sakta hai ya provider ne HTML error page bheja ho. Chhota step maangein ya endpoint check karein.',
      retryable: false,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // Model Unavailable (text-based detection in addition to HTTP 404)
  if (/model.*(?:not found|does not exist|unavailable|decommissioned|deprecated|no longer available)|unknown model|invalid model/i.test(lower)) {
    return {
      errorCode: 'MODEL_UNAVAILABLE',
      httpStatus: httpStatus ?? 404,
      category: 'MODEL_UNAVAILABLE',
      source: 'UPSTREAM_HTTP',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: `Model "${modelId}" is waqt "${providerName}" par available nahi hai ya model ID invalid hai.`,
      suggestedSolution: 'Refresh Models dabayein aur active model ID select karein (automatic retry band rakha gaya hai).',
      retryable: false,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // Socket Timeout / App Timeout vs Upstream HTTP 504
  if (/etimedout|socket timeout|socket hang up/i.test(lower)) {
    return {
      errorCode: 'SOCKET_TIMEOUT',
      httpStatus: httpStatus ?? 504,
      category: 'SOCKET_TIMEOUT',
      source: 'NETWORK',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: `${providerName} ke server socket ne waqt par jawab nahi diya.`,
      suggestedSolution: 'Network connection aur provider status check karein, phir retry karein.',
      retryable: true,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  if (isLocalTimeout) {
    return {
      errorCode: 'APP_TIMEOUT',
      httpStatus: 504,
      category: 'TIMEOUT',
      source: 'APP_TIMEOUT',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: `AH IDE ka apna timeout limit poora ho gaya (${Math.round(durationMs / 1000)}s guzarne ke baad "${providerName}" se jawab complete nahi hua).`,
      suggestedSolution:
        'Request Monitor -> Settings mein Coding Task Timeout ya Model Response Timeout barhayein, Streaming ON rakhein, ya task ko chhote steps mein chalayein.',
      retryable: true,
      failureStage,
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  if (/econnrefused|connection refused/i.test(lower)) {
    return {
      errorCode: 'CONNECTION_REFUSED',
      httpStatus: httpStatus ?? 503,
      category: 'CONNECTION_REFUSED',
      source: 'NETWORK',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: `${providerName} ke endpoint ne connection refuse kar diya (server band ya URL ghalat ho sakta hai).`,
      suggestedSolution: 'Base URL, local Ollama companion status, ya provider server uptime verify karein.',
      retryable: true,
      failureStage: 'CONNECT',
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  if (/enotfound|eai_again|econnreset|fetch failed|network error|und_err/i.test(lower)) {
    return {
      errorCode: 'NETWORK_ERROR',
      httpStatus: httpStatus ?? 502,
      category: 'NETWORK_ERROR',
      source: 'NETWORK',
      providerName,
      modelId,
      message: msg,
      romanUrduExplanation: `${providerName} tak network connection fail ho gaya ya beech mein drop ho gaya.`,
      suggestedSolution: 'DNS/internet/proxy connection check karein aur thori der baad Retry karein.',
      retryable: true,
      failureStage: 'CONNECT',
      durationMs,
      timestamp,
      aborted: false,
    };
  }

  // HTTP status-specific universal mapping
  switch (httpStatus) {
    case 400:
      return {
        errorCode: 'HTTP_400_BAD_REQUEST',
        httpStatus: 400,
        category: 'BAD_REQUEST',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: 'Provider ne request ko invalid qaraar diya (HTTP 400).',
        suggestedSolution: 'Model ID, request parameters, ya prompt format check karein. Yeh error automatic retry se hal nahi hoga.',
        retryable: false,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    case 401:
      return {
        errorCode: 'HTTP_401_UNAUTHORIZED',
        httpStatus: 401,
        category: 'AUTH_INVALID',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `${providerName} ki API key invalid hai ya expire ho chuki hai (HTTP 401).`,
        suggestedSolution: 'AI Providers settings mein sahi API key update karein aur Connection Test chalayein.',
        retryable: false,
        failureStage: 'AUTH',
        durationMs,
        timestamp,
        aborted: false,
      };
    case 403:
      return {
        errorCode: 'HTTP_403_FORBIDDEN',
        httpStatus: 403,
        category: 'FORBIDDEN',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `${providerName} ne is key/model ki permission reject kar di (HTTP 403).`,
        suggestedSolution: 'Key permissions, account access, aur region availability verify karein.',
        retryable: false,
        failureStage: 'AUTH',
        durationMs,
        timestamp,
        aborted: false,
      };
    case 404:
      return {
        errorCode: 'MODEL_UNAVAILABLE',
        httpStatus: 404,
        category: 'MODEL_UNAVAILABLE',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `Model "${modelId}" ya API endpoint "${providerName}" par nahi mila (HTTP 404).`,
        suggestedSolution: 'Refresh Models dabayein aur provider se active model ID select karein.',
        retryable: false,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    case 408:
      return {
        errorCode: 'HTTP_408_REQUEST_TIMEOUT',
        httpStatus: 408,
        category: 'TIMEOUT',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `${providerName} ke server ne request timeout report kiya (HTTP 408).`,
        suggestedSolution: 'Automatic retry kiya jayega. Bar bar aye to chhota prompt ya fast model use karein.',
        retryable: true,
        failureStage,
        durationMs,
        timestamp,
        retryAfterMs,
        aborted: false,
      };
    case 413:
      return {
        errorCode: 'HTTP_413_PAYLOAD_TOO_LARGE',
        httpStatus: 413,
        category: 'PAYLOAD_TOO_LARGE',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: 'Bheja gaya code/context payload size provider ki max limit se bara hai (HTTP 413).',
        suggestedSolution: 'Badi files ki jagah sirf zaroori code section select karein ya chat history clear karein.',
        retryable: false,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    case 422:
      return {
        errorCode: 'HTTP_422_UNPROCESSABLE',
        httpStatus: 422,
        category: 'UNPROCESSABLE_ENTITY',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: 'Provider ne request payload ke fields accept nahi kiye (HTTP 422).',
        suggestedSolution: 'Model compatibility aur parameters check karein (automatic retry band rakha gaya hai).',
        retryable: false,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    case 429:
      return {
        errorCode: 'HTTP_429_RATE_LIMIT',
        httpStatus: 429,
        category: 'RATE_LIMIT',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `${providerName} par temporary rate limit lag gayi hai (HTTP 429).`,
        suggestedSolution: 'Thori der intezar karke Retry karein ya fallback model enable karein.',
        retryable: true,
        failureStage,
        durationMs,
        timestamp,
        retryAfterMs,
        aborted: false,
      };
    case 500:
      return {
        errorCode: 'HTTP_500_INTERNAL_ERROR',
        httpStatus: 500,
        category: 'UPSTREAM_500',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `${providerName} ke apne server mein internal error aa gaya (HTTP 500).`,
        suggestedSolution: 'Yeh provider-side masla hai. Exponential backoff ke saath retry ya fallback model try karein.',
        retryable: true,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    case 502:
      return {
        errorCode: 'HTTP_502_BAD_GATEWAY',
        httpStatus: 502,
        category: 'UPSTREAM_502',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `${providerName} ke gateway ne upstream model se ghalat jawab paaya (HTTP 502).`,
        suggestedSolution: 'Temporary gateway issue ho sakta hai — retry ya backup model select karein.',
        retryable: true,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    case 503:
      return {
        errorCode: 'HTTP_503_UNAVAILABLE',
        httpStatus: 503,
        category: 'MODEL_UNAVAILABLE',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `${providerName} ya model "${modelId}" abhi overload ya unavailable hai (HTTP 503).`,
        suggestedSolution: 'Kuch seconds baad retry karein ya kisi doosre active provider par switch karein.',
        retryable: true,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    case 504:
      return {
        errorCode: 'HTTP_504_GATEWAY_TIMEOUT',
        httpStatus: 504,
        category: 'TIMEOUT',
        source: 'UPSTREAM_HTTP',
        providerName,
        modelId,
        message: msg,
        romanUrduExplanation: `Upstream gateway ya "${providerName}" server ne khud timeout (HTTP 504) return kiya. (Note: client timeout barhane se upstream gateway limit override nahi hoti.)`,
        suggestedSolution: 'Task ko chhote steps mein chalayein, Streaming ON rakhein, ya faster model/fallback provider choose karein.',
        retryable: true,
        failureStage,
        durationMs,
        timestamp,
        aborted: false,
      };
    default:
      break;
  }

  return {
    errorCode: errObj.aiCategory || 'PROVIDER_ERROR',
    httpStatus,
    category: errObj.aiCategory || 'PROVIDER_ERROR',
    source: httpStatus ? 'UPSTREAM_HTTP' : 'UNKNOWN',
    providerName,
    modelId,
    message: msg,
    romanUrduExplanation: `${providerName} (${modelId}) se unexpected error aaya: ${msg.slice(0, 140)}`,
    suggestedSolution: 'Execution details aur AH ERRORS inspect karein. Zaroorat ho to model test ya provider switch karein.',
    retryable: httpStatus === null || httpStatus >= 500,
    failureStage,
    durationMs,
    timestamp,
    aborted: false,
  };
}

// ============================================================================
// LONG-RUNNING CODING TASK MANAGER (WITH CHECKPOINTS & SAFE RECOVERY)
// ============================================================================

export type IdeTaskStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'RECOVERABLE';

export type IdeStreamStatus =
  | 'IDLE'
  | 'CONNECTING'
  | 'STREAMING'
  | 'NON_STREAM_FALLBACK'
  | 'INTERRUPTED'
  | 'DONE'
  | 'ERROR';

export interface IdeTaskStep {
  id: string;
  label: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
  startedAt?: string;
  completedAt?: string;
  detail?: string;
}

export interface IdeSavedFileCheckpoint {
  path: string;
  actionType: string;
  sha256: string;
  verifiedReadBack: boolean;
  backupId?: string | null;
  savedAt: string;
}

export interface IdeTaskEvent {
  seq: number;
  event: string;
  data: Record<string, unknown>;
  at: string;
}

export interface IdeCodingTaskRecord {
  taskId: string;
  actor: string;
  task: string;
  filePath: string | null;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  selection?: string;
  problemContext?: string;
  providerId: string;
  providerName: string;
  modelId: string;
  status: IdeTaskStatus;
  connectionStatus: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'FAILED';
  streamingStatus: IdeStreamStatus;
  currentStage: string;
  timeoutMs: number;
  connectionTimeoutMs: number;
  modelResponseTimeoutMs: number;
  maxRetries: number;
  retryDelayMs: number;
  retryCount: number;
  chunksReceived: number;
  charsReceived: number;
  reasoningChars: number;
  createdAt: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  durationMs: number;
  partialOutput: string;
  finalText: string;
  streamed: boolean;
  fallbackUsed: boolean;
  fallbackFrom?: string;
  fallbackReason?: string;
  historyId?: string;
  proposedCode?: string;
  proposedActions: IdeProposedAction[];
  toolTraces: IdeToolTrace[];
  risks: string[];
  steps: IdeTaskStep[];
  savedFiles: IdeSavedFileCheckpoint[];
  lastError: StructuredIdeAiError | null;
  recoveryNote?: string;
}

type TaskListener = (ev: IdeTaskEvent) => void;

const MAX_TASKS = 40;
const tasks = new Map<string, IdeCodingTaskRecord>();
const taskEvents = new Map<string, IdeTaskEvent[]>();
const taskEventSeq = new Map<string, number>();
const taskListeners = new Map<string, Set<TaskListener>>();
const taskAbortControllers = new Map<string, AbortController>();
let saveTasksTimer: ReturnType<typeof setTimeout> | null = null;

function flushTasksToDisk(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const sorted = Array.from(tasks.values())
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, MAX_TASKS);
    const tmp = `${TASKS_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(sorted, null, 2), 'utf8');
    fs.renameSync(tmp, TASKS_STORE_PATH);
  } catch {
    // Non-fatal persistence failure
  }
}

function scheduleTasksSave(immediate = false): void {
  if (immediate) {
    if (saveTasksTimer) {
      clearTimeout(saveTasksTimer);
      saveTasksTimer = null;
    }
    flushTasksToDisk();
    return;
  }
  if (saveTasksTimer) return;
  saveTasksTimer = setTimeout(() => {
    saveTasksTimer = null;
    flushTasksToDisk();
  }, 350);
}

function loadTasksFromDisk(): void {
  try {
    if (!fs.existsSync(TASKS_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(TASKS_STORE_PATH, 'utf8'));
    if (!Array.isArray(raw)) return;
    for (const item of raw as IdeCodingTaskRecord[]) {
      if (!item || typeof item.taskId !== 'string') continue;
      if (item.status === 'RUNNING' || item.status === 'QUEUED') {
        item.status = 'RECOVERABLE';
        item.connectionStatus = 'DISCONNECTED';
        item.streamingStatus = item.chunksReceived > 0 ? 'INTERRUPTED' : 'IDLE';
        item.recoveryNote =
          'Server restarted before this task finished. Saved checkpoints and partial output are preserved — click Resume Task to continue safely.';
        item.updatedAt = new Date().toISOString();
      }
      tasks.set(item.taskId, item);
    }
  } catch {
    // Ignore corrupted task cache
  }
}

loadTasksFromDisk();

export function createIdeCodingTask(init: {
  actor: string;
  task: string;
  filePath: string | null;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  selection?: string;
  problemContext?: string;
  providerId: string;
  providerName: string;
  modelId: string;
  policy: EffectiveRequestPolicy;
}): { task: IdeCodingTaskRecord; abortController: AbortController } {
  const now = new Date().toISOString();
  const taskId = `ide-task-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const isCodingTask = init.task !== 'chat' && init.task !== 'explain' && init.task !== 'documentation';
  const record: IdeCodingTaskRecord = {
    taskId,
    actor: init.actor,
    task: init.task,
    filePath: init.filePath,
    messages: init.messages.slice(-20),
    selection: init.selection,
    problemContext: init.problemContext,
    providerId: init.providerId,
    providerName: init.providerName,
    modelId: init.modelId,
    status: 'QUEUED',
    connectionStatus: 'IDLE',
    streamingStatus: 'IDLE',
    currentStage: 'QUEUED',
    timeoutMs: isCodingTask ? init.policy.codingTaskTimeoutMs : init.policy.requestTimeoutMs,
    connectionTimeoutMs: init.policy.connectionTimeoutMs,
    modelResponseTimeoutMs: init.policy.modelResponseTimeoutMs,
    maxRetries: init.policy.maxRetryAttempts,
    retryDelayMs: init.policy.retryDelayMs,
    retryCount: 0,
    chunksReceived: 0,
    charsReceived: 0,
    reasoningChars: 0,
    createdAt: now,
    startedAt: now,
    updatedAt: now,
    durationMs: 0,
    partialOutput: '',
    finalText: '',
    streamed: false,
    fallbackUsed: false,
    proposedActions: [],
    toolTraces: [],
    risks: [],
    steps: [
      { id: 'prepare', label: 'Prepare context & project tree', status: 'PENDING' },
      { id: 'inspect', label: 'Inspect project files (tools)', status: 'PENDING' },
      { id: 'generate', label: 'Generate AI response / code', status: 'PENDING' },
      { id: 'parse', label: 'Validate proposed actions & code', status: 'PENDING' },
    ],
    savedFiles: [],
    lastError: null,
  };

  const ac = new AbortController();
  tasks.set(taskId, record);
  taskEvents.set(taskId, []);
  taskEventSeq.set(taskId, 0);
  taskAbortControllers.set(taskId, ac);

  // Evict oldest finished tasks beyond MAX_TASKS
  if (tasks.size > MAX_TASKS) {
    const oldest = Array.from(tasks.values())
      .filter((t) => t.status !== 'RUNNING' && t.status !== 'QUEUED')
      .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    while (tasks.size > MAX_TASKS && oldest.length > 0) {
      const rem = oldest.shift()!;
      tasks.delete(rem.taskId);
      taskEvents.delete(rem.taskId);
      taskEventSeq.delete(rem.taskId);
      taskListeners.delete(rem.taskId);
      taskAbortControllers.delete(rem.taskId);
    }
  }

  scheduleTasksSave(true);
  return { task: record, abortController: ac };
}

export function getIdeCodingTask(taskId: string): IdeCodingTaskRecord | null {
  return tasks.get(taskId) || null;
}

export function listIdeCodingTasks(limit = 20): IdeCodingTaskRecord[] {
  return Array.from(tasks.values())
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, Math.max(1, Math.min(50, limit)));
}

export function updateIdeCodingTask(
  taskId: string,
  mutator: (task: IdeCodingTaskRecord) => void,
  immediateSave = false
): IdeCodingTaskRecord | null {
  const t = tasks.get(taskId);
  if (!t) return null;
  mutator(t);
  t.updatedAt = new Date().toISOString();
  if (t.status === 'RUNNING' || t.status === 'QUEUED') {
    t.durationMs = Math.max(t.durationMs, Date.now() - Date.parse(t.startedAt));
  }
  scheduleTasksSave(immediateSave);
  return t;
}

export function setIdeTaskStep(
  taskId: string,
  stepId: string,
  status: IdeTaskStep['status'],
  detail?: string
): void {
  updateIdeCodingTask(taskId, (t) => {
    let step = t.steps.find((s) => s.id === stepId);
    if (!step) {
      step = { id: stepId, label: stepId, status };
      t.steps.push(step);
    }
    const now = new Date().toISOString();
    step.status = status;
    if (status === 'RUNNING' && !step.startedAt) step.startedAt = now;
    if (status === 'COMPLETED' || status === 'FAILED' || status === 'SKIPPED') step.completedAt = now;
    if (detail !== undefined) step.detail = detail.slice(0, 240);
  });
}

export function emitIdeTaskEvent(taskId: string, event: string, data: Record<string, unknown>): void {
  const seq = (taskEventSeq.get(taskId) || 0) + 1;
  taskEventSeq.set(taskId, seq);
  const entry: IdeTaskEvent = { seq, event, data, at: new Date().toISOString() };
  let buf = taskEvents.get(taskId);
  if (!buf) {
    buf = [];
    taskEvents.set(taskId, buf);
  }
  buf.push(entry);
  if (buf.length > 400) {
    buf.splice(0, buf.length - 400);
  }
  const listeners = taskListeners.get(taskId);
  if (listeners) {
    for (const listener of listeners) {
      try {
        listener(entry);
      } catch {
        // Ignore slow/dead listener errors
      }
    }
  }
}

export function subscribeIdeTask(
  taskId: string,
  listener: TaskListener,
  fromSeq = 0
): () => void {
  const buf = taskEvents.get(taskId) || [];
  for (const ev of buf) {
    if (ev.seq > fromSeq) {
      try {
        listener(ev);
      } catch {
        // ignore
      }
    }
  }
  let set = taskListeners.get(taskId);
  if (!set) {
    set = new Set();
    taskListeners.set(taskId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) taskListeners.delete(taskId);
  };
}

export function attachTaskAbortController(taskId: string): AbortController {
  const ac = new AbortController();
  taskAbortControllers.set(taskId, ac);
  return ac;
}

export function releaseTaskAbortController(taskId: string, ac?: AbortController): void {
  const cur = taskAbortControllers.get(taskId);
  if (!ac || cur === ac) {
    taskAbortControllers.delete(taskId);
  }
}

export function cancelIdeCodingTask(taskId: string): IdeCodingTaskRecord | null {
  const task = tasks.get(taskId);
  if (!task) return null;
  const ac = taskAbortControllers.get(taskId);
  if (ac && !ac.signal.aborted) {
    ac.abort(new Error('Generation stopped by user.'));
  }
  const updated = updateIdeCodingTask(
    taskId,
    (t) => {
      if (t.status === 'RUNNING' || t.status === 'QUEUED' || t.status === 'PAUSED' || t.status === 'RECOVERABLE') {
        t.status = 'CANCELLED';
        t.connectionStatus = 'DISCONNECTED';
        t.streamingStatus = 'IDLE';
        t.currentStage = 'CANCELLED';
        t.finishedAt = new Date().toISOString();
        t.durationMs = Math.max(0, Date.now() - Date.parse(t.startedAt));
        t.recoveryNote = 'Task cancelled by user. Partial output and completed file writes are preserved.';
      }
    },
    true
  );
  emitIdeTaskEvent(taskId, 'cancelled', { taskId, status: updated?.status });
  return updated;
}

export function serializeTaskSummary(t: IdeCodingTaskRecord) {
  return {
    taskId: t.taskId,
    task: t.task,
    filePath: t.filePath,
    providerId: t.providerId,
    providerName: t.providerName,
    modelId: t.modelId,
    status: t.status,
    connectionStatus: t.connectionStatus,
    streamingStatus: t.streamingStatus,
    currentStage: t.currentStage,
    timeoutMs: t.timeoutMs,
    connectionTimeoutMs: t.connectionTimeoutMs,
    modelResponseTimeoutMs: t.modelResponseTimeoutMs,
    maxRetries: t.maxRetries,
    retryDelayMs: t.retryDelayMs,
    retryCount: t.retryCount,
    chunksReceived: t.chunksReceived,
    charsReceived: t.charsReceived,
    reasoningChars: t.reasoningChars,
    createdAt: t.createdAt,
    startedAt: t.startedAt,
    updatedAt: t.updatedAt,
    finishedAt: t.finishedAt,
    durationMs: t.status === 'RUNNING' || t.status === 'QUEUED' ? Math.max(t.durationMs, Date.now() - Date.parse(t.startedAt)) : t.durationMs,
    partialOutput: t.partialOutput,
    finalText: t.finalText,
    streamed: t.streamed,
    fallbackUsed: t.fallbackUsed,
    fallbackFrom: t.fallbackFrom,
    fallbackReason: t.fallbackReason,
    historyId: t.historyId,
    proposedCode: t.proposedCode,
    proposedActions: t.proposedActions,
    toolTraces: t.toolTraces,
    risks: t.risks,
    steps: t.steps,
    savedFiles: t.savedFiles,
    lastError: t.lastError,
    recoveryNote: t.recoveryNote,
  };
}
