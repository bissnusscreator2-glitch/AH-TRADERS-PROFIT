import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { addAuditLog, getOrAssignAhUid, getUserProfile } from '../store.ts';
import { classifyAndLogMt5Error } from './errorLoggingService.ts';
import {
  syncExnessSnapshotViaBridge,
  verifyAndSyncExnessAccountViaBridge,
} from './exnessAdapter.ts';
import { decryptMt5Secret, encryptMt5Secret, maskMt5Value } from './mt5BridgeService.ts';
import type {
  Mt5ConnectionState,
  Mt5StoreFile,
  RealAccountSnapshot,
  StoredBridgeConfig,
  StoredRealAiManagementPlan,
  StoredUserMt5Record,
} from './types.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_FILE = path.join(DATA_DIR, 'mt5-live-store.json');

function defaultBridgeConfig(): StoredBridgeConfig {
  return {
    integrationEnabled: false,
    bridgeHttpUrl: (process.env.MT5_BRIDGE_HTTP_URL || '').trim(),
    bridgeWsUrl: (process.env.MT5_BRIDGE_WS_URL || '').trim(),
    bridgeSecretEnc: (process.env.MT5_BRIDGE_SECRET || '').trim()
      ? encryptMt5Secret((process.env.MT5_BRIDGE_SECRET || '').trim())
      : null,
    defaultExnessServer: 'Exness-MT5Real',
    exnessDemoServer: 'Exness-MT5Trial',
    requestTimeoutMs: 8000,
    reconnectIntervalMs: 5000,
    syncIntervalMs: 4000,
    lastBridgeTestOk: false,
    lastBridgeTestAt: null,
    lastBridgeStatus: 'NOT_CONFIGURED',
    lastBridgeError: null,
    healthLogs: [],
    updatedAt: new Date().toISOString(),
  };
}

function loadStore(): Mt5StoreFile {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) as Partial<Mt5StoreFile>;
      return {
        bridgeConfig: {
          ...defaultBridgeConfig(),
          ...(parsed.bridgeConfig || {}),
        },
        users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
        demoAiPrefs: parsed.demoAiPrefs && typeof parsed.demoAiPrefs === 'object' ? parsed.demoAiPrefs : {},
        aiManagementPlans:
          parsed.aiManagementPlans && typeof parsed.aiManagementPlans === 'object' ? parsed.aiManagementPlans : {},
      };
    }
  } catch {
    // fallback to clean initial store
  }
  return {
    bridgeConfig: defaultBridgeConfig(),
    users: {},
    demoAiPrefs: {},
    aiManagementPlans: {},
  };
}

const store: Mt5StoreFile = loadStore();

let saveTimer: NodeJS.Timeout | null = null;
export function persistMt5StoreNow(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { mode: 0o600 });
  } catch {
    // non-fatal
  }
}

export function scheduleMt5Save(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistMt5StoreNow();
  }, 150);
}

export function getBridgeConfigInternal(): StoredBridgeConfig {
  return store.bridgeConfig;
}

export function updateBridgeConfigInternal(updater: (cfg: StoredBridgeConfig) => StoredBridgeConfig): StoredBridgeConfig {
  store.bridgeConfig = updater(store.bridgeConfig);
  store.bridgeConfig.updatedAt = new Date().toISOString();
  persistMt5StoreNow();
  return store.bridgeConfig;
}

export function appendBridgeHealthLog(entry: {
  ok: boolean;
  state: Mt5ConnectionState;
  message: string;
  romanUrdu: string;
}): void {
  store.bridgeConfig.healthLogs.unshift({
    id: `MHL-${crypto.randomUUID().slice(0, 8)}`,
    ts: new Date().toISOString(),
    ...entry,
  });
  if (store.bridgeConfig.healthLogs.length > 60) {
    store.bridgeConfig.healthLogs.length = 60;
  }
  scheduleMt5Save();
}

export function getAllUserMt5RecordsInternal(): StoredUserMt5Record[] {
  return Object.values(store.users);
}

export function getUserMt5RecordInternal(traderId: string): StoredUserMt5Record | null {
  return store.users[traderId] || null;
}

export function getDemoAiAutoTradeEnabled(traderId: string): boolean {
  return Boolean(store.demoAiPrefs[traderId]?.aiAutoTradeEnabled);
}

export function setDemoAiAutoTradeEnabled(traderId: string, enabled: boolean): boolean {
  store.demoAiPrefs[traderId] = {
    aiAutoTradeEnabled: Boolean(enabled),
    updatedAt: new Date().toISOString(),
  };
  persistMt5StoreNow();
  return store.demoAiPrefs[traderId].aiAutoTradeEnabled;
}

export function setRealAiAutoTradeEnabled(traderId: string, enabled: boolean): boolean {
  const rec = store.users[traderId];
  if (!rec || rec.connectionState !== 'CONNECTED') {
    throw new Error('Connect and verify your Real Exness MT5 account before toggling Live AI Auto Trade.');
  }
  rec.aiAutoTradeEnabled = Boolean(enabled);
  rec.updatedAt = new Date().toISOString();
  persistMt5StoreNow();
  addAuditLog(rec.ahUid, 'USER_REAL_AI_AUTOTRADE_TOGGLED', rec.loginMasked, enabled ? 'ON' : 'OFF');
  return rec.aiAutoTradeEnabled;
}

