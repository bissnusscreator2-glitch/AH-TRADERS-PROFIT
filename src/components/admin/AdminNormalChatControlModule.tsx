import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  Eye,
  Lock,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface AdminChatUser {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl?: string;
  presence?: { status: 'ONLINE' | 'AWAY' | 'OFFLINE' };
  muted: boolean;
  blocked: boolean;
  reason: string;
}

interface AdminChatConv {
  id: string;
  type: 'DM' | 'GROUP';
  title: string;
  description?: string;
  avatarUrl?: string;
  isOfficial?: boolean;
  locked?: boolean;
  isPaid?: boolean;
  paidPriceLabel?: string;
  paidUserIds?: string[];
  paidAhUids?: string[];
  ownerId?: string;
  adminIds: string[];
  memberIds: string[];
  memberCount: number;
  members?: AdminChatUser[];
  lastMessagePreview?: string;
  lastMessageAt?: string;
  callStats?: {
    totalCalls: number;
    completedCalls: number;
    missedCalls: number;
    totalDurationSec: number;
  };
}

interface AdminAuditMsg {
  id: string;
  conversationId: string;
  senderId: string;
  senderAhUid: string;
  senderDisplayName: string;
  content: string;
  callMeta?: {
    mode: 'VOICE' | 'VIDEO';
    status: 'COMPLETED' | 'MISSED' | 'DECLINED' | 'NO_ANSWER';
    durationSec: number;
  };
  attachments?: Array<{ id: string; kind: string; originalName: string; privateUrl: string }>;
  createdAt: string;
  deletedAt?: string | null;
}

interface AdminChatConfig {
  enabled: boolean;
  dmEnabled: boolean;
  groupsEnabled: boolean;
  maxFileSizeMb: number;
  disabledMessage: string;
}

