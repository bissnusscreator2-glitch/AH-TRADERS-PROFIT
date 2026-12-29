import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  GitCompare,
  History,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Send,
  Settings2,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
  Activity,
  RotateCcw,
} from 'lucide-react';
import { apiFetch, getAuthHeaders } from '../../lib/api';
import type { AnalysisEngineRef } from './AdminIdeTypes';
import AdminIdeRequestMonitor, {
  type IdeRequestSettingsDto,
  type IdeTaskSummaryDto,
  type StructuredErrorDto,
} from './AdminIdeRequestMonitor';

interface ProviderEntry {
  id: string;
  name: string;
  providerType: string;
  protocol: 'gemini' | 'openai' | 'anthropic';
  keyConfigured: boolean;
  apiKeyMasked: string;
  isOllama: boolean;
  ideDisabled: boolean;
  isActiveGlobal: boolean;
  connectionStatus: string;
  lastErrorMessage?: string | null;
}

interface ModelEntry {
  uid: string;
  providerId: string;
  providerName: string;
  modelId: string;
  label: string;
  isConfigured: boolean;
  availabilityStatus: string;
  capabilities?: string[];
}

interface IdeAiConfigState {
  defaultProviderId: string | null;
  defaultModelId: string | null;
  taskModels: Record<string, { providerId: string; modelId: string } | undefined>;
  fallbackEnabled: boolean;
  fallbackProviderId: string | null;
  fallbackModelId: string | null;
  disabledProviderIds: string[];
}

interface IdeAiHistoryItem {
  id: string;
  timestamp: string;
  actor: string;
  task: string;
  filePath: string;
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
}

interface IdeToolTrace {
  tool: string;
  target: string;
  ok: boolean;
  summary: string;
}

interface IdeProposedAction {
  id: string;
  type: 'create_file' | 'edit_file' | 'create_folder' | 'rename_move' | 'delete_file';
  path: string;
  toPath?: string;
  content?: string;
  description?: string;
  exists?: boolean;
  requiresConfirm?: boolean;
  secretWarnings?: Array<{ label: string; count: number }>;
  error?: string;
  applied?: boolean;
  applyError?: string;
}

interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  task?: string;
  taskLabel?: string;
  filePath?: string | null;
  historyId?: string;
  providerName?: string;
  modelId?: string;
  latencyMs?: number;
  streamed?: boolean;
  fallbackUsed?: boolean;
  fallbackFrom?: string;
  fallbackReason?: string;
  proposedCode?: string;
  proposedActions?: IdeProposedAction[];
  toolTraces?: IdeToolTrace[];
  affectedFile?: string | null;
  risks?: string[];
  errorStatus?: number | null;
  errorCategory?: string;
  errorMessage?: string;
  structuredError?: StructuredErrorDto;
  taskId?: string;
  stageLabel?: string;
  chunksReceived?: number;
  reasoningChars?: number;
  retryCount?: number;
  aborted?: boolean;
  streaming?: boolean;
  approved?: boolean;
}

interface TestResult {
  ok: boolean;
  mode: 'connection' | 'coding';
  providerName: string;
  modelId: string;
  httpStatus: number | null;
  latencyMs: number;
  responsePreview?: string;
  errorMessage?: string;
}

interface Props {
  activeFilePath: string | null;
  analysisEngines: AnalysisEngineRef[];
  pendingProblemContext?: string | null;
  onClearProblemContext: () => void;
  onOpenFile: (path: string) => void;
  onPreviewDiff: (originalTitle: string, proposedCode: string, filePath: string) => void;
  onApplyProposed: (filePath: string, proposedCode: string) => void;
  onTreeChanged?: (pathsToRefresh?: string[]) => void;
  onLog: (line: string) => void;
}

const CODING_TASKS = [
  { id: 'explain', label: 'Explain Code' },
  { id: 'generate', label: 'Generate Code' },
  { id: 'fix', label: 'Fix Code' },
  { id: 'bugs', label: 'Find Bugs' },
  { id: 'debug', label: 'Debug Code' },
  { id: 'refactor', label: 'Refactor Code' },
  { id: 'optimize', label: 'Optimize Code' },
  { id: 'typescript', label: 'Improve TypeScript' },
  { id: 'component', label: 'Generate Component' },
  { id: 'api', label: 'Generate API Integration' },
  { id: 'review', label: 'Review File' },
  { id: 'project', label: 'Analyze Architecture' },
  { id: 'security', label: 'Review Security' },
  { id: 'trading_engine', label: 'Improve Trading Engine' },
  { id: 'ict_strategy', label: 'Analyze ICT Strategy' },
  { id: 'analysis_logic', label: 'Improve Analysis Logic' },
  { id: 'tests', label: 'Generate Tests' },
  { id: 'explain_error', label: 'Explain Error' },
  { id: 'documentation', label: 'Generate Docs' },
  { id: 'fix_problem', label: 'Fix Reported Problem' },
] as const;

function makeMsgId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function renderInlineCode(text: string, keyPrefix: string): React.ReactNode[] {
  const parts = text.split(/(`[^`\n]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={`${keyPrefix}-ic-${idx}`}
          className="px-1 py-0.5 rounded bg-[#181510] border border-[#302719] text-[#F5D76E] text-[10px]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={`${keyPrefix}-tx-${idx}`}>{part}</React.Fragment>;
  });
}

