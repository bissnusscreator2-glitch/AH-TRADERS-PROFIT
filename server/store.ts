import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AdminSettings,
  AiEngineUsageStats,
  AiEngineVerificationStatus,
  AiErrorCategory,
  AiProviderType,
  AuditLogEntry,
  BacktestResult,
  ChartLayout,
  ChartTemplate,
  CustomAiProviderSummary,
  DiscoveredAiModel,
  GranularProviderHealthStatus,
  JournalEntry,
  OfficialAdminProfile,
  PaperAccountState,
  PriceAlert,
  ProviderPriorityConfig,
  SelfAuditReport,
  SentimentAlertRule,
  SentimentHistoryPoint,
  SentimentHistoryTimeframe,
  SharedTradeAttachment,
  SyncedAnnouncementCategory,
  TradeSignal,
  TraderAnalyticsSummary,
  TraderFollowEdge,
  TradersMediaKind,
  TradersMediaRecord,
  TradersPost,
  TradersPostCategory,
  TradersPostComment,
  TradersPostMediaItem,
  TraderSocialProfile,
  TraderSocialUserSummary,
  UserCustomStrategy,
  UserNotificationRecord,
  UserProfileData,
  VipMember,
  VipMessage,
} from '../src/types/trading.ts';
import { getExnessIntegrationStatus } from './marketData.ts';
import {
  generateRememberToken,
  getPinConfiguredAt,
  getPinPolicyVersion,
  hashRememberToken,
  invalidateTraderSessionsBefore,
  isGlobalPinPolicyEnabled,
  REMEMBER_TTL_MS,
} from './auth.ts';
import { getEngineCircuitState, isDeprecatedGeminiModel, stripModelsPrefix } from './aiProviders.ts';

// Authoritative server-side runtime state persisted to .data/store.json (never fabricated demo data).
// Real signals, journal entries, alerts, VIP messages, and layouts created by users
// are shared across traders and synchronized with Firebase Firestore when signed in.

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const STORE_BAK_PATH = `${STORE_PATH}.bak`;

export interface CustomAiProviderRecord {
  id: string;
  name: string;
  protocol: 'openai' | 'anthropic' | 'gemini';
  providerType?: AiProviderType;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  enabled?: boolean;
  priorityOrder?: number;
  status?: AiEngineVerificationStatus;
  verified?: boolean;
  lastTestedAt?: string | null;
  lastSuccessAt?: string | null;
  lastFailureAt?: string | null;
  lastHttpStatus?: number | null;
  lastErrorCategory?: AiErrorCategory | null;
  lastErrorMessage?: string | null;
  lastLatencyMs?: number | null;
  usage?: AiEngineUsageStats;
  availableModels?: DiscoveredAiModel[];
  savedModels?: DiscoveredAiModel[];
  createdAt: string;
  updatedAt?: string;
}

export interface TraderAccountRecord {
  traderId: string;
  ahUid?: string;
  accountKey: string;
  firebaseUid?: string;
  email?: string;
  displayName: string;
  createdAt: string;
  lastLoginAt: string;
}

export interface RememberTokenRecord {
  tokenHash: string;
  traderId: string;
  role: 'TRADER' | 'ADMIN';
  displayName: string;
  pinPolicyVersion?: number;
  persistent?: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
}

interface StoredUserProfileMeta {
  bio: string;
  avatarUrl: string;
  avatarDataUrl?: string;
  updatedAt: string;
}

export interface UserWorkspacePreferences {
  traderId: string;
  themeMode?: 'dark' | 'light';
  activeTradingAccount?: 'DEMO' | 'REAL';
  indicators?: Record<string, unknown>;
  indicatorSettings?: Record<string, unknown>;
  chartSettings?: Record<string, unknown>;
  voiceSettings?: Record<string, unknown>;
  defaultSymbol?: string;
  defaultTimeframe?: string;
  migratedFromLocalAt?: string;
  updatedAt: string;
}

const tradeSignals: TradeSignal[] = [];
const journalEntries: JournalEntry[] = [];
const priceAlerts: PriceAlert[] = [];
const chartLayouts: ChartLayout[] = [];
const chartTemplates: ChartTemplate[] = [];
const vipMessages: VipMessage[] = [];
const vipMembers = new Map<string, VipMember>();
const traderAccounts = new Map<string, TraderAccountRecord>();
const userProfiles = new Map<string, StoredUserProfileMeta>();
const userWorkspaces = new Map<string, UserWorkspacePreferences>();
const tradersPosts: TradersPost[] = [];
const tradersMedia: TradersMediaRecord[] = [];
const traderFollows: TraderFollowEdge[] = [];
const tradersPostViewLog = new Map<string, number>();
const userNotifications: UserNotificationRecord[] = [];
const rememberTokens = new Map<string, RememberTokenRecord>();
const auditLogs: AuditLogEntry[] = [];
const customAiProviders: CustomAiProviderRecord[] = [];
let activeCustomProviderId: string | null = null;
let fallbackCustomProviderId: string | null = null;
let builtinGeminiEnabled = true;
let builtinGeminiSavedModels: DiscoveredAiModel[] = [];
let providerPriority: ProviderPriorityConfig = {
  localFirst: true,
  orderedProviderIds: [],
  autoFallbackOnQuota: true,
  quotaRecoveryCooldownSec: 300,
  ollamaExecutionMode: 'auto',
};
let aiConfigVersion = 1;
let userCustomStrategy: UserCustomStrategy | null = null;

function isOllamaProviderLike(p: Pick<CustomAiProviderRecord, 'providerType' | 'baseUrl'>): boolean {
  return p.providerType === 'ollama' || /11434|ollama/i.test(p.baseUrl || '');
}

function isPersistableCustomProvider(p: CustomAiProviderRecord | null | undefined): p is CustomAiProviderRecord {
  if (!p || !p.id) return false;
  if (isOllamaProviderLike(p)) {
    return Boolean((p.baseUrl && p.baseUrl.trim()) || (p.name && p.name.trim()));
  }
  return Boolean(p.apiKey && String(p.apiKey).trim().length > 0);
}

function normalizeSavedModelEntry(m: Partial<DiscoveredAiModel> | string): DiscoveredAiModel | null {
  if (typeof m === 'string') {
    const id = stripModelsPrefix(m).trim().slice(0, 160);
    if (!id) return null;
    return {
      id,
      displayName: id,
      supportedMethods: ['generateContent'],
      supportsGeneration: true,
      multimodal: false,
      reasoning: false,
    };
  }
  const id = stripModelsPrefix(String(m?.id || '')).trim().slice(0, 160);
  if (!id) return null;
  return {
    id,
    displayName: String(m.displayName || id).trim().slice(0, 160),
    supportedMethods: Array.isArray(m.supportedMethods) ? m.supportedMethods : ['generateContent'],
    supportsGeneration: m.supportsGeneration !== false,
    multimodal: Boolean(m.multimodal),
    reasoning: Boolean(m.reasoning),
    ...(typeof m.inputTokenLimit === 'number' ? { inputTokenLimit: m.inputTokenLimit } : {}),
    ...(typeof m.outputTokenLimit === 'number' ? { outputTokenLimit: m.outputTokenLimit } : {}),
    ...(typeof m.deprecated === 'boolean' ? { deprecated: m.deprecated } : {}),
  };
}

function dedupeSavedModelsList(list: Array<DiscoveredAiModel | string> | undefined, primaryModelId?: string): DiscoveredAiModel[] {
  const dedup = new Map<string, DiscoveredAiModel>();
  const primary = primaryModelId ? stripModelsPrefix(primaryModelId).trim() : '';
  if (primary) {
    dedup.set(primary, {
      id: primary,
      displayName: primary,
      supportedMethods: ['generateContent'],
      supportsGeneration: true,
      multimodal: false,
      reasoning: false,
    });
  }
  if (Array.isArray(list)) {
    for (const item of list) {
      const normalized = normalizeSavedModelEntry(item);
      if (normalized) dedup.set(normalized.id, normalized);
    }
  }
  return Array.from(dedup.values());
}

function normalizeLoadedProvider(p: CustomAiProviderRecord): CustomAiProviderRecord {
  const cleanSaved = Array.isArray(p.savedModels)
    ? dedupeSavedModelsList(p.savedModels, p.modelId)
    : dedupeSavedModelsList([], p.modelId);
  return {
    ...p,
    enabled: p.enabled !== false,
    priorityOrder: typeof p.priorityOrder === 'number' && Number.isFinite(p.priorityOrder) ? p.priorityOrder : 100,
    apiKey: isOllamaProviderLike(p) && !String(p.apiKey || '').trim() ? '' : String(p.apiKey || '').trim(),
    savedModels: cleanSaved,
  };
}
const backtestHistory: BacktestResult[] = [];
let persistedPaperAccountState: PaperAccountState | null = null;
const persistedPaperStatesByUser = new Map<string, PaperAccountState>();
let legacyPaperMigratedToUserId: string | null = null;
const sentimentHistoryStore = new Map<string, SentimentHistoryPoint[]>();
const sentimentAlerts: SentimentAlertRule[] = [];
let lastAuditSnapshot: SelfAuditReport | null = null;

let signalCounter = 1000;
let ahUidCounter = 0;

let officialAdminProfile: OfficialAdminProfile = {
  displayName: 'AH TRADING Official',
  avatarUrl: '',
  description: 'Official Institutional Signals, Market Updates & Verified Administration Notices.',
  badgeLabel: 'OFFICIAL AH TRADING',
  updatedAt: new Date().toISOString(),
};

const ALLOWED_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-helium',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
];

const adminSettings: AdminSettings = {
  aiModel: 'gemini-4-hydrogen',
  aiThinkingLevel: 'MEDIUM',
  aiSystemNotes: '',
  autoVipOnJoin: true,
  ictAnalystEnabled: true,
  ictDefaultRiskPct: '0.5% - 1.0%',
  ictRequireKillzone: true,
  ictSystemAddendum: '',
  pinConfiguredAt: new Date().toISOString(),
  exnessConfigured: false,
  exnessStatusMessage: '',
};

function maskSecretKey(raw: string): string {
  const clean = raw.trim();
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

function formatSequentialAhUid(seq: number): string {
  return `AH100-${String(Math.max(1, Math.floor(seq))).padStart(6, '0')}`;
}

function parseAhUidNumber(uid?: string): number {
  if (!uid) return 0;
  const m = /^AH100-(\d+)$/i.exec(uid.trim());
  return m ? Number(m[1]) || 0 : 0;
}

function collectUsedAhUids(): Set<string> {
  const used = new Set<string>();
  for (const acc of traderAccounts.values()) {
    if (acc.ahUid) used.add(acc.ahUid.trim().toUpperCase());
  }
  for (const member of vipMembers.values()) {
    if (member.ahUid) used.add(member.ahUid.trim().toUpperCase());
  }
  return used;
}

function allocateUniqueAhUid(): string {
  const used = collectUsedAhUids();
  for (const uid of used) {
    const n = parseAhUidNumber(uid);
    if (n > ahUidCounter) ahUidCounter = n;
  }
  let candidate = '';
  do {
    ahUidCounter += 1;
    candidate = formatSequentialAhUid(ahUidCounter);
  } while (used.has(candidate.toUpperCase()));
  return candidate;
}

function backfillMissingAhUids(): void {
  const used = collectUsedAhUids();
  for (const uid of used) {
    const n = parseAhUidNumber(uid);
    if (n > ahUidCounter) ahUidCounter = n;
  }
  const missing = Array.from(traderAccounts.values())
    .filter((a) => !a.ahUid)
    .sort((a, b) => Date.parse(a.createdAt || '0') - Date.parse(b.createdAt || '0'));
  for (const acc of missing) {
    acc.ahUid = allocateUniqueAhUid();
  }
  for (const acc of traderAccounts.values()) {
    const member = vipMembers.get(acc.traderId);
    if (member && acc.ahUid && member.ahUid !== acc.ahUid) {
      member.ahUid = acc.ahUid;
    }
  }
}

function readPersistedStoreObject(): Record<string, any> | null {
  for (const candidate of [STORE_PATH, STORE_BAK_PATH]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const text = fs.readFileSync(candidate, 'utf8');
      if (!text || !text.trim()) continue;
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, any>;
      }
    } catch {
      // Try next backup file
    }
  }
  return null;
}

