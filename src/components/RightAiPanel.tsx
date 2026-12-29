import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { TechnicalSnapshot, Timeframe, TradeSignal, UserCustomStrategy } from '../types/trading';
import type { RuntimeTerminalAccessPolicy } from '../types/admin';
import type { TradingAccountType } from '../types/mt5';
import MarketDataConfluenceCard from './MarketDataConfluenceCard';
import FeedTelemetryStrip from './FeedTelemetryStrip';
import AssetLogo from './AssetLogo';
import AiAccessGateCard from './AiAccessGateCard';
import AiBrainToolsSummaryCard from './AiBrainToolsSummaryCard';

interface AutoTradeBannerInfo {
  statusBadge: 'AUTO_EXECUTED' | 'WAITING_MANUAL' | 'BLOCKED' | 'CONFLICT_BLOCKED' | 'SKIPPED';
  reason: string;
  accountType: TradingAccountType;
}

interface RightAiPanelProps {
  symbol: string;
  timeframe: Timeframe;
  technical: TechnicalSnapshot | null;
  activeSignal: TradeSignal | null;
  aiRunning: boolean;
  open: boolean;
  customStrategy?: UserCustomStrategy | null;
  runtimePolicy?: RuntimeTerminalAccessPolicy | null;
  isAdmin?: boolean;
  activeTradingAccount?: TradingAccountType;
  aiAutoTradeEnabled?: boolean;
  executingAiSetup?: boolean;
  lastAutoTradeStatus?: AutoTradeBannerInfo | null;
  onExecuteAiSetup?: (signal: TradeSignal) => Promise<void>;
  onRefreshPolicy?: () => void;
  onToggleOpen: () => void;
  onRunAiAnalysis: () => Promise<unknown>;
  onRefreshSnapshot: () => void;
}

