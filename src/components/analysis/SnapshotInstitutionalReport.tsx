import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart2,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Info,
  Layers,
  RefreshCw,
  Shield,
  ShieldCheck,
  Target,
  TrendingUp,
} from 'lucide-react';
import type { MarketInstrument, TechnicalSnapshot, TradeSignal } from '../../types/trading';
import AssetLogo from '../AssetLogo';
import FeedTelemetryStrip from '../FeedTelemetryStrip';
import {
  CollapsibleAnalysisCard,
  ConfirmationRow,
  MetricTile,
  ScoreProgressBar,
  StatusBadge,
  getDecisionBadgeClass,
  getDecisionTextClass,
  type InstitutionalStatus,
} from './InstitutionalCards';

interface SnapshotInstitutionalReportProps {
  snapshot: TechnicalSnapshot;
  instrument?: MarketInstrument;
  activeSignal?: TradeSignal | null;
  refreshing?: boolean;
  onRefresh: () => void;
}

type CardKey =
  | 'main'
  | 'why'
  | 'sl'
  | 'invalidation'
  | 'confluence'
  | 'mtf'
  | 'liquidity'
  | 'candle'
  | 'orderflow'
  | 'sentiment'
  | 'telemetry'
  | 'checklist'
  | 'strategy'
  | 'management';

const ALL_KEYS: CardKey[] = [
  'main',
  'why',
  'sl',
  'invalidation',
  'confluence',
  'mtf',
  'liquidity',
  'candle',
  'orderflow',
  'sentiment',
  'telemetry',
  'checklist',
  'strategy',
  'management',
];

function makeOpenMap(value: boolean): Record<CardKey, boolean> {
  const m = {} as Record<CardKey, boolean>;
  for (const k of ALL_KEYS) m[k] = value;
  return m;
}

