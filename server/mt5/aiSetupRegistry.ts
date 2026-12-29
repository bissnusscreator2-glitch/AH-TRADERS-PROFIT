import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TradingAccountType } from './types.ts';

export type AiSetupSource = 'CHART_AI' | 'CHATBOX_AI';
export type TradeOriginSource = 'MANUAL' | 'ON_TAP' | 'AI_AUTO' | 'CHART_AI' | 'CHATBOX_AI';

export type AiSetupExecutionStatus =
  | 'ACTIVE_PENDING'
  | 'EXECUTED'
  | 'REJECTED'
  | 'CONFLICT_BLOCKED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'CLOSED';

export interface UnifiedAiSetupRecord {
  setupId: string;
  signalId: string;
  tradeCode?: string;
  source: AiSetupSource;
  userId: string;
  accountType: TradingAccountType;
  symbol: string;
  timeframe: string;
  direction: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  confidence: number;
  executionStatus: AiSetupExecutionStatus;
  brokerOrderId?: string | null;
  statusNote?: string;
  createdAt: string;
  updatedAt: string;
}

export type OrderLifecycleEventType =
  | 'SIGNAL_CREATED'
  | 'VALIDATION_STARTED'
  | 'VALIDATION_PASSED'
  | 'VALIDATION_REJECTED'
  | 'EXECUTION_REQUESTED'
  | 'ORDER_SUBMITTED'
  | 'ORDER_ACCEPTED'
  | 'ORDER_REJECTED'
  | 'POSITION_OPENED'
  | 'SL_MODIFIED'
  | 'TP_MODIFIED'
  | 'PARTIAL_CLOSED'
  | 'TP_TRIGGERED'
  | 'SL_TRIGGERED'
  | 'CLOSE_REQUESTED'
  | 'CLOSE_CONFIRMED'
  | 'POSITION_CLOSED'
  | 'JOURNAL_SAVED'
  | 'PENDING_ORDER'
  | 'PENDING_TRIGGERED'
  | 'PENDING_CANCELLED';

export interface OrderLifecycleEvent {
  eventId: string;
  internalOrderId: string;
  brokerOrderId?: string | null;
  userId: string;
  accountType: TradingAccountType;
  symbol: string;
  source: TradeOriginSource;
  eventType: OrderLifecycleEventType;
  detail: string;
  timestamp: string;
}

interface PersistedRegistryData {
  setups: UnifiedAiSetupRecord[];
  events: OrderLifecycleEvent[];
}

function getRegistryPath(): string {
  const dir = process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {
    // ignore mkdir errors
  }
  return path.join(dir, 'ai_setup_registry.json');
}

const inMemorySetups = new Map<string, UnifiedAiSetupRecord>();
const inMemoryEvents: OrderLifecycleEvent[] = [];
const activeExecutionLocks = new Set<string>();
const MAX_EVENTS = 500;
const MAX_SETUPS = 400;
let loadedFromDisk = false;

function ensureLoaded(): void {
  if (loadedFromDisk) return;
  loadedFromDisk = true;
  try {
    const file = getRegistryPath();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PersistedRegistryData>;
    if (Array.isArray(raw.setups)) {
      for (const s of raw.setups) {
        if (s && s.setupId) inMemorySetups.set(s.setupId, s);
      }
    }
    if (Array.isArray(raw.events)) {
      inMemoryEvents.push(...raw.events.slice(-MAX_EVENTS));
    }
  } catch {
    // start clean if file unreadable
  }
}

function persistRegistry(): void {
  try {
    const file = getRegistryPath();
    const allSetups = Array.from(inMemorySetups.values())
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, MAX_SETUPS);
    const data: PersistedRegistryData = {
      setups: allSetups,
      events: inMemoryEvents.slice(-MAX_EVENTS),
    };
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // best-effort persistence
  }
}

function lockKeyFor(userId: string, accountType: TradingAccountType, symbol: string): string {
  return `${userId}:${accountType}:${symbol.toUpperCase()}`;
}

