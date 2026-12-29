import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Layers,
  Lock,
  Radar,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  XCircle,
} from 'lucide-react';
import type { MarketInstrument, Timeframe } from '../types/trading';
import { apiFetch } from '../lib/api';

type DataStatus = 'VERIFIED' | 'CONFLICTED' | 'UNAVAILABLE' | 'STALE' | 'FAILED';

interface PreTradeCategory {
  category: string;
  label: string;
  status: DataStatus;
  bias: string;
  score: number | null;
  source: string;
  dataType: string;
  isProxy: boolean;
  timestamp: string | null;
  ageSec: number | null;
  summary: string;
  findings: string[];
  limitations: string[];
  failureReason: string | null;
}

interface EvidenceItem {
  tag: string;
  label: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  weight: number;
  source: string;
  confirmed: boolean;
  detail?: string;
}

interface TradeLevels {
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  originalStopLoss: number;
  tp1: number;
  tp2: number | null;
  tp3: number | null;
  riskRewardTp1: number;
  riskRewardTp2: number | null;
  riskRewardTp3: number | null;
  tp1OnlyMode: boolean;
  valid: boolean;
}

interface EngineReport {
  engineId: string;
  engineName: string;
  enabled: boolean;
  direction: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
  setupState: string;
  bias: string;
  confidenceScore: number;
  isConfirmedOnClosedBar: boolean;
  provisional: boolean;
  levels: TradeLevels | null;
  invalidation: string;
  conflicts: string[];
  missingConditions: string[];
  simpleExplanation: string;
  romanUrduExplanation: string;
  dataQuality: { status: DataStatus; candlesUsed: number; dataType: string; note: string };
  metrics: Record<string, unknown>;
}

interface NewsPlan {
  status: string;
  tp1OnlyModeActive: boolean;
  permanentOriginalStopLoss: number | null;
  slPersistedKey: string | null;
  upcomingHighImpactCount: number;
  countdownSeconds: number | null;
  tradingGuidance: string;
  romanUrduGuidance: string;
  nearestEvent: {
    eventId: string;
    title: string;
    currency: string;
    impact: string;
    category: string;
    phase: string;
    minutesToEvent: number;
    actual: string | null;
    forecast: string | null;
    previous: string | null;
    releaseVerified: boolean;
    surpriseBias: string;
    pairImpactBias: string;
    tp1OnlyRequired: boolean;
  } | null;
}

interface CandidateOpportunity {
  id: string;
  direction: 'BUY' | 'SELL';
  setupStyle: string;
  setupTags: string[];
  isConfirmed: boolean;
  entryPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  originalStopLoss: number;
  tp1: number;
  tp2: number | null;
  tp3: number | null;
  riskRewardTp1: number;
  riskRewardTp2: number | null;
  riskRewardTp3: number | null;
  tp1OnlyMode: boolean;
  confidenceScore: number;
  sourceEngines: string[];
  htfBias: string;
  ltfBias: string;
  marketStructure: string;
  liquiditySummary: string;
  sentimentSummary: string;
  footprintSummary: string;
  emaAlignment: string;
  supportingEvidence: string[];
  conflictingEvidence: string[];
  invalidation: string;
  entryCondition: string;
  riskWarnings: string[];
}

interface FusionReport {
  id: string;
  symbol: string;
  assetClass: string;
  timeframe: Timeframe;
  currentPrice: number;
  generatedAt: string;
  finalDecision: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
  dominantDirection?: 'BUY' | 'SELL';
  executionStatus?: 'CONFIRMED' | 'PENDING CONFIRMATION' | 'INVALID PRICE' | 'RISK BLOCKED';
  setupState: string;
  setupStyle?: string;
  setupTags?: string[];
  entryCondition?: string;
  riskWarnings?: string[];
  candidateOpportunities?: CandidateOpportunity[];
  qualityScore: number;
  bullScore: number;
  bearScore: number;
  netEdge: number;
  historicalWinRatePct: number | null;
  historicalSampleSize: number;
  historicalSourceNote: string;
  levels: TradeLevels | null;
  invalidation: string;
  preTradeGate: {
    overallStatus: 'PASS' | 'WAIT' | 'FAIL';
    strictMode: boolean;
    passedCount: number;
    requiredCount: number;
    categories: PreTradeCategory[];
    blockingCategories: string[];
    proxyWarnings: string[];
    conflictWarnings: string[];
    summary: string;
    romanUrduSummary: string;
  };
  newsPlan: NewsPlan;
  conflictResolution: {
    scenario: string;
    smcDirection: string;
    ictDirection: string;
    otherBuyCount: number;
    otherSellCount: number;
    otherWaitCount: number;
    resolvedDirection: string;
    reason: string;
    romanUrduReason: string;
  };
  engines: Record<string, EngineReport>;
  deduplicatedEvidence: {
    bullish: EvidenceItem[];
    bearish: EvidenceItem[];
    neutral: EvidenceItem[];
    duplicatesRemoved: number;
  };
  activeEngineCount: number;
  agreeingEngines: string[];
  opposingEngines: string[];
  waitingEngines: string[];
  blockingReasons: string[];
  developingTriggers: string[];
  simpleSummary: string;
  romanUrduSummary: string;
  disclaimer: string;
}

