import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  Filter,
  Heart,
  History,
  Lock,
  MessageCircle,
  RefreshCw,
  RotateCcw,
  Settings,
  Share2,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import type {
  DemoBalanceActivityEntry,
  JournalEntry,
  MarketInstrument,
  MarketQuote,
  PaperClosedTrade,
  TradeSignal,
  TradersPost,
  UserProfileData,
} from '../types/trading';
import type {
  TradingAccountType,
  TradingOverviewResponse,
  UnifiedPendingOrder,
  UnifiedPosition,
} from '../types/mt5';
import { apiFetch } from '../lib/api';
import SignalCard from './SignalCard';
import AssetLogo from './AssetLogo';
import DemoAiJournalSection from './DemoAiJournalSection';
import UserBinanceRealAccountPanel from './UserBinanceRealAccountPanel';
import SharedTradeCardPreview from './SharedTradeCardPreview';
import TradeShareCardModal, { type ShareableTradeData } from './TradeShareCardModal';

interface UnifiedAiSetupRow {
  setupId: string;
  signalId: string;
  tradeCode?: string;
  source: 'CHART_AI' | 'CHATBOX_AI';
  accountType: TradingAccountType;
  symbol: string;
  timeframe: string;
  direction: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  confidence: number;
  executionStatus:
    | 'ACTIVE_PENDING'
    | 'EXECUTED'
    | 'REJECTED'
    | 'CONFLICT_BLOCKED'
    | 'COMPLETED'
    | 'CANCELLED'
    | 'EXPIRED'
    | 'CLOSED';
  brokerOrderId?: string | null;
  statusNote?: string;
  createdAt: string;
  updatedAt: string;
}

interface OrderLifecycleEventRow {
  eventId: string;
  internalOrderId: string;
  brokerOrderId?: string | null;
  accountType: TradingAccountType;
  symbol: string;
  source: string;
  eventType: string;
  detail: string;
  timestamp: string;
}


