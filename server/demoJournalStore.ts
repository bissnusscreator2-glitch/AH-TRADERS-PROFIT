import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DemoAiJournalEntry,
  DemoAiTradeReview,
  DemoJournalCloseReason,
  DemoJournalOutcome,
  DemoJournalSummary,
} from '../src/types/demoJournal.ts';

function resolveDataDir(): string {
  return path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
}

function resolveStorePath(): string {
  return path.join(resolveDataDir(), 'demo-ai-journal.json');
}

interface DemoJournalDiskFile {
  version: 1;
  accountType: 'DEMO';
  entries: DemoAiJournalEntry[];
  updatedAt: string;
}

function readAllFromDisk(): DemoAiJournalEntry[] {
  const filePath = resolveStorePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DemoJournalDiskFile>;
    if (!parsed || !Array.isArray(parsed.entries)) return [];
    // Strictly enforce DEMO-only isolation on read
    return parsed.entries.filter((e) => e && e.accountType === 'DEMO' && e.tradeId);
  } catch {
    return [];
  }
}

function writeAllToDisk(entries: DemoAiJournalEntry[]): void {
  const dataDir = resolveDataDir();
  const filePath = resolveStorePath();
  fs.mkdirSync(dataDir, { recursive: true });
  const payload: DemoJournalDiskFile = {
    version: 1,
    accountType: 'DEMO',
    entries: entries.slice(0, 2000),
    updatedAt: new Date().toISOString(),
  };
  const tmpPath = `${filePath}.tmp.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Idempotent insert keyed strictly by unique `tradeId`.
 * Returns `{ entry, created: true }` on first write or `{ entry, created: false }` if already recorded.
 */
export function saveDemoJournalEntryIdempotent(
  entry: DemoAiJournalEntry
): { entry: DemoAiJournalEntry; created: boolean } {
  if (entry.accountType !== 'DEMO') {
    throw new Error('Demo AI Journal only accepts DEMO account records.');
  }
  const existing = readAllFromDisk();
  const match = existing.find((e) => e.tradeId === entry.tradeId);
  if (match) {
    return { entry: match, created: false };
  }
  const next = [entry, ...existing];
  writeAllToDisk(next);
  return { entry, created: true };
}

export function updateDemoJournalReview(
  tradeId: string,
  review: DemoAiTradeReview
): DemoAiJournalEntry | null {
  const existing = readAllFromDisk();
  const idx = existing.findIndex((e) => e.tradeId === tradeId);
  if (idx === -1) return null;
  const updated: DemoAiJournalEntry = {
    ...existing[idx],
    aiReview: review,
    updatedAt: new Date().toISOString(),
  };
  existing[idx] = updated;
  writeAllToDisk(existing);
  return updated;
}

export function getDemoJournalEntryByTradeId(tradeId: string): DemoAiJournalEntry | null {
  const existing = readAllFromDisk();
  return existing.find((e) => e.tradeId === tradeId) || null;
}

export function listDemoJournalEntries(filters?: {
  search?: string;
  symbol?: string;
  dateFrom?: string;
  dateTo?: string;
  outcome?: DemoJournalOutcome | 'ALL';
  closeReason?: DemoJournalCloseReason | 'ALL';
}): { entries: DemoAiJournalEntry[]; summary: DemoJournalSummary } {
  const all = readAllFromDisk().sort(
    (a, b) => Date.parse(b.exitTimestamp) - Date.parse(a.exitTimestamp)
  );

  const summary: DemoJournalSummary = {
    totalClosedTrades: all.length,
    winningTrades: all.filter((e) => e.outcome === 'WIN').length,
    losingTrades: all.filter((e) => e.outcome === 'LOSS').length,
    breakevenTrades: all.filter((e) => e.outcome === 'BREAKEVEN').length,
    totalRealizedPnlUsd: Number(
      all.reduce((sum, e) => sum + (Number.isFinite(e.realizedPnlUsd) ? e.realizedPnlUsd : 0), 0).toFixed(2)
    ),
    pendingReviews: all.filter((e) => e.aiReview.status === 'PENDING').length,
    completedReviews: all.filter((e) => e.aiReview.status === 'COMPLETED').length,
  };

  let filtered = all;
  if (filters?.symbol?.trim()) {
    const sym = filters.symbol.trim().toUpperCase();
    filtered = filtered.filter((e) => e.symbol.toUpperCase().includes(sym));
  }
  if (filters?.dateFrom?.trim()) {
    const from = filters.dateFrom.trim();
    filtered = filtered.filter((e) => e.exitTimestamp.slice(0, 10) >= from);
  }
  if (filters?.dateTo?.trim()) {
    const to = filters.dateTo.trim();
    filtered = filtered.filter((e) => e.exitTimestamp.slice(0, 10) <= to);
  }
  if (filters?.outcome && filters.outcome !== 'ALL') {
    filtered = filtered.filter((e) => e.outcome === filters.outcome);
  }
  if (filters?.closeReason && filters.closeReason !== 'ALL') {
    filtered = filtered.filter((e) => e.closeReason === filters.closeReason);
  }
  if (filters?.search?.trim()) {
    const q = filters.search.trim().toLowerCase();
    filtered = filtered.filter((e) =>
      [
        e.tradeId,
        e.symbol,
        e.direction,
        e.setupType,
        e.entryReason,
        e.closeReason,
        e.closeReasonDetail,
        e.outcome,
        e.signalTradeCode || '',
        e.aiReview.whyWonOrLost,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }

  return { entries: filtered, summary };
}
