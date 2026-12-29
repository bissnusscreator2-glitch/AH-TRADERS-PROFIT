import fs from 'node:fs';
import path from 'node:path';

export interface PersistenceAuditStatus {
  checkedAt: string;
  dataDir: string;
  dataDirFromEnv: boolean;
  isEphemeralRisk: boolean;
  sessionSecretFromEnv: boolean;
  adminPasscodeFromEnv: boolean;
  firebaseProjectId: string | null;
  firebaseDatabaseId: string | null;
  storeFilePresent: boolean;
  identityFilePresent: boolean;
  pinStateFilePresent: boolean;
  backupCount: number;
  lastBackupAt: string | null;
  warnings: string[];
  accountSafetyLockActive: boolean;
}

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const MAX_BACKUPS_PER_FILE = 10;

function readFirebaseConfigSummary(): { projectId: string | null; databaseId: string | null } {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return { projectId: null, databaseId: null };
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
    };
    return {
      projectId: parsed.projectId || null,
      databaseId: parsed.firestoreDatabaseId || null,
    };
  } catch {
    return { projectId: null, databaseId: null };
  }
}

export function getPersistenceAuditStatus(): PersistenceAuditStatus {
  const dataDirFromEnv = Boolean(process.env.AH_DATA_DIR && process.env.AH_DATA_DIR.trim());
  const sessionSecretFromEnv = Boolean(
    process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
  );
  const adminPasscodeFromEnv = Boolean(
    process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0
  );
  const isHostedRuntime = Boolean(
    process.env.K_SERVICE ||
      process.env.RAILWAY_ENVIRONMENT ||
      process.env.RAILWAY_PROJECT_ID ||
      process.env.RENDER ||
      process.env.VERCEL ||
      process.env.NODE_ENV === 'production'
  );
  const isEphemeralRisk = !dataDirFromEnv;

  const storeFilePresent = fs.existsSync(path.join(DATA_DIR, 'store.json'));
  const identityFilePresent = fs.existsSync(path.join(DATA_DIR, 'identity_auth.json'));
  const pinStateFilePresent = fs.existsSync(path.join(DATA_DIR, '.pin_state.json'));

  let backupCount = 0;
  let lastBackupAt: string | null = null;
  try {
    if (fs.existsSync(BACKUPS_DIR)) {
      const files = fs
        .readdirSync(BACKUPS_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          const stat = fs.statSync(path.join(BACKUPS_DIR, f));
          return { name: f, mtimeMs: stat.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      backupCount = files.length;
      if (files[0]) {
        lastBackupAt = new Date(files[0].mtimeMs).toISOString();
      }
    }
  } catch {
    // non-fatal
  }

  const fb = readFirebaseConfigSummary();
  const warnings: string[] = [];

  if (isEphemeralRisk) {
    warnings.push(
      isHostedRuntime
        ? 'CRITICAL: AH_DATA_DIR is not set in this hosted runtime. Local .data/ files can be wiped on redeploy, causing account loss. Mount a persistent volume and set AH_DATA_DIR.'
        : 'AH_DATA_DIR is not set; using local ./.data directory. Set AH_DATA_DIR to a persistent volume before production redeploys.'
    );
  }
  if (!sessionSecretFromEnv) {
    warnings.push(
      'SESSION_SECRET is not set in environment; falling back to local .session_secret file (sessions reset if disk is wiped).'
    );
  }
  if (!adminPasscodeFromEnv) {
    warnings.push('ADMIN_PASSCODE is not set in environment.');
  }

  return {
    checkedAt: new Date().toISOString(),
    dataDir: DATA_DIR,
    dataDirFromEnv,
    isEphemeralRisk,
    sessionSecretFromEnv,
    adminPasscodeFromEnv,
    firebaseProjectId: fb.projectId,
    firebaseDatabaseId: fb.databaseId,
    storeFilePresent,
    identityFilePresent,
    pinStateFilePresent,
    backupCount,
    lastBackupAt,
    warnings,
    accountSafetyLockActive: true,
  };
}

/**
 * Creates a timestamped backup copy of critical account JSON stores before redeploys or risky mutations.
 * Never deletes or modifies live store files.
 */
export function createSafeDataBackup(reason = 'startup'): { created: string[]; skipped: string[] } {
  const created: string[] = [];
  const skipped: string[] = [];
  const targets = ['store.json', 'identity_auth.json', '.pin_state.json'];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'backup';

  try {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });
  } catch {
    return { created, skipped: targets };
  }

  for (const filename of targets) {
    const src = path.join(DATA_DIR, filename);
    if (!fs.existsSync(src)) {
      skipped.push(filename);
      continue;
    }
    try {
      const stat = fs.statSync(src);
      if (stat.size < 2) {
        skipped.push(filename);
        continue;
      }
      const cleanBase = filename.replace(/^\./, '').replace(/\.json$/, '');
      const destName = `${cleanBase}_${safeReason}_${stamp}.json`;
      const destPath = path.join(BACKUPS_DIR, destName);
      fs.copyFileSync(src, destPath);
      created.push(destName);

      // Prune older backups for this target only
      const prefix = `${cleanBase}_`;
      const matching = fs
        .readdirSync(BACKUPS_DIR)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
        .map((f) => ({ name: f, mtimeMs: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const old of matching.slice(MAX_BACKUPS_PER_FILE)) {
        try {
          fs.unlinkSync(path.join(BACKUPS_DIR, old.name));
        } catch {
          // ignore
        }
      }
    } catch {
      skipped.push(filename);
    }
  }

  return { created, skipped };
}

/**
 * Safety lock preventing accidental overwrite of a populated account store with an empty dataset.
 */
export function isDestructiveAccountShrink(existingCount: number, nextCount: number): boolean {
  return existingCount > 0 && nextCount === 0;
}

export function runStartupPersistenceSafetyCheck(): PersistenceAuditStatus {
  const backup = createSafeDataBackup('startup');
  const status = getPersistenceAuditStatus();
  if (backup.created.length > 0) {
    console.info(`[AH PersistenceGuard] Created safety backups: ${backup.created.join(', ')}`);
  }
  if (status.warnings.length > 0) {
    console.warn(`[AH PersistenceGuard] ${status.warnings.join(' | ')}`);
  }
  return status;
}
