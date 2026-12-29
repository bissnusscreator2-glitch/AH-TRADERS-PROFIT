import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Eye,
  KeyRound,
  Lock,
  Power,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Users,
  Wifi,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type {
  AdminBridgeConfigPublic,
  AdminLiveAccountsOverview,
  Mt5ConnectionState,
} from '../../types/mt5';

interface AdminLiveAccountsModuleProps {
  onPolicyUpdated?: () => void;
}

function getStateBadgeStyle(state: Mt5ConnectionState): string {
  switch (state) {
    case 'CONNECTED':
      return 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]';
    case 'CONNECTING':
    case 'COMING_SOON':
      return 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F5D76E]';
    case 'DISABLED_BY_ADMIN':
    case 'NOT_CONFIGURED':
    case 'DISCONNECTED':
      return 'border-[#302719] bg-[#141414] text-[#A6A6A6]';
    default:
      return 'border-[#FF4D5A]/50 bg-[#FF4D5A]/15 text-[#FF4D5A]';
  }
}

export default function AdminLiveAccountsModule({ onPolicyUpdated }: AdminLiveAccountsModuleProps) {
  const [overview, setOverview] = useState<AdminLiveAccountsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; romanUrdu?: string } | null>(null);

  const [bridgeHttpUrl, setBridgeHttpUrl] = useState('');
  const [bridgeWsUrl, setBridgeWsUrl] = useState('');
  const [bridgeSecret, setBridgeSecret] = useState('');
  const [defaultExnessServer, setDefaultExnessServer] = useState('Exness-MT5Real');
  const [exnessDemoServer, setExnessDemoServer] = useState('Exness-MT5Trial');
  const [requestTimeoutMs, setRequestTimeoutMs] = useState('8000');
  const [reconnectIntervalMs, setReconnectIntervalMs] = useState('5000');
  const [syncIntervalMs, setSyncIntervalMs] = useState('5000');
  const [hydratedForm, setHydratedForm] = useState(false);

  // REAL ACCOUNT OPEN — Binance Spot Adapter Overview
  const [binanceData, setBinanceData] = useState<{
    config: { enabled: boolean; allowTestnet: boolean; allowLiveSpot: boolean; allowLiveFutures?: boolean; allowOrderExecution: boolean; maxAccountsPerUser: number };
    totals: { totalAccounts: number; connected: number; errors: number; testnet: number; liveSpot: number };
    accounts: Array<{ id: string; traderId: string; label: string; apiKeyMasked: string; testnet: boolean; status: string; canTrade: boolean; canWithdraw: boolean; lastVerifiedAt: string | null }>;
  } | null>(null);
  const [binanceBusy, setBinanceBusy] = useState(false);
  const [activeRealAdapterTab, setActiveRealAdapterTab] = useState<'ALL' | 'MT5' | 'BINANCE'>('ALL');

  const loadBinanceOverview = useCallback(async () => {
    try {
      const data = await apiFetch<NonNullable<typeof binanceData>>('/api/admin/binance/overview');
      setBinanceData(data);
    } catch {
      // ignore
    }
  }, []);

  const updateBinancePolicy = async (patch: Record<string, unknown>) => {
    setBinanceBusy(true);
    try {
      await apiFetch('/api/admin/binance/config', { method: 'PATCH', body: JSON.stringify(patch) });
      setNotice({ ok: true, text: 'Binance Real Adapter policy updated.' });
      await loadBinanceOverview();
      onPolicyUpdated?.();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to update Binance adapter policy.' });
    } finally {
      setBinanceBusy(false);
    }
  };

  useEffect(() => {
    void loadBinanceOverview();
  }, [loadBinanceOverview]);

  const hydrateFromConfig = (cfg: AdminBridgeConfigPublic) => {
    setBridgeHttpUrl(cfg.bridgeHttpUrl || '');
    setBridgeWsUrl(cfg.bridgeWsUrl || '');
    setDefaultExnessServer(cfg.defaultExnessServer || 'Exness-MT5Real');
    setExnessDemoServer(cfg.exnessDemoServer || 'Exness-MT5Trial');
    setRequestTimeoutMs(String(cfg.requestTimeoutMs || 8000));
    setReconnectIntervalMs(String(cfg.reconnectIntervalMs || 5000));
    setSyncIntervalMs(String(cfg.syncIntervalMs || 5000));
  };

  const loadOverview = useCallback(async (forceHydrate = false) => {
    try {
      const data = await apiFetch<AdminLiveAccountsOverview>('/api/admin/live-accounts/overview');
      setOverview(data);
      if (!hydratedForm || forceHydrate) {
        hydrateFromConfig(data.config);
        setHydratedForm(true);
      }
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to load Live Accounts overview.',
      });
    } finally {
      setLoading(false);
    }
  }, [hydratedForm]);

  useEffect(() => {
    void loadOverview();
    const timer = setInterval(() => void loadOverview(), 10_000);
    return () => clearInterval(timer);
  }, [loadOverview]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ ok: boolean; config: AdminBridgeConfigPublic }>(
        '/api/admin/live-accounts/config',
        {
          method: 'PATCH',
          body: JSON.stringify({
            bridgeHttpUrl: bridgeHttpUrl.trim(),
            bridgeWsUrl: bridgeWsUrl.trim(),
            ...(bridgeSecret.trim() ? { bridgeSecret: bridgeSecret.trim() } : {}),
            defaultExnessServer: defaultExnessServer.trim(),
            exnessDemoServer: exnessDemoServer.trim(),
            requestTimeoutMs: Number(requestTimeoutMs),
            reconnectIntervalMs: Number(reconnectIntervalMs),
            syncIntervalMs: Number(syncIntervalMs),
          }),
        }
      );
      setBridgeSecret('');
      hydrateFromConfig(res.config);
      setNotice({ ok: true, text: 'MT5 Bridge settings saved. Run Test Bridge Connection before enabling.' });
      await loadOverview(true);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Invalid MT5 Bridge configuration.' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestBridge = async () => {
    setTesting(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        state: Mt5ConnectionState;
        message: string;
        romanUrdu?: string;
        latencyMs: number;
      }>('/api/admin/live-accounts/test-bridge', {
        method: 'POST',
      });
      setNotice({ ok: res.ok, text: res.message, romanUrdu: res.romanUrdu });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'MT5 Bridge test failed.' });
    } finally {
      setTesting(false);
      await loadOverview();
    }
  };

  const handleToggleIntegration = async (nextEnabled: boolean) => {
    setToggling(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        state: Mt5ConnectionState;
        message: string;
        romanUrdu?: string;
      }>('/api/admin/live-accounts/toggle', {
        method: 'POST',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      setNotice({ ok: res.ok, text: res.message, romanUrdu: res.romanUrdu });
      onPolicyUpdated?.();
    } catch (err) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Cannot toggle Live Account Integration.',
      });
    } finally {
      setToggling(false);
      await loadOverview();
    }
  };

  const cfg = overview?.config;
  const totals = overview?.totals;

  return (
    <div className="space-y-4">
      {/* ====================================================================
          PROMINENT "REAL ACCOUNT OPEN" SECTION (PLACED ABOVE MT5 & BINANCE)
         ==================================================================== */}
      <div className="bg-gradient-to-br from-[#14110A] to-[#0D0D0D] border-2 border-[#D4AF37]/60 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#D4AF37]" />
              <h2 className="font-display text-lg font-bold tracking-tight text-[#F5D76E]">
                REAL ACCOUNT OPEN
              </h2>
              <span className="px-2 py-0.5 rounded bg-[#D4AF37]/20 border border-[#D4AF37]/50 text-[10px] font-mono font-bold text-[#F5D76E]">
                MT5 + BINANCE ADAPTERS
              </span>
            </div>
            <p className="text-xs text-[#A6A6A6] mt-0.5">
              Central hub to enable, monitor, and enforce real broker/exchange account connections. No passwords or API secrets are ever exposed.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {(['ALL', 'MT5', 'BINANCE'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setActiveRealAdapterTab(t)}
                className={`h-8 px-3 rounded text-xs font-mono border cursor-pointer ${
                  activeRealAdapterTab === t
                    ? 'bg-[#D4AF37] text-[#050505] border-[#D4AF37] font-bold'
                    : 'bg-[#050505] border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E]'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="p-3.5 rounded-lg bg-[#050505] border border-[#302719] flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-[#F5F5F5]">Exness MT5 Real Adapter</div>
              <div className="text-[11px] font-mono text-[#A6A6A6] mt-0.5">
                Bridge: {cfg?.lastBridgeStatus || 'NOT_CONFIGURED'} · Connected: {totals?.connectedUsers ?? 0}
              </div>
            </div>
            <button
              type="button"
              disabled={toggling}
              onClick={() => void handleToggleIntegration(!cfg?.integrationEnabled)}
              className={`h-8 px-3 rounded border text-xs font-mono font-bold cursor-pointer ${
                cfg?.integrationEnabled
                  ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                  : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
              }`}
            >
              {cfg?.integrationEnabled ? 'MT5: ON' : 'MT5: OFF'}
            </button>
          </div>

          <div className="p-3.5 rounded-lg bg-[#050505] border border-[#302719] flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-[#F5F5F5]">Binance Spot Real Adapter (HMAC-SHA256)</div>
              <div className="text-[11px] font-mono text-[#A6A6A6] mt-0.5">
                Connected: {binanceData?.totals.connected ?? 0} · Mode: {binanceData?.config.allowOrderExecution ? 'TRADE' : 'READ-ONLY'}
              </div>
            </div>
            <button
              type="button"
              disabled={binanceBusy}
              onClick={() => void updateBinancePolicy({ enabled: !binanceData?.config.enabled })}
              className={`h-8 px-3 rounded border text-xs font-mono font-bold cursor-pointer ${
                binanceData?.config.enabled
                  ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                  : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
              }`}
            >
              {binanceData?.config.enabled ? 'BINANCE: ON' : 'BINANCE: OFF'}
            </button>
          </div>
        </div>
      </div>

      {/* Binance Spot Real Adapter Configuration & Monitor */}
      {(activeRealAdapterTab === 'ALL' || activeRealAdapterTab === 'BINANCE') && binanceData && (
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-[#F5D76E]">
                Binance Real Adapter Policy &amp; Read-Only Account Monitor
              </h3>
              <p className="text-[11px] text-[#A6A6A6]">
                Official Spot REST API v3 (`/api/v3/*`). API secrets are encrypted with AES-256-GCM at rest and never exposed.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadBinanceOverview()}
              className="h-8 px-2.5 rounded border border-[#302719] bg-[#050505] hover:border-[#D4AF37] text-xs font-mono text-[#F5D76E] cursor-pointer"
            >
              Refresh
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono">
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span className="text-[#F5F5F5]">Live Spot</span>
              <input
                type="checkbox"
                checked={binanceData.config.allowLiveSpot}
                onChange={(e) => void updateBinancePolicy({ allowLiveSpot: e.target.checked })}
                className="accent-[#D4AF37]"
              />
            </label>
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span className="text-[#F5F5F5]">Live Futures</span>
              <input
                type="checkbox"
                checked={binanceData.config.allowLiveFutures !== false}
                onChange={(e) => void updateBinancePolicy({ allowLiveFutures: e.target.checked })}
                className="accent-[#D4AF37]"
              />
            </label>
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span className="text-[#F5F5F5]">Testnet</span>
              <input
                type="checkbox"
                checked={binanceData.config.allowTestnet}
                onChange={(e) => void updateBinancePolicy({ allowTestnet: e.target.checked })}
                className="accent-[#D4AF37]"
              />
            </label>
            <label className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between cursor-pointer">
              <span className="text-[#F5F5F5]">Allow Orders</span>
              <input
                type="checkbox"
                checked={binanceData.config.allowOrderExecution}
                onChange={(e) => void updateBinancePolicy({ allowOrderExecution: e.target.checked })}
                className="accent-[#D4AF37]"
              />
            </label>
            <div className="p-2.5 rounded border border-[#302719] bg-[#050505] flex items-center justify-between">
              <span className="text-[#A6A6A6]">Accounts</span>
              <span className="text-[#F5D76E] font-bold">{binanceData.totals.totalAccounts}</span>
            </div>
          </div>

          {binanceData.accounts.length > 0 && (
            <div className="overflow-x-auto border border-[#302719] rounded bg-[#050505]">
              <table className="w-full text-left text-[11px] font-mono">
                <thead className="bg-[#111111] text-[#A6A6A6] border-b border-[#302719]">
                  <tr>
                    <th className="px-3 py-2">Trader ID</th>
                    <th className="px-3 py-2">Label</th>
                    <th className="px-3 py-2">Masked Key</th>
                    <th className="px-3 py-2">Env</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Permissions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#302719]">
                  {binanceData.accounts.map((a) => (
                    <tr key={a.id}>
                      <td className="px-3 py-2 text-[#F5D76E]">{a.traderId.slice(0, 14)}</td>
                      <td className="px-3 py-2 text-[#F5F5F5]">{a.label}</td>
                      <td className="px-3 py-2 text-[#A6A6A6]">{a.apiKeyMasked}</td>
                      <td className="px-3 py-2">{a.testnet ? 'TESTNET' : 'LIVE'}</td>
                      <td className={`px-3 py-2 font-bold ${a.status === 'CONNECTED' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}`}>{a.status}</td>
                      <td className="px-3 py-2 text-[#A6A6A6]">
                        {a.canTrade ? 'SPOT_TRADE' : 'READ_ONLY'}
                        {a.canWithdraw ? ' · WITHDRAW_WARN' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Existing Exness MT5 Real Adapter Header Banner */}
      {(activeRealAdapterTab === 'ALL' || activeRealAdapterTab === 'MT5') && (
      <div className="space-y-4">
      <div className="bg-[#0D0D0D] border border-[#D4AF37]/40 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Server className="w-5 h-5 text-[#D4AF37]" />
            <h2 className="font-display text-lg font-bold text-[#F5D76E]">
              Exness MT5 Real Adapter &amp; Read-Only Monitor
            </h2>
            <span
              className={`px-2 py-0.5 rounded border font-mono text-[10px] font-bold ${
                cfg?.integrationEnabled
                  ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                  : 'border-[#D4AF37]/50 bg-[#1A1710] text-[#F5D76E]'
              }`}
            >
              {cfg?.integrationEnabled ? 'ENABLED FOR USERS' : 'COMING SOON (DISABLED)'}
            </span>
          </div>
          <p className="text-xs text-[#A6A6A6] mt-1">
            Configure &amp; test the authenticated MT5 Bridge gateway. Admin monitoring is strictly read-only — zero ability to place, modify, close user trades, view passwords, or toggle user AI Auto Trade.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview(true)}
            disabled={loading}
            className="h-9 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-xs font-mono text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={() => void handleTestBridge()}
            disabled={testing}
            className="h-9 px-3 rounded border border-[#3B82F6]/60 bg-[#0B1726] hover:bg-[#10233A] text-xs font-mono font-semibold text-[#60A5FA] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Wifi className={`w-3.5 h-3.5 ${testing ? 'animate-pulse' : ''}`} />
            <span>{testing ? 'Testing...' : 'Test Bridge Connection'}</span>
          </button>

          <button
            type="button"
            disabled={toggling}
            onClick={() => void handleToggleIntegration(!cfg?.integrationEnabled)}
            className={`h-9 px-3.5 rounded border font-mono text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
              cfg?.integrationEnabled
                ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 hover:bg-[#FF4D5A]/25 text-[#FF4D5A]'
                : 'border-[#00D68F]/60 bg-[#00D68F] hover:bg-[#00F0A0] text-[#050505]'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            <span>
              {toggling
                ? 'Working...'
                : cfg?.integrationEnabled
                ? 'Disable Live Integration'
                : 'Enable Live Integration'}
            </span>
          </button>
        </div>
      </div>

      {/* Diagnostic / Result Banner */}
      {notice && (
        <div
          className={`p-3 rounded-lg border text-xs space-y-1 ${
            notice.ok
              ? 'border-[#00D68F]/50 bg-[#071D15] text-[#00D68F]'
              : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'
          }`}
        >
          <div className="flex items-center gap-2 font-mono font-semibold">
            {notice.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
            <span>{notice.text}</span>
          </div>
          {notice.romanUrdu && (
            <div className="text-[11px] opacity-90 pl-6">Urdu Guidance: {notice.romanUrdu}</div>
          )}
        </div>
      )}

      {/* Read-Only Totals */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3">
          <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Connected Real Users</div>
          <div className="mt-1 text-lg font-mono font-bold text-[#00D68F] tabular-nums">
            {totals?.connectedUsers ?? 0} / {totals?.configuredUsers ?? 0}
          </div>
        </div>
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3">
          <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Total Open Positions</div>
          <div className="mt-1 text-lg font-mono font-bold text-[#F5D76E] tabular-nums">
            {totals?.totalOpenPositions ?? 0}
          </div>
        </div>
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3">
          <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Aggregated Real Equity</div>
          <div className="mt-1 text-lg font-mono font-bold text-[#F5F5F5] tabular-nums">
            ${(totals?.totalRealEquity ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
        <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-3">
          <div className="text-[10px] font-mono uppercase text-[#A6A6A6]">Aggregated Today&apos;s P/L</div>
          <div
            className={`mt-1 text-lg font-mono font-bold tabular-nums ${
              (totals?.totalTodaysPnl ?? 0) >= 0 ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
            }`}
          >
            {(totals?.totalTodaysPnl ?? 0) >= 0 ? '+' : ''}$
            {(totals?.totalTodaysPnl ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
      </div>

      {/* Config Form + Health Logs */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <form
          onSubmit={handleSaveConfig}
          className="xl:col-span-7 bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3"
        >
          <div className="flex items-center justify-between border-b border-[#302719] pb-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[#F5D76E]">
                MT5 Bridge &amp; Exness Server Settings
              </h3>
            </div>
            <span className="text-[10px] font-mono text-[#A6A6A6]">
              Secret: {cfg?.bridgeSecretConfigured ? `Configured (${cfg.bridgeSecretMasked})` : 'Not set'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="space-y-1 sm:col-span-2">
              <span className="font-mono text-[11px] text-[#A6A6A6]">MT5 Bridge HTTP URL</span>
              <input
                type="url"
                value={bridgeHttpUrl}
                onChange={(e) => setBridgeHttpUrl(e.target.value)}
                placeholder="https://mt5-bridge.your-domain.com"
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
              />
            </label>

            <label className="space-y-1 sm:col-span-2">
              <span className="font-mono text-[11px] text-[#A6A6A6]">MT5 Bridge WebSocket URL (optional)</span>
              <input
                type="text"
                value={bridgeWsUrl}
                onChange={(e) => setBridgeWsUrl(e.target.value)}
                placeholder="wss://mt5-bridge.your-domain.com/ws"
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
              />
            </label>

            <label className="space-y-1 sm:col-span-2">
              <span className="font-mono text-[11px] text-[#A6A6A6]">
                Bridge Auth Secret (Bearer token — encrypted with AES-256-GCM at rest)
              </span>
              <input
                type="password"
                value={bridgeSecret}
                onChange={(e) => setBridgeSecret(e.target.value)}
                placeholder={cfg?.bridgeSecretConfigured ? 'Leave blank to keep existing encrypted secret' : 'Enter MT5 bridge shared secret'}
                autoComplete="new-password"
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
              />
            </label>

            <label className="space-y-1">
              <span className="font-mono text-[11px] text-[#A6A6A6]">Default Exness Live Server</span>
              <input
                type="text"
                value={defaultExnessServer}
                onChange={(e) => setDefaultExnessServer(e.target.value)}
                placeholder="Exness-MT5Real"
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
              />
            </label>

            <label className="space-y-1">
              <span className="font-mono text-[11px] text-[#A6A6A6]">Exness Demo / Trial Server</span>
              <input
                type="text"
                value={exnessDemoServer}
                onChange={(e) => setExnessDemoServer(e.target.value)}
                placeholder="Exness-MT5Trial"
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
              />
            </label>

            <label className="space-y-1">
              <span className="font-mono text-[11px] text-[#A6A6A6]">Request Timeout (ms)</span>
              <input
                type="number"
                min={1500}
                max={30000}
                value={requestTimeoutMs}
                onChange={(e) => setRequestTimeoutMs(e.target.value)}
                className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="font-mono text-[11px] text-[#A6A6A6]">Reconnect (ms)</span>
                <input
                  type="number"
                  min={1000}
                  max={60000}
                  value={reconnectIntervalMs}
                  onChange={(e) => setReconnectIntervalMs(e.target.value)}
                  className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
                />
              </label>
              <label className="space-y-1">
                <span className="font-mono text-[11px] text-[#A6A6A6]">Sync Interval (ms)</span>
                <input
                  type="number"
                  min={1500}
                  max={60000}
                  value={syncIntervalMs}
                  onChange={(e) => setSyncIntervalMs(e.target.value)}
                  className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] focus:border-[#D4AF37] font-mono text-xs text-[#F5F5F5]"
                />
              </label>
            </div>
          </div>

          <div className="pt-2 border-t border-[#302719] flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-mono text-[#A6A6A6] flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>Integration requires live verified /health probe before unlocking user Real accounts.</span>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="h-9 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-mono text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Bridge Config'}</span>
            </button>
          </div>
        </form>

        {/* Bridge Health & Error Feed */}
        <div className="xl:col-span-5 bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 flex flex-col space-y-3">
          <div className="flex items-center justify-between border-b border-[#302719] pb-2">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#D4AF37]" />
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[#F5D76E]">
                Bridge Verification &amp; Health Log
              </h3>
            </div>
            <span className="font-mono text-[10px] text-[#A6A6A6]">
              Last status: {cfg?.lastBridgeStatus || 'NOT_CONFIGURED'}
            </span>
          </div>

          {cfg?.lastBridgeError && (
            <div className="p-2.5 rounded border border-[#FF4D5A]/40 bg-[#1F0B0D] text-[11px] font-mono text-[#FF4D5A] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>{cfg.lastBridgeError}</div>
            </div>
          )}

          <div className="flex-1 max-h-64 overflow-y-auto space-y-2 pr-1">
            {(!cfg?.healthLogs || cfg.healthLogs.length === 0) ? (
              <div className="py-8 text-center text-xs text-[#A6A6A6] font-mono">
                No MT5 bridge probe history yet. Configure URL + Secret and run Test Bridge Connection.
              </div>
            ) : (
              cfg.healthLogs.map((log) => (
                <div
                  key={log.id}
                  className="p-2.5 rounded border border-[#302719] bg-[#050505] text-[11px] space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${getStateBadgeStyle(log.state)}`}>
                      {log.state}
                    </span>
                    <span className="text-[10px] text-[#A6A6A6]">
                      {new Date(log.ts).toLocaleString()}
                    </span>
                  </div>
                  <div className="text-[#F5F5F5]">{log.message}</div>
                  {log.romanUrdu && <div className="text-[10px] text-[#A6A6A6]">Urdu: {log.romanUrdu}</div>}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Strictly Read-Only Masked User Live Accounts Table */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#302719] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#D4AF37]" />
            <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[#F5D76E]">
              User Real MT5 Accounts (Read-Only Masked Monitor)
            </h3>
          </div>
          <span className="px-2 py-0.5 rounded border border-[#302719] bg-[#050505] text-[10px] font-mono text-[#A6A6A6] inline-flex items-center gap-1">
            <Eye className="w-3 h-3 text-[#D4AF37]" />
            <Lock className="w-3 h-3 text-[#00D68F]" />
            <span>Read-Only · Zero Admin Trade Actions</span>
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-mono text-xs">
            <thead className="bg-[#050505] border-b border-[#302719] text-[#A6A6A6] text-[10px] uppercase">
              <tr>
                <th className="py-2.5 px-3">AH UID</th>
                <th className="py-2.5 px-3">User</th>
                <th className="py-2.5 px-3">Masked MT5 Login</th>
                <th className="py-2.5 px-3">Exness Server</th>
                <th className="py-2.5 px-3">State</th>
                <th className="py-2.5 px-3 text-right">Balance</th>
                <th className="py-2.5 px-3 text-right">Equity</th>
                <th className="py-2.5 px-3 text-right">Open Pos</th>
                <th className="py-2.5 px-3 text-right">Today&apos;s P/L</th>
                <th className="py-2.5 px-3">Last Sync</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#302719]/60">
              {!overview?.users || overview.users.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-[#A6A6A6] font-sans">
                    No users have linked an Exness MT5 Real account yet.
                  </td>
                </tr>
              ) : (
                overview.users.map((u) => (
                  <tr key={u.ahUid} className="hover:bg-[#141414]">
                    <td className="py-2.5 px-3 text-[#F5D76E] font-semibold">{u.ahUid}</td>
                    <td className="py-2.5 px-3 text-[#F5F5F5]">{u.displayName}</td>
                    <td className="py-2.5 px-3 text-[#A6A6A6]">{u.loginMasked}</td>
                    <td className="py-2.5 px-3 text-[#A6A6A6]">{u.server}</td>
                    <td className="py-2.5 px-3">
                      <span
                        title={u.lastError || u.connectionState}
                        className={`px-2 py-0.5 rounded border text-[10px] font-bold ${getStateBadgeStyle(u.connectionState)}`}
                      >
                        {u.connectionState}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#F5F5F5]">
                      {u.balance !== null ? `$${u.balance.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#F5F5F5]">
                      {u.equity !== null ? `$${u.equity.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#F5D76E]">
                      {u.openPositionsCount}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right tabular-nums ${
                        u.todaysPnl === null
                          ? 'text-[#A6A6A6]'
                          : u.todaysPnl >= 0
                          ? 'text-[#00D68F]'
                          : 'text-[#FF4D5A]'
                      }`}
                    >
                      {u.todaysPnl !== null ? `${u.todaysPnl >= 0 ? '+' : ''}$${u.todaysPnl.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-[10px] text-[#A6A6A6]">
                      {u.lastSyncAt ? new Date(u.lastSyncAt).toLocaleString() : 'Never'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      </div>
      )}
    </div>
  );
}
