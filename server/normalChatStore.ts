import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type NormalChatMediaKind = 'IMAGE' | 'VIDEO' | 'FILE' | 'VOICE';
export type GroupRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'RESTRICTED';
export type GroupPrivacyMode = 'PRIVATE' | 'PUBLIC';
export type GroupSendMode = 'EVERYONE' | 'ADMINS_ONLY' | 'SELECTED_MEMBERS';
export type GroupNotifyMode = 'ALL' | 'MENTIONS_ONLY' | 'MUTED';

export interface GroupMediaPermissions {
  voiceNotes: boolean;
  images: boolean;
  videos: boolean;
  documents: boolean;
  links: boolean;
  reactions: boolean;
  replies: boolean;
  forwarding: boolean;
}

export interface GroupInviteLink {
  code: string;
  createdBy: string;
  createdAt: string;
  expiresAt?: string | null;
}

export interface GroupJoinRequest {
  traderId: string;
  requestedAt: string;
  note?: string;
}

export interface GroupSettings {
  privacy: GroupPrivacyMode;
  requireApproval: boolean;
  sendMode: GroupSendMode;
  allowedSenderIds: string[];
  permissions: GroupMediaPermissions;
}

export const DEFAULT_GROUP_MEDIA_PERMISSIONS: GroupMediaPermissions = {
  voiceNotes: true,
  images: true,
  videos: true,
  documents: true,
  links: true,
  reactions: true,
  replies: true,
  forwarding: true,
};

export const DEFAULT_GROUP_SETTINGS: GroupSettings = {
  privacy: 'PRIVATE',
  requireApproval: false,
  sendMode: 'EVERYONE',
  allowedSenderIds: [],
  permissions: { ...DEFAULT_GROUP_MEDIA_PERMISSIONS },
};

export interface NormalChatAttachment {
  id: string;
  kind: NormalChatMediaKind;
  originalName: string;
  storedFileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSec?: number;
  privateUrl: string;
  uploadedBy: string;
  uploadedAt: string;
}

export const OFFICIAL_GROUP_ID = 'grp_ah_trading_official';

export interface NormalChatCallMeta {
  mode: 'VOICE' | 'VIDEO';
  status: 'COMPLETED' | 'MISSED' | 'DECLINED' | 'NO_ANSWER';
  durationSec: number;
  callerId: string;
}

export interface NormalChatConversation {
  id: string;
  type: 'DM' | 'GROUP';
  title: string;
  description?: string;
  avatarUrl?: string;
  isOfficial?: boolean;
  locked?: boolean;
  isPaid?: boolean;
  paidPriceLabel?: string;
  paidUserIds?: string[];
  paidAhUids?: string[];
  memberIds: string[]; // traderIds
  adminIds: string[]; // traderIds for GROUP
  ownerId?: string;
  restrictedMemberIds?: string[];
  pinnedMessageId?: string | null;
  inviteLink?: GroupInviteLink | null;
  joinRequests?: GroupJoinRequest[];
  settings?: GroupSettings;
  userNotifyPrefs?: Record<string, GroupNotifyMode>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastMessageId?: string;
  lastMessagePreview?: string;
  lastMessageAt?: string;
  lastMessageSenderId?: string;
}

export interface NormalChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  senderAhUid: string;
  senderDisplayName: string;
  senderAvatarUrl: string;
  content: string;
  callMeta?: NormalChatCallMeta;
  attachments: NormalChatAttachment[];
  replyToId?: string | null;
  replyToPreview?: string | null;
  forwardedFrom?: string | null;
  mentionedTraderIds?: string[];
  deliveredTo: string[]; // traderIds
  readBy: string[]; // traderIds
  reactions: Record<string, string[]>;
  createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  deletedBy?: string | null;
}

export interface NormalChatConfig {
  enabled: boolean;
  dmEnabled: boolean;
  groupsEnabled: boolean;
  maxFileSizeMb: number;
  disabledMessage: string;
  updatedAt: string;
}

export interface NormalChatUserRestriction {
  traderId: string;
  muted: boolean;
  blocked: boolean;
  reason: string;
  updatedBy: string;
  updatedAt: string;
}

interface NormalChatDb {
  config: NormalChatConfig;
  conversations: NormalChatConversation[];
  messages: NormalChatMessage[];
  attachments: Record<string, NormalChatAttachment>;
  restrictions: Record<string, NormalChatUserRestriction>;
}

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.join(process.cwd(), '.data'));
const DB_FILE = path.join(DATA_DIR, 'normal_chat.json');
const DB_BAK_FILE = path.join(DATA_DIR, 'normal_chat.json.bak');
export const NORMAL_CHAT_MEDIA_DIR = path.join(DATA_DIR, 'normal_chat_media');

function nowIso() {
  return new Date().toISOString();
}

