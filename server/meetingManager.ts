import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  GlobalMeetingState,
  MeetingAccessMode,
  MeetingConnectionStatus,
  MeetingHistoryRecord,
  MeetingHostChangeEntry,
  MeetingMicState,
  MeetingParticipant,
  MeetingSecurityMode,
  MeetingType,
  MeetingUserAccessResult,
  VipMember,
} from '../src/types/trading.ts';
import type { MeetingAdminConfigPublic } from '../src/types/admin.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const MEETING_STORE_PATH = path.join(DATA_DIR, 'meeting_store.json');

const PASSWORD_MAX_FAILS = 5;
const PASSWORD_LOCKOUT_MS = 60_000;
const MAX_ALLOWED_PARTICIPANTS = 50;

export function normalizeMeetingType(raw?: unknown): MeetingType {
  return String(raw || '').toUpperCase() === 'VIDEO' ? 'VIDEO' : 'VOICE';
}

interface MeetingParticipantInternal extends MeetingParticipant {
  joinedOrder: number;
}

interface ActiveMeetingInternal {
  meetingId: string;
  meetingType: MeetingType;
  title: string;
  locked: boolean;
  maxParticipants: number;
  createdByTraderId: string;
  createdByUid: string;
  createdByName: string;
  hostTraderId: string | null;
  hostUid: string | null;
  hostName: string | null;
  startedAt: string;
  participants: Map<string, MeetingParticipantInternal>;
  historyParticipants: Map<
    string,
    {
      traderId: string;
      ahUid: string;
      displayName: string;
      joinedAt: string;
      leftAt?: string;
    }
  >;
  peakParticipants: number;
  hostChanges: MeetingHostChangeEntry[];
  joinSeq: number;
}

interface PersistedMeetingConfig {
  enabled: boolean;
  title: string;
  accessMode: MeetingAccessMode;
  securityMode: MeetingSecurityMode;
  selectedAllowUids: string[];
  uidOverrides: Record<string, 'ALLOW' | 'LOCK'>;
  staffPasswordHash?: string;
  roomPasswordHash?: string;
  voiceEnabled: boolean;
  videoEnabled: boolean;
  privateEnabled: boolean;
  groupEnabled: boolean;
  allowFullScreen: boolean;
  allowUserCreate: boolean;
  maxParticipants: number;
  updatedAt: string;
  updatedBy?: string;
}

interface PersistedMeetingStore {
  config: PersistedMeetingConfig;
  history: MeetingHistoryRecord[];
}

export interface MeetingSlotsSummary {
  maxTotalSimultaneous: 2;
  activeTotalCount: number;
  VOICE: GlobalMeetingState;
  VIDEO: GlobalMeetingState;
}

