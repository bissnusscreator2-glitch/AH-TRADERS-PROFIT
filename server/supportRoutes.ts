import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Response } from 'express';
import {
  requireAdminPermission,
  requireSession,
  type AuthedRequest,
} from './auth.ts';
import {
  ALLOWED_IMAGE_MIME,
  resolveSafeUploadFile,
  strictImageUpload,
  verifyImageMagicBytes,
} from './mediaUpload.ts';
import {
  appendSupportMessage,
  emitSupportTyping,
  findAttachmentByFilename,
  getAdminPresenceSnapshot,
  getControllerSummary,
  getConversationById,
  getConversationMessages,
  getOrCreateConversationForUser,
  listAdminSupportActions,
  listHumanRequests,
  listSupportConversations,
  listSupportNotifications,
  markAllSupportNotificationsRead,
  markConversationRead,
  recordAdminPresence,
  requestHumanSupport,
  returnConversationToAi,
  setConversationResolvedStatus,
  sweepDisconnectedAdminConversations,
  takeoverConversation,
} from './supportStore.ts';
import { runCustomerSupportAiReply } from './aiService.ts';
import { getUserProfile } from './store.ts';
import type { SupportAttachment } from '../src/types/support.ts';

let watchdogStarted = false;

function hasCommsPermission(req: AuthedRequest): boolean {
  if (req.session?.role !== 'ADMIN') return false;
  if (req.session.adminRole === 'SUPER_ADMIN') return true;
  if (!Array.isArray(req.session.permissions)) return true;
  return req.session.permissions.includes('comms.manage');
}

function sendSafeAttachmentError(res: Response, err: unknown): void {
  const msg = err instanceof Error ? err.message : 'Image upload failed.';
  res.status(400).json({ error: msg });
}

