import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Check,
  CheckCheck,
  Download,
  ImagePlus,
  Mail,
  MessageCircle,
  MessageSquare,
  Send,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { apiFetch, getAuthHeaders } from '../lib/api';
import type {
  SupportAttachment,
  SupportConversation,
  SupportMessage,
  SupportPresenceSnapshot,
} from '../types/support';

const SUPPORT_WHATSAPP_URL =
  'https://wa.me/923487718755?text=Hello%20AH%20TRADING%20Support%2C%20I%20need%20assistance%20with%20my%20account.';
const SUPPORT_EMAIL_URL =
  'mailto:ahsanhayatbhadroo@gmail.com?subject=AH%20TRADING%20Customer%20Support&body=Hello%20AH%20TRADING%20Support%20Team%2C%0A%0AI%20need%20assistance%20with%20my%20account.%0A%0ADetails%3A%0A';

export function ProtectedSupportImage({
  url,
  alt,
  originalName,
}: {
  url: string;
  alt: string;
  originalName: string;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    fetch(url, {
      headers: getAuthHeaders(),
    })
      .then((res) => {
        if (!res.ok) throw new Error('Image access denied');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  if (failed) {
    return (
      <div className="px-2.5 py-1.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[11px] text-[#FF4D5A]">
        Image unavailable
      </div>
    );
  }
  if (!blobUrl) {
    return (
      <div className="w-40 h-24 rounded border border-[#302719] bg-[#141414] animate-pulse flex items-center justify-center text-[10px] text-[#A6A6A6]">
        Loading image...
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <img
        src={blobUrl}
        alt={alt}
        className="max-w-[260px] max-h-[220px] rounded border border-[#302719] object-contain bg-[#050505]"
      />
      <a
        href={blobUrl}
        download={originalName}
        className="inline-flex items-center gap-1 text-[10px] font-mono text-[#F5D76E] hover:underline"
      >
        <Download className="w-3 h-3" />
        <span>{originalName}</span>
      </a>
    </div>
  );
}

function getStatusBanner(conv: SupportConversation | null): {
  label: string;
  cls: string;
} {
  if (!conv) {
    return {
      label: 'AI SUPPORT ACTIVE',
      cls: 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]',
    };
  }
  switch (conv.controller) {
    case 'HUMAN_REQUESTED':
      return {
        label: 'HUMAN SUPPORT REQUESTED · WAITING FOR ADMIN',
        cls: 'border-[#F59E0B]/50 bg-[#F59E0B]/10 text-[#FBBF24]',
      };
    case 'ADMIN_CONTROLLED':
      return {
        label: `ADMIN SUPPORT ACTIVE${conv.assignedAdminName ? ` (${conv.assignedAdminName})` : ''}`,
        cls: 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]',
      };
    case 'AI_RESUMED':
      return {
        label: 'AI SUPPORT RESUMED',
        cls: 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]',
      };
    case 'RESOLVED':
      return {
        label: 'CONVERSATION RESOLVED',
        cls: 'border-[#302719] bg-[#141414] text-[#A6A6A6]',
      };
    default:
      return {
        label: 'AI SUPPORT ACTIVE',
        cls: 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]',
      };
  }
}

