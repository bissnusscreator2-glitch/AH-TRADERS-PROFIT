import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
  KeyRound,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldAlert,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch, getAuthHeaders } from '../../lib/api';
import { AdminAutoRepairCenter } from './AdminAutoRepairCenter';
import { AdminOpenRouterPanel } from './AdminOpenRouterPanel';
import type { ProviderPriorityConfig } from '../../types/trading';

type MonitorStatus = 'OPEN' | 'RECOVERED' | 'RESOLVED';

interface ErrorHistoryItem {
  at: string;
  module: string;
  httpStatus: number | null;
  requestId?: string | null;
}

interface AiErrorMonitorEntry {
  id: string;
  fingerprint: string;
  providerId: string;
  providerName: string;
  modelName: string;
  endpointMasked: string;
  httpStatus: number | null;
  exactProviderMessage: string;
  errorCategory: string;
  requestId: string | null;
  affectedModule: string;
  frequency: number;
  firstOccurrenceAt: string;
  lastOccurrenceAt: string;
  status: MonitorStatus;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  recoveredAt?: string | null;
  history: ErrorHistoryItem[];
}

interface ProviderQuotaHealth {
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  quotaState: string;
  lastSuccessAt: string | null;
  last429At: string | null;
  lastFailureAt: string | null;
  lastErrorCategory: string | null;
  lastErrorMessage: string | null;
  consecutiveFailures: number;
  blockedUntilMs: number | null;
}

interface ProviderPreset {
  providerType: string;
  label: string;
  protocol?: string;
  defaultBaseUrl: string;
  placeholderModel?: string;
}

interface ProviderSummary {
  id: string;
  name: string;
  providerType: string;
  protocol?: string;
  modelId: string;
  baseUrl: string;
  maskedKey?: string;
  keyConfigured?: boolean;
  configured?: boolean;
  enabled?: boolean;
  healthStatus?: string;
  priorityOrder?: number;
  isActive: boolean;
  isFallback?: boolean;
  quotaHealth: ProviderQuotaHealth | null;
}

interface ReliabilityControls {
  autoFallbackEnabled: boolean;
  autoRequestsEnabled: boolean;
  dedupeCacheTtlSec: number;
}

interface QuotaSnapshot {
  primaryQuotaState: string;
  isDailyQuotaExhausted: boolean;
  isTemporarilyRateLimited: boolean;
  lastSuccessAt: string | null;
  last429At: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
}

interface ErrorCounts {
  total: number;
  open: number;
  recovered: number;
  resolved: number;
  quotaExhausted: number;
}

interface TestProbeResult {
  ok: boolean;
  badge: string;
  providerName?: string;
  modelId?: string;
  httpStatus?: number | null;
  latencyMs?: number;
  responsePreview?: string;
  errorMessage?: string;
}

const ERROR_CATEGORIES = [
  'ALL',
  'INVALID_API_KEY',
  'AUTHENTICATION_FAILED',
  'PERMISSION_DENIED',
  'RATE_LIMIT_EXCEEDED',
  'DAILY_QUOTA_EXHAUSTED',
  'MODEL_NOT_FOUND',
  'INVALID_API_ENDPOINT',
  'CONNECTION_FAILED',
  'REQUEST_TIMEOUT',
  'SERVER_ERROR',
  'INVALID_RESPONSE',
  'EMPTY_RESPONSE',
  'JSON_PARSING_ERROR',
  'PROVIDER_UNAVAILABLE',
  'BILLING_QUOTA_ERROR',
  'UNKNOWN_AI_ERROR',
];

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function statusPillCls(status: MonitorStatus): string {
  if (status === 'OPEN') return 'bg-[#FF4D5A]/15 text-[#FF4D5A] border-[#FF4D5A]/50';
  if (status === 'RECOVERED') return 'bg-[#00D68F]/15 text-[#00D68F] border-[#00D68F]/50';
  return 'bg-[#D4AF37]/15 text-[#F5D76E] border-[#D4AF37]/40';
}

function quotaBadgeCls(state?: string): string {
  if (state === 'DAILY_QUOTA_EXHAUSTED' || state === 'QUOTA_EXHAUSTED') {
    return 'bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/50';
  }
  if (state === 'RATE_LIMITED_TEMP' || state === 'RATE_LIMITED' || state === 'EMPTY_RESPONSE') {
    return 'bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/40';
  }
  if (state === 'AVAILABLE' || state === 'CONNECTED' || state === 'ACTIVE' || state === 'HEALTHY') {
    return 'bg-[#00D68F]/15 text-[#00D68F] border-[#00D68F]/50';
  }
  if (
    state === 'AUTH_ERROR' ||
    state === 'AUTH_FAILED' ||
    state === 'AUTHENTICATION_FAILED' ||
    state === 'MODEL_UNAVAILABLE' ||
    state === 'NETWORK_ERROR' ||
    state === 'UNAVAILABLE' ||
    state === 'ERROR' ||
    state === 'TIMEOUT' ||
    state === 'UPSTREAM_UNAVAILABLE'
  ) {
    return 'bg-[#FF4D5A]/15 text-[#FF4D5A] border-[#FF4D5A]/50';
  }
  return 'bg-[#1F1B14] text-[#A6A6A6] border-[#302719]';
}

