import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
  Trash2,
  Wifi,
  WifiOff,
  XCircle,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  DiscoveredAiModel,
  OllamaDetectionSnapshot,
  OllamaDetectionStatus,
  ProviderPriorityConfig,
} from '../../types/trading';

function getDetectionBadgeCls(status?: OllamaDetectionStatus): string {
  switch (status) {
    case 'LOCAL OLLAMA CONNECTED':
    case 'REMOTE OLLAMA CONNECTED':
      return 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]';
    case 'CLOUD PROVIDER ACTIVE':
      return 'border-[#3B82F6]/50 bg-[#3B82F6]/15 text-[#93C5FD]';
    case 'MODEL NOT INSTALLED':
      return 'border-[#F59E0B]/50 bg-[#F59E0B]/15 text-[#FBBF24]';
    default:
      return 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]';
  }
}

export type OllamaConnectionType = 'local' | 'remote' | 'cloud';

export type OllamaStatus =
  | 'CONNECTED'
  | 'MODEL_DISCOVERED'
  | 'GENERATION_SUCCESS'
  | 'CONNECTION_ERROR'
  | 'GENERATION_ERROR'
  | 'DISCONNECTED'
  | 'ERROR'
  | 'UNVERIFIED';

export type OllamaConnectionStatus = 'CONNECTED' | 'MODEL_DISCOVERED' | 'CONNECTION_ERROR' | 'UNVERIFIED';
export type OllamaGenerationStatus = 'GENERATION_SUCCESS' | 'GENERATION_ERROR' | 'NOT_TESTED';

export interface OllamaProfile {
  id: string;
  name: string;
  connectionType: OllamaConnectionType;
  baseUrl: string;
  apiFormat: 'openai' | 'native';
  authType: 'none' | 'bearer' | 'custom_header';
  apiKey?: string;
  customHeaderName?: string;
  customHeaderValue?: string;
  timeoutMs: number;
  assignedModel: string;
  availableModels: DiscoveredAiModel[];
  status: OllamaStatus;
  connectionStatus?: OllamaConnectionStatus;
  generationStatus?: OllamaGenerationStatus;
  serverVersion?: string | null;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  latencyMs: number | null;
  httpStatus: number | null;
  active: boolean;
  isDefault?: boolean;
  createdAt: string;
  updatedAt: string;
}

interface InspectedModelInfo {
  model: string;
  details?: Record<string, unknown>;
  parameters?: string;
  capabilities?: string[];
  latencyMs?: number;
}

function getOllamaStatusTone(status?: string): { text: string; badge: string; ok: boolean } {
  if (status === 'GENERATION_SUCCESS' || status === 'MODEL_DISCOVERED' || status === 'CONNECTED') {
    return {
      text: 'text-[#00D68F]',
      badge: 'border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F]',
      ok: true,
    };
  }
  if (status === 'CONNECTION_ERROR' || status === 'GENERATION_ERROR' || status === 'ERROR' || status === 'DISCONNECTED') {
    return {
      text: 'text-[#FF4D5A]',
      badge: 'border-[#FF4D5A]/40 bg-[#1F0B0D] text-[#FF4D5A]',
      ok: false,
    };
  }
  return {
    text: 'text-[#A6A6A6]',
    badge: 'border-[#302719] bg-[#141414] text-[#A6A6A6]',
    ok: false,
  };
}

export interface OllamaCatalogItem {
  name: string;
  tag: string;
  parameterSize: string;
  downloadSizeGb: number;
  minRamGb: number;
  description: string;
  tags: string[];
  recommendedHardware: string;
  supportsVision: boolean;
  supportsTools: boolean;
  supportsCoding: boolean;
  supportsReasoning: boolean;
}

