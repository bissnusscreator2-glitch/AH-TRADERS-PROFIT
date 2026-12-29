import React, { useCallback, useEffect, useState } from 'react';
import { MessageSquare, RefreshCw, ShieldAlert, Trash2, VolumeX } from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface AdminNormalChatOverview {
  config: {
    enabled: boolean;
    dmEnabled: boolean;
    groupsEnabled: boolean;
    maxFileSizeMb: number;
    disabledMessage: string;
  };
  conversations: Array<{ id: string; type: string; title: string; memberCount: number; lastMessagePreview?: string }>;
  users: Array<{
    traderId: string;
    ahUid: string;
    displayName: string;
    presence: { status: 'ONLINE' | 'AWAY' | 'OFFLINE'; lastSeenAt: string };
    muted: boolean;
    blocked: boolean;
    reason: string;
  }>;
}

interface AdminStatusItem {
  id: string;
  ownerAhUid: string;
  ownerDisplayName: string;
  mediaType: string;
  text: string;
  privacyMode?: string;
  viewCount?: number;
  createdAt: string;
}

export default function AdminChatAndStatusManager() {
  const [overview, setOverview] = useState<AdminNormalChatOverview | null>(null);
  const [statuses, setStatuses] = useState<AdminStatusItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, st] = await Promise.all([
        apiFetch<AdminNormalChatOverview>('/api/admin/chat/overview'),
        apiFetch<{ statuses: AdminStatusItem[] }>('/api/admin/statuses'),
      ]);
      setOverview(ov);
      setStatuses(st.statuses || []);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to load chat controls.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleConfig = async (patch: Partial<AdminNormalChatOverview['config']>) => {
    try {
      await apiFetch('/api/admin/chat/config', { method: 'PATCH', body: JSON.stringify(patch) });
      setNotice('Normal Chat policy updated.');
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const toggleUserFlag = async (traderId: string, patch: { muted?: boolean; blocked?: boolean }) => {
    try {
      await apiFetch(`/api/admin/chat/user/${encodeURIComponent(traderId)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to update user restriction.');
    }
  };

  const moderateStatus = async (statusId: string) => {
    try {
      await apiFetch(`/api/admin/statuses/${encodeURIComponent(statusId)}`, { method: 'DELETE' });
      setNotice('Status removed.');
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to remove status.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-display text-base font-bold text-[#F5D76E] inline-flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-[#D4AF37]" />
            NORMAL CHAT &amp; STATUS MODERATION
          </h3>
          <p className="text-[11px] text-[#A6A6A6]">
            Controls Normal Chat and User Custom Statuses independently from VIP CHAT.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="h-8 px-3 rounded border border-[#302719] bg-[#111] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {notice && (
        <div className="px-3 py-2 rounded border border-[#D4AF37]/40 bg-[#1A1710] text-xs font-mono text-[#F5D76E]">
          {notice}
        </div>
      )}

      {overview && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(
            [
              ['enabled', 'Normal Chat Enabled', overview.config.enabled],
              ['dmEnabled', 'Private DMs Enabled', overview.config.dmEnabled],
              ['groupsEnabled', 'Group Creation Enabled', overview.config.groupsEnabled],
            ] as const
          ).map(([key, label, value]) => (
            <button
              key={key}
              type="button"
              onClick={() => void toggleConfig({ [key]: !value })}
              className={`p-3 rounded-lg border text-left font-mono text-xs cursor-pointer ${
                value
                  ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                  : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
              }`}
            >
              <div className="font-bold">{label}</div>
              <div className="text-[10px] mt-1">{value ? 'ACTIVE — Click to disable' : 'DISABLED — Click to enable'}</div>
            </button>
          ))}
        </div>
      )}

      {/* User Messaging Restrictions */}
      {overview && (
        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-[#302719] font-mono text-xs font-bold text-[#F5D76E]">
            Normal Chat User Restrictions ({overview.users.length})
          </div>
          <div className="overflow-x-auto max-h-64">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-[#111] text-[#A6A6A6]">
                <tr>
                  <th className="py-2 px-3">User / UID</th>
                  <th className="py-2 px-3">Presence</th>
                  <th className="py-2 px-3">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/50">
                {overview.users.map((u) => (
                  <tr key={u.traderId}>
                    <td className="py-2 px-3 text-[#F5F5F5]">
                      {u.displayName} <span className="text-[#888]">({u.ahUid})</span>
                    </td>
                    <td className="py-2 px-3">
                      <span className={u.presence.status === 'ONLINE' ? 'text-[#00D68F]' : u.presence.status === 'AWAY' ? 'text-[#F5D76E]' : 'text-[#777]'}>
                        {u.presence.status}
                      </span>
                    </td>
                    <td className="py-2 px-3 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void toggleUserFlag(u.traderId, { muted: !u.muted })}
                        className={`px-2 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 cursor-pointer ${
                          u.muted ? 'border-[#F5D76E] bg-[#F5D76E]/20 text-[#F5D76E]' : 'border-[#302719] text-[#A6A6A6]'
                        }`}
                      >
                        <VolumeX className="w-3 h-3" /> {u.muted ? 'Unmute' : 'Mute'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleUserFlag(u.traderId, { blocked: !u.blocked })}
                        className={`px-2 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 cursor-pointer ${
                          u.blocked ? 'border-[#FF4D5A] bg-[#FF4D5A]/20 text-[#FF4D5A]' : 'border-[#302719] text-[#A6A6A6]'
                        }`}
                      >
                        <ShieldAlert className="w-3 h-3" /> {u.blocked ? 'Unblock' : 'Block'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Active User Statuses Moderation */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[#302719] font-mono text-xs font-bold text-[#F5D76E]">
          Active User Status Updates ({statuses.length})
        </div>
        {statuses.length === 0 ? (
          <div className="p-4 text-xs text-[#888]">No active 24h status updates.</div>
        ) : (
          <div className="divide-y divide-[#302719]/50 max-h-64 overflow-y-auto">
            {statuses.map((s) => (
              <div key={s.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-mono text-[#F5D76E]">
                    {s.ownerDisplayName} ({s.ownerAhUid}) · {s.mediaType} · {s.privacyMode} · {s.viewCount ?? 0} views
                  </div>
                  <div className="text-[#DDD] truncate">{s.text || '[Media status]'}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void moderateStatus(s.id)}
                  className="px-2 py-1 rounded border border-[#FF4D5A]/50 text-[#FF4D5A] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3 h-3" /> Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
