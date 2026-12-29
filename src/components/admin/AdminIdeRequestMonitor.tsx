import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Info,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

export interface IdeRequestSettingsDto {
  requestTimeoutMs: number;
  codingTaskTimeoutMs: number;
  modelResponseTimeoutMs: number;
  connectionTimeoutMs: number;
  streamingEnabled: boolean;
  maxRetryAttempts: number;
  retryDelayMs: number;
  allowRequestCancellation: boolean;
  providerOverrides: Record<string, { requestTimeoutMs?: number; codingTaskTimeoutMs?: number; modelResponseTimeoutMs?: number; streamingEnabled?: boolean; maxRetryAttempts?: number }>;
  modelOverrides: Record<string, { requestTimeoutMs?: number; codingTaskTimeoutMs?: number; modelResponseTimeoutMs?: number; streamingEnabled?: boolean; maxRetryAttempts?: number }>;
}

export interface StructuredErrorDto {
  errorCode: string;
  httpStatus: number | null;
  category: string;
  source: string;
  providerName: string;
  modelId: string;
  message: string;
  romanUrduExplanation: string;
  suggestedSolution: string;
  retryable: boolean;
  failureStage: string;
  durationMs: number;
  timestamp: string;
  aborted: boolean;
}

export interface IdeTaskSummaryDto {
  taskId: string;
  task: string;
  filePath: string | null;
  providerId: string;
  providerName: string;
  modelId: string;
  status: 'QUEUED' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'RECOVERABLE';
  connectionStatus: 'IDLE' | 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'FAILED';
  streamingStatus: 'IDLE' | 'CONNECTING' | 'STREAMING' | 'NON_STREAM_FALLBACK' | 'INTERRUPTED' | 'DONE' | 'ERROR';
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
  streamed: boolean;
  steps: Array<{ id: string; label: string; status: string; detail?: string }>;
  savedFiles: Array<{ path: string; actionType: string; sha256: string; verifiedReadBack: boolean; savedAt: string }>;
  lastError: StructuredErrorDto | null;
  recoveryNote?: string;
}

