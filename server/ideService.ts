import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { addAuditLog } from './store.ts';
import { listDiagnostics } from './adminCenterStore.ts';
import { listAiErrorMonitorEntries } from './aiReliabilityStore.ts';
import {
  buildSharedAiRegistry,
  resolveModuleAiTarget,
  resolveRegistryTargetForTest,
} from './aiSelectionsStore.ts';
import { generateProviderText, sanitizeAiSecretText } from './aiProviders.ts';

const execFileAsync = promisify(execFile);

export const PROJECT_ROOT = path.resolve(process.cwd());
const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.join(PROJECT_ROOT, '.data'));
const BACKUPS_DIR = path.join(DATA_DIR, 'ide_backups');
const BACKUPS_INDEX_PATH = path.join(DATA_DIR, 'ide_backups_index.json');
const IMPORT_HISTORY_PATH = path.join(DATA_DIR, 'ide_import_history.json');
const PROBLEMS_PATH = path.join(DATA_DIR, 'ide_problems.json');
const DEPLOYMENTS_PATH = path.join(DATA_DIR, 'ide_deployments.json');
const IDE_CONFIG_PATH = path.join(DATA_DIR, 'ide_config.json');

const MAX_READ_BYTES = 1024 * 1024; // 1 MB text read limit
const MAX_WRITE_BYTES = 2 * 1024 * 1024; // 2 MB text write limit
const MAX_UPLOAD_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MB upload limit
const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB zip bomb guard

const IGNORED_TREE_DIRS = new Set([
  'node_modules',
  '.git',
  '.data',
  'dist',
  '.vite',
  '.cache',
  '.next',
  'build',
]);

const BLOCKED_EXECUTABLE_EXTS = new Set([
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bat',
  '.cmd',
  '.msi',
  '.ps1',
  '.vbs',
  '.scr',
  '.com',
  '.bin',
  '.apk',
  '.dmg',
]);

const ALLOWED_TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.json', '.css', '.scss', '.html', '.htm', '.xml', '.svg',
  '.md', '.txt', '.py', '.sql', '.yaml', '.yml', '.toml',
  '.ini', '.conf', '.gradle', '.kt', '.java', '.sh',
  '.rules', '.gitignore', '.example',
]);

const SECRET_FILE_PATTERNS = [
  /^\.env($|\.(?!example$).*)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.keystore$/i,
  /service[-_]?account.*\.json$/i,
  /\.session_secret$/i,
  /\.pin_state\.json$/i,
];