export default function SnapshotInstitutionalReport({
  snapshot,
  instrument,
  activeSignal,
  refreshing = false,
  onRefresh,
}: SnapshotInstitutionalReportProps) {
  const [openMap, setOpenMap] = useState<Record<CardKey, boolean>>(() => ({
    ...makeOpenMap(false),
    main: true,
    why: true,
    invalidation: true,
    confluence: true,
    checklist: true,
  }));

  const allExpanded = useMemo(() => ALL_KEYS.every((k) => openMap[k]), [openMap]);
  const toggleCard = (k: CardKey) => setOpenMap((prev) => ({ ...prev, [k]: !prev[k] }));
  const setAll = (val: boolean) => setOpenMap(makeOpenMap(val));

  const conf = snapshot.confluence;
  const pb = snapshot.smcPlaybook;
  const closed = snapshot.closedCandleConfirmation;
  const meth = snapshot.methodologies;
  const mi = snapshot.marketIntelligence;
  const sent = snapshot.sentimentAnalysis;
  const inst = snapshot.institutionalIntelligence;
  const ms = snapshot.multiStrategyDecision;
  const ict = snapshot.ictTelemetry;

  // SINGLE CENTRALIZED DIRECTION (always BUY or SELL) + SEPARATED EXECUTION STATUS
  const dominantBull = (conf?.bullishScore ?? 0) >= (conf?.bearishScore ?? 0);
  const rawDir = conf?.decision || inst?.decision;
  const finalDecisionLabel: 'BUY' | 'SELL' =
    rawDir === 'BUY' ? 'BUY' : rawDir === 'SELL' ? 'SELL' : dominantBull ? 'BUY' : 'SELL';

  const isBuy = finalDecisionLabel === 'BUY';
  const isSell = finalDecisionLabel === 'SELL';
  const executionStatusLabel: 'CONFIRMED' | 'PENDING CONFIRMATION' | 'RISK BLOCKED' =
    (conf?.waitDiagnostics?.failedMandatory?.length ?? 0) > 0
      ? 'RISK BLOCKED'
      : closed?.isClosedConfirmed &&
        ((isBuy && closed.confirmationDirection === 'BULLISH') ||
          (isSell && closed.confirmationDirection === 'BEARISH'))
      ? 'CONFIRMED'
      : 'PENDING CONFIRMATION';
  const dominantPillars = dominantBull ? conf?.pillarScores?.bullish : conf?.pillarScores?.bearish;

  const entryPrice = snapshot.price;
  const proposedSl =
    isBuy && closed?.suggestedBuySL
      ? closed.suggestedBuySL
      : isSell && closed?.suggestedSellSL
      ? closed.suggestedSellSL
      : dominantBull
      ? closed?.suggestedBuySL ?? null
      : closed?.suggestedSellSL ?? null;

  const riskDist =
    typeof proposedSl === 'number' && Number.isFinite(proposedSl)
      ? Math.abs(entryPrice - proposedSl)
      : null;

  const plan =
    isBuy && inst?.lowerBuyZone
      ? inst.lowerBuyZone
      : isSell && inst?.upperSellZone
      ? inst.upperSellZone
      : null;

  const tp1 = plan?.tp1 ?? (riskDist ? Number((entryPrice + (isSell ? -1 : 1) * riskDist * 1.25).toFixed(instrument?.decimals ?? 4)) : null);
  const tp2 = plan?.tp2 ?? (riskDist ? Number((entryPrice + (isSell ? -1 : 1) * riskDist * 2.1).toFixed(instrument?.decimals ?? 4)) : null);
  const tp3 = plan?.tp3 ?? (riskDist ? Number((entryPrice + (isSell ? -1 : 1) * riskDist * 3.0).toFixed(instrument?.decimals ?? 4)) : null);
  const rrText = plan?.riskReward
    ? `1:${plan.riskReward}`
    : riskDist && riskDist > 0 && tp2 !== null
    ? `1:${(Math.abs(tp2 - entryPrice) / riskDist).toFixed(2)}`
    : 'UNAVAILABLE';

  const checklistItems = pb?.preTradeChecklist || [];
  const checklistPassed = checklistItems.filter((c) => c.passed).length;
  const checklistTotal = checklistItems.length;

  const mandatoryFailed = conf?.waitDiagnostics?.failedMandatory || [];
  const advisoryWarnings = conf?.conflictingFactors || [];

  const candleStatus: InstitutionalStatus = closed
    ? closed.isClosedConfirmed
      ? 'CONFIRMED'
      : 'PENDING'
    : 'UNAVAILABLE';

  const orderBookFact = mi?.metricFacts?.find((f) => f.key === 'ORDER_BOOK');
  const cvdFact = mi?.metricFacts?.find((f) => f.key === 'VOLUME_CVD');
  const oiFact = mi?.metricFacts?.find((f) => f.key === 'OPEN_INTEREST');
  const fundingFact = mi?.metricFacts?.find((f) => f.key === 'FUNDING_RATE');
  const lsFact = mi?.metricFacts?.find((f) => f.key === 'LONG_SHORT_RATIO');
  const liqFact = mi?.metricFacts?.find((f) => f.key === 'EST_LIQUIDATION_MAP');

  const mtfTiles = [
    { tf: '1m', val: snapshot.mtfAlignment.tf1m },
    { tf: '5m', val: snapshot.mtfAlignment.tf5m },
    { tf: '15m', val: snapshot.mtfAlignment.tf15m },
    { tf: '30m', val: snapshot.mtfAlignment.tf30m },
    { tf: '1H', val: snapshot.mtfAlignment.tf1h },
    { tf: '4H', val: snapshot.mtfAlignment.tf4h },
    { tf: '1D', val: snapshot.mtfAlignment.tf1d },
    { tf: '1W', val: snapshot.mtfAlignment.tf1w },
  ];

  const activePosDiffers = Boolean(
    activeSignal &&
      activeSignal.status === 'ACTIVE' &&
      (activeSignal.direction === 'LONG' || activeSignal.direction === 'SHORT') &&
      executionStatusLabel !== 'CONFIRMED'
  );

  const ema20Vs50: InstitutionalStatus =
    snapshot.ema20 !== null && snapshot.ema50 !== null
      ? (dominantBull ? snapshot.ema20 > snapshot.ema50 : snapshot.ema20 < snapshot.ema50)
        ? 'PASSED'
        : 'FAILED'
      : 'UNAVAILABLE';

  const ema200Confirm: InstitutionalStatus =
    snapshot.ema200 !== null
      ? (dominantBull ? snapshot.price > snapshot.ema200 : snapshot.price < snapshot.ema200)
        ? 'PASSED'
        : 'FAILED'
      : 'UNAVAILABLE';

  const hasMacdDiv = Boolean(
    meth?.divergences?.some((d) => d.toLowerCase().includes('macd'))
  );
  const hasRsiDiv = Boolean(
    meth?.divergences?.some((d) => d.toLowerCase().includes('rsi'))
  );

  return (
    <div className="space-y-3">
      {/* Toolbar: Expand All / Collapse All / Refresh / Timestamp */}
      <div className="rounded-xl border border-[#302719] bg-[#0D0D0D] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <AssetLogo symbol={snapshot.symbol} instrument={instrument} size="sm" />
          <div className="min-w-0">
            <div className="font-display text-sm font-bold text-[#F5D76E] truncate">
              AH AI Institutional Analysis Report — {snapshot.symbol} ({snapshot.timeframe})
            </div>
            <div className="text-[10px] font-mono text-[#A6A6A6] truncate">
              {snapshot.source} · Last Updated: {new Date(snapshot.timestamp).toLocaleString()}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAll(!allExpanded)}
            className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
          >
            {allExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{allExpanded ? 'Collapse All' : 'Expand All'}</span>
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="h-8 px-2.5 rounded-lg border border-[#D4AF37]/50 bg-[#111111] hover:border-[#D4AF37] disabled:opacity-50 text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing...' : 'Refresh Analysis'}</span>
          </button>
        </div>
      </div>

      {/* Distinct Active Position vs New Entry Decision banner */}
      {activePosDiffers && activeSignal && (
        <div className="rounded-xl border border-[#38BDF8]/50 bg-[#0A1822] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
          <div className="flex items-center gap-2 text-[#38BDF8]">
            <Info className="w-4 h-4 shrink-0" />
            <span>
              <strong>ACTIVE POSITION:</strong> {activeSignal.tradeCode} ({activeSignal.direction} @ {activeSignal.entry}) ·{' '}
              <strong>NEW ENTRY DECISION:</strong> {finalDecisionLabel} (new entries blocked by current filters)
            </span>
          </div>
          <StatusBadge status="ACTIVE" label={activeSignal.status} />
        </div>
      )}

      {/* 1. MAIN TRADE DECISION CARD */}
      <CollapsibleAnalysisCard
        title="1. AH AI ANALYSIS — MAIN TRADE DECISION"
        subtitle={`${snapshot.symbol} · ${snapshot.timeframe} · Trade ID: AH-${snapshot.symbol}-${snapshot.timeframe}`}
        icon={<Target className="w-4 h-4 text-[#D4AF37]" />}
        open={openMap.main}
        onToggle={() => toggleCard('main')}
        accentBorder={
          isBuy
            ? 'border-[#00D68F]/50'
            : 'border-[#FF4D5A]/50'
        }
        rightSlot={
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`px-2.5 py-1 rounded border text-[11px] font-mono font-bold ${getDecisionBadgeClass(finalDecisionLabel)}`}>
              {finalDecisionLabel}
            </span>
            <span
              className={`px-2 py-1 rounded border text-[10px] font-mono font-bold ${
                executionStatusLabel === 'CONFIRMED'
                  ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                  : executionStatusLabel === 'RISK BLOCKED'
                  ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                  : 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F5D76E]'
              }`}
            >
              {executionStatusLabel}
            </span>
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <AssetLogo symbol={snapshot.symbol} instrument={instrument} size="md" />
            <div>
              <div className="font-display text-lg font-bold text-[#F5F5F5]">{snapshot.symbol}</div>
              <div className="text-[11px] font-mono text-[#A6A6A6]">
                Timeframe: {snapshot.timeframe} · Direction: {finalDecisionLabel} · Exec: {executionStatusLabel} · Rank: {conf?.setupQualityRank || 'DEVELOPING'}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <div className="px-3 py-1.5 rounded-lg border border-[#302719] bg-[#050505] text-center">
              <div className="text-[9px] text-[#A6A6A6]">CONFIDENCE</div>
              <div className={`text-sm font-bold tabular-nums ${getDecisionTextClass(finalDecisionLabel)}`}>
                {typeof conf?.confidenceScore === 'number' ? `${conf.confidenceScore}%` : 'UNAVAILABLE'}
              </div>
            </div>
            <div className="px-3 py-1.5 rounded-lg border border-[#00D68F]/35 bg-[#0B1C16]/40 text-center">
              <div className="text-[9px] text-[#A6A6A6]">BULLISH</div>
              <div className="text-sm font-bold text-[#00D68F] tabular-nums">{conf?.bullishScore ?? '—'}</div>
            </div>
            <div className="px-3 py-1.5 rounded-lg border border-[#FF4D5A]/35 bg-[#1F0B0D]/40 text-center">
              <div className="text-[9px] text-[#A6A6A6]">BEARISH</div>
              <div className="text-sm font-bold text-[#FF4D5A] tabular-nums">{conf?.bearishScore ?? '—'}</div>
            </div>
            <div className="px-3 py-1.5 rounded-lg border border-[#302719] bg-[#050505] text-center">
              <div className="text-[9px] text-[#A6A6A6]">R:R</div>
              <div className="text-sm font-bold text-[#F5D76E] tabular-nums">{rrText}</div>
            </div>
          </div>
        </div>

        {/* Visually distinct Entry / Stop Loss / Take Profits */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="rounded-lg border border-[#D4AF37]/45 bg-[#14110A] p-3 font-mono">
            <div className="text-[9px] uppercase tracking-wider text-[#F5D76E]">
              {isBuy || isSell ? 'Entry Price' : 'Live Reference Price (No Active Entry)'}
            </div>
            <div className="mt-1 text-base font-bold text-[#F5F5F5] tabular-nums">{entryPrice}</div>
            <div className="text-[10px] text-[#A6A6A6]">
              Trade ID: AH-{snapshot.symbol}-{snapshot.timeframe}
            </div>
          </div>
          <div className="rounded-lg border border-[#FF4D5A]/45 bg-[#160B0C] p-3 font-mono">
            <div className="text-[9px] uppercase tracking-wider text-[#FF4D5A]">Stop Loss (Projected)</div>
            <div className="mt-1 text-base font-bold text-[#FF4D5A] tabular-nums">
              {proposedSl !== null ? proposedSl : 'UNAVAILABLE'}
            </div>
            <div className="text-[10px] text-[#A6A6A6]">
              Distance: {riskDist !== null ? riskDist.toFixed(instrument?.decimals ?? 4) : 'UNAVAILABLE'}
            </div>
          </div>
          <div className="rounded-lg border border-[#00D68F]/45 bg-[#0B1C16]/70 p-3 font-mono">
            <div className="text-[9px] uppercase tracking-wider text-[#00D68F]">Take Profits (Projected)</div>
            <div className="mt-1 grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
              <div>
                <div className="text-[9px] text-[#A6A6A6]">TP1</div>
                <div className="font-bold text-[#00D68F]">{tp1 ?? '—'}</div>
              </div>
              <div>
                <div className="text-[9px] text-[#A6A6A6]">TP2</div>
                <div className="font-bold text-[#00D68F]">{tp2 ?? '—'}</div>
              </div>
              <div>
                <div className="text-[9px] text-[#A6A6A6]">TP3</div>
                <div className="font-bold text-[#00D68F]">{tp3 ?? '—'}</div>
              </div>
            </div>
          </div>
        </div>

        <FeedTelemetryStrip feeds={snapshot.providerDiagnostics?.feedTelemetry} compact />
      </CollapsibleAnalysisCard>

      {/* 2. REASON FOR ENTRY CARD */}
      <CollapsibleAnalysisCard
        title="2. WHY THIS TRADE?"
        subtitle="Individual confirmation rows — actual values, levels & statuses"
        icon={<Check className="w-4 h-4 text-[#00D68F]" />}
        open={openMap.why}
        onToggle={() => toggleCard('why')}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <ConfirmationRow
            name="EMA20 vs EMA50"
            status={ema20Vs50}
            value={`EMA20: ${snapshot.ema20 ?? 'N/A'} · EMA50: ${snapshot.ema50 ?? 'N/A'}`}
            timeframe={snapshot.timeframe}
          />
          <ConfirmationRow
            name="200 EMA Confirmation"
            status={ema200Confirm}
            value={`Price: ${snapshot.price} · EMA200: ${snapshot.ema200 ?? 'N/A'}`}
            detail={inst?.ema200Master?.explanation}
            timeframe={snapshot.timeframe}
          />
          <ConfirmationRow
            name="Candle Pattern Confirmation"
            status={candleStatus}
            value={closed?.confirmationType || snapshot.structure.candlePatterns?.[0] || 'UNAVAILABLE'}
            detail={closed ? `Direction: ${closed.confirmationDirection} · Close: ${closed.candleClosingPrice}` : 'Closed candle data unavailable'}
            timeframe={closed?.precisionTimeframe || snapshot.timeframe}
            isMandatory
          />
          <ConfirmationRow
            name="Liquidity Sweep / IDM"
            status={pb ? (pb.idmSwept ? 'PASSED' : 'PENDING') : 'UNAVAILABLE'}
            value={pb?.idmLevel !== null && pb?.idmLevel !== undefined ? `IDM: ${pb.idmLevel}` : 'No IDM level'}
            detail={pb?.idmDetail}
            timeframe={snapshot.timeframe}
          />
          <ConfirmationRow
            name="Premium / Discount & OTE"
            status={
              snapshot.structure.dealingRange
                ? (dominantBull && snapshot.structure.dealingRange.zone === 'DISCOUNT') ||
                  (!dominantBull && snapshot.structure.dealingRange.zone === 'PREMIUM') ||
                  Boolean(pb?.oteZone?.inOteBand)
                  ? 'PASSED'
                  : 'FAILED'
                : 'UNAVAILABLE'
            }
            value={`Zone: ${snapshot.structure.dealingRange?.zone || 'UNAVAILABLE'}${snapshot.structure.dealingRange ? ` (Eq ${snapshot.structure.dealingRange.equilibrium})` : ''}`}
            detail={pb?.oteZone ? `OTE Pullback: ${pb.oteZone.pullbackPct}% · Band ${pb.oteZone.low62}–${pb.oteZone.high79}` : 'No active OTE leg'}
          />
          <ConfirmationRow
            name="FVG / Order Block Overlap"
            status={
              pb?.obFvgOverlapZone
                ? 'PASSED'
                : snapshot.structure.fvgZones.length > 0 || (snapshot.structure.orderBlocks?.length ?? 0) > 0
                ? 'PENDING'
                : 'FAILED'
            }
            value={
              pb?.obFvgOverlapZone
                ? `50% MT: ${pb.obFvgOverlapZone.meanThreshold}`
                : snapshot.structure.fvgZones[0] || snapshot.structure.orderBlocks?.[0] || 'None nearby'
            }
            timeframe={snapshot.timeframe}
          />
          <ConfirmationRow
            name="MACD Shift / Divergence"
            status={
              pb?.macdShift === 'BULLISH_SHIFT' || pb?.macdShift === 'BEARISH_SHIFT' || hasMacdDiv
                ? 'PASSED'
                : pb?.macdShift === 'NEUTRAL'
                ? 'PENDING'
                : 'UNAVAILABLE'
            }
            value={`Hist: ${snapshot.macd.histogram ?? 'N/A'}`}
            detail={pb?.macdShiftDetail}
          />
          <ConfirmationRow
            name="RSI (14) & Divergence"
            status={hasRsiDiv ? 'PASSED' : snapshot.rsi14 !== null ? 'PENDING' : 'UNAVAILABLE'}
            value={`RSI(14): ${snapshot.rsi14 ?? 'N/A'}`}
            detail={meth?.divergences?.filter((d) => d.toLowerCase().includes('rsi')).join(' · ') || 'No active RSI divergence'}
          />
          <ConfirmationRow
            name="Killzone Confirmation"
            status={pb ? (pb.killzoneStatus.active ? 'PASSED' : 'FAILED') : 'UNAVAILABLE'}
            value={pb?.killzoneStatus.sessionName.replace(/_/g, ' ') || 'UNAVAILABLE'}
            detail={pb?.killzoneStatus.warning}
          />
          <ConfirmationRow
            name="Confluence Score Threshold (≥ 65)"
            status={
              conf
                ? Math.max(conf.bullishScore, conf.bearishScore) >= 65
                  ? 'PASSED'
                  : 'FAILED'
                : 'UNAVAILABLE'
            }
            value={conf ? `Bull ${conf.bullishScore}/100 · Bear ${conf.bearishScore}/100` : 'UNAVAILABLE'}
            detail={`Minimum required score: 65/100 · Decision: ${finalDecisionLabel}`}
            isMandatory
          />
        </div>
      </CollapsibleAnalysisCard>

      {/* 3. STOP LOSS LOGIC CARD */}
      <CollapsibleAnalysisCard
        title="3. STOP LOSS VALIDATION"
        subtitle="Structural swing, ATR buffer, spread & invalidation verification"
        icon={<ShieldCheck className="w-4 h-4 text-[#FF4D5A]" />}
        open={openMap.sl}
        onToggle={() => toggleCard('sl')}
        rightSlot={closed?.slTooWide ? <StatusBadge status="FAILED" label="TOO WIDE" /> : <StatusBadge status={proposedSl !== null ? 'PASSED' : 'UNAVAILABLE'} label={proposedSl !== null ? 'VALIDATED' : 'UNAVAILABLE'} />}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Entry Price" value={entryPrice} />
          <MetricTile
            label={dominantBull ? 'Confirmed Swing Low' : 'Confirmed Swing High'}
            value={
              closed
                ? dominantBull
                  ? closed.precisionSwingLow
                  : closed.precisionSwingHigh
                : 'UNAVAILABLE'
            }
          />
          <MetricTile label="ATR (14)" value={snapshot.atr14 ?? 'UNAVAILABLE'} />
          <MetricTile label="ATR Buffer" value={closed?.atrBuffer ?? 'UNAVAILABLE'} />
          <MetricTile label="Spread Buffer" value={closed?.spreadBuffer ?? 'UNAVAILABLE'} />
          <MetricTile label="Final Stop Loss" value={proposedSl ?? 'UNAVAILABLE'} valueClass="text-[#FF4D5A]" />
          <MetricTile
            label="Stop Distance"
            value={riskDist !== null ? riskDist.toFixed(instrument?.decimals ?? 4) : 'UNAVAILABLE'}
          />
          <MetricTile
            label="SL Rule Check"
            value={closed ? (closed.slTooWide ? 'EXCEEDS 2.25x ATR' : 'WITHIN LIMIT') : 'UNAVAILABLE'}
            valueClass={closed?.slTooWide ? 'text-[#FF4D5A]' : 'text-[#00D68F]'}
          />
        </div>
        <div className="rounded-lg border border-[#302719] bg-[#050505] p-3 text-xs text-[#A6A6A6] leading-relaxed">
          <span className="font-mono font-bold text-[#F5D76E]">Calculation Explanation: </span>
          {dominantBull
            ? closed?.invalidationReasonBuy || 'Unavailable — awaiting precision swing/ATR calculation.'
            : closed?.invalidationReasonSell || 'Unavailable — awaiting precision swing/ATR calculation.'}
        </div>
      </CollapsibleAnalysisCard>

      {/* 4. TRADE INVALIDATION CARD */}
      <CollapsibleAnalysisCard
        title="4. TRADE INVALIDATION CONDITIONS"
        subtitle={
          mandatoryFailed.length > 0
            ? `${mandatoryFailed.length} mandatory condition(s) failed or pending`
            : 'All mandatory invalidation checks displayed below'
        }
        icon={<AlertTriangle className="w-4 h-4 text-[#FF4D5A]" />}
        open={openMap.invalidation}
        onToggle={() => toggleCard('invalidation')}
        accentBorder={mandatoryFailed.length > 0 ? 'border-[#FF4D5A]/50' : 'border-[#302719]'}
        rightSlot={
          mandatoryFailed.length > 0 ? (
            <StatusBadge status="FAILED" label={`${mandatoryFailed.length} BLOCKING`} />
          ) : (
            <StatusBadge status="PASSED" label="CLEAR" />
          )
        }
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <ConfirmationRow
            name="CHoCH / BOS + Displacement"
            status={pb ? (pb.displacementConfirmed && closed?.isClosedConfirmed ? 'PASSED' : 'PENDING') : 'UNAVAILABLE'}
            value={`BOS: ${snapshot.structure.bos} · CHoCH: ${snapshot.structure.mss || snapshot.structure.choch}`}
            detail={pb ? `Displacement Confirmed: ${pb.displacementConfirmed ? 'YES' : 'NO'} · Candle Closed: ${closed?.isClosedConfirmed ? 'YES' : 'PENDING'}` : 'UNAVAILABLE'}
            isMandatory
          />
          <ConfirmationRow
            name="OTE Pullback & Impulse Leg"
            status={pb?.oteZone ? (pb.oteZone.inOteBand ? 'PASSED' : 'FAILED') : 'UNAVAILABLE'}
            value={pb?.oteZone ? `${pb.oteZone.pullbackPct}% · Leg ${pb.oteZone.legLow}–${pb.oteZone.legHigh}` : 'No OTE impulse leg'}
            detail={pb?.oteZone ? `Band 62–79%: ${pb.oteZone.low62}–${pb.oteZone.high79} · Sweet Spot 70.5%: ${pb.oteZone.sweet705}` : 'UNAVAILABLE'}
          />
          <ConfirmationRow
            name="OTE 90% Invalidation Level"
            status={pb?.oteZone ? (pb.oteZone.inOteBand ? 'PASSED' : 'FAILED') : 'UNAVAILABLE'}
            value={pb?.oteZone ? `90% Level: ${pb.oteZone.invalidation90}` : 'UNAVAILABLE'}
            detail={pb?.oteZone ? `InBand Status: ${pb.oteZone.inOteBand ? 'IN BAND' : 'OUT OF BAND'}` : 'UNAVAILABLE'}
          />
          <ConfirmationRow
            name="Killzone & Judas Swing Window"
            status={pb ? (pb.killzoneStatus.active ? 'PASSED' : 'FAILED') : 'UNAVAILABLE'}
            value={pb ? `${pb.killzoneStatus.sessionName.replace(/_/g, ' ')} · Judas: ${pb.killzoneStatus.judasSwingWindow ? 'ACTIVE' : 'NO'}` : 'UNAVAILABLE'}
            detail={pb?.killzoneStatus.warning}
          />
        </div>

        {mandatoryFailed.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-[#302719]">
            <div className="text-[10px] font-mono font-bold text-[#FF4D5A] uppercase">
              Mandatory Failed / Blocking Conditions:
            </div>
            {mandatoryFailed.map((m, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-[#FF4D5A]/45 bg-[#1F0B0D]/60 px-3 py-2 flex items-center justify-between gap-2 text-xs text-[#F5F5F5]"
              >
                <span>{m}</span>
                <StatusBadge status="FAILED" label="BLOCKED" />
              </div>
            ))}
          </div>
        )}

        {checklistItems.filter((c) => !c.passed).length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-[#302719]">
            <div className="text-[10px] font-mono font-bold text-[#F5D76E] uppercase">
              Pre-Trade Checklist Missing Conditions:
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
              {checklistItems
                .filter((c) => !c.passed)
                .map((c, idx) => (
                  <div
                    key={idx}
                    className="rounded border border-[#D4AF37]/35 bg-[#1A1710]/50 px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-[#F5F5F5] font-mono truncate">{c.label}</div>
                      <div className="text-[10px] text-[#A6A6A6] truncate">{c.detail}</div>
                    </div>
                    <StatusBadge status="MISS" />
                  </div>
                ))}
            </div>
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 5. CONFLUENCE ENGINE CARD */}
      <CollapsibleAnalysisCard
        title="5. INSTITUTIONAL CONFLUENCE"
        subtitle={`Model: ${conf?.selectedMethodology || 'UNAVAILABLE'}`}
        icon={<Layers className="w-4 h-4 text-[#D4AF37]" />}
        open={openMap.confluence}
        onToggle={() => toggleCard('confluence')}
        rightSlot={
          <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${getDecisionBadgeClass(finalDecisionLabel)}`}>
            {finalDecisionLabel} · {conf ? `${Math.max(conf.bullishScore, conf.bearishScore)}/100` : '—'}
          </span>
        }
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Bullish Score" value={conf ? `${conf.bullishScore}/100` : 'UNAVAILABLE'} valueClass="text-[#00D68F]" />
          <MetricTile label="Bearish Score" value={conf ? `${conf.bearishScore}/100` : 'UNAVAILABLE'} valueClass="text-[#FF4D5A]" />
          <MetricTile
            label="Total / Min Required"
            value={conf ? `${Math.max(conf.bullishScore, conf.bearishScore)}/100 (Min 65)` : 'UNAVAILABLE'}
            valueClass={conf && Math.max(conf.bullishScore, conf.bearishScore) >= 65 ? 'text-[#00D68F]' : 'text-[#F5D76E]'}
          />
          <MetricTile label="Final Engine Decision" value={finalDecisionLabel} valueClass={getDecisionTextClass(finalDecisionLabel)} />
        </div>

        {dominantPillars && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 rounded-lg border border-[#302719] bg-[#050505] p-3">
            <ScoreProgressBar label="Market Structure" value={dominantPillars.marketStructure} max={20} tone={dominantBull ? 'bull' : 'bear'} />
            <ScoreProgressBar label="Liquidity" value={dominantPillars.liquidity} max={20} tone={dominantBull ? 'bull' : 'bear'} />
            <ScoreProgressBar label="Price Action" value={dominantPillars.priceAction} max={20} tone={dominantBull ? 'bull' : 'bear'} />
            <ScoreProgressBar label="ICT Setup" value={dominantPillars.ictSetup} max={20} tone={dominantBull ? 'bull' : 'bear'} />
            <ScoreProgressBar label="Momentum / Order Flow" value={dominantPillars.momentumOrderFlow} max={10} tone="gold" />
            <ScoreProgressBar label="Indicator Confirmation" value={dominantPillars.indicatorConfirmation} max={10} tone="gold" />
          </div>
        )}

        {(mandatoryFailed.length > 0 || advisoryWarnings.length > 0) && (
          <div className="space-y-2 pt-2 border-t border-[#302719]">
            <div className="text-[10px] font-mono font-bold text-[#F5D76E] uppercase">Conflicts Detected</div>
            <div className="space-y-1.5">
              {mandatoryFailed.map((item, i) => (
                <div key={`m-${i}`} className="flex items-center justify-between gap-2 rounded border border-[#FF4D5A]/45 bg-[#1F0B0D]/40 px-2.5 py-1.5 text-[11px] text-[#F5F5F5]">
                  <span>{item}</span>
                  <StatusBadge status="MANDATORY" label="MANDATORY FAIL" />
                </div>
              ))}
              {advisoryWarnings
                .filter((w) => !mandatoryFailed.includes(w))
                .map((item, i) => (
                  <div key={`a-${i}`} className="flex items-center justify-between gap-2 rounded border border-[#D4AF37]/35 bg-[#1A1710]/45 px-2.5 py-1.5 text-[11px] text-[#A6A6A6]">
                    <span>{item}</span>
                    <StatusBadge status="ADVISORY" label="ADVISORY" />
                  </div>
                ))}
            </div>
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 6. MULTI-TIMEFRAME ANALYSIS CARD */}
      <CollapsibleAnalysisCard
        title="6. MULTI-TIMEFRAME ANALYSIS (1m – 1W)"
        subtitle={snapshot.mtfAlignment.conflictNote || '8-Timeframe directional bias matrix'}
        icon={<TrendingUp className="w-4 h-4 text-[#38BDF8]" />}
        open={openMap.mtf}
        onToggle={() => toggleCard('mtf')}
      >
        <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 font-mono">
          {mtfTiles.map(({ tf, val }) => {
            const head = (val || 'UNAVAILABLE').split(' ')[0].toUpperCase();
            const cls =
              head === 'BULLISH'
                ? 'border-[#00D68F]/45 bg-[#0B1C16] text-[#00D68F]'
                : head === 'BEARISH'
                ? 'border-[#FF4D5A]/45 bg-[#1F0B0D] text-[#FF4D5A]'
                : 'border-[#302719] bg-[#050505] text-[#A6A6A6]';
            return (
              <div key={tf} className={`rounded-lg border p-2 text-center ${cls}`} title={val || 'UNAVAILABLE'}>
                <div className="text-[9px] text-[#A6A6A6]">{tf}</div>
                <div className="mt-0.5 text-[11px] font-bold truncate">{head === 'UNAVAILABLE' ? 'N/A' : head}</div>
              </div>
            );
          })}
        </div>
        {snapshot.mtfAlignment.conflictNote && (
          <div className="text-[11px] text-[#F5D76E] font-mono">{snapshot.mtfAlignment.conflictNote}</div>
        )}
      </CollapsibleAnalysisCard>

      {/* 7. LIQUIDITY AND SMC CARD */}
      <CollapsibleAnalysisCard
        title="7. LIQUIDITY & SMART MONEY CONCEPTS"
        subtitle="BSL / SSL / Sweeps & Order Blocks / FVG / IFVG / OTE"
        icon={<Compass className="w-4 h-4 text-[#D4AF37]" />}
        open={openMap.liquidity}
        onToggle={() => toggleCard('liquidity')}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-lg border border-[#302719] bg-[#050505] p-3 space-y-2">
            <div className="text-[10px] font-mono font-bold text-[#F5D76E] uppercase">Liquidity Pools & S/R</div>
            <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
              <MetricTile label="Buy-Side Liquidity (BSL)" value={snapshot.structure.buyLiquidity ?? 'UNAVAILABLE'} valueClass="text-[#00D68F]" />
              <MetricTile label="Sell-Side Liquidity (SSL)" value={snapshot.structure.sellLiquidity ?? 'UNAVAILABLE'} valueClass="text-[#FF4D5A]" />
              <MetricTile label="Support Levels" value={snapshot.structure.supportLevels.slice(0, 3).join(', ') || 'UNAVAILABLE'} />
              <MetricTile label="Resistance Levels" value={snapshot.structure.resistanceLevels.slice(0, 3).join(', ') || 'UNAVAILABLE'} />
            </div>
            <div className="text-[11px] text-[#A6A6A6]">
              <span className="font-mono text-[#F5D76E]">Sweeps / Levels: </span>
              {snapshot.structure.liquidityLevels.join(' · ') || 'UNAVAILABLE'}
            </div>
          </div>

          <div className="rounded-lg border border-[#302719] bg-[#050505] p-3 space-y-2">
            <div className="text-[10px] font-mono font-bold text-[#F5D76E] uppercase">SMC Zones & Mean Threshold</div>
            <div className="space-y-1.5 text-[11px] font-mono text-[#F5F5F5]">
              <div><span className="text-[#A6A6A6]">Order Blocks: </span>{(snapshot.structure.orderBlocks || []).join(' · ') || 'None'}</div>
              <div><span className="text-[#A6A6A6]">Breaker Blocks: </span>{(snapshot.structure.breakerBlocks || []).join(' · ') || 'None'}</div>
              <div><span className="text-[#A6A6A6]">Mitigation Blocks: </span>{(snapshot.structure.mitigationBlocks || []).join(' · ') || 'None'}</div>
              <div><span className="text-[#A6A6A6]">FVG / IFVG: </span>{[...snapshot.structure.fvgZones, ...(snapshot.structure.ifvgZones || [])].join(' · ') || 'None'}</div>
              <div><span className="text-[#A6A6A6]">50% Mean Threshold: </span>{pb?.obFvgOverlapZone?.meanThreshold ?? 'UNAVAILABLE'}</div>
              <div><span className="text-[#A6A6A6]">OTE (62–79%): </span>{pb?.oteZone ? `${pb.oteZone.low62}–${pb.oteZone.high79} (70.5% ${pb.oteZone.sweet705})` : 'UNAVAILABLE'}</div>
              <div><span className="text-[#A6A6A6]">Inducement (IDM): </span>{pb?.idmDetail || 'UNAVAILABLE'}</div>
            </div>
          </div>
        </div>

        {snapshot.structure.smcBlocksAudit && snapshot.structure.smcBlocksAudit.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-2 border-t border-[#302719]">
            {snapshot.structure.smcBlocksAudit.slice(0, 9).map((blk) => (
              <div key={blk.id} className="rounded-lg border border-[#302719] bg-[#050505] p-2.5 font-mono text-[10px] space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className={blk.bias === 'BULLISH' ? 'text-[#00D68F] font-bold truncate' : 'text-[#FF4D5A] font-bold truncate'}>
                    {blk.label} ({blk.timeframe})
                  </span>
                  <StatusBadge status={blk.mitigationStatus === 'UNMITIGATED' ? 'PENDING' : blk.mitigationStatus === 'MITIGATED' ? 'PASSED' : 'FAILED'} label={blk.mitigationStatus} />
                </div>
                <div className="text-[#F5F5F5] tabular-nums">Range: {blk.low}–{blk.high} · 50% MT: {blk.midpoint}</div>
                <div className="text-[#A6A6A6] truncate">{blk.confirmationStatus} · Inv: {blk.invalidationLevel}</div>
              </div>
            ))}
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 8. CANDLE AND PRICE ACTION CARD */}
      <CollapsibleAnalysisCard
        title="8. CANDLE & PRICE ACTION"
        subtitle={closed ? `${closed.confirmationType} · ${closed.isClosedConfirmed ? 'CONFIRMED' : 'PENDING'}` : 'UNAVAILABLE'}
        icon={<Activity className="w-4 h-4 text-[#00D68F]" />}
        open={openMap.candle}
        onToggle={() => toggleCard('candle')}
        rightSlot={<StatusBadge status={candleStatus} label={closed?.isClosedConfirmed ? 'CONFIRMED' : closed ? 'PENDING' : 'UNAVAILABLE'} />}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Candle Pattern" value={snapshot.structure.candlePatterns.join(', ') || 'UNAVAILABLE'} />
          <MetricTile label="Direction" value={closed?.confirmationDirection || 'UNAVAILABLE'} valueClass={getDecisionTextClass(closed?.confirmationDirection)} />
          <MetricTile label="Close Price" value={closed?.candleClosingPrice ?? snapshot.price} />
          <MetricTile label="Confirmation Status" value={closed ? (closed.isClosedConfirmed ? 'CONFIRMED' : 'PENDING') : 'UNAVAILABLE'} valueClass={closed?.isClosedConfirmed ? 'text-[#00D68F]' : 'text-[#F5D76E]'} />
          <MetricTile label="Candle Timestamp" value={closed?.entryCandleTimePKT || 'UNAVAILABLE'} />
          <MetricTile label="Next Candle Close" value={closed?.formingBarClosesAtPKT || 'UNAVAILABLE'} />
          <MetricTile label="Precision TF" value={closed?.precisionTimeframe || 'UNAVAILABLE'} />
          <MetricTile label="Seconds To Close" value={closed ? `${closed.secondsUntilCandleClose}s` : 'UNAVAILABLE'} />
        </div>
      </CollapsibleAnalysisCard>

      {/* 9. ORDER FLOW AND MARKET DATA CARD */}
      <CollapsibleAnalysisCard
        title="9. ORDER FLOW & MARKET DATA"
        subtitle={`Verdict: ${mi?.verdictLabel || mi?.sentiment || 'UNAVAILABLE'}`}
        icon={<BarChart2 className="w-4 h-4 text-[#38BDF8]" />}
        open={openMap.orderflow}
        onToggle={() => toggleCard('orderflow')}
        rightSlot={
          <StatusBadge
            status={mi?.available ? (mi.freshness?.status === 'LIVE' ? 'LIVE' : 'STALE') : 'UNAVAILABLE'}
            label={mi?.available ? mi.freshness?.status || 'LIVE' : 'UNAVAILABLE'}
          />
        }
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Order Book Imbalance" value={orderBookFact?.valueText || (mi?.metrics.orderbookImbalancePct !== null && mi?.metrics.orderbookImbalancePct !== undefined ? `${mi.metrics.orderbookImbalancePct}%` : 'UNAVAILABLE')} subvalue={orderBookFact?.factType || (mi?.available ? 'REAL' : 'UNAVAILABLE')} />
          <MetricTile label="CVD / Slope" value={cvdFact?.valueText || mi?.metrics.cvdSlope || 'UNAVAILABLE'} subvalue={cvdFact?.factType || 'UNAVAILABLE'} />
          <MetricTile label="Open Interest" value={oiFact?.valueText || (mi?.metrics.totalOiUsd ? `$${Math.round(mi.metrics.totalOiUsd).toLocaleString()}` : 'UNAVAILABLE')} subvalue={oiFact?.factType || 'UNAVAILABLE'} />
          <MetricTile label="Funding Rate (8h)" value={fundingFact?.valueText || (mi?.metrics.fundingOiWeighted8h !== null && mi?.metrics.fundingOiWeighted8h !== undefined ? `${mi.metrics.fundingOiWeighted8h}%` : 'UNAVAILABLE')} />
          <MetricTile label="Long / Short Ratio" value={lsFact?.valueText || (mi?.metrics.accountLongPct !== null && mi?.metrics.accountLongPct !== undefined ? `${mi.metrics.accountLongPct}% L` : 'UNAVAILABLE')} />
          <MetricTile label="Liquidations (24h)" value={mi?.metrics.liq24hLongUsd !== null && mi?.metrics.liq24hLongUsd !== undefined ? `L $${Math.round(mi.metrics.liq24hLongUsd).toLocaleString()} / S $${Math.round(mi.metrics.liq24hShortUsd || 0).toLocaleString()}` : 'UNAVAILABLE'} />
          <MetricTile label="Liquidation Map" value={mi?.liquidationMap?.asymmetry || liqFact?.valueText || 'UNAVAILABLE'} subvalue={mi?.liquidationMap ? 'ESTIMATED MODEL' : 'UNAVAILABLE'} />
          <MetricTile label="Data Confidence" value={typeof mi?.entryAssessment?.dataConfidencePct === 'number' ? `${mi.entryAssessment.dataConfidencePct}%` : 'UNAVAILABLE'} />
          <MetricTile label="VP POC" value={meth?.volumeProfile.poc ?? 'UNAVAILABLE'} />
          <MetricTile label="VP VAH" value={meth?.volumeProfile.vah ?? 'UNAVAILABLE'} />
          <MetricTile label="VP VAL" value={meth?.volumeProfile.val ?? 'UNAVAILABLE'} />
          <MetricTile label="Market Data Verdict" value={mi?.verdictLabel || mi?.sentiment || 'UNAVAILABLE'} valueClass={getDecisionTextClass(mi?.verdictLabel || mi?.sentiment)} />
        </div>
      </CollapsibleAnalysisCard>

      {/* 10. MARKET SENTIMENT CARD */}
      <CollapsibleAnalysisCard
        title="10. MARKET SENTIMENT"
        subtitle={sent?.available ? `${sent.score}/100 · ${sent.bias} · ${sent.moodLabel}` : 'UNAVAILABLE'}
        icon={<Info className="w-4 h-4 text-[#F5D76E]" />}
        open={openMap.sentiment}
        onToggle={() => toggleCard('sentiment')}
        rightSlot={
          sent?.contradictsTechnical ? (
            <StatusBadge status="ADVISORY" label="CONTRADICTS TA" />
          ) : (
            <StatusBadge status={sent?.available ? 'LIVE' : 'UNAVAILABLE'} label={sent?.freshnessStatus || 'UNAVAILABLE'} />
          )
        }
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Overall Sentiment" value={sent?.available ? sent.bias : 'UNAVAILABLE'} valueClass={getDecisionTextClass(sent?.bias)} />
          <MetricTile label="Sentiment Score" value={sent?.available ? `${sent.score}/100` : 'UNAVAILABLE'} />
          <MetricTile label="Mood Label" value={sent?.moodLabel || 'UNAVAILABLE'} />
          <MetricTile label="Sources / Coverage" value={sent?.dataCoverageLabel || 'UNAVAILABLE'} />
        </div>
        {sent?.summary && <div className="text-xs text-[#A6A6A6]">{sent.summary}</div>}
        {sent?.contradictsTechnical && sent.warningReasons.length > 0 && (
          <div className="rounded-lg border border-[#D4AF37]/45 bg-[#1A1710]/55 px-3 py-2 text-[11px] text-[#F5D76E]">
            <strong>Contradictory Reading:</strong> {sent.warningReasons.join(' · ')}
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 11. INSTITUTIONAL TELEMETRY CARD */}
      <CollapsibleAnalysisCard
        title="11. INSTITUTIONAL TELEMETRY"
        subtitle="Regime, ADX, Wyckoff, VWAP, Sessions & News Risk"
        icon={<Activity className="w-4 h-4 text-[#00D68F]" />}
        open={openMap.telemetry}
        onToggle={() => toggleCard('telemetry')}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Market Regime" value={meth?.marketRegime.regime || inst?.marketRegime || 'UNAVAILABLE'} />
          <MetricTile label="ADX (14)" value={meth?.marketRegime.adx14 ?? 'UNAVAILABLE'} />
          <MetricTile label="Wyckoff Phase" value={meth?.wyckoffPhase || 'UNAVAILABLE'} />
          <MetricTile label="VWAP" value={meth?.vwap ?? 'UNAVAILABLE'} />
          <MetricTile label="PDH / PDL" value={meth?.sessionLevels.pdh !== null && meth?.sessionLevels.pdh !== undefined ? `${meth.sessionLevels.pdh} / ${meth.sessionLevels.pdl ?? '—'}` : 'UNAVAILABLE'} />
          <MetricTile label="PMH / PML" value={meth?.sessionLevels.pmh !== null && meth?.sessionLevels.pmh !== undefined ? `${meth.sessionLevels.pmh} / ${meth.sessionLevels.pml ?? '—'}` : 'UNAVAILABLE'} />
          <MetricTile label="Prev Session H/L" value={meth?.sessionLevels.prevSessionHigh !== null && meth?.sessionLevels.prevSessionHigh !== undefined ? `${meth.sessionLevels.prevSessionHigh} / ${meth.sessionLevels.prevSessionLow ?? '—'}` : 'UNAVAILABLE'} />
          <MetricTile label="EMA Structure" value={pb?.emaAlignment.replace(/_/g, ' ') || 'UNAVAILABLE'} />
          <MetricTile label="News Risk" value={meth?.newsRisk.hasHighImpactRisk ? 'HIGH IMPACT RISK' : meth?.newsRisk.dataAvailable === false ? 'UNAVAILABLE' : meth?.newsRisk.stale ? 'STALE' : 'SAFE'} valueClass={meth?.newsRisk.hasHighImpactRisk ? 'text-[#FF4D5A]' : 'text-[#00D68F]'} />
          <MetricTile label="Volatility Status" value={meth?.volatilityAnalysis.regime || 'UNAVAILABLE'} subvalue={meth ? `ATR% ${meth.volatilityAnalysis.atrPct}%` : undefined} />
          <MetricTile label="Asian H / L" value={ict?.asianHigh !== null && ict?.asianHigh !== undefined ? `${ict.asianHigh} / ${ict.asianLow ?? '—'}` : 'UNAVAILABLE'} />
          <MetricTile label="PO3 Phase" value={ict?.po3Phase || 'UNAVAILABLE'} />
        </div>
      </CollapsibleAnalysisCard>

      {/* 12. PRE-TRADE CHECKLIST CARD */}
      <CollapsibleAnalysisCard
        title="12. PRE-TRADE CHECKLIST"
        subtitle="Centralized real checklist calculation (exact pass/fail counts)"
        icon={<Check className="w-4 h-4 text-[#00D68F]" />}
        open={openMap.checklist}
        onToggle={() => toggleCard('checklist')}
        rightSlot={
          <span className="px-2 py-0.5 rounded border border-[#302719] bg-[#050505] font-mono text-[10px] font-bold text-[#F5D76E]">
            {checklistTotal > 0 ? `${checklistPassed}/${checklistTotal}` : 'UNAVAILABLE'}
          </span>
        }
      >
        {checklistItems.length === 0 ? (
          <div className="text-xs font-mono text-[#A6A6A6]">Checklist data UNAVAILABLE.</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
            {checklistItems.map((item, idx) => (
              <ConfirmationRow
                key={idx}
                name={item.label}
                status={item.passed ? 'PASS' : 'FAIL'}
                detail={item.detail}
              />
            ))}
          </div>
        )}
      </CollapsibleAnalysisCard>

      {/* 13. STRATEGY ANALYSIS CARD */}
      <CollapsibleAnalysisCard
        title="13. STRATEGY ANALYSIS"
        subtitle={ms ? `${ms.strategyName} · Direction synchronized with Final Decision (${finalDecisionLabel})` : 'Strategy details'}
        icon={<Compass className="w-4 h-4 text-[#D4AF37]" />}
        open={openMap.strategy}
        onToggle={() => toggleCard('strategy')}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Selected Strategy" value={ms?.strategyName || conf?.selectedMethodology || 'UNAVAILABLE'} />
          <MetricTile label="Final Decision" value={finalDecisionLabel} valueClass={getDecisionTextClass(finalDecisionLabel)} />
          <MetricTile label="Buy Score" value={ms ? `${ms.buyScore}/100` : conf?.bullishScore ?? 'UNAVAILABLE'} valueClass="text-[#00D68F]" />
          <MetricTile label="Sell Score" value={ms ? `${ms.sellScore}/100` : conf?.bearishScore ?? 'UNAVAILABLE'} valueClass="text-[#FF4D5A]" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-lg border border-[#FF4D5A]/40 bg-[#160B0C]/60 p-3 font-mono text-xs space-y-1">
            <div className="text-[10px] font-bold text-[#FF4D5A]">
              UPPER SELL ZONE ({inst?.upperSellZone?.state || 'UNAVAILABLE'})
            </div>
            {inst?.upperSellZone ? (
              <>
                <div className="text-[#F5F5F5] font-bold tabular-nums">
                  {inst.upperSellZone.zoneLow}–{inst.upperSellZone.zoneHigh} (1:{inst.upperSellZone.riskReward})
                </div>
                <div className="text-[10px] text-[#A6A6A6] tabular-nums">
                  SL {inst.upperSellZone.stopLoss} · TP1 {inst.upperSellZone.tp1} · TP2 {inst.upperSellZone.tp2} · TP3 {inst.upperSellZone.tp3}
                </div>
              </>
            ) : (
              <div className="text-[#A6A6A6]">UNAVAILABLE</div>
            )}
          </div>
          <div className="rounded-lg border border-[#00D68F]/40 bg-[#0B1C16]/60 p-3 font-mono text-xs space-y-1">
            <div className="text-[10px] font-bold text-[#00D68F]">
              LOWER BUY ZONE ({inst?.lowerBuyZone?.state || 'UNAVAILABLE'})
            </div>
            {inst?.lowerBuyZone ? (
              <>
                <div className="text-[#F5F5F5] font-bold tabular-nums">
                  {inst.lowerBuyZone.zoneLow}–{inst.lowerBuyZone.zoneHigh} (1:{inst.lowerBuyZone.riskReward})
                </div>
                <div className="text-[10px] text-[#A6A6A6] tabular-nums">
                  SL {inst.lowerBuyZone.stopLoss} · TP1 {inst.lowerBuyZone.tp1} · TP2 {inst.lowerBuyZone.tp2} · TP3 {inst.lowerBuyZone.tp3}
                </div>
              </>
            ) : (
              <div className="text-[#A6A6A6]">UNAVAILABLE</div>
            )}
          </div>
        </div>
      </CollapsibleAnalysisCard>

      {/* 14. SMART TRADE MANAGEMENT CARD */}
      <CollapsibleAnalysisCard
        title="14. SMART TRADE MANAGEMENT"
        subtitle={activeSignal ? `Tracking ${activeSignal.tradeCode} (${activeSignal.status})` : 'No active executed position yet'}
        icon={<Shield className="w-4 h-4 text-[#D4AF37]" />}
        open={openMap.management}
        onToggle={() => toggleCard('management')}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricTile label="Initial Stop Loss" value={activeSignal?.stopLoss ?? proposedSl ?? 'UNAVAILABLE'} valueClass="text-[#FF4D5A]" />
          <MetricTile label="TP1 (SL→BE)" value={activeSignal?.tp1 ?? tp1 ?? 'UNAVAILABLE'} subvalue={activeSignal && ['TP1_HIT', 'TP2_HIT', 'TP3_HIT'].includes(activeSignal.status) ? 'HIT' : 'NOT HIT'} />
          <MetricTile label="TP2 (SL→TP1)" value={activeSignal?.tp2 ?? tp2 ?? 'UNAVAILABLE'} subvalue={activeSignal && ['TP2_HIT', 'TP3_HIT'].includes(activeSignal.status) ? 'HIT' : 'NOT HIT'} />
          <MetricTile label="TP3 (Final / Trail)" value={activeSignal?.tp3 ?? tp3 ?? 'UNAVAILABLE'} subvalue={activeSignal && activeSignal.status === 'TP3_HIT' ? 'HIT' : 'NOT HIT'} />
          <MetricTile label="Break-Even Active" value={activeSignal?.management?.breakEvenActive ? 'YES' : 'NO'} />
          <MetricTile label="Trailing Stop" value={activeSignal?.management?.trailingStopEnabled ? 'ON' : 'OFF'} />
          <MetricTile label="Remaining Position" value={activeSignal ? (activeSignal.status === 'TP3_HIT' || activeSignal.status === 'SL_HIT' || activeSignal.status === 'CLOSED' || activeSignal.status === 'INVALIDATED' ? '0%' : '100%') : '0%'} />
          <MetricTile label="Status" value={activeSignal?.status || 'NOT EXECUTED'} />
        </div>
      </CollapsibleAnalysisCard>
    </div>
  );
}
