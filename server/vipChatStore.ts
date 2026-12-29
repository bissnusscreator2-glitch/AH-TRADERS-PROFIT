import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  VipChatAttachment,
  VipChatMediaKind,
  VipChatMemberControlRow,
  VipChatMessageRecord,
  VipChatSenderRole,
  VipChatUserUsageSummary,
  VipGroupMessageRecord,
  VipMembershipTier,
} from '../src/types/admin.ts';
import {
  findVipMemberByIdentity,
  getOrAssignAhUid,
  getTraderAccountById,
  getUserProfile,
  listTraderAccounts,
  listVipMembers,
} from './store.ts';
import { evaluateUserFeatureEntitlement, isTraderSuspended } from './adminCenterStore.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'vip_chat_store.json');

// Private authenticated media storage — NEVER exposed under public /uploads/!
export const VIP_PRIVATE_MEDIA_DIR = path.join(DATA_DIR, 'vip_private_media');

export interface VipPrivateMediaRecord {
  id: string;
  storedFileName: string;
  originalName: string;
  mimeType: string;
  kind: VipChatMediaKind;
  sizeBytes: number;
  durationSec?: number;
  uploaderTraderId: string;
  uploaderAhUid: string;
  uploaderDisplayName: string;
  roomId: string;
  createdAt: string;
  deletedAt?: string | null;
}

export interface MemberControlOverride {
  traderId: string;
  ahUid: string;
  membershipTier: VipMembershipTier;
  accountLocked: boolean;
  isTeamMember: boolean;
  aiAccessExplicit: 'DEFAULT' | 'ALLOW' | 'LOCK';
  vipChatExplicit: 'DEFAULT' | 'ALLOW' | 'LOCK';
  customPermissions: Record<string, boolean>;
  updatedAt: string;
  updatedBy: string;
}

interface VipChatDiskState {
  messagesByTrader: Record<string, VipChatMessageRecord[]>;
  lastMessageAtByTrader: Record<string, string>;
  totalMessages: number;
  groupMessages: VipGroupMessageRecord[];
  privateMediaById: Record<string, VipPrivateMediaRecord>;
  memberControlsByTrader: Record<string, MemberControlOverride>;
  aiEnabledOverride: boolean | null; // Explicit server-persisted master switch (survives restarts)
  groupChatEnabledOverride: boolean | null;
  maxFileSizeMb: number;
}

let state: VipChatDiskState = loadStore();
let writeTimer: ReturnType<typeof setTimeout> | null = null;
const inFlightAiReplies = new Set<string>();
const presenceByAhUid = new Map<
  string,
  { ahUid: string; traderId: string; displayName: string; role: VipChatSenderRole; lastSeenAtMs: number }
>();

export function ensureVipPrivateMediaDir(): void {
  if (!fs.existsSync(VIP_PRIVATE_MEDIA_DIR)) {
    fs.mkdirSync(VIP_PRIVATE_MEDIA_DIR, { recursive: true, mode: 0o700 });
  }
}

function loadStore(): VipChatDiskState {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return {
        messagesByTrader: {},
        lastMessageAtByTrader: {},
        totalMessages: 0,
        groupMessages: [],
        privateMediaById: {},
        memberControlsByTrader: {},
        aiEnabledOverride: true,
        groupChatEnabledOverride: true,
        maxFileSizeMb: 25,
      };
    }
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<VipChatDiskState>;
    return {
      messagesByTrader:
        raw.messagesByTrader && typeof raw.messagesByTrader === 'object' ? raw.messagesByTrader : {},
      lastMessageAtByTrader:
        raw.lastMessageAtByTrader && typeof raw.lastMessageAtByTrader === 'object'
          ? raw.lastMessageAtByTrader
          : {},
      totalMessages: typeof raw.totalMessages === 'number' ? raw.totalMessages : 0,
      groupMessages: Array.isArray(raw.groupMessages) ? raw.groupMessages : [],
      privateMediaById:
        raw.privateMediaById && typeof raw.privateMediaById === 'object' ? raw.privateMediaById : {},
      memberControlsByTrader:
        raw.memberControlsByTrader && typeof raw.memberControlsByTrader === 'object'
          ? raw.memberControlsByTrader
          : {},
      aiEnabledOverride: typeof raw.aiEnabledOverride === 'boolean' ? raw.aiEnabledOverride : true,
      groupChatEnabledOverride:
        typeof raw.groupChatEnabledOverride === 'boolean' ? raw.groupChatEnabledOverride : true,
      maxFileSizeMb:
        typeof raw.maxFileSizeMb === 'number' && Number.isFinite(raw.maxFileSizeMb)
          ? Math.max(1, Math.min(50, raw.maxFileSizeMb))
          : 25,
    };
  } catch {
    return {
      messagesByTrader: {},
      lastMessageAtByTrader: {},
      totalMessages: 0,
      groupMessages: [],
      privateMediaById: {},
      memberControlsByTrader: {},
      aiEnabledOverride: true,
      groupChatEnabledOverride: true,
      maxFileSizeMb: 25,
    };
  }
}

