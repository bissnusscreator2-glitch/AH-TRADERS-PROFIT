export type UniversalProtocol =
  | 'openai'
  | 'openai_responses'
  | 'anthropic'
  | 'gemini'
  | 'custom_rest';

export type UniversalAuthMethod =
  | 'bearer'
  | 'x-api-key'
  | 'x-goog-api-key'
  | 'custom_header'
  | 'query_param'
  | 'none';

export type UniversalProviderTestStatus =
  | 'CONNECTED'
  | 'AUTHENTICATION FAILED'
  | 'MODEL NOT FOUND'
  | 'UNSUPPORTED PROTOCOL'
  | 'RATE LIMITED'
  | 'QUOTA EXHAUSTED'
  | 'TIMEOUT'
  | 'NETWORK ERROR'
  | 'GENERATION FAILED'
  | 'TEST PASSED';

export interface CustomRestMappingConfig {
  endpointPath: string; // e.g. /v1/generate
  promptField: string; // e.g. prompt or messages.0.content
  systemField?: string; // e.g. system
  modelField?: string; // e.g. model
  maxTokensField?: string; // e.g. max_tokens
  textPath: string; // dot/index path into response JSON, e.g. choices.0.text or output.text
  modelListPath?: string; // optional path for model discovery
}

export interface UniversalTestSnapshot {
  kind: 'CONNECTION' | 'GENERATION';
  status: UniversalProviderTestStatus;
  ok: boolean;
  providerName: string;
  modelId: string;
  protocol: UniversalProtocol;
  httpStatus: number | null;
  latencyMs: number;
  testedEndpointLabel: string;
  previewText?: string | null;
  errorMessage?: string | null;
  romanUrduExplanation?: string | null;
  suggestedFix?: string | null;
  testedAt: string;
}

export interface UniversalSavedModelItem {
  id: string;
  displayName: string;
  enabled: boolean;
  isDefault: boolean;
  source: 'DISCOVERED' | 'MANUAL';
  capabilities: string[];
  inputTokenLimit?: number;
  outputTokenLimit?: number;
}

export interface UniversalProviderView {
  id: string;
  name: string;
  providerType: string;
  protocol: UniversalProtocol;
  baseUrl: string;
  keyMasked: string;
  configured: boolean;
  enabled: boolean;
  active: boolean;
  isFallback: boolean;
  authMethod: UniversalAuthMethod;
  authHeaderName?: string;
  authQueryParam?: string;
  customHeaderKeys: string[]; // NEVER exposes raw header secret values
  organizationId?: string;
  apiVersion?: string;
  timeoutMs: number;
  customRestConfig?: CustomRestMappingConfig;
  defaultModelId: string;
  models: UniversalSavedModelItem[];
  savedModelCount: number;
  connectionStatus: string;
  lastConnectionTest: UniversalTestSnapshot | null;
  lastGenerationTest: UniversalTestSnapshot | null;
  lastLatencyMs: number | null;
  lastErrorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UniversalFailoverLogEntry {
  id: string;
  timestamp: string;
  featureId: string;
  originalProvider: string;
  originalModel: string;
  backupProvider: string;
  backupModel: string;
  failureReason: string;
  backupSucceeded: boolean;
  latencyMs: number;
}
