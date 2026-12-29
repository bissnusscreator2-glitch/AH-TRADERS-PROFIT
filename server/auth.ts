import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import type { AdminPermissionKey, AdminRoleId } from '../src/types/admin.ts';
import { isIpBlocked, isTraderSuspended, pushDiagnosticLog } from './adminCenterStore.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const SECRET_PATH = path.join(DATA_DIR, '.session_secret');
const PIN_STATE_PATH = path.join(DATA_DIR, '.pin_state.json');

function resolveStableSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  try {
    if (fs.existsSync(SECRET_PATH)) {
      const stored = fs.readFileSync(SECRET_PATH, 'utf8').trim();
      if (stored.length >= 32) return stored;
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_PATH, generated, { encoding: 'utf8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = resolveStableSessionSecret();
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface SaltedHash {
  salt: string;
  hash: string;
}

export interface GlobalPinPolicyState {
  enabled: boolean;
  pinHash: SaltedHash | null;
  version: number;
  updatedAt: string;
  updatedBy?: string;
}

export interface UserPinSecurityRecord {
  traderId: string;
  pinEnabled: boolean;
  pinHash: SaltedHash | null;
  hasCustomPin: boolean;
  rememberMePreferred: boolean;
  updatedAt: string;
}

export interface ClientOfflinePinVerifier {
  saltHex: string;
  hashHex: string;
  iterations: number;
  algo: 'PBKDF2-SHA256';
  boundMode: 'GLOBAL' | 'USER';
  policyVersion: number;
}

export function hashSecret(secret: string): SaltedHash {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(secret, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifySecret(secret: string, stored: SaltedHash): boolean {
  const derived = crypto.scryptSync(secret, stored.salt, 64);
  const expected = Buffer.from(stored.hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function buildClientOfflinePinVerifier(
  verifiedPin: string,
  boundMode: 'GLOBAL' | 'USER',
  policyVersion: number
): ClientOfflinePinVerifier {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const iterations = 120_000;
  const hashHex = crypto.pbkdf2Sync(verifiedPin, Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256').toString('hex');
  return {
    saltHex,
    hashHex,
    iterations,
    algo: 'PBKDF2-SHA256',
    boundMode,
    policyVersion,
  };
}

// Initial default access PIN (defaults to 1100 for backward-compatible first-run lock unless user turns PIN OFF).
const DEFAULT_STARTUP_PIN = (process.env.ACCESS_PIN || '1100').trim();
const defaultStartupPinHash: SaltedHash = hashSecret(DEFAULT_STARTUP_PIN);

let activePinHash: SaltedHash = defaultStartupPinHash;
let pinConfiguredAt = new Date().toISOString();

let globalPinPolicy: GlobalPinPolicyState = {
  enabled: false,
  pinHash: null,
  version: 1,
  updatedAt: new Date().toISOString(),
};

const userPinSecurityMap = new Map<string, UserPinSecurityRecord>();
const revokedBeforeByTrader = new Map<string, number>();
const revokedSingleTokenHashes = new Map<string, number>();

function pruneRevokedSingleTokenHashes(): void {
  const now = Date.now();
  for (const [h, exp] of revokedSingleTokenHashes.entries()) {
    if (!Number.isFinite(exp) || exp <= now) {
      revokedSingleTokenHashes.delete(h);
    }
  }
}

export function revokeSingleSessionToken(token: string): void {
  if (!token || typeof token !== 'string') return;
  pruneRevokedSingleTokenHashes();
  const parsed = verifySessionToken(token);
  const exp = parsed?.exp || Date.now() + TOKEN_TTL_MS;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  revokedSingleTokenHashes.set(hash, exp);
}

const PIN_STATE_BAK_PATH = `${PIN_STATE_PATH}.bak`;

function persistPinStateToDisk(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload = JSON.stringify({
      activePinHash,
      pinConfiguredAt,
      globalPinPolicy,
      userPinSecurity: Array.from(userPinSecurityMap.entries()),
      revokedBeforeByTrader: Array.from(revokedBeforeByTrader.entries()),
    });
    const tmpPath = `${PIN_STATE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    if (fs.existsSync(PIN_STATE_PATH)) {
      try {
        fs.copyFileSync(PIN_STATE_PATH, PIN_STATE_BAK_PATH);
      } catch {
        // Ignore backup copy failure
      }
    }
    fs.renameSync(tmpPath, PIN_STATE_PATH);
  } catch {
    // Ignore persistence error
  }
}

function readPinStateFile(filePath: string): {
  activePinHash?: SaltedHash;
  pinConfiguredAt?: string;
  globalPinPolicy?: GlobalPinPolicyState;
  userPinSecurity?: Array<[string, UserPinSecurityRecord]>;
  revokedBeforeByTrader?: Array<[string, number]>;
} | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const rawText = fs.readFileSync(filePath, 'utf8');
    if (!rawText || !rawText.trim()) return null;
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

try {
  const parsed = readPinStateFile(PIN_STATE_PATH) || readPinStateFile(PIN_STATE_BAK_PATH);
  if (parsed) {
    if (!process.env.ACCESS_PIN && parsed.activePinHash?.salt && parsed.activePinHash?.hash) {
      activePinHash = parsed.activePinHash;
      if (parsed.pinConfiguredAt) pinConfiguredAt = parsed.pinConfiguredAt;
    }
    if (parsed.globalPinPolicy && typeof parsed.globalPinPolicy.enabled === 'boolean') {
      globalPinPolicy = {
        enabled: parsed.globalPinPolicy.enabled,
        pinHash: parsed.globalPinPolicy.pinHash?.salt && parsed.globalPinPolicy.pinHash?.hash ? parsed.globalPinPolicy.pinHash : null,
        version: Math.max(1, Number(parsed.globalPinPolicy.version || 1)),
        updatedAt: parsed.globalPinPolicy.updatedAt || new Date().toISOString(),
        updatedBy: parsed.globalPinPolicy.updatedBy,
      };
    }
    if (Array.isArray(parsed.userPinSecurity)) {
      for (const [k, rec] of parsed.userPinSecurity) {
        if (k && rec && rec.traderId) {
          userPinSecurityMap.set(k, rec);
        }
      }
    }
    if (Array.isArray(parsed.revokedBeforeByTrader)) {
      for (const [traderId, ts] of parsed.revokedBeforeByTrader) {
        if (traderId && typeof ts === 'number' && Number.isFinite(ts)) {
          revokedBeforeByTrader.set(traderId, ts);
        }
      }
    }
  }
} catch {
  // Fall back to default state if state file unreadable
}

export function invalidateTraderSessionsBefore(traderId: string, timestampMs = Date.now()): void {
  if (!traderId) return;
  const prev = revokedBeforeByTrader.get(traderId) ?? 0;
  revokedBeforeByTrader.set(traderId, Math.max(prev, timestampMs));
  persistPinStateToDisk();
}

export function getTraderSessionRevokedBefore(traderId: string): number {
  return revokedBeforeByTrader.get(traderId) ?? 0;
}

// Admin passcode locked on server (defaults to ADMIN_PASSCODE env or pre-configured AH100+ passcode, hashed with scrypt).
const initialAdminPasscode = (process.env.ADMIN_PASSCODE || 'AH100+').trim();
const activeAdminHash: SaltedHash = hashSecret(initialAdminPasscode);

export function getPinConfiguredAt(): string {
  return globalPinPolicy.enabled ? globalPinPolicy.updatedAt : pinConfiguredAt;
}

export function getPinPolicyVersion(): number {
  return globalPinPolicy.version;
}

export function isGlobalPinPolicyEnabled(): boolean {
  return Boolean(globalPinPolicy.enabled && globalPinPolicy.pinHash);
}

export function getGlobalPinPublicSummary(): {
  enabled: boolean;
  configured: boolean;
  version: number;
  updatedAt: string;
  updatedBy?: string;
} {
  return {
    enabled: globalPinPolicy.enabled,
    configured: Boolean(globalPinPolicy.pinHash),
    version: globalPinPolicy.version,
    updatedAt: globalPinPolicy.updatedAt,
    updatedBy: globalPinPolicy.updatedBy,
  };
}

export function setAdminGlobalPinPolicy(params: {
  enabled: boolean;
  newPin?: string;
  adminId?: string;
}): {
  enabled: boolean;
  configured: boolean;
  version: number;
  updatedAt: string;
  updatedBy?: string;
} {
  const cleanPin = typeof params.newPin === 'string' ? params.newPin.trim() : '';
  if (cleanPin && !/^\d{4,12}$/.test(cleanPin)) {
    throw new Error('Global Access PIN must be 4 to 12 numeric digits.');
  }
  if (params.enabled && !cleanPin && !globalPinPolicy.pinHash) {
    throw new Error('Please set a 4–12 digit Global Access PIN before enabling.');
  }

  const nextEnabled = Boolean(params.enabled);
  const stateChanged = globalPinPolicy.enabled !== nextEnabled;
  const pinChanged = Boolean(cleanPin);

  if (cleanPin) {
    globalPinPolicy.pinHash = hashSecret(cleanPin);
    pinConfiguredAt = new Date().toISOString();
  }

  globalPinPolicy.enabled = nextEnabled;
  if (stateChanged || pinChanged) {
    globalPinPolicy.version += 1;
    globalPinPolicy.updatedAt = new Date().toISOString();
    if (params.adminId) {
      globalPinPolicy.updatedBy = params.adminId;
    }
    persistPinStateToDisk();
  }
  return getGlobalPinPublicSummary();
}

export function getOrInitUserPinRecord(traderId: string): UserPinSecurityRecord {
  const existing = userPinSecurityMap.get(traderId);
  if (existing) return existing;
  const created: UserPinSecurityRecord = {
    traderId,
    pinEnabled: true,
    pinHash: null, // Uses platform default 1100 until user changes or disables PIN
    hasCustomPin: false,
    rememberMePreferred: true,
    updatedAt: new Date().toISOString(),
  };
  userPinSecurityMap.set(traderId, created);
  persistPinStateToDisk();
  return created;
}

export function getUserPinSecuritySummary(traderId: string): {
  userPinEnabled: boolean;
  hasCustomPin: boolean;
  rememberMePreferred: boolean;
  globalPinEnabled: boolean;
  effectiveMode: 'GLOBAL' | 'USER' | 'NONE';
  effectivePinRequired: boolean;
  policyVersion: number;
  updatedAt: string;
} {
  const rec = getOrInitUserPinRecord(traderId);
  const globalOn = globalPinPolicy.enabled && Boolean(globalPinPolicy.pinHash);
  const effectiveMode: 'GLOBAL' | 'USER' | 'NONE' = globalOn
    ? 'GLOBAL'
    : rec.pinEnabled
    ? 'USER'
    : 'NONE';

  return {
    userPinEnabled: rec.pinEnabled,
    hasCustomPin: rec.hasCustomPin,
    rememberMePreferred: rec.rememberMePreferred,
    globalPinEnabled: globalOn,
    effectiveMode,
    effectivePinRequired: effectiveMode !== 'NONE',
    policyVersion: globalPinPolicy.version,
    updatedAt: rec.updatedAt,
  };
}

export function updateUserPinSettings(params: {
  traderId: string;
  pinEnabled?: boolean;
  currentPin?: string;
  newPin?: string;
  rememberMePreferred?: boolean;
}): {
  summary: ReturnType<typeof getUserPinSecuritySummary>;
  verifiedPinForOffline?: string;
  rememberMeDisabledNow?: boolean;
} {
  const rec = getOrInitUserPinRecord(params.traderId);
  let verifiedPinForOffline: string | undefined;
  let rememberMeDisabledNow = false;
  const globalOn = globalPinPolicy.enabled && Boolean(globalPinPolicy.pinHash);

  // Allow rememberMe preference update anytime
  if (typeof params.rememberMePreferred === 'boolean') {
    if (rec.rememberMePreferred && !params.rememberMePreferred) {
      rememberMeDisabledNow = true;
    }
    rec.rememberMePreferred = params.rememberMePreferred;
  }

  const wantsNewPin = typeof params.newPin === 'string' && params.newPin.trim().length > 0;
  const newPinClean = typeof params.newPin === 'string' ? params.newPin.trim() : '';
  const currentPinClean = typeof params.currentPin === 'string' ? params.currentPin.trim() : '';
  const wantsTogglePin = typeof params.pinEnabled === 'boolean' && params.pinEnabled !== rec.pinEnabled;

  // MANDATORY ADMIN PRIORITY RULE: Block replacing or toggling personal PIN while Global PIN is enforced.
  if (globalOn && (wantsNewPin || wantsTogglePin)) {
    throw new Error(
      'Admin Global Access PIN is active and cannot be disabled or replaced by a personal PIN.'
    );
  }

  if (wantsNewPin) {
    if (!/^\d{4,12}$/.test(newPinClean)) {
      throw new Error('New Access PIN must be 4 to 12 numeric digits.');
    }
    // Verify current PIN whenever user has an active or previously saved personal PIN
    if (rec.pinEnabled || (rec.hasCustomPin && rec.pinHash)) {
      const activeUserHash = rec.pinHash || defaultStartupPinHash;
      if (!currentPinClean || !verifySecret(currentPinClean, activeUserHash)) {
        throw new Error('Current PIN is incorrect.');
      }
    }
    rec.pinHash = hashSecret(newPinClean);
    rec.hasCustomPin = true;
    rec.pinEnabled = true;
    verifiedPinForOffline = newPinClean;
  } else if (typeof params.pinEnabled === 'boolean') {
    if (!params.pinEnabled && rec.pinEnabled) {
      // Require current PIN verification before disabling an enabled personal PIN
      const activeUserHash = rec.pinHash || defaultStartupPinHash;
      if (!currentPinClean || !verifySecret(currentPinClean, activeUserHash)) {
        throw new Error('Current PIN is incorrect.');
      }
      // Keep saved pinHash intact so user preference can be restored cleanly later
      rec.pinEnabled = false;
    } else if (params.pinEnabled && !rec.pinEnabled) {
      if (!rec.pinHash) {
        throw new Error('Create a 4–12 digit Access PIN when enabling Access PIN.');
      }
      rec.pinEnabled = true;
    }
  }

  rec.updatedAt = new Date().toISOString();
  userPinSecurityMap.set(params.traderId, rec);
  persistPinStateToDisk();

  return {
    summary: getUserPinSecuritySummary(params.traderId),
    verifiedPinForOffline,
    rememberMeDisabledNow,
  };
}

export function resolveEffectivePreAuthPinPolicy(traderId?: string | null): {
  pinRequired: boolean;
  mode: 'GLOBAL' | 'USER' | 'NONE';
  globalPinEnabled: boolean;
  userPinEnabled: boolean;
  hasCustomPin: boolean;
  rememberMePreferred: boolean;
  policyVersion: number;
} {
  const globalOn = globalPinPolicy.enabled && Boolean(globalPinPolicy.pinHash);
  if (globalOn) {
    const rec = traderId ? userPinSecurityMap.get(traderId) : undefined;
    return {
      pinRequired: true,
      mode: 'GLOBAL',
      globalPinEnabled: true,
      userPinEnabled: rec ? rec.pinEnabled : true,
      hasCustomPin: Boolean(rec?.hasCustomPin),
      rememberMePreferred: rec ? rec.rememberMePreferred : true,
      policyVersion: globalPinPolicy.version,
    };
  }

  if (traderId) {
    const rec = userPinSecurityMap.get(traderId);
    if (rec) {
      return {
        pinRequired: rec.pinEnabled,
        mode: rec.pinEnabled ? 'USER' : 'NONE',
        globalPinEnabled: false,
        userPinEnabled: rec.pinEnabled,
        hasCustomPin: rec.hasCustomPin,
        rememberMePreferred: rec.rememberMePreferred,
        policyVersion: globalPinPolicy.version,
      };
    }
  }

  return {
    pinRequired: true,
    mode: 'USER',
    globalPinEnabled: false,
    userPinEnabled: true,
    hasCustomPin: false,
    rememberMePreferred: true,
    policyVersion: globalPinPolicy.version,
  };
}

export function verifyEffectiveAccessPin(
  candidate: string,
  traderId?: string | null
): {
  valid: boolean;
  mode: 'GLOBAL' | 'USER' | 'NONE';
  policyVersion: number;
} {
  const globalOn = globalPinPolicy.enabled && Boolean(globalPinPolicy.pinHash);
  if (globalOn && globalPinPolicy.pinHash) {
    // STRICT PRIORITY RULE: When Admin Global Access PIN is ON, accept ONLY the Admin Global PIN.
    return {
      valid: verifySecret(candidate, globalPinPolicy.pinHash),
      mode: 'GLOBAL',
      policyVersion: globalPinPolicy.version,
    };
  }

  if (traderId) {
    const rec = userPinSecurityMap.get(traderId);
    if (rec) {
      if (!rec.pinEnabled) {
        return { valid: true, mode: 'NONE', policyVersion: globalPinPolicy.version };
      }
      const targetHash = rec.pinHash || defaultStartupPinHash;
      return {
        valid: verifySecret(candidate, targetHash),
        mode: 'USER',
        policyVersion: globalPinPolicy.version,
      };
    }
  }

  return {
    valid: verifySecret(candidate, activePinHash),
    mode: 'USER',
    policyVersion: globalPinPolicy.version,
  };
}

// Legacy Admin PIN updater now updates and enables Global PIN cleanly
export function updateAccessPin(newPin: string, adminId?: string): void {
  setAdminGlobalPinPolicy({ enabled: true, newPin, adminId });
}

export function verifyAccessPin(candidate: string): boolean {
  return verifyEffectiveAccessPin(candidate).valid;
}

export function isAdminSetupRequired(): boolean {
  return false;
}

export function claimAdminPasscode(_passcode: string): { ok: boolean; error?: string } {
  return { ok: false, error: 'Admin console is passcode-locked on server.' };
}

export function verifyAdminPasscode(candidate: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    const a = Buffer.from(candidate);
    const b = Buffer.from(envPass);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return verifySecret(candidate, activeAdminHash);
}

// Rate limiter for PIN and Admin login attempts
interface RateEntry {
  failures: number;
  lockedUntil: number;
  windowStart: number;
}
const rateMap = new Map<string, RateEntry>();
const MAX_FAILURES = 5;
const LOCK_DURATION_MS = 60 * 1000;

export function getClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length > 0) {
    return xff.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

export function checkRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = rateMap.get(key);
  if (!entry) return { allowed: true, retryAfterSec: 0 };
  if (entry.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.lockedUntil - now) / 1000) };
  }
  if (now - entry.windowStart > 10 * 60 * 1000) {
    rateMap.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordAuthFailure(key: string): { locked: boolean; remaining: number } {
  const now = Date.now();
  const existing = rateMap.get(key);
  if (!existing || now - existing.windowStart > 10 * 60 * 1000) {
    rateMap.set(key, { failures: 1, lockedUntil: 0, windowStart: now });
    return { locked: false, remaining: MAX_FAILURES - 1 };
  }
  existing.failures += 1;
  if (existing.failures >= MAX_FAILURES) {
    existing.lockedUntil = now + LOCK_DURATION_MS;
    return { locked: true, remaining: 0 };
  }
  return { locked: false, remaining: MAX_FAILURES - existing.failures };
}

export function clearAuthFailures(key: string): void {
  rateMap.delete(key);
}

export interface SessionPayload {
  sub: string;
  role: 'TRADER' | 'ADMIN';
  displayName: string;
  adminUserId?: string;
  adminRole?: AdminRoleId;
  permissions?: AdminPermissionKey[];
  pinPolicyVersion?: number;
  accessPasswordPending?: boolean;
  iat: number;
  exp: number;
}

export function signSessionToken(payload: Omit<SessionPayload, 'iat' | 'exp'>): string {
  const revokedBefore = revokedBeforeByTrader.get(payload.sub) ?? 0;
  const iat = Math.max(Date.now(), revokedBefore + 1);
  const full: SessionPayload = {
    ...payload,
    pinPolicyVersion: payload.pinPolicyVersion ?? globalPinPolicy.version,
    iat,
    exp: iat + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  if (revokedSingleTokenHashes.has(tokenHash)) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    if (parsed.role !== 'ADMIN') {
      const revokedBefore = revokedBeforeByTrader.get(parsed.sub) ?? 0;
      if (revokedBefore > 0 && (typeof parsed.iat !== 'number' || parsed.iat <= revokedBefore)) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface AuthedRequest extends Request {
  session?: SessionPayload;
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice('Bearer '.length).trim();
}

const SLIDING_REFRESH_AFTER_MS = 30 * 60 * 1000; // Refresh token every 30 min of active use

const ACCESS_LOCKED_ALLOWED_PATHS = new Set([
  '/api/identity/access-password/verify',
  '/api/identity/access-password/forgot/request',
  '/api/identity/access-password/forgot/reset',
  '/api/identity/notifications',
  '/api/identity/notifications/mark-read',
  '/api/identity/me',
  '/api/auth/logout',
  '/api/auth/restore',
]);

export function requireSession(req: AuthedRequest, res: Response, next: NextFunction): void {
  const ip = getClientIp(req);
  if (isIpBlocked(ip)) {
    res.status(403).json({ error: 'Access denied from this IP address.', code: 'IP_BLOCKED' });
    return;
  }
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
    return;
  }
  const session = verifySessionToken(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired or invalid', code: 'SESSION_EXPIRED' });
    return;
  }
  if (session.role !== 'ADMIN') {
    const susp = isTraderSuspended(session.sub);
    if (susp.suspended) {
      res.status(403).json({ error: susp.reason || 'Account suspended by Administrator.', code: 'USER_SUSPENDED' });
      return;
    }
  }
  if (session.accessPasswordPending === true && session.role !== 'ADMIN') {
    const reqPath = (req.originalUrl || req.url || '').split('?')[0];
    if (!ACCESS_LOCKED_ALLOWED_PATHS.has(reqPath)) {
      res.status(423).json({
        error: 'App Access Password is required to unlock your dashboard.',
        code: 'ACCESS_PASSWORD_REQUIRED',
      });
      return;
    }
  }
  if (Date.now() - session.iat > SLIDING_REFRESH_AFTER_MS) {
    const refreshed = signSessionToken({
      sub: session.sub,
      role: session.role,
      displayName: session.displayName,
      adminUserId: session.adminUserId,
      adminRole: session.adminRole,
      permissions: session.permissions,
      pinPolicyVersion: session.pinPolicyVersion,
      accessPasswordPending: session.accessPasswordPending,
    });
    res.setHeader('X-Session-Token', refreshed);
  }
  req.session = session;
  next();
}

export function requireAdminSession(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireSession(req, res, () => {
    if (req.session?.role !== 'ADMIN') {
      res.status(403).json({ error: 'Admin privileges required' });
      return;
    }
    next();
  });
}

export function requireAdminPermission(permission: AdminPermissionKey) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    requireSession(req, res, () => {
      if (req.session?.role !== 'ADMIN') {
        res.status(403).json({ error: 'Admin privileges required' });
        return;
      }
      const perms = req.session.permissions;
      if (Array.isArray(perms) && req.session.adminRole !== 'SUPER_ADMIN' && !perms.includes(permission)) {
        pushDiagnosticLog('SECURITY', 'WARN', `Permission denied (${permission}) for ${req.session.adminUserId || req.session.sub}`);
        res.status(403).json({ error: `Permission denied: requires ${permission}` });
        return;
      }
      next();
    });
  };
}

export const REMEMBER_COOKIE_NAME = 'ah_remember';
export const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function generateRememberToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashRememberToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return false;
}

export function getAllowedOrigins(): string[] {
  const out = new Set<string>();
  const addRaw = (raw?: string | null) => {
    if (!raw) return;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        out.add(new URL(trimmed).origin.toLowerCase());
      } catch {
        // Ignore invalid origin URLs
      }
    }
  };
  addRaw(process.env.ALLOWED_ORIGINS);
  addRaw(process.env.CORS_ALLOWED_ORIGINS);
  addRaw(process.env.TRUSTED_APP_ORIGINS);
  addRaw(process.env.APP_URL);
  return Array.from(out);
}

export function isAllowedCorsOrigin(originHeader: string | undefined, req?: Request): boolean {
  if (!originHeader || !originHeader.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(originHeader.trim());
  } catch {
    return false;
  }
  const normalizedOrigin = parsed.origin.toLowerCase();
  const hostRaw = String(req?.headers?.['x-forwarded-host'] || req?.get?.('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (hostRaw && parsed.host.toLowerCase() === hostRaw) {
    return true;
  }
  if (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return true;
  }
  const allowlist = getAllowedOrigins();
  if (allowlist.includes(normalizedOrigin)) {
    return true;
  }
  return false;
}

export function verifySameOriginCookieRequest(req: Request): boolean {
  const origin = req.headers.origin;
  const hostRaw = String(req.headers['x-forwarded-host'] || req.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (typeof origin === 'string' && origin.trim()) {
    if (isAllowedCorsOrigin(origin, req)) {
      return true;
    }
    try {
      const originHost = new URL(origin.trim()).host.toLowerCase();
      return Boolean(hostRaw && originHost === hostRaw);
    } catch {
      return false;
    }
  }
  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') {
    const referer = typeof req.headers.referer === 'string' ? req.headers.referer : '';
    if (referer && isAllowedCorsOrigin(referer, req)) {
      return true;
    }
    return false;
  }
  return true;
}

export function appendUniqueCookie(res: Response, cookieName: string, cookieLine: string): void {
  const existing = res.getHeader('Set-Cookie');
  const prefix = `${cookieName}=`;
  if (!existing) {
    res.setHeader('Set-Cookie', cookieLine);
    return;
  }
  const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  const filtered = list.filter((entry) => !entry.startsWith(prefix));
  filtered.push(cookieLine);
  res.setHeader('Set-Cookie', filtered);
}

export function buildHardenedCookieHeader(
  req: Request,
  name: string,
  value: string,
  maxAgeSec?: number
): string {
  const https = isHttpsRequest(req);
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly'];
  if (https) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  if (typeof maxAgeSec === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`);
  }
  return parts.join('; ');
}

export function setRememberCookie(
  req: Request,
  res: Response,
  rawToken: string,
  ttlMs: number | null = REMEMBER_TTL_MS
): void {
  const maxAgeSec = ttlMs === null ? undefined : Math.max(60, Math.floor(ttlMs / 1000));
  const cookieLine = buildHardenedCookieHeader(req, REMEMBER_COOKIE_NAME, rawToken, maxAgeSec);
  appendUniqueCookie(res, REMEMBER_COOKIE_NAME, cookieLine);
}

export function clearRememberCookie(req: Request, res: Response): void {
  const cookieLine = buildHardenedCookieHeader(req, REMEMBER_COOKIE_NAME, '', 0);
  appendUniqueCookie(res, REMEMBER_COOKIE_NAME, cookieLine);
}

export const ADMIN_REMEMBER_COOKIE_NAME = 'ah_admin_remember';

export function setAdminRememberCookie(
  req: Request,
  res: Response,
  rawToken: string,
  ttlMs = 7 * 24 * 60 * 60 * 1000
): void {
  const maxAgeSec = Math.max(60, Math.floor(ttlMs / 1000));
  const cookieLine = buildHardenedCookieHeader(req, ADMIN_REMEMBER_COOKIE_NAME, rawToken, maxAgeSec);
  appendUniqueCookie(res, ADMIN_REMEMBER_COOKIE_NAME, cookieLine);
}

export function clearAdminRememberCookie(req: Request, res: Response): void {
  const cookieLine = buildHardenedCookieHeader(req, ADMIN_REMEMBER_COOKIE_NAME, '', 0);
  appendUniqueCookie(res, ADMIN_REMEMBER_COOKIE_NAME, cookieLine);
}