export function normalizeGroupSettings(raw?: Partial<GroupSettings> | null): GroupSettings {
  const privacy: GroupPrivacyMode = raw?.privacy === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE';
  const sendMode: GroupSendMode =
    raw?.sendMode === 'ADMINS_ONLY' || raw?.sendMode === 'SELECTED_MEMBERS'
      ? raw.sendMode
      : 'EVERYONE';
  return {
    privacy,
    requireApproval: Boolean(raw?.requireApproval),
    sendMode,
    allowedSenderIds: Array.isArray(raw?.allowedSenderIds)
      ? Array.from(new Set(raw!.allowedSenderIds.map((x) => String(x).trim()).filter(Boolean)))
      : [],
    permissions: {
      ...DEFAULT_GROUP_MEDIA_PERMISSIONS,
      ...(raw?.permissions || {}),
    },
  };
}

function hydrateConversation(conv: NormalChatConversation): NormalChatConversation {
  if (conv.type !== 'GROUP') return conv;
  const isOfficial = Boolean(conv.isOfficial || conv.id === OFFICIAL_GROUP_ID);
  const ownerId = conv.ownerId || conv.createdBy;
  const adminIds = Array.from(new Set([...(ownerId ? [ownerId] : []), ...(conv.adminIds || [])])).filter((id) =>
    conv.memberIds.includes(id)
  );
  return {
    ...conv,
    isOfficial,
    locked: Boolean(conv.locked),
    isPaid: Boolean(conv.isPaid),
    paidPriceLabel: typeof conv.paidPriceLabel === 'string' ? conv.paidPriceLabel : '',
    paidUserIds: Array.isArray(conv.paidUserIds)
      ? Array.from(new Set(conv.paidUserIds.map((x) => String(x).trim()).filter(Boolean)))
      : [],
    paidAhUids: Array.isArray(conv.paidAhUids)
      ? Array.from(new Set(conv.paidAhUids.map((x) => String(x).trim().toUpperCase()).filter(Boolean)))
      : [],
    avatarUrl: isOfficial && !conv.avatarUrl ? '/pwa-192x192.png' : conv.avatarUrl,
    ownerId,
    adminIds,
    restrictedMemberIds: Array.isArray(conv.restrictedMemberIds)
      ? conv.restrictedMemberIds.filter((id) => id !== ownerId && conv.memberIds.includes(id))
      : [],
    pinnedMessageId: conv.pinnedMessageId ?? null,
    inviteLink: conv.inviteLink ?? null,
    joinRequests: Array.isArray(conv.joinRequests) ? conv.joinRequests : [],
    settings: normalizeGroupSettings(conv.settings),
    userNotifyPrefs: conv.userNotifyPrefs && typeof conv.userNotifyPrefs === 'object' ? conv.userNotifyPrefs : {},
  };
}

function defaultDb(): NormalChatDb {
  return {
    config: {
      enabled: true,
      dmEnabled: true,
      groupsEnabled: true,
      maxFileSizeMb: 20,
      disabledMessage: 'Normal Chat is temporarily disabled by the administrator.',
      updatedAt: nowIso(),
    },
    conversations: [],
    messages: [],
    attachments: {},
    restrictions: {},
  };
}

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(NORMAL_CHAT_MEDIA_DIR)) fs.mkdirSync(NORMAL_CHAT_MEDIA_DIR, { recursive: true });
}

let db: NormalChatDb = loadDb();

function loadDb(): NormalChatDb {
  ensureDirs();
  for (const fp of [DB_FILE, DB_BAK_FILE]) {
    try {
      if (!fs.existsSync(fp)) continue;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as Partial<NormalChatDb>;
      if (parsed && typeof parsed === 'object') {
        const base = defaultDb();
        return {
          config: { ...base.config, ...(parsed.config || {}) },
          conversations: Array.isArray(parsed.conversations)
            ? parsed.conversations.map(hydrateConversation)
            : [],
          messages: Array.isArray(parsed.messages) ? parsed.messages : [],
          attachments: parsed.attachments && typeof parsed.attachments === 'object' ? parsed.attachments : {},
          restrictions: parsed.restrictions && typeof parsed.restrictions === 'object' ? parsed.restrictions : {},
        };
      }
    } catch {
      // fallback to backup
    }
  }
  return defaultDb();
}

function saveDb() {
  ensureDirs();
  const payload = JSON.stringify(db, null, 2);
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, payload);
  if (fs.existsSync(DB_FILE)) {
    try {
      fs.copyFileSync(DB_FILE, DB_BAK_FILE);
    } catch {
      // ignore backup failure
    }
  }
  fs.renameSync(tmp, DB_FILE);
}

export function getMemberGroupRole(conv: NormalChatConversation, traderId: string): GroupRole | null {
  if (conv.type !== 'GROUP' || !conv.memberIds.includes(traderId)) return null;
  const ownerId = conv.ownerId || conv.createdBy;
  if (ownerId === traderId) return 'OWNER';
  if (conv.adminIds.includes(traderId)) return 'ADMIN';
  if ((conv.restrictedMemberIds || []).includes(traderId)) return 'RESTRICTED';
  return 'MEMBER';
}

export function isGroupOwnerOrAdmin(conv: NormalChatConversation, traderId: string, isPlatformAdmin = false): boolean {
  if (isPlatformAdmin) return true;
  if (conv.type !== 'GROUP') return false;
  const role = getMemberGroupRole(conv, traderId);
  return role === 'OWNER' || role === 'ADMIN';
}