export function AdminAiErrorMonitorModule({ onPolicyUpdated }: { onPolicyUpdated?: () => void }) {
  const [viewMode, setViewMode] = useState<'AUTO_REPAIR' | 'PROVIDERS' | 'OPENROUTER'>('AUTO_REPAIR');
  const [errors, setErrors] = useState<AiErrorMonitorEntry[]>([]);
  const [counts, setCounts] = useState<ErrorCounts>({
    total: 0,
    open: 0,
    recovered: 0,
    resolved: 0,
    quotaExhausted: 0,
  });
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [controls, setControls] = useState<ReliabilityControls>({
    autoFallbackEnabled: true,
    autoRequestsEnabled: false,
    dedupeCacheTtlSec: 60,
  });
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [builtin, setBuiltin] = useState<ProviderSummary | null>(null);
  const [customProviders, setCustomProviders] = useState<ProviderSummary[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string>('builtin-gemini');
  const [fallbackProviderId, setFallbackProviderId] = useState<string | null>(null);
  const [providerPriority, setProviderPriority] = useState<ProviderPriorityConfig>({
    localFirst: true,
    orderedProviderIds: ['builtin-gemini'],
    autoFallbackOnQuota: true,
    quotaRecoveryCooldownSec: 300,
    ollamaExecutionMode: 'auto',
  });
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    name: string;
    dependentModules: Array<{ moduleId: string; moduleName: string; role: string }>;
    error: string;
  } | null>(null);
  const [quota, setQuota] = useState<QuotaSnapshot | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [testResult, setTestResult] = useState<TestProbeResult | null>(null);
  const [detailEntry, setDetailEntry] = useState<AiErrorMonitorEntry | null>(null);

  // Hot-swap form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formType, setFormType] = useState<string>('gemini');
  const [formName, setFormName] = useState<string>('');
  const [formModel, setFormModel] = useState<string>('');
  const [formBaseUrl, setFormBaseUrl] = useState<string>('');
  const [formApiKey, setFormApiKey] = useState<string>('');
  const [savingProvider, setSavingProvider] = useState(false);

  const formRef = useRef<HTMLDivElement | null>(null);
  const modelInputRef = useRef<HTMLInputElement | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrMsg('');
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());

      const [errRes, provRes] = await Promise.all([
        apiFetch<{
          errors: AiErrorMonitorEntry[];
          counts: ErrorCounts;
          quota: QuotaSnapshot;
        }>(`/api/admin/ai-monitor/errors?${qs.toString()}`),
        apiFetch<{
          controls: ReliabilityControls;
          providerPriority?: ProviderPriorityConfig;
          presets: ProviderPreset[];
          activeProviderId: string;
          fallbackProviderId: string | null;
          builtin: ProviderSummary;
          customProviders: ProviderSummary[];
          quota: QuotaSnapshot;
        }>('/api/admin/ai-monitor/providers'),
      ]);
      setErrors(errRes.errors || []);
      setCounts(
        errRes.counts || { total: 0, open: 0, recovered: 0, resolved: 0, quotaExhausted: 0 }
      );
      setControls(provRes.controls);
      if (provRes.providerPriority) {
        setProviderPriority(provRes.providerPriority);
      }
      setPresets(provRes.presets || []);
      setActiveProviderId(provRes.activeProviderId || 'builtin-gemini');
      setFallbackProviderId(provRes.fallbackProviderId || null);
      setBuiltin(provRes.builtin || null);
      setCustomProviders(provRes.customProviders || []);
      setQuota(provRes.quota || errRes.quota || null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to load AI Error Monitor');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, searchQuery, statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onLive = () => {
      void loadAll();
    };
    window.addEventListener('ah:ai-error-monitor', onLive);
    window.addEventListener('ah:ai-quota-updated', onLive);
    return () => {
      window.removeEventListener('ah:ai-error-monitor', onLive);
      window.removeEventListener('ah:ai-quota-updated', onLive);
    };
  }, [loadAll]);

  const handleToggleControl = async (patch: Partial<ReliabilityControls>) => {
    setBusyId('controls');
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; controls: ReliabilityControls }>(
        '/api/admin/ai-monitor/controls',
        { method: 'PATCH', body: JSON.stringify(patch) }
      );
      setControls(res.controls);
      setNotice('AI reliability controls updated.');
      onPolicyUpdated?.();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to update controls');
    } finally {
      setBusyId(null);
    }
  };

  const handleTestProvider = async (providerId: string) => {
    setBusyId(`test:${providerId}`);
    setTestResult(null);
    setErrMsg('');
    setNotice('');
    try {
      const res = await apiFetch<TestProbeResult>(
        `/api/admin/ai-monitor/providers/${encodeURIComponent(providerId)}/test`,
        { method: 'POST' }
      );
      setTestResult(res);
      setNotice(`Test completed: ${res.badge}`);
      await loadAll();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Connection failed';
      setTestResult({ ok: false, badge: 'CONNECTION FAILED', errorMessage: msg });
      await loadAll();
    } finally {
      setBusyId(null);
    }
  };

  const handleClearLocalPause = async (providerId: string) => {
    setBusyId(`reset:${providerId}`);
    setErrMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        `/api/admin/ai-monitor/providers/${encodeURIComponent(providerId)}/reset-local-quota`,
        { method: 'POST' }
      );
      setNotice(res.message);
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to clear local pause');
    } finally {
      setBusyId(null);
    }
  };

  const handleActivateProvider = async (providerId: string, role: 'primary' | 'fallback') => {
    setBusyId(`${role}:${providerId}`);
    setErrMsg('');
    setNotice('');
    try {
      await apiFetch(`/api/admin/ai-monitor/providers/${encodeURIComponent(providerId)}/activate`, {
        method: 'POST',
        body: JSON.stringify({ role }),
      });
      setNotice(
        `Updated ${role} provider. All strategies, ICT rules, indicators, charts, and history preserved.`
      );
      onPolicyUpdated?.();
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to switch provider');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleProviderEnabled = async (providerId: string, name: string, nextEnabled: boolean) => {
    setBusyId(`toggle:${providerId}`);
    setErrMsg('');
    setNotice('');
    try {
      await apiFetch(`/api/admin/ai-monitor/providers/${encodeURIComponent(providerId)}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      setNotice(
        `${nextEnabled ? 'Enabled' : 'Disabled'} "${name}" without modifying other enabled providers or saved configurations.`
      );
      onPolicyUpdated?.();
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to toggle provider state');
    } finally {
      setBusyId(null);
    }
  };

  const handleUpdatePriority = async (patch: Partial<ProviderPriorityConfig>) => {
    setBusyId('priority');
    setErrMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; providerPriority: ProviderPriorityConfig }>(
        '/api/admin/ai-monitor/providers/priority',
        { method: 'PUT', body: JSON.stringify(patch) }
      );
      setProviderPriority(res.providerPriority);
      setNotice('Provider priority & failover preferences updated.');
      onPolicyUpdated?.();
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to update priority');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteProvider = async (providerId: string, name: string, force = false) => {
    setBusyId(`del:${providerId}`);
    setErrMsg('');
    setNotice('');
    try {
      const res = await fetch(
        `/api/admin/ai-monitor/providers/${encodeURIComponent(providerId)}${force ? '?force=true' : ''}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { Accept: 'application/json', ...getAuthHeaders() },
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        requiresConfirmation?: boolean;
        dependentModules?: Array<{ moduleId: string; moduleName: string; role: string }>;
        error?: string;
      };
      if (res.status === 409 && data.requiresConfirmation) {
        setPendingDelete({
          id: providerId,
          name,
          dependentModules: data.dependentModules || [],
          error: data.error || `Provider "${name}" is used by active AI modules.`,
        });
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || `Failed to delete provider (HTTP ${res.status})`);
      }
      setPendingDelete(null);
      setNotice(`Removed provider "${name}" without affecting other providers.`);
      onPolicyUpdated?.();
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to delete provider');
    } finally {
      setBusyId(null);
    }
  };

  const handlePresetChange = (nextType: string) => {
    setFormType(nextType);
    const p = presets.find((x) => x.providerType === nextType);
    if (p) {
      setFormBaseUrl(p.defaultBaseUrl || '');
      if (!editingId) {
        setFormModel(p.placeholderModel || '');
        if (!formName.trim()) setFormName(`${p.label}`);
      }
    }
  };

  const openHotSwapFor = (provider?: ProviderSummary | null, focusModel = false) => {
    if (provider && provider.id !== 'builtin-gemini') {
      setEditingId(provider.id);
      setFormType(provider.providerType || 'openai');
      setFormName(provider.name || '');
      setFormModel(provider.modelId || '');
      setFormBaseUrl(provider.baseUrl || '');
      setFormApiKey('');
    } else {
      setEditingId(null);
      setFormType(provider?.providerType || 'gemini');
      setFormName(provider ? `${provider.name} (Replacement)` : '');
      setFormModel(provider?.modelId || 'gemini-4-hydrogen');
      setFormBaseUrl(provider?.baseUrl || 'https://generativelanguage.googleapis.com/v1beta');
      setFormApiKey('');
    }
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (focusModel) {
      setTimeout(() => modelInputRef.current?.focus(), 250);
    }
  };

  const handleSaveHotSwap = async (mode: 'primary' | 'fallback' | 'save') => {
    if (!formName.trim() || !formModel.trim()) {
      setErrMsg('Provider name and Model ID are required.');
      return;
    }
    if (!editingId && formType !== 'ollama' && !formApiKey.trim()) {
      setErrMsg('API key is required when adding a new provider.');
      return;
    }
    setSavingProvider(true);
    setErrMsg('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        '/api/admin/ai-monitor/providers/hot-swap',
        {
          method: 'POST',
          body: JSON.stringify({
            id: editingId || undefined,
            providerType: formType,
            name: formName.trim(),
            modelId: formModel.trim(),
            baseUrl: formBaseUrl.trim(),
            ...(formType !== 'ollama' ? { apiKey: formApiKey.trim() || undefined } : {}),
            activate: mode === 'primary',
            setAsFallback: mode === 'fallback',
          }),
        }
      );
      setNotice(res.message);
      setFormApiKey('');
      setEditingId(null);
      onPolicyUpdated?.();
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to save provider');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleErrorAction = async (entryId: string, action: 'resolve' | 'reopen') => {
    setBusyId(`${action}:${entryId}`);
    setErrMsg('');
    try {
      await apiFetch(`/api/admin/ai-monitor/errors/${encodeURIComponent(entryId)}/${action}`, {
        method: 'POST',
      });
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : `Failed to ${action} error`);
    } finally {
      setBusyId(null);
    }
  };

  const allProviders: ProviderSummary[] = [...(builtin ? [builtin] : []), ...customProviders];
  const activeProvider = allProviders.find((p) => p.id === activeProviderId) || builtin;
  const quietStatusBanner = quota?.isDailyQuotaExhausted
    ? 'Gemini quota reached. Waiting for provider recovery.'
    : quota?.isTemporarilyRateLimited
    ? 'Provider rate limit active. Waiting briefly before retry.'
    : null;

  return (
    <div className="space-y-4">
      {/* Header & Sub-View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0D0D0D] border border-[#302719] rounded-lg p-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-4 h-4 text-[#D4AF37]" />
          </div>
          <div>
            <h3 className="font-display text-base font-bold text-[#F5D76E]">
              AI ERROR MONITOR &amp; AUTO REPAIR
            </h3>
            <p className="text-xs text-[#A6A6A6]">
              Global error detection, Gemini root-cause diagnosis, safe verified self-healing with automatic rollback, trading safety shield, and non-destructive provider hot-swap.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewMode('AUTO_REPAIR')}
            className={`h-8 px-3 rounded border text-[11px] font-mono font-bold cursor-pointer ${
              viewMode === 'AUTO_REPAIR'
                ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                : 'border-[#302719] bg-[#141414] text-[#A6A6A6] hover:border-[#D4AF37]/60'
            }`}
          >
            Auto Repair Center
          </button>
          <button
            type="button"
            onClick={() => setViewMode('PROVIDERS')}
            className={`h-8 px-3 rounded border text-[11px] font-mono font-bold cursor-pointer ${
              viewMode === 'PROVIDERS'
                ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                : 'border-[#302719] bg-[#141414] text-[#A6A6A6] hover:border-[#D4AF37]/60'
            }`}
          >
            AI Providers &amp; Quota
          </button>
          <button
            type="button"
            onClick={() => setViewMode('OPENROUTER')}
            className={`h-8 px-3 rounded border text-[11px] font-mono font-bold cursor-pointer ${
              viewMode === 'OPENROUTER'
                ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                : 'border-[#302719] bg-[#141414] text-[#A6A6A6] hover:border-[#D4AF37]/60'
            }`}
          >
            OpenRouter
          </button>
          {viewMode === 'PROVIDERS' && (
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </div>

      {viewMode === 'AUTO_REPAIR' ? (
        <AdminAutoRepairCenter />
      ) : viewMode === 'OPENROUTER' ? (
        <AdminOpenRouterPanel onPolicyUpdated={onPolicyUpdated} />
      ) : (
        <div className="space-y-5">

      {notice && (
        <div className="p-2.5 rounded border border-[#00D68F]/50 bg-[#0B1C16] text-xs text-[#00D68F]">
          {notice}
        </div>
      )}
      {errMsg && (
        <div className="p-2.5 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-xs text-[#FF4D5A]">
          {errMsg}
        </div>
      )}

      {/* Quota Status & Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-mono text-xs">
              <Activity className="w-4 h-4 text-[#D4AF37]" />
              <span className="font-bold text-[#F5F5F5]">
                Active: {activeProvider?.name || 'Built-in Gemini'}
              </span>
              <span className="text-[#D4AF37]">{activeProvider?.modelId || '—'}</span>
            </div>
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${quotaBadgeCls(
                quota?.primaryQuotaState
              )}`}
            >
              {quota?.primaryQuotaState || 'AVAILABLE'}
            </span>
          </div>

          {quietStatusBanner && (
            <div className="rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-3 py-2 text-xs text-[#FBBF24] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-mono font-bold text-[11px]">
                  AI PROVIDER TEMPORARILY UNAVAILABLE
                </div>
                <div>{quietStatusBanner}</div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[10px] text-[#A6A6A6]">OPEN ERRORS</div>
              <div className="text-base font-bold text-[#FF4D5A]">{counts.open}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[10px] text-[#A6A6A6]">DAILY QUOTA</div>
              <div className="text-base font-bold text-[#FBBF24]">{counts.quotaExhausted}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[10px] text-[#A6A6A6]">RECOVERED</div>
              <div className="text-base font-bold text-[#00D68F]">{counts.recovered}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[10px] text-[#A6A6A6]">RESOLVED</div>
              <div className="text-base font-bold text-[#F5D76E]">{counts.resolved}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono text-[#A6A6A6]">
            <div>
              Last Successful Request:{' '}
              <span className="text-[#F5F5F5]">{fmtTime(quota?.lastSuccessAt)}</span>
            </div>
            <div>
              Last HTTP 429:{' '}
              <span className="text-[#FBBF24]">{fmtTime(quota?.last429At)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleTestProvider(activeProviderId)}
              disabled={busyId === `test:${activeProviderId}`}
              className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 text-[11px] font-mono font-bold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>
                {busyId === `test:${activeProviderId}` ? 'Testing...' : 'TEST CONNECTION'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleClearLocalPause(activeProviderId)}
              disabled={busyId === `reset:${activeProviderId}`}
              className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#F59E0B] text-[11px] font-mono text-[#FBBF24] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Clear Local Pause</span>
            </button>
            <span className="text-[10px] text-[#A6A6A6]">
              Local pause clear does NOT bypass provider-side quota limits.
            </span>
          </div>

          {testResult && (
            <div
              className={`rounded border p-2.5 text-xs font-mono ${
                testResult.ok
                  ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                  : 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                <span>{testResult.badge}</span>
                <span>
                  {testResult.httpStatus ? `HTTP ${testResult.httpStatus}` : ''}
                  {typeof testResult.latencyMs === 'number' ? ` · ${testResult.latencyMs}ms` : ''}
                </span>
              </div>
              {(testResult.errorMessage || testResult.responsePreview) && (
                <div className="text-[11px] mt-1 text-[#F5F5F5] break-words">
                  {testResult.errorMessage || testResult.responsePreview}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Controls Toggles */}
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="font-mono text-xs font-bold text-[#F5D76E]">RELIABILITY CONTROLS</div>

          <label className="flex items-start justify-between gap-3 cursor-pointer p-2 rounded border border-[#302719] bg-[#050505]">
            <div>
              <div className="text-xs font-semibold text-[#F5F5F5]">Automatic Fallback</div>
              <div className="text-[10px] text-[#A6A6A6]">
                Switch to verified secondary provider if primary is quota-exhausted.
              </div>
            </div>
            <input
              type="checkbox"
              checked={controls.autoFallbackEnabled}
              disabled={busyId === 'controls'}
              onChange={(e) => void handleToggleControl({ autoFallbackEnabled: e.target.checked })}
              className="mt-1 accent-[#D4AF37]"
            />
          </label>

          <label className="flex items-start justify-between gap-3 cursor-pointer p-2 rounded border border-[#302719] bg-[#050505]">
            <div>
              <div className="text-xs font-semibold text-[#F5F5F5]">
                Automatic Background Requests
              </div>
              <div className="text-[10px] text-[#A6A6A6]">
                Keep OFF on free-tier keys so Gemini is called only on explicit user action.
              </div>
            </div>
            <input
              type="checkbox"
              checked={controls.autoRequestsEnabled}
              disabled={busyId === 'controls'}
              onChange={(e) => void handleToggleControl({ autoRequestsEnabled: e.target.checked })}
              className="mt-1 accent-[#D4AF37]"
            />
          </label>

          <label className="flex items-start justify-between gap-3 cursor-pointer p-2 rounded border border-[#302719] bg-[#050505]">
            <div>
              <div className="text-xs font-semibold text-[#F5F5F5]">Local Ollama First (PC Mode)</div>
              <div className="text-[10px] text-[#A6A6A6]">
                Prefer local Windows Ollama before cloud APIs when online; auto-falls back if offline or missing model.
              </div>
            </div>
            <input
              type="checkbox"
              checked={providerPriority.localFirst}
              disabled={busyId === 'priority'}
              onChange={(e) => void handleUpdatePriority({ localFirst: e.target.checked })}
              className="mt-1 accent-[#D4AF37]"
            />
          </label>

          <div className="text-[10px] text-[#A6A6A6] font-mono pt-1">
            Cache Dedupe TTL: <span className="text-[#F5F5F5]">{controls.dedupeCacheTtlSec}s</span> ·
            Fallback:{' '}
            <span className="text-[#D4AF37]">
              {fallbackProviderId
                ? customProviders.find((c) => c.id === fallbackProviderId)?.name ||
                  fallbackProviderId
                : 'Auto Priority Chain'}
            </span>
          </div>
        </div>
      </div>

      {/* Hot-Swap Provider Form */}
      <div ref={formRef} className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#D4AF37]" />
            <h4 className="font-mono text-xs font-bold text-[#F5D76E]">
              {editingId ? 'EDIT PROVIDER CONFIG (HOT-SWAP)' : 'ADD / HOT-SWAP AI PROVIDER'}
            </h4>
          </div>
          {editingId && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setFormApiKey('');
              }}
              className="text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            >
              Cancel Edit
            </button>
          )}
        </div>
        <p className="text-[11px] text-[#A6A6A6]">
          Keys are stored strictly server-side and masked in all responses. Switching providers never deletes strategies, ICT/SMC rules, indicators, setups, calendar, sentiment, charts, or error logs.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Provider</label>
            <select
              value={formType}
              onChange={(e) => handlePresetChange(e.target.value)}
              className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]"
            >
              {(presets.length > 0
                ? presets
                : [
                    { providerType: 'gemini', label: 'Google Gemini' },
                    { providerType: 'openai', label: 'OpenAI' },
                    { providerType: 'anthropic', label: 'Anthropic Claude' },
                    { providerType: 'deepseek', label: 'DeepSeek' },
                    { providerType: 'groq', label: 'Groq' },
                    { providerType: 'openrouter', label: 'OpenRouter' },
                  ]
              ).map((p, idx) => (
                <option key={p.providerType || `${p.label}-${idx}`} value={p.providerType}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Display Name</label>
            <input
              type="text"
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="e.g. Gemini Paid Backup"
              className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Model ID</label>
            <input
              ref={modelInputRef}
              type="text"
              value={formModel}
              onChange={(e) => setFormModel(e.target.value)}
              placeholder="gemini-4-hydrogen"
              className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5] font-mono"
            />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Endpoint URL</label>
            <input
              type="text"
              value={formBaseUrl}
              onChange={(e) => setFormBaseUrl(e.target.value)}
              placeholder="https://..."
              className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5] font-mono"
            />
          </div>
          {formType !== 'ollama' && (
            <div>
              <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">
                API Key {editingId ? '(blank = keep)' : '*'}
              </label>
              <input
                type="password"
                value={formApiKey}
                onChange={(e) => setFormApiKey(e.target.value)}
                placeholder={editingId ? '••••••••' : 'Paste API key'}
                autoComplete="new-password"
                className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5] font-mono"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={savingProvider}
            onClick={() => void handleSaveHotSwap('primary')}
            className="h-8 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-mono text-[11px] font-bold cursor-pointer disabled:opacity-50"
          >
            {savingProvider ? 'Saving...' : 'Save & Activate Primary'}
          </button>
          <button
            type="button"
            disabled={savingProvider}
            onClick={() => void handleSaveHotSwap('fallback')}
            className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#141414] hover:bg-[#1E1A12] text-[#F5D76E] font-mono text-[11px] font-bold cursor-pointer disabled:opacity-50"
          >
            Save as Fallback
          </button>
          <button
            type="button"
            disabled={savingProvider}
            onClick={() => void handleSaveHotSwap('save')}
            className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5F5F5] font-mono text-[11px] cursor-pointer disabled:opacity-50"
          >
            Save Only
          </button>
        </div>

        {/* Configured Providers List */}
        <div className="space-y-1.5 pt-2 border-t border-[#302719]">
          <div className="text-[10px] font-mono text-[#A6A6A6]">
            CONFIGURED PROVIDERS ({allProviders.length} · Multiple can stay Enabled simultaneously)
          </div>
          {allProviders.map((p) => {
            const isEnabled = p.enabled !== false;
            const healthLabel = p.healthStatus || p.quotaHealth?.quotaState || 'UNVERIFIED';
            const delConfirm = pendingDelete?.id === p.id ? pendingDelete : null;
            return (
              <div key={p.id} className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#302719] bg-[#050505] px-3 py-2 text-xs font-mono">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <Server className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                    <span className="font-bold text-[#F5F5F5]">{p.name}</span>
                    <span className="text-[#D4AF37]">{p.modelId}</span>
                    <span className="text-[10px] text-[#A6A6A6]">
                      {p.providerType === 'ollama'
                        ? 'Keyless Local'
                        : p.maskedKey || (p.keyConfigured ? 'Configured' : 'No key')}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                        isEnabled ? 'bg-[#00D68F]/15 text-[#00D68F]' : 'bg-[#1F1B14] text-[#8E8E8E]'
                      }`}
                    >
                      {isEnabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                    {p.isActive && (
                      <span className="px-1.5 py-0.5 rounded bg-[#00D68F]/15 text-[#00D68F] text-[9px] font-bold">
                        PRIMARY
                      </span>
                    )}
                    {p.isFallback && (
                      <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[#F5D76E] text-[9px] font-bold">
                        FALLBACK
                      </span>
                    )}
                    <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${quotaBadgeCls(healthLabel)}`}>
                      {healthLabel}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleProviderEnabled(p.id, p.name, !isEnabled)}
                      disabled={busyId === `toggle:${p.id}`}
                      className={`h-6 px-2 rounded border text-[10px] inline-flex items-center gap-1 cursor-pointer ${
                        isEnabled
                          ? 'border-[#00D68F]/45 text-[#00D68F] bg-[#00D68F]/10'
                          : 'border-[#302719] text-[#A6A6A6] bg-[#141414]'
                      }`}
                    >
                      <Power className="w-2.5 h-2.5" />
                      <span>{isEnabled ? 'Disable' : 'Enable'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTestProvider(p.id)}
                      disabled={busyId === `test:${p.id}`}
                      className="h-6 px-2 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] text-[#F5D76E] cursor-pointer"
                    >
                      {busyId === `test:${p.id}` ? '...' : 'Test'}
                    </button>
                    {!p.isActive && (
                      <button
                        type="button"
                        onClick={() => void handleActivateProvider(p.id, 'primary')}
                        disabled={busyId === `primary:${p.id}`}
                        className="h-6 px-2 rounded border border-[#00D68F]/50 text-[10px] text-[#00D68F] hover:bg-[#00D68F]/10 cursor-pointer"
                      >
                        Set Primary
                      </button>
                    )}
                    {p.id !== 'builtin-gemini' && !p.isFallback && (
                      <button
                        type="button"
                        onClick={() => void handleActivateProvider(p.id, 'fallback')}
                        disabled={busyId === `fallback:${p.id}`}
                        className="h-6 px-2 rounded border border-[#D4AF37]/40 text-[10px] text-[#F5D76E] hover:bg-[#D4AF37]/10 cursor-pointer"
                      >
                        Set Fallback
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openHotSwapFor(p, false)}
                      className="h-6 px-2 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      {p.id === 'builtin-gemini' ? 'Replace' : 'Edit'}
                    </button>
                    {p.id !== 'builtin-gemini' && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteProvider(p.id, p.name, false)}
                        disabled={busyId === `del:${p.id}`}
                        title="Delete provider"
                        className="h-6 w-6 rounded border border-[#302719] hover:border-[#FF4D5A] text-[#A6A6A6] hover:text-[#FF4D5A] inline-flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                {delConfirm && (
                  <div className="p-2.5 rounded border border-[#F59E0B]/50 bg-[#F59E0B]/10 text-[11px] font-mono space-y-2">
                    <div className="text-[#FBBF24] font-bold">{delConfirm.error}</div>
                    {delConfirm.dependentModules.length > 0 && (
                      <div className="text-[10px] text-[#E5E5E5]">
                        Affected modules: {delConfirm.dependentModules.map((d) => `${d.moduleName} (${d.role})`).join(', ')}
                      </div>
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setPendingDelete(null)}
                        className="h-6 px-2.5 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProvider(p.id, p.name, true)}
                        className="h-6 px-2.5 rounded bg-[#FF4D5A] text-[#050505] font-bold cursor-pointer"
                      >
                        Confirm Delete Only This Provider
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* AI Error Monitor Table */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-xs font-bold text-[#F5D76E]">
            AI ERROR LOGS ({errors.length})
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3 h-3 text-[#A6A6A6] absolute left-2 top-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search error, model, ID..."
                className="h-7 pl-6 pr-2 rounded border border-[#302719] bg-[#050505] text-[11px] text-[#F5F5F5] w-44"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[11px] font-mono text-[#F5F5F5]"
            >
              <option value="ALL">All Status</option>
              <option value="OPEN">OPEN</option>
              <option value="RECOVERED">RECOVERED</option>
              <option value="RESOLVED">RESOLVED</option>
            </select>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[11px] font-mono text-[#F5F5F5]"
            >
              {ERROR_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[11px] font-mono">
            <thead>
              <tr className="border-b border-[#302719] text-[#A6A6A6] text-[10px]">
                <th className="py-2 pr-2">ID / Time</th>
                <th className="py-2 pr-2">Provider / Model</th>
                <th className="py-2 pr-2">Category / HTTP</th>
                <th className="py-2 pr-2">Exact Message</th>
                <th className="py-2 pr-2">Module / Freq</th>
                <th className="py-2 pr-2">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E1A12]">
              {errors.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-[#A6A6A6]">
                    No AI error records match this filter.
                  </td>
                </tr>
              ) : (
                errors.map((entry) => {
                  const matchedProv = allProviders.find((p) => p.id === entry.providerId) || null;
                  return (
                    <tr key={entry.id} className="align-top hover:bg-[#141414]/60">
                      <td className="py-2 pr-2 whitespace-nowrap">
                        <div className="text-[#F5F5F5] font-bold">{entry.id.slice(0, 12)}</div>
                        <div className="text-[10px] text-[#A6A6A6]">
                          {fmtTime(entry.lastOccurrenceAt)}
                        </div>
                      </td>
                      <td className="py-2 pr-2">
                        <div className="text-[#F5F5F5]">{entry.providerName}</div>
                        <div className="text-[10px] text-[#D4AF37]">{entry.modelName}</div>
                        <div className="text-[9px] text-[#A6A6A6] truncate max-w-[160px]">
                          {entry.endpointMasked}
                        </div>
                      </td>
                      <td className="py-2 pr-2 whitespace-nowrap">
                        <div className="text-[#FBBF24] font-bold text-[10px]">
                          {entry.errorCategory}
                        </div>
                        <div className="text-[10px] text-[#A6A6A6]">
                          HTTP {entry.httpStatus ?? '—'} · Req{' '}
                          {entry.requestId ? entry.requestId.slice(0, 10) : '—'}
                        </div>
                      </td>
                      <td className="py-2 pr-2 max-w-[260px]">
                        <div className="text-[#F5F5F5] line-clamp-2 break-words">
                          {entry.exactProviderMessage}
                        </div>
                      </td>
                      <td className="py-2 pr-2 whitespace-nowrap">
                        <div className="text-[#F5F5F5]">{entry.affectedModule}</div>
                        <div className="text-[10px] text-[#D4AF37]">x{entry.frequency}</div>
                      </td>
                      <td className="py-2 pr-2 whitespace-nowrap">
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${statusPillCls(
                            entry.status
                          )}`}
                        >
                          {entry.status}
                        </span>
                      </td>
                      <td className="py-2 whitespace-nowrap">
                        <div className="flex flex-wrap gap-1 max-w-[220px]">
                          <button
                            type="button"
                            onClick={() => setDetailEntry(entry)}
                            className="h-6 px-1.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3 h-3" /> Details
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTestProvider(entry.providerId)}
                            className="h-6 px-1.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] text-[#F5D76E] cursor-pointer"
                          >
                            Test API
                          </button>
                          <button
                            type="button"
                            onClick={() => openHotSwapFor(matchedProv, false)}
                            className="h-6 px-1.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] text-[#F5D76E] cursor-pointer"
                          >
                            Change API
                          </button>
                          <button
                            type="button"
                            onClick={() => openHotSwapFor(matchedProv, true)}
                            className="h-6 px-1.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[10px] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                          >
                            Model
                          </button>
                          {entry.status === 'OPEN' ? (
                            <button
                              type="button"
                              onClick={() => void handleErrorAction(entry.id, 'resolve')}
                              disabled={busyId === `resolve:${entry.id}`}
                              className="h-6 px-1.5 rounded border border-[#00D68F]/50 text-[10px] text-[#00D68F] cursor-pointer inline-flex items-center gap-0.5"
                            >
                              <CheckCircle2 className="w-3 h-3" /> Resolve
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleErrorAction(entry.id, 'reopen')}
                              disabled={busyId === `reopen:${entry.id}`}
                              className="h-6 px-1.5 rounded border border-[#302719] text-[10px] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                            >
                              Reopen
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Details & Error History Modal */}
      {detailEntry && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto bg-[#0D0D0D] border border-[#D4AF37]/60 rounded-lg p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-mono text-xs text-[#D4AF37]">
                  {detailEntry.id} · {detailEntry.errorCategory}
                </div>
                <h4 className="font-display text-base font-bold text-[#F5F5F5] mt-0.5">
                  {detailEntry.providerName} — {detailEntry.modelName}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setDetailEntry(null)}
                className="p-1 rounded hover:bg-[#1E1A12] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-[11px] font-mono bg-[#050505] border border-[#302719] rounded p-3">
              <div>
                Status: <span className="text-[#F5F5F5]">{detailEntry.status}</span>
              </div>
              <div>
                HTTP Status: <span className="text-[#F5F5F5]">{detailEntry.httpStatus ?? '—'}</span>
              </div>
              <div>
                Request ID: <span className="text-[#F5F5F5]">{detailEntry.requestId || '—'}</span>
              </div>
              <div>
                Frequency: <span className="text-[#D4AF37]">x{detailEntry.frequency}</span>
              </div>
              <div>
                First Seen:{' '}
                <span className="text-[#F5F5F5]">{fmtTime(detailEntry.firstOccurrenceAt)}</span>
              </div>
              <div>
                Last Seen:{' '}
                <span className="text-[#F5F5F5]">{fmtTime(detailEntry.lastOccurrenceAt)}</span>
              </div>
              <div className="col-span-2">
                Endpoint: <span className="text-[#A6A6A6]">{detailEntry.endpointMasked}</span>
              </div>
              <div className="col-span-2">
                Affected Module:{' '}
                <span className="text-[#F5F5F5]">{detailEntry.affectedModule}</span>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[10px] font-mono text-[#A6A6A6]">
                EXACT PROVIDER MESSAGE (SANITIZED)
              </div>
              <div className="rounded border border-[#302719] bg-[#050505] p-3 text-xs font-mono text-[#F5F5F5] whitespace-pre-wrap break-words">
                {detailEntry.exactProviderMessage}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[10px] font-mono text-[#A6A6A6]">
                OCCURRENCE HISTORY ({detailEntry.history?.length || 0})
              </div>
              <div className="space-y-1.5 max-h-52 overflow-y-auto">
                {(detailEntry.history || []).map((h, i) => (
                  <div
                    key={`${h.at}-${i}`}
                    className="rounded border border-[#1E1A12] bg-[#050505] p-2 text-[11px] font-mono"
                  >
                    <div className="flex justify-between text-[10px] text-[#A6A6A6]">
                      <span>
                        {fmtTime(h.at)} · {h.module}
                      </span>
                      <span>
                        HTTP {h.httpStatus ?? '—'}
                        {h.requestId ? ` · ${h.requestId.slice(0, 12)}` : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[#302719]">
              <button
                type="button"
                onClick={() => {
                  const id = detailEntry.providerId;
                  setDetailEntry(null);
                  void handleTestProvider(id);
                }}
                className="h-8 px-3 rounded border border-[#D4AF37]/60 text-[11px] font-mono font-bold text-[#F5D76E] cursor-pointer"
              >
                Retry After Recovery (Test)
              </button>
              <button
                type="button"
                onClick={() => setDetailEntry(null)}
                className="h-8 px-3 rounded border border-[#302719] text-[11px] font-mono text-[#A6A6A6] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
        </div>
      )}
    </div>
  );
}
