import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, NextFunction, Response } from 'express';
import {
  extractBearerToken,
  parseCookies,
  requireAdminSession,
  requireSession,
  signSessionToken,
  verifySessionToken,
  type AuthedRequest,
} from './auth.ts';
import {
  addAuditLog,
  findTraderAccountByAhUid,
  getOrAssignAhUid,
  getTraderAccountById,
  getUserProfile,
  listTraderAccounts,
} from './store.ts';
import { sendPushToTrader } from './pushService.ts';
import {
  NORMAL_CHAT_MEDIA_DIR,
  OFFICIAL_GROUP_ID,
  addGroupJoinRequest,
  addMembersToGroup,
  appendNormalChatMessage,
  createGroupConversation,
  deleteGroupConversation,
  deleteNormalChatMessage,
  editNormalChatMessage,
  ensureOfficialGroupAndMember,
  findMessageByAttachmentId,
  generateGroupInviteLink,
  getConversationById,
  getDmCallStats,
  getGroupByInviteCode,
  getMemberGroupRole,
  getMessageById,
  getNormalChatAttachmentById,
  getNormalChatConfig,
  getOrCreateDmConversation,
  getUnreadCountForUser,
  getUserChatRestriction,
  hasGroupPaidAccess,
  isGroupOwner,
  isGroupOwnerOrAdmin,
  listAllChatRestrictions,
  listAllConversationsAdmin,
  listConversationsForUser,
  listMessagesForConversation,
  listPublicGroups,
  markConversationDeliveredAndRead,
  normalizeGroupSettings,
  registerNormalChatAttachment,
  removeMemberFromGroup,
  resolveGroupJoinRequest,
  revokeGroupInviteLink,
  setGroupPinnedMessage,
  setUserChatRestriction,
  setUserGroupNotificationMode,
  toggleNormalChatReaction,
  updateGroupAdminControls,
  updateGroupDetailsAndSettings,
  updateGroupMemberRole,
  updateNormalChatConfig,
  type GroupNotifyMode,
  type NormalChatAttachment,
  type NormalChatConversation,
  type NormalChatMediaKind,
} from './normalChatStore.ts';
import { getUserPresence, listActivePresenceSnapshots } from './presenceStore.ts';
import { getLatestStatusSummaryMap } from './userStatusStore.ts';

interface NormalChatRoutesDeps {
  broadcastWs: (event: unknown) => void;
  sendWsToTrader: (traderId: string, event: unknown) => void;
  broadcastAdminWs: (event: unknown) => void;
}

const CHAT_MEDIA_COOKIE = 'ah_chat_media';
const URL_REGEX = /https?:\/\/[^\s/$.?#].[^\s]*/i;

function detectMagicMedia(
  buf: Buffer,
  hint?: { mimeType?: string; fileName?: string; kindHint?: string }
): { mime: string; ext: string; kind: NormalChatMediaKind } | null {
  if (buf.length < 12) return null;
  const mimeLower = String(hint?.mimeType || '').toLowerCase();
  const fileNameStr = String(hint?.fileName || '');
  const kindUpper = String(hint?.kindHint || '').toUpperCase();
  const isExplicitVoice =
    kindUpper === 'VOICE' ||
    kindUpper === 'AUDIO' ||
    mimeLower.startsWith('audio/') ||
    /^voice[-_]/i.test(fileNameStr) ||
    /\.(ogg|opus|wav|mp3|m4a|aac|flac)$/i.test(fileNameStr);
  const isVideoHint =
    !isExplicitVoice &&
    (kindUpper === 'VIDEO' ||
      mimeLower.startsWith('video/') ||
      /\.(mp4|mov|m4v|webm)$/i.test(fileNameStr));

  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mime: 'image/png', ext: 'png', kind: 'IMAGE' };
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg', kind: 'IMAGE' };
  }
  // GIF
  if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif', kind: 'IMAGE' };
  }
  // WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp', kind: 'IMAGE' };
  }
  // WAV
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') {
    return { mime: 'audio/wav', ext: 'wav', kind: 'VOICE' };
  }
  // OGG
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return { mime: 'audio/ogg', ext: 'ogg', kind: 'VOICE' };
  }
  // WEBM (EBML)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return isVideoHint
      ? { mime: 'video/webm', ext: 'webm', kind: 'VIDEO' }
      : { mime: 'audio/webm', ext: 'webm', kind: 'VOICE' };
  }
  // MP3 (ID3 or frame sync)
  if (buf.subarray(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
    return { mime: 'audio/mpeg', ext: 'mp3', kind: 'VOICE' };
  }
  // M4A / MP4 / MOV container
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return isVideoHint
      ? { mime: 'video/mp4', ext: 'mp4', kind: 'VIDEO' }
      : { mime: 'audio/mp4', ext: 'm4a', kind: 'VOICE' };
  }
  // PDF
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mime: 'application/pdf', ext: 'pdf', kind: 'FILE' };
  }
  return null;
}

