import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  PlugZap,
  Plus,
  Radio,
  RefreshCw,
  Server,
  Shield,
  ShieldCheck,
  Trash2,
  Unlock,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';

type TradingPermission = 'DISABLED' | 'READ_ONLY' | 'LIVE_ENABLED';
type TestType = 'connection' | 'account' | 'market_data' | 'positions';

interface SecretIndicator {
  present: boolean;
  source: 'VAULT' | 'ENV' | 'NONE';
  masked: string;
}

interface LiveAccountPosition {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'HOLD';
  quantity: number;
  entryPrice: number | null;
  unrealizedPnl: number | null;
}

interface VerifiedLiveAccountCache {
  verified: boolean;
  brokerId: string;
  brokerName: string;
  maskedAccountId: string;
  currency: string;
  balance: number | null;
  equity: number | null;
  margin: number | null;
  openPositions: LiveAccountPosition[];
  lastSyncAt: string;
}

interface BrokerAdapter {
  id: string;
  name: string;
  provider: string;
  environment: 'paper' | 'testnet' | 'live';
  enabled: boolean;
  liveTradingAllowed: boolean;
  supportsMarketData: boolean;
  supportsWebSocket: boolean;
  supportsBalances: boolean;
  supportsPositions: boolean;
  supportsOrderHistory: boolean;
  supportsOrderPlacement: boolean;
  requiredEnvVars: string[];
  credentialsConfigured: Record<string, boolean>;
  secretIndicators?: Record<string, SecretIndicator>;
  secretStorageMode?: string;
  allCredentialsPresent: boolean;
  connectionMethod?: string;
  authMethod?: string;
  accountId?: string;
  accountIdMasked?: string;
  brokerServer?: string;
  timeoutMs?: number;
  maxRetries?: number;
  readOnlyMode?: boolean;
  tradingPermission?: TradingPermission;
  disconnectedByAdmin?: boolean;
  notes: string;
  endpointUrl: string;
  reconnectEnabled: boolean;
  status: string;
  healthStatus: string;
  lastAuthVerified?: boolean;
  lastCheckedAt: string | null;
  lastSyncAt?: string | null;
  lastError: string | null;
  lastDiagnostic?: string | null;
  cachedLiveAccount?: VerifiedLiveAccountCache | null;
}

interface WsFeed {
  id: string;
  name: string;
  provider: string;
  url: string;
  authMode: string;
  authEnvVar?: string;
  authConfigured: boolean;
  enabled: boolean;
  running: boolean;
  heartbeatIntervalSec: number;
  reconnectDelayMs: number;
  maxReconnectAttempts: number;
  status: string;
  lastMessageAt: string | null;
  freshnessLabel: string;
}

interface DiagnosticEntry {
  id: string;
  ts: string;
  brokerId: string;
  testType: string;
  ok: boolean;
  status: string;
  latencyMs: number | null;
  message: string;
}

interface DemoSummary {
  simulated: boolean;
  mode: string;
  currency: string;
  availableBalance: number;
  equity: number;
  usedMargin: number;
  openPositionsCount: number;
  closedTradesCount: number;
  realizedPnl: number;
  unrealizedPnl: number;
  startingBalance: number;
  updatedAt: string;
}

interface LiveChecklist {
  brokerId: string | null;
  brokerName: string | null;
  systemGatesPassed: boolean;
  allPassed: boolean;
  gates: Array<{ id: string; label: string; passed: boolean; detail: string }>;
}

interface InventoryRow {
  category: string;
  mode: 'NO_REDEPLOY' | 'CODE_DEPLOY_REQUIRED';
  location: string;
}

interface SnapshotPayload {
  ok?: boolean;
  liveTradingMasterEnabled: boolean;
  liveTradingEnabledBy?: string | null;
  liveTradingEnabledAt?: string | null;
  accountMode?: 'DEMO' | 'LIVE';
  selectedLiveBrokerId?: string | null;
  liveActivatedAt?: string | null;
  vaultMode?: string;
  demoAccount?: DemoSummary;
  liveChecklist?: LiveChecklist;
  brokers: BrokerAdapter[];
  websockets: WsFeed[];
  diagnosticsLog?: DiagnosticEntry[];
  liveConfigInventory: InventoryRow[];
  testResult?: DiagnosticEntry;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'CONNECTED':
    case 'LIVE_TRADING_ENABLED':
      return 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]';
    case 'READ_ONLY':
    case 'CONFIGURED':
    case 'CONNECTING':
      return 'border-[#3B82F6]/50 bg-[#0B1726] text-[#60A5FA]';
    case 'TRADING_DISABLED':
    case 'STANDBY':
      return 'border-[#F59E0B]/50 bg-[#1A1308] text-[#FBBF24]';
    case 'AUTHENTICATION_FAILED':
    case 'CONNECTION_FAILED':
      return 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]';
    case 'DISCONNECTED':
    case 'NOT_CONFIGURED':
    default:
      return 'border-[#302719] bg-[#141414] text-[#A6A6A6]';
  }
}

function statusLabel(status: string): string {
  return status.replace(/_/g, ' ');
}

const PRIMARY_BROKER_IDS = ['mt5', 'exness', 'binance_spot', 'binance_futures'];