export function isGroupOwner(conv: NormalChatConversation, traderId: string, isPlatformAdmin = false): boolean {
  if (isPlatformAdmin) return true;
  if (conv.type !== 'GROUP') return false;
  return (conv.ownerId || conv.createdBy) === traderId;
}

export function hasGroupPaidAccess(
  conv: NormalChatConversation,
  traderId: string,
  ahUid = '',
  isPlatformAdmin = false
): boolean {
  if (conv.type !== 'GROUP' || !conv.isPaid) return true;
  if (isPlatformAdmin) return true;
  if (isGroupOwnerOrAdmin(conv, traderId, false)) return true;
  if ((conv.paidUserIds || []).includes(traderId)) return true;
  const cleanUid = ahUid.trim().toUpperCase();
  if (cleanUid && (conv.paidAhUids || []).map((x) => x.toUpperCase()).includes(cleanUid)) return true;
  return false;
}

export function ensureOfficialGroupAndMember(
  traderId?: string,
  allTraderIds: string[] = []
): NormalChatConversation {
  let idx = db.conversations.findIndex((c) => c.id === OFFICIAL_GROUP_ID);
  const ts = nowIso();
  const seedMembers = Array.from(
    new Set([
      ...(traderId ? [traderId] : []),
      ...allTraderIds.map((x) => String(x || '').trim()).filter(Boolean),
    ])
  );

  if (idx < 0) {
    const conv: NormalChatConversation = hydrateConversation({
      id: OFFICIAL_GROUP_ID,
      type: 'GROUP',
      title: 'AH TRADING Official',
      description: 'Official AH TRADING community group. All registered traders join automatically.',
      avatarUrl: '/pwa-192x192.png',
      isOfficial: true,
      locked: false,
      isPaid: false,
      paidPriceLabel: '',
      paidUserIds: [],
      paidAhUids: [],
      memberIds: seedMembers,
      adminIds: [],
      ownerId: 'ADMIN',
      restrictedMemberIds: [],
      pinnedMessageId: null,
      inviteLink: null,
      joinRequests: [],
      settings: normalizeGroupSettings({
        privacy: 'PUBLIC',
        requireApproval: false,
        sendMode: 'EVERYONE',
      }),
      userNotifyPrefs: {},
      createdBy: 'ADMIN',
      createdAt: ts,
      updatedAt: ts,
    });
    db.conversations.unshift(conv);
    saveDb();
    return conv;
  }

  const current = db.conversations[idx];
  const memberSet = new Set(current.memberIds);
  let changed = false;
  if (!current.isOfficial) {
    current.isOfficial = true;
    changed = true;
  }
  if (!current.avatarUrl) {
    current.avatarUrl = '/pwa-192x192.png';
    changed = true;
  }
  for (const id of seedMembers) {
    if (!memberSet.has(id)) {
      memberSet.add(id);
      changed = true;
    }
  }
  if (changed) {
    current.memberIds = Array.from(memberSet);
    current.updatedAt = ts;
    db.conversations[idx] = hydrateConversation(current);
    saveDb();
  }
  return hydrateConversation(db.conversations[idx]);
}

export function updateGroupAdminControls(
  conversationId: string,
  patch: {
    title?: string;
    description?: string;
    avatarUrl?: string;
    locked?: boolean;
    isPaid?: boolean;
    paidPriceLabel?: string;
    paidUserIds?: string[];
    paidAhUids?: string[];
    adminIds?: string[];
    ownerId?: string;
    privacy?: GroupPrivacyMode;
    sendMode?: GroupSendMode;
  }
): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const current = hydrateConversation(db.conversations[idx]);
  const prevSettings = normalizeGroupSettings(current.settings);

  const nextSettings = normalizeGroupSettings({
    ...prevSettings,
    ...(patch.privacy ? { privacy: patch.privacy } : {}),
    ...(patch.sendMode ? { sendMode: patch.sendMode } : {}),
  });

  const nextOwnerId =
    typeof patch.ownerId === 'string' && patch.ownerId.trim()
      ? patch.ownerId.trim()
      : current.ownerId || current.createdBy;

  const nextMemberSet = new Set(current.memberIds);
  if (Array.isArray(patch.adminIds)) {
    for (const aid of patch.adminIds) {
      if (aid && aid !== 'ADMIN') nextMemberSet.add(aid);
    }
  }
  if (nextOwnerId && nextOwnerId !== 'ADMIN') {
    nextMemberSet.add(nextOwnerId);
  }

  const next: NormalChatConversation = {
    ...current,
    ...(typeof patch.title === 'string' && patch.title.trim().length >= 2
      ? { title: patch.title.trim().slice(0, 64) }
      : {}),
    ...(typeof patch.description === 'string'
      ? { description: patch.description.trim().slice(0, 320) }
      : {}),
    ...(typeof patch.avatarUrl === 'string'
      ? { avatarUrl: patch.avatarUrl.trim().slice(0, 500) }
      : {}),
    ...(typeof patch.locked === 'boolean' ? { locked: patch.locked } : {}),
    ...(typeof patch.isPaid === 'boolean' ? { isPaid: patch.isPaid } : {}),
    ...(typeof patch.paidPriceLabel === 'string'
      ? { paidPriceLabel: patch.paidPriceLabel.trim().slice(0, 60) }
      : {}),
    ...(Array.isArray(patch.paidUserIds)
      ? { paidUserIds: Array.from(new Set(patch.paidUserIds.map((x) => String(x).trim()).filter(Boolean))) }
      : {}),
    ...(Array.isArray(patch.paidAhUids)
      ? {
          paidAhUids: Array.from(
            new Set(patch.paidAhUids.map((x) => String(x).trim().toUpperCase()).filter(Boolean))
          ),
        }
      : {}),
    ownerId: nextOwnerId,
    memberIds: Array.from(nextMemberSet),
    adminIds: Array.isArray(patch.adminIds)
      ? Array.from(new Set(patch.adminIds.map((x) => String(x).trim()).filter(Boolean)))
      : current.adminIds,
    settings: nextSettings,
    updatedAt: nowIso(),
  };
  db.conversations[idx] = hydrateConversation(next);
  saveDb();
  return db.conversations[idx];
}

