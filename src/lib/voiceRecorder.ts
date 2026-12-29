/**
 * Reliable browser voice recording & WebM duration utilities for AH TRADING VIP Chat.
 * Handles MIME negotiation, empty-blob validation, exact elapsed timing,
 * AudioContext duration decoding, and WebM EBML Duration patching.
 */

export interface RecordedVoiceResult {
  blob: Blob;
  mimeType: string;
  extension: string;
  durationSec: number;
  sizeBytes: number;
}

export function formatAudioDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function selectSupportedAudioMime(): { mimeType: string; extension: string } {
  if (typeof MediaRecorder === 'undefined') {
    return { mimeType: '', extension: 'webm' };
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isAppleSafari =
    /iPhone|iPad|iPod/i.test(ua) ||
    (/Safari/i.test(ua) && !/Chrome|Chromium|Android|Edg/i.test(ua));

  const candidates = isAppleSafari
    ? [
        { mimeType: 'audio/mp4', extension: 'm4a' },
        { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
        { mimeType: 'audio/webm', extension: 'webm' },
        { mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' },
      ]
    : [
        { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
        { mimeType: 'audio/webm', extension: 'webm' },
        { mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' },
        { mimeType: 'audio/ogg', extension: 'ogg' },
        { mimeType: 'audio/mp4', extension: 'm4a' },
      ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) {
        return c;
      }
    } catch {
      // continue checking fallbacks
    }
  }
  return { mimeType: '', extension: isAppleSafari ? 'm4a' : 'webm' };
}

export function extensionForAudioMime(mime: string): string {
  const clean = (mime || '').split(';')[0].trim().toLowerCase();
  if (clean.includes('ogg')) return 'ogg';
  if (clean.includes('mp4') || clean.includes('m4a')) return 'm4a';
  if (clean.includes('wav')) return 'wav';
  if (clean.includes('mpeg') || clean.includes('mp3')) return 'mp3';
  return 'webm';
}

/**
 * Patches the EBML Info.Duration element inside a WebM buffer recorded by Chromium/MediaRecorder
 * so players and downloaded files expose accurate finite duration instead of Infinity/0:00.
 */
export function patchWebmDurationMs(buffer: ArrayBuffer, durationMs: number): ArrayBuffer {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || buffer.byteLength < 64) {
    return buffer;
  }
  const bytes = new Uint8Array(buffer.slice(0));
  // Verify EBML header magic (0x1A 0x45 0xDF 0xA3)
  if (bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) {
    return buffer;
  }

  // Search within the first 4 KB for the EBML Duration element (0x44 0x89)
  const searchLimit = Math.min(bytes.length - 12, 4096);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate Segment Info (0x15 0x49 0xA9 0x66) first so we don't patch random payload bytes
  let infoPos = -1;
  for (let i = 4; i < searchLimit; i++) {
    if (bytes[i] === 0x15 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0xa9 && bytes[i + 3] === 0x66) {
      infoPos = i;
      break;
    }
  }
  if (infoPos === -1) return buffer;

  // Read TimecodeScale (0x2A 0xD7 0xB1) if present (default in WebM is 1,000,000 ns = 1 ms)
  let timecodeScaleNs = 1_000_000;
  const infoScanEnd = Math.min(bytes.length - 12, infoPos + 512);
  for (let i = infoPos + 4; i < infoScanEnd; i++) {
    if (bytes[i] === 0x2a && bytes[i + 1] === 0xd7 && bytes[i + 2] === 0xb1) {
      const sizeByte = bytes[i + 3];
      if ((sizeByte & 0x80) !== 0) {
        const len = sizeByte & 0x7f;
        if (len >= 1 && len <= 4 && i + 4 + len <= bytes.length) {
          let val = 0;
          for (let j = 0; j < len; j++) {
            val = val * 256 + bytes[i + 4 + j];
          }
          if (val > 0) timecodeScaleNs = val;
        }
      }
      break;
    }
  }

  const scaledDuration = (durationMs * 1_000_000) / timecodeScaleNs;

  for (let i = infoPos + 4; i < infoScanEnd; i++) {
    if (bytes[i] === 0x44 && bytes[i + 1] === 0x89) {
      const sizeByte = bytes[i + 2];
      // Standard EBML fixed-size float: 0x84 (4 bytes float32) or 0x88 (8 bytes float64)
      if (sizeByte === 0x84 && i + 7 <= bytes.length) {
        view.setFloat32(i + 3, scaledDuration, false);
        return bytes.buffer;
      }
      if (sizeByte === 0x88 && i + 11 <= bytes.length) {
        view.setFloat64(i + 3, scaledDuration, false);
        return bytes.buffer;
      }
      break;
    }
  }

  return buffer;
}

/**
 * Decodes real audio duration using Web Audio API when supported by the browser.
 * Returns null if decoding fails so callers can safely fall back to elapsed recording time.
 */
export async function decodeBlobDurationSec(blob: Blob): Promise<number | null> {
  if (!blob || blob.size === 0 || typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    const buf = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    if (decoded && Number.isFinite(decoded.duration) && decoded.duration > 0) {
      return decoded.duration;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (ctx) {
      void ctx.close().catch(() => {});
    }
  }
}

/**
 * Finalizes recorded chunks into a validated, duration-patched audio Blob with accurate duration.
 */
export async function finalizeRecordedVoiceBlob(
  chunks: Blob[],
  rawMimeType: string,
  elapsedSec: number
): Promise<RecordedVoiceResult> {
  const cleanMime = (rawMimeType || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm';
  const rawBlob = new Blob(chunks, { type: rawMimeType || cleanMime });

  if (rawBlob.size === 0) {
    throw new Error('Recording was empty. Check microphone permissions and try again.');
  }

  const decodedSec = await decodeBlobDurationSec(rawBlob);
  const safeElapsed = Number.isFinite(elapsedSec) && elapsedSec > 0 ? elapsedSec : 0;
  const exactSec = decodedSec && decodedSec > 0.1 ? decodedSec : Math.max(0.5, safeElapsed);
  const durationSec = Math.max(1, Math.round(exactSec));

  let finalBlob = rawBlob;
  if (cleanMime.includes('webm')) {
    try {
      const ab = await rawBlob.arrayBuffer();
      const patched = patchWebmDurationMs(ab, exactSec * 1000);
      finalBlob = new Blob([patched], { type: cleanMime });
    } catch {
      finalBlob = new Blob([rawBlob], { type: cleanMime });
    }
  } else {
    finalBlob = new Blob([rawBlob], { type: cleanMime });
  }

  return {
    blob: finalBlob,
    mimeType: cleanMime,
    extension: extensionForAudioMime(cleanMime),
    durationSec,
    sizeBytes: finalBlob.size,
  };
}
