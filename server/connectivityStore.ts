import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { addAuditLog } from './store.ts';
import { getExnessIntegrationStatus } from './marketData.ts';
import { isOandaWsConnected } from './oandaRealtimeFeed.ts';
import { getPaperAccountState } from './paperTradingEngine.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'connectivity_config.json');
const VAULT_PATH = path.join(DATA_DIR, 'broker_secrets.enc.json');
const VAULT_SALT = 'ah-trading-broker-vault-v1';

export type BrokerAdapterId = 'oanda' | 'binance' | 'binance_spot' | 'binance_futures' | 'exness' | 'mt5' | 'custom';

export type BrokerConnectionStatus =
  | 'NOT_CONFIGURED'
  | 'CONFIGURED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'AUTHENTICATION_FAILED'
  | 'CONNECTION_FAILED'
  | 'DISCONNECTED'
  | 'READ_ONLY'
  | 'TRADING_DISABLED'
  | 'LIVE_TRADING_ENABLED';

export type TradingPermission = 'DISABLED' | 'READ_ONLY' | 'LIVE_ENABLED';
export type AccountMode = 'DEMO' | 'LIVE';
export type BrokerTestType = 'connection' | 'account' | 'market_data' | 'positions';

export interface LiveAccountPosition {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'HOLD';
  quantity: number;
  entryPrice: number | null;
  unrealizedPnl: number | null;
}

export interface VerifiedLiveAccountCache {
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

export interface BrokerDiagnosticEntry {
  id: string;
  ts: string;
  brokerId: string;
  testType: BrokerTestType | 'disconnect' | 'reconnect' | 'config' | 'secret' | 'account_mode' | 'order_guard';
  ok: boolean;
  status: BrokerConnectionStatus | string;
  latencyMs: number | null;
  message: string;
}

export interface BrokerAdapterConfig {
  id: BrokerAdapterId | string;
  name: string;
  provider: BrokerAdapterId;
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
  connectionMethod: string;
  authMethod: string;
  accountId: string;
  brokerServer: string;
  timeoutMs: number;
  maxRetries: number;
  readOnlyMode: boolean;
  tradingPermission: TradingPermission;
  disconnectedByAdmin: boolean;
  notes: string;
  endpointUrl: string;
  reconnectEnabled: boolean;
  status: BrokerConnectionStatus;
  healthStatus: 'CONNECTED' | 'STANDBY' | 'NOT_CONFIGURED' | 'ERROR';
  lastAuthVerified: boolean;
  lastCheckedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  lastDiagnostic: string | null;
  cachedLiveAccount: VerifiedLiveAccountCache | null;
}

export interface WebSocketFeedConfig {
  id: string;
  name: string;
  provider: string;
  url: string;
  authMode: 'none' | 'env_bearer' | 'env_query' | 'session';
  authEnvVar?: string;
  enabled: boolean;
  running: boolean;
  heartbeatIntervalSec: number;
  reconnectDelayMs: number;
  maxReconnectAttempts: number;
  status: 'CONNECTED' | 'STOPPED' | 'STANDBY' | 'ERROR' | 'NOT_CONFIGURED';
  lastMessageAt: string | null;
  freshnessLabel: string;
  errorLogs: Array<{ ts: string; message: string }>;
}

export interface ConnectivityState {
  liveTradingMasterEnabled: boolean;
  liveTradingEnabledBy: string | null;
  liveTradingEnabledAt: string | null;
  accountMode: AccountMode;
  selectedLiveBrokerId: string | null;
  liveActivatedAt: string | null;
  liveActivatedBy: string | null;
  brokers: BrokerAdapterConfig[];
  websockets: WebSocketFeedConfig[];
  diagnosticsLog: BrokerDiagnosticEntry[];
  updatedAt: string;
}

interface EncryptedSecretRecord {
  iv: string;
  tag: string;
  data: string;
  last4: string;
  updatedAt: string;
}

type SecretVaultMap = Record<string, Record<string, EncryptedSecretRecord>>;

const BINANCE_SPOT_HOSTS: Record<'testnet' | 'live', string> = {
  testnet: 'https://testnet.binance.vision',
  live: 'https://api.binance.com',
};

const BINANCE_FUTURES_HOSTS: Record<'testnet' | 'live', string> = {
  testnet: 'https://testnet.binancefuture.com',
  live: 'https://fapi.binance.com',
};

const OANDA_HOSTS: Record<'paper' | 'live', string> = {
  paper: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com',
};

let ephemeralVaultKey: Buffer | null = null;

function getVaultKeyInfo(): { key: Buffer; mode: 'ENCRYPTED_SERVER_VAULT' | 'EPHEMERAL_MEMORY' } {
  const configured = (process.env.BROKER_VAULT_KEY || process.env.SESSION_SECRET || '').trim();
  if (configured) {
    return {
      key: crypto.scryptSync(configured, VAULT_SALT, 32),
      mode: 'ENCRYPTED_SERVER_VAULT',
    };
  }
  if (!ephemeralVaultKey) {
    ephemeralVaultKey = crypto.randomBytes(32);
  }
  return {
    key: ephemeralVaultKey,
    mode: 'EPHEMERAL_MEMORY',
  };
}

export function maskSecretValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

export function maskAccountId(accountId: string): string {
  const trimmed = (accountId || '').trim();
  if (!trimmed) return 'UNSET';
  if (trimmed.length <= 4) return `••${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 2)}••••${trimmed.slice(-4)}`;
}

export function encryptSecretForVault(plaintext: string): EncryptedSecretRecord {
  const { key } = getVaultKeyInfo();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
    last4: plaintext.length <= 4 ? '' : plaintext.slice(-4),
    updatedAt: new Date().toISOString(),
  };
}

