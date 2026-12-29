import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Clock,
  Copy,
  Download,
  Lock,
  Save,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';
import type {
  EffectiveUserFeatureState,
  FeatureLockRule,
  SectionEvaluationResult,
} from '../types/admin';
import type { TradingAccountType } from '../types/mt5';
import type { TraderAnalyticsSummary, UserProfileData } from '../types/trading';
import { apiFetch } from '../lib/api';
import {
  clearOfflineRememberMe,
  saveOfflineSecurityEnvelope,
  type OfflinePinVerifier,
} from '../lib/offlineAuth';
import AccountSecuritySettings from './auth/AccountSecuritySettings';
import UserSubscriptionPanel from './UserSubscriptionPanel';
import UserBinanceRealAccountPanel from './UserBinanceRealAccountPanel';
import { exportTraderProfileCardPng } from '../lib/profileCardExporter';
import IdentityCardGateModal from './IdentityCardGateModal';

interface YourProfileViewProps {
  profile: UserProfileData | null;
  activeTradingAccount?: TradingAccountType;
  featurePermissions?: EffectiveUserFeatureState;
  activeLocks?: FeatureLockRule[];
  tradersSectionAccess?: SectionEvaluationResult;
  onProfileUpdated: (profile: UserProfileData) => void;
  onOpenTraders?: () => void;
}

const FEATURE_LABELS: Record<string, string> = {
  profileEdit: 'Edit Profile Info',
  profileAvatar: 'Upload / Change Profile Photo',
  profileDisplayName: 'Change Display Name',
  tradersPost: 'Create TRADERS Posts',
  tradersComment: 'Comment in TRADERS',
  tradersLike: 'Like Posts in TRADERS',
  tradersImageUpload: 'Upload Images in TRADERS',
  tradersImageDownload: 'Download Images in TRADERS',
};