export function flushVipChatStoreSync(): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, STORE_PATH);
  } catch {
    // Non-fatal disk write error
  }
}

function scheduleSave(): void {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    flushVipChatStoreSync();
  }, 120);
  writeTimer.unref?.();
}

// === MASTER AI SWITCH (Strictly Admin-Controlled) ===

export function isVipGroupAiEnabled(): boolean {
  return state.aiEnabledOverride !== false;
}

export function setVipGroupAiEnabled(enabled: boolean): boolean {
  state.aiEnabledOverride = Boolean(enabled);
  scheduleSave();
  return state.aiEnabledOverride;
}

export function isVipGroupChatEnabled(): boolean {
  return state.groupChatEnabledOverride !== false;
}

export function setVipGroupChatEnabled(enabled: boolean): boolean {
  state.groupChatEnabledOverride = Boolean(enabled);
  scheduleSave();
  return state.groupChatEnabledOverride;
}

export function getVipMaxFileSizeMb(): number {
  return state.maxFileSizeMb;
}

export function setVipMaxFileSizeMb(mb: number): number {
  state.maxFileSizeMb = Math.max(1, Math.min(50, Math.round(Number(mb) || 25)));
  scheduleSave();
  return state.maxFileSizeMb;
}

// === INDIVIDUAL MEMBER CONTROLS (Strict backend overrides beat membership defaults) ===

export function getMemberControlOverride(traderId: string): MemberControlOverride | null {
  return state.memberControlsByTrader[traderId] || null;
}

export function upsertMemberControlOverride(
  traderId: string,
  ahUid: string,
  patch: Partial<
    Pick<
      MemberControlOverride,
      | 'membershipTier'
      | 'accountLocked'
      | 'isTeamMember'
      | 'aiAccessExplicit'
      | 'vipChatExplicit'
      | 'customPermissions'
    >
  >,
  adminUid: string
): MemberControlOverride {
  const existing = state.memberControlsByTrader[traderId];
  const next: MemberControlOverride = {
    traderId,
    ahUid,
    membershipTier: patch.membershipTier || existing?.membershipTier || 'FREE',
    accountLocked:
      typeof patch.accountLocked === 'boolean' ? patch.accountLocked : existing?.accountLocked || false,
    isTeamMember:
      typeof patch.isTeamMember === 'boolean' ? patch.isTeamMember : existing?.isTeamMember || false,
    aiAccessExplicit: patch.aiAccessExplicit || existing?.aiAccessExplicit || 'DEFAULT',
    vipChatExplicit: patch.vipChatExplicit || existing?.vipChatExplicit || 'DEFAULT',
    customPermissions: {
      ...(existing?.customPermissions || {}),
      ...(patch.customPermissions || {}),
    },
    updatedAt: new Date().toISOString(),
    updatedBy: adminUid,
  };
  state.memberControlsByTrader[traderId] = next;
  scheduleSave();
  return { ...next, customPermissions: { ...next.customPermissions } };
}

