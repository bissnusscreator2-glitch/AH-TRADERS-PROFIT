import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Check,
  CheckCircle2,
  Download,
  Eye,
  Film,
  Heart,
  ImagePlus,
  KeyRound,
  Lock,
  Megaphone,
  MessageCircle,
  Mic,
  MicOff,
  Pencil,
  PhoneOff,
  Pin,
  Play,
  Radio,
  RefreshCw,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  User,
  UserCheck,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react';
import MeetingPresentationView from './MeetingPresentationView';
import type { EffectiveUserFeatureState } from '../types/admin';
import type {
  OfficialAdminProfile,
  TraderAnalyticsSummary,
  TradeSignal,
  TradersPostMediaItem,
  TradersPost,
  TradersPostCategory,
  UserProfileData,
  VipMember,
} from '../types/trading';
import { apiFetch, getAuthHeaders } from '../lib/api';
import {
  formatCallLifecycleLabel,
  formatVoiceAudioPipelineLabel,
  useMeeting,
} from '../context/MeetingContext';
import SignalCard from './SignalCard';
import TradersPhotoViewerModal, { type LightboxPhotoItem } from './TradersPhotoViewerModal';
import TradersVoiceRecorder from './TradersVoiceRecorder';
import TraderProfileModal from './TraderProfileModal';
import VoiceMessagePlayer from './VoiceMessagePlayer';
import SharedTradeCardPreview from './SharedTradeCardPreview';

interface VipCommunityViewProps {
  tradersPosts: TradersPost[];
  officialProfile: OfficialAdminProfile | null;
  userProfile: UserProfileData | null;
  currentUserId: string;
  featurePermissions?: EffectiveUserFeatureState;
  highlightedAnnouncementId?: string | null;
  initialSubTab?: 'feed' | 'signals' | 'meeting';
  member: VipMember | null;
  onlineCount: number;
  wsConnected: boolean;
  isAdmin: boolean;
  signals: TradeSignal[];
  onPostsUpdated: (posts: TradersPost[]) => void;
  onMemberUpdated: (member: VipMember) => void;
  onViewSignalOnChart: (signal: TradeSignal) => void;
  onEvaluateSignal: (signalId: string) => Promise<void>;
  onOpenProfile?: () => void;
}

function getPostMediaList(post: TradersPost): TradersPostMediaItem[] {
  if (Array.isArray(post.mediaItems) && post.mediaItems.length > 0) {
    return post.mediaItems;
  }
  if (post.imageUrl) {
    return [
      {
        id: post.mediaId,
        url: post.imageUrl,
        kind: 'image',
        mimeType: post.imageMimeType,
      },
    ];
  }
  return [];
}

