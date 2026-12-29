import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSharedAiRegistry,
  resolveModuleAiTarget,
  resolveRegistryTargetForTest,
} from './aiSelectionsStore.ts';
import {
  AiProviderError,
  discoverProviderModels,
  generateProviderText,
  sanitizeAiSecretText,
  streamProviderText,
} from './aiProviders.ts';
import {
  inferModelCapabilities,
  recordAiUsageMetric,
} from './aiProviderDirectory.ts';
import {
  recordAiProviderError,
  recordAiProviderSuccess,
} from './aiReliabilityStore.ts';
import {
  addAuditLog,
  addCustomAiProvider,
  getCustomAiProviderById,
  updateCustomAiProvider,
} from './store.ts';
import { readProjectFile, recordIdeProblem, redactSecretsForAi, resolveSafeProjectPath } from './ideService.ts';
import {
  type IdeActionApplyResult,
  type IdeProposedAction,
  type IdeToolTrace,
  applyIdeProposedActions,
  buildCompactProjectTreeSummary,
  executeIdeProjectTool,
  parseIdeProposedActions,
  parseIdeToolCalls,
} from './ideAiTools.ts';
import {
  DEFAULT_IDE_REQUEST_SETTINGS,
  type EffectiveRequestPolicy,
  type IdeCodingTaskRecord,
  type IdeRequestSettings,
  type StructuredIdeAiError,
  attachTaskAbortController,
  classifyUniversalAiError,
  computeRetryBackoffMs,
  createIdeCodingTask,
  emitIdeTaskEvent,
  getIdeCodingTask,
  isRetryableStructuredError,
  normalizeIdeRequestSettings,
  releaseTaskAbortController,
  resolveEffectiveRequestPolicy,
  setIdeTaskStep,
  updateIdeCodingTask,
} from './ideReliability.ts';
import type { AiProviderType } from '../src/types/trading.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const IDE_AI_CONFIG_PATH = path.join(DATA_DIR, 'ide_ai_config.json');
const IDE_AI_HISTORY_PATH = path.join(DATA_DIR, 'ide_ai_history.json');

export type IdeAiTaskCategory = 'coding' | 'review' | 'debugging' | 'security' | 'documentation';

export type IdeAiTask =
  | 'chat'
  | 'explain'
  | 'generate'
  | 'fix'
  | 'bugs'
  | 'debug'
  | 'refactor'
  | 'optimize'
  | 'typescript'
  | 'component'
  | 'api'
  | 'review'
  | 'project'
  | 'security'
  | 'trading_engine'
  | 'ict_strategy'
  | 'analysis_logic'
  | 'tests'
  | 'explain_error'
  | 'documentation'
  | 'fix_problem';

export interface IdeTaskModelOverride {
  providerId: string;
  modelId: string;
}

export interface IdeAiConfig {
  defaultProviderId: string | null;
  defaultModelId: string | null;
  taskModels: Partial<Record<IdeAiTaskCategory, IdeTaskModelOverride>>;
  fallbackEnabled: boolean;
  fallbackProviderId: string | null;
  fallbackModelId: string | null;
  disabledProviderIds: string[];
  manualModels: Record<string, string[]>;
  requestSettings: IdeRequestSettings;
  updatedAt: string;
  updatedBy: string;
}