export function decryptSecretFromVault(record: EncryptedSecretRecord): string | null {
  try {
    const { key } = getVaultKeyInfo();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(record.data, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

function loadVault(): SecretVaultMap {
  try {
    if (!fs.existsSync(VAULT_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(VAULT_PATH, 'utf8')) as SecretVaultMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveVault(vault: SecretVaultMap): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${VAULT_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(vault, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, VAULT_PATH);
  try {
    fs.chmodSync(VAULT_PATH, 0o600);
  } catch {
    // ignore on platforms that don't support chmod
  }
}

function getSecretIndicatorMap(brokerId: string, requiredKeys: string[]) {
  const vault = loadVault();
  const brokerVault = vault[brokerId] || {};
  const indicators: Record<string, { present: boolean; source: 'VAULT' | 'ENV' | 'NONE'; masked: string }> = {};
  const credentialsConfigured: Record<string, boolean> = {};
  let hasVaultSecret = false;
  let hasEnvSecret = false;

  for (const key of requiredKeys) {
    const envVal = (process.env[key] || '').trim();
    const vaultRec = brokerVault[key];
    if (vaultRec && vaultRec.data) {
      hasVaultSecret = true;
      credentialsConfigured[key] = true;
      indicators[key] = {
        present: true,
        source: 'VAULT',
        masked: vaultRec.last4 ? `••••${vaultRec.last4}` : '••••',
      };
    } else if (envVal) {
      hasEnvSecret = true;
      credentialsConfigured[key] = true;
      indicators[key] = {
        present: true,
        source: 'ENV',
        masked: maskSecretValue(envVal),
      };
    } else {
      credentialsConfigured[key] = false;
      indicators[key] = {
        present: false,
        source: 'NONE',
        masked: '',
      };
    }
  }

  const vaultMode = getVaultKeyInfo().mode;
  const secretStorageMode = hasVaultSecret
    ? vaultMode
    : hasEnvSecret
    ? 'ENV_BACKED'
    : 'NOT_SET';

  return {
    indicators,
    credentialsConfigured,
    allCredentialsPresent: requiredKeys.length > 0 && requiredKeys.every((k) => credentialsConfigured[k]),
    secretStorageMode,
  };
}

function resolveBrokerSecret(brokerId: string, key: string): string {
  const vault = loadVault();
  const rec = vault[brokerId]?.[key];
  if (rec) {
    const plain = decryptSecretFromVault(rec);
    if (plain && plain.trim()) return plain.trim();
  }
  return (process.env[key] || '').trim();
}

function isDisallowedIp(ip: string): boolean {
  let clean = ip.trim().toLowerCase();
  if (clean.startsWith('::ffff:')) {
    clean = clean.slice(7);
  }
  const kind = net.isIP(clean);
  if (kind === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (kind === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) return true;
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function validateOutboundUrl(rawUrl: string): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Endpoint URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Endpoint URL must be a valid HTTP or HTTPS URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// endpoints are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not embed credentials inside the endpoint URL.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal'
  ) {
    return { ok: false, error: 'Private, loopback, and metadata hostnames are blocked for security.' };
  }
  if (net.isIP(host)) {
    if (isDisallowedIp(host)) {
      return { ok: false, error: 'Private, loopback, and link-local IP addresses are blocked for security.' };
    }
    return { ok: true, url: parsed };
  }
  try {
    const resolved = await dns.lookup(host, { all: true });
    if (!resolved.length || resolved.some((r) => isDisallowedIp(r.address))) {
      return { ok: false, error: 'Endpoint hostname resolves to a restricted private or loopback address.' };
    }
  } catch {
    // Allow DNS resolution failures to be handled cleanly by the connection probe
  }
  return { ok: true, url: parsed };
}

function validateOutboundUrlSync(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Endpoint URL must be a valid HTTP or HTTPS URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// endpoints are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Do not embed credentials inside the endpoint URL.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Private, loopback, and metadata hostnames are blocked for security.');
  }
  if (net.isIP(host) && isDisallowedIp(host)) {
    throw new Error('Private, loopback, and link-local IP addresses are blocked for security.');
  }
  return parsed.toString().replace(/\/$/, '');
}

function defaultBrokers(): BrokerAdapterConfig[] {
  return [
    {
      id: 'mt5',
      name: 'MetaTrader 5 Bridge Adapter',
      provider: 'mt5',
      environment: 'paper',
      enabled: false,
      liveTradingAllowed: false,
      supportsMarketData: true,
      supportsWebSocket: true,
      supportsBalances: true,
      supportsPositions: true,
      supportsOrderHistory: true,
      supportsOrderPlacement: true,
      requiredEnvVars: ['MT5_BRIDGE_URL', 'MT5_BRIDGE_TOKEN'],
      connectionMethod: 'External HTTPS MT5 Bridge Gateway',
      authMethod: 'Bearer Token (Server-Side Vault)',
      accountId: '',
      brokerServer: '',
      timeoutMs: 10_000,
      maxRetries: 1,
      readOnlyMode: true,
      tradingPermission: 'READ_ONLY',
      disconnectedByAdmin: false,
      notes: 'Connects only to an authenticated external MT5 bridge service. Broker passwords are never stored in browser storage.',
      endpointUrl: (process.env.MT5_BRIDGE_URL || '').trim(),
      reconnectEnabled: true,
      status: 'NOT_CONFIGURED',
      healthStatus: 'NOT_CONFIGURED',
      lastAuthVerified: false,
      lastCheckedAt: null,
      lastSyncAt: null,
      lastError: null,
      lastDiagnostic: null,
      cachedLiveAccount: null,
    },
    {
      id: 'exness',
      name: 'Exness Account Feed',
      provider: 'exness',
      environment: 'paper',
      enabled: false,
      liveTradingAllowed: false,
      supportsMarketData: true,
      supportsWebSocket: false,
      supportsBalances: true,
      supportsPositions: true,
      supportsOrderHistory: true,
      supportsOrderPlacement: false,
      requiredEnvVars: ['EXNESS_ACCOUNT_ID', 'EXNESS_API_TOKEN', 'EXNESS_SERVER'],
      connectionMethod: 'MT5 Bridge Service (No Direct Exness Retail REST API)',
      authMethod: 'Bridge Bearer Token + Account ID',
      accountId: '',
      brokerServer: (process.env.EXNESS_SERVER || '').trim(),
      timeoutMs: 10_000,
      maxRetries: 1,
      readOnlyMode: true,
      tradingPermission: 'READ_ONLY',
      disconnectedByAdmin: false,
      notes: 'Exness does not provide a direct public retail REST API for this app. Configure an authorized external MT5 bridge URL to sync real Exness accounts.',
      endpointUrl: '',
      reconnectEnabled: true,
      status: 'NOT_CONFIGURED',
      healthStatus: 'NOT_CONFIGURED',
      lastAuthVerified: false,
      lastCheckedAt: null,
      lastSyncAt: null,
      lastError: null,
      lastDiagnostic: null,
      cachedLiveAccount: null,
    },
    {
      id: 'binance_spot',
      name: 'Binance Spot',
      provider: 'binance_spot',
      environment: (process.env.BINANCE_SPOT_ENV || '').toLowerCase() === 'live' ? 'live' : 'testnet',
      enabled: false,
      liveTradingAllowed: false,
      supportsMarketData: true,
      supportsWebSocket: true,
      supportsBalances: true,
      supportsPositions: true,
      supportsOrderHistory: true,
      supportsOrderPlacement: true,
      requiredEnvVars: ['BINANCE_SPOT_API_KEY', 'BINANCE_SPOT_API_SECRET'],
      connectionMethod: 'Official Binance Spot REST API v3',
      authMethod: 'HMAC-SHA256 Signed Request (Read-Only Recommended First)',
      accountId: '',
      brokerServer: 'api.binance.com / testnet.binance.vision',
      timeoutMs: 10_000,
      maxRetries: 1,
      readOnlyMode: true,
      tradingPermission: 'READ_ONLY',
      disconnectedByAdmin: false,
      notes: 'Use Binance Spot Testnet keys first. Enable live trading permissions only after verifying account balances and read-only access.',
      endpointUrl: (process.env.BINANCE_SPOT_ENV || '').toLowerCase() === 'live'
        ? BINANCE_SPOT_HOSTS.live
        : BINANCE_SPOT_HOSTS.testnet,
      reconnectEnabled: true,
      status: 'NOT_CONFIGURED',
      healthStatus: 'NOT_CONFIGURED',
      lastAuthVerified: false,
      lastCheckedAt: null,
      lastSyncAt: null,
      lastError: null,
      lastDiagnostic: null,
      cachedLiveAccount: null,
    },
    {
      id: 'binance_futures',
      name: 'Binance Futures (USD-M)',
      provider: 'binance_futures',
      environment: (process.env.BINANCE_FUTURES_ENV || '').toLowerCase() === 'live' ? 'live' : 'testnet',
      enabled: false,
      liveTradingAllowed: false,
      supportsMarketData: true,
      supportsWebSocket: true,
      supportsBalances: true,
      supportsPositions: true,
      supportsOrderHistory: true,
      supportsOrderPlacement: true,
      requiredEnvVars: ['BINANCE_FUTURES_API_KEY', 'BINANCE_FUTURES_API_SECRET'],
      connectionMethod: 'Official Binance USD-M Futures REST API',
      authMethod: 'HMAC-SHA256 Signed Request (Read-Only Recommended First)',
      accountId: '',
      brokerServer: 'fapi.binance.com / testnet.binancefuture.com',
      timeoutMs: 10_000,
      maxRetries: 1,
      readOnlyMode: true,
      tradingPermission: 'READ_ONLY',
      disconnectedByAdmin: false,
      notes: 'Keep separate API keys from Spot. Test against Futures Testnet before switching to Live.',
      endpointUrl: (process.env.BINANCE_FUTURES_ENV || '').toLowerCase() === 'live'
        ? BINANCE_FUTURES_HOSTS.live
        : BINANCE_FUTURES_HOSTS.testnet,
      reconnectEnabled: true,
      status: 'NOT_CONFIGURED',
      healthStatus: 'NOT_CONFIGURED',
      lastAuthVerified: false,
      lastCheckedAt: null,
      lastSyncAt: null,
      lastError: null,
      lastDiagnostic: null,
      cachedLiveAccount: null,
    },
    {
      id: 'oanda',
      name: 'OANDA v20 (Forex & Metals)',
      provider: 'oanda',
      environment: (process.env.OANDA_ENV || '').toLowerCase() === 'live' ? 'live' : 'paper',
      enabled: true,
      liveTradingAllowed: false,
      supportsMarketData: true,
      supportsWebSocket: true,
      supportsBalances: true,
      supportsPositions: true,
      supportsOrderHistory: true,
      supportsOrderPlacement: false,
      requiredEnvVars: ['OANDA_ACCOUNT_ID', 'OANDA_API_TOKEN', 'OANDA_ENV'],
      connectionMethod: 'OANDA v20 REST & Streaming Feed',
      authMethod: 'Bearer Token (Server-Side Vault / Env)',
      accountId: '',
      brokerServer: (process.env.OANDA_ENV || '').toLowerCase() === 'live' ? 'fxTrade Live' : 'fxPractice',
      timeoutMs: 10_000,
      maxRetries: 1,
      readOnlyMode: true,
      tradingPermission: 'READ_ONLY',
      disconnectedByAdmin: false,
      notes: 'Uses existing server/oandaRealtimeFeed.ts adapter. Live order execution remains disabled until explicitly unlocked.',
      endpointUrl: (process.env.OANDA_ENV || '').toLowerCase() === 'live'
        ? OANDA_HOSTS.live
        : OANDA_HOSTS.paper,
      reconnectEnabled: true,
      status: 'NOT_CONFIGURED',
      healthStatus: 'STANDBY',
      lastAuthVerified: false,
      lastCheckedAt: null,
      lastSyncAt: null,
      lastError: null,
      lastDiagnostic: null,
      cachedLiveAccount: null,
    },
    {
      id: 'binance',
      name: 'Binance Legacy Combined Adapter',
      provider: 'binance',
      environment: 'testnet',
      enabled: false,
      liveTradingAllowed: false,
      supportsMarketData: true,
      supportsWebSocket: true,
      supportsBalances: true,
      supportsPositions: true,
      supportsOrderHistory: true,
      supportsOrderPlacement: false,
      requiredEnvVars: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
      connectionMethod: 'Legacy Binance REST API (Use Spot / Futures above)',
      authMethod: 'HMAC-SHA256 Signed Request',
      accountId: '',
      brokerServer: 'testnet.binance.vision',
      timeoutMs: 10_000,
      maxRetries: 1,
      readOnlyMode: true,
      tradingPermission: 'READ_ONLY',
      disconnectedByAdmin: false,
      notes: 'Preserved for backward compatibility. Prefer configuring dedicated Binance Spot and Binance Futures adapters above.',
      endpointUrl: 'https://testnet.binance.vision',
      reconnectEnabled: true,
      status: 'NOT_CONFIGURED',
      healthStatus: 'NOT_CONFIGURED',
      lastAuthVerified: false,
      lastCheckedAt: null,
      lastSyncAt: null,
      lastError: null,
      lastDiagnostic: null,
      cachedLiveAccount: null,
    },
  ];
}

function defaultState(): ConnectivityState {
  return {
    liveTradingMasterEnabled: false,
    liveTradingEnabledBy: null,
    liveTradingEnabledAt: null,
    accountMode: 'DEMO',
    selectedLiveBrokerId: null,
    liveActivatedAt: null,
    liveActivatedBy: null,
    brokers: defaultBrokers(),
    websockets: [
      {
        id: 'ah_internal_ws',
        name: 'AH TRADING Internal Realtime WS',
        provider: 'internal',
        url: '/ws',
        authMode: 'session',
        enabled: true,
        running: true,
        heartbeatIntervalSec: 30,
        reconnectDelayMs: 3000,
        maxReconnectAttempts: 10,
        status: 'CONNECTED',
        lastMessageAt: new Date().toISOString(),
        freshnessLabel: 'Active server bus',
        errorLogs: [],
      },
      {
        id: 'oanda_stream',
        name: 'OANDA Realtime Price Feed',
        provider: 'oanda',
        url: 'wss://stream-fxpractice.oanda.com',
        authMode: 'env_bearer',
        authEnvVar: 'OANDA_API_TOKEN',
        enabled: true,
        running: true,
        heartbeatIntervalSec: 25,
        reconnectDelayMs: 5000,
        maxReconnectAttempts: 10,
        status: 'STANDBY',
        lastMessageAt: null,
        freshnessLabel: 'Waiting for credentials/tick',
        errorLogs: [],
      },
      {
        id: 'binance_kline',
        name: 'Binance Public Market Stream',
        provider: 'binance',
        url: 'wss://stream.binance.com:9443/ws',
        authMode: 'none',
        enabled: false,
        running: false,
        heartbeatIntervalSec: 30,
        reconnectDelayMs: 5000,
        maxReconnectAttempts: 10,
        status: 'STOPPED',
        lastMessageAt: null,
        freshnessLabel: 'Stopped by admin',
        errorLogs: [],
      },
    ],
    diagnosticsLog: [],
    updatedAt: new Date().toISOString(),
  };
}

function hydrateBrokerDefaults(rawBroker: Partial<BrokerAdapterConfig>, fallback: BrokerAdapterConfig): BrokerAdapterConfig {
  return {
    ...fallback,
    ...rawBroker,
    connectionMethod: rawBroker.connectionMethod || fallback.connectionMethod,
    authMethod: rawBroker.authMethod || fallback.authMethod,
    accountId: typeof rawBroker.accountId === 'string' ? rawBroker.accountId : fallback.accountId,
    brokerServer: typeof rawBroker.brokerServer === 'string' ? rawBroker.brokerServer : fallback.brokerServer,
    timeoutMs: Number.isFinite(Number(rawBroker.timeoutMs)) ? Math.max(2000, Math.min(30000, Number(rawBroker.timeoutMs))) : fallback.timeoutMs,
    maxRetries: Number.isFinite(Number(rawBroker.maxRetries)) ? Math.max(0, Math.min(3, Math.round(Number(rawBroker.maxRetries)))) : fallback.maxRetries,
    readOnlyMode: typeof rawBroker.readOnlyMode === 'boolean' ? rawBroker.readOnlyMode : fallback.readOnlyMode,
    tradingPermission:
      rawBroker.tradingPermission === 'DISABLED' ||
      rawBroker.tradingPermission === 'READ_ONLY' ||
      rawBroker.tradingPermission === 'LIVE_ENABLED'
        ? rawBroker.tradingPermission
        : rawBroker.liveTradingAllowed
        ? 'LIVE_ENABLED'
        : fallback.tradingPermission,
    disconnectedByAdmin: Boolean(rawBroker.disconnectedByAdmin),
    status: rawBroker.status || fallback.status,
    lastAuthVerified: Boolean(rawBroker.lastAuthVerified),
    lastSyncAt: rawBroker.lastSyncAt || null,
    lastDiagnostic: rawBroker.lastDiagnostic || null,
    cachedLiveAccount: rawBroker.cachedLiveAccount || null,
  };
}

function loadState(): ConnectivityState {
  try {
    const def = defaultState();
    if (!fs.existsSync(STORE_PATH)) return def;
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<ConnectivityState>;
    const existingBrokers = Array.isArray(raw.brokers) ? raw.brokers : [];
    const byId = new Map<string, Partial<BrokerAdapterConfig>>();
    for (const b of existingBrokers) {
      if (b && b.id) byId.set(b.id, b);
    }

    const mergedBrokers: BrokerAdapterConfig[] = def.brokers.map((fb) => {
      const existing = byId.get(fb.id);
      if (existing) {
        byId.delete(fb.id);
        return hydrateBrokerDefaults(existing, fb);
      }
      return fb;
    });

    for (const leftover of byId.values()) {
      if (leftover.id && leftover.name) {
        mergedBrokers.push(
          hydrateBrokerDefaults(leftover, {
            ...def.brokers[0],
            id: leftover.id,
            name: leftover.name,
            provider: leftover.provider || 'custom',
            requiredEnvVars: Array.isArray(leftover.requiredEnvVars) ? leftover.requiredEnvVars : [],
          })
        );
      }
    }

    return {
      ...def,
      ...raw,
      accountMode: raw.accountMode === 'LIVE' ? 'LIVE' : 'DEMO',
      selectedLiveBrokerId: typeof raw.selectedLiveBrokerId === 'string' ? raw.selectedLiveBrokerId : null,
      liveActivatedAt: typeof raw.liveActivatedAt === 'string' ? raw.liveActivatedAt : null,
      liveActivatedBy: typeof raw.liveActivatedBy === 'string' ? raw.liveActivatedBy : null,
      brokers: mergedBrokers,
      websockets: Array.isArray(raw.websockets) && raw.websockets.length > 0 ? raw.websockets : def.websockets,
      diagnosticsLog: Array.isArray(raw.diagnosticsLog) ? raw.diagnosticsLog.slice(0, 100) : [],
    };
  } catch {
    return defaultState();
  }
}

function saveState(state: ConnectivityState): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  state.updatedAt = new Date().toISOString();
  state.diagnosticsLog = state.diagnosticsLog.slice(0, 100);
  const tmp = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, STORE_PATH);
}

function pushDiagnostic(
  state: ConnectivityState,
  entry: Omit<BrokerDiagnosticEntry, 'id' | 'ts'>
): BrokerDiagnosticEntry {
  const full: BrokerDiagnosticEntry = {
    id: `diag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    ts: new Date().toISOString(),
    ...entry,
  };
  state.diagnosticsLog = [full, ...state.diagnosticsLog].slice(0, 100);
  return full;
}

function deriveEffectiveStatus(
  broker: BrokerAdapterConfig,
  allPresent: boolean,
  liveMaster: boolean,
  oandaConnected: boolean
): BrokerConnectionStatus {
  if (broker.disconnectedByAdmin) return 'DISCONNECTED';
  if (broker.status === 'AUTHENTICATION_FAILED' || broker.status === 'CONNECTION_FAILED') {
    return broker.status;
  }
  if (broker.id === 'oanda' && oandaConnected) {
    if (liveMaster && broker.liveTradingAllowed && !broker.readOnlyMode && broker.tradingPermission === 'LIVE_ENABLED') {
      return 'LIVE_TRADING_ENABLED';
    }
    return broker.tradingPermission === 'DISABLED' ? 'TRADING_DISABLED' : 'READ_ONLY';
  }
  if (broker.status === 'CONNECTED' || broker.status === 'LIVE_TRADING_ENABLED' || broker.status === 'READ_ONLY' || broker.status === 'TRADING_DISABLED') {
    if (!allPresent) return 'NOT_CONFIGURED';
    if (liveMaster && broker.liveTradingAllowed && !broker.readOnlyMode && broker.tradingPermission === 'LIVE_ENABLED') {
      return 'LIVE_TRADING_ENABLED';
    }
    if (broker.tradingPermission === 'DISABLED') return 'TRADING_DISABLED';
    if (broker.readOnlyMode || broker.tradingPermission === 'READ_ONLY') return 'READ_ONLY';
    return 'CONNECTED';
  }
  if (!allPresent) {
    if (broker.provider === 'mt5' || broker.provider === 'exness') {
      return broker.endpointUrl ? 'CONFIGURED' : 'NOT_CONFIGURED';
    }
    return 'NOT_CONFIGURED';
  }
  return 'CONFIGURED';
}

function toLegacyHealth(status: BrokerConnectionStatus): 'CONNECTED' | 'STANDBY' | 'NOT_CONFIGURED' | 'ERROR' {
  if (status === 'CONNECTED' || status === 'READ_ONLY' || status === 'TRADING_DISABLED' || status === 'LIVE_TRADING_ENABLED') {
    return 'CONNECTED';
  }
  if (status === 'AUTHENTICATION_FAILED' || status === 'CONNECTION_FAILED') {
    return 'ERROR';
  }
  if (status === 'CONFIGURED' || status === 'CONNECTING' || status === 'DISCONNECTED') {
    return 'STANDBY';
  }
  return 'NOT_CONFIGURED';
}

function getEffectiveBinanceBaseUrl(broker: BrokerAdapterConfig): string {
  const env = broker.environment === 'live' ? 'live' : 'testnet';
  if (broker.provider === 'binance_futures') return BINANCE_FUTURES_HOSTS[env];
  return BINANCE_SPOT_HOSTS[env];
}

function getEffectiveOandaBaseUrl(broker: BrokerAdapterConfig): string {
  return broker.environment === 'live' ? OANDA_HOSTS.live : OANDA_HOSTS.paper;
}

export function evaluateLiveActivationChecklist(stateInput?: ConnectivityState, targetBrokerId?: string | null) {
  const state = stateInput || loadState();
  const candidates = state.brokers.filter((b) =>
    targetBrokerId ? b.id === targetBrokerId : b.id === state.selectedLiveBrokerId || (b.enabled && b.environment === 'live')
  );
  const broker =
    candidates.find((b) => b.lastAuthVerified && b.cachedLiveAccount?.verified) ||
    candidates[0] ||
    state.brokers.find((b) => b.id === state.selectedLiveBrokerId) ||
    null;

  const secretInfo = broker ? getSecretIndicatorMap(broker.id, broker.requiredEnvVars) : null;
  const isVerifiedConnected = Boolean(
    broker &&
      broker.enabled &&
      !broker.disconnectedByAdmin &&
      (broker.status === 'CONNECTED' ||
        broker.status === 'READ_ONLY' ||
        broker.status === 'TRADING_DISABLED' ||
        broker.status === 'LIVE_TRADING_ENABLED')
  );

  const gates = [
    {
      id: 'validBrokerConnection',
      label: 'Valid Verified Broker / Exchange Connection',
      passed: isVerifiedConnected && Boolean(broker?.environment === 'live'),
      detail: !broker
        ? 'No live broker adapter selected.'
        : broker.environment !== 'live'
        ? `${broker.name} is currently set to ${broker.environment.toUpperCase()} mode.`
        : isVerifiedConnected
        ? `${broker.name} connection verified.`
        : `${broker.name} status is ${broker.status}.`,
    },
    {
      id: 'credentialsAuthenticated',
      label: 'Server-Side Credentials Authenticated',
      passed: Boolean(broker && secretInfo?.allCredentialsPresent && broker.lastAuthVerified),
      detail: !broker
        ? 'Select a broker adapter first.'
        : !secretInfo?.allCredentialsPresent
        ? 'Required credentials are missing.'
        : broker.lastAuthVerified
        ? 'Authentication verified via live provider test.'
        : 'Run Test Account to verify credentials.',
    },
    {
      id: 'verifiedAccountInfo',
      label: 'Real Account Info & Balance Retrieved',
      passed: Boolean(broker?.cachedLiveAccount?.verified),
      detail: broker?.cachedLiveAccount?.verified
        ? `Account ${broker.cachedLiveAccount.maskedAccountId} synced (${broker.cachedLiveAccount.currency}).`
        : 'No verified live account snapshot retrieved yet.',
    },
    {
      id: 'explicitLiveTradingPermission',
      label: 'Explicit Live Trading Permission Enabled',
      passed: Boolean(broker && !broker.readOnlyMode && broker.tradingPermission === 'LIVE_ENABLED'),
      detail: !broker
        ? 'No broker selected.'
        : broker.readOnlyMode || broker.tradingPermission !== 'LIVE_ENABLED'
        ? `${broker.name} is locked to ${broker.readOnlyMode ? 'READ ONLY' : broker.tradingPermission}.`
        : 'Explicit live trading permission enabled on adapter.',
    },
    {
      id: 'adminAuthorization',
      label: 'Admin Master Safety Lock Authorized',
      passed: Boolean(state.liveTradingMasterEnabled && broker?.liveTradingAllowed),
      detail: !state.liveTradingMasterEnabled
        ? 'Admin master live safety lock is LOCKED.'
        : !broker?.liveTradingAllowed
        ? 'Per-broker live order authorization is OFF.'
        : 'Authorized by Admin.',
    },
    {
      id: 'userConfirmationRequired',
      label: 'Explicit Confirmation Phrase Required',
      passed: state.accountMode === 'LIVE',
      detail:
        state.accountMode === 'LIVE'
          ? `Live mode activated${state.liveActivatedAt ? ` at ${state.liveActivatedAt}` : ''}.`
          : 'Requires typing exactly: ACTIVATE LIVE ACCOUNT',
    },
  ];

  const systemGatesPassed = gates.slice(0, 5).every((g) => g.passed);

  return {
    brokerId: broker?.id || null,
    brokerName: broker?.name || null,
    systemGatesPassed,
    allPassed: gates.every((g) => g.passed),
    gates,
  };
}

export function getConnectivitySnapshot() {
  const state = loadState();
  const exness = getExnessIntegrationStatus();
  const oandaConnected = isOandaWsConnected();
  const vaultInfo = getVaultKeyInfo();

  const brokers = state.brokers.map((b) => {
    const secretMeta = getSecretIndicatorMap(b.id, b.requiredEnvVars);
    let status = deriveEffectiveStatus(b, secretMeta.allCredentialsPresent, state.liveTradingMasterEnabled, oandaConnected);
    if (b.id === 'exness' && !b.endpointUrl && !exness.configured && status !== 'DISCONNECTED') {
      status = 'NOT_CONFIGURED';
    }
    return {
      ...b,
      accountIdMasked: b.accountId ? maskAccountId(b.accountId) : '',
      credentialsConfigured: secretMeta.credentialsConfigured,
      secretIndicators: secretMeta.indicators,
      allCredentialsPresent: secretMeta.allCredentialsPresent,
      secretStorageMode: secretMeta.secretStorageMode,
      status,
      healthStatus: toLegacyHealth(status),
    };
  });

  const websockets = state.websockets.map((w) => {
    const authConfigured =
      w.authMode === 'none' ||
      w.authMode === 'session' ||
      Boolean(w.authEnvVar && (process.env[w.authEnvVar] || '').trim());
    let status = w.status;
    if (w.id === 'oanda_stream') {
      status = !w.enabled || !w.running ? 'STOPPED' : oandaConnected ? 'CONNECTED' : authConfigured ? 'STANDBY' : 'NOT_CONFIGURED';
    } else if (w.id === 'ah_internal_ws') {
      status = 'CONNECTED';
    } else if (!w.enabled || !w.running) {
      status = 'STOPPED';
    } else if (!authConfigured) {
      status = 'NOT_CONFIGURED';
    }
    return {
      ...w,
      authConfigured,
      status,
    };
  });

  const paper = getPaperAccountState();

  return {
    liveTradingMasterEnabled: state.liveTradingMasterEnabled,
    liveTradingEnabledBy: state.liveTradingEnabledBy,
    liveTradingEnabledAt: state.liveTradingEnabledAt,
    accountMode: state.accountMode,
    selectedLiveBrokerId: state.selectedLiveBrokerId,
    liveActivatedAt: state.liveActivatedAt,
    liveActivatedBy: state.liveActivatedBy,
    vaultMode: vaultInfo.mode,
    demoAccount: {
      simulated: true,
      mode: 'DEMO',
      currency: 'USD',
      availableBalance: paper.availableBalanceUsd,
      equity: paper.equityUsd,
      usedMargin: paper.usedMarginUsd,
      openPositionsCount: paper.openPositions.length,
      closedTradesCount: paper.closedTrades.length,
      realizedPnl: paper.stats.realizedPnlUsd,
      unrealizedPnl: paper.stats.unrealizedPnlUsd,
      startingBalance: paper.config.startingBalanceUsd,
      updatedAt: paper.updatedAt,
    },
    liveChecklist: evaluateLiveActivationChecklist(state, state.selectedLiveBrokerId),
    updatedAt: state.updatedAt,
    brokers,
    websockets,
    diagnosticsLog: state.diagnosticsLog.slice(0, 60),
    liveConfigInventory: [
      { category: 'AI Providers & Models', mode: 'NO_REDEPLOY', location: 'AI Providers / AI Selections / Ollama' },
      { category: 'Trading Strategies & Weights', mode: 'NO_REDEPLOY', location: 'Multi-Strategy Engine' },
      { category: 'Broker Endpoints, Secrets & Modes', mode: 'NO_REDEPLOY', location: 'Brokers, WebSockets & Live Config (Encrypted Vault)' },
      { category: 'WebSocket & Feed Controls', mode: 'NO_REDEPLOY', location: 'Brokers, WebSockets & Live Config' },
      { category: 'Instruments, Timeframes & Branding', mode: 'NO_REDEPLOY', location: 'Markets & Tools / App Branding' },
      { category: 'Feature Flags & Access Overrides', mode: 'NO_REDEPLOY', location: 'Terminal Control / User Overrides' },
      { category: 'New React UI Components', mode: 'CODE_DEPLOY_REQUIRED', location: 'AH Admin IDE → GitHub → Deploy' },
      { category: 'New Backend API Routes', mode: 'CODE_DEPLOY_REQUIRED', location: 'AH Admin IDE → GitHub → Deploy' },
      { category: 'New Broker Execution Adapters', mode: 'CODE_DEPLOY_REQUIRED', location: 'AH Admin IDE → GitHub → Deploy' },
    ],
  };
}

export function setLiveTradingMasterLock(enabled: boolean, confirmationText: string, actor: string) {
  if (enabled && confirmationText.trim() !== 'ENABLE LIVE TRADING') {
    throw new Error('To enable live trading, type exactly: ENABLE LIVE TRADING');
  }
  const state = loadState();
  state.liveTradingMasterEnabled = enabled;
  state.liveTradingEnabledBy = enabled ? actor : null;
  state.liveTradingEnabledAt = enabled ? new Date().toISOString() : null;
  if (!enabled) {
    for (const b of state.brokers) {
      b.liveTradingAllowed = false;
      if (b.tradingPermission === 'LIVE_ENABLED') {
        b.tradingPermission = 'READ_ONLY';
        b.readOnlyMode = true;
      }
    }
    state.accountMode = 'DEMO';
    state.liveActivatedAt = null;
    state.liveActivatedBy = null;
  }
  pushDiagnostic(state, {
    brokerId: 'system',
    testType: 'config',
    ok: true,
    status: enabled ? 'LIVE_TRADING_ENABLED' : 'TRADING_DISABLED',
    latencyMs: null,
    message: enabled ? `Master live safety lock unlocked by ${actor}.` : `Master live safety lock engaged by ${actor}; DEMO mode enforced.`,
  });
  saveState(state);
  addAuditLog(actor, enabled ? 'LIVE_TRADING_UNLOCKED' : 'LIVE_TRADING_LOCKED', 'live_trading_master_lock', `liveTradingMasterEnabled=${enabled}`);
  return getConnectivitySnapshot();
}

export function updateBrokerAdapter(
  id: string,
  patch: Partial<
    Pick<
      BrokerAdapterConfig,
      | 'name'
      | 'environment'
      | 'enabled'
      | 'liveTradingAllowed'
      | 'endpointUrl'
      | 'reconnectEnabled'
      | 'notes'
      | 'accountId'
      | 'brokerServer'
      | 'connectionMethod'
      | 'authMethod'
      | 'timeoutMs'
      | 'maxRetries'
      | 'readOnlyMode'
      | 'tradingPermission'
    >
  >,
  actor: string
) {
  const state = loadState();
  const broker = state.brokers.find((b) => b.id === id);
  if (!broker) throw new Error(`Broker adapter "${id}" not found.`);
  if ((patch.liveTradingAllowed || patch.tradingPermission === 'LIVE_ENABLED') && !state.liveTradingMasterEnabled) {
    throw new Error('Live trading master safety lock is OFF. Unlock master live trading first.');
  }
  if (typeof patch.name === 'string' && patch.name.trim()) broker.name = patch.name.trim().slice(0, 80);
  if (patch.environment === 'paper' || patch.environment === 'testnet' || patch.environment === 'live') {
    broker.environment = patch.environment;
    if (broker.provider === 'binance_spot') {
      broker.endpointUrl = BINANCE_SPOT_HOSTS[patch.environment === 'live' ? 'live' : 'testnet'];
    } else if (broker.provider === 'binance_futures') {
      broker.endpointUrl = BINANCE_FUTURES_HOSTS[patch.environment === 'live' ? 'live' : 'testnet'];
    } else if (broker.provider === 'oanda') {
      broker.endpointUrl = OANDA_HOSTS[patch.environment === 'live' ? 'live' : 'paper'];
    }
    // Switching environments invalidates previous verified auth/account snapshot
    broker.lastAuthVerified = false;
    broker.cachedLiveAccount = null;
  }
  if (typeof patch.enabled === 'boolean') {
    broker.enabled = patch.enabled;
    if (!patch.enabled) {
      broker.liveTradingAllowed = false;
      broker.status = 'DISCONNECTED';
      broker.disconnectedByAdmin = true;
    } else {
      broker.disconnectedByAdmin = false;
    }
  }
  if (typeof patch.liveTradingAllowed === 'boolean') broker.liveTradingAllowed = patch.liveTradingAllowed;
  if (typeof patch.endpointUrl === 'string' && broker.provider !== 'binance_spot' && broker.provider !== 'binance_futures' && broker.provider !== 'oanda') {
    const trimmed = patch.endpointUrl.trim();
    broker.endpointUrl = trimmed ? (validateOutboundUrlSync(trimmed) || '') : '';
    broker.lastAuthVerified = false;
    broker.cachedLiveAccount = null;
  }
  if (typeof patch.accountId === 'string') broker.accountId = patch.accountId.trim().slice(0, 80);
  if (typeof patch.brokerServer === 'string') broker.brokerServer = patch.brokerServer.trim().slice(0, 120);
  if (typeof patch.connectionMethod === 'string' && patch.connectionMethod.trim()) {
    broker.connectionMethod = patch.connectionMethod.trim().slice(0, 120);
  }
  if (typeof patch.authMethod === 'string' && patch.authMethod.trim()) {
    broker.authMethod = patch.authMethod.trim().slice(0, 120);
  }
  if (typeof patch.timeoutMs === 'number' && Number.isFinite(patch.timeoutMs)) {
    broker.timeoutMs = Math.max(2000, Math.min(30000, Math.round(patch.timeoutMs)));
  }
  if (typeof patch.maxRetries === 'number' && Number.isFinite(patch.maxRetries)) {
    broker.maxRetries = Math.max(0, Math.min(3, Math.round(patch.maxRetries)));
  }
  if (typeof patch.readOnlyMode === 'boolean') {
    broker.readOnlyMode = patch.readOnlyMode;
    if (patch.readOnlyMode && broker.tradingPermission === 'LIVE_ENABLED') {
      broker.tradingPermission = 'READ_ONLY';
    }
  }
  if (
    patch.tradingPermission === 'DISABLED' ||
    patch.tradingPermission === 'READ_ONLY' ||
    patch.tradingPermission === 'LIVE_ENABLED'
  ) {
    broker.tradingPermission = patch.tradingPermission;
    if (patch.tradingPermission === 'LIVE_ENABLED') {
      broker.readOnlyMode = false;
    } else if (patch.tradingPermission === 'READ_ONLY') {
      broker.readOnlyMode = true;
    }
  }
  if (typeof patch.reconnectEnabled === 'boolean') broker.reconnectEnabled = patch.reconnectEnabled;
  if (typeof patch.notes === 'string') broker.notes = patch.notes.slice(0, 360);
  broker.lastCheckedAt = new Date().toISOString();

  if (state.accountMode === 'LIVE' && state.selectedLiveBrokerId === id) {
    const check = evaluateLiveActivationChecklist(state, id);
    if (!check.systemGatesPassed) {
      state.accountMode = 'DEMO';
      state.liveActivatedAt = null;
      state.liveActivatedBy = null;
    }
  }

  pushDiagnostic(state, {
    brokerId: id,
    testType: 'config',
    ok: true,
    status: broker.status,
    latencyMs: null,
    message: `Updated ${broker.name} config (env=${broker.environment}, enabled=${broker.enabled}, perm=${broker.tradingPermission}).`,
  });
  saveState(state);
  addAuditLog(actor, 'BROKER_CONFIG_UPDATED', id, `env=${broker.environment} enabled=${broker.enabled} perm=${broker.tradingPermission}`);
  return getConnectivitySnapshot();
}

export function saveBrokerSecrets(id: string, secrets: Record<string, string>, actor: string) {
  const state = loadState();
  const broker = state.brokers.find((b) => b.id === id);
  if (!broker) throw new Error(`Broker adapter "${id}" not found.`);

  const allowedKeys = new Set(broker.requiredEnvVars);
  const vault = loadVault();
  vault[id] = vault[id] || {};
  let updatedCount = 0;

  for (const [rawKey, rawVal] of Object.entries(secrets || {})) {
    const key = rawKey.trim().toUpperCase();
    if (!allowedKeys.has(key)) continue;
    const val = typeof rawVal === 'string' ? rawVal.trim() : '';
    if (!val) continue;
    vault[id][key] = encryptSecretForVault(val);
    updatedCount++;
  }

  if (updatedCount === 0) {
    throw new Error('Provide at least one non-empty secret value to save.');
  }

  saveVault(vault);
  broker.lastAuthVerified = false;
  broker.cachedLiveAccount = null;
  broker.lastError = null;
  broker.status = 'CONFIGURED';
  broker.disconnectedByAdmin = false;

  pushDiagnostic(state, {
    brokerId: id,
    testType: 'secret',
    ok: true,
    status: 'CONFIGURED',
    latencyMs: null,
    message: `Stored ${updatedCount} encrypted credential field(s) server-side for ${broker.name}. Run Test Connection / Account to verify.`,
  });
  saveState(state);
  addAuditLog(actor, 'BROKER_SECRETS_UPDATED', id, `updatedFields=${updatedCount}`);
  return getConnectivitySnapshot();
}

export function clearBrokerSecrets(id: string, actor: string) {
  const state = loadState();
  const broker = state.brokers.find((b) => b.id === id);
  if (!broker) throw new Error(`Broker adapter "${id}" not found.`);

  const vault = loadVault();
  delete vault[id];
  saveVault(vault);

  broker.lastAuthVerified = false;
  broker.cachedLiveAccount = null;
  broker.liveTradingAllowed = false;
  broker.lastError = null;
  broker.status = 'NOT_CONFIGURED';

  if (state.accountMode === 'LIVE' && state.selectedLiveBrokerId === id) {
    state.accountMode = 'DEMO';
    state.liveActivatedAt = null;
    state.liveActivatedBy = null;
  }

  pushDiagnostic(state, {
    brokerId: id,
    testType: 'secret',
    ok: true,
    status: 'NOT_CONFIGURED',
    latencyMs: null,
    message: `Cleared vault secrets for ${broker.name}.`,
  });
  saveState(state);
  addAuditLog(actor, 'BROKER_SECRETS_CLEARED', id, 'vault_cleared');
  return getConnectivitySnapshot();
}

export function disconnectBrokerAdapter(id: string, actor: string) {
  const state = loadState();
  const broker = state.brokers.find((b) => b.id === id);
  if (!broker) throw new Error(`Broker adapter "${id}" not found.`);

  broker.disconnectedByAdmin = true;
  broker.enabled = false;
  broker.liveTradingAllowed = false;
  broker.status = 'DISCONNECTED';
  broker.lastAuthVerified = false;
  broker.cachedLiveAccount = null;
  broker.lastCheckedAt = new Date().toISOString();
  broker.lastDiagnostic = 'Disconnected by administrator.';

  if (state.accountMode === 'LIVE' && state.selectedLiveBrokerId === id) {
    state.accountMode = 'DEMO';
    state.liveActivatedAt = null;
    state.liveActivatedBy = null;
  }

  pushDiagnostic(state, {
    brokerId: id,
    testType: 'disconnect',
    ok: true,
    status: 'DISCONNECTED',
    latencyMs: null,
    message: `${broker.name} disconnected by ${actor}. Live mode reset to DEMO if active.`,
  });
  saveState(state);
  addAuditLog(actor, 'BROKER_DISCONNECTED', id, 'admin_disconnect');
  return getConnectivitySnapshot();
}

export async function reconnectBrokerAdapter(id: string, actor: string) {
  const state = loadState();
  const broker = state.brokers.find((b) => b.id === id);
  if (!broker) throw new Error(`Broker adapter "${id}" not found.`);

  broker.disconnectedByAdmin = false;
  broker.enabled = true;
  broker.lastCheckedAt = new Date().toISOString();
  saveState(state);

  return testBrokerConnection(id, 'connection', actor);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function runBinanceTest(
  broker: BrokerAdapterConfig,
  testType: BrokerTestType
): Promise<{
  ok: boolean;
  status: BrokerConnectionStatus;
  message: string;
  authVerified: boolean;
  accountCache: VerifiedLiveAccountCache | null;
}> {
  const isFutures = broker.provider === 'binance_futures';
  const baseUrl = getEffectiveBinanceBaseUrl(broker);
  const keyName = isFutures ? 'BINANCE_FUTURES_API_KEY' : broker.provider === 'binance' ? 'BINANCE_API_KEY' : 'BINANCE_SPOT_API_KEY';
  const secretName = isFutures ? 'BINANCE_FUTURES_API_SECRET' : broker.provider === 'binance' ? 'BINANCE_API_SECRET' : 'BINANCE_SPOT_API_SECRET';

  const apiKey = resolveBrokerSecret(broker.id, keyName) || resolveBrokerSecret(broker.id, 'BINANCE_API_KEY');
  const apiSecret = resolveBrokerSecret(broker.id, secretName) || resolveBrokerSecret(broker.id, 'BINANCE_API_SECRET');

  if (testType === 'market_data') {
    const pricePath = isFutures ? '/fapi/v1/ticker/price?symbol=BTCUSDT' : '/api/v3/ticker/price?symbol=BTCUSDT';
    const res = await fetchWithTimeout(`${baseUrl}${pricePath}`, { method: 'GET' }, broker.timeoutMs);
    if (!res.ok) {
      return {
        ok: false,
        status: 'CONNECTION_FAILED',
        message: `Binance ${isFutures ? 'Futures' : 'Spot'} market data returned HTTP ${res.status}.`,
        authVerified: false,
        accountCache: null,
      };
    }
    const json = (await res.json()) as { symbol?: string; price?: string };
    return {
      ok: true,
      status: apiKey && apiSecret ? 'CONFIGURED' : 'CONNECTED',
      message: `Public market data OK (${json.symbol || 'BTCUSDT'} = ${json.price || 'N/A'}) from ${new URL(baseUrl).host}.`,
      authVerified: broker.lastAuthVerified,
      accountCache: broker.cachedLiveAccount,
    };
  }

  if (!apiKey || !apiSecret) {
    return {
      ok: false,
      status: 'NOT_CONFIGURED',
      message: `Missing ${keyName} and/or ${secretName}. Credentials are required to verify Binance ${isFutures ? 'Futures' : 'Spot'} account access.`,
      authVerified: false,
      accountCache: null,
    };
  }

  const timePath = isFutures ? '/fapi/v1/time' : '/api/v3/time';
  const timeRes = await fetchWithTimeout(`${baseUrl}${timePath}`, { method: 'GET' }, broker.timeoutMs);
  if (!timeRes.ok) {
    return {
      ok: false,
      status: 'CONNECTION_FAILED',
      message: `Failed to sync server time with ${new URL(baseUrl).host} (HTTP ${timeRes.status}).`,
      authVerified: false,
      accountCache: null,
    };
  }
  const timeJson = (await timeRes.json()) as { serverTime?: number };
  const timestamp = Number(timeJson.serverTime) || Date.now();
  const query = `timestamp=${timestamp}&recvWindow=5000`;
  const signature = crypto.createHmac('sha256', apiSecret).update(query).digest('hex');

  const endpoint = isFutures ? '/fapi/v2/account' : '/api/v3/account';
  const acctRes = await fetchWithTimeout(
    `${baseUrl}${endpoint}?${query}&signature=${signature}`,
    {
      method: 'GET',
      headers: { 'X-MBX-APIKEY': apiKey },
    },
    broker.timeoutMs
  );

  const rawText = await acctRes.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    payload = {};
  }

  if (!acctRes.ok) {
    const code = Number(payload.code);
    const errMsg = typeof payload.msg === 'string' ? payload.msg : `HTTP ${acctRes.status}`;
    if (acctRes.status === 401 || acctRes.status === 403 || code === -2014 || code === -2015 || code === -1022) {
      return {
        ok: false,
        status: 'AUTHENTICATION_FAILED',
        message: `Binance rejected credentials (${errMsg}). Check API key, secret, IP whitelist, and environment (${broker.environment}).`,
        authVerified: false,
        accountCache: null,
      };
    }
    return {
      ok: false,
      status: 'CONNECTION_FAILED',
      message: `Binance request failed (${errMsg}).`,
      authVerified: false,
      accountCache: null,
    };
  }

  let balance: number | null = null;
  let equity: number | null = null;
  let margin: number | null = null;
  const openPositions: LiveAccountPosition[] = [];

  if (isFutures) {
    balance = Number.isFinite(Number(payload.totalWalletBalance)) ? Number(payload.totalWalletBalance) : null;
    equity = Number.isFinite(Number(payload.totalMarginBalance)) ? Number(payload.totalMarginBalance) : balance;
    margin = Number.isFinite(Number(payload.totalInitialMargin)) ? Number(payload.totalInitialMargin) : 0;
    const positions = Array.isArray(payload.positions) ? payload.positions : [];
    for (const p of positions) {
      const rec = p as Record<string, unknown>;
      const amt = Number(rec.positionAmt);
      if (!Number.isFinite(amt) || amt === 0) continue;
      openPositions.push({
        symbol: String(rec.symbol || ''),
        side: amt > 0 ? 'LONG' : 'SHORT',
        quantity: Math.abs(amt),
        entryPrice: Number.isFinite(Number(rec.entryPrice)) ? Number(rec.entryPrice) : null,
        unrealizedPnl: Number.isFinite(Number(rec.unrealizedProfit)) ? Number(rec.unrealizedProfit) : null,
      });
    }
  } else {
    const balances = Array.isArray(payload.balances) ? payload.balances : [];
    const usdt = balances.find((b) => String((b as Record<string, unknown>).asset || '').toUpperCase() === 'USDT') as
      | Record<string, unknown>
      | undefined;
    if (usdt) {
      const free = Number(usdt.free) || 0;
      const locked = Number(usdt.locked) || 0;
      balance = Number((free + locked).toFixed(4));
      equity = balance;
      margin = locked;
    } else {
      balance = 0;
      equity = 0;
      margin = 0;
    }
    for (const b of balances) {
      const rec = b as Record<string, unknown>;
      const free = Number(rec.free) || 0;
      const locked = Number(rec.locked) || 0;
      const total = free + locked;
      if (total > 0 && openPositions.length < 25) {
        openPositions.push({
          symbol: String(rec.asset || ''),
          side: 'HOLD',
          quantity: total,
          entryPrice: null,
          unrealizedPnl: null,
        });
      }
    }
  }

  const now = new Date().toISOString();
  const maskedAcct = broker.accountId ? maskAccountId(broker.accountId) : maskSecretValue(apiKey);
  const canTrade = Boolean(payload.canTrade);
  const accountCache: VerifiedLiveAccountCache = {
    verified: true,
    brokerId: broker.id,
    brokerName: broker.name,
    maskedAccountId: maskedAcct,
    currency: 'USDT',
    balance,
    equity,
    margin,
    openPositions,
    lastSyncAt: now,
  };

  const finalStatus: BrokerConnectionStatus =
    broker.tradingPermission === 'DISABLED'
      ? 'TRADING_DISABLED'
      : broker.readOnlyMode || broker.tradingPermission === 'READ_ONLY' || !canTrade
      ? 'READ_ONLY'
      : 'CONNECTED';

  return {
    ok: true,
    status: finalStatus,
    message:
      testType === 'positions'
        ? `Retrieved ${openPositions.length} active ${isFutures ? 'position(s)' : 'asset balance(s)'} from ${new URL(baseUrl).host}.`
        : `Authenticated ${broker.name} (${broker.environment}) on ${new URL(baseUrl).host}. USDT balance: ${balance ?? 'N/A'}.`,
    authVerified: true,
    accountCache,
  };
}

async function runBridgeTest(
  broker: BrokerAdapterConfig,
  testType: BrokerTestType
): Promise<{
  ok: boolean;
  status: BrokerConnectionStatus;
  message: string;
  authVerified: boolean;
  accountCache: VerifiedLiveAccountCache | null;
}> {
  if (!broker.endpointUrl.trim()) {
    return {
      ok: false,
      status: 'NOT_CONFIGURED',
      message:
        broker.provider === 'exness'
          ? 'Exness requires an external MT5 bridge endpoint URL. Direct retail Exness API connections are not available.'
          : 'MT5 Bridge Endpoint URL is not configured.',
      authVerified: false,
      accountCache: null,
    };
  }

  const urlCheck = await validateOutboundUrl(broker.endpointUrl);
  if (!urlCheck.ok) {
    return {
      ok: false,
      status: 'CONNECTION_FAILED',
      message: urlCheck.error,
      authVerified: false,
      accountCache: null,
    };
  }

  const tokenKey = broker.provider === 'exness' ? 'EXNESS_API_TOKEN' : 'MT5_BRIDGE_TOKEN';
  const token = resolveBrokerSecret(broker.id, tokenKey);
  const pathSuffix =
    testType === 'account' ? '/account' : testType === 'positions' ? '/positions' : testType === 'market_data' ? '/quote' : '/health';
  const base = urlCheck.url.toString().replace(/\/$/, '');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetchWithTimeout(`${base}${pathSuffix}`, { method: 'GET', headers }, broker.timeoutMs);
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: 'AUTHENTICATION_FAILED',
      message: `Bridge returned HTTP ${res.status} (authentication failed). Verify ${tokenKey}.`,
      authVerified: false,
      accountCache: null,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: 'CONNECTION_FAILED',
      message: `Bridge endpoint ${pathSuffix} returned HTTP ${res.status}.`,
      authVerified: false,
      accountCache: null,
    };
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      status: 'CONNECTION_FAILED',
      message: `Bridge responded with HTTP ${res.status} but returned invalid JSON.`,
      authVerified: false,
      accountCache: null,
    };
  }

  if (testType === 'account' || testType === 'positions') {
    const balance = Number.isFinite(Number(data.balance)) ? Number(data.balance) : null;
    const equity = Number.isFinite(Number(data.equity)) ? Number(data.equity) : balance;
    const margin = Number.isFinite(Number(data.margin)) ? Number(data.margin) : null;
    const rawPositions = Array.isArray(data.positions) ? data.positions : [];
    const openPositions: LiveAccountPosition[] = rawPositions.slice(0, 50).map((p) => {
      const rec = p as Record<string, unknown>;
      return {
        symbol: String(rec.symbol || ''),
        side: String(rec.side || '').toUpperCase() === 'SHORT' || String(rec.side || '').toUpperCase() === 'SELL' ? 'SHORT' : 'LONG',
        quantity: Number(rec.volume ?? rec.quantity ?? 0) || 0,
        entryPrice: Number.isFinite(Number(rec.openPrice ?? rec.entryPrice)) ? Number(rec.openPrice ?? rec.entryPrice) : null,
        unrealizedPnl: Number.isFinite(Number(rec.profit ?? rec.unrealizedPnl)) ? Number(rec.profit ?? rec.unrealizedPnl) : null,
      };
    });
    const acctId = String(data.accountId || broker.accountId || resolveBrokerSecret(broker.id, 'EXNESS_ACCOUNT_ID') || '');
    const cache: VerifiedLiveAccountCache = {
      verified: balance !== null || equity !== null,
      brokerId: broker.id,
      brokerName: broker.name,
      maskedAccountId: acctId ? maskAccountId(acctId) : 'BRIDGE-VERIFIED',
      currency: String(data.currency || 'USD').toUpperCase(),
      balance,
      equity,
      margin,
      openPositions,
      lastSyncAt: new Date().toISOString(),
    };
    return {
      ok: true,
      status: broker.readOnlyMode || broker.tradingPermission === 'READ_ONLY' ? 'READ_ONLY' : 'CONNECTED',
      message: `Bridge ${testType} check succeeded (${cache.maskedAccountId}, ${cache.currency} balance: ${balance ?? 'N/A'}).`,
      authVerified: Boolean(token),
      accountCache: cache.verified ? cache : null,
    };
  }

  return {
    ok: true,
    status: broker.readOnlyMode || broker.tradingPermission === 'READ_ONLY' ? 'READ_ONLY' : 'CONNECTED',
    message: `Bridge ${testType} check succeeded (HTTP ${res.status}).`,
    authVerified: Boolean(token),
    accountCache: broker.cachedLiveAccount,
  };
}

async function runOandaTest(
  broker: BrokerAdapterConfig,
  testType: BrokerTestType
): Promise<{
  ok: boolean;
  status: BrokerConnectionStatus;
  message: string;
  authVerified: boolean;
  accountCache: VerifiedLiveAccountCache | null;
}> {
  const accountId = broker.accountId || resolveBrokerSecret(broker.id, 'OANDA_ACCOUNT_ID');
  const token = resolveBrokerSecret(broker.id, 'OANDA_API_TOKEN');
  if (!accountId || !token) {
    return {
      ok: false,
      status: 'NOT_CONFIGURED',
      message: 'Missing OANDA_ACCOUNT_ID and/or OANDA_API_TOKEN.',
      authVerified: false,
      accountCache: null,
    };
  }
  const baseUrl = getEffectiveOandaBaseUrl(broker);
  const pathSuffix = testType === 'positions' ? `/v3/accounts/${encodeURIComponent(accountId)}/openPositions` : `/v3/accounts/${encodeURIComponent(accountId)}/summary`;
  const res = await fetchWithTimeout(
    `${baseUrl}${pathSuffix}`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    },
    broker.timeoutMs
  );
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: 'AUTHENTICATION_FAILED',
      message: `OANDA rejected token or account ID (HTTP ${res.status}).`,
      authVerified: false,
      accountCache: null,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: 'CONNECTION_FAILED',
      message: `OANDA API returned HTTP ${res.status}.`,
      authVerified: false,
      accountCache: null,
    };
  }
  const data = (await res.json()) as { account?: Record<string, unknown>; positions?: Array<Record<string, unknown>> };
  const acct = data.account || {};
  const balance = Number.isFinite(Number(acct.balance)) ? Number(acct.balance) : broker.cachedLiveAccount?.balance ?? null;
  const equity = Number.isFinite(Number(acct.NAV)) ? Number(acct.NAV) : balance;
  const margin = Number.isFinite(Number(acct.marginUsed)) ? Number(acct.marginUsed) : broker.cachedLiveAccount?.margin ?? null;
  const positions: LiveAccountPosition[] = Array.isArray(data.positions)
    ? data.positions.map((p) => ({
        symbol: String(p.instrument || ''),
        side: Number((p.long as Record<string, unknown> | undefined)?.units || 0) > 0 ? 'LONG' : 'SHORT',
        quantity: Math.abs(
          Number((p.long as Record<string, unknown> | undefined)?.units || 0) ||
            Number((p.short as Record<string, unknown> | undefined)?.units || 0)
        ),
        entryPrice: null,
        unrealizedPnl: Number.isFinite(Number(p.unrealizedPL)) ? Number(p.unrealizedPL) : null,
      }))
    : broker.cachedLiveAccount?.openPositions || [];

  const cache: VerifiedLiveAccountCache = {
    verified: true,
    brokerId: broker.id,
    brokerName: broker.name,
    maskedAccountId: maskAccountId(accountId),
    currency: String(acct.currency || broker.cachedLiveAccount?.currency || 'USD').toUpperCase(),
    balance,
    equity,
    margin,
    openPositions: positions,
    lastSyncAt: new Date().toISOString(),
  };

  return {
    ok: true,
    status: broker.readOnlyMode || broker.tradingPermission === 'READ_ONLY' ? 'READ_ONLY' : 'CONNECTED',
    message: `OANDA ${broker.environment} account verified (${cache.maskedAccountId}, ${cache.currency} balance: ${balance ?? 'N/A'}).`,
    authVerified: true,
    accountCache: cache,
  };
}

export async function testBrokerConnection(id: string, testType: BrokerTestType, actor: string) {
  const state = loadState();
  const broker = state.brokers.find((b) => b.id === id);
  if (!broker) throw new Error(`Broker adapter "${id}" not found.`);

  const startedAt = Date.now();
  let result: {
    ok: boolean;
    status: BrokerConnectionStatus;
    message: string;
    authVerified: boolean;
    accountCache: VerifiedLiveAccountCache | null;
  };

  try {
    if (broker.provider === 'binance_spot' || broker.provider === 'binance_futures' || broker.provider === 'binance') {
      result = await runBinanceTest(broker, testType);
    } else if (broker.provider === 'oanda') {
      result = await runOandaTest(broker, testType);
    } else {
      result = await runBridgeTest(broker, testType);
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    result = {
      ok: false,
      status: 'CONNECTION_FAILED',
      message: isAbort
        ? `Request timed out after ${broker.timeoutMs}ms.`
        : err instanceof Error
        ? err.message
        : 'Connection test failed.',
      authVerified: false,
      accountCache: null,
    };
  }

  const latencyMs = Date.now() - startedAt;
  broker.lastCheckedAt = new Date().toISOString();
  broker.lastDiagnostic = result.message;
  broker.status = result.status;
  broker.healthStatus = toLegacyHealth(result.status);
  broker.lastError = result.ok ? null : result.message;
  if (result.ok && result.authVerified) {
    broker.lastAuthVerified = true;
    broker.disconnectedByAdmin = false;
  } else if (!result.ok && (result.status === 'AUTHENTICATION_FAILED' || result.status === 'NOT_CONFIGURED')) {
    broker.lastAuthVerified = false;
    broker.cachedLiveAccount = null;
  }
  if (result.accountCache) {
    broker.cachedLiveAccount = result.accountCache;
    broker.lastSyncAt = result.accountCache.lastSyncAt;
  }

  const diag = pushDiagnostic(state, {
    brokerId: id,
    testType,
    ok: result.ok,
    status: result.status,
    latencyMs,
    message: result.message,
  });

  if (state.accountMode === 'LIVE' && state.selectedLiveBrokerId === id && !result.ok) {
    state.accountMode = 'DEMO';
    state.liveActivatedAt = null;
    state.liveActivatedBy = null;
  }

  saveState(state);
  addAuditLog(actor, 'BROKER_TEST_EXECUTED', id, `type=${testType} ok=${result.ok} status=${result.status} ms=${latencyMs}`);

  return {
    testResult: diag,
    snapshot: getConnectivitySnapshot(),
  };
}

export function getAccountSummary() {
  const state = loadState();
  const paper = getPaperAccountState();
  const checklist = evaluateLiveActivationChecklist(state, state.selectedLiveBrokerId);
  const selectedBroker = state.selectedLiveBrokerId
    ? state.brokers.find((b) => b.id === state.selectedLiveBrokerId) || null
    : null;

  const liveVerified = Boolean(selectedBroker && selectedBroker.cachedLiveAccount?.verified && selectedBroker.lastAuthVerified && !selectedBroker.disconnectedByAdmin);

  return {
    activeMode: state.accountMode,
    liveActivatedAt: state.liveActivatedAt,
    liveActivatedBy: state.liveActivatedBy,
    demo: {
      simulated: true,
      mode: 'DEMO' as const,
      label: 'DEMO ACCOUNT (SIMULATED)',
      currency: 'USD',
      startingBalance: paper.config.startingBalanceUsd,
      balance: paper.availableBalanceUsd,
      equity: paper.equityUsd,
      margin: paper.usedMarginUsd,
      realizedPnl: paper.stats.realizedPnlUsd,
      unrealizedPnl: paper.stats.unrealizedPnlUsd,
      openPositionsCount: paper.openPositions.length,
      closedTradesCount: paper.closedTrades.length,
      openPositions: paper.openPositions.map((p) => ({
        symbol: p.symbol,
        side: p.direction,
        quantity: p.remainingSize,
        entryPrice: p.entryPrice,
        unrealizedPnl: p.unrealizedPnlUsd,
      })),
      lastSyncAt: paper.updatedAt,
    },
    live: liveVerified && selectedBroker?.cachedLiveAccount
      ? {
          simulated: false,
          connected: true,
          brokerId: selectedBroker.id,
          brokerName: selectedBroker.name,
          environment: selectedBroker.environment,
          status: selectedBroker.status,
          maskedAccountId: selectedBroker.cachedLiveAccount.maskedAccountId,
          currency: selectedBroker.cachedLiveAccount.currency,
          balance: selectedBroker.cachedLiveAccount.balance,
          equity: selectedBroker.cachedLiveAccount.equity,
          margin: selectedBroker.cachedLiveAccount.margin,
          openPositions: selectedBroker.cachedLiveAccount.openPositions,
          lastSyncAt: selectedBroker.cachedLiveAccount.lastSyncAt,
          message: `Connected to ${selectedBroker.name} (${selectedBroker.environment}).`,
        }
      : {
          simulated: false,
          connected: false,
          brokerId: selectedBroker?.id || null,
          brokerName: selectedBroker?.name || null,
          environment: selectedBroker?.environment || null,
          status: selectedBroker?.status || 'NOT_CONFIGURED',
          maskedAccountId: null,
          currency: null,
          balance: null,
          equity: null,
          margin: null,
          openPositions: [],
          lastSyncAt: null,
          message: selectedBroker
            ? `Live account is not verified (${selectedBroker.status}). Demo balance is never shown in Live mode.`
            : 'Live account is not connected. Configure and verify a broker in Admin Panel first.',
        },
    liveChecklist: checklist,
  };
}

export function setAccountMode(
  mode: AccountMode,
  brokerId: string | null | undefined,
  confirmationText: string,
  actor: string
) {
  const state = loadState();
  if (mode === 'DEMO') {
    state.accountMode = 'DEMO';
    state.liveActivatedAt = null;
    state.liveActivatedBy = null;
    if (brokerId) state.selectedLiveBrokerId = brokerId;
    pushDiagnostic(state, {
      brokerId: 'system',
      testType: 'account_mode',
      ok: true,
      status: 'CONFIGURED',
      latencyMs: null,
      message: `Switched account mode to DEMO (simulated) by ${actor}.`,
    });
    saveState(state);
    addAuditLog(actor, 'ACCOUNT_MODE_DEMO', 'account_mode', 'mode=DEMO');
    return getAccountSummary();
  }

  const targetId = brokerId || state.selectedLiveBrokerId;
  const checklist = evaluateLiveActivationChecklist(state, targetId);
  if (!checklist.systemGatesPassed) {
    const failed = checklist.gates
      .slice(0, 5)
      .filter((g) => !g.passed)
      .map((g) => `${g.label}: ${g.detail}`)
      .join(' | ');
    throw new Error(`Cannot activate LIVE ACCOUNT — safety gates failed: ${failed}`);
  }
  if (confirmationText.trim() !== 'ACTIVATE LIVE ACCOUNT') {
    throw new Error('To activate LIVE ACCOUNT, type exactly: ACTIVATE LIVE ACCOUNT');
  }

  state.accountMode = 'LIVE';
  state.selectedLiveBrokerId = checklist.brokerId;
  state.liveActivatedAt = new Date().toISOString();
  state.liveActivatedBy = actor;
  pushDiagnostic(state, {
    brokerId: checklist.brokerId || 'system',
    testType: 'account_mode',
    ok: true,
    status: 'LIVE_TRADING_ENABLED',
    latencyMs: null,
    message: `LIVE ACCOUNT activated by ${actor} on ${checklist.brokerName || checklist.brokerId}.`,
  });
  saveState(state);
  addAuditLog(actor, 'ACCOUNT_MODE_LIVE_ACTIVATED', checklist.brokerId || 'account_mode', 'mode=LIVE');
  return getAccountSummary();
}

export function submitLiveOrderGuard(
  input: {
    symbol?: string;
    side?: string;
    quantity?: number;
    orderConfirmed?: boolean;
  },
  actor: string
): { allowed: false; status: number; error: string } {
  const state = loadState();
  if (state.accountMode !== 'LIVE') {
    return {
      allowed: false,
      status: 403,
      error: 'LIVE ACCOUNT mode is not active. Real orders are strictly blocked while in DEMO mode.',
    };
  }
  const checklist = evaluateLiveActivationChecklist(state, state.selectedLiveBrokerId);
  if (!checklist.systemGatesPassed) {
    return {
      allowed: false,
      status: 403,
      error: 'One or more mandatory live safety gates failed. Real order submission blocked.',
    };
  }
  if (input.orderConfirmed !== true) {
    return {
      allowed: false,
      status: 403,
      error: 'Explicit per-order confirmation is required before submitting any real order.',
    };
  }
  const symbol = String(input.symbol || '').trim().toUpperCase();
  const side = String(input.side || '').trim().toUpperCase();
  const qty = Number(input.quantity);
  if (!symbol || !['BUY', 'SELL'].includes(side) || !Number.isFinite(qty) || qty <= 0) {
    return {
      allowed: false,
      status: 400,
      error: 'Valid symbol, side (BUY/SELL), and positive quantity are required.',
    };
  }
  pushDiagnostic(state, {
    brokerId: state.selectedLiveBrokerId || 'system',
    testType: 'order_guard',
    ok: false,
    status: 'TRADING_DISABLED',
    latencyMs: null,
    message: `Order guard verified request (${side} ${qty} ${symbol}) by ${actor}; direct live routing is held until broker execution bridge confirms signing.`,
  });
  saveState(state);
  addAuditLog(actor, 'LIVE_ORDER_GUARD_HELD', state.selectedLiveBrokerId || 'live', `${side} ${qty} ${symbol}`);
  return {
    allowed: false,
    status: 403,
    error: 'Order safety gates passed, but automated live order routing is held for safety in this preview build. Place live trades directly in your broker terminal after reviewing the setup.',
  };
}

export function addCustomBrokerAdapter(
  input: { name: string; provider: BrokerAdapterId; endpointUrl: string; requiredEnvVars: string[]; notes?: string },
  actor: string
) {
  const state = loadState();
  const cleanUrl = input.endpointUrl ? (validateOutboundUrlSync(input.endpointUrl) || '') : '';
  const cleanId = `${input.provider}-${Date.now().toString(36)}`;
  state.brokers.push({
    id: cleanId,
    name: input.name.trim().slice(0, 80),
    provider: input.provider || 'custom',
    environment: 'paper',
    enabled: false,
    liveTradingAllowed: false,
    supportsMarketData: true,
    supportsWebSocket: true,
    supportsBalances: true,
    supportsPositions: true,
    supportsOrderHistory: true,
    supportsOrderPlacement: false,
    requiredEnvVars: input.requiredEnvVars.map((k) => k.trim().toUpperCase()).filter((k) => /^[A-Z0-9_]+$/.test(k)).slice(0, 8),
    connectionMethod: 'Custom Authenticated HTTPS Bridge',
    authMethod: 'Bearer Token (Server-Side Vault)',
    accountId: '',
    brokerServer: '',
    timeoutMs: 10_000,
    maxRetries: 1,
    readOnlyMode: true,
    tradingPermission: 'READ_ONLY',
    disconnectedByAdmin: false,
    notes: (input.notes || '').slice(0, 300),
    endpointUrl: cleanUrl.slice(0, 200),
    reconnectEnabled: true,
    status: 'NOT_CONFIGURED',
    healthStatus: 'NOT_CONFIGURED',
    lastAuthVerified: false,
    lastCheckedAt: null,
    lastSyncAt: null,
    lastError: null,
    lastDiagnostic: null,
    cachedLiveAccount: null,
  });
  saveState(state);
  addAuditLog(actor, 'BROKER_ADDED', cleanId, `Added adapter ${input.name}`);
  return getConnectivitySnapshot();
}

export function updateWebSocketFeed(
  id: string,
  patch: Partial<Pick<WebSocketFeedConfig, 'name' | 'url' | 'enabled' | 'running' | 'heartbeatIntervalSec' | 'reconnectDelayMs' | 'maxReconnectAttempts'>>,
  actor: string
) {
  const state = loadState();
  const ws = state.websockets.find((w) => w.id === id);
  if (!ws) throw new Error(`WebSocket feed "${id}" not found.`);
  if (typeof patch.name === 'string' && patch.name.trim()) ws.name = patch.name.trim().slice(0, 80);
  if (typeof patch.url === 'string' && patch.url.trim()) {
    const u = patch.url.trim();
    if (!/^(\/ws|wss?:\/\/)/i.test(u)) {
      throw new Error('WebSocket URL must start with ws://, wss://, or /ws.');
    }
    ws.url = u.slice(0, 240);
  }
  if (typeof patch.enabled === 'boolean') ws.enabled = patch.enabled;
  if (typeof patch.running === 'boolean') ws.running = patch.running;
  if (typeof patch.heartbeatIntervalSec === 'number') {
    ws.heartbeatIntervalSec = Math.max(5, Math.min(300, Math.round(patch.heartbeatIntervalSec)));
  }
  if (typeof patch.reconnectDelayMs === 'number') {
    ws.reconnectDelayMs = Math.max(1000, Math.min(60_000, Math.round(patch.reconnectDelayMs)));
  }
  if (typeof patch.maxReconnectAttempts === 'number') {
    ws.maxReconnectAttempts = Math.max(0, Math.min(100, Math.round(patch.maxReconnectAttempts)));
  }
  ws.freshnessLabel = ws.enabled && ws.running ? 'Configured (live)' : 'Stopped by admin';
  saveState(state);
  addAuditLog(actor, 'WEBSOCKET_CONFIG_UPDATED', id, `enabled=${ws.enabled} running=${ws.running}`);
  return getConnectivitySnapshot();
}
