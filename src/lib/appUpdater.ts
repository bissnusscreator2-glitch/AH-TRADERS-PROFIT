import { registerSW } from 'virtual:pwa-register';

export interface AppUpdateState {
  updateAvailable: boolean;
  versionLabel: string | null;
  deferredDuringCall: boolean;
  isUpdating: boolean;
}

type Listener = (state: AppUpdateState) => void;

const listeners = new Set<Listener>();
let initialized = false;
let swRegistration: ServiceWorkerRegistration | null = null;
let applySwUpdateFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let baselineVersionSignature: string | null = null;
let versionPollTimer: number | null = null;

let currentState: AppUpdateState = {
  updateAvailable: false,
  versionLabel: null,
  deferredDuringCall: false,
  isUpdating: false,
};

function notifyListeners() {
  const snapshot = { ...currentState };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber error
    }
  }
}

export function isSafeToReloadApp(): boolean {
  if (typeof window === 'undefined') return true;
  return window.__ahActiveCall !== true;
}

async function fetchServerVersionSignature(): Promise<{ signature: string; label: string } | null> {
  try {
    const res = await fetch(`/api/version?t=${Date.now()}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      version?: string;
      buildId?: string;
      startedAt?: string;
    };
    if (!data?.ok) return null;
    const ver = String(data.version || '1.0.0');
    const build = String(data.buildId || data.startedAt || ver);
    return {
      signature: `${ver}:${build}`,
      label: data.buildId ? `${ver} (${String(data.buildId).slice(0, 8)})` : ver,
    };
  } catch {
    return null;
  }
}

async function checkVersionAndSwUpdate() {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  try {
    await swRegistration?.update().catch(() => undefined);
  } catch {
    // Ignore SW update check failure
  }
  const fetched = await fetchServerVersionSignature();
  if (!fetched) return;
  if (!baselineVersionSignature) {
    baselineVersionSignature = fetched.signature;
    return;
  }
  if (fetched.signature !== baselineVersionSignature) {
    currentState = {
      ...currentState,
      updateAvailable: true,
      versionLabel: fetched.label,
      deferredDuringCall: !isSafeToReloadApp(),
    };
    notifyListeners();
  }
}

export function subscribeAppUpdates(listener: Listener): () => void {
  listeners.add(listener);
  listener({ ...currentState });
  return () => {
    listeners.delete(listener);
  };
}

export async function applyAppUpdateNow(): Promise<boolean> {
  if (!isSafeToReloadApp()) {
    currentState = {
      ...currentState,
      deferredDuringCall: true,
    };
    notifyListeners();
    return false;
  }
  currentState = {
    ...currentState,
    isUpdating: true,
    deferredDuringCall: false,
  };
  notifyListeners();

  try {
    if (applySwUpdateFn) {
      await applySwUpdateFn(true);
    }
  } catch {
    // Fall through to controlled reload
  }

  try {
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.includes('workbox') || k.includes('precache') || k.includes('ah-'))
          .map((k) => window.caches.delete(k).catch(() => false))
      );
    }
  } catch {
    // Non-fatal cache cleanup
  }

  window.location.reload();
  return true;
}

export function dismissAppUpdateNotice(): void {
  currentState = {
    ...currentState,
    updateAvailable: false,
    deferredDuringCall: false,
  };
  notifyListeners();
}

export function initAppUpdater(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  try {
    const updateSw = registerSW({
      immediate: true,
      onNeedRefresh() {
        currentState = {
          ...currentState,
          updateAvailable: true,
          deferredDuringCall: !isSafeToReloadApp(),
        };
        notifyListeners();
      },
      onRegisteredSW(_swUrl, reg) {
        if (reg) {
          swRegistration = reg;
        }
      },
      onRegisterError() {
        // Fallback polling via /api/version handles updates when SW is skipped
      },
    });
    applySwUpdateFn = updateSw;
  } catch {
    // Safe fallback if virtual:pwa-register is unavailable
  }

  void checkVersionAndSwUpdate();

  versionPollTimer = window.setInterval(() => {
    void checkVersionAndSwUpdate();
  }, 60_000);

  const onVisibleOrOnline = () => {
    if (document.visibilityState === 'visible') {
      void checkVersionAndSwUpdate();
    }
  };
  document.addEventListener('visibilitychange', onVisibleOrOnline);
  window.addEventListener('online', () => {
    void checkVersionAndSwUpdate();
  });

  // Expose timer cleanup cleanly only on unload
  window.addEventListener('beforeunload', () => {
    if (versionPollTimer !== null) {
      window.clearInterval(versionPollTimer);
      versionPollTimer = null;
    }
  });
}
