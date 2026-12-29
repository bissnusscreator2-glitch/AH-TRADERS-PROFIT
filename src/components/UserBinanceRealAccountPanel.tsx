import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

interface BinanceSpotSummary {
  estimatedUsd: number;
  availableUsd: number;
  lockedUsd: number;
  updatedAt: string;
}

interface BinanceFuturesPosition {
  symbol: string;
  positionAmt: number;
  entryPrice: number;
  markPrice: number;
  unrealizedProfit: number;
  leverage: number;
  marginType: string;
  isolatedMargin: number;
  positionSide: string;
}

interface BinanceFuturesSummary {
  availableBalance: number;
  totalWalletBalance: number;
  totalUnrealizedProfit: number;
  totalMarginBalance: number;
  positions: BinanceFuturesPosition[];
  assets: Array<{ asset: string; walletBalance: number; availableBalance: number; unrealizedProfit: number }>;
  updatedAt: string;
  lastError?: string | null;
}

interface BinanceAccountPublic {
  id: string;
  label: string;
  apiKeyMasked: string;
  testnet: boolean;
  enableFutures?: boolean;
  futuresTestnet?: boolean;
  status: 'CONNECTED' | 'ERROR' | 'DISCONNECTED';
  permissions: string[];
  canTrade: boolean;
  canWithdraw: boolean;
  accountType: string;
  balances: Array<{ asset: string; free: number; locked: number; usdValue?: number }>;
  spotSummary?: BinanceSpotSummary | null;
  futuresSummary?: BinanceFuturesSummary | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
}

interface BinanceOrderRow {
  orderId?: number | string;
  symbol?: string;
  side?: string;
  type?: string;
  status?: string;
  price?: string | number;
  origQty?: string | number;
  executedQty?: string | number;
  time?: number;
  updateTime?: number;
}

interface BinanceTradeRow {
  id?: number | string;
  orderId?: number | string;
  symbol?: string;
  price?: string | number;
  qty?: string | number;
  quoteQty?: string | number;
  commission?: string | number;
  commissionAsset?: string;
  realizedPnl?: string | number;
  isBuyer?: boolean;
  side?: string;
  time?: number;
}

type BinanceDetailTab = 'balances' | 'open_orders' | 'order_history' | 'trades' | 'positions' | 'trade' | 'connect';

