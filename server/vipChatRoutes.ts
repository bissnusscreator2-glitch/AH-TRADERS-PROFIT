import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, NextFunction, Response } from 'express';
import multer from 'multer';
import {
  type AuthedRequest,
  checkRateLimit,
  getClientIp,
  extractBearerToken,
  parseCookies,
  requireAdminPermission,
  requireSession,
  signSessionToken,
  verifySessionToken,
} from './auth.ts';
import { isIpBlocked, isTraderSuspended } from './adminCenterStore.ts';
import { addAuditLog, findVipMemberByIdentity, getUserProfile } from './store.ts';
import {
  applyUidFeatureAction,
  evaluateUserFeatureEntitlement,
  getVipChatAdminConfig,
  grantPaidFeatureEntitlement,
  listFeatureRegistry,
  listUidControlAuditLogs,
  registerOrUpdateFeatureDefinition,
  resolveUserIdentityByUid,
  setAccountSuspensionByUid,
  updateVipChatAdminConfig,
} from './adminCenterStore.ts';
import {
  appendVipChatMessage,
  appendVipGroupMessage,
  beginAiReplyLock,
  clearVipChatMessagesForUser,
  deletePrivateMedia,
  deleteVipGroupMessage,
  editVipGroupMessage,
  endAiReplyLock,
  ensureVipPrivateMediaDir,
  getPrivateMediaById,
  getVipChatMessagesForUser,
  getVipChatOnlineMembers,
  getVipChatUsageMetrics,
  getVipGroupMessageById,
  getVipGroupMessages,
  getVipMaxFileSizeMb,
  isVipGroupAiEnabled,
  isVipGroupChatEnabled,
  listPrivateMedia,
  registerPrivateMedia,
  resolveEffectiveMemberAccess,
  resolvePrivateMediaPath,
  setVipGroupAiEnabled,
  setVipGroupChatEnabled,
  setVipMaxFileSizeMb,
  toggleVipGroupReaction,
  touchMemberPresence,
  upsertMemberControlOverride,
  VIP_PRIVATE_MEDIA_DIR,
} from './vipChatStore.ts';
import { runVipChatAiReply } from './aiService.ts';
import type {
  FeatureGlobalMode,
  UidFeatureActionType,
  VipChatAttachment,
  VipChatMediaKind,
  VipMembershipTier,
} from '../src/types/admin.ts';

interface VipChatRoutesDeps {
  broadcastWs: (event: unknown) => void;
  broadcastAdminWs: (event: unknown) => void;
}

const VIP_ALLOWED_MIME: Record<string, { ext: string; kind: VipChatMediaKind }> = {
  // Photos
  'image/png': { ext: '.png', kind: 'PHOTO' },
  'image/jpeg': { ext: '.jpg', kind: 'PHOTO' },
  'image/webp': { ext: '.webp', kind: 'PHOTO' },
  'image/gif': { ext: '.gif', kind: 'PHOTO' },
  // Videos
  'video/mp4': { ext: '.mp4', kind: 'VIDEO' },
  'video/webm': { ext: '.webm', kind: 'VIDEO' },
  'video/quicktime': { ext: '.mov', kind: 'VIDEO' },
  // Voice / Audio
  'audio/webm': { ext: '.webm', kind: 'VOICE' },
  'audio/ogg': { ext: '.ogg', kind: 'VOICE' },
  'audio/mpeg': { ext: '.mp3', kind: 'VOICE' },
  'audio/wav': { ext: '.wav', kind: 'VOICE' },
  'audio/mp4': { ext: '.m4a', kind: 'VOICE' },
  'audio/x-m4a': { ext: '.m4a', kind: 'VOICE' },
  // Documents / Files
  'application/pdf': { ext: '.pdf', kind: 'FILE' },
  'text/plain': { ext: '.txt', kind: 'FILE' },
  'text/csv': { ext: '.csv', kind: 'FILE' },
};

