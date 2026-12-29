import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Express } from 'express';
import { type AuthedRequest, requireAdminSession, requireSession } from './auth.ts';

export interface BinanceSpotSummary {
  estimatedUsd: number;
  availableUsd: number;
  lockedUsd: number;
  updatedAt: string;
}

export interface BinanceFuturesPosition {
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

export interface BinanceFuturesAssetBalance {
  asset: string;
  walletBalance: number;
  availableBalance: number;
  unrealizedProfit: number;
}

export interface BinanceFuturesSummary {
  availableBalance: number;
  totalWalletBalance: number;
  totalUnrealizedProfit: number;
  totalMarginBalance: number;
  positions: BinanceFuturesPosition[];
  assets: BinanceFuturesAssetBalance[];
  updatedAt: string;
  lastError?: string | null;
}

export interface BinanceAccountPublic {
  id: string;
  traderId: string;
  label: string;
  apiKeyMasked: string;
  testnet: boolean;
  enableFutures?: boolean;
  futuresTestnet?: boolean;
  status: 'CONNECTED' | 'ERROR' | 'DISCONNECTED';
  permissions: string[];
  canTrade: boolean;
  canWithdraw: boolean;
  canDeposit: boolean;
  accountType: string;
  balances: Array<{ asset: string; free: number; locked: number; usdValue?: number }>;
  spotSummary?: BinanceSpotSummary | null;
  futuresSummary?: BinanceFuturesSummary | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

interface BinanceAccountInternal extends BinanceAccountPublic {
  apiKeyEnc: string;
  apiSecretEnc: string;
}

interface BinanceAdapterConfig {
  enabled: boolean;
  allowTestnet: boolean;
  allowLiveSpot: boolean;
  allowLiveFutures: boolean;
  allowOrderExecution: boolean;
  maxAccountsPerUser: number;
  baseUrlLive: string;
  baseUrlTestnet: string;
  baseUrlFuturesLive: string;
  baseUrlFuturesTestnet: string;
  updatedAt: string;
}

interface BinanceStoreState {
  config: BinanceAdapterConfig;
  accounts: BinanceAccountInternal[];
  auditLogs: Array<{ id: string; actor: string; action: string; detail: string; at: string }>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'binance_accounts.json');
const SECRET_PATH = path.join(DATA_DIR, '.session_secret');

function getEncryptionKey(): Buffer {
  const envKey = process.env.AH_CREDENTIAL_KEY || process.env.SESSION_SECRET || '';
  if (envKey.length >= 16) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  try {
    if (fs.existsSync(SECRET_PATH)) {
      const s = fs.readFileSync(SECRET_PATH, 'utf8').trim();
      if (s.length >= 16) {
        return crypto.createHash('sha256').update(`ah-binance-enc:${s}`).digest();
      }
    }
  } catch {
    // ignore
  }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, '.binance_fallback_key'), generated, { mode: 0o600 });
  } catch {
    // ignore
  }
  return crypto.createHash('sha256').update(generated).digest();
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(encoded: string): string {
  const parts = String(encoded || '').split(':');
  if (parts.length !== 3) throw new Error('Invalid encrypted credential envelope.');
  const [ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}

export function maskApiKey(apiKey: string): string {
  const k = apiKey.trim();
  if (k.length <= 8) return '****';
  return `${k.slice(0, 4)}****${k.slice(-4)}`;
}

export function signBinanceQuery(queryString: string, apiSecret: string): string {
  return crypto.createHmac('sha256', apiSecret).update(queryString).digest('hex');
}

const DEFAULT_STATE: BinanceStoreState = {
  config: {
    enabled: true,
    allowTestnet: true,
    allowLiveSpot: true,
    allowLiveFutures: true,
    allowOrderExecution: true,
    maxAccountsPerUser: 3,
    baseUrlLive: 'https://api.binance.com',
    baseUrlTestnet: 'https://testnet.binance.vision',
    baseUrlFuturesLive: 'https://fapi.binance.com',
    baseUrlFuturesTestnet: 'https://testnet.binancefuture.com',
    updatedAt: new Date().toISOString(),
  },
  accounts: [],
  auditLogs: [],
};

let cache: BinanceStoreState | null = null;

function loadState(): BinanceStoreState {
  if (cache) return cache;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<BinanceStoreState>;
      cache = {
        config: { ...DEFAULT_STATE.config, ...(parsed.config || {}) },
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      };
      return cache;
    }
  } catch {
    // ignore corrupt store
  }
  cache = { ...DEFAULT_STATE, config: { ...DEFAULT_STATE.config }, accounts: [], auditLogs: [] };
  return cache;
}

function saveState(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(loadState(), null, 2), { mode: 0o600 });
  } catch {
    // ignore
  }
}