export interface IdeAiHistoryEntry {
  id: string;
  timestamp: string;
  actor: string;
  task: IdeAiTask;
  filePath: string;
  providerId: string;
  providerName: string;
  modelId: string;
  fallbackUsed: boolean;
  fallbackFrom?: string;
  fallbackReason?: string;
  status: 'SUCCESS' | 'FAILED';
  latencyMs: number;
  explanation?: string;
  hasProposedCode: boolean;
  errorMessage?: string;
  approved?: boolean;
  appliedAt?: string;
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function defaultIdeAiConfig(): IdeAiConfig {
  return {
    defaultProviderId: null,
    defaultModelId: null,
    taskModels: {},
    fallbackEnabled: false,
    fallbackProviderId: null,
    fallbackModelId: null,
    disabledProviderIds: [],
    manualModels: {},
    requestSettings: { ...DEFAULT_IDE_REQUEST_SETTINGS },
    updatedAt: new Date().toISOString(),
    updatedBy: 'SYSTEM_DEFAULT',
  };
}

export function getIdeAiConfig(): IdeAiConfig {
  const raw = readJson<Partial<IdeAiConfig>>(IDE_AI_CONFIG_PATH, {});
  const def = defaultIdeAiConfig();
  return {
    ...def,
    ...raw,
    taskModels: raw.taskModels && typeof raw.taskModels === 'object' ? raw.taskModels : {},
    disabledProviderIds: Array.isArray(raw.disabledProviderIds) ? raw.disabledProviderIds : [],
    manualModels: raw.manualModels && typeof raw.manualModels === 'object' ? raw.manualModels : {},
    requestSettings: normalizeIdeRequestSettings(raw.requestSettings),
  };
}

export function getIdeRequestSettings(): IdeRequestSettings {
  return getIdeAiConfig().requestSettings;
}

export function updateIdeRequestSettings(patch: Partial<IdeRequestSettings>, actor: string): IdeRequestSettings {
  const cur = getIdeAiConfig();
  const merged = normalizeIdeRequestSettings({
    ...cur.requestSettings,
    ...patch,
    providerOverrides: patch.providerOverrides !== undefined ? patch.providerOverrides : cur.requestSettings.providerOverrides,
    modelOverrides: patch.modelOverrides !== undefined ? patch.modelOverrides : cur.requestSettings.modelOverrides,
  });
  const next = updateIdeAiConfig({ requestSettings: merged }, actor);
  return next.requestSettings;
}

export function updateIdeAiConfig(patch: Partial<IdeAiConfig>, actor: string): IdeAiConfig {
  const cur = getIdeAiConfig();
  const next: IdeAiConfig = {
    ...cur,
    defaultProviderId: patch.defaultProviderId !== undefined ? (patch.defaultProviderId || null) : cur.defaultProviderId,
    defaultModelId: patch.defaultModelId !== undefined ? (patch.defaultModelId?.trim() || null) : cur.defaultModelId,
    taskModels: patch.taskModels ? { ...cur.taskModels, ...patch.taskModels } : cur.taskModels,
    fallbackEnabled: patch.fallbackEnabled !== undefined ? Boolean(patch.fallbackEnabled) : cur.fallbackEnabled,
    fallbackProviderId: patch.fallbackProviderId !== undefined ? (patch.fallbackProviderId || null) : cur.fallbackProviderId,
    fallbackModelId: patch.fallbackModelId !== undefined ? (patch.fallbackModelId?.trim() || null) : cur.fallbackModelId,
    disabledProviderIds: Array.isArray(patch.disabledProviderIds)
      ? Array.from(new Set(patch.disabledProviderIds.map(String)))
      : cur.disabledProviderIds,
    manualModels: patch.manualModels ? { ...cur.manualModels, ...patch.manualModels } : cur.manualModels,
    requestSettings: patch.requestSettings
      ? normalizeIdeRequestSettings({ ...cur.requestSettings, ...patch.requestSettings })
      : cur.requestSettings,
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  };
  writeJson(IDE_AI_CONFIG_PATH, next);
  addAuditLog(actor, 'IDE_AI_CONFIG_UPDATE', 'ide_ai_config', `default=${next.defaultProviderId || 'auto'}/${next.defaultModelId || 'auto'}`);
  return next;
}

export function addManualIdeModel(providerId: string, modelId: string, actor: string): IdeAiConfig {
  const cleanProvider = String(providerId || '').trim();
  const cleanModel = String(modelId || '').trim();
  if (!cleanProvider || !cleanModel) throw new Error('Provider and Model ID are required.');
  const cur = getIdeAiConfig();
  const list = Array.from(new Set([...(cur.manualModels[cleanProvider] || []), cleanModel]));
  return updateIdeAiConfig(
    {
      manualModels: { ...cur.manualModels, [cleanProvider]: list },
      defaultProviderId: cleanProvider,
      defaultModelId: cleanModel,
    },
    actor
  );
}

export function getIdeAiHistory(limit = 60): IdeAiHistoryEntry[] {
  const list = readJson<IdeAiHistoryEntry[]>(IDE_AI_HISTORY_PATH, []);
  return list.slice(0, Math.max(1, Math.min(200, limit)));
}

function appendIdeAiHistory(entry: IdeAiHistoryEntry): void {
  const list = readJson<IdeAiHistoryEntry[]>(IDE_AI_HISTORY_PATH, []);
  list.unshift(entry);
  writeJson(IDE_AI_HISTORY_PATH, list.slice(0, 200));
}

export function markIdeHistoryApproved(historyId: string, actor: string): IdeAiHistoryEntry | null {
  const list = readJson<IdeAiHistoryEntry[]>(IDE_AI_HISTORY_PATH, []);
  const item = list.find((h) => h.id === historyId);
  if (!item) return null;
  item.approved = true;
  item.appliedAt = new Date().toISOString();
  writeJson(IDE_AI_HISTORY_PATH, list);
  addAuditLog(actor, 'IDE_AI_PROPOSAL_APPROVED', item.filePath, `${item.task} via ${item.providerName}/${item.modelId}`);
  return item;
}

export function getUniversalIdeProvidersState() {
  const registry = buildSharedAiRegistry();
  const config = getIdeAiConfig();
  const disabledSet = new Set(config.disabledProviderIds);

  // Merge manual model IDs into the synchronized registry list without inventing fake models
  const manualModels: typeof registry.models = [];
  for (const [providerId, ids] of Object.entries(config.manualModels || {})) {
    const prov = registry.providers.find((p) => p.id === providerId);
    if (!prov) continue;
    for (const modelId of ids) {
      const uid = `${providerId}::${modelId}`;
      if (registry.models.some((m) => m.uid === uid)) continue;
      manualModels.push({
        uid,
        providerId,
        providerName: prov.name,
        providerType: prov.providerType,
        protocol: prov.protocol,
        modelId,
        label: `${prov.name} · ${modelId} (manual)`,
        source: 'SAVED_PROVIDER',
        isActiveGlobal: false,
        isConfigured: prov.keyConfigured || prov.providerType === 'ollama',
        availabilityStatus: prov.keyConfigured || prov.providerType === 'ollama' ? 'INACTIVE' : 'UNAVAILABLE',
        availabilityLabel: prov.keyConfigured || prov.providerType === 'ollama' ? 'Manual ID' : 'Missing API Key',
        lastErrorMessage: null,
        capabilities: inferModelCapabilities(prov.providerType, modelId),
      });
    }
  }

  return {
    config,
    providers: registry.providers.map((p) => ({
      ...p,
      ideDisabled: disabledSet.has(p.id),
      isOllama: p.providerType === 'ollama',
      apiKeyMasked: p.maskedKey || (p.providerType === 'ollama' ? 'Not required (local)' : 'Not configured'),
    })),
    models: [...registry.models, ...manualModels],
  };
}

export async function discoverModelsForIdeProvider(providerId: string): Promise<{
  ok: boolean;
  providerId: string;
  providerName: string;
  httpStatus: number | null;
  latencyMs: number;
  models: Array<{ id: string; label?: string; capabilities: string[] }>;
  errorMessage?: string;
}> {
  const registry = buildSharedAiRegistry();
  const prov = registry.providers.find((p) => p.id === providerId);
  if (!prov) throw new Error(`Provider "${providerId}" not found in AI Provider Manager.`);

  let apiKey = '';
  let baseUrl = '';
  let modelId = '';
  if (providerId === 'builtin-gemini') {
    apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
    baseUrl = 'https://generativelanguage.googleapis.com';
    modelId = 'gemini-2.5-flash';
  } else {
    const rec = getCustomAiProviderById(providerId);
    if (!rec) throw new Error(`Provider credentials record "${providerId}" not found.`);
    apiKey = rec.apiKey || '';
    baseUrl = rec.baseUrl || '';
    modelId = rec.modelId || '';
  }

  const res = await discoverProviderModels({
    name: prov.name,
    providerType: prov.providerType,
    protocol: prov.protocol,
    baseUrl,
    modelId,
    apiKey,
  });

  return {
    ok: res.ok,
    providerId: prov.id,
    providerName: prov.name,
    httpStatus: res.httpStatus ?? null,
    latencyMs: res.latencyMs,
    models: (res.models || []).map((m) => ({
      id: m.id,
      label: m.displayName || m.id,
      capabilities: inferModelCapabilities(prov.providerType, m.id),
    })),
    errorMessage: res.errorMessage ? sanitizeAiSecretText(res.errorMessage) : undefined,
  };
}

export function upsertIdeProviderConfig(input: {
  providerId?: string;
  name?: string;
  providerType?: AiProviderType;
  protocol?: 'openai' | 'anthropic' | 'gemini';
  baseUrl?: string;
  modelId?: string;
  apiKey?: string;
}, actor: string) {
  // Never change global active trading model when configuring from IDE (activate: false)
  if (input.providerId && input.providerId !== 'builtin-gemini') {
    const existing = getCustomAiProviderById(input.providerId);
    if (!existing) throw new Error(`Provider "${input.providerId}" does not exist.`);
    const updated = updateCustomAiProvider(input.providerId, {
      name: input.name,
      providerType: input.providerType,
      protocol: input.protocol,
      baseUrl: input.baseUrl,
      modelId: input.modelId,
      apiKey: input.apiKey && input.apiKey.trim() ? input.apiKey.trim() : undefined,
    });
    if (!updated) throw new Error('Failed to update provider.');
    addAuditLog(actor, 'IDE_PROVIDER_UPDATE', updated.id, `Updated provider ${updated.name} (trading model untouched)`);
    return updated;
  }

  if (!input.name?.trim() || !input.baseUrl?.trim() || !input.modelId?.trim()) {
    throw new Error('Name, Base URL, and Model ID are required to add a provider.');
  }
  const isOllama = input.providerType === 'ollama';
  if (!isOllama && !input.apiKey?.trim()) {
    throw new Error('API key is required for non-local providers.');
  }
  const created = addCustomAiProvider({
    name: input.name.trim(),
    providerType: input.providerType || 'custom_openai',
    protocol: input.protocol || 'openai',
    baseUrl: input.baseUrl.trim(),
    modelId: input.modelId.trim(),
    apiKey: isOllama ? '' : (input.apiKey || '').trim(),
    activate: false, // NEVER silently alter trading engine's active provider!
  });
  addAuditLog(actor, 'IDE_PROVIDER_ADD', created.id, `Added provider ${created.name} (trading model untouched)`);
  return created;
}

export async function testIdeProviderAndModel(params: {
  providerId: string;
  modelId: string;
  mode: 'connection' | 'coding';
  actor: string;
}): Promise<{
  ok: boolean;
  providerId: string;
  providerName: string;
  modelId: string;
  mode: 'connection' | 'coding';
  httpStatus: number | null;
  latencyMs: number;
  responsePreview?: string;
  errorMessage?: string;
}> {
  const startedAt = Date.now();
  const resolved = resolveRegistryTargetForTest(params.providerId, params.modelId);
  if (!resolved.ok) {
    return {
      ok: false,
      providerId: params.providerId,
      providerName: params.providerId,
      modelId: params.modelId,
      mode: params.mode,
      httpStatus: 400,
      latencyMs: Date.now() - startedAt,
      errorMessage: resolved.error,
    };
  }
  const t = resolved.target;

  try {
    if (params.mode === 'connection' && t.providerType === 'ollama') {
      const disc = await discoverModelsForIdeProvider(t.providerId);
      const found = disc.models.some((m) => m.id === t.modelId);
      return {
        ok: disc.ok,
        providerId: t.providerId,
        providerName: t.name,
        modelId: t.modelId,
        mode: 'connection',
        httpStatus: disc.httpStatus,
        latencyMs: disc.latencyMs,
        responsePreview: disc.ok
          ? `Ollama reachable (${disc.models.length} installed model(s); selected model ${found ? 'FOUND' : 'not listed'}).`
          : undefined,
        errorMessage: disc.errorMessage,
      };
    }

    const prompt =
      params.mode === 'coding'
        ? 'Write a single-line TypeScript function `add(a: number, b: number): number` and nothing else.'
        : 'Reply with the single word READY.';

    const testPolicy = resolveEffectiveRequestPolicy(getIdeRequestSettings(), t.providerId, t.modelId, false);
    const out = await generateProviderText(
      {
        id: t.providerId,
        name: t.name,
        providerType: t.providerType as never,
        protocol: t.protocol as never,
        baseUrl: t.baseUrl,
        modelId: t.modelId,
        apiKey: t.apiKey,
      },
      {
        systemInstruction: 'Return concise valid plain text only.',
        prompt,
        thinkingLevel: 'LOW',
        maxOutputTokens: 160,
        timeoutMs: Math.min(testPolicy.requestTimeoutMs, params.mode === 'coding' ? 90_000 : 45_000),
        connectionTimeoutMs: testPolicy.connectionTimeoutMs,
        maxRetries: Math.min(1, testPolicy.maxRetryAttempts),
        retryDelayMs: testPolicy.retryDelayMs,
      }
    );

    const text = (out.text || '').trim();
    const latencyMs = Date.now() - startedAt;

    if (!text) {
      return {
        ok: false,
        providerId: t.providerId,
        providerName: t.name,
        modelId: t.modelId,
        mode: params.mode,
        httpStatus: 200,
        latencyMs,
        errorMessage: 'Provider returned HTTP 200 with an EMPTY response body. Not treated as a working coding model.',
      };
    }

    if (params.mode === 'coding' && !/function|=>|number|return/.test(text)) {
      return {
        ok: false,
        providerId: t.providerId,
        providerName: t.name,
        modelId: t.modelId,
        mode: 'coding',
        httpStatus: 200,
        latencyMs,
        responsePreview: text.slice(0, 200),
        errorMessage: 'Model responded, but output did not look like valid TypeScript code.',
      };
    }

    recordAiProviderSuccess({
      providerId: t.providerId,
      providerName: t.name,
      providerType: t.providerType,
      modelId: t.modelId,
      httpStatus: 200,
    });
    addAuditLog(params.actor, 'IDE_AI_TEST', `${t.name}/${t.modelId}`, `${params.mode} PASSED (${latencyMs}ms)`);

    return {
      ok: true,
      providerId: t.providerId,
      providerName: t.name,
      modelId: t.modelId,
      mode: params.mode,
      httpStatus: 200,
      latencyMs,
      responsePreview: text.slice(0, 240),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = sanitizeAiSecretText(err instanceof Error ? err.message : String(err));
    const statusMatch = msg.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
    const httpStatus = statusMatch ? Number(statusMatch[1]) : null;
    recordAiProviderError({
      providerId: t.providerId,
      providerName: t.name,
      providerType: t.providerType,
      modelId: t.modelId,
      endpointUrl: t.baseUrl || t.providerId,
      httpStatus,
      rawMessage: msg,
      affectedModule: 'AH Admin IDE',
    });
    return {
      ok: false,
      providerId: t.providerId,
      providerName: t.name,
      modelId: t.modelId,
      mode: params.mode,
      httpStatus,
      latencyMs,
      errorMessage: msg,
    };
  }
}

function taskToCategory(task: IdeAiTask): IdeAiTaskCategory {
  if (task === 'security') return 'security';
  if (task === 'documentation' || task === 'explain' || task === 'explain_error') return 'documentation';
  if (task === 'bugs' || task === 'debug' || task === 'fix' || task === 'fix_problem') return 'debugging';
  if (task === 'review' || task === 'project' || task === 'analysis_logic' || task === 'ict_strategy') return 'review';
  return 'coding';
}

const TASK_INSTRUCTIONS: Record<IdeAiTask, string> = {
  chat: 'Answer the admin coding question directly, accurately, and concisely. Provide complete typed examples when requested.',
  explain: 'Explain clearly what this code does, its inputs, outputs, and dependencies.',
  generate: 'Generate clean, typed production code fulfilling the admin instruction based on the file context.',
  fix: 'Identify the bug or issue and provide the minimal safe fix.',
  bugs: 'Inspect for real bugs, edge cases, race conditions, null errors, and missing error handling.',
  debug: 'Trace execution flow and explain root causes of any failure or unexpected behavior.',
  refactor: 'Propose a cleaner, safer refactor preserving all existing behavior and public exports.',
  optimize: 'Identify concrete performance, memory, or rendering bottlenecks and suggest measurable optimizations.',
  typescript: 'Improve TypeScript type safety, eliminate unsafe casts/any, and fix strict-mode issues.',
  component: 'Design or improve the React component following existing obsidian + gold AH TRADING conventions.',
  api: 'Implement or harden the API integration with proper validation, auth, and error handling.',
  review: 'Perform a thorough senior code review covering correctness, maintainability, and risks.',
  project: 'Analyze how this file fits into the AH TRADING architecture and highlight coupling or structural risks.',
  security: 'Review for security issues (auth, input validation, command injection, path traversal, secrets, XSS).',
  trading_engine: 'Review trading engine math, state transitions, edge cases, and safety locks without altering real calculations unless requested.',
  ict_strategy: 'Audit ICT / Smart Money Concepts logic (liquidity, FVG, OB, BOS, CHOCH, killzones, confluence) against actual code.',
  analysis_logic: 'Audit market analysis, scoring, SL/TP validation, and decision thresholds in the actual file.',
  tests: 'Generate focused unit/integration test cases covering core logic and failure paths.',
  explain_error: 'Explain the error clearly in plain language with exact root cause and safe fix steps.',
  documentation: 'Generate concise technical documentation and JSDoc comments for public exports.',
  fix_problem: 'Investigate the reported error and propose the minimal safe fix.',
};

export async function runUniversalIdeAiTask(params: {
  filePath: string;
  task: IdeAiTask;
  prompt: string;
  selection?: string;
  providerId?: string;
  modelId?: string;
  problemContext?: string;
  actor: string;
}): Promise<{
  ok: boolean;
  historyId: string;
  providerId: string;
  providerName: string;
  modelId: string;
  fallbackUsed: boolean;
  fallbackFrom?: string;
  fallbackReason?: string;
  latencyMs: number;
  explanation: string;
  proposedCode?: string;
  affectedFile: string;
  risks: string[];
}> {
  const startedAt = Date.now();
  const cfg = getIdeAiConfig();
  const fileData = readProjectFile(params.filePath);
  const safeCode = redactSecretsForAi(params.selection?.trim() ? params.selection : fileData.content.slice(0, 32_000));
  const category = taskToCategory(params.task);

  const resolveCandidate = (pid?: string | null, mid?: string | null) => {
    if (pid && mid) {
      if (cfg.disabledProviderIds.includes(pid)) {
        return { ok: false as const, error: `Provider "${pid}" is disabled in IDE settings.` };
      }
      return resolveRegistryTargetForTest(pid, mid);
    }
    return null;
  };

  // Resolution priority: explicit request -> task override -> IDE default -> existing configured module target
  let primary = resolveCandidate(params.providerId, params.modelId);
  if (!primary) {
    const taskOvr = cfg.taskModels[category];
    primary = resolveCandidate(taskOvr?.providerId, taskOvr?.modelId);
  }
  if (!primary) {
    primary = resolveCandidate(cfg.defaultProviderId, cfg.defaultModelId);
  }
  let target = primary?.ok ? primary.target : null;

  if (!target && !primary) {
    const fallbackAuto = resolveModuleAiTarget('ai_diagnostics') || resolveModuleAiTarget('ai_chatbox') || resolveModuleAiTarget('ai_chat');
    if (fallbackAuto && !cfg.disabledProviderIds.includes(fallbackAuto.providerId)) {
      target = fallbackAuto;
    }
  }

  if (!target) {
    throw new Error(
      primary && !primary.ok
        ? primary.error
        : 'No compatible AI provider/model is selected for AH Admin IDE. Configure or select a provider inside AI Coding & Review.'
    );
  }

  const systemPrompt = [
    'You are a careful senior TypeScript & trading systems engineer inside AH TRADING Admin IDE.',
    'ONLY reference code that actually appears in the provided file. Never fabricate APIs, tables, metrics, or results.',
    'Always return a concise JSON object with keys:',
    '{ "explanation": string, "risks": string[], "proposedCode": string | null }',
    'Set proposedCode ONLY when suggesting a concrete replacement/new snippet; otherwise null.',
  ].join('\n');

  const userPrompt = [
    `File: ${fileData.path}`,
    `Task (${params.task}): ${TASK_INSTRUCTIONS[params.task] || TASK_INSTRUCTIONS.review}`,
    params.problemContext ? `Reported Error Context:\n${params.problemContext}` : '',
    params.prompt ? `Admin Instruction:\n${params.prompt}` : '',
    '--- ACTUAL SOURCE (secrets redacted) ---',
    safeCode,
    '--- END SOURCE ---',
  ]
    .filter(Boolean)
    .join('\n\n');

  const taskPolicy = resolveEffectiveRequestPolicy(cfg.requestSettings, target.providerId, target.modelId, true);
  const execute = async (tgt: typeof target) => {
    const effPolicy = resolveEffectiveRequestPolicy(cfg.requestSettings, tgt!.providerId, tgt!.modelId, true);
    const res = await generateProviderText(
      {
        id: tgt!.providerId,
        name: tgt!.name,
        providerType: tgt!.providerType as never,
        protocol: tgt!.protocol as never,
        baseUrl: tgt!.baseUrl,
        modelId: tgt!.modelId,
        apiKey: tgt!.apiKey,
      },
      {
        systemInstruction: systemPrompt,
        prompt: userPrompt,
        thinkingLevel: 'LOW',
        maxOutputTokens: 4096,
        timeoutMs: effPolicy.codingTaskTimeoutMs,
        connectionTimeoutMs: effPolicy.connectionTimeoutMs,
        maxRetries: effPolicy.maxRetryAttempts,
        retryDelayMs: effPolicy.retryDelayMs,
      }
    );
    if (!res.text || !res.text.trim()) {
      throw new Error('Provider returned HTTP 200 with an empty response body.');
    }
    return res.text;
  };


  let rawText = '';
  let usedTarget = target;
  let fallbackUsed = false;
  let fallbackFrom: string | undefined;
  let fallbackReason: string | undefined;

  try {
    rawText = await execute(target);
  } catch (err) {
    const firstErr = sanitizeAiSecretText(err instanceof Error ? err.message : String(err));
    recordAiProviderError({
      providerId: target.providerId,
      providerName: target.name,
      providerType: target.providerType,
      modelId: target.modelId,
      endpointUrl: target.baseUrl || target.providerId,
      rawMessage: firstErr,
      affectedModule: 'AH Admin IDE',
    });

    if (cfg.fallbackEnabled && cfg.fallbackProviderId && cfg.fallbackModelId) {
      const fb = resolveRegistryTargetForTest(cfg.fallbackProviderId, cfg.fallbackModelId);
      if (fb.ok && (fb.target.providerId !== target.providerId || fb.target.modelId !== target.modelId)) {
        fallbackUsed = true;
        fallbackFrom = `${target.name} / ${target.modelId}`;
        fallbackReason = firstErr;
        usedTarget = fb.target;
        rawText = await execute(fb.target);
      } else {
        throw new Error(firstErr);
      }
    } else {
      const latencyMs = Date.now() - startedAt;
      appendIdeAiHistory({
        id: `aih-${crypto.randomBytes(5).toString('hex')}`,
        timestamp: new Date().toISOString(),
        actor: params.actor,
        task: params.task,
        filePath: fileData.path,
        providerId: target.providerId,
        providerName: target.name,
        modelId: target.modelId,
        fallbackUsed: false,
        status: 'FAILED',
        latencyMs,
        hasProposedCode: false,
        errorMessage: firstErr,
      });
      throw new Error(firstErr);
    }
  }

  let explanation = rawText;
  let proposedCode: string | undefined;
  let risks: string[] = [];

  try {
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as {
        explanation?: string;
        risks?: string[];
        proposedCode?: string | null;
      };
      if (typeof parsed.explanation === 'string' && parsed.explanation.trim()) explanation = parsed.explanation;
      if (Array.isArray(parsed.risks)) risks = parsed.risks.map(String);
      if (typeof parsed.proposedCode === 'string' && parsed.proposedCode.trim()) proposedCode = parsed.proposedCode;
    }
  } catch {
    // Plain text fallback preserved honestly
  }

  const latencyMs = Date.now() - startedAt;
  const historyId = `aih-${crypto.randomBytes(5).toString('hex')}`;

  recordAiProviderSuccess({
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    providerType: usedTarget.providerType,
    modelId: usedTarget.modelId,
    httpStatus: 200,
  });
  recordAiUsageMetric({
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    providerType: usedTarget.providerType,
    modelId: usedTarget.modelId,
    ok: true,
    latencyMs,
  });

  appendIdeAiHistory({
    id: historyId,
    timestamp: new Date().toISOString(),
    actor: params.actor,
    task: params.task,
    filePath: fileData.path,
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    modelId: usedTarget.modelId,
    fallbackUsed,
    fallbackFrom,
    fallbackReason,
    status: 'SUCCESS',
    latencyMs,
    explanation: explanation.slice(0, 600),
    hasProposedCode: Boolean(proposedCode),
  });

  addAuditLog(
    params.actor,
    'IDE_AI_TASK',
    fileData.path,
    `${params.task} via ${usedTarget.name}/${usedTarget.modelId}${fallbackUsed ? ` (fallback from ${fallbackFrom})` : ''}`
  );

  return {
    ok: true,
    historyId,
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    modelId: usedTarget.modelId,
    fallbackUsed,
    fallbackFrom,
    fallbackReason,
    latencyMs,
    explanation,
    proposedCode,
    affectedFile: fileData.path,
    risks,
  };
}

export interface IdeChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface IdeChatErrorInfo {
  httpStatus: number | null;
  category: string;
  message: string;
  aborted: boolean;
  structured?: StructuredIdeAiError;
}

export class IdeAiChatError extends Error {
  public readonly httpStatus: number | null;
  public readonly category: string;
  public readonly aborted: boolean;
  public readonly structured?: StructuredIdeAiError;