interface ScanItem {
  symbol: string;
  assetClass: string;
  timeframe: Timeframe;
  currentPrice: number;
  finalDecision: 'BUY' | 'SELL' | 'WAIT' | 'NO_TRADE';
  dominantDirection?: 'BUY' | 'SELL';
  executionStatus?: 'CONFIRMED' | 'PENDING CONFIRMATION' | 'INVALID PRICE' | 'RISK BLOCKED';
  setupState: string;
  qualityScore: number;
  bullScore: number;
  bearScore: number;
  preTradeStatus: string;
  newsStatus: string;
  riskReward: number | null;
  topReason: string;
  blockingReason: string | null;
}

interface FusionConfig {
  strictPreTradeGate: boolean;
  allowProxyAsVerified: boolean;
  newsTp1OnlyMode: boolean;
  newsPrepMinutes: number;
  newsLockoutPostMinutes: number;
  minRiskReward: number;
  minQualityScoreForEntry: number;
  minConflictGap: number;
  maxDataAgeSec: number;
  enabledEngines: Record<string, boolean>;
  engineWeights: Record<string, number>;
  updatedAt: string;
  updatedBy: string;
}

interface AhFusionPanelProps {
  instruments: MarketInstrument[];
  selectedSymbol: string;
  selectedTimeframe: Timeframe;
  isAdmin: boolean;
  onSymbolChange: (sym: string) => void;
  onTimeframeChange: (tf: Timeframe) => void;
}

const TIMEFRAMES: Timeframe[] = ['5m', '15m', '30m', '1H', '4H', '1D'];

function statusBadgeClass(status: DataStatus | string): string {
  switch (status) {
    case 'VERIFIED':
    case 'PASS':
    case 'BUY':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
    case 'SELL':
    case 'FAILED':
    case 'FAIL':
    case 'NEWS_TP1_ONLY_ACTIVE':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/35';
    case 'CONFLICTED':
    case 'STALE':
    case 'WAIT':
    case 'PRE_EVENT_WATCH':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
    default:
      return 'bg-slate-500/15 text-slate-300 border-slate-500/35';
  }
}

function StatusIcon({ status }: { status: DataStatus | string }) {
  if (status === 'VERIFIED' || status === 'PASS') return <CheckCircle2 className="w-4 h-4 text-emerald-400" />;
  if (status === 'FAILED' || status === 'FAIL') return <XCircle className="w-4 h-4 text-rose-400" />;
  if (status === 'CONFLICTED' || status === 'STALE' || status === 'WAIT') {
    return <AlertTriangle className="w-4 h-4 text-amber-400" />;
  }
  return <ShieldAlert className="w-4 h-4 text-slate-400" />;
}

