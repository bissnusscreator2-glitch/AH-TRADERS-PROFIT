import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Folder,
  HelpCircle,
  Play,
  Plus,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  IdeTerminalProfile,
  IdeTerminalSession,
  PowerShellBackendStatus,
} from './AdminIdeTypes';

interface Props {
  onStatusChange?: (status: PowerShellBackendStatus | null) => void;
  onProblemsRefresh?: () => void;
  onLog: (line: string) => void;
  externalRunRequest?: { seq: number; command: string; profile?: IdeTerminalProfile } | null;
}

export default function AdminIdeTerminalPanel({
  onStatusChange,
  onProblemsRefresh,
  onLog,
  externalRunRequest,
}: Props) {
  const [backendStatus, setBackendStatus] = useState<PowerShellBackendStatus | null>(null);
  const [sessions, setSessions] = useState<IdeTerminalSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [newProfile, setNewProfile] = useState<IdeTerminalProfile>('powershell');
  const [commandInput, setCommandInput] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showSetupHelp, setShowSetupHelp] = useState(false);

  const outputEndRef = useRef<HTMLDivElement>(null);
  const lastSeqRef = useRef<number>(0);

  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;

  const loadBackendStatus = useCallback(async () => {
    try {
      const res = await apiFetch<PowerShellBackendStatus & { ok: boolean }>('/api/admin/ide/powershell/status');
      setBackendStatus(res);
      onStatusChange?.(res);
    } catch (err) {
      const fallback: PowerShellBackendStatus = {
        connected: false,
        mode: 'disconnected',
        statusLabel: 'POWERSHELL BACKEND NOT CONNECTED',
        hostPlatform: 'unknown',
        projectRootName: 'workspace',
        localGitPresent: false,
        agentUrlConfigured: false,
        agentTokenConfigured: false,
        agentHealthy: false,
        agentError: err instanceof Error ? err.message : 'Unable to query PowerShell backend status.',
        timeoutMs: 120_000,
        allowedCommands: [],
        requiredEnvVars: ['POWERSHELL_AGENT_URL', 'POWERSHELL_AGENT_TOKEN'],
        setupHint: 'Configure server-side POWERSHELL_AGENT_URL and POWERSHELL_AGENT_TOKEN.',
      };
      setBackendStatus(fallback);
      onStatusChange?.(fallback);
    }
  }, [onStatusChange]);

  const createSession = useCallback(
    async (profile: IdeTerminalProfile, customName?: string): Promise<IdeTerminalSession | null> => {
      try {
        const res = await apiFetch<{ ok: boolean; session: IdeTerminalSession }>('/api/admin/ide/powershell/sessions', {
          method: 'POST',
          body: JSON.stringify({ profile, name: customName }),
        });
        setSessions((prev) => [...prev, res.session]);
        setActiveSessionId(res.session.id);
        setErrorMsg(null);
        onLog(`[TERMINAL] Opened session "${res.session.name}" (${profile}).`);
        return res.session;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Could not create terminal session.');
        return null;
      }
    },
    [onLog]
  );

  const loadSessions = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok: boolean; sessions: IdeTerminalSession[] }>('/api/admin/ide/powershell/sessions');
      if (res.sessions && res.sessions.length > 0) {
        setSessions(res.sessions);
        setActiveSessionId((prev) => (prev && res.sessions.some((s) => s.id === prev) ? prev : res.sessions[0].id));
      } else {
        // Initialize one PowerShell session by default (honestly displays NOT CONNECTED if agent unset)
        await createSession('powershell', 'PowerShell 1');
      }
    } catch {
      // ignore initial error
    }
  }, [createSession]);

  useEffect(() => {
    void loadBackendStatus();
    void loadSessions();
  }, [loadBackendStatus, loadSessions]);

  useEffect(() => {
    outputEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeSession?.entries.length]);

  const runCommandInSession = useCallback(
    async (targetSession: IdeTerminalSession, rawCommand: string) => {
      const trimmed = rawCommand.trim();
      if (!trimmed) return;
      setRunning(true);
      setErrorMsg(null);
      setCmdHistory((prev) => [trimmed, ...prev.filter((c) => c !== trimmed)].slice(0, 40));
      setHistoryIdx(-1);
      onLog(`[TERMINAL:${targetSession.name}] Running "${trimmed}"...`);

      try {
        const res = await apiFetch<{
          ok: boolean;
          error?: string;
          session: IdeTerminalSession;
        }>(`/api/admin/ide/powershell/sessions/${encodeURIComponent(targetSession.id)}/run`, {
          method: 'POST',
          body: JSON.stringify({ command: trimmed }),
          signal: AbortSignal.timeout(135_000),
        });
        if (res.session) {
          setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
        }
        if (!res.ok && res.error) {
          setErrorMsg(res.error);
        }
        if (/tsc|build/i.test(trimmed)) {
          onProblemsRefresh?.();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Command execution failed.';
        setErrorMsg(msg);
        onLog(`[TERMINAL:ERROR] ${msg}`);
        // Refresh session state in case server completed/stopped
        try {
          const poll = await apiFetch<{ ok: boolean; session: IdeTerminalSession }>(
            `/api/admin/ide/powershell/sessions/${encodeURIComponent(targetSession.id)}`
          );
          if (poll.session) {
            setSessions((prev) => prev.map((s) => (s.id === poll.session.id ? poll.session : s)));
          }
        } catch {
          // ignore
        }
      } finally {
        setRunning(false);
      }
    },
    [onLog, onProblemsRefresh]
  );

  // Allow IDE toolbar buttons (Typecheck / Build) to run directly in a real terminal session
  useEffect(() => {
    if (!externalRunRequest || externalRunRequest.seq === lastSeqRef.current) return;
    lastSeqRef.current = externalRunRequest.seq;
    const desiredProfile: IdeTerminalProfile = externalRunRequest.profile || (backendStatus?.connected ? 'powershell' : 'server-checks');
    void (async () => {
      let target = sessions.find((s) => s.profile === desiredProfile && !s.runningEntryId) || null;
      if (!target) {
        target = await createSession(desiredProfile, desiredProfile === 'powershell' ? 'PowerShell' : 'Server Checks');
      }
      if (target) {
        setActiveSessionId(target.id);
        await runCommandInSession(target, externalRunRequest.command);
      }
    })();
  }, [externalRunRequest, backendStatus?.connected, sessions, createSession, runCommandInSession]);

  const handleStop = async () => {
    if (!activeSession) return;
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        `/api/admin/ide/powershell/sessions/${encodeURIComponent(activeSession.id)}/stop`,
        { method: 'POST' }
      );
      onLog(`[TERMINAL] ${res.message}`);
      const poll = await apiFetch<{ ok: boolean; session: IdeTerminalSession }>(
        `/api/admin/ide/powershell/sessions/${encodeURIComponent(activeSession.id)}`
      );
      setSessions((prev) => prev.map((s) => (s.id === poll.session.id ? poll.session : s)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to stop process.');
    } finally {
      setRunning(false);
    }
  };

  const handleClear = async () => {
    if (!activeSession) return;
    try {
      const res = await apiFetch<{ ok: boolean; session: IdeTerminalSession }>(
        `/api/admin/ide/powershell/sessions/${encodeURIComponent(activeSession.id)}/clear`,
        { method: 'POST' }
      );
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to clear terminal.');
    }
  };

  const handleCloseSession = async (sessionId: string) => {
    try {
      await apiFetch(`/api/admin/ide/powershell/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
      const next = sessions.filter((s) => s.id !== sessionId);
      setSessions(next);
      if (activeSessionId === sessionId) {
        setActiveSessionId(next.length > 0 ? next[next.length - 1].id : null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not close session.');
    }
  };

  const quickCommands = (backendStatus?.allowedCommands || []).filter((c) =>
    activeSession ? c.profiles.includes(activeSession.profile) : true
  );

  const isRunningActive = Boolean(activeSession?.runningEntryId) || running;

  return (
    <div className="ah-ide-terminal flex flex-col h-full min-h-0 font-mono text-[11px] bg-[#060606]">
      {/* Terminal Top Bar: Connection Badge + Session Tabs + New Terminal */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 border-b border-[#221D15] bg-[#0B0B0B] shrink-0">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          {backendStatus?.connected ? (
            <span className="px-2 py-0.5 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F] text-[10px] font-bold inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              <span>{backendStatus.statusLabel}</span>
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded border border-[#F59E0B]/40 bg-[#1A1308] text-[#FBBF24] text-[10px] font-bold inline-flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" />
              <span>POWERSHELL BACKEND NOT CONNECTED</span>
            </span>
          )}

          {/* Session Tabs */}
          <div className="flex items-center gap-1 overflow-x-auto">
            {sessions.map((s) => (
              <div
                key={s.id}
                onClick={() => {
                  setActiveSessionId(s.id);
                  setErrorMsg(null);
                }}
                className={`px-2 py-0.5 rounded border inline-flex items-center gap-1.5 text-[10px] cursor-pointer shrink-0 ${
                  s.id === activeSessionId
                    ? 'border-[#D4AF37]/70 bg-[#1A1710] text-[#F5D76E]'
                    : 'border-[#252018] bg-[#070707] text-[#A6A6A6] hover:text-[#E5E5E5]'
                }`}
              >
                <Terminal className="w-3 h-3" />
                <span>{s.name}</span>
                <span className="text-[9px] opacity-70">
                  {s.profile === 'powershell' ? 'PS' : 'SRV'}
                </span>
                {s.runningEntryId && <span className="w-1.5 h-1.5 rounded-full bg-[#00D68F] animate-pulse" />}
                {sessions.length > 1 && (
                  <button
                    type="button"
                    title="Close session"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCloseSession(s.id);
                    }}
                    className="hover:text-[#FF4D5A] cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Profile & Session Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          <select
            value={newProfile}
            onChange={(e) => setNewProfile(e.target.value as IdeTerminalProfile)}
            className="h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#E5E5E5]"
            title="Profile for new terminal"
          >
            <option value="powershell">Windows PowerShell</option>
            <option value="server-checks">Server Checks (Allowlisted)</option>
          </select>
          <button
            type="button"
            onClick={() => void createSession(newProfile)}
            className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] inline-flex items-center gap-1 cursor-pointer"
            title="New Terminal Session"
          >
            <Plus className="w-3 h-3" />
            <span>New</span>
          </button>
          <button
            type="button"
            disabled={!isRunningActive}
            onClick={() => void handleStop()}
            className="h-6 px-2 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 hover:bg-[#FF4D5A]/20 text-[#FF4D5A] text-[10px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-35"
            title="Stop Running Process"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
            <span>Stop</span>
          </button>
          <button
            type="button"
            disabled={!activeSession}
            onClick={() => void handleClear()}
            className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#E5E5E5] text-[10px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-35"
            title="Clear Terminal Output"
          >
            <Trash2 className="w-3 h-3" />
            <span>Clear</span>
          </button>
          <button
            type="button"
            onClick={() => void loadBackendStatus()}
            className="h-6 w-6 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] inline-flex items-center justify-center cursor-pointer"
            title="Check PowerShell Backend Status"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setShowSetupHelp((v) => !v)}
            className={`h-6 w-6 rounded border inline-flex items-center justify-center cursor-pointer ${
              showSetupHelp ? 'border-[#D4AF37] text-[#F5D76E] bg-[#1A1710]' : 'border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E]'
            }`}
            title="Windows PowerShell Setup Instructions"
          >
            <HelpCircle className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Disconnected / Setup Help Notice */}
      {((activeSession?.profile === 'powershell' && !backendStatus?.connected) || showSetupHelp) && (
        <div className="px-3 py-2 border-b border-[#F59E0B]/30 bg-[#151007] text-[10px] text-[#E5E5E5] flex flex-wrap items-start justify-between gap-2 shrink-0">
          <div className="space-y-0.5 max-w-4xl">
            <div className="text-[#FBBF24] font-bold">
              {backendStatus?.connected
                ? `Connected: ${backendStatus.agentShell || 'Windows PowerShell'} (${backendStatus.agentCwd || ''})`
                : 'POWERSHELL BACKEND NOT CONNECTED — Browser preview cannot run commands directly on your Windows PC.'}
            </div>
            <div className="text-[#C8C8C8] leading-relaxed">
              To run real allowlisted PowerShell commands on Windows, start{' '}
              <code className="text-[#F5D76E]">desktop/powershell-agent/ah-powershell-agent.mjs</code> with{' '}
              <code className="text-[#F5D76E]">AH_PS_AGENT_TOKEN</code> (32+ chars) and set server-side{' '}
              <code className="text-[#F5D76E]">POWERSHELL_AGENT_URL</code> &amp;{' '}
              <code className="text-[#F5D76E]">POWERSHELL_AGENT_TOKEN</code>. See{' '}
              <code className="text-[#F5D76E]">desktop/powershell-agent/README_POWERSHELL_AGENT.md</code>.
            </div>
            {backendStatus?.agentError && !backendStatus.connected && (
              <div className="text-[#FBBF24]/90">{backendStatus.agentError}</div>
            )}
          </div>
          {!backendStatus?.connected && activeSession?.profile === 'powershell' && (
            <button
              type="button"
              onClick={() => void createSession('server-checks', 'Server Checks')}
              className="px-2.5 py-1 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold text-[10px] cursor-pointer shrink-0"
            >
              Open Server Checks Tab
            </button>
          )}
        </div>
      )}

      {/* Working Directory & Quick Allowlisted Commands */}
      <div className="px-2.5 py-1 border-b border-[#1E1A14] bg-[#080808] flex flex-wrap items-center justify-between gap-2 text-[10px] shrink-0">
        <div className="flex items-center gap-1.5 text-[#A6A6A6] min-w-0">
          <Folder className="w-3 h-3 text-[#D4AF37] shrink-0" />
          <span className="truncate" title={activeSession?.cwd || ''}>
            {activeSession?.cwd || 'No session'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {quickCommands.map((qc) => (
            <button
              key={qc.id}
              type="button"
              disabled={!activeSession || isRunningActive}
              title={qc.description}
              onClick={() => activeSession && void runCommandInSession(activeSession, qc.command)}
              className="px-1.5 py-0.5 rounded border border-[#2D261A] bg-[#0E0E0E] hover:border-[#D4AF37] text-[#F5D76E] text-[9px] cursor-pointer disabled:opacity-35"
            >
              {qc.command}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Output Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-2.5 select-text">
        {errorMsg && (
          <div className="p-2 rounded border border-[#FF4D5A]/40 bg-[#1B0A0C] text-[#FF4D5A] text-[10px] whitespace-pre-wrap break-words">
            {errorMsg}
          </div>
        )}

        {!activeSession || activeSession.entries.length === 0 ? (
          <div className="text-[#8E8E8E] text-[10px] leading-relaxed">
            {activeSession?.profile === 'powershell'
              ? 'PowerShell session ready. No commands have been simulated — real output appears only when the authorized Windows companion agent is connected.'
              : 'Server Checks session ready. Click a quick command or enter an allowlisted command below to execute real build, lint, or type checks on this server.'}
          </div>
        ) : (
          activeSession.entries.map((entry) => (
            <div key={entry.id} className="rounded border border-[#221D15] bg-[#040404] overflow-hidden">
              <div className="px-2.5 py-1 bg-[#0C0C0C] border-b border-[#1E1A14] flex flex-wrap items-center justify-between gap-2 text-[10px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[#D4AF37] font-bold">
                    {entry.profile === 'powershell' ? 'PS>' : '$'}
                  </span>
                  <span className="text-[#F5D76E] font-bold truncate">{entry.command}</span>
                  <span className="text-[#777777] text-[9px]">({entry.backend})</span>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-[9px]">
                  <span
                    className={
                      entry.status === 'RUNNING'
                        ? 'text-[#F5D76E] font-bold'
                        : entry.status === 'COMPLETED'
                          ? 'text-[#00D68F] font-bold'
                          : 'text-[#FF4D5A] font-bold'
                    }
                  >
                    {entry.status}
                    {entry.exitCode !== null ? ` · exit ${entry.exitCode}` : ''}
                  </span>
                  {typeof entry.durationMs === 'number' && (
                    <span className="text-[#8E8E8E]">{entry.durationMs}ms</span>
                  )}
                </div>
              </div>
              <div className="p-2 space-y-1.5 text-[10px] leading-relaxed">
                {entry.stdout && (
                  <pre className="whitespace-pre-wrap break-words text-[#D4D4D4]">{entry.stdout}</pre>
                )}
                {entry.stderr && (
                  <pre className="whitespace-pre-wrap break-words text-[#FF8A92]">{entry.stderr}</pre>
                )}
                {!entry.stdout && !entry.stderr && entry.status === 'RUNNING' && (
                  <div className="text-[#F5D76E]">Executing...</div>
                )}
                {!entry.stdout && !entry.stderr && entry.status !== 'RUNNING' && (
                  <div className="text-[#666666]">(no output)</div>
                )}
              </div>
            </div>
          ))
        )}
        <div ref={outputEndRef} />
      </div>

      {/* Command Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (activeSession && commandInput.trim() && !isRunningActive) {
            const cmd = commandInput;
            setCommandInput('');
            void runCommandInSession(activeSession, cmd);
          }
        }}
        className="px-2.5 py-1.5 border-t border-[#221D15] bg-[#0B0B0B] flex items-center gap-2 shrink-0"
      >
        <span className="text-[#D4AF37] font-bold text-[11px] shrink-0">
          {activeSession?.profile === 'powershell' ? 'PS>' : '$'}
        </span>
        <input
          type="text"
          value={commandInput}
          disabled={!activeSession || isRunningActive}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && cmdHistory.length > 0) {
              e.preventDefault();
              const nextIdx = Math.min(cmdHistory.length - 1, historyIdx + 1);
              setHistoryIdx(nextIdx);
              setCommandInput(cmdHistory[nextIdx]);
            } else if (e.key === 'ArrowDown' && historyIdx >= 0) {
              e.preventDefault();
              const nextIdx = historyIdx - 1;
              setHistoryIdx(nextIdx);
              setCommandInput(nextIdx >= 0 ? cmdHistory[nextIdx] : '');
            }
          }}
          placeholder={
            activeSession?.profile === 'powershell'
              ? 'Allowlisted command (e.g. npm run build, npx tsc --noEmit, git status)...'
              : 'Allowlisted server check (e.g. npx tsc --noEmit, npm run build, npm run lint)...'
          }
          className="flex-1 h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[11px] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37] disabled:opacity-45"
        />
        <button
          type="submit"
          disabled={!activeSession || isRunningActive || !commandInput.trim()}
          className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold text-[10px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-35 shrink-0"
        >
          <Play className="w-3 h-3" />
          <span>Run</span>
        </button>
      </form>
    </div>
  );
}