function addAudit(actor: string, action: string, detail: string): void {
  const st = loadState();
  st.auditLogs.unshift({
    id: `bin_log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    actor,
    action,
    detail,
    at: new Date().toISOString(),
  });
  st.auditLogs = st.auditLogs.slice(0, 120);
  saveState();
}

function toPublic(rec: BinanceAccountInternal): BinanceAccountPublic {
  const { apiKeyEnc: _k, apiSecretEnc: _s, ...pub } = rec;
  return pub;
}

function getSpotBaseUrl(st: BinanceStoreState, testnet: boolean): string {
  return testnet ? st.config.baseUrlTestnet : st.config.baseUrlLive;
}

function getFuturesBaseUrl(st: BinanceStoreState, testnet: boolean): string {
  return testnet ? st.config.baseUrlFuturesTestnet : st.config.baseUrlFuturesLive;
}

async function signedBinanceFetch<T>(params: {
  baseUrl: string;
  endpoint: string;
  method?: 'GET' | 'POST' | 'DELETE';
  query?: Record<string, string | number>;
  apiKey: string;
  apiSecret: string;
}): Promise<{ ok: true; data: T; latencyMs: number } | { ok: false; status: number; code?: number; error: string }> {
  const startedAt = Date.now();
  const qsParams = new URLSearchParams();
  if (params.query) {
    for (const [k, v] of Object.entries(params.query)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        qsParams.set(k, String(v));
      }
    }
  }
  qsParams.set('recvWindow', '5000');
  qsParams.set('timestamp', String(Date.now()));
  const qs = qsParams.toString();
  const signature = signBinanceQuery(qs, params.apiSecret);
  const url = `${params.baseUrl}${params.endpoint}?${qs}&signature=${signature}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const res = await fetch(url, {
      method: params.method || 'GET',
      headers: {
        'X-MBX-APIKEY': params.apiKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      return { ok: false, status: res.status, error: `Unexpected non-JSON response from Binance (HTTP ${res.status}).` };
    }
    if (!res.ok) {
      const code = typeof json.code === 'number' ? json.code : undefined;
      const msg = typeof json.msg === 'string' ? json.msg : `Binance API rejected request (HTTP ${res.status}).`;
      if (res.status === 451) {
        return {
          ok: false,
          status: 451,
          code,
          error:
            'Binance blocked this request (HTTP 451) because the server region is restricted. Last valid balances are preserved until a supported deployment region responds.',
        };
      }
      if (res.status === 429 || res.status === 418) {
        return {
          ok: false,
          status: res.status,
          code,
          error: 'Binance API rate limit reached. Cached balances are preserved — please wait before retrying.',
        };
      }
      return { ok: false, status: res.status, code, error: msg };
    }
    return { ok: true, data: json as T, latencyMs };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 502, error: `Unable to reach Binance API: ${msg}` };
  }
}

const priceCache = new Map<string, { at: number; map: Map<string, number> }>();

async function fetchSpotUsdPrices(baseUrl: string): Promise<Map<string, number>> {
  const existing = priceCache.get(baseUrl);
  if (existing && Date.now() - existing.at < 20_000) {
    return existing.map;
  }
  const map = new Map<string, number>([
    ['USDT', 1],
    ['USDC', 1],
    ['FDUSD', 1],
    ['BUSD', 1],
    ['TUSD', 1],
    ['USD', 1],
  ]);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${baseUrl}/api/v3/ticker/price`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const list = (await res.json()) as Array<{ symbol?: string; price?: string }>;
      if (Array.isArray(list)) {
        for (const item of list) {
          const sym = String(item.symbol || '');
          const px = Number(item.price);
          if (!Number.isFinite(px) || px <= 0) continue;
          if (sym.endsWith('USDT')) {
            const base = sym.slice(0, -4);
            if (!map.has(base)) map.set(base, px);
          } else if (sym.endsWith('USDC')) {
            const base = sym.slice(0, -4);
            if (!map.has(base)) map.set(base, px);
          }
        }
        priceCache.set(baseUrl, { at: Date.now(), map });
      }
    }
  } catch {
    // non-fatal; return stablecoin map or previous cache
    if (existing) return existing.map;
  }
  return map;
}

function summarizeSpotBalances(
  rawBalances: Array<{ asset: string; free: string; locked: string }>,
  usdPrices: Map<string, number>
): {
  balances: Array<{ asset: string; free: number; locked: number; usdValue?: number }>;
  spotSummary: BinanceSpotSummary;
} {
  let availableUsd = 0;
  let lockedUsd = 0;
  const balances = (rawBalances || [])
    .map((b) => {
      const asset = String(b.asset || '').toUpperCase();
      const free = Number(b.free) || 0;
      const locked = Number(b.locked) || 0;
      const px = usdPrices.get(asset);
      const usdValue = px !== undefined ? Number(((free + locked) * px).toFixed(2)) : undefined;
      if (px !== undefined) {
        availableUsd += free * px;
        lockedUsd += locked * px;
      }
      return { asset, free, locked, ...(usdValue !== undefined ? { usdValue } : {}) };
    })
    .filter((b) => b.free > 0 || b.locked > 0)
    .sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0))
    .slice(0, 80);

  return {
    balances,
    spotSummary: {
      estimatedUsd: Number((availableUsd + lockedUsd).toFixed(2)),
      availableUsd: Number(availableUsd.toFixed(2)),
      lockedUsd: Number(lockedUsd.toFixed(2)),
      updatedAt: new Date().toISOString(),
    },
  };
}

interface ExchangeSymbolMeta {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  minQty?: number;
  maxQty?: number;
  stepSize?: number;
  minPrice?: number;
  maxPrice?: number;
  tickSize?: number;
  minNotional?: number;
}

const exchangeMetaCache = new Map<string, { at: number; meta: ExchangeSymbolMeta }>();

async function fetchSymbolExchangeMeta(
  baseUrl: string,
  symbol: string,
  market: 'SPOT' | 'FUTURES'
): Promise<ExchangeSymbolMeta | null> {
  const cacheKey = `${market}:${baseUrl}:${symbol}`;
  const cached = exchangeMetaCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 60_000) {
    return cached.meta;
  }
  const url =
    market === 'FUTURES'
      ? `${baseUrl}/fapi/v1/exchangeInfo`
      : `${baseUrl}/api/v3/exchangeInfo?symbol=${encodeURIComponent(symbol)}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      symbols?: Array<{
        symbol?: string;
        status?: string;
        contractStatus?: string;
        baseAsset?: string;
        quoteAsset?: string;
        filters?: Array<Record<string, string | number | undefined>>;
      }>;
    };
    const row = (json.symbols || []).find((s) => String(s.symbol || '').toUpperCase() === symbol);
    if (!row) return null;
    const filters = row.filters || [];
    const lot = filters.find((f) => f.filterType === 'LOT_SIZE');
    const px = filters.find((f) => f.filterType === 'PRICE_FILTER');
    const notional = filters.find((f) => f.filterType === 'MIN_NOTIONAL' || f.filterType === 'NOTIONAL');
    const meta: ExchangeSymbolMeta = {
      symbol,
      status: String(row.status || row.contractStatus || 'TRADING').toUpperCase(),
      baseAsset: String(row.baseAsset || ''),
      quoteAsset: String(row.quoteAsset || 'USDT'),
      minQty: lot?.minQty !== undefined ? Number(lot.minQty) : undefined,
      maxQty: lot?.maxQty !== undefined ? Number(lot.maxQty) : undefined,
      stepSize: lot?.stepSize !== undefined ? Number(lot.stepSize) : undefined,
      minPrice: px?.minPrice !== undefined ? Number(px.minPrice) : undefined,
      maxPrice: px?.maxPrice !== undefined ? Number(px.maxPrice) : undefined,
      tickSize: px?.tickSize !== undefined ? Number(px.tickSize) : undefined,
      minNotional:
        notional?.minNotional !== undefined
          ? Number(notional.minNotional)
          : notional?.notional !== undefined
          ? Number(notional.notional)
          : undefined,
    };
    exchangeMetaCache.set(cacheKey, { at: Date.now(), meta });
    return meta;
  } catch {
    return null;
  }
}