export function getNormalChatConfig(): NormalChatConfig {
  return { ...db.config };
}

export function updateNormalChatConfig(patch: Partial<NormalChatConfig>): NormalChatConfig {
  db.config = {
    ...db.config,
    ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
    ...(typeof patch.dmEnabled === 'boolean' ? { dmEnabled: patch.dmEnabled } : {}),
    ...(typeof patch.groupsEnabled === 'boolean' ? { groupsEnabled: patch.groupsEnabled } : {}),
    ...(typeof patch.maxFileSizeMb === 'number' && Number.isFinite(patch.maxFileSizeMb)
      ? { maxFileSizeMb: Math.max(1, Math.min(50, Math.round(patch.maxFileSizeMb))) }
      : {}),
    ...(typeof patch.disabledMessage === 'string'
      ? { disabledMessage: patch.disabledMessage.trim().slice(0, 240) }
      : {}),
    updatedAt: nowIso(),
  };
  saveDb();
  return { ...db.config };
}

export function getUserChatRestriction(traderId: string): NormalChatUserRestriction | null {
  return db.restrictions[traderId] || null;
}

export function listAllChatRestrictions(): NormalChatUserRestriction[] {
  return Object.values(db.restrictions);
}

export function setUserChatRestriction(input: {
  traderId: string;
  muted?: boolean;
  blocked?: boolean;
  reason?: string;
  updatedBy: string;
}): NormalChatUserRestriction {
  const prev = db.restrictions[input.traderId];
  const next: NormalChatUserRestriction = {
    traderId: input.traderId,
    muted: typeof input.muted === 'boolean' ? input.muted : prev?.muted || false,
    blocked: typeof input.blocked === 'boolean' ? input.blocked : prev?.blocked || false,
    reason: typeof input.reason === 'string' ? input.reason.trim().slice(0, 200) : prev?.reason || '',
    updatedBy: input.updatedBy,
    updatedAt: nowIso(),
  };
  db.restrictions[input.traderId] = next;
  saveDb();
  return next;
}

export function getOrCreateDmConversation(traderA: string, traderB: string): NormalChatConversation {
  const sorted = [traderA, traderB].sort();
  const existing = db.conversations.find(
    (c) =>
      c.type === 'DM' &&
      c.memberIds.length === 2 &&
      c.memberIds[0] === sorted[0] &&
      c.memberIds[1] === sorted[1]
  );
  if (existing) return existing;

  const ts = nowIso();
  const conv: NormalChatConversation = {
    id: `dm_${crypto.randomBytes(8).toString('hex')}`,
    type: 'DM',
    title: '',
    memberIds: sorted,
    adminIds: [],
    createdBy: traderA,
    createdAt: ts,
    updatedAt: ts,
  };
  db.conversations.unshift(conv);
  saveDb();
  return conv;
}

export function createGroupConversation(input: {
  creatorId: string;
  title: string;
  description?: string;
  memberIds: string[];
  privacy?: GroupPrivacyMode;
  requireApproval?: boolean;
}): NormalChatConversation {
  const uniqueMembers = Array.from(new Set([input.creatorId, ...input.memberIds.filter(Boolean)]));
  const ts = nowIso();
  const conv: NormalChatConversation = hydrateConversation({
    id: `grp_${crypto.randomBytes(8).toString('hex')}`,
    type: 'GROUP',
    title: input.title.trim().slice(0, 64),
    description: (input.description || '').trim().slice(0, 320),
    memberIds: uniqueMembers,
    adminIds: [input.creatorId],
    ownerId: input.creatorId,
    restrictedMemberIds: [],
    pinnedMessageId: null,
    inviteLink: null,
    joinRequests: [],
    settings: normalizeGroupSettings({
      privacy: input.privacy === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE',
      requireApproval: Boolean(input.requireApproval),
    }),
    userNotifyPrefs: {},
    createdBy: input.creatorId,
    createdAt: ts,
    updatedAt: ts,
  });
  db.conversations.unshift(conv);
  saveDb();
  return conv;
}

export function getConversationById(id: string): NormalChatConversation | null {
  const found = db.conversations.find((c) => c.id === id);
  return found ? hydrateConversation(found) : null;
}