function verifyVipMediaMagicBytes(filePath: string, mime: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (bytesRead < 4) return false;
    if (mime === 'image/png') {
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    }
    if (mime === 'image/jpeg') {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mime === 'image/webp') {
      return bytesRead >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    }
    if (mime === 'image/gif') {
      return buf.subarray(0, 3).toString('ascii') === 'GIF';
    }
    if (mime === 'application/pdf') {
      return buf.subarray(0, 4).toString('ascii') === '%PDF';
    }
    if (mime === 'video/mp4' || mime === 'video/quicktime' || mime === 'audio/mp4' || mime === 'audio/x-m4a') {
      return bytesRead >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
    }
    if (mime === 'video/webm' || mime === 'audio/webm') {
      return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    }
    if (mime === 'audio/ogg') {
      return buf.subarray(0, 4).toString('ascii') === 'OggS';
    }
    if (mime === 'audio/wav') {
      return bytesRead >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE';
    }
    if (mime === 'audio/mpeg') {
      return buf.subarray(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
    }
    if (mime === 'text/plain' || mime === 'text/csv') {
      return !buf.subarray(0, bytesRead).includes(0);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Reads actual duration (seconds) from a WebM EBML Info.Duration element if present.
 * Protects against stale/zero client timers when storing voice messages.
 */
function readWebmDurationSec(filePath: string): number | undefined {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4096);
    const bytesRead = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    if (bytesRead < 64) return undefined;
    if (buf[0] !== 0x1a || buf[1] !== 0x45 || buf[2] !== 0xdf || buf[3] !== 0xa3) return undefined;

    const infoPos = buf.indexOf(Buffer.from([0x15, 0x49, 0xa9, 0x66]), 4);
    if (infoPos === -1 || infoPos >= bytesRead - 8) return undefined;

    let timecodeScaleNs = 1_000_000;
    const scanEnd = Math.min(bytesRead - 12, infoPos + 512);
    for (let i = infoPos + 4; i < scanEnd; i++) {
      if (buf[i] === 0x2a && buf[i + 1] === 0xd7 && buf[i + 2] === 0xb1) {
        const sizeByte = buf[i + 3];
        if ((sizeByte & 0x80) !== 0) {
          const len = sizeByte & 0x7f;
          if (len >= 1 && len <= 4 && i + 4 + len <= bytesRead) {
            let val = 0;
            for (let j = 0; j < len; j++) val = val * 256 + buf[i + 4 + j];
            if (val > 0) timecodeScaleNs = val;
          }
        }
        break;
      }
    }

    for (let i = infoPos + 4; i < scanEnd; i++) {
      if (buf[i] === 0x44 && buf[i + 1] === 0x89) {
        const sizeByte = buf[i + 2];
        let rawDuration = NaN;
        if (sizeByte === 0x84 && i + 7 <= bytesRead) {
          rawDuration = buf.readFloatBE(i + 3);
        } else if (sizeByte === 0x88 && i + 11 <= bytesRead) {
          rawDuration = buf.readDoubleBE(i + 3);
        }
        if (Number.isFinite(rawDuration) && rawDuration > 0) {
          const sec = (rawDuration * timecodeScaleNs) / 1_000_000_000;
          if (Number.isFinite(sec) && sec > 0.1 && sec <= 3600) {
            return Math.max(1, Math.round(sec));
          }
        }
        break;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function shouldAiRespondToGroupMessage(text: string, hasImage: boolean, explicitAskAi: boolean): boolean {
  if (explicitAskAi) return true;
  const clean = text.trim().toLowerCase();
  if (!clean) return hasImage;
  if (/@\s*(ai|ah|assistant|gemini|bot)\b/.test(clean)) return true;
  if (/\b(ah ai|ai assistant|hey ai|hi ai|ai tell|ai explain|ai analyze|ai check)\b/.test(clean)) return true;
  // Avoid interrupting casual short human chat ("ok", "thanks", "hello bro", etc.)
  if (clean.length < 10) return false;
  if (/^(hi|hello|hey|salam|assalam|aoa|ws|ok|okay|thanks|thank you|shukriya|good|nice|yes|no|ji|acha|theek)\b[!.\s]*$/.test(clean)) {
    return false;
  }
  // Questions or chart-analysis intent directed to the group room
  const hasQuestion = clean.includes('?');
  const hasTradingAsk =
    /\b(analyze|analysis|explain|what is|how to|why is|setup|entry|stop loss|sl|tp|buy or sell|liquidity|footprint|order block|fvg|bos|choch|rsi|macd|ema|risk)\b/.test(
      clean
    );
  return hasQuestion && hasTradingAsk;
}

const vipMediaStorage = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureVipPrivateMediaDir();
      cb(null, VIP_PRIVATE_MEDIA_DIR);
    },
    filename: (_req, file, cb) => {
      const normalizedMime = file.mimetype.split(';')[0].trim().toLowerCase();
      const meta = VIP_ALLOWED_MIME[normalizedMime];
      const ext = meta ? meta.ext : '.bin';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const normalizedMime = file.mimetype.split(';')[0].trim().toLowerCase();
    if (VIP_ALLOWED_MIME[normalizedMime]) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file type. Allowed: PNG, JPG, WEBP, GIF, MP4, WEBM, MOV, OGG, MP3, WAV, M4A, PDF, TXT, CSV.'));
    }
  },
});

function buildEnrichedVipConfig() {
  const base = getVipChatAdminConfig();
  const rawNotice = String(base.systemNotice || '').trim();
  const cleanNotice = /Powered by your active AI provider/i.test(rawNotice) ? '' : rawNotice;
  return {
    ...base,
    systemNotice: cleanNotice,
    aiEnabled: isVipGroupAiEnabled(),
    groupChatEnabled: isVipGroupChatEnabled(),
    maxFileSizeMb: getVipMaxFileSizeMb(),
  };
}

export function registerVipChatAndUidControlRoutes(
  app: Express,
  deps: VipChatRoutesDeps
): void {
  const { broadcastWs, broadcastAdminWs } = deps;

  const actorInfo = (req: AuthedRequest) => ({
    adminUid: req.session?.adminUserId || req.session?.sub || 'ADMIN',
    adminName: req.session?.displayName || req.session?.adminUserId || 'AH Admin',
  });

  const requireGroupAccess = (req: AuthedRequest) => {
    const traderId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    return resolveEffectiveMemberAccess({ traderId, isAdmin });
  };

  // =========================================================================
  // 1. REAL-TIME VIP GROUP CHAT ENDPOINTS (Human + Admin + Optional AH AI)
  // =========================================================================

  const VIP_MEDIA_COOKIE = 'ah_vip_media';

  const isSecureReq = (req: AuthedRequest): boolean => {
    if (req.secure) return true;
    const proto = req.headers['x-forwarded-proto'];
    return typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https';
  };

  const setVipMediaCookie = (req: AuthedRequest, res: Response) => {
    if (!req.session) return;
    const scopedToken = signSessionToken({
      sub: req.session.sub,
      role: req.session.role,
      displayName: req.session.displayName,
      adminUserId: req.session.adminUserId,
      adminRole: req.session.adminRole,
      permissions: req.session.permissions,
    });
    const parts = [
      `${VIP_MEDIA_COOKIE}=${encodeURIComponent(scopedToken)}`,
      'Path=/api/vip-chat/media',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=7200',
    ];
    if (isSecureReq(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  };

  const clearVipMediaCookie = (req: AuthedRequest, res: Response) => {
    const parts = [
      `${VIP_MEDIA_COOKIE}=`,
      'Path=/api/vip-chat/media',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isSecureReq(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  };

  const requireMediaSession = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    if (isIpBlocked(ip)) {
      res.status(403).json({ error: 'Access denied from this IP address.', code: 'IP_BLOCKED' });
      return;
    }
    const bearer = extractBearerToken(req);
    const cookieToken = !bearer ? parseCookies(req)[VIP_MEDIA_COOKIE] || null : null;
    const token = bearer || cookieToken;
    if (!token) {
      res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
      return;
    }
    const session = verifySessionToken(token);
    if (!session) {
      res.status(401).json({ error: 'Session expired or invalid', code: 'SESSION_EXPIRED' });
      return;
    }
    if (session.role !== 'ADMIN') {
      const susp = isTraderSuspended(session.sub);
      if (susp.suspended) {
        res.status(403).json({ error: susp.reason || 'Account suspended by Administrator.', code: 'USER_SUSPENDED' });
        return;
      }
    }
    req.session = session;
    next();
  };

  app.get('/api/vip-chat/group', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const access = requireGroupAccess(req);
    const config = buildEnrichedVipConfig();
    const vipMember = findVipMemberByIdentity(traderId);
    const entitlement = evaluateUserFeatureEntitlement({
      traderId,
      featureId: 'vip_chat',
      isAdmin,
      vipMember,
    });

    if (access.vipChatAllowed) {
      const profile = getUserProfile(traderId);
      touchMemberPresence(access.ahUid, traderId, profile.displayName || req.session?.displayName || 'Trader', access.role);
      setVipMediaCookie(req, res);
    } else {
      clearVipMediaCookie(req, res);
    }

    res.json({
      access: {
        ...access,
        effectiveStatus: access.accountSuspended
          ? 'SUSPENDED'
          : access.accountLocked
          ? 'LOCKED'
          : entitlement.effectiveStatus,
      },
      config: {
        enabled: config.enabled && config.groupChatEnabled,
        aiEnabled: config.aiEnabled,
        groupChatEnabled: config.groupChatEnabled,
        maxFileSizeMb: config.maxFileSizeMb,
        globalMode: config.globalMode,
        welcomeMessage: config.welcomeMessage,
        systemNotice: config.systemNotice,
        priceUsd: config.priceUsd,
        updatedAt: config.updatedAt,
      },
      messages: access.vipChatAllowed ? getVipGroupMessages(200) : [],
      onlineMembers: access.vipChatAllowed ? getVipChatOnlineMembers() : [],
    });
  });

  app.post('/api/vip-chat/group/presence', requireSession, (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed) {
      res.status(403).json({ error: access.blockReason || 'VIP Chat access denied.' });
      return;
    }
    const profile = getUserProfile(req.session!.sub);
    touchMemberPresence(
      access.ahUid,
      req.session!.sub,
      profile.displayName || req.session?.displayName || 'Trader',
      access.role
    );
    const members = getVipChatOnlineMembers();
    broadcastWs({ type: 'vipchat:presence', payload: { onlineMembers: members } });
    res.json({ ok: true, onlineMembers: members });
  });

  app.post('/api/vip-chat/group/upload', requireSession, (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed) {
      res.status(403).json({ error: access.blockReason || 'Upload denied: VIP Chat access required.' });
      return;
    }
    const limitCheck = checkRateLimit(`vip_upload:${req.session!.sub}`);
    if (!limitCheck.allowed) {
      res.status(429).json({ error: `Too many uploads. Retry in ${limitCheck.retryAfterSec}s.` });
      return;
    }

    vipMediaStorage.single('file')(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err.message || 'Invalid media upload.' });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No media file provided.' });
        return;
      }

      const maxBytes = getVipMaxFileSizeMb() * 1024 * 1024;
      const rawMime = file.mimetype.split(';')[0].trim().toLowerCase();
      const normalizedMime =
        (rawMime === 'video/webm' && /^voice[-_]/i.test(file.originalname || ''))
          ? 'audio/webm'
          : rawMime === 'video/mp4' && /^voice[-_]/i.test(file.originalname || '')
          ? 'audio/mp4'
          : rawMime;
      const meta = VIP_ALLOWED_MIME[normalizedMime];
      if (!meta || file.size <= 0 || file.size > maxBytes || !verifyVipMediaMagicBytes(file.path, normalizedMime)) {
        try {
          fs.unlinkSync(file.path);
        } catch {
          // ignore
        }
        res.status(400).json({
          error:
            file.size <= 0
              ? 'Uploaded media file is empty. Empty voice recordings cannot be sent.'
              : file.size > maxBytes
              ? `File exceeds admin limit of ${getVipMaxFileSizeMb()} MB.`
              : 'File signature failed validation or unsupported file type.',
        });
        return;
      }

      const profile = getUserProfile(req.session!.sub);
      const durationRaw = Number(req.body?.durationSec);
      const clientDurationSec =
        Number.isFinite(durationRaw) && durationRaw > 0 ? Math.min(3600, Math.max(1, Math.round(durationRaw))) : undefined;
      const containerDurationSec =
        meta.kind === 'VOICE' && normalizedMime === 'audio/webm' ? readWebmDurationSec(file.path) : undefined;
      // Prefer real WebM container duration when it is valid and meaningfully disagrees with stale client duration (e.g. stale 1s)
      const durationSec =
        containerDurationSec !== undefined &&
        (clientDurationSec === undefined || Math.abs(containerDurationSec - clientDurationSec) >= 2 || (clientDurationSec === 1 && containerDurationSec > 1))
          ? containerDurationSec
          : clientDurationSec ?? containerDurationSec;
      const mediaId = `vipm-${crypto.randomUUID().slice(0, 12)}`;
      const safeOriginalName = path.basename(file.originalname || `upload${meta.ext}`).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
      const saved = registerPrivateMedia({
        id: mediaId,
        storedFileName: file.filename,
        originalName: safeOriginalName,
        mimeType: normalizedMime,
        kind: meta.kind,
        sizeBytes: file.size,
        ...(durationSec !== undefined ? { durationSec } : {}),
        uploaderTraderId: req.session!.sub,
        uploaderAhUid: access.ahUid,
        uploaderDisplayName: profile.displayName || req.session?.displayName || 'Trader',
        roomId: 'vip-global',
        createdAt: new Date().toISOString(),
      });

      const attachment: VipChatAttachment = {
        id: saved.id,
        kind: saved.kind,
        originalName: saved.originalName,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        ...(saved.durationSec !== undefined ? { durationSec: saved.durationSec } : {}),
        privateUrl: `/api/vip-chat/media/${saved.id}`,
      };

      broadcastAdminWs({ type: 'vipchat:media-uploaded', payload: saved });
      res.status(201).json({ ok: true, attachment });
    });
  });

  // Strictly private authenticated media streaming with Range support for Video/Audio playback
  app.get('/api/vip-chat/media/:mediaId', requireMediaSession, (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed) {
      res.status(403).json({ error: 'Unauthorized: VIP Chat access required to view private media.' });
      return;
    }
    const mediaId = String(req.params.mediaId || '').trim();
    const rec = getPrivateMediaById(mediaId);
    if (!rec) {
      res.status(404).json({ error: 'Media file not found or removed.' });
      return;
    }
    const fullPath = resolvePrivateMediaPath(rec.storedFileName);
    if (!fullPath || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Media file unavailable on disk.' });
      return;
    }

    const stat = fs.statSync(fullPath);
    const total = stat.size;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Type', rec.mimeType);
    const safeName = rec.originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const forceDownload = req.query.download === '1';
    if (forceDownload || rec.kind === 'FILE') {
      res.setHeader(
        'Content-Disposition',
        `${forceDownload ? 'attachment' : 'inline'}; filename="${safeName}"`
      );
    }

    const range = req.headers.range;
    if (range && (rec.kind === 'VIDEO' || rec.kind === 'VOICE')) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      if (m) {
        const start = parseInt(m[1], 10);
        const end = m[2] ? parseInt(m[2], 10) : total - 1;
        if (start < total && end < total && start <= end) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('Content-Length', end - start + 1);
          fs.createReadStream(fullPath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', total);
    fs.createReadStream(fullPath).pipe(res);
  });

  app.post('/api/vip-chat/group/message', requireSession, async (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const access = requireGroupAccess(req);

    if (!access.vipChatAllowed) {
      res.status(403).json({
        error: access.blockReason || 'VIP Group Chat access denied.',
        code: access.accountSuspended ? 'ACCOUNT_SUSPENDED' : access.accountLocked ? 'ACCOUNT_LOCKED' : 'VIP_CHAT_DENIED',
      });
      return;
    }

    const rate = checkRateLimit(`vip_group:${traderId}`);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many messages. Retry in ${rate.retryAfterSec}s.`,
        retryAfterSec: rate.retryAfterSec,
      });
      return;
    }

    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const rawAttachments = Array.isArray(req.body?.attachmentIds) ? req.body.attachmentIds : [];
    const attachments: VipChatAttachment[] = [];
    for (const rawId of rawAttachments.slice(0, 6)) {
      const rec = getPrivateMediaById(String(rawId || ''));
      if (rec && (isAdmin || rec.uploaderTraderId === traderId)) {
        attachments.push({
          id: rec.id,
          kind: rec.kind,
          originalName: rec.originalName,
          mimeType: rec.mimeType,
          sizeBytes: rec.sizeBytes,
          ...(rec.durationSec !== undefined ? { durationSec: rec.durationSec } : {}),
          privateUrl: `/api/vip-chat/media/${rec.id}`,
        });
      }
    }

    if (!content && attachments.length === 0) {
      res.status(400).json({ error: 'Message text or media attachment is required.' });
      return;
    }
    if (content.length > 4000) {
      res.status(400).json({ error: 'Message exceeds 4000 character limit.' });
      return;
    }

    const profile = getUserProfile(traderId);
    const displayName = profile.displayName || req.session?.displayName || 'AH Trader';
    const clientMsgId = typeof req.body?.clientMsgId === 'string' ? req.body.clientMsgId.slice(0, 64) : undefined;
    const replyToId = typeof req.body?.replyToId === 'string' ? req.body.replyToId.slice(0, 64) : null;
    const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().slice(0, 20) : undefined;
    const timeframe = typeof req.body?.timeframe === 'string' ? req.body.timeframe.trim().slice(0, 12) : undefined;
    const explicitAskAi = Boolean(req.body?.askAi);

    touchMemberPresence(access.ahUid, traderId, displayName, access.role);

    const { message: savedMsg, duplicate } = appendVipGroupMessage({
      clientMsgId,
      senderTraderId: traderId,
      senderAhUid: access.ahUid,
      senderDisplayName: displayName,
      senderRole: access.role,
      content,
      replyToId,
      attachments,
    });

    if (!duplicate) {
      broadcastWs({ type: 'vipchat:group-message', payload: savedMsg });
      broadcastAdminWs({ type: 'vipchat:usage-updated', payload: { traderId, messageId: savedMsg.id } });
    }

    // STRICT ADMIN AI MASTER SWITCH:
    // If disabled, NEVER call Gemini, NEVER let users toggle via prompt/body, return immediately so human chat works seamlessly!
    const aiMasterEnabled = isVipGroupAiEnabled();
    const hasPhoto = attachments.some((a) => a.kind === 'PHOTO');
    const shouldRespond =
      !duplicate &&
      aiMasterEnabled &&
      access.aiAccessAllowed &&
      shouldAiRespondToGroupMessage(content, hasPhoto, explicitAskAi);

    if (shouldRespond && beginAiReplyLock(savedMsg.id)) {
      // Respond asynchronously so human message delivery is instant and never blocked by Gemini errors/latency
      void (async () => {
        try {
          broadcastWs({ type: 'vipchat:ai-typing', payload: { typing: true, triggerMessageId: savedMsg.id } });

          const history = getVipGroupMessages(24)
            .filter((m) => m.id !== savedMsg.id && !m.deletedAt)
            .map((m) => ({
              role: (m.senderRole === 'AI' ? 'assistant' : 'user') as 'assistant' | 'user',
              content: m.content,
              senderName: m.senderDisplayName,
              senderRole: m.senderRole,
            }));

          let imageBase64: string | undefined;
          let imageMimeType: string | undefined;
          const firstPhoto = attachments.find((a) => a.kind === 'PHOTO');
          if (firstPhoto) {
            const mediaRec = getPrivateMediaById(firstPhoto.id);
            const fullPath = mediaRec ? resolvePrivateMediaPath(mediaRec.storedFileName) : null;
            if (mediaRec && fullPath && fs.existsSync(fullPath) && mediaRec.sizeBytes <= 6 * 1024 * 1024) {
              imageBase64 = fs.readFileSync(fullPath).toString('base64');
              imageMimeType = mediaRec.mimeType;
            }
          }

          // Re-verify master switch right before invoking Gemini
          if (!isVipGroupAiEnabled()) return;

          const aiRes = await runVipChatAiReply({
            message: content,
            history,
            userDisplayName: displayName,
            symbol,
            timeframe,
            imageBase64,
            imageMimeType,
          });

          // Re-verify master switch again before posting reply so disabling takes effect IMMEDIATELY
          if (!isVipGroupAiEnabled()) return;

          if (aiRes.ok && aiRes.reply) {
            const { message: aiMsg, duplicate: aiDup } = appendVipGroupMessage({
              senderTraderId: 'AH_AI_ASSISTANT',
              senderAhUid: 'AH-AI-BOT',
              senderDisplayName: 'AH AI Assistant',
              senderRole: 'AI',
              content: aiRes.reply,
              replyToId: savedMsg.id,
              aiTriggerMessageId: savedMsg.id,
              providerName: aiRes.providerName,
              modelId: aiRes.modelId,
            });
            if (!aiDup) {
              broadcastWs({ type: 'vipchat:group-message', payload: aiMsg });
            }
          } else {
            const errNote = aiRes.error || 'AI provider unavailable. Human group chat continues normally.';
            const { message: aiErrMsg, duplicate: aiDup } = appendVipGroupMessage({
              senderTraderId: 'AH_AI_ASSISTANT',
              senderAhUid: 'AH-AI-BOT',
              senderDisplayName: 'AH AI Assistant',
              senderRole: 'AI',
              content: `AI is temporarily unavailable (${aiRes.providerName} · ${aiRes.modelId}): ${errNote}`,
              replyToId: savedMsg.id,
              aiTriggerMessageId: savedMsg.id,
              providerName: aiRes.providerName,
              modelId: aiRes.modelId,
              error: errNote,
            });
            if (!aiDup) {
              broadcastWs({ type: 'vipchat:group-message', payload: aiErrMsg });
            }
          }
        } catch (aiErr) {
          const msg = aiErr instanceof Error ? aiErr.message : 'Unexpected AI error';
          const { message: errMsg } = appendVipGroupMessage({
            senderTraderId: 'AH_AI_ASSISTANT',
            senderAhUid: 'AH-AI-BOT',
            senderDisplayName: 'AH AI Assistant',
            senderRole: 'AI',
            content: `AI Assistant error: ${msg}. Human chat remains active.`,
            replyToId: savedMsg.id,
            aiTriggerMessageId: savedMsg.id,
            error: msg,
          });
          broadcastWs({ type: 'vipchat:group-message', payload: errMsg });
        } finally {
          endAiReplyLock(savedMsg.id);
          broadcastWs({ type: 'vipchat:ai-typing', payload: { typing: false, triggerMessageId: savedMsg.id } });
        }
      })();
    }

    res.json({
      ok: true,
      message: savedMsg,
      duplicate,
      aiEnabled: aiMasterEnabled,
      aiTriggered: shouldRespond,
    });
  });

  app.patch('/api/vip-chat/group/message/:id', requireSession, (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed) {
      res.status(403).json({ error: access.blockReason || 'Access denied.' });
      return;
    }
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (!content || content.length > 4000) {
      res.status(400).json({ error: 'Valid edited message text (1-4000 chars) is required.' });
      return;
    }
    const updated = editVipGroupMessage(
      String(req.params.id),
      req.session!.sub,
      req.session?.role === 'ADMIN',
      content
    );
    if (!updated) {
      res.status(403).json({ error: 'Message not found or you do not have permission to edit it.' });
      return;
    }
    broadcastWs({ type: 'vipchat:group-updated', payload: updated });
    res.json({ ok: true, message: updated });
  });

  app.delete('/api/vip-chat/group/message/:id', requireSession, (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed && req.session?.role !== 'ADMIN') {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const existing = getVipGroupMessageById(String(req.params.id));
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const deleted = deleteVipGroupMessage(
      existing.id,
      req.session!.sub,
      access.ahUid,
      req.session?.role === 'ADMIN'
    );
    if (!deleted) {
      res.status(403).json({ error: 'Permission denied to delete this message.' });
      return;
    }
    broadcastWs({ type: 'vipchat:group-deleted', payload: deleted });
    res.json({ ok: true, message: deleted });
  });

  app.post('/api/vip-chat/group/message/:id/react', requireSession, (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed) {
      res.status(403).json({ error: access.blockReason || 'Access denied.' });
      return;
    }
    const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji : '';
    const updated = toggleVipGroupReaction(String(req.params.id), access.ahUid, emoji);
    if (!updated) {
      res.status(400).json({ error: 'Message not found or invalid reaction.' });
      return;
    }
    broadcastWs({ type: 'vipchat:group-updated', payload: updated });
    res.json({ ok: true, message: updated });
  });

  // Legacy 1:1 VIP chat endpoints preserved (strictly respecting AI master switch!)
  app.get('/api/vip-chat/session', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const vipMember = findVipMemberByIdentity(traderId);
    const entitlement = evaluateUserFeatureEntitlement({
      traderId,
      featureId: 'vip_chat',
      isAdmin,
      vipMember,
    });
    const config = buildEnrichedVipConfig();
    const access = requireGroupAccess(req);
    const messages = access.vipChatAllowed ? getVipChatMessagesForUser(traderId) : [];

    res.json({
      entitlement,
      config: {
        enabled: config.enabled,
        aiEnabled: config.aiEnabled,
        groupChatEnabled: config.groupChatEnabled,
        maxFileSizeMb: config.maxFileSizeMb,
        globalMode: config.globalMode,
        welcomeMessage: config.welcomeMessage,
        systemNotice: config.systemNotice,
        priceUsd: config.priceUsd,
      },
      messages,
    });
  });

  app.post('/api/vip-chat/message', requireSession, async (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed) {
      res.status(403).json({ error: access.blockReason || 'VIP Chat access denied.' });
      return;
    }
    const traderId = req.session!.sub;
    const limit = checkRateLimit(`vip_chat:${traderId}`);
    if (!limit.allowed) {
      res.status(429).json({
        error: `Too many VIP Chat requests. Please retry in ${limit.retryAfterSec}s.`,
        retryAfterSec: limit.retryAfterSec,
      });
      return;
    }
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 4000) {
      res.status(400).json({ error: 'Message text (1-4000 chars) is required.' });
      return;
    }
    const userMsg = appendVipChatMessage({ traderId, role: 'user', content: message });
    if (!isVipGroupAiEnabled()) {
      res.json({
        ok: true,
        aiDisabled: true,
        userMessage: userMsg,
        messages: getVipChatMessagesForUser(traderId),
      });
      return;
    }
    const historyBefore = getVipChatMessagesForUser(traderId).map((m) => ({
      role: m.role,
      content: m.content,
    }));
    const aiRes = await runVipChatAiReply({
      message,
      history: historyBefore,
      userDisplayName: req.session?.displayName,
      symbol: typeof req.body?.symbol === 'string' ? req.body.symbol.trim().slice(0, 20) : undefined,
      timeframe: typeof req.body?.timeframe === 'string' ? req.body.timeframe.trim().slice(0, 12) : undefined,
    });
    if (!aiRes.ok || !aiRes.reply) {
      const errText = aiRes.error || 'AI provider failed to generate a response.';
      const errMsg = appendVipChatMessage({
        traderId,
        role: 'assistant',
        content: `AI Response Error (${aiRes.providerName} · ${aiRes.modelId}): ${errText}`,
        providerName: aiRes.providerName,
        modelId: aiRes.modelId,
        error: errText,
      });
      res.status(aiRes.httpStatus && aiRes.httpStatus >= 400 ? aiRes.httpStatus : 502).json({
        error: errText,
        userMessage: userMsg,
        assistantMessage: errMsg,
        messages: getVipChatMessagesForUser(traderId),
      });
      return;
    }
    const assistantMsg = appendVipChatMessage({
      traderId,
      role: 'assistant',
      content: aiRes.reply,
      providerName: aiRes.providerName,
      modelId: aiRes.modelId,
    });
    res.json({
      ok: true,
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      providerName: aiRes.providerName,
      modelId: aiRes.modelId,
      messages: getVipChatMessagesForUser(traderId),
    });
  });

  app.delete('/api/vip-chat/history', requireSession, (req: AuthedRequest, res) => {
    const access = requireGroupAccess(req);
    if (!access.vipChatAllowed) {
      res.status(403).json({ error: access.blockReason || 'Access denied.' });
      return;
    }
    res.json({ ok: true, cleared: clearVipChatMessagesForUser(req.session!.sub) });
  });

  // =========================================================================
  // 2. ADMIN VIP CHAT CONTROL & MASTER AI SWITCH
  // =========================================================================

  app.get(
    '/api/admin/vip-chat/config',
    requireAdminPermission('lock.manage'),
    (_req: AuthedRequest, res) => {
      res.json({
        config: buildEnrichedVipConfig(),
        usage: getVipChatUsageMetrics(),
        onlineMembers: getVipChatOnlineMembers(),
        mediaCount: listPrivateMedia(200).length,
      });
    }
  );

  // Dedicated Master AI Switch — takes effect IMMEDIATELY, strictly admin-only
  app.patch(
    '/api/admin/vip-chat/ai-switch',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      if (typeof req.body?.aiEnabled !== 'boolean') {
        res.status(400).json({ error: 'Boolean aiEnabled is required.' });
        return;
      }
      const actor = actorInfo(req);
      const prev = isVipGroupAiEnabled();
      const next = setVipGroupAiEnabled(req.body.aiEnabled);
      addAuditLog(
        actor.adminUid,
        next ? 'VIP_CHAT_AI_ENABLED' : 'VIP_CHAT_AI_DISABLED',
        'vip_chat_ai',
        `aiEnabled: ${prev} -> ${next}`
      );
      const config = buildEnrichedVipConfig();
      broadcastWs({ type: 'vipchat:config-updated', payload: { aiEnabled: next, groupChatEnabled: config.groupChatEnabled, updatedAt: new Date().toISOString() } });
      broadcastAdminWs({ type: 'vipchat:config-updated', payload: config });
      res.json({ ok: true, aiEnabled: next, config });
    }
  );

  app.patch(
    '/api/admin/vip-chat/config',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      const b = req.body || {};
      const actor = actorInfo(req);
      if (typeof b.aiEnabled === 'boolean') setVipGroupAiEnabled(b.aiEnabled);
      if (typeof b.groupChatEnabled === 'boolean') setVipGroupChatEnabled(b.groupChatEnabled);
      if (typeof b.maxFileSizeMb === 'number' && Number.isFinite(b.maxFileSizeMb)) setVipMaxFileSizeMb(b.maxFileSizeMb);

      const updated = updateVipChatAdminConfig(
        {
          ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
          ...(b.globalMode === 'FREE' || b.globalMode === 'PAID' || b.globalMode === 'DISABLED'
            ? { globalMode: b.globalMode }
            : {}),
          ...(typeof b.welcomeMessage === 'string' ? { welcomeMessage: b.welcomeMessage.slice(0, 600) } : {}),
          ...(typeof b.systemNotice === 'string' ? { systemNotice: b.systemNotice.slice(0, 600) } : {}),
          ...(typeof b.lockedTitle === 'string' ? { lockedTitle: b.lockedTitle.slice(0, 80) } : {}),
          ...(typeof b.lockedMessage === 'string' ? { lockedMessage: b.lockedMessage.slice(0, 400) } : {}),
          ...(typeof b.paidTitle === 'string' ? { paidTitle: b.paidTitle.slice(0, 80) } : {}),
          ...(typeof b.paidMessage === 'string' ? { paidMessage: b.paidMessage.slice(0, 400) } : {}),
          ...(typeof b.suspendedTitle === 'string' ? { suspendedTitle: b.suspendedTitle.slice(0, 80) } : {}),
          ...(typeof b.suspendedMessage === 'string' ? { suspendedMessage: b.suspendedMessage.slice(0, 400) } : {}),
          ...(typeof b.disabledMessage === 'string' ? { disabledMessage: b.disabledMessage.slice(0, 400) } : {}),
          ...(typeof b.priceUsd === 'number' && Number.isFinite(b.priceUsd) ? { priceUsd: b.priceUsd } : {}),
        },
        { ...actor, reason: typeof b.reason === 'string' ? b.reason : undefined }
      );
      const enriched = {
        ...updated,
        aiEnabled: isVipGroupAiEnabled(),
        groupChatEnabled: isVipGroupChatEnabled(),
        maxFileSizeMb: getVipMaxFileSizeMb(),
      };
      addAuditLog(
        actor.adminUid,
        'VIP_CHAT_GLOBAL_UPDATED',
        'vip_chat',
        `enabled=${enriched.enabled}, group=${enriched.groupChatEnabled}, ai=${enriched.aiEnabled}, mode=${enriched.globalMode}`
      );
      broadcastWs({ type: 'vipchat:config-updated', payload: enriched });
      broadcastWs({ type: 'policy:updated', payload: { featureId: 'vip_chat', globalMode: enriched.globalMode } });
      broadcastAdminWs({ type: 'vipchat:config-updated', payload: enriched });
      res.json({ ok: true, config: enriched, usage: getVipChatUsageMetrics() });
    }
  );

  // Admin message moderation & private media management
  app.get('/api/admin/vip-chat/messages', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ messages: getVipGroupMessages(250) });
  });

  app.delete('/api/admin/vip-chat/messages/:id', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = actorInfo(req);
    const deleted = deleteVipGroupMessage(String(req.params.id), actor.adminUid, actor.adminUid, true);
    if (!deleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    addAuditLog(actor.adminUid, 'VIP_CHAT_MESSAGE_MODERATED', deleted.id, `Removed message from ${deleted.senderAhUid}`);
    broadcastWs({ type: 'vipchat:group-deleted', payload: deleted });
    res.json({ ok: true, message: deleted });
  });

  app.get('/api/admin/vip-chat/media', requireAdminPermission('lock.manage'), (_req, res) => {
    res.json({ media: listPrivateMedia(200) });
  });

  app.delete('/api/admin/vip-chat/media/:mediaId', requireAdminPermission('lock.manage'), (req: AuthedRequest, res) => {
    const actor = actorInfo(req);
    const ok = deletePrivateMedia(String(req.params.mediaId));
    if (!ok) {
      res.status(404).json({ error: 'Media item not found.' });
      return;
    }
    addAuditLog(actor.adminUid, 'VIP_CHAT_MEDIA_DELETED', String(req.params.mediaId), 'Deleted private VIP media');
    broadcastWs({ type: 'vipchat:media-deleted', payload: { mediaId: String(req.params.mediaId) } });
    res.json({ ok: true });
  });

  // =========================================================================
  // 3. COMPLETE INDIVIDUAL & BULK ADMIN USER CONTROL (BY AH UID)
  // =========================================================================

  app.get(
    '/api/admin/uid-control/users',
    requireAdminPermission('lock.manage'),
    (_req: AuthedRequest, res) => {
      const usage = getVipChatUsageMetrics();
      res.json({
        users: usage.memberControls,
        total: usage.memberControls.length,
        onlineCount: usage.memberControls.filter((u) => u.online).length,
      });
    }
  );

  app.post(
    '/api/admin/uid-control/user-controls',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      try {
        const b = req.body || {};
        const targetUid = String(b.targetUid || '').trim();
        if (!targetUid) {
          res.status(400).json({ error: 'targetUid is required.' });
          return;
        }
        const user = resolveUserIdentityByUid(targetUid);
        if (!user) {
          res.status(404).json({ error: `No verified user found for UID "${targetUid}".` });
          return;
        }
        const actor = actorInfo(req);

        // Apply individual overrides immediately (strictly override membership defaults)
        const patch: Parameters<typeof upsertMemberControlOverride>[2] = {};
        if (b.membershipTier === 'FREE' || b.membershipTier === 'PAID' || b.membershipTier === 'VIP') {
          patch.membershipTier = b.membershipTier as VipMembershipTier;
        }
        if (typeof b.accountLocked === 'boolean') patch.accountLocked = b.accountLocked;
        if (typeof b.isTeamMember === 'boolean') patch.isTeamMember = b.isTeamMember;
        if (b.aiAccessExplicit === 'DEFAULT' || b.aiAccessExplicit === 'ALLOW' || b.aiAccessExplicit === 'LOCK') {
          patch.aiAccessExplicit = b.aiAccessExplicit;
        }
        if (b.vipChatExplicit === 'DEFAULT' || b.vipChatExplicit === 'ALLOW' || b.vipChatExplicit === 'LOCK') {
          patch.vipChatExplicit = b.vipChatExplicit;
        }
        if (b.customPermissions && typeof b.customPermissions === 'object') {
          const cleanPerms: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(b.customPermissions as Record<string, unknown>)) {
            if (typeof v === 'boolean' && /^[a-zA-Z0-9_.-]{2,40}$/.test(k)) {
              // Prevent arbitrary admin escalation through custom permission bags
              if (!k.toLowerCase().includes('admin')) cleanPerms[k] = v;
            }
          }
          patch.customPermissions = cleanPerms;
        }

        const updatedOverride = upsertMemberControlOverride(user.traderId, user.ahUid, patch, actor.adminUid);

        // Sync existing feature overrides & suspension cleanly so ALL app routes enforce identically
        if (typeof b.accountSuspended === 'boolean') {
          setAccountSuspensionByUid({
            targetUid: user.ahUid,
            suspended: b.accountSuspended,
            reason: typeof b.reason === 'string' ? b.reason : undefined,
            adminUid: actor.adminUid,
            adminName: actor.adminName,
          });
        }
        if (patch.aiAccessExplicit === 'LOCK' || patch.aiAccessExplicit === 'ALLOW') {
          applyUidFeatureAction({
            targetUid: user.ahUid,
            featureId: 'ai_market_analysis',
            action: patch.aiAccessExplicit === 'LOCK' ? 'LOCK' : 'UNLOCK',
            reason: typeof b.reason === 'string' ? b.reason : 'Individual UID AI access update',
            adminUid: actor.adminUid,
            adminName: actor.adminName,
          });
        }
        if (patch.vipChatExplicit === 'LOCK' || patch.vipChatExplicit === 'ALLOW') {
          applyUidFeatureAction({
            targetUid: user.ahUid,
            featureId: 'vip_chat',
            action: patch.vipChatExplicit === 'LOCK' ? 'LOCK' : 'UNLOCK',
            reason: typeof b.reason === 'string' ? b.reason : 'Individual UID VIP Chat access update',
            adminUid: actor.adminUid,
            adminName: actor.adminName,
          });
        }

        addAuditLog(
          actor.adminUid,
          'ADMIN_USER_CONTROL_UPDATED',
          user.ahUid,
          JSON.stringify({ ...patch, ...(typeof b.accountSuspended === 'boolean' ? { accountSuspended: b.accountSuspended } : {}) }),
          { targetUserUid: user.ahUid, targetObjectId: user.traderId }
        );
        broadcastWs({ type: 'policy:updated', payload: { traderId: user.traderId, ahUid: user.ahUid } });
        res.json({
          ok: true,
          override: updatedOverride,
          effectiveAccess: resolveEffectiveMemberAccess({ traderId: user.traderId, isAdmin: false }),
        });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update user controls.' });
      }
    }
  );

  app.post(
    '/api/admin/uid-control/bulk-action',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      const b = req.body || {};
      const uids: string[] = Array.isArray(b.targetUids)
        ? b.targetUids.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 100)
        : [];
      const action = String(b.action || '').trim().toUpperCase();
      if (uids.length === 0 || !action) {
        res.status(400).json({ error: 'targetUids[] and action are required.' });
        return;
      }
      const actor = actorInfo(req);
      const results: Array<{ uid: string; ok: boolean; error?: string }> = [];

      for (const uid of uids) {
        const user = resolveUserIdentityByUid(uid);
        if (!user) {
          results.push({ uid, ok: false, error: 'User not found' });
          continue;
        }
        try {
          if (action === 'LOCK_ACCOUNT') upsertMemberControlOverride(user.traderId, user.ahUid, { accountLocked: true }, actor.adminUid);
          else if (action === 'UNLOCK_ACCOUNT') upsertMemberControlOverride(user.traderId, user.ahUid, { accountLocked: false }, actor.adminUid);
          else if (action === 'ENABLE_AI') upsertMemberControlOverride(user.traderId, user.ahUid, { aiAccessExplicit: 'ALLOW' }, actor.adminUid);
          else if (action === 'DISABLE_AI') upsertMemberControlOverride(user.traderId, user.ahUid, { aiAccessExplicit: 'LOCK' }, actor.adminUid);
          else if (action === 'ENABLE_VIP_CHAT') upsertMemberControlOverride(user.traderId, user.ahUid, { vipChatExplicit: 'ALLOW' }, actor.adminUid);
          else if (action === 'DISABLE_VIP_CHAT') upsertMemberControlOverride(user.traderId, user.ahUid, { vipChatExplicit: 'LOCK' }, actor.adminUid);
          else if (action === 'SET_FREE') upsertMemberControlOverride(user.traderId, user.ahUid, { membershipTier: 'FREE' }, actor.adminUid);
          else if (action === 'SET_PAID') upsertMemberControlOverride(user.traderId, user.ahUid, { membershipTier: 'PAID' }, actor.adminUid);
          else if (action === 'SET_VIP') upsertMemberControlOverride(user.traderId, user.ahUid, { membershipTier: 'VIP' }, actor.adminUid);
          else {
            results.push({ uid, ok: false, error: `Unknown bulk action "${action}"` });
            continue;
          }
          addAuditLog(actor.adminUid, `BULK_${action}`, user.ahUid, `Applied bulk ${action}`);
          broadcastWs({ type: 'policy:updated', payload: { traderId: user.traderId, ahUid: user.ahUid } });
          results.push({ uid, ok: true });
        } catch (err) {
          results.push({ uid, ok: false, error: err instanceof Error ? err.message : 'Failed' });
        }
      }
      res.json({ ok: true, results, usage: getVipChatUsageMetrics() });
    }
  );

  // Existing UID Feature Registry & Audit Log routes (preserved untouched)
  app.get(
    '/api/admin/uid-control/features',
    requireAdminPermission('lock.manage'),
    (_req: AuthedRequest, res) => {
      res.json({ features: listFeatureRegistry() });
    }
  );

  app.post(
    '/api/admin/uid-control/features',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      try {
        const b = req.body || {};
        const actor = actorInfo(req);
        const globalMode: FeatureGlobalMode =
          b.globalMode === 'FREE' || b.globalMode === 'PAID' || b.globalMode === 'DISABLED'
            ? b.globalMode
            : 'FREE';
        const def = registerOrUpdateFeatureDefinition({
          id: String(b.id || ''),
          name: String(b.name || b.id || ''),
          category: b.category,
          sectionId: typeof b.sectionId === 'string' ? b.sectionId : undefined,
          globalMode,
          description: typeof b.description === 'string' ? b.description : undefined,
          priceUsd: typeof b.priceUsd === 'number' ? b.priceUsd : undefined,
          adminUid: actor.adminUid,
          adminName: actor.adminName,
        });
        broadcastWs({ type: 'policy:updated', payload: { featureId: def.id } });
        res.status(201).json({ ok: true, feature: def, features: listFeatureRegistry() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register feature.' });
      }
    }
  );

  app.get(
    '/api/admin/uid-control/search',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      const queryUid = typeof req.query.uid === 'string' ? req.query.uid.trim() : '';
      if (!queryUid) {
        res.status(400).json({ error: 'ENTER USER PROFILE UID is required.' });
        return;
      }
      const user = resolveUserIdentityByUid(queryUid);
      if (!user) {
        res.status(404).json({ error: `No verified user profile found for UID "${queryUid}".` });
        return;
      }
      const auditLogs = listUidControlAuditLogs({ targetUserUid: user.ahUid, limit: 80 });
      res.json({ ok: true, user, auditLogs });
    }
  );

  app.post(
    '/api/admin/uid-control/feature-action',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      try {
        const b = req.body || {};
        const targetUid = String(b.targetUid || '').trim();
        const featureId = String(b.featureId || '').trim();
        const action = String(b.action || '').trim().toUpperCase() as UidFeatureActionType;
        const validActions = new Set<UidFeatureActionType>([
          'MAKE_PAID',
          'LOCK',
          'UNLOCK',
          'SUSPEND',
          'MAKE_FREE',
          'REMOVE_OVERRIDE',
        ]);
        if (!targetUid || !featureId || !validActions.has(action)) {
          res.status(400).json({ error: 'Valid targetUid, featureId, and action are required.' });
          return;
        }
        const actor = actorInfo(req);
        const result = applyUidFeatureAction({
          targetUid,
          featureId,
          action,
          reason: typeof b.reason === 'string' ? b.reason : undefined,
          expiresAt: typeof b.expiresAt === 'string' || b.expiresAt === null ? b.expiresAt : undefined,
          adminUid: actor.adminUid,
          adminName: actor.adminName,
        });
        addAuditLog(
          actor.adminUid,
          `UID_FEATURE_${action}`,
          result.user.ahUid,
          `${result.evaluation.featureName}: ${result.auditEntry.previousState} -> ${result.auditEntry.newState}`,
          {
            targetUserUid: result.user.ahUid,
            targetObjectId: result.user.traderId,
            previousSetting: result.auditEntry.previousState,
            newSetting: result.auditEntry.newState,
            reason: result.auditEntry.reason,
          }
        );
        broadcastWs({
          type: 'policy:updated',
          payload: { traderId: result.user.traderId, featureId },
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to apply feature action.';
        res.status(msg.includes('No verified user') ? 404 : 400).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/admin/uid-control/grant-paid',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      try {
        const b = req.body || {};
        const targetUid = String(b.targetUid || '').trim();
        const featureId = String(b.featureId || '').trim();
        if (!targetUid || !featureId) {
          res.status(400).json({ error: 'targetUid and featureId are required.' });
          return;
        }
        const actor = actorInfo(req);
        const result = grantPaidFeatureEntitlement({
          targetUid,
          featureId,
          planName: typeof b.planName === 'string' ? b.planName : undefined,
          expiresAt: typeof b.expiresAt === 'string' || b.expiresAt === null ? b.expiresAt : undefined,
          paymentRequestId: typeof b.paymentRequestId === 'string' ? b.paymentRequestId : null,
          note: typeof b.note === 'string' ? b.note : undefined,
          revoke: Boolean(b.revoke),
          adminUid: actor.adminUid,
          adminName: actor.adminName,
        });
        addAuditLog(
          actor.adminUid,
          b.revoke ? 'UID_PAID_ENTITLEMENT_REVOKED' : 'UID_PAID_ENTITLEMENT_GRANTED',
          result.user.ahUid,
          `${result.evaluation.featureName}: ${result.auditEntry.previousState} -> ${result.auditEntry.newState}`,
          {
            targetUserUid: result.user.ahUid,
            targetObjectId: result.user.traderId,
            reason: result.auditEntry.reason,
          }
        );
        broadcastWs({
          type: 'policy:updated',
          payload: { traderId: result.user.traderId, featureId },
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to update paid entitlement.';
        res.status(msg.includes('No verified user') ? 404 : 400).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/admin/uid-control/account-suspension',
    requireAdminPermission('users.manage'),
    (req: AuthedRequest, res) => {
      try {
        const b = req.body || {};
        const targetUid = String(b.targetUid || '').trim();
        const suspended = Boolean(b.suspended);
        if (!targetUid) {
          res.status(400).json({ error: 'targetUid is required.' });
          return;
        }
        const actor = actorInfo(req);
        const result = setAccountSuspensionByUid({
          targetUid,
          suspended,
          reason: typeof b.reason === 'string' ? b.reason : undefined,
          expiresAt: typeof b.expiresAt === 'string' || b.expiresAt === null ? b.expiresAt : undefined,
          adminUid: actor.adminUid,
          adminName: actor.adminName,
        });
        addAuditLog(
          actor.adminUid,
          result.auditEntry.actionType,
          result.user.ahUid,
          `${result.auditEntry.previousState} -> ${result.auditEntry.newState}`,
          {
            targetUserUid: result.user.ahUid,
            targetObjectId: result.user.traderId,
            reason: result.auditEntry.reason,
          }
        );
        broadcastWs({
          type: 'policy:updated',
          payload: { traderId: result.user.traderId, suspended },
        });
        res.json({ ok: true, ...result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to update account suspension.';
        res.status(msg.includes('No verified user') ? 404 : 400).json({ error: msg });
      }
    }
  );

  app.get(
    '/api/admin/uid-control/audit-logs',
    requireAdminPermission('lock.manage'),
    (req: AuthedRequest, res) => {
      const targetUserUid = typeof req.query.uid === 'string' ? req.query.uid : undefined;
      const featureId = typeof req.query.featureId === 'string' ? req.query.featureId : undefined;
      const limit = Number(req.query.limit) || 150;
      res.json({
        logs: listUidControlAuditLogs({ targetUserUid, featureId, limit }),
      });
    }
  );
}