const SECRET_CONTENT_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'GitHub Token', regex: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g },
  { label: 'OpenAI / API Secret Key', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { label: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { label: 'Private Key Block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { label: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'Bearer JWT', regex: /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/gi },
  { label: 'Assigned Secret Value', regex: /\b(API_KEY|SECRET_KEY|GITHUB_TOKEN|VERCEL_TOKEN|ADMIN_PASSCODE|SESSION_SECRET|PRIVATE_KEY)\s*[:=]\s*['"]?[A-Za-z0-9_/+=-]{12,}['"]?/gi },
];

export interface IdeTreeNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  mtime?: string;
  ext?: string;
  protected?: boolean;
  children?: IdeTreeNode[];
}

export interface IdeBackupRecord {
  id: string;
  filePath: string;
  backupFile: string;
  sha256: string;
  size: number;
  actor: string;
  reason: string;
  createdAt: string;
}

export interface IdeImportHistoryRecord {
  id: string;
  name: string;
  admin: string;
  destination: string;
  mode: 'files' | 'folder' | 'zip';
  totalFiles: number;
  importedFiles: number;
  skippedFiles: number;
  failedFiles: number;
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
  errors: string[];
  warnings: string[];
  createdAt: string;
}

export type IdeProblemSeverity = 'ERROR' | 'WARNING' | 'INFO';
export type IdeProblemSource =
  | 'TYPESCRIPT'
  | 'BUILD'
  | 'RUNTIME'
  | 'API'
  | 'AI_PROVIDER'
  | 'IMPORT'
  | 'DATABASE'
  | 'WEBSOCKET'
  | 'DIAGNOSTIC';

export interface IdeProblemRecord {
  id: string;
  fingerprint: string;
  severity: IdeProblemSeverity;
  source: IdeProblemSource;
  code: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  stack?: string;
  module?: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  ackReason?: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt?: string;
}

export interface IdeDeploymentRecord {
  id: string;
  environment: 'preview' | 'production';
  branch: string;
  commitSha?: string;
  url?: string;
  status: 'READY' | 'BUILDING' | 'ERROR' | 'QUEUED' | 'CANCELED';
  triggeredBy: string;
  message: string;
  createdAt: string;
}

export interface IdeConfig {
  activeBranch: string;
  githubRepoOverride?: string;
  maxUploadMb: number;
  autoSaveEnabled: boolean;
  updatedAt: string;
}

export interface IdeSecretFinding {
  file: string;
  label: string;
  count: number;
}

export interface IdeImportPreviewItem {
  targetPath: string;
  originalName: string;
  size: number;
  status: 'NEW' | 'DUPLICATE' | 'BLOCKED' | 'UNSUPPORTED';
  reason?: string;
  secretFindings: string[];
  selectedAction: 'import' | 'replace' | 'rename' | 'skip';
  contentBase64?: string;
}

function ensureDataDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  ensureDataDir();
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function sha256Text(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function normalizeRelativePath(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/')
    .trim();
  if (!cleaned) return '';
  const parts = cleaned.split('/');
  for (const part of parts) {
    if (part === '..' || part === '.') {
      throw new Error(`Invalid path segment "${part}". Path traversal is blocked.`);
    }
    if (part.includes('\0')) {
      throw new Error('Null byte in path is not allowed.');
    }
  }
  return parts.join('/');
}

export function isSecretFileName(relPath: string): boolean {
  const base = path.posix.basename(relPath.replace(/\\/g, '/'));
  return SECRET_FILE_PATTERNS.some((re) => re.test(base));
}

export function isBlockedRootSegment(relPath: string): boolean {
  const segs = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  return segs.some((s) => IGNORED_TREE_DIRS.has(s));
}

export function resolveSafeProjectPath(rawRelPath: string, allowRoot = false): { absPath: string; relPath: string } {
  const relPath = normalizeRelativePath(rawRelPath);
  if (!relPath && !allowRoot) {
    throw new Error('File or folder path is required.');
  }
  if (relPath && isBlockedRootSegment(relPath)) {
    throw new Error(`Access to protected directory in "${relPath}" is restricted.`);
  }
  if (relPath && isSecretFileName(relPath)) {
    throw new Error(`Access to sensitive file "${relPath}" is blocked for security.`);
  }
  const absPath = relPath ? path.resolve(PROJECT_ROOT, relPath) : PROJECT_ROOT;
  if (absPath !== PROJECT_ROOT && !absPath.startsWith(PROJECT_ROOT + path.sep)) {
    throw new Error('Resolved path escapes the project root directory.');
  }
  // Symlink escape guard when target already exists
  if (fs.existsSync(absPath)) {
    const real = fs.realpathSync(absPath);
    const realRoot = fs.realpathSync(PROJECT_ROOT);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
      throw new Error('Symlink target escapes the project root directory.');
    }
  }
  return { absPath, relPath };
}

export function scanContentForSecrets(content: string): Array<{ label: string; count: number }> {
  const findings: Array<{ label: string; count: number }> = [];
  for (const rule of SECRET_CONTENT_PATTERNS) {
    rule.regex.lastIndex = 0;
    const matches = content.match(rule.regex);
    if (matches && matches.length > 0) {
      findings.push({ label: rule.label, count: matches.length });
    }
  }
  return findings;
}

export function redactSecretsForAi(content: string): string {
  let redacted = content;
  for (const rule of SECRET_CONTENT_PATTERNS) {
    rule.regex.lastIndex = 0;
    redacted = redacted.replace(rule.regex, `[REDACTED:${rule.label}]`);
  }
  return sanitizeAiSecretText(redacted);
}

export function getIdeConfig(): IdeConfig {
  const fallback: IdeConfig = {
    activeBranch: (process.env.GITHUB_DEFAULT_BRANCH || 'development').trim() || 'development',
    maxUploadMb: 25,
    autoSaveEnabled: false,
    updatedAt: new Date().toISOString(),
  };
  return { ...fallback, ...readJsonFile<Partial<IdeConfig>>(IDE_CONFIG_PATH, {}) };
}

export function updateIdeConfig(patch: Partial<IdeConfig>, actor: string): IdeConfig {
  const current = getIdeConfig();
  const next: IdeConfig = {
    ...current,
    ...(typeof patch.activeBranch === 'string' && patch.activeBranch.trim()
      ? { activeBranch: patch.activeBranch.trim().replace(/[^a-zA-Z0-9._/-]/g, '') }
      : {}),
    ...(typeof patch.githubRepoOverride === 'string'
      ? { githubRepoOverride: patch.githubRepoOverride.trim().slice(0, 120) }
      : {}),
    ...(typeof patch.maxUploadMb === 'number' && Number.isFinite(patch.maxUploadMb)
      ? { maxUploadMb: Math.max(1, Math.min(50, Math.round(patch.maxUploadMb))) }
      : {}),
    ...(typeof patch.autoSaveEnabled === 'boolean' ? { autoSaveEnabled: patch.autoSaveEnabled } : {}),
    updatedAt: new Date().toISOString(),
  };
  writeJsonFile(IDE_CONFIG_PATH, next);
  addAuditLog(actor, 'IDE_CONFIG_UPDATED', 'ide_config', `branch=${next.activeBranch} autoSave=${next.autoSaveEnabled}`);
  return next;
}

// --------------------- File Explorer & CRUD ---------------------

export function buildProjectFileTree(subPath = '', maxDepth = 6): IdeTreeNode[] {
  const { absPath: startAbs, relPath: startRel } = resolveSafeProjectPath(subPath, true);
  if (!fs.existsSync(startAbs) || !fs.statSync(startAbs).isDirectory()) {
    throw new Error(`Directory "${subPath || '/'}" does not exist.`);
  }

  const walk = (dirAbs: string, dirRel: string, depth: number): IdeTreeNode[] => {
    if (depth > maxDepth) return [];
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return [];
    }

    const nodes: IdeTreeNode[] = [];
    for (const entry of entries) {
      if (IGNORED_TREE_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
      if (isSecretFileName(entry.name)) continue;

      const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      const full = path.join(dirAbs, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;

      if (stat.isDirectory()) {
        nodes.push({
          name: entry.name,
          path: rel,
          type: 'directory',
          mtime: stat.mtime.toISOString(),
          children: walk(full, rel, depth + 1),
        });
      } else if (stat.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        nodes.push({
          name: entry.name,
          path: rel,
          type: 'file',
          size: stat.size,
          mtime: stat.mtime.toISOString(),
          ext,
          protected: isSecretFileName(rel),
        });
      }
    }

    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return nodes;
  };

  return walk(startAbs, startRel, 0);
}

export function readProjectFile(rawPath: string): {
  path: string;
  content: string;
  sha256: string;
  size: number;
  mtime: string;
  language: string;
  secretWarnings: Array<{ label: string; count: number }>;
} {
  const { absPath, relPath } = resolveSafeProjectPath(rawPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`File "${relPath}" not found.`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`"${relPath}" is a directory, not a file.`);
  }
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(`File "${relPath}" (${(stat.size / 1024).toFixed(0)} KB) exceeds the ${MAX_READ_BYTES / 1024} KB editor limit.`);
  }
  const buf = fs.readFileSync(absPath);
  // Reject likely binary files containing NUL bytes
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      throw new Error(`File "${relPath}" appears to be binary and cannot be opened in the text editor.`);
    }
  }
  const content = buf.toString('utf8');
  return {
    path: relPath,
    content,
    sha256: sha256Text(buf),
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    language: inferMonacoLanguage(relPath),
    secretWarnings: scanContentForSecrets(content),
  };
}

export function inferMonacoLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.ts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'javascript';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.xml') || lower.endsWith('.svg')) return 'xml';
  if (lower.endsWith('.sh')) return 'shell';
  if (lower.endsWith('.env.example') || lower.endsWith('.ini')) return 'ini';
  return 'plaintext';
}

