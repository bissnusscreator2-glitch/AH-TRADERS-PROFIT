import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Logical,
  type Time,
} from 'lightweight-charts';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Check,
  Eye,
  EyeOff,
  Flame,
  Layers,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { APP_THEME_CHANGE_EVENT, loadAppThemeMode, type AppThemeMode } from '../lib/appTheme';
import { loadSavedChartTheme } from '../lib/chartThemes';
import type {
  ForexLiquidityCategory,
  ForexLiquidityHeatmapResponse,
  ForexLiquidityIntensity,
  ForexLiquidityPairInfo,
  ForexLiquidityPreferences,
  ForexLiquidityTimeframe,
  ForexLiquidityZone,
} from '../types/trading';
import AssetLogo from './AssetLogo';
import FootprintChartPanel from './FootprintChartPanel';

const PREFS_STORAGE_KEY = 'ah_forex_heatmap_prefs_v2';

type ThermalStop = [number, number, number, number, number]; // [t, r, g, b, alpha]

// Perceptual 6-stop thermal gradient: Dark -> Blue -> Cyan -> Green -> Yellow -> Orange/Red
const DARK_THERMAL_STOPS: ThermalStop[] = [
  [0.0, 3, 5, 12, 0],
  [0.08, 9, 20, 62, 52],
  [0.24, 24, 92, 255, 138],
  [0.42, 0, 216, 255, 188],
  [0.58, 25, 230, 107, 214],
  [0.74, 255, 230, 41, 232],
  [0.88, 255, 106, 0, 246],
  [1.0, 255, 30, 30, 255],
];

const LIGHT_THERMAL_STOPS: ThermalStop[] = [
  [0.0, 248, 246, 240, 0],
  [0.1, 30, 58, 138, 34],
  [0.26, 29, 78, 216, 86],
  [0.44, 2, 132, 199, 134],
  [0.6, 5, 150, 105, 168],
  [0.76, 234, 179, 8, 198],
  [0.9, 234, 88, 12, 224],
  [1.0, 220, 38, 38, 240],
];

function buildThermalLut(stops: ThermalStop[]): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let lo = stops[0];
    let hi = stops[stops.length - 1];
    for (let s = 0; s < stops.length - 1; s++) {
      if (t >= stops[s][0] && t <= stops[s + 1][0]) {
        lo = stops[s];
        hi = stops[s + 1];
        break;
      }
    }
    const span = Math.max(1e-6, hi[0] - lo[0]);
    const f = Math.max(0, Math.min(1, (t - lo[0]) / span));
    const idx = i * 4;
    lut[idx] = Math.round(lo[1] + (hi[1] - lo[1]) * f);
    lut[idx + 1] = Math.round(lo[2] + (hi[2] - lo[2]) * f);
    lut[idx + 2] = Math.round(lo[3] + (hi[3] - lo[3]) * f);
    lut[idx + 3] = Math.round(lo[4] + (hi[4] - lo[4]) * f);
  }
  return lut;
}

const DARK_THERMAL_LUT = buildThermalLut(DARK_THERMAL_STOPS);
const LIGHT_THERMAL_LUT = buildThermalLut(LIGHT_THERMAL_STOPS);

function lutRgbaString(lut: Uint8ClampedArray, norm01: number, alphaScale = 1): string {
  const idx = Math.max(0, Math.min(255, Math.round(norm01 * 255))) * 4;
  const a = Math.max(0, Math.min(1, (lut[idx + 3] / 255) * alphaScale));
  return `rgba(${lut[idx]}, ${lut[idx + 1]}, ${lut[idx + 2]}, ${a.toFixed(3)})`;
}

const CATEGORY_META: Array<{
  id: ForexLiquidityCategory;
  short: string;
  label: string;
  defaultColor: string;
}> = [
  { id: 'BSL', short: 'BSL', label: 'Buy-Side Liquidity', defaultColor: '#00D68F' },
  { id: 'SSL', short: 'SSL', label: 'Sell-Side Liquidity', defaultColor: '#FF4D5A' },
  { id: 'EQH', short: 'EQH', label: 'Equal Highs', defaultColor: '#22D3EE' },
  { id: 'EQL', short: 'EQL', label: 'Equal Lows', defaultColor: '#F97316' },
  { id: 'PDH_PDL', short: 'PDH/L', label: 'Prev Day H/L', defaultColor: '#D4AF37' },
  { id: 'PWH_PWL', short: 'PWH/L', label: 'Prev Week H/L', defaultColor: '#F5D76E' },
  { id: 'SESSION_HL', short: 'SESS', label: 'Session H/L', defaultColor: '#A78BFA' },
  { id: 'SWING_HL', short: 'SWING', label: 'Swing H/L', defaultColor: '#38BDF8' },
  { id: 'SWEEP_AREA', short: 'SWEEP', label: 'Liquidity Sweeps', defaultColor: '#FB7185' },
  { id: 'STOP_CONCENTRATION', short: 'STOPS', label: 'Stop Concentration', defaultColor: '#F59E0B' },
  { id: 'HIGH_INTEREST', short: 'HOT', label: 'High Interest', defaultColor: '#E879F9' },
];

const DEFAULT_ENABLED_CATEGORIES: Record<ForexLiquidityCategory, boolean> = {
  BSL: true,
  SSL: true,
  EQH: true,
  EQL: true,
  PDH_PDL: true,
  PWH_PWL: true,
  SESSION_HL: true,
  SWING_HL: true,
  SWEEP_AREA: true,
  STOP_CONCENTRATION: true,
  HIGH_INTEREST: true,
};

const DEFAULT_CATEGORY_COLORS: Record<ForexLiquidityCategory, string> = {
  BSL: '#00D68F',
  SSL: '#FF4D5A',
  EQH: '#22D3EE',
  EQL: '#F97316',
  PDH_PDL: '#D4AF37',
  PWH_PWL: '#F5D76E',
  SESSION_HL: '#A78BFA',
  SWING_HL: '#38BDF8',
  SWEEP_AREA: '#FB7185',
  STOP_CONCENTRATION: '#F59E0B',
  HIGH_INTEREST: '#E879F9',
};

const DEFAULT_PREFS: ForexLiquidityPreferences = {
  symbol: 'EURUSD',
  timeframe: '1H',
  lookbackBars: 220,
  heatmapOpacity: 0.78,
  heatmapIntensityScale: 1.0,
  sideFilter: 'ALL',
  intensityFilter: 'ALL',
  showThermalHeatmap: true,
  showHistoricalHeatmap: true,
  showTickVolumeProfile: true,
  showZonesOverlay: false,
  showDensityBands: true,
  showPriceLines: true,
  showLabels: false,
  showSweptZones: true,
  autoRefresh: true,
  refreshIntervalSec: 30,
  enabledCategories: { ...DEFAULT_ENABLED_CATEGORIES },
  categoryColors: { ...DEFAULT_CATEGORY_COLORS },
};

