import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  User,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import AdminIdentityCardManager from './AdminIdentityCardManager';
import AdminChatAndStatusManager from './AdminChatAndStatusManager';

interface IdentityOverview {
  stats: {
    totalRegisteredWithAuth: number;
    totalLegacyAccounts: number;
    verifiedEmailsCount: number;
    pendingRecoveries: number;
    approvedRecoveries: number;
    rejectedRecoveries: number;
    otpsSent24h: number;
    otpsFailed24h: number;
    loginsCompleted24h: number;
    otpFormat: string;
    otpExpirySec: number;
    deliveryMode?: string;
  };
  emailProvider: {
    configured: boolean;
    provider: string;
    fromConfigured: boolean;
    summary: string;
  };
}

interface SafeUserRow {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  status: string;
  registrationDate: string;
  lastLoginAt: string;
  emailVerified: boolean;
  hasPasswordAuth: boolean;
  appAccessPasswordEnabled: boolean;
  registrationMethod: string;
}

interface SafeOtpRow {
  id: string;
  purpose: string;
  maskedEmail: string;
  format: string;
  status: string;
  providerName: string;
  failureReason?: string;
  attempts: number;
  createdAt: string;
  expiresAt: string;
  verified: boolean;
}

interface SafeRecoveryRow {
  id: string;
  ahUid?: string;
  claimedEmailMasked?: string;
  contactPhone?: string;
  displayName: string;
  reason: string;
  newContactEmailMasked?: string;
  status: string;
  requestedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  adminNote?: string;
  rejectionMessage?: string;
  deliveryStatus?: string;
  deliveryNote?: string;
  recoveryCardUploadId?: string;
  submittedCardId?: string;
  cardVerificationStatus?: 'MATCHED' | 'MISMATCH' | 'REVOKED' | 'MANUAL_REVIEW_REQUIRED';
  cardVerificationSummary?: string;
  accountFound: boolean;
}

interface SafeSecurityEvent {
  id: string;
  type: string;
  ahUid?: string;
  maskedEmail?: string;
  deliveryStatus?: string;
  actor?: string;
  summary: string;
  createdAt: string;
}

function fmtDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AdminLoginSignInModule() {
  const [tab, setTab] = useState<'CARDS' | 'CHAT_STATUS' | 'RECOVERY' | 'USERS' | 'OTP' | 'EVENTS'>('CARDS');
  const [overview, setOverview] = useState<IdentityOverview | null>(null);
  const [users, setUsers] = useState<SafeUserRow[]>([]);
  const [otpLogs, setOtpLogs] = useState<SafeOtpRow[]>([]);
  const [recoveries, setRecoveries] = useState<SafeRecoveryRow[]>([]);
  const [events, setEvents] = useState<SafeSecurityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adminNotes, setAdminNotes] = useState<Record<string, string>>({});
  const [aiAnalysis, setAiAnalysis] = useState<{ key: string; text: string; meta: string; ok: boolean } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, us, ot, rc, ev] = await Promise.all([
        apiFetch<IdentityOverview>('/api/admin/identity/overview'),
        apiFetch<{ users: SafeUserRow[] }>('/api/admin/identity/users'),
        apiFetch<{ logs: SafeOtpRow[] }>('/api/admin/identity/otp-logs'),
        apiFetch<{ requests: SafeRecoveryRow[] }>('/api/admin/identity/recovery-requests'),
        apiFetch<{ events: SafeSecurityEvent[] }>('/api/admin/identity/security-events'),
      ]);
      setOverview(ov);
      setUsers(us.users || []);
      setOtpLogs(ot.logs || []);
      setRecoveries(rc.requests || []);
      setEvents(ev.events || []);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to load identity console.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleDecision = async (id: string, action: 'approve' | 'reject') => {
    setBusyId(`${action}:${id}`);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        deliveryStatus?: string;
        deliveryNote?: string;
        rejectionMessage?: string;
      }>(`/api/admin/identity/recovery-requests/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ adminNote: adminNotes[id] || '' }),
      });
      setNotice({
        ok: true,
        text:
          action === 'approve'
            ? `Recovery approved. Single-use 3h link issued. Delivery: ${res.deliveryStatus || 'FAILED'} — ${res.deliveryNote || ''}`
            : `Recovery rejected. ${res.deliveryNote || ''}`,
      });
      await loadAll();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRunAiAnalysis = async (task: 'recovery_request_analysis' | 'suspicious_activity_analysis', requestId?: string) => {
    const key = requestId || 'events';
    setBusyId(`ai:${key}`);
    setAiAnalysis(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        reply?: string;
        error?: string;
        actualProviderName?: string;
        actualModelId?: string;
        latencyMs?: number;
      }>('/api/admin/identity/ai-analyze', {
        method: 'POST',
        body: JSON.stringify({ task, requestId }),
      });
      setAiAnalysis({
        key,
        ok: Boolean(res.ok),
        text: res.reply || res.error || 'No analysis returned.',
        meta: [res.actualProviderName, res.actualModelId, res.latencyMs ? `${res.latencyMs}ms` : '']
          .filter(Boolean)
          .join(' · '),
      });
    } catch (err) {
      setAiAnalysis({
        key,
        ok: false,
        text: err instanceof Error ? err.message : 'LOGIN + SIGN-IN AI analysis failed. Check AI Selections configuration.',
        meta: 'Advisory only · Human admin decides',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-[#F5D76E] flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#D4AF37]" />
            <span>LOGIN + SIGN-IN</span>
          </h2>
          <p className="text-xs text-[#A6A6A6] mt-0.5">
            Identity overview, OTP delivery monitoring, security events, and manual account recovery approvals. Raw Gmail addresses, passwords, hashes, OTP values, and recovery tokens are never displayed here.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="px-3 py-1.5 rounded border border-[#D4AF37]/45 bg-[#14120D] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
            notice.ok
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : 'border-[#FF4D5A]/45 bg-[#FF4D5A]/10 text-[#FF8A92]'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
          <span>{notice.text}</span>
        </div>
      )}

      {overview && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-2.5">
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono text-[#A6A6A6]">Verified Auth Accounts</div>
              <div className="text-lg font-semibold text-[#F5D76E] tabular-nums">{overview.stats.totalRegisteredWithAuth}</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono text-[#A6A6A6]">Legacy Accounts</div>
              <div className="text-lg font-semibold text-[#E5E5E5] tabular-nums">{overview.stats.totalLegacyAccounts}</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono text-[#A6A6A6]">Pending Recoveries</div>
              <div className="text-lg font-semibold text-[#FBBF24] tabular-nums">{overview.stats.pendingRecoveries}</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono text-[#A6A6A6]">OTPs Sent (24h)</div>
              <div className="text-lg font-semibold text-[#00D68F] tabular-nums">{overview.stats.otpsSent24h}</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono text-[#A6A6A6]">OTPs Failed (24h)</div>
              <div className="text-lg font-semibold text-[#FF8A92] tabular-nums">{overview.stats.otpsFailed24h}</div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono text-[#A6A6A6]">Logins Completed (24h)</div>
              <div className="text-lg font-semibold text-[#F5D76E] tabular-nums">{overview.stats.loginsCompleted24h}</div>
            </div>
          </div>

          <div className="rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 border-[#D4AF37]/40 bg-[#D4AF37]/5 text-[#F5D76E]">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 text-[#D4AF37]" />
              <span>
                OTP Delivery Mode: <strong>In-App AH Security Notifications</strong> (no external email sent; metadata only shown here). Optional recovery email ({overview.emailProvider.provider}): {overview.emailProvider.configured ? 'Configured' : 'Not configured'}.
              </span>
            </div>
            <span className="font-mono text-[11px]">
              OTP: {overview.stats.otpFormat} · {overview.stats.otpExpirySec}s expiry
            </span>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-[#302719] pb-2">
        {([
          { id: 'CARDS', label: 'USER IDENTITY CARD MANAGEMENT' },
          { id: 'CHAT_STATUS', label: 'Normal Chat & Status' },
          { id: 'RECOVERY', label: `Recovery Requests (${recoveries.length})` },
          { id: 'USERS', label: `Registered Users (${users.length})` },
          { id: 'OTP', label: `OTP & Delivery (${otpLogs.length})` },
          { id: 'EVENTS', label: `Security Events (${events.length})` },
        ] as const).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer ${
              tab === t.id ? 'bg-[#D4AF37] text-[#050505]' : 'text-[#A6A6A6] hover:text-[#F5F5F5] bg-[#0D0D0D] border border-[#302719]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'CARDS' && <AdminIdentityCardManager />}
      {tab === 'CHAT_STATUS' && <AdminChatAndStatusManager />}

      {/* USERS TAB (NO Gmail shown!) */}
      {tab === 'USERS' && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#302719] text-[#A6A6A6] font-mono">
              <tr>
                <th className="p-3">User</th>
                <th className="p-3">AH UID</th>
                <th className="p-3">Status</th>
                <th className="p-3">Verification</th>
                <th className="p-3">Access Lock</th>
                <th className="p-3">Registered</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#241E14]">
              {users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-[#A6A6A6]">No user accounts found.</td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.traderId} className="hover:bg-[#14120D]/60">
                    <td className="p-3">
                      <div className="flex items-center gap-2.5">
                        {u.avatarUrl ? (
                          <img src={u.avatarUrl} alt={u.displayName} className="w-7 h-7 rounded-full object-cover border border-[#D4AF37]/50" />
                        ) : (
                          <div className="w-7 h-7 rounded-full bg-[#141414] border border-[#302719] flex items-center justify-center">
                            <User className="w-3.5 h-3.5 text-[#A6A6A6]" />
                          </div>
                        )}
                        <span className="font-medium text-[#F5F5F5]">{u.displayName}</span>
                      </div>
                    </td>
                    <td className="p-3 font-mono text-[#F5D76E]">{u.ahUid}</td>
                    <td className="p-3 text-[#C8C8C8]">{u.status}</td>
                    <td className="p-3">{u.emailVerified ? 'Verified' : 'Legacy / Unverified'}</td>
                    <td className="p-3">{u.appAccessPasswordEnabled ? 'Enabled' : 'Off'}</td>
                    <td className="p-3 font-mono text-[#A6A6A6] tabular-nums">{fmtDate(u.registrationDate)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* OTP & DELIVERY LOGS (NO OTP values!) */}
      {tab === 'OTP' && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#302719] text-[#A6A6A6] font-mono">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">Purpose</th>
                <th className="p-3">Recipient (Masked)</th>
                <th className="p-3">Provider</th>
                <th className="p-3">Delivery Status</th>
                <th className="p-3">Verified</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#241E14]">
              {otpLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-[#A6A6A6]">No OTP events recorded yet.</td>
                </tr>
              ) : (
                otpLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="p-3 font-mono text-[#A6A6A6] tabular-nums">{fmtDate(l.createdAt)}</td>
                    <td className="p-3 text-[#F5F5F5]">{l.purpose}</td>
                    <td className="p-3 font-mono text-[#C8C8C8]">{l.maskedEmail}</td>
                    <td className="p-3 font-mono text-[#A6A6A6]">{l.providerName}</td>
                    <td className="p-3">
                      <span className={l.status === 'DELIVERED_IN_APP' || l.status === 'SENT' || l.status === 'VERIFIED' ? 'text-[#00D68F]' : l.status === 'FAILED' ? 'text-[#FF8A92]' : 'text-[#FBBF24]'}>
                        {l.status}
                      </span>
                      {l.failureReason && <div className="text-[11px] text-[#8C8C8C]">{l.failureReason}</div>}
                    </td>
                    <td className="p-3">{l.verified ? 'Yes' : 'No'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* RECOVERY REQUESTS TAB */}
      {tab === 'RECOVERY' && (
        <div className="space-y-3">
          {recoveries.length === 0 ? (
            <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-8 text-center text-xs text-[#A6A6A6]">
              No manual account recovery requests submitted yet.
            </div>
          ) : (
            recoveries.map((r) => (
              <div key={r.id} className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-sm font-semibold text-[#F5D76E]">
                      {r.displayName} {r.ahUid ? `· ${r.ahUid}` : ''}
                    </div>
                    <div className="text-xs text-[#A6A6A6] font-mono">
                      {r.id} · {r.status} · Account Match: {r.accountFound ? 'Found' : 'Not Matched'} · {fmtDate(r.requestedAt)}
                    </div>
                  </div>
                  <div className="text-xs font-mono text-[#C8C8C8]">
                    {r.claimedEmailMasked ? `Claimed: ${r.claimedEmailMasked}` : ''}
                    {r.newContactEmailMasked ? ` · New: ${r.newContactEmailMasked}` : ''}
                    {r.contactPhone ? ` · Phone: ${r.contactPhone}` : ''}
                  </div>
                </div>

                <p className="text-xs text-[#E5E5E5] bg-[#050505] border border-[#241E14] rounded p-3">{r.reason}</p>

                {r.cardVerificationStatus && (
                  <div className="text-[11px] font-mono rounded border border-[#D4AF37]/40 bg-[#161207] px-3 py-2 text-[#F5D76E] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Identity Card Check: <strong>{r.cardVerificationStatus}</strong>
                      {r.submittedCardId ? ` · Card ${r.submittedCardId}` : ''}
                      {r.cardVerificationSummary ? ` — ${r.cardVerificationSummary}` : ''}
                    </span>
                    {r.recoveryCardUploadId && (
                      <a
                        href={`/api/admin/identity/recovery-upload/${encodeURIComponent(r.recoveryCardUploadId)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline text-[#00D68F]"
                      >
                        View Submitted Card
                      </a>
                    )}
                  </div>
                )}

                {r.deliveryNote && (
                  <div className="text-[11px] font-mono text-[#A6A6A6]">
                    Delivery ({r.deliveryStatus || 'N/A'}): {r.deliveryNote}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === `ai:${r.id}`}
                    onClick={() => void handleRunAiAnalysis('recovery_request_analysis', r.id)}
                    className="px-3 py-1.5 rounded border border-[#D4AF37]/50 bg-[#17140D] text-xs text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Bot className="w-3.5 h-3.5" />
                    {busyId === `ai:${r.id}` ? 'Analyzing...' : 'AI Risk Analysis'}
                  </button>

                  {r.status === 'PENDING' && (
                    <>
                      <input
                        type="text"
                        value={adminNotes[r.id] || ''}
                        onChange={(e) => setAdminNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                        placeholder="Optional review note..."
                        className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] flex-1 min-w-[160px]"
                      />
                      <button
                        type="button"
                        disabled={Boolean(busyId)}
                        onClick={() => void handleDecision(r.id, 'approve')}
                        className="px-3 py-1.5 rounded bg-[#00D68F]/15 border border-[#00D68F]/45 text-xs text-[#00D68F] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve (3h Link)
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyId)}
                        onClick={() => void handleDecision(r.id, 'reject')}
                        className="px-3 py-1.5 rounded bg-[#FF4D5A]/15 border border-[#FF4D5A]/45 text-xs text-[#FF8A92] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    </>
                  )}
                </div>

                {aiAnalysis && aiAnalysis.key === r.id && (
                  <div
                    className={`rounded border p-3 text-xs whitespace-pre-wrap ${
                      aiAnalysis.ok ? 'border-[#D4AF37]/40 bg-[#050505] text-[#E5E5E5]' : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF8A92]'
                    }`}
                  >
                    <div className="font-mono text-[10px] text-[#F5D76E] mb-1">
                      LOGIN + SIGN-IN AI (Advisory Only) {aiAnalysis.meta ? `· ${aiAnalysis.meta}` : ''}
                    </div>
                    {aiAnalysis.text}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* SECURITY EVENTS TAB */}
      {tab === 'EVENTS' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-[#A6A6A6]">
              Audit history across registration, login OTPs, email/password updates, and recovery decisions.
            </p>
            <button
              type="button"
              disabled={busyId === 'ai:events'}
              onClick={() => void handleRunAiAnalysis('suspicious_activity_analysis')}
              className="px-3 py-1.5 rounded border border-[#D4AF37]/50 bg-[#17140D] text-xs text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Bot className="w-3.5 h-3.5" />
              {busyId === 'ai:events' ? 'Analyzing...' : 'Analyze Suspicious Activity'}
            </button>
          </div>

          {aiAnalysis && aiAnalysis.key === 'events' && (
            <div
              className={`rounded-lg border p-3 text-xs whitespace-pre-wrap ${
                aiAnalysis.ok ? 'border-[#D4AF37]/40 bg-[#0D0D0D] text-[#E5E5E5]' : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF8A92]'
              }`}
            >
              <div className="font-mono text-[10px] text-[#F5D76E] mb-1">
                LOGIN + SIGN-IN AI Security Analysis {aiAnalysis.meta ? `· ${aiAnalysis.meta}` : ''}
              </div>
              {aiAnalysis.text}
            </div>
          )}

          <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] divide-y divide-[#241E14]">
            {events.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#A6A6A6]">No security events logged yet.</div>
            ) : (
              events.map((e) => (
                <div key={e.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-mono text-[#F5D76E]">{e.type} {e.ahUid ? `· ${e.ahUid}` : ''}</div>
                    <div className="text-[#C8C8C8]">{e.summary}</div>
                  </div>
                  <div className="text-[11px] font-mono text-[#8C8C8C] text-right shrink-0">
                    {e.maskedEmail && <div>{e.maskedEmail}</div>}
                    <div>{fmtDate(e.createdAt)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
