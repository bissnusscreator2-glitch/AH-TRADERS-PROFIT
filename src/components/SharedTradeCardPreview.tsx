import React from 'react';
import { Award, Clock, ShieldCheck, TrendingDown, TrendingUp } from 'lucide-react';
import type { SharedTradeAttachment } from '../types/trading';
import AssetLogo from './AssetLogo';

function calcDurationLabel(openedAt: string, closedAt?: string | null, fallback?: string | null): string {
  if (fallback) return fallback;
  const s = Date.parse(openedAt);
  const e = closedAt ? Date.parse(closedAt) : Date.now();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return '—';
  const sec = Math.floor((e - s) / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  return `${Math.floor(hr / 24)}d ${hr % 24}h`;
}

export default function SharedTradeCardPreview({
  trade,
  authorName,
  authorUid,
  authorAvatarUrl,
}: {
  trade: SharedTradeAttachment;
  authorName?: string;
  authorUid?: string;
  authorAvatarUrl?: string;
}) {
  const isProfit = trade.pnlUsd > 0;
  const isLoss = trade.pnlUsd < 0;
  const dur = calcDurationLabel(trade.openedAt, trade.closedAt, trade.durationLabel);

  return (
    <div
      className={`rounded-xl border p-3.5 space-y-2.5 font-mono text-xs ${
        isLoss
          ? 'border-[#FF4D5A]/55 bg-gradient-to-br from-[#1B0B0E] via-[#0D0B0C] to-[#08080A]'
          : 'border-[#00D68F]/55 bg-gradient-to-br from-[#081C15] via-[#0B0D0C] to-[#08080A]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#302719]/70 pb-2">
        <div className="flex items-center gap-2 min-w-0">
          {authorAvatarUrl ? (
            <img
              src={authorAvatarUrl}
              alt={authorName || 'Trader'}
              className="w-7 h-7 rounded-full object-cover border border-[#D4AF37]/70 shrink-0"
            />
          ) : (
            <div className="w-7 h-7 rounded-full bg-[#D4AF37] text-[#050505] font-bold flex items-center justify-center shrink-0 text-[11px]">
              {(authorName || 'A').slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-[11px] font-bold text-[#F5D76E] truncate">
              {authorName || 'AH TRADER'}
              {trade.showUid !== false && authorUid ? (
                <span className="ml-1.5 text-[10px] text-[#A6A6A6] font-normal">· {authorUid}</span>
              ) : null}
            </div>
            <div className="text-[9px] text-[#A6A6A6] flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-[#D4AF37]" />
              <span>VERIFIED {trade.accountType} TRADE · #{trade.tradeId.slice(-8).toUpperCase()}</span>
            </div>
          </div>
        </div>

        <span
          className={`px-2 py-0.5 rounded border text-[9px] font-bold ${
            trade.isClosed
              ? isLoss
                ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                : 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
              : 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]'
          }`}
        >
          {trade.isClosed ? 'REALIZED P&L' : 'FLOATING P&L'}
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AssetLogo symbol={trade.symbol} size="sm" />
          <div>
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm text-[#F5F5F5]">{trade.symbol}</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                  trade.direction === 'BUY'
                    ? 'bg-[#00D68F]/20 text-[#00D68F]'
                    : 'bg-[#FF4D5A]/20 text-[#FF4D5A]'
                }`}
              >
                {trade.direction} · {trade.lotSize}L
              </span>
            </div>
            <div className="text-[10px] text-[#A6A6A6] mt-0.5 flex items-center gap-2">
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3 h-3" /> {dur}
              </span>
              {trade.closeReason && <span>· {trade.closeReason}</span>}
            </div>
          </div>
        </div>

        <div className="text-right">
          <div
            className={`text-lg font-bold tabular-nums flex items-center justify-end gap-1 ${
              isLoss ? 'text-[#FF4D5A]' : isProfit ? 'text-[#00D68F]' : 'text-[#F5D76E]'
            }`}
          >
            {isLoss ? <TrendingDown className="w-4 h-4" /> : <TrendingUp className="w-4 h-4" />}
            <span>
              {trade.pnlUsd >= 0 ? '+' : '-'}${Math.abs(trade.pnlUsd).toFixed(2)}
            </span>
          </div>
          {typeof trade.pnlPct === 'number' && Number.isFinite(trade.pnlPct) && (
            <div className="text-[10px] text-[#A6A6A6] tabular-nums">
              {trade.pnlPct >= 0 ? '+' : ''}
              {trade.pnlPct.toFixed(2)}% move
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px] pt-1">
        <div className="rounded bg-[#050505]/70 border border-[#302719]/60 px-2 py-1">
          <div className="text-[#A6A6A6]">Entry</div>
          <div className="font-bold text-[#F5D76E] tabular-nums">{trade.entryPrice}</div>
        </div>
        <div className="rounded bg-[#050505]/70 border border-[#302719]/60 px-2 py-1">
          <div className="text-[#A6A6A6]">{trade.isClosed ? 'Exit' : 'Live'}</div>
          <div className="font-bold text-[#F5F5F5] tabular-nums">
            {trade.isClosed ? trade.exitPrice ?? '—' : trade.currentPrice ?? '—'}
          </div>
        </div>
        <div className="rounded bg-[#050505]/70 border border-[#302719]/60 px-2 py-1">
          <div className="text-[#A6A6A6]">SL</div>
          <div className="font-bold text-[#FF4D5A] tabular-nums">{trade.stopLoss ?? 'NONE'}</div>
        </div>
        <div className="rounded bg-[#050505]/70 border border-[#302719]/60 px-2 py-1">
          <div className="text-[#A6A6A6]">TP</div>
          <div className="font-bold text-[#00D68F] tabular-nums">{trade.takeProfit ?? 'NONE'}</div>
        </div>
      </div>
      <div className="flex items-center justify-between text-[9px] text-[#A6A6A6]">
        <span className="inline-flex items-center gap-1">
          <Award className="w-3 h-3 text-[#D4AF37]" /> AH TRADING P&amp;L Receipt
        </span>
        <span>{new Date(trade.closedAt || trade.openedAt).toLocaleString()}</span>
      </div>
    </div>
  );
}
