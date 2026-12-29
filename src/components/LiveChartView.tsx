import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Logical,
  type Time,
} from 'lightweight-charts';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bell,
  Camera,
  CandlestickChart,
  Check,
  ChevronDown,
  Code2,
  Columns2,
  Crosshair,
  Edit3,
  Eraser,
  Grid3x3,
  History,
  Layers,
  LayoutGrid,
  LineChart,
  Lock,
  Maximize2,
  Minimize2,
  Palette,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  Candle,
  ChartColorThemeConfig,
  ChartDisplayMode,
  ChartDrawing,
  ChartDrawingType,
  ChartIndicatorsState,
  ChartLayersState,
  ChartLayout,
  ChartLayoutCount,
  ChartPaneConfig,
  ChartSettingsConfig,
  ChartTemplate,
  FeedStatus,
  IndicatorSettingsConfig,
  LiveCandleUpdate,
  MarketInstrument,
  MarketQuote,
  MarketTick,
  PriceAlert,
  TechnicalSnapshot,
  Timeframe,
  TradeSignal,
  UserCustomStrategy,
} from '../types/trading';
import { playCustomAlertSound, shouldAlertTrigger } from '../lib/alertSounds';
import { apiFetch } from '../lib/api';
import {
  DEFAULT_CHART_INDICATORS,
  DEFAULT_INDICATOR_COLORS,
  calcATR,
  calcBollingerBands,
  calcEMA,
  calcMACD,
  calcRSI,
  calcSMA,
  calcSupertrend,
  calcVWAP,
  clampDecimal,
  clampPeriod,
  hexColorToRgba,
  restoreDefaultIndicatorColors,
} from '../lib/indicators';
import { syncLayoutToFirestore } from '../lib/firestoreSync';
import {
  ALL_TIMEFRAMES,
  getCandleTiming,
  getOrderedAvailableTimeframes,
  getSynchronizedNowMs,
  parseTimeframeToSeconds,
  syncServerClock,
} from '../lib/timezones';
import {
  TF_STEP_SECONDS,
  buildActiveAiTradeDrawing,
  buildAiDrawingsFromAnalysis,
  computeAtrFromCandles,
  computeSessionReferenceLevels,
  evaluateRRSimulation,
  evaluateStopLossTool,
  evaluateTakeProfitTool,
  findDrawingsInScreenRect,
  getDefaultDrawingLabel,
  getManualStorageKeyForSymbol,
  getNominalCandleStepSec,
  getStorageKeyForChart,
  hitTestDrawings,
  isHorizontalLineToolType,
  isIctOrSmcToolType,
  isSessionRefToolType,
  isSignalChartActive,
  isSmcMarkerToolType,
  isSmcSegmentToolType,
  isZoneBoxToolType,
  logicalIndexToTime,
  normalizeChartDrawing,
  renderChartOverlay,
  snapScreenCoordsTo45Deg,
  snapToNearestCandleOHLC,
  timeToLogicalIndex,
  type ChartPoint,
} from '../lib/chartDrawings';
import { loadUserAccountBalance, subscribeUserAccountBalance } from '../lib/accountBalance';
import { STRATEGY_COMBO_PRESETS } from './TerminalUtilityViews';
import {
  CHART_THEME_CHANGE_EVENT,
  CHART_THEME_PRESETS,
  DEFAULT_CHART_THEME,
  resolveEffectiveChartTheme,
  sanitizeChartColorTheme,
  saveChartTheme,
} from '../lib/chartThemes';
import { APP_THEME_CHANGE_EVENT, loadAppThemeMode, type AppThemeMode } from '../lib/appTheme';
import ChartDrawingToolbar, {
  ALL_TOOL_OPTIONS,
  ICON_GLYPH_PRESETS,
  isCursorDrawTool,
  SelectedDrawingPropertyBar,
  type DrawTool,
} from './ChartDrawingToolbar';
import ChartObjectManagerModal from './ChartObjectManagerModal';
import ChartThemeCustomizerModal from './ChartThemeCustomizerModal';
import DrawingDefaultsModal from './DrawingDefaultsModal';
import DrawingPropertiesPanel from './DrawingPropertiesPanel';
import MiniChartPane from './MiniChartPane';
import PriceAlertsPanel from './PriceAlertsPanel';
import {
  CustomScriptStudioModal,
  type CustomIndicatorAttachmentInfo,
} from './CustomScriptStudioModal';
import {
  applyCopiedStyleToDrawing,
  buildDrawingInitialStyle,
  extractCopyableStyle,
  getDefaultStyleForTool,
  saveToolDefault,
  type CopyableDrawingStyle,
} from '../lib/drawingCustomization';
import {
  CHART_SHORTCUTS_CHANGE_EVENT,
  isBrowserReservedCombo,
  isShortcutBlockedTarget,
  loadChartShortcuts,
  matchesShortcutCombo,
  type ChartShortcutBindings,
} from '../lib/chartShortcuts';
import type {
  PublishedCustomIndicatorRuntime,
  PublishedCustomToolRuntime,
  RuntimeTerminalAccessPolicy,
} from '../types/admin';
import type {
  AiChartToolKey,
  AiDrawingBehaviorConfig,
  AiToolConfig,
  RrrThemesConfig,
} from '../../shared/aiChartTools';
import {
  DEFAULT_GOLDEN_INDICATOR_STYLE,
  colorWithOpacity,
  getEffectiveCustomIndicatorPref,
  loadAllUserCustomIndicatorPrefs,
  resetUserCustomIndicatorPref,
  runCustomIndicatorInWorker,
  saveUserCustomIndicatorPref,
  type CustomIndicatorExecutionResult,
  type UserCustomIndicatorPref,
} from '../lib/indicatorSandbox';
import { CustomUiSandboxRenderer } from './CustomUiSandboxRenderer';
import AssetLogo from './AssetLogo';
import OnTapTradePanel from './OnTapTradePanel';
import CombinedBuySellButton from './CombinedBuySellButton';
import MobileChartSettingsSheet from './MobileChartSettingsSheet';
import ChartPositionsOverlay from './ChartPositionsOverlay';
import type { OrderPreviewLevels } from '../lib/autoSlTp';
import type { OrderDirection, TradingAccountType, TradingOverviewResponse } from '../types/mt5';

const PKT_CROSSHAIR_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const PKT_TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const PKT_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: 'short',
});

function timeToUnixSec(t: Time): number | null {
  if (typeof t === 'number') return t;
  if (typeof t === 'string') {
    const ms = Date.parse(t);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  if (t && typeof t === 'object' && 'year' in t) {
    return Math.floor(Date.UTC(t.year, t.month - 1, t.day) / 1000);
  }
  return null;
}

interface DragState {
  id: string;
  isAi: boolean;
  mode: 'point' | 'move' | 'rect_corner' | 'rr_width';
  pointIndex?: number;
  corner?: 'tl' | 'tr' | 'bl' | 'br';
  startPt: ChartPoint;
  startScreenX: number;
  startScreenY: number;
  origPoints: ChartPoint[];
  origStartTime?: number;
  origEndTime?: number;
  origTp1?: number;
  origTp2?: number;
  origTp3?: number;
  preDragManualSnapshot?: ChartDrawing[];
  ctrlClonePending?: boolean;
  ctrlCloned?: boolean;
}

interface LiveChartViewProps {
  instruments: MarketInstrument[];
  symbol: string;
  timeframe: Timeframe;
  onSymbolChange: (symbol: string) => void;
  onTimeframeChange: (tf: Timeframe) => void;
  activeSignal: TradeSignal | null;
  latestTick?: MarketTick | null;
  latestLiveCandle?: LiveCandleUpdate | null;
  wsConnected?: boolean;
  indicators: ChartIndicatorsState;
  onIndicatorsChange: React.Dispatch<React.SetStateAction<ChartIndicatorsState>>;
  indicatorSettings: IndicatorSettingsConfig;
  onIndicatorSettingsChange: React.Dispatch<React.SetStateAction<IndicatorSettingsConfig>>;
  chartSettings: ChartSettingsConfig;
  onChartSettingsChange: React.Dispatch<React.SetStateAction<ChartSettingsConfig>>;
  onSnapshotLoaded?: (snap: TechnicalSnapshot) => void;
  onClearActiveSignal: () => void;
  onRunAiSetup: (symbol: string, timeframe: Timeframe) => Promise<{ signal: TradeSignal; snapshot?: TechnicalSnapshot } | void>;
  customStrategy?: UserCustomStrategy | null;
  runtimePolicy?: RuntimeTerminalAccessPolicy | null;
  isAdmin?: boolean;
  activeTradingAccount?: TradingAccountType;
  onActiveTradingAccountChange?: (mode: TradingAccountType) => void;
  tradingOverview?: TradingOverviewResponse | null;
  onTradingOverviewChange?: (ov: TradingOverviewResponse | null) => void;
  aiPanelOpen?: boolean;
  onToggleAiPanel?: () => void;
  alerts?: PriceAlert[];
  onCreateAlert?: (payload: {
    symbol: string;
    condition: 'ABOVE' | 'BELOW' | 'TOUCH';
    targetPrice: number;
    note?: string;
    soundId?: string;
  }) => Promise<void>;
  onUpdateAlert?: (
    id: string,
    patch: Partial<Pick<PriceAlert, 'targetPrice' | 'condition' | 'enabled' | 'note' | 'soundId' | 'status'>>
  ) => Promise<void>;
  onDeleteAlert?: (id: string) => Promise<void>;
  onNotify?: (
    title: string,
    detail: string,
    level?: 'info' | 'success' | 'warning',
    dedupKey?: string
  ) => void;
}

const DRAG_CREATE_TOOLS = new Set<DrawTool>([
  'rectangle',
  'horizontal_channel',
  'price_range',
  'date_range',
  'date_price_range',
  'gann_box',
  'circle',
  'ellipse',
  'measure',
  'regression_trend',
  'sr_zone',
  'tp_tool',
  'ict_fvg',
  'ict_ifvg',
  'ict_bull_ob',
  'ict_bear_ob',
  'ict_breaker',
  'ict_mitigation',
  'ict_bpr',
  'ict_liquidity_zone',
  'ict_premium_discount',
  'ict_asia_hl',
  'ict_london_hl',
  'ict_ny_hl',
  'smc_supply',
  'smc_demand',
  'smc_displacement',
]);

const SAVED_LAYOUTS_STORAGE_KEY = 'ah_saved_layouts_v1';

function loadLocalSavedLayouts(): ChartLayout[] {
  try {
    const raw = localStorage.getItem(SAVED_LAYOUTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChartLayout[]) : [];
  } catch {
    return [];
  }
}

function persistLocalSavedLayouts(list: ChartLayout[]): void {
  try {
    localStorage.setItem(SAVED_LAYOUTS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
}

export default function LiveChartView({
  instruments,
  symbol,
  timeframe,
  onSymbolChange,
  onTimeframeChange,
  activeSignal,
  latestTick,
  latestLiveCandle,
  wsConnected = true,
  indicators,
  onIndicatorsChange,
  indicatorSettings,
  onIndicatorSettingsChange,
  chartSettings,
  onChartSettingsChange,
  onSnapshotLoaded,
  onClearActiveSignal,
  onRunAiSetup,
  customStrategy,
  runtimePolicy,
  isAdmin = false,
  activeTradingAccount = 'DEMO',
  onActiveTradingAccountChange,
  tradingOverview,
  onTradingOverviewChange,
  aiPanelOpen = false,
  onToggleAiPanel,
  alerts = [],
  onCreateAlert,
  onUpdateAlert,
  onDeleteAlert,
  onNotify,
}: LiveChartViewProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [onTapOpen, setOnTapOpen] = useState(false);
  const [orderPanelDir, setOrderPanelDir] = useState<OrderDirection>('BUY');
  const [orderPreview, setOrderPreview] = useState<OrderPreviewLevels | null>(null);
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);
  const [mobileTfOpen, setMobileTfOpen] = useState(false);
  const [desktopSettingsOpen, setDesktopSettingsOpen] = useState(false);
  const [desktopSettingsTab, setDesktopSettingsTab] = useState<
    'general' | 'indicators' | 'alerts' | 'objects' | 'layouts'
  >('general');
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const alertPriceLinesRef = useRef<Map<string, IPriceLine>>(new Map());
  const prevAlertEvalPriceRef = useRef<{ symbol: string; price: number } | null>(null);
  const clientFiredAlertsRef = useRef<Set<string>>(new Set());
  const alertLineClickRef = useRef<(pt: { x: number; y: number }) => void>(() => {});
  const [chartOverlayRev, setChartOverlayRev] = useState(0);
  const chartStageRef = useRef<HTMLDivElement | null>(null);
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const countdownBadgeRef = useRef<HTMLDivElement | null>(null);

  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const priceLineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const volSmaSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema8SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema13SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema20SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema50SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema100SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema200SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ema500SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpperSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbMiddleSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowerSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const supertrendSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const vwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const rsiSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const rsiObPriceLineRef = useRef<IPriceLine | null>(null);
  const rsiOsPriceLineRef = useRef<IPriceLine | null>(null);
  const macdHistSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const macdLineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const macdSigSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const atrSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const customIndSeriesRef = useRef<
    Array<{ key: string; series: ISeriesApi<'Line' | 'Histogram'>; paneIndex: number }>
  >([]);
  const customIndPriceLinesRef = useRef<
    Array<{ series: ISeriesApi<'Candlestick' | 'Line' | 'Histogram'>; priceLine: IPriceLine }>
  >([]);
  const customIndWorkerNonceRef = useRef(0);
  const customIndReportedErrorsRef = useRef<Set<string>>(new Set());

  const hasPremiumUnlock = Boolean(isAdmin || runtimePolicy?.fullAppAccess);
  const rrrFeatureAllowed = isAdmin || (runtimePolicy?.featureEntitlements?.rrr_tools?.allowed ?? true);
  const advChartFeatureAllowed = isAdmin || (runtimePolicy?.featureEntitlements?.advanced_chart_tools?.allowed ?? true);
  const premiumIndFeatureAllowed = isAdmin || (runtimePolicy?.featureEntitlements?.premium_indicators?.allowed ?? true);
  const disabledBuiltInIndicators = useMemo(
    () => new Set(runtimePolicy?.toolsAndIndicators?.disabledIndicators || []),
    [runtimePolicy?.toolsAndIndicators?.disabledIndicators]
  );
  const lockedBuiltInIndicators = useMemo(
    () => new Set(runtimePolicy?.toolsAndIndicators?.lockedIndicators || []),
    [runtimePolicy?.toolsAndIndicators?.lockedIndicators]
  );
  const isBuiltInIndicatorAllowed = useCallback(
    (indKey: string) => {
      if (disabledBuiltInIndicators.has(indKey)) return false;
      if (lockedBuiltInIndicators.has(indKey)) {
        if (!premiumIndFeatureAllowed && runtimePolicy?.featureEntitlements?.premium_indicators?.hasUserOverride) {
          return false;
        }
        return hasPremiumUnlock;
      }
      return true;
    },
    [
      disabledBuiltInIndicators,
      lockedBuiltInIndicators,
      hasPremiumUnlock,
      premiumIndFeatureAllowed,
      runtimePolicy?.featureEntitlements?.premium_indicators?.hasUserOverride,
    ]
  );

  const adminPublishedCustomIndicators: PublishedCustomIndicatorRuntime[] = useMemo(
    () => runtimePolicy?.publishedCustomIndicators || [],
    [runtimePolicy?.publishedCustomIndicators]
  );
  const [userCustomIndicators, setUserCustomIndicators] = useState<PublishedCustomIndicatorRuntime[]>([]);
  const refreshUserCustomIndicators = useCallback(async () => {
    try {
      const res = await apiFetch<{ ok?: boolean; indicators?: PublishedCustomIndicatorRuntime[] }>(
        '/api/custom-indicators'
      );
      if (Array.isArray(res?.indicators)) {
        setUserCustomIndicators(res.indicators);
      }
    } catch {
      // Guest / unauthenticated sessions gracefully rely on admin published indicators
    }
  }, []);

  useEffect(() => {
    void refreshUserCustomIndicators();
    const onUpdated = () => {
      void refreshUserCustomIndicators();
    };
    window.addEventListener('ah-custom-indicators-updated', onUpdated);
    return () => {
      window.removeEventListener('ah-custom-indicators-updated', onUpdated);
    };
  }, [refreshUserCustomIndicators]);

  const publishedCustomIndicators: PublishedCustomIndicatorRuntime[] = useMemo(() => {
    const merged = [...userCustomIndicators, ...adminPublishedCustomIndicators];
    const seen = new Set<string>();
    return merged.filter((item) => {
      const uniq = item.key || item.id;
      if (seen.has(uniq)) return false;
      seen.add(uniq);
      return true;
    });
  }, [userCustomIndicators, adminPublishedCustomIndicators]);

  const publishedCustomTools: PublishedCustomToolRuntime[] = useMemo(
    () => runtimePolicy?.publishedCustomTools || [],
    [runtimePolicy?.publishedCustomTools]
  );
  const availableTimeframes: Timeframe[] = useMemo(
    () =>
      getOrderedAvailableTimeframes(
        runtimePolicy?.toolsAndIndicators?.enabledTimeframes,
        runtimePolicy?.toolsAndIndicators?.customTimeframes
      ),
    [
      runtimePolicy?.toolsAndIndicators?.enabledTimeframes,
      runtimePolicy?.toolsAndIndicators?.customTimeframes,
    ]
  );

  const [customIndicatorPrefs, setCustomIndicatorPrefs] = useState<
    Record<string, UserCustomIndicatorPref>
  >(() => loadAllUserCustomIndicatorPrefs());
  const [customIndicatorResults, setCustomIndicatorResults] = useState<
    Record<string, CustomIndicatorExecutionResult>
  >({});
  const [customIndicatorErrors, setCustomIndicatorErrors] = useState<Record<string, string>>({});
  const [customIndAttachmentStatus, setCustomIndAttachmentStatus] = useState<
    Record<string, CustomIndicatorAttachmentInfo>
  >({});
  const [customIndLiveRevision, setCustomIndLiveRevision] = useState(0);
  const lastCustomIndRunAtRef = useRef(0);
  const [editingCustomIndKey, setEditingCustomIndKey] = useState<string | null>(null);
  const [scriptStudioOpen, setScriptStudioOpen] = useState(false);
  const [scriptStudioEditId, setScriptStudioEditId] = useState<string | null>(null);
  const [activeCustomToolKey, setActiveCustomToolKey] = useState<string | null>(null);

  const activeCustomTool = useMemo(
    () => publishedCustomTools.find((t) => t.key === activeCustomToolKey) || null,
    [publishedCustomTools, activeCustomToolKey]
  );

  const [visualSyncPrefs, setVisualSyncPrefs] = useState<{
    aiSyncEnabled: boolean;
    smcDrawingStyles: Record<string, { color?: string; fillColor?: string; borderColor?: string; lineThickness?: 1 | 2 | 3; lineStyle?: 'solid' | 'dashed' | 'dotted'; opacity?: number; fillOpacity?: number; labelColor?: string; visible?: boolean }>;
    aiChartTools?: Record<AiChartToolKey, AiToolConfig>;
    rrrThemes?: RrrThemesConfig;
    aiDrawingBehavior?: AiDrawingBehaviorConfig;
  }>({ aiSyncEnabled: true, smcDrawingStyles: {} });
  const [visualPrefsRev, setVisualPrefsRev] = useState(0);

  useEffect(() => {
    let alive = true;
    apiFetch<{
      ok: boolean;
      preferences?: {
        aiSyncEnabled?: boolean;
        smcDrawingStyles?: Record<string, { color?: string; fillColor?: string; borderColor?: string; lineThickness?: 1 | 2 | 3; lineStyle?: 'solid' | 'dashed' | 'dotted'; opacity?: number; fillOpacity?: number; labelColor?: string; visible?: boolean }>;
        aiChartTools?: Record<AiChartToolKey, AiToolConfig>;
        rrrThemes?: RrrThemesConfig;
        aiDrawingBehavior?: AiDrawingBehaviorConfig;
      };
    }>('/api/user/preferences/visual')
      .then((res) => {
        if (!alive || !res?.preferences) return;
        setVisualSyncPrefs({
          aiSyncEnabled: res.preferences.aiSyncEnabled !== false,
          smcDrawingStyles: res.preferences.smcDrawingStyles || {},
          aiChartTools: res.preferences.aiChartTools,
          rrrThemes: res.preferences.rrrThemes,
          aiDrawingBehavior: res.preferences.aiDrawingBehavior,
        });
        plottedSigSignatureRef.current = '';
        setVisualPrefsRev((v) => v + 1);
      })
      .catch(() => {
        // guest/offline fallback keeps defaults
      });
    const onVisualChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        aiSyncEnabled?: boolean;
        smcDrawingStyles?: typeof visualSyncPrefs.smcDrawingStyles;
        aiChartTools?: Record<AiChartToolKey, AiToolConfig>;
        rrrThemes?: RrrThemesConfig;
        aiDrawingBehavior?: AiDrawingBehaviorConfig;
      }>).detail;
      if (!detail) return;
      setVisualSyncPrefs((prev) => ({
        aiSyncEnabled: typeof detail.aiSyncEnabled === 'boolean' ? detail.aiSyncEnabled : prev.aiSyncEnabled,
        smcDrawingStyles: detail.smcDrawingStyles ? { ...prev.smcDrawingStyles, ...detail.smcDrawingStyles } : prev.smcDrawingStyles,
        aiChartTools: detail.aiChartTools || prev.aiChartTools,
        rrrThemes: detail.rrrThemes || prev.rrrThemes,
        aiDrawingBehavior: detail.aiDrawingBehavior || prev.aiDrawingBehavior,
      }));
      plottedSigSignatureRef.current = '';
      setVisualPrefsRev((v) => v + 1);
    };
    window.addEventListener('ah-user-visual-prefs-changed', onVisualChange);
    return () => {
      alive = false;
      window.removeEventListener('ah-user-visual-prefs-changed', onVisualChange);
    };
  }, []);

  useEffect(() => {
    const syncCustomPrefs = () => {
      setCustomIndicatorPrefs(loadAllUserCustomIndicatorPrefs());
    };
    window.addEventListener('ah-custom-indicator-prefs-changed', syncCustomPrefs);
    window.addEventListener('storage', syncCustomPrefs);
    return () => {
      window.removeEventListener('ah-custom-indicator-prefs-changed', syncCustomPrefs);
      window.removeEventListener('storage', syncCustomPrefs);
    };
  }, []);

  const candlesRef = useRef<Candle[]>([]);
  const seriesSyncKeyRef = useRef<string>('');
  const lastCandleSeriesTimeRef = useRef<number | null>(null);
  const lastPriceLineSeriesTimeRef = useRef<number | null>(null);
  const lastVolSeriesTimeRef = useRef<number | null>(null);
  const renderOverlayRef = useRef<() => void>(() => {});
  const updateCountdownPosRef = useRef<() => void>(() => {});
  const isChartDisposedRef = useRef<boolean>(true);
  const pendingRafIdsRef = useRef<Set<number>>(new Set());
  const scheduleChartRaf = useCallback((fn: () => void) => {
    const id = requestAnimationFrame(() => {
      pendingRafIdsRef.current.delete(id);
      if (isChartDisposedRef.current || !chartRef.current || !candleSeriesRef.current) return;
      try {
        fn();
      } catch {
        // Ignore disposed chart calls mid-frame
      }
    });
    pendingRafIdsRef.current.add(id);
    return id;
  }, []);
  const initialFitDoneRef = useRef<string>('');
  const prevWsConnectedRef = useRef<boolean>(wsConnected);
  const [hydratedManualKey, setHydratedManualKey] = useState<string>('');
  const [hydratedAiKey, setHydratedAiKey] = useState<string>('');
  const [crossTfAiRev, setCrossTfAiRev] = useState<number>(0);

  const [candles, setCandles] = useState<Candle[]>([]);
  const [liveBarSnapshot, setLiveBarSnapshot] = useState<Candle | null>(null);
  const [quote, setQuote] = useState<MarketQuote | null>(null);
  const [technical, setTechnical] = useState<TechnicalSnapshot | null>(null);
  const [dataSource, setDataSource] = useState<string>('');
  const [feedStatus, setFeedStatus] = useState<FeedStatus>('LIVE');
  const [latencyMs, setLatencyMs] = useState<number>(0);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [aiError, setAiError] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [symbolSearchOpen, setSymbolSearchOpen] = useState(false);
  const [symbolQuery, setSymbolQuery] = useState('');
  const [candleLockBusy, setCandleLockBusy] = useState(false);
  const [candleLockMsg, setCandleLockMsg] = useState('');
  const [candleLocks, setCandleLocks] = useState<Array<{ id: string; symbol: string; timeframe: string; candleType: string; candlesCount: number; filename: string; createdAt: string }>>([]);

  const loadCandleLocks = useCallback(async () => {
    try {
      const res = await apiFetch<{ locks: Array<{ id: string; symbol: string; timeframe: string; candleType: string; candlesCount: number; filename: string; createdAt: string }> }>('/api/chart/candle-locks');
      setCandleLocks(res.locks || []);
    } catch {
      // ignore transient error
    }
  }, []);

  const handleLockCurrentCandles = useCallback(async () => {
    const data = candlesRef.current;
    if (!data || data.length === 0) {
      setCandleLockMsg('No candles loaded to lock yet.');
      return;
    }
    setCandleLockBusy(true);
    setCandleLockMsg('');
    try {
      const slice = data.slice(-300);
      const res = await apiFetch<{ ok: boolean; lock: { id: string; symbol: string; timeframe: string; candleType: string; candlesCount: number; filename: string; createdAt: string } }>('/api/chart/candle-locks', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          timeframe,
          candleType: 'STANDARD',
          candles: slice,
        }),
      });
      if (res.lock) {
        setCandleLocks((prev) => [res.lock, ...prev]);
        setCandleLockMsg(`Locked ${res.lock.candlesCount} candles (${res.lock.symbol} ${res.lock.timeframe})`);
      }
    } catch (err) {
      setCandleLockMsg(err instanceof Error ? err.message : 'Failed to lock candles.');
    } finally {
      setCandleLockBusy(false);
    }
  }, [symbol, timeframe]);

  const [showIndicatorsLayer, setShowIndicatorsLayer] = useState(true);
  const [showVolumeLayer, setShowVolumeLayer] = useState(true);

  const layers: ChartLayersState = useMemo(
    () => ({
      supportResistance: chartSettings.showSupportResistance,
      supplyDemand: chartSettings.showSupplyDemand,
      orderBlocks: chartSettings.showOrderBlocks,
      fvgIfvg: chartSettings.showFvg,
      liquidity: chartSettings.showLiquidity,
      bosChoch: chartSettings.showBosChoch,
      trendlines: chartSettings.showTrendlines,
      fibonacci: chartSettings.showFibonacci,
      aiTradeLevels: chartSettings.showSignals,
      indicators: showIndicatorsLayer,
      volume: showVolumeLayer,
    }),
    [chartSettings, showIndicatorsLayer, showVolumeLayer]
  );

  const handleToggleLayer = useCallback(
    (key: keyof ChartLayersState) => {
      if (key === 'indicators') {
        setShowIndicatorsLayer((v) => !v);
        return;
      }
      if (key === 'volume') {
        setShowVolumeLayer((v) => !v);
        return;
      }
      const mapKey: Partial<Record<keyof ChartLayersState, keyof ChartSettingsConfig>> = {
        supportResistance: 'showSupportResistance',
        supplyDemand: 'showSupplyDemand',
        orderBlocks: 'showOrderBlocks',
        fvgIfvg: 'showFvg',
        liquidity: 'showLiquidity',
        bosChoch: 'showBosChoch',
        trendlines: 'showTrendlines',
        fibonacci: 'showFibonacci',
        aiTradeLevels: 'showSignals',
      };
      const settingKey = mapKey[key];
      if (settingKey) {
        onChartSettingsChange((prev) => ({ ...prev, [settingKey]: !prev[settingKey] }));
      }
    },
    [onChartSettingsChange]
  );

  // Separate Manual Drawings & AI Drawings (persisted per symbol + timeframe)
  const [manualDrawings, setManualDrawings] = useState<ChartDrawing[]>([]);
  const [aiDrawings, setAiDrawings] = useState<ChartDrawing[]>([]);
  const [undoStack, setUndoStack] = useState<ChartDrawing[][]>([]);
  const [redoStack, setRedoStack] = useState<ChartDrawing[][]>([]);

  const [drawTool, setDrawTool] = useState<DrawTool>('cursor');
  const [selectedIconGlyph, setSelectedIconGlyph] = useState<string>(ICON_GLYPH_PRESETS.icon_arrow[0]);
  const [drawColor, setDrawColor] = useState<string>('#D4AF37');
  const [magnetMode, setMagnetMode] = useState(false);
  const [stayInDrawing, setStayInDrawing] = useState(false);
  const [lockAllDrawings, setLockAllDrawings] = useState(false);
  const [hideAllDrawings, setHideAllDrawings] = useState(false);

  const [chartDisplayMode, setChartDisplayMode] = useState<ChartDisplayMode>(() => {
    try {
      const saved = localStorage.getItem('ah_chart_display_mode_v1');
      if (saved === 'candles' || saved === 'line' || saved === 'candles_line') return saved;
    } catch {
      // ignore
    }
    return 'candles';
  });

  // Advanced Chart Navigation Controls state
  const [chartPanningEnabled, setChartPanningEnabled] = useState(true);
  const [mouseWheelZoom, setMouseWheelZoom] = useState(true);
  const [pinchZoom, setPinchZoom] = useState(true);
  const [autoScrollEnabled, setAutoScrollEnabled] = useState(false);
  const [crosshairNavEnabled, setCrosshairNavEnabled] = useState(true);
  const [priceAutoScale, setPriceAutoScale] = useState(true);
  const [priceScaleMode, setPriceScaleMode] = useState<'normal' | 'log' | 'percentage'>('normal');
  const [invertPriceScale, setInvertPriceScale] = useState(false);
  const [zoomAnchor, setZoomAnchor] = useState<'cursor' | 'center' | 'latest'>('cursor');
  const [barSpacing, setBarSpacing] = useState<number>(8);
  const [activeIndicatorModal, setActiveIndicatorModal] = useState<keyof ChartIndicatorsState | null>(null);
  const [accountBalance, setAccountBalance] = useState<number>(() => loadUserAccountBalance());

  useEffect(() => {
    return subscribeUserAccountBalance((next) => setAccountBalance(next));
  }, []);

  const [favoriteTools, setFavoriteTools] = useState<DrawTool[]>(() => {
    try {
      const raw = localStorage.getItem('ah_trading_fav_tools_v1');
      if (raw) return JSON.parse(raw) as DrawTool[];
    } catch {
      // ignore
    }
    return ['trendline', 'horizontal', 'horizontal_ray', 'rectangle', 'long_pos', 'short_pos', 'fibonacci'];
  });

  const [chartTheme, setChartTheme] = useState<ChartColorThemeConfig>(() => {
    const saved = resolveEffectiveChartTheme(chartSettings.candleTheme);
    const appMode = loadAppThemeMode();
    if (appMode === 'light' && saved.id !== 'professional_light') {
      const hasCustomCandles =
        saved.bullishCandle !== DEFAULT_CHART_THEME.bullishCandle ||
        saved.bearishCandle !== DEFAULT_CHART_THEME.bearishCandle ||
        saved.bullishBorder !== DEFAULT_CHART_THEME.bullishBorder ||
        saved.bearishBorder !== DEFAULT_CHART_THEME.bearishBorder ||
        saved.bullishWick !== DEFAULT_CHART_THEME.bullishWick ||
        saved.bearishWick !== DEFAULT_CHART_THEME.bearishWick;
      return hasCustomCandles
        ? {
            ...CHART_THEME_PRESETS.professional_light,
            bullishCandle: saved.bullishCandle,
            bearishCandle: saved.bearishCandle,
            bullishBorder: saved.bullishBorder,
            bearishBorder: saved.bearishBorder,
            bullishWick: saved.bullishWick,
            bearishWick: saved.bearishWick,
          }
        : CHART_THEME_PRESETS.professional_light;
    }
    return saved;
  });
  const [themeModalOpen, setThemeModalOpen] = useState(false);

  // Restore account-saved candle theme when hydrated from backend/Firestore across login & device switching
  useEffect(() => {
    const clean = sanitizeChartColorTheme(chartSettings.candleTheme);
    if (Object.keys(clean).length === 0) return;
    setChartTheme((prev) => {
      const appMode = loadAppThemeMode();
      let merged: ChartColorThemeConfig = { ...DEFAULT_CHART_THEME, ...clean };
      if (appMode === 'light' && merged.id !== 'professional_light') {
        const hasCustomCandles =
          merged.bullishCandle !== DEFAULT_CHART_THEME.bullishCandle ||
          merged.bearishCandle !== DEFAULT_CHART_THEME.bearishCandle ||
          merged.bullishBorder !== DEFAULT_CHART_THEME.bullishBorder ||
          merged.bearishBorder !== DEFAULT_CHART_THEME.bearishBorder ||
          merged.bullishWick !== DEFAULT_CHART_THEME.bullishWick ||
          merged.bearishWick !== DEFAULT_CHART_THEME.bearishWick;
        merged = hasCustomCandles
          ? {
              ...CHART_THEME_PRESETS.professional_light,
              bullishCandle: merged.bullishCandle,
              bearishCandle: merged.bearishCandle,
              bullishBorder: merged.bullishBorder,
              bearishBorder: merged.bearishBorder,
              bullishWick: merged.bullishWick,
              bearishWick: merged.bearishWick,
            }
          : CHART_THEME_PRESETS.professional_light;
      }
      const same =
        prev.id === merged.id &&
        prev.bullishCandle === merged.bullishCandle &&
        prev.bearishCandle === merged.bearishCandle &&
        prev.bullishBorder === merged.bullishBorder &&
        prev.bearishBorder === merged.bearishBorder &&
        prev.bullishWick === merged.bullishWick &&
        prev.bearishWick === merged.bearishWick &&
        prev.chartBg === merged.chartBg &&
        prev.gridLines === merged.gridLines;
      if (same) return prev;
      saveChartTheme(merged, false);
      return merged;
    });
  }, [chartSettings.candleTheme]);

  useEffect(() => {
    const onThemeChange = (e: Event) => {
      const detail = (e as CustomEvent<ChartColorThemeConfig>).detail;
      if (detail) {
        setChartTheme(detail);
      }
    };
    window.addEventListener(CHART_THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(CHART_THEME_CHANGE_EVENT, onThemeChange);
  }, []);

  useEffect(() => {
    const onAppTheme = (e: Event) => {
      const mode = (e as CustomEvent<AppThemeMode>).detail || loadAppThemeMode();
      setChartTheme((prev) => {
        const isPresetDarkCandle =
          prev.bullishCandle === CHART_THEME_PRESETS.institutional_dark.bullishCandle &&
          prev.bearishCandle === CHART_THEME_PRESETS.institutional_dark.bearishCandle &&
          prev.bullishBorder === CHART_THEME_PRESETS.institutional_dark.bullishBorder &&
          prev.bearishBorder === CHART_THEME_PRESETS.institutional_dark.bearishBorder &&
          prev.bullishWick === CHART_THEME_PRESETS.institutional_dark.bullishWick &&
          prev.bearishWick === CHART_THEME_PRESETS.institutional_dark.bearishWick;
        const isPresetLightCandle =
          prev.bullishCandle === CHART_THEME_PRESETS.professional_light.bullishCandle &&
          prev.bearishCandle === CHART_THEME_PRESETS.professional_light.bearishCandle &&
          prev.bullishBorder === CHART_THEME_PRESETS.professional_light.bullishBorder &&
          prev.bearishBorder === CHART_THEME_PRESETS.professional_light.bearishBorder &&
          prev.bullishWick === CHART_THEME_PRESETS.professional_light.bullishWick &&
          prev.bearishWick === CHART_THEME_PRESETS.professional_light.bearishWick;
        const isCustomCandles = !isPresetDarkCandle && !isPresetLightCandle;

        if (mode === 'light' && prev.id !== 'professional_light') {
          const next = isCustomCandles
            ? {
                ...CHART_THEME_PRESETS.professional_light,
                bullishCandle: prev.bullishCandle,
                bearishCandle: prev.bearishCandle,
                bullishBorder: prev.bullishBorder,
                bearishBorder: prev.bearishBorder,
                bullishWick: prev.bullishWick,
                bearishWick: prev.bearishWick,
              }
            : CHART_THEME_PRESETS.professional_light;
          saveChartTheme(next, false);
          return next;
        }
        if (mode === 'dark' && prev.id === 'professional_light') {
          const next = isCustomCandles
            ? {
                ...CHART_THEME_PRESETS.institutional_dark,
                bullishCandle: prev.bullishCandle,
                bearishCandle: prev.bearishCandle,
                bullishBorder: prev.bullishBorder,
                bearishBorder: prev.bearishBorder,
                bullishWick: prev.bullishWick,
                bearishWick: prev.bearishWick,
              }
            : CHART_THEME_PRESETS.institutional_dark;
          saveChartTheme(next, false);
          return next;
        }
        return prev;
      });
    };
    window.addEventListener(APP_THEME_CHANGE_EVENT, onAppTheme);
    return () => window.removeEventListener(APP_THEME_CHANGE_EVENT, onAppTheme);
  }, []);

  const [templates, setTemplates] = useState<ChartTemplate[]>([]);
  const [templateName, setTemplateName] = useState('');

  const [layoutCount, setLayoutCount] = useState<ChartLayoutCount>(1);
  const [extraPanes, setExtraPanes] = useState<ChartPaneConfig[]>([
    { id: 'pane-2', symbol: 'EURUSD', timeframe: '15m' },
    { id: 'pane-3', symbol: 'BTCUSD', timeframe: '1H' },
    { id: 'pane-4', symbol: 'GBPUSD', timeframe: '4H' },
  ]);

  const [replayActive, setReplayActive] = useState(false);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<1 | 2 | 5>(1);
  const [replayIndex, setReplayIndex] = useState<number>(0);

  const [draftPoints, setDraftPoints] = useState<ChartPoint[]>([]);
  const [hoverPoint, setHoverPoint] = useState<ChartPoint | null>(null);
  const [isBrushing, setIsBrushing] = useState(false);
  const [brushPoints, setBrushPoints] = useState<ChartPoint[]>([]);
  const dragCreateStartRef = useRef<{ pt: ChartPoint; x: number; y: number } | null>(null);
  const dragCreateJustClickedRef = useRef<boolean>(false);

  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [selectedDrawingIds, setSelectedDrawingIds] = useState<string[]>([]);
  const [hoveredDrawingId, setHoveredDrawingId] = useState<string | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const activeTouchPointerIdRef = useRef<number | null>(null);
  const activeTouchIdsRef = useRef<Set<number>>(new Set());
  const [isDraggingDrawing, setIsDraggingDrawing] = useState(false);
  const [objectManagerOpen, setObjectManagerOpen] = useState(false);
  const [propertiesPanelOpen, setPropertiesPanelOpen] = useState(false);
  const [defaultsModalOpen, setDefaultsModalOpen] = useState(false);
  const [copiedStyle, setCopiedStyle] = useState<CopyableDrawingStyle | null>(null);
  const copiedDrawingsClipboardRef = useRef<ChartDrawing[]>([]);
  const [clipboardDrawingCount, setClipboardDrawingCount] = useState(0);
  const [shortcutBindings, setShortcutBindings] = useState<ChartShortcutBindings>(() => loadChartShortcuts());
  const [marqueeBox, setMarqueeBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const marqueeStartRef = useRef<{ x: number; y: number; additive: boolean } | null>(null);
  const prePropertiesSnapshotRef = useRef<ChartDrawing[] | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    drawingId: string | null;
    screenPt?: { x: number; y: number };
  } | null>(null);

  const [textModal, setTextModal] = useState<{
    editingId?: string;
    point: ChartPoint;
    points?: ChartPoint[];
    x: number;
    y: number;
    toolType:
      | 'text'
      | 'anchored_text'
      | 'note'
      | 'callout'
      | 'price_note'
      | 'signpost'
      | 'price_label'
      | 'arrow_marker';
  } | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [rrEditor, setRrEditor] = useState<{
    id: string;
    side: 'LONG' | 'SHORT';
    entry: string;
    sl: string;
    tp1: string;
    tp2: string;
    tp3: string;
    accountBalance: string;
    riskPct: string;
    rrEntryColor: string;
    rrSlColor: string;
    rrTpColor: string;
    rrRiskFillColor: string;
    rrRewardFillColor: string;
    rrRiskFillOpacity: number;
    rrRewardFillOpacity: number;
    rrBadgeBgColor: string;
    rrBadgeBorderColor: string;
    rrTextColor: string;
    showLabel: boolean;
    showPriceLevels: boolean;
    showMeasurements: boolean;
    saveAsDefault: boolean;
    snapshot: Partial<ChartDrawing>;
  } | null>(null);
  const [slEditor, setSlEditor] = useState<{
    id: string;
    side: 'LONG' | 'SHORT';
    slPrice: string;
    entryRef: string;
    label: string;
  } | null>(null);
  const [tpEditor, setTpEditor] = useState<{
    id: string;
    side: 'LONG' | 'SHORT';
    entryRef: string;
    slRef: string;
    tp1: string;
    tp2: string;
    tp3: string;
    label: string;
  } | null>(null);

  const [layouts, setLayouts] = useState<ChartLayout[]>(() => loadLocalSavedLayouts());
  const [layoutsOpen, setLayoutsOpen] = useState(false);
  const [saveLayoutModal, setSaveLayoutModal] = useState<{
    mode: 'COMPLETE_CHART' | 'SELECTED_TOOL';
    targetDrawingId?: string;
    name: string;
    error: string;
    saving: boolean;
  } | null>(null);
  const [renamingLayoutId, setRenamingLayoutId] = useState<string | null>(null);
  const [renameLayoutDraft, setRenameLayoutDraft] = useState('');
  const [renameLayoutError, setRenameLayoutError] = useState('');
  const [layoutNotice, setLayoutNotice] = useState('');
  const [aiRunning, setAiRunning] = useState(false);
  const [syncNowMs, setSyncNowMs] = useState<number>(() => getSynchronizedNowMs());

  const handleToggleFavoriteTool = useCallback((tool: DrawTool) => {
    setFavoriteTools((prev) => {
      const next = prev.includes(tool) ? prev.filter((t) => t !== tool) : [...prev, tool];
      try {
        localStorage.setItem('ah_trading_fav_tools_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const handleThemeChange = useCallback((next: ChartColorThemeConfig) => {
    setChartTheme(next);
    saveChartTheme(next, false);
    onChartSettingsChange((prev) => ({ ...prev, candleTheme: next }));
  }, [onChartSettingsChange]);

  const crossTfAiTradeDrawing = useMemo(() => {
    void crossTfAiRev;
    if (!activeSignal || activeSignal.symbol !== symbol || !isSignalChartActive(activeSignal)) return null;
    if (activeSignal.timeframe === timeframe) return null;
    const tradeId = `ai-trade-${activeSignal.id}`;
    if (aiDrawings.some((d) => d.id === tradeId)) return null;
    let savedStartOverride: number | undefined;
    let savedEndOverride: number | undefined;
    try {
      const originRaw = localStorage.getItem(getStorageKeyForChart(symbol, activeSignal.timeframe));
      if (originRaw) {
        const parsed = JSON.parse(originRaw) as { aiDrawings?: ChartDrawing[] };
        const found = Array.isArray(parsed.aiDrawings)
          ? parsed.aiDrawings.find((d) => d.id === tradeId)
          : undefined;
        if (found) {
          savedStartOverride = found.startTime ?? found.points[0]?.time;
          savedEndOverride = found.endTime ?? found.points[2]?.time;
          if (!visualSyncPrefs.rrrThemes && !visualSyncPrefs.aiChartTools) {
            return normalizeChartDrawing(found, {
              symbol,
              timeframe: activeSignal.timeframe,
              stepSec: parseTimeframeToSeconds(activeSignal.timeframe),
            });
          }
        }
      }
    } catch {
      // Fallback to deterministic signal anchor
    }
    return buildActiveAiTradeDrawing({
      signal: activeSignal,
      candles,
      symbol,
      timeframe: activeSignal.timeframe,
      anchorStartOverride: savedStartOverride,
      anchorEndOverride: savedEndOverride,
      rrrThemes: visualSyncPrefs.rrrThemes,
      aiChartTools: visualSyncPrefs.aiChartTools,
      aiDrawingBehavior: visualSyncPrefs.aiDrawingBehavior,
    });
  }, [activeSignal, symbol, timeframe, aiDrawings, candles, crossTfAiRev, visualSyncPrefs]);

  const combinedDrawings = useMemo(
    () =>
      [...manualDrawings, ...aiDrawings, ...(crossTfAiTradeDrawing ? [crossTfAiTradeDrawing] : [])]
        .filter((d) => !d.symbol || d.symbol === symbol)
        .map((d) => (lockAllDrawings ? { ...d, locked: true } : d)),
    [manualDrawings, aiDrawings, crossTfAiTradeDrawing, symbol, lockAllDrawings]
  );

  // Commit helper with Undo/Redo history for manual drawings
  const commitManualDrawings = useCallback(
    (updater: (prev: ChartDrawing[]) => ChartDrawing[]) => {
      setManualDrawings((prev) => {
        const next = updater(prev);
        setUndoStack((u) => [...u.slice(-29), prev]);
        setRedoStack([]);
        return next;
      });
    },
    []
  );

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const previous = u[u.length - 1];
      setManualDrawings((cur) => {
        setRedoStack((r) => [...r.slice(-29), cur]);
        return previous;
      });
      setSelectedDrawingId(null);
      setSelectedDrawingIds([]);
      return u.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setManualDrawings((cur) => {
        setUndoStack((u) => [...u.slice(-29), cur]);
        return next;
      });
      setSelectedDrawingId(null);
      return r.slice(0, -1);
    });
  }, []);

  // Load manual drawings per symbol (survives M15 -> H1 -> 4H timeframe switches)
  useEffect(() => {
    const manualKey = getManualStorageKeyForSymbol(symbol);
    let nextList: ChartDrawing[] = [];
    try {
      const rawManual = localStorage.getItem(manualKey);
      if (rawManual) {
        const parsed = JSON.parse(rawManual) as { manualDrawings?: ChartDrawing[] } | ChartDrawing[];
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.manualDrawings) ? parsed.manualDrawings : [];
        nextList = list.map((d) => normalizeChartDrawing(d, { symbol }));
      } else {
        // One-time migration from legacy per-(symbol, timeframe) key if present
        const legacyRaw = localStorage.getItem(getStorageKeyForChart(symbol, timeframe));
        if (legacyRaw) {
          const parsed = JSON.parse(legacyRaw) as { manualDrawings?: ChartDrawing[] };
          nextList = (Array.isArray(parsed.manualDrawings) ? parsed.manualDrawings : []).map((d) =>
            normalizeChartDrawing(d, { symbol, timeframe })
          );
        }
      }
    } catch {
      nextList = [];
    }
    setManualDrawings(nextList);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedDrawingId(null);
    setDraftPoints([]);
    setHoverPoint(null);
    setRrEditor(null);
    setHydratedManualKey(manualKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  // Persist manual drawings per symbol (guarded by hydratedManualKey state to prevent cross-symbol overwrite)
  useEffect(() => {
    const manualKey = getManualStorageKeyForSymbol(symbol);
    if (hydratedManualKey !== manualKey) return;
    try {
      localStorage.setItem(
        manualKey,
        JSON.stringify({
          manualDrawings,
          updatedAt: new Date().toISOString(),
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [symbol, manualDrawings, hydratedManualKey]);

  // Load AI drawings per symbol + timeframe
  useEffect(() => {
    const aiKey = getStorageKeyForChart(symbol, timeframe);
    let nextAiList: ChartDrawing[] = [];
    try {
      const raw = localStorage.getItem(aiKey);
      if (raw) {
        const parsed = JSON.parse(raw) as { aiDrawings?: ChartDrawing[] };
        nextAiList = (Array.isArray(parsed.aiDrawings) ? parsed.aiDrawings : []).map((d) =>
          normalizeChartDrawing(d, { symbol, timeframe })
        );
      }
    } catch {
      nextAiList = [];
    }
    setAiDrawings(nextAiList);
    setHydratedAiKey(aiKey);
  }, [symbol, timeframe]);

  // Persist AI drawings per symbol + timeframe (guarded by hydratedAiKey state to prevent cross-TF overwrite)
  useEffect(() => {
    const aiKey = getStorageKeyForChart(symbol, timeframe);
    if (hydratedAiKey !== aiKey) return;
    try {
      localStorage.setItem(
        aiKey,
        JSON.stringify({
          aiDrawings,
          updatedAt: new Date().toISOString(),
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [symbol, timeframe, aiDrawings, hydratedAiKey]);

  // 1s synchronized countdown loop
  useEffect(() => {
    const tick = () => setSyncNowMs(getSynchronizedNowMs());
    tick();
    const timer = setInterval(tick, 1000);
    const onVis = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const displayedCandles = useMemo(() => {
    if (!replayActive || candles.length === 0) return candles;
    const endIdx = Math.max(15, Math.min(candles.length, replayIndex));
    return candles.slice(0, endIdx);
  }, [candles, replayActive, replayIndex]);

  const lastCandle = useMemo(() => {
    const tail = displayedCandles[displayedCandles.length - 1];
    if (replayActive) return tail;
    if (liveBarSnapshot && (!tail || liveBarSnapshot.time >= tail.time)) {
      return liveBarSnapshot;
    }
    return tail;
  }, [displayedCandles, liveBarSnapshot, replayActive]);

  const candleTiming = useMemo(
    () => getCandleTiming(timeframe, lastCandle?.time, syncNowMs, chartSettings.clockFormat12h),
    [timeframe, lastCandle?.time, syncNowMs, chartSettings.clockFormat12h]
  );

  const updatePriceAxisCountdownPos = useCallback(() => {
    const badge = countdownBadgeRef.current;
    const series = candleSeriesRef.current;
    const container = chartContainerRef.current;
    const list = candlesRef.current;
    const tail = list[list.length - 1];
    if (isChartDisposedRef.current || !badge || !series || !chartRef.current || !container || !tail || replayActive) {
      if (badge) badge.style.opacity = '0';
      return;
    }
    let y: number | null = null;
    try {
      y = series.priceToCoordinate(tail.close);
    } catch {
      y = null;
    }
    if (y === null || !Number.isFinite(y)) {
      badge.style.opacity = '0';
      return;
    }
    const maxTop = Math.max(8, container.clientHeight - 44);
    const clampedTop = Math.max(6, Math.min(maxTop, Math.round(y + 11)));
    badge.style.top = `${clampedTop}px`;
    badge.style.opacity = '1';
  }, [replayActive]);

  useEffect(() => {
    updateCountdownPosRef.current = updatePriceAxisCountdownPos;
    updatePriceAxisCountdownPos();
  }, [updatePriceAxisCountdownPos, syncNowMs, candles, liveBarSnapshot]);

  // Replay timer loop
  useEffect(() => {
    if (!replayActive || !replayPlaying || candles.length === 0) return;
    const ms = Math.max(180, Math.round(900 / replaySpeed));
    const timer = setInterval(() => {
      setReplayIndex((idx) => {
        if (idx >= candles.length) {
          setReplayPlaying(false);
          return candles.length;
        }
        return idx + 1;
      });
    }, ms);
    return () => clearInterval(timer);
  }, [replayActive, replayPlaying, replaySpeed, candles.length]);

  const activeInst = useMemo(
    () => instruments.find((i) => i.symbol === symbol) || instruments[0],
    [instruments, symbol]
  );
  const decimals = activeInst?.decimals ?? 2;

  const selectedDrawing = useMemo(
    () => combinedDrawings.find((d) => d.id === selectedDrawingId) || null,
    [combinedDrawings, selectedDrawingId]
  );

  const selectedDrawingsList = useMemo(() => {
    const idSet = new Set(selectedDrawingIds);
    if (selectedDrawingId) idSet.add(selectedDrawingId);
    if (idSet.size === 0) return [];
    return combinedDrawings.filter((d) => idSet.has(d.id));
  }, [combinedDrawings, selectedDrawingId, selectedDrawingIds]);

  const filteredInstruments = useMemo(() => {
    const q = symbolQuery.trim().toLowerCase();
    if (!q) return instruments;
    return instruments.filter(
      (i) =>
        i.symbol.toLowerCase().includes(q) ||
        i.name.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q) ||
        i.providerLabel.toLowerCase().includes(q) ||
        (q === 'tnzdusd' && i.symbol === 'NZDUSD') ||
        (q === 'aaveusdt' && i.symbol === 'AAVEUSD')
    );
  }, [instruments, symbolQuery]);

  const clientCandleCacheRef = useRef<
    Map<
      string,
      {
        candles: Candle[];
        quote: MarketQuote;
        source: string;
        marketStatus: FeedStatus;
        latencyMs: number;
        timestamp: string;
        snapshot?: TechnicalSnapshot | null;
      }
    >
  >(new Map());

  const fetchCandles = useCallback(async () => {
    const cacheKey = `${symbol}:${timeframe}`;
    const cachedEntry = clientCandleCacheRef.current.get(cacheKey);
    if (candlesRef.current.length === 0 && cachedEntry && cachedEntry.candles.length > 0) {
      setCandles(cachedEntry.candles);
      setLiveBarSnapshot(cachedEntry.candles[cachedEntry.candles.length - 1] || null);
      setQuote(cachedEntry.quote);
      setDataSource(cachedEntry.source);
      setFeedStatus('DELAYED');
      setLoading(false);
    } else {
      setLoading((prev) => (candlesRef.current.length === 0 ? true : prev));
    }
    setError('');
    try {
      const t0 = Date.now();
      const [candleRes, techRes] = await Promise.all([
        apiFetch<{
          candles: Candle[];
          source: string;
          timestamp: string;
          latencyMs?: number;
          marketStatus?: FeedStatus;
          quote: MarketQuote;
          serverTimeMs?: number;
        }>(`/api/market/candles?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}`),
        apiFetch<{ snapshot: TechnicalSnapshot; serverTimeMs?: number }>(
          `/api/market/technical?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}`
        ).catch(() => null),
      ]);
      const clientRtt = Math.max(1, Date.now() - t0);
      syncServerClock(candleRes.serverTimeMs);

      const resolvedStatus = candleRes.marketStatus || candleRes.quote?.marketStatus || 'LIVE';
      const resolvedLatency = candleRes.latencyMs || candleRes.quote?.latencyMs || clientRtt;

      setCandles(candleRes.candles);
      setLiveBarSnapshot(candleRes.candles[candleRes.candles.length - 1] || null);
      setQuote(candleRes.quote);
      setDataSource(candleRes.source);
      setFeedStatus(resolvedStatus);
      setLatencyMs(resolvedLatency);
      setLastUpdated(candleRes.timestamp);
      if (techRes?.snapshot) {
        setTechnical(techRes.snapshot);
        onSnapshotLoaded?.(techRes.snapshot);
      }

      if (candleRes.candles.length > 0) {
        clientCandleCacheRef.current.set(cacheKey, {
          candles: candleRes.candles,
          quote: candleRes.quote,
          source: candleRes.source,
          marketStatus: resolvedStatus,
          latencyMs: resolvedLatency,
          timestamp: candleRes.timestamp,
          snapshot: techRes?.snapshot ?? null,
        });
      }
    } catch (err) {
      if (candlesRef.current.length > 0) {
        setFeedStatus('DELAYED');
      } else {
        setFeedStatus('DISCONNECTED');
        const rawMsg = err instanceof Error ? err.message : '';
        setError(
          !rawMsg || /failed to fetch/i.test(rawMsg)
            ? 'Connection temporarily interrupted. Reconnecting live feed...'
            : rawMsg
        );
      }
    } finally {
      setLoading(false);
    }
  }, [symbol, timeframe, onSnapshotLoaded]);

  const fetchLayouts = useCallback(async () => {
    const localList = loadLocalSavedLayouts();
    try {
      const [layRes, tplRes] = await Promise.all([
        apiFetch<{ layouts: ChartLayout[] }>('/api/layouts'),
        apiFetch<{ templates: ChartTemplate[] }>('/api/templates').catch(() => ({ templates: [] })),
      ]);
      const serverIds = new Set(layRes.layouts.map((l) => l.id));
      const serverNames = new Set(layRes.layouts.map((l) => l.name.trim().toLowerCase()));
      const localOnly = localList.filter(
        (l) => !serverIds.has(l.id) && !serverNames.has(l.name.trim().toLowerCase())
      );
      const merged = [...layRes.layouts, ...localOnly];
      setLayouts(merged);
      persistLocalSavedLayouts(merged);
      setTemplates(tplRes.templates);
    } catch {
      if (localList.length > 0) setLayouts(localList);
    }
  }, []);

  useEffect(() => {
    initialFitDoneRef.current = '';
    seriesSyncKeyRef.current = '';
    lastCandleSeriesTimeRef.current = null;
    lastPriceLineSeriesTimeRef.current = null;
    lastVolSeriesTimeRef.current = null;
    candlesRef.current = [];
    setCandles([]);
    setLiveBarSnapshot(null);
    setReplayActive(false);
    setReplayPlaying(false);
    fetchCandles();
    fetchLayouts();
    const timer = setInterval(fetchCandles, 25_000);
    return () => clearInterval(timer);
  }, [fetchCandles, fetchLayouts, timeframe]);

  useEffect(() => {
    if (!prevWsConnectedRef.current && wsConnected) {
      fetchCandles();
    }
    prevWsConnectedRef.current = wsConnected;
  }, [wsConnected, fetchCandles]);

  const lastZeroRef = useRef<number>(0);
  useEffect(() => {
    if (candleTiming.remainingSec === 0 && Date.now() - lastZeroRef.current > 4000) {
      lastZeroRef.current = Date.now();
      const t = setTimeout(fetchCandles, 900);
      return () => clearTimeout(t);
    }
  }, [candleTiming.remainingSec, fetchCandles]);

  const plottedSigSignatureRef = useRef<string>('');

  // Plot active AI RRR setup when active, preserving original creation timestamp across reloads & updates
  useEffect(() => {
    const aiKey = getStorageKeyForChart(symbol, timeframe);
    if (hydratedAiKey !== aiKey) return;
    if (!activeSignal || activeSignal.symbol !== symbol) return;
    const tradeDrawingId = `ai-trade-${activeSignal.id}`;
    if (!isSignalChartActive(activeSignal)) {
      plottedSigSignatureRef.current = '';
      setAiDrawings((prev) => {
        const filtered = prev.filter((d) => d.id !== tradeDrawingId && d.aiCategory !== 'ai_trade');
        return filtered.length === prev.length ? prev : filtered;
      });
      return;
    }

    if (activeSignal.timeframe === timeframe && candles.length > 5) {
      const effSL = activeSignal.management?.effectiveStopLoss ?? activeSignal.stopLoss;
      const expectedSide: 'LONG' | 'SHORT' = activeSignal.direction === 'LONG' ? 'LONG' : 'SHORT';
      const expectedState =
        activeSignal.confirmationStatus === 'WAITING FOR CANDLE CLOSE' ? 'POSSIBLE' : 'CONFIRMED';
      const existingTrade = aiDrawings.find((d) => d.id === tradeDrawingId);

      const sigSignature = `${activeSignal.id}:${activeSignal.version}:${activeSignal.confirmationStatus || ''}:${activeSignal.status}:${effSL}:vp${visualPrefsRev}`;
      if (existingTrade && plottedSigSignatureRef.current === sigSignature) {
        const curEntry = existingTrade.points[0]?.price;
        const curSl = existingTrade.points[1]?.price;
        const curTp3 = existingTrade.tp3 ?? existingTrade.points[2]?.price;
        const needsSync =
          (existingTrade.type !== 'long_pos' && existingTrade.type !== 'short_pos') ||
          curEntry !== activeSignal.entry ||
          curSl !== effSL ||
          existingTrade.tp1 !== activeSignal.tp1 ||
          existingTrade.tp2 !== activeSignal.tp2 ||
          curTp3 !== activeSignal.tp3 ||
          existingTrade.side !== expectedSide ||
          existingTrade.structureState !== expectedState;

        if (needsSync) {
          const origStart = existingTrade.startTime ?? existingTrade.points[0]?.time;
          const origEnd = existingTrade.endTime ?? existingTrade.points[2]?.time;
          const updatedTrade = buildActiveAiTradeDrawing({
            signal: activeSignal,
            candles,
            symbol,
            timeframe,
            anchorStartOverride: origStart,
            anchorEndOverride: origEnd,
            rrrThemes: visualSyncPrefs.rrrThemes,
            aiChartTools: visualSyncPrefs.aiChartTools,
            aiDrawingBehavior: visualSyncPrefs.aiDrawingBehavior,
          });
          if (updatedTrade) {
            setAiDrawings((prev) => prev.map((d) => (d.id === tradeDrawingId ? updatedTrade : d)));
          }
        }
        return;
      }

      if (plottedSigSignatureRef.current !== sigSignature) {
        plottedSigSignatureRef.current = sigSignature;
        const nextAi = buildAiDrawingsFromAnalysis({
          snapshot: technical && technical.symbol === symbol ? technical : null,
          signal: activeSignal,
          candles,
          decimals,
          theme: chartTheme,
          symbol,
          timeframe,
          smcDrawingStyles: visualSyncPrefs.smcDrawingStyles,
          aiSyncEnabled: visualSyncPrefs.aiSyncEnabled,
          aiChartTools: visualSyncPrefs.aiChartTools,
          rrrThemes: visualSyncPrefs.rrrThemes,
          aiDrawingBehavior: visualSyncPrefs.aiDrawingBehavior,
        });
        setAiDrawings(nextAi);
      }
    }
  }, [activeSignal, symbol, timeframe, candles, decimals, technical, aiDrawings, chartTheme, hydratedAiKey, visualSyncPrefs, visualPrefsRev]);

  // Sync horizontal IPriceLine alert markers on the active candlestick series
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || isChartDisposedRef.current) return;

    alertPriceLinesRef.current.forEach((line) => {
      try {
        series.removePriceLine(line);
      } catch {
        // ignore if series recreated
      }
    });
    alertPriceLinesRef.current.clear();

    const activeForSymbol = alerts.filter(
      (a) => a.symbol === symbol && a.enabled !== false && a.status === 'ACTIVE'
    );
    for (const a of activeForSymbol) {
      if (!Number.isFinite(a.targetPrice) || a.targetPrice <= 0) continue;
      const color =
        a.condition === 'ABOVE'
          ? '#00D68F'
          : a.condition === 'BELOW'
          ? '#FF4D5A'
          : '#D4AF37';
      const arrow = a.condition === 'ABOVE' ? '↑' : a.condition === 'BELOW' ? '↓' : '◎';
      const noteSuffix = a.note ? ` ${a.note.slice(0, 14)}` : '';
      try {
        const line = series.createPriceLine({
          price: a.targetPrice,
          color,
          lineWidth: selectedAlertId === a.id ? 2 : 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `ALERT ${arrow}${noteSuffix}`,
        });
        alertPriceLinesRef.current.set(a.id, line);
      } catch {
        // ignore disposed chart mid-frame
      }
    }
  }, [alerts, symbol, selectedAlertId, decimals, chartOverlayRev, candles.length]);

  // Click an alert horizontal line on chart canvas to open editor in Settings -> Alerts
  useEffect(() => {
    alertLineClickRef.current = (pt) => {
      if (!isCursorDrawTool(drawTool)) return;
      const series = candleSeriesRef.current;
      if (!series || isChartDisposedRef.current) return;
      const activeForSymbol = alerts.filter(
        (a) => a.symbol === symbol && a.enabled !== false && a.status === 'ACTIVE'
      );
      if (activeForSymbol.length === 0) return;
      let hitAlert: PriceAlert | null = null;
      let bestDist = 11;
      for (const a of activeForSymbol) {
        const y = series.priceToCoordinate(a.targetPrice);
        if (y === null || !Number.isFinite(y)) continue;
        const dist = Math.abs(y - pt.y);
        if (dist <= bestDist) {
          bestDist = dist;
          hitAlert = a;
        }
      }
      if (hitAlert) {
        setSelectedAlertId(hitAlert.id);
        if (window.innerWidth >= 768) {
          setDesktopSettingsTab('alerts');
          setDesktopSettingsOpen(true);
        } else {
          setMobileSettingsOpen(true);
        }
      }
    };
  }, [alerts, symbol, drawTool]);

  // Reset reference price on symbol change so initial load never false-fires
  useEffect(() => {
    prevAlertEvalPriceRef.current = null;
  }, [symbol]);

  // Real-time client crossing & touch evaluation with custom sound playback
  useEffect(() => {
    const tickPrice =
      latestTick && latestTick.symbol === symbol && latestTick.price > 0 ? latestTick.price : null;
    const barPrice =
      liveBarSnapshot && liveBarSnapshot.close > 0 ? liveBarSnapshot.close : null;
    const quotePrice = quote && quote.symbol === symbol && quote.price > 0 ? quote.price : null;
    const currentPrice = tickPrice ?? barPrice ?? quotePrice;
    if (!currentPrice || !Number.isFinite(currentPrice)) return;

    const prev = prevAlertEvalPriceRef.current;
    if (!prev || prev.symbol !== symbol) {
      prevAlertEvalPriceRef.current = { symbol, price: currentPrice };
      return;
    }

    const barLow = liveBarSnapshot ? liveBarSnapshot.low : undefined;
    const barHigh = liveBarSnapshot ? liveBarSnapshot.high : undefined;

    for (const alert of alerts) {
      if (alert.symbol !== symbol) continue;
      if (clientFiredAlertsRef.current.has(alert.id)) continue;
      if (shouldAlertTrigger({ alert, prevPrice: prev.price, currentPrice, barLow, barHigh })) {
        clientFiredAlertsRef.current.add(alert.id);
        window.dispatchEvent(new CustomEvent('ah-price-alert-triggered', { detail: { id: alert.id } }));
        playCustomAlertSound(alert.soundId);
        onNotify?.(
          `Price Alert Triggered: ${alert.symbol}`,
          `${alert.symbol} ${alert.condition} ${alert.targetPrice}`,
          'warning',
          `alert-${alert.id}`
        );
        void onUpdateAlert?.(alert.id, { status: 'TRIGGERED' }).catch(() => undefined);
      }
    }

    prevAlertEvalPriceRef.current = { symbol, price: currentPrice };
  }, [alerts, symbol, latestTick, liveBarSnapshot, quote, onNotify, onUpdateAlert]);

  const setChartNavigationEnabled = useCallback(
    (enabled: boolean) => {
      const chart = chartRef.current;
      if (isChartDisposedRef.current || !chart) return;
      try {
        if (enabled) {
          chart.applyOptions({
            handleScroll: {
              mouseWheel: mouseWheelZoom && zoomAnchor === 'cursor',
              pressedMouseMove: chartPanningEnabled,
              horzTouchDrag: chartPanningEnabled,
              vertTouchDrag: false,
            },
            handleScale: {
              axisPressedMouseMove: { time: true, price: false },
              mouseWheel: false,
              pinch: pinchZoom,
            },
          });
        } else {
          chart.applyOptions({
            handleScroll: false,
            handleScale: false,
          });
        }
      } catch {
        // Ignore if chart was already disposed
      }
    },
    [mouseWheelZoom, zoomAnchor, chartPanningEnabled, pinchZoom]
  );

  const mutateCrossTfAiDrawing = useCallback(
    (id: string, transform: (d: ChartDrawing) => ChartDrawing | null) => {
      if (!activeSignal || !crossTfAiTradeDrawing || crossTfAiTradeDrawing.id !== id) return false;
      const originKey = getStorageKeyForChart(symbol, activeSignal.timeframe);
      try {
        const raw = localStorage.getItem(originKey);
        const parsed = raw ? (JSON.parse(raw) as { aiDrawings?: ChartDrawing[] }) : {};
        const existingList = Array.isArray(parsed.aiDrawings) ? parsed.aiDrawings : [];
        const hasEntry = existingList.some((d) => d.id === id);
        const baseList = hasEntry ? existingList : [...existingList, crossTfAiTradeDrawing];
        const nextList: ChartDrawing[] = [];
        for (const item of baseList) {
          if (item.id !== id) {
            nextList.push(item);
          } else {
            const res = transform(item);
            if (res) nextList.push(res);
          }
        }
        localStorage.setItem(
          originKey,
          JSON.stringify({ aiDrawings: nextList, updatedAt: new Date().toISOString() })
        );
        setCrossTfAiRev((v) => v + 1);
        return true;
      } catch {
        return false;
      }
    },
    [activeSignal, crossTfAiTradeDrawing, symbol]
  );

  const deleteDrawingById = useCallback(
    (id: string) => {
      if (crossTfAiTradeDrawing && crossTfAiTradeDrawing.id === id) {
        mutateCrossTfAiDrawing(id, () => null);
        onClearActiveSignal();
      } else if (aiDrawings.some((d) => d.id === id)) {
        setAiDrawings((prev) => prev.filter((d) => d.id !== id));
        if (activeSignal && id === `ai-trade-${activeSignal.id}`) {
          onClearActiveSignal();
        }
      } else {
        commitManualDrawings((prev) => prev.filter((d) => d.id !== id));
      }
      if (selectedDrawingId === id) setSelectedDrawingId(null);
      setSelectedDrawingIds((prev) => prev.filter((item) => item !== id));
    },
    [aiDrawings, commitManualDrawings, selectedDrawingId, crossTfAiTradeDrawing, mutateCrossTfAiDrawing, onClearActiveSignal, activeSignal]
  );

  const updateDrawingById = useCallback(
    (id: string, patch: Partial<ChartDrawing>) => {
      const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
      if (crossTfAiTradeDrawing && crossTfAiTradeDrawing.id === id && activeSignal) {
        mutateCrossTfAiDrawing(id, (d) =>
          normalizeChartDrawing({ ...d, ...patch }, { symbol, timeframe: activeSignal.timeframe, stepSec: parseTimeframeToSeconds(activeSignal.timeframe) })
        );
        return;
      }
      const applyPatch = (d: ChartDrawing) =>
        normalizeChartDrawing({ ...d, ...patch }, { symbol, timeframe, stepSec });
      setManualDrawings((prev) => (prev.some((d) => d.id === id) ? prev.map((d) => (d.id === id ? applyPatch(d) : d)) : prev));
      setAiDrawings((prev) => (prev.some((d) => d.id === id) ? prev.map((d) => (d.id === id ? applyPatch(d) : d)) : prev));
    },
    [symbol, timeframe, crossTfAiTradeDrawing, activeSignal, mutateCrossTfAiDrawing]
  );

  const updateDrawingsByIds = useCallback(
    (ids: string[], patch: Partial<ChartDrawing>) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
      if (crossTfAiTradeDrawing && idSet.has(crossTfAiTradeDrawing.id) && activeSignal) {
        mutateCrossTfAiDrawing(crossTfAiTradeDrawing.id, (d) =>
          normalizeChartDrawing({ ...d, ...patch }, { symbol, timeframe: activeSignal.timeframe, stepSec: parseTimeframeToSeconds(activeSignal.timeframe) })
        );
      }
      const applyPatch = (d: ChartDrawing) =>
        normalizeChartDrawing({ ...d, ...patch }, { symbol, timeframe, stepSec });
      setManualDrawings((prev) => (prev.some((d) => idSet.has(d.id)) ? prev.map((d) => (idSet.has(d.id) ? applyPatch(d) : d)) : prev));
      setAiDrawings((prev) => (prev.some((d) => idSet.has(d.id)) ? prev.map((d) => (idSet.has(d.id) ? applyPatch(d) : d)) : prev));
    },
    [symbol, timeframe, crossTfAiTradeDrawing, activeSignal, mutateCrossTfAiDrawing]
  );

  const restoreDrawingsSnapshot = useCallback(
    (snapshots: ChartDrawing[]) => {
      const snapMap = new Map(snapshots.map((s) => [s.id, s]));
      setManualDrawings((prev) => prev.map((d) => snapMap.get(d.id) || d));
      setAiDrawings((prev) => prev.map((d) => snapMap.get(d.id) || d));
    },
    []
  );

  const handleBringToFront = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      commitManualDrawings((prev) => {
        const rest = prev.filter((d) => !idSet.has(d.id));
        const moved = prev.filter((d) => idSet.has(d.id));
        return [...rest, ...moved].map((d, idx) => ({ ...d, zIndex: idx + 1 }));
      });
    },
    [commitManualDrawings]
  );

  const handleSendToBack = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      commitManualDrawings((prev) => {
        const moved = prev.filter((d) => idSet.has(d.id));
        const rest = prev.filter((d) => !idSet.has(d.id));
        return [...moved, ...rest].map((d, idx) => ({ ...d, zIndex: idx + 1 }));
      });
    },
    [commitManualDrawings]
  );

  const handleCopyStyle = useCallback((drawing: ChartDrawing) => {
    setCopiedStyle(extractCopyableStyle(drawing));
  }, []);

  const handlePasteStyle = useCallback(
    (ids: string[]) => {
      if (!copiedStyle || ids.length === 0) return;
      const idSet = new Set(ids);
      const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
      commitManualDrawings((prev) =>
        prev.map((d) =>
          idSet.has(d.id)
            ? normalizeChartDrawing({ ...d, ...applyCopiedStyleToDrawing(d, copiedStyle) }, { symbol, timeframe, stepSec })
            : d
        )
      );
      setAiDrawings((prev) =>
        prev.map((d) =>
          idSet.has(d.id)
            ? normalizeChartDrawing({ ...d, ...applyCopiedStyleToDrawing(d, copiedStyle) }, { symbol, timeframe, stepSec })
            : d
        )
      );
    },
    [copiedStyle, commitManualDrawings, symbol, timeframe]
  );

  useEffect(() => {
    const syncShortcuts = () => setShortcutBindings(loadChartShortcuts());
    window.addEventListener(CHART_SHORTCUTS_CHANGE_EVENT, syncShortcuts);
    return () => window.removeEventListener(CHART_SHORTCUTS_CHANGE_EVENT, syncShortcuts);
  }, []);

  const openPropertiesPanelWithUndo = useCallback(() => {
    prePropertiesSnapshotRef.current = manualDrawings.map((d) => ({
      ...d,
      points: d.points.map((p) => ({ ...p })),
    }));
    setPropertiesPanelOpen(true);
  }, [manualDrawings]);

  const closePropertiesPanelWithCommit = useCallback(() => {
    const snap = prePropertiesSnapshotRef.current;
    prePropertiesSnapshotRef.current = null;
    if (snap && JSON.stringify(snap) !== JSON.stringify(manualDrawings)) {
      setUndoStack((u) => [...u.slice(-29), snap]);
      setRedoStack([]);
    }
    setPropertiesPanelOpen(false);
  }, [manualDrawings]);

  const handleSaveDrawingAsDefault = useCallback((drawing: ChartDrawing) => {
    saveToolDefault(drawing.type, {
      color: drawing.color,
      fillColor: drawing.fillColor ?? drawing.color,
      borderColor: drawing.borderColor ?? drawing.color,
      thickness: drawing.thickness ?? 1.5,
      lineStyle: drawing.lineStyle ?? 'solid',
      fillOpacity: drawing.fillOpacity ?? 0.14,
      borderOpacity: drawing.borderOpacity ?? 1,
      fillEnabled: drawing.fillEnabled !== false,
      borderEnabled: drawing.borderEnabled !== false,
      extendLeft: Boolean(drawing.extendLeft),
      extendRight: Boolean(drawing.extendRight),
      extendBoth: Boolean(drawing.extendBoth),
      showLabel: drawing.showLabel !== false,
      showText: drawing.showText !== false,
      showPriceLevels: drawing.showPriceLevels !== false,
      showMeasurements: drawing.showMeasurements !== false,
      fontSize: drawing.fontSize ?? 10,
      fontWeight: drawing.fontWeight ?? 'normal',
      textColor: drawing.textColor ?? drawing.color,
      textBgColor: drawing.textBgColor ?? '#0D0D0D',
      textBgOpacity: drawing.textBgOpacity ?? 0.88,
      textAlign: drawing.textAlign ?? 'left',
      labelPosition: drawing.labelPosition ?? 'left',
      ...(drawing.fibLevelsConfig ? { fibLevelsConfig: drawing.fibLevelsConfig } : {}),
      ...(drawing.fibBackgroundFill !== undefined ? { fibBackgroundFill: drawing.fibBackgroundFill } : {}),
      ...(drawing.fibFillOpacity !== undefined ? { fibFillOpacity: drawing.fibFillOpacity } : {}),
      ...(drawing.rrEntryColor ? { rrEntryColor: drawing.rrEntryColor } : {}),
      ...(drawing.rrSlColor ? { rrSlColor: drawing.rrSlColor } : {}),
      ...(drawing.rrTpColor ? { rrTpColor: drawing.rrTpColor } : {}),
      ...(drawing.rrRiskFillColor ? { rrRiskFillColor: drawing.rrRiskFillColor } : {}),
      ...(drawing.rrRewardFillColor ? { rrRewardFillColor: drawing.rrRewardFillColor } : {}),
      ...(drawing.rrRiskFillOpacity !== undefined ? { rrRiskFillOpacity: drawing.rrRiskFillOpacity } : {}),
      ...(drawing.rrRewardFillOpacity !== undefined ? { rrRewardFillOpacity: drawing.rrRewardFillOpacity } : {}),
      ...(drawing.rrBadgeBgColor ? { rrBadgeBgColor: drawing.rrBadgeBgColor } : {}),
      ...(drawing.rrBadgeBorderColor ? { rrBadgeBorderColor: drawing.rrBadgeBorderColor } : {}),
      ...(drawing.rrTextColor ? { rrTextColor: drawing.rrTextColor } : {}),
    });
  }, []);

  const moveDrawingLayer = useCallback(
    (id: string, direction: 'up' | 'down') => {
      commitManualDrawings((prev) => {
        const idx = prev.findIndex((d) => d.id === id);
        if (idx < 0) return prev;
        const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
        if (targetIdx < 0 || targetIdx >= prev.length) return prev;
        const copy = [...prev];
        const [item] = copy.splice(idx, 1);
        copy.splice(targetIdx, 0, item);
        return copy.map((d, i) => ({ ...d, zIndex: i + 1 }));
      });
    },
    [commitManualDrawings]
  );

  const handleSnapSessionLevel = useCallback(
    (drawing: ChartDrawing) => {
      const levels = computeSessionReferenceLevels(candlesRef.current, technical);
      if (drawing.type === 'ict_pdh' && levels.pdh !== null) {
        updateDrawingById(drawing.id, {
          points: [{ time: drawing.points[0]?.time ?? Math.floor(Date.now() / 1000), price: Number(levels.pdh.toFixed(decimals)) }],
          label: 'PDH (Verified)',
          structureState: 'CONFIRMED',
        });
      } else if (drawing.type === 'ict_pdl' && levels.pdl !== null) {
        updateDrawingById(drawing.id, {
          points: [{ time: drawing.points[0]?.time ?? Math.floor(Date.now() / 1000), price: Number(levels.pdl.toFixed(decimals)) }],
          label: 'PDL (Verified)',
          structureState: 'CONFIRMED',
        });
      } else if (drawing.type === 'ict_pwh' && levels.pwh !== null) {
        updateDrawingById(drawing.id, {
          points: [{ time: drawing.points[0]?.time ?? Math.floor(Date.now() / 1000), price: Number(levels.pwh.toFixed(decimals)) }],
          label: 'PWH (Verified)',
          structureState: 'CONFIRMED',
        });
      } else if (drawing.type === 'ict_pwl' && levels.pwl !== null) {
        updateDrawingById(drawing.id, {
          points: [{ time: drawing.points[0]?.time ?? Math.floor(Date.now() / 1000), price: Number(levels.pwl.toFixed(decimals)) }],
          label: 'PWL (Verified)',
          structureState: 'CONFIRMED',
        });
      } else if (drawing.type === 'ict_asia_hl' && levels.asia) {
        updateDrawingById(drawing.id, {
          points: [
            { time: levels.asia.startTime, price: Number(levels.asia.high.toFixed(decimals)) },
            { time: levels.asia.endTime, price: Number(levels.asia.low.toFixed(decimals)) },
          ],
          label: 'Asia Session H/L',
          structureState: 'CONFIRMED',
        });
      } else if (drawing.type === 'ict_london_hl' && levels.london) {
        updateDrawingById(drawing.id, {
          points: [
            { time: levels.london.startTime, price: Number(levels.london.high.toFixed(decimals)) },
            { time: levels.london.endTime, price: Number(levels.london.low.toFixed(decimals)) },
          ],
          label: 'London Session H/L',
          structureState: 'CONFIRMED',
        });
      } else if (drawing.type === 'ict_ny_hl' && levels.ny) {
        updateDrawingById(drawing.id, {
          points: [
            { time: levels.ny.startTime, price: Number(levels.ny.high.toFixed(decimals)) },
            { time: levels.ny.endTime, price: Number(levels.ny.low.toFixed(decimals)) },
          ],
          label: 'NY Session H/L',
          structureState: 'CONFIRMED',
        });
      }
    },
    [technical, decimals, updateDrawingById]
  );

  const cloneSingleDrawingObject = useCallback(
    (src: ChartDrawing, offsetBars = 2, offsetRatio = 0.0012): ChartDrawing => {
      const list = candlesRef.current;
      const stepSec = getNominalCandleStepSec(list, timeframe);
      const priceShift =
        offsetRatio !== 0 && src.points[0]
          ? Math.max(Math.pow(10, -decimals), src.points[0].price * offsetRatio)
          : 0;
      return normalizeChartDrawing(
        {
          ...src,
          id: crypto.randomUUID(),
          symbol,
          timeframe,
          isAiGenerated: false,
          aiCategory: undefined,
          locked: false,
          createdAt: new Date().toISOString(),
          startTime: undefined,
          endTime: undefined,
          startPrice: undefined,
          endPrice: undefined,
          points: src.points.map((p) => ({
            time: Math.round(p.time + stepSec * offsetBars),
            price: Number((p.price + priceShift).toFixed(decimals)),
          })),
          tp1: src.tp1 !== undefined ? Number((src.tp1 + priceShift).toFixed(decimals)) : undefined,
          tp2: src.tp2 !== undefined ? Number((src.tp2 + priceShift).toFixed(decimals)) : undefined,
          tp3: src.tp3 !== undefined ? Number((src.tp3 + priceShift).toFixed(decimals)) : undefined,
        },
        { symbol, timeframe, stepSec }
      );
    },
    [decimals, symbol, timeframe]
  );

  const handleCloneDrawing = useCallback(
    (id: string) => {
      const src = combinedDrawings.find((d) => d.id === id);
      if (!src) return;
      const cloned = cloneSingleDrawingObject(src, 2, 0.0012);
      commitManualDrawings((prev) => [...prev, cloned]);
      setSelectedDrawingId(cloned.id);
      setSelectedDrawingIds([cloned.id]);
    },
    [combinedDrawings, cloneSingleDrawingObject, commitManualDrawings]
  );

  const handleDuplicateSelectedDrawings = useCallback(() => {
    const targets =
      selectedDrawingsList.length > 0
        ? selectedDrawingsList
        : selectedDrawing
        ? [selectedDrawing]
        : [];
    if (targets.length === 0) return;
    const clones = targets.map((src) => cloneSingleDrawingObject(src, 2, 0.0012));
    commitManualDrawings((prev) => [...prev, ...clones]);
    const newIds = clones.map((c) => c.id);
    setSelectedDrawingIds(newIds);
    setSelectedDrawingId(newIds[newIds.length - 1] ?? null);
  }, [selectedDrawingsList, selectedDrawing, cloneSingleDrawingObject, commitManualDrawings]);

  const handleCopySelectedDrawings = useCallback(
    (explicitIds?: string[]) => {
      const targets =
        explicitIds && explicitIds.length > 0
          ? combinedDrawings.filter((d) => explicitIds.includes(d.id))
          : selectedDrawingsList.length > 0
          ? selectedDrawingsList
          : selectedDrawing
          ? [selectedDrawing]
          : [];
      if (targets.length === 0) return;
      copiedDrawingsClipboardRef.current = targets.map((d) => ({
        ...d,
        points: d.points.map((p) => ({ ...p })),
      }));
      setClipboardDrawingCount(copiedDrawingsClipboardRef.current.length);
    },
    [combinedDrawings, selectedDrawingsList, selectedDrawing]
  );

  const handlePasteCopiedDrawings = useCallback(() => {
    const srcList = copiedDrawingsClipboardRef.current;
    if (!srcList || srcList.length === 0) return;
    const clones = srcList.map((src) => cloneSingleDrawingObject(src, 3, 0.0015));
    commitManualDrawings((prev) => [...prev, ...clones]);
    const newIds = clones.map((c) => c.id);
    setSelectedDrawingIds(newIds);
    setSelectedDrawingId(newIds[newIds.length - 1] ?? null);
    setDrawTool('cursor');
  }, [cloneSingleDrawingObject, commitManualDrawings]);

  const handleNudgeSelectedDrawings = useCallback(
    (barDelta: number, tickDelta: number) => {
      const idSet = new Set(
        selectedDrawingIds.length > 0
          ? selectedDrawingIds
          : selectedDrawingId
          ? [selectedDrawingId]
          : []
      );
      if (idSet.size === 0) return false;
      const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
      const tickSize = decimals >= 4 ? Math.pow(10, -decimals) * 10 : Math.pow(10, -decimals);
      const dp = tickDelta * tickSize;
      const dt = barDelta * stepSec;
      let touched = false;
      commitManualDrawings((prev) =>
        prev.map((d) => {
          if (!idSet.has(d.id) || d.locked) return d;
          touched = true;
          return normalizeChartDrawing(
            {
              ...d,
              startTime: undefined,
              endTime: undefined,
              startPrice: undefined,
              endPrice: undefined,
              points: d.points.map((p) => ({
                time: Math.round(p.time + dt),
                price: Number((p.price + dp).toFixed(decimals)),
              })),
              ...(d.tp1 !== undefined ? { tp1: Number((d.tp1 + dp).toFixed(decimals)) } : {}),
              ...(d.tp2 !== undefined ? { tp2: Number((d.tp2 + dp).toFixed(decimals)) } : {}),
              ...(d.tp3 !== undefined ? { tp3: Number((d.tp3 + dp).toFixed(decimals)) } : {}),
            },
            { symbol, timeframe, stepSec }
          );
        })
      );
      return touched;
    },
    [selectedDrawingIds, selectedDrawingId, timeframe, decimals, commitManualDrawings, symbol]
  );

  const coordForTime = useCallback(
    (t: number): number | null => {
      const chart = chartRef.current;
      if (!chart || !Number.isFinite(t)) return null;
      try {
        const timeScale = chart.timeScale();
        const direct = timeScale.timeToCoordinate(t as Time);
        if (direct !== null && Number.isFinite(direct)) return direct;

        const list = candlesRef.current;
        if (list.length === 0) return null;

        const stepSec = getNominalCandleStepSec(list, timeframe);
        const logical = timeToLogicalIndex(t, list, stepSec);
        if (logical === null || !Number.isFinite(logical)) return null;

        // Sub-pixel interpolation for fractional logical indices (handles timeframe switches, gaps & future whitespace accurately)
        const loIdx = Math.floor(logical);
        const hiIdx = Math.ceil(logical);
        const loCoord = timeScale.logicalToCoordinate(loIdx as Logical);
        if (loIdx === hiIdx && loCoord !== null && Number.isFinite(loCoord)) {
          return loCoord;
        }
        const hiCoord = timeScale.logicalToCoordinate(hiIdx as Logical);
        if (loCoord !== null && hiCoord !== null && Number.isFinite(loCoord) && Number.isFinite(hiCoord)) {
          const frac = logical - loIdx;
          return loCoord + (hiCoord - loCoord) * frac;
        }

        const viaLogical = timeScale.logicalToCoordinate(logical as Logical);
        if (viaLogical !== null && Number.isFinite(viaLogical)) return viaLogical;

        const vr = timeScale.getVisibleLogicalRange();
        const w = timeScale.width();
        if (vr && vr.to > vr.from && w > 0) {
          return ((logical - vr.from) / (vr.to - vr.from)) * w;
        }
        return null;
      } catch {
        return null;
      }
    },
    [timeframe]
  );

  const openTextEditorForDrawing = useCallback(
    (target: ChartDrawing, fallbackX = 240, fallbackY = 180) => {
      const pt = target.points[0] || { time: Math.floor(Date.now() / 1000), price: 0 };
      const sx = coordForTime(pt.time);
      const sy = candleSeriesRef.current?.priceToCoordinate(pt.price) ?? null;
      const supportedToolType:
        | 'text'
        | 'anchored_text'
        | 'note'
        | 'callout'
        | 'price_note'
        | 'signpost'
        | 'price_label'
        | 'arrow_marker' =
        target.type === 'anchored_text' ||
        target.type === 'note' ||
        target.type === 'callout' ||
        target.type === 'price_note' ||
        target.type === 'signpost' ||
        target.type === 'price_label' ||
        target.type === 'arrow_marker'
          ? target.type
          : 'text';
      setTextDraft(target.label || '');
      setTextModal({
        editingId: target.id,
        point: pt,
        points: target.points,
        x: sx ?? fallbackX,
        y: sy ?? fallbackY,
        toolType: supportedToolType,
      });
    },
    [coordForTime]
  );

  const openRREditorForDrawing = useCallback(
    (d: ChartDrawing) => {
      const sim = evaluateRRSimulation({
        drawing: d,
        candles: candlesRef.current,
        decimals,
        instrument: activeInst,
        defaultBalance: loadUserAccountBalance(),
      });
      if (!sim) return;
      setSlEditor(null);
      setTpEditor(null);
      const entryFallback = d.rrEntryColor || (sim.side === 'SHORT' ? '#FF4D5A' : '#00D68F');
      setRrEditor({
        id: d.id,
        side: sim.side,
        entry: sim.entry.toFixed(decimals),
        sl: sim.sl.toFixed(decimals),
        tp1: sim.tp1.toFixed(decimals),
        tp2: sim.tp2.toFixed(decimals),
        tp3: sim.tp3.toFixed(decimals),
        accountBalance: String(sim.accountBalance),
        riskPct: String(sim.riskPct),
        rrEntryColor: entryFallback,
        rrSlColor: d.rrSlColor || '#FF4D5A',
        rrTpColor: d.rrTpColor || '#00D68F',
        rrRiskFillColor: d.rrRiskFillColor || '#FF4D5A',
        rrRewardFillColor: d.rrRewardFillColor || '#00D68F',
        rrRiskFillOpacity: d.rrRiskFillOpacity ?? d.fillOpacity ?? 0.16,
        rrRewardFillOpacity: d.rrRewardFillOpacity ?? d.fillOpacity ?? 0.16,
        rrBadgeBgColor: d.rrBadgeBgColor || '#090909',
        rrBadgeBorderColor: d.rrBadgeBorderColor || entryFallback,
        rrTextColor: d.rrTextColor || '#F5F5F5',
        showLabel: d.showLabel !== false,
        showPriceLevels: d.showPriceLevels !== false,
        showMeasurements: d.showMeasurements !== false,
        saveAsDefault: false,
        snapshot: {
          color: d.color,
          fillOpacity: d.fillOpacity,
          rrEntryColor: d.rrEntryColor,
          rrSlColor: d.rrSlColor,
          rrTpColor: d.rrTpColor,
          rrRiskFillColor: d.rrRiskFillColor,
          rrRewardFillColor: d.rrRewardFillColor,
          rrRiskFillOpacity: d.rrRiskFillOpacity,
          rrRewardFillOpacity: d.rrRewardFillOpacity,
          rrBadgeBgColor: d.rrBadgeBgColor,
          rrBadgeBorderColor: d.rrBadgeBorderColor,
          rrTextColor: d.rrTextColor,
          showLabel: d.showLabel,
          showPriceLevels: d.showPriceLevels,
          showMeasurements: d.showMeasurements,
        },
      });
    },
    [decimals, activeInst]
  );

  const handleRREditorStyleChange = useCallback(
    (
      patch: Partial<
        Pick<
          ChartDrawing,
          | 'side'
          | 'color'
          | 'rrEntryColor'
          | 'rrSlColor'
          | 'rrTpColor'
          | 'rrRiskFillColor'
          | 'rrRewardFillColor'
          | 'rrRiskFillOpacity'
          | 'rrRewardFillOpacity'
          | 'rrBadgeBgColor'
          | 'rrBadgeBorderColor'
          | 'rrTextColor'
          | 'showLabel'
          | 'showPriceLevels'
          | 'showMeasurements'
        >
      >
    ) => {
      if (!rrEditor) return;
      setRrEditor((prev) => (prev ? { ...prev, ...patch } : prev));
      updateDrawingById(rrEditor.id, patch);
    },
    [rrEditor, updateDrawingById]
  );

  const handleCancelRREditor = useCallback(() => {
    if (rrEditor) {
      updateDrawingById(rrEditor.id, rrEditor.snapshot);
    }
    setRrEditor(null);
  }, [rrEditor, updateDrawingById]);

  const openSLEditorForDrawing = useCallback(
    (d: ChartDrawing) => {
      const ev = evaluateStopLossTool({
        drawing: d,
        candles: candlesRef.current,
        decimals,
        instrument: activeInst,
        technical,
      });
      if (!ev) return;
      setRrEditor(null);
      setTpEditor(null);
      setSlEditor({
        id: d.id,
        side: ev.side,
        slPrice: ev.slPrice.toFixed(decimals),
        entryRef: ev.entryRef.toFixed(decimals),
        label: d.label || 'Stop Loss',
      });
    },
    [decimals, activeInst, technical]
  );

  const openTPEditorForDrawing = useCallback(
    (d: ChartDrawing) => {
      const ev = evaluateTakeProfitTool({
        drawing: d,
        candles: candlesRef.current,
        decimals,
      });
      if (!ev) return;
      setRrEditor(null);
      setSlEditor(null);
      setTpEditor({
        id: d.id,
        side: ev.side,
        entryRef: ev.entryRef.toFixed(decimals),
        slRef: ev.slRef !== null ? ev.slRef.toFixed(decimals) : '',
        tp1: ev.tp1.toFixed(decimals),
        tp2: ev.tp2.toFixed(decimals),
        tp3: ev.tp3.toFixed(decimals),
        label: d.label || 'Take Profit',
      });
    },
    [decimals]
  );

  const handleSaveRREditor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!rrEditor) return;
    const entryVal = Number(rrEditor.entry);
    const slVal = Number(rrEditor.sl);
    const tp1Val = Number(rrEditor.tp1);
    const tp2Val = Number(rrEditor.tp2);
    const tp3Val = Number(rrEditor.tp3);
    const balVal = Number(rrEditor.accountBalance);
    const riskVal = Number(rrEditor.riskPct);
    if (!Number.isFinite(entryVal) || !Number.isFinite(slVal) || !Number.isFinite(tp3Val) || entryVal <= 0) {
      setRrEditor(null);
      return;
    }
    const target = combinedDrawings.find((d) => d.id === rrEditor.id);
    if (!target || target.points.length < 2) {
      setRrEditor(null);
      return;
    }
    const list = candlesRef.current;
    const stepSec = getNominalCandleStepSec(list, timeframe);
    const endTime = target.endTime ?? (target.points[2]?.time ?? target.points[0].time + stepSec * 14);
    const nextType =
      target.type === 'long_pos' || target.type === 'short_pos'
        ? rrEditor.side === 'LONG'
          ? 'long_pos'
          : 'short_pos'
        : target.type;
    const patch: Partial<ChartDrawing> = {
      type: nextType,
      side: rrEditor.side,
      accountBalance: Number.isFinite(balVal) && balVal > 0 ? balVal : undefined,
      riskPct: Number.isFinite(riskVal) && riskVal > 0 ? riskVal : undefined,
      points: [
        { time: target.points[0].time, price: Number(entryVal.toFixed(decimals)) },
        { time: target.points[0].time, price: Number(slVal.toFixed(decimals)) },
        { time: endTime, price: Number(tp3Val.toFixed(decimals)) },
      ],
      startTime: target.points[0].time,
      endTime,
      startPrice: Number(entryVal.toFixed(decimals)),
      endPrice: Number(tp3Val.toFixed(decimals)),
      tp1: Number.isFinite(tp1Val) ? Number(tp1Val.toFixed(decimals)) : undefined,
      tp2: Number.isFinite(tp2Val) ? Number(tp2Val.toFixed(decimals)) : undefined,
      tp3: Number(tp3Val.toFixed(decimals)),
      color: rrEditor.rrEntryColor,
      rrEntryColor: rrEditor.rrEntryColor,
      rrSlColor: rrEditor.rrSlColor,
      rrTpColor: rrEditor.rrTpColor,
      rrRiskFillColor: rrEditor.rrRiskFillColor,
      rrRewardFillColor: rrEditor.rrRewardFillColor,
      rrRiskFillOpacity: rrEditor.rrRiskFillOpacity,
      rrRewardFillOpacity: rrEditor.rrRewardFillOpacity,
      rrBadgeBgColor: rrEditor.rrBadgeBgColor,
      rrBadgeBorderColor: rrEditor.rrBadgeBorderColor,
      rrTextColor: rrEditor.rrTextColor,
      showLabel: rrEditor.showLabel,
      showPriceLevels: rrEditor.showPriceLevels,
      showMeasurements: rrEditor.showMeasurements,
    };
    if (!target.isAiGenerated) {
      commitManualDrawings((prev) =>
        prev.map((d) => (d.id === target.id ? normalizeChartDrawing({ ...d, ...patch }, { symbol, timeframe, stepSec }) : d))
      );
    } else {
      updateDrawingById(target.id, patch);
    }
    if (rrEditor.saveAsDefault) {
      handleSaveDrawingAsDefault({ ...target, ...patch } as ChartDrawing);
    }
    setRrEditor(null);
  };

  const handleSaveSLEditor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!slEditor) return;
    const slVal = Number(slEditor.slPrice);
    const entryVal = Number(slEditor.entryRef);
    const target = combinedDrawings.find((d) => d.id === slEditor.id);
    if (!target || !Number.isFinite(slVal) || slVal <= 0) {
      setSlEditor(null);
      return;
    }
    const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
    const ptTime = target.points[0]?.time ?? Math.floor(Date.now() / 1000);
    const patch: Partial<ChartDrawing> = {
      side: slEditor.side,
      slEntryPrice: Number.isFinite(entryVal) && entryVal > 0 ? Number(entryVal.toFixed(decimals)) : target.slEntryPrice,
      label: slEditor.label.trim() || 'Stop Loss',
      points: [{ time: ptTime, price: Number(slVal.toFixed(decimals)) }],
      startTime: ptTime,
      startPrice: Number(slVal.toFixed(decimals)),
      endPrice: Number(slVal.toFixed(decimals)),
    };
    if (!target.isAiGenerated) {
      commitManualDrawings((prev) =>
        prev.map((d) => (d.id === target.id ? normalizeChartDrawing({ ...d, ...patch }, { symbol, timeframe, stepSec }) : d))
      );
    } else {
      updateDrawingById(target.id, patch);
    }
    setSlEditor(null);
  };

  const handleSaveTPEditor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!tpEditor) return;
    const entryVal = Number(tpEditor.entryRef);
    const slVal = Number(tpEditor.slRef);
    const tp1Val = Number(tpEditor.tp1);
    const tp2Val = Number(tpEditor.tp2);
    const tp3Val = Number(tpEditor.tp3);
    const target = combinedDrawings.find((d) => d.id === tpEditor.id);
    if (!target || !Number.isFinite(entryVal) || !Number.isFinite(tp3Val) || entryVal <= 0 || tp3Val <= 0) {
      setTpEditor(null);
      return;
    }
    const list = candlesRef.current;
    const stepSec = getNominalCandleStepSec(list, timeframe);
    const p0Time = target.points[0]?.time ?? Math.floor(Date.now() / 1000);
    const p1Time = target.endTime ?? target.points[1]?.time ?? p0Time + stepSec * 12;
    const patch: Partial<ChartDrawing> = {
      side: tpEditor.side,
      slRefPrice: Number.isFinite(slVal) && slVal > 0 ? Number(slVal.toFixed(decimals)) : undefined,
      tp1: Number.isFinite(tp1Val) && tp1Val > 0 ? Number(tp1Val.toFixed(decimals)) : undefined,
      tp2: Number.isFinite(tp2Val) && tp2Val > 0 ? Number(tp2Val.toFixed(decimals)) : undefined,
      tp3: Number(tp3Val.toFixed(decimals)),
      label: tpEditor.label.trim() || 'Take Profit',
      points: [
        { time: p0Time, price: Number(entryVal.toFixed(decimals)) },
        { time: p1Time, price: Number(tp3Val.toFixed(decimals)) },
      ],
      startTime: p0Time,
      endTime: p1Time,
      startPrice: Number(entryVal.toFixed(decimals)),
      endPrice: Number(tp3Val.toFixed(decimals)),
    };
    if (!target.isAiGenerated) {
      commitManualDrawings((prev) =>
        prev.map((d) => (d.id === target.id ? normalizeChartDrawing({ ...d, ...patch }, { symbol, timeframe, stepSec }) : d))
      );
    } else {
      updateDrawingById(target.id, patch);
    }
    setTpEditor(null);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcutBlockedTarget(e.target) || isShortcutBlockedTarget(document.activeElement)) return;
      if (isBrowserReservedCombo(e)) return;

      if (matchesShortcutCombo(e, shortcutBindings.escapeCancel)) {
        setDraftPoints([]);
        setHoverPoint(null);
        setBrushPoints([]);
        setIsBrushing(false);
        dragCreateStartRef.current = null;
        dragCreateJustClickedRef.current = false;
        marqueeStartRef.current = null;
        setMarqueeBox(null);
        setTextModal(null);
        setRrEditor(null);
        setSlEditor(null);
        setTpEditor(null);
        setContextMenu(null);
        closePropertiesPanelWithCommit();
        setSelectedDrawingId(null);
        setSelectedDrawingIds([]);
        setDrawTool('cursor');
        dragStateRef.current = null;
        setIsDraggingDrawing(false);
        setChartNavigationEnabled(true);
        return;
      }

      if (e.key === 'Enter' && (drawTool === 'path' || drawTool === 'polyline') && draftPoints.length >= 2) {
        const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
        commitManualDrawings((prev) => [
          ...prev,
          normalizeChartDrawing(
            {
              id: crypto.randomUUID(),
              symbol,
              timeframe,
              type: drawTool,
              points: draftPoints,
              color: drawColor,
              thickness: 1.5,
            },
            { symbol, timeframe, stepSec }
          ),
        ]);
        setDraftPoints([]);
        setHoverPoint(null);
        if (!stayInDrawing) setDrawTool('cursor');
        return;
      }

      if (matchesShortcutCombo(e, shortcutBindings.undo)) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (
        matchesShortcutCombo(e, shortcutBindings.redo) ||
        ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.copyStyle)) {
        if (selectedDrawing) {
          e.preventDefault();
          handleCopyStyle(selectedDrawing);
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.pasteStyle)) {
        const ids = selectedDrawingIds.length > 0 ? selectedDrawingIds : selectedDrawingId ? [selectedDrawingId] : [];
        if (copiedStyle && ids.length > 0) {
          e.preventDefault();
          handlePasteStyle(ids);
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.copyDrawing)) {
        if (selectedDrawingIds.length > 0 || selectedDrawingId) {
          e.preventDefault();
          handleCopySelectedDrawings();
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.pasteDrawing)) {
        if (copiedDrawingsClipboardRef.current.length > 0) {
          e.preventDefault();
          handlePasteCopiedDrawings();
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.duplicateDrawing)) {
        if (selectedDrawingIds.length > 0 || selectedDrawingId) {
          e.preventDefault();
          handleDuplicateSelectedDrawings();
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.selectAllDrawings)) {
        const visibleUnlocked = combinedDrawings
          .filter((d) => !d.hidden && !d.locked && !d.isAiGenerated)
          .map((d) => d.id);
        if (visibleUnlocked.length > 0) {
          e.preventDefault();
          setSelectedDrawingIds(visibleUnlocked);
          setSelectedDrawingId(visibleUnlocked[visibleUnlocked.length - 1] ?? null);
          setDrawTool('cursor');
        }
        return;
      }
      if (
        (matchesShortcutCombo(e, shortcutBindings.deleteSelected) || e.key === 'Backspace') &&
        (selectedDrawingIds.length > 0 || selectedDrawingId)
      ) {
        e.preventDefault();
        const toDelete =
          selectedDrawingIds.length > 0 ? [...selectedDrawingIds] : selectedDrawingId ? [selectedDrawingId] : [];
        toDelete.forEach((did) => deleteDrawingById(did));
        return;
      }

      const nudgeMultiplier = e.shiftKey ? 5 : 1;
      if (matchesShortcutCombo(e, shortcutBindings.nudgeLeft, true)) {
        e.preventDefault();
        if (selectedDrawingIds.length > 0 || selectedDrawingId) {
          handleNudgeSelectedDrawings(-nudgeMultiplier, 0);
        } else {
          const chart = chartRef.current;
          const range = chart?.timeScale().getVisibleLogicalRange();
          if (chart && range) {
            const shift = Math.max(10, range.to - range.from) * 0.2;
            chart.timeScale().setVisibleLogicalRange({ from: range.from - shift, to: range.to - shift });
          }
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.nudgeRight, true)) {
        e.preventDefault();
        if (selectedDrawingIds.length > 0 || selectedDrawingId) {
          handleNudgeSelectedDrawings(nudgeMultiplier, 0);
        } else {
          const chart = chartRef.current;
          const range = chart?.timeScale().getVisibleLogicalRange();
          if (chart && range) {
            const shift = Math.max(10, range.to - range.from) * 0.2;
            chart.timeScale().setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
          }
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.nudgeUp, true)) {
        if (selectedDrawingIds.length > 0 || selectedDrawingId) {
          e.preventDefault();
          handleNudgeSelectedDrawings(0, nudgeMultiplier);
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.nudgeDown, true)) {
        if (selectedDrawingIds.length > 0 || selectedDrawingId) {
          e.preventDefault();
          handleNudgeSelectedDrawings(0, -nudgeMultiplier);
        }
        return;
      }

      if (matchesShortcutCombo(e, shortcutBindings.zoomIn) || e.key === '+' || e.key === '=') {
        const chart = chartRef.current;
        const range = chart?.timeScale().getVisibleLogicalRange();
        if (chart && range) {
          const span = Math.max(8, (range.to - range.from) * 0.8);
          const center = (range.from + range.to) / 2;
          chart.timeScale().setVisibleLogicalRange({ from: center - span / 2, to: center + span / 2 });
        }
        return;
      }
      if (matchesShortcutCombo(e, shortcutBindings.zoomOut) || e.key === '-') {
        const chart = chartRef.current;
        const range = chart?.timeScale().getVisibleLogicalRange();
        if (chart && range) {
          const maxSpan = Math.max(320, candlesRef.current.length + 40);
          const span = Math.min(maxSpan, (range.to - range.from) * 1.25);
          const center = (range.from + range.to) / 2;
          chart.timeScale().setVisibleLogicalRange({ from: center - span / 2, to: center + span / 2 });
        }
        return;
      }

      // Quick tool & view toggle shortcuts
      if (matchesShortcutCombo(e, shortcutBindings.cursorTool)) {
        e.preventDefault();
        setDrawTool('cursor');
      } else if (matchesShortcutCombo(e, shortcutBindings.trendlineTool)) {
        e.preventDefault();
        setDrawTool('trendline');
      } else if (matchesShortcutCombo(e, shortcutBindings.horizontalTool)) {
        e.preventDefault();
        setDrawTool('horizontal');
      } else if (matchesShortcutCombo(e, shortcutBindings.verticalTool)) {
        e.preventDefault();
        setDrawTool('vertical');
      } else if (matchesShortcutCombo(e, shortcutBindings.rectTool)) {
        e.preventDefault();
        setDrawTool('rectangle');
      } else if (matchesShortcutCombo(e, shortcutBindings.fibTool)) {
        e.preventDefault();
        setDrawTool('fibonacci');
      } else if (matchesShortcutCombo(e, shortcutBindings.textTool)) {
        e.preventDefault();
        setDrawTool('text');
      } else if (matchesShortcutCombo(e, shortcutBindings.longPosTool)) {
        e.preventDefault();
        setDrawTool('long_pos');
      } else if (matchesShortcutCombo(e, shortcutBindings.shortPosTool)) {
        e.preventDefault();
        setDrawTool('short_pos');
      } else if (matchesShortcutCombo(e, shortcutBindings.magnetToggle)) {
        e.preventDefault();
        setMagnetMode((v) => !v);
      } else if (matchesShortcutCombo(e, shortcutBindings.hideDrawingsToggle)) {
        e.preventDefault();
        setHideAllDrawings((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    shortcutBindings,
    selectedDrawingId,
    selectedDrawingIds,
    selectedDrawing,
    combinedDrawings,
    copiedStyle,
    setChartNavigationEnabled,
    deleteDrawingById,
    handleUndo,
    handleRedo,
    handleCopyStyle,
    handlePasteStyle,
    handleCopySelectedDrawings,
    handlePasteCopiedDrawings,
    handleDuplicateSelectedDrawings,
    handleNudgeSelectedDrawings,
    closePropertiesPanelWithCommit,
    drawTool,
    draftPoints,
    commitManualDrawings,
    drawColor,
    stayInDrawing,
    symbol,
    timeframe,
  ]);

  const screenXYToPoint = useCallback(
    (x: number, y: number, allowMagnet = true): { pt: ChartPoint; x: number; y: number } | null => {
      const chart = chartRef.current;
      const series = candleSeriesRef.current;
      if (!chart || !series) return null;
      const price = series.coordinateToPrice(y);
      if (price === null || !Number.isFinite(price)) return null;

      const timeScale = chart.timeScale();
      const rawTime = timeScale.coordinateToTime(x);
      const list = candlesRef.current;
      const stepSec = getNominalCandleStepSec(list, timeframe);
      let time: number;
      if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
        time = rawTime;
      } else {
        const logical = timeScale.coordinateToLogical(x);
        if (logical !== null && list.length > 0) {
          time = logicalIndexToTime(logical, list, stepSec) ?? list[list.length - 1].time;
        } else if (list.length > 0) {
          time = list[list.length - 1].time;
        } else {
          time = Math.floor(Date.now() / 1000);
        }
      }

      let pt: ChartPoint = { time, price: Number(price.toFixed(decimals)) };
      if (allowMagnet && magnetMode) {
        pt = snapToNearestCandleOHLC(pt, list, x, y, coordForTime, series);
      }

      return { pt, x, y };
    },
    [decimals, magnetMode, coordForTime, timeframe]
  );

  const canvasEventToPoint = useCallback(
    (clientX: number, clientY: number, allowMagnet = true, shiftAngleOrigin?: ChartPoint | null): { pt: ChartPoint; x: number; y: number } | null => {
      const canvas = canvasRef.current;
      const series = candleSeriesRef.current;
      if (!canvas) return null;

      const rect = canvas.getBoundingClientRect();
      let x = clientX - rect.left;
      let y = clientY - rect.top;

      if (shiftAngleOrigin && series) {
        const ox = coordForTime(shiftAngleOrigin.time);
        const oy = series.priceToCoordinate(shiftAngleOrigin.price);
        if (ox !== null && oy !== null) {
          const snapped = snapScreenCoordsTo45Deg(ox, oy, x, y);
          x = snapped.x;
          y = snapped.y;
          return screenXYToPoint(x, y, false);
        }
      }

      return screenXYToPoint(x, y, allowMagnet);
    },
    [coordForTime, screenXYToPoint]
  );

  const renderOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    const series = candleSeriesRef.current;
    const chart = chartRef.current;
    if (isChartDisposedRef.current || !canvas || !series || !chart) return;
    let plotWidth: number | undefined;
    let plotHeight: number | undefined;
    try {
      plotWidth = chart.timeScale().width();
      plotHeight = chart.paneSize(0).height;
    } catch {
      return;
    }
    const customIndicatorItems =
      layers.indicators && publishedCustomIndicators.length > 0
        ? publishedCustomIndicators
            .filter((ind) => {
              if (ind.enabled === false) return false;
              const isLocked = ind.lockedForUser || (ind.accessTier === 'LOCK_AH' && !hasPremiumUnlock);
              if (isLocked) return false;
              const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
              return pref.enabled && pref.style.visible !== false && Boolean(customIndicatorResults[ind.key]?.ok);
            })
            .map((ind) => {
              const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
              return {
                key: ind.key,
                name: ind.name,
                result: customIndicatorResults[ind.key],
                defaultColor: pref.style.color || '#D4AF37',
                opacity: pref.style.opacity ?? 1,
                showLabels: pref.style.showLabels !== false,
              };
            })
        : [];
    renderChartOverlay({
      canvas,
      series,
      candles: candlesRef.current,
      technical,
      symbol,
      decimals,
      drawings: combinedDrawings,
      draftPoints,
      hoverPoint,
      brushPoints,
      drawTool,
      drawColor,
      layers,
      hideAllDrawings,
      selectedDrawingId,
      selectedDrawingIds,
      hoveredDrawingId,
      coordForTime,
      theme: chartTheme,
      instrument: activeInst,
      defaultBalance: loadUserAccountBalance(),
      plotWidth,
      plotHeight,
      publishedCustomTools,
      customIndicatorItems,
    });
  }, [
    technical,
    symbol,
    decimals,
    combinedDrawings,
    draftPoints,
    hoverPoint,
    brushPoints,
    drawTool,
    drawColor,
    layers,
    hideAllDrawings,
    selectedDrawingId,
    selectedDrawingIds,
    hoveredDrawingId,
    coordForTime,
    chartTheme,
    activeInst,
    publishedCustomTools,
    publishedCustomIndicators,
    customIndicatorPrefs,
    customIndicatorResults,
    hasPremiumUnlock,
  ]);

  useEffect(() => {
    renderOverlayRef.current = renderOverlay;
  }, [renderOverlay]);

  // Effect 1: Create / recreate chart cleanly with custom theme and ZERO TradingView branding
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    const showInd = layers.indicators;
    const showVol = layers.volume && indicators.volume && isBuiltInIndicatorAllowed('volume');

    let disposed = false;
    let chart: IChartApi | null = null;
    let candleSeries: ISeriesApi<'Candlestick'> | null = null;
    let overlayPrimitive: { updateAllViews: () => void } | null = null;
    let overlayRafId: number | null = null;
    let resizeRafId: number | null = null;
    let lastObsW = 0;
    let lastObsH = 0;

    const handleOverlayUpdate = () => {
      if (disposed || isChartDisposedRef.current || overlayRafId !== null) return;
      overlayRafId = requestAnimationFrame(() => {
        overlayRafId = null;
        if (disposed || isChartDisposedRef.current || !chartRef.current || !candleSeriesRef.current) return;
        try {
          renderOverlayRef.current();
          updateCountdownPosRef.current();
        } catch {
          // Ignore transient draw calls during unmount
        }
      });
    };

    const initChartInstance = (w: number, h: number) => {
      if (disposed || chart || w <= 0 || h <= 0 || !container.isConnected) return;
      lastObsW = w;
      lastObsH = h;
      isChartDisposedRef.current = false;

      const createdChart = createChart(container, {
        layout: {
          attributionLogo: false,
          background: { type: ColorType.Solid, color: chartTheme.chartBg },
          textColor: chartTheme.textColor,
          fontFamily: '"JetBrains Mono", monospace',
        },
        grid: {
          vertLines: {
            visible: chartSettings.showGrid,
            color: chartTheme.gridLines,
          },
          horzLines: {
            visible: chartSettings.showGrid,
            color: chartTheme.gridLines,
          },
        },
        crosshair: {
          mode: CrosshairMode.Normal,
          vertLine: {
            color: chartTheme.crosshairColor,
            labelBackgroundColor: chartTheme.id === 'professional_light' ? '#7A5300' : '#0D0D0D',
          },
          horzLine: {
            color: chartTheme.crosshairColor,
            labelBackgroundColor: chartTheme.id === 'professional_light' ? '#7A5300' : '#0D0D0D',
          },
        },
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: false,
        },
        handleScale: {
          axisPressedMouseMove: { time: true, price: false },
          mouseWheel: false,
          pinch: true,
        },
        localization: {
          timeFormatter: (t: Time) => {
            const unix = timeToUnixSec(t);
            if (unix === null) return '';
            return `${PKT_CROSSHAIR_FMT.format(new Date(unix * 1000)).replace(',', '')} PKT`;
          },
        },
        rightPriceScale: {
          borderColor: chartTheme.gridLines,
        },
        timeScale: {
          borderColor: chartTheme.gridLines,
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 16,
          barSpacing: 8,
          minBarSpacing: 0.4,
          maxBarSpacing: 64,
          fixLeftEdge: false,
          fixRightEdge: false,
          shiftVisibleRangeOnNewBar: false,
          tickMarkFormatter: (t: Time, tickMarkType: number) => {
            const unix = timeToUnixSec(t);
            if (unix === null) return '';
            const d = new Date(unix * 1000);
            return tickMarkType <= 2 ? PKT_DATE_FMT.format(d) : PKT_TIME_FMT.format(d);
          },
        },
        width: w,
        height: h,
      });

      chart = createdChart;
      chartRef.current = createdChart;

      const createdSeries = createdChart.addSeries(CandlestickSeries, {
        visible: chartDisplayMode !== 'line',
        lastValueVisible: chartDisplayMode !== 'line',
        priceLineVisible: chartDisplayMode !== 'line',
        upColor: chartTheme.bullishCandle,
        downColor: chartTheme.bearishCandle,
        borderVisible: true,
        borderUpColor: chartTheme.bullishBorder,
        borderDownColor: chartTheme.bearishBorder,
        wickUpColor: chartTheme.bullishWick,
        wickDownColor: chartTheme.bearishWick,
        priceLineColor: chartTheme.priceLineColor,
        priceFormat: {
          type: 'price',
          precision: decimals,
          minMove: 1 / Math.pow(10, decimals),
        },
      });
      candleSeries = createdSeries;
      candleSeriesRef.current = createdSeries;
      setChartOverlayRev((r) => r + 1);

      const priceLineSeries = createdChart.addSeries(LineSeries, {
        visible: chartDisplayMode !== 'candles',
        color: chartDisplayMode === 'candles_line' ? '#F5D76E' : chartTheme.bullishCandle,
        lineWidth: 2,
        lastValueVisible: chartDisplayMode === 'line',
        priceLineVisible: chartDisplayMode === 'line',
        priceLineColor: chartTheme.priceLineColor,
        priceFormat: {
          type: 'price',
          precision: decimals,
          minMove: 1 / Math.pow(10, decimals),
        },
      });
      priceLineSeriesRef.current = priceLineSeries;

      if (showVol) {
        volSeriesRef.current = createdChart.addSeries(HistogramSeries, {
          priceFormat: { type: 'volume' },
          priceScaleId: 'volume',
        });
        volSmaSeriesRef.current = createdChart.addSeries(LineSeries, {
          color: indicatorSettings.volumeSmaColor || DEFAULT_INDICATOR_COLORS.volumeSmaColor,
          lineWidth: 1,
          priceFormat: { type: 'volume' },
          priceScaleId: 'volume',
          lastValueVisible: false,
          priceLineVisible: false,
        });
        createdChart.priceScale('volume').applyOptions({
          scaleMargins: { top: 0.84, bottom: 0 },
        });
      } else {
        volSeriesRef.current = null;
        volSmaSeriesRef.current = null;
      }

      ema8SeriesRef.current =
        showInd && indicators.ema8 && isBuiltInIndicatorAllowed('ema8')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.ema8Color || DEFAULT_INDICATOR_COLORS.ema8Color,
              lineWidth: 1,
              title: `EMA ${indicatorSettings.ema8Period}`,
            })
          : null;
      ema13SeriesRef.current =
        showInd && indicators.ema13 && isBuiltInIndicatorAllowed('ema13')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.ema13Color || DEFAULT_INDICATOR_COLORS.ema13Color,
              lineWidth: 1,
              title: `EMA ${indicatorSettings.ema13Period}`,
            })
          : null;
      ema20SeriesRef.current =
        showInd && indicators.ema20 && isBuiltInIndicatorAllowed('ema20')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.ema20Color || DEFAULT_INDICATOR_COLORS.ema20Color,
              lineWidth: 1,
              title: `EMA ${indicatorSettings.ema20Period}`,
            })
          : null;
      ema50SeriesRef.current =
        showInd && indicators.ema50 && isBuiltInIndicatorAllowed('ema50')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.ema50Color || DEFAULT_INDICATOR_COLORS.ema50Color,
              lineWidth: 1,
              title: `EMA ${indicatorSettings.ema50Period}`,
            })
          : null;
      ema100SeriesRef.current =
        showInd && indicators.ema100 && isBuiltInIndicatorAllowed('ema100')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.ema100Color || DEFAULT_INDICATOR_COLORS.ema100Color,
              lineWidth: 1,
              title: `EMA ${indicatorSettings.ema100Period}`,
            })
          : null;
      ema200SeriesRef.current =
        showInd && indicators.ema200 && isBuiltInIndicatorAllowed('ema200')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.ema200Color || DEFAULT_INDICATOR_COLORS.ema200Color,
              lineWidth: 1,
              title: `EMA ${indicatorSettings.ema200Period}`,
            })
          : null;
      ema500SeriesRef.current =
        showInd && indicators.ema500 && isBuiltInIndicatorAllowed('ema500')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.ema500Color || DEFAULT_INDICATOR_COLORS.ema500Color,
              lineWidth: 2,
              title: `EMA ${indicatorSettings.ema500Period}`,
            })
          : null;

      if (showInd && indicators.bollinger && isBuiltInIndicatorAllowed('bollinger')) {
        bbUpperSeriesRef.current = createdChart.addSeries(LineSeries, {
          color: indicatorSettings.bbUpperColor || DEFAULT_INDICATOR_COLORS.bbUpperColor,
          lineWidth: 1,
          title: `BB Upper (${indicatorSettings.bbPeriod}, ${indicatorSettings.bbStdDev})`,
        });
        bbMiddleSeriesRef.current = createdChart.addSeries(LineSeries, {
          color: indicatorSettings.bbMiddleColor || DEFAULT_INDICATOR_COLORS.bbMiddleColor,
          lineWidth: 1,
          lineStyle: 2,
          title: `Mid BB (${indicatorSettings.bbPeriod})`,
        });
        bbLowerSeriesRef.current = createdChart.addSeries(LineSeries, {
          color: indicatorSettings.bbLowerColor || DEFAULT_INDICATOR_COLORS.bbLowerColor,
          lineWidth: 1,
          title: `BB Lower`,
        });
      } else {
        bbUpperSeriesRef.current = null;
        bbMiddleSeriesRef.current = null;
        bbLowerSeriesRef.current = null;
      }

      supertrendSeriesRef.current =
        showInd && indicators.supertrend && isBuiltInIndicatorAllowed('supertrend')
          ? createdChart.addSeries(LineSeries, {
              lineWidth: 2,
              title: `Supertrend (${indicatorSettings.supertrendPeriod}, ${indicatorSettings.supertrendMult})`,
              priceLineVisible: false,
            })
          : null;

      vwapSeriesRef.current =
        showInd && indicators.vwap && isBuiltInIndicatorAllowed('vwap')
          ? createdChart.addSeries(LineSeries, {
              color: indicatorSettings.vwapColor || DEFAULT_INDICATOR_COLORS.vwapColor,
              lineWidth: 2,
              title: 'VWAP',
            })
          : null;

      if (showInd && indicators.rsi && isBuiltInIndicatorAllowed('rsi')) {
        const rsiPane = createdChart.addPane();
        const rsiSeries = rsiPane.addSeries(LineSeries, {
          color: indicatorSettings.rsiColor || DEFAULT_INDICATOR_COLORS.rsiColor,
          lineWidth: 2,
          title: `RSI ${indicatorSettings.rsiPeriod}`,
        });
        rsiObPriceLineRef.current = rsiSeries.createPriceLine({
          price: indicatorSettings.rsiOverbought,
          color: hexColorToRgba(
            indicatorSettings.rsiOverboughtColor || DEFAULT_INDICATOR_COLORS.rsiOverboughtColor,
            0.65,
            'rgba(255, 77, 90, 0.55)'
          ),
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
        });
        rsiOsPriceLineRef.current = rsiSeries.createPriceLine({
          price: indicatorSettings.rsiOversold,
          color: hexColorToRgba(
            indicatorSettings.rsiOversoldColor || DEFAULT_INDICATOR_COLORS.rsiOversoldColor,
            0.65,
            'rgba(0, 214, 143, 0.55)'
          ),
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
        });
        rsiSeriesRef.current = rsiSeries;
      } else {
        rsiSeriesRef.current = null;
        rsiObPriceLineRef.current = null;
        rsiOsPriceLineRef.current = null;
      }

      if (showInd && indicators.macd && isBuiltInIndicatorAllowed('macd')) {
        const macdPane = createdChart.addPane();
        macdHistSeriesRef.current = macdPane.addSeries(HistogramSeries, { title: 'MACD Hist' });
        macdLineSeriesRef.current = macdPane.addSeries(LineSeries, {
          color: indicatorSettings.macdLineColor || DEFAULT_INDICATOR_COLORS.macdLineColor,
          lineWidth: 1,
          title: `MACD (${indicatorSettings.macdFast}, ${indicatorSettings.macdSlow})`,
        });
        macdSigSeriesRef.current = macdPane.addSeries(LineSeries, {
          color: indicatorSettings.macdSignalColor || DEFAULT_INDICATOR_COLORS.macdSignalColor,
          lineWidth: 1,
          title: `Signal (${indicatorSettings.macdSignal})`,
        });
      } else {
        macdHistSeriesRef.current = null;
        macdLineSeriesRef.current = null;
        macdSigSeriesRef.current = null;
      }

      if (showInd && indicators.atr && isBuiltInIndicatorAllowed('atr')) {
        const atrPane = createdChart.addPane();
        atrSeriesRef.current = atrPane.addSeries(LineSeries, {
          color: indicatorSettings.atrColor || DEFAULT_INDICATOR_COLORS.atrColor,
          lineWidth: 2,
          title: `ATR (${indicatorSettings.atrPeriod})`,
        });
      } else {
        atrSeriesRef.current = null;
      }

      createdChart.timeScale().subscribeVisibleLogicalRangeChange(handleOverlayUpdate);
      createdChart.timeScale().subscribeSizeChange(handleOverlayUpdate);
      createdChart.subscribeCrosshairMove(handleOverlayUpdate);
      createdChart.subscribeClick((param) => {
        if (param?.point) {
          alertLineClickRef.current({ x: param.point.x, y: param.point.y });
        }
      });
      overlayPrimitive = {
        updateAllViews: () => {
          if (!disposed && !isChartDisposedRef.current) handleOverlayUpdate();
        },
      };
      createdSeries.attachPrimitive(overlayPrimitive);
    };

    let orientationTimer: ReturnType<typeof setTimeout> | null = null;

    const syncChartSize = () => {
      if (disposed || !container || !container.isConnected) return;
      const stage = chartStageRef.current || container;
      const w = Math.floor(stage.clientWidth || container.clientWidth);
      const h = Math.floor(stage.clientHeight || container.clientHeight);
      if (w <= 0 || h <= 0) return;
      if (!chart) {
        initChartInstance(w, h);
        return;
      }
      if (isChartDisposedRef.current || chartRef.current !== chart) return;
      if (w !== lastObsW || h !== lastObsH) {
        lastObsW = w;
        lastObsH = h;
        try {
          chart.resize(w, h, true);
          handleOverlayUpdate();
        } catch {
          // Chart was disposed mid-frame
        }
      }
    };

    const scheduleResize = () => {
      if (disposed || resizeRafId !== null) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        syncChartSize();
      });
    };

    const handleOrientation = () => {
      scheduleResize();
      if (orientationTimer) clearTimeout(orientationTimer);
      orientationTimer = setTimeout(() => {
        orientationTimer = null;
        scheduleResize();
      }, 140);
    };

    const initialStage = chartStageRef.current || container;
    const initW = Math.floor(initialStage.clientWidth || container.clientWidth);
    const initH = Math.floor(initialStage.clientHeight || container.clientHeight);
    if (initW > 0 && initH > 0) {
      initChartInstance(initW, initH);
    }

    const ro = new ResizeObserver(scheduleResize);
    ro.observe(initialStage);
    if (container !== initialStage) {
      ro.observe(container);
    }
    window.addEventListener('resize', scheduleResize);
    window.addEventListener('orientationchange', handleOrientation);
    window.visualViewport?.addEventListener('resize', scheduleResize);
    scheduleResize();

    return () => {
      disposed = true;
      isChartDisposedRef.current = true;
      ro.disconnect();
      window.removeEventListener('resize', scheduleResize);
      window.removeEventListener('orientationchange', handleOrientation);
      window.visualViewport?.removeEventListener('resize', scheduleResize);
      if (orientationTimer) {
        clearTimeout(orientationTimer);
        orientationTimer = null;
      }
      if (resizeRafId !== null) {
        cancelAnimationFrame(resizeRafId);
        resizeRafId = null;
      }
      if (overlayRafId !== null) {
        cancelAnimationFrame(overlayRafId);
        overlayRafId = null;
      }
      pendingRafIdsRef.current.forEach((id) => cancelAnimationFrame(id));
      pendingRafIdsRef.current.clear();

      const activeChart = chart;
      const activeSeries = candleSeries;
      // Clear refs BEFORE removing chart so no async effect reads a dying instance
      chartRef.current = null;
      candleSeriesRef.current = null;
      if (activeChart && activeSeries && overlayPrimitive) {
        try {
          activeSeries.detachPrimitive(overlayPrimitive);
        } catch {
          // Ignore if already detached
        }
      }
      if (activeChart) {
        try {
          activeChart.timeScale().unsubscribeVisibleLogicalRangeChange(handleOverlayUpdate);
          activeChart.timeScale().unsubscribeSizeChange(handleOverlayUpdate);
          activeChart.unsubscribeCrosshairMove(handleOverlayUpdate);
        } catch {
          // Ignore if already disposed
        }
        try {
          activeChart.remove();
        } catch {
          // Ignore double-dispose
        }
      }
      priceLineSeriesRef.current = null;
      volSeriesRef.current = null;
      seriesSyncKeyRef.current = '';
      lastCandleSeriesTimeRef.current = null;
      lastPriceLineSeriesTimeRef.current = null;
      lastVolSeriesTimeRef.current = null;
      volSmaSeriesRef.current = null;
      ema8SeriesRef.current = null;
      ema13SeriesRef.current = null;
      ema20SeriesRef.current = null;
      ema50SeriesRef.current = null;
      ema100SeriesRef.current = null;
      ema200SeriesRef.current = null;
      ema500SeriesRef.current = null;
      bbUpperSeriesRef.current = null;
      bbMiddleSeriesRef.current = null;
      bbLowerSeriesRef.current = null;
      supertrendSeriesRef.current = null;
      vwapSeriesRef.current = null;
      rsiSeriesRef.current = null;
      rsiObPriceLineRef.current = null;
      rsiOsPriceLineRef.current = null;
      macdHistSeriesRef.current = null;
      macdLineSeriesRef.current = null;
      macdSigSeriesRef.current = null;
      atrSeriesRef.current = null;
      customIndSeriesRef.current = [];
      customIndPriceLinesRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    symbol,
    timeframe,
    decimals,
    indicators,
    indicatorSettings.rsiOverbought,
    indicatorSettings.rsiOversold,
    indicatorSettings.rsiPeriod,
    indicatorSettings.ema8Period,
    indicatorSettings.ema13Period,
    indicatorSettings.ema20Period,
    indicatorSettings.ema50Period,
    indicatorSettings.ema100Period,
    indicatorSettings.ema200Period,
    indicatorSettings.ema500Period,
    indicatorSettings.bbPeriod,
    indicatorSettings.bbStdDev,
    indicatorSettings.macdFast,
    indicatorSettings.macdSlow,
    indicatorSettings.macdSignal,
    indicatorSettings.atrPeriod,
    indicatorSettings.supertrendPeriod,
    indicatorSettings.supertrendMult,
    layers.indicators,
    layers.volume,
    layoutCount,
    isBuiltInIndicatorAllowed,
  ]);

  // Apply custom indicator line & level colours immediately without recreating chart or resetting scroll
  useEffect(() => {
    if (isChartDisposedRef.current || !chartRef.current) return;
    try {
      volSmaSeriesRef.current?.applyOptions({
        color: indicatorSettings.volumeSmaColor || DEFAULT_INDICATOR_COLORS.volumeSmaColor,
      });
      ema8SeriesRef.current?.applyOptions({
        color: indicatorSettings.ema8Color || DEFAULT_INDICATOR_COLORS.ema8Color,
      });
      ema13SeriesRef.current?.applyOptions({
        color: indicatorSettings.ema13Color || DEFAULT_INDICATOR_COLORS.ema13Color,
      });
      ema20SeriesRef.current?.applyOptions({
        color: indicatorSettings.ema20Color || DEFAULT_INDICATOR_COLORS.ema20Color,
      });
      ema50SeriesRef.current?.applyOptions({
        color: indicatorSettings.ema50Color || DEFAULT_INDICATOR_COLORS.ema50Color,
      });
      ema100SeriesRef.current?.applyOptions({
        color: indicatorSettings.ema100Color || DEFAULT_INDICATOR_COLORS.ema100Color,
      });
      ema200SeriesRef.current?.applyOptions({
        color: indicatorSettings.ema200Color || DEFAULT_INDICATOR_COLORS.ema200Color,
      });
      ema500SeriesRef.current?.applyOptions({
        color: indicatorSettings.ema500Color || DEFAULT_INDICATOR_COLORS.ema500Color,
      });
      bbUpperSeriesRef.current?.applyOptions({
        color: indicatorSettings.bbUpperColor || DEFAULT_INDICATOR_COLORS.bbUpperColor,
      });
      bbMiddleSeriesRef.current?.applyOptions({
        color: indicatorSettings.bbMiddleColor || DEFAULT_INDICATOR_COLORS.bbMiddleColor,
      });
      bbLowerSeriesRef.current?.applyOptions({
        color: indicatorSettings.bbLowerColor || DEFAULT_INDICATOR_COLORS.bbLowerColor,
      });
      vwapSeriesRef.current?.applyOptions({
        color: indicatorSettings.vwapColor || DEFAULT_INDICATOR_COLORS.vwapColor,
      });
      rsiSeriesRef.current?.applyOptions({
        color: indicatorSettings.rsiColor || DEFAULT_INDICATOR_COLORS.rsiColor,
      });
      rsiObPriceLineRef.current?.applyOptions({
        color: hexColorToRgba(
          indicatorSettings.rsiOverboughtColor || DEFAULT_INDICATOR_COLORS.rsiOverboughtColor,
          0.65,
          'rgba(255, 77, 90, 0.55)'
        ),
      });
      rsiOsPriceLineRef.current?.applyOptions({
        color: hexColorToRgba(
          indicatorSettings.rsiOversoldColor || DEFAULT_INDICATOR_COLORS.rsiOversoldColor,
          0.65,
          'rgba(0, 214, 143, 0.55)'
        ),
      });
      macdLineSeriesRef.current?.applyOptions({
        color: indicatorSettings.macdLineColor || DEFAULT_INDICATOR_COLORS.macdLineColor,
      });
      macdSigSeriesRef.current?.applyOptions({
        color: indicatorSettings.macdSignalColor || DEFAULT_INDICATOR_COLORS.macdSignalColor,
      });
      atrSeriesRef.current?.applyOptions({
        color: indicatorSettings.atrColor || DEFAULT_INDICATOR_COLORS.atrColor,
      });
    } catch {
      // ignore disposed chart updates
    }
  }, [
    chartOverlayRev,
    indicatorSettings.volumeSmaColor,
    indicatorSettings.ema8Color,
    indicatorSettings.ema13Color,
    indicatorSettings.ema20Color,
    indicatorSettings.ema50Color,
    indicatorSettings.ema100Color,
    indicatorSettings.ema200Color,
    indicatorSettings.ema500Color,
    indicatorSettings.bbUpperColor,
    indicatorSettings.bbMiddleColor,
    indicatorSettings.bbLowerColor,
    indicatorSettings.vwapColor,
    indicatorSettings.rsiColor,
    indicatorSettings.rsiOverboughtColor,
    indicatorSettings.rsiOversoldColor,
    indicatorSettings.macdLineColor,
    indicatorSettings.macdSignalColor,
    indicatorSettings.atrColor,
  ]);

  // Apply Chart Theme, Display Mode, Grid & Advanced Navigation Controls dynamically without resetting user zoom/pan
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const priceLineSeries = priceLineSeriesRef.current;
    if (isChartDisposedRef.current || !chart) return;
    try {
      chart.applyOptions({
        layout: {
          attributionLogo: false,
          background: { type: ColorType.Solid, color: chartTheme.chartBg },
          textColor: chartTheme.textColor,
        },
        grid: {
          vertLines: { visible: chartSettings.showGrid, color: chartTheme.gridLines },
          horzLines: { visible: chartSettings.showGrid, color: chartTheme.gridLines },
        },
        crosshair: {
          mode: crosshairNavEnabled ? CrosshairMode.Normal : CrosshairMode.Hidden,
          vertLine: {
            color: chartTheme.crosshairColor,
            labelBackgroundColor: chartTheme.id === 'professional_light' ? '#7A5300' : '#0D0D0D',
          },
          horzLine: {
            color: chartTheme.crosshairColor,
            labelBackgroundColor: chartTheme.id === 'professional_light' ? '#7A5300' : '#0D0D0D',
          },
        },
        handleScroll: {
          mouseWheel: mouseWheelZoom && zoomAnchor === 'cursor',
          pressedMouseMove: chartPanningEnabled,
          horzTouchDrag: chartPanningEnabled,
          vertTouchDrag: false,
        },
        handleScale: {
          axisPressedMouseMove: { time: true, price: false },
          mouseWheel: false,
          pinch: pinchZoom,
        },
        rightPriceScale: {
          borderColor: chartTheme.gridLines,
          autoScale: priceAutoScale,
          mode:
            priceScaleMode === 'log'
              ? PriceScaleMode.Logarithmic
              : priceScaleMode === 'percentage'
              ? PriceScaleMode.Percentage
              : PriceScaleMode.Normal,
          invertScale: invertPriceScale,
        },
        timeScale: {
          borderColor: chartTheme.gridLines,
          barSpacing,
          shiftVisibleRangeOnNewBar: autoScrollEnabled,
        },
      });
      if (candleSeries) {
        candleSeries.applyOptions({
          visible: chartDisplayMode !== 'line',
          lastValueVisible: chartDisplayMode !== 'line',
          priceLineVisible: chartDisplayMode !== 'line',
          upColor: chartTheme.bullishCandle,
          downColor: chartTheme.bearishCandle,
          borderUpColor: chartTheme.bullishBorder,
          borderDownColor: chartTheme.bearishBorder,
          wickUpColor: chartTheme.bullishWick,
          wickDownColor: chartTheme.bearishWick,
          priceLineColor: chartTheme.priceLineColor,
        });
      }
      if (priceLineSeries) {
        priceLineSeries.applyOptions({
          visible: chartDisplayMode !== 'candles',
          lastValueVisible: chartDisplayMode === 'line',
          priceLineVisible: chartDisplayMode === 'line',
          color: chartDisplayMode === 'candles_line' ? '#F5D76E' : chartTheme.bullishCandle,
          priceLineColor: chartTheme.priceLineColor,
        });
      }
      scheduleChartRaf(() => renderOverlayRef.current());
    } catch {
      // ignore disposed chart updates
    }
  }, [
    chartOverlayRev,
    chartSettings.showGrid,
    chartTheme,
    chartDisplayMode,
    crosshairNavEnabled,
    mouseWheelZoom,
    zoomAnchor,
    chartPanningEnabled,
    pinchZoom,
    priceAutoScale,
    priceScaleMode,
    invertPriceScale,
    barSpacing,
    autoScrollEnabled,
    scheduleChartRaf,
  ]);

  // Effect 2: Populate chart series (live or replay slice) without resetting user zoom/pan
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (isChartDisposedRef.current || !chart || !candleSeries || displayedCandles.length === 0) return;

    // Ensure strictly ascending unique finite timestamps before calling lightweight-charts setData()
    const byTime = new Map<number, Candle>();
    for (const c of displayedCandles) {
      if (c && Number.isFinite(c.time)) {
        byTime.set(c.time, c);
      }
    }
    const orderedCandles = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
    if (orderedCandles.length === 0) return;
    const lastNormTime = orderedCandles[orderedCandles.length - 1].time;

    candlesRef.current = orderedCandles.slice();

    try {
      const fitKey = `${symbol}:${timeframe}`;
      const savedRange =
        initialFitDoneRef.current === fitKey ? chart.timeScale().getVisibleLogicalRange() : null;

      candleSeries.setData(
        orderedCandles.map((c) => ({
          time: c.time as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
      lastCandleSeriesTimeRef.current = lastNormTime;
      seriesSyncKeyRef.current = fitKey;

      if (priceLineSeriesRef.current) {
        priceLineSeriesRef.current.setData(
          orderedCandles.map((c) => ({
            time: c.time as Time,
            value: c.close,
          }))
        );
        lastPriceLineSeriesTimeRef.current = lastNormTime;
      } else {
        lastPriceLineSeriesTimeRef.current = null;
      }

      if (volSeriesRef.current) {
        const upVolCol = hexColorToRgba(
          indicatorSettings.volumeUpColor || DEFAULT_INDICATOR_COLORS.volumeUpColor,
          0.28,
          'rgba(0, 214, 143, 0.22)'
        );
        const downVolCol = hexColorToRgba(
          indicatorSettings.volumeDownColor || DEFAULT_INDICATOR_COLORS.volumeDownColor,
          0.28,
          'rgba(255, 77, 90, 0.22)'
        );
        volSeriesRef.current.setData(
          orderedCandles.map((c) => ({
            time: c.time as Time,
            value: c.volume,
            color: c.close >= c.open ? upVolCol : downVolCol,
          }))
        );
        lastVolSeriesTimeRef.current = lastNormTime;
      } else {
        lastVolSeriesTimeRef.current = null;
      }
      if (volSmaSeriesRef.current) {
        const volPoints = displayedCandles.map((c) => ({ time: c.time, value: c.volume }));
        volSmaSeriesRef.current.setData(
          calcSMA(volPoints, indicatorSettings.volumeSmaPeriod).map((p) => ({
            time: p.time as Time,
            value: p.value,
          }))
        );
      }

      if (ema8SeriesRef.current) {
        ema8SeriesRef.current.setData(
          calcEMA(displayedCandles, indicatorSettings.ema8Period).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (ema13SeriesRef.current) {
        ema13SeriesRef.current.setData(
          calcEMA(displayedCandles, indicatorSettings.ema13Period).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (ema20SeriesRef.current) {
        ema20SeriesRef.current.setData(
          calcEMA(displayedCandles, indicatorSettings.ema20Period).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (ema50SeriesRef.current) {
        ema50SeriesRef.current.setData(
          calcEMA(displayedCandles, indicatorSettings.ema50Period).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (ema100SeriesRef.current) {
        ema100SeriesRef.current.setData(
          calcEMA(displayedCandles, indicatorSettings.ema100Period).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (ema200SeriesRef.current) {
        ema200SeriesRef.current.setData(
          calcEMA(displayedCandles, indicatorSettings.ema200Period).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (ema500SeriesRef.current) {
        ema500SeriesRef.current.setData(
          calcEMA(displayedCandles, indicatorSettings.ema500Period).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (bbUpperSeriesRef.current && bbMiddleSeriesRef.current && bbLowerSeriesRef.current) {
        const bb = calcBollingerBands(displayedCandles, indicatorSettings.bbPeriod, indicatorSettings.bbStdDev);
        bbUpperSeriesRef.current.setData(bb.map((p) => ({ time: p.time as Time, value: p.upper })));
        bbMiddleSeriesRef.current.setData(bb.map((p) => ({ time: p.time as Time, value: p.middle })));
        bbLowerSeriesRef.current.setData(bb.map((p) => ({ time: p.time as Time, value: p.lower })));
      }
      if (supertrendSeriesRef.current) {
        const st = calcSupertrend(
          displayedCandles,
          indicatorSettings.supertrendPeriod,
          indicatorSettings.supertrendMult,
          {
            bullColor: indicatorSettings.supertrendBullColor || DEFAULT_INDICATOR_COLORS.supertrendBullColor,
            bearColor: indicatorSettings.supertrendBearColor || DEFAULT_INDICATOR_COLORS.supertrendBearColor,
          }
        );
        supertrendSeriesRef.current.setData(
          st.map((p) => ({ time: p.time as Time, value: p.value, color: p.color }))
        );
      }
      if (vwapSeriesRef.current) {
        vwapSeriesRef.current.setData(
          calcVWAP(displayedCandles).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (rsiSeriesRef.current) {
        rsiSeriesRef.current.setData(
          calcRSI(displayedCandles, indicatorSettings.rsiPeriod).map((p) => ({ time: p.time as Time, value: p.value }))
        );
      }
      if (macdHistSeriesRef.current && macdLineSeriesRef.current && macdSigSeriesRef.current) {
        const macdData = calcMACD(
          displayedCandles,
          indicatorSettings.macdFast,
          indicatorSettings.macdSlow,
          indicatorSettings.macdSignal,
          {
            upColor: indicatorSettings.macdHistUpColor || DEFAULT_INDICATOR_COLORS.macdHistUpColor,
            downColor: indicatorSettings.macdHistDownColor || DEFAULT_INDICATOR_COLORS.macdHistDownColor,
          }
        );
        macdHistSeriesRef.current.setData(
          macdData.histogram.map((p) => ({ time: p.time as Time, value: p.value, color: p.color }))
        );
        macdLineSeriesRef.current.setData(macdData.macd.map((p) => ({ time: p.time as Time, value: p.value })));
        macdSigSeriesRef.current.setData(macdData.signal.map((p) => ({ time: p.time as Time, value: p.value })));
      }
      if (atrSeriesRef.current) {
        atrSeriesRef.current.setData(
          calcATR(displayedCandles, indicatorSettings.atrPeriod).map((p) => ({
            time: p.time as Time,
            value: p.value,
          }))
        );
      }

      if (initialFitDoneRef.current !== fitKey) {
        initialFitDoneRef.current = fitKey;
        const total = displayedCandles.length;
        if (total > 85) {
          chart.timeScale().setVisibleLogicalRange({
            from: total - 85,
            to: total + 14,
          });
        } else {
          chart.timeScale().fitContent();
        }
      } else if (savedRange) {
        chart.timeScale().setVisibleLogicalRange(savedRange);
      }

      scheduleChartRaf(() => {
        renderOverlayRef.current();
        updateCountdownPosRef.current();
      });
    } catch {
      // Ignore disposed chart calls during rapid view switches
    }
  }, [chartOverlayRev, displayedCandles, symbol, timeframe, indicators, indicatorSettings, layers.indicators, layers.volume, scheduleChartRaf]);

  useEffect(() => {
    renderOverlay();
  }, [renderOverlay]);

  // Throttle live candle/tick updates for custom indicator worker recalculation
  useEffect(() => {
    if (!liveBarSnapshot || !layers.indicators || publishedCustomIndicators.length === 0) return;
    const now = Date.now();
    const elapsed = now - lastCustomIndRunAtRef.current;
    if (elapsed >= 250) {
      lastCustomIndRunAtRef.current = now;
      setCustomIndLiveRevision((r) => r + 1);
      return;
    }
    const t = window.setTimeout(() => {
      lastCustomIndRunAtRef.current = Date.now();
      setCustomIndLiveRevision((r) => r + 1);
    }, 250 - elapsed);
    return () => window.clearTimeout(t);
  }, [liveBarSnapshot, layers.indicators, publishedCustomIndicators.length]);

  const reportIndicatorDiagnosticOnce = useCallback(
    (ind: PublishedCustomIndicatorRuntime, stage: string, message: string) => {
      const signature = `${ind.key}:${stage}:${message}`;
      if (customIndReportedErrorsRef.current.has(signature)) return;
      customIndReportedErrorsRef.current.add(signature);
      void apiFetch('/api/client-diagnostics/indicator-error', {
        method: 'POST',
        body: JSON.stringify({
          indicatorName: ind.name,
          indicatorKey: ind.key,
          stage,
          message,
          symbol,
          timeframe,
        }),
      }).catch(() => undefined);
    },
    [symbol, timeframe]
  );

  // Effect 2a: Run enabled Custom Indicators (Admin + User Indie v5) safely inside isolated Web Workers
  useEffect(() => {
    const activeCandles = candlesRef.current.length > 0 ? candlesRef.current : displayedCandles;
    if (!layers.indicators || activeCandles.length === 0 || publishedCustomIndicators.length === 0) {
      setCustomIndicatorResults({});
      setCustomIndicatorErrors({});
      return;
    }

    const nonce = ++customIndWorkerNonceRef.current;
    const activeToRun = publishedCustomIndicators.filter((ind) => {
      if (ind.enabled === false) return false;
      const isLocked = ind.lockedForUser || (ind.accessTier === 'LOCK_AH' && !hasPremiumUnlock);
      if (isLocked) return false;
      const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
      return pref.enabled && pref.style.visible !== false;
    });

    if (activeToRun.length === 0) {
      setCustomIndicatorResults({});
      setCustomIndicatorErrors({});
      return;
    }

    const candlesSnapshot = activeCandles.slice(-1200);
    Promise.all(
      activeToRun.map(async (ind) => {
        const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
        try {
          const res = await runCustomIndicatorInWorker({
            compiledJs: ind.compiledJs,
            symbol,
            timeframe,
            candles: candlesSnapshot,
            indicatorParams: pref.params,
            style: pref.style,
            timeoutMs: 750,
          });
          return { ind, res };
        } catch (err) {
          return {
            ind,
            res: {
              ok: false,
              lines: [],
              durationMs: 0,
              error: err instanceof Error ? err.message : 'Custom indicator worker failure.',
            } as CustomIndicatorExecutionResult,
          };
        }
      })
    ).then((items) => {
      if (customIndWorkerNonceRef.current !== nonce) return;
      const nextRes: Record<string, CustomIndicatorExecutionResult> = {};
      const nextErr: Record<string, string> = {};
      for (const item of items) {
        if (item.res.ok) {
          nextRes[item.ind.key] = item.res;
        } else if (item.res.error) {
          nextErr[item.ind.key] = item.res.error;
          reportIndicatorDiagnosticOnce(item.ind, 'RUNTIME', item.res.error);
        }
      }
      setCustomIndicatorResults(nextRes);
      setCustomIndicatorErrors(nextErr);
    });
  }, [
    displayedCandles,
    customIndLiveRevision,
    symbol,
    timeframe,
    publishedCustomIndicators,
    customIndicatorPrefs,
    hasPremiumUnlock,
    layers.indicators,
    reportIndicatorDiagnosticOnce,
  ]);

  // Effect 2b-custom: Render Custom Indicator series & price lines (Overlay + Separate Pane) reliably
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (isChartDisposedRef.current || !chart || !candleSeries) return;

    // Clean previous custom series & price lines safely
    for (const plEntry of customIndPriceLinesRef.current) {
      try {
        plEntry.series.removePriceLine(plEntry.priceLine);
      } catch {
        // ignore already disposed series/priceLine
      }
    }
    customIndPriceLinesRef.current = [];

    for (const entry of customIndSeriesRef.current) {
      try {
        chart.removeSeries(entry.series);
      } catch {
        // ignore already removed series
      }
    }
    customIndSeriesRef.current = [];

    const showInd = layers.indicators;
    const builtInExtraPanes =
      (showInd && indicators.rsi && isBuiltInIndicatorAllowed('rsi') ? 1 : 0) +
      (showInd && indicators.macd && isBuiltInIndicatorAllowed('macd') ? 1 : 0) +
      (showInd && indicators.atr && isBuiltInIndicatorAllowed('atr') ? 1 : 0);

    try {
      while (chart.panes().length > 1 + builtInExtraPanes) {
        chart.removePane(chart.panes().length - 1);
      }
    } catch {
      // ignore pane cleanup errors
    }

    const activeCandles = candlesRef.current.length > 0 ? candlesRef.current : displayedCandles;
    if (!showInd || activeCandles.length === 0) {
      setCustomIndAttachmentStatus({});
      return;
    }

    const toLineStyle = (ls?: string): LineStyle => {
      if (ls === 'dashed') return LineStyle.Dashed;
      if (ls === 'dotted') return LineStyle.Dotted;
      return LineStyle.Solid;
    };

    const nextAttachmentStatus: Record<string, CustomIndicatorAttachmentInfo> = {};

    for (const ind of publishedCustomIndicators) {
      if (ind.enabled === false) continue;
      const isLocked = ind.lockedForUser || (ind.accessTier === 'LOCK_AH' && !hasPremiumUnlock);
      if (isLocked) continue;

      const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
      if (!pref.enabled || pref.style.visible === false) continue;

      const exec = customIndicatorResults[ind.key];
      if (!exec || !exec.ok) continue;

      let targetPaneIdx = 0;
      let targetPane: ReturnType<IChartApi['addPane']> | null = null;
      if (ind.placement === 'PANE') {
        try {
          targetPane = chart.addPane();
          targetPane.setHeight(118);
          targetPaneIdx = chart.panes().length - 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to allocate indicator pane.';
          nextAttachmentStatus[ind.key] = {
            attached: false,
            paneIndex: 0,
            seriesCount: 0,
            pointsCount: 0,
            placement: ind.placement,
            error: msg,
          };
          reportIndicatorDiagnosticOnce(ind, 'CHART_PANE', msg);
          continue;
        }
      }

      let attachedSeriesCount = 0;
      let attachedPointsCount = 0;
      let firstPaneSeries: ISeriesApi<'Line' | 'Histogram'> | null = null;
      let attachError: string | undefined;

      exec.lines.forEach((line, idx) => {
        const rawSorted = (line.data || [])
          .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value))
          .sort((a, b) => a.time - b.time);

        const pts: typeof rawSorted = [];
        for (const pt of rawSorted) {
          if (pts.length === 0 || pts[pts.length - 1].time !== pt.time) {
            pts.push(pt);
          } else {
            pts[pts.length - 1] = pt;
          }
        }
        if (pts.length === 0) return;

        const baseHex =
          line.color ||
          (idx === 0 ? pref.style.color : pref.style.secondaryColor) ||
          '#D4AF37';
        const col = colorWithOpacity(baseHex, line.opacity ?? pref.style.opacity ?? 1);
        const title =
          pref.style.showLabels !== false
            ? line.title || pref.style.labelText || ind.name
            : '';

        try {
          if (line.seriesType === 'histogram') {
            const hist = targetPane
              ? targetPane.addSeries(HistogramSeries, {
                  color: col,
                  title,
                  priceLineVisible: false,
                })
              : chart.addSeries(HistogramSeries, {
                  color: col,
                  title,
                  priceLineVisible: false,
                });
            hist.setData(
              pts.map((p) => ({
                time: p.time as Time,
                value: p.value,
                color: p.color
                  ? colorWithOpacity(p.color, line.opacity ?? pref.style.opacity ?? 1)
                  : col,
              }))
            );
            customIndSeriesRef.current.push({ key: ind.key, series: hist, paneIndex: targetPaneIdx });
            if (!firstPaneSeries) firstPaneSeries = hist;
            attachedSeriesCount += 1;
            attachedPointsCount += pts.length;
          } else {
            const ls = targetPane
              ? targetPane.addSeries(LineSeries, {
                  color: col,
                  lineWidth: (line.lineWidth || pref.style.lineThickness || 2) as 1 | 2 | 3,
                  lineStyle: toLineStyle(line.lineStyle || pref.style.lineStyle),
                  title,
                  priceLineVisible: false,
                })
              : chart.addSeries(LineSeries, {
                  color: col,
                  lineWidth: (line.lineWidth || pref.style.lineThickness || 2) as 1 | 2 | 3,
                  lineStyle: toLineStyle(line.lineStyle || pref.style.lineStyle),
                  title,
                  priceLineVisible: false,
                });
            ls.setData(pts.map((p) => ({ time: p.time as Time, value: p.value })));
            customIndSeriesRef.current.push({ key: ind.key, series: ls, paneIndex: targetPaneIdx });
            if (!firstPaneSeries) firstPaneSeries = ls;
            attachedSeriesCount += 1;
            attachedPointsCount += pts.length;
          }
        } catch (err) {
          attachError = err instanceof Error ? err.message : 'Failed attaching custom series.';
          reportIndicatorDiagnosticOnce(ind, 'CHART_SERIES', attachError);
        }
      });

      const priceLineHost: ISeriesApi<'Candlestick' | 'Line' | 'Histogram'> | null =
        ind.placement === 'PANE' ? firstPaneSeries : candleSeries;

      if (priceLineHost && exec.priceLines && exec.priceLines.length > 0) {
        exec.priceLines.slice(0, 16).forEach((pl) => {
          if (!Number.isFinite(pl.price)) return;
          try {
            const created = priceLineHost.createPriceLine({
              price: pl.price,
              color: colorWithOpacity(pl.color || pref.style.color || '#D4AF37', pref.style.opacity ?? 1),
              lineWidth: 1,
              lineStyle: toLineStyle(pl.lineStyle || 'dashed'),
              axisLabelVisible: pref.style.showLabels !== false,
              title: pref.style.showLabels !== false ? pl.title || '' : '',
            });
            customIndPriceLinesRef.current.push({ series: priceLineHost, priceLine: created });
          } catch {
            // ignore non-critical price line failure
          }
        });
      }

      const hasCanvasShapes = Boolean(
        (exec.bands && exec.bands.length > 0) ||
          (exec.labels && exec.labels.length > 0) ||
          (exec.markers && exec.markers.length > 0) ||
          (exec.drawings && exec.drawings.length > 0)
      );

      nextAttachmentStatus[ind.key] = {
        attached: attachedSeriesCount > 0 || hasCanvasShapes,
        paneIndex: targetPaneIdx,
        seriesCount: attachedSeriesCount,
        pointsCount: attachedPointsCount,
        placement: ind.placement,
        error: attachError,
      };
    }

    setCustomIndAttachmentStatus(nextAttachmentStatus);
    // Always repaint canvas overlay so custom SMC/ICT bands, drawings, markers & labels appear immediately
    scheduleChartRaf(() => renderOverlayRef.current());
  }, [
    chartOverlayRev,
    customIndicatorResults,
    publishedCustomIndicators,
    customIndicatorPrefs,
    hasPremiumUnlock,
    layers.indicators,
    indicators.rsi,
    indicators.macd,
    indicators.atr,
    isBuiltInIndicatorAllowed,
    displayedCandles.length,
    reportIndicatorDiagnosticOnce,
  ]);

  // Effect 2b: Real-time OANDA WebSocket bar updates (`market:candle`, sub-second TradingView speed)
  useEffect(() => {
    if (replayActive || !latestLiveCandle || latestLiveCandle.symbol !== symbol || latestLiveCandle.timeframe !== timeframe) {
      return;
    }
    const series = candleSeriesRef.current;
    const list = candlesRef.current;
    const syncKey = `${symbol}:${timeframe}`;
    const lastSeriesTime = lastCandleSeriesTimeRef.current;
    if (isChartDisposedRef.current || !chartRef.current || !series || list.length === 0 || seriesSyncKeyRef.current !== syncKey || lastSeriesTime === null) return;

    const bar = latestLiveCandle.candle;
    if (!bar || !Number.isFinite(bar.time)) return;
    const last = list[list.length - 1];
    if (bar.time < last.time || bar.time < lastSeriesTime) return;

    if (bar.time === last.time) {
      list[list.length - 1] = bar;
    } else {
      list.push(bar);
      if (list.length > 650) list.shift();
    }

    try {
      series.update({
        time: bar.time as Time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
      });
      lastCandleSeriesTimeRef.current = bar.time;

      if (priceLineSeriesRef.current && (lastPriceLineSeriesTimeRef.current === null || bar.time >= lastPriceLineSeriesTimeRef.current)) {
        priceLineSeriesRef.current.update({
          time: bar.time as Time,
          value: bar.close,
        });
        lastPriceLineSeriesTimeRef.current = bar.time;
      }
      if (volSeriesRef.current && (lastVolSeriesTimeRef.current === null || bar.time >= lastVolSeriesTimeRef.current)) {
        volSeriesRef.current.update({
          time: bar.time as Time,
          value: bar.volume,
          color: bar.close >= bar.open ? 'rgba(0, 214, 143, 0.22)' : 'rgba(255, 77, 90, 0.22)',
        });
        lastVolSeriesTimeRef.current = bar.time;
      }
    } catch {
      return;
    }

    setLiveBarSnapshot(bar);
    setFeedStatus('LIVE');
    setLastUpdated(new Date(latestLiveCandle.serverTimeMs || Date.now()).toISOString());
    scheduleChartRaf(() => {
      renderOverlayRef.current();
      updateCountdownPosRef.current();
    });
  }, [replayActive, latestLiveCandle, symbol, timeframe, scheduleChartRaf]);

  // Effect 3: Real-time live tick candle streaming (paused in Replay mode)
  useEffect(() => {
    if (replayActive || !latestTick || latestTick.symbol !== symbol) return;
    const series = candleSeriesRef.current;
    const list = candlesRef.current;
    const syncKey = `${symbol}:${timeframe}`;
    const lastSeriesTime = lastCandleSeriesTimeRef.current;
    if (isChartDisposedRef.current || !chartRef.current || !series || list.length === 0 || seriesSyncKeyRef.current !== syncKey || lastSeriesTime === null) return;

    const parsedSec = Math.floor(Date.parse(latestTick.timestamp || '') / 1000);
    const safeTickSec = Number.isFinite(parsedSec) ? parsedSec : Math.floor(getSynchronizedNowMs() / 1000);
    const last = list[list.length - 1];
    const price = latestTick.price;
    const tickVol = Number.isFinite(latestTick.volume) ? Number(latestTick.volume) : 0;

    if (!Number.isFinite(last.time) || safeTickSec < last.time || safeTickSec < lastSeriesTime) return;

    const barTiming = getCandleTiming(timeframe, last.time, safeTickSec * 1000, chartSettings.clockFormat12h);
    let activeBar: Candle;
    try {
      if (!barTiming.isHistoricalBar && safeTickSec < barTiming.closeSec) {
        const targetTime = Math.max(last.time, lastSeriesTime);
        activeBar = {
          ...last,
          time: targetTime,
          high: Math.max(last.high, price),
          low: Math.min(last.low, price),
          close: price,
          volume: last.volume + tickVol,
        };
        list[list.length - 1] = activeBar;
        series.update({
          time: activeBar.time as Time,
          open: activeBar.open,
          high: activeBar.high,
          low: activeBar.low,
          close: activeBar.close,
        });
        lastCandleSeriesTimeRef.current = activeBar.time;
        if (priceLineSeriesRef.current && (lastPriceLineSeriesTimeRef.current === null || activeBar.time >= lastPriceLineSeriesTimeRef.current)) {
          priceLineSeriesRef.current.update({
            time: activeBar.time as Time,
            value: activeBar.close,
          });
          lastPriceLineSeriesTimeRef.current = activeBar.time;
        }
        if (volSeriesRef.current && tickVol > 0 && (lastVolSeriesTimeRef.current === null || activeBar.time >= lastVolSeriesTimeRef.current)) {
          volSeriesRef.current.update({
            time: activeBar.time as Time,
            value: activeBar.volume,
            color: activeBar.close >= activeBar.open ? 'rgba(0, 214, 143, 0.22)' : 'rgba(255, 77, 90, 0.22)',
          });
          lastVolSeriesTimeRef.current = activeBar.time;
        }
      } else {
        const nextOpenTime = Math.max(last.time + 1, lastSeriesTime + 1, barTiming.openSec);
        activeBar = {
          time: nextOpenTime,
          open: last.close,
          high: Math.max(last.close, price),
          low: Math.min(last.close, price),
          close: price,
          volume: tickVol,
        };
        list.push(activeBar);
        if (list.length > 650) list.shift();
        series.update({
          time: activeBar.time as Time,
          open: activeBar.open,
          high: activeBar.high,
          low: activeBar.low,
          close: activeBar.close,
        });
        lastCandleSeriesTimeRef.current = activeBar.time;
        if (priceLineSeriesRef.current && (lastPriceLineSeriesTimeRef.current === null || activeBar.time >= lastPriceLineSeriesTimeRef.current)) {
          priceLineSeriesRef.current.update({
            time: activeBar.time as Time,
            value: activeBar.close,
          });
          lastPriceLineSeriesTimeRef.current = activeBar.time;
        }
        if (volSeriesRef.current && (lastVolSeriesTimeRef.current === null || activeBar.time >= lastVolSeriesTimeRef.current)) {
          volSeriesRef.current.update({
            time: activeBar.time as Time,
            value: activeBar.volume,
            color: activeBar.close >= activeBar.open ? 'rgba(0, 214, 143, 0.22)' : 'rgba(255, 77, 90, 0.22)',
          });
          lastVolSeriesTimeRef.current = activeBar.time;
        }
      }
    } catch {
      return;
    }

    setLiveBarSnapshot(activeBar);
    setQuote((prev) =>
      prev
        ? {
            ...prev,
            price,
            bid: latestTick.bid,
            ask: latestTick.ask,
            change24hPct: latestTick.change24hPct || prev.change24hPct,
            timestamp: latestTick.timestamp,
            source: latestTick.source,
            connectionStatus: 'CONNECTED',
            marketStatus: latestTick.marketStatus || prev.marketStatus,
            latencyMs: latestTick.latencyMs ?? prev.latencyMs,
          }
        : prev
    );
    setDataSource(latestTick.source);
    if (latestTick.marketStatus) setFeedStatus(latestTick.marketStatus);
    if (latestTick.latencyMs !== undefined) setLatencyMs(latestTick.latencyMs);
    setLastUpdated(latestTick.timestamp);
    scheduleChartRaf(() => {
      renderOverlayRef.current();
      updateCountdownPosRef.current();
    });
  }, [replayActive, latestTick, symbol, timeframe, chartSettings.clockFormat12h, scheduleChartRaf]);

  const handleZoomByFactor = useCallback(
    (factor: number, cursorClientX?: number) => {
      const chart = chartRef.current;
      if (!chart) return;
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range) return;
      const span = Math.max(2, range.to - range.from);
      const maxSpan = Math.max(320, candlesRef.current.length + 40);
      const newSpan = Math.max(8, Math.min(maxSpan, span * factor));

      if (zoomAnchor === 'latest') {
        const rightAnchor = range.to;
        chart.timeScale().setVisibleLogicalRange({
          from: rightAnchor - newSpan,
          to: rightAnchor,
        });
        return;
      }

      if (zoomAnchor === 'cursor' && cursorClientX !== undefined && chartContainerRef.current) {
        const rect = chartContainerRef.current.getBoundingClientRect();
        const plotW = Math.max(100, rect.width - 76);
        const ratio = Math.max(0, Math.min(1, (cursorClientX - rect.left) / plotW));
        const anchorLogical = range.from + span * ratio;
        chart.timeScale().setVisibleLogicalRange({
          from: anchorLogical - newSpan * ratio,
          to: anchorLogical + newSpan * (1 - ratio),
        });
        return;
      }

      const center = (range.from + range.to) / 2;
      chart.timeScale().setVisibleLogicalRange({
        from: center - newSpan / 2,
        to: center + newSpan / 2,
      });
    },
    [zoomAnchor]
  );

  const getEffectivePriceRange = useCallback((): { from: number; to: number } | null => {
    const chart = chartRef.current;
    if (!chart) return null;
    const ps = chart.priceScale('right');
    const vr = ps.getVisibleRange();
    if (vr && Number.isFinite(vr.from) && Number.isFinite(vr.to) && vr.to > vr.from) {
      return vr;
    }
    const lr = chart.timeScale().getVisibleLogicalRange();
    const list = candlesRef.current;
    if (list.length === 0) return null;
    const startIdx = Math.max(0, Math.floor(lr?.from ?? Math.max(0, list.length - 80)));
    const endIdx = Math.min(list.length - 1, Math.ceil(lr?.to ?? list.length - 1));
    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = startIdx; i <= endIdx; i++) {
      if (list[i].low < minP) minP = list[i].low;
      if (list[i].high > maxP) maxP = list[i].high;
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) return null;
    const pad = (maxP - minP) * 0.1;
    return { from: minP - pad, to: maxP + pad };
  }, []);

  const handleHorizontalPan = useCallback((direction: 'left' | 'right') => {
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const span = Math.max(10, range.to - range.from);
    const shift = span * 0.25 * (direction === 'left' ? -1 : 1);
    chart.timeScale().setVisibleLogicalRange({
      from: range.from + shift,
      to: range.to + shift,
    });
  }, []);

  const handleVerticalPan = useCallback(
    (direction: 'up' | 'down') => {
      const chart = chartRef.current;
      if (!chart) return;
      const vr = getEffectivePriceRange();
      if (!vr) return;
      const span = vr.to - vr.from;
      const delta = span * 0.14 * (direction === 'up' ? 1 : -1);
      setPriceAutoScale(false);
      const ps = chart.priceScale('right');
      ps.setAutoScale(false);
      ps.setVisibleRange({ from: vr.from + delta, to: vr.to + delta });
    },
    [getEffectivePriceRange]
  );

  const handlePriceScaleZoom = useCallback(
    (factor: number, anchorClientY?: number) => {
      const chart = chartRef.current;
      const series = candleSeriesRef.current;
      if (!chart) return;
      try {
        const vr = getEffectivePriceRange();
        if (!vr) return;

        // Compute natural visible candle span so manual zoom stays inside reasonable min/max limits
        const list = candlesRef.current;
        let baseSpan = vr.to - vr.from;
        if (list.length > 0) {
          const lr = chart.timeScale().getVisibleLogicalRange();
          const sIdx = Math.max(0, Math.floor(lr?.from ?? Math.max(0, list.length - 80)));
          const eIdx = Math.min(list.length - 1, Math.ceil(lr?.to ?? list.length - 1));
          let lo = Infinity;
          let hi = -Infinity;
          for (let i = sIdx; i <= eIdx; i++) {
            if (list[i].low < lo) lo = list[i].low;
            if (list[i].high > hi) hi = list[i].high;
          }
          if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
            baseSpan = hi - lo;
          }
        }
        const minSpan = Math.max(1e-6, baseSpan * 0.15);
        const maxSpan = Math.max(minSpan * 2, baseSpan * 8);

        let anchorPrice = (vr.from + vr.to) / 2;
        let anchorRatio = 0.5;
        if (anchorClientY !== undefined && chartContainerRef.current && series) {
          const rect = chartContainerRef.current.getBoundingClientRect();
          const y = anchorClientY - rect.top;
          const p = series.coordinateToPrice(y);
          if (p !== null && Number.isFinite(p) && vr.to > vr.from) {
            anchorPrice = p;
            anchorRatio = Math.max(0.05, Math.min(0.95, (p - vr.from) / (vr.to - vr.from)));
          }
        }
        const span = Math.max(1e-6, vr.to - vr.from);
        const safeFactor = Math.max(0.75, Math.min(1.33, factor));
        const nextSpan = Math.max(minSpan, Math.min(maxSpan, span * safeFactor));
        const nextFrom = anchorPrice - nextSpan * anchorRatio;
        const nextTo = anchorPrice + nextSpan * (1 - anchorRatio);
        setPriceAutoScale(false);
        const ps = chart.priceScale('right');
        ps.setAutoScale(false);
        ps.setVisibleRange({ from: nextFrom, to: nextTo });
      } catch {
        // Ignore if chart disposed
      }
    },
    [getEffectivePriceRange]
  );

  const handleHistoricalNavigation = useCallback(() => {
    const chart = chartRef.current;
    const list = candlesRef.current;
    if (!chart || list.length === 0) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    const span = range ? Math.max(30, range.to - range.from) : 85;
    const currentFrom = range ? range.from : Math.max(0, list.length - span);
    if (currentFrom <= 5) {
      chart.timeScale().setVisibleLogicalRange({ from: 0, to: Math.min(list.length, span) });
    } else {
      const nextFrom = Math.max(0, currentFrom - span * 0.85);
      chart.timeScale().setVisibleLogicalRange({ from: nextFrom, to: nextFrom + span });
    }
  }, []);

  const handleGoToRealTime = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.timeScale().scrollToRealTime();
  }, []);

  const handleResetView = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    setBarSpacing(8);
    setPriceAutoScale(true);
    setPriceScaleMode('normal');
    setInvertPriceScale(false);
    chart.priceScale('right').setAutoScale(true);
    chart.timeScale().applyOptions({ barSpacing: 8 });
    const total = candlesRef.current.length;
    if (total > 85) {
      chart.timeScale().setVisibleLogicalRange({
        from: total - 85,
        to: total + 14,
      });
    } else {
      chart.timeScale().fitContent();
    }
  }, []);

  const handleViewportWheelCapture = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (!mouseWheelZoom) return;
      const container = chartContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      // Smooth, damped zoom increment (2–6% per wheel tick instead of aggressive 15% jumps)
      const mag = Math.min(Math.abs(e.deltaY) / 1600, 0.06);
      const smoothFactor = e.deltaY > 0 ? 1 + Math.max(0.02, mag) : 1 / (1 + Math.max(0.02, mag));

      // Wheel over right price scale -> controlled vertical price scale zoom anchored at hovered price
      if (x >= rect.width - 78 && y < rect.height - 28) {
        e.preventDefault();
        e.stopPropagation();
        handlePriceScaleZoom(smoothFactor, e.clientY);
        return;
      }

      // Wheel over bottom time axis -> horizontal time scale zoom
      if (y >= rect.height - 28) {
        e.preventDefault();
        e.stopPropagation();
        handleZoomByFactor(smoothFactor, e.clientX);
        return;
      }

      // Wheel on main plot area -> horizontal time scale zoom ONLY (never unexpectedly scales price!)
      e.preventDefault();
      e.stopPropagation();
      handleZoomByFactor(smoothFactor, e.clientX);
    },
    [mouseWheelZoom, handlePriceScaleZoom, handleZoomByFactor]
  );

  const handleScreenshot = (format: 'png' | 'jpeg' = 'png') => {
    const chart = chartRef.current;
    const overlay = canvasRef.current;
    if (!chart) return;
    try {
      const baseCanvas = chart.takeScreenshot();
      const out = document.createElement('canvas');
      out.width = baseCanvas.width;
      out.height = baseCanvas.height;
      const ctx = out.getContext('2d');
      if (!ctx) return;
      if (format === 'jpeg') {
        ctx.fillStyle = chartTheme.chartBg;
        ctx.fillRect(0, 0, out.width, out.height);
      }
      ctx.drawImage(baseCanvas, 0, 0);
      if (overlay && overlay.width > 0 && overlay.height > 0) {
        ctx.drawImage(overlay, 0, 0, out.width, out.height);
      }
      // Subtle top-left pair caption
      ctx.fillStyle = 'rgba(245, 215, 110, 0.85)';
      ctx.font = '600 12px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`AH TRADING · ${symbol} (${timeframe})`, 14, 22);

      // Required bottom-center clean soft-grey watermark ONLY on downloaded screenshot
      ctx.save();
      ctx.fillStyle = 'rgba(180, 180, 180, 0.48)';
      ctx.font = '500 12px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('ahsan hayat', out.width / 2, out.height - 14);
      ctx.restore();

      const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      const ext = format === 'jpeg' ? 'jpg' : 'png';
      const link = document.createElement('a');
      link.download = `AH-TRADING-${symbol}-${timeframe}-${Date.now()}.${ext}`;
      link.href = out.toDataURL(mime, 0.94);
      link.click();
    } catch {
      // Ignore screenshot canvas failure
    }
  };

  // Drag-move, Ctrl+Drag Clone, Alt+Drag Price-Lock, Shift+Drag Marquee & 4-corner Resizing in Cursor Mode
  const handleViewportMouseDownCapture = (
    e: React.MouseEvent<HTMLDivElement> | React.PointerEvent<HTMLDivElement>,
    options?: { isTouch?: boolean }
  ): boolean => {
    if (!isCursorDrawTool(drawTool)) return false;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button, input, textarea, select, [role="slider"]')) {
      return false;
    }
    const canvas = canvasRef.current;
    const series = candleSeriesRef.current;
    if (!canvas || !series) return false;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = hitTestDrawings({
      x,
      y,
      drawings: combinedDrawings,
      selectedDrawingId,
      selectedDrawingIds,
      layers,
      hideAllDrawings,
      canvasWidth: rect.width,
      coordForTime,
      series,
      candles: candlesRef.current,
      isTouch: Boolean(options?.isTouch),
    });
    if (!hit) {
      if (e.button === 0 && e.shiftKey && !options?.isTouch) {
        e.stopPropagation();
        e.preventDefault();
        marqueeStartRef.current = { x, y, additive: e.ctrlKey || e.metaKey };
        setMarqueeBox({ x1: x, y1: y, x2: x, y2: y });
        setChartNavigationEnabled(false);
        return true;
      }
      if (!e.ctrlKey && !e.metaKey) {
        if (selectedDrawingId) setSelectedDrawingId(null);
        if (selectedDrawingIds.length > 0) setSelectedDrawingIds([]);
      }
      return false;
    }

    const ptHit = canvasEventToPoint(e.clientX, e.clientY, false);
    const target = combinedDrawings.find((d) => d.id === hit.id);
    if (!ptHit || !target) return false;

    e.stopPropagation();
    e.preventDefault();
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      setSelectedDrawingIds((prev) => {
        const base = prev.length > 0 ? prev : selectedDrawingId ? [selectedDrawingId] : [];
        const exists = base.includes(hit.id);
        const next = exists ? base.filter((id) => id !== hit.id) : [...base, hit.id];
        setSelectedDrawingId(next[next.length - 1] ?? null);
        return next;
      });
    } else {
      setSelectedDrawingId(hit.id);
      setSelectedDrawingIds([hit.id]);
    }
    if (target.locked) return true;

    dragStateRef.current = {
      id: hit.id,
      isAi: Boolean(target.isAiGenerated),
      mode: hit.mode,
      pointIndex: hit.pointIndex,
      corner: hit.corner,
      startPt: ptHit.pt,
      startScreenX: x,
      startScreenY: y,
      origPoints: target.points.map((p) => ({ ...p })),
      origStartTime:
        typeof target.startTime === 'number' && Number.isFinite(target.startTime)
          ? target.startTime
          : target.points[0]?.time,
      origEndTime:
        typeof target.endTime === 'number' && Number.isFinite(target.endTime)
          ? target.endTime
          : target.points[2]?.time ?? target.points[target.points.length - 1]?.time,
      origTp1: target.tp1,
      origTp2: target.tp2,
      origTp3: target.tp3,
      preDragManualSnapshot: target.isAiGenerated
        ? undefined
        : manualDrawings.map((d) => ({ ...d, points: d.points.map((p) => ({ ...p })) })),
      ctrlClonePending: Boolean(!options?.isTouch && (e.ctrlKey || e.metaKey)),
      ctrlCloned: false,
    };
    setIsDraggingDrawing(true);
    setChartNavigationEnabled(false);
    return true;
  };

  const handleViewportMouseMoveCapture = (
    e: React.MouseEvent<HTMLDivElement> | React.PointerEvent<HTMLDivElement>
  ) => {
    if (!isCursorDrawTool(drawTool)) return;
    if (marqueeStartRef.current) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      e.stopPropagation();
      e.preventDefault();
      setMarqueeBox({
        x1: marqueeStartRef.current.x,
        y1: marqueeStartRef.current.y,
        x2: mx,
        y2: my,
      });
      return;
    }

    const drag = dragStateRef.current;
    if (drag) {
      const canvas = canvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      const curX = rect ? e.clientX - rect.left : drag.startScreenX;
      const curY = rect ? e.clientY - rect.top : drag.startScreenY;

      // Ctrl + Drag clones the drawing on drag start once mouse moves >= 5px
      if (drag.ctrlClonePending && !drag.ctrlCloned && Math.hypot(curX - drag.startScreenX, curY - drag.startScreenY) >= 5) {
        const src = combinedDrawings.find((d) => d.id === drag.id);
        if (src) {
          const cloneObj = cloneSingleDrawingObject(src, 0, 0);
          drag.preDragManualSnapshot = manualDrawings.map((d) => ({
            ...d,
            points: d.points.map((p) => ({ ...p })),
          }));
          drag.id = cloneObj.id;
          drag.isAi = false;
          drag.ctrlCloned = true;
          drag.ctrlClonePending = false;
          setManualDrawings((prev) => [...prev, cloneObj]);
          setSelectedDrawingId(cloneObj.id);
          setSelectedDrawingIds([cloneObj.id]);
        }
      }

      // Prevent magnet jump/distortion when translating an entire drawing (mousedown captures with magnet off)
      const ptHit = canvasEventToPoint(e.clientX, e.clientY, drag.mode === 'move' ? false : magnetMode);
      if (!ptHit) return;
      e.stopPropagation();
      e.preventDefault();
      const altLockPrice = e.altKey;

      const applyTransform = (d: ChartDrawing): ChartDrawing => {
        if (d.id !== drag.id) return d;
        const isRR =
          d.type === 'long_pos' ||
          d.type === 'short_pos' ||
          d.type === 'rr_tool' ||
          d.type === 'entry_sl_tp';

        if (drag.mode === 'rect_corner' && drag.corner && drag.origPoints.length === 2) {
          const tMin = Math.min(drag.origPoints[0].time, drag.origPoints[1].time);
          const tMax = Math.max(drag.origPoints[0].time, drag.origPoints[1].time);
          const pMin = Math.min(drag.origPoints[0].price, drag.origPoints[1].price);
          const pMax = Math.max(drag.origPoints[0].price, drag.origPoints[1].price);
          let nt1 = tMin;
          let nt2 = tMax;
          let np1 = pMax;
          let np2 = pMin;
          if (drag.corner === 'tl') {
            nt1 = ptHit.pt.time;
            np1 = altLockPrice ? pMax : ptHit.pt.price;
          } else if (drag.corner === 'tr') {
            nt2 = ptHit.pt.time;
            np1 = altLockPrice ? pMax : ptHit.pt.price;
          } else if (drag.corner === 'bl') {
            nt1 = ptHit.pt.time;
            np2 = altLockPrice ? pMin : ptHit.pt.price;
          } else if (drag.corner === 'br') {
            nt2 = ptHit.pt.time;
            np2 = altLockPrice ? pMin : ptHit.pt.price;
          }
          const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
          return normalizeChartDrawing(
            {
              ...d,
              extendRight: drag.corner === 'tr' || drag.corner === 'br' ? false : d.extendRight,
              points: [
                { time: nt1, price: Number(np1.toFixed(decimals)) },
                { time: nt2, price: Number(np2.toFixed(decimals)) },
              ],
              startTime: nt1,
              endTime: nt2,
              startPrice: Number(np1.toFixed(decimals)),
              endPrice: Number(np2.toFixed(decimals)),
            },
            { symbol, timeframe, stepSec }
          );
        }

        if (drag.mode === 'rr_width' && isRR && drag.origPoints.length >= 2) {
          const list = candlesRef.current;
          const stepSec = getNominalCandleStepSec(list, timeframe);
          const baseEntry = drag.origPoints[0];
          const clampedEndT = Math.max(baseEntry.time + stepSec, ptHit.pt.time);
          const baseTpPrice =
            drag.origPoints[2]?.price ??
            (d.side === 'SHORT' || d.type === 'short_pos'
              ? baseEntry.price - Math.abs(baseEntry.price - drag.origPoints[1].price) * 2
              : baseEntry.price + Math.abs(baseEntry.price - drag.origPoints[1].price) * 2);
          return normalizeChartDrawing(
            {
              ...d,
              points: [baseEntry, drag.origPoints[1], { time: clampedEndT, price: baseTpPrice }],
              startTime: baseEntry.time,
              endTime: clampedEndT,
              startPrice: baseEntry.price,
              endPrice: baseTpPrice,
            },
            { symbol, timeframe, stepSec }
          );
        }

        if (drag.mode === 'point' && drag.pointIndex !== undefined) {
          const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
          if (d.type === 'tp_tool' && drag.origPoints.length >= 2) {
            const p0 = { ...drag.origPoints[0] };
            const p1 = { ...drag.origPoints[1] };
            if (drag.pointIndex === 0) {
              return normalizeChartDrawing(
                { ...d, points: [ptHit.pt, p1], startTime: ptHit.pt.time, endTime: p1.time, startPrice: ptHit.pt.price, endPrice: p1.price },
                { symbol, timeframe, stepSec }
              );
            }
            const nextTp3 = Number(ptHit.pt.price.toFixed(decimals));
            const entryP = p0.price;
            const totalD = Math.abs(nextTp3 - entryP);
            const dir = nextTp3 >= entryP ? 1 : -1;
            const endT = Math.max(p0.time + stepSec * 2, ptHit.pt.time);
            return normalizeChartDrawing(
              {
                ...d,
                side: dir > 0 ? 'LONG' : 'SHORT',
                tp1: Number((entryP + dir * totalD * 0.4).toFixed(decimals)),
                tp2: Number((entryP + dir * totalD * 0.7).toFixed(decimals)),
                tp3: nextTp3,
                points: [p0, { time: endT, price: nextTp3 }],
                startTime: p0.time,
                endTime: endT,
                startPrice: p0.price,
                endPrice: nextTp3,
              },
              { symbol, timeframe, stepSec }
            );
          }
          if (isRR && drag.origPoints.length >= 2) {
            const p0 = { ...drag.origPoints[0] };
            const p1 = { ...drag.origPoints[1] };
            const origStartT =
              typeof drag.origStartTime === 'number' && Number.isFinite(drag.origStartTime)
                ? drag.origStartTime
                : p0.time;
            const origEndT =
              typeof drag.origEndTime === 'number' && Number.isFinite(drag.origEndTime)
                ? drag.origEndTime
                : drag.origPoints[2]?.time;
            const p2 = drag.origPoints[2]
              ? { ...drag.origPoints[2] }
              : {
                  time: typeof origEndT === 'number' && origEndT > origStartT ? origEndT : origStartT + stepSec * 14,
                  price: drag.origTp3 ?? d.tp3 ?? p0.price,
                };
            if (drag.pointIndex === 0) {
              // Strictly compute width from immutable drag-start timestamps — NEVER from live mutated d.endTime!
              const fixedSpanT = Math.max(stepSec, (typeof origEndT === 'number' && origEndT > origStartT ? origEndT : p2.time) - origStartT);
              const nextEndT = ptHit.pt.time + fixedSpanT;
              return normalizeChartDrawing(
                {
                  ...d,
                  points: [ptHit.pt, { time: ptHit.pt.time, price: p1.price }, { time: nextEndT, price: p2.price }],
                  startTime: ptHit.pt.time,
                  endTime: nextEndT,
                  startPrice: ptHit.pt.price,
                  endPrice: p2.price,
                },
                { symbol, timeframe, stepSec }
              );
            }
            if (drag.pointIndex === 1) {
              return normalizeChartDrawing(
                {
                  ...d,
                  points: [p0, { time: p0.time, price: ptHit.pt.price }, p2],
                  startTime: p0.time,
                  endTime: p2.time,
                },
                { symbol, timeframe, stepSec }
              );
            }
            if (drag.pointIndex === 2) {
              const clampedEndT = Math.max(p0.time + stepSec, ptHit.pt.time);
              const nextTp3 = Number(ptHit.pt.price.toFixed(decimals));
              const sign = (d.side === 'SHORT' || d.type === 'short_pos') ? -1 : 1;
              const rew = Math.abs(nextTp3 - p0.price);
              return normalizeChartDrawing(
                {
                  ...d,
                  points: [p0, p1, { time: clampedEndT, price: nextTp3 }],
                  startTime: p0.time,
                  endTime: clampedEndT,
                  startPrice: p0.price,
                  endPrice: nextTp3,
                  tp1: Number((p0.price + sign * rew * 0.4).toFixed(decimals)),
                  tp2: Number((p0.price + sign * rew * 0.7).toFixed(decimals)),
                  tp3: nextTp3,
                },
                { symbol, timeframe, stepSec }
              );
            }
          }
          let targetPt = ptHit.pt;
          if (e.shiftKey && drag.origPoints.length >= 2) {
            const anchorIdx = drag.pointIndex === 0 ? 1 : drag.pointIndex - 1;
            const shifted = canvasEventToPoint(e.clientX, e.clientY, false, drag.origPoints[anchorIdx]);
            if (shifted) targetPt = shifted.pt;
          } else if (altLockPrice) {
            targetPt = { time: ptHit.pt.time, price: drag.origPoints[drag.pointIndex].price };
          }
          const nextPts = drag.origPoints.map((p, idx) =>
            idx === drag.pointIndex ? targetPt : p
          );
          return normalizeChartDrawing(
            { ...d, points: nextPts, startTime: undefined, endTime: undefined, startPrice: undefined, endPrice: undefined },
            { symbol, timeframe, stepSec }
          );
        }

        const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
        const dt = ptHit.pt.time - drag.startPt.time;
        const dp = altLockPrice ? 0 : ptHit.pt.price - drag.startPt.price;
        const nextPts = drag.origPoints.map((p) => ({
          time: Math.round(p.time + dt),
          price: Number((p.price + dp).toFixed(decimals)),
        }));
        return normalizeChartDrawing(
          {
            ...d,
            points: nextPts,
            startTime: undefined,
            endTime: undefined,
            startPrice: undefined,
            endPrice: undefined,
            ...(drag.origTp1 !== undefined ? { tp1: Number((drag.origTp1 + dp).toFixed(decimals)) } : {}),
            ...(drag.origTp2 !== undefined ? { tp2: Number((drag.origTp2 + dp).toFixed(decimals)) } : {}),
            ...(drag.origTp3 !== undefined ? { tp3: Number((drag.origTp3 + dp).toFixed(decimals)) } : {}),
          },
          { symbol, timeframe, stepSec }
        );
      };

      if (drag.isAi) {
        if (crossTfAiTradeDrawing && crossTfAiTradeDrawing.id === drag.id) {
          mutateCrossTfAiDrawing(drag.id, applyTransform);
        } else {
          setAiDrawings((prev) => prev.map(applyTransform));
        }
      } else {
        setManualDrawings((prev) => prev.map(applyTransform));
      }
      return;
    }

    const canvas = canvasRef.current;
    const series = candleSeriesRef.current;
    if (!canvas || !series) return;
    const rect = canvas.getBoundingClientRect();
    const hit = hitTestDrawings({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      drawings: combinedDrawings,
      selectedDrawingId,
      selectedDrawingIds,
      layers,
      hideAllDrawings,
      canvasWidth: rect.width,
      coordForTime,
      series,
      candles: candlesRef.current,
    });
    setHoveredDrawingId(hit ? hit.id : null);
  };

  const finishDrawingDrag = useCallback(() => {
    if (marqueeStartRef.current) {
      const mStart = marqueeStartRef.current;
      marqueeStartRef.current = null;
      const box = marqueeBox;
      setMarqueeBox(null);
      setChartNavigationEnabled(true);
      const canvas = canvasRef.current;
      const series = candleSeriesRef.current;
      if (box && canvas && series && Math.hypot(box.x2 - box.x1, box.y2 - box.y1) >= 8) {
        const rectWidth = canvas.getBoundingClientRect().width;
        const matched = findDrawingsInScreenRect({
          rect: {
            minX: Math.min(box.x1, box.x2),
            minY: Math.min(box.y1, box.y2),
            maxX: Math.max(box.x1, box.x2),
            maxY: Math.max(box.y1, box.y2),
          },
          drawings: combinedDrawings,
          layers,
          hideAllDrawings,
          canvasWidth: rectWidth,
          coordForTime,
          series,
          candles: candlesRef.current,
        });
        if (mStart.additive) {
          setSelectedDrawingIds((prev) => {
            const next = Array.from(new Set([...prev, ...matched]));
            setSelectedDrawingId(next[next.length - 1] ?? null);
            return next;
          });
        } else {
          setSelectedDrawingIds(matched);
          setSelectedDrawingId(matched[matched.length - 1] ?? null);
        }
      }
      return;
    }

    const drag = dragStateRef.current;
    if (drag) {
      if (!drag.isAi && drag.preDragManualSnapshot) {
        const before = drag.preDragManualSnapshot.find((d) => d.id === drag.id);
        const after = manualDrawings.find((d) => d.id === drag.id);
        const changed =
          drag.ctrlCloned ||
          (before && after && JSON.stringify(before.points) !== JSON.stringify(after.points));
        if (changed) {
          setUndoStack((u) => [...u.slice(-29), drag.preDragManualSnapshot!]);
          setRedoStack([]);
        }
      }
      dragStateRef.current = null;
      setIsDraggingDrawing(false);
      setChartNavigationEnabled(true);
    }
  }, [
    marqueeBox,
    setChartNavigationEnabled,
    combinedDrawings,
    layers,
    hideAllDrawings,
    coordForTime,
    manualDrawings,
  ]);

  useEffect(() => {
    const onPointerFinish = (ev: PointerEvent) => {
      activeTouchIdsRef.current.delete(ev.pointerId);
      if (activeTouchPointerIdRef.current !== null && ev.pointerId !== activeTouchPointerIdRef.current) {
        return;
      }
      activeTouchPointerIdRef.current = null;
      finishDrawingDrag();
    };
    const onPointerCancel = (ev: PointerEvent) => {
      activeTouchIdsRef.current.delete(ev.pointerId);
      if (activeTouchPointerIdRef.current !== null && ev.pointerId === activeTouchPointerIdRef.current) {
        activeTouchPointerIdRef.current = null;
        dragStateRef.current = null;
        setIsDraggingDrawing(false);
        setChartNavigationEnabled(true);
      }
    };
    const onBlur = () => {
      activeTouchPointerIdRef.current = null;
      activeTouchIdsRef.current.clear();
      finishDrawingDrag();
    };
    window.addEventListener('mouseup', finishDrawingDrag);
    window.addEventListener('pointerup', onPointerFinish);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mouseup', finishDrawingDrag);
      window.removeEventListener('pointerup', onPointerFinish);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('blur', onBlur);
    };
  }, [finishDrawingDrag, setChartNavigationEnabled]);

  const handleViewportDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const canvas = canvasRef.current;
    const series = candleSeriesRef.current;
    if (!canvas || !series) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Double-click right price scale -> reset price auto-scale
    if (x >= rect.width - 76) {
      setPriceAutoScale(true);
      chartRef.current?.priceScale('right').setAutoScale(true);
      return;
    }

    // Double-click bottom time axis -> reset horizontal time view & bar spacing
    if (y >= rect.height - 28) {
      handleResetView();
      return;
    }

    if (!isCursorDrawTool(drawTool)) return;
    const hit = hitTestDrawings({
      x,
      y,
      drawings: combinedDrawings,
      selectedDrawingId,
      selectedDrawingIds,
      layers,
      hideAllDrawings,
      canvasWidth: rect.width,
      coordForTime,
      series,
      candles: candlesRef.current,
    });
    if (!hit) return;
    const target = combinedDrawings.find((d) => d.id === hit.id);
    if (!target) return;
    setSelectedDrawingId(target.id);
    setSelectedDrawingIds((prev) => (prev.includes(target.id) ? prev : [target.id]));
    if (
      target.type === 'long_pos' ||
      target.type === 'short_pos' ||
      target.type === 'rr_tool' ||
      target.type === 'entry_sl_tp'
    ) {
      openRREditorForDrawing(target);
    } else if (target.type === 'sl_tool') {
      openSLEditorForDrawing(target);
    } else if (target.type === 'tp_tool') {
      openTPEditorForDrawing(target);
    } else if (
      target.type === 'text' ||
      target.type === 'anchored_text' ||
      target.type === 'note' ||
      target.type === 'callout' ||
      target.type === 'price_note' ||
      target.type === 'signpost' ||
      target.type === 'price_label' ||
      target.type === 'arrow_marker'
    ) {
      openTextEditorForDrawing(target, x, y);
    } else {
      openPropertiesPanelWithUndo();
    }
  };

  const handleViewportContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = chartContainerRef.current;
    const canvas = canvasRef.current;
    const series = candleSeriesRef.current;
    if (!container || !canvas || !series) return;
    const cRect = container.getBoundingClientRect();
    const x = e.clientX - cRect.left;
    const y = e.clientY - cRect.top;
    const hit = hitTestDrawings({
      x,
      y,
      drawings: combinedDrawings,
      selectedDrawingId,
      selectedDrawingIds,
      layers,
      hideAllDrawings,
      canvasWidth: cRect.width,
      coordForTime,
      series,
      candles: candlesRef.current,
    });
    if (hit) {
      setSelectedDrawingId(hit.id);
      setSelectedDrawingIds((prev) => (prev.includes(hit.id) ? prev : [hit.id]));
    }
    setContextMenu({
      x: Math.min(x, Math.max(20, cRect.width - 210)),
      y: Math.min(y, Math.max(20, cRect.height - 380)),
      drawingId: hit ? hit.id : null,
      screenPt: { x, y },
    });
  };

  const finishCreatedDrawing = useCallback(
    (newDrawing: ChartDrawing) => {
      const maxDrawings = runtimePolicy?.toolsAndIndicators?.maxDrawingsPerChart;
      if (maxDrawings && maxDrawings > 0 && manualDrawings.length >= maxDrawings) {
        setLayoutNotice(`Drawing limit reached (${maxDrawings} drawings per chart). Delete an existing drawing first.`);
        setDraftPoints([]);
        setHoverPoint(null);
        setDrawTool('cursor');
        return;
      }
      const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
      const defaultsStyle = buildDrawingInitialStyle(newDrawing.type, drawColor, visualSyncPrefs.rrrThemes);
      const enriched = normalizeChartDrawing(
        {
          ...defaultsStyle,
          ...newDrawing,
          color: newDrawing.color && newDrawing.color !== '#D4AF37' ? newDrawing.color : defaultsStyle.color || newDrawing.color,
          symbol: newDrawing.symbol || symbol,
          timeframe: newDrawing.timeframe || timeframe,
          createdAt: newDrawing.createdAt || new Date().toISOString(),
          zIndex: manualDrawings.length + 1,
          structureState:
            newDrawing.structureState || (isIctOrSmcToolType(newDrawing.type) ? 'CONFIRMED' : undefined),
        },
        { symbol, timeframe, stepSec }
      );
      commitManualDrawings((prev) => [...prev, enriched]);
      setSelectedDrawingId(enriched.id);
      setSelectedDrawingIds([enriched.id]);
      setDraftPoints([]);
      setHoverPoint(null);
      if (!stayInDrawing) {
        setDrawTool('cursor');
        setActiveCustomToolKey(null);
      }
    },
    [commitManualDrawings, stayInDrawing, symbol, timeframe, drawColor, manualDrawings.length, runtimePolicy?.toolsAndIndicators?.maxDrawingsPerChart, visualSyncPrefs.rrrThemes]
  );

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (contextMenu) setContextMenu(null);
    if (isCursorDrawTool(drawTool)) return;
    const hit = canvasEventToPoint(e.clientX, e.clientY);
    if (!hit) return;

    if (drawTool === 'brush' || drawTool === 'highlighter') {
      setIsBrushing(true);
      setBrushPoints([hit.pt]);
      return;
    }

    if (DRAG_CREATE_TOOLS.has(drawTool) && draftPoints.length === 0) {
      dragCreateStartRef.current = { pt: hit.pt, x: hit.x, y: hit.y };
      dragCreateJustClickedRef.current = false;
      setDraftPoints([hit.pt]);
      setHoverPoint(hit.pt);
    }
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isCursorDrawTool(drawTool)) return;
    const originForAngle = e.shiftKey && draftPoints.length >= 1 ? draftPoints[draftPoints.length - 1] : null;
    const hit = canvasEventToPoint(e.clientX, e.clientY, !originForAngle, originForAngle);
    if (!hit) return;
    if ((drawTool === 'brush' || drawTool === 'highlighter') && isBrushing) {
      setBrushPoints((prev) => [...prev, hit.pt]);
    } else if (draftPoints.length > 0) {
      setHoverPoint(hit.pt);
    }
  };

  const resolveToolColorAndLabel = useCallback(
    (toolType: ChartDrawing['type']): { color: string; label?: string } => {
      if (toolType === 'sl_tool') return { color: '#FF4D5A', label: 'Stop Loss' };
      if (toolType === 'tp_tool') return { color: '#00D68F', label: 'Take Profit' };
      if (toolType === 'ict_bull_ob' || toolType === 'smc_demand' || toolType === 'ict_ssl' || toolType === 'ict_eql' || toolType === 'ict_pdl' || toolType === 'ict_pwl') {
        return { color: drawColor === '#D4AF37' ? '#00D68F' : drawColor, label: getDefaultDrawingLabel(toolType) };
      }
      if (toolType === 'ict_bear_ob' || toolType === 'smc_supply' || toolType === 'ict_bsl' || toolType === 'ict_eqh' || toolType === 'ict_pdh' || toolType === 'ict_pwh') {
        return { color: drawColor === '#D4AF37' ? '#FF4D5A' : drawColor, label: getDefaultDrawingLabel(toolType) };
      }
      if (isIctOrSmcToolType(toolType) || toolType === 'sr_zone') {
        return { color: drawColor, label: getDefaultDrawingLabel(toolType) };
      }
      return { color: drawColor };
    },
    [drawColor]
  );

  const handleCanvasMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if ((drawTool === 'brush' || drawTool === 'highlighter') && isBrushing) {
      if (brushPoints.length > 1) {
        finishCreatedDrawing({
          id: crypto.randomUUID(),
          type: drawTool,
          points: brushPoints,
          color: drawColor,
          thickness: drawTool === 'highlighter' ? 12 : 1.5,
        });
      }
      setIsBrushing(false);
      setBrushPoints([]);
      return;
    }

    if (DRAG_CREATE_TOOLS.has(drawTool) && dragCreateStartRef.current) {
      const start = dragCreateStartRef.current;
      dragCreateStartRef.current = null;
      const originForAngle = e.shiftKey ? start.pt : null;
      const hit = canvasEventToPoint(e.clientX, e.clientY, !originForAngle, originForAngle);
      if (hit && Math.hypot(hit.x - start.x, hit.y - start.y) >= 14) {
        const meta = resolveToolColorAndLabel(drawTool as ChartDrawing['type']);
        if (drawTool === 'tp_tool') {
          const entryP = start.pt.price;
          const tp3P = hit.pt.price;
          const side: 'LONG' | 'SHORT' = tp3P >= entryP ? 'LONG' : 'SHORT';
          const dir = side === 'LONG' ? 1 : -1;
          const totalD = Math.abs(tp3P - entryP);
          finishCreatedDrawing({
            id: crypto.randomUUID(),
            type: 'tp_tool',
            side,
            points: [start.pt, hit.pt],
            tp1: Number((entryP + dir * totalD * 0.4).toFixed(decimals)),
            tp2: Number((entryP + dir * totalD * 0.7).toFixed(decimals)),
            tp3: Number(tp3P.toFixed(decimals)),
            color: meta.color,
            label: meta.label,
            thickness: 1.5,
            fillOpacity: 0.13,
          });
        } else {
          finishCreatedDrawing({
            id: crypto.randomUUID(),
            type: drawTool as ChartDrawing['type'],
            points: [start.pt, hit.pt],
            color: meta.color,
            label: meta.label,
            thickness: 1.5,
            fillOpacity: 0.14,
          });
        }
      } else {
        dragCreateJustClickedRef.current = true;
      }
    }
  };

  const handleCanvasDoubleClick = () => {
    if ((drawTool === 'path' || drawTool === 'polyline') && draftPoints.length >= 2) {
      finishCreatedDrawing({
        id: crypto.randomUUID(),
        type: drawTool,
        points: draftPoints,
        color: drawColor,
        thickness: 1.5,
      });
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isCursorDrawTool(drawTool) || drawTool === 'brush' || drawTool === 'highlighter') return;
    const originForAngle = e.shiftKey && draftPoints.length >= 1 ? draftPoints[draftPoints.length - 1] : null;
    const hit = canvasEventToPoint(e.clientX, e.clientY, !originForAngle, originForAngle);
    if (!hit) return;

    if (drawTool === 'custom_tool' && activeCustomTool) {
      const needed = activeCustomTool.requiredPoints || 2;
      const nextPts = [...draftPoints, hit.pt];
      if (nextPts.length < needed) {
        setDraftPoints(nextPts);
        return;
      }
      finishCreatedDrawing({
        id: crypto.randomUUID(),
        type: 'custom_tool',
        customToolKey: activeCustomTool.key,
        points: nextPts,
        color: activeCustomTool.defaultStyle?.color || drawColor || '#D4AF37',
        thickness: activeCustomTool.defaultStyle?.thickness || 2,
        lineStyle: activeCustomTool.defaultStyle?.lineStyle || 'solid',
        fillOpacity: activeCustomTool.defaultStyle?.fillOpacity ?? 0.14,
        extendLeft: Boolean(activeCustomTool.defaultStyle?.extendLeft),
        extendRight: Boolean(activeCustomTool.defaultStyle?.extendRight),
        showLabel: activeCustomTool.defaultStyle?.showLabels ?? true,
        label: activeCustomTool.name,
      });
      return;
    }

    if (
      drawTool === 'icon_arrow' ||
      drawTool === 'icon_shape' ||
      drawTool === 'icon_emoji' ||
      drawTool === 'icon_sticker'
    ) {
      finishCreatedDrawing({
        id: crypto.randomUUID(),
        type: drawTool,
        points: [hit.pt],
        color: drawColor,
        iconSymbol: selectedIconGlyph,
        label: selectedIconGlyph,
      });
      return;
    }

    if (
      drawTool === 'text' ||
      drawTool === 'anchored_text' ||
      drawTool === 'note' ||
      drawTool === 'price_note' ||
      drawTool === 'signpost' ||
      drawTool === 'price_label' ||
      drawTool === 'arrow_marker'
    ) {
      if (drawTool === 'price_label') {
        finishCreatedDrawing({
          id: crypto.randomUUID(),
          type: 'price_label',
          points: [hit.pt],
          color: drawColor,
          label: 'Level',
        });
        return;
      }
      setTextModal({ point: hit.pt, x: hit.x, y: hit.y, toolType: drawTool });
      setTextDraft('');
      return;
    }

    if (drawTool === 'callout') {
      const nextPts = [...draftPoints, hit.pt];
      if (nextPts.length < 2) {
        setDraftPoints(nextPts);
      } else {
        setTextModal({ point: nextPts[0], points: nextPts, x: hit.x, y: hit.y, toolType: 'callout' });
        setTextDraft('');
        setDraftPoints([]);
        setHoverPoint(null);
      }
      return;
    }

    // Independent Stop Loss Tool (1-click placement)
    if (drawTool === 'sl_tool') {
      const list = candlesRef.current;
      const latestClose = list.length > 0 ? list[list.length - 1].close : hit.pt.price;
      const side: 'LONG' | 'SHORT' = hit.pt.price <= latestClose ? 'LONG' : 'SHORT';
      finishCreatedDrawing({
        id: crypto.randomUUID(),
        type: 'sl_tool',
        side,
        slEntryPrice: Number(latestClose.toFixed(decimals)),
        points: [hit.pt],
        color: '#FF4D5A',
        label: 'Stop Loss',
        thickness: 1.8,
        lineStyle: 'solid',
      });
      return;
    }

    if (isSmcMarkerToolType(drawTool as ChartDrawing['type'])) {
      const meta = resolveToolColorAndLabel(drawTool as ChartDrawing['type']);
      finishCreatedDrawing({
        id: crypto.randomUUID(),
        type: drawTool as ChartDrawing['type'],
        points: [hit.pt],
        color: meta.color,
        label: meta.label,
        thickness: 1.5,
        structureState: 'CONFIRMED',
      });
      return;
    }

    if (
      isHorizontalLineToolType(drawTool as ChartDrawing['type']) ||
      drawTool === 'horizontal_ray' ||
      drawTool === 'vertical' ||
      drawTool === 'cross_line'
    ) {
      const meta = resolveToolColorAndLabel(drawTool as ChartDrawing['type']);
      finishCreatedDrawing({
        id: crypto.randomUUID(),
        type: drawTool as ChartDrawing['type'],
        points: [hit.pt],
        color: meta.color,
        label: meta.label,
        thickness: 1.5,
        lineStyle: drawTool === 'horizontal_ray' ? 'solid' : 'dashed',
        structureState: isIctOrSmcToolType(drawTool as ChartDrawing['type']) ? 'CONFIRMED' : undefined,
      });
      return;
    }

    // If click-drag already finished this shape on mouseup, skip duplicate click
    if (DRAG_CREATE_TOOLS.has(drawTool)) {
      if (draftPoints.length === 0) return;
      if (dragCreateJustClickedRef.current) {
        dragCreateJustClickedRef.current = false;
        if (drawTool === 'tp_tool') {
          const list = candlesRef.current;
          const atrEst = computeAtrFromCandles(list, 14);
          const stepSec = getNominalCandleStepSec(list, timeframe);
          const latestClose = list.length > 0 ? list[list.length - 1].close : hit.pt.price;
          const isShort = hit.pt.price < latestClose;
          const dist = Math.max(Math.pow(10, -decimals) * 10, atrEst > 0 ? atrEst * 2 : hit.pt.price * 0.006);
          const entryP = hit.pt.price;
          const dir = isShort ? -1 : 1;
          const tp3P = Number((entryP + dir * dist).toFixed(decimals));
          finishCreatedDrawing({
            id: crypto.randomUUID(),
            type: 'tp_tool',
            side: isShort ? 'SHORT' : 'LONG',
            points: [hit.pt, { time: hit.pt.time + stepSec * 12, price: tp3P }],
            tp1: Number((entryP + dir * dist * 0.4).toFixed(decimals)),
            tp2: Number((entryP + dir * dist * 0.7).toFixed(decimals)),
            tp3: tp3P,
            color: '#00D68F',
            label: 'Take Profit',
            thickness: 1.5,
            fillOpacity: 0.13,
          });
          return;
        }
        // Keep first corner in draftPoints so user can click a second corner!
        return;
      }
    }

    if (drawTool === 'path' || drawTool === 'polyline') {
      setDraftPoints((prev) => [...prev, hit.pt]);
      return;
    }

    // Single-click ATR-scaled 1:2 TradingView-grade R:R placement for Long Position / Short Position / R:R Tool
    if (drawTool === 'long_pos' || drawTool === 'short_pos' || drawTool === 'rr_tool') {
      const isShort = drawTool === 'short_pos';
      const list = candlesRef.current;
      const atrEst = computeAtrFromCandles(list, 14);
      const riskDist = Math.max(
        Math.pow(10, -decimals) * 5,
        atrEst > 0 ? atrEst * 1.1 : hit.pt.price * 0.004
      );
      const stepSec = getNominalCandleStepSec(list, timeframe);
      const slPrice = Number((isShort ? hit.pt.price + riskDist : hit.pt.price - riskDist).toFixed(decimals));
      const tpPrice = Number((isShort ? hit.pt.price - riskDist * 2 : hit.pt.price + riskDist * 2).toFixed(decimals));
      const dir = isShort ? -1 : 1;
      const rew = Math.abs(tpPrice - hit.pt.price);
      const baseStyle = buildDrawingInitialStyle(drawTool, drawColor, visualSyncPrefs.rrrThemes);
      finishCreatedDrawing({
        id: crypto.randomUUID(),
        type: drawTool,
        side: isShort ? 'SHORT' : 'LONG',
        accountBalance: loadUserAccountBalance(),
        riskPct: 1,
        points: [
          hit.pt,
          { time: hit.pt.time, price: slPrice },
          { time: hit.pt.time + stepSec * 14, price: tpPrice },
        ],
        tp1: Number((hit.pt.price + dir * rew * 0.4).toFixed(decimals)),
        tp2: Number((hit.pt.price + dir * rew * 0.7).toFixed(decimals)),
        tp3: tpPrice,
        color: baseStyle.color || (isShort ? '#FF4D5A' : '#00D68F'),
      });
      return;
    }

    const neededPoints =
      drawTool === 'elliott_impulse'
        ? 6
        : drawTool === 'xabcd_pattern' || drawTool === 'head_and_shoulders'
        ? 5
        : drawTool === 'abcd_pattern' || drawTool === 'elliott_correction'
        ? 4
        : drawTool === 'channel' ||
          drawTool === 'fib_channel' ||
          drawTool === 'flat_top_bottom' ||
          drawTool === 'disjoint_channel' ||
          drawTool === 'pitchfork' ||
          drawTool === 'schiff_pitchfork' ||
          drawTool === 'modified_schiff_pitchfork' ||
          drawTool === 'inside_pitchfork' ||
          drawTool === 'fib_extension' ||
          drawTool === 'fib_trend_extension' ||
          drawTool === 'rotated_rectangle' ||
          drawTool === 'triangle' ||
          drawTool === 'entry_sl_tp'
        ? 3
        : 2;

    const nextPts = [...draftPoints, hit.pt];
    if (nextPts.length < neededPoints) {
      setDraftPoints(nextPts);
    } else {
      const meta = resolveToolColorAndLabel(drawTool as ChartDrawing['type']);
      if (drawTool === 'tp_tool') {
        const entryP = nextPts[0].price;
        const tp3P = nextPts[1].price;
        const side: 'LONG' | 'SHORT' = tp3P >= entryP ? 'LONG' : 'SHORT';
        const dir = side === 'LONG' ? 1 : -1;
        const totalD = Math.abs(tp3P - entryP);
        finishCreatedDrawing({
          id: crypto.randomUUID(),
          type: 'tp_tool',
          side,
          points: nextPts,
          tp1: Number((entryP + dir * totalD * 0.4).toFixed(decimals)),
          tp2: Number((entryP + dir * totalD * 0.7).toFixed(decimals)),
          tp3: Number(tp3P.toFixed(decimals)),
          color: meta.color,
          label: meta.label,
          thickness: 1.5,
          fillOpacity: 0.13,
        });
      } else {
        finishCreatedDrawing({
          id: crypto.randomUUID(),
          type: drawTool as ChartDrawing['type'],
          points: nextPts,
          color: meta.color,
          label: meta.label,
          thickness: 1.5,
          fillOpacity: 0.14,
          structureState: isIctOrSmcToolType(drawTool as ChartDrawing['type']) ? 'CONFIRMED' : undefined,
        });
      }
    }
  };

  const handleTextConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    const label = textDraft.replace(/\r\n/g, '\n').trim();
    if (textModal && label) {
      if (textModal.editingId) {
        const editId = textModal.editingId;
        const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
        const isManual = manualDrawings.some((d) => d.id === editId);
        if (isManual) {
          commitManualDrawings((prev) =>
            prev.map((d) =>
              d.id === editId
                ? normalizeChartDrawing({ ...d, label }, { symbol, timeframe, stepSec })
                : d
            )
          );
        } else {
          updateDrawingById(editId, { label });
        }
      } else {
        finishCreatedDrawing({
          id: crypto.randomUUID(),
          type: textModal.toolType,
          points: textModal.points && textModal.points.length >= 2 ? textModal.points : [textModal.point],
          color: drawColor,
          label,
        });
      }
    }
    setTextModal(null);
    setTextDraft('');
  };

  const toggleFullscreen = async () => {
    const el = wrapperRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen().catch(() => undefined);
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen().catch(() => undefined);
      setIsFullscreen(false);
    }
  };

  const openSaveLayoutModal = useCallback(
    (mode: 'COMPLETE_CHART' | 'SELECTED_TOOL', targetDrawing?: ChartDrawing | null) => {
      const resolvedDrawing = targetDrawing ?? selectedDrawing;
      if (mode === 'SELECTED_TOOL' && !resolvedDrawing && isCursorDrawTool(drawTool)) {
        setLayoutNotice('Select a drawing or tool on the chart first to save a tool layout.');
        return;
      }
      setLayoutNotice('');
      setSaveLayoutModal({
        mode,
        targetDrawingId: resolvedDrawing?.id,
        name: '',
        error: '',
        saving: false,
      });
    },
    [selectedDrawing, drawTool]
  );

  const handleSubmitSaveLayoutModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saveLayoutModal) return;
    const cleanName = saveLayoutModal.name.trim().slice(0, 60);
    if (!cleanName) {
      setSaveLayoutModal((prev) => (prev ? { ...prev, error: 'Please enter a unique layout name.' } : prev));
      return;
    }
    const duplicateLocal = layouts.some((l) => l.name.trim().toLowerCase() === cleanName.toLowerCase());
    if (duplicateLocal) {
      setSaveLayoutModal((prev) =>
        prev
          ? {
              ...prev,
              error: `Layout "${cleanName}" already exists. Choose a unique name or rename the existing layout.`,
            }
          : prev
      );
      return;
    }

    setSaveLayoutModal((prev) => (prev ? { ...prev, error: '', saving: true } : prev));

    let payload: Omit<ChartLayout, 'id' | 'updatedAt'>;
    if (saveLayoutModal.mode === 'SELECTED_TOOL') {
      const target =
        (saveLayoutModal.targetDrawingId
          ? combinedDrawings.find((d) => d.id === saveLayoutModal.targetDrawingId)
          : null) ?? selectedDrawing;
      const toolType: ChartDrawingType | undefined =
        target?.type || (!isCursorDrawTool(drawTool) ? (drawTool as ChartDrawingType) : undefined);
      if (!toolType) {
        setSaveLayoutModal((prev) =>
          prev
            ? {
                ...prev,
                saving: false,
                error: 'No drawing or tool is currently selected on the chart.',
              }
            : prev
        );
        return;
      }
      const extracted = target ? extractCopyableStyle(target) : buildDrawingInitialStyle(toolType, drawColor, visualSyncPrefs.rrrThemes);
      const toolStyle = {
        ...getDefaultStyleForTool(toolType),
        ...extracted,
      };
      payload = {
        name: cleanName,
        layoutScope: 'SELECTED_TOOL',
        symbol,
        timeframe,
        indicators: DEFAULT_CHART_INDICATORS,
        drawings: [],
        aiDrawings: [],
        toolType,
        toolDrawing: target || undefined,
        toolStyle,
      };
    } else {
      payload = {
        name: cleanName,
        layoutScope: 'COMPLETE_CHART',
        symbol,
        timeframe,
        indicators,
        indicatorSettings,
        layers,
        chartTheme,
        drawings: manualDrawings,
        aiDrawings,
      };
    }

    try {
      const res = await apiFetch<{ layout: ChartLayout }>('/api/layouts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await syncLayoutToFirestore(res.layout).catch(() => undefined);
      setLayouts((prev) => {
        const next = [res.layout, ...prev.filter((l) => l.id !== res.layout.id)];
        persistLocalSavedLayouts(next);
        return next;
      });
      setSaveLayoutModal(null);
      setLayoutsOpen(false);
      setLayoutNotice(`Saved "${res.layout.name}".`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save layout';
      if (/exist|unique|duplicate/i.test(msg)) {
        setSaveLayoutModal((prev) => (prev ? { ...prev, saving: false, error: msg } : prev));
        return;
      }
      const localCreated: ChartLayout = {
        ...payload,
        id: crypto.randomUUID(),
        updatedAt: new Date().toISOString(),
      };
      setLayouts((prev) => {
        const next = [localCreated, ...prev];
        persistLocalSavedLayouts(next);
        return next;
      });
      setSaveLayoutModal(null);
      setLayoutsOpen(false);
      setLayoutNotice(`Saved "${localCreated.name}" locally.`);
    }
  };

  const handleLoadLayout = (layout: ChartLayout) => {
    if (layout.layoutScope === 'SELECTED_TOOL') {
      const toolType = layout.toolType || layout.toolDrawing?.type;
      const toolStyle =
        layout.toolStyle || (layout.toolDrawing ? extractCopyableStyle(layout.toolDrawing) : undefined);
      if (toolType && toolStyle) {
        saveToolDefault(toolType, toolStyle);
        const stepSec = getNominalCandleStepSec(candlesRef.current, timeframe);
        const selectedTarget =
          selectedDrawing && (selectedDrawing.type === toolType || !layout.toolType) ? selectedDrawing : null;
        if (selectedTarget) {
          const stylePatch = applyCopiedStyleToDrawing(selectedTarget, toolStyle as CopyableDrawingStyle);
          const extraPatch: Partial<ChartDrawing> =
            layout.toolDrawing &&
            (selectedTarget.type === 'long_pos' ||
              selectedTarget.type === 'short_pos' ||
              selectedTarget.type === 'rr_tool' ||
              selectedTarget.type === 'entry_sl_tp')
              ? {
                  ...(layout.toolDrawing.accountBalance ? { accountBalance: layout.toolDrawing.accountBalance } : {}),
                  ...(layout.toolDrawing.riskPct ? { riskPct: layout.toolDrawing.riskPct } : {}),
                }
              : {};
          updateDrawingsByIds([selectedTarget.id], { ...stylePatch, ...extraPatch });
        } else {
          const matchingIds = manualDrawings.filter((d) => d.type === toolType).map((d) => d.id);
          if (matchingIds.length > 0) {
            commitManualDrawings((prev) =>
              prev.map((d) =>
                d.type === toolType
                  ? normalizeChartDrawing(
                      { ...d, ...applyCopiedStyleToDrawing(d, toolStyle as CopyableDrawingStyle) },
                      { symbol, timeframe, stepSec }
                    )
                  : d
              )
            );
          } else {
            setDrawTool(toolType as DrawTool);
          }
        }
        setLayoutNotice(`Applied "${layout.name}" (${getDefaultDrawingLabel(toolType)}).`);
      }
      setLayoutsOpen(false);
      return;
    }

    onSymbolChange(layout.symbol);
    onTimeframeChange(layout.timeframe);
    if (layout.indicators) onIndicatorsChange(layout.indicators);
    if (layout.indicatorSettings) onIndicatorSettingsChange(layout.indicatorSettings);
    if (layout.chartTheme) handleThemeChange(layout.chartTheme);
    if (layout.layers) {
      setShowIndicatorsLayer(layout.layers.indicators);
      setShowVolumeLayer(layout.layers.volume);
      onChartSettingsChange((prev) => ({
        ...prev,
        showSupportResistance: layout.layers!.supportResistance,
        showSupplyDemand: layout.layers!.supplyDemand,
        showOrderBlocks: layout.layers!.orderBlocks,
        showFvg: layout.layers!.fvgIfvg,
        showLiquidity: layout.layers!.liquidity,
        showBosChoch: layout.layers!.bosChoch,
        showTrendlines: layout.layers!.trendlines,
        showFibonacci: layout.layers!.fibonacci,
        showSignals: layout.layers!.aiTradeLevels,
      }));
    }
    setManualDrawings(layout.drawings || []);
    setAiDrawings(layout.aiDrawings || []);
    setSelectedDrawingId(null);
    setSelectedDrawingIds([]);
    setLayoutsOpen(false);
    setLayoutNotice(`Applied chart layout "${layout.name}".`);
  };

  const handleRenameLayout = async (id: string) => {
    const cleanName = renameLayoutDraft.trim().slice(0, 60);
    if (!cleanName) {
      setRenameLayoutError('Layout name cannot be empty.');
      return;
    }
    const conflict = layouts.some(
      (l) => l.id !== id && l.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (conflict) {
      setRenameLayoutError('Another layout already uses this name.');
      return;
    }
    try {
      const res = await apiFetch<{ layout: ChartLayout }>(`/api/layouts/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: cleanName }),
      });
      await syncLayoutToFirestore(res.layout).catch(() => undefined);
      setLayouts((prev) => {
        const next = prev.map((l) => (l.id === id ? res.layout : l));
        persistLocalSavedLayouts(next);
        return next;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/exist|unique|duplicate/i.test(msg)) {
        setRenameLayoutError(msg);
        return;
      }
      setLayouts((prev) => {
        const next = prev.map((l) =>
          l.id === id ? { ...l, name: cleanName, updatedAt: new Date().toISOString() } : l
        );
        persistLocalSavedLayouts(next);
        return next;
      });
    }
    setRenamingLayoutId(null);
    setRenameLayoutDraft('');
    setRenameLayoutError('');
  };

  const handleDeleteLayout = async (id: string) => {
    try {
      await apiFetch(`/api/layouts/${id}`, { method: 'DELETE' });
    } catch {
      // Remove locally even if offline or local-only layout
    }
    setLayouts((prev) => {
      const next = prev.filter((l) => l.id !== id);
      persistLocalSavedLayouts(next);
      return next;
    });
    if (renamingLayoutId === id) {
      setRenamingLayoutId(null);
      setRenameLayoutDraft('');
      setRenameLayoutError('');
    }
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = templateName.trim();
    if (!name) return;
    try {
      const res = await apiFetch<{ template: ChartTemplate }>('/api/templates', {
        method: 'POST',
        body: JSON.stringify({
          name,
          themeConfig: chartTheme,
          indicators,
          layers,
        }),
      });
      setTemplates((prev) => [res.template, ...prev.filter((t) => t.id !== res.template.id)]);
      setTemplateName('');
    } catch {
      // Handled silently
    }
  };

  const handleApplyTemplate = (tpl: ChartTemplate) => {
    handleThemeChange(tpl.themeConfig);
    onIndicatorsChange(tpl.indicators);
    if (tpl.layers) {
      setShowIndicatorsLayer(tpl.layers.indicators);
      setShowVolumeLayer(tpl.layers.volume);
      onChartSettingsChange((prev) => ({
        ...prev,
        showSupportResistance: tpl.layers.supportResistance,
        showSupplyDemand: tpl.layers.supplyDemand,
        showOrderBlocks: tpl.layers.orderBlocks,
        showFvg: tpl.layers.fvgIfvg,
        showLiquidity: tpl.layers.liquidity,
        showBosChoch: tpl.layers.bosChoch,
        showTrendlines: tpl.layers.trendlines,
        showFibonacci: tpl.layers.fibonacci,
        showSignals: tpl.layers.aiTradeLevels,
      }));
    }
    setLayoutsOpen(false);
  };

  const handleAnalyzeChart = async () => {
    setAiRunning(true);
    setAiError('');
    try {
      const result = await onRunAiSetup(symbol, timeframe);
      const snap = result?.snapshot || technical;
      const sig = result?.signal || activeSignal;
      if (snap) {
        setTechnical(snap);
        onSnapshotLoaded?.(snap);
      }
      const nextAi = buildAiDrawingsFromAnalysis({
        snapshot: snap && snap.symbol === symbol ? snap : null,
        signal: sig && sig.symbol === symbol ? sig : null,
        candles: candlesRef.current,
        decimals,
        theme: chartTheme,
        symbol,
        timeframe,
        smcDrawingStyles: visualSyncPrefs.smcDrawingStyles,
        aiSyncEnabled: visualSyncPrefs.aiSyncEnabled,
        aiChartTools: visualSyncPrefs.aiChartTools,
        rrrThemes: visualSyncPrefs.rrrThemes,
        aiDrawingBehavior: visualSyncPrefs.aiDrawingBehavior,
      });
      setAiDrawings(nextAi);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Provider Temporarily Unavailable — please retry AI Analysis.');
    } finally {
      setAiRunning(false);
    }
  };

  const handleClearAiDrawings = () => {
    setAiDrawings([]);
    onClearActiveSignal();
  };

  const handleToggleReplay = () => {
    if (replayActive) {
      setReplayActive(false);
      setReplayPlaying(false);
    } else if (candles.length > 25) {
      setReplayIndex(Math.max(20, candles.length - 35));
      setReplayActive(true);
      setReplayPlaying(false);
    }
  };

  const toolInstruction = useMemo(() => {
    if (isCursorDrawTool(drawTool)) return '';
    if (drawTool === 'sl_tool') return 'STOP LOSS · Click chart to place fixed horizontal Stop Loss (Esc cancel)';
    if (drawTool === 'tp_tool') return 'TAKE PROFIT · Click & drag Entry→TP3 or single-click for auto TP1/TP2/TP3 ladder (Esc cancel)';
    if (isHorizontalLineToolType(drawTool as ChartDrawing['type'])) {
      return `Click chart to place ${getDefaultDrawingLabel(drawTool as ChartDrawing['type'])} (Esc cancel)`;
    }
    if (isSmcMarkerToolType(drawTool as ChartDrawing['type'])) {
      return `Click chart to mark ${getDefaultDrawingLabel(drawTool as ChartDrawing['type'])} (Esc cancel)`;
    }
    if (isSmcSegmentToolType(drawTool as ChartDrawing['type'])) {
      return draftPoints.length === 0
        ? `${getDefaultDrawingLabel(drawTool as ChartDrawing['type'])} · Step 1/2: Click start level`
        : `${getDefaultDrawingLabel(drawTool as ChartDrawing['type'])} · Step 2/2: Click break/end candle`;
    }
    if (drawTool === 'horizontal_ray') return 'Click chart to place Horizontal Ray extending right (Esc cancel)';
    if (drawTool === 'vertical') return 'Click chart to place Vertical Line (Esc cancel)';
    if (drawTool === 'cross_line') return 'Click chart to place Cross Line (Esc cancel)';
    if (
      drawTool === 'icon_arrow' ||
      drawTool === 'icon_shape' ||
      drawTool === 'icon_emoji' ||
      drawTool === 'icon_sticker'
    ) {
      return `Click chart to stamp "${selectedIconGlyph}" (${drawTool.replace(/_/g, ' ')}) · Esc cancel`;
    }
    if (
      drawTool === 'text' ||
      drawTool === 'anchored_text' ||
      drawTool === 'note' ||
      drawTool === 'price_note' ||
      drawTool === 'signpost' ||
      drawTool === 'arrow_marker'
    ) {
      return `Click chart to place ${drawTool.replace(/_/g, ' ')} (Esc cancel)`;
    }
    if (drawTool === 'callout') {
      return draftPoints.length === 0
        ? 'CALLOUT · Step 1/2: Click pointer target'
        : 'CALLOUT · Step 2/2: Click callout label box position';
    }
    if (drawTool === 'brush' || drawTool === 'highlighter') {
      return `Click and drag to draw ${drawTool} (Esc cancel)`;
    }
    if (drawTool === 'path' || drawTool === 'polyline') {
      return `${drawTool.toUpperCase()} (${draftPoints.length} pts) · Click points, Double-Click or Enter to finish`;
    }
    if (drawTool === 'long_pos' || drawTool === 'short_pos' || drawTool === 'rr_tool') {
      return `${drawTool.replace(/_/g, ' ').toUpperCase()} · Click once to place 1:2 R:R box with TP1/TP2/TP3 (drag or double-click to edit)`;
    }
    if (drawTool === 'entry_sl_tp') {
      if (draftPoints.length === 0) return 'ENTRY / SL / TP · Step 1/3: Click ENTRY';
      if (draftPoints.length === 1) return 'ENTRY / SL / TP · Step 2/3: Click STOP LOSS';
      return 'ENTRY / SL / TP · Step 3/3: Click TAKE PROFIT';
    }
    if (DRAG_CREATE_TOOLS.has(drawTool) && draftPoints.length === 0) {
      return `Click & drag (or click 2 corners) to draw ${getDefaultDrawingLabel(drawTool as ChartDrawing['type'])}`;
    }
    return `Click next point for ${drawTool.replace(/_/g, ' ')} (${draftPoints.length} placed · Esc cancel)`;
  }, [drawTool, draftPoints.length, selectedIconGlyph]);

  const displayPrice = quote?.price && quote.price > 0 ? quote.price : lastCandle?.close ?? 0;

  return (
    <div
      ref={wrapperRef}
      className="flex flex-col flex-1 h-full min-h-0 bg-[#050505] overflow-hidden"
    >
      {/* Clean Mobile Chart Top Bar (md:hidden): [SYMBOL] [TIMEFRAME] [SETTINGS] [BUY/SELL] [AI] [FULLSCREEN] */}
      <div className="md:hidden shrink-0 h-11 px-2 bg-[#0D0D0D] border-b border-[#302719] flex items-center justify-between gap-1.5 relative z-30">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => {
              setMobileTfOpen(false);
              setSymbolSearchOpen((v) => !v);
            }}
            className="h-8 px-2 rounded-lg bg-[#050505] border border-[#302719] active:border-[#D4AF37] text-[#F5F5F5] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer min-w-0 max-w-[140px]"
          >
            <AssetLogo symbol={symbol} instrument={activeInst} size="xs" />
            <span className="font-mono font-bold truncate">{symbol}</span>
            <ChevronDown className="w-3 h-3 text-[#A6A6A6] shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              setSymbolSearchOpen(false);
              setMobileTfOpen((v) => !v);
            }}
            className="h-8 px-2 rounded-lg bg-[#050505] border border-[#302719] active:border-[#D4AF37] text-[#F5D76E] text-xs font-mono font-bold inline-flex items-center gap-0.5 cursor-pointer shrink-0"
          >
            <span>{timeframe}</span>
            <ChevronDown className="w-3 h-3 text-[#A6A6A6]" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-label="Chart settings"
            title="Chart Settings"
            onClick={() => {
              setSymbolSearchOpen(false);
              setMobileTfOpen(false);
              setMobileSettingsOpen(true);
            }}
            className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center cursor-pointer transition-colors ${
              mobileSettingsOpen
                ? 'bg-[#1A1710] border-[#D4AF37] text-[#F5D76E]'
                : 'bg-[#050505] border-[#302719] active:border-[#D4AF37] text-[#D4AF37]'
            }`}
          >
            <Settings className="w-4 h-4" />
          </button>

          <CombinedBuySellButton
            open={onTapOpen}
            onClick={() => {
              setSymbolSearchOpen(false);
              setMobileTfOpen(false);
              setOnTapOpen((v) => !v);
            }}
            size="toolbar"
          />

          <button
            type="button"
            aria-label="Toggle AI Analysis panel"
            aria-expanded={aiPanelOpen}
            title="AI Analysis"
            disabled={
              Boolean(!isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed) && !onToggleAiPanel
            }
            onClick={() => {
              setSymbolSearchOpen(false);
              setMobileTfOpen(false);
              if (onToggleAiPanel) {
                onToggleAiPanel();
              } else {
                void handleAnalyzeChart();
              }
            }}
            className={`w-8 h-8 rounded-lg border inline-flex items-center justify-center cursor-pointer transition-colors ${
              aiPanelOpen
                ? 'bg-[#D4AF37] border-[#D4AF37] text-[#050505]'
                : 'bg-[#050505] border-[#302719] active:border-[#D4AF37] text-[#F5D76E]'
            }`}
          >
            {!isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed ? (
              <Lock className="w-4 h-4" />
            ) : aiRunning ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            aria-label="Toggle fullscreen chart"
            title="Fullscreen"
            onClick={toggleFullscreen}
            className="w-8 h-8 rounded-lg bg-[#050505] border border-[#302719] active:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center justify-center cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>

        {symbolSearchOpen && (
          <div className="fixed inset-x-2 top-[5.8rem] z-50 border border-[#302719] bg-[#0D0D0D] rounded-2xl p-2.5 shadow-2xl">
            <div className="flex items-center gap-2 mb-2">
              <input
                type="text"
                autoFocus
                value={symbolQuery}
                onChange={(e) => setSymbolQuery(e.target.value)}
                placeholder="Search Gold, FX, Crypto, Indices..."
                className="flex-1 h-9 px-3 rounded-xl bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
              />
              <button
                type="button"
                aria-label="Close symbol search"
                onClick={() => setSymbolSearchOpen(false)}
                className="w-9 h-9 rounded-xl bg-[#141414] text-[#A6A6A6] flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-[55dvh] overflow-y-auto divide-y divide-[#302719]/60">
              {filteredInstruments.map((inst) => (
                <button
                  key={inst.symbol}
                  type="button"
                  onClick={() => {
                    onSymbolChange(inst.symbol);
                    setSymbolSearchOpen(false);
                    setSymbolQuery('');
                  }}
                  className="w-full min-h-[46px] px-2.5 py-2 text-left active:bg-[#1A1710] flex items-center justify-between text-xs cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AssetLogo symbol={inst.symbol} instrument={inst} size="sm" />
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-[#F5F5F5]">{inst.symbol}</div>
                      <div className="text-[11px] text-[#A6A6A6] truncate">{inst.name}</div>
                    </div>
                  </div>
                  <span className="text-[10px] font-mono text-[#F5D76E] shrink-0">{inst.category}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {mobileTfOpen && (
          <div className="fixed inset-x-2 top-[5.8rem] z-50 border border-[#302719] bg-[#0D0D0D] rounded-2xl p-3 shadow-2xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#F5D76E]">Timeframe</span>
              <button
                type="button"
                aria-label="Close timeframe selector"
                onClick={() => setMobileTfOpen(false)}
                className="w-8 h-8 rounded-lg bg-[#141414] text-[#A6A6A6] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {availableTimeframes.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => {
                    onTimeframeChange(tf);
                    setMobileTfOpen(false);
                  }}
                  className={`min-h-[40px] rounded-xl border font-mono text-xs cursor-pointer ${
                    timeframe === tf
                      ? 'bg-[#D4AF37] border-[#D4AF37] text-[#050505] font-bold'
                      : 'bg-[#050505] border-[#302719] text-[#F5F5F5]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Clean Institutional Desktop Chart Top Bar (md:flex) */}
      <div className="hidden md:flex shrink-0 flex-row flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#0D0D0D] border-b border-[#302719]">
        <div className="flex items-center gap-1.5 flex-wrap w-auto overflow-visible">
          {/* Symbol Selector */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setSymbolSearchOpen((v) => !v)}
              className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] hover:border-[#D4AF37] text-[#F5F5F5] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5 text-[#D4AF37]" />
              <AssetLogo
                symbol={symbol}
                instrument={instruments.find((i) => i.symbol === symbol)}
                size="xs"
              />
              <span className="font-mono">{symbol}</span>
            </button>

            {symbolSearchOpen && (
              <div className="fixed left-2 right-2 top-[7.75rem] md:absolute md:left-0 md:right-auto md:top-10 z-50 md:w-72 border border-[#302719] bg-[#0D0D0D] rounded-lg p-2 shadow-2xl">
                <input
                  type="text"
                  autoFocus
                  value={symbolQuery}
                  onChange={(e) => setSymbolQuery(e.target.value)}
                  placeholder="Search Gold, FX, Crypto, US30, NAS100..."
                  className="w-full h-8 px-2.5 mb-2 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                />
                <div className="max-h-64 overflow-y-auto divide-y divide-[#302719]/70">
                  {filteredInstruments.map((inst) => (
                    <button
                      key={inst.symbol}
                      type="button"
                      onClick={() => {
                        onSymbolChange(inst.symbol);
                        setSymbolSearchOpen(false);
                        setSymbolQuery('');
                      }}
                      className="w-full px-2.5 py-2 text-left hover:bg-[#1A1710] flex items-center justify-between text-xs cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <AssetLogo symbol={inst.symbol} instrument={inst} size="sm" />
                        <div className="min-w-0">
                          <div className="font-mono font-semibold text-[#F5F5F5]">{inst.symbol}</div>
                          <div className="text-[11px] text-[#A6A6A6] truncate">{inst.name}</div>
                        </div>
                      </div>
                      <span className="text-[10px] font-mono text-[#F5D76E] shrink-0">{inst.category}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Dynamic Enabled & Custom Timeframes */}
          <div className="flex items-center gap-0.5 p-0.5 rounded bg-[#050505] border border-[#302719] overflow-x-auto max-w-full shrink-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {availableTimeframes.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`h-6 px-1.5 rounded text-[11px] font-mono transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  timeframe === tf
                    ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                    : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          {!isCursorDrawTool(drawTool) && (
            <button
              type="button"
              onClick={() => {
                setDrawTool('cursor');
                setDraftPoints([]);
                setHoverPoint(null);
              }}
              title="Exit active drawing tool"
              className="h-7 px-2 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/60 text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
            >
              <span className="capitalize">{drawTool.replace(/_/g, ' ')}</span>
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Right Essential Controls: Live Price + Candle Countdown + AI Analysis + Buy/Sell + Alerts + Unified Settings + Fullscreen */}
        <div className="flex items-center gap-1.5 text-xs font-mono shrink-0">
          {displayPrice > 0 && (
            <div className="flex items-center gap-2 px-2.5 py-1 rounded bg-[#050505] border border-[#302719] shrink-0 whitespace-nowrap">
              <span className="text-sm font-bold text-[#F5F5F5] tabular-nums">
                {displayPrice.toFixed(decimals)}
              </span>
              {quote && (
                <span className={quote.change24hPct >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>
                  {quote.change24hPct >= 0 ? '+' : ''}
                  {quote.change24hPct.toFixed(2)}%
                </span>
              )}
              <span className="text-[#302719]">|</span>
              <span
                title={`Islamabad (PKT) Bar Close: ${candleTiming.closesAtPKT}`}
                className="text-[#F5D76E] font-semibold tabular-nums"
              >
                {timeframe} · {candleTiming.countdownText}
              </span>
            </div>
          )}

          <div
            title={`${dataSource || 'Feed'} · Updated ${lastUpdated ? new Date(lastUpdated).toLocaleTimeString() : '—'}`}
            className="hidden 2xl:flex items-center gap-1.5 text-[11px] text-[#A6A6A6] shrink-0 px-1"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                feedStatus === 'LIVE'
                  ? 'bg-[#00D68F]'
                  : feedStatus === 'DELAYED'
                  ? 'bg-[#D4AF37]'
                  : 'bg-[#FF4D5A]'
              }`}
            />
            <span>{feedStatus}</span>
            {latencyMs > 0 && <span>{latencyMs}ms</span>}
          </div>

          <button
            type="button"
            onClick={handleAnalyzeChart}
            disabled={
              aiRunning ||
              Boolean(!isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed)
            }
            title={
              !isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed
                ? runtimePolicy.aiAccess.message
                : customStrategy?.appliedToChart
                ? `Running AI Analysis using Custom Strategy: ${customStrategy.name}`
                : 'Run AH AI Institutional Chart Analysis'
            }
            className={`h-8 px-3 rounded disabled:opacity-50 font-sans text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              customStrategy?.appliedToChart
                ? 'bg-[#00D68F] hover:bg-[#00F0A0] text-[#050505]'
                : 'bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505]'
            }`}
          >
            {!isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed ? (
              <Lock className="w-3.5 h-3.5" />
            ) : aiRunning ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>
              {!isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed
                ? 'AI Locked'
                : aiRunning
                ? 'Analyzing...'
                : 'AI Analysis'}
            </span>
          </button>

          <div className="inline-flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setOrderPanelDir('SELL');
                setOnTapOpen(true);
              }}
              title="Open SELL order panel"
              className="hidden sm:inline-flex h-8 px-2.5 rounded border border-[#FF4D5A]/70 bg-[#FF4D5A]/15 hover:bg-[#FF4D5A] text-[#FF4D5A] hover:text-white font-mono text-[11px] font-bold items-center cursor-pointer transition-colors whitespace-nowrap"
            >
              SELL
            </button>
            <button
              type="button"
              onClick={() => {
                setOrderPanelDir('BUY');
                setOnTapOpen(true);
              }}
              title="Open BUY order panel"
              className="hidden sm:inline-flex h-8 px-2.5 rounded border border-[#00D68F]/70 bg-[#00D68F]/15 hover:bg-[#00D68F] text-[#00D68F] hover:text-[#050505] font-mono text-[11px] font-bold items-center cursor-pointer transition-colors whitespace-nowrap"
            >
              BUY
            </button>
            <div className="sm:hidden">
              <CombinedBuySellButton
                open={onTapOpen}
                onClick={() => setOnTapOpen((v) => !v)}
                size="sm"
              />
            </div>
          </div>

          {aiDrawings.length > 0 && (
            <button
              type="button"
              onClick={handleClearAiDrawings}
              title="Clear AI drawings (keeps manual drawings)"
              className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#FF4D5A] text-[#A6A6A6] hover:text-[#FF4D5A] font-sans text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Clear AI</span>
            </button>
          )}

          {(() => {
            const activeAlertCount = alerts.filter(
              (a) => a.symbol === symbol && a.enabled !== false && a.status === 'ACTIVE'
            ).length;
            return (
              <button
                type="button"
                title="Price Alerts & Custom Sounds"
                onClick={() => {
                  if (desktopSettingsOpen && desktopSettingsTab === 'alerts') {
                    setDesktopSettingsOpen(false);
                  } else {
                    setDesktopSettingsTab('alerts');
                    setDesktopSettingsOpen(true);
                  }
                }}
                className={`h-8 px-2.5 rounded border font-sans text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  desktopSettingsOpen && desktopSettingsTab === 'alerts'
                    ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                    : 'border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5]'
                }`}
              >
                <Bell className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>Alerts</span>
                {activeAlertCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-[#D4AF37] text-[#050505] text-[10px] font-mono font-bold">
                    {activeAlertCount}
                  </span>
                )}
              </button>
            );
          })()}

          <button
            type="button"
            title="Unified Chart Settings (Indicators, Scales, Alerts, Layers, Layouts, Export)"
            onClick={() => setDesktopSettingsOpen((v) => !v)}
            className={`h-8 px-2.5 rounded border font-sans text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              desktopSettingsOpen
                ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-semibold'
                : 'border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5F5F5]'
            }`}
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Chart Settings</span>
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label="Toggle fullscreen chart"
            className="h-8 w-8 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] inline-flex items-center justify-center cursor-pointer shrink-0"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Favorites Quick Drawing Strip (Desktop only — keeps mobile chart clean) */}
      {favoriteTools.length > 0 && (
        <div className="hidden md:flex shrink-0 items-center gap-1 px-3 py-1 bg-[#080808] border-b border-[#302719] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <span className="text-[10px] font-mono uppercase tracking-wider text-[#A6A6A6] mr-1 shrink-0">
            Favorites:
          </span>
          {favoriteTools.map((ft) => {
            const opt = ALL_TOOL_OPTIONS.find((o) => o.id === ft);
            if (!opt) return null;
            const FIcon = opt.icon;
            const active = drawTool === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                title={opt.label}
                onClick={() => {
                  setDrawTool(opt.id);
                  setDraftPoints([]);
                  setHoverPoint(null);
                  if (!isCursorDrawTool(opt.id)) setSelectedDrawingId(null);
                }}
                className={`h-6 px-2 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#D4AF37] text-[#050505] font-semibold'
                    : 'text-[#A6A6A6] hover:text-[#F5D76E] hover:bg-[#1A1710]'
                }`}
              >
                <FIcon className="w-3 h-3" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Chart Replay Control Strip */}
      {replayActive && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#111111] border-b border-[#D4AF37]/40 text-xs font-mono">
          <div className="flex items-center gap-2">
            <span className="text-[#D4AF37] font-semibold">CHART REPLAY</span>
            <button
              type="button"
              onClick={() => setReplayPlaying((p) => !p)}
              className="h-6 px-2 rounded bg-[#D4AF37] text-[#050505] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              {replayPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{replayPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setReplayPlaying(false);
                setReplayIndex((i) => Math.min(candles.length, i + 1));
              }}
              className="h-6 px-2 rounded border border-[#302719] bg-[#080808] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
            >
              <SkipForward className="w-3 h-3" />
              <span>Step +1</span>
            </button>
            <div className="flex items-center gap-1">
              {([1, 2, 5] as const).map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setReplaySpeed(spd)}
                  className={`h-6 px-1.5 rounded text-[11px] cursor-pointer ${
                    replaySpeed === spd
                      ? 'bg-[#D4AF37]/25 text-[#F5D76E] border border-[#D4AF37]'
                      : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-1 max-w-sm">
            <input
              type="range"
              min={20}
              max={Math.max(20, candles.length)}
              value={Math.min(candles.length, Math.max(20, replayIndex))}
              onChange={(e) => {
                setReplayPlaying(false);
                setReplayIndex(Number(e.target.value));
              }}
              className="flex-1 accent-[#D4AF37] cursor-pointer"
            />
            <span className="text-[11px] text-[#A6A6A6] tabular-nums">
              {displayedCandles.length}/{candles.length}
            </span>
            <button
              type="button"
              onClick={handleToggleReplay}
              className="h-6 px-2 rounded border border-[#302719] text-[#FF4D5A] hover:border-[#FF4D5A] cursor-pointer"
            >
              Exit
            </button>
          </div>
        </div>
      )}

      {/* Active Signal Plot Summary / SL Hit Honest Notification Strip */}
      {activeSignal && activeSignal.symbol === symbol && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#0D0D0D] border-b border-[#302719] text-[11px] font-mono">
          {activeSignal.status === 'SL_HIT' ? (
            <div className="flex flex-wrap items-center gap-2.5 text-[#FF4D5A]">
              <span className="font-semibold">{activeSignal.tradeCode}</span>
              <span className="font-sans">
                {activeSignal.slApologyMessage ||
                  "AH AI Trading Assistant — STOP LOSS HIT: I'm sorry. Our trade setup has reached its Stop Loss. The trade is closed, and the loss has been recorded in your trading history. We will reassess the market before suggesting another setup."}
              </span>
            </div>
          ) : activeSignal.direction === 'NO_TRADE' ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-semibold text-[#D4AF37]">{activeSignal.tradeCode}</span>
              <span className="text-[#F5D76E] font-semibold">
                {activeSignal.dominantDirection || ((activeSignal.bearishScore ?? 0) > (activeSignal.bullishScore ?? 0) ? 'SELL' : 'BUY')}
              </span>
              <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F5D76E] text-[10px] font-semibold">
                {activeSignal.executionStatus || 'PENDING CONFIRMATION'}
              </span>
              <span className="text-[#A6A6A6] font-sans truncate max-w-2xl">
                {activeSignal.analysisSummary}
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-semibold text-[#D4AF37]">{activeSignal.tradeCode}</span>
              <span
                className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                  activeSignal.direction === 'LONG'
                    ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                    : 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                }`}
              >
                {activeSignal.direction === 'LONG' ? 'BUY' : 'SELL'}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                  activeSignal.executionStatus === 'CONFIRMED'
                    ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                    : activeSignal.executionStatus === 'RISK BLOCKED' || activeSignal.executionStatus === 'INVALID PRICE'
                    ? 'border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                    : 'border-[#D4AF37]/50 bg-[#D4AF37]/10 text-[#F5D76E]'
                }`}
              >
                {activeSignal.executionStatus ||
                  (activeSignal.confirmationStatus === 'CONFIRMED BUY' || activeSignal.confirmationStatus === 'CONFIRMED SELL'
                    ? 'CONFIRMED'
                    : 'PENDING CONFIRMATION')}
              </span>
              <span className="text-[#F5D76E]">Entry {activeSignal.entry}</span>
              <span className="text-[#FF4D5A]">
                SL {activeSignal.management?.effectiveStopLoss ?? activeSignal.stopLoss}
              </span>
              <span className="text-[#00D68F]">TP1 {activeSignal.tp1}</span>
              <span className="text-[#00D68F]">TP2 {activeSignal.tp2}</span>
              <span className="text-[#00D68F]">TP3 {activeSignal.tp3}</span>
              <span className="text-[#F5F5F5]">R:R 1:{activeSignal.riskReward}</span>
              {typeof activeSignal.confidenceScore === 'number' && (
                <span className="text-[#F5D76E]">{activeSignal.confidenceScore}% Conf</span>
              )}
              <span className="text-[#A6A6A6]">Status: {activeSignal.status}</span>
            </div>
          )}
          <button
            type="button"
            onClick={handleClearAiDrawings}
            className="text-[#A6A6A6] hover:text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Clear</span>
          </button>
        </div>
      )}

      {/* Main Chart (+ Optional Multi-Chart Panes) & Left Drawing Rail (Desktop only — mobile accesses drawings in Settings) */}
      <div className="flex-1 flex h-full min-h-0 relative overflow-hidden">
        <div className="hidden md:flex h-full min-h-0 shrink-0">
        <ChartDrawingToolbar
          drawTool={drawTool}
          onSelectTool={(t) => {
            setDrawTool(t);
            setActiveCustomToolKey(null);
            setDraftPoints([]);
            setHoverPoint(null);
            setTextModal(null);
            dragCreateStartRef.current = null;
            if (!isCursorDrawTool(t)) setSelectedDrawingId(null);
          }}
          selectedIconGlyph={selectedIconGlyph}
          onSelectIconGlyph={setSelectedIconGlyph}
          drawColor={drawColor}
          onSelectColor={setDrawColor}
          magnetMode={magnetMode}
          onToggleMagnet={() => setMagnetMode((v) => !v)}
          stayInDrawing={stayInDrawing}
          onToggleStayInDrawing={() => setStayInDrawing((v) => !v)}
          lockAllDrawings={lockAllDrawings}
          onToggleLockAll={() => setLockAllDrawings((v) => !v)}
          hideAllDrawings={hideAllDrawings}
          onToggleHideAll={() => setHideAllDrawings((v) => !v)}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          onUndo={handleUndo}
          onRedo={handleRedo}
          hasSelectedDrawing={Boolean(selectedDrawingId || selectedDrawingIds.length > 0)}
          onDeleteSelected={() => {
            const toDel = selectedDrawingIds.length > 0 ? [...selectedDrawingIds] : selectedDrawingId ? [selectedDrawingId] : [];
            toDel.forEach((did) => deleteDrawingById(did));
          }}
          onDeleteAllManual={() => {
            commitManualDrawings(() => []);
            setDraftPoints([]);
            setHoverPoint(null);
            setBrushPoints([]);
            setSelectedDrawingId(null);
            setSelectedDrawingIds([]);
            setPropertiesPanelOpen(false);
          }}
          favoriteTools={favoriteTools}
          onToggleFavorite={handleToggleFavoriteTool}
          onOpenDefaultsModal={() => setDefaultsModalOpen(true)}
          drawingToolsEnabled={runtimePolicy?.toolsAndIndicators?.drawingToolsEnabled ?? true}
          disabledTools={runtimePolicy?.toolsAndIndicators?.disabledTools || []}
          lockedTools={runtimePolicy?.toolsAndIndicators?.lockedTools || []}
          hasPremiumUnlock={hasPremiumUnlock && rrrFeatureAllowed && advChartFeatureAllowed}
          publishedCustomTools={publishedCustomTools}
          activeCustomToolKey={activeCustomToolKey}
          onSelectCustomTool={(tool) => {
            setActiveCustomToolKey(tool.key);
            setDrawTool('custom_tool');
            setDraftPoints([]);
            setHoverPoint(null);
            setTextModal(null);
            dragCreateStartRef.current = null;
            setSelectedDrawingId(null);
          }}
        />
        </div>

        <div
          className={`flex-1 min-w-0 min-h-0 h-full grid ${
            layoutCount === 1
              ? 'grid-cols-1 grid-rows-1'
              : layoutCount === 2
              ? 'grid-cols-1 lg:grid-cols-2 gap-1 p-1 bg-[#080808]'
              : 'grid-cols-1 md:grid-cols-2 grid-rows-2 gap-1 p-1 bg-[#080808]'
          }`}
        >
          {/* Primary Interactive Chart Viewport */}
          <div
            ref={chartStageRef}
            onMouseDownCapture={(e) => {
              if (contextMenu && e.button === 0) setContextMenu(null);
              handleViewportMouseDownCapture(e);
            }}
            onMouseMoveCapture={handleViewportMouseMoveCapture}
            onMouseUpCapture={finishDrawingDrag}
            onPointerDownCapture={(e) => {
              if (e.pointerType === 'mouse') return;
              activeTouchIdsRef.current.add(e.pointerId);
              // Two-finger gesture -> yield immediately to chart pinch-zoom
              if (activeTouchIdsRef.current.size > 1) {
                if (dragStateRef.current) {
                  activeTouchPointerIdRef.current = null;
                  finishDrawingDrag();
                }
                return;
              }
              if (contextMenu) setContextMenu(null);
              const targetEl = e.target as HTMLElement | null;
              if (targetEl?.closest('button, input, textarea, select, [role="slider"]')) {
                return;
              }
              const hitStarted = handleViewportMouseDownCapture(e, { isTouch: true });
              if (hitStarted && dragStateRef.current) {
                activeTouchPointerIdRef.current = e.pointerId;
                try {
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                } catch {
                  // Ignore capture failure on unsupported pointers
                }
              }
            }}
            onPointerMoveCapture={(e) => {
              if (e.pointerType === 'mouse') return;
              if (activeTouchPointerIdRef.current !== e.pointerId) return;
              if (!dragStateRef.current && !marqueeStartRef.current) return;
              handleViewportMouseMoveCapture(e);
            }}
            onPointerUpCapture={(e) => {
              if (e.pointerType === 'mouse') return;
              activeTouchIdsRef.current.delete(e.pointerId);
              if (activeTouchPointerIdRef.current === e.pointerId) {
                try {
                  if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // Ignore release error
                }
                activeTouchPointerIdRef.current = null;
                finishDrawingDrag();
              }
            }}
            onPointerCancelCapture={(e) => {
              if (e.pointerType === 'mouse') return;
              activeTouchIdsRef.current.delete(e.pointerId);
              if (activeTouchPointerIdRef.current === e.pointerId) {
                activeTouchPointerIdRef.current = null;
                dragStateRef.current = null;
                setIsDraggingDrawing(false);
                setChartNavigationEnabled(true);
              }
            }}
            onWheelCapture={handleViewportWheelCapture}
            onDoubleClick={handleViewportDoubleClick}
            onContextMenu={handleViewportContextMenu}
            className={`relative w-full h-full min-w-0 min-h-0 overflow-hidden ${
              isDraggingDrawing ? 'touch-none' : ''
            } ${
              layoutCount > 1 ? 'border border-[#D4AF37]/40 rounded' : ''
            } ${
              isCursorDrawTool(drawTool) && (isDraggingDrawing || hoveredDrawingId)
                ? 'cursor-grab'
                : drawTool === 'cursor_dot'
                ? 'cursor-cell'
                : drawTool === 'cursor_arrow'
                ? 'cursor-default'
                : drawTool === 'crosshair'
                ? 'cursor-crosshair'
                : ''
            }`}
          >
            {loading && candles.length === 0 && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#050505]/90 text-xs font-mono text-[#A6A6A6]">
                Connecting to Market Feed for {symbol} ({timeframe})...
              </div>
            )}
            {error && candles.length === 0 && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#050505]/95 px-6 text-center">
                <p className="text-sm text-[#FF4D5A] font-medium">
                  Provider Temporarily Unavailable — {error}
                </p>
                <button
                  type="button"
                  onClick={fetchCandles}
                  className="mt-3 h-8 px-4 rounded bg-[#D4AF37] text-[#050505] text-xs font-semibold cursor-pointer"
                >
                  Reconnecting to Provider
                </button>
              </div>
            )}
            {aiError && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-lg w-[92%] rounded border border-[#FF4D5A]/60 bg-[#1A0D10]/95 px-3 py-2 flex items-center justify-between gap-2 text-xs shadow-lg">
                <span className="text-[#FF8A93]">{aiError}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleAnalyzeChart}
                    className="px-2 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-semibold cursor-pointer"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiError('')}
                    className="p-0.5 text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* TradingView-Style Clickable Active Indicators Legend (Click any indicator to edit its colours & settings) */}
            {(() => {
              const activeItems: Array<{
                key: keyof ChartIndicatorsState;
                label: string;
                color: string;
              }> = [
                ...(indicators.ema8 && isBuiltInIndicatorAllowed('ema8') ? [{ key: 'ema8' as const, label: `EMA ${indicatorSettings.ema8Period}`, color: indicatorSettings.ema8Color || DEFAULT_INDICATOR_COLORS.ema8Color }] : []),
                ...(indicators.ema13 && isBuiltInIndicatorAllowed('ema13') ? [{ key: 'ema13' as const, label: `EMA ${indicatorSettings.ema13Period}`, color: indicatorSettings.ema13Color || DEFAULT_INDICATOR_COLORS.ema13Color }] : []),
                ...(indicators.ema20 && isBuiltInIndicatorAllowed('ema20') ? [{ key: 'ema20' as const, label: `EMA ${indicatorSettings.ema20Period}`, color: indicatorSettings.ema20Color || DEFAULT_INDICATOR_COLORS.ema20Color }] : []),
                ...(indicators.ema50 && isBuiltInIndicatorAllowed('ema50') ? [{ key: 'ema50' as const, label: `EMA ${indicatorSettings.ema50Period}`, color: indicatorSettings.ema50Color || DEFAULT_INDICATOR_COLORS.ema50Color }] : []),
                ...(indicators.ema100 && isBuiltInIndicatorAllowed('ema100') ? [{ key: 'ema100' as const, label: `EMA ${indicatorSettings.ema100Period}`, color: indicatorSettings.ema100Color || DEFAULT_INDICATOR_COLORS.ema100Color }] : []),
                ...(indicators.ema200 && isBuiltInIndicatorAllowed('ema200') ? [{ key: 'ema200' as const, label: `EMA ${indicatorSettings.ema200Period}`, color: indicatorSettings.ema200Color || DEFAULT_INDICATOR_COLORS.ema200Color }] : []),
                ...(indicators.ema500 && isBuiltInIndicatorAllowed('ema500') ? [{ key: 'ema500' as const, label: `EMA ${indicatorSettings.ema500Period}`, color: indicatorSettings.ema500Color || DEFAULT_INDICATOR_COLORS.ema500Color }] : []),
                ...(indicators.bollinger && isBuiltInIndicatorAllowed('bollinger') ? [{ key: 'bollinger' as const, label: `BB (${indicatorSettings.bbPeriod}, ${indicatorSettings.bbStdDev})`, color: indicatorSettings.bbUpperColor || DEFAULT_INDICATOR_COLORS.bbUpperColor }] : []),
                ...(indicators.supertrend && isBuiltInIndicatorAllowed('supertrend') ? [{ key: 'supertrend' as const, label: `Supertrend (${indicatorSettings.supertrendPeriod}, ${indicatorSettings.supertrendMult})`, color: indicatorSettings.supertrendBullColor || DEFAULT_INDICATOR_COLORS.supertrendBullColor }] : []),
                ...(indicators.vwap && isBuiltInIndicatorAllowed('vwap') ? [{ key: 'vwap' as const, label: 'VWAP', color: indicatorSettings.vwapColor || DEFAULT_INDICATOR_COLORS.vwapColor }] : []),
                ...(indicators.rsi && isBuiltInIndicatorAllowed('rsi') ? [{ key: 'rsi' as const, label: `RSI (${indicatorSettings.rsiPeriod})`, color: indicatorSettings.rsiColor || DEFAULT_INDICATOR_COLORS.rsiColor }] : []),
                ...(indicators.macd && isBuiltInIndicatorAllowed('macd') ? [{ key: 'macd' as const, label: `MACD (${indicatorSettings.macdFast},${indicatorSettings.macdSlow},${indicatorSettings.macdSignal})`, color: indicatorSettings.macdLineColor || DEFAULT_INDICATOR_COLORS.macdLineColor }] : []),
                ...(indicators.atr && isBuiltInIndicatorAllowed('atr') ? [{ key: 'atr' as const, label: `ATR (${indicatorSettings.atrPeriod})`, color: indicatorSettings.atrColor || DEFAULT_INDICATOR_COLORS.atrColor }] : []),
                ...(indicators.volume && isBuiltInIndicatorAllowed('volume') ? [{ key: 'volume' as const, label: `Vol + SMA ${indicatorSettings.volumeSmaPeriod}`, color: indicatorSettings.volumeUpColor || DEFAULT_INDICATOR_COLORS.volumeUpColor }] : []),
              ];
              const activeCustomItems = publishedCustomIndicators.filter((ind) => {
                if (ind.enabled === false) return false;
                const isLocked = ind.lockedForUser || (ind.accessTier === 'LOCK_AH' && !hasPremiumUnlock);
                if (isLocked) return false;
                const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
                return pref.enabled;
              });
              if (activeItems.length === 0 && activeCustomItems.length === 0) return null;
              return (
                <div
                  onMouseDown={(e) => e.stopPropagation()}
                  className="hidden md:flex pointer-events-auto absolute top-2 left-2 z-20 flex-wrap items-center gap-1 max-w-[calc(100%-88px)]"
                >
                  {activeItems.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveIndicatorModal(item.key);
                      }}
                      title={`Click to customize ${item.label} colour & settings`}
                      className={`h-5 px-1.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer backdrop-blur-sm transition-colors ${
                        activeIndicatorModal === item.key
                          ? 'border-[#D4AF37] bg-[#1A1710]/95 text-[#F5D76E]'
                          : 'border-[#302719]/80 bg-[#0D0D0D]/80 hover:border-[#D4AF37] text-[#E5E5E5]'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span>{item.label}</span>
                    </button>
                  ))}
                  {activeCustomItems.map((ind) => {
                    const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
                    const errMsg = customIndicatorErrors[ind.key];
                    return (
                      <button
                        key={`custom-${ind.id}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingCustomIndKey(ind.key);
                        }}
                        title={errMsg ? `${ind.name}: ${errMsg}` : `Click to customize ${ind.name}`}
                        className={`h-5 px-1.5 rounded border text-[10px] font-mono inline-flex items-center gap-1 cursor-pointer backdrop-blur-sm transition-colors ${
                          editingCustomIndKey === ind.key
                            ? 'border-[#D4AF37] bg-[#1A1710]/95 text-[#F5D76E]'
                            : errMsg
                            ? 'border-[#FF4D5A]/70 bg-[#1A0D10]/85 text-[#FF8A93]'
                            : 'border-[#D4AF37]/40 bg-[#0D0D0D]/85 hover:border-[#D4AF37] text-[#F5D76E]'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: pref.style.color || DEFAULT_GOLDEN_INDICATOR_STYLE.color }}
                        />
                        <span>{pref.style.labelText || ind.name}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })()}

            {/* Selected Drawing Property Bar */}
            {selectedDrawing && isCursorDrawTool(drawTool) && (
              <SelectedDrawingPropertyBar
                drawing={selectedDrawing}
                selectedCount={selectedDrawingsList.length || 1}
                onUpdate={(patch) => {
                  const targetIds =
                    selectedDrawingsList.length > 1
                      ? selectedDrawingsList.map((d) => d.id)
                      : [selectedDrawing.id];
                  updateDrawingsByIds(targetIds, patch);
                }}
                onDelete={() => {
                  const targetIds =
                    selectedDrawingsList.length > 1
                      ? selectedDrawingsList.map((d) => d.id)
                      : [selectedDrawing.id];
                  targetIds.forEach((did) => deleteDrawingById(did));
                }}
                onClone={() => handleCloneDrawing(selectedDrawing.id)}
                onOpenProperties={openPropertiesPanelWithUndo}
                onCopyStyle={() => handleCopyStyle(selectedDrawing)}
                onPasteStyle={() =>
                  handlePasteStyle(
                    selectedDrawingsList.length > 1
                      ? selectedDrawingsList.map((d) => d.id)
                      : [selectedDrawing.id]
                  )
                }
                canPasteStyle={Boolean(copiedStyle)}
                onSaveAsDefault={() => handleSaveDrawingAsDefault(selectedDrawing)}
                onBringToFront={() =>
                  handleBringToFront(
                    selectedDrawingsList.length > 1
                      ? selectedDrawingsList.map((d) => d.id)
                      : [selectedDrawing.id]
                  )
                }
                onSendToBack={() =>
                  handleSendToBack(
                    selectedDrawingsList.length > 1
                      ? selectedDrawingsList.map((d) => d.id)
                      : [selectedDrawing.id]
                  )
                }
                onOpenRREditor={() => openRREditorForDrawing(selectedDrawing)}
                onOpenSLEditor={() => openSLEditorForDrawing(selectedDrawing)}
                onOpenTPEditor={() => openTPEditorForDrawing(selectedDrawing)}
                onSnapSessionLevel={() => handleSnapSessionLevel(selectedDrawing)}
                candles={displayedCandles}
                decimals={decimals}
                instrument={activeInst}
                technical={technical}
                defaultBalance={accountBalance}
                onSaveToolLayout={() => openSaveLayoutModal('SELECTED_TOOL', selectedDrawing)}
              />
            )}

            {/* Object Manager Drawer */}
            <ChartObjectManagerModal
              open={objectManagerOpen}
              onClose={() => setObjectManagerOpen(false)}
              drawings={combinedDrawings}
              selectedDrawingId={selectedDrawingId}
              selectedDrawingIds={selectedDrawingIds}
              decimals={decimals}
              onSelectDrawing={(id) => {
                setSelectedDrawingId(id);
                setSelectedDrawingIds([id]);
                setDrawTool('cursor');
              }}
              onUpdateDrawing={updateDrawingById}
              onDeleteDrawing={deleteDrawingById}
              onCloneDrawing={handleCloneDrawing}
              onMoveDrawingLayer={moveDrawingLayer}
              onOpenProperties={(d) => {
                setSelectedDrawingId(d.id);
                setSelectedDrawingIds([d.id]);
                openPropertiesPanelWithUndo();
              }}
              onEditDrawing={(d) => {
                if (d.type === 'sl_tool') openSLEditorForDrawing(d);
                else if (d.type === 'tp_tool') openTPEditorForDrawing(d);
                else openRREditorForDrawing(d);
              }}
              onClearManual={() => {
                commitManualDrawings(() => []);
                setSelectedDrawingId(null);
                setSelectedDrawingIds([]);
                setPropertiesPanelOpen(false);
              }}
            />

            {/* Right-Click Chart & Drawing Context Menu */}
            {contextMenu && (
              <div
                style={{ left: contextMenu.x, top: contextMenu.y }}
                onClick={(e) => e.stopPropagation()}
                className="absolute z-50 w-52 rounded border border-[#D4AF37]/80 bg-[#0D0D0D]/98 shadow-2xl p-1 text-xs font-mono space-y-0.5"
              >
                {(() => {
                  const ctxDrawing = contextMenu.drawingId
                    ? combinedDrawings.find((d) => d.id === contextMenu.drawingId) || null
                    : null;
                  if (!ctxDrawing) {
                    return (
                      <>
                        {clipboardDrawingCount > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              handlePasteCopiedDrawings();
                              setContextMenu(null);
                            }}
                            className="w-full px-2.5 py-1.5 rounded text-left text-[#00D68F] hover:bg-[#1A1710] cursor-pointer font-semibold"
                          >
                            Paste Drawing ({clipboardDrawingCount})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setMagnetMode((v) => !v);
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] hover:text-[#F5D76E] cursor-pointer"
                        >
                          {magnetMode ? 'Disable Magnet Snap' : 'Enable Magnet Snap'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setHideAllDrawings((v) => !v);
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] hover:text-[#F5D76E] cursor-pointer"
                        >
                          {hideAllDrawings ? 'Show All Drawings' : 'Hide All Drawings'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setObjectManagerOpen(true);
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] hover:text-[#F5D76E] cursor-pointer"
                        >
                          Open Object Manager
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDefaultsModalOpen(true);
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#F5D76E] hover:bg-[#1A1710] cursor-pointer"
                        >
                          Global Tool Defaults
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            handleResetView();
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] hover:text-[#F5D76E] cursor-pointer"
                        >
                          Reset Chart View
                        </button>
                      </>
                    );
                  }
                  const isRRType =
                    ctxDrawing.type === 'long_pos' ||
                    ctxDrawing.type === 'short_pos' ||
                    ctxDrawing.type === 'rr_tool' ||
                    ctxDrawing.type === 'entry_sl_tp';
                  return (
                    <>
                      <div className="px-2.5 py-1 text-[10px] text-[#F5D76E] border-b border-[#302719] truncate">
                        {ctxDrawing.label || getDefaultDrawingLabel(ctxDrawing.type)}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDrawingId(ctxDrawing.id);
                          setSelectedDrawingIds((prev) => (prev.includes(ctxDrawing.id) ? prev : [ctxDrawing.id]));
                          openPropertiesPanelWithUndo();
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#F5D76E] hover:bg-[#1A1710] cursor-pointer font-semibold"
                      >
                        Properties / Style...
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDrawingId(ctxDrawing.id);
                          setSelectedDrawingIds([ctxDrawing.id]);
                          openSaveLayoutModal('SELECTED_TOOL', ctxDrawing);
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#38BDF8] hover:bg-[#1A1710] cursor-pointer"
                      >
                        Save Selected Tool Layout...
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDrawingId(ctxDrawing.id);
                          setSelectedDrawingIds([ctxDrawing.id]);
                          openTextEditorForDrawing(
                            ctxDrawing,
                            contextMenu.screenPt?.x ?? 240,
                            contextMenu.screenPt?.y ?? 180
                          );
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                      >
                        Add / Edit Text...
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          handleCopySelectedDrawings([ctxDrawing.id]);
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                      >
                        Copy (Ctrl+C)
                      </button>
                      {clipboardDrawingCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            handlePasteCopiedDrawings();
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#00D68F] hover:bg-[#1A1710] cursor-pointer"
                        >
                          Paste (Ctrl+V)
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          handleCloneDrawing(ctxDrawing.id);
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                      >
                        Duplicate (Ctrl+D)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          handleCopyStyle(ctxDrawing);
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                      >
                        Copy Style
                      </button>
                      {copiedStyle && (
                        <button
                          type="button"
                          onClick={() => {
                            handlePasteStyle([ctxDrawing.id]);
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#00D68F] hover:bg-[#1A1710] cursor-pointer"
                        >
                          Paste Style
                        </button>
                      )}
                      {(isRRType || ctxDrawing.type === 'sl_tool' || ctxDrawing.type === 'tp_tool') && (
                        <button
                          type="button"
                          onClick={() => {
                            if (ctxDrawing.type === 'sl_tool') openSLEditorForDrawing(ctxDrawing);
                            else if (ctxDrawing.type === 'tp_tool') openTPEditorForDrawing(ctxDrawing);
                            else openRREditorForDrawing(ctxDrawing);
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#F5D76E] hover:bg-[#1A1710] cursor-pointer"
                        >
                          Edit Levels / Settings
                        </button>
                      )}
                      {isIctOrSmcToolType(ctxDrawing.type) && (
                        <button
                          type="button"
                          onClick={() => {
                            updateDrawingById(ctxDrawing.id, {
                              structureState: ctxDrawing.structureState === 'POSSIBLE' ? 'CONFIRMED' : 'POSSIBLE',
                            });
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#00D68F] hover:bg-[#1A1710] cursor-pointer"
                        >
                          Mark {ctxDrawing.structureState === 'POSSIBLE' ? 'CONFIRMED' : 'POSSIBLE'}
                        </button>
                      )}
                      {isSessionRefToolType(ctxDrawing.type) && (
                        <button
                          type="button"
                          onClick={() => {
                            handleSnapSessionLevel(ctxDrawing);
                            setContextMenu(null);
                          }}
                          className="w-full px-2.5 py-1.5 rounded text-left text-[#F5D76E] hover:bg-[#1A1710] cursor-pointer"
                        >
                          Snap Actual Session Level
                        </button>
                      )}
                      {!ctxDrawing.isAiGenerated && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              handleBringToFront([ctxDrawing.id]);
                              setContextMenu(null);
                            }}
                            className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                          >
                            Bring to Front
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              moveDrawingLayer(ctxDrawing.id, 'up');
                              setContextMenu(null);
                            }}
                            className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                          >
                            Bring Forward
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              moveDrawingLayer(ctxDrawing.id, 'down');
                              setContextMenu(null);
                            }}
                            className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                          >
                            Send Backward
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              handleSendToBack([ctxDrawing.id]);
                              setContextMenu(null);
                            }}
                            className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                          >
                            Send to Back
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          updateDrawingById(ctxDrawing.id, { locked: !ctxDrawing.locked });
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                      >
                        {ctxDrawing.locked ? 'Unlock Drawing' : 'Lock Drawing'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          updateDrawingById(ctxDrawing.id, { hidden: !ctxDrawing.hidden });
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#F5F5F5] hover:bg-[#1A1710] cursor-pointer"
                      >
                        {ctxDrawing.hidden ? 'Show Drawing' : 'Hide Drawing'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          deleteDrawingById(ctxDrawing.id);
                          setContextMenu(null);
                        }}
                        className="w-full px-2.5 py-1.5 rounded text-left text-[#FF4D5A] hover:bg-[#FF4D5A]/15 cursor-pointer"
                      >
                        Delete Drawing
                      </button>
                    </>
                  );
                })()}
              </div>
            )}

            {/* Double-click / RRR Settings Editor Modal (Levels, Capital, & Live Custom Colours) */}
            {rrEditor && (
              <form
                onSubmit={handleSaveRREditor}
                className="absolute top-12 left-1/2 -translate-x-1/2 z-40 w-[390px] max-w-[94vw] max-h-[82vh] overflow-y-auto rounded-lg border border-[#D4AF37] bg-[#0D0D0D] p-3.5 shadow-2xl space-y-2.5 text-xs font-mono"
              >
                <div className="flex items-center justify-between border-b border-[#302719] pb-1.5 gap-2">
                  <span className="font-semibold text-[#F5D76E]">RRR Tool Settings</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDrawingId(rrEditor.id);
                        setSelectedDrawingIds([rrEditor.id]);
                        setRrEditor(null);
                        openPropertiesPanelWithUndo();
                      }}
                      className="px-2 py-0.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] text-[#F5D76E] cursor-pointer"
                    >
                      All Properties
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelRREditor}
                      className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleRREditorStyleChange({ side: 'LONG' })}
                    className={`h-7 rounded border font-semibold cursor-pointer ${
                      rrEditor.side === 'LONG'
                        ? 'border-[#00D68F] bg-[#00D68F]/20 text-[#00D68F]'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    LONG
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRREditorStyleChange({ side: 'SHORT' })}
                    className={`h-7 rounded border font-semibold cursor-pointer ${
                      rrEditor.side === 'SHORT'
                        ? 'border-[#FF4D5A] bg-[#FF4D5A]/20 text-[#FF4D5A]'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    SHORT
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Entry</span>
                    <input
                      type="number"
                      step="any"
                      value={rrEditor.entry}
                      onChange={(e) => setRrEditor((p) => (p ? { ...p, entry: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#FF4D5A]">Stop Loss</span>
                    <input
                      type="number"
                      step="any"
                      value={rrEditor.sl}
                      onChange={(e) => setRrEditor((p) => (p ? { ...p, sl: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#00D68F]">TP1</span>
                    <input
                      type="number"
                      step="any"
                      value={rrEditor.tp1}
                      onChange={(e) => setRrEditor((p) => (p ? { ...p, tp1: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#00D68F]">TP2</span>
                    <input
                      type="number"
                      step="any"
                      value={rrEditor.tp2}
                      onChange={(e) => setRrEditor((p) => (p ? { ...p, tp2: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#00D68F]">TP3</span>
                    <input
                      type="number"
                      step="any"
                      value={rrEditor.tp3}
                      onChange={(e) => setRrEditor((p) => (p ? { ...p, tp3: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Balance ($)</span>
                    <input
                      type="number"
                      min={1}
                      step="any"
                      value={rrEditor.accountBalance}
                      onChange={(e) => setRrEditor((p) => (p ? { ...p, accountBalance: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Risk (%)</span>
                    <input
                      type="number"
                      min={0.1}
                      max={100}
                      step={0.25}
                      value={rrEditor.riskPct}
                      onChange={(e) => setRrEditor((p) => (p ? { ...p, riskPct: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                </div>

                {/* Live RRR Colour Customization */}
                <div className="border-t border-[#302719] pt-2 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] uppercase tracking-wider text-[#F5D76E]">
                      R:R Tool Colours (Live Chart Preview)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const base = rrEditor.side === 'SHORT' ? '#FF4D5A' : '#00D68F';
                        handleRREditorStyleChange({
                          color: base,
                          rrEntryColor: base,
                          rrSlColor: '#FF4D5A',
                          rrTpColor: '#00D68F',
                          rrRiskFillColor: '#FF4D5A',
                          rrRewardFillColor: '#00D68F',
                          rrRiskFillOpacity: 0.16,
                          rrRewardFillOpacity: 0.16,
                          rrBadgeBgColor: '#090909',
                          rrBadgeBorderColor: base,
                          rrTextColor: '#F5F5F5',
                        });
                      }}
                      className="text-[10px] text-[#A6A6A6] hover:text-[#F5D76E] cursor-pointer"
                    >
                      Reset Colours
                    </button>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 text-[10px] text-[#A6A6A6]">
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>Entry</span>
                      <input
                        type="color"
                        value={rrEditor.rrEntryColor}
                        onChange={(e) =>
                          handleRREditorStyleChange({ color: e.target.value, rrEntryColor: e.target.value })
                        }
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>SL Line</span>
                      <input
                        type="color"
                        value={rrEditor.rrSlColor}
                        onChange={(e) => handleRREditorStyleChange({ rrSlColor: e.target.value })}
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>TP Line</span>
                      <input
                        type="color"
                        value={rrEditor.rrTpColor}
                        onChange={(e) => handleRREditorStyleChange({ rrTpColor: e.target.value })}
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>Text</span>
                      <input
                        type="color"
                        value={rrEditor.rrTextColor}
                        onChange={(e) => handleRREditorStyleChange({ rrTextColor: e.target.value })}
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>Risk Fill</span>
                      <input
                        type="color"
                        value={rrEditor.rrRiskFillColor}
                        onChange={(e) => handleRREditorStyleChange({ rrRiskFillColor: e.target.value })}
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>Profit Fill</span>
                      <input
                        type="color"
                        value={rrEditor.rrRewardFillColor}
                        onChange={(e) => handleRREditorStyleChange({ rrRewardFillColor: e.target.value })}
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>Badge BG</span>
                      <input
                        type="color"
                        value={rrEditor.rrBadgeBgColor}
                        onChange={(e) => handleRREditorStyleChange({ rrBadgeBgColor: e.target.value })}
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                    <label className="flex flex-col items-center gap-1 p-1 rounded bg-[#050505] border border-[#302719] cursor-pointer">
                      <span>Border</span>
                      <input
                        type="color"
                        value={rrEditor.rrBadgeBorderColor}
                        onChange={(e) => handleRREditorStyleChange({ rrBadgeBorderColor: e.target.value })}
                        className="w-full h-5 bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[10px] text-[#A6A6A6]">
                    <label className="space-y-0.5">
                      <div className="flex justify-between">
                        <span>Risk Opacity</span>
                        <span className="text-[#F5F5F5]">{Math.round(rrEditor.rrRiskFillOpacity * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.02}
                        max={0.65}
                        step={0.02}
                        value={rrEditor.rrRiskFillOpacity}
                        onChange={(e) =>
                          handleRREditorStyleChange({ rrRiskFillOpacity: Number(e.target.value) })
                        }
                        className="w-full accent-[#FF4D5A]"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <div className="flex justify-between">
                        <span>Profit Opacity</span>
                        <span className="text-[#F5F5F5]">{Math.round(rrEditor.rrRewardFillOpacity * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.02}
                        max={0.65}
                        step={0.02}
                        value={rrEditor.rrRewardFillOpacity}
                        onChange={(e) =>
                          handleRREditorStyleChange({ rrRewardFillOpacity: Number(e.target.value) })
                        }
                        className="w-full accent-[#00D68F]"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[10px] text-[#A6A6A6]">
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rrEditor.showPriceLevels}
                        onChange={(e) => handleRREditorStyleChange({ showPriceLevels: e.target.checked })}
                        className="accent-[#D4AF37]"
                      />
                      <span>Price Levels</span>
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rrEditor.showMeasurements}
                        onChange={(e) => handleRREditorStyleChange({ showMeasurements: e.target.checked })}
                        className="accent-[#D4AF37]"
                      />
                      <span>R:R Stats</span>
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={rrEditor.showLabel}
                        onChange={(e) => handleRREditorStyleChange({ showLabel: e.target.checked })}
                        className="accent-[#D4AF37]"
                      />
                      <span>Labels</span>
                    </label>
                  </div>
                </div>

                {(() => {
                  const ev = Number(rrEditor.entry);
                  const sv = Number(rrEditor.sl);
                  const tv = Number(rrEditor.tp3);
                  const bv = Number(rrEditor.accountBalance);
                  const rv = Number(rrEditor.riskPct);
                  const riskD = Math.abs(ev - sv);
                  const rewD = Math.abs(tv - ev);
                  const ratio = riskD > 0 ? rewD / riskD : 0;
                  const riskAmt = bv > 0 && rv > 0 ? (bv * rv) / 100 : 0;
                  const cSize = activeInst?.contractSize || (decimals >= 4 ? 100000 : 100);
                  const lot = riskD > 0 ? riskAmt / (riskD * cSize) : 0;
                  return (
                    <div className="flex items-center justify-between px-2 py-1.5 rounded bg-[#050505] border border-[#302719] text-[11px] tabular-nums">
                      <span className="text-[#F5D76E]">1:{ratio.toFixed(2)}</span>
                      <span className="text-[#F5F5F5]">{lot < 0.1 ? lot.toFixed(3) : lot.toFixed(2)} lot</span>
                      <span className="text-[#00D68F]">+${(riskAmt * ratio).toFixed(2)}</span>
                      <span className="text-[#FF4D5A]">-${riskAmt.toFixed(2)}</span>
                    </div>
                  );
                })()}

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#302719]">
                  <label className="inline-flex items-center gap-1.5 text-[10px] text-[#A6A6A6] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rrEditor.saveAsDefault}
                      onChange={(e) =>
                        setRrEditor((p) => (p ? { ...p, saveAsDefault: e.target.checked } : p))
                      }
                      className="accent-[#D4AF37]"
                    />
                    <span>Save as default</span>
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const target = combinedDrawings.find((d) => d.id === rrEditor.id);
                        openSaveLayoutModal('SELECTED_TOOL', target || undefined);
                      }}
                      title="Save RRR Tool Layout"
                      className="h-7 px-2 rounded border border-[#38BDF8]/60 bg-[#0A1822] text-[#38BDF8] hover:bg-[#38BDF8] hover:text-[#050505] text-[10px] inline-flex items-center gap-1 font-semibold cursor-pointer"
                    >
                      <Save className="w-3 h-3" />
                      <span>Save Layout</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelRREditor}
                      className="h-7 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-semibold cursor-pointer"
                    >
                      Save Settings
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Independent Stop Loss Editor Modal */}
            {slEditor && (
              <form
                onSubmit={handleSaveSLEditor}
                className="absolute top-16 left-1/2 -translate-x-1/2 z-40 w-[min(340px,94vw)] rounded border border-[#FF4D5A] bg-[#0D0D0D] p-3 shadow-2xl space-y-2.5 text-xs font-mono"
              >
                <div className="flex items-center justify-between border-b border-[#302719] pb-1.5">
                  <span className="font-semibold text-[#FF4D5A]">Stop Loss & Invalidation Tool</span>
                  <button
                    type="button"
                    onClick={() => setSlEditor(null)}
                    className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSlEditor((p) => (p ? { ...p, side: 'LONG' } : p))}
                    className={`h-7 rounded border font-semibold cursor-pointer ${
                      slEditor.side === 'LONG'
                        ? 'border-[#00D68F] bg-[#00D68F]/20 text-[#00D68F]'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    LONG SL
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlEditor((p) => (p ? { ...p, side: 'SHORT' } : p))}
                    className={`h-7 rounded border font-semibold cursor-pointer ${
                      slEditor.side === 'SHORT'
                        ? 'border-[#FF4D5A] bg-[#FF4D5A]/20 text-[#FF4D5A]'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    SHORT SL
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#FF4D5A]">Stop Loss Price</span>
                    <input
                      type="number"
                      step="any"
                      value={slEditor.slPrice}
                      onChange={(e) => setSlEditor((p) => (p ? { ...p, slPrice: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#FF4D5A]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#F5D76E]">Entry Reference</span>
                    <input
                      type="number"
                      step="any"
                      value={slEditor.entryRef}
                      onChange={(e) => setSlEditor((p) => (p ? { ...p, entryRef: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-[10px] text-[#A6A6A6]">Label</span>
                  <input
                    type="text"
                    value={slEditor.label}
                    onChange={(e) => setSlEditor((p) => (p ? { ...p, label: e.target.value } : p))}
                    className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                  />
                </label>

                {(() => {
                  const previewEv = evaluateStopLossTool({
                    drawing: {
                      id: slEditor.id,
                      type: 'sl_tool',
                      side: slEditor.side,
                      slEntryPrice: Number(slEditor.entryRef) || undefined,
                      points: [{ time: Math.floor(Date.now() / 1000), price: Number(slEditor.slPrice) || 0 }],
                      color: '#FF4D5A',
                    },
                    candles: displayedCandles,
                    decimals,
                    instrument: activeInst,
                    technical,
                  });
                  if (!previewEv) return null;
                  return (
                    <div className="p-2 rounded bg-[#050505] border border-[#302719] space-y-1 text-[10px]">
                      <div className="flex justify-between text-[#F5F5F5]">
                        <span>Dist: {previewEv.distance.toFixed(decimals)} ({previewEv.pctDistance.toFixed(2)}%)</span>
                        <span>{previewEv.pips.toFixed(1)} pips</span>
                      </div>
                      {previewEv.atr14 > 0 && (
                        <div className="text-[#F5D76E]">
                          Edu Ref 1.5x ATR: {previewEv.atrRefSl.toFixed(decimals)} ({previewEv.atrMultiple.toFixed(2)}x ATR)
                        </div>
                      )}
                      {previewEv.swingRefPrice !== null && (
                        <div className="text-[#A6A6A6]">Struct Ref: {previewEv.swingRefLabel}</div>
                      )}
                      <div className={`font-sans leading-relaxed ${previewEv.isWrongSide ? 'text-[#FF4D5A]' : 'text-[#A6A6A6]'}`}>
                        {previewEv.invalidationExplanation}
                      </div>
                    </div>
                  );
                })()}

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#302719]">
                  <button
                    type="button"
                    onClick={() => {
                      const target = combinedDrawings.find((d) => d.id === slEditor.id);
                      openSaveLayoutModal('SELECTED_TOOL', target || undefined);
                    }}
                    className="h-7 px-2 rounded border border-[#38BDF8]/60 bg-[#0A1822] text-[#38BDF8] hover:bg-[#38BDF8] hover:text-[#050505] text-[10px] inline-flex items-center gap-1 font-semibold cursor-pointer"
                  >
                    <Save className="w-3 h-3" />
                    <span>Save Layout</span>
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSlEditor(null)}
                      className="h-7 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="h-7 px-3 rounded bg-[#FF4D5A] hover:bg-[#ff6672] text-[#050505] font-semibold cursor-pointer"
                    >
                      Save SL
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Independent Take Profit Editor Modal */}
            {tpEditor && (
              <form
                onSubmit={handleSaveTPEditor}
                className="absolute top-16 left-1/2 -translate-x-1/2 z-40 w-[min(350px,94vw)] rounded border border-[#00D68F] bg-[#0D0D0D] p-3 shadow-2xl space-y-2.5 text-xs font-mono"
              >
                <div className="flex items-center justify-between border-b border-[#302719] pb-1.5">
                  <span className="font-semibold text-[#00D68F]">Take Profit Target Engine</span>
                  <button
                    type="button"
                    onClick={() => setTpEditor(null)}
                    className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setTpEditor((p) => (p ? { ...p, side: 'LONG' } : p))}
                    className={`h-7 rounded border font-semibold cursor-pointer ${
                      tpEditor.side === 'LONG'
                        ? 'border-[#00D68F] bg-[#00D68F]/20 text-[#00D68F]'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    LONG TP
                  </button>
                  <button
                    type="button"
                    onClick={() => setTpEditor((p) => (p ? { ...p, side: 'SHORT' } : p))}
                    className={`h-7 rounded border font-semibold cursor-pointer ${
                      tpEditor.side === 'SHORT'
                        ? 'border-[#FF4D5A] bg-[#FF4D5A]/20 text-[#FF4D5A]'
                        : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                    }`}
                  >
                    SHORT TP
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#F5D76E]">Entry Reference</span>
                    <input
                      type="number"
                      step="any"
                      value={tpEditor.entryRef}
                      onChange={(e) => setTpEditor((p) => (p ? { ...p, entryRef: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#FF4D5A]">SL Reference (for R:R)</span>
                    <input
                      type="number"
                      step="any"
                      placeholder="Optional"
                      value={tpEditor.slRef}
                      onChange={(e) => setTpEditor((p) => (p ? { ...p, slRef: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#FF4D5A]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#00D68F]">TP1</span>
                    <input
                      type="number"
                      step="any"
                      value={tpEditor.tp1}
                      onChange={(e) => setTpEditor((p) => (p ? { ...p, tp1: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#00D68F]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#00D68F]">TP2</span>
                    <input
                      type="number"
                      step="any"
                      value={tpEditor.tp2}
                      onChange={(e) => setTpEditor((p) => (p ? { ...p, tp2: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#00D68F]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#00D68F]">TP3</span>
                    <input
                      type="number"
                      step="any"
                      value={tpEditor.tp3}
                      onChange={(e) => setTpEditor((p) => (p ? { ...p, tp3: e.target.value } : p))}
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] focus:outline-none focus:border-[#00D68F]"
                    />
                  </label>
                </div>

                {(() => {
                  const target = combinedDrawings.find((d) => d.id === tpEditor.id);
                  const previewTp = evaluateTakeProfitTool({
                    drawing: {
                      id: tpEditor.id,
                      type: 'tp_tool',
                      side: tpEditor.side,
                      slRefPrice: Number(tpEditor.slRef) || undefined,
                      tp1: Number(tpEditor.tp1) || undefined,
                      tp2: Number(tpEditor.tp2) || undefined,
                      tp3: Number(tpEditor.tp3) || undefined,
                      points: [
                        { time: target?.points[0]?.time ?? Math.floor(Date.now() / 1000), price: Number(tpEditor.entryRef) || 0 },
                        { time: target?.points[1]?.time ?? Math.floor(Date.now() / 1000), price: Number(tpEditor.tp3) || 0 },
                      ],
                      color: '#00D68F',
                    },
                    candles: displayedCandles,
                    decimals,
                  });
                  if (!previewTp) return null;
                  return (
                    <div className="p-2 rounded bg-[#050505] border border-[#302719] space-y-1 text-[10px]">
                      <div className="flex justify-between text-[#00D68F]">
                        <span>Status: {previewTp.partialStatus}</span>
                        <span>
                          {previewTp.rr3 !== null ? `R:R 1:${previewTp.rr3.toFixed(2)}` : 'Set SL Ref for R:R'}
                        </span>
                      </div>
                      <div className="text-[#A6A6A6]">
                        {previewTp.histTotal > 0
                          ? `Historical Target Hit Rate: ${previewTp.histWins}/${previewTp.histTotal} (${previewTp.histWinRatePct}%)`
                          : 'Historical target rate requires >= 25 prior bars'}
                      </div>
                    </div>
                  );
                })()}

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#302719]">
                  <button
                    type="button"
                    onClick={() => {
                      const target = combinedDrawings.find((d) => d.id === tpEditor.id);
                      openSaveLayoutModal('SELECTED_TOOL', target || undefined);
                    }}
                    className="h-7 px-2 rounded border border-[#38BDF8]/60 bg-[#0A1822] text-[#38BDF8] hover:bg-[#38BDF8] hover:text-[#050505] text-[10px] inline-flex items-center gap-1 font-semibold cursor-pointer"
                  >
                    <Save className="w-3 h-3" />
                    <span>Save Layout</span>
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTpEditor(null)}
                      className="h-7 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="h-7 px-3 rounded bg-[#00D68F] hover:bg-[#00f0a0] text-[#050505] font-semibold cursor-pointer"
                    >
                      Save TP
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* TradingView-style Right-Axis Countdown to Bar Close (Islamabad PKT) */}
            <div
              ref={countdownBadgeRef}
              style={{ opacity: 0 }}
              title={`Islamabad (PKT) Candle Close: ${candleTiming.closesAtPKT}`}
              className={`pointer-events-none absolute right-[2px] z-20 px-1.5 py-0.5 rounded-sm text-[10px] font-mono font-bold tabular-nums leading-tight shadow-md transition-opacity duration-150 flex items-center gap-1 ${
                lastCandle && lastCandle.close >= lastCandle.open
                  ? 'bg-[#00D68F] text-[#050505]'
                  : 'bg-[#FF4D5A] text-[#050505]'
              }`}
            >
              <span>{candleTiming.countdownText}</span>
              <span className="text-[8px] font-extrabold opacity-80">PKT</span>
            </div>

            <div ref={chartContainerRef} className="absolute inset-0 w-full h-full" />

            {/* Smooth, damped right-price-scale drag handle (replaces hyper-sensitive native drag) */}
            <div
              title="Drag vertically for smooth price scaling · Double-click to reset Auto Scale"
              onDoubleClick={(e) => {
                e.stopPropagation();
                setPriceAutoScale(true);
                try {
                  chartRef.current?.priceScale('right').setAutoScale(true);
                } catch {
                  // ignore if disposed
                }
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                e.preventDefault();
                const startY = e.clientY;
                const startVr = getEffectivePriceRange();
                if (!startVr) return;
                const startMid = (startVr.from + startVr.to) / 2;
                const startSpan = Math.max(1e-6, startVr.to - startVr.from);
                let baseSpan = startSpan;
                const list = candlesRef.current;
                const chart = chartRef.current;
                if (chart && list.length > 0) {
                  try {
                    const lr = chart.timeScale().getVisibleLogicalRange();
                    const sIdx = Math.max(0, Math.floor(lr?.from ?? Math.max(0, list.length - 80)));
                    const eIdx = Math.min(list.length - 1, Math.ceil(lr?.to ?? list.length - 1));
                    let lo = Infinity;
                    let hi = -Infinity;
                    for (let i = sIdx; i <= eIdx; i++) {
                      if (list[i].low < lo) lo = list[i].low;
                      if (list[i].high > hi) hi = list[i].high;
                    }
                    if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
                      baseSpan = hi - lo;
                    }
                  } catch {
                    // ignore
                  }
                }
                const minSpan = Math.max(1e-6, baseSpan * 0.15);
                const maxSpan = Math.max(minSpan * 2, baseSpan * 8);

                const onMove = (ev: PointerEvent) => {
                  const activeChart = chartRef.current;
                  if (!activeChart) return;
                  const dy = ev.clientY - startY;
                  // Controlled damped exponential scaling: 100px drag ~= 1.57x (never sudden jumps)
                  const factor = Math.exp(dy * 0.0045);
                  const nextSpan = Math.max(minSpan, Math.min(maxSpan, startSpan * factor));
                  try {
                    setPriceAutoScale(false);
                    const ps = activeChart.priceScale('right');
                    ps.setAutoScale(false);
                    ps.setVisibleRange({
                      from: startMid - nextSpan / 2,
                      to: startMid + nextSpan / 2,
                    });
                  } catch {
                    // ignore if disposed
                  }
                };
                const onUp = () => {
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', onUp);
                  window.removeEventListener('pointercancel', onUp);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
                window.addEventListener('pointercancel', onUp);
              }}
              className="absolute right-0 top-0 bottom-7 w-[68px] z-20 cursor-ns-resize select-none"
            />

            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              onDoubleClick={handleCanvasDoubleClick}
              onMouseDown={handleCanvasMouseDown}
              onMouseMove={handleCanvasMouseMove}
              onMouseUp={handleCanvasMouseUp}
              onMouseLeave={(e) => handleCanvasMouseUp(e)}
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse' || isCursorDrawTool(drawTool)) return;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                handleCanvasMouseDown(e as unknown as React.MouseEvent<HTMLCanvasElement>);
              }}
              onPointerMove={(e) => {
                if (e.pointerType === 'mouse' || isCursorDrawTool(drawTool)) return;
                handleCanvasMouseMove(e as unknown as React.MouseEvent<HTMLCanvasElement>);
              }}
              onPointerUp={(e) => {
                if (e.pointerType === 'mouse' || isCursorDrawTool(drawTool)) return;
                e.currentTarget.releasePointerCapture?.(e.pointerId);
                handleCanvasMouseUp(e as unknown as React.MouseEvent<HTMLCanvasElement>);
              }}
              onPointerCancel={(e) => {
                if (e.pointerType === 'mouse') return;
                handleCanvasMouseUp(e as unknown as React.MouseEvent<HTMLCanvasElement>);
              }}
              onWheel={(e) => {
                if (!isCursorDrawTool(drawTool) && mouseWheelZoom) {
                  handleZoomByFactor(e.deltaY > 0 ? 1.16 : 0.86, e.clientX);
                }
              }}
              className={`absolute inset-0 w-full h-full z-10 ${
                isCursorDrawTool(drawTool)
                  ? 'pointer-events-none'
                  : 'pointer-events-auto cursor-crosshair touch-none'
              }`}
            />

            {/* Shift + Drag Marquee Selection Box */}
            {marqueeBox && (
              <div
                style={{
                  left: Math.min(marqueeBox.x1, marqueeBox.x2),
                  top: Math.min(marqueeBox.y1, marqueeBox.y2),
                  width: Math.max(2, Math.abs(marqueeBox.x2 - marqueeBox.x1)),
                  height: Math.max(2, Math.abs(marqueeBox.y2 - marqueeBox.y1)),
                }}
                className="pointer-events-none absolute z-25 border border-dashed border-[#D4AF37] bg-[#D4AF37]/12 rounded-sm"
              />
            )}

            {/* Inline Multi-Line Rich Text / Note Annotation Popover */}
            {textModal && (
              <form
                onSubmit={handleTextConfirm}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                style={{
                  left: Math.min(textModal.x, typeof window !== 'undefined' && window.innerWidth < 640 ? 64 : 360),
                  top: Math.max(16, textModal.y - 28),
                }}
                className="absolute z-40 w-[min(18rem,calc(100vw-4.5rem))] space-y-2 p-2.5 rounded border border-[#D4AF37] bg-[#0D0D0D] shadow-2xl"
              >
                <div className="flex items-center justify-between text-[10px] font-mono text-[#F5D76E]">
                  <span>{textModal.editingId ? 'Edit Annotation Text' : 'Add Chart Text / Note'}</span>
                  <span className="text-[#A6A6A6]">Enter = New Line · Ctrl+Enter = Save</span>
                </div>
                <textarea
                  rows={4}
                  autoFocus
                  value={textDraft}
                  onChange={(e) => setTextDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setTextModal(null);
                      setTextDraft('');
                    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleTextConfirm(e as unknown as React.FormEvent);
                    }
                  }}
                  placeholder="Enter multi-line notes (OB, Liquidity Sweep, Targets)..."
                  className="w-full px-2.5 py-1.5 rounded bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37] resize-y leading-snug"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setTextModal(null);
                      setTextDraft('');
                    }}
                    className="h-7 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer"
                  >
                    {textModal.editingId ? 'Save Text' : 'Add Text'}
                  </button>
                </div>
              </form>
            )}

            <ChartPositionsOverlay
              symbol={symbol}
              decimals={decimals}
              activeTradingAccount={activeTradingAccount}
              tradingOverview={tradingOverview}
              chartRef={chartRef}
              candleSeriesRef={candleSeriesRef}
              chartContainerRef={chartContainerRef}
              chartRev={chartOverlayRev}
              onTradingOverviewChange={onTradingOverviewChange}
              orderPreview={orderPreview}
            />

            {/* Active mobile drawing-mode exit chip (only shown when a drawing tool is active) */}
            {!isCursorDrawTool(drawTool) && (
              <div className="md:hidden absolute left-3 bottom-3 z-30 flex items-center gap-1 px-2.5 h-9 rounded-full bg-[#0D0D0D]/95 border border-[#D4AF37]/70 text-[11px] font-mono text-[#F5D76E] shadow-lg">
                <span className="truncate max-w-[110px] capitalize">{drawTool.replace(/_/g, ' ')}</span>
                <button
                  type="button"
                  onClick={() => {
                    setDrawTool('cursor');
                    setDraftPoints([]);
                    setHoverPoint(null);
                  }}
                  aria-label="Exit drawing mode"
                  className="ml-1 w-6 h-6 rounded-full bg-[#D4AF37] text-[#050505] flex items-center justify-center cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <OnTapTradePanel
              open={onTapOpen}
              onClose={() => {
                setOnTapOpen(false);
                setOrderPreview(null);
              }}
              symbol={symbol}
              decimals={decimals}
              contractSize={activeInst?.contractSize}
              category={activeInst?.category}
              candles={candles}
              initialDirection={orderPanelDir}
              bidPrice={
                latestTick && latestTick.symbol === symbol
                  ? latestTick.bid || latestTick.price
                  : quote?.bid || displayPrice
              }
              askPrice={
                latestTick && latestTick.symbol === symbol
                  ? latestTick.ask || latestTick.price
                  : quote?.ask || displayPrice
              }
              activeTradingAccount={activeTradingAccount}
              onActiveTradingAccountChange={onActiveTradingAccountChange}
              tradingOverview={tradingOverview}
              onPreviewChange={setOrderPreview}
              onOrderSuccess={(ov, msg) => {
                onTradingOverviewChange?.(ov);
                if (msg) onNotify?.('Order Confirmed', msg, 'success');
              }}
            />

            {toolInstruction && (
              <div className="hidden md:flex absolute bottom-3 left-3 z-20 items-center gap-2 px-3 py-1 rounded bg-[#0D0D0D] border border-[#D4AF37] text-xs font-mono text-[#F5D76E]">
                <span>{toolInstruction}</span>
                {(drawTool === 'path' || drawTool === 'polyline') && draftPoints.length >= 2 && (
                  <button
                    type="button"
                    onClick={handleCanvasDoubleClick}
                    className="px-2 py-0.5 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-semibold cursor-pointer"
                  >
                    Finish
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Extra Multi-Chart Split Panes (2 or 4 layout) */}
          {layoutCount >= 2 &&
            extraPanes.slice(0, layoutCount === 2 ? 1 : 3).map((pane) => (
              <MiniChartPane
                key={pane.id}
                paneId={pane.id}
                symbol={pane.symbol}
                timeframe={pane.timeframe}
                instruments={instruments}
                availableTimeframes={availableTimeframes}
                theme={chartTheme}
                showGrid={chartSettings.showGrid}
                onUpdatePane={(nextSym, nextTf) =>
                  setExtraPanes((prev) =>
                    prev.map((p) => (p.id === pane.id ? { ...p, symbol: nextSym, timeframe: nextTf } : p))
                  )
                }
                onPromotePrimary={(sym, tf) => {
                  onSymbolChange(sym);
                  onTimeframeChange(tf);
                }}
              />
            ))}
        </div>

        {/* Unified Collapsible Desktop Chart Settings Drawer */}
        {desktopSettingsOpen && (
          <aside
            aria-label="Desktop Chart Settings"
            className="hidden md:flex flex-col w-[360px] max-w-[38vw] border-l border-[#302719] bg-[#0D0D0D] shrink-0 overflow-hidden z-30"
          >
            <div className="px-3.5 py-2.5 border-b border-[#302719] flex items-center justify-between shrink-0">
              <div>
                <div className="font-display text-xs font-bold text-[#F5D76E]">Chart Settings</div>
                <div className="text-[10px] font-mono text-[#A6A6A6]">{symbol} · {timeframe}</div>
              </div>
              <button
                type="button"
                aria-label="Close chart settings"
                onClick={() => setDesktopSettingsOpen(false)}
                className="w-7 h-7 rounded-lg bg-[#141414] border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="p-2 border-b border-[#302719] shrink-0">
              <div className="grid grid-cols-5 gap-1 p-0.5 rounded-lg bg-[#050505] border border-[#302719] text-[10px] font-mono">
                {(
                  [
                    ['general', 'General'],
                    ['indicators', 'Ind.'],
                    ['alerts', 'Alerts'],
                    ['objects', 'Objects'],
                    ['layouts', 'Layouts'],
                  ] as const
                ).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setDesktopSettingsTab(id);
                      if (id === 'objects') void loadCandleLocks();
                    }}
                    className={`py-1.5 rounded cursor-pointer transition-colors ${
                      desktopSettingsTab === id
                        ? 'bg-[#D4AF37] text-[#050505] font-bold'
                        : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
              {desktopSettingsTab === 'general' && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono text-[#F5D76E]">Chart Style</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'candles', label: 'Candles', icon: CandlestickChart },
                          { id: 'line', label: 'Line', icon: LineChart },
                          { id: 'candles_line', label: 'Both', icon: CandlestickChart },
                        ] as const
                      ).map((m) => {
                        const MIcon = m.icon;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setChartDisplayMode(m.id);
                              try {
                                localStorage.setItem('ah_chart_display_mode_v1', m.id);
                              } catch {
                                // ignore
                              }
                            }}
                            className={`h-8 rounded-lg border text-[11px] font-mono inline-flex items-center justify-center gap-1 cursor-pointer ${
                              chartDisplayMode === m.id
                                ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold'
                                : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                            }`}
                          >
                            <MIcon className="w-3 h-3" />
                            <span>{m.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono text-[#F5D76E]">Multi-Chart Split</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { n: 1, label: 'Single', icon: Square },
                          { n: 2, label: '2 Split', icon: Columns2 },
                          { n: 4, label: '4 Grid', icon: LayoutGrid },
                        ] as const
                      ).map((item) => {
                        const SIcon = item.icon;
                        return (
                          <button
                            key={item.n}
                            type="button"
                            onClick={() => setLayoutCount(item.n)}
                            className={`h-8 rounded-lg border text-[11px] font-mono inline-flex items-center justify-center gap-1 cursor-pointer ${
                              layoutCount === item.n
                                ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold'
                                : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                            }`}
                          >
                            <SIcon className="w-3 h-3" />
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2 border-t border-[#302719] pt-3">
                    <div className="text-[11px] font-mono text-[#F5D76E]">Scales &amp; Navigation</div>
                    <div className="grid grid-cols-4 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPriceScaleMode((m) => (m === 'log' ? 'normal' : 'log'))}
                        className={`h-8 rounded-lg border font-mono text-[11px] cursor-pointer ${
                          priceScaleMode === 'log'
                            ? 'bg-[#D4AF37]/20 border-[#D4AF37] text-[#F5D76E]'
                            : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                        }`}
                      >
                        Log
                      </button>
                      <button
                        type="button"
                        onClick={() => setPriceScaleMode((m) => (m === 'percentage' ? 'normal' : 'percentage'))}
                        className={`h-8 rounded-lg border font-mono text-[11px] cursor-pointer ${
                          priceScaleMode === 'percentage'
                            ? 'bg-[#D4AF37]/20 border-[#D4AF37] text-[#F5D76E]'
                            : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                        }`}
                      >
                        %
                      </button>
                      <button
                        type="button"
                        onClick={() => setInvertPriceScale((v) => !v)}
                        className={`h-8 rounded-lg border font-mono text-[11px] cursor-pointer ${
                          invertPriceScale
                            ? 'bg-[#D4AF37]/20 border-[#D4AF37] text-[#F5D76E]'
                            : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                        }`}
                      >
                        Invert
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !priceAutoScale;
                          setPriceAutoScale(next);
                          chartRef.current?.priceScale('right').setAutoScale(next);
                        }}
                        className={`h-8 rounded-lg border font-mono text-[11px] cursor-pointer ${
                          priceAutoScale
                            ? 'bg-[#0B1C16] border-[#00D68F]/60 text-[#00D68F]'
                            : 'bg-[#050505] border-[#302719] text-[#A6A6A6]'
                        }`}
                      >
                        Auto
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleZoomByFactor(0.72)}
                        className="h-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <ZoomIn className="w-3.5 h-3.5 text-[#D4AF37]" />
                        <span>Zoom In</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleZoomByFactor(1.38)}
                        className="h-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <ZoomOut className="w-3.5 h-3.5 text-[#D4AF37]" />
                        <span>Zoom Out</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleHorizontalPan('left')}
                        className="h-7 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
                      >
                        <ArrowLeft className="w-3 h-3" />
                        <span>Pan Left</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleHorizontalPan('right')}
                        className="h-7 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
                      >
                        <span>Pan Right</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVerticalPan('up')}
                        className="h-7 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
                      >
                        <ArrowUp className="w-3 h-3" />
                        <span>Pan Up</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVerticalPan('down')}
                        className="h-7 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
                      >
                        <span>Pan Down</span>
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] font-mono">
                        <span className="text-[#A6A6A6]">Candle Spacing</span>
                        <span className="text-[#F5D76E]">{barSpacing}px</span>
                      </div>
                      <input
                        type="range"
                        min={2}
                        max={48}
                        value={barSpacing}
                        onChange={(e) => setBarSpacing(Number(e.target.value))}
                        className="w-full accent-[#D4AF37] cursor-pointer"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[#A6A6A6]">Zoom Anchor</span>
                      <div className="flex gap-1">
                        {(['cursor', 'center', 'latest'] as const).map((anchor) => (
                          <button
                            key={anchor}
                            type="button"
                            onClick={() => setZoomAnchor(anchor)}
                            className={`px-2 h-6 rounded border font-mono text-[10px] capitalize cursor-pointer ${
                              zoomAnchor === anchor
                                ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                                : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                            }`}
                          >
                            {anchor}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={handleGoToRealTime}
                        className="h-8 rounded-lg border border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F] inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
                      >
                        <Radio className="w-3.5 h-3.5" />
                        <span>Go to Live</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleResetView}
                        className="h-8 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset View</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={handleHistoricalNavigation}
                      className="w-full h-8 px-2.5 rounded-lg border border-[#302719] bg-[#050505] hover:border-[#D4AF37] flex items-center justify-between text-[11px] cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <History className="w-3.5 h-3.5 text-[#D4AF37]" />
                        <span>Jump to Historical Bars</span>
                      </span>
                      <span className="text-[#A6A6A6]">←</span>
                    </button>
                  </div>

                  <div className="space-y-1.5 border-t border-[#302719] pt-3">
                    <label className="flex items-center justify-between py-1 cursor-pointer">
                      <span className="inline-flex items-center gap-1.5 text-[#F5F5F5]">
                        <Grid3x3 className="w-3.5 h-3.5 text-[#D4AF37]" />
                        <span>Show Grid Lines</span>
                      </span>
                      <input
                        type="checkbox"
                        checked={chartSettings.showGrid}
                        onChange={() => onChartSettingsChange((prev) => ({ ...prev, showGrid: !prev.showGrid }))}
                        className="accent-[#D4AF37]"
                      />
                    </label>
                    {(
                      [
                        ['Chart Panning', chartPanningEnabled, () => setChartPanningEnabled((v) => !v)],
                        ['Mouse Wheel Zoom', mouseWheelZoom, () => setMouseWheelZoom((v) => !v)],
                        ['Auto Scroll', autoScrollEnabled, () => setAutoScrollEnabled((v) => !v)],
                        ['Crosshair Navigation', crosshairNavEnabled, () => setCrosshairNavEnabled((v) => !v)],
                      ] as const
                    ).map(([labelTxt, checked, onToggle]) => (
                      <label key={labelTxt} className="flex items-center justify-between py-0.5 cursor-pointer text-[#F5F5F5]">
                        <span className="inline-flex items-center gap-1.5">
                          {labelTxt === 'Crosshair Navigation' && <Crosshair className="w-3 h-3 text-[#D4AF37]" />}
                          <span>{labelTxt}</span>
                        </span>
                        <input type="checkbox" checked={checked} onChange={onToggle} className="accent-[#D4AF37]" />
                      </label>
                    ))}
                    <button
                      type="button"
                      onClick={() => setThemeModalOpen(true)}
                      className="w-full h-9 px-3 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-2 cursor-pointer mt-1"
                    >
                      <Palette className="w-3.5 h-3.5" />
                      <span>Candle Colors &amp; App Theme</span>
                    </button>
                  </div>
                </div>
              )}

              {desktopSettingsTab === 'indicators' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-bold text-[#F5D76E] uppercase">
                      Indicators &amp; Scripts
                    </span>
                    <button
                      type="button"
                      onClick={() => onIndicatorSettingsChange((prev) => restoreDefaultIndicatorColors(prev))}
                      className="px-2 py-1 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset Colors</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-1">
                    {STRATEGY_COMBO_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          onIndicatorsChange({
                            ...DEFAULT_CHART_INDICATORS,
                            ema20: false,
                            ema50: false,
                            volume: false,
                            ...preset.indicators,
                          })
                        }
                        className="px-2 py-1 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] cursor-pointer"
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>

                  <div className="space-y-1.5 border-t border-[#302719] pt-2">
                    {(
                      [
                        ['ema8', `EMA ${indicatorSettings.ema8Period}`, 'ema8Period', 'ema8Color'],
                        ['ema13', `EMA ${indicatorSettings.ema13Period}`, 'ema13Period', 'ema13Color'],
                        ['ema20', `EMA ${indicatorSettings.ema20Period}`, 'ema20Period', 'ema20Color'],
                        ['ema50', `EMA ${indicatorSettings.ema50Period}`, 'ema50Period', 'ema50Color'],
                        ['ema100', `EMA ${indicatorSettings.ema100Period}`, 'ema100Period', 'ema100Color'],
                        ['ema200', `EMA ${indicatorSettings.ema200Period}`, 'ema200Period', 'ema200Color'],
                        ['ema500', `EMA ${indicatorSettings.ema500Period}`, 'ema500Period', 'ema500Color'],
                      ] as const
                    ).map(([key, labelTxt, periodKey, colorKey]) => {
                      const allowed = isBuiltInIndicatorAllowed(key);
                      return (
                        <div key={key} className={`flex items-center justify-between gap-2 ${!allowed ? 'opacity-60' : ''}`}>
                          <label className="flex items-center gap-2 flex-1 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!allowed}
                              checked={allowed && indicators[key]}
                              onChange={() => allowed && onIndicatorsChange((prev) => ({ ...prev, [key]: !prev[key] }))}
                              className="accent-[#D4AF37]"
                            />
                            <span className="text-[#F5F5F5]">{labelTxt}</span>
                          </label>
                          <input
                            type="color"
                            value={(indicatorSettings[colorKey] as string | undefined) || DEFAULT_INDICATOR_COLORS[colorKey]}
                            onChange={(e) => onIndicatorSettingsChange((prev) => ({ ...prev, [colorKey]: e.target.value }))}
                            className="w-6 h-6 p-0.5 rounded bg-[#050505] border border-[#302719] cursor-pointer"
                          />
                          <input
                            type="number"
                            min={2}
                            max={1000}
                            value={indicatorSettings[periodKey]}
                            onChange={(e) =>
                              onIndicatorSettingsChange((prev) => ({
                                ...prev,
                                [periodKey]: clampPeriod(Number(e.target.value), 2, 1000, prev[periodKey]),
                              }))
                            }
                            className="w-14 h-6 px-1.5 rounded bg-[#050505] border border-[#302719] font-mono text-[11px] text-[#F5D76E] text-right"
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div className="space-y-1.5 border-t border-[#302719] pt-2">
                    {(
                      [
                        ['bollinger', `Bollinger (${indicatorSettings.bbPeriod}, ${indicatorSettings.bbStdDev})`],
                        ['supertrend', `Supertrend (${indicatorSettings.supertrendPeriod}, ${indicatorSettings.supertrendMult})`],
                        ['vwap', 'VWAP (Session)'],
                        ['rsi', `RSI (${indicatorSettings.rsiPeriod})`],
                        ['macd', `MACD (${indicatorSettings.macdFast}, ${indicatorSettings.macdSlow}, ${indicatorSettings.macdSignal})`],
                        ['atr', `ATR (${indicatorSettings.atrPeriod})`],
                        ['volume', `Volume + SMA (${indicatorSettings.volumeSmaPeriod})`],
                      ] as const
                    ).map(([key, labelTxt]) => {
                      const allowed = isBuiltInIndicatorAllowed(key);
                      return (
                        <div key={key} className="flex items-center justify-between py-0.5">
                          <label className={`flex items-center gap-2 ${allowed ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'}`}>
                            <input
                              type="checkbox"
                              disabled={!allowed}
                              checked={allowed && indicators[key]}
                              onChange={() => allowed && onIndicatorsChange((prev) => ({ ...prev, [key]: !prev[key] }))}
                              className="accent-[#D4AF37]"
                            />
                            <span className="text-[#F5F5F5]">{labelTxt}</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => setActiveIndicatorModal(key)}
                            className="px-2 py-0.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] cursor-pointer"
                          >
                            Edit
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="border-t border-[#302719] pt-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono uppercase text-[#F5D76E]">
                        Custom Scripts ({publishedCustomIndicators.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setScriptStudioEditId(null);
                          setScriptStudioOpen(true);
                        }}
                        className="px-2 py-1 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/50 text-[10px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Code2 className="w-3 h-3" />
                        <span>Indie v5</span>
                      </button>
                    </div>
                    {publishedCustomIndicators.map((ind) => {
                      const isLocked = ind.lockedForUser || (ind.accessTier === 'LOCK_AH' && !hasPremiumUnlock);
                      const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
                      const errMsg = customIndicatorErrors[ind.key];
                      const attachInfo = customIndAttachmentStatus[ind.key];
                      return (
                        <div key={ind.id} className="flex items-center justify-between gap-2 px-2 py-1.5 rounded border border-[#302719] bg-[#050505]">
                          <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={isLocked || (!ind.isUserOwned && ind.enabled === false)}
                              checked={!isLocked && pref.enabled}
                              onChange={() => {
                                const nextEnabled = !pref.enabled;
                                const nextMap = saveUserCustomIndicatorPref(ind.key, { ...pref, enabled: nextEnabled });
                                setCustomIndicatorPrefs(nextMap);
                                window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
                                if (ind.isUserOwned) {
                                  void apiFetch(`/api/custom-indicators/${ind.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ enabled: nextEnabled }),
                                  }).catch(() => undefined);
                                }
                              }}
                              className="accent-[#D4AF37]"
                            />
                            <span className="truncate text-[#F5F5F5]">{ind.name}</span>
                            {errMsg && <span className="text-[9px] text-[#FF4D5A]">ERR</span>}
                            {!errMsg && pref.enabled && attachInfo?.attached && (
                              <span className="text-[9px] text-[#00D68F]">ON</span>
                            )}
                          </label>
                          {!isLocked && (
                            <button
                              type="button"
                              onClick={() => setEditingCustomIndKey(ind.key)}
                              className="px-2 py-0.5 rounded border border-[#302719] text-[10px] font-mono text-[#F5D76E] cursor-pointer"
                            >
                              Tune
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {desktopSettingsTab === 'alerts' && (
                <PriceAlertsPanel
                  symbol={symbol}
                  currentPrice={displayPrice}
                  decimals={decimals}
                  alerts={alerts}
                  onCreateAlert={onCreateAlert || (async () => {})}
                  onUpdateAlert={onUpdateAlert || (async () => {})}
                  onDeleteAlert={onDeleteAlert || (async () => {})}
                  selectedAlertId={selectedAlertId}
                  onSelectAlert={setSelectedAlertId}
                />
              )}

              {desktopSettingsTab === 'objects' && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-mono text-[#F5D76E]">Visible Chart Layers</div>
                    {(
                      [
                        ['supportResistance', 'Support / Resistance'],
                        ['supplyDemand', 'Supply / Demand'],
                        ['orderBlocks', 'Order Blocks'],
                        ['fvgIfvg', 'FVG / iFVG'],
                        ['liquidity', 'Liquidity Levels'],
                        ['bosChoch', 'BOS / CHoCH'],
                        ['trendlines', 'AI Trendlines'],
                        ['fibonacci', 'Fibonacci'],
                        ['aiTradeLevels', 'AI Trade Levels'],
                        ['indicators', 'Chart Indicators'],
                        ['volume', 'Volume Histogram'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <label key={k} className="flex items-center justify-between py-1 px-2.5 rounded-lg bg-[#050505] border border-[#302719] cursor-pointer">
                        <span className="text-[#F5F5F5]">{lbl}</span>
                        <input
                          type="checkbox"
                          checked={Boolean(layers[k])}
                          onChange={() => handleToggleLayer(k)}
                          className="accent-[#D4AF37]"
                        />
                      </label>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2 border-t border-[#302719] pt-3">
                    <button
                      type="button"
                      onClick={() => setObjectManagerOpen(true)}
                      className="h-9 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Objects ({combinedDrawings.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleReplay}
                      className={`h-9 rounded-lg border inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                        replayActive
                          ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                          : 'border-[#302719] bg-[#141414] text-[#F5F5F5]'
                      }`}
                    >
                      <History className="w-3.5 h-3.5 text-[#D4AF37]" />
                      <span>{replayActive ? 'Exit Replay' : 'Replay Mode'}</span>
                    </button>
                  </div>

                  <div className="rounded-xl border border-[#302719] bg-[#050505] p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono font-bold text-[#F5D76E]">CANDLE LOCK SNAPSHOTS</span>
                      <button
                        type="button"
                        disabled={candleLockBusy}
                        onClick={() => void handleLockCurrentCandles()}
                        className="px-2.5 py-1 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-mono font-bold cursor-pointer"
                      >
                        {candleLockBusy ? 'Saving...' : `Lock ${symbol}`}
                      </button>
                    </div>
                    {candleLockMsg && <div className="text-[10px] font-mono text-[#00D68F]">{candleLockMsg}</div>}
                    {candleLocks.length > 0 && (
                      <div className="max-h-32 overflow-y-auto space-y-1">
                        {candleLocks.slice(0, 8).map((lk) => (
                          <div key={lk.id} className="flex items-center justify-between text-[10px] font-mono px-2 py-1 rounded bg-[#0D0D0D] border border-[#302719]">
                            <span>{lk.symbol} {lk.timeframe} ({lk.candlesCount})</span>
                            <button
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/chart/candle-locks/${encodeURIComponent(lk.id)}`, { method: 'DELETE' }).catch(() => undefined);
                                setCandleLocks((prev) => prev.filter((x) => x.id !== lk.id));
                              }}
                              className="text-[#FF4D5A] cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {desktopSettingsTab === 'layouts' && (
                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() => setLayoutsOpen(true)}
                    className="w-full h-10 rounded-xl bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    <span>Saved Chart Layouts ({layouts.length})</span>
                  </button>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#302719]">
                    <button
                      type="button"
                      onClick={() => handleScreenshot('png')}
                      className="h-9 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#D4AF37]" />
                      <span>Export PNG</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleScreenshot('jpeg')}
                      className="h-9 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#D4AF37]" />
                      <span>Export JPG</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      <MobileChartSettingsSheet
        open={mobileSettingsOpen}
        onClose={() => setMobileSettingsOpen(false)}
        symbol={symbol}
        timeframe={timeframe}
        indicators={indicators}
        onIndicatorsChange={onIndicatorsChange}
        indicatorSettings={indicatorSettings}
        onIndicatorSettingsChange={onIndicatorSettingsChange}
        chartSettings={chartSettings}
        onChartSettingsChange={onChartSettingsChange}
        isBuiltInIndicatorAllowed={isBuiltInIndicatorAllowed}
        lockedBuiltInIndicators={lockedBuiltInIndicators}
        disabledBuiltInIndicators={disabledBuiltInIndicators}
        hasPremiumUnlock={hasPremiumUnlock && rrrFeatureAllowed && advChartFeatureAllowed}
        onOpenCustomScripts={() => {
          setScriptStudioEditId(null);
          setScriptStudioOpen(true);
        }}
        drawTool={drawTool}
        onSelectDrawTool={(t) => {
          setDrawTool(t);
          setActiveCustomToolKey(null);
          setDraftPoints([]);
          setHoverPoint(null);
          setTextModal(null);
          dragCreateStartRef.current = null;
          if (!isCursorDrawTool(t)) setSelectedDrawingId(null);
        }}
        hideAllDrawings={hideAllDrawings}
        onToggleHideAllDrawings={() => setHideAllDrawings((v) => !v)}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        selectedDrawing={selectedDrawing}
        onOpenDrawingProperties={() => setPropertiesPanelOpen(true)}
        onOpenDrawingDefaults={() => setDefaultsModalOpen(true)}
        onOpenObjectManager={() => setObjectManagerOpen(true)}
        onToggleLockSelectedDrawing={() => {
          if (!selectedDrawing) return;
          updateDrawingsByIds([selectedDrawing.id], { locked: !selectedDrawing.locked });
        }}
        onDeleteSelectedDrawing={() => {
          if (!selectedDrawing) return;
          deleteDrawingById(selectedDrawing.id);
        }}
        drawingsCount={combinedDrawings.length}
        aiDrawingsCount={aiDrawings.length}
        onClearAiDrawings={handleClearAiDrawings}
        chartDisplayMode={chartDisplayMode}
        onChartDisplayModeChange={(mode) => {
          setChartDisplayMode(mode);
          try {
            localStorage.setItem('ah_chart_display_mode_v1', mode);
          } catch {
            // ignore
          }
        }}
        priceScaleMode={priceScaleMode}
        onPriceScaleModeChange={setPriceScaleMode}
        invertPriceScale={invertPriceScale}
        onToggleInvertPriceScale={() => setInvertPriceScale((v) => !v)}
        priceAutoScale={priceAutoScale}
        onTogglePriceAutoScale={() => {
          const next = !priceAutoScale;
          setPriceAutoScale(next);
          chartRef.current?.priceScale('right').setAutoScale(next);
        }}
        onGoToRealTime={handleGoToRealTime}
        onResetView={handleResetView}
        onOpenThemeModal={() => setThemeModalOpen(true)}
        onOpenLayouts={() => setLayoutsOpen(true)}
        onToggleReplay={handleToggleReplay}
        replayActive={replayActive}
        onScreenshot={handleScreenshot}
        onRunAiAnalysis={handleAnalyzeChart}
        aiRunning={aiRunning}
        aiLocked={Boolean(!isAdmin && runtimePolicy?.aiAccess && !runtimePolicy.aiAccess.allowed)}
        disabledDrawTools={new Set(runtimePolicy?.toolsAndIndicators?.disabledTools || [])}
        lockedDrawTools={new Set(runtimePolicy?.toolsAndIndicators?.lockedTools || [])}
        alerts={alerts}
        currentPrice={displayPrice}
        decimals={decimals}
        onCreateAlert={onCreateAlert}
        onUpdateAlert={onUpdateAlert}
        onDeleteAlert={onDeleteAlert}
        selectedAlertId={selectedAlertId}
        onSelectAlert={setSelectedAlertId}
      />

      {layoutsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/65 p-0 md:p-4"
          onClick={() => setLayoutsOpen(false)}
        >
          <div
            className="w-full md:max-w-md max-h-[82dvh] overflow-y-auto border border-[#302719] bg-[#0D0D0D] rounded-t-2xl md:rounded-lg p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:pb-4 space-y-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-mono uppercase tracking-wider text-[#F5D76E]">
                  Save Layout Options
                </span>
                <button
                  type="button"
                  onClick={() => setLayoutsOpen(false)}
                  aria-label="Close layouts modal"
                  className="p-1 text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                <button
                  type="button"
                  onClick={() => openSaveLayoutModal('SELECTED_TOOL')}
                  className={`min-h-[40px] px-3 rounded-lg border text-left text-xs font-medium inline-flex items-center justify-between cursor-pointer ${
                    selectedDrawing || !isCursorDrawTool(drawTool)
                      ? 'border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6] hover:border-[#D4AF37]/40'
                  }`}
                >
                  <span>Save Selected Tool Layout</span>
                  <span className="text-[10px] font-mono opacity-80">
                    {selectedDrawing
                      ? getDefaultDrawingLabel(selectedDrawing.type)
                      : !isCursorDrawTool(drawTool)
                      ? getDefaultDrawingLabel(drawTool as ChartDrawingType)
                      : 'Select tool first'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => openSaveLayoutModal('COMPLETE_CHART')}
                  className="min-h-[40px] px-3 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold inline-flex items-center justify-between cursor-pointer"
                >
                  <span>Save Complete Chart Layout</span>
                  <span className="text-[10px] font-mono opacity-80">{symbol} · {timeframe}</span>
                </button>
              </div>
              {layoutNotice && (
                <div className="mt-2 px-2.5 py-1.5 rounded bg-[#050505] border border-[#302719] text-[11px] font-mono text-[#F5D76E]">
                  {layoutNotice}
                </div>
              )}

              <div className="text-[10px] font-mono uppercase tracking-wider text-[#A6A6A6] mt-3 mb-1">
                Saved Layouts ({layouts.length})
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-[#302719]">
                {layouts.length === 0 ? (
                  <div className="text-xs text-[#A6A6A6] py-2">No saved layouts yet.</div>
                ) : (
                  layouts.map((l) => {
                    const isToolLayout = l.layoutScope === 'SELECTED_TOOL';
                    const isRenaming = renamingLayoutId === l.id;
                    return (
                      <div key={l.id} className="py-2 space-y-1">
                        {isRenaming ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={renameLayoutDraft}
                                onChange={(e) => {
                                  setRenameLayoutDraft(e.target.value);
                                  setRenameLayoutError('');
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleRenameLayout(l.id);
                                  } else if (e.key === 'Escape') {
                                    setRenamingLayoutId(null);
                                    setRenameLayoutError('');
                                  }
                                }}
                                autoFocus
                                className="flex-1 h-8 px-2 rounded bg-[#050505] border border-[#D4AF37] text-xs text-[#F5F5F5] focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => handleRenameLayout(l.id)}
                                title="Confirm Rename"
                                className="h-8 px-2.5 rounded bg-[#00D68F] text-[#050505] cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRenamingLayoutId(null);
                                  setRenameLayoutError('');
                                }}
                                title="Cancel"
                                className="h-8 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            {renameLayoutError && (
                              <div className="text-[10px] text-[#FF4D5A] font-mono">{renameLayoutError}</div>
                            )}
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => handleLoadLayout(l)}
                              className="flex-1 min-w-0 text-left hover:text-[#F5D76E] cursor-pointer"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`px-1 py-0.5 rounded text-[9px] font-mono uppercase border shrink-0 ${
                                    isToolLayout
                                      ? 'border-[#38BDF8]/50 bg-[#38BDF8]/10 text-[#38BDF8]'
                                      : 'border-[#D4AF37]/50 bg-[#D4AF37]/10 text-[#F5D76E]'
                                  }`}
                                >
                                  {isToolLayout ? 'Tool' : 'Chart'}
                                </span>
                                <span className="truncate text-xs font-medium text-[#F5F5F5]">{l.name}</span>
                              </div>
                              <div className="text-[10px] font-mono text-[#A6A6A6] truncate mt-0.5">
                                {isToolLayout
                                  ? getDefaultDrawingLabel(l.toolType || l.toolDrawing?.type || 'rr_tool')
                                  : `${l.symbol} · ${l.timeframe} · ${(l.drawings || []).length} drawings`}
                              </div>
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleLoadLayout(l)}
                                className="px-2.5 py-1.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[10px] font-mono text-[#F5D76E] cursor-pointer"
                              >
                                Apply
                              </button>
                              <button
                                type="button"
                                title="Rename Layout"
                                onClick={() => {
                                  setRenamingLayoutId(l.id);
                                  setRenameLayoutDraft(l.name);
                                  setRenameLayoutError('');
                                }}
                                className="p-1.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title="Delete Layout"
                                onClick={() => handleDeleteLayout(l.id)}
                                className="p-1.5 rounded border border-[#302719] bg-[#050505] hover:border-[#FF4D5A] text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="border-t border-[#302719] pt-2.5">
              <div className="text-[10px] font-mono uppercase tracking-wider text-[#A6A6A6] mb-1.5">
                Chart Templates (Theme + Indicators + Layers)
              </div>
              <form onSubmit={handleSaveTemplate} className="flex gap-1.5">
                <input
                  type="text"
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="Template name..."
                  className="flex-1 h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                />
                <button
                  type="submit"
                  className="h-9 px-3 rounded-lg border border-[#D4AF37] bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] text-xs font-semibold cursor-pointer"
                >
                  Save
                </button>
              </form>
              <div className="max-h-28 overflow-y-auto divide-y divide-[#302719] mt-1">
                {templates.length === 0 ? (
                  <div className="text-xs text-[#A6A6A6] py-1.5">No saved templates yet.</div>
                ) : (
                  templates.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => handleApplyTemplate(t)}
                      className="w-full py-2 text-left text-xs hover:text-[#F5D76E] flex items-center justify-between cursor-pointer"
                    >
                      <span className="truncate font-medium text-[#F5F5F5]">{t.name}</span>
                      <span className="font-mono text-[10px] text-[#D4AF37]">{t.themeConfig.name}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <ChartThemeCustomizerModal
        open={themeModalOpen}
        onClose={() => setThemeModalOpen(false)}
        theme={chartTheme}
        onChange={handleThemeChange}
      />

      <DrawingPropertiesPanel
        open={propertiesPanelOpen && selectedDrawingsList.length > 0}
        drawings={selectedDrawingsList}
        decimals={decimals}
        canPasteStyle={Boolean(copiedStyle)}
        onPatch={updateDrawingsByIds}
        onCopyStyle={handleCopyStyle}
        onPasteStyle={handlePasteStyle}
        onBringToFront={handleBringToFront}
        onSendToBack={handleSendToBack}
        onMoveLayer={moveDrawingLayer}
        onSaveToolLayout={() =>
          openSaveLayoutModal('SELECTED_TOOL', selectedDrawingsList[0] || selectedDrawing || undefined)
        }
        onCancelRestore={restoreDrawingsSnapshot}
        onClose={closePropertiesPanelWithCommit}
      />

      <DrawingDefaultsModal
        open={defaultsModalOpen}
        onClose={() => setDefaultsModalOpen(false)}
      />

      {/* Focused On-Chart Indicator Colour & Settings Modal (triggered by clicking any active indicator) */}
      {activeIndicatorModal && (
        <div
          className="fixed inset-0 z-[72] flex items-center justify-center bg-black/65 p-4"
          onClick={() => setActiveIndicatorModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-lg border border-[#D4AF37] bg-[#0D0D0D] p-4 shadow-2xl space-y-3 text-xs font-mono"
          >
            <div className="flex items-center justify-between border-b border-[#302719] pb-2">
              <div className="font-semibold text-[#F5D76E] uppercase tracking-wider">
                {activeIndicatorModal.toUpperCase()} Settings &amp; Colours
              </div>
              <button
                type="button"
                onClick={() => setActiveIndicatorModal(null)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(['ema8', 'ema13', 'ema20', 'ema50', 'ema100', 'ema200', 'ema500'] as const).includes(
              activeIndicatorModal as 'ema8' | 'ema13' | 'ema20' | 'ema50' | 'ema100' | 'ema200' | 'ema500'
            ) &&
              (() => {
                const k = activeIndicatorModal as 'ema8' | 'ema13' | 'ema20' | 'ema50' | 'ema100' | 'ema200' | 'ema500';
                const pKey = `${k}Period` as const;
                const cKey = `${k}Color` as const;
                const curColor = indicatorSettings[cKey] || DEFAULT_INDICATOR_COLORS[cKey];
                return (
                  <div className="space-y-3">
                    <label className="flex items-center justify-between gap-2 p-2 rounded border border-[#302719] bg-[#050505]">
                      <span className="text-[#F5F5F5]">Line Colour</span>
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-[#A6A6A6]">{curColor}</span>
                        <input
                          type="color"
                          value={curColor}
                          onChange={(e) =>
                            onIndicatorSettingsChange((p) => ({ ...p, [cKey]: e.target.value.toUpperCase() }))
                          }
                          className="w-8 h-6 rounded border border-[#302719] bg-transparent cursor-pointer"
                        />
                      </div>
                    </label>
                    <label className="flex items-center justify-between gap-2 p-2 rounded border border-[#302719] bg-[#050505]">
                      <span className="text-[#F5F5F5]">EMA Period</span>
                      <input
                        type="number"
                        min={2}
                        max={1000}
                        value={indicatorSettings[pKey]}
                        onChange={(e) =>
                          onIndicatorSettingsChange((p) => ({
                            ...p,
                            [pKey]: clampPeriod(Number(e.target.value), 2, 1000, p[pKey]),
                          }))
                        }
                        className="w-20 h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5D76E] text-right"
                      />
                    </label>
                  </div>
                );
              })()}

            {activeIndicatorModal === 'bollinger' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['bbUpperColor', 'Upper Band'],
                      ['bbMiddleColor', 'Middle SMA'],
                      ['bbLowerColor', 'Lower Band'],
                    ] as const
                  ).map(([field, lbl]) => (
                    <label
                      key={field}
                      className="flex flex-col items-center gap-1 p-2 rounded border border-[#302719] bg-[#050505] cursor-pointer"
                    >
                      <span className="text-[10px] text-[#A6A6A6]">{lbl}</span>
                      <input
                        type="color"
                        value={indicatorSettings[field] || DEFAULT_INDICATOR_COLORS[field]}
                        onChange={(e) =>
                          onIndicatorSettingsChange((p) => ({ ...p, [field]: e.target.value.toUpperCase() }))
                        }
                        className="w-full h-6 rounded bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Period</span>
                    <input
                      type="number"
                      min={5}
                      max={200}
                      value={indicatorSettings.bbPeriod}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          bbPeriod: clampPeriod(Number(e.target.value), 5, 200, p.bbPeriod),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">StdDev</span>
                    <input
                      type="number"
                      min={0.5}
                      max={5}
                      step={0.1}
                      value={indicatorSettings.bbStdDev}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          bbStdDev: clampDecimal(Number(e.target.value), 0.5, 5, p.bbStdDev),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                </div>
              </div>
            )}

            {activeIndicatorModal === 'supertrend' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['supertrendBullColor', 'Bullish Line'],
                      ['supertrendBearColor', 'Bearish Line'],
                    ] as const
                  ).map(([field, lbl]) => (
                    <label
                      key={field}
                      className="flex flex-col items-center gap-1 p-2 rounded border border-[#302719] bg-[#050505] cursor-pointer"
                    >
                      <span className="text-[10px] text-[#A6A6A6]">{lbl}</span>
                      <input
                        type="color"
                        value={indicatorSettings[field] || DEFAULT_INDICATOR_COLORS[field]}
                        onChange={(e) =>
                          onIndicatorSettingsChange((p) => ({ ...p, [field]: e.target.value.toUpperCase() }))
                        }
                        className="w-full h-6 rounded bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">ATR Period</span>
                    <input
                      type="number"
                      min={2}
                      max={100}
                      value={indicatorSettings.supertrendPeriod}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          supertrendPeriod: clampPeriod(Number(e.target.value), 2, 100, p.supertrendPeriod),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Multiplier</span>
                    <input
                      type="number"
                      min={0.5}
                      max={10}
                      step={0.1}
                      value={indicatorSettings.supertrendMult}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          supertrendMult: clampDecimal(Number(e.target.value), 0.5, 10, p.supertrendMult),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                </div>
              </div>
            )}

            {activeIndicatorModal === 'vwap' && (
              <label className="flex items-center justify-between gap-2 p-2 rounded border border-[#302719] bg-[#050505]">
                <span className="text-[#F5F5F5]">VWAP Line Colour</span>
                <input
                  type="color"
                  value={indicatorSettings.vwapColor || DEFAULT_INDICATOR_COLORS.vwapColor}
                  onChange={(e) =>
                    onIndicatorSettingsChange((p) => ({ ...p, vwapColor: e.target.value.toUpperCase() }))
                  }
                  className="w-8 h-6 rounded border border-[#302719] bg-transparent cursor-pointer"
                />
              </label>
            )}

            {activeIndicatorModal === 'rsi' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['rsiColor', 'RSI Line'],
                      ['rsiOverboughtColor', 'Overbought'],
                      ['rsiOversoldColor', 'Oversold'],
                    ] as const
                  ).map(([field, lbl]) => (
                    <label
                      key={field}
                      className="flex flex-col items-center gap-1 p-2 rounded border border-[#302719] bg-[#050505] cursor-pointer"
                    >
                      <span className="text-[10px] text-[#A6A6A6]">{lbl}</span>
                      <input
                        type="color"
                        value={indicatorSettings[field] || DEFAULT_INDICATOR_COLORS[field]}
                        onChange={(e) =>
                          onIndicatorSettingsChange((p) => ({ ...p, [field]: e.target.value.toUpperCase() }))
                        }
                        className="w-full h-6 rounded bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Length</span>
                    <input
                      type="number"
                      min={2}
                      max={100}
                      value={indicatorSettings.rsiPeriod}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          rsiPeriod: clampPeriod(Number(e.target.value), 2, 100, p.rsiPeriod),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">OB</span>
                    <input
                      type="number"
                      min={55}
                      max={95}
                      value={indicatorSettings.rsiOverbought}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          rsiOverbought: clampPeriod(Number(e.target.value), 55, 95, p.rsiOverbought),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">OS</span>
                    <input
                      type="number"
                      min={5}
                      max={45}
                      value={indicatorSettings.rsiOversold}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          rsiOversold: clampPeriod(Number(e.target.value), 5, 45, p.rsiOversold),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                </div>
              </div>
            )}

            {activeIndicatorModal === 'macd' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      ['macdLineColor', 'MACD'],
                      ['macdSignalColor', 'Signal'],
                      ['macdHistUpColor', 'Hist +'],
                      ['macdHistDownColor', 'Hist -'],
                    ] as const
                  ).map(([field, lbl]) => (
                    <label
                      key={field}
                      className="flex flex-col items-center gap-1 p-1.5 rounded border border-[#302719] bg-[#050505] cursor-pointer"
                    >
                      <span className="text-[10px] text-[#A6A6A6]">{lbl}</span>
                      <input
                        type="color"
                        value={indicatorSettings[field] || DEFAULT_INDICATOR_COLORS[field]}
                        onChange={(e) =>
                          onIndicatorSettingsChange((p) => ({ ...p, [field]: e.target.value.toUpperCase() }))
                        }
                        className="w-full h-6 rounded bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Fast</span>
                    <input
                      type="number"
                      min={2}
                      max={50}
                      value={indicatorSettings.macdFast}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          macdFast: clampPeriod(Number(e.target.value), 2, 50, p.macdFast),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Slow</span>
                    <input
                      type="number"
                      min={5}
                      max={100}
                      value={indicatorSettings.macdSlow}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          macdSlow: clampPeriod(Number(e.target.value), 5, 100, p.macdSlow),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Signal</span>
                    <input
                      type="number"
                      min={2}
                      max={50}
                      value={indicatorSettings.macdSignal}
                      onChange={(e) =>
                        onIndicatorSettingsChange((p) => ({
                          ...p,
                          macdSignal: clampPeriod(Number(e.target.value), 2, 50, p.macdSignal),
                        }))
                      }
                      className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
                    />
                  </label>
                </div>
              </div>
            )}

            {activeIndicatorModal === 'atr' && (
              <div className="space-y-2.5">
                <label className="flex items-center justify-between gap-2 p-2 rounded border border-[#302719] bg-[#050505]">
                  <span className="text-[#F5F5F5]">ATR Line Colour</span>
                  <input
                    type="color"
                    value={indicatorSettings.atrColor || DEFAULT_INDICATOR_COLORS.atrColor}
                    onChange={(e) =>
                      onIndicatorSettingsChange((p) => ({ ...p, atrColor: e.target.value.toUpperCase() }))
                    }
                    className="w-8 h-6 rounded border border-[#302719] bg-transparent cursor-pointer"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 p-2 rounded border border-[#302719] bg-[#050505]">
                  <span className="text-[#F5F5F5]">ATR Period</span>
                  <input
                    type="number"
                    min={2}
                    max={100}
                    value={indicatorSettings.atrPeriod}
                    onChange={(e) =>
                      onIndicatorSettingsChange((p) => ({
                        ...p,
                        atrPeriod: clampPeriod(Number(e.target.value), 2, 100, p.atrPeriod),
                      }))
                    }
                    className="w-20 h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5D76E] text-right"
                  />
                </label>
              </div>
            )}

            {activeIndicatorModal === 'volume' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['volumeUpColor', 'Up Bars'],
                      ['volumeDownColor', 'Down Bars'],
                      ['volumeSmaColor', 'SMA Line'],
                    ] as const
                  ).map(([field, lbl]) => (
                    <label
                      key={field}
                      className="flex flex-col items-center gap-1 p-2 rounded border border-[#302719] bg-[#050505] cursor-pointer"
                    >
                      <span className="text-[10px] text-[#A6A6A6]">{lbl}</span>
                      <input
                        type="color"
                        value={indicatorSettings[field] || DEFAULT_INDICATOR_COLORS[field]}
                        onChange={(e) =>
                          onIndicatorSettingsChange((p) => ({ ...p, [field]: e.target.value.toUpperCase() }))
                        }
                        className="w-full h-6 rounded bg-transparent border-0 cursor-pointer"
                      />
                    </label>
                  ))}
                </div>
                <label className="flex items-center justify-between gap-2 p-2 rounded border border-[#302719] bg-[#050505]">
                  <span className="text-[#F5F5F5]">Volume SMA Period</span>
                  <input
                    type="number"
                    min={2}
                    max={100}
                    value={indicatorSettings.volumeSmaPeriod}
                    onChange={(e) =>
                      onIndicatorSettingsChange((p) => ({
                        ...p,
                        volumeSmaPeriod: clampPeriod(Number(e.target.value), 2, 100, p.volumeSmaPeriod),
                      }))
                    }
                    className="w-20 h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5D76E] text-right"
                  />
                </label>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#302719]">
              <button
                type="button"
                onClick={() => {
                  onIndicatorsChange((prev) => ({ ...prev, [activeIndicatorModal]: false }));
                  setActiveIndicatorModal(null);
                }}
                className="h-7 px-2.5 rounded border border-[#FF4D5A]/50 bg-[#1A0D10] text-[#FF4D5A] hover:bg-[#FF4D5A] hover:text-[#050505] text-[10px] cursor-pointer"
              >
                Hide Indicator
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onIndicatorSettingsChange((p) => restoreDefaultIndicatorColors(p))}
                  className="h-7 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E] text-[10px] cursor-pointer"
                >
                  Reset Colours
                </button>
                <button
                  type="button"
                  onClick={() => setActiveIndicatorModal(null)}
                  className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-semibold text-[11px] cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Save Layout Popup Modal (Selected Tool Layout OR Complete Chart Layout) */}
      {saveLayoutModal && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4"
          onClick={() => !saveLayoutModal.saving && setSaveLayoutModal(null)}
        >
          <form
            onSubmit={handleSubmitSaveLayoutModal}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-lg border border-[#D4AF37] bg-[#0D0D0D] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#302719] pb-2.5">
              <div>
                <h3 className="font-display text-base font-bold text-[#F5D76E]">
                  {saveLayoutModal.mode === 'SELECTED_TOOL'
                    ? 'Save Selected Tool Layout'
                    : 'Save Complete Chart Layout'}
                </h3>
                <p className="text-[11px] text-[#A6A6A6]">
                  {saveLayoutModal.mode === 'SELECTED_TOOL'
                    ? 'Save colours, opacities, typography & settings for this drawing tool.'
                    : 'Save symbol, timeframe, drawings, indicators, custom colours, layers & theme.'}
                </p>
              </div>
              <button
                type="button"
                disabled={saveLayoutModal.saving}
                onClick={() => setSaveLayoutModal(null)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded border border-[#302719] bg-[#050505] p-2.5 text-xs font-mono text-[#A6A6A6] space-y-1">
              {saveLayoutModal.mode === 'SELECTED_TOOL' ? (
                <div>
                  Tool:{' '}
                  <span className="text-[#F5D76E]">
                    {(() => {
                      const t =
                        (saveLayoutModal.targetDrawingId
                          ? combinedDrawings.find((d) => d.id === saveLayoutModal.targetDrawingId)
                          : null) ?? selectedDrawing;
                      const resolved =
                        t?.type || (!isCursorDrawTool(drawTool) ? (drawTool as ChartDrawingType) : 'rr_tool');
                      return getDefaultDrawingLabel(resolved);
                    })()}
                  </span>
                </div>
              ) : (
                <>
                  <div>
                    Chart: <span className="text-[#F5D76E]">{symbol} · {timeframe}</span>
                  </div>
                  <div>
                    Drawings: <span className="text-[#F5F5F5]">{manualDrawings.length} manual</span> ·{' '}
                    <span className="text-[#F5F5F5]">
                      {Object.values(indicators).filter(Boolean).length} indicators active
                    </span>
                  </div>
                </>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#F5F5F5]">
                Unique Layout Name
              </label>
              <input
                type="text"
                autoFocus
                maxLength={60}
                value={saveLayoutModal.name}
                onChange={(e) =>
                  setSaveLayoutModal((prev) => (prev ? { ...prev, name: e.target.value, error: '' } : prev))
                }
                placeholder={
                  saveLayoutModal.mode === 'SELECTED_TOOL'
                    ? 'e.g. Gold Scalper RRR Style'
                    : `e.g. ${symbol} ${timeframe} Institutional Setup`
                }
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-sm text-[#F5F5F5] focus:outline-none"
              />
              {saveLayoutModal.error && (
                <div className="text-xs text-[#FF4D5A] font-mono">{saveLayoutModal.error}</div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={saveLayoutModal.saving}
                onClick={() => setSaveLayoutModal(null)}
                className="h-8 px-3 rounded border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saveLayoutModal.saving}
                className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-xs font-semibold text-[#050505] cursor-pointer disabled:opacity-50"
              >
                {saveLayoutModal.saving ? 'Saving...' : 'Save Layout'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Custom Indicator Settings & Sandboxed UI Customization Modal */}
      {editingCustomIndKey &&
        (() => {
          const ind = publishedCustomIndicators.find((i) => i.key === editingCustomIndKey);
          if (!ind) return null;
          const pref = getEffectiveCustomIndicatorPref(ind, customIndicatorPrefs);
          const updatePref = (patch: Partial<UserCustomIndicatorPref>) => {
            const nextMap = saveUserCustomIndicatorPref(ind.key, {
              enabled: patch.enabled !== undefined ? patch.enabled : pref.enabled,
              params: { ...pref.params, ...(patch.params || {}) },
              style: { ...pref.style, ...(patch.style || {}) },
            });
            setCustomIndicatorPrefs(nextMap);
            window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
          };

          return (
            <div
              className="fixed inset-0 z-[72] flex items-center justify-center bg-black/75 p-4"
              onClick={() => setEditingCustomIndKey(null)}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-lg max-h-[86vh] overflow-y-auto rounded-lg border border-[#D4AF37] bg-[#0D0D0D] p-5 shadow-2xl space-y-4 text-xs"
              >
                <div className="flex items-center justify-between border-b border-[#302719] pb-2.5">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#F5D76E]">{ind.name}</h3>
                    <p className="text-[11px] text-[#A6A6A6]">
                      v{ind.version} • {ind.placement} •{' '}
                      {ind.language === 'INDIE_V5' ? 'Custom Indie v5 Indicator' : 'Custom Indicator'}
                      {customIndAttachmentStatus[ind.key]?.attached
                        ? ` • Attached (${customIndAttachmentStatus[ind.key].seriesCount} series, ${customIndAttachmentStatus[ind.key].pointsCount} pts)`
                        : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {ind.isUserOwned && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCustomIndKey(null);
                          setScriptStudioEditId(ind.id);
                          setScriptStudioOpen(true);
                        }}
                        className="h-7 px-2 rounded border border-[#D4AF37]/50 text-[10px] font-mono text-[#F5D76E] hover:bg-[#D4AF37]/15 cursor-pointer"
                      >
                        Edit Script
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setEditingCustomIndKey(null)}
                      className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {customIndicatorErrors[ind.key] && (
                  <div className="rounded border border-[#FF4D5A]/50 bg-[#1A0D10] p-2.5 font-mono text-[11px] text-[#FF8A93]">
                    Sandbox Warning: {customIndicatorErrors[ind.key]}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <label className="space-y-1">
                    <span className="text-[10px] font-mono text-[#A6A6A6]">Primary Colour</span>
                    <input
                      type="color"
                      value={pref.style.color || '#D4AF37'}
                      onChange={(e) => updatePref({ style: { ...pref.style, color: e.target.value } })}
                      className="w-full h-8 p-0.5 rounded bg-[#050505] border border-[#302719] cursor-pointer"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-mono text-[#A6A6A6]">Secondary Colour</span>
                    <input
                      type="color"
                      value={pref.style.secondaryColor || '#F5D76E'}
                      onChange={(e) => updatePref({ style: { ...pref.style, secondaryColor: e.target.value } })}
                      className="w-full h-8 p-0.5 rounded bg-[#050505] border border-[#302719] cursor-pointer"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-mono text-[#A6A6A6]">Background Colour</span>
                    <input
                      type="color"
                      value={pref.style.backgroundColor || '#D4AF37'}
                      onChange={(e) => updatePref({ style: { ...pref.style, backgroundColor: e.target.value } })}
                      className="w-full h-8 p-0.5 rounded bg-[#050505] border border-[#302719] cursor-pointer"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="text-[10px] font-mono text-[#A6A6A6]">Thickness</span>
                    <select
                      value={pref.style.lineThickness}
                      onChange={(e) =>
                        updatePref({
                          style: { ...pref.style, lineThickness: Number(e.target.value) as 1 | 2 | 3 },
                        })
                      }
                      className="w-full h-8 px-2 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]"
                    >
                      <option value={1}>1px</option>
                      <option value={2}>2px</option>
                      <option value={3}>3px</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="text-[10px] font-mono text-[#A6A6A6]">Line Style</span>
                    <select
                      value={pref.style.lineStyle}
                      onChange={(e) =>
                        updatePref({
                          style: {
                            ...pref.style,
                            lineStyle: e.target.value as 'solid' | 'dashed' | 'dotted',
                          },
                        })
                      }
                      className="w-full h-8 px-2 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5F5F5]"
                    >
                      <option value="solid">Solid</option>
                      <option value="dashed">Dashed</option>
                      <option value="dotted">Dotted</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="text-[10px] font-mono text-[#A6A6A6]">
                      Opacity ({Math.round((pref.style.opacity ?? 1) * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      value={Math.round((pref.style.opacity ?? 1) * 100)}
                      onChange={(e) =>
                        updatePref({ style: { ...pref.style, opacity: Number(e.target.value) / 100 } })
                      }
                      className="w-full accent-[#D4AF37] mt-2"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[10px] font-mono text-[#A6A6A6]">Custom Label</span>
                    <input
                      type="text"
                      value={pref.style.labelText || ''}
                      placeholder={ind.name}
                      onChange={(e) => updatePref({ style: { ...pref.style, labelText: e.target.value } })}
                      className="w-full h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] font-mono"
                    />
                  </label>
                  <div className="flex items-end gap-4 pb-1.5">
                    <label className="inline-flex items-center gap-2 cursor-pointer text-[#F5F5F5]">
                      <input
                        type="checkbox"
                        checked={pref.style.showLabels !== false}
                        onChange={(e) => updatePref({ style: { ...pref.style, showLabels: e.target.checked } })}
                        className="accent-[#D4AF37]"
                      />
                      <span>Show Labels</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer text-[#F5F5F5]">
                      <input
                        type="checkbox"
                        checked={pref.style.visible !== false}
                        onChange={(e) => updatePref({ style: { ...pref.style, visible: e.target.checked } })}
                        className="accent-[#D4AF37]"
                      />
                      <span>Show Series</span>
                    </label>
                  </div>
                </div>

                {ind.paramsSchema && ind.paramsSchema.length > 0 && (
                  <div className="border-t border-[#302719] pt-3 space-y-2">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#F5D76E]">
                      Indicator Parameters
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {ind.paramsSchema.map((schema) => {
                        const val = pref.params[schema.key] ?? schema.defaultValue;
                        if (schema.type === 'boolean') {
                          return (
                            <label
                              key={schema.key}
                              className="flex items-center justify-between px-2.5 py-2 rounded border border-[#302719] bg-[#050505] cursor-pointer"
                            >
                              <span className="text-[#F5F5F5]">{schema.label}</span>
                              <input
                                type="checkbox"
                                checked={Boolean(val)}
                                onChange={(e) =>
                                  updatePref({ params: { ...pref.params, [schema.key]: e.target.checked } })
                                }
                                className="accent-[#D4AF37]"
                              />
                            </label>
                          );
                        }
                        if (schema.type === 'select' && schema.options) {
                          return (
                            <label key={schema.key} className="space-y-1">
                              <span className="text-[10px] font-mono text-[#A6A6A6]">{schema.label}</span>
                              <select
                                value={String(val)}
                                onChange={(e) =>
                                  updatePref({ params: { ...pref.params, [schema.key]: e.target.value } })
                                }
                                className="w-full h-8 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                              >
                                {schema.options.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            </label>
                          );
                        }
                        return (
                          <label key={schema.key} className="space-y-1">
                            <span className="text-[10px] font-mono text-[#A6A6A6]">{schema.label}</span>
                            <input
                              type={schema.type === 'number' ? 'number' : 'text'}
                              min={schema.min}
                              max={schema.max}
                              step={schema.step ?? 1}
                              value={String(val)}
                              onChange={(e) =>
                                updatePref({
                                  params: {
                                    ...pref.params,
                                    [schema.key]:
                                      schema.type === 'number' ? Number(e.target.value) : e.target.value,
                                  },
                                })
                              }
                              className="w-full h-8 px-2.5 rounded bg-[#050505] border border-[#302719] font-mono text-[#F5D76E]"
                            />
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {ind.compiledUiJs && (
                  <div className="border-t border-[#302719] pt-3 space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#A6A6A6]">
                      Custom Indicator Panel
                    </div>
                    <CustomUiSandboxRenderer
                      compiledUiJs={ind.compiledUiJs}
                      fallbackTitle={`${ind.name} Panel Error`}
                      componentProps={{
                        name: ind.name,
                        symbol,
                        timeframe,
                        params: pref.params,
                        style: pref.style,
                        tailwindClasses: ind.tailwindClasses,
                        latestValues: [],
                      }}
                    />
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#302719]">
                  <button
                    type="button"
                    onClick={() => {
                      updatePref({ enabled: false });
                      setEditingCustomIndKey(null);
                    }}
                    className="h-7 px-2.5 rounded border border-[#FF4D5A]/50 bg-[#1A0D10] text-[#FF4D5A] hover:bg-[#FF4D5A] hover:text-[#050505] text-[10px] cursor-pointer"
                  >
                    Remove from Chart
                  </button>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const nextMap = resetUserCustomIndicatorPref(ind, true);
                        setCustomIndicatorPrefs(nextMap);
                        window.dispatchEvent(new Event('ah-custom-indicator-prefs-changed'));
                      }}
                      className="h-7 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E] text-[10px] cursor-pointer"
                    >
                      Reset Defaults
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCustomIndKey(null)}
                      className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-semibold text-[11px] cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

      <CustomScriptStudioModal
        open={scriptStudioOpen}
        onClose={() => setScriptStudioOpen(false)}
        symbol={symbol}
        timeframe={timeframe}
        userIndicators={userCustomIndicators}
        initialEditIndicatorId={scriptStudioEditId}
        attachmentStatus={customIndAttachmentStatus}
        indicatorErrors={customIndicatorErrors}
        onScriptsChanged={() => {
          void refreshUserCustomIndicators();
          window.dispatchEvent(new Event('ah-custom-indicators-updated'));
        }}
      />
    </div>
  );
}
