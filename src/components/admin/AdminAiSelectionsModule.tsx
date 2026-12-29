import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  ShieldCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  AiModelAvailabilityStatus,
  AiModuleId,
  AiSelectionsOverviewResponse,
  AiSelectionStatus,
  FallbackModelTarget,
  ModelHealthState,
  ModuleAiAssignment,
  RegistryModelEntry,
} from '../../types/aiSelections';

interface ModuleFeedback {
  ok: boolean;
  text: string;
}

const STATUS_STYLES: Record<AiSelectionStatus, { cls: string; label: string }> = {
  CONNECTED: {
    cls: 'border-[#00D68F]/45 bg-[#00D68F]/10 text-[#00D68F]',
    label: 'CONNECTED',
  },
  ACTIVE: {
    cls: 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F5D76E]',
    label: 'ACTIVE',
  },
  INACTIVE: {
    cls: 'border-[#302719] bg-[#141414] text-[#A6A6A6]',
    label: 'INACTIVE',
  },
  ERROR: {
    cls: 'border-[#FF4D5A]/45 bg-[#FF4D5A]/10 text-[#FF4D5A]',
    label: 'ERROR',
  },
  NOT_CONFIGURED: {
    cls: 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FBBF24]',
    label: 'NOT CONFIGURED',
  },
};

const MODEL_AVAIL_STYLES: Record<AiModelAvailabilityStatus, string> = {
  ACTIVE: 'text-[#00D68F]',
  INACTIVE: 'text-[#A6A6A6]',
  ERROR: 'text-[#FF4D5A]',
  UNAVAILABLE: 'text-[#FBBF24]',
};

