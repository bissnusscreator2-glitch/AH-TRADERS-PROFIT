import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashSecret, verifySecret, type SaltedHash } from './auth.ts';
import { maskEmail, type EmailDeliveryStatus } from './emailDeliveryService.ts';
import { getTraderAccountById, listTraderAccounts, getUserProfile } from './store.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const IDENTITY_STORE_PATH = path.join(DATA_DIR, 'identity_auth.json');

export const OTP_EXPIRY_SECONDS = 119;
export const OTP_EXPIRY_MS = OTP_EXPIRY_SECONDS * 1000;
export const OTP_MAX_PER_HOUR = 5;
export const OTP_RATE_WINDOW_MS = 60 * 60 * 1000;
export const OTP_COOLDOWN_MS = 60 * 60 * 1000;
export const OTP_MAX_VERIFY_ATTEMPTS = 5;
export const RECOVERY_TOKEN_EXPIRY_HOURS = 3;
export const RECOVERY_TOKEN_EXPIRY_MS = RECOVERY_TOKEN_EXPIRY_HOURS * 60 * 60 * 1000;
export const VERIFICATION_GRANT_TTL_MS = 20 * 60 * 1000; // 20 min to finish registration/change step after OTP verified

export const RECOVERY_REJECTED_MESSAGE =
  'Your account recovery request was not approved. Please create a new account only if you cannot establish ownership of the original account. Contact AH TRADING support for assistance.';

export type OtpPurpose =
  | 'REGISTER'
  | 'LOGIN'
  | 'EMAIL_CHANGE_OLD'
  | 'EMAIL_CHANGE_NEW'
  | 'PASSWORD_CHANGE'
  | 'ACCESS_PASSWORD_RESET'
  | 'RECOVERY_CONTACT';

export type SecurityEventType =
  | 'REGISTRATION_OTP_REQUESTED'
  | 'EMAIL_VERIFIED'
  | 'ACCOUNT_CREATED'
  | 'LOGIN_OTP_REQUESTED'
  | 'LOGIN_FAILED'
  | 'LOGIN_COMPLETED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_CHANGED'
  | 'GMAIL_CHANGE_REQUESTED'
  | 'GMAIL_CHANGED'
  | 'ACCESS_PASSWORD_UPDATED'
  | 'ACCESS_PASSWORD_RESET'
  | 'RECOVERY_SUBMITTED'
  | 'RECOVERY_APPROVED'
  | 'RECOVERY_REJECTED'
  | 'RECOVERY_COMPLETED'
  | 'OTP_RATE_LIMITED'
  | 'OTP_DELIVERY_FAILED'
  | 'SESSION_REPLAY_DETECTED'
  | 'SESSION_REVOKED';

export interface IdentityCredentialRecord {
  traderId: string;
  ahUid: string;
  email: string;
  emailVerified: boolean;
  emailVerifiedAt?: string;
  passwordHash: SaltedHash;
  appAccessPasswordEnabled: boolean;
  appAccessPasswordHash: SaltedHash | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'PENDING_VERIFICATION';
  registrationMethod: 'EMAIL_OTP' | 'LEGACY_MIGRATED';
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface OtpRecord {
  id: string;
  purpose: OtpPurpose;
  emailNormalized: string;
  maskedEmail: string;
  traderId?: string;
  channelIdHash?: string;
  codeHash: SaltedHash;
  format: 'NUMERIC6' | 'ALPHA4';
  status: EmailDeliveryStatus;
  providerName: 'IN_APP' | 'RESEND' | 'SMTP' | 'NONE';
  providerMessageId?: string;
  deliveryAttempts?: number;
  failureReason?: string;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
  invalidatedAt?: string;
}

export interface OtpRateState {
  emailNormalized: string;
  requestTimestamps: number[];
  cooldownUntil: number;
}

export interface VerificationGrantRecord {
  tokenHash: string;
  purpose: OtpPurpose;
  emailNormalized: string;
  traderId?: string;
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
}

export interface RecoveryRequestRecord {
  id: string;
  matchedTraderId?: string;
  ahUid?: string;
  claimedEmail?: string;
  claimedEmailMasked?: string;
  contactPhone?: string;
  displayName: string;
  reason: string;
  newContactEmail?: string;
  newContactEmailMasked?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMPLETED' | 'EXPIRED';
  requestedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  adminNote?: string;
  rejectionMessage?: string;
  tokenHash?: string;
  tokenExpiresAt?: string;
  tokenUsedAt?: string;
  deliveryStatus?: EmailDeliveryStatus;
  deliveryNote?: string;
  recoveryCardUploadId?: string;
  submittedCardId?: string;
  cardVerificationStatus?: 'MATCHED' | 'MISMATCH' | 'REVOKED' | 'MANUAL_REVIEW_REQUIRED';
  cardVerificationSummary?: string;
}

export interface SecurityEventRecord {
  id: string;
  type: SecurityEventType;
  traderId?: string;
  ahUid?: string;
  maskedEmail?: string;
  deliveryStatus?: EmailDeliveryStatus;
  actor?: string;
  summary: string;
  createdAt: string;
}

interface PersistedIdentityPayload {
  version: number;
  credentials: IdentityCredentialRecord[];
  otpRecords: OtpRecord[];
  otpRates: OtpRateState[];
  verificationGrants: VerificationGrantRecord[];
  recoveryRequests: RecoveryRequestRecord[];
  securityEvents: SecurityEventRecord[];
}

const credentialsByTraderId = new Map<string, IdentityCredentialRecord>();
const otpRecords: OtpRecord[] = [];
const otpRatesByEmail = new Map<string, OtpRateState>();
const verificationGrants = new Map<string, VerificationGrantRecord>();
const recoveryRequests: RecoveryRequestRecord[] = [];
const securityEvents: SecurityEventRecord[] = [];

const COMMON_WEAK_PASSWORDS = new Set([
  'password123!',
  'password1234',
  'password@123',
  'p@ssword123',
  'qwerty12345!',
  'qwertyuiop1!',
  'admin123456!',
  'welcome1234!',
  'ahtrading12!',
  'ahtrading@12',
  'trading1234!',
  'letmein1234!',
  'abc12345678!',
  '1234567890a!',
  'iloveyou123!',
]);

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase().slice(0, 160);
}

