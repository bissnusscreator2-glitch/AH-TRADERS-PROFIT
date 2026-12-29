import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  Bell,
  Bot,
  CheckCircle2,
  Edit3,
  ImagePlus,
  LifeBuoy,
  Megaphone,
  Plus,
  Power,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, getAuthHeaders } from '../../lib/api';
import { AdminOpenRouterPanel } from './AdminOpenRouterPanel';
import type {
  AdminBroadcastNotification,
  AnnouncementRecord,
  SupportTicketRecord,
  TradingToolsAndIndicatorsControl,
} from '../../types/admin';
import type {
  AdminSettings,
  AiAutoTestReport,
  AiDiagnosticEvent,
  AiProviderType,
  CustomAiProviderSummary,
  DiscoveredAiModel,
  GranularProviderHealthStatus,
  OfficialAdminProfile,
  ProviderPriorityConfig,
  SignalStatus,
  SyncedAnnouncementCategory,
  SyncedAnnouncementRecord,
  TradeSignal,
} from '../../types/trading';

function granularHealthBadgeCls(status?: GranularProviderHealthStatus | string): string {
  switch (status) {
    case 'HEALTHY':
      return 'text-[#00D68F] border-[#00D68F]/40 bg-[#00D68F]/10';
    case 'QUOTA_EXCEEDED':
      return 'text-[#FBBF24] border-[#F59E0B]/50 bg-[#F59E0B]/15';
    case 'AUTHENTICATION_FAILED':
    case 'MODEL_UNAVAILABLE':
    case 'NETWORK_ERROR':
    case 'UNAVAILABLE':
      return 'text-[#FF4D5A] border-[#FF4D5A]/45 bg-[#FF4D5A]/10';
    default:
      return 'text-[#F5D76E] border-[#F5D76E]/40 bg-[#F5D76E]/10';
  }
}