export default function RightAiPanel({
  symbol,
  timeframe,
  technical,
  activeSignal,
  aiRunning,
  open,
  customStrategy,
  runtimePolicy,
  isAdmin = false,
  activeTradingAccount = 'DEMO',
  aiAutoTradeEnabled = false,
  executingAiSetup = false,
  lastAutoTradeStatus = null,
  onExecuteAiSetup,
  onRefreshPolicy,
  onToggleOpen,
  onRunAiAnalysis,
  onRefreshSnapshot,
}: RightAiPanelProps) {
  const [showDetailedEvidence, setShowDetailedEvidence] = useState(true);
  const aiLocked = Boolean(!isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed);
  const snap = technical && technical.symbol === symbol ? technical : null;
  const sig = activeSignal && activeSignal.symbol === symbol ? activeSignal : null;
  const cc = snap?.closedCandleConfirmation;
  const conf = snap?.confluence;
  const meth = snap?.methodologies;
  const confidence = sig?.confidenceScore ?? conf?.confidenceScore ?? snap?.structure.confidenceScore ?? 0;

  const isLockedActive = Boolean(
    sig && ['ACTIVE', 'TP1_HIT', 'TP2_HIT'].includes(sig.status) && sig.direction !== 'NO_TRADE'
  );
  const isSlHit = sig?.status === 'SL_HIT';

  const confirmText =
    sig?.confirmationStatus ||
    (cc?.isClosedConfirmed
      ? cc.confirmationDirection === 'BULLISH'
        ? 'CONFIRMED BUY'
        : cc.confirmationDirection === 'BEARISH'
        ? 'CONFIRMED SELL'
        : 'WAITING FOR CANDLE CLOSE'
      : 'WAITING FOR CANDLE CLOSE');

  const isAiErrorStatus = Boolean(
    sig?.aiStatus &&
      sig.aiStatus !== 'AI_ANALYSIS_SUCCESSFUL' &&
      sig.aiStatus !== 'INSUFFICIENT_CONFLUENCE'
  );

  const dominantDir: 'BUY' | 'SELL' =
    sig?.dominantDirection ||
    (sig?.direction === 'SHORT'
      ? 'SELL'
      : sig?.direction === 'LONG'
      ? 'BUY'
      : conf?.decision === 'SELL'
      ? 'SELL'
      : (conf?.bearishScore ?? 0) > (conf?.bullishScore ?? 0)
      ? 'SELL'
      : 'BUY');

  const execStatusLabel =
    sig?.executionStatus ||
    sig?.standardizedDecisionReport?.executionStatus ||
    (confirmText === 'CONFIRMED BUY' || confirmText === 'CONFIRMED SELL'
      ? 'CONFIRMED'
      : isAiErrorStatus
      ? 'RISK BLOCKED'
      : 'PENDING CONFIRMATION');

  const actionTag =
    sig?.setupClassification === 'API ERROR' ||
    sig?.setupClassification === 'DATA UNAVAILABLE' ||
    sig?.setupClassification === 'AI ANALYSIS INCOMPLETE'
      ? sig.setupClassification
      : dominantDir;

  const actionClass =
    isAiErrorStatus ||
    actionTag === 'API ERROR' ||
    actionTag === 'DATA UNAVAILABLE' ||
    actionTag === 'AI ANALYSIS INCOMPLETE'
      ? 'bg-[#FF4D5A]/15 border-[#FF4D5A]/60 text-[#FF4D5A]'
      : actionTag === 'BUY'
      ? 'bg-[#00D68F]/15 border-[#00D68F]/50 text-[#00D68F]'
      : 'bg-[#FF4D5A]/15 border-[#FF4D5A]/50 text-[#FF4D5A]';

  const rep = sig?.standardizedDecisionReport;
  const rawConfDecision = conf?.decision || '';
  const confluenceStatusLabel =
    sig?.direction === 'LONG' && confirmText === 'CONFIRMED BUY'
      ? 'BULLISH CONFLUENCE'
      : sig?.direction === 'SHORT' && confirmText === 'CONFIRMED SELL'
      ? 'BEARISH CONFLUENCE'
      : /BULL|BUY/i.test(rep?.marketDirection || rawConfDecision || snap?.structure.trend || '')
      ? 'BULLISH CONFLUENCE'
      : /BEAR|SELL/i.test(rep?.marketDirection || rawConfDecision || snap?.structure.trend || '')
      ? 'BEARISH CONFLUENCE'
      : snap
      ? 'NEUTRAL CONFLUENCE'
      : 'DATA LOADING';

  const sentimentSummary = snap?.sentimentAnalysis?.available
    ? snap.sentimentAnalysis.bias
    : rep?.sentiment && !/unavailable/i.test(rep.sentiment)
    ? rep.sentiment
    : 'UNAVAILABLE';

  const isDecisionBlocked = Boolean(
    isAiErrorStatus ||
      rep?.blockingReason ||
      rep?.tradeValidation === 'REJECTED' ||
      actionTag === 'API ERROR' ||
      actionTag === 'DATA UNAVAILABLE' ||
      actionTag === 'AI ANALYSIS INCOMPLETE'
  );

  const canManualExecute = Boolean(
    sig &&
      onExecuteAiSetup &&
      !aiAutoTradeEnabled &&
      !isDecisionBlocked &&
      (sig.direction === 'LONG' || sig.direction === 'SHORT') &&
      execStatusLabel === 'CONFIRMED' &&
      sig.stopLoss > 0 &&
      sig.tp1 > 0 &&
      rep?.executionStatus !== 'RISK BLOCKED' &&
      rep?.executionStatus !== 'INVALID PRICE'
  );

  const missingOrStaleFeeds = (snap?.providerDiagnostics?.feedTelemetry || sig?.feedTelemetry || [])
    .filter((f) => f.freshness !== 'LIVE')
    .map((f) => `${f.providerName}: ${f.freshness}`);

  const renderControlButtons = (compactMode: boolean) => (
    <div className="flex items-center gap-1.5 flex-wrap shrink-0">
      <span
        className={`px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold whitespace-nowrap ${
          aiAutoTradeEnabled
            ? 'bg-[#00D68F]/15 border-[#00D68F]/50 text-[#00D68F]'
            : 'bg-[#111111] border-[#302719] text-[#A6A6A6]'
        }`}
        title={`${activeTradingAccount} AI Auto Trade is ${aiAutoTradeEnabled ? 'ON' : 'OFF'}`}
      >
        AI AUTO {aiAutoTradeEnabled ? 'ON' : 'OFF'} · {activeTradingAccount}
      </span>

      <button
        type="button"
        onClick={() => {
          void onRunAiAnalysis();
        }}
        disabled={aiLocked || aiRunning}
        className={`${
          compactMode ? 'h-7 px-2.5 text-[10px]' : 'h-7 px-3 text-[11px]'
        } rounded disabled:opacity-45 text-[#050505] font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
          customStrategy?.appliedToChart
            ? 'bg-[#00D68F] hover:bg-[#00F0A0]'
            : 'bg-[#D4AF37] hover:bg-[#F5D76E]'
        }`}
      >
        {aiLocked ? (
          <Lock className="w-3 h-3" />
        ) : (
          <RefreshCw className={`w-3 h-3 ${aiRunning ? 'animate-spin' : ''}`} />
        )}
        <span>{aiLocked ? 'AI LOCKED' : aiRunning ? 'ANALYZING...' : 'AI ANALYSIS'}</span>
      </button>

      {canManualExecute && sig && (
        <button
          type="button"
          onClick={() => {
            void onExecuteAiSetup?.(sig);
          }}
          disabled={executingAiSetup}
          className={`${
            compactMode ? 'h-7 px-2.5 text-[10px]' : 'h-7 px-3 text-[11px]'
          } rounded border disabled:opacity-50 font-mono font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
            sig.direction === 'LONG'
              ? 'bg-[#00D68F]/20 border-[#00D68F]/70 text-[#00D68F] hover:bg-[#00D68F]/30'
              : 'bg-[#FF4D5A]/20 border-[#FF4D5A]/70 text-[#FF4D5A] hover:bg-[#FF4D5A]/30'
          }`}
        >
          <Play className="w-3 h-3" />
          <span>{executingAiSetup ? 'EXECUTING...' : `EXECUTE ${sig.direction === 'LONG' ? 'BUY' : 'SELL'}`}</span>
        </button>
      )}
    </div>
  );

  if (!open) {
    const mobileShortStatus = aiLocked
      ? 'LOCKED'
      : aiRunning
      ? 'ANALYZING'
      : isAiErrorStatus
      ? 'ALERT'
      : actionTag === 'BUY' || actionTag === 'SELL'
      ? `${actionTag}${confidence > 0 ? ` · ${confidence}%` : ''}`
      : confluenceStatusLabel.includes('BULLISH')
      ? 'BULL'
      : confluenceStatusLabel.includes('BEARISH')
      ? 'BEAR'
      : 'READY';

    return (
      <section className="shrink-0 bg-[#0D0D0D] border-t border-[#302719]">
        {/* Mobile Collapsed Single-Row Header (md:hidden) */}
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={false}
          aria-label="Expand AI Analysis panel"
          className="md:hidden w-full h-9 px-3 flex items-center justify-between gap-2 text-left cursor-pointer active:bg-[#141414] transition-colors"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
            <span className="font-display text-[11px] font-semibold text-[#F5D76E] whitespace-nowrap">
              AI Analysis
            </span>
            <span
              className={`font-mono text-[10px] font-semibold tabular-nums whitespace-nowrap truncate ${
                aiLocked || isAiErrorStatus || actionTag === 'SELL' || mobileShortStatus === 'BEAR'
                  ? 'text-[#FF4D5A]'
                  : actionTag === 'BUY' || mobileShortStatus === 'BULL'
                  ? 'text-[#00D68F]'
                  : 'text-[#A6A6A6]'
              }`}
            >
              · {mobileShortStatus}
            </span>
          </div>
          <ChevronUp className="w-4 h-4 text-[#A6A6A6] shrink-0" />
        </button>

        {/* Desktop Collapsed Summary Bar (hidden md:block) */}
        <div className="hidden md:block px-3 py-1">
          <div className="flex items-center justify-between gap-x-3">
            <div className="flex items-center gap-x-2.5 flex-wrap min-w-0">
              <div className="flex items-center gap-1.5 shrink-0">
                <Sparkles className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span className="font-display text-[11px] font-semibold text-[#F5D76E] tracking-wide whitespace-nowrap">
                  AH AI ANALYSIS
                </span>
              </div>

              <div className="flex items-center gap-1 font-mono text-[10px] text-[#E5E5E5] shrink-0">
                <AssetLogo symbol={symbol} size="xs" />
                <span className="font-semibold">{symbol}</span>
                <span className="text-[#A6A6A6]">· {timeframe}</span>
              </div>

              <span
                className={`px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold whitespace-nowrap shrink-0 ${
                  confluenceStatusLabel.includes('BULLISH')
                    ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                    : confluenceStatusLabel.includes('BEARISH')
                    ? 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
                    : 'bg-[#1A1710] border-[#302719] text-[#A6A6A6]'
                }`}
              >
                {confluenceStatusLabel}
              </span>

              <span className="text-[10px] font-mono text-[#A6A6A6] whitespace-nowrap shrink-0">
                Sentiment:{' '}
                <strong
                  className={
                    sentimentSummary === 'BULLISH'
                      ? 'text-[#00D68F]'
                      : sentimentSummary === 'BEARISH'
                      ? 'text-[#FF4D5A]'
                      : 'text-[#D4AF37]'
                  }
                >
                  {sentimentSummary}
                </strong>
              </span>

              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-bold whitespace-nowrap shrink-0 ${actionClass}`}>
                {actionTag}
              </span>

              <span className="text-[10px] font-mono text-[#A6A6A6] tabular-nums whitespace-nowrap shrink-0">
                Confidence: <strong className="text-[#F5D76E]">{confidence > 0 ? `${confidence}%` : '--'}</strong>
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap shrink-0">
              {renderControlButtons(true)}
              <button
                type="button"
                onClick={onToggleOpen}
                className="h-7 px-2.5 rounded bg-[#141414] hover:bg-[#1E1A11] border border-[#D4AF37]/45 text-[#F5D76E] text-[10px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <span>VIEW FULL ANALYSIS</span>
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {lastAutoTradeStatus && (
            <div
              className={`mt-1 px-2 py-0.5 rounded border text-[10px] font-mono truncate ${
                lastAutoTradeStatus.statusBadge === 'AUTO_EXECUTED'
                  ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                  : lastAutoTradeStatus.statusBadge === 'BLOCKED'
                  ? 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
                  : lastAutoTradeStatus.statusBadge === 'CONFLICT_BLOCKED'
                  ? 'bg-[#F59E0B]/15 border-[#F59E0B]/50 text-[#FCD34D] font-semibold'
                  : 'bg-[#1A1710] border-[#D4AF37]/35 text-[#F5D76E]'
              }`}
            >
              {lastAutoTradeStatus.statusBadge === 'CONFLICT_BLOCKED' ? 'EXISTING AI SETUP ACTIVE · ' : ''}
              {lastAutoTradeStatus.accountType}: {lastAutoTradeStatus.reason}
            </div>
          )}
        </div>
      </section>
    );
  }

  const selectedMethodology = sig?.selectedMethodology || conf?.selectedMethodology;
  const conflicts: string[] = sig?.conflictingFactors?.length
    ? sig.conflictingFactors
    : conf?.conflictingFactors || [];
  const detectedPatterns = snap?.structure.detectedPatterns?.length
    ? snap.structure.detectedPatterns
    : sig?.detectedPatterns || [];

  const twentyPointItems: Array<{ label: string; value: string; tone?: 'bull' | 'bear' | 'gold' | 'muted' }> = [
    {
      label: '1. Market Sentiment',
      value: snap?.sentimentAnalysis?.available
        ? `${snap.sentimentAnalysis.bias} (${snap.sentimentAnalysis.score}/100 · ${snap.sentimentAnalysis.moodLabel})`
        : rep?.sentiment || 'Unavailable',
      tone:
        sentimentSummary === 'BULLISH' ? 'bull' : sentimentSummary === 'BEARISH' ? 'bear' : 'muted',
    },
    {
      label: '2. Bullish/Bearish Confluence',
      value: `${confluenceStatusLabel}${conf ? ` (${confidence}%)` : ''}`,
      tone: confluenceStatusLabel.includes('BULLISH')
        ? 'bull'
        : confluenceStatusLabel.includes('BEARISH')
        ? 'bear'
        : 'gold',
    },
    {
      label: '3. Market Structure',
      value: rep?.marketStructure || snap?.structure.trend || 'Unavailable',
      tone: 'gold',
    },
    {
      label: '4. Liquidity Analysis',
      value: rep?.liquidity || (snap?.smcPlaybook?.idmLevel != null ? `IDM ${snap.smcPlaybook.idmLevel} (${snap.smcPlaybook.idmSwept ? 'SWEPT' : 'PENDING'})` : 'Unavailable'),
    },
    {
      label: '5. Order Book',
      value: rep?.heatmapOrderFlow || 'Live order book snapshot unavailable',
      tone: rep?.heatmapOrderFlow ? undefined : 'muted',
    },
    {
      label: '6. Footprint & Order Flow',
      value:
        rep?.orderFlow ||
        (conf?.waitDiagnostics?.orderFlowDiagnostic
          ? `${conf.waitDiagnostics.orderFlowDiagnostic.freshness}: ${conf.waitDiagnostics.orderFlowDiagnostic.conflictSeverity}`
          : 'Unavailable'),
      tone: rep?.orderFlow || conf?.waitDiagnostics?.orderFlowDiagnostic ? undefined : 'muted',
    },
    {
      label: '7. Volume',
      value: meth?.volumeProfile
        ? `POC ${meth.volumeProfile.poc} (${meth.volumeProfile.val}–${meth.volumeProfile.vah})`
        : 'Unavailable',
    },
    {
      label: '8. EMA Analysis',
      value:
        rep?.emaAnalysis ||
        (meth?.emaCrossState && meth.emaCrossState !== 'NONE'
          ? meth.emaCrossState.replace(/_/g, ' ')
          : snap?.smcPlaybook?.emaAlignment
          ? snap.smcPlaybook.emaAlignment.replace(/_/g, ' ')
          : 'Unavailable'),
    },
    {
      label: '9. Support & Resistance',
      value:
        snap?.structure.supportLevels?.length || snap?.structure.resistanceLevels?.length
          ? `S: ${snap.structure.supportLevels?.[0] ?? '--'} | R: ${snap.structure.resistanceLevels?.[0] ?? '--'}`
          : 'Unavailable',
    },
    {
      label: '10. SMC Analysis',
      value:
        rep?.smartMoneyAnalysis ||
        (snap?.structure.smcBlocksAudit?.length
          ? `${snap.structure.smcBlocksAudit.length} active zones detected`
          : 'No verified SMC zones'),
    },
    {
      label: '11. News & Calendar',
      value: meth?.newsRisk
        ? meth.newsRisk.hasHighImpactRisk
          ? 'HIGH IMPACT RISK'
          : meth.newsRisk.dataAvailable === false
          ? 'Unavailable'
          : meth.newsRisk.stale
          ? 'Stale feed'
          : 'Clear / Low impact'
        : rep?.fundamentalBias || 'Unavailable',
      tone: meth?.newsRisk?.hasHighImpactRisk ? 'bear' : 'muted',
    },
    {
      label: '12. Multi-Timeframe',
      value: snap?.mtfAlignment
        ? `${snap.mtfAlignment.tf15m} · ${snap.mtfAlignment.tf1h} · ${snap.mtfAlignment.tf4h}`
        : rep?.htfBias || 'Unavailable',
    },
    {
      label: '13. Entry Price',
      value: sig && sig.entry > 0 ? String(sig.entry) : rep?.entryPrice ? String(rep.entryPrice) : 'No active entry',
      tone: 'gold',
    },
    {
      label: '14. Stop Loss',
      value: sig && sig.stopLoss > 0 ? String(sig.stopLoss) : rep?.stopLoss ? String(rep.stopLoss) : 'Not set',
      tone: sig && sig.stopLoss > 0 ? 'bear' : 'muted',
    },
    {
      label: '15. TP1 / TP2 / TP3',
      value:
        sig && (sig.tp1 > 0 || sig.tp2 > 0 || sig.tp3 > 0)
          ? `${sig.tp1 || '--'} / ${sig.tp2 || '--'} / ${sig.tp3 || '--'}`
          : 'Not set',
      tone: sig && sig.tp1 > 0 ? 'bull' : 'muted',
    },
    {
      label: '16. Risk-to-Reward',
      value: rep?.riskReward || (sig?.riskReward ? `1:${sig.riskReward}` : 'Unavailable'),
      tone: 'gold',
    },
    {
      label: '17. Invalidation',
      value: sig?.invalidationCondition || rep?.invalidationCondition || 'Not specified',
    },
    {
      label: '18. Reasons Supporting',
      value:
        rep?.supportingEvidence?.length
          ? rep.supportingEvidence.slice(0, 3).join(' · ')
          : sig?.evidence?.length
          ? sig.evidence.slice(0, 3).join(' · ')
          : 'None recorded',
      tone: 'bull',
    },
    {
      label: '19. Reasons Opposing',
      value:
        rep?.opposingEvidence?.length
          ? rep.opposingEvidence.slice(0, 3).join(' · ')
          : conflicts.length
          ? conflicts.slice(0, 3).join(' · ')
          : 'None detected',
      tone: conflicts.length ? 'bear' : 'muted',
    },
    {
      label: '20. Missing / Stale Data',
      value: missingOrStaleFeeds.length > 0 ? missingOrStaleFeeds.join(' · ') : 'All reported feeds current',
      tone: missingOrStaleFeeds.length > 0 ? 'bear' : 'bull',
    },
  ];

  return (
    <section className="w-full shrink-0 bg-[#0D0D0D] border-t border-[#302719] flex flex-col max-h-[38dvh] md:max-h-[44dvh] overflow-hidden">
      {/* Compact Expanded Header Bar */}
      <div className="px-2.5 sm:px-3 py-1.5 border-b border-[#302719] flex flex-wrap items-center justify-between gap-2 shrink-0 bg-[#080808]">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
          <span className="font-display text-xs font-semibold text-[#F5D76E] whitespace-nowrap">
            AH AI Analysis
          </span>
          <AssetLogo symbol={symbol} size="xs" />
          <span className="font-mono text-[10px] text-[#A6A6A6] whitespace-nowrap">
            {symbol} · {timeframe}
          </span>
          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-bold ${actionClass}`}>
            {actionTag}
          </span>
          <span className="text-[10px] font-mono text-[#F5D76E] font-bold tabular-nums">
            {confidence > 0 ? `${confidence}%` : '--'}
          </span>
          {conf?.setupQualityRank && (
            <span className="px-1 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[#F5D76E] text-[9px] font-mono font-bold">
              {conf.setupQualityRank}
            </span>
          )}
          {isLockedActive && (
            <span className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-[#1A1710] border border-[#D4AF37]/50 text-[#F5D76E] text-[9px] font-mono">
              <Lock className="w-2.5 h-2.5" /> LOCKED
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {renderControlButtons(false)}
          <button
            type="button"
            onClick={onRefreshSnapshot}
            title="Refresh technical structure"
            className="w-7 h-7 rounded hover:bg-[#1A1710] border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E] flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={onToggleOpen}
            className="h-7 px-2.5 rounded bg-[#1A1710] hover:bg-[#262015] border border-[#302719] text-[#F5D76E] text-[10px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <span>COLLAPSE</span>
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Expanded Analysis Body */}
      <div className="flex-1 overflow-y-auto p-2.5 sm:p-3 space-y-2.5 text-xs">
        {lastAutoTradeStatus && (
          <div
            className={`px-2.5 py-1.5 rounded border text-[10px] font-mono ${
              lastAutoTradeStatus.statusBadge === 'AUTO_EXECUTED'
                ? 'bg-[#00D68F]/10 border-[#00D68F]/40 text-[#00D68F]'
                : lastAutoTradeStatus.statusBadge === 'BLOCKED'
                ? 'bg-[#FF4D5A]/10 border-[#FF4D5A]/40 text-[#FF4D5A]'
                : lastAutoTradeStatus.statusBadge === 'CONFLICT_BLOCKED'
                ? 'bg-[#F59E0B]/15 border-[#F59E0B]/50 text-[#FCD34D]'
                : 'bg-[#1A1710] border-[#D4AF37]/35 text-[#F5D76E]'
            }`}
          >
            <strong>
              {lastAutoTradeStatus.statusBadge === 'CONFLICT_BLOCKED'
                ? `EXISTING AI SETUP ACTIVE (${lastAutoTradeStatus.accountType}):`
                : `${lastAutoTradeStatus.accountType} Execution Status:`}
            </strong>{' '}
            {lastAutoTradeStatus.reason}
          </div>
        )}

        {aiLocked && runtimePolicy?.aiAccess && (
          <AiAccessGateCard
            aiAccess={runtimePolicy.aiAccess}
            policy={runtimePolicy}
            onRefreshPolicy={() => onRefreshPolicy?.()}
            compact
          />
        )}

        {customStrategy?.appliedToChart && (
          <div className="rounded border border-[#00D68F]/40 bg-[#0B1C16] px-2.5 py-1.5 text-[10px] font-mono text-[#00D68F] flex items-center justify-between gap-2">
            <span className="font-semibold">CUSTOM STRATEGY ACTIVE: {customStrategy.name}</span>
            <span className="text-[#A6A6A6] truncate">{customStrategy.rules}</span>
          </div>
        )}

        {/* 20-Point Complete Evidence Matrix */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-1.5">
          {twentyPointItems.map((item) => (
            <div
              key={item.label}
              className="rounded border border-[#302719] bg-[#111111] px-2 py-1.5 min-w-0"
            >
              <div className="text-[9px] font-mono text-[#A6A6A6] truncate">{item.label}</div>
              <div
                className={`text-[10px] font-mono mt-0.5 leading-snug break-words ${
                  item.tone === 'bull'
                    ? 'text-[#00D68F]'
                    : item.tone === 'bear'
                    ? 'text-[#FF4D5A]'
                    : item.tone === 'gold'
                    ? 'text-[#F5D76E]'
                    : 'text-[#D4D4D4]'
                }`}
              >
                {item.value}
              </div>
            </div>
          ))}
        </div>

        {/* Toggle for Detailed Evidence Cards */}
        <button
          type="button"
          onClick={() => setShowDetailedEvidence((v) => !v)}
          className="w-full py-1 px-2 rounded bg-[#141414] hover:bg-[#1C1810] border border-[#302719] text-[10px] font-mono text-[#F5D76E] flex items-center justify-between cursor-pointer"
        >
          <span>DETAILED EVIDENCE & TELEMETRY BREAKDOWN</span>
          {showDetailedEvidence ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>

        {/* Full Existing Analysis Cards in Responsive Multi-Column Grid */}
        <div className={showDetailedEvidence ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 items-start' : 'hidden'}>
        {/* Honest SL Hit Notification */}
        {isSlHit && (
          <div className="rounded border border-[#FF4D5A]/60 bg-[#FF4D5A]/10 p-2.5 space-y-1">
            <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold text-[#FF4D5A]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>STOP LOSS HIT — SETUP CLOSED</span>
            </div>
            <p className="text-[11px] text-[#F5F5F5] leading-snug">
              {sig?.slApologyMessage ||
                "AH AI Trading Assistant — STOP LOSS HIT: I'm sorry. Our trade setup has reached its Stop Loss. The trade is closed, and the loss has been recorded in your trading history. We will reassess the market before suggesting another setup."}
            </p>
          </div>
        )}

        {/* Prior Setup & Invalidation Audit Notice */}
        {(sig?.previousSignalAnalysis || sig?.invalidationReasonSummary) && (
          <div className="rounded border border-[#D4AF37]/40 bg-[#1A1710] p-2.5 space-y-1">
            <div className="text-[10px] font-mono font-semibold text-[#F5D76E]">
              PREVIOUS SETUP TRANSITION
            </div>
            {sig.previousSignalAnalysis && (
              <p className="text-[11px] text-[#F5F5F5] leading-snug">
                Prior: {sig.previousSignalAnalysis}
              </p>
            )}
            {sig.invalidationReasonSummary && (
              <p className="text-[10px] text-[#A6A6A6] leading-snug">
                Reason: {sig.invalidationReasonSummary}
              </p>
            )}
          </div>
        )}

        {/* Distinct AI Provider Error vs Quiet Quota Pause vs Market Data Error vs Genuine Market Confluence Hold */}
        {sig && sig.direction === 'NO_TRADE' && isAiErrorStatus ? (() => {
          const isMarketDataErr =
            sig.aiErrorCategory === 'MARKET_DATA_UNAVAILABLE' ||
            sig.aiErrorCategory === 'MARKET_DATA_STALE' ||
            sig.aiStatus === 'MARKET_DATA_UNAVAILABLE' ||
            sig.aiStatus === 'MARKET_DATA_STALE';
          const isQuotaPaused =
            sig.aiErrorCategory === 'QUOTA_EXCEEDED' ||
            sig.aiErrorCategory === 'RATE_LIMITED' ||
            sig.providerMeta?.httpStatus === 429;
          if (isQuotaPaused) {
            return (
              <div className="rounded border border-[#F59E0B]/40 bg-[#1A150B] p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-1 font-mono text-[10px] text-[#FBBF24] font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B] shrink-0" />
                    <span>AI PROVIDER TEMPORARILY UNAVAILABLE</span>
                  </span>
                </div>
                <p className="text-[11px] text-[#E5E5E5] leading-snug">
                  Gemini quota reached. Waiting for provider recovery.
                </p>
                <div className="text-[10px] font-mono text-[#A6A6A6]">
                  Charts, indicators, live feeds, and manual RRR remain active. Not a trading signal.
                </div>
              </div>
            );
          }
          const badgeLabel = isMarketDataErr
            ? sig.aiStatus === 'MARKET_DATA_STALE'
              ? 'STALE FEED'
              : 'DATA UNAVAILABLE'
            : 'AI UNAVAILABLE';
          const helperText = isMarketDataErr
            ? 'Market data feed missing or stale — live analysis paused until verified candles resume.'
            : `AI engine failed${sig.providerMeta?.model ? ` on ${sig.providerMeta.engineName || 'AI'} (${sig.providerMeta.model})` : ''}${sig.providerMeta?.httpStatus ? ` · HTTP ${sig.providerMeta.httpStatus}` : ''}. Retry analysis or check Admin AI Engine settings.`;
          return (
            <div className="rounded border border-[#FF4D5A]/60 bg-[#FF4D5A]/10 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1 font-mono text-[11px] text-[#FF4D5A] font-bold">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {sig.setupClassification === 'AI ANALYSIS INCOMPLETE'
                      ? 'AI ANALYSIS INCOMPLETE'
                      : badgeLabel}
                  </span>
                </span>
                <span className="text-[10px]">
                  {sig.setupClassification === 'AI ANALYSIS INCOMPLETE'
                    ? 'SCHEMA INCOMPLETE'
                    : String(sig.aiErrorCategory || sig.aiStatus || 'ERROR').replace(/_/g, ' ')}
                </span>
              </div>
              <p className="text-[11px] text-[#F5F5F5] leading-snug">
                {sig.aiErrorDetail || sig.reasonForEntry || sig.analysisSummary}
              </p>
              <div className="text-[10px] font-mono text-[#A6A6A6]">
                {helperText}
              </div>
            </div>
          );
        })() : sig && sig.direction === 'NO_TRADE' ? (
          <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <span className="font-semibold text-[#F5D76E]">
                {sig.tradeCode} · {dominantDir} BIAS
              </span>
              <span className="text-[#F5D76E]">{execStatusLabel}</span>
            </div>
            <p className="text-[11px] text-[#F5F5F5] leading-snug">
              {sig.reasonForEntry || `Directional bias is ${dominantDir}. Execution status: ${execStatusLabel}.`}
            </p>
          </div>
        ) : null}

        {/* Integrated Market Entry + RRR Trade Levels (Entry, SL, TP1-3, R:R, Confidence) */}
        {sig && sig.direction !== 'NO_TRADE' && (
          <div className="rounded border border-[#D4AF37]/40 bg-[#111111] p-2.5 space-y-2">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <span className="font-semibold text-[#F5D76E]">
                {sig.tradeCode} · {sig.direction === 'LONG' ? 'BUY' : 'SELL'} · {sig.status}
              </span>
              <span className="text-[#F5F5F5] font-semibold">
                R:R 1:{sig.riskReward}
                {typeof sig.confidenceScore === 'number' ? ` · ${sig.confidenceScore}%` : ''}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
              <div className="bg-[#050505] px-2 py-1 rounded border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">Entry (Gold)</div>
                <div className="text-[#F5D76E] font-semibold tabular-nums">{sig.entry}</div>
              </div>
              <div className="bg-[#050505] px-2 py-1 rounded border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">
                  Valid SL {sig.slDistanceText ? `(${sig.slDistanceText})` : ''}
                </div>
                <div className="text-[#FF4D5A] font-semibold tabular-nums">
                  {sig.management?.effectiveStopLoss ?? sig.stopLoss}
                </div>
              </div>
              <div className="bg-[#050505] px-2 py-1 rounded border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">TP1 (SL→BE)</div>
                <div className="text-[#00D68F] font-semibold tabular-nums">{sig.tp1}</div>
              </div>
              <div className="bg-[#050505] px-2 py-1 rounded border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">TP2 (SL→TP1)</div>
                <div className="text-[#00D68F] font-semibold tabular-nums">{sig.tp2}</div>
              </div>
            </div>
            <div className="bg-[#050505] px-2 py-1 rounded border border-[#302719] font-mono text-[11px] flex items-center justify-between">
              <span className="text-[10px] text-[#A6A6A6]">TP3 (Final / Trail)</span>
              <span className="text-[#00D68F] font-semibold tabular-nums">{sig.tp3}</span>
            </div>
            {sig.reasonForEntry && (
              <p className="text-[11px] text-[#F5F5F5] leading-snug">{sig.reasonForEntry}</p>
            )}
            {sig.reasonForStopLoss && (
              <p className="text-[10px] text-[#A6A6A6] leading-snug">SL Logic: {sig.reasonForStopLoss}</p>
            )}
            {sig.invalidationCondition && (
              <p className="text-[10px] text-[#D4AF37] leading-snug">Invalidation: {sig.invalidationCondition}</p>
            )}
          </div>
        )}

        {/* Confluence Score & Methodology Matrix */}
        {conf && (
          <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-2">
            <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
              <span>CONFLUENCE ENGINE</span>
              <span className="text-[#F5D76E]">{snap?.mtfAlignment.tf1h.split(' ')[0] || timeframe}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
              <div className="bg-[#050505] px-2 py-1 rounded border border-[#302719] flex justify-between">
                <span className="text-[#00D68F]">Bull</span>
                <span className="text-[#F5F5F5] font-semibold">{conf.bullishScore}</span>
              </div>
              <div className="bg-[#050505] px-2 py-1 rounded border border-[#302719] flex justify-between">
                <span className="text-[#FF4D5A]">Bear</span>
                <span className="text-[#F5F5F5] font-semibold">{conf.bearishScore}</span>
              </div>
            </div>
            {selectedMethodology && (
              <div className="text-[11px] text-[#F5F5F5]">
                <span className="text-[#F5D76E] font-mono text-[10px]">MODEL: </span>
                {selectedMethodology}
              </div>
            )}
            {conflicts.length > 0 && (
              <div className="text-[10px] text-[#D4AF37] border-t border-[#302719] pt-1.5 space-y-0.5">
                <div className="font-mono">CONFLICTS DETECTED:</div>
                {conflicts.slice(0, 2).map((c: string, idx: number) => (
                  <div key={idx} className="text-[#A6A6A6]">• {c}</div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Strategy & WAIT Diagnostic Breakdown */}
        {(conf?.waitDiagnostics || sig?.standardizedDecisionReport?.waitDiagnostics) && (() => {
          const wd = conf?.waitDiagnostics || sig?.standardizedDecisionReport?.waitDiagnostics;
          if (!wd) return null;
          return (
            <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5 text-[10px] font-mono">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[#F5D76E] font-bold truncate">{wd.selectedStrategy}</span>
                <span
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0 ${
                    wd.exactBlockingCondition
                      ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                      : 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                  }`}
                >
                  {wd.exactBlockingCondition ? 'WAIT BLOCK' : `${wd.directionEvaluated} READY`}
                </span>
              </div>
              {wd.exactBlockingCondition && (
                <div className="rounded border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 px-2 py-1 text-[#F5F5F5]">
                  <span className="text-[#FF4D5A] font-bold">BLOCK: </span>
                  {wd.exactBlockingCondition}
                </div>
              )}
              {wd.passedConfirmations.length > 0 && (
                <div className="space-y-0.5">
                  <div className="text-[#00D68F]">PASSED ({wd.passedConfirmations.length})</div>
                  {wd.passedConfirmations.slice(0, 3).map((item, idx) => (
                    <div key={idx} className="text-[#F5F5F5] truncate">✓ {item}</div>
                  ))}
                </div>
              )}
              {wd.failedMandatory.length > 0 && (
                <div className="space-y-0.5">
                  <div className="text-[#FF4D5A]">MISSING MANDATORY</div>
                  {wd.failedMandatory.slice(0, 3).map((item, idx) => (
                    <div key={idx} className="text-[#F5F5F5] truncate">✗ {item}</div>
                  ))}
                </div>
              )}
              {wd.evidenceStillNeeded.length > 0 && (
                <div className="text-[#D4AF37]">
                  NEEDED: <span className="text-[#A6A6A6]">{wd.evidenceStillNeeded[0]}</span>
                </div>
              )}
              {wd.alternativeStrategyAvailable && wd.alternativeStrategyDetail && (
                <div className="text-[#38BDF8]">
                  ALT: <span className="text-[#A6A6A6]">{wd.alternativeStrategyDetail}</span>
                </div>
              )}
              {wd.bullTrapAssessment && wd.bullTrapAssessment.status !== 'NONE' && (
                <div className="text-[#F5D76E] border-t border-[#302719] pt-1">
                  TRAP ({wd.bullTrapAssessment.checksTriggered}/6): {wd.bullTrapAssessment.status}
                </div>
              )}
              {wd.orderFlowDiagnostic && (
                <div className="text-[#A6A6A6] border-t border-[#302719] pt-1">
                  FLOW [{wd.orderFlowDiagnostic.freshness}]: {wd.orderFlowDiagnostic.conflictSeverity}
                </div>
              )}
            </div>
          );
        })()}

        {/* AI Bias & Market Structure */}
        {snap ? (
          <>
            <FeedTelemetryStrip
              feeds={snap.providerDiagnostics?.feedTelemetry || sig?.feedTelemetry}
              compact
            />

            <MarketDataConfluenceCard
              marketIntelligence={snap.marketIntelligence}
              volumeProfile={snap.methodologies?.volumeProfile}
              providerLabel={snap.source}
              symbol={symbol}
              timeframe={timeframe}
              compact
            />

            {snap.sentimentAnalysis && (
              <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono">
                  <span className="text-[#A6A6A6]">SENTIMENT ENGINE</span>
                  <span
                    className={
                      snap.sentimentAnalysis.bias === 'BULLISH'
                        ? 'text-[#00D68F] font-bold'
                        : snap.sentimentAnalysis.bias === 'BEARISH'
                        ? 'text-[#FF4D5A] font-bold'
                        : 'text-[#F5D76E] font-bold'
                    }
                  >
                    {snap.sentimentAnalysis.available
                      ? `${snap.sentimentAnalysis.score}/100 · ${snap.sentimentAnalysis.bias}`
                      : 'UNAVAILABLE'}
                  </span>
                </div>
                <div className="text-[11px] text-[#F5F5F5] leading-snug">
                  {snap.sentimentAnalysis.moodLabel}
                  {snap.sentimentAnalysis.available && (
                    <span className="text-[#A6A6A6]"> · {snap.sentimentAnalysis.dataCoverageLabel}</span>
                  )}
                </div>
                {snap.sentimentAnalysis.contradictsTechnical && (
                  <div className="rounded border border-[#D4AF37]/45 bg-[#1A1710] px-2 py-1 text-[10px] font-mono text-[#F5D76E]">
                    CONFLICTS WITH TECHNICAL BIAS
                  </div>
                )}
                {snap.sentimentAnalysis.supportingReasons[0] && (
                  <div className="text-[10px] text-[#A6A6A6] leading-snug">
                    • {snap.sentimentAnalysis.supportingReasons[0]}
                  </div>
                )}
              </div>
            )}

            <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
              <div className="text-[10px] font-mono text-[#A6A6A6]">MARKET BIAS &amp; STRUCTURE</div>
              <div className="flex items-center justify-between font-mono text-[11px]">
                <span
                  className={
                    snap.structure.trend === 'BULLISH'
                      ? 'text-[#00D68F] font-bold'
                      : snap.structure.trend === 'BEARISH'
                      ? 'text-[#FF4D5A] font-bold'
                      : 'text-[#D4AF37] font-bold'
                  }
                >
                  {snap.structure.trend}
                </span>
                <span className="text-[#A6A6A6]">
                  {snap.structure.dealingRange?.zone || 'RANGE'}
                </span>
              </div>
              {snap.structure.aiBias && (
                <div className="text-[11px] text-[#F5F5F5]">{snap.structure.aiBias}</div>
              )}
              <div className="text-[11px] text-[#A6A6A6] space-y-0.5 pt-1 border-t border-[#302719]">
                <div>
                  <span className="text-[#F5F5F5]">BOS:</span> {snap.structure.bos}
                </div>
                <div>
                  <span className="text-[#F5F5F5]">CHoCH / MSS:</span> {snap.structure.mss || snap.structure.choch}
                </div>
                {snap.structure.breakoutLevel !== null && snap.structure.breakoutLevel !== undefined && (
                  <div>
                    <span className="text-[#00D68F]">Breakout:</span> {snap.structure.breakoutLevel}
                  </div>
                )}
                {snap.structure.retestLevel !== null && snap.structure.retestLevel !== undefined && (
                  <div>
                    <span className="text-[#F5D76E]">Retest:</span> {snap.structure.retestLevel}
                  </div>
                )}
              </div>
            </div>

            {/* Candle Closing Confirmation */}
            {cc && (
              <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1">
                <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
                  <span>CANDLE CONFIRMATION</span>
                  <span className={cc.isClosedConfirmed ? 'text-[#00D68F]' : 'text-[#D4AF37]'}>
                    {cc.isClosedConfirmed ? 'CLOSED OK' : 'PENDING'}
                  </span>
                </div>
                <div className="text-[11px] text-[#F5F5F5] font-medium">{cc.confirmationType}</div>
                <div className="text-[10px] font-mono text-[#A6A6A6] space-y-0.5">
                  <div>Close: {cc.candleClosingPrice} @ {cc.entryCandleTimePKT}</div>
                  <div>
                    Tight SL ({cc.precisionTimeframe}): Buy {cc.suggestedBuySL} / Sell {cc.suggestedSellSL}
                  </div>
                </div>
              </div>
            )}

            {/* Institutional Methodologies Snapshot */}
            {meth && (
              <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
                <div className="text-[10px] font-mono text-[#A6A6A6]">INSTITUTIONAL TELEMETRY</div>
                <div className="space-y-1 text-[10px] font-mono">
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">Regime</span>
                    <span className="text-[#F5F5F5] text-right">
                      {meth.marketRegime.regime} (ADX {meth.marketRegime.adx14})
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">Wyckoff</span>
                    <span className="text-[#F5F5F5] text-right">{meth.wyckoffPhase}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">VP POC / VA</span>
                    <span className="text-[#F5F5F5] text-right tabular-nums">
                      {meth.volumeProfile.poc} ({meth.volumeProfile.val}–{meth.volumeProfile.vah})
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">VWAP</span>
                    <span className="text-[#F5F5F5] text-right tabular-nums">
                      {meth.vwap ?? '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">PDH / PDL</span>
                    <span className="text-[#F5F5F5] text-right tabular-nums">
                      {meth.sessionLevels.pdh ?? '—'} / {meth.sessionLevels.pdl ?? '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">PMH / PML</span>
                    <span className="text-[#F5F5F5] text-right tabular-nums">
                      {meth.sessionLevels.pmh ?? '—'} / {meth.sessionLevels.pml ?? '—'}
                    </span>
                  </div>
                  {meth.sessionLevels.prevSessionHigh !== null && meth.sessionLevels.prevSessionHigh !== undefined && (
                    <div className="flex justify-between gap-2">
                      <span className="text-[#F5D76E]">{meth.sessionLevels.prevSessionLabel || 'Prev Session'}</span>
                      <span className="text-[#F5F5F5] text-right tabular-nums">
                        {meth.sessionLevels.prevSessionHigh} / {meth.sessionLevels.prevSessionLow ?? '—'}
                      </span>
                    </div>
                  )}
                  {meth.emaCrossState && meth.emaCrossState !== 'NONE' && (
                    <div className="flex justify-between gap-2">
                      <span className="text-[#F5D76E]">EMA 50/200</span>
                      <span className={meth.emaCrossState === 'GOLDEN_CROSS' ? 'text-[#00D68F] font-bold text-right' : 'text-[#FF4D5A] font-bold text-right'}>
                        {meth.emaCrossState.replace(/_/g, ' ')}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">News Risk</span>
                    <span
                      className={
                        meth.newsRisk.hasHighImpactRisk
                          ? 'text-[#FF4D5A] text-right'
                          : meth.newsRisk.dataAvailable === false || meth.newsRisk.rateLimited || meth.newsRisk.stale
                          ? 'text-[#D4AF37] text-right'
                          : 'text-[#00D68F] text-right'
                      }
                    >
                      {meth.newsRisk.hasHighImpactRisk
                        ? 'HIGH IMPACT WINDOW'
                        : meth.newsRisk.dataAvailable === false
                        ? 'FUNDAMENTAL DATA UNAVAILABLE'
                        : meth.newsRisk.rateLimited
                        ? 'CALENDAR RATE LIMITED (STALE)'
                        : meth.newsRisk.stale
                        ? 'CALENDAR STALE'
                        : 'CLEAR'}
                    </span>
                  </div>
                  {snap.structure.chartPatternsDetailed && snap.structure.chartPatternsDetailed.length > 0 && (
                    <div className="pt-1 border-t border-[#302719] space-y-0.5">
                      <span className="text-[#A6A6A6]">Chart Patterns:</span>
                      {snap.structure.chartPatternsDetailed.slice(0, 3).map((cp, idx) => (
                        <div key={idx} className="flex justify-between gap-2 text-[10px]">
                          <span className="text-[#F5F5F5] truncate">{cp.name} ({cp.category})</span>
                          <span className={cp.status === 'CONFIRMED' ? 'text-[#00D68F] font-bold shrink-0' : 'text-[#D4AF37] shrink-0'}>
                            {cp.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Liquidity & S/R */}
            <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
              <div className="text-[10px] font-mono text-[#A6A6A6]">LIQUIDITY &amp; S/R ZONES</div>
              <div className="space-y-1 font-mono text-[11px]">
                <div className="flex justify-between">
                  <span className="text-[#F5D76E]">Buy-Side Liq</span>
                  <span className="text-[#F5F5F5] tabular-nums">{snap.structure.buyLiquidity ?? '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#F5D76E]">Sell-Side Liq</span>
                  <span className="text-[#F5F5F5] tabular-nums">{snap.structure.sellLiquidity ?? '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#00D68F]">Major Support</span>
                  <span className="text-[#F5F5F5] tabular-nums truncate max-w-[160px]">
                    {(snap.structure.majorSupportLevels?.length
                      ? snap.structure.majorSupportLevels
                      : snap.structure.supportLevels
                    )
                      .slice(0, 2)
                      .join(', ') || '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#FF4D5A]">Major Resistance</span>
                  <span className="text-[#F5F5F5] tabular-nums truncate max-w-[160px]">
                    {(snap.structure.majorResistanceLevels?.length
                      ? snap.structure.majorResistanceLevels
                      : snap.structure.resistanceLevels
                    )
                      .slice(0, 2)
                      .join(', ') || '—'}
                  </span>
                </div>
              </div>
            </div>

            {/* SMC Blocks & FVG / IFVG */}
            <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
              <div className="text-[10px] font-mono text-[#A6A6A6]">SMC BLOCKS, FVG &amp; IFVG</div>
              <div className="space-y-1 text-[11px] text-[#F5F5F5]">
                <div>
                  <span className="text-[#00D68F] font-mono text-[10px]">OB: </span>
                  <span className="text-[#A6A6A6]">
                    {snap.structure.orderBlocks?.slice(0, 2).join(' · ') || 'None'}
                  </span>
                </div>
                <div>
                  <span className="text-[#D4AF37] font-mono text-[10px]">Breaker: </span>
                  <span className="text-[#A6A6A6]">
                    {snap.structure.breakerBlocks?.slice(0, 2).join(' · ') || 'None'}
                  </span>
                </div>
                <div>
                  <span className="text-[#F5D76E] font-mono text-[10px]">Mitigation: </span>
                  <span className="text-[#A6A6A6]">
                    {snap.structure.mitigationBlocks?.slice(0, 2).join(' · ') || 'None'}
                  </span>
                </div>
                <div>
                  <span className="text-[#F5D76E] font-mono text-[10px]">FVG: </span>
                  <span className="text-[#A6A6A6]">
                    {snap.structure.fvgZones.slice(0, 2).join(' · ') || 'None'}
                  </span>
                </div>
                <div>
                  <span className="text-[#FF4D5A] font-mono text-[10px]">IFVG: </span>
                  <span className="text-[#A6A6A6]">
                    {snap.structure.ifvgZones?.slice(0, 2).join(' · ') || 'None'}
                  </span>
                </div>
                {snap.structure.smcBlocksAudit && snap.structure.smcBlocksAudit.length > 0 && (
                  <div className="pt-1.5 border-t border-[#302719] space-y-1">
                    <div className="text-[9px] font-mono text-[#F5D76E]">AUDIT · 50% MT &amp; MITIGATION</div>
                    {snap.structure.smcBlocksAudit.slice(0, 4).map((blk) => (
                      <div key={blk.id} className="rounded border border-[#302719]/80 bg-[#050505] px-1.5 py-1 text-[10px] font-mono">
                        <div className="flex items-center justify-between gap-1">
                          <span className={blk.bias === 'BULLISH' ? 'text-[#00D68F] truncate' : 'text-[#FF4D5A] truncate'}>
                            {blk.label}
                          </span>
                          <span className={blk.mitigationStatus === 'UNMITIGATED' ? 'text-[#F5D76E] shrink-0' : 'text-[#A6A6A6] shrink-0'}>
                            {blk.mitigationStatus}
                          </span>
                        </div>
                        <div className="text-[#A6A6A6] text-[9px] tabular-nums">
                          {blk.low}–{blk.high} · 50% MT {blk.midpoint}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* AI Pattern & SMC Audit (CONFIRMED vs POSSIBLE) */}
            {detectedPatterns.length > 0 && (
              <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
                  <span>PATTERN &amp; SMC AUDIT</span>
                  <span className="text-[#F5D76E]">
                    {detectedPatterns.filter((p) => p.confirmationStatus === 'CONFIRMED').length} Conf ·{' '}
                    {detectedPatterns.filter((p) => p.confirmationStatus === 'POSSIBLE').length} Poss
                  </span>
                </div>
                <div className="space-y-1.5">
                  {detectedPatterns.slice(0, 6).map((pat) => {
                    const isConfirmed = pat.confirmationStatus === 'CONFIRMED';
                    return (
                      <div
                        key={pat.id}
                        className="rounded border border-[#302719] bg-[#050505] p-2 space-y-1"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold text-[#F5F5F5] leading-tight">
                              {pat.patternName}
                            </div>
                            <div className="text-[9px] font-mono text-[#A6A6A6] mt-0.5 tabular-nums">
                              {pat.category} · {pat.timeframe} · {pat.priceLocation}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold ${
                              isConfirmed
                                ? 'bg-[#00D68F]/15 border-[#00D68F]/40 text-[#00D68F]'
                                : 'bg-[#D4AF37]/15 border-[#D4AF37]/40 text-[#F5D76E]'
                            }`}
                          >
                            {pat.confirmationStatus}
                          </span>
                        </div>
                        <div className="text-[10px] text-[#A6A6A6] leading-snug">{pat.reason}</div>
                        <div className="flex items-center justify-between gap-2 text-[9px] font-mono text-[#D4AF37]">
                          <span className="truncate">Inv: {pat.invalidationCondition}</span>
                          <span className="shrink-0 text-[#8F8F8F]">{pat.detectionTimestamp}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 3-Layer SMC Confluence & Playbook Telemetry */}
            {snap.smcPlaybook && (
              <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
                  <span>3-LAYER SMC PLAYBOOK</span>
                  <span
                    className={
                      snap.smcPlaybook.killzoneStatus.active ? 'text-[#00D68F]' : 'text-[#D4AF37]'
                    }
                  >
                    {snap.smcPlaybook.killzoneStatus.sessionName.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="space-y-1 text-[10px] font-mono">
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">L1 Golden EMA</span>
                    <span className="text-[#F5F5F5] text-right">
                      {snap.smcPlaybook.emaAlignment.replace('_', ' ')}
                    </span>
                  </div>
                  {snap.smcPlaybook.htfSuperZone && (
                    <div className="text-[#00D68F] leading-snug">{snap.smcPlaybook.htfSuperZone}</div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">L2 IDM</span>
                    <span
                      className={
                        snap.smcPlaybook.idmSwept ? 'text-[#00D68F] text-right' : 'text-[#A6A6A6] text-right'
                      }
                    >
                      {snap.smcPlaybook.idmLevel !== null
                        ? `${snap.smcPlaybook.idmLevel} (${snap.smcPlaybook.idmSwept ? 'SWEPT' : 'PENDING'})`
                        : '—'}
                    </span>
                  </div>
                  {snap.smcPlaybook.obFvgOverlapZone && (
                    <div className="flex justify-between gap-2">
                      <span className="text-[#F5D76E]">OB/FVG 50% MT</span>
                      <span className="text-[#F5F5F5] tabular-nums text-right">
                        {snap.smcPlaybook.obFvgOverlapZone.meanThreshold}
                      </span>
                    </div>
                  )}
                  {snap.smcPlaybook.oteZone && (
                    <div className="flex justify-between gap-2">
                      <span className="text-[#F5D76E]">OTE (62–79%)</span>
                      <span
                        className={
                          snap.smcPlaybook.oteZone.inOteBand ? 'text-[#00D68F] text-right' : 'text-[#A6A6A6] text-right'
                        }
                      >
                        {snap.smcPlaybook.oteZone.pullbackPct}% · 70.5% @ {snap.smcPlaybook.oteZone.sweet705}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="text-[#F5D76E]">L3 MACD Shift</span>
                    <span className="text-[#F5F5F5] text-right">
                      {snap.smcPlaybook.macdShift.replace('_SHIFT', '')}
                    </span>
                  </div>
                  <div className="text-[#A6A6A6] leading-snug">
                    Vol: {snap.smcPlaybook.volumeConfirm.detail}
                  </div>
                </div>
                <div className="pt-1 border-t border-[#302719] flex items-center justify-between text-[10px] font-mono">
                  <span className="text-[#A6A6A6]">Pre-Trade Checklist</span>
                  <span className="text-[#F5D76E] font-semibold">
                    {snap.smcPlaybook.preTradeChecklist.filter((x) => x.passed).length}/
                    {snap.smcPlaybook.preTradeChecklist.length} Passed · Min 1:{snap.smcPlaybook.timeframePlaybook.minRR}
                  </span>
                </div>
              </div>
            )}

            {/* Unified Multi-Strategy & Dual Predictive Zones */}
            {(snap.multiStrategyDecision || (snap.predictiveZones && snap.predictiveZones.length > 0)) && (
              <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
                  <span>MULTI-STRATEGY &amp; PREDICTIVE ZONES</span>
                  {snap.multiStrategyDecision && (
                    <span className="text-[#F5D76E] tabular-nums">
                      B {snap.multiStrategyDecision.buyScore} / S {snap.multiStrategyDecision.sellScore}
                    </span>
                  )}
                </div>
                {snap.multiStrategyDecision && (
                  <div className="text-[10px] font-mono space-y-0.5">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#F5D76E]">Primary Strategy</span>
                      <span className="text-[#F5F5F5] text-right truncate">
                        {snap.multiStrategyDecision.strategyName} ({snap.multiStrategyDecision.direction})
                      </span>
                    </div>
                    <div className="text-[9px] text-[#A6A6A6] leading-snug">
                      {snap.multiStrategyDecision.independentStrategies
                        .filter((s) => s.enabled && s.signal !== 'NEUTRAL')
                        .map((s) => `${s.strategyName}: ${s.signal}`)
                        .slice(0, 3)
                        .join(' · ') || 'No independent strategy triggered yet'}
                    </div>
                  </div>
                )}
                {snap.predictiveZones && snap.predictiveZones.length > 0 && (
                  <div className="grid grid-cols-1 gap-1 pt-1 border-t border-[#302719] text-[10px] font-mono tabular-nums">
                    {snap.predictiveZones.map((pz) => (
                      <div
                        key={pz.id}
                        className={`rounded border px-2 py-1 ${
                          pz.direction === 'SELL'
                            ? 'border-[#FF4D5A]/35 bg-[#1B0C0D]'
                            : 'border-[#00D68F]/35 bg-[#091A14]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className={pz.direction === 'SELL' ? 'text-[#FF4D5A] font-bold' : 'text-[#00D68F] font-bold'}>
                            {pz.direction === 'SELL' ? 'UPPER SELL ZONE' : 'LOWER BUY ZONE'}
                          </span>
                          <span className="text-[#F5D76E]">{pz.state.replace(/_/g, ' ')} · 1:{pz.riskReward}</span>
                        </div>
                        <div className="text-[#F5F5F5] text-[9px]">
                          Zone {pz.zoneLow}–{pz.zoneHigh} | SL {pz.stopLoss} | TP2 {pz.tp2}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Indicators Confirmation */}
            <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-1">
              <div className="text-[10px] font-mono text-[#A6A6A6]">INDICATORS &amp; PRICE ACTION</div>
              <div className="grid grid-cols-3 gap-1 font-mono text-[10px]">
                <div>
                  <span className="text-[#A6A6A6]">RSI14 </span>
                  <span className="text-[#F5F5F5]">{snap.rsi14 ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">EMA100 </span>
                  <span className="text-[#F5F5F5]">{snap.ema100 ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">EMA200 </span>
                  <span className="text-[#F5F5F5]">{snap.ema200 ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">EMA500 </span>
                  <span className="text-[#F5F5F5]">{snap.ema500 ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">EMA20 </span>
                  <span className="text-[#F5F5F5]">{snap.ema20 ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[#A6A6A6]">ATR </span>
                  <span className="text-[#F5F5F5]">{snap.atr14 ?? '—'}</span>
                </div>
              </div>
              <div className="text-[10px] text-[#A6A6A6]">
                PA: {snap.structure.candlePatterns.slice(0, 2).join(' · ')}
              </div>
              <div className="space-y-1 pt-1 border-t border-[#302719]">
                <div className="text-[9px] font-mono text-[#A6A6A6]">8-TF ALIGNMENT (1m – 1W)</div>
                <div className="grid grid-cols-4 gap-1 font-mono text-[9px]">
                  {[
                    ['1m', snap.mtfAlignment.tf1m],
                    ['5m', snap.mtfAlignment.tf5m],
                    ['15m', snap.mtfAlignment.tf15m],
                    ['30m', snap.mtfAlignment.tf30m],
                    ['1H', snap.mtfAlignment.tf1h],
                    ['4H', snap.mtfAlignment.tf4h],
                    ['1D', snap.mtfAlignment.tf1d],
                    ['1W', snap.mtfAlignment.tf1w],
                  ].map(([lbl, val]) => {
                    const head = (val || 'N/A').split(' ')[0];
                    const cls =
                      head === 'BULLISH'
                        ? 'text-[#00D68F] border-[#00D68F]/35 bg-[#0B1C16]'
                        : head === 'BEARISH'
                        ? 'text-[#FF4D5A] border-[#FF4D5A]/35 bg-[#1F0B0D]'
                        : 'text-[#A6A6A6] border-[#302719] bg-[#050505]';
                    return (
                      <div key={lbl} className={`rounded border px-1 py-0.5 text-center truncate ${cls}`}>
                        {lbl}:{head.slice(0, 4)}
                      </div>
                    );
                  })}
                </div>
                {snap.mtfAlignment.conflictNote && (
                  <div className="text-[9px] text-[#D4AF37] leading-snug">{snap.mtfAlignment.conflictNote}</div>
                )}
              </div>
            </div>

            {/* Institutional Engine V1-V7, Universal 1000+ Indicators & Predictive Zones */}
            {(snap.institutionalIntelligence || snap.universalIndicators) && (
              <div className="rounded border border-[#302719] bg-[#111111] p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span className="text-[#F5D76E] font-semibold">INSTITUTIONAL ENGINE</span>
                  {snap.institutionalIntelligence && (
                    <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] text-[#F5D76E] font-bold">
                      {snap.institutionalIntelligence.marketRegime.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>

                {snap.institutionalIntelligence && (
                  <>
                    <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono">
                      <div className="rounded bg-[#050505] border border-[#302719] px-2 py-1">
                        <div className="text-[#A6A6A6]">QUALITY</div>
                        <div className="text-[#F5D76E] font-bold tabular-nums">
                          {snap.institutionalIntelligence.setupQualityScore}/100
                        </div>
                      </div>
                      <div className="rounded bg-[#050505] border border-[#302719] px-2 py-1">
                        <div className="text-[#A6A6A6]">CONFID</div>
                        <div className="text-[#F5F5F5] font-bold tabular-nums">
                          {snap.institutionalIntelligence.modelConfidencePct}%
                        </div>
                      </div>
                      <div className="rounded bg-[#050505] border border-[#302719] px-2 py-1">
                        <div className="text-[#A6A6A6]">DATA</div>
                        <div className="text-[#00D68F] font-bold tabular-nums">
                          {snap.institutionalIntelligence.dataQualityScore}/100
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1 text-[10px] font-mono">
                      <div className="flex justify-between gap-2">
                        <span className="text-[#A6A6A6]">BB 6-Setup</span>
                        <span className="text-[#F5F5F5] text-right">
                          {snap.institutionalIntelligence.bollingerSix.activeSetup.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[#A6A6A6]">200 EMA</span>
                        <span className="text-[#F5F5F5] text-right">
                          {snap.institutionalIntelligence.ema200Master.priceVsEma200} ·{' '}
                          {snap.institutionalIntelligence.ema200Master.ema200Slope}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[#A6A6A6]">PA Pullback</span>
                        <span className="text-[#F5F5F5] text-right tabular-nums">
                          {snap.institutionalIntelligence.priceActionPullback.swingSequence}{' '}
                          {snap.institutionalIntelligence.priceActionPullback.retracementPct !== null
                            ? `(${snap.institutionalIntelligence.priceActionPullback.retracementPct}%)`
                            : ''}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[#A6A6A6]">Psychology</span>
                        <span className="text-[#F5D76E] text-right">
                          {snap.institutionalIntelligence.psychology.moodState.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-[#A6A6A6]">News Guard</span>
                        <span
                          className={
                            snap.institutionalIntelligence.newsProtection.riskState === 'SAFE'
                              ? 'text-[#00D68F] text-right'
                              : snap.institutionalIntelligence.newsProtection.riskState === 'CALENDAR_STALE' ||
                                snap.institutionalIntelligence.newsProtection.riskState === 'CALENDAR_UNAVAILABLE'
                              ? 'text-[#F5D76E] text-right font-semibold'
                              : 'text-[#FF4D5A] text-right font-semibold'
                          }
                        >
                          {snap.institutionalIntelligence.newsProtection.riskState.replace(/_/g, ' ')}
                        </span>
                      </div>
                      {snap.institutionalIntelligence.positionSizing && (
                        <div className="flex justify-between gap-2">
                          <span className="text-[#A6A6A6]">1% Risk Size</span>
                          <span className="text-[#F5D76E] text-right tabular-nums">
                            {snap.institutionalIntelligence.positionSizing.recommendedSize}{' '}
                            {snap.institutionalIntelligence.positionSizing.sizeUnitLabel} ($
                            {snap.institutionalIntelligence.positionSizing.riskAmountUsd})
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="pt-1 border-t border-[#302719] text-[10px] font-mono space-y-1">
                      <div className="flex justify-between gap-2">
                        <span className="text-[#A6A6A6]">Heatmap / Flow</span>
                        <span className={snap.marketIntelligence?.available && snap.marketIntelligence.assetProfile === 'CRYPTO' ? 'text-[#00D68F] font-semibold text-right' : 'text-[#F5D76E] text-right'}>
                          {snap.marketIntelligence?.available
                            ? snap.marketIntelligence.assetProfile === 'CRYPTO'
                              ? `CRYPTO LIVE (${snap.marketIntelligence.verdictLabel || snap.marketIntelligence.sentiment})`
                              : `${snap.marketIntelligence.assetProfile || 'FX'} · OB UNAVAILABLE`
                            : 'UNAVAILABLE'}
                        </span>
                      </div>
                      {snap.methodologies?.volumeProfile && (
                        <div className="flex justify-between gap-2 text-[#F5F5F5] tabular-nums">
                          <span className="text-[#A6A6A6]">VP (POC/VAH/VAL)</span>
                          <span className="text-right">
                            {snap.methodologies.volumeProfile.poc} / {snap.methodologies.volumeProfile.vah} / {snap.methodologies.volumeProfile.val}
                          </span>
                        </div>
                      )}
                      {snap.marketIntelligence?.liquidationMap && snap.marketIntelligence.liquidationMap.asymmetry !== 'UNAVAILABLE' && (
                        <div className="flex justify-between gap-2 text-[#A6A6A6]">
                          <span>Est. Liq Map</span>
                          <span className="text-[#F5D76E] text-right">
                            {snap.marketIntelligence.liquidationMap.asymmetry.replace(/_/g, ' ')}
                          </span>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {snap.universalIndicators && (
                  <div className="pt-1 border-t border-[#302719] text-[10px] font-mono space-y-0.5">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#A6A6A6]">
                        {snap.universalIndicators.analyzedCount}/{snap.universalIndicators.registryTotalCount} Indicators
                      </span>
                      <span
                        className={
                          snap.universalIndicators.dominantBias === 'BULLISH'
                            ? 'text-[#00D68F] font-bold tabular-nums'
                            : snap.universalIndicators.dominantBias === 'BEARISH'
                            ? 'text-[#FF4D5A] font-bold tabular-nums'
                            : 'text-[#F5D76E] font-bold tabular-nums'
                        }
                      >
                        {snap.universalIndicators.dominantBias} ({snap.universalIndicators.dedupedScore}/100)
                      </span>
                    </div>
                    <div className="text-[#A6A6A6] tabular-nums">
                      Deduped Groups: {snap.universalIndicators.bullishGroupCount} Bull ·{' '}
                      {snap.universalIndicators.bearishGroupCount} Bear ·{' '}
                      {snap.universalIndicators.neutralGroupCount} Neutral
                    </div>
                  </div>
                )}

                <AiBrainToolsSummaryCard compact />
              </div>
            )}
          </>
        ) : (
          <div className="rounded border border-[#302719] bg-[#111111] p-4 text-center text-[#A6A6A6] space-y-2">
            <ShieldAlert className="w-5 h-5 text-[#D4AF37] mx-auto" />
            <p className="text-xs">Loading live technical snapshot for {symbol} ({timeframe})...</p>
          </div>
        )}
        </div>
      </div>
    </section>
  );
}
