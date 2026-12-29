import type { TechnicalSnapshot, VipMember } from '../types/trading';
import { getFetchCredentialsMode, resolveApiUrl } from './backendConfig';
import {
  applyGlobalPolicySyncOffline,
  canDirectUnlockOffline,
  canRememberUnlockOffline,
  clearOfflineRememberMe,
  loadOfflineSecurityEnvelope,
  saveOfflineSecurityEnvelope,
  type OfflinePinVerifier,
} from './offlineAuth';

const TRADER_ACCOUNT_KEY_STORAGE = 'ah_trader_account_key_v1';

// Session token kept strictly in JS memory (never localStorage or sessionStorage).
let sessionToken: string | null = null;
let unauthorizedHandler: ((reason?: string) => void) | null = null;
let appAccessRequiredHandler: (() => void) | null = null;
let inflightRestorePromise: Promise<RestoreSessionResult> | null = null;

export function getOrCreateTraderAccountKey(): string {
  try {
    const existing = localStorage.getItem(TRADER_ACCOUNT_KEY_STORAGE);
    if (existing && existing.trim().length >= 12) {
      return existing.trim();
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `ah-${crypto.randomUUID()}`
        : `ah-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
    localStorage.setItem(TRADER_ACCOUNT_KEY_STORAGE, generated);
    return generated;
  } catch {
    return 'ah-ephemeral-device';
  }
}

export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

export function getSessionToken(): string | null {
  return sessionToken;
}

export function getAdminSessionToken(): string | null {
  return sessionToken;
}

export function getAuthHeaders(): Record<string, string> {
  return sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {};
}

export function setUnauthorizedHandler(handler: ((reason?: string) => void) | null): void {
  unauthorizedHandler = handler;
}

export function setAppAccessRequiredHandler(handler: (() => void) | null): void {
  appAccessRequiredHandler = handler;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const inflightGetRequests = new Map<string, Promise<unknown>>();
const inflightAiAnalyzeRequests = new Map<string, Promise<unknown>>();

function extractSingleFlightKey(url: string, options: RequestInit): { map: Map<string, Promise<unknown>>; key: string } | null {
  const method = (options.method || 'GET').toUpperCase();
  if (method === 'GET' && !options.signal) {
    return { map: inflightGetRequests, key: `${sessionToken ? 'auth' : 'anon'}:${url}` };
  }
  if (method === 'POST' && url === '/api/ai/analyze' && !options.signal && typeof options.body === 'string') {
    return { map: inflightAiAnalyzeRequests, key: `${sessionToken ? 'auth' : 'anon'}:${url}:${options.body}` };
  }
  return null;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const dedup = extractSingleFlightKey(url, options);
  if (dedup) {
    const existing = dedup.map.get(dedup.key);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const execute = async (): Promise<T> => {
    const isAuthLifecycleEndpoint =
      url.startsWith('/api/auth/') ||
      url.startsWith('/api/identity/login/') ||
      url.startsWith('/api/identity/register/') ||
      url.startsWith('/api/identity/access-password/');
    const isAiEndpoint = url.startsWith('/api/ai/');
    const isBacktestRun = url.startsWith('/api/backtest/run');
    const isGetMethod = !options.method || options.method.toUpperCase() === 'GET';
    // Never blind-retry AI/backtest POST mutations multiple times; only retry idempotent GETs
    const maxAttempts = isGetMethod ? 3 : 1;
    const timeoutMs = isAiEndpoint ? 75_000 : isBacktestRun ? 65_000 : 22_000;

    let lastError: Error | null = null;
    let attemptedSilentRestore = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const requestToken = sessionToken;
      const headers = new Headers(options.headers || {});
      if (requestToken) {
        headers.set('Authorization', `Bearer ${requestToken}`);
      }
      if (!headers.has('X-Requested-With')) {
        headers.set('X-Requested-With', 'AH-Trading-Client');
      }
      if (!headers.has('Accept')) {
        headers.set('Accept', 'application/json');
      }
      if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
        headers.set('Content-Type', 'application/json');
      }

      const backoffMs = Math.min(2200, 450 * Math.pow(1.7, attempt)) + Math.floor(Math.random() * 200);

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        throw new Error('OFFLINE');
      }

      let res: Response;
      try {
        res = await fetch(resolveApiUrl(url), {
          ...options,
          credentials: getFetchCredentialsMode(),
          cache: 'no-store',
          signal: options.signal ?? AbortSignal.timeout(timeoutMs),
          headers,
        });
      } catch (err) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          throw new Error('OFFLINE');
        }
        const isTimeout =
          err instanceof Error && (err.name === 'TimeoutError' || /timeout|aborted/i.test(err.message));
        lastError = new Error(
          isTimeout
            ? 'Reconnecting to Provider — request timed out waiting for market data. Please retry.'
            : 'Reconnecting to Provider — network interruption detected. Please retry.'
        );
        if (attempt < maxAttempts - 1) {
          await sleep(backoffMs);
          continue;
        }
        throw lastError;
      }

      const refreshedToken = res.headers.get('X-Session-Token');
      if (res.ok && refreshedToken && sessionToken === requestToken) {
        sessionToken = refreshedToken;
      }

      const rawText = await res.text();
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const looksHtml =
        contentType.includes('text/html') ||
        rawText.trimStart().startsWith('<');

      if (looksHtml) {
        if (attempt < maxAttempts - 1) {
          await sleep(backoffMs);
          continue;
        }
        throw new Error(
          'Provider Temporarily Unavailable — Market Feed server returned an unexpected proxy response. Reconnecting...'
        );
      }

      if ((res.status === 502 || res.status === 503 || res.status === 504 || res.status === 429) && attempt < maxAttempts - 1) {
        await sleep(backoffMs);
        continue;
      }

      let data: Record<string, unknown> = {};
      let parsedJsonOk = true;
      if (rawText) {
        try {
          data = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          parsedJsonOk = false;
          if (!res.ok) {
            if (attempt < maxAttempts - 1 && (res.status >= 500 || res.status === 408)) {
              await sleep(backoffMs);
              continue;
            }
            throw new Error(`Provider Temporarily Unavailable (${res.status})`);
          }
          throw new Error('Provider Temporarily Unavailable — malformed server response. Please retry.');
        }
      }

      if (res.status === 423 && parsedJsonOk && data?.code === 'ACCESS_PASSWORD_REQUIRED') {
        appAccessRequiredHandler?.();
        throw new Error(
          typeof data?.error === 'string'
            ? data.error
            : 'App Access Password is required to unlock your dashboard.'
        );
      }

      const isTerminalSessionExpiry =
        !isAuthLifecycleEndpoint &&
        parsedJsonOk &&
        contentType.includes('application/json') &&
        (data?.code === 'SESSION_EXPIRED' ||
          data?.code === 'AUTH_REQUIRED' ||
          data?.error === 'Session expired or invalid' ||
          data?.error === 'Authentication required');

      if (res.status === 401 && isTerminalSessionExpiry) {
        if (requestToken && !attemptedSilentRestore) {
          attemptedSilentRestore = true;
          const restored = await restoreSession();
          if (restored.authenticated && restored.token) {
            if (restored.requiresAppAccessPassword) {
              sessionToken = restored.token;
              appAccessRequiredHandler?.();
              throw new Error('App Access Password is required to unlock your dashboard.');
            }
            attempt -= 1;
            continue;
          }
          if (sessionToken === requestToken || !restored.authenticated) {
            sessionToken = null;
            unauthorizedHandler?.(
              restored.securityRevoked
                ? 'Security alert detected. All sessions were invalidated — please sign in again.'
                : 'Your session expired or was revoked. Please sign in again.'
            );
          }
          throw new Error('Your session expired or was revoked. Please sign in again.');
        }

        if (requestToken && sessionToken === requestToken) {
          sessionToken = null;
          unauthorizedHandler?.('Your session expired or was revoked. Please sign in again.');
        }
        throw new Error('Session expired. Please sign in again.');
      }

      if (!res.ok) {
        const errMsg = typeof data?.error === 'string' ? data.error : `Provider Temporarily Unavailable (${res.status})`;
        throw new Error(errMsg);
      }
      return data as T;
    }

    throw lastError || new Error('Provider Temporarily Unavailable. Please retry.');
  };

  if (!dedup) {
    return execute();
  }

  const promise = execute().finally(() => {
    dedup.map.delete(dedup.key);
  });
  dedup.map.set(dedup.key, promise);
  return promise;
}

export function formatSnapshotFeedBanner(snapshot?: TechnicalSnapshot | null): string {
  return snapshot?.providerDiagnostics?.feedMessage || 'Market Feed Connected';
}

export interface PreAuthPinPolicy {
  mode: 'GLOBAL' | 'USER' | 'NONE';
  globalPinEnabled: boolean;
  userPinEnabled: boolean;
  pinRequired: boolean;
  hasCustomPin: boolean;
  rememberMePreferred?: boolean;
  policyVersion?: number;
  globalPolicyVersion: number;
}

export async function getPreAuthPinPolicy(params?: {
  accountKey?: string;
  firebaseUid?: string;
}): Promise<PreAuthPinPolicy | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  try {
    const qs = new URLSearchParams();
    if (params?.accountKey) qs.set('accountKey', params.accountKey);
    if (params?.firebaseUid) qs.set('firebaseUid', params.firebaseUid);
    const res = await fetch(resolveApiUrl(`/api/auth/pin-policy?${qs.toString()}`), {
      method: 'GET',
      credentials: getFetchCredentialsMode(),
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as PreAuthPinPolicy;
    const version = Number(data.globalPolicyVersion ?? data.policyVersion ?? 1);
    applyGlobalPolicySyncOffline({
      globalPinEnabled: Boolean(data.globalPinEnabled),
      version,
    });
    return { ...data, policyVersion: version, globalPolicyVersion: version };
  } catch {
    return null;
  }
}

export async function directUnlockWithoutPin(params: {
  accountKey: string;
  rememberMe?: boolean;
  firebaseUid?: string;
  email?: string;
  displayName?: string;
}): Promise<{
  token: string;
  session: { sub: string; role: 'TRADER' | 'ADMIN'; displayName: string };
  member?: VipMember;
}> {
  const data = await apiFetch<{
    token: string;
    session: { sub: string; role: 'TRADER' | 'ADMIN'; displayName: string };
    member?: VipMember;
    offlineSecurityEnvelope?: {
      mode: 'GLOBAL' | 'USER' | 'NONE';
      globalPinLocked: boolean;
      pinRequired: boolean;
      userPinEnabled: boolean;
      policyVersion: number;
      offlinePinVerifier: OfflinePinVerifier | null;
      rememberMe: boolean;
      expiresAt: string | null;
    };
  }>('/api/auth/direct-unlock', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  sessionToken = data.token;
  if (data.offlineSecurityEnvelope) {
    saveOfflineSecurityEnvelope({
      ...data.offlineSecurityEnvelope,
      traderId: data.session.sub,
      displayName: data.session.displayName,
      role: data.session.role,
      member: data.member,
    });
  }
  return data;
}

export interface RestoreSessionResult {
  authenticated: boolean;
  offline?: boolean;
  reason?: string;
  securityRevoked?: boolean;
  token?: string;
  session?: { sub: string; role: 'TRADER' | 'ADMIN'; displayName: string };
  member?: VipMember;
  ahUid?: string;
  maskedEmail?: string;
  appAccessPasswordEnabled?: boolean;
  requiresAppAccessPassword?: boolean;
  securityPolicy?: PreAuthPinPolicy;
}

export async function restoreSession(): Promise<RestoreSessionResult> {
  if (inflightRestorePromise) {
    return inflightRestorePromise;
  }

  const resolveOfflineRestoreSession = (): RestoreSessionResult => {
    const remembered = canRememberUnlockOffline();
    if (remembered.allowed && remembered.envelope) {
      return {
        authenticated: true,
        offline: true,
        session: {
          sub: remembered.envelope.traderId,
          role: remembered.envelope.role,
          displayName: remembered.envelope.displayName,
        },
        member: remembered.envelope.member,
      };
    }
    const direct = canDirectUnlockOffline();
    if (direct.allowed && direct.envelope) {
      return {
        authenticated: true,
        offline: true,
        session: {
          sub: direct.envelope.traderId,
          role: direct.envelope.role,
          displayName: direct.envelope.displayName,
        },
        member: direct.envelope.member,
      };
    }
    const env = loadOfflineSecurityEnvelope();
    if (env && env.traderId) {
      return {
        authenticated: true,
        offline: true,
        requiresAppAccessPassword: true,
        appAccessPasswordEnabled: true,
        session: {
          sub: env.traderId,
          role: env.role,
          displayName: env.displayName,
        },
        member: env.member,
      };
    }
    return { authenticated: false, offline: true };
  };

  const runRestore = async (): Promise<RestoreSessionResult> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return resolveOfflineRestoreSession();
    }

    try {
      const res = await fetch(resolveApiUrl('/api/auth/restore'), {
        method: 'POST',
        credentials: getFetchCredentialsMode(),
        cache: 'no-store',
        signal: AbortSignal.timeout(12_000),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Requested-With': 'AH-Trading-Client',
        },
        body: JSON.stringify({ accountKey: getOrCreateTraderAccountKey() }),
      });
      const data = (await res.json().catch(() => ({}))) as RestoreSessionResult & {
        offlineSecurityEnvelope?: {
          mode: 'GLOBAL' | 'USER' | 'NONE';
          globalPinLocked: boolean;
          pinRequired: boolean;
          userPinEnabled: boolean;
          policyVersion: number;
          offlinePinVerifier: OfflinePinVerifier | null;
          rememberMe: boolean;
          expiresAt: string | null;
        };
      };
      if (res.status >= 500) {
        return resolveOfflineRestoreSession();
      }
      if (!res.ok) {
        return {
          authenticated: false,
          reason: data?.reason,
          securityRevoked: Boolean(data?.securityRevoked),
        };
      }
      if (data?.authenticated && data.token && data.session) {
        sessionToken = data.token;
        if (data.offlineSecurityEnvelope) {
          saveOfflineSecurityEnvelope({
            ...data.offlineSecurityEnvelope,
            traderId: data.session.sub,
            displayName: data.session.displayName,
            role: data.session.role,
            member: data.member,
          });
        } else {
          saveOfflineSecurityEnvelope({
            traderId: data.session.sub,
            displayName: data.session.displayName,
            role: data.session.role,
            member: data.member,
            rememberMe: true,
            expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          });
        }
        return data;
      }
      if (data?.securityPolicy) {
        const version = Number(data.securityPolicy.globalPolicyVersion ?? data.securityPolicy.policyVersion ?? 1);
        applyGlobalPolicySyncOffline({
          globalPinEnabled: Boolean(data.securityPolicy.globalPinEnabled),
          version,
        });
      }
      return {
        authenticated: false,
        reason: data?.reason,
        securityRevoked: Boolean(data?.securityRevoked),
      };
    } catch {
      return resolveOfflineRestoreSession();
    }
  };

  inflightRestorePromise = runRestore().finally(() => {
    inflightRestorePromise = null;
  });
  return inflightRestorePromise;
}

export async function logoutSession(revokeAll = false): Promise<void> {
  const token = sessionToken;
  clearOfflineRememberMe();
  try {
    await fetch(resolveApiUrl('/api/auth/logout'), {
      method: 'POST',
      credentials: getFetchCredentialsMode(),
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'AH-Trading-Client',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ revokeAll }),
    });
  } catch {
    // Clear client memory token even if offline
  } finally {
    sessionToken = null;
  }
}
