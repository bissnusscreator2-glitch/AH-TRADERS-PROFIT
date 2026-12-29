import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  ImagePlus,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { apiFetch, getAuthHeaders } from '../../lib/api';
import { ProtectedSupportImage } from '../ChatSupportPanel';
import type {
  SupportAdminActionLog,
  SupportAttachment,
  SupportConversation,
  SupportMessage,
  SupportNotification,
  SupportPresenceSnapshot,
} from '../../types/support';

interface CountsSummary {
  all: number;
  active: number;
  pending: number;
  unread: number;
  ai: number;
  admin: number;
  resolved: number;
  unreadTotal: number;
  unreadNotifications: number;
}

const TABS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'ACTIVE', label: 'Active' },
  { id: 'PENDING', label: 'Pending Human Requests' },
  { id: 'UNREAD', label: 'Unread' },
  { id: 'AI', label: 'AI Managed' },
  { id: 'ADMIN', label: 'Admin Managed' },
  { id: 'RESOLVED', label: 'Resolved' },
];

export function AdminUserChatSupportModule({
  onUnreadChanged,
}: {
  onUnreadChanged?: (count: number) => void;
}) {
  const [tab, setTab] = useState('ALL');
  const [search, setSearch] = useState('');
  const [conversations, setConversations] = useState<SupportConversation[]>([]);
  const [counts, setCounts] = useState<CountsSummary | null>(null);
  const [presence, setPresence] = useState<SupportPresenceSnapshot | null>(null);
  const [notifications, setNotifications] = useState<SupportNotification[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeConv, setActiveConv] = useState<SupportConversation | null>(null);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [actions, setActions] = useState<SupportAdminActionLog[]>([]);
  const [adminOnline, setAdminOnline] = useState(true);
  const [replyText, setReplyText] = useState('');
  const [pendingAttachment, setPendingAttachment] = useState<SupportAttachment | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [userTyping, setUserTyping] = useState(false);
  const [error, setError] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const loadList = useCallback(async () => {
    try {
      const res = await apiFetch<{
        conversations: SupportConversation[];
        counts: CountsSummary;
        presence: SupportPresenceSnapshot;
        notifications: SupportNotification[];
      }>(`/api/admin/support/conversations?tab=${encodeURIComponent(tab)}&q=${encodeURIComponent(search.trim())}`);
      setConversations(res.conversations || []);
      setCounts(res.counts || null);
      setPresence(res.presence || null);
      setNotifications(res.notifications || []);
      onUnreadChanged?.(res.counts?.unreadTotal ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load support conversations.');
    }
  }, [tab, search, onUnreadChanged]);

  const loadConversation = useCallback(async (id: string) => {
    try {
      const res = await apiFetch<{
        conversation: SupportConversation;
        messages: SupportMessage[];
        actions: SupportAdminActionLog[];
      }>(`/api/admin/support/conversations/${encodeURIComponent(id)}`);
      setActiveConv(res.conversation);
      setMessages(res.messages || []);
      setActions(res.actions || []);
      void apiFetch(`/api/admin/support/conversations/${encodeURIComponent(id)}/read`, {
        method: 'POST',
      }).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load chat thread.');
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) void loadConversation(selectedId);
  }, [selectedId, loadConversation]);

  // Listen to real-time WS events forwarded by AdminPanelApp
  useEffect(() => {
    const onEvent = (ev: Event) => {
      const custom = ev as CustomEvent<{ type: string; payload: any }>;
      const { type, payload } = custom.detail || {};
      if (!type || !payload) return;
      if (type === 'support:conversation-updated' || type === 'support:notification') {
        void loadList();
        if (selectedId && payload.id === selectedId) {
          setActiveConv(payload as SupportConversation);
        }
      } else if (type === 'support:message') {
        const msg = payload as SupportMessage;
        if (selectedId && msg.conversationId === selectedId) {
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
          if (msg.senderRole === 'USER') {
            void apiFetch(`/api/admin/support/conversations/${encodeURIComponent(selectedId)}/read`, {
              method: 'POST',
            }).catch(() => undefined);
          }
        }
        void loadList();
      } else if (type === 'support:presence') {
        setPresence(payload as SupportPresenceSnapshot);
      } else if (type === 'support:typing') {
        if (selectedId && payload.conversationId === selectedId && payload.actor === 'USER') {
          setUserTyping(Boolean(payload.typing));
        }
      }
    };
    window.addEventListener('ah:support-event', onEvent);
    return () => window.removeEventListener('ah:support-event', onEvent);
  }, [loadList, selectedId]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, userTyping]);

  const togglePresence = async (nextOnline: boolean) => {
    setAdminOnline(nextOnline);
    try {
      const res = await apiFetch<{ presence: SupportPresenceSnapshot }>('/api/admin/support/presence', {
        method: 'POST',
        body: JSON.stringify({ online: nextOnline }),
      });
      setPresence(res.presence);
    } catch {
      // ignore
    }
  };

  const handleControlAction = async (action: 'takeover' | 'return-ai' | 'resolve' | 'reopen') => {
    if (!selectedId || busyAction) return;
    setBusyAction(true);
    setError('');
    try {
      const path =
        action === 'takeover'
          ? `/api/admin/support/conversations/${encodeURIComponent(selectedId)}/takeover`
          : action === 'return-ai'
          ? `/api/admin/support/conversations/${encodeURIComponent(selectedId)}/return-ai`
          : `/api/admin/support/conversations/${encodeURIComponent(selectedId)}/status`;
      const res = await apiFetch<{
        conversation: SupportConversation;
        messages: SupportMessage[];
        actions: SupportAdminActionLog[];
      }>(path, {
        method: 'POST',
        body: JSON.stringify(
          action === 'resolve' ? { resolved: true } : action === 'reopen' ? { resolved: false } : {}
        ),
      });
      setActiveConv(res.conversation);
      setMessages(res.messages || []);
      setActions(res.actions || []);
      void loadList();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleUploadImage = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const form = new FormData();
      form.append('image', file);
      const res = await fetch('/api/support/upload-image', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: form,
      });
      const data = await res.json();
      if (!res.ok || !data?.attachment) throw new Error(data?.error || 'Upload failed');
      setPendingAttachment(data.attachment as SupportAttachment);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Image upload failed.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || (!replyText.trim() && !pendingAttachment) || busyAction) return;
    setBusyAction(true);
    setError('');
    try {
      const res = await apiFetch<{
        conversation: SupportConversation;
        message: SupportMessage;
      }>(`/api/admin/support/conversations/${encodeURIComponent(selectedId)}/reply`, {
        method: 'POST',
        body: JSON.stringify({
          text: replyText.trim(),
          attachment: pendingAttachment || undefined,
        }),
      });
      setReplyText('');
      setPendingAttachment(null);
      setActiveConv(res.conversation);
      if (res.message) {
        setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      }
      void loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send reply.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleMarkNotificationsRead = async () => {
    await apiFetch('/api/admin/support/notifications/read', { method: 'POST' }).catch(() => undefined);
    void loadList();
  };

  return (
    <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <MessageSquare className="w-5 h-5 text-[#D4AF37]" />
          <div>
            <h2 className="font-display text-base font-bold text-[#F5D76E]">USER CHAT SUPPORT</h2>
            <p className="text-xs text-[#A6A6A6]">
              Real-time Hybrid AI + Human Admin Customer Support Center · Safe disconnect timeout:{' '}
              {presence?.disconnectTimeoutSec ?? 90}s
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void togglePresence(!adminOnline)}
            className={`h-8 px-3 rounded border text-[11px] font-mono font-bold cursor-pointer ${
              adminOnline
                ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
            }`}
          >
            {adminOnline ? 'ADMIN: ONLINE' : 'ADMIN: OFFLINE'}
          </button>
          <button
            type="button"
            onClick={() => void handleMarkNotificationsRead()}
            className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
          >
            Clear Alerts ({counts?.unreadNotifications ?? 0})
          </button>
          <button
            type="button"
            onClick={() => void loadList()}
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <div className="px-3 py-2 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-xs text-[#FF4D5A] flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1.5">
        {TABS.map((t) => {
          const badge =
            t.id === 'ALL'
              ? counts?.all
              : t.id === 'ACTIVE'
              ? counts?.active
              : t.id === 'PENDING'
              ? counts?.pending
              : t.id === 'UNREAD'
              ? counts?.unread
              : t.id === 'AI'
              ? counts?.ai
              : t.id === 'ADMIN'
              ? counts?.admin
              : counts?.resolved;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`h-8 px-3 rounded border text-[11px] font-mono font-semibold cursor-pointer ${
                tab === t.id
                  ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                  : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6] hover:border-[#D4AF37]/60'
              }`}
            >
              {t.label} {typeof badge === 'number' ? `(${badge})` : ''}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Conversation List */}
        <div className="lg:col-span-4 bg-[#0D0D0D] border border-[#302719] rounded-lg overflow-hidden flex flex-col max-h-[640px]">
          <div className="p-2.5 border-b border-[#302719] flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-[#A6A6A6]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search user, UID, email, message..."
              className="flex-1 bg-transparent text-xs text-[#F5F5F5] focus:outline-none"
            />
          </div>
          <div className="overflow-y-auto divide-y divide-[#302719]">
            {conversations.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#A6A6A6] font-mono">No matching conversations.</div>
            ) : (
              conversations.map((c) => {
                const selected = c.id === selectedId;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedId(c.id)}
                    className={`w-full p-3 text-left transition-colors cursor-pointer space-y-1 ${
                      selected ? 'bg-[#D4AF37]/15 border-l-2 border-[#D4AF37]' : 'hover:bg-[#141414]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            c.userOnline ? 'bg-[#00D68F]' : 'bg-[#555]'
                          }`}
                        />
                        <span className="text-xs font-semibold text-[#F5F5F5] truncate">{c.userName}</span>
                      </div>
                      {c.unreadByAdmin > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-[#FF4D5A] text-white text-[10px] font-mono font-bold">
                          {c.unreadByAdmin}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#A6A6A6] truncate">{c.lastMessagePreview}</div>
                    <div className="flex items-center justify-between text-[9px] font-mono">
                      <span
                        className={
                          c.controller === 'HUMAN_REQUESTED'
                            ? 'text-[#FBBF24]'
                            : c.controller === 'ADMIN_CONTROLLED'
                            ? 'text-[#F5D76E]'
                            : c.controller === 'RESOLVED'
                            ? 'text-[#777]'
                            : 'text-[#00D68F]'
                        }
                      >
                        {c.controller}
                      </span>
                      <span className="text-[#777]">{new Date(c.lastMessageAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Active Conversation Thread */}
        <div className="lg:col-span-8 bg-[#0D0D0D] border border-[#302719] rounded-lg overflow-hidden flex flex-col min-h-[540px] max-h-[640px]">
          {!activeConv ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[#A6A6A6] space-y-2">
              <MessageSquare className="w-8 h-8 text-[#D4AF37]/50" />
              <div className="text-sm font-semibold text-[#F5D76E]">Select a support conversation</div>
              <div className="text-xs">
                Click any user thread on the left to view history, take over from AI, send screenshots, or resolve.
              </div>
              {notifications.length > 0 && (
                <div className="mt-4 w-full max-w-md border border-[#302719] rounded bg-[#050505] p-3 text-left space-y-1.5">
                  <div className="text-[10px] font-mono text-[#F5D76E] font-bold">RECENT SUPPORT ALERTS</div>
                  {notifications.slice(0, 5).map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => setSelectedId(n.conversationId)}
                      className="w-full text-left text-[11px] text-[#CCC] hover:text-[#F5D76E] truncate cursor-pointer"
                    >
                      [{n.type}] {n.userName}: {n.preview}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="p-3 border-b border-[#302719] bg-[#141414] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-[#F5F5F5]">{activeConv.userName}</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-[#D4AF37]/40 text-[#F5D76E]">
                      {activeConv.controller}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6]">
                    {activeConv.ahUid || activeConv.userId} {activeConv.userEmail ? `· ${activeConv.userEmail}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeConv.controller !== 'ADMIN_CONTROLLED' ? (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleControlAction('takeover')}
                      className="h-7 px-2.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[10px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>TAKE OVER CHAT</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => void handleControlAction('return-ai')}
                      className="h-7 px-2.5 rounded border border-[#00D68F]/50 bg-[#00D68F]/15 hover:bg-[#00D68F]/25 text-[#00D68F] text-[10px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Bot className="w-3.5 h-3.5" />
                      <span>RETURN TO AI</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() =>
                      void handleControlAction(activeConv.status === 'RESOLVED' ? 'reopen' : 'resolve')
                    }
                    className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{activeConv.status === 'RESOLVED' ? 'REOPEN' : 'MARK RESOLVED'}</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-3 bg-[#050505]">
                {messages.map((m) => {
                  const isAdmin = m.senderRole === 'ADMIN';
                  const isSystem = m.senderRole === 'SYSTEM';
                  if (isSystem) {
                    return (
                      <div key={m.id} className="text-center">
                        <span className="inline-block px-3 py-1 rounded border border-[#302719] bg-[#0D0D0D] text-[10px] font-mono text-[#A6A6A6]">
                          {m.text}
                        </span>
                      </div>
                    );
                  }
                  return (
                    <div key={m.id} className={`flex ${isAdmin ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[82%] rounded-lg px-3 py-2 border space-y-1.5 ${
                          isAdmin
                            ? 'bg-[#D4AF37]/15 border-[#D4AF37]/60 text-[#F5F5F5]'
                            : m.senderRole === 'AI'
                            ? 'bg-[#0D0D0D] border-[#00D68F]/40 text-[#F5F5F5]'
                            : 'bg-[#141414] border-[#302719] text-[#F5F5F5]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-[10px] font-mono">
                          {m.senderRole === 'AI' && <Bot className="w-3 h-3 text-[#00D68F]" />}
                          {m.senderRole === 'ADMIN' && <ShieldCheck className="w-3 h-3 text-[#F5D76E]" />}
                          <span className="font-bold text-[#F5D76E]">{m.senderName}</span>
                          <span className="text-[#777]">({m.senderRole})</span>
                        </div>
                        {m.text && <div className="text-xs whitespace-pre-wrap">{m.text}</div>}
                        {m.attachment && (
                          <ProtectedSupportImage
                            url={m.attachment.url}
                            alt={m.attachment.originalName}
                            originalName={m.attachment.originalName}
                          />
                        )}
                        <div className="text-[9px] font-mono text-[#777] text-right">
                          {new Date(m.createdAt).toLocaleString()}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {userTyping && <div className="text-[11px] font-mono text-[#00D68F] italic">User is typing...</div>}
                <div ref={scrollEndRef} />
              </div>

              {pendingAttachment && (
                <div className="px-3 py-1.5 border-t border-[#302719] bg-[#141414] flex items-center justify-between text-xs">
                  <span className="text-[#F5D76E] truncate">Attached: {pendingAttachment.originalName}</span>
                  <button
                    type="button"
                    onClick={() => setPendingAttachment(null)}
                    className="text-[#FF4D5A] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <form onSubmit={handleSendReply} className="p-2.5 border-t border-[#302719] bg-[#0D0D0D] flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handleUploadImage(e.target.files?.[0])}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="h-9 w-9 shrink-0 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer"
                  title="Attach image"
                >
                  <ImagePlus className="w-4 h-4" />
                </button>
                <input
                  type="text"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={
                    activeConv.controller === 'ADMIN_CONTROLLED'
                      ? 'Reply as Admin Support...'
                      : 'Sending a reply will automatically claim Admin control from AI...'
                  }
                  className="flex-1 h-9 px-3 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                />
                <button
                  type="submit"
                  disabled={busyAction || uploading || (!replyText.trim() && !pendingAttachment)}
                  className="h-9 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>SEND</span>
                </button>
              </form>

              {actions.length > 0 && (
                <div className="px-3 py-1.5 border-t border-[#302719] bg-[#080808] flex items-center gap-2 overflow-x-auto text-[10px] font-mono text-[#777]">
                  <span className="text-[#F5D76E] shrink-0">LOG:</span>
                  {actions.slice(0, 4).map((a) => (
                    <span key={a.id} className="shrink-0">
                      [{a.action}] {a.adminName}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
