import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import {
  appendUniqueCookie,
  type AuthedRequest,
  buildHardenedCookieHeader,
  checkRateLimit,
  clearAuthFailures,
  extractBearerToken,
  getClientIp,
  getUserPinSecuritySummary,
  parseCookies,
  recordAuthFailure,
  REMEMBER_COOKIE_NAME,
  REMEMBER_TTL_MS,
  requireAdminSession,
  requireSession,
  setRememberCookie,
  signSessionToken,
  verifySessionToken,
} from './auth.ts';
import { isTraderSuspended, pushDiagnosticLog } from './adminCenterStore.ts';
import {
  generateIdentityCard,
  getActiveIdentityCardByTraderId,
  getRecoveryCardUploadById,
  isIdentityCardDownloadGateRequired,
  serializeCardSafe,
  verifyCardForRecovery,
} from './identityCardStore.ts';
import {
  getEmailProviderStatus,
  maskEmail,
  sendRecoveryDecisionEmail,
  sendRecoveryLinkEmail,
} from './emailDeliveryService.ts';
import {
  approveRecoveryRequest,
  checkOtpRateLimit,
  checkRecentDuplicateOtpRequest,
  completeRecoveryRequest,
  consumeVerificationGrant,
  createIdentityCredential,
  createInAppOtpNotification,
  createOtpRecord,
  createRecoveryRequest,
  findCredentialByAhUid,
  findCredentialByEmail,
  getCredentialByTraderId,
  getIdentityOverviewStats,
  getOtpRecordById,
  getRecoveryRequestById,
  isValidEmailFormat,
  listAdminSafeIdentityUsers,
  listAdminSafeOtpLogs,
  listAdminSafeRecoveryRequests,
  listAdminSafeSecurityEvents,
  listInAppOtpNotificationsForOwner,
  markCredentialLastLogin,
  markInAppNotificationsReadForOwner,
  normalizeEmail,
  OTP_EXPIRY_SECONDS,
  type OtpPurpose,
  recordSecurityEvent,
  RECOVERY_REJECTED_MESSAGE,
  RECOVERY_TOKEN_EXPIRY_HOURS,
  redeemRecoveryToken,
  rejectRecoveryRequest,
  updateAccountAppAccessPassword,
  updateAccountEmail,
  updateAccountPassword,
  updateOtpDeliveryStatus,
  updateRecoveryDelivery,
  validatePasswordPolicy,
  verifyAccountPassword,
  verifyAppAccessPassword,
  verifyOtpCode,
} from './identityStore.ts';
import { getMarketCandles } from './marketData.ts';
import {
  getLoginSignInAiStatus,
  type LoginSignInAiTask,
  runLoginSignInAiTask,
} from './loginSignInAiService.ts';
import { resolveSafeUploadFile, strictImageUpload, verifyImageMagicBytes } from './mediaUpload.ts';
import {
  addAuditLog,
  findTraderAccountByAhUid,
  findTraderAccountByIdentity,
  findVipMemberByIdentity,
  getTraderAccountById,
  getUserProfile,
  issueRememberToken,
  resolveOrCreateTraderAccount,
  revokeAllRememberTokensForTrader,
  updateTraderAccountEmail,
  updateTraderLastLogin,
  updateUserAvatarUrl,
  updateUserProfile,
} from './store.ts';

interface IdentityRouteDeps {
  broadcastAdminWs?: (event: unknown) => void;
}

const MIN_AVATAR_DIM = 96;
const MAX_AVATAR_DIM = 4096;
const NOTIF_CHANNEL_COOKIE = 'ah_auth_notif_channel';
const NOTIF_CHANNEL_RE = /^ach-[A-Za-z0-9_-]{20,128}$/;

interface LoginChallenge {
  id: string;
  traderId: string;
  emailNormalized: string;
  otpId: string;
  channelId: string;
  rememberMe: boolean;
  createdAt: number;
  expiresAt: number;
}

const loginChallenges = new Map<string, LoginChallenge>();
const inFlightOtpDispatches = new Set<string>();

function readNotifChannelId(req: Request): string | undefined {
  const headerVal = String(req.headers['x-ah-notif-channel'] || '').trim();
  if (NOTIF_CHANNEL_RE.test(headerVal)) return headerVal;
  const cookies = parseCookies(req);
  const cookieVal = String(cookies[NOTIF_CHANNEL_COOKIE] || '').trim();
  if (NOTIF_CHANNEL_RE.test(cookieVal)) return cookieVal;
  return undefined;
}

function writeNotifChannelCookie(req: Request, res: Response, channelId: string): void {
  const cookieLine = buildHardenedCookieHeader(req, NOTIF_CHANNEL_COOKIE, channelId, 2 * 60 * 60);
  appendUniqueCookie(res, NOTIF_CHANNEL_COOKIE, cookieLine);
}

function clearNotifChannelCookie(req: Request, res: Response): void {
  const cookieLine = buildHardenedCookieHeader(req, NOTIF_CHANNEL_COOKIE, '', 0);
  appendUniqueCookie(res, NOTIF_CHANNEL_COOKIE, cookieLine);
}

function getOrIssueNotifChannelId(req: Request, res: Response): string {
  const existing = readNotifChannelId(req);
  if (existing) return existing;
  const issued = `ach-${crypto.randomBytes(24).toString('base64url')}`;
  writeNotifChannelCookie(req, res, issued);
  return issued;
}

function readOptionalAuthenticatedTraderId(req: Request): string | undefined {
  const bearer = extractBearerToken(req);
  if (!bearer) return undefined;
  const session = verifySessionToken(bearer);
  if (!session || !session.sub) return undefined;
  return session.sub;
}

const PURPOSE_LABELS: Record<OtpPurpose, string> = {
  REGISTER: 'Account Registration',
  LOGIN: 'Account Sign-In',
  EMAIL_CHANGE_OLD: 'Current Gmail Verification',
  EMAIL_CHANGE_NEW: 'New Gmail Verification',
  PASSWORD_CHANGE: 'Password Change',
  ACCESS_PASSWORD_RESET: 'App Access Password Reset',
  RECOVERY_CONTACT: 'Recovery Email Verification',
};

function pruneLoginChallenges(): void {
  const now = Date.now();
  for (const [k, v] of loginChallenges.entries()) {
    if (now > v.expiresAt) loginChallenges.delete(k);
  }
}