export interface MeetingSfuStatus {
  mode: 'P2P_MESH' | 'SFU_LIVEKIT';
  sfuConfigured: boolean;
  sfuProvider: 'NONE' | 'LIVEKIT';
  turnConfigured: boolean;
  maxRecommendedMeshUsers: number;
  maxConfiguredParticipants: number;
  note: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function hashMeetingPassword(raw: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyMeetingPassword(raw: string, storedHash?: string): boolean {
  if (!raw || !storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const [, salt, hex] = parts;
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(raw, salt, 64);
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const DEFAULT_CONFIG: PersistedMeetingConfig = {
  enabled: true,
  title: 'AH TRADERS Global Room',
  accessMode: 'FREE_ALL',
  securityMode: 'ALL_USERS',
  selectedAllowUids: [],
  uidOverrides: {},
  voiceEnabled: true,
  videoEnabled: true,
  privateEnabled: true,
  groupEnabled: true,
  allowFullScreen: true,
  allowUserCreate: true,
  maxParticipants: MAX_ALLOWED_PARTICIPANTS,
  updatedAt: nowIso(),
};

let storeState: PersistedMeetingStore = {
  config: { ...DEFAULT_CONFIG },
  history: [],
};

// Atomic 2-slot active meeting lock: max 1 active VOICE + max 1 active VIDEO = max 2 simultaneous meetings.
const activeSlots: Record<MeetingType, ActiveMeetingInternal | null> = {
  VOICE: null,
  VIDEO: null,
};

const lastEndedAt: Record<MeetingType, string | null> = {
  VOICE: null,
  VIDEO: null,
};

// Brute-force protection for password-protected rooms
const passwordAttempts = new Map<string, { fails: number; lockedUntilMs: number }>();

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function loadMeetingStore(): void {
  try {
    if (!fs.existsSync(MEETING_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(MEETING_STORE_PATH, 'utf8')) as Partial<PersistedMeetingStore>;
    if (raw.config && typeof raw.config === 'object') {
      const maxP = Number(raw.config.maxParticipants);
      storeState.config = {
        ...DEFAULT_CONFIG,
        ...raw.config,
        maxParticipants:
          Number.isFinite(maxP) && maxP >= 2 && maxP <= MAX_ALLOWED_PARTICIPANTS
            ? Math.round(maxP)
            : MAX_ALLOWED_PARTICIPANTS,
        selectedAllowUids: Array.isArray(raw.config.selectedAllowUids)
          ? raw.config.selectedAllowUids.filter((x): x is string => typeof x === 'string')
          : [],
        uidOverrides:
          raw.config.uidOverrides && typeof raw.config.uidOverrides === 'object'
            ? raw.config.uidOverrides
            : {},
      };
    }
    if (Array.isArray(raw.history)) {
      storeState.history = raw.history.slice(0, 100);
    }
  } catch {
    // Start cleanly
  }
}

function scheduleMeetingStoreSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${MEETING_STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(storeState, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, MEETING_STORE_PATH);
    } catch {
      // Non-fatal
    }
  }, 150);
}

loadMeetingStore();

let loggedTurnWarning = false;

export interface MeetingIceConfigResponse {
  iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  turnConfigured: boolean;
  stunCount: number;
  relayCount: number;
  transportModes: string[];
  ephemeralAuth: boolean;
  expiresAt?: string;
}

export function getMeetingIceConfig(traderId?: string): MeetingIceConfigResponse {
  const customStunRaw = (process.env.STUN_URLS || process.env.STUN_URL || '').trim();
  const customStunUrls = customStunRaw
    ? customStunRaw
        .split(/[\s,;]+/)
        .map((u) => u.trim())
        .filter((u) => /^stuns?:/i.test(u))
    : [];

  const stunUrls = Array.from(
    new Set([
      ...customStunUrls,
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
      'stun:stun.cloudflare.com:3478',
    ])
  );

  const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = stunUrls.map(
    (urls) => ({ urls })
  );

  const turnUrlRaw = (process.env.TURN_URLS || process.env.TURN_URL || '').trim();
  const parsedTurnUrls = turnUrlRaw
    ? turnUrlRaw
        .split(/[\s,;]+/)
        .map((u) => u.trim())
        .filter((u) => /^turns?:/i.test(u))
    : [];

  const expandedTurnUrls: string[] = [];
  const transportSet = new Set<string>();
  for (const rawUrl of parsedTurnUrls) {
    expandedTurnUrls.push(rawUrl);
    if (/^turns:/i.test(rawUrl)) {
      transportSet.add('TLS');
    } else if (/transport=tcp/i.test(rawUrl)) {
      transportSet.add('TCP');
    } else if (/transport=udp/i.test(rawUrl)) {
      transportSet.add('UDP');
    } else {
      transportSet.add('UDP');
      // Provide TCP fallback for networks/firewalls that block outbound UDP
      const sep = rawUrl.includes('?') ? '&' : '?';
      expandedTurnUrls.push(`${rawUrl}${sep}transport=tcp`);
      transportSet.add('TCP');
    }
  }
  const uniqueTurnUrls = Array.from(new Set(expandedTurnUrls));

  const sharedSecret = (process.env.TURN_SHARED_SECRET || process.env.COTURN_SECRET || '').trim();
  const staticUser = (process.env.TURN_USERNAME || '').trim();
  const staticPass = (process.env.TURN_CREDENTIAL || process.env.TURN_PASSWORD || '').trim();

  let relayConfigured = false;
  let ephemeralAuth = false;
  let expiresAt: string | undefined;

  if (uniqueTurnUrls.length > 0) {
    if (sharedSecret) {
      const ttlRaw = Number(process.env.TURN_TTL_SEC || 3600);
      const ttlSec = Number.isFinite(ttlRaw) ? Math.min(86400, Math.max(300, Math.round(ttlRaw))) : 3600;
      const expiryUnix = Math.floor(Date.now() / 1000) + ttlSec;
      const cleanActor = (traderId || 'ah-trader').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'ah-trader';
      const username = `${expiryUnix}:${cleanActor}`;
      const credential = crypto.createHmac('sha1', sharedSecret).update(username).digest('base64');
      iceServers.push({
        urls: uniqueTurnUrls.length === 1 ? uniqueTurnUrls[0] : uniqueTurnUrls,
        username,
        credential,
      });
      relayConfigured = true;
      ephemeralAuth = true;
      expiresAt = new Date(expiryUnix * 1000).toISOString();
    } else if (staticUser && staticPass) {
      iceServers.push({
        urls: uniqueTurnUrls.length === 1 ? uniqueTurnUrls[0] : uniqueTurnUrls,
        username: staticUser,
        credential: staticPass,
      });
      relayConfigured = true;
    } else if (!staticUser && !staticPass) {
      // Allow anonymous TURN only if explicitly provided without creds, though production TURN requires auth
      iceServers.push({
        urls: uniqueTurnUrls.length === 1 ? uniqueTurnUrls[0] : uniqueTurnUrls,
      });
      relayConfigured = true;
    }
  }

  return {
    iceServers,
    turnConfigured: relayConfigured,
    stunCount: stunUrls.length,
    relayCount: relayConfigured ? uniqueTurnUrls.length : 0,
    transportModes: Array.from(transportSet),
    ephemeralAuth,
    ...(expiresAt ? { expiresAt } : {}),
  };
}

let cachedDynamicIce: {
  expiresAtMs: number;
  iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  transportModes: string[];
} | null = null;

export async function getDynamicMeetingIceConfig(traderId?: string): Promise<MeetingIceConfigResponse> {
  const base = getMeetingIceConfig(traderId);
  if (base.turnConfigured) {
    return base;
  }

  const now = Date.now();
  if (cachedDynamicIce && cachedDynamicIce.expiresAtMs > now + 60_000) {
    const combined = [...base.iceServers, ...cachedDynamicIce.iceServers];
    return {
      iceServers: combined,
      turnConfigured: cachedDynamicIce.iceServers.length > 0,
      stunCount: base.stunCount,
      relayCount: cachedDynamicIce.iceServers.length,
      transportModes: cachedDynamicIce.transportModes,
      ephemeralAuth: true,
      expiresAt: new Date(cachedDynamicIce.expiresAtMs).toISOString(),
    };
  }

  // Optional zero-config Cloudflare Calls TURN (server-side API key only, never exposed)
  const cfKeyId = (process.env.CLOUDFLARE_TURN_KEY_ID || '').trim();
  const cfToken = (process.env.CLOUDFLARE_TURN_API_TOKEN || '').trim();
  if (cfKeyId && cfToken) {
    try {
      const ttl = Math.min(86400, Math.max(300, Number(process.env.TURN_TTL_SEC || 3600)));
      const resp = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfKeyId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl }),
        }
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          iceServers?: Array<{ urls: string | string[]; username?: string; credential?: string }>;
        };
        const list = Array.isArray(data.iceServers)
          ? data.iceServers.filter((s) => {
              const u = Array.isArray(s.urls) ? s.urls.join(',') : String(s.urls || '');
              return /turns?:/i.test(u);
            })
          : [];
        if (list.length > 0) {
          cachedDynamicIce = {
            expiresAtMs: now + Math.min(ttl, 3600) * 1000,
            iceServers: list,
            transportModes: ['UDP', 'TCP', 'TLS'],
          };
          return {
            iceServers: [...base.iceServers, ...list],
            turnConfigured: true,
            stunCount: base.stunCount,
            relayCount: list.length,
            transportModes: ['UDP', 'TCP', 'TLS'],
            ephemeralAuth: true,
            expiresAt: new Date(cachedDynamicIce.expiresAtMs).toISOString(),
          };
        }
      }
    } catch {
      // Fall back cleanly to base STUN
    }
  }

  // Optional zero-config Metered TURN free tier (server-side API key only, never exposed)
  const meteredDomain = (process.env.METERED_APP_NAME || '').trim().replace(/[^a-zA-Z0-9.-]/g, '');
  const meteredKey = (process.env.METERED_API_KEY || '').trim();
  if (meteredDomain && meteredKey) {
    try {
      const host = meteredDomain.includes('.') ? meteredDomain : `${meteredDomain}.metered.live`;
      const resp = await fetch(
        `https://${host}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredKey)}`
      );
      if (resp.ok) {
        const raw = (await resp.json()) as Array<{ urls: string | string[]; username?: string; credential?: string }>;
        const list = Array.isArray(raw)
          ? raw.filter((s) => {
              const u = Array.isArray(s.urls) ? s.urls.join(',') : String(s.urls || '');
              return /turns?:/i.test(u);
            })
          : [];
        if (list.length > 0) {
          cachedDynamicIce = {
            expiresAtMs: now + 1800 * 1000,
            iceServers: list,
            transportModes: ['UDP', 'TCP', 'TLS'],
          };
          return {
            iceServers: [...base.iceServers, ...list],
            turnConfigured: true,
            stunCount: base.stunCount,
            relayCount: list.length,
            transportModes: ['UDP', 'TCP', 'TLS'],
            ephemeralAuth: true,
            expiresAt: new Date(cachedDynamicIce.expiresAtMs).toISOString(),
          };
        }
      }
    } catch {
      // Fall back cleanly to base STUN
    }
  }

  return base;
}

