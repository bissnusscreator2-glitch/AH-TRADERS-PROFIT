import type {
  MarketQuote,
  PaperAccountState,
  PriceAlert,
  UserProfileData,
  VipMember,
} from '../types/trading';
import type { TradingOverviewResponse } from '../types/mt5';

export interface OfflinePinVerifier {
  algo: 'PBKDF2-SHA256';
  iterations: number;
  saltHex: string;
  hashHex: string;
  boundMode: 'GLOBAL' | 'USER';
  policyVersion: number;
}

export interface OfflineSecurityEnvelope {
  mode: 'GLOBAL' | 'USER' | 'NONE';
  globalPinLocked: boolean;
  pinRequired: boolean;
  userPinEnabled: boolean;
  policyVersion: number;
  rememberMe: boolean;
  expiresAt: string | null;
  traderId: string;
  displayName: string;
  role: 'TRADER' | 'ADMIN';
  member?: VipMember;
  offlinePinVerifier: OfflinePinVerifier | null;
  syncedAt: string;
}

export interface OfflineWorkspaceCache {
  activeSymbol?: string;
  timeframe?: string;
  activeTradingAccount?: 'DEMO' | 'REAL';
  accountSummary?: {
    accountType: 'DEMO' | 'REAL';
    balance: number;
    equity: number;
    floatingPnl: number;
    currency: string;
    openPositionsCount: number;
  };
  userProfile?: UserProfileData | null;
  tradingOverview?: TradingOverviewResponse | null;
  paperState?: PaperAccountState | null;
  alerts?: PriceAlert[];
  quotes?: MarketQuote[];
  lastSyncedAt?: string;
  lastMarketSyncAt?: string;
  cachedAt: string;
}

