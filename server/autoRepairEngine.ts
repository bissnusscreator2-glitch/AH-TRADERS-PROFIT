import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeAiSecretText } from './aiProviders.ts';
import type {
  AdminRepairNotification,
  ApiHealthProbeRow,
  AutoRepairCounts,
  AutoRepairSettings,
  AutoRepairStatus,
  GlobalErrorCategory,
  RepairBackupSnapshot,
  SafeProposedPatch,
  SelfHealingErrorRecord,
} from '../src/types/autoRepair.ts';

const PROJECT_ROOT = path.resolve(process.cwd());
const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(PROJECT_ROOT, '.data'));
const STORE_PATH = path.join(DATA_DIR, 'auto_repair_store.json');
const BACKUPS_DIR = path.join(DATA_DIR, 'auto_repair_backups');

const ALLOWED_PATCH_ROOTS = [
  path.resolve(PROJECT_ROOT, 'src'),
  path.resolve(PROJECT_ROOT, 'server'),
];

// Hard safety boundary: NEVER auto-modify financial execution, risk settings, balances, SL/TP, credentials, or rules
const PROTECTED_FILE_PATTERNS: RegExp[] = [
  /^\.env/i,
  /firestore\.rules$/i,
  /package(-lock)?\.json$/i,
  /tsconfig.*\.json$/i,
  /^server\/auth\.ts$/i,
  /^server\/store\.ts$/i,
  /^server\/paperTradingEngine\.ts$/i,
  /^server\/institutionalEngine\.ts$/i,
  /^server\/aiProviders\.ts$/i,
  /^server\/lockAiConfigStore\.ts$/i,
  /^server\/autoRepairEngine\.ts$/i,
  /^server\/autoRepairRoutes\.ts$/i,
  /^server\/aiReliabilityStore\.ts$/i,
  /^server\/mediaUpload\.ts$/i,
  /^firebase/i,
];

const FINANCIAL_SENSITIVE_CODE_PATTERN =
  /\b(apiKey|api_key|secret|GEMINI_API_KEY|GOOGLE_API_KEY|OPENAI_API_KEY|stopLoss|stop_loss|takeProfit|take_profit|positionSize|orderSize|riskPct|leverage|accountBalance|balance|closePosition|closePaperPosition|placeManualPaperOrder|permissions|adminRole|passwordHash)\b/i;