export function resolveEffectiveMemberAccess(params: {
  traderId: string;
  isAdmin: boolean;
}): {
  ahUid: string;
  membershipTier: VipMembershipTier;
  accountLocked: boolean;
  accountSuspended: boolean;
  isTeamMember: boolean;
  vipChatAllowed: boolean;
  aiAccessAllowed: boolean;
  role: VipChatSenderRole;
  blockReason: string | null;
} {
  const ahUid = getOrAssignAhUid(params.traderId);
  if (params.isAdmin) {
    return {
      ahUid,
      membershipTier: 'VIP',
      accountLocked: false,
      accountSuspended: false,
      isTeamMember: true,
      vipChatAllowed: true,
      aiAccessAllowed: true,
      role: 'ADMIN',
      blockReason: null,
    };
  }

  const susp = isTraderSuspended(params.traderId);
  const ov = state.memberControlsByTrader[params.traderId] || null;
  const vipRecord = findVipMemberByIdentity(params.traderId);
  const membershipTier: VipMembershipTier =
    ov?.membershipTier || (vipRecord ? 'VIP' : 'FREE');
  const accountLocked = Boolean(ov?.accountLocked);
  const isTeamMember = Boolean(ov?.isTeamMember);

  if (susp.suspended) {
    return {
      ahUid,
      membershipTier,
      accountLocked,
      accountSuspended: true,
      isTeamMember,
      vipChatAllowed: false,
      aiAccessAllowed: false,
      role: isTeamMember ? 'TEAM' : 'VIP_USER',
      blockReason: susp.reason || 'Account suspended by Administrator.',
    };
  }
  if (accountLocked) {
    return {
      ahUid,
      membershipTier,
      accountLocked: true,
      accountSuspended: false,
      isTeamMember,
      vipChatAllowed: false,
      aiAccessAllowed: false,
      role: isTeamMember ? 'TEAM' : 'VIP_USER',
      blockReason: 'Account locked by Administrator.',
    };
  }

  // Individual explicit overrides strictly override general membership defaults
  const baseVipEval = evaluateUserFeatureEntitlement({
    traderId: params.traderId,
    featureId: 'vip_chat',
    isAdmin: false,
    vipMember: vipRecord,
  });
  const baseAiEval = evaluateUserFeatureEntitlement({
    traderId: params.traderId,
    featureId: 'ai_market_analysis',
    isAdmin: false,
    vipMember: vipRecord,
  });

  const vipChatAllowed =
    ov?.vipChatExplicit === 'LOCK'
      ? false
      : ov?.vipChatExplicit === 'ALLOW'
      ? isVipGroupChatEnabled()
      : isVipGroupChatEnabled() && (baseVipEval.allowed || membershipTier === 'VIP' || isTeamMember);

  const aiAccessAllowed =
    ov?.aiAccessExplicit === 'LOCK'
      ? false
      : ov?.aiAccessExplicit === 'ALLOW'
      ? true
      : baseAiEval.allowed || membershipTier === 'PAID' || membershipTier === 'VIP' || isTeamMember;

  return {
    ahUid,
    membershipTier,
    accountLocked: false,
    accountSuspended: false,
    isTeamMember,
    vipChatAllowed,
    aiAccessAllowed,
    role: isTeamMember ? 'TEAM' : 'VIP_USER',
    blockReason: vipChatAllowed
      ? null
      : !isVipGroupChatEnabled()
      ? 'VIP Group Chat is currently disabled by Administrator.'
      : baseVipEval.bannerMessage || 'VIP Chat access requires administrator authorization.',
  };
}

// === PRESENCE ===

export function touchMemberPresence(
  ahUid: string,
  traderId: string,
  displayName: string,
  role: VipChatSenderRole
): void {
  presenceByAhUid.set(ahUid, {
    ahUid,
    traderId,
    displayName,
    role,
    lastSeenAtMs: Date.now(),
  });
}

export function getVipChatOnlineMembers(): Array<{
  ahUid: string;
  displayName: string;
  role: VipChatSenderRole;
  online: boolean;
  lastSeenAt: string;
}> {
  const cutoff = Date.now() - 90_000;
  const rows: Array<{
    ahUid: string;
    displayName: string;
    role: VipChatSenderRole;
    online: boolean;
    lastSeenAt: string;
  }> = [];
  for (const [uid, entry] of presenceByAhUid.entries()) {
    if (entry.lastSeenAtMs < Date.now() - 15 * 60_000) {
      presenceByAhUid.delete(uid);
      continue;
    }
    rows.push({
      ahUid: entry.ahUid,
      displayName: entry.displayName,
      role: entry.role,
      online: entry.lastSeenAtMs >= cutoff,
      lastSeenAt: new Date(entry.lastSeenAtMs).toISOString(),
    });
  }
  return rows.sort((a, b) => Number(b.online) - Number(a.online));
}

// === GROUP MESSAGES (Server-authoritative, idempotent) ===

export function getVipGroupMessages(limit = 150): VipGroupMessageRecord[] {
  const safeLimit = Math.max(10, Math.min(400, limit));
  return state.groupMessages
    .slice(-safeLimit)
    .map((m) => ({
      ...m,
      reactions: Object.fromEntries(Object.entries(m.reactions || {}).map(([k, v]) => [k, [...v]])),
      attachments: (m.attachments || []).map((a) => ({ ...a })),
    }));
}