export function ChatSupportPanel() {
  const [manualOpen, setManualOpen] = useState(false);
  const [conversation, setConversation] = useState<SupportConversation | null>(null);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [presence, setPresence] = useState<SupportPresenceSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [requestingHuman, setRequestingHuman] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [input, setInput] = useState('');
  const [pendingAttachment, setPendingAttachment] = useState<SupportAttachment | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [typingActor, setTypingActor] = useState<string | null>(null);
  const [error, setError] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadConversation = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{
        conversation: SupportConversation;
        messages: SupportMessage[];
        presence: SupportPresenceSnapshot;
      }>('/api/support/my-conversation');
      setConversation(res.conversation);
      setMessages(res.messages || []);
      setPresence(res.presence);
      void apiFetch('/api/support/my-conversation/read', { method: 'POST' }).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load support conversation.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!manualOpen) return;
    void loadConversation();
  }, [manualOpen, loadConversation]);

  useEffect(() => {
    if (!manualOpen) return;
    const onSupportEvent = (ev: Event) => {
      const custom = ev as CustomEvent<{ type: string; payload: any }>;
      const { type, payload } = custom.detail || {};
      if (!type || !payload) return;
      if (type === 'support:message') {
        const msg = payload as SupportMessage;
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        if (msg.senderRole !== 'USER') {
          void apiFetch('/api/support/my-conversation/read', { method: 'POST' }).catch(() => undefined);
        }
      } else if (type === 'support:conversation-updated') {
        setConversation(payload as SupportConversation);
      } else if (type === 'support:presence') {
        setPresence(payload as SupportPresenceSnapshot);
      } else if (type === 'support:typing') {
        if (payload.typing) {
          setTypingActor(payload.actorName || (payload.actor === 'ADMIN' ? 'Admin Support' : 'AH AI Support'));
        } else {
          setTypingActor(null);
        }
      }
    };
    window.addEventListener('ah:support-event', onSupportEvent);
    return () => window.removeEventListener('ah:support-event', onSupportEvent);
  }, [manualOpen]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, typingActor]);

  useEffect(() => {
    return () => {
      if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    };
  }, [pendingPreviewUrl]);

  const emitTyping = (typing: boolean) => {
    void apiFetch('/api/support/my-conversation/typing', {
      method: 'POST',
      body: JSON.stringify({ typing }),
    }).catch(() => undefined);
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Only PNG, JPG, JPEG, and WEBP images are allowed (max 5 MB).');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Image size must be 5 MB or less.');
      return;
    }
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
      if (!res.ok || !data?.attachment) {
        throw new Error(data?.error || 'Image upload failed.');
      }
      if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
      setPendingPreviewUrl(URL.createObjectURL(file));
      setPendingAttachment(data.attachment as SupportAttachment);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Image upload failed.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const clearAttachment = () => {
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    setPendingPreviewUrl(null);
    setPendingAttachment(null);
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if ((!text && !pendingAttachment) || sending) return;
    setSending(true);
    setError('');
    emitTyping(false);
    try {
      const res = await apiFetch<{
        conversation: SupportConversation;
        userMessage: SupportMessage;
        aiMessage: SupportMessage | null;
      }>('/api/support/my-conversation/messages', {
        method: 'POST',
        body: JSON.stringify({
          text,
          attachment: pendingAttachment || undefined,
        }),
      });
      setInput('');
      clearAttachment();
      if (res.conversation) setConversation(res.conversation);
      setMessages((prev) => {
        const next = [...prev];
        if (res.userMessage && !next.some((m) => m.id === res.userMessage.id)) next.push(res.userMessage);
        if (res.aiMessage && !next.some((m) => m.id === res.aiMessage!.id)) next.push(res.aiMessage);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleRequestHuman = async () => {
    if (requestingHuman) return;
    setRequestingHuman(true);
    setError('');
    try {
      const res = await apiFetch<{
        conversation: SupportConversation;
        messages: SupportMessage[];
        presence: SupportPresenceSnapshot;
      }>('/api/support/my-conversation/request-human', {
        method: 'POST',
        body: JSON.stringify({ reason: input.trim() || 'Requested live administrator support.' }),
      });
      setConversation(res.conversation);
      if (res.messages) setMessages(res.messages);
      if (res.presence) setPresence(res.presence);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to request human support.');
    } finally {
      setRequestingHuman(false);
    }
  };

  const banner = getStatusBanner(conversation);

  return (
    <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-[#D4AF37]" />
          <div>
            <h2 className="font-display text-sm font-semibold text-[#F5D76E]">Chat Support</h2>
            <p className="text-xs text-[#A6A6A6]">
              Reach AH TRADING via WhatsApp, Email, or real-time Hybrid AI + Admin Manual Chat Support
            </p>
          </div>
        </div>
        <span
          className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${
            presence?.adminOnline
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
          }`}
        >
          {presence?.adminOnline ? `ADMIN ONLINE (${presence.adminCount})` : 'AI SUPPORT 24/7 ONLINE'}
        </span>
      </div>

      {/* Three official support options */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <a
          href={SUPPORT_WHATSAPP_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="p-3.5 rounded-lg border border-[#00D68F]/40 bg-[#050505] hover:bg-[#00D68F]/10 transition-colors flex flex-col gap-1.5"
        >
          <div className="flex items-center gap-2 text-[#00D68F]">
            <MessageCircle className="w-4 h-4 shrink-0" />
            <span className="text-xs font-mono font-bold">CHAT ON WHATSAPP</span>
          </div>
          <div className="text-xs font-mono text-[#F5F5F5]">03487718755</div>
          <div className="text-[11px] text-[#A6A6A6]">Opens direct WhatsApp chat with pre-filled message</div>
        </a>

        <a
          href={SUPPORT_EMAIL_URL}
          className="p-3.5 rounded-lg border border-[#D4AF37]/40 bg-[#050505] hover:bg-[#D4AF37]/10 transition-colors flex flex-col gap-1.5"
        >
          <div className="flex items-center gap-2 text-[#F5D76E]">
            <Mail className="w-4 h-4 shrink-0" />
            <span className="text-xs font-mono font-bold">CHAT ON EMAIL</span>
          </div>
          <div className="text-[11px] font-mono text-[#F5F5F5] break-all">ahsanhayatbhadroo@gmail.com</div>
          <div className="text-[11px] text-[#A6A6A6]">Subject: AH TRADING Customer Support</div>
        </a>

        <button
          type="button"
          onClick={() => setManualOpen((v) => !v)}
          className={`p-3.5 rounded-lg border text-left transition-colors cursor-pointer flex flex-col gap-1.5 ${
            manualOpen
              ? 'border-[#D4AF37] bg-[#D4AF37]/15'
              : 'border-[#302719] bg-[#050505] hover:border-[#D4AF37]'
          }`}
        >
          <div className="flex items-center gap-2 text-[#F5D76E]">
            <Bot className="w-4 h-4 shrink-0" />
            <span className="text-xs font-mono font-bold">MANUAL CHAT SUPPORT</span>
          </div>
          <div className="text-xs text-[#F5F5F5]">Live AI + Human Admin</div>
          <div className="text-[11px] text-[#A6A6A6]">
            {manualOpen ? 'Hide in-app support chat' : 'Open real-time chat with image sharing'}
          </div>
        </button>
      </div>

      {/* Expandable in-app Hybrid Support Chat */}
      {manualOpen && (
        <div className="border border-[#302719] rounded-lg bg-[#050505] overflow-hidden flex flex-col">
          {/* Status Banner */}
          <div className="px-3 py-2 border-b border-[#302719] bg-[#0D0D0D] flex flex-wrap items-center justify-between gap-2">
            <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${banner.cls}`}>
              {banner.label}
            </span>
            <button
              type="button"
              disabled={
                requestingHuman ||
                conversation?.controller === 'ADMIN_CONTROLLED' ||
                conversation?.controller === 'HUMAN_REQUESTED'
              }
              onClick={handleRequestHuman}
              className="h-7 px-2.5 rounded border border-[#D4AF37]/60 bg-[#D4AF37]/10 hover:bg-[#D4AF37]/20 text-[10px] font-mono font-bold text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>
                {conversation?.controller === 'ADMIN_CONTROLLED'
                  ? 'ADMIN JOINED'
                  : conversation?.controller === 'HUMAN_REQUESTED'
                  ? 'HUMAN REQUESTED'
                  : requestingHuman
                  ? 'REQUESTING...'
                  : 'REQUEST HUMAN SUPPORT'}
              </span>
            </button>
          </div>

          {error && (
            <div className="px-3 py-2 bg-[#FF4D5A]/10 border-b border-[#FF4D5A]/30 text-xs text-[#FF4D5A] flex items-center justify-between gap-2">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Message History */}
          <div className="h-80 overflow-y-auto p-3 space-y-3">
            {loading && messages.length === 0 ? (
              <div className="text-xs text-[#A6A6A6] font-mono py-8 text-center">Loading conversation history...</div>
            ) : (
              messages.map((m) => {
                const isUser = m.senderRole === 'USER';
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
                  <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[85%] rounded-lg px-3 py-2 border space-y-1.5 ${
                        isUser
                          ? 'bg-[#D4AF37]/15 border-[#D4AF37]/50 text-[#F5F5F5]'
                          : m.senderRole === 'ADMIN'
                          ? 'bg-[#141414] border-[#00D68F]/50 text-[#F5F5F5]'
                          : 'bg-[#0D0D0D] border-[#302719] text-[#F5F5F5]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-[10px] font-mono">
                        {m.senderRole === 'AI' && <Bot className="w-3 h-3 text-[#00D68F]" />}
                        {m.senderRole === 'ADMIN' && <ShieldCheck className="w-3 h-3 text-[#F5D76E]" />}
                        <span className="font-bold text-[#F5D76E]">{m.senderName}</span>
                        {m.senderRole === 'AI' && m.aiMode === 'LOCAL_FALLBACK' && (
                          <span className="px-1 rounded bg-[#F59E0B]/15 text-[#FBBF24]">LOCAL GUIDE</span>
                        )}
                      </div>
                      {m.text && <div className="text-xs whitespace-pre-wrap leading-relaxed">{m.text}</div>}
                      {m.attachment && (
                        <ProtectedSupportImage
                          url={m.attachment.url}
                          alt={m.attachment.originalName}
                          originalName={m.attachment.originalName}
                        />
                      )}
                      <div className="flex items-center justify-end gap-1 text-[9px] font-mono text-[#A6A6A6]">
                        <span>{new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        {isUser &&
                          (m.readByAdminAt ? (
                            <CheckCheck className="w-3 h-3 text-[#00D68F]" />
                          ) : (
                            <Check className="w-3 h-3 text-[#A6A6A6]" />
                          ))}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            {typingActor && (
              <div className="text-[11px] font-mono text-[#A6A6A6] italic px-1">{typingActor} is typing...</div>
            )}
            <div ref={scrollEndRef} />
          </div>

          {/* Pending Image Preview */}
          {pendingAttachment && pendingPreviewUrl && (
            <div className="px-3 py-2 border-t border-[#302719] bg-[#0D0D0D] flex items-center gap-3">
              <img
                src={pendingPreviewUrl}
                alt="preview"
                className="w-14 h-14 object-cover rounded border border-[#D4AF37]/50"
              />
              <div className="min-w-0 flex-1 text-xs">
                <div className="text-[#F5F5F5] truncate">{pendingAttachment.originalName}</div>
                <div className="text-[10px] font-mono text-[#A6A6A6]">
                  {(pendingAttachment.sizeBytes / 1024).toFixed(1)} KB · Ready to send
                </div>
              </div>
              <button
                type="button"
                onClick={clearAttachment}
                className="p-1 rounded border border-[#302719] hover:border-[#FF4D5A] text-[#FF4D5A] cursor-pointer"
                title="Remove image"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Composer */}
          <form onSubmit={handleSend} className="p-2.5 border-t border-[#302719] bg-[#0D0D0D] flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => void handleFileSelected(e.target.files?.[0])}
            />
            <button
              type="button"
              disabled={uploading || sending}
              onClick={() => fileInputRef.current?.click()}
              className="h-9 w-9 shrink-0 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer disabled:opacity-50"
              title="Attach image (PNG/JPG/WEBP, max 5MB)"
            >
              <ImagePlus className="w-4 h-4" />
            </button>
            <input
              type="text"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                emitTyping(true);
                if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                typingTimerRef.current = setTimeout(() => emitTyping(false), 1800);
              }}
              placeholder="Write your message in English, Urdu, or Roman Urdu..."
              className="flex-1 h-9 px-3 rounded border border-[#302719] bg-[#050505] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
            />
            <button
              type="submit"
              disabled={sending || uploading || (!input.trim() && !pendingAttachment)}
              className="h-9 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{sending ? '...' : 'SEND'}</span>
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
