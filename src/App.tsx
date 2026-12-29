import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import type {
  ChartIndicatorsState,
  ChartSettingsConfig,
  IndicatorSettingsConfig,
  JournalEntry,
  LiveCandleUpdate,
  MarketInstrument,
  MarketQuote,
  MarketTick,
  PaperAccountState,
  PriceAlert,
  TechnicalSnapshot,
  TerminalNotification,
  Timeframe,
  TradeSignal,
  TradersPost,
  UserCustomStrategy,
  UserNotificationRecord,
  UserProfileData,
  VipMember,
  VipMessage,
} from './types/trading';
import type { TradingAccountType, TradingOverviewResponse } from './types/mt5';
import type {
  AdminPermissionKey,
  AdminRoleId,
  RuntimeTerminalAccessPolicy,
  SectionEvaluationResult,
} from './types/admin';
import {
  apiFetch,
  getSessionToken,
  logoutSession,
  restoreSession,
  setAppAccessRequiredHandler,
  setUnauthorizedHandler,
} from './lib/api';
import {
  applyAppThemeMode,
  applyUserAppTheme,
  hasStoredUserTheme,
  loadActiveUserThemeId,
  loadAppThemeMode,
  loadSavedCustomThemes,
  loadUserThemeUpdatedAt,
  mergeCustomThemes,
  resolveUserThemeById,
  saveAppThemeMode,
  saveCustomThemesLocal,
  syncWorkspaceThemeModeOnly,
  type AppThemeMode,
  type UserAppThemePreset,
} from './lib/appTheme';
import {
  applyGlobalPolicySyncOffline,
  loadOfflineWorkspaceCache,
  saveOfflineWorkspaceCache,
} from './lib/offlineAuth';
import { playCustomAlertSound } from './lib/alertSounds';
import { useOnlineStatus } from './hooks/usePWAInstall';
import { auth, signInWithGooglePopup, signOutFirebase, testFirestoreConnection } from './lib/firebase';
import { ensureUserProfileInFirestore, syncSignalToFirestore, syncUserWorkspaceToFirestore } from './lib/firestoreSync';
import { loadVoiceSettings, saveVoiceSettings, sanitizeVoiceSettings } from './lib/voiceSettings';
import { DEFAULT_CHART_INDICATORS, DEFAULT_INDICATOR_SETTINGS } from './lib/indicators';
import {
  getNotificationPermission,
  requestNativeNotificationPermission,
  showNativeSystemNotification,
  type NativeNotificationPermission,
} from './lib/nativeNotifications';
import { getOrderedAvailableTimeframes, syncServerClock } from './lib/timezones';
import WelcomeAuthFlow, { AppAccessPasswordGate } from './components/auth/WelcomeAuthFlow';
import IdentityCardGateModal from './components/IdentityCardGateModal';
import TerminalHeader from './components/TerminalHeader';
import TerminalSidebar, { type SidebarTabId } from './components/TerminalSidebar';
import MobileBottomNav from './components/MobileBottomNav';
import LiveChartView from './components/LiveChartView';
import AhFusionPanel from './components/AhFusionPanel';
import RightAiPanel from './components/RightAiPanel';
import BottomTradeTerminal from './components/BottomTradeTerminal';
import DashboardView from './components/DashboardView';
import MarketWatchView from './components/MarketWatchView';
import MarketDataView from './components/MarketDataView';
import ForexLiquidityHeatmapView from './components/ForexLiquidityHeatmapView';
import SentimentAnalysisView from './components/SentimentAnalysisView';
import AiAssistantView from './components/AiAssistantView';
import AiAnalysisView from './components/AiAnalysisView';
import SignalsView from './components/SignalsView';
import NormalChatView from './components/NormalChatView';
import VipCommunityView from './components/VipCommunityView';
import YourProfileView from './components/YourProfileView';
import EconomicCalendarView from './components/EconomicCalendarView';
import TradingJournalView from './components/TradingJournalView';
import SmartSearchModal from './components/SmartSearchModal';
import {
  ChartSettingsView,
  IndicatorsConfigView,
  NotificationsView,
  TerminalSettingsView,
} from './components/TerminalUtilityViews';
import LockAhGate from './components/LockAhGate';
import MaintenanceScreen from './components/MaintenanceScreen';
import AdminAnnouncementBanner from './components/AdminAnnouncementBanner';
import { OfflineIndicator } from './components/PWAInstallButton';
import { MeetingProvider, useMeeting } from './context/MeetingContext';
import FloatingMeetingBar from './components/FloatingMeetingBar';
import DirectCallOverlay from './components/DirectCallOverlay';
import { enableBackgroundWebPush, hydratePushPreferencesFromServer } from './lib/pushNotifications';
import {
  AUDIO_UNLOCK_EVENT,
  initGlobalAudioUnlock,
  isAudioAutoplayBlocked,
  playMessageChime,
  shouldClaimNotificationEvent,
  unlockRingtoneAudio,
  type NotificationCategoryKey,
} from './lib/ringtoneEngine';
import {
  applyAppUpdateNow,
  dismissAppUpdateNotice,
  initAppUpdater,
  subscribeAppUpdates,
  type AppUpdateState,
} from './lib/appUpdater';

function PersistentMeetingBanner({ onOpenMeeting }: { onOpenMeeting: () => void }) {
  const { meeting } = useMeeting();
  if (!meeting || meeting.status !== 'LIVE') return null;

  return (
    <div className="bg-gradient-to-r from-[#140D04] via-[#2A1F08] to-[#140D04] border-b border-[#D4AF37]/60 px-4 py-2.5 flex items-center justify-between gap-3 text-xs font-mono shadow-lg shrink-0 z-30">
      <div className="flex items-center gap-2.5 text-[#F5D76E] min-w-0">
        <span className="relative flex h-3 w-3 shrink-0">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#00D68F] opacity-75" />
          <span className="relative inline-flex rounded-full h-3 w-3 bg-[#00D68F]" />
        </span>
        <span className="font-bold tracking-wide truncate">
          MEETING LIVE: {meeting.title} ({meeting.totalActiveCount} traders active)
        </span>
      </div>
      <button
        type="button"
        onClick={onOpenMeeting}
        className="px-3.5 py-1.5 rounded bg-[#00D68F] hover:bg-[#00BF7D] text-[#050505] font-bold shadow transition-all cursor-pointer shrink-0"
      >
        JOIN LIVE CHAT
      </button>
    </div>
  );
}

function GroupCallBridge({ onOpenMeeting }: { onOpenMeeting: () => void }) {
  const { meeting, startMeeting, joinMeeting } = useMeeting();
  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ mode?: 'VOICE' | 'VIDEO'; title?: string }>).detail || {};
      const mode: 'VOICE' | 'VIDEO' = detail.mode === 'VIDEO' ? 'VIDEO' : 'VOICE';
      const title = detail.title ? `${detail.title} ${mode === 'VIDEO' ? 'Video' : 'Voice'} Call` : 'AH Group Call';
      void (async () => {
        onOpenMeeting();
        if (meeting && meeting.status === 'LIVE' && meeting.meetingType === mode) {
          await joinMeeting(undefined, mode);
        } else {
          const started = await startMeeting({ title, meetingType: mode });
          if (!started) {
            await joinMeeting(undefined, mode);
          }
        }
      })();
    };
    window.addEventListener('ah:open-group-call', handler as EventListener);
    return () => window.removeEventListener('ah:open-group-call', handler as EventListener);
  }, [meeting, startMeeting, joinMeeting, onOpenMeeting]);
  return null;
}

interface AppSession {
  sub: string;
  role: 'TRADER' | 'ADMIN';
  displayName: string;
  adminUserId?: string;
  adminRole?: AdminRoleId;
  permissions?: AdminPermissionKey[];
}

const DEFAULT_CHART_SETTINGS: ChartSettingsConfig = {
  showGrid: true,
  showOrderBlocks: true,
  showFvg: true,
  showLiquidity: true,
  showSupportResistance: true,
  showSupplyDemand: true,
  showBosChoch: true,
  showTrendlines: true,
  showFibonacci: true,
  showSignals: true,
  clockFormat12h: false,
  soundAlerts: true,
  nativeNotifications: true,
};

const TAB_LABELS: Record<SidebarTabId, string> = {
  dashboard: 'Dashboard',
  marketwatch: 'Market Watch',
  marketdata: 'Market Data & Heatmaps',
  forexheatmap: 'Forex Liquidity Heatmap',
  sentiment: 'Sentiment Analysis',
  fusion: 'AH Fusion 12-Engine Intelligence',
  charts: 'Live TradingView Charts',
  assistant: 'AI Strategy Assistant',
  analysis: 'AI Analysis Desk',
  signals: 'Trading Signals',
  chat: 'CHAT',
  vip: 'TRADERS',
  profile: 'YOUR PROFILE',
  calendar: 'Economic Calendar',
  journal: 'LIVE ANALYTICS',
  indicators: 'Indicators Configuration',
  chartsettings: 'Chart Settings',
  notifications: 'Notifications Center',
  settings: 'Terminal Settings',
};

function playAlertTone(category: NotificationCategoryKey = 'trades') {
  playMessageChime(undefined, category);
}