const FALLBACK_PAIRS: ForexLiquidityPairInfo[] = [
  { symbol: 'EURUSD', displayPair: 'EUR/USD', name: 'Euro / US Dollar', group: 'MAJOR', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:EUR_USD' },
  { symbol: 'GBPUSD', displayPair: 'GBP/USD', name: 'British Pound / US Dollar', group: 'MAJOR', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:GBP_USD' },
  { symbol: 'USDJPY', displayPair: 'USD/JPY', name: 'US Dollar / Japanese Yen', group: 'MAJOR', decimals: 3, pipSize: 0.01, providerLabel: 'OANDA:USD_JPY' },
  { symbol: 'USDCHF', displayPair: 'USD/CHF', name: 'US Dollar / Swiss Franc', group: 'MAJOR', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:USD_CHF' },
  { symbol: 'AUDUSD', displayPair: 'AUD/USD', name: 'Australian Dollar / US Dollar', group: 'MAJOR', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:AUD_USD' },
  { symbol: 'USDCAD', displayPair: 'USD/CAD', name: 'US Dollar / Canadian Dollar', group: 'MAJOR', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:USD_CAD' },
  { symbol: 'NZDUSD', displayPair: 'NZD/USD', name: 'New Zealand Dollar / US Dollar', group: 'MAJOR', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:NZD_USD' },
  { symbol: 'XAUUSD', displayPair: 'XAU/USD', name: 'Gold / US Dollar (Spot)', group: 'METALS', decimals: 2, pipSize: 0.1, providerLabel: 'OANDA:XAU_USD Spot' },
  { symbol: 'XAGUSD', displayPair: 'XAG/USD', name: 'Silver / US Dollar (Spot)', group: 'METALS', decimals: 3, pipSize: 0.01, providerLabel: 'OANDA:XAG_USD Spot' },
  { symbol: 'EURGBP', displayPair: 'EUR/GBP', name: 'Euro / British Pound', group: 'CROSS', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:EUR_GBP' },
  { symbol: 'EURJPY', displayPair: 'EUR/JPY', name: 'Euro / Japanese Yen', group: 'CROSS', decimals: 3, pipSize: 0.01, providerLabel: 'OANDA:EUR_JPY' },
  { symbol: 'GBPJPY', displayPair: 'GBP/JPY', name: 'British Pound / Japanese Yen', group: 'CROSS', decimals: 3, pipSize: 0.01, providerLabel: 'OANDA:GBP_JPY' },
  { symbol: 'EURAUD', displayPair: 'EUR/AUD', name: 'Euro / Australian Dollar', group: 'CROSS', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:EUR_AUD' },
  { symbol: 'GBPAUD', displayPair: 'GBP/AUD', name: 'British Pound / Australian Dollar', group: 'CROSS', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:GBP_AUD' },
  { symbol: 'AUDJPY', displayPair: 'AUD/JPY', name: 'Australian Dollar / Japanese Yen', group: 'CROSS', decimals: 3, pipSize: 0.01, providerLabel: 'OANDA:AUD_JPY' },
  { symbol: 'CADJPY', displayPair: 'CAD/JPY', name: 'Canadian Dollar / Japanese Yen', group: 'CROSS', decimals: 3, pipSize: 0.01, providerLabel: 'OANDA:CAD_JPY' },
  { symbol: 'CHFJPY', displayPair: 'CHF/JPY', name: 'Swiss Franc / Japanese Yen', group: 'CROSS', decimals: 3, pipSize: 0.01, providerLabel: 'OANDA:CHF_JPY' },
  { symbol: 'EURCHF', displayPair: 'EUR/CHF', name: 'Euro / Swiss Franc', group: 'CROSS', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:EUR_CHF' },
  { symbol: 'GBPCHF', displayPair: 'GBP/CHF', name: 'British Pound / Swiss Franc', group: 'CROSS', decimals: 5, pipSize: 0.0001, providerLabel: 'OANDA:GBP_CHF' },
];

const TIMEFRAMES: ForexLiquidityTimeframe[] = ['1m', '5m', '15m', '30m', '1H', '4H', '1D', '1W'];

function loadPrefs(): ForexLiquidityPreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<ForexLiquidityPreferences>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      heatmapOpacity:
        typeof parsed.heatmapOpacity === 'number'
          ? Math.max(0.15, Math.min(0.95, parsed.heatmapOpacity))
          : DEFAULT_PREFS.heatmapOpacity,
      heatmapIntensityScale:
        typeof parsed.heatmapIntensityScale === 'number'
          ? Math.max(0.4, Math.min(2.0, parsed.heatmapIntensityScale))
          : DEFAULT_PREFS.heatmapIntensityScale,
      sideFilter:
        parsed.sideFilter === 'BUY_SIDE' || parsed.sideFilter === 'SELL_SIDE'
          ? parsed.sideFilter
          : 'ALL',
      enabledCategories: {
        ...DEFAULT_ENABLED_CATEGORIES,
        ...(parsed.enabledCategories || {}),
      },
      categoryColors: {
        ...DEFAULT_CATEGORY_COLORS,
        ...(parsed.categoryColors || {}),
      },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || '#D4AF37').replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
  }
  return `rgba(212, 175, 55, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function zoneMatchesSide(z: ForexLiquidityZone, sideFilter: 'ALL' | 'BUY_SIDE' | 'SELL_SIDE'): boolean {
  if (sideFilter === 'ALL') return true;
  if (sideFilter === 'BUY_SIDE') {
    return z.side === 'ABOVE_PRICE' || z.category === 'BSL' || z.category === 'EQH';
  }
  return z.side === 'BELOW_PRICE' || z.category === 'SSL' || z.category === 'EQL';
}

function findNearestCandleIndex(candleTimes: number[], targetTime: number): number {
  const n = candleTimes.length;
  if (n === 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candleTimes[mid] < targetTime) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(candleTimes[lo - 1] - targetTime) < Math.abs(candleTimes[lo] - targetTime)) {
    return lo - 1;
  }
  return lo;
}

interface ForexLiquidityHeatmapViewProps {
  defaultSymbol?: string;
  onOpenCharts?: (symbol: string, timeframe: ForexLiquidityTimeframe) => void;
}

export default function ForexLiquidityHeatmapView({
  defaultSymbol,
  onOpenCharts,
}: ForexLiquidityHeatmapViewProps) {
  const [prefs, setPrefs] = useState<ForexLiquidityPreferences>(() => {
    const p = loadPrefs();
    if (defaultSymbol && defaultSymbol.trim()) {
      return { ...p, symbol: defaultSymbol.trim().toUpperCase() };
    }
    return p;
  });

  const [themeMode, setThemeMode] = useState<AppThemeMode>(() => loadAppThemeMode());
  const [fetchedPairs, setFetchedPairs] = useState<ForexLiquidityPairInfo[]>([]);
  const [data, setData] = useState<ForexLiquidityHeatmapResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string>('');
  const [selectedZone, setSelectedZone] = useState<ForexLiquidityZone | null>(null);
  const [hoveredZone, setHoveredZone] = useState<ForexLiquidityZone | null>(null);
  const [hoverPointer, setHoverPointer] = useState<{ x: number; y: number } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 800, h: 480 });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [methodologyOpen, setMethodologyOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pairSearch, setPairSearch] = useState('');
  const [viewMode, setViewMode] = useState<'heatmap' | 'footprint'>('heatmap');
  const [chartReadyRev, setChartReadyRev] = useState(0);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const thermalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const drawRafRef = useRef<number | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const hasDataRef = useRef(false);

  useEffect(() => {
    hasDataRef.current = Boolean(data);
  }, [data]);

  // Sync global Dark / Light Gold theme
  useEffect(() => {
    const onTheme = (e: Event) => {
      const next = (e as CustomEvent<AppThemeMode>).detail;
      setThemeMode(next || loadAppThemeMode());
    };
    window.addEventListener(APP_THEME_CHANGE_EVENT, onTheme);
    return () => window.removeEventListener(APP_THEME_CHANGE_EVENT, onTheme);
  }, []);

  // Persist user preferences cleanly
  useEffect(() => {
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota issues
    }
  }, [prefs]);

  // Fetch auto-synced supported pairs (including Admin-added custom Forex/CFD/Index pairs)
  useEffect(() => {
    let active = true;
    apiFetch<{ pairs?: ForexLiquidityPairInfo[] }>('/api/forex-liquidity/pairs')
      .then((res) => {
        if (!active) return;
        if (Array.isArray(res?.pairs) && res.pairs.length > 0) {
          setFetchedPairs(res.pairs);
        }
      })
      .catch(() => {
        // Fallback pairs remain available until heatmap response arrives
      });
    return () => {
      active = false;
    };
  }, []);

  const fetchHeatmap = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      else if (!hasDataRef.current) setLoading(true);

      try {
        const res = await apiFetch<ForexLiquidityHeatmapResponse>(
          `/api/forex-liquidity/heatmap?symbol=${encodeURIComponent(
            prefs.symbol
          )}&timeframe=${encodeURIComponent(prefs.timeframe)}&lookback=${prefs.lookbackBars}${
            forceRefresh ? '&refresh=1' : ''
          }`
        );
        setData(res);
        if (Array.isArray(res.supportedPairs) && res.supportedPairs.length > 0) {
          setFetchedPairs(res.supportedPairs);
        }
        setFetchError(
          res.status === 'UNAVAILABLE' ? res.errorMessage || 'Market data unavailable.' : ''
        );
        setSelectedZone((prev) => {
          if (!prev) return res.zones[0] || null;
          return res.zones.find((z) => z.id === prev.id) || res.zones[0] || null;
        });
      } catch (err) {
        setFetchError(
          err instanceof Error ? err.message : 'Unable to reach Forex Liquidity service.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [prefs.symbol, prefs.timeframe, prefs.lookbackBars]
  );

  useEffect(() => {
    void fetchHeatmap(false);
  }, [fetchHeatmap]);

  // Auto-refresh scheduler
  useEffect(() => {
    if (!prefs.autoRefresh) return;
    const ms = prefs.refreshIntervalSec * 1000;
    const timer = setInterval(() => {
      void fetchHeatmap(true);
    }, ms);
    return () => clearInterval(timer);
  }, [prefs.autoRefresh, prefs.refreshIntervalSec, fetchHeatmap]);

  // Escape exits fullscreen or Settings drawer cleanly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (settingsOpen) setSettingsOpen(false);
        else if (isFullscreen) setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen, settingsOpen]);

  const pairsList = useMemo(() => {
    if (data?.supportedPairs && data.supportedPairs.length > 0) return data.supportedPairs;
    if (fetchedPairs.length > 0) return fetchedPairs;
    return FALLBACK_PAIRS;
  }, [data?.supportedPairs, fetchedPairs]);

  const groupedPairs = useMemo(() => {
    const q = pairSearch.trim().toLowerCase();
    const match = (p: ForexLiquidityPairInfo) =>
      !q ||
      p.symbol.toLowerCase().includes(q) ||
      p.displayPair.toLowerCase().includes(q) ||
      p.name.toLowerCase().includes(q);
    return {
      MAJOR: pairsList.filter((p) => p.group === 'MAJOR' && match(p)),
      METALS: pairsList.filter((p) => p.group === 'METALS' && match(p)),
      CROSS: pairsList.filter((p) => p.group === 'CROSS' && match(p)),
      CFD_INDEX: pairsList.filter((p) => p.group === 'CFD_INDEX' && match(p)),
    };
  }, [pairsList, pairSearch]);

  const filteredZones = useMemo(() => {
    const all = data?.zones || [];
    return all.filter((z) => {
      if (!prefs.enabledCategories[z.category]) return false;
      if (!prefs.showSweptZones && z.swept) return false;
      if (prefs.intensityFilter !== 'ALL' && z.intensity !== prefs.intensityFilter) return false;
      if (!zoneMatchesSide(z, prefs.sideFilter)) return false;
      return true;
    });
  }, [data?.zones, prefs.enabledCategories, prefs.showSweptZones, prefs.intensityFilter, prefs.sideFilter]);

  const filteredBins = useMemo(() => {
    const all = data?.densityBins || [];
    return all.filter((b) => {
      if (prefs.intensityFilter !== 'ALL' && b.intensity !== prefs.intensityFilter) return false;
      if (prefs.sideFilter === 'BUY_SIDE' && (b.buyScore ?? 0) <= 0 && b.dominantSide !== 'BUY_SIDE') {
        return false;
      }
      if (prefs.sideFilter === 'SELL_SIDE' && (b.sellScore ?? 0) <= 0 && b.dominantSide !== 'SELL_SIDE') {
        return false;
      }
      return (
        b.categoriesPresent.some((c) => prefs.enabledCategories[c]) ||
        prefs.enabledCategories[b.dominantCategory]
      );
    });
  }, [data?.densityBins, prefs.enabledCategories, prefs.intensityFilter, prefs.sideFilter]);

  const candleTimes = useMemo(() => data?.candles.map((c) => c.time) || [], [data?.candles]);
  const gridColLogicals = useMemo(() => {
    const times = data?.heatmapGrid?.times || [];
    if (times.length === 0 || candleTimes.length === 0) return [];
    return times.map((t) => findNearestCandleIndex(candleTimes, t));
  }, [data?.heatmapGrid?.times, candleTimes]);

  const drawLayers = useCallback(() => {
    const thermalCanvas = thermalCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const container = chartBoxRef.current;
    if (!thermalCanvas || !overlayCanvas || !chart || !series || !container) return;

    const rect = container.getBoundingClientRect();
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.floor(w * dpr);
    const targetH = Math.floor(h * dpr);
    if (thermalCanvas.width !== targetW || thermalCanvas.height !== targetH) {
      thermalCanvas.width = targetW;
      thermalCanvas.height = targetH;
    }
    if (overlayCanvas.width !== targetW || overlayCanvas.height !== targetH) {
      overlayCanvas.width = targetW;
      overlayCanvas.height = targetH;
    }

    const tCtx = thermalCanvas.getContext('2d');
    const oCtx = overlayCanvas.getContext('2d');
    if (!tCtx || !oCtx) return;

    tCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    tCtx.clearRect(0, 0, w, h);
    oCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    oCtx.clearRect(0, 0, w, h);

    if (!data || data.status === 'UNAVAILABLE' || data.candles.length === 0) return;

    const priceScaleWidth = Math.max(58, Math.min(82, Math.round(chart.priceScale('right').width() || 68)));
    const plotW = Math.max(60, w - priceScaleWidth);
    const isLight = themeMode === 'light';
    const lut = isLight ? LIGHT_THERMAL_LUT : DARK_THERMAL_LUT;
    const baseOpacity = prefs.heatmapOpacity;
    const intensityScale = prefs.heatmapIntensityScale;
    const dec = data.pairInfo.decimals;
    const hasTickVolume = Boolean(data.dataSourceBreakdown?.hasTickVolume);
    const showHeatmap = prefs.showThermalHeatmap;

    // ─── LAYER 0 (UNDER CANDLES): TRUE THERMAL LIQUIDITY HEATMAP ─────────────
    if (showHeatmap) {
      const grid = data.heatmapGrid;
      const canDraw2D =
        prefs.showHistoricalHeatmap &&
        grid &&
        grid.times.length >= 2 &&
        grid.priceLevels.length >= 4 &&
        gridColLogicals.length === grid.times.length;

      if (canDraw2D && grid) {
        const rows = grid.priceLevels.length;
        const cols = grid.times.length;
        const sourceCells =
          prefs.sideFilter === 'BUY_SIDE'
            ? grid.buyCells
            : prefs.sideFilter === 'SELL_SIDE'
            ? grid.sellCells
            : grid.cells;

        const yTop = series.priceToCoordinate(grid.priceLevels[rows - 1] + grid.priceStep * 0.5);
        const yBot = series.priceToCoordinate(grid.priceLevels[0] - grid.priceStep * 0.5);
        const timeScale = chart.timeScale();

        if (yTop !== null && yBot !== null) {
          const topPx = Math.min(yTop, yBot);
          const botPx = Math.max(yTop, yBot);
          const spanH = Math.max(2, botPx - topPx);

          const colXs = new Float32Array(cols);
          for (let c = 0; c < cols; c++) {
            const x = timeScale.logicalToCoordinate(gridColLogicals[c] as Logical);
            colXs[c] = x === null ? -9999 : x;
          }

          const sampleW = Math.max(120, Math.min(360, Math.floor(plotW / 2)));
          let off = offscreenRef.current;
          if (!off) {
            off = document.createElement('canvas');
            offscreenRef.current = off;
          }
          if (off.width !== sampleW || off.height !== rows) {
            off.width = sampleW;
            off.height = rows;
          }

          const offCtx = off.getContext('2d');
          if (offCtx) {
            const imgData = offCtx.createImageData(sampleW, rows);
            const buf = imgData.data;

            // Optional intensity tier floor to match dropdown filter
            const tierMin =
              prefs.intensityFilter === 'HIGH'
                ? 68
                : prefs.intensityFilter === 'MEDIUM'
                ? 36
                : 0;
            const tierMax =
              prefs.intensityFilter === 'LOW'
                ? 44
                : prefs.intensityFilter === 'MEDIUM'
                ? 76
                : 100;

            // Precompute interpolated column index per sample pixel for exact candle alignment
            const c0Arr = new Int16Array(sampleW);
            const c1Arr = new Int16Array(sampleW);
            const fArr = new Float32Array(sampleW);
            const activeArr = new Uint8Array(sampleW);

            const firstX = colXs[0];
            const lastX = colXs[cols - 1];
            const avgColStep = Math.max(2, (lastX - firstX) / Math.max(1, cols - 1));

            let cursor = 0;
            for (let sx = 0; sx < sampleW; sx++) {
              const px = ((sx + 0.5) / sampleW) * plotW;
              if (px < firstX - avgColStep * 0.6 || px > lastX + avgColStep * 0.85) {
                activeArr[sx] = 0;
                continue;
              }
              if (px <= firstX) {
                activeArr[sx] = 1;
                c0Arr[sx] = 0;
                c1Arr[sx] = 0;
                fArr[sx] = 0;
                continue;
              }
              if (px >= lastX) {
                activeArr[sx] = 1;
                c0Arr[sx] = cols - 1;
                c1Arr[sx] = cols - 1;
                fArr[sx] = 0;
                continue;
              }
              while (cursor < cols - 2 && colXs[cursor + 1] < px) cursor++;
              while (cursor > 0 && colXs[cursor] > px) cursor--;
              const x0 = colXs[cursor];
              const x1 = colXs[cursor + 1];
              const dx = x1 - x0;
              activeArr[sx] = 1;
              c0Arr[sx] = cursor;
              c1Arr[sx] = Math.min(cols - 1, cursor + 1);
              fArr[sx] = dx > 0.001 ? Math.max(0, Math.min(1, (px - x0) / dx)) : 0;
            }

            // Fill offscreen pixel buffer (canvas Y=0 is highest price row)
            for (let r = 0; r < rows; r++) {
              const rowOffset = r * cols;
              const canvasY = rows - 1 - r;
              const dstRowOffset = canvasY * sampleW * 4;
              for (let sx = 0; sx < sampleW; sx++) {
                if (!activeArr[sx]) continue;
                const c0 = c0Arr[sx];
                const c1 = c1Arr[sx];
                const frac = fArr[sx];
                const v0 = sourceCells[rowOffset + c0] || 0;
                const v1 = sourceCells[rowOffset + c1] || 0;
                let val = v0 + (v1 - v0) * frac;

                if (val <= 1.5 || val < tierMin || val > tierMax) continue;
                val = Math.min(100, val * intensityScale);
                const lutIdx = Math.max(0, Math.min(255, Math.round((val / 100) * 255))) * 4;
                const dst = dstRowOffset + sx * 4;
                buf[dst] = lut[lutIdx];
                buf[dst + 1] = lut[lutIdx + 1];
                buf[dst + 2] = lut[lutIdx + 2];
                buf[dst + 3] = lut[lutIdx + 3];
              }
            }

            offCtx.putImageData(imgData, 0, 0);

            tCtx.save();
            tCtx.beginPath();
            tCtx.rect(0, 0, plotW, h);
            tCtx.clip();
            tCtx.globalAlpha = baseOpacity;
            tCtx.imageSmoothingEnabled = true;
            tCtx.imageSmoothingQuality = 'high';
            tCtx.drawImage(off, 0, topPx, plotW, spanH);
            tCtx.restore();
          }
        }
      } else if (filteredBins.length > 0) {
        // Snapshot horizontal thermal gradient profile (when Historical 2D toggle is OFF)
        for (const bin of filteredBins) {
          const yTop = series.priceToCoordinate(bin.priceHigh);
          const yBot = series.priceToCoordinate(bin.priceLow);
          if (yTop === null || yBot === null) continue;
          const top = Math.min(yTop, yBot);
          const bandH = Math.max(2, Math.abs(yBot - yTop));
          if (top + bandH < 0 || top > h) continue;

          const rawScore =
            prefs.sideFilter === 'BUY_SIDE'
              ? bin.buyScore ?? bin.densityScore
              : prefs.sideFilter === 'SELL_SIDE'
              ? bin.sellScore ?? bin.densityScore
              : bin.densityScore;
          const scaled = Math.max(0, Math.min(1, (rawScore / 100) * intensityScale));
          if (scaled < 0.04) continue;

          const grad = tCtx.createLinearGradient(plotW, 0, 0, 0);
          grad.addColorStop(0, lutRgbaString(lut, scaled, baseOpacity * 0.96));
          grad.addColorStop(0.55, lutRgbaString(lut, scaled * 0.9, baseOpacity * 0.62));
          grad.addColorStop(1, lutRgbaString(lut, scaled * 0.72, baseOpacity * 0.22));
          tCtx.fillStyle = grad;
          tCtx.fillRect(0, top, plotW, bandH);
        }
      }
    }

    // ─── LAYER 2 (OVER CANDLES): RIGHT-EDGE PROFILE & OPTIONAL SMC/ICT ZONES ──
    // Right-edge compact liquidity & real tick-volume profile histogram
    const profileMaxW = Math.min(48, Math.max(26, Math.round(plotW * 0.09)));
    if (showHeatmap && filteredBins.length > 0) {
      for (const bin of filteredBins) {
        const yTop = series.priceToCoordinate(bin.priceHigh);
        const yBot = series.priceToCoordinate(bin.priceLow);
        if (yTop === null || yBot === null) continue;
        const top = Math.min(yTop, yBot);
        const bandH = Math.max(1.5, Math.abs(yBot - yTop));
        if (top + bandH < 0 || top > h) continue;

        const rawScore =
          prefs.sideFilter === 'BUY_SIDE'
            ? bin.buyScore ?? bin.densityScore
            : prefs.sideFilter === 'SELL_SIDE'
            ? bin.sellScore ?? bin.densityScore
            : bin.densityScore;
        const scaled = Math.max(0, Math.min(1, (rawScore / 100) * intensityScale));
        if (scaled > 0.06) {
          const bw = Math.max(2, scaled * profileMaxW);
          oCtx.fillStyle = lutRgbaString(lut, scaled, 0.78);
          oCtx.fillRect(plotW - bw, top + 0.5, bw, Math.max(1, bandH - 1));
        }

        if (prefs.showTickVolumeProfile && hasTickVolume && (bin.volumeScore ?? 0) > 4) {
          const vNorm = Math.max(0, Math.min(1, (bin.volumeScore || 0) / 100));
          const vw = Math.max(2, vNorm * (profileMaxW * 0.7));
          oCtx.fillStyle = isLight ? 'rgba(180, 130, 10, 0.45)' : 'rgba(245, 215, 110, 0.52)';
          oCtx.fillRect(plotW - vw, top + bandH * 0.35, vw, Math.max(1, bandH * 0.3));
        }
      }
    }

    // Optional distinct SMC/ICT liquidity zones & price lines
    if (
      (prefs.showZonesOverlay || prefs.showPriceLines || prefs.showLabels) &&
      filteredZones.length > 0
    ) {
      const placedLabelYs: number[] = [];
      for (const z of filteredZones) {
        const yCenter = series.priceToCoordinate(z.price);
        if (yCenter === null || yCenter < -20 || yCenter > h + 20) continue;

        const color = prefs.categoryColors[z.category] || '#D4AF37';
        const isSelected = selectedZone?.id === z.id;
        const isHovered = hoveredZone?.id === z.id;

        if (prefs.showZonesOverlay || isSelected || isHovered) {
          const yTopRaw = series.priceToCoordinate(z.priceHigh);
          const yBotRaw = series.priceToCoordinate(z.priceLow);
          if (yTopRaw !== null && yBotRaw !== null) {
            const top = Math.min(yTopRaw, yBotRaw);
            const bandH = Math.max(3, Math.abs(yBotRaw - yTopRaw));
            const alpha = z.swept
              ? 0.1
              : isSelected || isHovered
              ? 0.28
              : z.intensity === 'HIGH'
              ? 0.16
              : 0.1;
            oCtx.fillStyle = hexToRgba(color, alpha);
            oCtx.fillRect(0, top, plotW, bandH);
            if (isSelected || isHovered) {
              oCtx.strokeStyle = color;
              oCtx.lineWidth = isSelected ? 1.4 : 1;
              oCtx.strokeRect(0.5, top, plotW - 1, bandH);
            }
          }
        }

        if (prefs.showPriceLines && (isSelected || isHovered || prefs.showZonesOverlay || z.score >= 62)) {
          oCtx.save();
          if (z.swept) oCtx.setLineDash([2, 5]);
          else if (z.category === 'PDH_PDL' || z.category === 'PWH_PWL' || z.category === 'SESSION_HL') {
            oCtx.setLineDash([6, 4]);
          } else {
            oCtx.setLineDash([3, 3]);
          }
          oCtx.strokeStyle = hexToRgba(
            color,
            isSelected || isHovered ? 0.96 : z.swept ? 0.35 : prefs.showZonesOverlay ? 0.65 : 0.42
          );
          oCtx.lineWidth = isSelected ? 1.5 : z.intensity === 'HIGH' ? 1.05 : 0.8;
          oCtx.beginPath();
          oCtx.moveTo(0, yCenter);
          oCtx.lineTo(plotW, yCenter);
          oCtx.stroke();
          oCtx.restore();
        }

        if (prefs.showLabels || isSelected || isHovered) {
          const needsDraw =
            isSelected ||
            isHovered ||
            (z.score >= 56 && placedLabelYs.every((py) => Math.abs(py - yCenter) >= 17));
          if (needsDraw) {
            placedLabelYs.push(yCenter);
            const tag = `${z.shortTag} ${z.price.toFixed(dec)} · ${z.score}${z.swept ? ' S' : ''}`;
            oCtx.font = `${isSelected ? 'bold ' : ''}10px ui-monospace, SFMono-Regular, Menlo, monospace`;
            const tw = oCtx.measureText(tag).width + 10;
            const bx = Math.max(6, plotW - profileMaxW - tw - 6);
            const by = Math.max(4, Math.min(h - 20, yCenter - 8));

            oCtx.fillStyle = isLight ? 'rgba(255,255,255,0.94)' : 'rgba(10,10,10,0.9)';
            oCtx.fillRect(bx, by, tw, 16);
            oCtx.strokeStyle = hexToRgba(color, isSelected ? 1 : 0.78);
            oCtx.lineWidth = 1;
            oCtx.strokeRect(bx, by, tw, 16);
            oCtx.fillStyle = isSelected ? (isLight ? '#8A6708' : '#F5D76E') : color;
            oCtx.textAlign = 'left';
            oCtx.textBaseline = 'middle';
            oCtx.fillText(tag, bx + 5, by + 8.5);
          }
        }
      }
    }

    // Compact bottom-left Thermal Spectrum Legend (drawn directly on overlay canvas)
    if (showHeatmap && plotW >= 180) {
      const legendW = Math.min(186, plotW - 16);
      const legendH = 26;
      const lx = 8;
      const ly = Math.max(6, h - legendH - 28);
      oCtx.fillStyle = isLight ? 'rgba(255,255,255,0.88)' : 'rgba(8,8,10,0.82)';
      oCtx.fillRect(lx, ly, legendW, legendH);
      oCtx.strokeStyle = isLight ? 'rgba(180,145,45,0.5)' : 'rgba(212,175,55,0.4)';
      oCtx.lineWidth = 1;
      oCtx.strokeRect(lx, ly, legendW, legendH);

      const barX = lx + 6;
      const barY = ly + 5;
      const barW = legendW - 12;
      const barH = 6;
      const spec = oCtx.createLinearGradient(barX, 0, barX + barW, 0);
      spec.addColorStop(0.0, '#0a143e');
      spec.addColorStop(0.2, '#185cff');
      spec.addColorStop(0.4, '#00d8ff');
      spec.addColorStop(0.6, '#19e66b');
      spec.addColorStop(0.8, '#ffe629');
      spec.addColorStop(0.92, '#ff6a00');
      spec.addColorStop(1.0, '#ff1e1e');
      oCtx.fillStyle = spec;
      oCtx.fillRect(barX, barY, barW, barH);

      oCtx.font = 'bold 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      oCtx.textBaseline = 'top';
      oCtx.fillStyle = isLight ? '#374151' : '#CFCFCF';
      oCtx.textAlign = 'left';
      oCtx.fillText('LOW', barX, barY + 9);
      oCtx.textAlign = 'center';
      oCtx.fillStyle = isLight ? '#926F0F' : '#F5D76E';
      const modeLbl = prefs.showHistoricalHeatmap
        ? prefs.sideFilter === 'ALL'
          ? '2D LIQUIDITY HEAT'
          : `${prefs.sideFilter.replace('_', ' ')} HEAT`
        : 'SNAPSHOT PROFILE';
      oCtx.fillText(modeLbl, barX + barW / 2, barY + 9);
      oCtx.textAlign = 'right';
      oCtx.fillStyle = '#FF4D5A';
      oCtx.fillText('EXTREME', barX + barW, barY + 9);
    }
  }, [
    data,
    filteredBins,
    filteredZones,
    gridColLogicals,
    hoveredZone?.id,
    prefs.categoryColors,
    prefs.heatmapIntensityScale,
    prefs.heatmapOpacity,
    prefs.intensityFilter,
    prefs.showHistoricalHeatmap,
    prefs.showLabels,
    prefs.showPriceLines,
    prefs.showThermalHeatmap,
    prefs.showTickVolumeProfile,
    prefs.showZonesOverlay,
    prefs.sideFilter,
    selectedZone?.id,
    themeMode,
  ]);

  const scheduleDraw = useCallback(() => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    if (drawRafRef.current !== null) return;
    drawRafRef.current = requestAnimationFrame(() => {
      drawRafRef.current = null;
      if (!chartRef.current || !candleSeriesRef.current) return;
      try {
        drawLayers();
      } catch {
        // ignore disposed chart draw calls
      }
    });
  }, [drawLayers]);

  // Initialize transparent-background lightweight-charts instance ON TOP of thermal canvas
  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el) return;

    const isLight = themeMode === 'light';
    let disposed = false;
    let chart: IChartApi | null = null;
    let unsubRange: unknown = null;
    let unsubCrosshair: unknown = null;
    let resizeRafId: number | null = null;

    const initChart = (w: number, h: number) => {
      if (disposed || chart || w <= 0 || h <= 0 || !el.isConnected) return;
      setViewportSize({ w: Math.floor(w), h: Math.floor(h) });

      const created = createChart(el, {
        width: Math.floor(w),
        height: Math.floor(h),
        layout: {
          background: { type: ColorType.Solid, color: 'rgba(0,0,0,0)' },
          textColor: isLight ? '#374151' : '#B8B8B8',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          fontSize: 10,
        },
        grid: {
          vertLines: { color: isLight ? 'rgba(148,163,184,0.22)' : 'rgba(255, 255, 255, 0.05)' },
          horzLines: { color: isLight ? 'rgba(148,163,184,0.22)' : 'rgba(255, 255, 255, 0.05)' },
        },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: { color: 'rgba(212, 175, 55, 0.6)', labelBackgroundColor: '#D4AF37' },
          horzLine: { color: 'rgba(212, 175, 55, 0.6)', labelBackgroundColor: '#D4AF37' },
        },
        rightPriceScale: {
          borderColor: isLight ? 'rgba(180,145,45,0.45)' : 'rgba(212,175,55,0.28)',
          scaleMargins: { top: 0.06, bottom: 0.06 },
        },
        timeScale: {
          borderColor: isLight ? 'rgba(180,145,45,0.45)' : 'rgba(212,175,55,0.28)',
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 4,
        },
        handleScale: true,
        handleScroll: true,
      });

      const candleTheme = loadSavedChartTheme();
      const candleSeries = created.addSeries(CandlestickSeries, {
        upColor: candleTheme.bullishCandle,
        downColor: candleTheme.bearishCandle,
        borderVisible: true,
        borderUpColor: isLight ? '#047857' : '#FFFFFF',
        borderDownColor: isLight ? '#B91C1C' : '#FF99A4',
        wickUpColor: candleTheme.bullishWick,
        wickDownColor: candleTheme.bearishWick,
      });

      chart = created;
      chartRef.current = created;
      candleSeriesRef.current = candleSeries;
      setChartReadyRev((r) => r + 1);

      unsubRange = created.timeScale().subscribeVisibleLogicalRangeChange(() => {
        if (!disposed) scheduleDraw();
      });
      unsubCrosshair = created.subscribeCrosshairMove(() => {
        if (!disposed) scheduleDraw();
      });
    };

    const rect0 = el.getBoundingClientRect();
    if (rect0.width > 0 && rect0.height > 0) {
      initChart(rect0.width, rect0.height);
    }

    const ro = new ResizeObserver(() => {
      if (disposed || resizeRafId !== null) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        if (disposed || !el || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        setViewportSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
        if (!chart) {
          initChart(r.width, r.height);
          return;
        }
        if (chartRef.current !== chart) return;
        try {
          chart.applyOptions({ width: Math.floor(r.width), height: Math.floor(r.height) });
          scheduleDraw();
        } catch {
          // ignore disposed chart
        }
      });
    });
    ro.observe(el);

    return () => {
      disposed = true;
      ro.disconnect();
      if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
      if (drawRafRef.current !== null) cancelAnimationFrame(drawRafRef.current);
      drawRafRef.current = null;
      const activeChart = chart;
      chartRef.current = null;
      candleSeriesRef.current = null;
      if (activeChart) {
        try {
          if (typeof unsubRange === 'function') (unsubRange as () => void)();
          if (typeof unsubCrosshair === 'function') (unsubCrosshair as () => void)();
        } catch {
          // ignore disposed chart
        }
        try {
          activeChart.remove();
        } catch {
          // ignore double-dispose
        }
      }
    };
  }, [scheduleDraw, themeMode]);

  // Feed candles into series on data update
  useEffect(() => {
    const series = candleSeriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart || !data) return;

    try {
      const dec = data.pairInfo.decimals;
      series.applyOptions({
        priceFormat: {
          type: 'price',
          precision: dec,
          minMove: Number(Math.pow(10, -dec).toFixed(dec)),
        },
      });

      if (data.candles.length > 0) {
        series.setData(
          data.candles.map((c) => ({
            time: c.time as Time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          }))
        );
        chart.timeScale().fitContent();
      } else {
        series.setData([]);
      }
    } catch {
      return;
    }
    const timer = window.setTimeout(scheduleDraw, 35);
    return () => clearTimeout(timer);
  }, [chartReadyRev, data, scheduleDraw]);

  // Redraw layers whenever filters/opacity/intensity/mode change
  useEffect(() => {
    scheduleDraw();
  }, [scheduleDraw, drawLayers]);

  const findNearestZoneAtY = useCallback(
    (localY: number): ForexLiquidityZone | null => {
      const series = candleSeriesRef.current;
      if (!series || !chartRef.current || filteredZones.length === 0) return null;
      try {
        const priceAtY = series.coordinateToPrice(localY);
        if (priceAtY === null || !Number.isFinite(priceAtY)) return null;

        let best: ForexLiquidityZone | null = null;
        let bestPixelDist = 18;
        for (const z of filteredZones) {
          const yZone = series.priceToCoordinate(z.price);
          if (yZone === null) continue;
          const dist = Math.abs(yZone - localY);
          if (dist <= bestPixelDist) {
            bestPixelDist = dist;
            best = z;
          }
        }
        if (!best) {
          best =
            filteredZones.find((z) => priceAtY >= z.priceLow && priceAtY <= z.priceHigh) || null;
        }
        return best;
      } catch {
        return null;
      }
    },
    [filteredZones]
  );

  const handleViewportMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = chartBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = findNearestZoneAtY(y);
    setHoveredZone(hit);
    setHoverPointer(hit ? { x, y } : null);
  };

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const down = pointerDownPosRef.current;
    if (down) {
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      if (moved > 8) return;
    }
    const box = chartBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const hit = findNearestZoneAtY(e.clientY - rect.top);
    if (hit) setSelectedZone(hit);
  };

  const handleZoom = (direction: 'in' | 'out') => {
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const span = range.to - range.from;
    const delta = span * (direction === 'in' ? 0.18 : -0.22);
    chart.timeScale().setVisibleLogicalRange({
      from: range.from + delta,
      to: range.to - delta * 0.25,
    });
    scheduleDraw();
  };

  const handleResetView = () => {
    chartRef.current?.timeScale().fitContent();
    scheduleDraw();
  };

  const activePair =
    pairsList.find((p) => p.symbol === prefs.symbol) || data?.pairInfo || FALLBACK_PAIRS[0];
  const decimals = activePair.decimals;
  const breakdown = data?.dataSourceBreakdown;
  const hasTickVol = Boolean(breakdown?.hasTickVolume);

  // Compute viewport-clamped tooltip position for narrow mobile screens
  const tooltipStyle = useMemo<React.CSSProperties>(() => {
    if (!hoverPointer) return {};
    const tw = Math.min(256, Math.max(160, viewportSize.w - 16));
    const th = 104;
    let left = hoverPointer.x + 14;
    if (left + tw > viewportSize.w - 8) {
      left = Math.max(8, hoverPointer.x - tw - 14);
    }
    let top = hoverPointer.y - 16;
    if (top + th > viewportSize.h - 8) {
      top = Math.max(8, viewportSize.h - th - 8);
    }
    top = Math.max(8, top);
    return { left, top, width: tw };
  }, [hoverPointer, viewportSize.h, viewportSize.w]);

  if (viewMode === 'footprint') {
    return (
      <div className="p-2.5 sm:p-4 lg:p-6 space-y-3 max-w-[1680px] mx-auto w-full">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#302719] bg-[#0D0D0D] px-3 py-2 font-mono text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('heatmap')}
              className="h-7 px-2.5 sm:px-3 rounded border border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
            >
              Thermal Heatmap
            </button>
            <button
              type="button"
              onClick={() => setViewMode('footprint')}
              className="h-7 px-2.5 sm:px-3 rounded border border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold cursor-pointer"
            >
              Forex Footprint
            </button>
          </div>
          <span className="text-[10px] text-[#A6A6A6]">
            OTC FX uses labeled tick-volume estimates (no centralized executed contracts)
          </span>
        </div>
        <FootprintChartPanel
          title="AH FOREX & METALS FOOTPRINT HEATMAP"
          initialSymbol={prefs.symbol}
          initialTimeframe={prefs.timeframe === '1W' ? '1D' : prefs.timeframe}
          symbols={pairsList.map((p) => p.symbol)}
          mode="FOREX"
          onSymbolChange={(next) => setPrefs((p) => ({ ...p, symbol: next }))}
        />
      </div>
    );
  }

  const isLight = themeMode === 'light';
  const enabledCatsCount = CATEGORY_META.filter((c) => prefs.enabledCategories[c.id]).length;

  return (
    <div
      ref={wrapperRef}
      className={
        isFullscreen
          ? `fixed inset-0 z-[85] overflow-y-auto p-2 sm:p-4 space-y-2.5 ${
              isLight ? 'bg-[#F8F5EC]' : 'bg-[#050505]'
            }`
          : 'p-2.5 sm:p-4 lg:p-5 space-y-3 max-w-[1680px] mx-auto w-full'
      }
    >
      {/* Clean Minimal Top Header Bar — All Controls Consolidated Under Settings */}
      <div className="rounded-xl border border-[#D4AF37]/45 bg-[#0D0D0D] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {/* Mode Switcher */}
          <div className="inline-flex items-center rounded-lg border border-[#302719] bg-[#050505] p-0.5 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode('heatmap')}
              className="h-7 px-2.5 rounded-md bg-[#D4AF37] text-[#050505] font-bold cursor-pointer"
            >
              Thermal Heatmap
            </button>
            <button
              type="button"
              onClick={() => setViewMode('footprint')}
              className="h-7 px-2.5 rounded-md text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
            >
              Forex Footprint
            </button>
          </div>

          <div className="flex items-center gap-2 min-w-0">
            <Flame className="w-4 h-4 text-[#D4AF37] shrink-0" />
            <span className="font-display text-sm sm:text-base font-bold text-[#F5D76E] tracking-tight truncate">
              {activePair.displayPair} · {prefs.timeframe}
            </span>
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold ${
                data?.status === 'LIVE'
                  ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                  : data?.status === 'DELAYED'
                  ? 'border-[#D4AF37]/60 bg-[#1A1710] text-[#F5D76E]'
                  : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  data?.status === 'LIVE'
                    ? 'bg-[#00D68F]'
                    : data?.status === 'DELAYED'
                    ? 'bg-[#D4AF37]'
                    : 'bg-[#FF4D5A]'
                }`}
              />
              <span>{data?.status || (loading ? 'CONNECTING' : 'UNAVAILABLE')}</span>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => void fetchHeatmap(true)}
            disabled={refreshing}
            className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="h-8 px-3 rounded-lg border border-[#D4AF37] bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>SETTINGS</span>
            <span className="px-1 py-0.2 rounded bg-black/15 text-[9px] font-bold">
              {enabledCatsCount}/{CATEGORY_META.length}
            </span>
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => handleZoom('in')}
              title="Zoom In"
              className="w-8 h-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5] flex items-center justify-center cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleZoom('out')}
              title="Zoom Out"
              className="w-8 h-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5] flex items-center justify-center cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleResetView}
              title="Reset Chart Zoom & Pan"
              className="w-8 h-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {onOpenCharts && (
            <button
              type="button"
              onClick={() => onOpenCharts(prefs.symbol, prefs.timeframe)}
              className="h-8 px-2.5 rounded-lg border border-[#D4AF37]/60 bg-[#1A1710] hover:border-[#D4AF37] text-[#F5D76E] font-semibold cursor-pointer"
            >
              Terminal Chart
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
            className="h-8 w-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Consolidated Settings Popup Drawer */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-5"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            className={`w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border shadow-2xl p-4 sm:p-5 space-y-5 font-mono text-xs ${
              isLight
                ? 'border-[#D4AF37]/60 bg-[#FFFFFF] text-[#1A1710]'
                : 'border-[#D4AF37]/60 bg-[#0D0D0D] text-[#F5F5F5]'
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#302719] pb-3">
              <div className="flex items-center gap-2 text-[#F5D76E] font-bold text-sm">
                <SlidersHorizontal className="w-4 h-4 text-[#D4AF37]" />
                <span>Heatmap &amp; Liquidity Settings</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPrefs((p) => ({ ...DEFAULT_PREFS, symbol: p.symbol, timeframe: p.timeframe }))
                  }
                  className="h-7 px-2.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
                >
                  Reset Defaults
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  className="h-7 w-7 rounded border border-[#302719] hover:border-[#D4AF37] flex items-center justify-center text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Section 1: Instrument, Timeframe & Polling */}
            <div className="space-y-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">
                1. Instrument, Timeframe &amp; Sampling
              </div>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-5 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] text-[#A6A6A6]">
                    <span>INSTRUMENTS ({pairsList.length} AUTO-SYNC)</span>
                    <input
                      type="text"
                      value={pairSearch}
                      onChange={(e) => setPairSearch(e.target.value)}
                      placeholder="Search pairs..."
                      className="w-28 h-6 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <AssetLogo symbol={prefs.symbol} size="sm" />
                    <select
                      value={prefs.symbol}
                      onChange={(e) => setPrefs((p) => ({ ...p, symbol: e.target.value }))}
                      className="flex-1 min-w-0 h-8 px-2 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-[#F5D76E] font-semibold focus:outline-none cursor-pointer text-[11px]"
                    >
                      {groupedPairs.MAJOR.length > 0 && (
                        <optgroup label="Major Forex Pairs">
                          {groupedPairs.MAJOR.map((p) => (
                            <option key={p.symbol} value={p.symbol}>
                              {p.displayPair} — {p.name}
                              {p.isCustom ? ' [Custom]' : ''}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {groupedPairs.METALS.length > 0 && (
                        <optgroup label="Gold & Silver">
                          {groupedPairs.METALS.map((p) => (
                            <option key={p.symbol} value={p.symbol}>
                              {p.displayPair} — {p.name}
                              {p.isCustom ? ' [Custom]' : ''}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {groupedPairs.CROSS.length > 0 && (
                        <optgroup label="Minor & Cross Pairs">
                          {groupedPairs.CROSS.map((p) => (
                            <option key={p.symbol} value={p.symbol}>
                              {p.displayPair} — {p.name}
                              {p.isCustom ? ' [Custom]' : ''}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {groupedPairs.CFD_INDEX.length > 0 && (
                        <optgroup label="CFD / Indices / Energy">
                          {groupedPairs.CFD_INDEX.map((p) => (
                            <option key={p.symbol} value={p.symbol}>
                              {p.displayPair} — {p.name}
                              {p.isCustom ? ' [Custom]' : ''}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                </div>

                <div className="md:col-span-7 space-y-1.5">
                  <span className="block text-[10px] text-[#A6A6A6]">TIMEFRAME</span>
                  <div className="grid grid-cols-4 sm:grid-cols-8 gap-1">
                    {TIMEFRAMES.map((tf) => (
                      <button
                        key={tf}
                        type="button"
                        onClick={() => setPrefs((p) => ({ ...p, timeframe: tf }))}
                        className={`h-8 rounded border text-[11px] font-semibold cursor-pointer ${
                          prefs.timeframe === tf
                            ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                            : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5D76E]'
                        }`}
                      >
                        {tf}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Quick Pairs Chips inside Settings */}
              <div className="flex flex-wrap gap-1 pt-1">
                {pairsList.map((p) => (
                  <button
                    key={p.symbol}
                    type="button"
                    onClick={() => setPrefs((prev) => ({ ...prev, symbol: p.symbol }))}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                      prefs.symbol === p.symbol
                        ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:text-[#F5D76E]'
                    }`}
                  >
                    <AssetLogo symbol={p.symbol} size="xs" />
                    <span>{p.displayPair}</span>
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                <label className="space-y-1">
                  <span className="block text-[10px] text-[#A6A6A6]">LOOKBACK</span>
                  <select
                    value={prefs.lookbackBars}
                    onChange={(e) => setPrefs((p) => ({ ...p, lookbackBars: Number(e.target.value) }))}
                    className="w-full h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] text-[11px]"
                  >
                    <option value={120}>120 Bars</option>
                    <option value={220}>220 Bars</option>
                    <option value={320}>320 Bars</option>
                    <option value={450}>450 Bars</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="block text-[10px] text-[#A6A6A6]">INTENSITY TIER</span>
                  <select
                    value={prefs.intensityFilter}
                    onChange={(e) =>
                      setPrefs((p) => ({
                        ...p,
                        intensityFilter: e.target.value as 'ALL' | ForexLiquidityIntensity,
                      }))
                    }
                    className="w-full h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] text-[11px]"
                  >
                    <option value="ALL">All Levels</option>
                    <option value="HIGH">High Only (≥70)</option>
                    <option value="MEDIUM">Medium (42–69)</option>
                    <option value="LOW">Low (&lt;42)</option>
                  </select>
                </label>
                <div className="space-y-1">
                  <span className="block text-[10px] text-[#A6A6A6]">AUTO REFRESH</span>
                  <button
                    type="button"
                    onClick={() => setPrefs((p) => ({ ...p, autoRefresh: !p.autoRefresh }))}
                    className={`w-full h-8 px-2 rounded border text-[11px] font-semibold cursor-pointer ${
                      prefs.autoRefresh
                        ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    Auto Refresh: {prefs.autoRefresh ? 'ON' : 'OFF'}
                  </button>
                </div>
                <label className="space-y-1">
                  <span className="block text-[10px] text-[#A6A6A6]">REFRESH INTERVAL</span>
                  <select
                    value={prefs.refreshIntervalSec}
                    onChange={(e) =>
                      setPrefs((p) => ({ ...p, refreshIntervalSec: Number(e.target.value) as 10 | 30 | 60 }))
                    }
                    className="w-full h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E] text-[11px]"
                  >
                    <option value={10}>10s</option>
                    <option value={30}>30s</option>
                    <option value={60}>60s</option>
                  </select>
                </label>
              </div>
            </div>

            {/* Section 2: Heatmap Visual & Overlay Toggles */}
            <div className="space-y-3 border-t border-[#302719] pt-4">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">
                2. Thermal Heatmap &amp; Overlay Controls
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPrefs((p) => ({ ...p, showThermalHeatmap: !p.showThermalHeatmap }))}
                  className={`h-8 px-3 rounded border inline-flex items-center gap-1.5 font-semibold cursor-pointer ${
                    prefs.showThermalHeatmap
                      ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  {prefs.showThermalHeatmap ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span>Heatmap {prefs.showThermalHeatmap ? 'ON' : 'OFF'}</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setPrefs((p) => ({ ...p, showHistoricalHeatmap: !p.showHistoricalHeatmap }))
                  }
                  className={`h-8 px-3 rounded border inline-flex items-center gap-1.5 cursor-pointer ${
                    prefs.showHistoricalHeatmap
                      ? 'border-[#22D3EE]/60 bg-[#071D26] text-[#22D3EE]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>{prefs.showHistoricalHeatmap ? '2D Historical Matrix' : 'Snapshot Profile'}</span>
                </button>

                <div className="inline-flex rounded border border-[#302719] bg-[#050505] overflow-hidden">
                  {(['ALL', 'BUY_SIDE', 'SELL_SIDE'] as const).map((mode) => {
                    const active = prefs.sideFilter === mode;
                    const label = mode === 'ALL' ? 'ALL SIDES' : mode === 'BUY_SIDE' ? 'BUY-SIDE' : 'SELL-SIDE';
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPrefs((p) => ({ ...p, sideFilter: mode }))}
                        className={`h-8 px-2.5 text-[10px] font-semibold cursor-pointer ${
                          active
                            ? mode === 'BUY_SIDE'
                              ? 'bg-[#00D68F] text-[#050505]'
                              : mode === 'SELL_SIDE'
                              ? 'bg-[#FF4D5A] text-[#050505]'
                              : 'bg-[#1A1710] text-[#F5D76E]'
                            : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setPrefs((p) => ({ ...p, showZonesOverlay: !p.showZonesOverlay }))}
                  className={`h-8 px-2.5 rounded border cursor-pointer ${
                    prefs.showZonesOverlay
                      ? 'border-[#A78BFA]/70 bg-[#1B1329] text-[#C4B5FD]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  SMC Boxes {prefs.showZonesOverlay ? 'ON' : 'OFF'}
                </button>

                <button
                  type="button"
                  disabled={!hasTickVol}
                  onClick={() =>
                    setPrefs((p) => ({ ...p, showTickVolumeProfile: !p.showTickVolumeProfile }))
                  }
                  className={`h-8 px-2.5 rounded border inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 ${
                    hasTickVol && prefs.showTickVolumeProfile
                      ? 'border-[#F5D76E]/60 bg-[#1A1710] text-[#F5D76E]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>{hasTickVol ? 'Tick Vol ON/OFF' : 'Tick Vol N/A'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPrefs((p) => ({ ...p, showSweptZones: !p.showSweptZones }))}
                  className={`h-8 px-2.5 rounded border cursor-pointer ${
                    prefs.showSweptZones
                      ? 'border-[#FB7185]/60 bg-[#1E0E13] text-[#FB7185]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  Swept Zones {prefs.showSweptZones ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <label className="flex items-center justify-between gap-3 p-2.5 rounded border border-[#302719] bg-[#050505]">
                  <span>Intensity Scale ({prefs.heatmapIntensityScale.toFixed(1)}x)</span>
                  <input
                    type="range"
                    min={4}
                    max={20}
                    step={1}
                    value={Math.round(prefs.heatmapIntensityScale * 10)}
                    onChange={(e) =>
                      setPrefs((p) => ({ ...p, heatmapIntensityScale: Number(e.target.value) / 10 }))
                    }
                    className="w-32 accent-[#00d8ff] cursor-pointer"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 p-2.5 rounded border border-[#302719] bg-[#050505]">
                  <span>Layer Opacity ({Math.round(prefs.heatmapOpacity * 100)}%)</span>
                  <input
                    type="range"
                    min={15}
                    max={95}
                    step={5}
                    value={Math.round(prefs.heatmapOpacity * 100)}
                    onChange={(e) =>
                      setPrefs((p) => ({ ...p, heatmapOpacity: Number(e.target.value) / 100 }))
                    }
                    className="w-32 accent-[#D4AF37] cursor-pointer"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-5 text-[11px]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.showPriceLines}
                    onChange={(e) => setPrefs((p) => ({ ...p, showPriceLines: e.target.checked }))}
                    className="accent-[#D4AF37]"
                  />
                  <span>Show Zone Price Lines</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.showLabels}
                    onChange={(e) => setPrefs((p) => ({ ...p, showLabels: e.target.checked }))}
                    className="accent-[#D4AF37]"
                  />
                  <span>Show Zone Tags</span>
                </label>
              </div>
            </div>

            {/* Section 3: SMC Category Filters & Custom Colors */}
            <div className="space-y-2.5 border-t border-[#302719] pt-4">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">
                3. SMC / ICT Categories &amp; Custom Colors
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {CATEGORY_META.map((cat) => {
                  const active = prefs.enabledCategories[cat.id];
                  const color = prefs.categoryColors[cat.id] || cat.defaultColor;
                  return (
                    <div
                      key={cat.id}
                      className="flex items-center justify-between gap-2 p-2 rounded border border-[#302719] bg-[#050505]"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setPrefs((p) => ({
                            ...p,
                            enabledCategories: { ...p.enabledCategories, [cat.id]: !active },
                          }))
                        }
                        className="flex items-center gap-2 min-w-0 text-left cursor-pointer"
                      >
                        <span
                          className="w-3 h-3 rounded-full shrink-0 border border-white/20"
                          style={{ backgroundColor: active ? color : '#555555' }}
                        />
                        <span className={`truncate ${active ? 'font-semibold' : 'opacity-50 line-through'}`}>
                          {cat.label} ({cat.short})
                        </span>
                      </button>
                      <input
                        type="color"
                        value={color}
                        onChange={(e) =>
                          setPrefs((p) => ({
                            ...p,
                            categoryColors: { ...p.categoryColors, [cat.id]: e.target.value.toUpperCase() },
                          }))
                        }
                        className="w-7 h-5 p-0 border border-[#302719] rounded bg-transparent cursor-pointer shrink-0"
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Section 4: Data Provenance & Methodology */}
            <div className="space-y-2.5 border-t border-[#302719] pt-4">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">
                  4. OTC Data Provenance &amp; Methodology
                </span>
                <button
                  type="button"
                  onClick={() => setMethodologyOpen((v) => !v)}
                  className="text-[10px] text-[#F5D76E] hover:underline cursor-pointer"
                >
                  {methodologyOpen ? 'Hide Details' : 'Expand Methodology'}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
                <div className="px-2.5 py-1.5 rounded border border-[#00D68F]/30 bg-[#050505]">
                  <div className="text-[#A6A6A6]">OHLC FEED</div>
                  <div className="text-[#00D68F] font-semibold truncate">{data?.source || 'PENDING'}</div>
                </div>
                <div className="px-2.5 py-1.5 rounded border border-[#302719] bg-[#050505]">
                  <div className="text-[#A6A6A6]">TICK VOL</div>
                  <div className="text-[#22D3EE] font-semibold truncate">
                    {breakdown ? (hasTickVol ? `REAL (${breakdown.tickVolumeBarsCount})` : 'UNAVAILABLE') : '—'}
                  </div>
                </div>
                <div className="px-2.5 py-1.5 rounded border border-[#F59E0B]/35 bg-[#050505]">
                  <div className="text-[#A6A6A6]">L2 BOOK</div>
                  <div className="text-[#F59E0B] font-semibold">OTC N/A</div>
                </div>
                <div className="px-2.5 py-1.5 rounded border border-[#D4AF37]/35 bg-[#050505]">
                  <div className="text-[#A6A6A6]">UPDATED</div>
                  <div className="text-[#F5D76E] font-semibold">
                    {data?.lastUpdated ? new Date(data.lastUpdated).toLocaleTimeString() : '—'}
                  </div>
                </div>
              </div>
              {methodologyOpen && data?.methodology && (
                <div className="rounded border border-[#D4AF37]/50 bg-[#1A1710] p-3 space-y-1.5 text-[11px]">
                  <div className="font-bold text-[#F5D76E]">{data.methodology.title}</div>
                  <p className="text-[#F5F5F5]">{data.methodology.calculationSummary}</p>
                  <p className="text-[#F5D76E]">{data.methodology.otcDisclosure}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Key Live Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono text-xs">
        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[9px] text-[#A6A6A6]">SPOT ({activePair.displayPair})</div>
          <div className="mt-0.5 text-sm sm:text-base font-bold text-[#F5D76E] tabular-nums">
            {data?.currentPrice ? data.currentPrice.toFixed(decimals) : '—'}
          </div>
          <div className="text-[9px] text-[#A6A6A6] truncate">
            Spread: {data?.spreadPips ?? '—'}p · ATR: {data?.atrPips ? `${data.atrPips}p` : '—'}
          </div>
        </div>

        <div className="rounded-lg border border-[#00D68F]/35 bg-[#0D0D0D] p-2.5">
          <div className="text-[9px] text-[#00D68F]">NEAREST BUY-SIDE</div>
          <div className="mt-0.5 text-sm sm:text-base font-bold text-[#F5F5F5] tabular-nums">
            {data?.summary.nearestBsl ? data.summary.nearestBsl.price.toFixed(decimals) : '—'}
          </div>
          <div className="text-[9px] text-[#A6A6A6] truncate">
            {data?.summary.nearestBsl
              ? `+${data.summary.nearestBsl.distancePips}p · ${data.summary.nearestBsl.score}/100`
              : 'None active'}
          </div>
        </div>

        <div className="rounded-lg border border-[#FF4D5A]/35 bg-[#0D0D0D] p-2.5">
          <div className="text-[9px] text-[#FF4D5A]">NEAREST SELL-SIDE</div>
          <div className="mt-0.5 text-sm sm:text-base font-bold text-[#F5F5F5] tabular-nums">
            {data?.summary.nearestSsl ? data.summary.nearestSsl.price.toFixed(decimals) : '—'}
          </div>
          <div className="text-[9px] text-[#A6A6A6] truncate">
            {data?.summary.nearestSsl
              ? `${data.summary.nearestSsl.distancePips}p · ${data.summary.nearestSsl.score}/100`
              : 'None active'}
          </div>
        </div>

        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[9px] text-[#D4AF37]">PREV DAY H / L</div>
          <div className="mt-0.5 text-[11px] font-bold text-[#F5F5F5] tabular-nums">
            H: {data?.summary.pdh ? data.summary.pdh.toFixed(decimals) : '—'}
          </div>
          <div className="text-[11px] font-bold text-[#A6A6A6] tabular-nums">
            L: {data?.summary.pdl ? data.summary.pdl.toFixed(decimals) : '—'}
          </div>
        </div>

        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[9px] text-[#F5D76E]">PREV WEEK H / L</div>
          <div className="mt-0.5 text-[11px] font-bold text-[#F5F5F5] tabular-nums">
            H: {data?.summary.pwh ? data.summary.pwh.toFixed(decimals) : '—'}
          </div>
          <div className="text-[11px] font-bold text-[#A6A6A6] tabular-nums">
            L: {data?.summary.pwl ? data.summary.pwl.toFixed(decimals) : '—'}
          </div>
        </div>

        <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-2.5">
          <div className="text-[9px] text-[#A6A6A6]">LIQUIDITY DRAW</div>
          <div className="mt-0.5 text-xs sm:text-sm font-bold text-[#F5D76E] truncate">
            {data?.summary.dominantBias.replace(/_/g, ' ') || '—'}
          </div>
          <div className="text-[9px] text-[#A6A6A6]">
            {filteredZones.length} zones · {data?.summary.sweptCount ?? 0} swept
          </div>
        </div>
      </div>

      {/* Main Thermal Heatmap Chart + Zone Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
        <div className="xl:col-span-9 rounded-lg border border-[#302719] bg-[#0D0D0D] overflow-hidden flex flex-col">
          <div className="px-2.5 sm:px-3 py-1.5 border-b border-[#302719] bg-[#080808] flex flex-wrap items-center justify-between gap-2 text-[10px] sm:text-[11px] font-mono">
            <div className="flex items-center gap-1.5 min-w-0">
              <Flame className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
              <span className="text-[#F5D76E] font-semibold truncate">
                {activePair.displayPair} · {prefs.timeframe} ·{' '}
                {prefs.showThermalHeatmap
                  ? prefs.showHistoricalHeatmap
                    ? '2D Thermal Matrix'
                    : 'Thermal Snapshot'
                  : 'Candles Only'}
              </span>
            </div>
            <span className="text-[10px] text-[#A6A6A6]">
              Bars: {data?.candles.length ?? 0} · Grid:{' '}
              {data?.heatmapGrid
                ? `${data.heatmapGrid.times.length}×${data.heatmapGrid.priceLevels.length}`
                : '—'}{' '}
              · Zones: {filteredZones.length}
            </span>
          </div>

          {fetchError && (!data || data.candles.length === 0) ? (
            <div className="h-[360px] sm:h-[460px] flex flex-col items-center justify-center p-6 text-center space-y-3 bg-[#050505]">
              <AlertTriangle className="w-8 h-8 text-[#FF4D5A]" />
              <div className="text-sm font-semibold text-[#F5F5F5]">
                Forex Market Feed Unavailable
              </div>
              <div className="text-xs text-[#A6A6A6] max-w-md">{fetchError}</div>
              <button
                type="button"
                onClick={() => void fetchHeatmap(true)}
                className="h-8 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-semibold cursor-pointer"
              >
                Retry Live Connection
              </button>
            </div>
          ) : (
            <div
              className={`relative w-full max-w-full overflow-hidden ${
                themeMode === 'light' ? 'bg-[#FAF8F3]' : 'bg-[#050505]'
              } ${
                isFullscreen
                  ? 'h-[calc(100vh-175px)] min-h-[420px]'
                  : 'h-[440px] sm:h-[580px] lg:h-[68vh]'
              }`}
              onMouseMove={handleViewportMouseMove}
              onPointerDown={handleViewportPointerDown}
              onClick={handleViewportClick}
              onMouseLeave={() => {
                setHoveredZone(null);
                setHoverPointer(null);
              }}
            >
              {loading && (!data || data.candles.length === 0) && (
                <div className="absolute inset-0 z-40 flex items-center justify-center bg-[#050505]/90 text-xs font-mono text-[#F5D76E] px-4 text-center">
                  Loading verified OHLC bars &amp; computing 2D thermal liquidity heatmap...
                </div>
              )}

              {/* z-0: Real 2D Thermal Liquidity Heatmap Matrix Canvas (under candles) */}
              <canvas
                ref={thermalCanvasRef}
                className="pointer-events-none absolute inset-0 w-full h-full z-0"
              />

              {/* z-10: Transparent lightweight-charts container with crisp OHLC candles on top */}
              <div ref={chartBoxRef} className="relative z-10 w-full h-full" />

              {/* z-20: Right-edge Profile, Optional SMC/ICT Zones, Legend Bar */}
              <canvas
                ref={overlayCanvasRef}
                className="pointer-events-none absolute inset-0 w-full h-full z-20"
              />

              {/* Clamped Hover/Tap Zone Tooltip */}
              {hoveredZone && hoverPointer && (
                <div
                  className="pointer-events-none absolute z-30 rounded border border-[#D4AF37]/80 bg-[#0D0D0D]/95 p-2 shadow-2xl font-mono text-[10px] space-y-1"
                  style={tooltipStyle}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="px-1.5 py-0.5 rounded text-[9px] font-bold text-[#050505]"
                      style={{ backgroundColor: prefs.categoryColors[hoveredZone.category] || '#D4AF37' }}
                    >
                      {hoveredZone.shortTag} · {hoveredZone.intensity}
                    </span>
                    <span className="text-[#F5D76E] font-bold tabular-nums">
                      {hoveredZone.score}/100
                    </span>
                  </div>
                  <div className="text-[#F5F5F5] font-semibold truncate">{hoveredZone.label}</div>
                  <div className="flex justify-between gap-2 text-[#A6A6A6]">
                    <span>{hoveredZone.price.toFixed(decimals)}</span>
                    <span>
                      {hoveredZone.distancePips >= 0 ? '+' : ''}
                      {hoveredZone.distancePips}p ({hoveredZone.distancePct}%)
                    </span>
                  </div>
                  <div className="text-[9px] text-[#A6A6A6]">
                    Touches: {hoveredZone.touches} · {hoveredZone.swept ? 'SWEPT' : 'UNTAPPED'}
                    {hoveredZone.volumeWeight !== undefined ? ` · VolWt ${hoveredZone.volumeWeight}` : ''}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Panel: Selected Zone Inspector + Session Levels */}
        <div className="xl:col-span-3 space-y-3">
          <div className="rounded-lg border border-[#D4AF37]/45 bg-[#0D0D0D] p-3 space-y-2 font-mono text-xs">
            <div className="flex items-center justify-between border-b border-[#302719] pb-1.5">
              <span className="text-[#F5D76E] font-semibold uppercase tracking-wider text-[10px]">
                Liquidity Zone Inspector
              </span>
              {selectedZone && (
                <span
                  className="px-1.5 py-0.5 rounded text-[9px] font-bold text-[#050505]"
                  style={{ backgroundColor: prefs.categoryColors[selectedZone.category] || '#D4AF37' }}
                >
                  {selectedZone.intensity}
                </span>
              )}
            </div>

            {selectedZone ? (
              <div className="space-y-2">
                <div>
                  <div className="text-sm font-bold text-[#F5F5F5] font-sans">
                    {selectedZone.label}
                  </div>
                  <div className="text-[10px] text-[#A6A6A6] mt-0.5">
                    {selectedZone.category.replace(/_/g, ' ')} · Algorithmic Est.
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 bg-[#050505] border border-[#302719] rounded p-2 text-[11px]">
                  <div>
                    <div className="text-[9px] text-[#A6A6A6]">LEVEL PRICE</div>
                    <div className="font-bold text-[#F5D76E] tabular-nums">
                      {selectedZone.price.toFixed(decimals)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] text-[#A6A6A6]">DENSITY SCORE</div>
                    <div className="font-bold text-[#F5F5F5] tabular-nums">
                      {selectedZone.score}/100
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] text-[#A6A6A6]">ZONE RANGE</div>
                    <div className="text-[#F5F5F5] tabular-nums text-[10px]">
                      {selectedZone.priceLow.toFixed(decimals)}–{selectedZone.priceHigh.toFixed(decimals)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] text-[#A6A6A6]">DISTANCE</div>
                    <div className="text-[#F5F5F5] tabular-nums">
                      {selectedZone.distancePips >= 0 ? '+' : ''}
                      {selectedZone.distancePips}p
                    </div>
                  </div>
                  <div>
                    <div className="text-[9px] text-[#A6A6A6]">TOUCHES</div>
                    <div className="text-[#F5F5F5] tabular-nums">{selectedZone.touches}</div>
                  </div>
                  <div>
                    <div className="text-[9px] text-[#A6A6A6]">SWEEP STATUS</div>
                    <div
                      className={
                        selectedZone.swept
                          ? 'text-[#FB7185] font-semibold'
                          : 'text-[#00D68F] font-semibold'
                      }
                    >
                      {selectedZone.swept ? `SWEPT (${selectedZone.sweptCount}x)` : 'UNTAPPED'}
                    </div>
                  </div>
                </div>

                {selectedZone.volumeWeight !== undefined && (
                  <div className="px-2 py-1 rounded border border-[#22D3EE]/35 bg-[#050505] flex items-center justify-between text-[10px]">
                    <span className="text-[#A6A6A6]">Real Tick Volume Weight</span>
                    <span className="text-[#22D3EE] font-bold">{selectedZone.volumeWeight}/100</span>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-[9px] text-[#A6A6A6]">CONTRIBUTING FACTORS</div>
                  <div className="flex flex-wrap gap-1">
                    {selectedZone.contributingFactors.map((f, i) => (
                      <span
                        key={i}
                        className="px-1.5 py-0.5 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5] inline-flex items-center gap-1"
                      >
                        <Check className="w-2.5 h-2.5 text-[#D4AF37]" />
                        <span>{f}</span>
                      </span>
                    ))}
                  </div>
                </div>

                <p className="font-sans text-[11px] text-[#D0D0D0] leading-relaxed border-t border-[#302719] pt-2">
                  {selectedZone.explanation}
                </p>
              </div>
            ) : (
              <div className="text-[#A6A6A6] text-[11px] py-4">
                Tap or click any liquidity level on the chart or table to inspect details.
              </div>
            )}
          </div>

          <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-3 space-y-2 font-mono text-xs">
            <div className="text-[10px] font-semibold text-[#F5D76E] uppercase tracking-wider border-b border-[#302719] pb-1.5">
              Completed Session Extremes (UTC)
            </div>
            <div className="space-y-1.5 text-[11px]">
              {[
                { name: 'Asia (00–07)', hi: data?.summary.asiaHigh, lo: data?.summary.asiaLow },
                { name: 'London (07–13)', hi: data?.summary.londonHigh, lo: data?.summary.londonLow },
                { name: 'New York (13–21)', hi: data?.summary.nyHigh, lo: data?.summary.nyLow },
              ].map((s) => (
                <div
                  key={s.name}
                  className="flex items-center justify-between px-2 py-1.5 rounded bg-[#050505] border border-[#302719]"
                >
                  <span className="text-[#A6A6A6]">{s.name}</span>
                  <span className="text-[#F5F5F5] tabular-nums">
                    {s.hi ? s.hi.toFixed(decimals) : '—'} / {s.lo ? s.lo.toFixed(decimals) : '—'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Filterable Active Levels Table */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] overflow-hidden">
        <div className="px-3 py-2 border-b border-[#302719] bg-[#080808] flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-mono font-semibold text-[#F5D76E]">
            ACTIVE LIQUIDITY LEVELS &amp; CLUSTERS ({filteredZones.length})
          </div>
          <div className="text-[10px] font-mono text-[#A6A6A6]">
            Select any row to inspect &amp; highlight on chart
          </div>
        </div>
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-left border-collapse font-mono text-[11px]">
            <thead className="bg-[#050505] text-[#A6A6A6] sticky top-0 border-b border-[#302719]">
              <tr>
                <th className="py-2 px-3">Type</th>
                <th className="py-2 px-3">Level Name</th>
                <th className="py-2 px-3 text-right">Price</th>
                <th className="py-2 px-3 text-right">Dist (p)</th>
                <th className="py-2 px-3 text-center">Intensity</th>
                <th className="py-2 px-3 text-right">Score</th>
                <th className="py-2 px-3 text-right">Touches</th>
                <th className="py-2 px-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#302719]/60">
              {filteredZones.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-[#A6A6A6]">
                    No liquidity zones match the active filters.
                  </td>
                </tr>
              ) : (
                filteredZones.map((z) => {
                  const isSel = selectedZone?.id === z.id;
                  const catColor = prefs.categoryColors[z.category] || '#D4AF37';
                  return (
                    <tr
                      key={z.id}
                      onClick={() => setSelectedZone(z)}
                      className={`cursor-pointer transition-colors ${
                        isSel ? 'bg-[#1A1710]' : 'hover:bg-[#121212]'
                      }`}
                    >
                      <td className="py-2 px-3">
                        <span
                          className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold text-[#050505]"
                          style={{ backgroundColor: catColor }}
                        >
                          {z.shortTag}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-sans text-[#F5F5F5] font-medium whitespace-nowrap">
                        {z.label}
                      </td>
                      <td className="py-2 px-3 text-right text-[#F5D76E] tabular-nums font-semibold">
                        {z.price.toFixed(decimals)}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-[#F5F5F5]">
                        {z.distancePips >= 0 ? '+' : ''}
                        {z.distancePips}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                            z.intensity === 'HIGH'
                              ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                              : z.intensity === 'MEDIUM'
                              ? 'border-[#38BDF8]/50 bg-[#0B1722] text-[#38BDF8]'
                              : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                          }`}
                        >
                          {z.intensity}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-[#F5F5F5] font-bold">
                        {z.score}/100
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-[#A6A6A6]">
                        {z.touches}
                      </td>
                      <td className="py-2 px-3">
                        <span className={z.swept ? 'text-[#FB7185]' : 'text-[#00D68F]'}>
                          {z.swept ? 'SWEPT' : 'UNTAPPED'}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Permanent OTC Analytical Disclosure */}
      <div className="rounded-lg border border-[#D4AF37]/40 bg-[#1A1710] px-3 py-2 flex items-start gap-2 text-[10px] sm:text-[11px] text-[#F5D76E]">
        <ShieldAlert className="w-4 h-4 text-[#D4AF37] shrink-0 mt-0.5" />
        <div>
          <strong>OTC FOREX DATA TRANSPARENCY:</strong> Candlesticks show real FX/CFD/Metals OHLC bars (<strong>{data?.source || 'Market Feed'}</strong>). Spot Forex has <strong>no centralized Level-2 order book</strong>; thermal intensity bands, BSL/SSL pools, EQH/EQL, stop-loss clusters, and sweeps are <strong>algorithmic structure estimations</strong>. Tick-volume overlay appears strictly when the active feed provides genuine bar volume (<code>volume &gt; 0</code>).
        </div>
      </div>
    </div>
  );
}
