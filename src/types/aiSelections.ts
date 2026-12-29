import type { AiProviderType, GranularProviderHealthStatus, ProviderPriorityConfig } from './trading.ts';

export type AiModuleId =
  | 'ict_trading_engine'
  | 'error_monitor_auto_repair'
  | 'ai_support_assistant'
  | 'ai_chat'
  | 'ai_chatbox'
  | 'vip_chat'
  | 'chart_ai_analysis'
  | 'market_analysis_ai'
  | 'trading_decision_ai'
  | 'universal_market_analysis'
  | 'market_research_ai'
  | 'ai_diagnostics'
  | 'ah_assistence'
  | 'login_signin_ai';

export type AiSelectionStatus =
  | 'CONNECTED'
  | 'ACTIVE'
  | 'INACTIVE'
  | 'ERROR'
  | 'NOT_CONFIGURED';

export type AiModelAvailabilityStatus =
  | 'ACTIVE'
  | 'INACTIVE'
  | 'ERROR'
  | 'UNAVAILABLE';

export type RegistryModelSource =
  | 'BUILTIN_GEMINI'
  | 'SAVED_PROVIDER'
  | 'SAVED_DISCOVERED'
  | 'OPENROUTER_ROUTER';

export interface RegistryProviderEntry {
  id: string;
  name: string;
  providerType: AiProviderType;
  protocol: 'gemini' | 'openai' | 'anthropic';
  baseUrl?: string;
  keyConfigured: boolean;
  configured: boolean;
  enabled: boolean;
  maskedKey: string;
  isActiveGlobal: boolean;
  isFallbackGlobal: boolean;
  priorityOrder: number;
  healthStatus: GranularProviderHealthStatus;
  connectionStatus: AiSelectionStatus;
  rawStatus: string;
  savedModelCount: number;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  sourceLabel: string;
}

export interface RegistryModelEntry {
  uid: string; // `${providerId}::${modelId}`
  providerId: string;
  providerName: string;
  providerType: AiProviderType;
  protocol: 'gemini' | 'openai' | 'anthropic';
  modelId: string;
  modelDisplayName?: string;
  label: string;
  source: RegistryModelSource;
  isActiveGlobal: boolean;
  isConfigured: boolean;
  enabled?: boolean;
  healthStatus?: GranularProviderHealthStatus;
  availabilityStatus: AiModelAvailabilityStatus;
  availabilityLabel: string;
  lastErrorMessage: string | null;
  contextLength?: number | null;
  capabilities?: string[];
  freeTierClassification?: string;
}

export interface PreviousModuleAssignment {
  providerId: string;
  providerName: string;
  modelId: string;
  active: boolean;
  savedAt: string;
}

export type ModelHealthState =
  | 'AVAILABLE'
  | 'CONNECTED'
  | 'RATE_LIMITED'
  | 'QUOTA_EXHAUSTED'
  | 'TIMEOUT'
  | 'AUTH_FAILED'
  | 'EMPTY_RESPONSE'
  | 'UPSTREAM_UNAVAILABLE';

export interface ProviderModelHealthEntry {
  key: string; // `${providerId}::${modelId}`
  providerId: string;
  providerName: string;
  providerType: string;
  modelId: string;
  healthState: ModelHealthState;
  blockedUntilMs: number | null;
  retryAfterSec: number | null;
  lastHttpStatus: number | null;
  lastErrorCategory: string | null;
  lastErrorMessage: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  last429At: string | null;
  emptyResponseCount: number;
  rateLimitCount: number;
  consecutiveFailures: number;
  updatedAt: string;
}

export interface FallbackModelTarget {
  providerId: string;
  modelId: string;
}

export interface ModuleAiAssignment {
  moduleId: AiModuleId;
  moduleName: string;
  description: string;
  category: 'TRADING' | 'CHAT' | 'SUPPORT' | 'SYSTEM';
  providerId: string | null;
  providerName: string | null;
  providerType: AiProviderType | null;
  modelId: string | null;
  previousAssignment: PreviousModuleAssignment | null;
  fallbackEnabled: boolean;
  fallbackModels: FallbackModelTarget[];
  active: boolean;
  usingGlobalDefault: boolean;
  status: AiSelectionStatus;
  lastActualProviderName: string | null;
  lastActualModelId: string | null;
  lastUsedFallback: boolean;
  lastFallbackReason: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorMessage: string | null;
  lastLatencyMs: number | null;
  lastHttpStatus: number | null;
  updatedAt: string | null;
  updatedBy: string | null;
  requiredCapabilities?: string[];
}

export interface AiSelectionsSummary {
  totalProviders: number;
  configuredProviders: number;
  enabledProviders?: number;
  totalModels: number;
  activeModels: number;
  inactiveModels: number;
  errorModels: number;
  totalModules: number;
  assignedActiveModules: number;
  usingGlobalDefaultModules: number;
  errorModules: number;
}

export interface AiSelectionsOverviewResponse {
  ok: true;
  providers: RegistryProviderEntry[];
  models: RegistryModelEntry[];
  modules: ModuleAiAssignment[];
  modelHealth: ProviderModelHealthEntry[];
  providerPriority?: ProviderPriorityConfig;
  summary: AiSelectionsSummary;
  fetchedAt: string;
}

export interface AiModuleTestResult {
  ok: boolean;
  moduleId: AiModuleId;
  providerId: string;
  providerName: string;
  modelId: string;
  httpStatus: number;
  latencyMs: number;
  message: string;
  errorMessage?: string;
  testedAt: string;
}