export function isValidEmailFormat(email: string): boolean {
  const clean = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) && clean.length <= 160;
}

export interface PasswordPolicyResult {
  valid: boolean;
  errors: string[];
  checks: {
    minLength: boolean;
    minLetters: boolean;
    minDigits: boolean;
    hasSpecial: boolean;
    notWeak: boolean;
  };
}

export function validatePasswordPolicy(password: string): PasswordPolicyResult {
  const value = String(password || '');
  const letterCount = (value.match(/[a-zA-Z]/g) || []).length;
  const digitCount = (value.match(/\d/g) || []).length;
  const hasSpecial = /[^a-zA-Z0-9\s]/.test(value);
  const lower = value.toLowerCase();

  const hasRepeatingSeq = /(.)\1{4,}/.test(value) || /12345|abcdef|qwerty/i.test(value);
  const isCommon = COMMON_WEAK_PASSWORDS.has(lower);

  const checks = {
    minLength: value.length >= 10,
    minLetters: letterCount >= 6,
    minDigits: digitCount >= 3,
    hasSpecial,
    notWeak: !isCommon && !hasRepeatingSeq,
  };

  const errors: string[] = [];
  if (!checks.minLength) errors.push('Minimum 10 characters required.');
  if (!checks.minLetters) errors.push('Must contain at least 6 letters.');
  if (!checks.minDigits) errors.push('Must contain at least 3 numerical digits.');
  if (!checks.hasSpecial) errors.push('Must contain at least 1 special character.');
  if (!checks.notWeak) errors.push('Password is too common or contains a weak sequence.');

  return {
    valid: errors.length === 0,
    errors,
    checks,
  };
}

export const OTP_DUPLICATE_SUPPRESS_MS = 5_000;

export function getActiveOtpFormat(): 'ALPHA4' | 'NUMERIC6' {
  const env = (process.env.OTP_FORMAT || '').trim().toUpperCase();
  return env === 'NUMERIC6' ? 'NUMERIC6' : 'ALPHA4';
}

export function generateOtpCode(avoidHashes: SaltedHash[] = []): { code: string; format: 'ALPHA4' | 'NUMERIC6' } {
  const format = getActiveOtpFormat();
  for (let attempt = 0; attempt < 16; attempt += 1) {
    let code: string;
    if (format === 'ALPHA4') {
      // Cryptographically secure 4 uppercase unambiguous letters (24^4 = 331,776 combinations)
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
      let buf = '';
      for (let i = 0; i < 4; i += 1) {
        buf += alphabet[crypto.randomInt(0, alphabet.length)];
      }
      code = buf;
    } else {
      code = String(crypto.randomInt(100000, 1000000));
    }
    const collides = avoidHashes.some((h) => verifySecret(code, h));
    if (!collides) {
      return { code, format };
    }
  }
  const fallback =
    format === 'ALPHA4'
      ? Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[crypto.randomInt(0, 24)]).join('')
      : String(crypto.randomInt(100000, 1000000));
  return { code: fallback, format };
}

export function checkRecentDuplicateOtpRequest(
  email: string,
  purpose: OtpPurpose,
  windowMs: number = OTP_DUPLICATE_SUPPRESS_MS
): { duplicate: boolean; retryAfterSec: number } {
  const clean = normalizeEmail(email);
  const now = Date.now();
  const recent = otpRecords.find(
    (r) =>
      r.emailNormalized === clean &&
      r.purpose === purpose &&
      !r.usedAt &&
      !r.invalidatedAt &&
      r.status !== 'FAILED' &&
      r.status !== 'EXPIRED' &&
      now - Date.parse(r.createdAt) < windowMs
  );
  if (!recent) return { duplicate: false, retryAfterSec: 0 };
  const elapsed = now - Date.parse(recent.createdAt);
  return { duplicate: true, retryAfterSec: Math.max(1, Math.ceil((windowMs - elapsed) / 1000)) };
}