function createBackupForFile(absPath: string, relPath: string, actor: string, reason: string): IdeBackupRecord | null {
  try {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    ensureDataDir();
    const content = fs.readFileSync(absPath);
    const id = `bak-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    const backupFile = `${id}__${safeName}`;
    fs.writeFileSync(path.join(BACKUPS_DIR, backupFile), content);

    const rec: IdeBackupRecord = {
      id,
      filePath: relPath,
      backupFile,
      sha256: sha256Text(content),
      size: content.length,
      actor,
      reason,
      createdAt: new Date().toISOString(),
    };
    const index = readJsonFile<IdeBackupRecord[]>(BACKUPS_INDEX_PATH, []);
    index.unshift(rec);
    writeJsonFile(BACKUPS_INDEX_PATH, index.slice(0, 300));
    return rec;
  } catch {
    return null;
  }
}

export function listIdeBackups(filePathFilter?: string): IdeBackupRecord[] {
  const index = readJsonFile<IdeBackupRecord[]>(BACKUPS_INDEX_PATH, []);
  if (!filePathFilter) return index;
  const norm = filePathFilter.replace(/\\/g, '/').toLowerCase();
  return index.filter((b) => b.filePath.toLowerCase() === norm || b.filePath.toLowerCase().includes(norm));
}

export function readIdeBackupContent(backupId: string): { record: IdeBackupRecord; content: string } {
  const index = readJsonFile<IdeBackupRecord[]>(BACKUPS_INDEX_PATH, []);
  const rec = index.find((b) => b.id === backupId);
  if (!rec) throw new Error('Backup record not found.');
  const bakAbs = path.resolve(BACKUPS_DIR, rec.backupFile);
  if (!bakAbs.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(bakAbs)) {
    throw new Error('Backup file is missing or invalid.');
  }
  return { record: rec, content: fs.readFileSync(bakAbs, 'utf8') };
}

export function restoreIdeBackup(backupId: string, actor: string): {
  ok: true;
  filePath: string;
  sha256: string;
  safetyBackupId: string | null;
} {
  const { record, content } = readIdeBackupContent(backupId);
  const { absPath, relPath } = resolveSafeProjectPath(record.filePath);
  const safety = createBackupForFile(absPath, relPath, actor, `Pre-restore safety snapshot before ${backupId}`);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf8');
  addAuditLog(actor, 'IDE_BACKUP_RESTORED', relPath, `Restored ${relPath} from ${backupId}`);
  return {
    ok: true,
    filePath: relPath,
    sha256: sha256Text(content),
    safetyBackupId: safety?.id || null,
  };
}

export function saveProjectFile(params: {
  path: string;
  content: string;
  actor: string;
  expectedSha256?: string;
  reason?: string;
  createOnly?: boolean;
}): {
  ok: true;
  path: string;
  sha256: string;
  size: number;
  mtime: string;
  backupId: string | null;
  secretWarnings: Array<{ label: string; count: number }>;
} {
  const { absPath, relPath } = resolveSafeProjectPath(params.path);
  const content = typeof params.content === 'string' ? params.content : '';
  const byteLen = Buffer.byteLength(content, 'utf8');
  if (byteLen > MAX_WRITE_BYTES) {
    throw new Error(`File exceeds maximum allowed size (${MAX_WRITE_BYTES / 1024 / 1024} MB).`);
  }

  const exists = fs.existsSync(absPath);
  if (params.createOnly && exists) {
    throw new Error(`File "${relPath}" already exists.`);
  }
  if (exists && fs.statSync(absPath).isDirectory()) {
    throw new Error(`"${relPath}" is a directory.`);
  }

  if (exists && params.expectedSha256) {
    const currentHash = sha256Text(fs.readFileSync(absPath));
    if (currentHash !== params.expectedSha256) {
      throw new Error(`Conflict detected: "${relPath}" was modified on disk since you opened it. Reload before saving.`);
    }
  }

  const backup = exists ? createBackupForFile(absPath, relPath, params.actor, params.reason || 'IDE save') : null;
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmp = `${absPath}.ide_tmp_${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, absPath);

  const stat = fs.statSync(absPath);
  const secretWarnings = scanContentForSecrets(content);
  addAuditLog(
    params.actor,
    exists ? 'IDE_FILE_SAVED' : 'IDE_FILE_CREATED',
    relPath,
    `${relPath} (${byteLen} bytes)${backup ? ` backup=${backup.id}` : ''}`
  );
  return {
    ok: true,
    path: relPath,
    sha256: sha256Text(content),
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    backupId: backup?.id || null,
    secretWarnings,
  };
}

export function createProjectFolder(rawPath: string, actor: string): { ok: true; path: string } {
  const { absPath, relPath } = resolveSafeProjectPath(rawPath);
  if (fs.existsSync(absPath)) {
    throw new Error(`"${relPath}" already exists.`);
  }
  fs.mkdirSync(absPath, { recursive: true });
  addAuditLog(actor, 'IDE_FOLDER_CREATED', relPath, `Created folder ${relPath}`);
  return { ok: true, path: relPath };
}

export function renameOrMoveProjectEntry(fromRaw: string, toRaw: string, actor: string): {
  ok: true;
  from: string;
  to: string;
} {
  const src = resolveSafeProjectPath(fromRaw);
  const dst = resolveSafeProjectPath(toRaw);
  if (!fs.existsSync(src.absPath)) {
    throw new Error(`Source "${src.relPath}" not found.`);
  }
  if (fs.existsSync(dst.absPath)) {
    throw new Error(`Destination "${dst.relPath}" already exists.`);
  }
  if (src.absPath === dst.absPath) {
    return { ok: true, from: src.relPath, to: dst.relPath };
  }
  if (fs.statSync(src.absPath).isFile()) {
    createBackupForFile(src.absPath, src.relPath, actor, `Pre-move backup -> ${dst.relPath}`);
  }
  fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
  fs.renameSync(src.absPath, dst.absPath);
  addAuditLog(actor, 'IDE_ENTRY_MOVED', dst.relPath, `${src.relPath} -> ${dst.relPath}`);
  return { ok: true, from: src.relPath, to: dst.relPath };
}

export function duplicateProjectFile(fromRaw: string, toRaw: string, actor: string): {
  ok: true;
  from: string;
  to: string;
} {
  const src = resolveSafeProjectPath(fromRaw);
  const dst = resolveSafeProjectPath(toRaw);
  if (!fs.existsSync(src.absPath) || !fs.statSync(src.absPath).isFile()) {
    throw new Error(`Source file "${src.relPath}" not found.`);
  }
  if (fs.existsSync(dst.absPath)) {
    throw new Error(`Destination "${dst.relPath}" already exists.`);
  }
  fs.mkdirSync(path.dirname(dst.absPath), { recursive: true });
  fs.copyFileSync(src.absPath, dst.absPath);
  addAuditLog(actor, 'IDE_FILE_DUPLICATED', dst.relPath, `${src.relPath} -> ${dst.relPath}`);
  return { ok: true, from: src.relPath, to: dst.relPath };
}

export function deleteProjectEntry(rawPath: string, actor: string, confirmed: boolean): {
  ok: true;
  path: string;
  backupId: string | null;
} {
  if (!confirmed) {
    throw new Error('Explicit confirmation is required before deleting files or folders.');
  }
  const { absPath, relPath } = resolveSafeProjectPath(rawPath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`"${relPath}" not found.`);
  }
  const criticalFiles = new Set(['package.json', 'server.ts', 'index.html', 'vite.config.ts', 'tsconfig.json']);
  if (criticalFiles.has(relPath)) {
    throw new Error(`"${relPath}" is a critical root file and cannot be deleted directly from the IDE.`);
  }
  const stat = fs.statSync(absPath);
  let backupId: string | null = null;
  if (stat.isFile()) {
    backupId = createBackupForFile(absPath, relPath, actor, 'Pre-delete backup')?.id || null;
    fs.unlinkSync(absPath);
  } else {
    fs.rmSync(absPath, { recursive: true, force: false });
  }
  addAuditLog(actor, 'IDE_ENTRY_DELETED', relPath, `${relPath}${backupId ? ` backup=${backupId}` : ''}`);
  return { ok: true, path: relPath, backupId };
}