function calcTradeDuration(openedAt: string, closedAt?: string | null): string {
  const s = Date.parse(openedAt);
  const e = closedAt ? Date.parse(closedAt) : Date.now();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return '—';
  const sec = Math.floor((e - s) / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  return `${Math.floor(hr / 24)}d ${hr % 24}h`;
}

interface DashboardViewProps {
  instruments: MarketInstrument[];
  quotes: MarketQuote[];
  signals: TradeSignal[];
  journal: JournalEntry[];
  exnessStatus: { configured: boolean; message: string };
  loadingQuotes: boolean;
  onRefreshQuotes: () => void;
  onOpenChart: (symbol: string) => void;
  onOpenAssistant: (symbol: string) => void;
  onViewSignalOnChart: (signal: TradeSignal) => void;
  onEvaluateSignal: (signalId: string) => Promise<void>;
  onOpenJournal?: () => void;
  tradingOverview?: TradingOverviewResponse | null;
  activeTradingAccount?: TradingAccountType;
  onActiveTradingAccountChange?: (mode: TradingAccountType) => void;
  onTradingOverviewChange?: (ov: TradingOverviewResponse) => void;
  tradersPosts?: TradersPost[];
  userProfile?: UserProfileData | null;
  currentUserId?: string;
  onPostsUpdated?: (posts: TradersPost[]) => void;
  onOpenTraders?: () => void;
}

export default function DashboardView({
  instruments,
  quotes,
  signals,
  journal: _journal,
  exnessStatus: _exnessStatus,
  loadingQuotes,
  onRefreshQuotes,
  onOpenChart,
  onOpenAssistant,
  onViewSignalOnChart,
  onEvaluateSignal,
  onOpenJournal: _onOpenJournal,
  tradingOverview: externalTradingOverview,
  activeTradingAccount = 'DEMO',
  onActiveTradingAccountChange,
  onTradingOverviewChange,
  tradersPosts = [],
  userProfile = null,
  currentUserId = '',
  onPostsUpdated,
  onOpenTraders,
}: DashboardViewProps) {
  const [localOverview, setLocalOverview] = useState<TradingOverviewResponse | null>(null);
  const [accountLoading, setAccountLoading] = useState(false);
  const [accountError, setAccountError] = useState<{
    message: string;
    romanUrdu?: string;
    suggestedFix?: string;
  } | null>(null);
  const [showConnectRealModal, setShowConnectRealModal] = useState(false);
  const [realLoginInput, setRealLoginInput] = useState('');
  const [realServerInput, setRealServerInput] = useState('Exness-MT5Real');
  const [realPasswordInput, setRealPasswordInput] = useState('');
  const [connectingReal, setConnectingReal] = useState(false);
  const [confirmDisconnectReal, setConfirmDisconnectReal] = useState(false);
  const [showSwitchAccountModal, setShowSwitchAccountModal] = useState(false);
  const [togglingAiFor, setTogglingAiFor] = useState<TradingAccountType | null>(null);
  const [syncingReal, setSyncingReal] = useState(false);
  const [syncTab, setSyncTab] = useState<
    'positions' | 'pending' | 'history' | 'tp_hit' | 'sl_hit' | 'ai_setups' | 'lifecycle'
  >('positions');
  const [aiSetups, setAiSetups] = useState<UnifiedAiSetupRow[]>([]);
  const [lifecycleEvents, setLifecycleEvents] = useState<OrderLifecycleEventRow[]>([]);
  const [demoClosedTrades, setDemoClosedTrades] = useState<PaperClosedTrade[]>([]);
  const [demoBalanceLog, setDemoBalanceLog] = useState<DemoBalanceActivityEntry[]>([]);
  const [demoStartingBalance, setDemoStartingBalance] = useState<number>(10000);
  const [cancellingSetupId, setCancellingSetupId] = useState<string | null>(null);
  const [cancellingPendingId, setCancellingPendingId] = useState<string | null>(null);

  // Trade SL/TP modify, close, pending modify, share P&L & details modals
  const [editingPos, setEditingPos] = useState<UnifiedPosition | null>(null);
  const [editSlInput, setEditSlInput] = useState('');
  const [editTpInput, setEditTpInput] = useState('');
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);
  const [busyTradeId, setBusyTradeId] = useState<string | null>(null);
  const [editingPending, setEditingPending] = useState<UnifiedPendingOrder | null>(null);
  const [pendingEntryInput, setPendingEntryInput] = useState('');
  const [pendingSlInput, setPendingSlInput] = useState('');
  const [pendingTpInput, setPendingTpInput] = useState('');
  const [detailModal, setDetailModal] = useState<
    | { kind: 'POSITION'; pos: UnifiedPosition }
    | { kind: 'PENDING'; order: UnifiedPendingOrder }
    | { kind: 'CLOSED'; closed: PaperClosedTrade }
    | null
  >(null);
  const [shareTrade, setShareTrade] = useState<ShareableTradeData | null>(null);
  const [feedCommentInputs, setFeedCommentInputs] = useState<Record<string, string>>({});

  // Demo RESET & SETTINGS (Deposit / Withdrawal) modal state
  const [showDemoResetModal, setShowDemoResetModal] = useState(false);
  const [demoResetting, setDemoResetting] = useState(false);
  const [demoActionMsg, setDemoActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showDemoSettingsModal, setShowDemoSettingsModal] = useState(false);
  const [adjustType, setAdjustType] = useState<'DEPOSIT' | 'WITHDRAWAL'>('DEPOSIT');
  const [adjustAmountInput, setAdjustAmountInput] = useState<string>('1000');
  const [adjustNoteInput, setAdjustNoteInput] = useState<string>('');
  const [adjustingDemo, setAdjustingDemo] = useState(false);

  // Unified Demo/Real history filter controls
  const [filterSymbol, setFilterSymbol] = useState<string>('');
  const [filterDateFrom, setFilterDateFrom] = useState<string>('');
  const [filterDateTo, setFilterDateTo] = useState<string>('');
  const [filterSide, setFilterSide] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [filterSource, setFilterSource] = useState<
    'ALL' | 'MANUAL TRADE' | 'AI AUTO TRADE' | 'CHART AI' | 'CHATBOX AI'
  >('ALL');
  const [filterPnl, setFilterPnl] = useState<'ALL' | 'PROFIT' | 'LOSS' | 'BREAKEVEN'>('ALL');
  const [hideBalance, setHideBalance] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ah_balance_masked_v1') === '1';
    } catch {
      return false;
    }
  });

  const toggleHideBalance = () => {
    setHideBalance((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('ah_balance_masked_v1', next ? '1' : '0');
      } catch {
        // ignore storage quota
      }
      return next;
    });
  };

  const overview = externalTradingOverview ?? localOverview;

  const loadAccountSummary = async () => {
    setAccountLoading(true);
    try {
      const res = await apiFetch<TradingOverviewResponse>('/api/trading/account-overview');
      setLocalOverview(res);
      onTradingOverviewChange?.(res);
      setAccountError(null);
    } catch {
      // Keep UI functional even if overview endpoint is temporarily unreachable
    } finally {
      setAccountLoading(false);
    }
  };

  const loadSynchronizedRecords = async (acct: TradingAccountType) => {
    try {
      const [setupRes, evRes] = await Promise.all([
        apiFetch<{ setups: UnifiedAiSetupRow[] }>(`/api/trading/ai-setups?accountType=${acct}`),
        apiFetch<{ events: OrderLifecycleEventRow[] }>(`/api/trading/lifecycle-events?accountType=${acct}`),
      ]);
      setAiSetups(Array.isArray(setupRes.setups) ? setupRes.setups : []);
      setLifecycleEvents(Array.isArray(evRes.events) ? evRes.events : []);
    } catch {
      // keep existing rows if temporarily unreachable
    }
    if (acct === 'DEMO') {
      try {
        const paperRes = await apiFetch<{
          state?: {
            closedTrades?: PaperClosedTrade[];
            balanceActivityLog?: DemoBalanceActivityEntry[];
            config?: { startingBalanceUsd?: number };
          };
          closedTrades?: PaperClosedTrade[];
        }>('/api/paper/state');
        const closed = Array.isArray(paperRes.state?.closedTrades)
          ? paperRes.state.closedTrades
          : Array.isArray(paperRes.closedTrades)
          ? paperRes.closedTrades
          : [];
        setDemoClosedTrades(closed);
        setDemoBalanceLog(
          Array.isArray(paperRes.state?.balanceActivityLog) ? paperRes.state.balanceActivityLog : []
        );
        if (typeof paperRes.state?.config?.startingBalanceUsd === 'number') {
          setDemoStartingBalance(paperRes.state.config.startingBalanceUsd);
        }
      } catch {
        // non-fatal
      }
    }
  };

  const handleConfirmDemoReset = async () => {
    setDemoResetting(true);
    setDemoActionMsg(null);
    try {
      const res = await apiFetch<{
        state?: {
          closedTrades?: PaperClosedTrade[];
          balanceActivityLog?: DemoBalanceActivityEntry[];
          config?: { startingBalanceUsd?: number };
        };
      }>('/api/paper/reset', {
        method: 'POST',
        body: JSON.stringify({ startingBalanceUsd: demoStartingBalance }),
      });
      if (res.state?.closedTrades) setDemoClosedTrades(res.state.closedTrades);
      if (res.state?.balanceActivityLog) setDemoBalanceLog(res.state.balanceActivityLog);
      setShowDemoResetModal(false);
      setDemoActionMsg({
        type: 'ok',
        text: `Demo balance reset to $${demoStartingBalance.toLocaleString('en-US')}. All trade history, AI Journal, TP HIT & SL HIT records preserved.`,
      });
      await loadAccountSummary();
      await loadSynchronizedRecords('DEMO');
    } catch (err) {
      setDemoActionMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reset Demo Account.',
      });
      setShowDemoResetModal(false);
    } finally {
      setDemoResetting(false);
    }
  };

  const handleSubmitDemoBalanceAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(adjustAmountInput);
    if (!Number.isFinite(amount) || amount <= 0) {
      setDemoActionMsg({ type: 'err', text: 'Enter a valid positive USD amount.' });
      return;
    }
    setAdjustingDemo(true);
    setDemoActionMsg(null);
    try {
      const res = await apiFetch<{
        state?: {
          balanceActivityLog?: DemoBalanceActivityEntry[];
        };
      }>('/api/paper/balance-adjust', {
        method: 'POST',
        body: JSON.stringify({
          action: adjustType,
          amountUsd: amount,
          note: adjustNoteInput.trim() || undefined,
        }),
      });
      if (res.state?.balanceActivityLog) setDemoBalanceLog(res.state.balanceActivityLog);
      setAdjustNoteInput('');
      setDemoActionMsg({
        type: 'ok',
        text: `Simulated ${adjustType === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'} of $${amount.toLocaleString('en-US', { minimumFractionDigits: 2 })} saved (excluded from trading P/L).`,
      });
      await loadAccountSummary();
    } catch (err) {
      setDemoActionMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to adjust Demo balance.',
      });
    } finally {
      setAdjustingDemo(false);
    }
  };

  useEffect(() => {
    if (
      activeTradingAccount === 'REAL' &&
      (syncTab === 'history' || syncTab === 'tp_hit' || syncTab === 'sl_hit')
    ) {
      setSyncTab('positions');
    }
  }, [activeTradingAccount, syncTab]);

  useEffect(() => {
    if (!externalTradingOverview) {
      void loadAccountSummary();
    }
    void loadSynchronizedRecords(activeTradingAccount);
    const onWsTradingUpdated = () => {
      void loadAccountSummary();
      void loadSynchronizedRecords(activeTradingAccount);
    };
    window.addEventListener('ah:trading-updated', onWsTradingUpdated);
    return () => window.removeEventListener('ah:trading-updated', onWsTradingUpdated);
  }, [activeTradingAccount]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCancelAiSetup = async (setupId: string) => {
    setCancellingSetupId(setupId);
    setAccountError(null);
    try {
      await apiFetch(`/api/trading/ai-setups/${encodeURIComponent(setupId)}/cancel`, {
        method: 'POST',
      });
      await loadSynchronizedRecords(activeTradingAccount);
    } catch (err) {
      setAccountError({
        message: err instanceof Error ? err.message : 'Unable to cancel pending AI setup.',
      });
    } finally {
      setCancellingSetupId(null);
    }
  };

  const handleCancelPendingOrder = async (orderId: string) => {
    setCancellingPendingId(orderId);
    setAccountError(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/pending/${encodeURIComponent(orderId)}?accountType=${activeTradingAccount}`,
        { method: 'DELETE' }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
      await loadSynchronizedRecords(activeTradingAccount);
    } catch (err) {
      setAccountError({
        message: err instanceof Error ? err.message : 'Unable to cancel pending order.',
      });
    } finally {
      setCancellingPendingId(null);
    }
  };

  const handleSavePositionSlTp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPos) return;
    setBusyTradeId(editingPos.id);
    setAccountError(null);
    try {
      const sl = editSlInput.trim() ? Number(editSlInput) : null;
      const tp = editTpInput.trim() ? Number(editTpInput) : null;
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/positions/${encodeURIComponent(editingPos.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            accountType: activeTradingAccount,
            stopLoss: sl,
            takeProfit: tp,
          }),
        }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
      setEditingPos(null);
      await loadSynchronizedRecords(activeTradingAccount);
    } catch (err) {
      setAccountError({
        message: err instanceof Error ? err.message : 'Unable to update SL/TP.',
      });
    } finally {
      setBusyTradeId(null);
    }
  };

  const handleClosePosition = async (pos: UnifiedPosition) => {
    setBusyTradeId(pos.id);
    setAccountError(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/positions/${encodeURIComponent(pos.id)}/close`,
        {
          method: 'POST',
          body: JSON.stringify({ accountType: activeTradingAccount }),
        }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
      setConfirmCloseId(null);
      await loadSynchronizedRecords(activeTradingAccount);
    } catch (err) {
      setAccountError({
        message: err instanceof Error ? err.message : 'Unable to close trade.',
      });
    } finally {
      setBusyTradeId(null);
    }
  };

  const handleSavePendingOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPending) return;
    setBusyTradeId(editingPending.id);
    setAccountError(null);
    try {
      const entry = pendingEntryInput.trim() ? Number(pendingEntryInput) : undefined;
      const sl = pendingSlInput.trim() ? Number(pendingSlInput) : null;
      const tp = pendingTpInput.trim() ? Number(pendingTpInput) : null;
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/pending/${encodeURIComponent(editingPending.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            accountType: activeTradingAccount,
            entryPrice: entry,
            stopLoss: sl,
            takeProfit: tp,
          }),
        }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
      setEditingPending(null);
      await loadSynchronizedRecords(activeTradingAccount);
    } catch (err) {
      setAccountError({
        message: err instanceof Error ? err.message : 'Unable to modify pending order.',
      });
    } finally {
      setBusyTradeId(null);
    }
  };

  const handleToggleTradePostLike = async (postId: string) => {
    try {
      const res = await apiFetch<{ post: TradersPost }>(`/api/traders/posts/${encodeURIComponent(postId)}/like`, {
        method: 'POST',
      });
      if (res.post && onPostsUpdated) {
        onPostsUpdated(tradersPosts.map((p) => (p.id === res.post.id ? res.post : p)));
      }
    } catch {
      // ignore
    }
  };

  const handleAddTradePostComment = async (postId: string, e: React.FormEvent) => {
    e.preventDefault();
    const txt = (feedCommentInputs[postId] || '').trim();
    if (!txt) return;
    try {
      const res = await apiFetch<{ post: TradersPost }>(
        `/api/traders/posts/${encodeURIComponent(postId)}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({ text: txt }),
        }
      );
      if (res.post && onPostsUpdated) {
        onPostsUpdated(tradersPosts.map((p) => (p.id === res.post.id ? res.post : p)));
      }
      setFeedCommentInputs((prev) => ({ ...prev, [postId]: '' }));
    } catch {
      // ignore
    }
  };

  const handleToggleAiAutoTrade = async (accountType: TradingAccountType, nextEnabled: boolean) => {
    setTogglingAiFor(accountType);
    setAccountError(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview: TradingOverviewResponse }>(
        '/api/trading/ai-auto-trade',
        {
          method: 'POST',
          body: JSON.stringify({ accountType, enabled: nextEnabled }),
        }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
    } catch (err) {
      setAccountError({
        message: err instanceof Error ? err.message : `Unable to update AI Auto Trade for ${accountType}.`,
      });
    } finally {
      setTogglingAiFor(null);
    }
  };

  const handleConnectRealAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectingReal(true);
    setAccountError(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview: TradingOverviewResponse }>(
        '/api/trading/real-account/connect',
        {
          method: 'POST',
          body: JSON.stringify({
            login: realLoginInput.trim(),
            server: realServerInput.trim(),
            password: realPasswordInput,
          }),
        }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
      setRealPasswordInput('');
      setShowConnectRealModal(false);
      onActiveTradingAccountChange?.('REAL');
    } catch (err) {
      const e2 = err as Error & { romanUrdu?: string; suggestedFix?: string };
      setAccountError({
        message: e2.message || 'Failed to connect Exness MT5 Real account.',
        romanUrdu: e2.romanUrdu,
        suggestedFix: e2.suggestedFix,
      });
      await loadAccountSummary();
    } finally {
      setConnectingReal(false);
    }
  };

  const handleSyncRealAccount = async () => {
    setSyncingReal(true);
    setAccountError(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview: TradingOverviewResponse }>(
        '/api/trading/real-account/sync',
        { method: 'POST' }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
    } catch (err) {
      const e2 = err as Error & { romanUrdu?: string; suggestedFix?: string };
      setAccountError({
        message: e2.message || 'Failed to sync Exness MT5 Real account.',
        romanUrdu: e2.romanUrdu,
        suggestedFix: e2.suggestedFix,
      });
    } finally {
      setSyncingReal(false);
    }
  };

  const handleDisconnectRealAccount = async () => {
    setAccountLoading(true);
    setAccountError(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview: TradingOverviewResponse }>(
        '/api/trading/real-account/disconnect',
        { method: 'POST' }
      );
      if (res.overview) {
        setLocalOverview(res.overview);
        onTradingOverviewChange?.(res.overview);
      }
      setConfirmDisconnectReal(false);
    } catch (err) {
      setAccountError({
        message: err instanceof Error ? err.message : 'Unable to disconnect Exness MT5 Real account.',
      });
    } finally {
      setAccountLoading(false);
    }
  };

  const validSignals = useMemo(
    () => signals.filter((s): s is TradeSignal => Boolean(s && s.id)),
    [signals]
  );

  const quoteMap = useMemo(() => new Map(quotes.map((q) => [q.symbol, q])), [quotes]);
  const instMap = useMemo(() => new Map(instruments.map((i) => [i.symbol, i])), [instruments]);

  const connectedCount = quotes.filter((q) => q.connectionStatus === 'CONNECTED').length;

  const formatUsd = (val?: number | null) => {
    if (hideBalance) return '••••••';
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    return `$${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const formatSignedUsd = (val?: number | null) => {
    if (hideBalance) return '••••';
    if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    return `${sign}$${Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const handleSelectAccountMode = (mode: TradingAccountType) => {
    onActiveTradingAccountChange?.(mode);
    setShowSwitchAccountModal(false);
    setAccountError(null);
    setDemoActionMsg(null);
  };

  return (
    <div className="space-y-3 sm:space-y-5">
      {/* Compact Account Header & Prominent Switch Account Control */}
      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Wallet className="w-4 h-4 text-[#D4AF37] shrink-0" />
          <div className="min-w-0">
            <h1 className="font-display text-sm sm:text-base font-bold text-[#F5D76E] truncate">
              {activeTradingAccount === 'REAL' ? 'REAL TRADING ACCOUNT' : 'GOLDEN DEMO WALLET'}
            </h1>
          </div>
          <span
            title={`${connectedCount}/${instruments.length} feeds connected`}
            aria-label={`${connectedCount} of ${instruments.length} feeds connected`}
            className={`w-2 h-2 rounded-full shrink-0 ${
              connectedCount > 0 ? 'bg-[#00D68F]' : 'bg-[#FF4D5A]'
            }`}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
          {onActiveTradingAccountChange && (
            <button
              type="button"
              onClick={() => setShowSwitchAccountModal(true)}
              aria-label={`Switch trading account (current: ${activeTradingAccount})`}
              title={`Switch Account (${activeTradingAccount})`}
              className="min-w-[36px] min-h-[36px] sm:min-w-[40px] sm:min-h-[40px] px-2.5 rounded-lg border border-[#D4AF37]/65 bg-gradient-to-r from-[#1A1407] via-[#261D0A] to-[#1A1407] hover:border-[#F5D76E] text-[#F5D76E] text-xs font-mono font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors shadow-sm"
            >
              <ArrowLeftRight className="w-4 h-4 text-[#D4AF37] shrink-0" />
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  activeTradingAccount === 'REAL' ? 'bg-[#00D68F]' : 'bg-[#D4AF37]'
                }`}
              />
            </button>
          )}
          <button
            type="button"
            onClick={onRefreshQuotes}
            disabled={loadingQuotes}
            className="min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-3 rounded-lg border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-xs font-medium text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${loadingQuotes ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* STRICT ACCOUNT ISOLATION: DEMO renders ONLY Golden Demo Wallet; REAL renders ONLY Live Broker + Binance Real */}
      {activeTradingAccount === 'DEMO' ? (
        (() => {
          const demoSnap = overview?.demo.snapshot;
          const floatingVal = demoSnap?.floatingPnl ?? 0;
          const floatingPos = floatingVal >= 0;
          const todaysVal = demoSnap?.todaysPnl ?? 0;
          const todaysPos = todaysVal >= 0;

          return (
            <section
              aria-label="Golden Demo Wallet"
              className="relative overflow-hidden rounded-2xl border border-[#D4AF37]/55 bg-gradient-to-br from-[#1B1406] via-[#0B0A07] to-[#060608] p-3 sm:p-5 shadow-2xl space-y-3 sm:space-y-4"
            >
              <div className="pointer-events-none absolute -top-24 -right-24 w-64 h-64 rounded-full bg-[#D4AF37]/15 blur-3xl" />
              <div className="pointer-events-none absolute -bottom-24 -left-24 w-56 h-56 rounded-full bg-[#F5D76E]/10 blur-3xl" />

              <div className="relative flex flex-col lg:flex-row lg:items-start lg:justify-between gap-2.5 sm:gap-3 border-b border-[#D4AF37]/25 pb-2.5 sm:pb-3.5">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10px] sm:text-[11px] font-mono uppercase tracking-[0.14em] text-[#F5D76E] font-bold">
                      <Sparkles className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                      <span>GOLDEN DEMO WALLET</span>
                    </span>
                    <span className="text-[10px] sm:text-[11px] font-mono text-[#A89B74]">
                      · Simulated Practice Funds · USD
                    </span>
                  </div>

                  <div className="flex flex-wrap items-baseline gap-2 sm:gap-3">
                    <span className="text-2xl sm:text-4xl font-mono font-bold tracking-tight bg-gradient-to-r from-[#FFF0B3] via-[#F5D76E] to-[#D4AF37] bg-clip-text text-transparent tabular-nums">
                      {formatUsd(demoSnap?.balance)}
                    </span>
                    {demoSnap && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-mono text-[11px] sm:text-xs font-semibold tabular-nums ${
                          floatingPos
                            ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                            : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                        }`}
                      >
                        {floatingPos ? (
                          <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <TrendingDown className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>Floating {formatSignedUsd(floatingVal)}</span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={togglingAiFor === 'DEMO'}
                    onClick={() =>
                      void handleToggleAiAutoTrade('DEMO', !(overview?.demo.aiAutoTradeEnabled ?? false))
                    }
                    className={`min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg border font-mono text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                      overview?.demo.aiAutoTradeEnabled
                        ? 'border-[#00D68F]/60 bg-[#00D68F] text-[#050505]'
                        : 'border-[#D4AF37]/40 bg-[#14110A] text-[#F5D76E] hover:border-[#D4AF37]'
                    }`}
                  >
                    <Bot className="w-3.5 h-3.5 shrink-0" />
                    <span>AI AUTO TRADE {overview?.demo.aiAutoTradeEnabled ? 'ON' : 'OFF'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setDemoActionMsg(null);
                      setShowDemoResetModal(true);
                    }}
                    title="Reset Demo balance (preserves all trade history & AI Journal)"
                    className="min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg border border-[#D4AF37]/50 bg-[#1A1407] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] font-mono text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                    <span>RESET</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setDemoActionMsg(null);
                      setShowDemoSettingsModal(true);
                    }}
                    title="Demo Deposit / Withdrawal & Balance Activity Log"
                    className="min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg border border-[#D4AF37]/35 bg-[#12100B] hover:border-[#D4AF37] text-[#F5F5F5] hover:text-[#F5D76E] font-mono text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
                  >
                    <Settings className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                    <span>DEPOSIT / SETTINGS</span>
                  </button>

                  <button
                    type="button"
                    onClick={toggleHideBalance}
                    aria-label={hideBalance ? 'Show demo balance' : 'Hide demo balance'}
                    title={hideBalance ? 'Show balance' : 'Hide balance'}
                    className="min-w-[34px] min-h-[34px] sm:min-w-[38px] sm:min-h-[38px] rounded-lg border border-[#D4AF37]/40 bg-[#12100B] hover:border-[#F5D76E] text-[#F5D76E] flex items-center justify-center cursor-pointer transition-colors"
                  >
                    {hideBalance ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {demoActionMsg && (
                <div
                  className={`relative px-3 py-2 rounded-lg border font-mono text-xs flex items-center justify-between gap-2 ${
                    demoActionMsg.type === 'ok'
                      ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                      : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
                  }`}
                >
                  <span>{demoActionMsg.text}</span>
                  <button
                    type="button"
                    onClick={() => setDemoActionMsg(null)}
                    className="text-[11px] underline cursor-pointer shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {demoSnap ? (
                <div className="relative grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5 sm:gap-2.5 font-mono">
                  <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2.5 py-2 sm:px-3 sm:py-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[#A89B74]">Equity</div>
                    <div className="mt-0.5 sm:mt-1 text-xs sm:text-sm font-bold text-[#F5F5F5] tabular-nums truncate">
                      {formatUsd(demoSnap.equity)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2.5 py-2 sm:px-3 sm:py-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[#A89B74]">Available Margin</div>
                    <div className="mt-0.5 sm:mt-1 text-xs sm:text-sm font-bold text-[#F5D76E] tabular-nums truncate">
                      {formatUsd(demoSnap.freeMargin)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2.5 py-2 sm:px-3 sm:py-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[#A89B74]">Used Margin</div>
                    <div className="mt-0.5 sm:mt-1 text-xs sm:text-sm font-bold text-[#F5F5F5] tabular-nums truncate">
                      {formatUsd(demoSnap.usedMargin)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2.5 py-2 sm:px-3 sm:py-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[#A89B74]">Today&apos;s P/L</div>
                    <div
                      className={`mt-0.5 sm:mt-1 text-xs sm:text-sm font-bold tabular-nums truncate ${
                        todaysPos ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                      }`}
                    >
                      {formatSignedUsd(demoSnap.todaysPnl)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2.5 py-2 sm:px-3 sm:py-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[#A89B74]">Today&apos;s Trades</div>
                    <div className="mt-0.5 sm:mt-1 text-xs sm:text-sm font-bold text-[#F5F5F5] tabular-nums truncate">
                      {demoSnap.todaysTradesCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#D4AF37]/25 bg-[#090806]/85 px-2.5 py-2 sm:px-3 sm:py-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[#A89B74]">Open / Pending</div>
                    <div className="mt-0.5 sm:mt-1 text-xs sm:text-sm font-bold text-[#F5D76E] tabular-nums truncate">
                      {demoSnap.openPositions.length} / {demoSnap.pendingOrders.length}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs font-mono text-[#A89B74] py-3">
                  Loading Golden Demo Wallet metrics...
                </div>
              )}
            </section>
          );
        })()
      ) : (
        <div className="space-y-4">
          {/* LIVE ACCOUNT (EXNESS MT5 REAL) Card */}
          <section
            aria-label="Live Real Exness MT5 Account"
            className={`relative overflow-hidden rounded-2xl border p-3 sm:p-5 shadow-2xl space-y-3 sm:space-y-4 ${
              overview?.real.connected
                ? 'border-[#00D68F]/55 bg-gradient-to-br from-[#071A13] via-[#090B0A] to-[#060608]'
                : 'border-[#D4AF37]/45 bg-gradient-to-br from-[#14110A] via-[#0B0B0D] to-[#070709]'
            }`}
          >
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-2.5 sm:gap-3 border-b border-[#302719]/80 pb-2.5 sm:pb-3.5">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 text-[10px] sm:text-[11px] font-mono uppercase tracking-[0.12em] font-bold ${
                      overview?.real.connected ? 'text-[#00D68F]' : 'text-[#F5D76E]'
                    }`}
                  >
                    {overview?.real.connected ? (
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>
                      {overview?.real.connected ? 'MY REAL ACCOUNT · EXNESS MT5' : 'LIVE EXNESS MT5 REAL ACCOUNT'}
                    </span>
                  </span>
                  {overview?.real.connected && overview.real.snapshot && (
                    <span className="text-[10px] sm:text-[11px] font-mono text-[#A6A6A6]">
                      · {overview.real.snapshot.server} · {overview.real.snapshot.loginMasked}
                    </span>
                  )}
                </div>

                {overview?.real.connected && overview.real.snapshot && (
                  <div className="flex flex-wrap items-baseline gap-2 sm:gap-3 pt-0.5">
                    <span className="text-2xl sm:text-4xl font-mono font-bold tracking-tight text-[#F5F5F5] tabular-nums">
                      {hideBalance
                        ? '••••••'
                        : `${overview.real.snapshot.balance.toLocaleString('en-US', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })} ${overview.real.snapshot.currency}`}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-mono text-[11px] sm:text-xs font-semibold tabular-nums ${
                        overview.real.snapshot.floatingPnl >= 0
                          ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                          : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                      }`}
                    >
                      {overview.real.snapshot.floatingPnl >= 0 ? (
                        <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <TrendingDown className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {hideBalance
                          ? '••••'
                          : `${overview.real.snapshot.floatingPnl >= 0 ? '+' : ''}${overview.real.snapshot.floatingPnl.toFixed(2)} ${overview.real.snapshot.currency}`}
                      </span>
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
                {!overview?.liveIntegrationEnabled ? (
                  <button
                    type="button"
                    disabled
                    title="This feature is coming soon."
                    className="min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg border border-[#302719] bg-[#141414] text-[#A6A6A6] font-mono text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-1.5 opacity-60 cursor-not-allowed"
                  >
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>ADD ACCOUNT — REAL</span>
                  </button>
                ) : !overview.real.connected ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountError(null);
                      setShowConnectRealModal(true);
                    }}
                    className="min-h-[34px] sm:min-h-[38px] px-3 sm:px-3.5 rounded-lg border border-[#00D68F]/60 bg-[#00D68F] hover:bg-[#00F0A0] text-[#050505] font-mono text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>ADD ACCOUNT — REAL</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={togglingAiFor === 'REAL'}
                      onClick={() =>
                        void handleToggleAiAutoTrade('REAL', !(overview.real.aiAutoTradeEnabled ?? false))
                      }
                      className={`min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg border font-mono text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer ${
                        overview.real.aiAutoTradeEnabled
                          ? 'border-[#00D68F]/60 bg-[#00D68F] text-[#050505]'
                          : 'border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5]'
                      }`}
                    >
                      <Bot className="w-3.5 h-3.5 shrink-0" />
                      <span>AI AUTO TRADE {overview.real.aiAutoTradeEnabled ? 'ON' : 'OFF'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={syncingReal}
                      onClick={() => void handleSyncRealAccount()}
                      title="Sync live MT5 balances and positions"
                      className="min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] font-mono text-[10px] sm:text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncingReal ? 'animate-spin' : ''}`} />
                      <span>Sync</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setConfirmDisconnectReal(true)}
                      className="min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-lg border border-[#FF4D5A]/50 bg-[#1F0B0D] hover:bg-[#FF4D5A]/20 text-[#FF4D5A] font-mono text-[10px] sm:text-[11px] font-bold cursor-pointer"
                    >
                      Disconnect
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={toggleHideBalance}
                  aria-label={hideBalance ? 'Show real balance' : 'Hide real balance'}
                  title={hideBalance ? 'Show balance' : 'Hide balance'}
                  className="min-w-[34px] min-h-[34px] sm:min-w-[38px] sm:min-h-[38px] rounded-lg border border-[#302719] bg-[#111111] hover:border-[#D4AF37] text-[#F5D76E] flex items-center justify-center cursor-pointer"
                >
                  {hideBalance ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {accountError && (
              <div className="p-2.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-xs font-mono space-y-1">
                <div>{accountError.message}</div>
                {accountError.romanUrdu && (
                  <div className="text-[11px] opacity-90">Urdu: {accountError.romanUrdu}</div>
                )}
                {accountError.suggestedFix && (
                  <div className="text-[11px] text-[#F5D76E]">Fix: {accountError.suggestedFix}</div>
                )}
              </div>
            )}

            {!overview?.liveIntegrationEnabled ? (
              <div className="p-3 rounded-lg border border-[#302719] bg-[#080808] flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[#F5D76E]">
                    Live Exness MT5 connection is currently disabled by Admin.
                  </div>
                  <div className="text-[11px] text-[#A6A6A6]">
                    Your Real Binance wallet below remains accessible in REAL mode. Demo balances are strictly hidden in REAL mode.
                  </div>
                </div>
                <Lock className="w-5 h-5 text-[#D4AF37] shrink-0" />
              </div>
            ) : overview.real.connected && overview.real.snapshot ? (
              <div className="space-y-3">
                {confirmDisconnectReal && (
                  <div className="p-2.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-[#F5F5F5]">
                      Disconnect Exness MT5 account? Your existing open broker positions remain untouched on MT5.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnectReal(false)}
                        className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={accountLoading}
                        onClick={() => void handleDisconnectRealAccount()}
                        className="h-8 px-3 rounded bg-[#FF4D5A] text-white text-xs font-bold cursor-pointer"
                      >
                        Confirm Disconnect
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 font-mono text-xs">
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Real Equity</div>
                    <div className="mt-1 font-bold text-[#F5F5F5] tabular-nums truncate">
                      {hideBalance
                        ? '••••••'
                        : `${overview.real.snapshot.equity.toFixed(2)} ${overview.real.snapshot.currency}`}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Free Margin</div>
                    <div className="mt-1 font-bold text-[#F5F5F5] tabular-nums truncate">
                      {hideBalance ? '••••••' : overview.real.snapshot.freeMargin.toFixed(2)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Used Margin</div>
                    <div className="mt-1 font-bold text-[#F5F5F5] tabular-nums truncate">
                      {hideBalance ? '••••••' : overview.real.snapshot.usedMargin.toFixed(2)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Margin Level</div>
                    <div className="mt-1 font-bold text-[#F5D76E] tabular-nums truncate">
                      {overview.real.snapshot.marginLevelPct !== null
                        ? `${overview.real.snapshot.marginLevelPct.toFixed(1)}%`
                        : 'N/A'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Today&apos;s P/L</div>
                    <div
                      className={`mt-1 font-bold tabular-nums truncate ${
                        overview.real.snapshot.todaysPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                      }`}
                    >
                      {hideBalance
                        ? '••••'
                        : `${overview.real.snapshot.todaysPnl >= 0 ? '+' : ''}${overview.real.snapshot.todaysPnl.toFixed(2)}`}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Today&apos;s Trades</div>
                    <div className="mt-1 font-bold text-[#F5F5F5] tabular-nums">
                      {overview.real.snapshot.todaysTradesCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Open / Pending</div>
                    <div className="mt-1 font-bold text-[#F5D76E] tabular-nums">
                      {overview.real.snapshot.openPositions.length} / {overview.real.snapshot.pendingOrders.length}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#302719]/80 bg-[#070908]/80 px-3 py-2.5">
                    <div className="text-[10px] text-[#A6A6A6]">Last Sync</div>
                    <div className="mt-1 text-[11px] text-[#A6A6A6] tabular-nums truncate">
                      {overview.real.lastSyncAt ? new Date(overview.real.lastSyncAt).toLocaleTimeString() : '—'}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl border border-[#302719] bg-[#080808] space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2 font-mono">
                  <span className="font-bold text-[#F5D76E]">Status: {overview.real.connectionState}</span>
                  <span className="text-[10px] text-[#A6A6A6]">Zero Demo Fallback</span>
                </div>
                <div className="text-[#A6A6A6]">{overview.real.statusMessage}</div>
                {overview.real.romanUrduError && (
                  <div className="text-[11px] text-[#FF4D5A]">Urdu: {overview.real.romanUrduError}</div>
                )}
                {overview.real.suggestedFix && (
                  <div className="text-[11px] text-[#F5D76E]">Fix: {overview.real.suggestedFix}</div>
                )}
              </div>
            )}
          </section>

          {/* Real Binance Spot & Futures Exchange Wallet (Visible ONLY in REAL mode) */}
          <UserBinanceRealAccountPanel />
        </div>
      )}

      {/* Synchronized Positions, Pending Orders, Trade History, TP HIT, SL HIT, Active AI Setups & Lifecycle (Strict Account Isolation) */}
      {(() => {
        const formatSource = (raw: string): 'MANUAL TRADE' | 'AI AUTO TRADE' | 'CHART AI' | 'CHATBOX AI' => {
          const s = (raw || '').toUpperCase();
          if (s.includes('CHATBOX')) return 'CHATBOX AI';
          if (s.includes('CHART')) return 'CHART AI';
          if (s.includes('AI_AUTO') || s.includes('AI AUTO') || s.includes('SIGNAL')) return 'AI AUTO TRADE';
          return 'MANUAL TRADE';
        };
        const matchFilters = (row: {
          symbol: string;
          date?: string;
          side: 'BUY' | 'SELL';
          sourceLabel: string;
          pnl?: number;
        }) => {
          if (filterSymbol && !row.symbol.toUpperCase().includes(filterSymbol.trim().toUpperCase())) return false;
          if (filterDateFrom && row.date && row.date < filterDateFrom) return false;
          if (filterDateTo && row.date && row.date > filterDateTo) return false;
          if (filterSide !== 'ALL' && row.side !== filterSide) return false;
          if (filterSource !== 'ALL' && row.sourceLabel !== filterSource) return false;
          if (filterPnl !== 'ALL' && typeof row.pnl === 'number') {
            if (filterPnl === 'PROFIT' && row.pnl <= 0) return false;
            if (filterPnl === 'LOSS' && row.pnl >= 0) return false;
            if (filterPnl === 'BREAKEVEN' && Math.abs(row.pnl) > 0.01) return false;
          }
          return true;
        };

        const rawOpenPositions =
          activeTradingAccount === 'REAL'
            ? overview?.real.snapshot?.openPositions || []
            : overview?.demo.snapshot?.openPositions || [];
        const activePositionsList = rawOpenPositions.filter((p) =>
          matchFilters({
            symbol: p.symbol,
            date: p.openedAt?.slice(0, 10),
            side: p.direction === 'BUY' ? 'BUY' : 'SELL',
            sourceLabel: formatSource(p.comment || p.source),
            pnl: p.unrealizedPnl,
          })
        );
        const rawPendingOrders =
          activeTradingAccount === 'REAL'
            ? overview?.real.snapshot?.pendingOrders || []
            : overview?.demo.snapshot?.pendingOrders || [];
        const pendingOrdersList = rawPendingOrders.filter((o) =>
          matchFilters({
            symbol: o.symbol,
            date: o.createdAt?.slice(0, 10),
            side: o.orderKind.includes('BUY') ? 'BUY' : 'SELL',
            sourceLabel: formatSource(o.source),
          })
        );
        const filteredDemoHistory = (activeTradingAccount === 'DEMO' ? demoClosedTrades : []).filter((t) =>
          matchFilters({
            symbol: t.symbol,
            date: t.closedAt.slice(0, 10),
            side: t.direction === 'LONG' ? 'BUY' : 'SELL',
            sourceLabel: formatSource(t.entryReason || t.source),
            pnl: t.netPnlUsd,
          })
        );
        const tpHitTrades = filteredDemoHistory.filter(
          (t) => t.tp1Hit || t.tp2Hit || t.tp3Hit || /tp\d|target hit/i.test(t.exitReason || '')
        );
        const slHitTrades = filteredDemoHistory.filter(
          (t) => /stop loss|sl hit/i.test(t.exitReason || '') || (!t.tp1Hit && !t.tp2Hit && !t.tp3Hit && t.outcome === 'LOSS')
        );
        const filteredAiSetups = aiSetups.filter((s) =>
          matchFilters({
            symbol: s.symbol,
            date: s.createdAt.slice(0, 10),
            side: s.direction,
            sourceLabel: s.source === 'CHATBOX_AI' ? 'CHATBOX AI' : 'CHART AI',
          })
        );
        const activeAiSetupsCount = aiSetups.filter(
          (s) => s.executionStatus === 'ACTIVE_PENDING' || s.executionStatus === 'EXECUTED'
        ).length;
        const allTpCount = (activeTradingAccount === 'DEMO' ? demoClosedTrades : []).filter(
          (t) => t.tp1Hit || t.tp2Hit || t.tp3Hit || /tp\d|target hit/i.test(t.exitReason || '')
        ).length;
        const allSlCount = (activeTradingAccount === 'DEMO' ? demoClosedTrades : []).filter(
          (t) => /stop loss|sl hit/i.test(t.exitReason || '') || (!t.tp1Hit && !t.tp2Hit && !t.tp3Hit && t.outcome === 'LOSS')
        ).length;
        const hasActiveFilter = Boolean(
          filterSymbol || filterDateFrom || filterDateTo || filterSide !== 'ALL' || filterSource !== 'ALL' || filterPnl !== 'ALL'
        );

        return (
          <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#302719] flex flex-wrap items-center justify-between gap-2 bg-[#080808]">
              <div className="flex flex-wrap items-center gap-1.5">
                {(activeTradingAccount === 'REAL'
                  ? ([
                      ['positions', `EXECUTED TRADES (${rawOpenPositions.length})`],
                      ['pending', `PENDING ORDERS (${rawPendingOrders.length})`],
                      ['ai_setups', `ACTIVE AI SETUPS (${activeAiSetupsCount})`],
                      ['lifecycle', `LIFECYCLE (${lifecycleEvents.length})`],
                    ] as const)
                  : ([
                      ['positions', `EXECUTED TRADES (${rawOpenPositions.length})`],
                      ['pending', `PENDING ORDERS (${rawPendingOrders.length})`],
                      ['history', `CLOSED TRADES (${demoClosedTrades.length})`],
                      ['tp_hit', `TP HIT (${allTpCount})`],
                      ['sl_hit', `SL HIT (${allSlCount})`],
                      ['ai_setups', `ACTIVE AI SETUPS (${activeAiSetupsCount})`],
                      ['lifecycle', `LIFECYCLE (${lifecycleEvents.length})`],
                    ] as const)
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSyncTab(id)}
                    className={`h-8 px-2.5 rounded text-[11px] font-mono cursor-pointer transition-colors ${
                      syncTab === id
                        ? 'bg-[#D4AF37] text-[#050505] font-bold'
                        : 'bg-[#111111] border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-[11px] font-mono">
                <span
                  className={`px-2 py-0.5 rounded border font-bold ${
                    activeTradingAccount === 'REAL'
                      ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                      : 'border-[#D4AF37]/50 bg-[#181308] text-[#F5D76E]'
                  }`}
                >
                  {activeTradingAccount} ONLY
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void loadAccountSummary();
                    void loadSynchronizedRecords(activeTradingAccount);
                  }}
                  className="h-7 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Sync</span>
                </button>
              </div>
            </div>

            {/* Filter Bar: Symbol, Date Range, BUY/SELL, Trade Source, Profit/Loss */}
            <div className="px-4 py-2 border-b border-[#302719]/60 bg-[#0A0A0A] flex flex-wrap items-center gap-2 text-[11px] font-mono">
              <Filter className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
              <input
                type="text"
                value={filterSymbol}
                onChange={(e) => setFilterSymbol(e.target.value)}
                placeholder="Symbol (e.g. BTCUSD)"
                className="h-7 w-32 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5] placeholder:text-[#666]"
              />
              <input
                type="date"
                title="From Date"
                value={filterDateFrom}
                onChange={(e) => setFilterDateFrom(e.target.value)}
                className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
              />
              <input
                type="date"
                title="To Date"
                value={filterDateTo}
                onChange={(e) => setFilterDateTo(e.target.value)}
                className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
              />
              <select
                value={filterSide}
                onChange={(e) => setFilterSide(e.target.value as 'ALL' | 'BUY' | 'SELL')}
                className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
              >
                <option value="ALL">All Sides</option>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
              </select>
              <select
                value={filterSource}
                onChange={(e) =>
                  setFilterSource(
                    e.target.value as 'ALL' | 'MANUAL TRADE' | 'AI AUTO TRADE' | 'CHART AI' | 'CHATBOX AI'
                  )
                }
                className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
              >
                <option value="ALL">All Sources</option>
                <option value="MANUAL TRADE">MANUAL TRADE</option>
                <option value="AI AUTO TRADE">AI AUTO TRADE</option>
                <option value="CHART AI">CHART AI</option>
                <option value="CHATBOX AI">CHATBOX AI</option>
              </select>
              <select
                value={filterPnl}
                onChange={(e) => setFilterPnl(e.target.value as 'ALL' | 'PROFIT' | 'LOSS' | 'BREAKEVEN')}
                className="h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
              >
                <option value="ALL">All P/L</option>
                <option value="PROFIT">Profit</option>
                <option value="LOSS">Loss</option>
                <option value="BREAKEVEN">Breakeven</option>
              </select>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterSymbol('');
                    setFilterDateFrom('');
                    setFilterDateTo('');
                    setFilterSide('ALL');
                    setFilterSource('ALL');
                    setFilterPnl('ALL');
                  }}
                  className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#D4AF37] hover:text-[#F5D76E] cursor-pointer"
                >
                  Clear
                </button>
              )}
              <span className="ml-auto text-[10px] text-[#A6A6A6]">
                Permanent records · Deletion disabled
              </span>
            </div>

            <div className="overflow-x-auto">
              {syncTab === 'positions' &&
                (activePositionsList.length === 0 ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    No executed open {activeTradingAccount} trades right now. Only filled positions appear here.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-[#302719] text-[10px] text-[#A6A6A6]">
                        <th className="py-2 px-3">Trade ID / Symbol</th>
                        <th className="py-2 px-3">Side / Lot</th>
                        <th className="py-2 px-3 text-right">Entry / Market</th>
                        <th className="py-2 px-3 text-right">SL / TP</th>
                        <th className="py-2 px-3 text-right">Floating P&amp;L</th>
                        <th className="py-2 px-3">Source / Opened</th>
                        <th className="py-2 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {activePositionsList.map((p) => (
                        <tr key={p.id} className="hover:bg-[#111111]">
                          <td className="py-2 px-3">
                            <div className="text-[10px] text-[#A6A6A6]">#{p.ticket || p.id.slice(-8)}</div>
                            <div className="flex items-center gap-1.5 font-semibold text-[#F5F5F5]">
                              <AssetLogo symbol={p.symbol} instrument={instMap.get(p.symbol)} size="xs" />
                              <span>{p.symbol}</span>
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <span
                              className={`font-bold ${
                                p.direction === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                              }`}
                            >
                              {p.direction}
                            </span>{' '}
                            <span className="text-[#F5F5F5] tabular-nums">{p.volume}</span>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums text-[#F5F5F5]">
                            <div>{p.entryPrice}</div>
                            <div className="text-[10px] text-[#A6A6A6]">{p.currentPrice}</div>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            <div className="text-[#FF4D5A]">{p.stopLoss ?? '—'}</div>
                            <div className="text-[#00D68F]">{p.takeProfit ?? p.tp1 ?? '—'}</div>
                          </td>
                          <td
                            className={`py-2 px-3 text-right tabular-nums font-bold ${
                              p.unrealizedPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                            }`}
                          >
                            {p.unrealizedPnl >= 0 ? '+' : '-'}${Math.abs(p.unrealizedPnl).toFixed(2)}
                          </td>
                          <td className="py-2 px-3">
                            <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] text-[#F5D76E] text-[9px] font-bold">
                              {formatSource(p.comment || p.source)}
                            </span>
                            <div className="text-[10px] text-[#A6A6A6] mt-0.5">
                              {p.openedAt ? new Date(p.openedAt).toLocaleTimeString() : '—'}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPos(p);
                                  setEditSlInput(p.stopLoss != null ? String(p.stopLoss) : '');
                                  setEditTpInput((p.takeProfit ?? p.tp1) != null ? String(p.takeProfit ?? p.tp1) : '');
                                }}
                                title="Modify SL / TP"
                                className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] cursor-pointer"
                              >
                                SL/TP
                              </button>
                              <button
                                type="button"
                                onClick={() => setDetailModal({ kind: 'POSITION', pos: p })}
                                title="Trade Details"
                                className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] text-[10px] cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setShareTrade({
                                    tradeId: p.ticket ? String(p.ticket) : p.id,
                                    accountType: activeTradingAccount,
                                    symbol: p.symbol,
                                    direction: p.direction === 'BUY' ? 'BUY' : 'SELL',
                                    entryPrice: p.entryPrice,
                                    currentPrice: p.currentPrice,
                                    stopLoss: p.stopLoss,
                                    takeProfit: p.takeProfit ?? p.tp1,
                                    lotSize: p.volume,
                                    pnlUsd: p.unrealizedPnl,
                                    pnlPct:
                                      p.entryPrice > 0
                                        ? ((p.direction === 'BUY'
                                            ? p.currentPrice - p.entryPrice
                                            : p.entryPrice - p.currentPrice) /
                                            p.entryPrice) *
                                          100
                                        : null,
                                    isClosed: false,
                                    openedAt: p.openedAt,
                                    durationLabel: calcTradeDuration(p.openedAt),
                                  })
                                }
                                title="Share P&L Card"
                                className="h-6 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] text-[10px] cursor-pointer"
                              >
                                <Share2 className="w-3 h-3" />
                              </button>
                              {confirmCloseId === p.id ? (
                                <button
                                  type="button"
                                  disabled={busyTradeId === p.id}
                                  onClick={() => void handleClosePosition(p)}
                                  className="h-6 px-2 rounded bg-[#FF4D5A] text-[#050505] text-[10px] font-bold cursor-pointer"
                                >
                                  {busyTradeId === p.id ? '...' : 'Confirm'}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmCloseId(p.id)}
                                  className="h-6 px-2 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] font-bold cursor-pointer"
                                >
                                  Close
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onOpenChart(p.symbol)}
                                className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] text-[10px] cursor-pointer"
                              >
                                Chart
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {syncTab === 'pending' &&
                (pendingOrdersList.length === 0 ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    No pending {activeTradingAccount} orders. Unfilled Buy/Sell Limit &amp; Stop orders appear here until triggered.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-[#302719] text-[10px] text-[#A6A6A6]">
                        <th className="py-2 px-3">Order ID / Symbol</th>
                        <th className="py-2 px-3">Order Type / Status</th>
                        <th className="py-2 px-3 text-right">Volume</th>
                        <th className="py-2 px-3 text-right">Trigger / Market</th>
                        <th className="py-2 px-3 text-right">SL / TP</th>
                        <th className="py-2 px-3">Created</th>
                        <th className="py-2 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {pendingOrdersList.map((o) => {
                        const liveQ = quoteMap.get(o.symbol);
                        const mktPrice = o.orderKind.includes('BUY') ? liveQ?.ask : liveQ?.bid;
                        return (
                          <tr key={o.id} className="hover:bg-[#111111]">
                            <td className="py-2 px-3">
                              <div className="text-[10px] text-[#A6A6A6]">#{o.ticket || o.id.slice(-8)}</div>
                              <div className="font-semibold text-[#F5F5F5]">{o.symbol}</div>
                            </td>
                            <td className="py-2 px-3">
                              <div className="text-[#F5D76E] font-bold">{o.orderKind.replace('_', ' ')}</div>
                              <div className="text-[10px] text-[#00D68F]">{o.status || 'PENDING'}</div>
                            </td>
                            <td className="py-2 px-3 text-right tabular-nums text-[#F5F5F5]">{o.volume}</td>
                            <td className="py-2 px-3 text-right tabular-nums">
                              <div className="text-[#F5F5F5]">{o.entryPrice}</div>
                              <div className="text-[10px] text-[#A6A6A6]">{mktPrice ?? '—'}</div>
                            </td>
                            <td className="py-2 px-3 text-right tabular-nums">
                              <span className="text-[#FF4D5A]">{o.stopLoss ?? '—'}</span> /{' '}
                              <span className="text-[#00D68F]">{o.takeProfit ?? '—'}</span>
                            </td>
                            <td className="py-2 px-3 text-[#A6A6A6] text-[10px]">
                              <div>{formatSource(o.source)}</div>
                              <div>{o.createdAt ? new Date(o.createdAt).toLocaleTimeString() : '—'}</div>
                            </td>
                            <td className="py-2 px-3 text-right">
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingPending(o);
                                    setPendingEntryInput(String(o.entryPrice));
                                    setPendingSlInput(o.stopLoss != null ? String(o.stopLoss) : '');
                                    setPendingTpInput(o.takeProfit != null ? String(o.takeProfit) : '');
                                  }}
                                  className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] text-[10px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>Modify</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDetailModal({ kind: 'PENDING', order: o })}
                                  className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] text-[10px] cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={cancellingPendingId === o.id}
                                  onClick={() => void handleCancelPendingOrder(o.id)}
                                  className="h-6 px-2 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <XCircle className="w-3 h-3" />
                                  <span>{cancellingPendingId === o.id ? '...' : 'Cancel'}</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ))}

              {syncTab === 'history' &&
                (activeTradingAccount === 'REAL' ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    Real Exness MT5 closed deal history displays only broker-verified deals when synced through the live MT5 bridge. Demo trades are never shown here.
                  </div>
                ) : filteredDemoHistory.length === 0 ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    No closed Demo trades match the current filters. Completed or closed Demo positions are permanently archived here.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-[#302719] text-[10px] text-[#A6A6A6]">
                        <th className="py-2 px-3">Trade ID / Symbol</th>
                        <th className="py-2 px-3">Side / Lot</th>
                        <th className="py-2 px-3 text-right">Entry → Exit</th>
                        <th className="py-2 px-3">Duration / Reason</th>
                        <th className="py-2 px-3 text-right">Realized P&amp;L</th>
                        <th className="py-2 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {filteredDemoHistory.slice(0, 60).map((t) => (
                        <tr key={t.id} className="hover:bg-[#111111]">
                          <td className="py-2 px-3">
                            <div className="text-[10px] text-[#A6A6A6]">#{t.id.slice(-8)}</div>
                            <div className="font-semibold text-[#F5F5F5]">{t.symbol}</div>
                            <div className="text-[9px] text-[#A6A6A6]">{new Date(t.closedAt).toLocaleString()}</div>
                          </td>
                          <td className="py-2 px-3">
                            <span className={t.direction === 'LONG' ? 'text-[#00D68F] font-bold' : 'text-[#FF4D5A] font-bold'}>
                              {t.direction === 'LONG' ? 'BUY' : 'SELL'}
                            </span>{' '}
                            <span className="text-[#F5F5F5]">{t.size}</span>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums text-[#F5F5F5]">
                            {t.entryPrice} → {t.exitPrice}
                          </td>
                          <td className="py-2 px-3 text-[#A6A6A6]">
                            <div className="text-[10px] text-[#F5D76E]">{calcTradeDuration(t.openedAt, t.closedAt)}</div>
                            <div className="text-[10px] truncate max-w-[200px]">{t.exitReason}</div>
                          </td>
                          <td
                            className={`py-2 px-3 text-right tabular-nums font-bold ${
                              t.netPnlUsd >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                            }`}
                          >
                            {t.netPnlUsd >= 0 ? '+' : '-'}${Math.abs(t.netPnlUsd).toFixed(2)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setDetailModal({ kind: 'CLOSED', closed: t })}
                                title="Trade Details"
                                className="h-6 px-2 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] text-[10px] cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setShareTrade({
                                    tradeId: t.id,
                                    accountType: 'DEMO',
                                    symbol: t.symbol,
                                    direction: t.direction === 'LONG' ? 'BUY' : 'SELL',
                                    entryPrice: t.entryPrice,
                                    exitPrice: t.exitPrice,
                                    stopLoss: t.stopLoss,
                                    takeProfit: t.tp3 ?? t.tp1,
                                    lotSize: t.size,
                                    pnlUsd: t.netPnlUsd,
                                    pnlPct:
                                      t.entryPrice > 0
                                        ? ((t.direction === 'LONG'
                                            ? t.exitPrice - t.entryPrice
                                            : t.entryPrice - t.exitPrice) /
                                            t.entryPrice) *
                                          100
                                        : null,
                                    isClosed: true,
                                    openedAt: t.openedAt,
                                    closedAt: t.closedAt,
                                    durationLabel: calcTradeDuration(t.openedAt, t.closedAt),
                                    closeReason: t.exitReason,
                                  })
                                }
                                title="Share P&L Card"
                                className="h-6 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] text-[10px] cursor-pointer"
                              >
                                <Share2 className="w-3 h-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {syncTab === 'tp_hit' &&
                (activeTradingAccount === 'REAL' ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    Real Exness MT5 TP HIT deals appear only from broker-verified live sync. Demo trades are isolated.
                  </div>
                ) : tpHitTrades.length === 0 ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    No Demo TP HIT trades match the current filters.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-[#302719] text-[10px] text-[#A6A6A6]">
                        <th className="py-2 px-3">Closed / Symbol</th>
                        <th className="py-2 px-3">Side</th>
                        <th className="py-2 px-3">TP Stage</th>
                        <th className="py-2 px-3 text-right">Entry → Exit</th>
                        <th className="py-2 px-3">Source</th>
                        <th className="py-2 px-3 text-right">Realized P/L</th>
                        <th className="py-2 px-3 text-right">Share</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {tpHitTrades.slice(0, 50).map((t) => (
                        <tr key={t.id} className="hover:bg-[#111111]">
                          <td className="py-2 px-3">
                            <div className="text-[10px] text-[#A6A6A6]">{new Date(t.closedAt).toLocaleString()}</div>
                            <div className="font-semibold text-[#F5F5F5]">{t.symbol}</div>
                          </td>
                          <td className={t.direction === 'LONG' ? 'py-2 px-3 text-[#00D68F] font-bold' : 'py-2 px-3 text-[#FF4D5A] font-bold'}>
                            {t.direction === 'LONG' ? 'BUY' : 'SELL'}
                          </td>
                          <td className="py-2 px-3 text-[#00D68F] font-semibold">
                            {t.tp3Hit ? 'TP3 HIT / CLOSED' : t.tp2Hit ? 'TP2 HIT (SL→TP1)' : 'TP1 HIT (SL→BE)'}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">{t.entryPrice} → {t.exitPrice}</td>
                          <td className="py-2 px-3 text-[#F5D76E] text-[10px]">{formatSource(t.entryReason || t.source)}</td>
                          <td className={`py-2 px-3 text-right tabular-nums font-bold ${t.netPnlUsd >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {t.netPnlUsd >= 0 ? '+' : ''}${t.netPnlUsd.toFixed(2)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setShareTrade({
                                  tradeId: t.id,
                                  accountType: 'DEMO',
                                  symbol: t.symbol,
                                  direction: t.direction === 'LONG' ? 'BUY' : 'SELL',
                                  entryPrice: t.entryPrice,
                                  exitPrice: t.exitPrice,
                                  stopLoss: t.stopLoss,
                                  takeProfit: t.tp3 ?? t.tp1,
                                  lotSize: t.size,
                                  pnlUsd: t.netPnlUsd,
                                  isClosed: true,
                                  openedAt: t.openedAt,
                                  closedAt: t.closedAt,
                                  durationLabel: calcTradeDuration(t.openedAt, t.closedAt),
                                  closeReason: t.exitReason,
                                })
                              }
                              className="h-6 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E] text-[10px] cursor-pointer"
                            >
                              <Share2 className="w-3 h-3" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {syncTab === 'sl_hit' &&
                (activeTradingAccount === 'REAL' ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    Real Exness MT5 SL HIT deals appear only from broker-verified live sync. Demo trades are isolated.
                  </div>
                ) : slHitTrades.length === 0 ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    No Demo SL HIT trades match the current filters.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-[#302719] text-[10px] text-[#A6A6A6]">
                        <th className="py-2 px-3">Closed / Symbol</th>
                        <th className="py-2 px-3">Side</th>
                        <th className="py-2 px-3">Lifecycle Status</th>
                        <th className="py-2 px-3 text-right">Entry → Actual Exit</th>
                        <th className="py-2 px-3">Source</th>
                        <th className="py-2 px-3 text-right">Realized P/L</th>
                        <th className="py-2 px-3 text-right">Share</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {slHitTrades.slice(0, 50).map((t) => (
                        <tr key={t.id} className="hover:bg-[#111111]">
                          <td className="py-2 px-3">
                            <div className="text-[10px] text-[#A6A6A6]">{new Date(t.closedAt).toLocaleString()}</div>
                            <div className="font-semibold text-[#F5F5F5]">{t.symbol}</div>
                          </td>
                          <td className={t.direction === 'LONG' ? 'py-2 px-3 text-[#00D68F] font-bold' : 'py-2 px-3 text-[#FF4D5A] font-bold'}>
                            {t.direction === 'LONG' ? 'BUY' : 'SELL'}
                          </td>
                          <td className="py-2 px-3">
                            <span className="px-1.5 py-0.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[9px] font-bold">
                              CLOSED — SL HIT
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">{t.entryPrice} → {t.exitPrice}</td>
                          <td className="py-2 px-3 text-[#F5D76E] text-[10px]">{formatSource(t.entryReason || t.source)}</td>
                          <td className="py-2 px-3 text-right tabular-nums font-bold text-[#FF4D5A]">
                            {t.netPnlUsd >= 0 ? '+' : ''}${t.netPnlUsd.toFixed(2)}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setShareTrade({
                                  tradeId: t.id,
                                  accountType: 'DEMO',
                                  symbol: t.symbol,
                                  direction: t.direction === 'LONG' ? 'BUY' : 'SELL',
                                  entryPrice: t.entryPrice,
                                  exitPrice: t.exitPrice,
                                  stopLoss: t.stopLoss,
                                  takeProfit: t.tp3 ?? t.tp1,
                                  lotSize: t.size,
                                  pnlUsd: t.netPnlUsd,
                                  isClosed: true,
                                  openedAt: t.openedAt,
                                  closedAt: t.closedAt,
                                  durationLabel: calcTradeDuration(t.openedAt, t.closedAt),
                                  closeReason: t.exitReason,
                                })
                              }
                              className="h-6 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E] text-[10px] cursor-pointer"
                            >
                              <Share2 className="w-3 h-3" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {syncTab === 'ai_setups' &&
                (filteredAiSetups.length === 0 ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    No centralized {activeTradingAccount} AI setups match the current filters. Both Chart AI and Chatbox AI setups share this registry.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-[#302719] text-[10px] text-[#A6A6A6]">
                        <th className="py-2 px-3">Setup ID / Source</th>
                        <th className="py-2 px-3">Symbol / Dir</th>
                        <th className="py-2 px-3 text-right">Entry / SL</th>
                        <th className="py-2 px-3 text-right">TP1 / TP2 / TP3</th>
                        <th className="py-2 px-3">Conf / Status</th>
                        <th className="py-2 px-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {filteredAiSetups.slice(0, 25).map((s) => (
                        <tr key={s.setupId} className="hover:bg-[#111111]">
                          <td className="py-2 px-3">
                            <div className="text-[#D4AF37] font-semibold">
                              #{s.setupId.slice(0, 8)} {s.tradeCode ? `· ${s.tradeCode}` : ''}
                            </div>
                            <div className="text-[10px] text-[#A6A6A6]">
                              {s.source === 'CHATBOX_AI' ? 'CHATBOX AI' : 'CHART AI'} · {s.timeframe}
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <div className="font-semibold text-[#F5F5F5]">{s.symbol}</div>
                            <span
                              className={`text-[10px] font-bold ${
                                s.direction === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                              }`}
                            >
                              {s.direction}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            <div className="text-[#F5D76E]">{s.entry}</div>
                            <div className="text-[#FF4D5A]">{s.stopLoss}</div>
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums text-[#00D68F]">
                            {s.tp1} / {s.tp2} / {s.tp3}
                          </td>
                          <td className="py-2 px-3">
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                                s.executionStatus === 'EXECUTED'
                                  ? 'border-[#00D68F]/50 bg-[#00D68F]/10 text-[#00D68F]'
                                  : s.executionStatus === 'ACTIVE_PENDING'
                                  ? 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]'
                                  : s.executionStatus === 'CONFLICT_BLOCKED' || s.executionStatus === 'REJECTED'
                                  ? 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
                                  : 'border-[#302719] text-[#A6A6A6]'
                              }`}
                            >
                              {s.executionStatus}
                            </span>
                            <div className="text-[10px] text-[#A6A6A6] mt-0.5">{s.confidence}% conf</div>
                          </td>
                          <td className="py-2 px-3 text-right">
                            {s.executionStatus === 'ACTIVE_PENDING' ? (
                              <button
                                type="button"
                                disabled={cancellingSetupId === s.setupId}
                                onClick={() => void handleCancelAiSetup(s.setupId)}
                                className="h-6 px-2 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                <XCircle className="w-3 h-3" />
                                <span>{cancellingSetupId === s.setupId ? '...' : 'Cancel'}</span>
                              </button>
                            ) : (
                              <span className="text-[10px] text-[#A6A6A6]">
                                {s.brokerOrderId ? `Ord ${s.brokerOrderId}` : '—'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}

              {syncTab === 'lifecycle' &&
                (lifecycleEvents.length === 0 ? (
                  <div className="p-3.5 sm:p-5 text-center text-xs text-[#A6A6A6]">
                    No order lifecycle events logged yet for {activeTradingAccount}.
                  </div>
                ) : (
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-[#302719] text-[10px] text-[#A6A6A6]">
                        <th className="py-2 px-3">Time</th>
                        <th className="py-2 px-3">Event</th>
                        <th className="py-2 px-3">Symbol / Source</th>
                        <th className="py-2 px-3">Order / Broker ID</th>
                        <th className="py-2 px-3">Detail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {lifecycleEvents.slice(0, 30).map((ev) => (
                        <tr key={ev.eventId} className="hover:bg-[#111111]">
                          <td className="py-2 px-3 text-[10px] text-[#A6A6A6] whitespace-nowrap">
                            {new Date(ev.timestamp).toLocaleTimeString()}
                          </td>
                          <td className="py-2 px-3 text-[#F5D76E] font-semibold">{ev.eventType}</td>
                          <td className="py-2 px-3">
                            {ev.symbol} · <span className="text-[#A6A6A6]">{ev.source}</span>
                          </td>
                          <td className="py-2 px-3 text-[10px] text-[#A6A6A6]">
                            {ev.internalOrderId.slice(0, 10)}
                            {ev.brokerOrderId ? ` / #${ev.brokerOrderId}` : ''}
                          </td>
                          <td className="py-2 px-3 text-[11px] text-[#E5E5E5]">{ev.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}
            </div>
          </div>
        );
      })()}

      {/* CONNECT EXNESS MT5 REAL ACCOUNT Modal */}
      {showConnectRealModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-[#302719] pb-2.5">
              <div>
                <h2 className="font-display text-base font-bold text-[#F5D76E]">
                  CONNECT EXNESS MT5 REAL ACCOUNT
                </h2>
                <p className="text-xs text-[#A6A6A6] mt-0.5">
                  Verify directly through Admin-configured MT5 Bridge. Demo balances are never shown as Real.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowConnectRealModal(false)}
                className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] text-xs cursor-pointer"
              >
                Close
              </button>
            </div>

            {accountError && (
              <div className="p-2.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-xs font-mono space-y-1">
                <div>{accountError.message}</div>
                {accountError.romanUrdu && <div className="text-[11px]">Urdu: {accountError.romanUrdu}</div>}
                {accountError.suggestedFix && <div className="text-[11px] text-[#F5D76E]">Fix: {accountError.suggestedFix}</div>}
              </div>
            )}

            <form onSubmit={handleConnectRealAccount} className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-mono text-[11px] text-[#A6A6A6]">Exness MT5 Login ID</span>
                <input
                  required
                  value={realLoginInput}
                  onChange={(e) => setRealLoginInput(e.target.value)}
                  placeholder="e.g. 192837465"
                  className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-mono text-[11px] text-[#A6A6A6]">Exness Server</span>
                <input
                  required
                  value={realServerInput}
                  onChange={(e) => setRealServerInput(e.target.value)}
                  placeholder="Exness-MT5Real"
                  list="exness-mt5-servers"
                  className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
                />
                <datalist id="exness-mt5-servers">
                  <option value="Exness-MT5Real" />
                  <option value="Exness-MT5Real2" />
                  <option value="Exness-MT5Real3" />
                  <option value="Exness-MT5Real4" />
                  <option value="Exness-MT5Real5" />
                  <option value="Exness-MT5Real6" />
                  <option value="Exness-MT5Real7" />
                  <option value="Exness-MT5Real8" />
                </datalist>
              </label>

              <label className="block space-y-1">
                <span className="font-mono text-[11px] text-[#A6A6A6]">Trading Password (AES-256-GCM encrypted)</span>
                <input
                  required
                  type="password"
                  value={realPasswordInput}
                  onChange={(e) => setRealPasswordInput(e.target.value)}
                  placeholder="Enter MT5 trading password"
                  autoComplete="current-password"
                  className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
                />
              </label>

              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[#302719]">
                <button
                  type="button"
                  onClick={() => setShowConnectRealModal(false)}
                  className="h-8 px-3 rounded border border-[#302719] bg-[#141414] text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={connectingReal}
                  className="h-8 px-4 rounded bg-[#00D68F] hover:bg-[#00F0A0] text-[#050505] text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {connectingReal ? 'Verifying with MT5...' : 'Verify & Connect Real'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DEMO RESET Confirmation Modal (DEMO-only) */}
      {activeTradingAccount === 'DEMO' && showDemoResetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="border-b border-[#302719] pb-2.5">
              <h2 className="font-display text-base font-bold text-[#F5D76E]">Reset Demo Account Balance?</h2>
              <p className="text-xs text-[#A6A6A6] mt-1">
                Resets simulated Demo balance, equity, and free margin back to{' '}
                <span className="font-mono text-[#F5D76E]">${demoStartingBalance.toLocaleString('en-US')}</span>.
              </p>
            </div>
            <div className="p-3 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-xs text-[#00D68F] space-y-1">
              <div className="font-semibold">Trade History Is Permanently Protected</div>
              <div className="text-[11px] opacity-90">
                Resetting will NEVER delete your Demo trade history, AI Trading Journal, TP HIT, SL HIT, or Balance Activity Log.
              </div>
            </div>
            {(overview?.demo.snapshot?.openPositions.length ?? 0) +
              (overview?.demo.snapshot?.pendingOrders.length ?? 0) >
              0 && (
              <div className="p-2.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-xs text-[#FF4D5A]">
                Close all open Demo positions and cancel pending orders before resetting.
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2 border-t border-[#302719]">
              <button
                type="button"
                onClick={() => setShowDemoResetModal(false)}
                className="h-8 px-3 rounded border border-[#302719] bg-[#141414] text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  demoResetting ||
                  (overview?.demo.snapshot?.openPositions.length ?? 0) +
                    (overview?.demo.snapshot?.pendingOrders.length ?? 0) >
                    0
                }
                onClick={() => void handleConfirmDemoReset()}
                className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                {demoResetting ? 'Resetting...' : 'Confirm Reset'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DEMO SETTINGS: Deposit / Withdrawal & Activity Log Modal (DEMO-only) */}
      {activeTradingAccount === 'DEMO' && showDemoSettingsModal && (() => {
        const curBal = overview?.demo.snapshot?.balance ?? 0;
        const amtNum = Number(adjustAmountInput);
        const validAmt = Number.isFinite(amtNum) && amtNum > 0 ? amtNum : 0;
        const previewBal = adjustType === 'DEPOSIT' ? curBal + validAmt : curBal - validAmt;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
            <div className="w-full max-w-lg rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-3.5 sm:p-5 space-y-3 sm:space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-2 border-b border-[#302719] pb-2.5">
                <div>
                  <h2 className="font-display text-base font-bold text-[#F5D76E]">
                    Demo Account Balance Settings
                  </h2>
                  <p className="text-xs text-[#A6A6A6] mt-0.5">
                    Simulated Deposit / Withdrawal · Always excluded from trading P/L and Win Rate.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDemoSettingsModal(false)}
                  className="h-7 px-2.5 rounded border border-[#302719] bg-[#141414] text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>

              <form onSubmit={handleSubmitDemoBalanceAdjust} className="space-y-3 text-xs font-mono">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAdjustType('DEPOSIT')}
                    className={`h-8 rounded border font-bold cursor-pointer ${
                      adjustType === 'DEPOSIT'
                        ? 'border-[#00D68F] bg-[#00D68F]/15 text-[#00D68F]'
                        : 'border-[#302719] bg-[#111111] text-[#A6A6A6]'
                    }`}
                  >
                    DEPOSIT (+)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdjustType('WITHDRAWAL')}
                    className={`h-8 rounded border font-bold cursor-pointer ${
                      adjustType === 'WITHDRAWAL'
                        ? 'border-[#FF4D5A] bg-[#FF4D5A]/15 text-[#FF4D5A]'
                        : 'border-[#302719] bg-[#111111] text-[#A6A6A6]'
                    }`}
                  >
                    WITHDRAWAL (-)
                  </button>
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] text-[#A6A6A6]">Custom Amount (USD)</span>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    required
                    value={adjustAmountInput}
                    onChange={(e) => setAdjustAmountInput(e.target.value)}
                    className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-[#F5F5F5]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] text-[#A6A6A6]">Note (optional)</span>
                  <input
                    type="text"
                    value={adjustNoteInput}
                    onChange={(e) => setAdjustNoteInput(e.target.value)}
                    placeholder={adjustType === 'DEPOSIT' ? 'Simulated top-up' : 'Simulated payout'}
                    className="w-full h-8 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] text-[#F5F5F5]"
                  />
                </label>

                <div className="p-3 rounded border border-[#302719] bg-[#080808] grid grid-cols-2 gap-2">
                  <div>
                    <div className="text-[10px] text-[#A6A6A6]">Current Balance</div>
                    <div className="font-bold text-[#F5D76E] tabular-nums">
                      ${curBal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#A6A6A6]">Resulting New Balance</div>
                    <div
                      className={`font-bold tabular-nums ${
                        previewBal < 0 ? 'text-[#FF4D5A]' : 'text-[#00D68F]'
                      }`}
                    >
                      ${previewBal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="submit"
                    disabled={adjustingDemo || validAmt <= 0 || previewBal < 0}
                    className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold cursor-pointer disabled:opacity-40"
                  >
                    {adjustingDemo
                      ? 'Saving...'
                      : `Save ${adjustType === 'DEPOSIT' ? 'Deposit' : 'Withdrawal'}`}
                  </button>
                </div>
              </form>

              <div className="border-t border-[#302719] pt-3 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-mono font-bold text-[#F5D76E]">
                  <History className="w-3.5 h-3.5" />
                  <span>Demo Balance Activity Log (Excluded from Trading P/L)</span>
                </div>
                {demoBalanceLog.length === 0 ? (
                  <div className="text-[11px] text-[#A6A6A6]">No deposits, withdrawals, or resets logged yet.</div>
                ) : (
                  <div className="max-h-44 overflow-y-auto divide-y divide-[#302719]/60 border border-[#302719] rounded bg-[#050505]">
                    {demoBalanceLog.slice(0, 30).map((entry) => (
                      <div key={entry.id} className="px-3 py-2 text-[11px] font-mono flex items-center justify-between gap-2">
                        <div>
                          <span
                            className={`font-bold ${
                              entry.type === 'DEPOSIT'
                                ? 'text-[#00D68F]'
                                : entry.type === 'WITHDRAWAL'
                                ? 'text-[#FF4D5A]'
                                : 'text-[#F5D76E]'
                            }`}
                          >
                            {entry.type}
                          </span>{' '}
                          <span className="text-[#A6A6A6] text-[10px]">
                            {new Date(entry.createdAt).toLocaleString()}
                          </span>
                          <div className="text-[10px] text-[#A6A6A6]">
                            ${entry.previousBalanceUsd.toFixed(2)} → ${entry.newBalanceUsd.toFixed(2)}
                          </div>
                        </div>
                        <div className="font-bold tabular-nums text-[#F5F5F5]">
                          {entry.type === 'WITHDRAWAL' ? '-' : entry.type === 'DEPOSIT' ? '+' : ''}$
                          {Math.abs(entry.amountUsd).toFixed(2)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* SWITCH ACCOUNT Modal */}
      {showSwitchAccountModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#D4AF37]/55 bg-gradient-to-br from-[#161209] via-[#0B0B0D] to-[#070709] p-3.5 sm:p-5 space-y-3 sm:space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2 border-b border-[#302719] pb-3">
              <div>
                <h2 className="font-display text-base font-bold text-[#F5D76E]">
                  Switch Trading Account
                </h2>
                <p className="text-xs text-[#A6A6A6] mt-0.5">
                  Strict account isolation: Real and Demo balances never mix.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSwitchAccountModal(false)}
                className="min-h-[36px] px-3 rounded-lg border border-[#302719] bg-[#141414] text-xs text-[#D4D4D4] hover:border-[#D4AF37] cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => handleSelectAccountMode('REAL')}
                className={`w-full text-left rounded-xl border p-4 transition-colors cursor-pointer flex items-center justify-between gap-3 min-h-[72px] ${
                  activeTradingAccount === 'REAL'
                    ? 'border-[#00D68F] bg-[#071913]'
                    : 'border-[#302719] bg-[#0D0D0F] hover:border-[#00D68F]/60'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#00D68F]">1. REAL ACCOUNT</span>
                    {activeTradingAccount === 'REAL' && (
                      <span className="text-[10px] font-mono font-bold text-[#00D68F]">· ACTIVE</span>
                    )}
                  </div>
                  <div className="text-xs text-[#A6A6A6]">
                    Live Exness MT5 &amp; Real Binance Exchange Wallet
                  </div>
                </div>
                <div className="text-right shrink-0">
                  {overview?.real.connected && overview.real.snapshot ? (
                    <div className="font-mono text-xs font-bold text-[#F5F5F5] tabular-nums">
                      {hideBalance ? '••••••' : `${overview.real.snapshot.balance.toFixed(2)} ${overview.real.snapshot.currency}`}
                    </div>
                  ) : (
                    <div className="font-mono text-[10px] text-[#A6A6A6]">Live Exchange</div>
                  )}
                  {activeTradingAccount === 'REAL' && (
                    <CheckCircle2 className="w-4 h-4 text-[#00D68F] ml-auto mt-1" />
                  )}
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectAccountMode('DEMO')}
                className={`w-full text-left rounded-xl border p-4 transition-colors cursor-pointer flex items-center justify-between gap-3 min-h-[72px] ${
                  activeTradingAccount === 'DEMO'
                    ? 'border-[#D4AF37] bg-gradient-to-r from-[#1A1407] to-[#0F0C06]'
                    : 'border-[#302719] bg-[#0D0D0F] hover:border-[#D4AF37]/60'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#F5D76E]">2. DEMO ACCOUNT</span>
                    {activeTradingAccount === 'DEMO' && (
                      <span className="text-[10px] font-mono font-bold text-[#F5D76E]">· ACTIVE</span>
                    )}
                  </div>
                  <div className="text-xs text-[#A6A6A6]">
                    Golden Demo Wallet · Simulated Practice &amp; AI Journal
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono text-xs font-bold text-[#F5D76E] tabular-nums">
                    {formatUsd(overview?.demo.snapshot?.balance)}
                  </div>
                  {activeTradingAccount === 'DEMO' && (
                    <CheckCircle2 className="w-4 h-4 text-[#D4AF37] ml-auto mt-1" />
                  )}
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dedicated Automatic DEMO ACCOUNT AI Trade Journal (DEMO-only, permanent, zero mock data) */}
      {activeTradingAccount === 'DEMO' && <DemoAiJournalSection instruments={instruments} />}

      {/* TRADERS LIVE & CLOSED TRADE PERFORMANCE (Verified P&L Cards from Community Feed) */}
      {(() => {
        const sharedPosts = tradersPosts
          .filter((p) => p.category === 'TRADE_SHARE' && p.sharedTrade)
          .slice(0, 6);
        return (
          <section className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#302719] pb-2.5">
              <div>
                <h2 className="font-display text-base font-bold text-[#F5D76E]">
                  TRADERS LIVE &amp; CLOSED TRADE PERFORMANCE
                </h2>
                <p className="text-[11px] text-[#A6A6A6]">
                  Verified P&amp;L cards shared by AH TRADING members · Zero simulated entries
                </p>
              </div>
              {onOpenTraders && (
                <button
                  type="button"
                  onClick={onOpenTraders}
                  className="text-xs text-[#F5D76E] hover:text-[#FFD700] inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Open TRADERS Feed</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {sharedPosts.length === 0 ? (
              <div className="p-4 text-center text-xs text-[#A6A6A6]">
                No shared verified P&amp;L trade cards yet. Click Share on any Executed or Closed trade to publish to TRADERS!
              </div>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                {sharedPosts.map((post) => {
                  const liked = currentUserId ? post.likes.includes(currentUserId) : false;
                  return (
                    <div key={post.id} className="rounded-xl border border-[#302719] bg-[#080808] p-3 space-y-2.5">
                      <SharedTradeCardPreview
                        trade={post.sharedTrade!}
                        authorName={post.authorName}
                        authorUid={post.authorUid}
                        authorAvatarUrl={post.authorAvatarUrl}
                      />
                      {post.text && (
                        <div className="text-xs text-[#D4D4D4] px-1">{post.text}</div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#302719]/50 text-[11px] font-mono">
                        <button
                          type="button"
                          onClick={() => void handleToggleTradePostLike(post.id)}
                          className={`h-6 px-2 rounded border inline-flex items-center gap-1 cursor-pointer ${
                            liked
                              ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E]'
                              : 'border-[#302719] bg-[#0D0D0D] text-[#A6A6A6]'
                          }`}
                        >
                          <Heart className={`w-3 h-3 ${liked ? 'fill-[#D4AF37] text-[#D4AF37]' : ''}`} />
                          <span>{post.likes.length}</span>
                        </button>
                        <span className="inline-flex items-center gap-1 text-[#A6A6A6]">
                          <MessageCircle className="w-3 h-3 text-[#D4AF37]" />
                          <span>{post.comments.length}</span>
                        </span>
                        <form
                          onSubmit={(e) => void handleAddTradePostComment(post.id, e)}
                          className="flex-1 flex items-center gap-1.5 min-w-[160px]"
                        >
                          <input
                            type="text"
                            value={feedCommentInputs[post.id] || ''}
                            onChange={(e) =>
                              setFeedCommentInputs((prev) => ({ ...prev, [post.id]: e.target.value }))
                            }
                            placeholder="Add comment..."
                            className="flex-1 h-6 px-2 rounded bg-[#050505] border border-[#302719] text-[11px] text-[#F5F5F5]"
                          />
                          <button
                            type="submit"
                            className="h-6 px-2 rounded bg-[#D4AF37] text-[#050505] text-[10px] font-bold cursor-pointer"
                          >
                            Send
                          </button>
                        </form>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        );
      })()}

      {/* Recent Saved AI Setups */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-[#F5D76E]">
            Recent AI Trade Setups
          </h2>
          <button
            type="button"
            onClick={() => onOpenAssistant(instruments[0]?.symbol || 'XAUUSD')}
            className="text-xs text-[#F5D76E] hover:text-[#FFD700] inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Generate New Analysis</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {validSignals.length === 0 ? (
          <div className="border border-[#302719] bg-[#0D0D0D] rounded-lg p-5 sm:p-8 text-center">
            <p className="text-sm text-[#A6A6A6]">
              No AI trade setups recorded yet. Run a live technical analysis in AI Assistant or AI Analysis to plot verified Entry, SL, and TP levels on the chart.
            </p>
            <button
              type="button"
              onClick={() => onOpenAssistant('XAUUSD')}
              className="mt-4 h-9 px-4 rounded-md bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-semibold cursor-pointer"
            >
              Open AI Assistant
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {validSignals.slice(0, 4).map((sig) => (
              <SignalCard
                key={sig.id}
                signal={sig}
                onViewOnChart={onViewSignalOnChart}
                onEvaluateSignal={onEvaluateSignal}
              />
            ))}
          </div>
        )}
      </div>

      {/* Edit Executed Position SL/TP Modal */}
      {editingPos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleSavePositionSlTp}
            className="w-full max-w-sm rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-4 space-y-3 font-mono text-xs"
          >
            <div className="flex items-center justify-between border-b border-[#302719] pb-2">
              <span className="font-bold text-[#F5D76E]">
                Modify SL/TP · {editingPos.symbol} ({editingPos.direction})
              </span>
              <button
                type="button"
                onClick={() => setEditingPos(null)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] text-[#A6A6A6]">Stop Loss (optional, empty removes SL)</span>
              <input
                type="number"
                step="any"
                value={editSlInput}
                onChange={(e) => setEditSlInput(e.target.value)}
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#FF4D5A]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-[#A6A6A6]">Take Profit (optional, empty removes TP)</span>
              <input
                type="number"
                step="any"
                value={editTpInput}
                onChange={(e) => setEditTpInput(e.target.value)}
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#00D68F]"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#302719]">
              <button
                type="button"
                onClick={() => setEditingPos(null)}
                className="h-8 px-3 rounded border border-[#302719] text-[#A6A6A6] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyTradeId === editingPos.id}
                className="h-8 px-4 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer"
              >
                {busyTradeId === editingPos.id ? 'Saving...' : 'Update SL/TP'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modify Pending Order Modal */}
      {editingPending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleSavePendingOrder}
            className="w-full max-w-sm rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-4 space-y-3 font-mono text-xs"
          >
            <div className="flex items-center justify-between border-b border-[#302719] pb-2">
              <span className="font-bold text-[#F5D76E]">
                Modify {editingPending.orderKind.replace('_', ' ')} · {editingPending.symbol}
              </span>
              <button
                type="button"
                onClick={() => setEditingPending(null)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] text-[#A6A6A6]">Requested Entry Price</span>
              <input
                type="number"
                step="any"
                required
                value={pendingEntryInput}
                onChange={(e) => setPendingEntryInput(e.target.value)}
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-[#A6A6A6]">Stop Loss</span>
              <input
                type="number"
                step="any"
                value={pendingSlInput}
                onChange={(e) => setPendingSlInput(e.target.value)}
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#FF4D5A]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-[#A6A6A6]">Take Profit</span>
              <input
                type="number"
                step="any"
                value={pendingTpInput}
                onChange={(e) => setPendingTpInput(e.target.value)}
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#00D68F]"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#302719]">
              <button
                type="button"
                onClick={() => setEditingPending(null)}
                className="h-8 px-3 rounded border border-[#302719] text-[#A6A6A6] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyTradeId === editingPending.id}
                className="h-8 px-4 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer"
              >
                {busyTradeId === editingPending.id ? 'Updating...' : 'Save Order'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Trade / Pending / Closed Details Modal */}
      {detailModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-4 space-y-3 font-mono text-xs">
            <div className="flex items-center justify-between border-b border-[#302719] pb-2">
              <span className="font-bold text-[#F5D76E]">
                {detailModal.kind === 'POSITION'
                  ? `EXECUTED TRADE · ${detailModal.pos.symbol}`
                  : detailModal.kind === 'PENDING'
                  ? `PENDING ORDER · ${detailModal.order.symbol}`
                  : `CLOSED TRADE · ${detailModal.closed.symbol}`}
              </span>
              <button
                type="button"
                onClick={() => setDetailModal(null)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              {detailModal.kind === 'POSITION' && (
                <>
                  <div>ID: #{detailModal.pos.ticket || detailModal.pos.id}</div>
                  <div>Side: {detailModal.pos.direction} · {detailModal.pos.volume}L</div>
                  <div>Entry: {detailModal.pos.entryPrice}</div>
                  <div>Market: {detailModal.pos.currentPrice}</div>
                  <div>SL: {detailModal.pos.stopLoss ?? 'NONE'}</div>
                  <div>TP: {detailModal.pos.takeProfit ?? detailModal.pos.tp1 ?? 'NONE'}</div>
                  <div>Floating P&amp;L: ${detailModal.pos.unrealizedPnl.toFixed(2)}</div>
                  <div>Opened: {new Date(detailModal.pos.openedAt).toLocaleString()}</div>
                </>
              )}
              {detailModal.kind === 'PENDING' && (
                <>
                  <div>Order ID: #{detailModal.order.ticket || detailModal.order.id}</div>
                  <div>Type: {detailModal.order.orderKind.replace('_', ' ')}</div>
                  <div>Lot Size: {detailModal.order.volume}</div>
                  <div>Entry Price: {detailModal.order.entryPrice}</div>
                  <div>SL: {detailModal.order.stopLoss ?? 'NONE'}</div>
                  <div>TP: {detailModal.order.takeProfit ?? 'NONE'}</div>
                  <div>Status: {detailModal.order.status || 'PENDING'}</div>
                  <div>Created: {new Date(detailModal.order.createdAt).toLocaleString()}</div>
                </>
              )}
              {detailModal.kind === 'CLOSED' && (
                <>
                  <div>Trade ID: #{detailModal.closed.id}</div>
                  <div>Side: {detailModal.closed.direction === 'LONG' ? 'BUY' : 'SELL'} · {detailModal.closed.size}L</div>
                  <div>Entry: {detailModal.closed.entryPrice}</div>
                  <div>Exit: {detailModal.closed.exitPrice}</div>
                  <div>Duration: {calcTradeDuration(detailModal.closed.openedAt, detailModal.closed.closedAt)}</div>
                  <div>Realized P&amp;L: ${detailModal.closed.netPnlUsd.toFixed(2)}</div>
                  <div className="col-span-2">Close Reason: {detailModal.closed.exitReason}</div>
                  <div>Opened: {new Date(detailModal.closed.openedAt).toLocaleString()}</div>
                  <div>Closed: {new Date(detailModal.closed.closedAt).toLocaleString()}</div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Share P&L Card Modal */}
      <TradeShareCardModal
        trade={shareTrade}
        onClose={() => setShareTrade(null)}
        userDisplayName={userProfile?.displayName}
        userAhUid={userProfile?.ahUid}
        userAvatarUrl={userProfile?.avatarUrl}
      />
    </div>
  );
}
