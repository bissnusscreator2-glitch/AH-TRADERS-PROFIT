import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Code2,
  Eye,
  History,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  AdminRepairNotification,
  ApiHealthProbeRow,
  AutoRepairCounts,
  AutoRepairSettings,
  AutoRepairSummaryResponse,
  RepairBackupSnapshot,
  SelfHealingErrorRecord,
} from '../../types/autoRepair';

const CATEGORIES = [
  'ALL',
  'FRONTEND_REACT',
  'BACKEND_NODE',
  'TYPESCRIPT_COMPILE',
  'API_CONNECTION',
  'API_AUTH',
  'GEMINI_AI',
  'MARKET_DATA_WS',
  'BINANCE_FEED',
  'EXNESS_FEED',
  'TRADING_ENGINE',
  'ICT_ANALYSIS',
  'ORDER_EXECUTION',
  'DATABASE',
  'CONFIG_ENV',
  'NETWORK_TIMEOUT',
  'UNKNOWN',
];

const STATUSES = [
  'ALL',
  'DETECTED',
  'DIAGNOSING',
  'PATCH_PENDING_APPROVAL',
  'AUTO_FIXED',
  'VERIFIED',
  'REPAIR_FAILED',
  'ADMIN_ACTION_REQUIRED',
  'ROLLED_BACK',
  'IGNORED',
];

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

function statusBadgeCls(status: string): string {
  switch (status) {
    case 'AUTO_FIXED':
    case 'VERIFIED':
      return 'bg-[#00D68F]/15 text-[#00D68F] border-[#00D68F]/50';
    case 'PATCH_PENDING_APPROVAL':
    case 'DIAGNOSING':
      return 'bg-[#D4AF37]/15 text-[#F5D76E] border-[#D4AF37]/50';
    case 'ROLLED_BACK':
    case 'ADMIN_ACTION_REQUIRED':
    case 'REPAIR_FAILED':
      return 'bg-[#FF4D5A]/15 text-[#FF4D5A] border-[#FF4D5A]/50';
    case 'IGNORED':
      return 'bg-[#1F1B14] text-[#A6A6A6] border-[#302719]';
    default:
      return 'bg-[#F59E0B]/15 text-[#FBBF24] border-[#F59E0B]/50';
  }
}

