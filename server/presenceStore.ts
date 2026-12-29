import fs from 'node:fs';
import path from 'node:path';

export type PresenceStatus = 'ONLINE' | 'AWAY' | 'OFFLINE';

export interface UserPresenceSnapshot {
  traderId: string;
  ahUid: string;
  displayName: string;
  status: PresenceStatus;
  lastSeenAt: string;
  lastActivityAt: string;
  connectionCount: number;
}

interface PersistedLastSeen {
  [traderId: string]: {
    ahUid: string;
    displayName: string;
    lastSeenAt: string;
  };
}

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.join(process.cwd(), '.data'));
const PRESENCE_FILE = path.join(DATA_DIR, 'user_presence.json');
const AWAY_AFTER_MS = 2 * 60_000; // 2 minutes without activity => AWAY

interface LiveEntry {
  traderId: string;
  ahUid: string;
  displayName: string;
  connectionIds: Set<string>;
  lastActivityAtMs: number;
  lastSeenAtMs: number;
  explicitAway: boolean;
}

const liveMap = new Map<string, LiveEntry>();
let persistedLastSeen: PersistedLastSeen = {};
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadLastSeen() {
  try {
    ensureDir();
    if (fs.existsSync(PRESENCE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(PRESENCE_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        persistedLastSeen = raw as PersistedLastSeen;
      }
    }
  } catch {
    persistedLastSeen = {};
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      ensureDir();
      const tmp = `${PRESENCE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(persistedLastSeen, null, 2));
      fs.renameSync(tmp, PRESENCE_FILE);
    } catch {
      // ignore non-fatal persistence errors
    }
  }, 1500);
}

loadLastSeen();

function computeStatus(entry: LiveEntry | undefined, nowMs = Date.now()): PresenceStatus {
  if (!entry || entry.connectionIds.size === 0) return 'OFFLINE';
  if (entry.explicitAway) return 'AWAY';
  if (nowMs - entry.lastActivityAtMs >= AWAY_AFTER_MS) return 'AWAY';
  return 'ONLINE';
}

export function connectUserPresence(input: {
  traderId: string;
  connectionId: string;
  ahUid: string;
  displayName: string;
}): UserPresenceSnapshot {
  const nowMs = Date.now();
  const existing = liveMap.get(input.traderId);
  if (existing) {
    existing.connectionIds.add(input.connectionId);
    existing.ahUid = input.ahUid || existing.ahUid;
    existing.displayName = input.displayName || existing.displayName;
    existing.lastActivityAtMs = nowMs;
    existing.lastSeenAtMs = nowMs;
    existing.explicitAway = false;
  } else {
    liveMap.set(input.traderId, {
      traderId: input.traderId,
      ahUid: input.ahUid,
      displayName: input.displayName,
      connectionIds: new Set([input.connectionId]),
      lastActivityAtMs: nowMs,
      lastSeenAtMs: nowMs,
      explicitAway: false,
    });
  }
  persistedLastSeen[input.traderId] = {
    ahUid: input.ahUid,
    displayName: input.displayName,
    lastSeenAt: new Date(nowMs).toISOString(),
  };
  scheduleSave();
  return getUserPresence(input.traderId, input.ahUid, input.displayName);
}

export function touchUserPresenceActivity(input: {
  traderId: string;
  away?: boolean;
  ahUid?: string;
  displayName?: string;
}): { snapshot: UserPresenceSnapshot; changed: boolean } {
  const nowMs = Date.now();
  const existing = liveMap.get(input.traderId);
  if (!existing) {
    return {
      snapshot: getUserPresence(input.traderId, input.ahUid || '', input.displayName || ''),
      changed: false,
    };
  }
  const prevStatus = computeStatus(existing, nowMs);
  if (input.away === true) {
    existing.explicitAway = true;
  } else {
    existing.explicitAway = false;
    existing.lastActivityAtMs = nowMs;
  }
  existing.lastSeenAtMs = nowMs;
  if (input.ahUid) existing.ahUid = input.ahUid;
  if (input.displayName) existing.displayName = input.displayName;

  persistedLastSeen[input.traderId] = {
    ahUid: existing.ahUid,
    displayName: existing.displayName,
    lastSeenAt: new Date(nowMs).toISOString(),
  };
  scheduleSave();

  const nextStatus = computeStatus(existing, nowMs);
  return {
    snapshot: {
      traderId: existing.traderId,
      ahUid: existing.ahUid,
      displayName: existing.displayName,
      status: nextStatus,
      lastSeenAt: new Date(existing.lastSeenAtMs).toISOString(),
      lastActivityAt: new Date(existing.lastActivityAtMs).toISOString(),
      connectionCount: existing.connectionIds.size,
    },
    changed: prevStatus !== nextStatus,
  };
}

export function disconnectUserPresence(
  traderId: string,
  connectionId: string
): { snapshot: UserPresenceSnapshot; changed: boolean } {
  const nowMs = Date.now();
  const existing = liveMap.get(traderId);
  if (!existing) {
    return { snapshot: getUserPresence(traderId), changed: false };
  }
  const prevStatus = computeStatus(existing, nowMs);
  existing.connectionIds.delete(connectionId);
  existing.lastSeenAtMs = nowMs;
  persistedLastSeen[traderId] = {
    ahUid: existing.ahUid,
    displayName: existing.displayName,
    lastSeenAt: new Date(nowMs).toISOString(),
  };
  scheduleSave();

  if (existing.connectionIds.size === 0) {
    liveMap.delete(traderId);
  }
  const nextStatus = existing.connectionIds.size === 0 ? 'OFFLINE' : computeStatus(existing, nowMs);
  return {
    snapshot: {
      traderId,
      ahUid: existing.ahUid,
      displayName: existing.displayName,
      status: nextStatus,
      lastSeenAt: new Date(nowMs).toISOString(),
      lastActivityAt: new Date(existing.lastActivityAtMs).toISOString(),
      connectionCount: existing.connectionIds.size,
    },
    changed: prevStatus !== nextStatus,
  };
}

export function getUserPresence(
  traderId: string,
  fallbackAhUid = '',
  fallbackDisplayName = ''
): UserPresenceSnapshot {
  const nowMs = Date.now();
  const live = liveMap.get(traderId);
  if (live) {
    return {
      traderId: live.traderId,
      ahUid: live.ahUid || fallbackAhUid,
      displayName: live.displayName || fallbackDisplayName,
      status: computeStatus(live, nowMs),
      lastSeenAt: new Date(live.lastSeenAtMs).toISOString(),
      lastActivityAt: new Date(live.lastActivityAtMs).toISOString(),
      connectionCount: live.connectionIds.size,
    };
  }
  const saved = persistedLastSeen[traderId];
  return {
    traderId,
    ahUid: saved?.ahUid || fallbackAhUid,
    displayName: saved?.displayName || fallbackDisplayName,
    status: 'OFFLINE',
    lastSeenAt: saved?.lastSeenAt || '',
    lastActivityAt: saved?.lastSeenAt || '',
    connectionCount: 0,
  };
}

export function listActivePresenceSnapshots(): UserPresenceSnapshot[] {
  const nowMs = Date.now();
  const out: UserPresenceSnapshot[] = [];
  for (const live of liveMap.values()) {
    out.push({
      traderId: live.traderId,
      ahUid: live.ahUid,
      displayName: live.displayName,
      status: computeStatus(live, nowMs),
      lastSeenAt: new Date(live.lastSeenAtMs).toISOString(),
      lastActivityAt: new Date(live.lastActivityAtMs).toISOString(),
      connectionCount: live.connectionIds.size,
    });
  }
  return out;
}

export function sweepPresenceTransitions(): UserPresenceSnapshot[] {
  const nowMs = Date.now();
  const changed: UserPresenceSnapshot[] = [];
  for (const live of liveMap.values()) {
    if (!live.explicitAway && live.connectionIds.size > 0) {
      const idleMs = nowMs - live.lastActivityAtMs;
      // Notify once right when crossing the AWAY threshold
      if (idleMs >= AWAY_AFTER_MS && idleMs < AWAY_AFTER_MS + 35_000) {
        changed.push({
          traderId: live.traderId,
          ahUid: live.ahUid,
          displayName: live.displayName,
          status: 'AWAY',
          lastSeenAt: new Date(live.lastSeenAtMs).toISOString(),
          lastActivityAt: new Date(live.lastActivityAtMs).toISOString(),
          connectionCount: live.connectionIds.size,
        });
      }
    }
  }
  return changed;
}
