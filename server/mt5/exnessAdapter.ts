import { callMt5Bridge, decryptMt5Secret, maskMt5Value } from './mt5BridgeService.ts';
import type {
  BridgeOrderPayload,
  RealAccountSnapshot,
  StoredBridgeConfig,
  UnifiedPendingOrder,
  UnifiedPosition,
} from './types.ts';

export function validateExnessServerName(server: string): string {
  const clean = server.trim();
  if (!clean || clean.length < 5 || clean.length > 64) {
    throw new Error('Invalid server: Enter a valid Exness MT5 Server (e.g., Exness-MT5Real, Exness-MT5Real9, Exness-MT5Trial).');
  }
  if (!/^(Exness-MT5(?:Real|Trial)\d{0,3}|ExnessMT5(?:Real|Trial)\d{0,3})$/i.test(clean)) {
    throw new Error(
      `Invalid server "${clean}": Expected official Exness MT5 server name (e.g., Exness-MT5Real or Exness-MT5Real12).`
    );
  }
  return clean;
}

export function validateMt5LoginId(login: string): string {
  const clean = String(login || '').trim();
  if (!/^\d{5,15}$/.test(clean)) {
    throw new Error('Invalid account: Exness MT5 Login ID must be numeric (5 to 15 digits).');
  }
  return clean;
}

