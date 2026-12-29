import type {
  CustomIndicatorBandOutput,
  CustomIndicatorDrawingOutput,
  CustomIndicatorExecutionResult,
  CustomIndicatorLabelOutput,
  CustomIndicatorMarkerOutput,
} from './indicatorSandbox';
import { applyCanvasDashStyle, hexToRgb } from './drawingCustomization';

export interface CustomIndicatorCanvasRenderItem {
  key: string;
  name?: string;
  result: CustomIndicatorExecutionResult;
  defaultColor?: string;
  opacity?: number;
  showLabels?: boolean;
}

function toRgba(color: string | undefined, alpha: number, fallback = '#D4AF37'): string {
  const safeAlpha = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  const raw = (color || fallback).trim();
  if (raw.startsWith('#')) {
    const { r, g, b } = hexToRgb(raw);
    return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
  }
  if (raw.startsWith('rgba(') || raw.startsWith('rgb(')) {
    return raw;
  }
  const { r, g, b } = hexToRgb(fallback);
  return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
}

export function renderCustomIndicatorDrawingsOnCanvas(params: {
  ctx: CanvasRenderingContext2D;
  coordForTime: (time: number) => number | null;
  priceToY: (price: number) => number | null;
  width: number;
  height: number;
  items: CustomIndicatorCanvasRenderItem[];
  lastCandleTime?: number;
  candleIntervalSec?: number;
}): void {
  const { ctx, coordForTime, priceToY, width, height, items } = params;
  if (!items || items.length === 0) return;

  const projectX = (t: number): number | null => {
    const direct = coordForTime(t);
    if (direct !== null && Number.isFinite(direct)) return direct;
    // Graceful right-edge projection if band extends slightly past the last candle
    if (
      params.lastCandleTime &&
      params.candleIntervalSec &&
      t > params.lastCandleTime
    ) {
      const lastX = coordForTime(params.lastCandleTime);
      const prevX = coordForTime(params.lastCandleTime - params.candleIntervalSec);
      if (lastX !== null && prevX !== null && Number.isFinite(lastX) && Number.isFinite(prevX)) {
        const barPx = Math.max(1, lastX - prevX);
        const barsAhead = (t - params.lastCandleTime) / Math.max(1, params.candleIntervalSec);
        return Math.min(width + 120, lastX + barsAhead * barPx);
      }
      return width;
    }
    return null;
  };

  for (const item of items) {
    if (!item.result || !item.result.ok) continue;
    const baseColor = item.defaultColor || '#D4AF37';
    const itemOpacity = Math.max(0.05, Math.min(1, item.opacity ?? 1));
    const showLabels = item.showLabels !== false;

    // 1) BANDS (Order Blocks, FVG, Inverse FVG, Liquidity Zones, Premium/Discount, OTE, Session Boxes)
    const bands: CustomIndicatorBandOutput[] = item.result.bands || [];
    for (const band of bands) {
      const x1Raw = projectX(band.fromTime);
      const x2Raw = projectX(band.toTime);
      const yTopRaw = priceToY(Math.max(band.high, band.low));
      const yBotRaw = priceToY(Math.min(band.high, band.low));
      if (x1Raw === null && x2Raw === null) continue;
      if (yTopRaw === null || yBotRaw === null) continue;

      const x1 = x1Raw !== null ? Math.max(-40, Math.min(width + 40, x1Raw)) : 0;
      const x2 = x2Raw !== null ? Math.max(-40, Math.min(width + 40, x2Raw)) : width;
      const left = Math.min(x1, x2);
      const rectW = Math.max(2, Math.abs(x2 - x1));
      const top = Math.min(yTopRaw, yBotRaw);
      const rectH = Math.max(2, Math.abs(yBotRaw - yTopRaw));
      if (top > height || top + rectH < 0 || left > width || left + rectW < 0) continue;

      const col = band.color || baseColor;
      const fillOp = (band.opacity ?? 0.16) * itemOpacity;
      const borderCol = band.borderColor || col;
      const borderW = band.borderWidth ?? 1;

      ctx.save();
      ctx.fillStyle = toRgba(col, fillOp, baseColor);
      ctx.fillRect(left, top, rectW, rectH);
      if (borderW > 0) {
        ctx.strokeStyle = toRgba(borderCol, Math.min(1, Math.max(0.35, fillOp * 3.2)), col);
        ctx.lineWidth = borderW;
        ctx.setLineDash([]);
        ctx.strokeRect(left, top, rectW, rectH);
      }
      if (showLabels && band.label && rectW > 18 && rectH > 8) {
        ctx.font = '600 9.5px "JetBrains Mono", monospace';
        const tx = Math.max(4, left + 4);
        const ty = Math.max(10, Math.min(height - 4, top + Math.min(12, rectH / 2 + 3)));
        ctx.fillStyle = toRgba(borderCol, Math.min(1, 0.92 * itemOpacity), col);
        ctx.fillText(band.label.slice(0, 40), tx, ty);
      }
      ctx.restore();
    }

    // 2) DRAWINGS (BOS/CHoCH lines, trendlines, rays, channels, boxes, hlines, vlines)
    const drawings: CustomIndicatorDrawingOutput[] = item.result.drawings || [];
    for (const d of drawings) {
      const col = d.color || baseColor;
      const lw = Math.max(1, Math.min(4, d.lineWidth ?? 1.4));
      const ls = d.lineStyle === 'dashed' || d.lineStyle === 'dotted' ? d.lineStyle : 'solid';

      ctx.save();
      ctx.strokeStyle = toRgba(col, 0.95 * itemOpacity, baseColor);
      ctx.lineWidth = lw;
      applyCanvasDashStyle(ctx, ls, lw);

      if (d.type === 'hline') {
        const y = priceToY(d.fromPrice);
        if (y !== null && y >= -4 && y <= height + 4) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();
          if (showLabels && d.label) {
            ctx.font = '600 9.5px "JetBrains Mono", monospace';
            const tw = ctx.measureText(d.label).width + 8;
            ctx.fillStyle = 'rgba(13,13,13,0.88)';
            ctx.fillRect(Math.max(4, width - tw - 6), y - 14, tw, 13);
            ctx.fillStyle = col;
            ctx.fillText(d.label, Math.max(8, width - tw - 2), y - 4);
          }
        }
      } else if (d.type === 'vline') {
        const x = projectX(d.fromTime);
        if (x !== null && x >= -4 && x <= width + 4) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, height);
          ctx.stroke();
        }
      } else if (d.type === 'rect' && d.toTime !== undefined && d.toPrice !== undefined) {
        const x1 = projectX(d.fromTime);
        const x2 = projectX(d.toTime);
        const y1 = priceToY(d.fromPrice);
        const y2 = priceToY(d.toPrice);
        if (x1 !== null && x2 !== null && y1 !== null && y2 !== null) {
          const left = Math.min(x1, x2);
          const top = Math.min(y1, y2);
          const rw = Math.max(2, Math.abs(x2 - x1));
          const rh = Math.max(2, Math.abs(y2 - y1));
          ctx.fillStyle = toRgba(d.fillColor || col, (d.fillOpacity ?? 0.14) * itemOpacity, col);
          ctx.fillRect(left, top, rw, rh);
          ctx.strokeRect(left, top, rw, rh);
          if (showLabels && d.label && rw > 18) {
            ctx.font = '600 9.5px "JetBrains Mono", monospace';
            ctx.fillStyle = col;
            ctx.fillText(d.label, left + 4, Math.max(11, top + 11));
          }
        }
      } else {
        const x1 = projectX(d.fromTime);
        const y1 = priceToY(d.fromPrice);
        const x2 = d.toTime !== undefined ? projectX(d.toTime) : width;
        const y2 = d.toPrice !== undefined ? priceToY(d.toPrice) : y1;
        if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
          let endX = x2;
          let endY = y2;
          if (d.type === 'ray' && Math.abs(x2 - x1) > 0.5) {
            const slope = (y2 - y1) / (x2 - x1);
            endX = width;
            endY = y1 + slope * (endX - x1);
          }
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(endX, endY);
          ctx.stroke();
          if (showLabels && d.label) {
            const midX = (x1 + Math.min(width, Math.max(0, endX))) / 2;
            const midY = (y1 + endY) / 2;
            ctx.font = '700 9.5px "JetBrains Mono", monospace';
            const tw = ctx.measureText(d.label).width + 6;
            ctx.fillStyle = 'rgba(13,13,13,0.86)';
            ctx.fillRect(midX - tw / 2, midY - 14, tw, 13);
            ctx.fillStyle = col;
            ctx.fillText(d.label, midX - tw / 2 + 3, midY - 4);
          }
        }
      }
      ctx.restore();
    }

    // 3) MARKERS (Arrows, Circles, Triangles, Diamonds, Buy/Sell badges)
    const markers: CustomIndicatorMarkerOutput[] = item.result.markers || [];
    for (const m of markers) {
      const x = projectX(m.time);
      const y = priceToY(m.price);
      if (x === null || y === null || x < -20 || x > width + 20 || y < -20 || y > height + 20) continue;

      const sz = Math.max(4, Math.min(16, m.size ?? 7));
      const offsetY = m.position === 'aboveBar' ? y - sz - 6 : m.position === 'belowBar' ? y + sz + 6 : y;
      const col = m.color || baseColor;

      ctx.save();
      ctx.fillStyle = toRgba(col, 0.96 * itemOpacity, baseColor);
      ctx.strokeStyle = 'rgba(5,5,5,0.85)';
      ctx.lineWidth = 1;

      if (m.shape === 'arrowUp' || m.shape === 'triangleUp') {
        ctx.beginPath();
        ctx.moveTo(x, offsetY - sz);
        ctx.lineTo(x - sz * 0.8, offsetY + sz * 0.7);
        ctx.lineTo(x + sz * 0.8, offsetY + sz * 0.7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (m.shape === 'arrowDown' || m.shape === 'triangleDown') {
        ctx.beginPath();
        ctx.moveTo(x, offsetY + sz);
        ctx.lineTo(x - sz * 0.8, offsetY - sz * 0.7);
        ctx.lineTo(x + sz * 0.8, offsetY - sz * 0.7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (m.shape === 'square') {
        ctx.fillRect(x - sz * 0.65, offsetY - sz * 0.65, sz * 1.3, sz * 1.3);
        ctx.strokeRect(x - sz * 0.65, offsetY - sz * 0.65, sz * 1.3, sz * 1.3);
      } else if (m.shape === 'diamond') {
        ctx.beginPath();
        ctx.moveTo(x, offsetY - sz);
        ctx.lineTo(x + sz, offsetY);
        ctx.lineTo(x, offsetY + sz);
        ctx.lineTo(x - sz, offsetY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(x, offsetY, sz * 0.65, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      if (showLabels && m.text) {
        ctx.font = '700 9px "JetBrains Mono", monospace';
        const tw = ctx.measureText(m.text).width + 6;
        const labelY = m.position === 'belowBar' ? offsetY + sz + 11 : offsetY - sz - 5;
        ctx.fillStyle = 'rgba(13,13,13,0.9)';
        ctx.fillRect(x - tw / 2, labelY - 10, tw, 12);
        ctx.fillStyle = col;
        ctx.fillText(m.text, x - tw / 2 + 3, labelY - 1);
      }
      ctx.restore();
    }

    // 4) LABELS (BOS, CHoCH, HH/HL/LH/LL, IDM, Liquidity Sweeps, Text annotations)
    if (showLabels) {
      const labels: CustomIndicatorLabelOutput[] = item.result.labels || [];
      for (const lbl of labels) {
        const x = projectX(lbl.time);
        const y = priceToY(lbl.price);
        if (x === null || y === null || x < -40 || x > width + 40 || y < -20 || y > height + 20) continue;

        const text = lbl.text.slice(0, 48);
        const col = lbl.color || baseColor;
        const ly = lbl.position === 'aboveBar' ? y - 10 : lbl.position === 'belowBar' ? y + 18 : y + 4;

        ctx.save();
        ctx.font = '700 9.5px "JetBrains Mono", monospace';
        const tw = ctx.measureText(text).width + 8;
        ctx.fillStyle = toRgba(lbl.bgColor || '#0D0D0D', 0.88 * itemOpacity, '#0D0D0D');
        ctx.strokeStyle = toRgba(col, 0.55 * itemOpacity, col);
        ctx.lineWidth = 0.8;
        const rx = Math.max(2, Math.min(width - tw - 2, x - tw / 2));
        const ry = Math.max(2, Math.min(height - 15, ly - 11));
        ctx.fillRect(rx, ry, tw, 14);
        ctx.strokeRect(rx, ry, tw, 14);
        ctx.fillStyle = toRgba(col, itemOpacity, col);
        ctx.fillText(text, rx + 4, ry + 10.5);
        ctx.restore();
      }
    }
  }
}
