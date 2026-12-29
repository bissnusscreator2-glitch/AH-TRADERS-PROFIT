import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Edit3,
  Play,
  PlugZap,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  UniversalAuthMethod,
  UniversalFailoverLogEntry,
  UniversalProtocol,
  UniversalProviderView,
  UniversalTestSnapshot,
} from '../../types/universalProvider';
import XkiroUsageMonitor from './XkiroUsageMonitor';

interface UniversalProviderManagerPanelProps {
  onJumpErrors?: () => void;
}

const PROTOCOL_OPTIONS: Array<{ value: UniversalProtocol; label: string }> = [
  { value: 'openai', label: 'OpenAI-Compatible Chat Completions (/chat/completions)' },
  { value: 'openai_responses', label: 'OpenAI-Compatible Responses API (/responses)' },
  { value: 'anthropic', label: 'Anthropic Messages API (/messages)' },
  { value: 'gemini', label: 'Google Gemini Native API' },
  { value: 'custom_rest', label: 'Custom REST API (Safe JSON Mapping)' },
];

const AUTH_OPTIONS: Array<{ value: UniversalAuthMethod; label: string }> = [
  { value: 'bearer', label: 'Bearer Token (Authorization: Bearer)' },
  { value: 'x-api-key', label: 'Header: x-api-key' },
  { value: 'x-goog-api-key', label: 'Header: x-goog-api-key' },
  { value: 'custom_header', label: 'Custom Header Name' },
  { value: 'query_param', label: 'Query Parameter' },
  { value: 'none', label: 'None (Local / Public)' },
];

function badgeStyle(ok: boolean | undefined, status?: string): string {
  const up = String(status || '').toUpperCase();
  if (ok || up === 'CONNECTED' || up === 'TEST PASSED') {
    return 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]';
  }
  if (up.includes('UNVERIFIED') || up.includes('STANDBY')) {
    return 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E]';
  }
  if (up.includes('RATE') || up.includes('TIMEOUT')) {
    return 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B]';
  }
  return 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]';
}