export function getVipGroupMessageById(id: string): VipGroupMessageRecord | null {
  const found = state.groupMessages.find((m) => m.id === id);
  return found ? { ...found } : null;
}

export function hasAiReplyForTrigger(triggerMessageId: string): boolean {
  return (
    inFlightAiReplies.has(triggerMessageId) ||
    state.groupMessages.some((m) => m.senderRole === 'AI' && m.aiTriggerMessageId === triggerMessageId)
  );
}

export function beginAiReplyLock(triggerMessageId: string): boolean {
  if (hasAiReplyForTrigger(triggerMessageId)) return false;
  inFlightAiReplies.add(triggerMessageId);
  return true;
}

export function endAiReplyLock(triggerMessageId: string): void {
  inFlightAiReplies.delete(triggerMessageId);
}

export function appendVipGroupMessage(input: {
  clientMsgId?: string;
  senderTraderId: string;
  senderAhUid: string;
  senderDisplayName: string;
  senderRole: VipChatSenderRole;
  content: string;
  replyToId?: string | null;
  attachments?: VipChatAttachment[];
  aiTriggerMessageId?: string | null;
  providerName?: string;
  modelId?: string;
  error?: string;
}): { message: VipGroupMessageRecord; duplicate: boolean } {
  // Idempotency guard against network retries / duplicate broadcasts
  if (input.clientMsgId) {
    const existing = state.groupMessages.find((m) => m.clientMsgId === input.clientMsgId);
    if (existing) return { message: { ...existing }, duplicate: true };
  }
  if (input.senderRole === 'AI' && input.aiTriggerMessageId) {
    const existingAi = state.groupMessages.find(
      (m) => m.senderRole === 'AI' && m.aiTriggerMessageId === input.aiTriggerMessageId
    );
    if (existingAi) return { message: { ...existingAi }, duplicate: true };
  }

  let replyToPreview: string | null = null;
  if (input.replyToId) {
    const parent = state.groupMessages.find((m) => m.id === input.replyToId);
    if (parent) {
      replyToPreview = parent.deletedAt
        ? 'Deleted message'
        : `${parent.senderDisplayName}: ${parent.content.slice(0, 90)}`;
    }
  }

  const msg: VipGroupMessageRecord = {
    id: `vipg-${crypto.randomUUID().slice(0, 12)}`,
    roomId: 'vip-global',
    ...(input.clientMsgId ? { clientMsgId: input.clientMsgId } : {}),
    senderTraderId: input.senderTraderId,
    senderAhUid: input.senderAhUid,
    senderDisplayName: input.senderDisplayName,
    senderRole: input.senderRole,
    content: input.content,
    timestamp: new Date().toISOString(),
    replyToId: input.replyToId || null,
    replyToPreview,
    reactions: {},
    editedAt: null,
    deletedAt: null,
    deletedBy: null,
    attachments: input.attachments || [],
    aiTriggerMessageId: input.aiTriggerMessageId || null,
    ...(input.providerName ? { providerName: input.providerName } : {}),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(input.error ? { error: input.error } : {}),
  };

  state.groupMessages.push(msg);
  if (state.groupMessages.length > 600) {
    state.groupMessages = state.groupMessages.slice(-600);
  }
  state.lastMessageAtByTrader[input.senderTraderId] = msg.timestamp;
  state.totalMessages += 1;
  scheduleSave();
  return { message: { ...msg }, duplicate: false };
}

export function editVipGroupMessage(
  messageId: string,
  actorTraderId: string,
  isAdmin: boolean,
  nextContent: string
): VipGroupMessageRecord | null {
  const idx = state.groupMessages.findIndex((m) => m.id === messageId);
  if (idx === -1) return null;
  const target = state.groupMessages[idx];
  if (target.deletedAt) return null;
  if (!isAdmin && target.senderTraderId !== actorTraderId) return null;
  target.content = nextContent.slice(0, 4000);
  target.editedAt = new Date().toISOString();
  scheduleSave();
  return { ...target };
}

export function deleteVipGroupMessage(
  messageId: string,
  actorTraderId: string,
  actorAhUid: string,
  isAdmin: boolean
): VipGroupMessageRecord | null {
  const idx = state.groupMessages.findIndex((m) => m.id === messageId);
  if (idx === -1) return null;
  const target = state.groupMessages[idx];
  if (!isAdmin && target.senderTraderId !== actorTraderId) return null;
  target.content = isAdmin && target.senderTraderId !== actorTraderId ? '[Removed by Administrator]' : '[Message deleted]';
  target.deletedAt = new Date().toISOString();
  target.deletedBy = actorAhUid;
  target.attachments = [];
  scheduleSave();
  return { ...target };
}

