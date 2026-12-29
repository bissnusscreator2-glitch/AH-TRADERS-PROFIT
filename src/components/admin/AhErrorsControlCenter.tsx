import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { DiagnosticLogEntry, ProjectErrorScanReport } from '../../types/admin';

interface AssistantProposedAction {
  type: 'TEST_AI_CONNECTION' | 'TEST_AI_JSON' | 'OPEN_AI_SETTINGS' | 'SCAN_PROJECT' | 'RECONNECT_FEEDS' | 'CHECK_STORAGE';
  label: string;
  requiresApproval: boolean;
}

interface AssistantMessage {
  role: 'user' | 'assistant';
  text: string;
  mode?: 'LIVE_AI' | 'LOCAL_DIAGNOSTIC_FALLBACK';
  modelUsed?: string;
  repairSteps?: string[];
  proposedAction?: AssistantProposedAction;
  createdAt: string;
}

interface AhErrorsControlCenterProps {
  onErrorsUpdated?: () => void;
  onJumpModule?: (moduleId: string) => void;
}

const LEVEL_STYLES: Record<string, string> = {
  CRITICAL: 'bg-[#FF4D5A]/20 border-[#FF4D5A]/60 text-[#FF4D5A]',
  HIGH: 'bg-[#FF7A45]/15 border-[#FF7A45]/50 text-[#FF7A45]',
  MEDIUM: 'bg-[#F5D76E]/15 border-[#F5D76E]/50 text-[#F5D76E]',
  LOW: 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]',
};

const STATUS_STYLES: Record<string, string> = {
  OPEN: 'bg-[#FF4D5A]/15 border-[#FF4D5A]/40 text-[#FF4D5A]',
  FIXING: 'bg-[#F5D76E]/15 border-[#F5D76E]/40 text-[#F5D76E]',
  TESTING: 'bg-[#60A5FA]/15 border-[#60A5FA]/40 text-[#60A5FA]',
  RESOLVED: 'bg-[#00D68F]/15 border-[#00D68F]/40 text-[#00D68F]',
};

