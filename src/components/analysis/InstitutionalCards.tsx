import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

export type InstitutionalStatus =
  | 'PASSED'
  | 'PASS'
  | 'FAILED'
  | 'FAIL'
  | 'MISS'
  | 'PENDING'
  | 'UNAVAILABLE'
  | 'NOT_APPLICABLE'
  | 'REAL'
  | 'LIVE'
  | 'ESTIMATED'
  | 'STALE'
  | 'CONFIRMED'
  | 'BUY'
  | 'SELL'
  | 'WAIT'
  | 'NO_TRADE'
  | 'ACTIVE'
  | 'HIT'
  | 'ADVISORY'
  | 'MANDATORY';

export function normalizeDecisionTone(raw?: string | null): 'buy' | 'sell' | 'wait' | 'neutral' {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return 'neutral';
  if (s.includes('NO TRADE') || s.includes('NO_TRADE') || s === 'REJECTED' || s === 'UNAVAILABLE') {
    return 'neutral';
  }
  if (s.includes('WAIT') || s.includes('PENDING') || s.includes('FORMING')) {
    return 'wait';
  }
  if (s.includes('BUY') || s === 'LONG' || s === 'BULLISH' || s === 'STRONG BUY') {
    return 'buy';
  }
  if (s.includes('SELL') || s === 'SHORT' || s === 'BEARISH' || s === 'STRONG SELL') {
    return 'sell';
  }
  return 'neutral';
}

export function getDecisionBadgeClass(raw?: string | null): string {
  const tone = normalizeDecisionTone(raw);
  if (tone === 'buy') return 'border-[#00D68F]/55 bg-[#00D68F]/12 text-[#00D68F]';
  if (tone === 'sell') return 'border-[#FF4D5A]/55 bg-[#FF4D5A]/12 text-[#FF4D5A]';
  if (tone === 'wait') return 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]';
  return 'border-[#302719] bg-[#141414] text-[#A6A6A6]';
}

export function getDecisionTextClass(raw?: string | null): string {
  const tone = normalizeDecisionTone(raw);
  if (tone === 'buy') return 'text-[#00D68F]';
  if (tone === 'sell') return 'text-[#FF4D5A]';
  if (tone === 'wait') return 'text-[#F5D76E]';
  return 'text-[#A6A6A6]';
}

export function StatusBadge({
  status,
  label,
}: {
  status: InstitutionalStatus;
  label?: string;
}) {
  const map: Record<InstitutionalStatus, string> = {
    PASSED: 'border-[#00D68F]/45 bg-[#00D68F]/12 text-[#00D68F]',
    PASS: 'border-[#00D68F]/45 bg-[#00D68F]/12 text-[#00D68F]',
    CONFIRMED: 'border-[#00D68F]/45 bg-[#00D68F]/12 text-[#00D68F]',
    BUY: 'border-[#00D68F]/45 bg-[#00D68F]/12 text-[#00D68F]',
    HIT: 'border-[#00D68F]/55 bg-[#00D68F]/15 text-[#00D68F]',
    LIVE: 'border-[#00D68F]/45 bg-[#00D68F]/12 text-[#00D68F]',
    REAL: 'border-[#00D68F]/45 bg-[#00D68F]/12 text-[#00D68F]',
    ACTIVE: 'border-[#38BDF8]/45 bg-[#38BDF8]/12 text-[#38BDF8]',
    FAILED: 'border-[#FF4D5A]/50 bg-[#FF4D5A]/12 text-[#FF4D5A]',
    FAIL: 'border-[#FF4D5A]/50 bg-[#FF4D5A]/12 text-[#FF4D5A]',
    SELL: 'border-[#FF4D5A]/50 bg-[#FF4D5A]/12 text-[#FF4D5A]',
    MANDATORY: 'border-[#FF4D5A]/55 bg-[#FF4D5A]/14 text-[#FF4D5A]',
    MISS: 'border-[#D4AF37]/50 bg-[#D4AF37]/12 text-[#F5D76E]',
    PENDING: 'border-[#D4AF37]/50 bg-[#D4AF37]/12 text-[#F5D76E]',
    WAIT: 'border-[#D4AF37]/50 bg-[#D4AF37]/12 text-[#F5D76E]',
    ESTIMATED: 'border-[#D4AF37]/45 bg-[#D4AF37]/10 text-[#F5D76E]',
    STALE: 'border-[#D4AF37]/45 bg-[#D4AF37]/10 text-[#F5D76E]',
    ADVISORY: 'border-[#D4AF37]/45 bg-[#D4AF37]/10 text-[#F5D76E]',
    UNAVAILABLE: 'border-[#302719] bg-[#141414] text-[#A6A6A6]',
    NOT_APPLICABLE: 'border-[#302719] bg-[#141414] text-[#A6A6A6]',
    NO_TRADE: 'border-[#302719] bg-[#141414] text-[#A6A6A6]',
  };
  const display = label || status.replace(/_/g, ' ');
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold tracking-wider uppercase whitespace-nowrap shrink-0 ${map[status]}`}
    >
      {display}
    </span>
  );
}

export function CollapsibleAnalysisCard({
  title,
  subtitle,
  icon,
  open,
  onToggle,
  rightSlot,
  accentBorder,
  children,
}: {
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  rightSlot?: React.ReactNode;
  accentBorder?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`rounded-xl border bg-[#080808] overflow-hidden transition-colors ${
        accentBorder || 'border-[#302719]'
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        className="w-full px-4 py-3 bg-[#111111] hover:bg-[#161616] border-b border-[#302719]/80 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="shrink-0">{icon}</div>
          <div className="min-w-0">
            <h3 className="font-display text-xs sm:text-sm font-bold tracking-wide text-[#F5D76E] truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-[10px] font-mono text-[#A6A6A6] truncate mt-0.5">{subtitle}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {rightSlot}
          {open ? (
            <ChevronUp className="w-4 h-4 text-[#A6A6A6]" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#A6A6A6]" />
          )}
        </div>
      </button>
      {open && <div className="p-4 space-y-3">{children}</div>}
    </div>
  );
}