function loadPersistedStore(): void {
  try {
    const rawObj = readPersistedStoreObject();
    if (!rawObj) return;
    const raw = rawObj as {
      signalCounter?: number;
      ahUidCounter?: number;
      tradeSignals?: TradeSignal[];
      journalEntries?: JournalEntry[];
      priceAlerts?: PriceAlert[];
      chartLayouts?: ChartLayout[];
      chartTemplates?: ChartTemplate[];
      vipMessages?: VipMessage[];
      vipMembers?: Array<[string, VipMember]>;
      traderAccounts?: Array<[string, TraderAccountRecord]>;
      userProfiles?: Array<[string, StoredUserProfileMeta]>;
      userWorkspaces?: Array<[string, UserWorkspacePreferences]>;
      tradersPosts?: TradersPost[];
      tradersMedia?: TradersMediaRecord[];
      traderFollows?: TraderFollowEdge[];
      tradersPostViewLog?: Array<[string, number]>;
      userNotifications?: UserNotificationRecord[];
      officialAdminProfile?: OfficialAdminProfile;
      rememberTokens?: Array<[string, RememberTokenRecord]>;
      auditLogs?: AuditLogEntry[];
      customAiProviders?: CustomAiProviderRecord[];
      activeCustomProviderId?: string | null;
      userCustomStrategy?: UserCustomStrategy | null;
      backtestHistory?: BacktestResult[];
      paperAccountState?: PaperAccountState | null;
      sentimentHistory?: Array<[string, SentimentHistoryPoint[]]>;
      sentimentAlerts?: SentimentAlertRule[];
      lastAuditSnapshot?: SelfAuditReport | null;
      adminSettings?: Partial<
        Pick<
          AdminSettings,
          | 'aiModel'
          | 'aiThinkingLevel'
          | 'aiSystemNotes'
          | 'autoVipOnJoin'
          | 'ictAnalystEnabled'
          | 'ictDefaultRiskPct'
          | 'ictRequireKillzone'
          | 'ictSystemAddendum'
        >
      >;
    };
    if (typeof raw.signalCounter === 'number' && raw.signalCounter >= 1000) {
      signalCounter = raw.signalCounter;
    }
    if (typeof raw.ahUidCounter === 'number' && raw.ahUidCounter >= 0) {
      ahUidCounter = raw.ahUidCounter;
    }
    if (Array.isArray(raw.tradeSignals)) tradeSignals.push(...raw.tradeSignals.filter((s) => s && s.id));
    if (Array.isArray(raw.journalEntries)) journalEntries.push(...raw.journalEntries);
    if (Array.isArray(raw.priceAlerts)) priceAlerts.push(...raw.priceAlerts);
    if (Array.isArray(raw.chartLayouts)) chartLayouts.push(...raw.chartLayouts);
    if (Array.isArray(raw.chartTemplates)) chartTemplates.push(...raw.chartTemplates);
    if (Array.isArray(raw.vipMessages)) vipMessages.push(...raw.vipMessages);
    if (Array.isArray(raw.tradersPosts)) {
      tradersPosts.push(...raw.tradersPosts.filter((p) => p && p.id));
    }
    if (Array.isArray(raw.tradersMedia)) {
      tradersMedia.push(...raw.tradersMedia.filter((m) => m && m.id));
    }
    if (Array.isArray(raw.traderFollows)) {
      const seen = new Set<string>();
      for (const f of raw.traderFollows) {
        if (!f || !f.followerId || !f.followingId || f.followerId === f.followingId) continue;
        const key = `${f.followerId}->${f.followingId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        traderFollows.push(f);
      }
    }
    if (Array.isArray(raw.tradersPostViewLog)) {
      const cutoff = Date.now() - 30 * 86_400_000;
      for (const [k, ts] of raw.tradersPostViewLog) {
        if (typeof k === 'string' && typeof ts === 'number' && Number.isFinite(ts) && ts > cutoff) {
          tradersPostViewLog.set(k, ts);
        }
      }
    }
    if (Array.isArray(raw.userNotifications)) {
      userNotifications.push(...raw.userNotifications.filter((n) => n && n.id).slice(0, 4000));
    }
    if (raw.officialAdminProfile && typeof raw.officialAdminProfile.displayName === 'string') {
      officialAdminProfile = {
        ...officialAdminProfile,
        ...raw.officialAdminProfile,
      };
    }
    if (Array.isArray(raw.userProfiles)) {
      for (const [k, v] of raw.userProfiles) {
        if (k && v) userProfiles.set(k, v);
      }
    }
    if (Array.isArray(raw.userWorkspaces)) {
      for (const [k, v] of raw.userWorkspaces) {
        if (k && v && v.traderId) userWorkspaces.set(k, v);
      }
    }
    if (Array.isArray(raw.auditLogs)) auditLogs.push(...raw.auditLogs.slice(0, 500));
    if (Array.isArray(raw.customAiProviders)) {
      const seenIds = new Set<string>();
      for (const p of raw.customAiProviders) {
        if (!isPersistableCustomProvider(p) || seenIds.has(p.id)) continue;
        seenIds.add(p.id);
        customAiProviders.push(normalizeLoadedProvider(p));
      }
    }
    if (typeof raw.activeCustomProviderId === 'string' || raw.activeCustomProviderId === null) {
      activeCustomProviderId = raw.activeCustomProviderId;
    }
    if (typeof (raw as { fallbackCustomProviderId?: string | null }).fallbackCustomProviderId === 'string' || (raw as { fallbackCustomProviderId?: string | null }).fallbackCustomProviderId === null) {
      fallbackCustomProviderId = (raw as { fallbackCustomProviderId?: string | null }).fallbackCustomProviderId ?? null;
    }
    if (typeof (raw as { builtinGeminiEnabled?: boolean }).builtinGeminiEnabled === 'boolean') {
      builtinGeminiEnabled = (raw as { builtinGeminiEnabled?: boolean }).builtinGeminiEnabled!;
    }
    if (Array.isArray((raw as { builtinGeminiSavedModels?: DiscoveredAiModel[] }).builtinGeminiSavedModels)) {
      builtinGeminiSavedModels = dedupeSavedModelsList(
        (raw as { builtinGeminiSavedModels?: DiscoveredAiModel[] }).builtinGeminiSavedModels
      );
    }
    const rawPrio = (raw as { providerPriority?: Partial<ProviderPriorityConfig> }).providerPriority;
    if (rawPrio && typeof rawPrio === 'object') {
      providerPriority = {
        localFirst: typeof rawPrio.localFirst === 'boolean' ? rawPrio.localFirst : providerPriority.localFirst,
        orderedProviderIds: Array.isArray(rawPrio.orderedProviderIds)
          ? rawPrio.orderedProviderIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          : providerPriority.orderedProviderIds,
        autoFallbackOnQuota:
          typeof rawPrio.autoFallbackOnQuota === 'boolean'
            ? rawPrio.autoFallbackOnQuota
            : providerPriority.autoFallbackOnQuota,
        quotaRecoveryCooldownSec:
          typeof rawPrio.quotaRecoveryCooldownSec === 'number' && Number.isFinite(rawPrio.quotaRecoveryCooldownSec)
            ? Math.max(30, Math.min(86400, Math.round(rawPrio.quotaRecoveryCooldownSec)))
            : providerPriority.quotaRecoveryCooldownSec,
        ollamaExecutionMode:
          rawPrio.ollamaExecutionMode === 'local_pc' || rawPrio.ollamaExecutionMode === 'cloud'
            ? rawPrio.ollamaExecutionMode
            : 'auto',
      };
    }
    if (typeof (raw as { aiConfigVersion?: number }).aiConfigVersion === 'number' && Number.isFinite((raw as { aiConfigVersion?: number }).aiConfigVersion)) {
      aiConfigVersion = Math.max(1, Math.floor((raw as { aiConfigVersion?: number }).aiConfigVersion!));
    }
    if (raw.userCustomStrategy && typeof raw.userCustomStrategy.rules === 'string' && raw.userCustomStrategy.rules.trim()) {
      userCustomStrategy = raw.userCustomStrategy;
    }
    if (Array.isArray(raw.backtestHistory)) {
      backtestHistory.push(...raw.backtestHistory.slice(0, 25));
    }
    if (raw.paperAccountState && typeof raw.paperAccountState.availableBalanceUsd === 'number') {
      persistedPaperAccountState = raw.paperAccountState;
    }
    if (typeof (raw as { legacyPaperMigratedToUserId?: string }).legacyPaperMigratedToUserId === 'string') {
      legacyPaperMigratedToUserId = (raw as { legacyPaperMigratedToUserId?: string }).legacyPaperMigratedToUserId || null;
    }
    if (Array.isArray((raw as { paperStatesByUser?: Array<[string, PaperAccountState]> }).paperStatesByUser)) {
      for (const [k, v] of (raw as { paperStatesByUser: Array<[string, PaperAccountState]> }).paperStatesByUser) {
        if (k && v && typeof v.availableBalanceUsd === 'number') {
          persistedPaperStatesByUser.set(k, v);
        }
      }
    }
    if (Array.isArray(raw.vipMembers)) {
      for (const [k, v] of raw.vipMembers) {
        if (k && v) vipMembers.set(k, v);
      }
    }
    if (Array.isArray(raw.traderAccounts)) {
      for (const [k, v] of raw.traderAccounts) {
        if (k && v && v.traderId) traderAccounts.set(k, v);
      }
    }
    if (Array.isArray(raw.rememberTokens)) {
      const nowMs = Date.now();
      for (const [k, v] of raw.rememberTokens) {
        if (k && v && v.tokenHash && v.traderId) {
          const expMs = Date.parse(v.expiresAt);
          if (Number.isFinite(expMs) && expMs > nowMs) {
            rememberTokens.set(k, v);
          }
        }
      }
    }
    if (Array.isArray(raw.sentimentHistory)) {
      for (const [k, list] of raw.sentimentHistory) {
        if (k && Array.isArray(list)) {
          sentimentHistoryStore.set(k, list.slice(-500));
        }
      }
    }
    if (Array.isArray(raw.sentimentAlerts)) {
      sentimentAlerts.push(...raw.sentimentAlerts.filter((a) => a && a.id && a.symbol).slice(0, 100));
    }
    if (raw.lastAuditSnapshot && typeof raw.lastAuditSnapshot.generatedAt === 'string') {
      lastAuditSnapshot = raw.lastAuditSnapshot;
    }
    let migratedDefaultModel = false;
    if (raw.adminSettings) {
      if (raw.adminSettings.aiModel) {
        const cleanLoaded = stripModelsPrefix(raw.adminSettings.aiModel);
        if (!cleanLoaded || cleanLoaded.toLowerCase() === 'gemini-3.5-flash-lite' || isDeprecatedGeminiModel(cleanLoaded)) {
          adminSettings.aiModel = 'gemini-4-hydrogen';
          adminSettings.aiThinkingLevel = 'MEDIUM';
          migratedDefaultModel = true;
        } else {
          adminSettings.aiModel = cleanLoaded;
        }
      }
      if (
        !migratedDefaultModel &&
        raw.adminSettings.aiThinkingLevel &&
        ['LOW', 'MEDIUM', 'HIGH'].includes(raw.adminSettings.aiThinkingLevel)
      ) {
        adminSettings.aiThinkingLevel = raw.adminSettings.aiThinkingLevel;
      }
      if (typeof raw.adminSettings.aiSystemNotes === 'string') {
        adminSettings.aiSystemNotes = raw.adminSettings.aiSystemNotes;
      }
      if (typeof raw.adminSettings.autoVipOnJoin === 'boolean') {
        adminSettings.autoVipOnJoin = raw.adminSettings.autoVipOnJoin;
      }
      if (typeof raw.adminSettings.ictAnalystEnabled === 'boolean') {
        adminSettings.ictAnalystEnabled = raw.adminSettings.ictAnalystEnabled;
      }
      if (typeof raw.adminSettings.ictDefaultRiskPct === 'string') {
        adminSettings.ictDefaultRiskPct = raw.adminSettings.ictDefaultRiskPct.slice(0, 32);
      }
      if (typeof raw.adminSettings.ictRequireKillzone === 'boolean') {
        adminSettings.ictRequireKillzone = raw.adminSettings.ictRequireKillzone;
      }
      if (typeof raw.adminSettings.ictSystemAddendum === 'string') {
        adminSettings.ictSystemAddendum = raw.adminSettings.ictSystemAddendum.slice(0, 1200);
      }
    }
    backfillMissingAhUids();
    if (migratedDefaultModel) {
      schedulePersist();
    }
  } catch {
    // Start cleanly if persisted store is unreadable
  }
}

function buildStorePayloadJson(): string {
  const nowMs = Date.now();
  for (const [hash, rec] of rememberTokens.entries()) {
    const expMs = Date.parse(rec.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      rememberTokens.delete(hash);
    }
  }
  return JSON.stringify({
    signalCounter,
    ahUidCounter,
    tradeSignals: tradeSignals.slice(0, 250),
    journalEntries: journalEntries.slice(0, 500),
    priceAlerts: priceAlerts.slice(0, 200),
    chartLayouts: chartLayouts.slice(0, 100),
    chartTemplates: chartTemplates.slice(0, 50),
    vipMessages: vipMessages.slice(-300),
    vipMembers: Array.from(vipMembers.entries()),
    traderAccounts: Array.from(traderAccounts.entries()).slice(0, 1000),
    userProfiles: Array.from(userProfiles.entries()).slice(0, 1000),
    userWorkspaces: Array.from(userWorkspaces.entries()).slice(0, 1000),
    tradersPosts: tradersPosts.slice(0, 500),
    tradersMedia: tradersMedia.slice(0, 800),
    traderFollows: traderFollows.slice(0, 5000),
    tradersPostViewLog: Array.from(tradersPostViewLog.entries()).slice(-10000),
    userNotifications: userNotifications.slice(0, 4000),
    officialAdminProfile,
    rememberTokens: Array.from(rememberTokens.entries()).slice(-500),
    auditLogs: auditLogs.slice(0, 500),
    customAiProviders: customAiProviders.slice(0, 25),
    activeCustomProviderId,
    fallbackCustomProviderId,
    builtinGeminiEnabled,
    builtinGeminiSavedModels,
    providerPriority,
    aiConfigVersion,
    userCustomStrategy,
    backtestHistory: backtestHistory.slice(0, 25),
    paperAccountState: persistedPaperAccountState,
    legacyPaperMigratedToUserId,
    paperStatesByUser: Array.from(persistedPaperStatesByUser.entries()).slice(0, 1000),
    sentimentHistory: Array.from(sentimentHistoryStore.entries()).slice(0, 80).map(([k, list]) => [k, list.slice(-500)]),
    sentimentAlerts: sentimentAlerts.slice(0, 100),
    lastAuditSnapshot,
    adminSettings: {
      aiModel: adminSettings.aiModel,
      aiThinkingLevel: adminSettings.aiThinkingLevel,
      aiSystemNotes: adminSettings.aiSystemNotes,
      autoVipOnJoin: adminSettings.autoVipOnJoin,
      ictAnalystEnabled: adminSettings.ictAnalystEnabled,
      ictDefaultRiskPct: adminSettings.ictDefaultRiskPct,
      ictRequireKillzone: adminSettings.ictRequireKillzone,
      ictSystemAddendum: adminSettings.ictSystemAddendum,
    },
  });
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistWriting = false;
let persistDirty = false;

async function writeStoreAtomically(): Promise<void> {
  if (persistWriting) {
    persistDirty = true;
    return;
  }
  persistWriting = true;
  try {
    do {
      persistDirty = false;
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
      const tmpPath = `${STORE_PATH}.tmp`;
      await fs.promises.writeFile(tmpPath, buildStorePayloadJson(), 'utf8');
      if (fs.existsSync(STORE_PATH)) {
        try {
          await fs.promises.copyFile(STORE_PATH, STORE_BAK_PATH);
        } catch {
          // Non-fatal backup copy failure
        }
      }
      await fs.promises.rename(tmpPath, STORE_PATH);
    } while (persistDirty);
  } catch {
    // Non-fatal persistence error
  } finally {
    persistWriting = false;
  }
}

export function flushStoreSync(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, buildStorePayloadJson(), 'utf8');
    if (fs.existsSync(STORE_PATH)) {
      try {
        fs.copyFileSync(STORE_PATH, STORE_BAK_PATH);
      } catch {
        // Non-fatal backup copy failure
      }
    }
    fs.renameSync(tmpPath, STORE_PATH);
  } catch {
    // Non-fatal persistence error on shutdown
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void writeStoreAtomically();
  }, 400);
}

loadPersistedStore();

export function computeCustomProviderHealthStatus(p: CustomAiProviderRecord): GranularProviderHealthStatus {
  const cat = String(p.lastErrorCategory || '').toUpperCase();
  if (p.status === 'CONNECTED' && p.verified) return 'HEALTHY';
  if (cat === 'QUOTA_EXCEEDED' || cat === 'RATE_LIMITED') return 'QUOTA_EXCEEDED';
  if (cat === 'INVALID_API_KEY' || cat === 'PERMISSION_DENIED') return 'AUTHENTICATION_FAILED';
  if (cat === 'MODEL_UNAVAILABLE') return 'MODEL_UNAVAILABLE';
  if (cat === 'NETWORK_ERROR' || cat === 'TIMEOUT') return 'NETWORK_ERROR';
  if (p.status === 'ERROR' || cat === 'PROVIDER_UNAVAILABLE' || cat === 'SERVER_ERROR' || cat === 'EMPTY_RESPONSE' || cat === 'INVALID_RESPONSE') {
    return 'UNAVAILABLE';
  }
  return p.verified ? 'HEALTHY' : 'UNVERIFIED';
}

function toCustomProviderSummary(p: CustomAiProviderRecord): CustomAiProviderSummary {
  const isOllama = isOllamaProviderLike(p);
  const hasCred = isOllama ? Boolean(p.baseUrl && p.baseUrl.trim()) : Boolean(p.apiKey && p.apiKey.trim());
  const isEnabled = p.enabled !== false;
  const prioIdx = providerPriority.orderedProviderIds.indexOf(p.id);
  const priorityOrder = prioIdx >= 0 ? prioIdx + 1 : typeof p.priorityOrder === 'number' ? p.priorityOrder : 100;
  return {
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    providerType: p.providerType,
    baseUrl: p.baseUrl,
    modelId: p.modelId,
    keyMasked: isOllama ? (p.apiKey ? maskSecretKey(p.apiKey) : 'Not Required') : maskSecretKey(p.apiKey),
    active: activeCustomProviderId === p.id,
    enabled: isEnabled,
    configured: hasCred,
    priorityOrder,
    healthStatus: computeCustomProviderHealthStatus(p),
    isFallback: fallbackCustomProviderId === p.id,
    status: p.status || (p.verified ? 'CONNECTED' : 'UNVERIFIED'),
    verified: Boolean(p.verified),
    lastTestedAt: p.lastTestedAt ?? null,
    lastSuccessAt: p.lastSuccessAt ?? null,
    lastFailureAt: p.lastFailureAt ?? null,
    lastHttpStatus: p.lastHttpStatus ?? null,
    lastErrorCategory: p.lastErrorCategory ?? null,
    lastErrorMessage: p.lastErrorMessage ?? null,
    lastLatencyMs: p.lastLatencyMs ?? null,
    usage: p.usage || { requests: 0, successes: 0, failures: 0 },
    circuitState: getEngineCircuitState(p.id),
    availableModels: p.availableModels ? p.availableModels.slice(0, 500) : undefined,
    savedModels: dedupeSavedModelsList(p.savedModels, p.modelId),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt || p.createdAt,
  };
}

export function getAiConfigVersion(): number {
  return aiConfigVersion;
}

export function bumpAiConfigVersion(): number {
  aiConfigVersion += 1;
  schedulePersist();
  return aiConfigVersion;
}

export function listCustomAiProviderSummaries(): CustomAiProviderSummary[] {
  return customAiProviders.map(toCustomProviderSummary);
}

export function listEnabledCustomAiProviders(): CustomAiProviderRecord[] {
  return customAiProviders.filter((p) => p.enabled !== false && isPersistableCustomProvider(p));
}

export function isBuiltinGeminiEnabled(): boolean {
  return builtinGeminiEnabled;
}

export function setBuiltinGeminiEnabled(enabled: boolean): boolean {
  builtinGeminiEnabled = Boolean(enabled);
  aiConfigVersion += 1;
  schedulePersist();
  return builtinGeminiEnabled;
}

export function listBuiltinGeminiSavedModels(): DiscoveredAiModel[] {
  return dedupeSavedModelsList(builtinGeminiSavedModels, adminSettings.aiModel);
}

export function addBuiltinGeminiSavedModel(model: DiscoveredAiModel | string): DiscoveredAiModel[] {
  const norm = normalizeSavedModelEntry(model);
  if (norm) {
    const existing = dedupeSavedModelsList(builtinGeminiSavedModels, adminSettings.aiModel);
    const dedup = new Map<string, DiscoveredAiModel>(existing.map((m) => [m.id, m]));
    dedup.set(norm.id, norm);
    builtinGeminiSavedModels = Array.from(dedup.values());
    aiConfigVersion += 1;
    schedulePersist();
  }
  return listBuiltinGeminiSavedModels();
}

export function removeBuiltinGeminiSavedModel(modelId: string): { ok: boolean; savedModels: DiscoveredAiModel[]; error?: string } {
  const cleanId = stripModelsPrefix(modelId).trim();
  if (!cleanId) {
    return { ok: false, savedModels: listBuiltinGeminiSavedModels(), error: 'Model ID is required.' };
  }
  const current = dedupeSavedModelsList(builtinGeminiSavedModels, adminSettings.aiModel);
  const next = current.filter((m) => m.id !== cleanId);
  if (next.length === 0) {
    return { ok: false, savedModels: current, error: 'Cannot remove the last saved Built-in Gemini model.' };
  }
  builtinGeminiSavedModels = next;
  if (stripModelsPrefix(adminSettings.aiModel || '').trim() === cleanId) {
    adminSettings.aiModel = next[0].id;
  }
  aiConfigVersion += 1;
  schedulePersist();
  return { ok: true, savedModels: next };
}

export function getProviderSavedModels(providerId: string): DiscoveredAiModel[] {
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return [];
  return dedupeSavedModelsList(found.savedModels, found.modelId);
}

export function addSavedModelToProvider(
  providerId: string,
  model: DiscoveredAiModel | string
): CustomAiProviderSummary | null {
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return null;
  const norm = normalizeSavedModelEntry(model);
  if (!norm) return toCustomProviderSummary(found);
  const existing = dedupeSavedModelsList(found.savedModels, found.modelId);
  const dedup = new Map<string, DiscoveredAiModel>(existing.map((m) => [m.id, m]));
  dedup.set(norm.id, norm);
  found.savedModels = Array.from(dedup.values());
  if (!found.modelId) found.modelId = norm.id;
  found.updatedAt = new Date().toISOString();
  aiConfigVersion += 1;
  schedulePersist();
  return toCustomProviderSummary(found);
}

export function removeSavedModelFromProvider(
  providerId: string,
  modelId: string
): { ok: boolean; provider?: CustomAiProviderSummary; error?: string } {
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return { ok: false, error: 'Provider not found.' };
  const cleanId = stripModelsPrefix(modelId).trim();
  if (!cleanId) return { ok: false, provider: toCustomProviderSummary(found), error: 'Model ID is required.' };
  const current = dedupeSavedModelsList(found.savedModels, found.modelId);
  const next = current.filter((m) => m.id !== cleanId);
  found.savedModels = next;
  if (stripModelsPrefix(found.modelId || '').trim() === cleanId) {
    found.modelId = next[0]?.id || '';
  }
  found.updatedAt = new Date().toISOString();
  aiConfigVersion += 1;
  schedulePersist();
  return { ok: true, provider: toCustomProviderSummary(found) };
}

export function getProviderPriorityConfig(): ProviderPriorityConfig {
  return {
    localFirst: providerPriority.localFirst,
    orderedProviderIds: [...providerPriority.orderedProviderIds],
    autoFallbackOnQuota: providerPriority.autoFallbackOnQuota,
    quotaRecoveryCooldownSec: providerPriority.quotaRecoveryCooldownSec,
    ollamaExecutionMode: providerPriority.ollamaExecutionMode || 'auto',
  };
}

export function updateProviderPriorityConfig(patch: Partial<ProviderPriorityConfig>): ProviderPriorityConfig {
  const seen = new Set<string>();
  const nextOrder = Array.isArray(patch.orderedProviderIds)
    ? patch.orderedProviderIds
        .map((id) => String(id || '').trim())
        .filter((id) => {
          if (!id || seen.has(id)) return false;
          seen.add(id);
          return true;
        })
    : providerPriority.orderedProviderIds;

  providerPriority = {
    localFirst: typeof patch.localFirst === 'boolean' ? patch.localFirst : providerPriority.localFirst,
    orderedProviderIds: nextOrder,
    autoFallbackOnQuota:
      typeof patch.autoFallbackOnQuota === 'boolean'
        ? patch.autoFallbackOnQuota
        : providerPriority.autoFallbackOnQuota,
    quotaRecoveryCooldownSec:
      typeof patch.quotaRecoveryCooldownSec === 'number' && Number.isFinite(patch.quotaRecoveryCooldownSec)
        ? Math.max(30, Math.min(86400, Math.round(patch.quotaRecoveryCooldownSec)))
        : providerPriority.quotaRecoveryCooldownSec,
    ollamaExecutionMode:
      patch.ollamaExecutionMode === 'local_pc' || patch.ollamaExecutionMode === 'cloud' || patch.ollamaExecutionMode === 'auto'
        ? patch.ollamaExecutionMode
        : providerPriority.ollamaExecutionMode || 'auto',
  };
  nextOrder.forEach((pid, idx) => {
    const rec = customAiProviders.find((p) => p.id === pid);
    if (rec) rec.priorityOrder = idx + 1;
  });
  aiConfigVersion += 1;
  schedulePersist();
  return getProviderPriorityConfig();
}

export function getActiveCustomAiProvider(): CustomAiProviderRecord | null {
  if (!activeCustomProviderId) return null;
  const found = customAiProviders.find((p) => p.id === activeCustomProviderId) || null;
  if (!found || found.enabled === false) return null;
  return found;
}

export function getFallbackCustomAiProvider(): CustomAiProviderRecord | null {
  if (!fallbackCustomProviderId) return null;
  if (fallbackCustomProviderId === activeCustomProviderId) return null;
  const found = customAiProviders.find((p) => p.id === fallbackCustomProviderId) || null;
  if (!found || found.enabled === false) return null;
  return found;
}

export function getCustomAiProviderById(providerId: string): CustomAiProviderRecord | null {
  return customAiProviders.find((p) => p.id === providerId) || null;
}

export function addCustomAiProvider(input: {
  id?: string;
  name: string;
  protocol: 'openai' | 'anthropic' | 'gemini';
  providerType?: AiProviderType;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  activate?: boolean;
  enabled?: boolean;
  priorityOrder?: number;
}): CustomAiProviderSummary {
  const nowIso = new Date().toISOString();
  const targetId = input.id ? input.id.trim() : crypto.randomUUID();
  const existing = customAiProviders.find((p) => p.id === targetId);
  if (existing) {
    // Prevent duplicate provider records with the same ID — update in-place without disturbing others
    const updated = updateCustomAiProvider(targetId, {
      name: input.name,
      protocol: input.protocol,
      providerType: input.providerType,
      baseUrl: input.baseUrl,
      modelId: input.modelId,
      ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      ...(typeof input.enabled === 'boolean' ? { enabled: input.enabled } : {}),
      ...(typeof input.priorityOrder === 'number' ? { priorityOrder: input.priorityOrder } : {}),
    });
    if (input.activate === true) {
      setActiveCustomAiProvider(targetId);
    }
    return updated!;
  }

  const created: CustomAiProviderRecord = {
    id: targetId,
    name: input.name.trim().slice(0, 60),
    protocol: input.protocol,
    providerType: input.providerType,
    baseUrl: input.baseUrl.trim().slice(0, 240),
    modelId: stripModelsPrefix(input.modelId).slice(0, 120),
    apiKey: input.apiKey.trim(),
    enabled: input.enabled !== false,
    priorityOrder: typeof input.priorityOrder === 'number' ? input.priorityOrder : customAiProviders.length + 1,
    status: 'UNVERIFIED',
    verified: false,
    usage: { requests: 0, successes: 0, failures: 0 },
    savedModels: dedupeSavedModelsList([], stripModelsPrefix(input.modelId).slice(0, 120)),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  customAiProviders.unshift(created);
  if (!providerPriority.orderedProviderIds.includes(created.id)) {
    providerPriority.orderedProviderIds.push(created.id);
  }
  if (input.activate === true) {
    created.enabled = true;
    activeCustomProviderId = created.id;
    aiConfigVersion += 1;
  }
  schedulePersist();
  return toCustomProviderSummary(created);
}

export function updateCustomAiProvider(
  providerId: string,
  patch: Partial<{
    name: string;
    protocol: 'openai' | 'anthropic' | 'gemini';
    providerType: AiProviderType;
    baseUrl: string;
    modelId: string;
    apiKey: string;
    enabled: boolean;
    priorityOrder: number;
    availableModels: DiscoveredAiModel[];
  }>
): CustomAiProviderSummary | null {
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return null;
  let needsReverify = false;
  if (typeof patch.name === 'string' && patch.name.trim()) {
    // Strictly preserve the administrator's custom display name
    found.name = patch.name.trim().slice(0, 60);
  }
  if (patch.protocol && ['openai', 'anthropic', 'gemini'].includes(patch.protocol)) {
    if (found.protocol !== patch.protocol) needsReverify = true;
    found.protocol = patch.protocol;
  }
  if (patch.providerType) {
    if (found.providerType !== patch.providerType) needsReverify = true;
    found.providerType = patch.providerType;
  }
  if (typeof patch.baseUrl === 'string') {
    const clean = patch.baseUrl.trim().slice(0, 240);
    if (found.baseUrl !== clean) needsReverify = true;
    found.baseUrl = clean;
  }
  if (typeof patch.modelId === 'string') {
    const clean = stripModelsPrefix(patch.modelId).slice(0, 120);
    if (clean && found.modelId !== clean) needsReverify = true;
    if (clean || isOllamaProviderLike(found)) {
      found.modelId = clean;
      if (clean) {
        const existingSaved = dedupeSavedModelsList(found.savedModels);
        const dedupSaved = new Map<string, DiscoveredAiModel>(existingSaved.map((m) => [m.id, m]));
        if (!dedupSaved.has(clean)) {
          dedupSaved.set(clean, {
            id: clean,
            displayName: clean,
            supportedMethods: ['generateContent'],
            supportsGeneration: true,
            multimodal: false,
            reasoning: false,
          });
        }
        found.savedModels = Array.from(dedupSaved.values());
      }
    }
  }
  if (typeof patch.apiKey === 'string') {
    if (isOllamaProviderLike(found) && patch.apiKey === '') {
      found.apiKey = '';
    } else if (patch.apiKey.trim()) {
      found.apiKey = patch.apiKey.trim();
      needsReverify = true;
    }
  }
  if (typeof patch.enabled === 'boolean') {
    found.enabled = patch.enabled;
  }
  if (typeof patch.priorityOrder === 'number' && Number.isFinite(patch.priorityOrder)) {
    found.priorityOrder = patch.priorityOrder;
  }
  if (Array.isArray(patch.availableModels)) {
    // Cache discovered models strictly on this provider WITHOUT modifying admin-savedModels
    const dedup = new Map<string, DiscoveredAiModel>();
    for (const m of patch.availableModels.slice(0, 500)) {
      if (m && m.id) dedup.set(m.id, m);
    }
    found.availableModels = Array.from(dedup.values());
  }
  if (needsReverify) {
    found.verified = false;
    found.status = 'UNVERIFIED';
    found.lastErrorMessage = null;
    found.lastErrorCategory = null;
  }
  found.updatedAt = new Date().toISOString();
  aiConfigVersion += 1;
  schedulePersist();
  return toCustomProviderSummary(found);
}

export function setCustomAiProviderEnabled(providerId: string, enabled: boolean): CustomAiProviderSummary | null {
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return null;
  found.enabled = Boolean(enabled);
  found.updatedAt = new Date().toISOString();
  aiConfigVersion += 1;
  schedulePersist();
  return toCustomProviderSummary(found);
}

export function recordCustomAiProviderTelemetry(
  providerId: string,
  event: {
    kind: 'TEST' | 'GENERATE' | 'DISCOVER';
    ok: boolean;
    httpStatus?: number | null;
    latencyMs?: number | null;
    errorCategory?: AiErrorCategory | null;
    errorMessage?: string | null;
    availableModels?: DiscoveredAiModel[];
  }
): CustomAiProviderSummary | null {
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return null;
  const nowIso = new Date().toISOString();
  if (!found.usage) {
    found.usage = { requests: 0, successes: 0, failures: 0 };
  }
  if (event.kind === 'GENERATE') {
    found.usage.requests += 1;
    if (event.ok) found.usage.successes += 1;
    else found.usage.failures += 1;
  }
  if (event.kind === 'TEST' || event.kind === 'GENERATE') {
    found.lastTestedAt = nowIso;
    found.lastHttpStatus = event.httpStatus ?? null;
    found.lastLatencyMs = typeof event.latencyMs === 'number' ? event.latencyMs : found.lastLatencyMs ?? null;
    if (event.ok) {
      found.verified = true;
      found.status = 'CONNECTED';
      found.lastSuccessAt = nowIso;
      found.lastErrorCategory = null;
      found.lastErrorMessage = null;
    } else {
      found.status = 'ERROR';
      if (event.errorCategory === 'INVALID_API_KEY' || event.errorCategory === 'MODEL_UNAVAILABLE' || event.errorCategory === 'PERMISSION_DENIED') {
        found.verified = false;
      }
      found.lastFailureAt = nowIso;
      found.lastErrorCategory = event.errorCategory ?? 'PROVIDER_UNAVAILABLE';
      found.lastErrorMessage = event.errorMessage ? String(event.errorMessage).slice(0, 260) : null;
    }
  }
  if (Array.isArray(event.availableModels)) {
    // Cache discovered models strictly without auto-saving them to savedModels
    const dedup = new Map<string, DiscoveredAiModel>();
    for (const m of event.availableModels.slice(0, 500)) {
      if (m && m.id) dedup.set(m.id, m);
    }
    found.availableModels = Array.from(dedup.values());
  }
  found.updatedAt = nowIso;
  schedulePersist();
  return toCustomProviderSummary(found);
}

export function setActiveCustomAiProvider(providerId: string | null): boolean {
  if (providerId === null || providerId === 'builtin-gemini') {
    builtinGeminiEnabled = true;
    activeCustomProviderId = null;
    aiConfigVersion += 1;
    schedulePersist();
    return true;
  }
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return false;
  // Simultaneous multi-provider architecture: activating as Global Primary keeps ALL other providers enabled!
  found.enabled = true;
  activeCustomProviderId = found.id;
  if (fallbackCustomProviderId === found.id) {
    fallbackCustomProviderId = null;
  }
  aiConfigVersion += 1;
  schedulePersist();
  return true;
}

export function setFallbackCustomAiProvider(providerId: string | null): boolean {
  if (providerId === null || providerId === '') {
    fallbackCustomProviderId = null;
    aiConfigVersion += 1;
    schedulePersist();
    return true;
  }
  const found = customAiProviders.find((p) => p.id === providerId);
  if (!found) return false;
  found.enabled = true;
  fallbackCustomProviderId = found.id;
  aiConfigVersion += 1;
  schedulePersist();
  return true;
}

export function deleteCustomAiProvider(providerId: string): boolean {
  const idx = customAiProviders.findIndex((p) => p.id === providerId);
  if (idx === -1) return false;
  customAiProviders.splice(idx, 1);
  providerPriority.orderedProviderIds = providerPriority.orderedProviderIds.filter((id) => id !== providerId);
  if (activeCustomProviderId === providerId) {
    activeCustomProviderId = null;
  }
  if (fallbackCustomProviderId === providerId) {
    fallbackCustomProviderId = null;
  }
  aiConfigVersion += 1;
  schedulePersist();
  return true;
}

export function getUserCustomStrategy(): UserCustomStrategy | null {
  return userCustomStrategy ? { ...userCustomStrategy } : null;
}

export function saveUserCustomStrategy(input: {
  name?: string;
  rules: string;
  appliedToChart?: boolean;
}): UserCustomStrategy {
  const cleanRules = input.rules.trim().slice(0, 2000);
  const cleanName = (input.name || 'My Custom Strategy').trim().slice(0, 80) || 'My Custom Strategy';
  const next: UserCustomStrategy = {
    id: crypto.randomUUID(),
    name: cleanName,
    rules: cleanRules,
    appliedToChart: input.appliedToChart !== false,
    updatedAt: new Date().toISOString(),
  };
  userCustomStrategy = next;
  schedulePersist();
  return { ...next };
}

export function deleteUserCustomStrategy(): boolean {
  const had = Boolean(userCustomStrategy);
  userCustomStrategy = null;
  schedulePersist();
  return had;
}

export function getAdminSettings(): AdminSettings {
  const exness = getExnessIntegrationStatus();
  adminSettings.pinConfiguredAt = getPinConfiguredAt();
  adminSettings.exnessConfigured = exness.configured;
  adminSettings.exnessStatusMessage = exness.message;
  return {
    ...adminSettings,
    activeCustomProviderId,
    fallbackCustomProviderId,
    builtinGeminiEnabled,
    providerPriority: getProviderPriorityConfig(),
    aiConfigVersion,
    customProviders: listCustomAiProviderSummaries(),
  };
}

export function updateAdminSettings(
  patch: Partial<
    Pick<
      AdminSettings,
      | 'aiModel'
      | 'aiThinkingLevel'
      | 'aiSystemNotes'
      | 'autoVipOnJoin'
      | 'confluenceThreshold'
      | 'ictAnalystEnabled'
      | 'ictDefaultRiskPct'
      | 'ictRequireKillzone'
      | 'ictSystemAddendum'
    >
  >
): AdminSettings {
  if (patch.aiModel !== undefined) {
    if (typeof patch.aiModel !== 'string' || !patch.aiModel.trim()) {
      throw new Error('Model ID cannot be empty.');
    }
    const cleanRaw = stripModelsPrefix(patch.aiModel);
    if (isDeprecatedGeminiModel(cleanRaw)) {
      throw new Error(`Deprecated model "${cleanRaw}" is not supported. Use gemini-4-hydrogen.`);
    }
    const cleanModel =
      cleanRaw.toLowerCase() === 'gemini-3.5-flash-lite' ? 'gemini-4-hydrogen' : cleanRaw;
    if (!ALLOWED_GEMINI_MODELS.includes(cleanModel) && !/^[a-z0-9][a-z0-9._:/-]{2,120}$/i.test(cleanModel)) {
      throw new Error(`Invalid model ID format: "${cleanRaw}".`);
    }
    adminSettings.aiModel = cleanModel;
    aiConfigVersion += 1;
  }
  if (patch.aiThinkingLevel !== undefined) {
    if (!['LOW', 'MEDIUM', 'HIGH'].includes(patch.aiThinkingLevel)) {
      throw new Error(`Invalid thinking level "${patch.aiThinkingLevel}". Expected LOW, MEDIUM, or HIGH.`);
    }
    adminSettings.aiThinkingLevel = patch.aiThinkingLevel;
    aiConfigVersion += 1;
  }
  if (typeof patch.aiSystemNotes === 'string') {
    adminSettings.aiSystemNotes = patch.aiSystemNotes.slice(0, 600);
  }
  if (typeof patch.confluenceThreshold === 'number' && Number.isFinite(patch.confluenceThreshold)) {
    adminSettings.confluenceThreshold = Math.max(40, Math.min(95, Math.round(patch.confluenceThreshold)));
    aiConfigVersion += 1;
  }
  if (typeof patch.autoVipOnJoin === 'boolean') {
    adminSettings.autoVipOnJoin = patch.autoVipOnJoin;
  }
  if (typeof patch.ictAnalystEnabled === 'boolean') {
    adminSettings.ictAnalystEnabled = patch.ictAnalystEnabled;
  }
  if (typeof patch.ictDefaultRiskPct === 'string') {
    adminSettings.ictDefaultRiskPct = patch.ictDefaultRiskPct.trim().slice(0, 32) || '0.5% - 1.0%';
  }
  if (typeof patch.ictRequireKillzone === 'boolean') {
    adminSettings.ictRequireKillzone = patch.ictRequireKillzone;
  }
  if (typeof patch.ictSystemAddendum === 'string') {
    adminSettings.ictSystemAddendum = patch.ictSystemAddendum.slice(0, 1200);
  }
  // Persist immediately so saved AI model & settings survive instant restarts and read-back verification.
  flushStoreSync();
  return getAdminSettings();
}

export function verifyPersistedAdminAiConfig(): {
  persisted: boolean;
  storePathExists: boolean;
  aiModel: string | null;
  aiThinkingLevel: string | null;
  matchesMemory: boolean;
  error?: string;
} {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return {
        persisted: false,
        storePathExists: false,
        aiModel: null,
        aiThinkingLevel: null,
        matchesMemory: false,
        error: 'Store file does not exist on disk yet.',
      };
    }
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as {
      adminSettings?: { aiModel?: string; aiThinkingLevel?: string };
    };
    const diskModel = raw?.adminSettings?.aiModel ? stripModelsPrefix(raw.adminSettings.aiModel) : null;
    const diskThinking = raw?.adminSettings?.aiThinkingLevel || null;
    const matches =
      diskModel === adminSettings.aiModel && diskThinking === adminSettings.aiThinkingLevel;
    return {
      persisted: Boolean(diskModel),
      storePathExists: true,
      aiModel: diskModel,
      aiThinkingLevel: diskThinking,
      matchesMemory: matches,
    };
  } catch (err) {
    return {
      persisted: false,
      storePathExists: fs.existsSync(STORE_PATH),
      aiModel: null,
      aiThinkingLevel: null,
      matchesMemory: false,
      error: err instanceof Error ? err.message : 'Unable to read persisted store.',
    };
  }
}

export interface AuditLogMeta {
  adminUserId?: string;
  targetUserUid?: string;
  targetObjectId?: string;
  previousSetting?: string;
  newSetting?: string;
  reason?: string;
}

export function addAuditLog(
  actor: string,
  action: string,
  target: string,
  details: string,
  meta?: AuditLogMeta
): AuditLogEntry {
  const entry: AuditLogEntry = {
    id: crypto.randomUUID(),
    actor,
    action,
    target,
    details,
    createdAt: new Date().toISOString(),
    ...(meta?.adminUserId ? { adminUserId: meta.adminUserId } : {}),
    ...(meta?.targetUserUid ? { targetUserUid: meta.targetUserUid } : {}),
    ...(meta?.targetObjectId ? { targetObjectId: meta.targetObjectId } : {}),
    ...(meta?.previousSetting !== undefined ? { previousSetting: String(meta.previousSetting).slice(0, 300) } : {}),
    ...(meta?.newSetting !== undefined ? { newSetting: String(meta.newSetting).slice(0, 300) } : {}),
    ...(meta?.reason ? { reason: meta.reason.slice(0, 400) } : {}),
  };
  auditLogs.unshift(entry);
  if (auditLogs.length > 500) auditLogs.pop();
  schedulePersist();
  return entry;
}

export function listAuditLogs(): AuditLogEntry[] {
  return [...auditLogs];
}

export function createSavedSignal(
  payload: Omit<TradeSignal, 'id' | 'tradeCode' | 'version' | 'createdAt' | 'updatedAt'>
): TradeSignal {
  signalCounter += 1;
  const now = new Date().toISOString();
  const signal: TradeSignal = {
    ...payload,
    id: crypto.randomUUID(),
    tradeCode: `AH-TRD-${signalCounter}`,
    version: 1,
    createdAt: now,
    updatedAt: now,
    saved: true,
  };
  tradeSignals.unshift(signal);
  schedulePersist();
  return signal;
}

export function listSignals(): TradeSignal[] {
  return [...tradeSignals];
}

export function getSignalById(id: string): TradeSignal | undefined {
  return tradeSignals.find((s) => s.id === id);
}

export function findActiveSignalForSetup(symbol: string, timeframe?: string): TradeSignal | undefined {
  const cleanSym = symbol.toUpperCase();
  return tradeSignals.find(
    (s) =>
      s.symbol === cleanSym &&
      (!timeframe || s.timeframe === timeframe) &&
      s.direction !== 'NO_TRADE' &&
      (s.status === 'ACTIVE' || s.status === 'TP1_HIT' || s.status === 'TP2_HIT')
  );
}

export function getLastSignalForSetup(symbol: string, timeframe?: string): TradeSignal | undefined {
  const cleanSym = symbol.toUpperCase();
  return tradeSignals.find((s) => s.symbol === cleanSym && (!timeframe || s.timeframe === timeframe));
}

const TERMINAL_SIGNAL_STATUSES = new Set(['SL_HIT', 'TP3_HIT', 'CLOSED', 'INVALIDATED']);

export function updateSignal(id: string, patch: Partial<TradeSignal>): TradeSignal | null {
  const idx = tradeSignals.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  const current = tradeSignals[idx];
  if (current.isImmutableOutcome || TERMINAL_SIGNAL_STATUSES.has(current.status)) {
    return current;
  }
  const becomingTerminal = Boolean(patch.status && TERMINAL_SIGNAL_STATUSES.has(patch.status));
  const next: TradeSignal = {
    ...current,
    ...patch,
    ...(becomingTerminal ? { isImmutableOutcome: true } : {}),
    version: current.version + 1,
    updatedAt: new Date().toISOString(),
  };
  tradeSignals[idx] = next;
  schedulePersist();
  return next;
}

export function hasJournalForSignal(signalId: string): boolean {
  return journalEntries.some((j) => j.signalId === signalId);
}

export function findJournalBySignalId(signalId: string): JournalEntry | undefined {
  return journalEntries.find((j) => j.signalId === signalId);
}

export function listJournalEntries(): JournalEntry[] {
  return [...journalEntries];
}

export function addJournalEntry(entry: Omit<JournalEntry, 'id' | 'createdAt'>): JournalEntry {
  const item: JournalEntry = {
    ...entry,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  journalEntries.unshift(item);
  schedulePersist();
  return item;
}

export function updateJournalEntry(id: string, patch: Partial<JournalEntry>): JournalEntry | null {
  const idx = journalEntries.findIndex((j) => j.id === id);
  if (idx === -1) return null;
  journalEntries[idx] = { ...journalEntries[idx], ...patch };
  schedulePersist();
  return journalEntries[idx];
}

export function deleteJournalEntry(id: string): boolean {
  const idx = journalEntries.findIndex((j) => j.id === id);
  if (idx === -1) return false;
  journalEntries.splice(idx, 1);
  schedulePersist();
  return true;
}

export function listPriceAlerts(): PriceAlert[] {
  return [...priceAlerts];
}

export function getPriceAlertById(id: string): PriceAlert | null {
  return priceAlerts.find((a) => a.id === id) || null;
}

export function addPriceAlert(alert: Omit<PriceAlert, 'id' | 'status' | 'createdAt'>): PriceAlert {
  const now = new Date().toISOString();
  const item: PriceAlert = {
    ...alert,
    enabled: alert.enabled !== false,
    id: crypto.randomUUID(),
    status: 'ACTIVE',
    updatedAt: now,
    createdAt: now,
  };
  priceAlerts.unshift(item);
  schedulePersist();
  return item;
}

export function updatePriceAlert(id: string, patch: Partial<PriceAlert>): PriceAlert | null {
  const idx = priceAlerts.findIndex((a) => a.id === id);
  if (idx === -1) return null;
  priceAlerts[idx] = { ...priceAlerts[idx], ...patch, updatedAt: new Date().toISOString() };
  schedulePersist();
  return priceAlerts[idx];
}

export function deletePriceAlert(id: string): boolean {
  const idx = priceAlerts.findIndex((a) => a.id === id);
  if (idx === -1) return false;
  priceAlerts.splice(idx, 1);
  schedulePersist();
  return true;
}

export function listChartLayouts(): ChartLayout[] {
  return [...chartLayouts];
}

export function createChartLayoutUnique(
  layout: Omit<ChartLayout, 'id' | 'updatedAt'>
): { layout?: ChartLayout; duplicate?: boolean } {
  const cleanName = String(layout.name || '').trim().slice(0, 60);
  if (!cleanName) return {};
  const existing = chartLayouts.find((l) => l.name.trim().toLowerCase() === cleanName.toLowerCase());
  if (existing) {
    return { duplicate: true };
  }
  const now = new Date().toISOString();
  const created: ChartLayout = {
    ...layout,
    name: cleanName,
    layoutScope: layout.layoutScope === 'SELECTED_TOOL' ? 'SELECTED_TOOL' : 'COMPLETE_CHART',
    id: crypto.randomUUID(),
    updatedAt: now,
  };
  chartLayouts.unshift(created);
  schedulePersist();
  return { layout: created };
}

export function updateChartLayout(
  id: string,
  patch: Partial<Omit<ChartLayout, 'id' | 'updatedAt'>>
): { layout?: ChartLayout; duplicate?: boolean; notFound?: boolean } {
  const idx = chartLayouts.findIndex((l) => l.id === id);
  if (idx === -1) return { notFound: true };
  if (patch.name !== undefined) {
    const cleanName = String(patch.name).trim().slice(0, 60);
    if (!cleanName) return {};
    const conflict = chartLayouts.find(
      (l) => l.id !== id && l.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (conflict) return { duplicate: true };
    patch = { ...patch, name: cleanName };
  }
  const now = new Date().toISOString();
  chartLayouts[idx] = {
    ...chartLayouts[idx],
    ...patch,
    updatedAt: now,
  };
  schedulePersist();
  return { layout: chartLayouts[idx] };
}

export function saveChartLayout(layout: Omit<ChartLayout, 'id' | 'updatedAt'>): ChartLayout {
  const cleanName = String(layout.name || '').trim().slice(0, 60) || 'Untitled Layout';
  const existingIdx = chartLayouts.findIndex((l) => l.name.trim().toLowerCase() === cleanName.toLowerCase());
  const now = new Date().toISOString();
  if (existingIdx !== -1) {
    chartLayouts[existingIdx] = { ...chartLayouts[existingIdx], ...layout, name: cleanName, updatedAt: now };
    schedulePersist();
    return chartLayouts[existingIdx];
  }
  const created: ChartLayout = {
    ...layout,
    name: cleanName,
    id: crypto.randomUUID(),
    updatedAt: now,
  };
  chartLayouts.unshift(created);
  schedulePersist();
  return created;
}

export function deleteChartLayout(id: string): boolean {
  const idx = chartLayouts.findIndex((l) => l.id === id);
  if (idx === -1) return false;
  chartLayouts.splice(idx, 1);
  schedulePersist();
  return true;
}

export function listChartTemplates(): ChartTemplate[] {
  return [...chartTemplates];
}

export function saveChartTemplate(tpl: Omit<ChartTemplate, 'id' | 'updatedAt'>): ChartTemplate {
  const existingIdx = chartTemplates.findIndex((t) => t.name.toLowerCase() === tpl.name.toLowerCase());
  const now = new Date().toISOString();
  if (existingIdx !== -1) {
    chartTemplates[existingIdx] = { ...chartTemplates[existingIdx], ...tpl, updatedAt: now };
    schedulePersist();
    return chartTemplates[existingIdx];
  }
  const created: ChartTemplate = {
    ...tpl,
    id: crypto.randomUUID(),
    updatedAt: now,
  };
  chartTemplates.unshift(created);
  schedulePersist();
  return created;
}

export function deleteChartTemplate(id: string): boolean {
  const idx = chartTemplates.findIndex((t) => t.id === id);
  if (idx === -1) return false;
  chartTemplates.splice(idx, 1);
  schedulePersist();
  return true;
}

export function getOrCreateVipMember(id: string, displayName: string, email?: string): VipMember {
  const existing = vipMembers.get(id);
  if (existing) {
    let changed = false;
    const cleanName = (displayName || '').trim();
    if (cleanName && cleanName !== 'AH Trader' && existing.displayName !== cleanName) {
      existing.displayName = cleanName;
      changed = true;
    } else if (!existing.displayName && cleanName) {
      existing.displayName = cleanName;
      changed = true;
    }
    if (email && !existing.email) {
      existing.email = email;
      changed = true;
    }
    // Check expiration
    if (existing.status === 'active' && existing.expiresAt && new Date(existing.expiresAt).getTime() < Date.now()) {
      existing.status = 'expired';
      changed = true;
    }
    if (changed) schedulePersist();
    return existing;
  }
  const created: VipMember = {
    id,
    displayName: (displayName || '').trim() || 'AH Trader',
    email,
    plan: 'FREE',
    status: 'none',
    amountUsd: 0,
    joinedAt: new Date().toISOString(),
  };
  vipMembers.set(id, created);
  schedulePersist();
  return created;
}

export function listVipMembers(): VipMember[] {
  return Array.from(vipMembers.values());
}

export function updateVipMember(id: string, patch: Partial<VipMember>): VipMember | null {
  const m = vipMembers.get(id);
  if (!m) return null;
  const updated = { ...m, ...patch };
  vipMembers.set(id, updated);
  schedulePersist();
  return updated;
}

export function removeVipMember(id: string): boolean {
  const ok = vipMembers.delete(id);
  if (ok) schedulePersist();
  return ok;
}

export function listVipMessages(): VipMessage[] {
  return [...vipMessages];
}

export function addVipMessage(msg: Omit<VipMessage, 'id' | 'pinned' | 'reactions' | 'createdAt'>): VipMessage {
  const item: VipMessage = {
    ...msg,
    id: crypto.randomUUID(),
    pinned: false,
    reactions: {},
    createdAt: new Date().toISOString(),
  };
  vipMessages.push(item);
  if (vipMessages.length > 300) vipMessages.shift();
  schedulePersist();
  return item;
}

export function toggleVipReaction(messageId: string, emoji: string, userId: string): VipMessage | null {
  const msg = vipMessages.find((m) => m.id === messageId);
  if (!msg) return null;
  const list = msg.reactions[emoji] || [];
  if (list.includes(userId)) {
    msg.reactions[emoji] = list.filter((u) => u !== userId);
    if (msg.reactions[emoji].length === 0) delete msg.reactions[emoji];
  } else {
    msg.reactions[emoji] = [...list, userId];
  }
  schedulePersist();
  return msg;
}

export function toggleVipPin(messageId: string): VipMessage | null {
  const msg = vipMessages.find((m) => m.id === messageId);
  if (!msg) return null;
  msg.pinned = !msg.pinned;
  schedulePersist();
  return msg;
}

export function deleteVipMessage(messageId: string): boolean {
  const idx = vipMessages.findIndex((m) => m.id === messageId);
  if (idx === -1) return false;
  vipMessages.splice(idx, 1);
  schedulePersist();
  return true;
}

export function listBacktestHistory(): BacktestResult[] {
  return [...backtestHistory];
}

export function getBacktestResultById(id: string): BacktestResult | undefined {
  return backtestHistory.find((b) => b.id === id);
}

export function saveBacktestResult(result: BacktestResult): BacktestResult {
  backtestHistory.unshift(result);
  if (backtestHistory.length > 25) backtestHistory.pop();
  schedulePersist();
  return result;
}

export function deleteBacktestResult(id: string): boolean {
  const idx = backtestHistory.findIndex((b) => b.id === id);
  if (idx === -1) return false;
  backtestHistory.splice(idx, 1);
  schedulePersist();
  return true;
}

export function getPersistedPaperState(): PaperAccountState | null {
  return persistedPaperStatesByUser.get('DEFAULT_DEMO') ?? persistedPaperAccountState;
}

export function savePersistedPaperState(state: PaperAccountState): void {
  persistedPaperAccountState = state;
  persistedPaperStatesByUser.set('DEFAULT_DEMO', state);
  schedulePersist();
}

export function getPersistedPaperStateForUser(traderId?: string): PaperAccountState | null {
  const key = String(traderId || '').trim() || 'DEFAULT_DEMO';
  const existing = persistedPaperStatesByUser.get(key);
  if (existing) return existing;
  if (persistedPaperAccountState) {
    if (key === 'DEFAULT_DEMO') return persistedPaperAccountState;
    if (!legacyPaperMigratedToUserId) {
      legacyPaperMigratedToUserId = key;
      const cloned = JSON.parse(JSON.stringify(persistedPaperAccountState)) as PaperAccountState;
      persistedPaperStatesByUser.set(key, cloned);
      schedulePersist();
      return cloned;
    }
  }
  return null;
}

export function savePersistedPaperStateForUser(traderId: string | undefined, state: PaperAccountState): void {
  const key = String(traderId || '').trim() || 'DEFAULT_DEMO';
  persistedPaperStatesByUser.set(key, state);
  if (key === 'DEFAULT_DEMO') {
    persistedPaperAccountState = state;
  }
  schedulePersist();
}

export function listPersistedPaperTraderIds(): string[] {
  return Array.from(persistedPaperStatesByUser.keys());
}

const SENTIMENT_WINDOW_MS: Record<SentimentHistoryTimeframe, number> = {
  '1H': 3600_000,
  '4H': 4 * 3600_000,
  '12H': 12 * 3600_000,
  '24H': 24 * 3600_000,
  '7D': 7 * 86400_000,
  '30D': 30 * 86400_000,
};

export function appendSentimentHistoryPoint(
  key: string,
  point: SentimentHistoryPoint,
  minIntervalMs = 5 * 60_000
): SentimentHistoryPoint[] {
  const existing = sentimentHistoryStore.get(key) || [];
  const last = existing[existing.length - 1];
  const pointMs = Date.parse(point.timestamp) || Date.now();
  const lastMs = last ? Date.parse(last.timestamp) : 0;

  if (!last || !Number.isFinite(lastMs) || pointMs - lastMs >= minIntervalMs) {
    existing.push(point);
    if (existing.length > 500) {
      existing.splice(0, existing.length - 500);
    }
    sentimentHistoryStore.set(key, existing);
    schedulePersist();
  } else {
    // Update the most recent bucket in-memory so score stays current without spamming disk
    existing[existing.length - 1] = point;
    sentimentHistoryStore.set(key, existing);
  }
  return [...existing];
}

export function getSentimentHistorySeries(
  key: string,
  timeframe: SentimentHistoryTimeframe = '24H'
): SentimentHistoryPoint[] {
  const list = sentimentHistoryStore.get(key) || [];
  if (list.length === 0) return [];
  const cutoff = Date.now() - (SENTIMENT_WINDOW_MS[timeframe] || 24 * 3600_000);
  const filtered = list.filter((pt) => {
    const ms = Date.parse(pt.timestamp);
    return Number.isFinite(ms) && ms >= cutoff;
  });
  return filtered.length > 0 ? filtered : list.slice(-24);
}

export function listSentimentAlerts(): SentimentAlertRule[] {
  return [...sentimentAlerts];
}

export function createSentimentAlert(
  input: Omit<SentimentAlertRule, 'id' | 'active' | 'createdAt'>
): SentimentAlertRule {
  const created: SentimentAlertRule = {
    ...input,
    id: crypto.randomUUID(),
    active: true,
    createdAt: new Date().toISOString(),
  };
  sentimentAlerts.unshift(created);
  if (sentimentAlerts.length > 100) sentimentAlerts.pop();
  schedulePersist();
  return created;
}

export function updateSentimentAlert(
  id: string,
  patch: Partial<SentimentAlertRule>
): SentimentAlertRule | null {
  const idx = sentimentAlerts.findIndex((a) => a.id === id);
  if (idx === -1) return null;
  sentimentAlerts[idx] = { ...sentimentAlerts[idx], ...patch };
  schedulePersist();
  return sentimentAlerts[idx];
}

export function deleteSentimentAlert(id: string): boolean {
  const idx = sentimentAlerts.findIndex((a) => a.id === id);
  if (idx === -1) return false;
  sentimentAlerts.splice(idx, 1);
  schedulePersist();
  return true;
}

const VIP_STATUS_RANK: Record<VipMember['status'], number> = {
  blocked: 5,
  active: 4,
  pending: 3,
  muted: 2,
  expired: 1,
  none: 0,
};

const VIP_PLAN_RANK: Record<VipMember['plan'], number> = {
  LIFETIME_VIP: 4,
  QUARTERLY_VIP: 3,
  MONTHLY_VIP: 2,
  FREE: 1,
};

function mergeHigherVipMembership(target: VipMember, source: VipMember): VipMember {
  // Normalize expiration on source first
  let srcStatus = source.status;
  if (srcStatus === 'active' && source.expiresAt && Date.parse(source.expiresAt) < Date.now()) {
    srcStatus = 'expired';
  }
  let tgtStatus = target.status;
  if (tgtStatus === 'active' && target.expiresAt && Date.parse(target.expiresAt) < Date.now()) {
    tgtStatus = 'expired';
  }

  const pickSourceStatus = VIP_STATUS_RANK[srcStatus] > VIP_STATUS_RANK[tgtStatus];
  const pickSourcePlan = VIP_PLAN_RANK[source.plan] > VIP_PLAN_RANK[target.plan];

  const merged: VipMember = {
    ...target,
    displayName:
      target.displayName && target.displayName !== 'AH Trader'
        ? target.displayName
        : source.displayName || target.displayName,
    email: target.email || source.email,
    status: pickSourceStatus ? srcStatus : tgtStatus,
    plan: pickSourcePlan || pickSourceStatus ? source.plan : target.plan,
    amountUsd: Math.max(target.amountUsd || 0, source.amountUsd || 0),
    paymentRef: target.paymentRef || source.paymentRef,
    expiresAt:
      (pickSourcePlan ? source.plan : target.plan) === 'LIFETIME_VIP'
        ? undefined
        : target.expiresAt && source.expiresAt
        ? Date.parse(source.expiresAt) > Date.parse(target.expiresAt)
          ? source.expiresAt
          : target.expiresAt
        : target.expiresAt || source.expiresAt,
  };
  return merged;
}

export function findVipMemberByIdentity(
  traderId: string,
  firebaseUid?: string,
  email?: string
): VipMember {
  const account = traderAccounts.get(traderId);
  const cleanUid = (firebaseUid || account?.firebaseUid || '').trim();
  const cleanEmail = (email || account?.email || '').trim().toLowerCase();
  const displayName = account?.displayName || 'AH Trader';

  let primary = getOrCreateVipMember(traderId, displayName, cleanEmail || undefined);

  const candidates: VipMember[] = [];
  if (cleanUid) {
    const byUid = vipMembers.get(cleanUid);
    if (byUid && byUid.id !== traderId) candidates.push(byUid);
    for (const acc of traderAccounts.values()) {
      if (acc.firebaseUid === cleanUid && acc.traderId !== traderId) {
        const m = vipMembers.get(acc.traderId);
        if (m) candidates.push(m);
      }
    }
  }
  if (cleanEmail) {
    for (const m of vipMembers.values()) {
      if (m.id !== traderId && m.email && m.email.trim().toLowerCase() === cleanEmail) {
        candidates.push(m);
      }
    }
  }

  let updated = primary;
  for (const cand of candidates) {
    updated = mergeHigherVipMembership(updated, cand);
  }
  if (JSON.stringify(updated) !== JSON.stringify(primary)) {
    vipMembers.set(traderId, updated);
    schedulePersist();
  }
  return updated;
}

export function resolveOrCreateTraderAccount(input: {
  accountKey?: string;
  firebaseUid?: string;
  email?: string;
  displayName?: string;
}): TraderAccountRecord {
  const nowIso = new Date().toISOString();
  const cleanKey = (input.accountKey || '').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 120);
  const cleanUid = (input.firebaseUid || '').trim().slice(0, 128);
  const cleanEmail = (input.email || '').trim().toLowerCase().slice(0, 160);
  const cleanName = (input.displayName || '').trim().slice(0, 80);

  let found: TraderAccountRecord | undefined;
  if (cleanUid) {
    for (const acc of traderAccounts.values()) {
      if (acc.firebaseUid === cleanUid) {
        found = acc;
        break;
      }
    }
  }
  if (!found && cleanKey) {
    for (const acc of traderAccounts.values()) {
      if (acc.accountKey === cleanKey) {
        found = acc;
        break;
      }
    }
  }
  if (!found && cleanEmail) {
    for (const acc of traderAccounts.values()) {
      if (acc.email && acc.email.toLowerCase() === cleanEmail) {
        found = acc;
        break;
      }
    }
  }

  if (found) {
    let assignedNewUid = false;
    found.lastLoginAt = nowIso;
    if (!found.ahUid) {
      found.ahUid = allocateUniqueAhUid();
      assignedNewUid = true;
    }
    if (cleanKey && (!found.accountKey || found.accountKey.startsWith('ip-'))) {
      found.accountKey = cleanKey;
    }
    if (cleanUid && !found.firebaseUid) found.firebaseUid = cleanUid;
    if (cleanEmail && !found.email) found.email = cleanEmail;
    if (cleanName && cleanName !== 'AH Trader') found.displayName = cleanName;
    const vip = findVipMemberByIdentity(found.traderId, found.firebaseUid, found.email);
    vip.ahUid = found.ahUid;
    if (assignedNewUid) {
      flushStoreSync();
    } else {
      schedulePersist();
    }
    return found;
  }

  const seed = cleanUid || cleanKey || cleanEmail || 'shared-terminal-device';
  const traderId = `trader-${crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16)}`;
  const existingById = traderAccounts.get(traderId);
  if (existingById) {
    let assignedNewUid = false;
    existingById.lastLoginAt = nowIso;
    if (!existingById.ahUid) {
      existingById.ahUid = allocateUniqueAhUid();
      assignedNewUid = true;
    }
    if (cleanUid && !existingById.firebaseUid) existingById.firebaseUid = cleanUid;
    if (cleanEmail && !existingById.email) existingById.email = cleanEmail;
    if (cleanName && cleanName !== 'AH Trader') existingById.displayName = cleanName;
    const vip = findVipMemberByIdentity(existingById.traderId, existingById.firebaseUid, existingById.email);
    vip.ahUid = existingById.ahUid;
    if (assignedNewUid) {
      flushStoreSync();
    } else {
      schedulePersist();
    }
    return existingById;
  }

  const ahUid = allocateUniqueAhUid();
  const created: TraderAccountRecord = {
    traderId,
    ahUid,
    accountKey: cleanKey || seed,
    firebaseUid: cleanUid || undefined,
    email: cleanEmail || undefined,
    displayName: cleanName || 'AH Trader',
    createdAt: nowIso,
    lastLoginAt: nowIso,
  };
  traderAccounts.set(traderId, created);
  const vip = findVipMemberByIdentity(traderId, created.firebaseUid, created.email);
  vip.ahUid = ahUid;
  flushStoreSync();
  return created;
}

export function findTraderAccountByIdentity(input: {
  accountKey?: string;
  firebaseUid?: string;
  email?: string;
}): TraderAccountRecord | undefined {
  const cleanKey = (input.accountKey || '').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 120);
  const cleanUid = (input.firebaseUid || '').trim().slice(0, 128);
  const cleanEmail = (input.email || '').trim().toLowerCase().slice(0, 160);

  if (cleanUid) {
    for (const acc of traderAccounts.values()) {
      if (acc.firebaseUid === cleanUid) return acc;
    }
  }
  if (cleanKey) {
    for (const acc of traderAccounts.values()) {
      if (acc.accountKey === cleanKey) return acc;
    }
  }
  if (cleanEmail) {
    for (const acc of traderAccounts.values()) {
      if (acc.email && acc.email.toLowerCase() === cleanEmail) return acc;
    }
  }
  return undefined;
}

const REMEMBER_ROTATION_GRACE_MS = 15_000;

interface RememberGraceEntry {
  traderId: string;
  role: 'TRADER' | 'ADMIN';
  displayName: string;
  persistent: boolean;
  newRawToken: string;
  newTokenHash: string;
  expiresAt: string;
  graceUntilMs: number;
}

const rememberRotationGrace = new Map<string, RememberGraceEntry>();
const rememberReplayWatch = new Map<string, { traderId: string; rotatedAt: number }>();

function pruneRememberEphemeralCaches(): void {
  const now = Date.now();
  for (const [k, g] of rememberRotationGrace.entries()) {
    if (now > g.graceUntilMs || !rememberTokens.has(g.newTokenHash)) {
      rememberRotationGrace.delete(k);
    }
  }
  if (rememberReplayWatch.size > 1500) {
    const oldest = Array.from(rememberReplayWatch.entries()).sort((a, b) => a[1].rotatedAt - b[1].rotatedAt);
    for (let i = 0; i < oldest.length - 1000; i += 1) {
      rememberReplayWatch.delete(oldest[i][0]);
    }
  }
}

export function issueRememberToken(input: {
  traderId: string;
  role: 'TRADER' | 'ADMIN';
  displayName: string;
  ttlMs?: number;
  persistent?: boolean;
}): { rawToken: string; expiresAt: string } {
  const persistent = input.persistent !== false;
  const ttlMs = input.ttlMs ?? (persistent ? REMEMBER_TTL_MS : 12 * 60 * 60 * 1000);
  const rawToken = generateRememberToken();
  const tokenHash = hashRememberToken(rawToken);
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();

  // Cap remember tokens per trader to 25 (prune oldest)
  const forTrader = Array.from(rememberTokens.values())
    .filter((t) => t.traderId === input.traderId)
    .sort((a, b) => Date.parse(a.lastUsedAt) - Date.parse(b.lastUsedAt));
  while (forTrader.length >= 25) {
    const oldest = forTrader.shift();
    if (oldest) rememberTokens.delete(oldest.tokenHash);
  }

  rememberTokens.set(tokenHash, {
    tokenHash,
    traderId: input.traderId,
    role: input.role,
    displayName: input.displayName || 'AH Trader',
    pinPolicyVersion: getPinPolicyVersion(),
    persistent,
    createdAt: nowIso,
    expiresAt,
    lastUsedAt: nowIso,
  });
  flushStoreSync();
  return { rawToken, expiresAt };
}

export interface RememberRestoreVerification {
  ok: boolean;
  reason?: 'INVALID_OR_REVOKED' | 'SESSION_EXPIRED' | 'POLICY_CHANGED' | 'SECURITY_RISK';
  traderId?: string;
  role?: 'TRADER' | 'ADMIN';
  displayName?: string;
  pinPolicyVersion?: number;
  persistent?: boolean;
  newRawToken?: string;
  expiresAt?: string;
  fromGrace?: boolean;
}

export function verifyAndRotateRememberTokenDetailed(rawToken: string): RememberRestoreVerification {
  pruneRememberEphemeralCaches();
  if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 16) {
    return { ok: false, reason: 'INVALID_OR_REVOKED' };
  }
  const tokenHash = hashRememberToken(rawToken);
  const existing = rememberTokens.get(tokenHash);
  if (existing) {
    const expMs = Date.parse(existing.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= Date.now()) {
      rememberTokens.delete(tokenHash);
      flushStoreSync();
      return { ok: false, reason: 'SESSION_EXPIRED', traderId: existing.traderId };
    }

    // Reject Remember-Me only if Admin Global PIN is actively enabled and policy version changed
    if (
      existing.role !== 'ADMIN' &&
      isGlobalPinPolicyEnabled() &&
      existing.pinPolicyVersion !== getPinPolicyVersion()
    ) {
      rememberTokens.delete(tokenHash);
      flushStoreSync();
      return { ok: false, reason: 'POLICY_CHANGED', traderId: existing.traderId };
    }

    const persistent = existing.persistent !== false;

    // Rotate token on restore for replay protection, keeping a 15s grace entry for StrictMode / concurrent tab boots
    rememberTokens.delete(tokenHash);
    const rotated = issueRememberToken({
      traderId: existing.traderId,
      role: existing.role,
      displayName: existing.displayName,
      persistent,
    });
    const newHash = hashRememberToken(rotated.rawToken);
    const account = traderAccounts.get(existing.traderId);
    const displayName = account?.displayName || existing.displayName;
    if (account) {
      account.lastLoginAt = new Date().toISOString();
    }

    rememberRotationGrace.set(tokenHash, {
      traderId: existing.traderId,
      role: existing.role,
      displayName,
      persistent,
      newRawToken: rotated.rawToken,
      newTokenHash: newHash,
      expiresAt: rotated.expiresAt,
      graceUntilMs: Date.now() + REMEMBER_ROTATION_GRACE_MS,
    });
    rememberReplayWatch.set(tokenHash, {
      traderId: existing.traderId,
      rotatedAt: Date.now(),
    });
    flushStoreSync();

    return {
      ok: true,
      traderId: existing.traderId,
      role: existing.role,
      displayName,
      pinPolicyVersion: getPinPolicyVersion(),
      persistent,
      newRawToken: rotated.rawToken,
      expiresAt: rotated.expiresAt,
    };
  }

  // Concurrent boot / StrictMode double-effect grace window
  const grace = rememberRotationGrace.get(tokenHash);
  if (grace && Date.now() <= grace.graceUntilMs && rememberTokens.has(grace.newTokenHash)) {
    return {
      ok: true,
      traderId: grace.traderId,
      role: grace.role,
      displayName: grace.displayName,
      pinPolicyVersion: getPinPolicyVersion(),
      persistent: grace.persistent,
      newRawToken: grace.newRawToken,
      expiresAt: grace.expiresAt,
      fromGrace: true,
    };
  }

  // Replay of an already-rotated remember token outside the concurrency window = potential session theft
  const watched = rememberReplayWatch.get(tokenHash);
  if (watched) {
    rememberReplayWatch.delete(tokenHash);
    revokeAllRememberTokensForTrader(watched.traderId);
    return { ok: false, reason: 'SECURITY_RISK', traderId: watched.traderId };
  }

  return { ok: false, reason: 'INVALID_OR_REVOKED' };
}

export function verifyAndRotateRememberToken(rawToken: string): {
  traderId: string;
  role: 'TRADER' | 'ADMIN';
  displayName: string;
  pinPolicyVersion?: number;
  newRawToken: string;
  expiresAt: string;
} | null {
  const res = verifyAndRotateRememberTokenDetailed(rawToken);
  if (!res.ok || !res.traderId || !res.role || !res.newRawToken || !res.expiresAt) return null;
  return {
    traderId: res.traderId,
    role: res.role,
    displayName: res.displayName || 'AH Trader',
    pinPolicyVersion: res.pinPolicyVersion,
    newRawToken: res.newRawToken,
    expiresAt: res.expiresAt,
  };
}

export function revokeRememberToken(rawToken: string): boolean {
  if (!rawToken || typeof rawToken !== 'string') return false;
  const tokenHash = hashRememberToken(rawToken);
  let deleted = rememberTokens.delete(tokenHash);
  const grace = rememberRotationGrace.get(tokenHash);
  if (grace) {
    rememberRotationGrace.delete(tokenHash);
    if (rememberTokens.delete(grace.newTokenHash)) deleted = true;
  }
  rememberReplayWatch.delete(tokenHash);
  for (const [oldHash, g] of rememberRotationGrace.entries()) {
    if (g.newTokenHash === tokenHash) {
      rememberRotationGrace.delete(oldHash);
      rememberReplayWatch.delete(oldHash);
    }
  }
  if (deleted) flushStoreSync();
  return deleted;
}

export function revokeAllRememberTokensForTrader(traderId: string): number {
  let count = 0;
  for (const [hash, rec] of rememberTokens.entries()) {
    if (rec.traderId === traderId) {
      rememberTokens.delete(hash);
      count += 1;
    }
  }
  for (const [hash, g] of rememberRotationGrace.entries()) {
    if (g.traderId === traderId) rememberRotationGrace.delete(hash);
  }
  for (const [hash, w] of rememberReplayWatch.entries()) {
    if (w.traderId === traderId) rememberReplayWatch.delete(hash);
  }
  invalidateTraderSessionsBefore(traderId);
  if (count > 0) flushStoreSync();
  return count;
}

export function linkFirebaseToTrader(input: {
  traderId: string;
  firebaseUid: string;
  email?: string;
  displayName?: string;
}): VipMember {
  const cleanUid = input.firebaseUid.trim().slice(0, 128);
  const cleanEmail = input.email?.trim().toLowerCase().slice(0, 160);
  const cleanName = input.displayName?.trim().slice(0, 80);
  const nowIso = new Date().toISOString();

  let account = traderAccounts.get(input.traderId);
  let assignedUid = false;
  if (!account) {
    account = {
      traderId: input.traderId,
      ahUid: allocateUniqueAhUid(),
      accountKey: cleanUid || input.traderId,
      firebaseUid: cleanUid,
      email: cleanEmail,
      displayName: cleanName || 'AH Trader',
      createdAt: nowIso,
      lastLoginAt: nowIso,
    };
    traderAccounts.set(input.traderId, account);
    assignedUid = true;
  } else {
    if (!account.ahUid) {
      account.ahUid = allocateUniqueAhUid();
      assignedUid = true;
    }
    account.firebaseUid = cleanUid || account.firebaseUid;
    if (cleanEmail) account.email = cleanEmail;
    if (cleanName && cleanName !== 'AH Trader') account.displayName = cleanName;
    account.lastLoginAt = nowIso;
  }

  const mergedMember = findVipMemberByIdentity(input.traderId, cleanUid, cleanEmail);
  mergedMember.ahUid = account.ahUid;
  // Propagate active status back to any duplicate records sharing the same UID/email
  for (const acc of traderAccounts.values()) {
    if (acc.traderId !== input.traderId && acc.firebaseUid === cleanUid) {
      const m = vipMembers.get(acc.traderId);
      if (m) {
        vipMembers.set(acc.traderId, mergeHigherVipMembership(m, mergedMember));
      }
    }
  }
  if (assignedUid) {
    flushStoreSync();
  } else {
    schedulePersist();
  }
  return mergedMember;
}

export function listTraderAccounts(): TraderAccountRecord[] {
  return Array.from(traderAccounts.values()).map((a) => ({ ...a }));
}

export function getTraderAccountById(traderId: string): TraderAccountRecord | null {
  const acc = traderAccounts.get(traderId);
  return acc ? { ...acc } : null;
}

export function updateTraderAccountRecord(
  traderId: string,
  patch: Partial<Pick<TraderAccountRecord, 'displayName' | 'email'>>
): TraderAccountRecord | null {
  const acc = traderAccounts.get(traderId);
  if (!acc) return null;
  if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
    acc.displayName = patch.displayName.trim().slice(0, 80);
  }
  if (typeof patch.email === 'string') {
    acc.email = patch.email.trim().toLowerCase().slice(0, 160) || undefined;
  }
  const member = vipMembers.get(traderId);
  if (member) {
    if (patch.displayName && patch.displayName.trim()) member.displayName = acc.displayName;
    if (patch.email) member.email = acc.email;
  }
  schedulePersist();
  return { ...acc };
}

export function listActiveRememberSessionTraders(): string[] {
  const nowMs = Date.now();
  const ids = new Set<string>();
  for (const rec of rememberTokens.values()) {
    if (Date.parse(rec.expiresAt) > nowMs) ids.add(rec.traderId);
  }
  return Array.from(ids);
}

export function deleteSignalRecord(id: string): boolean {
  const idx = tradeSignals.findIndex((s) => s.id === id);
  if (idx === -1) return false;
  tradeSignals.splice(idx, 1);
  schedulePersist();
  return true;
}

export function exportFullMainStoreState(): Record<string, unknown> {
  return JSON.parse(buildStorePayloadJson()) as Record<string, unknown>;
}

export function importFullMainStoreState(raw: Record<string, unknown>): boolean {
  if (!raw || typeof raw !== 'object') return false;
  if (typeof raw.signalCounter === 'number') signalCounter = raw.signalCounter;
  if (typeof raw.ahUidCounter === 'number' && raw.ahUidCounter >= 0) {
    ahUidCounter = raw.ahUidCounter;
  }
  if (Array.isArray(raw.tradeSignals)) {
    tradeSignals.length = 0;
    tradeSignals.push(...(raw.tradeSignals as TradeSignal[]));
  }
  if (Array.isArray(raw.journalEntries)) {
    journalEntries.length = 0;
    journalEntries.push(...(raw.journalEntries as JournalEntry[]));
  }
  if (Array.isArray(raw.priceAlerts)) {
    priceAlerts.length = 0;
    priceAlerts.push(...(raw.priceAlerts as PriceAlert[]));
  }
  if (Array.isArray(raw.chartLayouts)) {
    chartLayouts.length = 0;
    chartLayouts.push(...(raw.chartLayouts as ChartLayout[]));
  }
  if (Array.isArray(raw.chartTemplates)) {
    chartTemplates.length = 0;
    chartTemplates.push(...(raw.chartTemplates as ChartTemplate[]));
  }
  if (Array.isArray(raw.vipMessages)) {
    vipMessages.length = 0;
    vipMessages.push(...(raw.vipMessages as VipMessage[]));
  }
  if (Array.isArray(raw.vipMembers)) {
    vipMembers.clear();
    for (const [k, v] of raw.vipMembers as Array<[string, VipMember]>) {
      if (k && v) vipMembers.set(k, v);
    }
  }
  if (Array.isArray(raw.traderAccounts)) {
    traderAccounts.clear();
    for (const [k, v] of raw.traderAccounts as Array<[string, TraderAccountRecord]>) {
      if (k && v) traderAccounts.set(k, v);
    }
  }
  if (Array.isArray(raw.userProfiles)) {
    userProfiles.clear();
    for (const [k, v] of raw.userProfiles as Array<[string, StoredUserProfileMeta]>) {
      if (k && v) userProfiles.set(k, v);
    }
  }
  if (Array.isArray(raw.userWorkspaces)) {
    userWorkspaces.clear();
    for (const [k, v] of raw.userWorkspaces as Array<[string, UserWorkspacePreferences]>) {
      if (k && v && v.traderId) userWorkspaces.set(k, v);
    }
  }
  if (Array.isArray(raw.tradersPosts)) {
    tradersPosts.length = 0;
    tradersPosts.push(...(raw.tradersPosts as TradersPost[]));
  }
  if (Array.isArray(raw.tradersMedia)) {
    tradersMedia.length = 0;
    tradersMedia.push(...(raw.tradersMedia as TradersMediaRecord[]));
  }
  if (Array.isArray(raw.userNotifications)) {
    userNotifications.length = 0;
    userNotifications.push(...(raw.userNotifications as UserNotificationRecord[]).slice(0, 4000));
  }
  if (raw.officialAdminProfile && typeof raw.officialAdminProfile === 'object') {
    officialAdminProfile = {
      ...officialAdminProfile,
      ...(raw.officialAdminProfile as OfficialAdminProfile),
    };
  }
  if (Array.isArray(raw.customAiProviders)) {
    customAiProviders.length = 0;
    const seenIds = new Set<string>();
    for (const p of raw.customAiProviders as CustomAiProviderRecord[]) {
      if (!isPersistableCustomProvider(p) || seenIds.has(p.id)) continue;
      seenIds.add(p.id);
      customAiProviders.push(normalizeLoadedProvider(p));
    }
  }
  if (typeof raw.activeCustomProviderId === 'string' || raw.activeCustomProviderId === null) {
    activeCustomProviderId = raw.activeCustomProviderId;
  }
  if (typeof raw.fallbackCustomProviderId === 'string' || raw.fallbackCustomProviderId === null) {
    fallbackCustomProviderId = raw.fallbackCustomProviderId;
  }
  if (typeof raw.builtinGeminiEnabled === 'boolean') {
    builtinGeminiEnabled = raw.builtinGeminiEnabled;
  }
  if (raw.providerPriority && typeof raw.providerPriority === 'object') {
    const rawPrio = raw.providerPriority as Partial<ProviderPriorityConfig>;
    providerPriority = {
      localFirst: typeof rawPrio.localFirst === 'boolean' ? rawPrio.localFirst : providerPriority.localFirst,
      orderedProviderIds: Array.isArray(rawPrio.orderedProviderIds)
        ? rawPrio.orderedProviderIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : providerPriority.orderedProviderIds,
      autoFallbackOnQuota:
        typeof rawPrio.autoFallbackOnQuota === 'boolean'
          ? rawPrio.autoFallbackOnQuota
          : providerPriority.autoFallbackOnQuota,
      quotaRecoveryCooldownSec:
        typeof rawPrio.quotaRecoveryCooldownSec === 'number' && Number.isFinite(rawPrio.quotaRecoveryCooldownSec)
          ? Math.max(30, Math.min(86400, Math.round(rawPrio.quotaRecoveryCooldownSec)))
          : providerPriority.quotaRecoveryCooldownSec,
      ollamaExecutionMode:
        rawPrio.ollamaExecutionMode === 'local_pc' || rawPrio.ollamaExecutionMode === 'cloud'
          ? rawPrio.ollamaExecutionMode
          : 'auto',
    };
  }
  if (typeof raw.aiConfigVersion === 'number' && Number.isFinite(raw.aiConfigVersion)) {
    aiConfigVersion = Math.max(1, Math.floor(raw.aiConfigVersion));
  }
  if (raw.userCustomStrategy && typeof raw.userCustomStrategy === 'object') {
    userCustomStrategy = raw.userCustomStrategy as UserCustomStrategy;
  }
  if (Array.isArray(raw.backtestHistory)) {
    backtestHistory.length = 0;
    backtestHistory.push(...(raw.backtestHistory as BacktestResult[]).slice(0, 25));
  }
  if (raw.paperAccountState && typeof raw.paperAccountState === 'object') {
    persistedPaperAccountState = raw.paperAccountState as PaperAccountState;
  }
  if (typeof raw.legacyPaperMigratedToUserId === 'string') {
    legacyPaperMigratedToUserId = raw.legacyPaperMigratedToUserId || null;
  }
  if (Array.isArray(raw.paperStatesByUser)) {
    persistedPaperStatesByUser.clear();
    for (const [k, v] of raw.paperStatesByUser as Array<[string, PaperAccountState]>) {
      if (k && v && typeof v === 'object') persistedPaperStatesByUser.set(k, v);
    }
  }
  if (Array.isArray(raw.sentimentHistory)) {
    sentimentHistoryStore.clear();
    for (const [k, list] of raw.sentimentHistory as Array<[string, SentimentHistoryPoint[]]>) {
      if (k && Array.isArray(list)) sentimentHistoryStore.set(k, list.slice(-500));
    }
  }
  if (Array.isArray(raw.sentimentAlerts)) {
    sentimentAlerts.length = 0;
    sentimentAlerts.push(...(raw.sentimentAlerts as SentimentAlertRule[]).slice(0, 100));
  }
  if (Array.isArray(raw.auditLogs)) {
    auditLogs.length = 0;
    auditLogs.push(...(raw.auditLogs as AuditLogEntry[]).slice(0, 500));
  }
  if (raw.lastAuditSnapshot && typeof raw.lastAuditSnapshot === 'object') {
    lastAuditSnapshot = raw.lastAuditSnapshot as SelfAuditReport;
  }
  backfillMissingAhUids();
  flushStoreSync();
  return true;
}

export function getUserWorkspace(traderId: string): UserWorkspacePreferences | null {
  const existing = userWorkspaces.get(traderId);
  return existing ? { ...existing } : null;
}

export function mergeSaveUserWorkspace(
  traderId: string,
  patch: Partial<Omit<UserWorkspacePreferences, 'traderId' | 'updatedAt'>>
): UserWorkspacePreferences {
  const prev = userWorkspaces.get(traderId);
  const now = new Date().toISOString();
  const next: UserWorkspacePreferences = {
    traderId,
    themeMode: patch.themeMode === 'light' || patch.themeMode === 'dark' ? patch.themeMode : prev?.themeMode,
    activeTradingAccount:
      patch.activeTradingAccount === 'REAL' || patch.activeTradingAccount === 'DEMO'
        ? patch.activeTradingAccount
        : prev?.activeTradingAccount,
    indicators:
      patch.indicators && typeof patch.indicators === 'object'
        ? { ...(prev?.indicators || {}), ...patch.indicators }
        : prev?.indicators,
    indicatorSettings:
      patch.indicatorSettings && typeof patch.indicatorSettings === 'object'
        ? { ...(prev?.indicatorSettings || {}), ...patch.indicatorSettings }
        : prev?.indicatorSettings,
    chartSettings:
      patch.chartSettings && typeof patch.chartSettings === 'object'
        ? { ...(prev?.chartSettings || {}), ...patch.chartSettings }
        : prev?.chartSettings,
    voiceSettings:
      patch.voiceSettings && typeof patch.voiceSettings === 'object'
        ? { ...(prev?.voiceSettings || {}), ...patch.voiceSettings }
        : prev?.voiceSettings,
    defaultSymbol:
      typeof patch.defaultSymbol === 'string' && patch.defaultSymbol.trim()
        ? patch.defaultSymbol.trim().slice(0, 20)
        : prev?.defaultSymbol,
    defaultTimeframe:
      typeof patch.defaultTimeframe === 'string' && patch.defaultTimeframe.trim()
        ? patch.defaultTimeframe.trim().slice(0, 12)
        : prev?.defaultTimeframe,
    migratedFromLocalAt:
      typeof patch.migratedFromLocalAt === 'string'
        ? prev?.migratedFromLocalAt || patch.migratedFromLocalAt
        : prev?.migratedFromLocalAt,
    updatedAt: now,
  };
  userWorkspaces.set(traderId, next);
  schedulePersist();
  return { ...next };
}

export function saveSelfAuditSnapshot(report: SelfAuditReport): SelfAuditReport {
  lastAuditSnapshot = report;
  schedulePersist();
  return report;
}

export function getLatestSelfAuditSnapshot(): SelfAuditReport | null {
  return lastAuditSnapshot;
}

// ==========================================
// TRACK 3: AH UID, PROFILES, TRADERS FEED, OFFICIAL ADMIN & NOTIFICATIONS
// ==========================================

export function getOrAssignAhUid(traderId: string): string {
  const existing = traderAccounts.get(traderId);
  if (existing) {
    if (!existing.ahUid) {
      existing.ahUid = allocateUniqueAhUid();
      const member = vipMembers.get(traderId);
      if (member) member.ahUid = existing.ahUid;
      flushStoreSync();
    }
    return existing.ahUid;
  }
  const created = resolveOrCreateTraderAccount({ accountKey: traderId, displayName: 'AH Trader' });
  return created.ahUid || allocateUniqueAhUid();
}

export function isReservedOfficialName(name: string): boolean {
  const normalized = name.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return false;
  const officialNormalized = officialAdminProfile.displayName.trim().toLowerCase().replace(/\s+/g, ' ');
  if (normalized === officialNormalized) return true;
  return (
    normalized === 'official ah trading' ||
    normalized === 'ah trading official' ||
    normalized === 'ah trading admin' ||
    normalized === 'master admin' ||
    normalized === 'ah trading' ||
    normalized.includes('official ah trading')
  );
}

export function getOfficialAdminProfile(): OfficialAdminProfile {
  return { ...officialAdminProfile };
}

export function updateOfficialAdminProfile(
  patch: Partial<Pick<OfficialAdminProfile, 'displayName' | 'avatarUrl' | 'description' | 'badgeLabel'>>,
  adminActor: string
): OfficialAdminProfile {
  const now = new Date().toISOString();
  officialAdminProfile = {
    ...officialAdminProfile,
    ...(typeof patch.displayName === 'string' && patch.displayName.trim()
      ? { displayName: patch.displayName.trim().slice(0, 60) }
      : {}),
    ...(typeof patch.avatarUrl === 'string' ? { avatarUrl: patch.avatarUrl.trim().slice(0, 300) } : {}),
    ...(typeof patch.description === 'string'
      ? { description: patch.description.trim().slice(0, 400) }
      : {}),
    ...(typeof patch.badgeLabel === 'string' && patch.badgeLabel.trim()
      ? { badgeLabel: patch.badgeLabel.trim().slice(0, 40) }
      : {}),
    updatedAt: now,
    updatedBy: adminActor,
  };
  // Keep official admin posts synchronized with updated name & avatar
  for (const post of tradersPosts) {
    if (post.isOfficialAdmin) {
      post.authorName = officialAdminProfile.displayName;
      post.authorAvatarUrl = officialAdminProfile.avatarUrl || undefined;
      post.officialBadgeLabel = officialAdminProfile.badgeLabel;
    }
    for (const c of post.comments) {
      if (c.isOfficialAdmin) {
        c.authorName = officialAdminProfile.displayName;
        c.authorAvatarUrl = officialAdminProfile.avatarUrl || undefined;
      }
    }
  }
  schedulePersist();
  return getOfficialAdminProfile();
}

export function getUserProfile(traderId: string): UserProfileData {
  let acc = traderAccounts.get(traderId);
  if (!acc) {
    acc = resolveOrCreateTraderAccount({ accountKey: traderId, displayName: 'AH Trader' });
  }
  const ahUid = getOrAssignAhUid(acc.traderId);
  const meta = userProfiles.get(acc.traderId);
  const vip = getOrCreateVipMember(acc.traderId, acc.displayName, acc.email);
  return {
    traderId: acc.traderId,
    ahUid,
    displayName: acc.displayName || 'AH Trader',
    email: acc.email,
    bio: meta?.bio || '',
    avatarUrl: meta?.avatarUrl || '',
    vipStatus: vip.status,
    vipPlan: vip.plan,
    createdAt: acc.createdAt,
    lastLoginAt: acc.lastLoginAt,
    updatedAt: meta?.updatedAt || acc.lastLoginAt || acc.createdAt,
  };
}

export function updateUserProfile(
  traderId: string,
  patch: { displayName?: string; bio?: string }
): UserProfileData {
  const existingAcc = traderAccounts.get(traderId) || resolveOrCreateTraderAccount({ accountKey: traderId });
  const ahUid = getOrAssignAhUid(existingAcc.traderId);
  const now = new Date().toISOString();
  if (typeof patch.displayName === 'string' && patch.displayName.trim()) {
    const cleanName = patch.displayName.trim().slice(0, 80);
    existingAcc.displayName = cleanName;
    const member = vipMembers.get(existingAcc.traderId);
    if (member) member.displayName = cleanName;
    for (const post of tradersPosts) {
      if (!post.isOfficialAdmin && post.authorId === existingAcc.traderId) {
        post.authorName = cleanName;
      }
      for (const c of post.comments) {
        if (!c.isOfficialAdmin && c.authorId === existingAcc.traderId) {
          c.authorName = cleanName;
        }
      }
    }
  }
  const prevMeta = userProfiles.get(existingAcc.traderId) || { bio: '', avatarUrl: '', updatedAt: now };
  const nextMeta: StoredUserProfileMeta = {
    bio: typeof patch.bio === 'string' ? patch.bio.trim().slice(0, 320) : prevMeta.bio,
    avatarUrl: prevMeta.avatarUrl,
    ...(prevMeta.avatarDataUrl ? { avatarDataUrl: prevMeta.avatarDataUrl } : {}),
    updatedAt: now,
  };
  userProfiles.set(existingAcc.traderId, nextMeta);
  // Keep ahUid synchronized
  existingAcc.ahUid = ahUid;
  schedulePersist();
  return getUserProfile(existingAcc.traderId);
}

export function getPersistedUploadAvatarFallback(
  urlPath: string
): { mimeType: string; buffer: Buffer } | null {
  const cleanUrl = String(urlPath || '').trim();
  if (!cleanUrl.startsWith('/uploads/')) return null;
  for (const meta of userProfiles.values()) {
    if (meta.avatarUrl === cleanUrl && meta.avatarDataUrl) {
      const m = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(meta.avatarDataUrl);
      if (m) {
        try {
          const buffer = Buffer.from(m[2], 'base64');
          if (buffer.length > 0) {
            return {
              mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(),
              buffer,
            };
          }
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function updateUserAvatarUrl(
  traderId: string,
  avatarUrl: string,
  avatarDataUrl?: string
): { profile: UserProfileData; previousAvatarUrl: string } {
  const acc = traderAccounts.get(traderId) || resolveOrCreateTraderAccount({ accountKey: traderId });
  const now = new Date().toISOString();
  const prevMeta = userProfiles.get(acc.traderId) || { bio: '', avatarUrl: '', updatedAt: now };
  const previousAvatarUrl = prevMeta.avatarUrl;
  const cleanAvatarUrl = avatarUrl.trim().slice(0, 300);
  const validDataUrl =
    cleanAvatarUrl &&
    typeof avatarDataUrl === 'string' &&
    avatarDataUrl.length <= 350_000 &&
    /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(avatarDataUrl)
      ? avatarDataUrl
      : undefined;
  userProfiles.set(acc.traderId, {
    bio: prevMeta.bio,
    avatarUrl: cleanAvatarUrl,
    ...(validDataUrl ? { avatarDataUrl: validDataUrl } : {}),
    updatedAt: now,
  });
  for (const post of tradersPosts) {
    if (!post.isOfficialAdmin && post.authorId === acc.traderId) {
      post.authorAvatarUrl = cleanAvatarUrl || undefined;
    }
    for (const c of post.comments) {
      if (!c.isOfficialAdmin && c.authorId === acc.traderId) {
        c.authorAvatarUrl = cleanAvatarUrl || undefined;
      }
    }
  }
  flushStoreSync();
  return { profile: getUserProfile(acc.traderId), previousAvatarUrl };
}

export function clearUserAvatarUrl(traderId: string): { profile: UserProfileData; removedUrl: string } {
  return (() => {
    const res = updateUserAvatarUrl(traderId, '');
    return { profile: res.profile, removedUrl: res.previousAvatarUrl };
  })();
}

export function registerTradersMedia(input: {
  ownerId: string;
  filename: string;
  kind?: TradersMediaKind;
  mimeType: string;
  sizeBytes: number;
  durationSec?: number;
  url: string;
  postId?: string;
}): TradersMediaRecord {
  const ownerUid = getOrAssignAhUid(input.ownerId);
  const resolvedKind: TradersMediaKind =
    input.kind ||
    (input.mimeType.startsWith('video/')
      ? 'video'
      : input.mimeType.startsWith('audio/')
      ? 'audio'
      : 'image');
  const record: TradersMediaRecord = {
    id: crypto.randomUUID(),
    ownerId: input.ownerId,
    ownerUid,
    postId: input.postId,
    kind: resolvedKind,
    filename: input.filename,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    ...(typeof input.durationSec === 'number' && Number.isFinite(input.durationSec)
      ? { durationSec: Math.max(1, Math.round(input.durationSec)) }
      : {}),
    url: input.url,
    createdAt: new Date().toISOString(),
  };
  tradersMedia.unshift(record);
  if (tradersMedia.length > 800) tradersMedia.pop();
  schedulePersist();
  return { ...record };
}

export function getTradersMediaById(mediaId: string): TradersMediaRecord | null {
  const found = tradersMedia.find((m) => m.id === mediaId);
  return found ? { ...found } : null;
}

export function listTradersMediaForUser(traderId: string): TradersMediaRecord[] {
  return tradersMedia.filter((m) => m.ownerId === traderId).map((m) => ({ ...m }));
}

export function deleteTradersMediaById(mediaId: string): TradersMediaRecord | null {
  const idx = tradersMedia.findIndex((m) => m.id === mediaId);
  if (idx === -1) return null;
  const [removed] = tradersMedia.splice(idx, 1);
  // Clear matching media references on any post
  for (const p of tradersPosts) {
    let changed = false;
    if (p.mediaId === mediaId || p.imageUrl === removed.url) {
      p.imageUrl = undefined;
      p.mediaId = undefined;
      p.imageMimeType = undefined;
      changed = true;
    }
    if (Array.isArray(p.mediaItems) && p.mediaItems.length > 0) {
      const next = p.mediaItems.filter((item) => item.id !== mediaId && item.url !== removed.url);
      if (next.length !== p.mediaItems.length) {
        p.mediaItems = next;
        changed = true;
      }
    }
    if (changed) {
      p.updatedAt = new Date().toISOString();
    }
  }
  schedulePersist();
  return { ...removed };
}

function serializeTradersPost(p: TradersPost): TradersPost {
  const mediaItems = Array.isArray(p.mediaItems)
    ? p.mediaItems.map((m) => ({ ...m }))
    : p.imageUrl
    ? [
        {
          id: p.mediaId,
          url: p.imageUrl,
          kind: 'image' as const,
          mimeType: p.imageMimeType,
        },
      ]
    : undefined;
  return {
    ...p,
    ...(mediaItems ? { mediaItems } : {}),
    viewCount: typeof p.viewCount === 'number' && Number.isFinite(p.viewCount) ? p.viewCount : 0,
    shareCount: typeof p.shareCount === 'number' && Number.isFinite(p.shareCount) ? p.shareCount : 0,
    isEdited: Boolean(p.isEdited),
    likes: [...p.likes],
    comments: p.comments.map((c) => ({ ...c })),
  };
}

export function listTradersPosts(): TradersPost[] {
  return [...tradersPosts]
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    })
    .map(serializeTradersPost);
}

export function getTradersPostById(postId: string): TradersPost | null {
  const p = tradersPosts.find((item) => item.id === postId);
  return p ? serializeTradersPost(p) : null;
}

export function listTradersPostsByUser(traderId: string): TradersPost[] {
  return tradersPosts
    .filter((p) => p.authorId === traderId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map(serializeTradersPost);
}

export function listLikesByUser(traderId: string): Array<{
  postId: string;
  postAuthorUid: string;
  postAuthorName: string;
  postSnippet: string;
  postCreatedAt: string;
}> {
  return tradersPosts
    .filter((p) => p.likes.includes(traderId))
    .map((p) => ({
      postId: p.id,
      postAuthorUid: p.authorUid,
      postAuthorName: p.authorName,
      postSnippet: (p.title ? `${p.title}: ` : '') + p.text.slice(0, 120),
      postCreatedAt: p.createdAt,
    }));
}

export function listCommentsByUser(
  traderId: string
): Array<TradersPostComment & { postSnippet: string; postAuthorName: string }> {
  const results: Array<TradersPostComment & { postSnippet: string; postAuthorName: string }> = [];
  for (const p of tradersPosts) {
    for (const c of p.comments) {
      if (c.authorId === traderId) {
        results.push({
          ...c,
          postSnippet: (p.title ? `${p.title}: ` : '') + p.text.slice(0, 100),
          postAuthorName: p.authorName,
        });
      }
    }
  }
  return results.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function findExistingSharedTradePost(
  authorId: string,
  tradeId: string,
  isClosed: boolean
): TradersPost | null {
  const existing = tradersPosts.find(
    (p) =>
      p.authorId === authorId &&
      p.sharedTrade &&
      p.sharedTrade.tradeId === tradeId &&
      Boolean(p.sharedTrade.isClosed) === Boolean(isClosed)
  );
  return existing ? serializeTradersPost(existing) : null;
}

export function createTradersPost(input: {
  authorId: string;
  isOfficialAdmin?: boolean;
  category?: TradersPostCategory;
  announcementCategory?: SyncedAnnouncementCategory;
  announcementId?: string;
  title?: string;
  text: string;
  imageUrl?: string;
  mediaId?: string;
  imageMimeType?: string;
  mediaItems?: TradersPostMediaItem[];
  sharedTrade?: SharedTradeAttachment;
  pinned?: boolean;
}): TradersPost {
  const now = new Date().toISOString();
  const isOfficial = Boolean(input.isOfficialAdmin);
  const profile = isOfficial ? null : getUserProfile(input.authorId);
  const cleanMediaItems: TradersPostMediaItem[] = Array.isArray(input.mediaItems)
    ? input.mediaItems
        .filter((m) => m && typeof m.url === 'string' && m.url.trim().length > 0)
        .slice(0, 10)
        .map((m) => ({ ...m, url: m.url.trim().slice(0, 300) }))
    : [];
  const firstImage = cleanMediaItems.find((m) => m.kind === 'image');
  const resolvedImageUrl = (input.imageUrl || firstImage?.url || '').trim().slice(0, 300) || undefined;
  const resolvedMediaId = input.mediaId || firstImage?.id;
  const resolvedMime = input.imageMimeType || firstImage?.mimeType;

  const post: TradersPost = {
    id: crypto.randomUUID(),
    authorId: isOfficial ? 'OFFICIAL_AH_ADMIN' : input.authorId,
    authorUid: isOfficial ? 'AH-OFFICIAL' : profile!.ahUid,
    authorName: isOfficial ? officialAdminProfile.displayName : profile!.displayName,
    authorAvatarUrl: isOfficial
      ? officialAdminProfile.avatarUrl || undefined
      : profile!.avatarUrl || undefined,
    isOfficialAdmin: isOfficial,
    officialBadgeLabel: isOfficial ? officialAdminProfile.badgeLabel : undefined,
    category: input.category || 'DISCUSSION',
    ...(input.announcementCategory ? { announcementCategory: input.announcementCategory } : {}),
    ...(input.announcementId ? { announcementId: input.announcementId } : {}),
    ...(input.title ? { title: input.title.trim().slice(0, 140) } : {}),
    text: input.text.trim().slice(0, 4000),
    ...(resolvedImageUrl ? { imageUrl: resolvedImageUrl } : {}),
    ...(resolvedMediaId ? { mediaId: resolvedMediaId } : {}),
    ...(resolvedMime ? { imageMimeType: resolvedMime } : {}),
    ...(cleanMediaItems.length > 0 ? { mediaItems: cleanMediaItems } : {}),
    ...(input.sharedTrade ? { sharedTrade: input.sharedTrade } : {}),
    pinned: Boolean(input.pinned),
    likes: [],
    comments: [],
    viewCount: 0,
    shareCount: 0,
    isEdited: false,
    createdAt: now,
    updatedAt: now,
  };
  for (const item of cleanMediaItems) {
    if (item.id) {
      const m = tradersMedia.find((rec) => rec.id === item.id);
      if (m) m.postId = post.id;
    }
  }
  if (resolvedMediaId) {
    const m = tradersMedia.find((item) => item.id === resolvedMediaId);
    if (m) m.postId = post.id;
  }
  tradersPosts.unshift(post);
  if (tradersPosts.length > 500) tradersPosts.pop();
  schedulePersist();
  return getTradersPostById(post.id)!;
}

export function updateTradersPost(
  postId: string,
  patch: {
    title?: string | null;
    text?: string;
    category?: TradersPostCategory;
    mediaItems?: TradersPostMediaItem[] | null;
  }
): { post: TradersPost; removedMedia: Array<{ id?: string; url: string }> } | null {
  const post = tradersPosts.find((p) => p.id === postId);
  if (!post) return null;

  const prevMedia: Array<{ id?: string; url: string }> = [];
  if (Array.isArray(post.mediaItems)) {
    for (const m of post.mediaItems) prevMedia.push({ id: m.id, url: m.url });
  } else if (post.imageUrl) {
    prevMedia.push({ id: post.mediaId, url: post.imageUrl });
  }

  if (patch.title !== undefined) {
    const trimmedTitle = (patch.title || '').trim().slice(0, 140);
    post.title = trimmedTitle || undefined;
  }
  if (patch.text !== undefined) {
    post.text = patch.text.trim().slice(0, 4000);
  }
  if (patch.category !== undefined) {
    post.category = patch.category;
  }

  const removedMedia: Array<{ id?: string; url: string }> = [];
  if (patch.mediaItems !== undefined) {
    const nextMedia = Array.isArray(patch.mediaItems)
      ? patch.mediaItems
          .filter((m) => m && typeof m.url === 'string' && m.url.trim().length > 0)
          .slice(0, 10)
          .map((m) => ({ ...m, url: m.url.trim().slice(0, 300) }))
      : [];
    const keptUrls = new Set(nextMedia.map((m) => m.url));
    for (const old of prevMedia) {
      if (!keptUrls.has(old.url)) {
        removedMedia.push(old);
      }
    }
    post.mediaItems = nextMedia.length > 0 ? nextMedia : undefined;
    const firstImg = nextMedia.find((m) => m.kind === 'image');
    post.imageUrl = firstImg?.url;
    post.mediaId = firstImg?.id;
    post.imageMimeType = firstImg?.mimeType;
    for (const item of nextMedia) {
      if (item.id) {
        const rec = tradersMedia.find((r) => r.id === item.id);
        if (rec) rec.postId = post.id;
      }
    }
  }

  const now = new Date().toISOString();
  post.isEdited = true;
  post.editedAt = now;
  post.updatedAt = now;
  schedulePersist();
  return { post: serializeTradersPost(post), removedMedia };
}

export function upsertAnnouncementTradersPost(input: {
  announcementId: string;
  title: string;
  text: string;
  category: SyncedAnnouncementCategory;
  pinned: boolean;
  imageUrl?: string | null;
}): TradersPost {
  const existing = tradersPosts.find((p) => p.announcementId === input.announcementId);
  const now = new Date().toISOString();
  if (existing) {
    existing.title = input.title.trim().slice(0, 140);
    existing.text = input.text.trim().slice(0, 4000);
    existing.announcementCategory = input.category;
    existing.pinned = input.pinned;
    if (input.imageUrl !== undefined) {
      existing.imageUrl = input.imageUrl ? input.imageUrl.trim().slice(0, 300) : undefined;
    }
    existing.authorName = officialAdminProfile.displayName;
    existing.authorAvatarUrl = officialAdminProfile.avatarUrl || undefined;
    existing.officialBadgeLabel = officialAdminProfile.badgeLabel;
    existing.updatedAt = now;
    schedulePersist();
    return getTradersPostById(existing.id)!;
  }
  return createTradersPost({
    authorId: 'OFFICIAL_AH_ADMIN',
    isOfficialAdmin: true,
    category: 'ANNOUNCEMENT',
    announcementCategory: input.category,
    announcementId: input.announcementId,
    title: input.title,
    text: input.text,
    ...(input.imageUrl ? { imageUrl: input.imageUrl.trim().slice(0, 300) } : {}),
    pinned: input.pinned,
  });
}

export function deleteTradersPostByAnnouncementId(announcementId: string): string | null {
  const idx = tradersPosts.findIndex((p) => p.announcementId === announcementId);
  if (idx === -1) return null;
  const [removed] = tradersPosts.splice(idx, 1);
  schedulePersist();
  return removed.id;
}

export function toggleTradersPostLike(postId: string, traderId: string): TradersPost | null {
  const post = tradersPosts.find((p) => p.id === postId);
  if (!post) return null;
  if (post.likes.includes(traderId)) {
    post.likes = post.likes.filter((id) => id !== traderId);
  } else {
    post.likes = [...post.likes, traderId];
  }
  post.updatedAt = new Date().toISOString();
  schedulePersist();
  return getTradersPostById(post.id);
}

export function recordTradersPostView(input: {
  postId: string;
  viewerId: string;
  dwellMs: number;
  mediaKind?: 'image' | 'video' | 'audio' | 'text';
}): { post: TradersPost; incremented: boolean } | null {
  const post = tradersPosts.find((p) => p.id === input.postId);
  if (!post) return null;
  const minDwell = input.mediaKind === 'video' ? 1800 : 1200;
  if (!Number.isFinite(input.dwellMs) || input.dwellMs < minDwell) {
    return { post: serializeTradersPost(post), incremented: false };
  }
  // Hash viewer identity so viewer logs never expose private user identifiers
  const viewerHash = crypto
    .createHash('sha256')
    .update(`ah-view:${input.postId}:${input.viewerId}`)
    .digest('hex')
    .slice(0, 24);
  const key = `${input.postId}:${viewerHash}`;
  const now = Date.now();
  const prevTs = tradersPostViewLog.get(key) || 0;
  const COOLDOWN_MS = 12 * 3600_000;
  if (now - prevTs < COOLDOWN_MS) {
    return { post: serializeTradersPost(post), incremented: false };
  }
  tradersPostViewLog.set(key, now);
  post.viewCount = (typeof post.viewCount === 'number' ? post.viewCount : 0) + 1;
  schedulePersist();
  return { post: serializeTradersPost(post), incremented: true };
}

export function recordTradersPostShare(postId: string): TradersPost | null {
  const post = tradersPosts.find((p) => p.id === postId);
  if (!post) return null;
  post.shareCount = (typeof post.shareCount === 'number' ? post.shareCount : 0) + 1;
  schedulePersist();
  return serializeTradersPost(post);
}

export function toggleFollowTrader(
  followerId: string,
  targetTraderId: string
): {
  isFollowing: boolean;
  followersCount: number;
  followingCount: number;
  targetFollowersCount: number;
} {
  if (!followerId || !targetTraderId) {
    throw new Error('Valid user IDs are required to follow.');
  }
  if (followerId === targetTraderId) {
    throw new Error('You cannot follow your own trader profile.');
  }
  const existingIdx = traderFollows.findIndex(
    (f) => f.followerId === followerId && f.followingId === targetTraderId
  );
  let isFollowing = false;
  if (existingIdx >= 0) {
    traderFollows.splice(existingIdx, 1);
    isFollowing = false;
  } else {
    traderFollows.push({
      followerId,
      followingId: targetTraderId,
      createdAt: new Date().toISOString(),
    });
    isFollowing = true;
  }
  schedulePersist();
  return {
    isFollowing,
    followersCount: traderFollows.filter((f) => f.followingId === followerId).length,
    followingCount: traderFollows.filter((f) => f.followerId === followerId).length,
    targetFollowersCount: traderFollows.filter((f) => f.followingId === targetTraderId).length,
  };
}

function summarizeSocialUser(userId: string, viewerId?: string): TraderSocialUserSummary {
  if (userId === 'OFFICIAL_AH_ADMIN') {
    return {
      traderId: 'OFFICIAL_AH_ADMIN',
      ahUid: 'AH-OFFICIAL',
      displayName: officialAdminProfile.displayName,
      avatarUrl: officialAdminProfile.avatarUrl || undefined,
      bio: officialAdminProfile.description,
      vipPlan: 'OFFICIAL',
      isOfficialAdmin: true,
      followersCount: traderFollows.filter((f) => f.followingId === 'OFFICIAL_AH_ADMIN').length,
      followingCount: traderFollows.filter((f) => f.followerId === 'OFFICIAL_AH_ADMIN').length,
      isFollowing: viewerId
        ? traderFollows.some((f) => f.followerId === viewerId && f.followingId === 'OFFICIAL_AH_ADMIN')
        : false,
    };
  }
  const prof = getUserProfile(userId);
  return {
    traderId: prof.traderId,
    ahUid: prof.ahUid,
    displayName: prof.displayName,
    avatarUrl: prof.avatarUrl || undefined,
    bio: prof.bio || undefined,
    vipPlan: prof.vipPlan,
    isOfficialAdmin: false,
    followersCount: traderFollows.filter((f) => f.followingId === prof.traderId).length,
    followingCount: traderFollows.filter((f) => f.followerId === prof.traderId).length,
    isFollowing: viewerId
      ? traderFollows.some((f) => f.followerId === viewerId && f.followingId === prof.traderId)
      : false,
  };
}

export function getMyTradersAnalytics(traderId: string): TraderAnalyticsSummary {
  const userSummary = summarizeSocialUser(traderId, traderId);
  const myPosts = tradersPosts.filter((p) => p.authorId === traderId);
  const totalViews = myPosts.reduce((sum, p) => sum + (p.viewCount || 0), 0);
  const totalLikes = myPosts.reduce((sum, p) => sum + p.likes.length, 0);
  const totalComments = myPosts.reduce((sum, p) => sum + p.comments.length, 0);
  const totalShares = myPosts.reduce((sum, p) => sum + (p.shareCount || 0), 0);
  return {
    traderId: userSummary.traderId,
    ahUid: userSummary.ahUid,
    displayName: userSummary.displayName,
    avatarUrl: userSummary.avatarUrl,
    bio: userSummary.bio,
    followersCount: userSummary.followersCount,
    followingCount: userSummary.followingCount,
    totalViews,
    totalLikes,
    totalComments,
    totalShares,
    postsCount: myPosts.length,
  };
}

export function getTraderSocialProfile(targetTraderId: string, viewerId: string): TraderSocialProfile {
  const summary = summarizeSocialUser(targetTraderId, viewerId);
  const posts = listTradersPostsByUser(targetTraderId);
  const totalViews = posts.reduce((sum, p) => sum + (p.viewCount || 0), 0);
  const totalLikes = posts.reduce((sum, p) => sum + p.likes.length, 0);
  const totalComments = posts.reduce((sum, p) => sum + p.comments.length, 0);
  const totalShares = posts.reduce((sum, p) => sum + (p.shareCount || 0), 0);
  const followers = traderFollows
    .filter((f) => f.followingId === targetTraderId)
    .slice(0, 200)
    .map((f) => summarizeSocialUser(f.followerId, viewerId));
  const following = traderFollows
    .filter((f) => f.followerId === targetTraderId)
    .slice(0, 200)
    .map((f) => summarizeSocialUser(f.followingId, viewerId));

  return {
    traderId: summary.traderId,
    ahUid: summary.ahUid,
    displayName: summary.displayName,
    avatarUrl: summary.avatarUrl,
    bio: summary.bio,
    followersCount: followers.length,
    followingCount: following.length,
    totalViews,
    totalLikes,
    totalComments,
    totalShares,
    postsCount: posts.length,
    isFollowing: Boolean(summary.isFollowing),
    canFollow: Boolean(viewerId && viewerId !== targetTraderId),
    isOwnProfile: viewerId === targetTraderId,
    posts,
    followers,
    following,
  };
}

export function addTradersPostComment(input: {
  postId: string;
  authorId: string;
  isOfficialAdmin?: boolean;
  text: string;
}): { post: TradersPost; comment: TradersPostComment } | null {
  const post = tradersPosts.find((p) => p.id === input.postId);
  if (!post) return null;
  const isOfficial = Boolean(input.isOfficialAdmin);
  const profile = isOfficial ? null : getUserProfile(input.authorId);
  const comment: TradersPostComment = {
    id: crypto.randomUUID(),
    postId: post.id,
    authorId: isOfficial ? 'OFFICIAL_AH_ADMIN' : input.authorId,
    authorUid: isOfficial ? 'AH-OFFICIAL' : profile!.ahUid,
    authorName: isOfficial ? officialAdminProfile.displayName : profile!.displayName,
    authorAvatarUrl: isOfficial
      ? officialAdminProfile.avatarUrl || undefined
      : profile!.avatarUrl || undefined,
    isOfficialAdmin: isOfficial,
    text: input.text.trim().slice(0, 1200),
    createdAt: new Date().toISOString(),
  };
  post.comments.push(comment);
  post.updatedAt = comment.createdAt;
  schedulePersist();
  return { post: getTradersPostById(post.id)!, comment: { ...comment } };
}

export function deleteTradersPostComment(postId: string, commentId: string): { post: TradersPost; removed: TradersPostComment } | null {
  const post = tradersPosts.find((p) => p.id === postId);
  if (!post) return null;
  const idx = post.comments.findIndex((c) => c.id === commentId);
  if (idx === -1) return null;
  const [removed] = post.comments.splice(idx, 1);
  post.updatedAt = new Date().toISOString();
  schedulePersist();
  return { post: getTradersPostById(post.id)!, removed: { ...removed } };
}

export function toggleTradersPostPin(postId: string): TradersPost | null {
  const post = tradersPosts.find((p) => p.id === postId);
  if (!post) return null;
  post.pinned = !post.pinned;
  post.updatedAt = new Date().toISOString();
  schedulePersist();
  return getTradersPostById(post.id);
}

export function deleteTradersPost(postId: string): TradersPost | null {
  const idx = tradersPosts.findIndex((p) => p.id === postId);
  if (idx === -1) return null;
  const [removed] = tradersPosts.splice(idx, 1);
  schedulePersist();
  return serializeTradersPost(removed);
}

export function createSyncedUserNotifications(input: {
  announcementId: string;
  title: string;
  detail: string;
  category: SyncedAnnouncementCategory;
  severity: 'INFO' | 'GOLD' | 'WARNING' | 'CRITICAL';
  targetAudience: 'ALL' | 'FREE' | 'PAID' | 'VIP';
  deepLinkUrl: string;
  imageUrl?: string;
}): UserNotificationRecord[] {
  const level: UserNotificationRecord['level'] =
    input.severity === 'CRITICAL' || input.severity === 'WARNING'
      ? 'warning'
      : input.severity === 'GOLD'
      ? 'success'
      : 'info';
  const now = new Date().toISOString();
  const createdList: UserNotificationRecord[] = [];
  for (const acc of traderAccounts.values()) {
    const vip = vipMembers.get(acc.traderId);
    const isPaidOrVip = Boolean(vip && vip.status === 'active' && vip.plan !== 'FREE');
    if (input.targetAudience === 'PAID' || input.targetAudience === 'VIP') {
      if (!isPaidOrVip) continue;
    } else if (input.targetAudience === 'FREE') {
      if (isPaidOrVip) continue;
    }
    const rec: UserNotificationRecord = {
      id: crypto.randomUUID(),
      traderId: acc.traderId,
      announcementId: input.announcementId,
      title: input.title,
      detail: input.detail,
      category: input.category,
      level,
      ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}),
      deepLinkUrl: input.deepLinkUrl,
      read: false,
      clicked: false,
      createdAt: now,
    };
    userNotifications.unshift(rec);
    createdList.push(rec);
  }
  if (userNotifications.length > 4000) {
    userNotifications.length = 4000;
  }
  schedulePersist();
  return createdList;
}

export function updateNotificationsForAnnouncement(
  announcementId: string,
  patch: { title?: string; detail?: string; category?: SyncedAnnouncementCategory; imageUrl?: string | null }
): number {
  let count = 0;
  for (const n of userNotifications) {
    if (n.announcementId === announcementId) {
      if (patch.title) n.title = patch.title;
      if (patch.detail) n.detail = patch.detail;
      if (patch.category) n.category = patch.category;
      if (patch.imageUrl !== undefined) {
        n.imageUrl = patch.imageUrl || undefined;
      }
      count += 1;
    }
  }
  if (count > 0) schedulePersist();
  return count;
}

export function deleteNotificationsForAnnouncement(announcementId: string): number {
  let removed = 0;
  for (let i = userNotifications.length - 1; i >= 0; i -= 1) {
    if (userNotifications[i].announcementId === announcementId) {
      userNotifications.splice(i, 1);
      removed += 1;
    }
  }
  if (removed > 0) schedulePersist();
  return removed;
}

export function listNotificationsForUser(traderId: string): UserNotificationRecord[] {
  return userNotifications
    .filter((n) => n.traderId === traderId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 120)
    .map((n) => ({ ...n }));
}

export function markNotificationRead(notificationId: string, traderId: string): UserNotificationRecord | null {
  const n = userNotifications.find((item) => item.id === notificationId && item.traderId === traderId);
  if (!n) return null;
  if (!n.read) {
    n.read = true;
    n.readAt = new Date().toISOString();
    schedulePersist();
  }
  return { ...n };
}

export function markNotificationClicked(notificationId: string, traderId: string): UserNotificationRecord | null {
  const n = userNotifications.find((item) => item.id === notificationId && item.traderId === traderId);
  if (!n) return null;
  const now = new Date().toISOString();
  n.read = true;
  if (!n.readAt) n.readAt = now;
  n.clicked = true;
  if (!n.clickedAt) n.clickedAt = now;
  schedulePersist();
  return { ...n };
}

export function markAllNotificationsReadForUser(traderId: string): number {
  let count = 0;
  const now = new Date().toISOString();
  for (const n of userNotifications) {
    if (n.traderId === traderId && !n.read) {
      n.read = true;
      n.readAt = now;
      count += 1;
    }
  }
  if (count > 0) schedulePersist();
  return count;
}

export function clearNotificationsForUser(traderId: string): number {
  let count = 0;
  for (let i = userNotifications.length - 1; i >= 0; i -= 1) {
    if (userNotifications[i].traderId === traderId) {
      userNotifications.splice(i, 1);
      count += 1;
    }
  }
  if (count > 0) schedulePersist();
  return count;
}

export function getAnnouncementEngagementStats(announcementId: string): {
  deliveredCount: number;
  readCount: number;
  clickedCount: number;
} {
  let deliveredCount = 0;
  let readCount = 0;
  let clickedCount = 0;
  for (const n of userNotifications) {
    if (n.announcementId === announcementId) {
      deliveredCount += 1;
      if (n.read) readCount += 1;
      if (n.clicked) clickedCount += 1;
    }
  }
  return { deliveredCount, readCount, clickedCount };
}

export function getSafeUserActivityForInspector(traderId: string): {
  ahUid: string;
  traderId: string;
  accountKeyMasked: string;
  firebaseLinked: boolean;
  hasActiveSession: boolean;
  createdAt: string;
  lastLoginAt: string;
  recentAuditEvents: AuditLogEntry[];
} {
  const acc = traderAccounts.get(traderId) || resolveOrCreateTraderAccount({ accountKey: traderId });
  const ahUid = getOrAssignAhUid(acc.traderId);
  const activeSessions = new Set(listActiveRememberSessionTraders());
  const recentAuditEvents = auditLogs
    .filter(
      (a) =>
        a.target === acc.traderId ||
        a.target === ahUid ||
        a.targetUserUid === ahUid ||
        a.actor === acc.traderId
    )
    .slice(0, 30);
  return {
    ahUid,
    traderId: acc.traderId,
    accountKeyMasked: maskSecretKey(acc.accountKey || acc.traderId),
    firebaseLinked: Boolean(acc.firebaseUid),
    hasActiveSession: activeSessions.has(acc.traderId),
    createdAt: acc.createdAt,
    lastLoginAt: acc.lastLoginAt,
    recentAuditEvents,
  };
}

export function findTraderAccountByAhUid(ahUid: string): TraderAccountRecord | undefined {
  const clean = String(ahUid || '').trim().toUpperCase();
  if (!clean) return undefined;
  for (const acc of traderAccounts.values()) {
    if (acc.ahUid && acc.ahUid.toUpperCase() === clean) return acc;
  }
  return undefined;
}

export function updateTraderAccountEmail(
  traderId: string,
  newEmail: string
): TraderAccountRecord | undefined {
  const acc = traderAccounts.get(traderId);
  if (!acc) return undefined;
  const cleanEmail = String(newEmail || '').trim().toLowerCase().slice(0, 160);
  if (!cleanEmail) return undefined;
  acc.email = cleanEmail;
  const member = vipMembers.get(traderId);
  if (member) {
    member.email = cleanEmail;
  }
  flushStoreSync();
  return { ...acc };
}

export function updateTraderLastLogin(traderId: string): void {
  const acc = traderAccounts.get(traderId);
  if (!acc) return;
  acc.lastLoginAt = new Date().toISOString();
  schedulePersist();
}


