import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Clock,
  Layers,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  WifiOff,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { APP_THEME_CHANGE_EVENT, loadAppThemeMode, type AppThemeMode } from '../lib/appTheme';
import type { FootprintAnalysisSummary, FootprintCandle } from '../types/institutionalLiquidity';

interface FootprintChartPanelProps {
  title?: string;
  initialSymbol: string;
  initialTimeframe?: string;
  symbols: string[];
  mode: 'CRYPTO' | 'FOREX';
  onSymbolChange?: (symbol: string) => void;
}

const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1H', '4H', '1D'] as const;
const BACKOFF_SCHEDULE_MS = [2000, 5000, 10000, 20000, 30000] as const;

type UiFreshnessState =
  | 'CONNECTING'
  | 'LIVE'
  | 'DELAYED'
  | 'STALE'
  | 'EXPIRED'
  | 'WEEKEND_CLOSED'
  | 'UNAVAILABLE';

type AnalyticsTab = 'OVERVIEW' | 'CANDLES' | 'DISCLOSURE';

function fmtVol(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  if (abs >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function fmtPrice(p: number, symbol: string): string {
  if (!Number.isFinite(p)) return '—';
  if (symbol.includes('JPY')) return p.toFixed(3);
  if (p >= 1000) return p.toFixed(2);
  if (p >= 10) return p.toFixed(3);
  if (p >= 1) return p.toFixed(5);
  return p.toFixed(6);
}

export default function FootprintChartPanel({
  title,
  initialSymbol,
  initialTimeframe = '15m',
  symbols,
  mode,
  onSymbolChange,
}: FootprintChartPanelProps) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [timeframe, setTimeframe] = useState<string>(initialTimeframe);
  const [themeMode, setThemeMode] = useState<AppThemeMode>(() => loadAppThemeMode());
  const [data, setData] = useState<FootprintAnalysisSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);

  // Freshness & exponential backoff state
  const [lastUpdatedMs, setLastUpdatedMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [nextRetryAtMs, setNextRetryAtMs] = useState<number | null>(null);

  // Scrollable Analytics panel below chart
  const [analyticsExpanded, setAnalyticsExpanded] = useState(true);
  const [analyticsTab, setAnalyticsTab] = useState<AnalyticsTab>('OVERVIEW');

  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const hasDataRef = useRef(false);

  useEffect(() => {
    hasDataRef.current = Boolean(data);
  }, [data]);

  useEffect(() => {
    const onTheme = (e: Event) => {
      const next = (e as CustomEvent<AppThemeMode>).detail;
      setThemeMode(next || loadAppThemeMode());
    };
    window.addEventListener(APP_THEME_CHANGE_EVENT, onTheme);
    return () => window.removeEventListener(APP_THEME_CHANGE_EVENT, onTheme);
  }, []);

  useEffect(() => {
    setSymbol(initialSymbol);
  }, [initialSymbol]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  // 1-second precision clock for live freshness classification (0-5s, 5-15s, 15-60s, >60s)
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const clearScheduledRetry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setNextRetryAtMs(null);
  }, []);

  const fetchFootprint = useCallback(
    async (force = false, currentAttempt = 0) => {
      clearScheduledRetry();
      if (force) setRefreshing(true);
      else if (!hasDataRef.current) setLoading(true);

      try {
        const res = await apiFetch<FootprintAnalysisSummary>(
          `/api/footprint?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}&limit=28${
            force ? '&refresh=1' : ''
          }`
        );
        const now = Date.now();
        setData(res);
        setNowMs(now);

        if (res.status === 'UNAVAILABLE' || !res.candles?.length) {
          const msg = res.limitations?.[0] || 'Footprint data unavailable.';
          setError(msg);
          if (res.freshness !== 'WEEKEND_CLOSED') {
            const delay = BACKOFF_SCHEDULE_MS[Math.min(currentAttempt, BACKOFF_SCHEDULE_MS.length - 1)];
            const nextAttempt = currentAttempt + 1;
            setRetryAttempt(nextAttempt);
            setNextRetryAtMs(now + delay);
            retryTimerRef.current = window.setTimeout(() => {
              void fetchFootprint(true, nextAttempt);
            }, delay);
          } else {
            setRetryAttempt(0);
          }
        } else {
          setError('');
          setRetryAttempt(0);
          setLastUpdatedMs(res.dataUpdatedAtMs || now);
        }
      } catch (err) {
        const now = Date.now();
        setError(err instanceof Error ? err.message : 'Unable to fetch footprint data.');
        const delay = BACKOFF_SCHEDULE_MS[Math.min(currentAttempt, BACKOFF_SCHEDULE_MS.length - 1)];
        const nextAttempt = currentAttempt + 1;
        setRetryAttempt(nextAttempt);
        setNextRetryAtMs(now + delay);
        retryTimerRef.current = window.setTimeout(() => {
          void fetchFootprint(true, nextAttempt);
        }, delay);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [symbol, timeframe, clearScheduledRetry]
  );

  useEffect(() => {
    setRetryAttempt(0);
    void fetchFootprint(false, 0);
    return () => {
      clearScheduledRetry();
    };
  }, [fetchFootprint, clearScheduledRetry]);

  // 5-second live polling while healthy & autoRefresh is ON (keeps active market in 0-5s LIVE)
  useEffect(() => {
    if (!autoRefresh || retryAttempt > 0) return;
    if (data?.marketHoursStatus === 'WEEKEND_CLOSED') return;
    const t = window.setInterval(() => {
      void fetchFootprint(true, 0);
    }, 5000);
    return () => window.clearInterval(t);
  }, [autoRefresh, retryAttempt, data?.marketHoursStatus, fetchFootprint]);

  // Scroll horizontally to newest candle when instrument/timeframe switches
  useEffect(() => {
    const el = scrollWrapRef.current;
    if (el && data?.candles?.length) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [data?.symbol, data?.timeframe, data?.candles?.length]);

  const maxLevelVol = useMemo(() => {
    let m = 1;
    for (const c of data?.candles || []) {
      for (const lv of c.price_levels) {
        if (lv.bid_volume > m) m = lv.bid_volume;
        if (lv.ask_volume > m) m = lv.ask_volume;
      }
    }
    return m;
  }, [data?.candles]);

  const dataAgeSec = useMemo(() => {
    if (!lastUpdatedMs) return null;
    return Math.max(0, Math.floor((nowMs - lastUpdatedMs) / 1000));
  }, [lastUpdatedMs, nowMs]);

  const freshnessState: UiFreshnessState = useMemo(() => {
    if (loading && !data) return 'CONNECTING';
    if (data?.marketHoursStatus === 'WEEKEND_CLOSED' || data?.freshness === 'WEEKEND_CLOSED') {
      return 'WEEKEND_CLOSED';
    }
    if (!data || !data.candles?.length) return 'UNAVAILABLE';
    if (error && retryAttempt > 0) {
      return dataAgeSec !== null && dataAgeSec > 60 ? 'EXPIRED' : 'STALE';
    }
    if (dataAgeSec === null) return 'CONNECTING';
    if (dataAgeSec <= 5) return 'LIVE';
    if (dataAgeSec <= 15) return 'DELAYED';
    if (dataAgeSec <= 60) return 'STALE';
    return 'EXPIRED';
  }, [loading, data, error, retryAttempt, dataAgeSec]);

  const liveSignalsExpired =
    freshnessState === 'EXPIRED' ||
    freshnessState === 'UNAVAILABLE' ||
    freshnessState === 'WEEKEND_CLOSED';

  const retryCountdownSec =
    nextRetryAtMs !== null ? Math.max(0, Math.ceil((nextRetryAtMs - nowMs) / 1000)) : null;

  const handleSymbolPick = (next: string) => {
    setSymbol(next);
    onSymbolChange?.(next);
  };

  const colWidth = Math.round(172 * zoom);
  const isLight = themeMode === 'light';
  const isEstimated = data ? data.isEstimated : mode === 'FOREX';

  const freshnessBadge = useMemo(() => {
    switch (freshnessState) {
      case 'LIVE':
        return {
          label: `LIVE · ${dataAgeSec ?? 0}s`,
          cls: isLight
            ? 'border-emerald-600/40 bg-emerald-50 text-emerald-800'
            : 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]',
          dot: 'bg-[#00D68F]',
        };
      case 'DELAYED':
        return {
          label: `DELAYED DATA · ${dataAgeSec ?? 0}s`,
          cls: isLight
            ? 'border-amber-600/45 bg-amber-50 text-amber-800'
            : 'border-[#F59E0B]/60 bg-[#231707] text-[#FBBF24]',
          dot: 'bg-[#F59E0B]',
        };
      case 'STALE':
        return {
          label: `STALE DATA · ${dataAgeSec ?? 0}s`,
          cls: isLight
            ? 'border-orange-600/50 bg-orange-50 text-orange-800'
            : 'border-[#F97316]/70 bg-[#261106] text-[#FB923C]',
          dot: 'bg-[#F97316]',
        };
      case 'EXPIRED':
        return {
          label: `EXPIRED (HISTORICAL) · ${dataAgeSec ?? 0}s`,
          cls: isLight
            ? 'border-rose-600/50 bg-rose-50 text-rose-800'
            : 'border-[#FF4D5A]/65 bg-[#2A0E12] text-[#FF4D5A]',
          dot: 'bg-[#FF4D5A]',
        };
      case 'WEEKEND_CLOSED':
        return {
          label: 'MARKET CLOSED (WEEKEND · HISTORICAL)',
          cls: isLight
            ? 'border-slate-400 bg-slate-100 text-slate-700'
            : 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]',
          dot: 'bg-[#D4AF37]',
        };
      case 'CONNECTING':
        return {
          label: 'CONNECTING',
          cls: isLight
            ? 'border-amber-500/40 bg-amber-50 text-amber-800'
            : 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]',
          dot: 'bg-[#D4AF37]',
        };
      default:
        return {
          label: 'UNAVAILABLE',
          cls: isLight
            ? 'border-rose-600/50 bg-rose-50 text-rose-800'
            : 'border-[#FF4D5A]/60 bg-[#2A0E12] text-[#FF4D5A]',
          dot: 'bg-[#FF4D5A]',
        };
    }
  }, [freshnessState, dataAgeSec, isLight]);

  const cardSurface = isLight
    ? 'border-[#D4AF37]/40 bg-[#FFFFFF] text-[#1A1710]'
    : 'border-[#302719] bg-[#0D0D0D] text-[#F5F5F5]';
  const subSurface = isLight
    ? 'border-[#D4AF37]/30 bg-[#FAF8F3]'
    : 'border-[#302719] bg-[#050505]';
  const mutedText = isLight ? 'text-[#5C513D]' : 'text-[#A6A6A6]';
  const goldText = isLight ? 'text-[#8A6708]' : 'text-[#F5D76E]';

  const biasTone = liveSignalsExpired
    ? mutedText
    : data?.entryEvidenceBias === 'BULLISH'
    ? 'text-[#00D68F]'
    : data?.entryEvidenceBias === 'BEARISH'
    ? 'text-[#FF4D5A]'
    : goldText;

  return (
    <div
      className={
        isFullscreen
          ? `fixed inset-0 z-[95] overflow-y-auto p-2.5 sm:p-4 space-y-3 ${
              isLight ? 'bg-[#F8F5EC]' : 'bg-[#050505]'
            }`
          : 'space-y-3'
      }
    >
      {/* Institutional Single-Instrument Header Bar */}
      <div className={`rounded-xl border p-3 sm:p-3.5 space-y-2.5 ${cardSurface}`}>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Activity className="w-4 h-4 text-[#D4AF37] shrink-0" />
            <h2 className={`font-display text-sm sm:text-base font-bold tracking-tight ${goldText}`}>
              {title || (mode === 'FOREX' ? 'FOREX & METALS FOOTPRINT' : 'CRYPTO EXECUTED FOOTPRINT')}
            </h2>

            {/* Single-Instrument Focus Selector */}
            <select
              value={symbol}
              onChange={(e) => handleSymbolPick(e.target.value)}
              aria-label="Footprint Instrument"
              className={`h-7 px-2 rounded border font-mono text-xs font-bold focus:outline-none focus:border-[#D4AF37] cursor-pointer ${subSurface} ${goldText}`}
            >
              {symbols.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            {/* Timeframe Switcher */}
            <div className="flex items-center gap-1 overflow-x-auto">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`h-7 px-2 rounded border font-mono text-[10px] font-semibold cursor-pointer transition-colors ${
                    timeframe === tf
                      ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                      : `${subSurface} ${mutedText} hover:border-[#D4AF37]/60`
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>

            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-mono text-[10px] font-semibold ${freshnessBadge.cls}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${freshnessBadge.dot}`} />
              <span>{freshnessBadge.label}</span>
            </span>

            <span
              className={`px-2 py-0.5 rounded border font-mono text-[10px] font-semibold ${
                isEstimated
                  ? isLight
                    ? 'border-[#D4AF37]/50 bg-[#FEF9E7] text-[#8A6708]'
                    : 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]'
                  : isLight
                  ? 'border-emerald-600/40 bg-emerald-50 text-emerald-800'
                  : 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
              }`}
            >
              {isEstimated ? 'ESTIMATED TICK-VOL (OTC)' : 'REAL EXECUTED TAPE'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`h-7 px-2 rounded border cursor-pointer ${
                autoRefresh
                  ? isLight
                    ? 'border-emerald-600/40 bg-emerald-50 text-emerald-800 font-semibold'
                    : 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                  : `${subSurface} ${mutedText}`
              }`}
            >
              Live Poll {autoRefresh ? '5s' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => void fetchFootprint(true, 0)}
              disabled={refreshing}
              className={`h-7 px-2.5 rounded border hover:border-[#D4AF37] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${subSurface}`}
            >
              <RefreshCw className={`w-3 h-3 text-[#D4AF37] ${refreshing ? 'animate-spin' : ''}`} />
              <span>{retryAttempt > 0 ? 'Reconnect' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.7, Number((z - 0.15).toFixed(2))))}
              title="Zoom Out"
              className={`h-7 w-7 rounded border hover:border-[#D4AF37] flex items-center justify-center cursor-pointer ${subSurface}`}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.65, Number((z + 0.15).toFixed(2))))}
              title="Zoom In"
              className={`h-7 w-7 rounded border hover:border-[#D4AF37] flex items-center justify-center cursor-pointer ${subSurface}`}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setIsFullscreen((v) => !v)}
              title={isFullscreen ? 'Exit Full Screen' : 'Full Screen Footprint'}
              className={`h-7 px-2 rounded border hover:border-[#D4AF37] inline-flex items-center gap-1 cursor-pointer ${subSurface} ${goldText}`}
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{isFullscreen ? 'Exit Full' : 'Full Screen'}</span>
            </button>
          </div>
        </div>

        {/* Contextual Freshness / Backoff / Market-Hours / Gap Banners */}
        {(freshnessState === 'STALE' ||
          freshnessState === 'EXPIRED' ||
          freshnessState === 'WEEKEND_CLOSED' ||
          retryAttempt > 0 ||
          (data?.gapWarnings && data.gapWarnings.length > 0)) && (
          <div className="space-y-1.5 font-mono text-[11px]">
            {freshnessState === 'WEEKEND_CLOSED' && (
              <div
                className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 ${
                  isLight
                    ? 'border-[#D4AF37]/60 bg-[#FEF9E7] text-[#785906]'
                    : 'border-[#D4AF37]/45 bg-[#1A1710] text-[#F5D76E]'
                }`}
              >
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 shrink-0" />
                  <span>
                    Spot Forex / Metals market closed for the weekend (Fri 22:00 UTC – Sun 22:00 UTC). Closed candles remain labeled <strong>HISTORICAL</strong>; live feed resumes at Sunday open.
                  </span>
                </div>
              </div>
            )}

            {(freshnessState === 'STALE' || freshnessState === 'EXPIRED') && (
              <div
                className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 ${
                  freshnessState === 'EXPIRED'
                    ? isLight
                      ? 'border-rose-500/60 bg-rose-50 text-rose-800'
                      : 'border-[#FF4D5A]/60 bg-[#2A0E12] text-[#FF4D5A]'
                    : isLight
                    ? 'border-orange-500/60 bg-orange-50 text-orange-800'
                    : 'border-[#F97316]/60 bg-[#261106] text-[#FB923C]'
                }`}
              >
                <div className="flex items-center gap-2">
                  <WifiOff className="w-4 h-4 shrink-0" />
                  <span>
                    {freshnessState === 'EXPIRED'
                      ? `Live signal expired (${dataAgeSec ?? 0}s since last update). Live directional badges are disabled; closed bars are marked HISTORICAL.`
                      : `Feed delayed (${dataAgeSec ?? 0}s old). Verify current quotes before executing orders.`}
                    {retryAttempt > 0 && retryCountdownSec !== null && (
                      <> · Auto-reconnect #{retryAttempt} in {retryCountdownSec}s</>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void fetchFootprint(true, 0)}
                  className="px-2.5 py-1 rounded bg-[#D4AF37] text-[#050505] font-bold text-[10px] cursor-pointer"
                >
                  Reconnect Now
                </button>
              </div>
            )}

            {data?.gapWarnings && data.gapWarnings.length > 0 && (
              <div
                className={`rounded-lg border px-3 py-2 flex items-start gap-2 ${
                  isLight
                    ? 'border-amber-500/50 bg-amber-50 text-amber-900'
                    : 'border-[#F59E0B]/45 bg-[#1F1507] text-[#FBBF24]'
                }`}
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  {data.gapWarnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Institutional Full-Viewport Footprint Matrix */}
      {loading && !data ? (
        <div className={`rounded-xl border p-12 text-center text-xs font-mono ${cardSurface} ${mutedText}`}>
          <RefreshCw className="w-6 h-6 text-[#D4AF37] animate-spin mx-auto mb-2.5" />
          Building Institutional Footprint Matrix for {symbol} ({timeframe})…
        </div>
      ) : error && !data?.candles?.length ? (
        <div
          className={`rounded-xl border p-6 flex flex-col items-center justify-center gap-3 text-center text-xs font-mono ${
            isLight
              ? 'border-rose-500/50 bg-rose-50 text-rose-800'
              : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
          }`}
        >
          <AlertTriangle className="w-7 h-7" />
          <div className="font-semibold text-sm">{error}</div>
          {retryAttempt > 0 && retryCountdownSec !== null && (
            <div className="text-[11px] opacity-85">
              Exponential backoff retry #{retryAttempt} scheduled in {retryCountdownSec}s
            </div>
          )}
          <button
            type="button"
            onClick={() => void fetchFootprint(true, 0)}
            className="h-8 px-4 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer"
          >
            Reconnect Feed
          </button>
        </div>
      ) : (
        <div className={`rounded-xl border overflow-hidden ${isLight ? 'border-[#D4AF37]/45 bg-[#FAF8F3]' : 'border-[#302719] bg-[#050505]'}`}>
          <div
            ref={scrollWrapRef}
            className={`overflow-x-auto overflow-y-auto ${
              isFullscreen ? 'h-[calc(100vh-145px)] min-h-[500px]' : 'h-[66vh] min-h-[480px]'
            }`}
          >
            <div
              className="relative inline-flex items-stretch gap-2.5 p-3 min-w-full"
              style={{ width: Math.max(940, (data?.candles?.length || 1) * (colWidth + 10) + 24) }}
            >
              {(data?.candles || []).map((candle: FootprintCandle, cIdx: number) => {
                const stackedBuy = new Set(candle.stacked_buy_imbalances);
                const stackedSell = new Set(candle.stacked_sell_imbalances);
                const levelsDesc = [...candle.price_levels].sort((a, b) => b.price - a.price).slice(0, 28);
                const isBull = candle.close >= candle.open;
                const isLatest = cIdx === (data?.candles?.length || 0) - 1;
                const isHistBar = liveSignalsExpired || !isLatest || candle.freshness !== 'LIVE';

                return (
                  <div
                    key={candle.timestamp}
                    style={{ width: colWidth }}
                    className={`shrink-0 rounded-lg border flex flex-col justify-between font-mono transition-colors ${
                      isLight ? 'bg-[#FFFFFF]' : 'bg-[#0B0B0B]'
                    } ${
                      candle.absorption !== 'NONE'
                        ? 'border-[#D4AF37]'
                        : isBull
                        ? 'border-[#00D68F]/40'
                        : 'border-[#FF4D5A]/40'
                    }`}
                  >
                    {/* Candle Header */}
                    <div
                      className={`px-2 py-1.5 border-b flex items-center justify-between text-[9px] ${
                        isLight ? 'border-[#E6DFC8] text-[#5C513D]' : 'border-[#302719]/70 text-[#A6A6A6]'
                      }`}
                    >
                      <span className="font-semibold">
                        {new Date(candle.timestamp * 1000).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <div className="flex items-center gap-1">
                        <span
                          className={`px-1 rounded text-[8px] font-semibold ${
                            isHistBar
                              ? isLight
                                ? 'bg-slate-200 text-slate-700'
                                : 'bg-[#1D1D1D] text-[#A6A6A6]'
                              : isLight
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-[#0B1C16] text-[#00D68F]'
                          }`}
                        >
                          {isHistBar ? 'HIST' : 'LIVE'}
                        </span>
                        <span
                          className={`px-1 rounded text-[8px] font-semibold ${
                            candle.is_estimated
                              ? isLight
                                ? 'bg-[#FEF3C7] text-[#8A6708]'
                                : 'bg-[#1A1710] text-[#F5D76E]'
                              : isLight
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-[#0B1C16] text-[#00D68F]'
                          }`}
                        >
                          {candle.is_estimated ? 'EST' : 'EXEC'}
                        </span>
                      </div>
                    </div>

                    {/* Price Ladder Matrix: Bid | Price | Ask */}
                    <div className="p-1.5 space-y-[2px] flex-1">
                      {levelsDesc.map((lv) => {
                        const isPoc = Math.abs(lv.price - candle.poc_price) < 1e-9;
                        const isVah = Math.abs(lv.price - candle.vah_price) < 1e-9;
                        const isVal = Math.abs(lv.price - candle.val_price) < 1e-9;
                        const isStackedBuy = stackedBuy.has(lv.price);
                        const isStackedSell = stackedSell.has(lv.price);
                        const bidWidth = Math.min(100, Math.round((lv.bid_volume / maxLevelVol) * 100));
                        const askWidth = Math.min(100, Math.round((lv.ask_volume / maxLevelVol) * 100));
                        return (
                          <div
                            key={lv.price}
                            className={`grid grid-cols-[1fr_auto_1fr] items-center gap-1 px-1 py-[1.5px] text-[9.5px] rounded-[2px] ${
                              isPoc
                                ? isLight
                                  ? 'ring-1 ring-[#B48A14] bg-[#FEF3C7]'
                                  : 'ring-1 ring-[#D4AF37] bg-[#1A1710]'
                                : isStackedBuy
                                ? isLight
                                  ? 'bg-emerald-50 ring-1 ring-emerald-500/35'
                                  : 'bg-[#0B281E]'
                                : isStackedSell
                                ? isLight
                                  ? 'bg-rose-50 ring-1 ring-rose-500/35'
                                  : 'bg-[#2A0E12]'
                                : isVah || isVal
                                ? isLight
                                  ? 'bg-slate-100/80'
                                  : 'bg-[#141414]'
                                : ''
                            }`}
                          >
                            {/* Bid (aggressive sell) */}
                            <div className="relative text-right overflow-hidden rounded-[1px]">
                              <div
                                className={`absolute inset-y-0 right-0 ${
                                  isLight ? 'bg-rose-500/25' : 'bg-[#FF4D5A]/30'
                                }`}
                                style={{ width: `${bidWidth}%` }}
                              />
                              <span
                                className={`relative z-10 tabular-nums ${
                                  lv.sell_imbalance
                                    ? isLight
                                      ? 'text-rose-700 font-bold'
                                      : 'text-[#FF4D5A] font-bold'
                                    : isLight
                                    ? 'text-[#332B1E]'
                                    : 'text-[#D0D0D0]'
                                }`}
                              >
                                {fmtVol(lv.bid_volume)}
                              </span>
                            </div>

                            {/* Center Price */}
                            <span
                              className={`tabular-nums px-0.5 text-[8.5px] ${
                                isPoc
                                  ? isLight
                                    ? 'text-[#8A6708] font-bold'
                                    : 'text-[#F5D76E] font-bold'
                                  : isVah || isVal
                                  ? isLight
                                    ? 'text-sky-700 font-semibold'
                                    : 'text-[#38BDF8] font-semibold'
                                  : isLight
                                  ? 'text-[#6E6350]'
                                  : 'text-[#7F7F7F]'
                              }`}
                              title={isPoc ? 'POC' : isVah ? 'VAH' : isVal ? 'VAL' : ''}
                            >
                              {fmtPrice(lv.price, symbol)}
                            </span>

                            {/* Ask (aggressive buy) */}
                            <div className="relative text-left overflow-hidden rounded-[1px]">
                              <div
                                className={`absolute inset-y-0 left-0 ${
                                  isLight ? 'bg-emerald-500/25' : 'bg-[#00D68F]/30'
                                }`}
                                style={{ width: `${askWidth}%` }}
                              />
                              <span
                                className={`relative z-10 tabular-nums ${
                                  lv.buy_imbalance
                                    ? isLight
                                      ? 'text-emerald-700 font-bold'
                                      : 'text-[#00D68F] font-bold'
                                    : isLight
                                    ? 'text-[#332B1E]'
                                    : 'text-[#D0D0D0]'
                                }`}
                              >
                                {fmtVol(lv.ask_volume)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Candle Footer */}
                    <div
                      className={`px-2 py-1.5 border-t text-[9px] space-y-0.5 ${
                        isLight
                          ? 'border-[#E6DFC8] bg-[#FAF8F3]'
                          : 'border-[#302719]/70 bg-[#080808]'
                      }`}
                    >
                      <div className="flex items-center justify-between tabular-nums">
                        <span className={mutedText}>Vol {fmtVol(candle.total_volume)}</span>
                        <span
                          className={
                            candle.total_delta >= 0
                              ? isLight
                                ? 'text-emerald-700 font-bold'
                                : 'text-[#00D68F] font-semibold'
                              : isLight
                              ? 'text-rose-700 font-bold'
                              : 'text-[#FF4D5A] font-semibold'
                          }
                        >
                          Δ {candle.total_delta >= 0 ? '+' : ''}
                          {fmtVol(candle.total_delta)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {candle.stacked_buy_imbalances.length > 0 && (
                          <span
                            className={`px-1 rounded text-[8px] font-semibold ${
                              isLight ? 'bg-emerald-100 text-emerald-800' : 'bg-[#0B281E] text-[#00D68F]'
                            }`}
                          >
                            STACK BUY
                          </span>
                        )}
                        {candle.stacked_sell_imbalances.length > 0 && (
                          <span
                            className={`px-1 rounded text-[8px] font-semibold ${
                              isLight ? 'bg-rose-100 text-rose-800' : 'bg-[#2A0E12] text-[#FF4D5A]'
                            }`}
                          >
                            STACK SELL
                          </span>
                        )}
                        {candle.absorption !== 'NONE' && (
                          <span
                            className={`px-1 rounded text-[8px] font-semibold ${
                              isLight ? 'bg-[#FEF3C7] text-[#8A6708]' : 'bg-[#1A1710] text-[#F5D76E]'
                            }`}
                          >
                            ABS {candle.absorption === 'BULLISH' ? 'B' : 'S'}
                          </span>
                        )}
                        {candle.exhaustion !== 'NONE' && (
                          <span
                            className={`px-1 rounded text-[8px] font-semibold ${
                              isLight ? 'bg-sky-100 text-sky-800' : 'bg-[#1E1E28] text-[#38BDF8]'
                            }`}
                          >
                            EXH
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Expandable, Scrollable Footprint Analytics Section Below Chart */}
      {data && (
        <div className={`rounded-xl border overflow-hidden ${cardSurface}`}>
          <div
            className={`px-3.5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 ${
              isLight ? 'border-[#E6DFC8] bg-[#FAF8F3]' : 'border-[#302719] bg-[#080808]'
            }`}
          >
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#D4AF37]" />
              <span className={`font-mono text-xs font-bold uppercase tracking-wider ${goldText}`}>
                Footprint Analytics · {symbol} ({timeframe})
              </span>
              {liveSignalsExpired && (
                <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[9px] font-mono font-semibold text-[#D4AF37]">
                  HISTORICAL SNAPSHOT
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {analyticsExpanded && (
                <div className={`inline-flex rounded border p-0.5 font-mono text-[10px] ${subSurface}`}>
                  {(
                    [
                      ['OVERVIEW', 'Overview & AI Signals'],
                      ['CANDLES', `Candle Breakdown (${data.candles.length})`],
                      ['DISCLOSURE', 'Data Source & Limitations'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setAnalyticsTab(id)}
                      className={`px-2.5 py-1 rounded cursor-pointer font-semibold transition-colors ${
                        analyticsTab === id
                          ? 'bg-[#D4AF37] text-[#050505]'
                          : `${mutedText} hover:text-[#D4AF37]`
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setAnalyticsExpanded((v) => !v)}
                className={`h-7 px-2.5 rounded border font-mono text-[10px] inline-flex items-center gap-1 cursor-pointer ${subSurface}`}
              >
                <span>{analyticsExpanded ? 'Collapse' : 'Expand'}</span>
                {analyticsExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {analyticsExpanded && (
            <div className="p-3.5 space-y-4">
              {analyticsTab === 'OVERVIEW' && (
                <div className="space-y-4">
                  {/* KPI Summary Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 font-mono text-xs">
                    <div className={`rounded-lg border p-2.5 ${subSurface}`}>
                      <div className={`text-[10px] ${mutedText}`}>Cumulative Delta</div>
                      <div
                        className={`font-bold tabular-nums mt-0.5 ${
                          data.cumulativeDelta >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                        }`}
                      >
                        {data.cumulativeDelta >= 0 ? '+' : ''}
                        {fmtVol(data.cumulativeDelta)}
                      </div>
                      <div className={`text-[9px] mt-0.5 ${mutedText}`}>
                        Latest: {data.latestDelta >= 0 ? '+' : ''}
                        {fmtVol(data.latestDelta)} ({data.deltaSlope})
                      </div>
                    </div>

                    <div className={`rounded-lg border p-2.5 ${subSurface}`}>
                      <div className={`text-[10px] ${mutedText}`}>Delta Divergence</div>
                      <div className="font-bold mt-0.5 truncate">
                        {data.deltaDivergence.replace(/_/g, ' ')}
                      </div>
                      <div className={`text-[9px] mt-0.5 ${mutedText}`}>
                        Imb: {data.totalBuyImbalances}B / {data.totalSellImbalances}S
                      </div>
                    </div>

                    <div className={`rounded-lg border p-2.5 ${subSurface}`}>
                      <div className={`text-[10px] ${mutedText}`}>Buyer / Seller Dom.</div>
                      <div className="font-bold mt-0.5 tabular-nums">
                        <span className="text-[#00D68F]">{data.buyerDominancePct ?? '—'}%</span>
                        <span className={mutedText}> / </span>
                        <span className="text-[#FF4D5A]">{data.sellerDominancePct ?? '—'}%</span>
                      </div>
                      <div className="mt-1.5 h-1.5 rounded-full bg-rose-500/35 overflow-hidden">
                        <div
                          className="h-full bg-[#00D68F]"
                          style={{ width: `${data.buyerDominancePct ?? 50}%` }}
                        />
                      </div>
                    </div>

                    <div className={`rounded-lg border p-2.5 ${subSurface}`}>
                      <div className={`text-[10px] ${mutedText}`}>POC &amp; Migration</div>
                      <div className={`font-bold mt-0.5 tabular-nums truncate ${goldText}`}>
                        {data.pocPrice != null ? fmtPrice(data.pocPrice, symbol) : '—'} · {data.pocMigration}
                      </div>
                      <div className={`text-[9px] mt-0.5 tabular-nums ${mutedText}`}>
                        VAH {data.valueAreaHigh != null ? fmtPrice(data.valueAreaHigh, symbol) : '—'} · VAL{' '}
                        {data.valueAreaLow != null ? fmtPrice(data.valueAreaLow, symbol) : '—'}
                      </div>
                    </div>

                    <div className={`rounded-lg border p-2.5 ${subSurface}`}>
                      <div className={`text-[10px] ${mutedText}`}>
                        {liveSignalsExpired ? 'Historical Bias (Signal Expired)' : 'AI Evidence Bias'}
                      </div>
                      <div className={`font-bold mt-0.5 ${biasTone}`}>
                        {liveSignalsExpired ? 'EXPIRED' : data.entryEvidenceBias}
                      </div>
                      <div className={`text-[9px] mt-0.5 ${mutedText}`}>
                        Abs: {data.absorptionSignal} · Exh: {data.exhaustionSignal}
                      </div>
                    </div>

                    <div className={`rounded-lg border p-2.5 ${subSurface}`}>
                      <div className={`text-[10px] ${mutedText}`}>Source Attribution</div>
                      <div className="font-bold mt-0.5 truncate" title={data.dataSource}>
                        {data.exchange}
                      </div>
                      <div className={`text-[9px] mt-0.5 ${mutedText}`}>
                        {data.realCandlesCount} real · {data.estimatedCandlesCount} est
                      </div>
                    </div>
                  </div>

                  {/* Findings + Top Volume Clusters */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 text-xs">
                    <div className={`lg:col-span-7 rounded-lg border p-3 space-y-2 ${subSurface}`}>
                      <div className={`font-mono text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 ${goldText}`}>
                        <Layers className="w-3.5 h-3.5 text-[#D4AF37]" />
                        <span>Key Footprint Findings (Synced to AI Brain)</span>
                      </div>
                      {data.findings.length === 0 ? (
                        <div className={`text-xs ${mutedText}`}>No major stacked imbalances or divergence triggers on the latest closed candles.</div>
                      ) : (
                        <ul className="space-y-1 text-[11.5px] leading-relaxed">
                          {data.findings.map((f, i) => (
                            <li key={i} className="flex items-start gap-2">
                              <span className="text-[#D4AF37] font-bold">•</span>
                              <span>{f}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {(data.activeStackedBuyLevels.length > 0 || data.activeStackedSellLevels.length > 0) && (
                        <div className="flex flex-wrap gap-2 pt-2 border-t border-[#D4AF37]/20 font-mono text-[10px]">
                          {data.activeStackedBuyLevels.length > 0 && (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-[#00D68F] font-semibold">
                              Stacked Buy: {data.activeStackedBuyLevels.map((p) => fmtPrice(p, symbol)).join(', ')}
                            </span>
                          )}
                          {data.activeStackedSellLevels.length > 0 && (
                            <span className="px-2 py-0.5 rounded bg-rose-500/15 text-[#FF4D5A] font-semibold">
                              Stacked Sell: {data.activeStackedSellLevels.map((p) => fmtPrice(p, symbol)).join(', ')}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className={`lg:col-span-5 rounded-lg border p-3 space-y-2 ${subSurface}`}>
                      <div className={`font-mono text-[10px] font-bold uppercase tracking-wider ${goldText}`}>
                        Highest Volume Clusters (Latest Candle)
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left font-mono text-[11px]">
                          <thead className={`border-b ${isLight ? 'border-[#E6DFC8]' : 'border-[#302719]'} ${mutedText}`}>
                            <tr>
                              <th className="py-1">Price</th>
                              <th className="py-1 text-right">Volume</th>
                              <th className="py-1 text-right">Delta</th>
                              <th className="py-1 text-right">Share</th>
                            </tr>
                          </thead>
                          <tbody className={`divide-y ${isLight ? 'divide-[#E6DFC8]' : 'divide-[#302719]/60'}`}>
                            {data.volumeClusters.slice(0, 6).map((cl) => (
                              <tr key={cl.price}>
                                <td className={`py-1 font-semibold tabular-nums ${goldText}`}>
                                  {fmtPrice(cl.price, symbol)}
                                </td>
                                <td className="py-1 text-right tabular-nums">{fmtVol(cl.volume)}</td>
                                <td
                                  className={`py-1 text-right tabular-nums font-semibold ${
                                    cl.delta >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                                  }`}
                                >
                                  {cl.delta >= 0 ? '+' : ''}
                                  {fmtVol(cl.delta)}
                                </td>
                                <td className={`py-1 text-right tabular-nums ${mutedText}`}>{cl.sharePct}%</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {analyticsTab === 'CANDLES' && (
                <div className={`rounded-lg border overflow-x-auto max-h-80 overflow-y-auto ${subSurface}`}>
                  <table className="w-full text-left border-collapse font-mono text-[11px]">
                    <thead
                      className={`sticky top-0 border-b ${
                        isLight
                          ? 'bg-[#FAF8F3] border-[#E6DFC8] text-[#5C513D]'
                          : 'bg-[#080808] border-[#302719] text-[#A6A6A6]'
                      }`}
                    >
                      <tr>
                        <th className="py-2 px-2.5">Time</th>
                        <th className="py-2 px-2.5">Feed</th>
                        <th className="py-2 px-2.5 text-right">Close</th>
                        <th className="py-2 px-2.5 text-right">Total Vol</th>
                        <th className="py-2 px-2.5 text-right">Bid / Ask</th>
                        <th className="py-2 px-2.5 text-right">Delta</th>
                        <th className="py-2 px-2.5 text-right">POC</th>
                        <th className="py-2 px-2.5 text-right">VAH / VAL</th>
                        <th className="py-2 px-2.5 text-center">Imb (B/S)</th>
                        <th className="py-2 px-2.5">Signals</th>
                      </tr>
                    </thead>
                    <tbody className={`divide-y ${isLight ? 'divide-[#E6DFC8]' : 'divide-[#302719]/60'}`}>
                      {[...data.candles].reverse().map((c) => (
                        <tr key={c.timestamp}>
                          <td className="py-1.5 px-2.5 whitespace-nowrap">
                            {new Date(c.timestamp * 1000).toLocaleString([], {
                              month: 'short',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </td>
                          <td className="py-1.5 px-2.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                c.is_estimated
                                  ? 'bg-[#D4AF37]/20 text-[#D4AF37]'
                                  : 'bg-emerald-500/20 text-[#00D68F]'
                              }`}
                            >
                              {c.is_estimated ? 'EST' : 'EXEC'}
                            </span>
                          </td>
                          <td className="py-1.5 px-2.5 text-right tabular-nums">
                            {fmtPrice(c.close, symbol)}
                          </td>
                          <td className="py-1.5 px-2.5 text-right tabular-nums">
                            {fmtVol(c.total_volume)}
                          </td>
                          <td className="py-1.5 px-2.5 text-right tabular-nums text-[10px]">
                            <span className="text-[#FF4D5A]">{fmtVol(c.total_bid_volume)}</span>
                            <span className={mutedText}> / </span>
                            <span className="text-[#00D68F]">{fmtVol(c.total_ask_volume)}</span>
                          </td>
                          <td
                            className={`py-1.5 px-2.5 text-right tabular-nums font-bold ${
                              c.total_delta >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                            }`}
                          >
                            {c.total_delta >= 0 ? '+' : ''}
                            {fmtVol(c.total_delta)}
                          </td>
                          <td className={`py-1.5 px-2.5 text-right tabular-nums ${goldText}`}>
                            {fmtPrice(c.poc_price, symbol)}
                          </td>
                          <td className={`py-1.5 px-2.5 text-right tabular-nums text-[10px] ${mutedText}`}>
                            {fmtPrice(c.vah_price, symbol)} / {fmtPrice(c.val_price, symbol)}
                          </td>
                          <td className="py-1.5 px-2.5 text-center tabular-nums">
                            {c.buy_imbalance_count} / {c.sell_imbalance_count}
                          </td>
                          <td className="py-1.5 px-2.5 text-[10px]">
                            {[
                              c.stacked_buy_imbalances.length > 0 ? 'STACK-B' : '',
                              c.stacked_sell_imbalances.length > 0 ? 'STACK-S' : '',
                              c.absorption !== 'NONE' ? `ABS-${c.absorption}` : '',
                              c.exhaustion !== 'NONE' ? c.exhaustion : '',
                            ]
                              .filter(Boolean)
                              .join(', ') || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {analyticsTab === 'DISCLOSURE' && (
                <div className={`rounded-lg border p-3.5 space-y-2.5 text-xs ${subSurface}`}>
                  <div className={`font-mono text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 ${goldText}`}>
                    <ShieldAlert className="w-4 h-4 text-[#D4AF37]" />
                    <span>Honest Data Source Notes &amp; Limitations</span>
                  </div>
                  <div className="font-mono text-[11px] space-y-1">
                    <div>
                      <span className={mutedText}>Primary Feed: </span>
                      <span className="font-semibold">{data.dataSource}</span>
                    </div>
                    <div>
                      <span className={mutedText}>Market Hours Status: </span>
                      <span className="font-semibold">{data.marketHoursStatus || 'OPEN'}</span>
                      <span className={mutedText}> · Last Fetch: </span>
                      <span>{lastUpdatedMs ? new Date(lastUpdatedMs).toLocaleTimeString() : '—'}</span>
                    </div>
                  </div>
                  <ul className={`space-y-1 text-[11.5px] leading-relaxed ${mutedText}`}>
                    {data.limitations.map((l, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <span className="text-[#D4AF37]">•</span>
                        <span>{l}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
