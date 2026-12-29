import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Compass,
  Copy,
  Crown,
  Download,
  Edit3,
  FileText,
  Forward,
  Globe,
  Link2,
  Lock,
  LogOut,
  Mic,
  Paperclip,
  Phone,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Reply,
  Search,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  Smile,
  Square,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import { apiFetch, getAuthHeaders } from '../lib/api';
import { APP_THEME_CHANGE_EVENT, loadAppThemeMode, type AppThemeMode } from '../lib/appTheme';
import { playMessageChime } from '../lib/ringtoneEngine';
import {
  enableBackgroundWebPush,
  getPushStatusState,
  sendTestPushNotification,
  type PushStatusState,
} from '../lib/pushNotifications';
import {
  extensionForAudioMime,
  finalizeRecordedVoiceBlob,
  formatAudioDuration,
  selectSupportedAudioMime,
} from '../lib/voiceRecorder';
import VoiceMessagePlayer from './VoiceMessagePlayer';
import StatusUpdatesPanel, { type StatusGroup } from './StatusUpdatesPanel';
import StatusViewerModal, { type ClientUserStatus } from './StatusViewerModal';

export type GroupRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'RESTRICTED';
export type GroupPrivacyMode = 'PRIVATE' | 'PUBLIC';
export type GroupSendMode = 'EVERYONE' | 'ADMINS_ONLY' | 'SELECTED_MEMBERS';
export type GroupNotifyMode = 'ALL' | 'MENTIONS_ONLY' | 'MUTED';

export interface GroupMediaPermissions {
  voiceNotes: boolean;
  images: boolean;
  videos: boolean;
  documents: boolean;
  links: boolean;
  reactions: boolean;
  replies: boolean;
  forwarding: boolean;
}

export interface GroupSettings {
  privacy: GroupPrivacyMode;
  requireApproval: boolean;
  sendMode: GroupSendMode;
  allowedSenderIds: string[];
  permissions: GroupMediaPermissions;
}

interface PresenceSnapshot {
  traderId: string;
  ahUid: string;
  displayName: string;
  status: 'ONLINE' | 'AWAY' | 'OFFLINE';
  lastSeenAt: string;
}

interface StatusSummary {
  statusId: string;
  text: string;
  mediaType: 'TEXT' | 'IMAGE' | 'VIDEO';
  bgColor: string;
  createdAt: string;
  expiresAt: string;
  viewedByMe: boolean;
  count: number;
}

export interface PublicUserSummary {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  bio?: string;
  presence: PresenceSnapshot;
  statusSummary: StatusSummary | null;
}

interface NormalChatAttachment {
  id: string;
  kind: 'IMAGE' | 'VIDEO' | 'FILE' | 'VOICE';
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  durationSec?: number;
  privateUrl: string;
}

interface NormalChatCallMeta {
  mode: 'VOICE' | 'VIDEO';
  status: 'COMPLETED' | 'MISSED' | 'DECLINED' | 'NO_ANSWER';
  durationSec: number;
  callerId: string;
}

interface NormalChatCallStats {
  totalCalls: number;
  completedCalls: number;
  missedCalls: number;
  totalDurationSec: number;
}

interface NormalChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  senderAhUid: string;
  senderDisplayName: string;
  senderAvatarUrl: string;
  content: string;
  callMeta?: NormalChatCallMeta;
  attachments: NormalChatAttachment[];
  replyToId?: string | null;
  replyToPreview?: string | null;
  forwardedFrom?: string | null;
  mentionedTraderIds?: string[];
  deliveredTo: string[];
  readBy: string[];
  reactions: Record<string, string[]>;
  createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
}

interface GroupInviteLink {
  code: string;
  createdBy: string;
  createdAt: string;
  expiresAt?: string | null;
}

interface GroupJoinRequest {
  traderId: string;
  requestedAt: string;
  note?: string;
  user?: PublicUserSummary;
}

interface NormalChatConversation {
  id: string;
  type: 'DM' | 'GROUP';
  title: string;
  description?: string;
  displayTitle: string;
  displayAvatarUrl: string;
  isOfficial?: boolean;
  locked?: boolean;
  isPaid?: boolean;
  paidPriceLabel?: string;
  hasPaidAccess?: boolean;
  canSend?: boolean;
  callStats?: NormalChatCallStats;
  memberIds: string[];
  adminIds: string[];
  ownerId?: string;
  restrictedMemberIds?: string[];
  pinnedMessageId?: string | null;
  pinnedMessage?: NormalChatMessage | null;
  inviteLink?: GroupInviteLink | null;
  joinRequests?: GroupJoinRequest[];
  settings?: GroupSettings;
  myRole?: GroupRole | null;
  myNotifyMode?: GroupNotifyMode;
  peer: PublicUserSummary | null;
  members: PublicUserSummary[];
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: string;
}

interface PublicGroupSummary {
  id: string;
  title: string;
  description: string;
  avatarUrl: string;
  memberCount: number;
  requireApproval: boolean;
  isMember: boolean;
  hasPendingRequest: boolean;
}

interface NormalChatBootstrap {
  config: {
    enabled: boolean;
    dmEnabled: boolean;
    groupsEnabled: boolean;
    maxFileSizeMb: number;
    disabledMessage: string;
  };
  access: {
    allowed: boolean;
    muted: boolean;
    blocked: boolean;
    reason: string | null;
  };
  me: PublicUserSummary;
  conversations: NormalChatConversation[];
  users: PublicUserSummary[];
}

interface StatusFeedPayload {
  bgPresets: string[];
  myStatuses: ClientUserStatus[];
  unviewedGroups: StatusGroup[];
  viewedGroups: StatusGroup[];
  summaryByOwnerId: Record<string, StatusSummary>;
}

interface NormalChatViewProps {
  isAdmin: boolean;
  currentTraderId: string;
  sendWsMessage?: (msg: { type: string; payload?: unknown }) => boolean;
  onUnreadCountChange?: (count: number) => void;
  onExitChat?: () => void;
  onStartDirectCall?: (
    peer: { traderId: string; displayName: string; ahUid: string; avatarUrl?: string },
    mode: 'VOICE' | 'VIDEO'
  ) => void;
}

const QUICK_REACTIONS = ['👍', '❤️', '🔥', '🚀', '🎯'];

const DEFAULT_GROUP_SETTINGS_CLIENT: GroupSettings = {
  privacy: 'PRIVATE',
  requireApproval: false,
  sendMode: 'EVERYONE',
  allowedSenderIds: [],
  permissions: {
    voiceNotes: true,
    images: true,
    videos: true,
    documents: true,
    links: true,
    reactions: true,
    replies: true,
    forwarding: true,
  },
};

function presenceDotClass(status?: 'ONLINE' | 'AWAY' | 'OFFLINE') {
  if (status === 'ONLINE') return 'bg-[#00D68F]';
  if (status === 'AWAY') return 'bg-[#F5D76E]';
  return 'bg-[#666666]';
}