export function getMeetingSfuStatus(options?: { includeDiagnostics?: boolean }): MeetingSfuStatus {
  const includeDiagnostics = Boolean(options?.includeDiagnostics);
  const livekitUrl = process.env.LIVEKIT_URL?.trim();
  const livekitKey = process.env.LIVEKIT_API_KEY?.trim();
  const livekitSecret = process.env.LIVEKIT_API_SECRET?.trim();
  const sfuConfigured = Boolean(livekitUrl && livekitKey && livekitSecret);
  const turnConfigured = getMeetingIceConfig().turnConfigured;
  const maxConfiguredParticipants = storeState.config.maxParticipants || MAX_ALLOWED_PARTICIPANTS;

  if (!sfuConfigured && !turnConfigured && includeDiagnostics && !loggedTurnWarning) {
    loggedTurnWarning = true;
    try {
      // Lazy import avoids any circular initialization during module load
      void import('./adminCenterStore.ts')
        .then(({ pushDiagnosticLog }) => {
          pushDiagnosticLog(
            'WS',
            'WARN',
            'WebRTC cross-network relay not configured (STUN only)',
            'TURN relay and LiveKit SFU credentials are not set in server environment. Cross-network Wi-Fi ↔ 4G/5G calls may fail on strict NATs.',
            undefined,
            {
              title: 'WebRTC TURN / SFU Relay Not Configured',
              affectedSection: 'Live Voice & Video Calling',
              endpoint: '/api/meeting/ice-config',
              errorCategory: 'WEBRTC_RELAY_MISSING',
              whyHappened:
                'Neither TURN_URL nor LIVEKIT_* environment variables are configured on this server. Calling currently relies on public STUN servers only.',
              requiredFix:
                'Configure TURN_URL, TURN_USERNAME, and TURN_CREDENTIAL (or LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) in server environment secrets. Hidden from end users automatically.',
            }
          );
        })
        .catch(() => undefined);
    } catch {
      // Non-fatal
    }
  }

  if (sfuConfigured) {
    return {
      mode: 'SFU_LIVEKIT',
      sfuConfigured: true,
      sfuProvider: 'LIVEKIT',
      turnConfigured,
      maxRecommendedMeshUsers: 6,
      maxConfiguredParticipants,
      note: includeDiagnostics
        ? 'LiveKit SFU credentials detected in server environment.'
        : 'Voice and video calling ready.',
    };
  }
  return {
    mode: 'P2P_MESH',
    sfuConfigured: false,
    sfuProvider: 'NONE',
    turnConfigured,
    maxRecommendedMeshUsers: 6,
    maxConfiguredParticipants,
    note: includeDiagnostics
      ? turnConfigured
        ? 'Peer-to-peer WebRTC mesh active with TURN relay. For large 10–50 user video rooms, configure LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET.'
        : 'REAL-DEVICE CROSS-NETWORK WARNING: STUN only (no TURN / SFU relay configured). Set TURN_URL, TURN_USERNAME, TURN_CREDENTIAL or LIVEKIT_* in server secrets.'
      : 'Voice and video calling available.',
  };
}

export function getPublicMeetingConfig(): MeetingAdminConfigPublic {
  const cfg = storeState.config;
  return {
    enabled: cfg.enabled,
    title: cfg.title,
    accessMode: cfg.accessMode,
    securityMode: cfg.securityMode,
    selectedAllowUids: [...cfg.selectedAllowUids],
    uidOverrides: { ...cfg.uidOverrides },
    staffPasswordConfigured: Boolean(cfg.staffPasswordHash),
    roomPasswordConfigured: Boolean(cfg.roomPasswordHash),
    voiceEnabled: cfg.voiceEnabled,
    videoEnabled: cfg.videoEnabled,
    privateEnabled: cfg.privateEnabled,
    groupEnabled: cfg.groupEnabled,
    allowFullScreen: cfg.allowFullScreen,
    allowUserCreate: cfg.allowUserCreate,
    maxParticipants: cfg.maxParticipants,
    updatedAt: cfg.updatedAt,
    updatedBy: cfg.updatedBy,
  };
}

