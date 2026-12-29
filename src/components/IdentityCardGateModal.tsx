import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

export interface IdentityCardClientRecord {
  cardId: string;
  traderId: string;
  ahUid: string;
  displayName: string;
  avatarUrl: string;
  accountType: 'TRADER' | 'VIP' | 'ADMIN';
  createdAt: string;
  status: 'ACTIVE' | 'REVOKED';
  qrTokenPreview: string;
  qrVerifyPath: string;
  downloadRequired: boolean;
  downloadConfirmedAt: string | null;
  downloadCount: number;
  lastDownloadFormat: 'PNG' | 'PDF' | null;
}

interface IdentityCardGateModalProps {
  mandatoryGate: boolean;
  onGateCleared: () => void;
  onSignOut?: () => void;
  onClose?: () => void;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

async function loadImageSafe(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => resolve(null), 4000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const safeText = String(text || '').trim();
  if (!safeText) return ['—'];
  const words = safeText.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  const pushHardWrapped = (token: string) => {
    let chunk = '';
    for (const ch of token) {
      if (ctx.measureText(chunk + ch).width > maxWidth && chunk.length > 0) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    if (chunk) current = chunk;
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = '';
      }
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        pushHardWrapped(word);
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : ['—'];
}

async function renderIdentityCardCanvas(
  card: IdentityCardClientRecord,
  qrDataUrl: string
): Promise<HTMLCanvasElement> {
  const W = 1080;
  const createdStr = new Date(card.createdAt).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
  const securityNoteText = `${createdStr} · Keep confidential for recovery verification`;

  // Measure wrapped security note & display name beforehand so card height expands dynamically
  const probeCanvas = document.createElement('canvas');
  const probeCtx = probeCanvas.getContext('2d');
  if (!probeCtx) throw new Error('Canvas rendering unavailable.');

  probeCtx.font = '700 20px ui-monospace, SFMono-Regular, Menlo, monospace';
  const noteWidth = 676;
  const noteLines = wrapCanvasText(probeCtx, securityNoteText, noteWidth - 32);
  const noteLineHeight = 27;
  const noteBoxHeight = Math.max(82, 46 + noteLines.length * noteLineHeight + 14);
  const noteBoxY = 472;
  const H = Math.max(660, noteBoxY + noteBoxHeight + 84);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas rendering unavailable.');

  // Premium obsidian-gold-emerald background
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#070708');
  bg.addColorStop(0.55, '#0F0D08');
  bg.addColorStop(1, '#071510');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Gold ambient highlight top-right
  const glow = ctx.createRadialGradient(W - 180, 90, 20, W - 180, 90, 460);
  glow.addColorStop(0, 'rgba(212,175,55,0.22)');
  glow.addColorStop(1, 'rgba(212,175,55,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Emerald ambient highlight bottom-right
  const emGlow = ctx.createRadialGradient(W - 140, H - 80, 10, W - 140, H - 80, 320);
  emGlow.addColorStop(0, 'rgba(0,214,143,0.16)');
  emGlow.addColorStop(1, 'rgba(0,214,143,0)');
  ctx.fillStyle = emGlow;
  ctx.fillRect(0, 0, W, H);

  // Outer gold frame
  drawRoundedRect(ctx, 22, 22, W - 44, H - 44, 28);
  ctx.strokeStyle = '#D4AF37';
  ctx.lineWidth = 3;
  ctx.stroke();

  drawRoundedRect(ctx, 34, 34, W - 68, H - 68, 22);
  ctx.strokeStyle = 'rgba(0,214,143,0.35)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Header
  ctx.fillStyle = '#F5D76E';
  ctx.font = '800 32px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText('AH TRADING', 68, 92);

  ctx.fillStyle = '#A6A6A6';
  ctx.font = '600 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('OFFICIAL PROFILE IDENTITY CARD', 68, 120);

  // Status badge top-right
  const statusText = card.status === 'ACTIVE' ? 'VERIFIED · ACTIVE' : 'REVOKED';
  drawRoundedRect(ctx, W - 298, 62, 230, 42, 10);
  ctx.fillStyle = card.status === 'ACTIVE' ? 'rgba(0,214,143,0.16)' : 'rgba(255,77,90,0.16)';
  ctx.fill();
  ctx.strokeStyle = card.status === 'ACTIVE' ? '#00D68F' : '#FF4D5A';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = card.status === 'ACTIVE' ? '#00D68F' : '#FF4D5A';
  ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(statusText, W - 183, 89);
  ctx.textAlign = 'left';

  // Divider
  ctx.strokeStyle = 'rgba(212,175,55,0.28)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(68, 148);
  ctx.lineTo(W - 68, 148);
  ctx.stroke();

  // Avatar medallion
  const cx = 172;
  const cy = 296;
  const r = 90;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 6, 0, Math.PI * 2);
  ctx.strokeStyle = '#D4AF37';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();

  const avatarImg = await loadImageSafe(card.avatarUrl);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  if (avatarImg) {
    const iw = avatarImg.naturalWidth || avatarImg.width;
    const ih = avatarImg.naturalHeight || avatarImg.height;
    const side = Math.min(iw, ih);
    ctx.drawImage(avatarImg, (iw - side) / 2, (ih - side) / 2, side, side, cx - r, cy - r, r * 2, r * 2);
  } else {
    ctx.fillStyle = '#1B160B';
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    ctx.fillStyle = '#F5D76E';
    ctx.font = '700 54px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((card.displayName || 'AH').slice(0, 2).toUpperCase(), cx, cy + 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();

  // User Info (auto-fitted width so long names never collide with QR code)
  const ix = 304;
  const maxNameWidth = 440;
  ctx.fillStyle = '#A89B74';
  ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('REGISTERED TRADER NAME', ix, 214);
  let nameFontSize = 38;
  const displayNameSafe = String(card.displayName || 'AH Trader').trim();
  while (nameFontSize > 24) {
    ctx.font = `700 ${nameFontSize}px system-ui, -apple-system, Segoe UI, sans-serif`;
    if (ctx.measureText(displayNameSafe).width <= maxNameWidth) break;
    nameFontSize -= 2;
  }
  ctx.fillStyle = '#FFFFFF';
  const nameLines = wrapCanvasText(ctx, displayNameSafe, maxNameWidth).slice(0, 2);
  nameLines.forEach((line, idx) => {
    ctx.fillText(line, ix, 256 + idx * (nameFontSize + 4));
  });

  // Dynamic wrapped field box helper
  const drawDynamicField = (
    x: number,
    y: number,
    w: number,
    minH: number,
    label: string,
    value: string,
    valColor = '#F5D76E',
    fontPx = 21,
    lineHeightPx = 27
  ) => {
    ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const wrapped = wrapCanvasText(ctx, value, w - 32);
    const boxH = Math.max(minH, 44 + wrapped.length * lineHeightPx + 12);

    drawRoundedRect(ctx, x, y, w, boxH, 12);
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(212,175,55,0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#A6A6A6';
    ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(label, x + 16, y + 25);

    ctx.fillStyle = valColor;
    ctx.font = `700 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    wrapped.forEach((line, idx) => {
      ctx.fillText(line, x + 16, y + 54 + idx * lineHeightPx);
    });
    return boxH;
  };

  const fieldsTop = nameLines.length > 1 ? 298 : 286;
  drawDynamicField(ix, fieldsTop, 440, 74, 'UNIQUE AH TRADING UID', card.ahUid, '#00D68F', 21, 26);
  drawDynamicField(ix, fieldsTop + 90, 212, 74, 'CARD ID', card.cardId, '#F5D76E', 19, 24);
  drawDynamicField(ix + 228, fieldsTop + 90, 212, 74, 'ACCOUNT TYPE', card.accountType, '#F5F5F5', 19, 24);

  const dynamicNoteTop = Math.max(noteBoxY, fieldsTop + 180);
  drawDynamicField(
    68,
    dynamicNoteTop,
    noteWidth,
    noteBoxHeight,
    'ACCOUNT CREATION DATE · SECURITY NOTE',
    securityNoteText,
    '#E5E5E5',
    20,
    noteLineHeight
  );

  // QR Box on right
  const qx = 782;
  const qy = 200;
  const qs = 230;
  drawRoundedRect(ctx, qx, qy, qs, qs, 18);
  ctx.fillStyle = '#F7E7B4';
  ctx.fill();
  ctx.strokeStyle = '#D4AF37';
  ctx.lineWidth = 3;
  ctx.stroke();

  const qrImg = await loadImageSafe(qrDataUrl);
  if (qrImg) {
    ctx.drawImage(qrImg, qx + 14, qy + 14, qs - 28, qs - 28);
  }
  ctx.fillStyle = '#A6A6A6';
  ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('SCAN TO VERIFY CARD', qx + qs / 2, qy + qs + 28);
  ctx.fillStyle = '#00D68F';
  ctx.fillText(card.qrTokenPreview, qx + qs / 2, qy + qs + 50);
  ctx.textAlign = 'left';

  // Footer disclaimer (no secrets)
  ctx.fillStyle = '#8C836F';
  ctx.font = '500 13px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('No passwords, API keys, or private credentials are stored on this identity card.', 68, H - 52);

  return canvas;
}

export default function IdentityCardGateModal({
  mandatoryGate,
  onGateCleared,
  onSignOut,
  onClose,
}: IdentityCardGateModalProps) {
  const [card, setCard] = useState<IdentityCardClientRecord | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState<'PNG' | 'PDF' | null>(null);
  const [downloadedOk, setDownloadedOk] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const loadCard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        card: IdentityCardClientRecord;
        qrDataUrl: string;
        gateRequired: boolean;
      }>('/api/identity/card/me');
      setCard(res.card);
      setQrDataUrl(res.qrDataUrl);
      if (res.card.downloadConfirmedAt || !res.gateRequired) {
        setDownloadedOk(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your Profile Identity Card.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCard();
  }, [loadCard]);

  const confirmWithBackend = async (format: 'PNG' | 'PDF') => {
    const res = await apiFetch<{
      ok: boolean;
      card: IdentityCardClientRecord;
      gateRequired: boolean;
    }>('/api/identity/card/confirm-download', {
      method: 'POST',
      body: JSON.stringify({ format }),
    });
    setCard(res.card);
    setDownloadedOk(true);
    setStatusMsg(`${format} identity card downloaded and verified by server.`);
  };

  const handleDownloadPng = async () => {
    if (!card || !qrDataUrl) return;
    setDownloading('PNG');
    setError('');
    setStatusMsg('Generating high-resolution PNG card...');
    try {
      const canvas = await renderIdentityCardCanvas(card, qrDataUrl);
      const dataUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `AH_TRADING_ID_${card.ahUid}_${card.cardId}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await confirmWithBackend('PNG');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed. Please retry.');
    } finally {
      setDownloading(null);
    }
  };

  const handleDownloadPdf = async () => {
    if (!card || !qrDataUrl) return;
    setDownloading('PDF');
    setError('');
    setStatusMsg('Preparing printable PDF identity card...');
    try {
      const canvas = await renderIdentityCardCanvas(card, qrDataUrl);
      const imgData = canvas.toDataURL('image/png');
      // Build a safe printable HTML blob and open print dialog / save as PDF (no popup blockers inside iframe)
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      const doc = iframe.contentWindow?.document;
      if (doc) {
        doc.open();
        doc.write(`<!doctype html><html><head><title>AH TRADING Identity Card ${card.ahUid}</title><style>@page{size:landscape;margin:12mm;}body{margin:0;background:#050505;display:flex;align-items:center;justify-content:center;min-height:95vh;}img{max-width:100%;height:auto;border-radius:16px;}</style></head><body><img src="${imgData}" alt="AH TRADING Identity Card"/></body></html>`);
        doc.close();
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      }
      window.setTimeout(() => iframe.remove(), 2000);
      await confirmWithBackend('PDF');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF export failed. Try PNG download instead.');
    } finally {
      setDownloading(null);
    }
  };

  const canContinue = Boolean(downloadedOk || !mandatoryGate);

  return (
    <div className="fixed inset-0 z-[100] bg-[#050505]/95 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
      <div className="w-full max-w-3xl rounded-2xl border border-[#D4AF37]/60 bg-[#0D0D0D] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#302719] bg-gradient-to-r from-[#161207] via-[#0D0D0D] to-[#071913] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#00D68F] shrink-0" />
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-[#F5D76E]">
                {mandatoryGate ? 'Account Created — Save Your Profile Identity Card' : 'Your AH TRADING Profile Identity Card'}
              </h2>
              <p className="text-[11px] text-[#A6A6A6]">
                {mandatoryGate
                  ? 'Mandatory security step: download your unique identity card before entering the trading terminal.'
                  : 'Verified official identity card with QR verification token.'}
              </p>
            </div>
          </div>
          {!mandatoryGate && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
            >
              Close
            </button>
          )}
        </div>

        <div className="p-4 sm:p-6 space-y-5">
          {loading ? (
            <div className="py-12 text-center text-xs font-mono text-[#F5D76E] flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Generating Official Identity Card...</span>
            </div>
          ) : error && !card ? (
            <div className="p-4 rounded-xl border border-[#FF4D5A]/50 bg-[#1B0D10] text-xs text-[#FF8A92] space-y-3">
              <div>{error}</div>
              <button
                type="button"
                onClick={() => void loadCard()}
                className="px-3 py-1.5 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : card ? (
            <>
              {/* Front-facing visual preview card */}
              <div className="rounded-2xl border-2 border-[#D4AF37] bg-gradient-to-br from-[#0A0906] via-[#110E07] to-[#071913] p-4 sm:p-6 shadow-xl">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#D4AF37]/25 pb-3">
                  <div>
                    <div className="font-display text-xl sm:text-2xl font-extrabold tracking-wide text-[#F5D76E]">
                      AH TRADING
                    </div>
                    <div className="text-[10px] font-mono tracking-widest text-[#A6A6A6]">
                      OFFICIAL PROFILE IDENTITY CARD
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg border font-mono text-[10px] font-bold ${
                      card.status === 'ACTIVE'
                        ? 'border-[#00D68F]/60 bg-[#00D68F]/15 text-[#00D68F]'
                        : 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                    }`}
                  >
                    {card.status === 'ACTIVE' ? 'VERIFIED · ACTIVE' : 'REVOKED'}
                  </span>
                </div>

                <div className="mt-4 grid grid-cols-1 sm:grid-cols-[auto,1fr,auto] gap-4 items-center">
                  <div className="flex justify-center">
                    {card.avatarUrl ? (
                      <img
                        src={card.avatarUrl}
                        alt={card.displayName}
                        className="w-20 h-20 sm:w-24 sm:h-24 rounded-full object-cover border-2 border-[#D4AF37]"
                      />
                    ) : (
                      <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-[#1A150A] border-2 border-[#D4AF37] flex items-center justify-center font-display text-2xl font-bold text-[#F5D76E]">
                        {(card.displayName || 'AH').slice(0, 2).toUpperCase()}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2.5 text-center sm:text-left min-w-0">
                    <div className="min-w-0">
                      <div className="text-[10px] font-mono text-[#A89B74]">REGISTERED NAME</div>
                      <div className="text-lg sm:text-xl font-bold text-[#FFFFFF] whitespace-normal break-words [overflow-wrap:anywhere] leading-snug">
                        {card.displayName}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-xs">
                      <div className="rounded-lg border border-[#D4AF37]/30 bg-black/40 px-2.5 py-2 min-w-0">
                        <div className="text-[9px] text-[#A6A6A6]">UID</div>
                        <div className="font-bold text-[#00D68F] whitespace-normal break-words [overflow-wrap:anywhere]">
                          {card.ahUid}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#D4AF37]/30 bg-black/40 px-2.5 py-2 min-w-0">
                        <div className="text-[9px] text-[#A6A6A6]">CARD ID · TYPE</div>
                        <div className="font-bold text-[#F5D76E] whitespace-normal break-words [overflow-wrap:anywhere]">
                          {card.cardId} · {card.accountType}
                        </div>
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#D4AF37]/30 bg-black/40 px-3 py-2 text-left min-w-0">
                      <div className="text-[9px] font-mono uppercase tracking-wider text-[#A6A6A6]">
                        ACCOUNT CREATION DATE · SECURITY NOTE
                      </div>
                      <div className="mt-0.5 text-[11px] font-mono font-semibold text-[#E5E5E5] whitespace-normal break-words [overflow-wrap:anywhere] leading-relaxed">
                        {new Date(card.createdAt).toLocaleDateString('en-US', {
                          year: 'numeric',
                          month: 'short',
                          day: '2-digit',
                        })}{' '}
                        · Keep confidential for recovery verification
                      </div>
                      <div className="mt-1 text-[10px] font-mono text-[#A6A6A6]">
                        Downloads recorded: {card.downloadCount}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col items-center gap-1 shrink-0">
                    {qrDataUrl && (
                      <div className="p-2 rounded-xl bg-[#F7E7B4] border-2 border-[#D4AF37]">
                        <img src={qrDataUrl} alt="QR Verification Code" className="w-24 h-24 sm:w-28 sm:h-28" />
                      </div>
                    )}
                    <span className="text-[9px] font-mono text-[#00D68F]">{card.qrTokenPreview}</span>
                  </div>
                </div>
              </div>

              {error && (
                <div className="p-3 rounded-lg border border-[#FF4D5A]/50 bg-[#1B0D10] text-xs text-[#FF8A92]">
                  {error}
                </div>
              )}
              {statusMsg && (
                <div className="p-3 rounded-lg border border-[#00D68F]/50 bg-[#07140F] text-xs text-[#00D68F] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{statusMsg}</span>
                </div>
              )}

              {/* Download Actions */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={downloading !== null}
                  onClick={() => void handleDownloadPng()}
                  className="min-h-[48px] px-4 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#F5D76E] hover:brightness-105 text-[#050505] font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  <span>{downloading === 'PNG' ? 'Downloading PNG...' : 'DOWNLOAD PROFILE CARD (PNG)'}</span>
                </button>
                <button
                  type="button"
                  disabled={downloading !== null}
                  onClick={() => void handleDownloadPdf()}
                  className="min-h-[48px] px-4 rounded-xl border border-[#D4AF37] bg-[#161207] hover:bg-[#241C0B] text-[#F5D76E] font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <FileText className="w-4 h-4" />
                  <span>{downloading === 'PDF' ? 'Preparing PDF...' : 'SAVE PRINTABLE PDF'}</span>
                </button>
              </div>

              {/* Continue Gate */}
              <div className="pt-2 border-t border-[#302719] flex flex-wrap items-center justify-between gap-3">
                <div className="text-[11px] text-[#A6A6A6] flex items-center gap-1.5">
                  {canContinue ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-[#00D68F]" />
                      <span className="text-[#00D68F]">Download recorded securely on backend.</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-4 h-4 text-[#D4AF37]" />
                      <span>Download your card above to unlock Continue to AH TRADING.</span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {mandatoryGate && onSignOut && (
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="min-h-[42px] px-3.5 rounded-lg border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      Sign Out
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!canContinue}
                    onClick={onGateCleared}
                    className={`min-h-[42px] px-5 rounded-lg font-bold text-sm transition-colors ${
                      canContinue
                        ? 'bg-[#00D68F] hover:bg-[#00E59A] text-[#050505] cursor-pointer'
                        : 'bg-[#1D1D1F] border border-[#302719] text-[#666666] cursor-not-allowed'
                    }`}
                  >
                    Continue to AH TRADING
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