const DANGEROUS_PATCH_CODE_PATTERN =
  /\b(eval\s*\(|new\s+Function\s*\(|child_process|execSync\s*\(|spawn\s*\(|innerHTML|outerHTML|dangerouslySetInnerHTML|document\.write|unlinkSync|rmSync|process\.env\[|process\.exit)\b/i;

const PROTECTED_RULES_SUMMARY = [
  'Live trading risk settings, account balances, and position sizes cannot be auto-modified.',
  'Stop losses, take profits, open positions, and live order execution logic require explicit Admin approval.',
  'API keys, credentials, environment files, authentication, and permissions are strictly blocked from automatic edits.',
  'Every patch requires a server-side backup snapshot and must pass TypeScript verification (tsc --noEmit) or it is automatically rolled back.',
  'Existing open positions are never closed automatically to resolve software errors.',
  'Gemini performs at most one automatic repair attempt per unique error cause to prevent infinite loops.',
];

interface DiskState {
  settings: AutoRepairSettings;
  records: SelfHealingErrorRecord[];
  backups: RepairBackupSnapshot[];
  notifications: AdminRepairNotification[];
  lastTypeCheck: {
    ranAt: string | null;
    ok: boolean | null;
    errorCount: number;
    output: string;
  };
}

const DEFAULT_SETTINGS: AutoRepairSettings = {
  autoDiagnoseEnabled: true,
  autoApplySafePatches: false, // Safe-by-default: Admin approves patches unless explicitly enabled for non-financial code
  tradingExecutionPaused: false,
  tradingPauseReason: null,
  tradingPausedAt: null,
  maxAutoAttemptsPerCause: 1,
};

let state: DiskState = loadState();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let isInsideRepairLoop = false;
let diagnosisQueueRunning = false;
const pendingDiagnosisIds: string[] = [];

type AutoRepairBroadcastHook = (event: { type: string; payload: unknown }) => void;
let broadcastHook: AutoRepairBroadcastHook | null = null;

type DiagnosisRunner = (params: {
  record: SelfHealingErrorRecord;
  codeContext: string;
}) => Promise<{
  mode: 'LIVE_AI' | 'UNAVAILABLE';
  modelUsed: string;
  rootCause: string;
  suggestedSolution: string;
  manualInstructions: string;
  canAutoFix: boolean;
  confidence: number;
  proposedPatch?: {
    filePath: string;
    targetSnippet: string;
    replacementSnippet: string;
    rationale: string;
  } | null;
  unavailableReason?: string;
}>;
let aiDiagnosisRunner: DiagnosisRunner | null = null;

export function setAutoRepairBroadcastHook(hook: AutoRepairBroadcastHook | null): void {
  broadcastHook = hook;
}

export function setAutoRepairDiagnosisRunner(runner: DiagnosisRunner | null): void {
  aiDiagnosisRunner = runner;
}

function nowIso(): string {
  return new Date().toISOString();
}

function ensureDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

function loadState(): DiskState {
  try {
    ensureDirs();
    if (!fs.existsSync(STORE_PATH)) {
      return {
        settings: { ...DEFAULT_SETTINGS },
        records: [],
        backups: [],
        notifications: [],
        lastTypeCheck: { ranAt: null, ok: null, errorCount: 0, output: '' },
      };
    }
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<DiskState>;
    return {
      settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
      records: Array.isArray(raw.records) ? raw.records.slice(0, 250) : [],
      backups: Array.isArray(raw.backups) ? raw.backups.slice(0, 120) : [],
      notifications: Array.isArray(raw.notifications) ? raw.notifications.slice(0, 80) : [],
      lastTypeCheck: raw.lastTypeCheck || { ranAt: null, ok: null, errorCount: 0, output: '' },
    };
  } catch {
    return {
      settings: { ...DEFAULT_SETTINGS },
      records: [],
      backups: [],
      notifications: [],
      lastTypeCheck: { ranAt: null, ok: null, errorCount: 0, output: '' },
    };
  }
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushAutoRepairStoreSync();
  }, 400);
}

export function flushAutoRepairStoreSync(): void {
  try {
    ensureDirs();
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  } catch {
    // Non-fatal persistence failure — never throw recursively inside error monitor
  }
}

function emit(type: string, payload: unknown): void {
  try {
    broadcastHook?.({ type, payload });
  } catch {
    // Ignore WS emit errors inside monitor
  }
}

function redactSecretsOnly(text: string): string {
  // Preserves the complete original error text while redacting raw keys/tokens
  return sanitizeAiSecretText(String(text || ''))
    .replace(/Bearer\s+[A-Za-z0-9._\-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{18,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/sk-[0-9A-Za-z\-_]{16,}/g, '[REDACTED_API_KEY]');
}

export function classifyGlobalError(input: {
  source?: string;
  message: string;
  stack?: string;
  endpoint?: string;
  errorCategory?: string;
}): {
  category: GlobalErrorCategory;
  errorCode: string;
  affectedModule: string;
  isFinancialSensitive: boolean;
} {
  const src = String(input.source || '').toUpperCase();
  const msg = String(input.message || '');
  const low = `${src} ${msg} ${input.endpoint || ''} ${input.errorCategory || ''}`.toLowerCase();

  let category: GlobalErrorCategory = 'UNKNOWN';
  let errorCode = 'ERR_UNKNOWN';
  let affectedModule = input.source || 'Core Platform';

  if (/ts\d{4}|typescript|tsc --noemit|syntax error/.test(low)) {
    category = 'TYPESCRIPT_COMPILE';
    const match = msg.match(/\b(TS\d{4})\b/i);
    errorCode = match ? match[1].toUpperCase() : 'ERR_TYPESCRIPT';
    affectedModule = 'TypeScript Compiler';
  } else if (/binance/.test(low)) {
    category = 'BINANCE_FEED';
    errorCode = 'ERR_BINANCE_FEED';
    affectedModule = 'Binance Market Feed';
  } else if (/exness|oanda|mt5/.test(low)) {
    category = 'EXNESS_FEED';
    errorCode = 'ERR_EXNESS_FEED';
    affectedModule = 'Exness / Forex Feed';
  } else if (/websocket|\bws\b|market.*tick|candle.*feed|market data/.test(low)) {
    category = 'MARKET_DATA_WS';
    errorCode = 'ERR_MARKET_WS';
    affectedModule = 'Market Data / WebSocket';
  } else if (/paper.*order|order.*execution|place.*order|close.*position|sl_hit|tp\d/.test(low)) {
    category = 'ORDER_EXECUTION';
    errorCode = 'ERR_ORDER_EXEC';
    affectedModule = 'Order Execution Engine';
  } else if (/ict|smc|liquidity sweep|order block|fvg|bos|choch/.test(low)) {
    category = 'ICT_ANALYSIS';
    errorCode = 'ERR_ICT_ENGINE';
    affectedModule = 'ICT / SMC Analysis';
  } else if (/trading.*engine|backtest|signal.*engine|institutional/.test(low)) {
    category = 'TRADING_ENGINE';
    errorCode = 'ERR_TRADING_ENGINE';
    affectedModule = 'Trading Engine';
  } else if (/gemini|429|quota|invalid_api_key|model_not_found|ai_engine|generative/.test(low)) {
    category = 'GEMINI_AI';
    const http = msg.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
    errorCode = http ? `AI_HTTP_${http[1]}` : input.errorCategory || 'ERR_GEMINI_AI';
    affectedModule = 'Gemini AI Engine';
  } else if (/firestore|firebase|database|sqlite|enoent.*\.data|json.*parse.*store/.test(low)) {
    category = 'DATABASE';
    errorCode = 'ERR_DATABASE';
    affectedModule = 'Persistence / Database';
  } else if (/env|not configured|missing secret|missing api key|config/.test(low)) {
    category = 'CONFIG_ENV';
    errorCode = 'ERR_CONFIG_ENV';
    affectedModule = 'Configuration / Environment';
  } else if (/401|403|unauthorized|forbidden|authentication|jwt|session expired/.test(low)) {
    category = 'API_AUTH';
    errorCode = /403/.test(low) ? 'HTTP_403_FORBIDDEN' : 'HTTP_401_AUTH';
    affectedModule = 'Authentication / API Auth';
  } else if (/timeout|etimedout|econnreset|econnrefused|enotfound|fetch failed|network error/.test(low)) {
    category = 'NETWORK_TIMEOUT';
    errorCode = /timeout|etimedout/.test(low) ? 'ERR_TIMEOUT' : 'ERR_NETWORK';
    affectedModule = 'Network / Connectivity';
  } else if (src.includes('CLIENT') || src.includes('REACT') || src.includes('UI') || /errorboundary|react|hydration|render/.test(low)) {
    category = 'FRONTEND_REACT';
    errorCode = 'ERR_FRONTEND_REACT';
    affectedModule = 'Frontend / React UI';
  } else if (/\/api\/|http\s*5\d\d|bad gateway|service unavailable/.test(low)) {
    category = 'API_CONNECTION';
    const http = msg.match(/\b(400|404|429|500|502|503|504)\b/);
    errorCode = http ? `API_HTTP_${http[1]}` : 'ERR_API_CONNECTION';
    affectedModule = input.endpoint || 'Backend API';
  } else if (src.includes('SERVER') || src.includes('NODE') || /uncaughtexception|unhandledrejection/.test(low)) {
    category = 'BACKEND_NODE';
    errorCode = 'ERR_BACKEND_NODE';
    affectedModule = 'Backend Node.js';
  }

  const isFinancialSensitive =
    category === 'ORDER_EXECUTION' ||
    category === 'TRADING_ENGINE' ||
    category === 'CONFIG_ENV' ||
    category === 'API_AUTH' ||
    FINANCIAL_SENSITIVE_CODE_PATTERN.test(msg);

  return { category, errorCode, affectedModule, isFinancialSensitive };
}

function makeFingerprint(category: GlobalErrorCategory, message: string, endpoint?: string): string {
  const norm = `${category}:${endpoint || ''}:${message
    .toLowerCase()
    .replace(/\b\d{4,}\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180)}`;
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

function makeCauseHash(message: string, stack?: string): string {
  const topStack = String(stack || '')
    .split('\n')
    .slice(0, 3)
    .join('|')
    .replace(/:\d+:\d+/g, '');
  return crypto
    .createHash('sha256')
    .update(`${message.trim().slice(0, 220)}::${topStack}`)
    .digest('hex')
    .slice(0, 14);
}

function normalizeRelativeRepoPath(rawPath: string): string | null {
  const cleaned = String(rawPath || '')
    .trim()
    .replace(/^file:\/\//i, '')
    .replace(/^\.\//, '')
    .replace(/\\/g, '/');
  if (!cleaned || cleaned.includes('\0') || cleaned.includes('..')) return null;

  const abs = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(PROJECT_ROOT, cleaned);
  if (!abs.startsWith(PROJECT_ROOT + path.sep)) return null;
  if (!ALLOWED_PATCH_ROOTS.some((root) => abs.startsWith(root + path.sep))) return null;
  return path.relative(PROJECT_ROOT, abs).replace(/\\/g, '/');
}

function isProtectedRepoPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  return PROTECTED_FILE_PATTERNS.some((rx) => rx.test(norm));
}

function extractCodeContextFromError(message: string, stack?: string): string {
  const haystack = `${message}\n${stack || ''}`;
  const regex = /(?:^|[\s(/])((?:src|server)\/[A-Za-z0-9_.\-/]+\.(?:ts|tsx|js|mjs)):(\d+)/g;
  const seen = new Set<string>();
  const snippets: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(haystack)) !== null && snippets.length < 2) {
    const rel = normalizeRelativeRepoPath(match[1]);
    const lineNum = Number(match[2]);
    if (!rel || seen.has(rel) || !Number.isFinite(lineNum) || lineNum <= 0) continue;
    seen.add(rel);
    const abs = path.resolve(PROJECT_ROOT, rel);
    if (!abs.startsWith(PROJECT_ROOT + path.sep) || !fs.existsSync(abs)) continue;
    try {
      const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
      const start = Math.max(0, lineNum - 25);
      const end = Math.min(lines.length, lineNum + 25);
      const body = lines
        .slice(start, end)
        .map((l, idx) => `${start + idx + 1}: ${l}`)
        .join('\n');
      snippets.push(`FILE: ${rel} (around line ${lineNum})\n${redactSecretsOnly(body).slice(0, 3200)}`);
    } catch {
      // Ignore unreadable file
    }
  }
  return snippets.join('\n\n');
}

function pushNotification(n: Omit<AdminRepairNotification, 'id' | 'createdAt' | 'dismissed'>): void {
  const notif: AdminRepairNotification = {
    ...n,
    id: `NOTIF-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    createdAt: nowIso(),
    dismissed: false,
  };
  state.notifications.unshift(notif);
  if (state.notifications.length > 60) state.notifications.length = 60;
  scheduleSave();
  emit('auto-repair:notification', notif);
}

function appendHistory(
  rec: SelfHealingErrorRecord,
  action: SelfHealingErrorRecord['history'][number]['action'],
  actor: string,
  summary: string,
  details?: string
): void {
  rec.history.unshift({
    at: nowIso(),
    action,
    actor,
    summary: summary.slice(0, 320),
    ...(details ? { details: redactSecretsOnly(details).slice(0, 1200) } : {}),
  });
  if (rec.history.length > 40) rec.history.length = 40;
}

export function getAutoRepairSettings(): AutoRepairSettings {
  return { ...state.settings };
}

export function isTradingExecutionPausedBySafety(): { paused: boolean; reason: string | null } {
  return {
    paused: Boolean(state.settings.tradingExecutionPaused),
    reason: state.settings.tradingPauseReason,
  };
}

export function updateAutoRepairSettings(
  patch: Partial<Pick<AutoRepairSettings, 'autoDiagnoseEnabled' | 'autoApplySafePatches' | 'tradingExecutionPaused' | 'tradingPauseReason'>>,
  actor: string
): AutoRepairSettings {
  if (typeof patch.autoDiagnoseEnabled === 'boolean') {
    state.settings.autoDiagnoseEnabled = patch.autoDiagnoseEnabled;
  }
  if (typeof patch.autoApplySafePatches === 'boolean') {
    state.settings.autoApplySafePatches = patch.autoApplySafePatches;
  }
  if (typeof patch.tradingExecutionPaused === 'boolean') {
    const prev = state.settings.tradingExecutionPaused;
    state.settings.tradingExecutionPaused = patch.tradingExecutionPaused;
    if (patch.tradingExecutionPaused) {
      state.settings.tradingPausedAt = nowIso();
      state.settings.tradingPauseReason =
        patch.tradingPauseReason?.trim() || `Manually paused by ${actor} (existing positions preserved).`;
    } else {
      state.settings.tradingPausedAt = null;
      state.settings.tradingPauseReason = null;
    }
    if (prev !== patch.tradingExecutionPaused) {
      const marker = state.records[0];
      if (marker) {
        appendHistory(
          marker,
          patch.tradingExecutionPaused ? 'TRADING_SAFETY_PAUSED' : 'TRADING_SAFETY_RESUMED',
          actor,
          patch.tradingExecutionPaused
            ? 'New trade execution safely paused while preserving existing positions and protective orders.'
            : 'New trade execution resumed by Admin.'
        );
      }
    }
  }
  scheduleSave();
  emit('auto-repair:updated', { settings: getAutoRepairSettings() });
  return getAutoRepairSettings();
}

export function captureGlobalError(input: {
  source: string;
  severity?: 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL';
  message: string;
  context?: string;
  stack?: string;
  endpoint?: string;
  errorCategory?: string;
  autoDiagnose?: boolean;
}): SelfHealingErrorRecord | null {
  if (isInsideRepairLoop) return null;
  const rawMsg = String(input.message || '').trim();
  if (!rawMsg) return null;
  // Ignore self-healing routes so monitoring never causes recursive error loops
  if (input.endpoint && /\/api\/admin\/auto-repair/i.test(input.endpoint)) return null;
  if (/auto_repair_store|autoRepairEngine/i.test(rawMsg) && /scheduleSave|flushAutoRepair/i.test(rawMsg)) {
    return null;
  }

  const severity = input.severity || 'ERROR';
  if (severity === 'INFO') return null;

  const originalMessage = redactSecretsOnly(rawMsg).slice(0, 2000);
  const technicalDetails = redactSecretsOnly(
    [
      input.context ? `Context: ${input.context}` : '',
      input.endpoint ? `Endpoint: ${input.endpoint}` : '',
      input.source ? `Source: ${input.source}` : '',
      input.stack ? `Stack:\n${input.stack}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  ).slice(0, 4500);

  const meta = classifyGlobalError({
    source: input.source,
    message: originalMessage,
    stack: input.stack,
    endpoint: input.endpoint,
    errorCategory: input.errorCategory,
  });

  const fingerprint = makeFingerprint(meta.category, originalMessage, input.endpoint);
  const causeHash = makeCauseHash(originalMessage, input.stack);
  const now = nowIso();

  const existing = state.records.find((r) => r.fingerprint === fingerprint);
  if (existing) {
    existing.occurrences += 1;
    existing.lastSeenAt = now;
    const causeChanged = existing.causeHash !== causeHash;
    if (causeChanged) {
      existing.causeHash = causeHash;
      existing.originalMessage = originalMessage;
      existing.technicalDetails = technicalDetails;
      existing.stackTrace = input.stack ? redactSecretsOnly(input.stack).slice(0, 3000) : existing.stackTrace;
      existing.repairStatus = 'DETECTED';
      existing.autoAttemptedForCauseHash = null;
      appendHistory(existing, 'CAUSE_CHANGED', 'System Monitor', 'Error cause signature changed; eligible for fresh diagnosis.');
    } else if (existing.repairStatus !== 'IGNORED') {
      appendHistory(existing, 'OCCURRENCE_UPDATED', 'System Monitor', `Recurring occurrence #${existing.occurrences}.`);
    }
    scheduleSave();
    emit('auto-repair:updated', { record: existing, event: 'updated' });

    if (
      causeChanged &&
      input.autoDiagnose !== false &&
      state.settings.autoDiagnoseEnabled &&
      meta.category !== 'GEMINI_AI'
    ) {
      enqueueAutoDiagnosis(existing.id);
    }
    return existing;
  }

  const record: SelfHealingErrorRecord = {
    id: `AR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    fingerprint,
    causeHash,
    errorCode: meta.errorCode,
    category: meta.category,
    severity,
    source: input.source,
    affectedModule: meta.affectedModule,
    endpoint: input.endpoint,
    originalMessage,
    technicalDetails,
    stackTrace: input.stack ? redactSecretsOnly(input.stack).slice(0, 3000) : undefined,
    codeContextSnippet: extractCodeContextFromError(originalMessage, input.stack) || undefined,
    firstSeenAt: now,
    lastSeenAt: now,
    occurrences: 1,
    repairStatus: 'DETECTED',
    repairAttempts: 0,
    autoAttemptedForCauseHash: null,
    verificationResult: 'NOT_RUN',
    isFinancialSafetySensitive: meta.isFinancialSensitive,
    history: [],
  };

  appendHistory(record, 'DETECTED', 'Global Error Monitor', `Captured ${meta.category} (${meta.errorCode}).`);
  state.records.unshift(record);
  if (state.records.length > 250) state.records.length = 250;

  // Trading Safety Guard: if >= 2 open critical trading/order execution errors occur, pause NEW trade execution ONLY
  if (meta.category === 'ORDER_EXECUTION' || meta.category === 'TRADING_ENGINE') {
    const openCriticalTrading = state.records.filter(
      (r) =>
        (r.category === 'ORDER_EXECUTION' || r.category === 'TRADING_ENGINE') &&
        (r.severity === 'ERROR' || r.severity === 'CRITICAL') &&
        r.repairStatus !== 'VERIFIED' &&
        r.repairStatus !== 'AUTO_FIXED' &&
        r.repairStatus !== 'IGNORED'
    ).length;
    if (openCriticalTrading >= 2 && !state.settings.tradingExecutionPaused) {
      state.settings.tradingExecutionPaused = true;
      state.settings.tradingPausedAt = now;
      state.settings.tradingPauseReason =
        'Multiple trading/order engine errors detected. New trade execution safely paused; existing positions and protective orders are preserved.';
      appendHistory(
        record,
        'TRADING_SAFETY_PAUSED',
        'Trading Safety Guard',
        state.settings.tradingPauseReason
      );
    }
  }

  scheduleSave();
  emit('auto-repair:updated', { record, event: 'created' });

  // Avoid burning Gemini quota diagnosing Gemini quota/rate-limit errors automatically
  const shouldAutoDiagnose =
    input.autoDiagnose !== false &&
    state.settings.autoDiagnoseEnabled &&
    meta.category !== 'GEMINI_AI' &&
    severity !== 'WARN';

  if (shouldAutoDiagnose) {
    enqueueAutoDiagnosis(record.id);
  }
  return record;
}

function enqueueAutoDiagnosis(errorId: string): void {
  if (pendingDiagnosisIds.includes(errorId)) return;
  pendingDiagnosisIds.push(errorId);
  if (diagnosisQueueRunning) return;
  diagnosisQueueRunning = true;
  setTimeout(async () => {
    try {
      while (pendingDiagnosisIds.length > 0) {
        const nextId = pendingDiagnosisIds.shift();
        if (!nextId) continue;
        await runAutoFixForError(nextId, { actor: 'Gemini Auto-Heal', isAutomatic: true }).catch(() => undefined);
      }
    } finally {
      diagnosisQueueRunning = false;
    }
  }, 600);
}

function evaluatePatchSafety(patch: SafeProposedPatch): {
  safeToAutoApply: boolean;
  valid: boolean;
  reason: string | null;
} {
  const rel = normalizeRelativeRepoPath(patch.filePath);
  if (!rel) {
    return {
      safeToAutoApply: false,
      valid: false,
      reason: 'Patch target path is outside allowed src/ or server/ workspace boundaries.',
    };
  }
  const abs = path.resolve(PROJECT_ROOT, rel);
  if (!fs.existsSync(abs)) {
    return {
      safeToAutoApply: false,
      valid: false,
      reason: `Target file does not exist: ${rel}`,
    };
  }
  if (!patch.targetSnippet || !patch.replacementSnippet || patch.targetSnippet === patch.replacementSnippet) {
    return {
      safeToAutoApply: false,
      valid: false,
      reason: 'Patch snippet is empty or produces no change.',
    };
  }
  if (DANGEROUS_PATCH_CODE_PATTERN.test(patch.replacementSnippet)) {
    return {
      safeToAutoApply: false,
      valid: false,
      reason: 'Proposed patch contains blocked unsafe runtime operations.',
    };
  }
  const content = fs.readFileSync(abs, 'utf8');
  const firstIdx = content.indexOf(patch.targetSnippet);
  if (firstIdx === -1) {
    return {
      safeToAutoApply: false,
      valid: false,
      reason: `Target code snippet not found verbatim in ${rel}.`,
    };
  }
  if (content.indexOf(patch.targetSnippet, firstIdx + 1) !== -1) {
    return {
      safeToAutoApply: false,
      valid: false,
      reason: `Target code snippet matches multiple locations in ${rel}; patch must be unambiguous.`,
    };
  }
  if (isProtectedRepoPath(rel)) {
    return {
      safeToAutoApply: false,
      valid: true,
      reason: `${rel} is a protected trading/auth/config file — explicit Admin approval required.`,
    };
  }
  if (
    FINANCIAL_SENSITIVE_CODE_PATTERN.test(patch.targetSnippet) ||
    FINANCIAL_SENSITIVE_CODE_PATTERN.test(patch.replacementSnippet)
  ) {
    return {
      safeToAutoApply: false,
      valid: true,
      reason: 'Patch touches trading risk, balances, SL/TP, permissions, or credential logic — explicit Admin approval required.',
    };
  }
  return { safeToAutoApply: true, valid: true, reason: null };
}

function createFileBackup(errorId: string, relPath: string, actor: string, reason: string): RepairBackupSnapshot {
  ensureDirs();
  const abs = path.resolve(PROJECT_ROOT, relPath);
  const content = fs.readFileSync(abs, 'utf8');
  const id = `BKP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const bakFile = path.join(BACKUPS_DIR, `${id}.bak`);
  fs.writeFileSync(bakFile, content, 'utf8');

  const snap: RepairBackupSnapshot = {
    id,
    errorId,
    filePath: relPath,
    createdAt: nowIso(),
    createdBy: actor,
    reason: reason.slice(0, 200),
    status: 'ACTIVE',
  };
  state.backups.unshift(snap);
  if (state.backups.length > 120) state.backups.length = 120;
  scheduleSave();
  return snap;
}

export function runTypeScriptVerification(): Promise<{
  ok: boolean;
  errorCount: number;
  output: string;
  errors: Array<{ file: string; line: number; code: string; message: string }>;
}> {
  return new Promise((resolve) => {
    const tscBin = path.resolve(PROJECT_ROOT, 'node_modules', '.bin', 'tsc');
    const cmd = fs.existsSync(tscBin) ? tscBin : 'npx';
    const args = fs.existsSync(tscBin) ? ['--noEmit'] : ['tsc', '--noEmit'];
    execFile(
      cmd,
      args,
      { cwd: PROJECT_ROOT, timeout: 45_000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const combined = `${stdout || ''}\n${stderr || ''}`.trim();
        const errors: Array<{ file: string; line: number; code: string; message: string }> = [];
        const rx = /^([A-Za-z0-9_.\-/\\]+)\((\d+),\d+\):\s*error\s*(TS\d+):\s*(.+)$/gm;
        let m: RegExpExecArray | null;
        while ((m = rx.exec(combined)) !== null) {
          errors.push({
            file: m[1].replace(/\\/g, '/'),
            line: Number(m[2]),
            code: m[3],
            message: m[4].trim(),
          });
        }
        const ok = !err && errors.length === 0;
        const result = {
          ok,
          errorCount: errors.length,
          output: combined.slice(0, 4000) || (ok ? 'TypeScript check passed with 0 errors.' : 'TypeScript check failed.'),
          errors,
        };
        state.lastTypeCheck = {
          ranAt: nowIso(),
          ok: result.ok,
          errorCount: result.errorCount,
          output: result.output,
        };
        scheduleSave();
        resolve(result);
      }
    );
  });
}

function rollbackFromBackupInternal(backupId: string, actor: string): { ok: boolean; message: string; filePath?: string } {
  const snap = state.backups.find((b) => b.id === backupId);
  if (!snap) return { ok: false, message: 'Backup snapshot not found.' };
  const rel = normalizeRelativeRepoPath(snap.filePath);
  if (!rel) return { ok: false, message: 'Backup path failed workspace boundary check.' };
  const bakFile = path.join(BACKUPS_DIR, `${snap.id}.bak`);
  if (!fs.existsSync(bakFile)) return { ok: false, message: 'Backup file content is missing on disk.' };
  const targetAbs = path.resolve(PROJECT_ROOT, rel);
  if (!targetAbs.startsWith(PROJECT_ROOT + path.sep)) return { ok: false, message: 'Invalid backup destination.' };

  const original = fs.readFileSync(bakFile, 'utf8');
  fs.writeFileSync(targetAbs, original, 'utf8');
  snap.status = 'RESTORED';
  snap.restoredAt = nowIso();
  snap.restoredBy = actor;
  scheduleSave();
  return { ok: true, message: `Restored ${rel} from backup ${snap.id}.`, filePath: rel };
}

async function applyVerifiedPatchToRecord(
  rec: SelfHealingErrorRecord,
  actor: string,
  adminApproved: boolean
): Promise<SelfHealingErrorRecord> {
  const patch = rec.proposedPatch;
  if (!patch) {
    rec.repairFailureReason = 'No proposed code patch available for this error.';
    rec.repairStatus = 'ADMIN_ACTION_REQUIRED';
    scheduleSave();
    return rec;
  }

  const safety = evaluatePatchSafety(patch);
  if (!safety.valid) {
    rec.repairStatus = 'ADMIN_ACTION_REQUIRED';
    rec.repairFailureReason = safety.reason || 'Patch failed safety validation.';
    rec.verificationResult = 'FAILED';
    rec.verificationDetails = safety.reason;
    appendHistory(rec, 'PATCH_BLOCKED_SAFETY', actor, rec.repairFailureReason);
    pushNotification({
      type: 'ADMIN_ACTION_REQUIRED',
      title: 'ADMIN ACTION REQUIRED',
      errorId: rec.id,
      originalError: rec.originalMessage,
      rootCause: rec.geminiRootCause || 'Unknown root cause',
      solutionOrAttempt: `Validated patch for ${patch.filePath}: ${patch.rationale}`,
      failureReason: rec.repairFailureReason,
      manualFix: rec.geminiManualInstructions || rec.geminiSolution || 'Review technical details and apply patch manually.',
      verification: 'FAILED',
    });
    scheduleSave();
    emit('auto-repair:updated', { record: rec, event: 'updated' });
    return rec;
  }

  if (!safety.safeToAutoApply && !adminApproved) {
    rec.repairStatus = 'PATCH_PENDING_APPROVAL';
    rec.repairFailureReason = safety.reason;
    appendHistory(rec, 'PATCH_BLOCKED_SAFETY', actor, `Held for Admin approval: ${safety.reason}`);
    pushNotification({
      type: 'ADMIN_ACTION_REQUIRED',
      title: 'ADMIN ACTION REQUIRED',
      errorId: rec.id,
      originalError: rec.originalMessage,
      rootCause: rec.geminiRootCause || 'See diagnosis',
      solutionOrAttempt: `Prepared safe patch for ${patch.filePath} (waiting for explicit Admin approval).`,
      failureReason: safety.reason || 'Financial/protected file requires approval.',
      manualFix: rec.geminiManualInstructions || 'Inspect the patch diff in Technical Details and click APPLY APPROVED FIX.',
      verification: 'PENDING',
    });
    scheduleSave();
    emit('auto-repair:updated', { record: rec, event: 'updated' });
    return rec;
  }

  const rel = normalizeRelativeRepoPath(patch.filePath)!;
  const abs = path.resolve(PROJECT_ROOT, rel);
  const backup = createFileBackup(rec.id, rel, actor, `Pre-repair backup for ${rec.id}`);
  rec.appliedBackupId = backup.id;

  const currentContent = fs.readFileSync(abs, 'utf8');
  const nextContent = currentContent.replace(patch.targetSnippet, patch.replacementSnippet);
  fs.writeFileSync(abs, nextContent, 'utf8');
  appendHistory(
    rec,
    adminApproved ? 'ADMIN_PATCH_APPLIED' : 'AUTO_PATCH_APPLIED',
    actor,
    `Applied patch to ${rel} (backup ${backup.id}).`,
    patch.rationale
  );

  rec.verificationResult = 'PENDING';
  const check = await runTypeScriptVerification();
  if (check.ok) {
    rec.repairStatus = adminApproved ? 'VERIFIED' : 'AUTO_FIXED';
    rec.verificationResult = 'PASSED';
    rec.verificationDetails = check.output;
    rec.repairAttemptSummary = `Patched ${rel}: ${patch.rationale}`;
    rec.repairFailureReason = null;
    appendHistory(rec, 'VERIFICATION_PASSED', 'Verifier (tsc --noEmit)', 'TypeScript verification passed with 0 errors.');
    pushNotification({
      type: 'AUTO_REPAIR_SUCCESS',
      title: 'AI AUTO REPAIR SUCCESSFUL',
      errorId: rec.id,
      originalError: rec.originalMessage,
      rootCause: rec.geminiRootCause || 'Diagnosed by Gemini',
      solutionOrAttempt: rec.repairAttemptSummary,
      verification: 'PASSED',
    });
  } else {
    const rb = rollbackFromBackupInternal(backup.id, 'Auto-Rollback Verifier');
    rec.repairStatus = 'ROLLED_BACK';
    rec.verificationResult = 'FAILED';
    rec.verificationDetails = check.output;
    rec.repairFailureReason = `Post-patch TypeScript check failed (${check.errorCount} error(s)). ${rb.ok ? 'Rolled back automatically.' : rb.message}`;
    appendHistory(rec, 'VERIFICATION_FAILED', 'Verifier (tsc --noEmit)', `Verification failed (${check.errorCount} errors).`, check.output);
    appendHistory(rec, 'ROLLED_BACK', 'Auto-Rollback Verifier', rb.message);
    pushNotification({
      type: 'ADMIN_ACTION_REQUIRED',
      title: 'ADMIN ACTION REQUIRED',
      errorId: rec.id,
      originalError: rec.originalMessage,
      rootCause: rec.geminiRootCause || 'Diagnosed by Gemini',
      solutionOrAttempt: `Applied patch to ${rel}, then automatically rolled back after verification failed.`,
      failureReason: rec.repairFailureReason,
      manualFix: rec.geminiManualInstructions || rec.geminiSolution || 'Review TypeScript verification output and apply manual fix.',
      verification: 'FAILED (ROLLED BACK)',
    });
  }

  scheduleSave();
  emit('auto-repair:updated', { record: rec, event: 'updated' });
  return rec;
}

export async function runAutoFixForError(
  errorId: string,
  opts: { actor: string; isAutomatic?: boolean; forceRetry?: boolean }
): Promise<SelfHealingErrorRecord | null> {
  const rec = state.records.find((r) => r.id === errorId);
  if (!rec) return null;

  // Enforce max 1 automatic repair attempt per unique error cause (no infinite loops!)
  if (
    opts.isAutomatic &&
    rec.autoAttemptedForCauseHash === rec.causeHash &&
    !opts.forceRetry
  ) {
    return rec;
  }

  isInsideRepairLoop = true;
  try {
    rec.repairStatus = 'DIAGNOSING';
    rec.repairAttempts += 1;
    rec.autoAttemptedForCauseHash = rec.causeHash;
    appendHistory(rec, 'DIAGNOSIS_STARTED', opts.actor, `Diagnosis attempt #${rec.repairAttempts} started.`);
    scheduleSave();
    emit('auto-repair:updated', { record: rec, event: 'updated' });

    const codeContext = rec.codeContextSnippet || extractCodeContextFromError(rec.originalMessage, rec.stackTrace);
    rec.codeContextSnippet = codeContext || rec.codeContextSnippet;

    if (!aiDiagnosisRunner) {
      rec.repairStatus = 'ADMIN_ACTION_REQUIRED';
      rec.repairFailureReason = 'Gemini diagnosis runner is not initialized.';
      rec.geminiManualInstructions = 'Check Admin → AI Error Monitor → AI Providers & Quota.';
      scheduleSave();
      return rec;
    }

    const diag = await aiDiagnosisRunner({ record: rec, codeContext });
    rec.geminiModelUsed = diag.modelUsed;
    rec.geminiRootCause = diag.rootCause;
    rec.geminiSolution = diag.suggestedSolution;
    rec.geminiManualInstructions = diag.manualInstructions;
    rec.geminiConfidence = diag.confidence;

    if (diag.mode === 'UNAVAILABLE') {
      rec.repairStatus = 'ADMIN_ACTION_REQUIRED';
      rec.repairAttemptSummary = `Attempted Gemini diagnosis via ${diag.modelUsed}.`;
      rec.repairFailureReason = diag.unavailableReason || 'Gemini AI provider is temporarily unavailable or quota-exhausted.';
      appendHistory(rec, 'DIAGNOSIS_COMPLETED', opts.actor, `Provider unavailable: ${rec.repairFailureReason}`);
      pushNotification({
        type: 'ADMIN_ACTION_REQUIRED',
        title: 'ADMIN ACTION REQUIRED',
        errorId: rec.id,
        originalError: rec.originalMessage,
        rootCause: rec.geminiRootCause || 'Preliminary classification only (AI unavailable)',
        solutionOrAttempt: rec.repairAttemptSummary,
        failureReason: rec.repairFailureReason,
        manualFix: rec.geminiManualInstructions || 'Verify API provider quota or switch fallback provider in AI Providers & Quota.',
        verification: 'NOT_RUN',
      });
      scheduleSave();
      emit('auto-repair:updated', { record: rec, event: 'updated' });
      return rec;
    }

    appendHistory(rec, 'DIAGNOSIS_COMPLETED', diag.modelUsed, `Root cause identified (confidence ${diag.confidence}%).`, diag.rootCause);

    if (diag.proposedPatch && diag.proposedPatch.filePath && diag.proposedPatch.targetSnippet) {
      const candidate: SafeProposedPatch = {
        filePath: diag.proposedPatch.filePath,
        targetSnippet: diag.proposedPatch.targetSnippet,
        replacementSnippet: diag.proposedPatch.replacementSnippet,
        rationale: diag.proposedPatch.rationale || diag.suggestedSolution,
        requiresAdminApproval: true,
        riskReason: null,
      };
      const safety = evaluatePatchSafety(candidate);
      candidate.requiresAdminApproval = !safety.safeToAutoApply || !state.settings.autoApplySafePatches;
      candidate.riskReason = safety.reason;
      rec.proposedPatch = candidate;

      if (safety.valid && safety.safeToAutoApply && state.settings.autoApplySafePatches && !rec.isFinancialSafetySensitive) {
        return await applyVerifiedPatchToRecord(rec, opts.actor, false);
      }

      rec.repairStatus = safety.valid ? 'PATCH_PENDING_APPROVAL' : 'ADMIN_ACTION_REQUIRED';
      rec.repairAttemptSummary = safety.valid
        ? `Gemini proposed a patch for ${candidate.filePath} (awaiting explicit Admin approval).`
        : `Gemini proposed a patch for ${candidate.filePath}, but validation blocked it.`;
      rec.repairFailureReason = safety.reason || (state.settings.autoApplySafePatches ? null : 'Auto-apply is disabled in safety settings; Admin approval required.');
      pushNotification({
        type: 'ADMIN_ACTION_REQUIRED',
        title: 'ADMIN ACTION REQUIRED',
        errorId: rec.id,
        originalError: rec.originalMessage,
        rootCause: rec.geminiRootCause,
        solutionOrAttempt: rec.repairAttemptSummary,
        failureReason: rec.repairFailureReason || 'Awaiting Admin review',
        manualFix: rec.geminiManualInstructions || rec.geminiSolution,
        verification: 'PENDING',
      });
    } else {
      rec.repairStatus = 'ADMIN_ACTION_REQUIRED';
      rec.repairAttemptSummary = 'Gemini completed diagnosis; no automatic code patch was safe to generate.';
      rec.repairFailureReason = 'Issue requires manual configuration, external provider recovery, or Admin review.';
      pushNotification({
        type: 'ADMIN_ACTION_REQUIRED',
        title: 'ADMIN ACTION REQUIRED',
        errorId: rec.id,
        originalError: rec.originalMessage,
        rootCause: rec.geminiRootCause,
        solutionOrAttempt: rec.repairAttemptSummary,
        failureReason: rec.repairFailureReason,
        manualFix: rec.geminiManualInstructions || rec.geminiSolution,
        verification: 'NOT_RUN',
      });
    }

    scheduleSave();
    emit('auto-repair:updated', { record: rec, event: 'updated' });
    return rec;
  } finally {
    isInsideRepairLoop = false;
  }
}

export async function applyApprovedFix(errorId: string, actor: string): Promise<SelfHealingErrorRecord | null> {
  const rec = state.records.find((r) => r.id === errorId);
  if (!rec) return null;
  isInsideRepairLoop = true;
  try {
    return await applyVerifiedPatchToRecord(rec, actor, true);
  } finally {
    isInsideRepairLoop = false;
  }
}

export async function restoreBackupVersion(
  backupId: string,
  actor: string
): Promise<{ ok: boolean; message: string; verification?: { ok: boolean; output: string } }> {
  const rb = rollbackFromBackupInternal(backupId, actor);
  if (!rb.ok) return rb;

  const snap = state.backups.find((b) => b.id === backupId);
  const rec = snap ? state.records.find((r) => r.id === snap.errorId) : null;
  const check = await runTypeScriptVerification();
  if (rec) {
    rec.repairStatus = 'ROLLED_BACK';
    rec.verificationResult = check.ok ? 'PASSED' : 'FAILED';
    rec.verificationDetails = check.output;
    appendHistory(rec, 'ROLLED_BACK', actor, `${rb.message} Verification: ${check.ok ? 'PASSED' : 'FAILED'}.`);
    scheduleSave();
    emit('auto-repair:updated', { record: rec, event: 'updated' });
  }
  return { ok: true, message: rb.message, verification: { ok: check.ok, output: check.output } };
}

export function setErrorIgnoredOrOpen(
  errorId: string,
  mode: 'IGNORE' | 'REOPEN',
  actor: string
): SelfHealingErrorRecord | null {
  const rec = state.records.find((r) => r.id === errorId);
  if (!rec) return null;
  rec.repairStatus = mode === 'IGNORE' ? 'IGNORED' : 'DETECTED';
  if (mode === 'REOPEN') rec.autoAttemptedForCauseHash = null;
  appendHistory(rec, mode === 'IGNORE' ? 'IGNORED' : 'REOPENED', actor, mode === 'IGNORE' ? 'Error ignored by Admin.' : 'Error reopened by Admin.');
  scheduleSave();
  emit('auto-repair:updated', { record: rec, event: 'updated' });
  return rec;
}

export function dismissAdminNotification(id: string): boolean {
  const n = state.notifications.find((x) => x.id === id);
  if (!n) return false;
  n.dismissed = true;
  scheduleSave();
  return true;
}

export function getAutoRepairCounts(): AutoRepairCounts {
  return {
    total: state.records.length,
    open: state.records.filter(
      (r) => !['AUTO_FIXED', 'VERIFIED', 'IGNORED'].includes(r.repairStatus)
    ).length,
    autoFixed: state.records.filter((r) => r.repairStatus === 'AUTO_FIXED' || r.repairStatus === 'VERIFIED').length,
    pendingApproval: state.records.filter((r) => r.repairStatus === 'PATCH_PENDING_APPROVAL').length,
    actionRequired: state.records.filter((r) => r.repairStatus === 'ADMIN_ACTION_REQUIRED' || r.repairStatus === 'REPAIR_FAILED').length,
    rolledBack: state.records.filter((r) => r.repairStatus === 'ROLLED_BACK').length,
    ignored: state.records.filter((r) => r.repairStatus === 'IGNORED').length,
    financialSensitive: state.records.filter((r) => r.isFinancialSafetySensitive).length,
  };
}

export function listAutoRepairSummary(filters?: {
  status?: string;
  category?: string;
  q?: string;
}): {
  records: SelfHealingErrorRecord[];
  counts: AutoRepairCounts;
  settings: AutoRepairSettings;
  backups: RepairBackupSnapshot[];
  notifications: AdminRepairNotification[];
  protectedRules: string[];
  lastTypeCheck: DiskState['lastTypeCheck'];
} {
  let rows = [...state.records];
  if (filters?.status && filters.status !== 'ALL') {
    rows = rows.filter((r) => r.repairStatus === filters.status);
  }
  if (filters?.category && filters.category !== 'ALL') {
    rows = rows.filter((r) => r.category === filters.category);
  }
  if (filters?.q && filters.q.trim()) {
    const q = filters.q.trim().toLowerCase();
    rows = rows.filter(
      (r) =>
        r.id.toLowerCase().includes(q) ||
        r.originalMessage.toLowerCase().includes(q) ||
        r.errorCode.toLowerCase().includes(q) ||
        r.affectedModule.toLowerCase().includes(q) ||
        (r.geminiRootCause || '').toLowerCase().includes(q)
    );
  }
  return {
    records: rows,
    counts: getAutoRepairCounts(),
    settings: getAutoRepairSettings(),
    backups: [...state.backups],
    notifications: state.notifications.filter((n) => !n.dismissed).slice(0, 15),
    protectedRules: PROTECTED_RULES_SUMMARY,
    lastTypeCheck: state.lastTypeCheck,
  };
}

export async function runSystemTypeCheckScan(actor: string): Promise<{
  ok: boolean;
  errorCount: number;
  output: string;
  ingested: number;
}> {
  const res = await runTypeScriptVerification();
  let ingested = 0;
  for (const e of res.errors.slice(0, 10)) {
    captureGlobalError({
      source: 'TYPESCRIPT',
      severity: 'ERROR',
      message: `${e.file}(${e.line}): error ${e.code}: ${e.message}`,
      context: `TypeScript check run by ${actor}`,
      endpoint: e.file,
      autoDiagnose: false,
    });
    ingested++;
  }
  return { ok: res.ok, errorCount: res.errorCount, output: res.output, ingested };
}

export async function probeWithExponentialBackoff(
  service: string,
  fn: () => Promise<{ ok: boolean; detail: string; recoverable?: boolean }>
): Promise<ApiHealthProbeRow> {
  const delays = [0, 300, 750];
  let lastDetail = 'Check did not execute.';
  let recoverable = false;
  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await new Promise((r) => setTimeout(r, delays[i]));
    try {
      const out = await fn();
      if (out.ok) {
        return {
          service,
          status: 'HEALTHY',
          detail: out.detail,
          checkedAt: nowIso(),
          recoverable: false,
        };
      }
      lastDetail = redactSecretsOnly(out.detail);
      recoverable = Boolean(out.recoverable);
      if (!out.recoverable) break;
    } catch (err) {
      lastDetail = redactSecretsOnly(err instanceof Error ? err.message : String(err));
      recoverable = /timeout|network|econnreset|502|503|504/i.test(lastDetail);
      if (!recoverable) break;
    }
  }
  return {
    service,
    status: /not configured|missing/i.test(lastDetail)
      ? 'NOT_CONFIGURED'
      : recoverable
      ? 'DEGRADED'
      : 'UNAVAILABLE',
    detail: lastDetail,
    checkedAt: nowIso(),
    recoverable,
  };
}