export function MetricTile({
  label,
  value,
  subvalue,
  valueClass,
  borderClass,
}: {
  label: string;
  value: React.ReactNode;
  subvalue?: React.ReactNode;
  valueClass?: string;
  borderClass?: string;
}) {
  return (
    <div
      className={`rounded-lg border bg-[#050505] p-2.5 font-mono ${
        borderClass || 'border-[#302719]'
      }`}
    >
      <div className="text-[9px] uppercase tracking-wider text-[#A6A6A6] truncate">{label}</div>
      <div className={`mt-1 text-xs sm:text-sm font-bold tabular-nums break-words ${valueClass || 'text-[#F5F5F5]'}`}>
        {value === null || value === undefined || value === '' ? 'UNAVAILABLE' : value}
      </div>
      {subvalue && <div className="mt-0.5 text-[10px] text-[#A6A6A6] break-words">{subvalue}</div>}
    </div>
  );
}

export function ScoreProgressBar({
  label,
  value,
  max,
  tone = 'gold',
}: {
  label: string;
  value: number | null | undefined;
  max: number;
  tone?: 'bull' | 'bear' | 'gold' | 'neutral';
}) {
  const safeVal = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((safeVal / max) * 100))) : 0;
  const barColor =
    tone === 'bull'
      ? 'bg-[#00D68F]'
      : tone === 'bear'
      ? 'bg-[#FF4D5A]'
      : tone === 'gold'
      ? 'bg-[#D4AF37]'
      : 'bg-[#666666]';
  const textColor =
    tone === 'bull'
      ? 'text-[#00D68F]'
      : tone === 'bear'
      ? 'text-[#FF4D5A]'
      : tone === 'gold'
      ? 'text-[#F5D76E]'
      : 'text-[#A6A6A6]';

  return (
    <div className="space-y-1 font-mono">
      <div className="flex items-center justify-between text-[10px] gap-2">
        <span className="text-[#A6A6A6] truncate">{label}</span>
        <span className={`font-bold tabular-nums shrink-0 ${textColor}`}>
          {typeof value === 'number' && Number.isFinite(value) ? `${value}/${max}` : 'UNAVAILABLE'}
        </span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-[#1A1A1A] overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{ width: `${typeof value === 'number' ? pct : 0}%` }}
        />
      </div>
    </div>
  );
}

export function ConfirmationRow({
  name,
  status,
  value,
  detail,
  timeframe,
  isMandatory,
}: {
  name: string;
  status: InstitutionalStatus;
  value?: string | number | null;
  detail?: string | null;
  timeframe?: string | null;
  isMandatory?: boolean;
}) {
  const rowBorder =
    status === 'PASSED' || status === 'PASS' || status === 'CONFIRMED'
      ? 'border-[#00D68F]/30 bg-[#0B1C16]/35'
      : status === 'FAILED' || status === 'FAIL'
      ? 'border-[#FF4D5A]/45 bg-[#1F0B0D]/45'
      : status === 'PENDING' || status === 'MISS' || status === 'WAIT'
      ? 'border-[#D4AF37]/40 bg-[#1A1710]/55'
      : 'border-[#302719] bg-[#050505]';

  return (
    <div className={`rounded-lg border px-3 py-2 space-y-1 font-mono ${rowBorder}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-[#F5F5F5]">{name}</span>
            {timeframe && (
              <span className="text-[9px] px-1 py-0.2 rounded border border-[#302719] bg-[#0D0D0D] text-[#A6A6A6]">
                {timeframe}
              </span>
            )}
            {isMandatory && <StatusBadge status="MANDATORY" label="MANDATORY" />}
          </div>
          {value !== undefined && value !== null && value !== '' && (
            <div className="text-[10px] text-[#F5D76E] tabular-nums mt-0.5">{value}</div>
          )}
        </div>
        <StatusBadge status={status} />
      </div>
      {detail && <div className="text-[10px] text-[#A6A6A6] font-sans leading-snug">{detail}</div>}
    </div>
  );
}
