import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  Crown,
  Download,
  Edit3,
  FileText,
  Film,
  Image as ImageIcon,
  Lock,
  Mic,
  Paperclip,
  PowerOff,
  RefreshCw,
  Reply,
  Send,
  Shield,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, getSessionToken } from '../lib/api';
import {
  extensionForAudioMime,
  finalizeRecordedVoiceBlob,
  formatAudioDuration,
  selectSupportedAudioMime,
} from '../lib/voiceRecorder';
import VoiceMessagePlayer from './VoiceMessagePlayer';
import type {
  RuntimeTerminalAccessPolicy,
  VipChatAttachment,
  VipChatSenderRole,
  VipGroupMessageRecord,
} from '../types/admin';

interface VipGroupOnlineMember {
  ahUid: string;
  displayName: string;
  role: VipChatSenderRole;
  online: boolean;
  lastSeenAt: string;
}

interface VipGroupPayload {
  access: {
    ahUid: string;
    membershipTier: 'FREE' | 'PAID' | 'VIP';
    accountLocked: boolean;
    accountSuspended: boolean;
    isTeamMember: boolean;
    vipChatAllowed: boolean;
    aiAccessAllowed: boolean;
    role: VipChatSenderRole;
    blockReason: string | null;
    effectiveStatus: string;
  };
  config: {
    enabled: boolean;
    aiEnabled: boolean;
    groupChatEnabled: boolean;
    maxFileSizeMb: number;
    globalMode: 'FREE' | 'PAID' | 'DISABLED';
    welcomeMessage: string;
    systemNotice: string;
    priceUsd: number;
    updatedAt: string;
  };
  messages: VipGroupMessageRecord[];
  onlineMembers: VipGroupOnlineMember[];
}

interface PendingUpload {
  id: string;
  file: File;
  name: string;
  kind: 'PHOTO' | 'VIDEO' | 'VOICE' | 'FILE';
  progress: number;
  status: 'UPLOADING' | 'DONE' | 'FAILED';
  error?: string;
  attachment?: VipChatAttachment;
  durationSec?: number;
}

interface VipChatViewProps {
  symbol: string;
  timeframe: string;
  userAhUid?: string;
  userDisplayName?: string;
  isAdmin: boolean;
  runtimePolicy: RuntimeTerminalAccessPolicy | null;
  onRefreshPolicy: () => Promise<void> | void;
  onOpenProfile?: () => void;
}

const QUICK_REACTIONS = ['👍', '🔥', '🚀', '💎', '❤️'];