export function toggleVipGroupReaction(
  messageId: string,
  ahUid: string,
  emoji: string
): VipGroupMessageRecord | null {
  const allowedEmoji = emoji.trim().slice(0, 8);
  if (!allowedEmoji) return null;
  const idx = state.groupMessages.findIndex((m) => m.id === messageId);
  if (idx === -1) return null;
  const target = state.groupMessages[idx];
  if (target.deletedAt) return null;
  if (!target.reactions) target.reactions = {};
  const list = target.reactions[allowedEmoji] || [];
  const existingIdx = list.indexOf(ahUid);
  if (existingIdx >= 0) {
    list.splice(existingIdx, 1);
    if (list.length === 0) delete target.reactions[allowedEmoji];
    else target.reactions[allowedEmoji] = list;
  } else {
    target.reactions[allowedEmoji] = [...list, ahUid];
  }
  scheduleSave();
  return {
    ...target,
    reactions: Object.fromEntries(Object.entries(target.reactions).map(([k, v]) => [k, [...v]])),
  };
}

// === PRIVATE MEDIA STORAGE (Strictly isolated & auth-gated) ===

export function registerPrivateMedia(record: VipPrivateMediaRecord): VipPrivateMediaRecord {
  state.privateMediaById[record.id] = { ...record };
  scheduleSave();
  return { ...record };
}

export function getPrivateMediaById(mediaId: string): VipPrivateMediaRecord | null {
  const rec = state.privateMediaById[mediaId];
  if (!rec || rec.deletedAt) return null;
  return { ...rec };
}

export function listPrivateMedia(limit = 100): VipPrivateMediaRecord[] {
  return Object.values(state.privateMediaById)
    .filter((m) => !m.deletedAt)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit);
}

export function resolvePrivateMediaPath(storedFileName: string): string | null {
  if (!storedFileName || typeof storedFileName !== 'string') return null;
  if (storedFileName.includes('\0') || storedFileName.includes('/') || storedFileName.includes('\\') || storedFileName.includes('..')) {
    return null;
  }
  const cleanName = path.basename(storedFileName);
  if (!cleanName || cleanName === '.' || cleanName === '..' || cleanName !== storedFileName) return null;
  const resolved = path.resolve(VIP_PRIVATE_MEDIA_DIR, cleanName);
  if (!resolved.startsWith(VIP_PRIVATE_MEDIA_DIR + path.sep)) return null;
  return resolved;
}

export function deletePrivateMedia(mediaId: string): boolean {
  const rec = state.privateMediaById[mediaId];
  if (!rec || rec.deletedAt) return false;
  rec.deletedAt = new Date().toISOString();
  const resolved = resolvePrivateMediaPath(rec.storedFileName);
  if (resolved && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {
      // ignore
    }
  }
  // Remove attachment references from group messages
  for (const m of state.groupMessages) {
    if (m.attachments?.some((a) => a.id === mediaId)) {
      m.attachments = m.attachments.filter((a) => a.id !== mediaId);
    }
  }
  scheduleSave();
  return true;
}

// === LEGACY 1:1 HELPERS (Preserved for backward compatibility) ===

export function getVipChatMessagesForUser(traderId: string): VipChatMessageRecord[] {
  const list = state.messagesByTrader[traderId] || [];
  return list.map((m) => ({ ...m }));
}

export function appendVipChatMessage(input: {
  traderId: string;
  role: 'user' | 'assistant';
  content: string;
  providerName?: string;
  modelId?: string;
  error?: string;
}): VipChatMessageRecord {
  const ahUid = getOrAssignAhUid(input.traderId);
  const msg: VipChatMessageRecord = {
    id: `vipc-${crypto.randomUUID().slice(0, 10)}`,
    traderId: input.traderId,
    ahUid,
    role: input.role,
    content: input.content,
    timestamp: new Date().toISOString(),
    ...(input.providerName ? { providerName: input.providerName } : {}),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(input.error ? { error: input.error } : {}),
  };
  if (!state.messagesByTrader[input.traderId]) {
    state.messagesByTrader[input.traderId] = [];
  }
  state.messagesByTrader[input.traderId].push(msg);
  if (state.messagesByTrader[input.traderId].length > 200) {
    state.messagesByTrader[input.traderId] = state.messagesByTrader[input.traderId].slice(-200);
  }
  state.lastMessageAtByTrader[input.traderId] = msg.timestamp;
  state.totalMessages += 1;
  scheduleSave();
  return { ...msg };
}

