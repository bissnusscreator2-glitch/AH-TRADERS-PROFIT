import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart2,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Info,
  Layers,
  LineChart,
  RefreshCw,
  Share2,
  Shield,
  ShieldCheck,
  Target,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type { TradeSignal } from '../types/trading';
import { apiFetch } from '../lib/api';
import FeedTelemetryStrip from './FeedTelemetryStrip';
import AssetLogo from './AssetLogo';
import {
  CollapsibleAnalysisCard,
  ConfirmationRow,
  MetricTile,
  ScoreProgressBar,
  StatusBadge,
  getDecisionBadgeClass,
  getDecisionTextClass,
  type InstitutionalStatus,
} from './analysis/InstitutionalCards';

interface SignalCardProps {
  signal: TradeSignal;
  onViewOnChart: (signal: TradeSignal) => void;
  onSaveSignal?: (signal: TradeSignal) => Promise<void> | void;
  onShareSignal?: (signal: TradeSignal) => Promise<void> | void;
  onEvaluateSignal?: (signalId: string) => Promise<void> | void;
  onPaperTrade?: (signal: TradeSignal) => Promise<void> | void;
  onSignalUpdated?: (signal: TradeSignal) => void;
}

type CardKey =
  | 'mainDecision'
  | 'reasonForEntry'
  | 'stopLossLogic'
  | 'tradeInvalidation'
  | 'confluenceEngine'
  | 'multiTimeframe'
  | 'liquiditySmc'
  | 'candlePriceAction'
  | 'orderFlow'
  | 'marketSentiment'
  | 'telemetry'
  | 'preTradeChecklist'
  | 'strategyAnalysis'
  | 'smartTradeManagement';

const ALL_CARD_KEYS: CardKey[] = [
  'mainDecision',
  'reasonForEntry',
  'stopLossLogic',
  'tradeInvalidation',
  'confluenceEngine',
  'multiTimeframe',
  'liquiditySmc',
  'candlePriceAction',
  'orderFlow',
  'marketSentiment',
  'telemetry',
  'preTradeChecklist',
  'strategyAnalysis',
  'smartTradeManagement',
];

function createOpenState(value: boolean): Record<CardKey, boolean> {
  const out = {} as Record<CardKey, boolean>;
  for (const k of ALL_CARD_KEYS) out[k] = value;
  return out;
}

