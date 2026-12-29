import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const CARDS_STORE_PATH = path.join(DATA_DIR, 'identity_cards.json');
const CARDS_BAK_PATH = `${CARDS_STORE_PATH}.bak`;
export const RECOVERY_UPLOADS_DIR = path.join(DATA_DIR, 'recovery_uploads');

export type IdentityCardStatus = 'ACTIVE' | 'REVOKED';

export interface IdentityCardAuditEntry {
  id: string;
  action:
    | 'GENERATED'
    | 'DOWNLOADED'
    | 'VERIFIED'
    | 'RECOVERY_SUBMITTED'
    | 'RECOVERY_MATCHED'
    | 'RECOVERY_MISMATCH'
    | 'RECOVERY_REJECTED'
    | 'REISSUED'
    | 'REVOKED';
  actor: string;
  detail: string;
  format?: 'PNG' | 'PDF';
  createdAt: string;
}

export interface IdentityCardRecord {
  cardId: string;
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  accountType: 'TRADER' | 'VIP' | 'ADMIN';
  createdAt: string;
  status: IdentityCardStatus;
  qrTokenHash: string;
  qrTokenPreview: string;
  qrVerifyPath: string;
  downloadRequired: boolean;
  downloadConfirmedAt?: string;
  downloadCount: number;
  lastDownloadFormat?: 'PNG' | 'PDF';
  reissuedFromCardId?: string;
  revokedAt?: string;
  revokedReason?: string;
  revokedBy?: string;
  updatedAt: string;
}

export interface RecoveryCardUploadRecord {
  uploadId: string;
  storedFileName: string;
  originalMimeType: 'image/png' | 'image/jpeg' | 'application/pdf';
  sizeBytes: number;
  sha256: string;
  claimedAhUid?: string;
  submittedCardId?: string;
  matchStatus: 'MATCHED' | 'MISMATCH' | 'REVOKED' | 'MANUAL_REVIEW_REQUIRED';
  matchSummary: string;
  createdAt: string;
}

interface PersistedCardsPayload {
  version: number;
  cards: IdentityCardRecord[];
  auditLogs: Array<IdentityCardAuditEntry & { cardId: string; traderId: string; ahUid: string }>;
  recoveryUploads: RecoveryCardUploadRecord[];
}

const cardsByTraderId = new Map<string, IdentityCardRecord>();
const cardsByCardId = new Map<string, IdentityCardRecord>();
const cardIdByTokenHash = new Map<string, string>();
const auditLogs: Array<IdentityCardAuditEntry & { cardId: string; traderId: string; ahUid: string }> = [];
const recoveryUploads = new Map<string, RecoveryCardUploadRecord>();

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function generateUniqueCardId(): string {
  for (let i = 0; i < 16; i += 1) {
    const segA = crypto.randomBytes(2).toString('hex').toUpperCase();
    const segB = crypto.randomBytes(3).toString('hex').toUpperCase();
    const id = `AHC-${segA}-${segB}`;
    if (!cardsByCardId.has(id)) return id;
  }
  return `AHC-${Date.now().toString(36).toUpperCase()}`;
}

function loadCardsStore(): void {
  try {
    let rawText = '';
    if (fs.existsSync(CARDS_STORE_PATH)) {
      rawText = fs.readFileSync(CARDS_STORE_PATH, 'utf8');
    } else if (fs.existsSync(CARDS_BAK_PATH)) {
      rawText = fs.readFileSync(CARDS_BAK_PATH, 'utf8');
    }
    if (!rawText) return;
    const parsed = JSON.parse(rawText) as Partial<PersistedCardsPayload>;
    if (Array.isArray(parsed.cards)) {
      for (const c of parsed.cards) {
        if (!c || !c.cardId || !c.traderId) continue;
        cardsByCardId.set(c.cardId, c);
        if (c.qrTokenHash) cardIdByTokenHash.set(c.qrTokenHash, c.cardId);
        const existing = cardsByTraderId.get(c.traderId);
        if (!existing || c.status === 'ACTIVE' || c.updatedAt > existing.updatedAt) {
          cardsByTraderId.set(c.traderId, c);
        }
      }
    }
    if (Array.isArray(parsed.auditLogs)) {
      auditLogs.push(...parsed.auditLogs.slice(0, 600));
    }
    if (Array.isArray(parsed.recoveryUploads)) {
      for (const u of parsed.recoveryUploads.slice(0, 400)) {
        if (u && u.uploadId) recoveryUploads.set(u.uploadId, u);
      }
    }
  } catch {
    // non-fatal load fallback
  }
}