function planKey(traderId: string, ticket: string): string {
  return `${traderId}:${ticket}`;
}

export function getRealAiManagementPlan(traderId: string, ticket: string): StoredRealAiManagementPlan | null {
  return store.aiManagementPlans?.[planKey(traderId, ticket)] || null;
}

export function listRealAiManagementPlansForUser(traderId: string): StoredRealAiManagementPlan[] {
  const prefix = `${traderId}:`;
  return Object.entries(store.aiManagementPlans || {})
    .filter(([k]) => k.startsWith(prefix))
    .map(([, v]) => v);
}

export function listAllRealAiManagementPlans(): StoredRealAiManagementPlan[] {
  return Object.values(store.aiManagementPlans || {});
}

export function upsertRealAiManagementPlan(plan: StoredRealAiManagementPlan): StoredRealAiManagementPlan {
  if (!store.aiManagementPlans) store.aiManagementPlans = {};
  store.aiManagementPlans[planKey(plan.traderId, plan.ticket)] = plan;
  scheduleMt5Save();
  return plan;
}

export function deleteRealAiManagementPlan(traderId: string, ticket: string): void {
  if (!store.aiManagementPlans) return;
  if (store.aiManagementPlans[planKey(traderId, ticket)]) {
    delete store.aiManagementPlans[planKey(traderId, ticket)];
    scheduleMt5Save();
  }
}

export async function connectUserExnessRealAccount(params: {
  traderId: string;
  login: string;
  server: string;
  password: string;
}): Promise<StoredUserMt5Record> {
  const cfg = store.bridgeConfig;
  const profile = getUserProfile(params.traderId);
  const ahUid = profile.ahUid || getOrAssignAhUid(params.traderId);
  const displayName = profile.displayName || 'AH Trader';

  if (!cfg.integrationEnabled) {
    throw new Error('Live Account integration is currently disabled by Admin (Coming soon).');
  }
  if (!cfg.bridgeHttpUrl || !cfg.bridgeSecretEnc) {
    throw new Error('MT5 Bridge URL or Auth Secret is not configured.');
  }

  const prevAiPref = store.users[params.traderId]?.aiAutoTradeEnabled ?? false;

  try {
    const snapshot = await verifyAndSyncExnessAccountViaBridge({
      bridgeConfig: cfg,
      login: params.login,
      server: params.server,
      password: params.password,
    });

    const record: StoredUserMt5Record = {
      traderId: params.traderId,
      ahUid,
      displayName,
      login: params.login.trim(),
      loginMasked: maskMt5Value(params.login.trim()),
      server: params.server.trim(),
      brokerName: snapshot.brokerName || 'Exness Technologies Ltd',
      passwordEnc: encryptMt5Secret(params.password),
      connectionState: 'CONNECTED',
      connectedAt: new Date().toISOString(),
      lastSyncAt: snapshot.lastSyncAt,
      lastError: null,
      lastErrorRomanUrdu: null,
      suggestedFix: null,
      aiAutoTradeEnabled: prevAiPref,
      snapshot,
      updatedAt: new Date().toISOString(),
    };

    store.users[params.traderId] = record;
    persistMt5StoreNow();
    addAuditLog(ahUid, 'REAL_ACCOUNT_CONNECTED', record.loginMasked, `${record.server} verified`);
    return record;
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: 'connectUserExnessRealAccount',
      err,
      traderId: params.traderId,
      ahUid,
      accountMasked: maskMt5Value(params.login),
      server: params.server,
      endpoint: '/api/trading/real-account/connect',
    });

    store.users[params.traderId] = {
      traderId: params.traderId,
      ahUid,
      displayName,
      login: params.login.trim(),
      loginMasked: maskMt5Value(params.login.trim()),
      server: params.server.trim(),
      brokerName: 'Exness Technologies Ltd',
      passwordEnc: null,
      connectionState: classified.state,
      connectedAt: null,
      lastSyncAt: null,
      lastError: classified.message,
      lastErrorRomanUrdu: classified.romanUrdu,
      suggestedFix: classified.suggestedFix,
      aiAutoTradeEnabled: prevAiPref,
      snapshot: null,
      updatedAt: new Date().toISOString(),
    };
    persistMt5StoreNow();
    const errorObj = new Error(classified.message) as Error & {
      mt5State?: Mt5ConnectionState;
      romanUrdu?: string;
      suggestedFix?: string;
      httpStatus?: number;
    };
    errorObj.mt5State = classified.state;
    errorObj.romanUrdu = classified.romanUrdu;
    errorObj.suggestedFix = classified.suggestedFix;
    errorObj.httpStatus = classified.httpStatus;
    throw errorObj;
  }
}