export default function UserBinanceRealAccountPanel() {
  const [accounts, setAccounts] = useState<BinanceAccountPublic[]>([]);
  const [adapterEnabled, setAdapterEnabled] = useState(true);
  const [allowOrderExecution, setAllowOrderExecution] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const [label, setLabel] = useState('Binance Main');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [testnet, setTestnet] = useState(false);
  const [connectFutures, setConnectFutures] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<BinanceDetailTab>('balances');

  // Shared market/symbol filters for history & trading
  const [market, setMarket] = useState<'SPOT' | 'FUTURES'>('SPOT');
  const [querySymbol, setQuerySymbol] = useState('BTCUSDT');
  const [openOrders, setOpenOrders] = useState<BinanceOrderRow[]>([]);
  const [orderHistory, setOrderHistory] = useState<BinanceOrderRow[]>([]);
  const [tradeHistory, setTradeHistory] = useState<BinanceTradeRow[]>([]);
  const [dataBusy, setDataBusy] = useState(false);

  // Order ticket state
  const [orderSide, setOrderSide] = useState<'BUY' | 'SELL'>('BUY');
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [orderSymbol, setOrderSymbol] = useState('BTCUSDT');
  const [orderQty, setOrderQty] = useState('0.001');
  const [orderLimitPrice, setOrderLimitPrice] = useState('');
  const [orderLeverage, setOrderLeverage] = useState('5');
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{
        adapterEnabled: boolean;
        allowOrderExecution: boolean;
        accounts: BinanceAccountPublic[];
      }>('/api/trading/binance/accounts');
      setAdapterEnabled(res.adapterEnabled);
      setAllowOrderExecution(res.allowOrderExecution);
      setAccounts(res.accounts || []);
      if (!activeId && res.accounts?.length > 0) {
        setActiveId(res.accounts[0].id);
      }
      if ((res.accounts?.length ?? 0) === 0) {
        setTab('connect');
      }
    } catch (err) {
      if (!navigator.onLine) {
        setNotice({ ok: false, text: 'You are offline. Reconnect to sync your Binance wallet or execute orders.' });
      } else {
        setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to load Binance accounts.' });
      }
    } finally {
      setLoading(false);
    }
  }, [activeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = accounts.find((a) => a.id === activeId) || accounts[0] || null;

  useEffect(() => {
    if (market === 'FUTURES' && selected && !selected.enableFutures) {
      setMarket('SPOT');
    }
  }, [market, selected]);

  const requireOnline = (): boolean => {
    if (!navigator.onLine) {
      setNotice({ ok: false, text: 'Offline mode active — internet connection is required for Binance API requests.' });
      return false;
    }
    return true;
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireOnline()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        warning?: string;
        account: BinanceAccountPublic;
      }>('/api/trading/binance/connect', {
        method: 'POST',
        body: JSON.stringify({
          label: label.trim() || 'Binance Main',
          apiKey: apiKey.trim(),
          apiSecret: apiSecret.trim(),
          testnet,
          enableFutures: connectFutures,
        }),
      });
      setApiKey('');
      setApiSecret('');
      setActiveId(res.account.id);
      setTab('balances');
      setNotice({
        ok: true,
        text:
          res.warning ||
          `Connected "${res.account.label}" (${res.account.testnet ? 'TESTNET' : 'LIVE'}${
            res.account.enableFutures ? ' + FUTURES' : ''
          }).`,
      });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Connection failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async (id: string) => {
    if (!requireOnline()) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        spot?: { ok: boolean; latencyMs?: number; canTrade?: boolean };
        futures?: { ok: boolean; latencyMs?: number; error?: string } | null;
      }>(`/api/trading/binance/${encodeURIComponent(id)}/test`, { method: 'POST' });
      const spotText = res.spot?.ok ? `Spot OK (${res.spot.latencyMs ?? 0}ms)` : 'Spot failed';
      const futText = res.futures
        ? res.futures.ok
          ? ` · Futures OK (${res.futures.latencyMs ?? 0}ms)`
          : ` · Futures warning: ${res.futures.error}`
        : '';
      setNotice({ ok: true, text: `Connection Verified: ${spotText}${futText}` });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Binance connection test failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async (id: string) => {
    if (!requireOnline()) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/api/trading/binance/${encodeURIComponent(id)}/sync`, { method: 'POST' });
      setNotice({ ok: true, text: 'Synced live balances, valuation, and positions from Binance API.' });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Sync failed (previous snapshot kept).' });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleFutures = async (acc: BinanceAccountPublic) => {
    if (!requireOnline()) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/api/trading/binance/${encodeURIComponent(acc.id)}/preferences`, {
        method: 'PATCH',
        body: JSON.stringify({ enableFutures: !acc.enableFutures }),
      });
      if (!acc.enableFutures) {
        await apiFetch(`/api/trading/binance/${encodeURIComponent(acc.id)}/sync`, { method: 'POST' }).catch(() => undefined);
      }
      setNotice({
        ok: true,
        text: !acc.enableFutures ? 'Futures wallet & perpetual trading enabled for this connection.' : 'Futures disabled.',
      });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Unable to update Futures preference.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (id: string) => {
    if (!requireOnline()) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/api/trading/binance/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (activeId === id) setActiveId(null);
      setNotice({ ok: true, text: 'Binance API credentials revoked and deleted from encrypted server storage.' });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Disconnect failed.' });
    } finally {
      setBusy(false);
    }
  };

  const fetchOpenOrders = async () => {
    if (!selected || !requireOnline()) return;
    setDataBusy(true);
    try {
      const sym = querySymbol.trim().toUpperCase();
      const qs = new URLSearchParams({ market });
      if (/^[A-Z0-9]{4,20}$/.test(sym)) qs.set('symbol', sym);
      const res = await apiFetch<{ orders: BinanceOrderRow[] }>(
        `/api/trading/binance/${encodeURIComponent(selected.id)}/open-orders?${qs.toString()}`
      );
      setOpenOrders(res.orders || []);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to load open orders.' });
    } finally {
      setDataBusy(false);
    }
  };

  const fetchOrderHistory = async () => {
    if (!selected || !requireOnline()) return;
    const sym = querySymbol.trim().toUpperCase() || 'BTCUSDT';
    setDataBusy(true);
    try {
      const res = await apiFetch<{ orders: BinanceOrderRow[] }>(
        `/api/trading/binance/${encodeURIComponent(selected.id)}/order-history?market=${market}&symbol=${encodeURIComponent(sym)}`
      );
      setOrderHistory((res.orders || []).slice().reverse());
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to load order history.' });
    } finally {
      setDataBusy(false);
    }
  };

  const fetchTradeHistory = async () => {
    if (!selected || !requireOnline()) return;
    const sym = querySymbol.trim().toUpperCase() || 'BTCUSDT';
    setDataBusy(true);
    try {
      const res = await apiFetch<{ trades: BinanceTradeRow[] }>(
        `/api/trading/binance/${encodeURIComponent(selected.id)}/trades?market=${market}&symbol=${encodeURIComponent(sym)}`
      );
      setTradeHistory((res.trades || []).slice().reverse());
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to load trade history.' });
    } finally {
      setDataBusy(false);
    }
  };

  const handleCancelOrder = async (symbol: string, orderId: string | number) => {
    if (!selected || !requireOnline()) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(
        `/api/trading/binance/${encodeURIComponent(selected.id)}/order?market=${market}&symbol=${encodeURIComponent(
          symbol
        )}&orderId=${encodeURIComponent(String(orderId))}`,
        { method: 'DELETE' }
      );
      setNotice({ ok: true, text: `Canceled ${market} order #${orderId} (${symbol}).` });
      await fetchOpenOrders();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Order cancellation failed.' });
    } finally {
      setBusy(false);
    }
  };

  const executeConfirmedOrder = async () => {
    if (!selected || !requireOnline()) return;
    setConfirmModalOpen(false);
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        market: string;
        order: { orderId?: number | string; status?: string; executedQty?: string; symbol?: string };
      }>(`/api/trading/binance/${encodeURIComponent(selected.id)}/order`, {
        method: 'POST',
        body: JSON.stringify({
          market,
          symbol: orderSymbol.trim().toUpperCase(),
          side: orderSide,
          type: orderType,
          quantity: Number(orderQty),
          price: orderType === 'LIMIT' ? Number(orderLimitPrice) : undefined,
          leverage: market === 'FUTURES' ? Number(orderLeverage) : undefined,
          confirmRealOrder: true,
        }),
      });
      setNotice({
        ok: true,
        text: `${res.market} ${orderSide} order #${res.order?.orderId ?? 'OK'} submitted (${res.order?.status || 'NEW'}).`,
      });
      await load();
      void fetchOpenOrders();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Order execution rejected.' });
    } finally {
      setBusy(false);
    }
  };

  const spotUsd = selected?.spotSummary?.estimatedUsd ?? 0;
  const futuresUsd = selected?.enableFutures ? selected?.futuresSummary?.totalMarginBalance ?? 0 : 0;
  const totalCombinedUsd = spotUsd + futuresUsd;
  const futuresPnl = selected?.futuresSummary?.totalUnrealizedProfit ?? 0;

  return (
    <div className="border border-[#302719] bg-[#0D0D0D] rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#302719] pb-3">
        <div>
          <h3 className="font-display text-sm sm:text-base font-bold text-[#F5D76E] flex items-center gap-2">
            <Wallet className="w-4 h-4 text-[#D4AF37]" />
            <span>Binance Real Account — Spot &amp; Futures</span>
          </h3>
          <p className="text-[11px] text-[#A6A6A6]">
            AES-256-GCM server encryption. Keys are never stored or returned in browser storage.
          </p>
        </div>
        <span className="px-2.5 py-1 rounded border border-[#302719] bg-[#050505] font-mono text-[10px] text-[#F5D76E]">
          {adapterEnabled ? (allowOrderExecution ? 'SPOT & FUTURES LIVE' : 'READ-ONLY POLICY') : 'DISABLED'}
        </span>
      </div>

      {notice && (
        <div
          className={`p-2.5 rounded-xl border text-xs flex items-start gap-2 ${
            notice.ok
              ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
              : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
          }`}
        >
          {notice.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
          <span>{notice.text}</span>
        </div>
      )}

      {accounts.length > 0 && selected && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {accounts.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => setActiveId(acc.id)}
                  className={`h-8 px-3 rounded-lg border text-xs font-mono cursor-pointer ${
                    selected.id === acc.id
                      ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold'
                      : 'bg-[#050505] border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E]'
                  }`}
                >
                  {acc.label} ({acc.testnet ? 'TESTNET' : 'LIVE'})
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleTestConnection(selected.id)}
                className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
              >
                <Activity className="w-3 h-3" />
                <span>Test</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSync(selected.id)}
                className="h-8 px-2.5 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[11px] font-mono text-[#F5D76E] inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                <span>Sync</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDisconnect(selected.id)}
                className="h-8 px-2.5 rounded-lg border border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[11px] font-mono text-[#FF4D5A] inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Revoke</span>
              </button>
            </div>
          </div>

          {/* Wallet Binance Summary Card */}
          <div className="rounded-xl border border-[#D4AF37]/30 bg-gradient-to-br from-[#14110B] via-[#0B0B0B] to-[#080808] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[#F5D76E] font-bold">{selected.label}</span>
                <span className="text-[#A6A6A6]">{selected.apiKeyMasked}</span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                    selected.status === 'CONNECTED'
                      ? 'bg-[#00D68F]/15 text-[#00D68F]'
                      : 'bg-[#FF4D5A]/15 text-[#FF4D5A]'
                  }`}
                >
                  {selected.status}
                </span>
              </div>
              <label className="inline-flex items-center gap-2 text-[11px] text-[#F5D76E] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(selected.enableFutures)}
                  disabled={busy}
                  onChange={() => void handleToggleFutures(selected)}
                  className="accent-[#D4AF37]"
                />
                <span>Futures Opt-In (USDT-M)</span>
              </label>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono">
              <div className="p-2.5 rounded-lg bg-[#050505]/90 border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">Wallet Total (USD)</div>
                <div className="text-base font-bold text-[#F5D76E] tabular-nums">
                  ${totalCombinedUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#050505]/90 border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">Spot Available / Locked</div>
                <div className="text-xs font-bold text-[#F5F5F5] tabular-nums mt-0.5">
                  ${(selected.spotSummary?.availableUsd ?? 0).toFixed(2)}
                  <span className="text-[#D4AF37] ml-1.5 text-[10px]">
                    / ${(selected.spotSummary?.lockedUsd ?? 0).toFixed(2)}
                  </span>
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#050505]/90 border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">Futures Margin</div>
                <div className="text-xs font-bold text-[#F5F5F5] tabular-nums mt-0.5">
                  {selected.enableFutures
                    ? `$${(selected.futuresSummary?.totalMarginBalance ?? 0).toFixed(2)}`
                    : 'Not Enabled'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#050505]/90 border border-[#302719]">
                <div className="text-[10px] text-[#A6A6A6]">Futures Unrealized P/L</div>
                <div
                  className={`text-xs font-bold tabular-nums mt-0.5 ${
                    futuresPnl >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                  }`}
                >
                  {selected.enableFutures
                    ? `${futuresPnl >= 0 ? '+' : ''}$${futuresPnl.toFixed(2)}`
                    : '—'}
                </div>
              </div>
            </div>

            {selected.canWithdraw && (
              <div className="text-[11px] text-[#FF4D5A] font-semibold">
                Warning: Withdrawal permission is active on this key. Disable withdrawals in Binance API Management.
              </div>
            )}
            {selected.lastVerifiedAt && (
              <div className="text-[10px] font-mono text-[#777]">
                Last synced: {new Date(selected.lastVerifiedAt).toLocaleString()}
                {selected.lastError ? ` · Note: ${selected.lastError}` : ''}
              </div>
            )}
          </div>

          {/* Detail & Real Trading Sub-Tabs */}
          <div className="flex flex-wrap gap-1 border-b border-[#302719] pb-2 text-xs font-mono">
            {(
              [
                ['balances', 'Balances'],
                ['open_orders', 'Open Orders'],
                ['order_history', 'Order History'],
                ['trades', 'Trade History'],
                ['positions', 'Futures Positions'],
                ['trade', 'Trade Spot/Futures'],
                ['connect', '+ Add Key'],
              ] as const
            ).map(([id, labelTxt]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setTab(id);
                  if (id === 'open_orders') void fetchOpenOrders();
                }}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                  tab === id
                    ? 'bg-[#D4AF37] text-[#050505] font-bold'
                    : 'bg-[#050505] border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E]'
                }`}
              >
                {labelTxt}
              </button>
            ))}
          </div>

          {tab === 'balances' && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
              {selected.balances.length === 0 ? (
                <div className="col-span-full text-[#A6A6A6] text-xs py-2">No non-zero Spot balances returned.</div>
              ) : (
                selected.balances.slice(0, 20).map((b) => (
                  <div key={b.asset} className="p-2.5 rounded-xl border border-[#302719] bg-[#050505]">
                    <div className="flex items-center justify-between text-[10px] text-[#A6A6A6]">
                      <span>{b.asset}</span>
                      {b.usdValue !== undefined && <span className="text-[#F5D76E]">${b.usdValue.toFixed(2)}</span>}
                    </div>
                    <div className="text-[#F5F5F5] font-bold tabular-nums mt-0.5">
                      {b.free.toFixed(6).replace(/\.?0+$/, '') || '0'}
                    </div>
                    {b.locked > 0 && <div className="text-[10px] text-[#D4AF37]">Locked: {b.locked}</div>}
                  </div>
                ))
              )}
            </div>
          )}

          {(tab === 'open_orders' || tab === 'order_history' || tab === 'trades') && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <div className="flex rounded-lg overflow-hidden border border-[#302719]">
                  {(['SPOT', 'FUTURES'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      disabled={m === 'FUTURES' && !selected.enableFutures}
                      onClick={() => setMarket(m)}
                      className={`px-3 h-8 cursor-pointer disabled:opacity-40 ${
                        market === m ? 'bg-[#D4AF37] text-[#050505] font-bold' : 'bg-[#050505] text-[#A6A6A6]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={querySymbol}
                  onChange={(e) => setQuerySymbol(e.target.value.toUpperCase())}
                  placeholder="Symbol (e.g. BTCUSDT)"
                  className="h-8 px-2.5 rounded-lg bg-[#050505] border border-[#302719] text-[#F5F5F5] w-36"
                />
                <button
                  type="button"
                  disabled={dataBusy}
                  onClick={() => {
                    if (tab === 'open_orders') void fetchOpenOrders();
                    else if (tab === 'order_history') void fetchOrderHistory();
                    else void fetchTradeHistory();
                  }}
                  className="h-8 px-3 rounded-lg bg-[#141414] border border-[#D4AF37]/50 text-[#F5D76E] cursor-pointer"
                >
                  {dataBusy ? 'Loading...' : 'Fetch'}
                </button>
              </div>

              {tab === 'open_orders' && (
                <div className="overflow-x-auto border border-[#302719] rounded-xl bg-[#050505]">
                  {openOrders.length === 0 ? (
                    <div className="p-3 text-xs font-mono text-[#A6A6A6]">No open {market} orders found.</div>
                  ) : (
                    <table className="w-full text-left text-[11px] font-mono">
                      <thead className="bg-[#111111] text-[#A6A6A6] border-b border-[#302719]">
                        <tr>
                          <th className="px-3 py-2">Symbol</th>
                          <th className="px-3 py-2">Side</th>
                          <th className="px-3 py-2">Type</th>
                          <th className="px-3 py-2">Price</th>
                          <th className="px-3 py-2">Qty</th>
                          <th className="px-3 py-2">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#302719]">
                        {openOrders.map((o) => (
                          <tr key={String(o.orderId)}>
                            <td className="px-3 py-2 text-[#F5F5F5]">{o.symbol}</td>
                            <td className={`px-3 py-2 font-bold ${o.side === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                              {o.side}
                            </td>
                            <td className="px-3 py-2 text-[#A6A6A6]">{o.type}</td>
                            <td className="px-3 py-2 tabular-nums">{o.price}</td>
                            <td className="px-3 py-2 tabular-nums">{o.origQty}</td>
                            <td className="px-3 py-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleCancelOrder(String(o.symbol || ''), o.orderId || '')}
                                className="px-2 py-1 rounded border border-[#FF4D5A]/50 text-[#FF4D5A] hover:bg-[#FF4D5A]/15 cursor-pointer"
                              >
                                Cancel
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {tab === 'order_history' && (
                <div className="overflow-x-auto border border-[#302719] rounded-xl bg-[#050505]">
                  {orderHistory.length === 0 ? (
                    <div className="p-3 text-xs font-mono text-[#A6A6A6]">Click Fetch to load {market} order history for {querySymbol}.</div>
                  ) : (
                    <table className="w-full text-left text-[11px] font-mono">
                      <thead className="bg-[#111111] text-[#A6A6A6] border-b border-[#302719]">
                        <tr>
                          <th className="px-3 py-2">ID</th>
                          <th className="px-3 py-2">Side</th>
                          <th className="px-3 py-2">Type</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Price</th>
                          <th className="px-3 py-2">Exec Qty</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#302719]">
                        {orderHistory.slice(0, 25).map((o) => (
                          <tr key={String(o.orderId)}>
                            <td className="px-3 py-2 text-[#A6A6A6]">{o.orderId}</td>
                            <td className={`px-3 py-2 font-bold ${o.side === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>{o.side}</td>
                            <td className="px-3 py-2">{o.type}</td>
                            <td className="px-3 py-2 text-[#F5D76E]">{o.status}</td>
                            <td className="px-3 py-2 tabular-nums">{o.price}</td>
                            <td className="px-3 py-2 tabular-nums">{o.executedQty} / {o.origQty}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {tab === 'trades' && (
                <div className="overflow-x-auto border border-[#302719] rounded-xl bg-[#050505]">
                  {tradeHistory.length === 0 ? (
                    <div className="p-3 text-xs font-mono text-[#A6A6A6]">Click Fetch to load {market} executions for {querySymbol}.</div>
                  ) : (
                    <table className="w-full text-left text-[11px] font-mono">
                      <thead className="bg-[#111111] text-[#A6A6A6] border-b border-[#302719]">
                        <tr>
                          <th className="px-3 py-2">Time</th>
                          <th className="px-3 py-2">Side</th>
                          <th className="px-3 py-2">Price</th>
                          <th className="px-3 py-2">Qty</th>
                          <th className="px-3 py-2">Fee</th>
                          <th className="px-3 py-2">Realized PnL</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#302719]">
                        {tradeHistory.slice(0, 25).map((t) => {
                          const sideLabel = t.side || (t.isBuyer ? 'BUY' : 'SELL');
                          const rp = Number(t.realizedPnl ?? 0);
                          return (
                            <tr key={String(t.id)}>
                              <td className="px-3 py-2 text-[#A6A6A6]">
                                {t.time ? new Date(t.time).toLocaleString() : '—'}
                              </td>
                              <td className={`px-3 py-2 font-bold ${sideLabel === 'BUY' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                                {sideLabel}
                              </td>
                              <td className="px-3 py-2 tabular-nums">{t.price}</td>
                              <td className="px-3 py-2 tabular-nums">{t.qty}</td>
                              <td className="px-3 py-2 tabular-nums text-[#A6A6A6]">
                                {t.commission} {t.commissionAsset}
                              </td>
                              <td className={`px-3 py-2 tabular-nums ${rp >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                                {t.realizedPnl !== undefined ? `${rp >= 0 ? '+' : ''}${rp.toFixed(4)}` : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'positions' && (
            <div className="space-y-2">
              {!selected.enableFutures ? (
                <div className="p-3 rounded-xl border border-[#302719] bg-[#050505] text-xs font-mono text-[#A6A6A6]">
                  Enable <strong>Futures Opt-In (USDT-M)</strong> above to view Binance Futures balances &amp; open perpetual positions.
                </div>
              ) : (selected.futuresSummary?.positions.length ?? 0) === 0 ? (
                <div className="p-3 rounded-xl border border-[#302719] bg-[#050505] text-xs font-mono text-[#A6A6A6]">
                  No active Binance Futures positions open right now.
                </div>
              ) : (
                <div className="overflow-x-auto border border-[#302719] rounded-xl bg-[#050505]">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead className="bg-[#111111] text-[#A6A6A6] border-b border-[#302719]">
                      <tr>
                        <th className="px-3 py-2">Symbol</th>
                        <th className="px-3 py-2">Size</th>
                        <th className="px-3 py-2">Entry</th>
                        <th className="px-3 py-2">Mark</th>
                        <th className="px-3 py-2">Lev</th>
                        <th className="px-3 py-2">Unrealized P/L</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#302719]">
                      {selected.futuresSummary!.positions.map((pos) => (
                        <tr key={`${pos.symbol}-${pos.positionSide}`}>
                          <td className="px-3 py-2 font-bold text-[#F5D76E]">{pos.symbol}</td>
                          <td className={`px-3 py-2 font-bold ${pos.positionAmt > 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {pos.positionAmt}
                          </td>
                          <td className="px-3 py-2 tabular-nums">{pos.entryPrice}</td>
                          <td className="px-3 py-2 tabular-nums">{pos.markPrice}</td>
                          <td className="px-3 py-2">{pos.leverage}x</td>
                          <td className={`px-3 py-2 font-bold tabular-nums ${pos.unrealizedProfit >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>
                            {pos.unrealizedProfit >= 0 ? '+' : ''}
                            ${pos.unrealizedProfit.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === 'trade' && (
            <div className="rounded-xl border border-[#302719] bg-[#050505] p-4 space-y-3 text-xs font-mono">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex rounded-lg overflow-hidden border border-[#302719]">
                  {(['SPOT', 'FUTURES'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      disabled={m === 'FUTURES' && !selected.enableFutures}
                      onClick={() => setMarket(m)}
                      className={`px-3 h-8 cursor-pointer disabled:opacity-40 ${
                        market === m ? 'bg-[#D4AF37] text-[#050505] font-bold' : 'bg-[#0D0D0D] text-[#A6A6A6]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <div className="flex rounded-lg overflow-hidden border border-[#302719]">
                  {(['BUY', 'SELL'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setOrderSide(s)}
                      className={`px-4 h-8 font-bold cursor-pointer ${
                        orderSide === s
                          ? s === 'BUY'
                            ? 'bg-[#00D68F] text-[#050505]'
                            : 'bg-[#FF4D5A] text-[#050505]'
                          : 'bg-[#0D0D0D] text-[#A6A6A6]'
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-[10px] text-[#A6A6A6] mb-1">Symbol</label>
                  <input
                    type="text"
                    value={orderSymbol}
                    onChange={(e) => setOrderSymbol(e.target.value.toUpperCase())}
                    className="w-full h-9 px-2.5 rounded-lg bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[#A6A6A6] mb-1">Order Type</label>
                  <select
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value === 'LIMIT' ? 'LIMIT' : 'MARKET')}
                    className="w-full h-9 px-2 rounded-lg bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  >
                    <option value="MARKET">MARKET</option>
                    <option value="LIMIT">LIMIT</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-[#A6A6A6] mb-1">Quantity</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={orderQty}
                    onChange={(e) => setOrderQty(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                  />
                </div>
                {orderType === 'LIMIT' ? (
                  <div>
                    <label className="block text-[10px] text-[#A6A6A6] mb-1">Limit Price</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={orderLimitPrice}
                      onChange={(e) => setOrderLimitPrice(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
                    />
                  </div>
                ) : market === 'FUTURES' ? (
                  <div>
                    <label className="block text-[10px] text-[#A6A6A6] mb-1">Leverage (x)</label>
                    <input
                      type="number"
                      min={1}
                      max={125}
                      value={orderLeverage}
                      onChange={(e) => setOrderLeverage(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#0D0D0D] border border-[#302719] text-[#F5D76E]"
                    />
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                disabled={busy || !allowOrderExecution}
                onClick={() => setConfirmModalOpen(true)}
                className={`w-full h-10 rounded-xl font-bold text-xs cursor-pointer disabled:opacity-50 ${
                  orderSide === 'BUY'
                    ? 'bg-[#00D68F] text-[#050505]'
                    : 'bg-[#FF4D5A] text-[#050505]'
                }`}
              >
                {allowOrderExecution
                  ? `Review & Place ${market} ${orderSide} Order`
                  : 'Order Execution Locked by Admin Policy'}
              </button>
            </div>
          )}
        </>
      )}

      {!loading && adapterEnabled && (tab === 'connect' || accounts.length === 0) && (
        <form onSubmit={handleConnect} className="pt-3 border-t border-[#302719] space-y-3">
          <div className="p-2.5 rounded-xl border border-[#D4AF37]/30 bg-[#1A1710]/60 text-[11px] text-[#F5D76E] flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#D4AF37]" />
            <span>
              Security tip: Restrict your Binance API key to Spot / Futures only (never enable <strong>Withdrawals</strong>) and whitelist IPs if preferred.
            </span>
          </div>
          <div className="text-xs font-mono font-bold text-[#F5D76E] flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Connect Binance API Key</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Account label (e.g. Main Spot)"
              className="h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] text-xs text-[#F5F5F5]"
            />
            <input
              type="text"
              required
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Binance API Key"
              className="h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
            />
            <input
              type="password"
              required
              autoComplete="new-password"
              value={apiSecret}
              onChange={(e) => setApiSecret(e.target.value)}
              placeholder="Binance API Secret"
              className="h-9 px-2.5 rounded-lg bg-[#050505] border border-[#302719] text-xs font-mono text-[#F5F5F5]"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-4 text-xs text-[#A6A6A6]">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={testnet} onChange={(e) => setTestnet(e.target.checked)} className="accent-[#D4AF37]" />
                <span>Use Testnet</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={connectFutures}
                  onChange={(e) => setConnectFutures(e.target.checked)}
                  className="accent-[#D4AF37]"
                />
                <span>Enable Futures (USDT-M)</span>
              </label>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="h-9 px-4 rounded-xl bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {busy ? 'Verifying with Binance...' : 'Verify & Connect'}
            </button>
          </div>
        </form>
      )}

      {/* Explicit Real-Money Order Confirmation Modal */}
      {confirmModalOpen && selected && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setConfirmModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-[#D4AF37]/60 bg-[#0D0D0D] p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h4 className="font-display text-sm font-bold text-[#F5D76E]">
                Confirm Real Binance Order
              </h4>
              <button
                type="button"
                onClick={() => setConfirmModalOpen(false)}
                className="text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#A6A6A6]">
              You are submitting a live order directly to your connected{' '}
              <strong className="text-[#F5F5F5]">
                {selected.label} ({selected.testnet ? 'TESTNET' : 'REAL LIVE ACCOUNT'})
              </strong>
              .
            </p>
            <div className="rounded-xl border border-[#302719] bg-[#050505] p-3 text-xs font-mono space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#A6A6A6]">Market</span>
                <span className="text-[#F5D76E] font-bold">{market}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#A6A6A6]">Symbol</span>
                <span className="text-[#F5F5F5] font-bold">{orderSymbol}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#A6A6A6]">Side / Type</span>
                <span className={orderSide === 'BUY' ? 'text-[#00D68F] font-bold' : 'text-[#FF4D5A] font-bold'}>
                  {orderSide} · {orderType}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#A6A6A6]">Quantity</span>
                <span className="text-[#F5F5F5] font-bold">{orderQty}</span>
              </div>
              {orderType === 'LIMIT' && (
                <div className="flex justify-between">
                  <span className="text-[#A6A6A6]">Limit Price</span>
                  <span className="text-[#F5D76E]">{orderLimitPrice}</span>
                </div>
              )}
              {market === 'FUTURES' && (
                <div className="flex justify-between">
                  <span className="text-[#A6A6A6]">Leverage</span>
                  <span className="text-[#F5D76E]">{orderLeverage}x</span>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmModalOpen(false)}
                className="h-10 rounded-xl border border-[#302719] bg-[#141414] text-xs text-[#F5F5F5] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedOrder()}
                className="h-10 rounded-xl bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold cursor-pointer"
              >
                Confirm &amp; Execute
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