function normalizeBridgePositions(raw: unknown): UnifiedPosition[] {
  if (!Array.isArray(raw)) return [];
  const out: UnifiedPosition[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    const ticket = String(p.ticket ?? p.id ?? '');
    const symbol = String(p.symbol ?? '').trim().toUpperCase();
    if (!ticket || !symbol) continue;
    const dirRaw = String(p.direction ?? p.type ?? 'BUY').toUpperCase();
    const direction = dirRaw === 'SELL' || dirRaw === 'SHORT' || dirRaw === '1' ? 'SELL' : 'BUY';
    const volume = Number(p.volume ?? p.lots ?? 0);
    const entryPrice = Number(p.entryPrice ?? p.priceOpen ?? p.openPrice ?? 0);
    const currentPrice = Number(p.currentPrice ?? p.priceCurrent ?? entryPrice);
    const slRaw = Number(p.stopLoss ?? p.sl ?? 0);
    const tpRaw = Number(p.takeProfit ?? p.tp ?? 0);
    const comment = typeof p.comment === 'string' ? p.comment : '';
    const source: UnifiedPosition['source'] = comment.includes('AH_AI')
      ? 'AI_AUTO'
      : comment.includes('AH_TAP')
      ? 'ON_TAP'
      : 'MANUAL';

    out.push({
      id: `mt5:${ticket}`,
      ticket,
      accountType: 'REAL',
      symbol,
      direction,
      volume: Number.isFinite(volume) ? volume : 0,
      entryPrice: Number.isFinite(entryPrice) ? entryPrice : 0,
      currentPrice: Number.isFinite(currentPrice) ? currentPrice : 0,
      stopLoss: Number.isFinite(slRaw) && slRaw > 0 ? slRaw : null,
      takeProfit: Number.isFinite(tpRaw) && tpRaw > 0 ? tpRaw : null,
      unrealizedPnl: Number(p.unrealizedPnl ?? p.profit ?? 0) || 0,
      commission: Number(p.commission ?? 0) || 0,
      swap: Number(p.swap ?? 0) || 0,
      source,
      comment,
      openedAt: typeof p.openedAt === 'string' ? p.openedAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  return out;
}

function normalizeBridgePendingOrders(raw: unknown): UnifiedPendingOrder[] {
  if (!Array.isArray(raw)) return [];
  const out: UnifiedPendingOrder[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const ticket = String(o.ticket ?? o.id ?? '');
    const symbol = String(o.symbol ?? '').trim().toUpperCase();
    if (!ticket || !symbol) continue;
    const kindRaw = String(o.orderKind ?? o.type ?? 'BUY_LIMIT').toUpperCase();
    const orderKind: UnifiedPendingOrder['orderKind'] =
      kindRaw === 'SELL_LIMIT' || kindRaw === 'BUY_STOP' || kindRaw === 'SELL_STOP'
        ? kindRaw
        : 'BUY_LIMIT';
    const direction = orderKind.startsWith('SELL') ? 'SELL' : 'BUY';
    const entryPrice = Number(o.entryPrice ?? o.priceOpen ?? 0);
    const currentPrice = Number(o.currentPrice ?? entryPrice);
    const slRaw = Number(o.stopLoss ?? o.sl ?? 0);
    const tpRaw = Number(o.takeProfit ?? o.tp ?? 0);
    out.push({
      id: `mt5-ord:${ticket}`,
      ticket,
      accountType: 'REAL',
      symbol,
      orderKind,
      direction,
      volume: Number(o.volume ?? 0) || 0,
      entryPrice: Number.isFinite(entryPrice) ? entryPrice : 0,
      currentPrice: Number.isFinite(currentPrice) ? currentPrice : 0,
      stopLoss: Number.isFinite(slRaw) && slRaw > 0 ? slRaw : null,
      takeProfit: Number.isFinite(tpRaw) && tpRaw > 0 ? tpRaw : null,
      source: 'MANUAL',
      expiresAt: typeof o.expiresAt === 'string' ? o.expiresAt : null,
      createdAt: typeof o.createdAt === 'string' ? o.createdAt : new Date().toISOString(),
      status: 'PENDING',
    });
  }
  return out;
}

export function buildRealSnapshotFromBridgeResponse(
  login: string,
  server: string,
  raw: Record<string, unknown>
): RealAccountSnapshot {
  const acct = (raw.account && typeof raw.account === 'object' ? raw.account : raw) as Record<string, unknown>;
  const balance = Number(acct.balance ?? 0);
  const equity = Number(acct.equity ?? balance);
  const freeMargin = Number(acct.freeMargin ?? acct.marginFree ?? equity);
  const usedMargin = Number(acct.usedMargin ?? acct.margin ?? Math.max(0, equity - freeMargin));
  const marginLevelRaw = acct.marginLevel ?? acct.marginLevelPct;
  const openPositions = normalizeBridgePositions(raw.positions ?? acct.positions);
  const pendingOrders = normalizeBridgePendingOrders(raw.orders ?? raw.pendingOrders ?? acct.orders);
  const floatingPnl =
    Number(acct.floatingPnl ?? acct.profit ?? openPositions.reduce((s, p) => s + p.unrealizedPnl, 0)) || 0;

  return {
    loginMasked: maskMt5Value(login),
    server,
    brokerName: String(acct.brokerName || acct.company || 'Exness Technologies Ltd'),
    currency: String(acct.currency || 'USD'),
    leverage: Math.max(1, Number(acct.leverage || 200)),
    marginMode: String(acct.marginMode || 'HEDGING').toUpperCase() === 'NETTING' ? 'NETTING' : 'HEDGING',
    tradeAllowed: acct.tradeAllowed !== false,
    balance: Number(balance.toFixed(2)),
    equity: Number(equity.toFixed(2)),
    freeMargin: Number(freeMargin.toFixed(2)),
    usedMargin: Number(usedMargin.toFixed(2)),
    marginLevelPct:
      typeof marginLevelRaw === 'number' && Number.isFinite(marginLevelRaw)
        ? Number(marginLevelRaw.toFixed(2))
        : usedMargin > 0
        ? Number(((equity / usedMargin) * 100).toFixed(2))
        : null,
    floatingPnl: Number(floatingPnl.toFixed(2)),
    todaysPnl: Number((Number(acct.todaysPnl ?? floatingPnl) || 0).toFixed(2)),
    todaysTradesCount: Math.max(0, Math.round(Number(acct.todaysTradesCount ?? 0) || 0)),
    openPositions,
    pendingOrders,
    lastSyncAt: new Date().toISOString(),
  };
}

export async function verifyAndSyncExnessAccountViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  login: string;
  server: string;
  password: string;
}): Promise<RealAccountSnapshot> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  if (!params.bridgeConfig.bridgeHttpUrl || !secret) {
    throw new Error('MT5 Bridge URL or Auth Secret is not configured by Admin.');
  }
  const cleanLogin = validateMt5LoginId(params.login);
  const cleanServer = validateExnessServerName(params.server);
  if (!params.password || params.password.length < 4) {
    throw new Error('Invalid password: Trading password is required.');
  }

  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/verify-account',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      accountId: cleanLogin,
      server: cleanServer,
      password: params.password,
    },
  });

  if (raw.authenticated === false || raw.ok === false) {
    throw new Error(typeof raw.error === 'string' ? raw.error : 'Authentication failed against Exness MT5 bridge.');
  }

  return buildRealSnapshotFromBridgeResponse(cleanLogin, cleanServer, raw);
}

export async function syncExnessSnapshotViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  login: string;
  server: string;
  password: string;
}): Promise<RealAccountSnapshot> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/account',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      accountId: params.login,
      server: params.server,
      password: params.password,
    },
  });
  return buildRealSnapshotFromBridgeResponse(params.login, params.server, raw);
}

export async function executeExnessOrderViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  order: BridgeOrderPayload;
}): Promise<{ snapshot?: RealAccountSnapshot; ticket?: string; message?: string }> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/execute',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      ...params.order,
    },
  });
  if (raw.rejected === true || raw.ok === false) {
    throw new Error(typeof raw.error === 'string' ? raw.error : 'Broker rejected order.');
  }
  const hasAccount = Boolean(raw.account || raw.equity !== undefined || raw.balance !== undefined);
  return {
    ticket: typeof raw.ticket === 'string' || typeof raw.ticket === 'number' ? String(raw.ticket) : undefined,
    message: typeof raw.message === 'string' ? raw.message : 'Executed via MT5 Bridge',
    ...(hasAccount
      ? {
          snapshot: buildRealSnapshotFromBridgeResponse(
            params.order.accountId,
            params.order.server,
            raw
          ),
        }
      : {}),
  };
}