function serializeSlotState(slot: MeetingType): GlobalMeetingState {
  const cfg = storeState.config;
  const active = activeSlots[slot];
  const participants: MeetingParticipant[] = active
    ? Array.from(active.participants.values())
        .sort((a, b) => a.joinedOrder - b.joinedOrder)
        .map(({ joinedOrder: _jo, ...rest }) => ({ ...rest }))
    : [];
  const defaultTitle =
    slot === 'VIDEO'
      ? `${cfg.title} · Video`
      : `${cfg.title} · Voice`;
  const slotEnabled = cfg.enabled && (slot === 'VIDEO' ? cfg.videoEnabled : cfg.voiceEnabled);

  return {
    status: active ? (active.locked ? 'LOCKED' : 'LIVE') : 'OFFLINE',
    meetingType: slot,
    locked: Boolean(active?.locked),
    maxParticipants: active?.maxParticipants || cfg.maxParticipants,
    meetingId: active?.meetingId || null,
    title: active?.title || defaultTitle,
    enabled: slotEnabled,
    accessMode: cfg.accessMode,
    securityMode: cfg.securityMode,
    staffPasswordConfigured: Boolean(cfg.staffPasswordHash),
    roomPasswordConfigured: Boolean(cfg.roomPasswordHash),
    createdByTraderId: active?.createdByTraderId || null,
    createdByUid: active?.createdByUid || null,
    createdByName: active?.createdByName || null,
    hostTraderId: active?.hostTraderId || null,
    hostUid: active?.hostUid || null,
    hostName: active?.hostName || null,
    startedAt: active?.startedAt || null,
    endedAt: active ? null : lastEndedAt[slot],
    participants,
    totalActiveCount: participants.length,
    architectureSummary:
      slot === 'VIDEO'
        ? 'Atomic Video Call Slot (1 of max 2 simultaneous rooms) · Two-Way WebRTC Audio & Camera Video'
        : 'Atomic Voice Call Slot (1 of max 2 simultaneous rooms) · Two-Way WebRTC Voice Audio',
  };
}

export function getPublicMeetingState(slot?: MeetingType): GlobalMeetingState {
  if (slot) return serializeSlotState(normalizeMeetingType(slot));
  // Default backward-compatible view prefers VOICE if live, else VIDEO if live, else VOICE offline.
  if (activeSlots.VOICE) return serializeSlotState('VOICE');
  if (activeSlots.VIDEO) return serializeSlotState('VIDEO');
  return serializeSlotState('VOICE');
}

export function getMeetingSlotsSummary(): MeetingSlotsSummary {
  const voice = serializeSlotState('VOICE');
  const video = serializeSlotState('VIDEO');
  return {
    maxTotalSimultaneous: 2,
    activeTotalCount: (activeSlots.VOICE ? 1 : 0) + (activeSlots.VIDEO ? 1 : 0),
    VOICE: voice,
    VIDEO: video,
  };
}

export function listMeetingHistory(): MeetingHistoryRecord[] {
  return [...storeState.history];
}

export function findParticipantMeetingTypes(traderId: string): MeetingType[] {
  const result: MeetingType[] = [];
  if (activeSlots.VOICE?.participants.has(traderId)) result.push('VOICE');
  if (activeSlots.VIDEO?.participants.has(traderId)) result.push('VIDEO');
  return result;
}

export function evaluateMeetingUserAccess(params: {
  traderId: string;
  ahUid: string;
  isAdmin: boolean;
  vipMember?: VipMember | null;
  meetingType?: MeetingType;
}): MeetingUserAccessResult {
  const cfg = storeState.config;
  const slot = normalizeMeetingType(params.meetingType);
  const uidUpper = (params.ahUid || '').toUpperCase();
  const override = cfg.uidOverrides[uidUpper] || cfg.uidOverrides[params.traderId];
  const explicitlyLocked = override === 'LOCK';
  const complimentaryFree = override === 'ALLOW';
  const inSelected =
    cfg.selectedAllowUids.includes(uidUpper) || cfg.selectedAllowUids.includes(params.traderId);

  const requiresPassword =
    !params.isAdmin &&
    !complimentaryFree &&
    (cfg.securityMode === 'STAFF_ONLY' || cfg.securityMode === 'ROOM_PASSWORD');
  const passwordType: MeetingUserAccessResult['passwordType'] = !requiresPassword
    ? 'NONE'
    : cfg.securityMode === 'STAFF_ONLY'
    ? 'STAFF_PASSWORD'
    : 'ROOM_PASSWORD';

  if (params.isAdmin) {
    return {
      allowed: true,
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword: false,
      passwordType: 'NONE',
      complimentaryFree: true,
      explicitlyLocked: false,
    };
  }

  if (!cfg.enabled || cfg.accessMode === 'LOCKED_DISABLED') {
    return {
      allowed: false,
      reason: 'Meeting Room is currently disabled or locked by administration.',
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword,
      passwordType,
      complimentaryFree,
      explicitlyLocked,
    };
  }

  if (slot === 'VOICE' && !cfg.voiceEnabled) {
    return {
      allowed: false,
      reason: 'Voice meetings are currently disabled by administration.',
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword,
      passwordType,
      complimentaryFree,
      explicitlyLocked,
    };
  }

  if (slot === 'VIDEO' && !cfg.videoEnabled) {
    return {
      allowed: false,
      reason: 'Video meetings are currently disabled by administration.',
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword,
      passwordType,
      complimentaryFree,
      explicitlyLocked,
    };
  }

  if (explicitlyLocked) {
    return {
      allowed: false,
      reason: 'Your account UID has been restricted from joining the Meeting Room.',
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword,
      passwordType,
      complimentaryFree: false,
      explicitlyLocked: true,
    };
  }

  if (params.vipMember?.status === 'blocked') {
    return {
      allowed: false,
      reason: 'Your community account is blocked by administration.',
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword,
      passwordType,
      complimentaryFree: false,
      explicitlyLocked: true,
    };
  }

  if (complimentaryFree) {
    return {
      allowed: true,
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword: false,
      passwordType: 'NONE',
      complimentaryFree: true,
      explicitlyLocked: false,
    };
  }

  if (cfg.accessMode === 'SELECTED_USERS' && !inSelected) {
    return {
      allowed: false,
      reason: 'Meeting Room access is restricted to selected approved user UIDs.',
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword,
      passwordType,
      complimentaryFree: false,
      explicitlyLocked: false,
    };
  }

  if (cfg.accessMode === 'PAID_ONLY' && params.vipMember?.status !== 'active') {
    return {
      allowed: false,
      reason: 'Meeting Room requires an active Paid/VIP subscription or complimentary UID access.',
      accessMode: cfg.accessMode,
      securityMode: cfg.securityMode,
      requiresPassword,
      passwordType,
      complimentaryFree: false,
      explicitlyLocked: false,
    };
  }

  return {
    allowed: true,
    accessMode: cfg.accessMode,
    securityMode: cfg.securityMode,
    requiresPassword,
    passwordType,
    complimentaryFree: false,
    explicitlyLocked: false,
  };
}