export function validateBinanceOrderFilters(params: {
  quantity: number;
  type: 'MARKET' | 'LIMIT';
  price?: number;
  refPrice?: number;
  meta: ExchangeSymbolMeta;
}): string | null {
  const { quantity, type, price, refPrice, meta } = params;
  if (meta.status !== 'TRADING') {
    return `${meta.symbol} is not currently in TRADING status on Binance (${meta.status}).`;
  }
  if (meta.minQty && quantity < meta.minQty) {
    return `Quantity ${quantity} is below Binance minimum (${meta.minQty}) for ${meta.symbol}.`;
  }
  if (meta.maxQty && meta.maxQty > 0 && quantity > meta.maxQty) {
    return `Quantity ${quantity} exceeds Binance maximum (${meta.maxQty}) for ${meta.symbol}.`;
  }
  if (meta.stepSize && meta.stepSize > 0) {
    const steps = quantity / meta.stepSize;
    if (Math.abs(steps - Math.round(steps)) > 1e-4) {
      return `Quantity ${quantity} must align with Binance step size ${meta.stepSize} for ${meta.symbol}.`;
    }
  }
  if (type === 'LIMIT' && price !== undefined) {
    if (meta.minPrice && meta.minPrice > 0 && price < meta.minPrice) {
      return `Limit price ${price} is below Binance minimum (${meta.minPrice}) for ${meta.symbol}.`;
    }
    if (meta.maxPrice && meta.maxPrice > 0 && price > meta.maxPrice) {
      return `Limit price ${price} exceeds Binance maximum (${meta.maxPrice}) for ${meta.symbol}.`;
    }
    if (meta.tickSize && meta.tickSize > 0) {
      const ticks = price / meta.tickSize;
      if (Math.abs(ticks - Math.round(ticks)) > 1e-4) {
        return `Limit price ${price} must align with Binance tick size ${meta.tickSize} for ${meta.symbol}.`;
      }
    }
  }
  const effectivePrice = type === 'LIMIT' ? price : refPrice;
  if (meta.minNotional && meta.minNotional > 0 && effectivePrice && effectivePrice > 0) {
    const notional = quantity * effectivePrice;
    if (notional + 1e-6 < meta.minNotional) {
      return `Order notional ($${notional.toFixed(2)}) is below Binance minimum ($${meta.minNotional}) for ${meta.symbol}.`;
    }
  }
  return null;
}

