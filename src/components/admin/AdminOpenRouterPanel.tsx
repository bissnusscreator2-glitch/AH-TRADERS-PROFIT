import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface OpenRouterCatalogModel {
  id: string;
  name: string;
  description?: string;
  contextLength: number | null;
  pricingPromptPerM: number | null;
  pricingCompletionPerM: number | null;
  pricingDisplay: string;
  isFree: boolean;
  isAutoRouter: boolean;
  availability: 'AVAILABLE' | 'ROUTER';
}

interface OpenRouterKeyInfo {
  valid: boolean;
  label?: string | null;
  usageUsd?: number | null;
  limitUsd?: number | null;
  remainingUsd?: number | null;
  isFreeTier?: boolean | null;
  rateLimitText?: string | null;
  checkedAt: string;
  httpStatus?: number | null;
  errorMessage?: string | null;
}

interface OpenRouterStatus {
  configured: boolean;
  providerId: string | null;
  name: string;
  modelId: string;
  baseUrl: string;
  maskedKey: string;
  role: 'PRIMARY' | 'FALLBACK' | 'INACTIVE' | 'NOT_CONFIGURED';
  verified: boolean;
  status: string;
  lastErrorMessage: string | null;
  catalogCachedAt: string | null;
  catalogCount: number;
  geminiIsPrimary: boolean;
  telemetry: {
    totalRequests: number;
    successCount: number;
    failureCount: number;
    rateLimit429Count: number;
    lastLatencyMs: number | null;
    lastModelUsed: string | null;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastErrorMessage: string | null;
    lastHttpStatus: number | null;
    keyInfo: OpenRouterKeyInfo | null;
  };
}

interface ModelProbeResult {
  ok: boolean;
  badge: string;
  modelId: string;
  httpStatus: number | null;
  latencyMs: number;
  responsePreview?: string;
  errorMessage?: string;
  attempts: number;
}