function persistCardsStore(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload: PersistedCardsPayload = {
      version: 1,
      cards: Array.from(cardsByCardId.values()),
      auditLogs: auditLogs.slice(0, 600),
      recoveryUploads: Array.from(recoveryUploads.values()).slice(0, 400),
    };
    const tmpPath = `${CARDS_STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    if (fs.existsSync(CARDS_STORE_PATH)) {
      try {
        fs.copyFileSync(CARDS_STORE_PATH, CARDS_BAK_PATH);
      } catch {
        // ignore backup error
      }
    }
    fs.renameSync(tmpPath, CARDS_STORE_PATH);
  } catch {
    // non-fatal
  }
}

loadCardsStore();

function pushCardAudit(
  card: IdentityCardRecord,
  action: IdentityCardAuditEntry['action'],
  actor: string,
  detail: string,
  format?: 'PNG' | 'PDF'
): void {
  auditLogs.unshift({
    id: `ica-${crypto.randomBytes(6).toString('hex')}`,
    cardId: card.cardId,
    traderId: card.traderId,
    ahUid: card.ahUid,
    action,
    actor: actor.slice(0, 80),
    detail: detail.slice(0, 240),
    format,
    createdAt: new Date().toISOString(),
  });
  if (auditLogs.length > 600) auditLogs.length = 600;
}

export function getActiveIdentityCardByTraderId(traderId: string): IdentityCardRecord | null {
  const card = cardsByTraderId.get(traderId);
  return card || null;
}

export function getIdentityCardByCardId(cardId: string): IdentityCardRecord | null {
  const clean = String(cardId || '').trim().toUpperCase();
  return cardsByCardId.get(clean) || null;
}

export function generateIdentityCard(input: {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  accountType?: 'TRADER' | 'VIP' | 'ADMIN';
  downloadRequired: boolean;
  reissuedFromCardId?: string;
  actor?: string;
}): { card: IdentityCardRecord; rawQrToken: string } {
  const nowIso = new Date().toISOString();
  const cardId = generateUniqueCardId();
  const rawQrToken = crypto.randomBytes(24).toString('base64url');
  const qrTokenHash = sha256Hex(rawQrToken);
  const qrTokenPreview = `${rawQrToken.slice(0, 6)}…${rawQrToken.slice(-4)}`;
  // Public verification URL contains ONLY cardId + opaque token — NO private data.
  const qrVerifyPath = `/api/identity/card/verify?cid=${encodeURIComponent(cardId)}&t=${encodeURIComponent(rawQrToken)}`;

  const card: IdentityCardRecord = {
    cardId,
    traderId: input.traderId,
    ahUid: input.ahUid,
    displayName: input.displayName.slice(0, 80),
    avatarUrl: input.avatarUrl.slice(0, 300),
    accountType: input.accountType || 'TRADER',
    createdAt: nowIso,
    status: 'ACTIVE',
    qrTokenHash,
    qrTokenPreview,
    qrVerifyPath,
    downloadRequired: Boolean(input.downloadRequired),
    downloadCount: 0,
    reissuedFromCardId: input.reissuedFromCardId,
    updatedAt: nowIso,
  };

  cardsByCardId.set(card.cardId, card);
  cardsByTraderId.set(card.traderId, card);
  cardIdByTokenHash.set(qrTokenHash, card.cardId);

  pushCardAudit(
    card,
    input.reissuedFromCardId ? 'REISSUED' : 'GENERATED',
    input.actor || input.traderId,
    input.reissuedFromCardId
      ? `Identity card reissued replacing ${input.reissuedFromCardId} (UID ${card.ahUid} preserved).`
      : `Identity card generated for ${card.ahUid} (downloadRequired=${card.downloadRequired}).`
  );
  persistCardsStore();
  return { card, rawQrToken };
}

/**
 * Safe legacy account getter: existing users without a card receive one with
 * downloadRequired=false so they are NEVER locked out unexpectedly.
 */
export function ensureIdentityCardForExistingUser(input: {
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  accountType?: 'TRADER' | 'VIP' | 'ADMIN';
}): IdentityCardRecord {
  const existing = cardsByTraderId.get(input.traderId);
  if (existing) {
    // Keep display name / avatar fresh without changing cardId or UID
    let changed = false;
    if (input.displayName && existing.displayName !== input.displayName) {
      existing.displayName = input.displayName.slice(0, 80);
      changed = true;
    }
    if (input.avatarUrl && existing.avatarUrl !== input.avatarUrl) {
      existing.avatarUrl = input.avatarUrl.slice(0, 300);
      changed = true;
    }
    if (changed) {
      existing.updatedAt = new Date().toISOString();
      persistCardsStore();
    }
    return existing;
  }
  return generateIdentityCard({
    traderId: input.traderId,
    ahUid: input.ahUid,
    displayName: input.displayName,
    avatarUrl: input.avatarUrl,
    accountType: input.accountType || 'TRADER',
    downloadRequired: false,
    actor: 'LEGACY_MIGRATION',
  }).card;
}

export function confirmIdentityCardDownload(
  traderId: string,
  format: 'PNG' | 'PDF'
): IdentityCardRecord | null {
  const card = cardsByTraderId.get(traderId);
  if (!card || card.status !== 'ACTIVE') return null;
  const nowIso = new Date().toISOString();
  card.downloadCount = (card.downloadCount || 0) + 1;
  card.lastDownloadFormat = format;
  if (!card.downloadConfirmedAt) {
    card.downloadConfirmedAt = nowIso;
  }
  card.downloadRequired = false;
  card.updatedAt = nowIso;
  pushCardAudit(
    card,
    'DOWNLOADED',
    traderId,
    `User confirmed ${format} identity card download (#${card.downloadCount}).`,
    format
  );
  persistCardsStore();
  return card;
}

