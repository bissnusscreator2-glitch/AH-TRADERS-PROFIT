import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Link2,
  Send,
  Share2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

export interface ShareableTradeData {
  tradeId: string;
  accountType: 'DEMO' | 'REAL';
  symbol: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice?: number | null;
  currentPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  lotSize: number;
  pnlUsd: number;
  pnlPct?: number | null;
  isClosed: boolean;
  openedAt: string;
  closedAt?: string | null;
  durationLabel?: string | null;
  closeReason?: string | null;
  decimals?: number;
}

interface TradeShareCardModalProps {
  trade: ShareableTradeData | null;
  onClose: () => void;
  userDisplayName?: string;
  userAhUid?: string;
  userAvatarUrl?: string;
  onPostedToFeed?: () => void;
}

interface ProfileIdentity {
  displayName: string;
  ahUid: string;
  avatarUrl: string;
}

function formatDuration(openedAt: string, closedAt?: string | null): string {
  const start = Date.parse(openedAt);
  const end = closedAt ? Date.parse(closedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—';
  const sec = Math.floor((end - start) / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  const days = Math.floor(hr / 24);
  return `${days}d ${hr % 24}h`;
}

function inferDecimals(symbol: string, price: number, provided?: number): number {
  if (typeof provided === 'number' && provided >= 0 && provided <= 8) return provided;
  const s = symbol.toUpperCase();
  if (s.includes('JPY')) return 3;
  if (s === 'XAUUSD') return 2;
  if (s === 'XAGUSD') return 3;
  if (price >= 1000) return 2;
  if (price >= 10) return 3;
  return 5;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export default function TradeShareCardModal({
  trade,
  onClose,
  userDisplayName,
  userAhUid,
  userAvatarUrl,
  onPostedToFeed,
}: TradeShareCardModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hideUid, setHideUid] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [postingFeed, setPostingFeed] = useState(false);
  const [postedFeed, setPostedFeed] = useState(false);
  const [shareNote, setShareNote] = useState<string>('');
  const [shareError, setShareError] = useState<string>('');
  const [identity, setIdentity] = useState<ProfileIdentity>({
    displayName: userDisplayName || 'AH TRADER',
    ahUid: userAhUid || '',
    avatarUrl: userAvatarUrl || '',
  });
  const [avatarImg, setAvatarImg] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    setPostedFeed(false);
    setShareNote('');
    setShareError('');
  }, [trade?.tradeId, trade?.isClosed]);

  // Pull real authenticated user profile when not supplied
  useEffect(() => {
    if (!trade) return;
    if (userDisplayName && userAhUid) {
      setIdentity({
        displayName: userDisplayName,
        ahUid: userAhUid,
        avatarUrl: userAvatarUrl || '',
      });
      return;
    }
    let active = true;
    apiFetch<{
      profile?: { displayName?: string; ahUid?: string; avatarUrl?: string };
      displayName?: string;
      ahUid?: string;
      avatarUrl?: string;
    }>('/api/profile/me')
      .then((res) => {
        if (!active) return;
        const p = res.profile || res;
        setIdentity({
          displayName: p.displayName || userDisplayName || 'AH TRADER',
          ahUid: p.ahUid || userAhUid || '',
          avatarUrl: p.avatarUrl || userAvatarUrl || '',
        });
      })
      .catch(() => {
        // Keep fallback values silently
      });
    return () => {
      active = false;
    };
  }, [trade, userAhUid, userAvatarUrl, userDisplayName]);

  useEffect(() => {
    if (!identity.avatarUrl) {
      setAvatarImg(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setAvatarImg(img);
    img.onerror = () => setAvatarImg(null);
    img.src = identity.avatarUrl;
  }, [identity.avatarUrl]);

  const metrics = useMemo(() => {
    if (!trade) return null;
    const dec = inferDecimals(trade.symbol, trade.entryPrice, trade.decimals);
    const isProfit = trade.pnlUsd > 0;
    const isLoss = trade.pnlUsd < 0;
    const resultLabel = !trade.isClosed
      ? 'LIVE POSITION'
      : isProfit
      ? 'PROFITABLE CLOSE'
      : isLoss
      ? 'CLOSED LOSS'
      : 'BREAKEVEN';
    const pnlTypeLabel = trade.isClosed ? 'REALIZED P&L' : 'FLOATING / UNREALIZED P&L';
    const refExit = trade.isClosed ? trade.exitPrice : trade.currentPrice;
    const movePct =
      trade.pnlPct !== undefined && trade.pnlPct !== null && Number.isFinite(trade.pnlPct)
        ? trade.pnlPct
        : refExit && trade.entryPrice > 0
        ? ((trade.direction === 'BUY' ? refExit - trade.entryPrice : trade.entryPrice - refExit) /
            trade.entryPrice) *
          100
        : null;
    const duration = trade.durationLabel || formatDuration(trade.openedAt, trade.closedAt);
    return {
      dec,
      isProfit,
      isLoss,
      resultLabel,
      pnlTypeLabel,
      refExit,
      movePct,
      duration,
    };
  }, [trade]);

  const drawCard = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !trade || !metrics) return;

    const W = 1080;
    const H = 1280;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const accent = metrics.isLoss ? '#FF4D5A' : '#00D68F';
    const accentGlow = metrics.isLoss ? 'rgba(255,77,90,0.22)' : 'rgba(0,214,143,0.22)';
    const gold = '#D4AF37';
    const goldLight = '#F5D76E';

    // Base rich obsidian & gold luxury gradient (explicit institutional PNG export style)
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#070709');
    bg.addColorStop(0.5, metrics.isLoss ? '#14090B' : '#061510');
    bg.addColorStop(1, '#050506');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const rad = ctx.createRadialGradient(W * 0.72, H * 0.34, 40, W * 0.72, H * 0.34, 560);
    rad.addColorStop(0, accentGlow);
    rad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, W, H);

    const goldRad = ctx.createRadialGradient(140, 120, 20, 140, 120, 420);
    goldRad.addColorStop(0, 'rgba(212,175,55,0.16)');
    goldRad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = goldRad;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(212,175,55,0.06)';
    ctx.lineWidth = 1;
    for (let x = 60; x < W; x += 90) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = 60; y < H; y += 90) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    const bars = [
      { x: 650, o: 540, c: 490, h: 465, l: 555 },
      { x: 700, o: 490, c: 440, h: 420, l: 510 },
      { x: 750, o: 445, c: 470, h: 430, l: 495 },
      { x: 800, o: 465, c: 390, h: 365, l: 480 },
      { x: 850, o: 395, c: 340, h: 315, l: 410 },
      { x: 900, o: 345, c: 280, h: 255, l: 360 },
      { x: 950, o: 285, c: 315, h: 265, l: 340 },
    ];
    for (const b of bars) {
      const yO = metrics.isLoss ? 800 - b.o : b.o;
      const yC = metrics.isLoss ? 800 - b.c : b.c;
      const yH = metrics.isLoss ? 800 - b.l : b.h;
      const yL = metrics.isLoss ? 800 - b.h : b.l;
      ctx.strokeStyle = metrics.isLoss ? 'rgba(255,77,90,0.16)' : 'rgba(0,214,143,0.16)';
      ctx.fillStyle = metrics.isLoss ? 'rgba(255,77,90,0.12)' : 'rgba(0,214,143,0.12)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(b.x, yH);
      ctx.lineTo(b.x, yL);
      ctx.stroke();
      const top = Math.min(yO, yC);
      const bh = Math.max(12, Math.abs(yC - yO));
      ctx.fillRect(b.x - 14, top, 28, bh);
    }

    roundRect(ctx, 32, 32, W - 64, H - 64, 34);
    ctx.strokeStyle = 'rgba(212,175,55,0.6)';
    ctx.lineWidth = 3;
    ctx.stroke();

    roundRect(ctx, 48, 48, W - 96, H - 96, 26);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    roundRect(ctx, 84, 86, 68, 68, 16);
    const logoGrad = ctx.createLinearGradient(84, 86, 152, 154);
    logoGrad.addColorStop(0, goldLight);
    logoGrad.addColorStop(1, '#9E7B1C');
    ctx.fillStyle = logoGrad;
    ctx.fill();
    ctx.fillStyle = '#050505';
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('AH', 118, 121);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = goldLight;
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('AH TRADING', 172, 92);
    ctx.fillStyle = '#A6A6A6';
    ctx.font = '600 18px monospace';
    ctx.fillText('VERIFIED BACKEND TRADE RECEIPT', 172, 134);

    roundRect(ctx, W - 268, 96, 184, 48, 12);
    ctx.fillStyle = trade.accountType === 'REAL' ? 'rgba(0,214,143,0.16)' : 'rgba(212,175,55,0.18)';
    ctx.fill();
    ctx.strokeStyle = trade.accountType === 'REAL' ? '#00D68F' : gold;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = trade.accountType === 'REAL' ? '#00D68F' : goldLight;
    ctx.font = 'bold 20px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(trade.accountType === 'REAL' ? 'REAL ACCOUNT' : 'DEMO ACCOUNT', W - 176, 120);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 74px sans-serif';
    ctx.fillText(trade.symbol, 84, 214);

    const dirLabel = `${trade.direction}  ·  ${trade.lotSize} LOTS`;
    ctx.font = 'bold 24px monospace';
    const dirW = ctx.measureText(dirLabel).width + 44;
    roundRect(ctx, 84, 306, dirW, 50, 12);
    ctx.fillStyle = trade.direction === 'BUY' ? '#00D68F' : '#FF4D5A';
    ctx.fill();
    ctx.fillStyle = trade.direction === 'BUY' ? '#050505' : '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(dirLabel, 106, 331);

    const resW = ctx.measureText(metrics.resultLabel).width + 44;
    roundRect(ctx, 84 + dirW + 16, 306, resW, 50, 12);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.fillText(metrics.resultLabel, 84 + dirW + 38, 331);

    roundRect(ctx, 84, 396, W - 168, 240, 26);
    const pnlBg = ctx.createLinearGradient(84, 396, W - 84, 636);
    pnlBg.addColorStop(0, metrics.isLoss ? 'rgba(255,77,90,0.16)' : 'rgba(0,214,143,0.16)');
    pnlBg.addColorStop(1, 'rgba(10,10,12,0.85)');
    ctx.fillStyle = pnlBg;
    ctx.fill();
    ctx.strokeStyle = metrics.isLoss ? 'rgba(255,77,90,0.55)' : 'rgba(0,214,143,0.55)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = goldLight;
    ctx.font = 'bold 22px monospace';
    ctx.fillText(metrics.pnlTypeLabel, 124, 428);

    const sign = trade.pnlUsd > 0 ? '+' : trade.pnlUsd < 0 ? '-' : '';
    const pnlStr = `${sign}$${Math.abs(trade.pnlUsd).toFixed(2)}`;
    ctx.fillStyle = metrics.isLoss ? '#FF4D5A' : metrics.isProfit ? '#00D68F' : '#F5F5F5';
    ctx.font = 'bold 104px monospace';
    ctx.fillText(pnlStr, 124, 466);

    if (metrics.movePct !== null && Number.isFinite(metrics.movePct)) {
      const pSign = metrics.movePct > 0 ? '+' : '';
      ctx.fillStyle = '#E5E5E5';
      ctx.font = 'bold 26px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`${pSign}${metrics.movePct.toFixed(2)}% MOVE`, W - 124, 514);
    }

    if (trade.closeReason) {
      ctx.textAlign = 'right';
      ctx.fillStyle = goldLight;
      ctx.font = '600 18px monospace';
      ctx.fillText(`EXIT: ${trade.closeReason.toUpperCase()}`, W - 124, 560);
    }

    const cells = [
      { label: 'ENTRY PRICE', value: trade.entryPrice.toFixed(metrics.dec), color: goldLight },
      {
        label: trade.isClosed ? 'EXIT PRICE' : 'CURRENT PRICE',
        value: metrics.refExit ? metrics.refExit.toFixed(metrics.dec) : '—',
        color: '#FFFFFF',
      },
      {
        label: 'STOP LOSS',
        value: trade.stopLoss && trade.stopLoss > 0 ? trade.stopLoss.toFixed(metrics.dec) : 'NONE',
        color: '#FF4D5A',
      },
      {
        label: 'TAKE PROFIT',
        value: trade.takeProfit && trade.takeProfit > 0 ? trade.takeProfit.toFixed(metrics.dec) : 'NONE',
        color: '#00D68F',
      },
      { label: 'DURATION', value: metrics.duration, color: '#F5F5F5' },
      {
        label: trade.isClosed ? 'CLOSE TIME' : 'OPEN TIME',
        value: new Date(trade.closedAt || trade.openedAt).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
        color: '#D4D4D4',
      },
    ];

    const colW = (W - 168 - 24) / 2;
    const rowH = 112;
    cells.forEach((cell, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = 84 + col * (colW + 24);
      const cy = 674 + row * (rowH + 20);
      roundRect(ctx, cx, cy, colW, rowH, 18);
      ctx.fillStyle = 'rgba(13,13,16,0.92)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(48,39,25,0.95)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#9E9E9E';
      ctx.font = 'bold 18px monospace';
      ctx.fillText(cell.label, cx + 28, cy + 22);

      ctx.fillStyle = cell.color;
      ctx.font = 'bold 34px monospace';
      ctx.fillText(cell.value, cx + 28, cy + 54);
    });

    roundRect(ctx, 84, 1082, W - 168, 126, 22);
    ctx.fillStyle = 'rgba(18,16,12,0.95)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(212,175,55,0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.arc(148, 1145, 42, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (avatarImg) {
      ctx.drawImage(avatarImg, 106, 1103, 84, 84);
    } else {
      ctx.fillStyle = gold;
      ctx.fillRect(106, 1103, 84, 84);
      ctx.fillStyle = '#050505';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((identity.displayName || 'A').slice(0, 1).toUpperCase(), 148, 1146);
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(148, 1145, 42, 0, Math.PI * 2);
    ctx.strokeStyle = goldLight;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText(identity.displayName || 'AH TRADER', 212, 1112);

    ctx.fillStyle = '#B8A878';
    ctx.font = '600 20px monospace';
    const uidText = hideUid
      ? 'UID: •••••••• (Hidden)'
      : `UID: ${identity.ahUid || 'VERIFIED'}`;
    ctx.fillText(uidText, 212, 1152);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#8E8E8E';
    ctx.font = '600 18px monospace';
    ctx.fillText(`REF #${trade.tradeId.slice(-8).toUpperCase()}`, W - 116, 1122);
    ctx.fillStyle = accent;
    ctx.font = 'bold 16px monospace';
    ctx.fillText('● BACKEND VERIFIED', W - 116, 1156);
  }, [avatarImg, hideUid, identity, metrics, trade]);

  useEffect(() => {
    if (trade) drawCard();
  }, [drawCard, trade]);

  if (!trade || !metrics) return null;

  const summaryText = [
    `AH TRADING — ${metrics.pnlTypeLabel} (${trade.accountType})`,
    `${trade.symbol} · ${trade.direction} ${trade.lotSize} Lots · ${metrics.resultLabel}`,
    `P&L: ${trade.pnlUsd >= 0 ? '+' : '-'}$${Math.abs(trade.pnlUsd).toFixed(2)}${metrics.movePct !== null ? ` (${metrics.movePct >= 0 ? '+' : ''}${metrics.movePct.toFixed(2)}%)` : ''}`,
    `Entry: ${trade.entryPrice.toFixed(metrics.dec)}${metrics.refExit ? ` → ${trade.isClosed ? 'Exit' : 'Live'}: ${metrics.refExit.toFixed(metrics.dec)}` : ''}`,
    `SL: ${trade.stopLoss ? trade.stopLoss.toFixed(metrics.dec) : 'NONE'} | TP: ${trade.takeProfit ? trade.takeProfit.toFixed(metrics.dec) : 'NONE'}`,
    `Duration: ${metrics.duration}`,
    hideUid ? '' : `Trader: ${identity.displayName} (${identity.ahUid})`,
  ]
    .filter(Boolean)
    .join('\n');

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(summaryText)}`;

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `AH_TRADING_${trade.symbol}_${trade.direction}_${trade.tradeId.slice(-6)}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    setShareNote('PNG downloaded.');
    setShareError('');
  };

  const handleNativeShare = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setShareError('');
    try {
      if (navigator.share) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (blob) {
          const file = new File([blob], `AH_TRADING_${trade.symbol}.png`, { type: 'image/png' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({
              title: `AH TRADING — ${trade.symbol} ${metrics.pnlTypeLabel}`,
              text: summaryText,
              files: [file],
            });
            setShareNote('Shared via device sheet.');
            return;
          }
        }
        await navigator.share({
          title: `AH TRADING — ${trade.symbol} ${metrics.pnlTypeLabel}`,
          text: summaryText,
        });
        setShareNote('Summary shared.');
        return;
      }
      handleDownloadPng();
      setShareNote('Native share unavailable — PNG downloaded instead.');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setShareError('Unable to open native share sheet. Try Download PNG.');
    }
  };

  const handleCopySummary = async () => {
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      setShareNote('Trade summary copied.');
      setShareError('');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setShareError('Clipboard blocked by browser.');
    }
  };

  const handleCopyShareLink = async () => {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const shareUrl = `${origin}/#vip?trade=${encodeURIComponent(trade.tradeId)}&sym=${encodeURIComponent(trade.symbol)}`;
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setShareNote('Trade share link copied.');
      setShareError('');
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setShareError('Clipboard blocked by browser.');
    }
  };

  const handlePostToTradersFeed = async () => {
    if (postingFeed || postedFeed) return;
    setPostingFeed(true);
    setShareError('');
    setShareNote('');
    try {
      const res = await apiFetch<{ post?: unknown; deduplicated?: boolean }>('/api/traders/posts', {
        method: 'POST',
        body: JSON.stringify({
          category: 'TRADE_SHARE',
          title: `${trade.symbol} ${trade.direction} · ${metrics.pnlTypeLabel}`,
          text: `${trade.symbol} ${trade.direction} (${trade.lotSize} Lots) — ${metrics.pnlTypeLabel}: ${trade.pnlUsd >= 0 ? '+' : '-'}$${Math.abs(trade.pnlUsd).toFixed(2)}`,
          sharedTrade: {
            tradeId: trade.tradeId,
            accountType: trade.accountType,
            symbol: trade.symbol,
            direction: trade.direction,
            entryPrice: trade.entryPrice,
            exitPrice: trade.exitPrice ?? null,
            currentPrice: trade.currentPrice ?? null,
            stopLoss: trade.stopLoss ?? null,
            takeProfit: trade.takeProfit ?? null,
            lotSize: trade.lotSize,
            pnlUsd: trade.pnlUsd,
            pnlPct: metrics.movePct,
            isClosed: trade.isClosed,
            openedAt: trade.openedAt,
            closedAt: trade.closedAt ?? null,
            durationLabel: metrics.duration,
            closeReason: trade.closeReason ?? null,
            showUid: !hideUid,
          },
        }),
      });
      setPostedFeed(true);
      setShareNote(
        res.deduplicated
          ? 'This trade card is already shared on the TRADERS Performance Feed.'
          : 'Shared to TRADERS Performance Feed & Dashboard!'
      );
      onPostedToFeed?.();
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Unable to post trade card to TRADERS Feed.');
    } finally {
      setPostingFeed(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[95] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[560px] max-h-[94dvh] rounded-2xl border border-[#D4AF37]/70 bg-[#0B0B0D] flex flex-col overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="px-3.5 py-2.5 border-b border-[#302719] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4 h-4 text-[#D4AF37] shrink-0" />
            <span className="font-display text-sm font-bold text-[#F5D76E] truncate">
              Share Trade Card ({metrics.pnlTypeLabel})
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share card"
            className="w-8 h-8 rounded-lg bg-[#151515] border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Canvas Preview */}
        <div className="flex-1 overflow-y-auto p-3 flex flex-col items-center gap-2.5 bg-[#050506]">
          <canvas
            ref={canvasRef}
            className="w-full max-w-[360px] h-auto rounded-xl border border-[#302719] shadow-2xl"
          />
          <div className="w-full max-w-[360px] flex items-center justify-between gap-2 text-[11px] font-mono">
            <span className="text-[#A6A6A6] truncate">Verified backend record</span>
            <button
              type="button"
              onClick={() => setHideUid((v) => !v)}
              className="px-2 py-1 rounded border border-[#302719] bg-[#0D0D0D] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              {hideUid ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              <span>{hideUid ? 'Show UID' : 'Hide UID'}</span>
            </button>
          </div>
        </div>

        {/* Share Buttons */}
        <div className="p-3 border-t border-[#302719] bg-[#0D0D0D] space-y-2 shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[11px]">
            <button
              type="button"
              onClick={handleDownloadPng}
              className="h-9 px-2 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PNG</span>
            </button>
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              className="h-9 px-2 rounded-lg border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#262115] text-[#F5D76E] font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Mobile Share</span>
            </button>
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="h-9 px-2 rounded-lg bg-[#00A884] hover:bg-[#00C49A] text-[#050505] font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <span>WhatsApp</span>
            </a>
            <button
              type="button"
              onClick={() => void handleCopySummary()}
              className="h-9 px-2 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#00D68F]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Summary'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className="h-9 px-2 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-[#00D68F]" /> : <Link2 className="w-3.5 h-3.5" />}
              <span>{copiedLink ? 'Link Copied' : 'Copy Link'}</span>
            </button>
            <button
              type="button"
              disabled={postingFeed || postedFeed}
              onClick={() => void handlePostToTradersFeed()}
              className={`h-9 px-2 rounded-lg font-bold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-60 ${
                postedFeed
                  ? 'border border-[#00D68F]/60 bg-[#00D68F]/20 text-[#00D68F]'
                  : 'border border-[#D4AF37] bg-[#1A1407] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E]'
              }`}
            >
              <Send className="w-3.5 h-3.5" />
              <span>{postedFeed ? 'Shared to Feed' : postingFeed ? 'Posting...' : 'Post to TRADERS'}</span>
            </button>
          </div>
          {shareNote && (
            <div className="text-center font-mono text-[10px] text-[#00D68F]">{shareNote}</div>
          )}
          {shareError && (
            <div className="text-center font-mono text-[10px] text-[#FF4D5A]">{shareError}</div>
          )}
        </div>
      </div>
    </div>
  );
}
