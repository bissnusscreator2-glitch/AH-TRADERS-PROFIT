import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type StatusPrivacyMode = 'EVERYONE' | 'ONLY_SELECTED' | 'HIDE_FROM';
export type StatusMediaType = 'TEXT' | 'IMAGE' | 'VIDEO';

export interface StatusViewerRecord {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  viewedAt: string;
}

export interface UserStatusRecord {
  id: string;
  ownerId: string;
  ownerAhUid: string;
  ownerDisplayName: string;
  ownerAvatarUrl: string;
  mediaType: StatusMediaType;
  text: string; // max 250 chars
  bgColor: string;
  mediaFileName?: string;
  mediaMimeType?: string;
  mediaSizeBytes?: number;
  mediaUrl?: string;
  privacyMode: StatusPrivacyMode;
  allowedUserIds: string[];
  hiddenUserIds: string[];
  viewers: StatusViewerRecord[];
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  deletedAt?: string | null;
}

export const STATUS_BG_PRESETS = [
  '#1A160B', // Obsidian Gold
  '#3A2B05', // Deep Royal Gold
  '#0C261B', // Emerald Desk
  '#10213A', // Midnight Blue
  '#33131A', // Crimson Market
  '#241438', // Velvet Indigo
  '#1F2937', // Slate Charcoal
];

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.join(process.cwd(), '.data'));
const STATUS_DB_FILE = path.join(DATA_DIR, 'user_statuses.json');
const STATUS_BAK_FILE = path.join(DATA_DIR, 'user_statuses.json.bak');
export const STATUS_MEDIA_DIR = path.join(DATA_DIR, 'status_media');
const STATUS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function nowIso() {
  return new Date().toISOString();
}

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(STATUS_MEDIA_DIR)) fs.mkdirSync(STATUS_MEDIA_DIR, { recursive: true });
}

let statuses: UserStatusRecord[] = loadStatuses();

function loadStatuses(): UserStatusRecord[] {
  ensureDirs();
  for (const fp of [STATUS_DB_FILE, STATUS_BAK_FILE]) {
    try {
      if (!fs.existsSync(fp)) continue;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (Array.isArray(parsed)) return parsed as UserStatusRecord[];
    } catch {
      // try backup
    }
  }
  return [];
}