export function acquireAiExecutionLock(
  userId: string,
  accountType: TradingAccountType,
  symbol: string
): boolean {
  const k = lockKeyFor(userId, accountType, symbol);
  if (activeExecutionLocks.has(k)) return false;
  activeExecutionLocks.add(k);
  return true;
}

export function releaseAiExecutionLock(
  userId: string,
  accountType: TradingAccountType,
  symbol: string
): void {
  activeExecutionLocks.delete(lockKeyFor(userId, accountType, symbol));
}

export function reconcileActiveAiSetups(params: {
  userId: string;
  accountType: TradingAccountType;
  openPositionIdsOrTickets: Set<string>;
}): void {
  ensureLoaded();
  let changed = false;
  const nowIso = new Date().toISOString();
  for (const setup of inMemorySetups.values()) {
    if (setup.userId !== params.userId || setup.accountType !== params.accountType) continue;
    if (setup.executionStatus === 'EXECUTED' && setup.brokerOrderId) {
      if (!params.openPositionIdsOrTickets.has(setup.brokerOrderId)) {
        setup.executionStatus = 'CLOSED';
        setup.statusNote = 'Position closed — slot released for new AI setup.';
        setup.updatedAt = nowIso;
        changed = true;
      }
    }
  }
  if (changed) persistRegistry();
}

export function isStatusActive(status: AiSetupExecutionStatus): boolean {
  return status === 'ACTIVE_PENDING' || status === 'EXECUTED';
}

export function getActiveAiSetup(
  userId: string,
  accountType: TradingAccountType,
  symbol: string
): UnifiedAiSetupRecord | null {
  ensureLoaded();
  const cleanSym = symbol.toUpperCase();
  let best: UnifiedAiSetupRecord | null = null;
  for (const setup of inMemorySetups.values()) {
    if (
      setup.userId === userId &&
      setup.accountType === accountType &&
      setup.symbol === cleanSym &&
      isStatusActive(setup.executionStatus)
    ) {
      if (!best || Date.parse(setup.createdAt) > Date.parse(best.createdAt)) {
        best = setup;
      }
    }
  }
  return best;
}

