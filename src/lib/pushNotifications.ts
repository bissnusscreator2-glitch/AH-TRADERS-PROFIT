import { apiFetch, getSessionToken } from './api';
import {
  loadRingtoneSettings,
  saveRingtoneSettings,
  type NotificationCategoryKey,
  type RingtoneId,
  type RingtoneSettings,
} from './ringtoneEngine';

export interface PushStatusState {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  serverSubscriptionCount?: number;
  endpoint: string | null;
  vapidConfigured: boolean;
  error: string | null;
}

function keysMatch(existing: ArrayBuffer | null | undefined, expected: Uint8Array): boolean {
  if (!existing) return false;
  const view = new Uint8Array(existing);
  if (view.length !== expected.length) return false;
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== expected[i]) return false;
  }
  return true;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function waitForActiveSwRegistration(timeoutMs = 7000): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    let existing = await navigator.serviceWorker.getRegistration();
    if (existing?.active) return existing;
    if (!existing) {
      // Explicit fallback registration if virtual:pwa-register hasn't completed yet
      try {
        existing = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      } catch {
        try {
          existing = await navigator.serviceWorker.register('/dev-sw.js?dev-sw', { scope: '/', type: 'module' });
        } catch {
          // fall through to ready wait
        }
      }
    }
    const ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    return ready || existing || null;
  } catch {
    return null;
  }
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function getPushStatusState(): Promise<PushStatusState> {
  if (!isWebPushSupported()) {
    return {
      supported: false,
      permission: 'unsupported',
      subscribed: false,
      endpoint: null,
      vapidConfigured: false,
      error: null,
    };
  }
  let subscribed = false;
  let endpoint: string | null = null;
  let vapidConfigured = false;
  let serverSubscriptionCount = 0;
  try {
    const reg = await waitForActiveSwRegistration(2000);
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      subscribed = true;
      endpoint = sub.endpoint;
    }
  } catch {
    // ignore SW read error
  }
  try {
    const keyRes = await fetch('/api/push/vapid-public-key', { cache: 'no-store' });
    if (keyRes.ok) {
      const data = (await keyRes.json()) as { publicKey?: string };
      vapidConfigured = Boolean(data?.publicKey);
    }
  } catch {
    // ignore network failure
  }
  if (getSessionToken()) {
    try {
      const prefRes = await apiFetch<{ subscriptionCount?: number }>('/api/push/preferences');
      serverSubscriptionCount = Number(prefRes?.subscriptionCount || 0);
      if (serverSubscriptionCount === 0) {
        subscribed = false;
      }
    } catch {
      // ignore offline
    }
  }
  return {
    supported: true,
    permission: Notification.permission,
    subscribed,
    serverSubscriptionCount,
    endpoint,
    vapidConfigured,
    error: null,
  };
}

