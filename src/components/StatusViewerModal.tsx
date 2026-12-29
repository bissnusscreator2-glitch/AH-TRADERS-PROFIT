import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Globe, Lock, Shield, Trash2, Users, X } from 'lucide-react';
import { apiFetch } from '../lib/api';

export interface StatusViewerItem {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  viewedAt: string;
}

export interface ClientUserStatus {
  id: string;
  ownerId: string;
  ownerAhUid: string;
  ownerDisplayName: string;
  ownerAvatarUrl: string;
  mediaType: 'TEXT' | 'IMAGE' | 'VIDEO';
  text: string;
  bgColor: string;
  mediaMimeType?: string | null;
  mediaSizeBytes?: number | null;
  mediaUrl?: string | null;
  privacyMode?: 'EVERYONE' | 'ONLY_SELECTED' | 'HIDE_FROM';
  allowedUserIds?: string[];
  hiddenUserIds?: string[];
  viewCount?: number;
  viewers?: StatusViewerItem[];
  viewedByMe: boolean;
  isMine: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

interface StatusViewerModalProps {
  statuses: ClientUserStatus[];
  initialIndex?: number;
  isAdmin?: boolean;
  onClose: () => void;
  onViewed?: (statusId: string) => void;
  onDeleted?: (statusId: string) => void;
}

function fmtRelativeTime(iso: string): string {
  const diff = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString();
}

export default function StatusViewerModal({
  statuses,
  initialIndex = 0,
  isAdmin = false,
  onClose,
  onViewed,
  onDeleted,
}: StatusViewerModalProps) {
  const [idx, setIdx] = useState(Math.min(initialIndex, Math.max(0, statuses.length - 1)));
  const [progress, setProgress] = useState(0);
  const [showViewers, setShowViewers] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const current = statuses[idx];

  useEffect(() => {
    setProgress(0);
    setShowViewers(false);
    if (!current) return;
    if (!current.isMine) {
      void apiFetch(`/api/status/${encodeURIComponent(current.id)}/view`, { method: 'POST' })
        .then(() => onViewed?.(current.id))
        .catch(() => {});
    }
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!current || showViewers || current.mediaType === 'VIDEO') return;
    const durationMs = 5500;
    const stepMs = 100;
    const timer = setInterval(() => {
      setProgress((p) => {
        const next = p + (stepMs / durationMs) * 100;
        if (next >= 100) {
          if (idx < statuses.length - 1) setIdx((i) => i + 1);
          else onClose();
          return 0;
        }
        return next;
      });
    }, stepMs);
    return () => clearInterval(timer);
  }, [current, idx, statuses.length, showViewers, onClose]);

  if (!current) return null;