function setScopedMediaCookie(req: AuthedRequest, res: Response) {
  if (!req.session) return;
  const scopedToken = signSessionToken({
    sub: req.session.sub,
    role: req.session.role,
    displayName: req.session.displayName,
    adminUserId: req.session.adminUserId,
    adminRole: req.session.adminRole,
    permissions: req.session.permissions,
  });
  const proto = req.headers['x-forwarded-proto'];
  const isSecure = req.secure || (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https');
  const parts = [
    `${CHAT_MEDIA_COOKIE}=${encodeURIComponent(scopedToken)}`,
    'Path=/api/chat/media',
    'HttpOnly',
    isSecure ? 'SameSite=None' : 'SameSite=Lax',
    'Max-Age=7200',
  ];
  if (isSecure) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function requireChatMediaSession(req: AuthedRequest, res: Response, next: NextFunction) {
  const bearer = extractBearerToken(req);
  const cookieToken = !bearer ? parseCookies(req)[CHAT_MEDIA_COOKIE] || null : null;
  const token = bearer || cookieToken;
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const session = verifySessionToken(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired' });
    return;
  }
  req.session = session;
  next();
}

function buildPublicUserSummary(
  traderId: string,
  statusMap: ReturnType<typeof getLatestStatusSummaryMap>
) {
  const acct = getTraderAccountById(traderId);
  const prof = getUserProfile(traderId);
  const ahUid = prof.ahUid || acct?.ahUid || getOrAssignAhUid(traderId);
  const displayName = prof.displayName || acct?.displayName || 'AH Trader';
  const avatarUrl = prof.avatarUrl || '';
  const presence = getUserPresence(traderId, ahUid, displayName);
  return {
    traderId,
    ahUid,
    displayName,
    avatarUrl,
    bio: prof.bio || '',
    presence,
    statusSummary: statusMap[traderId] || null,
  };
}

function enrichConversation(
  conv: NormalChatConversation,
  viewerId: string,
  statusMap: ReturnType<typeof getLatestStatusSummaryMap>,
  isPlatformAdmin = false
) {
  const members = conv.memberIds.map((id) => buildPublicUserSummary(id, statusMap));
  const peer = conv.type === 'DM' ? members.find((m) => m.traderId !== viewerId) || members[0] || null : null;
  const isGroup = conv.type === 'GROUP';
  const settings = isGroup ? normalizeGroupSettings(conv.settings) : undefined;
  const myRole = isGroup ? getMemberGroupRole(conv, viewerId) : null;
  const canManage = isGroup ? isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin) : false;
  const pinnedMessage = isGroup && conv.pinnedMessageId ? getMessageById(conv.pinnedMessageId) : null;

  const enrichedJoinRequests =
    isGroup && canManage
      ? (conv.joinRequests || []).map((req) => ({
          ...req,
          user: buildPublicUserSummary(req.traderId, statusMap),
        }))
      : [];

  const viewerProf = getUserProfile(viewerId);
  const viewerAcct = getTraderAccountById(viewerId);
  const viewerAhUid = viewerProf.ahUid || viewerAcct?.ahUid || '';
  const hasPaidAccess = isGroup
    ? hasGroupPaidAccess(conv, viewerId, viewerAhUid, isPlatformAdmin)
    : true;
  const locked = isGroup ? Boolean(conv.locked) : false;
  const canSendInGroup = isGroup
    ? isPlatformAdmin ||
      (hasPaidAccess &&
        !locked &&
        myRole !== 'RESTRICTED' &&
        (settings?.sendMode === 'EVERYONE' ||
          canManage ||
          (settings?.sendMode === 'SELECTED_MEMBERS' &&
            Boolean(settings.allowedSenderIds.includes(viewerId)))))
    : true;

  return {
    ...conv,
    displayTitle: conv.type === 'DM' ? (peer?.displayName || 'Trader') : conv.title,
    displayAvatarUrl:
      conv.type === 'DM'
        ? peer?.avatarUrl || ''
        : conv.avatarUrl || (conv.isOfficial || conv.id === OFFICIAL_GROUP_ID ? '/pwa-192x192.png' : ''),
    peer,
    members,
    unreadCount: getUnreadCountForUser(conv.id, viewerId),
    ...(conv.type === 'DM'
      ? {
          callStats: getDmCallStats(conv.id),
        }
      : {}),
    ...(isGroup
      ? {
          isOfficial: Boolean(conv.isOfficial || conv.id === OFFICIAL_GROUP_ID),
          locked,
          isPaid: Boolean(conv.isPaid),
          paidPriceLabel: conv.paidPriceLabel || '',
          hasPaidAccess,
          canSend: canSendInGroup,
          ownerId: conv.ownerId || conv.createdBy,
          restrictedMemberIds: conv.restrictedMemberIds || [],
          settings,
          myRole,
          myNotifyMode: (conv.userNotifyPrefs?.[viewerId] || 'ALL') as GroupNotifyMode,
          pinnedMessage: pinnedMessage && !pinnedMessage.deletedAt ? pinnedMessage : null,
          joinRequests: enrichedJoinRequests,
          // Only reveal active invite link to group members (never leak to outsiders unless fetched via invite endpoint)
          inviteLink: conv.memberIds.includes(viewerId) || isPlatformAdmin ? conv.inviteLink || null : null,
        }
      : {}),
  };
}

export function registerNormalChatRoutes(app: Express, deps: NormalChatRoutesDeps): void {
  const { broadcastWs, sendWsToTrader, broadcastAdminWs } = deps;

  const emitToGroupMembers = (conv: NormalChatConversation, type: string, payload: unknown) => {
    for (const memberId of conv.memberIds) {
      sendWsToTrader(memberId, { type, payload });
    }
  };

  const emitToGroupAdmins = (conv: NormalChatConversation, type: string, payload: unknown) => {
    const adminSet = new Set([conv.ownerId || conv.createdBy, ...conv.adminIds]);
    for (const aid of adminSet) {
      sendWsToTrader(aid, { type, payload });
    }
  };

  const ensureCanAccessNormalChat = (
    traderId: string,
    isAdmin: boolean
  ): { ok: boolean; error?: string; code?: string } => {
    if (isAdmin) return { ok: true };
    const cfg = getNormalChatConfig();
    if (!cfg.enabled) {
      return {
        ok: false,
        error: cfg.disabledMessage || 'Normal Chat is disabled by the administrator.',
        code: 'CHAT_DISABLED',
      };
    }
    const restriction = getUserChatRestriction(traderId);
    if (restriction?.blocked) {
      return {
        ok: false,
        error: restriction.reason || 'Your Normal Chat access is blocked by Admin.',
        code: 'CHAT_BLOCKED',
      };
    }
    return { ok: true };
  };

  const validateGroupMessageSend = (input: {
    conv: NormalChatConversation;
    senderId: string;
    isPlatformAdmin: boolean;
    content: string;
    attachments: NormalChatAttachment[];
    replyToId: string | null;
    isForwarded: boolean;
  }): { ok: boolean; error?: string } => {
    if (input.conv.type !== 'GROUP') return { ok: true };
    if (input.isPlatformAdmin) return { ok: true };

    const senderProf = getUserProfile(input.senderId);
    const senderAcct = getTraderAccountById(input.senderId);
    const senderAhUid = senderProf.ahUid || senderAcct?.ahUid || '';
    if (!hasGroupPaidAccess(input.conv, input.senderId, senderAhUid, false)) {
      return {
        ok: false,
        error: input.conv.paidPriceLabel
          ? `This is a paid group (${input.conv.paidPriceLabel}). Contact Admin to unlock access.`
          : 'This is a paid group. Contact Admin to unlock access.',
      };
    }

    const role = getMemberGroupRole(input.conv, input.senderId);
    if (!role) return { ok: false, error: 'You are not a member of this group.' };
    if (role === 'RESTRICTED') {
      return { ok: false, error: 'You are currently restricted from sending messages in this group.' };
    }

    const isAdminOrOwner = role === 'OWNER' || role === 'ADMIN';
    if (input.conv.locked && !isAdminOrOwner) {
      return { ok: false, error: 'This group is currently locked by Admin. Only admins can send messages.' };
    }

    const settings = normalizeGroupSettings(input.conv.settings);

    if (settings.sendMode === 'ADMINS_ONLY' && !isAdminOrOwner) {
      return { ok: false, error: 'Only group admins and the owner can message in this group.' };
    }
    if (
      settings.sendMode === 'SELECTED_MEMBERS' &&
      !isAdminOrOwner &&
      !settings.allowedSenderIds.includes(input.senderId)
    ) {
      return { ok: false, error: 'Messaging in this group is currently limited to selected members.' };
    }

    // Per-feature permission enforcement for non-admin members
    if (!isAdminOrOwner) {
      const perms = settings.permissions;
      if (input.replyToId && !perms.replies) {
        return { ok: false, error: 'Replies are disabled in this group.' };
      }
      if (input.isForwarded && !perms.forwarding) {
        return { ok: false, error: 'Forwarding messages is disabled in this group.' };
      }
      if (input.content && URL_REGEX.test(input.content) && !perms.links) {
        return { ok: false, error: 'Sending links is disabled in this group.' };
      }
      for (const att of input.attachments) {
        if (att.kind === 'VOICE' && !perms.voiceNotes) {
          return { ok: false, error: 'Voice notes are disabled in this group.' };
        }
        if (att.kind === 'IMAGE' && !perms.images) {
          return { ok: false, error: 'Sending images is disabled in this group.' };
        }
        if (att.kind === 'VIDEO' && !perms.videos) {
          return { ok: false, error: 'Sending videos is disabled in this group.' };
        }
        if (att.kind === 'FILE' && !perms.documents) {
          return { ok: false, error: 'Sending documents is disabled in this group.' };
        }
      }
    }

    return { ok: true };
  };

  // Real-time presence list
  app.get('/api/presence', requireSession, (_req, res) => {
    res.json({ ok: true, active: listActivePresenceSnapshots() });
  });

  // Search registered users for UID DM & Group creation (strictly public profile fields only)
  app.get('/api/chat/users', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const q = String(req.query.q || '').trim().toLowerCase();
    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    const all = listTraderAccounts();
    const users = all
      .filter((a) => a.traderId !== viewerId)
      .map((a) => buildPublicUserSummary(a.traderId, statusMap))
      .filter((u) => {
        if (!q) return true;
        return (
          u.displayName.toLowerCase().includes(q) ||
          u.ahUid.toLowerCase().includes(q) ||
          u.traderId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const order = { ONLINE: 0, AWAY: 1, OFFLINE: 2 };
        return order[a.presence.status] - order[b.presence.status];
      })
      .slice(0, 60);
    res.json({ ok: true, users });
  });

  // Bootstrap Normal Chat workspace (completely isolated from VIP Chat!)
  app.get('/api/chat/bootstrap', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const cfg = getNormalChatConfig();
    const restriction = getUserChatRestriction(viewerId);
    const gate = ensureCanAccessNormalChat(viewerId, isAdmin);

    if (gate.ok) {
      setScopedMediaCookie(req, res);
    }

    const allTraderAccounts = listTraderAccounts();
    ensureOfficialGroupAndMember(
      viewerId,
      allTraderAccounts.map((a) => a.traderId)
    );

    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    const conversations = gate.ok
      ? listConversationsForUser(viewerId).map((c) => enrichConversation(c, viewerId, statusMap, isAdmin))
      : [];

    const allUsers = gate.ok
      ? allTraderAccounts
          .filter((a) => a.traderId !== viewerId)
          .map((a) => buildPublicUserSummary(a.traderId, statusMap))
          .sort((a, b) => {
            const order = { ONLINE: 0, AWAY: 1, OFFLINE: 2 };
            return order[a.presence.status] - order[b.presence.status];
          })
          .slice(0, 120)
      : [];

    res.json({
      ok: true,
      config: cfg,
      access: {
        allowed: gate.ok,
        muted: Boolean(!isAdmin && restriction?.muted),
        blocked: Boolean(!isAdmin && restriction?.blocked),
        reason: gate.error || restriction?.reason || null,
        code: gate.code || null,
      },
      me: buildPublicUserSummary(viewerId, statusMap),
      conversations,
      users: allUsers,
    });
  });

  // Discover Public Groups
  app.get('/api/chat/groups/public', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const q = String(req.query.q || '').trim();
    const groups = listPublicGroups(q).map((g) => ({
      id: g.id,
      title: g.title,
      description: g.description || '',
      avatarUrl: g.avatarUrl || '',
      memberCount: g.memberIds.length,
      requireApproval: Boolean(g.settings?.requireApproval),
      isMember: g.memberIds.includes(viewerId),
      hasPendingRequest: (g.joinRequests || []).some((r) => r.traderId === viewerId),
    }));
    res.json({ ok: true, groups });
  });

  // Start or open a private 1-on-1 DM by AH UID or traderId
  app.post('/api/chat/dm', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const gate = ensureCanAccessNormalChat(viewerId, isAdmin);
    if (!gate.ok) {
      res.status(403).json({ error: gate.error, code: gate.code });
      return;
    }
    const cfg = getNormalChatConfig();
    if (!isAdmin && !cfg.dmEnabled) {
      res.status(403).json({ error: 'Private messaging is currently disabled by Admin.' });
      return;
    }

    const targetUid = String(req.body?.ahUid || '').trim();
    const targetTraderIdRaw = String(req.body?.traderId || '').trim();
    const targetAcct = targetTraderIdRaw
      ? getTraderAccountById(targetTraderIdRaw)
      : targetUid
      ? findTraderAccountByAhUid(targetUid)
      : null;

    if (!targetAcct) {
      res.status(404).json({ error: 'No AH TRADING user found for that UID.' });
      return;
    }
    if (targetAcct.traderId === viewerId) {
      res.status(400).json({ error: 'Cannot start a private chat with yourself.' });
      return;
    }

    const conv = getOrCreateDmConversation(viewerId, targetAcct.traderId);
    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    const enriched = enrichConversation(conv, viewerId, statusMap, isAdmin);

    sendWsToTrader(targetAcct.traderId, { type: 'chat:conversation_updated', payload: { conversationId: conv.id } });
    res.json({ ok: true, conversation: enriched });
  });

  // Create a Normal Chat Group
  app.post('/api/chat/groups', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const gate = ensureCanAccessNormalChat(viewerId, isAdmin);
    if (!gate.ok) {
      res.status(403).json({ error: gate.error, code: gate.code });
      return;
    }
    const cfg = getNormalChatConfig();
    if (!isAdmin && !cfg.groupsEnabled) {
      res.status(403).json({ error: 'Group creation is currently disabled by Admin.' });
      return;
    }

    const title = String(req.body?.title || '').trim();
    const description = String(req.body?.description || '').trim();
    const privacy = req.body?.privacy === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE';
    const requireApproval = Boolean(req.body?.requireApproval);
    const rawMembers = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
    if (!title || title.length < 2) {
      res.status(400).json({ error: 'Group name must be at least 2 characters.' });
      return;
    }

    const validMemberIds = rawMembers
      .map((id: unknown) => String(id || '').trim())
      .filter((id: string) => Boolean(id && getTraderAccountById(id)));

    const conv = createGroupConversation({
      creatorId: viewerId,
      title,
      description,
      memberIds: validMemberIds,
      privacy,
      requireApproval,
    });

    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    const enriched = enrichConversation(conv, viewerId, statusMap, isAdmin);
    emitToGroupMembers(conv, 'chat:conversation_updated', { conversationId: conv.id });
    res.status(201).json({ ok: true, conversation: enriched });
  });

  // Update Group Info, Privacy & Permissions (Group Owner / Admin only)
  app.patch('/api/chat/groups/:conversationId/settings', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin)) {
      res.status(403).json({ error: 'Only the group owner or group admins can modify settings.' });
      return;
    }

    const updated = updateGroupDetailsAndSettings(conv.id, {
      ...(typeof req.body?.title === 'string' ? { title: req.body.title } : {}),
      ...(typeof req.body?.description === 'string' ? { description: req.body.description } : {}),
      ...(typeof req.body?.avatarUrl === 'string' ? { avatarUrl: req.body.avatarUrl } : {}),
      ...(req.body?.privacy === 'PUBLIC' || req.body?.privacy === 'PRIVATE'
        ? { privacy: req.body.privacy }
        : {}),
      ...(typeof req.body?.requireApproval === 'boolean'
        ? { requireApproval: req.body.requireApproval }
        : {}),
      ...(req.body?.sendMode ? { sendMode: req.body.sendMode } : {}),
      ...(Array.isArray(req.body?.allowedSenderIds)
        ? { allowedSenderIds: req.body.allowedSenderIds }
        : {}),
      ...(req.body?.permissions && typeof req.body.permissions === 'object'
        ? { permissions: req.body.permissions }
        : {}),
    });

    if (!updated) {
      res.status(400).json({ error: 'Unable to update group settings.' });
      return;
    }

    emitToGroupMembers(updated, 'chat:group_updated', { conversationId: updated.id });
    emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({ ok: true, conversation: enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) });
  });

  // Upload Group Photo / Avatar (Group Owner / Admin only)
  app.post('/api/chat/groups/:conversationId/avatar', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin)) {
      res.status(403).json({ error: 'Only group admins or owner can change the group photo.' });
      return;
    }

    const dataBase64 = String(req.body?.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!dataBase64) {
      res.status(400).json({ error: 'Missing image payload.' });
      return;
    }
    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Group photo must be under 5 MB.' });
      return;
    }
    const detected = detectMagicMedia(buf);
    if (!detected || detected.kind !== 'IMAGE') {
      res.status(400).json({ error: 'Group photo must be PNG, JPEG, GIF, or WEBP.' });
      return;
    }

    const storedFileName = `grp-avatar-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${detected.ext}`;
    const resolved = path.resolve(NORMAL_CHAT_MEDIA_DIR, storedFileName);
    if (!resolved.startsWith(NORMAL_CHAT_MEDIA_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid path.' });
      return;
    }
    fs.writeFileSync(resolved, buf);

    const attachment = registerNormalChatAttachment({
      kind: 'IMAGE',
      originalName: String(req.body?.fileName || `group-avatar.${detected.ext}`),
      storedFileName,
      mimeType: detected.mime,
      sizeBytes: buf.length,
      uploadedBy: viewerId,
    });
    const updated = updateGroupDetailsAndSettings(conv.id, { avatarUrl: attachment.privateUrl });
    if (updated) {
      emitToGroupMembers(updated, 'chat:group_updated', { conversationId: updated.id });
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    }
    setScopedMediaCookie(req, res);
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({
      ok: true,
      conversation: updated ? enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) : null,
    });
  });

  // Invite Link Management
  app.post('/api/chat/groups/:conversationId/invite', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin)) {
      res.status(403).json({ error: 'Only group admins or owner can manage invite links.' });
      return;
    }
    const expiresHours =
      typeof req.body?.expiresHours === 'number' && Number.isFinite(req.body.expiresHours)
        ? req.body.expiresHours
        : undefined;
    const updated = generateGroupInviteLink(conv.id, viewerId, expiresHours);
    if (!updated) {
      res.status(400).json({ error: 'Unable to create invite link.' });
      return;
    }
    emitToGroupMembers(updated, 'chat:group_updated', { conversationId: updated.id });
    emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({ ok: true, conversation: enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) });
  });

  app.delete('/api/chat/groups/:conversationId/invite', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin)) {
      res.status(403).json({ error: 'Only group admins or owner can revoke invite links.' });
      return;
    }
    const updated = revokeGroupInviteLink(conv.id);
    if (updated) {
      emitToGroupMembers(updated, 'chat:group_updated', { conversationId: updated.id });
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    }
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({
      ok: true,
      conversation: updated ? enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) : null,
    });
  });

  // Join Public Group or Join via Invite Code
  app.post('/api/chat/groups/:conversationId/join', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const gate = ensureCanAccessNormalChat(viewerId, isPlatformAdmin);
    if (!gate.ok) {
      res.status(403).json({ error: gate.error, code: gate.code });
      return;
    }
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (conv.memberIds.includes(viewerId)) {
      const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
      res.json({ ok: true, joined: true, pending: false, conversation: enrichConversation(conv, viewerId, statusMap, isPlatformAdmin) });
      return;
    }
    const settings = normalizeGroupSettings(conv.settings);
    if (settings.privacy !== 'PUBLIC') {
      res.status(403).json({ error: 'This group is private. Join via invite link or admin addition.' });
      return;
    }

    if (settings.requireApproval && !isPlatformAdmin) {
      const updated = addGroupJoinRequest(conv.id, viewerId, String(req.body?.note || ''));
      if (updated) {
        emitToGroupAdmins(updated, 'chat:group_updated', { conversationId: updated.id });
        emitToGroupAdmins(updated, 'chat:conversation_updated', { conversationId: updated.id });
      }
      res.json({ ok: true, joined: false, pending: true });
      return;
    }

    const updated = addMembersToGroup(conv.id, [viewerId]);
    if (updated) {
      emitToGroupMembers(updated, 'chat:group_member_updated', { conversationId: updated.id });
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    }
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({
      ok: true,
      joined: true,
      pending: false,
      conversation: updated ? enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) : null,
    });
  });

  app.post('/api/chat/groups/invite/:code/join', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const gate = ensureCanAccessNormalChat(viewerId, isPlatformAdmin);
    if (!gate.ok) {
      res.status(403).json({ error: gate.error, code: gate.code });
      return;
    }
    const conv = getGroupByInviteCode(String(req.params.code));
    if (!conv) {
      res.status(404).json({ error: 'Invite link is invalid or has expired.' });
      return;
    }
    if (conv.memberIds.includes(viewerId)) {
      const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
      res.json({ ok: true, joined: true, pending: false, conversation: enrichConversation(conv, viewerId, statusMap, isPlatformAdmin) });
      return;
    }
    const settings = normalizeGroupSettings(conv.settings);
    if (settings.requireApproval && !isPlatformAdmin) {
      const updated = addGroupJoinRequest(conv.id, viewerId, 'Requested via invite link');
      if (updated) {
        emitToGroupAdmins(updated, 'chat:group_updated', { conversationId: updated.id });
        emitToGroupAdmins(updated, 'chat:conversation_updated', { conversationId: updated.id });
      }
      res.json({ ok: true, joined: false, pending: true, groupTitle: conv.title });
      return;
    }
    const updated = addMembersToGroup(conv.id, [viewerId]);
    if (updated) {
      emitToGroupMembers(updated, 'chat:group_member_updated', { conversationId: updated.id });
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    }
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({
      ok: true,
      joined: true,
      pending: false,
      conversation: updated ? enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) : null,
    });
  });

  // Approve or Reject Join Request (Group Owner / Admin only)
  app.post('/api/chat/groups/:conversationId/requests/:traderId', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin)) {
      res.status(403).json({ error: 'Only group admins or owner can approve join requests.' });
      return;
    }
    const approve = req.body?.action === 'approve';
    const targetId = String(req.params.traderId);
    const updated = resolveGroupJoinRequest(conv.id, targetId, approve);
    if (!updated) {
      res.status(400).json({ error: 'Unable to resolve join request.' });
      return;
    }
    sendWsToTrader(targetId, { type: 'chat:conversation_updated', payload: { conversationId: updated.id } });
    emitToGroupMembers(updated, 'chat:group_member_updated', { conversationId: updated.id });
    emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({ ok: true, conversation: enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) });
  });

  // Add members to a group (group admin or owner or platform admin)
  app.post('/api/chat/groups/:conversationId/members', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isGroupOwnerOrAdmin(conv, viewerId, isAdmin)) {
      res.status(403).json({ error: 'Only group admins or the owner can add members.' });
      return;
    }
    const rawMembers = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
    const valid = rawMembers
      .map((id: unknown) => String(id || '').trim())
      .filter((id: string) => Boolean(id && getTraderAccountById(id)));
    const updated = addMembersToGroup(conv.id, valid);
    if (!updated) {
      res.status(400).json({ error: 'Unable to update group members.' });
      return;
    }
    emitToGroupMembers(updated, 'chat:group_member_updated', { conversationId: updated.id });
    emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    res.json({ ok: true, conversation: enrichConversation(updated, viewerId, statusMap, isAdmin) });
  });

  // Manage Member Role: PROMOTE_ADMIN, DEMOTE_ADMIN, RESTRICT, UNRESTRICT, TRANSFER_OWNERSHIP
  app.patch('/api/chat/groups/:conversationId/members/:traderId/role', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const targetId = String(req.params.traderId);
    const action = String(req.body?.action || '').trim().toUpperCase();
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    if (!['PROMOTE_ADMIN', 'DEMOTE_ADMIN', 'RESTRICT', 'UNRESTRICT', 'TRANSFER_OWNERSHIP'].includes(action)) {
      res.status(400).json({ error: 'Invalid role action.' });
      return;
    }

    const ownerOnly = action === 'PROMOTE_ADMIN' || action === 'DEMOTE_ADMIN' || action === 'TRANSFER_OWNERSHIP';
    if (ownerOnly && !isGroupOwner(conv, viewerId, isPlatformAdmin)) {
      res.status(403).json({ error: 'Only the group owner can promote/demote admins or transfer ownership.' });
      return;
    }
    if (!ownerOnly && !isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin)) {
      res.status(403).json({ error: 'Only group admins or the owner can restrict members.' });
      return;
    }
    if (!isPlatformAdmin && targetId === (conv.ownerId || conv.createdBy) && action === 'RESTRICT') {
      res.status(403).json({ error: 'Cannot restrict the group owner.' });
      return;
    }

    const updated = updateGroupMemberRole(
      conv.id,
      targetId,
      action as 'PROMOTE_ADMIN' | 'DEMOTE_ADMIN' | 'RESTRICT' | 'UNRESTRICT' | 'TRANSFER_OWNERSHIP'
    );
    if (!updated) {
      res.status(400).json({ error: 'Unable to update member role.' });
      return;
    }

    emitToGroupMembers(updated, 'chat:group_member_updated', { conversationId: updated.id, targetId, action });
    emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    const statusMap = getLatestStatusSummaryMap(viewerId, isPlatformAdmin);
    res.json({ ok: true, conversation: enrichConversation(updated, viewerId, statusMap, isPlatformAdmin) });
  });

  // Remove member or leave group
  app.delete('/api/chat/groups/:conversationId/members/:traderId', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const targetId = String(req.params.traderId);
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    const isSelf = targetId === viewerId;
    if (!isAdmin && !isSelf && !isGroupOwnerOrAdmin(conv, viewerId, isAdmin)) {
      res.status(403).json({ error: 'Not permitted to remove this member.' });
      return;
    }
    if (!isAdmin && !isSelf && targetId === (conv.ownerId || conv.createdBy)) {
      res.status(403).json({ error: 'Cannot remove the group owner.' });
      return;
    }
    if (!isAdmin && !isSelf && conv.adminIds.includes(targetId) && !isGroupOwner(conv, viewerId, isAdmin)) {
      res.status(403).json({ error: 'Only the group owner can remove an admin.' });
      return;
    }
    const updated = removeMemberFromGroup(conv.id, targetId);
    sendWsToTrader(targetId, { type: 'chat:group_deleted', payload: { conversationId: conv.id } });
    sendWsToTrader(targetId, { type: 'chat:conversation_updated', payload: { conversationId: conv.id } });
    if (updated) {
      emitToGroupMembers(updated, 'chat:group_member_updated', { conversationId: conv.id });
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: conv.id });
    }
    res.json({ ok: true });
  });

  // Delete entire group (Owner or Platform Admin only)
  app.delete('/api/chat/groups/:conversationId', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (conv.id === OFFICIAL_GROUP_ID || conv.isOfficial) {
      res.status(400).json({ error: 'The official AH TRADING group cannot be deleted.' });
      return;
    }
    if (!isGroupOwner(conv, viewerId, isAdmin)) {
      res.status(403).json({ error: 'Only the group owner can delete this group.' });
      return;
    }
    const memberSnapshot = [...conv.memberIds];
    deleteGroupConversation(conv.id);
    for (const mid of memberSnapshot) {
      sendWsToTrader(mid, { type: 'chat:group_deleted', payload: { conversationId: conv.id } });
      sendWsToTrader(mid, { type: 'chat:conversation_updated', payload: { conversationId: conv.id } });
    }
    res.json({ ok: true });
  });

  // Pin / Unpin message inside group (Group Owner / Admin only)
  app.post('/api/chat/groups/:conversationId/pin', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    if (!isGroupOwnerOrAdmin(conv, viewerId, isAdmin)) {
      res.status(403).json({ error: 'Only group admins or owner can pin messages.' });
      return;
    }
    const messageId = req.body?.messageId ? String(req.body.messageId) : null;
    const updated = setGroupPinnedMessage(conv.id, messageId);
    if (!updated) {
      res.status(400).json({ error: 'Unable to update pinned message.' });
      return;
    }
    emitToGroupMembers(updated, 'chat:group_pinned', {
      conversationId: updated.id,
      pinnedMessageId: updated.pinnedMessageId || null,
    });
    emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    res.json({ ok: true, conversation: enrichConversation(updated, viewerId, statusMap, isAdmin) });
  });

  // Member per-group notification preference
  app.patch('/api/chat/groups/:conversationId/notifications', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP' || (!isAdmin && !conv.memberIds.includes(viewerId))) {
      res.status(403).json({ error: 'Group access required.' });
      return;
    }
    const raw = String(req.body?.mode || 'ALL').toUpperCase();
    const mode: GroupNotifyMode = raw === 'MUTED' || raw === 'MENTIONS_ONLY' ? raw : 'ALL';
    const updated = setUserGroupNotificationMode(conv.id, viewerId, mode);
    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    res.json({
      ok: true,
      conversation: updated ? enrichConversation(updated, viewerId, statusMap, isAdmin) : null,
    });
  });

  // Fetch conversation messages (strict membership check!)
  app.get('/api/chat/conversations/:conversationId/messages', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const gate = ensureCanAccessNormalChat(viewerId, isAdmin);
    if (!gate.ok) {
      res.status(403).json({ error: gate.error, code: gate.code });
      return;
    }
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    if (!isAdmin && !conv.memberIds.includes(viewerId)) {
      res.status(403).json({ error: 'You are not a participant in this conversation.' });
      return;
    }

    const viewerProf = getUserProfile(viewerId);
    const viewerAcct = getTraderAccountById(viewerId);
    const viewerAhUid = viewerProf.ahUid || viewerAcct?.ahUid || '';
    if (conv.type === 'GROUP' && !hasGroupPaidAccess(conv, viewerId, viewerAhUid, isAdmin)) {
      const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
      res.json({
        ok: true,
        paidLocked: true,
        conversation: enrichConversation(conv, viewerId, statusMap, isAdmin),
        messages: [],
      });
      return;
    }

    const receiptRes = markConversationDeliveredAndRead({
      conversationId: conv.id,
      readerId: viewerId,
      markRead: true,
    });
    if (receiptRes.updatedMessageIds.length > 0) {
      for (const memberId of conv.memberIds) {
        sendWsToTrader(memberId, {
          type: 'chat:receipt',
          payload: {
            conversationId: conv.id,
            readerId: viewerId,
            messageIds: receiptRes.updatedMessageIds,
            kind: 'read',
          },
        });
      }
    }

    setScopedMediaCookie(req, res);
    const messages = listMessagesForConversation(conv.id, 180);
    const statusMap = getLatestStatusSummaryMap(viewerId, isAdmin);
    res.json({
      ok: true,
      conversation: enrichConversation(conv, viewerId, statusMap, isAdmin),
      messages,
    });
  });

  // Explicitly mark conversation read
  app.post('/api/chat/conversations/:conversationId/read', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || (!isAdmin && !conv.memberIds.includes(viewerId))) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }
    const receiptRes = markConversationDeliveredAndRead({
      conversationId: conv.id,
      readerId: viewerId,
      markRead: true,
    });
    if (receiptRes.updatedMessageIds.length > 0) {
      for (const memberId of conv.memberIds) {
        sendWsToTrader(memberId, {
          type: 'chat:receipt',
          payload: {
            conversationId: conv.id,
            readerId: viewerId,
            messageIds: receiptRes.updatedMessageIds,
            kind: 'read',
          },
        });
      }
    }
    res.json({ ok: true, updatedCount: receiptRes.updatedMessageIds.length });
  });

  // Upload media (image/video/voice/PDF) via JSON base64 with strict magic-byte & size checks
  app.post('/api/chat/upload', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const gate = ensureCanAccessNormalChat(viewerId, isAdmin);
    if (!gate.ok) {
      res.status(403).json({ error: gate.error, code: gate.code });
      return;
    }
    const restriction = getUserChatRestriction(viewerId);
    if (!isAdmin && restriction?.muted) {
      res.status(403).json({ error: restriction.reason || 'You are muted in Normal Chat.' });
      return;
    }

    const cfg = getNormalChatConfig();
    const maxBytes = cfg.maxFileSizeMb * 1024 * 1024;
    const originalName = String(req.body?.fileName || 'upload').slice(0, 120);
    const mimeHint = String(req.body?.mimeType || '').slice(0, 80);
    const kindHint = String(req.body?.kindHint || '').slice(0, 20);
    const dataBase64 = String(req.body?.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    const durationSec = typeof req.body?.durationSec === 'number' && Number.isFinite(req.body.durationSec)
      ? Math.max(1, Math.min(600, Math.round(req.body.durationSec)))
      : undefined;

    if (!dataBase64) {
      res.status(400).json({ error: 'Missing file payload.' });
      return;
    }
    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length === 0 || buf.length > maxBytes) {
      res.status(400).json({ error: `File must be between 1 byte and ${cfg.maxFileSizeMb} MB.` });
      return;
    }

    const detected = detectMagicMedia(buf, { mimeType: mimeHint, fileName: originalName, kindHint });
    if (!detected) {
      res.status(400).json({
        error: 'Unsupported file format. Allowed: PNG, JPEG, GIF, WEBP, PDF, WAV, OGG, WEBM, MP3, M4A, MP4.',
      });
      return;
    }

    const storedFileName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${detected.ext}`;
    const resolved = path.resolve(NORMAL_CHAT_MEDIA_DIR, storedFileName);
    if (!resolved.startsWith(NORMAL_CHAT_MEDIA_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid storage path.' });
      return;
    }
    fs.writeFileSync(resolved, buf);

    const attachment = registerNormalChatAttachment({
      kind: detected.kind,
      originalName,
      storedFileName,
      mimeType: detected.mime,
      sizeBytes: buf.length,
      durationSec,
      uploadedBy: viewerId,
    });
    setScopedMediaCookie(req, res);
    res.status(201).json({ ok: true, attachment });
  });

  // Serve private Normal Chat attachment (strict membership check!)
  app.get('/api/chat/media/:attachmentId', requireChatMediaSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const att = getNormalChatAttachmentById(String(req.params.attachmentId));
    if (!att) {
      res.status(404).json({ error: 'Attachment not found.' });
      return;
    }
    if (!isAdmin && att.uploadedBy !== viewerId) {
      const msg = findMessageByAttachmentId(att.id);
      const conv = msg ? getConversationById(msg.conversationId) : null;
      const isGroupAvatar = !conv
        ? listConversationsForUser(viewerId).some((c) => c.avatarUrl === att.privateUrl)
        : false;
      if (!isGroupAvatar && (!conv || !conv.memberIds.includes(viewerId))) {
        res.status(403).json({ error: 'Access denied to this attachment.' });
        return;
      }
    }
    const target = path.resolve(NORMAL_CHAT_MEDIA_DIR, path.basename(att.storedFileName));
    if (!target.startsWith(NORMAL_CHAT_MEDIA_DIR + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Media file missing.' });
      return;
    }
    const isLegacyVoice =
      att.kind === 'VOICE' ||
      /^voice[-_]/i.test(att.originalName || '') ||
      String(att.mimeType || '').toLowerCase().startsWith('audio/');
    const servedMime =
      isLegacyVoice && att.mimeType === 'video/webm'
        ? 'audio/webm'
        : isLegacyVoice && att.mimeType === 'video/mp4'
        ? 'audio/mp4'
        : att.mimeType;
    res.setHeader('Content-Type', servedMime);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${att.originalName.replace(/["\r\n]/g, '')}"`);
    }
    res.sendFile(target);
  });

  // Send message inside a Normal Chat conversation
  app.post('/api/chat/conversations/:conversationId/messages', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const gate = ensureCanAccessNormalChat(viewerId, isAdmin);
    if (!gate.ok) {
      res.status(403).json({ error: gate.error, code: gate.code });
      return;
    }
    const restriction = getUserChatRestriction(viewerId);
    if (!isAdmin && restriction?.muted) {
      res.status(403).json({ error: restriction.reason || 'You are muted in Normal Chat.' });
      return;
    }
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    if (!isAdmin && !conv.memberIds.includes(viewerId)) {
      res.status(403).json({ error: 'You are not a participant in this conversation.' });
      return;
    }

    const content = String(req.body?.content || '').trim();
    const attachmentIds = Array.isArray(req.body?.attachmentIds)
      ? req.body.attachmentIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const forwardedAttachmentIds = Array.isArray(req.body?.forwardedAttachmentIds)
      ? req.body.forwardedAttachmentIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const replyToId = req.body?.replyToId ? String(req.body.replyToId) : null;
    const forwardedFrom = req.body?.forwardedFrom ? String(req.body.forwardedFrom) : null;
    const mentionedTraderIds = Array.isArray(req.body?.mentionedTraderIds)
      ? req.body.mentionedTraderIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];

    // Validate forwarded attachments actually belong to a conversation the viewer can read
    const verifiedForwardAttIds: string[] = [];
    for (const fId of forwardedAttachmentIds) {
      const srcMsg = findMessageByAttachmentId(fId);
      const srcConv = srcMsg ? getConversationById(srcMsg.conversationId) : null;
      if (srcConv && (isAdmin || srcConv.memberIds.includes(viewerId))) {
        verifiedForwardAttIds.push(fId);
      }
    }

    if (!content && attachmentIds.length === 0 && verifiedForwardAttIds.length === 0) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }

    const resolvedAtts: NormalChatAttachment[] = [];
    for (const id of attachmentIds) {
      const att = getNormalChatAttachmentById(id);
      if (att && att.uploadedBy === viewerId) resolvedAtts.push(att);
    }
    for (const id of verifiedForwardAttIds) {
      const att = getNormalChatAttachmentById(id);
      if (att) resolvedAtts.push(att);
    }

    const rbacCheck = validateGroupMessageSend({
      conv,
      senderId: viewerId,
      isPlatformAdmin: isAdmin,
      content,
      attachments: resolvedAtts,
      replyToId,
      isForwarded: Boolean(forwardedFrom || verifiedForwardAttIds.length > 0),
    });
    if (!rbacCheck.ok) {
      res.status(403).json({ error: rbacCheck.error });
      return;
    }

    const profile = getUserProfile(viewerId);
    const ahUid = profile.ahUid || getOrAssignAhUid(viewerId);
    const onlineIds = listActivePresenceSnapshots()
      .filter((p) => p.status !== 'OFFLINE')
      .map((p) => p.traderId);

    const msg = appendNormalChatMessage({
      conversationId: conv.id,
      senderId: viewerId,
      senderAhUid: ahUid,
      senderDisplayName: profile.displayName || req.session?.displayName || 'AH Trader',
      senderAvatarUrl: profile.avatarUrl || '',
      content,
      attachmentIds,
      forwardedAttachmentIds: verifiedForwardAttIds,
      replyToId,
      forwardedFrom,
      mentionedTraderIds,
      onlineMemberIds: onlineIds,
    });
    if (!msg) {
      res.status(500).json({ error: 'Unable to persist message.' });
      return;
    }

    emitToGroupMembers(conv, 'chat:message', { conversationId: conv.id, message: msg });

    // Background / mobile Web Push for recipients respecting per-group notification mode
    const previewText = msg.content
      ? msg.content.slice(0, 140)
      : resolvedAtts.length > 0
      ? `Sent ${resolvedAtts[0].kind.toLowerCase()}`
      : 'New message';
    const senderLabel = msg.senderDisplayName || 'Trader';
    for (const memberId of conv.memberIds) {
      if (memberId === viewerId) continue;
      if (conv.type === 'GROUP') {
        const pref = conv.userNotifyPrefs?.[memberId] || 'ALL';
        if (pref === 'MUTED') continue;
        if (pref === 'MENTIONS_ONLY' && !mentionedTraderIds.includes(memberId)) continue;
      }
      const title = conv.type === 'GROUP' ? `${conv.title || 'Group'}: ${senderLabel}` : senderLabel;
      void sendPushToTrader(memberId, 'messages', {
        title,
        body: previewText,
        tag: `chat-${conv.id}`,
        url: '/?tab=chat',
      });
    }

    res.status(201).json({ ok: true, message: msg });
  });

  app.patch('/api/chat/messages/:messageId', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const content = String(req.body?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: 'Content required.' });
      return;
    }
    const existing = getMessageById(String(req.params.messageId));
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const conv = getConversationById(existing.conversationId);
    if (conv && conv.type === 'GROUP') {
      const settings = normalizeGroupSettings(conv.settings);
      if (
        req.session?.role !== 'ADMIN' &&
        !isGroupOwnerOrAdmin(conv, viewerId, false) &&
        URL_REGEX.test(content) &&
        !settings.permissions.links
      ) {
        res.status(403).json({ error: 'Sending links is disabled in this group.' });
        return;
      }
    }
    const updated = editNormalChatMessage(String(req.params.messageId), viewerId, content);
    if (!updated) {
      res.status(403).json({ error: 'Unable to edit message.' });
      return;
    }
    if (conv) {
      emitToGroupMembers(conv, 'chat:message_edited', { conversationId: conv.id, message: updated });
      emitToGroupMembers(conv, 'chat:message_updated', { conversationId: conv.id, message: updated });
    }
    res.json({ ok: true, message: updated });
  });

  app.delete('/api/chat/messages/:messageId', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const existing = getMessageById(String(req.params.messageId));
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const conv = getConversationById(existing.conversationId);
    const isGroupMod = conv ? isGroupOwnerOrAdmin(conv, viewerId, isPlatformAdmin) : false;
    const deleted = deleteNormalChatMessage(String(req.params.messageId), viewerId, isPlatformAdmin || isGroupMod);
    if (!deleted) {
      res.status(403).json({ error: 'Unable to delete message.' });
      return;
    }
    if (conv) {
      if (conv.pinnedMessageId === deleted.id) {
        setGroupPinnedMessage(conv.id, null);
        emitToGroupMembers(conv, 'chat:group_pinned', { conversationId: conv.id, pinnedMessageId: null });
      }
      emitToGroupMembers(conv, 'chat:message_deleted', { conversationId: conv.id, message: deleted });
      emitToGroupMembers(conv, 'chat:message_updated', { conversationId: conv.id, message: deleted });
    }
    res.json({ ok: true, message: deleted });
  });

  app.post('/api/chat/messages/:messageId/react', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isPlatformAdmin = req.session?.role === 'ADMIN';
    const emoji = String(req.body?.emoji || '').trim();
    if (!emoji) {
      res.status(400).json({ error: 'Emoji required.' });
      return;
    }
    const existing = getMessageById(String(req.params.messageId));
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const conv = getConversationById(existing.conversationId);
    if (!conv || (!isPlatformAdmin && !conv.memberIds.includes(viewerId))) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }
    if (conv.type === 'GROUP' && !isPlatformAdmin && !isGroupOwnerOrAdmin(conv, viewerId, false)) {
      const role = getMemberGroupRole(conv, viewerId);
      const settings = normalizeGroupSettings(conv.settings);
      if (role === 'RESTRICTED' || !settings.permissions.reactions) {
        res.status(403).json({ error: 'Reactions are disabled for your role in this group.' });
        return;
      }
    }

    const updated = toggleNormalChatReaction(String(req.params.messageId), viewerId, emoji);
    if (!updated) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    emitToGroupMembers(conv, 'chat:message_reacted', { conversationId: conv.id, message: updated });
    emitToGroupMembers(conv, 'chat:message_updated', { conversationId: conv.id, message: updated });
    res.json({ ok: true, message: updated });
  });

  // =========================================================================
  // ADMIN CHAT & GROUPS CONTROL + FULL CONVERSATION AUDIT
  // =========================================================================
  app.get('/api/admin/chat/overview', requireAdminSession, (_req, res) => {
    const allAccounts = listTraderAccounts();
    ensureOfficialGroupAndMember(undefined, allAccounts.map((a) => a.traderId));
    const config = getNormalChatConfig();
    const restrictions = listAllChatRestrictions();
    const userMap = new Map(
      allAccounts.map((a) => {
        const p = getUserProfile(a.traderId);
        const r = getUserChatRestriction(a.traderId);
        return [
          a.traderId,
          {
            traderId: a.traderId,
            ahUid: p.ahUid || a.ahUid || getOrAssignAhUid(a.traderId),
            displayName: p.displayName || a.displayName || 'AH Trader',
            avatarUrl: p.avatarUrl || '',
            presence: getUserPresence(a.traderId, p.ahUid || a.ahUid || '', p.displayName || ''),
            muted: Boolean(r?.muted),
            blocked: Boolean(r?.blocked),
            reason: r?.reason || '',
          },
        ];
      })
    );
    const conversations = listAllConversationsAdmin().map((c) => {
      const members = c.memberIds.map((id) => userMap.get(id) || {
        traderId: id,
        ahUid: getOrAssignAhUid(id),
        displayName: getUserProfile(id).displayName || id,
        avatarUrl: getUserProfile(id).avatarUrl || '',
        presence: getUserPresence(id, '', ''),
        muted: false,
        blocked: false,
        reason: '',
      });
      return {
        ...c,
        isOfficial: Boolean(c.isOfficial || c.id === OFFICIAL_GROUP_ID),
        memberCount: c.memberIds.length,
        members,
        callStats: c.type === 'DM' ? getDmCallStats(c.id) : undefined,
      };
    });
    res.json({
      ok: true,
      officialGroupId: OFFICIAL_GROUP_ID,
      config,
      restrictions,
      conversations,
      users: Array.from(userMap.values()),
    });
  });

  app.get('/api/admin/chat/conversations/:conversationId/messages', requireAdminSession, (req: AuthedRequest, res) => {
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    setScopedMediaCookie(req, res);
    const messages = listMessagesForConversation(conv.id, 300);
    const statusMap = getLatestStatusSummaryMap(req.session!.sub, true);
    res.json({
      ok: true,
      conversation: enrichConversation(conv, req.session!.sub, statusMap, true),
      messages,
    });
  });

  app.patch('/api/admin/chat/groups/:conversationId', requireAdminSession, (req: AuthedRequest, res) => {
    const convId = String(req.params.conversationId);
    const updated = updateGroupAdminControls(convId, {
      ...(typeof req.body?.title === 'string' ? { title: req.body.title } : {}),
      ...(typeof req.body?.description === 'string' ? { description: req.body.description } : {}),
      ...(typeof req.body?.avatarUrl === 'string' ? { avatarUrl: req.body.avatarUrl } : {}),
      ...(typeof req.body?.locked === 'boolean' ? { locked: req.body.locked } : {}),
      ...(typeof req.body?.isPaid === 'boolean' ? { isPaid: req.body.isPaid } : {}),
      ...(typeof req.body?.paidPriceLabel === 'string' ? { paidPriceLabel: req.body.paidPriceLabel } : {}),
      ...(Array.isArray(req.body?.paidUserIds) ? { paidUserIds: req.body.paidUserIds } : {}),
      ...(Array.isArray(req.body?.paidAhUids) ? { paidAhUids: req.body.paidAhUids } : {}),
      ...(Array.isArray(req.body?.adminIds) ? { adminIds: req.body.adminIds } : {}),
      ...(typeof req.body?.ownerId === 'string' ? { ownerId: req.body.ownerId } : {}),
      ...(req.body?.privacy === 'PUBLIC' || req.body?.privacy === 'PRIVATE' ? { privacy: req.body.privacy } : {}),
      ...(req.body?.sendMode === 'EVERYONE' || req.body?.sendMode === 'ADMINS_ONLY' || req.body?.sendMode === 'SELECTED_MEMBERS'
        ? { sendMode: req.body.sendMode }
        : {}),
    });
    if (!updated) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    addAuditLog(
      req.session?.displayName || 'ADMIN',
      'CHAT_GROUP_ADMIN_UPDATED',
      updated.id,
      `title=${updated.title}, locked=${Boolean(updated.locked)}, paid=${Boolean(updated.isPaid)}`
    );
    emitToGroupMembers(updated, 'chat:group_updated', { conversationId: updated.id });
    emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    broadcastAdminWs({ type: 'chat:group_updated', payload: { conversationId: updated.id } });
    res.json({ ok: true, group: updated });
  });

  app.post('/api/admin/chat/groups/:conversationId/paid-access', requireAdminSession, (req: AuthedRequest, res) => {
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    const action = req.body?.action === 'revoke' ? 'revoke' : 'grant';
    const rawUid = String(req.body?.ahUid || '').trim().toUpperCase();
    const rawTraderId = String(req.body?.traderId || '').trim();

    let resolvedTraderId = rawTraderId;
    let resolvedAhUid = rawUid;
    if (rawUid && !resolvedTraderId) {
      const acct = findTraderAccountByAhUid(rawUid);
      if (acct) {
        resolvedTraderId = acct.traderId;
        resolvedAhUid = (acct.ahUid || rawUid).toUpperCase();
      }
    } else if (resolvedTraderId && !resolvedAhUid) {
      const acct = getTraderAccountById(resolvedTraderId);
      const prof = getUserProfile(resolvedTraderId);
      resolvedAhUid = (prof.ahUid || acct?.ahUid || '').toUpperCase();
    }

    if (!resolvedTraderId && !resolvedAhUid) {
      res.status(400).json({ error: 'Provide a valid AH UID or trader ID.' });
      return;
    }

    const userSet = new Set(conv.paidUserIds || []);
    const uidSet = new Set((conv.paidAhUids || []).map((x) => x.toUpperCase()));
    if (action === 'grant') {
      if (resolvedTraderId) userSet.add(resolvedTraderId);
      if (resolvedAhUid) uidSet.add(resolvedAhUid);
    } else {
      if (resolvedTraderId) userSet.delete(resolvedTraderId);
      if (resolvedAhUid) uidSet.delete(resolvedAhUid);
    }

    const updated = updateGroupAdminControls(conv.id, {
      paidUserIds: Array.from(userSet),
      paidAhUids: Array.from(uidSet),
    });
    if (updated) {
      emitToGroupMembers(updated, 'chat:group_updated', { conversationId: updated.id });
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
      if (resolvedTraderId) {
        sendWsToTrader(resolvedTraderId, { type: 'chat:conversation_updated', payload: { conversationId: updated.id } });
      }
    }
    res.json({ ok: true, group: updated });
  });

  app.post('/api/admin/chat/groups/:conversationId/icon', requireAdminSession, (req: AuthedRequest, res) => {
    const conv = getConversationById(String(req.params.conversationId));
    if (!conv || conv.type !== 'GROUP') {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    const dataBase64 = String(req.body?.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!dataBase64) {
      res.status(400).json({ error: 'Missing image payload.' });
      return;
    }
    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Group icon must be under 5 MB.' });
      return;
    }
    const detected = detectMagicMedia(buf);
    if (!detected || detected.kind !== 'IMAGE') {
      res.status(400).json({ error: 'Group icon must be PNG, JPEG, GIF, or WEBP.' });
      return;
    }
    const storedFileName = `grp-icon-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${detected.ext}`;
    const resolved = path.resolve(NORMAL_CHAT_MEDIA_DIR, storedFileName);
    if (!resolved.startsWith(NORMAL_CHAT_MEDIA_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid path.' });
      return;
    }
    fs.writeFileSync(resolved, buf);
    const attachment = registerNormalChatAttachment({
      kind: 'IMAGE',
      originalName: `group-icon.${detected.ext}`,
      storedFileName,
      mimeType: detected.mime,
      sizeBytes: buf.length,
      uploadedBy: req.session!.sub,
    });
    const updated = updateGroupAdminControls(conv.id, { avatarUrl: attachment.privateUrl });
    if (updated) {
      emitToGroupMembers(updated, 'chat:group_updated', { conversationId: updated.id });
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    }
    setScopedMediaCookie(req, res);
    res.json({ ok: true, group: updated });
  });

  app.post('/api/admin/chat/groups', requireAdminSession, (req: AuthedRequest, res) => {
    const title = String(req.body?.title || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!title || title.length < 2) {
      res.status(400).json({ error: 'Group name must be at least 2 characters.' });
      return;
    }
    const addAllUsers = Boolean(req.body?.addAllUsers);
    const memberIds = addAllUsers
      ? listTraderAccounts().map((a) => a.traderId)
      : Array.isArray(req.body?.memberIds)
      ? req.body.memberIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const conv = createGroupConversation({
      creatorId: req.session!.sub,
      title,
      description,
      memberIds,
      privacy: req.body?.privacy === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE',
    });
    const updated = updateGroupAdminControls(conv.id, {
      ...(typeof req.body?.avatarUrl === 'string' && req.body.avatarUrl.trim() ? { avatarUrl: req.body.avatarUrl } : {}),
      locked: Boolean(req.body?.locked),
      isPaid: Boolean(req.body?.isPaid),
      paidPriceLabel: typeof req.body?.paidPriceLabel === 'string' ? req.body.paidPriceLabel : '',
    });
    if (updated) {
      emitToGroupMembers(updated, 'chat:conversation_updated', { conversationId: updated.id });
    }
    res.status(201).json({ ok: true, group: updated || conv });
  });

  app.patch('/api/admin/chat/config', requireAdminSession, (req: AuthedRequest, res) => {
    const updated = updateNormalChatConfig({
      enabled: req.body?.enabled,
      dmEnabled: req.body?.dmEnabled,
      groupsEnabled: req.body?.groupsEnabled,
      maxFileSizeMb: req.body?.maxFileSizeMb,
      disabledMessage: req.body?.disabledMessage,
    });
    addAuditLog(req.session?.displayName || 'ADMIN', 'NORMAL_CHAT_CONFIG_UPDATED', 'normal_chat', JSON.stringify(updated));
    broadcastWs({ type: 'chat:config_updated', payload: updated });
    broadcastAdminWs({ type: 'chat:config_updated', payload: updated });
    res.json({ ok: true, config: updated });
  });

  app.patch('/api/admin/chat/user/:traderId', requireAdminSession, (req: AuthedRequest, res) => {
    const traderId = String(req.params.traderId);
    const updated = setUserChatRestriction({
      traderId,
      muted: req.body?.muted,
      blocked: req.body?.blocked,
      reason: req.body?.reason,
      updatedBy: req.session?.displayName || req.session?.sub || 'ADMIN',
    });
    addAuditLog(
      req.session?.displayName || 'ADMIN',
      'NORMAL_CHAT_USER_RESTRICTION',
      traderId,
      `muted=${updated.muted}, blocked=${updated.blocked}`
    );
    sendWsToTrader(traderId, { type: 'chat:restriction_updated', payload: updated });
    res.json({ ok: true, restriction: updated });
  });

  app.delete('/api/admin/chat/message/:messageId', requireAdminSession, (req: AuthedRequest, res) => {
    const deleted = deleteNormalChatMessage(
      String(req.params.messageId),
      req.session?.displayName || req.session?.sub || 'ADMIN',
      true
    );
    if (!deleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const conv = getConversationById(deleted.conversationId);
    if (conv) {
      emitToGroupMembers(conv, 'chat:message_deleted', { conversationId: conv.id, message: deleted });
      emitToGroupMembers(conv, 'chat:message_updated', { conversationId: conv.id, message: deleted });
    }
    addAuditLog(req.session?.displayName || 'ADMIN', 'NORMAL_CHAT_MESSAGE_MODERATED', deleted.id, `Removed from ${deleted.conversationId}`);
    res.json({ ok: true, message: deleted });
  });
}