export default function AhFusionPanel({
  instruments,
  selectedSymbol,
  selectedTimeframe,
  isAdmin,
  onSymbolChange,
  onTimeframeChange,
}: AhFusionPanelProps) {
  const [subTab, setSubTab] = useState<'matrix' | 'scanner' | 'config'>('matrix');
  const [report, setReport] = useState<FusionReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedEngine, setExpandedEngine] = useState<string | null>(null);

  const [scanItems, setScanItems] = useState<ScanItem[]>([]);
  const [scanLoading, setScanLoading] = useState(false);

  const [config, setConfig] = useState<FusionConfig | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState<string | null>(null);

  const loadAnalysis = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiFetch<{ report: FusionReport }>(
          `/api/fusion/analyze?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${encodeURIComponent(selectedTimeframe)}${forceRefresh ? '&refresh=1' : ''}`
        );
        setReport(res.report);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load AH Fusion analysis');
      } finally {
        setLoading(false);
      }
    },
    [selectedSymbol, selectedTimeframe]
  );

  const loadScanner = useCallback(async () => {
    setScanLoading(true);
    try {
      const res = await apiFetch<{ items: ScanItem[] }>(
        `/api/fusion/scan?timeframe=${encodeURIComponent(selectedTimeframe)}&limit=8`
      );
      setScanItems(res.items || []);
    } catch {
      setScanItems([]);
    } finally {
      setScanLoading(false);
    }
  }, [selectedTimeframe]);

  const loadConfig = useCallback(async () => {
    try {
      const res = await apiFetch<{ config: FusionConfig }>('/api/fusion/config');
      setConfig(res.config);
    } catch {
      setConfig(null);
    }
  }, []);

  useEffect(() => {
    void loadAnalysis(false);
  }, [loadAnalysis]);

  useEffect(() => {
    if (subTab === 'scanner' && scanItems.length === 0) void loadScanner();
    if (subTab === 'config' && !config) void loadConfig();
  }, [subTab, scanItems.length, config, loadScanner, loadConfig]);

  const saveConfigPatch = async (patch: Partial<FusionConfig>) => {
    if (!isAdmin) return;
    setSavingConfig(true);
    setConfigMsg(null);
    try {
      const res = await apiFetch<{ config: FusionConfig }>('/api/fusion/config', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setConfig(res.config);
      setConfigMsg('Configuration saved.');
      void loadAnalysis(false);
    } catch (err) {
      setConfigMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingConfig(false);
    }
  };

  const engineList = report ? Object.values(report.engines) : [];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#070b12] text-slate-100 p-4 md:p-5 space-y-4">
      {/* Header Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-[#0d1320] border border-[#d4af37]/25 rounded-xl p-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Layers className="w-5 h-5 text-[#d4af37]" />
            <h1 className="text-lg font-bold tracking-wide text-[#f3d46a]">
              AH FUSION 12-ENGINE INTELLIGENCE
            </h1>
          </div>
          <p className="text-xs text-slate-400">
            Unified 4-category verification gate, independent quantitative engines, News TP1-Only guard, and conflict resolution matrix.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedSymbol}
            onChange={(e) => onSymbolChange(e.target.value)}
            className="bg-[#090e18] border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-100"
          >
            {(instruments.length
              ? instruments
              : [
                  { symbol: 'XAUUSD', name: 'Gold' },
                  { symbol: 'EURUSD', name: 'EUR/USD' },
                  { symbol: 'GBPUSD', name: 'GBP/USD' },
                  { symbol: 'BTCUSDT', name: 'Bitcoin' },
                  { symbol: 'ETHUSDT', name: 'Ethereum' },
                ]
            ).map((inst) => (
              <option key={inst.symbol} value={inst.symbol}>
                {inst.symbol}
              </option>
            ))}
          </select>

          <div className="flex items-center bg-[#090e18] border border-slate-700 rounded-lg p-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`px-2 py-1 text-[11px] font-semibold rounded transition ${
                  selectedTimeframe === tf
                    ? 'bg-[#d4af37] text-black'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadAnalysis(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#d4af37]/15 border border-[#d4af37]/40 text-[#f3d46a] text-xs font-semibold hover:bg-[#d4af37]/25 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
        <button
          type="button"
          onClick={() => setSubTab('matrix')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
            subTab === 'matrix'
              ? 'bg-[#d4af37]/20 border-[#d4af37]/50 text-[#f3d46a]'
              : 'bg-transparent border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          Fusion Matrix
        </button>
        <button
          type="button"
          onClick={() => setSubTab('scanner')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
            subTab === 'scanner'
              ? 'bg-[#d4af37]/20 border-[#d4af37]/50 text-[#f3d46a]'
              : 'bg-transparent border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Radar className="w-3.5 h-3.5" />
          Opportunity Scanner
        </button>
        <button
          type="button"
          onClick={() => setSubTab('config')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
            subTab === 'config'
              ? 'bg-[#d4af37]/20 border-[#d4af37]/50 text-[#f3d46a]'
              : 'bg-transparent border-slate-800 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sliders className="w-3.5 h-3.5" />
          Engine Controls
        </button>
      </div>

      {error && (
        <div className="bg-rose-500/10 border border-rose-500/35 rounded-xl p-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {loading && !report && (
        <div className="bg-[#0d1320] border border-slate-800 rounded-xl p-8 text-center text-sm text-slate-400">
          Evaluating 12 quantitative engines and 4 mandatory data verification gates...
        </div>
      )}

      {/* MATRIX TAB */}
      {subTab === 'matrix' && report && (
        <div className="space-y-4">
          {/* News TP1-Only Banner */}
          {report.newsPlan.status !== 'SAFE' && (
            <div
              className={`rounded-xl border p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-2 ${
                report.newsPlan.tp1OnlyModeActive
                  ? 'bg-rose-500/10 border-rose-500/40'
                  : 'bg-amber-500/10 border-amber-500/35'
              }`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-300" />
                  <span className="text-xs font-bold tracking-wide text-slate-100">
                    NEWS GUARD: {report.newsPlan.status}
                  </span>
                  {report.newsPlan.tp1OnlyModeActive && (
                    <span className="px-2 py-0.5 text-[10px] font-bold rounded border bg-rose-500/20 text-rose-200 border-rose-400/50">
                      TP1-ONLY MODE ACTIVE
                    </span>
                  )}
                  {report.newsPlan.permanentOriginalStopLoss !== null && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold rounded border bg-[#d4af37]/20 text-[#f3d46a] border-[#d4af37]/50">
                      <Lock className="w-3 h-3" />
                      Locked SL: {report.newsPlan.permanentOriginalStopLoss}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-200">{report.newsPlan.tradingGuidance}</p>
                <p className="text-[11px] text-amber-200/90">{report.newsPlan.romanUrduGuidance}</p>
              </div>
              {report.newsPlan.countdownSeconds !== null && report.newsPlan.countdownSeconds > 0 && (
                <div className="shrink-0 bg-black/40 border border-slate-700 rounded-lg px-3 py-1.5 text-center">
                  <div className="text-[10px] text-slate-400">COUNTDOWN</div>
                  <div className="text-sm font-mono font-bold text-[#f3d46a]">
                    {Math.floor(report.newsPlan.countdownSeconds / 60)}m{' '}
                    {String(report.newsPlan.countdownSeconds % 60).padStart(2, '0')}s
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Candidate Opportunities (No Hard Confidence Blocking) */}
          {report.candidateOpportunities && report.candidateOpportunities.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-[#f3d46a]">
                  Identifiable Trade Opportunities ({report.candidateOpportunities.length}) — User Decides Execution
                </h2>
                <span className="text-[10px] text-slate-400">
                  Confidence is informational only · No 65/100 blocking threshold
                </span>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {report.candidateOpportunities.map((opp) => (
                  <div
                    key={opp.id}
                    className={`bg-[#0d1320] border rounded-xl p-4 space-y-2.5 ${
                      opp.direction === 'BUY' ? 'border-emerald-500/35' : 'border-rose-500/35'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`px-2.5 py-0.5 rounded border text-xs font-black ${statusBadgeClass(opp.direction)}`}>
                          {opp.direction}
                        </span>
                        <span className="px-2 py-0.5 text-[10px] font-bold rounded border border-[#d4af37]/40 bg-[#d4af37]/15 text-[#f3d46a]">
                          {opp.setupStyle}
                        </span>
                        <span className={`px-2 py-0.5 text-[10px] font-semibold rounded border ${opp.isConfirmed ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' : 'border-amber-500/40 bg-amber-500/15 text-amber-200'}`}>
                          {opp.isConfirmed ? 'CONFIRMED' : 'DEVELOPING'}
                        </span>
                      </div>
                      <span className="text-xs font-mono font-bold text-[#f3d46a]">
                        Confidence: {opp.confidenceScore}/100
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[10px] font-mono">
                      <div className="bg-black/40 border border-slate-800 rounded p-1.5">
                        <div className="text-slate-400">Entry</div>
                        <div className="font-bold text-slate-100">{opp.entryPrice}</div>
                      </div>
                      <div className="bg-black/40 border border-rose-500/30 rounded p-1.5">
                        <div className="text-rose-300">SL</div>
                        <div className="font-bold text-rose-200">{opp.stopLoss}</div>
                      </div>
                      <div className="bg-black/40 border border-emerald-500/30 rounded p-1.5">
                        <div className="text-emerald-300">TP1 ({opp.riskRewardTp1}R)</div>
                        <div className="font-bold text-emerald-200">{opp.tp1}</div>
                      </div>
                      <div className="bg-black/40 border border-slate-800 rounded p-1.5">
                        <div className="text-slate-400">TP2</div>
                        <div className="font-bold text-slate-200">{opp.tp2 ?? 'TP1-ONLY'}</div>
                      </div>
                      <div className="bg-black/40 border border-slate-800 rounded p-1.5">
                        <div className="text-slate-400">TP3</div>
                        <div className="font-bold text-slate-200">{opp.tp3 ?? 'TP1-ONLY'}</div>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-200 bg-black/25 border border-slate-800/80 rounded-lg px-2.5 py-1.5">
                      <span className="text-[#f3d46a] font-semibold">Trigger: </span>
                      {opp.entryCondition}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[10px] text-slate-300">
                      <div>HTF Bias: <strong className="text-slate-100">{opp.htfBias}</strong></div>
                      <div>LTF Bias: <strong className="text-slate-100">{opp.ltfBias}</strong></div>
                    </div>

                    <div className="space-y-1 text-[10px] text-slate-400 border-t border-slate-800/80 pt-2">
                      <div><strong className="text-slate-300">Structure:</strong> {opp.marketStructure}</div>
                      <div><strong className="text-slate-300">EMA:</strong> {opp.emaAlignment}</div>
                      <div><strong className="text-slate-300">Liquidity:</strong> {opp.liquiditySummary}</div>
                      <div><strong className="text-slate-300">Sentiment:</strong> {opp.sentimentSummary}</div>
                      <div><strong className="text-slate-300">Footprint:</strong> {opp.footprintSummary}</div>
                      <div><strong className="text-slate-300">Invalidation:</strong> {opp.invalidation}</div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px] border-t border-slate-800/80 pt-2">
                      <div>
                        <div className="font-bold text-emerald-300 mb-0.5">Supporting Evidence</div>
                        {opp.supportingEvidence.length > 0 ? (
                          <ul className="space-y-0.5 text-slate-300">
                            {opp.supportingEvidence.slice(0, 4).map((e, i) => <li key={i}>• {e}</li>)}
                          </ul>
                        ) : <span className="text-slate-500">Developing</span>}
                      </div>
                      <div>
                        <div className="font-bold text-rose-300 mb-0.5">Conflicting Evidence</div>
                        {opp.conflictingEvidence.length > 0 ? (
                          <ul className="space-y-0.5 text-slate-300">
                            {opp.conflictingEvidence.slice(0, 4).map((e, i) => <li key={i}>• {e}</li>)}
                          </ul>
                        ) : <span className="text-slate-500">None flagged</span>}
                      </div>
                    </div>

                    {opp.riskWarnings.length > 0 && (
                      <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-2 text-[10px] text-amber-200 space-y-0.5">
                        <div className="font-bold">Risk Warnings</div>
                        {opp.riskWarnings.map((w, i) => <div key={i}>• {w}</div>)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Decision Overview */}
          <div className="grid grid-cols-1 xl:grid-cols-4 gap-3">
            <div className="xl:col-span-2 bg-[#0d1320] border border-[#d4af37]/30 rounded-xl p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`px-3 py-1 rounded-lg border text-sm font-black tracking-wide ${statusBadgeClass(
                      report.dominantDirection || (report.finalDecision === 'SELL' ? 'SELL' : 'BUY')
                    )}`}
                  >
                    {report.dominantDirection || (report.finalDecision === 'SELL' ? 'SELL' : 'BUY')}
                  </span>
                  {report.executionStatus && (
                    <span
                      className={`px-2 py-0.5 text-[10px] font-bold rounded border ${
                        report.executionStatus === 'CONFIRMED'
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                          : report.executionStatus === 'RISK BLOCKED' || report.executionStatus === 'INVALID PRICE'
                          ? 'border-rose-500/50 bg-rose-500/15 text-rose-300'
                          : 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {report.executionStatus}
                    </span>
                  )}
                  <span className="text-xs font-mono text-slate-300">
                    {report.symbol} • {report.timeframe} • {report.currentPrice}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {report.setupStyle && (
                    <span className="px-2 py-0.5 text-[10px] font-bold rounded border border-[#d4af37]/40 bg-[#d4af37]/15 text-[#f3d46a]">
                      {report.setupStyle}
                    </span>
                  )}
                  <span className="px-2 py-0.5 text-[10px] font-semibold rounded border border-slate-700 bg-slate-900 text-slate-300">
                    State: {report.setupState}
                  </span>
                </div>
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">{report.simpleSummary}</p>
              <p className="text-[11px] text-[#f3d46a]/90">{report.romanUrduSummary}</p>
              {report.levels && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 text-[11px] font-mono">
                  <div className="bg-black/35 border border-slate-800 rounded p-2">
                    <div className="text-slate-400">Entry</div>
                    <div className="font-bold text-slate-100">{report.levels.entryPrice}</div>
                  </div>
                  <div className="bg-black/35 border border-rose-500/30 rounded p-2">
                    <div className="text-rose-300">SL (Orig)</div>
                    <div className="font-bold text-rose-200">{report.levels.stopLoss}</div>
                  </div>
                  <div className="bg-black/35 border border-emerald-500/30 rounded p-2">
                    <div className="text-emerald-300">TP1 (RR {report.levels.riskRewardTp1})</div>
                    <div className="font-bold text-emerald-200">{report.levels.tp1}</div>
                  </div>
                  <div className="bg-black/35 border border-slate-800 rounded p-2">
                    <div className="text-slate-400">TP2</div>
                    <div className="font-bold text-slate-200">
                      {report.levels.tp2 ?? 'TP1-ONLY'}
                    </div>
                  </div>
                  <div className="bg-black/35 border border-slate-800 rounded p-2">
                    <div className="text-slate-400">TP3</div>
                    <div className="font-bold text-slate-200">
                      {report.levels.tp3 ?? 'TP1-ONLY'}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="bg-[#0d1320] border border-slate-800 rounded-xl p-4 space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Rule-Based Quality Score
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-black text-[#f3d46a]">{report.qualityScore}</span>
                <span className="text-xs text-slate-400">/ 100 (NOT win probability)</span>
              </div>
              <div className="text-[11px] text-slate-300 flex items-center justify-between">
                <span className="text-emerald-300">Bull: {report.bullScore}</span>
                <span className="text-rose-300">Bear: {report.bearScore}</span>
                <span className="text-slate-300">Net: {report.netEdge}</span>
              </div>
              <div className="pt-1 border-t border-slate-800 text-[11px] text-slate-400">
                Backtest Win Rate:{' '}
                <span className="font-semibold text-slate-200">
                  {report.historicalWinRatePct !== null
                    ? `${report.historicalWinRatePct}% (n=${report.historicalSampleSize})`
                    : 'N/A — no sample >=10 trades'}
                </span>
              </div>
            </div>

            <div className="bg-[#0d1320] border border-slate-800 rounded-xl p-4 space-y-1.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Conflict Matrix
              </div>
              <div className="text-xs font-bold text-slate-100">
                {report.conflictResolution.scenario}
              </div>
              <div className="text-[11px] text-slate-300 space-y-0.5">
                <div>SMC: <strong>{report.conflictResolution.smcDirection}</strong> • ICT: <strong>{report.conflictResolution.ictDirection}</strong></div>
                <div>Others: {report.conflictResolution.otherBuyCount} BUY / {report.conflictResolution.otherSellCount} SELL / {report.conflictResolution.otherWaitCount} WAIT</div>
                <div>Dedup Removed: {report.deduplicatedEvidence.duplicatesRemoved} overlapping tags</div>
              </div>
              <div className="text-[11px] text-slate-400 pt-1">
                {report.invalidation}
              </div>
            </div>
          </div>

          {/* 4-Category Pre-Trade Verification Gate */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#f3d46a]">
                Mandatory 4-Category Pre-Trade Verification Gate ({report.preTradeGate.passedCount}/4)
              </h2>
              <span className={`px-2 py-0.5 text-[10px] font-bold rounded border ${statusBadgeClass(report.preTradeGate.overallStatus)}`}>
                GATE: {report.preTradeGate.overallStatus}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
              {report.preTradeGate.categories.map((cat) => (
                <div
                  key={cat.category}
                  className="bg-[#0d1320] border border-slate-800 rounded-xl p-3.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <StatusIcon status={cat.status} />
                      <span className="text-xs font-bold text-slate-100">{cat.label}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {cat.isProxy && (
                        <span className="px-1.5 py-0.5 text-[9px] font-bold rounded border border-amber-500/40 bg-amber-500/15 text-amber-200">
                          PROXY
                        </span>
                      )}
                      <span className={`px-1.5 py-0.5 text-[9px] font-bold rounded border ${statusBadgeClass(cat.status)}`}>
                        {cat.status}
                      </span>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-300">{cat.summary}</div>
                  <div className="text-[10px] text-slate-400">
                    Bias: <strong className="text-slate-200">{cat.bias}</strong> • Type: {cat.dataType}
                  </div>
                  {cat.findings.length > 0 && (
                    <ul className="space-y-0.5 text-[10px] text-slate-400 border-t border-slate-800/80 pt-1.5">
                      {cat.findings.slice(0, 3).map((f, idx) => (
                        <li key={idx}>• {f}</li>
                      ))}
                    </ul>
                  )}
                  {cat.limitations.length > 0 && (
                    <div className="text-[10px] text-amber-300/80 italic">{cat.limitations[0]}</div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Developing Triggers / Blocking Reasons */}
          {(report.blockingReasons.length > 0 || report.developingTriggers.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {report.blockingReasons.length > 0 && (
                <div className="bg-[#0d1320] border border-rose-500/30 rounded-xl p-3.5 space-y-1.5">
                  <div className="text-xs font-bold text-rose-300">Active Blocking Reasons</div>
                  <ul className="space-y-1 text-[11px] text-slate-300">
                    {report.blockingReasons.map((r, i) => (
                      <li key={i}>• {r}</li>
                    ))}
                  </ul>
                </div>
              )}
              {report.developingTriggers.length > 0 && (
                <div className="bg-[#0d1320] border border-amber-500/30 rounded-xl p-3.5 space-y-1.5">
                  <div className="text-xs font-bold text-amber-300">Developing Triggers Needed</div>
                  <ul className="space-y-1 text-[11px] text-slate-300">
                    {report.developingTriggers.map((t, i) => (
                      <li key={i}>• {t}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* 12-Engine Comparison Matrix */}
          <div className="space-y-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#f3d46a]">
              Independent Quantitative Engines Matrix ({report.activeEngineCount}/12 active)
            </h2>
            <div className="space-y-2">
              {engineList.map((eng) => {
                const isOpen = expandedEngine === eng.engineId;
                return (
                  <div
                    key={eng.engineId}
                    className={`bg-[#0d1320] border rounded-xl overflow-hidden ${
                      eng.enabled ? 'border-slate-800' : 'border-slate-900 opacity-60'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedEngine(isOpen ? null : eng.engineId)}
                      className="w-full px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-slate-800/30 transition"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={`px-2 py-0.5 text-[10px] font-bold rounded border ${statusBadgeClass(eng.direction)}`}>
                          {eng.enabled ? eng.direction : 'OFF'}
                        </span>
                        <span className="text-xs font-bold text-slate-100 truncate">
                          {eng.engineName}
                        </span>
                        <span className="text-[10px] text-slate-400 font-mono hidden sm:inline">
                          [{eng.setupState}]
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-[11px]">
                        <span className="text-slate-400">
                          Bias: <strong className="text-slate-200">{eng.bias}</strong>
                        </span>
                        <span className="font-mono text-[#f3d46a]">Q:{eng.confidenceScore}</span>
                        {isOpen ? (
                          <ChevronUp className="w-4 h-4 text-slate-400" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                    </button>
                    {isOpen && (
                      <div className="border-t border-slate-800 px-3.5 py-3 bg-[#090e18] space-y-2 text-[11px]">
                        <p className="text-slate-200">{eng.simpleExplanation}</p>
                        <p className="text-[#f3d46a]/90">{eng.romanUrduExplanation}</p>
                        <div className="text-slate-400">
                          Invalidation: <span className="text-slate-200">{eng.invalidation}</span>
                        </div>
                        {eng.missingConditions.length > 0 && (
                          <div className="text-amber-300/90">
                            Missing: {eng.missingConditions.join(' • ')}
                          </div>
                        )}
                        {eng.conflicts.length > 0 && (
                          <div className="text-rose-300/90">
                            Conflicts: {eng.conflicts.join(' • ')}
                          </div>
                        )}
                        <div className="text-[10px] text-slate-500">
                          Data: {eng.dataQuality.status} ({eng.dataQuality.dataType}, {eng.dataQuality.candlesUsed} bars) — {eng.dataQuality.note}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="text-[10px] text-slate-500 border-t border-slate-800/80 pt-3">
            {report.disclaimer}
          </div>
        </div>
      )}

      {/* SCANNER TAB */}
      {subTab === 'scanner' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#f3d46a]">
              Multi-Asset Opportunity Scanner ({selectedTimeframe})
            </h2>
            <button
              type="button"
              onClick={() => void loadScanner()}
              disabled={scanLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#d4af37]/15 border border-[#d4af37]/40 text-xs text-[#f3d46a]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanLoading ? 'animate-spin' : ''}`} />
              Scan Markets
            </button>
          </div>
          {scanLoading ? (
            <div className="bg-[#0d1320] border border-slate-800 rounded-xl p-6 text-center text-xs text-slate-400">
              Scanning live instruments through all 12 engines...
            </div>
          ) : (
            <div className="overflow-x-auto bg-[#0d1320] border border-slate-800 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Symbol</th>
                    <th className="px-3 py-2.5">Decision</th>
                    <th className="px-3 py-2.5">Quality</th>
                    <th className="px-3 py-2.5">Bull / Bear</th>
                    <th className="px-3 py-2.5">Pre-Trade</th>
                    <th className="px-3 py-2.5">News</th>
                    <th className="px-3 py-2.5">R:R</th>
                    <th className="px-3 py-2.5">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {scanItems.map((item) => (
                    <tr
                      key={item.symbol}
                      onClick={() => {
                        onSymbolChange(item.symbol);
                        setSubTab('matrix');
                      }}
                      className="cursor-pointer hover:bg-slate-800/40"
                    >
                      <td className="px-3 py-2.5 font-bold text-slate-100">{item.symbol}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`px-2 py-0.5 text-[10px] font-bold rounded border ${statusBadgeClass(
                              item.dominantDirection || (item.finalDecision === 'SELL' ? 'SELL' : 'BUY')
                            )}`}
                          >
                            {item.dominantDirection || (item.finalDecision === 'SELL' ? 'SELL' : 'BUY')}
                          </span>
                          {item.executionStatus && (
                            <span className="px-1.5 py-0.5 text-[9px] font-mono rounded border border-slate-700 bg-slate-900 text-slate-300">
                              {item.executionStatus}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[#f3d46a]">{item.qualityScore}</td>
                      <td className="px-3 py-2.5 font-mono text-[11px]">
                        <span className="text-emerald-300">{item.bullScore}</span> /{' '}
                        <span className="text-rose-300">{item.bearScore}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`px-1.5 py-0.5 text-[10px] rounded border ${statusBadgeClass(item.preTradeStatus)}`}>
                          {item.preTradeStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-[10px] text-slate-300">{item.newsStatus}</td>
                      <td className="px-3 py-2.5 font-mono text-slate-200">
                        {item.riskReward ?? '—'}
                      </td>
                      <td className="px-3 py-2.5 text-[11px] text-slate-400 max-w-xs truncate">
                        {item.blockingReason || item.topReason}
                      </td>
                    </tr>
                  ))}
                  {scanItems.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                        Click Scan Markets to evaluate all core instruments.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* CONFIG TAB */}
      {subTab === 'config' && (
        <div className="bg-[#0d1320] border border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#f3d46a]">
                AH Fusion Configuration
              </h2>
              <p className="text-[11px] text-slate-400">
                {isAdmin
                  ? 'Changes persist server-side and immediately apply to live analysis.'
                  : 'Read-only view. Sign in as Admin to modify engine rules.'}
              </p>
            </div>
            {configMsg && <span className="text-xs text-emerald-300">{configMsg}</span>}
          </div>

          {config ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <label className="flex items-center justify-between bg-[#090e18] border border-slate-800 rounded-lg p-3 text-xs">
                  <span>Strict 4-Category Pre-Trade Gate</span>
                  <input
                    type="checkbox"
                    disabled={!isAdmin || savingConfig}
                    checked={config.strictPreTradeGate}
                    onChange={(e) => void saveConfigPatch({ strictPreTradeGate: e.target.checked })}
                  />
                </label>
                <label className="flex items-center justify-between bg-[#090e18] border border-slate-800 rounded-lg p-3 text-xs">
                  <span>Allow Labeled Proxies (OTC FX)</span>
                  <input
                    type="checkbox"
                    disabled={!isAdmin || savingConfig}
                    checked={config.allowProxyAsVerified}
                    onChange={(e) => void saveConfigPatch({ allowProxyAsVerified: e.target.checked })}
                  />
                </label>
                <label className="flex items-center justify-between bg-[#090e18] border border-slate-800 rounded-lg p-3 text-xs">
                  <span>News TP1-Only & SL Lock Mode</span>
                  <input
                    type="checkbox"
                    disabled={!isAdmin || savingConfig}
                    checked={config.newsTp1OnlyMode}
                    onChange={(e) => void saveConfigPatch({ newsTp1OnlyMode: e.target.checked })}
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="bg-[#090e18] border border-slate-800 rounded-lg p-3">
                  <div className="text-slate-400 text-[10px]">Min Risk / Reward</div>
                  <div className="font-mono font-bold text-[#f3d46a]">{config.minRiskReward}</div>
                </div>
                <div className="bg-[#090e18] border border-slate-800 rounded-lg p-3">
                  <div className="text-slate-400 text-[10px]">Min Quality Score</div>
                  <div className="font-mono font-bold text-[#f3d46a]">{config.minQualityScoreForEntry}</div>
                </div>
                <div className="bg-[#090e18] border border-slate-800 rounded-lg p-3">
                  <div className="text-slate-400 text-[10px]">News Prep Window</div>
                  <div className="font-mono font-bold text-[#f3d46a]">T-{config.newsPrepMinutes}m</div>
                </div>
                <div className="bg-[#090e18] border border-slate-800 rounded-lg p-3">
                  <div className="text-slate-400 text-[10px]">Conflict Gap Min</div>
                  <div className="font-mono font-bold text-[#f3d46a]">{config.minConflictGap}</div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-bold text-slate-300">Individual Engine Toggles</div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {Object.entries(config.enabledEngines).map(([id, enabled]) => (
                    <label
                      key={id}
                      className="flex items-center justify-between bg-[#090e18] border border-slate-800 rounded-lg px-3 py-2 text-[11px]"
                    >
                      <span className="font-mono text-slate-200">{id}</span>
                      <input
                        type="checkbox"
                        disabled={!isAdmin || savingConfig}
                        checked={enabled}
                        onChange={(e) =>
                          void saveConfigPatch({
                            enabledEngines: { ...config.enabledEngines, [id]: e.target.checked },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-xs text-slate-400">Loading configuration...</div>
          )}
        </div>
      )}
    </div>
  );
}
