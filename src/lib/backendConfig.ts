// Centralized canonical backend URL & WebSocket endpoint resolver for unified Desktop + Mobile deployments.

const LS_OVERRIDE_KEY = 'ah_backend_base_url_override_v1';

function normalizeBaseUrl(raw?: string | null): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  return val.replace(/\/+$/, '');
}

export function getEnvApiBaseUrl(): string {
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
    return normalizeBaseUrl(env?.VITE_API_BASE_URL || '');
  } catch {
    return '';
  }
}

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const override = normalizeBaseUrl(window.localStorage.getItem(LS_OVERRIDE_KEY));
      if (override && /^https?:\/\//i.test(override)) {
        return override;
      }
    } catch {
      // Ignore storage errors
    }
  }
  return getEnvApiBaseUrl();
}

export function isCrossOriginBackend(): boolean {
  const base = getApiBaseUrl();
  if (!base || typeof window === 'undefined') return false;
  try {
    const parsed = new URL(base, window.location.origin);
    return parsed.origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function getFetchCredentialsMode(): RequestCredentials {
  return isCrossOriginBackend() ? 'include' : 'same-origin';
}

export function resolveApiUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return pathOrUrl;
  if (/^https?:\/\//i.test(pathOrUrl) || /^blob:/i.test(pathOrUrl) || /^data:/i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  const base = getApiBaseUrl();
  if (!base) return normalizedPath;
  return `${base}${normalizedPath}`;
}

export function resolveWsUrl(token?: string | null): string {
  const base = getApiBaseUrl();
  let wsBase = '';
  if (base) {
    try {
      const parsed = new URL(base);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      wsBase = `${wsProto}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
      wsBase = '';
    }
  }
  if (!wsBase && typeof window !== 'undefined') {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    wsBase = `${wsProto}//${window.location.host}`;
  }
  const query = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${wsBase}/ws${query}`;
}

export function setRuntimeBackendOverride(url: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const norm = normalizeBaseUrl(url);
    if (!norm) {
      window.localStorage.removeItem(LS_OVERRIDE_KEY);
    } else {
      window.localStorage.setItem(LS_OVERRIDE_KEY, norm);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getBackendConnectionDescriptor(): {
  mode: 'SAME_ORIGIN' | 'CENTRALIZED_REMOTE';
  apiBaseUrl: string;
  wsUrlPreview: string;
  uiOrigin: string;
} {
  const apiBaseUrl = getApiBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
  const wsFull = resolveWsUrl();
  return {
    mode: isCrossOriginBackend() ? 'CENTRALIZED_REMOTE' : 'SAME_ORIGIN',
    apiBaseUrl,
    wsUrlPreview: wsFull,
    uiOrigin: typeof window !== 'undefined' ? window.location.origin : '',
  };
}