export default function SignalCard({
  signal,
  onViewOnChart,
  onSaveSignal,
  onShareSignal,
  onEvaluateSignal,
  onPaperTrade,
  onSignalUpdated,
}: SignalCardProps) {
  const [localSignal, setLocalSignal] = useState<TradeSignal>(signal);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [togglingTrail, setTogglingTrail] = useState(false);
  const [mgmtError, setMgmtError] = useState('');

  const [cardsOpen, setCardsOpen] = useState<Record<CardKey, boolean>>(() => ({
    ...createOpenState(false),
    mainDecision: true,
    reasonForEntry: true,
    tradeInvalidation: true,
    confluenceEngine: true,
    preTradeChecklist: true,
  }));

  useEffect(() => {
    setLocalSignal(signal);
  }, [signal]);

  const allExpanded = useMemo(() => ALL_CARD_KEYS.every((k) => cardsOpen[k]), [cardsOpen]);
  const toggleAllCards = () => setCardsOpen(createOpenState(!allExpanded));
  const toggleCard = (key: CardKey) => setCardsOpen((prev) => ({ ...prev, [key]: !prev[key] }));

  const sig = localSignal;
  const rep = sig.standardizedDecisionReport;
  const ict = sig.ictReport;
  const usr = sig.universalSignalReport;
  const ms = sig.multiStrategyDecision || rep?.multiStrategyDecision;
  const mgmt = sig.management;

  const isAiErrorStatus = Boolean(
    sig.aiStatus &&
      sig.aiStatus !== 'AI_ANALYSIS_SUCCESSFUL' &&
      sig.aiStatus !== 'INSUFFICIENT_CONFLUENCE'
  );

  // SINGLE CENTRALIZED DIRECTION (always BUY or SELL) + SEPARATED EXECUTION STATUS
  const dominantDir: 'BUY' | 'SELL' =
    sig.dominantDirection ||
    (rep?.dominantDirection === 'SELL' || rep?.finalDecision === 'SELL' || rep?.finalDecision === 'STRONG SELL' || sig.direction === 'SHORT'
      ? 'SELL'
      : 'BUY');

  const executionStatusLabel: string =
    isAiErrorStatus
      ? 'RISK BLOCKED'
      : sig.executionStatus ||
        rep?.executionStatus ||
        (sig.confirmationStatus === 'CONFIRMED BUY' || sig.confirmationStatus === 'CONFIRMED SELL'
          ? 'CONFIRMED'
          : 'PENDING CONFIRMATION');

  const finalDecisionLabel = dominantDir;

  const isConfirmedExecutable =
    !isAiErrorStatus &&
    (sig.direction === 'LONG' || sig.direction === 'SHORT') &&
    sig.status === 'ACTIVE' &&
    executionStatusLabel === 'CONFIRMED' &&
    sig.stopLoss > 0 &&
    sig.tp1 > 0;

  const statusColor =
    sig.status.startsWith('TP') || sig.status === 'CLOSED'
      ? 'text-[#00D68F]'
      : sig.status === 'SL_HIT' || sig.status === 'INVALIDATED'
      ? 'text-[#FF4D5A]'
      : 'text-[#F5D76E]';

  const effectiveSL = mgmt?.effectiveStopLoss ?? sig.stopLoss;
  const slChanged = Math.abs(effectiveSL - sig.stopLoss) > 1e-8;

  const checklistItems = rep?.preTradeChecklistSummary || [];
  const checklistPassed = checklistItems.filter((c) => c.passed).length;
  const checklistTotal = checklistItems.length;

  const mandatoryFailed = rep?.waitDiagnostics?.failedMandatory || [];
  const advisoryWarnings = sig.conflictingFactors || rep?.opposingEvidence || [];

  const handleShare = async () => {
    const summary = `${sig.tradeCode} (v${sig.version}) · ${sig.symbol} ${finalDecisionLabel} (${sig.entryTimeframe || sig.timeframe})\nEntry: ${sig.entry} | Candle Close: ${sig.candleClosingPrice ?? sig.entry} (${sig.entryCandleTime || sig.marketTimestamp})\nSL: ${sig.stopLoss} (${sig.slDistanceText || 'UNAVAILABLE'}) | TP1: ${sig.tp1} | TP2: ${sig.tp2} | TP3: ${sig.tp3}\nR:R 1:${sig.riskReward} | Conf: ${sig.confidenceScore ?? 'UNAVAILABLE'}% | Source: ${sig.dataSource}`;
    try {
      await navigator.clipboard.writeText(summary);
    } catch {
      // Clipboard restricted
    }
    if (onShareSignal) await onShareSignal(sig);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSave = async () => {
    if (!onSaveSignal) return;
    setSaving(true);
    try {
      await onSaveSignal(sig);
    } finally {
      setSaving(false);
    }
  };

  const handleEvaluate = async () => {
    if (!onEvaluateSignal) return;
    setEvaluating(true);
    try {
      await onEvaluateSignal(sig.id);
    } finally {
      setEvaluating(false);
    }
  };

  const handleToggleTrailing = async () => {
    if (sig.direction === 'NO_TRADE') return;
    setTogglingTrail(true);
    setMgmtError('');
    try {
      const nextEnabled = !(mgmt?.trailingStopEnabled ?? false);
      const res = await apiFetch<{ signal?: TradeSignal }>(`/api/signals/${sig.id}/management`, {
        method: 'PATCH',
        body: JSON.stringify({ trailingStopEnabled: nextEnabled }),
      });
      if (res?.signal?.id) {
        setLocalSignal(res.signal);
        onSignalUpdated?.(res.signal);
      }
    } catch (err) {
      setMgmtError(err instanceof Error ? err.message : 'Unable to update trailing stop');
    } finally {
      setTogglingTrail(false);
    }
  };

  // Real TP execution status (never show target as HIT if not reached)
  const tp1Hit = ['TP1_HIT', 'TP2_HIT', 'TP3_HIT'].includes(sig.status);
  const tp2Hit = ['TP2_HIT', 'TP3_HIT'].includes(sig.status);
  const tp3Hit = sig.status === 'TP3_HIT';
  const remainingPct =
    sig.status === 'SL_HIT' || sig.status === 'TP3_HIT' || sig.status === 'CLOSED' || sig.status === 'INVALIDATED'
      ? '0%'
      : sig.direction === 'NO_TRADE'
      ? '0%'
      : '100%';

  const upperSellZone = usr?.upper_sell_zone || null;
  const lowerBuyZone = usr?.lower_buy_zone || null;

  const candleIsConfirmed =
    sig.confirmationStatus === 'CONFIRMED BUY' || sig.confirmationStatus === 'CONFIRMED SELL';
  const candleBadgeStatus: InstitutionalStatus = candleIsConfirmed
    ? 'CONFIRMED'
    : sig.confirmationStatus === 'WAITING FOR CANDLE CLOSE'
    ? 'PENDING'
    : 'UNAVAILABLE';

  const activePosVsNewBlocked =
    sig.status === 'ACTIVE' &&
    (sig.direction === 'LONG' || sig.direction === 'SHORT') &&
    !isConfirmedExecutable;

  const confidenceDisplay =
    typeof sig.confidenceScore === 'number' && Number.isFinite(sig.confidenceScore)
      ? `${sig.confidenceScore}%`
      : typeof rep?.confidenceScore === 'number' && Number.isFinite(rep.confidenceScore)
      ? `${rep.confidenceScore}%`
      : 'UNAVAILABLE';

  const totalConfluence =
    typeof rep?.bullishScore === 'number' && typeof rep?.bearishScore === 'number'
      ? Math.max(rep.bullishScore, rep.bearishScore)
      : null;

  return (
    <div className="border border-[#302719] bg-[#0D0D0D] rounded-xl p-4 sm:p-5 space-y-3">
      {/* Toolbar: Trade metadata + Expand All / Collapse All / Refresh / Timestamp */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#302719]">
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#A6A6A6]">
          <span className="text-[#D4AF37] font-bold">{sig.tradeCode}</span>
          <span>·</span>
          <span>v{sig.version}</span>
          <span>·</span>
          <span>{sig.entryTimeframe || sig.timeframe}</span>
          <span>·</span>
          <span className={`font-bold ${statusColor}`}>{sig.status}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleAllCards}
            className="h-7 px-2.5 rounded-lg border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
          >
            {allExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{allExpanded ? 'Collapse All' : 'Expand All'}</span>
          </button>
          {onEvaluateSignal && sig.direction !== 'NO_TRADE' && (
            <button
              type="button"
              onClick={handleEvaluate}
              disabled={evaluating}
              className="h-7 px-2.5 rounded-lg border border-[#D4AF37]/40 bg-[#111111] hover:border-[#D4AF37] disabled:opacity-45 text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${evaluating ? 'animate-spin' : ''}`} />
              <span>{evaluating ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          )}
          <span className="text-[10px] font-mono text-[#A6A6A6]">
            {new Date(sig.updatedAt || sig.marketTimestamp).toLocaleString()}
          </span>
        </div>
      </div>

      {/* Alerts */}
      {isAiErrorStatus && (
        <div className="rounded-lg border border-[#FF4D5A]/60 bg-[#FF4D5A]/10 p-3 text-xs text-[#F5F5F5] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-[#FF4D5A] shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-mono font-bold text-[#FF4D5A]">{sig.aiStatus} · CAPITAL SAFETY ACTIVE</div>
            <div>{sig.aiErrorDetail || sig.analysisSummary}</div>
          </div>
        </div>
      )}

      {sig.status === 'SL_HIT' && (
        <div className="rounded-lg border border-[#FF4D5A]/55 bg-[#FF4D5A]/10 p-3 text-xs text-[#F5F5F5] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-[#FF4D5A] shrink-0 mt-0.5" />
          <span>
            {sig.slApologyMessage ||
              'STOP LOSS HIT: This trade reached its Stop Loss and is closed.'}
          </span>
        </div>
      )}

      {activePosVsNewBlocked && (
        <div className="rounded-lg border border-[#38BDF8]/45 bg-[#0A1822] px-3 py-2 text-[11px] font-mono text-[#38BDF8] flex items-center justify-between gap-2">
          <span>
            <strong>ACTIVE POSITION:</strong> {sig.direction} ({sig.status}) · <strong>NEW ENTRY DECISION:</strong> {finalDecisionLabel}
          </span>
          <StatusBadge status="PENDING" label="AWAITING CONFIRM" />
        </div>
      )}

      {/* 1. MAIN TRADE DECISION CARD */}
      <CollapsibleAnalysisCard
        title="1. AH AI ANALYSIS — MAIN TRADE DECISION"
        subtitle={`${sig.symbol} · ${sig.timeframe} · Trade ID: ${rep?.tradeId || sig.tradeCode}`}
        icon={<Target className="w-4 h-4 text-[#D4AF37]" />}
        open={cardsOpen.mainDecision}
        onToggle={() => toggleCard('mainDecision')}
        rightSlot={
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`px-2.5 py-1 rounded border text-[11px] font-mono font-bold ${getDecisionBadgeClass(finalDecisionLabel)}`}>
              {finalDecisionLabel}
            </span>
            <span
              className={`px-2 py-1 rounded border text-[10px] font-mono font-bold ${
                executionStatusLabel === 'CONFIRMED'
                  ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                  : executionStatusLabel === 'RISK BLOCKED' || executionStatusLabel === 'INVALID PRICE'
                  ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                  : 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F5D76E]'
              }`}
            >
              {executionStatusLabel}
            </span>
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <AssetLogo symbol={sig.symbol} size="md" />
            <div>
              <div className="font-display text-base font-bold text-[#F5F5F5]">{sig.symbol}</div>
              <div className="font-mono text-[11px] text-[#A6A6A6]">
                Direction: <span className={`font-bold ${getDecisionTextClass(finalDecisionLabel)}`}>{finalDecisionLabel}</span> · Exec: {executionStatusLabel} · State: {sig.status}
              </div>
              {sig.previousDirection && sig.previousDirection !== finalDecisionLabel && (
                <div className="font-mono text-[10px] text-[#F5D76E] mt-0.5">
                  Direction Flipped: {sig.previousDirection} → {finalDecisionLabel}
                  {sig.directionChangeReason ? ` (${sig.directionChangeReason})` : ''}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <div className="px-2.5 py-1 rounded border border-[#302719] bg-[#050505] text-center">
              <div className="text-[9px] text-[#A6A6A6]">CONFIDENCE</div>
              <div className={`font-bold tabular-nums ${getDecisionTextClass(finalDecisionLabel)}`}>{confidenceDisplay}</div>
            </div>
            <div className="px-2.5 py-1 rounded border border-[#00D68F]/35 bg-[#0B1C16]/40 text-center">
              <div className="text-[9px] text-[#A6A6A6]">BULL</div>
              <div className="font-bold text-[#00D68F] tabular-nums">
                {typeof sig.bullishScore === 'number'
                  ? sig.bullishScore
                  : typeof rep?.bullishScore === 'number'
                  ? rep.bullishScore
                  : '—'}
              </div>
            </div>
            <div className="px-2.5 py-1 rounded border border-[#FF4D5A]/35 bg-[#1F0B0D]/40 text-center">
              <div className="text-[9px] text-[#A6A6A6]">BEAR</div>
              <div className="font-bold text-[#FF4D5A] tabular-nums">
                {typeof sig.bearishScore === 'number'
                  ? sig.bearishScore
                  : typeof rep?.bearishScore === 'number'
                  ? rep.bearishScore
                  : '—'}
              </div>
            </div>
            <div className="px-2.5 py-1 rounded border border-[#302719] bg-[#050505] text-center">
              <div className="text-[9px] text-[#A6A6A6]">R:R</div>
              <div className="font-bold text-[#F5D76E] tabular-nums">{rep?.riskReward || (sig.riskReward > 0 ? `1:${sig.riskReward}` : 'UNAVAILABLE')}</div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 font-mono">
          <div className="rounded-lg border border-[#D4AF37]/45 bg-[#14110A] p-3">
            <div className="text-[9px] uppercase text-[#F5D76E]">Entry Price</div>
            <div className="mt-1 text-sm sm:text-base font-bold text-[#F5F5F5] tabular-nums">
              {sig.direction === 'NO_TRADE' ? 'NO ENTRY' : sig.entry}
            </div>
            <div className="text-[10px] text-[#A6A6A6]">{sig.dataSource}</div>
          </div>
          <div className="rounded-lg border border-[#FF4D5A]/45 bg-[#160B0C] p-3">
            <div className="text-[9px] uppercase text-[#FF4D5A]">Stop Loss</div>
            <div className="mt-1 text-sm sm:text-base font-bold text-[#FF4D5A] tabular-nums">
              {sig.direction === 'NO_TRADE' ? '—' : sig.stopLoss}
            </div>
            <div className="text-[10px] text-[#A6A6A6]">
              {sig.slDistanceText || 'UNAVAILABLE'}
              {slChanged ? ` · Eff: ${effectiveSL}` : ''}
            </div>
          </div>
          <div className="rounded-lg border border-[#00D68F]/45 bg-[#0B1C16]/70 p-3">
            <div className="text-[9px] uppercase text-[#00D68F]">Take Profits</div>
            <div className="mt-1 grid grid-cols-3 gap-1 text-[11px] tabular-nums">
              <div>
                <div className="text-[9px] text-[#A6A6A6]">TP1</div>
                <div className="font-bold text-[#00D68F]">{sig.direction === 'NO_TRADE' ? '—' : sig.tp1}</div>
              </div>
              <div>
                <div className="text-[9px] text-[#A6A6A6]">TP2</div>
                <div className="font-bold text-[#00D68F]">{sig.direction === 'NO_TRADE' ? '—' : sig.tp2}</div>
              </div>
              <div>
                <div className="text-[9px] text-[#A6A6A6]">TP3</div>
                <div className="font-bold text-[#00D68F]">{sig.direction === 'NO_TRADE' ? '—' : sig.tp3}</div>
              </div>
            </div>
          </div>
        </div>
      </CollapsibleAnalysisCard>

      {/* 2. REASON FOR ENTRY CARD */}
      <CollapsibleAnalysisCard
        title="2. WHY THIS TRADE?"
        subtitle="Structured confirmation rows — no combined paragraphs"
        icon={<Check className="w-4 h-4 text-[#00D68F]" />}
        open={cardsOpen.reasonForEntry}
        onToggle={() => toggleCard('reasonForEntry')}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <ConfirmationRow
            name="EMA Structure"
            status={rep?.emaAnalysis ? 'PASSED' : 'UNAVAILABLE'}
            detail={rep?.emaAnalysis || 'UNAVAILABLE'}
            timeframe={sig.timeframe}
          />
          <ConfirmationRow
            name="Indicator Confluence"
            status={rep?.indicatorConfluence ? 'PASSED' : 'UNAVAILABLE'}
            detail={rep?.indicatorConfluence || 'UNAVAILABLE'}
          />
          <ConfirmationRow
            name="Candle Confirmation"
            status={candleBadgeStatus}
            value={sig.candleConfirmationType || 'UNAVAILABLE'}
            detail={rep?.candleConfirmationDetail || sig.entryCandleTime || 'UNAVAILABLE'}
            isMandatory
          />
          <ConfirmationRow
            name={`Confluence Score (Min ${rep?.confluenceThreshold ?? 65})`}
            status={
              totalConfluence !== null
                ? totalConfluence >= (rep?.confluenceThreshold ?? 65)
                  ? 'PASSED'
                  : 'PENDING'
                : 'UNAVAILABLE'
            }
            value={totalConfluence !== null ? `${totalConfluence}/100` : 'UNAVAILABLE'}
            detail={`Bull ${rep?.bullishScore ?? '—'} · Bear ${rep?.bearishScore ?? '—'} · State: ${rep?.validationState || finalDecisionLabel}`}
            isMandatory
          />
          {sig.evidence && sig.evidence.length > 0 ? (
            sig.evidence.map((ev, i) => {
              const low = ev.toLowerCase();
              const isUnavailable = low.includes('unavailable') || low.includes('not available') || low.includes('no data');
              const isEstimated =
                low.includes('tick-vol') ||
                low.includes('tick volume') ||
                low.includes('proxy') ||
                low.includes('estimated');
              const isStale = low.includes('stale');
              const evStatus = isUnavailable
                ? 'UNAVAILABLE'
                : isEstimated
                ? 'ESTIMATED'
                : isStale
                ? 'STALE'
                : executionStatusLabel !== 'CONFIRMED'
                ? 'PENDING'
                : 'PASSED';
              return (
                <ConfirmationRow
                  key={i}
                  name={ev.includes(':') ? ev.split(':')[0] : `Evidence #${i + 1}`}
                  status={evStatus}
                  detail={ev.includes(':') ? ev.split(':').slice(1).join(':').trim() : ev}
                />
              );
            })
          ) : (
            <ConfirmationRow name="Supporting Evidence" status="UNAVAILABLE" detail="No evidence rows returned." />
          )}
        </div>
      </CollapsibleAnalysisCard>

      {/* 3. STOP LOSS LOGIC CARD */}
      <CollapsibleAnalysisCard
        title="3. STOP LOSS VALIDATION"
        subtitle="Entry, Swing, ATR Buffer, Distance & Invalidation"
        icon={<ShieldCheck className="w-4 h-4 text-[#FF4D5A]" />}
        open={cardsOpen.stopLossLogic}
        onToggle={() => toggleCard('stopLossLogic')}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Entry Price" value={sig.direction === 'NO_TRADE' ? 'UNAVAILABLE' : sig.entry} />
          <MetricTile label="Final Stop Loss" value={sig.direction === 'NO_TRADE' ? 'UNAVAILABLE' : sig.stopLoss} valueClass="text-[#FF4D5A]" />
          <MetricTile label="Stop Distance" value={sig.slDistanceText || 'UNAVAILABLE'} />
          <MetricTile label="Effective SL" value={effectiveSL} valueClass={slChanged ? 'text-[#00D68F]' : 'text-[#F5F5F5]'} />
        </div>
        <div className="rounded-lg border border-[#302719] bg-[#050505] p-3 text-xs text-[#A6A6A6] leading-relaxed">
          <span className="font-mono font-bold text-[#F5D76E]">Calculation Explanation: </span>
          {sig.reasonForStopLoss || 'UNAVAILABLE'}
        </div>
      </CollapsibleAnalysisCard>

      {/* 4. TRADE INVALIDATION CARD */}
      <CollapsibleAnalysisCard
        title="4. TRADE INVALIDATION & ENTRY GATES"
        subtitle={
          rep?.invalidationState === 'TRIGGERED'
            ? 'Setup invalidated — active invalidation trigger hit'
            : rep?.invalidationState === 'EXPIRED'
            ? 'Setup expired'
            : 'Invalidation trigger CLEAR — separated from pending entry gates'
        }
        icon={<AlertTriangle className={`w-4 h-4 ${rep?.invalidationState === 'TRIGGERED' ? 'text-[#FF4D5A]' : 'text-[#D4AF37]'}`} />}
        open={cardsOpen.tradeInvalidation}
        onToggle={() => toggleCard('tradeInvalidation')}
        accentBorder={rep?.invalidationState === 'TRIGGERED' ? 'border-[#FF4D5A]/50' : 'border-[#302719]'}
        rightSlot={
          rep?.invalidationState === 'TRIGGERED' ? (
            <StatusBadge status="FAILED" label="INVALIDATED" />
          ) : rep?.invalidationState === 'EXPIRED' ? (
            <StatusBadge status="PENDING" label="EXPIRED" />
          ) : rep?.validationState === 'ENTRY_PENDING' ? (
            <StatusBadge status="PENDING" label="ENTRY PENDING" />
          ) : rep?.validationState === 'CONFLUENCE_BELOW_THRESHOLD' ? (
            <StatusBadge status="PENDING" label={`SCORE < ${rep?.confluenceThreshold ?? 65}`} />
          ) : (
            <StatusBadge status="PASSED" label="CLEAR" />
          )
        }
      >
        <ConfirmationRow
          name="Primary Invalidation Trigger"
          status={
            rep?.invalidationState === 'TRIGGERED'
              ? 'FAILED'
              : rep?.invalidationState === 'EXPIRED'
              ? 'PENDING'
              : 'PASSED'
          }
          value={
            rep?.invalidationState === 'TRIGGERED'
              ? 'TRIGGERED'
              : rep?.invalidationState === 'EXPIRED'
              ? 'EXPIRED'
              : 'NOT TRIGGERED'
          }
          detail={
            rep?.invalidationState === 'TRIGGERED' && rep?.invalidationEvent
              ? rep.invalidationEvent
              : sig.invalidationCondition || 'No invalidation condition breached'
          }
        />
        {rep?.validationState && (
          <ConfirmationRow
            name="Validation State"
            status={rep.validationState === 'ENTRY_CONFIRMED' ? 'PASSED' : rep.validationState === 'SETUP_INVALIDATED' ? 'FAILED' : 'PENDING'}
            value={rep.validationState.replace(/_/g, ' ')}
            detail={
              rep.validationState === 'ENTRY_PENDING'
                ? 'Entry confirmation candle is still pending — invalidation has NOT fired.'
                : rep.validationState === 'CONFLUENCE_BELOW_THRESHOLD'
                ? `Confluence score ${totalConfluence ?? '—'}/100 is below configured threshold ${rep.confluenceThreshold ?? 65}.`
                : rep.validationState === 'SETUP_INVALIDATED'
                ? rep.invalidationEvent || 'Setup invalidated by market structure or risk gate.'
                : rep.validationState === 'SETUP_EXPIRED'
                ? 'Setup window expired.'
                : 'Entry confirmation and risk checks passed.'
            }
          />
        )}
        {Array.from(new Set(mandatoryFailed)).length > 0 && (
          <div className="space-y-1.5">
            {Array.from(new Set(mandatoryFailed)).map((m, i) => (
              <ConfirmationRow
                key={i}
                name={m.toLowerCase().includes('pending') || m.toLowerCase().includes('awaiting') ? 'Pending Entry Gate' : m.toLowerCase().includes('threshold') ? 'Confluence Threshold' : 'Blocking Condition'}
                status={m.toLowerCase().includes('pending') || m.toLowerCase().includes('awaiting') || m.toLowerCase().includes('threshold') ? 'PENDING' : 'FAILED'}
                detail={m}
                isMandatory
              />
            ))}
          </div>
        )}
        {checklistItems.filter((c) => !c.passed).length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-[#302719]">
            <div className="text-[10px] font-mono font-bold text-[#F5D76E]">PRE-TRADE CHECKLIST MISSING CONDITIONS:</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
              {checklistItems
                .filter((c) => !c.passed && !mandatoryFailed.some((m) => m.toLowerCase().includes(c.label.toLowerCase())))
                .map((c, idx) => (
                  <ConfirmationRow key={idx} name={c.label} status="MISS" detail={c.detail} />
                ))}
            </div>
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 5. CONFLUENCE ENGINE CARD */}
      <CollapsibleAnalysisCard
        title="5. INSTITUTIONAL CONFLUENCE"
        subtitle={rep?.selectedStrategy || sig.selectedMethodology || 'UNAVAILABLE'}
        icon={<Layers className="w-4 h-4 text-[#D4AF37]" />}
        open={cardsOpen.confluenceEngine}
        onToggle={() => toggleCard('confluenceEngine')}
        rightSlot={
          <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${getDecisionBadgeClass(finalDecisionLabel)}`}>
            {finalDecisionLabel}
          </span>
        }
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Bullish Score" value={typeof rep?.bullishScore === 'number' ? `${rep.bullishScore}/100` : 'UNAVAILABLE'} valueClass="text-[#00D68F]" />
          <MetricTile label="Bearish Score" value={typeof rep?.bearishScore === 'number' ? `${rep.bearishScore}/100` : 'UNAVAILABLE'} valueClass="text-[#FF4D5A]" />
          <MetricTile label={`Total / Min ${rep?.confluenceThreshold ?? 65}`} value={totalConfluence !== null ? `${totalConfluence}/100` : 'UNAVAILABLE'} />
          <MetricTile label="Engine Decision" value={finalDecisionLabel} valueClass={getDecisionTextClass(finalDecisionLabel)} />
        </div>
        {totalConfluence !== null && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-[#302719] bg-[#050505] p-3">
            <ScoreProgressBar label="Bullish Score" value={rep?.bullishScore} max={100} tone="bull" />
            <ScoreProgressBar label="Bearish Score" value={rep?.bearishScore} max={100} tone="bear" />
          </div>
        )}
        {rep?.moduleScoreBreakdown && rep.moduleScoreBreakdown.length > 0 && (
          <div className="rounded-lg border border-[#302719] bg-[#050505] p-3 space-y-2">
            <div className="flex items-center justify-between text-[10px] font-mono font-bold text-[#F5D76E]">
              <span>8-MODULE WEIGHTED SCORE BREAKDOWN</span>
              <span className="text-[#A6A6A6]">
                SUM: {rep.moduleScoreBreakdown.reduce((s, m) => s + m.score, 0)}/100 (NO ARTIFICIAL BOOST)
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {rep.moduleScoreBreakdown.map((m) => (
                <div key={m.module} className="rounded border border-[#302719]/80 bg-[#0D0D0D] px-2.5 py-1.5 text-[11px]">
                  <div className="flex items-center justify-between font-mono">
                    <span className="text-[#F5F5F5] font-semibold">{m.label}</span>
                    <span className={m.status === 'STRONG' ? 'text-[#00D68F]' : m.status === 'PARTIAL' ? 'text-[#F5D76E]' : m.status === 'UNAVAILABLE' ? 'text-[#888888]' : 'text-[#FF4D5A]'}>
                      {m.score}/{m.maxScore} · {m.status}
                    </span>
                  </div>
                  <div className="text-[10px] text-[#A6A6A6] mt-0.5 truncate">{m.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
        {(mandatoryFailed.length > 0 || advisoryWarnings.length > 0) && (
          <div className="space-y-1.5 pt-2 border-t border-[#302719]">
            <div className="text-[10px] font-mono font-bold text-[#F5D76E]">CONFLICTS DETECTED:</div>
            {mandatoryFailed.map((cf, i) => (
              <div key={`m-${i}`} className="flex items-center justify-between gap-2 rounded border border-[#FF4D5A]/45 bg-[#1F0B0D]/40 px-2.5 py-1.5 text-[11px] text-[#F5F5F5]">
                <span>{cf}</span>
                <StatusBadge status="MANDATORY" label="MANDATORY FAIL" />
              </div>
            ))}
            {advisoryWarnings
              .filter((w) => !mandatoryFailed.includes(w))
              .map((cf, i) => (
                <div key={`a-${i}`} className="flex items-center justify-between gap-2 rounded border border-[#D4AF37]/35 bg-[#1A1710]/45 px-2.5 py-1.5 text-[11px] text-[#A6A6A6]">
                  <span>{cf}</span>
                  <StatusBadge status="ADVISORY" label="ADVISORY" />
                </div>
              ))}
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 6. MULTI-TIMEFRAME ANALYSIS CARD */}
      <CollapsibleAnalysisCard
        title="6. MULTI-TIMEFRAME ANALYSIS (1m – 1W)"
        subtitle={sig.higherTimeframeBias || 'UNAVAILABLE'}
        icon={<TrendingUp className="w-4 h-4 text-[#38BDF8]" />}
        open={cardsOpen.multiTimeframe}
        onToggle={() => toggleCard('multiTimeframe')}
      >
        {rep?.mtfEightTimeframeSummary && rep.mtfEightTimeframeSummary.length > 0 ? (
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 font-mono">
            {rep.mtfEightTimeframeSummary.map((tfItem) => {
              const head = (tfItem.bias || 'N/A').split(' ')[0].toUpperCase();
              const cls =
                head === 'BULLISH'
                  ? 'border-[#00D68F]/45 bg-[#0B1C16] text-[#00D68F]'
                  : head === 'BEARISH'
                  ? 'border-[#FF4D5A]/45 bg-[#1F0B0D] text-[#FF4D5A]'
                  : 'border-[#302719] bg-[#050505] text-[#A6A6A6]';
              return (
                <div key={tfItem.timeframe} className={`rounded-lg border p-2 text-center ${cls}`}>
                  <div className="text-[9px] text-[#A6A6A6]">{tfItem.timeframe}</div>
                  <div className="font-bold text-[11px] mt-0.5 truncate">{head}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-xs font-mono text-[#A6A6A6]">UNAVAILABLE</div>
        )}
      </CollapsibleAnalysisCard>

      {/* 7. LIQUIDITY AND SMC CARD */}
      <CollapsibleAnalysisCard
        title="7. LIQUIDITY & SMART MONEY CONCEPTS"
        subtitle="BSL / SSL / Order Blocks / Breaker / Mitigation / FVG / IFVG"
        icon={<Compass className="w-4 h-4 text-[#D4AF37]" />}
        open={cardsOpen.liquiditySmc}
        onToggle={() => toggleCard('liquiditySmc')}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
          <div className="p-3 rounded-lg bg-[#050505] border border-[#302719] space-y-1">
            <div className="text-[10px] font-bold text-[#F5D76E]">LIQUIDITY (BSL / SSL / SWEEP)</div>
            <div className="text-[#F5F5F5] text-[11px]">{rep?.liquidity || ict?.liquidityTarget || 'UNAVAILABLE'}</div>
          </div>
          <div className="p-3 rounded-lg bg-[#050505] border border-[#302719] space-y-1">
            <div className="text-[10px] font-bold text-[#F5D76E]">SMART MONEY CONCEPTS</div>
            <div className="text-[#F5F5F5] text-[11px]">{rep?.smartMoneyAnalysis || ict?.relevantOrderBlock || 'UNAVAILABLE'}</div>
            {(sig.breakerBlocks?.length || 0) > 0 && (
              <div className="text-[10px] text-[#A6A6A6]">Breaker: {sig.breakerBlocks?.join(' · ')}</div>
            )}
            {(sig.mitigationBlocks?.length || 0) > 0 && (
              <div className="text-[10px] text-[#A6A6A6]">Mitigation: {sig.mitigationBlocks?.join(' · ')}</div>
            )}
            {(sig.ifvgZones?.length || 0) > 0 && (
              <div className="text-[10px] text-[#A6A6A6]">IFVG: {sig.ifvgZones?.join(' · ')}</div>
            )}
          </div>
        </div>
        {rep?.smcBlocksAudit && rep.smcBlocksAudit.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-2 border-t border-[#302719]">
            {rep.smcBlocksAudit.map((blk) => (
              <div key={blk.id} className="rounded-lg border border-[#302719] bg-[#050505] p-2.5 font-mono text-[10px] space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className={blk.bias === 'BULLISH' ? 'text-[#00D68F] font-bold truncate' : 'text-[#FF4D5A] font-bold truncate'}>
                    {blk.label} ({blk.timeframe})
                  </span>
                  <StatusBadge status={blk.mitigationStatus === 'UNMITIGATED' ? 'PENDING' : blk.mitigationStatus === 'MITIGATED' ? 'PASSED' : 'FAILED'} label={blk.mitigationStatus} />
                </div>
                <div className="text-[#F5F5F5] tabular-nums">{blk.low}–{blk.high} · 50% MT {blk.midpoint}</div>
              </div>
            ))}
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 8. CANDLE AND PRICE ACTION CARD */}
      <CollapsibleAnalysisCard
        title="8. CANDLE & PRICE ACTION"
        subtitle={sig.candleConfirmationType || 'UNAVAILABLE'}
        icon={<Activity className="w-4 h-4 text-[#00D68F]" />}
        open={cardsOpen.candlePriceAction}
        onToggle={() => toggleCard('candlePriceAction')}
        rightSlot={<StatusBadge status={candleBadgeStatus} label={candleIsConfirmed ? 'CONFIRMED' : sig.confirmationStatus === 'WAITING FOR CANDLE CLOSE' ? 'PENDING' : 'UNAVAILABLE'} />}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Candle Timestamp" value={sig.entryCandleTime || 'UNAVAILABLE'} />
          <MetricTile label="Closing Price" value={sig.candleClosingPrice ?? 'UNAVAILABLE'} valueClass="text-[#F5D76E]" />
          <MetricTile label="Confirmation Status" value={sig.confirmationStatus || 'UNAVAILABLE'} valueClass={candleIsConfirmed ? 'text-[#00D68F]' : 'text-[#F5D76E]'} />
          <MetricTile label="Price Action" value={rep?.priceAction || 'UNAVAILABLE'} />
        </div>
      </CollapsibleAnalysisCard>

      {/* 9. ORDER FLOW AND MARKET DATA CARD */}
      <CollapsibleAnalysisCard
        title="9. ORDER FLOW & MARKET DATA"
        subtitle={`Verdict: ${rep?.marketDataVerdict || 'UNAVAILABLE'}`}
        icon={<BarChart2 className="w-4 h-4 text-[#38BDF8]" />}
        open={cardsOpen.orderFlow}
        onToggle={() => toggleCard('orderFlow')}
      >
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <MetricTile label="Market Data Verdict" value={rep?.marketDataVerdict || 'UNAVAILABLE'} valueClass={getDecisionTextClass(rep?.marketDataVerdict)} />
          <MetricTile label="Data Confidence" value={typeof rep?.marketDataConfidencePct === 'number' ? `${rep.marketDataConfidencePct}%` : 'UNAVAILABLE'} />
          <MetricTile label="Last Updated" value={rep?.marketDataLastUpdate ? new Date(rep.marketDataLastUpdate).toLocaleTimeString() : 'UNAVAILABLE'} />
        </div>
        <div className="rounded-lg border border-[#302719] bg-[#050505] p-3 text-[11px] font-mono text-[#A6A6A6] space-y-1">
          <div className="text-[#F5F5F5]">{rep?.heatmapOrderFlow || rep?.orderFlow || 'UNAVAILABLE'}</div>
        </div>
        {sig.marketIntelReport && (
          <div className="mt-3 space-y-2.5 border-t border-[#302719] pt-3 text-[11px]">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#F5D76E]">
              A–F Institutional Data Transparency Report
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <div className="rounded-lg border border-[#302719] bg-[#070A10] p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#F5F5F5]">A. LIQUIDITY HEATMAP</span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono border border-[#302719] text-[#F5D76E]">
                    {sig.marketIntelReport.liquidityHeatmap.available ? sig.marketIntelReport.liquidityHeatmap.dataQuality : 'NOT AVAILABLE'}
                  </span>
                </div>
                <div className="text-[#A6A6A6]">{sig.marketIntelReport.liquidityHeatmap.summary}</div>
                <div className="text-[10px] text-[#7A8494]">
                  Source: {sig.marketIntelReport.liquidityHeatmap.source} · AI Sent: {sig.marketIntelReport.liquidityHeatmap.sentToAi ? 'YES' : 'NO'} · Used: {sig.marketIntelReport.liquidityHeatmap.usedInReasoning ? 'YES' : 'NO'}
                </div>
              </div>
              <div className="rounded-lg border border-[#302719] bg-[#070A10] p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#F5F5F5]">B. FOOTPRINT ({sig.marketIntelReport.footprint.tradeDataKind})</span>
                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono border ${
                    sig.marketIntelReport.footprint.dataQuality === 'LIVE_REAL'
                      ? 'border-emerald-500/40 text-emerald-300'
                      : sig.marketIntelReport.footprint.dataQuality === 'ESTIMATED_PROXY'
                        ? 'border-amber-500/40 text-amber-300'
                        : 'border-slate-700 text-slate-400'
                  }`}>
                    {sig.marketIntelReport.footprint.available ? sig.marketIntelReport.footprint.dataQuality : 'NOT AVAILABLE'}
                  </span>
                </div>
                {sig.marketIntelReport.footprint.available ? (
                  <>
                    <div className="text-[#D4DCE8] font-mono text-[10px]">
                      Δ={sig.marketIntelReport.footprint.latestDelta} · CVD={sig.marketIntelReport.footprint.cumulativeDelta} · POC={sig.marketIntelReport.footprint.pocPrice} · VAH={sig.marketIntelReport.footprint.valueAreaHigh} · VAL={sig.marketIntelReport.footprint.valueAreaLow}
                    </div>
                    <div className="text-[#A6A6A6] text-[10px]">
                      BuyImb={sig.marketIntelReport.footprint.buyImbalanceCount} / SellImb={sig.marketIntelReport.footprint.sellImbalanceCount} · Abs={sig.marketIntelReport.footprint.absorption} · Bias={sig.marketIntelReport.footprint.entryEvidenceBias}
                    </div>
                    <div className="text-amber-300/85 text-[10px]">{sig.marketIntelReport.footprint.disclosure}</div>
                  </>
                ) : (
                  <div className="text-[#A6A6A6]">NOT AVAILABLE</div>
                )}
              </div>
              <div className="rounded-lg border border-[#302719] bg-[#070A10] p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#F5F5F5]">C. ORDER FLOW</span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono border border-[#302719] text-[#38BDF8]">
                    {sig.marketIntelReport.orderFlow.available ? sig.marketIntelReport.orderFlow.dataQuality : 'NOT AVAILABLE'}
                  </span>
                </div>
                <div className="text-[#A6A6A6]">{sig.marketIntelReport.orderFlow.summary}</div>
                <div className="text-[10px] text-[#7A8494]">
                  Source: {sig.marketIntelReport.orderFlow.source} · AI Sent: {sig.marketIntelReport.orderFlow.sentToAi ? 'YES' : 'NO'}
                </div>
              </div>
              <div className="rounded-lg border border-[#302719] bg-[#070A10] p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#F5F5F5]">D. MARKET SENTIMENT</span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono border border-[#302719] text-[#F5D76E]">
                    {sig.marketIntelReport.sentiment.available ? sig.marketIntelReport.sentiment.dataQuality : 'NOT AVAILABLE'}
                  </span>
                </div>
                <div className="text-[#A6A6A6]">{sig.marketIntelReport.sentiment.summary}</div>
              </div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#070A10] p-2.5 space-y-1">
              <div className="font-bold text-[#F5F5F5]">E. DATA SOURCE & FRESHNESS</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[10px] font-mono text-[#A6A6A6]">
                {sig.marketIntelReport.dataSourcesAndFreshness.map((d, i) => (
                  <div key={i}>
                    • <span className="text-[#F5F5F5]">{d.module}</span>: {d.quality} ({d.ageSec !== null ? `${d.ageSec}s` : 'N/A'})
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-lg border border-[#302719] bg-[#070A10] p-2.5 space-y-1">
              <div className="font-bold text-[#F5F5F5]">F. AI EVIDENCE UTILIZATION</div>
              <div className="text-[10px] text-[#A6A6A6]">
                Sent to AI: <strong className="text-emerald-300">{sig.marketIntelReport.aiEvidenceUtilization.packageSentToAi ? 'YES' : 'NO'}</strong> · Missing: {sig.marketIntelReport.aiEvidenceUtilization.missingDataFields.join(', ') || 'None'}
              </div>
              <div className="text-[10px] text-amber-200/85">{sig.marketIntelReport.aiEvidenceUtilization.honestyNote}</div>
            </div>
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 10. MARKET SENTIMENT CARD */}
      <CollapsibleAnalysisCard
        title="10. MARKET SENTIMENT"
        subtitle={rep?.sentiment || 'UNAVAILABLE'}
        icon={<Info className="w-4 h-4 text-[#F5D76E]" />}
        open={cardsOpen.marketSentiment}
        onToggle={() => toggleCard('marketSentiment')}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <MetricTile label="Sentiment Bias" value={rep?.sentiment || 'UNAVAILABLE'} valueClass={getDecisionTextClass(rep?.sentiment)} />
          <MetricTile label="Fundamental / News Risk" value={rep?.fundamentalBias || 'UNAVAILABLE'} />
        </div>
      </CollapsibleAnalysisCard>

      {/* 11. INSTITUTIONAL TELEMETRY CARD */}
      <CollapsibleAnalysisCard
        title="11. INSTITUTIONAL TELEMETRY"
        subtitle={rep?.marketSession || 'UNAVAILABLE'}
        icon={<Activity className="w-4 h-4 text-[#00D68F]" />}
        open={cardsOpen.telemetry}
        onToggle={() => toggleCard('telemetry')}
      >
        <div className="rounded-lg border border-[#302719] bg-[#050505] p-3 text-[11px] font-mono text-[#F5F5F5]">
          {rep?.institutionalTelemetrySummary || 'UNAVAILABLE'}
        </div>
        {sig.feedTelemetry && sig.feedTelemetry.length > 0 && (
          <FeedTelemetryStrip feeds={sig.feedTelemetry} compact />
        )}
      </CollapsibleAnalysisCard>

      {/* 12. PRE-TRADE CHECKLIST CARD */}
      <CollapsibleAnalysisCard
        title="12. PRE-TRADE CHECKLIST"
        subtitle="Real centralized checklist score"
        icon={<Check className="w-4 h-4 text-[#00D68F]" />}
        open={cardsOpen.preTradeChecklist}
        onToggle={() => toggleCard('preTradeChecklist')}
        rightSlot={
          <span className="px-2 py-0.5 rounded border border-[#302719] bg-[#050505] font-mono text-[10px] font-bold text-[#F5D76E]">
            {checklistTotal > 0 ? `${checklistPassed}/${checklistTotal}` : 'UNAVAILABLE'}
          </span>
        }
      >
        {checklistItems.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {checklistItems.map((item, idx) => (
              <ConfirmationRow
                key={idx}
                name={item.label}
                status={item.passed ? 'PASS' : 'FAIL'}
                detail={item.detail}
              />
            ))}
          </div>
        ) : (
          <div className="text-xs font-mono text-[#A6A6A6]">Checklist data UNAVAILABLE.</div>
        )}
      </CollapsibleAnalysisCard>

      {/* 13. STRATEGY ANALYSIS CARD */}
      <CollapsibleAnalysisCard
        title="13. STRATEGY ANALYSIS"
        subtitle={rep?.selectedStrategy || sig.selectedMethodology || 'UNAVAILABLE'}
        icon={<Compass className="w-4 h-4 text-[#D4AF37]" />}
        open={cardsOpen.strategyAnalysis}
        onToggle={() => toggleCard('strategyAnalysis')}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Selected Strategy" value={rep?.selectedStrategy || sig.selectedMethodology || 'UNAVAILABLE'} />
          <MetricTile label="Final Decision" value={finalDecisionLabel} valueClass={getDecisionTextClass(finalDecisionLabel)} />
          <MetricTile label="Bullish Score" value={ms ? `${ms.buyScore}/100` : rep?.bullishScore ?? 'UNAVAILABLE'} valueClass="text-[#00D68F]" />
          <MetricTile label="Bearish Score" value={ms ? `${ms.sellScore}/100` : rep?.bearishScore ?? 'UNAVAILABLE'} valueClass="text-[#FF4D5A]" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="rounded-lg border border-[#FF4D5A]/40 bg-[#160B0C]/60 p-3 font-mono text-xs space-y-1">
            <div className="text-[10px] font-bold text-[#FF4D5A]">UPPER SELL ZONE ({upperSellZone?.state || 'UNAVAILABLE'})</div>
            {upperSellZone ? (
              <div className="text-[#F5F5F5] tabular-nums">
                {upperSellZone.zoneLow}–{upperSellZone.zoneHigh} · SL {upperSellZone.stopLoss} · TP1 {upperSellZone.tp1} · 1:{upperSellZone.riskReward}
              </div>
            ) : (
              <div className="text-[#A6A6A6]">UNAVAILABLE</div>
            )}
          </div>
          <div className="rounded-lg border border-[#00D68F]/40 bg-[#0B1C16]/60 p-3 font-mono text-xs space-y-1">
            <div className="text-[10px] font-bold text-[#00D68F]">LOWER BUY ZONE ({lowerBuyZone?.state || 'UNAVAILABLE'})</div>
            {lowerBuyZone ? (
              <div className="text-[#F5F5F5] tabular-nums">
                {lowerBuyZone.zoneLow}–{lowerBuyZone.zoneHigh} · SL {lowerBuyZone.stopLoss} · TP1 {lowerBuyZone.tp1} · 1:{lowerBuyZone.riskReward}
              </div>
            ) : (
              <div className="text-[#A6A6A6]">UNAVAILABLE</div>
            )}
          </div>
        </div>
      </CollapsibleAnalysisCard>

      {/* 14. SMART TRADE MANAGEMENT CARD */}
      <CollapsibleAnalysisCard
        title="14. SMART TRADE MANAGEMENT"
        subtitle={`Remaining: ${remainingPct} · Status: ${sig.status}`}
        icon={<Shield className="w-4 h-4 text-[#D4AF37]" />}
        open={cardsOpen.smartTradeManagement}
        onToggle={() => toggleCard('smartTradeManagement')}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Initial SL" value={sig.direction === 'NO_TRADE' ? 'UNAVAILABLE' : sig.stopLoss} valueClass="text-[#FF4D5A]" />
          <MetricTile label="TP1 (SL→BE)" value={sig.direction === 'NO_TRADE' ? '—' : sig.tp1} subvalue={tp1Hit ? 'HIT' : 'NOT HIT'} valueClass={tp1Hit ? 'text-[#00D68F]' : 'text-[#F5F5F5]'} />
          <MetricTile label="TP2 (SL→TP1)" value={sig.direction === 'NO_TRADE' ? '—' : sig.tp2} subvalue={tp2Hit ? 'HIT' : 'NOT HIT'} valueClass={tp2Hit ? 'text-[#00D68F]' : 'text-[#F5F5F5]'} />
          <MetricTile label="TP3 (Final / Trail)" value={sig.direction === 'NO_TRADE' ? '—' : sig.tp3} subvalue={tp3Hit ? 'HIT' : 'NOT HIT'} valueClass={tp3Hit ? 'text-[#00D68F]' : 'text-[#F5F5F5]'} />
          <MetricTile label="Break-Even Active" value={mgmt?.breakEvenActive ? `YES @ ${effectiveSL}` : 'NO'} />
          <MetricTile label="Trailing Stop" value={mgmt?.trailingStopEnabled ? 'ON' : 'OFF'} />
          <MetricTile label="Remaining Position" value={remainingPct} />
          <MetricTile label="Realized P/L" value={sig.status === 'SL_HIT' ? 'CLOSED — SL HIT' : tp3Hit ? 'TP3 HIT / CLOSED' : tp2Hit ? 'TP2 HIT (SL→TP1)' : tp1Hit ? 'TP1 HIT (SL→BE)' : 'PENDING'} />
        </div>

        {sig.direction !== 'NO_TRADE' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#302719] font-mono text-xs">
            <span className="text-[11px] text-[#A6A6A6]">{mgmt?.partialProfitPlan || 'UNAVAILABLE'}</span>
            <button
              type="button"
              onClick={handleToggleTrailing}
              disabled={togglingTrail || sig.status === 'CLOSED' || sig.status === 'SL_HIT'}
              className={`h-7 px-3 rounded border text-xs font-mono cursor-pointer transition-colors disabled:opacity-40 ${
                mgmt?.trailingStopEnabled
                  ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                  : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              {togglingTrail ? 'Updating...' : `Trailing Stop: ${mgmt?.trailingStopEnabled ? 'ON' : 'OFF'}`}
            </button>
          </div>
        )}
        {mgmtError && <div className="text-[11px] text-[#FF4D5A] font-mono">{mgmtError}</div>}
      </CollapsibleAnalysisCard>

      {/* Action Buttons Toolbar */}
      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#302719]">
        <button
          type="button"
          onClick={() => onViewOnChart(sig)}
          className="h-9 px-4 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <LineChart className="w-3.5 h-3.5" />
          <span>View on Chart</span>
        </button>

        <button
          type="button"
          onClick={handleShare}
          className="h-9 px-4 rounded-lg border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#F5F5F5] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-[#00D68F]" /> : <Share2 className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied & Shared' : 'Share Trade'}</span>
        </button>

        {onSaveSignal && (
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="h-9 px-4 rounded-lg border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#F5F5F5] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <BookmarkCheck className="w-3.5 h-3.5 text-[#F5D76E]" />
            <span>{saving ? 'Saving...' : 'Save Analysis'}</span>
          </button>
        )}

        {onEvaluateSignal && sig.direction !== 'NO_TRADE' && (
          <button
            type="button"
            onClick={handleEvaluate}
            disabled={evaluating}
            className="h-9 px-4 rounded-lg border border-[#302719] bg-[#050505] hover:bg-[#111111] text-[#F5F5F5] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${evaluating ? 'animate-spin' : ''}`} />
            <span>Check Live TP/SL</span>
          </button>
        )}

        {onPaperTrade && (sig.direction === 'LONG' || sig.direction === 'SHORT') && sig.status === 'ACTIVE' && (
          <button
            type="button"
            disabled={!isConfirmedExecutable}
            title={
              isConfirmedExecutable
                ? 'Execute confirmed setup in Virtual Paper Mode'
                : 'Blocked until setup is CONFIRMED BUY or CONFIRMED SELL'
            }
            onClick={() => void onPaperTrade(sig)}
            className="h-9 px-4 rounded-lg border border-[#00D68F]/50 bg-[#00D68F]/10 hover:bg-[#00D68F]/20 disabled:opacity-40 disabled:cursor-not-allowed text-[#00D68F] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>{isConfirmedExecutable ? 'Paper Trade' : 'Await Confirm'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
