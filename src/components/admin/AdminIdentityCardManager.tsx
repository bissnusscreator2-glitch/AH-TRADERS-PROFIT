import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CreditCard,
  Database,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface CardStats {
  totalGenerated: number;
  totalDownloaded: number;
  activeCards: number;
  revokedCards: number;
  totalUploads: number;
  pendingRecoveries: number;
  approvedRecoveries: number;
  rejectedRecoveries: number;
}

interface AdminIdentityCardRow {
  cardId: string;
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  accountType: string;
  createdAt: string;
  status: 'ACTIVE' | 'REVOKED';
  qrTokenPreview: string;
  downloadConfirmedAt: string | null;
  downloadCount: number;
  lastDownloadFormat: string | null;
  revokedReason: string | null;
  revokedAt: string | null;
}

interface PersistenceStatus {
  dataDir: string;
  dataDirFromEnv: boolean;
  isEphemeralRisk: boolean;
  sessionSecretFromEnv: boolean;
  firebaseProjectId: string | null;
  backupCount: number;
  lastBackupAt: string | null;
  warnings: string[];
  accountSafetyLockActive: boolean;
}

export default function AdminIdentityCardManager() {
  const [stats, setStats] = useState<CardStats | null>(null);
  const [cards, setCards] = useState<AdminIdentityCardRow[]>([]);
  const [persistence, setPersistence] = useState<PersistenceStatus | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const loadData = useCallback(async (search = query) => {
    setLoading(true);
    try {
      const [cardsRes, persRes] = await Promise.all([
        apiFetch<{ ok: boolean; stats: CardStats; cards: AdminIdentityCardRow[] }>(
          `/api/admin/identity/cards?q=${encodeURIComponent(search)}`
        ),
        apiFetch<{ ok: boolean; persistence: PersistenceStatus }>(
          '/api/admin/deployment/persistence-status'
        ).catch(() => null),
      ]);
      setStats(cardsRes.stats);
      setCards(cardsRes.cards || []);
      if (persRes?.persistence) setPersistence(persRes.persistence);
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to load identity card records.',
      });
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void loadData('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleReissue = async (traderId: string, ahUid: string) => {
    setBusyId(`reissue:${traderId}`);
    setNotice(null);
    try {
      await apiFetch(`/api/admin/identity/cards/${encodeURIComponent(traderId)}/reissue`, {
        method: 'POST',
      });
      setNotice({ ok: true, text: `New card issued for ${ahUid}. Original UID preserved.` });
      await loadData(query);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Reissue failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (traderId: string, ahUid: string) => {
    setBusyId(`revoke:${traderId}`);
    setNotice(null);
    try {
      await apiFetch(`/api/admin/identity/cards/${encodeURIComponent(traderId)}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Revoked via Admin User Identity Card Management' }),
      });
      setNotice({ ok: true, text: `Identity card revoked for ${ahUid}.` });
      await loadData(query);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Revoke failed.' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-bold text-[#F5D76E] flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[#D4AF37]" />
            <span>USER IDENTITY CARD MANAGEMENT</span>
          </h3>
          <p className="text-[11px] text-[#A6A6A6] mt-0.5">
            Track generated &amp; downloaded identity cards, reissue replacements without changing UIDs, and revoke compromised cards.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData(query)}
          disabled={loading}
          className="px-3 py-1.5 rounded border border-[#D4AF37]/50 bg-[#14120D] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Account Persistence Safety Lock Banner */}
      {persistence && (
        <div
          className={`rounded-xl border p-3.5 space-y-1.5 text-xs ${
            persistence.isEphemeralRisk
              ? 'border-[#F59E0B]/50 bg-[#1A1508] text-[#F5D76E]'
              : 'border-[#00D68F]/40 bg-[#07140F] text-[#00D68F]'
          }`}
        >
          <div className="font-bold flex items-center gap-2">
            {persistence.isEphemeralRisk ? (
              <ShieldAlert className="w-4 h-4 shrink-0 text-[#F59E0B]" />
            ) : (
              <Database className="w-4 h-4 shrink-0 text-[#00D68F]" />
            )}
            <span>
              Account Safety Lock: {persistence.accountSafetyLockActive ? 'ACTIVE' : 'OFF'} · Storage:{' '}
              {persistence.dataDirFromEnv ? 'Persistent Volume (AH_DATA_DIR)' : 'Local .data/ (Ephemeral Risk on Redeploy)'}
            </span>
          </div>
          <div className="text-[11px] font-mono opacity-90 flex flex-wrap gap-x-4 gap-y-0.5">
            <span>Firebase: {persistence.firebaseProjectId || 'none'}</span>
            <span>Safety Backups: {persistence.backupCount}</span>
            <span>SESSION_SECRET Env: {persistence.sessionSecretFromEnv ? 'SET' : 'FALLBACK FILE'}</span>
          </div>
          {persistence.warnings.map((w) => (
            <div key={w} className="text-[11px] flex items-start gap-1.5 text-[#FBBF24]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {notice && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
            notice.ok
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : 'border-[#FF4D5A]/45 bg-[#FF4D5A]/10 text-[#FF8A92]'
          }`}
        >
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>{notice.text}</span>
        </div>
      )}

      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {[
            { label: 'Generated Cards', value: stats.totalGenerated, color: 'text-[#F5D76E]' },
            { label: 'Downloaded Cards', value: stats.totalDownloaded, color: 'text-[#00D68F]' },
            { label: 'Revoked Cards', value: stats.revokedCards, color: 'text-[#FF8A92]' },
            { label: 'Pending Recoveries', value: stats.pendingRecoveries, color: 'text-[#FBBF24]' },
            { label: 'Approved Recoveries', value: stats.approvedRecoveries, color: 'text-[#00D68F]' },
            { label: 'Rejected Recoveries', value: stats.rejectedRecoveries, color: 'text-[#FF8A92]' },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3">
              <div className="text-[10px] font-mono text-[#A6A6A6]">{item.label}</div>
              <div className={`text-lg font-bold tabular-nums ${item.color}`}>{item.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Search */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadData(query);
        }}
        className="flex gap-2"
      >
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[#A6A6A6] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by AH UID, registered name, or Card ID..."
            className="w-full h-9 pl-8 pr-3 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
          />
        </div>
        <button
          type="submit"
          className="h-9 px-3.5 rounded-lg bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer"
        >
          Search
        </button>
      </form>

      {/* Cards Table */}
      <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#302719] text-[#A6A6A6] font-mono">
            <tr>
              <th className="p-3">User</th>
              <th className="p-3">AH UID</th>
              <th className="p-3">Card ID</th>
              <th className="p-3">Status</th>
              <th className="p-3">Downloaded</th>
              <th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#241E14]">
            {cards.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-6 text-center text-[#A6A6A6]">
                  No identity cards generated yet. Cards are automatically created when users register or open their profile card.
                </td>
              </tr>
            ) : (
              cards.map((c) => (
                <tr key={c.cardId} className="hover:bg-[#14120D]/60">
                  <td className="p-3 font-medium text-[#F5F5F5]">{c.displayName}</td>
                  <td className="p-3 font-mono text-[#00D68F]">{c.ahUid}</td>
                  <td className="p-3 font-mono text-[#F5D76E]">{c.cardId}</td>
                  <td className="p-3">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                        c.status === 'ACTIVE'
                          ? 'bg-[#00D68F]/15 text-[#00D68F]'
                          : 'bg-[#FF4D5A]/15 text-[#FF8A92]'
                      }`}
                    >
                      {c.status}
                    </span>
                  </td>
                  <td className="p-3 font-mono text-[#C8C8C8]">
                    {c.downloadConfirmedAt
                      ? `YES (${c.downloadCount}x${c.lastDownloadFormat ? ` · ${c.lastDownloadFormat}` : ''})`
                      : 'PENDING'}
                  </td>
                  <td className="p-3 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      disabled={busyId === `reissue:${c.traderId}`}
                      onClick={() => void handleReissue(c.traderId, c.ahUid)}
                      className="px-2 py-1 rounded border border-[#D4AF37]/50 text-[10px] font-mono text-[#F5D76E] hover:bg-[#D4AF37]/15 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reissue
                    </button>
                    {c.status === 'ACTIVE' && (
                      <button
                        type="button"
                        disabled={busyId === `revoke:${c.traderId}`}
                        onClick={() => void handleRevoke(c.traderId, c.ahUid)}
                        className="px-2 py-1 rounded border border-[#FF4D5A]/50 text-[10px] font-mono text-[#FF8A92] hover:bg-[#FF4D5A]/15 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Ban className="w-3 h-3" />
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