interface Props {
  selectedProviderId: string;
  selectedProviderName: string;
  selectedModelId: string;
  settings: IdeRequestSettingsDto | null;
  activeTask: IdeTaskSummaryDto | null;
  tasks: IdeTaskSummaryDto[];
  onSettingsUpdated: (next: IdeRequestSettingsDto) => void;
  onRefreshTasks: () => void;
  onCancelTask: (taskId: string) => void;
  onRetryTask: (taskId: string) => void;
  onResumeTask: (taskId: string) => void;
  onSelectTask?: (taskId: string) => void;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function AdminIdeRequestMonitor({
  selectedProviderId,
  selectedProviderName,
  selectedModelId,
  settings,
  activeTask,
  tasks,
  onSettingsUpdated,
  onRefreshTasks,
  onCancelTask,
  onRetryTask,
  onResumeTask,
  onSelectTask,
}: Props) {
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [showSettings, setShowSettings] = useState(true);
  const [showErrorModal, setShowErrorModal] = useState<StructuredErrorDto | null>(null);
  const [showDetailsTask, setShowDetailsTask] = useState<IdeTaskSummaryDto | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [reqTimeoutSec, setReqTimeoutSec] = useState(180);
  const [codingTimeoutSec, setCodingTimeoutSec] = useState(300);
  const [modelIdleSec, setModelIdleSec] = useState(120);
  const [connTimeoutSec, setConnTimeoutSec] = useState(30);
  const [streamingEnabled, setStreamingEnabled] = useState(true);
  const [maxRetries, setMaxRetries] = useState(2);
  const [retryDelayMs, setRetryDelayMs] = useState(1500);
  const [allowCancel, setAllowCancel] = useState(true);
  const [overrideTarget, setOverrideTarget] = useState<'none' | 'provider' | 'model'>('none');
  const [overrideCodingSec, setOverrideCodingSec] = useState(300);

  useEffect(() => {
    if (!settings) return;
    setReqTimeoutSec(Math.round(settings.requestTimeoutMs / 1000));
    setCodingTimeoutSec(Math.round(settings.codingTaskTimeoutMs / 1000));
    setModelIdleSec(Math.round(settings.modelResponseTimeoutMs / 1000));
    setConnTimeoutSec(Math.round(settings.connectionTimeoutMs / 1000));
    setStreamingEnabled(settings.streamingEnabled);
    setMaxRetries(settings.maxRetryAttempts);
    setRetryDelayMs(settings.retryDelayMs);
    setAllowCancel(settings.allowRequestCancellation);
  }, [settings]);

  const liveRunning = activeTask?.status === 'RUNNING' || activeTask?.status === 'QUEUED';
  useEffect(() => {
    if (!liveRunning) return;
    const id = setInterval(() => setNowTick(Date.now()), 500);
    return () => clearInterval(id);
  }, [liveRunning]);

  const focusTask = activeTask || tasks[0] || null;
  const liveDurationMs =
    focusTask && (focusTask.status === 'RUNNING' || focusTask.status === 'QUEUED')
      ? Math.max(focusTask.durationMs, nowTick - Date.parse(focusTask.startedAt))
      : focusTask?.durationMs || 0;

  const completedSteps = focusTask ? focusTask.steps.filter((s) => s.status === 'COMPLETED' || s.status === 'SKIPPED') : [];
  const pendingSteps = focusTask ? focusTask.steps.filter((s) => s.status === 'PENDING' || s.status === 'RUNNING') : [];

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSaveNotice(null);
    setSaveError(null);
    try {
      const nextProviderOverrides = { ...(settings?.providerOverrides || {}) };
      const nextModelOverrides = { ...(settings?.modelOverrides || {}) };
      if (overrideTarget === 'provider' && selectedProviderId) {
        nextProviderOverrides[selectedProviderId] = {
          ...(nextProviderOverrides[selectedProviderId] || {}),
          codingTaskTimeoutMs: overrideCodingSec * 1000,
          requestTimeoutMs: Math.max(reqTimeoutSec, overrideCodingSec) * 1000,
        };
      } else if (overrideTarget === 'model' && selectedModelId) {
        nextModelOverrides[selectedModelId] = {
          ...(nextModelOverrides[selectedModelId] || {}),
          codingTaskTimeoutMs: overrideCodingSec * 1000,
          requestTimeoutMs: Math.max(reqTimeoutSec, overrideCodingSec) * 1000,
        };
      }

      const res = await apiFetch<{ ok: boolean; settings: IdeRequestSettingsDto }>('/api/admin/ide/ai/request-settings', {
        method: 'PATCH',
        body: JSON.stringify({
          requestTimeoutMs: reqTimeoutSec * 1000,
          codingTaskTimeoutMs: codingTimeoutSec * 1000,
          modelResponseTimeoutMs: modelIdleSec * 1000,
          connectionTimeoutMs: connTimeoutSec * 1000,
          streamingEnabled,
          maxRetryAttempts: maxRetries,
          retryDelayMs,
          allowRequestCancellation: allowCancel,
          providerOverrides: nextProviderOverrides,
          modelOverrides: nextModelOverrides,
        }),
      });
      onSettingsUpdated(res.settings);
      setSaveNotice(
        overrideTarget !== 'none'
          ? `Saved global settings + ${overrideTarget} override (${overrideCodingSec}s).`
          : 'Saved universal timeout & retry settings.'
      );
      setOverrideTarget('none');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save request settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="space-y-2.5 text-[10px] font-mono text-[#E5E5E5]">
      {/* Live Execution Monitor Card */}
      <div className="p-2.5 rounded border border-[#D4AF37]/40 bg-[#070707] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[#F5D76E] font-bold">
            <Activity className="w-3.5 h-3.5" />
            <span>Request Monitor</span>
          </div>
          <button
            type="button"
            onClick={onRefreshTasks}
            className="text-[#A6A6A6] hover:text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[9px]">
          <div className="p-1.5 rounded bg-[#0D0D0D] border border-[#241E14]">
            <div className="text-[#8E8E8E]">Provider</div>
            <div className="text-[#F5D76E] font-bold truncate">{focusTask?.providerName || selectedProviderName || '—'}</div>
          </div>
          <div className="p-1.5 rounded bg-[#0D0D0D] border border-[#241E14]">
            <div className="text-[#8E8E8E]">Model</div>
            <div className="text-[#E5E5E5] font-bold truncate">{focusTask?.modelId || selectedModelId || '—'}</div>
          </div>
          <div className="p-1.5 rounded bg-[#0D0D0D] border border-[#241E14]">
            <div className="text-[#8E8E8E]">Connection</div>
            <div className={
              focusTask?.connectionStatus === 'CONNECTED'
                ? 'text-[#00D68F] font-bold'
                : focusTask?.connectionStatus === 'FAILED'
                ? 'text-[#FF4D5A] font-bold'
                : focusTask?.connectionStatus === 'CONNECTING'
                ? 'text-[#FBBF24] font-bold'
                : 'text-[#A6A6A6]'
            }>
              {focusTask?.connectionStatus || 'IDLE'}
            </div>
          </div>
          <div className="p-1.5 rounded bg-[#0D0D0D] border border-[#241E14]">
            <div className="text-[#8E8E8E]">Streaming</div>
            <div className="text-[#8CE9C8] font-bold truncate">
              {focusTask?.streamingStatus || (streamingEnabled ? 'READY' : 'DISABLED')}
            </div>
          </div>
          <div className="p-1.5 rounded bg-[#0D0D0D] border border-[#241E14]">
            <div className="text-[#8E8E8E]">Duration / Timeout</div>
            <div className="text-[#F5F5F5] font-bold">
              {formatDuration(liveDurationMs)} / {Math.round((focusTask?.timeoutMs || codingTimeoutSec * 1000) / 1000)}s
            </div>
          </div>
          <div className="p-1.5 rounded bg-[#0D0D0D] border border-[#241E14]">
            <div className="text-[#8E8E8E]">Retries / Chunks</div>
            <div className="text-[#F5F5F5] font-bold">
              {focusTask?.retryCount ?? 0}/{focusTask?.maxRetries ?? maxRetries} · {focusTask?.chunksReceived ?? 0} ch
            </div>
          </div>
        </div>

        {focusTask && (
          <div className="p-2 rounded bg-[#0B0A07] border border-[#2B2418] space-y-1.5 text-[9px]">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[#A6A6A6] truncate">
                Task: <span className="text-[#F5D76E] font-bold">{focusTask.taskId}</span>
              </span>
              <span className={`px-1.5 py-0.5 rounded text-[8px] font-bold ${
                focusTask.status === 'COMPLETED'
                  ? 'bg-[#0B1C16] text-[#00D68F]'
                  : focusTask.status === 'RUNNING' || focusTask.status === 'QUEUED'
                  ? 'bg-[#1D180E] text-[#F5D76E]'
                  : focusTask.status === 'RECOVERABLE'
                  ? 'bg-[#1F1708] text-[#FBBF24]'
                  : 'bg-[#2A0D10] text-[#FF8A92]'
              }`}>
                {focusTask.status}
              </span>
            </div>
            <div className="text-[#CCCCCC] flex items-center gap-1.5">
              {(focusTask.status === 'RUNNING' || focusTask.status === 'QUEUED') && (
                <Loader2 className="w-3 h-3 animate-spin text-[#F5D76E] shrink-0" />
              )}
              <span>Stage: {focusTask.currentStage}</span>
              {focusTask.reasoningChars > 0 && (
                <span className="text-[#FBBF24]">· Reasoning: {focusTask.reasoningChars}ch</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1 text-[9px]">
              <div className="text-[#00D68F]">Completed steps: {completedSteps.length}</div>
              <div className="text-[#FBBF24]">Pending steps: {pendingSteps.length}</div>
            </div>
            {focusTask.savedFiles.length > 0 && (
              <div className="text-[#8CE9C8] flex items-center gap-1">
                <ShieldCheck className="w-3 h-3 shrink-0" />
                <span>Verified saved files: {focusTask.savedFiles.filter((f) => f.verifiedReadBack).length}/{focusTask.savedFiles.length}</span>
              </div>
            )}
            {focusTask.recoveryNote && (
              <div className="p-1.5 rounded bg-[#1A1308] border border-[#F59E0B]/40 text-[#FBBF24]">
                Recovery: {focusTask.recoveryNote}
              </div>
            )}
            {focusTask.lastError && (
              <div className="p-1.5 rounded bg-[#1F0B0D] border border-[#FF4D5A]/45 text-[#FF8A92] space-y-0.5">
                <div className="font-bold text-[#FF4D5A] flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>{focusTask.lastError.errorCode} · {focusTask.lastError.source}</span>
                </div>
                <div className="break-words">{focusTask.lastError.message.slice(0, 180)}</div>
              </div>
            )}

            {/* Real Action Buttons */}
            <div className="flex flex-wrap gap-1 pt-1">
              {(focusTask.status === 'RUNNING' || focusTask.status === 'QUEUED') && allowCancel && (
                <button
                  type="button"
                  onClick={() => onCancelTask(focusTask.taskId)}
                  className="px-2 py-1 rounded bg-[#FF4D5A] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>Cancel Request</span>
                </button>
              )}
              {focusTask.status !== 'RUNNING' && focusTask.status !== 'QUEUED' && (
                <button
                  type="button"
                  onClick={() => onRetryTask(focusTask.taskId)}
                  className="px-2 py-1 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                  <span>Retry Request</span>
                </button>
              )}
              {(focusTask.status === 'RECOVERABLE' || focusTask.status === 'FAILED' || focusTask.status === 'CANCELLED') && (
                <button
                  type="button"
                  onClick={() => onResumeTask(focusTask.taskId)}
                  className="px-2 py-1 rounded bg-[#00D68F] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Play className="w-2.5 h-2.5" />
                  <span>Resume Task</span>
                </button>
              )}
              {focusTask.lastError && (
                <button
                  type="button"
                  onClick={() => setShowErrorModal(focusTask.lastError)}
                  className="px-2 py-1 rounded border border-[#FF4D5A]/50 text-[#FF8A92] inline-flex items-center gap-1 cursor-pointer"
                >
                  <AlertTriangle className="w-2.5 h-2.5" />
                  <span>View Error</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowDetailsTask(focusTask)}
                className="px-2 py-1 rounded border border-[#302719] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
              >
                <Info className="w-2.5 h-2.5" />
                <span>View Execution Details</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Universal Timeout & Retry Settings */}
      <div className="rounded border border-[#302719] bg-[#060606] overflow-hidden">
        <button
          type="button"
          onClick={() => setShowSettings((v) => !v)}
          className="w-full px-2.5 py-1.5 flex items-center justify-between text-[#F5D76E] font-bold bg-[#0B0A07] cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <Settings2 className="w-3 h-3" />
            <span>Timeout, Streaming &amp; Retry Settings</span>
          </span>
          {showSettings ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>

        {showSettings && (
          <form onSubmit={handleSaveSettings} className="p-2.5 space-y-2 text-[9px]">
            <div className="grid grid-cols-2 gap-1.5">
              <label className="space-y-0.5">
                <span className="text-[#A6A6A6]">Request Timeout (s)</span>
                <input
                  type="number"
                  min={15}
                  max={900}
                  value={reqTimeoutSec}
                  onChange={(e) => setReqTimeoutSec(Number(e.target.value) || 180)}
                  className="w-full h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[#A6A6A6]">Coding Task Timeout (s)</span>
                <input
                  type="number"
                  min={30}
                  max={1200}
                  value={codingTimeoutSec}
                  onChange={(e) => setCodingTimeoutSec(Number(e.target.value) || 300)}
                  className="w-full h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[#A6A6A6]">Model Idle Timeout (s)</span>
                <input
                  type="number"
                  min={15}
                  max={600}
                  value={modelIdleSec}
                  onChange={(e) => setModelIdleSec(Number(e.target.value) || 120)}
                  className="w-full h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[#A6A6A6]">Connection Timeout (s)</span>
                <input
                  type="number"
                  min={5}
                  max={120}
                  value={connTimeoutSec}
                  onChange={(e) => setConnTimeoutSec(Number(e.target.value) || 30)}
                  className="w-full h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[#A6A6A6]">Max Retry Attempts</span>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(Math.max(0, Math.min(5, Number(e.target.value) || 0)))}
                  className="w-full h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[#A6A6A6]">Retry Delay (ms)</span>
                <input
                  type="number"
                  min={250}
                  max={15000}
                  step={250}
                  value={retryDelayMs}
                  onChange={(e) => setRetryDelayMs(Number(e.target.value) || 1500)}
                  className="w-full h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-3 pt-0.5">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={streamingEnabled}
                  onChange={(e) => setStreamingEnabled(e.target.checked)}
                />
                <span>Streaming Enabled</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowCancel}
                  onChange={(e) => setAllowCancel(e.target.checked)}
                />
                <span>Allow Cancellation</span>
              </label>
            </div>

            {/* Optional provider/model override */}
            <div className="pt-1 border-t border-[#221D15] space-y-1">
              <div className="text-[#A6A6A6]">Optional Timeout Override</div>
              <div className="flex gap-1">
                <select
                  value={overrideTarget}
                  onChange={(e) => setOverrideTarget(e.target.value as 'none' | 'provider' | 'model')}
                  className="flex-1 h-6 px-1 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                >
                  <option value="none">Global only</option>
                  <option value="provider">Provider: {selectedProviderName || 'none'}</option>
                  <option value="model">Model: {selectedModelId || 'none'}</option>
                </select>
                {overrideTarget !== 'none' && (
                  <input
                    type="number"
                    min={30}
                    max={1200}
                    value={overrideCodingSec}
                    onChange={(e) => setOverrideCodingSec(Number(e.target.value) || 300)}
                    className="w-20 h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                    title="Override timeout in seconds"
                  />
                )}
              </div>
              <div className="text-[8px] text-[#7E7E7E]">
                Note: Increasing client timeouts eliminates local AH IDE cutoffs, but cannot override genuine upstream gateway HTTP 504 limits.
              </div>
            </div>

            {saveNotice && (
              <div className="p-1.5 rounded bg-[#0B1C16] border border-[#00D68F]/40 text-[#00D68F] flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span>{saveNotice}</span>
              </div>
            )}
            {saveError && (
              <div className="p-1.5 rounded bg-[#1F0B0D] border border-[#FF4D5A]/40 text-[#FF8A92]">{saveError}</div>
            )}

            <button
              type="submit"
              disabled={savingSettings}
              className="w-full h-7 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40"
            >
              {savingSettings ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
              <span>Save Request Settings</span>
            </button>
          </form>
        )}
      </div>

      {/* Recent Tasks List */}
      <div className="space-y-1">
        <div className="text-[#A6A6A6] font-bold flex items-center gap-1">
          <Clock className="w-3 h-3" />
          <span>Recent Coding Tasks ({tasks.length})</span>
        </div>
        {tasks.length === 0 ? (
          <div className="text-[#7E7E7E] p-2 rounded border border-[#221D15] bg-[#060606]">
            No background coding tasks yet.
          </div>
        ) : (
          tasks.slice(0, 8).map((t) => (
            <div
              key={t.taskId}
              className={`p-1.5 rounded border text-[9px] space-y-0.5 cursor-pointer ${
                focusTask?.taskId === t.taskId
                  ? 'border-[#D4AF37]/60 bg-[#14110A]'
                  : 'border-[#221D15] bg-[#060606] hover:border-[#3A3020]'
              }`}
              onClick={() => onSelectTask?.(t.taskId)}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold text-[#F5D76E] truncate">{t.providerName} · {t.modelId}</span>
                <span className={t.status === 'COMPLETED' ? 'text-[#00D68F]' : t.status === 'RUNNING' ? 'text-[#FBBF24]' : 'text-[#FF8A92]'}>
                  {t.status}
                </span>
              </div>
              <div className="text-[#9E9E9E] truncate">
                {t.task} · {formatDuration(t.durationMs)} · {t.chunksReceived} ch · retries {t.retryCount}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Error Detail Modal */}
      {showErrorModal && (
        <div className="p-2.5 rounded border border-[#FF4D5A]/60 bg-[#17090B] space-y-1.5 text-[9px]">
          <div className="flex items-center justify-between text-[#FF4D5A] font-bold">
            <span>{showErrorModal.errorCode} · HTTP {showErrorModal.httpStatus ?? '—'}</span>
            <button type="button" onClick={() => setShowErrorModal(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
          </div>
          <div><span className="text-[#A6A6A6]">Provider / Model:</span> {showErrorModal.providerName} / {showErrorModal.modelId}</div>
          <div><span className="text-[#A6A6A6]">Source:</span> {showErrorModal.source} · <span className="text-[#A6A6A6]">Stage:</span> {showErrorModal.failureStage}</div>
          <div><span className="text-[#A6A6A6]">Duration:</span> {formatDuration(showErrorModal.durationMs)} · <span className="text-[#A6A6A6]">Retryable:</span> {showErrorModal.retryable ? 'YES' : 'NO'}</div>
          <div><span className="text-[#A6A6A6]">Timestamp:</span> {new Date(showErrorModal.timestamp).toLocaleString()}</div>
          <div className="text-[#FF8A92] break-words"><span className="text-[#A6A6A6]">Actual Error:</span> {showErrorModal.message}</div>
          <div className="text-[#FBBF24]"><span className="text-[#A6A6A6]">Roman Urdu:</span> {showErrorModal.romanUrduExplanation}</div>
          <div className="text-[#8CE9C8]"><span className="text-[#A6A6A6]">Solution:</span> {showErrorModal.suggestedSolution}</div>
        </div>
      )}

      {/* Execution Details Modal */}
      {showDetailsTask && (
        <div className="p-2.5 rounded border border-[#D4AF37]/60 bg-[#0C0A06] space-y-1.5 text-[9px]">
          <div className="flex items-center justify-between text-[#F5D76E] font-bold">
            <span>Execution Details · {showDetailsTask.taskId}</span>
            <button type="button" onClick={() => setShowDetailsTask(null)} className="cursor-pointer"><X className="w-3 h-3" /></button>
          </div>
          <div>Timeout: {Math.round(showDetailsTask.timeoutMs / 1000)}s · Idle: {Math.round(showDetailsTask.modelResponseTimeoutMs / 1000)}s · Connect: {Math.round(showDetailsTask.connectionTimeoutMs / 1000)}s</div>
          <div>Chunks: {showDetailsTask.chunksReceived} · Chars: {showDetailsTask.charsReceived} · Reasoning: {showDetailsTask.reasoningChars}</div>
          <div className="space-y-0.5 pt-1">
            <div className="text-[#A6A6A6] font-bold">Steps:</div>
            {showDetailsTask.steps.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-1">
                <span className="truncate">{s.label}</span>
                <span className={s.status === 'COMPLETED' ? 'text-[#00D68F]' : s.status === 'FAILED' ? 'text-[#FF4D5A]' : 'text-[#FBBF24]'}>
                  {s.status}
                </span>
              </div>
            ))}
          </div>
          {showDetailsTask.savedFiles.length > 0 && (
            <div className="space-y-0.5 pt-1">
              <div className="text-[#A6A6A6] font-bold">Verified Checkpoints:</div>
              {showDetailsTask.savedFiles.map((f) => (
                <div key={f.path} className="truncate text-[#8CE9C8]">
                  ✓ {f.path} ({f.sha256.slice(0, 10)}…)
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
