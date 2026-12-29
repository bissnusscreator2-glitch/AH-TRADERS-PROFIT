export interface TraderProfileCardExportInput {
  displayName: string;
  traderId: string;
  ahUid: string;
  avatarUrl?: string;
  vipPlan?: string;
  vipStatus?: string;
  followersCount: number;
  totalLikes: number;
  postsCount: number;
}

function getInitials(name: string): string {
  const parts = String(name || 'AH')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'AH';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

async function loadAvatarImageForCanvas(avatarUrl?: string): Promise<ImageBitmap | HTMLImageElement | null> {
  if (!avatarUrl || typeof window === 'undefined') return null;
  try {
    const resolvedUrl = avatarUrl.startsWith('data:') || avatarUrl.startsWith('blob:')
      ? avatarUrl
      : new URL(avatarUrl, window.location.origin).toString();
    const isSameOrigin = resolvedUrl.startsWith(window.location.origin) || resolvedUrl.startsWith('data:');

    if (isSameOrigin && typeof createImageBitmap === 'function') {
      const res = await fetch(resolvedUrl, { credentials: 'same-origin' });
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 0) {
          return await createImageBitmap(blob);
        }
      }
    }

    return await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      if (!isSameOrigin) img.crossOrigin = 'anonymous';
      const timer = window.setTimeout(() => resolve(null), 4000);
      img.onload = () => {
        window.clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = resolvedUrl;
    });
  } catch {
    return null;
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export async function renderTraderProfileCardCanvas(
  input: TraderProfileCardExportInput
): Promise<HTMLCanvasElement> {
  const width = 1080;
  const height = 620;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D rendering context is unavailable.');
  }

  // Obsidian background base
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#0D0C08');
  bgGrad.addColorStop(0.5, '#070709');
  bgGrad.addColorStop(1, '#120F07');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle top-right metallic gold glow
  const glow = ctx.createRadialGradient(width - 140, 90, 20, width - 140, 90, 440);
  glow.addColorStop(0, 'rgba(212, 175, 55, 0.22)');
  glow.addColorStop(0.55, 'rgba(212, 175, 55, 0.05)');
  glow.addColorStop(1, 'rgba(212, 175, 55, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Subtle background grid lines
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.055)';
  ctx.lineWidth = 1;
  for (let gx = 60; gx < width; gx += 60) {
    ctx.beginPath();
    ctx.moveTo(gx, 28);
    ctx.lineTo(gx, height - 28);
    ctx.stroke();
  }
  for (let gy = 60; gy < height; gy += 60) {
    ctx.beginPath();
    ctx.moveTo(28, gy);
    ctx.lineTo(width - 28, gy);
    ctx.stroke();
  }

  // Outer & inner metallic frames
  drawRoundedRectPath(ctx, 24, 24, width - 48, height - 48, 28);
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.55)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  drawRoundedRectPath(ctx, 36, 36, width - 72, height - 72, 22);
  ctx.strokeStyle = 'rgba(48, 39, 25, 0.9)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Header brand + badge
  ctx.fillStyle = '#F5D76E';
  ctx.font = '700 28px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.fillText('AH TRADING', 72, 92);

  ctx.fillStyle = '#A6A6A6';
  ctx.font = '600 15px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('INSTITUTIONAL TRADER CARD', 72, 120);

  // Top-right plan chip
  const planText = `${(input.vipPlan || 'TRADER').toUpperCase()}${input.vipStatus ? ` · ${input.vipStatus.toUpperCase()}` : ''}`;
  ctx.font = '700 16px ui-monospace, SFMono-Regular, Menlo, monospace';
  const chipWidth = Math.min(340, Math.max(170, ctx.measureText(planText).width + 44));
  const chipX = width - 72 - chipWidth;
  drawRoundedRectPath(ctx, chipX, 66, chipWidth, 42, 10);
  ctx.fillStyle = 'rgba(212, 175, 55, 0.14)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.65)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#F5D76E';
  ctx.textAlign = 'center';
  ctx.fillText(planText, chipX + chipWidth / 2, 93);
  ctx.textAlign = 'left';

  // Horizontal divider under header
  ctx.strokeStyle = 'rgba(48, 39, 25, 0.9)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(72, 146);
  ctx.lineTo(width - 72, 146);
  ctx.stroke();

  // Avatar medallion on left
  const avatarCx = 164;
  const avatarCy = 276;
  const avatarR = 82;

  ctx.save();
  ctx.beginPath();
  ctx.arc(avatarCx, avatarCy, avatarR + 6, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(212, 175, 55, 0.22)';
  ctx.fill();
  ctx.strokeStyle = '#D4AF37';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();

  const avatarImg = await loadAvatarImageForCanvas(input.avatarUrl);
  ctx.save();
  ctx.beginPath();
  ctx.arc(avatarCx, avatarCy, avatarR, 0, Math.PI * 2);
  ctx.clip();
  if (avatarImg) {
    const imgW = 'naturalWidth' in avatarImg ? avatarImg.naturalWidth || avatarImg.width : avatarImg.width;
    const imgH = 'naturalHeight' in avatarImg ? avatarImg.naturalHeight || avatarImg.height : avatarImg.height;
    const side = Math.min(imgW, imgH);
    const sx = Math.max(0, (imgW - side) / 2);
    const sy = Math.max(0, (imgH - side) / 2);
    ctx.drawImage(
      avatarImg,
      sx,
      sy,
      side,
      side,
      avatarCx - avatarR,
      avatarCy - avatarR,
      avatarR * 2,
      avatarR * 2
    );
  } else {
    const monoGrad = ctx.createLinearGradient(avatarCx - avatarR, avatarCy - avatarR, avatarCx + avatarR, avatarCy + avatarR);
    monoGrad.addColorStop(0, '#241E11');
    monoGrad.addColorStop(1, '#12100B');
    ctx.fillStyle = monoGrad;
    ctx.fillRect(avatarCx - avatarR, avatarCy - avatarR, avatarR * 2, avatarR * 2);

    ctx.fillStyle = '#F5D76E';
    ctx.font = '700 54px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(getInitials(input.displayName), avatarCx, avatarCy + 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();

  // Trader identity right of avatar
  const infoX = 286;
  ctx.fillStyle = '#A6A6A6';
  ctx.font = '600 15px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('FULL NAME', infoX, 212);

  ctx.fillStyle = '#F5F5F5';
  ctx.font = '700 40px system-ui, -apple-system, Segoe UI, sans-serif';
  const cleanName = String(input.displayName || 'AH Trader').trim().slice(0, 28);
  ctx.fillText(cleanName, infoX, 258);

  // Trader ID & AH UID boxes
  const boxY = 286;
  const boxW = 340;
  const boxH = 74;

  // Box 1: Trader ID
  drawRoundedRectPath(ctx, infoX, boxY, boxW, boxH, 12);
  ctx.fillStyle = '#111114';
  ctx.fill();
  ctx.strokeStyle = '#302719';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#A6A6A6';
  ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('TRADER ID', infoX + 18, boxY + 26);

  ctx.fillStyle = '#E5E7EB';
  ctx.font = '700 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(String(input.traderId || '—').slice(0, 22), infoX + 18, boxY + 56);

  // Box 2: UID
  const box2X = infoX + boxW + 20;
  drawRoundedRectPath(ctx, box2X, boxY, boxW - 18, boxH, 12);
  ctx.fillStyle = '#14110A';
  ctx.fill();
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#D4AF37';
  ctx.font = '600 13px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('AH UID', box2X + 18, boxY + 26);

  ctx.fillStyle = '#F5D76E';
  ctx.font = '700 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(String(input.ahUid || '—').slice(0, 22), box2X + 18, boxY + 56);

  // Bottom 3-column metrics row: Followers, Likes, Posts
  const statsY = 406;
  const statsW = (width - 144 - 40) / 3;
  const statsH = 112;
  const stats = [
    { label: 'FOLLOWERS', value: Number(input.followersCount || 0).toLocaleString(), accent: '#F5D76E' },
    { label: 'TOTAL LIKES', value: Number(input.totalLikes || 0).toLocaleString(), accent: '#FF4D5A' },
    { label: 'TOTAL POSTS', value: Number(input.postsCount || 0).toLocaleString(), accent: '#00D68F' },
  ];

  stats.forEach((stat, idx) => {
    const sx = 72 + idx * (statsW + 20);
    drawRoundedRectPath(ctx, sx, statsY, statsW, statsH, 14);
    ctx.fillStyle = '#0D0D10';
    ctx.fill();
    ctx.strokeStyle = '#302719';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = stat.accent;
    ctx.font = '700 36px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(stat.value, sx + 24, statsY + 56);

    ctx.fillStyle = '#A6A6A6';
    ctx.font = '600 14px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(stat.label, sx + 24, statsY + 86);
  });

  // Footer
  ctx.fillStyle = '#7A7A7A';
  ctx.font = '500 14px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`VERIFIED AH TRADING PROFILE · EXPORTED ${new Date().toISOString().slice(0, 10)}`, 72, 562);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#D4AF37';
  ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(input.ahUid, width - 72, 562);
  ctx.textAlign = 'left';

  return canvas;
}

export async function exportTraderProfileCardPng(
  input: TraderProfileCardExportInput
): Promise<Blob> {
  const canvas = await renderTraderProfileCardCanvas(input);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob || blob.size === 0) {
    throw new Error('Failed to generate PNG image blob.');
  }

  const safeUid = String(input.ahUid || input.traderId || 'trader').replace(/[^a-zA-Z0-9_-]/g, '');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `AH-TRADER-CARD-${safeUid}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return blob;
}