export default function UniversalProviderManagerPanel({
  onJumpErrors,
}: UniversalProviderManagerPanelProps) {
  const [providers, setProviders] = useState<UniversalProviderView[]>([]);
  const [failoverLogs, setFailoverLogs] = useState<UniversalFailoverLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Add / Edit Form
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [protocol, setProtocol] = useState<UniversalProtocol>('openai');
  const [authMethod, setAuthMethod] = useState<UniversalAuthMethod>('bearer');
  const [authHeaderName, setAuthHeaderName] = useState('');
  const [authQueryParam, setAuthQueryParam] = useState('key');
  const [customHeadersText, setCustomHeadersText] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [apiVersion, setApiVersion] = useState('');
  const [timeoutMs, setTimeoutMs] = useState(30000);
  const [modelId, setModelId] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [restEndpoint, setRestEndpoint] = useState('/v1/generate');
  const [restPromptField, setRestPromptField] = useState('prompt');
  const [restSystemField, setRestSystemField] = useState('system');
  const [restModelField, setRestModelField] = useState('model');
  const [restTextPath, setRestTextPath] = useState('choices.0.text');
  const [restModelListPath, setRestModelListPath] = useState('');

  // Per-provider Model Manager drawer
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modelSearch, setModelSearch] = useState('');
  const [manualModelId, setManualModelId] = useState('');
  const [manualModelName, setManualModelName] = useState('');
  const [manualSetDefault, setManualSetDefault] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Last live test result card
  const [lastTest, setLastTest] = useState<UniversalTestSnapshot | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        providers: UniversalProviderView[];
        failoverLogs: UniversalFailoverLogEntry[];
      }>('/api/admin/universal-providers');
      setProviders(res.providers || []);
      setFailoverLogs(res.failoverLogs || []);
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : 'Failed to load providers.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setBaseUrl('');
    setApiKey('');
    setProtocol('openai');
    setAuthMethod('bearer');
    setAuthHeaderName('');
    setAuthQueryParam('key');
    setCustomHeadersText('');
    setOrganizationId('');
    setApiVersion('');
    setTimeoutMs(30000);
    setModelId('');
    setEnabled(true);
    setRestEndpoint('/v1/generate');
    setRestPromptField('prompt');
    setRestSystemField('system');
    setRestModelField('model');
    setRestTextPath('choices.0.text');
    setRestModelListPath('');
  };

  const openAdd = () => {
    resetForm();
    setShowForm(true);
    setNotice(null);
  };

  const openEdit = (p: UniversalProviderView) => {
    setEditingId(p.id);
    setName(p.name);
    setBaseUrl(p.baseUrl);
    setApiKey(''); // Never pre-fill saved secret
    setProtocol(p.protocol);
    setAuthMethod(p.authMethod);
    setAuthHeaderName(p.authHeaderName || '');
    setAuthQueryParam(p.authQueryParam || 'key');
    setCustomHeadersText(''); // Write-only for security
    setOrganizationId(p.organizationId || '');
    setApiVersion(p.apiVersion || '');
    setTimeoutMs(p.timeoutMs || 30000);
    setModelId(p.defaultModelId || '');
    setEnabled(p.enabled);
    setRestEndpoint(p.customRestConfig?.endpointPath || '/v1/generate');
    setRestPromptField(p.customRestConfig?.promptField || 'prompt');
    setRestSystemField(p.customRestConfig?.systemField || '');
    setRestModelField(p.customRestConfig?.modelField || '');
    setRestTextPath(p.customRestConfig?.textPath || 'choices.0.text');
    setRestModelListPath(p.customRestConfig?.modelListPath || '');
    setShowForm(true);
    setNotice(null);
  };

  const parseCustomHeaders = (): Record<string, string> | undefined => {
    const raw = customHeadersText.trim();
    if (!raw) return undefined;
    const out: Record<string, string> = {};
    for (const line of raw.split('\n')) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k && v) out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey('save-form');
    setNotice(null);
    try {
      const headersObj = parseCustomHeaders();
      const payload: Record<string, unknown> = {
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        protocol,
        authMethod,
        authHeaderName: authMethod === 'custom_header' ? authHeaderName.trim() : undefined,
        authQueryParam: authMethod === 'query_param' ? authQueryParam.trim() : undefined,
        organizationId: organizationId.trim() || undefined,
        apiVersion: apiVersion.trim() || undefined,
        timeoutMs: Number(timeoutMs) || 30000,
        modelId: modelId.trim(),
        enabled,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(headersObj ? { customHeaders: headersObj } : {}),
        ...(protocol === 'custom_rest'
          ? {
              customRestConfig: {
                endpointPath: restEndpoint.trim(),
                promptField: restPromptField.trim(),
                systemField: restSystemField.trim() || undefined,
                modelField: restModelField.trim() || undefined,
                textPath: restTextPath.trim(),
                modelListPath: restModelListPath.trim() || undefined,
              },
            }
          : {}),
      };

      if (editingId) {
        await apiFetch(`/api/admin/universal-providers/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice({ ok: true, text: `Updated "${name.trim()}". Active working engine was not changed.` });
      } else {
        await apiFetch('/api/admin/universal-providers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice({
          ok: true,
          text: `Added "${name.trim()}" safely as inactive. Run Test Connection & Test Generation before activating.`,
        });
      }
      setShowForm(false);
      resetForm();
      await loadAll();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to save provider.' });
    } finally {
      setBusyKey(null);
    }
  };

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestConnection = (p: UniversalProviderView) =>
    runAction(`conn:${p.id}`, async () => {
      const res = await apiFetch<{ ok: boolean; result: UniversalTestSnapshot }>(
        `/api/admin/universal-providers/${encodeURIComponent(p.id)}/test-connection`,
        { method: 'POST' }
      );
      setLastTest(res.result);
      await loadAll();
    });

  const handleTestGeneration = (p: UniversalProviderView, mid?: string) =>
    runAction(`gen:${p.id}:${mid || p.defaultModelId}`, async () => {
      const res = await apiFetch<{ ok: boolean; result: UniversalTestSnapshot }>(
        `/api/admin/universal-providers/${encodeURIComponent(p.id)}/test-generation`,
        { method: 'POST', body: JSON.stringify(mid ? { modelId: mid } : {}) }
      );
      setLastTest(res.result);
      await loadAll();
    });

  const handleDiscoverModels = (p: UniversalProviderView) =>
    runAction(`disc:${p.id}`, async () => {
      const res = await apiFetch<{ ok: boolean; count: number }>(
        `/api/admin/universal-providers/${encodeURIComponent(p.id)}/models/discover`,
        { method: 'POST' }
      );
      setNotice({ ok: true, text: `Discovered ${res.count} exact model ID(s) from ${p.name}.` });
      await loadAll();
    });

  const handleAddManualModel = (p: UniversalProviderView) =>
    runAction(`addm:${p.id}`, async () => {
      if (!manualModelId.trim()) return;
      await apiFetch(`/api/admin/universal-providers/${encodeURIComponent(p.id)}/models`, {
        method: 'POST',
        body: JSON.stringify({
          modelId: manualModelId.trim(),
          displayName: manualModelName.trim() || manualModelId.trim(),
          setDefault: manualSetDefault,
        }),
      });
      setManualModelId('');
      setManualModelName('');
      setManualSetDefault(false);
      setNotice({ ok: true, text: `Added manual model ID to ${p.name}.` });
      await loadAll();
    });

  const handleUpdateModel = (
    p: UniversalProviderView,
    mid: string,
    patch: { enabled?: boolean; isDefault?: boolean }
  ) =>
    runAction(`updm:${p.id}:${mid}`, async () => {
      await apiFetch(
        `/api/admin/universal-providers/${encodeURIComponent(p.id)}/models/${encodeURIComponent(mid)}`,
        { method: 'PATCH', body: JSON.stringify(patch) }
      );
      await loadAll();
    });

  const handleRemoveModel = (p: UniversalProviderView, mid: string) =>
    runAction(`delm:${p.id}:${mid}`, async () => {
      await apiFetch(
        `/api/admin/universal-providers/${encodeURIComponent(p.id)}/models/${encodeURIComponent(mid)}`,
        { method: 'DELETE' }
      );
      await loadAll();
    });

  const handleToggleEnabled = (p: UniversalProviderView) =>
    runAction(`tog:${p.id}`, async () => {
      await apiFetch(`/api/admin/universal-providers/${encodeURIComponent(p.id)}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ enabled: !p.enabled }),
      });
      await loadAll();
    });

  const handleActivate = (p: UniversalProviderView) =>
    runAction(`act:${p.id}`, async () => {
      await apiFetch(`/api/admin/universal-providers/${encodeURIComponent(p.id)}/activate`, {
        method: 'POST',
      });
      setNotice({ ok: true, text: `Activated "${p.name}" (${p.defaultModelId}) as active AI engine.` });
      await loadAll();
    });

  const handleDeactivate = (p: UniversalProviderView) =>
    runAction(`deact:${p.id}`, async () => {
      await apiFetch(`/api/admin/universal-providers/${encodeURIComponent(p.id)}/deactivate`, {
        method: 'POST',
      });
      setNotice({ ok: true, text: 'Returned main engine to default Google Gemini.' });
      await loadAll();
    });

  const handleDelete = (id: string) =>
    runAction(`del:${id}`, async () => {
      await apiFetch(`/api/admin/universal-providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      if (expandedId === id) setExpandedId(null);
      setNotice({ ok: true, text: 'Provider deleted.' });
      await loadAll();
    });

  return (
    <div className="space-y-4 rounded-xl border border-[#D4AF37]/40 bg-[#0D0D0D] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F5D76E]">
            <PlugZap className="h-4 w-4 text-[#D4AF37]" />
            <span>UNIVERSAL AI PROVIDER MANAGER</span>
          </div>
          <p className="mt-0.5 text-xs text-[#A6A6A6]">
            Add custom OpenAI-compatible, Responses API, Anthropic, Gemini, or safe Custom REST providers.
            Secrets stay strictly server-side (masked only). New or failed providers never replace your active engine.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onJumpErrors && (
            <button
              type="button"
              onClick={onJumpErrors}
              className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#141414] px-2.5 py-1.5 text-xs text-[#F5D76E] hover:border-[#D4AF37]/60 cursor-pointer"
            >
              <ShieldAlert className="h-3.5 w-3.5" /> View AH Errors
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#141414] px-2.5 py-1.5 text-xs text-[#E5E5E5] hover:border-[#D4AF37]/60 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#D4AF37] ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1 rounded border border-[#D4AF37] bg-[#D4AF37]/20 px-3 py-1.5 text-xs font-semibold text-[#F5D76E] hover:bg-[#D4AF37]/30 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> Add Custom Provider
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            notice.ok
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Last Real Connection / Generation Test Banner */}
      {lastTest && (
        <div className={`rounded-lg border p-3 text-xs space-y-1.5 ${badgeStyle(lastTest.ok, lastTest.status)}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
            <span className="font-semibold">
              {lastTest.kind} TEST — {lastTest.status} ({lastTest.providerName} · {lastTest.modelId || 'no model'})
            </span>
            <span>
              HTTP {lastTest.httpStatus ?? 'N/A'} · {lastTest.latencyMs}ms · {lastTest.protocol}
            </span>
          </div>
          <div className="text-[11px] opacity-90">Tested: {lastTest.testedEndpointLabel}</div>
          {lastTest.previewText && <div className="text-[11px] font-mono text-[#FFFFFF]">Response: {lastTest.previewText}</div>}
          {lastTest.errorMessage && <div className="text-[11px]">Error: {lastTest.errorMessage}</div>}
          {lastTest.romanUrduExplanation && (
            <div className="text-[11px] text-[#F5D76E]">Roman Urdu: {lastTest.romanUrduExplanation}</div>
          )}
          {lastTest.suggestedFix && (
            <div className="text-[11px] text-[#E5E5E5]">Suggested Fix: {lastTest.suggestedFix}</div>
          )}
        </div>
      )}

      {/* Add / Edit Custom Provider Form */}
      {showForm && (
        <form onSubmit={(e) => void handleSaveProvider(e)} className="rounded-lg border border-[#D4AF37]/50 bg-[#141414] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-[#F5D76E]">
              {editingId ? 'EDIT PROVIDER CONFIGURATION' : 'ADD CUSTOM AI PROVIDER'}
            </div>
            <button type="button" onClick={() => setShowForm(false)} className="text-[#A6A6A6] hover:text-white cursor-pointer">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>Provider Display Name *</span>
              <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Example AI" className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs text-white" />
            </label>
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>Base URL (HTTPS required) *</span>
              <input required value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
            </label>
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>{editingId ? 'New API Key (leave blank to keep saved)' : 'API Key (stored server-side only)'}</span>
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
            </label>
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>API Protocol</span>
              <select value={protocol} onChange={(e) => setProtocol(e.target.value as UniversalProtocol)} className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs text-white">
                {PROTOCOL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>Authentication Method</span>
              <select value={authMethod} onChange={(e) => setAuthMethod(e.target.value as UniversalAuthMethod)} className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs text-white">
                {AUTH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>Default Model ID (exact)</span>
              <input value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder="example-model-1" className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
            </label>
            {authMethod === 'custom_header' && (
              <label className="space-y-1 text-[11px] text-[#A6A6A6]">
                <span>Custom Auth Header Name</span>
                <input value={authHeaderName} onChange={(e) => setAuthHeaderName(e.target.value)} placeholder="X-Custom-Key" className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
              </label>
            )}
            {authMethod === 'query_param' && (
              <label className="space-y-1 text-[11px] text-[#A6A6A6]">
                <span>Auth Query Parameter</span>
                <input value={authQueryParam} onChange={(e) => setAuthQueryParam(e.target.value)} placeholder="key" className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
              </label>
            )}
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>Organization / Project ID (optional)</span>
              <input value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
            </label>
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>API Version (optional)</span>
              <input value={apiVersion} onChange={(e) => setApiVersion(e.target.value)} placeholder="2023-06-01" className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
            </label>
            <label className="space-y-1 text-[11px] text-[#A6A6A6]">
              <span>Request Timeout (ms)</span>
              <input type="number" min={3000} max={120000} value={timeoutMs} onChange={(e) => setTimeoutMs(Number(e.target.value))} className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
            </label>
          </div>

          <label className="block space-y-1 text-[11px] text-[#A6A6A6]">
            <span>Custom Headers (optional, one per line `Header-Name: value` — stored server-side only, never returned raw)</span>
            <textarea rows={2} value={customHeadersText} onChange={(e) => setCustomHeadersText(e.target.value)} placeholder="X-Project-Id: abc123" className="w-full rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1.5 text-xs font-mono text-white" />
          </label>

          {protocol === 'custom_rest' && (
            <div className="rounded border border-[#D4AF37]/30 bg-[#0D0D0D] p-3 space-y-2">
              <div className="text-[11px] font-semibold text-[#F5D76E]">SAFE CUSTOM REST JSON MAPPING (NO ARBITRARY JS)</div>
              <div className="grid gap-2 md:grid-cols-3">
                <input value={restEndpoint} onChange={(e) => setRestEndpoint(e.target.value)} placeholder="Endpoint path (/v1/generate)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-white" />
                <input value={restPromptField} onChange={(e) => setRestPromptField(e.target.value)} placeholder="Prompt field (prompt)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-white" />
                <input value={restTextPath} onChange={(e) => setRestTextPath(e.target.value)} placeholder="Response text path (choices.0.text)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-white" />
                <input value={restSystemField} onChange={(e) => setRestSystemField(e.target.value)} placeholder="System field (optional)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-white" />
                <input value={restModelField} onChange={(e) => setRestModelField(e.target.value)} placeholder="Model field (optional)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-white" />
                <input value={restModelListPath} onChange={(e) => setRestModelListPath(e.target.value)} placeholder="Models GET path (optional)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-white" />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-[#E5E5E5] cursor-pointer">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="accent-[#D4AF37]" />
              <span>Enabled in provider pool</span>
            </label>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setShowForm(false)} className="rounded border border-[#302719] px-3 py-1.5 text-xs text-[#A6A6A6] cursor-pointer">Cancel</button>
              <button type="submit" disabled={busyKey === 'save-form'} className="rounded border border-[#D4AF37] bg-[#D4AF37]/20 px-4 py-1.5 text-xs font-semibold text-[#F5D76E] hover:bg-[#D4AF37]/30 disabled:opacity-50 cursor-pointer">
                {busyKey === 'save-form' ? 'Saving...' : editingId ? 'Save Changes' : 'Save Provider'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Saved Providers Table / Cards */}
      <div className="space-y-2.5">
        {providers.length === 0 ? (
          <div className="rounded border border-[#302719] bg-[#141414] p-4 text-xs text-[#A6A6A6]">
            No custom providers configured yet. Click &ldquo;Add Custom Provider&rdquo; to connect an external AI API.
          </div>
        ) : (
          providers.map((p) => {
            const expanded = expandedId === p.id;
            const q = modelSearch.trim().toLowerCase();
            const filteredModels = (p.models || []).filter(
              (m) => !q || m.id.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q)
            );
            return (
              <div key={p.id} className="rounded-lg border border-[#302719] bg-[#141414] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white">{p.name}</span>
                      <span className="rounded border border-[#302719] bg-[#0D0D0D] px-1.5 py-0.5 text-[10px] font-mono text-[#F5D76E] uppercase">
                        {p.protocol}
                      </span>
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-mono ${badgeStyle(p.lastConnectionTest?.ok, p.connectionStatus)}`}>
                        {p.connectionStatus}
                      </span>
                      {p.active && (
                        <span className="rounded border border-[#D4AF37] bg-[#D4AF37]/20 px-1.5 py-0.5 text-[10px] font-mono text-[#F5D76E]">
                          ACTIVE ENGINE
                        </span>
                      )}
                      {!p.enabled && (
                        <span className="rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 px-1.5 py-0.5 text-[10px] font-mono text-[#FF4D5A]">
                          DISABLED
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-[#A6A6A6] break-all">
                      {p.baseUrl} · Key: {p.keyMasked} · Models: {p.savedModelCount} · Default: <span className="text-[#FFFFFF]">{p.defaultModelId || '(none)'}</span>
                      {p.lastLatencyMs ? ` · ${p.lastLatencyMs}ms` : ''}
                      {p.customHeaderKeys.length > 0 ? ` · Headers: [${p.customHeaderKeys.join(', ')}]` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={() => void handleTestConnection(p)} disabled={busyKey === `conn:${p.id}`} className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1 text-[11px] text-[#E5E5E5] hover:border-[#D4AF37]/60 cursor-pointer">
                      <PlugZap className="h-3 w-3 text-[#D4AF37]" /> Test Conn
                    </button>
                    <button type="button" onClick={() => void handleTestGeneration(p)} disabled={busyKey?.startsWith(`gen:${p.id}:`)} className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1 text-[11px] text-[#E5E5E5] hover:border-[#00D68F]/60 cursor-pointer">
                      <Play className="h-3 w-3 text-[#00D68F]" /> Test Gen
                    </button>
                    <button type="button" onClick={() => setExpandedId(expanded ? null : p.id)} className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1 text-[11px] text-[#F5D76E] hover:border-[#D4AF37]/60 cursor-pointer">
                      <Cpu className="h-3 w-3" /> Models ({p.savedModelCount})
                    </button>
                    <button type="button" onClick={() => openEdit(p)} className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1 text-[11px] text-[#E5E5E5] hover:border-[#D4AF37]/60 cursor-pointer">
                      <Edit3 className="h-3 w-3" /> Edit
                    </button>
                    <button type="button" onClick={() => void handleToggleEnabled(p)} className="inline-flex items-center gap-1 rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1 text-[11px] text-[#E5E5E5] cursor-pointer">
                      <Power className="h-3 w-3 text-[#D4AF37]" /> {p.enabled ? 'Disable' : 'Enable'}
                    </button>
                    {p.active ? (
                      <button type="button" onClick={() => void handleDeactivate(p)} className="rounded border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-2 py-1 text-[11px] text-[#F59E0B] cursor-pointer">Deactivate</button>
                    ) : (
                      <button type="button" onClick={() => void handleActivate(p)} className="rounded border border-[#00D68F]/50 bg-[#00D68F]/10 px-2 py-1 text-[11px] text-[#00D68F] cursor-pointer">Activate</button>
                    )}
                    {confirmDeleteId === p.id ? (
                      <span className="inline-flex items-center gap-1">
                        <button type="button" onClick={() => void handleDelete(p.id)} className="rounded border border-[#FF4D5A] bg-[#FF4D5A]/20 px-2 py-1 text-[11px] text-[#FF4D5A] cursor-pointer">Confirm</button>
                        <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded border border-[#302719] px-2 py-1 text-[11px] text-[#A6A6A6] cursor-pointer">Cancel</button>
                      </span>
                    ) : (
                      <button type="button" onClick={() => setConfirmDeleteId(p.id)} className="rounded border border-[#302719] bg-[#0D0D0D] px-2 py-1 text-[11px] text-[#FF4D5A] hover:border-[#FF4D5A]/60 cursor-pointer">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Expandable Model Manager */}
                {expanded && (
                  <div className="rounded border border-[#302719] bg-[#0D0D0D] p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold text-[#F5D76E]">MODEL MANAGER — {p.name}</div>
                      <button type="button" onClick={() => void handleDiscoverModels(p)} disabled={busyKey === `disc:${p.id}`} className="inline-flex items-center gap-1 rounded border border-[#D4AF37]/60 bg-[#D4AF37]/10 px-2.5 py-1 text-[11px] text-[#F5D76E] cursor-pointer">
                        <RefreshCw className={`h-3 w-3 ${busyKey === `disc:${p.id}` ? 'animate-spin' : ''}`} /> Refresh / Discover Models
                      </button>
                    </div>

                    <div className="grid gap-2 md:grid-cols-4">
                      <input value={manualModelId} onChange={(e) => setManualModelId(e.target.value)} placeholder="Manual Model ID (exact)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs font-mono text-white" />
                      <input value={manualModelName} onChange={(e) => setManualModelName(e.target.value)} placeholder="Display name (optional)" className="rounded border border-[#302719] bg-[#141414] px-2 py-1 text-xs text-white" />
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[#A6A6A6] cursor-pointer">
                        <input type="checkbox" checked={manualSetDefault} onChange={(e) => setManualSetDefault(e.target.checked)} className="accent-[#D4AF37]" />
                        Set as default
                      </label>
                      <button type="button" onClick={() => void handleAddManualModel(p)} disabled={!manualModelId.trim()} className="rounded border border-[#00D68F]/50 bg-[#00D68F]/10 px-3 py-1 text-xs font-semibold text-[#00D68F] disabled:opacity-40 cursor-pointer">
                        + Add Model Manually
                      </button>
                    </div>

                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-[#A6A6A6] absolute left-2.5 top-2" />
                      <input value={modelSearch} onChange={(e) => setModelSearch(e.target.value)} placeholder="Search saved or discovered models..." className="w-full rounded border border-[#302719] bg-[#141414] pl-8 pr-2 py-1.5 text-xs text-white" />
                    </div>

                    <div className="max-h-60 overflow-y-auto space-y-1">
                      {filteredModels.map((m) => (
                        <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#302719]/70 bg-[#141414] px-2.5 py-1.5 text-[11px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-white truncate">{m.id}</span>
                            <span className="text-[10px] text-[#A6A6A6]">{m.source}</span>
                            {m.isDefault && <span className="inline-flex items-center gap-0.5 text-[10px] text-[#F5D76E]"><Star className="h-3 w-3" /> Default</span>}
                            {!m.enabled && <span className="inline-flex items-center gap-0.5 text-[10px] text-[#FF4D5A]"><XCircle className="h-3 w-3" /> Disabled</span>}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button type="button" onClick={() => void handleTestGeneration(p, m.id)} className="rounded border border-[#302719] px-1.5 py-0.5 text-[10px] text-[#00D68F] cursor-pointer">Test</button>
                            {!m.isDefault && (
                              <button type="button" onClick={() => void handleUpdateModel(p, m.id, { isDefault: true })} className="rounded border border-[#302719] px-1.5 py-0.5 text-[10px] text-[#F5D76E] cursor-pointer">Default</button>
                            )}
                            <button type="button" onClick={() => void handleUpdateModel(p, m.id, { enabled: !m.enabled })} className="rounded border border-[#302719] px-1.5 py-0.5 text-[10px] text-[#E5E5E5] cursor-pointer">
                              {m.enabled ? 'Disable' : 'Enable'}
                            </button>
                            <button type="button" onClick={() => void handleRemoveModel(p, m.id)} className="rounded border border-[#302719] px-1.5 py-0.5 text-[10px] text-[#FF4D5A] cursor-pointer">Remove</button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {p.providerType === 'xkiro' && (
                      <XkiroUsageMonitor providerId={p.id} />
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Failover Audit Log */}
      {failoverLogs.length > 0 && (
        <div className="rounded border border-[#302719] bg-[#141414] p-3 space-y-1.5">
          <div className="text-[11px] font-semibold text-[#F5D76E]">RECENT PROVIDER FAILOVER EVENTS</div>
          {failoverLogs.slice(0, 5).map((f) => (
            <div key={f.id} className="text-[11px] font-mono text-[#A6A6A6]">
              {f.timestamp} · [{f.featureId}] {f.originalProvider}/{f.originalModel} → {f.backupProvider}/{f.backupModel} ({f.backupSucceeded ? 'OK' : 'FAILED'}): {f.failureReason}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
