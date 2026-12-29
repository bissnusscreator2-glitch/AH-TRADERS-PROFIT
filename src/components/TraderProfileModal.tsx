import React, { useEffect, useState } from 'react';
import {
  BadgeCheck,
  Eye,
  Heart,
  ShieldCheck,
  User,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { TraderSocialProfile, TradersPost } from '../types/trading';

interface TraderProfileModalProps {
  targetTraderId: string;
  currentUserId: string;
  onClose: () => void;
  onFollowChanged?: (targetTraderId: string, following: boolean) => void;
  onJumpToPost?: (post: TradersPost) => void;
}

export default function TraderProfileModal({
  targetTraderId,
  currentUserId,
  onClose,
  onFollowChanged,
  onJumpToPost,
}: TraderProfileModalProps) {
  const [activeTargetId, setActiveTargetId] = useState(targetTraderId);
  const [profile, setProfile] = useState<TraderSocialProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [followBusy, setFollowBusy] = useState(false);
  const [error, setError] = useState('');
  const [subTab, setSubTab] = useState<'posts' | 'followers' | 'following'>('posts');

  useEffect(() => {
    setActiveTargetId(targetTraderId);
    setSubTab('posts');
  }, [targetTraderId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    apiFetch<{ profile: TraderSocialProfile }>(`/api/traders/users/${encodeURIComponent(activeTargetId)}`)
      .then((res) => {
        if (active) setProfile(res.profile);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load trader profile');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeTargetId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleToggleFollow = async () => {
    if (!profile || profile.isOwnProfile || followBusy) return;
    setFollowBusy(true);
    setError('');
    try {
      const res = await apiFetch<{
        isFollowing?: boolean;
        following?: boolean;
        targetFollowersCount: number;
      }>(`/api/traders/follow/${encodeURIComponent(profile.traderId)}`, {
        method: 'POST',
      });
      const nextFollowing = Boolean(res.isFollowing ?? res.following);
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              isFollowing: nextFollowing,
              followersCount: res.targetFollowersCount,
            }
          : prev
      );
      onFollowChanged?.(profile.traderId, nextFollowing);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Follow action failed');
    } finally {
      setFollowBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Trader public profile"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-[#D4AF37]/50 bg-[#0D0D0D] overflow-hidden shadow-2xl">
        {/* Top Bar */}
        <div className="px-5 py-3.5 border-b border-[#302719] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-display font-bold text-[#F5D76E]">
            <Users className="w-4 h-4 text-[#D4AF37]" />
            <span>TRADER PROFILE</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Close</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="py-12 text-center text-xs font-mono text-[#A6A6A6]">
              Loading trader profile &amp; analytics...
            </div>
          ) : error && !profile ? (
            <div className="p-4 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-xs text-[#FF4D5A]">
              {error}
            </div>
          ) : profile ? (
            <>
              {error && (
                <div className="p-3 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-xs text-[#FF4D5A]">
                  {error}
                </div>
              )}

              {/* Identity + Follow CTA */}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  {profile.avatarUrl ? (
                    <img
                      src={profile.avatarUrl}
                      alt={profile.displayName}
                      className="w-14 h-14 rounded-full object-cover border-2 border-[#D4AF37]"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-full bg-[#1A1710] border-2 border-[#D4AF37]/60 flex items-center justify-center shrink-0">
                      {profile.ahUid === 'AH-ADMIN' ? (
                        <ShieldCheck className="w-6 h-6 text-[#D4AF37]" />
                      ) : (
                        <User className="w-6 h-6 text-[#D4AF37]" />
                      )}
                    </div>
                  )}
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="text-base font-bold text-[#F5F5F5] truncate">{profile.displayName}</h2>
                      {profile.ahUid === 'AH-ADMIN' && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-mono text-[9px] font-bold">
                          <BadgeCheck className="w-3 h-3" /> OFFICIAL
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#A6A6A6]">
                      <span className="px-1.5 py-0.5 rounded bg-[#141414] border border-[#302719] text-[#F5D76E]">
                        {profile.ahUid}
                      </span>
                    </div>
                  </div>
                </div>

                {!profile.isOwnProfile && profile.traderId !== currentUserId && (
                  <button
                    type="button"
                    disabled={followBusy}
                    onClick={() => void handleToggleFollow()}
                    className={`h-9 px-4 rounded text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                      profile.isFollowing
                        ? 'border border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] hover:border-[#FF4D5A] hover:text-[#FF4D5A]'
                        : 'bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505]'
                    }`}
                  >
                    {profile.isFollowing ? (
                      <>
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>Following</span>
                      </>
                    ) : (
                      <>
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>Follow</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              {profile.bio && (
                <p className="text-xs text-[#E5E5E5] bg-[#050505] border border-[#302719] rounded-md p-3 leading-relaxed">
                  {profile.bio}
                </p>
              )}

              {/* TikTok-style Analytics Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => setSubTab('followers')}
                  className="p-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-center cursor-pointer"
                >
                  <div className="text-base font-mono font-bold text-[#F5D76E]">
                    {profile.followersCount}
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] uppercase">Followers</div>
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab('following')}
                  className="p-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-center cursor-pointer"
                >
                  <div className="text-base font-mono font-bold text-[#F5F5F5]">
                    {profile.followingCount}
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] uppercase">Following</div>
                </button>
                <div className="p-2.5 rounded-lg border border-[#302719] bg-[#050505] text-center">
                  <div className="text-base font-mono font-bold text-[#00D68F] inline-flex items-center gap-1 justify-center">
                    <Eye className="w-3.5 h-3.5" />
                    <span>{profile.totalViews}</span>
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] uppercase">Total Views</div>
                </div>
                <div className="p-2.5 rounded-lg border border-[#302719] bg-[#050505] text-center">
                  <div className="text-base font-mono font-bold text-[#FF4D5A] inline-flex items-center gap-1 justify-center">
                    <Heart className="w-3.5 h-3.5" />
                    <span>{profile.totalLikes}</span>
                  </div>
                  <div className="text-[10px] font-mono text-[#A6A6A6] uppercase">Total Likes</div>
                </div>
              </div>

              {/* Sub Tabs */}
              <div className="flex items-center gap-1.5 border-b border-[#302719] pb-2">
                {(['posts', 'followers', 'following'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setSubTab(t)}
                    className={`h-7 px-3 rounded text-xs font-mono cursor-pointer ${
                      subTab === t
                        ? 'bg-[#D4AF37] text-[#050505] font-bold'
                        : 'bg-[#050505] border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5]'
                    }`}
                  >
                    {t === 'posts'
                      ? `Posts (${profile.posts.length})`
                      : t === 'followers'
                      ? `Followers (${profile.followers.length})`
                      : `Following (${profile.following.length})`}
                  </button>
                ))}
              </div>

              {/* Tab Content */}
              {subTab === 'posts' && (
                <div className="space-y-2.5">
                  {profile.posts.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#A6A6A6] border border-[#302719] rounded bg-[#050505]">
                      No published posts yet.
                    </div>
                  ) : (
                    profile.posts.map((post) => (
                      <div
                        key={post.id}
                        className="p-3 rounded-lg border border-[#302719] bg-[#050505] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#A6A6A6]">
                          <span className="text-[#F5D76E] font-bold">{post.category.replace('_', ' ')}</span>
                          <span>{new Date(post.createdAt).toLocaleString()}</span>
                        </div>
                        {post.title && <div className="text-xs font-bold text-[#F5D76E]">{post.title}</div>}
                        {post.text && <div className="text-xs text-[#E5E5E5] line-clamp-3">{post.text}</div>}
                        <div className="flex items-center justify-between pt-1 text-[11px] font-mono text-[#A6A6A6]">
                          <div className="flex items-center gap-3">
                            <span>{post.viewCount ?? 0} views</span>
                            <span>{post.likes.length} likes</span>
                            <span>{post.comments.length} comments</span>
                          </div>
                          {onJumpToPost && (
                            <button
                              type="button"
                              onClick={() => {
                                onJumpToPost(post);
                                onClose();
                              }}
                              className="text-[#F5D76E] hover:underline cursor-pointer"
                            >
                              Open in Feed →
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {subTab === 'followers' && (
                <div className="space-y-2">
                  {profile.followers.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#A6A6A6] border border-[#302719] rounded bg-[#050505]">
                      No followers yet.
                    </div>
                  ) : (
                    profile.followers.map((u) => (
                      <button
                        key={u.traderId}
                        type="button"
                        onClick={() => {
                          setActiveTargetId(u.traderId);
                          setSubTab('posts');
                        }}
                        className="w-full p-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] flex items-center justify-between gap-3 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {u.avatarUrl ? (
                            <img
                              src={u.avatarUrl}
                              alt={u.displayName}
                              className="w-8 h-8 rounded-full object-cover border border-[#D4AF37]/60"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-[#1A1710] border border-[#302719] flex items-center justify-center">
                              <User className="w-4 h-4 text-[#D4AF37]" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#F5F5F5] truncate">{u.displayName}</div>
                            <div className="text-[10px] font-mono text-[#F5D76E]">{u.ahUid}</div>
                          </div>
                        </div>
                        <span className="text-[11px] font-mono text-[#A6A6A6]">View Profile →</span>
                      </button>
                    ))
                  )}
                </div>
              )}

              {subTab === 'following' && (
                <div className="space-y-2">
                  {profile.following.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#A6A6A6] border border-[#302719] rounded bg-[#050505]">
                      Not following any traders yet.
                    </div>
                  ) : (
                    profile.following.map((u) => (
                      <button
                        key={u.traderId}
                        type="button"
                        onClick={() => {
                          setActiveTargetId(u.traderId);
                          setSubTab('posts');
                        }}
                        className="w-full p-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] flex items-center justify-between gap-3 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {u.avatarUrl ? (
                            <img
                              src={u.avatarUrl}
                              alt={u.displayName}
                              className="w-8 h-8 rounded-full object-cover border border-[#D4AF37]/60"
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-[#1A1710] border border-[#302719] flex items-center justify-center">
                              <User className="w-4 h-4 text-[#D4AF37]" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#F5F5F5] truncate">{u.displayName}</div>
                            <div className="text-[10px] font-mono text-[#F5D76E]">{u.ahUid}</div>
                          </div>
                        </div>
                        <span className="text-[11px] font-mono text-[#A6A6A6]">View Profile →</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
