import { addAuditLog } from '../store.ts';
import { classifyAndLogMt5Error } from './errorLoggingService.ts';
import {
  callMt5Bridge,
  decryptMt5Secret,
  encryptMt5Secret,
  maskMt5Value,
  validateBridgeUrl,
} from './mt5BridgeService.ts';
import {
  appendBridgeHealthLog,
  getAllUserMt5RecordsInternal,
  getBridgeConfigInternal,
  updateBridgeConfigInternal,
} from './realAccountDataService.ts';
import type {
  AdminBridgeConfigPublic,
  AdminLiveAccountMonitorRow,
  AdminLiveAccountsOverview,
  Mt5ConnectionState,
} from './types.ts';

function toPublicBridgeConfig(): AdminBridgeConfigPublic {
  const cfg = getBridgeConfigInternal();
  const secretPlain = decryptMt5Secret(cfg.bridgeSecretEnc);
  return {
    integrationEnabled: cfg.integrationEnabled,
    bridgeHttpUrl: cfg.bridgeHttpUrl,
    bridgeWsUrl: cfg.bridgeWsUrl,
    bridgeSecretConfigured: Boolean(secretPlain),
    bridgeSecretMasked: secretPlain ? maskMt5Value(secretPlain) : '',
    defaultExnessServer: cfg.defaultExnessServer,
    exnessDemoServer: cfg.exnessDemoServer,
    requestTimeoutMs: cfg.requestTimeoutMs,
    reconnectIntervalMs: cfg.reconnectIntervalMs,
    syncIntervalMs: cfg.syncIntervalMs,
    lastBridgeTestOk: cfg.lastBridgeTestOk,
    lastBridgeTestAt: cfg.lastBridgeTestAt,
    lastBridgeStatus: cfg.lastBridgeStatus,
    lastBridgeError: cfg.lastBridgeError,
    healthLogs: cfg.healthLogs,
    updatedAt: cfg.updatedAt,
  };
}

export function updateAdminBridgeSettings(params: {
  adminId: string;
  bridgeHttpUrl?: string;
  bridgeWsUrl?: string;
  bridgeSecret?: string;
  defaultExnessServer?: string;
  exnessDemoServer?: string;
  requestTimeoutMs?: number;
  reconnectIntervalMs?: number;
  syncIntervalMs?: number;
}): AdminBridgeConfigPublic {
  const nextHttp =
    params.bridgeHttpUrl !== undefined ? validateBridgeUrl(params.bridgeHttpUrl, 'http') : undefined;
  const nextWs =
    params.bridgeWsUrl !== undefined ? validateBridgeUrl(params.bridgeWsUrl, 'ws') : undefined;

  updateBridgeConfigInternal((cfg) => ({
    ...cfg,
    ...(nextHttp !== undefined ? { bridgeHttpUrl: nextHttp } : {}),
    ...(nextWs !== undefined ? { bridgeWsUrl: nextWs } : {}),
    ...(params.bridgeSecret !== undefined && params.bridgeSecret.trim()
      ? { bridgeSecretEnc: encryptMt5Secret(params.bridgeSecret.trim()) }
      : {}),
    ...(params.defaultExnessServer !== undefined && params.defaultExnessServer.trim()
      ? { defaultExnessServer: params.defaultExnessServer.trim().slice(0, 64) }
      : {}),
    ...(params.exnessDemoServer !== undefined && params.exnessDemoServer.trim()
      ? { exnessDemoServer: params.exnessDemoServer.trim().slice(0, 64) }
      : {}),
    ...(Number.isFinite(Number(params.requestTimeoutMs))
      ? { requestTimeoutMs: Math.max(1500, Math.min(30_000, Number(params.requestTimeoutMs))) }
      : {}),
    ...(Number.isFinite(Number(params.reconnectIntervalMs))
      ? { reconnectIntervalMs: Math.max(1000, Math.min(60_000, Number(params.reconnectIntervalMs))) }
      : {}),
    ...(Number.isFinite(Number(params.syncIntervalMs))
      ? { syncIntervalMs: Math.max(1500, Math.min(60_000, Number(params.syncIntervalMs))) }
      : {}),
  }));

  addAuditLog(
    params.adminId,
    'ADMIN_MT5_BRIDGE_UPDATED',
    'LIVE_ACCOUNTS',
    `Bridge settings updated (HTTP: ${nextHttp || getBridgeConfigInternal().bridgeHttpUrl || 'UNSET'})`
  );
  return toPublicBridgeConfig();
}

