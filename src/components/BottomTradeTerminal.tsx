import React, { useMemo, useState } from 'react';
import {
  Bell,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Edit3,
  Eye,
  Filter,
  LineChart,
  Lock,
  RefreshCw,
  Share2,
  Terminal,
  TrendingDown,
  TrendingUp,
  X,
  Zap,
} from 'lucide-react';
import type {
  JournalEntry,
  MarketInstrument,
  MarketQuote,
  PaperClosedTrade,
  PriceAlert,
  TerminalNotification,
  TradeSignal,
} from '../types/trading';
import type {
  OrderDirection,
  OrderExecutionKind,
  TradingAccountType,
  TradingOverviewResponse,
  UnifiedPendingOrder,
  UnifiedPosition,
} from '../types/mt5';
import { apiFetch } from '../lib/api';
import AssetLogo from './AssetLogo';
import TradeShareCardModal, { type ShareableTradeData } from './TradeShareCardModal';

interface BottomTradeTerminalProps {
  signals: TradeSignal[];
  journal: JournalEntry[];
  alerts: PriceAlert[];
  notifications: TerminalNotification[];
  open: boolean;
  onToggleOpen: () => void;
  onViewSignalOnChart: (sig: TradeSignal) => void;
  onEvaluateSignal: (id: string) => Promise<void>;
  onOpenAlertsPage: () => void;
  instruments?: MarketInstrument[];
  quotes?: MarketQuote[];
  selectedSymbol?: string;
  activeTradingAccount?: TradingAccountType;
  onActiveTradingAccountChange?: (mode: TradingAccountType) => void;
  tradingOverview?: TradingOverviewResponse | null;
  onTradingOverviewChange?: (ov: TradingOverviewResponse | null) => void;
  closedTrades?: PaperClosedTrade[];
}

type BottomTab =
  | 'positions'
  | 'pending'
  | 'history'
  | 'execute'
  | 'signals'
  | 'journal'
  | 'alerts'
  | 'notifications';