function fmtLastSeen(p?: PresenceSnapshot): string {
  if (!p) return 'Offline';
  if (p.status === 'ONLINE') return 'Online';
  if (p.status === 'AWAY') return 'Away';
  if (!p.lastSeenAt) return 'Offline';
  const d = new Date(p.lastSeenAt);
  if (Number.isNaN(d.getTime())) return 'Offline';
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (diffMin < 1) return 'Last seen just now';
  if (diffMin < 60) return `Last seen ${diffMin}m ago`;
  return `Last seen ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function fmtSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function roleForMember(conv: NormalChatConversation, traderId: string): GroupRole {
  if ((conv.ownerId || '') === traderId) return 'OWNER';
  if (conv.adminIds.includes(traderId)) return 'ADMIN';
  if (conv.restrictedMemberIds?.includes(traderId)) return 'RESTRICTED';
  return 'MEMBER';
}

export default function NormalChatView({
  isAdmin,
  currentTraderId,
  sendWsMessage,
  onUnreadCountChange,
  onExitChat,
  onStartDirectCall,
}: NormalChatViewProps) {
  const [themeMode, setThemeMode] = useState<AppThemeMode>(() => loadAppThemeMode());
  const isLight = themeMode === 'light';

  useEffect(() => {
    const syncTheme = () => setThemeMode(loadAppThemeMode());
    window.addEventListener(APP_THEME_CHANGE_EVENT, syncTheme);
    window.addEventListener('ah-user-theme-applied', syncTheme);
    return () => {
      window.removeEventListener(APP_THEME_CHANGE_EVENT, syncTheme);
      window.removeEventListener('ah-user-theme-applied', syncTheme);
    };
  }, []);

  const [leftTab, setLeftTab] = useState<'chats' | 'status' | 'contacts'>('chats');
  const [bootstrap, setBootstrap] = useState<NormalChatBootstrap | null>(null);
  const [statusFeed, setStatusFeed] = useState<StatusFeedPayload | null>(null);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [activeConv, setActiveConv] = useState<NormalChatConversation | null>(null);
  const [messages, setMessages] = useState<NormalChatMessage[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [uidInput, setUidInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<NormalChatMessage | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<NormalChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [typingByConv, setTypingByConv] = useState<Record<string, string>>({});
  const [showGroupMembers, setShowGroupMembers] = useState(false);
  const [showInChatSearch, setShowInChatSearch] = useState(false);
  const [inChatSearch, setInChatSearch] = useState('');
  const [pushStatus, setPushStatus] = useState<PushStatusState | null>(null);
  const [enablingPush, setEnablingPush] = useState(false);
  const [pushBannerDismissed, setPushBannerDismissed] = useState(false);

  // Message editing, reacting, forwarding, and @mentions
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [reactMenuMsgId, setReactMenuMsgId] = useState<string | null>(null);
  const [forwardingMsg, setForwardingMsg] = useState<NormalChatMessage | null>(null);
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);

  // Create group & Public discovery / Invite modals
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [groupTitle, setGroupTitle] = useState('');
  const [groupDescription, setGroupDescription] = useState('');
  const [groupPrivacy, setGroupPrivacy] = useState<GroupPrivacyMode>('PRIVATE');
  const [groupRequireApproval, setGroupRequireApproval] = useState(false);
  const [groupSelectedIds, setGroupSelectedIds] = useState<string[]>([]);

  const [showDiscoverModal, setShowDiscoverModal] = useState(false);
  const [publicGroups, setPublicGroups] = useState<PublicGroupSummary[]>([]);
  const [discoverQuery, setDiscoverQuery] = useState('');
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [discoverBusy, setDiscoverBusy] = useState(false);

  // Group Settings Modal
  const [showGroupSettings, setShowGroupSettings] = useState(false);
  const [groupSettingsTab, setGroupSettingsTab] = useState<'info' | 'privacy' | 'members' | 'permissions' | 'danger'>('info');
  const [editGroupTitle, setEditGroupTitle] = useState('');
  const [editGroupDesc, setEditGroupDesc] = useState('');
  const [editGroupSettings, setEditGroupSettings] = useState<GroupSettings>(DEFAULT_GROUP_SETTINGS_CLIENT);
  const [savingGroupSettings, setSavingGroupSettings] = useState(false);
  const [addMemberFilter, setAddMemberFilter] = useState('');
  const [confirmLeaveGroup, setConfirmLeaveGroup] = useState(false);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const groupAvatarInputRef = useRef<HTMLInputElement | null>(null);

  const [lightboxMedia, setLightboxMedia] = useState<{ url: string; name: string } | null>(null);
  const [downloadingMediaId, setDownloadingMediaId] = useState<string | null>(null);
  const [downloadProgressById, setDownloadProgressById] = useState<Record<string, number>>({});
  const [downloadedMediaIds, setDownloadedMediaIds] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('ah_chat_downloaded_media_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed.map((x) => String(x)));
      }
    } catch {
      // ignore storage failure
    }
    return new Set();
  });
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [statusModalList, setStatusModalList] = useState<ClientUserStatus[] | null>(null);

  // Voice recording state
  const [recording, setRecording] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startMsRef = useRef<number>(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeConvIdRef = useRef<string | null>(null);

  useEffect(() => {
    activeConvIdRef.current = activeConvId;
  }, [activeConvId]);

  useEffect(() => {
    if (!bootstrap || !onUnreadCountChange) return;
    const total = bootstrap.conversations.reduce((sum, c) => sum + Number(c.unreadCount || 0), 0);
    onUnreadCountChange(total);
  }, [bootstrap, onUnreadCountChange]);

  const handleDownloadMedia = useCallback(async (url: string, fileName: string, id?: string) => {
    if (!url) return;
    if (id) {
      setDownloadingMediaId(id);
      setDownloadProgressById((prev) => ({ ...prev, [id]: 2 }));
    }
    setErrorMsg('');
    try {
      const targetUrl = url.includes('download=') ? url : `${url}${url.includes('?') ? '&' : '?'}download=1`;
      const resp = await fetch(targetUrl, {
        method: 'GET',
        credentials: 'same-origin',
        headers: getAuthHeaders(),
      });
      if (!resp.ok) {
        throw new Error(`Download failed (${resp.status}). Dobara try karein.`);
      }
      let blob: Blob;
      const totalBytes = Number(resp.headers.get('content-length') || 0);
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            received += value.byteLength;
            if (id) {
              const pct = totalBytes > 0
                ? Math.min(99, Math.max(5, Math.round((received / totalBytes) * 100)))
                : Math.min(92, 10 + Math.round(received / 16384));
              setDownloadProgressById((prev) => ({ ...prev, [id]: pct }));
            }
          }
        }
        if (id) setDownloadProgressById((prev) => ({ ...prev, [id]: 100 }));
        blob = new Blob(chunks as BlobPart[], { type: resp.headers.get('content-type') || 'application/octet-stream' });
      } else {
        blob = await resp.blob();
        if (id) setDownloadProgressById((prev) => ({ ...prev, [id]: 100 }));
      }
      if (!blob || blob.size === 0) {
        throw new Error('File khali hai ya load nahi hui.');
      }
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = fileName || 'ah-chat-media';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
      if (id) {
        await new Promise((r) => window.setTimeout(r, 260));
        setDownloadedMediaIds((prev) => {
          const next = new Set(prev);
          next.add(id);
          try {
            localStorage.setItem('ah_chat_downloaded_media_v1', JSON.stringify(Array.from(next).slice(-500)));
          } catch {
            // ignore storage quota errors
          }
          return next;
        });
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Download nahi ho saka. Dobara try karein.'
      );
    } finally {
      if (id) {
        setDownloadingMediaId(null);
        setDownloadProgressById((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setNoticeMsg(msg);
    setTimeout(() => {
      setNoticeMsg((cur) => (cur === msg ? '' : cur));
    }, 3200);
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await apiFetch<NormalChatBootstrap>('/api/chat/bootstrap');
      setBootstrap(data);
      if (activeConvIdRef.current) {
        const refreshed = data.conversations.find((c) => c.id === activeConvIdRef.current);
        if (refreshed) {
          setActiveConv(refreshed);
        } else {
          setActiveConvId(null);
          setActiveConv(null);
          setMessages([]);
          setShowGroupSettings(false);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load AH Chat.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadStatusFeed = useCallback(async () => {
    try {
      const data = await apiFetch<StatusFeedPayload>('/api/status/feed');
      setStatusFeed(data);
    } catch {
      // non-fatal
    }
  }, []);

  const loadConversationMessages = useCallback(async (convId: string) => {
    setErrorMsg('');
    try {
      const data = await apiFetch<{ conversation: NormalChatConversation; messages: NormalChatMessage[] }>(
        `/api/chat/conversations/${encodeURIComponent(convId)}/messages`
      );
      setActiveConv(data.conversation);
      setMessages(data.messages || []);
      setBootstrap((prev) =>
        prev
          ? {
              ...prev,
              conversations: prev.conversations.map((c) =>
                c.id === convId ? { ...data.conversation, unreadCount: 0 } : c
              ),
            }
          : prev
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load conversation.');
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
    void loadStatusFeed();
  }, [loadBootstrap, loadStatusFeed]);

  // Resync active chat when global WS reconnects
  useEffect(() => {
    const onGlobalReconnect = () => {
      void loadBootstrap();
      void loadStatusFeed();
      if (activeConvIdRef.current) {
        void loadConversationMessages(activeConvIdRef.current);
      }
    };
    window.addEventListener('ah:ws-reconnected', onGlobalReconnect);
    return () => window.removeEventListener('ah:ws-reconnected', onGlobalReconnect);
  }, [loadBootstrap, loadConversationMessages, loadStatusFeed]);

  // Unified real-time WebSocket event subscription (reuses global App.tsx socket — zero duplicate connections)
  useEffect(() => {
    const handleChatEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ type?: string; payload?: Record<string, unknown> }>).detail;
      if (!detail?.type) return;
      const parsed = detail;

      if (parsed.type === 'presence:update' && parsed.payload) {
        const snap = parsed.payload as unknown as PresenceSnapshot;
        setBootstrap((prev) => {
          if (!prev) return prev;
          const patchUser = (u: PublicUserSummary) =>
            u.traderId === snap.traderId ? { ...u, presence: snap } : u;
          return {
            ...prev,
            users: prev.users.map(patchUser),
            conversations: prev.conversations.map((c) => ({
              ...c,
              peer: c.peer ? patchUser(c.peer) : null,
              members: c.members.map(patchUser),
            })),
          };
        });
        setActiveConv((prev) =>
          prev
            ? {
                ...prev,
                peer: prev.peer && prev.peer.traderId === snap.traderId ? { ...prev.peer, presence: snap } : prev.peer,
                members: prev.members.map((m) => (m.traderId === snap.traderId ? { ...m, presence: snap } : m)),
              }
            : prev
        );
      } else if (parsed.type === 'chat:message' && parsed.payload) {
        const convId = String(parsed.payload.conversationId || '');
        const msg = parsed.payload.message as NormalChatMessage;
        if (convId && msg) {
          if (activeConvIdRef.current === convId) {
            setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
            if (msg.senderId !== currentTraderId) {
              playMessageChime(undefined, 'messages', `chatmsg-chime-${msg.id}`);
              void apiFetch(`/api/chat/conversations/${encodeURIComponent(convId)}/read`, { method: 'POST' }).catch(() => {});
            }
          } else if (msg.senderId !== currentTraderId) {
            playMessageChime(undefined, 'messages', `chatmsg-chime-${msg.id}`);
          }
          void loadBootstrap();
        }
      } else if (
        (parsed.type === 'chat:message_updated' ||
          parsed.type === 'chat:message_edited' ||
          parsed.type === 'chat:message_deleted' ||
          parsed.type === 'chat:message_reacted') &&
        parsed.payload
      ) {
        const convId = String(parsed.payload.conversationId || '');
        const msg = parsed.payload.message as NormalChatMessage;
        if (activeConvIdRef.current === convId && msg) {
          setMessages((prev) => prev.map((m) => (m.id === msg.id ? msg : m)));
        }
        if (parsed.type === 'chat:message_deleted') {
          void loadBootstrap();
        }
      } else if (parsed.type === 'chat:group_deleted' && parsed.payload) {
        const deletedId = String(parsed.payload.conversationId || '');
        if (activeConvIdRef.current === deletedId) {
          setActiveConvId(null);
          setActiveConv(null);
          setMessages([]);
          setShowGroupSettings(false);
        }
        void loadBootstrap();
      } else if (parsed.type === 'chat:receipt' && parsed.payload) {
        const convId = String(parsed.payload.conversationId || '');
        const readerId = String(parsed.payload.readerId || '');
        const ids = Array.isArray(parsed.payload.messageIds) ? (parsed.payload.messageIds as string[]) : [];
        if (activeConvIdRef.current === convId && readerId && ids.length > 0) {
          const idSet = new Set(ids);
          setMessages((prev) =>
            prev.map((m) =>
              idSet.has(m.id)
                ? {
                    ...m,
                    deliveredTo: m.deliveredTo.includes(readerId) ? m.deliveredTo : [...m.deliveredTo, readerId],
                    readBy: m.readBy.includes(readerId) ? m.readBy : [...m.readBy, readerId],
                  }
                : m
            )
          );
        }
      } else if (parsed.type === 'chat:typing' && parsed.payload) {
        const convId = String(parsed.payload.conversationId || '');
        const displayName = String(parsed.payload.displayName || 'Someone');
        const typing = Boolean(parsed.payload.typing);
        setTypingByConv((prev) => {
          const next = { ...prev };
          if (typing) next[convId] = `${displayName} is typing…`;
          else delete next[convId];
          return next;
        });
      } else if (
        parsed.type === 'chat:conversation_updated' ||
        parsed.type === 'chat:group_updated' ||
        parsed.type === 'chat:group_member_updated' ||
        parsed.type === 'chat:group_pinned' ||
        parsed.type === 'chat:config_updated' ||
        parsed.type === 'chat:restriction_updated'
      ) {
        void loadBootstrap();
        const targetId = String(parsed.payload?.conversationId || '');
        if (targetId && activeConvIdRef.current === targetId) {
          void loadConversationMessages(targetId);
        }
      } else if (parsed.type === 'status:changed' || parsed.type === 'status:viewed') {
        void loadStatusFeed();
        void loadBootstrap();
      }
    };

    const handleVisibility = () => {
      sendWsMessage?.({ type: document.hidden ? 'presence:away' : 'presence:active' });
      if (!document.hidden) {
        void loadBootstrap();
        if (activeConvIdRef.current) {
          void loadConversationMessages(activeConvIdRef.current);
        }
      }
    };
    const handleActivity = () => {
      if (!document.hidden) {
        sendWsMessage?.({ type: 'presence:active' });
      }
    };

    const handleReconnect = () => {
      void loadBootstrap();
      if (activeConvIdRef.current) {
        void loadConversationMessages(activeConvIdRef.current);
      }
    };

    const syncInterval = window.setInterval(() => {
      if (document.hidden) return;
      void loadBootstrap();
      if (activeConvIdRef.current) {
        void loadConversationMessages(activeConvIdRef.current);
      }
    }, 4500);

    window.addEventListener('ah-normal-chat-ws', handleChatEvent);
    window.addEventListener('ah:ws-reconnected', handleReconnect);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleActivity);

    return () => {
      window.clearInterval(syncInterval);
      window.removeEventListener('ah-normal-chat-ws', handleChatEvent);
      window.removeEventListener('ah:ws-reconnected', handleReconnect);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleActivity);
    };
  }, [currentTraderId, loadBootstrap, loadConversationMessages, loadStatusFeed, sendWsMessage]);

  useEffect(() => {
    let active = true;
    const refreshPush = async () => {
      const st = await getPushStatusState();
      if (!active) return;
      if (st.supported && st.permission === 'granted' && !st.subscribed) {
        const synced = await enableBackgroundWebPush();
        if (active) setPushStatus(synced);
        return;
      }
      setPushStatus(st);
    };
    void refreshPush();
    const onVis = () => {
      if (!document.hidden) void refreshPush();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeConvId]);

  // Sync Group Settings form when active group changes or modal opens
  useEffect(() => {
    if (activeConv && activeConv.type === 'GROUP') {
      setEditGroupTitle(activeConv.title || '');
      setEditGroupDesc(activeConv.description || '');
      setEditGroupSettings(activeConv.settings || DEFAULT_GROUP_SETTINGS_CLIENT);
    }
  }, [activeConv, showGroupSettings]);

  const sendTypingSignal = (typing: boolean) => {
    if (!activeConvId) return;
    sendWsMessage?.({ type: 'chat:typing', payload: { conversationId: activeConvId, typing } });
  };

  const handleOpenConversation = (convId: string) => {
    setActiveConvId(convId);
    setShowGroupMembers(false);
    setShowGroupSettings(false);
    setShowInChatSearch(false);
    setInChatSearch('');
    setReplyTo(null);
    setEditingMsgId(null);
    setMentionQuery(null);
    setMentionedIds([]);
    void loadConversationMessages(convId);
  };

  const handleStartDm = async (opts: { ahUid?: string; traderId?: string }) => {
    setErrorMsg('');
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>('/api/chat/dm', {
        method: 'POST',
        body: JSON.stringify(opts),
      });
      setUidInput('');
      await loadBootstrap();
      handleOpenConversation(res.conversation.id);
      setLeftTab('chats');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start private chat.');
    }
  };

  const handleCreateGroup = async () => {
    setErrorMsg('');
    if (groupTitle.trim().length < 2) {
      setErrorMsg('Enter a group name (at least 2 characters).');
      return;
    }
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>('/api/chat/groups', {
        method: 'POST',
        body: JSON.stringify({
          title: groupTitle.trim(),
          description: groupDescription.trim(),
          privacy: groupPrivacy,
          requireApproval: groupRequireApproval,
          memberIds: groupSelectedIds,
        }),
      });
      setShowCreateGroup(false);
      setGroupTitle('');
      setGroupDescription('');
      setGroupPrivacy('PRIVATE');
      setGroupRequireApproval(false);
      setGroupSelectedIds([]);
      await loadBootstrap();
      handleOpenConversation(res.conversation.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create group.');
    }
  };

  const loadPublicGroupsList = useCallback(async (query = '') => {
    setDiscoverBusy(true);
    try {
      const res = await apiFetch<{ groups: PublicGroupSummary[] }>(
        `/api/chat/groups/public${query ? `?q=${encodeURIComponent(query)}` : ''}`
      );
      setPublicGroups(res.groups || []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load public groups.');
    } finally {
      setDiscoverBusy(false);
    }
  }, []);

  const handleJoinPublicGroup = async (groupId: string) => {
    setErrorMsg('');
    setDiscoverBusy(true);
    try {
      const res = await apiFetch<{ joined: boolean; pending: boolean; conversation?: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(groupId)}/join`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (res.pending) {
        showToast('Join request sent to group admins.');
        await loadPublicGroupsList(discoverQuery);
      } else if (res.conversation) {
        setShowDiscoverModal(false);
        await loadBootstrap();
        handleOpenConversation(res.conversation.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to join group.');
    } finally {
      setDiscoverBusy(false);
    }
  };

  const handleJoinByInvite = async () => {
    const clean = inviteCodeInput.trim().replace(/^.*\/invite\//i, '').trim();
    if (!clean) return;
    setErrorMsg('');
    setDiscoverBusy(true);
    try {
      const res = await apiFetch<{ joined: boolean; pending: boolean; groupTitle?: string; conversation?: NormalChatConversation }>(
        `/api/chat/groups/invite/${encodeURIComponent(clean)}/join`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setInviteCodeInput('');
      if (res.pending) {
        showToast(`Request submitted to ${res.groupTitle || 'group'}.`);
      } else if (res.conversation) {
        setShowDiscoverModal(false);
        await loadBootstrap();
        handleOpenConversation(res.conversation.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid or expired invite code.');
    } finally {
      setDiscoverBusy(false);
    }
  };

  const uploadAttachmentFile = async (file: File, durationSec?: number, isVoice = false) => {
    setUploading(true);
    if (isVoice) setUploadingVoice(true);
    setErrorMsg('');
    try {
      const dataBase64 = await fileToBase64(file);
      const isVideo =
        !isVoice &&
        !file.type.startsWith('audio/') &&
        (file.type.startsWith('video/') ||
          (/\.(mp4|mov|m4v|webm)$/i.test(file.name) && !/^voice[-_]/i.test(file.name)));
      const res = await apiFetch<{ attachment: NormalChatAttachment }>('/api/chat/upload', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          mimeType: isVoice && (!file.type || file.type.startsWith('video/')) ? 'audio/webm' : file.type,
          kindHint: isVoice ? 'VOICE' : isVideo ? 'VIDEO' : undefined,
          dataBase64,
          durationSec,
        }),
      });
      setPendingAttachments((prev) => [...prev, res.attachment]);
      if (isVoice) showToast('Voice note ready — tap Send!');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `${err.message}${isVoice ? ' (Voice upload fail ho gaya — dobara try karein.)' : ''}`
          : isVoice
          ? 'Voice upload fail ho gaya. Internet check karke dobara try karein.'
          : 'Upload failed.'
      );
    } finally {
      setUploading(false);
      if (isVoice) setUploadingVoice(false);
    }
  };

  const startVoiceRecord = async () => {
    setErrorMsg('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMsg('Voice recording is browser mein supported nahi hai (Chrome ya Safari use karein).');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const { mimeType } = selectSupportedAudioMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      startMsRef.current = performance.now();
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const elapsed = Math.max(0.5, (performance.now() - startMsRef.current) / 1000);
        const capMime = recorder.mimeType || mimeType || 'audio/webm';
        const capChunks = [...chunksRef.current];
        stream.getTracks().forEach((t) => {
          try { t.stop(); } catch { /* ignore */ }
        });
        void finalizeRecordedVoiceBlob(capChunks, capMime, elapsed)
          .then((res) => {
            if (!res.sizeBytes || res.sizeBytes <= 0) {
              setErrorMsg('Khali audio record hui hai. Microphone check karke dobara record karein.');
              return;
            }
            const ext = res.extension || extensionForAudioMime(res.mimeType);
            const f = new File([res.blob], `voice-${Date.now()}.${ext}`, { type: res.mimeType });
            void uploadAttachmentFile(f, Math.max(1, Math.round(res.durationSec)), true);
          })
          .catch((err) => {
            setErrorMsg(
              err instanceof Error
                ? `Voice note error: ${err.message}`
                : 'Voice note record nahi ho saka. Dobara try karein.'
            );
          });
      };
      recorder.start(250);
      recorderRef.current = recorder;
      setRecordSec(0);
      setRecording(true);
      timerRef.current = setInterval(() => {
        setRecordSec(Math.floor((performance.now() - startMsRef.current) / 1000));
      }, 250);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorMsg('Microphone permission denied. Browser settings se Microphone Allow karein.');
      } else if (name === 'NotFoundError') {
        setErrorMsg('Koi microphone device nahi mila. Headset ya mic connect karein.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Microphone access nahi mila.');
      }
    }
  };

  const stopVoiceRecord = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    setRecording(false);
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        if (typeof rec.requestData === 'function') rec.requestData();
      } catch {
        // ignore if unsupported before stop
      }
      rec.stop();
    }
  };

  const handleComposerChange = (val: string) => {
    setInputText(val);
    sendTypingSignal(true);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => sendTypingSignal(false), 1800);

    if (activeConv?.type === 'GROUP') {
      const m = val.match(/(?:^|\s)@([a-zA-Z0-9_.-]{0,30})$/);
      setMentionQuery(m ? m[1].toLowerCase() : null);
    } else {
      setMentionQuery(null);
    }
  };

  const insertMention = (member: PublicUserSummary) => {
    const replaced = inputText.replace(/@([a-zA-Z0-9_.-]{0,30})$/, `@${member.displayName} `);
    setInputText(replaced);
    setMentionedIds((prev) => (prev.includes(member.traderId) ? prev : [...prev, member.traderId]));
    setMentionQuery(null);
    composerInputRef.current?.focus();
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeConvId || sending || uploading) return;
    if (!inputText.trim() && pendingAttachments.length === 0) return;

    setSending(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ message: NormalChatMessage }>(
        `/api/chat/conversations/${encodeURIComponent(activeConvId)}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({
            content: inputText.trim(),
            attachmentIds: pendingAttachments.map((a) => a.id),
            replyToId: replyTo?.id || null,
            mentionedTraderIds: mentionedIds,
          }),
        }
      );
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      setInputText('');
      setPendingAttachments([]);
      setReplyTo(null);
      setMentionedIds([]);
      setMentionQuery(null);
      sendTypingSignal(false);
      void loadBootstrap();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleSaveEditMsg = async (msgId: string) => {
    const trimmed = editingText.trim();
    if (!trimmed) return;
    try {
      const res = await apiFetch<{ message: NormalChatMessage }>(`/api/chat/messages/${encodeURIComponent(msgId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ content: trimmed }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? res.message : m)));
      setEditingMsgId(null);
      setEditingText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to edit message.');
    }
  };

  const handleDeleteMsg = async (msgId: string) => {
    try {
      await apiFetch(`/api/chat/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete message.');
    }
  };

  const handleReactMsg = async (msgId: string, emoji: string) => {
    setReactMenuMsgId(null);
    try {
      const res = await apiFetch<{ message: NormalChatMessage }>(`/api/chat/messages/${encodeURIComponent(msgId)}/react`, {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? res.message : m)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to add reaction.');
    }
  };

  const handleForwardToConversation = async (targetConvId: string) => {
    if (!forwardingMsg) return;
    setErrorMsg('');
    try {
      await apiFetch(`/api/chat/conversations/${encodeURIComponent(targetConvId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content: forwardingMsg.content || '',
          forwardedAttachmentIds: forwardingMsg.attachments.map((a) => a.id),
          forwardedFrom: forwardingMsg.senderDisplayName,
        }),
      });
      setForwardingMsg(null);
      showToast('Message forwarded.');
      void loadBootstrap();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to forward message.');
    }
  };

  const handlePinMsg = async (messageId: string | null) => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/pin`,
        { method: 'POST', body: JSON.stringify({ messageId }) }
      );
      setActiveConv(res.conversation);
      showToast(messageId ? 'Message pinned.' : 'Pinned message cleared.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update pinned message.');
    }
  };

  // Group Settings Actions
  const handleSaveGroupInfoAndSettings = async (patchPayload: Record<string, unknown>) => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    setSavingGroupSettings(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/settings`,
        { method: 'PATCH', body: JSON.stringify(patchPayload) }
      );
      setActiveConv(res.conversation);
      await loadBootstrap();
      showToast('Group settings saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save group settings.');
    } finally {
      setSavingGroupSettings(false);
    }
  };

  const handleUploadGroupAvatar = async (file: File) => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    setSavingGroupSettings(true);
    setErrorMsg('');
    try {
      const dataBase64 = await fileToBase64(file);
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/avatar`,
        { method: 'POST', body: JSON.stringify({ fileName: file.name, dataBase64 }) }
      );
      if (res.conversation) setActiveConv(res.conversation);
      await loadBootstrap();
      showToast('Group photo updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update group photo.');
    } finally {
      setSavingGroupSettings(false);
    }
  };

  const handleGenerateInviteLink = async () => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/invite`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setActiveConv(res.conversation);
      showToast('New invite code generated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate invite.');
    }
  };

  const handleRevokeInviteLink = async () => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/invite`,
        { method: 'DELETE' }
      );
      if (res.conversation) setActiveConv(res.conversation);
      showToast('Invite code revoked.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to revoke invite.');
    }
  };

  const handleResolveJoinRequest = async (traderId: string, action: 'approve' | 'reject') => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/requests/${encodeURIComponent(traderId)}`,
        { method: 'POST', body: JSON.stringify({ action }) }
      );
      setActiveConv(res.conversation);
      await loadBootstrap();
      showToast(action === 'approve' ? 'Member approved.' : 'Join request declined.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process join request.');
    }
  };

  const handleMemberRoleAction = async (
    traderId: string,
    action: 'PROMOTE_ADMIN' | 'DEMOTE_ADMIN' | 'RESTRICT' | 'UNRESTRICT' | 'TRANSFER_OWNERSHIP'
  ) => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/members/${encodeURIComponent(traderId)}/role`,
        { method: 'PATCH', body: JSON.stringify({ action }) }
      );
      setActiveConv(res.conversation);
      await loadBootstrap();
      showToast('Member role updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update member role.');
    }
  };

  const handleAddGroupMembers = async (memberIds: string[]) => {
    if (!activeConv || activeConv.type !== 'GROUP' || memberIds.length === 0) return;
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/members`,
        { method: 'POST', body: JSON.stringify({ memberIds }) }
      );
      setActiveConv(res.conversation);
      await loadBootstrap();
      showToast('Member added to group.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to add member.');
    }
  };

  const handleRemoveOrLeaveMember = async (traderId: string) => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      await apiFetch(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/members/${encodeURIComponent(traderId)}`,
        { method: 'DELETE' }
      );
      if (traderId === currentTraderId) {
        setShowGroupSettings(false);
        setConfirmLeaveGroup(false);
        setActiveConvId(null);
        setActiveConv(null);
        setMessages([]);
        showToast('You left the group.');
      } else {
        await loadConversationMessages(activeConv.id);
        showToast('Member removed.');
      }
      await loadBootstrap();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to remove member.');
    }
  };

  const handleDeleteGroup = async () => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      await apiFetch(`/api/chat/groups/${encodeURIComponent(activeConv.id)}`, { method: 'DELETE' });
      setShowGroupSettings(false);
      setConfirmDeleteGroup(false);
      setActiveConvId(null);
      setActiveConv(null);
      setMessages([]);
      await loadBootstrap();
      showToast('Group deleted permanently.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete group.');
    }
  };

  const handleChangeGroupNotifyMode = async (mode: GroupNotifyMode) => {
    if (!activeConv || activeConv.type !== 'GROUP') return;
    try {
      const res = await apiFetch<{ conversation: NormalChatConversation }>(
        `/api/chat/groups/${encodeURIComponent(activeConv.id)}/notifications`,
        { method: 'PATCH', body: JSON.stringify({ mode }) }
      );
      if (res.conversation) setActiveConv(res.conversation);
      await loadBootstrap();
      showToast(`Group alerts set to ${mode.replace('_', ' ').toLowerCase()}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update alert preference.');
    }
  };

  const openUserStatusModal = (ownerId: string) => {
    if (!statusFeed) return;
    if (ownerId === currentTraderId && statusFeed.myStatuses.length > 0) {
      setStatusModalList(statusFeed.myStatuses);
      return;
    }
    const found = [...statusFeed.unviewedGroups, ...statusFeed.viewedGroups].find((g) => g.ownerId === ownerId);
    if (found) setStatusModalList(found.statuses);
  };

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (bootstrap?.conversations || []).filter((c) => {
      if (!q) return true;
      return (
        c.displayTitle.toLowerCase().includes(q) ||
        (c.peer?.ahUid || '').toLowerCase().includes(q) ||
        (c.lastMessagePreview || '').toLowerCase().includes(q)
      );
    });
  }, [bootstrap?.conversations, searchQuery]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (bootstrap?.users || []).filter((u) => {
      if (!q) return true;
      return u.displayName.toLowerCase().includes(q) || u.ahUid.toLowerCase().includes(q);
    });
  }, [bootstrap?.users, searchQuery]);

  const visibleMessages = useMemo(() => {
    const q = inChatSearch.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        m.senderDisplayName.toLowerCase().includes(q) ||
        m.attachments.some((a) => a.originalName.toLowerCase().includes(q))
    );
  }, [inChatSearch, messages]);

  const mentionCandidates = useMemo(() => {
    if (!activeConv || activeConv.type !== 'GROUP' || mentionQuery === null) return [];
    return activeConv.members
      .filter((m) => m.traderId !== currentTraderId)
      .filter(
        (m) =>
          !mentionQuery ||
          m.displayName.toLowerCase().includes(mentionQuery) ||
          m.ahUid.toLowerCase().includes(mentionQuery)
      )
      .slice(0, 6);
  }, [activeConv, currentTraderId, mentionQuery]);

  const myGroupRole: GroupRole | null = useMemo(() => {
    if (!activeConv || activeConv.type !== 'GROUP') return null;
    return activeConv.myRole || roleForMember(activeConv, currentTraderId);
  }, [activeConv, currentTraderId]);

  const canManageGroup =
    activeConv?.type === 'GROUP' && (isAdmin || myGroupRole === 'OWNER' || myGroupRole === 'ADMIN');
  const isOwnerOfGroup =
    activeConv?.type === 'GROUP' && (isAdmin || myGroupRole === 'OWNER' || activeConv.ownerId === currentTraderId);

  const canSendInActiveConv = useMemo(() => {
    if (!activeConv) return false;
    if (bootstrap?.access.muted && !isAdmin) return false;
    if (activeConv.type !== 'GROUP' || isAdmin) return true;
    if (activeConv.hasPaidAccess === false) return false;
    if (myGroupRole === 'RESTRICTED') return false;
    const isAdminOrOwner = myGroupRole === 'OWNER' || myGroupRole === 'ADMIN';
    if (activeConv.locked && !isAdminOrOwner) return false;
    const settings = activeConv.settings;
    if (!settings) return true;
    if (settings.sendMode === 'ADMINS_ONLY' && !isAdminOrOwner) return false;
    if (
      settings.sendMode === 'SELECTED_MEMBERS' &&
      !isAdminOrOwner &&
      !settings.allowedSenderIds.includes(currentTraderId)
    ) {
      return false;
    }
    return true;
  }, [activeConv, bootstrap?.access.muted, currentTraderId, isAdmin, myGroupRole]);

  const activeGroupPerms = activeConv?.type === 'GROUP' ? activeConv.settings?.permissions : undefined;
  const allowReactions =
    activeConv?.type !== 'GROUP' || canManageGroup || activeGroupPerms?.reactions !== false;
  const allowReplies =
    activeConv?.type !== 'GROUP' || canManageGroup || activeGroupPerms?.replies !== false;
  const allowForwarding =
    activeConv?.type !== 'GROUP' || canManageGroup || activeGroupPerms?.forwarding !== false;
  const allowVoice =
    activeConv?.type !== 'GROUP' || canManageGroup || activeGroupPerms?.voiceNotes !== false;

  if (loading && !bootstrap) {
    return (
      <div className="fixed inset-0 z-[50] w-screen h-[100dvh] bg-[#050505] flex flex-col items-center justify-center p-8 text-center font-mono text-xs text-[#A6A6A6]">
        <RefreshCw className="w-6 h-6 text-[#D4AF37] animate-spin mb-3" />
        <div>Loading AH CHAT Workspace…</div>
      </div>
    );
  }

  if (bootstrap && !bootstrap.access.allowed && !isAdmin) {
    return (
      <div className="fixed inset-0 z-[50] w-screen h-[100dvh] bg-[#050505] flex items-center justify-center p-4">
        <div className="max-w-lg w-full p-6 rounded-2xl border border-[#FF4D5A]/50 bg-[#0D0D0D] text-center space-y-3">
          <AlertTriangle className="w-8 h-8 text-[#FF4D5A] mx-auto" />
          <h2 className="font-display text-lg font-bold text-[#F5F5F5]">CHAT UNAVAILABLE</h2>
          <p className="text-xs text-[#A6A6A6]">{bootstrap.access.reason || 'AH Chat is restricted by Admin.'}</p>
          {onExitChat && (
            <button
              type="button"
              onClick={onExitChat}
              className="h-9 px-4 rounded-lg bg-[#D4AF37] text-[#050505] font-mono text-xs font-bold cursor-pointer"
            >
              Return to Terminal
            </button>
          )}
        </div>
      </div>
    );
  }

  const unviewedStatusCount = statusFeed?.unviewedGroups.length || 0;
  const nonMembersForAdd = (bootstrap?.users || []).filter(
    (u) =>
      activeConv &&
      !activeConv.memberIds.includes(u.traderId) &&
      (!addMemberFilter.trim() ||
        u.displayName.toLowerCase().includes(addMemberFilter.toLowerCase()) ||
        u.ahUid.toLowerCase().includes(addMemberFilter.toLowerCase()))
  );

  return (
    <div
      className={`fixed inset-0 z-[50] w-screen h-[100dvh] flex overflow-hidden ${
        isLight ? 'bg-[#FAF8F3] text-[#1A160D]' : 'bg-[#050505] text-[#F5F5F5]'
      }`}
    >
      {/* LEFT PANE: Conversations / Status / Contacts */}
      <div
        className={`w-full md:w-[320px] lg:w-[350px] shrink-0 border-r border-[#302719] bg-[#0D0D0D] flex flex-col min-h-0 ${
          activeConvId ? 'hidden md:flex' : 'flex'
        }`}
      >
        {/* Left Header */}
        <div className="px-3 py-2.5 border-b border-[#302719] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {onExitChat && (
              <button
                type="button"
                onClick={onExitChat}
                title="Back to Terminal"
                className="h-8 px-2 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] text-[11px] font-mono inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Terminal</span>
              </button>
            )}
            <div className="min-w-0">
              <h1 className="font-display text-sm font-bold text-[#F5D76E] truncate">AH CHAT</h1>
              <div className="text-[10px] font-mono text-[#888] truncate">Direct DMs &amp; Private Groups</div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setShowDiscoverModal(true);
                void loadPublicGroupsList('');
              }}
              title="Discover Public Groups & Join Invite"
              className="h-8 w-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer"
            >
              <Compass className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowCreateGroup(true)}
              title="Create new group"
              className="h-8 px-2 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Group
            </button>
            <button
              type="button"
              onClick={() => {
                void loadBootstrap();
                void loadStatusFeed();
              }}
              title="Refresh"
              className="h-8 w-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#A6A6A6] flex items-center justify-center cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {pushStatus?.supported && !pushStatus.subscribed && !pushBannerDismissed && (
          <div className="mx-2.5 mt-2 rounded-lg border border-[#D4AF37]/45 bg-[#D4AF37]/10 px-2.5 py-2 flex items-start justify-between gap-2 shrink-0">
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-[#F5D76E] flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 shrink-0" />
                <span>Background Call Alerts OFF</span>
              </div>
              <div className="text-[10px] text-[#C8C0AF] mt-0.5 leading-snug">
                {pushStatus.permission === 'denied'
                  ? 'Browser lock icon → Notifications Allow karein taake app band/lock par call aaye.'
                  : 'App band ya screen lock hone par call popup pane ke liye Enable karein.'}
              </div>
              {pushStatus.error && (
                <div className="text-[10px] text-[#FF6B77] mt-0.5">{pushStatus.error}</div>
              )}
              {pushStatus.permission !== 'denied' && (
                <button
                  type="button"
                  disabled={enablingPush}
                  onClick={async () => {
                    setEnablingPush(true);
                    try {
                      const next = await enableBackgroundWebPush();
                      setPushStatus(next);
                      if (next.subscribed) {
                        setNoticeMsg('Background Call Alerts ON! Closed-app calls enabled on this device.');
                        void sendTestPushNotification().catch(() => undefined);
                      }
                    } finally {
                      setEnablingPush(false);
                    }
                  }}
                  className="mt-1.5 h-7 px-2.5 rounded-md bg-gradient-to-r from-[#D4AF37] to-[#F5D76E] text-[#050505] font-bold text-[10px] cursor-pointer disabled:opacity-60"
                >
                  {enablingPush ? 'Enabling...' : 'Enable Call Alerts'}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setPushBannerDismissed(true)}
              aria-label="Dismiss alert"
              className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer p-0.5 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Left Navigation Tabs */}
        <div className="grid grid-cols-3 border-b border-[#302719] text-xs font-mono shrink-0">
          {(
            [
              ['chats', 'Chats'],
              ['status', unviewedStatusCount > 0 ? `Status (${unviewedStatusCount})` : 'Status'],
              ['contacts', 'Contacts'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLeftTab(id)}
              className={`py-2.5 border-b-2 cursor-pointer transition-colors ${
                leftTab === id
                  ? 'border-[#D4AF37] text-[#F5D76E] font-bold bg-[#14110A]'
                  : 'border-transparent text-[#888] hover:text-[#CCC]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Search & Quick Start DM by UID */}
        {leftTab !== 'status' && (
          <div className="p-2.5 border-b border-[#302719] space-y-2 shrink-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#888] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search chats, names or AH UID…"
                className="w-full h-8 pl-8 pr-3 rounded-lg bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-xs text-[#F5F5F5] focus:outline-none"
              />
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={uidInput}
                onChange={(e) => setUidInput(e.target.value)}
                placeholder="Start DM by UID (e.g. AH100-...)"
                className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[#050505] border border-[#302719] text-[11px] font-mono text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <button
                type="button"
                onClick={() => uidInput.trim() && void handleStartDm({ ahUid: uidInput.trim() })}
                className="h-8 px-2.5 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> DM
              </button>
            </div>
          </div>
        )}

        {/* Left Pane Body */}
        <div className="flex-1 min-h-0 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
          {leftTab === 'status' && bootstrap && statusFeed && (
            <StatusUpdatesPanel
              myProfile={bootstrap.me}
              bgPresets={statusFeed.bgPresets}
              myStatuses={statusFeed.myStatuses}
              unviewedGroups={statusFeed.unviewedGroups}
              viewedGroups={statusFeed.viewedGroups}
              directoryUsers={bootstrap.users}
              isAdmin={isAdmin}
              onRefresh={async () => {
                await Promise.all([loadStatusFeed(), loadBootstrap()]);
              }}
            />
          )}

          {leftTab === 'chats' && (
            <div className="divide-y divide-[#302719]/50">
              {filteredConversations.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#888] space-y-2">
                  <div>No conversations yet.</div>
                  <div className="text-[11px]">
                    Enter a trader&apos;s AH UID above, browse Contacts, or create/discover a Group.
                  </div>
                </div>
              ) : (
                filteredConversations.map((c) => {
                  const peer = c.peer;
                  const active = activeConvId === c.id;
                  const st = peer?.statusSummary;
                  const ringCls = st ? (st.viewedByMe ? 'ring-2 ring-[#555]' : 'ring-2 ring-[#00D68F]') : '';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleOpenConversation(c.id)}
                      className={`w-full px-3 py-2.5 flex items-center gap-3 text-left transition-colors cursor-pointer ${
                        active ? 'bg-[#1B170D]' : 'hover:bg-[#141414]'
                      }`}
                    >
                      <div className="relative shrink-0">
                        <div className={`p-[1.5px] rounded-full ${ringCls}`}>
                          {c.displayAvatarUrl ? (
                            <img src={c.displayAvatarUrl} alt={c.displayTitle} className="w-11 h-11 rounded-full object-cover" />
                          ) : (
                            <div className="w-11 h-11 rounded-full bg-[#1F1A0F] border border-[#302719] flex items-center justify-center text-sm font-bold text-[#F5D76E]">
                              {c.type === 'GROUP' ? <Users className="w-5 h-5" /> : c.displayTitle.slice(0, 1).toUpperCase()}
                            </div>
                          )}
                        </div>
                        {c.type === 'DM' && (
                          <span
                            className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-[#0D0D0D] ${presenceDotClass(peer?.presence.status)}`}
                            title={fmtLastSeen(peer?.presence)}
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#F5F5F5] truncate inline-flex items-center gap-1">
                            <span className="truncate">{c.displayTitle}</span>
                            {c.type === 'GROUP' && c.myNotifyMode === 'MUTED' && (
                              <BellOff className="w-3 h-3 text-[#777] shrink-0" />
                            )}
                          </span>
                          {c.lastMessageAt && (
                            <span className="text-[10px] font-mono text-[#777] shrink-0">
                              {new Date(c.lastMessageAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-0.5">
                          <span className="text-[11px] text-[#999] truncate">
                            {typingByConv[c.id] || c.lastMessagePreview || (c.type === 'GROUP' ? `${c.memberIds.length} members` : peer?.ahUid || '')}
                          </span>
                          {c.unreadCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-[#D4AF37] text-[#050505] text-[10px] font-mono font-bold shrink-0">
                              {c.unreadCount}
                            </span>
                          )}
                        </div>
                        {c.type === 'DM' && st && (
                          <div className="text-[10px] text-[#00D68F] truncate mt-0.5">Status: {st.text}</div>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {leftTab === 'contacts' && (
            <div className="divide-y divide-[#302719]/50">
              {filteredUsers.map((u) => {
                const st = u.statusSummary;
                return (
                  <div key={u.traderId} className="px-3 py-2.5 flex items-center gap-3 hover:bg-[#141414]">
                    <button
                      type="button"
                      onClick={() => st && openUserStatusModal(u.traderId)}
                      className="relative shrink-0 cursor-pointer"
                    >
                      <div className={`p-[1.5px] rounded-full ${st ? (st.viewedByMe ? 'ring-2 ring-[#555]' : 'ring-2 ring-[#00D68F]') : ''}`}>
                        {u.avatarUrl ? (
                          <img src={u.avatarUrl} alt={u.displayName} className="w-10 h-10 rounded-full object-cover" />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-[#1A1710] flex items-center justify-center font-bold text-[#F5D76E]">
                            {u.displayName.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                      </div>
                      <span className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-[#0D0D0D] ${presenceDotClass(u.presence.status)}`} />
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#F5F5F5] truncate">{u.displayName}</div>
                      <div className="text-[10px] font-mono text-[#888] truncate">
                        {u.ahUid} · {fmtLastSeen(u.presence)}
                      </div>
                      {st && <div className="text-[10px] text-[#00D68F] truncate">{st.text}</div>}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleStartDm({ traderId: u.traderId })}
                      className="h-7 px-2.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/50 hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] text-[10px] font-mono font-bold cursor-pointer"
                    >
                      Message
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* RIGHT PANE: Active Conversation */}
      <div className={`flex-1 min-w-0 flex flex-col bg-[#050505] min-h-0 ${activeConvId ? 'flex' : 'hidden md:flex'}`}>
        {!activeConv ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
            <div className="w-16 h-16 rounded-2xl border border-[#D4AF37]/30 bg-[#14110A] flex items-center justify-center">
              <Users className="w-8 h-8 text-[#D4AF37]" />
            </div>
            <div className="font-display text-lg font-bold text-[#F5D76E]">AH CHAT FULLSCREEN</div>
            <p className="text-xs text-[#888] max-w-md leading-relaxed">
              Private 1-on-1 conversations, direct Voice &amp; Video calls, isolated Trader Groups with full Admin/Role controls, media sharing, and 24-hour Status updates.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowCreateGroup(true)}
                className="h-9 px-3.5 rounded-lg bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Create Group
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDiscoverModal(true);
                  void loadPublicGroupsList('');
                }}
                className="h-9 px-3.5 rounded-lg border border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Compass className="w-3.5 h-3.5" /> Discover / Invite
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Conversation Header */}
            <div className="px-2.5 py-2 sm:px-4 sm:py-2.5 border-b border-[#302719] bg-[#0D0D0D] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setActiveConvId(null)}
                  aria-label="Back to chats"
                  className="md:hidden w-8 h-8 rounded-lg bg-[#141414] text-[#F5D76E] flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (activeConv.type === 'GROUP') {
                      setGroupSettingsTab('info');
                      setShowGroupSettings(true);
                    } else if (activeConv.peer?.statusSummary) {
                      openUserStatusModal(activeConv.peer.traderId);
                    }
                  }}
                  className="relative shrink-0 cursor-pointer"
                >
                  <div
                    className={`p-[1.5px] rounded-full ${
                      activeConv.peer?.statusSummary
                        ? activeConv.peer.statusSummary.viewedByMe
                          ? 'ring-2 ring-[#555]'
                          : 'ring-2 ring-[#00D68F]'
                        : ''
                    }`}
                  >
                    {activeConv.displayAvatarUrl ? (
                      <img src={activeConv.displayAvatarUrl} alt={activeConv.displayTitle} className="w-9 h-9 rounded-full object-cover" />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-[#1A1710] flex items-center justify-center font-bold text-[#F5D76E]">
                        {activeConv.type === 'GROUP' ? <Users className="w-4 h-4" /> : activeConv.displayTitle.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                  </div>
                  {activeConv.type === 'DM' && (
                    <span className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-[#0D0D0D] ${presenceDotClass(activeConv.peer?.presence.status)}`} />
                  )}
                </button>
                <div
                  onClick={() => {
                    if (activeConv.type === 'GROUP') {
                      setGroupSettingsTab('info');
                      setShowGroupSettings(true);
                    }
                  }}
                  className={`min-w-0 ${activeConv.type === 'GROUP' ? 'cursor-pointer' : ''}`}
                >
                  <div className="text-xs sm:text-sm font-semibold text-[#F5F5F5] truncate flex items-center gap-1.5">
                    <span className="truncate">{activeConv.displayTitle}</span>
                    {activeConv.type === 'GROUP' && activeConv.isOfficial && (
                      <span title="Official AH TRADING Group" className="px-1 py-0.2 rounded bg-[#D4AF37]/20 text-[#F5D76E] text-[9px] font-mono font-bold shrink-0">
                        OFFICIAL
                      </span>
                    )}
                    {activeConv.type === 'GROUP' && activeConv.isPaid && (
                      <span title="Paid Group" className="px-1 py-0.2 rounded bg-[#F59E0B]/20 text-[#FBBF24] text-[9px] font-mono font-bold shrink-0">
                        PAID
                      </span>
                    )}
                    {activeConv.type === 'GROUP' && activeConv.locked && (
                      <span title="Group Locked by Admin" className="inline-flex shrink-0">
                        <Lock className="w-3 h-3 text-[#FF4D5A]" />
                      </span>
                    )}
                    {activeConv.type === 'GROUP' && !activeConv.locked && activeConv.settings?.privacy === 'PUBLIC' && (
                      <span title="Public Group" className="inline-flex shrink-0">
                        <Globe className="w-3 h-3 text-[#00D68F]" />
                      </span>
                    )}
                    {activeConv.type === 'GROUP' && !activeConv.locked && activeConv.settings?.privacy === 'PRIVATE' && (
                      <span title="Private Group" className="inline-flex shrink-0">
                        <Lock className="w-3 h-3 text-[#A6A6A6]" />
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] truncate">
                    {typingByConv[activeConv.id] ? (
                      <span className="text-[#00D68F]">{typingByConv[activeConv.id]}</span>
                    ) : activeConv.type === 'DM' ? (
                      <>
                        {`${activeConv.peer?.ahUid || ''} · ${fmtLastSeen(activeConv.peer?.presence)}`}
                        {activeConv.callStats && activeConv.callStats.totalCalls > 0 && (
                          <span className="text-[#F5D76E]">
                            {` · ${activeConv.callStats.totalCalls} call${activeConv.callStats.totalCalls === 1 ? '' : 's'}`}
                            {activeConv.callStats.totalDurationSec > 0
                              ? ` (${formatAudioDuration(activeConv.callStats.totalDurationSec)})`
                              : ''}
                          </span>
                        )}
                      </>
                    ) : (
                      `${activeConv.members.length} members · ${activeConv.members.filter((m) => m.presence.status === 'ONLINE').length} online`
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {/* 1-on-1 Direct Voice & Video Call Controls (DMs) */}
                {activeConv.type === 'DM' && activeConv.peer && onStartDirectCall && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        onStartDirectCall(
                          {
                            traderId: activeConv.peer!.traderId,
                            displayName: activeConv.peer!.displayName,
                            ahUid: activeConv.peer!.ahUid,
                            avatarUrl: activeConv.peer!.avatarUrl,
                          },
                          'VOICE'
                        )
                      }
                      title="Start 1-on-1 Voice Call"
                      className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#00D68F] text-[#00D68F] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Call</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onStartDirectCall(
                          {
                            traderId: activeConv.peer!.traderId,
                            displayName: activeConv.peer!.displayName,
                            ahUid: activeConv.peer!.ahUid,
                            avatarUrl: activeConv.peer!.avatarUrl,
                          },
                          'VIDEO'
                        )
                      }
                      title="Start 1-on-1 Video Call"
                      className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Video className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Video</span>
                    </button>
                  </>
                )}

                {/* Group Voice & Video Call Controls (opens live meeting room) */}
                {activeConv.type === 'GROUP' && activeConv.hasPaidAccess !== false && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent('ah:open-group-call', {
                            detail: { mode: 'VOICE', conversationId: activeConv.id, title: activeConv.displayTitle },
                          })
                        )
                      }
                      title="Start Group Voice Call"
                      className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#00D68F] text-[#00D68F] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Phone className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Call</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent('ah:open-group-call', {
                            detail: { mode: 'VIDEO', conversationId: activeConv.id, title: activeConv.displayTitle },
                          })
                        )
                      }
                      title="Start Group Video Call"
                      className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Video className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Video</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowInChatSearch((v) => !v);
                    setInChatSearch('');
                  }}
                  title="Search messages"
                  className={`h-8 w-8 rounded-lg border flex items-center justify-center cursor-pointer ${
                    showInChatSearch
                      ? 'border-[#D4AF37] bg-[#1D180C] text-[#F5D76E]'
                      : 'border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#A6A6A6]'
                  }`}
                >
                  <Search className="w-3.5 h-3.5" />
                </button>

                {activeConv.type === 'GROUP' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowGroupMembers((v) => !v)}
                      title="Toggle members drawer"
                      className={`h-8 px-2 rounded-lg border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                        showGroupMembers
                          ? 'border-[#D4AF37] bg-[#1D180C] text-[#F5D76E]'
                          : 'border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#A6A6A6]'
                      }`}
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span className="hidden lg:inline">Members</span>
                    </button>

                    {/* Visible Group Settings Button */}
                    <button
                      type="button"
                      onClick={() => {
                        setGroupSettingsTab('info');
                        setShowGroupSettings(true);
                      }}
                      title="Group Settings"
                      className="h-8 px-2.5 rounded-lg border border-[#D4AF37]/60 bg-[#1B170D] hover:bg-[#D4AF37] hover:text-[#050505] text-[11px] font-mono font-semibold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Settings</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* In-conversation Search Bar */}
            {showInChatSearch && (
              <div className="px-3 py-1.5 border-b border-[#302719] bg-[#0A0A0A] flex items-center gap-2 shrink-0">
                <Search className="w-3.5 h-3.5 text-[#D4AF37]" />
                <input
                  type="text"
                  value={inChatSearch}
                  onChange={(e) => setInChatSearch(e.target.value)}
                  placeholder="Filter messages in this conversation…"
                  className="flex-1 bg-transparent text-xs text-[#F5F5F5] focus:outline-none"
                  autoFocus
                />
                {inChatSearch && (
                  <span className="text-[10px] font-mono text-[#888]">{visibleMessages.length} matches</span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowInChatSearch(false);
                    setInChatSearch('');
                  }}
                  className="text-[#888] hover:text-[#F5F5F5] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Pinned Message Banner (Groups) */}
            {activeConv.type === 'GROUP' && activeConv.pinnedMessage && (
              <div className="px-3 py-1.5 border-b border-[#D4AF37]/30 bg-[#14110A] flex items-center justify-between gap-2 text-[11px] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Pin className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                  <span className="font-mono font-bold text-[#F5D76E] shrink-0">PINNED:</span>
                  <span className="text-[#DDD] truncate">
                    {activeConv.pinnedMessage.senderDisplayName}: {activeConv.pinnedMessage.content || 'Media attachment'}
                  </span>
                </div>
                {canManageGroup && (
                  <button
                    type="button"
                    onClick={() => void handlePinMsg(null)}
                    title="Unpin message"
                    className="text-[#A6A6A6] hover:text-[#FF4D5A] shrink-0 cursor-pointer"
                  >
                    <PinOff className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {noticeMsg && (
              <div className="px-3 py-1.5 bg-[#0A1F16] border-b border-[#00D68F]/40 text-xs text-[#00D68F] flex items-center justify-between shrink-0">
                <span>{noticeMsg}</span>
                <button type="button" onClick={() => setNoticeMsg('')} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
              </div>
            )}

            {errorMsg && (
              <div className="px-3 py-1.5 bg-[#1F0B0D] border-b border-[#FF4D5A]/40 text-xs text-[#FF4D5A] flex items-center justify-between shrink-0">
                <span>{errorMsg}</span>
                <button type="button" onClick={() => setErrorMsg('')} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
              </div>
            )}

            {/* Messages Stream + Optional Group Members Drawer */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div className="flex-1 overflow-y-auto p-2.5 sm:p-4 space-y-2.5">
                {visibleMessages.map((m) => {
                  const isMine = m.senderId === currentTraderId;
                  const otherMembers = activeConv.memberIds.filter((id) => id !== currentTraderId);
                  const allRead = otherMembers.length > 0 && otherMembers.every((id) => m.readBy.includes(id));
                  const anyDelivered = otherMembers.some((id) => m.deliveredTo.includes(id));
                  const senderRole = activeConv.type === 'GROUP' ? roleForMember(activeConv, m.senderId) : null;
                  const reactionEntries = Object.entries(m.reactions || {}).filter(([, arr]) => Array.isArray(arr) && arr.length > 0);
                  const canDeleteThis = !m.deletedAt && (isMine || isAdmin || canManageGroup);

                  if (m.callMeta && !m.deletedAt) {
                    const isCompleted = m.callMeta.status === 'COMPLETED';
                    const isVideo = m.callMeta.mode === 'VIDEO';
                    const statusColor = isCompleted ? 'text-[#00D68F] border-[#00D68F]/35 bg-[#081A12]' : 'text-[#FF4D5A] border-[#FF4D5A]/35 bg-[#1B0A0C]';
                    const IconComp = isVideo ? Video : Phone;
                    return (
                      <div key={m.id} className="flex justify-center my-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (activeConv.type === 'DM' && activeConv.peer && onStartDirectCall) {
                              onStartDirectCall(
                                {
                                  traderId: activeConv.peer.traderId,
                                  displayName: activeConv.peer.displayName,
                                  ahUid: activeConv.peer.ahUid,
                                  avatarUrl: activeConv.peer.avatarUrl,
                                },
                                m.callMeta!.mode
                              );
                            }
                          }}
                          title="Tap to call back"
                          className={`inline-flex items-center gap-2.5 px-3.5 py-2 rounded-full border text-[11px] font-mono cursor-pointer transition-opacity hover:opacity-90 ${statusColor}`}
                        >
                          <IconComp className="w-3.5 h-3.5 shrink-0" />
                          <span className="font-semibold">
                            {isCompleted
                              ? `${isVideo ? 'Video Call' : 'Voice Call'} · ${formatAudioDuration(m.callMeta.durationSec)}`
                              : m.callMeta.status === 'DECLINED'
                              ? `Declined ${isVideo ? 'Video' : 'Voice'} Call`
                              : m.callMeta.status === 'NO_ANSWER'
                              ? `No answer · ${isVideo ? 'Video' : 'Voice'} Call`
                              : `Missed ${isVideo ? 'Video' : 'Voice'} Call`}
                          </span>
                          <span className="text-[9px] text-[#A6A6A6]">
                            {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div key={m.id} className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                      <div
                        className={`max-w-[92%] sm:max-w-[72%] rounded-xl px-3 py-2 border space-y-1.5 relative ${
                          isMine
                            ? 'bg-[#1D180C] border-[#D4AF37]/50 text-[#F5F5F5]'
                            : 'bg-[#111111] border-[#302719] text-[#F0F0F0]'
                        }`}
                      >
                        {!isMine && activeConv.type === 'GROUP' && (
                          <div className="flex items-center gap-1.5 text-[10px] font-mono">
                            <span className="text-[#F5D76E] font-semibold">{m.senderDisplayName}</span>
                            {senderRole === 'OWNER' && (
                              <span className="px-1 py-0.2 rounded bg-[#D4AF37]/20 text-[#F5D76E] text-[9px] font-bold">OWNER</span>
                            )}
                            {senderRole === 'ADMIN' && (
                              <span className="px-1 py-0.2 rounded bg-[#38BDF8]/15 text-[#38BDF8] text-[9px] font-bold">ADMIN</span>
                            )}
                            <span className="text-[#777]">({m.senderAhUid})</span>
                          </div>
                        )}

                        {m.forwardedFrom && !m.deletedAt && (
                          <div className="text-[10px] font-mono text-[#A6A6A6] inline-flex items-center gap-1">
                            <Forward className="w-2.5 h-2.5 text-[#D4AF37]" /> Forwarded from {m.forwardedFrom}
                          </div>
                        )}

                        {m.replyToPreview && (
                          <div className="text-[10px] text-[#A6A6A6] border-l-2 border-[#D4AF37] pl-2 py-0.5 bg-black/30 rounded">
                            ↩ {m.replyToPreview}
                          </div>
                        )}

                        {editingMsgId === m.id ? (
                          <div className="flex items-center gap-1.5 pt-0.5">
                            <input
                              type="text"
                              value={editingText}
                              onChange={(e) => setEditingText(e.target.value)}
                              className="flex-1 min-w-[160px] h-7 px-2 rounded bg-[#050505] border border-[#D4AF37] text-xs text-[#F5F5F5]"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveEditMsg(m.id)}
                              className="h-7 px-2 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-mono font-bold cursor-pointer"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMsgId(null);
                                setEditingText('');
                              }}
                              className="h-7 px-2 rounded border border-[#302719] text-[10px] font-mono text-[#A6A6A6] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          m.content && (
                            <div className={`text-xs sm:text-[13px] whitespace-pre-wrap break-words leading-relaxed ${m.deletedAt ? 'italic text-[#777]' : ''}`}>
                              {m.content}
                            </div>
                          )
                        )}

                        {!m.deletedAt &&
                          m.attachments?.map((att) => {
                            const isVoiceLike =
                              att.kind === 'VOICE' ||
                              String(att.mimeType || '').toLowerCase().startsWith('audio/') ||
                              (att.kind === 'VIDEO' && /^voice[-_]/i.test(att.originalName || ''));
                            const isRealVideo = att.kind === 'VIDEO' && !isVoiceLike;
                            return (
                            <div key={att.id} className="pt-1 space-y-1">
                              {att.kind === 'IMAGE' && (() => {
                                const isDownloading = downloadingMediaId === att.id;
                                const pct = downloadProgressById[att.id] ?? 0;
                                const alreadyDownloaded = downloadedMediaIds.has(att.id);
                                const showDownloadBtn = !isMine && !alreadyDownloaded;
                                const r = 15;
                                const circ = 2 * Math.PI * r;
                                const dashOffset = circ * (1 - pct / 100);
                                return (
                                  <div className="relative group inline-block max-w-full">
                                    <img
                                      src={att.privateUrl}
                                      alt={att.originalName}
                                      onClick={() => setLightboxMedia({ url: att.privateUrl, name: att.originalName || 'photo.jpg' })}
                                      className="max-h-64 rounded-lg cursor-zoom-in object-contain"
                                    />
                                    {showDownloadBtn && (
                                      <button
                                        type="button"
                                        disabled={isDownloading}
                                        onClick={() => void handleDownloadMedia(att.privateUrl, att.originalName || 'photo.jpg', att.id)}
                                        aria-label="Download photo"
                                        title={isDownloading ? `${pct}%` : 'Download'}
                                        className="absolute bottom-2 right-2 w-9 h-9 rounded-full bg-black/80 hover:bg-black/95 border border-[#D4AF37]/70 text-[#F5D76E] flex items-center justify-center cursor-pointer transition-all shadow-lg disabled:opacity-95"
                                      >
                                        {isDownloading ? (
                                          <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                                            <circle cx="18" cy="18" r={r} fill="none" stroke="rgba(212,175,55,0.22)" strokeWidth="2.5" />
                                            <circle
                                              cx="18"
                                              cy="18"
                                              r={r}
                                              fill="none"
                                              stroke="#F5D76E"
                                              strokeWidth="2.5"
                                              strokeLinecap="round"
                                              strokeDasharray={circ}
                                              strokeDashoffset={dashOffset}
                                            />
                                            <text
                                              x="18"
                                              y="21"
                                              textAnchor="middle"
                                              transform="rotate(90 18 18)"
                                              className="fill-[#F5D76E] font-mono text-[8px] font-bold"
                                            >
                                              {pct}%
                                            </text>
                                          </svg>
                                        ) : (
                                          <Download className="w-4 h-4" />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                );
                              })()}
                              {isRealVideo && (() => {
                                const isDownloading = downloadingMediaId === att.id;
                                const pct = downloadProgressById[att.id] ?? 0;
                                const alreadyDownloaded = downloadedMediaIds.has(att.id);
                                const showDownloadBtn = !isMine && !alreadyDownloaded;
                                const r = 15;
                                const circ = 2 * Math.PI * r;
                                const dashOffset = circ * (1 - pct / 100);
                                return (
                                  <div className="relative max-w-full">
                                    <video
                                      src={att.privateUrl}
                                      controls
                                      playsInline
                                      preload="metadata"
                                      className="max-h-64 max-w-full rounded-lg bg-black"
                                    />
                                    {showDownloadBtn && (
                                      <button
                                        type="button"
                                        disabled={isDownloading}
                                        onClick={() => void handleDownloadMedia(att.privateUrl, att.originalName || 'video.mp4', att.id)}
                                        aria-label="Download video"
                                        title={isDownloading ? `${pct}%` : 'Download'}
                                        className="absolute top-2 right-2 w-9 h-9 rounded-full bg-black/80 hover:bg-black/95 border border-[#D4AF37]/70 text-[#F5D76E] flex items-center justify-center cursor-pointer transition-all shadow-lg disabled:opacity-95"
                                      >
                                        {isDownloading ? (
                                          <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                                            <circle cx="18" cy="18" r={r} fill="none" stroke="rgba(212,175,55,0.22)" strokeWidth="2.5" />
                                            <circle
                                              cx="18"
                                              cy="18"
                                              r={r}
                                              fill="none"
                                              stroke="#F5D76E"
                                              strokeWidth="2.5"
                                              strokeLinecap="round"
                                              strokeDasharray={circ}
                                              strokeDashoffset={dashOffset}
                                            />
                                            <text
                                              x="18"
                                              y="21"
                                              textAnchor="middle"
                                              transform="rotate(90 18 18)"
                                              className="fill-[#F5D76E] font-mono text-[8px] font-bold"
                                            >
                                              {pct}%
                                            </text>
                                          </svg>
                                        ) : (
                                          <Download className="w-4 h-4" />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                );
                              })()}
                              {isVoiceLike && (
                                <VoiceMessagePlayer
                                  src={att.privateUrl}
                                  durationSec={att.durationSec}
                                  sizeLabel={fmtSize(att.sizeBytes)}
                                  downloadName={att.originalName}
                                  compact
                                />
                              )}
                              {att.kind === 'FILE' && (
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadMedia(att.privateUrl, att.originalName || 'file', att.id)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-[#D4AF37]/40 bg-black/40 hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  <span className="truncate max-w-[160px]">{att.originalName}</span>
                                  <Download className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                            );
                          })}

                        {!m.deletedAt && reactionEntries.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {reactionEntries.map(([emoji, users]) => {
                              const reactedByMe = users.includes(currentTraderId);
                              return (
                                <button
                                  key={emoji}
                                  type="button"
                                  disabled={!allowReactions}
                                  onClick={() => void handleReactMsg(m.id, emoji)}
                                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono inline-flex items-center gap-1 border cursor-pointer disabled:opacity-60 ${
                                    reactedByMe
                                      ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F5D76E]'
                                      : 'border-[#302719] bg-black/30 text-[#CCC]'
                                  }`}
                                >
                                  <span>{emoji}</span>
                                  <span>{users.length}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {reactMenuMsgId === m.id && !m.deletedAt && (
                          <div className="flex items-center gap-1 p-1 rounded-lg border border-[#D4AF37]/50 bg-[#0D0D0D]">
                            {QUICK_REACTIONS.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => void handleReactMsg(m.id, emoji)}
                                className="w-7 h-7 rounded hover:bg-[#1E1A10] flex items-center justify-center text-sm cursor-pointer"
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-1.5 text-[9px] font-mono text-[#888] pt-0.5">
                          {!m.deletedAt && allowReactions && (
                            <button
                              type="button"
                              onClick={() => setReactMenuMsgId((cur) => (cur === m.id ? null : m.id))}
                              className="hover:text-[#F5D76E] cursor-pointer"
                              title="React"
                            >
                              <Smile className="w-3 h-3" />
                            </button>
                          )}
                          {!m.deletedAt && allowReplies && (
                            <button
                              type="button"
                              onClick={() => setReplyTo(m)}
                              className="hover:text-[#F5D76E] cursor-pointer"
                              title="Reply"
                            >
                              <Reply className="w-3 h-3" />
                            </button>
                          )}
                          {!m.deletedAt && allowForwarding && (
                            <button
                              type="button"
                              onClick={() => setForwardingMsg(m)}
                              className="hover:text-[#F5D76E] cursor-pointer"
                              title="Forward"
                            >
                              <Forward className="w-3 h-3" />
                            </button>
                          )}
                          {!m.deletedAt && isMine && m.content && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMsgId(m.id);
                                setEditingText(m.content);
                              }}
                              className="hover:text-[#F5D76E] cursor-pointer"
                              title="Edit"
                            >
                              <Edit3 className="w-3 h-3" />
                            </button>
                          )}
                          {!m.deletedAt && canManageGroup && activeConv.type === 'GROUP' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handlePinMsg(activeConv.pinnedMessageId === m.id ? null : m.id)
                              }
                              className="hover:text-[#F5D76E] cursor-pointer"
                              title={activeConv.pinnedMessageId === m.id ? 'Unpin' : 'Pin in group'}
                            >
                              <Pin className="w-3 h-3" />
                            </button>
                          )}
                          {canDeleteThis && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteMsg(m.id)}
                              className="hover:text-[#FF4D5A] cursor-pointer"
                              title="Delete for everyone"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                          {m.editedAt && !m.deletedAt && <span>(edited)</span>}
                          <span>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          {isMine && !m.deletedAt && (
                            allRead ? (
                              <span title="Read"><CheckCheck className="w-3.5 h-3.5 text-[#38BDF8]" /></span>
                            ) : anyDelivered ? (
                              <span title="Delivered"><CheckCheck className="w-3.5 h-3.5 text-[#888]" /></span>
                            ) : (
                              <span title="Sent"><Check className="w-3 h-3 text-[#888]" /></span>
                            )
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={endRef} />
              </div>

              {showGroupMembers && activeConv.type === 'GROUP' && (
                <div className="w-64 shrink-0 hidden sm:flex flex-col border-l border-[#302719] bg-[#0D0D0D]">
                  <div className="px-3 py-2.5 border-b border-[#302719] font-mono text-xs font-bold text-[#F5D76E] flex items-center justify-between">
                    <span>Members ({activeConv.members.length})</span>
                    <button type="button" onClick={() => setShowGroupMembers(false)} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
                    {activeConv.members.map((mem) => {
                      const role = roleForMember(activeConv, mem.traderId);
                      return (
                        <div key={mem.traderId} className="p-2 rounded-lg bg-[#050505] border border-[#302719]/60">
                          <div className="flex items-center gap-2">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${presenceDotClass(mem.presence.status)}`} />
                            <span className="text-xs font-medium text-[#F5F5F5] truncate flex-1">{mem.displayName}</span>
                            {role !== 'MEMBER' && (
                              <span
                                className={`text-[9px] font-mono px-1 rounded ${
                                  role === 'OWNER'
                                    ? 'bg-[#D4AF37]/20 text-[#F5D76E]'
                                    : role === 'ADMIN'
                                    ? 'bg-[#38BDF8]/15 text-[#38BDF8]'
                                    : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                                }`}
                              >
                                {role}
                              </span>
                            )}
                          </div>
                          <div className="text-[9px] font-mono text-[#888] mt-0.5">{mem.ahUid} · {fmtLastSeen(mem.presence)}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* @Mention Autocomplete Strip */}
            {mentionCandidates.length > 0 && (
              <div className="px-3 py-1.5 border-t border-[#302719] bg-[#0D0D0D] flex flex-wrap gap-1.5 shrink-0">
                {mentionCandidates.map((cand) => (
                  <button
                    key={cand.traderId}
                    type="button"
                    onClick={() => insertMention(cand)}
                    className="px-2 py-1 rounded-lg border border-[#D4AF37]/40 bg-[#1B170D] hover:bg-[#D4AF37] hover:text-[#050505] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                  >
                    @{cand.displayName}
                  </button>
                ))}
              </div>
            )}

            {/* Pending Attachments / Reply Preview */}
            {(replyTo || pendingAttachments.length > 0 || uploadingVoice) && (
              <div className="px-3 py-1.5 border-t border-[#302719] bg-[#0B0B0B] text-[11px] font-mono space-y-1 shrink-0">
                {uploadingVoice && (
                  <div className="text-[#F5D76E] animate-pulse">Uploading voice note...</div>
                )}
                {replyTo && (
                  <div className="flex items-center justify-between text-[#F5D76E]">
                    <span className="truncate">↩ {replyTo.senderDisplayName}: {replyTo.content.slice(0, 60)}</span>
                    <button type="button" onClick={() => setReplyTo(null)} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {pendingAttachments.map((a) => (
                    <span key={a.id} className="px-2 py-0.5 rounded bg-[#141414] border border-[#D4AF37]/40 text-[#F5D76E] inline-flex items-center gap-1">
                      {a.originalName}
                      <button type="button" onClick={() => setPendingAttachments((p) => p.filter((x) => x.id !== a.id))} className="cursor-pointer"><X className="w-3 h-3" /></button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Message Composer */}
            {!canSendInActiveConv ? (
              <div className="px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-[#302719] bg-[#0D0D0D] text-center text-xs font-mono text-[#A6A6A6] shrink-0">
                {bootstrap?.access.muted && !isAdmin
                  ? 'You are muted by Admin.'
                  : activeConv.hasPaidAccess === false
                  ? activeConv.paidPriceLabel
                    ? `This is a paid group (${activeConv.paidPriceLabel}). Contact Admin to unlock access.`
                    : 'This is a paid group. Contact Admin to unlock access.'
                  : activeConv.locked && myGroupRole !== 'OWNER' && myGroupRole !== 'ADMIN'
                  ? 'This group is currently locked by Admin.'
                  : myGroupRole === 'RESTRICTED'
                  ? 'You are currently restricted from sending messages in this group.'
                  : activeConv.settings?.sendMode === 'ADMINS_ONLY'
                  ? 'Only group admins and the owner can send messages in this group.'
                  : 'Messaging is currently limited to selected members.'}
              </div>
            ) : (
              <form
                onSubmit={(e) => void handleSend(e)}
                className="p-2 sm:p-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] border-t border-[#302719] bg-[#0D0D0D] flex items-center gap-1.5 sm:gap-2 shrink-0"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,video/*,.pdf,audio/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadAttachmentFile(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach image, video, audio or PDF"
                  className="h-9 w-9 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                {allowVoice && (
                  !recording ? (
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => void startVoiceRecord()}
                      title="Record voice note"
                      className="h-9 w-9 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center shrink-0 cursor-pointer"
                    >
                      <Mic className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopVoiceRecord}
                      title="Stop and attach voice note"
                      className="h-9 px-2.5 rounded-lg border border-[#FF4D5A] bg-[#1F0B0D] text-[#FF4D5A] text-[11px] font-mono inline-flex items-center gap-1 shrink-0 cursor-pointer animate-pulse"
                    >
                      <Square className="w-3 h-3 fill-current" /> {formatAudioDuration(recordSec)}
                    </button>
                  )
                )}
                <input
                  ref={composerInputRef}
                  type="text"
                  value={inputText}
                  onChange={(e) => handleComposerChange(e.target.value)}
                  placeholder={activeConv.type === 'GROUP' ? 'Message group (type @ to mention)…' : 'Message…'}
                  className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-[13px] sm:text-xs text-[#F5F5F5] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || uploading}
                  className="h-9 px-3 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-mono text-xs font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </>
        )}
      </div>

      {/* Group Settings Modal */}
      {showGroupSettings && activeConv && activeConv.type === 'GROUP' && (
        <div className="fixed inset-0 z-[115] bg-black/80 flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-2xl max-h-[90dvh] rounded-2xl border border-[#D4AF37]/60 bg-[#0D0D0D] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Settings className="w-4 h-4 text-[#D4AF37] shrink-0" />
                <h3 className="font-display text-sm font-bold text-[#F5D76E] truncate">
                  Group Settings · {activeConv.displayTitle}
                </h3>
              </div>
              <button type="button" onClick={() => setShowGroupSettings(false)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex overflow-x-auto border-b border-[#302719] text-[11px] font-mono shrink-0">
              {(
                [
                  ['info', 'Info & Alerts', true],
                  ['privacy', 'Privacy & Invites', canManageGroup],
                  ['members', `Members (${activeConv.members.length})`, true],
                  ['permissions', 'Permissions', canManageGroup],
                  ['danger', 'Leave / Delete', true],
                ] as const
              )
                .filter(([, , visible]) => visible)
                .map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setGroupSettingsTab(id)}
                    className={`px-3.5 py-2.5 border-b-2 whitespace-nowrap cursor-pointer ${
                      groupSettingsTab === id
                        ? 'border-[#D4AF37] text-[#F5D76E] font-bold bg-[#14110A]'
                        : 'border-transparent text-[#888] hover:text-[#CCC]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {groupSettingsTab === 'info' && (
                <div className="space-y-4">
                  <div className="flex items-center gap-4">
                    {activeConv.displayAvatarUrl ? (
                      <img src={activeConv.displayAvatarUrl} alt={activeConv.displayTitle} className="w-16 h-16 rounded-full object-cover border border-[#D4AF37]" />
                    ) : (
                      <div className="w-16 h-16 rounded-full bg-[#1B170D] border border-[#302719] flex items-center justify-center text-[#F5D76E]">
                        <Users className="w-7 h-7" />
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <div className="font-semibold text-sm text-[#F5F5F5]">{activeConv.displayTitle}</div>
                      <div className="text-[11px] font-mono text-[#A6A6A6]">Your Role: {myGroupRole || 'MEMBER'}</div>
                      {canManageGroup && (
                        <>
                          <input
                            ref={groupAvatarInputRef}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleUploadGroupAvatar(f);
                              e.target.value = '';
                            }}
                          />
                          <button
                            type="button"
                            disabled={savingGroupSettings}
                            onClick={() => groupAvatarInputRef.current?.click()}
                            className="h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#1B170D] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                          >
                            Change Group Photo
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {canManageGroup ? (
                    <div className="space-y-2.5 border-t border-[#302719] pt-3">
                      <div>
                        <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">GROUP NAME</label>
                        <input
                          type="text"
                          value={editGroupTitle}
                          onChange={(e) => setEditGroupTitle(e.target.value)}
                          className="w-full h-9 px-3 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">DESCRIPTION</label>
                        <textarea
                          rows={2}
                          value={editGroupDesc}
                          onChange={(e) => setEditGroupDesc(e.target.value)}
                          placeholder="Group rules or trading desk focus…"
                          className="w-full p-2.5 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={savingGroupSettings}
                        onClick={() =>
                          void handleSaveGroupInfoAndSettings({
                            title: editGroupTitle.trim(),
                            description: editGroupDesc.trim(),
                          })
                        }
                        className="h-8 px-4 rounded-lg bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold cursor-pointer"
                      >
                        Save Info
                      </button>
                    </div>
                  ) : (
                    activeConv.description && (
                      <div className="p-3 rounded-lg border border-[#302719] bg-[#050505] text-xs text-[#CCC]">
                        {activeConv.description}
                      </div>
                    )
                  )}

                  <div className="border-t border-[#302719] pt-3 space-y-2">
                    <div className="text-[10px] font-mono text-[#F5D76E] flex items-center gap-1.5">
                      <Bell className="w-3.5 h-3.5" /> PERSONAL NOTIFICATION MODE
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          ['ALL', 'All Messages'],
                          ['MENTIONS_ONLY', '@Mentions Only'],
                          ['MUTED', 'Mute Group'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => void handleChangeGroupNotifyMode(mode)}
                          className={`h-8 px-2 rounded-lg border text-[11px] font-mono cursor-pointer ${
                            (activeConv.myNotifyMode || 'ALL') === mode
                              ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F5D76E] font-bold'
                              : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {groupSettingsTab === 'privacy' && canManageGroup && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        ['PRIVATE', 'Private (Invite / Admin Only)'],
                        ['PUBLIC', 'Public (Discoverable)'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() =>
                          setEditGroupSettings((prev) => ({ ...prev, privacy: mode }))
                        }
                        className={`p-2.5 rounded-lg border text-left text-[11px] font-mono cursor-pointer ${
                          editGroupSettings.privacy === mode
                            ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E] font-bold'
                            : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <label className="flex items-center justify-between p-3 rounded-lg border border-[#302719] bg-[#050505] cursor-pointer">
                    <div>
                      <div className="font-medium text-[#F5F5F5]">Require Admin Approval to Join</div>
                      <div className="text-[11px] text-[#888]">New joiners wait in the approval queue before reading messages.</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={editGroupSettings.requireApproval}
                      onChange={(e) =>
                        setEditGroupSettings((prev) => ({ ...prev, requireApproval: e.target.checked }))
                      }
                      className="w-4 h-4 accent-[#D4AF37]"
                    />
                  </label>

                  <button
                    type="button"
                    disabled={savingGroupSettings}
                    onClick={() =>
                      void handleSaveGroupInfoAndSettings({
                        privacy: editGroupSettings.privacy,
                        requireApproval: editGroupSettings.requireApproval,
                      })
                    }
                    className="h-8 px-4 rounded-lg bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold cursor-pointer"
                  >
                    Save Privacy Settings
                  </button>

                  <div className="border-t border-[#302719] pt-3 space-y-2">
                    <div className="text-[10px] font-mono text-[#F5D76E] flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5" /> INVITE CODE
                    </div>
                    {activeConv.inviteLink ? (
                      <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg border border-[#302719] bg-[#050505]">
                        <code className="text-xs font-mono text-[#00D68F] flex-1 truncate">{activeConv.inviteLink.code}</code>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(activeConv.inviteLink!.code);
                            showToast('Invite code copied.');
                          }}
                          className="h-7 px-2.5 rounded border border-[#302719] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" /> Copy
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRevokeInviteLink()}
                          className="h-7 px-2.5 rounded border border-[#FF4D5A]/40 text-[11px] font-mono text-[#FF4D5A] cursor-pointer"
                        >
                          Revoke
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleGenerateInviteLink()}
                        className="h-8 px-3 rounded-lg border border-[#D4AF37]/50 bg-[#1B170D] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                      >
                        Generate Invite Code
                      </button>
                    )}
                  </div>

                  <div className="border-t border-[#302719] pt-3 space-y-2">
                    <div className="text-[10px] font-mono text-[#F5D76E]">
                      PENDING JOIN REQUESTS ({activeConv.joinRequests?.length || 0})
                    </div>
                    {(activeConv.joinRequests || []).length === 0 ? (
                      <div className="text-[11px] text-[#888]">No pending requests.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {activeConv.joinRequests!.map((req) => (
                          <div key={req.traderId} className="flex items-center justify-between gap-2 p-2 rounded-lg border border-[#302719] bg-[#050505]">
                            <div>
                              <div className="text-xs font-medium text-[#F5F5F5]">{req.user?.displayName || req.traderId}</div>
                              <div className="text-[10px] font-mono text-[#888]">{req.user?.ahUid || ''}</div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleResolveJoinRequest(req.traderId, 'approve')}
                                className="h-7 px-2.5 rounded bg-[#00D68F] text-[#050505] text-[11px] font-mono font-bold cursor-pointer"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleResolveJoinRequest(req.traderId, 'reject')}
                                className="h-7 px-2.5 rounded border border-[#FF4D5A]/50 text-[#FF4D5A] text-[11px] font-mono cursor-pointer"
                              >
                                Reject
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {groupSettingsTab === 'members' && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    {activeConv.members.map((mem) => {
                      const role = roleForMember(activeConv, mem.traderId);
                      const isSelf = mem.traderId === currentTraderId;
                      return (
                        <div key={mem.traderId} className="p-2.5 rounded-lg border border-[#302719] bg-[#050505] flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className={`w-2 h-2 rounded-full ${presenceDotClass(mem.presence.status)}`} />
                              <span className="font-semibold text-[#F5F5F5] truncate">{mem.displayName}</span>
                              <span
                                className={`text-[9px] font-mono px-1.5 py-0.5 rounded ${
                                  role === 'OWNER'
                                    ? 'bg-[#D4AF37]/20 text-[#F5D76E]'
                                    : role === 'ADMIN'
                                    ? 'bg-[#38BDF8]/15 text-[#38BDF8]'
                                    : role === 'RESTRICTED'
                                    ? 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                                    : 'bg-[#1A1A1A] text-[#A6A6A6]'
                                }`}
                              >
                                {role}
                              </span>
                            </div>
                            <div className="text-[10px] font-mono text-[#888]">{mem.ahUid}</div>
                          </div>

                          {canManageGroup && !isSelf && role !== 'OWNER' && (
                            <div className="flex flex-wrap items-center gap-1">
                              {isOwnerOfGroup && role !== 'ADMIN' && (
                                <button
                                  type="button"
                                  onClick={() => void handleMemberRoleAction(mem.traderId, 'PROMOTE_ADMIN')}
                                  title="Promote to Admin"
                                  className="h-7 px-2 rounded border border-[#38BDF8]/40 text-[#38BDF8] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Shield className="w-3 h-3" /> Make Admin
                                </button>
                              )}
                              {isOwnerOfGroup && role === 'ADMIN' && (
                                <button
                                  type="button"
                                  onClick={() => void handleMemberRoleAction(mem.traderId, 'DEMOTE_ADMIN')}
                                  className="h-7 px-2 rounded border border-[#302719] text-[#A6A6A6] text-[10px] font-mono cursor-pointer"
                                >
                                  Demote
                                </button>
                              )}
                              {isOwnerOfGroup && (
                                <button
                                  type="button"
                                  onClick={() => void handleMemberRoleAction(mem.traderId, 'TRANSFER_OWNERSHIP')}
                                  title="Transfer Ownership"
                                  className="h-7 px-2 rounded border border-[#D4AF37]/40 text-[#F5D76E] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Crown className="w-3 h-3" /> Make Owner
                                </button>
                              )}
                              {role === 'RESTRICTED' ? (
                                <button
                                  type="button"
                                  onClick={() => void handleMemberRoleAction(mem.traderId, 'UNRESTRICT')}
                                  className="h-7 px-2 rounded border border-[#00D68F]/40 text-[#00D68F] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <UserCheck className="w-3 h-3" /> Unrestrict
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void handleMemberRoleAction(mem.traderId, 'RESTRICT')}
                                  className="h-7 px-2 rounded border border-[#F59E0B]/40 text-[#F59E0B] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <ShieldAlert className="w-3 h-3" /> Restrict
                                </button>
                              )}
                              {(isOwnerOfGroup || role !== 'ADMIN') && (
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveOrLeaveMember(mem.traderId)}
                                  className="h-7 px-2 rounded border border-[#FF4D5A]/40 text-[#FF4D5A] text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <UserMinus className="w-3 h-3" /> Remove
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {canManageGroup && (
                    <div className="border-t border-[#302719] pt-3 space-y-2">
                      <div className="text-[10px] font-mono text-[#F5D76E]">ADD MEMBERS</div>
                      <input
                        type="text"
                        value={addMemberFilter}
                        onChange={(e) => setAddMemberFilter(e.target.value)}
                        placeholder="Filter traders by name or UID…"
                        className="w-full h-8 px-3 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                      />
                      <div className="max-h-40 overflow-y-auto space-y-1">
                        {nonMembersForAdd.slice(0, 20).map((u) => (
                          <div key={u.traderId} className="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#050505] border border-[#302719]/60">
                            <span className="truncate">{u.displayName} ({u.ahUid})</span>
                            <button
                              type="button"
                              onClick={() => void handleAddGroupMembers([u.traderId])}
                              className="h-6 px-2 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-mono font-bold cursor-pointer"
                            >
                              Add
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {groupSettingsTab === 'permissions' && canManageGroup && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <div className="text-[10px] font-mono text-[#F5D76E]">WHO CAN SEND MESSAGES</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {(
                        [
                          ['EVERYONE', 'Everyone'],
                          ['ADMINS_ONLY', 'Admins & Owner Only'],
                          ['SELECTED_MEMBERS', 'Selected Members'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setEditGroupSettings((prev) => ({ ...prev, sendMode: mode }))}
                          className={`p-2 rounded-lg border text-[11px] font-mono cursor-pointer ${
                            editGroupSettings.sendMode === mode
                              ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E] font-bold'
                              : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {editGroupSettings.sendMode === 'SELECTED_MEMBERS' && (
                    <div className="p-2.5 rounded-lg border border-[#302719] bg-[#050505] space-y-1.5">
                      <div className="text-[10px] font-mono text-[#A6A6A6]">ALLOWED SENDERS</div>
                      <div className="max-h-36 overflow-y-auto space-y-1">
                        {activeConv.members.map((m) => {
                          const checked = editGroupSettings.allowedSenderIds.includes(m.traderId);
                          return (
                            <label key={m.traderId} className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#141414] cursor-pointer">
                              <span>{m.displayName} ({m.ahUid})</span>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setEditGroupSettings((prev) => ({
                                    ...prev,
                                    allowedSenderIds: e.target.checked
                                      ? [...prev.allowedSenderIds, m.traderId]
                                      : prev.allowedSenderIds.filter((id) => id !== m.traderId),
                                  }))
                                }
                                className="accent-[#D4AF37]"
                              />
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono text-[#F5D76E]">MEMBER MEDIA &amp; ACTION PERMISSIONS</div>
                    {(
                      [
                        ['voiceNotes', 'Allow Voice Notes'],
                        ['images', 'Allow Images'],
                        ['videos', 'Allow Videos'],
                        ['documents', 'Allow PDFs / Documents'],
                        ['links', 'Allow External Links'],
                        ['reactions', 'Allow Reactions'],
                        ['replies', 'Allow Replies'],
                        ['forwarding', 'Allow Forwarding Messages'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="flex items-center justify-between px-3 py-2 rounded-lg border border-[#302719] bg-[#050505] cursor-pointer">
                        <span>{label}</span>
                        <input
                          type="checkbox"
                          checked={editGroupSettings.permissions[key]}
                          onChange={(e) =>
                            setEditGroupSettings((prev) => ({
                              ...prev,
                              permissions: { ...prev.permissions, [key]: e.target.checked },
                            }))
                          }
                          className="w-4 h-4 accent-[#D4AF37]"
                        />
                      </label>
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={savingGroupSettings}
                    onClick={() =>
                      void handleSaveGroupInfoAndSettings({
                        sendMode: editGroupSettings.sendMode,
                        allowedSenderIds: editGroupSettings.allowedSenderIds,
                        permissions: editGroupSettings.permissions,
                      })
                    }
                    className="h-8 px-4 rounded-lg bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold cursor-pointer"
                  >
                    Save Permissions
                  </button>
                </div>
              )}

              {groupSettingsTab === 'danger' && (
                <div className="space-y-3">
                  <div className="p-3 rounded-xl border border-[#302719] bg-[#050505] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-[#F5F5F5]">Leave Group</div>
                      <div className="text-[11px] text-[#888]">You will stop receiving messages from this group.</div>
                    </div>
                    {!confirmLeaveGroup ? (
                      <button
                        type="button"
                        onClick={() => setConfirmLeaveGroup(true)}
                        className="h-8 px-3 rounded-lg border border-[#FF4D5A]/50 text-[#FF4D5A] text-xs font-mono inline-flex items-center gap-1 cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" /> Leave Group
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleRemoveOrLeaveMember(currentTraderId)}
                          className="h-8 px-3 rounded-lg bg-[#FF4D5A] text-white text-xs font-mono font-bold cursor-pointer"
                        >
                          Confirm Leave
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmLeaveGroup(false)}
                          className="h-8 px-2.5 rounded-lg border border-[#302719] text-xs font-mono text-[#A6A6A6] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>

                  {isOwnerOfGroup && (
                    <div className="p-3 rounded-xl border border-[#FF4D5A]/40 bg-[#1B0B0D] flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#FF8A92]">Delete Group Permanently</div>
                        <div className="text-[11px] text-[#CC8888]">Deletes all messages, media, and removes every member.</div>
                      </div>
                      {!confirmDeleteGroup ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteGroup(true)}
                          className="h-8 px-3 rounded-lg bg-[#FF4D5A] text-white text-xs font-mono font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Delete Group
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleDeleteGroup()}
                            className="h-8 px-3 rounded-lg bg-[#FF4D5A] text-white text-xs font-mono font-bold cursor-pointer"
                          >
                            Confirm Permanent Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteGroup(false)}
                            className="h-8 px-2.5 rounded-lg border border-[#302719] text-xs font-mono text-[#A6A6A6] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Discover Public Groups / Join Invite Modal */}
      {showDiscoverModal && (
        <div className="fixed inset-0 z-[115] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[#D4AF37]/60 bg-[#0D0D0D] overflow-hidden flex flex-col max-h-[85dvh]">
            <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[#F5D76E] inline-flex items-center gap-1.5">
                <Compass className="w-4 h-4" /> Discover Groups &amp; Join Invite
              </h3>
              <button type="button" onClick={() => setShowDiscoverModal(false)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-4 space-y-4 overflow-y-auto text-xs">
              <div className="space-y-1.5">
                <div className="text-[10px] font-mono text-[#F5D76E]">JOIN WITH INVITE CODE</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={inviteCodeInput}
                    onChange={(e) => setInviteCodeInput(e.target.value)}
                    placeholder="Paste group invite code…"
                    className="flex-1 h-9 px-3 rounded-lg bg-[#050505] border border-[#302719] font-mono text-xs text-[#F5F5F5]"
                  />
                  <button
                    type="button"
                    disabled={discoverBusy || !inviteCodeInput.trim()}
                    onClick={() => void handleJoinByInvite()}
                    className="h-9 px-3.5 rounded-lg bg-[#D4AF37] text-[#050505] font-mono font-bold cursor-pointer disabled:opacity-50"
                  >
                    Join
                  </button>
                </div>
              </div>

              <div className="border-t border-[#302719] pt-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono text-[#F5D76E]">PUBLIC TRADER GROUPS</span>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={discoverQuery}
                      onChange={(e) => setDiscoverQuery(e.target.value)}
                      placeholder="Filter…"
                      className="h-7 px-2.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
                    />
                    <button
                      type="button"
                      onClick={() => void loadPublicGroupsList(discoverQuery)}
                      className="h-7 px-2.5 rounded border border-[#302719] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
                    >
                      Search
                    </button>
                  </div>
                </div>
                {publicGroups.length === 0 ? (
                  <div className="p-4 text-center text-[#888]">No public groups found.</div>
                ) : (
                  <div className="space-y-2">
                    {publicGroups.map((g) => (
                      <div key={g.id} className="p-3 rounded-xl border border-[#302719] bg-[#050505] flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-[#F5F5F5] truncate">{g.title}</div>
                          {g.description && <div className="text-[11px] text-[#888] truncate">{g.description}</div>}
                          <div className="text-[10px] font-mono text-[#A6A6A6] mt-0.5">
                            {g.memberCount} members {g.requireApproval ? '· Approval Required' : '· Instant Join'}
                          </div>
                        </div>
                        {g.isMember ? (
                          <button
                            type="button"
                            onClick={() => {
                              setShowDiscoverModal(false);
                              handleOpenConversation(g.id);
                            }}
                            className="h-8 px-3 rounded-lg border border-[#00D68F]/40 text-[#00D68F] font-mono text-[11px] cursor-pointer shrink-0"
                          >
                            Open
                          </button>
                        ) : g.hasPendingRequest ? (
                          <span className="text-[10px] font-mono text-[#F5D76E] shrink-0">Pending</span>
                        ) : (
                          <button
                            type="button"
                            disabled={discoverBusy}
                            onClick={() => void handleJoinPublicGroup(g.id)}
                            className="h-8 px-3 rounded-lg bg-[#D4AF37] text-[#050505] font-mono font-bold text-[11px] cursor-pointer shrink-0"
                          >
                            {g.requireApproval ? 'Request' : 'Join'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Forward Message Modal */}
      {forwardingMsg && (
        <div className="fixed inset-0 z-[115] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[#D4AF37]/60 bg-[#0D0D0D] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[#F5D76E] inline-flex items-center gap-1.5">
                <Forward className="w-4 h-4" /> Forward Message
              </h3>
              <button type="button" onClick={() => setForwardingMsg(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-3 max-h-72 overflow-y-auto space-y-1.5">
              {(bootstrap?.conversations || []).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => void handleForwardToConversation(c.id)}
                  className="w-full px-3 py-2 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-left text-xs text-[#F5F5F5] flex items-center justify-between cursor-pointer"
                >
                  <span className="truncate">{c.displayTitle}</span>
                  <span className="text-[10px] font-mono text-[#888]">{c.type}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Create Group Modal */}
      {showCreateGroup && (
        <div className="fixed inset-0 z-[115] bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#D4AF37]/60 bg-[#0D0D0D] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[#F5D76E] inline-flex items-center gap-1.5">
                <UserPlus className="w-4 h-4" /> Create Trader Group
              </h3>
              <button type="button" onClick={() => setShowCreateGroup(false)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <input
                type="text"
                value={groupTitle}
                onChange={(e) => setGroupTitle(e.target.value)}
                placeholder="Group name (e.g. Gold Scalpers)"
                className="w-full h-9 px-3 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
              />
              <input
                type="text"
                value={groupDescription}
                onChange={(e) => setGroupDescription(e.target.value)}
                placeholder="Short description (optional)"
                className="w-full h-9 px-3 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
              />
              <div className="grid grid-cols-2 gap-2">
                {(['PRIVATE', 'PUBLIC'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setGroupPrivacy(mode)}
                    className={`h-8 rounded-lg border font-mono text-[11px] cursor-pointer ${
                      groupPrivacy === mode
                        ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F5D76E] font-bold'
                        : 'border-[#302719] bg-[#050505] text-[#888]'
                    }`}
                  >
                    {mode} GROUP
                  </button>
                ))}
              </div>
              <label className="flex items-center justify-between px-2.5 py-2 rounded-lg border border-[#302719] bg-[#050505] cursor-pointer">
                <span>Require admin approval to join</span>
                <input
                  type="checkbox"
                  checked={groupRequireApproval}
                  onChange={(e) => setGroupRequireApproval(e.target.checked)}
                  className="accent-[#D4AF37]"
                />
              </label>
              <div className="text-[10px] font-mono text-[#A6A6A6]">SELECT INITIAL MEMBERS</div>
              <div className="max-h-40 overflow-y-auto space-y-1 border border-[#302719] rounded-lg p-2 bg-[#050505]">
                {(bootstrap?.users || []).map((u) => {
                  const selected = groupSelectedIds.includes(u.traderId);
                  return (
                    <button
                      key={u.traderId}
                      type="button"
                      onClick={() =>
                        setGroupSelectedIds((prev) =>
                          prev.includes(u.traderId) ? prev.filter((id) => id !== u.traderId) : [...prev, u.traderId]
                        )
                      }
                      className={`w-full flex items-center justify-between px-2 py-1.5 rounded text-xs cursor-pointer ${
                        selected ? 'bg-[#D4AF37]/20 text-[#F5D76E]' : 'text-[#DDD] hover:bg-[#141414]'
                      }`}
                    >
                      <span className="truncate">{u.displayName} ({u.ahUid})</span>
                      {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowCreateGroup(false)} className="h-9 px-3 rounded-lg border border-[#302719] text-xs font-mono text-[#A6A6A6] cursor-pointer">
                  Cancel
                </button>
                <button type="button" onClick={() => void handleCreateGroup()} className="h-9 px-4 rounded-lg bg-[#D4AF37] text-[#050505] text-xs font-mono font-bold cursor-pointer">
                  Create Group
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox */}
      {lightboxMedia && (
        <div
          className="fixed inset-0 z-[125] bg-black/92 flex flex-col items-center justify-center p-4 gap-3"
          onClick={() => setLightboxMedia(null)}
        >
          <div className="flex items-center gap-2 self-end" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => void handleDownloadMedia(lightboxMedia.url, lightboxMedia.name)}
              className="px-3 py-1.5 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Photo</span>
            </button>
            <button
              type="button"
              onClick={() => setLightboxMedia(null)}
              className="p-1.5 rounded-lg border border-[#302719] bg-[#0D0D0D] text-[#F5F5F5] cursor-pointer"
              aria-label="Close preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <img
            src={lightboxMedia.url}
            alt={lightboxMedia.name}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-[92vw] rounded object-contain"
          />
        </div>
      )}

      {/* Status Viewer */}
      {statusModalList && (
        <StatusViewerModal
          statuses={statusModalList}
          isAdmin={isAdmin}
          onClose={() => setStatusModalList(null)}
          onViewed={() => {
            void loadStatusFeed();
            void loadBootstrap();
          }}
          onDeleted={() => {
            void loadStatusFeed();
            void loadBootstrap();
          }}
        />
      )}
    </div>
  );
}