function SafeMessageBody({ content, msgId }: { content: string; msgId: string }) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const segments = useMemo(() => {
    const out: Array<{ type: 'text' | 'code'; value: string; lang?: string }> = [];
    const regex = /```([a-zA-Z0-9_.:-]*)\r?\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      if (match.index > lastIndex) {
        out.push({ type: 'text', value: content.slice(lastIndex, match.index) });
      }
      out.push({ type: 'code', lang: match[1] || 'code', value: match[2].replace(/\r?\n$/, '') });
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < content.length) {
      out.push({ type: 'text', value: content.slice(lastIndex) });
    }
    return out;
  }, [content]);

  const handleCopy = (code: string, idx: number) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code).then(() => {
        setCopiedIdx(idx);
        setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1500);
      });
    }
  };

  if (segments.length === 0) return null;

  return (
    <div className="space-y-2 text-[11px] leading-relaxed text-[#E5E5E5] break-words">
      {segments.map((seg, idx) =>
        seg.type === 'code' ? (
          <div key={`${msgId}-cb-${idx}`} className="rounded border border-[#302719] bg-[#040404] overflow-hidden">
            <div className="flex items-center justify-between px-2 py-1 bg-[#12100B] border-b border-[#262017] text-[9px] text-[#A6A6A6]">
              <span>{seg.lang || 'code'}</span>
              <button
                type="button"
                onClick={() => handleCopy(seg.value, idx)}
                className="inline-flex items-center gap-1 hover:text-[#F5D76E] cursor-pointer"
              >
                {copiedIdx === idx ? <Check className="w-2.5 h-2.5 text-[#00D68F]" /> : <Copy className="w-2.5 h-2.5" />}
                <span>{copiedIdx === idx ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="p-2 overflow-x-auto text-[10px] leading-relaxed text-[#F2F2F2] whitespace-pre">
              <code>{seg.value}</code>
            </pre>
          </div>
        ) : (
          <div key={`${msgId}-pt-${idx}`} className="whitespace-pre-wrap">
            {renderInlineCode(seg.value, `${msgId}-pt-${idx}`)}
          </div>
        )
      )}
    </div>
  );
}

export default function AdminIdeAssistantPanel({
  activeFilePath,
  analysisEngines,
  pendingProblemContext,
  onClearProblemContext,
  onOpenFile,
  onPreviewDiff,
  onApplyProposed,
  onTreeChanged,
  onLog,
}: Props) {
  const [subTab, setSubTab] = useState<'ASSIST' | 'MONITOR' | 'PROVIDERS' | 'HISTORY'>('ASSIST');
  const [providers, setProviders] = useState<ProviderEntry[]>([]);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [config, setConfig] = useState<IdeAiConfigState | null>(null);
  const [history, setHistory] = useState<IdeAiHistoryItem[]>([]);
  const [requestSettings, setRequestSettings] = useState<IdeRequestSettingsDto | null>(null);
  const [tasks, setTasks] = useState<IdeTaskSummaryDto[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);

  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [manualModelInput, setManualModelInput] = useState('');
  const [task, setTask] = useState<string>('explain');
  const [prompt, setPrompt] = useState('');
  const [showModelPanel, setShowModelPanel] = useState(true);
  const [showEngines, setShowEngines] = useState(false);

  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [testing, setTesting] = useState<'connection' | 'coding' | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add/Edit provider form (never activates trading engine model)
  const [showAddProv, setShowAddProv] = useState(false);
  const [newProvName, setNewProvName] = useState('');
  const [newProvType, setNewProvType] = useState('custom_openai');
  const [newProvProtocol, setNewProvProtocol] = useState<'openai' | 'anthropic' | 'gemini'>('openai');
  const [newProvBaseUrl, setNewProvBaseUrl] = useState('https://api.openai.com/v1');
  const [newProvModelId, setNewProvModelId] = useState('');
  const [newProvApiKey, setNewProvApiKey] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const activeTaskIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const loadProviders = useCallback(async () => {
    try {
      const res = await apiFetch<{
        ok: boolean;
        config: IdeAiConfigState;
        providers: ProviderEntry[];
        models: ModelEntry[];
      }>('/api/admin/ide/ai/providers');
      setConfig(res.config);
      setProviders(res.providers || []);
      setModels(res.models || []);

      setSelectedProviderId((prev) => {
        if (prev && res.providers.some((p) => p.id === prev)) return prev;
        if (res.config?.defaultProviderId && res.providers.some((p) => p.id === res.config.defaultProviderId)) {
          return res.config.defaultProviderId;
        }
        const firstConfigured = res.providers.find((p) => (p.keyConfigured || p.isOllama) && !p.ideDisabled);
        return firstConfigured?.id || res.providers[0]?.id || '';
      });
      setSelectedModelId((prev) => prev || res.config?.defaultModelId || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI providers.');
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; history: IdeAiHistoryItem[] }>('/api/admin/ide/ai/history');
      setHistory(res.history || []);
    } catch {
      // non-fatal
    }
  }, []);

  const loadRequestSettings = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; settings: IdeRequestSettingsDto }>('/api/admin/ide/ai/request-settings');
      setRequestSettings(res.settings);
    } catch {
      // non-fatal
    }
  }, []);

  const loadTasks = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; tasks: IdeTaskSummaryDto[] }>('/api/admin/ide/ai/tasks');
      setTasks(res.tasks || []);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadProviders();
    void loadHistory();
    void loadRequestSettings();
    void loadTasks();
  }, [loadProviders, loadHistory, loadRequestSettings, loadTasks]);

  useEffect(() => {
    if (pendingProblemContext) {
      setSubTab('ASSIST');
      setTask('fix_problem');
      setPrompt('Investigate the reported error and suggest the minimal safe fix.');
      inputRef.current?.focus();
    }
  }, [pendingProblemContext]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, loading]);

  const providerModels = useMemo(
    () => models.filter((m) => m.providerId === selectedProviderId),
    [models, selectedProviderId]
  );

  useEffect(() => {
    if (providerModels.length > 0 && !providerModels.some((m) => m.modelId === selectedModelId)) {
      setSelectedModelId(providerModels[0].modelId);
    }
  }, [providerModels, selectedModelId]);

  const selectedProvider = providers.find((p) => p.id === selectedProviderId) || null;
  const selectedModelMeta = providerModels.find((m) => m.modelId === selectedModelId) || null;

  const handleRefreshModels = async () => {
    if (!selectedProviderId) return;
    setDiscovering(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        providerName: string;
        httpStatus: number | null;
        latencyMs: number;
        models: Array<{ id: string; label?: string; capabilities: string[] }>;
        errorMessage?: string;
      }>('/api/admin/ide/ai/providers/discover', {
        method: 'POST',
        body: JSON.stringify({ providerId: selectedProviderId }),
      });
      if (!res.ok) {
        setError(`Model discovery failed (${res.httpStatus ?? 'ERR'}): ${res.errorMessage || 'Unknown error'}`);
        return;
      }
      const discovered: ModelEntry[] = (res.models || []).map((m) => ({
        uid: `${selectedProviderId}::${m.id}`,
        providerId: selectedProviderId,
        providerName: res.providerName,
        modelId: m.id,
        label: m.label || m.id,
        isConfigured: true,
        availabilityStatus: 'AVAILABLE',
        capabilities: m.capabilities,
      }));
      setModels((prev) => {
        const keep = prev.filter((m) => m.providerId !== selectedProviderId);
        return [...keep, ...discovered];
      });
      if (discovered.length > 0 && !discovered.some((d) => d.modelId === selectedModelId)) {
        setSelectedModelId(discovered[0].modelId);
      }
      setNotice(`Discovered ${discovered.length} model(s) from ${res.providerName} (${res.latencyMs}ms).`);
      onLog(`[IDE-AI] Discovered ${discovered.length} model(s) from ${res.providerName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Discovery failed.');
    } finally {
      setDiscovering(false);
    }
  };

  const handleAddManualModel = async () => {
    if (!selectedProviderId || !manualModelInput.trim()) return;
    try {
      await apiFetch('/api/admin/ide/ai/manual-model', {
        method: 'POST',
        body: JSON.stringify({ providerId: selectedProviderId, modelId: manualModelInput.trim() }),
      });
      const added = manualModelInput.trim();
      setManualModelInput('');
      setSelectedModelId(added);
      await loadProviders();
      setNotice(`Added manual model ID "${added}" to IDE settings.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save manual model ID.');
    }
  };

  const handleSaveDefaultConfig = async (patch?: Record<string, unknown>) => {
    try {
      const body = patch || {
        defaultProviderId: selectedProviderId || null,
        defaultModelId: selectedModelId || null,
      };
      const res = await apiFetch<{ ok: boolean; config: IdeAiConfigState }>('/api/admin/ide/ai/config', {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      setConfig(res.config);
      setNotice('Saved independent IDE AI configuration (live trading model untouched).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save IDE AI configuration.');
    }
  };

  const handleRunTest = async (mode: 'connection' | 'coding') => {
    if (!selectedProviderId || !selectedModelId) {
      setError('Select a provider and model first.');
      return;
    }
    setTesting(mode);
    setError(null);
    setTestResult(null);
    try {
      const configuredTimeoutMs = requestSettings
        ? Math.min(requestSettings.requestTimeoutMs, mode === 'coding' ? 95_000 : 50_000)
        : mode === 'coding' ? 95_000 : 50_000;
      const res = await apiFetch<TestResult & { ok: boolean }>('/api/admin/ide/ai/test', {
        method: 'POST',
        body: JSON.stringify({ providerId: selectedProviderId, modelId: selectedModelId, mode }),
        signal: AbortSignal.timeout(configuredTimeoutMs),
      });
      setTestResult(res);
      onLog(`[IDE-AI:TEST] ${mode} ${res.providerName}/${res.modelId}: ${res.ok ? 'PASS' : 'FAIL'} (${res.latencyMs}ms)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test failed.');
    } finally {
      setTesting(null);
    }
  };

  const handleStopGeneration = () => {
    const tid = activeTaskIdRef.current;
    if (tid) {
      void apiFetch(`/api/admin/ide/ai/tasks/${encodeURIComponent(tid)}/cancel`, { method: 'POST' })
        .then(() => void loadTasks())
        .catch(() => undefined);
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  };

  const handleClearChat = () => {
    if (loading) handleStopGeneration();
    setMessages([]);
    setError(null);
    setNotice(null);
  };

  const sendChatTurn = async (options?: { taskId?: string; overrideText?: string }) => {
    if (loading) return;
    const activeTask = options?.taskId || 'chat';
    const taskObj = CODING_TASKS.find((t) => t.id === activeTask);
    const trimmedPrompt = (options?.overrideText ?? prompt).trim();

    if (!trimmedPrompt && activeTask === 'chat') {
      setError('Enter a message before sending.');
      return;
    }

    if (!selectedProviderId || !selectedModelId) {
      setError('Select a Coding Provider and Coding Model first.');
      setShowModelPanel(true);
      return;
    }

    const userText =
      trimmedPrompt ||
      (activeFilePath
        ? `${taskObj?.label || activeTask} on ${activeFilePath}`
        : `${taskObj?.label || activeTask} (no file currently open — provide guidance or an example)`);

    const userMsgId = makeMsgId('u');
    const assistantMsgId = makeMsgId('a');
    const nowIso = new Date().toISOString();

    const userEntry: ChatMessageItem = {
      id: userMsgId,
      role: 'user',
      content: userText,
      timestamp: nowIso,
      task: activeTask,
      taskLabel: activeTask !== 'chat' ? taskObj?.label || activeTask : undefined,
      filePath: activeFilePath,
    };

    const assistantPlaceholder: ChatMessageItem = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: nowIso,
      providerName: selectedProvider?.name || selectedProviderId,
      modelId: selectedModelId,
      streaming: true,
    };

    const payloadMessages = [...messages, userEntry]
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim().length > 0 && !m.errorMessage)
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.content }));

    setError(null);
    setNotice(null);
    setMessages((prev) => [...prev, userEntry, assistantPlaceholder]);
    if (options?.overrideText === undefined) setPrompt('');
    setLoading(true);
    setShowModelPanel(false);

    const attachToTaskStream = async (taskId: string, assistantId: string, labelTask: string) => {
      activeTaskIdRef.current = taskId;
      setActiveTaskId(taskId);
      const ac = new AbortController();
      abortRef.current = ac;

      const patchTarget = (patch: Partial<ChatMessageItem>) => {
        setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, ...patch } : m)));
      };

      let accumulated = '';
      let lastSeq = 0;
      let finished = false;
      let reconnects = 0;

      try {
        while (!finished && !ac.signal.aborted && reconnects <= 3) {
          try {
            const res = await fetch(`/api/admin/ide/ai/tasks/${encodeURIComponent(taskId)}/stream?fromSeq=${lastSeq}`, {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              signal: ac.signal,
              headers: {
                ...getAuthHeaders(),
                Accept: 'text/event-stream',
              },
            });

            if (!res.ok || !res.body) {
              throw new Error(`Stream HTTP ${res.status}`);
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            const handleBlock = (block: string) => {
              const lines = block.split(/\r?\n/);
              let eventName = 'message';
              let evId: number | null = null;
              const dataLines: string[] = [];
              for (const line of lines) {
                if (line.startsWith(':')) continue; // keepalive comment
                if (line.startsWith('id:')) {
                  const n = Number(line.slice(3).trim());
                  if (Number.isFinite(n)) evId = n;
                } else if (line.startsWith('event:')) {
                  eventName = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                  dataLines.push(line.slice(5).trim());
                }
              }
              if (evId !== null && evId > lastSeq) lastSeq = evId;
              if (dataLines.length === 0) return;

              let payload: Record<string, unknown>;
              try {
                payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
              } catch {
                return;
              }

              if (eventName === 'snapshot') {
                const snap = payload as unknown as IdeTaskSummaryDto;
                setTasks((prev) => [snap, ...prev.filter((x) => x.taskId !== snap.taskId)].slice(0, 20));
                if (typeof payload.partialOutput === 'string' && payload.partialOutput && !accumulated) {
                  accumulated = payload.partialOutput;
                  patchTarget({ content: accumulated });
                }
                patchTarget({
                  taskId: snap.taskId,
                  providerName: snap.providerName,
                  modelId: snap.modelId,
                  stageLabel: snap.currentStage,
                  chunksReceived: snap.chunksReceived,
                  reasoningChars: snap.reasoningChars,
                  retryCount: snap.retryCount,
                });
                if (snap.status === 'COMPLETED') {
                  finished = true;
                  const finalText = typeof payload.finalText === 'string' ? payload.finalText : accumulated;
                  patchTarget({
                    content: finalText,
                    streaming: false,
                    streamed: snap.streamed,
                    latencyMs: snap.durationMs,
                    proposedCode: typeof payload.proposedCode === 'string' ? payload.proposedCode : undefined,
                    proposedActions: Array.isArray(payload.proposedActions) ? (payload.proposedActions as IdeProposedAction[]) : [],
                    toolTraces: Array.isArray(payload.toolTraces) ? (payload.toolTraces as IdeToolTrace[]) : undefined,
                    risks: Array.isArray(payload.risks) ? payload.risks.map(String) : [],
                    affectedFile: snap.filePath,
                  });
                } else if (snap.status === 'FAILED' || snap.status === 'CANCELLED') {
                  finished = true;
                  patchTarget({
                    streaming: false,
                    aborted: snap.status === 'CANCELLED',
                    errorStatus: snap.lastError?.httpStatus ?? null,
                    errorCategory: snap.lastError?.errorCode || snap.lastError?.category,
                    errorMessage: snap.lastError?.message,
                    structuredError: snap.lastError || undefined,
                  });
                }
              } else if (eventName === 'meta') {
                patchTarget({
                  providerName: String(payload.providerName || selectedProvider?.name || ''),
                  modelId: String(payload.modelId || selectedModelId),
                  affectedFile: typeof payload.affectedFile === 'string' ? payload.affectedFile : null,
                });
              } else if (eventName === 'stage') {
                patchTarget({ stageLabel: String(payload.stage || '') });
              } else if (eventName === 'progress') {
                patchTarget({
                  chunksReceived: typeof payload.chunksReceived === 'number' ? payload.chunksReceived : undefined,
                  reasoningChars: typeof payload.reasoningChars === 'number' ? payload.reasoningChars : undefined,
                  stageLabel: typeof payload.stage === 'string' ? payload.stage : undefined,
                });
              } else if (eventName === 'retry') {
                const attempt = Number(payload.attempt || 1);
                patchTarget({
                  retryCount: attempt,
                  stageLabel: `RETRY ${attempt}/${Number(payload.maxRetries || 1)} (${String(payload.reason || '')})`,
                });
                onLog(`[IDE-AI:RETRY] Attempt ${attempt}/${String(payload.maxRetries || 1)} — ${String(payload.reason || '')}`);
              } else if (eventName === 'tool') {
                const trace: IdeToolTrace = {
                  tool: String(payload.tool || 'tool'),
                  target: String(payload.target || ''),
                  ok: Boolean(payload.ok),
                  summary: String(payload.summary || ''),
                };
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantId ? { ...m, toolTraces: [...(m.toolTraces || []), trace] } : m
                  )
                );
                onLog(`[IDE-AI:TOOL] ${trace.tool}(${trace.target}) -> ${trace.summary}`);
              } else if (eventName === 'chunk') {
                const delta = typeof payload.delta === 'string' ? payload.delta : '';
                if (delta) {
                  accumulated += delta;
                  patchTarget({ content: accumulated, streaming: true });
                }
              } else if (eventName === 'fallback') {
                patchTarget({
                  fallbackUsed: true,
                  fallbackFrom: String(payload.fallbackFrom || ''),
                  fallbackReason: String(payload.fallbackReason || ''),
                  providerName: String(payload.providerName || ''),
                  modelId: String(payload.modelId || ''),
                });
              } else if (eventName === 'done') {
                finished = true;
                const finalText = typeof payload.text === 'string' && payload.text.trim() ? payload.text : accumulated;
                patchTarget({
                  content: finalText,
                  historyId: typeof payload.historyId === 'string' ? payload.historyId : undefined,
                  providerName: String(payload.providerName || selectedProvider?.name || ''),
                  modelId: String(payload.modelId || selectedModelId),
                  latencyMs: typeof payload.latencyMs === 'number' ? payload.latencyMs : undefined,
                  streamed: Boolean(payload.streamed),
                  fallbackUsed: Boolean(payload.fallbackUsed),
                  fallbackFrom: typeof payload.fallbackFrom === 'string' ? payload.fallbackFrom : undefined,
                  fallbackReason: typeof payload.fallbackReason === 'string' ? payload.fallbackReason : undefined,
                  proposedCode: typeof payload.proposedCode === 'string' ? payload.proposedCode : undefined,
                  proposedActions: Array.isArray(payload.proposedActions) ? (payload.proposedActions as IdeProposedAction[]) : [],
                  toolTraces: Array.isArray(payload.toolTraces) ? (payload.toolTraces as IdeToolTrace[]) : undefined,
                  affectedFile: typeof payload.affectedFile === 'string' ? payload.affectedFile : null,
                  risks: Array.isArray(payload.risks) ? payload.risks.map(String) : [],
                  retryCount: typeof payload.retryCount === 'number' ? payload.retryCount : undefined,
                  chunksReceived: typeof payload.chunksReceived === 'number' ? payload.chunksReceived : undefined,
                  stageLabel: 'COMPLETED',
                  streaming: false,
                });
                onLog(
                  `[IDE-AI] ${labelTask}${activeFilePath ? ` (${activeFilePath})` : ''} via ${String(payload.providerName || '')}/${String(
                    payload.modelId || ''
                  )} (${String(payload.latencyMs || 0)}ms).`
                );
              } else if (eventName === 'cancelled') {
                finished = true;
                patchTarget({ content: accumulated, streaming: false, aborted: true, stageLabel: 'CANCELLED' });
                onLog('[IDE-AI] Task cancelled by admin.');
              } else if (eventName === 'error') {
                finished = true;
                const structured = payload.structured as StructuredErrorDto | undefined;
                const errMsg = typeof payload.error === 'string' ? payload.error : structured?.message || 'AI generation failed.';
                const isAborted = Boolean(payload.aborted);
                patchTarget({
                  content: accumulated,
                  streaming: false,
                  aborted: isAborted,
                  errorStatus: typeof payload.httpStatus === 'number' ? payload.httpStatus : structured?.httpStatus ?? null,
                  errorCategory: structured?.errorCode || (typeof payload.category === 'string' ? payload.category : undefined),
                  errorMessage: isAborted ? undefined : errMsg,
                  structuredError: isAborted ? undefined : structured,
                  stageLabel: isAborted ? 'CANCELLED' : 'ERROR',
                });
                if (!isAborted) setError(errMsg);
              }
            };

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const parts = buffer.split(/\r?\n\r?\n/);
              buffer = parts.pop() || '';
              for (const part of parts) {
                if (part.trim()) handleBlock(part);
              }
            }
            if (buffer.trim()) handleBlock(buffer);

            if (!finished && !ac.signal.aborted) {
              // Task may still be running on backend — reconnect cleanly!
              reconnects += 1;
              await new Promise((r) => setTimeout(r, 1200));
            }
          } catch (streamErr) {
            if (ac.signal.aborted) {
              patchTarget({ streaming: false, aborted: true, stageLabel: 'CANCELLED' });
              break;
            }
            reconnects += 1;
            if (reconnects > 3) {
              const msg = streamErr instanceof Error ? streamErr.message : 'Lost connection to background task stream.';
              patchTarget({
                streaming: false,
                errorCategory: 'STREAMING_INTERRUPTED',
                errorMessage: `${msg} (Backend task ${taskId} may still be running — open Monitor to inspect/resume.)`,
                taskId,
              });
              setError(msg);
              break;
            }
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
      } finally {
        abortRef.current = null;
        activeTaskIdRef.current = null;
        setLoading(false);
        void loadHistory();
        void loadTasks();
      }
    };

    try {
      const created = await apiFetch<{ ok: boolean; task: IdeTaskSummaryDto }>('/api/admin/ide/ai/tasks', {
        method: 'POST',
        body: JSON.stringify({
          messages: payloadMessages,
          task: activeTask,
          filePath: activeFilePath || null,
          providerId: selectedProviderId,
          modelId: selectedModelId,
          problemContext: pendingProblemContext || undefined,
        }),
      });
      setTasks((prev) => [created.task, ...prev.filter((x) => x.taskId !== created.task.taskId)].slice(0, 20));
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMsgId ? { ...m, taskId: created.task.taskId, stageLabel: 'QUEUED' } : m))
      );
      await attachToTaskStream(created.task.taskId, assistantMsgId, activeTask);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start AI coding task.';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? { ...m, streaming: false, errorCategory: 'TASK_START_ERROR', errorMessage: msg }
            : m
        )
      );
      setError(msg);
      setLoading(false);
      void loadTasks();
    }
  };

  const handleMonitorCancelTask = async (taskId: string) => {
    try {
      await apiFetch(`/api/admin/ide/ai/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' });
      setNotice(`Cancelled task ${taskId}.`);
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel task.');
    }
  };

  const handleMonitorRetryOrResume = async (taskId: string, mode: 'retry' | 'resume') => {
    if (loading) return;
    try {
      const res = await apiFetch<{ ok: boolean; task: IdeTaskSummaryDto }>(
        `/api/admin/ide/ai/tasks/${encodeURIComponent(taskId)}/${mode}`,
        { method: 'POST' }
      );
      setActiveTaskId(res.task.taskId);
      setSubTab('ASSIST');
      setLoading(true);
      setNotice(`${mode === 'resume' ? 'Resuming' : 'Retrying'} task ${res.task.taskId}...`);
      const initialPartial = mode === 'resume' ? (res.task as { partialOutput?: string }).partialOutput || '' : '';
      const assistantMsgId = makeMsgId('a');
      setMessages((prev) => [
        ...prev,
        {
          id: assistantMsgId,
          role: 'assistant',
          content: initialPartial,
          timestamp: new Date().toISOString(),
          providerName: res.task.providerName,
          modelId: res.task.modelId,
          taskId: res.task.taskId,
          stageLabel: mode === 'resume' ? 'RESUMING' : 'RETRYING',
          streaming: true,
        },
      ]);
      activeTaskIdRef.current = res.task.taskId;
      const ac = new AbortController();
      abortRef.current = ac;
      const streamRes = await fetch(`/api/admin/ide/ai/tasks/${encodeURIComponent(res.task.taskId)}/stream`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: ac.signal,
        headers: { ...getAuthHeaders(), Accept: 'text/event-stream' },
      });
      if (streamRes.ok && streamRes.body) {
        const reader = streamRes.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let acc = initialPartial;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() || '';
          for (const part of parts) {
            const lines = part.split(/\r?\n/);
            let ev = 'message';
            const dl: string[] = [];
            for (const l of lines) {
              if (l.startsWith('event:')) ev = l.slice(6).trim();
              else if (l.startsWith('data:')) dl.push(l.slice(5).trim());
            }
            if (!dl.length) continue;
            try {
              const p = JSON.parse(dl.join('\n')) as Record<string, unknown>;
              if (ev === 'stage') {
                setMessages((prev) => prev.map((m) => (m.id === assistantMsgId ? { ...m, stageLabel: String(p.stage || '') } : m)));
              } else if (ev === 'progress') {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId
                      ? {
                          ...m,
                          chunksReceived: typeof p.chunksReceived === 'number' ? p.chunksReceived : m.chunksReceived,
                          reasoningChars: typeof p.reasoningChars === 'number' ? p.reasoningChars : m.reasoningChars,
                          stageLabel: typeof p.stage === 'string' ? p.stage : m.stageLabel,
                        }
                      : m
                  )
                );
              } else if (ev === 'retry') {
                const attempt = Number(p.attempt || 1);
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId
                      ? { ...m, retryCount: attempt, stageLabel: `RETRY ${attempt}/${Number(p.maxRetries || 1)} (${String(p.reason || '')})` }
                      : m
                  )
                );
              } else if (ev === 'chunk' && typeof p.delta === 'string') {
                acc += p.delta;
                setMessages((prev) => prev.map((m) => (m.id === assistantMsgId ? { ...m, content: acc, streaming: true } : m)));
              } else if (ev === 'cancelled') {
                setMessages((prev) => prev.map((m) => (m.id === assistantMsgId ? { ...m, content: acc, streaming: false, aborted: true, stageLabel: 'CANCELLED' } : m)));
              } else if (ev === 'done') {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId
                      ? {
                          ...m,
                          content: typeof p.text === 'string' && p.text ? p.text : acc,
                          streaming: false,
                          streamed: Boolean(p.streamed),
                          latencyMs: typeof p.latencyMs === 'number' ? p.latencyMs : undefined,
                          proposedCode: typeof p.proposedCode === 'string' ? p.proposedCode : undefined,
                          proposedActions: Array.isArray(p.proposedActions) ? (p.proposedActions as IdeProposedAction[]) : [],
                          toolTraces: Array.isArray(p.toolTraces) ? (p.toolTraces as IdeToolTrace[]) : undefined,
                          retryCount: typeof p.retryCount === 'number' ? p.retryCount : m.retryCount,
                          chunksReceived: typeof p.chunksReceived === 'number' ? p.chunksReceived : m.chunksReceived,
                          stageLabel: 'COMPLETED',
                        }
                      : m
                  )
                );
              } else if (ev === 'error') {
                const structured = p.structured as StructuredErrorDto | undefined;
                const isAborted = Boolean(p.aborted);
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId
                      ? {
                          ...m,
                          content: acc,
                          streaming: false,
                          aborted: isAborted,
                          errorStatus: typeof p.httpStatus === 'number' ? p.httpStatus : structured?.httpStatus ?? null,
                          errorCategory: structured?.errorCode || (typeof p.category === 'string' ? p.category : undefined),
                          errorMessage: isAborted ? undefined : String(p.error || 'Task failed.'),
                          structuredError: isAborted ? undefined : structured,
                          stageLabel: isAborted ? 'CANCELLED' : 'ERROR',
                        }
                      : m
                  )
                );
              }
            } catch {
              // ignore malformed SSE JSON
            }
          }
        }
      }
      await loadTasks();
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${mode} task.`);
    } finally {
      abortRef.current = null;
      activeTaskIdRef.current = null;
      setLoading(false);
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!loading && prompt.trim()) {
        void sendChatTurn({ taskId: 'chat' });
      }
    }
  };

  const handleApproveApply = async (msg: ChatMessageItem) => {
    if (!msg.proposedCode || !msg.affectedFile) return;
    if (!window.confirm(`Apply AI proposed code to editor buffer for "${msg.affectedFile}"? (You still review & Save manually.)`)) {
      return;
    }
    onApplyProposed(msg.affectedFile, msg.proposedCode);
    setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, approved: true } : m)));
    if (msg.historyId) {
      try {
        await apiFetch(`/api/admin/ide/ai/history/${encodeURIComponent(msg.historyId)}/approve`, { method: 'POST' });
        void loadHistory();
      } catch {
        // non-fatal
      }
    }
  };

  const handleApplyActions = async (msgId: string, actionsToApply: IdeProposedAction[]) => {
    const valid = actionsToApply.filter((a) => !a.applied && !a.error);
    if (valid.length === 0) return;

    const confirmedDeletes: string[] = [];
    for (const act of valid) {
      if (act.type === 'delete_file') {
        if (!window.confirm(`Delete "${act.path}"? A backup is created automatically before deletion.`)) {
          return;
        }
        confirmedDeletes.push(act.path);
      } else if ((act.type === 'edit_file' || act.type === 'create_file') && act.exists && valid.length === 1) {
        if (!window.confirm(`Overwrite existing file "${act.path}"? An automatic backup will be created first.`)) {
          return;
        }
      }
    }

    setError(null);
    const msgObj = messages.find((m) => m.id === msgId);
    const applyEndpoint = msgObj?.taskId
      ? `/api/admin/ide/ai/tasks/${encodeURIComponent(msgObj.taskId)}/apply-actions`
      : '/api/admin/ide/ai/actions/apply';
    try {
      const res = await apiFetch<{
        ok: boolean;
        results: Array<{
          id: string;
          ok: boolean;
          path: string;
          toPath?: string;
          type: string;
          backupId?: string | null;
          verifiedReadBack?: boolean;
          skippedDuplicate?: boolean;
          error?: string;
        }>;
      }>(applyEndpoint, {
        method: 'POST',
        body: JSON.stringify({ actions: valid, confirmedDeletePaths: confirmedDeletes }),
      });

      const byId = new Map(res.results.map((r) => [r.id, r]));
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msgId || !m.proposedActions) return m;
          return {
            ...m,
            proposedActions: m.proposedActions.map((a) => {
              const r = byId.get(a.id);
              if (!r) return a;
              return r.ok ? { ...a, applied: true, applyError: undefined } : { ...a, applyError: r.error || 'Failed' };
            }),
          };
        })
      );

      const appliedPaths = res.results
        .filter((r) => r.ok && (r.type === 'create_file' || r.type === 'edit_file' || r.type === 'rename_move'))
        .map((r) => r.toPath || r.path);
      const okCount = res.results.filter((r) => r.ok).length;
      const verifiedCount = res.results.filter((r) => r.verifiedReadBack).length;
      const skippedDupCount = res.results.filter((r) => r.skippedDuplicate).length;
      const detailParts: string[] = [];
      if (verifiedCount > 0) detailParts.push(`${verifiedCount} read-back verified`);
      if (skippedDupCount > 0) detailParts.push(`${skippedDupCount} duplicate skipped`);
      const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(', ')})` : '';
      setNotice(`Applied ${okCount}/${res.results.length} AI file/folder action(s) with automatic backups${detailSuffix}.`);
      onLog(`[IDE-AI:ACTIONS] Applied ${okCount}/${res.results.length} action(s)${detailSuffix}.`);
      onTreeChanged?.(appliedPaths);
      void loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply AI file actions.');
    }
  };

  const handleUpsertProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/admin/ide/ai/providers/upsert', {
        method: 'POST',
        body: JSON.stringify({
          name: newProvName,
          providerType: newProvType,
          protocol: newProvProtocol,
          baseUrl: newProvBaseUrl,
          modelId: newProvModelId,
          apiKey: newProvType === 'ollama' ? '' : newProvApiKey,
        }),
      });
      setNewProvApiKey('');
      setNewProvName('');
      setNewProvModelId('');
      setShowAddProv(false);
      await loadProviders();
      setNotice('Provider added to shared manager (live trading engine model untouched).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save provider.');
    }
  };

  const toggleProviderDisabled = async (providerId: string) => {
    if (!config) return;
    const set = new Set(config.disabledProviderIds || []);
    if (set.has(providerId)) set.delete(providerId);
    else set.add(providerId);
    await handleSaveDefaultConfig({ disabledProviderIds: Array.from(set) });
    await loadProviders();
  };

  return (
    <div className="flex flex-col h-full min-h-0 text-xs font-mono text-[#E5E5E5]">
      {/* Sub-navigation */}
      <div className="px-2 py-1.5 border-b border-[#221D15] flex items-center gap-1 shrink-0 bg-[#080808]">
        {(
          [
            { id: 'ASSIST', label: 'Code AI', icon: Bot },
            { id: 'MONITOR', label: 'Monitor', icon: Activity },
            { id: 'PROVIDERS', label: 'Providers', icon: Settings2 },
            { id: 'HISTORY', label: `History`, icon: History },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setSubTab(t.id);
                if (t.id === 'HISTORY') void loadHistory();
                if (t.id === 'MONITOR') {
                  void loadTasks();
                  void loadRequestSettings();
                }
              }}
              className={`flex-1 h-6 rounded text-[9px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer ${
                subTab === t.id ? 'bg-[#1A1710] text-[#F5D76E] border border-[#D4AF37]/50' : 'text-[#9A9A9A] hover:text-white'
              }`}
            >
              <Icon className="w-3 h-3" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === 'ASSIST' && (
        <div className="flex flex-col flex-1 min-h-0">
          {/* Compact Top Model Selector Header (collapsible so chat gets max space) */}
          <div className="shrink-0 border-b border-[#221D15] bg-[#060606] px-2 py-1.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() => setShowModelPanel((v) => !v)}
                className="flex-1 min-w-0 flex items-center gap-1 text-left text-[10px] text-[#F5D76E] hover:text-white cursor-pointer"
                title="Toggle Coding Provider & Model settings"
              >
                {showModelPanel ? <ChevronUp className="w-3 h-3 shrink-0" /> : <ChevronDown className="w-3 h-3 shrink-0" />}
                <span className="font-bold truncate">
                  {selectedProvider ? selectedProvider.name : 'Select Provider'} · {selectedModelId || 'No Model'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void loadProviders()}
                className="text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer p-0.5"
                title="Sync from AI Provider Manager"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={handleClearChat}
                disabled={messages.length === 0 && !loading}
                className="text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer p-0.5 disabled:opacity-30"
                title="Clear Chat"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>

            {showModelPanel && (
              <div className="space-y-1.5 pt-0.5">
                <div className="text-[9px] text-[#8E8E8E] leading-snug">
                  Independent IDE model selection (never alters live trading AI). Secret values are redacted before sending.
                </div>

                <select
                  value={selectedProviderId}
                  onChange={(e) => setSelectedProviderId(e.target.value)}
                  className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.providerType}){p.ideDisabled ? ' [DISABLED]' : p.keyConfigured || p.isOllama ? '' : ' [NO KEY]'}
                    </option>
                  ))}
                </select>

                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[#A6A6A6]">Coding Model</span>
                  <button
                    type="button"
                    disabled={discovering || !selectedProviderId}
                    onClick={() => void handleRefreshModels()}
                    className="text-[#F5D76E] hover:underline cursor-pointer text-[9px] disabled:opacity-40"
                  >
                    {discovering ? 'Discovering...' : 'Refresh Models'}
                  </button>
                </div>
                <select
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
                >
                  {providerModels.length === 0 ? (
                    <option value="">No discovered models yet — refresh or enter ID below</option>
                  ) : (
                    providerModels.map((m) => (
                      <option key={m.uid} value={m.modelId}>{m.modelId}</option>
                    ))
                  )}
                </select>

                {selectedModelMeta?.capabilities && selectedModelMeta.capabilities.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {selectedModelMeta.capabilities.slice(0, 5).map((cap) => (
                      <span key={cap} className="px-1.5 py-0.5 rounded bg-[#14120D] border border-[#302719] text-[8px] text-[#A6A6A6]">
                        {cap}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex gap-1">
                  <input
                    value={manualModelInput}
                    onChange={(e) => setManualModelInput(e.target.value)}
                    placeholder="Manual model ID..."
                    className="flex-1 h-6 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
                  />
                  <button type="button" onClick={() => void handleAddManualModel()} className="h-6 px-2 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] text-[9px] cursor-pointer">
                    Use
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1">
                  <button
                    type="button"
                    disabled={Boolean(testing) || !selectedProviderId || !selectedModelId}
                    onClick={() => void handleRunTest('connection')}
                    className="h-6 rounded border border-[#302719] bg-[#111] hover:border-[#D4AF37] text-[9px] text-[#E5E5E5] cursor-pointer disabled:opacity-35 inline-flex items-center justify-center gap-0.5"
                  >
                    <Zap className="w-2.5 h-2.5 text-[#00D68F]" />
                    <span>{testing === 'connection' ? '...' : 'Conn Test'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(testing) || !selectedProviderId || !selectedModelId}
                    onClick={() => void handleRunTest('coding')}
                    className="h-6 rounded border border-[#302719] bg-[#111] hover:border-[#D4AF37] text-[9px] text-[#E5E5E5] cursor-pointer disabled:opacity-35 inline-flex items-center justify-center gap-0.5"
                  >
                    <Play className="w-2.5 h-2.5 text-[#F5D76E]" />
                    <span>{testing === 'coding' ? '...' : 'Code Test'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!selectedProviderId || !selectedModelId}
                    onClick={() => void handleSaveDefaultConfig()}
                    className="h-6 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[9px] text-[#F5D76E] font-bold cursor-pointer disabled:opacity-35 inline-flex items-center justify-center gap-0.5"
                  >
                    <Save className="w-2.5 h-2.5" />
                    <span>Save</span>
                  </button>
                </div>

                {testResult && (
                  <div className={`p-1.5 rounded border text-[9px] space-y-0.5 ${testResult.ok ? 'bg-[#0B1C16] border-[#00D68F]/40 text-[#00D68F]' : 'bg-[#1F0B0D] border-[#FF4D5A]/40 text-[#FF4D5A]'}`}>
                    <div className="font-bold flex items-center gap-1">
                      {testResult.ok ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                      <span>{testResult.mode.toUpperCase()} {testResult.ok ? 'PASS' : 'FAIL'} · HTTP {testResult.httpStatus ?? '—'} · {testResult.latencyMs}ms</span>
                    </div>
                    {testResult.responsePreview && <div className="text-[#D4D4D4] truncate">{testResult.responsePreview}</div>}
                    {testResult.errorMessage && <div className="text-[#FF8A92] break-words">{testResult.errorMessage}</div>}
                  </div>
                )}

                {selectedProvider && !selectedProvider.keyConfigured && !selectedProvider.isOllama && (
                  <div className="text-[9px] text-[#FBBF24]">
                    No API key configured for {selectedProvider.name}. Add it in Admin AI Providers or the Providers tab.
                  </div>
                )}

                {analysisEngines.length > 0 && (
                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() => setShowEngines((v) => !v)}
                      className="text-[9px] text-[#F5D76E] inline-flex items-center gap-1 hover:underline cursor-pointer"
                    >
                      <Sparkles className="w-2.5 h-2.5" />
                      <span>Analysis Engines ({analysisEngines.length})</span>
                    </button>
                    {showEngines && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {analysisEngines.map((eng) => (
                          <button
                            key={eng.id}
                            type="button"
                            onClick={() => onOpenFile(eng.path)}
                            className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[9px] text-[#CCCCCC] hover:text-[#F5D76E] cursor-pointer"
                          >
                            {eng.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Active file context indicator */}
            <div className="flex items-center justify-between gap-1 text-[9px] text-[#8E8E8E]">
              <span className="truncate">
                Context: <span className={activeFilePath ? 'text-[#F5D76E]' : 'text-[#A6A6A6]'}>{activeFilePath || 'General chat (no file open)'}</span>
              </span>
              {messages.length > 0 && (
                <button type="button" onClick={handleClearChat} className="text-[#A6A6A6] hover:text-[#F5D76E] shrink-0 cursor-pointer">
                  Clear Chat
                </button>
              )}
            </div>
          </div>

          {/* Alerts / Pending Error Context */}
          {(notice || error || pendingProblemContext) && (
            <div className="shrink-0 px-2 pt-1.5 space-y-1">
              {notice && (
                <div className="p-1.5 rounded bg-[#0B1C16] border border-[#00D68F]/40 text-[#00D68F] text-[10px] flex justify-between gap-1">
                  <span>{notice}</span>
                  <button type="button" onClick={() => setNotice(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
                </div>
              )}
              {error && (
                <div className="p-1.5 rounded bg-[#1F0B0D] border border-[#FF4D5A]/40 text-[#FF4D5A] text-[10px] flex justify-between gap-1 break-words">
                  <span>{error}</span>
                  <button type="button" onClick={() => setError(null)} className="shrink-0 cursor-pointer"><X className="w-3 h-3" /></button>
                </div>
              )}
              {pendingProblemContext && (
                <div className="p-1.5 rounded border border-[#FF4D5A]/40 bg-[#1B0A0C] text-[9px] space-y-0.5">
                  <div className="flex items-center justify-between text-[#FF4D5A] font-bold">
                    <span className="inline-flex items-center gap-1"><ShieldAlert className="w-3 h-3" /> Error Context Attached</span>
                    <button type="button" onClick={onClearProblemContext} className="cursor-pointer"><X className="w-3 h-3" /></button>
                  </div>
                  <div className="text-[#E5E5E5] line-clamp-2 break-words">{pendingProblemContext}</div>
                </div>
              )}
            </div>
          )}

          {/* Chat Conversation Transcript */}
          <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2.5">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-3 py-6 text-[#8E8E8E] space-y-2">
                <Bot className="w-7 h-7 text-[#D4AF37]/70" />
                <div className="text-[11px] font-bold text-[#D9C896]">AI Coding Assistant</div>
                <div className="text-[10px] leading-relaxed">
                  Project-wide Coding AI ({selectedProvider?.name || 'none'} · {selectedModelId || 'select model'}). Inspects authorized project files, searches code, and proposes multi-file/folder actions with Diff &amp; automatic backups.
                </div>
                <div className="flex flex-wrap justify-center gap-1 pt-1">
                  {[
                    'Map the VIP chat voice recording flow across frontend & backend',
                    'Search the project for any unused or broken imports',
                    'Write a safe async retry helper in TS',
                  ].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => {
                        setPrompt(sample);
                        inputRef.current?.focus();
                      }}
                      className="px-2 py-1 rounded border border-[#302719] bg-[#0B0A07] hover:border-[#D4AF37]/60 text-[9px] text-[#CFCFCF] cursor-pointer"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`rounded border p-2 space-y-1.5 ${
                    msg.role === 'user'
                      ? 'bg-[#14120D] border-[#D4AF37]/35 ml-4'
                      : msg.errorMessage
                      ? 'bg-[#1B0A0C] border-[#FF4D5A]/40 mr-1'
                      : 'bg-[#090909] border-[#262017] mr-1'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[9px]">
                    <span className={msg.role === 'user' ? 'font-bold text-[#F5D76E]' : 'font-bold text-[#00D68F]'}>
                      {msg.role === 'user' ? 'You' : `${msg.providerName || 'AI'} · ${msg.modelId || ''}`}
                    </span>
                    <span className="text-[#7E7E7E]">
                      {msg.latencyMs !== undefined ? `${msg.latencyMs}ms` : ''}
                      {msg.streamed ? ' · streamed' : ''}
                    </span>
                  </div>

                  {msg.role === 'user' && (msg.taskLabel || msg.filePath) && (
                    <div className="flex flex-wrap gap-1 text-[8px] text-[#A6A6A6]">
                      {msg.taskLabel && (
                        <span className="px-1.5 py-0.5 rounded bg-[#1E1A12] border border-[#3A3020] text-[#F5D76E]">
                          {msg.taskLabel}
                        </span>
                      )}
                      {msg.filePath && (
                        <span className="px-1.5 py-0.5 rounded bg-[#0D0D0D] border border-[#2A2318] truncate max-w-full">
                          {msg.filePath}
                        </span>
                      )}
                    </div>
                  )}

                  {msg.fallbackUsed && (
                    <div className="p-1.5 rounded bg-[#1A1308] border border-[#F59E0B]/40 text-[#FBBF24] text-[9px]">
                      Fallback used from {msg.fallbackFrom}: {msg.fallbackReason}
                    </div>
                  )}

                  {msg.toolTraces && msg.toolTraces.length > 0 && (
                    <div className="space-y-0.5 rounded bg-[#050505] border border-[#221D15] p-1.5 text-[9px]">
                      <div className="text-[#A6A6A6] font-bold">Project files inspected ({msg.toolTraces.length}):</div>
                      <div className="flex flex-wrap gap-1">
                        {msg.toolTraces.map((tr, i) => (
                          <span
                            key={`${msg.id}-tr-${i}`}
                            title={tr.summary}
                            className={`px-1.5 py-0.5 rounded border font-mono ${
                              tr.ok
                                ? 'border-[#00D68F]/35 bg-[#0B1C16] text-[#8CE9C8]'
                                : 'border-[#FF4D5A]/35 bg-[#1F0B0D] text-[#FF8A92]'
                            }`}
                          >
                            {tr.tool}: {tr.target || 'all'}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {msg.content && <SafeMessageBody content={msg.content} msgId={msg.id} />}

                  {msg.proposedActions && msg.proposedActions.length > 0 && (
                    <div className="space-y-1.5 rounded border border-[#D4AF37]/45 bg-[#0B0906] p-2 text-[9px]">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-[#F5D76E]">
                          Proposed File/Folder Actions ({msg.proposedActions.length})
                        </span>
                        {msg.proposedActions.some((a) => !a.applied && !a.error && a.type !== 'delete_file') && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleApplyActions(
                                msg.id,
                                (msg.proposedActions || []).filter((a) => a.type !== 'delete_file' && !a.applied && !a.error)
                              )
                            }
                            className="px-2 py-0.5 rounded bg-[#00D68F] text-[#050505] font-bold cursor-pointer"
                          >
                            Apply All Safe
                          </button>
                        )}
                      </div>
                      <div className="space-y-1">
                        {msg.proposedActions.map((act) => (
                          <div key={act.id} className="rounded border border-[#262017] bg-[#050505] p-1.5 space-y-1">
                            <div className="flex items-center justify-between gap-1">
                              <span
                                className={`px-1 py-0.5 rounded text-[8px] font-bold uppercase ${
                                  act.type === 'delete_file'
                                    ? 'bg-[#2A0D10] text-[#FF8A92]'
                                    : act.type === 'create_folder'
                                    ? 'bg-[#1D180E] text-[#F5D76E]'
                                    : 'bg-[#0B1C16] text-[#00D68F]'
                                }`}
                              >
                                {act.type.replace('_', ' ')}
                              </span>
                              <span className="flex-1 truncate text-[#E5E5E5] font-mono">
                                {act.path}
                                {act.toPath ? ` → ${act.toPath}` : ''}
                              </span>
                              {act.applied ? (
                                <span className="text-[#00D68F] font-bold">APPLIED</span>
                              ) : act.error ? (
                                <span className="text-[#FF4D5A] font-bold">BLOCKED</span>
                              ) : (
                                <div className="flex items-center gap-1 shrink-0">
                                  {(act.type === 'edit_file' || act.type === 'create_file') && act.content !== undefined && (
                                    <button
                                      type="button"
                                      onClick={() => onPreviewDiff(`AI ${act.type} (${act.path})`, act.content!, act.path)}
                                      className="px-1.5 py-0.5 rounded border border-[#D4AF37]/50 text-[#F5D76E] cursor-pointer"
                                    >
                                      Diff
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void handleApplyActions(msg.id, [act])}
                                    className={`px-1.5 py-0.5 rounded font-bold cursor-pointer ${
                                      act.type === 'delete_file'
                                        ? 'bg-[#FF4D5A] text-[#050505]'
                                        : 'bg-[#D4AF37] text-[#050505]'
                                    }`}
                                  >
                                    {act.type === 'delete_file' ? 'Delete' : 'Apply'}
                                  </button>
                                </div>
                              )}
                            </div>
                            {act.description && <div className="text-[#9E9E9E]">{act.description}</div>}
                            {act.error && <div className="text-[#FF8A92]">{act.error}</div>}
                            {act.applyError && <div className="text-[#FF8A92]">Apply failed: {act.applyError}</div>}
                            {act.secretWarnings && act.secretWarnings.length > 0 && (
                              <div className="text-[#FBBF24]">Secret check: {act.secretWarnings.map((w) => `${w.label} x${w.count}`).join(', ')}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {msg.streaming && (
                    <div className="inline-flex flex-wrap items-center gap-1.5 text-[10px] text-[#F5D76E]">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>
                        {msg.stageLabel || (msg.content ? 'Streaming response...' : `Waiting for ${msg.modelId || 'model'}...`)}
                        {typeof msg.chunksReceived === 'number' && msg.chunksReceived > 0 ? ` · ${msg.chunksReceived} ch` : ''}
                        {typeof msg.reasoningChars === 'number' && msg.reasoningChars > 0 ? ` · thinking ${msg.reasoningChars}ch` : ''}
                        {typeof msg.retryCount === 'number' && msg.retryCount > 0 ? ` · retry ${msg.retryCount}` : ''}
                      </span>
                    </div>
                  )}

                  {msg.aborted && (
                    <div className="text-[9px] text-[#FBBF24] font-bold">Generation stopped.</div>
                  )}

                  {msg.errorMessage && (
                    <div className="space-y-1 text-[10px] text-[#FF8A92] break-words">
                      <div className="font-bold flex items-center gap-1 text-[#FF4D5A]">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>
                          {msg.structuredError?.errorCode || msg.errorCategory || 'ERROR'}
                          {msg.errorStatus ? ` · HTTP ${msg.errorStatus}` : ''}
                          {msg.structuredError?.source ? ` · ${msg.structuredError.source}` : ''}
                        </span>
                      </div>
                      <div>{msg.errorMessage}</div>
                      {msg.structuredError?.romanUrduExplanation && (
                        <div className="text-[9px] text-[#FBBF24]">
                          Roman Urdu: {msg.structuredError.romanUrduExplanation}
                        </div>
                      )}
                      {msg.structuredError?.suggestedSolution && (
                        <div className="text-[9px] text-[#8CE9C8]">
                          Fix: {msg.structuredError.suggestedSolution}
                        </div>
                      )}
                      {msg.taskId && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          <button
                            type="button"
                            onClick={() => void handleMonitorRetryOrResume(msg.taskId!, 'retry')}
                            className="px-2 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-bold text-[9px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-2.5 h-2.5" /> Retry
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleMonitorRetryOrResume(msg.taskId!, 'resume')}
                            className="px-2 py-0.5 rounded bg-[#00D68F] text-[#050505] font-bold text-[9px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Play className="w-2.5 h-2.5" /> Resume
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTaskId(msg.taskId!);
                              setSubTab('MONITOR');
                            }}
                            className="px-2 py-0.5 rounded border border-[#302719] text-[#F5D76E] text-[9px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Activity className="w-2.5 h-2.5" /> Monitor
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {msg.risks && msg.risks.length > 0 && (
                    <div className="space-y-0.5 text-[9px] text-[#FBBF24]">
                      <div className="font-bold">Risks to review:</div>
                      {msg.risks.map((r, i) => <div key={i}>• {r}</div>)}
                    </div>
                  )}

                  {msg.proposedCode && msg.affectedFile && (
                    <div className="flex gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => onPreviewDiff(`AI Proposal (${msg.affectedFile})`, msg.proposedCode!, msg.affectedFile!)}
                        className="flex-1 h-7 rounded border border-[#D4AF37]/60 text-[#F5D76E] text-[10px] inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <GitCompare className="w-3 h-3" />
                        <span>Diff</span>
                      </button>
                      <button
                        type="button"
                        disabled={msg.approved}
                        onClick={() => void handleApproveApply(msg)}
                        className="flex-1 h-7 rounded bg-[#00D68F] text-[#050505] font-bold text-[10px] inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3 h-3" />
                        <span>{msg.approved ? 'Approved' : 'Approve'}</span>
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Pinned Bottom Task + Multiline Chat Input + Send / Stop */}
          <div className="shrink-0 border-t border-[#2A2318] bg-[#080808] p-2 space-y-1.5">
            <div className="flex gap-1">
              <select
                value={task}
                onChange={(e) => setTask(e.target.value)}
                aria-label="Coding task"
                className="flex-1 min-w-0 h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
              >
                {CODING_TASKS.map((t) => (
                  <option key={t.id} value={t.id}>{t.label}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={loading}
                onClick={() => void sendChatTurn({ taskId: task })}
                className="h-6 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] font-bold text-[9px] inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-40"
                title="Run selected AI Coding Task in chat"
              >
                <Play className="w-2.5 h-2.5" />
                <span>Run Task</span>
              </button>
            </div>

            <textarea
              ref={inputRef}
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder="Ask AI to explain, fix, write or improve code..."
              className="w-full p-2 rounded bg-[#050505] border border-[#302719] text-[11px] text-[#F5F5F5] placeholder-[#7A7A7A] resize-y min-h-[58px] max-h-[160px] focus:outline-none focus:border-[#D4AF37]"
            />

            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[9px] text-[#7E7E7E] truncate">
                Enter to send · Shift+Enter newline
              </span>
              <div className="flex items-center gap-1 shrink-0">
                {loading && (
                  <button
                    type="button"
                    onClick={handleStopGeneration}
                    className="h-7 px-2.5 rounded border border-[#FF4D5A]/60 bg-[#1F0B0D] hover:bg-[#FF4D5A] hover:text-[#050505] text-[#FF8A92] font-bold text-[10px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    <span>Stop</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={loading || !prompt.trim()}
                  onClick={() => void sendChatTurn({ taskId: 'chat' })}
                  className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold text-[10px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                  <span>Send</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab !== 'ASSIST' && (
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5">
          {notice && (
            <div className="p-1.5 rounded bg-[#0B1C16] border border-[#00D68F]/40 text-[#00D68F] text-[10px] flex justify-between gap-1">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
            </div>
          )}
          {error && (
            <div className="p-2 rounded bg-[#1F0B0D] border border-[#FF4D5A]/40 text-[#FF4D5A] text-[10px] break-words">
              {error}
            </div>
          )}

          {subTab === 'MONITOR' && (
            <AdminIdeRequestMonitor
              selectedProviderId={selectedProviderId}
              selectedProviderName={selectedProvider?.name || selectedProviderId}
              selectedModelId={selectedModelId}
              settings={requestSettings}
              activeTask={tasks.find((t) => t.taskId === activeTaskId) || tasks[0] || null}
              tasks={tasks}
              onSettingsUpdated={(next) => setRequestSettings(next)}
              onRefreshTasks={() => void loadTasks()}
              onCancelTask={(tid) => void handleMonitorCancelTask(tid)}
              onRetryTask={(tid) => void handleMonitorRetryOrResume(tid, 'retry')}
              onResumeTask={(tid) => void handleMonitorRetryOrResume(tid, 'resume')}
              onSelectTask={(tid) => setActiveTaskId(tid)}
            />
          )}

          {subTab === 'PROVIDERS' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-[#F5D76E]">Synchronized Providers</span>
                <button
                  type="button"
                  onClick={() => setShowAddProv((v) => !v)}
                  className="px-2 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-bold text-[9px] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add
                </button>
              </div>

              {showAddProv && (
                <form onSubmit={handleUpsertProvider} className="p-2 rounded bg-[#050505] border border-[#D4AF37]/40 space-y-1.5 text-[10px]">
                  <div className="text-[#F5D76E] font-bold">Add Compatible Provider (Trading model unchanged)</div>
                  <input required value={newProvName} onChange={(e) => setNewProvName(e.target.value)} placeholder="Name (e.g. Groq Coding)" className="w-full h-6 px-2 rounded bg-[#0B0B0B] border border-[#302719] text-[#F5F5F5]" />
                  <div className="grid grid-cols-2 gap-1">
                    <select value={newProvType} onChange={(e) => setNewProvType(e.target.value)} className="h-6 px-1 rounded bg-[#0B0B0B] border border-[#302719] text-[#F5F5F5]">
                      <option value="custom_openai">OpenAI-Compatible</option>
                      <option value="openrouter">OpenRouter</option>
                      <option value="groq">Groq</option>
                      <option value="zhipu">Z AI / Zhipu AI</option>
                      <option value="cloudflare">Cloudflare Workers AI</option>
                      <option value="nvidia">NVIDIA NIM</option>
                      <option value="cohere">Cohere</option>
                      <option value="kilocode">Kilo Code</option>
                      <option value="kiosapi">KiosAPI</option>
                      <option value="gurouter">GuRouter</option>
                      <option value="xkiro">xKiro</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="ollama">Ollama (Local, No Key)</option>
                    </select>
                    <select value={newProvProtocol} onChange={(e) => setNewProvProtocol(e.target.value as 'openai' | 'anthropic' | 'gemini')} className="h-6 px-1 rounded bg-[#0B0B0B] border border-[#302719] text-[#F5F5F5]">
                      <option value="openai">OpenAI format</option>
                      <option value="gemini">Gemini format</option>
                      <option value="anthropic">Anthropic format</option>
                    </select>
                  </div>
                  <input required value={newProvBaseUrl} onChange={(e) => setNewProvBaseUrl(e.target.value)} placeholder="Base URL" className="w-full h-6 px-2 rounded bg-[#0B0B0B] border border-[#302719] text-[#F5F5F5]" />
                  <input required value={newProvModelId} onChange={(e) => setNewProvModelId(e.target.value)} placeholder="Model ID" className="w-full h-6 px-2 rounded bg-[#0B0B0B] border border-[#302719] text-[#F5F5F5]" />
                  {newProvType !== 'ollama' && (
                    <input required type="password" value={newProvApiKey} onChange={(e) => setNewProvApiKey(e.target.value)} placeholder="API Key (stored server-side only)" className="w-full h-6 px-2 rounded bg-[#0B0B0B] border border-[#302719] text-[#F5F5F5]" />
                  )}
                  <button type="submit" className="w-full h-6 rounded bg-[#00D68F] text-[#050505] font-bold cursor-pointer">Save Provider</button>
                </form>
              )}

              <div className="space-y-1.5">
                {providers.map((p) => (
                  <div key={p.id} className="p-2 rounded bg-[#060606] border border-[#221D15] text-[10px] space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-[#F5D76E] truncate">{p.name}</span>
                      <button
                        type="button"
                        onClick={() => void toggleProviderDisabled(p.id)}
                        className={`px-1.5 py-0.5 rounded text-[8px] font-bold cursor-pointer ${
                          p.ideDisabled ? 'bg-[#302719] text-[#A6A6A6]' : 'bg-[#0B1C16] text-[#00D68F] border border-[#00D68F]/40'
                        }`}
                      >
                        {p.ideDisabled ? 'OFF IN IDE' : 'ON IN IDE'}
                      </button>
                    </div>
                    <div className="text-[9px] text-[#A6A6A6]">
                      {p.providerType} · {p.isOllama ? 'No API key required' : `Key: ${p.apiKeyMasked}`}
                    </div>
                  </div>
                ))}
              </div>

              {config && (
                <div className="p-2 rounded bg-[#060606] border border-[#302719] space-y-1.5 text-[10px]">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(config.fallbackEnabled)}
                      onChange={(e) => void handleSaveDefaultConfig({ fallbackEnabled: e.target.checked })}
                    />
                    <span className="text-[#F5D76E] font-bold">Enable explicit IDE fallback model</span>
                  </label>
                  {config.fallbackEnabled && (
                    <>
                      <select
                        value={`${config.fallbackProviderId || ''}||${config.fallbackModelId || ''}`}
                        onChange={(e) => {
                          const [pid, mid] = e.target.value.split('||');
                          void handleSaveDefaultConfig({ fallbackProviderId: pid || null, fallbackModelId: mid || null });
                        }}
                        className="w-full h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                      >
                        <option value="||">Select fallback provider &amp; model...</option>
                        {models.map((m) => (
                          <option key={m.uid} value={`${m.providerId}||${m.modelId}`}>
                            {m.providerName} · {m.modelId}
                          </option>
                        ))}
                      </select>
                      <div className="text-[9px] text-[#A6A6A6]">Fallback events are always displayed explicitly in the response and history.</div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {subTab === 'HISTORY' && (
            <div className="space-y-1.5 text-[10px]">
              {history.length === 0 ? (
                <div className="text-[#8E8E8E]">No AI coding sessions recorded yet.</div>
              ) : (
                history.map((h) => (
                  <div key={h.id} className="p-2 rounded bg-[#060606] border border-[#221D15] space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-[#F5D76E] uppercase">{h.task}</span>
                      <span className={h.status === 'SUCCESS' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>{h.status}</span>
                    </div>
                    <div className="text-[#CCCCCC] truncate">{h.filePath}</div>
                    <div className="text-[9px] text-[#A6A6A6]">
                      {h.providerName} / {h.modelId} · {h.latencyMs}ms · {new Date(h.timestamp).toLocaleString()}
                    </div>
                    {h.fallbackUsed && <div className="text-[9px] text-[#FBBF24]">Fallback from {h.fallbackFrom}</div>}
                    {h.approved && <div className="text-[9px] text-[#00D68F]">Approved by admin</div>}
                    {h.errorMessage && <div className="text-[9px] text-[#FF8A92] break-words">{h.errorMessage}</div>}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