function renderTextWithLinks(text: string) {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, idx) => {
    if (/^https?:\/\/[^\s]+$/.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#F5D76E] underline hover:text-[#FFD700] break-all"
        >
          {part}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export default function VipCommunityView({
  tradersPosts,
  officialProfile,
  userProfile,
  currentUserId,
  featurePermissions,
  highlightedAnnouncementId,
  initialSubTab,
  member,
  onlineCount,
  wsConnected,
  isAdmin,
  signals,
  onPostsUpdated,
  onMemberUpdated,
  onViewSignalOnChart,
  onEvaluateSignal,
  onOpenProfile,
}: VipCommunityViewProps) {
  const [tab, setTab] = useState<'feed' | 'signals' | 'meeting'>(initialSubTab || 'feed');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TradersPostCategory>('ALL');

  const {
    meeting,
    activeMeetingType,
    access,
    inMeeting,
    joining,
    isMuted,
    isSpeaking,
    micTrackReady,
    micActive,
    remoteAudioBlocked,
    micPermissionError,
    micDiagnostics,
    speakerVolume,
    audioInputDevices,
    audioOutputDevices,
    selectedMicDeviceId,
    selectedSpeakerDeviceId,
    sinkIdSupported,
    roomConnectionStatus,
    callLifecycleStage,
    rtcStats,
    actionError,
    peerStates,
    enableRemoteAudioPlayback,
    retryPeerConnections,
    startMeeting,
    joinMeeting,
    leaveMeeting,
    endMeeting,
    toggleMute,
    setSpeakerVolume,
    selectMicDevice,
    selectSpeakerDevice,
    retryMicrophonePermission,
    refreshStatus,
    clearErrors,
  } = useMeeting();
  const [testingMic, setTestingMic] = useState(false);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [roomPasswordInput, setRoomPasswordInput] = useState('');
  const [customMeetingTitle, setCustomMeetingTitle] = useState('');
  const [durationLabel, setDurationLabel] = useState('00:00');

  // Analytics & Social Follow State
  const [analytics, setAnalytics] = useState<TraderAnalyticsSummary | null>(null);
  const [followingIds, setFollowingIds] = useState<Set<string>>(new Set());
  const [followBusyIds, setFollowBusyIds] = useState<Set<string>>(new Set());
  const [profileModalUserId, setProfileModalUserId] = useState<string | null>(null);

  // TRADERS Immediate Post Composer State
  const [postCategory, setPostCategory] = useState<TradersPostCategory>('DISCUSSION');
  const [postTitle, setPostTitle] = useState('');
  const [postText, setPostText] = useState('');
  const [pendingMedia, setPendingMedia] = useState<TradersPostMediaItem[]>([]);
  const [showVoiceRecorder, setShowVoiceRecorder] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [publishingPost, setPublishingPost] = useState(false);
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});
  const [expandedComments, setExpandedComments] = useState<Record<string, boolean>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [copiedSharePostId, setCopiedSharePostId] = useState<string | null>(null);
  const [feedError, setFeedError] = useState('');
  const [feedNotice, setFeedNotice] = useState('');

  // Edit Post Modal State
  const [editingPost, setEditingPost] = useState<TradersPost | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editText, setEditText] = useState('');
  const [editCategory, setEditCategory] = useState<TradersPostCategory>('DISCUSSION');
  const [editMediaItems, setEditMediaItems] = useState<TradersPostMediaItem[]>([]);
  const [editUploading, setEditUploading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  // Delete Confirmation Modal State
  const [confirmDeletePost, setConfirmDeletePost] = useState<TradersPost | null>(null);
  const [deletingPost, setDeletingPost] = useState(false);

  // Full-Screen Photo Viewer (Lightbox) State
  const [lightboxState, setLightboxState] = useState<{
    photos: LightboxPhotoItem[];
    initialIndex: number;
  } | null>(null);

  // Join VIP State
  const [joinOpen, setJoinOpen] = useState(false);
  const [plan, setPlan] = useState<'MONTHLY_VIP' | 'QUARTERLY_VIP' | 'LIFETIME_VIP'>('MONTHLY_VIP');
  const [displayName, setDisplayName] = useState(member?.displayName || 'AH Trader');
  const [paymentRef, setPaymentRef] = useState('');
  const [joinLoading, setJoinLoading] = useState(false);
  const [error, setError] = useState('');

  const postImageInputRef = useRef<HTMLInputElement | null>(null);
  const postVideoInputRef = useRef<HTMLInputElement | null>(null);
  const editImageInputRef = useRef<HTMLInputElement | null>(null);
  const editVideoInputRef = useRef<HTMLInputElement | null>(null);
  const postRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const trackedViewsRef = useRef<Set<string>>(new Set());

  const myId = userProfile?.traderId || member?.id || currentUserId;

  const refreshSocialState = useCallback(async () => {
    try {
      const [aRes, pRes] = await Promise.all([
        apiFetch<{ analytics: TraderAnalyticsSummary }>('/api/traders/analytics/me'),
        apiFetch<{ profile: { following: Array<{ traderId: string }> } }>(
          `/api/traders/users/${encodeURIComponent(myId)}`
        ),
      ]);
      if (aRes?.analytics) setAnalytics(aRes.analytics);
      if (Array.isArray(pRes?.profile?.following)) {
        setFollowingIds(new Set(pRes.profile.following.map((u) => u.traderId)));
      }
    } catch {
      // non-fatal
    }
  }, [myId]);

  useEffect(() => {
    void refreshSocialState();
  }, [refreshSocialState]);

  useEffect(() => {
    const onFollowWs = () => {
      void refreshSocialState();
    };
    window.addEventListener('ah:traders-follow-updated', onFollowWs);
    return () => window.removeEventListener('ah:traders-follow-updated', onFollowWs);
  }, [refreshSocialState]);

  // Keep own total views & total likes metrics updated as posts change
  useEffect(() => {
    if (!myId) return;
    const ownPosts = tradersPosts.filter((p) => p.authorId === myId);
    const totalViews = ownPosts.reduce((s, p) => s + (p.viewCount || 0), 0);
    const totalLikes = ownPosts.reduce((s, p) => s + (p.likes?.length || 0), 0);
    setAnalytics((prev) =>
      prev
        ? {
            ...prev,
            totalViews,
            totalLikes,
            postsCount: ownPosts.length,
          }
        : prev
    );
  }, [myId, tradersPosts]);

  useEffect(() => {
    if (initialSubTab) {
      setTab(initialSubTab);
    }
  }, [initialSubTab]);

  useEffect(() => {
    if (meeting?.status !== 'LIVE' || !meeting.startedAt) {
      setDurationLabel('00:00');
      return;
    }
    const updateTimer = () => {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - Date.parse(meeting.startedAt!)) / 1000));
      const hrs = Math.floor(elapsedSec / 3600);
      const mins = Math.floor((elapsedSec % 3600) / 60);
      const secs = elapsedSec % 60;
      const pad = (n: number) => String(n).padStart(2, '0');
      setDurationLabel(hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`);
    };
    updateTimer();
    const t = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(t);
  }, [meeting?.startedAt, meeting?.status]);

  useEffect(() => {
    if (highlightedAnnouncementId) {
      setTab('feed');
      setCategoryFilter('ALL');
      const target = tradersPosts.find((p) => p.announcementId === highlightedAnnouncementId);
      if (target) {
        setTimeout(() => {
          postRefs.current[target.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 120);
      }
    }
  }, [highlightedAnnouncementId, tradersPosts]);

  const validSignals = useMemo(
    () => signals.filter((s): s is TradeSignal => Boolean(s && s.id)),
    [signals]
  );

  const filteredPosts = useMemo(() => {
    const base =
      categoryFilter === 'ALL'
        ? tradersPosts
        : tradersPosts.filter((p) => p.category === categoryFilter);
    return [...base].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [tradersPosts, categoryFilter]);

  const postLocked = Boolean(featurePermissions?.tradersPost?.locked);
  const imageUploadLocked = postLocked || Boolean(featurePermissions?.tradersImageUpload?.locked);
  const imageDownloadLocked = Boolean(featurePermissions?.tradersImageDownload?.locked);
  const commentLocked = Boolean(featurePermissions?.tradersComment?.locked);
  const likeLocked = Boolean(featurePermissions?.tradersLike?.locked);

  // Authentic Dwell-Visibility View Tracker (>= 1.3s visible in viewport)
  const submitPostView = useCallback(
    async (postId: string, dwellMs: number, mediaKind: 'text' | 'image' | 'video' | 'audio') => {
      const key = `${postId}:${mediaKind}`;
      if (trackedViewsRef.current.has(key)) return;
      trackedViewsRef.current.add(key);
      try {
        const res = await apiFetch<{ post: TradersPost; counted: boolean }>(
          `/api/traders/posts/${encodeURIComponent(postId)}/view`,
          {
            method: 'POST',
            body: JSON.stringify({ dwellMs, mediaKind }),
          }
        );
        if (res.counted && res.post) {
          onPostsUpdated(tradersPosts.map((p) => (p.id === res.post.id ? res.post : p)));
        }
      } catch {
        // non-fatal
      }
    },
    [onPostsUpdated, tradersPosts]
  );

  useEffect(() => {
    if (tab !== 'feed' || typeof IntersectionObserver === 'undefined') return;
    const timers = new Map<string, number>();

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const postId = el.dataset.postId;
          if (!postId) continue;
          const mediaKind = (el.dataset.mediaKind as 'text' | 'image' | 'video' | 'audio') || 'text';
          if (entry.isIntersecting && entry.intersectionRatio >= 0.45) {
            if (!timers.has(postId) && !trackedViewsRef.current.has(`${postId}:${mediaKind}`)) {
              const t = window.setTimeout(() => {
                timers.delete(postId);
                void submitPostView(postId, mediaKind === 'video' ? 1900 : 1350, mediaKind);
              }, 1350);
              timers.set(postId, t);
            }
          } else {
            const existingTimer = timers.get(postId);
            if (existingTimer !== undefined) {
              window.clearTimeout(existingTimer);
              timers.delete(postId);
            }
          }
        }
      },
      { threshold: [0.45] }
    );

    for (const post of filteredPosts) {
      const node = postRefs.current[post.id];
      if (node) observer.observe(node);
    }

    return () => {
      observer.disconnect();
      for (const t of timers.values()) window.clearTimeout(t);
    };
  }, [filteredPosts, submitPostView, tab]);

  const uploadFilesToTraders = async (
    files: File[],
    durationSec?: number
  ): Promise<TradersPostMediaItem[]> => {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f);
    }
    if (typeof durationSec === 'number' && durationSec > 0) {
      form.append('durationSec', String(Math.round(durationSec)));
    }
    const res = await apiFetch<{ items: TradersPostMediaItem[] }>('/api/traders/media', {
      method: 'POST',
      body: form,
    });
    return res.items || [];
  };

  const handleUploadGalleryFiles = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'composer' | 'edit'
  ) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;
    if (imageUploadLocked) {
      setFeedError(featurePermissions?.tradersImageUpload?.reason || 'Media upload is locked.');
      return;
    }

    if (target === 'composer') setUploadingMedia(true);
    else setEditUploading(true);
    setFeedError('');

    try {
      const uploaded = await uploadFilesToTraders(fileList);
      if (target === 'composer') {
        setPendingMedia((prev) => [...prev, ...uploaded].slice(0, 10));
      } else {
        setEditMediaItems((prev) => [...prev, ...uploaded].slice(0, 10));
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Media upload failed');
    } finally {
      if (target === 'composer') setUploadingMedia(false);
      else setEditUploading(false);
    }
  };

  const handleAttachRecordedVoice = async (
    blob: Blob,
    mimeType: string,
    extension: string,
    durationSec: number,
    target: 'composer' | 'edit' = 'composer'
  ) => {
    if (imageUploadLocked) {
      throw new Error(featurePermissions?.tradersImageUpload?.reason || 'Media upload is locked.');
    }
    const file = new File([blob], `voice-note-${Date.now()}.${extension}`, {
      type: mimeType || 'audio/webm',
    });
    const items = await uploadFilesToTraders([file], durationSec);
    if (target === 'composer') {
      setPendingMedia((prev) => [...prev, ...items].slice(0, 10));
      setShowVoiceRecorder(false);
    } else {
      setEditMediaItems((prev) => [...prev, ...items].slice(0, 10));
    }
  };

  const handlePublishPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (postLocked) {
      setFeedError(featurePermissions?.tradersPost?.reason || 'Posting in TRADERS is locked.');
      return;
    }
    if (!postText.trim() && pendingMedia.length === 0) return;
    setPublishingPost(true);
    setFeedError('');
    setFeedNotice('');
    try {
      const firstImage = pendingMedia.find((m) => m.kind === 'image');
      const res = await apiFetch<{ post: TradersPost }>('/api/traders/posts', {
        method: 'POST',
        body: JSON.stringify({
          category: postCategory,
          title: postTitle.trim() || undefined,
          text: postText.trim(),
          imageUrl: firstImage?.url,
          mediaId: firstImage?.id,
          mediaItems: pendingMedia,
        }),
      });
      const withoutDup = tradersPosts.filter((p) => p.id !== res.post.id);
      onPostsUpdated([res.post, ...withoutDup]);
      setPostTitle('');
      setPostText('');
      setPendingMedia([]);
      setShowVoiceRecorder(false);
      setFeedNotice('Post published live to TRADERS.');
      void refreshSocialState();
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Failed to publish post');
    } finally {
      setPublishingPost(false);
    }
  };

  const openEditModal = (post: TradersPost) => {
    setEditingPost(post);
    setEditTitle(post.title || '');
    setEditText(post.text || '');
    setEditCategory(post.category);
    setEditMediaItems(getPostMediaList(post));
    setFeedError('');
  };

  const handleSaveEditedPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPost) return;
    if (!editText.trim() && editMediaItems.length === 0) {
      setFeedError('Post must contain text or at least one media attachment.');
      return;
    }
    setEditSaving(true);
    setFeedError('');
    try {
      const res = await apiFetch<{ post: TradersPost }>(
        `/api/traders/posts/${encodeURIComponent(editingPost.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            title: editTitle.trim(),
            text: editText.trim(),
            category: editCategory,
            mediaItems: editMediaItems,
          }),
        }
      );
      onPostsUpdated(tradersPosts.map((p) => (p.id === res.post.id ? res.post : p)));
      setEditingPost(null);
      setFeedNotice('Post updated cleanly.');
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Failed to update post');
    } finally {
      setEditSaving(false);
    }
  };

  const handleConfirmDeletePost = async () => {
    if (!confirmDeletePost || deletingPost) return;
    setDeletingPost(true);
    setFeedError('');
    try {
      await apiFetch(`/api/traders/posts/${encodeURIComponent(confirmDeletePost.id)}`, {
        method: 'DELETE',
      });
      onPostsUpdated(tradersPosts.filter((p) => p.id !== confirmDeletePost.id));
      setConfirmDeletePost(null);
      setFeedNotice('Post and attached media permanently removed.');
      void refreshSocialState();
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Failed to delete post');
    } finally {
      setDeletingPost(false);
    }
  };

  const handleToggleLike = async (postId: string) => {
    if (likeLocked) {
      setFeedError(featurePermissions?.tradersLike?.reason || 'Liking posts is locked by Administrator.');
      return;
    }
    setFeedError('');
    try {
      const res = await apiFetch<{ post: TradersPost }>(`/api/traders/posts/${postId}/like`, {
        method: 'POST',
      });
      onPostsUpdated(tradersPosts.map((p) => (p.id === res.post.id ? res.post : p)));
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Failed to update like');
    }
  };

  const handleSharePost = async (post: TradersPost) => {
    try {
      const shareUrl = `${window.location.origin}/?tab=vip&post=${encodeURIComponent(post.id)}`;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl).catch(() => {});
      }
      const res = await apiFetch<{ post: TradersPost }>(
        `/api/traders/posts/${encodeURIComponent(post.id)}/share`,
        { method: 'POST' }
      );
      onPostsUpdated(tradersPosts.map((p) => (p.id === res.post.id ? res.post : p)));
      setCopiedSharePostId(post.id);
      window.setTimeout(() => setCopiedSharePostId(null), 2000);
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Failed to share post');
    }
  };

  const handleToggleFollow = async (targetId: string) => {
    if (!targetId || targetId === myId || followBusyIds.has(targetId)) return;
    setFollowBusyIds((prev) => new Set(prev).add(targetId));
    try {
      const res = await apiFetch<{ isFollowing?: boolean; following?: boolean }>(
        `/api/traders/follow/${encodeURIComponent(targetId)}`,
        { method: 'POST' }
      );
      const nextFollowing = Boolean(res.isFollowing ?? res.following);
      setFollowingIds((prev) => {
        const next = new Set(prev);
        if (nextFollowing) next.add(targetId);
        else next.delete(targetId);
        return next;
      });
      void refreshSocialState();
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Follow action failed');
    } finally {
      setFollowBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
  };

  const handleAddComment = async (postId: string, e: React.FormEvent) => {
    e.preventDefault();
    const commentText = (commentInputs[postId] || '').trim();
    if (!commentText) return;
    if (commentLocked) {
      setFeedError(featurePermissions?.tradersComment?.reason || 'Commenting is locked by Administrator.');
      return;
    }
    setFeedError('');
    try {
      const res = await apiFetch<{ post: TradersPost }>(`/api/traders/posts/${postId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ text: commentText }),
      });
      onPostsUpdated(tradersPosts.map((p) => (p.id === res.post.id ? res.post : p)));
      setCommentInputs((prev) => ({ ...prev, [postId]: '' }));
      setExpandedComments((prev) => ({ ...prev, [postId]: true }));
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Failed to post comment');
    }
  };

  const handleDownloadMedia = async (item: LightboxPhotoItem, postId: string) => {
    if (imageDownloadLocked) {
      setFeedError(
        featurePermissions?.tradersImageDownload?.reason || 'Media download is locked by Administrator.'
      );
      return;
    }
    setDownloadingId(postId);
    setFeedError('');
    try {
      const endpoint = item.mediaId
        ? `/api/traders/media/${encodeURIComponent(item.mediaId)}/download`
        : item.url;
      const res = await fetch(endpoint, {
        headers: getAuthHeaders(),
        credentials: 'include',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Download restricted');
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = item.filename || `ah-traders-${postId.slice(0, 8)}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleJoinVip = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ member: VipMember }>('/api/vip/join', {
        method: 'POST',
        body: JSON.stringify({
          plan,
          displayName: displayName.trim() || 'AH Trader',
          paymentRef: paymentRef.trim() || undefined,
        }),
      });
      onMemberUpdated(res.member);
      setJoinOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join VIP');
    } finally {
      setJoinLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-display text-xl font-bold text-[#F5D76E]">TRADERS</h1>
            <span className="px-2 py-0.5 rounded bg-[#1A1710] border border-[#D4AF37]/40 font-mono text-[10px] font-bold text-[#F5D76E]">
              INSTANT PUBLISH FEED
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#A6A6A6]">
            <span className="inline-flex items-center gap-1.5 font-mono">
              <span className={`w-1.5 h-1.5 rounded-full ${wsConnected ? 'bg-[#00D68F]' : 'bg-[#FF4D5A]'}`} />
              <span>{wsConnected ? 'Real-Time Connected' : 'Reconnecting...'}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 font-mono">
              <Users className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>{onlineCount} online</span>
            </span>
            {userProfile?.ahUid && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onOpenProfile}
                  className="font-mono text-[#F5D76E] hover:underline cursor-pointer"
                >
                  UID: {userProfile.ahUid}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 rounded-md bg-[#050505] border border-[#302719]">
            <button
              type="button"
              onClick={() => setTab('feed')}
              className={`h-8 px-3 rounded text-xs font-medium cursor-pointer ${
                tab === 'feed' ? 'bg-[#D4AF37] text-[#050505] font-semibold' : 'text-[#A6A6A6] hover:text-[#F5D76E]'
              }`}
            >
              TRADERS Feed ({tradersPosts.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('signals')}
              className={`h-8 px-3 rounded text-xs font-medium cursor-pointer ${
                tab === 'signals' ? 'bg-[#D4AF37] text-[#050505] font-semibold' : 'text-[#A6A6A6] hover:text-[#F5D76E]'
              }`}
            >
              Trade Setups ({validSignals.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('meeting');
                void refreshStatus();
              }}
              className={`h-8 px-3 rounded text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                tab === 'meeting' ? 'bg-[#D4AF37] text-[#050505] font-semibold' : 'text-[#A6A6A6] hover:text-[#F5D76E]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  meeting?.status === 'LIVE' ? 'bg-[#00D68F]' : 'bg-[#666666]'
                }`}
              />
              <span>
                MEETING ROOM ({meeting?.status === 'LIVE' ? `LIVE · ${meeting.totalActiveCount}` : 'OFFLINE'})
              </span>
            </button>
          </div>

          {member?.status !== 'active' && !isAdmin && (
            <button
              type="button"
              onClick={() => setJoinOpen(true)}
              className="h-9 px-4 rounded-md bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              Join VIP
            </button>
          )}
        </div>
      </div>

      {/* TikTok-Style Trader Social Analytics Bar */}
      {analytics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={() => setProfileModalUserId(myId)}
            className="border border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37] rounded-lg px-4 py-2.5 flex items-center justify-between cursor-pointer"
          >
            <span className="text-[11px] font-mono text-[#A6A6A6] uppercase">Followers</span>
            <span className="text-base font-mono font-bold text-[#F5D76E]">{analytics.followersCount}</span>
          </button>
          <button
            type="button"
            onClick={() => setProfileModalUserId(myId)}
            className="border border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37] rounded-lg px-4 py-2.5 flex items-center justify-between cursor-pointer"
          >
            <span className="text-[11px] font-mono text-[#A6A6A6] uppercase">Following</span>
            <span className="text-base font-mono font-bold text-[#F5F5F5]">{analytics.followingCount}</span>
          </button>
          <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg px-4 py-2.5 flex items-center justify-between">
            <span className="text-[11px] font-mono text-[#A6A6A6] uppercase">Total Views</span>
            <span className="text-base font-mono font-bold text-[#00D68F]">{analytics.totalViews}</span>
          </div>
          <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg px-4 py-2.5 flex items-center justify-between">
            <span className="text-[11px] font-mono text-[#A6A6A6] uppercase">Total Likes</span>
            <span className="text-base font-mono font-bold text-[#FF4D5A]">{analytics.totalLikes}</span>
          </div>
        </div>
      )}

      {/* Official AH TRADING Desk Banner */}
      {officialProfile && (
        <div className="border border-[#D4AF37]/40 bg-[#1A1710] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {officialProfile.avatarUrl ? (
              <img
                src={officialProfile.avatarUrl}
                alt={officialProfile.displayName}
                className="w-9 h-9 rounded-full object-cover border border-[#D4AF37]"
              />
            ) : (
              <div className="w-9 h-9 rounded-full bg-[#050505] border border-[#D4AF37] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-[#F5D76E]">{officialProfile.displayName}</span>
                <BadgeCheck className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                <span className="px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-mono text-[9px] font-bold">
                  {officialProfile.badgeLabel || 'OFFICIAL'}
                </span>
              </div>
              <p className="text-[11px] text-[#A6A6A6] truncate">{officialProfile.description}</p>
            </div>
          </div>
          {onOpenProfile && (
            <button
              type="button"
              onClick={onOpenProfile}
              className="h-7 px-2.5 rounded border border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37] text-[11px] text-[#F5F5F5] cursor-pointer"
            >
              My Profile
            </button>
          )}
        </div>
      )}

      {/* Join VIP Modal */}
      {joinOpen && (
        <div className="border border-[#D4AF37] bg-[#0D0D0D] rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-semibold text-[#F5D76E]">Join AH TRADERS VIP</h2>
            <button
              type="button"
              onClick={() => setJoinOpen(false)}
              className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <form onSubmit={handleJoinVip} className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs text-[#A6A6A6] mb-1.5">Display Name</label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A6A6A6] mb-1.5">Membership Plan</label>
              <select
                value={plan}
                onChange={(e) => setPlan(e.target.value as typeof plan)}
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5]"
              >
                <option value="MONTHLY_VIP">Monthly VIP ($99 / 30d)</option>
                <option value="QUARTERLY_VIP">Quarterly VIP ($249 / 90d)</option>
                <option value="LIFETIME_VIP">Lifetime VIP ($799)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#A6A6A6] mb-1.5">Payment Reference (Optional)</label>
              <input
                type="text"
                value={paymentRef}
                onChange={(e) => setPaymentRef(e.target.value)}
                placeholder="TX / Invoice ID"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5]"
              />
            </div>
            <div className="md:col-span-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setJoinOpen(false)}
                className="h-9 px-4 rounded border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={joinLoading}
                className="h-9 px-5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-xs font-semibold text-[#050505] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{joinLoading ? 'Processing...' : 'Confirm Join VIP'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {(error || feedError) && (
        <div className="p-3 rounded-md bg-[#FF4D5A]/10 border border-[#FF4D5A]/40 text-xs text-[#FF4D5A] flex items-center justify-between gap-2">
          <span>{feedError || error}</span>
          <button
            type="button"
            onClick={() => {
              setFeedError('');
              setError('');
            }}
            className="text-[#FF4D5A] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {feedNotice && (
        <div className="p-3 rounded-md bg-[#00D68F]/10 border border-[#00D68F]/40 text-xs text-[#00D68F] flex items-center justify-between gap-2">
          <span>{feedNotice}</span>
          <button type="button" onClick={() => setFeedNotice('')} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {tab === 'feed' ? (
        <div className="space-y-4">
          {/* Immediate Publish Composer */}
          <form
            onSubmit={handlePublishPost}
            className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F5D76E]">
                <span>Publish to TRADERS (Goes Live Immediately)</span>
              </div>
              <div className="flex items-center gap-1.5">
                {(['DISCUSSION', 'ANALYSIS', 'TRADE_IDEA'] as TradersPostCategory[]).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    disabled={postLocked}
                    onClick={() => setPostCategory(cat)}
                    className={`h-6 px-2 rounded text-[10px] font-mono border cursor-pointer ${
                      postCategory === cat
                        ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5D76E]'
                    }`}
                  >
                    {cat.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            {postLocked ? (
              <div className="p-3 rounded border border-[#FF4D5A]/40 bg-[#1A0C0E] text-xs text-[#FF4D5A] flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0" />
                <span>
                  {featurePermissions?.tradersPost?.reason ||
                    'Posting in TRADERS has been locked by Administrator.'}
                </span>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  maxLength={140}
                  value={postTitle}
                  onChange={(e) => setPostTitle(e.target.value)}
                  placeholder="Optional headline (e.g., XAUUSD London Sweep Long Setup)"
                  className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                />
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={postText}
                  onChange={(e) => setPostText(e.target.value)}
                  placeholder="Share market outlook, chart breakdown, trade idea, or attach gallery photos/videos & voice notes..."
                  className="w-full p-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                />

                {/* Pending Multi-Media Attachments */}
                {pendingMedia.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {pendingMedia.map((item, idx) => (
                      <div
                        key={item.id || `${item.url}-${idx}`}
                        className="flex items-center justify-between gap-2.5 p-2 rounded bg-[#050505] border border-[#D4AF37]/60"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {item.kind === 'image' ? (
                            <img
                              src={item.url}
                              alt={item.filename || 'Pending image'}
                              className="w-11 h-11 rounded object-cover border border-[#302719] shrink-0"
                            />
                          ) : item.kind === 'video' ? (
                            <div className="w-11 h-11 rounded bg-[#141414] border border-[#302719] flex items-center justify-center shrink-0">
                              <Film className="w-5 h-5 text-[#D4AF37]" />
                            </div>
                          ) : (
                            <div className="w-11 h-11 rounded bg-[#141414] border border-[#302719] flex items-center justify-center shrink-0">
                              <Mic className="w-5 h-5 text-[#00D68F]" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs text-[#F5D76E] font-mono font-bold truncate">
                              {item.kind === 'image' ? 'Photo' : item.kind === 'video' ? 'Gallery Video' : 'Voice Note'}
                            </div>
                            <div className="text-[10px] text-[#A6A6A6] truncate">
                              {item.filename || item.mimeType || 'Ready to publish'}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setPendingMedia((prev) => prev.filter((_, itemIdx) => itemIdx !== idx))
                          }
                          aria-label="Remove attachment"
                          className="p-1 text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {showVoiceRecorder && (
                  <TradersVoiceRecorder
                    disabled={imageUploadLocked}
                    onAttachVoice={(blob, mime, ext, dur) =>
                      handleAttachRecordedVoice(blob, mime, ext, dur, 'composer')
                    }
                    onCancel={() => setShowVoiceRecorder(false)}
                  />
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Gallery Photo Picker ONLY (No camera capture) */}
                    <input
                      ref={postImageInputRef}
                      type="file"
                      multiple
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => void handleUploadGalleryFiles(e, 'composer')}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={imageUploadLocked || uploadingMedia}
                      onClick={() => postImageInputRef.current?.click()}
                      title={
                        imageUploadLocked
                          ? featurePermissions?.tradersImageUpload?.reason || 'Image upload locked'
                          : 'Select one or more photos from gallery/files'
                      }
                      className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                      <ImagePlus className="w-3.5 h-3.5 text-[#D4AF37]" />
                      <span>{uploadingMedia ? 'Uploading...' : 'Photos (Gallery)'}</span>
                    </button>

                    {/* Gallery Video Picker ONLY (No camera capture / No video recording) */}
                    <input
                      ref={postVideoInputRef}
                      type="file"
                      accept="video/mp4,video/webm,video/quicktime"
                      onChange={(e) => void handleUploadGalleryFiles(e, 'composer')}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={imageUploadLocked || uploadingMedia}
                      onClick={() => postVideoInputRef.current?.click()}
                      title={
                        imageUploadLocked
                          ? featurePermissions?.tradersImageUpload?.reason || 'Video upload locked'
                          : 'Select video from gallery/files (MP4, WebM, MOV)'
                      }
                      className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                    >
                      <Film className="w-3.5 h-3.5 text-[#D4AF37]" />
                      <span>Video (Gallery)</span>
                    </button>

                    {/* Voice Recording ONLY */}
                    <button
                      type="button"
                      disabled={imageUploadLocked || uploadingMedia}
                      onClick={() => setShowVoiceRecorder((v) => !v)}
                      title="Record voice note using microphone"
                      className={`h-8 px-3 rounded border text-xs inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer ${
                        showVoiceRecorder
                          ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                          : 'border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#F5F5F5]'
                      }`}
                    >
                      <Mic className="w-3.5 h-3.5 text-[#00D68F]" />
                      <span>Record Voice</span>
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={publishingPost || (!postText.trim() && pendingMedia.length === 0)}
                    className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{publishingPost ? 'Publishing...' : 'Publish Post'}</span>
                  </button>
                </div>
              </>
            )}
          </form>

          {/* Feed Category Filter */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'TRADE_SHARE', 'ANNOUNCEMENT', 'ANALYSIS', 'TRADE_IDEA', 'DISCUSSION'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setCategoryFilter(f)}
                className={`h-7 px-3 rounded border text-[11px] font-mono cursor-pointer ${
                  categoryFilter === f
                    ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                    : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6] hover:text-[#F5F5F5]'
                }`}
              >
                {f === 'TRADE_SHARE' ? 'VERIFIED P&L' : f.replace('_', ' ')}
              </button>
            ))}
          </div>

          {/* Posts Feed */}
          {filteredPosts.length === 0 ? (
            <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-10 text-center text-sm text-[#A6A6A6]">
              No posts in TRADERS feed yet. Publish the first analysis or setup above!
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPosts.map((post) => {
                const isHighlighted = Boolean(
                  highlightedAnnouncementId && post.announcementId === highlightedAnnouncementId
                );
                const likedByMe = myId ? post.likes.includes(myId) : false;
                const isOwner = Boolean(myId && post.authorId === myId) || (isAdmin && post.isOfficialAdmin);
                const canDelete = isAdmin || (Boolean(myId) && post.authorId === myId);
                const showComments = expandedComments[post.id] ?? post.comments.length > 0;
                const mediaList = getPostMediaList(post);
                const photos = mediaList.filter((m) => m.kind === 'image');
                const videos = mediaList.filter((m) => m.kind === 'video');
                const audios = mediaList.filter((m) => m.kind === 'audio');
                const primaryKind: 'text' | 'image' | 'video' | 'audio' =
                  videos.length > 0 ? 'video' : photos.length > 0 ? 'image' : audios.length > 0 ? 'audio' : 'text';
                const isFollowingAuthor = followingIds.has(post.authorId);

                return (
                  <div
                    key={post.id}
                    ref={(el) => {
                      postRefs.current[post.id] = el;
                    }}
                    data-post-id={post.id}
                    data-media-kind={primaryKind}
                    className={`rounded-lg border p-4 space-y-3 transition-all ${
                      isHighlighted
                        ? 'border-[#FFD700] bg-[#1A1710] ring-2 ring-[#D4AF37]/60'
                        : post.isOfficialAdmin || post.pinned
                        ? 'border-[#D4AF37]/60 bg-[#14120D]'
                        : 'border-[#302719] bg-[#0D0D0D]'
                    }`}
                  >
                    {/* Author Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setProfileModalUserId(post.authorId)}
                          className="shrink-0 cursor-pointer"
                          title={`Open ${post.authorName} profile`}
                        >
                          {post.authorAvatarUrl ? (
                            <img
                              src={post.authorAvatarUrl}
                              alt={post.authorName}
                              className="w-9 h-9 rounded-full object-cover border border-[#D4AF37]/60"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-full bg-[#111111] border border-[#302719] flex items-center justify-center">
                              {post.isOfficialAdmin ? (
                                <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
                              ) : (
                                <User className="w-4 h-4 text-[#A6A6A6]" />
                              )}
                            </div>
                          )}
                        </button>
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setProfileModalUserId(post.authorId)}
                              className="text-sm font-semibold text-[#F5F5F5] hover:text-[#F5D76E] cursor-pointer"
                            >
                              {post.authorName}
                            </button>
                            {post.isOfficialAdmin && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-mono text-[9px] font-bold">
                                <BadgeCheck className="w-3 h-3" />
                                {post.officialBadgeLabel || 'OFFICIAL AH TRADING'}
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#302719] font-mono text-[10px] text-[#F5D76E]">
                              {post.authorUid}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#050505] border border-[#302719] font-mono text-[10px] text-[#A6A6A6]">
                              {post.announcementCategory
                                ? `${post.category} · ${post.announcementCategory}`
                                : post.category}
                            </span>
                            {post.pinned && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1A1710] border border-[#D4AF37]/50 font-mono text-[10px] text-[#F5D76E]">
                                <Pin className="w-2.5 h-2.5" /> PINNED
                              </span>
                            )}
                            {post.isEdited && (
                              <span
                                title={
                                  post.editedAt
                                    ? `Edited on ${new Date(post.editedAt).toLocaleString()}`
                                    : 'Edited post'
                                }
                                className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#D4AF37]/40 font-mono text-[10px] text-[#F5D76E]"
                              >
                                Edited{post.editedAt ? ` · ${new Date(post.editedAt).toLocaleTimeString()}` : ''}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-[#A6A6A6]">
                            {new Date(post.createdAt).toLocaleString()}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {post.authorId !== myId && (
                          <button
                            type="button"
                            disabled={followBusyIds.has(post.authorId)}
                            onClick={() => void handleToggleFollow(post.authorId)}
                            className={`h-7 px-2.5 rounded border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                              isFollowingAuthor
                                ? 'border-[#D4AF37]/60 bg-[#1A1710] text-[#F5D76E]'
                                : 'border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#F5F5F5]'
                            }`}
                          >
                            {isFollowingAuthor ? (
                              <>
                                <UserCheck className="w-3 h-3" />
                                <span>Following</span>
                              </>
                            ) : (
                              <>
                                <UserPlus className="w-3 h-3" />
                                <span>Follow</span>
                              </>
                            )}
                          </button>
                        )}

                        {isOwner && (
                          <button
                            type="button"
                            onClick={() => openEditModal(post)}
                            title="Edit Post"
                            className="h-7 px-2 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                        )}

                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeletePost(post)}
                            title="Delete Post"
                            className="h-7 px-2 rounded border border-[#302719] bg-[#111111] hover:border-[#FF4D5A] text-[#A6A6A6] hover:text-[#FF4D5A] text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Title & Body */}
                    {post.title && (
                      <div className="flex items-center gap-2">
                        {post.isOfficialAdmin && <Megaphone className="w-4 h-4 text-[#D4AF37] shrink-0" />}
                        <h3 className="font-display text-sm font-bold text-[#F5D76E]">{post.title}</h3>
                      </div>
                    )}

                    {post.text && (
                      <div className="text-sm text-[#F5F5F5] whitespace-pre-wrap leading-relaxed">
                        {renderTextWithLinks(post.text)}
                      </div>
                    )}

                    {post.sharedTrade && (
                      <SharedTradeCardPreview
                        trade={post.sharedTrade}
                        authorName={post.authorName}
                        authorUid={post.authorUid}
                        authorAvatarUrl={post.authorAvatarUrl}
                      />
                    )}

                    {/* Multi-Photo Gallery (Click -> Full-Screen Lightbox) */}
                    {photos.length > 0 && (
                      <div className="space-y-2">
                        <div
                          className={`grid gap-2 ${
                            photos.length === 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'
                          }`}
                        >
                          {photos.map((photo, photoIdx) => (
                            <div
                              key={photo.id || `${photo.url}-${photoIdx}`}
                              className="group relative rounded-md border border-[#302719] bg-[#050505] overflow-hidden"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxState({
                                    photos: photos.map((p) => ({
                                      url: p.url,
                                      mediaId: p.id || post.mediaId,
                                      filename: p.filename,
                                      caption: post.title || post.authorName,
                                    })),
                                    initialIndex: photoIdx,
                                  })
                                }
                                title="Click to open full-screen viewer with zoom"
                                className="block w-full text-left cursor-zoom-in relative"
                              >
                                <img
                                  src={photo.url}
                                  alt={post.title || 'TRADERS chart photo'}
                                  className="w-full max-h-96 object-contain bg-[#050505]"
                                />
                                <span className="absolute bottom-2 right-2 px-2 py-1 rounded bg-black/70 text-[#F5D76E] text-[10px] font-mono inline-flex items-center gap-1 opacity-80 group-hover:opacity-100 transition-opacity">
                                  <ZoomIn className="w-3 h-3" />
                                  <span>Full Screen</span>
                                </span>
                              </button>
                            </div>
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={imageDownloadLocked || downloadingId === post.id}
                            onClick={() =>
                              void handleDownloadMedia(
                                {
                                  url: photos[0].url,
                                  mediaId: photos[0].id || post.mediaId,
                                  filename: photos[0].filename,
                                },
                                post.id
                              )
                            }
                            title={
                              imageDownloadLocked
                                ? featurePermissions?.tradersImageDownload?.reason || 'Download locked'
                                : 'Download full-resolution image'
                            }
                            className="h-7 px-2.5 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                          >
                            {imageDownloadLocked ? (
                              <Lock className="w-3 h-3 text-[#FF4D5A]" />
                            ) : (
                              <Download className="w-3 h-3" />
                            )}
                            <span>
                              {imageDownloadLocked
                                ? 'Download Locked'
                                : downloadingId === post.id
                                ? 'Downloading...'
                                : 'Download Image'}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Gallery Videos (Inline Playback + Authentic Play View Tracking) */}
                    {videos.length > 0 && (
                      <div className="space-y-2">
                        {videos.map((vid, vIdx) => (
                          <div
                            key={vid.id || `${vid.url}-${vIdx}`}
                            className="rounded-md border border-[#302719] bg-[#050505] overflow-hidden"
                          >
                            <video
                              src={vid.url}
                              controls
                              playsInline
                              preload="metadata"
                              onTimeUpdate={(ev) => {
                                if (ev.currentTarget.currentTime >= 1.8) {
                                  void submitPostView(post.id, 1900, 'video');
                                }
                              }}
                              className="w-full max-h-[420px] bg-black"
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Voice Note Recordings */}
                    {audios.length > 0 && (
                      <div className="space-y-2">
                        {audios.map((aud, aIdx) => (
                          <div
                            key={aud.id || `${aud.url}-${aIdx}`}
                            className="p-2.5 rounded-md border border-[#302719] bg-[#050505] max-w-md"
                          >
                            <VoiceMessagePlayer
                              src={aud.url}
                              durationSec={aud.durationSec}
                              sizeLabel={
                                aud.sizeBytes
                                  ? `${Math.max(1, Math.round(aud.sizeBytes / 1024))} KB`
                                  : undefined
                              }
                              downloadName={!imageDownloadLocked ? aud.filename || `voice-${post.id.slice(0, 6)}.webm` : undefined}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Engagement Bar: Like, Comment, Views, Share */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#302719]/70">
                      <button
                        type="button"
                        onClick={() => handleToggleLike(post.id)}
                        disabled={likeLocked}
                        className={`h-7 px-2.5 rounded border text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                          likedByMe
                            ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                            : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5F5F5]'
                        }`}
                      >
                        <Heart className={`w-3.5 h-3.5 ${likedByMe ? 'fill-[#D4AF37] text-[#D4AF37]' : ''}`} />
                        <span>{post.likes.length}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedComments((prev) => ({ ...prev, [post.id]: !showComments }))
                        }
                        className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-xs font-mono text-[#A6A6A6] hover:text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <MessageCircle className="w-3.5 h-3.5 text-[#D4AF37]" />
                        <span>{post.comments.length} Comments</span>
                      </button>

                      <span
                        title="Verified Views"
                        className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#A6A6A6] inline-flex items-center gap-1.5"
                      >
                        <Eye className="w-3.5 h-3.5 text-[#00D68F]" />
                        <span>{post.viewCount ?? 0}</span>
                      </span>

                      <button
                        type="button"
                        onClick={() => void handleSharePost(post)}
                        className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-xs font-mono text-[#A6A6A6] hover:text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedSharePostId === post.id ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#00D68F]" />
                            <span className="text-[#00D68F]">Copied ({post.shareCount ?? 0})</span>
                          </>
                        ) : (
                          <>
                            <Share2 className="w-3.5 h-3.5 text-[#D4AF37]" />
                            <span>Share ({post.shareCount ?? 0})</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Comments Thread */}
                    {showComments && (
                      <div className="pt-2 space-y-2 border-t border-[#302719]/50">
                        {post.comments.map((c) => (
                          <div
                            key={c.id}
                            className="p-2.5 rounded bg-[#050505] border border-[#302719]/80 text-xs space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setProfileModalUserId(c.authorId)}
                                  className="font-semibold text-[#F5F5F5] hover:text-[#F5D76E] cursor-pointer"
                                >
                                  {c.authorName}
                                </button>
                                <span className="font-mono text-[10px] text-[#F5D76E]">{c.authorUid}</span>
                                {c.isOfficialAdmin && (
                                  <span className="px-1 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-mono text-[9px] font-bold">
                                    OFFICIAL
                                  </span>
                                )}
                              </div>
                              <span className="font-mono text-[10px] text-[#A6A6A6]">
                                {new Date(c.createdAt).toLocaleTimeString()}
                              </span>
                            </div>
                            <div className="text-[#E5E5E5]">{c.text}</div>
                          </div>
                        ))}

                        {commentLocked ? (
                          <div className="text-[11px] text-[#FF4D5A] flex items-center gap-1.5">
                            <Lock className="w-3 h-3" />
                            <span>
                              {featurePermissions?.tradersComment?.reason ||
                                'Commenting is locked by Administrator.'}
                            </span>
                          </div>
                        ) : (
                          <form
                            onSubmit={(e) => handleAddComment(post.id, e)}
                            className="flex items-center gap-2"
                          >
                            <input
                              type="text"
                              maxLength={1200}
                              value={commentInputs[post.id] || ''}
                              onChange={(e) =>
                                setCommentInputs((prev) => ({ ...prev, [post.id]: e.target.value }))
                              }
                              placeholder="Write a comment..."
                              className="flex-1 h-8 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                            />
                            <button
                              type="submit"
                              className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer"
                            >
                              Reply
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : tab === 'signals' ? (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {validSignals.length === 0 ? (
            <div className="xl:col-span-2 border border-[#302719] bg-[#0D0D0D] rounded-lg p-8 text-center text-sm text-[#A6A6A6]">
              No VIP trade setups published yet. Generate setups in AI Assistant or AI Analysis and click Share Trade.
            </div>
          ) : (
            validSignals.map((sig) => (
              <SignalCard
                key={sig.id}
                signal={sig}
                onViewOnChart={onViewSignalOnChart}
                onEvaluateSignal={onEvaluateSignal}
              />
            ))
          )}
        </div>
      ) : (
        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-5 space-y-5">
          {/* Single Global Voice Meeting Status Header */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#302719] pb-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2.5 py-0.5 rounded border font-mono text-xs font-bold inline-flex items-center gap-1.5 ${
                    meeting?.status === 'LIVE'
                      ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  <span>{meeting?.status === 'LIVE' ? 'MEETING IS LIVE' : 'MEETING ROOM OFFLINE'}</span>
                </span>
                {meeting?.status === 'LIVE' && (
                  <>
                    <span className="px-2 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] font-mono text-[11px] text-[#F5D76E]">
                      {durationLabel}
                    </span>
                    <span className="font-mono text-xs text-[#A6A6A6] inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5 text-[#D4AF37]" />
                      {meeting.totalActiveCount} connected
                    </span>
                  </>
                )}
              </div>
              <h2 className="font-display text-lg font-bold text-[#F5F5F5]">
                {meeting?.title || 'AH TRADING Global Voice Meeting Room'}
              </h2>
              <p className="text-xs font-mono text-[#A6A6A6]">
                Access: {access?.accessMode || meeting?.accessMode || 'FREE_ALL'} · Security:{' '}
                {access?.securityMode || meeting?.securityMode || 'ALL_USERS'}
                {meeting?.status === 'LIVE' && meeting.hostName
                  ? ` · Host: ${meeting.hostName} (${meeting.hostUid || 'AH'})`
                  : ''}
              </p>
            </div>

            {access && (
              <div className="text-right font-mono text-xs space-y-1">
                {access.complimentaryFree && (
                  <span className="inline-block px-2 py-0.5 rounded bg-[#00D68F]/15 border border-[#00D68F]/40 text-[#00D68F]">
                    Complimentary Free Access Granted
                  </span>
                )}
                {!access.allowed && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#FF4D5A]/15 border border-[#FF4D5A]/40 text-[#FF4D5A]">
                    <Lock className="w-3.5 h-3.5" />
                    <span>{access.reason || 'Access Locked'}</span>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Dual Atomic Voice Call + Video Call Slots */}
          <MeetingPresentationView currentUserId={currentUserId} isAdmin={isAdmin} />

          {/* Microphone Permission Status + Independent Speaker Output Control */}
          <div className="rounded-lg border border-[#302719] bg-[#050505] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span
                className={`px-2 py-0.5 rounded border text-[10px] font-bold inline-flex items-center gap-1 ${
                  micDiagnostics.permissionState === 'requesting'
                    ? 'border-[#D4AF37]/60 bg-[#D4AF37]/20 text-[#F5D76E]'
                    : micDiagnostics.errorCode !== 'NONE' || (inMeeting && !micTrackReady)
                    ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                    : micDiagnostics.permissionState === 'granted'
                    ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                    : 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F5D76E]'
                }`}
              >
                {micDiagnostics.permissionState === 'granted' && micDiagnostics.errorCode === 'NONE' && (!inMeeting || micTrackReady) ? (
                  <Mic className="w-3 h-3" />
                ) : (
                  <AlertTriangle className="w-3 h-3" />
                )}
                <span>
                  MIC:{' '}
                  {micDiagnostics.permissionState === 'requesting'
                    ? 'REQUESTING PERMISSION...'
                    : micDiagnostics.errorCode === 'PERMISSION_DENIED' ||
                      micDiagnostics.errorCode === 'IFRAME_POLICY_BLOCKED'
                    ? 'MICROPHONE DENIED'
                    : micDiagnostics.errorCode === 'NO_MICROPHONE_FOUND'
                    ? 'MICROPHONE UNAVAILABLE'
                    : micDiagnostics.errorCode === 'HARDWARE_IN_USE'
                    ? 'MICROPHONE IN USE'
                    : micDiagnostics.errorCode === 'INSECURE_CONTEXT'
                    ? 'HTTPS REQUIRED'
                    : micDiagnostics.errorCode === 'UNSUPPORTED_API'
                    ? 'BROWSER UNSUPPORTED'
                    : micDiagnostics.errorCode !== 'NONE'
                    ? micDiagnostics.errorCode.replace(/_/g, ' ')
                    : micDiagnostics.permissionState === 'granted'
                    ? inMeeting && micActive
                      ? 'ACTIVE (LIVE)'
                      : inMeeting && micTrackReady && isMuted
                      ? 'GRANTED · MUTED'
                      : inMeeting && !micTrackReady
                      ? 'TRACK INACTIVE'
                      : 'MICROPHONE GRANTED'
                    : 'PERMISSION REQUIRED'}
                </span>
              </span>
              {micDiagnostics.selectedDeviceLabel && (
                <span className="text-[11px] text-[#A6A6A6] truncate max-w-[220px]">
                  {micDiagnostics.selectedDeviceLabel}
                </span>
              )}
              <button
                type="button"
                disabled={testingMic}
                onClick={async () => {
                  setTestingMic(true);
                  try {
                    await retryMicrophonePermission();
                  } finally {
                    setTestingMic(false);
                  }
                }}
                className="h-7 px-2.5 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[11px] text-[#F5D76E] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`w-3 h-3 ${testingMic ? 'animate-spin' : ''}`} />
                <span>{testingMic ? 'Checking Mic...' : 'Retry Mic Permission'}</span>
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setSpeakerVolume(speakerVolume > 0 ? 0 : 0.9)}
                title={speakerVolume > 0 ? 'Mute meeting speaker audio' : 'Unmute meeting speaker audio'}
                className="h-7 px-2 rounded border border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
              >
                {speakerVolume <= 0 ? (
                  <VolumeX className="w-3.5 h-3.5 text-[#FF4D5A]" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-[#00D68F]" />
                )}
                <span className="text-[10px]">SPEAKER {Math.round(speakerVolume * 100)}%</span>
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={speakerVolume}
                onChange={(e) => setSpeakerVolume(Number(e.target.value))}
                aria-label="Meeting speaker volume"
                className="w-20 accent-[#D4AF37] cursor-pointer"
              />
            </div>

            {(audioInputDevices.length > 0 || (sinkIdSupported && audioOutputDevices.length > 0)) && (
              <div className="w-full pt-2 mt-1 border-t border-[#302719]/70 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {audioInputDevices.length > 0 && (
                  <label className="flex items-center gap-2 text-[11px] text-[#A6A6A6] min-w-0">
                    <span className="shrink-0 text-[#D4AF37]">MIC INPUT:</span>
                    <select
                      aria-label="Select microphone input device"
                      value={selectedMicDeviceId}
                      onChange={(e) => void selectMicDevice(e.target.value)}
                      className="flex-1 min-w-0 h-7 px-2 rounded border border-[#302719] bg-[#0D0D0D] text-[11px] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    >
                      <option value="">System Default Microphone</option>
                      {audioInputDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {sinkIdSupported && audioOutputDevices.length > 0 && (
                  <label className="flex items-center gap-2 text-[11px] text-[#A6A6A6] min-w-0">
                    <span className="shrink-0 text-[#D4AF37]">SPEAKER OUT:</span>
                    <select
                      aria-label="Select speaker output device"
                      value={selectedSpeakerDeviceId}
                      onChange={(e) => void selectSpeakerDevice(e.target.value)}
                      className="flex-1 min-w-0 h-7 px-2 rounded border border-[#302719] bg-[#0D0D0D] text-[11px] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    >
                      <option value="">System Default Speaker</option>
                      {audioOutputDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
          </div>

          {(actionError || micPermissionError || micDiagnostics.errorMessage) && (
            <div className="p-3.5 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-xs font-mono text-[#FF4D5A] space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1.5">
                  <div className="font-bold">
                    {micPermissionError || micDiagnostics.errorMessage || actionError}
                  </div>
                  {micDiagnostics.guidance && (
                    <div className="text-[11px] text-[#F5D76E] leading-relaxed">
                      {micDiagnostics.guidance}
                    </div>
                  )}
                  {(micDiagnostics.errorCode === 'PERMISSION_DENIED' ||
                    micDiagnostics.errorCode === 'IFRAME_POLICY_BLOCKED' ||
                    micDiagnostics.permissionState === 'denied') && (
                    <ul className="text-[11px] text-[#F5F5F5]/90 list-disc list-inside space-y-0.5 pt-0.5">
                      <li>Chrome Site Settings: Tap the lock/tune icon in the address bar → Permissions → Microphone → Allow.</li>
                      <li>Android OS Settings: Android Settings → Apps → Chrome → Permissions → Microphone → Allow.</li>
                    </ul>
                  )}
                </div>
                <button type="button" onClick={clearErrors} className="cursor-pointer shrink-0">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {(micPermissionError || micDiagnostics.errorCode !== 'NONE') && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={testingMic}
                    onClick={async () => {
                      setTestingMic(true);
                      try {
                        await retryMicrophonePermission();
                      } finally {
                        setTestingMic(false);
                      }
                    }}
                    className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${testingMic ? 'animate-spin' : ''}`} />
                    <span>RETRY PERMISSION</span>
                  </button>
                  <span className="text-[10px] text-[#A6A6A6]">
                    Voice messages and call ringtone preferences remain available in Settings.
                  </span>
                </div>
              )}
            </div>
          )}

          {inMeeting && remoteAudioBlocked && (
            <div className="p-3.5 rounded border border-[#D4AF37]/60 bg-[#1A1508] text-xs font-mono text-[#F5D76E] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-bold">Remote speaker audio paused by browser autoplay policy</div>
                <div className="text-[11px] text-[#A6A6A6]">
                  Tap below to enable live incoming voice audio from other participants.
                </div>
              </div>
              <button
                type="button"
                onClick={() => void enableRemoteAudioPlayback()}
                className="h-8 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>TAP TO ENABLE SPEAKER AUDIO</span>
              </button>
            </div>
          )}

          {/* Action / Start / Join / In-Meeting Controls */}
          {!inMeeting ? (
            <div className="rounded-lg border border-[#302719] bg-[#050505] p-4 flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[#A6A6A6]">
              <span>
                {callLifecycleStage === 'ENDED' ? (
                  <strong className="text-[#F5D76E]">Call Ended.</strong>
                ) : (
                  <>
                    Use the <strong className="text-[#F5D76E]">Voice Call</strong> or{' '}
                    <strong className="text-[#F5D76E]">Video Call</strong> cards above to start or join a live call.
                  </>
                )}
              </span>
              <span className="text-[11px] text-[#7A7A7A]">
                Video Call requests camera permission first before opening the video room.
              </span>
            </div>
          ) : (
            <div
              className={`rounded-lg border p-4 flex flex-wrap items-center justify-between gap-3 ${
                callLifecycleStage === 'FAILED' || roomConnectionStatus === 'FAILED' || !micTrackReady
                  ? 'border-[#FF4D5A]/60 bg-[#1B0D10]'
                  : callLifecycleStage === 'RECONNECTING' || roomConnectionStatus === 'RECONNECTING'
                  ? 'border-[#FBBF24]/50 bg-[#181307]'
                  : callLifecycleStage === 'CONNECTED'
                  ? 'border-[#00D68F]/50 bg-[#07140F]'
                  : 'border-[#D4AF37]/50 bg-[#14110B]'
              }`}
            >
              <div className="space-y-1 text-xs font-mono">
                <div
                  className={`font-bold flex items-center gap-2 ${
                    callLifecycleStage === 'FAILED' || roomConnectionStatus === 'FAILED' || !micTrackReady
                      ? 'text-[#FF4D5A]'
                      : callLifecycleStage === 'RECONNECTING' || roomConnectionStatus === 'RECONNECTING'
                      ? 'text-[#FBBF24]'
                      : callLifecycleStage === 'CONNECTED'
                      ? 'text-[#00D68F]'
                      : 'text-[#F5D76E]'
                  }`}
                >
                  {callLifecycleStage === 'FAILED' || roomConnectionStatus === 'FAILED' || !micTrackReady ? (
                    <MicOff className="w-4 h-4" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                  <span>
                    {activeMeetingType === 'VIDEO' ? 'VIDEO CALL' : 'VOICE CALL'} ·{' '}
                    {formatCallLifecycleLabel(callLifecycleStage).toUpperCase()}
                  </span>
                </div>
                <div className="text-[#A6A6A6]">
                  Audio Pipeline:{' '}
                  <span
                    className={
                      rtcStats.voiceAudioPipelineState === 'AUDIO_PLAYING'
                        ? 'text-[#00D68F] font-bold'
                        : rtcStats.voiceAudioPipelineState === 'FAILED'
                        ? 'text-[#FF4D5A] font-bold'
                        : 'text-[#F5D76E] font-bold'
                    }
                  >
                    {formatVoiceAudioPipelineLabel(rtcStats.voiceAudioPipelineState)}
                  </span>
                </div>
                {rtcStats.lastConnectionError && (
                  <div className="text-[11px] text-[#FF4D5A] break-words">
                    Error: {rtcStats.lastConnectionError}
                  </div>
                )}
                {rtcStats.lastAudioPlayError && (
                  <div className="text-[11px] text-[#FF4D5A] break-words">
                    Playback Error: {rtcStats.lastAudioPlayError}
                  </div>
                )}
                {!rtcStats.turnConfigured && (
                  <div className="text-[10px] text-[#F5D76E]">
                    TURN Relay: NOT CONFIGURED (STUN-only mode — cross-network calls may fail)
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#A6A6A6]">
                  <span>Peers: {rtcStats.connectedPeers}/{rtcStats.peerCount}</span>
                  <span>WebRTC: {rtcStats.webrtcConnectionState}</span>
                  <span>ICE: {rtcStats.iceConnectionState}</span>
                  {rtcStats.iceCandidatePair && <span>Pair: {rtcStats.iceCandidatePair}</span>}
                  <span>TX: {rtcStats.outboundAudioPackets} pkt / {rtcStats.outboundAudioBytes} B</span>
                  <span>RX: {rtcStats.inboundAudioPackets} pkt / {rtcStats.inboundAudioBytes} B</span>
                  <span>Lvl TX/RX: {Math.round((rtcStats.localAudioLevel || 0) * 100)}%/{Math.round((rtcStats.remoteAudioLevel || 0) * 100)}%</span>
                  <span>Dir: {rtcStats.audioTransceiverDirection || 'none'}</span>
                  <span>Playback: {rtcStats.audioPlaybackState}</span>
                  <span>Codec: {rtcStats.codec || 'OPUS (AEC/NS/AGC)'}</span>
                  <span>RTT: {rtcStats.avgRttMs !== null ? `${rtcStats.avgRttMs} ms` : '—'}</span>
                  <span>Jitter: {rtcStats.jitterMs !== null ? `${rtcStats.jitterMs} ms` : '—'}</span>
                  <span>Bitrate: {rtcStats.bitrateKbps !== null ? `${rtcStats.bitrateKbps} kbps` : '—'}</span>
                  <span>Loss: {rtcStats.packetsLost}</span>
                  {activeMeetingType === 'VIDEO' && (
                    <span>Frames: {rtcStats.inboundVideoFrames} ({rtcStats.inboundVideoFramesReceived} rx)</span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(callLifecycleStage === 'FAILED' || roomConnectionStatus === 'FAILED') && (
                  <button
                    type="button"
                    disabled={retryingConnection}
                    onClick={async () => {
                      setRetryingConnection(true);
                      try {
                        await retryPeerConnections();
                      } finally {
                        setRetryingConnection(false);
                      }
                    }}
                    className="h-9 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                    <span>{retryingConnection ? 'RETRYING...' : 'RETRY CONNECTION'}</span>
                  </button>
                )}
                {!micTrackReady && (
                  <button
                    type="button"
                    disabled={testingMic}
                    onClick={async () => {
                      setTestingMic(true);
                      try {
                        await retryMicrophonePermission();
                      } finally {
                        setTestingMic(false);
                      }
                    }}
                    className="h-9 px-3.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${testingMic ? 'animate-spin' : ''}`} />
                    <span>RETRY MIC</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void toggleMute()}
                  className={`h-9 px-4 rounded border text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                    isMuted || !micTrackReady
                      ? 'border-[#FF4D5A] bg-[#FF4D5A]/20 text-[#FF4D5A]'
                      : 'border-[#00D68F] bg-[#00D68F]/20 text-[#00D68F]'
                  }`}
                >
                  {isMuted || !micTrackReady ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  <span>{isMuted || !micTrackReady ? 'UNMUTE' : 'MUTE'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void leaveMeeting()}
                  className="h-9 px-4 rounded border border-[#FF4D5A]/60 bg-[#1B0D10] hover:bg-[#FF4D5A]/20 text-[#FF4D5A] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <PhoneOff className="w-3.5 h-3.5" />
                  <span>LEAVE MEETING</span>
                </button>

                {(meeting?.hostTraderId === currentUserId || isAdmin) && (
                  <button
                    type="button"
                    onClick={() => void endMeeting()}
                    className="h-9 px-4 rounded bg-[#FF4D5A] hover:bg-[#FF6B76] text-[#050505] text-xs font-mono font-bold cursor-pointer"
                  >
                    END MEETING
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Real Connected Voice Participants */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs font-mono text-[#A6A6A6]">
              <span className="text-[#F5D76E] font-semibold">
                LIVE VOICE PARTICIPANTS ({meeting?.participants.length || 0})
              </span>
              {meeting?.meetingId && <span>SESSION: {meeting.meetingId}</span>}
            </div>

            {!meeting || meeting.participants.length === 0 ? (
              <div className="rounded border border-[#302719] bg-[#050505] p-6 text-center text-xs font-mono text-[#A6A6A6]">
                No voice participants are currently inside the Meeting Room.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {meeting.participants.map((p) => {
                  const isMe = p.traderId === currentUserId;
                  const rtcState = isMe
                    ? roomConnectionStatus.toLowerCase()
                    : peerStates[p.traderId];
                  const activeVoice = p.speaking && p.micState === 'MIC_ON';
                  return (
                    <div
                      key={p.traderId}
                      className={`rounded-lg border p-3.5 flex items-center justify-between gap-3 transition-colors ${
                        activeVoice
                          ? 'border-[#00D68F] bg-[#0B1C16]'
                          : isMe
                          ? 'border-[#D4AF37]/60 bg-[#14110B]'
                          : 'border-[#302719] bg-[#050505]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {p.avatarUrl ? (
                          <img
                            src={p.avatarUrl}
                            alt={p.displayName}
                            className="w-10 h-10 rounded-full object-cover border border-[#D4AF37]"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-[#1A1710] border border-[#D4AF37]/60 flex items-center justify-center font-mono text-xs font-bold text-[#F5D76E] shrink-0">
                            {p.displayName.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-[#F5F5F5] truncate">
                              {p.displayName} {isMe ? '(You)' : ''}
                            </span>
                            {p.isHost && (
                              <span className="px-1.5 py-0.2 rounded bg-[#D4AF37] text-[#050505] font-mono text-[9px] font-bold">
                                HOST
                              </span>
                            )}
                            {p.isAdmin && (
                              <span className="px-1.5 py-0.2 rounded border border-[#D4AF37]/50 text-[#F5D76E] font-mono text-[9px]">
                                ADMIN
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-mono text-[#A6A6A6] mt-0.5 truncate">
                            {p.ahUid} · {rtcState ? `WebRTC ${rtcState}` : p.connectionStatus}
                          </div>
                        </div>
                      </div>

                      <div
                        className={`shrink-0 px-2 py-1 rounded border text-[10px] font-mono inline-flex items-center gap-1 ${
                          p.micState === 'MIC_ON'
                            ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                            : 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                        }`}
                      >
                        {p.micState === 'MIC_ON' ? <Mic className="w-3 h-3" /> : <MicOff className="w-3 h-3" />}
                        <span>{p.micState === 'MIC_ON' ? (activeVoice ? 'SPEAKING' : 'MIC') : 'MUTED'}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit My Published Post Modal */}
      {editingPost && (
        <div
          className="fixed inset-0 z-[110] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit published post"
          onClick={(e) => {
            if (e.target === e.currentTarget && !editSaving) setEditingPost(null);
          }}
        >
          <form
            onSubmit={handleSaveEditedPost}
            className="w-full max-w-xl rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-[#302719] pb-3">
              <h2 className="font-display text-sm font-bold text-[#F5D76E] flex items-center gap-2">
                <Pencil className="w-4 h-4 text-[#D4AF37]" />
                <span>EDIT PUBLISHED POST</span>
              </h2>
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setEditingPost(null)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {editingPost.category !== 'ANNOUNCEMENT' && (
              <div className="flex flex-wrap items-center gap-1.5">
                {(['DISCUSSION', 'ANALYSIS', 'TRADE_IDEA'] as TradersPostCategory[]).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setEditCategory(cat)}
                    className={`h-6 px-2.5 rounded text-[10px] font-mono border cursor-pointer ${
                      editCategory === cat
                        ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    {cat.replace('_', ' ')}
                  </button>
                ))}
              </div>
            )}

            <div>
              <label className="block text-[11px] font-mono text-[#A6A6A6] mb-1">Headline (Optional)</label>
              <input
                type="text"
                maxLength={140}
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono text-[#A6A6A6] mb-1">Post Content / Caption</label>
              <textarea
                rows={4}
                maxLength={4000}
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                className="w-full p-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
            </div>

            {editMediaItems.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-mono text-[#A6A6A6]">
                  Attachments ({editMediaItems.length})
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {editMediaItems.map((item, idx) => (
                    <div
                      key={item.id || `${item.url}-${idx}`}
                      className="flex items-center justify-between gap-2 p-2 rounded bg-[#050505] border border-[#302719]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {item.kind === 'image' ? (
                          <img src={item.url} alt="Attachment" className="w-9 h-9 rounded object-cover" />
                        ) : item.kind === 'video' ? (
                          <Film className="w-5 h-5 text-[#D4AF37] shrink-0" />
                        ) : (
                          <Mic className="w-5 h-5 text-[#00D68F] shrink-0" />
                        )}
                        <span className="text-[11px] text-[#F5F5F5] truncate">
                          {item.filename || item.kind}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setEditMediaItems((prev) => prev.filter((_, itemIdx) => itemIdx !== idx))
                        }
                        className="text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={editImageInputRef}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => void handleUploadGalleryFiles(e, 'edit')}
                className="hidden"
              />
              <button
                type="button"
                disabled={editUploading || imageUploadLocked}
                onClick={() => editImageInputRef.current?.click()}
                className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <ImagePlus className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>{editUploading ? 'Uploading...' : 'Add Photos'}</span>
              </button>

              <input
                ref={editVideoInputRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                onChange={(e) => void handleUploadGalleryFiles(e, 'edit')}
                className="hidden"
              />
              <button
                type="button"
                disabled={editUploading || imageUploadLocked}
                onClick={() => editVideoInputRef.current?.click()}
                className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Film className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Add Video</span>
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#302719]">
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setEditingPost(null)}
                className="h-9 px-4 rounded border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSaving || editUploading}
                className="h-9 px-5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                {editSaving ? 'Saving Changes...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {confirmDeletePost && (
        <div
          className="fixed inset-0 z-[115] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm post deletion"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingPost) setConfirmDeletePost(null);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-[#FF4D5A]/60 bg-[#0D0D0D] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 text-sm font-display font-bold text-[#FF4D5A]">
              <AlertTriangle className="w-4 h-4" />
              <span>DELETE PUBLISHED POST?</span>
            </div>
            <p className="text-xs text-[#E5E5E5] leading-relaxed">
              This post, its comments, reactions, and any attached photos, gallery videos, or voice recordings will be permanently removed from AH TRADERS and cannot be recovered.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#302719]">
              <button
                type="button"
                disabled={deletingPost}
                onClick={() => setConfirmDeletePost(null)}
                className="h-9 px-4 rounded border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingPost}
                onClick={() => void handleConfirmDeletePost()}
                className="h-9 px-4 rounded bg-[#FF4D5A] hover:bg-[#FF6B76] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deletingPost ? 'Deleting...' : 'Delete Permanently'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Photo Lightbox */}
      {lightboxState && (
        <TradersPhotoViewerModal
          photos={lightboxState.photos}
          initialIndex={lightboxState.initialIndex}
          downloadLocked={imageDownloadLocked}
          downloadLockedReason={featurePermissions?.tradersImageDownload?.reason}
          onDownload={(item) => void handleDownloadMedia(item, 'lightbox')}
          onClose={() => setLightboxState(null)}
        />
      )}

      {/* Public Trader Profile Modal */}
      {profileModalUserId && (
        <TraderProfileModal
          targetTraderId={profileModalUserId}
          currentUserId={myId}
          onClose={() => setProfileModalUserId(null)}
          onFollowChanged={(targetTraderId, following) => {
            setFollowingIds((prev) => {
              const next = new Set(prev);
              if (following) next.add(targetTraderId);
              else next.delete(targetTraderId);
              return next;
            });
            void refreshSocialState();
          }}
          onJumpToPost={(post) => {
            setTab('feed');
            setCategoryFilter('ALL');
            setTimeout(() => {
              postRefs.current[post.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 120);
          }}
        />
      )}
    </div>
  );
}