export function getGroupByInviteCode(code: string): NormalChatConversation | null {
  const clean = code.trim();
  if (!clean) return null;
  const found = db.conversations.find(
    (c) =>
      c.type === 'GROUP' &&
      c.inviteLink &&
      c.inviteLink.code === clean &&
      (!c.inviteLink.expiresAt || Date.parse(c.inviteLink.expiresAt) > Date.now())
  );
  return found ? hydrateConversation(found) : null;
}

export function listPublicGroups(query = ''): NormalChatConversation[] {
  const q = query.trim().toLowerCase();
  return db.conversations
    .filter((c) => {
      if (c.type !== 'GROUP') return false;
      const settings = normalizeGroupSettings(c.settings);
      if (settings.privacy !== 'PUBLIC') return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        (c.description || '').toLowerCase().includes(q)
      );
    })
    .map(hydrateConversation)
    .sort((a, b) => b.memberIds.length - a.memberIds.length);
}

export function listConversationsForUser(traderId: string): NormalChatConversation[] {
  return db.conversations
    .filter((c) => c.memberIds.includes(traderId))
    .map(hydrateConversation)
    .sort((a, b) => (b.lastMessageAt || b.updatedAt).localeCompare(a.lastMessageAt || a.updatedAt));
}

export function listAllConversationsAdmin(): NormalChatConversation[] {
  return db.conversations
    .map(hydrateConversation)
    .sort((a, b) => (b.lastMessageAt || b.updatedAt).localeCompare(a.lastMessageAt || a.updatedAt));
}

