import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';

export const SHARED_UPLOADS_DIR = path.resolve(
  process.env.AH_UPLOADS_DIR || path.resolve(process.cwd(), 'uploads')
);

export const ALLOWED_IMAGE_MIME: Record<string, { ext: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' }> = {
  'image/png': { ext: '.png', mimeType: 'image/png' },
  'image/jpeg': { ext: '.jpg', mimeType: 'image/jpeg' },
  'image/webp': { ext: '.webp', mimeType: 'image/webp' },
};

export const ALLOWED_VIDEO_MIME: Record<string, { ext: string; mimeType: 'video/mp4' | 'video/webm' | 'video/quicktime' }> = {
  'video/mp4': { ext: '.mp4', mimeType: 'video/mp4' },
  'video/webm': { ext: '.webm', mimeType: 'video/webm' },
  'video/quicktime': { ext: '.mov', mimeType: 'video/quicktime' },
};

export const ALLOWED_AUDIO_MIME: Record<string, { ext: string; mimeType: string }> = {
  'audio/webm': { ext: '.webm', mimeType: 'audio/webm' },
  'audio/ogg': { ext: '.ogg', mimeType: 'audio/ogg' },
  'audio/mp4': { ext: '.m4a', mimeType: 'audio/mp4' },
  'audio/mpeg': { ext: '.mp3', mimeType: 'audio/mpeg' },
  'audio/wav': { ext: '.wav', mimeType: 'audio/wav' },
  'audio/x-wav': { ext: '.wav', mimeType: 'audio/wav' },
};

export function normalizeUploadedMime(raw: string): string {
  return String(raw || '').split(';')[0].trim().toLowerCase();
}

export function classifyTradersMime(raw: string): { kind: 'image' | 'video' | 'audio'; ext: string; mimeType: string } | null {
  const clean = normalizeUploadedMime(raw);
  if (ALLOWED_IMAGE_MIME[clean]) return { kind: 'image', ...ALLOWED_IMAGE_MIME[clean] };
  if (ALLOWED_VIDEO_MIME[clean]) return { kind: 'video', ...ALLOWED_VIDEO_MIME[clean] };
  if (ALLOWED_AUDIO_MIME[clean]) return { kind: 'audio', ...ALLOWED_AUDIO_MIME[clean] };
  return null;
}

export function ensureUploadsDir(): void {
  if (!fs.existsSync(SHARED_UPLOADS_DIR)) {
    fs.mkdirSync(SHARED_UPLOADS_DIR, { recursive: true });
  }
}

export const strictImageUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureUploadsDir();
      cb(null, SHARED_UPLOADS_DIR);
    },
    filename: (_req, file, cb) => {
      const meta = ALLOWED_IMAGE_MIME[file.mimetype];
      const ext = meta ? meta.ext : '.bin';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_IMAGE_MIME[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error('Only PNG, JPEG, and WEBP image files are allowed (max 5 MB).'));
    }
  },
});

export const strictTradersMediaUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      ensureUploadsDir();
      cb(null, SHARED_UPLOADS_DIR);
    },
    filename: (_req, file, cb) => {
      const info = classifyTradersMime(file.mimetype);
      const ext = info ? info.ext : '.bin';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 50 * 1024 * 1024, files: 8 },
  fileFilter: (_req, file, cb) => {
    if (classifyTradersMime(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported media format. Upload gallery PNG/JPEG/WEBP images, MP4/WEBM/MOV videos, or voice audio.'));
    }
  },
});

export function verifyImageMagicBytes(filePath: string, expectedMime: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (bytesRead < 8) return false;
    if (expectedMime === 'image/png') {
      return (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    }
    if (expectedMime === 'image/jpeg') {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (expectedMime === 'image/webp') {
      return (
        bytesRead >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    }
    return false;
  } catch {
    return false;
  }
}

export function verifyVideoMagicBytes(filePath: string, expectedMime: string): boolean {
  try {
    const clean = normalizeUploadedMime(expectedMime);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (bytesRead < 8) return false;
    if (clean === 'video/webm') {
      return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    }
    if (clean === 'video/mp4' || clean === 'video/quicktime') {
      return buf.subarray(4, 8).toString('ascii') === 'ftyp';
    }
    return false;
  } catch {
    return false;
  }
}

export function verifyAudioMagicBytes(filePath: string, expectedMime: string): boolean {
  try {
    const clean = normalizeUploadedMime(expectedMime);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (bytesRead < 4) return false;
    if (clean === 'audio/webm') {
      return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    }
    if (clean === 'audio/ogg') {
      return buf.subarray(0, 4).toString('ascii') === 'OggS';
    }
    if (clean === 'audio/mp4') {
      return bytesRead >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
    }
    if (clean === 'audio/wav' || clean === 'audio/x-wav') {
      return (
        bytesRead >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WAVE'
      );
    }
    if (clean === 'audio/mpeg') {
      return (
        buf.subarray(0, 3).toString('ascii') === 'ID3' ||
        (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
      );
    }
    return false;
  } catch {
    return false;
  }
}

export function verifyTradersMediaFile(filePath: string, rawMime: string): boolean {
  const info = classifyTradersMime(rawMime);
  if (!info) return false;
  if (info.kind === 'image') return verifyImageMagicBytes(filePath, info.mimeType);
  if (info.kind === 'video') return verifyVideoMagicBytes(filePath, info.mimeType);
  return verifyAudioMagicBytes(filePath, info.mimeType);
}

export function resolveSafeUploadFile(urlOrFilename: string): string | null {
  if (!urlOrFilename) return null;
  const cleanName = path.basename(urlOrFilename);
  if (!cleanName || cleanName === '.' || cleanName === '..') return null;
  const resolved = path.resolve(SHARED_UPLOADS_DIR, cleanName);
  if (!resolved.startsWith(SHARED_UPLOADS_DIR + path.sep)) return null;
  return resolved;
}

export function safeDeleteUploadFile(urlOrFilename?: string): void {
  if (!urlOrFilename || !urlOrFilename.startsWith('/uploads/')) return;
  const resolved = resolveSafeUploadFile(urlOrFilename);
  if (resolved && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch {
      // Ignore cleanup failures
    }
  }
}