async function fetchFuturesSnapshot(params: {
  futuresBaseUrl: string;
  apiKey: string;
  apiSecret: string;
}): Promise<{ ok: true; summary: BinanceFuturesSummary } | { ok: false; status: number; error: string }> {
  const [accRes, posRes] = await Promise.all([
    signedBinanceFetch<{
      availableBalance?: string;
      totalWalletBalance?: string;
      totalUnrealizedProfit?: string;
      totalMarginBalance?: string;
      assets?: Array<{
        asset?: string;
        walletBalance?: string;
        availableBalance?: string;
        unrealizedProfit?: string;
      }>;
    }>({
      baseUrl: params.futuresBaseUrl,
      endpoint: '/fapi/v2/account',
      apiKey: params.apiKey,
      apiSecret: params.apiSecret,
    }),
    signedBinanceFetch<
      Array<{
        symbol?: string;
        positionAmt?: string;
        entryPrice?: string;
        markPrice?: string;
        unRealizedProfit?: string;
        leverage?: string;
        marginType?: string;
        isolatedMargin?: string;
        positionSide?: string;
      }>
    >({
      baseUrl: params.futuresBaseUrl,
      endpoint: '/fapi/v2/positionRisk',
      apiKey: params.apiKey,
      apiSecret: params.apiSecret,
    }),
  ]);

  if (!accRes.ok) {
    return { ok: false, status: accRes.status, error: accRes.error };
  }

  const assets: BinanceFuturesAssetBalance[] = (accRes.data.assets || [])
    .map((a) => ({
      asset: String(a.asset || ''),
      walletBalance: Number(a.walletBalance) || 0,
      availableBalance: Number(a.availableBalance) || 0,
      unrealizedProfit: Number(a.unrealizedProfit) || 0,
    }))
    .filter((a) => Math.abs(a.walletBalance) > 0 || Math.abs(a.unrealizedProfit) > 0);

  const positions: BinanceFuturesPosition[] = posRes.ok && Array.isArray(posRes.data)
    ? posRes.data
        .map((p) => ({
          symbol: String(p.symbol || ''),
          positionAmt: Number(p.positionAmt) || 0,
          entryPrice: Number(p.entryPrice) || 0,
          markPrice: Number(p.markPrice) || 0,
          unrealizedProfit: Number(p.unRealizedProfit) || 0,
          leverage: Number(p.leverage) || 1,
          marginType: String(p.marginType || 'cross').toUpperCase(),
          isolatedMargin: Number(p.isolatedMargin) || 0,
          positionSide: String(p.positionSide || 'BOTH'),
        }))
        .filter((p) => Math.abs(p.positionAmt) > 0)
    : [];

  return {
    ok: true,
    summary: {
      availableBalance: Number(accRes.data.availableBalance) || 0,
      totalWalletBalance: Number(accRes.data.totalWalletBalance) || 0,
      totalUnrealizedProfit: Number(accRes.data.totalUnrealizedProfit) || 0,
      totalMarginBalance: Number(accRes.data.totalMarginBalance) || 0,
      positions,
      assets,
      updatedAt: new Date().toISOString(),
      lastError: posRes.ok ? null : posRes.error,
    },
  };
}