export function AdminAutoRepairCenter() {
  const [records, setRecords] = useState<SelfHealingErrorRecord[]>([]);
  const [counts, setCounts] = useState<AutoRepairCounts>({
    total: 0,
    open: 0,
    autoFixed: 0,
    pendingApproval: 0,
    actionRequired: 0,
    rolledBack: 0,
    ignored: 0,
    financialSensitive: 0,
  });
  const [settings, setSettings] = useState<AutoRepairSettings>({
    autoDiagnoseEnabled: true,
    autoApplySafePatches: false,
    tradingExecutionPaused: false,
    tradingPauseReason: null,
    tradingPausedAt: null,
    maxAutoAttemptsPerCause: 1,
  });
  const [backups, setBackups] = useState<RepairBackupSnapshot[]>([]);
  const [notifications, setNotifications] = useState<AdminRepairNotification[]>([]);
  const [protectedRules, setProtectedRules] = useState<string[]>([]);
  const [lastTypeCheck, setLastTypeCheck] = useState<AutoRepairSummaryResponse['lastTypeCheck']>({
    ranAt: null,
    ok: null,
    errorCount: 0,
    output: '',
  });
  const [apiProbes, setApiProbes] = useState<ApiHealthProbeRow[]>([]);

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [detailRec, setDetailRec] = useState<SelfHealingErrorRecord | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrMsg('');
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      const res = await apiFetch<AutoRepairSummaryResponse>(
        `/api/admin/auto-repair/summary?${qs.toString()}`
      );
      setRecords(res.records || []);
      setCounts(res.counts);
      setSettings(res.settings);
      setBackups(res.backups || []);
      setNotifications(res.notifications || []);
      setProtectedRules(res.protectedRules || []);
      setLastTypeCheck(res.lastTypeCheck || { ranAt: null, ok: null, errorCount: 0, output: '' });
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to load AI Auto Repair Center');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, searchQuery, statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onLive = () => void loadAll();
    window.addEventListener('ah:auto-repair-updated', onLive);
    window.addEventListener('ah:auto-repair-notification', onLive);
    return () => {
      window.removeEventListener('ah:auto-repair-updated', onLive);
      window.removeEventListener('ah:auto-repair-notification', onLive);
    };
  }, [loadAll]);

  const updateSettings = async (patch: Partial<AutoRepairSettings>) => {
    setBusyKey('settings');
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; settings: AutoRepairSettings }>(
        '/api/admin/auto-repair/settings',
        { method: 'PATCH', body: JSON.stringify(patch) }
      );
      setSettings(res.settings);
      setNotice('Safety and auto-repair settings saved.');
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Failed to save settings');
    } finally {
      setBusyKey(null);
    }
  };

  const runAction = async (
    key: string,
    url: string,
    method: 'POST' = 'POST',
    successMsg?: string
  ) => {
    setBusyKey(key);
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<Record<string, unknown>>(url, { method });
      if (successMsg) setNotice(successMsg);
      else if (typeof res.message === 'string') setNotice(res.message);
      await loadAll();
      if (detailRec && res.record && typeof res.record === 'object') {
        setDetailRec(res.record as SelfHealingErrorRecord);
      }
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'Operation failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunTypeCheck = async () => {
    setBusyKey('tsc');
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        errorCount: number;
        output: string;
        ingested: number;
      }>('/api/admin/auto-repair/scan-tsc', { method: 'POST' });
      setNotice(
        res.errorCount === 0
          ? 'TypeScript verification passed with 0 errors.'
          : `TypeScript scan found ${res.errorCount} error(s); ${res.ingested} logged to Auto Repair Center.`
      );
      await loadAll();
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'TypeScript scan failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerifyApis = async () => {
    setBusyKey('apis');
    setNotice('');
    setErrMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; probes: ApiHealthProbeRow[] }>(
        '/api/admin/auto-repair/verify-apis',
        { method: 'POST' }
      );
      setApiProbes(res.probes || []);
      setNotice('API connectivity verification finished.');
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : 'API verification failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissNotif = async (id: string) => {
    try {
      await apiFetch(`/api/admin/auto-repair/notifications/${encodeURIComponent(id)}/dismiss`, {
        method: 'POST',
      });
      setNotifications((prev) => prev.filter((n) => n.id !== id));
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-4">
      {/* Structured Admin Notifications (Exact Format Required) */}
      {notifications.length > 0 && (
        <div className="space-y-2">
          {notifications.slice(0, 4).map((n) => {
            const ok = n.type === 'AUTO_REPAIR_SUCCESS';
            return (
              <div
                key={n.id}
                className={`rounded-lg border p-3.5 text-xs font-mono space-y-1 ${
                  ok
                    ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#E5FFF5]'
                    : 'border-[#F59E0B]/60 bg-[#1A150B] text-[#FFF8E7]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`font-bold flex items-center gap-1.5 ${
                      ok ? 'text-[#00D68F]' : 'text-[#FBBF24]'
                    }`}
                  >
                    {ok ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{n.title}</span>
                    <span className="text-[10px] text-[#A6A6A6] font-normal">
                      · {n.errorId} · {fmtTime(n.createdAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDismissNotif(n.id)}
                    className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    title="Dismiss"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">Original error: </span>
                  <span className="break-words">{n.originalError}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">Root cause: </span>
                  <span>{n.rootCause}</span>
                </div>
                {ok ? (
                  <>
                    <div>
                      <span className="text-[#A6A6A6]">Solution applied: </span>
                      <span>{n.solutionOrAttempt}</span>
                    </div>
                    <div className="text-[#00D68F] font-bold">Verification: {n.verification}</div>
                  </>
                ) : (
                  <>
                    <div>
                      <span className="text-[#A6A6A6]">Gemini repair attempt: </span>
                      <span>{n.solutionOrAttempt}</span>
                    </div>
                    {n.failureReason && (
                      <div>
                        <span className="text-[#A6A6A6]">Why repair failed: </span>
                        <span className="text-[#FF8A94]">{n.failureReason}</span>
                      </div>
                    )}
                    {n.manualFix && (
                      <div>
                        <span className="text-[#A6A6A6]">Recommended manual fix: </span>
                        <span className="text-[#F5D76E]">{n.manualFix}</span>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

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

      {/* Safety Controls & Diagnostics Bar */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#D4AF37]" />
              <h4 className="font-mono text-xs font-bold text-[#F5D76E]">
                AI ERROR MONITOR &amp; AUTO REPAIR
              </h4>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleRunTypeCheck()}
                disabled={busyKey === 'tsc'}
                className="h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#141414] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
              >
                <Code2 className="w-3 h-3" />
                <span>{busyKey === 'tsc' ? 'Scanning...' : 'TypeScript Scan'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleVerifyApis()}
                disabled={busyKey === 'apis'}
                className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
              >
                <Activity className="w-3 h-3 text-[#00D68F]" />
                <span>{busyKey === 'apis' ? 'Checking...' : 'Verify APIs'}</span>
              </button>
              <button
                type="button"
                onClick={() => void loadAll()}
                disabled={loading}
                className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[10px] font-mono text-[#A6A6A6] inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {/* KPI Counters */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 font-mono text-xs">
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">TOTAL</div>
              <div className="text-base font-bold text-[#F5F5F5]">{counts.total}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">OPEN</div>
              <div className="text-base font-bold text-[#FBBF24]">{counts.open}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">AUTO FIXED</div>
              <div className="text-base font-bold text-[#00D68F]">{counts.autoFixed}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">APPROVAL</div>
              <div className="text-base font-bold text-[#F5D76E]">{counts.pendingApproval}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">ACTION REQ</div>
              <div className="text-base font-bold text-[#FF4D5A]">{counts.actionRequired}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">ROLLED BACK</div>
              <div className="text-base font-bold text-[#FF8A94]">{counts.rolledBack}</div>
            </div>
            <div className="rounded border border-[#302719] bg-[#050505] p-2">
              <div className="text-[9px] text-[#A6A6A6]">PROTECTED</div>
              <div className="text-base font-bold text-[#D4AF37]">{counts.financialSensitive}</div>
            </div>
          </div>

          <div className="text-[10px] font-mono text-[#A6A6A6] flex flex-wrap items-center gap-3">
            <span>
              Last TypeScript Check:{' '}
              <span className={lastTypeCheck.ok === true ? 'text-[#00D68F]' : lastTypeCheck.ok === false ? 'text-[#FF4D5A]' : 'text-[#F5F5F5]'}>
                {lastTypeCheck.ranAt
                  ? `${lastTypeCheck.ok ? 'PASSED' : `FAILED (${lastTypeCheck.errorCount})`} · ${fmtTime(lastTypeCheck.ranAt)}`
                  : 'Not run yet'}
              </span>
            </span>
          </div>

          {/* API Probes */}
          {apiProbes.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              {apiProbes.map((p) => (
                <div
                  key={p.service}
                  className="rounded border border-[#302719] bg-[#050505] p-2 text-[10px] font-mono"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#F5F5F5]">{p.service}</span>
                    <span
                      className={
                        p.status === 'HEALTHY'
                          ? 'text-[#00D68F]'
                          : p.status === 'DEGRADED'
                          ? 'text-[#FBBF24]'
                          : 'text-[#FF4D5A]'
                      }
                    >
                      {p.status}
                    </span>
                  </div>
                  <div className="text-[#A6A6A6] mt-0.5 break-words">{p.detail}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Trading Safety & Auto-Repair Toggles */}
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-bold text-[#F5D76E] flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-[#D4AF37]" />
              TRADING SAFETY SHIELD
            </span>
            <span
              className={`px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold ${
                settings.tradingExecutionPaused
                  ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                  : 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
              }`}
            >
              {settings.tradingExecutionPaused ? 'NEW TRADES PAUSED' : 'EXECUTION ACTIVE'}
            </span>
          </div>

          <button
            type="button"
            disabled={busyKey === 'settings'}
            onClick={() =>
              void updateSettings({ tradingExecutionPaused: !settings.tradingExecutionPaused })
            }
            className={`w-full h-8 px-3 rounded border font-mono text-[10px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
              settings.tradingExecutionPaused
                ? 'border-[#00D68F]/60 bg-[#0B1C16] text-[#00D68F]'
                : 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
            }`}
          >
            {settings.tradingExecutionPaused ? (
              <>
                <PlayCircle className="w-3.5 h-3.5" />
                <span>Resume New Trade Execution</span>
              </>
            ) : (
              <>
                <PauseCircle className="w-3.5 h-3.5" />
                <span>Pause New Trades (Keep Positions)</span>
              </>
            )}
          </button>

          <label className="flex items-start justify-between gap-2 cursor-pointer p-2 rounded border border-[#302719] bg-[#050505]">
            <div>
              <div className="text-[11px] font-semibold text-[#F5F5F5]">Auto Gemini Diagnosis</div>
              <div className="text-[9px] text-[#A6A6A6]">
                Runs once per unique non-AI error cause (no infinite loops).
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.autoDiagnoseEnabled}
              disabled={busyKey === 'settings'}
              onChange={(e) => void updateSettings({ autoDiagnoseEnabled: e.target.checked })}
              className="mt-0.5 accent-[#D4AF37]"
            />
          </label>

          <label className="flex items-start justify-between gap-2 cursor-pointer p-2 rounded border border-[#302719] bg-[#050505]">
            <div>
              <div className="text-[11px] font-semibold text-[#F5F5F5]">Auto-Apply Non-Financial Fixes</div>
              <div className="text-[9px] text-[#A6A6A6]">
                Keep OFF to require Admin approval on every code patch.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.autoApplySafePatches}
              disabled={busyKey === 'settings'}
              onChange={(e) => void updateSettings({ autoApplySafePatches: e.target.checked })}
              className="mt-0.5 accent-[#D4AF37]"
            />
          </label>
        </div>
      </div>

      {/* Filters & Detected Errors Table */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-mono text-xs font-bold text-[#F5D76E]">
            SELF-HEALING ERROR LOGS ({records.length})
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3 h-3 text-[#A6A6A6] absolute left-2 top-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search error, code, module..."
                className="h-7 pl-6 pr-2 rounded border border-[#302719] bg-[#050505] text-[11px] text-[#F5F5F5] w-48"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[11px] font-mono text-[#F5F5F5]"
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-7 px-2 rounded border border-[#302719] bg-[#050505] text-[11px] font-mono text-[#F5F5F5]"
            >
              {CATEGORIES.map((c) => (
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
                <th className="py-2 pr-2">Code / Category / Time</th>
                <th className="py-2 pr-2">Original Error &amp; Module</th>
                <th className="py-2 pr-2">Gemini Diagnosis</th>
                <th className="py-2 pr-2">Status / Verify</th>
                <th className="py-2">Admin Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E1A12]">
              {records.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[#A6A6A6]">
                    No errors captured for this filter. Global Frontend, Backend, TypeScript, Market Feed, Trading Engine, ICT, and Database monitors are active.
                  </td>
                </tr>
              ) : (
                records.map((rec) => (
                  <tr key={rec.id} className="align-top hover:bg-[#141414]/60">
                    <td className="py-2.5 pr-2 whitespace-nowrap">
                      <div className="text-[#F5F5F5] font-bold">{rec.errorCode}</div>
                      <div className="text-[10px] text-[#D4AF37]">{rec.category}</div>
                      <div className="text-[9px] text-[#A6A6A6]">{fmtTime(rec.lastSeenAt)}</div>
                      <div className="text-[9px] text-[#A6A6A6]">
                        Seen x{rec.occurrences} · Att {rec.repairAttempts}
                      </div>
                    </td>
                    <td className="py-2.5 pr-2 max-w-[260px]">
                      <div className="text-[#F5F5F5] line-clamp-3 break-words">
                        {rec.originalMessage}
                      </div>
                      <div className="text-[10px] text-[#A6A6A6] mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span>{rec.affectedModule}</span>
                        {rec.isFinancialSafetySensitive && (
                          <span className="px-1 py-0.2 rounded bg-[#D4AF37]/20 text-[#F5D76E] text-[9px] font-bold">
                            APPROVAL REQUIRED
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 pr-2 max-w-[250px]">
                      <div className="text-[#E5E5E5] line-clamp-2 break-words">
                        {rec.geminiRootCause || 'Not diagnosed yet'}
                      </div>
                      {rec.geminiSolution && (
                        <div className="text-[10px] text-[#A6A6A6] line-clamp-2 mt-0.5">
                          Fix: {rec.geminiSolution}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 pr-2 whitespace-nowrap">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${statusBadgeCls(
                          rec.repairStatus
                        )}`}
                      >
                        {rec.repairStatus}
                      </span>
                      <div className="text-[9px] text-[#A6A6A6] mt-1">
                        Verify:{' '}
                        <span
                          className={
                            rec.verificationResult === 'PASSED'
                              ? 'text-[#00D68F]'
                              : rec.verificationResult === 'FAILED'
                              ? 'text-[#FF4D5A]'
                              : 'text-[#F5F5F5]'
                          }
                        >
                          {rec.verificationResult}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5">
                      <div className="flex flex-wrap gap-1 max-w-[250px]">
                        <button
                          type="button"
                          disabled={busyKey === `fix:${rec.id}`}
                          onClick={() =>
                            void runAction(
                              `fix:${rec.id}`,
                              `/api/admin/auto-repair/errors/${encodeURIComponent(rec.id)}/auto-fix`,
                              'POST',
                              'Auto-fix diagnosis completed.'
                            )
                          }
                          className="h-6 px-1.5 rounded bg-[#D4AF37] text-[#050505] font-bold text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <Wrench className="w-2.5 h-2.5" />
                          <span>{busyKey === `fix:${rec.id}` ? '...' : 'AUTO FIX'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === `retry:${rec.id}`}
                          onClick={() =>
                            void runAction(
                              `retry:${rec.id}`,
                              `/api/admin/auto-repair/errors/${encodeURIComponent(rec.id)}/retry`,
                              'POST',
                              'Repair retry finished.'
                            )
                          }
                          className="h-6 px-1.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer"
                        >
                          RETRY REPAIR
                        </button>
                        {rec.proposedPatch && (
                          <button
                            type="button"
                            disabled={busyKey === `apply:${rec.id}`}
                            onClick={() =>
                              void runAction(
                                `apply:${rec.id}`,
                                `/api/admin/auto-repair/errors/${encodeURIComponent(rec.id)}/apply-approved`,
                                'POST',
                                'Approved fix processed with TypeScript verification.'
                              )
                            }
                            className="h-6 px-1.5 rounded border border-[#00D68F]/60 text-[#00D68F] text-[10px] font-bold cursor-pointer"
                          >
                            APPLY APPROVED FIX
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDetailRec(rec)}
                          className="h-6 px-1.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5F5F5] text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          <Eye className="w-2.5 h-2.5" />
                          <span>DETAILS</span>
                        </button>
                        {rec.appliedBackupId && (
                          <button
                            type="button"
                            disabled={busyKey === `bkp:${rec.appliedBackupId}`}
                            onClick={() =>
                              void runAction(
                                `bkp:${rec.appliedBackupId}`,
                                `/api/admin/auto-repair/backups/${encodeURIComponent(rec.appliedBackupId!)}/restore`,
                                'POST'
                              )
                            }
                            className="h-6 px-1.5 rounded border border-[#F59E0B]/50 text-[#FBBF24] text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            <span>RESTORE</span>
                          </button>
                        )}
                        {rec.repairStatus !== 'IGNORED' ? (
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(
                                `ign:${rec.id}`,
                                `/api/admin/auto-repair/errors/${encodeURIComponent(rec.id)}/ignore`,
                                'POST',
                                'Error ignored.'
                              )
                            }
                            className="h-6 px-1.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] text-[10px] inline-flex items-center gap-0.5 cursor-pointer"
                          >
                            <XCircle className="w-2.5 h-2.5" />
                            <span>IGNORE</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(
                                `reopen:${rec.id}`,
                                `/api/admin/auto-repair/errors/${encodeURIComponent(rec.id)}/reopen`,
                                'POST',
                                'Error reopened.'
                              )
                            }
                            className="h-6 px-1.5 rounded border border-[#302719] text-[#F5D76E] text-[10px] cursor-pointer"
                          >
                            REOPEN
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Backups & Protected Safety Rules */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2">
          <div className="font-mono text-xs font-bold text-[#F5D76E] flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>PATCH BACKUPS &amp; ROLLBACK HISTORY ({backups.length})</span>
          </div>
          {backups.length === 0 ? (
            <div className="text-[11px] text-[#A6A6A6]">
              No file backups created yet. A snapshot is automatically saved before every code patch.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {backups.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#1E1A12] bg-[#050505] p-2 text-[10px] font-mono"
                >
                  <div>
                    <div className="text-[#F5F5F5] font-bold">
                      {b.id} · {b.filePath}
                    </div>
                    <div className="text-[#A6A6A6]">
                      {fmtTime(b.createdAt)} · {b.status}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(
                        `restore:${b.id}`,
                        `/api/admin/auto-repair/backups/${encodeURIComponent(b.id)}/restore`,
                        'POST'
                      )
                    }
                    className="h-6 px-2 rounded border border-[#F59E0B]/50 text-[#FBBF24] hover:bg-[#F59E0B]/10 cursor-pointer"
                  >
                    RESTORE LAST WORKING VERSION
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2">
          <div className="font-mono text-xs font-bold text-[#F5D76E] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#00D68F]" />
            <span>ENFORCED TRADING SAFETY RULES</span>
          </div>
          <ul className="space-y-1 text-[11px] text-[#A6A6A6] list-disc pl-4">
            {protectedRules.map((rule, i) => (
              <li key={`${i}-${rule.slice(0, 12)}`}>{rule}</li>
            ))}
          </ul>
        </div>
      </div>

      {/* Technical Details Modal */}
      {detailRec && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[88vh] overflow-y-auto bg-[#0D0D0D] border border-[#D4AF37]/60 rounded-lg p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-mono text-xs text-[#D4AF37]">
                  {detailRec.id} · {detailRec.errorCode} · {detailRec.category}
                </div>
                <h4 className="font-display text-base font-bold text-[#F5F5F5] mt-0.5">
                  {detailRec.affectedModule} — Technical Details &amp; History
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setDetailRec(null)}
                className="p-1 rounded hover:bg-[#1E1A12] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1">
              <div className="text-[10px] font-mono text-[#A6A6A6]">COMPLETE ORIGINAL ERROR</div>
              <div className="rounded border border-[#FF4D5A]/40 bg-[#050505] p-3 text-xs font-mono text-[#F5F5F5] whitespace-pre-wrap break-words">
                {detailRec.originalMessage}
              </div>
            </div>

            {detailRec.technicalDetails && (
              <div className="space-y-1">
                <div className="text-[10px] font-mono text-[#A6A6A6]">TECHNICAL DETAILS / STACK</div>
                <pre className="rounded border border-[#302719] bg-[#050505] p-3 text-[10px] font-mono text-[#A6A6A6] whitespace-pre-wrap break-words max-h-40 overflow-y-auto">
                  {detailRec.technicalDetails}
                </pre>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded border border-[#302719] bg-[#050505] p-3 space-y-1">
                <div className="text-[10px] font-mono text-[#D4AF37] font-bold">
                  ROOT CAUSE ({detailRec.geminiModelUsed || 'Pending'})
                </div>
                <div className="text-[#F5F5F5] whitespace-pre-wrap">
                  {detailRec.geminiRootCause || 'Not yet diagnosed by Gemini.'}
                </div>
              </div>
              <div className="rounded border border-[#302719] bg-[#050505] p-3 space-y-1">
                <div className="text-[10px] font-mono text-[#00D68F] font-bold">
                  MANUAL FIX INSTRUCTIONS
                </div>
                <div className="text-[#F5F5F5] whitespace-pre-wrap">
                  {detailRec.geminiManualInstructions || detailRec.geminiSolution || 'Click AUTO FIX to diagnose.'}
                </div>
              </div>
            </div>

            {detailRec.proposedPatch && (
              <div className="rounded border border-[#D4AF37]/40 bg-[#050505] p-3 space-y-2 text-[10px] font-mono">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[#F5D76E] font-bold">
                    PROPOSED PATCH: {detailRec.proposedPatch.filePath}
                  </span>
                  {detailRec.proposedPatch.riskReason && (
                    <span className="text-[#FBBF24]">{detailRec.proposedPatch.riskReason}</span>
                  )}
                </div>
                <div className="text-[#A6A6A6]">{detailRec.proposedPatch.rationale}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <pre className="p-2 rounded bg-[#1A0D0E] border border-[#FF4D5A]/30 text-[#FF8A94] overflow-x-auto max-h-40">
                    - {detailRec.proposedPatch.targetSnippet}
                  </pre>
                  <pre className="p-2 rounded bg-[#0B1C16] border border-[#00D68F]/30 text-[#00D68F] overflow-x-auto max-h-40">
                    + {detailRec.proposedPatch.replacementSnippet}
                  </pre>
                </div>
              </div>
            )}

            {detailRec.verificationDetails && (
              <div className="space-y-1">
                <div className="text-[10px] font-mono text-[#A6A6A6]">
                  VERIFICATION OUTPUT ({detailRec.verificationResult})
                </div>
                <pre className="rounded border border-[#302719] bg-[#050505] p-2.5 text-[10px] font-mono text-[#E5E5E5] whitespace-pre-wrap max-h-32 overflow-y-auto">
                  {detailRec.verificationDetails}
                </pre>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[10px] font-mono text-[#A6A6A6]">
                AUDIT &amp; REPAIR HISTORY ({detailRec.history?.length || 0})
              </div>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {(detailRec.history || []).map((h, i) => (
                  <div
                    key={`${h.at}-${i}`}
                    className="rounded border border-[#1E1A12] bg-[#050505] px-2.5 py-1.5 text-[10px] font-mono"
                  >
                    <div className="flex justify-between text-[#A6A6A6]">
                      <span>
                        {h.action} · {h.actor}
                      </span>
                      <span>{fmtTime(h.at)}</span>
                    </div>
                    <div className="text-[#F5F5F5] mt-0.5">{h.summary}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[#302719]">
              {detailRec.proposedPatch && (
                <button
                  type="button"
                  onClick={() =>
                    void runAction(
                      `apply:${detailRec.id}`,
                      `/api/admin/auto-repair/errors/${encodeURIComponent(detailRec.id)}/apply-approved`,
                      'POST'
                    )
                  }
                  className="h-8 px-3 rounded border border-[#00D68F]/60 text-[11px] font-mono font-bold text-[#00D68F] cursor-pointer"
                >
                  APPLY APPROVED FIX
                </button>
              )}
              {detailRec.appliedBackupId && (
                <button
                  type="button"
                  onClick={() =>
                    void runAction(
                      `bkp:${detailRec.appliedBackupId}`,
                      `/api/admin/auto-repair/backups/${encodeURIComponent(detailRec.appliedBackupId!)}/restore`,
                      'POST'
                    )
                  }
                  className="h-8 px-3 rounded border border-[#F59E0B]/60 text-[11px] font-mono font-bold text-[#FBBF24] cursor-pointer"
                >
                  RESTORE LAST WORKING VERSION
                </button>
              )}
              <button
                type="button"
                onClick={() => setDetailRec(null)}
                className="h-8 px-3 rounded border border-[#302719] text-[11px] font-mono text-[#A6A6A6] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
