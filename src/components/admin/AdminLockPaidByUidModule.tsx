import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Crown,
  History,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  UserCheck,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  FeatureGlobalMode,
  FeatureRegistryDefinition,
  UidControlAuditLogEntry,
  UidFeatureActionType,
  VerifiedUidSearchResult,
} from '../../types/admin';

function statusBadgeStyle(status: string): string {
  switch (status) {
    case 'FREE':
      return 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]';
    case 'PAID_ACTIVE':
      return 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F5D76E]';
    case 'PAID_REQUIRED':
      return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
    case 'LOCKED':
      return 'border-orange-500/40 bg-orange-500/15 text-orange-300';
    case 'SUSPENDED':
      return 'border-[#FF4D5A]/40 bg-[#FF4D5A]/15 text-[#FF6B77]';
    default:
      return 'border-zinc-700 bg-zinc-900 text-zinc-400';
  }
}

export function AdminLockPaidByUidModule({
  onPolicyUpdated,
}: {
  onPolicyUpdated: () => void;
}) {
  const [features, setFeatures] = useState<FeatureRegistryDefinition[]>([]);
  const [auditLogs, setAuditLogs] = useState<UidControlAuditLogEntry[]>([]);

  const [uidInput, setUidInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [verifiedUser, setVerifiedUser] = useState<VerifiedUidSearchResult | null>(null);

  // Feature Action Form
  const [selectedFeatureId, setSelectedFeatureId] = useState('vip_chat');
  const [selectedAction, setSelectedAction] = useState<UidFeatureActionType>('MAKE_PAID');
  const [actionReason, setActionReason] = useState('');
  const [actionExpiry, setActionExpiry] = useState('');
  const [applying, setApplying] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Paid Entitlement Grant
  const [paidPlanName, setPaidPlanName] = useState('Verified Paid Access');
  const [paidNote, setPaidNote] = useState('');
  const [paidExpiry, setPaidExpiry] = useState('');

  // Full Account Suspension
  const [suspendMode, setSuspendMode] = useState<'TEMPORARY' | 'PERMANENT'>('TEMPORARY');
  const [suspendReason, setSuspendReason] = useState('');
  const [suspendExpiry, setSuspendExpiry] = useState('');

  // Register new dynamic feature
  const [showRegisterFeature, setShowRegisterFeature] = useState(false);
  const [newFeatId, setNewFeatId] = useState('');
  const [newFeatName, setNewFeatName] = useState('');
  const [newFeatMode, setNewFeatMode] = useState<FeatureGlobalMode>('FREE');
  const [newFeatPrice, setNewFeatPrice] = useState(10);

  // Confirmation modal state
  const [confirmPrompt, setConfirmPrompt] = useState<{
    title: string;
    detail: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const loadMetadata = useCallback(async (uidFilter?: string) => {
    try {
      const [featRes, logsRes] = await Promise.all([
        apiFetch<{ features: FeatureRegistryDefinition[] }>('/api/admin/uid-control/features'),
        apiFetch<{ logs: UidControlAuditLogEntry[] }>(
          `/api/admin/uid-control/audit-logs?limit=120${uidFilter ? `&uid=${encodeURIComponent(uidFilter)}` : ''}`
        ),
      ]);
      setFeatures(featRes.features || []);
      setAuditLogs(logsRes.logs || []);
    } catch {
      // Ignore secondary refresh error
    }
  }, []);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  const handleSearchUser = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = uidInput.trim();
    if (!q) {
      setSearchError('Please enter a user Profile UID (e.g. AH100-000001).');
      return;
    }
    setSearching(true);
    setSearchError('');
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        user: VerifiedUidSearchResult;
        auditLogs: UidControlAuditLogEntry[];
      }>(`/api/admin/uid-control/search?uid=${encodeURIComponent(q)}`);
      setVerifiedUser(res.user);
      setAuditLogs(res.auditLogs || []);
    } catch (err) {
      setVerifiedUser(null);
      setSearchError(err instanceof Error ? err.message : 'User UID not found.');
    } finally {
      setSearching(false);
    }
  };

  const runFeatureAction = async (overrideAction?: UidFeatureActionType) => {
    if (!verifiedUser) return;
    const actionToRun = overrideAction || selectedAction;
    setApplying(true);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        user: VerifiedUidSearchResult;
        auditEntry: UidControlAuditLogEntry;
      }>('/api/admin/uid-control/feature-action', {
        method: 'POST',
        body: JSON.stringify({
          targetUid: verifiedUser.ahUid,
          featureId: selectedFeatureId,
          action: actionToRun,
          reason: actionReason,
          expiresAt: actionExpiry ? new Date(actionExpiry).toISOString() : null,
        }),
      });
      setVerifiedUser(res.user);
      setNotice(
        `Applied ${actionToRun} to ${res.auditEntry.featureName} for UID ${res.user.ahUid} (${res.auditEntry.previousState} -> ${res.auditEntry.newState}).`
      );
      setActionReason('');
      setActionExpiry('');
      await loadMetadata(res.user.ahUid);
      onPolicyUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply feature action.');
    } finally {
      setApplying(false);
    }
  };

  const handleApplyClick = () => {
    if (!verifiedUser) return;
    const featName =
      features.find((f) => f.id === selectedFeatureId)?.name || selectedFeatureId;
    const isRestrictive =
      selectedAction === 'LOCK' ||
      selectedAction === 'SUSPEND' ||
      selectedAction === 'MAKE_PAID';

    if (isRestrictive) {
      setConfirmPrompt({
        title: `Confirm ${selectedAction} by UID`,
        detail: `Target UID: ${verifiedUser.ahUid} (${verifiedUser.displayName})\nFeature: ${featName}\nAction: ${selectedAction}${
          actionReason ? `\nReason: ${actionReason}` : ''
        }`,
        onConfirm: () => runFeatureAction(selectedAction),
      });
    } else {
      void runFeatureAction(selectedAction);
    }
  };

  const handleGrantPaid = async (revoke = false) => {
    if (!verifiedUser) return;
    setApplying(true);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        user: VerifiedUidSearchResult;
        auditEntry: UidControlAuditLogEntry;
      }>('/api/admin/uid-control/grant-paid', {
        method: 'POST',
        body: JSON.stringify({
          targetUid: verifiedUser.ahUid,
          featureId: selectedFeatureId,
          planName: paidPlanName,
          expiresAt: paidExpiry ? new Date(paidExpiry).toISOString() : null,
          note: paidNote,
          revoke,
        }),
      });
      setVerifiedUser(res.user);
      setNotice(
        `${revoke ? 'Revoked' : 'Granted'} paid entitlement on ${res.auditEntry.featureName} for UID ${res.user.ahUid}.`
      );
      setPaidNote('');
      setPaidExpiry('');
      await loadMetadata(res.user.ahUid);
      onPolicyUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update paid entitlement.');
    } finally {
      setApplying(false);
    }
  };

  const handleAccountSuspension = (suspend: boolean) => {
    if (!verifiedUser) return;
    if (suspend && suspendMode === 'TEMPORARY' && !suspendExpiry) {
      setErrorMsg('Please select an expiration date/time for Temporary Account Suspension.');
      return;
    }
    setConfirmPrompt({
      title: suspend ? 'Confirm Full Account Suspension' : 'Confirm Restore Account',
      detail: suspend
        ? `Target UID: ${verifiedUser.ahUid} (${verifiedUser.displayName})\nType: ${suspendMode}\nReason: ${
            suspendReason || 'Account suspended by Administrator'
          }\n\nNote: This suspends the entire user account across all features.`
        : `Restore full account access for UID ${verifiedUser.ahUid} (${verifiedUser.displayName})?`,
      onConfirm: async () => {
        setApplying(true);
        setNotice('');
        setErrorMsg('');
        try {
          const res = await apiFetch<{
            ok: boolean;
            user: VerifiedUidSearchResult;
          }>('/api/admin/uid-control/account-suspension', {
            method: 'POST',
            body: JSON.stringify({
              targetUid: verifiedUser.ahUid,
              suspended: suspend,
              reason: suspendReason,
              expiresAt:
                suspend && suspendMode === 'TEMPORARY' && suspendExpiry
                  ? new Date(suspendExpiry).toISOString()
                  : null,
            }),
          });
          setVerifiedUser(res.user);
          setNotice(
            suspend
              ? `Account ${res.user.ahUid} suspended (${suspendMode}).`
              : `Account ${res.user.ahUid} restored to ACTIVE.`
          );
          setSuspendReason('');
          setSuspendExpiry('');
          await loadMetadata(res.user.ahUid);
          onPolicyUpdated();
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to update account suspension.');
        } finally {
          setApplying(false);
        }
      },
    });
  };

  const handleRegisterFeature = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFeatId.trim() || !newFeatName.trim()) return;
    setApplying(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; features: FeatureRegistryDefinition[] }>(
        '/api/admin/uid-control/features',
        {
          method: 'POST',
          body: JSON.stringify({
            id: newFeatId.trim(),
            name: newFeatName.trim(),
            globalMode: newFeatMode,
            priceUsd: Number(newFeatPrice) || 0,
            category: 'CUSTOM',
          }),
        }
      );
      setFeatures(res.features || []);
      setShowRegisterFeature(false);
      setNewFeatId('');
      setNewFeatName('');
      setNotice('New feature registered into centralized UID Control.');
      if (verifiedUser) await handleSearchUser();
      onPolicyUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to register dynamic feature.');
    } finally {
      setApplying(false);
    }
  };

  const selectedEval = verifiedUser?.featureEvaluations.find(
    (e) => e.featureId === selectedFeatureId
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#F5F5F5] flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-[#D4AF37]" />
            LOCK / PAID BY UID
          </h2>
          <p className="text-xs text-[#A6A6A6]">
            Verify user identity by Profile UID before modifying per-feature FREE / PAID / LOCK / SUSPEND overrides or full account suspension.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowRegisterFeature((v) => !v)}
          className="px-3 py-1.5 rounded border border-[#302719] bg-[#141414] hover:bg-[#1E1A12] text-xs text-[#F5D76E] flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Register Feature
        </button>
      </div>

      {notice && (
        <div className="px-3.5 py-2.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-xs text-[#00D68F] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {errorMsg && (
        <div className="px-3.5 py-2.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-xs text-[#FF6B77] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Optional register dynamic feature */}
      {showRegisterFeature && (
        <form
          onSubmit={handleRegisterFeature}
          className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
        >
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">FEATURE KEY ID</label>
            <input
              type="text"
              value={newFeatId}
              onChange={(e) => setNewFeatId(e.target.value)}
              placeholder="e.g. quant_scanner"
              className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">DISPLAY NAME</label>
            <input
              type="text"
              value={newFeatName}
              onChange={(e) => setNewFeatName(e.target.value)}
              placeholder="e.g. Quant Scanner"
              className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">DEFAULT MODE</label>
            <select
              value={newFeatMode}
              onChange={(e) => setNewFeatMode(e.target.value as FeatureGlobalMode)}
              className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
            >
              <option value="FREE">FREE</option>
              <option value="PAID">PAID</option>
              <option value="DISABLED">DISABLED</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">PRICE USD</label>
            <input
              type="number"
              min={0}
              value={newFeatPrice}
              onChange={(e) => setNewFeatPrice(Number(e.target.value))}
              className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
            />
          </div>
          <button
            type="submit"
            disabled={applying}
            className="h-9 px-3 rounded bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer"
          >
            Save Feature
          </button>
        </form>
      )}

      {/* Search User by Profile UID */}
      <form
        onSubmit={handleSearchUser}
        className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 sm:p-5 space-y-3"
      >
        <label className="block text-xs font-mono font-semibold text-[#F5D76E]">
          ENTER USER PROFILE UID
        </label>
        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={uidInput}
            onChange={(e) => setUidInput(e.target.value)}
            placeholder="ENTER USER PROFILE UID (e.g. AH100-000001)"
            className="flex-1 h-10 rounded border border-[#302719] bg-[#050505] px-3.5 text-xs sm:text-sm font-mono text-[#F5F5F5] placeholder-[#6B6B6B] focus:outline-none focus:border-[#D4AF37]"
          />
          <button
            type="submit"
            disabled={searching}
            className="h-10 px-5 rounded bg-[#D4AF37] hover:bg-[#E5C158] text-[#050505] text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
          >
            {searching ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            SEARCH USER
          </button>
        </div>
        {searchError && (
          <div className="text-xs text-[#FF6B77] font-mono pt-1">{searchError}</div>
        )}
      </form>

      {/* Verified User Profile & Controls */}
      {verifiedUser && (
        <>
          <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#242018] pb-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 flex items-center justify-center text-[#F5D76E]">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-[#F5F5F5]">{verifiedUser.displayName}</span>
                    <span className="px-2 py-0.5 rounded border border-[#D4AF37]/50 bg-[#D4AF37]/10 text-[11px] font-mono font-bold text-[#F5D76E]">
                      {verifiedUser.ahUid}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${
                        verifiedUser.suspended
                          ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF6B77]'
                          : 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                      }`}
                    >
                      {verifiedUser.accountStatus}
                    </span>
                  </div>
                  <div className="text-xs text-[#A6A6A6] mt-0.5 font-mono">
                    {verifiedUser.email || 'No email linked'} · ID: {verifiedUser.traderId}
                  </div>
                </div>
              </div>

              <div className="text-[11px] font-mono text-[#A6A6A6] space-y-0.5 text-right">
                <div>Registered: {new Date(verifiedUser.createdAt).toLocaleDateString()}</div>
                <div>Last Login: {new Date(verifiedUser.lastLoginAt).toLocaleString()}</div>
                <div>
                  Full App: <span className="text-[#F5F5F5]">{verifiedUser.fullAppAccess ? 'ACTIVE' : 'NO'}</span>
                  {verifiedUser.activePackageName ? ` · Plan: ${verifiedUser.activePackageName}` : ''}
                </div>
              </div>
            </div>

            {/* Feature Control Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Left: Per-feature action form */}
              <div className="rounded border border-[#242018] bg-[#080808] p-4 space-y-3.5">
                <div className="text-xs font-bold text-[#F5D76E] flex items-center justify-between">
                  <span>1. PER-FEATURE ACCESS CONTROL</span>
                  {selectedEval && (
                    <span
                      className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusBadgeStyle(
                        selectedEval.effectiveStatus
                      )}`}
                    >
                      CURRENT: {selectedEval.effectiveStatus}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">FEATURE SELECTOR</label>
                    <select
                      value={selectedFeatureId}
                      onChange={(e) => setSelectedFeatureId(e.target.value)}
                      className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                    >
                      {features.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name} ({f.globalMode})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">ACTION SELECTOR</label>
                    <select
                      value={selectedAction}
                      onChange={(e) => setSelectedAction(e.target.value as UidFeatureActionType)}
                      className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                    >
                      <option value="MAKE_PAID">Require Paid (MAKE_PAID)</option>
                      <option value="LOCK">Lock Feature (LOCK)</option>
                      <option value="UNLOCK">Unlock Feature (UNLOCK)</option>
                      <option value="SUSPEND">Suspend Feature (SUSPEND)</option>
                      <option value="MAKE_FREE">Grant Free Access (MAKE_FREE)</option>
                      <option value="REMOVE_OVERRIDE">Remove User Override (REVERT GLOBAL)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">REASON / ADMIN NOTE</label>
                  <input
                    type="text"
                    value={actionReason}
                    onChange={(e) => setActionReason(e.target.value)}
                    placeholder="Reason recorded in Admin Activity History..."
                    className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-3 text-xs text-[#F5F5F5]"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono text-[#A6A6A6] mb-1">
                    OPTIONAL EXPIRY DATE (Auto-revokes override)
                  </label>
                  <input
                    type="datetime-local"
                    value={actionExpiry}
                    onChange={(e) => setActionExpiry(e.target.value)}
                    className="w-full h-9 rounded border border-[#302719] bg-[#050505] px-3 text-xs text-[#F5F5F5]"
                  />
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleApplyClick}
                    disabled={applying}
                    className="px-4 py-2 rounded bg-[#D4AF37] hover:bg-[#E5C158] text-[#050505] text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Apply Changes
                  </button>
                  <button
                    type="button"
                    onClick={() => void runFeatureAction('UNLOCK')}
                    disabled={applying}
                    className="px-3.5 py-2 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 hover:bg-[#00D68F]/20 text-xs font-semibold text-[#00D68F] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    Unlock / Restore
                  </button>
                </div>
              </div>

              {/* Right: Verified Paid Entitlement & Account Suspension */}
              <div className="space-y-4">
                {/* Verified Paid Entitlement Box */}
                <div className="rounded border border-[#242018] bg-[#080808] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#F5D76E] flex items-center gap-1.5">
                    <Crown className="w-3.5 h-3.5" />
                    2. VERIFIED PAID FEATURE ENTITLEMENT (NO AUTO-CHARGE)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={paidPlanName}
                      onChange={(e) => setPaidPlanName(e.target.value)}
                      placeholder="Plan / Verification label"
                      className="h-8 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                    />
                    <input
                      type="datetime-local"
                      value={paidExpiry}
                      onChange={(e) => setPaidExpiry(e.target.value)}
                      className="h-8 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                    />
                  </div>
                  <input
                    type="text"
                    value={paidNote}
                    onChange={(e) => setPaidNote(e.target.value)}
                    placeholder="Payment verification ID / Admin manual grant note..."
                    className="w-full h-8 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleGrantPaid(false)}
                      disabled={applying}
                      className="px-3 py-1.5 rounded border border-[#D4AF37]/50 bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 text-xs font-semibold text-[#F5D76E] cursor-pointer"
                    >
                      Grant Paid Entitlement
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleGrantPaid(true)}
                      disabled={applying}
                      className="px-3 py-1.5 rounded border border-[#302719] bg-[#141414] hover:bg-[#261215] text-xs text-[#FF6B77] cursor-pointer"
                    >
                      Revoke Paid Entitlement
                    </button>
                  </div>
                </div>

                {/* Full Account Suspension Panel */}
                <div className="rounded border border-[#FF4D5A]/30 bg-[#140A0C] p-4 space-y-3">
                  <div className="text-xs font-bold text-[#FF6B77] flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <Ban className="w-3.5 h-3.5" />
                      3. FULL ACCOUNT SUSPENSION (INDEPENDENT FROM FEATURES)
                    </span>
                    {verifiedUser.suspended && (
                      <span className="text-[10px] font-mono text-[#FF8C94]">SUSPENDED</span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <select
                      value={suspendMode}
                      onChange={(e) => setSuspendMode(e.target.value as 'TEMPORARY' | 'PERMANENT')}
                      className="h-8 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                    >
                      <option value="TEMPORARY">Temporary Suspension (With Expiry)</option>
                      <option value="PERMANENT">Permanent Suspension</option>
                    </select>
                    {suspendMode === 'TEMPORARY' && (
                      <input
                        type="datetime-local"
                        value={suspendExpiry}
                        onChange={(e) => setSuspendExpiry(e.target.value)}
                        className="h-8 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                      />
                    )}
                  </div>
                  <input
                    type="text"
                    value={suspendReason}
                    onChange={(e) => setSuspendReason(e.target.value)}
                    placeholder="Account suspension reason..."
                    className="w-full h-8 rounded border border-[#302719] bg-[#050505] px-2.5 text-xs text-[#F5F5F5]"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleAccountSuspension(true)}
                      disabled={applying}
                      className="px-3 py-1.5 rounded bg-[#FF4D5A] hover:bg-[#FF6B77] text-xs font-bold text-[#050505] flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Suspend Account
                    </button>
                    {verifiedUser.suspended && (
                      <button
                        type="button"
                        onClick={() => handleAccountSuspension(false)}
                        disabled={applying}
                        className="px-3 py-1.5 rounded border border-[#00D68F]/50 bg-[#00D68F]/15 text-xs font-semibold text-[#00D68F] flex items-center gap-1.5 cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Unsuspend Account
                      </button>
                    )}
                  </div>
                  {verifiedUser.suspended && verifiedUser.suspendReason && (
                    <div className="text-[11px] font-mono text-[#FF99A1] pt-1">
                      Active Suspension: {verifiedUser.suspendReason}
                      {verifiedUser.suspendExpiresAt && (
                        <> · Auto-restores {new Date(verifiedUser.suspendExpiresAt).toLocaleString()}</>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Per-Feature Matrix for this Verified UID */}
            <div className="space-y-2 pt-2">
              <div className="text-xs font-mono font-semibold text-[#A6A6A6]">
                VERIFIED FEATURE ACCESS MATRIX FOR {verifiedUser.ahUid}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {verifiedUser.featureEvaluations.map((ev) => (
                  <button
                    key={ev.featureId}
                    type="button"
                    onClick={() => setSelectedFeatureId(ev.featureId)}
                    className={`text-left rounded border p-3 transition-colors cursor-pointer ${
                      selectedFeatureId === ev.featureId
                        ? 'border-[#D4AF37] bg-[#16130B]'
                        : 'border-[#242018] bg-[#080808] hover:border-[#302719]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#F5F5F5] truncate">{ev.featureName}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold shrink-0 ${statusBadgeStyle(
                          ev.effectiveStatus
                        )}`}
                      >
                        {ev.effectiveStatus}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-[#8C8C8C] mt-1 flex items-center justify-between">
                      <span>{ev.hasUserOverride ? 'UID OVERRIDE' : `GLOBAL (${ev.globalMode})`}</span>
                      {ev.expiresAt && <Clock className="w-3 h-3 text-[#F5D76E]" />}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Admin Activity History Audit Log */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold text-[#F5F5F5] flex items-center gap-2">
            <History className="w-4 h-4 text-[#D4AF37]" />
            Admin Activity History (Immutable Audit Log)
          </div>
          <button
            type="button"
            onClick={() => void loadMetadata(verifiedUser?.ahUid)}
            className="text-[11px] font-mono text-[#A6A6A6] hover:text-[#F5D76E] flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" /> Refresh
          </button>
        </div>

        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-[#0D0D0D]">
              <tr className="border-b border-[#302719] text-[10px] font-mono text-[#A6A6A6]">
                <th className="py-2 pr-3">TIMESTAMP</th>
                <th className="py-2 pr-3">ADMIN</th>
                <th className="py-2 pr-3">TARGET UID</th>
                <th className="py-2 pr-3">FEATURE</th>
                <th className="py-2 pr-3">CHANGE</th>
                <th className="py-2 pr-3">ACTION</th>
                <th className="py-2">REASON / EXPIRY</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1D1912]">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-[#8C8C8C] font-mono">
                    No UID feature control actions logged yet.
                  </td>
                </tr>
              ) : (
                auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#14120C]">
                    <td className="py-2 pr-3 font-mono text-[10px] text-[#8C8C8C] whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-[#CCCCCC]">{log.adminName}</td>
                    <td className="py-2 pr-3 font-mono text-[#F5D76E]">{log.targetUserUid}</td>
                    <td className="py-2 pr-3 text-[#F5F5F5]">{log.featureName}</td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      <span className="text-[#8C8C8C]">{log.previousState}</span>
                      {' -> '}
                      <span className="text-[#00D68F]">{log.newState}</span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-[#D4AF37]">{log.actionType}</td>
                    <td className="py-2 text-[11px] text-[#A6A6A6]">
                      {log.reason}
                      {log.expiryDate ? ` (Expires ${new Date(log.expiryDate).toLocaleString()})` : ''}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Explicit Confirmation Modal */}
      {confirmPrompt && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-lg border border-[#302719] bg-[#0D0D0D] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2 text-[#F5D76E] font-bold text-sm">
              <Lock className="w-4 h-4" />
              {confirmPrompt.title}
            </div>
            <pre className="whitespace-pre-wrap font-mono text-xs text-[#E5E5E5] bg-[#050505] border border-[#302719] rounded p-3">
              {confirmPrompt.detail}
            </pre>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmPrompt(null)}
                className="px-3 py-1.5 rounded border border-[#302719] bg-[#141414] text-xs text-[#CCCCCC] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={applying}
                onClick={async () => {
                  const fn = confirmPrompt.onConfirm;
                  setConfirmPrompt(null);
                  await fn();
                }}
                className="px-4 py-1.5 rounded bg-[#D4AF37] hover:bg-[#E5C158] text-xs font-bold text-[#050505] cursor-pointer"
              >
                Confirm Action
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