interface BrokerSectionCardProps {
  broker: BrokerAdapter;
  liveMaster: boolean;
  busyKey: string | null;
  onSaveConfig: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onSaveSecrets: (id: string, secrets: Record<string, string>) => Promise<void>;
  onClearSecrets: (id: string) => Promise<void>;
  onTest: (id: string, testType: TestType) => Promise<void>;
  onDisconnect: (id: string) => Promise<void>;
  onReconnect: (id: string) => Promise<void>;
}

function BrokerSectionCard({
  broker,
  liveMaster,
  busyKey,
  onSaveConfig,
  onSaveSecrets,
  onClearSecrets,
  onTest,
  onDisconnect,
  onReconnect,
}: BrokerSectionCardProps) {
  const [endpointUrl, setEndpointUrl] = useState(broker.endpointUrl || '');
  const [accountId, setAccountId] = useState(broker.accountId || '');
  const [brokerServer, setBrokerServer] = useState(broker.brokerServer || '');
  const [environment, setEnvironment] = useState(broker.environment);
  const [timeoutMs, setTimeoutMs] = useState(String(broker.timeoutMs ?? 10000));
  const [maxRetries, setMaxRetries] = useState(String(broker.maxRetries ?? 1));
  const [readOnlyMode, setReadOnlyMode] = useState(Boolean(broker.readOnlyMode ?? true));
  const [tradingPermission, setTradingPermission] = useState<TradingPermission>(
    broker.tradingPermission || 'READ_ONLY'
  );
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    setEndpointUrl(broker.endpointUrl || '');
    setAccountId(broker.accountId || '');
    setBrokerServer(broker.brokerServer || '');
    setEnvironment(broker.environment);
    setTimeoutMs(String(broker.timeoutMs ?? 10000));
    setMaxRetries(String(broker.maxRetries ?? 1));
    setReadOnlyMode(Boolean(broker.readOnlyMode ?? true));
    setTradingPermission(broker.tradingPermission || 'READ_ONLY');
  }, [
    broker.endpointUrl,
    broker.accountId,
    broker.brokerServer,
    broker.environment,
    broker.timeoutMs,
    broker.maxRetries,
    broker.readOnlyMode,
    broker.tradingPermission,
  ]);

  const isBinance = broker.provider === 'binance_spot' || broker.provider === 'binance_futures' || broker.provider === 'binance';
  const isOanda = broker.provider === 'oanda';
  const isExness = broker.provider === 'exness';
  const endpointManaged = isBinance || isOanda;
  const anyBusy = busyKey?.startsWith(`${broker.id}:`) ?? false;

  const handleSaveCfg = async (e: React.FormEvent) => {
    e.preventDefault();
    const patch: Record<string, unknown> = {
      environment,
      accountId,
      brokerServer,
      timeoutMs: Number(timeoutMs) || 10000,
      maxRetries: Number(maxRetries) || 0,
      readOnlyMode,
      tradingPermission,
    };
    if (!endpointManaged) {
      patch.endpointUrl = endpointUrl;
    }
    await onSaveConfig(broker.id, patch);
  };

  const handleSaveSec = async (e: React.FormEvent) => {
    e.preventDefault();
    const nonEmpty: Record<string, string> = {};
    for (const [k, v] of Object.entries(secretDrafts)) {
      if (v.trim()) nonEmpty[k] = v.trim();
    }
    if (Object.keys(nonEmpty).length === 0) return;
    await onSaveSecrets(broker.id, nonEmpty);
    setSecretDrafts({});
  };

  return (
    <div className="p-4 rounded-lg border border-[#302719] bg-[#080808] space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display font-bold text-[#F5F5F5] text-sm">{broker.name}</h3>
            <span className="px-1.5 py-0.5 rounded border border-[#302719] bg-[#141414] text-[9px] text-[#A6A6A6]">
              {broker.environment.toUpperCase()}
            </span>
          </div>
          <div className="text-[10px] text-[#A6A6A6] mt-0.5">
            {broker.connectionMethod || broker.provider.toUpperCase()} · {broker.authMethod || 'Server-Side Auth'}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`px-2 py-0.5 rounded border text-[9px] font-bold ${statusBadgeClass(broker.status)}`}>
            {statusLabel(broker.status)}
          </span>
          {broker.secretStorageMode && broker.secretStorageMode !== 'NOT_SET' && (
            <span className="px-1.5 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] text-[9px] text-[#F5D76E]">
              {broker.secretStorageMode.replace(/_/g, ' ')}
            </span>
          )}
        </div>
      </div>

      {isExness && (
        <div className="p-2.5 rounded border border-[#F59E0B]/40 bg-[#1A1308] text-[#FBBF24] text-[10px] font-sans">
          <strong>Bridge Requirement:</strong> Exness connects through an authenticated external MT5 bridge service. No direct retail Exness REST API is used or faked in this application.
        </div>
      )}

      <p className="text-[10px] text-[#A6A6A6] font-sans">{broker.notes}</p>

      {/* Editable Connection Settings */}
      <form onSubmit={handleSaveCfg} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2 border-t border-[#221D15]">
        <label className="space-y-1">
          <span className="text-[9px] text-[#A6A6A6] block">Environment</span>
          <select
            value={environment}
            onChange={(e) => setEnvironment(e.target.value as 'paper' | 'testnet' | 'live')}
            className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
          >
            {isBinance ? (
              <>
                <option value="testnet">Testnet</option>
                <option value="live">Live</option>
              </>
            ) : (
              <>
                <option value="paper">Demo / Paper</option>
                <option value="testnet">Testnet</option>
                <option value="live">Live</option>
              </>
            )}
          </select>
        </label>

        <label className="space-y-1 sm:col-span-2">
          <span className="text-[9px] text-[#A6A6A6] block">
            {endpointManaged ? 'Official Endpoint (Managed)' : 'HTTPS Bridge Endpoint URL'}
          </span>
          <input
            type="url"
            disabled={endpointManaged}
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
            placeholder="https://your-mt5-bridge.example.com"
            className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5] disabled:opacity-60"
          />
        </label>

        <label className="space-y-1">
          <span className="text-[9px] text-[#A6A6A6] block">Account ID (Masked in UI)</span>
          <input
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            placeholder={broker.accountIdMasked || 'Optional label/ID'}
            className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
          />
        </label>

        <label className="space-y-1">
          <span className="text-[9px] text-[#A6A6A6] block">Broker Server</span>
          <input
            value={brokerServer}
            onChange={(e) => setBrokerServer(e.target.value)}
            placeholder="e.g. Exness-MT5Real"
            className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
          />
        </label>

        <label className="space-y-1">
          <span className="text-[9px] text-[#A6A6A6] block">Timeout (ms)</span>
          <input
            type="number"
            min={2000}
            max={30000}
            step={500}
            value={timeoutMs}
            onChange={(e) => setTimeoutMs(e.target.value)}
            className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
          />
        </label>

        <label className="space-y-1">
          <span className="text-[9px] text-[#A6A6A6] block">Max Retries</span>
          <input
            type="number"
            min={0}
            max={3}
            value={maxRetries}
            onChange={(e) => setMaxRetries(e.target.value)}
            className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
          />
        </label>

        <label className="space-y-1">
          <span className="text-[9px] text-[#A6A6A6] block">Trading Permission</span>
          <select
            value={tradingPermission}
            onChange={(e) => {
              const next = e.target.value as TradingPermission;
              setTradingPermission(next);
              if (next === 'READ_ONLY') setReadOnlyMode(true);
              if (next === 'LIVE_ENABLED') setReadOnlyMode(false);
            }}
            className="w-full h-7 px-2 rounded bg-[#050505] border border-[#302719] text-[10px] text-[#F5F5F5]"
          >
            <option value="DISABLED">Trading Disabled</option>
            <option value="READ_ONLY">Read Only</option>
            <option value="LIVE_ENABLED" disabled={!liveMaster}>
              Live Trading Enabled {!liveMaster ? '(Unlock Master First)' : ''}
            </option>
          </select>
        </label>

        <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-2 pt-1">
          <label className="inline-flex items-center gap-1.5 text-[10px] text-[#A6A6A6] cursor-pointer">
            <input
              type="checkbox"
              checked={readOnlyMode}
              onChange={(e) => {
                setReadOnlyMode(e.target.checked);
                if (e.target.checked && tradingPermission === 'LIVE_ENABLED') {
                  setTradingPermission('READ_ONLY');
                }
              }}
              className="rounded"
            />
            <span>Enforce Read-Only Mode</span>
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="submit"
              disabled={anyBusy}
              className="h-7 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[10px] font-bold cursor-pointer disabled:opacity-50"
            >
              Save Configuration
            </button>
            <button
              type="button"
              disabled={anyBusy}
              onClick={() => void onSaveConfig(broker.id, { enabled: !broker.enabled })}
              className={`h-7 px-2.5 rounded border text-[10px] font-bold cursor-pointer ${
                broker.enabled
                  ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
                  : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
              }`}
            >
              {broker.enabled ? 'ENABLED' : 'DISABLED'}
            </button>
            <button
              type="button"
              disabled={!liveMaster || anyBusy}
              onClick={() => void onSaveConfig(broker.id, { liveTradingAllowed: !broker.liveTradingAllowed })}
              className={`h-7 px-2.5 rounded border text-[10px] cursor-pointer disabled:opacity-40 ${
                broker.liveTradingAllowed
                  ? 'border-[#FF4D5A]/60 bg-[#1F0B0D] text-[#FF4D5A]'
                  : 'border-[#302719] bg-[#141414] text-[#A6A6A6]'
              }`}
            >
              {broker.liveTradingAllowed ? 'LIVE ORDERS ALLOWED' : 'PAPER ONLY'}
            </button>
          </div>
        </div>
      </form>

      {/* Write-Only Encrypted Credentials */}
      <form onSubmit={handleSaveSec} className="p-2.5 rounded border border-[#221D15] bg-[#050505] space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-[10px] font-bold text-[#F5D76E]">
            <KeyRound className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Server-Side Encrypted Credentials (Write-Only)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="submit"
              disabled={anyBusy}
              className="h-6 px-2.5 rounded border border-[#D4AF37]/60 bg-[#1A1710] text-[#F5D76E] text-[9px] font-bold cursor-pointer disabled:opacity-40"
            >
              Save Secrets
            </button>
            <button
              type="button"
              disabled={anyBusy}
              onClick={() => void onClearSecrets(broker.id)}
              className="h-6 px-2 rounded border border-[#FF4D5A]/40 bg-[#1F0B0D] text-[#FF4D5A] text-[9px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3 h-3" /> Clear Vault
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {broker.requiredEnvVars.map((key) => {
            const ind = broker.secretIndicators?.[key];
            return (
              <label key={key} className="space-y-0.5">
                <div className="flex items-center justify-between gap-1 text-[9px]">
                  <span className="text-[#A6A6A6] truncate">{key}</span>
                  <span
                    className={
                      ind?.present
                        ? 'text-[#00D68F] font-bold'
                        : 'text-[#A6A6A6]'
                    }
                  >
                    {ind?.present ? `${ind.source} ${ind.masked || 'SET'}` : 'UNSET'}
                  </span>
                </div>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={secretDrafts[key] || ''}
                  onChange={(e) => setSecretDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
                  placeholder={ind?.present ? 'Enter new value to rotate' : `Enter ${key}`}
                  className="w-full h-7 px-2 rounded bg-[#0D0D0D] border border-[#302719] text-[10px] text-[#F5F5F5]"
                />
              </label>
            );
          })}
        </div>
      </form>

      {/* Diagnostics & Action Controls */}
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        {(
          [
            ['connection', 'Test Connection'],
            ['account', 'Test Account'],
            ['market_data', 'Test Market Data'],
            ['positions', 'Test Positions'],
          ] as Array<[TestType, string]>
        ).map(([type, label]) => (
          <button
            key={type}
            type="button"
            disabled={anyBusy}
            onClick={() => void onTest(broker.id, type)}
            className="h-7 px-2.5 rounded border border-[#3B82F6]/50 bg-[#0B1726] text-[#60A5FA] hover:border-[#60A5FA] text-[10px] font-medium cursor-pointer disabled:opacity-40"
          >
            {busyKey === `${broker.id}:${type}` ? 'Testing...' : label}
          </button>
        ))}
        <button
          type="button"
          disabled={anyBusy}
          onClick={() => void onReconnect(broker.id)}
          className="h-7 px-2.5 rounded border border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F] text-[10px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
        >
          <PlugZap className="w-3 h-3" /> Reconnect
        </button>
        <button
          type="button"
          disabled={anyBusy}
          onClick={() => void onDisconnect(broker.id)}
          className="h-7 px-2.5 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] font-medium cursor-pointer disabled:opacity-40"
        >
          Disconnect
        </button>
      </div>

      {(broker.lastDiagnostic || broker.lastError || broker.cachedLiveAccount?.verified) && (
        <div className="text-[10px] p-2 rounded border border-[#221D15] bg-[#050505] space-y-1">
          {broker.lastError ? (
            <div className="text-[#FF4D5A] flex items-start gap-1.5">
              <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{broker.lastError}</span>
            </div>
          ) : broker.lastDiagnostic ? (
            <div className="text-[#60A5FA]">{broker.lastDiagnostic}</div>
          ) : null}
          {broker.cachedLiveAccount?.verified && (
            <div className="text-[#00D68F] flex flex-wrap gap-3">
              <span>Verified ID: {broker.cachedLiveAccount.maskedAccountId}</span>
              <span>Balance: {broker.cachedLiveAccount.balance ?? 'N/A'} {broker.cachedLiveAccount.currency}</span>
              <span>Equity: {broker.cachedLiveAccount.equity ?? 'N/A'}</span>
              <span>Margin: {broker.cachedLiveAccount.margin ?? 'N/A'}</span>
              <span>Positions: {broker.cachedLiveAccount.openPositions.length}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AdminConnectivityCenter() {
  const [liveMaster, setLiveMaster] = useState(false);
  const [accountMode, setAccountMode] = useState<'DEMO' | 'LIVE'>('DEMO');
  const [vaultMode, setVaultMode] = useState<string>('EPHEMERAL_MEMORY');
  const [demoAccount, setDemoAccount] = useState<DemoSummary | null>(null);
  const [liveChecklist, setLiveChecklist] = useState<LiveChecklist | null>(null);
  const [brokers, setBrokers] = useState<BrokerAdapter[]>([]);
  const [websockets, setWebsockets] = useState<WsFeed[]>([]);
  const [diagnostics, setDiagnostics] = useState<DiagnosticEntry[]>([]);
  const [inventory, setInventory] = useState<InventoryRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Inline master lock unlock dialog (never uses window.prompt)
  const [showUnlockBox, setShowUnlockBox] = useState(false);
  const [unlockPhrase, setUnlockPhrase] = useState('');

  const [addingBroker, setAddingBroker] = useState(false);
  const [newName, setNewName] = useState('');
  const [newProvider, setNewProvider] = useState('custom');
  const [newUrl, setNewUrl] = useState('');
  const [newEnvs, setNewEnvs] = useState('');

  const applySnapshot = (res: SnapshotPayload) => {
    setLiveMaster(Boolean(res.liveTradingMasterEnabled));
    setAccountMode(res.accountMode === 'LIVE' ? 'LIVE' : 'DEMO');
    if (res.vaultMode) setVaultMode(res.vaultMode);
    if (res.demoAccount) setDemoAccount(res.demoAccount);
    if (res.liveChecklist) setLiveChecklist(res.liveChecklist);
    setBrokers(res.brokers || []);
    setWebsockets(res.websockets || []);
    if (Array.isArray(res.diagnosticsLog)) setDiagnostics(res.diagnosticsLog);
    setInventory(res.liveConfigInventory || []);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<SnapshotPayload>('/api/admin/connectivity');
      applySnapshot(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load connectivity config.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleMasterLock = async () => {
    setError(null);
    setSuccess(null);
    if (!liveMaster) {
      setShowUnlockBox(true);
      setUnlockPhrase('');
      return;
    }
    try {
      const res = await apiFetch<SnapshotPayload>('/api/admin/connectivity/live-trading-lock', {
        method: 'POST',
        body: JSON.stringify({ enabled: false }),
      });
      applySnapshot(res);
      setSuccess('Live trading master lock engaged — DEMO mode and read-only safety enforced.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to lock live trading.');
    }
  };

  const handleConfirmUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch<SnapshotPayload>('/api/admin/connectivity/live-trading-lock', {
        method: 'POST',
        body: JSON.stringify({ enabled: true, confirmationText: unlockPhrase }),
      });
      applySnapshot(res);
      setShowUnlockBox(false);
      setUnlockPhrase('');
      setSuccess('Live trading master lock unlocked (individual broker permissions still required).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock live trading.');
    }
  };

  const handleSaveConfig = async (id: string, patch: Record<string, unknown>) => {
    setError(null);
    setSuccess(null);
    setBusyKey(`${id}:config`);
    try {
      const res = await apiFetch<SnapshotPayload>(`/api/admin/connectivity/brokers/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      applySnapshot(res);
      setSuccess(`Saved configuration for "${id}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Configuration save failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveSecrets = async (id: string, secrets: Record<string, string>) => {
    setError(null);
    setSuccess(null);
    setBusyKey(`${id}:secrets`);
    try {
      const res = await apiFetch<SnapshotPayload>(`/api/admin/connectivity/brokers/${encodeURIComponent(id)}/secrets`, {
        method: 'POST',
        body: JSON.stringify({ secrets }),
      });
      applySnapshot(res);
      setSuccess(`Encrypted credentials saved server-side for "${id}". Run Test Account to verify.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save credentials.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearSecrets = async (id: string) => {
    setError(null);
    setSuccess(null);
    setBusyKey(`${id}:clear`);
    try {
      const res = await apiFetch<SnapshotPayload>(`/api/admin/connectivity/brokers/${encodeURIComponent(id)}/secrets`, {
        method: 'DELETE',
      });
      applySnapshot(res);
      setSuccess(`Cleared vault secrets for "${id}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear credentials.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleTest = async (id: string, testType: TestType) => {
    setError(null);
    setSuccess(null);
    setBusyKey(`${id}:${testType}`);
    try {
      const res = await apiFetch<SnapshotPayload>(`/api/admin/connectivity/brokers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        body: JSON.stringify({ testType }),
      });
      applySnapshot(res);
      if (res.testResult?.ok) {
        setSuccess(res.testResult.message);
      } else {
        setError(res.testResult?.message || `Test ${testType} failed.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setError(null);
    setSuccess(null);
    setBusyKey(`${id}:disconnect`);
    try {
      const res = await apiFetch<SnapshotPayload>(`/api/admin/connectivity/brokers/${encodeURIComponent(id)}/disconnect`, {
        method: 'POST',
      });
      applySnapshot(res);
      setSuccess(`Disconnected "${id}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleReconnect = async (id: string) => {
    setError(null);
    setSuccess(null);
    setBusyKey(`${id}:reconnect`);
    try {
      const res = await apiFetch<SnapshotPayload>(`/api/admin/connectivity/brokers/${encodeURIComponent(id)}/reconnect`, {
        method: 'POST',
      });
      applySnapshot(res);
      if (res.testResult?.ok) {
        setSuccess(res.testResult.message);
      } else {
        setError(res.testResult?.message || 'Reconnect test failed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reconnect failed.');
    } finally {
      setBusyKey(null);
    }
  };

  const updateWs = async (id: string, patch: Record<string, unknown>) => {
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch<SnapshotPayload>(`/api/admin/connectivity/websockets/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      applySnapshot(res);
      setSuccess(`Updated WebSocket feed "${id}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleAddBroker = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiFetch<SnapshotPayload>('/api/admin/connectivity/brokers', {
        method: 'POST',
        body: JSON.stringify({
          name: newName,
          provider: newProvider,
          endpointUrl: newUrl,
          requiredEnvVars: newEnvs.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      applySnapshot(res);
      setAddingBroker(false);
      setNewName('');
      setNewUrl('');
      setNewEnvs('');
      setSuccess('Added custom broker adapter definition.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add broker.');
    }
  };

  const primaryBrokers = PRIMARY_BROKER_IDS.map((id) => brokers.find((b) => b.id === id)).filter(
    (b): b is BrokerAdapter => Boolean(b)
  );
  const additionalBrokers = brokers.filter((b) => !PRIMARY_BROKER_IDS.includes(b.id));
  const verifiedLiveBrokers = brokers.filter((b) => b.cachedLiveAccount?.verified && b.lastAuthVerified && !b.disconnectedByAdmin);

  return (
    <div className="space-y-5 font-mono text-xs text-[#E5E5E5]">
      {/* Header */}
      <div className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-bold text-[#F5D76E]">
            Broker Connection Manager, Demo/Live &amp; WebSockets
          </h1>
          <p className="text-xs text-[#A6A6A6] font-sans">
            Configure MT5 Bridge, Exness (via MT5 Bridge), Binance Spot, and Binance Futures with write-only encrypted server storage and strict Demo/Live isolation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`h-8 px-2.5 rounded border text-[10px] font-bold inline-flex items-center ${accountMode === 'LIVE' ? 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]' : 'border-[#3B82F6]/50 bg-[#0B1726] text-[#60A5FA]'}`}>
            ACTIVE MODE: {accountMode}
          </span>
          <button
            type="button"
            onClick={() => void load()}
            className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#D4AF37]' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleToggleMasterLock()}
            className={`h-8 px-3 rounded border font-bold inline-flex items-center gap-1.5 cursor-pointer ${
              liveMaster
                ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                : 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'
            }`}
          >
            {liveMaster ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            <span>{liveMaster ? 'LIVE TRADING UNLOCKED' : 'LIVE TRADING LOCKED (SAFE)'}</span>
          </button>
        </div>
      </div>

      {/* Inline Master Lock Confirmation (replaces window.prompt) */}
      {showUnlockBox && (
        <form onSubmit={handleConfirmUnlock} className="rounded-lg border border-[#FF4D5A]/60 bg-[#1F0B0D] p-4 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-bold text-[#FF4D5A]">Unlock Master Live Trading Controls</h2>
              <p className="text-[11px] text-[#E5E5E5] font-sans">
                Type exactly <code className="font-mono font-bold text-[#F5D76E]">ENABLE LIVE TRADING</code> to unlock per-broker live permission controls.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowUnlockBox(false)}
              className="text-xs px-2 py-1 rounded border border-[#302719] bg-[#141414] cursor-pointer"
            >
              Cancel
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              autoFocus
              value={unlockPhrase}
              onChange={(e) => setUnlockPhrase(e.target.value)}
              placeholder="ENABLE LIVE TRADING"
              className="flex-1 min-w-[220px] h-8 px-2.5 rounded bg-[#050505] border border-[#FF4D5A]/50 text-[#F5F5F5]"
            />
            <button
              type="submit"
              disabled={unlockPhrase.trim() !== 'ENABLE LIVE TRADING'}
              className="h-8 px-4 rounded bg-[#FF4D5A] text-white font-bold cursor-pointer disabled:opacity-40"
            >
              Confirm Unlock
            </button>
          </div>
        </form>
      )}

      {error && (
        <div className="p-3 rounded border border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div className="p-3 rounded border border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {/* Sections 1–4: Dedicated MT5, Exness, Binance Spot, Binance Futures */}
      <div className="space-y-4">
        {primaryBrokers.map((b, idx) => (
          <section key={b.id} className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-[#D4AF37]" />
              <h2 className="font-display text-sm font-bold text-[#F5D76E]">
                {idx + 1}. {b.name}
              </h2>
            </div>
            <BrokerSectionCard
              broker={b}
              liveMaster={liveMaster}
              busyKey={busyKey}
              onSaveConfig={handleSaveConfig}
              onSaveSecrets={handleSaveSecrets}
              onClearSecrets={handleClearSecrets}
              onTest={handleTest}
              onDisconnect={handleDisconnect}
              onReconnect={handleReconnect}
            />
          </section>
        ))}
      </div>

      {/* Sections 5 & 6: Demo Account & Live Account */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-lg border border-[#3B82F6]/40 bg-[#0D0D0D] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-[#60A5FA]">5. Demo Account (Simulated)</h2>
            <span className="px-2 py-0.5 rounded border border-[#3B82F6]/50 bg-[#0B1726] text-[#60A5FA] text-[9px] font-bold">
              ISOLATED PAPER
            </span>
          </div>
          <p className="text-[11px] text-[#A6A6A6] font-sans">
            Simulated balances and paper trades never send orders to real exchanges or brokers and are strictly isolated from Live mode.
          </p>
          {demoAccount ? (
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 rounded border border-[#221D15] bg-[#080808]">
                <div className="text-[9px] text-[#A6A6A6]">Available Balance</div>
                <div className="text-sm font-bold text-[#F5F5F5] tabular-nums">
                  ${demoAccount.availableBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
              <div className="p-2.5 rounded border border-[#221D15] bg-[#080808]">
                <div className="text-[9px] text-[#A6A6A6]">Equity</div>
                <div className="text-sm font-bold text-[#00D68F] tabular-nums">
                  ${demoAccount.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
              <div className="p-2.5 rounded border border-[#221D15] bg-[#080808]">
                <div className="text-[9px] text-[#A6A6A6]">Used Margin</div>
                <div className="text-sm font-bold text-[#F5F5F5] tabular-nums">${demoAccount.usedMargin.toFixed(2)}</div>
              </div>
              <div className="p-2.5 rounded border border-[#221D15] bg-[#080808]">
                <div className="text-[9px] text-[#A6A6A6]">Positions / Closed</div>
                <div className="text-sm font-bold text-[#F5D76E] tabular-nums">
                  {demoAccount.openPositionsCount} / {demoAccount.closedTradesCount}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-[#A6A6A6]">Demo account metrics unavailable.</div>
          )}
        </section>

        <section className="rounded-lg border border-[#D4AF37]/40 bg-[#0D0D0D] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-bold text-[#F5D76E]">6. Live Account (6-Gate Safety)</h2>
            <span className={`px-2 py-0.5 rounded border text-[9px] font-bold ${verifiedLiveBrokers.length > 0 ? 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]' : 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]'}`}>
              {verifiedLiveBrokers.length > 0 ? 'VERIFIED BROKER READY' : 'NOT CONNECTED'}
            </span>
          </div>

          {verifiedLiveBrokers.length === 0 ? (
            <div className="p-2.5 rounded border border-[#FF4D5A]/40 bg-[#1F0B0D] text-[#FF4D5A] text-[10px] font-sans">
              No live broker or exchange account has been authenticated and synced. Demo balances are never substituted for Live account data.
            </div>
          ) : (
            <div className="space-y-1.5">
              {verifiedLiveBrokers.map((vb) => (
                <div key={vb.id} className="p-2.5 rounded border border-[#00D68F]/40 bg-[#0B1C16] text-[10px] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#00D68F]">{vb.name} ({vb.environment.toUpperCase()})</div>
                    <div className="text-[#E5E5E5]">ID: {vb.cachedLiveAccount?.maskedAccountId} · Synced {vb.cachedLiveAccount?.lastSyncAt ? new Date(vb.cachedLiveAccount.lastSyncAt).toLocaleTimeString() : 'N/A'}</div>
                  </div>
                  <div className="font-bold text-[#F5F5F5]">
                    {vb.cachedLiveAccount?.balance ?? 'N/A'} {vb.cachedLiveAccount?.currency}
                  </div>
                </div>
              ))}
            </div>
          )}

          {liveChecklist && (
            <div className="space-y-1 pt-1">
              {liveChecklist.gates.map((g) => (
                <div key={g.id} className="flex items-start gap-2 text-[10px]">
                  {g.passed ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#00D68F] shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-[#FF4D5A] shrink-0 mt-0.5" />
                  )}
                  <div>
                    <span className={g.passed ? 'text-[#00D68F] font-bold' : 'text-[#F5F5F5]'}>{g.label}</span>
                    <div className="text-[9px] text-[#A6A6A6] font-sans">{g.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Section 7: Connection Diagnostics */}
      <section className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-3">
        <h2 className="font-display text-sm font-bold text-[#F5D76E] flex items-center gap-1.5">
          <Activity className="w-4 h-4 text-[#D4AF37]" />
          <span>7. Connection Diagnostics Log</span>
        </h2>
        {diagnostics.length === 0 ? (
          <div className="text-[11px] text-[#A6A6A6] font-sans">
            No diagnostics recorded yet. Click any Test button on a broker section above to record real results.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-64 overflow-y-auto">
            <table className="w-full text-left text-[10px]">
              <thead className="border-b border-[#302719] text-[#A6A6A6] sticky top-0 bg-[#0D0D0D]">
                <tr>
                  <th className="py-1.5 pr-3">Time</th>
                  <th className="py-1.5 pr-3">Broker</th>
                  <th className="py-1.5 pr-3">Check</th>
                  <th className="py-1.5 pr-3">Status</th>
                  <th className="py-1.5 pr-3">Latency</th>
                  <th className="py-1.5">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221D15]">
                {diagnostics.slice(0, 30).map((d) => (
                  <tr key={d.id}>
                    <td className="py-1.5 pr-3 text-[#A6A6A6] whitespace-nowrap">
                      {new Date(d.ts).toLocaleTimeString()}
                    </td>
                    <td className="py-1.5 pr-3 text-[#F5F5F5] whitespace-nowrap">{d.brokerId}</td>
                    <td className="py-1.5 pr-3 text-[#A6A6A6] whitespace-nowrap">{d.testType}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${statusBadgeClass(d.status)}`}>
                        {statusLabel(d.status)}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3 text-[#A6A6A6] whitespace-nowrap">
                      {d.latencyMs !== null ? `${d.latencyMs}ms` : '—'}
                    </td>
                    <td className="py-1.5 text-[#E5E5E5] font-sans">{d.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 8: Security & Permissions + Additional Adapters + WebSockets */}
      <section className="rounded-lg border border-[#302719] bg-[#0D0D0D] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-[#F5D76E] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
            <span>8. Security &amp; Permissions</span>
          </h2>
          <span className="px-2 py-0.5 rounded border border-[#D4AF37]/40 bg-[#1A1710] text-[#F5D76E] text-[9px]">
            Vault Mode: {vaultMode.replace(/_/g, ' ')}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[10px] font-sans">
          <div className="p-2.5 rounded border border-[#221D15] bg-[#080808] text-[#A6A6A6]">
            <strong className="text-[#00D68F] block mb-0.5">Encrypted Write-Only Secrets</strong>
            Broker keys and tokens are encrypted server-side and never returned to the browser, stored in local storage, or sent to AI prompts.
          </div>
          <div className="p-2.5 rounded border border-[#221D15] bg-[#080808] text-[#A6A6A6]">
            <strong className="text-[#60A5FA] block mb-0.5">Endpoint Safety Validation</strong>
            Bridge URLs must use HTTP/HTTPS and cannot target loopback, private networks, or cloud metadata addresses.
          </div>
          <div className="p-2.5 rounded border border-[#221D15] bg-[#080808] text-[#A6A6A6]">
            <strong className="text-[#F5D76E] block mb-0.5">6-Gate Live Activation</strong>
            Real accounts stay isolated from Demo balances and require verified credentials, admin authorization, and explicit phrase confirmation.
          </div>
        </div>

        {vaultMode === 'EPHEMERAL_MEMORY' && (
          <div className="p-2.5 rounded border border-[#F59E0B]/40 bg-[#1A1308] text-[#FBBF24] text-[10px] font-sans">
            Set <code className="font-mono">BROKER_VAULT_KEY</code> (or <code className="font-mono">SESSION_SECRET</code>) in server environment variables so saved vault secrets persist across server restarts.
          </div>
        )}

        {/* Additional / Legacy / Custom Adapters */}
        <div className="space-y-3 pt-2 border-t border-[#221D15]">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-xs font-bold text-[#F5D76E] flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>Additional &amp; Legacy Broker Adapters</span>
            </h3>
            <button
              type="button"
              onClick={() => setAddingBroker((v) => !v)}
              className="h-7 px-2.5 rounded border border-[#D4AF37]/50 bg-[#14120D] text-[#F5D76E] text-[10px] inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3" /> Add Custom Adapter
            </button>
          </div>

          {addingBroker && (
            <form onSubmit={handleAddBroker} className="grid grid-cols-1 md:grid-cols-4 gap-2 p-3 rounded bg-[#050505] border border-[#302719]">
              <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Adapter Name" className="h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719]" />
              <select value={newProvider} onChange={(e) => setNewProvider(e.target.value)} className="h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719]">
                <option value="custom">Custom</option>
                <option value="mt5">MT5 Bridge</option>
                <option value="exness">Exness (Bridge)</option>
                <option value="binance_spot">Binance Spot</option>
                <option value="binance_futures">Binance Futures</option>
                <option value="oanda">OANDA</option>
              </select>
              <input value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="HTTPS Endpoint URL" className="h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719]" />
              <div className="flex gap-1.5">
                <input value={newEnvs} onChange={(e) => setNewEnvs(e.target.value)} placeholder="ENV_KEY_1,ENV_KEY_2" className="flex-1 h-8 px-2 rounded bg-[#0D0D0D] border border-[#302719]" />
                <button type="submit" className="px-3 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer">Save</button>
              </div>
            </form>
          )}

          <div className="space-y-3">
            {additionalBrokers.map((b) => (
              <BrokerSectionCard
                key={b.id}
                broker={b}
                liveMaster={liveMaster}
                busyKey={busyKey}
                onSaveConfig={handleSaveConfig}
                onSaveSecrets={handleSaveSecrets}
                onClearSecrets={handleClearSecrets}
                onTest={handleTest}
                onDisconnect={handleDisconnect}
                onReconnect={handleReconnect}
              />
            ))}
          </div>
        </div>

        {/* WebSocket Feed Controls */}
        <div className="space-y-2.5 pt-2 border-t border-[#221D15]">
          <h3 className="font-display text-xs font-bold text-[#F5D76E] flex items-center gap-1.5">
            <Radio className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>WebSocket Feed Controls</span>
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {websockets.map((w) => (
              <div key={w.id} className="p-3 rounded-lg border border-[#302719] bg-[#080808] space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="font-bold text-[#F5F5F5] text-xs">{w.name}</div>
                  <span className={`inline-flex items-center gap-1 text-[9px] font-bold ${w.status === 'CONNECTED' ? 'text-[#00D68F]' : w.status === 'STANDBY' ? 'text-[#FBBF24]' : 'text-[#A6A6A6]'}`}>
                    {w.status === 'CONNECTED' ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                    {w.status}
                  </span>
                </div>
                <div className="text-[10px] text-[#60A5FA] truncate">{w.url}</div>
                <div className="text-[10px] text-[#A6A6A6]">
                  Heartbeat: {w.heartbeatIntervalSec}s · Retry: {w.reconnectDelayMs}ms (max {w.maxReconnectAttempts})
                </div>
                <div className="text-[10px] text-[#A6A6A6]">
                  Auth: {w.authMode}{w.authEnvVar ? ` (${w.authEnvVar}: ${w.authConfigured ? 'SET' : 'UNSET'})` : ''}
                </div>
                <div className="text-[10px] text-[#7A7A7A]">{w.freshnessLabel}</div>
                <button
                  type="button"
                  onClick={() => void updateWs(w.id, { enabled: !w.running, running: !w.running })}
                  className={`w-full h-7 rounded border text-[10px] font-bold cursor-pointer ${w.running ? 'border-[#FF4D5A]/50 bg-[#1F0B0D] text-[#FF4D5A]' : 'border-[#00D68F]/50 bg-[#0B1C16] text-[#00D68F]'}`}
                >
                  {w.running ? 'Stop Feed' : 'Start Feed'}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Live Config vs Code Deploy Matrix */}
        <div className="space-y-2 pt-2 border-t border-[#221D15]">
          <h3 className="font-display text-xs font-bold text-[#F5D76E]">Configuration vs Code Deployment Scope</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-[#302719] text-[#A6A6A6]">
                <tr>
                  <th className="py-1.5 pr-3">Capability</th>
                  <th className="py-1.5 pr-3">Update Mode</th>
                  <th className="py-1.5">Where Managed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221D15]">
                {inventory.map((row) => (
                  <tr key={row.category}>
                    <td className="py-1.5 pr-3 text-[#F5F5F5]">{row.category}</td>
                    <td className="py-1.5 pr-3">
                      <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${row.mode === 'NO_REDEPLOY' ? 'border-[#00D68F]/40 bg-[#0B1C16] text-[#00D68F]' : 'border-[#D4AF37]/40 bg-[#1A1710] text-[#F5D76E]'}`}>
                        {row.mode === 'NO_REDEPLOY' ? 'LIVE (NO REDEPLOY)' : 'CODE DEPLOY REQUIRED'}
                      </span>
                    </td>
                    <td className="py-1.5 text-[#A6A6A6]">{row.location}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
