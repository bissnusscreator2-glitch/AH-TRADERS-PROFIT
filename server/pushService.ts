import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';
import type { Express } from 'express';
import { requireSession, type AuthedRequest } from './auth.ts';

export type PushNotificationCategory = 'calls' | 'messages' | 'trades' | 'admin';

export type RingtoneId =
  | 'classic_phone'
  | 'digital_ring'
  | 'modern_pulse'
  | 'premium_bell'
  | 'soft_melody';

export interface TraderPushPreferences {
  callRingtoneId: RingtoneId;
  messageToneId: RingtoneId;
  volume: number;
  muted: boolean;
  categories: Record<PushNotificationCategory, boolean>;
  updatedAt: string;
}

interface StoredPushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  expirationTime?: number | null;
  userAgent?: string;
  createdAt: string;
  updatedAt: string;
}

interface TraderPushRecord {
  traderId: string;
  preferences: TraderPushPreferences;
  subscriptions: StoredPushSubscription[];
}

interface PersistedPushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
  createdAt: string;
}

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const PUSH_CONFIG_PATH = path.join(DATA_DIR, 'push_config.json');
const PUSH_SUBS_PATH = path.join(DATA_DIR, 'push_subscriptions.json');

const VALID_RINGTONES = new Set<RingtoneId>([
  'classic_phone',
  'digital_ring',
  'modern_pulse',
  'premium_bell',
  'soft_melody',
]);

function defaultPreferences(): TraderPushPreferences {
  return {
    callRingtoneId: 'premium_bell',
    messageToneId: 'soft_melody',
    volume: 0.8,
    muted: false,
    categories: {
      calls: true,
      messages: true,
      trades: true,
      admin: true,
    },
    updatedAt: new Date().toISOString(),
  };
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function sanitizeRingtone(raw: unknown, fallback: RingtoneId): RingtoneId {
  const s = typeof raw === 'string' ? raw : '';
  return VALID_RINGTONES.has(s as RingtoneId) ? (s as RingtoneId) : fallback;
}

let vapidConfig: PersistedPushConfig | null = null;
let webPushReady = false;

function initVapid(): PersistedPushConfig {
  if (vapidConfig && webPushReady) return vapidConfig;
  ensureDir();

  const envPub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const envSubj = String(process.env.VAPID_SUBJECT || '').trim() || 'mailto:support@ahtrading.app';

  if (envPub && envPriv) {
    vapidConfig = {
      publicKey: envPub,
      privateKey: envPriv,
      subject: envSubj,
      createdAt: new Date().toISOString(),
    };
  } else if (fs.existsSync(PUSH_CONFIG_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(PUSH_CONFIG_PATH, 'utf8')) as Partial<PersistedPushConfig>;
      if (parsed.publicKey && parsed.privateKey) {
        vapidConfig = {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject: parsed.subject || envSubj,
          createdAt: parsed.createdAt || new Date().toISOString(),
        };
      }
    } catch {
      // fall through to regenerate
    }
  }

  if (!vapidConfig) {
    const keys = webpush.generateVAPIDKeys();
    vapidConfig = {
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      subject: envSubj,
      createdAt: new Date().toISOString(),
    };
    try {
      fs.writeFileSync(PUSH_CONFIG_PATH, JSON.stringify(vapidConfig, null, 2), { mode: 0o600 });
    } catch {
      // ignore write warning
    }
  }

  webpush.setVapidDetails(vapidConfig.subject, vapidConfig.publicKey, vapidConfig.privateKey);
  webPushReady = true;
  return vapidConfig;
}

const traderPushMap = new Map<string, TraderPushRecord>();
let storeLoaded = false;

function loadStore() {
  if (storeLoaded) return;
  storeLoaded = true;
  ensureDir();
  if (!fs.existsSync(PUSH_SUBS_PATH)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(PUSH_SUBS_PATH, 'utf8')) as {
      traders?: Record<string, TraderPushRecord>;
    };
    if (raw?.traders && typeof raw.traders === 'object') {
      for (const [id, rec] of Object.entries(raw.traders)) {
        if (rec && typeof rec === 'object') {
          traderPushMap.set(id, {
            traderId: id,
            preferences: {
              ...defaultPreferences(),
              ...(rec.preferences || {}),
              categories: {
                calls: rec.preferences?.categories?.calls !== false,
                messages: rec.preferences?.categories?.messages !== false,
                trades: rec.preferences?.categories?.trades !== false,
                admin: rec.preferences?.categories?.admin !== false,
              },
            },
            subscriptions: Array.isArray(rec.subscriptions) ? rec.subscriptions : [],
          });
        }
      }
    }
  } catch {
    // start clean on parse error
  }
}