const AI_PROVIDER_OPTIONS: Array<{
  type: AiProviderType;
  label: string;
  protocol: 'gemini' | 'openai' | 'anthropic';
  defaultBaseUrl: string;
  modelPlaceholder: string;
}> = [
  { type: 'gemini', label: 'Google Gemini', protocol: 'gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta', modelPlaceholder: 'gemini-4-hydrogen' },
  { type: 'openai', label: 'OpenAI', protocol: 'openai', defaultBaseUrl: 'https://api.openai.com/v1', modelPlaceholder: 'gpt-4o-mini' },
  { type: 'anthropic', label: 'Anthropic Claude', protocol: 'anthropic', defaultBaseUrl: 'https://api.anthropic.com/v1', modelPlaceholder: 'claude-sonnet-4-20250514' },
  { type: 'deepseek', label: 'DeepSeek', protocol: 'openai', defaultBaseUrl: 'https://api.deepseek.com/v1', modelPlaceholder: 'deepseek-chat' },
  { type: 'groq', label: 'Groq', protocol: 'openai', defaultBaseUrl: 'https://api.groq.com/openai/v1', modelPlaceholder: 'llama-3.3-70b-versatile' },
  { type: 'openrouter', label: 'OpenRouter', protocol: 'openai', defaultBaseUrl: 'https://openrouter.ai/api/v1', modelPlaceholder: 'openrouter/free' },
  { type: 'cloudflare', label: 'Cloudflare Workers AI', protocol: 'openai', defaultBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1', modelPlaceholder: '@cf/meta/llama-3.1-8b-instruct' },
  { type: 'sambanova', label: 'SambaNova', protocol: 'openai', defaultBaseUrl: 'https://api.sambanova.ai/v1', modelPlaceholder: 'Meta-Llama-3.3-70B-Instruct' },
  { type: 'cohere', label: 'Cohere', protocol: 'openai', defaultBaseUrl: 'https://api.cohere.ai/compatibility/v1', modelPlaceholder: 'command-a-03-2025' },
  { type: 'nvidia', label: 'NVIDIA NIM', protocol: 'openai', defaultBaseUrl: 'https://integrate.api.nvidia.com/v1', modelPlaceholder: 'meta/llama-3.3-70b-instruct' },
  { type: 'huggingface', label: 'Hugging Face Inference Providers', protocol: 'openai', defaultBaseUrl: 'https://router.huggingface.co/v1', modelPlaceholder: 'meta-llama/Llama-3.3-70B-Instruct' },
  { type: 'custom_openai', label: 'Custom OpenAI-Compatible API', protocol: 'openai', defaultBaseUrl: '', modelPlaceholder: 'model-id' },
  { type: 'custom_gemini', label: 'Custom Gemini-Compatible API', protocol: 'gemini', defaultBaseUrl: '', modelPlaceholder: 'gemini-4-hydrogen' },
  { type: 'ollama', label: 'Ollama Local AI', protocol: 'openai', defaultBaseUrl: 'http://127.0.0.1:11434', modelPlaceholder: 'Click Refresh Models to discover installed models' },
  { type: 'kiosapi', label: 'KiosAPI', protocol: 'openai', defaultBaseUrl: 'https://kiosapi.com/v1', modelPlaceholder: 'auto' },
  { type: 'gurouter', label: 'GuRouter', protocol: 'openai', defaultBaseUrl: 'https://gurouter.com/v1', modelPlaceholder: 'auto' },
  { type: 'xkiro', label: 'xKiro', protocol: 'openai', defaultBaseUrl: 'https://api.xkiro.com/v1', modelPlaceholder: 'google/model-name (click Refresh Models)' },
  { type: 'zhipu', label: 'Z AI / Zhipu AI', protocol: 'openai', defaultBaseUrl: 'https://api.z.ai/api/paas/v4', modelPlaceholder: 'Click Refresh Models (api.z.ai / open.bigmodel.cn)' },
  { type: 'kilocode', label: 'Kilo Code', protocol: 'openai', defaultBaseUrl: 'https://ai-gateway.kilo.ai/api/v1', modelPlaceholder: 'kilo-auto/free (click Refresh Models)' },
];

const DEFAULT_BUILTIN_MODELS = [
  'gemini-4-hydrogen',
  'gemini-helium',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
];

function AutoTestReportCard({ report }: { report: AiAutoTestReport }) {
  return (
    <div
      className={`p-3 rounded border text-xs font-mono space-y-1.5 ${
        report.ok
          ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
          : 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
      }`}
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-[11px]">
        <div><span className="text-[#A6A6A6]">ENGINE:</span> <span className="font-bold text-[#F5F5F5]">{report.engine}</span></div>
        <div><span className="text-[#A6A6A6]">PROVIDER:</span> <span className="text-[#F5F5F5]">{report.provider}</span></div>
        <div><span className="text-[#A6A6A6]">MODEL:</span> <span className="text-[#F5D76E]">{report.model}</span></div>
        <div><span className="text-[#A6A6A6]">API STATUS:</span> <span className="font-bold">{report.apiStatus}</span></div>
        <div><span className="text-[#A6A6A6]">MODEL STATUS:</span> <span className="font-bold">{report.modelStatus}</span></div>
        <div><span className="text-[#A6A6A6]">GENERATION TEST:</span> <span className="font-bold">{report.generationTest}</span></div>
        <div><span className="text-[#A6A6A6]">ENGINE STATUS:</span> <span className="font-bold">{report.engineStatus}</span></div>
        <div><span className="text-[#A6A6A6]">LATENCY:</span> <span className="text-[#F5F5F5]">{report.latencyMs}ms</span></div>
        {typeof report.discoveredModelsCount === 'number' && (
          <div><span className="text-[#A6A6A6]">MODELS FOUND:</span> <span className="text-[#F5F5F5]">{report.discoveredModelsCount}</span></div>
        )}
      </div>
      <div className="pt-1 border-t border-white/10 text-[11px]">{report.message}</div>
      {!report.ok && report.guidance && (
        <div className="text-[10px] text-[#F5D76E]">{report.guidance}</div>
      )}
    </div>
  );
}

export function AiAnalysisControlModule({ onPolicyUpdated }: { onPolicyUpdated: () => void }) {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [aiModel, setAiModel] = useState('gemini-4-hydrogen');
  const [aiThinkingLevel, setAiThinkingLevel] = useState<'LOW' | 'MEDIUM' | 'HIGH'>('HIGH');
  const [aiNotes, setAiNotes] = useState('');
  const [autoVip, setAutoVip] = useState(true);
  const [aiCooldownSeconds, setAiCooldownSeconds] = useState(15);
  const [aiDailyLimitPerUser, setAiDailyLimitPerUser] = useState(80);
  const [ictAnalystEnabled, setIctAnalystEnabled] = useState(true);
  const [ictDefaultRiskPct, setIctDefaultRiskPct] = useState('0.5% - 1.0%');
  const [ictRequireKillzone, setIctRequireKillzone] = useState(true);
  const [ictSystemAddendum, setIctSystemAddendum] = useState('');
  const [saveMsg, setSaveMsg] = useState('');
  const [saveErr, setSaveErr] = useState('');
  const [persistenceStatus, setPersistenceStatus] = useState<{
    persisted: boolean;
    aiModel: string | null;
    matchesMemory: boolean;
  } | null>(null);

  // Built-in Gemini state
  const [builtinModels, setBuiltinModels] = useState<DiscoveredAiModel[]>([]);
  const [discoveringBuiltin, setDiscoveringBuiltin] = useState(false);
  const [autoSelectingFast, setAutoSelectingFast] = useState(false);
  const [builtinTestResult, setBuiltinTestResult] = useState<AiAutoTestReport | null>(null);
  const [testingBuiltin, setTestingBuiltin] = useState(false);
  const [testingJson, setTestingJson] = useState(false);
  const [jsonTestResult, setJsonTestResult] = useState<{
    ok: boolean;
    model: string;
    httpStatus: number;
    latencyMs: number;
    jsonValid: boolean;
    validationDetail: string;
    parsedDecision?: string;
    errorCategory?: string;
    errorMessage?: string;
    retryCount: number;
    testedAt: string;
  } | null>(null);
  const [aiTelemetry, setAiTelemetry] = useState<{
    activeModelId?: string;
    activeModelLabel?: string;
    apiStatus?: string;
    lastSuccessAt?: string | null;
    lastResponseTimeMs?: number | null;
    lastJsonValidation?: string;
    lastJsonValidationDetail?: string | null;
    lastErrorMessage?: string | null;
    lastErrorCategory?: string | null;
    lastRetryCount?: number;
  } | null>(null);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [geminiVerified, setGeminiVerified] = useState(false);
  const [conflictingGoogleKey, setConflictingGoogleKey] = useState(false);
  const [aiDiagGuidance, setAiDiagGuidance] = useState('');

  // Custom AI engines form state
  const [provName, setProvName] = useState('');
  const [provType, setProvType] = useState<AiProviderType>('gemini');
  const [provBaseUrl, setProvBaseUrl] = useState('https://generativelanguage.googleapis.com/v1beta');
  const [provModelId, setProvModelId] = useState('gemini-4-hydrogen');
  const [provApiKey, setProvApiKey] = useState('');
  const [provActivate, setProvActivate] = useState(true);
  const [discoveredFormModels, setDiscoveredFormModels] = useState<DiscoveredAiModel[]>([]);
  const [discoveringForm, setDiscoveringForm] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [provMsg, setProvMsg] = useState('');
  const [provErr, setProvErr] = useState('');
  const [lastReport, setLastReport] = useState<AiAutoTestReport | null>(null);
  const [busyEngineId, setBusyEngineId] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [modelsOpenId, setModelsOpenId] = useState<string | null>(null);
  const [manualModelDrafts, setManualModelDrafts] = useState<Record<string, string>>({});
  const [discoveredFilters, setDiscoveredFilters] = useState<Record<string, string>>({});
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<AiProviderType>('gemini');
  const [editBaseUrl, setEditBaseUrl] = useState('');
  const [editModelId, setEditModelId] = useState('');
  const [editApiKey, setEditApiKey] = useState('');

  // Diagnostics drawer
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagEvents, setDiagEvents] = useState<AiDiagnosticEvent[]>([]);
  const [loadingDiag, setLoadingDiag] = useState(false);

  // Multi-provider priority, independent enable toggles, & delete dependency guard
  const [priorityCfg, setPriorityCfg] = useState<ProviderPriorityConfig>({
    localFirst: true,
    orderedProviderIds: ['builtin-gemini'],
    autoFallbackOnQuota: true,
    quotaRecoveryCooldownSec: 300,
    ollamaExecutionMode: 'auto',
  });
  const [savingPriority, setSavingPriority] = useState(false);
  const [pendingDeleteConfirm, setPendingDeleteConfirm] = useState<{
    id: string;
    name: string;
    dependentModules: Array<{ moduleId: string; moduleName: string; role: string }>;
    error: string;
  } | null>(null);

  const load = useCallback(async () => {
    const [overviewRes, toolsRes] = await Promise.all([
      apiFetch<{
        settings: AdminSettings;
        geminiConfigured?: boolean;
        aiHealth?: {
          geminiKeyPresent?: boolean;
          builtinVerifiedConnected?: boolean;
          verifiedConnected?: boolean;
          conflictingGoogleKey?: boolean;
          guidance?: string;
          diagnosticsMessage?: string;
          status?: string;
          activeModelId?: string;
          providerPriority?: ProviderPriorityConfig;
          telemetry?: {
            activeModelId?: string;
            activeModelLabel?: string;
            apiStatus?: string;
            lastSuccessAt?: string | null;
            lastResponseTimeMs?: number | null;
            lastJsonValidation?: string;
            lastJsonValidationDetail?: string | null;
            lastErrorMessage?: string | null;
            lastErrorCategory?: string | null;
            lastRetryCount?: number;
          };
        };
      }>('/api/admin/overview'),
      apiFetch<{ controls: TradingToolsAndIndicatorsControl }>('/api/admin-center/tools-controls').catch(() => null),
    ]);
    const s = overviewRes.settings;
    setSettings(s);
    if (s.providerPriority || overviewRes.aiHealth?.providerPriority) {
      setPriorityCfg(s.providerPriority || overviewRes.aiHealth!.providerPriority!);
    }
    setGeminiConfigured(Boolean(overviewRes.aiHealth?.geminiKeyPresent ?? overviewRes.geminiConfigured));
    setGeminiVerified(Boolean(overviewRes.aiHealth?.builtinVerifiedConnected));
    setConflictingGoogleKey(Boolean(overviewRes.aiHealth?.conflictingGoogleKey));
    setAiDiagGuidance(overviewRes.aiHealth?.guidance || overviewRes.aiHealth?.diagnosticsMessage || '');
    setAiTelemetry(overviewRes.aiHealth?.telemetry || null);
    setAiModel(s.aiModel);
    setAiThinkingLevel(s.aiThinkingLevel);
    setAiNotes(s.aiSystemNotes);
    setAutoVip(s.autoVipOnJoin);
    setIctAnalystEnabled(s.ictAnalystEnabled !== false);
    setIctDefaultRiskPct(s.ictDefaultRiskPct || '0.5% - 1.0%');
    setIctRequireKillzone(s.ictRequireKillzone !== false);
    setIctSystemAddendum(s.ictSystemAddendum || '');
    if (toolsRes?.controls) {
      setAiCooldownSeconds(toolsRes.controls.aiCooldownSeconds ?? 15);
      setAiDailyLimitPerUser(toolsRes.controls.aiDailyLimitPerUser ?? 80);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const loadDiagnostics = async () => {
    setLoadingDiag(true);
    try {
      const res = await apiFetch<{ events: AiDiagnosticEvent[]; builtinDiscoveredModels?: DiscoveredAiModel[] }>(
        '/api/admin/ai/diagnostics'
      );
      setDiagEvents(res.events || []);
      if (res.builtinDiscoveredModels?.length) {
        setBuiltinModels(res.builtinDiscoveredModels);
      }
    } finally {
      setLoadingDiag(false);
    }
  };

  const handleToggleDiagnostics = () => {
    const next = !diagOpen;
    setDiagOpen(next);
    if (next) void loadDiagnostics();
  };

  const handleProviderTypeChange = (nextType: AiProviderType) => {
    setProvType(nextType);
    const meta = AI_PROVIDER_OPTIONS.find((o) => o.type === nextType);
    if (meta) {
      setProvBaseUrl(meta.defaultBaseUrl);
      setProvModelId(meta.modelPlaceholder);
    }
    setDiscoveredFormModels([]);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveMsg('');
    setSaveErr('');
    try {
      const [settingsRes] = await Promise.all([
        apiFetch<{
          settings: AdminSettings;
          persistence?: { persisted: boolean; aiModel: string | null; matchesMemory: boolean };
        }>('/api/admin/settings', {
          method: 'PATCH',
          body: JSON.stringify({
            aiModel: aiModel.trim(),
            aiThinkingLevel,
            aiSystemNotes: aiNotes,
            autoVipOnJoin: autoVip,
            ictAnalystEnabled,
            ictDefaultRiskPct: ictDefaultRiskPct.trim() || '0.5% - 1.0%',
            ictRequireKillzone,
            ictSystemAddendum,
          }),
        }),
        apiFetch('/api/admin-center/tools-controls', {
          method: 'PATCH',
          body: JSON.stringify({
            aiCooldownSeconds: Math.max(0, Math.round(Number(aiCooldownSeconds) || 0)),
            aiDailyLimitPerUser: Math.max(1, Math.round(Number(aiDailyLimitPerUser) || 80)),
          }),
        }),
      ]);
      const p = settingsRes.persistence || null;
      setPersistenceStatus(p);
      if (p && (!p.persisted || !p.matchesMemory)) {
        setSaveErr(`Settings saved in memory, but disk persistence check failed (disk=${p.aiModel}).`);
      } else {
        setSaveMsg(
          `Saved & verified persisted on disk: model "${settingsRes.settings.aiModel}" (${settingsRes.settings.aiThinkingLevel}).`
        );
      }
      await load();
      onPolicyUpdated();
    } catch (err) {
      setSaveErr(err instanceof Error ? err.message : 'Failed to save AI settings.');
    }
  };

  const handleDiscoverBuiltinModels = async () => {
    setDiscoveringBuiltin(true);
    setProvErr('');
    setProvMsg('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        models: DiscoveredAiModel[];
        httpStatus: number;
        latencyMs: number;
        errorMessage?: string;
      }>('/api/admin/ai/discover-models', {
        method: 'POST',
        body: JSON.stringify({ mode: 'builtin' }),
      });
      if (res.ok) {
        setBuiltinModels(res.models || []);
        const genCount = (res.models || []).filter((m) => m.supportsGeneration && !m.deprecated).length;
        setProvMsg(`Discovered ${res.models.length} Built-in Gemini models (${genCount} active generation models) in ${res.latencyMs}ms.`);
      } else {
        setProvErr(res.errorMessage || `Built-in model discovery failed (HTTP ${res.httpStatus}).`);
      }
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Built-in model discovery failed.');
    } finally {
      setDiscoveringBuiltin(false);
    }
  };

  const handleAutoSelectFastest = async () => {
    setAutoSelectingFast(true);
    setProvErr('');
    setProvMsg('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        selectedModel?: string;
        latencyMs?: number;
        message: string;
      }>('/api/admin/ai/auto-select-fast', { method: 'POST' });
      if (res.ok && res.selectedModel) {
        setAiModel(res.selectedModel);
        setAiThinkingLevel('LOW');
        setGeminiVerified(true);
        setProvMsg(res.message);
        await load();
        onPolicyUpdated();
      } else {
        setProvErr(res.message || 'Auto-selection failed.');
      }
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Auto-selection failed.');
    } finally {
      setAutoSelectingFast(false);
    }
  };

  const handleDiscoverFormModels = async () => {
    if (provType !== 'ollama' && !provApiKey.trim()) {
      setProvErr('Enter your API key first to discover live upstream models.');
      return;
    }
    setDiscoveringForm(true);
    setProvErr('');
    setProvMsg('');
    try {
      const preset = AI_PROVIDER_OPTIONS.find((o) => o.type === provType);
      const res = await apiFetch<{
        ok: boolean;
        models: DiscoveredAiModel[];
        httpStatus: number;
        latencyMs: number;
        effectiveProtocol?: string;
        errorMessage?: string;
      }>('/api/admin/ai/discover-models', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'custom',
          name: provName.trim() || preset?.label || 'Custom Engine',
          providerType: provType,
          protocol: preset?.protocol || 'openai',
          baseUrl: provBaseUrl.trim(),
          modelId: provModelId.trim(),
          ...(provType !== 'ollama' ? { apiKey: provApiKey.trim() } : {}),
        }),
      });
      if (res.ok && res.models?.length) {
        setDiscoveredFormModels(res.models);
        const preferred = res.models.find((m) => m.supportsGeneration && !m.deprecated) || res.models[0];
        if (preferred) setProvModelId(preferred.id);
        setProvMsg(`Discovered ${res.models.length} models via ${res.effectiveProtocol} in ${res.latencyMs}ms.`);
      } else {
        setProvErr(res.errorMessage || 'No models returned by provider.');
      }
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Model discovery failed.');
    } finally {
      setDiscoveringForm(false);
    }
  };

  const handleAddProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setProvMsg('');
    setProvErr('');
    setLastReport(null);
    setSavingProvider(true);
    try {
      const preset = AI_PROVIDER_OPTIONS.find((o) => o.type === provType);
      const res = await apiFetch<{
        provider: CustomAiProviderSummary;
        report: AiAutoTestReport;
        activated: boolean;
        settings: AdminSettings;
      }>('/api/admin/ai-providers', {
        method: 'POST',
        body: JSON.stringify({
          name: provName.trim(),
          providerType: provType,
          protocol: preset?.protocol || 'openai',
          baseUrl: provBaseUrl.trim(),
          modelId: provModelId.trim(),
          ...(provType !== 'ollama' ? { apiKey: provApiKey.trim() } : {}),
          activate: provActivate,
        }),
      });
      setLastReport(res.report);
      if (res.report.ok) {
        setProvName('');
        setProvApiKey('');
        setDiscoveredFormModels([]);
        setProvMsg(
          res.activated
            ? `Verified and auto-activated "${res.provider.name}" (${res.provider.modelId}) for all users.`
            : `Verified "${res.provider.name}" (${res.provider.modelId}) — saved in standby.`
        );
      } else {
        setProvErr(`Engine saved as INACTIVE (previous working engine preserved): ${res.report.message}`);
      }
      setSettings(res.settings);
      await load();
      onPolicyUpdated();
      if (diagOpen) void loadDiagnostics();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to save custom engine');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleStartEdit = (p: CustomAiProviderSummary) => {
    setEditingId(p.id);
    setEditName(p.name);
    setEditType(p.providerType || (p.protocol === 'gemini' ? 'gemini' : p.protocol === 'anthropic' ? 'anthropic' : 'openai'));
    setEditBaseUrl(p.baseUrl);
    setEditModelId(p.modelId);
    setEditApiKey('');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    setBusyEngineId(editingId);
    setProvErr('');
    setProvMsg('');
    try {
      const preset = AI_PROVIDER_OPTIONS.find((o) => o.type === editType);
      const res = await apiFetch<{ report?: AiAutoTestReport; settings: AdminSettings }>(
        `/api/admin/ai-providers/${encodeURIComponent(editingId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            name: editName.trim(),
            providerType: editType,
            protocol: preset?.protocol || 'openai',
            baseUrl: editBaseUrl.trim(),
            modelId: editModelId.trim(),
            ...(editType !== 'ollama' && editApiKey.trim() ? { apiKey: editApiKey.trim() } : {}),
            runTest: true,
          }),
        }
      );
      if (res.report) setLastReport(res.report);
      setEditingId(null);
      setEditApiKey('');
      setSettings(res.settings);
      setProvMsg(res.report?.ok ? 'Engine updated and verified.' : 'Engine updated (review verification result above).');
      await load();
      onPolicyUpdated();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to update engine');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleActivate = async (id: string) => {
    setBusyEngineId(id);
    setProvMsg('');
    setProvErr('');
    try {
      const res = await apiFetch<{ ok: boolean; report?: AiAutoTestReport; error?: string; settings: AdminSettings }>(
        `/api/admin/ai-providers/${encodeURIComponent(id)}/activate`,
        { method: 'POST' }
      );
      if (res.report) setLastReport(res.report);
      setSettings(res.settings);
      setProvMsg(id === 'builtin-gemini' ? 'Switched active routing to Built-in Gemini.' : 'Verified engine activated and synced to all users.');
      await load();
      onPolicyUpdated();
      if (diagOpen) void loadDiagnostics();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Activation failed');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleDeactivate = async (id: string, name: string) => {
    setBusyEngineId(id);
    setProvMsg('');
    setProvErr('');
    try {
      await apiFetch(`/api/admin/ai-providers/${encodeURIComponent(id)}/deactivate`, { method: 'POST' });
      setProvMsg(`Deactivated "${name}".`);
      await load();
      onPolicyUpdated();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to deactivate engine');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleToggleFallback = async (p: CustomAiProviderSummary) => {
    setBusyEngineId(p.id);
    setProvMsg('');
    setProvErr('');
    try {
      if (p.isFallback) {
        await apiFetch(`/api/admin/ai-providers/none/fallback`, { method: 'POST', body: JSON.stringify({ clear: true }) });
        setProvMsg(`Removed "${p.name}" as fallback engine.`);
      } else {
        await apiFetch(`/api/admin/ai-providers/${encodeURIComponent(p.id)}/fallback`, { method: 'POST' });
        setProvMsg(`Set verified engine "${p.name}" as Admin-approved fallback.`);
      }
      await load();
      onPolicyUpdated();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to update fallback engine');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleDiscoverSaved = async (p: CustomAiProviderSummary) => {
    setBusyEngineId(p.id);
    setProvMsg('');
    setProvErr('');
    try {
      const res = await apiFetch<{ ok: boolean; models: DiscoveredAiModel[]; httpStatus: number; latencyMs: number; errorMessage?: string }>(
        `/api/admin/ai-providers/${encodeURIComponent(p.id)}/discover-models`,
        { method: 'POST' }
      );
      if (res.ok) {
        setProvMsg(`Discovered ${res.models.length} live models for "${p.name}" in ${res.latencyMs}ms.`);
        await load();
      } else {
        setProvErr(res.errorMessage || `Model discovery failed (HTTP ${res.httpStatus}).`);
      }
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Discovery failed');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleSaveModelToProvider = async (providerId: string, providerName: string, model: DiscoveredAiModel | string) => {
    const modelId = typeof model === 'string' ? model.trim() : String(model.id || '').trim();
    if (!modelId) return;
    setBusyEngineId(providerId);
    setProvMsg('');
    setProvErr('');
    try {
      const res = await apiFetch<{ ok: boolean; error?: string }>(
        `/api/admin/ai-providers/${encodeURIComponent(providerId)}/saved-models`,
        { method: 'POST', body: JSON.stringify({ model }) }
      );
      if (res.ok) {
        setProvMsg(`Saved model "${modelId}" under "${providerName}" for AI Selection.`);
        setManualModelDrafts((prev) => ({ ...prev, [providerId]: '' }));
        await load();
      } else {
        setProvErr(res.error || 'Failed to save model.');
      }
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to save model.');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleRemoveSavedModel = async (providerId: string, providerName: string, modelId: string) => {
    setBusyEngineId(providerId);
    setProvMsg('');
    setProvErr('');
    try {
      const res = await apiFetch<{ ok: boolean; error?: string }>(
        `/api/admin/ai-providers/${encodeURIComponent(providerId)}/saved-models?modelId=${encodeURIComponent(modelId)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        setProvMsg(`Removed saved model "${modelId}" from "${providerName}".`);
        await load();
      } else {
        setProvErr(res.error || 'Failed to remove saved model.');
      }
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to remove saved model.');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleTest = async (id: string) => {
    setProvMsg('');
    setProvErr('');
    setLastReport(null);
    setBusyEngineId(id);
    try {
      const res = await apiFetch<AiAutoTestReport>(`/api/admin/ai-providers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      });
      setLastReport(res);
      await load();
      onPolicyUpdated();
      if (diagOpen) void loadDiagnostics();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Test failed');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleRetry = async (engineId: string) => {
    setBusyEngineId(engineId);
    setProvMsg('');
    setProvErr('');
    try {
      const res = await apiFetch<{ report: AiAutoTestReport }>('/api/admin/ai/retry', {
        method: 'POST',
        body: JSON.stringify({ engineId }),
      });
      if (engineId === 'builtin-gemini') {
        setBuiltinTestResult(res.report);
        setGeminiVerified(Boolean(res.report.ok));
      } else {
        setLastReport(res.report);
      }
      await load();
      onPolicyUpdated();
      if (diagOpen) void loadDiagnostics();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleToggleEnabled = async (id: string, name: string, nextEnabled: boolean) => {
    setBusyEngineId(id);
    setProvMsg('');
    setProvErr('');
    try {
      const res = await apiFetch<{ ok: boolean; enabled: boolean; settings: AdminSettings }>(
        `/api/admin/ai-providers/${encodeURIComponent(id)}/toggle`,
        {
          method: 'POST',
          body: JSON.stringify({ enabled: nextEnabled }),
        }
      );
      if (res.settings) setSettings(res.settings);
      setProvMsg(
        nextEnabled
          ? `Enabled "${name}" in active multi-provider pool (other enabled providers remain enabled).`
          : `Disabled "${name}" without altering or deleting its saved configuration or other providers.`
      );
      await load();
      onPolicyUpdated();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to toggle provider state');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleUpdatePriority = async (patch: Partial<ProviderPriorityConfig>) => {
    setSavingPriority(true);
    setProvMsg('');
    setProvErr('');
    try {
      const res = await apiFetch<{ ok: boolean; priority: ProviderPriorityConfig; settings: AdminSettings }>(
        '/api/admin/ai-providers/priority',
        {
          method: 'PUT',
          body: JSON.stringify(patch),
        }
      );
      setPriorityCfg(res.priority);
      if (res.settings) setSettings(res.settings);
      setProvMsg('Provider priority & failover preferences updated.');
      await load();
      onPolicyUpdated();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to update priority order');
    } finally {
      setSavingPriority(false);
    }
  };

  const getOrderedProviderIds = (): string[] => {
    const customIds = (settings?.customProviders || []).map((p) => p.id);
    const knownSet = new Set<string>(['builtin-gemini', ...customIds]);
    const ordered = (priorityCfg.orderedProviderIds || []).filter((id) => knownSet.has(id));
    for (const id of knownSet) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    return ordered;
  };

  const handleMovePriority = async (providerId: string, dir: -1 | 1) => {
    const list = [...getOrderedProviderIds()];
    const idx = list.indexOf(providerId);
    if (idx < 0) return;
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= list.length) return;
    const tmp = list[idx];
    list[idx] = list[swapIdx];
    list[swapIdx] = tmp;
    await handleUpdatePriority({ orderedProviderIds: list });
  };

  const handleDelete = async (id: string, name: string, force = false) => {
    setBusyEngineId(id);
    setProvErr('');
    setProvMsg('');
    try {
      const res = await fetch(
        `/api/admin/ai-providers/${encodeURIComponent(id)}${force ? '?force=true' : ''}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            ...getAuthHeaders(),
          },
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        requiresConfirmation?: boolean;
        dependentModules?: Array<{ moduleId: string; moduleName: string; role: string }>;
        error?: string;
      };
      if (res.status === 409 && data.requiresConfirmation) {
        setPendingDeleteConfirm({
          id,
          name,
          dependentModules: data.dependentModules || [],
          error: data.error || `Provider "${name}" is assigned to active AI modules.`,
        });
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Failed to delete provider (HTTP ${res.status}).`);
      }
      setPendingDeleteConfirm(null);
      if (editingId === id) setEditingId(null);
      setProvMsg(`Deleted "${name}" without affecting unrelated providers.`);
      await load();
      onPolicyUpdated();
    } catch (err) {
      setProvErr(err instanceof Error ? err.message : 'Failed to delete provider');
    } finally {
      setBusyEngineId(null);
    }
  };

  const handleTestBuiltinGemini = async () => {
    setTestingBuiltin(true);
    setBuiltinTestResult(null);
    try {
      const res = await apiFetch<AiAutoTestReport & { discoveredModels?: DiscoveredAiModel[] }>(
        '/api/admin/ai/test-builtin',
        {
          method: 'POST',
          body: JSON.stringify({ model: aiModel.trim() }),
        }
      );
      setBuiltinTestResult(res);
      setGeminiVerified(Boolean(res.ok));
      if (res.discoveredModels?.length) {
        setBuiltinModels(res.discoveredModels);
      }
      await load();
      onPolicyUpdated();
      if (diagOpen) void loadDiagnostics();
    } catch (err) {
      setGeminiVerified(false);
      setBuiltinTestResult({
        engine: 'Built-in Gemini',
        provider: 'Google Gemini (@google/genai Interactions API)',
        model: aiModel,
        apiStatus: 'FAILED',
        modelStatus: 'UNCHECKED',
        generationTest: 'FAILED',
        engineStatus: 'INACTIVE_ERROR',
        ok: false,
        httpStatus: 401,
        category: 'INVALID_API_KEY',
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'Built-in Gemini test failed.',
        testedAt: new Date().toISOString(),
      });
    } finally {
      setTestingBuiltin(false);
    }
  };

  const handleTestStructuredJson = async () => {
    setTestingJson(true);
    setJsonTestResult(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        model: string;
        httpStatus: number;
        latencyMs: number;
        jsonValid: boolean;
        validationDetail: string;
        parsedDecision?: string;
        errorCategory?: string;
        errorMessage?: string;
        retryCount: number;
        testedAt: string;
      }>('/api/admin/ai/test-json', {
        method: 'POST',
        body: JSON.stringify({ model: aiModel.trim() }),
      });
      setJsonTestResult(res);
      await load();
      onPolicyUpdated();
      if (diagOpen) void loadDiagnostics();
    } catch (err) {
      setJsonTestResult({
        ok: false,
        model: aiModel,
        httpStatus: 500,
        latencyMs: 0,
        jsonValid: false,
        validationDetail: err instanceof Error ? err.message : 'Structured JSON test failed.',
        errorMessage: err instanceof Error ? err.message : 'Structured JSON test failed.',
        retryCount: 0,
        testedAt: new Date().toISOString(),
      });
    } finally {
      setTestingJson(false);
    }
  };

  const activeCustom = settings?.customProviders?.find((p) => p.active);
  const builtinModelOptions = Array.from(
    new Set([
      ...DEFAULT_BUILTIN_MODELS,
      ...(builtinModels.filter((m) => m.supportsGeneration && !m.deprecated).map((m) => m.id)),
      aiModel,
    ])
  ).filter(Boolean);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E]">21 · AI &amp; ICT Institutional Engine Control</h2>
          <p className="text-xs text-[#A6A6A6]">
            Universal multi-provider AI routing (Gemini, OpenAI, Claude, DeepSeek, Groq, OpenRouter, custom APIs), live model discovery, verified auto-activation, and ICT rules.
          </p>
        </div>
        <div className="flex items-center gap-2 text-[10px] font-mono">
          <span className="px-2 py-1 rounded border border-[#302719] bg-[#0D0D0D] text-[#A6A6A6]">
            Config v{settings?.aiConfigVersion ?? 1}
          </span>
          <button
            type="button"
            onClick={handleToggleDiagnostics}
            className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
          >
            <Terminal className="w-3 h-3" />
            <span>{diagOpen ? 'Hide Diagnostics' : 'View Diagnostics'}</span>
          </button>
        </div>
      </div>

      {/* Dedicated OpenRouter AI Provider Integration */}
      <AdminOpenRouterPanel onPolicyUpdated={onPolicyUpdated} />

      {/* Built-in Gemini & ICT Rules Form */}
      <form onSubmit={handleSave} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Built-in Gemini Model</label>
            <select
              value={aiModel}
              onChange={(e) => setAiModel(e.target.value)}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
            >
              {builtinModelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Thinking Level (Gemini 4)</label>
            <select value={aiThinkingLevel} onChange={(e) => setAiThinkingLevel(e.target.value as typeof aiThinkingLevel)} className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]">
              <option value="HIGH">HIGH (Institutional Confluence)</option>
              <option value="MEDIUM">MEDIUM (Balanced)</option>
              <option value="LOW">LOW (Fast)</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">AI Cooldown (Seconds)</label>
            <input
              type="number"
              min={0}
              max={600}
              value={aiCooldownSeconds}
              onChange={(e) => setAiCooldownSeconds(Number(e.target.value))}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Daily AI Calls / User</label>
            <input
              type="number"
              min={1}
              max={5000}
              value={aiDailyLimitPerUser}
              onChange={(e) => setAiDailyLimitPerUser(Number(e.target.value))}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
            />
          </div>
        </div>

        <div>
          <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Global AI Desk System Notes</label>
          <textarea rows={2} value={aiNotes} onChange={(e) => setAiNotes(e.target.value)} className="w-full p-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]" />
        </div>

        {/* ICT Institutional Trading Analyst Engine Config */}
        <div className="pt-3 border-t border-[#302719] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono uppercase text-[#F5D76E] font-semibold">
              Professional ICT Institutional Trading Analyst Engine
            </span>
            <label className="inline-flex items-center gap-2 text-xs text-[#F5F5F5] cursor-pointer">
              <input
                type="checkbox"
                checked={ictAnalystEnabled}
                onChange={(e) => setIctAnalystEnabled(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>Enable 17-Pillar ICT Analysis &amp; 21-Field Report</span>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">ICT Default Risk Per Trade</label>
              <input
                type="text"
                value={ictDefaultRiskPct}
                onChange={(e) => setIctDefaultRiskPct(e.target.value)}
                placeholder="0.5% - 1.0%"
                className="w-full h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-[#F5F5F5] pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={ictRequireKillzone}
                onChange={(e) => setIctRequireKillzone(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>Enforce London / NY Killzone Filter (Avoid Dead Hours)</span>
            </label>
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">ICT Analyst Custom Directives (Optional)</label>
            <textarea
              rows={2}
              value={ictSystemAddendum}
              onChange={(e) => setIctSystemAddendum(e.target.value)}
              placeholder="Extra ICT model bias rules, Silver Bullet window preferences, SMT pairs, or no-trade filters..."
              className="w-full p-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#302719]">
          <label className="inline-flex items-center gap-2 text-xs text-[#A6A6A6] cursor-pointer">
            <input type="checkbox" checked={autoVip} onChange={(e) => setAutoVip(e.target.checked)} className="accent-[#D4AF37]" />
            <span>Auto-Activate VIP Member Profile on Terminal Join</span>
          </label>
          <button type="submit" className="h-8 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer">
            Save AI &amp; ICT Settings
          </button>
        </div>
        {saveMsg && <div className="text-xs text-[#00D68F]">{saveMsg}</div>}
        {saveErr && (
          <div className="p-2 rounded bg-[#FF4D5A]/10 border border-[#FF4D5A]/40 text-xs text-[#FF4D5A]">
            {saveErr}
          </div>
        )}
        {persistenceStatus && (
          <div className="text-[10px] font-mono text-[#A6A6A6]">
            Disk persistence: {persistenceStatus.persisted && persistenceStatus.matchesMemory ? 'VERIFIED' : 'MISMATCH'} · stored model: <span className="text-[#F5D76E]">{persistenceStatus.aiModel || 'N/A'}</span>
          </div>
        )}
      </form>

      {/* Active Gemini 4 Hydrogen Telemetry Status Card */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#D4AF37]" />
            <span className="text-xs font-mono uppercase text-[#F5D76E] font-semibold">
              Active Model Telemetry — {aiTelemetry?.activeModelLabel || 'Gemini 4 Hydrogen'}
            </span>
          </div>
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
              aiTelemetry?.apiStatus === 'CONNECTED'
                ? 'bg-[#00D68F]/15 border-[#00D68F]/40 text-[#00D68F]'
                : 'bg-[#FF4D5A]/15 border-[#FF4D5A]/40 text-[#FF4D5A]'
            }`}
          >
            {aiTelemetry?.apiStatus || (geminiVerified ? 'CONNECTED' : geminiConfigured ? 'UNVERIFIED' : 'GEMINI_API_KEY NOT SET')}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px] font-mono">
          <div className="p-2 rounded bg-[#050505] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">EXACT MODEL ID</div>
            <div className="text-[#F5D76E] font-bold mt-0.5">{aiTelemetry?.activeModelId || settings?.aiModel || aiModel}</div>
          </div>
          <div className="p-2 rounded bg-[#050505] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">LAST SUCCESSFUL ANALYSIS</div>
            <div className="text-[#F5F5F5] mt-0.5">
              {aiTelemetry?.lastSuccessAt ? new Date(aiTelemetry.lastSuccessAt).toLocaleString() : 'None yet'}
            </div>
          </div>
          <div className="p-2 rounded bg-[#050505] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">RESPONSE TIME / RETRIES</div>
            <div className="text-[#F5F5F5] mt-0.5">
              {typeof aiTelemetry?.lastResponseTimeMs === 'number' ? `${aiTelemetry.lastResponseTimeMs}ms` : '—'} · Retries: {aiTelemetry?.lastRetryCount ?? 0}
            </div>
          </div>
          <div className="p-2 rounded bg-[#050505] border border-[#302719]">
            <div className="text-[10px] text-[#A6A6A6]">JSON VALIDATION</div>
            <div
              className={`font-bold mt-0.5 ${
                aiTelemetry?.lastJsonValidation === 'VALID'
                  ? 'text-[#00D68F]'
                  : aiTelemetry?.lastJsonValidation === 'FAILED'
                  ? 'text-[#FF4D5A]'
                  : 'text-[#A6A6A6]'
              }`}
            >
              {aiTelemetry?.lastJsonValidation || 'NOT_RUN'}
            </div>
          </div>
        </div>
        {(aiTelemetry?.lastErrorMessage || aiTelemetry?.lastJsonValidationDetail) && (
          <div className="p-2 rounded bg-[#050505] border border-[#302719] text-[11px] font-mono space-y-0.5">
            {aiTelemetry?.lastJsonValidationDetail && (
              <div className="text-[#A6A6A6]">JSON Detail: <span className="text-[#F5F5F5]">{aiTelemetry.lastJsonValidationDetail}</span></div>
            )}
            {aiTelemetry?.lastErrorMessage && (
              <div className="text-[#FF4D5A]">
                Last Error{aiTelemetry.lastErrorCategory ? ` [${aiTelemetry.lastErrorCategory}]` : ''}: {aiTelemetry.lastErrorMessage}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Built-in Gemini Auth Card (Independent from Custom Engines) */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
            <span className="text-xs font-mono uppercase text-[#F5D76E] font-semibold">Built-in Gemini Auth (Server Secret)</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleDiscoverBuiltinModels()}
              disabled={discoveringBuiltin}
              className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
            >
              <Search className="w-3 h-3" />
              <span>{discoveringBuiltin ? 'Discovering...' : 'Discover Models'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleAutoSelectFastest()}
              disabled={autoSelectingFast}
              className="h-7 px-2.5 rounded border border-[#00D68F]/50 bg-[#0B1C16] hover:border-[#00D68F] text-[11px] font-mono text-[#00D68F] cursor-pointer"
            >
              {autoSelectingFast ? 'Probing...' : 'Auto-Select Fast'}
            </button>
            <button
              type="button"
              onClick={() => void handleTestBuiltinGemini()}
              disabled={testingBuiltin}
              className="h-7 px-3 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
            >
              {testingBuiltin ? 'Testing...' : 'Test API Connection'}
            </button>
            <button
              type="button"
              onClick={() => void handleTestStructuredJson()}
              disabled={testingJson}
              className="h-7 px-3 rounded border border-[#00D68F]/50 bg-[#0B1C16] hover:border-[#00D68F] text-[11px] font-mono text-[#00D68F] cursor-pointer"
            >
              {testingJson ? 'Validating JSON...' : 'Run Structured JSON Test'}
            </button>
            <button
              type="button"
              onClick={() => void handleRetry('builtin-gemini')}
              disabled={busyEngineId === 'builtin-gemini'}
              className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] text-[11px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => void handleToggleEnabled('builtin-gemini', 'Built-in Gemini', settings?.builtinGeminiEnabled === false)}
              disabled={busyEngineId === 'builtin-gemini'}
              className={`h-7 px-2.5 rounded border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                settings?.builtinGeminiEnabled !== false
                  ? 'bg-[#00D68F]/15 border-[#00D68F]/45 text-[#00D68F]'
                  : 'bg-[#141414] border-[#302719] text-[#A6A6A6]'
              }`}
            >
              <Power className="w-3 h-3" />
              <span>{settings?.builtinGeminiEnabled !== false ? 'Enabled' : 'Disabled'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleActivate('builtin-gemini')}
              disabled={busyEngineId === 'builtin-gemini'}
              className={`h-7 px-2.5 rounded text-[11px] font-mono cursor-pointer ${
                !activeCustom ? 'bg-[#00D68F]/20 border border-[#00D68F]/50 text-[#00D68F]' : 'bg-[#050505] border border-[#302719] text-[#A6A6A6]'
              }`}
            >
              {!activeCustom ? 'PRIMARY' : 'Switch to Built-in'}
            </button>
          </div>
        </div>

        <div className="p-2.5 rounded bg-[#050505] border border-[#302719] space-y-1 text-[11px] font-mono">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#A6A6A6]">
              Secret: <code className="text-[#F5D76E]">GEMINI_API_KEY</code> · Endpoint: <code className="text-[#F5F5F5]">generativelanguage.googleapis.com/v1beta</code>
            </span>
            <span className={geminiVerified ? 'text-[#00D68F] font-bold' : geminiConfigured ? 'text-[#F5D76E] font-bold' : 'text-[#FF4D5A] font-bold'}>
              {geminiVerified
                ? 'CONNECTED (VERIFIED)'
                : geminiConfigured
                ? 'ENV PRESENT (RUN TEST)'
                : 'GEMINI_API_KEY NOT SET'}
            </span>
          </div>
          {conflictingGoogleKey && (
            <div className="text-[#F5D76E]">
              Warning: Conflicting <code>GOOGLE_API_KEY</code> detected in environment (AH TRADING uses <code>GEMINI_API_KEY</code> only).
            </div>
          )}
          {!geminiConfigured && aiDiagGuidance && (
            <div className="text-[#A6A6A6]">{aiDiagGuidance}</div>
          )}
        </div>

        {builtinTestResult && <AutoTestReportCard report={builtinTestResult} />}
        {jsonTestResult && (
          <div
            className={`p-3 rounded border text-xs font-mono space-y-1 ${
              jsonTestResult.ok && jsonTestResult.jsonValid
                ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                : 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-bold">
                STRUCTURED JSON TEST: {jsonTestResult.ok && jsonTestResult.jsonValid ? 'PASS (VALID SCHEMA)' : 'FAILED'}
              </span>
              <span>
                {jsonTestResult.model} · HTTP {jsonTestResult.httpStatus} · {jsonTestResult.latencyMs}ms · Retries {jsonTestResult.retryCount}
              </span>
            </div>
            <div className="text-[11px]">{jsonTestResult.validationDetail}</div>
            {jsonTestResult.parsedDecision && (
              <div className="text-[11px] text-[#F5D76E]">Parsed decision: {jsonTestResult.parsedDecision}</div>
            )}
            {jsonTestResult.errorMessage && (
              <div className="text-[10px]">{jsonTestResult.errorMessage}</div>
            )}
          </div>
        )}
      </div>

      {/* Multi-Provider Priority & Auto-Fallback Order */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-mono uppercase text-[#F5D76E] font-semibold">
              Multi-Provider Activation &amp; Fallback Priority Order
            </div>
            <p className="text-[11px] text-[#A6A6A6]">
              Multiple providers stay enabled simultaneously. Automatic failover skips quota-exhausted or unavailable providers in priority order without deleting or overwriting configs.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
            <label className="inline-flex items-center gap-1.5 text-[#F5F5F5] cursor-pointer">
              <input
                type="checkbox"
                checked={priorityCfg.localFirst}
                disabled={savingPriority}
                onChange={(e) => void handleUpdatePriority({ localFirst: e.target.checked })}
                className="accent-[#D4AF37]"
              />
              <span>Local Ollama First (PC Mode)</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-[#F5F5F5] cursor-pointer">
              <input
                type="checkbox"
                checked={priorityCfg.autoFallbackOnQuota}
                disabled={savingPriority}
                onChange={(e) => void handleUpdatePriority({ autoFallbackOnQuota: e.target.checked })}
                className="accent-[#D4AF37]"
              />
              <span>Auto-Fallback on Quota Exceeded</span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
          {getOrderedProviderIds().map((pid, idx, arr) => {
            const isBuiltin = pid === 'builtin-gemini';
            const cp = isBuiltin ? null : (settings?.customProviders || []).find((c) => c.id === pid);
            if (!isBuiltin && !cp) return null;
            const enabled = isBuiltin ? settings?.builtinGeminiEnabled !== false : cp!.enabled !== false;
            const displayName = isBuiltin ? 'Built-in Gemini' : cp!.name;
            const model = isBuiltin ? aiModel : cp!.modelId;
            return (
              <div
                key={pid}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border text-[11px] font-mono ${
                  enabled ? 'border-[#302719] bg-[#050505]' : 'border-[#221D15] bg-[#090909] opacity-70'
                }`}
              >
                <div className="min-w-0 truncate">
                  <span className="text-[#D4AF37] mr-1.5">#{idx + 1}</span>
                  <span className="text-[#F5F5F5] font-semibold">{displayName}</span>
                  <span className="text-[#8E8E8E] ml-1.5">{model}</span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span
                    className={`px-1 py-0.5 rounded text-[9px] ${
                      enabled ? 'bg-[#00D68F]/15 text-[#00D68F]' : 'bg-[#1F1B14] text-[#8E8E8E]'
                    }`}
                  >
                    {enabled ? 'ON' : 'OFF'}
                  </span>
                  <button
                    type="button"
                    disabled={savingPriority || idx === 0}
                    onClick={() => void handleMovePriority(pid, -1)}
                    className="p-1 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E] disabled:opacity-30 cursor-pointer"
                    title="Move higher priority"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={savingPriority || idx === arr.length - 1}
                    onClick={() => void handleMovePriority(pid, 1)}
                    className="p-1 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E] disabled:opacity-30 cursor-pointer"
                    title="Move lower priority"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Custom External AI Engine Routing */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#D4AF37]" />
            <span className="text-xs font-mono uppercase text-[#F5D76E] font-semibold">
              Custom Server AI Engines ({settings?.customProviders?.length || 0})
            </span>
          </div>
          {activeCustom && (
            <span className="px-2 py-0.5 rounded bg-[#00D68F]/15 border border-[#00D68F]/40 text-[10px] font-mono text-[#00D68F]">
              PRIMARY: {activeCustom.name} · {activeCustom.modelId}
            </span>
          )}
        </div>

        {provMsg && <div className="p-2 rounded bg-[#00D68F]/10 border border-[#00D68F]/40 text-xs text-[#00D68F]">{provMsg}</div>}
        {provErr && <div className="p-2 rounded bg-[#FF4D5A]/10 border border-[#FF4D5A]/40 text-xs text-[#FF4D5A]">{provErr}</div>}
        {lastReport && <AutoTestReportCard report={lastReport} />}

        {(settings?.customProviders || []).map((p) => {
          const isEditing = editingId === p.id;
          const isBusy = busyEngineId === p.id;
          const isEnabled = p.enabled !== false;
          const statusColor = granularHealthBadgeCls(p.healthStatus);
          const delConfirm = pendingDeleteConfirm?.id === p.id ? pendingDeleteConfirm : null;
          return (
            <div key={p.id} className="p-3 rounded bg-[#050505] border border-[#302719] space-y-2 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[#F5F5F5]">{p.name}</span>
                    <span className="font-mono text-[10px] text-[#D4AF37]">
                      {p.providerType || p.protocol} · {p.modelId}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border font-mono text-[9px] font-bold ${
                        isEnabled
                          ? 'text-[#00D68F] border-[#00D68F]/40 bg-[#00D68F]/10'
                          : 'text-[#8E8E8E] border-[#302719] bg-[#141414]'
                      }`}
                    >
                      {isEnabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border font-mono text-[9px] font-bold ${statusColor}`}>
                      {p.healthStatus || p.status || 'UNVERIFIED'}
                    </span>
                    {p.active && (
                      <span className="px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-mono text-[9px] font-bold">
                        PRIMARY
                      </span>
                    )}
                    {p.isFallback && (
                      <span className="px-1.5 py-0.5 rounded bg-[#3B82F6]/20 border border-[#3B82F6]/50 text-[#93C5FD] font-mono text-[9px] font-bold">
                        FALLBACK
                      </span>
                    )}
                    {p.circuitState === 'open' && (
                      <span className="px-1.5 py-0.5 rounded bg-[#FF4D5A]/20 border border-[#FF4D5A]/50 text-[#FF4D5A] font-mono text-[9px] font-bold">
                        CIRCUIT OPEN
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] break-all">
                    {p.baseUrl}{p.providerType === 'ollama' ? '' : ` · Key: ${p.keyMasked}`}
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>Priority: #{(p.priorityOrder ?? 0) + 1}</span>
                    <span>Latency: {typeof p.lastLatencyMs === 'number' ? `${p.lastLatencyMs}ms` : '—'}</span>
                    <span>HTTP: {p.lastHttpStatus ?? '—'}</span>
                    <span>Usage: {p.usage?.requests ?? 0} req ({p.usage?.successes ?? 0} ok / {p.usage?.failures ?? 0} fail)</span>
                    <span>Last test: {p.lastTestedAt ? new Date(p.lastTestedAt).toLocaleTimeString() : 'never'}</span>
                    <span className="text-[#00D68F]">Saved for AI Selection: {(p.savedModels?.length ?? (p.modelId ? 1 : 0))}</span>
                    {p.availableModels?.length ? <span>Discovered: {p.availableModels.length}</span> : null}
                  </div>
                  {p.lastErrorMessage && (
                    <div className="text-[10px] font-mono text-[#FF4D5A]">
                      Last error ({p.lastErrorCategory || 'ERROR'}): {p.lastErrorMessage}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleToggleEnabled(p.id, p.name, !isEnabled)}
                    disabled={isBusy}
                    className={`h-7 px-2 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                      isEnabled
                        ? 'border-[#00D68F]/45 bg-[#00D68F]/10 text-[#00D68F]'
                        : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
                    }`}
                    title={isEnabled ? 'Disable in failover pool' : 'Enable simultaneously in multi-provider pool'}
                  >
                    <Power className="w-3 h-3" />
                    <span>{isEnabled ? 'Disable' : 'Enable'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDiscoverSaved(p)}
                    disabled={isBusy}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5F5F5] cursor-pointer"
                  >
                    Discover
                  </button>
                  <button
                    type="button"
                    onClick={() => setModelsOpenId(modelsOpenId === p.id ? null : p.id)}
                    className={`h-7 px-2 rounded border text-[10px] font-mono cursor-pointer ${
                      modelsOpenId === p.id
                        ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E]'
                        : 'border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E]'
                    }`}
                  >
                    Saved Models ({p.savedModels?.length ?? (p.modelId ? 1 : 0)})
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTest(p.id)}
                    disabled={isBusy}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] cursor-pointer"
                  >
                    {isBusy ? '...' : 'Test Model'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRetry(p.id)}
                    disabled={isBusy}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => (isEditing ? setEditingId(null) : handleStartEdit(p))}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[10px] font-mono text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" /> Edit
                  </button>
                  {p.active ? (
                    <button
                      type="button"
                      onClick={() => void handleDeactivate(p.id, p.name)}
                      disabled={isBusy}
                      className="h-7 px-2 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[10px] font-mono text-[#FF4D5A] cursor-pointer"
                    >
                      Deactivate
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleActivate(p.id)}
                      disabled={isBusy}
                      className="h-7 px-2.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-mono text-[10px] font-bold cursor-pointer"
                    >
                      Set Primary
                    </button>
                  )}
                  {!p.active && (
                    <button
                      type="button"
                      onClick={() => void handleToggleFallback(p)}
                      disabled={isBusy}
                      className="h-7 px-2 rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 text-[10px] font-mono text-[#93C5FD] cursor-pointer"
                    >
                      {p.isFallback ? 'Clear Fallback' : 'Set Fallback'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDelete(p.id, p.name, false)}
                    disabled={isBusy}
                    aria-label={`Delete ${p.name}`}
                    className="p-1.5 text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {delConfirm && (
                <div className="p-2.5 rounded border border-[#F59E0B]/50 bg-[#F59E0B]/10 text-[11px] font-mono space-y-2">
                  <div className="flex items-start gap-2 text-[#FBBF24]">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold">{delConfirm.error}</div>
                      {delConfirm.dependentModules.length > 0 && (
                        <div className="text-[10px] text-[#E5E5E5] mt-1">
                          Affected modules:{' '}
                          {delConfirm.dependentModules.map((d) => `${d.moduleName} (${d.role})`).join(', ')}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPendingDeleteConfirm(null)}
                      className="h-6 px-2.5 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(p.id, p.name, true)}
                      disabled={isBusy}
                      className="h-6 px-2.5 rounded bg-[#FF4D5A] text-[#050505] font-bold cursor-pointer"
                    >
                      Confirm Delete &amp; Detach Only This Provider
                    </button>
                  </div>
                </div>
              )}

              {modelsOpenId === p.id && (() => {
                const savedList: DiscoveredAiModel[] = p.savedModels && p.savedModels.length > 0
                  ? p.savedModels
                  : p.modelId
                  ? [{ id: p.modelId, displayName: p.modelId, supportedMethods: ['generateContent'], supportsGeneration: true, multimodal: false, reasoning: false }]
                  : [];
                const savedIds = new Set(savedList.map((m) => m.id));
                const discoveredList = p.availableModels || [];
                const discFilter = (discoveredFilters[p.id] || '').trim().toLowerCase();
                const filteredDiscovered = discoveredList.filter(
                  (m) => !discFilter || m.id.toLowerCase().includes(discFilter) || (m.displayName || '').toLowerCase().includes(discFilter)
                );
                const manualDraft = manualModelDrafts[p.id] || '';
                return (
                  <div className="pt-2.5 border-t border-[#302719] space-y-2.5 text-[11px]">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-[10px] uppercase text-[#00D68F] font-semibold">
                          Saved Models ({savedList.length}) — Shown in AI Selection
                        </span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={manualDraft}
                            onChange={(e) => setManualModelDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            placeholder="Add manual model ID..."
                            className="h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[10px] font-mono text-[#F5D76E]"
                          />
                          <button
                            type="button"
                            disabled={isBusy || !manualDraft.trim()}
                            onClick={() => void handleSaveModelToProvider(p.id, p.name, manualDraft.trim())}
                            className="h-7 px-2.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[10px] font-mono font-bold disabled:opacity-40 cursor-pointer"
                          >
                            Save Model
                          </button>
                        </div>
                      </div>
                      {savedList.length === 0 ? (
                        <div className="text-[10px] font-mono text-[#A6A6A6]">No models saved yet under this provider.</div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {savedList.map((sm) => (
                            <span
                              key={sm.id}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 font-mono text-[10px] text-[#E5E5E5]"
                            >
                              <span>{sm.id}</span>
                              {sm.id === p.modelId && <span className="text-[9px] text-[#F5D76E]">(DEFAULT)</span>}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRemoveSavedModel(p.id, p.name, sm.id)}
                                className="text-[#FF4D5A] hover:text-[#FF8A92] cursor-pointer"
                                title={`Remove ${sm.id} from saved models`}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-[#241E14]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-[10px] uppercase text-[#A6A6A6]">
                          Discovered Models ({discoveredList.length}) — Hidden from AI Selection until saved
                        </span>
                        {discoveredList.length > 0 && (
                          <input
                            type="text"
                            value={discoveredFilters[p.id] || ''}
                            onChange={(e) => setDiscoveredFilters((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            placeholder="Filter discovered..."
                            className="h-6 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[10px] font-mono text-[#F5F5F5]"
                          />
                        )}
                      </div>
                      {discoveredList.length === 0 ? (
                        <div className="text-[10px] font-mono text-[#8E8E8E]">
                          Click &quot;Discover&quot; to browse live models from this provider, then save only the ones you want.
                        </div>
                      ) : (
                        <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                          {filteredDiscovered.slice(0, 100).map((dm) => {
                            const alreadySaved = savedIds.has(dm.id);
                            return (
                              <div
                                key={dm.id}
                                className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#0D0D0D] border border-[#241E14] font-mono text-[10px]"
                              >
                                <span className="truncate text-[#E5E5E5]">
                                  {dm.id}
                                  {dm.deprecated ? <span className="ml-1 text-[#FF4D5A]">[DEPRECATED]</span> : null}
                                  {!dm.supportsGeneration ? <span className="ml-1 text-[#8E8E8E]">[NO GEN]</span> : null}
                                </span>
                                {alreadySaved ? (
                                  <span className="text-[#00D68F] shrink-0">Saved</span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleSaveModelToProvider(p.id, p.name, dm)}
                                    className="px-2 py-0.5 rounded border border-[#D4AF37]/50 bg-[#D4AF37]/10 hover:bg-[#D4AF37]/25 text-[#F5D76E] shrink-0 cursor-pointer"
                                  >
                                    Save Model
                                  </button>
                                )}
                              </div>
                            );
                          })}
                          {filteredDiscovered.length > 100 && (
                            <div className="text-[10px] font-mono text-[#8E8E8E] px-1">
                              Showing first 100 of {filteredDiscovered.length} matches — narrow your filter to find more.
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {isEditing && (
                <form onSubmit={handleSaveEdit} className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-[#302719]">
                  <input type="text" required value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Engine Name" className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#F5F5F5]" />
                  <select value={editType} onChange={(e) => setEditType(e.target.value as AiProviderType)} className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]">
                    {AI_PROVIDER_OPTIONS.map((o) => (
                      <option key={o.type} value={o.type}>{o.label}</option>
                    ))}
                  </select>
                  <input type="url" value={editBaseUrl} onChange={(e) => setEditBaseUrl(e.target.value)} placeholder="Base URL" className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#F5F5F5]" />
                  <div className="flex gap-1.5">
                    <input type="text" required value={editModelId} onChange={(e) => setEditModelId(e.target.value)} placeholder="Model ID" className="flex-1 h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5D76E]" />
                    {p.availableModels?.length ? (
                      <select
                        value=""
                        onChange={(e) => e.target.value && setEditModelId(e.target.value)}
                        className="w-28 h-8 px-1.5 rounded bg-[#0D0D0D] border border-[#302719] text-[10px] font-mono text-[#F5F5F5]"
                      >
                        <option value="">Pick...</option>
                        {p.availableModels.filter((m) => m.supportsGeneration && !m.deprecated).map((m) => (
                          <option key={m.id} value={m.id}>{m.id}</option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                  {editType !== 'ollama' && (
                    <input type="password" value={editApiKey} onChange={(e) => setEditApiKey(e.target.value)} placeholder="New API Key (leave blank to keep saved key)" className="sm:col-span-2 h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]" />
                  )}
                  <div className="sm:col-span-2 flex items-center justify-end gap-2">
                    <button type="button" onClick={() => setEditingId(null)} className="h-7 px-3 rounded border border-[#302719] text-xs text-[#A6A6A6] cursor-pointer">
                      Cancel
                    </button>
                    <button type="submit" disabled={isBusy} className="h-7 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer">
                      {isBusy ? 'Verifying...' : 'Save & Re-Verify'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          );
        })}

        {/* Add New Engine Form */}
        <form onSubmit={handleAddProvider} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-3 border-t border-[#302719]">
          <div className="sm:col-span-2 text-[11px] font-mono uppercase text-[#F5D76E] font-semibold">
            Add &amp; Auto-Verify New AI Engine
          </div>
          <input
            type="text"
            required
            value={provName}
            onChange={(e) => setProvName(e.target.value)}
            placeholder="Engine Name (e.g. AH ASSISTANCE)"
            className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
          />
          <select
            value={provType}
            onChange={(e) => handleProviderTypeChange(e.target.value as AiProviderType)}
            className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
          >
            {AI_PROVIDER_OPTIONS.map((o) => (
              <option key={o.type} value={o.type}>
                {o.label}
              </option>
            ))}
          </select>
          <input
            type="url"
            value={provBaseUrl}
            onChange={(e) => setProvBaseUrl(e.target.value)}
            placeholder="Base URL (e.g. https://generativelanguage.googleapis.com/v1beta)"
            className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
          />
          <div className="flex gap-1.5">
            <input
              type="text"
              required
              value={provModelId}
              onChange={(e) => setProvModelId(e.target.value)}
              placeholder={AI_PROVIDER_OPTIONS.find((o) => o.type === provType)?.modelPlaceholder || 'Model ID'}
              className="flex-1 h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
            />
            <button
              type="button"
              onClick={() => void handleDiscoverFormModels()}
              disabled={discoveringForm}
              className="h-8 px-2.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] shrink-0 cursor-pointer"
            >
              {discoveringForm ? '...' : 'Discover Models'}
            </button>
          </div>
          {discoveredFormModels.length > 0 && (
            <div className="sm:col-span-2">
              <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">
                Discovered Live Models ({discoveredFormModels.length}) — Select to populate Model ID:
              </label>
              <select
                value={provModelId}
                onChange={(e) => setProvModelId(e.target.value)}
                className="w-full h-8 px-2.5 rounded bg-[#050505] border border-[#D4AF37]/50 text-xs font-mono text-[#F5D76E]"
              >
                {discoveredFormModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                    {m.deprecated ? ' [DEPRECATED]' : ''}
                    {!m.supportsGeneration ? ' [NO GENERATION]' : ''}
                    {m.multimodal ? ' · Vision' : ''}
                    {m.reasoning ? ' · Reasoning' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          {provType !== 'ollama' && (
            <input
              type="password"
              required
              value={provApiKey}
              onChange={(e) => setProvApiKey(e.target.value)}
              placeholder="API Key (stored server-side only, never exposed to browsers)"
              className="sm:col-span-2 h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
            />
          )}
          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-[#A6A6A6] cursor-pointer">
              <input type="checkbox" checked={provActivate} onChange={(e) => setProvActivate(e.target.checked)} className="accent-[#D4AF37]" />
              <span>Verify live &amp; activate immediately if test passes</span>
            </label>
            <button
              type="submit"
              disabled={savingProvider}
              className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold cursor-pointer"
            >
              {savingProvider ? 'Testing & Verifying...' : 'Save, Test & Auto-Activate'}
            </button>
          </div>
        </form>
      </div>

      {/* Diagnostics Drawer */}
      {diagOpen && (
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-mono uppercase text-[#F5D76E] font-semibold">
              AI Engine Diagnostics &amp; Event Log (Sanitized)
            </div>
            <button
              type="button"
              onClick={() => void loadDiagnostics()}
              className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${loadingDiag ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
          {diagEvents.length === 0 ? (
            <div className="text-xs text-[#A6A6A6] font-mono">No diagnostic events recorded yet in this session.</div>
          ) : (
            <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
              {diagEvents.map((ev) => (
                <div
                  key={ev.id}
                  className={`p-2 rounded border text-[10px] font-mono ${
                    ev.ok ? 'bg-[#050505] border-[#302719] text-[#A6A6A6]' : 'bg-[#FF4D5A]/5 border-[#FF4D5A]/30 text-[#FF4D5A]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#F5F5F5]">
                      [{ev.action}] {ev.engineName} · {ev.provider} · {ev.modelId}
                    </span>
                    <span>
                      {ev.httpStatus ? `HTTP ${ev.httpStatus} · ` : ''}
                      {typeof ev.latencyMs === 'number' ? `${ev.latencyMs}ms · ` : ''}
                      {new Date(ev.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="mt-0.5 break-words">{ev.message}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SignalsManagementModule() {
  const [signals, setSignals] = useState<TradeSignal[]>([]);
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch<{ signals: TradeSignal[] }>('/api/admin-center/signals');
    setSignals(res.signals || []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const patchStatus = async (id: string, status: SignalStatus) => {
    await apiFetch(`/api/admin-center/signals/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await load();
  };

  const deleteSig = async (id: string) => {
    await apiFetch(`/api/admin-center/signals/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await load();
  };

  const visible = signals.filter((s) => {
    const t = q.trim().toLowerCase();
    return !t || s.symbol.toLowerCase().includes(t) || s.tradeCode.toLowerCase().includes(t);
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E]">22 · Signals &amp; Alerts Management</h2>
          <p className="text-xs text-[#A6A6A6]">Inspect all AI trade setups, override outcome status, or purge obsolete setups.</p>
        </div>
        <div className="flex items-center gap-2">
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search symbol / code..." className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#F5F5F5]" />
          <button type="button" onClick={load} className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] text-xs text-[#F5D76E] cursor-pointer">
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {visible.map((s) => (
          <div key={s.id} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div className="flex items-center gap-2 font-mono">
                <Activity className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span className="font-bold text-[#F5D76E]">{s.tradeCode}</span>
                <span className="text-[#F5F5F5]">{s.symbol} {s.timeframe}</span>
                <span className={s.direction === 'LONG' ? 'text-[#00D68F]' : s.direction === 'SHORT' ? 'text-[#FF4D5A]' : 'text-[#A6A6A6]'}>
                  {s.direction} ({s.confidenceScore}%)
                </span>
              </div>
              <div className="text-[11px] font-mono text-[#A6A6A6] mt-0.5">
                Entry {s.entry} · SL {s.stopLoss} · TP1 {s.tp1} · RR 1:{s.riskReward}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={s.status}
                onChange={(e) => patchStatus(s.id, e.target.value as SignalStatus)}
                className="h-8 px-2 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
              >
                {(['ACTIVE', 'TP1_HIT', 'TP2_HIT', 'TP3_HIT', 'SL_HIT', 'CLOSED', 'INVALIDATED'] as const).map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
              <button type="button" onClick={() => deleteSig(s.id)} className="p-1.5 text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

interface SyncedAnnouncementWithStats extends SyncedAnnouncementRecord {
  stats?: {
    delivered: number;
    read: number;
    clicked: number;
  };
}

export function AnnouncementsModule({ onPolicyUpdated }: { onPolicyUpdated: () => void }) {
  const [items, setItems] = useState<AnnouncementRecord[]>([]);
  const [syncedItems, setSyncedItems] = useState<SyncedAnnouncementWithStats[]>([]);
  const [officialProfile, setOfficialProfile] = useState<OfficialAdminProfile | null>(null);
  const [offName, setOffName] = useState('');
  const [offBadge, setOffBadge] = useState('');
  const [offDesc, setOffDesc] = useState('');
  const [offMsg, setOffMsg] = useState('');

  // Synchronized global announcement composer
  const [syncTitle, setSyncTitle] = useState('');
  const [syncMessage, setSyncMessage] = useState('');
  const [syncCategory, setSyncCategory] = useState<SyncedAnnouncementCategory>('UPDATE');
  const [syncSeverity, setSyncSeverity] = useState<'INFO' | 'GOLD' | 'WARNING' | 'CRITICAL'>('GOLD');
  const [syncAudience, setSyncAudience] = useState<'ALL' | 'FREE' | 'PAID' | 'VIP'>('ALL');
  const [pinInTraders, setPinInTraders] = useState(true);
  const [showTopBanner, setShowTopBanner] = useState(true);
  const [syncImageUrl, setSyncImageUrl] = useState('');
  const [syncUploadingImg, setSyncUploadingImg] = useState(false);
  const [syncImgErr, setSyncImgErr] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');

  // Legacy quick banner state
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [severity, setSeverity] = useState<'INFO' | 'GOLD' | 'WARNING' | 'CRITICAL'>('GOLD');
  const [ctaLabel, setCtaLabel] = useState('');
  const [ctaSection, setCtaSection] = useState('charts');

  const load = useCallback(async () => {
    const [banRes, syncRes] = await Promise.all([
      apiFetch<{ announcements: AnnouncementRecord[] }>('/api/admin-center/announcements'),
      apiFetch<{ syncedAnnouncements: SyncedAnnouncementWithStats[]; officialProfile: OfficialAdminProfile }>(
        '/api/admin-center/synced-announcements'
      ),
    ]);
    setItems(banRes.announcements || []);
    setSyncedItems(syncRes.syncedAnnouncements || []);
    if (syncRes.officialProfile) {
      setOfficialProfile(syncRes.officialProfile);
      setOffName(syncRes.officialProfile.displayName || '');
      setOffBadge(syncRes.officialProfile.badgeLabel || '');
      setOffDesc(syncRes.officialProfile.description || '');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveOfficial = async (e: React.FormEvent) => {
    e.preventDefault();
    setOffMsg('');
    const res = await apiFetch<{ officialProfile: OfficialAdminProfile }>('/api/admin-center/official-profile', {
      method: 'PATCH',
      body: JSON.stringify({
        displayName: offName.trim(),
        badgeLabel: offBadge.trim(),
        description: offDesc.trim(),
      }),
    });
    setOfficialProfile(res.officialProfile);
    setOffMsg('Official AH TRADING Admin Profile saved & synced.');
    onPolicyUpdated();
  };

  const handleUploadOfficialAvatar = async (file: File) => {
    setOffMsg('');
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/admin-center/official-profile/avatar', {
      method: 'POST',
      credentials: 'same-origin',
      headers: getAuthHeaders(),
      body: fd,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error || 'Avatar upload failed');
    setOfficialProfile(json.officialProfile);
    setOffMsg('Official Admin avatar updated.');
    onPolicyUpdated();
  };

  const handleUploadAnnouncementImage = async (file: File) => {
    setSyncImgErr('');
    setSyncUploadingImg(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/admin-center/announcements/image', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getAuthHeaders(),
        body: fd,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Image upload failed');
      setSyncImageUrl(json.url || '');
    } catch (err) {
      setSyncImgErr(err instanceof Error ? err.message : 'Image upload failed');
    } finally {
      setSyncUploadingImg(false);
    }
  };

  const handlePublishSynced = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!syncTitle.trim() || !syncMessage.trim()) return;
    setSyncBusy(true);
    setSyncNotice('');
    setSyncImgErr('');
    try {
      const res = await apiFetch<{ deliveredCount: number; announcement: SyncedAnnouncementWithStats }>(
        '/api/admin-center/synced-announcements',
        {
          method: 'POST',
          body: JSON.stringify({
            title: syncTitle.trim(),
            message: syncMessage.trim(),
            category: syncCategory,
            severity: syncSeverity,
            targetAudience: syncAudience,
            pinInTraders,
            showTopBanner,
            imageUrl: syncImageUrl || undefined,
          }),
        }
      );
      setSyncTitle('');
      setSyncMessage('');
      setSyncImageUrl('');
      setSyncNotice(
        `Published synchronized announcement ${res.announcement.announcementId} -> Posted in TRADERS + notified ${res.deliveredCount} users.`
      );
      await load();
      onPolicyUpdated();
    } finally {
      setSyncBusy(false);
    }
  };

  const toggleSyncedActive = async (item: SyncedAnnouncementWithStats) => {
    await apiFetch(`/api/admin-center/synced-announcements/${encodeURIComponent(item.announcementId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !item.active }),
    });
    await load();
    onPolicyUpdated();
  };

  const deleteSynced = async (announcementId: string) => {
    await apiFetch(`/api/admin-center/synced-announcements/${encodeURIComponent(announcementId)}`, {
      method: 'DELETE',
    });
    await load();
    onPolicyUpdated();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/admin-center/announcements', {
      method: 'POST',
      body: JSON.stringify({
        title: title.trim(),
        message: message.trim(),
        severity,
        placement: 'TOP_BANNER',
        targetAudience: 'ALL',
        active: true,
        ctaLabel: ctaLabel.trim() || undefined,
        ctaSection: ctaLabel.trim() ? ctaSection : undefined,
      }),
    });
    setTitle('');
    setMessage('');
    setCtaLabel('');
    await load();
    onPolicyUpdated();
  };

  const toggleActive = async (a: AnnouncementRecord) => {
    await apiFetch('/api/admin-center/announcements', {
      method: 'POST',
      body: JSON.stringify({ ...a, active: !a.active }),
    });
    await load();
    onPolicyUpdated();
  };

  const remove = async (id: string) => {
    await apiFetch(`/api/admin-center/announcements/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await load();
    onPolicyUpdated();
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-lg font-bold text-[#F5D76E]">
          23 · Official Admin Profile &amp; Synchronized Announcements
        </h2>
        <p className="text-xs text-[#A6A6A6]">
          One unified publish action pushes announcements atomically to the Top Terminal Banner, Official TRADERS Feed Post, and real-time per-user Notifications with click tracking.
        </p>
      </div>

      {/* Official AH TRADING Admin Profile Editor */}
      <form onSubmit={handleSaveOfficial} className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-mono uppercase text-[#F5D76E] font-semibold">
            <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
            <span>Official AH TRADING Admin Profile (Appears in TRADERS &amp; Official Announcements)</span>
          </div>
          {officialProfile && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-bold">
              <BadgeCheck className="w-3 h-3" /> {officialProfile.badgeLabel}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="w-14 h-14 rounded-full border border-[#D4AF37]/60 bg-[#1A1710] overflow-hidden flex items-center justify-center shrink-0">
            {officialProfile?.avatarUrl ? (
              <img src={officialProfile.avatarUrl} alt="Official" className="w-full h-full object-cover" />
            ) : (
              <ShieldCheck className="w-6 h-6 text-[#D4AF37]" />
            )}
          </div>
          <label className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>Upload Official Avatar</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleUploadOfficialAvatar(file);
              }}
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Official Display Name</label>
            <input
              type="text"
              value={offName}
              onChange={(e) => setOffName(e.target.value)}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5D76E] font-semibold"
            />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Verification Badge Label</label>
            <input
              type="text"
              value={offBadge}
              onChange={(e) => setOffBadge(e.target.value)}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
            />
          </div>
        </div>
        <div>
          <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Official Desk Description</label>
          <input
            type="text"
            value={offDesc}
            onChange={(e) => setOffDesc(e.target.value)}
            className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          {offMsg ? <span className="text-xs text-[#00D68F]">{offMsg}</span> : <span />}
          <button type="submit" className="h-8 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer">
            Save Official Profile
          </button>
        </div>
      </form>

      {/* ONE Synchronized Global Announcement Publisher */}
      <form onSubmit={handlePublishSynced} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-mono uppercase text-[#F5D76E] font-semibold">
          <Megaphone className="w-4 h-4 text-[#D4AF37]" />
          <span>Publish Synchronized Global Announcement (TRADERS + Notifications + Top Banner)</span>
        </div>

        {syncNotice && (
          <div className="p-2.5 rounded bg-[#00D68F]/10 border border-[#00D68F]/40 text-xs text-[#00D68F]">
            {syncNotice}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
          <input
            type="text"
            required
            value={syncTitle}
            onChange={(e) => setSyncTitle(e.target.value)}
            placeholder="Announcement Title"
            className="sm:col-span-2 h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
          />
          <select
            value={syncCategory}
            onChange={(e) => setSyncCategory(e.target.value as SyncedAnnouncementCategory)}
            className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
          >
            <option value="UPDATE">UPDATE</option>
            <option value="ALERT">ALERT</option>
            <option value="SIGNAL">SIGNAL</option>
            <option value="MAINTENANCE">MAINTENANCE</option>
            <option value="FEATURE">FEATURE</option>
            <option value="GENERAL">GENERAL</option>
          </select>
          <select
            value={syncAudience}
            onChange={(e) => setSyncAudience(e.target.value as typeof syncAudience)}
            className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
          >
            <option value="ALL">ALL USERS</option>
            <option value="VIP">VIP USERS</option>
            <option value="PAID">PAID USERS</option>
            <option value="FREE">FREE USERS</option>
          </select>
        </div>

        <textarea
          rows={3}
          required
          value={syncMessage}
          onChange={(e) => setSyncMessage(e.target.value)}
          placeholder="Official announcement details..."
          className="w-full p-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
        />

        {/* Gallery Image Upload (PNG / JPEG / WEBP, max 5MB) */}
        <div className="rounded border border-[#302719] bg-[#050505] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-mono text-[#A6A6A6]">
              Optional Announcement Image (Gallery PNG / JPEG / WEBP · Syncs to Banner, TRADERS &amp; Notifications)
            </span>
            <div className="flex items-center gap-2">
              <label className="h-7 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[11px] font-mono font-semibold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap">
                <ImagePlus className="w-3.5 h-3.5" />
                <span>
                  {syncUploadingImg
                    ? 'Uploading...'
                    : syncImageUrl
                    ? 'Change Image'
                    : 'Upload Image From Gallery'}
                </span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleUploadAnnouncementImage(file);
                  }}
                />
              </label>
              {syncImageUrl && (
                <button
                  type="button"
                  onClick={() => setSyncImageUrl('')}
                  className="h-7 px-2.5 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <X className="w-3 h-3" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          </div>

          {syncImgErr && <div className="text-[11px] text-[#FF4D5A]">{syncImgErr}</div>}

          {syncImageUrl && (
            <div className="pt-1 flex items-center gap-3">
              <img
                src={syncImageUrl}
                alt="Announcement preview"
                className="max-h-36 rounded border border-[#302719] object-contain bg-[#0D0D0D]"
              />
              <span className="text-[11px] font-mono text-[#00D68F]">
                Image uploaded and ready to publish globally.
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[#A6A6A6]">
            <select
              value={syncSeverity}
              onChange={(e) => setSyncSeverity(e.target.value as typeof syncSeverity)}
              className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
            >
              <option value="GOLD">Severity: GOLD</option>
              <option value="INFO">Severity: INFO</option>
              <option value="WARNING">Severity: WARNING</option>
              <option value="CRITICAL">Severity: CRITICAL</option>
            </select>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={pinInTraders}
                onChange={(e) => setPinInTraders(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>Pin Official Post in TRADERS</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={showTopBanner}
                onChange={(e) => setShowTopBanner(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>Show Top Terminal Banner</span>
            </label>
          </div>
          <button
            type="submit"
            disabled={syncBusy}
            className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{syncBusy ? 'Publishing...' : 'Publish Everywhere'}</span>
          </button>
        </div>
      </form>

      {/* Published Synced Announcements + Delivery / Read / Click Analytics */}
      <div className="space-y-2">
        {syncedItems.map((item) => (
          <div key={item.announcementId} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 border border-[#D4AF37]/40 font-mono text-[10px] text-[#F5D76E]">
                  {item.category}
                </span>
                <span className="font-semibold text-[#F5F5F5]">{item.title}</span>
                <span className="font-mono text-[10px] text-[#A6A6A6]">
                  ID: {item.announcementId} · Audience: {item.targetAudience}
                </span>
              </div>
              <div className="text-[#A6A6A6] line-clamp-2">{item.message}</div>
              {item.imageUrl && (
                <div className="pt-1">
                  <img
                    src={item.imageUrl}
                    alt={item.title}
                    className="max-h-24 rounded border border-[#302719] object-cover"
                  />
                </div>
              )}
              {item.stats && (
                <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-[#00D68F]">
                  <span>Delivered: {item.stats.delivered}</span>
                  <span>Read: {item.stats.read}</span>
                  <span>Clicked Deep-Link: {item.stats.clicked}</span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => toggleSyncedActive(item)}
                className={`h-7 px-2.5 rounded text-[11px] font-mono cursor-pointer ${
                  item.active ? 'bg-[#00D68F]/15 text-[#00D68F]' : 'bg-[#141414] text-[#A6A6A6]'
                }`}
              >
                {item.active ? 'ACTIVE' : 'PAUSED'}
              </button>
              <button
                type="button"
                onClick={() => deleteSynced(item.announcementId)}
                className="h-7 px-2.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                title="Delete across banner, TRADERS post, and notifications"
              >
                <Trash2 className="w-3 h-3" />
                <span>Delete All</span>
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Legacy Top-Bar Quick Banners (preserved) */}
      <div className="pt-4 border-t border-[#302719] space-y-3">
        <div className="text-xs font-mono uppercase text-[#A6A6A6]">Quick Top-Bar Only Banners</div>
        <form onSubmit={handleSave} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input type="text" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Banner Title" className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]" />
            <select value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)} className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]">
              <option value="GOLD">GOLD VIP</option>
              <option value="INFO">INFO</option>
              <option value="WARNING">WARNING</option>
              <option value="CRITICAL">CRITICAL</option>
            </select>
            <input type="text" value={ctaLabel} onChange={(e) => setCtaLabel(e.target.value)} placeholder="CTA Button Label (optional)" className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]" />
          </div>
          <div className="flex flex-wrap gap-2">
            <input type="text" required value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Banner message text..." className="flex-1 min-w-[240px] h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]" />
            <select value={ctaSection} onChange={(e) => setCtaSection(e.target.value)} className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]">
              <option value="charts">Target: charts</option>
              <option value="vip">Target: TRADERS</option>
              <option value="profile">Target: YOUR PROFILE</option>
              <option value="analysis">Target: analysis</option>
              <option value="signals">Target: signals</option>
            </select>
            <button type="submit" className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold inline-flex items-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5" />
              <span>Publish Banner</span>
            </button>
          </div>
        </form>

        <div className="space-y-2">
          {items.map((a) => (
            <div key={a.id} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Megaphone className="w-4 h-4 text-[#D4AF37] shrink-0" />
                <div className="min-w-0">
                  <div className="font-semibold text-[#F5D76E]">{a.title} <span className="font-mono text-[10px] text-[#A6A6A6]">({a.severity})</span></div>
                  <div className="text-[#A6A6A6] truncate">{a.message}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => toggleActive(a)}
                  className={`h-7 px-2.5 rounded text-[11px] font-mono cursor-pointer ${
                    a.active ? 'bg-[#00D68F]/15 text-[#00D68F]' : 'bg-[#141414] text-[#A6A6A6]'
                  }`}
                >
                  {a.active ? 'ACTIVE' : 'PAUSED'}
                </button>
                <button type="button" onClick={() => remove(a.id)} className="p-1 text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function BroadcastNotificationsModule() {
  const [broadcasts, setBroadcasts] = useState<AdminBroadcastNotification[]>([]);
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [level, setLevel] = useState<'info' | 'success' | 'warning'>('info');
  const [target, setTarget] = useState<'ALL' | 'VIP' | 'FREE'>('ALL');
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    const res = await apiFetch<{ broadcasts: AdminBroadcastNotification[] }>('/api/admin-center/broadcasts');
    setBroadcasts(res.broadcasts || []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/admin-center/broadcasts', {
      method: 'POST',
      body: JSON.stringify({ title: title.trim(), detail: detail.trim(), level, target }),
    });
    setTitle('');
    setDetail('');
    setMsg('Real-time WebSocket notification pushed to connected terminals.');
    await load();
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-display text-lg font-bold text-[#F5D76E]">24 · In-App Notification Broadcasts</h2>
        <p className="text-xs text-[#A6A6A6]">Push live trade alerts, maintenance reminders, and VIP notices instantly via WebSocket.</p>
      </div>

      {msg && <div className="p-2.5 rounded bg-[#00D68F]/10 border border-[#00D68F]/40 text-xs text-[#00D68F]">{msg}</div>}

      <form onSubmit={send} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input type="text" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Notification Title" className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]" />
          <select value={level} onChange={(e) => setLevel(e.target.value as typeof level)} className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]">
            <option value="info">INFO</option>
            <option value="success">SUCCESS</option>
            <option value="warning">WARNING</option>
          </select>
          <select value={target} onChange={(e) => setTarget(e.target.value as typeof target)} className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]">
            <option value="ALL">ALL USERS</option>
            <option value="VIP">VIP USERS</option>
            <option value="FREE">FREE USERS</option>
          </select>
        </div>
        <div className="flex gap-2">
          <input type="text" required value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Notification body message..." className="flex-1 h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]" />
          <button type="submit" className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
            <Send className="w-3.5 h-3.5" />
            <span>Push Live</span>
          </button>
        </div>
      </form>

      <div className="space-y-2">
        {broadcasts.map((b) => (
          <div key={b.id} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#D4AF37]" />
              <div>
                <div className="font-semibold text-[#F5F5F5]">{b.title}</div>
                <div className="text-[#A6A6A6]">{b.detail}</div>
              </div>
            </div>
            <span className="text-[10px] font-mono text-[#A6A6A6]">{new Date(b.createdAt).toLocaleString()}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SupportCenterModule() {
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [replyById, setReplyById] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const res = await apiFetch<{ tickets: SupportTicketRecord[] }>('/api/admin-center/support-tickets');
    setTickets(res.tickets || []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const updateTicket = async (id: string, status: SupportTicketRecord['status']) => {
    await apiFetch(`/api/admin-center/support-tickets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status,
        ...(replyById[id]?.trim() ? { adminReply: replyById[id].trim() } : {}),
      }),
    });
    await load();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E]">25 · Support &amp; Inquiries Center</h2>
          <p className="text-xs text-[#A6A6A6]">Review user access &amp; payment help tickets and send direct admin replies.</p>
        </div>
        <button type="button" onClick={load} className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] text-xs text-[#F5D76E] cursor-pointer">
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {tickets.length === 0 ? (
        <div className="p-5 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#A6A6A6]">
          No support tickets submitted yet.
        </div>
      ) : (
        <div className="space-y-2.5">
          {tickets.map((t) => (
            <div key={t.id} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <LifeBuoy className="w-4 h-4 text-[#D4AF37]" />
                  <span className="font-semibold text-[#F5F5F5]">{t.subject}</span>
                  <span className="font-mono text-[10px] text-[#A6A6A6]">from {t.displayName} ({t.traderId})</span>
                </div>
                <span className="px-2 py-0.5 rounded bg-[#1A1710] border border-[#302719] font-mono text-[10px] text-[#F5D76E]">
                  {t.status}
                </span>
              </div>
              <p className="text-[#E5E5E5] bg-[#050505] p-2.5 rounded border border-[#302719]">{t.message}</p>
              {t.adminReply && (
                <div className="text-[#00D68F] font-mono text-[11px]">Last Reply: {t.adminReply}</div>
              )}
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={replyById[t.id] || ''}
                  onChange={(e) => setReplyById((prev) => ({ ...prev, [t.id]: e.target.value }))}
                  placeholder="Write admin reply..."
                  className="flex-1 min-w-[200px] h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                />
                <button
                  type="button"
                  onClick={() => updateTicket(t.id, 'IN_PROGRESS')}
                  className="h-8 px-3 rounded border border-[#302719] bg-[#141414] text-xs text-[#F5F5F5] cursor-pointer"
                >
                  Reply (In Progress)
                </button>
                <button
                  type="button"
                  onClick={() => updateTicket(t.id, 'RESOLVED')}
                  className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Resolve</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