export function registerBinanceAccountRoutes(app: Express): void {
  // ---------------- ADMIN: BINANCE ADAPTER CONFIG & READ-ONLY MONITOR ----------------
  app.get('/api/admin/binance/overview', requireAdminSession, (_req: AuthedRequest, res) => {
    const st = loadState();
    res.json({
      config: st.config,
      totals: {
        totalAccounts: st.accounts.length,
        connected: st.accounts.filter((a) => a.status === 'CONNECTED').length,
        errors: st.accounts.filter((a) => a.status === 'ERROR').length,
        testnet: st.accounts.filter((a) => a.testnet).length,
        liveSpot: st.accounts.filter((a) => !a.testnet).length,
      },
      accounts: st.accounts.map((a) => toPublic(a)),
      auditLogs: st.auditLogs.slice(0, 40),
    });
  });

  app.patch('/api/admin/binance/config', requireAdminSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const b = req.body || {};
    if (typeof b.enabled === 'boolean') st.config.enabled = b.enabled;
    if (typeof b.allowTestnet === 'boolean') st.config.allowTestnet = b.allowTestnet;
    if (typeof b.allowLiveSpot === 'boolean') st.config.allowLiveSpot = b.allowLiveSpot;
    if (typeof b.allowLiveFutures === 'boolean') st.config.allowLiveFutures = b.allowLiveFutures;
    if (typeof b.allowOrderExecution === 'boolean') st.config.allowOrderExecution = b.allowOrderExecution;
    if (b.maxAccountsPerUser !== undefined) {
      const m = Math.max(1, Math.min(10, Math.floor(Number(b.maxAccountsPerUser) || 3)));
      st.config.maxAccountsPerUser = m;
    }
    st.config.updatedAt = new Date().toISOString();
    addAudit(
      req.session!.adminUserId || req.session!.sub,
      'BINANCE_CONFIG_UPDATED',
      `enabled=${st.config.enabled}, live=${st.config.allowLiveSpot}, futures=${st.config.allowLiveFutures}, trade=${st.config.allowOrderExecution}`
    );
    res.json({ ok: true, config: st.config });
  });

  // ---------------- USER: BINANCE SPOT & FUTURES REAL / TESTNET ACCOUNTS ----------------
  app.get('/api/trading/binance/accounts', requireSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const mine = st.accounts.filter((a) => a.traderId === req.session!.sub).map(toPublic);
    res.json({
      ok: true,
      adapterEnabled: st.config.enabled,
      allowTestnet: st.config.allowTestnet,
      allowLiveSpot: st.config.allowLiveSpot,
      allowLiveFutures: st.config.allowLiveFutures,
      allowOrderExecution: st.config.allowOrderExecution,
      accounts: mine,
    });
  });

  app.post('/api/trading/binance/connect', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    if (!st.config.enabled) {
      res.status(403).json({ error: 'Binance Real Account integration is disabled by Administrator.' });
      return;
    }
    const traderId = req.session!.sub;
    const apiKey = String(req.body?.apiKey || '').trim();
    const apiSecret = String(req.body?.apiSecret || '').trim();
    const label = String(req.body?.label || 'Binance Spot').trim().slice(0, 40) || 'Binance Spot';
    const testnet = Boolean(req.body?.testnet);
    const enableFutures = Boolean(req.body?.enableFutures);
    const futuresTestnet = req.body?.futuresTestnet !== undefined ? Boolean(req.body.futuresTestnet) : testnet;

    if (testnet && !st.config.allowTestnet) {
      res.status(403).json({ error: 'Binance Testnet connections are disabled by Administrator.' });
      return;
    }
    if (!testnet && !st.config.allowLiveSpot) {
      res.status(403).json({ error: 'Binance Live Spot connections are disabled by Administrator.' });
      return;
    }
    if (enableFutures && !testnet && !st.config.allowLiveFutures) {
      res.status(403).json({ error: 'Binance Live Futures connections are disabled by Administrator.' });
      return;
    }
    if (apiKey.length < 16 || apiSecret.length < 16) {
      res.status(400).json({ error: 'Valid Binance API Key and API Secret are required (never share withdrawal permissions).' });
      return;
    }

    const existingMine = st.accounts.filter((a) => a.traderId === traderId);
    if (existingMine.length >= st.config.maxAccountsPerUser) {
      res.status(400).json({ error: `Maximum of ${st.config.maxAccountsPerUser} Binance accounts allowed per user.` });
      return;
    }

    const baseUrl = getSpotBaseUrl(st, testnet);
    const verifyRes = await signedBinanceFetch<{
      accountType?: string;
      canTrade?: boolean;
      canWithdraw?: boolean;
      canDeposit?: boolean;
      permissions?: string[];
      balances?: Array<{ asset: string; free: string; locked: string }>;
    }>({
      baseUrl,
      endpoint: '/api/v3/account',
      apiKey,
      apiSecret,
    });

    if (!verifyRes.ok) {
      addAudit(traderId, 'BINANCE_CONNECT_FAILED', `${label} (${testnet ? 'TESTNET' : 'LIVE'}): ${verifyRes.error}`);
      res.status(verifyRes.status >= 400 && verifyRes.status < 600 ? verifyRes.status : 502).json({
        ok: false,
        error: verifyRes.error,
        code: verifyRes.code,
      });
      return;
    }

    const data = verifyRes.data;
    const usdPrices = await fetchSpotUsdPrices(baseUrl);
    const { balances, spotSummary } = summarizeSpotBalances(data.balances || [], usdPrices);

    let futuresSummary: BinanceFuturesSummary | null = null;
    let futuresWarning: string | undefined;
    if (enableFutures) {
      const fRes = await fetchFuturesSnapshot({
        futuresBaseUrl: getFuturesBaseUrl(st, futuresTestnet),
        apiKey,
        apiSecret,
      });
      if (fRes.ok) {
        futuresSummary = fRes.summary;
      } else {
        futuresWarning = `Spot connected, but Futures sync returned: ${fRes.error}`;
      }
    }

    const record: BinanceAccountInternal = {
      id: `bin_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      traderId,
      label,
      apiKeyMasked: maskApiKey(apiKey),
      apiKeyEnc: encryptSecret(apiKey),
      apiSecretEnc: encryptSecret(apiSecret),
      testnet,
      enableFutures,
      futuresTestnet,
      status: 'CONNECTED',
      permissions: Array.isArray(data.permissions) ? data.permissions : ['SPOT'],
      canTrade: Boolean(data.canTrade),
      canWithdraw: Boolean(data.canWithdraw),
      canDeposit: Boolean(data.canDeposit),
      accountType: String(data.accountType || 'SPOT'),
      balances,
      spotSummary,
      futuresSummary,
      lastVerifiedAt: new Date().toISOString(),
      lastError: futuresWarning || null,
      createdAt: new Date().toISOString(),
    };

    st.accounts.push(record);
    addAudit(
      traderId,
      'BINANCE_CONNECTED',
      `${record.label} (${record.testnet ? 'TESTNET' : 'LIVE'}${record.enableFutures ? '+FUTURES' : ''}) masked=${record.apiKeyMasked}`
    );
    res.status(201).json({
      ok: true,
      warning: record.canWithdraw
        ? 'Security Warning: This API key has Withdrawal permission enabled. Disable withdrawals in Binance API Management immediately.'
        : futuresWarning,
      account: toPublic(record),
    });
  });

  app.patch('/api/trading/binance/:id/preferences', requireSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    const b = req.body || {};
    if (typeof b.label === 'string' && b.label.trim()) {
      rec.label = b.label.trim().slice(0, 40);
    }
    if (typeof b.enableFutures === 'boolean') {
      if (b.enableFutures && !rec.testnet && !st.config.allowLiveFutures) {
        res.status(403).json({ error: 'Binance Live Futures integration is disabled by Administrator.' });
        return;
      }
      rec.enableFutures = b.enableFutures;
    }
    if (typeof b.futuresTestnet === 'boolean') {
      rec.futuresTestnet = b.futuresTestnet;
    }
    saveState();
    res.json({ ok: true, account: toPublic(rec) });
  });

  app.post('/api/trading/binance/:id/test', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    try {
      const apiKey = decryptSecret(rec.apiKeyEnc);
      const apiSecret = decryptSecret(rec.apiSecretEnc);
      const spotBaseUrl = getSpotBaseUrl(st, rec.testnet);
      const spotTest = await signedBinanceFetch<{ canTrade?: boolean; permissions?: string[] }>({
        baseUrl: spotBaseUrl,
        endpoint: '/api/v3/account',
        apiKey,
        apiSecret,
      });

      let futuresTest: { ok: boolean; status?: number; latencyMs?: number; error?: string } | null = null;
      if (rec.enableFutures) {
        const fRes = await signedBinanceFetch<{ availableBalance?: string }>({
          baseUrl: getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet),
          endpoint: '/fapi/v2/account',
          apiKey,
          apiSecret,
        });
        futuresTest = fRes.ok
          ? { ok: true, latencyMs: fRes.latencyMs }
          : { ok: false, status: fRes.status, error: fRes.error };
      }

      if (!spotTest.ok) {
        res.status(spotTest.status >= 400 && spotTest.status < 600 ? spotTest.status : 502).json({
          ok: false,
          spot: { ok: false, status: spotTest.status, error: spotTest.error },
          futures: futuresTest,
          error: spotTest.error,
        });
        return;
      }

      res.json({
        ok: true,
        spot: {
          ok: true,
          latencyMs: spotTest.latencyMs,
          canTrade: Boolean(spotTest.data.canTrade),
          permissions: spotTest.data.permissions || rec.permissions,
        },
        futures: futuresTest,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Binance connection test failed.' });
    }
  });

  app.post('/api/trading/binance/:id/sync', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    try {
      const apiKey = decryptSecret(rec.apiKeyEnc);
      const apiSecret = decryptSecret(rec.apiSecretEnc);
      const baseUrl = getSpotBaseUrl(st, rec.testnet);
      const syncRes = await signedBinanceFetch<{
        canTrade?: boolean;
        canWithdraw?: boolean;
        canDeposit?: boolean;
        permissions?: string[];
        balances?: Array<{ asset: string; free: string; locked: string }>;
      }>({ baseUrl, endpoint: '/api/v3/account', apiKey, apiSecret });

      if (!syncRes.ok) {
        // Preserve previous valid balances & spotSummary on transient/451/rate-limit failure
        rec.status = 'ERROR';
        rec.lastError = syncRes.error;
        saveState();
        res.status(syncRes.status >= 400 && syncRes.status < 600 ? syncRes.status : 502).json({
          ok: false,
          error: syncRes.error,
          account: toPublic(rec),
        });
        return;
      }

      const usdPrices = await fetchSpotUsdPrices(baseUrl);
      const { balances, spotSummary } = summarizeSpotBalances(syncRes.data.balances || [], usdPrices);
      rec.status = 'CONNECTED';
      rec.lastError = null;
      rec.canTrade = Boolean(syncRes.data.canTrade);
      rec.canWithdraw = Boolean(syncRes.data.canWithdraw);
      rec.canDeposit = Boolean(syncRes.data.canDeposit);
      rec.permissions = Array.isArray(syncRes.data.permissions) ? syncRes.data.permissions : rec.permissions;
      rec.balances = balances;
      rec.spotSummary = spotSummary;
      rec.lastVerifiedAt = new Date().toISOString();

      if (rec.enableFutures) {
        const fRes = await fetchFuturesSnapshot({
          futuresBaseUrl: getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet),
          apiKey,
          apiSecret,
        });
        if (fRes.ok) {
          rec.futuresSummary = fRes.summary;
        } else if (rec.futuresSummary) {
          // Preserve last valid futures snapshot on partial failure
          rec.futuresSummary = { ...rec.futuresSummary, lastError: fRes.error };
        } else {
          rec.lastError = `Spot synced, but Futures returned: ${fRes.error}`;
        }
      }

      saveState();
      res.json({ ok: true, account: toPublic(rec) });
    } catch (err) {
      rec.status = 'ERROR';
      rec.lastError = err instanceof Error ? err.message : 'Decryption/sync failed.';
      saveState();
      res.status(500).json({ error: rec.lastError, account: toPublic(rec) });
    }
  });

  app.get('/api/trading/binance/:id/open-orders', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    const market = String(req.query.market || 'SPOT').toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';
    if (market === 'FUTURES' && !rec.enableFutures) {
      res.status(400).json({ error: 'Enable Futures on this Binance connection first.' });
      return;
    }
    const symbol = typeof req.query.symbol === 'string' && /^[A-Z0-9]{4,20}$/.test(req.query.symbol.toUpperCase())
      ? req.query.symbol.toUpperCase()
      : undefined;
    const apiKey = decryptSecret(rec.apiKeyEnc);
    const apiSecret = decryptSecret(rec.apiSecretEnc);
    const baseUrl =
      market === 'FUTURES'
        ? getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet)
        : getSpotBaseUrl(st, rec.testnet);
    const endpoint = market === 'FUTURES' ? '/fapi/v1/openOrders' : '/api/v3/openOrders';
    const result = await signedBinanceFetch<unknown[]>({
      baseUrl,
      endpoint,
      query: symbol ? { symbol } : undefined,
      apiKey,
      apiSecret,
    });
    if (!result.ok) {
      res.status(result.status >= 400 && result.status < 600 ? result.status : 502).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, market, orders: result.data });
  });

  app.get('/api/trading/binance/:id/order-history', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    const market = String(req.query.market || 'SPOT').toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';
    if (market === 'FUTURES' && !rec.enableFutures) {
      res.status(400).json({ error: 'Enable Futures on this Binance connection first.' });
      return;
    }
    const symbol = String(req.query.symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
      res.status(400).json({ error: 'Valid symbol (e.g. BTCUSDT) is required for order history.' });
      return;
    }
    const apiKey = decryptSecret(rec.apiKeyEnc);
    const apiSecret = decryptSecret(rec.apiSecretEnc);
    const baseUrl =
      market === 'FUTURES'
        ? getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet)
        : getSpotBaseUrl(st, rec.testnet);
    const endpoint = market === 'FUTURES' ? '/fapi/v1/allOrders' : '/api/v3/allOrders';
    const result = await signedBinanceFetch<unknown[]>({
      baseUrl,
      endpoint,
      query: { symbol, limit: 50 },
      apiKey,
      apiSecret,
    });
    if (!result.ok) {
      res.status(result.status >= 400 && result.status < 600 ? result.status : 502).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, market, orders: result.data });
  });

  app.get('/api/trading/binance/:id/trades', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    const market = String(req.query.market || 'SPOT').toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';
    if (market === 'FUTURES' && !rec.enableFutures) {
      res.status(400).json({ error: 'Enable Futures on this Binance connection first.' });
      return;
    }
    const symbol = String(req.query.symbol || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
      res.status(400).json({ error: 'Valid symbol (e.g. BTCUSDT) is required for trade history.' });
      return;
    }
    const apiKey = decryptSecret(rec.apiKeyEnc);
    const apiSecret = decryptSecret(rec.apiSecretEnc);
    const baseUrl =
      market === 'FUTURES'
        ? getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet)
        : getSpotBaseUrl(st, rec.testnet);
    const endpoint = market === 'FUTURES' ? '/fapi/v1/userTrades' : '/api/v3/myTrades';
    const result = await signedBinanceFetch<unknown[]>({
      baseUrl,
      endpoint,
      query: { symbol, limit: 50 },
      apiKey,
      apiSecret,
    });
    if (!result.ok) {
      res.status(result.status >= 400 && result.status < 600 ? result.status : 502).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, market, trades: result.data });
  });

  app.get('/api/trading/binance/:id/futures-positions', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    if (!rec.enableFutures) {
      res.status(400).json({ error: 'Futures opt-in is not enabled on this Binance connection.' });
      return;
    }
    const apiKey = decryptSecret(rec.apiKeyEnc);
    const apiSecret = decryptSecret(rec.apiSecretEnc);
    const fRes = await fetchFuturesSnapshot({
      futuresBaseUrl: getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet),
      apiKey,
      apiSecret,
    });
    if (!fRes.ok) {
      res.status(fRes.status >= 400 && fRes.status < 600 ? fRes.status : 502).json({
        ok: false,
        error: fRes.error,
        futuresSummary: rec.futuresSummary || null,
      });
      return;
    }
    rec.futuresSummary = fRes.summary;
    saveState();
    res.json({ ok: true, futuresSummary: fRes.summary });
  });

  app.post('/api/trading/binance/:id/order', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    if (!st.config.enabled) {
      res.status(403).json({ error: 'Binance integration is disabled by Administrator.' });
      return;
    }
    if (!st.config.allowOrderExecution) {
      res.status(403).json({ error: 'Binance order execution is disabled by Administrator policy (read-only mode active).' });
      return;
    }
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    if (req.body?.confirmRealOrder !== true) {
      res.status(400).json({ error: 'Explicit real-money order confirmation is required before submitting to Binance.' });
      return;
    }

    const market: 'SPOT' | 'FUTURES' =
      String(req.body?.market || 'SPOT').toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';

    if (market === 'SPOT' && !rec.canTrade) {
      res.status(403).json({ error: 'This Binance API key does not have Spot Trading permission.' });
      return;
    }
    if (market === 'FUTURES') {
      if (!rec.enableFutures) {
        res.status(403).json({ error: 'Enable Futures on this Binance connection before placing Futures orders.' });
        return;
      }
      if (!rec.testnet && !st.config.allowLiveFutures) {
        res.status(403).json({ error: 'Binance Live Futures trading is disabled by Administrator.' });
        return;
      }
    }

    const symbol = String(req.body?.symbol || '').trim().toUpperCase();
    const side = String(req.body?.side || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    const type = String(req.body?.type || 'MARKET').toUpperCase() === 'LIMIT' ? 'LIMIT' : 'MARKET';
    const quantity = Number(req.body?.quantity);
    const price = req.body?.price !== undefined && req.body?.price !== '' ? Number(req.body.price) : undefined;
    const leverage = req.body?.leverage !== undefined ? Math.floor(Number(req.body.leverage)) : undefined;

    if (!/^[A-Z0-9]{4,20}$/.test(symbol) || !Number.isFinite(quantity) || quantity <= 0) {
      res.status(400).json({ error: 'Valid symbol and positive quantity are required.' });
      return;
    }
    if (type === 'LIMIT' && (!price || !Number.isFinite(price) || price <= 0)) {
      res.status(400).json({ error: 'Valid limit price is required for LIMIT orders.' });
      return;
    }

    const apiKey = decryptSecret(rec.apiKeyEnc);
    const apiSecret = decryptSecret(rec.apiSecretEnc);
    const baseUrl =
      market === 'FUTURES'
        ? getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet)
        : getSpotBaseUrl(st, rec.testnet);

    // Pre-validate symbol filters + reference price + available balance when reachable
    const meta = await fetchSymbolExchangeMeta(baseUrl, symbol, market);
    let refPrice = price;
    if (!refPrice && meta) {
      const prices = await fetchSpotUsdPrices(getSpotBaseUrl(st, rec.testnet));
      refPrice = prices.get(meta.baseAsset);
    }
    if (meta) {
      const filterErr = validateBinanceOrderFilters({ quantity, type, price, refPrice, meta });
      if (filterErr) {
        res.status(400).json({ ok: false, error: filterErr });
        return;
      }
      if (market === 'SPOT' && refPrice && refPrice > 0) {
        if (side === 'BUY') {
          const quoteBal = rec.balances.find((b) => b.asset === meta.quoteAsset)?.free;
          const neededQuote = quantity * refPrice;
          if (quoteBal !== undefined && quoteBal + 1e-8 < neededQuote) {
            res.status(400).json({
              ok: false,
              error: `Insufficient ${meta.quoteAsset} available balance (${quoteBal.toFixed(4)}) for ~${neededQuote.toFixed(4)} ${meta.quoteAsset} order.`,
            });
            return;
          }
        } else {
          const baseBal = rec.balances.find((b) => b.asset === meta.baseAsset)?.free;
          if (baseBal !== undefined && baseBal + 1e-8 < quantity) {
            res.status(400).json({
              ok: false,
              error: `Insufficient ${meta.baseAsset} available balance (${baseBal.toFixed(6)}) to sell ${quantity} ${meta.baseAsset}.`,
            });
            return;
          }
        }
      }
    }

    if (market === 'FUTURES' && leverage && Number.isFinite(leverage) && leverage >= 1 && leverage <= 125) {
      const levRes = await signedBinanceFetch<Record<string, unknown>>({
        baseUrl,
        endpoint: '/fapi/v1/leverage',
        method: 'POST',
        query: { symbol, leverage },
        apiKey,
        apiSecret,
      });
      if (!levRes.ok) {
        res.status(levRes.status >= 400 && levRes.status < 600 ? levRes.status : 502).json({
          ok: false,
          error: `Unable to set ${leverage}x leverage for ${symbol}: ${levRes.error}`,
        });
        return;
      }
    }

    const query: Record<string, string | number> = {
      symbol,
      side,
      type,
      quantity: String(quantity),
    };
    if (type === 'LIMIT' && price) {
      query.price = String(price);
      query.timeInForce = 'GTC';
    }
    const result = await signedBinanceFetch<Record<string, unknown>>({
      baseUrl,
      endpoint: market === 'FUTURES' ? '/fapi/v1/order' : '/api/v3/order',
      method: 'POST',
      query,
      apiKey,
      apiSecret,
    });
    if (!result.ok) {
      res.status(result.status >= 400 && result.status < 600 ? result.status : 502).json({ ok: false, error: result.error });
      return;
    }
    addAudit(
      req.session!.sub,
      'BINANCE_ORDER_PLACED',
      `${rec.label} [${market}] ${side} ${quantity} ${symbol} (${type}) orderId=${String(result.data.orderId ?? '')}`
    );
    res.status(201).json({ ok: true, market, order: result.data });
  });

  app.delete('/api/trading/binance/:id/order', requireSession, async (req: AuthedRequest, res) => {
    const st = loadState();
    if (!st.config.allowOrderExecution) {
      res.status(403).json({ error: 'Binance order cancellation is disabled by Administrator policy.' });
      return;
    }
    const rec = st.accounts.find((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (!rec) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    const market: 'SPOT' | 'FUTURES' =
      String(req.query.market || req.body?.market || 'SPOT').toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';
    if (market === 'FUTURES' && !rec.enableFutures) {
      res.status(400).json({ error: 'Futures is not enabled on this Binance connection.' });
      return;
    }
    const symbol = String(req.query.symbol || req.body?.symbol || '').trim().toUpperCase();
    const orderId = String(req.query.orderId || req.body?.orderId || '').trim();
    if (!/^[A-Z0-9]{4,20}$/.test(symbol) || !/^\d+$/.test(orderId)) {
      res.status(400).json({ error: 'Valid symbol and numeric orderId are required.' });
      return;
    }
    const apiKey = decryptSecret(rec.apiKeyEnc);
    const apiSecret = decryptSecret(rec.apiSecretEnc);
    const baseUrl =
      market === 'FUTURES'
        ? getFuturesBaseUrl(st, rec.futuresTestnet ?? rec.testnet)
        : getSpotBaseUrl(st, rec.testnet);
    const result = await signedBinanceFetch<Record<string, unknown>>({
      baseUrl,
      endpoint: market === 'FUTURES' ? '/fapi/v1/order' : '/api/v3/order',
      method: 'DELETE',
      query: { symbol, orderId },
      apiKey,
      apiSecret,
    });
    if (!result.ok) {
      res.status(result.status >= 400 && result.status < 600 ? result.status : 502).json({ ok: false, error: result.error });
      return;
    }
    addAudit(req.session!.sub, 'BINANCE_ORDER_CANCELED', `${rec.label} [${market}] ${symbol} orderId=${orderId}`);
    res.json({ ok: true, market, result: result.data });
  });

  app.delete('/api/trading/binance/:id', requireSession, (req: AuthedRequest, res) => {
    const st = loadState();
    const idx = st.accounts.findIndex((a) => a.id === req.params.id && a.traderId === req.session!.sub);
    if (idx === -1) {
      res.status(404).json({ error: 'Binance account not found.' });
      return;
    }
    const removed = st.accounts.splice(idx, 1)[0];
    addAudit(req.session!.sub, 'BINANCE_DISCONNECTED', `${removed.label} masked=${removed.apiKeyMasked}`);
    res.json({ ok: true });
  });
}