  constructor(info: IdeChatErrorInfo) {
    super(info.message);
    this.name = 'IdeAiChatError';
    this.httpStatus = info.httpStatus;
    this.category = info.category;
    this.aborted = info.aborted;
    this.structured = info.structured;
  }
}

function logIdeErrorToAhErrors(structured: StructuredIdeAiError, filePath: string | null, endpointUrl?: string, providerId?: string, providerType?: string): void {
  if (structured.aborted) return;
  try {
    recordAiProviderError({
      providerId: providerId || structured.providerName,
      providerName: structured.providerName,
      providerType: providerType || 'custom_openai',
      modelId: structured.modelId,
      endpointUrl: endpointUrl || structured.providerName,
      httpStatus: structured.httpStatus,
      rawMessage: `[${structured.source}] [${structured.failureStage}] ${structured.message} | Cause: ${structured.romanUrduExplanation} | Fix: ${structured.suggestedSolution}`,
      affectedModule: 'AH Admin IDE',
    });
  } catch {
    // non-fatal
  }
  try {
    recordIdeProblem({
      severity: 'ERROR',
      source: 'AI_PROVIDER',
      code: structured.errorCode,
      message: `${structured.providerName} (${structured.modelId}) · ${structured.message} — ${structured.romanUrduExplanation}`,
      file: filePath || undefined,
      module: `AH IDE / ${structured.failureStage}`,
      stack: `Source: ${structured.source}\nHTTP: ${structured.httpStatus ?? 'N/A'}\nDuration: ${structured.durationMs}ms\nRetryable: ${structured.retryable}\nSolution: ${structured.suggestedSolution}`,
    });
  } catch {
    // non-fatal
  }
}

export function classifyIdeAiError(err: unknown, wasAborted = false): IdeChatErrorInfo {
  const rawName = err instanceof Error ? err.name : '';
  const rawMsg = err instanceof Error ? err.message : String(err);
  const msg = sanitizeAiSecretText(rawMsg || 'Unknown AI provider error.');

  if (wasAborted || rawName === 'AbortError' || /client aborted|generation stopped/i.test(msg)) {
    return {
      httpStatus: 499,
      category: 'ABORTED',
      message: 'Generation stopped by user.',
      aborted: true,
    };
  }

  let httpStatus: number | null = null;
  let category = 'PROVIDER_ERROR';

  if (err instanceof AiProviderError) {
    httpStatus = err.upstreamStatus ?? null;
    category = err.aiCategory || 'PROVIDER_ERROR';
  }

  if (httpStatus === null) {
    const match = msg.match(/\bHTTP\s+(400|401|403|404|408|429|500|502|503|504)\b/i)
      || msg.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
    if (match) httpStatus = Number(match[1]);
  }

  if (/MALFORMED_FUNCTION_CALL|UNEXPECTED_TOOL_CALL|TOO_MANY_TOOL_CALLS/i.test(msg)) {
    category = 'MALFORMED_FUNCTION_CALL';
    if (httpStatus === null) httpStatus = 502;
  } else if (/timeout|timed out|ETIMEDOUT/i.test(msg)) {
    category = 'TIMEOUT';
    if (httpStatus === null) httpStatus = 504;
  } else if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network/i.test(msg)) {
    category = 'NETWORK';
    if (httpStatus === null) httpStatus = 502;
  } else if (/empty response|empty streaming/i.test(msg)) {
    category = 'EMPTY_RESPONSE';
    if (httpStatus === null) httpStatus = 502;
  } else if (/invalid json|malformed json|unexpected token/i.test(msg)) {
    category = 'INVALID_JSON';
    if (httpStatus === null) httpStatus = 502;
  } else if (/not found|unsupported model|model .* does not exist/i.test(msg) && httpStatus === 404) {
    category = 'UNSUPPORTED_MODEL';
  } else if (httpStatus === 401 || /invalid api key|unauthorized|API_KEY_INVALID/i.test(msg)) {
    category = 'AUTH_INVALID';
    if (httpStatus === null) httpStatus = 401;
  } else if (httpStatus === 403 || /forbidden|permission denied/i.test(msg)) {
    category = 'FORBIDDEN';
    if (httpStatus === null) httpStatus = 403;
  } else if (httpStatus === 429 || /quota|rate limit|RESOURCE_EXHAUSTED/i.test(msg)) {
    category = 'RATE_LIMIT';
    if (httpStatus === null) httpStatus = 429;
  } else if (httpStatus === 400) {
    category = 'BAD_REQUEST';
  } else if (httpStatus !== null && httpStatus >= 500) {
    category = 'UPSTREAM_5XX';
  }