export function searchProjectFiles(query: string, mode: 'name' | 'content' = 'content', limit = 100): Array<{
  path: string;
  line?: number;
  column?: number;
  preview?: string;
}> {
  const q = String(query || '').trim();
  if (!q) return [];
  const lowerQ = q.toLowerCase();
  const results: Array<{ path: string; line?: number; column?: number; preview?: string }> = [];

  const walk = (dirAbs: string, dirRel: string) => {
    if (results.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (IGNORED_TREE_DIRS.has(entry.name)) continue;
      if (isSecretFileName(entry.name)) continue;
      const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      const full = path.join(dirAbs, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(full, rel);
      } else if (stat.isFile()) {
        if (mode === 'name') {
          if (rel.toLowerCase().includes(lowerQ)) {
            results.push({ path: rel });
          }
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        if (stat.size > 512 * 1024 || (!ALLOWED_TEXT_EXTS.has(ext) && ext !== '')) continue;
        let text: string;
        try {
          text = fs.readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        if (text.includes('\0')) continue;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length && results.length < limit; i++) {
          const idx = lines[i].toLowerCase().indexOf(lowerQ);
          if (idx !== -1) {
            results.push({
              path: rel,
              line: i + 1,
              column: idx + 1,
              preview: lines[i].trim().slice(0, 180),
            });
          }
        }
      }
    }
  };

  walk(PROJECT_ROOT, '');
  return results;
}

// --------------------- File Upload & Import Manager ---------------------

export function previewUploadedFiles(params: {
  files: Array<{ originalName: string; relativePath?: string; buffer: Buffer }>;
  destination: string;
}): {
  destination: string;
  mode: 'files' | 'folder' | 'zip';
  totalFiles: number;
  totalBytes: number;
  duplicates: number;
  blocked: number;
  unsupported: number;
  secretWarnings: IdeSecretFinding[];
  items: IdeImportPreviewItem[];
} {
  const destSafe = resolveSafeProjectPath(params.destination || '', true);
  const items: IdeImportPreviewItem[] = [];
  const secretWarnings: IdeSecretFinding[] = [];
  let totalBytes = 0;
  let mode: 'files' | 'folder' | 'zip' = 'files';

  const evaluateCandidate = (rawRel: string, originalName: string, buf: Buffer) => {
    totalBytes += buf.length;
    if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) {
      items.push({
        targetPath: rawRel,
        originalName,
        size: buf.length,
        status: 'BLOCKED',
        reason: `Total import exceeds ${MAX_UPLOAD_TOTAL_BYTES / 1024 / 1024} MB limit.`,
        secretFindings: [],
        selectedAction: 'skip',
      });
      return;
    }

    let safeRel: string;
    try {
      const joined = destSafe.relPath ? `${destSafe.relPath}/${rawRel}` : rawRel;
      safeRel = normalizeRelativePath(joined);
    } catch (e) {
      items.push({
        targetPath: rawRel,
        originalName,
        size: buf.length,
        status: 'BLOCKED',
        reason: e instanceof Error ? e.message : 'Invalid path.',
        secretFindings: [],
        selectedAction: 'skip',
      });
      return;
    }

    if (isSecretFileName(safeRel) || isBlockedRootSegment(safeRel)) {
      items.push({
        targetPath: safeRel,
        originalName,
        size: buf.length,
        status: 'BLOCKED',
        reason: 'Protected/secret filename blocked from import.',
        secretFindings: [],
        selectedAction: 'skip',
      });
      return;
    }

    const ext = path.extname(safeRel).toLowerCase();
    if (BLOCKED_EXECUTABLE_EXTS.has(ext)) {
      items.push({
        targetPath: safeRel,
        originalName,
        size: buf.length,
        status: 'BLOCKED',
        reason: `Executable file type (${ext}) is blocked for security.`,
        secretFindings: [],
        selectedAction: 'skip',
      });
      return;
    }

    const isText = ALLOWED_TEXT_EXTS.has(ext) || ext === '';
    let findings: string[] = [];
    if (isText) {
      const txt = buf.toString('utf8');
      if (!txt.includes('\0')) {
        const scanned = scanContentForSecrets(txt);
        if (scanned.length > 0) {
          findings = scanned.map((s) => `${s.label} (${s.count})`);
          for (const s of scanned) {
            secretWarnings.push({ file: safeRel, label: s.label, count: s.count });
          }
        }
      }
    }

    const absTarget = path.resolve(PROJECT_ROOT, safeRel);
    const exists = fs.existsSync(absTarget);
    const isUnsupported = !isText && !['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff2', '.svg'].includes(ext);

    items.push({
      targetPath: safeRel,
      originalName,
      size: buf.length,
      status: isUnsupported ? 'UNSUPPORTED' : exists ? 'DUPLICATE' : 'NEW',
      reason: isUnsupported
        ? `Unsupported extension (${ext}).`
        : exists
          ? 'File already exists in repository.'
          : undefined,
      secretFindings: findings,
      selectedAction: isUnsupported ? 'skip' : exists ? 'skip' : 'import',
    });
  };

  for (const f of params.files) {
    const ext = path.extname(f.originalName).toLowerCase();
    if (ext === '.zip') {
      mode = 'zip';
      let zip: AdmZip;
      try {
        zip = new AdmZip(f.buffer);
      } catch (e) {
        items.push({
          targetPath: f.originalName,
          originalName: f.originalName,
          size: f.buffer.length,
          status: 'BLOCKED',
          reason: `Invalid ZIP archive: ${e instanceof Error ? e.message : 'corrupt file'}`,
          secretFindings: [],
          selectedAction: 'skip',
        });
        continue;
      }
      const entries = zip.getEntries();
      if (entries.length > MAX_ZIP_ENTRIES) {
        items.push({
          targetPath: f.originalName,
          originalName: f.originalName,
          size: f.buffer.length,
          status: 'BLOCKED',
          reason: `ZIP contains ${entries.length} entries (max ${MAX_ZIP_ENTRIES}).`,
          secretFindings: [],
          selectedAction: 'skip',
        });
        continue;
      }
      let uncompressed = 0;
      for (const entry of entries) {
        if (entry.isDirectory) continue;
        const entryName = entry.entryName.replace(/\\/g, '/');
        if (entryName.startsWith('/') || entryName.includes('../') || /^[A-Za-z]:/.test(entryName)) {
          items.push({
            targetPath: entryName,
            originalName: entry.name,
            size: entry.header.size || 0,
            status: 'BLOCKED',
            reason: 'Path traversal ZIP entry blocked.',
            secretFindings: [],
            selectedAction: 'skip',
          });
          continue;
        }
        if (IGNORED_TREE_DIRS.has(entryName.split('/')[0])) continue;
        const data = entry.getData();
        uncompressed += data.length;
        if (uncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
          items.push({
            targetPath: entryName,
            originalName: entry.name,
            size: data.length,
            status: 'BLOCKED',
            reason: 'ZIP exceeds maximum uncompressed size safety limit.',
            secretFindings: [],
            selectedAction: 'skip',
          });
          break;
        }
        evaluateCandidate(entryName, entry.name, data);
      }
    } else {
      const relCandidate = (f.relativePath || f.originalName).replace(/\\/g, '/');
      if (relCandidate.includes('/')) mode = 'folder';
      evaluateCandidate(relCandidate, f.originalName, f.buffer);
    }
  }

  return {
    destination: destSafe.relPath || '/',
    mode,
    totalFiles: items.length,
    totalBytes,
    duplicates: items.filter((i) => i.status === 'DUPLICATE').length,
    blocked: items.filter((i) => i.status === 'BLOCKED').length,
    unsupported: items.filter((i) => i.status === 'UNSUPPORTED').length,
    secretWarnings,
    items,
  };
}

