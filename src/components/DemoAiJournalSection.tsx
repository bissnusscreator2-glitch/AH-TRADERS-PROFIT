import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Bot,
  Calendar,
  CheckCircle2,
  Clock,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  Share2,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type { MarketInstrument } from '../types/trading';
import type {
  DemoAiJournalEntry,
  DemoJournalCloseReason,
  DemoJournalListResponse,
  DemoJournalOutcome,
  DemoJournalReviewStatus,
  DemoJournalSummary,
} from '../types/demoJournal';
import { apiFetch } from '../lib/api';
import AssetLogo from './AssetLogo';
import TradeShareCardModal, { type ShareableTradeData } from './TradeShareCardModal';

interface DemoAiJournalSectionProps {
  instruments: MarketInstrument[];
}

const EMPTY_SUMMARY: DemoJournalSummary = {
  totalClosedTrades: 0,
  winningTrades: 0,
  losingTrades: 0,
  breakevenTrades: 0,
  totalRealizedPnlUsd: 0,
  pendingReviews: 0,
  completedReviews: 0,
};

function formatPrice(val: number | null | undefined, decimals: number): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'NONE';
  return val.toFixed(decimals);
}

function formatUsd(val: number): string {
  const abs = Math.abs(val).toFixed(2);
  return `${val > 0 ? '+' : val < 0 ? '-' : ''}$${abs}`;
}

function isUnavailableText(text?: string | null): boolean {
  if (!text) return true;
  const trimmed = text.trim().toUpperCase();
  return trimmed === 'DATA UNAVAILABLE' || trimmed.startsWith('DATA UNAVAILABLE —');
}

function ReviewStatusBadge({ status }: { status: DemoJournalReviewStatus }) {
  if (status === 'COMPLETED') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F] text-[10px] font-mono font-semibold whitespace-nowrap">
        <CheckCircle2 className="w-3 h-3" />
        <span>AI REVIEW READY</span>
      </span>
    );
  }
  if (status === 'PENDING') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E] text-[10px] font-mono font-semibold whitespace-nowrap">
        <Loader2 className="w-3 h-3 animate-spin" />
        <span>REVIEW PENDING</span>
      </span>
    );
  }
  if (status === 'DATA_UNAVAILABLE') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#A6A6A6]/40 bg-[#1A1A1A] text-[#A6A6A6] text-[10px] font-mono font-semibold whitespace-nowrap">
        <AlertCircle className="w-3 h-3" />
        <span>DATA UNAVAILABLE</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FBBF24] text-[10px] font-mono font-semibold whitespace-nowrap">
      <ShieldAlert className="w-3 h-3" />
      <span>AI UNAVAILABLE</span>
    </span>
  );
}

function OutcomeBadge({ outcome }: { outcome: DemoJournalOutcome }) {
  if (outcome === 'WIN') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F] text-[10px] font-mono font-semibold">
        <TrendingUp className="w-3 h-3" />
        <span>WIN</span>
      </span>
    );
  }
  if (outcome === 'LOSS') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A] text-[10px] font-mono font-semibold">
        <TrendingDown className="w-3 h-3" />
        <span>LOSS</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E] text-[10px] font-mono font-semibold">
      <span>BREAKEVEN</span>
    </span>
  );
}