  const canDelete = current.isMine || isAdmin;

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await apiFetch(`/api/status/${encodeURIComponent(current.id)}`, { method: 'DELETE' });
      onDeleted?.(current.id);
      if (statuses.length <= 1) onClose();
      else setIdx((i) => Math.max(0, i - 1));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] bg-black/95 flex flex-col items-center justify-center select-none">
      {/* Top Progress Bars + Author Header */}
      <div className="absolute top-0 left-0 right-0 z-20 p-3 sm:p-4 bg-gradient-to-b from-black/85 to-transparent space-y-2.5">
        <div className="flex gap-1 max-w-xl mx-auto">
          {statuses.map((s, i) => (
            <div key={s.id} className="h-1 flex-1 rounded-full bg-white/25 overflow-hidden">
              <div
                className="h-full bg-[#D4AF37] transition-all duration-100"
                style={{ width: i < idx ? '100%' : i === idx ? `${progress}%` : '0%' }}
              />
            </div>
          ))}
        </div>

        <div className="max-w-xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {current.ownerAvatarUrl ? (
              <img
                src={current.ownerAvatarUrl}
                alt={current.ownerDisplayName}
                className="w-9 h-9 rounded-full object-cover border border-[#D4AF37]"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-[#1F1A0F] border border-[#D4AF37] flex items-center justify-center text-xs font-bold text-[#F5D76E]">
                {current.ownerDisplayName.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-white truncate">
                <span className="truncate">{current.ownerDisplayName}</span>
                {current.privacyMode === 'ONLY_SELECTED' && <Lock className="w-3 h-3 text-[#F5D76E]" />}
                {current.privacyMode === 'HIDE_FROM' && <Users className="w-3 h-3 text-[#F5D76E]" />}
                {current.privacyMode === 'EVERYONE' && <Globe className="w-3 h-3 text-[#00D68F]" />}
              </div>
              <div className="text-[11px] font-mono text-white/70">
                {current.ownerAhUid} · {fmtRelativeTime(current.createdAt)}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {canDelete && (
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDelete()}
                title={isAdmin && !current.isMine ? 'Moderate/Delete status' : 'Delete status'}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-[#FF4D5A]/30 text-white hover:text-[#FF4D5A] flex items-center justify-center cursor-pointer"
              >
                {isAdmin && !current.isMine ? <Shield className="w-4 h-4" /> : <Trash2 className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close status viewer"
              className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Canvas */}
      <div
        className="w-full h-full max-w-xl mx-auto flex items-center justify-center px-4 py-20"
        style={current.mediaType === 'TEXT' ? { backgroundColor: current.bgColor } : undefined}
      >
        {current.mediaType === 'TEXT' && (
          <p className="text-center text-2xl sm:text-3xl font-semibold text-white whitespace-pre-wrap break-words leading-snug">
            {current.text}
          </p>
        )}
        {current.mediaType === 'IMAGE' && current.mediaUrl && (
          <div className="flex flex-col items-center gap-3 w-full max-h-full">
            <img
              src={current.mediaUrl}
              alt={current.text || 'Status image'}
              className="max-h-[70vh] w-auto max-w-full rounded-xl object-contain"
            />
            {current.text && (
              <p className="text-sm text-white text-center bg-black/60 px-4 py-2 rounded-lg max-w-md">
                {current.text}
              </p>
            )}
          </div>
        )}
        {current.mediaType === 'VIDEO' && current.mediaUrl && (
          <div className="flex flex-col items-center gap-3 w-full">
            <video
              src={current.mediaUrl}
              controls
              autoPlay
              playsInline
              onEnded={() => {
                if (idx < statuses.length - 1) setIdx((i) => i + 1);
                else onClose();
              }}
              className="max-h-[70vh] w-full rounded-xl bg-black"
            />
            {current.text && (
              <p className="text-sm text-white text-center bg-black/60 px-4 py-2 rounded-lg max-w-md">
                {current.text}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Prev / Next Navigation Buttons */}
      {idx > 0 && (
        <button
          type="button"
          onClick={() => setIdx((i) => Math.max(0, i - 1))}
          aria-label="Previous status"
          className="absolute left-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-black/80 border border-white/20 text-white flex items-center justify-center cursor-pointer"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
      )}
      {idx < statuses.length - 1 && (
        <button
          type="button"
          onClick={() => setIdx((i) => Math.min(statuses.length - 1, i + 1))}
          aria-label="Next status"
          className="absolute right-3 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 hover:bg-black/80 border border-white/20 text-white flex items-center justify-center cursor-pointer"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      )}

      {/* Owner View Counter & Viewers Sheet */}
      {(current.isMine || isAdmin) && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20">
          <button
            type="button"
            onClick={() => setShowViewers((v) => !v)}
            className="px-4 py-2 rounded-full bg-black/75 border border-[#D4AF37]/60 text-[#F5D76E] text-xs font-mono inline-flex items-center gap-2 cursor-pointer"
          >
            <Eye className="w-4 h-4" />
            <span>{current.viewCount ?? 0} view{(current.viewCount ?? 0) === 1 ? '' : 's'}</span>
          </button>
        </div>
      )}

      {showViewers && (current.isMine || isAdmin) && (
        <div
          className="fixed inset-x-0 bottom-0 z-30 bg-[#0D0D0D] border-t border-[#D4AF37]/50 rounded-t-2xl max-h-[55vh] flex flex-col max-w-xl mx-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between">
            <span className="font-mono text-xs font-bold text-[#F5D76E]">
              Viewed by ({current.viewers?.length ?? 0})
            </span>
            <button type="button" onClick={() => setShowViewers(false)} className="text-[#A6A6A6] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {!current.viewers || current.viewers.length === 0 ? (
              <div className="text-center py-6 text-xs text-[#888]">No views recorded yet.</div>
            ) : (
              current.viewers.map((v) => (
                <div key={v.traderId} className="flex items-center gap-2.5 p-2 rounded-lg bg-[#050505] border border-[#302719]/60">
                  {v.avatarUrl ? (
                    <img src={v.avatarUrl} alt={v.displayName} className="w-8 h-8 rounded-full object-cover" />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-[#1A1710] border border-[#D4AF37]/40 flex items-center justify-center text-xs text-[#F5D76E]">
                      {v.displayName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-[#F5F5F5] truncate">{v.displayName}</div>
                    <div className="text-[10px] font-mono text-[#888]">{v.ahUid}</div>
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6]">{fmtRelativeTime(v.viewedAt)}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
