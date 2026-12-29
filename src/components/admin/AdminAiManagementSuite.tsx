import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Filter,
  HeartPulse,
  KeyRound,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  AiUsageSummary,
  FreeProviderDirectoryEntry,
  ModelCapability,
} from '../../types/aiProviderDirectory';
import type { RegistryModelEntry, RegistryProviderEntry } from '../../types/aiSelections';
import UniversalProviderManagerPanel from './UniversalProviderManagerPanel';

export type AiManagementSuiteView = 'PROVIDERS' | 'MODELS' | 'HEALTH' | 'USAGE';

interface AdminAiManagementSuiteProps {
  view: AiManagementSuiteView;
  onJumpModule?: (moduleId: string) => void;
}

interface FilteredModelRow extends RegistryModelEntry {
  compatibility?: { compatible: boolean; missingCapabilities: ModelCapability[]; warning: string | null };
}

interface ProviderHealthRow {
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  quotaState: string;
  consecutiveFailures: number;
  lastHttpStatus: number | null;
  lastErrorCategory: string | null;
  lastErrorMessage: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  cooldownUntil: string | null;
}

const ALL_CAPABILITIES: ModelCapability[] = [
  'GENERAL_REASONING',
  'CODING',
  'JSON_STRUCTURED',
  'LONG_CONTEXT',
  'VISION',
  'TOOL_CALLING',
  'STREAMING',
];

const MODULE_COMPAT_OPTIONS = [
  { id: '', label: 'All Modules (No Filter)' },
  { id: 'universal_market_analysis', label: 'Universal Market Analysis AI' },
  { id: 'market_research_ai', label: 'Market Research AI' },
  { id: 'ict_trading_engine', label: 'ICT Trading Engine AI' },
  { id: 'chart_ai_analysis', label: 'Chart AI Analysis' },
  { id: 'error_monitor_auto_repair', label: 'AH Error Monitor & Auto Repair AI' },
  { id: 'ai_support_assistant', label: 'AI Support Assistant' },
  { id: 'ai_chat', label: 'AI Chat' },
  { id: 'ai_chatbox', label: 'AI Chatbox (Chart Trade Chat)' },
  { id: 'market_analysis_ai', label: 'Market Analysis AI' },
  { id: 'trading_decision_ai', label: 'Trading Decision AI' },
  { id: 'ai_diagnostics', label: 'AI Diagnostics' },
  { id: 'ah_assistence', label: 'AH ASSISTENCE' },
  { id: 'login_signin_ai', label: 'LOGIN + SIGN-IN AI' },
];

function classificationBadgeClass(cls: string | undefined): string {
  switch (cls) {
    case 'PERMANENT_FREE_TIER':
      return 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]';
    case 'LIMITED_FREE_ALLOCATION':
    case 'PROTOTYPE_ACCESS':
      return 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E]';
    case 'TRIAL_CREDITS':
      return 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B]';
    case 'PAID_ONLY':
      return 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]';
    default:
      return 'border-[#302719] bg-[#141414] text-[#A6A6A6]';
  }
}

function humanizeClassification(cls: string | undefined): string {
  return String(cls || 'UNVERIFIED').replace(/_/g, ' ');
}