export async function enableBackgroundWebPush(): Promise<PushStatusState> {
  if (!isWebPushSupported()) {
    return {
      supported: false,
      permission: 'unsupported',
      subscribed: false,
      endpoint: null,
      vapidConfigured: false,
      error: 'Web Push notifications are not supported in this browser.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return {
      supported: true,
      permission,
      subscribed: false,
      endpoint: null,
      vapidConfigured: true,
      error:
        permission === 'denied'
          ? 'Notifications blocked in browser settings. Enable Notifications for this site.'
          : 'Notification permission was dismissed.',
    };
  }

  const reg = await waitForActiveSwRegistration(6000);
  if (!reg) {
    return {
      supported: true,
      permission,
      subscribed: false,
      endpoint: null,
      vapidConfigured: false,
      error: 'Service worker not ready yet. Reload the app once and try again.',
    };
  }

  const keyRes = await fetch('/api/push/vapid-public-key');
  const keyData = (await keyRes.json()) as { ok?: boolean; publicKey?: string; error?: string };
  if (!keyRes.ok || !keyData.publicKey) {
    return {
      supported: true,
      permission,
      subscribed: false,
      endpoint: null,
      vapidConfigured: false,
      error: keyData.error || 'Push server VAPID public key is unavailable.',
    };
  }

  const expectedKey = urlBase64ToUint8Array(keyData.publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !keysMatch(sub.options?.applicationServerKey, expectedKey)) {
    // Stale subscription signed with a previous VAPID key — recreate cleanly
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  if (!sub) {
    try {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey as BufferSource,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to subscribe to push notifications.';
      return {
        supported: true,
        permission,
        subscribed: false,
        serverSubscriptionCount: 0,
        endpoint: null,
        vapidConfigured: true,
        error: msg,
      };
    }
  }

  let serverSubscriptionCount = 0;
  if (getSessionToken()) {
    try {
      const saveRes = await apiFetch<{ subscriptionCount?: number }>('/api/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          subscription: sub.toJSON(),
          preferences: loadRingtoneSettings(),
        }),
      });
      serverSubscriptionCount = Number(saveRes?.subscriptionCount || 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to register push subscription on server.';
      return {
        supported: true,
        permission,
        subscribed: false,
        serverSubscriptionCount: 0,
        endpoint: sub.endpoint,
        vapidConfigured: true,
        error: msg,
      };
    }
  }

  return {
    supported: true,
    permission,
    subscribed: true,
    serverSubscriptionCount,
    endpoint: sub.endpoint,
    vapidConfigured: true,
    error: null,
  };
}

export async function disableBackgroundWebPush(): Promise<PushStatusState> {
  if (!isWebPushSupported()) return getPushStatusState();
  try {
    const reg = await waitForActiveSwRegistration(2500);
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      const endpoint = sub.endpoint;
      await sub.unsubscribe().catch(() => false);
      if (getSessionToken()) {
        await apiFetch('/api/push/unsubscribe', {
          method: 'POST',
          body: JSON.stringify({ endpoint }),
        }).catch(() => undefined);
      }
    }
  } catch {
    // ignore
  }
  return getPushStatusState();
}

export async function syncPushPreferencesToServer(patch: Partial<RingtoneSettings>): Promise<RingtoneSettings> {
  const saved = saveRingtoneSettings(patch);
  if (getSessionToken()) {
    await apiFetch('/api/push/preferences', {
      method: 'PATCH',
      body: JSON.stringify({
        callRingtoneId: saved.callRingtoneId,
        messageToneId: saved.messageToneId,
        volume: saved.volume,
        muted: saved.muted,
        categories: saved.categories,
      }),
    }).catch(() => undefined);
  }
  return saved;
}

export async function hydratePushPreferencesFromServer(): Promise<RingtoneSettings> {
  const local = loadRingtoneSettings();
  if (!getSessionToken()) return local;
  try {
    const res = await apiFetch<{
      ok?: boolean;
      preferences?: {
        callRingtoneId?: RingtoneId;
        messageToneId?: RingtoneId;
        volume?: number;
        muted?: boolean;
        categories?: Partial<Record<NotificationCategoryKey, boolean>>;
      };
    }>('/api/push/preferences');
    if (res?.preferences) {
      return saveRingtoneSettings({
        ...(res.preferences.callRingtoneId ? { callRingtoneId: res.preferences.callRingtoneId } : {}),
        ...(res.preferences.messageToneId ? { messageToneId: res.preferences.messageToneId } : {}),
        ...(typeof res.preferences.volume === 'number' ? { volume: res.preferences.volume } : {}),
        ...(typeof res.preferences.muted === 'boolean' ? { muted: res.preferences.muted } : {}),
        ...(res.preferences.categories
          ? { categories: { ...local.categories, ...res.preferences.categories } }
          : {}),
      });
    }
  } catch {
    // keep local prefs offline
  }
  return local;
}

export async function sendTestPushNotification(): Promise<{ ok: boolean; sent: number; message?: string }> {
  return apiFetch<{ ok: boolean; sent: number; message?: string }>('/api/push/test', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}
