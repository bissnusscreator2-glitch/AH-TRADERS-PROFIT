import React, { useEffect, useState } from 'react';
import {
  Bell,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  AlertTriangle,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

interface IdentityMeResponse {
  hasPasswordAuth: boolean;
  ahUid: string;
  email: string;
  maskedEmail: string;
  emailVerified: boolean;
  appAccessPasswordEnabled: boolean;
  registrationMethod: string;
  emailConfigured: boolean;
}

interface SecurityOtpNotification {
  id: string;
  otpId: string;
  purpose: string;
  purposeLabel: string;
  maskedEmail: string;
  code: string | null;
  status: 'ACTIVE' | 'VERIFIED' | 'EXPIRED' | 'INVALIDATED';
  expiresAt: string;
  remainingSec: number;
  read: boolean;
}

function checkPasswordRules(pw: string) {
  const letters = (pw.match(/[a-zA-Z]/g) || []).length;
  const digits = (pw.match(/\d/g) || []).length;
  const special = /[^a-zA-Z0-9\s]/.test(pw);
  return {
    minLength: pw.length >= 10,
    minLetters: letters >= 6,
    minDigits: digits >= 3,
    hasSpecial: special,
    allOk: pw.length >= 10 && letters >= 6 && digits >= 3 && special,
  };
}

export default function AccountSecuritySettings() {
  const [identity, setIdentity] = useState<IdentityMeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [activePanel, setActivePanel] = useState<'GMAIL' | 'PASSWORD' | 'ACCESS'>('GMAIL');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Change Gmail (dual OTP)
  const [emailStep, setEmailStep] = useState<'START' | 'OLD_OTP' | 'NEW_OTP'>('START');
  const [emailCurrPassword, setEmailCurrPassword] = useState('');
  const [oldOtpId, setOldOtpId] = useState('');
  const [oldOtpCode, setOldOtpCode] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [oldGrantToken, setOldGrantToken] = useState('');
  const [newOtpId, setNewOtpId] = useState('');
  const [newOtpCode, setNewOtpCode] = useState('');

  // Change Main Password
  const [pwStep, setPwStep] = useState<'START' | 'OTP'>('START');
  const [currPassword, setCurrPassword] = useState('');
  const [pwOtpId, setPwOtpId] = useState('');
  const [pwOtpCode, setPwOtpCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // App Access Password
  const [accessCurrAccountPw, setAccessCurrAccountPw] = useState('');
  const [accessNewPw, setAccessNewPw] = useState('');
  const [accessForgotStep, setAccessForgotStep] = useState<'IDLE' | 'OTP'>('IDLE');
  const [accessOtpId, setAccessOtpId] = useState('');
  const [accessOtpCode, setAccessOtpCode] = useState('');
  const [accessResetPw, setAccessResetPw] = useState('');

  // In-app AH Security Notifications (bound to authenticated traderId)
  const [notifs, setNotifs] = useState<SecurityOtpNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadNotifications = async () => {
    try {
      const data = await apiFetch<{
        ok: boolean;
        unreadCount?: number;
        notifications?: SecurityOtpNotification[];
      }>('/api/identity/notifications');
      if (Array.isArray(data.notifications)) setNotifs(data.notifications);
      if (typeof data.unreadCount === 'number') setUnreadCount(data.unreadCount);
    } catch {
      // ignore
    }
  };

  const handleToggleNotifs = () => {
    setNotifOpen((prev) => {
      const next = !prev;
      if (next) {
        void (async () => {
          await loadNotifications();
          try {
            await apiFetch('/api/identity/notifications/mark-read', { method: 'POST' });
            setUnreadCount(0);
            setNotifs((list) => list.map((n) => ({ ...n, read: true })));
          } catch {
            // ignore
          }
        })();
      }
      return next;
    });
  };

  const handleCopyNotifCode = async (id: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    } catch {
      // ignore
    }
  };

  const loadIdentity = async () => {
    try {
      setLoading(true);
      const data = await apiFetch<IdentityMeResponse>('/api/identity/me');
      setIdentity(data);
    } catch {
      setIdentity(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadIdentity();
    void loadNotifications();
  }, []);

  const hasActiveNotif = notifs.some((n) => n.status === 'ACTIVE' && n.remainingSec > 0);
  useEffect(() => {
    if (!hasActiveNotif) return;
    const t = setInterval(() => {
      const now = Date.now();
      setNotifs((prev) =>
        prev.map((n) => {
          if (n.status !== 'ACTIVE') return n;
          const rem = Math.max(0, Math.ceil((Date.parse(n.expiresAt) - now) / 1000));
          return rem <= 0 ? { ...n, remainingSec: 0, status: 'EXPIRED', code: null } : { ...n, remainingSec: rem };
        })
      );
    }, 1000);
    return () => clearInterval(t);
  }, [hasActiveNotif]);

  const handleStartEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        otpId: string;
        maskedEmail: string;
        deliveryStatus: string;
        failureReason?: string;
      }>('/api/identity/email-change/start', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: emailCurrPassword }),
      });
      setOldOtpId(res.otpId);
      setEmailStep('OLD_OTP');
      await loadNotifications();
      setNotice({
        ok: res.deliveryStatus === 'DELIVERED_IN_APP',
        text:
          res.deliveryStatus === 'DELIVERED_IN_APP'
            ? 'In-app verification code delivered to AH Security Notifications above (expires in 119s). Does not prove external Gmail ownership.'
            : `OTP delivery status: ${res.deliveryStatus}.`,
      });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to start Gmail change.' });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOldEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        otpId: string;
        oldEmailGrantToken: string;
        maskedEmail: string;
        deliveryStatus: string;
        failureReason?: string;
      }>('/api/identity/email-change/verify-old', {
        method: 'POST',
        body: JSON.stringify({ otpId: oldOtpId, code: oldOtpCode, newEmail }),
      });
      setOldGrantToken(res.oldEmailGrantToken);
      setNewOtpId(res.otpId);
      setEmailStep('NEW_OTP');
      await loadNotifications();
      setNotice({
        ok: res.deliveryStatus === 'DELIVERED_IN_APP',
        text:
          res.deliveryStatus === 'DELIVERED_IN_APP'
            ? 'First code verified. Next in-app code delivered to AH Security Notifications above.'
            : `New code delivery status: ${res.deliveryStatus}.`,
      });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Old email OTP verification failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/identity/email-change/complete', {
        method: 'POST',
        body: JSON.stringify({
          oldEmailGrantToken: oldGrantToken,
          newOtpId,
          newCode: newOtpCode,
          newEmail,
        }),
      });
      setNotice({ ok: true, text: res.message });
      setEmailStep('START');
      setEmailCurrPassword('');
      setOldOtpCode('');
      setNewEmail('');
      setNewOtpCode('');
      await loadIdentity();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to update email.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStartPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        otpId: string;
        maskedEmail: string;
        deliveryStatus: string;
        failureReason?: string;
      }>('/api/identity/password-change/start', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currPassword }),
      });
      setPwOtpId(res.otpId);
      setPwStep('OTP');
      await loadNotifications();
      setNotice({
        ok: res.deliveryStatus === 'DELIVERED_IN_APP',
        text:
          res.deliveryStatus === 'DELIVERED_IN_APP'
            ? 'In-app verification code delivered to AH Security Notifications above (119s expiry).'
            : `OTP delivery status: ${res.deliveryStatus}.`,
      });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to start password change.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCompletePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    const rules = checkPasswordRules(newPassword);
    if (!rules.allOk) {
      setNotice({ ok: false, text: 'New password must be 10+ chars with >=6 letters, >=3 digits, and >=1 special character.' });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setNotice({ ok: false, text: 'New passwords do not match.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/identity/password-change/complete', {
        method: 'POST',
        body: JSON.stringify({
          otpId: pwOtpId,
          code: pwOtpCode,
          newPassword,
          confirmPassword: confirmNewPassword,
        }),
      });
      setNotice({ ok: true, text: res.message });
      setPwStep('START');
      setCurrPassword('');
      setPwOtpCode('');
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to update password.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateAccessPassword = async (enabled: boolean) => {
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch('/api/identity/access-password/update', {
        method: 'POST',
        body: JSON.stringify({
          enabled,
          currentAccountPassword: accessCurrAccountPw,
          newAccessPassword: enabled ? accessNewPw || undefined : undefined,
        }),
      });
      setAccessCurrAccountPw('');
      setAccessNewPw('');
      setNotice({
        ok: true,
        text: enabled ? 'App Access Password enabled/updated.' : 'App Access Password disabled.',
      });
      await loadIdentity();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to update App Access Password.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRequestAccessResetOtp = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        otpId: string;
        maskedEmail: string;
        deliveryStatus: string;
        failureReason?: string;
      }>('/api/identity/access-password/forgot/request', { method: 'POST' });
      setAccessOtpId(res.otpId);
      setAccessForgotStep('OTP');
      await loadNotifications();
      setNotice({
        ok: res.deliveryStatus === 'DELIVERED_IN_APP',
        text:
          res.deliveryStatus === 'DELIVERED_IN_APP'
            ? 'In-app reset code delivered to AH Security Notifications above (119s expiry).'
            : `OTP delivery status: ${res.deliveryStatus}.`,
      });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to request OTP.' });
    } finally {
      setBusy(false);
    }
  };

  const handleResetAccessPassword = async (disable: boolean) => {
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch('/api/identity/access-password/forgot/reset', {
        method: 'POST',
        body: JSON.stringify({
          otpId: accessOtpId,
          code: accessOtpCode,
          disable,
          newAccessPassword: disable ? '' : accessResetPw,
        }),
      });
      setAccessForgotStep('IDLE');
      setAccessOtpCode('');
      setAccessResetPw('');
      setNotice({ ok: true, text: disable ? 'App Access Password removed.' : 'App Access Password reset successfully.' });
      await loadIdentity();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Reset failed.' });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-5 text-xs text-[#A6A6A6]">
        Loading account identity security...
      </div>
    );
  }

  if (!identity?.hasPasswordAuth) {
    return (
      <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-5 space-y-2">
        <div className="flex items-center gap-2 text-sm font-bold text-[#F5D76E]">
          <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
          <span>Email &amp; Password Identity</span>
        </div>
        <p className="text-xs text-[#A6A6A6]">
          Your legacy terminal session ({identity?.ahUid}) is active and all records are preserved.
          Sign out and create or sign into an email-verified account to enable Gmail changes, password management, and optional App Access Password locks.
        </p>
      </div>
    );
  }

  const pwRules = checkPasswordRules(newPassword);

  return (
    <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#302719] pb-3">
        <div>
          <h2 className="font-display text-sm font-bold text-[#F5D76E] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
            <span>Account Credentials &amp; Security</span>
          </h2>
          <p className="text-xs text-[#A6A6A6] mt-0.5">
            {identity.maskedEmail} · {identity.emailVerified ? 'Verified Email' : 'Unverified'} · UID {identity.ahUid} preserved on every change.
          </p>
        </div>
        <div className="flex items-center gap-2 relative">
          <button
            type="button"
            onClick={handleToggleNotifs}
            aria-label="AH Security Notifications"
            title="AH Security Notifications"
            className="relative w-8 h-8 rounded border border-[#302719] bg-[#050505] text-[#F5D76E] hover:border-[#D4AF37] inline-flex items-center justify-center cursor-pointer"
          >
            <Bell className="w-4 h-4" />
            {unreadCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#D4AF37] text-[#050505] text-[10px] font-bold leading-none inline-flex items-center justify-center">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="absolute right-0 top-10 z-50 w-[min(88vw,320px)] rounded-lg border border-[#D4AF37]/50 bg-[#0D0D0D] shadow-2xl p-3 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#302719] pb-1.5">
                <span className="text-xs font-bold text-[#F5D76E]">AH Security Notifications</span>
                <button
                  type="button"
                  onClick={() => setNotifOpen(false)}
                  aria-label="Close notifications"
                  className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[10px] text-[#C8C8C8] bg-[#17140D] border border-[#302719] rounded p-2">
                In-app codes only — does not prove Gmail ownership or act as independent 2FA.
              </div>
              <div className="max-h-56 overflow-y-auto space-y-2">
                {notifs.length === 0 ? (
                  <div className="py-4 text-center text-[11px] text-[#8C8C8C]">No security codes yet.</div>
                ) : (
                  notifs.map((n) => {
                    const active = n.status === 'ACTIVE' && Boolean(n.code);
                    return (
                      <div key={n.id} className="rounded border border-[#302719] bg-[#050505] p-2 space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[#F5F5F5] font-medium truncate">{n.purposeLabel}</span>
                          <span className={`font-mono text-[10px] ${active ? 'text-[#F5D76E]' : 'text-[#8C8C8C]'}`}>
                            {active ? `${n.remainingSec}s` : n.status}
                          </span>
                        </div>
                        {active && n.code ? (
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-base font-bold tracking-[0.3em] text-[#F5D76E]">
                              {n.code}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopyNotifCode(n.id, n.code!)}
                              className="px-2 py-0.5 rounded border border-[#D4AF37]/40 text-[10px] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                            >
                              {copiedId === n.id ? <Check className="w-3 h-3 text-[#00D68F]" /> : <Copy className="w-3 h-3" />}
                              <span>{copiedId === n.id ? 'Copied' : 'Copy'}</span>
                            </button>
                          </div>
                        ) : (
                          <div className="text-[10px] text-[#8C8C8C]">Code cleared ({n.status.toLowerCase()}).</div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          <div className="flex items-center gap-1 p-1 bg-[#050505] border border-[#302719] rounded-md">
            {([
              { id: 'GMAIL', label: 'Change Gmail', icon: Mail },
              { id: 'PASSWORD', label: 'Password', icon: KeyRound },
              { id: 'ACCESS', label: 'Access Lock', icon: Lock },
            ] as const).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActivePanel(tab.id);
                    setNotice(null);
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                    activePanel === tab.id ? 'bg-[#D4AF37] text-[#050505]' : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
            notice.ok
              ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
              : 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF8A92]'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
          <span>{notice.text}</span>
        </div>
      )}

      {activePanel === 'GMAIL' && (
        <div className="space-y-3">
          {emailStep === 'START' && (
            <form onSubmit={handleStartEmailChange} className="space-y-3 max-w-md">
              <p className="text-xs text-[#A6A6A6]">
                Changing your Gmail requires your current password, an OTP sent to your old email, and a second OTP sent to your new email. Your UID and all history remain unchanged.
              </p>
              <input
                type="password"
                required
                value={emailCurrPassword}
                onChange={(e) => setEmailCurrPassword(e.target.value)}
                placeholder="Current AH TRADING password"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <button
                type="submit"
                disabled={busy}
                className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Generating OTP...' : 'Request In-App OTP'}
              </button>
            </form>
          )}
          {emailStep === 'OLD_OTP' && (
            <form onSubmit={handleVerifyOldEmailOtp} className="space-y-3 max-w-md">
              <input
                type="text"
                required
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={6}
                value={oldOtpCode}
                onChange={(e) => setOldOtpCode(e.target.value.toUpperCase())}
                placeholder="4-letter In-App OTP (Step 1)"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm font-mono uppercase tracking-widest text-[#F5D76E] focus:outline-none focus:border-[#D4AF37]"
              />
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="New Gmail address"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {busy ? 'Verifying...' : 'Verify Old & Send New OTP'}
                </button>
                <button
                  type="button"
                  onClick={() => setEmailStep('START')}
                  className="h-9 px-3 rounded border border-[#302719] text-xs text-[#A6A6A6] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          {emailStep === 'NEW_OTP' && (
            <form onSubmit={handleCompleteEmailChange} className="space-y-3 max-w-md">
              <input
                type="text"
                required
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={6}
                value={newOtpCode}
                onChange={(e) => setNewOtpCode(e.target.value.toUpperCase())}
                placeholder="4-letter In-App OTP (Step 2)"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm font-mono uppercase tracking-widest text-[#F5D76E] focus:outline-none focus:border-[#D4AF37]"
              />
              <button
                type="submit"
                disabled={busy}
                className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Updating...' : 'Confirm & Update Gmail'}
              </button>
            </form>
          )}
        </div>
      )}

      {activePanel === 'PASSWORD' && (
        <div className="space-y-3 max-w-md">
          {pwStep === 'START' ? (
            <form onSubmit={handleStartPasswordChange} className="space-y-3">
              <p className="text-xs text-[#A6A6A6]">
                Verify your current password and enter a one-time in-app OTP from AH Security Notifications before setting a new password.
              </p>
              <input
                type="password"
                required
                value={currPassword}
                onChange={(e) => setCurrPassword(e.target.value)}
                placeholder="Current AH TRADING password"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <button
                type="submit"
                disabled={busy}
                className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Sending OTP...' : 'Verify & Send OTP'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleCompletePasswordChange} className="space-y-3">
              <input
                type="text"
                required
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={6}
                value={pwOtpCode}
                onChange={(e) => setPwOtpCode(e.target.value.toUpperCase())}
                placeholder="4-letter In-App OTP"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm font-mono uppercase tracking-widest text-[#F5D76E] focus:outline-none focus:border-[#D4AF37]"
              />
              <input
                type="password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password (10+ chars, 6 letters, 3 digits, 1 special)"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <div className="grid grid-cols-2 gap-1 text-[11px] font-mono">
                <span className={pwRules.minLength ? 'text-[#00D68F]' : 'text-[#8C8C8C]'}>{pwRules.minLength ? '✓' : '·'} 10+ chars</span>
                <span className={pwRules.minLetters ? 'text-[#00D68F]' : 'text-[#8C8C8C]'}>{pwRules.minLetters ? '✓' : '·'} 6+ letters</span>
                <span className={pwRules.minDigits ? 'text-[#00D68F]' : 'text-[#8C8C8C]'}>{pwRules.minDigits ? '✓' : '·'} 3+ digits</span>
                <span className={pwRules.hasSpecial ? 'text-[#00D68F]' : 'text-[#8C8C8C]'}>{pwRules.hasSpecial ? '✓' : '·'} 1+ special</span>
              </div>
              <input
                type="password"
                required
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Confirm new password"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {busy ? 'Updating...' : 'Update Password'}
                </button>
                <button
                  type="button"
                  onClick={() => setPwStep('START')}
                  className="h-9 px-3 rounded border border-[#302719] text-xs text-[#A6A6A6] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {activePanel === 'ACCESS' && (
        <div className="space-y-3 max-w-md">
          <div className="text-xs text-[#A6A6A6]">
            Status:{' '}
            <strong className={identity.appAccessPasswordEnabled ? 'text-[#00D68F]' : 'text-[#E5E5E5]'}>
              {identity.appAccessPasswordEnabled ? 'ENABLED (Asked on reopen)' : 'DISABLED (Skipped on reopen)'}
            </strong>
          </div>
          {accessForgotStep === 'IDLE' ? (
            <div className="space-y-3">
              <input
                type="password"
                value={accessCurrAccountPw}
                onChange={(e) => setAccessCurrAccountPw(e.target.value)}
                placeholder="Current main account password"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <input
                type="password"
                value={accessNewPw}
                onChange={(e) => setAccessNewPw(e.target.value)}
                placeholder="New App Access Password (4+ chars)"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy || !accessCurrAccountPw}
                  onClick={() => void handleUpdateAccessPassword(true)}
                  className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Enable / Save Lock
                </button>
                {identity.appAccessPasswordEnabled && (
                  <button
                    type="button"
                    disabled={busy || !accessCurrAccountPw}
                    onClick={() => void handleUpdateAccessPassword(false)}
                    className="h-9 px-4 rounded border border-[#FF4D5A]/40 text-xs text-[#FF8A92] cursor-pointer disabled:opacity-50"
                  >
                    Disable Lock
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRequestAccessResetOtp()}
                  className="h-9 px-3 rounded border border-[#302719] text-xs text-[#F5D76E] cursor-pointer"
                >
                  Forgot Access Password?
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <input
                type="text"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={6}
                value={accessOtpCode}
                onChange={(e) => setAccessOtpCode(e.target.value.toUpperCase())}
                placeholder="4-letter In-App OTP"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm font-mono uppercase tracking-widest text-[#F5D76E] focus:outline-none focus:border-[#D4AF37]"
              />
              <input
                type="password"
                value={accessResetPw}
                onChange={(e) => setAccessResetPw(e.target.value)}
                placeholder="New App Access Password"
                className="w-full h-10 px-3 rounded bg-[#050505] border border-[#302719] text-sm text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleResetAccessPassword(false)}
                  className="h-9 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-semibold cursor-pointer"
                >
                  Reset Access Password
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleResetAccessPassword(true)}
                  className="h-9 px-3 rounded border border-[#FF4D5A]/40 text-xs text-[#FF8A92] cursor-pointer"
                >
                  Remove Lock
                </button>
                <button
                  type="button"
                  onClick={() => setAccessForgotStep('IDLE')}
                  className="h-9 px-3 rounded border border-[#302719] text-xs text-[#A6A6A6] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