export function applyUploadedImport(params: {
  files: Array<{ originalName: string; relativePath?: string; buffer: Buffer }>;
  destination: string;
  decisions: Record<string, 'import' | 'replace' | 'rename' | 'skip'>;
  confirmOverwrite: boolean;
  importName?: string;
  actor: string;
}): IdeImportHistoryRecord {
  const preview = previewUploadedFiles({ files: params.files, destination: params.destination });
  const contentMap = new Map<string, Buffer>();

  const destSafe = resolveSafeProjectPath(params.destination || '', true);
  for (const f of params.files) {
    const ext = path.extname(f.originalName).toLowerCase();
    if (ext === '.zip') {
      const zip = new AdmZip(f.buffer);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const entryName = entry.entryName.replace(/\\/g, '/');
        if (entryName.startsWith('/') || entryName.includes('../') || /^[A-Za-z]:/.test(entryName)) continue;
        try {
          const joined = destSafe.relPath ? `${destSafe.relPath}/${entryName}` : entryName;
          contentMap.set(normalizeRelativePath(joined), entry.getData());
        } catch {
          // ignored (blocked during preview)
        }
      }
    } else {
      const relCandidate = (f.relativePath || f.originalName).replace(/\\/g, '/');
      try {
        const joined = destSafe.relPath ? `${destSafe.relPath}/${relCandidate}` : relCandidate;
        contentMap.set(normalizeRelativePath(joined), f.buffer);
      } catch {
        // ignored
      }
    }
  }

  let importedFiles = 0;
  let skippedFiles = 0;
  let failedFiles = 0;
  const errors: string[] = [];
  const warnings: string[] = preview.secretWarnings.map((w) => `Potential ${w.label} detected in ${w.file}`);

  for (const item of preview.items) {
    if (item.status === 'BLOCKED' || item.status === 'UNSUPPORTED') {
      skippedFiles++;
      continue;
    }
    const action = params.decisions[item.targetPath] || item.selectedAction;
    if (action === 'skip') {
      skippedFiles++;
      continue;
    }
    const buf = contentMap.get(item.targetPath);
    if (!buf) {
      failedFiles++;
      errors.push(`Missing file payload for ${item.targetPath}`);
      continue;
    }
    try {
      let targetRel = item.targetPath;
      if (item.status === 'DUPLICATE') {
        if (action === 'replace') {
          if (!params.confirmOverwrite) {
            skippedFiles++;
            errors.push(`Skipped ${item.targetPath}: overwrite confirmation required.`);
            continue;
          }
        } else if (action === 'rename') {
          const ext = path.posix.extname(targetRel);
          const base = targetRel.slice(0, targetRel.length - ext.length);
          let n = 1;
          while (fs.existsSync(path.resolve(PROJECT_ROOT, `${base}.import_${n}${ext}`))) n++;
          targetRel = `${base}.import_${n}${ext}`;
        }
      }

      const { absPath, relPath } = resolveSafeProjectPath(targetRel);
      if (fs.existsSync(absPath)) {
        createBackupForFile(absPath, relPath, params.actor, `Pre-import backup (${params.importName || 'upload'})`);
      }
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, buf);
      importedFiles++;
    } catch (e) {
      failedFiles++;
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`${item.targetPath}: ${msg}`);
      recordIdeProblem({
        severity: 'ERROR',
        source: 'IMPORT',
        code: 'IMPORT_FAILED',
        message: msg,
        file: item.targetPath,
        module: 'File Import Manager',
      });
    }
  }

  const record: IdeImportHistoryRecord = {
    id: `imp-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
    name: params.importName || (preview.mode === 'zip' ? params.files[0]?.originalName || 'ZIP Import' : `${preview.totalFiles} file(s)`),
    admin: params.actor,
    destination: preview.destination,
    mode: preview.mode,
    totalFiles: preview.totalFiles,
    importedFiles,
    skippedFiles,
    failedFiles,
    status: failedFiles > 0 && importedFiles === 0 ? 'FAILED' : failedFiles > 0 ? 'PARTIAL' : 'COMPLETED',
    errors,
    warnings,
    createdAt: new Date().toISOString(),
  };

  const history = readJsonFile<IdeImportHistoryRecord[]>(IMPORT_HISTORY_PATH, []);
  history.unshift(record);
  writeJsonFile(IMPORT_HISTORY_PATH, history.slice(0, 100));
  addAuditLog(
    params.actor,
    'IDE_FILES_IMPORTED',
    record.destination,
    `${record.name} -> ${record.destination} (ok=${importedFiles}, skip=${skippedFiles}, fail=${failedFiles})`
  );
  return record;
}

export function listImportHistory(): IdeImportHistoryRecord[] {
  return readJsonFile<IdeImportHistoryRecord[]>(IMPORT_HISTORY_PATH, []);
}

// --------------------- Problems & Error History ---------------------

export function recordIdeProblem(input: {
  severity: IdeProblemSeverity;
  source: IdeProblemSource;
  code: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  stack?: string;
  module?: string;
}): IdeProblemRecord {
  const problems = readJsonFile<IdeProblemRecord[]>(PROBLEMS_PATH, []);
  const normFile = input.file ? input.file.replace(/\\/g, '/').replace(PROJECT_ROOT.replace(/\\/g, '/') + '/', '') : '';
  const fingerprint = sha256Text(
    `${input.source}|${input.code}|${normFile}|${input.line || 0}|${input.message.slice(0, 160)}`
  ).slice(0, 16);
  const now = new Date().toISOString();
  const existing = problems.find((p) => p.fingerprint === fingerprint);
  if (existing) {
    existing.count += 1;
    existing.lastSeenAt = now;
    if (existing.status === 'RESOLVED') existing.status = 'OPEN';
    writeJsonFile(PROBLEMS_PATH, problems.slice(0, 400));
    return existing;
  }
  const rec: IdeProblemRecord = {
    id: `prb-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
    fingerprint,
    severity: input.severity,
    source: input.source,
    code: input.code,
    message: sanitizeAiSecretText(input.message).slice(0, 800),
    ...(normFile ? { file: normFile } : {}),
    ...(input.line ? { line: input.line } : {}),
    ...(input.column ? { column: input.column } : {}),
    ...(input.stack ? { stack: sanitizeAiSecretText(input.stack).slice(0, 2000) } : {}),
    ...(input.module ? { module: input.module } : {}),
    status: 'OPEN',
    count: 1,
    firstSeenAt: now,
    lastSeenAt: now,
  };
  problems.unshift(rec);
  writeJsonFile(PROBLEMS_PATH, problems.slice(0, 400));
  return rec;
}