function calcDuration(openedAt: string, closedAt?: string | null): string {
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

export default function BottomTradeTerminal({
  signals,
  journal,
  alerts,
  notifications,
  open,
  onToggleOpen,
  onViewSignalOnChart,
  onEvaluateSignal,
  onOpenAlertsPage,
  instruments = [],
  quotes = [],
  selectedSymbol = 'XAUUSD',
  activeTradingAccount = 'DEMO',
  onActiveTradingAccountChange,
  tradingOverview,
  onTradingOverviewChange,
  closedTrades = [],
}: BottomTradeTerminalProps) {
  const [tab, setTab] = useState<BottomTab>('positions');
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null);
  const [shareTrade, setShareTrade] = useState<ShareableTradeData | null>(null);

  // Manual trade ticket state
  const [orderSymbol, setOrderSymbol] = useState<string>(selectedSymbol || 'XAUUSD');
  const [orderKind, setOrderKind] = useState<OrderExecutionKind>('MARKET');
  const [volumeInput, setVolumeInput] = useState('0.05');
  const [entryInput, setEntryInput] = useState('');
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [expiryMinutes, setExpiryMinutes] = useState('');
  const [submittingSide, setSubmittingSide] = useState<OrderDirection | null>(null);
  const [togglingAi, setTogglingAi] = useState(false);
  const [ticketFeedback, setTicketFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Edit Executed Position SL/TP or Partial Close
  const [editingPos, setEditingPos] = useState<UnifiedPosition | null>(null);
  const [partialPos, setPartialPos] = useState<UnifiedPosition | null>(null);
  const [partialVolInput, setPartialVolInput] = useState('');
  const [editSlInput, setEditSlInput] = useState('');
  const [editTpInput, setEditTpInput] = useState('');
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);

  // Modify Pending Order state (Entry price + SL + TP)
  const [editingPending, setEditingPending] = useState<UnifiedPendingOrder | null>(null);
  const [pendingEntryInput, setPendingEntryInput] = useState('');
  const [pendingSlInput, setPendingSlInput] = useState('');
  const [pendingTpInput, setPendingTpInput] = useState('');

  // Trade / Pending / Closed Details modal
  const [detailModal, setDetailModal] = useState<
    | { kind: 'POSITION'; pos: UnifiedPosition }
    | { kind: 'PENDING'; order: UnifiedPendingOrder }
    | { kind: 'CLOSED'; closed: PaperClosedTrade }
    | null
  >(null);

  // Closed Trades Filters (All, Profitable, Losing, BUY, SELL, Symbol, Date Range)
  const [closedResultFilter, setClosedResultFilter] = useState<'ALL' | 'PROFIT' | 'LOSS'>('ALL');
  const [closedSideFilter, setClosedSideFilter] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [closedSymbolFilter, setClosedSymbolFilter] = useState('');
  const [closedDateFrom, setClosedDateFrom] = useState('');
  const [closedDateTo, setClosedDateTo] = useState('');

  const validSignals = signals.filter((s): s is TradeSignal => Boolean(s && s.id));
  const activeAlerts = alerts.filter((a) => a.status === 'ACTIVE');

  const isReal = activeTradingAccount === 'REAL';
  const liveEnabled = Boolean(tradingOverview?.liveIntegrationEnabled);
  const realConnected = Boolean(tradingOverview?.real.connected);
  const realBlockedMsg = isReal
    ? !liveEnabled
      ? 'Live Exness MT5 connection is currently disabled by Admin. Switch to DEMO or configure bridge.'
      : !realConnected
      ? 'REAL Exness MT5 account not connected. Connect on Dashboard first (zero Demo fallback).'
      : null
    : null;

  const activeSnap = isReal
    ? realConnected
      ? tradingOverview?.real.snapshot
      : null
    : tradingOverview?.demo.snapshot;

  const openPositions = useMemo(() => activeSnap?.openPositions || [], [activeSnap]);
  const pendingOrders = useMemo(() => activeSnap?.pendingOrders || [], [activeSnap]);
  const aiAutoEnabled = isReal
    ? Boolean(tradingOverview?.real.aiAutoTradeEnabled)
    : Boolean(tradingOverview?.demo.aiAutoTradeEnabled);

  const currentQuote = useMemo(
    () => quotes.find((q) => q.symbol === orderSymbol),
    [quotes, orderSymbol]
  );

  const inferredDirection: OrderDirection | null = useMemo(() => {
    if (orderKind === 'BUY_LIMIT' || orderKind === 'BUY_STOP') return 'BUY';
    if (orderKind === 'SELL_LIMIT' || orderKind === 'SELL_STOP') return 'SELL';
    return null;
  }, [orderKind]);

  const filteredClosedTrades = useMemo(() => {
    const base = isReal ? [] : closedTrades;
    const symQ = closedSymbolFilter.trim().toUpperCase();
    const fromMs = closedDateFrom ? Date.parse(`${closedDateFrom}T00:00:00Z`) : NaN;
    const toMs = closedDateTo ? Date.parse(`${closedDateTo}T23:59:59Z`) : NaN;
    return base.filter((t) => {
      if (closedResultFilter === 'PROFIT' && t.netPnlUsd <= 0) return false;
      if (closedResultFilter === 'LOSS' && t.netPnlUsd >= 0) return false;
      const side = t.direction === 'LONG' ? 'BUY' : 'SELL';
      if (closedSideFilter !== 'ALL' && side !== closedSideFilter) return false;
      if (symQ && !t.symbol.toUpperCase().includes(symQ)) return false;
      const closeMs = Date.parse(t.closedAt);
      if (Number.isFinite(fromMs) && closeMs < fromMs) return false;
      if (Number.isFinite(toMs) && closeMs > toMs) return false;
      return true;
    });
  }, [closedDateFrom, closedDateTo, closedResultFilter, closedSideFilter, closedSymbolFilter, closedTrades, isReal]);

  const handleToggleAiAuto = async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setTicketFeedback({ ok: false, text: 'You are offline. Reconnect to change AI Auto Trade.' });
      return;
    }
    setTogglingAi(true);
    setTicketFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        '/api/trading/ai-auto-trade',
        {
          method: 'POST',
          body: JSON.stringify({
            accountType: activeTradingAccount,
            enabled: !aiAutoEnabled,
          }),
        }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
    } catch (err) {
      setTicketFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to toggle AI Auto Trade.',
      });
    } finally {
      setTogglingAi(false);
    }
  };

  const handleSubmitOrder = async (dir: OrderDirection) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setTicketFeedback({ ok: false, text: 'You are offline. Trading is disabled until connection returns.' });
      return;
    }
    if (realBlockedMsg) {
      setTicketFeedback({ ok: false, text: realBlockedMsg });
      return;
    }
    const vol = Number(volumeInput);
    if (!Number.isFinite(vol) || vol <= 0) {
      setTicketFeedback({ ok: false, text: 'Volume / lot size must be positive.' });
      return;
    }
    const effectiveDirection = inferredDirection || dir;
    const entryNum = orderKind !== 'MARKET' ? Number(entryInput) : undefined;
    if (orderKind !== 'MARKET' && (!Number.isFinite(entryNum as number) || (entryNum as number) <= 0)) {
      setTicketFeedback({ ok: false, text: `Trigger entry price is required for ${orderKind}.` });
      return;
    }

    setSubmittingSide(effectiveDirection);
    setTicketFeedback(null);
    try {
      const expiresAt =
        orderKind !== 'MARKET' && Number(expiryMinutes) > 0
          ? new Date(Date.now() + Number(expiryMinutes) * 60_000).toISOString()
          : null;
      const res = await apiFetch<{
        ok: boolean;
        overview?: TradingOverviewResponse;
      }>('/api/trading/order', {
        method: 'POST',
        body: JSON.stringify({
          accountType: activeTradingAccount,
          symbol: orderSymbol,
          orderKind,
          direction: effectiveDirection,
          volume: vol,
          ...(entryNum ? { entryPrice: entryNum } : {}),
          stopLoss: slInput.trim() ? Number(slInput) : null,
          takeProfit: tpInput.trim() ? Number(tpInput) : null,
          expiresAt,
          idempotencyKey: `term_${activeTradingAccount}_${orderSymbol}_${orderKind}_${effectiveDirection}_${Date.now()}`,
        }),
      });
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setTicketFeedback({
        ok: true,
        text: `${activeTradingAccount} ${orderKind} ${effectiveDirection} ${vol} ${orderSymbol} submitted.`,
      });
      setTab(orderKind === 'MARKET' ? 'positions' : 'pending');
    } catch (err) {
      setTicketFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Order rejected.',
      });
    } finally {
      setSubmittingSide(null);
    }
  };

  const handleSaveSlTp = async () => {
    if (!editingPos) return;
    setBusyRowId(editingPos.id);
    setTicketFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/positions/${encodeURIComponent(editingPos.id)}/sl-tp`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            accountType: editingPos.accountType,
            stopLoss: editSlInput.trim() === '' ? null : Number(editSlInput),
            takeProfit: editTpInput.trim() === '' ? null : Number(editTpInput),
          }),
        }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setTicketFeedback({
        ok: true,
        text: `Updated SL/TP for ${editingPos.symbol} #${editingPos.ticket || editingPos.id.slice(0, 8)}.`,
      });
      setEditingPos(null);
    } catch (err) {
      setTicketFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'SL/TP update failed.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  const handleSavePendingEdit = async () => {
    if (!editingPending) return;
    const nextEntry = pendingEntryInput.trim() ? Number(pendingEntryInput) : undefined;
    if (nextEntry !== undefined && (!Number.isFinite(nextEntry) || nextEntry <= 0)) {
      setTicketFeedback({ ok: false, text: 'Pending entry price must be positive.' });
      return;
    }
    setBusyRowId(editingPending.id);
    setTicketFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/pending/${encodeURIComponent(editingPending.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            accountType: editingPending.accountType,
            ...(nextEntry !== undefined ? { entryPrice: nextEntry } : {}),
            stopLoss: pendingSlInput.trim() === '' ? null : Number(pendingSlInput),
            takeProfit: pendingTpInput.trim() === '' ? null : Number(pendingTpInput),
          }),
        }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setTicketFeedback({
        ok: true,
        text: `Modified pending ${editingPending.orderKind.replace('_', ' ')} for ${editingPending.symbol}.`,
      });
      setEditingPending(null);
    } catch (err) {
      setTicketFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Pending order modification rejected.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  const handleClosePosition = async (pos: UnifiedPosition) => {
    setBusyRowId(pos.id);
    setTicketFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/positions/${encodeURIComponent(pos.id)}/close`,
        {
          method: 'POST',
          body: JSON.stringify({ accountType: pos.accountType }),
        }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setConfirmCloseId(null);
      setTicketFeedback({ ok: true, text: `Closed ${pos.direction} ${pos.volume} ${pos.symbol}.` });
    } catch (err) {
      setTicketFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Close position failed.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  const handlePartialCloseSubmit = async () => {
    if (!partialPos) return;
    const vol = Number(partialVolInput);
    if (!Number.isFinite(vol) || vol <= 0) {
      setTicketFeedback({ ok: false, text: 'Enter a valid partial close volume.' });
      return;
    }
    setBusyRowId(partialPos.id);
    setTicketFeedback(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        message?: string;
        overview?: TradingOverviewResponse;
      }>(`/api/trading/positions/${encodeURIComponent(partialPos.id)}/partial-close`, {
        method: 'POST',
        body: JSON.stringify({
          accountType: partialPos.accountType,
          volume: vol,
        }),
      });
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setTicketFeedback({
        ok: true,
        text: res.message || `Partial close confirmed: ${vol} ${partialPos.symbol}.`,
      });
      setPartialPos(null);
      setPartialVolInput('');
    } catch (err) {
      setTicketFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Partial close rejected by broker/server.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  const handleCancelPending = async (orderId: string, accountType: TradingAccountType) => {
    setBusyRowId(orderId);
    setTicketFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; overview?: TradingOverviewResponse }>(
        `/api/trading/pending/${encodeURIComponent(orderId)}?accountType=${encodeURIComponent(accountType)}`,
        { method: 'DELETE' }
      );
      if (res.overview) onTradingOverviewChange?.(res.overview);
      else onTradingOverviewChange?.(null);
      setTicketFeedback({ ok: true, text: 'Pending order cancelled.' });
    } catch (err) {
      setTicketFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Cancel pending order failed.',
      });
    } finally {
      setBusyRowId(null);
    }
  };

  const openShareForPosition = (p: UnifiedPosition) => {
    const inst = instruments.find((i) => i.symbol === p.symbol);
    setShareTrade({
      tradeId: p.ticket || p.id,
      accountType: p.accountType,
      symbol: p.symbol,
      direction: p.direction,
      entryPrice: p.entryPrice,
      currentPrice: p.currentPrice,
      stopLoss: p.stopLoss,
      takeProfit: p.takeProfit,
      lotSize: p.volume,
      pnlUsd: p.unrealizedPnl,
      isClosed: false,
      openedAt: p.openedAt,
      decimals: inst?.decimals,
    });
  };

  const openShareForClosed = (t: PaperClosedTrade) => {
    const inst = instruments.find((i) => i.symbol === t.symbol);
    setShareTrade({
      tradeId: t.id,
      accountType: 'DEMO',
      symbol: t.symbol,
      direction: t.direction === 'LONG' ? 'BUY' : 'SELL',
      entryPrice: t.entryPrice,
      exitPrice: t.exitPrice,
      stopLoss: t.stopLoss > 0 ? t.stopLoss : null,
      takeProfit: t.tp1 > 0 ? t.tp1 : null,
      lotSize: t.size,
      pnlUsd: t.netPnlUsd,
      isClosed: true,
      openedAt: t.openedAt,
      closedAt: t.closedAt,
      closeReason: t.exitReason,
      decimals: inst?.decimals,
    });
  };

  return (
    <div className="bg-[#0D0D0D] border-t border-[#302719] shrink-0">
      {/* Terminal Header Strip */}
      <div className="min-h-8 px-2 sm:px-3 py-1 flex items-center justify-between gap-2 overflow-x-auto flex-nowrap md:flex-wrap md:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border-b border-[#302719]">
        <div className="flex items-center gap-1 overflow-x-auto shrink-0 md:shrink [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Terminal className="w-3.5 h-3.5 text-[#D4AF37] mr-1 shrink-0" />
          {(
            [
              ['positions', `EXECUTED TRADES (${openPositions.length})`],
              ['pending', `PENDING ORDERS (${pendingOrders.length})`],
              ['history', `CLOSED TRADES (${isReal ? 0 : closedTrades.length})`],
              ['execute', 'NEW ORDER'],
              ['signals', `Signals (${validSignals.length})`],
              ['journal', `Journal (${journal.length})`],
              ['alerts', `Alerts (${activeAlerts.length})`],
              ['notifications', `Alerts Log (${notifications.length})`],
            ] as Array<[BottomTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                if (!open) onToggleOpen();
              }}
              className={`h-6 px-2.5 rounded text-[11px] font-mono whitespace-nowrap cursor-pointer ${
                tab === id && open
                  ? id === 'execute'
                    ? 'bg-[#D4AF37] text-[#050505] font-bold'
                    : 'bg-[#1A1710] text-[#F5D76E] border border-[#D4AF37]/60 font-bold'
                  : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex rounded border border-[#302719] bg-[#050505] p-0.5 font-mono text-[10px]">
            <button
              type="button"
              onClick={() => onActiveTradingAccountChange?.('DEMO')}
              className={`px-2 py-0.5 rounded cursor-pointer font-bold ${
                activeTradingAccount === 'DEMO'
                  ? 'bg-[#D4AF37] text-[#050505]'
                  : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              DEMO
            </button>
            <button
              type="button"
              onClick={() => onActiveTradingAccountChange?.('REAL')}
              className={`px-2 py-0.5 rounded cursor-pointer font-bold inline-flex items-center gap-1 ${
                activeTradingAccount === 'REAL'
                  ? realBlockedMsg
                    ? 'bg-[#FF4D5A]/20 text-[#FF4D5A]'
                    : 'bg-[#00D68F] text-[#050505]'
                  : 'text-[#A6A6A6] hover:text-[#F5F5F5]'
              }`}
            >
              {(!liveEnabled || !realConnected) && <Lock className="w-2.5 h-2.5" />}
              <span>REAL</span>
            </button>
          </div>

          <button
            type="button"
            disabled={togglingAi}
            onClick={() => void handleToggleAiAuto()}
            className={`h-6 px-2 rounded border font-mono text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer ${
              aiAutoEnabled
                ? 'border-[#00D68F]/60 bg-[#00D68F] text-[#050505]'
                : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
            }`}
          >
            <Bot className="w-3 h-3" />
            <span>AI AUTO {aiAutoEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleOpen}
            title={open ? 'Collapse Trade Terminal' : 'Expand Trade Terminal'}
            className="h-6 px-2 rounded hover:bg-[#1A1710] text-[#A6A6A6] hover:text-[#F5D76E] flex items-center gap-1 text-[11px] font-mono cursor-pointer shrink-0"
          >
            <span>{open ? 'Hide' : 'Terminal'}</span>
            {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Collapsible Body */}
      {open && (
        <div className="h-64 max-h-[42vh] overflow-auto bg-[#050505] text-xs">
          {ticketFeedback && (
            <div
              className={`mx-3 mt-2 px-3 py-1.5 rounded border font-mono text-[11px] flex items-center justify-between ${
                ticketFeedback.ok
                  ? 'border-[#00D68F]/50 bg-[#071D15] text-[#00D68F]'
                  : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
              }`}
            >
              <span>{ticketFeedback.text}</span>
              <button type="button" onClick={() => setTicketFeedback(null)} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {tab === 'execute' && (
            <div className="p-3 space-y-2.5">
              {realBlockedMsg && (
                <div className="p-2 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] font-mono text-[11px]">
                  {realBlockedMsg}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-8 gap-2 font-mono text-[11px] items-end">
                <label className="space-y-1">
                  <span className="text-[10px] text-[#A6A6A6]">Symbol</span>
                  <select
                    value={orderSymbol}
                    onChange={(e) => setOrderSymbol(e.target.value)}
                    className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  >
                    {(instruments.length > 0
                      ? instruments
                      : [{ symbol: selectedSymbol || 'XAUUSD', name: 'Gold' } as MarketInstrument]
                    ).map((inst) => (
                      <option key={inst.symbol} value={inst.symbol}>
                        {inst.symbol}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[10px] text-[#A6A6A6]">Order Type</span>
                  <select
                    value={orderKind}
                    onChange={(e) => setOrderKind(e.target.value as OrderExecutionKind)}
                    className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  >
                    <option value="MARKET">Market Execution</option>
                    <option value="BUY_LIMIT">Buy Limit</option>
                    <option value="SELL_LIMIT">Sell Limit</option>
                    <option value="BUY_STOP">Buy Stop</option>
                    <option value="SELL_STOP">Sell Stop</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[10px] text-[#A6A6A6]">Lots / Vol</span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={volumeInput}
                    onChange={(e) => setVolumeInput(e.target.value)}
                    className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  />
                </label>

                {orderKind !== 'MARKET' && (
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#F5D76E]">Trigger Entry Price</span>
                    <input
                      type="number"
                      step="any"
                      value={entryInput}
                      onChange={(e) => setEntryInput(e.target.value)}
                      placeholder={currentQuote ? String(currentQuote.price) : 'Price'}
                      className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#D4AF37]/60 text-[#F5F5F5]"
                    />
                  </label>
                )}

                <label className="space-y-1">
                  <span className="text-[10px] text-[#FF4D5A]">Stop Loss</span>
                  <input
                    type="number"
                    step="any"
                    value={slInput}
                    onChange={(e) => setSlInput(e.target.value)}
                    placeholder="Optional"
                    className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[10px] text-[#00D68F]">Take Profit</span>
                  <input
                    type="number"
                    step="any"
                    value={tpInput}
                    onChange={(e) => setTpInput(e.target.value)}
                    placeholder="Optional"
                    className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  />
                </label>

                {orderKind !== 'MARKET' && (
                  <label className="space-y-1">
                    <span className="text-[10px] text-[#A6A6A6]">Expiry (min)</span>
                    <input
                      type="number"
                      min="1"
                      value={expiryMinutes}
                      onChange={(e) => setExpiryMinutes(e.target.value)}
                      placeholder="GTC"
                      className="w-full h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                    />
                  </label>
                )}

                <div className="col-span-2 flex items-center gap-2">
                  {inferredDirection === null || inferredDirection === 'SELL' ? (
                    <button
                      type="button"
                      disabled={Boolean(realBlockedMsg) || submittingSide !== null}
                      onClick={() => void handleSubmitOrder('SELL')}
                      className="flex-1 h-8 px-3 rounded bg-[#FF4D5A] hover:bg-[#FF6470] text-white font-bold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45"
                    >
                      <TrendingDown className="w-3.5 h-3.5" />
                      <span>
                        {submittingSide === 'SELL'
                          ? 'Sending...'
                          : orderKind === 'MARKET'
                          ? `SELL ${currentQuote ? currentQuote.bid || currentQuote.price : ''}`
                          : orderKind.replace('_', ' ')}
                      </span>
                    </button>
                  ) : null}

                  {inferredDirection === null || inferredDirection === 'BUY' ? (
                    <button
                      type="button"
                      disabled={Boolean(realBlockedMsg) || submittingSide !== null}
                      onClick={() => void handleSubmitOrder('BUY')}
                      className="flex-1 h-8 px-3 rounded bg-[#00D68F] hover:bg-[#00F0A0] text-[#050505] font-bold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45"
                    >
                      <TrendingUp className="w-3.5 h-3.5" />
                      <span>
                        {submittingSide === 'BUY'
                          ? 'Sending...'
                          : orderKind === 'MARKET'
                          ? `BUY ${currentQuote ? currentQuote.ask || currentQuote.price : ''}`
                          : orderKind.replace('_', ' ')}
                      </span>
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-[#A6A6A6]">
                <span>
                  Target: <strong className="text-[#F5D76E]">{activeTradingAccount}</strong>
                </span>
                {activeSnap && (
                  <>
                    <span>Balance: ${activeSnap.balance.toFixed(2)}</span>
                    <span>Equity: ${activeSnap.equity.toFixed(2)}</span>
                    <span>Free Margin: ${activeSnap.freeMargin.toFixed(2)}</span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* 1. EXECUTED TRADES SECTION */}
          {tab === 'positions' && (
            <div className="space-y-2">
              {editingPos && (
                <div className="mx-3 mt-2 p-2.5 rounded border border-[#D4AF37] bg-[#0D0D0D] flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  <span className="text-[#F5D76E] font-bold">
                    Modify SL/TP · {editingPos.symbol} #{editingPos.ticket || editingPos.id.slice(0, 8)}
                  </span>
                  <input
                    type="number"
                    step="any"
                    value={editSlInput}
                    onChange={(e) => setEditSlInput(e.target.value)}
                    placeholder="Stop Loss (blank=remove)"
                    className="h-7 w-36 px-2 rounded bg-[#050505] border border-[#FF4D5A]/60 text-[#F5F5F5]"
                  />
                  <input
                    type="number"
                    step="any"
                    value={editTpInput}
                    onChange={(e) => setEditTpInput(e.target.value)}
                    placeholder="Take Profit (blank=remove)"
                    className="h-7 w-36 px-2 rounded bg-[#050505] border border-[#00D68F]/60 text-[#F5F5F5]"
                  />
                  <button
                    type="button"
                    disabled={busyRowId === editingPos.id}
                    onClick={() => void handleSaveSlTp()}
                    className="h-7 px-3 rounded bg-[#00D68F] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    <span>Save SL/TP</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingPos(null)}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {partialPos && (
                <div className="mx-3 mt-2 p-2.5 rounded border border-[#D4AF37] bg-[#0D0D0D] flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  <span className="text-[#F5D76E] font-bold">
                    Partial Close · {partialPos.symbol} (Open: {partialPos.volume})
                  </span>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    max={partialPos.volume}
                    value={partialVolInput}
                    onChange={(e) => setPartialVolInput(e.target.value)}
                    placeholder="Volume to close"
                    className="h-7 w-32 px-2 rounded bg-[#050505] border border-[#D4AF37]/60 text-[#F5F5F5]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setPartialVolInput(String(Number((partialPos.volume * 0.5).toFixed(4))))
                    }
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#F5D76E] cursor-pointer"
                  >
                    50%
                  </button>
                  <button
                    type="button"
                    disabled={busyRowId === partialPos.id}
                    onClick={() => void handlePartialCloseSubmit()}
                    className="h-7 px-3 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer disabled:opacity-50"
                  >
                    Confirm Close
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPartialPos(null);
                      setPartialVolInput('');
                    }}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {openPositions.length === 0 ? (
                <div className="py-8 text-center text-[#A6A6A6] font-sans">
                  {realBlockedMsg
                    ? realBlockedMsg
                    : `No executed open trades in ${activeTradingAccount}. Place an order via NEW ORDER or ON TAP TRADE.`}
                </div>
              ) : (
                <>
                  {/* Desktop Table */}
                  <table className="hidden md:table w-full text-left border-collapse font-mono text-[11px]">
                    <thead className="sticky top-0 bg-[#0D0D0D] border-b border-[#302719] text-[#A6A6A6]">
                      <tr>
                        <th className="py-1.5 px-3">Trade ID / Opened</th>
                        <th className="py-1.5 px-2">Symbol</th>
                        <th className="py-1.5 px-2">Side</th>
                        <th className="py-1.5 px-2 text-right">Lot Size</th>
                        <th className="py-1.5 px-2 text-right">Entry</th>
                        <th className="py-1.5 px-2 text-right">Market</th>
                        <th className="py-1.5 px-2 text-right">SL</th>
                        <th className="py-1.5 px-2 text-right">TP</th>
                        <th className="py-1.5 px-2 text-right">Floating P&amp;L</th>
                        <th className="py-1.5 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {openPositions.map((p) => (
                        <tr key={p.id} className="hover:bg-[#111111]">
                          <td className="py-1.5 px-3">
                            <div className="text-[#F5D76E] font-bold">#{p.ticket || p.id.slice(0, 8)}</div>
                            <div className="text-[10px] text-[#A6A6A6]">
                              {new Date(p.openedAt).toLocaleString()}
                            </div>
                          </td>
                          <td className="py-1.5 px-2 font-semibold text-[#F5F5F5]">
                            <div className="inline-flex items-center gap-1.5">
                              <AssetLogo symbol={p.symbol} size="xs" />
                              <span>{p.symbol}</span>
                              {p.source === 'ON_TAP' && <Zap className="w-2.5 h-2.5 text-[#D4AF37]" />}
                              {p.source === 'AI_AUTO' && <Bot className="w-2.5 h-2.5 text-[#D4AF37]" />}
                            </div>
                          </td>
                          <td className={`py-1.5 px-2 font-bold ${p.direction === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {p.direction}
                          </td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">{p.volume}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#F5D76E]">{p.entryPrice}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">{p.currentPrice}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#FF4D5A]">
                            {p.stopLoss ?? '—'}
                          </td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#00D68F]">
                            {p.takeProfit ?? '—'}
                          </td>
                          <td
                            className={`py-1.5 px-2 text-right tabular-nums font-bold ${
                              p.unrealizedPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                            }`}
                          >
                            {p.unrealizedPnl >= 0 ? '+' : '-'}${Math.abs(p.unrealizedPnl).toFixed(2)}
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setDetailModal({ kind: 'POSITION', pos: p })}
                                title="View Trade Details"
                                className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setPartialPos(null);
                                  setEditingPos(p);
                                  setEditSlInput(p.stopLoss !== null ? String(p.stopLoss) : '');
                                  setEditTpInput(p.takeProfit !== null ? String(p.takeProfit) : '');
                                }}
                                className="px-2 py-0.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                <span>SL/TP</span>
                              </button>
                              {p.partialCloseSupported !== false && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingPos(null);
                                    setPartialPos(p);
                                    setPartialVolInput(String(Number((p.volume * 0.5).toFixed(4))));
                                  }}
                                  className="px-2 py-0.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#2A2315] text-[#F5D76E] cursor-pointer"
                                >
                                  Partial
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openShareForPosition(p)}
                                title="Share P&L Card"
                                className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] hover:bg-[#2A2315] text-[#F5D76E] inline-flex items-center cursor-pointer"
                              >
                                <Share2 className="w-3 h-3" />
                              </button>
                              {confirmCloseId === p.id ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyRowId === p.id}
                                    onClick={() => void handleClosePosition(p)}
                                    className="px-2 py-0.5 rounded bg-[#FF4D5A] text-white font-bold cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmCloseId(null)}
                                    className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmCloseId(p.id)}
                                  className="px-2 py-0.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] cursor-pointer"
                                >
                                  Close
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* Mobile Responsive Cards */}
                  <div className="md:hidden p-2 space-y-2 font-mono">
                    {openPositions.map((p) => (
                      <div key={p.id} className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <AssetLogo symbol={p.symbol} size="xs" />
                            <span className="font-bold text-[#F5F5F5]">{p.symbol}</span>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${p.direction === 'BUY' ? 'bg-[#00D68F]/15 text-[#00D68F]' : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'}`}>
                              {p.direction} {p.volume}L
                            </span>
                          </div>
                          <span className={`font-bold tabular-nums ${p.unrealizedPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {p.unrealizedPnl >= 0 ? '+' : '-'}${Math.abs(p.unrealizedPnl).toFixed(2)}
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-1 text-[10px]">
                          <div><span className="text-[#A6A6A6]">Entry:</span> <span className="text-[#F5D76E]">{p.entryPrice}</span></div>
                          <div><span className="text-[#A6A6A6]">Now:</span> <span className="text-[#F5F5F5]">{p.currentPrice}</span></div>
                          <div><span className="text-[#A6A6A6]">SL:</span> <span className="text-[#FF4D5A]">{p.stopLoss ?? '—'}</span></div>
                          <div><span className="text-[#A6A6A6]">TP:</span> <span className="text-[#00D68F]">{p.takeProfit ?? '—'}</span></div>
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-[#A6A6A6]">
                          <span>#{p.ticket || p.id.slice(0, 8)}</span>
                          <span>{new Date(p.openedAt).toLocaleTimeString()}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          <button type="button" onClick={() => { setPartialPos(null); setEditingPos(p); setEditSlInput(p.stopLoss !== null ? String(p.stopLoss) : ''); setEditTpInput(p.takeProfit !== null ? String(p.takeProfit) : ''); }} className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#F5D76E] text-[10px] cursor-pointer">Modify SL/TP</button>
                          <button type="button" onClick={() => openShareForPosition(p)} className="h-7 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E] text-[10px] cursor-pointer">Share P&amp;L</button>
                          <button type="button" onClick={() => setDetailModal({ kind: 'POSITION', pos: p })} className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#F5F5F5] text-[10px] cursor-pointer">Details</button>
                          <button type="button" disabled={busyRowId === p.id} onClick={() => void handleClosePosition(p)} className="h-7 px-2 rounded bg-[#FF4D5A]/20 border border-[#FF4D5A]/50 text-[#FF4D5A] text-[10px] font-bold ml-auto cursor-pointer">Close</button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 2. PENDING ORDERS SECTION */}
          {tab === 'pending' && (
            <div className="space-y-2">
              {editingPending && (
                <div className="mx-3 mt-2 p-2.5 rounded border border-[#D4AF37] bg-[#0D0D0D] flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  <span className="text-[#F5D76E] font-bold">
                    Modify Pending · {editingPending.symbol} ({editingPending.orderKind.replace('_', ' ')})
                  </span>
                  <input
                    type="number"
                    step="any"
                    value={pendingEntryInput}
                    onChange={(e) => setPendingEntryInput(e.target.value)}
                    placeholder="Entry Price"
                    className="h-7 w-32 px-2 rounded bg-[#050505] border border-[#D4AF37]/70 text-[#F5F5F5]"
                  />
                  <input
                    type="number"
                    step="any"
                    value={pendingSlInput}
                    onChange={(e) => setPendingSlInput(e.target.value)}
                    placeholder="Stop Loss"
                    className="h-7 w-32 px-2 rounded bg-[#050505] border border-[#FF4D5A]/60 text-[#F5F5F5]"
                  />
                  <input
                    type="number"
                    step="any"
                    value={pendingTpInput}
                    onChange={(e) => setPendingTpInput(e.target.value)}
                    placeholder="Take Profit"
                    className="h-7 w-32 px-2 rounded bg-[#050505] border border-[#00D68F]/60 text-[#F5F5F5]"
                  />
                  <button
                    type="button"
                    disabled={busyRowId === editingPending.id}
                    onClick={() => void handleSavePendingEdit()}
                    className="h-7 px-3 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    <span>Save Order</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingPending(null)}
                    className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {pendingOrders.length === 0 ? (
                <div className="py-8 text-center text-[#A6A6A6] font-sans">
                  No active Pending Orders (Buy/Sell Limit or Buy/Sell Stop) in {activeTradingAccount}. Triggered orders move automatically into EXECUTED TRADES.
                </div>
              ) : (
                <>
                  <table className="hidden md:table w-full text-left border-collapse font-mono text-[11px]">
                    <thead className="sticky top-0 bg-[#0D0D0D] border-b border-[#302719] text-[#A6A6A6]">
                      <tr>
                        <th className="py-1.5 px-3">Order ID / Created</th>
                        <th className="py-1.5 px-2">Symbol</th>
                        <th className="py-1.5 px-2">Order Type</th>
                        <th className="py-1.5 px-2 text-right">Lot Size</th>
                        <th className="py-1.5 px-2 text-right">Entry Price</th>
                        <th className="py-1.5 px-2 text-right">Market</th>
                        <th className="py-1.5 px-2 text-right">SL</th>
                        <th className="py-1.5 px-2 text-right">TP</th>
                        <th className="py-1.5 px-2">Status</th>
                        <th className="py-1.5 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {pendingOrders.map((o) => (
                        <tr key={o.id} className="hover:bg-[#111111]">
                          <td className="py-1.5 px-3">
                            <div className="text-[#F5D76E] font-bold">#{o.ticket || o.id.slice(0, 8)}</div>
                            <div className="text-[10px] text-[#A6A6A6]">
                              {new Date(o.createdAt).toLocaleString()}
                            </div>
                          </td>
                          <td className="py-1.5 px-2 font-semibold text-[#F5F5F5]">
                            <div className="inline-flex items-center gap-1.5">
                              <AssetLogo symbol={o.symbol} size="xs" />
                              <span>{o.symbol}</span>
                            </div>
                          </td>
                          <td className={`py-1.5 px-2 font-bold ${o.direction === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {o.orderKind.replace('_', ' ')}
                          </td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">{o.volume}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#F5D76E]">{o.entryPrice}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#A6A6A6]">{o.currentPrice}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#FF4D5A]">{o.stopLoss ?? '—'}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-[#00D68F]">{o.takeProfit ?? '—'}</td>
                          <td className="py-1.5 px-2">
                            <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] text-[#F5D76E] text-[9px] font-bold">
                              {o.status || 'PENDING'}
                            </span>
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setDetailModal({ kind: 'PENDING', order: o })}
                                title="View Order Details"
                                className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPending(o);
                                  setPendingEntryInput(String(o.entryPrice));
                                  setPendingSlInput(o.stopLoss !== null ? String(o.stopLoss) : '');
                                  setPendingTpInput(o.takeProfit !== null ? String(o.takeProfit) : '');
                                }}
                                className="px-2 py-0.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] cursor-pointer"
                              >
                                Modify
                              </button>
                              <button
                                type="button"
                                disabled={busyRowId === o.id}
                                onClick={() => void handleCancelPending(o.id, o.accountType)}
                                className="px-2 py-0.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] cursor-pointer"
                              >
                                {busyRowId === o.id ? '...' : 'Cancel'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* Mobile Pending Cards */}
                  <div className="md:hidden p-2 space-y-2 font-mono">
                    {pendingOrders.map((o) => (
                      <div key={o.id} className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <AssetLogo symbol={o.symbol} size="xs" />
                            <span className="font-bold text-[#F5F5F5]">{o.symbol}</span>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${o.direction === 'BUY' ? 'bg-[#00D68F]/15 text-[#00D68F]' : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'}`}>
                              {o.orderKind.replace('_', ' ')} · {o.volume}L
                            </span>
                          </div>
                          <span className="text-[10px] text-[#F5D76E] font-bold">{o.status || 'PENDING'}</span>
                        </div>
                        <div className="grid grid-cols-4 gap-1 text-[10px]">
                          <div><span className="text-[#A6A6A6]">Req:</span> <span className="text-[#F5D76E]">{o.entryPrice}</span></div>
                          <div><span className="text-[#A6A6A6]">Now:</span> <span className="text-[#F5F5F5]">{o.currentPrice}</span></div>
                          <div><span className="text-[#A6A6A6]">SL:</span> <span className="text-[#FF4D5A]">{o.stopLoss ?? '—'}</span></div>
                          <div><span className="text-[#A6A6A6]">TP:</span> <span className="text-[#00D68F]">{o.takeProfit ?? '—'}</span></div>
                        </div>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          <button type="button" onClick={() => { setEditingPending(o); setPendingEntryInput(String(o.entryPrice)); setPendingSlInput(o.stopLoss !== null ? String(o.stopLoss) : ''); setPendingTpInput(o.takeProfit !== null ? String(o.takeProfit) : ''); }} className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#F5D76E] text-[10px] cursor-pointer">Modify Order</button>
                          <button type="button" onClick={() => setDetailModal({ kind: 'PENDING', order: o })} className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#F5F5F5] text-[10px] cursor-pointer">Details</button>
                          <button type="button" disabled={busyRowId === o.id} onClick={() => void handleCancelPending(o.id, o.accountType)} className="h-7 px-2 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] ml-auto cursor-pointer">Cancel</button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 3. CLOSED TRADES SECTION */}
          {tab === 'history' && (
            <div className="space-y-2">
              <div className="px-3 py-2 border-b border-[#302719] bg-[#0A0A0A] flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                <Filter className="w-3 h-3 text-[#D4AF37]" />
                {(['ALL', 'PROFIT', 'LOSS'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setClosedResultFilter(r)}
                    className={`h-6 px-2 rounded border cursor-pointer ${
                      closedResultFilter === r
                        ? 'border-[#D4AF37] bg-[#D4AF37] text-[#050505] font-bold'
                        : 'border-[#302719] bg-[#111111] text-[#A6A6A6]'
                    }`}
                  >
                    {r === 'ALL' ? 'All' : r === 'PROFIT' ? 'Profitable' : 'Losing'}
                  </button>
                ))}
                {(['ALL', 'BUY', 'SELL'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setClosedSideFilter(s)}
                    className={`h-6 px-2 rounded border cursor-pointer ${
                      closedSideFilter === s
                        ? 'border-[#D4AF37] bg-[#1A1710] text-[#F5D76E] font-bold'
                        : 'border-[#302719] bg-[#111111] text-[#A6A6A6]'
                    }`}
                  >
                    {s === 'ALL' ? 'All Sides' : s}
                  </button>
                ))}
                <input
                  type="text"
                  value={closedSymbolFilter}
                  onChange={(e) => setClosedSymbolFilter(e.target.value)}
                  placeholder="Symbol..."
                  className="h-6 w-24 px-2 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
                <input
                  type="date"
                  value={closedDateFrom}
                  onChange={(e) => setClosedDateFrom(e.target.value)}
                  title="From Date"
                  className="h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
                <input
                  type="date"
                  value={closedDateTo}
                  onChange={(e) => setClosedDateTo(e.target.value)}
                  title="To Date"
                  className="h-6 px-1.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
                />
                {(closedResultFilter !== 'ALL' || closedSideFilter !== 'ALL' || closedSymbolFilter || closedDateFrom || closedDateTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setClosedResultFilter('ALL');
                      setClosedSideFilter('ALL');
                      setClosedSymbolFilter('');
                      setClosedDateFrom('');
                      setClosedDateTo('');
                    }}
                    className="h-6 px-2 rounded border border-[#302719] text-[#F5D76E] cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>

              {isReal ? (
                <div className="py-8 px-4 text-center text-[#A6A6A6] font-sans">
                  Real Exness MT5 closed deals appear only when synced directly from your broker MT5 history.
                </div>
              ) : filteredClosedTrades.length === 0 ? (
                <div className="py-8 text-center text-[#A6A6A6] font-sans">
                  No closed trades match the current filters.
                </div>
              ) : (
                <>
                  <table className="hidden md:table w-full text-left border-collapse font-mono text-[11px]">
                    <thead className="sticky top-0 bg-[#0D0D0D] border-b border-[#302719] text-[#A6A6A6]">
                      <tr>
                        <th className="py-1.5 px-3">Trade ID / Timestamps</th>
                        <th className="py-1.5 px-2">Symbol / Side</th>
                        <th className="py-1.5 px-2 text-right">Entry → Exit</th>
                        <th className="py-1.5 px-2">Duration</th>
                        <th className="py-1.5 px-2">Closing Reason</th>
                        <th className="py-1.5 px-2 text-right">Realized P&amp;L</th>
                        <th className="py-1.5 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]/60">
                      {filteredClosedTrades.slice(0, 60).map((t) => {
                        const inst = instruments.find((i) => i.symbol === t.symbol);
                        const d = inst?.decimals ?? 4;
                        const dur = calcDuration(t.openedAt, t.closedAt);
                        return (
                          <tr key={t.id} className="hover:bg-[#111111]">
                            <td className="py-1.5 px-3 whitespace-nowrap">
                              <div className="text-[#F5D76E] font-bold">#{t.id.slice(0, 8).toUpperCase()}</div>
                              <div className="text-[10px] text-[#A6A6A6]">
                                {new Date(t.openedAt).toLocaleString()} → {new Date(t.closedAt).toLocaleTimeString()}
                              </div>
                            </td>
                            <td className="py-1.5 px-2">
                              <div className="inline-flex items-center gap-1.5 font-semibold text-[#F5F5F5]">
                                <AssetLogo symbol={t.symbol} size="xs" />
                                <span>{t.symbol}</span>
                              </div>
                              <div className={`text-[10px] font-bold ${t.direction === 'LONG' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                                {t.direction === 'LONG' ? 'BUY' : 'SELL'} · {t.size}L
                              </div>
                            </td>
                            <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">
                              <span className="text-[#F5D76E]">{t.entryPrice.toFixed(d)}</span> → {t.exitPrice.toFixed(d)}
                            </td>
                            <td className="py-1.5 px-2 text-[#A6A6A6]">{dur}</td>
                            <td className="py-1.5 px-2 text-[#A6A6A6]">{t.exitReason}</td>
                            <td
                              className={`py-1.5 px-2 text-right tabular-nums font-bold ${
                                t.netPnlUsd > 0 ? 'text-[#00D68F]' : t.netPnlUsd < 0 ? 'text-[#FF4D5A]' : 'text-[#F5D76E]'
                              }`}
                            >
                              {t.netPnlUsd >= 0 ? '+' : '-'}${Math.abs(t.netPnlUsd).toFixed(2)} ({t.rMultiple >= 0 ? '+' : ''}
                              {t.rMultiple}R)
                            </td>
                            <td className="py-1.5 px-3 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setDetailModal({ kind: 'CLOSED', closed: t })}
                                  title="View Trade Details"
                                  className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#141414] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openShareForClosed(t)}
                                  className="px-2 py-0.5 rounded border border-[#D4AF37]/50 bg-[#1A1710] hover:bg-[#2A2315] text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Share2 className="w-3 h-3" />
                                  <span>Share</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>

                  {/* Mobile Closed Cards */}
                  <div className="md:hidden p-2 space-y-2 font-mono">
                    {filteredClosedTrades.slice(0, 40).map((t) => {
                      const inst = instruments.find((i) => i.symbol === t.symbol);
                      const d = inst?.decimals ?? 4;
                      return (
                        <div key={t.id} className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-2.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <AssetLogo symbol={t.symbol} size="xs" />
                              <span className="font-bold text-[#F5F5F5]">{t.symbol}</span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${t.direction === 'LONG' ? 'bg-[#00D68F]/15 text-[#00D68F]' : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'}`}>
                                {t.direction === 'LONG' ? 'BUY' : 'SELL'} {t.size}L
                              </span>
                            </div>
                            <span className={`font-bold tabular-nums ${t.netPnlUsd >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                              {t.netPnlUsd >= 0 ? '+' : '-'}${Math.abs(t.netPnlUsd).toFixed(2)}
                            </span>
                          </div>
                          <div className="text-[10px] text-[#A6A6A6] flex items-center justify-between">
                            <span>{t.entryPrice.toFixed(d)} → {t.exitPrice.toFixed(d)}</span>
                            <span>{calcDuration(t.openedAt, t.closedAt)} · {t.exitReason}</span>
                          </div>
                          <div className="flex items-center gap-1.5 pt-1">
                            <button type="button" onClick={() => setDetailModal({ kind: 'CLOSED', closed: t })} className="h-7 px-2 rounded border border-[#302719] bg-[#141414] text-[#F5F5F5] text-[10px] cursor-pointer">Details</button>
                            <button type="button" onClick={() => openShareForClosed(t)} className="h-7 px-2 rounded border border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E] text-[10px] font-bold ml-auto cursor-pointer">Share P&amp;L</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'signals' && (
            <table className="w-full text-left border-collapse font-mono text-[11px]">
              <thead className="sticky top-0 bg-[#0D0D0D] border-b border-[#302719] text-[#A6A6A6]">
                <tr>
                  <th className="py-1.5 px-3">Code</th>
                  <th className="py-1.5 px-2">Symbol</th>
                  <th className="py-1.5 px-2">Confirmation</th>
                  <th className="py-1.5 px-2 text-right">Entry</th>
                  <th className="py-1.5 px-2 text-right">SL</th>
                  <th className="py-1.5 px-2 text-right">TP1</th>
                  <th className="py-1.5 px-2 text-right">TP2</th>
                  <th className="py-1.5 px-2 text-right">R:R</th>
                  <th className="py-1.5 px-2">Status</th>
                  <th className="py-1.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/60">
                {validSignals.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-6 text-center text-[#A6A6A6] font-sans">
                      No AI signals yet. Click AI Analysis on the chart toolbar to generate a closed-candle setup.
                    </td>
                  </tr>
                ) : (
                  validSignals.slice(0, 12).map((s) => (
                    <tr key={s.id} className="hover:bg-[#111111]">
                      <td className="py-1.5 px-3 text-[#D4AF37] font-semibold">{s.tradeCode}</td>
                      <td className="py-1.5 px-2 font-semibold text-[#F5F5F5]">
                        <div className="inline-flex items-center gap-1.5">
                          <AssetLogo symbol={s.symbol} size="xs" />
                          <span>{s.symbol} · {s.timeframe}</span>
                        </div>
                      </td>
                      <td
                        className={`py-1.5 px-2 ${
                          s.confirmationStatus === 'CONFIRMED BUY'
                            ? 'text-[#00D68F]'
                            : s.confirmationStatus === 'CONFIRMED SELL'
                            ? 'text-[#FF4D5A]'
                            : 'text-[#F5D76E]'
                        }`}
                      >
                        {s.confirmationStatus === 'WAITING FOR CANDLE CLOSE' && (s.direction === 'LONG' || s.direction === 'SHORT')
                          ? `WAIT CLOSE ${s.direction === 'LONG' ? '≥' : '≤'} ${s.entry} → ${s.direction}`
                          : s.confirmationStatus || s.direction}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">{s.entry}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#FF4D5A]">
                        {s.management?.effectiveStopLoss ?? s.stopLoss}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#00D68F]">{s.tp1}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#00D68F]">{s.tp2}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">1:{s.riskReward}</td>
                      <td
                        className={`py-1.5 px-2 ${
                          s.status === 'SL_HIT'
                            ? 'text-[#FF4D5A] font-semibold'
                            : s.status.startsWith('TP')
                            ? 'text-[#00D68F]'
                            : 'text-[#A6A6A6]'
                        }`}
                      >
                        {s.status}
                      </td>
                      <td className="py-1.5 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onViewSignalOnChart(s)}
                            className="px-2 py-0.5 rounded bg-[#111111] border border-[#302719] hover:border-[#D4AF37] text-[#F5F5F5] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <LineChart className="w-3 h-3 text-[#D4AF37]" />
                            <span>Plot</span>
                          </button>
                          {s.direction !== 'NO_TRADE' && (
                            <button
                              type="button"
                              disabled={evaluatingId === s.id}
                              onClick={async () => {
                                setEvaluatingId(s.id);
                                try {
                                  await onEvaluateSignal(s.id);
                                } finally {
                                  setEvaluatingId(null);
                                }
                              }}
                              className="px-2 py-0.5 rounded bg-[#0D0D0D] border border-[#302719] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RefreshCw className={`w-3 h-3 ${evaluatingId === s.id ? 'animate-spin' : ''}`} />
                              <span>Check</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {tab === 'journal' && (
            <table className="w-full text-left border-collapse font-mono text-[11px]">
              <thead className="sticky top-0 bg-[#0D0D0D] border-b border-[#302719] text-[#A6A6A6]">
                <tr>
                  <th className="py-1.5 px-3">Date</th>
                  <th className="py-1.5 px-2">Symbol</th>
                  <th className="py-1.5 px-2">Side</th>
                  <th className="py-1.5 px-2 text-right">Entry</th>
                  <th className="py-1.5 px-2 text-right">Exit</th>
                  <th className="py-1.5 px-2 text-right">Lots</th>
                  <th className="py-1.5 px-2 text-right">P&amp;L</th>
                  <th className="py-1.5 px-3">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#302719]/60">
                {journal.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-[#A6A6A6] font-sans">
                      No journal trades logged yet.
                    </td>
                  </tr>
                ) : (
                  journal.slice(0, 15).map((j) => (
                    <tr key={j.id} className="hover:bg-[#111111]">
                      <td className="py-1.5 px-3 text-[#A6A6A6]">{j.tradeDate}</td>
                      <td className="py-1.5 px-2 text-[#F5F5F5] font-semibold">
                        <div className="inline-flex items-center gap-1.5">
                          <AssetLogo symbol={j.symbol} size="xs" />
                          <span>{j.symbol}</span>
                        </div>
                      </td>
                      <td className={`py-1.5 px-2 ${j.direction === 'LONG' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                        {j.direction}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">{j.entryPrice}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#F5F5F5]">{j.exitPrice || '—'}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#A6A6A6]">{j.lotSize}</td>
                      <td
                        className={`py-1.5 px-2 text-right tabular-nums ${
                          j.pnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                        }`}
                      >
                        ${j.pnl.toFixed(2)}
                      </td>
                      <td className="py-1.5 px-3 text-[#A6A6A6]">{j.outcome}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {tab === 'alerts' && (
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[#A6A6A6] font-mono text-[11px]">
                  Active Server-Monitored Price Alerts
                </span>
                <button
                  type="button"
                  onClick={onOpenAlertsPage}
                  className="text-[11px] text-[#D4AF37] hover:underline cursor-pointer"
                >
                  Manage Alerts in Journal
                </button>
              </div>
              {alerts.length === 0 ? (
                <div className="py-4 text-center text-[#A6A6A6]">No price alerts configured.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {alerts.map((a) => (
                    <div
                      key={a.id}
                      className="px-2.5 py-2 rounded border border-[#302719] bg-[#111111] flex items-center justify-between font-mono text-[11px]"
                    >
                      <div className="flex items-center gap-1.5">
                        <AssetLogo symbol={a.symbol} size="xs" />
                        <span className="text-[#F5F5F5] font-semibold">{a.symbol}</span>{' '}
                        <span className="text-[#A6A6A6]">{a.condition}</span>{' '}
                        <span className="text-[#F5D76E]">{a.targetPrice}</span>
                      </div>
                      <span className={a.status === 'TRIGGERED' ? 'text-[#00D68F]' : 'text-[#D4AF37]'}>
                        {a.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'notifications' && (
            <div className="p-3 space-y-1.5">
              {notifications.length === 0 ? (
                <div className="py-5 text-center text-[#A6A6A6] flex items-center justify-center gap-1.5">
                  <Bell className="w-3.5 h-3.5" />
                  <span>No notifications yet.</span>
                </div>
              ) : (
                notifications.slice(0, 20).map((n) => (
                  <div
                    key={n.id}
                    className="px-2.5 py-1.5 rounded border border-[#302719] bg-[#111111] flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="truncate">
                      <span className="font-semibold text-[#F5D76E]">{n.title}: </span>
                      <span className="text-[#A6A6A6]">{n.detail}</span>
                    </div>
                    <span className="font-mono text-[10px] text-[#A6A6A6] shrink-0">
                      {new Date(n.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Details Modal */}
      {detailModal && (
        <div
          className="fixed inset-0 z-[94] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setDetailModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-4 space-y-3 font-mono text-xs"
          >
            <div className="flex items-center justify-between border-b border-[#302719] pb-2">
              <span className="font-display font-bold text-sm text-[#F5D76E]">
                {detailModal.kind === 'POSITION'
                  ? `Executed Trade #${detailModal.pos.ticket || detailModal.pos.id.slice(0, 8)}`
                  : detailModal.kind === 'PENDING'
                  ? `Pending Order #${detailModal.order.ticket || detailModal.order.id.slice(0, 8)}`
                  : `Closed Trade #${detailModal.closed.id.slice(0, 8).toUpperCase()}`}
              </span>
              <button type="button" onClick={() => setDetailModal(null)} className="text-[#A6A6A6] hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            {detailModal.kind === 'POSITION' && (
              <div className="space-y-1.5 text-[11px]">
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Symbol</span><span className="text-white font-bold">{detailModal.pos.symbol}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Side / Lot</span><span>{detailModal.pos.direction} · {detailModal.pos.volume}L</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Entry / Current</span><span>{detailModal.pos.entryPrice} → {detailModal.pos.currentPrice}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">SL / TP</span><span>{detailModal.pos.stopLoss ?? 'NONE'} / {detailModal.pos.takeProfit ?? 'NONE'}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Floating P&amp;L</span><span className={detailModal.pos.unrealizedPnl >= 0 ? 'text-[#00D68F] font-bold' : 'text-[#FF4D5A] font-bold'}>{detailModal.pos.unrealizedPnl >= 0 ? '+' : '-'}${Math.abs(detailModal.pos.unrealizedPnl).toFixed(2)}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Opened At</span><span>{new Date(detailModal.pos.openedAt).toLocaleString()}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Duration</span><span>{calcDuration(detailModal.pos.openedAt)}</span></div>
              </div>
            )}
            {detailModal.kind === 'PENDING' && (
              <div className="space-y-1.5 text-[11px]">
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Symbol</span><span className="text-white font-bold">{detailModal.order.symbol}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Order Type</span><span className="text-[#F5D76E]">{detailModal.order.orderKind.replace('_', ' ')}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Lot Size</span><span>{detailModal.order.volume}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Requested Entry</span><span>{detailModal.order.entryPrice}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Current Market</span><span>{detailModal.order.currentPrice}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">SL / TP</span><span>{detailModal.order.stopLoss ?? 'NONE'} / {detailModal.order.takeProfit ?? 'NONE'}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Status</span><span className="text-[#F5D76E]">{detailModal.order.status}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Created At</span><span>{new Date(detailModal.order.createdAt).toLocaleString()}</span></div>
              </div>
            )}
            {detailModal.kind === 'CLOSED' && (
              <div className="space-y-1.5 text-[11px]">
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Symbol</span><span className="text-white font-bold">{detailModal.closed.symbol}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Side / Size</span><span>{detailModal.closed.direction === 'LONG' ? 'BUY' : 'SELL'} · {detailModal.closed.size}L</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Entry → Exit</span><span>{detailModal.closed.entryPrice} → {detailModal.closed.exitPrice}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Closing Reason</span><span>{detailModal.closed.exitReason}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Duration</span><span>{calcDuration(detailModal.closed.openedAt, detailModal.closed.closedAt)}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Opened</span><span>{new Date(detailModal.closed.openedAt).toLocaleString()}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Closed</span><span>{new Date(detailModal.closed.closedAt).toLocaleString()}</span></div>
                <div className="flex justify-between"><span className="text-[#A6A6A6]">Realized P&amp;L</span><span className={detailModal.closed.netPnlUsd >= 0 ? 'text-[#00D68F] font-bold' : 'text-[#FF4D5A] font-bold'}>{detailModal.closed.netPnlUsd >= 0 ? '+' : '-'}${Math.abs(detailModal.closed.netPnlUsd).toFixed(2)}</span></div>
              </div>
            )}
          </div>
        </div>
      )}

      <TradeShareCardModal trade={shareTrade} onClose={() => setShareTrade(null)} />
    </div>
  );
}