const HEALTH_STATE_STYLES: Record<ModelHealthState, { cls: string; label: string }> = {
  AVAILABLE: { cls: 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]', label: 'AVAILABLE' },
  CONNECTED: { cls: 'border-[#00D68F]/55 bg-[#00D68F]/15 text-[#00D68F]', label: 'CONNECTED' },
  RATE_LIMITED: { cls: 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#FBBF24]', label: 'RATE LIMITED' },
  QUOTA_EXHAUSTED: { cls: 'border-[#F59E0B]/60 bg-[#F59E0B]/20 text-[#FBBF24]', label: 'QUOTA EXHAUSTED' },
  TIMEOUT: { cls: 'border-[#FF4D5A]/45 bg-[#FF4D5A]/10 text-[#FF4D5A]', label: 'TIMEOUT' },
  AUTH_FAILED: { cls: 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF4D5A]', label: 'AUTH FAILED' },
  EMPTY_RESPONSE: { cls: 'border-[#F59E0B]/50 bg-[#F59E0B]/10 text-[#FBBF24]', label: 'EMPTY RESPONSE' },
  UPSTREAM_UNAVAILABLE: { cls: 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF8A92]', label: 'UPSTREAM UNAVAIL' },
};

function fmtCooldown(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return '';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

const CATEGORY_LABELS: Record<'ALL' | 'TRADING' | 'CHAT' | 'SUPPORT' | 'SYSTEM', string> = {
  ALL: 'All Modules',
  TRADING: 'Trading Engines',
  CHAT: 'Chat & Assistant',
  SUPPORT: 'Customer Support',
  SYSTEM: 'Error Monitor & Diagnostics',
};

function fmtTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function AdminAiSelectionsModule() {
  const [overview, setOverview] = useState<AiSelectionsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'TRADING' | 'CHAT' | 'SUPPORT' | 'SYSTEM'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [testBeforeSave, setTestBeforeSave] = useState(true);

  // Per-module draft dropdown value: `${providerId}::${modelId}`
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // Per-module authorized fallback drafts
  const [fallbackDrafts, setFallbackDrafts] = useState<
    Record<string, { enabled: boolean; models: FallbackModelTarget[]; picker: string }>
  >({});
  const [busyModule, setBusyModule] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<Record<string, ModuleFeedback>>({});

  const applyOverview = useCallback((data: AiSelectionsOverviewResponse) => {
    setOverview(data);
    setDrafts((prev) => {
      const next: Record<string, string> = { ...prev };
      for (const m of data.modules) {
        if (next[m.moduleId] === undefined) {
          next[m.moduleId] = m.providerId && m.modelId ? `${m.providerId}::${m.modelId}` : '';
        }
      }
      return next;
    });
    setFallbackDrafts((prev) => {
      const next = { ...prev };
      for (const m of data.modules) {
        if (next[m.moduleId] === undefined) {
          next[m.moduleId] = {
            enabled: Boolean(m.fallbackEnabled),
            models: Array.isArray(m.fallbackModels) ? m.fallbackModels : [],
            picker: '',
          };
        }
      }
      return next;
    });
  }, []);

  const loadOverview = useCallback(async (syncDrafts = false) => {
    try {
      setLoading(true);
      setError(null);
      const data = await apiFetch<AiSelectionsOverviewResponse>('/api/admin/ai-selections/overview');
      setOverview(data);
      if (syncDrafts) {
        const synced: Record<string, string> = {};
        const syncedFb: Record<string, { enabled: boolean; models: FallbackModelTarget[]; picker: string }> = {};
        for (const m of data.modules) {
          synced[m.moduleId] = m.providerId && m.modelId ? `${m.providerId}::${m.modelId}` : '';
          syncedFb[m.moduleId] = {
            enabled: Boolean(m.fallbackEnabled),
            models: Array.isArray(m.fallbackModels) ? m.fallbackModels : [],
            picker: '',
          };
        }
        setDrafts(synced);
        setFallbackDrafts(syncedFb);
      } else {
        setDrafts((prev) => {
          const next = { ...prev };
          for (const m of data.modules) {
            if (next[m.moduleId] === undefined) {
              next[m.moduleId] = m.providerId && m.modelId ? `${m.providerId}::${m.modelId}` : '';
            }
          }
          return next;
        });
        setFallbackDrafts((prev) => {
          const next = { ...prev };
          for (const m of data.modules) {
            if (next[m.moduleId] === undefined) {
              next[m.moduleId] = {
                enabled: Boolean(m.fallbackEnabled),
                models: Array.isArray(m.fallbackModels) ? m.fallbackModels : [],
                picker: '',
              };
            }
          }
          return next;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load AI Selections registry.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview(true);
    const onWs = (ev: Event) => {
      const custom = ev as CustomEvent<AiSelectionsOverviewResponse>;
      if (custom.detail?.ok && Array.isArray(custom.detail.modules)) {
        applyOverview(custom.detail);
      }
    };
    window.addEventListener('ah:ai-selections-updated', onWs);
    return () => window.removeEventListener('ah:ai-selections-updated', onWs);
  }, [loadOverview, applyOverview]);

  // Strictly selectable providers: MUST be saved, configured, and enabled (no unsaved/disabled/duplicate records)
  const selectableProviders = useMemo(() => {
    if (!overview) return [] as Array<{ providerId: string; providerName: string; tag: string; savedCount: number }>;
    const seen = new Set<string>();
    const list: Array<{ providerId: string; providerName: string; tag: string; savedCount: number }> = [];
    for (const p of overview.providers) {
      if (!p.id || seen.has(p.id)) continue;
      if (!p.keyConfigured || p.enabled === false) continue;
      const savedCount = overview.models.filter((m) => m.providerId === p.id).length;
      if (savedCount === 0) continue;
      seen.add(p.id);
      const tag =
        p.providerType === 'ollama'
          ? 'Local Keyless'
          : p.healthStatus === 'QUOTA_EXCEEDED'
          ? 'Quota Exceeded'
          : p.connectionStatus === 'ERROR'
          ? 'Connection Failed'
          : p.isActiveGlobal
          ? 'Global Primary'
          : p.isFallbackGlobal
          ? 'Global Fallback'
          : 'Saved & Enabled';
      list.push({ providerId: p.id, providerName: p.name, tag, savedCount });
    }
    return list;
  }, [overview]);

  // Keep groupedModels derived strictly from selectableProviders for fallback picker compatibility
  const groupedModels = useMemo(() => {
    if (!overview) return [] as Array<{ providerId: string; providerName: string; tag: string; models: RegistryModelEntry[] }>;
    return selectableProviders
      .map((p) => ({
        providerId: p.providerId,
        providerName: p.providerName,
        tag: p.tag,
        models: overview.models.filter((m) => m.providerId === p.providerId),
      }))
      .filter((g) => g.models.length > 0);
  }, [overview, selectableProviders]);

  const filteredModules = useMemo(() => {
    if (!overview) return [] as ModuleAiAssignment[];
    const q = searchQuery.trim().toLowerCase();
    return overview.modules.filter((m) => {
      if (categoryFilter !== 'ALL' && m.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        m.moduleName.toLowerCase().includes(q) ||
        m.moduleId.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        (m.providerName || '').toLowerCase().includes(q) ||
        (m.modelId || '').toLowerCase().includes(q)
      );
    });
  }, [overview, categoryFilter, searchQuery]);

  const parseDraft = (uid: string): { providerId: string; modelId: string } | null => {
    const idx = uid.indexOf('::');
    if (idx <= 0) return null;
    const providerId = uid.slice(0, idx);
    const modelId = uid.slice(idx + 2);
    if (!providerId || !modelId) return null;
    return { providerId, modelId };
  };

  const setModuleBusy = (moduleId: AiModuleId, action: string | null) => {
    setBusyModule((prev) => {
      const next = { ...prev };
      if (action) next[moduleId] = action;
      else delete next[moduleId];
      return next;
    });
  };

  const handleSave = async (mod: ModuleAiAssignment) => {
    const parsed = parseDraft(drafts[mod.moduleId] || '');
    if (!parsed) {
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: { ok: false, text: 'Please select an existing saved provider & model first.' },
      }));
      return;
    }
    setModuleBusy(mod.moduleId, 'SAVE');
    setFeedback((prev) => {
      const next = { ...prev };
      delete next[mod.moduleId];
      return next;
    });
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        error?: string;
        overview?: AiSelectionsOverviewResponse;
      }>(`/api/admin/ai-selections/modules/${encodeURIComponent(mod.moduleId)}/save`, {
        method: 'POST',
        body: JSON.stringify({
          providerId: parsed.providerId,
          modelId: parsed.modelId,
          activate: true,
          testFirst: testBeforeSave,
        }),
      });
      if (res.overview) applyOverview(res.overview);
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: {
          ok: true,
          text: res.message || `Saved & activated ${parsed.modelId}.`,
        },
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Save failed — previous assignment preserved.';
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: { ok: false, text: msg },
      }));
      void loadOverview(false);
    } finally {
      setModuleBusy(mod.moduleId, null);
    }
  };

  const handleToggleActive = async (mod: ModuleAiAssignment, nextActive: boolean) => {
    setModuleBusy(mod.moduleId, 'ACTIVATE');
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        overview?: AiSelectionsOverviewResponse;
      }>(`/api/admin/ai-selections/modules/${encodeURIComponent(mod.moduleId)}/activate`, {
        method: 'POST',
        body: JSON.stringify({ active: nextActive }),
      });
      if (res.overview) applyOverview(res.overview);
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: {
          ok: true,
          text: res.message || (nextActive ? 'Module activated.' : 'Module deactivated.'),
        },
      }));
    } catch (err) {
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Failed to change activation state.',
        },
      }));
    } finally {
      setModuleBusy(mod.moduleId, null);
    }
  };

  const handleTest = async (mod: ModuleAiAssignment) => {
    const parsed = parseDraft(drafts[mod.moduleId] || '');
    const targetProvider = parsed?.providerId || mod.providerId;
    const targetModel = parsed?.modelId || mod.modelId;
    if (!targetProvider || !targetModel) {
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: { ok: false, text: 'Select a saved AI model before running a connection test.' },
      }));
      return;
    }
    setModuleBusy(mod.moduleId, 'TEST');
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        errorMessage?: string;
        latencyMs?: number;
        httpStatus?: number;
        overview?: AiSelectionsOverviewResponse;
      }>(`/api/admin/ai-selections/modules/${encodeURIComponent(mod.moduleId)}/test`, {
        method: 'POST',
        body: JSON.stringify({
          providerId: targetProvider,
          modelId: targetModel,
        }),
      });
      if (res.overview) applyOverview(res.overview);
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: {
          ok: Boolean(res.ok),
          text: res.message || res.errorMessage || 'Test completed.',
        },
      }));
    } catch (err) {
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Connection test failed.',
        },
      }));
      void loadOverview(false);
    } finally {
      setModuleBusy(mod.moduleId, null);
    }
  };

  const handleReset = async (mod: ModuleAiAssignment) => {
    setModuleBusy(mod.moduleId, 'RESET');
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        assignment?: ModuleAiAssignment;
        overview?: AiSelectionsOverviewResponse;
      }>(`/api/admin/ai-selections/modules/${encodeURIComponent(mod.moduleId)}/reset`, {
        method: 'POST',
      });
      if (res.overview) applyOverview(res.overview);
      const nextUid =
        res.assignment?.providerId && res.assignment?.modelId
          ? `${res.assignment.providerId}::${res.assignment.modelId}`
          : '';
      setDrafts((prev) => ({ ...prev, [mod.moduleId]: nextUid }));
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: { ok: true, text: res.message || 'Reset to previous selection.' },
      }));
    } catch (err) {
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Failed to reset module selection.',
        },
      }));
    } finally {
      setModuleBusy(mod.moduleId, null);
    }
  };

  const handleSaveFallback = async (mod: ModuleAiAssignment) => {
    const fbDraft = fallbackDrafts[mod.moduleId] || {
      enabled: Boolean(mod.fallbackEnabled),
      models: mod.fallbackModels || [],
      picker: '',
    };
    setModuleBusy(mod.moduleId, 'FALLBACK');
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        assignment?: ModuleAiAssignment;
        overview?: AiSelectionsOverviewResponse;
      }>(`/api/admin/ai-selections/modules/${encodeURIComponent(mod.moduleId)}/fallback`, {
        method: 'POST',
        body: JSON.stringify({
          fallbackEnabled: fbDraft.enabled,
          fallbackModels: fbDraft.models,
        }),
      });
      if (res.overview) applyOverview(res.overview);
      if (res.assignment) {
        setFallbackDrafts((prev) => ({
          ...prev,
          [mod.moduleId]: {
            enabled: Boolean(res.assignment!.fallbackEnabled),
            models: res.assignment!.fallbackModels || [],
            picker: '',
          },
        }));
      }
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: { ok: true, text: res.message || 'Authorized fallback policy saved.' },
      }));
    } catch (err) {
      setFeedback((prev) => ({
        ...prev,
        [mod.moduleId]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Failed to save fallback policy.',
        },
      }));
    } finally {
      setModuleBusy(mod.moduleId, null);
    }
  };

  const summary = overview?.summary;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Cpu className="w-5 h-5 text-[#D4AF37]" />
            <h2 className="text-base font-semibold tracking-wide text-[#F5D76E]">
              AI SELECTIONS — Centralized Module Routing
            </h2>
          </div>
          <p className="text-xs text-[#A6A6A6] max-w-3xl">
            Assign any existing saved AI provider and model (active or inactive) independently to each AH TRADING module.
            All credentials are reused strictly server-side from your saved ICT AI, OpenRouter, Gemini, and Error Monitor configurations.
            Selecting a model here never modifies its original provider status and never silently falls back to Gemini.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-[#302719] bg-[#141414] text-[11px] font-mono text-[#E5E5E5] cursor-pointer">
            <input
              type="checkbox"
              checked={testBeforeSave}
              onChange={(e) => setTestBeforeSave(e.target.checked)}
              className="accent-[#D4AF37]"
            />
            Test before saving
          </label>
          <button
            type="button"
            onClick={() => void loadOverview(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#D4AF37]/45 bg-[#14120D] text-[11px] font-mono text-[#F5D76E] hover:bg-[#1E1A11] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Registry
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#FF4D5A]/45 bg-[#FF4D5A]/10 px-4 py-3 text-xs text-[#FF4D5A] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Summary Strip */}
      {summary && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-2.5">
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Saved Providers</div>
              <div className="text-lg font-semibold text-[#F5D76E] mt-0.5">{summary.totalProviders}</div>
              <div className="text-[10px] text-[#00D68F]">
                {summary.configuredProviders} configured · {summary.enabledProviders ?? summary.totalProviders} enabled
              </div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Saved Models</div>
              <div className="text-lg font-semibold text-[#E5E5E5] mt-0.5">{summary.totalModels}</div>
              <div className="text-[10px] text-[#A6A6A6]">Verified single source of truth</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Active / Inactive</div>
              <div className="text-lg font-semibold text-[#00D68F] mt-0.5">
                {summary.activeModels} <span className="text-[#A6A6A6] font-normal">/ {summary.inactiveModels}</span>
              </div>
              <div className="text-[10px] text-[#FF4D5A]">{summary.errorModels} error/unavailable</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">AI Modules</div>
              <div className="text-lg font-semibold text-[#F5D76E] mt-0.5">{summary.totalModules}</div>
              <div className="text-[10px] text-[#A6A6A6]">Independent routing</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Pinned Active</div>
              <div className="text-lg font-semibold text-[#00D68F] mt-0.5">{summary.assignedActiveModules}</div>
              <div className="text-[10px] text-[#A6A6A6]">{summary.usingGlobalDefaultModules} using default</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Module Errors</div>
              <div className={`text-lg font-semibold mt-0.5 ${summary.errorModules > 0 ? 'text-[#FF4D5A]' : 'text-[#00D68F]'}`}>
                {summary.errorModules}
              </div>
              <div className="text-[10px] text-[#A6A6A6]">Failover-aware telemetry</div>
            </div>
          </div>

          {overview?.providerPriority && (
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[#F5D76E] font-bold">FAILOVER ROUTING:</span>
                <span className={overview.providerPriority.autoFallbackOnQuota ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                  Auto-Fallback {overview.providerPriority.autoFallbackOnQuota ? 'ON' : 'OFF'}
                </span>
                <span>·</span>
                <span className={overview.providerPriority.localFirst ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                  Local Ollama First {overview.providerPriority.localFirst ? 'ON' : 'OFF'}
                </span>
                <span>·</span>
                <span className="text-[#A6A6A6]">
                  Env Mode: <span className="text-[#F5F5F5]">{(overview.providerPriority.ollamaExecutionMode || 'auto').toUpperCase()}</span>
                </span>
              </div>
              <div className="text-[10px] text-[#A6A6A6] truncate max-w-md">
                Order: {overview.providerPriority.orderedProviderIds.map((pid) => overview.providers.find((p) => p.id === pid)?.name || pid).join(' -> ') || 'Default'}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Provider & Model Health Monitor */}
      {overview && Array.isArray(overview.modelHealth) && overview.modelHealth.length > 0 && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="text-xs font-mono uppercase tracking-wider text-[#F5D76E]">
                Provider &amp; Model Health Monitor (Independent Per-Model State)
              </h3>
            </div>
            <span className="text-[10px] font-mono text-[#8E8E8E]">
              {overview.modelHealth.length} tracked model{overview.modelHealth.length === 1 ? '' : 's'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {overview.modelHealth.map((h) => {
              const hs = HEALTH_STATE_STYLES[h.healthState] || HEALTH_STATE_STYLES.AVAILABLE;
              const cooldown = fmtCooldown(h.retryAfterSec);
              return (
                <div
                  key={h.key}
                  className="rounded-lg border border-[#241E14] bg-[#111111] px-3 py-2 flex flex-col gap-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-[#E5E5E5] truncate">
                        {h.providerName}
                      </div>
                      <div className="text-[10px] font-mono text-[#F5D76E] truncate">{h.modelId}</div>
                    </div>
                    <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase shrink-0 ${hs.cls}`}>
                      {hs.label}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] font-mono text-[#8E8E8E]">
                    {h.lastHttpStatus ? <span>HTTP {h.lastHttpStatus}</span> : null}
                    {cooldown ? <span className="text-[#FBBF24]">Retry in {cooldown}</span> : null}
                    {h.rateLimitCount > 0 ? <span>429s: {h.rateLimitCount}</span> : null}
                    {h.emptyResponseCount > 0 ? <span>Empty: {h.emptyResponseCount}</span> : null}
                  </div>
                  {h.lastErrorMessage && (
                    <div
                      className="text-[10px] text-[#FF8A92] truncate"
                      title={h.lastErrorMessage}
                    >
                      {h.lastErrorMessage}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {(['ALL', 'TRADING', 'CHAT', 'SUPPORT', 'SYSTEM'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`px-2.5 py-1 rounded-md border text-[11px] font-mono cursor-pointer transition-colors ${
                categoryFilter === cat
                  ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E]'
                  : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6] hover:text-[#E5E5E5]'
              }`}
            >
              {CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-3.5 h-3.5 text-[#A6A6A6] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter modules, providers, models..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-[#302719] bg-[#0D0D0D] text-xs text-[#E5E5E5] placeholder:text-[#6B6B6B] focus:outline-none focus:border-[#D4AF37]"
          />
        </div>
      </div>

      {/* Loading State */}
      {loading && !overview && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-10 text-center text-xs font-mono text-[#A6A6A6]">
          Loading shared AI provider & model registry...
        </div>
      )}

      {/* Module Assignment Cards */}
      {overview && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {filteredModules.map((mod) => {
            const st = STATUS_STYLES[mod.status] || STATUS_STYLES.INACTIVE;
            const currentUid = mod.providerId && mod.modelId ? `${mod.providerId}::${mod.modelId}` : '';
            const selectedUid = drafts[mod.moduleId] ?? currentUid;
            const isDirty = selectedUid !== currentUid;
            const busy = busyModule[mod.moduleId];
            const fb = feedback[mod.moduleId];

            return (
              <div
                key={mod.moduleId}
                className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-4 flex flex-col gap-3 hover:border-[#D4AF37]/40 transition-colors"
              >
                {/* Card Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-[#F5F5F5]">{mod.moduleName}</h3>
                      <span className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#141414] text-[9px] font-mono uppercase text-[#A6A6A6]">
                        {mod.category}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8E8E8E] mt-0.5">{mod.description}</p>
                  </div>
                  <span className={`px-2 py-0.5 rounded border text-[10px] font-mono uppercase shrink-0 ${st.cls}`}>
                    {st.label}
                  </span>
                </div>

                {/* Live Assignment Telemetry */}
                <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#241E14] bg-[#111111] p-2.5 text-[11px]">
                  <div className="min-w-0">
                    <div className="text-[9px] font-mono uppercase text-[#7A7A7A]">Selected Provider</div>
                    <div className="text-[#E5E5E5] font-medium truncate">
                      {mod.providerName || 'Global Default'}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[9px] font-mono uppercase text-[#7A7A7A]">Selected Model</div>
                    <div className="text-[#F5D76E] font-mono truncate">
                      {mod.modelId || 'Follows Global Active AI'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] font-mono uppercase text-[#7A7A7A]">Activation Status</div>
                    <div className={`font-mono text-[10px] ${mod.active ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}`}>
                      {mod.active ? 'PINNED ACTIVE (NO GEMINI FALLBACK)' : 'INACTIVE (GLOBAL DEFAULT)'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] font-mono uppercase text-[#7A7A7A]">Last Success</div>
                    <div className="font-mono text-[10px] text-[#E5E5E5]">
                      {fmtTime(mod.lastSuccessAt)}
                      {typeof mod.lastLatencyMs === 'number' && mod.lastLatencyMs > 0 ? (
                        <span className="text-[#00D68F] ml-1">({mod.lastLatencyMs}ms)</span>
                      ) : null}
                    </div>
                  </div>
                  {(mod.lastActualProviderName || mod.lastActualModelId || mod.lastUsedFallback) && (
                    <div className="col-span-2 pt-1.5 border-t border-[#241E14] flex flex-wrap items-center justify-between gap-1.5">
                      <div className="min-w-0 text-[10px] font-mono text-[#A6A6A6] truncate">
                        <span className="text-[#7A7A7A] uppercase mr-1">Last Actual:</span>
                        <span className="text-[#E5E5E5]">{mod.lastActualProviderName || mod.providerName || '—'}</span>
                        {' · '}
                        <span className="text-[#F5D76E]">{mod.lastActualModelId || mod.modelId || '—'}</span>
                      </div>
                      {mod.lastUsedFallback && (
                        <span
                          className="px-1.5 py-0.5 rounded border border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[9px] font-mono uppercase text-[#FBBF24] shrink-0"
                          title={mod.lastFallbackReason || 'Authorized backup model handled the last request.'}
                        >
                          BACKUP USED
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Last Error */}
                {mod.lastErrorMessage && (
                  <div className="rounded-lg border border-[#FF4D5A]/35 bg-[#FF4D5A]/10 px-2.5 py-2 text-[11px] text-[#FF8A92] flex items-start gap-2">
                    <XCircle className="w-3.5 h-3.5 text-[#FF4D5A] shrink-0 mt-0.5" />
                    <div className="min-w-0 break-words">
                      <span className="font-mono text-[10px] uppercase mr-1 text-[#FF4D5A]">
                        {mod.lastHttpStatus ? `HTTP ${mod.lastHttpStatus}:` : 'Last Error:'}
                      </span>
                      {mod.lastErrorMessage}
                    </div>
                  </div>
                )}

                {/* Strict Saved Provider & Saved Model Selectors */}
                {(() => {
                  const sepIdx = selectedUid.indexOf('::');
                  const draftProviderId = sepIdx > 0 ? selectedUid.slice(0, sepIdx) : '';
                  const draftModelId = sepIdx > 0 ? selectedUid.slice(sepIdx + 2) : '';
                  const providerModels = draftProviderId
                    ? overview.models.filter((m) => m.providerId === draftProviderId)
                    : [];
                  const isAssignedProviderValid =
                    !mod.providerId || selectableProviders.some((p) => p.providerId === mod.providerId);
                  const isAssignedModelValid =
                    !mod.providerId ||
                    !mod.modelId ||
                    overview.models.some((m) => m.providerId === mod.providerId && m.modelId === mod.modelId);
                  const hasStaleAssignment = Boolean(mod.providerId && mod.modelId && (!isAssignedProviderValid || !isAssignedModelValid));

                  return (
                    <div className="space-y-2">
                      {hasStaleAssignment && (
                        <div className="rounded-lg border border-[#F59E0B]/45 bg-[#F59E0B]/10 px-2.5 py-1.5 text-[10px] font-mono text-[#FBBF24]">
                          Warning: Assigned &quot;{mod.providerName || mod.providerId} · {mod.modelId}&quot; is not currently in saved &amp; enabled models. No silent fallback applied — select another saved model.
                        </div>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label
                            htmlFor={`ai-prov-${mod.moduleId}`}
                            className="block text-[10px] font-mono uppercase tracking-wider text-[#A6A6A6]"
                          >
                            1 · Saved Provider
                          </label>
                          <select
                            id={`ai-prov-${mod.moduleId}`}
                            value={selectableProviders.some((p) => p.providerId === draftProviderId) ? draftProviderId : ''}
                            onChange={(e) => {
                              const nextProv = e.target.value;
                              if (!nextProv) {
                                setDrafts((prev) => ({ ...prev, [mod.moduleId]: '' }));
                                return;
                              }
                              const firstSaved = overview.models.find((m) => m.providerId === nextProv);
                              setDrafts((prev) => ({
                                ...prev,
                                [mod.moduleId]: firstSaved ? firstSaved.uid : '',
                              }));
                            }}
                            className="w-full rounded-lg border border-[#302719] bg-[#141414] px-2.5 py-2 text-xs font-mono text-[#E5E5E5] focus:outline-none focus:border-[#D4AF37]"
                          >
                            <option value="">— Global Default —</option>
                            {selectableProviders.map((prov) => (
                              <option key={prov.providerId} value={prov.providerId}>
                                {prov.providerName} ({prov.savedCount} saved)
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor={`ai-sel-${mod.moduleId}`}
                            className="block text-[10px] font-mono uppercase tracking-wider text-[#A6A6A6]"
                          >
                            2 · Saved Model Only
                          </label>
                          <select
                            id={`ai-sel-${mod.moduleId}`}
                            value={providerModels.some((m) => m.uid === selectedUid) ? selectedUid : ''}
                            disabled={!draftProviderId || providerModels.length === 0}
                            onChange={(e) => setDrafts((prev) => ({ ...prev, [mod.moduleId]: e.target.value }))}
                            className="w-full rounded-lg border border-[#302719] bg-[#141414] px-2.5 py-2 text-xs font-mono text-[#F5D76E] focus:outline-none focus:border-[#D4AF37] disabled:opacity-45"
                          >
                            <option value="">
                              {!draftProviderId
                                ? '— Select Provider First —'
                                : providerModels.length === 0
                                ? '— No Saved Models —'
                                : '— Select Saved Model —'}
                            </option>
                            {providerModels.map((model) => (
                              <option key={model.uid} value={model.uid}>
                                {model.modelId} — [{model.availabilityLabel}]
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      {draftProviderId && draftModelId && !providerModels.some((m) => m.modelId === draftModelId) && (
                        <div className="text-[10px] font-mono text-[#A6A6A6]">
                          Draft model &quot;{draftModelId}&quot; is not saved under this provider.
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    disabled={Boolean(busy) || !selectedUid}
                    onClick={() => void handleSave(mod)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[10px] font-mono uppercase text-[#F5D76E] hover:bg-[#D4AF37]/25 disabled:opacity-40 cursor-pointer"
                  >
                    <Save className="w-3 h-3" />
                    {busy === 'SAVE' ? 'Saving...' : isDirty ? 'Save Selection *' : 'Save Selection'}
                  </button>

                  {mod.providerId && mod.modelId && (
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => void handleToggleActive(mod, !mod.active)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-mono uppercase disabled:opacity-40 cursor-pointer ${
                        mod.active
                          ? 'border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#FBBF24] hover:border-[#F59E0B]/40'
                          : 'border-[#00D68F]/45 bg-[#00D68F]/10 text-[#00D68F] hover:bg-[#00D68F]/20'
                      }`}
                    >
                      <Power className="w-3 h-3" />
                      {busy === 'ACTIVATE' ? 'Updating...' : mod.active ? 'Deactivate' : 'Activate'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={Boolean(busy) || (!selectedUid && !mod.modelId)}
                    onClick={() => void handleTest(mod)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#302719] bg-[#141414] text-[10px] font-mono uppercase text-[#E5E5E5] hover:border-[#D4AF37]/50 hover:text-[#F5D76E] disabled:opacity-40 cursor-pointer"
                  >
                    <Zap className="w-3 h-3" />
                    {busy === 'TEST' ? 'Testing...' : 'Test Selected Model'}
                  </button>

                  <button
                    type="button"
                    disabled={Boolean(busy) || (!mod.previousAssignment && !mod.providerId)}
                    onClick={() => void handleReset(mod)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#302719] bg-[#141414] text-[10px] font-mono uppercase text-[#A6A6A6] hover:text-[#F5D76E] hover:border-[#D4AF37]/40 disabled:opacity-40 cursor-pointer"
                    title={
                      mod.previousAssignment
                        ? `Restore ${mod.previousAssignment.providerName} (${mod.previousAssignment.modelId})`
                        : 'Clear back to global default routing'
                    }
                  >
                    <RotateCcw className="w-3 h-3" />
                    {busy === 'RESET' ? 'Resetting...' : 'Reset to Previous Selection'}
                  </button>
                </div>

                {/* Inline Feedback */}
                {fb && (
                  <div
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] flex items-start gap-1.5 ${
                      fb.ok
                        ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                        : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF8A92]'
                    }`}
                  >
                    {fb.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    )}
                    <span className="break-words">{fb.text}</span>
                  </div>
                )}

                {/* Authorized Fallback Policy */}
                <div className="rounded-lg border border-[#241E14] bg-[#111111] p-2.5 space-y-2">
                  {(() => {
                    const fbDraft = fallbackDrafts[mod.moduleId] || {
                      enabled: Boolean(mod.fallbackEnabled),
                      models: mod.fallbackModels || [],
                      picker: '',
                    };
                    const fbDirty =
                      fbDraft.enabled !== Boolean(mod.fallbackEnabled) ||
                      JSON.stringify(fbDraft.models) !== JSON.stringify(mod.fallbackModels || []);
                    return (
                      <>
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <label className="flex items-center gap-2 text-[10px] font-mono uppercase text-[#E5E5E5] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={fbDraft.enabled}
                              onChange={(e) =>
                                setFallbackDrafts((prev) => ({
                                  ...prev,
                                  [mod.moduleId]: { ...fbDraft, enabled: e.target.checked },
                                }))
                              }
                              className="accent-[#D4AF37]"
                            />
                            Enable Authorized Fallback
                          </label>
                          <button
                            type="button"
                            disabled={Boolean(busy) || !fbDirty}
                            onClick={() => void handleSaveFallback(mod)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#D4AF37]/45 bg-[#14120D] text-[9px] font-mono uppercase text-[#F5D76E] hover:bg-[#1E1A11] disabled:opacity-40 cursor-pointer"
                          >
                            <Save className="w-2.5 h-2.5" />
                            {busy === 'FALLBACK' ? 'Saving...' : fbDirty ? 'Save Fallback Policy *' : 'Save Fallback Policy'}
                          </button>
                        </div>

                        {fbDraft.enabled && (
                          <div className="space-y-1.5">
                            <div className="flex gap-1.5">
                              <select
                                value={fbDraft.picker}
                                onChange={(e) => {
                                  const uid = e.target.value;
                                  const parsed = parseDraft(uid);
                                  if (!parsed) return;
                                  const already = fbDraft.models.some(
                                    (fm) => fm.providerId === parsed.providerId && fm.modelId === parsed.modelId
                                  );
                                  const isPrimary =
                                    mod.providerId === parsed.providerId && mod.modelId === parsed.modelId;
                                  if (already || isPrimary) {
                                    setFallbackDrafts((prev) => ({
                                      ...prev,
                                      [mod.moduleId]: { ...fbDraft, picker: '' },
                                    }));
                                    return;
                                  }
                                  setFallbackDrafts((prev) => ({
                                    ...prev,
                                    [mod.moduleId]: {
                                      ...fbDraft,
                                      models: [...fbDraft.models, parsed],
                                      picker: '',
                                    },
                                  }));
                                }}
                                className="flex-1 rounded border border-[#302719] bg-[#141414] px-2 py-1 text-[10px] font-mono text-[#E5E5E5] focus:outline-none focus:border-[#D4AF37]"
                              >
                                <option value="">+ Add authorized backup model (saved registry)...</option>
                                {groupedModels.map((group) => (
                                  <optgroup key={group.providerId} label={`${group.providerName} (${group.tag})`}>
                                    {group.models
                                      .filter(
                                        (m) =>
                                          !(m.providerId === mod.providerId && m.modelId === mod.modelId) &&
                                          !fbDraft.models.some(
                                            (fm) => fm.providerId === m.providerId && fm.modelId === m.modelId
                                          )
                                      )
                                      .map((m) => (
                                        <option key={m.uid} value={m.uid}>
                                          {m.modelId} — [{m.availabilityLabel}]
                                        </option>
                                      ))}
                                  </optgroup>
                                ))}
                              </select>
                            </div>
                            {fbDraft.models.length === 0 ? (
                              <div className="text-[10px] font-mono text-[#8E8E8E]">
                                No backup models selected — failures will stop honestly without fallback.
                              </div>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {fbDraft.models.map((fm, idx) => {
                                  const provName =
                                    overview.providers.find((p) => p.id === fm.providerId)?.name || fm.providerId;
                                  return (
                                    <span
                                      key={`${fm.providerId}::${fm.modelId}`}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#302719] bg-[#141414] text-[10px] font-mono text-[#E5E5E5]"
                                    >
                                      <span className="text-[#D4AF37]">#{idx + 1}</span>
                                      <span>{provName}:</span>
                                      <span className="text-[#F5D76E]">{fm.modelId}</span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setFallbackDrafts((prev) => ({
                                            ...prev,
                                            [mod.moduleId]: {
                                              ...fbDraft,
                                              models: fbDraft.models.filter(
                                                (x) => !(x.providerId === fm.providerId && x.modelId === fm.modelId)
                                              ),
                                            },
                                          }))
                                        }
                                        className="ml-0.5 text-[#8E8E8E] hover:text-[#FF4D5A] cursor-pointer"
                                        aria-label={`Remove backup ${fm.modelId}`}
                                      >
                                        ×
                                      </button>
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>

                {mod.previousAssignment && (
                  <div className="text-[10px] font-mono text-[#707070] flex items-center gap-1.5">
                    <Activity className="w-3 h-3 text-[#D4AF37]/70" />
                    Previous: {mod.previousAssignment.providerName} · {mod.previousAssignment.modelId}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Read-Only Shared Provider & Model Registry */}
      {overview && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="text-xs font-mono uppercase tracking-wider text-[#F5D76E]">
                Saved Provider &amp; Model Registry (Read-Only · Credentials Masked)
              </h3>
            </div>
            <div className="inline-flex items-center gap-1 text-[10px] font-mono text-[#00D68F]">
              <ShieldCheck className="w-3.5 h-3.5" />
              Zero API Keys Exposed
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-[#141414] text-[10px] font-mono uppercase text-[#A6A6A6]">
                <tr>
                  <th className="px-4 py-2">Provider</th>
                  <th className="px-4 py-2">Source</th>
                  <th className="px-4 py-2">Key Status</th>
                  <th className="px-4 py-2">Enabled &amp; Role</th>
                  <th className="px-4 py-2">Health Status</th>
                  <th className="px-4 py-2">Saved Models</th>
                  <th className="px-4 py-2">Last Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221D15]">
                {overview.providers.map((p) => {
                  const pst = STATUS_STYLES[p.connectionStatus] || STATUS_STYLES.INACTIVE;
                  const hLabel = p.healthStatus || pst.label;
                  const hCls =
                    hLabel === 'HEALTHY'
                      ? 'border-[#00D68F]/45 bg-[#00D68F]/10 text-[#00D68F]'
                      : hLabel === 'QUOTA_EXCEEDED'
                      ? 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#FBBF24]'
                      : hLabel === 'AUTHENTICATION_FAILED' || hLabel === 'MODEL_UNAVAILABLE' || hLabel === 'NETWORK_ERROR' || hLabel === 'UNAVAILABLE'
                      ? 'border-[#FF4D5A]/45 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                      : pst.cls;
                  return (
                    <tr key={p.id} className="hover:bg-[#14120D]/60">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-[#E5E5E5]">{p.name}</div>
                        <div className="text-[10px] font-mono text-[#7A7A7A]">{p.providerType} · {p.protocol}</div>
                      </td>
                      <td className="px-4 py-2.5 text-[#A6A6A6]">{p.sourceLabel}</td>
                      <td className="px-4 py-2.5 font-mono">
                        {p.providerType === 'ollama' ? (
                          <span className="text-[#00D68F]">Not Required</span>
                        ) : p.keyConfigured ? (
                          <span className="text-[#00D68F]">{p.maskedKey}</span>
                        ) : (
                          <span className="text-[#FBBF24]">Not Configured</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[10px] space-x-1">
                        <span className={p.enabled !== false ? 'text-[#00D68F]' : 'text-[#8E8E8E]'}>
                          {p.enabled !== false ? 'ENABLED' : 'DISABLED'}
                        </span>
                        <span>·</span>
                        {p.isActiveGlobal ? (
                          <span className="text-[#F5D76E]">PRIMARY</span>
                        ) : p.isFallbackGlobal ? (
                          <span className="text-[#93C5FD]">FALLBACK</span>
                        ) : (
                          <span className="text-[#A6A6A6]">STANDBY #{(p.priorityOrder ?? 0) + 1}</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase ${hCls}`}>
                          {hLabel}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#E5E5E5]">{p.savedModelCount}</td>
                      <td className="px-4 py-2.5 text-[#FF8A92] max-w-xs truncate" title={p.lastErrorMessage || ''}>
                        {p.lastErrorMessage || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Model Status Legend */}
          <div className="px-4 py-2.5 border-t border-[#221D15] bg-[#0A0A0A] flex flex-wrap gap-3 text-[10px] font-mono">
            {overview.models.slice(0, 12).map((m) => (
              <span key={m.uid} className={`inline-flex items-center gap-1 ${MODEL_AVAIL_STYLES[m.availabilityStatus]}`}>
                <span>•</span>
                <span>{m.providerName}:</span>
                <span className="text-[#E5E5E5]">{m.modelId}</span>
                <span>({m.availabilityLabel})</span>
              </span>
            ))}
            {overview.models.length > 12 && (
              <span className="text-[#7A7A7A]">+{overview.models.length - 12} more saved models in dropdown</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
