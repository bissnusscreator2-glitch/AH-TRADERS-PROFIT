export type Mt5ConnectionState =
  | 'NOT_CONFIGURED'
  | 'COMING_SOON'
  | 'DISABLED_BY_ADMIN'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'AUTHENTICATION_FAILED'
  | 'INVALID_ACCOUNT'
  | 'INVALID_SERVER'
  | 'BRIDGE_UNAVAILABLE'
  | 'BROKER_REJECTED_ORDER'
  | 'CONNECTION_TIMEOUT';

export type TradingAccountType = 'DEMO' | 'REAL';
export type OrderExecutionKind = 'MARKET' | 'BUY_LIMIT' | 'SELL_LIMIT' | 'BUY_STOP' | 'SELL_STOP';
export type OrderDirection = 'BUY' | 'SELL';

export interface AiTradeManagementStatus {
  active: boolean;
  managedBy: 'AI_AUTO' | 'MANUAL' | 'NONE';
  entryStatus: 'CONFIRMED' | 'PENDING';
  tp1Status: 'PENDING' | 'HIT';
  tp2Status: 'PENDING' | 'HIT';
  tp3Status: 'PENDING' | 'HIT' | 'CLOSED';
  slStatus: 'ORIGINAL' | 'MOVED_TO_BE' | 'MOVED_TO_TP1' | 'TRAILING_ACTIVE' | 'MANUAL_OVERRIDE';
  trailingMode: 'NONE' | 'SWING' | 'ATR' | 'STRUCTURE' | 'VOLATILITY';
  trailingActive: boolean;
  trailingStopPrice: number | null;
  extendedProfitMode: boolean;
  lastDecisionReason?: string;
  lastCheckedAt?: string;
}

export interface UnifiedPosition {
  id: string;
  ticket: string;
  accountType: TradingAccountType;
  symbol: string;
  direction: OrderDirection;
  volume: number;
  initialVolume?: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  unrealizedPnl: number;
  commission: number;
  swap: number;
  source: 'MANUAL' | 'AI_AUTO' | 'ON_TAP';
  comment?: string;
  partialCloseSupported?: boolean;
  aiManagement?: AiTradeManagementStatus;
  openedAt: string;
  updatedAt: string;
}

export interface UnifiedPendingOrder {
  id: string;
  ticket: string;
  accountType: TradingAccountType;
  symbol: string;
  orderKind: Exclude<OrderExecutionKind, 'MARKET'>;
  direction: OrderDirection;
  volume: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  source: 'MANUAL' | 'AI_AUTO';
  expiresAt?: string | null;
  createdAt: string;
  status: 'PENDING';
}

export interface RealAccountSnapshot {
  loginMasked: string;
  server: string;
  brokerName: string;
  currency: string;
  leverage: number;
  marginMode: 'HEDGING' | 'NETTING';
  tradeAllowed: boolean;
  balance: number;
  equity: number;
  freeMargin: number;
  usedMargin: number;
  marginLevelPct: number | null;
  floatingPnl: number;
  todaysPnl: number;
  todaysTradesCount: number;
  openPositions: UnifiedPosition[];
  pendingOrders: UnifiedPendingOrder[];
  lastSyncAt: string;
}

export interface DemoAccountSnapshot {
  currency: string;
  balance: number;
  equity: number;
  freeMargin: number;
  usedMargin: number;
  marginLevelPct: number | null;
  floatingPnl: number;
  todaysPnl: number;
  todaysTradesCount: number;
  openPositions: UnifiedPosition[];
  pendingOrders: UnifiedPendingOrder[];
  lastSyncAt: string;
}

export interface TradingOverviewResponse {
  liveIntegrationEnabled: boolean;
  bridgeStatus: 'CONNECTED' | 'UNAVAILABLE' | 'NOT_CONFIGURED';
  bridgeMessage: string;
  demo: {
    aiAutoTradeEnabled: boolean;
    snapshot: DemoAccountSnapshot;
  };
  real: {
    connected: boolean;
    connectionState: Mt5ConnectionState;
    statusMessage: string;
    romanUrduError?: string;
    suggestedFix?: string;
    aiAutoTradeEnabled: boolean;
    snapshot: RealAccountSnapshot | null;
    lastSyncAt: string | null;
    connectedAt: string | null;
  };
}

export interface AdminBridgeConfigPublic {
  integrationEnabled: boolean;
  bridgeHttpUrl: string;
  bridgeWsUrl: string;
  bridgeSecretConfigured: boolean;
  bridgeSecretMasked: string;
  defaultExnessServer: string;
  exnessDemoServer: string;
  requestTimeoutMs: number;
  reconnectIntervalMs: number;
  syncIntervalMs: number;
  lastBridgeTestOk: boolean;
  lastBridgeTestAt: string | null;
  lastBridgeStatus: string;
  lastBridgeError: string | null;
  healthLogs: Array<{
    id: string;
    ts: string;
    ok: boolean;
    state: Mt5ConnectionState;
    message: string;
    romanUrdu: string;
  }>;
  updatedAt: string;
}

export interface AdminLiveAccountMonitorRow {
  ahUid: string;
  displayName: string;
  loginMasked: string;
  server: string;
  connectionState: Mt5ConnectionState;
  equity: number | null;
  balance: number | null;
  openPositionsCount: number;
  todaysPnl: number | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface AdminLiveAccountsOverview {
  config: AdminBridgeConfigPublic;
  totals: {
    configuredUsers: number;
    connectedUsers: number;
    totalOpenPositions: number;
    totalRealEquity: number;
    totalTodaysPnl: number;
  };
  users: AdminLiveAccountMonitorRow[];
}