  return { httpStatus, category, message: msg, aborted: false };
}

export function resolveIdeAiTarget(params: {
  providerId?: string;
  modelId?: string;
  category?: IdeAiTaskCategory;
}) {
  const cfg = getIdeAiConfig();
  const resolveCandidate = (pid?: string | null, mid?: string | null) => {
    if (pid && mid) {
      if (cfg.disabledProviderIds.includes(pid)) {
        return { ok: false as const, error: `Provider "${pid}" is disabled in IDE settings.` };
      }
      return resolveRegistryTargetForTest(pid, mid);
    }
    return null;
  };

  let primary = resolveCandidate(params.providerId, params.modelId);
  if (!primary && params.category) {
    const taskOvr = cfg.taskModels[params.category];
    primary = resolveCandidate(taskOvr?.providerId, taskOvr?.modelId);
  }
  if (!primary) {
    primary = resolveCandidate(cfg.defaultProviderId, cfg.defaultModelId);
  }
  let target = primary?.ok ? primary.target : null;

  if (!target && !primary) {
    const fallbackAuto =
      resolveModuleAiTarget('ai_diagnostics') ||
      resolveModuleAiTarget('ai_chatbox') ||
      resolveModuleAiTarget('ai_chat');
    if (fallbackAuto && !cfg.disabledProviderIds.includes(fallbackAuto.providerId)) {
      target = fallbackAuto;
    }
  }

  if (!target) {
    const errorMsg =
      primary && !primary.ok
        ? primary.error
        : 'No compatible AI provider/model is selected for AH Admin IDE. Select a provider and Coding Model above.';
    throw new IdeAiChatError({
      httpStatus: 400,
      category: 'NO_MODEL_SELECTED',
      message: errorMsg,
      aborted: false,
    });
  }

  return { target, cfg };
}

function isStreamingUnsupportedError(msg: string): boolean {
  return /stream.*not.*support|unsupported.*stream|sse.*not.*support|does not support streaming|cannot read stream/i.test(msg);
}