export function clearVipChatMessagesForUser(traderId: string): number {
  const existing = state.messagesByTrader[traderId]?.length || 0;
  delete state.messagesByTrader[traderId];
  scheduleSave();
  return existing;
}

export function getVipChatUsageMetrics(): {
  totalMessages: number;
  activeUsersCount: number;
  users: VipChatUserUsageSummary[];
  memberControls: VipChatMemberControlRow[];
} {
  const accounts = listTraderAccounts();
  const vipList = listVipMembers();
  const seen = new Set<string>();
  const rows: VipChatUserUsageSummary[] = [];
  const memberControls: VipChatMemberControlRow[] = [];
  const onlineMap = new Map(getVipChatOnlineMembers().map((p) => [p.ahUid, p]));

  const pushUser = (traderId: string, fallbackName: string, email?: string) => {
    if (seen.has(traderId)) return;
    seen.add(traderId);
    const profile = getUserProfile(traderId);
    const vip = findVipMemberByIdentity(traderId);
    const evaluation = evaluateUserFeatureEntitlement({
      traderId,
      featureId: 'vip_chat',
      isAdmin: false,
      vipMember: vip,
    });
    const eff = resolveEffectiveMemberAccess({ traderId, isAdmin: false });
    const ov = getMemberControlOverride(traderId);
    const legacyMsgs = state.messagesByTrader[traderId]?.length || 0;
    const groupMsgs = state.groupMessages.filter((m) => m.senderTraderId === traderId).length;
    const presence = onlineMap.get(profile.ahUid);

    rows.push({
      traderId,
      ahUid: profile.ahUid,
      displayName: profile.displayName || fallbackName,
      email,
      messageCount: legacyMsgs + groupMsgs,
      lastMessageAt: state.lastMessageAtByTrader[traderId] || null,
      effectiveStatus: evaluation.effectiveStatus,
      allowed: eff.vipChatAllowed,
      userOverrideState: evaluation.userOverrideState,
      expiresAt: evaluation.expiresAt ?? null,
      accountSuspended: eff.accountSuspended,
    });

    memberControls.push({
      traderId,
      ahUid: profile.ahUid,
      displayName: profile.displayName || fallbackName,
      email,
      membershipTier: eff.membershipTier,
      accountLocked: eff.accountLocked,
      accountSuspended: eff.accountSuspended,
      aiAccessAllowed: eff.aiAccessAllowed,
      vipChatAllowed: eff.vipChatAllowed,
      isTeamMember: eff.isTeamMember,
      online: Boolean(presence?.online),
      lastSeenAt: presence?.lastSeenAt || state.lastMessageAtByTrader[traderId] || null,
      messageCount: legacyMsgs + groupMsgs,
      customPermissions: { ...(ov?.customPermissions || {}) },
      effectiveStatus: eff.accountSuspended
        ? 'SUSPENDED'
        : eff.accountLocked
        ? 'LOCKED'
        : evaluation.effectiveStatus,
      expiresAt: evaluation.expiresAt ?? null,
    });
  };

  for (const acc of accounts) pushUser(acc.traderId, acc.displayName, acc.email);
  for (const vip of vipList) pushUser(vip.id, vip.displayName, vip.email);
  for (const traderId of Object.keys(state.messagesByTrader)) {
    const acc = getTraderAccountById(traderId);
    pushUser(traderId, acc?.displayName || 'AH Trader', acc?.email);
  }
  for (const m of state.groupMessages) {
    if (m.senderRole !== 'AI' && m.senderTraderId) {
      const acc = getTraderAccountById(m.senderTraderId);
      pushUser(m.senderTraderId, m.senderDisplayName || acc?.displayName || 'AH Trader', acc?.email);
    }
  }

  rows.sort((a, b) => {
    const at = a.lastMessageAt ? Date.parse(a.lastMessageAt) : 0;
    const bt = b.lastMessageAt ? Date.parse(b.lastMessageAt) : 0;
    if (bt !== at) return bt - at;
    return b.messageCount - a.messageCount;
  });

  memberControls.sort((a, b) => {
    if (a.online !== b.online) return Number(b.online) - Number(a.online);
    return (b.messageCount || 0) - (a.messageCount || 0);
  });

  const activeUsersCount = rows.filter((u) => u.messageCount > 0 || u.allowed).length;
  return {
    totalMessages: state.totalMessages,
    activeUsersCount,
    users: rows,
    memberControls,
  };
}