function formatCountdown(expiresAt?: string | null): string {
  if (!expiresAt) return 'Permanent';
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Expired (refreshing)';
  const mins = Math.floor(diffMs / 60_000);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h left`;
  if (hours > 0) return `${hours}h ${mins % 60}m left`;
  return `${Math.max(1, mins)}m left`;
}

export default function YourProfileView({
  profile,
  activeTradingAccount = 'DEMO',
  featurePermissions,
  activeLocks = [],
  tradersSectionAccess,
  onProfileUpdated,
  onOpenTraders,
}: YourProfileViewProps) {
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [bio, setBio] = useState(profile?.bio || '');
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [copiedUid, setCopiedUid] = useState(false);
  const [showIdentityCardModal, setShowIdentityCardModal] = useState(false);
  const [copiedChatLink, setCopiedChatLink] = useState(false);
  const [analytics, setAnalytics] = useState<TraderAnalyticsSummary | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [downloadingCard, setDownloadingCard] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pinEnabled, setPinEnabled] = useState(true);
  const [hasCustomPin, setHasCustomPin] = useState(false);
  const [globalPinActive, setGlobalPinActive] = useState(false);
  const [rememberMePreferred, setRememberMePreferred] = useState(true);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmNewPin, setConfirmNewPin] = useState('');
  const [pinSaving, setPinSaving] = useState(false);
  const [pinNotice, setPinNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!profile) return;
    setDisplayName(profile.displayName || '');
    setBio(profile.bio || '');
    apiFetch<{ analytics: TraderAnalyticsSummary }>('/api/traders/analytics/me')
      .then((res) => {
        if (res?.analytics) setAnalytics(res.analytics);
      })
      .catch(() => {});

    const loadPinSecurity = () => {
      apiFetch<{
        security: {
          userPinEnabled: boolean;
          hasCustomPin: boolean;
          rememberMePreferred: boolean;
          globalPinEnabled: boolean;
          effectiveMode: 'GLOBAL' | 'USER' | 'NONE';
          effectivePinRequired: boolean;
          policyVersion: number;
        };
      }>('/api/user/security/pin')
        .then((res) => {
          if (res?.security) {
            setPinEnabled(res.security.userPinEnabled);
            setHasCustomPin(res.security.hasCustomPin);
            setRememberMePreferred(res.security.rememberMePreferred);
            setGlobalPinActive(res.security.globalPinEnabled);
            saveOfflineSecurityEnvelope({
              globalPinLocked: res.security.globalPinEnabled,
              userPinEnabled: res.security.userPinEnabled,
              pinRequired: res.security.effectivePinRequired,
              mode: res.security.effectiveMode,
              policyVersion: res.security.policyVersion,
            });
          }
        })
        .catch(() => {});
    };

    loadPinSecurity();
    window.addEventListener('ah:pin-policy-updated', loadPinSecurity);
    return () => window.removeEventListener('ah:pin-policy-updated', loadPinSecurity);
  }, [profile]);

  const handleUpdatePinSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinSaving(true);
    setPinNotice(null);

    if (!globalPinActive && newPin.trim()) {
      if (!/^\d{4,12}$/.test(newPin.trim())) {
        setPinNotice({ type: 'err', text: 'New Access PIN must be 4 to 12 numeric digits.' });
        setPinSaving(false);
        return;
      }
      if (newPin.trim() !== confirmNewPin.trim()) {
        setPinNotice({ type: 'err', text: 'New PIN and confirmation do not match.' });
        setPinSaving(false);
        return;
      }
    }

    try {
      const payload: Record<string, unknown> = {
        rememberMePreferred,
      };
      if (!globalPinActive) {
        payload.pinEnabled = pinEnabled;
        if (currentPin.trim()) payload.currentPin = currentPin.trim();
        if (newPin.trim()) payload.newPin = newPin.trim();
      }

      const res = await apiFetch<{
        security: {
          userPinEnabled: boolean;
          hasCustomPin: boolean;
          rememberMePreferred: boolean;
          globalPinEnabled: boolean;
          effectiveMode: 'GLOBAL' | 'USER' | 'NONE';
          effectivePinRequired: boolean;
          policyVersion: number;
        };
        offlinePinVerifier?: OfflinePinVerifier;
      }>('/api/user/security/pin', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setPinEnabled(res.security.userPinEnabled);
      setHasCustomPin(res.security.hasCustomPin);
      setRememberMePreferred(res.security.rememberMePreferred);
      setGlobalPinActive(res.security.globalPinEnabled);
      setCurrentPin('');
      setNewPin('');
      setConfirmNewPin('');
      if (!res.security.rememberMePreferred) {
        clearOfflineRememberMe();
      }
      saveOfflineSecurityEnvelope({
        globalPinLocked: res.security.globalPinEnabled,
        userPinEnabled: res.security.userPinEnabled,
        pinRequired: res.security.effectivePinRequired,
        mode: res.security.effectiveMode,
        policyVersion: res.security.policyVersion,
        ...(res.offlinePinVerifier ? { offlinePinVerifier: res.offlinePinVerifier } : {}),
      });
      setPinNotice({ type: 'ok', text: 'App Security / Access PIN preferences updated successfully.' });
    } catch (err) {
      setPinNotice({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update Access PIN settings.' });
    } finally {
      setPinSaving(false);
    }
  };

  if (!profile) {
    return (
      <div className="max-w-3xl border border-[#302719] bg-[#0D0D0D] rounded-lg p-8 text-center text-sm text-[#A6A6A6]">
        Loading your trader profile...
      </div>
    );
  }

  const editLocked = Boolean(featurePermissions?.profileEdit?.locked);
  const nameLocked = editLocked || Boolean(featurePermissions?.profileDisplayName?.locked);
  const avatarLocked = editLocked || Boolean(featurePermissions?.profileAvatar?.locked);

  const editLockReason =
    featurePermissions?.profileEdit?.reason ||
    featurePermissions?.profileDisplayName?.reason ||
    featurePermissions?.profileAvatar?.reason;

  const handleCopyUid = () => {
    if (!profile.ahUid) return;
    navigator.clipboard?.writeText(profile.ahUid);
    setCopiedUid(true);
    setTimeout(() => setCopiedUid(false), 1800);
  };

  const handleCopyShareChatLink = () => {
    if (!profile.ahUid) return;
    const url = `${window.location.origin}/?tab=vipchat&uid=${encodeURIComponent(profile.ahUid)}`;
    navigator.clipboard?.writeText(url);
    setCopiedChatLink(true);
    setTimeout(() => setCopiedChatLink(false), 2000);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editLocked) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const payload: Record<string, string> = { bio };
      if (!nameLocked) payload.displayName = displayName;
      const res = await apiFetch<{ profile: UserProfileData }>('/api/profile/me', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      onProfileUpdated(res.profile);
      setStatusMsg({ type: 'ok', text: 'Your profile has been saved and synced.' });
    } catch (err) {
      setStatusMsg({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save profile' });
    } finally {
      setSaving(false);
    }
  };

  const handleAvatarSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || avatarLocked) return;
    setUploadingAvatar(true);
    setStatusMsg(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await apiFetch<{ profile: UserProfileData }>('/api/profile/avatar', {
        method: 'POST',
        body: form,
      });
      onProfileUpdated(res.profile);
      setStatusMsg({ type: 'ok', text: 'Profile photo updated.' });
    } catch (err) {
      setStatusMsg({ type: 'err', text: err instanceof Error ? err.message : 'Avatar upload failed' });
    } finally {
      setUploadingAvatar(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadProfileCard = async () => {
    if (!profile || downloadingCard) return;
    setDownloadingCard(true);
    setStatusMsg(null);
    try {
      await exportTraderProfileCardPng({
        displayName: profile.displayName,
        traderId: profile.traderId,
        ahUid: profile.ahUid,
        avatarUrl: profile.avatarUrl,
        vipPlan: profile.vipPlan,
        vipStatus: profile.vipStatus,
        followersCount: analytics?.followersCount ?? 0,
        totalLikes: analytics?.totalLikes ?? 0,
        postsCount: analytics?.postsCount ?? 0,
      });
      setStatusMsg({ type: 'ok', text: 'Trader Profile Card downloaded as PNG.' });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to export profile card PNG.',
      });
    } finally {
      setDownloadingCard(false);
    }
  };

  const featureEntries = featurePermissions ? Object.values(featurePermissions) : [];
  const lockedFeatures = featureEntries.filter((f) => f.locked);

  return (
    <div className="max-w-4xl space-y-4">
      {/* Cohesive Golden Trader Profile Card (Metallic Gold & Obsidian Black) */}
      <section
        aria-label="Golden Trader Profile Card"
        className="relative overflow-hidden rounded-2xl border border-[#D4AF37]/55 bg-gradient-to-br from-[#1B1406] via-[#0B0A07] to-[#060608] p-3 sm:p-5 shadow-2xl space-y-3 sm:space-y-4"
      >
        <div className="pointer-events-none absolute -top-24 -right-20 w-64 h-64 rounded-full bg-[#D4AF37]/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-20 w-56 h-56 rounded-full bg-[#F5D76E]/10 blur-3xl" />

        {/* Top Bar: Identity + Primary Actions */}
        <div className="relative flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 sm:gap-4 border-b border-[#D4AF37]/25 pb-3 sm:pb-5">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <div className="relative shrink-0">
              {profile.avatarUrl ? (
                <img
                  src={profile.avatarUrl}
                  alt={profile.displayName}
                  className="w-14 h-14 sm:w-20 sm:h-20 rounded-full object-cover border-2 border-[#D4AF37] shadow-lg"
                />
              ) : (
                <div className="w-14 h-14 sm:w-20 sm:h-20 rounded-full bg-[#1A1407] border-2 border-[#D4AF37]/75 flex items-center justify-center font-display text-lg sm:text-2xl font-bold text-[#F5D76E]">
                  {(profile.displayName || 'AH').trim().slice(0, 2).toUpperCase() || <User className="w-6 h-6 sm:w-8 sm:h-8" />}
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleAvatarSelected}
                className="hidden"
              />
              <button
                type="button"
                disabled={avatarLocked || uploadingAvatar}
                onClick={() => fileInputRef.current?.click()}
                title={
                  avatarLocked
                    ? featurePermissions?.profileAvatar?.reason || 'Avatar upload locked'
                    : 'Upload profile photo (PNG, JPEG, WEBP)'
                }
                aria-label="Upload profile photo"
                className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] flex items-center justify-center border-2 border-[#080705] disabled:opacity-40 cursor-pointer shadow"
              >
                {avatarLocked ? <Lock className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="text-[10px] font-mono uppercase tracking-[0.18em] text-[#D4AF37] font-bold">
                AH TRADING · VERIFIED GOLDEN TRADER CARD
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-display text-xl sm:text-2xl font-bold bg-gradient-to-r from-[#FFF0B3] via-[#F5D76E] to-[#D4AF37] bg-clip-text text-transparent truncate">
                  {profile.displayName}
                </h1>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#D4AF37]/50 bg-[#1A1407] text-[10px] font-mono font-bold text-[#F5D76E] shrink-0">
                  <ShieldCheck className="w-3 h-3 text-[#D4AF37]" />
                  {profile.vipPlan} · {profile.vipStatus.toUpperCase()}
                </span>
              </div>
              <div className="text-xs font-mono text-[#A89B74] flex flex-wrap items-center gap-2">
                <span>Active Workspace:</span>
                <span
                  className={`font-bold ${
                    activeTradingAccount === 'REAL' ? 'text-[#00D68F]' : 'text-[#F5D76E]'
                  }`}
                >
                  {activeTradingAccount === 'REAL' ? 'REAL ACCOUNT' : 'DEMO ACCOUNT'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={downloadingCard}
              onClick={() => void handleDownloadProfileCard()}
              className="min-h-[42px] px-4 rounded-xl border border-[#D4AF37]/60 bg-[#161108] hover:bg-[#231B0B] text-[#F5D76E] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>{downloadingCard ? 'Generating PNG...' : 'Download Profile Card'}</span>
            </button>
            {onOpenTraders && (
              <button
                type="button"
                onClick={onOpenTraders}
                className="min-h-[42px] px-4 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#F5D76E] hover:brightness-110 text-[#050505] text-xs font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Open TRADERS Feed</span>
              </button>
            )}
          </div>
        </div>

        {/* Middle Row: Trader ID + Immutable AH UID */}
        <div className="relative grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/90 px-3.5 py-2.5">
            <div className="text-[10px] font-mono uppercase tracking-wider text-[#A89B74]">Trader ID</div>
            <div className="mt-1 font-mono text-xs sm:text-sm font-bold text-[#F5F5F5] truncate select-all">
              {profile.traderId}
            </div>
          </div>

          <div className="rounded-xl border border-[#D4AF37]/45 bg-[#141006]/90 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#D4AF37]">
                Immutable AH UID
              </div>
              <div className="mt-1 font-mono text-xs sm:text-sm font-bold text-[#F5D76E] truncate select-all">
                {profile.ahUid}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyUid}
                className="min-h-[32px] sm:min-h-[36px] px-2 sm:px-2.5 rounded-lg border border-[#D4AF37]/40 bg-[#0A0906] hover:border-[#F5D76E] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                {copiedUid ? <Check className="w-3.5 h-3.5 text-[#00D68F]" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedUid ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={handleCopyShareChatLink}
                title="Copy direct Share Chat link"
                className="min-h-[32px] sm:min-h-[36px] px-2 sm:px-2.5 rounded-lg border border-[#00D68F]/40 bg-[#07140F] hover:border-[#00D68F] text-[11px] font-mono text-[#00D68F] inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                {copiedChatLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedChatLink ? 'Link Copied' : 'Share Chat'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowIdentityCardModal(true)}
                className="min-h-[32px] sm:min-h-[36px] px-2 sm:px-2.5 rounded-lg border border-[#D4AF37] bg-[#D4AF37]/15 hover:bg-[#D4AF37] hover:text-[#050505] text-[11px] font-mono font-bold text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>ID Card</span>
              </button>
            </div>
          </div>
        </div>

        {showIdentityCardModal && (
          <IdentityCardGateModal
            mandatoryGate={false}
            onGateCleared={() => setShowIdentityCardModal(false)}
            onClose={() => setShowIdentityCardModal(false)}
          />
        )}

        {/* Bottom Row: Real Community Metrics */}
        <div className="relative grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2.5">
          <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2 py-2 sm:px-3 sm:py-3 text-center">
            <div className="text-base sm:text-xl font-mono font-bold text-[#F5D76E] tabular-nums">
              {(analytics?.followersCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] font-mono text-[#A89B74] uppercase tracking-wider mt-0.5">
              Followers
            </div>
          </div>
          <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2 py-2 sm:px-3 sm:py-3 text-center">
            <div className="text-base sm:text-xl font-mono font-bold text-[#FF4D5A] tabular-nums">
              {(analytics?.totalLikes ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] font-mono text-[#A89B74] uppercase tracking-wider mt-0.5">
              Total Likes
            </div>
          </div>
          <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2 py-2 sm:px-3 sm:py-3 text-center">
            <div className="text-base sm:text-xl font-mono font-bold text-[#00D68F] tabular-nums">
              {(analytics?.postsCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] font-mono text-[#A89B74] uppercase tracking-wider mt-0.5">
              Total Posts
            </div>
          </div>
          <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2 py-2 sm:px-3 sm:py-3 text-center">
            <div className="text-base sm:text-xl font-mono font-bold text-[#F5F5F5] tabular-nums">
              {(analytics?.totalViews ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] font-mono text-[#A89B74] uppercase tracking-wider mt-0.5">
              Total Views
            </div>
          </div>
        </div>
      </section>

      {/* Lock Warnings Banner */}
      {(editLocked || nameLocked || avatarLocked || lockedFeatures.length > 0) && (
        <div className="border border-[#FF4D5A]/50 bg-[#1A0C0E] rounded-lg p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-bold text-[#FF4D5A]">
            <Lock className="w-4 h-4 shrink-0" />
            <span>Administrator Feature Restrictions Active ({lockedFeatures.length})</span>
          </div>
          {editLockReason && (
            <p className="text-xs text-[#F5F5F5]">{editLockReason}</p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            {lockedFeatures.map((f) => (
              <div
                key={f.feature}
                className="px-3 py-2 rounded border border-[#FF4D5A]/30 bg-[#0D0D0D] text-xs flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[#F5F5F5] truncate">
                    {FEATURE_LABELS[f.feature] || f.feature}
                  </div>
                  <div className="text-[11px] text-[#A6A6A6] truncate">{f.reason || 'Restricted'}</div>
                </div>
                <span className="shrink-0 px-1.5 py-0.5 rounded bg-[#FF4D5A]/15 text-[#FF4D5A] font-mono text-[10px] font-semibold">
                  {f.mode === 'TEMP_LOCK' ? formatCountdown(f.expiresAt) : f.mode || f.resolvedBy}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {statusMsg && (
        <div
          className={`p-3 rounded-md border text-xs ${
            statusMsg.type === 'ok'
              ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
              : 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Editable Profile Form */}
      <form
        onSubmit={handleSaveProfile}
        className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3 sm:p-5 space-y-3 sm:space-y-4"
      >
        <div className="flex items-center justify-between border-b border-[#302719] pb-3">
          <div>
            <h2 className="font-display text-sm font-bold text-[#F5D76E]">Public Trader Identity</h2>
            <p className="text-xs text-[#A6A6A6]">
              Visible on your posts and comments in TRADERS. Your AH UID never changes.
            </p>
          </div>
          {editLocked && (
            <span className="px-2 py-1 rounded bg-[#FF4D5A]/15 border border-[#FF4D5A]/40 text-[10px] font-mono font-bold text-[#FF4D5A] inline-flex items-center gap-1">
              <Lock className="w-3 h-3" />
              EDIT LOCKED
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-[#A6A6A6] mb-1.5">
              Immutable AH UID (System Assigned)
            </label>
            <input
              type="text"
              readOnly
              disabled
              value={profile.ahUid}
              className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] font-mono text-sm font-bold text-[#F5D76E] opacity-80 cursor-not-allowed"
            />
          </div>

          <div>
            <label className="block text-xs text-[#A6A6A6] mb-1.5 flex items-center justify-between">
              <span>Display Name</span>
              {nameLocked && (
                <span className="text-[10px] font-mono text-[#FF4D5A] inline-flex items-center gap-1">
                  <Lock className="w-3 h-3" /> Locked
                </span>
              )}
            </label>
            <input
              type="text"
              required
              disabled={nameLocked}
              maxLength={80}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Enter trader display name..."
              className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37] disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs text-[#A6A6A6] mb-1.5">Trader Bio / Strategy Focus</label>
          <textarea
            rows={3}
            disabled={editLocked}
            maxLength={320}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="Share your market style (e.g., ICT London Session EURUSD / XAUUSD Price Action)..."
            className="w-full p-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37] disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <div className="mt-1 text-right text-[10px] font-mono text-[#A6A6A6]">
            {bio.length}/320
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#302719]">
          <div className="text-xs text-[#A6A6A6] font-mono flex flex-wrap items-center gap-3">
            <span>
              TRADERS Access:{' '}
              <strong className={tradersSectionAccess?.allowed !== false ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>
                {tradersSectionAccess?.allowed !== false ? 'UNLOCKED' : 'RESTRICTED'}
              </strong>
            </span>
            <span>Joined: {new Date(profile.createdAt).toLocaleDateString()}</span>
          </div>

          <button
            type="submit"
            disabled={editLocked || saving}
            className="h-9 px-5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Profile'}</span>
          </button>
        </div>
      </form>

      {/* APP SECURITY / ACCESS PIN */}
      <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-3 sm:p-5 space-y-3 sm:space-y-4">
        <div className="flex items-center justify-between border-b border-[#302719] pb-3">
          <div>
            <h2 className="font-display text-sm font-bold text-[#F5D76E] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
              <span>APP SECURITY / ACCESS PIN</span>
            </h2>
            <p className="text-xs text-[#A6A6A6]">
              Configure your startup Access PIN and device auto-login security preferences.
            </p>
          </div>
          {globalPinActive && (
            <span className="px-2 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[10px] font-mono font-bold text-[#F5D76E]">
              Admin Global PIN Enforced
            </span>
          )}
        </div>

        {pinNotice && (
          <div
            className={`p-3 rounded-md border text-xs ${
              pinNotice.type === 'ok'
                ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                : 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
            }`}
          >
            {pinNotice.text}
          </div>
        )}

        <form onSubmit={handleUpdatePinSettings} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 p-3 rounded bg-[#050505] border border-[#302719]">
            <div>
              <div className="text-xs font-bold text-[#F5F5F5]">Enable Access PIN at Startup</div>
              <div className="text-[11px] text-[#A6A6A6]">
                When ON, requires your 4–12 digit Access PIN every time the terminal unlocks. When OFF, opens the terminal directly without prompting for a PIN.
              </div>
            </div>
            <button
              type="button"
              disabled={globalPinActive}
              onClick={() => setPinEnabled(!pinEnabled)}
              className={`h-8 px-4 rounded border text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                pinEnabled
                  ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                  : 'border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              {pinEnabled ? 'PIN: ON' : 'PIN: OFF'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-[#A6A6A6] mb-1">
                {pinEnabled || hasCustomPin ? 'Current PIN (Required to change/disable)' : 'Current PIN (Not set yet)'}
              </label>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                disabled={globalPinActive}
                maxLength={12}
                value={currentPin}
                onChange={(e) => setCurrentPin(e.target.value)}
                placeholder="••••"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] font-mono tracking-widest focus:outline-none focus:border-[#D4AF37] disabled:opacity-45"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A6A6A6] mb-1">New Access PIN</label>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                disabled={globalPinActive}
                maxLength={12}
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder="4–12 digits"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] font-mono tracking-widest focus:outline-none focus:border-[#D4AF37] disabled:opacity-45"
              />
            </div>
            <div>
              <label className="block text-xs text-[#A6A6A6] mb-1">Confirm New PIN</label>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                disabled={globalPinActive}
                maxLength={12}
                value={confirmNewPin}
                onChange={(e) => setConfirmNewPin(e.target.value)}
                placeholder="Confirm digits"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] font-mono tracking-widest focus:outline-none focus:border-[#D4AF37] disabled:opacity-45"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <label className="flex items-center gap-2.5 text-xs text-[#C8C8C8] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberMePreferred}
                onChange={(e) => setRememberMePreferred(e.target.checked)}
                className="w-4 h-4 rounded accent-[#D4AF37] cursor-pointer"
              />
              <span>Remember Me preference (Auto-login 30 days)</span>
            </label>

            <button
              type="submit"
              disabled={pinSaving}
              className="h-9 px-5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{pinSaving ? 'Saving Security...' : 'Save PIN Settings'}</span>
            </button>
          </div>
        </form>
      </div>

      {/* Email, Main Password & App Access Password Security */}
      <AccountSecuritySettings />

      {/* My Subscription & Feature Access */}
      <UserSubscriptionPanel ahUid={profile.ahUid} />

      {/* Real Account Open — Binance Spot Adapter (Strictly Isolated to REAL Mode) */}
      {activeTradingAccount === 'REAL' ? (
        <UserBinanceRealAccountPanel />
      ) : (
        <div className="border border-[#D4AF37]/30 bg-[#0D0B07] rounded-xl p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5">
            <div className="font-mono font-bold text-[#F5D76E]">
              REAL BINANCE ACCOUNT · HIDDEN IN DEMO MODE
            </div>
            <div className="text-[#A89B74]">
              Switch to REAL ACCOUNT in Dashboard Overview to manage live Binance or Exness MT5 wallets.
            </div>
          </div>
          <span className="px-2.5 py-1 rounded border border-[#D4AF37]/40 bg-[#181308] font-mono text-[10px] font-bold text-[#F5D76E]">
            DEMO ISOLATION ACTIVE
          </span>
        </div>
      )}

      {/* Active Feature Locks Ledger */}
      {activeLocks.length > 0 && (
        <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-4 space-y-2">
          <div className="text-xs font-display font-bold text-[#F5D76E] flex items-center gap-2">
            <Clock className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Active Lock Schedule</span>
          </div>
          <div className="divide-y divide-[#302719]">
            {activeLocks.map((lock) => (
              <div key={lock.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-semibold text-[#F5F5F5]">{FEATURE_LABELS[lock.feature] || lock.feature}</span>
                  <span className="ml-2 text-[#A6A6A6]">{lock.reason}</span>
                </div>
                <span className="font-mono text-[11px] text-[#FF4D5A]">
                  {lock.mode === 'TEMP_LOCK' ? formatCountdown(lock.expiresAt) : 'PERMANENT'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