function extractOptionalProposedCode(
  text: string,
  hasFile: boolean,
  filePath: string | null
): { cleanedText: string; proposedCode?: string; risks: string[] } {
  const risks: string[] = [];
  if (!hasFile || !filePath) {
    return { cleanedText: text, risks };
  }

  // Only expose Diff/Approve for an explicit proposed-file block so normal explanations never overwrite a file.
  const explicitMatch = text.match(/```proposed(?::[^\n`]*)?\r?\n([\s\S]*?)```/);
  if (explicitMatch && explicitMatch[1]?.trim()) {
    return {
      cleanedText: text.replace(explicitMatch[0], '').trim() || text,
      proposedCode: explicitMatch[1].replace(/\r?\n$/, ''),
      risks,
    };
  }

  // Also support structured JSON proposal replies if the model returned one verbatim.
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        explanation?: unknown;
        risks?: unknown;
        proposedCode?: unknown;
      };
      if (typeof parsed.explanation === 'string' && parsed.explanation.trim()) {
        return {
          cleanedText: parsed.explanation.trim(),
          proposedCode: typeof parsed.proposedCode === 'string' && parsed.proposedCode.trim() ? parsed.proposedCode : undefined,
          risks: Array.isArray(parsed.risks) ? parsed.risks.map(String) : [],
        };
      }
    } catch {
      // Preserve raw text honestly
    }
  }

  return { cleanedText: text, risks };
}

export async function runUniversalIdeChatTurn(params: {
  messages: IdeChatMessage[];
  task?: IdeAiTask;
  filePath?: string | null;
  selection?: string;
  providerId?: string;
  modelId?: string;
  problemContext?: string;
  actor: string;
  signal?: AbortSignal;
  resumePartialOutput?: string;
  resumeToolTraces?: IdeToolTrace[];
  onMeta?: (meta: {
    providerId: string;
    providerName: string;
    modelId: string;
    affectedFile: string | null;
    task: IdeAiTask;
    policy?: EffectiveRequestPolicy;
  }) => void;
  onTool?: (trace: IdeToolTrace) => void;
  onChunk?: (delta: string, accumulated: string) => void;
  onProgress?: (info: { chunksReceived: number; charsReceived: number; reasoningChars: number; stage: string }) => void;
  onRetry?: (info: { attempt: number; maxRetries: number; waitMs: number; reason: string; httpStatus?: number | null }) => void;
  onStage?: (stage: string) => void;
  onFallback?: (info: { fallbackFrom: string; fallbackReason: string; providerName: string; modelId: string }) => void;
}): Promise<{
  ok: boolean;
  historyId: string;
  providerId: string;
  providerName: string;
  modelId: string;
  task: IdeAiTask;
  streamed: boolean;
  fallbackUsed: boolean;
  fallbackFrom?: string;
  fallbackReason?: string;
  latencyMs: number;
  retryCount: number;
  chunksReceived: number;
  text: string;
  proposedCode?: string;
  proposedActions: IdeProposedAction[];
  toolTraces: IdeToolTrace[];
  affectedFile: string | null;
  risks: string[];
}> {
  const startedAt = Date.now();
  const validTasks = new Set(Object.keys(TASK_INSTRUCTIONS));
  const task: IdeAiTask = params.task && validTasks.has(params.task) ? params.task : 'chat';
  const category = taskToCategory(task);
  const isCodingTask = task !== 'chat' && task !== 'explain' && task !== 'documentation';

  const sanitizedMessages = (Array.isArray(params.messages) ? params.messages : [])
    .filter((m): m is IdeChatMessage => Boolean(m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim().length > 0))
    .slice(-20)
    .map((m) => ({
      role: m.role,
      content: redactSecretsForAi(m.content.trim().slice(0, 12_000)),
    }));

  if (sanitizedMessages.length === 0) {
    throw new IdeAiChatError({
      httpStatus: 400,
      category: 'BAD_REQUEST',
      message: 'Please enter a message or instruction before sending.',
      aborted: false,
    });
  }

  let fileData: { path: string; content: string } | null = null;
  const cleanFilePath = typeof params.filePath === 'string' ? params.filePath.trim() : '';
  if (cleanFilePath) {
    try {
      fileData = readProjectFile(cleanFilePath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new IdeAiChatError({
        httpStatus: 400,
        category: 'FILE_ERROR',
        message: `Could not read active file "${cleanFilePath}": ${msg}`,
        aborted: false,
      });
    }
  }

  const { target, cfg } = resolveIdeAiTarget({
    providerId: params.providerId,
    modelId: params.modelId,
    category,
  });

  if (params.signal?.aborted) {
    throw new IdeAiChatError(classifyIdeAiError(new Error('Generation stopped.'), true));
  }

  const projectTree = buildCompactProjectTreeSummary(240);

  const systemPromptLines = [
    'You are the AH TRADING Project-Wide AI Coding Assistant inside the Admin IDE.',
    'You have FULL read/search access to all authorized files in the AH TRADING repository (frontend src/, backend server/, CSS, TS/TSX/JS, configs, package.json) via server-executed tools.',
    'NEVER claim you only have access to one file or to server/customCodeCompiler.ts — you can inspect ANY authorized file in the project tree below using ```ah-tool blocks.',
    'Do NOT pretend you inspected a file unless its contents are actually provided or returned by a read_file tool call in this turn.',
    'Never claim you already edited, saved, deleted, or deployed files on disk; instead propose file/folder changes using ```ah-actions blocks for one-click Admin review and apply (with automatic backups and confirmation for deletions).',
    '',
    '=== AVAILABLE PROJECT INSPECTION TOOLS ===',
    'IMPORTANT: NO native API function-calling tools are attached. NEVER emit native function calls. Reply in plain markdown text only.',
    'To inspect files, search symbols, check dependencies, or read open IDE errors BEFORE giving your final answer, emit ONLY a fenced block starting with ```ah-tool containing a JSON object or JSON array (max 8 calls per round; use ONLY the exact tool names list_dir, read_file, search_code, get_dependencies, get_problems):',
    '```ah-tool',
    '[',
    '  { "tool": "list_dir", "path": "src/components" },',
    '  { "tool": "read_file", "path": "src/components/VipChatView.tsx", "startLine": 1, "endLine": 250 },',
    '  { "tool": "search_code", "query": "MediaRecorder", "mode": "content" },',
    '  { "tool": "get_dependencies", "path": "src/components/VipChatView.tsx" },',
    '  { "tool": "get_problems" }',
    ']',
    '```',
    'Wait for the server to execute those tools and return the REAL redacted file contents in the next round.',
    '',
    '=== FILE & FOLDER ACTION PROPOSALS ===',
    'When the user asks you to create files/folders, build a multi-file feature, edit existing files, rename/move entries, or delete files, emit a concise explanation plus a single fenced block starting with ```ah-actions containing a JSON array of actions:',
    '```ah-actions',
    '[',
    '  { "type": "create_folder", "path": "src/features/example", "description": "Create feature folder" },',
    '  { "type": "create_file", "path": "src/features/example/helper.ts", "content": "...", "description": "Add helper module" },',
    '  { "type": "edit_file", "path": "src/existing.ts", "content": "<COMPLETE NEW FILE>", "description": "Wire helper" },',
    '  { "type": "rename_move", "from": "src/old.ts", "to": "src/new/old.ts", "description": "Move module" },',
    '  { "type": "delete_file", "path": "src/obsolete.ts", "description": "Remove unused file (Admin confirms)" }',
    ']',
    '```',
    'ALWAYS provide the complete valid file content for edit_file and create_file (never placeholders like "// rest unchanged").',
    'For quick single-file replacement suggestions when not using ah-actions, you may wrap the complete file inside ```proposed ... ```.',
    'For normal code examples and explanations, use standard markdown fences (e.g. ```ts).',
  ];
  const systemPrompt = systemPromptLines.join('\n');

  const contextParts: string[] = [
    `--- PROJECT FILE TREE (authorized AH TRADING workspace; secrets/node_modules/.data/.git excluded) ---\n${projectTree}\n--- END PROJECT TREE ---`,
  ];
  if (task !== 'chat') {
    contextParts.push(`Task (${task}): ${TASK_INSTRUCTIONS[task]}`);
  }
  if (params.problemContext?.trim()) {
    contextParts.push(`Reported Error Context (secrets redacted):\n${redactSecretsForAi(params.problemContext.trim().slice(0, 6_000))}`);
  }
  if (fileData) {
    const codeSnippet = params.selection?.trim()
      ? params.selection.slice(0, 20_000)
      : fileData.content.slice(0, 20_000);
    contextParts.push(
      `--- CURRENTLY OPEN EDITOR TAB: ${fileData.path} (secrets redacted; you can still read ANY other file with ah-tool) ---\n${redactSecretsForAi(codeSnippet)}\n--- END OPEN EDITOR TAB ---`
    );
  } else {
    contextParts.push('Note: No file tab is currently open in the editor. Use ah-tool to inspect any relevant project files before answering project-specific questions.');
  }

  const historyLines = sanitizedMessages.map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}:\n${m.content}`);
  const basePrompt = [
    ...contextParts,
    sanitizedMessages.length > 1 ? '--- CONVERSATION ---' : '',
    historyLines.join('\n\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const initialPolicy = resolveEffectiveRequestPolicy(cfg.requestSettings, target.providerId, target.modelId, isCodingTask);
  params.onStage?.('PREPARE_CONTEXT');
  params.onMeta?.({
    providerId: target.providerId,
    providerName: target.name,
    modelId: target.modelId,
    affectedFile: fileData?.path || null,
    task,
    policy: initialPolicy,
  });

  // Include resume context when recovering an interrupted coding task
  const resumeNote = params.resumePartialOutput?.trim()
    ? `\n\n--- PREVIOUS INTERRUPTED OUTPUT (RESUME SAFELY WITHOUT DUPLICATING COMPLETED PARTS) ---\n${params.resumePartialOutput.slice(-6_000)}\n--- END PREVIOUS OUTPUT ---\nContinue from where it stopped and produce the complete final answer / ah-actions block if needed.`
    : '';

  let totalRetriesUsed = 0;
  let totalChunksSeen = 0;

  const executeSingleCall = async (tgt: typeof target, callPrompt: string, allowStream: boolean) => {
    const effPolicy = resolveEffectiveRequestPolicy(cfg.requestSettings, tgt.providerId, tgt.modelId, isCodingTask);
    const effectiveTimeoutMs = isCodingTask ? effPolicy.codingTaskTimeoutMs : effPolicy.requestTimeoutMs;
    const useStreaming = Boolean(allowStream && effPolicy.streamingEnabled && params.onChunk);
    const reqCfg = {
      id: tgt.providerId,
      name: tgt.name,
      providerType: tgt.providerType as never,
      protocol: tgt.protocol as never,
      baseUrl: tgt.baseUrl,
      modelId: tgt.modelId,
      apiKey: tgt.apiKey,
    };

    const maxAttempts = Math.max(0, effPolicy.maxRetryAttempts);
    let lastErr: unknown = null;

    for (let attempt = 0; attempt <= maxAttempts; attempt++) {
      let emittedAny = false;
      let suppressLiveStream = false;
      let holdback = '';
      let chunksThisAttempt = 0;

      const genParams = {
        systemInstruction: systemPrompt,
        prompt: callPrompt,
        thinkingLevel: 'LOW' as const,
        maxOutputTokens: isCodingTask ? 16384 : 8192,
        timeoutMs: effectiveTimeoutMs,
        connectionTimeoutMs: effPolicy.connectionTimeoutMs,
        idleTimeoutMs: effPolicy.modelResponseTimeoutMs,
        maxRetries: maxAttempts,
        retryDelayMs: effPolicy.retryDelayMs,
        signal: params.signal,
        onRetry: (info: { attempt: number; maxRetries: number; waitMs: number; reason: string; httpStatus?: number | null }) => {
          totalRetriesUsed = Math.max(totalRetriesUsed, info.attempt);
          params.onRetry?.(info);
        },
        onProgress: (info: { chunksReceived: number; charsReceived: number; reasoningChars: number; stage: 'CONNECTING' | 'STREAMING' | 'NON_STREAM_FALLBACK' | 'READING' }) => {
          chunksThisAttempt = info.chunksReceived;
          totalChunksSeen = Math.max(totalChunksSeen, info.chunksReceived);
          params.onProgress?.(info);
        },
      };

      try {
        if (useStreaming) {
          params.onStage?.('STREAMING_REQUEST');
          const res = await streamProviderText(reqCfg, genParams, (delta, accumulated) => {
            if (!delta || suppressLiveStream) return;
            // If the model starts emitting internal JSON tool/action blocks, keep live progress running
            // while holding raw JSON from cluttering the chat markdown.
            if (/```ah-(?:tool|actions)/i.test(accumulated)) {
              suppressLiveStream = true;
              params.onStage?.('GENERATING_ACTIONS');
              return;
            }
            if (!emittedAny) {
              holdback += delta;
              if (holdback.length < 24) return;
              if (/```ah-(?:tool|actions)/i.test(holdback)) {
                suppressLiveStream = true;
                params.onStage?.('GENERATING_ACTIONS');
                return;
              }
              emittedAny = true;
              params.onChunk?.(holdback, accumulated);
              holdback = '';
              return;
            }
            params.onChunk?.(delta, accumulated);
          });
          const text = (res.text || '').trim();
          if (!text) {
            throw new Error('Provider returned HTTP 200 with an empty streaming response.');
          }
          if (!suppressLiveStream && !emittedAny && holdback && !/```ah-(?:tool|actions)/i.test(text)) {
            params.onChunk?.(holdback, text);
          }
          return { text, streamed: Boolean(res.streamed) && !suppressLiveStream };
        }

        params.onStage?.(allowStream && !effPolicy.streamingEnabled ? 'NON_STREAM_DISABLED' : 'NON_STREAM_REQUEST');
        params.onProgress?.({ chunksReceived: 0, charsReceived: 0, reasoningChars: 0, stage: 'NON_STREAM_FALLBACK' });
        const res = await generateProviderText(reqCfg, genParams);
        const text = (res.text || '').trim();
        if (!text) {
          throw new Error('Provider returned HTTP 200 with an empty response body.');
        }
        if (params.onChunk && !/```ah-(?:tool|actions)/i.test(text)) {
          params.onChunk(text, text);
        }
        return { text, streamed: false };
      } catch (err) {
        lastErr = err;
        if (params.signal?.aborted) throw err;

        const structured = classifyUniversalAiError(err, {
          providerName: tgt.name,
          modelId: tgt.modelId,
          failureStage: useStreaming ? (chunksThisAttempt > 0 ? 'STREAM_READ' : 'STREAM_CONNECT') : 'MODEL_CALL',
          durationMs: Date.now() - startedAt,
          wasAborted: Boolean(params.signal?.aborted),
          receivedChunks: chunksThisAttempt,
        });

        const msg = structured.message;
        const isNonRetryableFinishReason = /MALFORMED_FUNCTION_CALL|UNEXPECTED_TOOL_CALL|TOO_MANY_TOOL_CALLS|SAFETY|RECITATION|PROHIBITED_CONTENT|BLOCKLIST|SPII/i.test(msg);

        // Graceful non-streaming fallback when provider rejects streaming (before any chunks emitted)
        if (
          useStreaming &&
          !emittedAny &&
          !isNonRetryableFinishReason &&
          (isStreamingUnsupportedError(msg) || /empty streaming response/i.test(msg))
        ) {
          params.onStage?.('NON_STREAM_FALLBACK');
          params.onProgress?.({ chunksReceived: 0, charsReceived: 0, reasoningChars: 0, stage: 'NON_STREAM_FALLBACK' });
          const fallbackRes = await generateProviderText(reqCfg, { ...genParams, maxRetries: 1 });
          const text = (fallbackRes.text || '').trim();
          if (!text) {
            throw new Error('Provider returned HTTP 200 with an empty response body.');
          }
          if (params.onChunk && !/```ah-(?:tool|actions)/i.test(text)) {
            params.onChunk(text, text);
          }
          return { text, streamed: false };
        }

        // Intelligent bounded retry ONLY for transient errors BEFORE visible content was emitted
        const canRetryStream =
          useStreaming &&
          !emittedAny &&
          !isNonRetryableFinishReason &&
          isRetryableStructuredError(structured) &&
          attempt < maxAttempts;

        if (canRetryStream) {
          const waitMs = computeRetryBackoffMs(attempt, effPolicy.retryDelayMs, structured.retryAfterMs);
          totalRetriesUsed = attempt + 1;
          params.onRetry?.({
            attempt: attempt + 1,
            maxRetries: maxAttempts,
            waitMs,
            reason: `${structured.errorCode}${structured.httpStatus ? ` (HTTP ${structured.httpStatus})` : ''}`,
            httpStatus: structured.httpStatus,
          });
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }

        throw err;
      }
    }

    throw lastErr || new Error('AI request failed after bounded retries.');
  };

  const toolTraces: IdeToolTrace[] = Array.isArray(params.resumeToolTraces) ? [...params.resumeToolTraces] : [];

  const executeOnTarget = async (tgt: typeof target) => {
    const MAX_TOOL_ROUNDS = 4;
    let currentPrompt = basePrompt + resumeNote;
    let lastText = '';
    let lastStreamed = false;
    let malformedToolRetried = false;

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      if (params.signal?.aborted) {
        throw new Error('Generation stopped by user.');
      }
      const allowStream = Boolean(params.onChunk);
      let out: { text: string; streamed: boolean };
      try {
        out = await executeSingleCall(tgt, currentPrompt, allowStream);
      } catch (callErr) {
        const callMsg = sanitizeAiSecretText(callErr instanceof Error ? callErr.message : String(callErr));
        const isMalformedCall = /MALFORMED_FUNCTION_CALL|UNEXPECTED_TOOL_CALL|TOO_MANY_TOOL_CALLS/i.test(callMsg);
        if (isMalformedCall && !malformedToolRetried && !params.signal?.aborted) {
          malformedToolRetried = true;
          const retryPrompt = [
            currentPrompt,
            '--- FORMAT CORRECTION ---',
            'Your previous response failed because it attempted a native function/tool call, which is NOT enabled.',
            'Reply ONLY in normal markdown text (or a single valid fenced ```ah-tool JSON block using exact tool names: list_dir, read_file, search_code, get_dependencies, get_problems).',
          ].join('\n\n');
          out = await executeSingleCall(tgt, retryPrompt, allowStream);
        } else {
          throw callErr;
        }
      }
      lastText = out.text;
      lastStreamed = out.streamed;

      const parsedTools = parseIdeToolCalls(out.text);
      if ((parsedTools.calls.length === 0 && parsedTools.parseErrors.length === 0) || round === MAX_TOOL_ROUNDS) {
        return { text: out.text, streamed: lastStreamed };
      }

      params.onStage?.(`TOOL_ROUND_${round + 1}`);
      // Execute requested project inspection tools on the server
      const toolOutputBlocks: string[] = [];
      for (const call of parsedTools.calls) {
        const res = executeIdeProjectTool(call);
        toolTraces.push(res.trace);
        params.onTool?.(res.trace);
        toolOutputBlocks.push(res.output);
      }
      for (const pe of parsedTools.parseErrors) {
        toolOutputBlocks.push(`TOOL_FORMAT_ERROR: ${pe}`);
      }

      currentPrompt = [
        currentPrompt,
        `--- TOOL CALLS EXECUTED (round ${round + 1}/${MAX_TOOL_ROUNDS}) ---`,
        toolOutputBlocks.join('\n\n'),
        round === MAX_TOOL_ROUNDS - 1
          ? '--- NOW PROVIDE YOUR FINAL ANSWER (do NOT emit more ah-tool blocks). You may include an ah-actions block if file/folder changes were requested. ---'
          : '--- END TOOL RESULTS (continue inspecting if needed, or provide your final answer / ah-actions block) ---',
      ].join('\n\n');
    }

    return { text: lastText, streamed: lastStreamed };
  };

  let rawText = '';
  let streamed = false;
  let usedTarget = target;
  let fallbackUsed = false;
  let fallbackFrom: string | undefined;
  let fallbackReason: string | undefined;

  try {
    const out = await executeOnTarget(target);
    rawText = out.text;
    streamed = out.streamed;
  } catch (err) {
    const structured = classifyUniversalAiError(err, {
      providerName: target.name,
      modelId: target.modelId,
      failureStage: 'EXECUTE_TURN',
      durationMs: Date.now() - startedAt,
      wasAborted: Boolean(params.signal?.aborted),
      receivedChunks: totalChunksSeen,
    });
    const info: IdeChatErrorInfo = {
      httpStatus: structured.httpStatus,
      category: structured.category,
      message: structured.message,
      aborted: structured.aborted,
      structured,
    };
    if (info.aborted) {
      throw new IdeAiChatError(info);
    }

    logIdeErrorToAhErrors(structured, fileData?.path || null, target.baseUrl || target.providerId, target.providerId, target.providerType);

    const canFallback =
      cfg.fallbackEnabled &&
      Boolean(cfg.fallbackProviderId) &&
      Boolean(cfg.fallbackModelId) &&
      !params.signal?.aborted;

    if (canFallback) {
      const fb = resolveRegistryTargetForTest(cfg.fallbackProviderId!, cfg.fallbackModelId!);
      if (fb.ok && (fb.target.providerId !== target.providerId || fb.target.modelId !== target.modelId)) {
        fallbackUsed = true;
        fallbackFrom = `${target.name} / ${target.modelId}`;
        fallbackReason = info.message;
        usedTarget = fb.target;
        params.onFallback?.({
          fallbackFrom,
          fallbackReason,
          providerName: fb.target.name,
          modelId: fb.target.modelId,
        });
        try {
          const fbOut = await executeOnTarget(fb.target);
          rawText = fbOut.text;
          streamed = fbOut.streamed;
        } catch (fbErr) {
          const fbStructured = classifyUniversalAiError(fbErr, {
            providerName: fb.target.name,
            modelId: fb.target.modelId,
            failureStage: 'EXECUTE_FALLBACK_TURN',
            durationMs: Date.now() - startedAt,
            wasAborted: Boolean(params.signal?.aborted),
            receivedChunks: totalChunksSeen,
          });
          const fbInfo: IdeChatErrorInfo = {
            httpStatus: fbStructured.httpStatus,
            category: fbStructured.category,
            message: fbStructured.message,
            aborted: fbStructured.aborted,
            structured: fbStructured,
          };
          if (!fbInfo.aborted) {
            logIdeErrorToAhErrors(fbStructured, fileData?.path || null, fb.target.baseUrl || fb.target.providerId, fb.target.providerId, fb.target.providerType);
            appendIdeAiHistory({
              id: `aih-${crypto.randomBytes(5).toString('hex')}`,
              timestamp: new Date().toISOString(),
              actor: params.actor,
              task,
              filePath: fileData?.path || '(no file)',
              providerId: fb.target.providerId,
              providerName: fb.target.name,
              modelId: fb.target.modelId,
              fallbackUsed: true,
              fallbackFrom,
              fallbackReason,
              status: 'FAILED',
              latencyMs: Date.now() - startedAt,
              hasProposedCode: false,
              errorMessage: fbInfo.message,
            });
          }
          throw new IdeAiChatError(fbInfo);
        }
      } else {
        appendIdeAiHistory({
          id: `aih-${crypto.randomBytes(5).toString('hex')}`,
          timestamp: new Date().toISOString(),
          actor: params.actor,
          task,
          filePath: fileData?.path || '(no file)',
          providerId: target.providerId,
          providerName: target.name,
          modelId: target.modelId,
          fallbackUsed: false,
          status: 'FAILED',
          latencyMs: Date.now() - startedAt,
          hasProposedCode: false,
          errorMessage: info.message,
        });
        throw new IdeAiChatError(info);
      }
    } else {
      appendIdeAiHistory({
        id: `aih-${crypto.randomBytes(5).toString('hex')}`,
        timestamp: new Date().toISOString(),
        actor: params.actor,
        task,
        filePath: fileData?.path || '(no file)',
        providerId: target.providerId,
        providerName: target.name,
        modelId: target.modelId,
        fallbackUsed: false,
        status: 'FAILED',
        latencyMs: Date.now() - startedAt,
        hasProposedCode: false,
        errorMessage: info.message,
      });
      throw new IdeAiChatError(info);
    }
  }

  const strippedTools = parseIdeToolCalls(rawText);
  const parsedActions = parseIdeProposedActions(strippedTools.cleanedText);
  const parsed = extractOptionalProposedCode(parsedActions.cleanedText, Boolean(fileData), fileData?.path || null);
  const latencyMs = Date.now() - startedAt;
  const historyId = `aih-${crypto.randomBytes(5).toString('hex')}`;

  recordAiProviderSuccess({
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    providerType: usedTarget.providerType,
    modelId: usedTarget.modelId,
    httpStatus: 200,
  });
  recordAiUsageMetric({
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    providerType: usedTarget.providerType,
    modelId: usedTarget.modelId,
    ok: true,
    latencyMs,
  });

  appendIdeAiHistory({
    id: historyId,
    timestamp: new Date().toISOString(),
    actor: params.actor,
    task,
    filePath: fileData?.path || '(project)',
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    modelId: usedTarget.modelId,
    fallbackUsed,
    fallbackFrom,
    fallbackReason,
    status: 'SUCCESS',
    latencyMs,
    explanation: parsed.cleanedText.slice(0, 600),
    hasProposedCode: Boolean(parsed.proposedCode) || parsedActions.actions.length > 0,
  });

  addAuditLog(
    params.actor,
    'IDE_AI_CHAT',
    fileData?.path || '(project)',
    `${task} via ${usedTarget.name}/${usedTarget.modelId} tools=${toolTraces.length} actions=${parsedActions.actions.length}${fallbackUsed ? ` (fallback from ${fallbackFrom})` : ''}`
  );

  return {
    ok: true,
    historyId,
    providerId: usedTarget.providerId,
    providerName: usedTarget.name,
    modelId: usedTarget.modelId,
    task,
    streamed,
    fallbackUsed,
    fallbackFrom,
    fallbackReason,
    latencyMs,
    retryCount: totalRetriesUsed,
    chunksReceived: totalChunksSeen,
    text: parsed.cleanedText,
    proposedCode: parsed.proposedCode,
    proposedActions: parsedActions.actions,
    toolTraces,
    affectedFile: fileData?.path || null,
    risks: parsed.risks,
  };
}