function saveStatuses() {
  ensureDirs();
  const tmp = `${STATUS_DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(statuses, null, 2));
  if (fs.existsSync(STATUS_DB_FILE)) {
    try {
      fs.copyFileSync(STATUS_DB_FILE, STATUS_BAK_FILE);
    } catch {
      // ignore backup failure
    }
  }
  fs.renameSync(tmp, STATUS_DB_FILE);
}

export function isStatusExpired(status: UserStatusRecord, nowMs = Date.now()): boolean {
  if (status.deletedAt) return true;
  const expMs = Date.parse(status.expiresAt);
  return !Number.isFinite(expMs) || expMs <= nowMs;
}

export function canViewerSeeStatus(
  status: UserStatusRecord,
  viewerId: string,
  isAdmin = false
): boolean {
  if (isAdmin) return !status.deletedAt;
  if (isStatusExpired(status)) return false;
  if (status.ownerId === viewerId) return true;
  if (status.privacyMode === 'EVERYONE') return true;
  if (status.privacyMode === 'ONLY_SELECTED') {
    return status.allowedUserIds.includes(viewerId);
  }
  if (status.privacyMode === 'HIDE_FROM') {
    return !status.hiddenUserIds.includes(viewerId);
  }
  return false;
}

export function serializeStatusForViewer(status: UserStatusRecord, viewerId: string, isAdmin = false) {
  const isOwner = status.ownerId === viewerId;
  const viewedByMe = status.viewers.some((v) => v.traderId === viewerId);
  return {
    id: status.id,
    ownerId: status.ownerId,
    ownerAhUid: status.ownerAhUid,
    ownerDisplayName: status.ownerDisplayName,
    ownerAvatarUrl: status.ownerAvatarUrl,
    mediaType: status.mediaType,
    text: status.text,
    bgColor: status.bgColor,
    mediaMimeType: status.mediaMimeType || null,
    mediaSizeBytes: status.mediaSizeBytes || null,
    mediaUrl: status.mediaUrl || null,
    privacyMode: isOwner || isAdmin ? status.privacyMode : undefined,
    allowedUserIds: isOwner || isAdmin ? status.allowedUserIds : undefined,
    hiddenUserIds: isOwner || isAdmin ? status.hiddenUserIds : undefined,
    viewCount: isOwner || isAdmin ? status.viewers.length : undefined,
    viewers: isOwner || isAdmin ? status.viewers : undefined,
    viewedByMe,
    isMine: isOwner,
    createdAt: status.createdAt,
    updatedAt: status.updatedAt,
    expiresAt: status.expiresAt,
  };
}

export function createUserStatus(input: {
  ownerId: string;
  ownerAhUid: string;
  ownerDisplayName: string;
  ownerAvatarUrl: string;
  mediaType: StatusMediaType;
  text: string;
  bgColor?: string;
  mediaFileName?: string;
  mediaMimeType?: string;
  mediaSizeBytes?: number;
  privacyMode?: StatusPrivacyMode;
  allowedUserIds?: string[];
  hiddenUserIds?: string[];
}): UserStatusRecord {
  const nowMs = Date.now();
  const id = `sts_${crypto.randomBytes(8).toString('hex')}`;
  const privacyMode: StatusPrivacyMode =
    input.privacyMode === 'ONLY_SELECTED' || input.privacyMode === 'HIDE_FROM'
      ? input.privacyMode
      : 'EVERYONE';
  const safeBg = /^#[0-9A-Fa-f]{6}$/.test(String(input.bgColor || ''))
    ? String(input.bgColor)
    : STATUS_BG_PRESETS[0];

  const record: UserStatusRecord = {
    id,
    ownerId: input.ownerId,
    ownerAhUid: input.ownerAhUid,
    ownerDisplayName: input.ownerDisplayName.slice(0, 80),
    ownerAvatarUrl: input.ownerAvatarUrl.slice(0, 300),
    mediaType: input.mediaType,
    text: input.text.trim().slice(0, 250),
    bgColor: safeBg,
    mediaFileName: input.mediaFileName,
    mediaMimeType: input.mediaMimeType,
    mediaSizeBytes: input.mediaSizeBytes,
    mediaUrl: input.mediaFileName ? `/api/status/media/${encodeURIComponent(id)}` : undefined,
    privacyMode,
    allowedUserIds: Array.from(new Set((input.allowedUserIds || []).filter(Boolean))).slice(0, 500),
    hiddenUserIds: Array.from(new Set((input.hiddenUserIds || []).filter(Boolean))).slice(0, 500),
    viewers: [],
    createdAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + STATUS_TTL_MS).toISOString(),
  };

  statuses.unshift(record);
  if (statuses.length > 5000) statuses = statuses.slice(0, 5000);
  saveStatuses();
  return record;
}

export function getStatusById(statusId: string): UserStatusRecord | null {
  return statuses.find((s) => s.id === statusId) || null;
}

export function updateUserStatus(input: {
  statusId: string;
  ownerId: string;
  isAdmin?: boolean;
  text?: string;
  bgColor?: string;
  privacyMode?: StatusPrivacyMode;
  allowedUserIds?: string[];
  hiddenUserIds?: string[];
}): UserStatusRecord | null {
  const s = getStatusById(input.statusId);
  if (!s || isStatusExpired(s)) return null;
  if (!input.isAdmin && s.ownerId !== input.ownerId) return null;

  if (typeof input.text === 'string') {
    s.text = input.text.trim().slice(0, 250);
  }
  if (typeof input.bgColor === 'string' && /^#[0-9A-Fa-f]{6}$/.test(input.bgColor)) {
    s.bgColor = input.bgColor;
  }
  if (input.privacyMode === 'EVERYONE' || input.privacyMode === 'ONLY_SELECTED' || input.privacyMode === 'HIDE_FROM') {
    s.privacyMode = input.privacyMode;
  }
  if (Array.isArray(input.allowedUserIds)) {
    s.allowedUserIds = Array.from(new Set(input.allowedUserIds.filter(Boolean))).slice(0, 500);
  }
  if (Array.isArray(input.hiddenUserIds)) {
    s.hiddenUserIds = Array.from(new Set(input.hiddenUserIds.filter(Boolean))).slice(0, 500);
  }
  s.updatedAt = nowIso();
  saveStatuses();
  return s;
}

export function deleteUserStatus(statusId: string, actorId: string, isAdmin = false): UserStatusRecord | null {
  const s = getStatusById(statusId);
  if (!s || s.deletedAt) return null;
  if (!isAdmin && s.ownerId !== actorId) return null;
  s.deletedAt = nowIso();
  s.updatedAt = nowIso();
  // Clean up private media file safely
  if (s.mediaFileName) {
    try {
      const target = path.resolve(STATUS_MEDIA_DIR, path.basename(s.mediaFileName));
      if (target.startsWith(STATUS_MEDIA_DIR + path.sep) && fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    } catch {
      // ignore unlink error
    }
  }
  saveStatuses();
  return s;
}

export function recordStatusView(input: {
  statusId: string;
  viewerId: string;
  viewerAhUid: string;
  viewerDisplayName: string;
  viewerAvatarUrl: string;
}): { status: UserStatusRecord; added: boolean } | null {
  const s = getStatusById(input.statusId);
  if (!s || !canViewerSeeStatus(s, input.viewerId, false)) return null;
  // Never count owner's own view
  if (s.ownerId === input.viewerId) return { status: s, added: false };
  const existing = s.viewers.find((v) => v.traderId === input.viewerId);
  if (existing) {
    existing.viewedAt = nowIso();
    existing.displayName = input.viewerDisplayName.slice(0, 80);
    existing.avatarUrl = input.viewerAvatarUrl.slice(0, 300);
    saveStatuses();
    return { status: s, added: false };
  }
  s.viewers.unshift({
    traderId: input.viewerId,
    ahUid: input.viewerAhUid,
    displayName: input.viewerDisplayName.slice(0, 80),
    avatarUrl: input.viewerAvatarUrl.slice(0, 300),
    viewedAt: nowIso(),
  });
  saveStatuses();
  return { status: s, added: true };
}

export function listVisibleStatusesForUser(viewerId: string, isAdmin = false): UserStatusRecord[] {
  const nowMs = Date.now();
  return statuses
    .filter((s) => !isStatusExpired(s, nowMs) && canViewerSeeStatus(s, viewerId, isAdmin))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function listAllActiveStatusesAdmin(): UserStatusRecord[] {
  const nowMs = Date.now();
  return statuses
    .filter((s) => !isStatusExpired(s, nowMs))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getLatestStatusSummaryMap(viewerId: string, isAdmin = false): Record<string, {
  statusId: string;
  text: string;
  mediaType: StatusMediaType;
  bgColor: string;
  createdAt: string;
  expiresAt: string;
  viewedByMe: boolean;
  count: number;
}> {
  const visible = listVisibleStatusesForUser(viewerId, isAdmin);
  const map: Record<string, {
    statusId: string;
    text: string;
    mediaType: StatusMediaType;
    bgColor: string;
    createdAt: string;
    expiresAt: string;
    viewedByMe: boolean;
    count: number;
  }> = {};
  for (const s of visible) {
    const prev = map[s.ownerId];
    if (!prev) {
      map[s.ownerId] = {
        statusId: s.id,
        text: s.text || (s.mediaType === 'IMAGE' ? '📷 Photo status' : '🎬 Video status'),
        mediaType: s.mediaType,
        bgColor: s.bgColor,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        viewedByMe: s.viewers.some((v) => v.traderId === viewerId),
        count: 1,
      };
    } else {
      prev.count += 1;
      if (!s.viewers.some((v) => v.traderId === viewerId)) {
        prev.viewedByMe = false;
      }
    }
  }
  return map;
}