export function reissueIdentityCard(input: {
  traderId: string;
  adminActor: string;
  displayName?: string;
  avatarUrl?: string;
  accountType?: 'TRADER' | 'VIP' | 'ADMIN';
  ahUid?: string;
}): IdentityCardRecord | null {
  const current = cardsByTraderId.get(input.traderId);
  if (!current && !input.ahUid) return null;
  const nowIso = new Date().toISOString();
  let previousCardId: string | undefined;
  if (current) {
    previousCardId = current.cardId;
    if (current.status === 'ACTIVE') {
      current.status = 'REVOKED';
      current.revokedAt = nowIso;
      current.revokedReason = 'Superseded by admin card reissue';
      current.revokedBy = input.adminActor;
      current.updatedAt = nowIso;
      pushCardAudit(current, 'REVOKED', input.adminActor, 'Revoked due to authorized reissue.');
    }
  }
  const { card } = generateIdentityCard({
    traderId: input.traderId,
    ahUid: current?.ahUid || input.ahUid || 'AH100-UNKNOWN',
    displayName: input.displayName || current?.displayName || 'AH Trader',
    avatarUrl: input.avatarUrl || current?.avatarUrl || '',
    accountType: input.accountType || current?.accountType || 'TRADER',
    downloadRequired: false,
    reissuedFromCardId: previousCardId,
    actor: input.adminActor,
  });
  return card;
}

export function revokeIdentityCard(input: {
  traderId: string;
  adminActor: string;
  reason: string;
}): IdentityCardRecord | null {
  const current = cardsByTraderId.get(input.traderId);
  if (!current) return null;
  const nowIso = new Date().toISOString();
  current.status = 'REVOKED';
  current.revokedAt = nowIso;
  current.revokedReason = String(input.reason || 'Revoked by administrator').slice(0, 200);
  current.revokedBy = input.adminActor;
  current.updatedAt = nowIso;
  pushCardAudit(current, 'REVOKED', input.adminActor, current.revokedReason);
  persistCardsStore();
  return current;
}