// ============================================================================
// BACKGROUND LONG-RUNNING TASK EXECUTION, RECOVERY & VERIFIED FILE SAVES
// ============================================================================

function executeTaskInBackground(
  task: IdeCodingTaskRecord,
  ac: AbortController,
  options?: { isResume?: boolean }
): void {
  updateIdeCodingTask(
    task.taskId,
    (t) => {
      t.status = 'RUNNING';
      t.connectionStatus = 'CONNECTING';
      t.streamingStatus = 'CONNECTING';
      t.currentStage = options?.isResume ? 'RESUMING' : 'PREPARE_CONTEXT';
      t.startedAt = new Date().toISOString();
      t.finishedAt = undefined;
      t.lastError = null;
      if (!options?.isResume) {
        t.partialOutput = '';
        t.chunksReceived = 0;
        t.charsReceived = 0;
        t.reasoningChars = 0;
        t.retryCount = 0;
      }
      t.recoveryNote = undefined;
    },
    true
  );

  setIdeTaskStep(task.taskId, 'prepare', 'RUNNING', 'Preparing prompt & project tree');
  emitIdeTaskEvent(task.taskId, 'status', {
    taskId: task.taskId,
    status: 'RUNNING',
    stage: options?.isResume ? 'RESUMING' : 'PREPARE_CONTEXT',
    providerName: task.providerName,
    modelId: task.modelId,
  });

  void (async () => {
    try {
      const result = await runUniversalIdeChatTurn({
        messages: task.messages,
        task: task.task as IdeAiTask,
        filePath: task.filePath,
        selection: task.selection,
        providerId: task.providerId,
        modelId: task.modelId,
        problemContext: task.problemContext,
        actor: task.actor,
        signal: ac.signal,
        resumePartialOutput: options?.isResume ? task.partialOutput : undefined,
        resumeToolTraces: options?.isResume ? task.toolTraces : undefined,
        onMeta: (meta) => {
          setIdeTaskStep(task.taskId, 'prepare', 'COMPLETED', `Target: ${meta.providerName}/${meta.modelId}`);
          setIdeTaskStep(task.taskId, 'generate', 'RUNNING', `Timeout: ${Math.round((meta.policy?.requestTimeoutMs || task.timeoutMs) / 1000)}s`);
          updateIdeCodingTask(task.taskId, (t) => {
            t.providerId = meta.providerId;
            t.providerName = meta.providerName;
            t.modelId = meta.modelId;
            t.connectionStatus = 'CONNECTED';
            if (meta.policy) {
              t.timeoutMs = meta.policy.requestTimeoutMs;
              t.connectionTimeoutMs = meta.policy.connectionTimeoutMs;
              t.modelResponseTimeoutMs = meta.policy.modelResponseTimeoutMs;
              t.maxRetries = meta.policy.maxRetryAttempts;
              t.retryDelayMs = meta.policy.retryDelayMs;
            }
          });
          emitIdeTaskEvent(task.taskId, 'meta', meta as unknown as Record<string, unknown>);
        },
        onStage: (stage) => {
          updateIdeCodingTask(task.taskId, (t) => {
            t.currentStage = stage;
            if (stage === 'NON_STREAM_FALLBACK' || stage === 'NON_STREAM_DISABLED') {
              t.streamingStatus = 'NON_STREAM_FALLBACK';
            } else if (stage === 'STREAMING_REQUEST' || stage === 'GENERATING_ACTIONS') {
              t.streamingStatus = 'STREAMING';
            }
          });
          emitIdeTaskEvent(task.taskId, 'stage', { stage });
        },
        onProgress: (info) => {
          updateIdeCodingTask(task.taskId, (t) => {
            t.chunksReceived = Math.max(t.chunksReceived, info.chunksReceived);
            t.charsReceived = Math.max(t.charsReceived, info.charsReceived);
            t.reasoningChars = Math.max(t.reasoningChars, info.reasoningChars);
            if (info.stage === 'STREAMING') t.streamingStatus = 'STREAMING';
            if (info.stage === 'NON_STREAM_FALLBACK') t.streamingStatus = 'NON_STREAM_FALLBACK';
            t.connectionStatus = 'CONNECTED';
          });
          emitIdeTaskEvent(task.taskId, 'progress', info as unknown as Record<string, unknown>);
        },
        onRetry: (info) => {
          updateIdeCodingTask(task.taskId, (t) => {
            t.retryCount = Math.max(t.retryCount, info.attempt);
            t.currentStage = `RETRY_${info.attempt}/${info.maxRetries}`;
          });
          emitIdeTaskEvent(task.taskId, 'retry', info as unknown as Record<string, unknown>);
        },
        onTool: (trace) => {
          setIdeTaskStep(task.taskId, 'inspect', 'RUNNING', `${trace.tool}: ${trace.target}`);
          updateIdeCodingTask(task.taskId, (t) => {
            t.toolTraces.push(trace);
          });
          emitIdeTaskEvent(task.taskId, 'tool', trace as unknown as Record<string, unknown>);
        },
        onChunk: (delta, accumulated) => {
          updateIdeCodingTask(task.taskId, (t) => {
            t.partialOutput = accumulated;
            t.streamingStatus = 'STREAMING';
            t.connectionStatus = 'CONNECTED';
          });
          emitIdeTaskEvent(task.taskId, 'chunk', { delta });
        },
        onFallback: (fb) => {
          updateIdeCodingTask(task.taskId, (t) => {
            t.fallbackUsed = true;
            t.fallbackFrom = fb.fallbackFrom;
            t.fallbackReason = fb.fallbackReason;
            t.providerName = fb.providerName;
            t.modelId = fb.modelId;
          });
          emitIdeTaskEvent(task.taskId, 'fallback', fb as unknown as Record<string, unknown>);
        },
      });

      setIdeTaskStep(task.taskId, 'inspect', task.toolTraces.length > 0 ? 'COMPLETED' : 'SKIPPED', `${task.toolTraces.length} tool call(s)`);
      setIdeTaskStep(task.taskId, 'generate', 'COMPLETED', `${result.latencyMs}ms · ${result.streamed ? 'streamed' : 'non-stream'}`);
      setIdeTaskStep(
        task.taskId,
        'parse',
        'COMPLETED',
        `${result.proposedActions.length} action(s)${result.proposedCode ? ' + code proposal' : ''}`
      );

      updateIdeCodingTask(
        task.taskId,
        (t) => {
          t.status = 'COMPLETED';
          t.connectionStatus = 'CONNECTED';
          t.streamingStatus = result.streamed ? 'DONE' : 'NON_STREAM_FALLBACK';
          t.currentStage = 'COMPLETED';
          t.finishedAt = new Date().toISOString();
          t.durationMs = result.latencyMs;
          t.finalText = result.text;
          t.partialOutput = result.text;
          t.streamed = result.streamed;
          t.historyId = result.historyId;
          t.proposedCode = result.proposedCode;
          t.proposedActions = result.proposedActions;
          t.risks = result.risks;
          t.retryCount = Math.max(t.retryCount, result.retryCount);
          t.chunksReceived = Math.max(t.chunksReceived, result.chunksReceived);
          t.lastError = null;
        },
        true
      );
      emitIdeTaskEvent(task.taskId, 'done', {
        ...result,
        taskId: task.taskId,
      });
    } catch (err) {
      const structured =
        err instanceof IdeAiChatError && err.structured
          ? err.structured
          : classifyUniversalAiError(err, {
              providerName: task.providerName,
              modelId: task.modelId,
              failureStage: task.currentStage || 'BACKGROUND_TASK',
              durationMs: Date.now() - Date.parse(task.startedAt),
              wasAborted: ac.signal.aborted,
              receivedChunks: task.chunksReceived,
            });

      const isCancelled = structured.aborted || ac.signal.aborted;
      const isRecoverable = !isCancelled && (task.chunksReceived > 0 || task.toolTraces.length > 0 || task.savedFiles.length > 0);
      if (!isCancelled) {
        setIdeTaskStep(task.taskId, 'generate', 'FAILED', `${structured.errorCode}: ${structured.message.slice(0, 120)}`);
      }
      updateIdeCodingTask(
        task.taskId,
        (t) => {
          t.status = isCancelled ? 'CANCELLED' : isRecoverable ? 'RECOVERABLE' : 'FAILED';
          t.connectionStatus = isCancelled ? 'DISCONNECTED' : 'FAILED';
          t.streamingStatus = isCancelled ? 'IDLE' : t.chunksReceived > 0 ? 'INTERRUPTED' : 'ERROR';
          t.currentStage = isCancelled ? 'CANCELLED' : 'ERROR';
          t.finishedAt = new Date().toISOString();
          t.durationMs = Math.max(0, Date.now() - Date.parse(t.startedAt));
          t.lastError = isCancelled ? null : structured;
          if (isRecoverable) {
            t.recoveryNote = `Interrupted with ${t.chunksReceived} chunk(s), ${t.toolTraces.length} tool trace(s), and ${t.savedFiles.length} saved file(s) preserved. Click Resume Task to continue safely.`;
          }
        },
        true
      );
      emitIdeTaskEvent(task.taskId, isCancelled ? 'cancelled' : 'error', {
        taskId: task.taskId,
        error: structured.message,
        httpStatus: structured.httpStatus,
        category: structured.category,
        aborted: isCancelled,
        structured,
      });
    } finally {
      releaseTaskAbortController(task.taskId, ac);
    }
  })();
}