export async function modifyExnessSlTpViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  login: string;
  server: string;
  password: string;
  ticket: string;
  stopLoss: number | null;
  takeProfit: number | null;
}): Promise<{ snapshot?: RealAccountSnapshot }> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/modify-sl-tp',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      accountId: params.login,
      server: params.server,
      password: params.password,
      ticket: params.ticket,
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
    },
  });
  if (raw.rejected === true || raw.ok === false) {
    throw new Error(typeof raw.error === 'string' ? raw.error : 'Broker rejected SL/TP modification.');
  }
  const hasAccount = Boolean(raw.account || raw.equity !== undefined || raw.balance !== undefined);
  return {
    ...(hasAccount ? { snapshot: buildRealSnapshotFromBridgeResponse(params.login, params.server, raw) } : {}),
  };
}

export async function partialCloseExnessViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  login: string;
  server: string;
  password: string;
  ticket: string;
  volume: number;
}): Promise<{ snapshot?: RealAccountSnapshot; message?: string }> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/partial-close',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      accountId: params.login,
      server: params.server,
      password: params.password,
      ticket: params.ticket,
      volume: params.volume,
    },
  });
  if (raw.rejected === true || raw.ok === false) {
    throw new Error(typeof raw.error === 'string' ? raw.error : 'Broker rejected partial close request.');
  }
  const hasAccount = Boolean(raw.account || raw.equity !== undefined || raw.balance !== undefined);
  return {
    message: typeof raw.message === 'string' ? raw.message : `Partially closed ${params.volume} lots on ticket ${params.ticket}.`,
    ...(hasAccount ? { snapshot: buildRealSnapshotFromBridgeResponse(params.login, params.server, raw) } : {}),
  };
}

export async function closeExnessPositionViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  login: string;
  server: string;
  password: string;
  ticket: string;
}): Promise<{ snapshot?: RealAccountSnapshot }> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/close-position',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      accountId: params.login,
      server: params.server,
      password: params.password,
      ticket: params.ticket,
    },
  });
  if (raw.rejected === true || raw.ok === false) {
    throw new Error(typeof raw.error === 'string' ? raw.error : 'Broker rejected close request.');
  }
  const hasAccount = Boolean(raw.account || raw.equity !== undefined || raw.balance !== undefined);
  return {
    ...(hasAccount ? { snapshot: buildRealSnapshotFromBridgeResponse(params.login, params.server, raw) } : {}),
  };
}

export async function cancelExnessPendingViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  login: string;
  server: string;
  password: string;
  ticket: string;
}): Promise<{ snapshot?: RealAccountSnapshot }> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/cancel-order',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      accountId: params.login,
      server: params.server,
      password: params.password,
      ticket: params.ticket,
    },
  });
  if (raw.rejected === true || raw.ok === false) {
    throw new Error(typeof raw.error === 'string' ? raw.error : 'Broker rejected cancel pending order.');
  }
  const hasAccount = Boolean(raw.account || raw.equity !== undefined || raw.balance !== undefined);
  return {
    ...(hasAccount ? { snapshot: buildRealSnapshotFromBridgeResponse(params.login, params.server, raw) } : {}),
  };
}

export async function modifyExnessPendingViaBridge(params: {
  bridgeConfig: StoredBridgeConfig;
  login: string;
  server: string;
  password: string;
  ticket: string;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
}): Promise<{ snapshot?: RealAccountSnapshot }> {
  const secret = decryptMt5Secret(params.bridgeConfig.bridgeSecretEnc) || '';
  const raw = await callMt5Bridge<Record<string, unknown>>({
    baseUrl: params.bridgeConfig.bridgeHttpUrl,
    secret,
    endpointPath: '/modify-order',
    method: 'POST',
    timeoutMs: params.bridgeConfig.requestTimeoutMs,
    body: {
      broker: 'EXNESS',
      accountId: params.login,
      server: params.server,
      password: params.password,
      ticket: params.ticket,
      entryPrice: params.entryPrice,
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
    },
  });
  if (raw.rejected === true || raw.ok === false) {
    throw new Error(typeof raw.error === 'string' ? raw.error : 'Broker rejected pending order modification.');
  }
  const hasAccount = Boolean(raw.account || raw.equity !== undefined || raw.balance !== undefined);
  return {
    ...(hasAccount ? { snapshot: buildRealSnapshotFromBridgeResponse(params.login, params.server, raw) } : {}),
  };
}