export function updateGroupDetailsAndSettings(
  conversationId: string,
  patch: {
    title?: string;
    description?: string;
    avatarUrl?: string;
    privacy?: GroupPrivacyMode;
    requireApproval?: boolean;
    sendMode?: GroupSendMode;
    allowedSenderIds?: string[];
    permissions?: Partial<GroupMediaPermissions>;
  }
): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const current = hydrateConversation(db.conversations[idx]);
  const prevSettings = normalizeGroupSettings(current.settings);

  const nextSettings = normalizeGroupSettings({
    privacy: patch.privacy ?? prevSettings.privacy,
    requireApproval:
      typeof patch.requireApproval === 'boolean' ? patch.requireApproval : prevSettings.requireApproval,
    sendMode: patch.sendMode ?? prevSettings.sendMode,
    allowedSenderIds:
      patch.allowedSenderIds !== undefined ? patch.allowedSenderIds : prevSettings.allowedSenderIds,
    permissions: {
      ...prevSettings.permissions,
      ...(patch.permissions || {}),
    },
  });

  const next: NormalChatConversation = hydrateConversation({
    ...current,
    ...(typeof patch.title === 'string' && patch.title.trim().length >= 2
      ? { title: patch.title.trim().slice(0, 64) }
      : {}),
    ...(typeof patch.description === 'string'
      ? { description: patch.description.trim().slice(0, 320) }
      : {}),
    ...(typeof patch.avatarUrl === 'string'
      ? { avatarUrl: patch.avatarUrl.trim().slice(0, 400) }
      : {}),
    settings: nextSettings,
    updatedAt: nowIso(),
  });

  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function generateGroupInviteLink(
  conversationId: string,
  createdBy: string,
  expiresHours?: number
): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const current = hydrateConversation(db.conversations[idx]);
  const expiresAt =
    typeof expiresHours === 'number' && expiresHours > 0
      ? new Date(Date.now() + expiresHours * 3600_000).toISOString()
      : null;
  const next: NormalChatConversation = {
    ...current,
    inviteLink: {
      code: `AHG-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
      createdBy,
      createdAt: nowIso(),
      expiresAt,
    },
    updatedAt: nowIso(),
  };
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function revokeGroupInviteLink(conversationId: string): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const current = hydrateConversation(db.conversations[idx]);
  const next: NormalChatConversation = {
    ...current,
    inviteLink: null,
    updatedAt: nowIso(),
  };
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function addGroupJoinRequest(
  conversationId: string,
  traderId: string,
  note = ''
): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const current = hydrateConversation(db.conversations[idx]);
  if (current.memberIds.includes(traderId)) return current;
  const existingReqs = (current.joinRequests || []).filter((r) => r.traderId !== traderId);
  const next: NormalChatConversation = {
    ...current,
    joinRequests: [
      ...existingReqs,
      { traderId, requestedAt: nowIso(), note: note.trim().slice(0, 140) },
    ],
    updatedAt: nowIso(),
  };
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function resolveGroupJoinRequest(
  conversationId: string,
  traderId: string,
  approve: boolean
): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const current = hydrateConversation(db.conversations[idx]);
  const nextReqs = (current.joinRequests || []).filter((r) => r.traderId !== traderId);
  const nextMembers = approve
    ? Array.from(new Set([...current.memberIds, traderId]))
    : current.memberIds;
  const next: NormalChatConversation = hydrateConversation({
    ...current,
    memberIds: nextMembers,
    joinRequests: nextReqs,
    updatedAt: nowIso(),
  });
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function addMembersToGroup(conversationId: string, newMemberIds: string[]): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const conv = hydrateConversation(db.conversations[idx]);
  const set = new Set(conv.memberIds);
  for (const id of newMemberIds) {
    if (id) set.add(id);
  }
  const nextReqs = (conv.joinRequests || []).filter((r) => !set.has(r.traderId));
  const next = hydrateConversation({
    ...conv,
    memberIds: Array.from(set),
    joinRequests: nextReqs,
    updatedAt: nowIso(),
  });
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function removeMemberFromGroup(conversationId: string, memberId: string): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const conv = hydrateConversation(db.conversations[idx]);
  const nextMembers = conv.memberIds.filter((id) => id !== memberId);
  const nextAdmins = conv.adminIds.filter((id) => id !== memberId);
  const nextRestricted = (conv.restrictedMemberIds || []).filter((id) => id !== memberId);

  let nextOwner = conv.ownerId || conv.createdBy;
  if (nextOwner === memberId) {
    nextOwner = nextAdmins[0] || nextMembers[0] || '';
  }

  if (nextMembers.length === 0) {
    if (conv.id === OFFICIAL_GROUP_ID || conv.isOfficial) {
      return conv;
    }
    db.conversations.splice(idx, 1);
    saveDb();
    return null;
  }

  const next = hydrateConversation({
    ...conv,
    ownerId: nextOwner,
    memberIds: nextMembers,
    adminIds: Array.from(new Set(nextOwner ? [nextOwner, ...nextAdmins] : nextAdmins)),
    restrictedMemberIds: nextRestricted,
    updatedAt: nowIso(),
  });
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function updateGroupMemberRole(
  conversationId: string,
  targetTraderId: string,
  action: 'PROMOTE_ADMIN' | 'DEMOTE_ADMIN' | 'RESTRICT' | 'UNRESTRICT' | 'TRANSFER_OWNERSHIP'
): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const conv = hydrateConversation(db.conversations[idx]);
  if (!conv.memberIds.includes(targetTraderId)) return null;

  const ownerId = conv.ownerId || conv.createdBy;
  let adminIds = [...conv.adminIds];
  let restricted = [...(conv.restrictedMemberIds || [])];
  let nextOwnerId = ownerId;

  if (action === 'PROMOTE_ADMIN') {
    restricted = restricted.filter((id) => id !== targetTraderId);
    if (!adminIds.includes(targetTraderId)) adminIds.push(targetTraderId);
  } else if (action === 'DEMOTE_ADMIN') {
    if (targetTraderId === ownerId) return null;
    adminIds = adminIds.filter((id) => id !== targetTraderId);
  } else if (action === 'RESTRICT') {
    if (targetTraderId === ownerId) return null;
    adminIds = adminIds.filter((id) => id !== targetTraderId);
    if (!restricted.includes(targetTraderId)) restricted.push(targetTraderId);
  } else if (action === 'UNRESTRICT') {
    restricted = restricted.filter((id) => id !== targetTraderId);
  } else if (action === 'TRANSFER_OWNERSHIP') {
    nextOwnerId = targetTraderId;
    restricted = restricted.filter((id) => id !== targetTraderId);
    if (!adminIds.includes(targetTraderId)) adminIds.push(targetTraderId);
  }

  const next = hydrateConversation({
    ...conv,
    ownerId: nextOwnerId,
    adminIds,
    restrictedMemberIds: restricted,
    updatedAt: nowIso(),
  });
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function deleteGroupConversation(conversationId: string): NormalChatConversation | null {
  if (conversationId === OFFICIAL_GROUP_ID) return null;
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  if (db.conversations[idx].isOfficial) return null;
  const [removed] = db.conversations.splice(idx, 1);
  db.messages = db.messages.filter((m) => m.conversationId !== conversationId);
  saveDb();
  return removed;
}

export function setGroupPinnedMessage(conversationId: string, messageId: string | null): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const conv = hydrateConversation(db.conversations[idx]);
  if (messageId) {
    const targetMsg = db.messages.find((m) => m.id === messageId && m.conversationId === conversationId && !m.deletedAt);
    if (!targetMsg) return null;
  }
  const next: NormalChatConversation = {
    ...conv,
    pinnedMessageId: messageId,
    updatedAt: nowIso(),
  };
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function setUserGroupNotificationMode(
  conversationId: string,
  traderId: string,
  mode: GroupNotifyMode
): NormalChatConversation | null {
  const idx = db.conversations.findIndex((c) => c.id === conversationId && c.type === 'GROUP');
  if (idx < 0) return null;
  const conv = hydrateConversation(db.conversations[idx]);
  const nextPrefs: Record<string, GroupNotifyMode> = {
    ...(conv.userNotifyPrefs || {}),
    [traderId]: mode,
  };
  const next: NormalChatConversation = {
    ...conv,
    userNotifyPrefs: nextPrefs,
  };
  db.conversations[idx] = next;
  saveDb();
  return next;
}

export function registerNormalChatAttachment(input: {
  kind: NormalChatMediaKind;
  originalName: string;
  storedFileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSec?: number;
  uploadedBy: string;
}): NormalChatAttachment {
  const id = `ncm_${crypto.randomBytes(8).toString('hex')}`;
  const att: NormalChatAttachment = {
    id,
    kind: input.kind,
    originalName: path.basename(input.originalName || 'file').slice(0, 120),
    storedFileName: input.storedFileName,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    durationSec: input.durationSec,
    privateUrl: `/api/chat/media/${encodeURIComponent(id)}`,
    uploadedBy: input.uploadedBy,
    uploadedAt: nowIso(),
  };
  db.attachments[id] = att;
  saveDb();
  return att;
}

export function getNormalChatAttachmentById(id: string): NormalChatAttachment | null {
  return db.attachments[id] || null;
}

export function findMessageByAttachmentId(attachmentId: string): NormalChatMessage | null {
  return db.messages.find((m) => m.attachments.some((a) => a.id === attachmentId)) || null;
}

export function listMessagesForConversation(conversationId: string, limit = 150): NormalChatMessage[] {
  const list = db.messages.filter((m) => m.conversationId === conversationId);
  return list.slice(Math.max(0, list.length - limit));
}

export function getMessageById(messageId: string): NormalChatMessage | null {
  return db.messages.find((m) => m.id === messageId) || null;
}

export function appendNormalChatMessage(input: {
  conversationId: string;
  senderId: string;
  senderAhUid: string;
  senderDisplayName: string;
  senderAvatarUrl: string;
  content: string;
  attachmentIds?: string[];
  forwardedAttachmentIds?: string[];
  replyToId?: string | null;
  forwardedFrom?: string | null;
  mentionedTraderIds?: string[];
  onlineMemberIds?: string[];
}): NormalChatMessage | null {
  const idx = db.conversations.findIndex((c) => c.id === input.conversationId);
  if (idx < 0) return null;
  const conv = db.conversations[idx];

  const attachments: NormalChatAttachment[] = [];
  for (const attId of input.attachmentIds || []) {
    const att = db.attachments[attId];
    if (att && att.uploadedBy === input.senderId) {
      attachments.push(att);
    }
  }
  for (const attId of input.forwardedAttachmentIds || []) {
    const att = db.attachments[attId];
    if (att) attachments.push(att);
  }

  let replyToPreview: string | null = null;
  if (input.replyToId) {
    const target = db.messages.find(
      (m) => m.id === input.replyToId && m.conversationId === input.conversationId
    );
    if (target) {
      replyToPreview = `${target.senderDisplayName}: ${target.deletedAt ? 'Message deleted' : (target.content || '[Media]').slice(0, 80)}`;
    }
  }

  const deliveredSet = new Set<string>([input.senderId]);
  for (const mid of input.onlineMemberIds || []) {
    if (conv.memberIds.includes(mid)) deliveredSet.add(mid);
  }

  const ts = nowIso();
  const msg: NormalChatMessage = {
    id: `nmsg_${crypto.randomBytes(8).toString('hex')}`,
    conversationId: conv.id,
    senderId: input.senderId,
    senderAhUid: input.senderAhUid,
    senderDisplayName: input.senderDisplayName.slice(0, 80),
    senderAvatarUrl: input.senderAvatarUrl.slice(0, 300),
    content: input.content.trim().slice(0, 2000),
    attachments,
    replyToId: input.replyToId || null,
    replyToPreview,
    forwardedFrom: input.forwardedFrom ? input.forwardedFrom.slice(0, 80) : null,
    mentionedTraderIds: Array.isArray(input.mentionedTraderIds)
      ? Array.from(new Set(input.mentionedTraderIds.filter((id) => conv.memberIds.includes(id))))
      : [],
    deliveredTo: Array.from(deliveredSet),
    readBy: [input.senderId],
    reactions: {},
    createdAt: ts,
  };

  db.messages.push(msg);
  if (db.messages.length > 20_000) {
    db.messages = db.messages.slice(-20_000);
  }

  conv.lastMessageId = msg.id;
  conv.lastMessageSenderId = msg.senderId;
  conv.lastMessageAt = ts;
  conv.lastMessagePreview = msg.content
    ? msg.content.slice(0, 100)
    : msg.attachments[0]?.kind === 'VOICE' ||
      String(msg.attachments[0]?.mimeType || '').toLowerCase().startsWith('audio/') ||
      /^voice[-_]/i.test(msg.attachments[0]?.originalName || '')
    ? '🎤 Voice message'
    : msg.attachments[0]?.kind === 'IMAGE'
    ? '📷 Photo'
    : msg.attachments[0]?.kind === 'VIDEO'
    ? '🎬 Video'
    : '📎 File attachment';
  conv.updatedAt = ts;
  saveDb();
  return msg;
}

export function markConversationDeliveredAndRead(input: {
  conversationId: string;
  readerId: string;
  markRead: boolean;
}): { updatedMessageIds: string[] } {
  const updated: string[] = [];
  for (const m of db.messages) {
    if (m.conversationId !== input.conversationId) continue;
    let changed = false;
    if (!m.deliveredTo.includes(input.readerId)) {
      m.deliveredTo.push(input.readerId);
      changed = true;
    }
    if (input.markRead && !m.readBy.includes(input.readerId)) {
      m.readBy.push(input.readerId);
      changed = true;
    }
    if (changed) updated.push(m.id);
  }
  if (updated.length > 0) saveDb();
  return { updatedMessageIds: updated };
}

export function getUnreadCountForUser(conversationId: string, traderId: string): number {
  let count = 0;
  for (const m of db.messages) {
    if (
      m.conversationId === conversationId &&
      !m.deletedAt &&
      m.senderId !== traderId &&
      !m.readBy.includes(traderId)
    ) {
      count++;
    }
  }
  return count;
}

export function editNormalChatMessage(messageId: string, editorId: string, content: string): NormalChatMessage | null {
  const msg = getMessageById(messageId);
  if (!msg || msg.deletedAt || msg.senderId !== editorId) return null;
  msg.content = content.trim().slice(0, 2000);
  msg.editedAt = nowIso();
  saveDb();
  return msg;
}

export function deleteNormalChatMessage(messageId: string, actorId: string, canModerate: boolean): NormalChatMessage | null {
  const msg = getMessageById(messageId);
  if (!msg || msg.deletedAt) return null;
  if (!canModerate && msg.senderId !== actorId) return null;
  msg.content = canModerate && msg.senderId !== actorId ? '[Removed by Group Moderator]' : '[Message deleted]';
  msg.attachments = [];
  msg.deletedAt = nowIso();
  msg.deletedBy = actorId;
  saveDb();
  return msg;
}

export function toggleNormalChatReaction(messageId: string, userId: string, emoji: string): NormalChatMessage | null {
  const msg = getMessageById(messageId);
  if (!msg || msg.deletedAt) return null;
  const clean = emoji.slice(0, 8);
  const current = new Set(msg.reactions[clean] || []);
  if (current.has(userId)) current.delete(userId);
  else current.add(userId);
  if (current.size === 0) delete msg.reactions[clean];
  else msg.reactions[clean] = Array.from(current);
  saveDb();
  return msg;
}

export function formatCallDurationShort(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const rem = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(rem).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function getDmCallStats(conversationId: string): {
  totalCalls: number;
  completedCalls: number;
  missedCalls: number;
  totalDurationSec: number;
} {
  let totalCalls = 0;
  let completedCalls = 0;
  let missedCalls = 0;
  let totalDurationSec = 0;
  for (const m of db.messages) {
    if (m.conversationId !== conversationId || !m.callMeta || m.deletedAt) continue;
    totalCalls += 1;
    if (m.callMeta.status === 'COMPLETED') {
      completedCalls += 1;
      totalDurationSec += Math.max(0, Number(m.callMeta.durationSec || 0));
    } else {
      missedCalls += 1;
    }
  }
  return { totalCalls, completedCalls, missedCalls, totalDurationSec };
}

export function recordDirectCallLogMessage(input: {
  callerId: string;
  calleeId: string;
  callerAhUid?: string;
  callerDisplayName?: string;
  callerAvatarUrl?: string;
  mode: 'VOICE' | 'VIDEO';
  status: 'COMPLETED' | 'MISSED' | 'DECLINED' | 'NO_ANSWER';
  durationSec?: number;
}): { conversation: NormalChatConversation; message: NormalChatMessage } {
  const conv = getOrCreateDmConversation(input.callerId, input.calleeId);
  const durationSec = input.status === 'COMPLETED' ? Math.max(0, Math.round(input.durationSec || 0)) : 0;
  const kindLabel = input.mode === 'VIDEO' ? 'Video Call' : 'Voice Call';
  const text =
    input.status === 'COMPLETED'
      ? `${kindLabel} · ${formatCallDurationShort(durationSec)}`
      : input.status === 'DECLINED'
      ? `Declined ${kindLabel}`
      : input.status === 'NO_ANSWER'
      ? `No answer · ${kindLabel}`
      : `Missed ${kindLabel}`;
  const ts = nowIso();
  const msg: NormalChatMessage = {
    id: `nmsg_${crypto.randomBytes(8).toString('hex')}`,
    conversationId: conv.id,
    senderId: input.callerId,
    senderAhUid: input.callerAhUid || '',
    senderDisplayName: (input.callerDisplayName || 'Trader').slice(0, 80),
    senderAvatarUrl: (input.callerAvatarUrl || '').slice(0, 300),
    content: text,
    callMeta: {
      mode: input.mode,
      status: input.status,
      durationSec,
      callerId: input.callerId,
    },
    attachments: [],
    replyToId: null,
    replyToPreview: null,
    forwardedFrom: null,
    mentionedTraderIds: [],
    deliveredTo: [input.callerId, input.calleeId],
    readBy: [input.callerId],
    reactions: {},
    createdAt: ts,
  };
  db.messages.push(msg);
  if (db.messages.length > 20_000) {
    db.messages = db.messages.slice(-20_000);
  }
  const idx = db.conversations.findIndex((c) => c.id === conv.id);
  if (idx >= 0) {
    db.conversations[idx].lastMessageId = msg.id;
    db.conversations[idx].lastMessageSenderId = msg.senderId;
    db.conversations[idx].lastMessageAt = ts;
    db.conversations[idx].lastMessagePreview = input.status === 'COMPLETED' ? `📞 ${text}` : `📵 ${text}`;
    db.conversations[idx].updatedAt = ts;
  }
  saveDb();
  return { conversation: idx >= 0 ? hydrateConversation(db.conversations[idx]) : conv, message: msg };
}