export async function testAdminBridgeConnection(adminId: string): Promise<{
  ok: boolean;
  state: Mt5ConnectionState;
  message: string;
  romanUrdu: string;
  latencyMs: number;
  config: AdminBridgeConfigPublic;
}> {
  const cfg = getBridgeConfigInternal();
  const startedAt = Date.now();
  const secret = decryptMt5Secret(cfg.bridgeSecretEnc) || '';

  if (!cfg.bridgeHttpUrl || !secret) {
    const state: Mt5ConnectionState = 'NOT_CONFIGURED';
    const message = 'MT5 Bridge HTTP URL and Auth Secret must both be configured before testing.';
    const romanUrdu =
      'Test se pehle MT5 Bridge HTTP URL aur Bridge Auth Secret dono save karna zaroori hain.';
    updateBridgeConfigInternal((c) => ({
      ...c,
      lastBridgeTestOk: false,
      lastBridgeTestAt: new Date().toISOString(),
      lastBridgeStatus: state,
      lastBridgeError: message,
      integrationEnabled: false,
    }));
    appendBridgeHealthLog({ ok: false, state, message, romanUrdu });
    return { ok: false, state, message, romanUrdu, latencyMs: 0, config: toPublicBridgeConfig() };
  }

  try {
    const health = await callMt5Bridge<Record<string, unknown>>({
      baseUrl: cfg.bridgeHttpUrl,
      secret,
      endpointPath: '/health',
      method: 'GET',
      timeoutMs: cfg.requestTimeoutMs,
    });
    if (health.ok === false || health.authenticated === false) {
      throw new Error(
        typeof health.error === 'string'
          ? health.error
          : 'MT5 Bridge rejected authentication secret on /health.'
      );
    }

    const latencyMs = Date.now() - startedAt;
    const message = `Verified authenticated MT5 Bridge (${latencyMs}ms)`;
    const romanUrdu = 'MT5 Bridge kamyabi se connect aur authenticate ho gaya hai.';

    updateBridgeConfigInternal((c) => ({
      ...c,
      lastBridgeTestOk: true,
      lastBridgeTestAt: new Date().toISOString(),
      lastBridgeStatus: 'CONNECTED',
      lastBridgeError: null,
    }));
    appendBridgeHealthLog({ ok: true, state: 'CONNECTED', message, romanUrdu });
    addAuditLog(adminId, 'ADMIN_MT5_BRIDGE_TEST_OK', cfg.bridgeHttpUrl, message);

    return {
      ok: true,
      state: 'CONNECTED',
      message,
      romanUrdu,
      latencyMs,
      config: toPublicBridgeConfig(),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const classified = classifyAndLogMt5Error({
      operation: 'testAdminBridgeConnection',
      err,
      traderId: adminId,
      ahUid: adminId,
      server: cfg.bridgeHttpUrl,
      endpoint: '/api/admin/live-accounts/test-bridge',
    });

    updateBridgeConfigInternal((c) => ({
      ...c,
      lastBridgeTestOk: false,
      lastBridgeTestAt: new Date().toISOString(),
      lastBridgeStatus: classified.state,
      lastBridgeError: classified.message,
      integrationEnabled: false,
    }));
    appendBridgeHealthLog({
      ok: false,
      state: classified.state,
      message: classified.message,
      romanUrdu: classified.romanUrdu,
    });

    return {
      ok: false,
      state: classified.state,
      message: classified.message,
      romanUrdu: classified.romanUrdu,
      latencyMs,
      config: toPublicBridgeConfig(),
    };
  }
}

export async function setAdminLiveIntegrationEnabled(
  enabled: boolean,
  adminId: string
): Promise<{
  ok: boolean;
  state: Mt5ConnectionState;
  message: string;
  romanUrdu: string;
  config: AdminBridgeConfigPublic;
}> {
  if (!enabled) {
    // Disabling hides live feature gracefully without touching open broker positions
    updateBridgeConfigInternal((c) => ({
      ...c,
      integrationEnabled: false,
    }));
    const message =
      'Live Account integration disabled cleanly. Existing broker positions are untouched.';
    const romanUrdu =
      'Live Account integration band kar di gayi hai (User Dashboard Coming Soon mode mein). Mojooda positions close nahi hongi.';
    appendBridgeHealthLog({
      ok: true,
      state: 'DISABLED_BY_ADMIN',
      message,
      romanUrdu,
    });
    addAuditLog(adminId, 'ADMIN_MT5_LIVE_DISABLED', 'LIVE_ACCOUNTS', message);
    return {
      ok: true,
      state: 'DISABLED_BY_ADMIN',
      message,
      romanUrdu,
      config: toPublicBridgeConfig(),
    };
  }

  // Strictly enforce live bridge reachability + secret check before allowing ENABLE
  const testResult = await testAdminBridgeConnection(adminId);
  if (!testResult.ok) {
    return {
      ok: false,
      state: testResult.state,
      message: `Cannot enable Live Account Integration: ${testResult.message}`,
      romanUrdu: `Integration enable nahi ho sakti jab tak valid MT5 Bridge reachable na ho: ${testResult.romanUrdu}`,
      config: testResult.config,
    };
  }

  updateBridgeConfigInternal((c) => ({
    ...c,
    integrationEnabled: true,
  }));
  addAuditLog(
    adminId,
    'ADMIN_MT5_LIVE_ENABLED',
    'LIVE_ACCOUNTS',
    'Verified reachable MT5 bridge and enabled Live Account Integration'
  );
  return {
    ok: true,
    state: 'CONNECTED',
    message: 'Verified MT5 Bridge & enabled Live Account Integration for users.',
    romanUrdu: 'MT5 Bridge verify ho gaya aur Live Account Integration enable kar di gayi hai.',
    config: toPublicBridgeConfig(),
  };
}

/**
 * Strictly read-only masked monitoring table for Admin.
 * Contains ZERO methods to place trades, close positions, edit SL/TP/lots, or toggle user AI Auto Trade.
 */
export function getAdminLiveAccountsOverview(): AdminLiveAccountsOverview {
  const config = toPublicBridgeConfig();
  const records = getAllUserMt5RecordsInternal();

  const users: AdminLiveAccountMonitorRow[] = records.map((r) => ({
    ahUid: r.ahUid,
    displayName: r.displayName,
    loginMasked: r.loginMasked,
    server: r.server,
    connectionState: r.connectionState,
    equity: r.snapshot ? r.snapshot.equity : null,
    balance: r.snapshot ? r.snapshot.balance : null,
    openPositionsCount: r.snapshot ? r.snapshot.openPositions.length : 0,
    todaysPnl: r.snapshot ? r.snapshot.todaysPnl : null,
    lastSyncAt: r.lastSyncAt,
    lastError: r.lastError,
  }));

  const connectedUsers = records.filter((r) => r.connectionState === 'CONNECTED').length;
  const totalOpenPositions = records.reduce(
    (sum, r) => sum + (r.snapshot ? r.snapshot.openPositions.length : 0),
    0
  );
  const totalRealEquity = Number(
    records.reduce((sum, r) => sum + (r.snapshot ? r.snapshot.equity : 0), 0).toFixed(2)
  );
  const totalTodaysPnl = Number(
    records.reduce((sum, r) => sum + (r.snapshot ? r.snapshot.todaysPnl : 0), 0).toFixed(2)
  );

  return {
    config,
    totals: {
      configuredUsers: records.length,
      connectedUsers,
      totalOpenPositions,
      totalRealEquity,
      totalTodaysPnl,
    },
    users,
  };
}
