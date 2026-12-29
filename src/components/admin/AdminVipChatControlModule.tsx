import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Crown,
  Film,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Mic,
  Power,
  PowerOff,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
  Unlock,
  Users,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  FeatureGlobalMode,
  VipChatAdminConfig,
  VipChatMemberControlRow,
  VipGroupMessageRecord,
  VipMembershipTier,
} from '../../types/admin';

interface AdminVipChatResponse {
  config: VipChatAdminConfig;
  usage: {
    totalMessages: number;
    activeUsersCount: number;
    memberControls: VipChatMemberControlRow[];
  };
  onlineMembers: Array<{ ahUid: string; displayName: string; role: string; online: boolean }>;
  mediaCount: number;
}

interface PrivateMediaItem {
  id: string;
  originalName: string;
  kind: 'PHOTO' | 'VIDEO' | 'VOICE' | 'FILE';
  sizeBytes: number;
  uploaderAhUid: string;
  uploaderDisplayName: string;
  createdAt: string;
}

function fmtSize(b: number): string {
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

export function AdminVipChatControlModule({
  onPolicyUpdated,
}: {
  onPolicyUpdated: () => void;
}) {
  const [subTab, setSubTab] = useState<'controls' | 'moderation' | 'media'>('controls');
  const [config, setConfig] = useState<VipChatAdminConfig | null>(null);
  const [members, setMembers] = useState<VipChatMemberControlRow[]>([]);
  const [messages, setMessages] = useState<VipGroupMessageRecord[]>([]);
  const [media, setMedia] = useState<PrivateMediaItem[]>([]);
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const [searchQ, setSearchQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [enabled, setEnabled] = useState(true);
  const [aiEnabled, setAiEnabled] = useState(true);
  const [groupChatEnabled, setGroupChatEnabled] = useState(true);
  const [globalMode, setGlobalMode] = useState<FeatureGlobalMode>('FREE');
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(25);
  const [welcomeMessage, setWelcomeMessage] = useState('');
  const [systemNotice, setSystemNotice] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const data = await apiFetch<AdminVipChatResponse>('/api/admin/vip-chat/config');
      setConfig(data.config);
      setMembers(data.usage.memberControls || []);
      setEnabled(data.config.enabled);
      setAiEnabled(data.config.aiEnabled !== false);
      setGroupChatEnabled(data.config.groupChatEnabled !== false);
      setGlobalMode(data.config.globalMode);
      setMaxFileSizeMb(data.config.maxFileSizeMb || 25);
      setWelcomeMessage(data.config.welcomeMessage || '');
      setSystemNotice(data.config.systemNotice || '');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load VIP Chat admin panel.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadModeration = useCallback(async () => {
    try {
      const res = await apiFetch<{ messages: VipGroupMessageRecord[] }>('/api/admin/vip-chat/messages');
      setMessages(res.messages || []);
    } catch {
      // ignore
    }
  }, []);

  const loadMedia = useCallback(async () => {
    try {
      const res = await apiFetch<{ media: PrivateMediaItem[] }>('/api/admin/vip-chat/media');
      setMedia(res.media || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (subTab === 'moderation') void loadModeration();
    if (subTab === 'media') void loadMedia();
  }, [subTab, loadModeration, loadMedia]);

  // Dedicated IMMEDIATE Admin AI Master Switch
  const handleToggleAiSwitch = async (next: boolean) => {
    setSaving(true);
    setNotice('');
    setErrorMsg('');
    try {
      await apiFetch('/api/admin/vip-chat/ai-switch', {
        method: 'PATCH',
        body: JSON.stringify({ aiEnabled: next }),
      });
      setAiEnabled(next);
      setNotice(next ? 'AI ACTIVE in VIP Group Chat (effective immediately).' : 'AI DISABLED in VIP Group Chat (effective immediately — human chat stays active).');
      onPolicyUpdated();
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update AI master switch.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveGlobal = async () => {
    setSaving(true);
    setNotice('');
    setErrorMsg('');
    try {
      await apiFetch('/api/admin/vip-chat/config', {
        method: 'PATCH',
        body: JSON.stringify({
          enabled,
          aiEnabled,
          groupChatEnabled,
          maxFileSizeMb: Number(maxFileSizeMb) || 25,
          globalMode: enabled ? (globalMode === 'DISABLED' ? 'FREE' : globalMode) : 'DISABLED',
          welcomeMessage,
          systemNotice,
        }),
      });
      setNotice('VIP Group Chat configuration saved.');
      onPolicyUpdated();
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  const updateSingleUser = async (
    targetUid: string,
    patch: Partial<{
      membershipTier: VipMembershipTier;
      accountLocked: boolean;
      accountSuspended: boolean;
      isTeamMember: boolean;
      aiAccessExplicit: 'DEFAULT' | 'ALLOW' | 'LOCK';
      vipChatExplicit: 'DEFAULT' | 'ALLOW' | 'LOCK';
    }>,
    label: string
  ) => {
    setErrorMsg('');
    setNotice('');
    try {
      await apiFetch('/api/admin/uid-control/user-controls', {
        method: 'POST',
        body: JSON.stringify({ targetUid, ...patch, reason: label }),
      });
      setNotice(`Updated ${targetUid}: ${label}`);
      onPolicyUpdated();
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update user control.');
    }
  };

  const applyBulk = async (action: string) => {
    if (selectedUids.length === 0) return;
    setErrorMsg('');
    setNotice('');
    try {
      await apiFetch('/api/admin/uid-control/bulk-action', {
        method: 'POST',
        body: JSON.stringify({ targetUids: selectedUids, action }),
      });
      setNotice(`Applied ${action} to ${selectedUids.length} user(s).`);
      setSelectedUids([]);
      onPolicyUpdated();
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk action failed.');
    }
  };

  const handleModerateDelete = async (id: string) => {
    try {
      await apiFetch(`/api/admin/vip-chat/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadModeration();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove message.');
    }
  };

  const handleDeleteMedia = async (id: string) => {
    try {
      await apiFetch(`/api/admin/vip-chat/media/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadMedia();
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete media.');
    }
  };

  const filteredMembers = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.ahUid.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q) ||
        (m.email || '').toLowerCase().includes(q)
    );
  }, [members, searchQ]);

  const toggleSelect = (uid: string) => {
    setSelectedUids((prev) => (prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]));
  };

  return (
    <div className="space-y-4 font-mono">
      {/* Header + Dedicated AI MASTER SWITCH */}
      <div className="rounded-xl border border-[#D4AF37]/50 bg-[#0D0D0D] p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Crown className="w-5 h-5 text-[#D4AF37]" />
            <h2 className="font-display text-lg font-bold text-[#F5D76E]">
              VIP COMMUNITY &amp; ADMIN USER CONTROL
            </h2>
          </div>
          <p className="text-[11px] text-[#A6A6A6]">
            Master AI switch, real-time group chat settings, individual AH UID controls, bulk actions, moderation &amp; private media.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleToggleAiSwitch(!aiEnabled)}
            className={`h-10 px-4 rounded-lg border-2 font-bold text-xs inline-flex items-center gap-2 cursor-pointer transition-colors ${
              aiEnabled
                ? 'border-purple-400 bg-purple-900/40 text-purple-100 hover:bg-purple-800/50'
                : 'border-[#FF4D5A] bg-[#1F0B0D] text-[#FF8A93] hover:bg-[#2C1014]'
            }`}
          >
            {aiEnabled ? <Bot className="w-4 h-4" /> : <PowerOff className="w-4 h-4" />}
            <span>VIP CHAT AI: {aiEnabled ? 'ACTIVE (ON)' : 'DISABLED (OFF)'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="h-10 w-10 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded border border-[#00D68F]/50 bg-[#0B1C16] px-3 py-2 text-xs text-[#00D68F] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" /> {notice}
        </div>
      )}
      {errorMsg && (
        <div className="rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] px-3 py-2 text-xs text-[#FF4D5A] flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" /> {errorMsg}
        </div>
      )}

      {/* Global Settings Card */}
      <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <label className="space-y-1">
          <span className="text-[10px] text-[#A6A6A6]">VIP CHAT MODULE</span>
          <button
            type="button"
            onClick={() => setEnabled((v) => !v)}
            className={`w-full h-9 rounded border font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
              enabled ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]' : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
            }`}
          >
            <Power className="w-3.5 h-3.5" /> {enabled ? 'ENABLED' : 'DISABLED'}
          </button>
        </label>
        <label className="space-y-1">
          <span className="text-[10px] text-[#A6A6A6]">GROUP CHAT MODE</span>
          <select
            value={globalMode}
            onChange={(e) => setGlobalMode(e.target.value as FeatureGlobalMode)}
            className="w-full h-9 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5D76E]"
          >
            <option value="FREE">FREE (All Authorized)</option>
            <option value="PAID">PAID / VIP Only</option>
            <option value="DISABLED">DISABLED</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-[10px] text-[#A6A6A6]">MAX MEDIA UPLOAD (MB)</span>
          <input
            type="number"
            min={1}
            max={50}
            value={maxFileSizeMb}
            onChange={(e) => setMaxFileSizeMb(Number(e.target.value))}
            className="w-full h-9 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]"
          />
        </label>
        <div className="flex items-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveGlobal()}
            className="w-full h-9 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" /> Save Settings
          </button>
        </div>
        <label className="md:col-span-2 space-y-1">
          <span className="text-[10px] text-[#A6A6A6]">WELCOME MESSAGE</span>
          <input
            value={welcomeMessage}
            onChange={(e) => setWelcomeMessage(e.target.value)}
            className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]"
          />
        </label>
        <label className="md:col-span-2 space-y-1">
          <span className="text-[10px] text-[#A6A6A6]">PINNED SYSTEM NOTICE</span>
          <input
            value={systemNotice}
            onChange={(e) => setSystemNotice(e.target.value)}
            className="w-full h-8 px-2 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]"
          />
        </label>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => setSubTab('controls')}
          className={`h-8 px-3 rounded border inline-flex items-center gap-1.5 cursor-pointer ${
            subTab === 'controls' ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold' : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6]'
          }`}
        >
          <Users className="w-3.5 h-3.5" /> Individual &amp; Bulk UID Controls ({members.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('moderation')}
          className={`h-8 px-3 rounded border inline-flex items-center gap-1.5 cursor-pointer ${
            subTab === 'moderation' ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold' : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6]'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" /> Message Moderation
        </button>
        <button
          type="button"
          onClick={() => setSubTab('media')}
          className={`h-8 px-3 rounded border inline-flex items-center gap-1.5 cursor-pointer ${
            subTab === 'media' ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold' : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6]'
          }`}
        >
          <ImageIcon className="w-3.5 h-3.5" /> Private Media Manager
        </button>
      </div>

      {/* INDIVIDUAL + BULK CONTROLS */}
      {subTab === 'controls' && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] overflow-hidden">
          <div className="p-3 border-b border-[#302719] flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="Search AH UID, name, or email…"
              className="h-8 w-64 px-2.5 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5]"
            />
            {selectedUids.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[#F5D76E] mr-1">{selectedUids.length} selected:</span>
                {[
                  ['ENABLE_VIP_CHAT', 'VIP ON'],
                  ['DISABLE_VIP_CHAT', 'VIP OFF'],
                  ['ENABLE_AI', 'AI ON'],
                  ['DISABLE_AI', 'AI OFF'],
                  ['LOCK_ACCOUNT', 'Lock'],
                  ['UNLOCK_ACCOUNT', 'Unlock'],
                  ['SET_VIP', 'Set VIP'],
                  ['SET_PAID', 'Set Paid'],
                  ['SET_FREE', 'Set Free'],
                ].map(([act, lbl]) => (
                  <button
                    key={act}
                    type="button"
                    onClick={() => void applyBulk(act)}
                    className="px-2 py-1 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E] text-[10px] cursor-pointer"
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="bg-[#050505] text-[#A6A6A6] border-b border-[#302719]">
                <tr>
                  <th className="py-2 px-2 w-8" />
                  <th className="py-2 px-2 text-left">User / AH UID</th>
                  <th className="py-2 px-2 text-left">Membership</th>
                  <th className="py-2 px-2 text-center">Account</th>
                  <th className="py-2 px-2 text-center">AI Access</th>
                  <th className="py-2 px-2 text-center">VIP Chat</th>
                  <th className="py-2 px-2 text-center">Team</th>
                  <th className="py-2 px-2 text-center">Suspend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/50">
                {filteredMembers.map((u) => (
                  <tr key={u.traderId} className="hover:bg-[#141414]">
                    <td className="py-2 px-2 text-center">
                      <input
                        type="checkbox"
                        checked={selectedUids.includes(u.ahUid)}
                        onChange={() => toggleSelect(u.ahUid)}
                        className="accent-[#D4AF37]"
                      />
                    </td>
                    <td className="py-2 px-2">
                      <div className="font-semibold text-[#F5F5F5] flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${u.online ? 'bg-[#00D68F]' : 'bg-[#555555]'}`} />
                        {u.displayName}
                      </div>
                      <div className="text-[10px] text-[#F5D76E]">{u.ahUid}</div>
                    </td>
                    <td className="py-2 px-2">
                      <select
                        value={u.membershipTier}
                        onChange={(e) =>
                          void updateSingleUser(u.ahUid, { membershipTier: e.target.value as VipMembershipTier }, `Membership -> ${e.target.value}`)
                        }
                        className="h-7 px-1.5 rounded border border-[#302719] bg-[#050505] text-[#F5F5F5] text-[10px]"
                      >
                        <option value="FREE">FREE</option>
                        <option value="PAID">PAID</option>
                        <option value="VIP">VIP</option>
                      </select>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          void updateSingleUser(u.ahUid, { accountLocked: !u.accountLocked }, u.accountLocked ? 'Account Unlocked' : 'Account Locked')
                        }
                        className={`px-2 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 cursor-pointer ${
                          u.accountLocked ? 'border-[#FF4D5A] bg-[#1F0B0D] text-[#FF4D5A]' : 'border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F]'
                        }`}
                      >
                        {u.accountLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        {u.accountLocked ? 'LOCKED' : 'OPEN'}
                      </button>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          void updateSingleUser(
                            u.ahUid,
                            { aiAccessExplicit: u.aiAccessAllowed ? 'LOCK' : 'ALLOW' },
                            u.aiAccessAllowed ? 'AI Access Disabled' : 'AI Access Enabled'
                          )
                        }
                        className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                          u.aiAccessAllowed ? 'border-purple-400/50 bg-purple-950/40 text-purple-200' : 'border-[#302719] bg-[#141414] text-[#888888]'
                        }`}
                      >
                        {u.aiAccessAllowed ? 'AI ON' : 'AI OFF'}
                      </button>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          void updateSingleUser(
                            u.ahUid,
                            { vipChatExplicit: u.vipChatAllowed ? 'LOCK' : 'ALLOW' },
                            u.vipChatAllowed ? 'VIP Chat Disabled' : 'VIP Chat Enabled'
                          )
                        }
                        className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                          u.vipChatAllowed ? 'border-[#D4AF37]/60 bg-[#1A1710] text-[#F5D76E]' : 'border-[#302719] bg-[#141414] text-[#888888]'
                        }`}
                      >
                        {u.vipChatAllowed ? 'ALLOWED' : 'BLOCKED'}
                      </button>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          void updateSingleUser(u.ahUid, { isTeamMember: !u.isTeamMember }, u.isTeamMember ? 'Removed Team Role' : 'Granted Team Role')
                        }
                        className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                          u.isTeamMember ? 'border-[#38BDF8]/60 bg-[#0C2230] text-[#38BDF8]' : 'border-[#302719] bg-[#050505] text-[#777777]'
                        }`}
                      >
                        {u.isTeamMember ? 'TEAM' : '—'}
                      </button>
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          void updateSingleUser(
                            u.ahUid,
                            { accountSuspended: !u.accountSuspended },
                            u.accountSuspended ? 'Reactivated Account' : 'Suspended Account'
                          )
                        }
                        className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                          u.accountSuspended ? 'border-[#FF4D5A] bg-[#1F0B0D] text-[#FF4D5A]' : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                        }`}
                      >
                        {u.accountSuspended ? 'SUSPENDED' : 'ACTIVE'}
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredMembers.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-6 text-center text-[#8E8E8E]">
                      No registered users match this filter yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MESSAGE MODERATION */}
      {subTab === 'moderation' && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] overflow-hidden divide-y divide-[#302719]/50 max-h-[480px] overflow-y-auto">
          {messages.length === 0 && <div className="p-6 text-center text-xs text-[#8E8E8E]">No group messages yet.</div>}
          {messages.map((m) => (
            <div key={m.id} className="p-3 flex items-start justify-between gap-3 text-xs">
              <div className="min-w-0 space-y-0.5">
                <div className="text-[10px] text-[#A6A6A6]">
                  <span className="text-[#F5D76E] font-semibold">{m.senderDisplayName}</span> ({m.senderAhUid} · {m.senderRole}) · {new Date(m.timestamp).toLocaleString()}
                </div>
                <div className={m.deletedAt ? 'italic text-[#777777]' : 'text-[#F0F0F0] break-words'}>{m.content}</div>
              </div>
              {!m.deletedAt && (
                <button
                  type="button"
                  onClick={() => void handleModerateDelete(m.id)}
                  className="px-2 py-1 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> Remove
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* PRIVATE MEDIA MANAGER */}
      {subTab === 'media' && (
        <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] overflow-hidden divide-y divide-[#302719]/50 max-h-[480px] overflow-y-auto">
          {media.length === 0 && <div className="p-6 text-center text-xs text-[#8E8E8E]">No private VIP media uploaded yet.</div>}
          {media.map((item) => (
            <div key={item.id} className="p-3 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                {item.kind === 'PHOTO' ? <ImageIcon className="w-4 h-4 text-[#D4AF37]" /> : item.kind === 'VIDEO' ? <Film className="w-4 h-4 text-[#D4AF37]" /> : <Mic className="w-4 h-4 text-[#D4AF37]" />}
                <div className="min-w-0">
                  <div className="text-[#F5F5F5] truncate">{item.originalName} ({fmtSize(item.sizeBytes)})</div>
                  <div className="text-[10px] text-[#8E8E8E]">{item.uploaderDisplayName} ({item.uploaderAhUid}) · {new Date(item.createdAt).toLocaleString()}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleDeleteMedia(item.id)}
                className="px-2 py-1 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" /> Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