export function AdminNormalChatControlModule({ onPolicyUpdated }: { onPolicyUpdated?: () => void }) {
  const [subTab, setSubTab] = useState<'groups' | 'audit' | 'users'>('groups');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  const [officialGroupId, setOfficialGroupId] = useState('grp_ah_trading_official');
  const [config, setConfig] = useState<AdminChatConfig | null>(null);
  const [conversations, setConversations] = useState<AdminChatConv[]>([]);
  const [users, setUsers] = useState<AdminChatUser[]>([]);

  // Selected group editor
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [gTitle, setGTitle] = useState('');
  const [gDesc, setGDesc] = useState('');
  const [gAvatarUrl, setGAvatarUrl] = useState('');
  const [gLocked, setGLocked] = useState(false);
  const [gIsPaid, setGIsPaid] = useState(false);
  const [gPriceLabel, setGPriceLabel] = useState('');
  const [paidUidInput, setPaidUidInput] = useState('');
  const [adminUserFilter, setAdminUserFilter] = useState('');
  const iconFileRef = useRef<HTMLInputElement | null>(null);

  // Create group form
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newAddAll, setNewAddAll] = useState(true);
  const [newIsPaid, setNewIsPaid] = useState(false);
  const [newPrice, setNewPrice] = useState('');

  // Audit viewer
  const [auditQuery, setAuditQuery] = useState('');
  const [auditConvId, setAuditConvId] = useState<string>('');
  const [auditMessages, setAuditMessages] = useState<AdminAuditMsg[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  // Users filter
  const [userQuery, setUserQuery] = useState('');

  const flash = (msg: string) => {
    setToast(msg);
    setError('');
    window.setTimeout(() => setToast((c) => (c === msg ? '' : c)), 3000);
  };

  const loadOverview = useCallback(async () => {
    try {
      const data = await apiFetch<{
        ok: boolean;
        officialGroupId: string;
        config: AdminChatConfig;
        conversations: AdminChatConv[];
        users: AdminChatUser[];
      }>('/api/admin/chat/overview');
      setOfficialGroupId(data.officialGroupId || 'grp_ah_trading_official');
      setConfig(data.config);
      setConversations(data.conversations || []);
      setUsers(data.users || []);
      setSelectedGroupId((prev) => {
        if (prev && (data.conversations || []).some((c) => c.id === prev && c.type === 'GROUP')) return prev;
        return data.officialGroupId || (data.conversations || []).find((c) => c.type === 'GROUP')?.id || '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load chat admin overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const groups = useMemo(
    () =>
      conversations
        .filter((c) => c.type === 'GROUP')
        .sort((a, b) => Number(Boolean(b.isOfficial)) - Number(Boolean(a.isOfficial))),
    [conversations]
  );

  const selectedGroup = useMemo(
    () => groups.find((g) => g.id === selectedGroupId) || groups[0] || null,
    [groups, selectedGroupId]
  );

  useEffect(() => {
    if (!selectedGroup) return;
    setGTitle(selectedGroup.title || '');
    setGDesc(selectedGroup.description || '');
    setGAvatarUrl(selectedGroup.avatarUrl || (selectedGroup.isOfficial ? '/pwa-192x192.png' : ''));
    setGLocked(Boolean(selectedGroup.locked));
    setGIsPaid(Boolean(selectedGroup.isPaid));
    setGPriceLabel(selectedGroup.paidPriceLabel || '');
  }, [selectedGroup]);

  const loadAuditMessages = useCallback(async (convId: string) => {
    if (!convId) return;
    setAuditConvId(convId);
    setAuditLoading(true);
    try {
      const data = await apiFetch<{ ok: boolean; messages: AdminAuditMsg[] }>(
        `/api/admin/chat/conversations/${encodeURIComponent(convId)}/messages`
      );
      setAuditMessages(data.messages || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load conversation messages.');
    } finally {
      setAuditLoading(false);
    }
  }, []);

  const handleSaveGroup = async () => {
    if (!selectedGroup) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch(`/api/admin/chat/groups/${encodeURIComponent(selectedGroup.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: gTitle.trim(),
          description: gDesc.trim(),
          avatarUrl: gAvatarUrl.trim(),
          locked: gLocked,
          isPaid: gIsPaid,
          paidPriceLabel: gPriceLabel.trim(),
        }),
      });
      await loadOverview();
      onPolicyUpdated?.();
      flash('Group settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save group.');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadGroupIcon = async (file: File) => {
    if (!selectedGroup) return;
    setSaving(true);
    setError('');
    try {
      const reader = new FileReader();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{ ok: boolean; group: AdminChatConv }>(
        `/api/admin/chat/groups/${encodeURIComponent(selectedGroup.id)}/icon`,
        {
          method: 'POST',
          body: JSON.stringify({ dataBase64: dataUrl }),
        }
      );
      if (res.group?.avatarUrl) setGAvatarUrl(res.group.avatarUrl);
      await loadOverview();
      flash('Group icon updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload icon.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleGroupAdmin = async (traderId: string) => {
    if (!selectedGroup) return;
    const isAlready = selectedGroup.adminIds.includes(traderId);
    const nextAdmins = isAlready
      ? selectedGroup.adminIds.filter((id) => id !== traderId)
      : Array.from(new Set([...selectedGroup.adminIds, traderId]));
    setSaving(true);
    try {
      await apiFetch(`/api/admin/chat/groups/${encodeURIComponent(selectedGroup.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ adminIds: nextAdmins }),
      });
      await loadOverview();
      flash(isAlready ? 'Removed group admin.' : 'Assigned group admin.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update admin list.');
    } finally {
      setSaving(false);
    }
  };

  const handlePaidAccess = async (action: 'grant' | 'revoke', target: { traderId?: string; ahUid?: string }) => {
    if (!selectedGroup) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch(`/api/admin/chat/groups/${encodeURIComponent(selectedGroup.id)}/paid-access`, {
        method: 'POST',
        body: JSON.stringify({ action, ...target }),
      });
      if (action === 'grant' && target.ahUid) setPaidUidInput('');
      await loadOverview();
      flash(action === 'grant' ? 'Paid access granted.' : 'Paid access revoked.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update paid access.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setSaving(true);
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; group: AdminChatConv }>('/api/admin/chat/groups', {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle.trim(),
          description: newDesc.trim(),
          addAllUsers: newAddAll,
          isPaid: newIsPaid,
          paidPriceLabel: newPrice.trim(),
          privacy: 'PUBLIC',
        }),
      });
      setNewTitle('');
      setNewDesc('');
      setNewIsPaid(false);
      setNewPrice('');
      setShowCreateGroup(false);
      await loadOverview();
      if (res.group?.id) setSelectedGroupId(res.group.id);
      flash('Group created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create group.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAuditMessage = async (messageId: string) => {
    try {
      await apiFetch(`/api/admin/chat/message/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
      if (auditConvId) await loadAuditMessages(auditConvId);
      flash('Message removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove message.');
    }
  };

  const handleUpdateUserRestriction = async (traderId: string, patch: { muted?: boolean; blocked?: boolean }) => {
    try {
      await apiFetch(`/api/admin/chat/user/${encodeURIComponent(traderId)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadOverview();
      flash('User chat restriction updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user.');
    }
  };

  const handleSaveGlobalConfig = async (patch: Partial<AdminChatConfig>) => {
    if (!config) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; config: AdminChatConfig }>('/api/admin/chat/config', {
        method: 'PATCH',
        body: JSON.stringify({ ...config, ...patch }),
      });
      setConfig(res.config);
      onPolicyUpdated?.();
      flash('Global chat settings updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update settings.');
    } finally {
      setSaving(false);
    }
  };

  const filteredAuditConvs = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    return conversations.filter((c) => {
      if (!q) return true;
      const memberNames = (c.members || []).map((m) => `${m.displayName} ${m.ahUid}`).join(' ').toLowerCase();
      return c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q) || memberNames.includes(q);
    });
  }, [conversations, auditQuery]);

  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase();
    return users.filter(
      (u) => !q || u.displayName.toLowerCase().includes(q) || u.ahUid.toLowerCase().includes(q) || u.traderId.toLowerCase().includes(q)
    );
  }, [users, userQuery]);

  const filteredAdminCandidates = useMemo(() => {
    const q = adminUserFilter.trim().toLowerCase();
    return users
      .filter((u) => !q || u.displayName.toLowerCase().includes(q) || u.ahUid.toLowerCase().includes(q))
      .slice(0, 40);
  }, [users, adminUserFilter]);

  if (loading) {
    return (
      <div className="p-8 text-center font-mono text-xs text-[#A6A6A6]">
        Loading Chat &amp; Groups Control...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#302719] pb-3">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E] flex items-center gap-2">
            <MessageSquare className="w-5 h-5" />
            Chat &amp; Groups Control
          </h2>
          <p className="text-xs text-[#A6A6A6] mt-0.5">
            Manage Official AH TRADING group, lock/paid access by UID, group admins &amp; verify any user chat.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="h-8 px-3 rounded border border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowCreateGroup((v) => !v)}
            className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> New Group
          </button>
        </div>
      </div>

      {toast && (
        <div className="px-3 py-2 rounded border border-[#00D68F]/40 bg-[#071A12] text-xs font-mono text-[#00D68F] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" /> {toast}
        </div>
      )}
      {error && (
        <div className="px-3 py-2 rounded border border-[#FF4D5A]/40 bg-[#1B090B] text-xs font-mono text-[#FF4D5A]">
          {error}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { id: 'groups', label: 'Official & Groups', icon: Users },
            { id: 'audit', label: 'Verify User Chats', icon: Eye },
            { id: 'users', label: 'Users & Global Settings', icon: Shield },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`h-9 px-3.5 rounded-lg border text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                active
                  ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                  : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6] hover:text-[#F5D76E]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {showCreateGroup && (
        <form onSubmit={(e) => void handleCreateGroup(e)} className="p-4 rounded-xl border border-[#D4AF37]/40 bg-[#0D0D0D] space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-bold text-[#F5D76E]">Create New Group</span>
            <button type="button" onClick={() => setShowCreateGroup(false)} className="text-[#A6A6A6] cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <input
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Group title..."
              className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
            />
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Description..."
              className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono text-[#CCC]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={newAddAll} onChange={(e) => setNewAddAll(e.target.checked)} />
              Auto-add all current users
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={newIsPaid} onChange={(e) => setNewIsPaid(e.target.checked)} />
              Paid group
            </label>
            {newIsPaid && (
              <input
                type="text"
                value={newPrice}
                onChange={(e) => setNewPrice(e.target.value)}
                placeholder="Price label (e.g. $25/mo)"
                className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
              />
            )}
          </div>
          <button
            type="submit"
            disabled={saving}
            className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] font-mono text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            Create Group
          </button>
        </form>
      )}

      {subTab === 'groups' && (
        <div className="grid lg:grid-cols-[280px,1fr] gap-4">
          <div className="space-y-2">
            {groups.map((g) => {
              const isSel = selectedGroup?.id === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGroupId(g.id)}
                  className={`w-full p-2.5 rounded-xl border text-left flex items-center gap-2.5 cursor-pointer ${
                    isSel
                      ? 'border-[#D4AF37] bg-[#1A150B]'
                      : 'border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37]/50'
                  }`}
                >
                  <img
                    src={g.avatarUrl || (g.isOfficial ? '/pwa-192x192.png' : '/pwa-192x192.png')}
                    alt={g.title}
                    className="w-10 h-10 rounded-full object-cover border border-[#302719] shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-[#F5F5F5] truncate flex items-center gap-1.5">
                      <span className="truncate">{g.title}</span>
                      {(g.isOfficial || g.id === officialGroupId) && (
                        <Crown className="w-3 h-3 text-[#F5D76E] shrink-0" />
                      )}
                    </div>
                    <div className="text-[10px] font-mono text-[#A6A6A6] flex items-center gap-1.5 mt-0.5">
                      <span>{g.memberCount} members</span>
                      {g.locked && <span className="text-[#FF4D5A]">· LOCKED</span>}
                      {g.isPaid && <span className="text-[#FBBF24]">· PAID</span>}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedGroup && (
            <div className="p-4 rounded-xl border border-[#302719] bg-[#0D0D0D] space-y-5">
              <div className="flex flex-wrap items-center gap-3 pb-3 border-b border-[#302719]">
                <img
                  src={gAvatarUrl || '/pwa-192x192.png'}
                  alt={gTitle}
                  className="w-14 h-14 rounded-full object-cover border border-[#D4AF37]/60 shrink-0"
                />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-[#F5D76E] truncate">{selectedGroup.title}</span>
                    {selectedGroup.isOfficial && (
                      <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[#F5D76E] text-[10px] font-mono font-bold">
                        OFFICIAL AUTO-JOIN
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={iconFileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadGroupIcon(f);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => iconFileRef.current?.click()}
                      className="h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#050505] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" /> Upload Icon
                    </button>
                    <button
                      type="button"
                      onClick={() => setGAvatarUrl('/pwa-192x192.png')}
                      className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] text-[10px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      Use App Logo
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[10px] font-mono text-[#A6A6A6]">Group Title</span>
                  <input
                    type="text"
                    value={gTitle}
                    onChange={(e) => setGTitle(e.target.value)}
                    className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] font-mono text-[#A6A6A6]">Icon URL</span>
                  <input
                    type="text"
                    value={gAvatarUrl}
                    onChange={(e) => setGAvatarUrl(e.target.value)}
                    placeholder="/pwa-192x192.png"
                    className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                  />
                </label>
                <label className="space-y-1 sm:col-span-2">
                  <span className="text-[10px] font-mono text-[#A6A6A6]">Description</span>
                  <input
                    type="text"
                    value={gDesc}
                    onChange={(e) => setGDesc(e.target.value)}
                    className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                  />
                </label>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setGLocked((v) => !v)}
                  className={`p-3 rounded-lg border text-left flex items-center justify-between cursor-pointer ${
                    gLocked
                      ? 'border-[#FF4D5A]/60 bg-[#1B090B] text-[#FF4D5A]'
                      : 'border-[#302719] bg-[#050505] text-[#CCC]'
                  }`}
                >
                  <span className="text-xs font-mono font-bold inline-flex items-center gap-2">
                    {gLocked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4 text-[#00D68F]" />}
                    {gLocked ? 'Group Locked (Admins Only)' : 'Group Unlocked (Everyone)'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setGIsPaid((v) => !v)}
                  className={`p-3 rounded-lg border text-left flex items-center justify-between cursor-pointer ${
                    gIsPaid
                      ? 'border-[#F59E0B]/60 bg-[#1D1506] text-[#FBBF24]'
                      : 'border-[#302719] bg-[#050505] text-[#CCC]'
                  }`}
                >
                  <span className="text-xs font-mono font-bold inline-flex items-center gap-2">
                    <Crown className="w-4 h-4" />
                    {gIsPaid ? 'Paid Group (Restricted)' : 'Free Group (Open)'}
                  </span>
                </button>
              </div>

              {gIsPaid && (
                <div className="p-3 rounded-lg border border-[#F59E0B]/40 bg-[#130E05] space-y-3">
                  <div className="grid sm:grid-cols-[1fr,auto] gap-2">
                    <input
                      type="text"
                      value={gPriceLabel}
                      onChange={(e) => setGPriceLabel(e.target.value)}
                      placeholder="Price label (e.g. $50 / Month)"
                      className="h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                    />
                    <span className="text-[10px] font-mono text-[#FBBF24] self-center">
                      {(selectedGroup.paidUserIds?.length || 0) + (selectedGroup.paidAhUids?.length || 0)} entries allowed
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={paidUidInput}
                      onChange={(e) => setPaidUidInput(e.target.value)}
                      placeholder="Enter AH UID (e.g. AH-123456) to grant paid access"
                      className="flex-1 min-w-[200px] h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePaidAccess('grant', { ahUid: paidUidInput.trim() })}
                      disabled={!paidUidInput.trim() || saving}
                      className="h-9 px-3.5 rounded bg-[#00D68F] text-[#050505] font-mono text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <UserPlus className="w-3.5 h-3.5" /> Grant by UID
                    </button>
                  </div>
                  {(selectedGroup.paidAhUids || []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {(selectedGroup.paidAhUids || []).map((uid) => (
                        <span key={uid} className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-[#050505] border border-[#F59E0B]/50 text-[10px] font-mono text-[#FBBF24]">
                          {uid}
                          <button
                            type="button"
                            onClick={() => void handlePaidAccess('revoke', { ahUid: uid })}
                            className="hover:text-[#FF4D5A] cursor-pointer"
                            title="Revoke access"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveGroup()}
                  className="h-9 px-5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-mono text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Group Settings'}
                </button>
              </div>

              <div className="pt-3 border-t border-[#302719] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-mono font-bold text-[#F5D76E] flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" /> Assign Group Admins &amp; Paid Users
                  </span>
                  <input
                    type="text"
                    value={adminUserFilter}
                    onChange={(e) => setAdminUserFilter(e.target.value)}
                    placeholder="Filter by name or AH UID..."
                    className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto divide-y divide-[#302719]/50 rounded border border-[#302719] bg-[#050505]">
                  {filteredAdminCandidates.map((u) => {
                    const isGrpAdmin = selectedGroup.adminIds.includes(u.traderId);
                    const hasPaid =
                      (selectedGroup.paidUserIds || []).includes(u.traderId) ||
                      (selectedGroup.paidAhUids || []).includes((u.ahUid || '').toUpperCase());
                    return (
                      <div key={u.traderId} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-[#F5F5F5] truncate">{u.displayName}</div>
                          <div className="text-[10px] font-mono text-[#A6A6A6]">{u.ahUid}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleToggleGroupAdmin(u.traderId)}
                            className={`h-7 px-2 rounded border text-[10px] font-mono font-bold cursor-pointer inline-flex items-center gap-1 ${
                              isGrpAdmin
                                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                                : 'border-[#302719] text-[#A6A6A6] hover:border-[#38BDF8] hover:text-[#38BDF8]'
                            }`}
                          >
                            {isGrpAdmin ? <UserMinus className="w-3 h-3" /> : <Shield className="w-3 h-3" />}
                            {isGrpAdmin ? 'Remove Admin' : 'Make Admin'}
                          </button>
                          {gIsPaid && (
                            <button
                              type="button"
                              onClick={() =>
                                void handlePaidAccess(hasPaid ? 'revoke' : 'grant', {
                                  traderId: u.traderId,
                                  ahUid: u.ahUid,
                                })
                              }
                              className={`h-7 px-2 rounded border text-[10px] font-mono font-bold cursor-pointer ${
                                hasPaid
                                  ? 'border-[#00D68F] bg-[#00D68F]/15 text-[#00D68F]'
                                  : 'border-[#302719] text-[#FBBF24] hover:border-[#FBBF24]'
                              }`}
                            >
                              {hasPaid ? 'Paid ✓' : 'Grant Paid'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'audit' && (
        <div className="grid lg:grid-cols-[300px,1fr] gap-4">
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#A6A6A6] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder="Search user, UID, group..."
                className="w-full h-9 pl-8 pr-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
              />
            </div>
            <div className="max-h-[540px] overflow-y-auto space-y-1.5">
              {filteredAuditConvs.map((c) => {
                const label =
                  c.type === 'GROUP'
                    ? c.title
                    : (c.members || []).map((m) => m.displayName).join(' ↔ ') || c.id;
                const active = auditConvId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => void loadAuditMessages(c.id)}
                    className={`w-full p-2.5 rounded-lg border text-left cursor-pointer ${
                      active ? 'border-[#D4AF37] bg-[#1A150B]' : 'border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37]/40'
                    }`}
                  >
                    <div className="text-xs font-bold text-[#F5F5F5] truncate">
                      {c.type === 'GROUP' ? `[GRP] ${label}` : `[DM] ${label}`}
                    </div>
                    <div className="text-[10px] font-mono text-[#A6A6A6] truncate mt-0.5">
                      {c.lastMessagePreview || 'No messages yet'}
                    </div>
                    {c.callStats && c.callStats.totalCalls > 0 && (
                      <div className="text-[9px] font-mono text-[#F5D76E] mt-0.5">
                        Calls: {c.callStats.totalCalls} · Missed: {c.callStats.missedCalls}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-4 rounded-xl border border-[#302719] bg-[#0D0D0D] min-h-[420px] max-h-[600px] overflow-y-auto space-y-2.5">
            {!auditConvId ? (
              <div className="text-center text-xs font-mono text-[#888] py-16">
                Select any DM or Group on the left to verify messages.
              </div>
            ) : auditLoading ? (
              <div className="text-center text-xs font-mono text-[#A6A6A6] py-16">Loading messages...</div>
            ) : auditMessages.length === 0 ? (
              <div className="text-center text-xs font-mono text-[#888] py-16">No messages in this conversation.</div>
            ) : (
              auditMessages.map((m) => (
                <div key={m.id} className="p-2.5 rounded-lg border border-[#302719]/70 bg-[#050505] space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                    <span className="text-[#F5D76E] font-bold">
                      {m.senderDisplayName} <span className="text-[#777]">({m.senderAhUid})</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[#777]">{new Date(m.createdAt).toLocaleString()}</span>
                      {!m.deletedAt && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteAuditMessage(m.id)}
                          title="Delete message"
                          className="text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className={`text-xs whitespace-pre-wrap break-words ${m.deletedAt ? 'italic text-[#777]' : 'text-[#EAEAEA]'}`}>
                    {m.content || (m.attachments?.length ? `[${m.attachments.length} attachment]` : '')}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {subTab === 'users' && (
        <div className="space-y-4">
          {config && (
            <div className="p-4 rounded-xl border border-[#302719] bg-[#0D0D0D] grid sm:grid-cols-4 gap-3 items-center">
              <label className="flex items-center gap-2 text-xs font-mono text-[#F5F5F5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={(e) => void handleSaveGlobalConfig({ enabled: e.target.checked })}
                />
                Chat Enabled
              </label>
              <label className="flex items-center gap-2 text-xs font-mono text-[#F5F5F5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.dmEnabled}
                  onChange={(e) => void handleSaveGlobalConfig({ dmEnabled: e.target.checked })}
                />
                1-on-1 DMs Enabled
              </label>
              <label className="flex items-center gap-2 text-xs font-mono text-[#F5F5F5] cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.groupsEnabled}
                  onChange={(e) => void handleSaveGlobalConfig({ groupsEnabled: e.target.checked })}
                />
                Groups Enabled
              </label>
              <label className="flex items-center gap-2 text-xs font-mono text-[#F5F5F5]">
                <span>Max MB:</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={config.maxFileSizeMb}
                  onChange={(e) => void handleSaveGlobalConfig({ maxFileSizeMb: Number(e.target.value) || 20 })}
                  className="w-16 h-8 px-2 rounded bg-[#050505] border border-[#302719] text-xs"
                />
              </label>
            </div>
          )}

          <div className="space-y-2">
            <input
              type="text"
              value={userQuery}
              onChange={(e) => setUserQuery(e.target.value)}
              placeholder="Search trader by name or AH UID..."
              className="w-full sm:w-80 h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
            />
            <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] divide-y divide-[#302719]/60 max-h-[460px] overflow-y-auto">
              {filteredUsers.map((u) => (
                <div key={u.traderId} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-[#F5F5F5]">{u.displayName}</div>
                    <div className="text-[10px] font-mono text-[#A6A6A6]">{u.ahUid}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleUpdateUserRestriction(u.traderId, { muted: !u.muted })}
                      className={`h-7 px-2.5 rounded border text-[10px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer ${
                        u.muted ? 'border-[#F59E0B] bg-[#F59E0B]/15 text-[#FBBF24]' : 'border-[#302719] text-[#A6A6A6]'
                      }`}
                    >
                      {u.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                      {u.muted ? 'Muted' : 'Mute'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleUpdateUserRestriction(u.traderId, { blocked: !u.blocked })}
                      className={`h-7 px-2.5 rounded border text-[10px] font-mono font-bold cursor-pointer ${
                        u.blocked ? 'border-[#FF4D5A] bg-[#FF4D5A]/15 text-[#FF4D5A]' : 'border-[#302719] text-[#A6A6A6]'
                      }`}
                    >
                      {u.blocked ? 'Blocked' : 'Block'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