function fmtTime(iso?: string | null): string {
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

function fmtContext(len: number | null): string {
  if (!len || len <= 0) return 'Dynamic / N/A';
  if (len >= 1_000_000) return `${(len / 1_000_000).toFixed(1)}M`;
  if (len >= 1000) return `${Math.round(len / 1000)}K`;
  return String(len);
}

export function AdminOpenRouterPanel({ onPolicyUpdated }: { onPolicyUpdated?: () => void }) {
  const [status, setStatus] = useState<OpenRouterStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [manualModelId, setManualModelId] = useState('openrouter/free');

  const [models, setModels] = useState<OpenRouterCatalogModel[]>([]);
  const [totalModels, setTotalModels] = useState(0);
  const [freeModelsCount, setFreeModelsCount] = useState(0);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [freeOnly, setFreeOnly] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  const [loadingStatus, setLoadingStatus] = useState(true);
  const [loadingModels, setLoadingModels] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [keyCheck, setKeyCheck] = useState<OpenRouterKeyInfo | null>(null);
  const [modelProbe, setModelProbe] = useState<ModelProbeResult | null>(null);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await apiFetch<OpenRouterStatus>('/api/admin/openrouter/status');
      setStatus(res);
      if (res.modelId) setManualModelId(res.modelId);
      if (res.telemetry?.keyInfo) setKeyCheck(res.telemetry.keyInfo);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to load OpenRouter status');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadModels = useCallback(
    async (force = false) => {
      setLoadingModels(true);
      setErrMsg('');
      try {
        const qs = new URLSearchParams();
        if (force) qs.set('force', '1');
        if (freeOnly) qs.set('freeOnly', '1');
        if (searchQuery.trim()) qs.set('q', searchQuery.trim());
        const res = await apiFetch<{
          ok: boolean;
          models: OpenRouterCatalogModel[];
          totalCount: number;
          freeCount: number;
          fetchedAt: string;
          fromCache: boolean;
          error?: string;
        }>(`/api/admin/openrouter/models?${qs.toString()}`);
        setModels(res.models || []);
        setTotalModels(res.totalCount || 0);
        setFreeModelsCount(res.freeCount || 0);
        setFetchedAt(res.fetchedAt || null);
        setFromCache(Boolean(res.fromCache));
      } catch (e) {
        setErrMsg(e instanceof Error ? e.message : 'Failed to fetch live OpenRouter models');
      } finally {
        setLoadingModels(false);
      }
    },
    [freeOnly, searchQuery]
  );

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    void loadModels(false);
  }, [loadModels]);

  const handleVerifyKey = async () => {
    setBusy('verify-key');
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; keyInfo: OpenRouterKeyInfo }>(
        '/api/admin/openrouter/verify-key',
        {
          method: 'POST',
          body: JSON.stringify({ apiKey: apiKeyInput.trim() || undefined }),
        }
      );
      setKeyCheck(res.keyInfo);
      setNotice('OpenRouter API key verified with live request.');
      await loadStatus();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'OpenRouter key verification failed';
      setKeyCheck({
        valid: false,
        checkedAt: new Date().toISOString(),
        errorMessage: msg,
      });
      setErrMsg(msg);
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async (role: 'fallback' | 'primary' | 'save_only') => {
    setBusy(`save:${role}`);
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; status: OpenRouterStatus; message: string }>(
        '/api/admin/openrouter/save',
        {
          method: 'POST',
          body: JSON.stringify({
            apiKey: apiKeyInput.trim() || undefined,
            modelId: manualModelId.trim() || 'openrouter/free',
            role: role === 'save_only' ? 'keep' : role,
          }),
        }
      );
      setStatus(res.status);
      setApiKeyInput('');
      setNotice(res.message);
      onPolicyUpdated?.();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to save OpenRouter configuration');
    } finally {
      setBusy(null);
    }
  };

  const handleSelectModel = async (modelId: string) => {
    setManualModelId(modelId);
    if (!status?.configured) {
      setNotice(`Selected "${modelId}". Enter your OpenRouter API key and click Save as Fallback.`);
      return;
    }
    setBusy(`model:${modelId}`);
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; status: OpenRouterStatus; message: string }>(
        '/api/admin/openrouter/model',
        {
          method: 'POST',
          body: JSON.stringify({ modelId }),
        }
      );
      setStatus(res.status);
      setNotice(res.message);
      onPolicyUpdated?.();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to update OpenRouter model');
    } finally {
      setBusy(null);
    }
  };

  const handleTestModel = async (modelId?: string) => {
    const target = (modelId || manualModelId || 'openrouter/free').trim();
    setBusy(`test:${target}`);
    setModelProbe(null);
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<ModelProbeResult>('/api/admin/openrouter/test-model', {
        method: 'POST',
        body: JSON.stringify({ modelId: target }),
      });
      setModelProbe(res);
      setNotice(`Model "${target}" check: ${res.badge} (${res.latencyMs}ms)`);
      await loadStatus();
      onPolicyUpdated?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Model health check failed';
      setModelProbe({
        ok: false,
        badge: /429|rate/i.test(msg) ? 'RATE LIMIT EXCEEDED' : /401|key/i.test(msg) ? 'INVALID API KEY' : 'FAILED',
        modelId: target,
        httpStatus: null,
        latencyMs: 0,
        errorMessage: msg,
        attempts: 1,
      });
      await loadStatus();
    } finally {
      setBusy(null);
    }
  };

  const handleRoleChange = async (role: 'fallback' | 'primary' | 'inactive') => {
    setBusy(`role:${role}`);
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; status: OpenRouterStatus; message: string }>(
        '/api/admin/openrouter/role',
        {
          method: 'POST',
          body: JSON.stringify({ role }),
        }
      );
      setStatus(res.status);
      setNotice(res.message);
      onPolicyUpdated?.();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to switch OpenRouter role');
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    setBusy('delete');
    setNotice('');
    setErrMsg('');
    try {
      await apiFetch('/api/admin/openrouter', { method: 'DELETE' });
      setNotice('OpenRouter configuration removed. Built-in Gemini remains intact.');
      setKeyCheck(null);
      setModelProbe(null);
      await loadStatus();
      onPolicyUpdated?.();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to remove OpenRouter');
    } finally {
      setBusy(null);
    }
  };

  const roleBadgeCls =
    status?.role === 'PRIMARY'
      ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
      : status?.role === 'FALLBACK'
      ? 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]'
      : 'border-[#302719] bg-[#141414] text-[#A6A6A6]';

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
            <Server className="w-4 h-4 text-[#D4AF37]" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-display text-sm font-bold text-[#F5D76E]">
                OpenRouter AI Provider Integration
              </h4>
              <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold ${roleBadgeCls}`}>
                {status?.role || (loadingStatus ? 'LOADING' : 'NOT_CONFIGURED')}
              </span>
              {status?.geminiIsPrimary && (
                <span className="px-1.5 py-0.5 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-[9px] font-mono text-[#00D68F]">
                  GEMINI PRIMARY PROTECTED
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#A6A6A6] mt-0.5">
              Live model catalog fetched directly from <span className="font-mono text-[#D4AF37]">https://openrouter.ai/api/v1/models</span>. One API key stored strictly server-side — supports <span className="font-mono text-[#F5F5F5]">openrouter/free</span> auto-router and any exact model ID.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadStatus();
            void loadModels(true);
          }}
          disabled={loadingStatus || loadingModels}
          className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
          <span>Refresh Live Catalog</span>
        </button>
      </div>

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

      {/* Key Setup & Usage Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
            <span className="font-bold text-[#F5D76E] inline-flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5" />
              <span>SINGLE OPENROUTER API KEY (SERVER-SIDE ONLY)</span>
            </span>
            <span className="text-[10px] text-[#A6A6A6]">
              Stored: <span className="text-[#F5F5F5]">{status?.maskedKey || 'Not configured'}</span>
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">
                OpenRouter API Key {status?.configured ? '(leave blank to keep existing)' : '*'}
              </label>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={status?.configured ? '••••••••••••••••' : 'sk-or-v1-...'}
                autoComplete="new-password"
                className="w-full h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5]"
              />
            </div>
            <div>
              <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">
                Selected / Manual Model ID
              </label>
              <input
                type="text"
                value={manualModelId}
                onChange={(e) => setManualModelId(e.target.value)}
                placeholder="openrouter/free"
                className="w-full h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy === 'verify-key'}
              onClick={() => void handleVerifyKey()}
              className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono font-bold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{busy === 'verify-key' ? 'Verifying...' : 'Verify Key'}</span>
            </button>
            <button
              type="button"
              disabled={busy === 'save:fallback'}
              onClick={() => void handleSave('fallback')}
              className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-mono font-bold cursor-pointer"
            >
              {busy === 'save:fallback' ? 'Saving...' : 'Save as Fallback (Keep Gemini Primary)'}
            </button>
            <button
              type="button"
              disabled={busy === 'save:primary'}
              onClick={() => void handleSave('primary')}
              className="h-8 px-3 rounded border border-[#00D68F]/60 bg-[#0B1C16] hover:bg-[#00D68F]/15 text-[#00D68F] text-[11px] font-mono font-bold cursor-pointer"
            >
              Set as Primary (Explicit)
            </button>
            <button
              type="button"
              disabled={busy === `test:${manualModelId}`}
              onClick={() => void handleTestModel(manualModelId)}
              className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
            >
              <Zap className="w-3 h-3 text-[#D4AF37]" />
              <span>Test Model Health</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSelectModel('openrouter/free')}
              className="h-8 px-3 rounded border border-[#D4AF37]/40 bg-[#1A150B] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              <span>Use openrouter/free</span>
            </button>
          </div>

          {/* Role Controls & Delete when configured */}
          {status?.configured && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#1E1A12] text-[10px] font-mono">
              <span className="text-[#A6A6A6]">Active Role:</span>
              <button
                type="button"
                onClick={() => void handleRoleChange('fallback')}
                disabled={busy === 'role:fallback' || status.role === 'FALLBACK'}
                className="h-6 px-2 rounded border border-[#D4AF37]/50 text-[#F5D76E] disabled:opacity-40 cursor-pointer"
              >
                Fallback Only
              </button>
              <button
                type="button"
                onClick={() => void handleRoleChange('primary')}
                disabled={busy === 'role:primary' || status.role === 'PRIMARY'}
                className="h-6 px-2 rounded border border-[#00D68F]/50 text-[#00D68F] disabled:opacity-40 cursor-pointer"
              >
                Primary
              </button>
              <button
                type="button"
                onClick={() => void handleRoleChange('inactive')}
                disabled={busy === 'role:inactive' || status.role === 'INACTIVE'}
                className="h-6 px-2 rounded border border-[#302719] text-[#A6A6A6] disabled:opacity-40 cursor-pointer"
              >
                Disable
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={busy === 'delete'}
                className="h-6 px-2 rounded border border-[#FF4D5A]/40 text-[#FF4D5A] inline-flex items-center gap-1 ml-auto cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Remove</span>
              </button>
            </div>
          )}

          {keyCheck && (
            <div
              className={`rounded border p-2.5 text-[11px] font-mono ${
                keyCheck.valid
                  ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                  : 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                <span className="inline-flex items-center gap-1.5">
                  {keyCheck.valid && <CheckCircle2 className="w-3.5 h-3.5" />}
                  <span>{keyCheck.valid ? 'KEY VERIFIED' : 'KEY VERIFICATION FAILED'}</span>
                </span>
                <span className="text-[10px]">
                  {keyCheck.httpStatus ? `HTTP ${keyCheck.httpStatus}` : ''} · {fmtTime(keyCheck.checkedAt)}
                </span>
              </div>
              {keyCheck.valid ? (
                <div className="text-[#E5E5E5] mt-1 flex flex-wrap gap-3 text-[10px]">
                  <span>Tier: {keyCheck.isFreeTier === true ? 'Free Tier' : keyCheck.isFreeTier === false ? 'Paid Credits' : 'Unknown'}</span>
                  <span>Usage: {typeof keyCheck.usageUsd === 'number' ? `$${keyCheck.usageUsd}` : '—'}</span>
                  <span>Limit: {typeof keyCheck.limitUsd === 'number' ? `$${keyCheck.limitUsd}` : 'Unlimited / N/A'}</span>
                  {keyCheck.rateLimitText && <span>Rate Limit: {keyCheck.rateLimitText}</span>}
                </div>
              ) : (
                <div className="text-[#F5F5F5] mt-1 text-[10px] break-words">
                  {keyCheck.errorMessage}
                </div>
              )}
            </div>
          )}

          {modelProbe && (
            <div
              className={`rounded border p-2.5 text-[11px] font-mono ${
                modelProbe.ok
                  ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                  : 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                <span>
                  {modelProbe.badge} · {modelProbe.modelId}
                </span>
                <span className="text-[10px]">
                  {modelProbe.httpStatus ? `HTTP ${modelProbe.httpStatus}` : ''} · {modelProbe.latencyMs}ms · {modelProbe.attempts} attempt(s)
                </span>
              </div>
              {(modelProbe.errorMessage || modelProbe.responsePreview) && (
                <div className="text-[#F5F5F5] mt-1 text-[10px] break-words">
                  {modelProbe.errorMessage || modelProbe.responsePreview}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Live Telemetry & Usage */}
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5 font-mono text-[11px]">
          <div className="font-bold text-[#F5D76E] flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>OPENROUTER USAGE &amp; HEALTH</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">REQUESTS</div>
              <div className="text-base font-bold text-[#F5F5F5]">
                {status?.telemetry.totalRequests ?? 0}
              </div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">SUCCESS</div>
              <div className="text-base font-bold text-[#00D68F]">
                {status?.telemetry.successCount ?? 0}
              </div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">FAILURES</div>
              <div className="text-base font-bold text-[#FF4D5A]">
                {status?.telemetry.failureCount ?? 0}
              </div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">429 LIMITS</div>
              <div className="text-base font-bold text-[#FBBF24]">
                {status?.telemetry.rateLimit429Count ?? 0}
              </div>
            </div>
          </div>
          <div className="text-[10px] text-[#A6A6A6] space-y-1 pt-1">
            <div>
              Active Model: <span className="text-[#D4AF37] break-all">{status?.modelId || '—'}</span>
            </div>
            <div>
              Last Used: <span className="text-[#F5F5F5]">{status?.telemetry.lastModelUsed || '—'}</span>
            </div>
            <div>
              Latency:{' '}
              <span className="text-[#F5F5F5]">
                {typeof status?.telemetry.lastLatencyMs === 'number'
                  ? `${status.telemetry.lastLatencyMs}ms`
                  : '—'}
              </span>
            </div>
            <div>
              Last Success: <span className="text-[#F5F5F5]">{fmtTime(status?.telemetry.lastSuccessAt)}</span>
            </div>
            {status?.lastErrorMessage && (
              <div className="rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 p-1.5 text-[#FF8A94] break-words">
                Last Error: {status.lastErrorMessage}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Dynamic Model Catalog Table */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-xs font-bold text-[#F5D76E]">
            LIVE OPENROUTER MODEL CATALOG ({models.length} shown · {freeModelsCount} free / {totalModels} total)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#F5F5F5] cursor-pointer">
              <input
                type="checkbox"
                checked={freeOnly}
                onChange={(e) => setFreeOnly(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>Free Models Only</span>
            </label>
            <div className="relative">
              <Search className="w-3 h-3 text-[#A6A6A6] absolute left-2 top-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search model name or ID..."
                className="h-7 pl-6 pr-2 rounded border border-[#302719] bg-[#050505] text-[11px] text-[#F5F5F5] w-52"
              />
            </div>
          </div>
        </div>

        <div className="text-[10px] font-mono text-[#A6A6A6]">
          Fetched dynamically from OpenRouter API {fetchedAt ? `at ${fmtTime(fetchedAt)}` : ''}
          {fromCache ? ' (cached, click Refresh Live Catalog for latest pricing)' : ''}. Pricing and free availability change live.
        </div>

        <div className="overflow-x-auto max-h-[380px] overflow-y-auto border border-[#1E1A12] rounded">
          <table className="w-full text-left border-collapse text-[11px] font-mono">
            <thead className="sticky top-0 bg-[#141414] border-b border-[#302719] text-[#A6A6A6] text-[10px]">
              <tr>
                <th className="py-2 px-2">Model Name</th>
                <th className="py-2 px-2">Model ID</th>
                <th className="py-2 px-2">Pricing</th>
                <th className="py-2 px-2">Context</th>
                <th className="py-2 px-2">Availability</th>
                <th className="py-2 px-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E1A12]">
              {loadingModels && models.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[#A6A6A6]">
                    Fetching live models from OpenRouter...
                  </td>
                </tr>
              ) : models.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[#A6A6A6]">
                    No models match this filter.
                  </td>
                </tr>
              ) : (
                models.slice(0, 150).map((m) => {
                  const selected = status?.modelId === m.id || manualModelId === m.id;
                  return (
                    <tr
                      key={m.id}
                      className={`hover:bg-[#141414]/70 ${selected ? 'bg-[#1A150B]' : ''}`}
                    >
                      <td className="py-2 px-2 text-[#F5F5F5] max-w-[220px] truncate" title={m.name}>
                        {m.name}
                      </td>
                      <td className="py-2 px-2 text-[#D4AF37] max-w-[240px] truncate" title={m.id}>
                        {m.id}
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <span className={m.isFree ? 'text-[#00D68F] font-bold' : 'text-[#A6A6A6]'}>
                          {m.pricingDisplay}
                        </span>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap text-[#F5F5F5]">
                        {fmtContext(m.contextLength)}
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                            m.isAutoRouter
                              ? 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]'
                              : 'border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F]'
                          }`}
                        >
                          {m.availability}
                        </span>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleSelectModel(m.id)}
                            disabled={busy === `model:${m.id}`}
                            className={`h-6 px-2 rounded text-[10px] font-bold cursor-pointer ${
                              selected
                                ? 'bg-[#D4AF37] text-[#050505]'
                                : 'border border-[#302719] text-[#F5D76E] hover:border-[#D4AF37]'
                            }`}
                          >
                            {selected ? 'Selected' : 'Select'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTestModel(m.id)}
                            disabled={busy === `test:${m.id}`}
                            className="h-6 px-2 rounded border border-[#302719] text-[10px] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                          >
                            Test
                          </button>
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
    </div>
  );
}
