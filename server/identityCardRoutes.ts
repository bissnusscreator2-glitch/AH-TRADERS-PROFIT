import path from 'node:path';
import fs from 'node:fs';
import type { Express, RequestHandler } from 'express';
import QRCode from 'qrcode';
import type { AuthedRequest } from './auth.ts';
import {
  confirmIdentityCardDownload,
  detectAllowedCardUploadMime,
  ensureIdentityCardForExistingUser,
  getCardAuditLogsForTrader,
  getRecoveryCardUploadById,
  listAllIdentityCardsAdmin,
  RECOVERY_UPLOADS_DIR,
  reissueIdentityCard,
  revokeIdentityCard,
  saveRecoveryCardUpload,
  serializeCardSafe,
  verifyPublicCardToken,
} from './identityCardStore.ts';
import { getIdentityOverviewStats } from './identityStore.ts';
import { getTraderAccountById, getUserProfile } from './store.ts';
import { getPersistenceAuditStatus } from './persistenceGuard.ts';

const MAX_RECOVERY_CARD_BYTES = 6 * 1024 * 1024; // 6 MB

export interface IdentityCardRouteDeps {
  requireSession: RequestHandler;
  requireAdminSession: RequestHandler;
  checkRateLimit: (key: string) => { allowed: boolean; retryAfterSec: number };
  getClientIp: (req: Parameters<RequestHandler>[0]) => string;
}