export function verifyPublicCardToken(
  cardId: string,
  rawToken: string
): {
  valid: boolean;
  status: 'ACTIVE' | 'REVOKED' | 'NOT_FOUND' | 'INVALID_TOKEN';
  cardId?: string;
  maskedUid?: string;
  accountType?: string;
  issuedAt?: string;
} {
  const cleanCardId = String(cardId || '').trim().toUpperCase();
  const cleanToken = String(rawToken || '').trim();
  if (!cleanCardId || !cleanToken) {
    return { valid: false, status: 'INVALID_TOKEN' };
  }
  const card = cardsByCardId.get(cleanCardId);
  if (!card) {
    return { valid: false, status: 'NOT_FOUND' };
  }
  const tokenHash = sha256Hex(cleanToken);
  if (tokenHash.length !== card.qrTokenHash.length) {
    return { valid: false, status: 'INVALID_TOKEN' };
  }
  const match = crypto.timingSafeEqual(Buffer.from(tokenHash), Buffer.from(card.qrTokenHash));
  if (!match) {
    return { valid: false, status: 'INVALID_TOKEN' };
  }
  const maskedUid =
    card.ahUid.length > 6
      ? `${card.ahUid.slice(0, 6)}••••${card.ahUid.slice(-2)}`
      : 'AH100-••••';

  pushCardAudit(
    card,
    'VERIFIED',
    'PUBLIC_QR_CHECK',
    `Public QR verification checked (status=${card.status}).`
  );
  persistCardsStore();

  return {
    valid: card.status === 'ACTIVE',
    status: card.status,
    cardId: card.cardId,
    maskedUid,
    accountType: card.accountType,
    issuedAt: card.createdAt,
  };
}

export function verifyCardForRecovery(params: {
  claimedAhUid?: string;
  submittedCardId?: string;
  submittedQrToken?: string;
}): {
  status: 'MATCHED' | 'MISMATCH' | 'REVOKED' | 'MANUAL_REVIEW_REQUIRED';
  summary: string;
  card?: IdentityCardRecord;
} {
  const uid = String(params.claimedAhUid || '').trim().toUpperCase();
  const cid = String(params.submittedCardId || '').trim().toUpperCase();
  const token = String(params.submittedQrToken || '').trim();

  if (!cid && !token) {
    return {
      status: 'MANUAL_REVIEW_REQUIRED',
      summary: 'No card ID or QR token supplied; administrator must manually inspect uploaded image and ownership evidence.',
    };
  }

  let card: IdentityCardRecord | null = null;
  if (cid) {
    card = cardsByCardId.get(cid) || null;
  } else if (token) {
    const mappedId = cardIdByTokenHash.get(sha256Hex(token));
    card = mappedId ? cardsByCardId.get(mappedId) || null : null;
  }

  if (!card) {
    return {
      status: 'MISMATCH',
      summary: 'Submitted card ID / QR verification token does not exist in AH TRADING records.',
    };
  }

  if (uid && card.ahUid.toUpperCase() !== uid) {
    pushCardAudit(
      card,
      'RECOVERY_MISMATCH',
      'RECOVERY_FLOW',
      `UID mismatch during recovery: claimed ${uid} vs card UID ${card.ahUid}.`
    );
    persistCardsStore();
    return {
      status: 'MISMATCH',
      summary: `Card ID ${card.cardId} does not match the provided UID.`,
    };
  }

  if (token) {
    const candidateHash = sha256Hex(token);
    if (
      candidateHash.length !== card.qrTokenHash.length ||
      !crypto.timingSafeEqual(Buffer.from(candidateHash), Buffer.from(card.qrTokenHash))
    ) {
      pushCardAudit(
        card,
        'RECOVERY_MISMATCH',
        'RECOVERY_FLOW',
        'QR verification token mismatch during recovery request.'
      );
      persistCardsStore();
      return {
        status: 'MISMATCH',
        summary: 'QR verification token did not match the issued card record.',
      };
    }
  }

  if (card.status === 'REVOKED') {
    pushCardAudit(
      card,
      'RECOVERY_REJECTED',
      'RECOVERY_FLOW',
      `Revoked card ${card.cardId} presented for recovery.`
    );
    persistCardsStore();
    return {
      status: 'REVOKED',
      summary: `Card ${card.cardId} has been revoked and cannot pass verification.`,
      card,
    };
  }

  pushCardAudit(
    card,
    'RECOVERY_MATCHED',
    'RECOVERY_FLOW',
    'Card record matched claimed UID during recovery submission (additional ownership review still required).'
  );
  persistCardsStore();
  return {
    status: 'MATCHED',
    summary: `Card ${card.cardId} matched UID ${card.ahUid}. Admin must still verify secondary ownership evidence before approval.`,
    card,
  };
}

