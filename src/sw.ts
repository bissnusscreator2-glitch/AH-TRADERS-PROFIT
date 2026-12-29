/* AH TRADING Service Worker — Offline Shell + Background OS Web Push & Call Notifications */

interface SwClientLike {
  id: string;
  url: string;
  focus?: () => Promise<SwClientLike>;
  navigate?: (url: string) => Promise<SwClientLike | null>;
  postMessage?: (message: unknown) => void;
}

interface SwPushEvent {
  data?: {
    json(): Record<string, unknown>;
    text(): string;
  } | null;
  waitUntil(promise: Promise<unknown>): void;
}

interface SwNotificationClickEvent {
  action?: string;
  notification: {
    data?: Record<string, unknown>;
    close(): void;
  };
  waitUntil(promise: Promise<unknown>): void;
}

interface SwGlobalScope {
  __WB_MANIFEST?: Array<{ url: string; revision?: string | null } | string>;
  location: Location;
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(opts?: { type?: string; includeUncontrolled?: boolean }): Promise<SwClientLike[]>;
    openWindow(url: string): Promise<SwClientLike | null>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, listener: (event: any) => void): void;
}

declare const self: SwGlobalScope;
const PRECACHE_NAME = 'ah-trading-precache-v1';

const wbManifest = self.__WB_MANIFEST || [];

self.addEventListener('install', (event: { waitUntil(p: Promise<unknown>): void }) => {
  event.waitUntil(
    caches.open(PRECACHE_NAME).then(async (cache) => {
      const urls = wbManifest
        .map((entry) => (typeof entry === 'string' ? entry : entry.url))
        .filter((u) => typeof u === 'string' && u.length > 0 && !u.startsWith('/api') && !u.startsWith('/admin'));
      for (const u of urls) {
        try {
          await cache.add(u);
        } catch {
          // Skip transient precache item failures
        }
      }
      await self.skipWaiting();
    })
  );
});

self.addEventListener('activate', (event: { waitUntil(p: Promise<unknown>): void }) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== PRECACHE_NAME && (k.startsWith('ah-trading-precache') || k.includes('workbox')))
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event: { data?: { type?: string } }) => {
  if (event?.data?.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

self.addEventListener('push', (event: SwPushEvent) => {
  let payload: Record<string, unknown> = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data?.text() || 'New AH TRADING notification' };
  }

  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'AH TRADING';
  const body = typeof payload.body === 'string' ? payload.body : '';
  const category = typeof payload.category === 'string' ? payload.category : 'messages';
  const tag = typeof payload.tag === 'string' ? payload.tag : `ah-${category}-${Date.now()}`;
  const icon = typeof payload.icon === 'string' ? payload.icon : '/pwa-192x192.png';
  const badge = typeof payload.badge === 'string' ? payload.badge : '/pwa-192x192.png';
  const url = typeof payload.url === 'string' && payload.url ? payload.url : '/';
  const isCall = category === 'calls' || Boolean(payload.callId);

  const options: NotificationOptions & {
    renotify?: boolean;
    vibrate?: number[];
    actions?: Array<{ action: string; title: string }>;
  } = {
    body,
    icon,
    badge,
    tag,
    renotify: true,
    silent: false,
    requireInteraction: isCall || Boolean(payload.requireInteraction),
    vibrate: Array.isArray(payload.vibrate)
      ? (payload.vibrate as number[])
      : isCall
      ? [320, 140, 320, 140, 320]
      : [180, 70, 180],
    data: {
      url,
      category,
      callId: payload.callId,
      callerId: payload.callerId,
      callerName: payload.callerName,
      callMode: payload.callMode,
      declineToken: payload.declineToken,
    },
    ...(isCall && payload.actions !== undefined
      ? { actions: payload.actions as Array<{ action: string; title: string }> }
      : isCall
      ? {
          actions: [
            { action: 'accept', title: 'Answer' },
            { action: 'decline', title: 'Decline' },
          ],
        }
      : {}),
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event: SwNotificationClickEvent) => {
  event.notification.close();
  const data = event.notification.data || {};
  const action = event.action || '';
  const callId = typeof data.callId === 'string' ? data.callId : '';
  const callMode = data.callMode === 'VIDEO' ? 'VIDEO' : 'VOICE';
  const callerId = typeof data.callerId === 'string' ? data.callerId : '';
  const callerName = typeof data.callerName === 'string' ? data.callerName : '';
  const declineToken = typeof data.declineToken === 'string' ? data.declineToken : '';
  const baseUrl = typeof data.url === 'string' && data.url ? data.url : '/';

  let targetPath = baseUrl;
  if (callId) {
    const sep = targetPath.includes('?') ? '&' : '?';
    targetPath = `${targetPath}${sep}callId=${encodeURIComponent(callId)}&callMode=${encodeURIComponent(callMode)}${
      action ? `&callAction=${encodeURIComponent(action)}` : '&callAction=accept'
    }`;
  }

  event.waitUntil(
    (async () => {
      if (action === 'decline' && callId) {
        if (declineToken) {
          try {
            await fetch('/api/direct-call/decline-push', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callId, declineToken }),
            });
          } catch {
            // ignore network errors on background decline
          }
        }
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) {
          if (client.url.includes(self.location.origin)) {
            client.postMessage?.({
              type: 'AH_PUSH_CLICK',
              action: 'decline',
              callId,
              callMode,
              callerId,
              callerName,
              url: targetPath,
            });
          }
        }
        return;
      }

      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && typeof client.focus === 'function') {
          await client.focus();
          client.postMessage?.({
            type: 'AH_PUSH_CLICK',
            action: action || 'accept',
            callId,
            callMode,
            callerId,
            callerName,
            url: targetPath,
          });
          return;
        }
      }
      await self.clients.openWindow(targetPath);
    })()
  );
});