export function registerIdentityCardRoutes(app: Express, deps: IdentityCardRouteDeps): void {
  const { requireSession, requireAdminSession, checkRateLimit, getClientIp } = deps;

  // Authenticated user fetches their own identity card metadata + real QR code data URL
  app.get('/api/identity/card/me', requireSession, async (req: AuthedRequest, res) => {
    try {
      const traderId = req.session!.sub;
      const profile = getUserProfile(traderId);
      const account = getTraderAccountById(traderId);
      const ahUid = account?.ahUid || profile.ahUid;
      const accountType = req.session!.role === 'ADMIN' ? 'ADMIN' : 'TRADER';
      const card = ensureIdentityCardForExistingUser({
        traderId,
        ahUid,
        displayName: profile.displayName || req.session!.displayName || 'AH Trader',
        avatarUrl: profile.avatarUrl || '',
        accountType,
      });

      const origin =
        process.env.APP_URL?.trim().replace(/\/+$/, '') ||
        `${req.protocol}://${req.get('host')}`;
      const qrFullUrl = `${origin}${card.qrVerifyPath}`;
      const qrDataUrl = await QRCode.toDataURL(qrFullUrl, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 240,
        color: {
          dark: '#0A0906',
          light: '#F7E7B4',
        },
      });

      res.json({
        ok: true,
        card: serializeCardSafe(card),
        qrDataUrl,
        qrVerifyUrl: qrFullUrl,
        gateRequired: Boolean(
          card.downloadRequired && !card.downloadConfirmedAt && card.status === 'ACTIVE'
        ),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to load profile identity card.',
      });
    }
  });

  // Backend confirmation recorded only after a real PNG/PDF download completes on client
  app.post('/api/identity/card/confirm-download', requireSession, (req: AuthedRequest, res) => {
    const traderId = req.session!.sub;
    const rawFormat = String(req.body?.format || 'PNG').toUpperCase();
    const format: 'PNG' | 'PDF' = rawFormat === 'PDF' ? 'PDF' : 'PNG';
    const updated = confirmIdentityCardDownload(traderId, format);
    if (!updated) {
      res.status(404).json({ error: 'Active identity card not found for this account.' });
      return;
    }
    res.json({
      ok: true,
      card: serializeCardSafe(updated),
      gateRequired: false,
    });
  });

  // Public QR verification endpoint — exposes NO private email, balance, password, or full profile
  app.get('/api/identity/card/verify', (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`id-card-verify:${ip}`);
    if (!limit.allowed) {
      res.status(429).json({ error: `Too many verification checks. Retry in ${limit.retryAfterSec}s.` });
      return;
    }
    const cardId = String(req.query.cid || '').trim();
    const token = String(req.query.t || '').trim();
    const result = verifyPublicCardToken(cardId, token);
    res.status(result.valid ? 200 : 400).json(result);
  });

  // Rate-limited recovery card file upload (validated by magic bytes, max 6 MB, stored outside public /uploads/)
  app.post('/api/identity/recovery/upload-card', (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`id-recovery-upload:${ip}`);
    if (!limit.allowed) {
      res.status(429).json({ error: `Too many upload attempts. Retry in ${limit.retryAfterSec}s.` });
      return;
    }

    const dataUrl = String(req.body?.dataUrl || '').trim();
    const claimedAhUid = String(req.body?.ahUid || '').trim().slice(0, 40);
    const submittedCardId = String(req.body?.cardId || '').trim().slice(0, 40);
    const submittedQrToken = String(req.body?.qrToken || '').trim().slice(0, 128);

    if (!dataUrl || !dataUrl.includes(';base64,')) {
      res.status(400).json({ error: 'Please upload a valid PNG, JPEG, or PDF profile identity card.' });
      return;
    }

    const base64Part = dataUrl.split(';base64,')[1] || '';
    if (!base64Part || base64Part.length > Math.ceil((MAX_RECOVERY_CARD_BYTES * 4) / 3) + 128) {
      res.status(400).json({ error: 'Identity card file exceeds the 6 MB maximum limit.' });
      return;
    }

    let buffer: Buffer;
    try {
      buffer = Buffer.from(base64Part, 'base64');
    } catch {
      res.status(400).json({ error: 'Uploaded file could not be decoded.' });
      return;
    }

    if (buffer.length === 0 || buffer.length > MAX_RECOVERY_CARD_BYTES) {
      res.status(400).json({ error: 'Identity card file must be between 1 byte and 6 MB.' });
      return;
    }

    const detectedMime = detectAllowedCardUploadMime(buffer);
    if (!detectedMime) {
      res.status(400).json({
        error: 'Unsupported or corrupted file content. Only real PNG, JPEG, or PDF files are accepted.',
      });
      return;
    }

    const saved = saveRecoveryCardUpload({
      buffer,
      mimeType: detectedMime,
      claimedAhUid: claimedAhUid || undefined,
      submittedCardId: submittedCardId || undefined,
      submittedQrToken: submittedQrToken || undefined,
    });

    res.status(201).json({
      ok: true,
      uploadId: saved.uploadId,
      mimeType: saved.originalMimeType,
      sizeBytes: saved.sizeBytes,
      matchStatus: saved.matchStatus,
      matchSummary: saved.matchSummary,
    });
  });

  // Admin: overview + searchable list of all identity cards & recovery card uploads
  app.get('/api/admin/identity/cards', requireAdminSession, (req, res) => {
    const q = String(req.query.q || '').trim();
    const list = listAllIdentityCardsAdmin(q);
    const idStats = getIdentityOverviewStats();
    res.json({
      ok: true,
      stats: {
        ...list.stats,
        pendingRecoveries: idStats.pendingRecoveries,
        approvedRecoveries: idStats.approvedRecoveries,
        rejectedRecoveries: idStats.rejectedRecoveries,
      },
      cards: list.cards,
      recoveryUploads: list.recoveryUploads,
      recentAuditLogs: list.recentAuditLogs,
    });
  });

  // Admin: individual card details + audit trail
  app.get('/api/admin/identity/cards/:traderId', requireAdminSession, (req, res) => {
    const traderId = String(req.params.traderId || '').trim();
    const profile = getUserProfile(traderId);
    const account = getTraderAccountById(traderId);
    if (!account) {
      res.status(404).json({ error: 'User account not found.' });
      return;
    }
    const card = ensureIdentityCardForExistingUser({
      traderId,
      ahUid: account.ahUid || profile.ahUid,
      displayName: profile.displayName || account.displayName,
      avatarUrl: profile.avatarUrl || '',
      accountType: 'TRADER',
    });
    res.json({
      ok: true,
      card: serializeCardSafe(card),
      auditLogs: getCardAuditLogsForTrader(traderId),
    });
  });

  // Admin: reissue card (never changes UID or user identity)
  app.post('/api/admin/identity/cards/:traderId/reissue', requireAdminSession, (req: AuthedRequest, res) => {
    const traderId = String(req.params.traderId || '').trim();
    const account = getTraderAccountById(traderId);
    if (!account) {
      res.status(404).json({ error: 'User account not found.' });
      return;
    }
    const profile = getUserProfile(traderId);
    const card = reissueIdentityCard({
      traderId,
      adminActor: req.session!.displayName || req.session!.sub,
      ahUid: account.ahUid || profile.ahUid,
      displayName: profile.displayName || account.displayName,
      avatarUrl: profile.avatarUrl || '',
    });
    if (!card) {
      res.status(400).json({ error: 'Unable to reissue card for this account.' });
      return;
    }
    res.json({ ok: true, card: serializeCardSafe(card) });
  });

  // Admin: revoke compromised or invalid card
  app.post('/api/admin/identity/cards/:traderId/revoke', requireAdminSession, (req: AuthedRequest, res) => {
    const traderId = String(req.params.traderId || '').trim();
    const reason = String(req.body?.reason || 'Revoked by administrator').trim().slice(0, 200);
    const card = revokeIdentityCard({
      traderId,
      adminActor: req.session!.displayName || req.session!.sub,
      reason,
    });
    if (!card) {
      res.status(404).json({ error: 'Identity card not found.' });
      return;
    }
    res.json({ ok: true, card: serializeCardSafe(card) });
  });

  // Admin: serve private uploaded recovery card securely (never public!)
  app.get('/api/admin/identity/recovery-upload/:uploadId', requireAdminSession, (req, res) => {
    const upload = getRecoveryCardUploadById(String(req.params.uploadId || ''));
    if (!upload) {
      res.status(404).json({ error: 'Recovery upload not found.' });
      return;
    }
    const safeName = path.basename(upload.storedFileName);
    const filePath = path.join(RECOVERY_UPLOADS_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Uploaded file is missing on disk.' });
      return;
    }
    res.setHeader('Content-Type', upload.originalMimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(filePath);
  });

  // Admin: persistence safety lock & ephemeral storage status
  app.get('/api/admin/deployment/persistence-status', requireAdminSession, (_req, res) => {
    res.json({
      ok: true,
      persistence: getPersistenceAuditStatus(),
    });
  });
}