function readImageDimensions(filePath: string, mimeType: string): { width: number; height: number } | null {
  try {
    const buf = fs.readFileSync(filePath);
    if (mimeType === 'image/png' && buf.length >= 24) {
      return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
      };
    }
    if (mimeType === 'image/jpeg' && buf.length > 4) {
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buf[offset + 1];
        if (marker === 0xd8 || marker === 0xd9) {
          offset += 2;
          continue;
        }
        const len = buf.readUInt16BE(offset + 2);
        if (len < 2 || offset + 2 + len > buf.length) break;
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3 ||
          marker === 0xc5 ||
          marker === 0xc6 ||
          marker === 0xc7 ||
          marker === 0xc9 ||
          marker === 0xca ||
          marker === 0xcb ||
          marker === 0xcd ||
          marker === 0xce ||
          marker === 0xcf
        ) {
          return {
            height: buf.readUInt16BE(offset + 5),
            width: buf.readUInt16BE(offset + 7),
          };
        }
        offset += 2 + len;
      }
      return null;
    }
    if (mimeType === 'image/webp' && buf.length >= 30) {
      const chunk = buf.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X') {
        const width = 1 + buf.readUIntLE(24, 3);
        const height = 1 + buf.readUIntLE(27, 3);
        return { width, height };
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return { width, height };
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return { width, height };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function getAppBaseUrl(req: Request): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

function buildAuthSessionPayload(req: Request, res: Response, traderId: string, rememberMe: boolean) {
  const account = getTraderAccountById(traderId) || resolveOrCreateTraderAccount({ accountKey: traderId });
  const cred = getCredentialByTraderId(account.traderId);
  const member = findVipMemberByIdentity(account.traderId, account.firebaseUid, account.email);
  const profile = getUserProfile(account.traderId);
  const sessionData = {
    sub: account.traderId,
    role: 'TRADER' as const,
    displayName: profile.displayName || member.displayName || account.displayName || 'AH Trader',
  };
  const token = signSessionToken(sessionData);
  const issued = issueRememberToken({
    traderId: account.traderId,
    role: 'TRADER',
    displayName: sessionData.displayName,
    persistent: rememberMe,
  });
  const rememberExpiresAt = issued.expiresAt;
  setRememberCookie(req, res, issued.rawToken, rememberMe ? REMEMBER_TTL_MS : null);

  const pinSec = getUserPinSecuritySummary(account.traderId);
  return {
    token,
    session: sessionData,
    member,
    profile,
    remembered: rememberMe,
    appAccessPasswordEnabled: Boolean(cred?.appAccessPasswordEnabled),
    emailVerified: Boolean(cred?.emailVerified),
    securityPolicy: {
      ...pinSec,
      globalPolicyVersion: pinSec.policyVersion,
    },
    offlineSecurityEnvelope: {
      policyVersion: pinSec.policyVersion,
      mode: pinSec.effectiveMode,
      globalPinLocked: pinSec.globalPinEnabled,
      pinRequired: pinSec.effectivePinRequired,
      userPinEnabled: pinSec.userPinEnabled,
      traderId: account.traderId,
      displayName: sessionData.displayName,
      role: 'TRADER',
      rememberMe,
      expiresAt: rememberMe ? rememberExpiresAt : null,
      syncedAt: new Date().toISOString(),
    },
  };
}

let welcomeCandleCache: { fetchedAt: number; payload: { live: boolean; source: string; symbol: string; candles: Array<{ time: number; open: number; high: number; low: number; close: number }> } } | null = null;

export function registerIdentityRoutes(app: Express, deps: IdentityRouteDeps = {}): void {
  const notifyAdmin = (event: {
    type: string;
    summary: string;
    maskedEmail?: string;
    deliveryStatus?: string;
    ahUid?: string;
    createdAt?: string;
  }) => {
    try {
      deps.broadcastAdminWs?.({
        type: 'identity:event',
        payload: {
          ...event,
          createdAt: event.createdAt || new Date().toISOString(),
        },
      });
    } catch {
      // non-fatal WS notification failure
    }
  };

  const safeRecordEvent = (payload: Parameters<typeof recordSecurityEvent>[0]) => {
    try {
      recordSecurityEvent(payload);
    } catch {
      // Never let admin/audit event recording interrupt user OTP or auth flows
    }
  };

  async function dispatchOtp(input: {
    purpose: OtpPurpose;
    email: string;
    traderId?: string;
    channelId?: string;
    ahUid?: string;
    eventType:
      | 'REGISTRATION_OTP_REQUESTED'
      | 'LOGIN_OTP_REQUESTED'
      | 'PASSWORD_RESET_REQUESTED'
      | 'GMAIL_CHANGE_REQUESTED';
  }) {
    const cleanEmail = normalizeEmail(input.email);
    const dispatchKey = `${input.purpose}:${cleanEmail}`;

    if (inFlightOtpDispatches.has(dispatchKey)) {
      return {
        httpStatus: 429,
        body: {
          ok: false,
          error: 'An OTP request is already being processed. Please wait a moment.',
          retryAfterSec: 3,
          duplicatePrevented: true,
        },
      };
    }

    const dup = checkRecentDuplicateOtpRequest(cleanEmail, input.purpose);
    if (dup.duplicate) {
      return {
        httpStatus: 429,
        body: {
          ok: false,
          error: `A code was just requested. Please wait ${dup.retryAfterSec}s before requesting again.`,
          retryAfterSec: dup.retryAfterSec,
          duplicatePrevented: true,
        },
      };
    }

    const rate = checkOtpRateLimit(cleanEmail);
    if (!rate.allowed) {
      safeRecordEvent({
        type: 'OTP_RATE_LIMITED',
        traderId: input.traderId,
        ahUid: input.ahUid,
        email: cleanEmail,
        summary: `OTP rate limit reached for ${PURPOSE_LABELS[input.purpose]}. 1-hour cooldown enforced.`,
      });
      return {
        httpStatus: 429,
        body: {
          ok: false,
          error: `OTP limit reached (5 per hour). Please wait ${Math.ceil(rate.retryAfterSec / 60)} minute(s) before requesting another code.`,
          retryAfterSec: rate.retryAfterSec,
          remainingInWindow: 0,
          inCooldown: true,
        },
      };
    }

    inFlightOtpDispatches.add(dispatchKey);
    try {
      // Deterministic CSPRNG generation + strict in-app delivery ONLY.
      // NEVER calls Gmail, SMTP, Resend, or any external email service,
      // and NEVER sends the OTP code to AI providers or Admin Panel.
      const { record, otpCode, remainingInWindow } = createOtpRecord({
        purpose: input.purpose,
        email: cleanEmail,
        traderId: input.traderId,
        channelId: input.channelId,
      });

      createInAppOtpNotification({
        otpId: record.id,
        purpose: record.purpose,
        purposeLabel: PURPOSE_LABELS[input.purpose],
        maskedEmail: record.maskedEmail,
        channelId: input.channelId,
        traderId: input.traderId,
        code: otpCode,
        format: record.format,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      });

      updateOtpDeliveryStatus(record.id, {
        status: 'DELIVERED_IN_APP',
        providerName: 'IN_APP',
        deliveryAttempts: 1,
      });

      safeRecordEvent({
        type: input.eventType,
        traderId: input.traderId,
        ahUid: input.ahUid,
        maskedEmail: record.maskedEmail,
        deliveryStatus: 'DELIVERED_IN_APP',
        summary: `${PURPOSE_LABELS[input.purpose]} OTP delivered via AH In-App Security Notifications.`,
      });

      notifyAdmin({
        type: input.eventType,
        maskedEmail: record.maskedEmail,
        deliveryStatus: 'DELIVERED_IN_APP',
        ahUid: input.ahUid,
        summary: `${PURPOSE_LABELS[input.purpose]} OTP · DELIVERED_IN_APP`,
      });

      return {
        httpStatus: 200,
        body: {
          ok: true,
          otpId: record.id,
          channelId: input.channelId,
          purpose: record.purpose,
          maskedEmail: record.maskedEmail,
          format: record.format,
          expiresInSec: OTP_EXPIRY_SECONDS,
          expiresAt: record.expiresAt,
          deliveryStatus: 'DELIVERED_IN_APP',
          deliveryMode: 'IN_APP_NOTIFICATION',
          emailVerificationExternal: false,
          deliveryAttempts: 1,
          provider: 'IN_APP',
          remainingInWindow,
          inCooldown: remainingInWindow === 0,
        },
      };
    } finally {
      inFlightOtpDispatches.delete(dispatchKey);
    }
  }

  // ------------------------------------------
  // PUBLIC: Welcome screen live/illustrative candle feed
  // ------------------------------------------
  app.get('/api/identity/welcome-candles', async (_req, res) => {
    const now = Date.now();
    if (welcomeCandleCache && now - welcomeCandleCache.fetchedAt < 30_000) {
      res.json(welcomeCandleCache.payload);
      return;
    }
    try {
      const result = await Promise.race([
        getMarketCandles('XAUUSD', '15m'),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);
      if (result && Array.isArray(result.candles) && result.candles.length >= 16) {
        const sliced = result.candles.slice(-48).map((c) => ({
          time: Number(c.time),
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
        }));
        const isLive = result.marketStatus === 'LIVE' && sliced.every((c) => Number.isFinite(c.close) && c.close > 0);
        const payload = {
          live: isLive,
          symbol: 'XAUUSD',
          source: isLive ? result.source : 'Illustrative Golden Market Visual',
          candles: isLive ? sliced : [],
        };
        welcomeCandleCache = { fetchedAt: now, payload };
        res.json(payload);
        return;
      }
    } catch {
      // Fall through cleanly to illustrative mode
    }
    const payload = {
      live: false,
      symbol: 'XAUUSD',
      source: 'Illustrative Golden Market Visual',
      candles: [],
    };
    welcomeCandleCache = { fetchedAt: now, payload };
    res.json(payload);
  });

  app.get('/api/identity/public-config', (_req, res) => {
    const provider = getEmailProviderStatus();
    const stats = getIdentityOverviewStats();
    res.json({
      emailConfigured: provider.configured,
      deliveryMode: 'IN_APP_NOTIFICATION',
      emailVerificationExternal: false,
      otpExpirySec: OTP_EXPIRY_SECONDS,
      otpFormat: stats.otpFormat,
      supportWhatsApp: '+923354127737',
      supportEmail: 'ahsanhayatbhadroo@gmail.com',
      recoveryTokenExpiryHours: RECOVERY_TOKEN_EXPIRY_HOURS,
    });
  });

  // ------------------------------------------
  // IN-APP AH SECURITY NOTIFICATIONS (Session/Channel isolated)
  // NEVER returns raw OTP codes to Admin Panel, AI providers, or other sessions.
  // ------------------------------------------
  app.get('/api/identity/notifications', (req, res) => {
    const traderId = readOptionalAuthenticatedTraderId(req);
    if (traderId) {
      const notifications = listInAppOtpNotificationsForOwner({ traderId });
      res.json({
        ok: true,
        scope: 'ACCOUNT',
        deliveryMode: 'IN_APP_NOTIFICATION',
        emailVerificationExternal: false,
        unreadCount: notifications.filter((n) => !n.read && n.status === 'ACTIVE').length,
        notifications,
      });
      return;
    }
    const channelId = getOrIssueNotifChannelId(req, res);
    const notifications = listInAppOtpNotificationsForOwner({ channelId });
    res.json({
      ok: true,
      scope: 'SESSION',
      channelId,
      deliveryMode: 'IN_APP_NOTIFICATION',
      emailVerificationExternal: false,
      unreadCount: notifications.filter((n) => !n.read && n.status === 'ACTIVE').length,
      notifications,
    });
  });

  app.post('/api/identity/notifications/mark-read', (req, res) => {
    const traderId = readOptionalAuthenticatedTraderId(req);
    if (traderId) {
      const updated = markInAppNotificationsReadForOwner({ traderId });
      res.json({ ok: true, updated });
      return;
    }
    const channelId = readNotifChannelId(req);
    const updated = channelId ? markInAppNotificationsReadForOwner({ channelId }) : 0;
    res.json({ ok: true, updated });
  });

  // ------------------------------------------
  // REGISTRATION: Step 1-2 Request & Verify OTP
  // ------------------------------------------
  app.post('/api/identity/register/otp/request', async (req, res) => {
    const ip = getClientIp(req);
    const ipLimit = checkRateLimit(`id-reg-otp:${ip}`);
    if (!ipLimit.allowed) {
      res.status(429).json({ error: `Too many requests. Try again in ${ipLimit.retryAfterSec}s.` });
      return;
    }

    const email = normalizeEmail(req.body?.email);
    if (!isValidEmailFormat(email)) {
      res.status(400).json({ error: 'Please enter a valid Gmail or email address.' });
      return;
    }

    const existingCred = findCredentialByEmail(email);
    if (existingCred) {
      recordAuthFailure(`id-reg-otp:${ip}`);
      res.status(409).json({
        error: 'An account with this email already exists. Please use LOGIN ACCOUNT or Forgot Account.',
      });
      return;
    }

    const channelId = getOrIssueNotifChannelId(req, res);
    const out = await dispatchOtp({
      purpose: 'REGISTER',
      email,
      channelId,
      eventType: 'REGISTRATION_OTP_REQUESTED',
    });
    res.status(out.httpStatus).json(out.body);
  });

  app.post('/api/identity/register/otp/verify', (req, res) => {
    const ip = getClientIp(req);
    const ipLimit = checkRateLimit(`id-reg-verify:${ip}`);
    if (!ipLimit.allowed) {
      res.status(429).json({ error: `Too many attempts. Try again in ${ipLimit.retryAfterSec}s.` });
      return;
    }
    const otpId = String(req.body?.otpId || '').trim();
    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code || '').trim();
    const channelId = readNotifChannelId(req);
    if (!otpId || !code) {
      res.status(400).json({ error: 'Verification code is required.' });
      return;
    }
    const check = verifyOtpCode({ otpId, purpose: 'REGISTER', email, code, channelId });
    if (!check.ok) {
      recordAuthFailure(`id-reg-verify:${ip}`);
      res.status(400).json({ error: check.error || 'Invalid verification code.' });
      return;
    }
    clearAuthFailures(`id-reg-verify:${ip}`);
    safeRecordEvent({
      type: 'EMAIL_VERIFIED',
      email: check.emailNormalized,
      deliveryStatus: 'VERIFIED',
      summary: 'Registration in-app OTP verification completed (not external Gmail ownership proof).',
    });
    notifyAdmin({
      type: 'EMAIL_VERIFIED',
      maskedEmail: check.emailNormalized ? maskEmail(check.emailNormalized) : undefined,
      deliveryStatus: 'VERIFIED',
      summary: 'Registration in-app OTP verified',
    });
    res.json({
      ok: true,
      emailNormalized: check.emailNormalized,
      verificationGrantToken: check.verificationGrantToken,
      emailVerificationExternal: false,
    });
  });

  // ------------------------------------------
  // REGISTRATION: Step 4 Mandatory Profile Picture Upload (pre-auth validated)
  // ------------------------------------------
  app.post('/api/identity/register/avatar', (req, res) => {
    const ip = getClientIp(req);
    const ipLimit = checkRateLimit(`id-avatar:${ip}`);
    if (!ipLimit.allowed) {
      res.status(429).json({ error: `Too many uploads. Try again in ${ipLimit.retryAfterSec}s.` });
      return;
    }
    strictImageUpload.single('file')(req, res, (err: unknown) => {
      if (err) {
        const msg = err instanceof Error ? err.message : 'Invalid profile image upload.';
        res.status(400).json({ error: msg });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please select a PNG, JPEG, or WEBP profile picture.' });
        return;
      }
      if (!verifyImageMagicBytes(file.path, file.mimetype)) {
        try {
          fs.unlinkSync(file.path);
        } catch {
          // ignore
        }
        res.status(400).json({ error: 'Uploaded file content does not match a valid PNG, JPEG, or WEBP image.' });
        return;
      }
      const dims = readImageDimensions(file.path, file.mimetype);
      if (!dims || dims.width < MIN_AVATAR_DIM || dims.height < MIN_AVATAR_DIM) {
        try {
          fs.unlinkSync(file.path);
        } catch {
          // ignore
        }
        res.status(400).json({
          error: `Image dimensions must be at least ${MIN_AVATAR_DIM}×${MIN_AVATAR_DIM} pixels.`,
        });
        return;
      }
      if (dims.width > MAX_AVATAR_DIM || dims.height > MAX_AVATAR_DIM) {
        try {
          fs.unlinkSync(file.path);
        } catch {
          // ignore
        }
        res.status(400).json({
          error: `Image dimensions must not exceed ${MAX_AVATAR_DIM}×${MAX_AVATAR_DIM} pixels.`,
        });
        return;
      }
      res.json({
        ok: true,
        avatarUrl: `/uploads/${path.basename(file.path)}`,
        width: dims.width,
        height: dims.height,
        sizeBytes: file.size,
      });
    });
  });

  // ------------------------------------------
  // REGISTRATION: Step 7 Complete Account Creation
  // ------------------------------------------
  app.post('/api/identity/register/complete', (req, res) => {
    const verificationGrantToken = String(req.body?.verificationGrantToken || '').trim();
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    const confirmPassword = String(req.body?.confirmPassword ?? password);
    const displayName = String(req.body?.displayName || '').trim().slice(0, 80);
    const avatarUrl = String(req.body?.avatarUrl || '').trim().slice(0, 300);
    const appAccessPasswordEnabled = Boolean(req.body?.appAccessPasswordEnabled);
    const appAccessPassword = String(req.body?.appAccessPassword || '');
    const rememberMe = req.body?.rememberMe !== false;

    if (!isValidEmailFormat(email)) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    if (findCredentialByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const policy = validatePasswordPolicy(password);
    if (!policy.valid) {
      res.status(400).json({ error: policy.errors.join(' '), checks: policy.checks });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Password and confirmation do not match.' });
      return;
    }
    if (!displayName || displayName.length < 2) {
      res.status(400).json({ error: 'A display name (at least 2 characters) is mandatory.' });
      return;
    }
    if (!avatarUrl || !avatarUrl.startsWith('/uploads/')) {
      res.status(400).json({ error: 'A valid profile picture upload is mandatory.' });
      return;
    }
    const safeAvatarPath = resolveSafeUploadFile(avatarUrl);
    if (!safeAvatarPath || !fs.existsSync(safeAvatarPath)) {
      res.status(400).json({ error: 'Uploaded profile picture could not be verified. Please upload again.' });
      return;
    }
    if (appAccessPasswordEnabled && appAccessPassword.length < 4) {
      res.status(400).json({ error: 'Optional App Access Password must be at least 4 characters.' });
      return;
    }

    const grantCheck = consumeVerificationGrant({
      token: verificationGrantToken,
      purpose: 'REGISTER',
      email,
    });
    if (!grantCheck.ok) {
      res.status(400).json({ error: grantCheck.error || 'In-app verification code check required.' });
      return;
    }

    // Reuse existing trader account if email already exists in legacy store (prevent duplicates).
    const existingLegacy = findTraderAccountByIdentity({ email });
    const account = existingLegacy
      ? resolveOrCreateTraderAccount({
          accountKey: existingLegacy.accountKey,
          firebaseUid: existingLegacy.firebaseUid,
          email,
          displayName,
        })
      : resolveOrCreateTraderAccount({
          accountKey: `email-${crypto.createHash('sha256').update(email).digest('hex').slice(0, 24)}`,
          email,
          displayName,
        });

    const ahUid = account.ahUid || getUserProfile(account.traderId).ahUid;
    updateUserProfile(account.traderId, { displayName });
    updateUserAvatarUrl(account.traderId, `/uploads/${path.basename(safeAvatarPath)}`);

    createIdentityCredential({
      traderId: account.traderId,
      ahUid,
      email,
      password,
      appAccessPasswordEnabled,
      appAccessPassword: appAccessPasswordEnabled ? appAccessPassword : undefined,
    });

    try {
      addAuditLog(account.traderId, 'ACCOUNT_CREATED_EMAIL_OTP', ahUid, `Account created with verified email (${ahUid})`);
    } catch {
      // Non-fatal: never block user registration if admin audit log fails
    }
    safeRecordEvent({
      type: 'ACCOUNT_CREATED',
      traderId: account.traderId,
      ahUid,
      email,
      deliveryStatus: 'VERIFIED',
      summary: `New account created (${ahUid}). Existing legacy records preserved: ${existingLegacy ? 'YES' : 'NO'}.`,
    });
    notifyAdmin({
      type: 'ACCOUNT_CREATED',
      ahUid,
      maskedEmail: maskEmail(email),
      summary: `New account created (${ahUid})`,
    });

    const { card: identityCard } = generateIdentityCard({
      traderId: account.traderId,
      ahUid,
      displayName,
      avatarUrl: `/uploads/${path.basename(safeAvatarPath)}`,
      accountType: 'TRADER',
      downloadRequired: true,
      actor: account.traderId,
    });

    const sessionPayload = buildAuthSessionPayload(req, res, account.traderId, rememberMe);
    clearNotifChannelCookie(req, res);
    res.status(201).json({
      ok: true,
      ahUid,
      restoredExistingAccount: Boolean(existingLegacy),
      identityCardGateRequired: true,
      identityCard: serializeCardSafe(identityCard),
      ...sessionPayload,
    });
  });

  // ------------------------------------------
  // LOGIN: Step 1 Credentials Check (issues fresh OTP; NO session yet!)
  // ------------------------------------------
  app.post('/api/identity/login/credentials', async (req, res) => {
    pruneLoginChallenges();
    const ip = getClientIp(req);
    const rateKey = `id-login:${ip}`;
    const ipLimit = checkRateLimit(rateKey);
    if (!ipLimit.allowed) {
      res.status(429).json({
        error: `Too many failed login attempts. Try again in ${ipLimit.retryAfterSec}s.`,
        retryAfterSec: ipLimit.retryAfterSec,
      });
      return;
    }

    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    const rememberMe = req.body?.rememberMe !== false;

    if (!isValidEmailFormat(email) || !password) {
      res.status(400).json({ error: 'Invalid email or password.' });
      return;
    }

    const cred = findCredentialByEmail(email);
    if (!cred || !verifyAccountPassword(cred.traderId, password)) {
      recordAuthFailure(rateKey);
      recordSecurityEvent({
        type: 'LOGIN_FAILED',
        email,
        summary: 'Failed login attempt (invalid credentials).',
      });
      // Generic message to prevent account enumeration
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    let susp: { suspended: boolean; reason?: string } = { suspended: false };
    try {
      susp = isTraderSuspended(cred.traderId);
    } catch {
      // Keep login OTP operational even if admin center store encounters a runtime error; still honor cred.status
    }
    if (susp.suspended || cred.status === 'SUSPENDED') {
      res.status(403).json({
        error: susp.reason || 'Your account has been suspended by Administrator.',
        code: 'USER_SUSPENDED',
      });
      return;
    }

    clearAuthFailures(rateKey);

    const channelId = getOrIssueNotifChannelId(req, res);
    const out = await dispatchOtp({
      purpose: 'LOGIN',
      email: cred.email,
      traderId: cred.traderId,
      channelId,
      ahUid: cred.ahUid,
      eventType: 'LOGIN_OTP_REQUESTED',
    });

    if (out.httpStatus !== 200 || !out.body.ok || !('otpId' in out.body)) {
      res.status(out.httpStatus).json(out.body);
      return;
    }

    const challengeId = `lch-${crypto.randomUUID()}`;
    loginChallenges.set(challengeId, {
      id: challengeId,
      traderId: cred.traderId,
      emailNormalized: cred.email,
      otpId: String(out.body.otpId),
      channelId,
      rememberMe,
      createdAt: Date.now(),
      expiresAt: Date.now() + (OTP_EXPIRY_SECONDS + 180) * 1000,
    });

    res.json({
      ...out.body,
      loginChallengeId: challengeId,
    });
  });

  app.post('/api/identity/login/otp/resend', async (req, res) => {
    pruneLoginChallenges();
    const challengeId = String(req.body?.loginChallengeId || '').trim();
    const challenge = loginChallenges.get(challengeId);
    if (!challenge) {
      res.status(400).json({ error: 'Login session expired. Please sign in with your password again.' });
      return;
    }
    const reqChannelId = readNotifChannelId(req);
    if (!reqChannelId || reqChannelId !== challenge.channelId) {
      res.status(403).json({ error: 'Login session is bound to a different browser session.' });
      return;
    }
    const cred = getCredentialByTraderId(challenge.traderId);
    if (!cred) {
      res.status(400).json({ error: 'Login session expired. Please sign in again.' });
      return;
    }
    const out = await dispatchOtp({
      purpose: 'LOGIN',
      email: cred.email,
      traderId: cred.traderId,
      channelId: challenge.channelId,
      ahUid: cred.ahUid,
      eventType: 'LOGIN_OTP_REQUESTED',
    });
    if (out.httpStatus === 200 && out.body.ok && 'otpId' in out.body) {
      challenge.otpId = String(out.body.otpId);
      challenge.expiresAt = Date.now() + (OTP_EXPIRY_SECONDS + 180) * 1000;
    }
    res.status(out.httpStatus).json({ ...out.body, loginChallengeId: challengeId });
  });

  // ------------------------------------------
  // LOGIN: Step 2 Verify Fresh OTP -> Restore Original User Account
  // ------------------------------------------
  app.post('/api/identity/login/verify-otp', (req, res) => {
    pruneLoginChallenges();
    const ip = getClientIp(req);
    const rateKey = `id-login-otp:${ip}`;
    const ipLimit = checkRateLimit(rateKey);
    if (!ipLimit.allowed) {
      res.status(429).json({ error: `Too many attempts. Try again in ${ipLimit.retryAfterSec}s.` });
      return;
    }

    const challengeId = String(req.body?.loginChallengeId || '').trim();
    const code = String(req.body?.code || '').trim();
    const channelId = readNotifChannelId(req);
    const challenge = loginChallenges.get(challengeId);
    if (!challenge) {
      res.status(400).json({ error: 'Login verification expired. Please enter your password again.' });
      return;
    }

    const verify = verifyOtpCode({
      otpId: challenge.otpId,
      purpose: 'LOGIN',
      email: challenge.emailNormalized,
      code,
      channelId,
      traderId: challenge.traderId,
    });
    if (!verify.ok) {
      recordAuthFailure(rateKey);
      res.status(400).json({ error: verify.error || 'Invalid verification code.' });
      return;
    }

    // Consume verification grant immediately so it cannot be replayed
    if (verify.verificationGrantToken) {
      consumeVerificationGrant({
        token: verify.verificationGrantToken,
        purpose: 'LOGIN',
        email: challenge.emailNormalized,
        traderId: challenge.traderId,
      });
    }

    loginChallenges.delete(challengeId);
    clearAuthFailures(rateKey);

    markCredentialLastLogin(challenge.traderId);
    updateTraderLastLogin(challenge.traderId);

    const cred = getCredentialByTraderId(challenge.traderId);
    safeRecordEvent({
      type: 'LOGIN_COMPLETED',
      traderId: challenge.traderId,
      ahUid: cred?.ahUid,
      maskedEmail: maskEmail(challenge.emailNormalized),
      deliveryStatus: 'VERIFIED',
      summary: `Login completed with password + in-app OTP (${cred?.ahUid || 'USER'}). Original account restored.`,
    });
    notifyAdmin({
      type: 'LOGIN_COMPLETED',
      ahUid: cred?.ahUid,
      maskedEmail: maskEmail(challenge.emailNormalized),
      deliveryStatus: 'VERIFIED',
      summary: `Login completed (${cred?.ahUid || 'USER'})`,
    });

    const sessionPayload = buildAuthSessionPayload(req, res, challenge.traderId, challenge.rememberMe);
    clearNotifChannelCookie(req, res);
    res.json({
      ok: true,
      restoredAhUid: sessionPayload.profile.ahUid,
      ...sessionPayload,
    });
  });

  // ------------------------------------------
  // FORGOT ACCOUNT & MANUAL RECOVERY (Phase 8)
  // ------------------------------------------
  app.post('/api/identity/recovery/request', (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`id-recovery:${ip}`);
    if (!limit.allowed) {
      res.status(429).json({ error: `Too many requests. Try again in ${limit.retryAfterSec}s.` });
      return;
    }
    const ahUid = String(req.body?.ahUid || '').trim().slice(0, 40);
    const claimedEmail = String(req.body?.registeredEmail || '').trim().slice(0, 160);
    const contactPhone = String(req.body?.contactPhone || '').trim().slice(0, 40);
    const displayName = String(req.body?.displayName || '').trim().slice(0, 80);
    const reason = String(req.body?.reason || '').trim().slice(0, 1200);
    const newContactEmail = String(req.body?.newContactEmail || '').trim().slice(0, 160);

    if (!displayName || displayName.length < 2) {
      res.status(400).json({ error: 'Display name is required for manual ownership verification.' });
      return;
    }
    if (!reason || reason.length < 10) {
      res.status(400).json({ error: 'Please explain your recovery request (at least 10 characters).' });
      return;
    }
    if (!ahUid && !claimedEmail && !contactPhone) {
      res.status(400).json({ error: 'Provide at least your AH UID, registered email, or contact number.' });
      return;
    }
    if (claimedEmail && !isValidEmailFormat(claimedEmail)) {
      res.status(400).json({ error: 'Registered email format is invalid.' });
      return;
    }
    if (newContactEmail && !isValidEmailFormat(newContactEmail)) {
      res.status(400).json({ error: 'New contact email format is invalid.' });
      return;
    }

    const recoveryCardUploadId = String(req.body?.recoveryCardUploadId || '').trim().slice(0, 64) || undefined;
    const submittedCardId = String(req.body?.submittedCardId || '').trim().slice(0, 40) || undefined;
    const submittedQrToken = String(req.body?.submittedQrToken || '').trim().slice(0, 128) || undefined;

    let cardVerificationStatus: 'MATCHED' | 'MISMATCH' | 'REVOKED' | 'MANUAL_REVIEW_REQUIRED' | undefined;
    let cardVerificationSummary: string | undefined;

    if (recoveryCardUploadId) {
      const uploaded = getRecoveryCardUploadById(recoveryCardUploadId);
      if (uploaded) {
        cardVerificationStatus = uploaded.matchStatus;
        cardVerificationSummary = uploaded.matchSummary;
      }
    }

    if (submittedCardId || submittedQrToken) {
      const cardCheck = verifyCardForRecovery({
        claimedAhUid: ahUid || undefined,
        submittedCardId,
        submittedQrToken,
      });
      cardVerificationStatus = cardCheck.status;
      cardVerificationSummary = cardCheck.summary;
      if (cardCheck.status === 'REVOKED') {
        res.status(400).json({ error: cardCheck.summary, cardVerificationStatus: 'REVOKED' });
        return;
      }
      if (cardCheck.status === 'MISMATCH') {
        res.status(400).json({ error: cardCheck.summary, cardVerificationStatus: 'MISMATCH' });
        return;
      }
    }

    const record = createRecoveryRequest({
      ahUid: ahUid || undefined,
      claimedEmail: claimedEmail || undefined,
      contactPhone: contactPhone || undefined,
      displayName,
      reason,
      newContactEmail: newContactEmail || undefined,
      recoveryCardUploadId,
      submittedCardId,
      cardVerificationStatus,
      cardVerificationSummary,
    });

    recordSecurityEvent({
      type: 'RECOVERY_SUBMITTED',
      traderId: record.matchedTraderId,
      ahUid: record.ahUid,
      maskedEmail: record.newContactEmailMasked || record.claimedEmailMasked,
      summary: `Manual account recovery submitted (${record.id})${cardVerificationStatus ? ` [Card: ${cardVerificationStatus}]` : ''}. Pending admin review.`,
    });
    notifyAdmin({
      type: 'RECOVERY_SUBMITTED',
      ahUid: record.ahUid,
      maskedEmail: record.newContactEmailMasked || record.claimedEmailMasked,
      summary: `New recovery request submitted${cardVerificationStatus ? ` (${cardVerificationStatus})` : ''}`,
    });

    res.status(201).json({
      ok: true,
      requestId: record.id,
      status: record.status,
      cardVerificationStatus: cardVerificationStatus || null,
      cardVerificationSummary: cardVerificationSummary || null,
      message:
        'Your manual recovery request has been submitted for ownership verification. You will receive an update once an administrator reviews it.',
    });
  });

  app.get('/api/identity/recovery/check-token', (req, res) => {
    const token = String(req.query.token || '').trim();
    const check = redeemRecoveryToken(token);
    if (!check.ok || !check.record) {
      res.status(400).json({ ok: false, error: check.error || 'Invalid recovery token.' });
      return;
    }
    res.json({
      ok: true,
      ahUid: check.record.ahUid,
      displayName: check.record.displayName,
      expiresAt: check.record.tokenExpiresAt,
    });
  });

  app.post('/api/identity/recovery/complete', (req, res) => {
    const token = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    const confirmPassword = String(req.body?.confirmPassword ?? newPassword);

    const policy = validatePasswordPolicy(newPassword);
    if (!policy.valid) {
      res.status(400).json({ error: policy.errors.join(' '), checks: policy.checks });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match.' });
      return;
    }

    const check = redeemRecoveryToken(token);
    if (!check.ok || !check.record) {
      res.status(400).json({ error: check.error || 'Invalid or expired recovery link.' });
      return;
    }
    const rec = check.record;
    const targetTraderId =
      rec.matchedTraderId ||
      (rec.ahUid ? findTraderAccountByAhUid(rec.ahUid)?.traderId : undefined) ||
      (rec.claimedEmail ? findTraderAccountByIdentity({ email: rec.claimedEmail })?.traderId : undefined);

    if (!targetTraderId) {
      res.status(400).json({ error: 'Original account could not be located. Please contact AH TRADING support.' });
      return;
    }

    const existingAccount = getTraderAccountById(targetTraderId);
    const preservedUid = existingAccount?.ahUid || rec.ahUid || getUserProfile(targetTraderId).ahUid;
    const targetEmail = normalizeEmail(rec.newContactEmail || existingAccount?.email || rec.claimedEmail || '');

    if (getCredentialByTraderId(targetTraderId)) {
      updateAccountPassword(targetTraderId, newPassword);
      if (rec.newContactEmail && isValidEmailFormat(rec.newContactEmail)) {
        const conflict = findCredentialByEmail(rec.newContactEmail);
        if (!conflict || conflict.traderId === targetTraderId) {
          updateAccountEmail(targetTraderId, rec.newContactEmail);
          updateTraderAccountEmail(targetTraderId, rec.newContactEmail);
        }
      }
    } else if (targetEmail && isValidEmailFormat(targetEmail)) {
      createIdentityCredential({
        traderId: targetTraderId,
        ahUid: preservedUid,
        email: targetEmail,
        password: newPassword,
      });
      updateTraderAccountEmail(targetTraderId, targetEmail);
    }

    completeRecoveryRequest(rec.id);
    revokeAllRememberTokensForTrader(targetTraderId);

    recordSecurityEvent({
      type: 'RECOVERY_COMPLETED',
      traderId: targetTraderId,
      ahUid: preservedUid,
      maskedEmail: targetEmail ? maskEmail(targetEmail) : undefined,
      summary: `Recovered account password reset completed. Original UID ${preservedUid} preserved.`,
    });
    notifyAdmin({
      type: 'RECOVERY_COMPLETED',
      ahUid: preservedUid,
      summary: `Recovery completed (${preservedUid})`,
    });

    res.json({
      ok: true,
      ahUid: preservedUid,
      message: `Password reset complete. Your original account (${preservedUid}) is preserved. You can now sign in.`,
    });
  });

  // ------------------------------------------
  // AUTHENTICATED: Identity status, Change Gmail, Change Password, App Access Password
  // ------------------------------------------
  app.get('/api/identity/me', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    const profile = getUserProfile(traderId);
    const provider = getEmailProviderStatus();
    const activeCard = getActiveIdentityCardByTraderId(traderId);
    res.json({
      hasPasswordAuth: Boolean(cred),
      ahUid: cred?.ahUid || profile.ahUid,
      email: cred?.email || profile.email || '',
      maskedEmail: cred?.email ? maskEmail(cred.email) : profile.email ? maskEmail(profile.email) : '',
      emailVerified: Boolean(cred?.emailVerified),
      appAccessPasswordEnabled: Boolean(cred?.appAccessPasswordEnabled),
      registrationMethod: cred?.registrationMethod || 'LEGACY_UNMIGRATED',
      lastLoginAt: cred?.lastLoginAt || profile.lastLoginAt,
      emailConfigured: provider.configured,
      identityCardGateRequired: isIdentityCardDownloadGateRequired(traderId),
      identityCardSummary: activeCard ? serializeCardSafe(activeCard) : null,
    });
  });

  // App Access Password unlock (separate from main password)
  app.post('/api/identity/access-password/verify', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const rateKey = `id-access:${traderId}`;
    const limit = checkRateLimit(rateKey);
    if (!limit.allowed) {
      res.status(429).json({ error: `Too many attempts. Try again in ${limit.retryAfterSec}s.` });
      return;
    }
    const password = String(req.body?.password || '');
    if (!verifyAppAccessPassword(traderId, password)) {
      recordAuthFailure(rateKey);
      res.status(401).json({ error: 'Incorrect app access password.' });
      return;
    }
    clearAuthFailures(rateKey);
    const profile = getUserProfile(traderId);
    const member = findVipMemberByIdentity(traderId);
    const unlockedSession = {
      sub: traderId,
      role: req.session!.role,
      displayName: profile.displayName || member.displayName || req.session!.displayName || 'AH Trader',
    };
    const token = signSessionToken(unlockedSession);
    res.json({ ok: true, token, session: unlockedSession });
  });

  app.post('/api/identity/access-password/update', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'Create or sign in with an email + password account first.' });
      return;
    }
    const currentAccountPassword = String(req.body?.currentAccountPassword || '');
    if (!verifyAccountPassword(traderId, currentAccountPassword)) {
      res.status(401).json({ error: 'Current AH TRADING main password is required.' });
      return;
    }
    const enabled = Boolean(req.body?.enabled);
    const newAccessPassword = typeof req.body?.newAccessPassword === 'string' ? req.body.newAccessPassword : undefined;
    const result = updateAccountAppAccessPassword(traderId, { enabled, newAccessPassword });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    recordSecurityEvent({
      type: 'ACCESS_PASSWORD_UPDATED',
      traderId,
      ahUid: cred.ahUid,
      maskedEmail: maskEmail(cred.email),
      summary: `App access password ${result.enabled ? 'enabled/updated' : 'disabled'}.`,
    });
    res.json({ ok: true, appAccessPasswordEnabled: result.enabled });
  });

  app.post('/api/identity/access-password/forgot/request', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'No verified email found for this account.' });
      return;
    }
    const out = await dispatchOtp({
      purpose: 'ACCESS_PASSWORD_RESET',
      email: cred.email,
      traderId,
      ahUid: cred.ahUid,
      eventType: 'PASSWORD_RESET_REQUESTED',
    });
    res.status(out.httpStatus).json(out.body);
  });

  app.post('/api/identity/access-password/forgot/reset', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'Account credentials not found.' });
      return;
    }
    const otpId = String(req.body?.otpId || '').trim();
    const code = String(req.body?.code || '').trim();
    const disable = Boolean(req.body?.disable);
    const newAccessPassword = String(req.body?.newAccessPassword || '');

    if (!disable && newAccessPassword.length < 4) {
      res.status(400).json({ error: 'New app access password must be at least 4 characters.' });
      return;
    }

    const otpCheck = verifyOtpCode({ otpId, purpose: 'ACCESS_PASSWORD_RESET', email: cred.email, code, traderId });
    if (!otpCheck.ok) {
      res.status(400).json({ error: otpCheck.error || 'Invalid verification code.' });
      return;
    }
    if (otpCheck.verificationGrantToken) {
      consumeVerificationGrant({
        token: otpCheck.verificationGrantToken,
        purpose: 'ACCESS_PASSWORD_RESET',
        email: cred.email,
        traderId,
      });
    }

    const result = updateAccountAppAccessPassword(
      traderId,
      disable ? { enabled: false } : { enabled: true, newAccessPassword }
    );
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    safeRecordEvent({
      type: 'ACCESS_PASSWORD_RESET',
      traderId,
      ahUid: cred.ahUid,
      maskedEmail: maskEmail(cred.email),
      deliveryStatus: 'VERIFIED',
      summary: `App access password ${disable ? 'disabled' : 'reset'} via in-app OTP.`,
    });
    const profile = getUserProfile(traderId);
    const member = findVipMemberByIdentity(traderId);
    const unlockedSession = {
      sub: traderId,
      role: req.session!.role,
      displayName: profile.displayName || member.displayName || req.session!.displayName || 'AH Trader',
    };
    const token = signSessionToken(unlockedSession);
    res.json({ ok: true, appAccessPasswordEnabled: result.enabled, token, session: unlockedSession });
  });

  // Change Main Password (Phase 6: prev password -> OTP -> new password + confirm)
  app.post('/api/identity/password-change/start', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'Password authentication is not configured for this account.' });
      return;
    }
    const currentPassword = String(req.body?.currentPassword || '');
    if (!verifyAccountPassword(traderId, currentPassword)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const out = await dispatchOtp({
      purpose: 'PASSWORD_CHANGE',
      email: cred.email,
      traderId,
      ahUid: cred.ahUid,
      eventType: 'PASSWORD_RESET_REQUESTED',
    });
    res.status(out.httpStatus).json(out.body);
  });

  app.post('/api/identity/password-change/complete', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'Account credentials not found.' });
      return;
    }
    const otpId = String(req.body?.otpId || '').trim();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    const confirmPassword = String(req.body?.confirmPassword ?? newPassword);

    const policy = validatePasswordPolicy(newPassword);
    if (!policy.valid) {
      res.status(400).json({ error: policy.errors.join(' '), checks: policy.checks });
      return;
    }
    if (newPassword !== confirmPassword) {
      res.status(400).json({ error: 'New password and confirmation do not match.' });
      return;
    }
    const otpCheck = verifyOtpCode({ otpId, purpose: 'PASSWORD_CHANGE', email: cred.email, code, traderId });
    if (!otpCheck.ok) {
      res.status(400).json({ error: otpCheck.error || 'Invalid verification code.' });
      return;
    }
    if (otpCheck.verificationGrantToken) {
      consumeVerificationGrant({
        token: otpCheck.verificationGrantToken,
        purpose: 'PASSWORD_CHANGE',
        email: cred.email,
        traderId,
      });
    }
    updateAccountPassword(traderId, newPassword);
    revokeAllRememberTokensForTrader(traderId);
    const cookies = parseCookies(req);
    const hadRememberCookie = Boolean(cookies[REMEMBER_COOKIE_NAME]);
    const refreshedPayload = buildAuthSessionPayload(req, res, traderId, hadRememberCookie);
    recordSecurityEvent({
      type: 'PASSWORD_CHANGED',
      traderId,
      ahUid: cred.ahUid,
      maskedEmail: maskEmail(cred.email),
      deliveryStatus: 'VERIFIED',
      summary: `Main account password updated (${cred.ahUid}). Prior device sessions invalidated.`,
    });
    res.json({
      ok: true,
      message: 'Your AH TRADING password has been updated. All other sessions have been signed out.',
      token: refreshedPayload.token,
      session: refreshedPayload.session,
    });
  });

  // Change Gmail (Phase 5: current password -> OTP old -> OTP new -> preserve UID)
  app.post('/api/identity/email-change/start', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'Password authentication is not configured for this account.' });
      return;
    }
    const currentPassword = String(req.body?.currentPassword || '');
    if (!verifyAccountPassword(traderId, currentPassword)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const out = await dispatchOtp({
      purpose: 'EMAIL_CHANGE_OLD',
      email: cred.email,
      traderId,
      ahUid: cred.ahUid,
      eventType: 'GMAIL_CHANGE_REQUESTED',
    });
    res.status(out.httpStatus).json(out.body);
  });

  app.post('/api/identity/email-change/verify-old', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'Account credentials not found.' });
      return;
    }
    const otpId = String(req.body?.otpId || '').trim();
    const code = String(req.body?.code || '').trim();
    const newEmail = normalizeEmail(req.body?.newEmail);

    if (!isValidEmailFormat(newEmail)) {
      res.status(400).json({ error: 'Enter a valid new Gmail or email address.' });
      return;
    }
    if (newEmail === normalizeEmail(cred.email)) {
      res.status(400).json({ error: 'New email must be different from your current email.' });
      return;
    }
    const existing = findCredentialByEmail(newEmail);
    if (existing && existing.traderId !== traderId) {
      res.status(409).json({ error: 'That email address is already linked to another account.' });
      return;
    }

    const oldCheck = verifyOtpCode({ otpId, purpose: 'EMAIL_CHANGE_OLD', email: cred.email, code, traderId });
    if (!oldCheck.ok || !oldCheck.verificationGrantToken) {
      res.status(400).json({ error: oldCheck.error || 'Invalid current email verification code.' });
      return;
    }

    const out = await dispatchOtp({
      purpose: 'EMAIL_CHANGE_NEW',
      email: newEmail,
      traderId,
      ahUid: cred.ahUid,
      eventType: 'GMAIL_CHANGE_REQUESTED',
    });
    res.status(out.httpStatus).json({
      ...out.body,
      oldEmailGrantToken: oldCheck.verificationGrantToken,
      newEmail,
    });
  });

  app.post('/api/identity/email-change/complete', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const cred = getCredentialByTraderId(traderId);
    if (!cred) {
      res.status(400).json({ error: 'Account credentials not found.' });
      return;
    }
    const oldEmailGrantToken = String(req.body?.oldEmailGrantToken || '').trim();
    const newOtpId = String(req.body?.newOtpId || '').trim();
    const newCode = String(req.body?.newCode || '').trim();
    const newEmail = normalizeEmail(req.body?.newEmail);

    if (!isValidEmailFormat(newEmail)) {
      res.status(400).json({ error: 'Invalid new email address.' });
      return;
    }
    const existing = findCredentialByEmail(newEmail);
    if (existing && existing.traderId !== traderId) {
      res.status(409).json({ error: 'That email address is already linked to another account.' });
      return;
    }

    const newCheck = verifyOtpCode({ otpId: newOtpId, purpose: 'EMAIL_CHANGE_NEW', email: newEmail, code: newCode, traderId });
    if (!newCheck.ok) {
      res.status(400).json({ error: newCheck.error || 'Invalid verification code for new email.' });
      return;
    }

    const oldGrant = consumeVerificationGrant({
      token: oldEmailGrantToken,
      purpose: 'EMAIL_CHANGE_OLD',
      email: cred.email,
      traderId,
    });
    if (!oldGrant.ok) {
      res.status(400).json({ error: oldGrant.error || 'Current email verification expired. Start again.' });
      return;
    }
    if (newCheck.verificationGrantToken) {
      consumeVerificationGrant({
        token: newCheck.verificationGrantToken,
        purpose: 'EMAIL_CHANGE_NEW',
        email: newEmail,
        traderId,
      });
    }

    updateAccountEmail(traderId, newEmail);
    updateTraderAccountEmail(traderId, newEmail);

    recordSecurityEvent({
      type: 'GMAIL_CHANGED',
      traderId,
      ahUid: cred.ahUid,
      maskedEmail: maskEmail(newEmail),
      deliveryStatus: 'VERIFIED',
      summary: `Account email updated while preserving original UID ${cred.ahUid}.`,
    });
    notifyAdmin({
      type: 'GMAIL_CHANGED',
      ahUid: cred.ahUid,
      maskedEmail: maskEmail(newEmail),
      deliveryStatus: 'VERIFIED',
      summary: `Email changed (${cred.ahUid})`,
    });

    res.json({
      ok: true,
      ahUid: cred.ahUid,
      email: newEmail,
      maskedEmail: maskEmail(newEmail),
      message: `Email updated successfully. Your account UID (${cred.ahUid}) and all trading data remain preserved.`,
    });
  });

  // ------------------------------------------
  // ADMIN: LOGIN + SIGN-IN MODULE (Phase 9 & 10)
  // STRICT PRIVACY: No raw Gmail in normal list, NO passwords/hashes/OTPs/secrets.
  // ------------------------------------------
  app.get('/api/admin/identity/overview', requireAdminSession, (_req, res) => {
    res.json({
      stats: getIdentityOverviewStats(),
      emailProvider: getEmailProviderStatus(),
    });
  });

  app.get('/api/admin/identity/users', requireAdminSession, (_req, res) => {
    res.json({
      users: listAdminSafeIdentityUsers(),
    });
  });

  app.get('/api/admin/identity/otp-logs', requireAdminSession, (_req, res) => {
    res.json({
      logs: listAdminSafeOtpLogs(150),
    });
  });

  app.get('/api/admin/identity/security-events', requireAdminSession, (_req, res) => {
    res.json({
      events: listAdminSafeSecurityEvents(200),
    });
  });

  app.get('/api/admin/identity/recovery-requests', requireAdminSession, (_req, res) => {
    res.json({
      requests: listAdminSafeRecoveryRequests(),
      standardRejectionMessage: RECOVERY_REJECTED_MESSAGE,
    });
  });

  app.post('/api/admin/identity/recovery-requests/:id/approve', requireAdminSession, async (req: AuthedRequest, res) => {
    const id = String(req.params.id || '').trim();
    const adminNote = String(req.body?.adminNote || '').trim().slice(0, 500);
    const matchedAhUid = String(req.body?.matchedAhUid || '').trim().toUpperCase();
    let matchedTraderId: string | undefined;
    if (matchedAhUid) {
      const acc = findTraderAccountByAhUid(matchedAhUid);
      if (acc) matchedTraderId = acc.traderId;
    }

    const result = approveRecoveryRequest({
      id,
      reviewedBy: req.session?.displayName || 'ADMIN',
      adminNote,
      matchedTraderId,
    });
    if (!result.ok || !result.record || !result.rawToken) {
      res.status(400).json({ error: result.error || 'Unable to approve recovery request.' });
      return;
    }

    const rec = result.record;
    const recipient = rec.newContactEmail || rec.claimedEmail;
    const baseUrl = getAppBaseUrl(req);
    const resetUrl = `${baseUrl}/?recoveryToken=${encodeURIComponent(result.rawToken)}`;

    let deliveryStatus: 'SENT' | 'FAILED' = 'FAILED';
    let deliveryNote = 'No recipient email available on this request.';
    if (recipient && isValidEmailFormat(recipient)) {
      const send = await sendRecoveryLinkEmail({
        to: recipient,
        displayName: rec.displayName,
        ahUid: rec.ahUid,
        resetUrl,
        expiresInHours: RECOVERY_TOKEN_EXPIRY_HOURS,
      });
      deliveryStatus = send.status;
      deliveryNote = send.ok
        ? `Single-use 3-hour recovery link accepted by ${send.provider}.`
        : send.failureReason || 'Email provider is not configured.';
    }
    updateRecoveryDelivery(rec.id, deliveryStatus, deliveryNote);

    recordSecurityEvent({
      type: 'RECOVERY_APPROVED',
      traderId: rec.matchedTraderId,
      ahUid: rec.ahUid,
      maskedEmail: rec.newContactEmailMasked || rec.claimedEmailMasked,
      deliveryStatus,
      actor: req.session?.displayName || 'ADMIN',
      summary: `Recovery approved (${rec.id}). 3-hour single-use reset link issued. Delivery: ${deliveryStatus}.`,
    });
    notifyAdmin({
      type: 'RECOVERY_APPROVED',
      ahUid: rec.ahUid,
      deliveryStatus,
      summary: `Recovery approved (${rec.ahUid || rec.id}) · ${deliveryStatus}`,
    });
    pushDiagnosticLog('SECURITY', 'INFO', `Account recovery ${rec.id} approved by admin.`);

    res.json({
      ok: true,
      requestId: rec.id,
      status: 'APPROVED',
      expiresAt: result.expiresAt,
      deliveryStatus,
      deliveryNote,
      // Do NOT expose raw recovery token in admin list responses; only note delivery status.
    });
  });

  app.post('/api/admin/identity/recovery-requests/:id/reject', requireAdminSession, async (req: AuthedRequest, res) => {
    const id = String(req.params.id || '').trim();
    const adminNote = String(req.body?.adminNote || '').trim().slice(0, 500);

    const result = rejectRecoveryRequest({
      id,
      reviewedBy: req.session?.displayName || 'ADMIN',
      adminNote,
    });
    if (!result.ok || !result.record) {
      res.status(400).json({ error: result.error || 'Unable to reject recovery request.' });
      return;
    }

    const rec = result.record;
    const recipient = rec.newContactEmail || rec.claimedEmail;
    let deliveryNote = 'Decision recorded.';
    if (recipient && isValidEmailFormat(recipient)) {
      const send = await sendRecoveryDecisionEmail({
        to: recipient,
        displayName: rec.displayName,
        message: RECOVERY_REJECTED_MESSAGE,
      });
      deliveryNote = send.ok
        ? `Rejection notice accepted by ${send.provider}.`
        : send.failureReason || 'Email provider not configured.';
      updateRecoveryDelivery(rec.id, send.status, deliveryNote);
    }

    recordSecurityEvent({
      type: 'RECOVERY_REJECTED',
      traderId: rec.matchedTraderId,
      ahUid: rec.ahUid,
      maskedEmail: rec.newContactEmailMasked || rec.claimedEmailMasked,
      actor: req.session?.displayName || 'ADMIN',
      summary: `Recovery rejected (${rec.id}).`,
    });
    notifyAdmin({
      type: 'RECOVERY_REJECTED',
      ahUid: rec.ahUid,
      summary: `Recovery rejected (${rec.ahUid || rec.id})`,
    });

    res.json({
      ok: true,
      requestId: rec.id,
      status: 'REJECTED',
      rejectionMessage: RECOVERY_REJECTED_MESSAGE,
      deliveryNote,
    });
  });

  // ------------------------------------------
  // LOGIN + SIGN-IN AI (Routed via existing AI Selections module: login_signin_ai)
  // STRICT: Zero OTPs, passwords, hashes, or recovery tokens ever forwarded to AI.
  // ------------------------------------------
  const USER_AI_TASKS = new Set<LoginSignInAiTask>([
    'welcome_assistant',
    'registration_guidance',
    'login_troubleshooting',
    'account_support',
    'account_recovery_assistance',
  ]);

  app.get('/api/identity/ai-status', (_req, res) => {
    const status = getLoginSignInAiStatus();
    res.json({
      active: status.active,
      configured: status.configured,
      status: status.status,
      providerName: status.providerName,
      modelId: status.modelId,
    });
  });

  app.post('/api/identity/ai-assist', async (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`id-ai:${ip}`);
    if (!limit.allowed) {
      res.status(429).json({ ok: false, error: `Too many assistant requests. Try again in ${limit.retryAfterSec}s.` });
      return;
    }
    const rawTask = String(req.body?.task || 'welcome_assistant').trim() as LoginSignInAiTask;
    if (!USER_AI_TASKS.has(rawTask)) {
      res.status(400).json({ ok: false, error: 'Unsupported LOGIN + SIGN-IN AI user task.' });
      return;
    }
    const message = String(req.body?.message || '').trim().slice(0, 1200);
    if (!message) {
      res.status(400).json({ ok: false, error: 'Please enter a question for the assistant.' });
      return;
    }
    const result = await runLoginSignInAiTask({
      task: rawTask,
      userMessage: message,
    });
    res.status(result.ok ? 200 : result.status === 'INACTIVE' || result.status === 'NOT_CONFIGURED' ? 503 : 502).json(result);
  });

  app.post('/api/admin/identity/ai-analyze', requireAdminSession, async (req, res) => {
    const rawTask = String(req.body?.task || '').trim() as LoginSignInAiTask;
    if (rawTask !== 'recovery_request_analysis' && rawTask !== 'suspicious_activity_analysis') {
      res.status(400).json({ ok: false, error: 'Choose recovery_request_analysis or suspicious_activity_analysis.' });
      return;
    }

    let safeContext = '';
    if (rawTask === 'recovery_request_analysis') {
      const requestId = String(req.body?.requestId || '').trim();
      const target = requestId ? getRecoveryRequestById(requestId) : undefined;
      if (!target) {
        res.status(404).json({ ok: false, error: 'Recovery request not found.' });
        return;
      }
      safeContext = JSON.stringify(
        {
          id: target.id,
          status: target.status,
          ahUidProvided: Boolean(target.ahUid),
          ahUid: target.ahUid || null,
          accountMatched: Boolean(target.matchedTraderId),
          claimedEmailMasked: target.claimedEmailMasked || null,
          newContactEmailMasked: target.newContactEmailMasked || null,
          displayNameProvided: target.displayName,
          reason: target.reason,
          requestedAt: target.requestedAt,
        },
        null,
        2
      );
    } else {
      const recentEvents = listAdminSafeSecurityEvents(40).map((e) => ({
        type: e.type,
        ahUid: e.ahUid || null,
        maskedEmail: e.maskedEmail || null,
        deliveryStatus: e.deliveryStatus || null,
        summary: e.summary,
        createdAt: e.createdAt,
      }));
      const stats = getIdentityOverviewStats();
      safeContext = JSON.stringify({ stats, recentEvents }, null, 2);
    }

    const customQuestion = String(req.body?.question || '').trim().slice(0, 600);
    const result = await runLoginSignInAiTask({
      task: rawTask,
      userMessage:
        customQuestion ||
        (rawTask === 'recovery_request_analysis'
          ? 'Review this masked recovery request for consistency and impersonation risk. Provide an advisory note for the admin.'
          : 'Analyze these recent masked security events for suspicious patterns, OTP abuse, delivery failures, or failed logins.'),
      safeContext,
    });
    res.status(result.ok ? 200 : result.status === 'INACTIVE' || result.status === 'NOT_CONFIGURED' ? 503 : 502).json(result);
  });

  // Safe read-only OTP record check (status only, never code value)
  app.get('/api/identity/otp/status/:otpId', (req, res) => {
    const rec = getOtpRecordById(String(req.params.otpId || '').trim());
    if (!rec) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json({
      id: rec.id,
      status: rec.status,
      expiresAt: rec.expiresAt,
      maskedEmail: rec.maskedEmail,
      verified: Boolean(rec.usedAt),
    });
  });
}