export function registerAiSetupAtomic(params: {
  userId: string;
  accountType: TradingAccountType;
  symbol: string;
  timeframe: string;
  source: AiSetupSource;
  signalId: string;
  tradeCode?: string;
  direction: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  confidence: number;
}): {
  allowed: boolean;
  setup: UnifiedAiSetupRecord;
  existingSetup?: UnifiedAiSetupRecord;
  reason?: string;
} {
  ensureLoaded();
  const cleanSym = params.symbol.toUpperCase();
  const existingBySignal = Array.from(inMemorySetups.values()).find(
    (s) =>
      s.userId === params.userId &&
      s.accountType === params.accountType &&
      s.signalId === params.signalId
  );
  if (existingBySignal) {
    if (isStatusActive(existingBySignal.executionStatus)) {
      return {
        allowed: true,
        setup: existingBySignal,
        reason: 'Existing setup reused (idempotent).',
      };
    }
    return {
      allowed: false,
      setup: existingBySignal,
      existingSetup: existingBySignal,
      reason: `Setup ${existingBySignal.setupId} is already ${existingBySignal.executionStatus}.`,
    };
  }

  const existingActive = getActiveAiSetup(params.userId, params.accountType, cleanSym);
  if (existingActive) {
    if (existingActive.executionStatus === 'EXECUTED') {
      return {
        allowed: false,
        setup: existingActive,
        existingSetup: existingActive,
        reason: `EXISTING AI SETUP ACTIVE (${existingActive.setupId} · ${existingActive.source} ${existingActive.direction} · ${existingActive.executionStatus}). Close the open position before creating a new AI setup on ${cleanSym}.`,
      };
    }
    // Expire unexecuted ACTIVE_PENDING setup (e.g. from when AUTO was OFF) so a new confirmed setup is never silently blocked
    existingActive.executionStatus = 'EXPIRED';
    existingActive.statusNote = `Superseded by new AI setup for signal ${params.tradeCode || params.signalId}`;
    existingActive.updatedAt = new Date().toISOString();
  }

  const nowIso = new Date().toISOString();
  const setup: UnifiedAiSetupRecord = {
    setupId: `AI-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    signalId: params.signalId,
    tradeCode: params.tradeCode,
    source: params.source,
    userId: params.userId,
    accountType: params.accountType,
    symbol: cleanSym,
    timeframe: params.timeframe,
    direction: params.direction,
    entry: params.entry,
    stopLoss: params.stopLoss,
    tp1: params.tp1,
    tp2: params.tp2,
    tp3: params.tp3,
    confidence: params.confidence,
    executionStatus: 'ACTIVE_PENDING',
    brokerOrderId: null,
    statusNote: `Registered by ${params.source}`,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  inMemorySetups.set(setup.setupId, setup);
  persistRegistry();
  return { allowed: true, setup };
}

export function updateAiSetupStatus(
  setupId: string,
  patch: {
    executionStatus: AiSetupExecutionStatus;
    brokerOrderId?: string | null;
    statusNote?: string;
  }
): UnifiedAiSetupRecord | null {
  ensureLoaded();
  const setup = inMemorySetups.get(setupId);
  if (!setup) return null;
  setup.executionStatus = patch.executionStatus;
  if (patch.brokerOrderId !== undefined) setup.brokerOrderId = patch.brokerOrderId;
  if (patch.statusNote !== undefined) setup.statusNote = patch.statusNote;
  setup.updatedAt = new Date().toISOString();
  persistRegistry();
  return setup;
}

export function cancelAiSetupById(userId: string, setupId: string): UnifiedAiSetupRecord | null {
  ensureLoaded();
  const setup = inMemorySetups.get(setupId);
  if (!setup || setup.userId !== userId) return null;
  if (setup.executionStatus === 'EXECUTED') {
    throw new Error('Cannot cancel an already executed position from the AI setup registry — close the open position instead.');
  }
  setup.executionStatus = 'CANCELLED';
  setup.statusNote = 'Cancelled by user';
  setup.updatedAt = new Date().toISOString();
  persistRegistry();
  return setup;
}

export function listAiSetupsForUser(
  userId: string,
  accountType?: TradingAccountType
): UnifiedAiSetupRecord[] {
  ensureLoaded();
  return Array.from(inMemorySetups.values())
    .filter((s) => s.userId === userId && (!accountType || s.accountType === accountType))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function recordOrderLifecycleEvent(params: {
  internalOrderId?: string;
  brokerOrderId?: string | null;
  userId: string;
  accountType: TradingAccountType;
  symbol: string;
  source: TradeOriginSource;
  eventType: OrderLifecycleEventType;
  detail: string;
}): OrderLifecycleEvent {
  ensureLoaded();
  const ev: OrderLifecycleEvent = {
    eventId: `EVT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    internalOrderId: params.internalOrderId || `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    brokerOrderId: params.brokerOrderId ?? null,
    userId: params.userId,
    accountType: params.accountType,
    symbol: params.symbol.toUpperCase(),
    source: params.source,
    eventType: params.eventType,
    detail: params.detail,
    timestamp: new Date().toISOString(),
  };
  inMemoryEvents.push(ev);
  if (inMemoryEvents.length > MAX_EVENTS) {
    inMemoryEvents.splice(0, inMemoryEvents.length - MAX_EVENTS);
  }
  persistRegistry();
  return ev;
}

export function listOrderLifecycleEventsForUser(
  userId: string,
  accountType?: TradingAccountType,
  limit = 60
): OrderLifecycleEvent[] {
  ensureLoaded();
  return inMemoryEvents
    .filter((e) => e.userId === userId && (!accountType || e.accountType === accountType))
    .slice(-limit)
    .reverse();
}

export function resetAiSetupRegistryForTests(): void {
  inMemorySetups.clear();
  inMemoryEvents.length = 0;
  activeExecutionLocks.clear();
  loadedFromDisk = true;
}
