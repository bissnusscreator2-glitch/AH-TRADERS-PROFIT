import type {
  AdminBridgeConfigPublic,
  AdminLiveAccountMonitorRow,
  AdminLiveAccountsOverview,
  AiTradeManagementStatus,
  DemoAccountSnapshot,
  Mt5ConnectionState,
  OrderDirection,
  OrderExecutionKind,
  RealAccountSnapshot,
  TradingAccountType,
  TradingOverviewResponse,
  UnifiedPendingOrder,
  UnifiedPosition,
} from '../../src/types/mt5.ts';

export type {
  AdminBridgeConfigPublic,
  AdminLiveAccountMonitorRow,
  AdminLiveAccountsOverview,
  AiTradeManagementStatus,
  DemoAccountSnapshot,
  Mt5ConnectionState,
  OrderDirection,
  OrderExecutionKind,
  RealAccountSnapshot,
  TradingAccountType,
  TradingOverviewResponse,
  UnifiedPendingOrder,
  UnifiedPosition,
};

export interface EncryptedSecretBlob {
  iv: string;
  tag: string;
  data: string;
  last4: string;
  updatedAt: string;
}

export interface StoredBridgeConfig {
  integrationEnabled: boolean;
  bridgeHttpUrl: string;
  bridgeWsUrl: string;
  bridgeSecretEnc: EncryptedSecretBlob | null;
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

export interface StoredRealAiManagementPlan {
  traderId: string;
  ticket: string;
  symbol: string;
  timeframe: string;
  direction: OrderDirection;
  entryPrice: number;
  initialStopLoss: number;
  currentStopLoss: number | null;
  tp1: number;
  tp2: number;
  tp3: number;
  initialVolume: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  extendedProfitMode: boolean;
  trailingActive: boolean;
  trailingMode: 'NONE' | 'SWING' | 'ATR' | 'STRUCTURE' | 'VOLATILITY';
  trailingStopPrice: number | null;
  manualOverrideAt: string | null;
  signalId?: string;
  tradeCode?: string;
  lastDecisionReason?: string;
  lastCheckedAt: string;
  updatedAt: string;
}

export interface StoredUserMt5Record {
  traderId: string;
  ahUid: string;
  displayName: string;
  login: string;
  loginMasked: string;
  server: string;
  brokerName: string;
  passwordEnc: EncryptedSecretBlob | null;
  connectionState: Mt5ConnectionState;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorRomanUrdu: string | null;
  suggestedFix: string | null;
  aiAutoTradeEnabled: boolean;
  snapshot: RealAccountSnapshot | null;
  updatedAt: string;
}

export interface StoredDemoAiPrefs {
  aiAutoTradeEnabled: boolean;
  updatedAt: string;
}

export interface Mt5StoreFile {
  bridgeConfig: StoredBridgeConfig;
  users: Record<string, StoredUserMt5Record>;
  demoAiPrefs: Record<string, StoredDemoAiPrefs>;
  aiManagementPlans?: Record<string, StoredRealAiManagementPlan>;
}

export interface BridgeOrderPayload {
  accountId: string;
  server: string;
  password: string;
  symbol: string;
  orderKind: OrderExecutionKind;
  direction: OrderDirection;
  volume: number;
  entryPrice?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  source: 'MANUAL' | 'AI_AUTO' | 'ON_TAP';
  comment?: string;
}