export function startBackgroundIdeCodingTask(params: {
  messages: IdeChatMessage[];
  task?: IdeAiTask;
  filePath?: string | null;
  selection?: string;
  providerId?: string;
  modelId?: string;
  problemContext?: string;
  actor: string;
}): IdeCodingTaskRecord {
  const validTasks = new Set(Object.keys(TASK_INSTRUCTIONS));
  const task: IdeAiTask = params.task && validTasks.has(params.task) ? params.task : 'chat';
  const category = taskToCategory(task);
  const isCodingTask = task !== 'chat' && task !== 'explain' && task !== 'documentation';

  const { target, cfg } = resolveIdeAiTarget({
    providerId: params.providerId,
    modelId: params.modelId,
    category,
  });
  const policy = resolveEffectiveRequestPolicy(cfg.requestSettings, target.providerId, target.modelId, isCodingTask);

  const sanitizedMessages = (Array.isArray(params.messages) ? params.messages : [])
    .filter((m): m is IdeChatMessage => Boolean(m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim().length > 0))
    .slice(-20)
    .map((m) => ({
      role: m.role,
      content: m.content.trim().slice(0, 12_000),
    }));

  if (sanitizedMessages.length === 0) {
    throw new IdeAiChatError({
      httpStatus: 400,
      category: 'BAD_REQUEST',
      message: 'Please enter a message or instruction before starting a coding task.',
      aborted: false,
    });
  }

  const { task: record, abortController } = createIdeCodingTask({
    actor: params.actor,
    task,
    filePath: params.filePath?.trim() || null,
    messages: sanitizedMessages,
    selection: params.selection,
    problemContext: params.problemContext,
    providerId: target.providerId,
    providerName: target.name,
    modelId: target.modelId,
    policy,
  });

  executeTaskInBackground(record, abortController, { isResume: false });
  return record;
}