export function disconnectUserExnessRealAccount(traderId: string): StoredUserMt5Record | null {
  const existing = store.users[traderId];
  if (!existing) return null;
  existing.passwordEnc = null;
  existing.connectionState = 'DISCONNECTED';
  existing.snapshot = null;
  existing.lastError = null;
  existing.lastErrorRomanUrdu = null;
  existing.suggestedFix = null;
  existing.aiAutoTradeEnabled = false;
  existing.updatedAt = new Date().toISOString();
  persistMt5StoreNow();
  addAuditLog(existing.ahUid, 'REAL_ACCOUNT_DISCONNECTED', existing.loginMasked, 'User disconnected');
  return existing;
}

export function updateUserRealSnapshot(traderId: string, snapshot: RealAccountSnapshot): void {
  const rec = store.users[traderId];
  if (!rec) return;
  rec.snapshot = snapshot;
  rec.connectionState = 'CONNECTED';
  rec.lastSyncAt = snapshot.lastSyncAt;
  rec.lastError = null;
  rec.lastErrorRomanUrdu = null;
  rec.suggestedFix = null;
  rec.updatedAt = new Date().toISOString();
  scheduleMt5Save();
}

export async function syncUserExnessRealAccount(traderId: string): Promise<StoredUserMt5Record> {
  const rec = store.users[traderId];
  if (!rec) {
    throw new Error('Real Exness MT5 account is not configured.');
  }
  const cfg = store.bridgeConfig;
  if (!cfg.integrationEnabled) {
    throw new Error('Live Account integration is currently disabled by Admin.');
  }
  const password = decryptMt5Secret(rec.passwordEnc);
  if (!password) {
    rec.connectionState = 'DISCONNECTED';
    rec.lastError = 'Stored account credentials missing. Please reconnect your Exness MT5 Real account.';
    rec.lastErrorRomanUrdu = 'Aap ke Exness account credentials mojood nahi hain. Dobara connect karein.';
    persistMt5StoreNow();
    throw new Error(rec.lastError);
  }

  try {
    const snapshot = await syncExnessSnapshotViaBridge({
      bridgeConfig: cfg,
      login: rec.login,
      server: rec.server,
      password,
    });
    updateUserRealSnapshot(traderId, snapshot);
    return rec;
  } catch (err) {
    const classified = classifyAndLogMt5Error({
      operation: 'syncUserExnessRealAccount',
      err,
      traderId,
      ahUid: rec.ahUid,
      accountMasked: rec.loginMasked,
      server: rec.server,
      endpoint: '/api/trading/real-account/sync',
    });
    rec.connectionState = classified.state;
    rec.lastError = classified.message;
    rec.lastErrorRomanUrdu = classified.romanUrdu;
    rec.suggestedFix = classified.suggestedFix;
    rec.updatedAt = new Date().toISOString();
    scheduleMt5Save();
    const errorObj = new Error(classified.message) as Error & {
      mt5State?: Mt5ConnectionState;
      romanUrdu?: string;
      suggestedFix?: string;
      httpStatus?: number;
    };
    errorObj.mt5State = classified.state;
    errorObj.romanUrdu = classified.romanUrdu;
    errorObj.suggestedFix = classified.suggestedFix;
    errorObj.httpStatus = classified.httpStatus;
    throw errorObj;
  }
}

export function getPublicUserRealSummary(traderId: string): {
  connected: boolean;
  connectionState: Mt5ConnectionState;
  statusMessage: string;
  romanUrduError?: string;
  suggestedFix?: string;
  aiAutoTradeEnabled: boolean;
  snapshot: RealAccountSnapshot | null;
  lastSyncAt: string | null;
  connectedAt: string | null;
} {
  const cfg = store.bridgeConfig;
  const rec = store.users[traderId];

  if (!cfg.integrationEnabled) {
    return {
      connected: false,
      connectionState: 'COMING_SOON',
      statusMessage: 'This feature is coming soon.',
      aiAutoTradeEnabled: false,
      snapshot: null,
      lastSyncAt: rec?.lastSyncAt || null,
      connectedAt: rec?.connectedAt || null,
    };
  }

  if (!rec) {
    return {
      connected: false,
      connectionState: 'NOT_CONFIGURED',
      statusMessage: 'No Exness MT5 Real account connected yet.',
      aiAutoTradeEnabled: false,
      snapshot: null,
      lastSyncAt: null,
      connectedAt: null,
    };
  }

  return {
    connected: rec.connectionState === 'CONNECTED' && Boolean(rec.snapshot),
    connectionState: rec.connectionState,
    statusMessage:
      rec.connectionState === 'CONNECTED'
        ? `Connected to ${rec.server} (${rec.loginMasked})`
        : rec.lastError || `Account state: ${rec.connectionState}`,
    ...(rec.lastErrorRomanUrdu ? { romanUrduError: rec.lastErrorRomanUrdu } : {}),
    ...(rec.suggestedFix ? { suggestedFix: rec.suggestedFix } : {}),
    aiAutoTradeEnabled: rec.aiAutoTradeEnabled,
    snapshot: rec.snapshot,
    lastSyncAt: rec.lastSyncAt,
    connectedAt: rec.connectedAt,
  };
}