function roleBadgeMeta(role: VipChatSenderRole): { label: string; cls: string } {
  if (role === 'ADMIN') {
    return { label: 'ADMIN', cls: 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F5D76E]' };
  }
  if (role === 'TEAM') {
    return { label: 'TEAM', cls: 'border-[#38BDF8]/60 bg-[#0C2230] text-[#38BDF8]' };
  }
  if (role === 'AI') {
    return { label: 'AH AI', cls: 'border-purple-400/60 bg-purple-950/50 text-purple-200' };
  }
  return { label: 'VIP', cls: 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]' };
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function fmtTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function VipChatView({
  symbol,
  timeframe,
  userAhUid,
  isAdmin,
  runtimePolicy,
}: VipChatViewProps) {
  const [payload, setPayload] = useState<VipGroupPayload | null>(null);
  const [messages, setMessages] = useState<VipGroupMessageRecord[]>([]);
  const [onlineMembers, setOnlineMembers] = useState<VipGroupOnlineMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [aiTyping, setAiTyping] = useState(false);
  const [input, setInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [showMembers, setShowMembers] = useState(false);
  const [replyTo, setReplyTo] = useState<VipGroupMessageRecord | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [askAiNext, setAskAiNext] = useState(false);
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [statusByUid, setStatusByUid] = useState<Record<string, { text: string; viewedByMe: boolean }>>({});
  const [presenceByUid, setPresenceByUid] = useState<Record<string, { status: 'ONLINE' | 'AWAY' | 'OFFLINE'; lastSeenAt: string }>>({});

  // Voice recording state (real MediaRecorder with wall-clock timing & WebM duration patching)
  const [recording, setRecording] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const [voicePreview, setVoicePreview] = useState<{
    blob: Blob;
    url: string;
    mimeType: string;
    extension: string;
    durationSec: number;
  } | null>(null);
  const [finalizingVoice, setFinalizingVoice] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordStreamRef = useRef<MediaStream | null>(null);
  const recordStartMsRef = useRef<number>(0);
  const previewUrlRef = useRef<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const prevMsgCountRef = useRef<number>(0);
  const [unreadBelowCount, setUnreadBelowCount] = useState(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const loadGroup = useCallback(async () => {
    setErrorMsg('');
    try {
      const data = await apiFetch<VipGroupPayload>('/api/vip-chat/group');
      setPayload(data);
      setMessages(data.messages || []);
      setOnlineMembers(data.onlineMembers || []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load VIP Group Chat.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadVipStatusesAndPresence = useCallback(async () => {
    try {
      const [sRes, pRes] = await Promise.all([
        apiFetch<{
          myStatuses: Array<{ ownerAhUid: string; text: string; mediaType: string }>;
          unviewedGroups: Array<{ ownerAhUid: string; statuses: Array<{ text: string; mediaType: string }> }>;
          viewedGroups: Array<{ ownerAhUid: string; statuses: Array<{ text: string; mediaType: string }> }>;
        }>('/api/status/feed'),
        apiFetch<{ active: Array<{ ahUid: string; status: 'ONLINE' | 'AWAY' | 'OFFLINE'; lastSeenAt: string }> }>('/api/presence'),
      ]);
      const nextSt: Record<string, { text: string; viewedByMe: boolean }> = {};
      if (sRes.myStatuses?.length) {
        const last = sRes.myStatuses[sRes.myStatuses.length - 1];
        nextSt[last.ownerAhUid] = { text: last.text || `${last.mediaType} status`, viewedByMe: true };
      }
      for (const g of sRes.unviewedGroups || []) {
        const last = g.statuses[g.statuses.length - 1];
        if (last) nextSt[g.ownerAhUid] = { text: last.text || `${last.mediaType} status`, viewedByMe: false };
      }
      for (const g of sRes.viewedGroups || []) {
        const last = g.statuses[g.statuses.length - 1];
        if (last) nextSt[g.ownerAhUid] = { text: last.text || `${last.mediaType} status`, viewedByMe: true };
      }
      setStatusByUid(nextSt);
      const nextPr: Record<string, { status: 'ONLINE' | 'AWAY' | 'OFFLINE'; lastSeenAt: string }> = {};
      for (const a of pRes.active || []) {
        if (a.ahUid) nextPr[a.ahUid] = { status: a.status, lastSeenAt: a.lastSeenAt };
      }
      setPresenceByUid(nextPr);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadGroup();
    void loadVipStatusesAndPresence();
  }, [loadGroup, loadVipStatusesAndPresence, runtimePolicy?.vipChatConfig?.updatedAt]);

  // Real-time WebSocket subscription with idempotent handlers + auto-reconnect
  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getSessionToken();
      const wsUrl = `${proto}//${window.location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;
      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onmessage = (evt) => {
          try {
            const parsed = JSON.parse(String(evt.data || '{}')) as { type?: string; payload?: unknown };
            if (parsed.type === 'vipchat:group-message' && parsed.payload) {
              const incoming = parsed.payload as VipGroupMessageRecord;
              setMessages((prev) =>
                prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
              );
            } else if (
              (parsed.type === 'vipchat:group-updated' || parsed.type === 'vipchat:group-deleted') &&
              parsed.payload
            ) {
              const updated = parsed.payload as VipGroupMessageRecord;
              setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
            } else if (parsed.type === 'vipchat:ai-typing' && parsed.payload) {
              setAiTyping(Boolean((parsed.payload as { typing?: boolean }).typing));
            } else if (parsed.type === 'vipchat:presence' && parsed.payload) {
              const list = (parsed.payload as { onlineMembers?: VipGroupOnlineMember[] }).onlineMembers;
              if (Array.isArray(list)) setOnlineMembers(list);
            } else if (parsed.type === 'vipchat:config-updated') {
              void loadGroup();
            } else if (parsed.type === 'presence:update' && parsed.payload) {
              const p = parsed.payload as { ahUid?: string; status?: 'ONLINE' | 'AWAY' | 'OFFLINE'; lastSeenAt?: string };
              if (p.ahUid && p.status) {
                setPresenceByUid((prev) => ({
                  ...prev,
                  [p.ahUid!]: { status: p.status!, lastSeenAt: p.lastSeenAt || '' },
                }));
              }
            } else if (parsed.type === 'status:changed') {
              void loadVipStatusesAndPresence();
            }
          } catch {
            // ignore non-JSON WS frames
          }
        };

        ws.onclose = () => {
          if (!closed) {
            reconnectTimer = setTimeout(connect, 3000);
          }
        };
      } catch {
        if (!closed) reconnectTimer = setTimeout(connect, 4000);
      }
    };

    connect();

    // Presence heartbeat every 30s
    const hb = setInterval(() => {
      if (payload?.access?.vipChatAllowed) {
        void apiFetch('/api/vip-chat/group/presence', { method: 'POST' }).catch(() => {});
      }
    }, 30_000);

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(hb);
      wsRef.current?.close();
    };
  }, [loadGroup, loadVipStatusesAndPresence, payload?.access?.vipChatAllowed]);

  useEffect(() => {
    const added = messages.length - prevMsgCountRef.current;
    const isInitialLoad = prevMsgCountRef.current === 0 && messages.length > 0;
    prevMsgCountRef.current = messages.length;
    if (isInitialLoad || isNearBottomRef.current) {
      endRef.current?.scrollIntoView({ behavior: isInitialLoad ? 'auto' : 'smooth' });
      setUnreadBelowCount(0);
    } else if (added > 0) {
      setUnreadBelowCount((c) => c + added);
    }
  }, [messages.length, aiTyping]);

  const handleMessagesScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 96;
    isNearBottomRef.current = nearBottom;
    if (nearBottom && unreadBelowCount > 0) {
      setUnreadBelowCount(0);
    }
  };

  const jumpToLatestMessages = () => {
    isNearBottomRef.current = true;
    setUnreadBelowCount(0);
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  // Keep latest preview URL in ref and revoke only on unmount / explicit replacement
  useEffect(() => {
    previewUrlRef.current = voicePreview?.url || null;
  }, [voicePreview?.url]);

  // Cleanup recorder & preview URL strictly on component unmount (never on preview state change!)
  useEffect(() => {
    return () => {
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try { recorderRef.current.stop(); } catch { /* ignore */ }
      }
      recordStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  const access = payload?.access;
  const config = payload?.config;
  const isAllowed = Boolean(isAdmin || access?.vipChatAllowed);
  const aiEnabled = Boolean(config?.aiEnabled);
  const canAskAi = aiEnabled && Boolean(isAdmin || access?.aiAccessAllowed);
  const myAhUid = access?.ahUid || userAhUid || '';

  const uploadSingleFile = useCallback((file: File, existingId?: string, durationSec?: number) => {
    const id = existingId || `up_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const kind: PendingUpload['kind'] = file.type.startsWith('image/')
      ? 'PHOTO'
      : file.type.startsWith('video/')
      ? 'VIDEO'
      : file.type.startsWith('audio/')
      ? 'VOICE'
      : 'FILE';

    setUploads((prev) => {
      const nextItem: PendingUpload = {
        id,
        file,
        name: file.name,
        kind,
        progress: 0,
        status: 'UPLOADING',
        durationSec,
      };
      return prev.some((u) => u.id === id)
        ? prev.map((u) => (u.id === id ? nextItem : u))
        : [...prev, nextItem];
    });

    const form = new FormData();
    form.append('file', file);
    if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
      form.append('durationSec', String(Math.max(1, Math.round(durationSec))));
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/vip-chat/group/upload');
    const token = getSessionToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, progress: pct } : u)));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as { attachment: VipChatAttachment };
          setUploads((prev) =>
            prev.map((u) =>
              u.id === id ? { ...u, progress: 100, status: 'DONE', attachment: parsed.attachment } : u
            )
          );
        } catch {
          setUploads((prev) =>
            prev.map((u) => (u.id === id ? { ...u, status: 'FAILED', error: 'Invalid server response' } : u))
          );
        }
      } else {
        let msg = `Upload failed (${xhr.status})`;
        try {
          const p = JSON.parse(xhr.responseText) as { error?: string };
          if (p.error) msg = p.error;
        } catch {
          // ignore
        }
        setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, status: 'FAILED', error: msg } : u)));
      }
    };

    xhr.onerror = () => {
      setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, status: 'FAILED', error: 'Network error' } : u)));
    };

    xhr.send(form);
  }, []);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    for (const f of files.slice(0, 4)) {
      uploadSingleFile(f);
    }
    e.target.value = '';
  };

  // Real browser microphone recording (MediaRecorder) with accurate wall-clock & decoded duration
  const startRecording = async () => {
    setErrorMsg('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMsg('Microphone recording is not supported in this browser.');
      return;
    }
    try {
      if (voicePreview?.url) {
        URL.revokeObjectURL(voicePreview.url);
        setVoicePreview(null);
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordStreamRef.current = stream;
      const { mimeType } = selectSupportedAudioMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recordChunksRef.current = [];
      recordStartMsRef.current = performance.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordChunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        setErrorMsg('Voice recording error occurred. Please check your microphone and try again.');
        setRecording(false);
        stream.getTracks().forEach((t) => t.stop());
      };

      recorder.onstop = () => {
        const elapsedSec = Math.max(0, (performance.now() - recordStartMsRef.current) / 1000);
        const capturedMime = recorder.mimeType || mimeType || 'audio/webm';
        const capturedChunks = [...recordChunksRef.current];
        recordChunksRef.current = [];
        stream.getTracks().forEach((t) => t.stop());
        recordStreamRef.current = null;
        recorderRef.current = null;

        setFinalizingVoice(true);
        void finalizeRecordedVoiceBlob(capturedChunks, capturedMime, elapsedSec)
          .then((result) => {
            const url = URL.createObjectURL(result.blob);
            setVoicePreview({
              blob: result.blob,
              url,
              mimeType: result.mimeType,
              extension: result.extension,
              durationSec: result.durationSec,
            });
            setRecordSec(result.durationSec);
          })
          .catch((err) => {
            setErrorMsg(err instanceof Error ? err.message : 'Failed to process voice recording.');
            setRecordSec(0);
          })
          .finally(() => {
            setFinalizingVoice(false);
          });
      };

      // Use 200ms timeslice so chunks flush continuously and short recordings are never empty
      recorder.start(200);
      recorderRef.current = recorder;
      setRecordSec(0);
      setRecording(true);
      recordTimerRef.current = setInterval(() => {
        const secs = Math.floor((performance.now() - recordStartMsRef.current) / 1000);
        setRecordSec(secs);
      }, 250);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Microphone permission denied.');
    }
  };

  const stopRecording = () => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    setRecording(false);
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.requestData();
      } catch {
        // ignore if unsupported in state
      }
      rec.stop();
    }
  };

  const cancelVoicePreview = () => {
    if (voicePreview?.url) URL.revokeObjectURL(voicePreview.url);
    setVoicePreview(null);
    setRecordSec(0);
  };

  const attachVoicePreview = () => {
    if (!voicePreview) return;
    if (voicePreview.blob.size === 0) {
      setErrorMsg('Cannot attach an empty voice recording. Please record again.');
      cancelVoicePreview();
      return;
    }
    const cleanMime = voicePreview.mimeType || voicePreview.blob.type.split(';')[0] || 'audio/webm';
    const ext = voicePreview.extension || extensionForAudioMime(cleanMime);
    const file = new File([voicePreview.blob], `voice-${Date.now()}.${ext}`, {
      type: cleanMime,
    });
    uploadSingleFile(file, undefined, Math.max(1, Math.round(voicePreview.durationSec)));
    cancelVoicePreview();
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const readyAttachments = uploads.filter((u) => u.status === 'DONE' && u.attachment).map((u) => u.attachment!.id);
    const hasUploading = uploads.some((u) => u.status === 'UPLOADING');
    const content = input.trim();
    if ((!content && readyAttachments.length === 0) || sending || hasUploading || !isAllowed) return;

    setSending(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; message: VipGroupMessageRecord }>('/api/vip-chat/group/message', {
        method: 'POST',
        body: JSON.stringify({
          clientMsgId: `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          content,
          attachmentIds: readyAttachments,
          replyToId: replyTo?.id || null,
          symbol,
          timeframe,
          askAi: canAskAi && askAiNext,
        }),
      });
      if (res.message) {
        setMessages((prev) =>
          prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
        );
      }
      setInput('');
      setReplyTo(null);
      setAskAiNext(false);
      setUploads((prev) => prev.filter((u) => u.status === 'FAILED'));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    const clean = editDraft.trim();
    if (!clean) return;
    try {
      const res = await apiFetch<{ ok: boolean; message: VipGroupMessageRecord }>(
        `/api/vip-chat/group/message/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify({ content: clean }) }
      );
      setMessages((prev) => prev.map((m) => (m.id === id ? res.message : m)));
      setEditingId(null);
      setEditDraft('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to edit message.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await apiFetch<{ ok: boolean; message: VipGroupMessageRecord }>(
        `/api/vip-chat/group/message/${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
      setMessages((prev) => prev.map((m) => (m.id === id ? res.message : m)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete message.');
    }
  };

  const handleReact = async (id: string, emoji: string) => {
    try {
      const res = await apiFetch<{ ok: boolean; message: VipGroupMessageRecord }>(
        `/api/vip-chat/group/message/${encodeURIComponent(id)}/react`,
        { method: 'POST', body: JSON.stringify({ emoji }) }
      );
      setMessages((prev) => prev.map((m) => (m.id === id ? res.message : m)));
    } catch {
      // ignore reaction failures
    }
  };

  const authMediaUrl = (url: string, download = false) => {
    if (!download) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}download=1`;
  };

  if (loading && !payload) {
    return (
      <div className="p-8 text-center font-mono text-xs text-[#A6A6A6]">
        <RefreshCw className="w-5 h-5 text-[#D4AF37] animate-spin mx-auto mb-2" />
        Connecting to VIP Group Chat…
      </div>
    );
  }

  if (!isAllowed) {
    return (
      <div className="p-6 max-w-xl mx-auto mt-10 rounded-xl border border-[#FF4D5A]/45 bg-[#0D0D0D] text-center space-y-3">
        <div className="w-12 h-12 rounded-full border border-[#FF4D5A]/50 bg-[#1F0B0D] flex items-center justify-center mx-auto">
          {access?.accountLocked ? (
            <Lock className="w-5 h-5 text-[#FF4D5A]" />
          ) : (
            <ShieldAlert className="w-5 h-5 text-[#FF4D5A]" />
          )}
        </div>
        <h2 className="font-display text-lg font-bold text-[#F5F5F5]">
          {access?.accountSuspended
            ? 'ACCOUNT SUSPENDED'
            : access?.accountLocked
            ? 'ACCOUNT LOCKED'
            : 'VIP GROUP CHAT RESTRICTED'}
        </h2>
        <p className="text-xs text-[#A6A6A6]">
          {access?.blockReason || 'Authorization from an AH TRADING administrator is required to enter VIP Group Chat.'}
        </p>
        <div className="font-mono text-[11px] text-[#F5D76E]">UID: {myAhUid || '—'}</div>
      </div>
    );
  }

  const onlineCount = onlineMembers.filter((m) => m.online).length;

  return (
    <div className="flex flex-col flex-1 min-h-0 h-full max-w-[1440px] mx-auto w-full p-1 sm:p-3 gap-1 sm:gap-2 overflow-hidden">
      {/* Compact Header */}
      <div className="rounded-lg border border-[#D4AF37]/45 bg-[#0D0D0D] px-2 py-1 sm:px-3.5 sm:py-2 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 min-w-0">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          <Crown className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#D4AF37] shrink-0" />
          <h1 className="font-display text-xs sm:text-base font-bold text-[#F5D76E] truncate">
            VIP CHAT
            <span className="hidden sm:inline"> GROUP</span>
          </h1>
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono text-[9px] sm:text-[10px] font-semibold shrink-0 ${
              aiEnabled
                ? 'border-purple-400/50 bg-purple-950/40 text-purple-200'
                : 'border-[#302719] bg-[#141414] text-[#888888]'
            }`}
          >
            {aiEnabled ? <Bot className="w-2.5 h-2.5 sm:w-3 sm:h-3" /> : <PowerOff className="w-2.5 h-2.5 sm:w-3 sm:h-3" />}
            <span className="hidden sm:inline">{aiEnabled ? 'AI ACTIVE' : 'AI DISABLED BY ADMIN'}</span>
            <span className="sm:hidden">{aiEnabled ? 'AI' : 'OFF'}</span>
          </span>
          <span className="font-mono text-[10px] text-[#00D68F] inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
            <span className="w-1.5 h-1.5 rounded-full bg-[#00D68F]" />
            <span>{onlineCount}</span>
            <span className="hidden sm:inline">online</span>
          </span>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 font-mono text-[11px] shrink-0">
          <button
            type="button"
            onClick={() => setShowMembers((v) => !v)}
            className="h-7 px-1.5 sm:px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
            title="Participants"
          >
            <Users className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span className="hidden sm:inline">Members ({onlineMembers.length})</span>
            <span className="sm:hidden text-[10px]">{onlineMembers.length}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadGroup()}
            className="h-7 w-7 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer"
            title="Refresh messages"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {config?.systemNotice && !/Powered by your active AI provider/i.test(config.systemNotice) && (
        <div className="rounded border border-[#D4AF37]/35 bg-[#1A1710]/60 px-2 py-1 sm:px-3 sm:py-1.5 text-[10px] sm:text-[11px] leading-tight text-[#F5D76E] truncate">
          {config.systemNotice}
        </div>
      )}

      {errorMsg && (
        <div className="rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] px-3 py-2 text-xs text-[#FF4D5A] flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            {errorMsg}
          </span>
          <button type="button" onClick={() => setErrorMsg('')} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main chat + optional online members sidebar */}
      <div className="flex-1 min-h-0 flex gap-1.5 sm:gap-3">
        <div className="relative flex-1 min-w-0 flex flex-col rounded-lg border border-[#302719] bg-[#050505] overflow-hidden">
          <div
            ref={scrollContainerRef}
            onScroll={handleMessagesScroll}
            className="flex-1 overflow-y-auto px-1.5 py-2 sm:p-4 space-y-1.5 sm:space-y-3"
          >
            {messages.length === 0 && (
              <div className="text-center py-12 space-y-2 text-xs text-[#8E8E8E]">
                <Crown className="w-8 h-8 text-[#D4AF37]/40 mx-auto" />
                <div>{config?.welcomeMessage || 'Welcome to AH TRADING VIP Group Chat.'}</div>
                <div className="font-mono text-[10px]">
                  {aiEnabled
                    ? 'Tip: Tag @AI or click Ask AI to bring AH AI Assistant into the conversation.'
                    : 'Human group chat is active (AH AI Assistant is currently disabled by Admin).'}
                </div>
              </div>
            )}

            {messages.map((m) => {
              const isMine = m.senderAhUid === myAhUid;
              const badge = roleBadgeMeta(m.senderRole);
              const isAi = m.senderRole === 'AI';
              const canEdit = !m.deletedAt && (isMine || isAdmin) && !isAi;
              const canDelete = !m.deletedAt && (isMine || isAdmin);

              return (
                <div
                  key={m.id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[94%] sm:max-w-[75%] rounded-lg border px-2 py-1 sm:px-3 sm:py-2 space-y-0.5 sm:space-y-1.5 ${
                      isAi
                        ? 'border-purple-400/45 bg-purple-950/25'
                        : m.senderRole === 'ADMIN'
                        ? 'border-[#D4AF37]/60 bg-[#1A1710]/70'
                        : isMine
                        ? 'border-[#00D68F]/40 bg-[#0B1C16]/70'
                        : 'border-[#302719] bg-[#0D0D0D]'
                    }`}
                  >
                    {/* Sender metadata */}
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                      {isAi ? (
                        <Bot className="w-3 h-3 text-purple-300" />
                      ) : m.senderRole === 'ADMIN' ? (
                        <Shield className="w-3 h-3 text-[#F5D76E]" />
                      ) : (
                        <User className="w-3 h-3 text-[#A6A6A6]" />
                      )}
                      <span className="font-semibold text-[#F5F5F5]">{m.senderDisplayName}</span>
                      <span className={`px-1.5 py-[1px] rounded border text-[9px] font-bold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="text-[#777777]">{m.senderAhUid}</span>
                      <span className="text-[#666666]">
                        {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      {m.editedAt && <span className="text-[#888888] italic">(edited)</span>}
                    </div>

                    {/* Reply quote */}
                    {m.replyToPreview && (
                      <div className="rounded border-l-2 border-[#D4AF37] bg-[#050505]/70 px-2 py-1 text-[10px] text-[#A6A6A6] truncate">
                        ↩ {m.replyToPreview}
                      </div>
                    )}

                    {/* Message body or inline editor */}
                    {editingId === m.id ? (
                      <div className="space-y-1.5">
                        <textarea
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          rows={2}
                          className="w-full rounded border border-[#D4AF37] bg-[#050505] p-1.5 text-xs text-[#F5F5F5] focus:outline-none"
                        />
                        <div className="flex items-center gap-1.5 text-[10px] font-mono">
                          <button
                            type="button"
                            onClick={() => void handleSaveEdit(m.id)}
                            className="px-2 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer inline-flex items-center gap-1"
                          >
                            <Check className="w-3 h-3" /> Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="px-2 py-0.5 rounded border border-[#302719] text-[#A6A6A6] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      m.content && (
                        <div
                          className={`text-xs whitespace-pre-wrap break-words leading-relaxed ${
                            m.deletedAt ? 'italic text-[#777777]' : m.error ? 'text-[#FF8A93]' : 'text-[#F0F0F0]'
                          }`}
                        >
                          {m.content}
                        </div>
                      )
                    )}

                    {/* Attachments (Private Authenticated Media) */}
                    {m.attachments?.length > 0 && (
                      <div className="space-y-2 pt-1">
                        {m.attachments.map((att) => (
                          <div key={att.id} className="rounded border border-[#302719] bg-[#050505] p-1.5">
                            {att.kind === 'PHOTO' && (
                              <div className="space-y-1">
                                <img
                                  src={authMediaUrl(att.privateUrl)}
                                  alt={att.originalName}
                                  onClick={() => setLightboxUrl(authMediaUrl(att.privateUrl))}
                                  className="max-h-64 rounded object-contain cursor-zoom-in"
                                />
                                <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
                                  <span className="truncate">{att.originalName} ({fmtSize(att.sizeBytes)})</span>
                                  <a
                                    href={authMediaUrl(att.privateUrl, true)}
                                    download={att.originalName}
                                    className="text-[#F5D76E] hover:underline inline-flex items-center gap-1"
                                  >
                                    <Download className="w-3 h-3" /> Download
                                  </a>
                                </div>
                              </div>
                            )}
                            {att.kind === 'VIDEO' && (
                              <div className="space-y-1">
                                <video
                                  controls
                                  preload="metadata"
                                  src={authMediaUrl(att.privateUrl)}
                                  className="max-h-64 w-full rounded bg-black"
                                />
                                <div className="text-[10px] font-mono text-[#A6A6A6] flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1 truncate">
                                    <Film className="w-3 h-3 text-[#D4AF37]" /> {att.originalName} ({fmtSize(att.sizeBytes)})
                                  </span>
                                  <a
                                    href={authMediaUrl(att.privateUrl, true)}
                                    download={att.originalName}
                                    className="text-[#F5D76E] hover:underline inline-flex items-center gap-1 shrink-0"
                                  >
                                    <Download className="w-3 h-3" /> Download
                                  </a>
                                </div>
                              </div>
                            )}
                            {att.kind === 'VOICE' && (
                              <VoiceMessagePlayer
                                src={authMediaUrl(att.privateUrl)}
                                durationSec={att.durationSec}
                                sizeLabel={fmtSize(att.sizeBytes)}
                                downloadName={att.originalName}
                              />
                            )}
                            {att.kind === 'FILE' && (
                              <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                                <span className="inline-flex items-center gap-1.5 text-[#F5F5F5] truncate">
                                  <FileText className="w-4 h-4 text-[#D4AF37] shrink-0" />
                                  {att.originalName} ({fmtSize(att.sizeBytes)})
                                </span>
                                <a
                                  href={authMediaUrl(att.privateUrl, true)}
                                  download={att.originalName}
                                  className="px-2 py-0.5 rounded border border-[#D4AF37]/50 text-[#F5D76E] text-[10px] shrink-0 inline-flex items-center gap-1"
                                >
                                  <Download className="w-3 h-3" /> File
                                </a>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Reactions & Actions */}
                    {!m.deletedAt && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#302719]/40">
                        <div className="flex flex-wrap items-center gap-1">
                          {Object.entries(m.reactions || {}).map(([emoji, uids]) => (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => void handleReact(m.id, emoji)}
                              className={`px-1.5 py-[1px] rounded border text-[10px] cursor-pointer ${
                                uids.includes(myAhUid)
                                  ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F5D76E]'
                                  : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                              }`}
                            >
                              {emoji} {uids.length}
                            </button>
                          ))}
                          {QUICK_REACTIONS.slice(0, 3).map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() => void handleReact(m.id, em)}
                              className="opacity-40 hover:opacity-100 text-[11px] cursor-pointer px-0.5"
                              title={`React ${em}`}
                            >
                              {em}
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] text-[#8E8E8E]">
                          <button
                            type="button"
                            onClick={() => setReplyTo(m)}
                            className="hover:text-[#F5D76E] inline-flex items-center gap-0.5 cursor-pointer"
                            title="Reply"
                          >
                            <Reply className="w-3 h-3" />
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(m.id);
                                setEditDraft(m.content);
                              }}
                              className="hover:text-[#F5D76E] cursor-pointer"
                              title="Edit"
                            >
                              <Edit3 className="w-3 h-3" />
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => void handleDelete(m.id)}
                              className="hover:text-[#FF4D5A] cursor-pointer"
                              title={isAdmin && !isMine ? 'Moderate/Delete' : 'Delete'}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {aiTyping && aiEnabled && (
              <div className="flex items-center gap-2 text-xs font-mono text-purple-300 px-2">
                <Bot className="w-4 h-4 animate-pulse" />
                AH AI Assistant is analyzing the group context…
              </div>
            )}
            <div ref={endRef} />
          </div>

          {unreadBelowCount > 0 && (
            <button
              type="button"
              onClick={jumpToLatestMessages}
              className="absolute bottom-20 right-4 z-20 px-3 py-1.5 rounded-full bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-mono font-bold shadow-lg cursor-pointer"
            >
              ↓ {unreadBelowCount} new message{unreadBelowCount === 1 ? '' : 's'}
            </button>
          )}

          {/* Pending uploads & voice preview */}
          {(uploads.length > 0 || voicePreview || replyTo) && (
            <div className="border-t border-[#302719] bg-[#0B0B0B] px-2 py-1.5 sm:px-3 sm:py-2 space-y-2 text-[11px] font-mono">
              {replyTo && (
                <div className="flex items-center justify-between gap-2 text-[#F5D76E]">
                  <span className="truncate">
                    ↩ Replying to <strong>{replyTo.senderDisplayName}</strong>: {replyTo.content.slice(0, 80)}
                  </span>
                  <button type="button" onClick={() => setReplyTo(null)} className="cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {finalizingVoice && (
                <div className="flex items-center gap-2 rounded border border-[#D4AF37]/40 bg-[#1A1710]/40 p-2 text-[10px] text-[#F5D76E]">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Processing voice recording &amp; calculating duration…</span>
                </div>
              )}

              {voicePreview && (
                <div className="flex flex-wrap items-center gap-2 rounded border border-[#D4AF37]/50 bg-[#1A1710]/60 p-2">
                  <div className="flex-1 min-w-0">
                    <VoiceMessagePlayer
                      src={voicePreview.url}
                      durationSec={voicePreview.durationSec}
                      sizeLabel={fmtSize(voicePreview.blob.size)}
                      compact
                    />
                  </div>
                  <button
                    type="button"
                    onClick={attachVoicePreview}
                    className="px-2.5 py-1.5 rounded bg-[#D4AF37] text-[#050505] font-bold text-[10px] cursor-pointer"
                  >
                    Attach Voice ({formatAudioDuration(voicePreview.durationSec)})
                  </button>
                  <button
                    type="button"
                    onClick={cancelVoicePreview}
                    className="px-2 py-1.5 rounded border border-[#FF4D5A]/50 text-[#FF4D5A] text-[10px] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {uploads.map((u) => (
                <div key={u.id} className="flex items-center justify-between gap-2 rounded border border-[#302719] bg-[#050505] px-2 py-1">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {u.kind === 'PHOTO' ? (
                      <ImageIcon className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                    ) : u.kind === 'VIDEO' ? (
                      <Film className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                    ) : u.kind === 'VOICE' ? (
                      <Mic className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                    )}
                    <span className="truncate text-[#F5F5F5]">{u.name}</span>
                    {u.status === 'UPLOADING' && (
                      <div className="w-24 h-1.5 rounded bg-[#1F1F1F] overflow-hidden">
                        <div className="h-full bg-[#D4AF37]" style={{ width: `${u.progress}%` }} />
                      </div>
                    )}
                    {u.status === 'DONE' && (
                      <span className="text-[#00D68F] text-[10px]">
                        Ready{u.kind === 'VOICE' && (u.attachment?.durationSec || u.durationSec) ? ` (${formatAudioDuration(u.attachment?.durationSec || u.durationSec)})` : ''}
                      </span>
                    )}
                    {u.status === 'FAILED' && <span className="text-[#FF4D5A] text-[10px] truncate">{u.error}</span>}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {u.status === 'FAILED' && (
                      <button
                        type="button"
                        onClick={() => uploadSingleFile(u.file, u.id, u.durationSec)}
                        className="px-1.5 py-0.5 rounded border border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer"
                      >
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setUploads((prev) => prev.filter((x) => x.id !== u.id))}
                      className="text-[#888888] hover:text-[#FF4D5A] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Composer */}
          <form onSubmit={(e) => void handleSend(e)} className="border-t border-[#302719] bg-[#0D0D0D] p-1.5 sm:p-2.5 flex items-center gap-1.5 sm:gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,video/mp4,video/webm,video/quicktime,audio/*,.pdf,.txt,.csv"
              onChange={handleFilePick}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={`Attach photo, video, audio or PDF (max ${config?.maxFileSizeMb ?? 25} MB)`}
              className="h-8 w-8 sm:h-9 sm:w-9 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center shrink-0 cursor-pointer"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            {!recording ? (
              <button
                type="button"
                onClick={() => void startRecording()}
                title="Record voice message"
                className="h-8 w-8 sm:h-9 sm:w-9 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Mic className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                title="Stop recording"
                className="h-8 sm:h-9 px-2 sm:px-2.5 rounded border border-[#FF4D5A] bg-[#1F0B0D] text-[#FF4D5A] font-mono text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer animate-pulse"
              >
                <Square className="w-3 h-3 fill-current" />
                {fmtTimer(recordSec)}
              </button>
            )}

            {canAskAi && (
              <button
                type="button"
                onClick={() => setAskAiNext((v) => !v)}
                title="Direct this message to AH AI Assistant"
                className={`h-8 sm:h-9 px-2 sm:px-2.5 rounded border font-mono text-[10px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer ${
                  askAiNext
                    ? 'border-purple-400 bg-purple-900/50 text-purple-100'
                    : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-purple-200'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Ask AI</span>
              </button>
            )}

            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                aiEnabled
                  ? 'Message VIP (@AI)…'
                  : 'Message VIP…'
              }
              className="flex-1 min-w-0 h-9 px-2.5 sm:px-3 rounded border border-[#302719] bg-[#050505] focus:border-[#D4AF37] text-[13px] sm:text-xs text-[#F5F5F5] focus:outline-none"
            />

            <button
              type="submit"
              disabled={sending || finalizingVoice || uploads.some((u) => u.status === 'UPLOADING')}
              className="h-9 px-2.5 sm:px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-mono text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </div>

        {/* Online Members Drawer (sidebar on desktop, overlay sheet on mobile) */}
        {showMembers && (
          <div className="fixed inset-x-2 bottom-[calc(56px+env(safe-area-inset-bottom))] max-h-[58vh] z-[75] md:static md:inset-auto md:max-h-none md:z-auto w-auto md:w-60 shrink-0 flex flex-col rounded-lg border border-[#D4AF37]/50 md:border-[#302719] bg-[#0D0D0D] shadow-2xl md:shadow-none overflow-hidden">
            <div className="px-3 py-2 border-b border-[#302719] font-mono text-xs font-bold text-[#F5D76E] flex items-center justify-between">
              <span>Participants ({onlineMembers.length})</span>
              <button type="button" onClick={() => setShowMembers(false)} className="cursor-pointer p-0.5">
                <X className="w-3.5 h-3.5 text-[#A6A6A6]" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {onlineMembers.map((mem) => {
                const badge = roleBadgeMeta(mem.role);
                const livePr = presenceByUid[mem.ahUid];
                const effStatus = livePr?.status || (mem.online ? 'ONLINE' : 'OFFLINE');
                const dotCls =
                  effStatus === 'ONLINE'
                    ? 'bg-[#00D68F]'
                    : effStatus === 'AWAY'
                    ? 'bg-[#F5D76E]'
                    : 'bg-[#555555]';
                const statusRow = statusByUid[mem.ahUid];
                return (
                  <div key={mem.ahUid} className="rounded border border-[#302719]/60 bg-[#050505] px-2 py-1.5 text-[11px] font-mono">
                    <div className="flex items-center justify-between gap-1">
                      <span className="inline-flex items-center gap-1.5 truncate text-[#F5F5F5]">
                        <span className={`w-2 h-2 rounded-full ${dotCls}`} title={effStatus} />
                        {mem.displayName}
                      </span>
                      <span className={`px-1 rounded border text-[8px] font-bold ${badge.cls}`}>{badge.label}</span>
                    </div>
                    <div className="text-[9px] text-[#777777] mt-0.5">
                      {mem.ahUid} · {effStatus === 'ONLINE' ? 'Online' : effStatus === 'AWAY' ? 'Away' : mem.lastSeenAt ? `Last seen ${new Date(mem.lastSeenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Offline'}
                    </div>
                    {statusRow && (
                      <div className={`text-[9px] truncate mt-0.5 ${statusRow.viewedByMe ? 'text-[#888]' : 'text-[#00D68F]'}`}>
                        {statusRow.text}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Photo Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <img src={lightboxUrl} alt="VIP media preview" className="max-h-[90vh] max-w-[92vw] rounded object-contain" />
        </div>
      )}
    </div>
  );
}
