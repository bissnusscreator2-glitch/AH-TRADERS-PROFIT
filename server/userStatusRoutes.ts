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
import { addAuditLog, getOrAssignAhUid, getUserProfile } from './store.ts';
import {
  STATUS_BG_PRESETS,
  STATUS_MEDIA_DIR,
  canViewerSeeStatus,
  createUserStatus,
  deleteUserStatus,
  getLatestStatusSummaryMap,
  getStatusById,
  listAllActiveStatusesAdmin,
  listVisibleStatusesForUser,
  recordStatusView,
  serializeStatusForViewer,
  updateUserStatus,
  type StatusMediaType,
  type StatusPrivacyMode,
} from './userStatusStore.ts';

interface UserStatusRoutesDeps {
  broadcastWs: (event: unknown) => void;
  sendWsToTrader: (traderId: string, event: unknown) => void;
  broadcastAdminWs: (event: unknown) => void;
}

const STATUS_MEDIA_COOKIE = 'ah_status_media';
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_VIDEO_BYTES = 15 * 1024 * 1024;

function detectStatusMedia(buf: Buffer): { mime: string; ext: string; mediaType: StatusMediaType; maxBytes: number } | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mime: 'image/png', ext: 'png', mediaType: 'IMAGE', maxBytes: MAX_IMAGE_BYTES };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg', mediaType: 'IMAGE', maxBytes: MAX_IMAGE_BYTES };
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp', mediaType: 'IMAGE', maxBytes: MAX_IMAGE_BYTES };
  }
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { mime: 'video/mp4', ext: 'mp4', mediaType: 'VIDEO', maxBytes: MAX_VIDEO_BYTES };
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { mime: 'video/webm', ext: 'webm', mediaType: 'VIDEO', maxBytes: MAX_VIDEO_BYTES };
  }
  return null;
}