function CloseReasonBadge({ reason }: { reason: DemoJournalCloseReason }) {
  const cls =
    reason === 'TP'
      ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
      : reason === 'SL'
      ? 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
      : reason === 'PARTIAL'
      ? 'border-[#38BDF8]/40 bg-[#38BDF8]/10 text-[#7DD3FC]'
      : 'border-[#302719] bg-[#141414] text-[#F5D76E]';
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold ${cls}`}>
      {reason}
    </span>
  );
}

export default function DemoAiJournalSection({ instruments }: DemoAiJournalSectionProps) {
  const instMap = new Map(instruments.map((i) => [i.symbol, i]));

  const [entries, setEntries] = useState<DemoAiJournalEntry[]>([]);
  const [summary, setSummary] = useState<DemoJournalSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [outcome, setOutcome] = useState<DemoJournalOutcome | 'ALL'>('ALL');
  const [closeReason, setCloseReason] = useState<DemoJournalCloseReason | 'ALL'>('ALL');

  const [selectedEntry, setSelectedEntry] = useState<DemoAiJournalEntry | null>(null);
  const [shareTrade, setShareTrade] = useState<ShareableTradeData | null>(null);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [regenError, setRegenError] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const loadJournal = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (search.trim()) params.set('search', search.trim());
        if (dateFrom) params.set('dateFrom', dateFrom);
        if (dateTo) params.set('dateTo', dateTo);
        if (outcome !== 'ALL') params.set('outcome', outcome);
        if (closeReason !== 'ALL') params.set('closeReason', closeReason);
        const qs = params.toString();
        const res = await apiFetch<DemoJournalListResponse>(`/api/demo-journal${qs ? `?${qs}` : ''}`);
        const list = Array.isArray(res.entries) ? res.entries : [];
        setEntries(list);
        setSummary(res.summary ?? EMPTY_SUMMARY);
        setSelectedEntry((prev) => {
          if (!prev) return null;
          return list.find((e) => e.tradeId === prev.tradeId) || prev;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Demo AI Journal.');
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [search, dateFrom, dateTo, outcome, closeReason]
  );

  useEffect(() => {
    void loadJournal();
  }, [loadJournal]);

  useEffect(() => {
    const onTradingUpdated = () => {
      void loadJournal({ silent: true });
    };
    window.addEventListener('ah:trading-updated', onTradingUpdated);
    return () => window.removeEventListener('ah:trading-updated', onTradingUpdated);
  }, [loadJournal]);

  // Poll gently only while any trade has a PENDING AI review so completion updates automatically.
  useEffect(() => {
    const hasPending = summary.pendingReviews > 0 || entries.some((e) => e.aiReview.status === 'PENDING');
    if (!hasPending) {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }
    pollTimerRef.current = window.setTimeout(() => {
      void loadJournal({ silent: true });
    }, 4000);
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [entries, summary.pendingReviews, loadJournal]);

  const handleRegenerateReview = async (tradeId: string) => {
    setRegeneratingId(tradeId);
    setRegenError(null);
    try {
      const res = await apiFetch<{ entry: DemoAiJournalEntry }>(
        `/api/demo-journal/${encodeURIComponent(tradeId)}/regenerate-review`,
        { method: 'POST' }
      );
      if (res.entry) {
        setEntries((prev) => prev.map((item) => (item.tradeId === tradeId ? res.entry : item)));
        setSelectedEntry((prev) => (prev?.tradeId === tradeId ? res.entry : prev));
        void loadJournal({ silent: true });
      }
    } catch (err) {
      setRegenError(err instanceof Error ? err.message : 'Unable to regenerate AI review.');
    } finally {
      setRegeneratingId(null);
    }
  };

  const hasActiveFilters =
    Boolean(search.trim()) ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    outcome !== 'ALL' ||
    closeReason !== 'ALL';

  const clearFilters = () => {
    setSearch('');
    setDateFrom('');
    setDateTo('');
    setOutcome('ALL');
    setCloseReason('ALL');
  };

  return (
    <section className="space-y-4">
      {/* Header */}
      <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#302719] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4 text-[#D4AF37]" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-sm sm:text-base font-bold tracking-wide text-[#F5D76E]">
                  DEMO AI JOURNAL
                </h2>
                <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E] text-[10px] font-mono font-semibold">
                  DEMO ACCOUNT ONLY
                </span>
                <span className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] text-[10px] font-mono">
                  PERMANENT · AUTO-LOGGED
                </span>
              </div>
              <p className="text-[11px] text-[#A6A6A6] mt-0.5">
                Every closed Demo trade (TP, SL, Manual &amp; Partial) is permanently recorded with factual execution metrics and automatic AI review.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-right font-mono">
              <div className="text-[10px] text-[#A6A6A6]">Total Demo Realized P/L</div>
              <div
                className={`text-sm font-bold tabular-nums ${
                  summary.totalRealizedPnlUsd > 0
                    ? 'text-[#00D68F]'
                    : summary.totalRealizedPnlUsd < 0
                    ? 'text-[#FF4D5A]'
                    : 'text-[#F5F5F5]'
                }`}
              >
                {formatUsd(summary.totalRealizedPnlUsd)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadJournal()}
              disabled={loading}
              className="h-8 px-3 rounded border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs font-mono text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-[#302719] bg-[#080808]">
          <div className="p-3.5">
            <div className="text-[11px] text-[#A6A6A6]">Total Closed Demo Trades</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#F5F5F5] tabular-nums">
              {summary.totalClosedTrades}
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6] mt-0.5">
              {summary.completedReviews} reviewed · {summary.pendingReviews} pending
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-[#A6A6A6]">Winning Trades</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#00D68F] tabular-nums">
              {summary.winningTrades}
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6] mt-0.5">
              Outcome: WIN
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-[#A6A6A6]">Losing Trades</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#FF4D5A] tabular-nums">
              {summary.losingTrades}
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6] mt-0.5">
              Outcome: LOSS
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-[#A6A6A6]">Breakeven Trades</div>
            <div className="mt-1 font-mono text-xl font-bold text-[#F5D76E] tabular-nums">
              {summary.breakevenTrades}
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6] mt-0.5">
              Outcome: BREAKEVEN
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="px-4 py-3 border-t border-[#302719] bg-[#0B0B0B] flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#A6A6A6] mr-1">
            <Filter className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Filters</span>
          </div>

          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-[#A6A6A6] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search symbol, Trade ID, setup..."
              className="w-full h-8 pl-8 pr-2.5 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5] placeholder:text-[#666666] focus:outline-none focus:border-[#D4AF37]"
            />
          </div>

          <div className="inline-flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-[#A6A6A6]" />
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="From date"
              className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
            />
            <span className="text-[11px] font-mono text-[#A6A6A6]">to</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="To date"
              className="h-8 px-2 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
            />
          </div>

          <select
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as DemoJournalOutcome | 'ALL')}
            aria-label="Filter by outcome"
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
          >
            <option value="ALL">Outcome: All</option>
            <option value="WIN">WIN</option>
            <option value="LOSS">LOSS</option>
            <option value="BREAKEVEN">BREAKEVEN</option>
          </select>

          <select
            value={closeReason}
            onChange={(e) => setCloseReason(e.target.value as DemoJournalCloseReason | 'ALL')}
            aria-label="Filter by close reason"
            className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] text-xs font-mono text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
          >
            <option value="ALL">Close: All</option>
            <option value="TP">TP Hit</option>
            <option value="SL">SL Hit</option>
            <option value="MANUAL">Manual Close</option>
            <option value="PARTIAL">Partial Close</option>
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        {/* Content */}
        <div className="p-4 border-t border-[#302719]">
          {error && (
            <div className="mb-3 rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 px-3 py-2 text-xs font-mono text-[#FF4D5A]">
              {error}
            </div>
          )}

          {loading && entries.length === 0 ? (
            <div className="py-10 text-center text-xs font-mono text-[#A6A6A6] inline-flex items-center justify-center gap-2 w-full">
              <Loader2 className="w-4 h-4 animate-spin text-[#D4AF37]" />
              <span>Loading Demo AI Journal records...</span>
            </div>
          ) : entries.length === 0 ? (
            <div className="py-10 px-4 text-center border border-dashed border-[#302719] rounded-lg bg-[#080808]">
              <BookOpen className="w-6 h-6 text-[#D4AF37]/60 mx-auto mb-2" />
              <p className="text-sm font-medium text-[#F5F5F5]">
                {hasActiveFilters
                  ? 'No closed Demo journal entries match the selected filters.'
                  : 'No closed Demo trades recorded yet.'}
              </p>
              <p className="text-xs text-[#A6A6A6] mt-1 max-w-md mx-auto">
                {hasActiveFilters
                  ? 'Adjust or clear your search, date range, outcome, or close-reason filters.'
                  : 'Open trades are never journaled. Whenever a Demo Account trade closes via TP, SL, Manual Close, or Partial Close, its full record and AI review appear here automatically.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              {entries.map((entry) => {
                const inst = instMap.get(entry.symbol);
                const decimals = inst?.decimals ?? 4;
                return (
                  <div
                    key={entry.tradeId}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setRegenError(null);
                      setSelectedEntry(entry);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setRegenError(null);
                        setSelectedEntry(entry);
                      }
                    }}
                    className="text-left w-full border border-[#302719] bg-[#080808] hover:border-[#D4AF37] rounded-lg p-3.5 transition-colors cursor-pointer space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <AssetLogo symbol={entry.symbol} instrument={inst} size="sm" />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-bold text-sm text-[#F5F5F5]">
                              {entry.symbol}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
                                entry.direction === 'BUY'
                                  ? 'bg-[#00D68F]/15 text-[#00D68F]'
                                  : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                              }`}
                            >
                              {entry.direction}
                            </span>
                            <CloseReasonBadge reason={entry.closeReason} />
                            <OutcomeBadge outcome={entry.outcome} />
                          </div>
                          <div className="text-[10px] font-mono text-[#A6A6A6] mt-0.5 truncate">
                            {entry.tradeId} · {entry.timeframe} · {entry.setupType}
                          </div>
                        </div>
                      </div>

                      <div className="text-right font-mono shrink-0">
                        <div
                          className={`text-sm font-bold tabular-nums ${
                            entry.realizedPnlUsd > 0
                              ? 'text-[#00D68F]'
                              : entry.realizedPnlUsd < 0
                              ? 'text-[#FF4D5A]'
                              : 'text-[#F5F5F5]'
                          }`}
                        >
                          {formatUsd(entry.realizedPnlUsd)}
                        </div>
                        <div className="text-[10px] text-[#F5D76E] tabular-nums">
                          {entry.actualRR >= 0 ? '+' : ''}
                          {entry.actualRR.toFixed(2)}R
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono border-t border-[#302719]/60 pt-2">
                      <div>
                        <div className="text-[10px] text-[#A6A6A6]">Entry → Exit</div>
                        <div className="text-[#F5F5F5] tabular-nums truncate">
                          {formatPrice(entry.entryPrice, decimals)} → {formatPrice(entry.exitPrice, decimals)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#A6A6A6]">Closed Vol</div>
                        <div className="text-[#F5F5F5] tabular-nums">
                          {entry.closedVolume}
                          {entry.isPartialClose ? ` (rem ${entry.remainingVolumeAfterClose})` : ''}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#A6A6A6]">Duration</div>
                        <div className="text-[#F5F5F5] inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-[#A6A6A6]" />
                          <span>{entry.durationLabel}</span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#A6A6A6]">Closed At</div>
                        <div className="text-[#F5F5F5] tabular-nums truncate">
                          {new Date(entry.exitTimestamp).toLocaleString()}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#302719]/60 pt-2">
                      <ReviewStatusBadge status={entry.aiReview.status} />
                      <span className="text-[11px] text-[#A6A6A6] line-clamp-1 flex-1 min-w-[120px] text-right">
                        {entry.aiReview.whyWonOrLost}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShareTrade({
                            tradeId: entry.tradeId,
                            accountType: 'DEMO',
                            symbol: entry.symbol,
                            direction: entry.direction,
                            entryPrice: entry.entryPrice,
                            exitPrice: entry.exitPrice,
                            stopLoss: entry.stopLoss,
                            takeProfit: entry.takeProfit1,
                            lotSize: entry.lotSize,
                            pnlUsd: entry.realizedPnlUsd,
                            isClosed: true,
                            openedAt: entry.entryTimestamp,
                            closedAt: entry.exitTimestamp,
                            durationLabel: entry.durationLabel,
                            closeReason: entry.closeReason,
                            decimals: inst?.decimals,
                          });
                        }}
                        title="Share Closed Trade P&L Card"
                        className="h-7 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#D4AF37] text-[#F5D76E] hover:text-[#050505] text-[10px] font-mono font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors shrink-0"
                      >
                        <Share2 className="w-3 h-3" />
                        <span>Share P&amp;L</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Trade Journal Detail Modal */}
      {selectedEntry && (() => {
        const inst = instMap.get(selectedEntry.symbol);
        const decimals = inst?.decimals ?? 4;
        const review = selectedEntry.aiReview;
        const isRegen = regeneratingId === selectedEntry.tradeId;
        const reviewItems: Array<{ label: string; value: string }> = [
          { label: 'Why Trade Won / Lost', value: review.whyWonOrLost },
          { label: 'Entry Quality', value: review.entryQuality },
          { label: 'Stop Loss Placement Review', value: review.slPlacementReview },
          { label: 'Take Profit Realism Review', value: review.tpRealismReview },
          { label: 'Market Structure & Liquidity Review', value: review.marketStructureAndLiquidityReview },
          { label: 'Mistakes & Improvements', value: review.mistakesAndImprovements },
          { label: 'Lessons For Future Trades', value: review.lessonsForFutureTrades },
        ];

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
            onClick={() => setSelectedEntry(null)}
          >
            <div
              className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-xl border border-[#302719] bg-[#0B0B0B] shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[#302719] bg-[#0D0D0D]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <AssetLogo symbol={selectedEntry.symbol} instrument={inst} size="sm" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-base font-bold text-[#F5F5F5]">
                        {selectedEntry.symbol}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold ${
                          selectedEntry.direction === 'BUY'
                            ? 'bg-[#00D68F]/15 text-[#00D68F]'
                            : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                        }`}
                      >
                        {selectedEntry.direction}
                      </span>
                      <CloseReasonBadge reason={selectedEntry.closeReason} />
                      <OutcomeBadge outcome={selectedEntry.outcome} />
                      <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E] text-[10px] font-mono font-semibold">
                        DEMO
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-[#A6A6A6] mt-0.5 truncate">
                      Trade ID: {selectedEntry.tradeId} · Position: {selectedEntry.positionId}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right font-mono">
                    <div
                      className={`text-base font-bold tabular-nums ${
                        selectedEntry.realizedPnlUsd > 0
                          ? 'text-[#00D68F]'
                          : selectedEntry.realizedPnlUsd < 0
                          ? 'text-[#FF4D5A]'
                          : 'text-[#F5F5F5]'
                      }`}
                    >
                      {formatUsd(selectedEntry.realizedPnlUsd)}
                    </div>
                    <div className="text-[10px] text-[#F5D76E] tabular-nums">
                      Actual R:R {selectedEntry.actualRR >= 0 ? '+' : ''}
                      {selectedEntry.actualRR.toFixed(2)}R
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const inst = instruments.find((i) => i.symbol === selectedEntry.symbol);
                      setShareTrade({
                        tradeId: selectedEntry.tradeId,
                        accountType: 'DEMO',
                        symbol: selectedEntry.symbol,
                        direction: selectedEntry.direction,
                        entryPrice: selectedEntry.entryPrice,
                        exitPrice: selectedEntry.exitPrice,
                        stopLoss: selectedEntry.stopLoss,
                        takeProfit: selectedEntry.takeProfit1,
                        lotSize: selectedEntry.lotSize,
                        pnlUsd: selectedEntry.realizedPnlUsd,
                        isClosed: true,
                        openedAt: selectedEntry.entryTimestamp,
                        closedAt: selectedEntry.exitTimestamp,
                        durationLabel: selectedEntry.durationLabel,
                        closeReason: selectedEntry.closeReason,
                        decimals: inst?.decimals,
                      });
                    }}
                    title="Share Trade Card"
                    className="h-8 px-2.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#2A2315] text-[#F5D76E] text-xs font-mono font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Share</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedEntry(null)}
                    aria-label="Close journal detail"
                    className="w-8 h-8 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="p-5 space-y-5">
                {/* Complete Recorded Trade Fields */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Entry Price</div>
                    <div className="text-[#F5F5F5] font-semibold mt-0.5 tabular-nums">
                      {formatPrice(selectedEntry.entryPrice, decimals)}
                    </div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Actual Exit Price</div>
                    <div className="text-[#F5F5F5] font-semibold mt-0.5 tabular-nums">
                      {formatPrice(selectedEntry.exitPrice, decimals)}
                    </div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Lot Size / Closed Vol</div>
                    <div className="text-[#F5F5F5] font-semibold mt-0.5 tabular-nums">
                      {selectedEntry.lotSize} / {selectedEntry.closedVolume}
                    </div>
                    {selectedEntry.isPartialClose && (
                      <div className="text-[10px] text-[#7DD3FC] mt-0.5">
                        Remaining: {selectedEntry.remainingVolumeAfterClose}
                      </div>
                    )}
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Duration / Timeframe</div>
                    <div className="text-[#F5F5F5] font-semibold mt-0.5">
                      {selectedEntry.durationLabel} · {selectedEntry.timeframe}
                    </div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Stop Loss</div>
                    <div className="text-[#FF4D5A] font-semibold mt-0.5 tabular-nums">
                      {formatPrice(selectedEntry.stopLoss, decimals)}
                    </div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">TP1 / TP2 / TP3</div>
                    <div className="text-[#00D68F] font-semibold mt-0.5 tabular-nums text-[11px]">
                      {formatPrice(selectedEntry.takeProfit1, decimals)} /{' '}
                      {formatPrice(selectedEntry.takeProfit2, decimals)} /{' '}
                      {formatPrice(selectedEntry.takeProfit3, decimals)}
                    </div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Gross / Commission</div>
                    <div className="text-[#F5F5F5] font-semibold mt-0.5 tabular-nums">
                      {formatUsd(selectedEntry.grossPnlUsd)} / ${selectedEntry.commissionUsd.toFixed(2)}
                    </div>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] p-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Close Detail / Source</div>
                    <div className="text-[#F5F5F5] font-semibold mt-0.5 truncate" title={selectedEntry.closeReasonDetail}>
                      {selectedEntry.closeReasonDetail}
                    </div>
                    <div className="text-[10px] text-[#A6A6A6] mt-0.5">
                      {selectedEntry.source}
                      {selectedEntry.signalTradeCode ? ` · ${selectedEntry.signalTradeCode}` : ''}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-[11px]">
                  <div className="rounded border border-[#302719] bg-[#080808] px-3 py-2">
                    <span className="text-[#A6A6A6]">Entry Timestamp: </span>
                    <span className="text-[#F5F5F5]">{new Date(selectedEntry.entryTimestamp).toLocaleString()}</span>
                  </div>
                  <div className="rounded border border-[#302719] bg-[#080808] px-3 py-2">
                    <span className="text-[#A6A6A6]">Exit Timestamp: </span>
                    <span className="text-[#F5F5F5]">{new Date(selectedEntry.exitTimestamp).toLocaleString()}</span>
                  </div>
                </div>

                {/* Recorded Entry Context */}
                <div className="rounded-lg border border-[#302719] bg-[#080808] p-4 space-y-3">
                  <h3 className="font-display text-xs font-bold uppercase tracking-wider text-[#F5D76E]">
                    Recorded Entry Context &amp; Setup Snapshot
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {[
                      { label: 'Setup Type', value: selectedEntry.setupType },
                      { label: 'Entry Reason', value: selectedEntry.entryReason },
                      { label: 'Market Structure at Entry', value: selectedEntry.marketStructureAtEntry },
                      { label: 'Liquidity Observations', value: selectedEntry.liquidityObservations },
                      { label: 'SMC / ICT Observations', value: selectedEntry.smcIctObservations },
                      { label: 'AI Analysis Used at Entry', value: selectedEntry.aiAnalysisAtEntry },
                    ].map((field) => {
                      const unavail = isUnavailableText(field.value);
                      return (
                        <div key={field.label} className="rounded border border-[#302719]/70 bg-[#0D0D0D] p-2.5">
                          <div className="text-[10px] font-mono text-[#A6A6A6]">{field.label}</div>
                          <div
                            className={`mt-1 leading-relaxed break-words ${
                              unavail ? 'text-[#A6A6A6] font-mono text-[11px]' : 'text-[#F5F5F5]'
                            }`}
                          >
                            {field.value}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Automatic AI Review */}
                <div className="rounded-lg border border-[#D4AF37]/30 bg-[#0D0D0D] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bot className="w-4 h-4 text-[#D4AF37]" />
                      <h3 className="font-display text-xs font-bold uppercase tracking-wider text-[#F5D76E]">
                        Automatic AI Trade Review
                      </h3>
                      <ReviewStatusBadge status={review.status} />
                    </div>
                    <button
                      type="button"
                      disabled={isRegen}
                      onClick={() => void handleRegenerateReview(selectedEntry.tradeId)}
                      className="h-7 px-3 rounded border border-[#D4AF37]/40 bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      {isRegen ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      <span>{review.status === 'COMPLETED' ? 'Re-run AI Review' : 'Retry AI Review'}</span>
                    </button>
                  </div>

                  {regenError && (
                    <div className="rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 px-3 py-2 text-xs font-mono text-[#FF4D5A]">
                      {regenError}
                    </div>
                  )}

                  {review.providerUsed && review.modelUsed && (
                    <div className="text-[10px] font-mono text-[#A6A6A6]">
                      Generated by {review.providerUsed} ({review.modelUsed})
                      {review.generatedAt ? ` · ${new Date(review.generatedAt).toLocaleString()}` : ''}
                    </div>
                  )}

                  {review.errorNote && (
                    <div className="rounded border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 py-2 text-[11px] font-mono text-[#FBBF24]">
                      Provider status: {review.errorNote}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {reviewItems.map((item) => {
                      const unavail = isUnavailableText(item.value);
                      return (
                        <div
                          key={item.label}
                          className={`rounded border border-[#302719] bg-[#080808] p-3 ${
                            item.label === 'Why Trade Won / Lost' ? 'md:col-span-2' : ''
                          }`}
                        >
                          <div className="text-[10px] font-mono text-[#D4AF37]">{item.label}</div>
                          <div
                            className={`mt-1 leading-relaxed break-words ${
                              unavail ? 'text-[#A6A6A6] font-mono text-[11px]' : 'text-[#F5F5F5]'
                            }`}
                          >
                            {item.value}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="text-[10px] font-mono text-[#A6A6A6] flex items-center justify-between border-t border-[#302719] pt-3">
                  <span>DEMO ACCOUNT ONLY · Simulated execution record · Permanent (cannot be deleted)</span>
                  <span>Updated {new Date(selectedEntry.updatedAt).toLocaleString()}</span>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      <TradeShareCardModal trade={shareTrade} onClose={() => setShareTrade(null)} />
    </section>
  );
}