function saveStore() {
  ensureDir();
  const traders: Record<string, TraderPushRecord> = {};
  for (const [id, rec] of traderPushMap.entries()) {
    traders[id] = rec;
  }
  try {
    const tmp = `${PUSH_SUBS_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ traders }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, PUSH_SUBS_PATH);
  } catch {
    // ignore disk failure
  }
}

function ensureTraderRecord(traderId: string): TraderPushRecord {
  loadStore();
  let rec = traderPushMap.get(traderId);
  if (!rec) {
    rec = {
      traderId,
      preferences: defaultPreferences(),
      subscriptions: [],
    };
    traderPushMap.set(traderId, rec);
  }
  return rec;
}

export function getPublicVapidKey(): string {
  return initVapid().publicKey;
}

export function getTraderPushPreferences(traderId: string): TraderPushPreferences {
  return { ...ensureTraderRecord(traderId).preferences };
}

export function updateTraderPushPreferences(
  traderId: string,
  patch: Partial<TraderPushPreferences>
): TraderPushPreferences {
  const rec = ensureTraderRecord(traderId);
  const prev = rec.preferences;
  rec.preferences = {
    callRingtoneId: sanitizeRingtone(patch.callRingtoneId, prev.callRingtoneId),
    messageToneId: sanitizeRingtone(patch.messageToneId, prev.messageToneId),
    volume:
      typeof patch.volume === 'number' && Number.isFinite(patch.volume)
        ? Math.max(0, Math.min(1, patch.volume))
        : prev.volume,
    muted: typeof patch.muted === 'boolean' ? patch.muted : prev.muted,
    categories: {
      calls: patch.categories?.calls ?? prev.categories.calls,
      messages: patch.categories?.messages ?? prev.categories.messages,
      trades: patch.categories?.trades ?? prev.categories.trades,
      admin: patch.categories?.admin ?? prev.categories.admin,
    },
    updatedAt: new Date().toISOString(),
  };
  saveStore();
  return { ...rec.preferences };
}

export interface PushPayloadInput {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  icon?: string;
  requireInteraction?: boolean;
  vibrate?: number[];
  callId?: string;
  callerId?: string;
  callerName?: string;
  callMode?: 'VOICE' | 'VIDEO';
  declineToken?: string;
  actions?: Array<{ action: string; title: string }>;
}

export function getPushSubscriptionCount(traderId: string): number {
  if (!traderId) return 0;
  loadStore();
  return traderPushMap.get(traderId)?.subscriptions.length || 0;
}

export async function sendPushToTrader(
  traderId: string,
  category: PushNotificationCategory,
  payload: PushPayloadInput
): Promise<{ sent: number; failed: number }> {
  if (!traderId) return { sent: 0, failed: 0 };
  const rec = ensureTraderRecord(traderId);
  if (rec.preferences.categories[category] === false) {
    return { sent: 0, failed: 0 };
  }
  if (rec.subscriptions.length === 0) {
    return { sent: 0, failed: 0 };
  }

  initVapid();
  const bodyJson = JSON.stringify({
    title: String(payload.title || 'AH TRADING').slice(0, 120),
    body: String(payload.body || '').slice(0, 300),
    tag: payload.tag || `ah-${category}-${Date.now()}`,
    url: payload.url || '/',
    icon: payload.icon || '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    category,
    requireInteraction: Boolean(payload.requireInteraction ?? category === 'calls'),
    vibrate: payload.vibrate || (category === 'calls' ? [300, 150, 300, 150, 300] : [160, 70, 160]),
    callId: payload.callId,
    callerId: payload.callerId,
    callerName: payload.callerName,
    callMode: payload.callMode,
    declineToken: payload.declineToken,
    actions: payload.actions,
  });

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = new Set<string>();

  await Promise.all(
    rec.subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.keys.p256dh,
              auth: sub.keys.auth,
            },
          },
          bodyJson,
          {
            TTL: category === 'calls' ? 65 : 3600,
            urgency: category === 'calls' ? 'high' : 'normal',
          }
        );
        sent += 1;
      } catch (err: unknown) {
        failed += 1;
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        const bodyMsg =
          typeof err === 'object' && err !== null && 'body' in err
            ? String((err as { body?: unknown }).body || '').slice(0, 140)
            : '';
        console.warn(`[Push] sendNotification failed trader=${traderId} category=${category} status=${statusCode} ${bodyMsg}`);
        if (statusCode === 404 || statusCode === 410 || statusCode === 403 || statusCode === 401) {
          expiredEndpoints.add(sub.endpoint);
        }
      }
    })
  );

  if (expiredEndpoints.size > 0) {
    rec.subscriptions = rec.subscriptions.filter((s) => !expiredEndpoints.has(s.endpoint));
    saveStore();
  }

  return { sent, failed };
}

export async function sendPushToAllSubscribed(
  category: PushNotificationCategory,
  payload: PushPayloadInput
): Promise<{ sent: number; failed: number }> {
  loadStore();
  let totalSent = 0;
  let totalFailed = 0;
  const traderIds = Array.from(traderPushMap.keys());
  for (const tid of traderIds) {
    const res = await sendPushToTrader(tid, category, payload);
    totalSent += res.sent;
    totalFailed += res.failed;
  }
  return { sent: totalSent, failed: totalFailed };
}

export function registerPushRoutes(app: Express): void {
  initVapid();
  loadStore();

  // Strictly public key only — NEVER return VAPID private key
  app.get('/api/push/vapid-public-key', (_req, res) => {
    const publicKey = getPublicVapidKey();
    res.json({ ok: true, publicKey });
  });

  app.get('/api/push/preferences', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const rec = ensureTraderRecord(traderId);
    res.json({
      ok: true,
      preferences: rec.preferences,
      subscriptionCount: rec.subscriptions.length,
    });
  });

  app.patch('/api/push/preferences', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updated = updateTraderPushPreferences(traderId, {
      ...(body.callRingtoneId ? { callRingtoneId: body.callRingtoneId } : {}),
      ...(body.messageToneId ? { messageToneId: body.messageToneId } : {}),
      ...(typeof body.volume === 'number' ? { volume: body.volume } : {}),
      ...(typeof body.muted === 'boolean' ? { muted: body.muted } : {}),
      ...(body.categories && typeof body.categories === 'object' ? { categories: body.categories } : {}),
    });
    res.json({ ok: true, preferences: updated });
  });

  app.post('/api/push/subscribe', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const sub = req.body?.subscription;
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint.trim() : '';
    const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
    const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth.trim() : '';

    if (!endpoint || !p256dh || !auth || !endpoint.startsWith('https://')) {
      res.status(400).json({ error: 'Valid HTTPS push subscription endpoint and keys are required.' });
      return;
    }

    const rec = ensureTraderRecord(traderId);
    const now = new Date().toISOString();
    const existingIdx = rec.subscriptions.findIndex((s) => s.endpoint === endpoint);
    const nextEntry: StoredPushSubscription = {
      endpoint,
      keys: { p256dh, auth },
      expirationTime: typeof sub.expirationTime === 'number' ? sub.expirationTime : null,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
      createdAt: existingIdx >= 0 ? rec.subscriptions[existingIdx].createdAt : now,
      updatedAt: now,
    };
    if (existingIdx >= 0) {
      rec.subscriptions[existingIdx] = nextEntry;
    } else {
      rec.subscriptions.push(nextEntry);
      if (rec.subscriptions.length > 8) {
        rec.subscriptions = rec.subscriptions.slice(-8);
      }
    }

    if (req.body?.preferences && typeof req.body.preferences === 'object') {
      updateTraderPushPreferences(traderId, req.body.preferences);
    } else {
      saveStore();
    }

    res.json({
      ok: true,
      subscriptionCount: rec.subscriptions.length,
      preferences: rec.preferences,
    });
  });

  app.post('/api/push/unsubscribe', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
    const rec = ensureTraderRecord(traderId);
    if (endpoint) {
      rec.subscriptions = rec.subscriptions.filter((s) => s.endpoint !== endpoint);
    } else {
      rec.subscriptions = [];
    }
    saveStore();
    res.json({ ok: true, subscriptionCount: rec.subscriptions.length });
  });

  app.post('/api/push/test', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const result = await sendPushToTrader(traderId, 'admin', {
      title: 'AH TRADING Background Push Active',
      body: 'Your device is subscribed for real-time incoming call, chat, trade & admin alerts.',
      tag: `ah-test-${Date.now()}`,
      url: '/?tab=notifications',
    });
    res.json({
      ok: true,
      sent: result.sent,
      failed: result.failed,
      message:
        result.sent > 0
          ? `Delivered test push to ${result.sent} registered device(s).`
          : 'No active push subscription registered for this account yet. Click Enable Background Push first.',
    });
  });
}