function setStatusMediaCookie(req: AuthedRequest, res: Response) {
  if (!req.session) return;
  const scoped = signSessionToken({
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
    `${STATUS_MEDIA_COOKIE}=${encodeURIComponent(scoped)}`,
    'Path=/api/status/media',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=7200',
  ];
  if (isSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function requireStatusMediaSession(req: AuthedRequest, res: Response, next: NextFunction) {
  const bearer = extractBearerToken(req);
  const cookieToken = !bearer ? parseCookies(req)[STATUS_MEDIA_COOKIE] || null : null;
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

export function registerUserStatusRoutes(app: Express, deps: UserStatusRoutesDeps): void {
  const { broadcastWs, sendWsToTrader, broadcastAdminWs } = deps;

  // WhatsApp-style status feed grouped into My Status / Unviewed / Viewed
  app.get('/api/status/feed', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    setStatusMediaCookie(req, res);

    const visible = listVisibleStatusesForUser(viewerId, isAdmin);
    const serialized = visible.map((s) => serializeStatusForViewer(s, viewerId, isAdmin));

    const myStatuses = serialized.filter((s) => s.ownerId === viewerId);
    const othersByOwner = new Map<string, typeof serialized>();
    for (const s of serialized) {
      if (s.ownerId === viewerId) continue;
      const arr = othersByOwner.get(s.ownerId) || [];
      arr.push(s);
      othersByOwner.set(s.ownerId, arr);
    }

    const unviewedGroups: Array<{
      ownerId: string;
      ownerAhUid: string;
      ownerDisplayName: string;
      ownerAvatarUrl: string;
      latestAt: string;
      statuses: typeof serialized;
      hasUnviewed: boolean;
    }> = [];
    const viewedGroups: typeof unviewedGroups = [];

    for (const [ownerId, list] of othersByOwner.entries()) {
      const sorted = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const hasUnviewed = sorted.some((s) => !s.viewedByMe);
      const latest = sorted[sorted.length - 1];
      const group = {
        ownerId,
        ownerAhUid: latest.ownerAhUid,
        ownerDisplayName: latest.ownerDisplayName,
        ownerAvatarUrl: latest.ownerAvatarUrl,
        latestAt: latest.createdAt,
        statuses: sorted,
        hasUnviewed,
      };
      if (hasUnviewed) unviewedGroups.push(group);
      else viewedGroups.push(group);
    }

    unviewedGroups.sort((a, b) => b.latestAt.localeCompare(a.latestAt));
    viewedGroups.sort((a, b) => b.latestAt.localeCompare(a.latestAt));

    res.json({
      ok: true,
      bgPresets: STATUS_BG_PRESETS,
      myStatuses: myStatuses.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      unviewedGroups,
      viewedGroups,
      summaryByOwnerId: getLatestStatusSummaryMap(viewerId, isAdmin),
    });
  });

  // Publish new status (text / image / short video)
  app.post('/api/status', requireSession, (req: AuthedRequest, res) => {
    const ownerId = req.session!.sub;
    const profile = getUserProfile(ownerId);
    const ahUid = profile.ahUid || getOrAssignAhUid(ownerId);
    const displayName = profile.displayName || req.session?.displayName || 'AH Trader';
    const avatarUrl = profile.avatarUrl || '';

    const text = String(req.body?.text || '').trim().slice(0, 250);
    const bgColor = String(req.body?.bgColor || STATUS_BG_PRESETS[0]);
    const privacyMode: StatusPrivacyMode =
      req.body?.privacyMode === 'ONLY_SELECTED' || req.body?.privacyMode === 'HIDE_FROM'
        ? req.body.privacyMode
        : 'EVERYONE';
    const allowedUserIds = Array.isArray(req.body?.allowedUserIds) ? req.body.allowedUserIds.map(String) : [];
    const hiddenUserIds = Array.isArray(req.body?.hiddenUserIds) ? req.body.hiddenUserIds.map(String) : [];

    const mediaBase64 = String(req.body?.mediaBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    let mediaType: StatusMediaType = 'TEXT';
    let mediaFileName: string | undefined;
    let mediaMimeType: string | undefined;
    let mediaSizeBytes: number | undefined;

    if (mediaBase64) {
      const buf = Buffer.from(mediaBase64, 'base64');
      const detected = detectStatusMedia(buf);
      if (!detected) {
        res.status(400).json({ error: 'Unsupported status media. Allowed: PNG, JPEG, WEBP images or MP4/WEBM videos.' });
        return;
      }
      if (buf.length > detected.maxBytes) {
        res.status(400).json({
          error: detected.mediaType === 'IMAGE'
            ? 'Status image must be 6 MB or smaller.'
            : 'Status video must be 15 MB or smaller.',
        });
        return;
      }
      mediaFileName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${detected.ext}`;
      const target = path.resolve(STATUS_MEDIA_DIR, mediaFileName);
      if (!target.startsWith(STATUS_MEDIA_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload path.' });
        return;
      }
      fs.writeFileSync(target, buf);
      mediaType = detected.mediaType;
      mediaMimeType = detected.mime;
      mediaSizeBytes = buf.length;
    } else if (!text) {
      res.status(400).json({ error: 'Write a status message (up to 250 chars) or upload an image/video.' });
      return;
    }

    const created = createUserStatus({
      ownerId,
      ownerAhUid: ahUid,
      ownerDisplayName: displayName,
      ownerAvatarUrl: avatarUrl,
      mediaType,
      text,
      bgColor,
      mediaFileName,
      mediaMimeType,
      mediaSizeBytes,
      privacyMode,
      allowedUserIds,
      hiddenUserIds,
    });

    setStatusMediaCookie(req, res);
    // Notify authorized feeds via WS without leaking private content in broadcast payload
    broadcastWs({ type: 'status:changed', payload: { ownerId, statusId: created.id, action: 'created' } });
    broadcastAdminWs({ type: 'status:changed', payload: { ownerId, statusId: created.id, action: 'created' } });

    res.status(201).json({ ok: true, status: serializeStatusForViewer(created, ownerId, false) });
  });

  // Edit own status
  app.patch('/api/status/:statusId', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const updated = updateUserStatus({
      statusId: String(req.params.statusId),
      ownerId: viewerId,
      isAdmin,
      text: typeof req.body?.text === 'string' ? req.body.text : undefined,
      bgColor: typeof req.body?.bgColor === 'string' ? req.body.bgColor : undefined,
      privacyMode: req.body?.privacyMode,
      allowedUserIds: req.body?.allowedUserIds,
      hiddenUserIds: req.body?.hiddenUserIds,
    });
    if (!updated) {
      res.status(403).json({ error: 'Status not found or you do not have permission to edit it.' });
      return;
    }
    broadcastWs({ type: 'status:changed', payload: { ownerId: updated.ownerId, statusId: updated.id, action: 'updated' } });
    res.json({ ok: true, status: serializeStatusForViewer(updated, viewerId, isAdmin) });
  });

  // Delete own status (or Admin moderation)
  app.delete('/api/status/:statusId', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const deleted = deleteUserStatus(String(req.params.statusId), viewerId, isAdmin);
    if (!deleted) {
      res.status(403).json({ error: 'Status not found or not permitted to delete.' });
      return;
    }
    broadcastWs({ type: 'status:changed', payload: { ownerId: deleted.ownerId, statusId: deleted.id, action: 'deleted' } });
    res.json({ ok: true });
  });

  // Record a real view on another user's status (owner's own view ignored)
  app.post('/api/status/:statusId/view', requireSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const profile = getUserProfile(viewerId);
    const result = recordStatusView({
      statusId: String(req.params.statusId),
      viewerId,
      viewerAhUid: profile.ahUid || getOrAssignAhUid(viewerId),
      viewerDisplayName: profile.displayName || req.session?.displayName || 'AH Trader',
      viewerAvatarUrl: profile.avatarUrl || '',
    });
    if (!result) {
      res.status(403).json({ error: 'Status not found or not visible to you.' });
      return;
    }
    if (result.added) {
      sendWsToTrader(result.status.ownerId, {
        type: 'status:viewed',
        payload: {
          statusId: result.status.id,
          viewCount: result.status.viewers.length,
        },
      });
    }
    res.json({ ok: true, recorded: result.added });
  });

  // Serve private status media (strict privacy check!)
  app.get('/api/status/media/:statusId', requireStatusMediaSession, (req: AuthedRequest, res) => {
    const viewerId = req.session!.sub;
    const isAdmin = req.session?.role === 'ADMIN';
    const s = getStatusById(String(req.params.statusId));
    if (!s || !s.mediaFileName || !canViewerSeeStatus(s, viewerId, isAdmin)) {
      res.status(403).json({ error: 'Status media unavailable or private.' });
      return;
    }
    const target = path.resolve(STATUS_MEDIA_DIR, path.basename(s.mediaFileName));
    if (!target.startsWith(STATUS_MEDIA_DIR + path.sep) || !fs.existsSync(target)) {
      res.status(404).json({ error: 'Status media missing.' });
      return;
    }
    res.setHeader('Content-Type', s.mediaMimeType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(target).pipe(res);
  });

  // Admin moderation routes
  app.get('/api/admin/statuses', requireAdminSession, (_req, res) => {
    const items = listAllActiveStatusesAdmin().map((s) => serializeStatusForViewer(s, 'ADMIN', true));
    res.json({ ok: true, statuses: items });
  });

  app.delete('/api/admin/statuses/:statusId', requireAdminSession, (req: AuthedRequest, res) => {
    const deleted = deleteUserStatus(String(req.params.statusId), req.session?.displayName || 'ADMIN', true);
    if (!deleted) {
      res.status(404).json({ error: 'Status not found.' });
      return;
    }
    addAuditLog(req.session?.displayName || 'ADMIN', 'USER_STATUS_MODERATED', deleted.id, `Removed status by ${deleted.ownerAhUid}`);
    broadcastWs({ type: 'status:changed', payload: { ownerId: deleted.ownerId, statusId: deleted.id, action: 'deleted' } });
    res.json({ ok: true });
  });
}