function persistIdentityStore(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // Prune very old OTP records and expired grants to keep disk file compact.
    const now = Date.now();
    const keepOtps = otpRecords.slice(0, 800);
    const keepEvents = securityEvents.slice(0, 1200);
    const keepGrants: VerificationGrantRecord[] = [];
    for (const grant of verificationGrants.values()) {
      if (Date.parse(grant.expiresAt) > now && !grant.usedAt) {
        keepGrants.push(grant);
      }
    }
    const payload: PersistedIdentityPayload = {
      version: 1,
      credentials: Array.from(credentialsByTraderId.values()),
      otpRecords: keepOtps,
      otpRates: Array.from(otpRatesByEmail.values()).filter(
        (r) => r.cooldownUntil > now || r.requestTimestamps.some((ts) => now - ts < OTP_RATE_WINDOW_MS)
      ),
      verificationGrants: keepGrants,
      recoveryRequests: recoveryRequests.slice(0, 400),
      securityEvents: keepEvents,
    };
    const tmpPath = `${IDENTITY_STORE_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, IDENTITY_STORE_PATH);
  } catch {
    // Non-fatal persistence error; keep in-memory state intact.
  }
}

function loadIdentityStore(): void {
  try {
    if (!fs.existsSync(IDENTITY_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(IDENTITY_STORE_PATH, 'utf8')) as Partial<PersistedIdentityPayload>;
    if (Array.isArray(raw.credentials)) {
      for (const cred of raw.credentials) {
        if (cred?.traderId && cred?.email && cred?.passwordHash?.salt && cred?.passwordHash?.hash) {
          credentialsByTraderId.set(cred.traderId, cred);
        }
      }
    }
    if (Array.isArray(raw.otpRecords)) {
      otpRecords.push(...raw.otpRecords.slice(0, 800));
    }
    if (Array.isArray(raw.otpRates)) {
      for (const rate of raw.otpRates) {
        if (rate?.emailNormalized) otpRatesByEmail.set(rate.emailNormalized, rate);
      }
    }
    if (Array.isArray(raw.verificationGrants)) {
      for (const grant of raw.verificationGrants) {
        if (grant?.tokenHash) verificationGrants.set(grant.tokenHash, grant);
      }
    }
    if (Array.isArray(raw.recoveryRequests)) {
      recoveryRequests.push(...raw.recoveryRequests.slice(0, 400));
    }
    if (Array.isArray(raw.securityEvents)) {
      securityEvents.push(...raw.securityEvents.slice(0, 1200));
    }
  } catch {
    // Ignore unreadable file; start clean in memory.
  }
}

loadIdentityStore();

export function recordSecurityEvent(input: {
  type: SecurityEventType;
  traderId?: string;
  ahUid?: string;
  email?: string;
  maskedEmail?: string;
  deliveryStatus?: EmailDeliveryStatus;
  actor?: string;
  summary: string;
}): SecurityEventRecord {
  const entry: SecurityEventRecord = {
    id: `sec-${crypto.randomUUID()}`,
    type: input.type,
    traderId: input.traderId,
    ahUid: input.ahUid,
    maskedEmail: input.maskedEmail || (input.email ? maskEmail(input.email) : undefined),
    deliveryStatus: input.deliveryStatus,
    actor: input.actor,
    summary: String(input.summary || '').slice(0, 280),
    createdAt: new Date().toISOString(),
  };
  securityEvents.unshift(entry);
  if (securityEvents.length > 1200) securityEvents.length = 1200;
  persistIdentityStore();
  return entry;
}

export function getCredentialByTraderId(traderId: string): IdentityCredentialRecord | undefined {
  return credentialsByTraderId.get(traderId);
}

export function findCredentialByEmail(email: string): IdentityCredentialRecord | undefined {
  const clean = normalizeEmail(email);
  if (!clean) return undefined;
  for (const cred of credentialsByTraderId.values()) {
    if (normalizeEmail(cred.email) === clean) return cred;
  }
  return undefined;
}

export function findCredentialByAhUid(ahUid: string): IdentityCredentialRecord | undefined {
  const clean = String(ahUid || '').trim().toUpperCase();
  if (!clean) return undefined;
  for (const cred of credentialsByTraderId.values()) {
    if (cred.ahUid.toUpperCase() === clean) return cred;
  }
  return undefined;
}

export function createIdentityCredential(input: {
  traderId: string;
  ahUid: string;
  email: string;
  password: string;
  appAccessPasswordEnabled?: boolean;
  appAccessPassword?: string;
}): IdentityCredentialRecord {
  const now = new Date().toISOString();
  const cleanEmail = normalizeEmail(input.email);
  const accessEnabled = Boolean(input.appAccessPasswordEnabled && input.appAccessPassword?.trim());
  const record: IdentityCredentialRecord = {
    traderId: input.traderId,
    ahUid: input.ahUid,
    email: cleanEmail,
    emailVerified: true,
    emailVerifiedAt: now,
    passwordHash: hashSecret(input.password),
    appAccessPasswordEnabled: accessEnabled,
    appAccessPasswordHash: accessEnabled && input.appAccessPassword ? hashSecret(input.appAccessPassword) : null,
    status: 'ACTIVE',
    registrationMethod: 'EMAIL_OTP',
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
  };
  credentialsByTraderId.set(input.traderId, record);
  persistIdentityStore();
  return record;
}

export function verifyAccountPassword(traderId: string, candidatePassword: string): boolean {
  const cred = credentialsByTraderId.get(traderId);
  if (!cred || !candidatePassword) return false;
  return verifySecret(candidatePassword, cred.passwordHash);
}

export function verifyAppAccessPassword(traderId: string, candidatePassword: string): boolean {
  const cred = credentialsByTraderId.get(traderId);
  if (!cred || !cred.appAccessPasswordEnabled || !cred.appAccessPasswordHash) return true;
  if (!candidatePassword) return false;
  return verifySecret(candidatePassword, cred.appAccessPasswordHash);
}

export function updateAccountPassword(traderId: string, newPassword: string): boolean {
  const cred = credentialsByTraderId.get(traderId);
  if (!cred) return false;
  cred.passwordHash = hashSecret(newPassword);
  cred.updatedAt = new Date().toISOString();
  persistIdentityStore();
  return true;
}

export function updateAccountEmail(traderId: string, newEmail: string): boolean {
  const cred = credentialsByTraderId.get(traderId);
  if (!cred) return false;
  const now = new Date().toISOString();
  cred.email = normalizeEmail(newEmail);
  cred.emailVerified = true;
  cred.emailVerifiedAt = now;
  cred.updatedAt = now;
  persistIdentityStore();
  return true;
}

export function updateAccountAppAccessPassword(
  traderId: string,
  input: { enabled: boolean; newAccessPassword?: string }
): { ok: boolean; error?: string; enabled: boolean } {
  const cred = credentialsByTraderId.get(traderId);
  if (!cred) return { ok: false, error: 'Account credentials not found.', enabled: false };
  if (!input.enabled) {
    cred.appAccessPasswordEnabled = false;
    cred.appAccessPasswordHash = null;
    cred.updatedAt = new Date().toISOString();
    persistIdentityStore();
    return { ok: true, enabled: false };
  }
  if (input.newAccessPassword && input.newAccessPassword.length > 0) {
    if (input.newAccessPassword.length < 4) {
      return { ok: false, error: 'App access password must be at least 4 characters.', enabled: cred.appAccessPasswordEnabled };
    }
    cred.appAccessPasswordHash = hashSecret(input.newAccessPassword);
    cred.appAccessPasswordEnabled = true;
    cred.updatedAt = new Date().toISOString();
    persistIdentityStore();
    return { ok: true, enabled: true };
  }
  if (!cred.appAccessPasswordHash) {
    return { ok: false, error: 'Set an app access password before enabling.', enabled: false };
  }
  cred.appAccessPasswordEnabled = true;
  cred.updatedAt = new Date().toISOString();
  persistIdentityStore();
  return { ok: true, enabled: true };
}

export function markCredentialLastLogin(traderId: string): void {
  const cred = credentialsByTraderId.get(traderId);
  if (!cred) return;
  cred.lastLoginAt = new Date().toISOString();
  cred.updatedAt = cred.lastLoginAt;
  persistIdentityStore();
}

export function checkOtpRateLimit(email: string): {
  allowed: boolean;
  retryAfterSec: number;
  remainingInWindow: number;
  inCooldown: boolean;
} {
  const clean = normalizeEmail(email);
  const now = Date.now();
  let state = otpRatesByEmail.get(clean);
  if (!state) {
    return { allowed: true, retryAfterSec: 0, remainingInWindow: OTP_MAX_PER_HOUR, inCooldown: false };
  }
  if (state.cooldownUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((state.cooldownUntil - now) / 1000),
      remainingInWindow: 0,
      inCooldown: true,
    };
  }
  state.requestTimestamps = state.requestTimestamps.filter((ts) => now - ts < OTP_RATE_WINDOW_MS);
  if (state.requestTimestamps.length >= OTP_MAX_PER_HOUR) {
    state.cooldownUntil = now + OTP_COOLDOWN_MS;
    persistIdentityStore();
    return {
      allowed: false,
      retryAfterSec: Math.ceil(OTP_COOLDOWN_MS / 1000),
      remainingInWindow: 0,
      inCooldown: true,
    };
  }
  return {
    allowed: true,
    retryAfterSec: 0,
    remainingInWindow: Math.max(0, OTP_MAX_PER_HOUR - state.requestTimestamps.length),
    inCooldown: false,
  };
}

export function createOtpRecord(input: {
  purpose: OtpPurpose;
  email: string;
  traderId?: string;
  channelId?: string;
}): { record: OtpRecord; otpCode: string; remainingInWindow: number } {
  const clean = normalizeEmail(input.email);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const channelIdHash = input.channelId ? sha256Hex(input.channelId) : undefined;

  // Invalidate any previous unused OTP for the same email + purpose (resend rule).
  for (const prev of otpRecords) {
    if (
      prev.emailNormalized === clean &&
      prev.purpose === input.purpose &&
      !prev.usedAt &&
      !prev.invalidatedAt &&
      prev.status !== 'EXPIRED' &&
      prev.status !== 'VERIFIED'
    ) {
      prev.invalidatedAt = nowIso;
      prev.status = 'EXPIRED';
      markInAppOtpNotificationStatus(prev.id, 'INVALIDATED');
    }
  }

  // Record request in hourly window.
  let rateState = otpRatesByEmail.get(clean);
  if (!rateState) {
    rateState = { emailNormalized: clean, requestTimestamps: [], cooldownUntil: 0 };
    otpRatesByEmail.set(clean, rateState);
  }
  rateState.requestTimestamps = rateState.requestTimestamps.filter((ts) => nowMs - ts < OTP_RATE_WINDOW_MS);
  rateState.requestTimestamps.push(nowMs);
  if (rateState.requestTimestamps.length >= OTP_MAX_PER_HOUR) {
    rateState.cooldownUntil = nowMs + OTP_COOLDOWN_MS;
  }
  const remainingInWindow = Math.max(0, OTP_MAX_PER_HOUR - rateState.requestTimestamps.length);

  const recentHashesForEmail = otpRecords
    .filter((prev) => prev.emailNormalized === clean && nowMs - Date.parse(prev.createdAt) < OTP_RATE_WINDOW_MS)
    .slice(0, 12)
    .map((prev) => prev.codeHash);

  const { code, format } = generateOtpCode(recentHashesForEmail);
  const record: OtpRecord = {
    id: `otp-${crypto.randomUUID()}`,
    purpose: input.purpose,
    emailNormalized: clean,
    maskedEmail: maskEmail(clean),
    traderId: input.traderId,
    channelIdHash,
    codeHash: hashSecret(code.toUpperCase()),
    format,
    status: 'REQUESTED',
    providerName: 'IN_APP',
    deliveryAttempts: 0,
    attempts: 0,
    maxAttempts: OTP_MAX_VERIFY_ATTEMPTS,
    createdAt: nowIso,
    expiresAt: new Date(nowMs + OTP_EXPIRY_MS).toISOString(),
  };

  otpRecords.unshift(record);
  if (otpRecords.length > 800) otpRecords.length = 800;
  persistIdentityStore();
  return { record, otpCode: code, remainingInWindow };
}

export function updateOtpDeliveryStatus(
  otpId: string,
  patch: {
    status: EmailDeliveryStatus;
    providerName?: 'IN_APP' | 'RESEND' | 'SMTP' | 'NONE';
    providerMessageId?: string;
    deliveryAttempts?: number;
    failureReason?: string;
  }
): OtpRecord | undefined {
  const rec = otpRecords.find((r) => r.id === otpId);
  if (!rec) return undefined;
  rec.status = patch.status;
  if (patch.providerName) rec.providerName = patch.providerName;
  if (patch.providerMessageId) rec.providerMessageId = patch.providerMessageId;
  if (typeof patch.deliveryAttempts === 'number') rec.deliveryAttempts = patch.deliveryAttempts;
  if (patch.failureReason !== undefined) rec.failureReason = patch.failureReason;
  persistIdentityStore();
  return rec;
}

export function getOtpRecordById(otpId: string): OtpRecord | undefined {
  return otpRecords.find((r) => r.id === otpId);
}

// ==========================================
// VOLATILE IN-MEMORY AH SECURITY NOTIFICATIONS
// STRICT: Never persisted to disk, never exposed to Admin Panel or AI,
// bound to opaque session channel hash OR authenticated traderId.
// Plaintext code is immediately wiped on VERIFIED, INVALIDATED, or EXPIRED.
// ==========================================
export interface InAppOtpNotification {
  id: string;
  otpId: string;
  purpose: OtpPurpose;
  purposeLabel: string;
  maskedEmail: string;
  channelIdHash?: string;
  traderId?: string;
  code?: string; // cleared immediately once no longer ACTIVE
  format: 'ALPHA4' | 'NUMERIC6';
  status: 'ACTIVE' | 'VERIFIED' | 'EXPIRED' | 'INVALIDATED';
  createdAt: string;
  expiresAt: string;
  read: boolean;
}

const inAppOtpNotifications: InAppOtpNotification[] = [];

function pruneInAppOtpNotifications(): void {
  const now = Date.now();
  for (let i = inAppOtpNotifications.length - 1; i >= 0; i -= 1) {
    const n = inAppOtpNotifications[i];
    const expMs = Date.parse(n.expiresAt);
    if (n.status === 'ACTIVE' && now > expMs) {
      n.status = 'EXPIRED';
      n.code = undefined;
    }
    // Remove stale metadata entries after 30 minutes
    if (now - Date.parse(n.createdAt) > 30 * 60 * 1000) {
      inAppOtpNotifications.splice(i, 1);
    }
  }
}

export function createInAppOtpNotification(input: {
  otpId: string;
  purpose: OtpPurpose;
  purposeLabel: string;
  maskedEmail: string;
  channelId?: string;
  traderId?: string;
  code: string;
  format: 'ALPHA4' | 'NUMERIC6';
  createdAt: string;
  expiresAt: string;
}): InAppOtpNotification {
  pruneInAppOtpNotifications();
  const channelIdHash = input.channelId ? sha256Hex(input.channelId) : undefined;
  const entry: InAppOtpNotification = {
    id: `ahn-${crypto.randomUUID()}`,
    otpId: input.otpId,
    purpose: input.purpose,
    purposeLabel: input.purposeLabel,
    maskedEmail: input.maskedEmail,
    channelIdHash,
    traderId: input.traderId,
    code: input.code,
    format: input.format,
    status: 'ACTIVE',
    createdAt: input.createdAt,
    expiresAt: input.expiresAt,
    read: false,
  };
  inAppOtpNotifications.unshift(entry);
  if (inAppOtpNotifications.length > 400) inAppOtpNotifications.length = 400;
  return entry;
}

export function markInAppOtpNotificationStatus(
  otpId: string,
  status: 'VERIFIED' | 'EXPIRED' | 'INVALIDATED'
): void {
  for (const n of inAppOtpNotifications) {
    if (n.otpId === otpId) {
      n.status = status;
      n.code = undefined; // immediately erase code from memory
    }
  }
}

export function listInAppOtpNotificationsForOwner(owner: {
  channelId?: string;
  traderId?: string;
}): Array<{
  id: string;
  otpId: string;
  purpose: OtpPurpose;
  purposeLabel: string;
  maskedEmail: string;
  code: string | null;
  format: 'ALPHA4' | 'NUMERIC6';
  status: 'ACTIVE' | 'VERIFIED' | 'EXPIRED' | 'INVALIDATED';
  createdAt: string;
  expiresAt: string;
  remainingSec: number;
  read: boolean;
}> {
  pruneInAppOtpNotifications();
  const now = Date.now();
  const chHash = owner.channelId ? sha256Hex(owner.channelId) : undefined;
  return inAppOtpNotifications
    .filter((n) => {
      if (owner.traderId && n.traderId && n.traderId === owner.traderId) return true;
      if (chHash && n.channelIdHash && n.channelIdHash === chHash) return true;
      return false;
    })
    .slice(0, 20)
    .map((n) => {
      const remainingSec = Math.max(0, Math.ceil((Date.parse(n.expiresAt) - now) / 1000));
      const isActive = n.status === 'ACTIVE' && remainingSec > 0;
      return {
        id: n.id,
        otpId: n.otpId,
        purpose: n.purpose,
        purposeLabel: n.purposeLabel,
        maskedEmail: n.maskedEmail,
        code: isActive && n.code ? n.code : null,
        format: n.format,
        status: isActive ? 'ACTIVE' : n.status === 'ACTIVE' ? 'EXPIRED' : n.status,
        createdAt: n.createdAt,
        expiresAt: n.expiresAt,
        remainingSec,
        read: n.read,
      };
    });
}

export function markInAppNotificationsReadForOwner(owner: {
  channelId?: string;
  traderId?: string;
}): number {
  pruneInAppOtpNotifications();
  const chHash = owner.channelId ? sha256Hex(owner.channelId) : undefined;
  let updated = 0;
  for (const n of inAppOtpNotifications) {
    const match =
      (owner.traderId && n.traderId && n.traderId === owner.traderId) ||
      (chHash && n.channelIdHash && n.channelIdHash === chHash);
    if (match && !n.read) {
      n.read = true;
      updated += 1;
    }
  }
  return updated;
}

export function verifyOtpCode(input: {
  otpId: string;
  purpose: OtpPurpose;
  email?: string;
  code: string;
  channelId?: string;
  traderId?: string;
}): {
  ok: boolean;
  error?: string;
  emailNormalized?: string;
  traderId?: string;
  verificationGrantToken?: string;
} {
  const rec = otpRecords.find((r) => r.id === input.otpId && r.purpose === input.purpose);
  if (!rec) {
    return { ok: false, error: 'Verification code is invalid or expired.' };
  }
  if (rec.channelIdHash) {
    const providedHash = input.channelId ? sha256Hex(input.channelId) : '';
    if (!providedHash || providedHash !== rec.channelIdHash) {
      return { ok: false, error: 'Verification code is bound to a different session. Request a new code.' };
    }
  }
  if (rec.traderId && input.traderId && rec.traderId !== input.traderId) {
    return { ok: false, error: 'Verification code belongs to a different account.' };
  }
  if (input.email && normalizeEmail(input.email) !== rec.emailNormalized) {
    return { ok: false, error: 'Verification code does not match this email address.' };
  }
  if (rec.usedAt || rec.status === 'VERIFIED') {
    markInAppOtpNotificationStatus(rec.id, 'VERIFIED');
    return { ok: false, error: 'This verification code has already been used.' };
  }
  if (rec.invalidatedAt) {
    markInAppOtpNotificationStatus(rec.id, 'INVALIDATED');
    return { ok: false, error: 'This verification code was replaced by a newer code. Use the latest code.' };
  }
  if (Date.now() > Date.parse(rec.expiresAt)) {
    rec.status = 'EXPIRED';
    markInAppOtpNotificationStatus(rec.id, 'EXPIRED');
    persistIdentityStore();
    return { ok: false, error: 'This verification code has expired. Request a new code.' };
  }
  if (rec.status === 'FAILED') {
    return { ok: false, error: 'This verification code could not be delivered. Request a new code.' };
  }
  if (rec.attempts >= rec.maxAttempts) {
    rec.invalidatedAt = new Date().toISOString();
    rec.status = 'EXPIRED';
    markInAppOtpNotificationStatus(rec.id, 'INVALIDATED');
    persistIdentityStore();
    return { ok: false, error: 'Too many invalid attempts. Request a new verification code.' };
  }

  const normalizedCode = String(input.code || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!normalizedCode || !verifySecret(normalizedCode, rec.codeHash)) {
    rec.attempts += 1;
    if (rec.attempts >= rec.maxAttempts) {
      rec.invalidatedAt = new Date().toISOString();
      rec.status = 'EXPIRED';
      markInAppOtpNotificationStatus(rec.id, 'INVALIDATED');
    }
    persistIdentityStore();
    const left = Math.max(0, rec.maxAttempts - rec.attempts);
    return {
      ok: false,
      error: left > 0 ? `Invalid verification code. ${left} attempt(s) remaining.` : 'Too many invalid attempts. Request a new code.',
    };
  }

  const nowIso = new Date().toISOString();
  rec.usedAt = nowIso;
  rec.status = 'VERIFIED';
  markInAppOtpNotificationStatus(rec.id, 'VERIFIED');

  const rawGrant = `grant-${crypto.randomBytes(24).toString('base64url')}`;
  const grantHash = sha256Hex(rawGrant);
  verificationGrants.set(grantHash, {
    tokenHash: grantHash,
    purpose: rec.purpose,
    emailNormalized: rec.emailNormalized,
    traderId: rec.traderId,
    createdAt: nowIso,
    expiresAt: new Date(Date.now() + VERIFICATION_GRANT_TTL_MS).toISOString(),
  });
  persistIdentityStore();

  return {
    ok: true,
    emailNormalized: rec.emailNormalized,
    traderId: rec.traderId,
    verificationGrantToken: rawGrant,
  };
}

export function consumeVerificationGrant(input: {
  token: string;
  purpose: OtpPurpose;
  email?: string;
  traderId?: string;
}): { ok: boolean; emailNormalized?: string; traderId?: string; error?: string } {
  const raw = String(input.token || '').trim();
  if (!raw) return { ok: false, error: 'Email verification is required.' };
  const grantHash = sha256Hex(raw);
  const grant = verificationGrants.get(grantHash);
  if (!grant || grant.purpose !== input.purpose) {
    return { ok: false, error: 'Verification token is invalid. Please verify OTP again.' };
  }
  if (grant.usedAt) {
    return { ok: false, error: 'Verification token has already been used.' };
  }
  if (Date.now() > Date.parse(grant.expiresAt)) {
    verificationGrants.delete(grantHash);
    persistIdentityStore();
    return { ok: false, error: 'Verification expired. Please verify a fresh OTP.' };
  }
  if (input.email && normalizeEmail(input.email) !== grant.emailNormalized) {
    return { ok: false, error: 'Verified email does not match.' };
  }
  if (input.traderId && grant.traderId && input.traderId !== grant.traderId) {
    return { ok: false, error: 'Verification belongs to a different account.' };
  }
  grant.usedAt = new Date().toISOString();
  persistIdentityStore();
  return { ok: true, emailNormalized: grant.emailNormalized, traderId: grant.traderId };
}

export function createRecoveryRequest(input: {
  ahUid?: string;
  claimedEmail?: string;
  contactPhone?: string;
  displayName: string;
  reason: string;
  newContactEmail?: string;
  recoveryCardUploadId?: string;
  submittedCardId?: string;
  cardVerificationStatus?: 'MATCHED' | 'MISMATCH' | 'REVOKED' | 'MANUAL_REVIEW_REQUIRED';
  cardVerificationSummary?: string;
}): RecoveryRequestRecord {
  const cleanUid = String(input.ahUid || '').trim().toUpperCase().slice(0, 40) || undefined;
  const cleanClaimedEmail = input.claimedEmail ? normalizeEmail(input.claimedEmail) : undefined;
  const cleanNewEmail = input.newContactEmail ? normalizeEmail(input.newContactEmail) : undefined;

  let matchedTraderId: string | undefined;
  if (cleanUid) {
    const byCredUid = findCredentialByAhUid(cleanUid);
    if (byCredUid) matchedTraderId = byCredUid.traderId;
  }
  if (!matchedTraderId && cleanClaimedEmail) {
    const byCredEmail = findCredentialByEmail(cleanClaimedEmail);
    if (byCredEmail) matchedTraderId = byCredEmail.traderId;
  }

  const record: RecoveryRequestRecord = {
    id: `rec-${crypto.randomUUID()}`,
    matchedTraderId,
    ahUid: cleanUid,
    claimedEmail: cleanClaimedEmail,
    claimedEmailMasked: cleanClaimedEmail ? maskEmail(cleanClaimedEmail) : undefined,
    contactPhone: String(input.contactPhone || '').trim().slice(0, 40) || undefined,
    displayName: String(input.displayName || '').trim().slice(0, 80),
    reason: String(input.reason || '').trim().slice(0, 1200),
    newContactEmail: cleanNewEmail,
    newContactEmailMasked: cleanNewEmail ? maskEmail(cleanNewEmail) : undefined,
    status: 'PENDING',
    requestedAt: new Date().toISOString(),
    recoveryCardUploadId: input.recoveryCardUploadId,
    submittedCardId: input.submittedCardId,
    cardVerificationStatus: input.cardVerificationStatus,
    cardVerificationSummary: input.cardVerificationSummary,
  };

  recoveryRequests.unshift(record);
  if (recoveryRequests.length > 400) recoveryRequests.length = 400;
  persistIdentityStore();
  return record;
}

export function getRecoveryRequestById(id: string): RecoveryRequestRecord | undefined {
  return recoveryRequests.find((r) => r.id === id);
}

export function approveRecoveryRequest(input: {
  id: string;
  reviewedBy: string;
  adminNote?: string;
  matchedTraderId?: string;
}): {
  ok: boolean;
  error?: string;
  record?: RecoveryRequestRecord;
  rawToken?: string;
  expiresAt?: string;
} {
  const rec = recoveryRequests.find((r) => r.id === input.id);
  if (!rec) return { ok: false, error: 'Recovery request not found.' };
  if (rec.status !== 'PENDING') {
    return { ok: false, error: `Recovery request is already ${rec.status}.` };
  }
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + RECOVERY_TOKEN_EXPIRY_MS).toISOString();
  const rawToken = `ahr-${crypto.randomBytes(32).toString('base64url')}`;

  if (input.matchedTraderId) {
    rec.matchedTraderId = input.matchedTraderId;
  }
  rec.status = 'APPROVED';
  rec.reviewedAt = now;
  rec.reviewedBy = input.reviewedBy;
  rec.adminNote = String(input.adminNote || '').trim().slice(0, 500) || undefined;
  rec.tokenHash = sha256Hex(rawToken);
  rec.tokenExpiresAt = expiresAt;
  persistIdentityStore();

  return { ok: true, record: rec, rawToken, expiresAt };
}

export function updateRecoveryDelivery(
  id: string,
  deliveryStatus: EmailDeliveryStatus,
  deliveryNote?: string
): void {
  const rec = recoveryRequests.find((r) => r.id === id);
  if (!rec) return;
  rec.deliveryStatus = deliveryStatus;
  rec.deliveryNote = deliveryNote;
  persistIdentityStore();
}

export function rejectRecoveryRequest(input: {
  id: string;
  reviewedBy: string;
  adminNote?: string;
}): { ok: boolean; error?: string; record?: RecoveryRequestRecord } {
  const rec = recoveryRequests.find((r) => r.id === input.id);
  if (!rec) return { ok: false, error: 'Recovery request not found.' };
  if (rec.status !== 'PENDING') {
    return { ok: false, error: `Recovery request is already ${rec.status}.` };
  }
  rec.status = 'REJECTED';
  rec.reviewedAt = new Date().toISOString();
  rec.reviewedBy = input.reviewedBy;
  rec.adminNote = String(input.adminNote || '').trim().slice(0, 500) || undefined;
  rec.rejectionMessage = RECOVERY_REJECTED_MESSAGE;
  rec.tokenHash = undefined;
  rec.tokenExpiresAt = undefined;
  persistIdentityStore();
  return { ok: true, record: rec };
}

export function redeemRecoveryToken(rawToken: string): {
  ok: boolean;
  error?: string;
  record?: RecoveryRequestRecord;
} {
  const token = String(rawToken || '').trim();
  if (!token) return { ok: false, error: 'Recovery token is required.' };
  const hash = sha256Hex(token);
  const rec = recoveryRequests.find((r) => r.tokenHash === hash);
  if (!rec) return { ok: false, error: 'Recovery link is invalid or has already been replaced.' };
  if (rec.status === 'COMPLETED' || rec.tokenUsedAt) {
    return { ok: false, error: 'This recovery link has already been used.' };
  }
  if (rec.status !== 'APPROVED') {
    return { ok: false, error: 'This recovery request is not approved.' };
  }
  if (!rec.tokenExpiresAt || Date.now() > Date.parse(rec.tokenExpiresAt)) {
    rec.status = 'EXPIRED';
    persistIdentityStore();
    return { ok: false, error: 'This recovery link has expired (3-hour validity window).' };
  }
  return { ok: true, record: rec };
}

export function completeRecoveryRequest(id: string): void {
  const rec = recoveryRequests.find((r) => r.id === id);
  if (!rec) return;
  const now = new Date().toISOString();
  rec.status = 'COMPLETED';
  rec.tokenUsedAt = now;
  rec.tokenHash = undefined; // prevent reuse
  persistIdentityStore();
}

// ==========================================
// PRIVACY-SAFE ADMIN PROJECTIONS
// STRICTLY omits: raw Gmail in normal list, plaintext passwords, hashes, OTP values, raw recovery tokens, secrets.
// ==========================================

export function listAdminSafeIdentityUsers(): Array<{
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  status: string;
  registrationDate: string;
  lastLoginAt: string;
  emailVerified: boolean;
  hasPasswordAuth: boolean;
  appAccessPasswordEnabled: boolean;
  registrationMethod: string;
}> {
  const accounts = listTraderAccounts();
  const seen = new Set<string>();
  const rows: Array<{
    traderId: string;
    ahUid: string;
    displayName: string;
    avatarUrl: string;
    status: string;
    registrationDate: string;
    lastLoginAt: string;
    emailVerified: boolean;
    hasPasswordAuth: boolean;
    appAccessPasswordEnabled: boolean;
    registrationMethod: string;
  }> = [];

  for (const acc of accounts) {
    if (seen.has(acc.traderId)) continue;
    seen.add(acc.traderId);
    const cred = credentialsByTraderId.get(acc.traderId);
    const profile = getUserProfile(acc.traderId);
    rows.push({
      traderId: acc.traderId,
      ahUid: cred?.ahUid || acc.ahUid || profile.ahUid,
      displayName: profile.displayName || acc.displayName || 'AH Trader',
      avatarUrl: profile.avatarUrl || '',
      status: cred?.status || 'ACTIVE',
      registrationDate: cred?.createdAt || acc.createdAt,
      lastLoginAt: cred?.lastLoginAt || acc.lastLoginAt,
      emailVerified: Boolean(cred?.emailVerified),
      hasPasswordAuth: Boolean(cred),
      appAccessPasswordEnabled: Boolean(cred?.appAccessPasswordEnabled),
      registrationMethod: cred?.registrationMethod || 'LEGACY_UNMIGRATED',
    });
  }

  return rows.sort((a, b) => Date.parse(b.registrationDate) - Date.parse(a.registrationDate));
}

export function listAdminSafeOtpLogs(limit = 150): Array<{
  id: string;
  purpose: OtpPurpose;
  maskedEmail: string;
  format: 'NUMERIC6' | 'ALPHA4';
  status: EmailDeliveryStatus;
  providerName: 'IN_APP' | 'RESEND' | 'SMTP' | 'NONE';
  failureReason?: string;
  attempts: number;
  createdAt: string;
  expiresAt: string;
  verified: boolean;
}> {
  return otpRecords.slice(0, limit).map((r) => ({
    id: r.id,
    purpose: r.purpose,
    maskedEmail: r.maskedEmail,
    format: r.format,
    status: r.status,
    providerName: r.providerName,
    failureReason: r.failureReason,
    attempts: r.attempts,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    verified: Boolean(r.usedAt),
  }));
}

export function listAdminSafeRecoveryRequests(): Array<{
  id: string;
  matchedTraderId?: string;
  ahUid?: string;
  claimedEmailMasked?: string;
  contactPhone?: string;
  displayName: string;
  reason: string;
  newContactEmailMasked?: string;
  status: RecoveryRequestRecord['status'];
  requestedAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  adminNote?: string;
  rejectionMessage?: string;
  tokenExpiresAt?: string;
  deliveryStatus?: EmailDeliveryStatus;
  deliveryNote?: string;
  recoveryCardUploadId?: string;
  submittedCardId?: string;
  cardVerificationStatus?: RecoveryRequestRecord['cardVerificationStatus'];
  cardVerificationSummary?: string;
  accountFound: boolean;
}> {
  return recoveryRequests.map((r) => ({
    id: r.id,
    matchedTraderId: r.matchedTraderId,
    ahUid: r.ahUid || (r.matchedTraderId ? getTraderAccountById(r.matchedTraderId)?.ahUid : undefined),
    claimedEmailMasked: r.claimedEmailMasked,
    contactPhone: r.contactPhone,
    displayName: r.displayName,
    reason: r.reason,
    newContactEmailMasked: r.newContactEmailMasked,
    status: r.status,
    requestedAt: r.requestedAt,
    reviewedAt: r.reviewedAt,
    reviewedBy: r.reviewedBy,
    adminNote: r.adminNote,
    rejectionMessage: r.rejectionMessage,
    tokenExpiresAt: r.tokenExpiresAt,
    deliveryStatus: r.deliveryStatus,
    deliveryNote: r.deliveryNote,
    recoveryCardUploadId: r.recoveryCardUploadId,
    submittedCardId: r.submittedCardId,
    cardVerificationStatus: r.cardVerificationStatus,
    cardVerificationSummary: r.cardVerificationSummary,
    accountFound: Boolean(r.matchedTraderId && getTraderAccountById(r.matchedTraderId)),
  }));
}

export function listAdminSafeSecurityEvents(limit = 200): SecurityEventRecord[] {
  return securityEvents.slice(0, limit).map((e) => ({ ...e }));
}

export function getIdentityOverviewStats(): {
  totalRegisteredWithAuth: number;
  totalLegacyAccounts: number;
  verifiedEmailsCount: number;
  pendingRecoveries: number;
  approvedRecoveries: number;
  rejectedRecoveries: number;
  otpsSent24h: number;
  otpsFailed24h: number;
  loginsCompleted24h: number;
  otpFormat: 'NUMERIC6' | 'ALPHA4';
  otpExpirySec: number;
  deliveryMode: 'IN_APP_NOTIFICATION';
} {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const accounts = listTraderAccounts();
  let verifiedEmailsCount = 0;
  for (const cred of credentialsByTraderId.values()) {
    if (cred.emailVerified) verifiedEmailsCount += 1;
  }
  const otps24h = otpRecords.filter((r) => Date.parse(r.createdAt) >= dayAgo);
  return {
    totalRegisteredWithAuth: credentialsByTraderId.size,
    totalLegacyAccounts: Math.max(0, accounts.length - credentialsByTraderId.size),
    verifiedEmailsCount,
    pendingRecoveries: recoveryRequests.filter((r) => r.status === 'PENDING').length,
    approvedRecoveries: recoveryRequests.filter((r) => r.status === 'APPROVED').length,
    rejectedRecoveries: recoveryRequests.filter((r) => r.status === 'REJECTED').length,
    otpsSent24h: otps24h.filter(
      (r) => r.status === 'DELIVERED_IN_APP' || r.status === 'SENT' || r.status === 'DELIVERY_CONFIRMED' || r.status === 'VERIFIED'
    ).length,
    otpsFailed24h: otps24h.filter((r) => r.status === 'FAILED').length,
    loginsCompleted24h: securityEvents.filter(
      (e) => e.type === 'LOGIN_COMPLETED' && Date.parse(e.createdAt) >= dayAgo
    ).length,
    otpFormat: getActiveOtpFormat(),
    otpExpirySec: OTP_EXPIRY_SECONDS,
    deliveryMode: 'IN_APP_NOTIFICATION',
  };
}