function verifyJoinCredentials(
  access: MeetingUserAccessResult,
  password: string | undefined,
  rateKey: string
): { ok: boolean; statusCode: number; reason?: string } {
  if (!access.requiresPassword) return { ok: true, statusCode: 200 };

  const now = Date.now();
  const attempt = passwordAttempts.get(rateKey);
  if (attempt && attempt.lockedUntilMs > now) {
    const secsLeft = Math.ceil((attempt.lockedUntilMs - now) / 1000);
    return {
      ok: false,
      statusCode: 429,
      reason: `Too many failed meeting password attempts. Try again in ${secsLeft}s.`,
    };
  }

  const recordFail = (reason: string) => {
    const cur = passwordAttempts.get(rateKey);
    const nextFails = cur && cur.lockedUntilMs <= now ? cur.fails + 1 : 1;
    if (nextFails >= PASSWORD_MAX_FAILS) {
      passwordAttempts.set(rateKey, { fails: nextFails, lockedUntilMs: now + PASSWORD_LOCKOUT_MS });
      return {
        ok: false,
        statusCode: 429,
        reason: `Too many failed password attempts. Locked for ${PASSWORD_LOCKOUT_MS / 1000}s.`,
      };
    }
    passwordAttempts.set(rateKey, { fails: nextFails, lockedUntilMs: 0 });
    return { ok: false, statusCode: 403, reason };
  };

  const cfg = storeState.config;
  const clean = (password || '').trim();
  if (access.passwordType === 'STAFF_PASSWORD') {
    if (!cfg.staffPasswordHash) {
      return {
        ok: false,
        statusCode: 403,
        reason: 'Staff-only meeting password has not been configured by Super Admin yet.',
      };
    }
    if (!verifyMeetingPassword(clean, cfg.staffPasswordHash)) {
      return recordFail('Invalid Staff Meeting Password.');
    }
    passwordAttempts.delete(rateKey);
    return { ok: true, statusCode: 200 };
  }
  if (access.passwordType === 'ROOM_PASSWORD') {
    if (!cfg.roomPasswordHash) {
      return {
        ok: false,
        statusCode: 403,
        reason: 'Meeting Room password has not been configured by Super Admin yet.',
      };
    }
    if (!verifyMeetingPassword(clean, cfg.roomPasswordHash)) {
      return recordFail('Incorrect Meeting Room password.');
    }
    passwordAttempts.delete(rateKey);
    return { ok: true, statusCode: 200 };
  }
  return { ok: true, statusCode: 200 };
}

function promoteNextHostLocked(active: ActiveMeetingInternal, reason: string): void {
  const prevUid = active.hostUid || undefined;
  const prevName = active.hostName || undefined;
  const remaining = Array.from(active.participants.values()).sort(
    (a, b) => a.joinedOrder - b.joinedOrder
  );
  if (remaining.length === 0) {
    active.hostTraderId = null;
    active.hostUid = null;
    active.hostName = null;
    return;
  }
  const next = remaining[0];
  for (const p of remaining) {
    p.isHost = p.traderId === next.traderId;
  }
  active.hostTraderId = next.traderId;
  active.hostUid = next.ahUid;
  active.hostName = next.displayName;
  active.hostChanges.push({
    at: nowIso(),
    fromUid: prevUid,
    fromName: prevName,
    toUid: next.ahUid,
    toName: next.displayName,
    reason,
  });
}

function archiveAndClearSlot(
  slot: MeetingType,
  endedByUid: string,
  endedByName: string,
  endReason: string
): void {
  const active = activeSlots[slot];
  if (!active) return;
  const endedAt = nowIso();
  lastEndedAt[slot] = endedAt;
  const startedMs = Date.parse(active.startedAt);
  const durationSec = Number.isFinite(startedMs)
    ? Math.max(0, Math.round((Date.now() - startedMs) / 1000))
    : 0;
  for (const rec of active.historyParticipants.values()) {
    if (!rec.leftAt) rec.leftAt = endedAt;
  }
  const historyItem: MeetingHistoryRecord = {
    meetingId: active.meetingId,
    meetingType: active.meetingType,
    title: active.title,
    startedAt: active.startedAt,
    endedAt,
    durationSec,
    createdByTraderId: active.createdByTraderId,
    createdByUid: active.createdByUid,
    createdByName: active.createdByName,
    finalHostUid: active.hostUid,
    finalHostName: active.hostName,
    endedByUid,
    endedByName,
    endReason,
    peakParticipants: active.peakParticipants,
    totalJoinedCount: active.historyParticipants.size,
    participants: Array.from(active.historyParticipants.values()),
    hostChanges: [...active.hostChanges],
  };
  storeState.history.unshift(historyItem);
  if (storeState.history.length > 100) storeState.history.length = 100;
  activeSlots[slot] = null;
  scheduleMeetingStoreSave();
}