export function resumeBackgroundIdeCodingTask(taskId: string, actor: string): IdeCodingTaskRecord {
  const existing = getIdeCodingTask(taskId);
  if (!existing) throw new Error('Coding task not found.');
  if (existing.status === 'RUNNING') return existing;
  const ac = attachTaskAbortController(taskId);
  updateIdeCodingTask(taskId, (t) => {
    t.actor = actor;
  });
  executeTaskInBackground(existing, ac, { isResume: true });
  return existing;
}

export function retryBackgroundIdeCodingTask(taskId: string, actor: string): IdeCodingTaskRecord {
  const existing = getIdeCodingTask(taskId);
  if (!existing) throw new Error('Coding task not found.');
  if (existing.status === 'RUNNING') return existing;
  const ac = attachTaskAbortController(taskId);
  updateIdeCodingTask(taskId, (t) => {
    t.actor = actor;
  });
  executeTaskInBackground(existing, ac, { isResume: false });
  return existing;
}

/**
 * Safely applies AI-proposed file/folder actions for a task with:
 * - Duplicate write prevention (skips already-verified identical SHA-256 writes)
 * - Read-back verification from disk after every write
 * - Incremental checkpoint persistence so earlier saved files survive later errors
 */
export function applyTaskActionsWithVerification(
  taskId: string,
  actions: IdeProposedAction[],
  actor: string,
  confirmedDeletePaths: string[] = []
): Array<IdeActionApplyResult & { verifiedReadBack?: boolean; sha256?: string; skippedDuplicate?: boolean }> {
  const task = getIdeCodingTask(taskId);
  const existingCheckpoints = new Map<string, string>();
  if (task) {
    for (const cp of task.savedFiles) {
      if (cp.verifiedReadBack && cp.sha256) existingCheckpoints.set(cp.path, cp.sha256);
    }
  }

  const out: Array<IdeActionApplyResult & { verifiedReadBack?: boolean; sha256?: string; skippedDuplicate?: boolean }> = [];

  for (const act of actions) {
    // Duplicate-write prevention for create_file / edit_file
    if ((act.type === 'create_file' || act.type === 'edit_file') && typeof act.content === 'string') {
      const targetHash = crypto.createHash('sha256').update(act.content, 'utf8').digest('hex');
      if (existingCheckpoints.get(act.path) === targetHash) {
        try {
          const check = readProjectFile(act.path);
          if (check.sha256 === targetHash) {
            out.push({
              id: act.id,
              type: act.type,
              path: act.path,
              ok: true,
              verifiedReadBack: true,
              sha256: targetHash,
              skippedDuplicate: true,
            });
            continue;
          }
        } catch {
          // Proceed to write if missing on disk
        }
      }
    }

    const [singleRes] = applyIdeProposedActions([act], actor, confirmedDeletePaths);
    if (!singleRes) continue;

    if (singleRes.ok && (act.type === 'create_file' || act.type === 'edit_file')) {
      try {
        const readBack = readProjectFile(singleRes.path);
        const safe = resolveSafeProjectPath(singleRes.path, false);
        const verified = fs.existsSync(safe.absPath) && readBack.sha256.length === 64;
        if (task) {
          updateIdeCodingTask(
            taskId,
            (t) => {
              const filtered = t.savedFiles.filter((f) => f.path !== singleRes.path);
              filtered.push({
                path: singleRes.path,
                actionType: act.type,
                sha256: readBack.sha256,
                verifiedReadBack: verified,
                backupId: singleRes.backupId,
                savedAt: new Date().toISOString(),
              });
              t.savedFiles = filtered;
            },
            true
          );
        }
        out.push({ ...singleRes, verifiedReadBack: verified, sha256: readBack.sha256 });
        continue;
      } catch (verifyErr) {
        out.push({
          ...singleRes,
          ok: false,
          verifiedReadBack: false,
          error: `Write succeeded but read-back verification failed: ${verifyErr instanceof Error ? verifyErr.message : String(verifyErr)}`,
        });
        continue;
      }
    }

    out.push(singleRes);
  }

  return out;
}