export function listAggregatedProblems(filters?: {
  severity?: string;
  source?: string;
  status?: string;
  q?: string;
}): IdeProblemRecord[] {
  const stored = readJsonFile<IdeProblemRecord[]>(PROBLEMS_PATH, []);
  const combined: IdeProblemRecord[] = [...stored];

  // Live merge from AI Error Monitor (real errors, deduplicated by fingerprint)
  const seen = new Set(combined.map((p) => p.fingerprint));
  try {
    const aiErrors = listAiErrorMonitorEntries();
    for (const e of aiErrors.slice(0, 60)) {
      const fp = `ai-${e.id}`;
      if (seen.has(fp)) continue;
      seen.add(fp);
      combined.push({
        id: fp,
        fingerprint: fp,
        severity: 'ERROR',
        source: 'AI_PROVIDER',
        code: e.httpStatus ? `HTTP_${e.httpStatus}` : (e.errorCategory || 'AI_ERROR'),
        message: `${e.providerName || e.providerId} (${e.modelName || '—'}): ${e.exactProviderMessage || 'Provider error'}`,
        module: e.affectedModule || 'AI Provider',
        status: e.status === 'RESOLVED' ? 'RESOLVED' : 'OPEN',
        count: e.frequency || 1,
        firstSeenAt: e.firstOccurrenceAt || e.lastOccurrenceAt || new Date().toISOString(),
        lastSeenAt: e.lastOccurrenceAt || new Date().toISOString(),
      });
    }
  } catch {
    // non-fatal
  }

  // Live merge from AH Errors diagnostics log
  try {
    const diags = listDiagnostics();
    for (const d of diags.slice(0, 60)) {
      const fp = `diag-${d.id}`;
      if (seen.has(fp)) continue;
      seen.add(fp);
      combined.push({
        id: fp,
        fingerprint: fp,
        severity: d.severity === 'ERROR' ? 'ERROR' : d.severity === 'WARN' ? 'WARNING' : 'INFO',
        source: 'DIAGNOSTIC',
        code: d.source || 'SYSTEM',
        message: d.message,
        module: d.source || 'System',
        status: d.resolved ? 'RESOLVED' : 'OPEN',
        count: d.occurrences ?? 1,
        firstSeenAt: d.createdAt,
        lastSeenAt: d.lastSeenAt || d.createdAt,
      });
    }
  } catch {
    // non-fatal
  }

  let out = combined;
  if (filters?.severity && filters.severity !== 'ALL') {
    out = out.filter((p) => p.severity === filters.severity);
  }
  if (filters?.source && filters.source !== 'ALL') {
    out = out.filter((p) => p.source === filters.source);
  }
  if (filters?.status && filters.status !== 'ALL') {
    out = out.filter((p) => p.status === filters.status);
  }
  if (filters?.q) {
    const q = filters.q.toLowerCase();
    out = out.filter(
      (p) =>
        p.message.toLowerCase().includes(q) ||
        (p.file || '').toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        (p.module || '').toLowerCase().includes(q)
    );
  }
  return out.sort((a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime());
}

export function updateProblemStatus(
  id: string,
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED',
  ackReason: string | undefined,
  actor: string
): IdeProblemRecord | null {
  const problems = readJsonFile<IdeProblemRecord[]>(PROBLEMS_PATH, []);
  const rec = problems.find((p) => p.id === id);
  if (!rec) return null;
  rec.status = status;
  if (ackReason) rec.ackReason = ackReason.slice(0, 300);
  if (status === 'RESOLVED') rec.resolvedAt = new Date().toISOString();
  writeJsonFile(PROBLEMS_PATH, problems);
  addAuditLog(actor, 'IDE_PROBLEM_UPDATED', id, `${id} -> ${status}${ackReason ? `: ${ackReason}` : ''}`);
  return rec;
}

function parseTscDiagnostics(output: string): Array<{ file: string; line: number; column: number; code: string; message: string }> {
  const regex = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/gm;
  const found: Array<{ file: string; line: number; column: number; code: string; message: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(output)) !== null) {
    found.push({
      file: match[1].trim().replace(/\\/g, '/'),
      line: Number(match[2]),
      column: Number(match[3]),
      code: match[4],
      message: match[5].trim(),
    });
  }
  return found;
}

// --------------------- Allowlisted Isolated Command Runner ---------------------

export type AllowedIdeCommand = 'typecheck' | 'build' | 'deps' | 'status';

export async function runAllowlistedIdeCommand(cmd: AllowedIdeCommand, actor: string): Promise<{
  ok: boolean;
  command: AllowedIdeCommand;
  displayCommand: string;
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  parsedErrors: number;
}> {
  const startedAt = Date.now();
  let stdout = '';
  let stderr = '';
  let exitCode = 0;
  let parsedErrors = 0;
  let displayCommand = '';

  try {
    if (cmd === 'typecheck') {
      displayCommand = 'npx tsc --noEmit';
      const tscBin = path.join(PROJECT_ROOT, 'node_modules', '.bin', 'tsc');
      const res = fs.existsSync(tscBin)
        ? await execFileAsync(tscBin, ['--noEmit'], { cwd: PROJECT_ROOT, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 })
        : await execFileAsync('npx', ['tsc', '--noEmit'], { cwd: PROJECT_ROOT, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
      stdout = res.stdout || 'TypeScript check passed with 0 errors.';
      stderr = res.stderr || '';
      // Clear resolved old TYPESCRIPT problems after verified pass
      const problems = readJsonFile<IdeProblemRecord[]>(PROBLEMS_PATH, []);
      let changed = false;
      for (const p of problems) {
        if (p.source === 'TYPESCRIPT' && p.status === 'OPEN') {
          p.status = 'RESOLVED';
          p.resolvedAt = new Date().toISOString();
          changed = true;
        }
      }
      if (changed) writeJsonFile(PROBLEMS_PATH, problems);
    } else if (cmd === 'build') {
      displayCommand = 'npm run build';
      const res = await execFileAsync('npm', ['run', 'build'], {
        cwd: PROJECT_ROOT,
        timeout: 90_000,
        maxBuffer: 6 * 1024 * 1024,
      });
      stdout = res.stdout || 'Build completed.';
      stderr = res.stderr || '';
    } else if (cmd === 'deps') {
      displayCommand = 'package.json dependency inspection';
      const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8')) as {
        name?: string;
        version?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      stdout = JSON.stringify(
        {
          name: pkg.name,
          version: pkg.version,
          dependencies: pkg.dependencies || {},
          devDependencies: pkg.devDependencies || {},
        },
        null,
        2
      );
    } else if (cmd === 'status') {
      displayCommand = 'workspace & integration status';
      const gh = getGitHubIntegrationStatus();
      const vc = getVercelIntegrationStatus();
      const cfg = getIdeConfig();
      stdout = JSON.stringify(
        {
          projectRoot: path.basename(PROJECT_ROOT),
          activeBranch: cfg.activeBranch,
          localGitRepoPresent: fs.existsSync(path.join(PROJECT_ROOT, '.git')),
          githubConnected: gh.connected,
          githubRepo: gh.repo || null,
          vercelConnected: vc.connected,
          nodeVersion: process.version,
        },
        null,
        2
      );
    } else {
      throw new Error(`Unsupported command "${String(cmd)}". Only allowlisted dev checks are permitted.`);
    }
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    exitCode = typeof e.code === 'number' ? e.code : 1;
    stdout = e.stdout || '';
    stderr = e.stderr || e.message || String(err);
    const combined = `${stdout}\n${stderr}`;
    if (cmd === 'typecheck') {
      const parsed = parseTscDiagnostics(combined);
      parsedErrors = parsed.length;
      for (const d of parsed.slice(0, 80)) {
        recordIdeProblem({
          severity: 'ERROR',
          source: 'TYPESCRIPT',
          code: d.code,
          message: d.message,
          file: d.file,
          line: d.line,
          column: d.column,
          module: 'TypeScript Compiler',
        });
      }
    } else if (cmd === 'build') {
      recordIdeProblem({
        severity: 'ERROR',
        source: 'BUILD',
        code: 'BUILD_FAILED',
        message: stderr.slice(0, 400) || stdout.slice(0, 400) || 'Build failed',
        module: 'Vite Build',
      });
      parsedErrors = 1;
    }
  }

  addAuditLog(actor, 'IDE_COMMAND_RUN', displayCommand, `${displayCommand} (exit=${exitCode})`);
  return {
    ok: exitCode === 0,
    command: cmd,
    displayCommand,
    exitCode,
    durationMs: Date.now() - startedAt,
    stdout: sanitizeAiSecretText(stdout).slice(0, 60_000),
    stderr: sanitizeAiSecretText(stderr).slice(0, 30_000),
    parsedErrors,
  };
}

// --------------------- Real GitHub REST API Integration ---------------------

export function getGitHubIntegrationStatus(): {
  connected: boolean;
  repo: string | null;
  defaultBranch: string;
  activeBranch: string;
  hasLocalGit: boolean;
  reason?: string;
  requiredEnvVars: string[];
} {
  const token = (process.env.GITHUB_TOKEN || '').trim();
  const cfg = getIdeConfig();
  const repo = (process.env.GITHUB_REPO || cfg.githubRepoOverride || '').trim();
  const defaultBranch = (process.env.GITHUB_DEFAULT_BRANCH || 'main').trim();
  const hasLocalGit = fs.existsSync(path.join(PROJECT_ROOT, '.git'));
  const connected = Boolean(token && repo && /^[\w.-]+\/[\w.-]+$/.test(repo));
  return {
    connected,
    repo: repo || null,
    defaultBranch,
    activeBranch: cfg.activeBranch,
    hasLocalGit,
    reason: connected
      ? undefined
      : !token
        ? 'GITHUB_TOKEN is not configured in server environment secrets.'
        : 'GITHUB_REPO (format owner/repo) is not configured.',
    requiredEnvVars: ['GITHUB_TOKEN', 'GITHUB_REPO', 'GITHUB_DEFAULT_BRANCH'],
  };
}

async function githubRequest<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (!token) throw new Error('GITHUB_TOKEN is not configured on the server.');
  const url = `https://api.github.com${endpoint}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}: ${sanitizeAiSecretText(text).slice(0, 260)}`);
  }
  return text ? (JSON.parse(text) as T) : ({} as T);
}