export default function App() {
  const [session, setSession] = useState<AppSession | null>(null);
  const [bootingSession, setBootingSession] = useState(true);
  const [needsAppAccessUnlock, setNeedsAppAccessUnlock] = useState(false);
  const [needsIdentityCardGate, setNeedsIdentityCardGate] = useState(false);
  const [accessGateAccount, setAccessGateAccount] = useState<{ ahUid?: string; maskedEmail?: string } | null>(null);
  const [gateNotice, setGateNotice] = useState<string | undefined>(undefined);

  const [activeTab, setActiveTab] = useState<SidebarTabId>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const rawTab = params.get('tab');
      if (rawTab === 'paper' || rawTab === 'backtesting' || rawTab === 'calculator') return 'dashboard';
      if (rawTab === 'vipchat') return 'chat';
      const tab = rawTab as SidebarTabId | null;
      if (tab && tab in TAB_LABELS) return tab;
    } catch {
      // Ignore invalid URL
    }
    return 'charts';
  });
  const [highlightedAnnouncementId, setHighlightedAnnouncementId] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('ann');
    } catch {
      return null;
    }
  });
  const [sidebarExpanded, setSidebarExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ah_sidebar_expanded_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [selectedSymbol, setSelectedSymbol] = useState('XAUUSD');
  const [selectedTimeframe, setSelectedTimeframe] = useState<Timeframe>('1H');

  const [instruments, setInstruments] = useState<MarketInstrument[]>([]);
  const [quotes, setQuotes] = useState<MarketQuote[]>([]);
  const [loadingQuotes, setLoadingQuotes] = useState(false);
  const [latestTick, setLatestTick] = useState<MarketTick | null>(null);
  const [latestLiveCandle, setLatestLiveCandle] = useState<LiveCandleUpdate | null>(null);

  const [signals, setSignals] = useState<TradeSignal[]>([]);
  const [activeSignal, setActiveSignal] = useState<TradeSignal | null>(null);
  const [technical, setTechnical] = useState<TechnicalSnapshot | null>(null);
  const [aiRunning, setAiRunning] = useState(false);
  const [customStrategy, setCustomStrategy] = useState<UserCustomStrategy | null>(null);

  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [alerts, setAlerts] = useState<PriceAlert[]>([]);
  const recentFiredAlertAudioRef = useRef<Set<string>>(new Set());

  const handleCreatePriceAlert = useCallback(
    async (payload: {
      symbol: string;
      condition: 'ABOVE' | 'BELOW' | 'TOUCH';
      targetPrice: number;
      note?: string;
      soundId?: string;
    }) => {
      const res = await apiFetch<{ alert: PriceAlert }>('/api/alerts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setAlerts((prev) => [res.alert, ...prev.filter((a) => a.id !== res.alert.id)]);
    },
    []
  );

  const handleUpdatePriceAlert = useCallback(
    async (
      id: string,
      patch: Partial<Pick<PriceAlert, 'targetPrice' | 'condition' | 'enabled' | 'note' | 'soundId' | 'status'>>
    ) => {
      const res = await apiFetch<{ alert: PriceAlert }>(`/api/alerts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      if (res.alert) {
        setAlerts((prev) => prev.map((a) => (a.id === id ? res.alert : a)));
      }
    },
    []
  );

  const handleDeletePriceAlert = useCallback(async (id: string) => {
    await apiFetch(`/api/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  useEffect(() => {
    const onClientFired = (ev: Event) => {
      const id = (ev as CustomEvent<{ id?: string }>).detail?.id;
      if (id) {
        recentFiredAlertAudioRef.current.add(id);
      }
    };
    window.addEventListener('ah-price-alert-triggered', onClientFired);
    return () => window.removeEventListener('ah-price-alert-triggered', onClientFired);
  }, []);
  const [paperState, setPaperState] = useState<PaperAccountState | null>(null);
  const [tradingOverview, setTradingOverview] = useState<TradingOverviewResponse | null>(null);
  const [activeTradingAccount, setActiveTradingAccount] = useState<TradingAccountType>(() => {
    try {
      return localStorage.getItem('ah_active_trading_account') === 'REAL' ? 'REAL' : 'DEMO';
    } catch {
      return 'DEMO';
    }
  });

  const [vipMessages, setVipMessages] = useState<VipMessage[]>([]);
  const [tradersPosts, setTradersPosts] = useState<TradersPost[]>([]);
  const [vipSubTab, setVipSubTab] = useState<'feed' | 'signals' | 'meeting' | undefined>(undefined);
  const [userProfile, setUserProfile] = useState<UserProfileData | null>(null);
  const [vipMember, setVipMember] = useState<VipMember | null>(null);
  const [onlineCount, setOnlineCount] = useState(1);

  const [exnessStatus, setExnessStatus] = useState<{ configured: boolean; message: string }>({
    configured: false,
    message: 'Market Feed Ready',
  });

  const [runtimePolicy, setRuntimePolicy] = useState<RuntimeTerminalAccessPolicy | null>(null);
  const [rightAiOpen, setRightAiOpen] = useState(false);
  const [bottomTerminalOpen, setBottomTerminalOpen] = useState(false);
  const [smartSearchOpen, setSmartSearchOpen] = useState(false);
  const aiRunningRef = useRef(false);
  const [executingAiSetup, setExecutingAiSetup] = useState(false);
  const [lastAutoTradeStatus, setLastAutoTradeStatus] = useState<{
    statusBadge: 'AUTO_EXECUTED' | 'WAITING_MANUAL' | 'BLOCKED' | 'CONFLICT_BLOCKED' | 'SKIPPED';
    reason: string;
    accountType: TradingAccountType;
  } | null>(null);

  const [indicators, setIndicators] = useState<ChartIndicatorsState>(() => {
    try {
      const saved = localStorage.getItem('ah_indicators_v1');
      return saved ? { ...DEFAULT_CHART_INDICATORS, ...JSON.parse(saved) } : DEFAULT_CHART_INDICATORS;
    } catch {
      return DEFAULT_CHART_INDICATORS;
    }
  });
  const [indicatorSettings, setIndicatorSettings] = useState<IndicatorSettingsConfig>(() => {
    try {
      const saved = localStorage.getItem('ah_indicator_settings_v1');
      return saved ? { ...DEFAULT_INDICATOR_SETTINGS, ...JSON.parse(saved) } : DEFAULT_INDICATOR_SETTINGS;
    } catch {
      return DEFAULT_INDICATOR_SETTINGS;
    }
  });
  const [chartSettings, setChartSettings] = useState<ChartSettingsConfig>(() => {
    try {
      const saved = localStorage.getItem('ah_chart_settings_v1');
      return saved ? { ...DEFAULT_CHART_SETTINGS, ...JSON.parse(saved) } : DEFAULT_CHART_SETTINGS;
    } catch {
      return DEFAULT_CHART_SETTINGS;
    }
  });

  const isOnline = useOnlineStatus();
  const [themeMode, setThemeMode] = useState<AppThemeMode>(() => loadAppThemeMode());
  const [wsConnected, setWsConnected] = useState(false);
  const [firebaseConnected, setFirebaseConnected] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(() => loadOfflineWorkspaceCache()?.lastSyncedAt || null);
  const [offlineSyncing, setOfflineSyncing] = useState(false);
  const [notifications, setNotifications] = useState<TerminalNotification[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState<boolean>(() => isAudioAutoplayBlocked());
  const [soundBannerDismissed, setSoundBannerDismissed] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<NativeNotificationPermission>(() =>
    getNotificationPermission()
  );

  const activeTabRef = useRef<SidebarTabId>(activeTab);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    try {
      localStorage.setItem('ah_sidebar_expanded_v1', sidebarExpanded ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
  }, [sidebarExpanded]);

  useEffect(() => {
    const cleanup = initGlobalAudioUnlock();
    const syncUnlock = () => setAudioBlocked(isAudioAutoplayBlocked());
    syncUnlock();
    window.addEventListener(AUDIO_UNLOCK_EVENT, syncUnlock);
    return () => {
      cleanup();
      window.removeEventListener(AUDIO_UNLOCK_EVENT, syncUnlock);
    };
  }, []);

  const wsRef = useRef<WebSocket | null>(null);
  const meetingWsQueueRef = useRef<Array<{ type: string; payload?: unknown }>>([]);
  const reconnectSyncInFlightRef = useRef(false);
  const wsReconnectAttemptRef = useRef(0);
  const wsHasConnectedOnceRef = useRef(false);
  const wsLastPongAtRef = useRef(0);
  const recentWsEventKeysRef = useRef<Map<string, number>>(new Map());
  const [appUpdate, setAppUpdate] = useState<AppUpdateState>({
    updateAvailable: false,
    versionLabel: null,
    deferredDuringCall: false,
    isUpdating: false,
  });
  const settingsRef = useRef(chartSettings);
  useEffect(() => {
    settingsRef.current = chartSettings;
  }, [chartSettings]);

  useEffect(() => {
    initAppUpdater();
    return subscribeAppUpdates(setAppUpdate);
  }, []);

  // Apply theme mode & CSS variables consistently across terminal
  useEffect(() => {
    const activeUserThemeId = loadActiveUserThemeId();
    const resolved = resolveUserThemeById(activeUserThemeId);
    if (activeUserThemeId && activeUserThemeId !== 'dark' && activeUserThemeId !== 'light') {
      applyUserAppTheme(resolved, false);
    } else {
      applyAppThemeMode(themeMode);
    }
  }, [themeMode]);

  // Permanently synchronize saved App Theme with backend without overwriting explicit local choices
  useEffect(() => {
    if (!session || session.role === 'ADMIN' || !getSessionToken()) return;
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')) return;
    let alive = true;
    apiFetch<{
      ok: boolean;
      hasSavedPreferences?: boolean;
      preferences?: {
        appThemeId?: string;
        customThemes?: UserAppThemePreset[];
        updatedAt?: string;
      };
    }>('/api/user/preferences/visual')
      .then((res) => {
        if (!alive || !res?.preferences) return;
        const localCustom = loadSavedCustomThemes();
        const serverCustom = Array.isArray(res.preferences.customThemes)
          ? res.preferences.customThemes
          : [];
        const hasServerPref = Boolean(res.hasSavedPreferences);
        const mergedCustom = hasServerPref
          ? serverCustom.length > 0
            ? mergeCustomThemes(localCustom, serverCustom)
            : localCustom
          : localCustom;
        const localHasTheme = hasStoredUserTheme();
        const localId = loadActiveUserThemeId();
        const localTs = Date.parse(loadUserThemeUpdatedAt() || '') || 0;
        const serverTs = Date.parse(res.preferences.updatedAt || '') || 0;
        const serverId = res.preferences.appThemeId || '';

        const localIsNewer = localHasTheme && (!hasServerPref || (localTs > 0 && localTs > serverTs));

        if (localIsNewer) {
          const localPreset = resolveUserThemeById(localId, mergedCustom);
          applyUserAppTheme(localPreset, false);
          saveCustomThemesLocal(mergedCustom);
          setThemeMode(localPreset.isDark ? 'dark' : 'light');
          void apiFetch('/api/user/preferences/visual', {
            method: 'PATCH',
            body: JSON.stringify({
              appThemeId: localPreset.id,
              customThemes: mergedCustom,
            }),
          }).catch(() => undefined);
          return;
        }

        const effectiveCustom = hasServerPref && serverTs >= localTs ? serverCustom : mergedCustom;
        if (effectiveCustom.length > 0 || (hasServerPref && serverTs > localTs)) {
          saveCustomThemesLocal(effectiveCustom);
        }
        if (hasServerPref && serverId) {
          const resolved = resolveUserThemeById(serverId, effectiveCustom);
          applyUserAppTheme(resolved, true, res.preferences.updatedAt);
          setThemeMode(resolved.isDark ? 'dark' : 'light');
        }
      })
      .catch(() => {
        // Keep local preference if offline
      });
    return () => {
      alive = false;
    };
  }, [session?.sub, session?.role]);

  useEffect(() => {
    try {
      localStorage.setItem('ah_indicators_v1', JSON.stringify(indicators));
    } catch {
      // Ignore storage quota
    }
  }, [indicators]);

  useEffect(() => {
    try {
      localStorage.setItem('ah_indicator_settings_v1', JSON.stringify(indicatorSettings));
    } catch {
      // Ignore storage quota
    }
  }, [indicatorSettings]);

  useEffect(() => {
    try {
      localStorage.setItem('ah_chart_settings_v1', JSON.stringify(chartSettings));
    } catch {
      // Ignore storage quota
    }
  }, [chartSettings]);

  const handleChangeThemeMode = useCallback((mode: AppThemeMode) => {
    setThemeMode(mode);
    saveAppThemeMode(mode);
  }, []);

  const handleActiveTradingAccountChange = useCallback(
    (mode: TradingAccountType) => {
      setActiveTradingAccount(mode);
      try {
        localStorage.setItem('ah_active_trading_account', mode);
      } catch {
        // ignore storage quota
      }
      if (session && getSessionToken() && isOnline) {
        void apiFetch('/api/user-workspace', {
          method: 'PUT',
          body: JSON.stringify({ activeTradingAccount: mode }),
        }).catch(() => undefined);
      }
    },
    [session, isOnline]
  );

  const loadTradingOverview = useCallback(async () => {
    if (!getSessionToken()) return;
    try {
      const ov = await apiFetch<TradingOverviewResponse>('/api/trading/account-overview');
      setTradingOverview(ov);
    } catch {
      // Non-fatal fallback
    }
  }, []);

  const handleTradingOverviewChange = useCallback(
    (ov: TradingOverviewResponse | null) => {
      if (ov) {
        setTradingOverview(ov);
      } else {
        void loadTradingOverview();
      }
    },
    [loadTradingOverview]
  );

  const workspaceHydratedRef = useRef(false);

  // Hydrate cached offline workspace whenever user opens app cleanly (especially offline)
  useEffect(() => {
    if (!session || needsAppAccessUnlock) return;
    const cached = loadOfflineWorkspaceCache();
    if (!cached) return;
    if (cached.lastSyncedAt) setLastSyncedAt(cached.lastSyncedAt);
    if (cached.activeSymbol && selectedSymbol === 'XAUUSD') {
      setSelectedSymbol(cached.activeSymbol);
    }
    if (cached.timeframe && selectedTimeframe === '1H') {
      setSelectedTimeframe(cached.timeframe as Timeframe);
    }
    if (cached.userProfile) {
      setUserProfile((prev) => prev || cached.userProfile || null);
    }
    if (cached.tradingOverview) {
      setTradingOverview((prev) => prev || cached.tradingOverview || null);
    }
    if (cached.paperState) {
      setPaperState((prev) => prev || cached.paperState || null);
    }
    if (Array.isArray(cached.alerts) && cached.alerts.length > 0) {
      setAlerts((prev) => (prev.length > 0 ? prev : cached.alerts || []));
    }
    if (Array.isArray(cached.quotes) && cached.quotes.length > 0) {
      setQuotes((prev) => (prev.length > 0 ? prev : cached.quotes || []));
    }
  }, [session?.sub, needsAppAccessUnlock]); // eslint-disable-line react-hooks/exhaustive-deps

  // Persist offline-ready workspace snapshot whenever live synced state updates while online
  useEffect(() => {
    if (!session || !isOnline || !getSessionToken()) return;
    const timer = setTimeout(() => {
      const nowIso = new Date().toISOString();
      saveOfflineWorkspaceCache({
        activeSymbol: selectedSymbol,
        timeframe: selectedTimeframe,
        activeTradingAccount,
        userProfile,
        tradingOverview,
        paperState,
        alerts,
        ...(quotes.length > 0 ? { quotes, lastMarketSyncAt: nowIso } : {}),
        lastSyncedAt: nowIso,
      });
      setLastSyncedAt(nowIso);
    }, 600);
    return () => clearTimeout(timer);
  }, [
    session?.sub,
    isOnline,
    selectedSymbol,
    selectedTimeframe,
    activeTradingAccount,
    userProfile,
    tradingOverview,
    paperState,
    alerts,
    quotes.length,
  ]);

  // Debounced server + Firestore sync for user workspace preferences after initial hydration
  useEffect(() => {
    if (!session || !workspaceHydratedRef.current || !getSessionToken() || !isOnline) return;
    const timer = setTimeout(() => {
      const payload = {
        themeMode,
        activeTradingAccount,
        indicators: indicators as unknown as Record<string, unknown>,
        indicatorSettings: indicatorSettings as unknown as Record<string, unknown>,
        chartSettings: chartSettings as unknown as Record<string, unknown>,
        voiceSettings: loadVoiceSettings() as unknown as Record<string, unknown>,
        defaultSymbol: selectedSymbol,
        defaultTimeframe: selectedTimeframe,
      };
      void apiFetch('/api/user-workspace', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }).catch(() => undefined);
      void syncUserWorkspaceToFirestore(payload).catch(() => undefined);
    }, 900);
    return () => clearTimeout(timer);
  }, [
    session,
    isOnline,
    themeMode,
    activeTradingAccount,
    indicators,
    indicatorSettings,
    chartSettings,
    selectedSymbol,
    selectedTimeframe,
  ]);

  const pushNotification = useCallback(
    (title: string, detail: string, level: 'info' | 'success' | 'warning' = 'info', tag?: string) => {
      const entry: TerminalNotification = {
        id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title,
        detail,
        level,
        read: false,
        timestamp: new Date().toISOString(),
      };
      setNotifications((prev) => [entry, ...prev].slice(0, 120));

      if (settingsRef.current.soundAlerts) {
        playAlertTone();
      }
      if (settingsRef.current.nativeNotifications) {
        void showNativeSystemNotification({
          title,
          body: detail,
          tag: tag || `ah-notif-${Date.now()}`,
        });
      }
    },
    []
  );

  // Boot & restore persistent session
  useEffect(() => {
    setUnauthorizedHandler((reason) => {
      setNeedsAppAccessUnlock(false);
      setAccessGateAccount(null);
      setSession(null);
      setGateNotice(reason || 'Your terminal session expired or was revoked. Please sign in again.');
    });
    setAppAccessRequiredHandler(() => {
      setNeedsAppAccessUnlock(true);
    });

    let active = true;
    restoreSession()
      .then(async (res) => {
        if (!active) return;
        if (res.authenticated && res.session) {
          setSession(res.session as AppSession);
          if (res.member) setVipMember(res.member);
          setAccessGateAccount({ ahUid: res.ahUid, maskedEmail: res.maskedEmail });
          const mustLock = Boolean(res.requiresAppAccessPassword ?? res.appAccessPasswordEnabled);
          if (mustLock && res.session.role !== 'ADMIN') {
            setNeedsAppAccessUnlock(true);
          } else {
            try {
              const me = await apiFetch<{
                appAccessPasswordEnabled?: boolean;
                identityCardGateRequired?: boolean;
                ahUid?: string;
                maskedEmail?: string;
              }>('/api/identity/me');
              if (active && me) {
                setAccessGateAccount({ ahUid: me.ahUid, maskedEmail: me.maskedEmail });
                if (me.appAccessPasswordEnabled && res.session.role !== 'ADMIN') {
                  setNeedsAppAccessUnlock(true);
                }
                if (me.identityCardGateRequired && res.session.role !== 'ADMIN') {
                  setNeedsIdentityCardGate(true);
                }
              }
            } catch {
              // Offline / legacy fallback
            }
          }
        } else if (res.securityRevoked) {
          setGateNotice('Security alert detected on your previous session. All sessions were invalidated — please sign in again.');
        }
      })
      .finally(() => {
        if (active) setBootingSession(false);
      });

    return () => {
      active = false;
      setUnauthorizedHandler(null);
      setAppAccessRequiredHandler(null);
    };
  }, []);

  // Global deduplicated client runtime error capture -> Admin AH Errors monitor
  useEffect(() => {
    if (!session || needsAppAccessUnlock) return;
    const recentErrors = new Map<string, number>();

    const reportClientError = (message: string, context: string, stack?: string) => {
      const cleanMsg = String(message || '').trim().slice(0, 500);
      if (!cleanMsg) return;
      if (/ResizeObserver loop|Script error\.?|WebSocket/i.test(cleanMsg)) return;
      const token = getSessionToken();
      if (!token) return;
      const now = Date.now();
      const prev = recentErrors.get(cleanMsg);
      if (prev && now - prev < 60_000) return;
      recentErrors.set(cleanMsg, now);
      if (recentErrors.size > 40) {
        const oldestKey = recentErrors.keys().next().value;
        if (oldestKey) recentErrors.delete(oldestKey);
      }
      void fetch('/api/terminal/report-error', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          severity: 'ERROR',
          message: cleanMsg,
          context,
          stack: stack ? String(stack).slice(0, 3500) : undefined,
        }),
      }).catch(() => undefined);
    };

    const onWindowError = (ev: ErrorEvent) => {
      const msg = ev.error instanceof Error ? ev.error.message : ev.message;
      const stk = ev.error instanceof Error ? ev.error.stack : `${ev.filename || ''}:${ev.lineno || 0}`;
      reportClientError(msg, `window.error (${activeTab})`, stk);
    };

    const onUnhandledRejection = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      const msg = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Unhandled promise rejection';
      const stk = reason instanceof Error ? reason.stack : undefined;
      reportClientError(msg, `unhandledrejection (${activeTab})`, stk);
    };

    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, [session, activeTab]);

  // Monitor Firebase auth + Firestore connection
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (user) {
        const ok = await testFirestoreConnection();
        setFirebaseConnected(ok);
        await ensureUserProfileInFirestore().catch(() => undefined);
        if (getSessionToken()) {
          apiFetch<{ member?: VipMember }>('/api/vip/link-firebase', {
            method: 'POST',
            body: JSON.stringify({
              firebaseUid: user.uid,
              email: user.email || undefined,
              displayName: user.displayName || undefined,
            }),
          })
            .then((r) => {
              if (r.member) setVipMember(r.member);
            })
            .catch(() => undefined);
        }
      } else {
        setFirebaseConnected(false);
      }
    });
    return () => unsub();
  }, []);

  const loadRuntimePolicy = useCallback(async () => {
    if (!getSessionToken()) return;
    try {
      const res = await apiFetch<{
        policy?: RuntimeTerminalAccessPolicy;
        adminRole?: AppSession['adminRole'];
        permissions?: AppSession['permissions'];
      } & Partial<RuntimeTerminalAccessPolicy>>('/api/terminal/access-policy');
      const policy = res.policy ?? (res.sections && res.maintenance ? (res as RuntimeTerminalAccessPolicy) : null);
      if (!policy) return;
      setRuntimePolicy(policy);
      if (policy.serverTimeMs) syncServerClock(policy.serverTimeMs);
      if (policy.instruments && policy.instruments.length > 0) {
        setInstruments(policy.instruments);
      }
      if (res.adminRole || res.permissions) {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                ...(res.adminRole ? { adminRole: res.adminRole } : {}),
                ...(res.permissions ? { permissions: res.permissions } : {}),
              }
            : prev
        );
      }
      if (policy.suspended && session?.role !== 'ADMIN') {
        setGateNotice(policy.suspendReason || 'Your account has been temporarily suspended by Admin.');
      }
    } catch {
      // Non-fatal fallback
    }
  }, [session?.role]);

  const loadQuotes = useCallback(async () => {
    if (!getSessionToken()) return;
    setLoadingQuotes(true);
    try {
      const data = await apiFetch<{ quotes: MarketQuote[]; serverTimeMs?: number }>('/api/market/quotes');
      setQuotes(data.quotes || []);
      if (data.serverTimeMs) syncServerClock(data.serverTimeMs);
    } catch {
      // Handled gracefully
    } finally {
      setLoadingQuotes(false);
    }
  }, []);

  const loadInitialWorkspace = useCallback(async () => {
    if (!getSessionToken()) return;
    await loadRuntimePolicy();
    try {
      const [
        instRes,
        sigRes,
        journalRes,
        alertRes,
        paperRes,
        stratRes,
        vipRes,
        statusRes,
        profileRes,
        postsRes,
        notifRes,
      ] = await Promise.allSettled([
        apiFetch<{ instruments: MarketInstrument[]; exness?: { configured: boolean; message: string } }>(
          '/api/market/instruments'
        ),
        apiFetch<{ signals: TradeSignal[] }>('/api/signals'),
        apiFetch<{ entries: JournalEntry[] }>('/api/journal'),
        apiFetch<{ alerts: PriceAlert[] }>('/api/alerts'),
        apiFetch<{ state: PaperAccountState }>('/api/paper/state'),
        apiFetch<{ strategy: UserCustomStrategy | null }>('/api/ai/strategy'),
        apiFetch<{ messages: VipMessage[]; member?: VipMember; onlineCount?: number }>('/api/vip/messages'),
        apiFetch<{ isAdmin?: boolean }>('/api/admin/status'),
        apiFetch<{ profile: UserProfileData }>('/api/profile/me'),
        apiFetch<{ posts: TradersPost[] }>('/api/traders/posts'),
        apiFetch<{ notifications: UserNotificationRecord[] }>('/api/notifications/me'),
      ]);
      void loadTradingOverview();

      if (instRes.status === 'fulfilled') {
        setInstruments(instRes.value.instruments || []);
        if (instRes.value.exness) setExnessStatus(instRes.value.exness);
      }
      if (sigRes.status === 'fulfilled') {
        const list = sigRes.value.signals || [];
        setSignals(list);
        if (list.length > 0) setActiveSignal(list[0]);
      }
      if (journalRes.status === 'fulfilled') setJournal(journalRes.value.entries || []);
      if (alertRes.status === 'fulfilled') setAlerts(alertRes.value.alerts || []);
      if (paperRes.status === 'fulfilled' && paperRes.value.state) setPaperState(paperRes.value.state);
      if (stratRes.status === 'fulfilled') setCustomStrategy(stratRes.value.strategy || null);
      if (vipRes.status === 'fulfilled') {
        setVipMessages(vipRes.value.messages || []);
        if (vipRes.value.member) setVipMember(vipRes.value.member);
        if (vipRes.value.onlineCount !== undefined) setOnlineCount(vipRes.value.onlineCount);
      }
      if (statusRes.status === 'fulfilled' && statusRes.value.isAdmin && session?.role !== 'ADMIN') {
        setSession((prev) => (prev ? { ...prev, role: 'ADMIN' } : prev));
      }
      if (profileRes.status === 'fulfilled' && profileRes.value.profile) {
        setUserProfile(profileRes.value.profile);
      }
      if (postsRes.status === 'fulfilled' && Array.isArray(postsRes.value.posts)) {
        setTradersPosts(postsRes.value.posts);
      }
      if (notifRes.status === 'fulfilled' && Array.isArray(notifRes.value.notifications)) {
        const serverNotes: TerminalNotification[] = notifRes.value.notifications.map((n) => ({
          id: n.id,
          title: n.title,
          detail: n.detail,
          level: n.level,
          read: n.read,
          timestamp: n.createdAt,
          announcementId: n.announcementId,
          deepLinkUrl: n.deepLinkUrl,
          category: n.category,
          readAt: n.readAt,
          clickedAt: n.clickedAt,
        }));
        setNotifications((prev) => {
          const seen = new Set(serverNotes.map((n) => n.id));
          const merged = [...serverNotes, ...prev.filter((n) => !seen.has(n.id))];
          merged.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
          return merged.slice(0, 120);
        });
      }

      // Non-destructive workspace hydration & one-time localStorage migration
      try {
        const wsRes = await apiFetch<{
          workspace: {
            themeMode?: AppThemeMode;
            activeTradingAccount?: TradingAccountType;
            indicators?: Partial<ChartIndicatorsState>;
            indicatorSettings?: Partial<IndicatorSettingsConfig>;
            chartSettings?: Partial<ChartSettingsConfig>;
            voiceSettings?: Record<string, unknown>;
            defaultSymbol?: string;
            defaultTimeframe?: Timeframe;
            migratedFromLocalAt?: string;
          } | null;
        }>('/api/user-workspace');
        const serverWs = wsRes.workspace;
        if (serverWs) {
          if (serverWs.themeMode === 'dark' || serverWs.themeMode === 'light') {
            // Only apply workspace dark/light fallback when no explicit user theme is stored locally
            if (syncWorkspaceThemeModeOnly(serverWs.themeMode)) {
              setThemeMode(serverWs.themeMode);
            }
          }
          if (serverWs.activeTradingAccount === 'REAL' || serverWs.activeTradingAccount === 'DEMO') {
            setActiveTradingAccount(serverWs.activeTradingAccount);
            try {
              localStorage.setItem('ah_active_trading_account', serverWs.activeTradingAccount);
            } catch {
              // ignore storage quota
            }
          }
          if (serverWs.indicators && typeof serverWs.indicators === 'object') {
            setIndicators((prev) => ({ ...prev, ...serverWs.indicators }));
          }
          if (serverWs.indicatorSettings && typeof serverWs.indicatorSettings === 'object') {
            setIndicatorSettings((prev) => ({ ...prev, ...serverWs.indicatorSettings }));
          }
          if (serverWs.chartSettings && typeof serverWs.chartSettings === 'object') {
            setChartSettings((prev) => ({ ...prev, ...serverWs.chartSettings }));
          }
          if (serverWs.voiceSettings && typeof serverWs.voiceSettings === 'object') {
            saveVoiceSettings(sanitizeVoiceSettings(serverWs.voiceSettings));
          }
          if (serverWs.defaultSymbol) {
            setSelectedSymbol(serverWs.defaultSymbol);
          }
          if (serverWs.defaultTimeframe) {
            setSelectedTimeframe(serverWs.defaultTimeframe);
          }
        } else {
          // Server workspace empty: migrate existing browser localStorage settings non-destructively
          await apiFetch('/api/user-workspace', {
            method: 'PUT',
            body: JSON.stringify({
              themeMode: loadAppThemeMode(),
              activeTradingAccount,
              indicators,
              indicatorSettings,
              chartSettings,
              voiceSettings: loadVoiceSettings(),
              defaultSymbol: selectedSymbol,
              defaultTimeframe: selectedTimeframe,
              migratedFromLocalAt: new Date().toISOString(),
            }),
          });
        }
        workspaceHydratedRef.current = true;
      } catch {
        workspaceHydratedRef.current = true;
      }
    } finally {
      await loadQuotes();
    }
  }, [loadQuotes, loadRuntimePolicy, session?.role]);

  useEffect(() => {
    if (!session || needsAppAccessUnlock) return;
    void loadInitialWorkspace();
  }, [session?.sub, needsAppAccessUnlock]); // eslint-disable-line react-hooks/exhaustive-deps

  // Real-time WebSocket stream, heartbeat watchdog, backoff reconnect & automatic recovery
  useEffect(() => {
    if (!session || needsAppAccessUnlock) return;
    void hydratePushPreferencesFromServer();
    // Seed initial unread chat badge without waiting for user to open AH Chat
    void apiFetch<{ conversations?: Array<{ unreadCount?: number }> }>('/api/chat/bootstrap')
      .then((data) => {
        const total = Array.isArray(data?.conversations)
          ? data.conversations.reduce((sum, c) => sum + Number(c?.unreadCount || 0), 0)
          : 0;
        setUnreadChatCount(total);
      })
      .catch(() => undefined);

    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const markWsEventFresh = (key: string): boolean => {
      if (!key) return true;
      const now = Date.now();
      const map = recentWsEventKeysRef.current;
      const prev = map.get(key);
      if (prev && now - prev < 45_000) return false;
      map.set(key, now);
      if (map.size > 250) {
        const oldest = map.keys().next().value;
        if (oldest) map.delete(oldest);
      }
      return true;
    };

    const BACKOFF_SCHEDULE_MS = [1000, 2000, 5000, 10000, 20000, 30000];

    const connect = () => {
      if (disposed) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const activeToken = getSessionToken();
      if (!activeToken) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(activeToken)}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!disposed) {
          const isReconnect = wsHasConnectedOnceRef.current;
          wsHasConnectedOnceRef.current = true;
          wsReconnectAttemptRef.current = 0;
          wsLastPongAtRef.current = Date.now();
          setWsConnected(true);
          try {
            ws.send(
              JSON.stringify({
                type: 'market:subscribe',
                payload: { symbol: selectedSymbol, timeframe: selectedTimeframe },
              })
            );
            if (meetingWsQueueRef.current.length > 0) {
              const queued = meetingWsQueueRef.current.splice(0, meetingWsQueueRef.current.length);
              for (const item of queued) {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify(item));
                }
              }
            }
          } catch {
            // Ignore initial sub error
          }
          if (isReconnect) {
            void loadTradingOverview();
            void loadRuntimePolicy();
            syncSharedCollections();
            void loadQuotes();
            window.dispatchEvent(new CustomEvent('ah:ws-reconnected'));
          }
        }
      };

      ws.onclose = () => {
        if (!disposed) {
          setWsConnected(false);
          if (typeof navigator === 'undefined' || navigator.onLine) {
            const idx = Math.min(wsReconnectAttemptRef.current, BACKOFF_SCHEDULE_MS.length - 1);
            const delayMs = BACKOFF_SCHEDULE_MS[idx];
            wsReconnectAttemptRef.current += 1;
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(connect, delayMs);
          }
        }
      };

      ws.onerror = () => {
        // Closed handler handles reconnect
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data || '{}')) as {
            type: string;
            payload?: any;
            data?: any;
          };
          const payload = msg.payload !== undefined ? msg.payload : msg.data;
          if (msg.type === 'pong') {
            wsLastPongAtRef.current = Date.now();
            if (payload?.serverTimeMs) syncServerClock(payload.serverTimeMs);
            return;
          }
          if (typeof msg.type === 'string' && msg.type.startsWith('call:')) {
            window.dispatchEvent(new CustomEvent('ah-direct-call-ws', { detail: { type: msg.type, payload } }));
            return;
          }
          if (
            typeof msg.type === 'string' &&
            (msg.type.startsWith('chat:') || msg.type.startsWith('status:') || msg.type === 'presence:update')
          ) {
            window.dispatchEvent(new CustomEvent('ah-normal-chat-ws', { detail: { type: msg.type, payload } }));
            if (msg.type === 'chat:message' && payload?.message) {
              const cm = payload.message as {
                id?: string;
                senderId?: string;
                senderDisplayName?: string;
                content?: string;
                attachments?: Array<{ kind?: string }>;
              };
              if (cm.id && cm.senderId && cm.senderId !== session.sub && markWsEventFresh(`chatmsg-${cm.id}`)) {
                const claimed = shouldClaimNotificationEvent(`chatmsg-${cm.id}`);
                const viewingChat = activeTabRef.current === 'chat' && !document.hidden;
                if (!viewingChat) {
                  setUnreadChatCount((c) => c + 1);
                }
                if (claimed) {
                  const preview =
                    (cm.content || '').trim().slice(0, 90) ||
                    (cm.attachments?.[0]?.kind === 'VOICE'
                      ? 'Sent a voice message'
                      : cm.attachments?.[0]?.kind === 'IMAGE'
                      ? 'Sent a photo'
                      : cm.attachments?.[0]?.kind === 'VIDEO'
                      ? 'Sent a video'
                      : 'New message received');
                  if (!viewingChat) {
                    pushNotification(
                      `${cm.senderDisplayName || 'AH Chat'}`,
                      preview,
                      'info',
                      `chatmsg-${cm.id}`
                    );
                  } else {
                    playMessageChime(undefined, 'messages', `chatmsg-chime-${cm.id}`);
                  }
                }
              }
            }
            return;
          }
          switch (msg.type) {
            case 'market:tick': {
              const tick = payload as MarketTick;
              if (!tick) break;
              setLatestTick(tick);
              if (tick.serverTimeMs) syncServerClock(tick.serverTimeMs);
              setQuotes((prev) =>
                prev.map((q) =>
                  q.symbol === tick.symbol
                    ? {
                        ...q,
                        price: tick.price,
                        bid: tick.bid,
                        ask: tick.ask,
                        change24hPct: tick.change24hPct,
                        timestamp: tick.timestamp,
                        latencyMs: tick.latencyMs ?? q.latencyMs,
                        marketStatus: tick.marketStatus ?? q.marketStatus,
                      }
                    : q
                )
              );
              break;
            }
            case 'market:candle': {
              if (payload) setLatestLiveCandle(payload as LiveCandleUpdate);
              break;
            }
            case 'market:quotes': {
              const nextQuotes = Array.isArray(payload)
                ? (payload as MarketQuote[])
                : Array.isArray(payload?.quotes)
                ? (payload.quotes as MarketQuote[])
                : null;
              if (nextQuotes) setQuotes(nextQuotes);
              if (payload?.serverTimeMs) syncServerClock(payload.serverTimeMs);
              break;
            }
            case 'signal:created': {
              const sig = payload as TradeSignal;
              if (!sig) break;
              setSignals((prev) => [sig, ...prev.filter((s) => s.id !== sig.id)]);
              setActiveSignal(sig);
              if (markWsEventFresh(`signal-${sig.id}`)) {
                pushNotification(
                  `AI Signal: ${sig.symbol} ${sig.direction}`,
                  `Entry ${sig.entry} · SL ${sig.stopLoss} · TP1 ${sig.tp1}`,
                  'info',
                  `signal-${sig.id}`
                );
              }
              break;
            }
            case 'signal:updated': {
              const sig = payload as TradeSignal;
              if (!sig) break;
              setSignals((prev) => prev.map((s) => (s.id === sig.id ? sig : s)));
              setActiveSignal((prev) => (prev?.id === sig.id ? sig : prev));
              if (
                ['TP1_HIT', 'TP2_HIT', 'TP3_HIT', 'SL_HIT'].includes(sig.status) &&
                markWsEventFresh(`sig-upd-${sig.id}-${sig.status}`)
              ) {
                pushNotification(
                  `${sig.symbol} ${sig.status}`,
                  `Trade ${sig.tradeCode} updated to ${sig.status}`,
                  sig.status === 'SL_HIT' ? 'warning' : 'success',
                  `sig-upd-${sig.id}-${sig.status}`
                );
              }
              break;
            }
            case 'journal:created': {
              const entry = payload as JournalEntry;
              if (entry) setJournal((prev) => [entry, ...prev.filter((j) => j.id !== entry.id)]);
              break;
            }
            case 'journal:updated': {
              const entry = payload as JournalEntry;
              if (entry) setJournal((prev) => prev.map((j) => (j.id === entry.id ? entry : j)));
              break;
            }
            case 'alert:triggered': {
              const alert = payload as PriceAlert;
              if (!alert) break;
              setAlerts((prev) => prev.map((a) => (a.id === alert.id ? alert : a)));
              if (!recentFiredAlertAudioRef.current.has(alert.id)) {
                recentFiredAlertAudioRef.current.add(alert.id);
                playCustomAlertSound(alert.soundId);
              }
              pushNotification(
                `Price Alert: ${alert.symbol}`,
                `${alert.symbol} ${alert.condition} ${alert.targetPrice}`,
                'warning',
                `alert-${alert.id}`
              );
              break;
            }
            case 'vip:init': {
              if (Array.isArray(payload?.messages)) setVipMessages(payload.messages);
              if (payload?.member) setVipMember(payload.member);
              if (typeof payload?.onlineCount === 'number') setOnlineCount(payload.onlineCount);
              void loadTradingOverview();
              if (typeof payload?.adminStateRevision === 'number') {
                void loadRuntimePolicy();
              }
              void syncSharedCollections();
              window.dispatchEvent(new CustomEvent('ah-meeting-ws', { detail: { type: msg.type, payload } }));
              break;
            }
            case 'meeting:state':
            case 'meeting:slots':
            case 'meeting:ended':
            case 'meeting:kicked':
            case 'meeting:error':
            case 'meeting:rtc_offer':
            case 'meeting:rtc_answer':
            case 'meeting:rtc_ice':
            case 'meeting:rtc_reoffer_request':
            case 'meeting:rtc_peer_unavailable': {
              window.dispatchEvent(new CustomEvent('ah-meeting-ws', { detail: { type: msg.type, payload } }));
              break;
            }
            case 'vip:message': {
              const m = payload as VipMessage;
              if (m) {
                setVipMessages((prev) => [...prev.filter((x) => x.id !== m.id), m]);
                if (
                  m.senderId &&
                  m.senderId !== session.sub &&
                  markWsEventFresh(`vipmsg-${m.id}`) &&
                  shouldClaimNotificationEvent(`vipmsg-${m.id}`)
                ) {
                  const viewingVip = activeTabRef.current === 'chat' && !document.hidden;
                  if (!viewingVip) {
                    pushNotification(
                      `Chat · ${m.senderName || 'Trader'}`,
                      (m.text || '').trim().slice(0, 90) || 'New message',
                      'info',
                      `vipmsg-${m.id}`
                    );
                  } else {
                    playMessageChime(undefined, 'messages', `vipmsg-chime-${m.id}`);
                  }
                }
              }
              break;
            }
            case 'vip:updated':
            case 'vip:reaction':
            case 'vip:pin': {
              const updated = payload as VipMessage;
              if (updated) setVipMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
              break;
            }
            case 'vip:deleted':
            case 'vip:delete': {
              const id = payload?.id;
              if (id) setVipMessages((prev) => prev.filter((m) => m.id !== id));
              break;
            }
            case 'vip:member_updated': {
              if (payload?.id === session.sub) setVipMember(payload as VipMember);
              break;
            }
            case 'vip:presence':
            case 'vip:online': {
              if (typeof payload?.onlineCount === 'number') setOnlineCount(payload.onlineCount);
              else if (typeof payload?.count === 'number') setOnlineCount(payload.count);
              break;
            }
            case 'paper:updated': {
              if (payload) setPaperState(payload as PaperAccountState);
              void loadTradingOverview();
              break;
            }
            case 'trading:positions_updated': {
              if (payload && typeof payload === 'object') {
                const targetTraderId = typeof payload.traderId === 'string' ? payload.traderId : null;
                if (targetTraderId && targetTraderId !== session.sub) {
                  break;
                }
                const ov = 'overview' in payload && payload.overview && typeof payload.overview === 'object'
                  ? (payload.overview as TradingOverviewResponse)
                  : 'demo' in payload
                  ? (payload as TradingOverviewResponse)
                  : null;
                if (ov && 'demo' in ov) {
                  setTradingOverview(ov);
                } else {
                  void loadTradingOverview();
                }
              } else {
                void loadTradingOverview();
              }
              window.dispatchEvent(new CustomEvent('ah:trading-updated', { detail: payload }));
              break;
            }
            case 'traders:post_created': {
              const post = payload as TradersPost;
              if (post?.id) {
                setTradersPosts((prev) => [post, ...prev.filter((p) => p.id !== post.id)]);
              }
              break;
            }
            case 'traders:post_updated': {
              const post = payload as TradersPost;
              if (post?.id) {
                setTradersPosts((prev) => prev.map((p) => (p.id === post.id ? post : p)));
              }
              break;
            }
            case 'traders:post_deleted': {
              if (payload?.postId) {
                setTradersPosts((prev) => prev.filter((p) => p.id !== payload.postId));
              } else if (payload?.mediaId) {
                setTradersPosts((prev) =>
                  prev.map((p) =>
                    p.mediaId === payload.mediaId ? { ...p, mediaId: undefined, mediaUrl: undefined } : p
                  )
                );
              }
              break;
            }
            case 'traders:follow_updated': {
              window.dispatchEvent(new CustomEvent('ah:traders-follow-updated', { detail: payload }));
              break;
            }
            case 'profile:updated': {
              if (payload?.traderId === session.sub) {
                apiFetch<{ profile: UserProfileData }>('/api/profile/me')
                  .then((r) => {
                    if (r.profile) setUserProfile(r.profile);
                  })
                  .catch(() => undefined);
                void loadRuntimePolicy();
              }
              break;
            }
            case 'announcement:synced': {
              void loadRuntimePolicy();
              if (payload?.tradersPost) {
                const post = payload.tradersPost as TradersPost;
                setTradersPosts((prev) => [post, ...prev.filter((p) => p.id !== post.id)]);
              }
              const ann = payload?.announcement;
              if (ann?.title && markWsEventFresh(`ann-${ann.id}`)) {
                const entry: TerminalNotification = {
                  id: `notif-ann-${ann.id}`,
                  title: `${ann.category ? `[${ann.category}] ` : ''}${ann.title}`,
                  detail: ann.message || '',
                  level: ann.severity === 'CRITICAL' || ann.severity === 'WARNING' ? 'warning' : 'info',
                  read: false,
                  timestamp: ann.createdAt || new Date().toISOString(),
                  announcementId: ann.id,
                  deepLinkUrl: `/?tab=vip&ann=${encodeURIComponent(ann.id)}`,
                  category: ann.category,
                };
                setNotifications((prev) => [entry, ...prev.filter((n) => n.id !== entry.id && n.announcementId !== ann.id)].slice(0, 120));
                if (settingsRef.current.soundAlerts) playAlertTone('admin');
                if (settingsRef.current.nativeNotifications) {
                  void showNativeSystemNotification({
                    title: entry.title,
                    body: entry.detail,
                    tag: `ann-${ann.id}`,
                  });
                }
              }
              apiFetch<{ notifications: UserNotificationRecord[] }>('/api/notifications/me')
                .then((r) => {
                  if (!Array.isArray(r.notifications)) return;
                  const serverNotes: TerminalNotification[] = r.notifications.map((n) => ({
                    id: n.id,
                    title: n.title,
                    detail: n.detail,
                    level: n.level,
                    read: n.read,
                    timestamp: n.createdAt,
                    announcementId: n.announcementId,
                    deepLinkUrl: n.deepLinkUrl,
                    category: n.category,
                    readAt: n.readAt,
                    clickedAt: n.clickedAt,
                  }));
                  setNotifications((prev) => {
                    const seen = new Set(serverNotes.map((n) => n.id));
                    const merged = [...serverNotes, ...prev.filter((n) => !seen.has(n.id))];
                    merged.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
                    return merged.slice(0, 120);
                  });
                })
                .catch(() => undefined);
              break;
            }
            case 'admin:policy_updated': {
              void loadRuntimePolicy();
              void loadQuotes();
              break;
            }
            case 'ai:engine-updated': {
              try {
                window.dispatchEvent(new CustomEvent('ah-ai-engine-updated', { detail: payload }));
              } catch {
                // ignore
              }
              void loadRuntimePolicy();
              break;
            }
            case 'ai:quota-updated': {
              try {
                window.dispatchEvent(new CustomEvent('ah-ai-engine-updated', { detail: undefined }));
              } catch {
                // ignore
              }
              break;
            }
            case 'admin:notification': {
              if (payload?.title) {
                pushNotification(payload.title, payload.detail || '', payload.level || 'info', `adm-bc-${payload.id}`);
              }
              break;
            }
            case 'notifications:updated': {
              const targetTraderId = typeof payload?.traderId === 'string' ? payload.traderId : null;
              if (targetTraderId && targetTraderId !== session.sub) {
                break;
              }
              apiFetch<{ notifications: UserNotificationRecord[] }>('/api/notifications/me')
                .then((r) => {
                  if (!Array.isArray(r.notifications)) return;
                  const serverNotes: TerminalNotification[] = r.notifications.map((n) => ({
                    id: n.id,
                    title: n.title,
                    detail: n.detail,
                    level: n.level,
                    read: n.read,
                    timestamp: n.createdAt,
                    announcementId: n.announcementId,
                    deepLinkUrl: n.deepLinkUrl,
                    category: n.category,
                    readAt: n.readAt,
                    clickedAt: n.clickedAt,
                  }));
                  setNotifications((prev) => {
                    if (payload?.action === 'clear') {
                      return serverNotes;
                    }
                    const seen = new Set(serverNotes.map((n) => n.id));
                    const merged = [...serverNotes, ...prev.filter((n) => !seen.has(n.id))];
                    merged.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
                    return merged.slice(0, 120);
                  });
                })
                .catch(() => undefined);
              break;
            }
            case 'payment:reviewed': {
              if (payload?.traderId === session.sub) {
                void loadRuntimePolicy();
                pushNotification(
                  `Payment ${payload.status}: ${payload.targetLabel}`,
                  payload.status === 'APPROVED'
                    ? 'Your terminal access has been unlocked!'
                    : payload.reviewReason || 'Payment rejected by admin.',
                  payload.status === 'APPROVED' ? 'success' : 'warning',
                  `pay-${payload.id}`
                );
              }
              break;
            }
            case 'session:revoked': {
              if (payload?.traderId === session.sub) {
                void logoutSession(false).finally(() => {
                  workspaceHydratedRef.current = false;
                  setNeedsAppAccessUnlock(false);
                  setAccessGateAccount(null);
                  setSession(null);
                  setGateNotice(payload?.reason || 'Session ended by administrator.');
                });
              }
              break;
            }
            case 'security:pin_policy_updated': {
              if (payload && typeof payload.globalPinEnabled === 'boolean') {
                const version = Number(payload.policyVersion || 1);
                applyGlobalPolicySyncOffline({
                  globalPinEnabled: payload.globalPinEnabled,
                  version,
                });
                window.dispatchEvent(
                  new CustomEvent('ah:pin-policy-updated', {
                    detail: {
                      globalPinEnabled: payload.globalPinEnabled,
                      policyVersion: version,
                    },
                  })
                );
              }
              break;
            }
            default: {
              if (typeof msg.type === 'string' && msg.type.startsWith('support:') && payload) {
                window.dispatchEvent(new CustomEvent('ah:support-event', { detail: { type: msg.type, payload } }));
              }
              break;
            }
          }
        } catch {
          // Ignore malformed WS packets
        }
      };
    };

    let lastFullSyncAt = 0;
    const syncSharedCollections = () => {
      const now = Date.now();
      if (now - lastFullSyncAt < 800) return;
      lastFullSyncAt = now;
      if (!getSessionToken()) return;
      apiFetch<{ posts: TradersPost[] }>('/api/traders/posts')
        .then((r) => {
          if (Array.isArray(r.posts)) setTradersPosts(r.posts);
        })
        .catch(() => undefined);
      apiFetch<{ notifications: UserNotificationRecord[] }>('/api/notifications/me')
        .then((r) => {
          if (!Array.isArray(r.notifications)) return;
          const serverNotes: TerminalNotification[] = r.notifications.map((n) => ({
            id: n.id,
            title: n.title,
            detail: n.detail,
            level: n.level,
            read: n.read,
            timestamp: n.createdAt,
            announcementId: n.announcementId,
            deepLinkUrl: n.deepLinkUrl,
            category: n.category,
            readAt: n.readAt,
            clickedAt: n.clickedAt,
          }));
          setNotifications((prev) => {
            const seen = new Set(serverNotes.map((n) => n.id));
            const merged = [...serverNotes, ...prev.filter((n) => !seen.has(n.id))];
            merged.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
            return merged.slice(0, 120);
          });
        })
        .catch(() => undefined);
      apiFetch<{ profile: UserProfileData }>('/api/profile/me')
        .then((r) => {
          if (r.profile) setUserProfile(r.profile);
        })
        .catch(() => undefined);
      apiFetch<{ state: PaperAccountState }>('/api/paper/state')
        .then((r) => {
          if (r.state) setPaperState(r.state);
        })
        .catch(() => undefined);
      apiFetch<{ messages: VipMessage[]; member?: VipMember; onlineCount?: number }>('/api/vip/messages')
        .then((r) => {
          if (Array.isArray(r.messages)) setVipMessages(r.messages);
          if (r.member) setVipMember(r.member);
          if (typeof r.onlineCount === 'number') setOnlineCount(r.onlineCount);
        })
        .catch(() => undefined);
    };

    const performOnlineRecoverySync = async () => {
      if (disposed || reconnectSyncInFlightRef.current) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      reconnectSyncInFlightRef.current = true;
      setOfflineSyncing(true);
      try {
        if (!getSessionToken()) {
          const restored = await restoreSession();
          if (disposed) return;
          if (!restored.authenticated || !getSessionToken()) {
            return;
          }
        }
        await loadInitialWorkspace();
        syncSharedCollections();
        if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED) {
          if (reconnectTimer) clearTimeout(reconnectTimer);
          connect();
        }
      } finally {
        reconnectSyncInFlightRef.current = false;
        if (!disposed) setOfflineSyncing(false);
      }
    };

    const handleResumeSync = () => {
      if (document.visibilityState === 'visible' && (typeof navigator === 'undefined' || navigator.onLine)) {
        void performOnlineRecoverySync();
      }
    };
    const handleOnline = () => {
      void performOnlineRecoverySync();
    };
    const handleOffline = () => {
      setWsConnected(false);
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleResumeSync);

    connect();
    heartbeatTimer = setInterval(() => {
      if (disposed) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (wsLastPongAtRef.current > 0 && Date.now() - wsLastPongAtRef.current > 32_000) {
        try {
          ws.close();
        } catch {
          // ignore close error
        }
        return;
      }
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        // ignore ping failure
      }
    }, 20_000);

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleResumeSync);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      try {
        wsRef.current?.close();
      } catch {
        // Ignore
      }
    };
  }, [session?.sub, needsAppAccessUnlock]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(
        JSON.stringify({
          type: 'market:subscribe',
          payload: { symbol: selectedSymbol, timeframe: selectedTimeframe },
        })
      );
    } catch {
      // Ignore subscribe error
    }
  }, [selectedSymbol, selectedTimeframe]);

  const handleSelectTab = useCallback(
    (tab: SidebarTabId) => {
      setActiveTab(tab);
      if (tab !== 'vip') {
        setHighlightedAnnouncementId(null);
      }
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', tab);
        if (tab !== 'vip') url.searchParams.delete('ann');
        window.history.replaceState({}, '', `${url.pathname}?${url.searchParams.toString()}`);
      } catch {
        // Ignore history errors
      }
      if (getSessionToken()) {
        apiFetch('/api/terminal/track-usage', {
          method: 'POST',
          body: JSON.stringify({ sectionId: tab, symbol: selectedSymbol }),
        }).catch(() => undefined);
      }
    },
    [selectedSymbol]
  );

  const openTradersAnnouncement = useCallback(
    (announcementId?: string | null) => {
      setActiveTab('vip');
      setHighlightedAnnouncementId(announcementId || null);
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', 'vip');
        if (announcementId) url.searchParams.set('ann', announcementId);
        else url.searchParams.delete('ann');
        window.history.replaceState({}, '', `${url.pathname}?${url.searchParams.toString()}`);
      } catch {
        // Ignore
      }
      if (getSessionToken()) {
        apiFetch('/api/terminal/track-usage', {
          method: 'POST',
          body: JSON.stringify({ sectionId: 'vip', symbol: selectedSymbol }),
        }).catch(() => undefined);
      }
    },
    [selectedSymbol]
  );

  const handleEnableNativeNotifications = useCallback(async () => {
    await unlockRingtoneAudio();
    setAudioBlocked(isAudioAutoplayBlocked());
    const perm = await requestNativeNotificationPermission();
    setNotificationPermission(perm);
    if (perm === 'granted') {
      setChartSettings((prev) => ({ ...prev, nativeNotifications: true }));
      void enableBackgroundWebPush().catch(() => undefined);
      playMessageChime(undefined, 'messages');
      pushNotification('AH Alerts Enabled', 'Browser sound, chat alerts & notifications are now active.', 'success');
    }
  }, [pushNotification]);

  // Keep background Web Push active for closed-tab / locked-screen call & message alerts
  useEffect(() => {
    if (!session?.sub) return;
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      void enableBackgroundWebPush().catch(() => undefined);
    }
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; action?: string; callId?: string; callMode?: string } | null;
      if (data?.type !== 'AH_PUSH_CLICK') return;
      if (data.callId) {
        if (data.action !== 'decline') {
          setActiveTab('chat');
        }
        window.dispatchEvent(
          new CustomEvent('ah:push-call-action', {
            detail: { callId: data.callId, action: data.action || 'accept', callMode: data.callMode },
          })
        );
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [session?.sub]);

  const handleGoogleSync = useCallback(async () => {
    try {
      const cred = await signInWithGooglePopup();
      if (cred.user) {
        const ok = await testFirestoreConnection();
        setFirebaseConnected(ok);
        await ensureUserProfileInFirestore().catch(() => undefined);
        const linkRes = await apiFetch<{ member?: VipMember }>('/api/vip/link-firebase', {
          method: 'POST',
          body: JSON.stringify({
            firebaseUid: cred.user.uid,
            email: cred.user.email || undefined,
            displayName: cred.user.displayName || undefined,
          }),
        });
        if (linkRes.member) setVipMember(linkRes.member);
        pushNotification('Cloud Sync Connected', `Signed in as ${cred.user.email || cred.user.displayName}`, 'success');
      }
    } catch (err) {
      pushNotification(
        'Cloud Sync Cancelled',
        err instanceof Error ? err.message : 'Unable to complete Google Sign-In',
        'warning'
      );
    }
  }, [pushNotification]);

  const handleRunAiAnalysis = useCallback(
    async (sym: string = selectedSymbol, tf: Timeframe = selectedTimeframe) => {
      if (aiRunningRef.current) return undefined;
      aiRunningRef.current = true;
      setAiRunning(true);
      try {
        const res = await apiFetch<{
          signal: TradeSignal;
          snapshot?: TechnicalSnapshot;
          autoTradeResult?: {
            executed: boolean;
            demoExecuted?: boolean;
            realExecutedCount?: number;
            accountType: TradingAccountType;
            statusBadge: 'AUTO_EXECUTED' | 'WAITING_MANUAL' | 'BLOCKED' | 'SKIPPED';
            reason: string;
          };
        }>('/api/ai/analyze', {
          method: 'POST',
          body: JSON.stringify({
            symbol: sym,
            timeframe: tf,
            customStrategy: customStrategy || undefined,
            activeTradingAccount,
          }),
        });
        if (res.snapshot) setTechnical(res.snapshot);
        if (res.autoTradeResult) {
          setLastAutoTradeStatus({
            statusBadge: res.autoTradeResult.statusBadge,
            reason: res.autoTradeResult.reason,
            accountType: res.autoTradeResult.accountType,
          });
          if (res.autoTradeResult.executed) {
            void apiFetch<TradingOverviewResponse>('/api/trading/account-overview')
              .then((ov) => handleTradingOverviewChange(ov))
              .catch(() => undefined);
          }
        }
        if (res.signal) {
          setSignals((prev) => [res.signal, ...prev.filter((s) => s.id !== res.signal.id)]);
          setActiveSignal(res.signal);
          void syncSignalToFirestore(res.signal).catch(() => undefined);
          const isQuotaPaused =
            res.signal.aiErrorCategory === 'QUOTA_EXCEEDED' ||
            res.signal.aiErrorCategory === 'RATE_LIMITED' ||
            res.signal.providerMeta?.httpStatus === 429;
          if (isQuotaPaused) {
            pushNotification(
              'AI Provider Temporarily Unavailable',
              'Gemini quota reached. Waiting for provider recovery.',
              'warning',
              'ai-quota-paused'
            );
          } else {
            pushNotification(
              `AI Analysis: ${sym} ${tf}`,
              res.autoTradeResult?.executed
                ? res.autoTradeResult.reason
                : `${res.signal.direction} (${res.signal.confidenceScore}%) — ${res.signal.confirmationStatus || res.signal.status}`,
              res.autoTradeResult?.executed ? 'success' : 'info',
              `ai-${res.signal.id}`
            );
          }
        }
        return res;
      } catch (err) {
        void loadRuntimePolicy();
        const errText = err instanceof Error ? err.message : 'Could not run AI analysis';
        const isQuotaErr = /429|quota|rate limit/i.test(errText);
        pushNotification(
          isQuotaErr ? 'AI Provider Temporarily Unavailable' : 'AI Analysis Notice',
          isQuotaErr ? 'Gemini quota reached. Waiting for provider recovery.' : errText,
          'warning',
          isQuotaErr ? 'ai-quota-paused' : undefined
        );
        return undefined;
      } finally {
        aiRunningRef.current = false;
        setAiRunning(false);
      }
    },
    [
      activeTradingAccount,
      customStrategy,
      handleTradingOverviewChange,
      loadRuntimePolicy,
      pushNotification,
      selectedSymbol,
      selectedTimeframe,
    ]
  );

  const handleExecuteAiSetup = useCallback(
    async (signal: TradeSignal) => {
      if (executingAiSetup) return;
      setExecutingAiSetup(true);
      try {
        const res = await apiFetch<{
          ok: boolean;
          message: string;
          ticket?: string;
          overview?: TradingOverviewResponse;
        }>('/api/ai/execute-setup', {
          method: 'POST',
          body: JSON.stringify({
            accountType: activeTradingAccount,
            signalId: signal.id,
          }),
        });
        if (res.overview) {
          handleTradingOverviewChange(res.overview);
        }
        setLastAutoTradeStatus({
          statusBadge: 'AUTO_EXECUTED',
          reason: res.message,
          accountType: activeTradingAccount,
        });
        pushNotification('AI Setup Executed', res.message, 'success', `ai-exec-${signal.id}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not execute AI setup.';
        setLastAutoTradeStatus({
          statusBadge: 'BLOCKED',
          reason: msg,
          accountType: activeTradingAccount,
        });
        pushNotification('Execution Blocked', msg, 'warning');
      } finally {
        setExecutingAiSetup(false);
      }
    },
    [activeTradingAccount, executingAiSetup, handleTradingOverviewChange, pushNotification]
  );

  const handleEvaluateSignal = useCallback(async (signalId: string) => {
    try {
      const res = await apiFetch<{ signal: TradeSignal }>(`/api/signals/${signalId}/evaluate`, {
        method: 'POST',
      });
      if (res.signal) {
        setSignals((prev) => prev.map((s) => (s.id === res.signal.id ? res.signal : s)));
        setActiveSignal((prev) => (prev?.id === res.signal.id ? res.signal : prev));
      }
    } catch {
      // Ignore transient eval errors
    }
  }, []);

  const handleViewSignalOnChart = useCallback((sig: TradeSignal) => {
    setSelectedSymbol(sig.symbol);
    setSelectedTimeframe(sig.timeframe);
    setActiveSignal(sig);
    setActiveTab('charts');
  }, []);

  const handleShareToVip = useCallback(
    async (sig: TradeSignal) => {
      const payload = {
        text: `[AI SETUP ${sig.tradeCode}] ${sig.symbol} ${sig.timeframe} · ${sig.direction} (${sig.confidenceScore}%) | Entry: ${sig.entry} | SL: ${sig.stopLoss} | TP1: ${sig.tp1} | TP2: ${sig.tp2} | TP3: ${sig.tp3} | RR 1:${sig.riskReward}`,
        mediaType: 'none' as const,
      };
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'vip:message', payload }));
      } else {
        await apiFetch('/api/vip/messages', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      pushNotification('Shared to VIP Desk', `${sig.symbol} ${sig.direction} posted to VIP Trades`, 'success');
    },
    [pushNotification]
  );

  const handleLogout = useCallback(async (revokeAll = false) => {
    await logoutSession(revokeAll);
    await signOutFirebase().catch(() => undefined);
    workspaceHydratedRef.current = false;
    setNeedsAppAccessUnlock(false);
    setAccessGateAccount(null);
    setUserProfile(null);
    setVipMember(null);
    setTradingOverview(null);
    setPaperState(null);
    setSignals([]);
    setActiveSignal(null);
    setJournal([]);
    setAlerts([]);
    setTradersPosts([]);
    setNotifications([]);
    setSession(null);
    setGateNotice('You have signed out cleanly.');
  }, []);

  const activeInstrument = useMemo(
    () => instruments.find((i) => i.symbol === selectedSymbol) || instruments[0],
    [instruments, selectedSymbol]
  );
  const activeQuote = useMemo(
    () => quotes.find((q) => q.symbol === selectedSymbol),
    [quotes, selectedSymbol]
  );

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );
  const activeSignalsCount = useMemo(
    () => signals.filter((s) => !['CLOSED', 'SL_HIT', 'TP3_HIT', 'INVALIDATED'].includes(s.status)).length,
    [signals]
  );

  const availableTimeframes = useMemo(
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

  const sendMeetingWsMessage = useCallback((msg: { type: string; payload?: unknown }) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
      return true;
    }
    if (msg.type.startsWith('meeting:') || msg.type.startsWith('call:')) {
      if (meetingWsQueueRef.current.length >= 120) {
        // Evict oldest ICE candidate first so SDP offer/answer/join control messages are never dropped
        const iceIdx = meetingWsQueueRef.current.findIndex((item) => item.type === 'meeting:rtc_ice');
        if (iceIdx >= 0) {
          meetingWsQueueRef.current.splice(iceIdx, 1);
        } else {
          meetingWsQueueRef.current.shift();
        }
      }
      meetingWsQueueRef.current.push(msg);
    }
    return false;
  }, []);

  const isAdmin = session?.role === 'ADMIN';

  if (bootingSession) {
    return (
      <div className="min-h-screen bg-[#050505] text-[#F5D76E] flex items-center justify-center font-mono text-xs">
        Restoring AH TRADING Institutional Session...
      </div>
    );
  }

  if (!session) {
    return (
      <WelcomeAuthFlow
        notice={gateNotice}
        onAuthenticated={(unlockedSession, member) => {
          setGateNotice(undefined);
          setNeedsAppAccessUnlock(false);
          setSession(unlockedSession);
          if (member) setVipMember(member);
          if (unlockedSession.role !== 'ADMIN') {
            apiFetch<{ identityCardGateRequired?: boolean }>('/api/identity/me')
              .then((me) => {
                if (me?.identityCardGateRequired) setNeedsIdentityCardGate(true);
              })
              .catch(() => undefined);
          }
        }}
      />
    );
  }

  if (needsAppAccessUnlock && !isAdmin) {
    return (
      <AppAccessPasswordGate
        ahUid={accessGateAccount?.ahUid}
        maskedEmail={accessGateAccount?.maskedEmail}
        onUnlocked={(unlockedSession) => {
          if (unlockedSession) {
            setSession(unlockedSession);
          }
          setNeedsAppAccessUnlock(false);
        }}
        onSignOut={() => {
          setNeedsAppAccessUnlock(false);
          setNeedsIdentityCardGate(false);
          void handleLogout(false);
        }}
      />
    );
  }

  if (needsIdentityCardGate && !isAdmin) {
    return (
      <IdentityCardGateModal
        mandatoryGate={true}
        onGateCleared={() => setNeedsIdentityCardGate(false)}
        onSignOut={() => {
          setNeedsIdentityCardGate(false);
          void handleLogout(false);
        }}
      />
    );
  }

  // Maintenance gate
  if (runtimePolicy?.maintenance?.enabled && !isAdmin) {
    return (
      <MaintenanceScreen
        maintenance={runtimePolicy.maintenance}
        branding={runtimePolicy.branding}
        onRefresh={loadRuntimePolicy}
      />
    );
  }

  // Per-section Lock AH evaluation
  const currentEvaluation: SectionEvaluationResult | undefined =
    !isAdmin ? runtimePolicy?.sections?.[activeTab] : undefined;

  const isCurrentTabLocked = Boolean(
    currentEvaluation && !currentEvaluation.allowed && runtimePolicy
  );

  const renderMainContent = () => {
    if (isCurrentTabLocked && currentEvaluation && runtimePolicy) {
      return (
        <LockAhGate
          sectionId={activeTab}
          sectionLabel={TAB_LABELS[activeTab] || activeTab}
          evaluation={currentEvaluation}
          policy={runtimePolicy}
          onRefreshPolicy={loadRuntimePolicy}
        />
      );
    }

    switch (activeTab) {
      case 'dashboard':
        return (
          <DashboardView
            instruments={instruments}
            quotes={quotes}
            signals={signals}
            journal={journal}
            exnessStatus={exnessStatus}
            loadingQuotes={loadingQuotes}
            onRefreshQuotes={loadQuotes}
            onOpenChart={(sym) => {
              setSelectedSymbol(sym);
              handleSelectTab('charts');
            }}
            onOpenAssistant={(sym) => {
              setSelectedSymbol(sym);
              handleSelectTab('assistant');
            }}
            onViewSignalOnChart={handleViewSignalOnChart}
            onEvaluateSignal={handleEvaluateSignal}
            onOpenJournal={() => handleSelectTab('journal')}
            tradingOverview={tradingOverview}
            activeTradingAccount={activeTradingAccount}
            onActiveTradingAccountChange={handleActiveTradingAccountChange}
            onTradingOverviewChange={(ov) => handleTradingOverviewChange(ov)}
            tradersPosts={tradersPosts}
            userProfile={userProfile}
            currentUserId={session.sub}
            onPostsUpdated={setTradersPosts}
            onOpenTraders={() => handleSelectTab('vip')}
          />
        );

      case 'marketwatch':
        return (
          <MarketWatchView
            instruments={instruments}
            quotes={quotes}
            loadingQuotes={loadingQuotes}
            onRefreshQuotes={loadQuotes}
            onOpenChart={(sym) => {
              setSelectedSymbol(sym);
              handleSelectTab('charts');
            }}
            onOpenAnalysis={(sym) => {
              setSelectedSymbol(sym);
              handleSelectTab('analysis');
            }}
          />
        );

      case 'marketdata':
        return (
          <MarketDataView
            instruments={instruments}
            selectedSymbol={selectedSymbol}
            selectedTimeframe={selectedTimeframe}
            onSymbolChange={setSelectedSymbol}
            onTimeframeChange={setSelectedTimeframe}
          />
        );

      case 'forexheatmap':
        return (
          <ForexLiquidityHeatmapView
            defaultSymbol={selectedSymbol}
            onOpenCharts={(sym, tf) => {
              setSelectedSymbol(sym);
              setSelectedTimeframe(tf);
              handleSelectTab('charts');
            }}
          />
        );

      case 'sentiment':
        return (
          <SentimentAnalysisView
            instruments={instruments}
            selectedSymbol={selectedSymbol}
            onSymbolChange={setSelectedSymbol}
            onOpenCharts={() => handleSelectTab('charts')}
            onOpenAiAnalysis={() => handleSelectTab('analysis')}
            onNotify={pushNotification}
          />
        );

      case 'fusion':
        return (
          <AhFusionPanel
            instruments={instruments}
            selectedSymbol={selectedSymbol}
            selectedTimeframe={selectedTimeframe}
            isAdmin={isAdmin}
            onSymbolChange={setSelectedSymbol}
            onTimeframeChange={setSelectedTimeframe}
          />
        );

      case 'charts': {
        const aiAutoEnabled =
          activeTradingAccount === 'REAL'
            ? Boolean(tradingOverview?.real?.aiAutoTradeEnabled)
            : Boolean(tradingOverview?.demo?.aiAutoTradeEnabled);
        return (
          <div className="flex flex-1 flex-col h-full min-h-0 overflow-hidden">
            <LiveChartView
              instruments={instruments}
              symbol={selectedSymbol}
              timeframe={selectedTimeframe}
              onSymbolChange={setSelectedSymbol}
              onTimeframeChange={setSelectedTimeframe}
              activeSignal={activeSignal}
              latestTick={latestTick}
              latestLiveCandle={latestLiveCandle}
              wsConnected={wsConnected}
              indicators={indicators}
              onIndicatorsChange={setIndicators}
              indicatorSettings={indicatorSettings}
              onIndicatorSettingsChange={setIndicatorSettings}
              chartSettings={chartSettings}
              onChartSettingsChange={setChartSettings}
              onSnapshotLoaded={setTechnical}
              onClearActiveSignal={() => setActiveSignal(null)}
              onRunAiSetup={handleRunAiAnalysis}
              customStrategy={customStrategy}
              runtimePolicy={runtimePolicy}
              isAdmin={session?.role === 'ADMIN'}
              activeTradingAccount={activeTradingAccount}
              onActiveTradingAccountChange={handleActiveTradingAccountChange}
              tradingOverview={tradingOverview}
              onTradingOverviewChange={handleTradingOverviewChange}
              aiPanelOpen={rightAiOpen}
              onToggleAiPanel={() => setRightAiOpen((v) => !v)}
              alerts={alerts}
              onCreateAlert={handleCreatePriceAlert}
              onUpdateAlert={handleUpdatePriceAlert}
              onDeleteAlert={handleDeletePriceAlert}
              onNotify={pushNotification}
            />
            <RightAiPanel
              symbol={selectedSymbol}
              timeframe={selectedTimeframe}
              technical={technical}
              activeSignal={activeSignal}
              aiRunning={aiRunning}
              open={rightAiOpen}
              customStrategy={customStrategy}
              runtimePolicy={runtimePolicy}
              isAdmin={isAdmin}
              activeTradingAccount={activeTradingAccount}
              aiAutoTradeEnabled={aiAutoEnabled}
              executingAiSetup={executingAiSetup}
              lastAutoTradeStatus={lastAutoTradeStatus}
              onExecuteAiSetup={handleExecuteAiSetup}
              onRefreshPolicy={loadRuntimePolicy}
              onToggleOpen={() => setRightAiOpen((v) => !v)}
              onRunAiAnalysis={() => handleRunAiAnalysis(selectedSymbol, selectedTimeframe)}
              onRefreshSnapshot={() => {
                apiFetch<{ snapshot: TechnicalSnapshot }>(
                  `/api/market/technical?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${encodeURIComponent(selectedTimeframe)}`
                )
                  .then((r) => setTechnical(r.snapshot))
                  .catch(() => undefined);
              }}
            />
            <BottomTradeTerminal
              signals={signals}
              journal={journal}
              alerts={alerts}
              notifications={notifications}
              open={bottomTerminalOpen}
              onToggleOpen={() => setBottomTerminalOpen((v) => !v)}
              onViewSignalOnChart={handleViewSignalOnChart}
              onEvaluateSignal={handleEvaluateSignal}
              onOpenAlertsPage={() => handleSelectTab('journal')}
              instruments={instruments}
              quotes={quotes}
              selectedSymbol={selectedSymbol}
              activeTradingAccount={activeTradingAccount}
              onActiveTradingAccountChange={handleActiveTradingAccountChange}
              tradingOverview={tradingOverview}
              onTradingOverviewChange={handleTradingOverviewChange}
              closedTrades={paperState?.closedTrades || []}
            />
          </div>
        );
      }

      case 'assistant':
        return (
          <AiAssistantView
            instruments={instruments}
            symbol={selectedSymbol}
            timeframe={selectedTimeframe}
            availableTimeframes={availableTimeframes}
            customStrategy={customStrategy}
            runtimePolicy={runtimePolicy}
            isAdmin={isAdmin}
            activeTradingAccount={activeTradingAccount}
            aiAutoTradeEnabled={
              activeTradingAccount === 'REAL'
                ? Boolean(tradingOverview?.real.aiAutoTradeEnabled)
                : Boolean(tradingOverview?.demo.aiAutoTradeEnabled)
            }
            onTradingOverviewChange={(ov) => setTradingOverview(ov)}
            onRefreshPolicy={loadRuntimePolicy}
            onCustomStrategyChange={setCustomStrategy}
            onSymbolChange={setSelectedSymbol}
            onTimeframeChange={setSelectedTimeframe}
            onSignalCreated={(sig) => {
              setSignals((prev) => [sig, ...prev.filter((s) => s.id !== sig.id)]);
              setActiveSignal(sig);
            }}
            onViewSignalOnChart={handleViewSignalOnChart}
            onOpenLiveChart={() => handleSelectTab('charts')}
            onShareToVip={handleShareToVip}
            onNotify={pushNotification}
          />
        );

      case 'analysis':
        return (
          <AiAnalysisView
            instruments={instruments}
            symbol={selectedSymbol}
            timeframe={selectedTimeframe}
            availableTimeframes={availableTimeframes}
            signals={signals}
            customStrategy={customStrategy}
            runtimePolicy={runtimePolicy}
            isAdmin={isAdmin}
            activeTradingAccount={activeTradingAccount}
            onRefreshPolicy={loadRuntimePolicy}
            onSymbolChange={setSelectedSymbol}
            onTimeframeChange={setSelectedTimeframe}
            onSignalCreated={(sig) => {
              setSignals((prev) => [sig, ...prev.filter((s) => s.id !== sig.id)]);
              setActiveSignal(sig);
            }}
            onViewSignalOnChart={handleViewSignalOnChart}
            onEvaluateSignal={handleEvaluateSignal}
            onShareToVip={handleShareToVip}
          />
        );

      case 'signals':
        return (
          <SignalsView
            signals={signals}
            onViewSignalOnChart={handleViewSignalOnChart}
            onEvaluateSignal={handleEvaluateSignal}
            onShareToVip={handleShareToVip}
            onGoToAnalysis={() => handleSelectTab('analysis')}
          />
        );

      case 'chat':
        return (
          <NormalChatView
            isAdmin={isAdmin}
            currentTraderId={session.sub}
            sendWsMessage={sendMeetingWsMessage}
            onUnreadCountChange={setUnreadChatCount}
            onExitChat={() => handleSelectTab('dashboard')}
            onStartDirectCall={(peer, mode) =>
              window.dispatchEvent(new CustomEvent('ah:start-direct-call', { detail: { peer, mode } }))
            }
          />
        );

      case 'vip':
        return (
          <VipCommunityView
            tradersPosts={tradersPosts}
            officialProfile={runtimePolicy?.officialProfile || null}
            userProfile={userProfile}
            currentUserId={session.sub}
            featurePermissions={runtimePolicy?.featurePermissions}
            highlightedAnnouncementId={highlightedAnnouncementId}
            initialSubTab={vipSubTab}
            member={vipMember}
            onlineCount={onlineCount}
            wsConnected={wsConnected}
            isAdmin={isAdmin}
            signals={signals}
            onPostsUpdated={setTradersPosts}
            onMemberUpdated={setVipMember}
            onViewSignalOnChart={handleViewSignalOnChart}
            onEvaluateSignal={handleEvaluateSignal}
            onOpenProfile={() => handleSelectTab('profile')}
          />
        );

      case 'profile':
        return (
          <YourProfileView
            profile={userProfile}
            activeTradingAccount={activeTradingAccount}
            featurePermissions={runtimePolicy?.featurePermissions}
            activeLocks={runtimePolicy?.activeFeatureLocks}
            tradersSectionAccess={runtimePolicy?.sections?.vip}
            onProfileUpdated={(updated) => {
              setUserProfile(updated);
              setVipMember((prev) => (prev ? { ...prev, displayName: updated.displayName } : prev));
            }}
            onOpenTraders={() => handleSelectTab('vip')}
          />
        );

      case 'calendar':
        return <EconomicCalendarView clockFormat12h={chartSettings.clockFormat12h} />;

      case 'journal':
        return (
          <TradingJournalView
            instruments={instruments}
            availableTimeframes={availableTimeframes}
            entries={journal}
            alerts={alerts}
            signals={signals}
            onEntriesChange={setJournal}
            onAlertsChange={setAlerts}
          />
        );

      case 'indicators':
        return (
          <IndicatorsConfigView
            indicators={indicators}
            indicatorSettings={indicatorSettings}
            onChangeIndicators={setIndicators}
            onChangeIndicatorSettings={setIndicatorSettings}
            onOpenCharts={() => handleSelectTab('charts')}
            runtimePolicy={runtimePolicy}
            isAdmin={session?.role === 'ADMIN'}
          />
        );

      case 'chartsettings':
        return (
          <ChartSettingsView
            settings={chartSettings}
            onChangeSettings={setChartSettings}
            onOpenCharts={() => handleSelectTab('charts')}
          />
        );

      case 'notifications':
        return (
          <NotificationsView
            notifications={notifications}
            clockFormat12h={chartSettings.clockFormat12h}
            nativeNotificationsEnabled={chartSettings.nativeNotifications}
            notificationPermission={notificationPermission}
            onEnableNativeNotifications={handleEnableNativeNotifications}
            onToggleNativeNotifications={() =>
              setChartSettings((prev) => ({
                ...prev,
                nativeNotifications: !prev.nativeNotifications,
              }))
            }
            onTestNativeNotification={() =>
              pushNotification('AH TRADING Test Alert', 'Real-time terminal alert pipeline verified.', 'success')
            }
            onMarkAllRead={() => {
              setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
              apiFetch('/api/notifications/read-all', { method: 'POST' }).catch(() => undefined);
            }}
            onClearAll={() => {
              setNotifications([]);
              apiFetch('/api/notifications/clear', { method: 'DELETE' }).catch(() => undefined);
            }}
            onOpenNotification={(n) => {
              setNotifications((prev) =>
                prev.map((x) => (x.id === n.id ? { ...x, read: true } : x))
              );
              if (n.id.startsWith('unotif_') || n.announcementId) {
                apiFetch(`/api/notifications/${encodeURIComponent(n.id)}/click`, {
                  method: 'POST',
                }).catch(() => undefined);
              }
              if (n.announcementId) {
                openTradersAnnouncement(n.announcementId);
              } else if (n.deepLinkUrl) {
                try {
                  const u = new URL(n.deepLinkUrl, window.location.origin);
                  const tabParam = u.searchParams.get('tab') as SidebarTabId | null;
                  const annParam = u.searchParams.get('ann');
                  if (annParam) openTradersAnnouncement(annParam);
                  else if (tabParam && tabParam in TAB_LABELS) handleSelectTab(tabParam);
                } catch {
                  openTradersAnnouncement(null);
                }
              }
            }}
          />
        );

      case 'settings':
        return (
          <TerminalSettingsView
            settings={chartSettings}
            onChangeSettings={setChartSettings}
            themeMode={themeMode}
            onChangeThemeMode={handleChangeThemeMode}
            wsConnected={wsConnected}
            exnessStatus={exnessStatus}
            notificationPermission={notificationPermission}
            onEnableNativeNotifications={handleEnableNativeNotifications}
            onTestNativeNotification={() =>
              pushNotification('AH TRADING Test Alert', 'Desktop & mobile OS notification active.', 'success')
            }
            session={session}
            vipMember={vipMember}
            onLogout={handleLogout}
          />
        );
    }
  };

  const isChartLayout = activeTab === 'charts' && !isCurrentTabLocked;

  // Keep unread/legacy VIP count sync check safe
  void vipMessages;

  return (
    <MeetingProvider
      session={session}
      userProfile={userProfile}
      wsConnected={wsConnected}
      sendWsMessage={sendMeetingWsMessage}
    >
      <GroupCallBridge
        onOpenMeeting={() => {
          setVipSubTab('meeting');
          handleSelectTab('vip');
        }}
      />
      <div
        className={`w-full bg-[#050505] text-[#F5F5F5] flex flex-col ${
          isChartLayout || activeTab === 'chat'
            ? 'h-[100dvh] min-h-0 overflow-hidden'
            : 'min-h-screen overflow-x-clip'
        }`}
      >
        <OfflineIndicator lastSyncedAt={lastSyncedAt} syncing={offlineSyncing} />
        <TerminalHeader
          selectedSymbol={selectedSymbol}
          activeInstrument={activeInstrument}
          activeQuote={activeQuote}
          wsConnected={wsConnected}
          clockFormat12h={chartSettings.clockFormat12h}
          firebaseConnected={firebaseConnected}
          unreadNotifications={unreadNotifications}
          notificationPermission={notificationPermission}
          nativeNotificationsEnabled={chartSettings.nativeNotifications}
          onEnableNativeNotifications={handleEnableNativeNotifications}
          onOpenNotifications={() => handleSelectTab('notifications')}
          onToggleClockFormat={() =>
            setChartSettings((prev) => ({ ...prev, clockFormat12h: !prev.clockFormat12h }))
          }
          onToggleMobileSidebar={() => setMobileSidebarOpen((v) => !v)}
          onOpenGoogleSync={handleGoogleSync}
          onOpenCharts={() => handleSelectTab('charts')}
          onOpenMarketWatch={() => handleSelectTab('marketwatch')}
          onOpenSmartSearch={() => setSmartSearchOpen(true)}
        />

        <TerminalSidebar
          activeTab={activeTab}
          expanded={sidebarExpanded}
          mobileOpen={mobileSidebarOpen}
          unreadNotifications={unreadNotifications}
          unreadChatCount={unreadChatCount}
          activeSignalsCount={activeSignalsCount}
          isAdmin={isAdmin}
          sectionPolicies={runtimePolicy?.sections}
          onSelectTab={handleSelectTab}
          onToggleExpand={() => setSidebarExpanded((v) => !v)}
          onCloseMobile={() => setMobileSidebarOpen(false)}
        />

        <main
          className={`pt-12 pb-[calc(48px+env(safe-area-inset-bottom))] lg:pb-0 flex-1 flex flex-col min-w-0 min-h-0 w-full transition-all duration-200 ${
            sidebarExpanded ? 'lg:pl-52' : 'lg:pl-14'
          } ${isChartLayout || activeTab === 'chat' ? 'h-[100dvh] overflow-hidden' : 'min-h-screen overflow-x-hidden'}`}
        >
          {runtimePolicy?.announcements && (
            <AdminAnnouncementBanner
              announcements={runtimePolicy.announcements}
              onNavigateSection={(sec) => {
                if (sec.startsWith('vip:')) {
                  const annId = sec.slice(4);
                  openTradersAnnouncement(annId || null);
                } else {
                  handleSelectTab(sec as SidebarTabId);
                }
              }}
            />
          )}
          {appUpdate.updateAvailable && (
            <div className="bg-gradient-to-r from-[#161209] via-[#221B0A] to-[#161209] border-b border-[#D4AF37]/50 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 z-30">
              <div className="text-[#F5D76E] font-medium">
                New AH TRADING version ready{appUpdate.versionLabel ? ` · ${appUpdate.versionLabel}` : ''}
                {appUpdate.deferredDuringCall && (
                  <span className="ml-2 text-[#A89B74]">(Deferred while call is active)</span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={appUpdate.isUpdating}
                  onClick={() => void applyAppUpdateNow()}
                  className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#050505] font-semibold hover:bg-[#F5D76E] disabled:opacity-60 transition-colors min-h-[32px]"
                >
                  {appUpdate.isUpdating ? 'Updating...' : appUpdate.deferredDuringCall ? 'Update After Call' : 'Update Now'}
                </button>
                <button
                  type="button"
                  onClick={dismissAppUpdateNotice}
                  className="px-2.5 py-1.5 rounded-lg border border-[#383838] text-[#B8B8B8] hover:text-white transition-colors min-h-[32px]"
                >
                  Later
                </button>
              </div>
            </div>
          )}
          {!soundBannerDismissed && (audioBlocked || notificationPermission === 'default') && (
            <div className="bg-[#171308] border-b border-[#D4AF37]/50 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0 z-30">
              <span className="text-[#F5D76E]">
                {notificationPermission === 'default'
                  ? 'Enable sound & browser notifications for live chats, calls and trade alerts.'
                  : 'Browser audio is paused — tap once to enable chat chimes & call ringtones.'}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    void handleEnableNativeNotifications();
                    setSoundBannerDismissed(true);
                  }}
                  className="px-2.5 py-1 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold cursor-pointer"
                >
                  Enable Sound &amp; Alerts
                </button>
                <button
                  type="button"
                  onClick={() => setSoundBannerDismissed(true)}
                  className="px-2 py-1 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
          <PersistentMeetingBanner
            onOpenMeeting={() => {
              setVipSubTab('meeting');
              handleSelectTab('vip');
            }}
          />
          {renderMainContent()}
        </main>

        <MobileBottomNav
          activeTab={activeTab}
          unreadNotifications={unreadNotifications}
          unreadChatCount={unreadChatCount}
          activeSignalsCount={activeSignalsCount}
          isAdmin={isAdmin}
          sectionPolicies={runtimePolicy?.sections}
          onSelectTab={handleSelectTab}
        />

        <FloatingMeetingBar
          currentUserId={session.sub}
          isAdmin={isAdmin}
          onOpenMeeting={() => {
            setVipSubTab('meeting');
            handleSelectTab('vip');
          }}
        />

        <DirectCallOverlay currentUserId={session.sub} sendWsMessage={sendMeetingWsMessage} />

        <SmartSearchModal
          open={smartSearchOpen}
          onClose={() => setSmartSearchOpen(false)}
          signals={signals}
          onApplyPresetToChart={(preset) => {
            setIndicators((prev) => ({ ...prev, ...preset }));
            handleSelectTab('charts');
          }}
          onOpenChartSymbol={(sym, tf) => {
            setSelectedSymbol(sym);
            if (tf) setSelectedTimeframe(tf);
            handleSelectTab('charts');
          }}
          onViewSignalOnChart={handleViewSignalOnChart}
        />
      </div>
    </MeetingProvider>
  );
}