export interface OllamaDownloadJob {
  jobId: string;
  profileId: string;
  modelName: string;
  status: 'QUEUED' | 'DOWNLOADING' | 'EXTRACTING' | 'INSTALLED' | 'DOWNLOAD_FAILED' | 'CANCELLED';
  progressPercent: number;
  completedBytes: number;
  totalBytes: number;
  digest: string | null;
  stageMessage: string;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface OllamaTelemetrySnapshot {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  averageLatencyMs: number;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  activeRequests: number;
  queuedRequests: number;
  installedModelsCount: number;
  serverOnline: boolean;
  profiles: Array<{
    id: string;
    name: string;
    baseUrl: string;
    connectionType: OllamaConnectionType;
    status: string;
    connectionStatus?: OllamaConnectionStatus;
    generationStatus?: OllamaGenerationStatus;
    serverVersion?: string | null;
    modelCount: number;
    assignedModel: string;
    latencyMs: number | null;
  }>;
}

interface AdminOllamaManagerProps {
  onJumpModule?: (moduleId: string) => void;
}

export default function AdminOllamaManager({ onJumpModule }: AdminOllamaManagerProps) {
  const [activeTab, setActiveTab] = useState<'PROFILES' | 'LIBRARY' | 'MODELS' | 'MONITOR'>('PROFILES');
  const [profiles, setProfiles] = useState<OllamaProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [library, setLibrary] = useState<OllamaCatalogItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [telemetry, setTelemetry] = useState<OllamaTelemetrySnapshot | null>(null);
  const [downloadJobs, setDownloadJobs] = useState<OllamaDownloadJob[]>([]);

  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [detection, setDetection] = useState<OllamaDetectionSnapshot | null>(null);
  const [providerPriority, setProviderPriority] = useState<ProviderPriorityConfig | null>(null);
  const [verifyingDetection, setVerifyingDetection] = useState(false);
  const [updatingMode, setUpdatingMode] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<
    | { type: 'delete-profile'; id: string; name: string }
    | { type: 'delete-model'; profileId: string; modelName: string }
    | null
  >(null);

  // Profile Form state (Local PC stays strictly 100% keyless; Remote allows optional HTTPS companion token)
  const [isEditing, setIsEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState<OllamaConnectionType>('local');
  const [formBaseUrl, setFormBaseUrl] = useState('http://127.0.0.1:11434');
  const [formAuthType, setFormAuthType] = useState<'none' | 'bearer' | 'custom_header'>('none');
  const [formRemoteToken, setFormRemoteToken] = useState('');
  const [formCustomHeaderName, setFormCustomHeaderName] = useState('X-Ollama-Token');
  const [formTimeoutMs, setFormTimeoutMs] = useState(30_000);
  const [formAssignedModel, setFormAssignedModel] = useState('');
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [inspectedModel, setInspectedModel] = useState<InspectedModelInfo | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [profRes, libRes, telemRes, jobsRes] = await Promise.all([
        apiFetch<{ ok: boolean; profiles: OllamaProfile[]; providerPriority?: ProviderPriorityConfig }>('/api/admin/ollama/profiles'),
        apiFetch<{ ok: boolean; models: OllamaCatalogItem[] }>('/api/admin/ollama/library'),
        apiFetch<{
          ok: boolean;
          detection?: OllamaDetectionSnapshot | null;
          providerPriority?: ProviderPriorityConfig;
        } & OllamaTelemetrySnapshot>('/api/admin/ollama/telemetry'),
        apiFetch<{ ok: boolean; jobs: OllamaDownloadJob[] }>('/api/admin/ollama/models/jobs').catch(() => ({ ok: true, jobs: [] })),
      ]);

      const profList = profRes.profiles || [];
      setProfiles(profList);
      if (profList.length > 0 && !selectedProfileId) {
        setSelectedProfileId(profList[0].id);
      }
      setLibrary(libRes.models || []);
      setTelemetry(telemRes);
      if (telemRes.detection) setDetection(telemRes.detection);
      if (telemRes.providerPriority || profRes.providerPriority) {
        setProviderPriority(telemRes.providerPriority || profRes.providerPriority || null);
      }
      setDownloadJobs(jobsRes.jobs || []);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to load Ollama data.');
    } finally {
      setLoading(false);
    }
  }, [selectedProfileId]);

  useEffect(() => {
    void loadData();
    const interval = setInterval(() => {
      void loadData();
    }, 10_000);
    return () => clearInterval(interval);
  }, [loadData]);

  const handleVerifyDetection = async (verifyGeneration = true) => {
    setVerifyingDetection(true);
    setActionError(null);
    try {
      const qs = new URLSearchParams();
      if (selectedProfileId) qs.set('profileId', selectedProfileId);
      if (verifyGeneration) qs.set('verifyGeneration', 'true');
      const res = await apiFetch<{
        ok: boolean;
        detection: OllamaDetectionSnapshot;
        providerPriority: ProviderPriorityConfig;
      }>(`/api/admin/ollama/detect?${qs.toString()}`);
      setDetection(res.detection);
      setProviderPriority(res.providerPriority);
      setActionSuccess(`Environment detection updated: ${res.detection.status} — ${res.detection.detailMessage}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to run environment detection.');
    } finally {
      setVerifyingDetection(false);
    }
  };

  const handleUpdateMode = async (patch: { ollamaExecutionMode?: 'auto' | 'local_pc' | 'cloud'; localFirst?: boolean }) => {
    setUpdatingMode(true);
    setActionError(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        providerPriority: ProviderPriorityConfig;
        detection: OllamaDetectionSnapshot;
      }>('/api/admin/ollama/mode', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      setProviderPriority(res.providerPriority);
      setDetection(res.detection);
      setActionSuccess(`Updated Ollama routing mode (${res.detection.status}).`);
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update execution mode.');
    } finally {
      setUpdatingMode(false);
    }
  };

  const handleOpenNewProfile = () => {
    setIsEditing(true);
    setEditingId(null);
    setFormName('Ollama Local AI');
    setFormType('local');
    setFormBaseUrl('http://127.0.0.1:11434');
    setFormAuthType('none');
    setFormRemoteToken('');
    setFormCustomHeaderName('X-Ollama-Token');
    setFormTimeoutMs(30_000);
    setFormAssignedModel('');
  };

  const handleEditProfile = (p: OllamaProfile) => {
    setIsEditing(true);
    setEditingId(p.id);
    setFormName(p.name);
    setFormType(p.connectionType === 'remote' ? 'remote' : 'local');
    setFormBaseUrl(p.baseUrl);
    setFormAuthType(p.connectionType === 'remote' ? (p.authType || 'none') : 'none');
    setFormRemoteToken('');
    setFormCustomHeaderName(p.customHeaderName || 'X-Ollama-Token');
    setFormTimeoutMs(p.timeoutMs || 30_000);
    setFormAssignedModel(p.assignedModel || '');
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setActionSuccess(null);
    try {
      const isRemote = formType === 'remote';
      const payload: Record<string, unknown> = {
        id: editingId || undefined,
        name: formName.trim(),
        connectionType: isRemote ? 'remote' : 'local',
        baseUrl: formBaseUrl.trim(),
        apiFormat: 'native',
        authType: isRemote ? formAuthType : 'none',
        timeoutMs: formTimeoutMs,
        assignedModel: formAssignedModel.trim(),
      };
      if (isRemote && formAuthType === 'bearer' && formRemoteToken.trim()) {
        payload.apiKey = formRemoteToken.trim();
      } else if (isRemote && formAuthType === 'custom_header') {
        payload.customHeaderName = formCustomHeaderName.trim() || 'X-Ollama-Token';
        if (formRemoteToken.trim()) {
          payload.customHeaderValue = formRemoteToken.trim();
        }
      }
      const res = await apiFetch<{ ok: boolean; profile: OllamaProfile }>('/api/admin/ollama/profiles', {
        method: editingId ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        setActionSuccess(`Profile "${res.profile.name}" saved successfully.`);
        setIsEditing(false);
        setFormRemoteToken('');
        await loadData();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save profile.');
    }
  };

  const executeConfirmDeleteProfile = async (id: string, name: string) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      await apiFetch(`/api/admin/ollama/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setPendingConfirm(null);
      setActionSuccess(`Profile "${name}" removed.`);
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete profile.');
    }
  };

  const handleCheckServer = async (id: string) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        online: boolean;
        version: string | null;
        installedModelsCount: number;
        latencyMs: number;
        errorMessage?: string;
      }>(`/api/admin/ollama/profiles/${encodeURIComponent(id)}/check`, { method: 'POST' });
      setServerVersion(res.version || null);
      if (res.online) {
        setActionSuccess(
          `Ollama server is ONLINE${res.version ? ` (v${res.version})` : ''} — ${res.installedModelsCount} installed model(s) found (${res.latencyMs}ms).`
        );
      } else {
        setActionError(res.errorMessage || 'Ollama server is offline or unreachable.');
      }
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Ollama server check failed.');
    }
  };

  const handleDiscoverModels = async (id: string) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{ ok: boolean; models: DiscoveredAiModel[]; errorMessage?: string }>(
        `/api/admin/ollama/profiles/${encodeURIComponent(id)}/discover`,
        { method: 'POST' }
      );
      if (res.ok) {
        setActionSuccess(`Refreshed: ${res.models.length} installed model(s) discovered from /api/tags.`);
      } else {
        setActionError(res.errorMessage || 'Model discovery failed.');
      }
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Discovery request failed.');
    }
  };

  const handleTestGeneration = async (id: string) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{ ok: boolean; latencyMs: number; model: string; reply: string; message: string; errorMessage?: string }>(
        `/api/admin/ollama/profiles/${encodeURIComponent(id)}/test`,
        { method: 'POST' }
      );
      if (res.ok) {
        setActionSuccess(`Live generation passed on model "${res.model}" (${res.latencyMs}ms): "${res.reply}"`);
      } else {
        setActionError(res.errorMessage || res.message || 'Generation test failed.');
      }
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Test request failed.');
    }
  };

  const handleInspectModel = async (profileId: string, modelName: string) => {
    setActionError(null);
    setInspectLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        model: string;
        details?: Record<string, unknown>;
        parameters?: string;
        capabilities?: string[];
        latencyMs?: number;
        errorMessage?: string;
      }>(`/api/admin/ollama/profiles/${encodeURIComponent(profileId)}/show`, {
        method: 'POST',
        body: JSON.stringify({ model: modelName }),
      });
      if (res.ok) {
        setInspectedModel({
          model: res.model,
          details: res.details,
          parameters: res.parameters,
          capabilities: res.capabilities,
          latencyMs: res.latencyMs,
        });
      } else {
        setActionError(res.errorMessage || `Failed to inspect model "${modelName}".`);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Failed to inspect model "${modelName}".`);
    } finally {
      setInspectLoading(false);
    }
  };

  const handlePullModel = async (modelName: string) => {
    if (!selectedProfileId) {
      setActionError('Please select an active Ollama connection profile to pull into.');
      return;
    }
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{ ok: boolean; jobId: string; message: string }>(
        '/api/admin/ollama/models/pull',
        {
          method: 'POST',
          body: JSON.stringify({ profileId: selectedProfileId, modelName }),
        }
      );
      if (res.ok) {
        setActionSuccess(res.message);
        await loadData();
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to start model download.');
    }
  };

  const handleCancelDownload = async (jobId: string) => {
    try {
      await apiFetch(`/api/admin/ollama/models/pull/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
      setActionSuccess('Download cancelled.');
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to cancel download.');
    }
  };

  const executeConfirmDeleteInstalledModel = async (profileId: string, modelName: string) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        `/api/admin/ollama/profiles/${encodeURIComponent(profileId)}/models/${encodeURIComponent(modelName)}`,
        { method: 'DELETE' }
      );
      setPendingConfirm(null);
      if (res.ok) {
        setActionSuccess(res.message);
        await loadData();
      } else {
        setActionError(res.message);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete model.');
    }
  };

  const selectedProfile = profiles.find((p) => p.id === selectedProfileId) || profiles[0];

  const filteredLibrary = library.filter((item) => {
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      if (!item.name.toLowerCase().includes(q) && !item.description.toLowerCase().includes(q)) {
        return false;
      }
    }
    if (selectedTag && !item.tags.includes(selectedTag)) {
      return false;
    }
    return true;
  });

  const allTags = Array.from(new Set(library.flatMap((item) => item.tags)));

  return (
    <div className="space-y-6">
      {/* Top Banner Header */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center text-[#F5D76E]">
              <Server className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold text-[#F5F5F5] flex items-center gap-2">
                <span>Ollama AI Provider &amp; Model Manager</span>
                <span className="px-2 py-0.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F] text-[10px] font-mono">
                  100% FREE LOCAL INFERENCE
                </span>
              </h1>
              <p className="text-xs text-[#A6A6A6]">
                Multi-Connection Ollama Manager · Local, Remote &amp; Cloud · Dynamic Model Discovery · Official Library Pulls · Zero API Token Fees
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 font-mono text-xs">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#D4AF37]' : ''}`} />
              <span>Refresh</span>
            </button>
            {onJumpModule && (
              <button
                type="button"
                onClick={() => onJumpModule('ai_selections')}
                className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Assign to Agents</span>
              </button>
            )}
          </div>
        </div>

        {/* Global Feedback Banners */}
        {actionError && (
          <div className="p-3 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A] text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{actionError}</span>
            </div>
            <button type="button" onClick={() => setActionError(null)} className="text-[#FF4D5A] text-xs hover:underline">
              Dismiss
            </button>
          </div>
        )}

        {actionSuccess && (
          <div className="p-3 rounded border border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F] text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{actionSuccess}</span>
            </div>
            <button type="button" onClick={() => setActionSuccess(null)} className="text-[#00D68F] text-xs hover:underline">
              Dismiss
            </button>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-t border-[#302719] pt-3 text-xs font-mono">
          <button
            type="button"
            onClick={() => { setActiveTab('PROFILES'); setIsEditing(false); }}
            className={`px-3 py-1.5 rounded border transition-colors cursor-pointer ${
              activeTab === 'PROFILES'
                ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
            }`}
          >
            Connection Profiles ({profiles.length})
          </button>
          <button
            type="button"
            onClick={() => { setActiveTab('LIBRARY'); setIsEditing(false); }}
            className={`px-3 py-1.5 rounded border transition-colors cursor-pointer ${
              activeTab === 'LIBRARY'
                ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
            }`}
          >
            Ollama Model Library ({library.length})
          </button>
          <button
            type="button"
            onClick={() => { setActiveTab('MODELS'); setIsEditing(false); }}
            className={`px-3 py-1.5 rounded border transition-colors cursor-pointer ${
              activeTab === 'MODELS'
                ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
            }`}
          >
            Installed Models ({selectedProfile?.availableModels.length || 0})
          </button>
          <button
            type="button"
            onClick={() => { setActiveTab('MONITOR'); setIsEditing(false); }}
            className={`px-3 py-1.5 rounded border transition-colors cursor-pointer ${
              activeTab === 'MONITOR'
                ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
            }`}
          >
            Central Health Monitor
          </button>
        </div>
      </div>

      {/* Automatic Local & Cloud Environment Detection Status */}
      {detection && (
        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-3 font-mono text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`px-2.5 py-1 rounded border text-[11px] font-bold ${getDetectionBadgeCls(detection.status)}`}>
                {detection.status}
              </span>
              <span className="px-2 py-0.5 rounded border border-[#302719] bg-[#141414] text-[10px] text-[#F5D76E]">
                ENV: {detection.environment}
              </span>
              <span className="px-2 py-0.5 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-[10px] text-[#00D68F]">
                AUTO-PULL BLOCKED: ON (Manual Pull Only)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={providerPriority?.ollamaExecutionMode || 'auto'}
                disabled={updatingMode}
                onChange={(e) => void handleUpdateMode({ ollamaExecutionMode: e.target.value as 'auto' | 'local_pc' | 'cloud' })}
                className="h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[11px] text-[#F5D76E]"
                aria-label="Ollama Environment Detection Mode"
              >
                <option value="auto">Mode: Auto Detect</option>
                <option value="local_pc">Mode: Force Local PC</option>
                <option value="cloud">Mode: Force Cloud Deployment</option>
              </select>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-[#E5E5E5] cursor-pointer px-2 py-1 rounded border border-[#302719] bg-[#050505]">
                <input
                  type="checkbox"
                  checked={providerPriority?.localFirst ?? true}
                  disabled={updatingMode}
                  onChange={(e) => void handleUpdateMode({ localFirst: e.target.checked })}
                  className="accent-[#D4AF37]"
                />
                <span>Local First</span>
              </label>
              <button
                type="button"
                disabled={verifyingDetection}
                onClick={() => void handleVerifyDetection(true)}
                className="h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#14120D] hover:border-[#D4AF37] text-[#F5D76E] text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Zap className="w-3 h-3" />
                <span>{verifyingDetection ? 'Verifying...' : 'Verify Env & Generation'}</span>
              </button>
            </div>
          </div>

          <div className="text-[11px] text-[#E5E5E5] font-sans">{detection.detailMessage}</div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[10px]">
            <div className="p-2 rounded bg-[#050505] border border-[#302719]">
              <div className="text-[#8E8E8E]">ENDPOINT / VERSION</div>
              <div className="text-[#F5F5F5] truncate">
                {detection.endpointUrl || '—'}{detection.serverVersion ? ` (v${detection.serverVersion})` : ''}
              </div>
            </div>
            <div className="p-2 rounded bg-[#050505] border border-[#302719]">
              <div className="text-[#8E8E8E]">SELECTED MODEL / INSTALLED</div>
              <div className={detection.selectedModelInstalled ? 'text-[#00D68F]' : 'text-[#FBBF24]'}>
                {detection.selectedModel || 'None'} ({detection.installedModels.length} found)
              </div>
            </div>
            <div className="p-2 rounded bg-[#050505] border border-[#302719]">
              <div className="text-[#8E8E8E]">CLOUD FALLBACK READY</div>
              <div className={detection.cloudFallbackAvailable ? 'text-[#93C5FD]' : 'text-[#A6A6A6]'}>
                {detection.activeCloudProviderName || 'None Configured'}
              </div>
            </div>
            <div className="p-2 rounded bg-[#050505] border border-[#302719]">
              <div className="text-[#8E8E8E]">LAST ACTUAL ENGINE USED</div>
              <div className="text-[#F5D76E] truncate">
                {detection.activeProviderUsed
                  ? `${detection.activeProviderUsed} · ${detection.activeModelUsed || ''}`
                  : 'No execution yet'}
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingConfirm && (
        <div className="rounded-lg border border-[#F59E0B]/60 bg-[#F59E0B]/10 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
          <div className="flex items-center gap-2 text-[#FBBF24]">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {pendingConfirm.type === 'delete-profile'
                ? `Confirm removing Ollama connection profile "${pendingConfirm.name}"?`
                : `Confirm deleting installed model "${pendingConfirm.modelName}" from connected Ollama server?`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPendingConfirm(null)}
              className="h-7 px-3 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (pendingConfirm.type === 'delete-profile') {
                  void executeConfirmDeleteProfile(pendingConfirm.id, pendingConfirm.name);
                } else {
                  void executeConfirmDeleteInstalledModel(pendingConfirm.profileId, pendingConfirm.modelName);
                }
              }}
              className="h-7 px-3 rounded bg-[#FF4D5A] text-[#050505] font-bold cursor-pointer"
            >
              Confirm Delete
            </button>
          </div>
        </div>
      )}

      {/* ================= TAB 1: CONNECTION PROFILES ================= */}
      {activeTab === 'PROFILES' && (
        <div className="space-y-4">
          {/* Live Status Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
            {(() => {
              const connState = selectedProfile?.connectionStatus || selectedProfile?.status || 'UNVERIFIED';
              const genState = selectedProfile?.generationStatus || 'NOT_TESTED';
              const connTone = getOllamaStatusTone(connState);
              const genTone = getOllamaStatusTone(genState);
              const ver = serverVersion || selectedProfile?.serverVersion || null;
              return (
                <>
                  <div className="p-3 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
                    <div className="text-[10px] text-[#A6A6A6]">CONNECTION STATUS</div>
                    <div className={`text-sm font-bold flex items-center gap-1.5 ${connTone.text}`}>
                      {connTone.ok ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                      <span>{connState}</span>
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
                    <div className="text-[10px] text-[#A6A6A6]">GENERATION TEST</div>
                    <div className={`text-sm font-bold flex items-center gap-1.5 ${genTone.text}`}>
                      {genState === 'GENERATION_SUCCESS' ? <CheckCircle2 className="w-3.5 h-3.5" /> : genState === 'GENERATION_ERROR' ? <XCircle className="w-3.5 h-3.5" /> : <Zap className="w-3.5 h-3.5" />}
                      <span>{genState}</span>
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
                    <div className="text-[10px] text-[#A6A6A6]">INSTALLED MODEL COUNT</div>
                    <div className="text-sm font-bold text-[#F5D76E]">
                      {selectedProfile?.availableModels.length ?? 0}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
                    <div className="text-[10px] text-[#A6A6A6]">SERVER VERSION</div>
                    <div className="text-sm font-bold text-[#E5E5E5]">
                      {ver ? `v${ver}` : '—'}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-[#F5D76E]">
              OLLAMA LOCAL AI CONNECTION PROFILES
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {selectedProfile && (
                <button
                  type="button"
                  onClick={() => void handleCheckServer(selectedProfile.id)}
                  className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5 text-[#00D68F]" />
                  <span>Check Ollama Server</span>
                </button>
              )}
              {!isEditing && (
                <button
                  type="button"
                  onClick={handleOpenNewProfile}
                  className="h-8 px-3 rounded border border-[#D4AF37]/50 bg-[#14120D] hover:border-[#D4AF37] text-[#F5D76E] text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Ollama Connection</span>
                </button>
              )}
            </div>
          </div>

          {isEditing && (
            <form onSubmit={handleSaveProfile} className="rounded-lg border border-[#D4AF37]/50 bg-[#0D0D0D] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-[#302719] pb-3">
                <span className="font-display text-sm font-bold text-[#F5D76E]">
                  {editingId ? 'Edit Ollama Profile' : 'New Ollama Connection Profile'}
                </span>
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="text-xs font-mono text-[#A6A6A6] hover:text-[#F5F5F5]"
                >
                  Cancel
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono">
                <div>
                  <label className="block text-[#A6A6A6] mb-1">Provider *</label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="Ollama Local AI"
                    className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>

                <div>
                  <label className="block text-[#A6A6A6] mb-1">Connection Type *</label>
                  <select
                    value={formType}
                    onChange={(e) => {
                      const next = e.target.value as OllamaConnectionType;
                      setFormType(next);
                      if (next === 'local') {
                        setFormAuthType('none');
                        setFormRemoteToken('');
                        if (!formBaseUrl || formBaseUrl.startsWith('https://')) {
                          setFormBaseUrl('http://127.0.0.1:11434');
                        }
                      }
                    }}
                    className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                  >
                    <option value="local">Local PC (Windows · Keyless http://127.0.0.1:11434)</option>
                    <option value="remote">Remote Companion Tunnel (HTTPS / Cloudflare / Tailscale)</option>
                  </select>
                </div>

                <div className={formType === 'remote' ? '' : 'md:col-span-2'}>
                  <label className="block text-[#A6A6A6] mb-1">Server URL *</label>
                  <input
                    type="text"
                    required
                    value={formBaseUrl}
                    onChange={(e) => setFormBaseUrl(e.target.value)}
                    placeholder={formType === 'remote' ? 'https://ollama.yourdomain.com' : 'http://127.0.0.1:11434'}
                    className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] font-mono focus:outline-none focus:border-[#D4AF37]"
                  />
                  <span className="text-[10px] text-[#A6A6A6] mt-0.5 block">
                    {formType === 'local'
                      ? 'Runs 100% keyless via native /api/tags, /api/chat & /api/show on your local computer.'
                      : 'Connects from cloud deployments to your PC Ollama via a secure HTTPS companion tunnel.'}
                  </span>
                </div>

                {formType === 'remote' && (
                  <>
                    <div>
                      <label className="block text-[#A6A6A6] mb-1">Remote Tunnel Auth (Optional)</label>
                      <select
                        value={formAuthType}
                        onChange={(e) => setFormAuthType(e.target.value as 'none' | 'bearer' | 'custom_header')}
                        className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                      >
                        <option value="none">No Tunnel Token</option>
                        <option value="bearer">Bearer Token (Authorization Header)</option>
                        <option value="custom_header">Custom Companion Header</option>
                      </select>
                    </div>
                    {formAuthType !== 'none' && (
                      <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-3">
                        {formAuthType === 'custom_header' && (
                          <div>
                            <label className="block text-[#A6A6A6] mb-1">Header Name</label>
                            <input
                              type="text"
                              value={formCustomHeaderName}
                              onChange={(e) => setFormCustomHeaderName(e.target.value)}
                              placeholder="X-Ollama-Token"
                              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                            />
                          </div>
                        )}
                        <div className={formAuthType === 'bearer' ? 'md:col-span-2' : ''}>
                          <label className="block text-[#A6A6A6] mb-1">
                            Remote Tunnel Secret {editingId ? '(leave blank to keep saved token)' : ''}
                          </label>
                          <input
                            type="password"
                            autoComplete="new-password"
                            value={formRemoteToken}
                            onChange={(e) => setFormRemoteToken(e.target.value)}
                            placeholder="Optional companion tunnel token (stored masked server-side)"
                            className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                          />
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div className="md:col-span-2">
                  <label className="block text-[#A6A6A6] mb-1">Model (dynamically loaded from installed Ollama models)</label>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-[220px]">
                      {(() => {
                        const editingProf = editingId ? profiles.find((p) => p.id === editingId) : null;
                        const installed = editingProf?.availableModels || [];
                        return (
                          <select
                            value={formAssignedModel}
                            onChange={(e) => setFormAssignedModel(e.target.value)}
                            className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                          >
                            <option value="">
                              {installed.length > 0
                                ? '— Select an installed model —'
                                : 'No installed models loaded — click Refresh Models'}
                            </option>
                            {installed.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.displayName || m.id}
                              </option>
                            ))}
                          </select>
                        );
                      })()}
                    </div>
                    {editingId && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleDiscoverModels(editingId)}
                          className="h-9 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>Refresh Models</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleTestGeneration(editingId)}
                          className="h-9 px-3 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F] text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>Test Connection</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#302719]">
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="h-8 px-4 rounded border border-[#302719] bg-[#111111] text-[#A6A6A6] text-xs font-mono cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="h-8 px-5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold cursor-pointer"
                >
                  Save Profile
                </button>
              </div>
            </form>
          )}

          {/* Profiles Table */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 font-mono text-xs">
            {profiles.map((p) => {
              const isSelected = p.id === selectedProfileId;
              const statusTone = getOllamaStatusTone(p.status);
              const connState = p.connectionStatus || (p.availableModels.length > 0 ? 'MODEL_DISCOVERED' : 'UNVERIFIED');
              const genState = p.generationStatus || 'NOT_TESTED';
              const connTone = getOllamaStatusTone(connState);
              const genTone = getOllamaStatusTone(genState);
              return (
                <div
                  key={p.id}
                  className={`rounded-lg border p-4 space-y-3 transition-colors ${
                    isSelected
                      ? 'border-[#D4AF37] bg-[#12100B]'
                      : 'border-[#302719] bg-[#0A0A0A] hover:border-[#D4AF37]/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-display text-sm font-bold text-[#F5F5F5]">{p.name}</span>
                        <span className="px-1.5 py-0.5 rounded border border-[#302719] text-[9px] uppercase text-[#A6A6A6]">
                          {p.connectionType}
                        </span>
                        {p.isDefault && (
                          <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E] text-[9px]">
                            DEFAULT
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#A6A6A6] truncate mt-0.5">{p.baseUrl}</div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${statusTone.badge}`}>
                        {p.status}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px] border-y border-[#302719]/60 py-2">
                    <div>
                      <span className="text-[#A6A6A6]">Assigned Model: </span>
                      <span className="text-[#F5D76E] font-bold">{p.assignedModel || 'None selected'}</span>
                    </div>
                    <div>
                      <span className="text-[#A6A6A6]">Models Installed: </span>
                      <span className="text-[#F5F5F5]">{p.availableModels.length}</span>
                    </div>
                    <div>
                      <span className="text-[#A6A6A6]">Connection: </span>
                      <span className={`font-bold ${connTone.text}`}>{connState}</span>
                    </div>
                    <div>
                      <span className="text-[#A6A6A6]">Generation: </span>
                      <span className={`font-bold ${genTone.text}`}>{genState}</span>
                    </div>
                    <div>
                      <span className="text-[#A6A6A6]">Endpoints: </span>
                      <span className="text-[#F5F5F5]">/api/tags · /api/chat</span>
                    </div>
                    <div>
                      <span className="text-[#A6A6A6]">Latency: </span>
                      <span className="text-[#00D68F]">{p.latencyMs ? `${p.latencyMs}ms` : '—'}</span>
                    </div>
                  </div>

                  {p.lastErrorMessage && (
                    <div className="text-[10px] text-[#FF4D5A] bg-[#FF4D5A]/10 p-2 rounded border border-[#FF4D5A]/30">
                      {p.lastErrorMessage}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCheckServer(p.id)}
                        className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] text-[#E5E5E5] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Activity className="w-3 h-3 text-[#00D68F]" />
                        <span>Check Server</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDiscoverModels(p.id)}
                        className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Refresh Models</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTestGeneration(p.id)}
                        className="h-7 px-2.5 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-[11px] text-[#00D68F] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3" />
                        <span>Test Connection</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleEditProfile(p)}
                        className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingConfirm({ type: 'delete-profile', id: p.id, name: p.name })}
                        className="h-7 px-2 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 hover:bg-[#FF4D5A]/20 text-[11px] text-[#FF4D5A] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ================= TAB 2: OLLAMA MODEL LIBRARY ================= */}
      {activeTab === 'LIBRARY' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-bold text-[#F5D76E]">
                OFFICIAL OLLAMA MODEL LIBRARY CATALOG
              </h2>
              <p className="text-xs text-[#A6A6A6]">
                Pull verified frontier models directly onto your local or remote Ollama server with one click.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-mono text-[#A6A6A6]">Target Profile:</span>
              <select
                value={selectedProfileId}
                onChange={(e) => setSelectedProfileId(e.target.value)}
                className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.connectionType})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Active Download Jobs Progress Banner */}
          {downloadJobs.filter((j) => j.status === 'DOWNLOADING').map((job) => (
            <div key={job.jobId} className="rounded-lg border border-[#D4AF37]/50 bg-[#161208] p-4 space-y-2 font-mono text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#F5D76E] font-bold flex items-center gap-2">
                  <Download className="w-4 h-4 animate-bounce text-[#D4AF37]" />
                  <span>Pulling "{job.modelName}" ({job.progressPercent}%)</span>
                </span>
                <button
                  type="button"
                  onClick={() => handleCancelDownload(job.jobId)}
                  className="px-2 py-0.5 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A] text-[10px] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
              <div className="w-full h-2 rounded-full bg-[#050505] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#D4AF37] to-[#00D68F] transition-all duration-300"
                  style={{ width: `${job.progressPercent}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] text-[#A6A6A6]">
                <span>{job.stageMessage}</span>
                <span>
                  {job.totalBytes > 0
                    ? `${(job.completedBytes / 1024 / 1024 / 1024).toFixed(2)} GB / ${(job.totalBytes / 1024 / 1024 / 1024).toFixed(2)} GB`
                    : 'Connecting to registry...'}
                </span>
              </div>
            </div>
          ))}

          {/* Search & Tag Filter Bar */}
          <div className="flex flex-wrap items-center gap-2.5 p-3 rounded-lg border border-[#302719] bg-[#050505]">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-[#A6A6A6]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search models (e.g. deepseek, qwen, llama, coding, reasoning)..."
                className="w-full h-8 pl-8 pr-3 rounded bg-[#0D0D0D] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
            </div>
            <select
              value={selectedTag}
              onChange={(e) => setSelectedTag(e.target.value)}
              className="h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
            >
              <option value="">All Tags</option>
              {allTags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {/* Model Catalog Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 font-mono text-xs">
            {filteredLibrary.map((item) => {
              const isInstalled = selectedProfile?.availableModels.some(
                (m) => m.id.toLowerCase() === item.name.toLowerCase()
              );
              return (
                <div
                  key={item.name}
                  className={`rounded-lg border p-4 space-y-3 flex flex-col justify-between ${
                    isInstalled
                      ? 'border-[#00D68F]/40 bg-[#08140F]'
                      : 'border-[#302719] bg-[#0A0A0A]'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-display text-sm font-bold text-[#F5F5F5]">{item.name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#302719] text-[10px] text-[#F5D76E] font-bold">
                        {item.parameterSize}
                      </span>
                    </div>

                    <p className="text-[11px] text-[#A6A6A6] font-sans leading-relaxed">
                      {item.description}
                    </p>

                    <div className="flex flex-wrap gap-1">
                      {item.tags.map((t) => (
                        <span key={t} className="px-1.5 py-0.5 rounded bg-[#14120D] text-[9px] text-[#D4AF37] border border-[#302719]">
                          #{t}
                        </span>
                      ))}
                    </div>

                    <div className="p-2 rounded bg-[#050505] border border-[#302719]/60 text-[10px] text-[#A6A6A6] space-y-0.5">
                      <div>Hardware: <span className="text-[#F5F5F5]">{item.recommendedHardware}</span></div>
                      <div>Download Size: <span className="text-[#00D68F]">~{item.downloadSizeGb} GB</span></div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[#302719]/60 flex items-center justify-between gap-2">
                    <span
                      className={`text-[10px] font-bold ${
                        isInstalled ? 'text-[#00D68F]' : 'text-[#A6A6A6]'
                      }`}
                    >
                      {isInstalled ? '✓ INSTALLED' : 'NOT INSTALLED'}
                    </span>

                    <button
                      type="button"
                      onClick={() => handlePullModel(item.name)}
                      className={`h-7 px-3 rounded text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                        isInstalled
                          ? 'border border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5]'
                          : 'bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505]'
                      }`}
                    >
                      <Download className="w-3 h-3" />
                      <span>{isInstalled ? 'Re-Pull' : 'Pull Model'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ================= TAB 3: INSTALLED MODELS ================= */}
      {activeTab === 'MODELS' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-bold text-[#F5D76E]">
                INSTALLED OLLAMA MODELS ON CONNECTED SERVER
              </h2>
              <p className="text-xs text-[#A6A6A6]">
                Models currently stored in the Ollama instance on profile "{selectedProfile?.name}".
              </p>
            </div>

            <button
              type="button"
              onClick={() => selectedProfileId && void handleDiscoverModels(selectedProfileId)}
              className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh Models</span>
            </button>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[#302719] bg-[#0A0A0A]">
            <table className="w-full text-left font-mono text-xs">
              <thead className="bg-[#111111] border-b border-[#302719] text-[10px] text-[#A6A6A6] uppercase">
                <tr>
                  <th className="p-3">Model ID / Name</th>
                  <th className="p-3">Display Label</th>
                  <th className="p-3">Supported Methods</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/50">
                {(!selectedProfile || selectedProfile.availableModels.length === 0) ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-[#A6A6A6]">
                      No installed models found on this server. Go to the "Ollama Model Library" tab to pull models.
                    </td>
                  </tr>
                ) : (
                  selectedProfile.availableModels.map((m) => (
                    <tr key={m.id} className="hover:bg-[#14120D]">
                      <td className="p-3 font-bold text-[#F5D76E]">{m.id}</td>
                      <td className="p-3 text-[#F5F5F5]">{m.displayName}</td>
                      <td className="p-3 text-[#A6A6A6]">
                        {m.supportedMethods?.join(', ') || 'chat.completions'}
                      </td>
                      <td className="p-3">
                        <span className="px-2 py-0.5 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F] text-[10px]">
                          INSTALLED
                        </span>
                      </td>
                      <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={inspectLoading}
                          onClick={() => void handleInspectModel(selectedProfile.id, m.id)}
                          className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Search className="w-3 h-3" />
                          <span>Inspect</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingConfirm({ type: 'delete-model', profileId: selectedProfile.id, modelName: m.id })}
                          className="h-6 px-2 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A] hover:bg-[#FF4D5A]/20 text-[10px] cursor-pointer inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {inspectedModel && (
            <div className="rounded-lg border border-[#D4AF37]/40 bg-[#0D0D0D] p-4 space-y-2 font-mono text-xs">
              <div className="flex items-center justify-between border-b border-[#302719] pb-2">
                <span className="font-bold text-[#F5D76E]">
                  Model Inspection (/api/show): {inspectedModel.model}
                  {typeof inspectedModel.latencyMs === 'number' ? ` (${inspectedModel.latencyMs}ms)` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setInspectedModel(null)}
                  className="text-[10px] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                >
                  Close
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div>
                  <span className="text-[#A6A6A6]">Family: </span>
                  <span className="text-[#F5F5F5]">{String(inspectedModel.details?.family || '—')}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">Parameters: </span>
                  <span className="text-[#F5F5F5]">{String(inspectedModel.details?.parameter_size || '—')}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">Quantization: </span>
                  <span className="text-[#F5F5F5]">{String(inspectedModel.details?.quantization_level || '—')}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">Format: </span>
                  <span className="text-[#F5F5F5]">{String(inspectedModel.details?.format || '—')}</span>
                </div>
              </div>
              {inspectedModel.capabilities && inspectedModel.capabilities.length > 0 && (
                <div className="text-[11px]">
                  <span className="text-[#A6A6A6]">Capabilities: </span>
                  <span className="text-[#00D68F]">{inspectedModel.capabilities.join(', ')}</span>
                </div>
              )}
              {inspectedModel.parameters && (
                <pre className="p-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#E5E5E5] overflow-x-auto max-h-40">
                  {inspectedModel.parameters}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 4: HEALTH MONITOR ================= */}
      {activeTab === 'MONITOR' && telemetry && (
        <div className="space-y-4 font-mono text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">OLLAMA SERVER</div>
              <div className={`text-base font-bold flex items-center gap-1.5 ${telemetry.serverOnline ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                {telemetry.serverOnline ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
                <span>{telemetry.serverOnline ? 'ONLINE' : 'OFFLINE'}</span>
              </div>
            </div>

            <div className="p-3.5 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">TOTAL REQUESTS</div>
              <div className="text-base font-bold text-[#F5F5F5]">{telemetry.totalRequests}</div>
            </div>

            <div className="p-3.5 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">AVERAGE LATENCY</div>
              <div className="text-base font-bold text-[#F5D76E]">{telemetry.averageLatencyMs}ms</div>
            </div>

            <div className="p-3.5 rounded-lg border border-[#302719] bg-[#0A0A0A] space-y-1">
              <div className="text-[10px] text-[#A6A6A6]">INSTALLED MODELS</div>
              <div className="text-base font-bold text-[#00D68F]">{telemetry.installedModelsCount}</div>
            </div>
          </div>

          <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-2">
            <div className="font-bold text-[#F5D76E]">LOCAL NETWORK &amp; SECURITY NOTES</div>
            <p className="text-[#A6A6A6] text-xs font-sans leading-relaxed">
              When AH TRADING runs locally on the same Windows computer as Ollama, the backend calls <code className="text-[#F5D76E]">http://127.0.0.1:11434</code> directly with no cloud API key and no browser CORS bypass.
              When hosted on a remote server, <code className="text-[#F5D76E]">localhost</code> points to that remote server, not your Windows PC. Use an authenticated local bridge or secure HTTPS tunnel (e.g. Cloudflare Tunnel or Tailscale) pointing to Ollama, and never expose port <code className="text-[#FF4D5A]">11434</code> publicly.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