export async function listGitHubBranches(): Promise<Array<{ name: string; sha: string; protected: boolean }>> {
  const st = getGitHubIntegrationStatus();
  if (!st.connected || !st.repo) throw new Error(st.reason || 'GitHub is not connected.');
  const data = await githubRequest<Array<{ name: string; commit: { sha: string }; protected: boolean }>>(
    `/repos/${st.repo}/branches?per_page=50`
  );
  return data.map((b) => ({ name: b.name, sha: b.commit.sha, protected: Boolean(b.protected) }));
}

export async function listGitHubCommits(branch?: string): Promise<Array<{
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}>> {
  const st = getGitHubIntegrationStatus();
  if (!st.connected || !st.repo) throw new Error(st.reason || 'GitHub is not connected.');
  const sha = encodeURIComponent(branch || st.activeBranch);
  const data = await githubRequest<Array<{
    sha: string;
    html_url: string;
    commit: { message: string; author: { name: string; date: string } };
  }>>(`/repos/${st.repo}/commits?sha=${sha}&per_page=25`);
  return data.map((c) => ({
    sha: c.sha.slice(0, 7),
    message: c.commit.message,
    author: c.commit.author.name,
    date: c.commit.author.date,
    url: c.html_url,
  }));
}

export async function createGitHubBranch(newBranch: string, fromBranch?: string, actor = 'admin'): Promise<{
  ok: true;
  branch: string;
  sha: string;
}> {
  const st = getGitHubIntegrationStatus();
  if (!st.connected || !st.repo) throw new Error(st.reason || 'GitHub is not connected.');
  const cleanName = newBranch.trim().replace(/[^a-zA-Z0-9._/-]/g, '');
  if (!cleanName || cleanName === 'main' || cleanName === 'production') {
    throw new Error('Provide a valid development branch name.');
  }
  const source = encodeURIComponent(fromBranch || st.defaultBranch);
  const baseRef = await githubRequest<{ object: { sha: string } }>(`/repos/${st.repo}/git/ref/heads/${source}`);
  await githubRequest(`/repos/${st.repo}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${cleanName}`, sha: baseRef.object.sha }),
  });
  updateIdeConfig({ activeBranch: cleanName }, actor);
  addAuditLog(actor, 'GITHUB_BRANCH_CREATED', `${st.repo}:${cleanName}`, `Created from ${fromBranch || st.defaultBranch}`);
  return { ok: true, branch: cleanName, sha: baseRef.object.sha };
}

export async function commitFileToGitHub(params: {
  filePath: string;
  branch: string;
  message: string;
  actor: string;
}): Promise<{ ok: true; branch: string; commitSha: string; url: string }> {
  const st = getGitHubIntegrationStatus();
  if (!st.connected || !st.repo) throw new Error(st.reason || 'GitHub is not connected.');
  const cleanBranch = params.branch.trim();
  if (/^(main|master|production)$/i.test(cleanBranch)) {
    throw new Error('Direct commits to production/main branch are blocked. Commit to a development branch first.');
  }
  const fileData = readProjectFile(params.filePath);
  const secretHits = scanContentForSecrets(fileData.content);
  if (secretHits.length > 0) {
    throw new Error(`Commit blocked: potential secret detected (${secretHits.map((s) => s.label).join(', ')}).`);
  }

  let existingSha: string | undefined;
  try {
    const existing = await githubRequest<{ sha: string }>(
      `/repos/${st.repo}/contents/${fileData.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(cleanBranch)}`
    );
    existingSha = existing.sha;
  } catch {
    // New file on branch
  }

  const res = await githubRequest<{ commit: { sha: string; html_url: string } }>(
    `/repos/${st.repo}/contents/${fileData.path.split('/').map(encodeURIComponent).join('/')}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        message: params.message.trim() || `Update ${fileData.path} via AH Admin IDE`,
        content: Buffer.from(fileData.content, 'utf8').toString('base64'),
        branch: cleanBranch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    }
  );
  addAuditLog(params.actor, 'GITHUB_COMMIT', `${st.repo}@${cleanBranch}`, `${fileData.path} (${res.commit.sha.slice(0, 7)})`);
  return {
    ok: true,
    branch: cleanBranch,
    commitSha: res.commit.sha.slice(0, 7),
    url: res.commit.html_url,
  };
}

// --------------------- Real Vercel Deployment Integration ---------------------

export function getVercelIntegrationStatus(): {
  connected: boolean;
  projectId: string | null;
  reason?: string;
  requiredEnvVars: string[];
  localHistory: IdeDeploymentRecord[];
} {
  const token = (process.env.VERCEL_TOKEN || '').trim();
  const projectId = (process.env.VERCEL_PROJECT_ID || '').trim();
  const connected = Boolean(token && projectId);
  return {
    connected,
    projectId: projectId || null,
    reason: connected
      ? undefined
      : 'VERCEL_TOKEN and VERCEL_PROJECT_ID are not configured in server environment secrets.',
    requiredEnvVars: ['VERCEL_TOKEN', 'VERCEL_PROJECT_ID', 'VERCEL_TEAM_ID'],
    localHistory: readJsonFile<IdeDeploymentRecord[]>(DEPLOYMENTS_PATH, []),
  };
}

export async function listVercelDeployments(): Promise<IdeDeploymentRecord[]> {
  const token = (process.env.VERCEL_TOKEN || '').trim();
  const projectId = (process.env.VERCEL_PROJECT_ID || '').trim();
  if (!token || !projectId) {
    return readJsonFile<IdeDeploymentRecord[]>(DEPLOYMENTS_PATH, []);
  }
  const team = (process.env.VERCEL_TEAM_ID || '').trim();
  const qs = `projectId=${encodeURIComponent(projectId)}&limit=15${team ? `&teamId=${encodeURIComponent(team)}` : ''}`;
  const res = await fetch(`https://api.vercel.com/v6/deployments?${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Vercel API HTTP ${res.status}: ${sanitizeAiSecretText(await res.text()).slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    deployments?: Array<{
      uid: string;
      url: string;
      target?: string | null;
      state: string;
      created: number;
      meta?: { githubCommitRef?: string; githubCommitSha?: string; githubCommitMessage?: string };
    }>;
  };
  return (data.deployments || []).map((d) => ({
    id: d.uid,
    environment: d.target === 'production' ? 'production' : 'preview',
    branch: d.meta?.githubCommitRef || 'unknown',
    commitSha: d.meta?.githubCommitSha?.slice(0, 7),
    url: d.url ? `https://${d.url}` : undefined,
    status:
      d.state === 'READY'
        ? 'READY'
        : d.state === 'BUILDING'
          ? 'BUILDING'
          : d.state === 'ERROR'
            ? 'ERROR'
            : d.state === 'CANCELED'
              ? 'CANCELED'
              : 'QUEUED',
    triggeredBy: 'vercel',
    message: d.meta?.githubCommitMessage || 'Deployment',
    createdAt: new Date(d.created).toISOString(),
  }));
}