export function startGlobalMeeting(params: {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl?: string;
  isAdmin: boolean;
  vipMember?: VipMember | null;
  title?: string;
  password?: string;
  joinAsParticipant?: boolean;
  meetingType?: MeetingType;
  maxParticipants?: number;
}): { ok: boolean; statusCode: number; error?: string; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const slot = normalizeMeetingType(params.meetingType);

  // Atomic slot lock check: only 1 active VOICE + 1 active VIDEO allowed globally.
  if (activeSlots[slot]) {
    return {
      ok: false,
      statusCode: 409,
      error: `A ${slot} meeting is already LIVE. Join the active ${slot} room instead of creating a duplicate.`,
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  if (!params.isAdmin && !storeState.config.allowUserCreate) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Only administrators are currently allowed to start new meetings.',
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  const access = evaluateMeetingUserAccess({
    traderId: params.traderId,
    ahUid: params.ahUid,
    isAdmin: params.isAdmin,
    vipMember: params.vipMember,
    meetingType: slot,
  });
  if (!access.allowed) {
    return {
      ok: false,
      statusCode: 403,
      error: access.reason || 'Meeting Room access denied.',
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  const credCheck = verifyJoinCredentials(access, params.password, `${params.traderId}:${slot}`);
  if (!credCheck.ok) {
    return {
      ok: false,
      statusCode: credCheck.statusCode,
      error: credCheck.reason || 'Meeting Room password required.',
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  const defaultSlotTitle =
    slot === 'VIDEO'
      ? `${storeState.config.title} · Video`
      : `${storeState.config.title} · Voice`;
  const cleanTitle = (params.title || defaultSlotTitle).trim().slice(0, 90);
  const startedAt = nowIso();
  const meetingId = `${slot === 'VIDEO' ? 'VID' : 'VOX'}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const joinAsHost = params.joinAsParticipant !== false;
  const maxP = Math.min(
    MAX_ALLOWED_PARTICIPANTS,
    Math.max(2, Math.round(params.maxParticipants || storeState.config.maxParticipants || MAX_ALLOWED_PARTICIPANTS))
  );

  const created: ActiveMeetingInternal = {
    meetingId,
    meetingType: slot,
    title: cleanTitle,
    locked: false,
    maxParticipants: maxP,
    createdByTraderId: params.traderId,
    createdByUid: params.ahUid,
    createdByName: params.displayName,
    hostTraderId: joinAsHost ? params.traderId : null,
    hostUid: joinAsHost ? params.ahUid : null,
    hostName: joinAsHost ? params.displayName : null,
    startedAt,
    participants: new Map(),
    historyParticipants: new Map(),
    peakParticipants: joinAsHost ? 1 : 0,
    hostChanges: [],
    joinSeq: 0,
  };

  if (joinAsHost) {
    created.joinSeq += 1;
    created.participants.set(params.traderId, {
      traderId: params.traderId,
      ahUid: params.ahUid,
      displayName: params.displayName,
      ...(params.avatarUrl ? { avatarUrl: params.avatarUrl } : {}),
      isHost: true,
      isAdmin: params.isAdmin,
      micState: 'MIC_MUTED',
      videoMuted: slot !== 'VIDEO',
      connectionStatus: 'CONNECTING',
      speaking: false,
      joinedAt: startedAt,
      lastSeenAt: startedAt,
      joinedOrder: created.joinSeq,
    });
    created.historyParticipants.set(params.traderId, {
      traderId: params.traderId,
      ahUid: params.ahUid,
      displayName: params.displayName,
      joinedAt: startedAt,
    });
  }

  activeSlots[slot] = created;
  return { ok: true, statusCode: 201, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
}

export function joinGlobalMeeting(params: {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl?: string;
  isAdmin: boolean;
  vipMember?: VipMember | null;
  password?: string;
  connectionStatus?: MeetingConnectionStatus;
  micState?: MeetingMicState;
  videoMuted?: boolean;
  meetingType?: MeetingType;
}): { ok: boolean; statusCode: number; error?: string; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const slot: MeetingType = params.meetingType
    ? normalizeMeetingType(params.meetingType)
    : activeSlots.VOICE
    ? 'VOICE'
    : activeSlots.VIDEO
    ? 'VIDEO'
    : 'VOICE';

  const active = activeSlots[slot];
  if (!active) {
    return {
      ok: false,
      statusCode: 404,
      error: `${slot} Meeting Room is currently OFFLINE. Start the ${slot} meeting first.`,
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  const access = evaluateMeetingUserAccess({
    traderId: params.traderId,
    ahUid: params.ahUid,
    isAdmin: params.isAdmin,
    vipMember: params.vipMember,
    meetingType: slot,
  });
  if (!access.allowed) {
    return {
      ok: false,
      statusCode: 403,
      error: access.reason || 'Meeting Room access denied.',
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  const existing = active.participants.get(params.traderId);
  if (!existing) {
    if (active.locked && !params.isAdmin) {
      return {
        ok: false,
        statusCode: 423,
        error: `This ${slot} meeting is locked by the host/administrator. New joins are paused.`,
        state: serializeSlotState(slot),
        slots: getMeetingSlotsSummary(),
      };
    }
    if (active.participants.size >= active.maxParticipants && !params.isAdmin) {
      return {
        ok: false,
        statusCode: 403,
        error: `This ${slot} meeting has reached its participant limit (${active.maxParticipants}).`,
        state: serializeSlotState(slot),
        slots: getMeetingSlotsSummary(),
      };
    }
    const credCheck = verifyJoinCredentials(access, params.password, `${params.traderId}:${slot}`);
    if (!credCheck.ok) {
      return {
        ok: false,
        statusCode: credCheck.statusCode,
        error: credCheck.reason || 'Invalid Meeting Room credentials.',
        state: serializeSlotState(slot),
        slots: getMeetingSlotsSummary(),
      };
    }
  }

  const now = nowIso();
  if (existing) {
    existing.displayName = params.displayName;
    if (params.avatarUrl !== undefined) existing.avatarUrl = params.avatarUrl || undefined;
    existing.isAdmin = params.isAdmin;
    if (params.connectionStatus) existing.connectionStatus = params.connectionStatus;
    if (params.micState) existing.micState = params.micState;
    if (typeof params.videoMuted === 'boolean') existing.videoMuted = params.videoMuted;
    existing.lastSeenAt = now;
  } else {
    active.joinSeq += 1;
    const becomeHost = !active.hostTraderId;
    if (becomeHost) {
      active.hostTraderId = params.traderId;
      active.hostUid = params.ahUid;
      active.hostName = params.displayName;
    }
    active.participants.set(params.traderId, {
      traderId: params.traderId,
      ahUid: params.ahUid,
      displayName: params.displayName,
      ...(params.avatarUrl ? { avatarUrl: params.avatarUrl } : {}),
      isHost: becomeHost || active.hostTraderId === params.traderId,
      isAdmin: params.isAdmin,
      micState: params.micState || 'MIC_MUTED',
      videoMuted: typeof params.videoMuted === 'boolean' ? params.videoMuted : slot !== 'VIDEO',
      connectionStatus: params.connectionStatus || 'CONNECTING',
      speaking: false,
      joinedAt: now,
      lastSeenAt: now,
      joinedOrder: active.joinSeq,
    });
    if (!active.historyParticipants.has(params.traderId)) {
      active.historyParticipants.set(params.traderId, {
        traderId: params.traderId,
        ahUid: params.ahUid,
        displayName: params.displayName,
        joinedAt: now,
      });
    } else {
      const prevHist = active.historyParticipants.get(params.traderId)!;
      prevHist.leftAt = undefined;
    }
    active.peakParticipants = Math.max(active.peakParticipants, active.participants.size);
  }

  return { ok: true, statusCode: 200, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
}

export function leaveGlobalMeeting(
  traderId: string,
  reason = 'Participant left meeting',
  meetingType?: MeetingType
): { left: boolean; ended: boolean; meetingType: MeetingType; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const slot: MeetingType = meetingType
    ? normalizeMeetingType(meetingType)
    : activeSlots.VOICE?.participants.has(traderId)
    ? 'VOICE'
    : activeSlots.VIDEO?.participants.has(traderId)
    ? 'VIDEO'
    : 'VOICE';

  const active = activeSlots[slot];
  if (!active) {
    return { left: false, ended: false, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
  }
  const existing = active.participants.get(traderId);
  if (!existing) {
    return { left: false, ended: false, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
  }

  const now = nowIso();
  active.participants.delete(traderId);
  const histRec = active.historyParticipants.get(traderId);
  if (histRec) histRec.leftAt = now;

  if (active.participants.size === 0) {
    archiveAndClearSlot(slot, existing.ahUid, existing.displayName, `${reason} (last participant exited)`);
    return { left: true, ended: true, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
  }

  if (active.hostTraderId === traderId) {
    promoteNextHostLocked(active, reason);
  }
  return { left: true, ended: false, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
}

export function endGlobalMeeting(params: {
  traderId: string;
  ahUid: string;
  displayName: string;
  isAdmin: boolean;
  reason?: string;
  meetingType?: MeetingType;
}): { ok: boolean; statusCode: number; error?: string; meetingType: MeetingType; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const slot: MeetingType = params.meetingType
    ? normalizeMeetingType(params.meetingType)
    : activeSlots.VOICE
    ? 'VOICE'
    : activeSlots.VIDEO
    ? 'VIDEO'
    : 'VOICE';

  const active = activeSlots[slot];
  if (!active) {
    return {
      ok: false,
      statusCode: 404,
      error: `No active ${slot} Meeting Room to end.`,
      meetingType: slot,
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  const isHost = active.hostTraderId === params.traderId;
  if (!params.isAdmin && !isHost) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Only the Meeting Host or Super Admin can end the live meeting.',
      meetingType: slot,
      state: serializeSlotState(slot),
      slots: getMeetingSlotsSummary(),
    };
  }

  archiveAndClearSlot(
    slot,
    params.ahUid,
    params.displayName,
    params.reason || (params.isAdmin && !isHost ? 'Ended by Super Admin' : 'Ended by Meeting Host')
  );
  return { ok: true, statusCode: 200, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
}

export function updateMeetingParticipantState(params: {
  traderId: string;
  meetingType?: MeetingType;
  micState?: MeetingMicState;
  videoMuted?: boolean;
  connectionStatus?: MeetingConnectionStatus;
  speaking?: boolean;
}): { updated: boolean; meetingType: MeetingType; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const slot: MeetingType = params.meetingType
    ? normalizeMeetingType(params.meetingType)
    : activeSlots.VOICE?.participants.has(params.traderId)
    ? 'VOICE'
    : activeSlots.VIDEO?.participants.has(params.traderId)
    ? 'VIDEO'
    : 'VOICE';

  const active = activeSlots[slot];
  if (!active) {
    return { updated: false, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
  }
  const p = active.participants.get(params.traderId);
  if (!p) {
    return { updated: false, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
  }
  if (params.micState) p.micState = params.micState;
  if (typeof params.videoMuted === 'boolean') p.videoMuted = params.videoMuted;
  if (params.connectionStatus) p.connectionStatus = params.connectionStatus;
  if (typeof params.speaking === 'boolean') p.speaking = params.speaking;
  p.lastSeenAt = nowIso();
  return { updated: true, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
}

export function lockMeetingAdmin(
  slot: MeetingType,
  locked: boolean,
  _actor: string
): { ok: boolean; statusCode: number; error?: string; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const normalized = normalizeMeetingType(slot);
  const active = activeSlots[normalized];
  if (!active) {
    return {
      ok: false,
      statusCode: 404,
      error: `No active ${normalized} meeting to lock/unlock.`,
      state: serializeSlotState(normalized),
      slots: getMeetingSlotsSummary(),
    };
  }
  active.locked = locked;
  return { ok: true, statusCode: 200, state: serializeSlotState(normalized), slots: getMeetingSlotsSummary() };
}

export function kickMeetingParticipant(
  targetTraderId: string,
  adminLabel: string,
  meetingType?: MeetingType
): { ok: boolean; kickedUid?: string; meetingType: MeetingType; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const slot: MeetingType = meetingType
    ? normalizeMeetingType(meetingType)
    : activeSlots.VOICE?.participants.has(targetTraderId)
    ? 'VOICE'
    : activeSlots.VIDEO?.participants.has(targetTraderId)
    ? 'VIDEO'
    : 'VOICE';
  const active = activeSlots[slot];
  if (!active) {
    return { ok: false, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
  }
  const target = active.participants.get(targetTraderId);
  if (!target) {
    return { ok: false, meetingType: slot, state: serializeSlotState(slot), slots: getMeetingSlotsSummary() };
  }
  const kickedUid = target.ahUid;
  const res = leaveGlobalMeeting(targetTraderId, `Removed by ${adminLabel}`, slot);
  return { ok: true, kickedUid, meetingType: slot, state: res.state, slots: res.slots };
}

export function isParticipantInMeeting(traderId: string, meetingType?: MeetingType): boolean {
  if (meetingType) {
    const slot = normalizeMeetingType(meetingType);
    return Boolean(activeSlots[slot]?.participants.has(traderId));
  }
  return Boolean(
    activeSlots.VOICE?.participants.has(traderId) || activeSlots.VIDEO?.participants.has(traderId)
  );
}

export function updateMeetingConfigAdmin(
  patch: Partial<{
    enabled: boolean;
    title: string;
    accessMode: MeetingAccessMode;
    securityMode: MeetingSecurityMode;
    voiceEnabled: boolean;
    videoEnabled: boolean;
    privateEnabled: boolean;
    groupEnabled: boolean;
    allowFullScreen: boolean;
    allowUserCreate: boolean;
    maxParticipants: number;
  }>,
  actor: string
): { config: MeetingAdminConfigPublic; endedLiveRoom: boolean; state: GlobalMeetingState; slots: MeetingSlotsSummary } {
  const cfg = storeState.config;
  if (typeof patch.enabled === 'boolean') cfg.enabled = patch.enabled;
  if (typeof patch.title === 'string' && patch.title.trim()) {
    cfg.title = patch.title.trim().slice(0, 90);
    if (activeSlots.VOICE) activeSlots.VOICE.title = `${cfg.title} · Voice`;
    if (activeSlots.VIDEO) activeSlots.VIDEO.title = `${cfg.title} · Video`;
  }
  if (
    patch.accessMode &&
    ['FREE_ALL', 'PAID_ONLY', 'SELECTED_USERS', 'LOCKED_DISABLED'].includes(patch.accessMode)
  ) {
    cfg.accessMode = patch.accessMode;
  }
  if (
    patch.securityMode &&
    ['ALL_USERS', 'STAFF_ONLY', 'ROOM_PASSWORD'].includes(patch.securityMode)
  ) {
    cfg.securityMode = patch.securityMode;
  }
  if (typeof patch.voiceEnabled === 'boolean') cfg.voiceEnabled = patch.voiceEnabled;
  if (typeof patch.videoEnabled === 'boolean') cfg.videoEnabled = patch.videoEnabled;
  if (typeof patch.privateEnabled === 'boolean') cfg.privateEnabled = patch.privateEnabled;
  if (typeof patch.groupEnabled === 'boolean') cfg.groupEnabled = patch.groupEnabled;
  if (typeof patch.allowFullScreen === 'boolean') cfg.allowFullScreen = patch.allowFullScreen;
  if (typeof patch.allowUserCreate === 'boolean') cfg.allowUserCreate = patch.allowUserCreate;
  if (typeof patch.maxParticipants === 'number' && Number.isFinite(patch.maxParticipants)) {
    cfg.maxParticipants = Math.min(MAX_ALLOWED_PARTICIPANTS, Math.max(2, Math.round(patch.maxParticipants)));
    if (activeSlots.VOICE) activeSlots.VOICE.maxParticipants = cfg.maxParticipants;
    if (activeSlots.VIDEO) activeSlots.VIDEO.maxParticipants = cfg.maxParticipants;
  }

  cfg.updatedAt = nowIso();
  cfg.updatedBy = actor;
  scheduleMeetingStoreSave();

  let endedLiveRoom = false;
  if (!cfg.enabled || cfg.accessMode === 'LOCKED_DISABLED') {
    if (activeSlots.VOICE) {
      archiveAndClearSlot('VOICE', 'ADMIN', actor, 'Meeting Room locked/disabled by Super Admin');
      endedLiveRoom = true;
    }
    if (activeSlots.VIDEO) {
      archiveAndClearSlot('VIDEO', 'ADMIN', actor, 'Meeting Room locked/disabled by Super Admin');
      endedLiveRoom = true;
    }
  } else {
    if (!cfg.voiceEnabled && activeSlots.VOICE) {
      archiveAndClearSlot('VOICE', 'ADMIN', actor, 'Voice meetings disabled by Super Admin');
      endedLiveRoom = true;
    }
    if (!cfg.videoEnabled && activeSlots.VIDEO) {
      archiveAndClearSlot('VIDEO', 'ADMIN', actor, 'Video meetings disabled by Super Admin');
      endedLiveRoom = true;
    }
  }

  return {
    config: getPublicMeetingConfig(),
    endedLiveRoom,
    state: getPublicMeetingState(),
    slots: getMeetingSlotsSummary(),
  };
}

export function updateMeetingCredentialsAdmin(
  input: { staffPassword?: string; roomPassword?: string; clearStaff?: boolean; clearRoom?: boolean },
  actor: string
): { ok: boolean; error?: string; config: MeetingAdminConfigPublic } {
  const cfg = storeState.config;
  if (input.clearStaff) {
    delete cfg.staffPasswordHash;
  } else if (typeof input.staffPassword === 'string' && input.staffPassword.trim()) {
    if (input.staffPassword.trim().length < 4) {
      return {
        ok: false,
        error: 'Staff password must be at least 4 characters.',
        config: getPublicMeetingConfig(),
      };
    }
    cfg.staffPasswordHash = hashMeetingPassword(input.staffPassword.trim());
  }

  if (input.clearRoom) {
    delete cfg.roomPasswordHash;
  } else if (typeof input.roomPassword === 'string' && input.roomPassword.trim()) {
    if (input.roomPassword.trim().length < 4) {
      return {
        ok: false,
        error: 'Meeting room password must be at least 4 characters.',
        config: getPublicMeetingConfig(),
      };
    }
    cfg.roomPasswordHash = hashMeetingPassword(input.roomPassword.trim());
  }

  cfg.updatedAt = nowIso();
  cfg.updatedBy = actor;
  scheduleMeetingStoreSave();
  return { ok: true, config: getPublicMeetingConfig() };
}

export function setMeetingMemberRuleAdmin(
  input: {
    targetUidOrTraderId: string;
    rule: 'ALLOW' | 'LOCK' | 'SELECTED' | 'CLEAR';
  },
  actor: string
): MeetingAdminConfigPublic {
  const cfg = storeState.config;
  const clean = input.targetUidOrTraderId.trim().toUpperCase();
  if (!clean) return getPublicMeetingConfig();

  if (input.rule === 'CLEAR') {
    delete cfg.uidOverrides[clean];
    cfg.selectedAllowUids = cfg.selectedAllowUids.filter((u) => u.toUpperCase() !== clean);
  } else if (input.rule === 'SELECTED') {
    if (!cfg.selectedAllowUids.includes(clean)) cfg.selectedAllowUids.push(clean);
    delete cfg.uidOverrides[clean];
  } else if (input.rule === 'ALLOW') {
    cfg.uidOverrides[clean] = 'ALLOW';
    if (!cfg.selectedAllowUids.includes(clean)) cfg.selectedAllowUids.push(clean);
  } else if (input.rule === 'LOCK') {
    cfg.uidOverrides[clean] = 'LOCK';
    cfg.selectedAllowUids = cfg.selectedAllowUids.filter((u) => u.toUpperCase() !== clean);
  }

  cfg.updatedAt = nowIso();
  cfg.updatedBy = actor;
  scheduleMeetingStoreSave();
  return getPublicMeetingConfig();
}
