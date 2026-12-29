import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CodeDiagnosticItem,
  IndicatorParamSchemaItem,
  IndicatorStyleConfig,
  PublishedCustomIndicatorRuntime,
} from '../src/types/admin.ts';
import type { IndieHLineSpec } from '../shared/indieV5.ts';

export interface UserCustomIndicatorRecord {
  id: string;
  traderId: string;
  key: string;
  name: string;
  description: string;
  language: 'INDIE_V5' | 'TYPESCRIPT';
  source: string;
  reactSource: string;
  placement: 'OVERLAY' | 'PANE';
  compiledJs: string;
  compiledUiJs: string;
  tailwindClasses: string;
  paramsSchema: IndicatorParamSchemaItem[];
  defaultParams: Record<string, number | boolean | string>;
  defaultStyle: IndicatorStyleConfig;
  hlines?: IndieHLineSpec[];
  version: number;
  enabled: boolean;
  compileStatus: 'COMPILED' | 'ERROR';
  diagnostics: CodeDiagnosticItem[];
  securityIssues: string[];
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_FILE = path.join(DATA_DIR, 'user_custom_indicators.json');

interface StoreShape {
  indicators: UserCustomIndicatorRecord[];
}

function ensureStoreDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadStore(): StoreShape {
  try {
    ensureStoreDir();
    if (!fs.existsSync(STORE_FILE)) {
      return { indicators: [] };
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    if (!raw.trim()) return { indicators: [] };
    const parsed = JSON.parse(raw) as Partial<StoreShape>;
    return {
      indicators: Array.isArray(parsed.indicators) ? parsed.indicators : [],
    };
  } catch {
    return { indicators: [] };
  }
}

let state: StoreShape = loadStore();
let writeTimer: NodeJS.Timeout | null = null;

function writeStoreNow(): void {
  try {
    ensureStoreDir();
    const tmp = `${STORE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_FILE);
  } catch {
    // Non-fatal atomic persistence guard
  }
}

function scheduleSave(): void {
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    writeStoreNow();
  }, 150);
}

export function flushUserCustomIndicatorsSync(): void {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  writeStoreNow();
}

function slugifyKey(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return `usr_${base || 'indie'}_${crypto.randomUUID().slice(0, 6)}`;
}

export function listUserCustomIndicators(traderId: string): UserCustomIndicatorRecord[] {
  const cleanId = String(traderId || '').trim();
  if (!cleanId) return [];
  return state.indicators
    .filter((item) => item.traderId === cleanId)
    .map((item) => ({ ...item }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getUserCustomIndicatorById(
  traderId: string,
  id: string
): UserCustomIndicatorRecord | null {
  const cleanTrader = String(traderId || '').trim();
  const cleanId = String(id || '').trim();
  const found = state.indicators.find((item) => item.id === cleanId && item.traderId === cleanTrader);
  return found ? { ...found } : null;
}

export function createUserCustomIndicator(params: {
  traderId: string;
  name: string;
  description?: string;
  language?: 'INDIE_V5' | 'TYPESCRIPT';
  source: string;
  reactSource?: string;
  placement: 'OVERLAY' | 'PANE';
  compiledJs: string;
  compiledUiJs: string;
  tailwindClasses?: string;
  paramsSchema: IndicatorParamSchemaItem[];
  defaultParams: Record<string, number | boolean | string>;
  defaultStyle: IndicatorStyleConfig;
  hlines?: IndieHLineSpec[];
  enabled?: boolean;
  diagnostics?: CodeDiagnosticItem[];
  securityIssues?: string[];
}): UserCustomIndicatorRecord {
  const now = new Date().toISOString();
  const id = `UCI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const rec: UserCustomIndicatorRecord = {
    id,
    traderId: String(params.traderId || '').trim(),
    key: slugifyKey(params.name),
    name: params.name.trim().slice(0, 80),
    description: String(params.description || '').slice(0, 240),
    language: params.language === 'TYPESCRIPT' ? 'TYPESCRIPT' : 'INDIE_V5',
    source: params.source,
    reactSource: params.reactSource || '',
    placement: params.placement === 'PANE' ? 'PANE' : 'OVERLAY',
    compiledJs: params.compiledJs,
    compiledUiJs: params.compiledUiJs,
    tailwindClasses: params.tailwindClasses || '',
    paramsSchema: Array.isArray(params.paramsSchema) ? params.paramsSchema : [],
    defaultParams: params.defaultParams && typeof params.defaultParams === 'object' ? params.defaultParams : {},
    defaultStyle: params.defaultStyle,
    hlines: Array.isArray(params.hlines) ? params.hlines : [],
    version: 1,
    enabled: params.enabled !== false,
    compileStatus: params.compiledJs ? 'COMPILED' : 'ERROR',
    diagnostics: Array.isArray(params.diagnostics) ? params.diagnostics : [],
    securityIssues: Array.isArray(params.securityIssues) ? params.securityIssues : [],
    createdAt: now,
    updatedAt: now,
  };
  state.indicators.unshift(rec);
  writeStoreNow();
  return { ...rec };
}

export function updateUserCustomIndicator(
  traderId: string,
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    source: string;
    placement: 'OVERLAY' | 'PANE';
    compiledJs: string;
    compiledUiJs: string;
    paramsSchema: IndicatorParamSchemaItem[];
    defaultParams: Record<string, number | boolean | string>;
    defaultStyle: IndicatorStyleConfig;
    hlines: IndieHLineSpec[];
    enabled: boolean;
    compileStatus: 'COMPILED' | 'ERROR';
    diagnostics: CodeDiagnosticItem[];
    securityIssues: string[];
    lastError: string;
    bumpVersion: boolean;
  }>
): UserCustomIndicatorRecord | null {
  const cleanTrader = String(traderId || '').trim();
  const idx = state.indicators.findIndex((item) => item.id === id && item.traderId === cleanTrader);
  if (idx === -1) return null;
  const current = state.indicators[idx];
  const updated: UserCustomIndicatorRecord = {
    ...current,
    ...(typeof patch.name === 'string' && patch.name.trim() ? { name: patch.name.trim().slice(0, 80) } : {}),
    ...(typeof patch.description === 'string' ? { description: patch.description.slice(0, 240) } : {}),
    ...(typeof patch.source === 'string' ? { source: patch.source } : {}),
    ...(patch.placement === 'OVERLAY' || patch.placement === 'PANE' ? { placement: patch.placement } : {}),
    ...(typeof patch.compiledJs === 'string' ? { compiledJs: patch.compiledJs } : {}),
    ...(typeof patch.compiledUiJs === 'string' ? { compiledUiJs: patch.compiledUiJs } : {}),
    ...(Array.isArray(patch.paramsSchema) ? { paramsSchema: patch.paramsSchema } : {}),
    ...(patch.defaultParams && typeof patch.defaultParams === 'object' ? { defaultParams: patch.defaultParams } : {}),
    ...(patch.defaultStyle && typeof patch.defaultStyle === 'object'
      ? { defaultStyle: { ...current.defaultStyle, ...patch.defaultStyle } }
      : {}),
    ...(Array.isArray(patch.hlines) ? { hlines: patch.hlines } : {}),
    ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
    ...(patch.compileStatus === 'COMPILED' || patch.compileStatus === 'ERROR'
      ? { compileStatus: patch.compileStatus }
      : {}),
    ...(Array.isArray(patch.diagnostics) ? { diagnostics: patch.diagnostics } : {}),
    ...(Array.isArray(patch.securityIssues) ? { securityIssues: patch.securityIssues } : {}),
    ...(typeof patch.lastError === 'string' ? { lastError: patch.lastError } : {}),
    version: patch.bumpVersion ? current.version + 1 : current.version,
    updatedAt: new Date().toISOString(),
  };
  state.indicators[idx] = updated;
  scheduleSave();
  return { ...updated };
}

export function deleteUserCustomIndicator(traderId: string, id: string): boolean {
  const cleanTrader = String(traderId || '').trim();
  const idx = state.indicators.findIndex((item) => item.id === id && item.traderId === cleanTrader);
  if (idx === -1) return false;
  state.indicators.splice(idx, 1);
  writeStoreNow();
  return true;
}

export function toRuntimeUserIndicator(rec: UserCustomIndicatorRecord): PublishedCustomIndicatorRuntime {
  return {
    id: rec.id,
    key: rec.key,
    name: rec.name,
    description: rec.description,
    placement: rec.placement,
    compiledJs: rec.compiledJs,
    compiledUiJs: rec.compiledUiJs,
    tailwindClasses: rec.tailwindClasses,
    paramsSchema: rec.paramsSchema,
    defaultParams: rec.defaultParams,
    defaultStyle: rec.defaultStyle,
    version: rec.version,
    enabled: rec.enabled,
    defaultEnabled: rec.enabled,
    accessTier: 'FREE',
    lockedForUser: false,
    isUserOwned: true,
    language: rec.language,
    source: rec.source,
    compileStatus: rec.compileStatus,
    diagnostics: rec.diagnostics,
    updatedAt: rec.updatedAt,
  };
}
