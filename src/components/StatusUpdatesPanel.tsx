import React, { useRef, useState } from 'react';
import { Check, Edit3, Eye, Film, Globe, ImagePlus, Lock, Plus, Send, Trash2, Users, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import StatusViewerModal, { type ClientUserStatus } from './StatusViewerModal';

export interface StatusGroup {
  ownerId: string;
  ownerAhUid: string;
  ownerDisplayName: string;
  ownerAvatarUrl: string;
  latestAt: string;
  statuses: ClientUserStatus[];
  hasUnviewed: boolean;
}

export interface SimpleDirectoryUser {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
}

interface StatusUpdatesPanelProps {
  myProfile: { traderId: string; ahUid: string; displayName: string; avatarUrl: string };
  bgPresets: string[];
  myStatuses: ClientUserStatus[];
  unviewedGroups: StatusGroup[];
  viewedGroups: StatusGroup[];
  directoryUsers: SimpleDirectoryUser[];
  isAdmin?: boolean;
  onRefresh: () => Promise<void> | void;
}

const QUICK_EMOJIS = ['🚀', '📈', '💰', '🔥', '💎', '✅', '🎯', '⚡', '👑', '🙏'];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function fmtAgo(iso: string): string {
  const diff = Math.max(0, Date.now() - Date.parse(iso));
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

export default function StatusUpdatesPanel({
  myProfile,
  bgPresets,
  myStatuses,
  unviewedGroups,
  viewedGroups,
  directoryUsers,
  isAdmin = false,
  onRefresh,
}: StatusUpdatesPanelProps) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingStatus, setEditingStatus] = useState<ClientUserStatus | null>(null);
  const [text, setText] = useState('');
  const [bgColor, setBgColor] = useState(bgPresets[0] || '#1A160B');
  const [privacyMode, setPrivacyMode] = useState<'EVERYONE' | 'ONLY_SELECTED' | 'HIDE_FROM'>('EVERYONE');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaPreview, setMediaPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [viewerList, setViewerList] = useState<ClientUserStatus[] | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);

  const resetComposer = () => {
    setComposerOpen(false);
    setEditingStatus(null);
    setText('');
    setBgColor(bgPresets[0] || '#1A160B');
    setPrivacyMode('EVERYONE');
    setSelectedIds([]);
    setMediaFile(null);
    if (mediaPreview) URL.revokeObjectURL(mediaPreview);
    setMediaPreview(null);
    setErrorMsg('');
  };

  const openEdit = (s: ClientUserStatus) => {
    setEditingStatus(s);
    setText(s.text || '');
    setBgColor(s.bgColor || bgPresets[0] || '#1A160B');
    setPrivacyMode(s.privacyMode || 'EVERYONE');
    setSelectedIds(
      s.privacyMode === 'ONLY_SELECTED'
        ? s.allowedUserIds || []
        : s.privacyMode === 'HIDE_FROM'
        ? s.hiddenUserIds || []
        : []
    );
    setMediaFile(null);
    setComposerOpen(true);
  };

  const handlePickMedia = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setErrorMsg('');
    const isVideo = f.type.startsWith('video/');
    const maxBytes = isVideo ? 15 * 1024 * 1024 : 6 * 1024 * 1024;
    if (f.size > maxBytes) {
      setErrorMsg(isVideo ? 'Video must be 15 MB or smaller.' : 'Image must be 6 MB or smaller.');
      return;
    }
    if (mediaPreview) URL.revokeObjectURL(mediaPreview);
    setMediaFile(f);
    setMediaPreview(URL.createObjectURL(f));
    e.target.value = '';
  };

  const handleSave = async () => {
    setErrorMsg('');
    if (!editingStatus && !text.trim() && !mediaFile) {
      setErrorMsg('Write a status message or upload an image/video.');
      return;
    }
    setSaving(true);
    try {
      if (editingStatus) {
        await apiFetch(`/api/status/${encodeURIComponent(editingStatus.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            text: text.trim().slice(0, 250),
            bgColor,
            privacyMode,
            allowedUserIds: privacyMode === 'ONLY_SELECTED' ? selectedIds : [],
            hiddenUserIds: privacyMode === 'HIDE_FROM' ? selectedIds : [],
          }),
        });
      } else {
        const mediaBase64 = mediaFile ? await fileToBase64(mediaFile) : undefined;
        await apiFetch('/api/status', {
          method: 'POST',
          body: JSON.stringify({
            text: text.trim().slice(0, 250),
            bgColor,
            mediaBase64,
            privacyMode,
            allowedUserIds: privacyMode === 'ONLY_SELECTED' ? selectedIds : [],
            hiddenUserIds: privacyMode === 'HIDE_FROM' ? selectedIds : [],
          }),
        });
      }
      resetComposer();
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save status.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (statusId: string) => {
    try {
      await apiFetch(`/api/status/${encodeURIComponent(statusId)}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete status.');
    }
  };

  const toggleUserSelection = (traderId: string) => {
    setSelectedIds((prev) =>
      prev.includes(traderId) ? prev.filter((id) => id !== traderId) : [...prev, traderId]
    );
  };

  return (
    <div className="p-3 space-y-4 overflow-y-auto h-full">
      {/* My Status */}
      <div className="rounded-xl border border-[#302719] bg-[#0B0B0B] p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => (myStatuses.length > 0 ? setViewerList(myStatuses) : setComposerOpen(true))}
            className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
          >
            <div className="relative shrink-0">
              <div
                className={`p-[2px] rounded-full ${
                  myStatuses.length > 0 ? 'ring-2 ring-[#D4AF37]' : 'ring-1 ring-[#302719]'
                }`}
              >
                {myProfile.avatarUrl ? (
                  <img
                    src={myProfile.avatarUrl}
                    alt={myProfile.displayName}
                    className="w-11 h-11 rounded-full object-cover"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-[#1A1710] flex items-center justify-center font-bold text-[#F5D76E]">
                    {myProfile.displayName.slice(0, 1).toUpperCase()}
                  </div>
                )}
              </div>
              {myStatuses.length === 0 && (
                <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[#D4AF37] text-[#050505] flex items-center justify-center">
                  <Plus className="w-3 h-3" />
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#F5F5F5]">My Status</div>
              <div className="text-[10px] font-mono text-[#A6A6A6] truncate">
                {myStatuses.length > 0
                  ? `${myStatuses.length} active · ${myStatuses.reduce((sum, s) => sum + (s.viewCount || 0), 0)} views · Tap to view`
                  : 'Tap to publish a 24h status update'}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setComposerOpen(true)}
            className="h-8 px-2.5 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-mono font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> New
          </button>
        </div>

        {/* Manage Own Active Statuses */}
        {myStatuses.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-[#302719]/60">
            {myStatuses.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2 text-[11px] bg-[#050505] border border-[#302719]/60 rounded-lg px-2.5 py-1.5">
                <button
                  type="button"
                  onClick={() => setViewerList([s])}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <span className="truncate text-[#F5F5F5]">
                    {s.mediaType === 'IMAGE' ? '📷 ' : s.mediaType === 'VIDEO' ? '🎬 ' : ''}
                    {s.text || `${s.mediaType} status`}
                  </span>
                </button>
                <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] text-[#A6A6A6]">
                  <span className="inline-flex items-center gap-0.5 text-[#F5D76E]">
                    <Eye className="w-3 h-3" /> {s.viewCount ?? 0}
                  </span>
                  <button
                    type="button"
                    onClick={() => openEdit(s)}
                    className="p-1 hover:text-[#F5D76E] cursor-pointer"
                    title="Edit status"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(s.id)}
                    className="p-1 hover:text-[#FF4D5A] cursor-pointer"
                    title="Delete status"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent / Unviewed Updates */}
      <div className="space-y-2">
        <div className="text-[10px] font-mono font-bold tracking-wider text-[#F5D76E] px-1">
          RECENT UPDATES ({unviewedGroups.length})
        </div>
        {unviewedGroups.length === 0 ? (
          <div className="text-[11px] text-[#777] px-2 py-2">No new status updates right now.</div>
        ) : (
          <div className="space-y-1.5">
            {unviewedGroups.map((g) => (
              <button
                key={g.ownerId}
                type="button"
                onClick={() => setViewerList(g.statuses)}
                className="w-full flex items-center gap-3 p-2 rounded-xl hover:bg-[#141414] border border-transparent hover:border-[#302719] text-left cursor-pointer"
              >
                <div className="p-[2px] rounded-full ring-2 ring-[#00D68F] shrink-0">
                  {g.ownerAvatarUrl ? (
                    <img src={g.ownerAvatarUrl} alt={g.ownerDisplayName} className="w-10 h-10 rounded-full object-cover" />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-[#1A1710] flex items-center justify-center font-bold text-[#F5D76E]">
                      {g.ownerDisplayName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[#F5F5F5] truncate">{g.ownerDisplayName}</div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] truncate">
                    {g.statuses.length} update{g.statuses.length > 1 ? 's' : ''} · {fmtAgo(g.latestAt)}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Viewed Updates */}
      {viewedGroups.length > 0 && (
        <div className="space-y-2">
          <div className="text-[10px] font-mono font-bold tracking-wider text-[#888] px-1">
            VIEWED UPDATES ({viewedGroups.length})
          </div>
          <div className="space-y-1.5">
            {viewedGroups.map((g) => (
              <button
                key={g.ownerId}
                type="button"
                onClick={() => setViewerList(g.statuses)}
                className="w-full flex items-center gap-3 p-2 rounded-xl hover:bg-[#141414] text-left opacity-80 cursor-pointer"
              >
                <div className="p-[2px] rounded-full ring-2 ring-[#555] shrink-0">
                  {g.ownerAvatarUrl ? (
                    <img src={g.ownerAvatarUrl} alt={g.ownerDisplayName} className="w-10 h-10 rounded-full object-cover" />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-[#1A1710] flex items-center justify-center font-bold text-[#A6A6A6]">
                      {g.ownerDisplayName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-[#D5D5D5] truncate">{g.ownerDisplayName}</div>
                  <div className="text-[10px] font-mono text-[#777] truncate">{fmtAgo(g.latestAt)}</div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Create / Edit Status Modal */}
      {composerOpen && (
        <div className="fixed inset-0 z-[110] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#D4AF37]/60 bg-[#0D0D0D] overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-4 py-3 border-b border-[#302719] flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-[#F5D76E]">
                {editingStatus ? 'Edit Status' : 'Create 24h Status'}
              </h3>
              <button type="button" onClick={resetComposer} className="text-[#A6A6A6] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 overflow-y-auto flex-1">
              {/* Preview box */}
              <div
                className="rounded-xl p-4 min-h-[120px] flex flex-col items-center justify-center border border-[#302719]"
                style={{ backgroundColor: mediaPreview ? '#050505' : bgColor }}
              >
                {mediaPreview && mediaFile?.type.startsWith('image/') && (
                  <img src={mediaPreview} alt="Preview" className="max-h-40 rounded mb-2 object-contain" />
                )}
                {mediaPreview && mediaFile?.type.startsWith('video/') && (
                  <video src={mediaPreview} controls className="max-h-40 rounded mb-2 w-full" />
                )}
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value.slice(0, 250))}
                  placeholder="Share a quick market update or mood… (max 250 chars)"
                  rows={3}
                  className="w-full bg-transparent text-center text-sm text-white placeholder-white/50 resize-none focus:outline-none"
                />
                <div className="text-[10px] font-mono text-white/60 self-end">{text.length}/250</div>
              </div>

              {/* Emoji bar */}
              <div className="flex flex-wrap gap-1.5">
                {QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => setText((t) => (t + em).slice(0, 250))}
                    className="w-7 h-7 rounded bg-[#141414] hover:bg-[#1E1A10] text-sm cursor-pointer"
                  >
                    {em}
                  </button>
                ))}
              </div>

              {/* Background color presets */}
              {!mediaPreview && (
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono text-[#A6A6A6]">BG:</span>
                  {bgPresets.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setBgColor(c)}
                      className={`w-6 h-6 rounded-full border-2 cursor-pointer ${
                        bgColor === c ? 'border-[#F5D76E] scale-110' : 'border-[#302719]'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              )}

              {/* Media upload button (only for new status) */}
              {!editingStatus && (
                <div className="flex items-center gap-2">
                  <input
                    ref={mediaInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
                    onChange={handlePickMedia}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => mediaInputRef.current?.click()}
                    className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    <Film className="w-3.5 h-3.5" />
                    <span>{mediaFile ? 'Change Media' : 'Upload Photo / Video'}</span>
                  </button>
                  {mediaFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setMediaFile(null);
                        if (mediaPreview) URL.revokeObjectURL(mediaPreview);
                        setMediaPreview(null);
                      }}
                      className="text-[11px] text-[#FF4D5A] cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
              )}

              {/* Privacy Controls */}
              <div className="space-y-2 pt-2 border-t border-[#302719]">
                <div className="text-[10px] font-mono text-[#F5D76E] font-bold">WHO CAN SEE THIS STATUS</div>
                <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
                  {(
                    [
                      ['EVERYONE', 'Everyone', Globe],
                      ['ONLY_SELECTED', 'Only Selected', Lock],
                      ['HIDE_FROM', 'Hide From', Users],
                    ] as const
                  ).map(([mode, label, Icon]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setPrivacyMode(mode)}
                      className={`px-2 py-1.5 rounded border inline-flex items-center justify-center gap-1 cursor-pointer ${
                        privacyMode === mode
                          ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F5D76E] font-bold'
                          : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                      }`}
                    >
                      <Icon className="w-3 h-3" /> {label}
                    </button>
                  ))}
                </div>

                {privacyMode !== 'EVERYONE' && (
                  <div className="max-h-32 overflow-y-auto space-y-1 rounded border border-[#302719] bg-[#050505] p-2">
                    {directoryUsers.length === 0 ? (
                      <div className="text-[10px] text-[#777]">No other users found.</div>
                    ) : (
                      directoryUsers.map((u) => {
                        const checked = selectedIds.includes(u.traderId);
                        return (
                          <button
                            key={u.traderId}
                            type="button"
                            onClick={() => toggleUserSelection(u.traderId)}
                            className={`w-full flex items-center justify-between px-2 py-1 rounded text-[11px] cursor-pointer ${
                              checked ? 'bg-[#D4AF37]/20 text-[#F5D76E]' : 'text-[#CCC] hover:bg-[#141414]'
                            }`}
                          >
                            <span className="truncate">{u.displayName} ({u.ahUid})</span>
                            {checked && <Check className="w-3 h-3 shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {errorMsg && <div className="text-xs text-[#FF4D5A]">{errorMsg}</div>}
            </div>

            <div className="px-4 py-3 border-t border-[#302719] flex justify-end gap-2">
              <button
                type="button"
                onClick={resetComposer}
                className="h-9 px-3 rounded-lg border border-[#302719] text-xs font-mono text-[#A6A6A6] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="h-9 px-4 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : editingStatus ? 'Save Changes' : 'Publish Status'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-screen Status Viewer */}
      {viewerList && (
        <StatusViewerModal
          statuses={viewerList}
          isAdmin={isAdmin}
          onClose={() => setViewerList(null)}
          onViewed={() => void onRefresh()}
          onDeleted={() => void onRefresh()}
        />
      )}
    </div>
  );
}