export function detectAllowedCardUploadMime(
  buf: Buffer
): 'image/png' | 'image/jpeg' | 'application/pdf' | null {
  if (buf.length < 8) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG signature: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PDF signature: %PDF-
  if (
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46 &&
    buf[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  return null;
}

export function saveRecoveryCardUpload(input: {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'application/pdf';
  claimedAhUid?: string;
  submittedCardId?: string;
  submittedQrToken?: string;
}): RecoveryCardUploadRecord {
  fs.mkdirSync(RECOVERY_UPLOADS_DIR, { recursive: true, mode: 0o700 });
  const ext = input.mimeType === 'image/png' ? 'png' : input.mimeType === 'image/jpeg' ? 'jpg' : 'pdf';
  const uploadId = `recup-${crypto.randomBytes(8).toString('hex')}`;
  const storedFileName = `${uploadId}.${ext}`;
  const destPath = path.join(RECOVERY_UPLOADS_DIR, storedFileName);
  fs.writeFileSync(destPath, input.buffer, { mode: 0o600 });

  const verification = verifyCardForRecovery({
    claimedAhUid: input.claimedAhUid,
    submittedCardId: input.submittedCardId,
    submittedQrToken: input.submittedQrToken,
  });

  const record: RecoveryCardUploadRecord = {
    uploadId,
    storedFileName,
    originalMimeType: input.mimeType,
    sizeBytes: input.buffer.length,
    sha256: crypto.createHash('sha256').update(input.buffer).digest('hex'),
    claimedAhUid: input.claimedAhUid?.trim().toUpperCase() || undefined,
    submittedCardId: input.submittedCardId?.trim().toUpperCase() || undefined,
    matchStatus: verification.status,
    matchSummary: verification.summary,
    createdAt: new Date().toISOString(),
  };
  recoveryUploads.set(record.uploadId, record);
  persistCardsStore();
  return record;
}

export function getRecoveryCardUploadById(uploadId: string): RecoveryCardUploadRecord | null {
  return recoveryUploads.get(String(uploadId || '').trim()) || null;
}

export function isIdentityCardDownloadGateRequired(traderId: string): boolean {
  const card = cardsByTraderId.get(traderId);
  if (!card) return false;
  return Boolean(card.downloadRequired && !card.downloadConfirmedAt && card.status === 'ACTIVE');
}

export function serializeCardSafe(card: IdentityCardRecord) {
  return {
    cardId: card.cardId,
    traderId: card.traderId,
    ahUid: card.ahUid,
    displayName: card.displayName,
    avatarUrl: card.avatarUrl,
    accountType: card.accountType,
    createdAt: card.createdAt,
    status: card.status,
    qrTokenPreview: card.qrTokenPreview,
    qrVerifyPath: card.qrVerifyPath.startsWith('/verify-card?')
      ? card.qrVerifyPath.replace('/verify-card?', '/api/identity/card/verify?')
      : card.qrVerifyPath,
    downloadRequired: card.downloadRequired,
    downloadConfirmedAt: card.downloadConfirmedAt || null,
    downloadCount: card.downloadCount || 0,
    lastDownloadFormat: card.lastDownloadFormat || null,
    reissuedFromCardId: card.reissuedFromCardId || null,
    revokedAt: card.revokedAt || null,
    revokedReason: card.revokedReason || null,
    revokedBy: card.revokedBy || null,
    updatedAt: card.updatedAt,
  };
}

export function listAllIdentityCardsAdmin(query = '') {
  const q = query.trim().toLowerCase();
  const rows = Array.from(cardsByCardId.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .filter((c) => {
      if (!q) return true;
      return (
        c.ahUid.toLowerCase().includes(q) ||
        c.displayName.toLowerCase().includes(q) ||
        c.cardId.toLowerCase().includes(q)
      );
    })
    .map(serializeCardSafe);

  const activeList = Array.from(cardsByCardId.values());
  return {
    stats: {
      totalGenerated: activeList.length,
      totalDownloaded: activeList.filter((c) => Boolean(c.downloadConfirmedAt) || c.downloadCount > 0).length,
      activeCards: activeList.filter((c) => c.status === 'ACTIVE').length,
      revokedCards: activeList.filter((c) => c.status === 'REVOKED').length,
      totalUploads: recoveryUploads.size,
    },
    cards: rows,
    recentAuditLogs: auditLogs.slice(0, 100),
    recoveryUploads: Array.from(recoveryUploads.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100),
  };
}

export function getCardAuditLogsForTrader(traderId: string) {
  return auditLogs.filter((l) => l.traderId === traderId).slice(0, 50);
}