const OFFLINE_SECURITY_KEY = 'ah_offline_security_envelope_v1';
const OFFLINE_WORKSPACE_KEY = 'ah_offline_workspace_cache_v1';

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeHexEquals(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function loadOfflineSecurityEnvelope(): OfflineSecurityEnvelope | null {
  try {
    const raw = localStorage.getItem(OFFLINE_SECURITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineSecurityEnvelope>;
    if (!parsed || typeof parsed !== 'object' || !parsed.traderId) return null;
    return {
      mode: parsed.mode === 'GLOBAL' || parsed.mode === 'USER' ? parsed.mode : 'NONE',
      globalPinLocked: Boolean(parsed.globalPinLocked),
      pinRequired: parsed.pinRequired !== false,
      userPinEnabled: parsed.userPinEnabled !== false,
      policyVersion: Number(parsed.policyVersion || 1),
      rememberMe: Boolean(parsed.rememberMe),
      expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt : null,
      traderId: String(parsed.traderId),
      displayName: String(parsed.displayName || 'AH Trader'),
      role: parsed.role === 'ADMIN' ? 'ADMIN' : 'TRADER',
      member: parsed.member,
      offlinePinVerifier: parsed.offlinePinVerifier || null,
      syncedAt: String(parsed.syncedAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

export function saveOfflineSecurityEnvelope(envelope: Partial<OfflineSecurityEnvelope>): void {
  try {
    const existing = loadOfflineSecurityEnvelope();
    const next: OfflineSecurityEnvelope = {
      mode: envelope.mode ?? existing?.mode ?? 'USER',
      globalPinLocked: envelope.globalPinLocked ?? existing?.globalPinLocked ?? false,
      pinRequired: envelope.pinRequired ?? existing?.pinRequired ?? true,
      userPinEnabled: envelope.userPinEnabled ?? existing?.userPinEnabled ?? true,
      policyVersion: envelope.policyVersion ?? existing?.policyVersion ?? 1,
      rememberMe: envelope.rememberMe ?? existing?.rememberMe ?? false,
      expiresAt: envelope.expiresAt !== undefined ? envelope.expiresAt : existing?.expiresAt ?? null,
      traderId: envelope.traderId ?? existing?.traderId ?? '',
      displayName: envelope.displayName ?? existing?.displayName ?? 'AH Trader',
      role: envelope.role ?? existing?.role ?? 'TRADER',
      member: envelope.member ?? existing?.member,
      offlinePinVerifier:
        envelope.offlinePinVerifier !== undefined
          ? envelope.offlinePinVerifier
          : existing?.offlinePinVerifier ?? null,
      syncedAt: new Date().toISOString(),
    };
    if (!next.traderId) return;
    localStorage.setItem(OFFLINE_SECURITY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function applyGlobalPolicySyncOffline(params: {
  globalPinEnabled: boolean;
  version: number;
}): void {
  const existing = loadOfflineSecurityEnvelope();
  if (!existing) return;
  const globalChanged = params.version !== existing.policyVersion || params.globalPinEnabled !== existing.globalPinLocked;
  if (!globalChanged) return;

  // When Admin enables/rotates Global PIN OR disables a previously active Global PIN,
  // strictly invalidate stale Global verifier and Remember-Me auto-login cache.
  const invalidateForGlobalEnableOrRotate =
    params.globalPinEnabled &&
    (!existing.offlinePinVerifier ||
      existing.offlinePinVerifier.boundMode !== 'GLOBAL' ||
      existing.offlinePinVerifier.policyVersion !== params.version);

  const invalidateForGlobalDisable =
    !params.globalPinEnabled &&
    (existing.globalPinLocked || existing.offlinePinVerifier?.boundMode === 'GLOBAL');

  const invalidateVerifier = invalidateForGlobalEnableOrRotate || invalidateForGlobalDisable;

  saveOfflineSecurityEnvelope({
    ...existing,
    globalPinLocked: params.globalPinEnabled,
    pinRequired: params.globalPinEnabled ? true : existing.userPinEnabled,
    mode: params.globalPinEnabled ? 'GLOBAL' : existing.userPinEnabled ? 'USER' : 'NONE',
    policyVersion: params.version,
    ...(invalidateVerifier
      ? {
          rememberMe: false,
          expiresAt: null,
          offlinePinVerifier: null,
        }
      : {}),
  });
}

export function clearOfflineRememberMe(): void {
  const existing = loadOfflineSecurityEnvelope();
  if (!existing) return;
  saveOfflineSecurityEnvelope({
    ...existing,
    rememberMe: false,
    expiresAt: null,
  });
}

export function canDirectUnlockOffline(): {
  allowed: boolean;
  envelope: OfflineSecurityEnvelope | null;
} {
  const env = loadOfflineSecurityEnvelope();
  if (!env) return { allowed: false, envelope: null };
  // Strict priority guard: never allow direct unlock if Global Admin PIN lock is active!
  if (env.globalPinLocked || env.mode === 'GLOBAL' || env.pinRequired || env.userPinEnabled) {
    return { allowed: false, envelope: env };
  }
  return { allowed: true, envelope: env };
}

export function canRememberUnlockOffline(): {
  allowed: boolean;
  envelope: OfflineSecurityEnvelope | null;
} {
  const env = loadOfflineSecurityEnvelope();
  if (!env || !env.rememberMe || !env.expiresAt) return { allowed: false, envelope: env };
  const expMs = Date.parse(env.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    return { allowed: false, envelope: env };
  }
  if (
    env.globalPinLocked &&
    (!env.offlinePinVerifier ||
      env.offlinePinVerifier.boundMode !== 'GLOBAL' ||
      env.offlinePinVerifier.policyVersion !== env.policyVersion)
  ) {
    return { allowed: false, envelope: env };
  }
  return { allowed: true, envelope: env };
}

export async function verifyPinOffline(candidatePin: string): Promise<{
  ok: boolean;
  error?: string;
  envelope?: OfflineSecurityEnvelope;
}> {
  const env = loadOfflineSecurityEnvelope();
  if (!env) {
    return {
      ok: false,
      error: 'Connect to the internet once to initialize offline Access PIN verification on this device.',
    };
  }
  if (!env.pinRequired && !env.globalPinLocked) {
    return { ok: true, envelope: env };
  }
  const v = env.offlinePinVerifier;
  if (!v || !v.saltHex || !v.hashHex) {
    return {
      ok: false,
      error: env.globalPinLocked
        ? 'Admin Global Access PIN changed. Connect online once to verify the updated Global PIN.'
        : 'Offline Access PIN verifier not yet initialized. Connect online once to enable offline unlock.',
    };
  }
  if (env.globalPinLocked && (v.boundMode !== 'GLOBAL' || v.policyVersion !== env.policyVersion)) {
    return {
      ok: false,
      error: 'Admin Global Access PIN policy updated. Connect online once to verify the current Global PIN.',
    };
  }
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    return { ok: false, error: 'Browser WebCrypto API unavailable for offline verification.' };
  }

  try {
    const enc = new TextEncoder();
    const baseKey = await window.crypto.subtle.importKey(
      'raw',
      enc.encode(candidatePin.trim()),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derivedBits = await window.crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: hexToBytes(v.saltHex).buffer as ArrayBuffer,
        iterations: v.iterations || 120_000,
        hash: 'SHA-256',
      },
      baseKey,
      256
    );
    const derivedHex = bytesToHex(new Uint8Array(derivedBits));
    if (!timingSafeHexEquals(derivedHex, v.hashHex)) {
      return { ok: false, error: 'WRONG PIN' };
    }
    return { ok: true, envelope: env };
  } catch {
    return { ok: false, error: 'Unable to verify Access PIN locally.' };
  }
}

export function saveOfflineWorkspaceCache(patch: Partial<OfflineWorkspaceCache>): void {
  try {
    const existing = loadOfflineWorkspaceCache();
    const next: OfflineWorkspaceCache = {
      ...(existing || {}),
      ...patch,
      cachedAt: new Date().toISOString(),
    };
    localStorage.setItem(OFFLINE_WORKSPACE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function loadOfflineWorkspaceCache(): OfflineWorkspaceCache | null {
  try {
    const raw = localStorage.getItem(OFFLINE_WORKSPACE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineWorkspaceCache;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}