export function AhErrorsControlCenter({ onErrorsUpdated, onJumpModule }: AhErrorsControlCenterProps) {
  const [diags, setDiags] = useState<DiagnosticLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showStackId, setShowStackId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);

  // Project scan state
  const [scanning, setScanning] = useState(false);
  const [fixingAiAll, setFixingAiAll] = useState(false);
  const [scanReport, setScanReport] = useState<ProjectErrorScanReport | null>(null);

  // Repair modal state
  const [activeRepairError, setActiveRepairError] = useState<DiagnosticLogEntry | null>(null);
  const [repairBusy, setRepairBusy] = useState<string | null>(null);
  const [repairMsg, setRepairMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [repairModelId, setRepairModelId] = useState('gemini-4-hydrogen');
  const [repairThinking, setRepairThinking] = useState<'LOW' | 'MEDIUM' | 'HIGH'>('HIGH');

  // AH ERROR AI ASSISTANT state
  const assistantRef = useRef<HTMLDivElement | null>(null);
  const [attachedError, setAttachedError] = useState<DiagnosticLogEntry | null>(null);
  const [assistantInput, setAssistantInput] = useState('');
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [assistantStatus, setAssistantStatus] = useState<{
    mode: string;
    providerStatus: string;
    modelId: string;
    geminiKeyPresent: boolean;
  } | null>(null);
  const [assistantMessages, setAssistantMessages] = useState<AssistantMessage[]>([
    {
      role: 'assistant',
      text: 'Assalam-o-Alaikum! Main AH ERROR AI Assistant hoon. Kisi bhi error card par "ASK AH ERROR AI" dabao ya neeche apna sawal Roman Urdu mein likho. Main exact root cause aur step-by-step fix bataunga.',
      createdAt: new Date().toISOString(),
    },
  ]);

  const loadDiagnostics = useCallback(async () => {
    try {
      const r = await apiFetch<{ diagnostics: DiagnosticLogEntry[] }>('/api/admin-center/diagnostics');
      setDiags(r.diagnostics || []);
      setActiveRepairError((prev) =>
        prev ? (r.diagnostics || []).find((d) => d.id === prev.id) || prev : null
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAiStatusSnapshot = useCallback(async () => {
    try {
      const ov = await apiFetch<{
        settings?: { aiModel?: string; aiThinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH' };
        aiHealth?: { status?: string; activeModelId?: string; geminiKeyPresent?: boolean };
      }>('/api/admin/overview');
      if (ov.settings?.aiModel) setRepairModelId(ov.settings.aiModel);
      if (ov.settings?.aiThinkingLevel) setRepairThinking(ov.settings.aiThinkingLevel);
      setAssistantStatus({
        mode: ov.aiHealth?.geminiKeyPresent ? 'LIVE_READY' : 'LOCAL_DIAGNOSTIC_FALLBACK',
        providerStatus: ov.aiHealth?.status || 'UNKNOWN',
        modelId: ov.aiHealth?.activeModelId || ov.settings?.aiModel || 'gemini-4-hydrogen',
        geminiKeyPresent: Boolean(ov.aiHealth?.geminiKeyPresent),
      });
    } catch {
      // non-fatal snapshot check
    }
  }, []);

  useEffect(() => {
    void loadDiagnostics();
    void loadAiStatusSnapshot();
    const onLiveErrorUpdate = () => {
      void loadDiagnostics();
      onErrorsUpdated?.();
    };
    window.addEventListener('ah:error-updated', onLiveErrorUpdate);
    return () => window.removeEventListener('ah:error-updated', onLiveErrorUpdate);
  }, [loadDiagnostics, loadAiStatusSnapshot, onErrorsUpdated]);

  const runProjectScan = async (runLiveAiTest = false) => {
    setScanning(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ report: ProjectErrorScanReport; diagnostics: DiagnosticLogEntry[] }>(
        '/api/admin-center/errors/scan',
        {
          method: 'POST',
          body: JSON.stringify({ recordDetected: true, runLiveAiTest }),
        }
      );
      setScanReport(res.report);
      setDiags(res.diagnostics || []);
      const failChecks = res.report.checks.filter((c) => c.status === 'FAIL').length;
      setNotice({
        kind: failChecks > 0 ? 'err' : 'ok',
        text: `Project scan complete: ${res.report.unresolvedCount} open error(s) (${res.report.criticalCount} critical), ${failChecks} failed subsystem check(s).`,
      });
      onErrorsUpdated?.();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Project scan failed.' });
    } finally {
      setScanning(false);
    }
  };

  const runScanAndFixAiErrors = async () => {
    setFixingAiAll(true);
    setNotice(null);
    try {
      const scanRes = await apiFetch<{ report: ProjectErrorScanReport; diagnostics: DiagnosticLogEntry[] }>(
        '/api/admin-center/errors/scan',
        {
          method: 'POST',
          body: JSON.stringify({ recordDetected: true, runLiveAiTest: true }),
        }
      );
      setScanReport(scanRes.report);
      let latestDiags = scanRes.diagnostics || [];
      const openAiErrors = latestDiags.filter((d) => !d.resolved && d.source === 'AI');
      let passedCount = 0;
      let failedCount = 0;

      for (const errItem of openAiErrors.slice(0, 5)) {
        const res = await apiFetch<{ ok: boolean; diagnostics: DiagnosticLogEntry[]; message?: string }>(
          `/api/admin-center/errors/${encodeURIComponent(errItem.id)}/repair-action`,
          {
            method: 'POST',
            body: JSON.stringify({ action: 'VERIFY_FIX' }),
          }
        );
        latestDiags = res.diagnostics || latestDiags;
        if (res.ok) passedCount += 1;
        else failedCount += 1;
      }

      setDiags(latestDiags);
      setNotice({
        kind: failedCount > 0 ? 'err' : 'ok',
        text:
          openAiErrors.length === 0
            ? 'No open AI errors found during scan.'
            : `AI verification sweep finished: ${passedCount} resolved after passing live check, ${failedCount} still failing (check GEMINI_API_KEY / error details).`,
      });
      await loadAiStatusSnapshot();
      onErrorsUpdated?.();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'AI scan & verify sweep failed.' });
    } finally {
      setFixingAiAll(false);
    }
  };

  const clearDiagnostics = async (scope: 'resolved' | 'all') => {
    try {
      const res = await apiFetch<{ removedCount: number; diagnostics: DiagnosticLogEntry[] }>(
        `/api/admin-center/diagnostics?scope=${scope}`,
        { method: 'DELETE' }
      );
      setDiags(res.diagnostics || []);
      setNotice({
        kind: 'info',
        text: `Cleared ${res.removedCount} ${scope === 'all' ? '' : 'resolved '}diagnostic entries.`,
      });
      onErrorsUpdated?.();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to clear diagnostics.' });
    }
  };

  const runRepairAction = async (
    entry: DiagnosticLogEntry,
    action: string,
    payload?: Record<string, unknown>
  ) => {
    setRepairBusy(action);
    setRepairMsg(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        message: string;
        diagnostic: DiagnosticLogEntry;
        diagnostics: DiagnosticLogEntry[];
      }>(`/api/admin-center/errors/${encodeURIComponent(entry.id)}/repair-action`, {
        method: 'POST',
        body: JSON.stringify({ action, payload }),
      });
      setDiags(res.diagnostics || []);
      setActiveRepairError(res.diagnostic || entry);
      setRepairMsg({ ok: res.ok, text: res.message });
      await loadAiStatusSnapshot();
      onErrorsUpdated?.();
    } catch (err) {
      setRepairMsg({ ok: false, text: err instanceof Error ? err.message : 'Repair action failed.' });
    } finally {
      setRepairBusy(null);
    }
  };

  const askAssistant = async (promptText?: string, targetError?: DiagnosticLogEntry | null) => {
    const errCtx = targetError !== undefined ? targetError : attachedError;
    const question = (promptText ?? assistantInput).trim();
    if (!question && !errCtx) return;

    const displayQuestion =
      question || `Explain error ${errCtx?.id} (${errCtx?.title || errCtx?.message}) in simple Roman Urdu.`;

    const nextHistory = [
      ...assistantMessages.slice(-8).map((m) => ({ role: m.role, text: m.text })),
    ];
    setAssistantMessages((prev) => [
      ...prev,
      { role: 'user', text: displayQuestion, createdAt: new Date().toISOString() },
    ]);
    if (!promptText) setAssistantInput('');
    setAssistantBusy(true);

    try {
      const res = await apiFetch<{
        reply: string;
        mode: 'LIVE_AI' | 'LOCAL_DIAGNOSTIC_FALLBACK';
        modelUsed: string;
        providerStatus: string;
        repairSteps: string[];
        proposedAction?: AssistantProposedAction;
        aiHealth?: { status: string; activeModelId: string; geminiKeyPresent: boolean };
      }>('/api/admin-center/errors/assistant', {
        method: 'POST',
        body: JSON.stringify({
          question: displayQuestion,
          errorId: errCtx?.id || undefined,
          history: nextHistory,
        }),
      });
      if (res.aiHealth) {
        setAssistantStatus({
          mode: res.mode,
          providerStatus: res.aiHealth.status,
          modelId: res.aiHealth.activeModelId,
          geminiKeyPresent: res.aiHealth.geminiKeyPresent,
        });
      }
      setAssistantMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.reply,
          mode: res.mode,
          modelUsed: res.modelUsed,
          repairSteps: res.repairSteps,
          proposedAction: res.proposedAction,
          createdAt: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setAssistantMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          mode: 'LOCAL_DIAGNOSTIC_FALLBACK',
          text: `Assistant request fail hui: ${err instanceof Error ? err.message : 'Network error'}`,
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setAssistantBusy(false);
    }
  };

  const handleAssistantAction = async (action: AssistantProposedAction) => {
    if (action.type === 'OPEN_AI_SETTINGS') {
      onJumpModule?.('21_ai_control');
      return;
    }
    if (action.type === 'SCAN_PROJECT') {
      await runProjectScan(false);
      return;
    }
    const target =
      attachedError ||
      diags.find((d) => !d.resolved && d.source === 'AI') ||
      diags.find((d) => !d.resolved);
    if (!target) {
      await runProjectScan(action.type === 'TEST_AI_CONNECTION');
      return;
    }
    setActiveRepairError(target);
    if (action.type === 'TEST_AI_CONNECTION') {
      await runRepairAction(target, 'TEST_AI_CONNECTION');
    } else if (action.type === 'TEST_AI_JSON') {
      await runRepairAction(target, 'TEST_AI_JSON');
    } else if (action.type === 'RECONNECT_FEEDS') {
      await runRepairAction(target, 'RECONNECT_FEED');
    } else if (action.type === 'CHECK_STORAGE') {
      await runRepairAction(target, 'TEST_STORAGE');
    }
  };

  const handleAskForCard = (entry: DiagnosticLogEntry) => {
    setAttachedError(entry);
    assistantRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    void askAssistant(
      `Bhai ye error (${entry.id}: ${entry.title || entry.source}) kyun aa raha hai aur iska step-by-step fix kya hai?`,
      entry
    );
  };

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return diags.filter((d) => {
      if (sourceFilter !== 'ALL' && d.source !== sourceFilter) return false;
      const lvl = d.level || (d.severity === 'ERROR' ? 'HIGH' : d.severity === 'WARN' ? 'MEDIUM' : 'LOW');
      if (levelFilter !== 'ALL' && lvl !== levelFilter) return false;
      const st = d.status || (d.resolved ? 'RESOLVED' : 'OPEN');
      if (statusFilter !== 'ALL' && st !== statusFilter) return false;
      if (!query) return true;
      return `${d.id} ${d.title || ''} ${d.message} ${d.context || ''} ${d.source} ${d.endpoint || ''} ${d.location || ''}`
        .toLowerCase()
        .includes(query);
    });
  }, [diags, q, sourceFilter, levelFilter, statusFilter]);

  const counts = useMemo(() => {
    const open = diags.filter((d) => !d.resolved);
    return {
      total: diags.length,
      open: open.length,
      critical: open.filter((d) => d.level === 'CRITICAL').length,
      resolved: diags.filter((d) => d.resolved).length,
    };
  }, [diags]);

  return (
    <div className="space-y-4">
      {/* Header & Top Scan Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E]">
            30 · AH Errors — Master Error Control Center
          </h2>
          <p className="text-xs text-[#A6A6A6]">
            Project-wide detection across Admin &amp; Trader panels, Roman Urdu AI diagnostics, and verified one-click repair workflows.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runProjectScan(false)}
            disabled={scanning}
            className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:border-[#D4AF37] text-xs font-mono font-bold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{scanning ? 'Scanning...' : 'SCAN COMPLETE PROJECT'}</span>
          </button>
          <button
            type="button"
            onClick={() => void runScanAndFixAiErrors()}
            disabled={fixingAiAll}
            className="h-8 px-3 rounded border border-[#00D68F]/50 bg-[#0B1C16] hover:border-[#00D68F] text-xs font-mono font-bold text-[#00D68F] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{fixingAiAll ? 'Verifying AI...' : 'SCAN & FIX ALL AI ERRORS'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadDiagnostics()}
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* AH ERROR AI ASSISTANT (Positioned at the very top of AH Errors) */}
      <div
        ref={assistantRef}
        className="bg-[#0D0D0D] border border-[#D4AF37]/50 rounded-lg p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#D4AF37]" />
            <span className="text-xs font-mono font-bold uppercase text-[#F5D76E]">
              AH ERROR AI ASSISTANT
            </span>
            <span className="text-[10px] font-mono text-[#A6A6A6]">(Roman Urdu Diagnostic Help)</span>
          </div>
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
              assistantStatus?.geminiKeyPresent && assistantStatus.mode !== 'LOCAL_DIAGNOSTIC_FALLBACK'
                ? 'bg-[#00D68F]/15 border-[#00D68F]/40 text-[#00D68F]'
                : 'bg-[#FF4D5A]/15 border-[#FF4D5A]/40 text-[#FF4D5A]'
            }`}
          >
            {assistantStatus?.geminiKeyPresent
              ? `${assistantStatus.modelId} · ${assistantStatus.providerStatus}`
              : 'LOCAL_DIAGNOSTIC_FALLBACK (GEMINI_API_KEY NOT SET)'}
          </span>
        </div>

        {attachedError && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#1A1710] border border-[#D4AF37]/40 text-[11px] font-mono">
            <span className="text-[#F5D76E]">
              Attached Error: <strong>{attachedError.id}</strong> — {attachedError.title || attachedError.source}
            </span>
            <button
              type="button"
              onClick={() => setAttachedError(null)}
              className="text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
          {assistantMessages.map((m, idx) => (
            <div
              key={`${idx}-${m.createdAt}`}
              className={`p-2.5 rounded border text-xs space-y-1.5 ${
                m.role === 'user'
                  ? 'bg-[#141414] border-[#302719] text-[#F5F5F5] ml-6'
                  : 'bg-[#050505] border-[#302719] text-[#E5E5E5] mr-4'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[#A6A6A6]">
                <span className={m.role === 'assistant' ? 'text-[#F5D76E] font-bold' : ''}>
                  {m.role === 'user' ? 'Admin' : 'AH ERROR AI'}
                </span>
                {m.mode && (
                  <span className={m.mode === 'LIVE_AI' ? 'text-[#00D68F]' : 'text-[#F5D76E]'}>
                    {m.mode === 'LIVE_AI' ? `LIVE · ${m.modelUsed}` : 'LOCAL DIAGNOSTIC FALLBACK'}
                  </span>
                )}
              </div>
              <div className="whitespace-pre-wrap leading-relaxed">{m.text}</div>
              {m.repairSteps && m.repairSteps.length > 0 && (
                <ol className="list-decimal list-inside space-y-0.5 text-[11px] font-mono text-[#D0D0D0] pt-1 border-t border-white/10">
                  {m.repairSteps.map((s, si) => (
                    <li key={si}>{s}</li>
                  ))}
                </ol>
              )}
              {m.proposedAction && (
                <button
                  type="button"
                  onClick={() => void handleAssistantAction(m.proposedAction!)}
                  className="mt-1 h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] cursor-pointer"
                >
                  {m.proposedAction.requiresApproval ? 'Approve & Run: ' : 'Run: '}
                  {m.proposedAction.label}
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {[
            'Ye error kyun aa raha hai?',
            'Isko fix kaise karna hai?',
            'Kya API key chahiye?',
            'Test kaise karun?',
          ].map((quick) => (
            <button
              key={quick}
              type="button"
              onClick={() => void askAssistant(quick)}
              disabled={assistantBusy}
              className="px-2.5 py-1 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
            >
              {quick}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askAssistant();
          }}
          className="flex gap-2"
        >
          <input
            value={assistantInput}
            onChange={(e) => setAssistantInput(e.target.value)}
            placeholder="Apna sawal Roman Urdu mein likhein (e.g. Gemini 4 Hydrogen fail kyun hai?)"
            className="flex-1 h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
          />
          <button
            type="submit"
            disabled={assistantBusy}
            className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{assistantBusy ? 'Thinking...' : 'Ask'}</span>
          </button>
        </form>
      </div>

      {notice && (
        <div
          className={`p-2.5 rounded border text-xs font-mono ${
            notice.kind === 'ok'
              ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
              : notice.kind === 'err'
              ? 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
              : 'bg-[#1A1710] border-[#D4AF37]/40 text-[#F5D76E]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono">
        <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
          <div className="text-[10px] text-[#A6A6A6]">TOTAL TRACKED</div>
          <div className="text-lg font-bold text-[#F5F5F5]">{counts.total}</div>
        </div>
        <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
          <div className="text-[10px] text-[#A6A6A6]">OPEN ERRORS</div>
          <div className="text-lg font-bold text-[#F5D76E]">{counts.open}</div>
        </div>
        <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
          <div className="text-[10px] text-[#A6A6A6]">CRITICAL</div>
          <div className="text-lg font-bold text-[#FF4D5A]">{counts.critical}</div>
        </div>
        <div className="p-3 rounded bg-[#0D0D0D] border border-[#302719]">
          <div className="text-[10px] text-[#A6A6A6]">RESOLVED</div>
          <div className="text-lg font-bold text-[#00D68F]">{counts.resolved}</div>
        </div>
      </div>

      {/* Project Scan Report */}
      {scanReport && (
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono font-bold uppercase text-[#F5D76E]">
              Latest Project Scan Report ({new Date(scanReport.scannedAt).toLocaleTimeString()})
            </span>
            <button
              type="button"
              onClick={() => setScanReport(null)}
              className="text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            >
              Hide
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {scanReport.checks.map((c, i) => (
              <div
                key={i}
                className="p-2 rounded bg-[#050505] border border-[#302719] text-[11px] font-mono flex items-start justify-between gap-2"
              >
                <div>
                  <div className="text-[#F5F5F5] font-semibold">{c.module}</div>
                  <div className="text-[#A6A6A6] text-[10px]">{c.detail}</div>
                </div>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
                    c.status === 'PASS'
                      ? 'bg-[#00D68F]/15 text-[#00D68F]'
                      : c.status === 'WARN'
                      ? 'bg-[#F5D76E]/15 text-[#F5D76E]'
                      : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                  }`}
                >
                  {c.status}
                </span>
              </div>
            ))}
          </div>
          {scanReport.rootCauseGroups.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-[#302719]">
              <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Root-Cause Groups</div>
              {scanReport.rootCauseGroups.map((g) => (
                <div key={g.key} className="p-2.5 rounded bg-[#050505] border border-[#302719] text-xs space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#F5D76E]">{g.title}</span>
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${LEVEL_STYLES[g.severity] || ''}`}>
                      {g.severity} · {g.count}x
                    </span>
                  </div>
                  <div className="text-[11px] text-[#D0D0D0]">{g.explanation}</div>
                  <div className="text-[10px] font-mono text-[#00D68F]">Fix: {g.requiredFix}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Filter & Clear Controls */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3 flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search error ID, message, endpoint..."
          className="flex-1 min-w-[180px] h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
        />
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="h-8 px-2 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
        >
          {['ALL', 'AI', 'FEED', 'WS', 'DB', 'AUTH', 'CLIENT', 'SERVER', 'SECURITY', 'PAYMENT'].map((s) => (
            <option key={s} value={s}>
              Source: {s}
            </option>
          ))}
        </select>
        <select
          value={levelFilter}
          onChange={(e) => setLevelFilter(e.target.value)}
          className="h-8 px-2 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
        >
          {['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((s) => (
            <option key={s} value={s}>
              Level: {s}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-8 px-2 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5D76E]"
        >
          {['ALL', 'OPEN', 'FIXING', 'TESTING', 'RESOLVED'].map((s) => (
            <option key={s} value={s}>
              Status: {s}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void clearDiagnostics('resolved')}
          className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
        >
          Clear Resolved
        </button>
        <button
          type="button"
          onClick={() => void clearDiagnostics('all')}
          className="h-8 px-2.5 rounded border border-[#FF4D5A]/40 bg-[#1A0D0E] hover:border-[#FF4D5A] text-[11px] font-mono text-[#FF4D5A] inline-flex items-center gap-1 cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
          <span>Clear All</span>
        </button>
      </div>

      {/* Error Cards List */}
      {loading ? (
        <div className="p-6 text-center text-xs font-mono text-[#A6A6A6]">Loading AH Errors...</div>
      ) : filtered.length === 0 ? (
        <div className="p-6 rounded-lg bg-[#0D0D0D] border border-[#302719] text-center text-xs font-mono text-[#00D68F]">
          <CheckCircle2 className="w-5 h-5 mx-auto mb-1.5" />
          No matching errors in AH Errors. Run "SCAN COMPLETE PROJECT" to verify all subsystems.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((entry) => {
            const lvl = entry.level || (entry.severity === 'ERROR' ? 'HIGH' : entry.severity === 'WARN' ? 'MEDIUM' : 'LOW');
            const st = entry.status || (entry.resolved ? 'RESOLVED' : 'OPEN');
            const expanded = showStackId === entry.id;
            return (
              <div
                key={entry.id}
                className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3.5 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                      <span className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#302719] text-[#F5D76E]">
                        {entry.id}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#302719] text-[#D0D0D0]">
                        {entry.source}
                      </span>
                      <span className={`px-1.5 py-0.5 rounded border ${LEVEL_STYLES[lvl] || ''}`}>{lvl}</span>
                      <span className={`px-1.5 py-0.5 rounded border ${STATUS_STYLES[st] || ''}`}>{st}</span>
                      {(entry.occurrences || 1) > 1 && (
                        <span className="px-1.5 py-0.5 rounded bg-[#1A1710] border border-[#D4AF37]/40 text-[#F5D76E]">
                          x{entry.occurrences}
                        </span>
                      )}
                      {entry.affectedUser && (
                        <span className="text-[#A6A6A6]">User: {entry.affectedUser}</span>
                      )}
                    </div>
                    <div className="text-sm font-semibold text-[#F5F5F5] flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#FF4D5A] shrink-0" />
                      <span>{entry.title || `${entry.source} Error`}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleAskForCard(entry)}
                      className="h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Bot className="w-3 h-3" />
                      <span>ASK AH ERROR AI</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRepairMsg(null);
                        setActiveRepairError(entry);
                      }}
                      className="h-7 px-2.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[10px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Wrench className="w-3 h-3" />
                      <span>SOLVE ERROR</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded bg-[#050505] border border-[#302719]">
                    <div className="text-[10px] font-mono text-[#A6A6A6]">WHY THIS HAPPENED</div>
                    <div className="text-[#E5E5E5] mt-0.5">{entry.whyHappened || entry.message}</div>
                  </div>
                  <div className="p-2 rounded bg-[#050505] border border-[#302719]">
                    <div className="text-[10px] font-mono text-[#A6A6A6]">REQUIRED TO FIX</div>
                    <div className="text-[#00D68F] mt-0.5">{entry.requiredFix || 'Open SOLVE ERROR to test and verify.'}</div>
                  </div>
                </div>

                <div className="text-[11px] font-mono text-[#A6A6A6] break-words">
                  <span className="text-[#F5F5F5]">Technical:</span> {entry.message}
                  {entry.location ? ` · Location: ${entry.location}` : ''}
                  {entry.endpoint ? ` · Endpoint: ${entry.endpoint}` : ''}
                  {entry.createdAt ? ` · ${new Date(entry.lastSeenAt || entry.createdAt).toLocaleString()}` : ''}
                </div>

                {entry.stack && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowStackId(expanded ? null : entry.id)}
                      className="text-[10px] font-mono text-[#D4AF37] inline-flex items-center gap-1 cursor-pointer"
                    >
                      {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      <span>{expanded ? 'Hide Stack Trace' : 'Show Stack Trace'}</span>
                    </button>
                    {expanded && (
                      <pre className="mt-1 p-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#A6A6A6] overflow-x-auto whitespace-pre-wrap">
                        {entry.stack}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Dedicated Type-Specific Repair Modal */}
      {activeRepairError && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-[#0D0D0D] border border-[#D4AF37]/60 rounded-xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[10px] font-mono text-[#D4AF37]">
                  REPAIR WINDOW · {activeRepairError.id} · {activeRepairError.source}
                </div>
                <h3 className="text-base font-bold text-[#F5F5F5]">
                  {activeRepairError.title || `${activeRepairError.source} Repair`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveRepairError(null)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded bg-[#050505] border border-[#302719] text-xs space-y-1">
              <div className="text-[#FF4D5A] font-mono text-[11px]">{activeRepairError.message}</div>
              {activeRepairError.whyHappened && (
                <div className="text-[#D0D0D0]">{activeRepairError.whyHappened}</div>
              )}
              <div className="text-[10px] font-mono text-[#A6A6A6]">
                Status: <strong className="text-[#F5D76E]">{activeRepairError.status || 'OPEN'}</strong>
                {activeRepairError.endpoint ? ` · Endpoint: ${activeRepairError.endpoint}` : ''}
              </div>
            </div>

            {activeRepairError.source === 'AI' && (
              <div className="space-y-3 p-3 rounded bg-[#050505] border border-[#302719]">
                <div className="flex items-center gap-2 text-xs font-mono text-[#F5D76E]">
                  <ShieldAlert className="w-4 h-4" />
                  <span>Gemini 4 Hydrogen Repair Controls (API key stays server-side in Secrets)</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Model ID</label>
                    <select
                      value={repairModelId}
                      onChange={(e) => setRepairModelId(e.target.value)}
                      className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5D76E]"
                    >
                      <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                      <option value="gemini-4-neon">gemini-4-neon</option>
                      <option value="gemini-4-carbon">gemini-4-carbon</option>
                      <option value="gemini-4-argon">gemini-4-argon</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">Thinking Level</label>
                    <select
                      value={repairThinking}
                      onChange={(e) => setRepairThinking(e.target.value as 'LOW' | 'MEDIUM' | 'HIGH')}
                      className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                    >
                      <option value="HIGH">HIGH</option>
                      <option value="MEDIUM">MEDIUM</option>
                      <option value="LOW">LOW</option>
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() =>
                      void runRepairAction(activeRepairError, 'SAVE_AI_CONFIG', {
                        aiModel: repairModelId,
                        aiThinkingLevel: repairThinking,
                      })
                    }
                    className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5F5F5] cursor-pointer"
                  >
                    {repairBusy === 'SAVE_AI_CONFIG' ? 'Saving...' : 'SAVE CONFIGURATION'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() =>
                      void runRepairAction(activeRepairError, 'TEST_AI_CONNECTION', { aiModel: repairModelId })
                    }
                    className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                  >
                    {repairBusy === 'TEST_AI_CONNECTION' ? 'Testing...' : 'TEST CONNECTION'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() =>
                      void runRepairAction(activeRepairError, 'TEST_AI_JSON', { aiModel: repairModelId })
                    }
                    className="h-8 px-3 rounded border border-[#00D68F]/50 bg-[#0B1C16] hover:border-[#00D68F] text-[11px] font-mono text-[#00D68F] cursor-pointer"
                  >
                    {repairBusy === 'TEST_AI_JSON' ? 'Testing JSON...' : 'RUN AI JSON TEST'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() => void runRepairAction(activeRepairError, 'VERIFY_FIX')}
                    className="h-8 px-3 rounded bg-[#D4AF37] text-[#050505] text-[11px] font-mono font-bold cursor-pointer"
                  >
                    {repairBusy === 'VERIFY_FIX' ? 'Verifying...' : 'VERIFY FIX'}
                  </button>
                </div>
              </div>
            )}

            {(activeRepairError.source === 'FEED' || activeRepairError.source === 'WS') && (
              <div className="space-y-2.5 p-3 rounded bg-[#050505] border border-[#302719]">
                <div className="flex items-center gap-2 text-xs font-mono text-[#F5D76E]">
                  <Wifi className="w-4 h-4" />
                  <span>Market Data &amp; WebSocket Repair Controls</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() => void runRepairAction(activeRepairError, 'RECONNECT_FEED')}
                    className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                  >
                    RECONNECT FEED
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() => void runRepairAction(activeRepairError, 'TEST_MARKET_DATA')}
                    className="h-8 px-3 rounded border border-[#302719] bg-[#141414] text-[11px] font-mono text-[#F5F5F5] cursor-pointer"
                  >
                    TEST MARKET DATA
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() => void runRepairAction(activeRepairError, 'TEST_WEBSOCKET')}
                    className="h-8 px-3 rounded border border-[#302719] bg-[#141414] text-[11px] font-mono text-[#F5F5F5] cursor-pointer"
                  >
                    TEST WEBSOCKET
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() => void runRepairAction(activeRepairError, 'VERIFY_LIVE_PRICE')}
                    className="h-8 px-3 rounded bg-[#00D68F] text-[#050505] text-[11px] font-mono font-bold cursor-pointer"
                  >
                    VERIFY LIVE PRICE
                  </button>
                </div>
              </div>
            )}

            {activeRepairError.source === 'DB' && (
              <div className="space-y-2.5 p-3 rounded bg-[#050505] border border-[#302719]">
                <div className="flex items-center gap-2 text-xs font-mono text-[#F5D76E]">
                  <Database className="w-4 h-4" />
                  <span>Storage &amp; Persistence Repair Controls</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() => void runRepairAction(activeRepairError, 'TEST_STORAGE')}
                    className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                  >
                    TEST STORAGE
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(repairBusy)}
                    onClick={() => void runRepairAction(activeRepairError, 'VERIFY_FIX')}
                    className="h-8 px-3 rounded bg-[#00D68F] text-[#050505] text-[11px] font-mono font-bold cursor-pointer"
                  >
                    VERIFY FIX
                  </button>
                </div>
              </div>
            )}

            {!['AI', 'FEED', 'WS', 'DB'].includes(activeRepairError.source) && (
              <div className="space-y-2.5 p-3 rounded bg-[#050505] border border-[#302719]">
                <div className="text-xs text-[#D0D0D0]">
                  Inspect the message/stack trace and verify the affected screen before marking this error resolved.
                </div>
                <button
                  type="button"
                  disabled={Boolean(repairBusy)}
                  onClick={() => void runRepairAction(activeRepairError, 'VERIFY_FIX')}
                  className="h-8 px-3 rounded bg-[#00D68F] text-[#050505] text-[11px] font-mono font-bold cursor-pointer"
                >
                  VERIFY FIX &amp; MARK RESOLVED
                </button>
              </div>
            )}

            {repairMsg && (
              <div
                className={`p-2.5 rounded border text-xs font-mono ${
                  repairMsg.ok
                    ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                    : 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
                }`}
              >
                {repairMsg.text}
              </div>
            )}

            {activeRepairError.repairHistory && activeRepairError.repairHistory.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-[#302719]">
                <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Repair History</div>
                <div className="max-h-36 overflow-y-auto space-y-1">
                  {activeRepairError.repairHistory.map((h, i) => (
                    <div
                      key={i}
                      className="p-2 rounded bg-[#050505] border border-[#302719] text-[10px] font-mono flex items-start justify-between gap-2"
                    >
                      <div>
                        <span className="text-[#F5D76E] font-bold">{h.action}</span>: {h.detail}
                        <div className="text-[#A6A6A6]">
                          {h.actor} · {new Date(h.at).toLocaleString()}
                        </div>
                      </div>
                      <span
                        className={
                          h.result === 'PASSED'
                            ? 'text-[#00D68F]'
                            : h.result === 'FAILED'
                            ? 'text-[#FF4D5A]'
                            : 'text-[#F5D76E]'
                        }
                      >
                        {h.result}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