export default function AdminAiManagementSuite({ view, onJumpModule }: AdminAiManagementSuiteProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Providers directory
  const [directory, setDirectory] = useState<FreeProviderDirectoryEntry[]>([]);

  // Models registry
  const [models, setModels] = useState<FilteredModelRow[]>([]);
  const [modelSearch, setModelSearch] = useState('');
  const [capabilityFilter, setCapabilityFilter] = useState('');
  const [providerTypeFilter, setProviderTypeFilter] = useState('');
  const [freeOnly, setFreeOnly] = useState(false);
  const [compatModuleId, setCompatModuleId] = useState('');
  const [requiredCaps, setRequiredCaps] = useState<ModelCapability[]>([]);

  // Health monitor
  const [providersLive, setProvidersLive] = useState<RegistryProviderEntry[]>([]);
  const [modelHealth, setModelHealth] = useState<ProviderHealthRow[]>([]);

  // Usage monitor
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; providers: FreeProviderDirectoryEntry[] }>(
        '/api/admin/ai-management/directory'
      );
      setDirectory(res.providers || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load AI provider directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadModels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (modelSearch.trim()) qs.set('q', modelSearch.trim());
      if (capabilityFilter) qs.set('capability', capabilityFilter);
      if (providerTypeFilter) qs.set('providerType', providerTypeFilter);
      if (freeOnly) qs.set('freeOnly', 'true');
      if (compatModuleId) qs.set('moduleId', compatModuleId);
      const res = await apiFetch<{
        ok: boolean;
        models: FilteredModelRow[];
        requiredCapabilities?: ModelCapability[];
      }>(`/api/admin/ai-management/models?${qs.toString()}`);
      setModels(res.models || []);
      setRequiredCaps(res.requiredCapabilities || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load model registry.');
    } finally {
      setLoading(false);
    }
  }, [modelSearch, capabilityFilter, providerTypeFilter, freeOnly, compatModuleId]);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        providers: RegistryProviderEntry[];
        modelHealth: ProviderHealthRow[];
      }>('/api/admin/ai-management/health');
      setProvidersLive(res.providers || []);
      setModelHealth(res.modelHealth || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load provider health.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadUsage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; usage: AiUsageSummary }>('/api/admin/ai-management/usage');
      setUsage(res.usage || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load AI usage metrics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'PROVIDERS') void loadDirectory();
    else if (view === 'MODELS') void loadModels();
    else if (view === 'HEALTH') void loadHealth();
    else if (view === 'USAGE') void loadUsage();
  }, [view, loadDirectory, loadModels, loadHealth, loadUsage]);

  const handleRefresh = () => {
    if (view === 'PROVIDERS') void loadDirectory();
    else if (view === 'MODELS') void loadModels();
    else if (view === 'HEALTH') void loadHealth();
    else void loadUsage();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#302719] bg-[#0D0D0D] p-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F5D76E]">
            {view === 'PROVIDERS' && <KeyRound className="h-4 w-4 text-[#D4AF37]" />}
            {view === 'MODELS' && <Cpu className="h-4 w-4 text-[#D4AF37]" />}
            {view === 'HEALTH' && <HeartPulse className="h-4 w-4 text-[#D4AF37]" />}
            {view === 'USAGE' && <Activity className="h-4 w-4 text-[#D4AF37]" />}
            <span>
              {view === 'PROVIDERS' && 'UNIVERSAL FREE AI PROVIDER DIRECTORY'}
              {view === 'MODELS' && 'UNIFIED MODEL REGISTRY & CAPABILITY FILTER'}
              {view === 'HEALTH' && 'AI PROVIDER & MODEL HEALTH MONITOR'}
              {view === 'USAGE' && 'AI USAGE, RATE-LIMIT & RECOVERY MONITOR'}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#A6A6A6]">
            {view === 'PROVIDERS' &&
              'Honest free-tier classification across all supported providers. Existing Gemini & OpenRouter credentials are reused without duplication.'}
            {view === 'MODELS' &&
              'Filter saved models across every configured provider by capability, free-tier access, and target module compatibility.'}
            {view === 'HEALTH' &&
              'Live connectivity, quota exhaustion, cooldown timers, and HTTP failure visibility across configured AI engines.'}
            {view === 'USAGE' &&
              'Real backend telemetry tracking requests, errors, HTTP 429 rate limits, empty responses, JSON recoveries, and estimated tokens.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {view === 'PROVIDERS' && onJumpModule && (
            <button
              type="button"
              onClick={() => onJumpModule('21_ai_control')}
              className="inline-flex items-center gap-1.5 rounded border border-[#D4AF37]/60 bg-[#D4AF37]/10 px-3 py-1.5 text-xs font-medium text-[#F5D76E] hover:bg-[#D4AF37]/20 cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Manage Keys & Providers
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded border border-[#302719] bg-[#141414] px-3 py-1.5 text-xs text-[#E5E5E5] hover:border-[#D4AF37]/60 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#D4AF37] ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 px-3 py-2 text-xs text-[#FF4D5A]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* VIEW 1: UNIVERSAL PROVIDER MANAGER + FREE AI PROVIDER DIRECTORY */}
      {view === 'PROVIDERS' && (
        <div className="space-y-4">
          <UniversalProviderManagerPanel
            onJumpErrors={onJumpModule ? () => onJumpModule('24_ai_errors') : undefined}
          />
          <div className="grid gap-3 md:grid-cols-2">
          {directory.map((p) => (
            <div
              key={p.providerType}
              className="flex flex-col justify-between rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-3"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-[#FFFFFF]">{p.name}</h3>
                      {p.configured && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 px-1.5 py-0.5 text-[10px] font-mono text-[#00D68F]">
                          <CheckCircle2 className="h-3 w-3" /> CONFIGURED
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] font-mono text-[#A6A6A6]">
                      {p.protocol.toUpperCase()} · {p.defaultBaseUrl}
                    </div>
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 text-[10px] font-mono uppercase ${classificationBadgeClass(
                      p.freeTierClassification
                    )}`}
                  >
                    {humanizeClassification(p.freeTierClassification)}
                  </span>
                </div>

                <p className="text-xs text-[#D4D4D4]">{p.notes}</p>

                {p.freeUsageRestrictions && (
                  <div className="rounded border border-[#302719] bg-[#141414] px-2.5 py-1.5 text-[11px] text-[#A6A6A6]">
                    <span className="text-[#F59E0B] font-medium">Limits:</span> {p.freeUsageRestrictions}
                  </div>
                )}

                <div className="flex flex-wrap gap-1">
                  {p.supportedCapabilities.map((cap) => (
                    <span
                      key={cap}
                      className="rounded border border-[#302719] bg-[#141414] px-1.5 py-0.5 text-[10px] font-mono text-[#D4AF37]"
                    >
                      {cap}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#302719]/80 pt-2.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-3 text-[#A6A6A6]">
                  <a
                    href={p.officialWebsite}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 hover:text-[#F5D76E]"
                  >
                    Site <ExternalLink className="h-3 w-3" />
                  </a>
                  <a
                    href={p.apiDocsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 hover:text-[#F5D76E]"
                  >
                    Docs <ExternalLink className="h-3 w-3" />
                  </a>
                  {p.providerType !== 'ollama' && (
                    <a
                      href={p.apiKeySetupUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#D4AF37] hover:text-[#F5D76E]"
                    >
                      API Key <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {p.providerType === 'ollama' && onJumpModule && (
                    <button
                      type="button"
                      onClick={() => onJumpModule('ai_ollama_manager')}
                      className="inline-flex items-center gap-1 text-[#00D68F] hover:underline font-bold cursor-pointer"
                    >
                      Manage &amp; Pull Models →
                    </button>
                  )}
                </div>
                <span className="font-mono text-[10px] text-[#A6A6A6]">
                  Status: <span className="text-[#FFFFFF]">{p.connectionStatus || 'NOT_CONFIGURED'}</span>
                </span>
              </div>
            </div>
          ))}
        </div>
        </div>
      )}

      {/* VIEW 2: UNIFIED MODEL REGISTRY */}
      {view === 'MODELS' && (
        <div className="space-y-3">
          <div className="grid gap-2 rounded-lg border border-[#302719] bg-[#0D0D0D] p-3 md:grid-cols-5">
            <div className="relative md:col-span-2">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#A6A6A6]" />
              <input
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                placeholder="Search model ID or provider..."
                className="w-full rounded border border-[#302719] bg-[#141414] py-1.5 pl-8 pr-2 text-xs text-[#FFFFFF] placeholder-[#6B6B6B] focus:border-[#D4AF37] focus:outline-none"
              />
            </div>
            <select
              value={capabilityFilter}
              onChange={(e) => setCapabilityFilter(e.target.value)}
              className="rounded border border-[#302719] bg-[#141414] px-2 py-1.5 text-xs text-[#FFFFFF] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="">All Capabilities</option>
              {ALL_CAPABILITIES.map((cap) => (
                <option key={cap} value={cap}>
                  {cap}
                </option>
              ))}
            </select>
            <select
              value={compatModuleId}
              onChange={(e) => setCompatModuleId(e.target.value)}
              className="rounded border border-[#302719] bg-[#141414] px-2 py-1.5 text-xs text-[#FFFFFF] focus:border-[#D4AF37] focus:outline-none"
            >
              {MODULE_COMPAT_OPTIONS.map((opt) => (
                <option key={opt.id || 'all'} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 rounded border border-[#302719] bg-[#141414] px-2.5 py-1.5 text-xs text-[#E5E5E5] cursor-pointer">
              <input
                type="checkbox"
                checked={freeOnly}
                onChange={(e) => setFreeOnly(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <Filter className="h-3 w-3 text-[#D4AF37]" />
              <span>Free / Trial Only</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#A6A6A6]">
            <span>
              Showing <strong className="text-[#F5D76E]">{models.length}</strong> registered models
              {requiredCaps.length > 0 && (
                <>
                  {' '}
                  · Module requires:{' '}
                  <span className="font-mono text-[#D4AF37]">{requiredCaps.join(', ')}</span>
                </>
              )}
            </span>
            <select
              value={providerTypeFilter}
              onChange={(e) => setProviderTypeFilter(e.target.value)}
              className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-[11px] text-[#FFFFFF] focus:border-[#D4AF37] focus:outline-none"
            >
              <option value="">All Providers</option>
              {['gemini', 'openrouter', 'groq', 'cloudflare', 'sambanova', 'cohere', 'nvidia', 'huggingface', 'openai', 'anthropic', 'deepseek', 'ollama', 'kiosapi', 'gurouter', 'xkiro', 'zhipu', 'kilocode'].map(
                (t) => (
                  <option key={t} value={t}>
                    {t.toUpperCase()}
                  </option>
                )
              )}
            </select>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[#302719] bg-[#0D0D0D]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#302719] bg-[#141414] text-[10px] font-mono uppercase text-[#A6A6A6]">
                <tr>
                  <th className="px-3 py-2">Provider</th>
                  <th className="px-3 py-2">Model ID</th>
                  <th className="px-3 py-2">Tier</th>
                  <th className="px-3 py-2">Capabilities</th>
                  <th className="px-3 py-2">Status</th>
                  {compatModuleId && <th className="px-3 py-2">Compatibility</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/60">
                {models.length === 0 ? (
                  <tr>
                    <td colSpan={compatModuleId ? 6 : 5} className="px-3 py-6 text-center text-[#A6A6A6]">
                      No models match the active filters.
                    </td>
                  </tr>
                ) : (
                  models.map((m) => (
                    <tr key={m.uid} className="hover:bg-[#141414]/60">
                      <td className="px-3 py-2 font-medium text-[#FFFFFF]">{m.providerName}</td>
                      <td className="px-3 py-2 font-mono text-[#F5D76E]">{m.modelId}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-mono ${classificationBadgeClass(
                            m.freeTierClassification
                          )}`}
                        >
                          {humanizeClassification(m.freeTierClassification)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {(m.capabilities || []).map((c) => (
                            <span
                              key={c}
                              className="rounded border border-[#302719] bg-[#141414] px-1 py-0.5 text-[9px] font-mono text-[#D4AF37]"
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]">
                        <span
                          className={
                            m.availabilityStatus === 'ACTIVE'
                              ? 'text-[#00D68F]'
                              : m.availabilityStatus === 'ERROR' || m.availabilityStatus === 'UNAVAILABLE'
                              ? 'text-[#FF4D5A]'
                              : 'text-[#A6A6A6]'
                          }
                        >
                          {m.availabilityStatus}
                        </span>
                      </td>
                      {compatModuleId && (
                        <td className="px-3 py-2 text-[11px]">
                          {m.compatibility?.compatible ? (
                            <span className="inline-flex items-center gap-1 text-[#00D68F]">
                              <ShieldCheck className="h-3.5 w-3.5" /> Compatible
                            </span>
                          ) : (
                            <span className="text-[#F59E0B]">
                              Missing: {m.compatibility?.missingCapabilities.join(', ')}
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 3: PROVIDER HEALTH */}
      {view === 'HEALTH' && (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            {providersLive.map((p) => (
              <div key={p.id} className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#FFFFFF]">{p.name}</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-mono ${
                      p.connectionStatus === 'ACTIVE' || p.connectionStatus === 'CONNECTED'
                        ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                        : p.connectionStatus === 'ERROR'
                        ? 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                        : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
                    }`}
                  >
                    {p.connectionStatus}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-[#A6A6A6]">
                  {p.providerType.toUpperCase()} · {p.savedModelCount} model(s) · {p.maskedKey}
                </div>
                {p.lastErrorMessage && (
                  <div className="text-[11px] text-[#FF4D5A] break-words">{p.lastErrorMessage}</div>
                )}
              </div>
            ))}
          </div>

          <div className="overflow-x-auto rounded-lg border border-[#302719] bg-[#0D0D0D]">
            <div className="border-b border-[#302719] bg-[#141414] px-3 py-2 text-xs font-semibold text-[#F5D76E]">
              Per-Model Health & Quota States
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#302719] text-[10px] font-mono uppercase text-[#A6A6A6]">
                <tr>
                  <th className="px-3 py-2">Provider / Model</th>
                  <th className="px-3 py-2">Quota State</th>
                  <th className="px-3 py-2">Failures</th>
                  <th className="px-3 py-2">Last HTTP</th>
                  <th className="px-3 py-2">Last Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/60">
                {modelHealth.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-[#A6A6A6]">
                      No model runtime health events recorded yet.
                    </td>
                  </tr>
                ) : (
                  modelHealth.map((h) => (
                    <tr key={`${h.providerId}::${h.modelId}`} className="hover:bg-[#141414]/60">
                      <td className="px-3 py-2">
                        <div className="font-medium text-[#FFFFFF]">{h.providerName}</div>
                        <div className="font-mono text-[11px] text-[#F5D76E]">{h.modelId}</div>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]">
                        <span
                          className={
                            h.quotaState === 'HEALTHY'
                              ? 'text-[#00D68F]'
                              : h.quotaState === 'QUOTA_EXHAUSTED' || h.quotaState === 'RATE_LIMITED'
                              ? 'text-[#F59E0B]'
                              : 'text-[#FF4D5A]'
                          }
                        >
                          {h.quotaState}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-[#E5E5E5]">{h.consecutiveFailures}</td>
                      <td className="px-3 py-2 font-mono text-[#E5E5E5]">{h.lastHttpStatus ?? '—'}</td>
                      <td className="px-3 py-2 text-[11px] text-[#A6A6A6]">
                        {h.lastErrorMessage ? (
                          <span className="inline-flex items-center gap-1 text-[#FF4D5A]">
                            <XCircle className="h-3 w-3 shrink-0" /> {h.lastErrorMessage}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 4: AI USAGE MONITOR */}
      {view === 'USAGE' && usage && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
            {[
              { label: 'Total Requests', value: usage.totalRequests, color: 'text-[#FFFFFF]' },
              { label: 'Succeeded', value: usage.totalSuccess, color: 'text-[#00D68F]' },
              { label: 'Failed', value: usage.totalFailures, color: 'text-[#FF4D5A]' },
              { label: 'Rate Limits (429)', value: usage.totalRateLimits, color: 'text-[#F59E0B]' },
              { label: 'JSON Recoveries', value: usage.totalJsonRecoveries, color: 'text-[#F5D76E]' },
              { label: 'Est. Tokens', value: usage.estimatedTokens.toLocaleString(), color: 'text-[#D4AF37]' },
            ].map((card) => (
              <div key={card.label} className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
                <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">{card.label}</div>
                <div className={`mt-1 text-lg font-semibold font-mono ${card.color}`}>{card.value}</div>
              </div>
            ))}
          </div>

          <div className="overflow-x-auto rounded-lg border border-[#302719] bg-[#0D0D0D]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#302719] bg-[#141414] text-[10px] font-mono uppercase text-[#A6A6A6]">
                <tr>
                  <th className="px-3 py-2">Provider / Model</th>
                  <th className="px-3 py-2">Requests</th>
                  <th className="px-3 py-2">OK / Fail</th>
                  <th className="px-3 py-2">429</th>
                  <th className="px-3 py-2">Empty</th>
                  <th className="px-3 py-2">JSON Rec.</th>
                  <th className="px-3 py-2">Avg Latency</th>
                  <th className="px-3 py-2">Est. Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/60">
                {usage.entries.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-[#A6A6A6]">
                      No AI calls recorded yet. Metrics update automatically after live AI requests.
                    </td>
                  </tr>
                ) : (
                  usage.entries.map((e) => (
                    <tr key={e.key} className="hover:bg-[#141414]/60">
                      <td className="px-3 py-2">
                        <div className="font-medium text-[#FFFFFF]">{e.providerName}</div>
                        <div className="font-mono text-[11px] text-[#F5D76E]">{e.modelId}</div>
                      </td>
                      <td className="px-3 py-2 font-mono">{e.totalRequests}</td>
                      <td className="px-3 py-2 font-mono">
                        <span className="text-[#00D68F]">{e.successCount}</span> /{' '}
                        <span className="text-[#FF4D5A]">{e.failureCount}</span>
                      </td>
                      <td className="px-3 py-2 font-mono text-[#F59E0B]">{e.rateLimitCount}</td>
                      <td className="px-3 py-2 font-mono text-[#A6A6A6]">{e.emptyResponseCount}</td>
                      <td className="px-3 py-2 font-mono text-[#F5D76E]">{e.jsonRecoveryCount}</td>
                      <td className="px-3 py-2 font-mono">{e.avgLatencyMs}ms</td>
                      <td className="px-3 py-2 font-mono text-[#D4AF37]">{e.estimatedTokens.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