// --------------------- Real AI Coding Assistant (Uses Existing Configured Providers) ---------------------

export const ANALYSIS_ENGINE_FILES = [
  { id: 'institutional', label: 'Institutional Engine', path: 'server/institutionalEngine.ts' },
  { id: 'multi_strategy', label: 'Multi-Strategy Engine', path: 'server/multiStrategyEngine.ts' },
  { id: 'ta_engine', label: 'Technical Analysis Engine', path: 'server/taEngine.ts' },
  { id: 'ict_recovery', label: 'ICT JSON Recovery', path: 'server/ictJsonRecovery.ts' },
  { id: 'backtest', label: 'Backtest Engine', path: 'server/backtestEngine.ts' },
  { id: 'strategy_config', label: 'Strategy Config Store', path: 'server/strategyConfigStore.ts' },
  { id: 'market_intel', label: 'Market Intelligence', path: 'server/marketIntelligence.ts' },
] as const;

export function getIdeAiProvidersList() {
  return buildSharedAiRegistry();
}

export async function runIdeAiAssist(params: {
  filePath: string;
  task: 'explain' | 'bugs' | 'improve' | 'refactor' | 'security' | 'custom' | 'fix_problem';
  prompt: string;
  selection?: string;
  providerId?: string;
  modelId?: string;
  problemContext?: string;
  actor: string;
}): Promise<{
  ok: boolean;
  providerName: string;
  modelId: string;
  explanation: string;
  proposedCode?: string;
  affectedFile: string;
  risks: string[];
}> {
  const fileData = readProjectFile(params.filePath);
  const safeCode = redactSecretsForAi(params.selection?.trim() ? params.selection : fileData.content.slice(0, 28_000));

  let resolvedTarget: {
    providerId: string;
    name: string;
    providerType: string;
    protocol: string;
    baseUrl: string;
    modelId: string;
    apiKey: string;
  } | null = null;

  if (params.providerId && params.modelId) {
    const r = resolveRegistryTargetForTest(params.providerId, params.modelId);
    if (!r.ok) throw new Error(r.error);
    resolvedTarget = r.target;
  } else {
    resolvedTarget = resolveModuleAiTarget('ai_diagnostics') || resolveModuleAiTarget('ai_chatbox') || resolveModuleAiTarget('ai_chat');
  }

  if (!resolvedTarget) {
    throw new Error('No configured AI provider is available. Configure a provider in AI Providers or AI Selections first.');
  }

  const taskInstruction =
    params.task === 'explain'
      ? 'Explain clearly what this code does, its inputs, outputs, and dependencies.'
      : params.task === 'bugs'
        ? 'Inspect for real bugs, logic flaws, missing error handling, and type errors.'
        : params.task === 'security'
          ? 'Review for security issues (auth, input validation, path traversal, secrets, XSS).'
          : params.task === 'refactor'
            ? 'Propose a cleaner, safer refactor preserving all existing behavior and public exports.'
            : params.task === 'fix_problem'
              ? `Investigate the reported error and propose the minimal safe fix.\nError: ${params.problemContext || ''}`
              : 'Propose concrete, verified improvements for this file.';

  const systemPrompt = [
    'You are a careful senior TypeScript code reviewer inside AH TRADING Admin IDE.',
    'ONLY reference code that actually appears in the provided file. Never invent files, functions, tables, or APIs.',
    'Always return a concise JSON object with keys:',
    '{ "explanation": string, "risks": string[], "proposedCode": string | null }',
    'Set proposedCode ONLY when suggesting a concrete replacement for the provided snippet/file; otherwise null.',
  ].join('\n');

  const userPrompt = [
    `File: ${fileData.path}`,
    `Task: ${taskInstruction}`,
    params.prompt ? `Admin instruction: ${params.prompt}` : '',
    '--- ACTUAL SOURCE (secrets redacted) ---',
    safeCode,
    '--- END SOURCE ---',
  ]
    .filter(Boolean)
    .join('\n\n');

  const result = await generateProviderText(
    {
      id: resolvedTarget.providerId,
      name: resolvedTarget.name,
      providerType: resolvedTarget.providerType as never,
      protocol: resolvedTarget.protocol as never,
      baseUrl: resolvedTarget.baseUrl,
      modelId: resolvedTarget.modelId,
      apiKey: resolvedTarget.apiKey,
    },
    {
      systemInstruction: systemPrompt,
      prompt: userPrompt,
      thinkingLevel: 'LOW',
      maxOutputTokens: 2048,
      timeoutMs: 45_000,
    }
  );

  let explanation = result.text;
  let proposedCode: string | undefined;
  let risks: string[] = [];

  try {
    const jsonMatch = result.text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as {
        explanation?: string;
        risks?: string[];
        proposedCode?: string | null;
      };
      if (typeof parsed.explanation === 'string') explanation = parsed.explanation;
      if (Array.isArray(parsed.risks)) risks = parsed.risks.map(String);
      if (typeof parsed.proposedCode === 'string' && parsed.proposedCode.trim()) {
        proposedCode = parsed.proposedCode;
      }
    }
  } catch {
    // Plain text explanation fallback
  }

  addAuditLog(
    params.actor,
    'IDE_AI_ASSIST',
    fileData.path,
    `${params.task} via ${resolvedTarget.name}/${resolvedTarget.modelId}`
  );

  return {
    ok: true,
    providerName: resolvedTarget.name,
    modelId: resolvedTarget.modelId,
    explanation,
    proposedCode,
    affectedFile: fileData.path,
    risks,
  };
}