export function registerSupportRoutes(app: Express): void {
  if (!watchdogStarted) {
    watchdogStarted = true;
    const timer = setInterval(() => {
      try {
        sweepDisconnectedAdminConversations();
      } catch {
        // non-fatal watchdog tick
      }
    }, 15_000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  // -------------------------------------------------------------------------
  // USER SUPPORT ROUTES (strictly scoped to req.session!.sub)
  // -------------------------------------------------------------------------
  app.get('/api/support/my-conversation', requireSession, (req: AuthedRequest, res) => {
    const sess = req.session!;
    const profile = getUserProfile(sess.sub);
    const conversation = getOrCreateConversationForUser({
      userId: sess.sub,
      ahUid: profile.ahUid,
      userName: profile.displayName || sess.displayName || 'Trader',
      userEmail: profile.email,
    });
    const messages = getConversationMessages(conversation.id);
    const presence = getAdminPresenceSnapshot();
    res.json({ conversation, messages, presence });
  });

  app.post('/api/support/my-conversation/messages', requireSession, async (req: AuthedRequest, res) => {
    try {
      const sess = req.session!;
      const profile = getUserProfile(sess.sub);
      const conv = getOrCreateConversationForUser({
        userId: sess.sub,
        ahUid: profile.ahUid,
        userName: profile.displayName || sess.displayName || 'Trader',
        userEmail: profile.email,
      });

      const rawText = String(req.body?.text || '').trim().slice(0, 3000);
      const attachmentInput = req.body?.attachment as Partial<SupportAttachment> | undefined;
      let attachment: SupportAttachment | undefined;
      if (attachmentInput && typeof attachmentInput.filename === 'string') {
        const cleanFilename = path.basename(attachmentInput.filename);
        const diskPath = resolveSafeUploadFile(cleanFilename);
        if (!diskPath || !fs.existsSync(diskPath)) {
          res.status(400).json({ error: 'Uploaded image attachment not found.' });
          return;
        }
        const mime =
          attachmentInput.mimeType === 'image/png' ||
          attachmentInput.mimeType === 'image/jpeg' ||
          attachmentInput.mimeType === 'image/webp'
            ? attachmentInput.mimeType
            : 'image/png';
        attachment = {
          id: `ATT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          filename: cleanFilename,
          originalName: String(attachmentInput.originalName || cleanFilename).slice(0, 120),
          mimeType: mime,
          sizeBytes: fs.statSync(diskPath).size,
          url: `/api/support/media/${encodeURIComponent(cleanFilename)}`,
          uploadedBy: 'USER',
          uploadedAt: new Date().toISOString(),
        };
      }

      if (!rawText && !attachment) {
        res.status(400).json({ error: 'Message text or image attachment is required.' });
        return;
      }

      const userMessage = appendSupportMessage({
        conversationId: conv.id,
        senderRole: 'USER',
        senderId: sess.sub,
        senderName: profile.displayName || sess.displayName || 'Trader',
        text: rawText,
        attachment,
      });

      const latestConvBeforeAi = getConversationById(conv.id)!;
      // Only auto-reply when AI controls the conversation (never compete with active admin)
      const shouldAiReply =
        latestConvBeforeAi.controller === 'AI_CONTROLLED' ||
        latestConvBeforeAi.controller === 'AI_RESUMED' ||
        latestConvBeforeAi.controller === 'HUMAN_REQUESTED';

      if (!shouldAiReply) {
        res.json({
          conversation: latestConvBeforeAi,
          userMessage,
          aiMessage: null,
          aiSkippedReason: 'ADMIN_CONTROLLED',
        });
        return;
      }

      emitSupportTyping(conv.id, 'AI', 'AH AI Support', true);
      let aiMessage = null;
      try {
        const history = getConversationMessages(conv.id)
          .slice(-14)
          .map((m) => ({
            senderRole: m.senderRole,
            senderName: m.senderName,
            text: m.attachment ? `${m.text} [Attached image: ${m.attachment.originalName}]` : m.text,
          }));
        const aiResult = await runCustomerSupportAiReply({
          userMessage: rawText || (attachment ? `User uploaded an image: ${attachment.originalName}` : ''),
          history,
          imageAttached: Boolean(attachment),
          userName: profile.displayName || sess.displayName || 'Trader',
        });

        // Re-check controller before posting AI reply so we never compete with an admin who joined mid-request
        const recheck = getConversationById(conv.id);
        if (recheck && recheck.controller !== 'ADMIN_CONTROLLED') {
          aiMessage = appendSupportMessage({
            conversationId: conv.id,
            senderRole: 'AI',
            senderId: 'AH_SUPPORT_AI',
            senderName: 'AH AI Support',
            text: aiResult.reply,
            aiMode: aiResult.mode,
            aiModel: aiResult.modelUsed,
          });
        }
      } finally {
        emitSupportTyping(conv.id, 'AI', 'AH AI Support', false);
      }

      res.json({
        conversation: getConversationById(conv.id),
        userMessage,
        aiMessage,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to send support message.' });
    }
  });

  app.post('/api/support/my-conversation/request-human', requireSession, (req: AuthedRequest, res) => {
    try {
      const sess = req.session!;
      const profile = getUserProfile(sess.sub);
      const conv = getOrCreateConversationForUser({
        userId: sess.sub,
        ahUid: profile.ahUid,
        userName: profile.displayName || sess.displayName || 'Trader',
        userEmail: profile.email,
      });
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
      const result = requestHumanSupport(conv.id, reason);
      res.json({
        conversation: result.conversation,
        request: result.request,
        messages: getConversationMessages(conv.id),
        presence: getAdminPresenceSnapshot(),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to request human support.' });
    }
  });

  app.post('/api/support/my-conversation/typing', requireSession, (req: AuthedRequest, res) => {
    const sess = req.session!;
    const profile = getUserProfile(sess.sub);
    const conv = getOrCreateConversationForUser({
      userId: sess.sub,
      ahUid: profile.ahUid,
      userName: profile.displayName || sess.displayName || 'Trader',
      userEmail: profile.email,
    });
    emitSupportTyping(conv.id, 'USER', profile.displayName || sess.displayName || 'Trader', Boolean(req.body?.typing));
    res.json({ ok: true });
  });

  app.post('/api/support/my-conversation/read', requireSession, (req: AuthedRequest, res) => {
    const sess = req.session!;
    const profile = getUserProfile(sess.sub);
    const conv = getOrCreateConversationForUser({
      userId: sess.sub,
      ahUid: profile.ahUid,
      userName: profile.displayName || sess.displayName || 'Trader',
      userEmail: profile.email,
    });
    const updated = markConversationRead(conv.id, 'USER');
    res.json({ ok: true, conversation: updated });
  });

  app.post('/api/support/upload-image', requireSession, (req: AuthedRequest, res) => {
    strictImageUpload.single('image')(req, res, (err: unknown) => {
      if (err) {
        sendSafeAttachmentError(res, err);
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'No image file provided. Allowed: PNG, JPG, JPEG, WEBP (max 5 MB).' });
        return;
      }
      const meta = ALLOWED_IMAGE_MIME[req.file.mimetype];
      if (!meta || !verifyImageMagicBytes(req.file.path, req.file.mimetype)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore cleanup failure
        }
        res.status(400).json({ error: 'Invalid or corrupted image file signature.' });
        return;
      }
      const filename = path.basename(req.file.filename);
      const attachment: SupportAttachment = {
        id: `ATT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        filename,
        originalName: path.basename(req.file.originalname || filename).slice(0, 120),
        mimeType: meta.mimeType,
        sizeBytes: req.file.size,
        url: `/api/support/media/${encodeURIComponent(filename)}`,
        uploadedBy: req.session?.role === 'ADMIN' ? 'ADMIN' : 'USER',
        uploadedAt: new Date().toISOString(),
      };
      res.json({ ok: true, attachment });
    });
  });

  // Protected media endpoint: only owning user or admin with comms.manage may read support attachments
  app.get('/api/support/media/:filename', requireSession, (req: AuthedRequest, res) => {
    const cleanFilename = path.basename(String(req.params.filename || ''));
    const diskPath = resolveSafeUploadFile(cleanFilename);
    if (!diskPath || !fs.existsSync(diskPath)) {
      res.status(404).json({ error: 'Support attachment not found.' });
      return;
    }
    const found = findAttachmentByFilename(cleanFilename);
    if (found) {
      const isOwner = found.conversation.userId === req.session!.sub;
      const isAuthorizedAdmin = hasCommsPermission(req);
      if (!isOwner && !isAuthorizedAdmin) {
        res.status(403).json({ error: 'Access denied to this support attachment.' });
        return;
      }
    } else if (!hasCommsPermission(req)) {
      res.status(403).json({ error: 'Access denied to this attachment.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(diskPath);
  });

  // -------------------------------------------------------------------------
  // ADMIN SUPPORT ROUTES (requires comms.manage permission)
  // -------------------------------------------------------------------------
  app.get('/api/admin/support/conversations', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    const tab = typeof req.query.tab === 'string' ? req.query.tab : 'ALL';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const all = listSupportConversations();
    const conversations = listSupportConversations({ tab, q });
    const notifications = listSupportNotifications();
    const counts = {
      all: all.length,
      active: all.filter((c) => c.status !== 'RESOLVED').length,
      pending: all.filter((c) => c.controller === 'HUMAN_REQUESTED' || c.status === 'PENDING_HUMAN').length,
      unread: all.filter((c) => c.unreadByAdmin > 0).length,
      ai: all.filter((c) => c.controller === 'AI_CONTROLLED' || c.controller === 'AI_RESUMED').length,
      admin: all.filter((c) => c.controller === 'ADMIN_CONTROLLED').length,
      resolved: all.filter((c) => c.status === 'RESOLVED' || c.controller === 'RESOLVED').length,
      unreadTotal: all.reduce((acc, c) => acc + c.unreadByAdmin, 0),
      unreadNotifications: notifications.filter((n) => !n.read).length,
    };
    res.json({
      conversations,
      counts,
      controllerSummary: getControllerSummary(),
      presence: getAdminPresenceSnapshot(),
      notifications: notifications.slice(0, 40),
    });
  });

  app.get('/api/admin/support/conversations/:id', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const conversation = getConversationById(id);
    if (!conversation) {
      res.status(404).json({ error: 'Support conversation not found.' });
      return;
    }
    res.json({
      conversation,
      messages: getConversationMessages(id),
      humanRequests: listHumanRequests(id),
      actions: listAdminSupportActions(id),
      presence: getAdminPresenceSnapshot(),
    });
  });

  app.post('/api/admin/support/conversations/:id/takeover', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    try {
      const id = String(req.params.id || '');
      const adminId = req.session!.adminUserId || req.session!.sub;
      const adminName = req.session!.displayName || 'Administrator';
      recordAdminPresence(adminId, adminName, true);
      const conversation = takeoverConversation(id, adminId, adminName);
      res.json({
        conversation,
        messages: getConversationMessages(id),
        actions: listAdminSupportActions(id),
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Takeover failed.' });
    }
  });

  app.post('/api/admin/support/conversations/:id/return-ai', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    try {
      const id = String(req.params.id || '');
      const adminId = req.session!.adminUserId || req.session!.sub;
      const adminName = req.session!.displayName || 'Administrator';
      const conversation = returnConversationToAi(id, adminId, adminName);
      res.json({
        conversation,
        messages: getConversationMessages(id),
        actions: listAdminSupportActions(id),
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Failed to return chat to AI.' });
    }
  });

  app.post('/api/admin/support/conversations/:id/reply', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    try {
      const id = String(req.params.id || '');
      let conv = getConversationById(id);
      if (!conv) {
        res.status(404).json({ error: 'Support conversation not found.' });
        return;
      }
      const adminId = req.session!.adminUserId || req.session!.sub;
      const adminName = req.session!.displayName || 'Administrator';
      recordAdminPresence(adminId, adminName, true);

      // Automatically claim admin control if admin sends a direct reply
      if (conv.controller !== 'ADMIN_CONTROLLED') {
        conv = takeoverConversation(id, adminId, adminName);
      }

      const rawText = String(req.body?.text || '').trim().slice(0, 3000);
      const attachmentInput = req.body?.attachment as Partial<SupportAttachment> | undefined;
      let attachment: SupportAttachment | undefined;
      if (attachmentInput && typeof attachmentInput.filename === 'string') {
        const cleanFilename = path.basename(attachmentInput.filename);
        const diskPath = resolveSafeUploadFile(cleanFilename);
        if (!diskPath || !fs.existsSync(diskPath)) {
          res.status(400).json({ error: 'Uploaded image attachment not found.' });
          return;
        }
        const mime =
          attachmentInput.mimeType === 'image/png' ||
          attachmentInput.mimeType === 'image/jpeg' ||
          attachmentInput.mimeType === 'image/webp'
            ? attachmentInput.mimeType
            : 'image/png';
        attachment = {
          id: `ATT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          filename: cleanFilename,
          originalName: String(attachmentInput.originalName || cleanFilename).slice(0, 120),
          mimeType: mime,
          sizeBytes: fs.statSync(diskPath).size,
          url: `/api/support/media/${encodeURIComponent(cleanFilename)}`,
          uploadedBy: 'ADMIN',
          uploadedAt: new Date().toISOString(),
        };
      }

      if (!rawText && !attachment) {
        res.status(400).json({ error: 'Reply text or image attachment is required.' });
        return;
      }

      const message = appendSupportMessage({
        conversationId: id,
        senderRole: 'ADMIN',
        senderId: adminId,
        senderName: adminName,
        text: rawText,
        attachment,
      });
      res.json({
        conversation: getConversationById(id),
        message,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Admin reply failed.' });
    }
  });

  app.post('/api/admin/support/conversations/:id/status', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    try {
      const id = String(req.params.id || '');
      const adminId = req.session!.adminUserId || req.session!.sub;
      const adminName = req.session!.displayName || 'Administrator';
      const resolved = Boolean(req.body?.resolved);
      const conversation = setConversationResolvedStatus(id, resolved, adminId, adminName);
      res.json({
        conversation,
        messages: getConversationMessages(id),
        actions: listAdminSupportActions(id),
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Status update failed.' });
    }
  });

  app.post('/api/admin/support/conversations/:id/read', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const conversation = markConversationRead(id, 'ADMIN');
    if (!conversation) {
      res.status(404).json({ error: 'Support conversation not found.' });
      return;
    }
    res.json({ ok: true, conversation });
  });

  app.post('/api/admin/support/conversations/:id/typing', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    const id = String(req.params.id || '');
    const adminName = req.session!.displayName || 'Administrator';
    emitSupportTyping(id, 'ADMIN', adminName, Boolean(req.body?.typing));
    res.json({ ok: true });
  });

  app.post('/api/admin/support/presence', requireAdminPermission('comms.manage'), (req: AuthedRequest, res) => {
    const adminId = req.session!.adminUserId || req.session!.sub;
    const adminName = req.session!.displayName || 'Administrator';
    const online = req.body?.online !== false;
    const presence = recordAdminPresence(adminId, adminName, online);
    res.json({ ok: true, presence });
  });

  app.get('/api/admin/support/notifications', requireAdminPermission('comms.manage'), (_req, res) => {
    const notifications = listSupportNotifications();
    res.json({
      notifications,
      unreadCount: notifications.filter((n) => !n.read).length,
    });
  });

  app.post('/api/admin/support/notifications/read', requireAdminPermission('comms.manage'), (_req, res) => {
    const marked = markAllSupportNotificationsRead();
    res.json({ ok: true, marked });
  });
}
