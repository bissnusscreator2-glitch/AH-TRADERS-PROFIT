import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { getAiHealthSummary, getGeminiSecretStatus } from './aiService.ts';
import {
  getBinanceGeoStatus,
  recordBinanceVenueHttpStatus,
} from './binanceGeoGuard.ts';
import { getMeetingIceConfig, getMeetingSfuStatus } from './meetingManager.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'deployment_snapshots');
const MAX_SNAPSHOTS = 20;

export type EnvCategory =
  | 'CORE'
  | 'AUTH_SECURITY'
  | 'DATABASE_FIREBASE'
  | 'AI_PROVIDERS'
  | 'MARKET_DATA'
  | 'WEBRTC_CALLING'
  | 'EMAIL_NOTIFICATIONS'
  | 'HOSTING_SYNC';

export interface EnvAuditItem {
  name: string;
  category: EnvCategory;
  required: boolean;
  isSecret: boolean;
  configured: boolean;
  source: 'env' | 'fallback_config' | 'missing';
  nonSecretValue?: string;
  purpose: string;
}

export interface DeploymentCheckItem {
  id: string;
  label: string;
  category: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  httpStatus?: number | null;
  latencyMs?: number | null;
  detail: string;
  remediation?: string;
  checkedAt: string;
}

export interface DeploymentSnapshotMeta {
  id: string;
  createdAt: string;
  createdBy: string;
  label: string;
  environment: string;
  configuredCount: number;
  missingRequiredCount: number;
  passCount: number;
  failCount: number;
  firebaseProjectId: string | null;
}

interface DeploymentSnapshotRecord extends DeploymentSnapshotMeta {
  nonSecretConfig: Record<string, string>;
  envPresence: Record<string, boolean>;
  checksSummary: Array<{ id: string; status: 'PASS' | 'WARN' | 'FAIL'; detail: string }>;
}

const ENV_SPEC: Array<{
  name: string;
  category: EnvCategory;
  required: boolean;
  isSecret: boolean;
  purpose: string;
}> = [
  { name: 'APP_URL', category: 'CORE', required: false, isSecret: false, purpose: 'Canonical public application URL for callbacks & CORS' },
  { name: 'CANONICAL_BACKEND_URL', category: 'CORE', required: false, isSecret: false, purpose: 'Shared canonical backend origin across Desktop & Mobile' },
  { name: 'VITE_API_BASE_URL', category: 'CORE', required: false, isSecret: false, purpose: 'Optional client build-time API origin' },
  { name: 'AH_DATA_DIR', category: 'CORE', required: false, isSecret: false, purpose: 'Persistent data directory path' },
  { name: 'AH_DEPLOYMENT_MODE', category: 'CORE', required: false, isSecret: false, purpose: 'Runtime deployment mode label' },
  { name: 'ALLOWED_ORIGINS', category: 'AUTH_SECURITY', required: false, isSecret: false, purpose: 'Additional trusted CORS origins' },
  { name: 'CORS_ALLOWED_ORIGINS', category: 'AUTH_SECURITY', required: false, isSecret: false, purpose: 'Comma-separated CORS origin allowlist' },
  { name: 'TRUSTED_APP_ORIGINS', category: 'AUTH_SECURITY', required: false, isSecret: false, purpose: 'Trusted frontend origins for authenticated requests' },
  { name: 'SESSION_SECRET', category: 'AUTH_SECURITY', required: true, isSecret: true, purpose: 'HMAC key for session tokens (ephemeral fallback in Preview)' },
  { name: 'ADMIN_PASSCODE', category: 'AUTH_SECURITY', required: true, isSecret: true, purpose: 'Administrator console passcode' },
  { name: 'BROKER_VAULT_KEY', category: 'AUTH_SECURITY', required: false, isSecret: true, purpose: 'AES-256 vault encryption key for broker credentials' },
  { name: 'FIREBASE_API_KEY', category: 'DATABASE_FIREBASE', required: false, isSecret: true, purpose: 'Optional server-side Firebase key override' },
  { name: 'GEMINI_API_KEY', category: 'AI_PROVIDERS', required: true, isSecret: true, purpose: 'Primary Gemini API key for server-side AI features' },
  { name: 'GOOGLE_API_KEY', category: 'AI_PROVIDERS', required: false, isSecret: true, purpose: 'Alternate Google AI key (avoid conflict with GEMINI_API_KEY)' },
  { name: 'GEMINI_MODEL', category: 'AI_PROVIDERS', required: false, isSecret: false, purpose: 'Default Gemini model identifier' },
  { name: 'BINANCE_SPOT_ENV', category: 'MARKET_DATA', required: false, isSecret: false, purpose: 'Binance Spot mode (live or testnet)' },
  { name: 'BINANCE_FUTURES_ENV', category: 'MARKET_DATA', required: false, isSecret: false, purpose: 'Binance Futures mode (live or testnet)' },
  { name: 'BINANCE_API_KEY', category: 'MARKET_DATA', required: false, isSecret: true, purpose: 'Optional Binance Spot API key' },
  { name: 'BINANCE_API_SECRET', category: 'MARKET_DATA', required: false, isSecret: true, purpose: 'Optional Binance Spot API secret' },
  { name: 'OANDA_ACCOUNT_ID', category: 'MARKET_DATA', required: false, isSecret: false, purpose: 'Optional OANDA account identifier' },
  { name: 'OANDA_API_TOKEN', category: 'MARKET_DATA', required: false, isSecret: true, purpose: 'Optional OANDA v20 API token' },
  { name: 'EXNESS_ACCOUNT_ID', category: 'MARKET_DATA', required: false, isSecret: false, purpose: 'Optional Exness account identifier' },
  { name: 'EXNESS_API_TOKEN', category: 'MARKET_DATA', required: false, isSecret: true, purpose: 'Optional Exness bridge API token' },
  { name: 'TURN_URL', category: 'WEBRTC_CALLING', required: false, isSecret: false, purpose: 'TURN relay server URI(s) for cross-network voice/video calls' },
  { name: 'TURN_USERNAME', category: 'WEBRTC_CALLING', required: false, isSecret: true, purpose: 'TURN relay username' },
  { name: 'TURN_CREDENTIAL', category: 'WEBRTC_CALLING', required: false, isSecret: true, purpose: 'TURN relay credential / secret' },
  { name: 'LIVEKIT_URL', category: 'WEBRTC_CALLING', required: false, isSecret: false, purpose: 'Optional LiveKit SFU URL for large multi-party video rooms' },
  { name: 'LIVEKIT_API_KEY', category: 'WEBRTC_CALLING', required: false, isSecret: true, purpose: 'Optional LiveKit SFU API key' },
  { name: 'LIVEKIT_API_SECRET', category: 'WEBRTC_CALLING', required: false, isSecret: true, purpose: 'Optional LiveKit SFU API secret' },
  { name: 'RESEND_API_KEY', category: 'EMAIL_NOTIFICATIONS', required: false, isSecret: true, purpose: 'Optional Resend API key for transactional email' },
  { name: 'SMTP_HOST', category: 'EMAIL_NOTIFICATIONS', required: false, isSecret: false, purpose: 'Optional SMTP host for OTP/notification email' },
  { name: 'SMTP_PORT', category: 'EMAIL_NOTIFICATIONS', required: false, isSecret: false, purpose: 'Optional SMTP port' },
  { name: 'SMTP_USER', category: 'EMAIL_NOTIFICATIONS', required: false, isSecret: true, purpose: 'Optional SMTP username' },
  { name: 'SMTP_PASS', category: 'EMAIL_NOTIFICATIONS', required: false, isSecret: true, purpose: 'Optional SMTP password' },
  { name: 'EMAIL_FROM', category: 'EMAIL_NOTIFICATIONS', required: false, isSecret: false, purpose: 'Sender email address' },
  { name: 'VERCEL_TOKEN', category: 'HOSTING_SYNC', required: false, isSecret: true, purpose: 'Optional Vercel API token for automated non-secret env sync' },
  { name: 'VERCEL_PROJECT_ID', category: 'HOSTING_SYNC', required: false, isSecret: false, purpose: 'Optional Vercel project ID for automated sync' },
  { name: 'VERCEL_TEAM_ID', category: 'HOSTING_SYNC', required: false, isSecret: false, purpose: 'Optional Vercel team ID' },
  { name: 'VERCEL_DEPLOY_HOOK_URL', category: 'HOSTING_SYNC', required: false, isSecret: true, purpose: 'Optional Vercel Deploy Hook URL to trigger production build' },
  { name: 'RENDER_API_KEY', category: 'HOSTING_SYNC', required: false, isSecret: true, purpose: 'Optional Render API key for automated service deployment' },
  { name: 'RENDER_SERVICE_ID', category: 'HOSTING_SYNC', required: false, isSecret: false, purpose: 'Optional Render service ID (srv-...)' },
  { name: 'RENDER_DEPLOY_HOOK_URL', category: 'HOSTING_SYNC', required: false, isSecret: true, purpose: 'Optional Render Deploy Hook URL' },
  { name: 'RAILWAY_TOKEN', category: 'HOSTING_SYNC', required: false, isSecret: true, purpose: 'Optional Railway API token for automated GraphQL deploy trigger' },
  { name: 'RAILWAY_SERVICE_ID', category: 'HOSTING_SYNC', required: false, isSecret: false, purpose: 'Optional Railway service ID' },
  { name: 'RAILWAY_ENVIRONMENT_ID', category: 'HOSTING_SYNC', required: false, isSecret: false, purpose: 'Optional Railway environment ID' },
  { name: 'GITHUB_REPO', category: 'HOSTING_SYNC', required: false, isSecret: false, purpose: 'Linked GitHub repository slug' },
  { name: 'GITHUB_DEFAULT_BRANCH', category: 'HOSTING_SYNC', required: false, isSecret: false, purpose: 'Default deployment branch' },
  { name: 'GITHUB_TOKEN', category: 'HOSTING_SYNC', required: false, isSecret: true, purpose: 'Optional GitHub API token' },
];

export interface HostingConfigAuditItem {
  platform: 'Railway' | 'Nixpacks' | 'Render' | 'Vercel' | 'Docker';
  configFile: string;
  present: boolean;
  buildCommand: string;
  startCommand: string;
  supportScope: 'Full-Stack (Express + WS + SPA)' | 'Frontend Static SPA + Centralized API';
  status: 'READY' | 'MISSING' | 'PARTIAL';
  notes: string;
}

export interface BuildDiagnosticsState {
  checkedAt: string;
  hostingPlatform: string;
  packageManager: 'bun' | 'npm' | 'pnpm' | 'yarn' | 'unknown';
  lockfile: string | null;
  conflictingLockfiles: string[];
  nodeVersion: string;
  bunVersion: string | null;
  requiredNodeRange: string;
  buildCommand: string;
  startCommand: string;
  buildStatus: 'PASS' | 'WARN' | 'FAIL';
  failedBuildStage: string | null;
  actualErrorMessage: string | null;
  suggestedFix: string | null;
  productionHealthStatus: 'HEALTHY' | 'DEGRADED' | 'UNKNOWN';
  missingBuildOrRuntimeDeps: string[];
  artifactsPresent: {
    distIndexHtml: boolean;
    distAdminHtml: boolean;
    distManifest: boolean;
    distServiceWorker: boolean;
  };
  hostingConfigs: HostingConfigAuditItem[];
  lastPipelineRunAt: string | null;
  pipelineStages: Array<{
    stage: string;
    status: 'PASS' | 'FAIL' | 'SKIP';
    durationMs: number;
    detail: string;
  }>;
}

let lastVerification: {
  checkedAt: string;
  checks: DeploymentCheckItem[];
  outboundRegion: string | null;
  outboundCountry: string | null;
} | null = null;

let lastBuildPipelineResult: {
  checkedAt: string;
  buildStatus: 'PASS' | 'WARN' | 'FAIL';
  failedBuildStage: string | null;
  actualErrorMessage: string | null;
  suggestedFix: string | null;
  stages: Array<{ stage: string; status: 'PASS' | 'FAIL' | 'SKIP'; durationMs: number; detail: string }>;
} | null = null;

let activeBuildPipelinePromise: Promise<BuildDiagnosticsState> | null = null;

function ensureSnapshotsDir(): void {
  if (!fs.existsSync(SNAPSHOTS_DIR)) {
    fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true, mode: 0o700 });
  }
}

function readFirebaseConfigSafe(): { projectId: string | null; databaseId: string | null; authDomain: string | null; present: boolean } {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) {
      return { projectId: null, databaseId: null, authDomain: null, present: false };
    }
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      projectId?: string;
      firestoreDatabaseId?: string;
      authDomain?: string;
    };
    return {
      projectId: parsed.projectId || null,
      databaseId: parsed.firestoreDatabaseId || null,
      authDomain: parsed.authDomain || null,
      present: true,
    };
  } catch {
    return { projectId: null, databaseId: null, authDomain: null, present: false };
  }
}

export function detectRuntimeEnvironment(): {
  mode: 'PREVIEW' | 'PRODUCTION' | 'LOCAL';
  hostingProvider: string;
  cloudRunService: string | null;
  railwayEnv: string | null;
  vercelEnv: string | null;
  renderEnv: string | null;
  dockerEnv: boolean;
  nodeVersion: string;
} {
  const vercelEnv = process.env.VERCEL_ENV || process.env.VERCEL || null;
  const railwayEnv = process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || null;
  const renderEnv = process.env.RENDER_SERVICE_NAME || process.env.RENDER || null;
  const cloudRunService = process.env.K_SERVICE || null;
  const dockerEnv = fs.existsSync('/.dockerenv');
  const appUrl = (process.env.APP_URL || '').toLowerCase();

  let hostingProvider = 'Node.js Server';
  if (cloudRunService) hostingProvider = 'Google Cloud Run';
  else if (railwayEnv) hostingProvider = 'Railway (Nixpacks)';
  else if (renderEnv) hostingProvider = 'Render';
  else if (vercelEnv) hostingProvider = 'Vercel';
  else if (dockerEnv) hostingProvider = 'Docker Container';
  else if (appUrl.includes('run.app')) hostingProvider = 'Google Cloud Run (AI Studio Build)';

  let mode: 'PREVIEW' | 'PRODUCTION' | 'LOCAL' = 'LOCAL';
  if (
    process.env.AH_DEPLOYMENT_MODE?.toUpperCase() === 'PRODUCTION' ||
    vercelEnv === 'production' ||
    railwayEnv === 'production' ||
    Boolean(renderEnv) ||
    (process.env.NODE_ENV === 'production' && !appUrl.includes('ais-dev-'))
  ) {
    mode = 'PRODUCTION';
  } else if (appUrl.includes('ais-dev-') || appUrl.includes('ais-pre-') || process.env.K_SERVICE) {
    mode = 'PREVIEW';
  }

  return {
    mode,
    hostingProvider,
    cloudRunService,
    railwayEnv,
    vercelEnv,
    renderEnv,
    dockerEnv,
    nodeVersion: process.version,
  };
}

function scrubSecretsFromLog(raw: string): string {
  return String(raw || '')
    .replace(/(AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]+)/gi, '[REDACTED]')
    .trim()
    .slice(0, 1200);
}

function detectBunVersionSync(): string | null {
  try {
    const bunRef = (process.versions as Record<string, string | undefined>).bun;
    if (bunRef) return bunRef;
  } catch {
    // ignore
  }
  return null;
}

export function inspectBuildAndPlatformStatus(bunVersionOverride?: string | null): BuildDiagnosticsState {
  const cwd = process.cwd();
  const checkedAt = new Date().toISOString();
  const runtime = detectRuntimeEnvironment();

  let pkg: {
    scripts?: Record<string, string>;
    engines?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  } = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  } catch {
    pkg = {};
  }

  const lockCandidates = ['bun.lock', 'bun.lockb', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'];
  const presentLocks = lockCandidates.filter((f) => fs.existsSync(path.join(cwd, f)));
  const primaryLock = presentLocks[0] || null;
  const conflictingLockfiles = presentLocks.length > 1 ? presentLocks.slice(1) : [];

  let packageManager: BuildDiagnosticsState['packageManager'] = 'unknown';
  if (presentLocks.includes('bun.lock') || presentLocks.includes('bun.lockb')) packageManager = 'bun';
  else if (presentLocks.includes('package-lock.json')) packageManager = 'npm';
  else if (presentLocks.includes('pnpm-lock.yaml')) packageManager = 'pnpm';
  else if (presentLocks.includes('yarn.lock')) packageManager = 'yarn';

  const requiredRuntimeBuildPackages = [
    'vite',
    '@vitejs/plugin-react',
    '@tailwindcss/vite',
    'tailwindcss',
    'vite-plugin-pwa',
    'esbuild',
    'typescript',
  ];
  const prodDeps = pkg.dependencies || {};
  const missingBuildOrRuntimeDeps = requiredRuntimeBuildPackages.filter((name) => !(name in prodDeps));

  const distDir = path.resolve(process.env.AH_STATIC_DIR || path.join(cwd, 'dist'));
  const artifactsPresent = {
    distIndexHtml: fs.existsSync(path.join(distDir, 'index.html')),
    distAdminHtml: fs.existsSync(path.join(distDir, 'admin.html')),
    distManifest: fs.existsSync(path.join(distDir, 'manifest.webmanifest')),
    distServiceWorker: fs.existsSync(path.join(distDir, 'sw.js')),
  };

  const hasNixpacks = fs.existsSync(path.join(cwd, 'nixpacks.toml'));
  const hasRailway = fs.existsSync(path.join(cwd, 'railway.toml'));
  const hasRender = fs.existsSync(path.join(cwd, 'render.yaml'));
  const hasVercel = fs.existsSync(path.join(cwd, 'vercel.json'));
  const hasDocker = fs.existsSync(path.join(cwd, 'Dockerfile'));
  const hasNvmrc = fs.existsSync(path.join(cwd, '.nvmrc')) || fs.existsSync(path.join(cwd, '.node-version'));

  const hostingConfigs: HostingConfigAuditItem[] = [
    {
      platform: 'Nixpacks',
      configFile: 'nixpacks.toml',
      present: hasNixpacks,
      buildCommand: 'bun install --frozen-lockfile && bun run build',
      startCommand: 'node --experimental-strip-types server.ts',
      supportScope: 'Full-Stack (Express + WS + SPA)',
      status: hasNixpacks && missingBuildOrRuntimeDeps.length === 0 ? 'READY' : 'PARTIAL',
      notes: hasNixpacks
        ? 'Provisions Node.js 22 + Bun so Vite 8 and server.ts run cleanly even with bun.lock.'
        : 'Add nixpacks.toml with nodejs_22 + bun to avoid Bun-only Nixpacks failures.',
    },
    {
      platform: 'Railway',
      configFile: 'railway.toml',
      present: hasRailway,
      buildCommand: 'bun install --frozen-lockfile && bun run build',
      startCommand: 'node --experimental-strip-types server.ts',
      supportScope: 'Full-Stack (Express + WS + SPA)',
      status: hasRailway && hasNixpacks ? 'READY' : 'PARTIAL',
      notes: 'Uses NIXPACKS builder + /api/health probe + persistent Node 22 server.ts runtime.',
    },
    {
      platform: 'Render',
      configFile: 'render.yaml',
      present: hasRender,
      buildCommand: 'bun install --frozen-lockfile && bun run build',
      startCommand: 'node server.ts',
      supportScope: 'Full-Stack (Express + WS + SPA)',
      status: hasRender && hasNvmrc ? 'READY' : 'PARTIAL',
      notes: 'Node 22 service blueprint with /api/health probe and persistent data path.',
    },
    {
      platform: 'Vercel',
      configFile: 'vercel.json',
      present: hasVercel,
      buildCommand: 'bun install --frozen-lockfile && bun run build',
      startCommand: 'Static SPA CDN (VITE_API_BASE_URL -> Backend)',
      supportScope: 'Frontend Static SPA + Centralized API',
      status: hasVercel ? 'READY' : 'MISSING',
      notes: 'Hosts Vite SPA (/index.html + /admin.html); point VITE_API_BASE_URL to your Railway/Render/Cloud Run backend for WebSockets & server state.',
    },
    {
      platform: 'Docker',
      configFile: 'Dockerfile',
      present: hasDocker,
      buildCommand: 'docker build . (bun install --frozen-lockfile && bun run build)',
      startCommand: 'node server.ts',
      supportScope: 'Full-Stack (Express + WS + SPA)',
      status: hasDocker ? 'READY' : 'MISSING',
      notes: 'Multi-arch Node 22 Slim image with Bun package manager and /api/health HEALTHCHECK.',
    },
  ];

  const requiredNodeRange = pkg.engines?.node || 'unspecified';
  const nodeMajor = Number(process.version.replace(/^v/, '').split('.')[0] || 0);
  const nodeMinor = Number(process.version.replace(/^v/, '').split('.')[1] || 0);
  const nodeCompatible = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 12);

  let buildStatus: 'PASS' | 'WARN' | 'FAIL' = 'PASS';
  let failedBuildStage: string | null = null;
  let actualErrorMessage: string | null = null;
  let suggestedFix: string | null = null;

  if (lastBuildPipelineResult) {
    buildStatus = lastBuildPipelineResult.buildStatus;
    failedBuildStage = lastBuildPipelineResult.failedBuildStage;
    actualErrorMessage = lastBuildPipelineResult.actualErrorMessage;
    suggestedFix = lastBuildPipelineResult.suggestedFix;
  } else if (!nodeCompatible) {
    buildStatus = 'FAIL';
    failedBuildStage = 'Runtime Version';
    actualErrorMessage = `Node.js ${process.version} does not satisfy required ${requiredNodeRange} for Vite 8 and node server.ts.`;
    suggestedFix = 'Upgrade container/host runtime to Node.js >= 22.12.0 (see .nvmrc and nixpacks.toml).';
  } else if (missingBuildOrRuntimeDeps.length > 0) {
    buildStatus = 'WARN';
    failedBuildStage = 'Dependencies';
    actualErrorMessage = `Build/runtime packages missing from production dependencies: ${missingBuildOrRuntimeDeps.join(', ')}`;
    suggestedFix = 'Move build/runtime dependencies into package.json "dependencies" so NODE_ENV=production installs them.';
  } else if (conflictingLockfiles.length > 0) {
    buildStatus = 'WARN';
    failedBuildStage = 'Lockfile Parity';
    actualErrorMessage = `Multiple lockfiles detected (${presentLocks.join(', ')}).`;
    suggestedFix = 'Keep a single canonical lockfile (bun.lock) to avoid non-deterministic CI/Nixpacks installs.';
  } else if (!artifactsPresent.distIndexHtml || !artifactsPresent.distAdminHtml) {
    buildStatus = 'WARN';
    failedBuildStage = 'Build Artifacts';
    actualErrorMessage = 'Production dist/ bundle artifacts (dist/index.html / dist/admin.html) are not built on disk yet.';
    suggestedFix = 'Run "bun run build" (or click "Run Build & Lint Check") to generate dist/ artifacts.';
  }

  let dataWritable = false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    dataWritable = true;
  } catch {
    dataWritable = false;
  }

  const hasFailCheck = Boolean(lastVerification?.checks.some((c) => c.status === 'FAIL' && c.id === 'backend_runtime'));
  const productionHealthStatus: BuildDiagnosticsState['productionHealthStatus'] =
    !dataWritable || hasFailCheck ? 'DEGRADED' : 'HEALTHY';

  return {
    checkedAt,
    hostingPlatform: runtime.hostingProvider,
    packageManager,
    lockfile: primaryLock,
    conflictingLockfiles,
    nodeVersion: process.version,
    bunVersion: bunVersionOverride ?? detectBunVersionSync(),
    requiredNodeRange,
    buildCommand:
      packageManager === 'bun'
        ? `bun install --frozen-lockfile && ${pkg.scripts?.build || 'vite build'}`
        : `${packageManager} run build`,
    startCommand: pkg.scripts?.start || 'node server.ts',
    buildStatus,
    failedBuildStage,
    actualErrorMessage,
    suggestedFix,
    productionHealthStatus,
    missingBuildOrRuntimeDeps,
    artifactsPresent,
    hostingConfigs,
    lastPipelineRunAt: lastBuildPipelineResult?.checkedAt || null,
    pipelineStages: lastBuildPipelineResult?.stages || [],
  };
}

export async function runBuildPipelineDiagnostics(): Promise<BuildDiagnosticsState> {
  if (activeBuildPipelinePromise) return activeBuildPipelinePromise;

  activeBuildPipelinePromise = (async () => {
    const cwd = process.cwd();
    const stages: Array<{ stage: string; status: 'PASS' | 'FAIL' | 'SKIP'; durationMs: number; detail: string }> = [];
    let failedStage: string | null = null;
    let errorMsg: string | null = null;
    let suggestedFix: string | null = null;
    let detectedBunVer: string | null = null;

    // 1. Check Bun binary version cleanly
    const tBun = Date.now();
    try {
      const { stdout } = await execFileAsync('bun', ['--version'], { cwd, timeout: 5000 });
      detectedBunVer = stdout.trim();
      stages.push({
        stage: 'Toolchain (Node + Bun)',
        status: 'PASS',
        durationMs: Math.max(1, Date.now() - tBun),
        detail: `Node ${process.version} · Bun v${detectedBunVer}`,
      });
    } catch {
      stages.push({
        stage: 'Toolchain (Node + Bun)',
        status: 'SKIP',
        durationMs: Math.max(1, Date.now() - tBun),
        detail: `Node ${process.version} active (bun CLI not in PATH)`,
      });
    }

    // 2. TypeScript type check (direct node execution of typescript/bin/tsc)
    const tscScript = path.join(cwd, 'node_modules', 'typescript', 'bin', 'tsc');
    const tscBin = fs.existsSync(tscScript) ? tscScript : path.join(cwd, 'node_modules', '.bin', 'tsc');
    const tTsc = Date.now();
    if (fs.existsSync(tscBin)) {
      try {
        if (tscBin === tscScript) {
          await execFileAsync(process.execPath, [tscScript, '--noEmit'], { cwd, timeout: 90_000, maxBuffer: 4 * 1024 * 1024 });
        } else {
          await execFileAsync(tscBin, ['--noEmit'], { cwd, timeout: 90_000, maxBuffer: 4 * 1024 * 1024 });
        }
        stages.push({
          stage: 'TypeScript Check',
          status: 'PASS',
          durationMs: Math.max(1, Date.now() - tTsc),
          detail: 'tsc --noEmit passed with zero errors',
        });
      } catch (err: unknown) {
        const e = err as { stdout?: string; stderr?: string; message?: string };
        const rawOut = scrubSecretsFromLog(`${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`);
        failedStage = 'TypeScript Check';
        errorMsg = rawOut || 'TypeScript typecheck failed.';
        suggestedFix = 'Resolve the reported TypeScript compiler errors in src/ or server/ before deploying.';
        stages.push({
          stage: 'TypeScript Check',
          status: 'FAIL',
          durationMs: Math.max(1, Date.now() - tTsc),
          detail: errorMsg.slice(0, 240),
        });
      }
    } else {
      failedStage = 'Dependencies';
      errorMsg = 'TypeScript compiler missing in node_modules/typescript.';
      suggestedFix = 'Run "bun install --frozen-lockfile" before building.';
      stages.push({
        stage: 'TypeScript Check',
        status: 'FAIL',
        durationMs: Math.max(1, Date.now() - tTsc),
        detail: errorMsg,
      });
    }

    // 3. ESLint check
    const eslintBin = path.join(cwd, 'node_modules', '.bin', 'eslint');
    const tLint = Date.now();
    if (!failedStage && fs.existsSync(eslintBin)) {
      try {
        await execFileAsync(eslintBin, ['.'], { cwd, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
        stages.push({
          stage: 'Lint Check',
          status: 'PASS',
          durationMs: Math.max(1, Date.now() - tLint),
          detail: 'eslint . passed cleanly',
        });
      } catch (err: unknown) {
        const e = err as { stdout?: string; stderr?: string; message?: string };
        const rawOut = scrubSecretsFromLog(`${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`);
        failedStage = 'Lint Check';
        errorMsg = rawOut || 'ESLint reported errors.';
        suggestedFix = 'Fix ESLint security/rule violations reported in the output above.';
        stages.push({
          stage: 'Lint Check',
          status: 'FAIL',
          durationMs: Math.max(1, Date.now() - tLint),
          detail: errorMsg.slice(0, 240),
        });
      }
    } else if (failedStage) {
      stages.push({ stage: 'Lint Check', status: 'SKIP', durationMs: 0, detail: 'Skipped due to earlier failure' });
    } else {
      stages.push({ stage: 'Lint Check', status: 'SKIP', durationMs: 0, detail: 'eslint CLI omitted in dev-pruned production environment' });
    }

    // 4. Production Vite Build
    const viteBin = path.join(cwd, 'node_modules', 'vite', 'bin', 'vite.js');
    const tBuild = Date.now();
    if (!failedStage && fs.existsSync(viteBin)) {
      try {
        await execFileAsync(process.execPath, [viteBin, 'build'], {
          cwd,
          timeout: 120_000,
          maxBuffer: 8 * 1024 * 1024,
        });
        stages.push({
          stage: 'Vite Production Build',
          status: 'PASS',
          durationMs: Math.max(1, Date.now() - tBuild),
          detail: 'vite build generated dist/index.html, dist/admin.html, and PWA assets',
        });
      } catch (err: unknown) {
        const e = err as { stdout?: string; stderr?: string; message?: string };
        const rawOut = scrubSecretsFromLog(`${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`);
        failedStage = 'Vite Production Build';
        errorMsg = rawOut || 'Vite production build failed.';
        suggestedFix =
          'Check vite.config.ts plugins, chunk dependencies, and ensure Node >= 22.12.0 is active.';
        stages.push({
          stage: 'Vite Production Build',
          status: 'FAIL',
          durationMs: Math.max(1, Date.now() - tBuild),
          detail: errorMsg.slice(0, 240),
        });
      }
    } else if (failedStage) {
      stages.push({ stage: 'Vite Production Build', status: 'SKIP', durationMs: 0, detail: 'Skipped due to earlier failure' });
    }

    // 5. Artifact Verification
    const tArt = Date.now();
    const distDir = path.resolve(process.env.AH_STATIC_DIR || path.join(cwd, 'dist'));
    const hasMain = fs.existsSync(path.join(distDir, 'index.html'));
    const hasAdmin = fs.existsSync(path.join(distDir, 'admin.html'));
    if (!failedStage && (!hasMain || !hasAdmin)) {
      failedStage = 'Build Artifacts';
      errorMsg = 'Expected dist/index.html or dist/admin.html was not produced.';
      suggestedFix = 'Verify vite.config.ts build.rollupOptions.input paths and re-run bun run build.';
      stages.push({
        stage: 'Build Artifacts',
        status: 'FAIL',
        durationMs: Math.max(1, Date.now() - tArt),
        detail: errorMsg,
      });
    } else if (!failedStage) {
      stages.push({
        stage: 'Build Artifacts',
        status: 'PASS',
        durationMs: Math.max(1, Date.now() - tArt),
        detail: 'Verified dist/index.html & dist/admin.html on disk',
      });
    }

    lastBuildPipelineResult = {
      checkedAt: new Date().toISOString(),
      buildStatus: failedStage ? 'FAIL' : 'PASS',
      failedBuildStage: failedStage,
      actualErrorMessage: errorMsg,
      suggestedFix,
      stages,
    };

    return inspectBuildAndPlatformStatus(detectedBunVer);
  })().finally(() => {
    activeBuildPipelinePromise = null;
  });

  return activeBuildPipelinePromise;
}

export function auditEnvironmentVariables(): {
  items: EnvAuditItem[];
  configuredCount: number;
  missingRequired: string[];
  missingOptional: string[];
} {
  const items: EnvAuditItem[] = ENV_SPEC.map((spec) => {
    const raw = process.env[spec.name];
    const configured = Boolean(raw && raw.trim().length > 0);
    return {
      name: spec.name,
      category: spec.category,
      required: spec.required,
      isSecret: spec.isSecret,
      configured,
      source: configured ? 'env' : 'missing',
      ...(!spec.isSecret && configured ? { nonSecretValue: raw!.trim() } : {}),
      purpose: spec.purpose,
    };
  });

  const configuredCount = items.filter((i) => i.configured).length;
  const missingRequired = items.filter((i) => i.required && !i.configured).map((i) => i.name);
  const missingOptional = items.filter((i) => !i.required && !i.configured).map((i) => i.name);

  return { items, configuredCount, missingRequired, missingOptional };
}

async function httpProbe(
  url: string,
  timeoutMs = 5000
): Promise<{ ok: boolean; status: number | null; latencyMs: number; error: string | null }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'AH-TRADING-DeploymentCheck/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return {
      ok: res.ok,
      status: res.status,
      latencyMs: Math.max(1, Date.now() - t0),
      error: res.ok ? null : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      latencyMs: Math.max(1, Date.now() - t0),
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function runDeploymentVerification(): Promise<{
  checkedAt: string;
  checks: DeploymentCheckItem[];
  outboundRegion: string | null;
  outboundCountry: string | null;
  summary: { pass: number; warn: number; fail: number };
}> {
  const checkedAt = new Date().toISOString();
  const fb = readFirebaseConfigSafe();
  const envAudit = auditEnvironmentVariables();
  const geminiStatus = getGeminiSecretStatus();
  const aiHealth = getAiHealthSummary();
  const sfu = getMeetingSfuStatus({ includeDiagnostics: true });
  const ice = getMeetingIceConfig();
  const runtime = detectRuntimeEnvironment();

  const [
    binanceSpotPrimary,
    binanceSpotVision,
    binanceFutures,
    bybitSpot,
    bybitLinear,
    okxSpot,
    coinbaseSpot,
    geoInfo,
  ] = await Promise.all([
    httpProbe('https://api.binance.com/api/v3/ping', 4500),
    httpProbe('https://data-api.binance.vision/api/v3/ping', 4500),
    httpProbe('https://fapi.binance.com/fapi/v1/ping', 4500),
    httpProbe('https://api.bybit.com/v5/market/orderbook?category=spot&symbol=BTCUSDT&limit=1', 4500),
    httpProbe('https://api.bybit.com/v5/market/orderbook?category=linear&symbol=BTCUSDT&limit=1', 4500),
    httpProbe('https://www.okx.com/api/v5/market/books?instId=BTC-USDT&sz=1', 4500),
    httpProbe('https://api.exchange.coinbase.com/products/BTC-USD/ticker', 4500),
    (async () => {
      try {
        const r = await fetch('https://ipapi.co/json/', { signal: AbortSignal.timeout(3500) });
        if (!r.ok) return { region: null, country: null };
        const d = (await r.json()) as { city?: string; country_name?: string; country?: string };
        return {
          region: [d.city, d.country_name].filter(Boolean).join(', ') || null,
          country: d.country || null,
        };
      } catch {
        return { region: null, country: null };
      }
    })(),
  ]);

  if (binanceSpotPrimary.status !== null) {
    recordBinanceVenueHttpStatus('spot', binanceSpotPrimary.status, {
      context: 'deployment-verify',
      endpoint: 'https://api.binance.com/api/v3/ping',
      fallbackProvider: binanceSpotVision.ok
        ? 'data-api.binance.vision'
        : bybitSpot.ok
        ? 'Bybit Spot'
        : okxSpot.ok
        ? 'OKX Spot'
        : null,
    });
  }
  if (binanceFutures.status !== null) {
    recordBinanceVenueHttpStatus('futures', binanceFutures.status, {
      context: 'deployment-verify',
      endpoint: 'https://fapi.binance.com/fapi/v1/ping',
      fallbackProvider: bybitLinear.ok ? 'Bybit Linear v5' : null,
    });
  }

  let dataDirWritable = false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const testPath = path.join(DATA_DIR, '.write_probe.tmp');
    fs.writeFileSync(testPath, checkedAt, 'utf8');
    fs.unlinkSync(testPath);
    dataDirWritable = true;
  } catch {
    dataDirWritable = false;
  }

  const checks: DeploymentCheckItem[] = [
    {
      id: 'backend_runtime',
      label: 'Backend Server & Persistent Store',
      category: 'Core',
      status: dataDirWritable ? 'PASS' : 'FAIL',
      detail: dataDirWritable
        ? `${runtime.hostingProvider} (${runtime.mode}) · Node ${runtime.nodeVersion} · Data store writable`
        : `Data store directory is not writable on ${runtime.hostingProvider}.`,
      remediation: dataDirWritable ? undefined : 'Ensure AH_DATA_DIR points to a writable persistent mount.',
      checkedAt,
    },
    {
      id: 'firebase_config',
      label: 'Firebase Project & Firestore Parity',
      category: 'Database',
      status: fb.present && fb.projectId ? 'PASS' : 'FAIL',
      detail: fb.present
        ? `Project: ${fb.projectId} · DB: ${fb.databaseId || '(default)'}`
        : 'firebase-applet-config.json is missing or unreadable.',
      remediation: fb.present ? undefined : 'Sync firebase-applet-config.json across Preview and Production.',
      checkedAt,
    },
    {
      id: 'auth_secrets',
      label: 'Auth & Session Security Secrets',
      category: 'Auth',
      status:
        !envAudit.missingRequired.includes('SESSION_SECRET') && !envAudit.missingRequired.includes('ADMIN_PASSCODE')
          ? 'PASS'
          : 'WARN',
      detail:
        envAudit.missingRequired.includes('SESSION_SECRET') || envAudit.missingRequired.includes('ADMIN_PASSCODE')
          ? `Missing env secrets: ${envAudit.missingRequired.filter((n) => n === 'SESSION_SECRET' || n === 'ADMIN_PASSCODE').join(', ')}`
          : 'SESSION_SECRET and ADMIN_PASSCODE configured in server environment.',
      remediation: 'Set SESSION_SECRET and ADMIN_PASSCODE in production hosting secrets so sessions stay stable across restarts.',
      checkedAt,
    },
    {
      id: 'ai_provider',
      label: 'AI Provider Readiness',
      category: 'AI',
      status: geminiStatus.configured || aiHealth.verifiedConnected ? 'PASS' : 'WARN',
      detail: `${aiHealth.activeEngineName} (${aiHealth.activeModelId}) · ${aiHealth.status}${geminiStatus.conflictingGoogleKey ? ' · Note: both GEMINI_API_KEY and GOOGLE_API_KEY are set' : ''}`,
      remediation:
        geminiStatus.configured || aiHealth.verifiedConnected
          ? undefined
          : 'Configure GEMINI_API_KEY in server secrets or connect an active provider in AI Providers.',
      checkedAt,
    },
    {
      id: 'binance_spot_primary',
      label: 'Binance Spot REST (api.binance.com)',
      category: 'Market Data',
      status: binanceSpotPrimary.ok ? 'PASS' : binanceSpotPrimary.status === 451 ? 'FAIL' : 'WARN',
      httpStatus: binanceSpotPrimary.status,
      latencyMs: binanceSpotPrimary.latencyMs,
      detail: binanceSpotPrimary.ok
        ? `Reachable (${binanceSpotPrimary.latencyMs}ms) from ${geoInfo.region || 'current region'}`
        : binanceSpotPrimary.status === 451
        ? `HTTP 451 — Region blocked from ${geoInfo.region || 'current server region'}. Automatic failover active.`
        : binanceSpotPrimary.error || 'Unreachable',
      remediation:
        binanceSpotPrimary.status === 451
          ? 'Production server IP is in a Binance-restricted region. Deploy in a Binance-supported region or rely on official Vision / Bybit public Spot feeds.'
          : undefined,
      checkedAt,
    },
    {
      id: 'binance_spot_vision',
      label: 'Binance Public Market Data (data-api.binance.vision)',
      category: 'Market Data',
      status: binanceSpotVision.ok ? 'PASS' : 'FAIL',
      httpStatus: binanceSpotVision.status,
      latencyMs: binanceSpotVision.latencyMs,
      detail: binanceSpotVision.ok
        ? `Reachable (${binanceSpotVision.latencyMs}ms) · Read-only Spot fallback ready`
        : binanceSpotVision.error || 'Unreachable',
      checkedAt,
    },
    {
      id: 'binance_futures',
      label: 'Binance Futures REST (fapi.binance.com)',
      category: 'Market Data',
      status: binanceFutures.ok ? 'PASS' : binanceFutures.status === 451 ? 'FAIL' : 'WARN',
      httpStatus: binanceFutures.status,
      latencyMs: binanceFutures.latencyMs,
      detail: binanceFutures.ok
        ? `Reachable (${binanceFutures.latencyMs}ms) from ${geoInfo.region || 'current region'}`
        : binanceFutures.status === 451
        ? `HTTP 451 — Region blocked from ${geoInfo.region || 'current server region'}. Bybit Linear fallback active.`
        : binanceFutures.error || 'Unreachable',
      remediation:
        binanceFutures.status === 451
          ? 'Binance Futures enforces legal regional blocking on this egress IP. Deploy in a supported region or use Bybit Linear / OKX public derivatives data.'
          : undefined,
      checkedAt,
    },
    {
      id: 'market_fallbacks',
      label: 'Alternative Market Providers (Bybit / OKX / Coinbase)',
      category: 'Market Data',
      status: bybitSpot.ok && bybitLinear.ok ? 'PASS' : okxSpot.ok || coinbaseSpot.ok ? 'WARN' : 'FAIL',
      detail: `Bybit Spot: ${bybitSpot.ok ? 'OK' : bybitSpot.error} · Bybit Linear: ${bybitLinear.ok ? 'OK' : bybitLinear.error} · OKX: ${okxSpot.ok ? 'OK' : okxSpot.error} · Coinbase: ${coinbaseSpot.ok ? 'OK' : coinbaseSpot.error}`,
      checkedAt,
    },
    {
      id: 'webrtc_turn_sfu',
      label: 'WebRTC Calling Relay (TURN / SFU)',
      category: 'Calling',
      status: sfu.sfuConfigured || sfu.turnConfigured ? 'PASS' : 'WARN',
      detail: sfu.sfuConfigured
        ? `SFU active (${sfu.sfuProvider}) · TURN ${sfu.turnConfigured ? 'configured' : 'not set'} · ${ice.iceServers.length} ICE servers`
        : sfu.turnConfigured
        ? `TURN relay configured · ${ice.iceServers.length} ICE servers (cross-network relay ready)`
        : 'STUN-only mode — NO TURN / SFU relay configured. Real-device calls across Wi-Fi ↔ 4G/5G or strict NAT firewalls may fail.',
      remediation:
        sfu.sfuConfigured || sfu.turnConfigured
          ? undefined
          : 'Configure TURN_URL, TURN_USERNAME, and TURN_CREDENTIAL (or LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET) in server environment secrets. Hidden from end users automatically.',
      checkedAt,
    },
    {
      id: 'cors_urls',
      label: 'Production URL & CORS Parity',
      category: 'Network',
      status: process.env.APP_URL || process.env.CANONICAL_BACKEND_URL ? 'PASS' : 'WARN',
      detail: `APP_URL: ${process.env.APP_URL || 'not set'} · CANONICAL_BACKEND_URL: ${process.env.CANONICAL_BACKEND_URL || 'not set'} · CORS list: ${process.env.CORS_ALLOWED_ORIGINS || process.env.ALLOWED_ORIGINS ? 'configured' : 'default same-origin'}`,
      remediation:
        process.env.APP_URL || process.env.CANONICAL_BACKEND_URL
          ? undefined
          : 'Set APP_URL and CANONICAL_BACKEND_URL in production hosting environment for consistent Desktop/Mobile sync.',
      checkedAt,
    },
  ];

  const summary = {
    pass: checks.filter((c) => c.status === 'PASS').length,
    warn: checks.filter((c) => c.status === 'WARN').length,
    fail: checks.filter((c) => c.status === 'FAIL').length,
  };

  lastVerification = {
    checkedAt,
    checks,
    outboundRegion: geoInfo.region,
    outboundCountry: geoInfo.country,
  };

  return {
    checkedAt,
    checks,
    outboundRegion: geoInfo.region,
    outboundCountry: geoInfo.country,
    summary,
  };
}

export function listDeploymentSnapshots(): DeploymentSnapshotMeta[] {
  try {
    ensureSnapshotsDir();
    const files = fs
      .readdirSync(SNAPSHOTS_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    return files
      .map((file) => {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(SNAPSHOTS_DIR, file), 'utf8')) as DeploymentSnapshotRecord;
          return {
            id: parsed.id,
            createdAt: parsed.createdAt,
            createdBy: parsed.createdBy,
            label: parsed.label,
            environment: parsed.environment,
            configuredCount: parsed.configuredCount,
            missingRequiredCount: parsed.missingRequiredCount,
            passCount: parsed.passCount,
            failCount: parsed.failCount,
            firebaseProjectId: parsed.firebaseProjectId,
          };
        } catch {
          return null;
        }
      })
      .filter((x): x is DeploymentSnapshotMeta => Boolean(x));
  } catch {
    return [];
  }
}

export function createDeploymentSnapshot(createdBy: string, label = 'Manual pre-deployment backup'): DeploymentSnapshotMeta {
  ensureSnapshotsDir();
  const runtime = detectRuntimeEnvironment();
  const envAudit = auditEnvironmentVariables();
  const fb = readFirebaseConfigSafe();
  const id = `dep_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  const nonSecretConfig: Record<string, string> = {};
  const envPresence: Record<string, boolean> = {};
  for (const item of envAudit.items) {
    envPresence[item.name] = item.configured;
    if (!item.isSecret && item.nonSecretValue) {
      nonSecretConfig[item.name] = item.nonSecretValue;
    }
  }

  const record: DeploymentSnapshotRecord = {
    id,
    createdAt: new Date().toISOString(),
    createdBy,
    label: label.slice(0, 120),
    environment: `${runtime.hostingProvider} (${runtime.mode})`,
    configuredCount: envAudit.configuredCount,
    missingRequiredCount: envAudit.missingRequired.length,
    passCount: lastVerification ? lastVerification.checks.filter((c) => c.status === 'PASS').length : 0,
    failCount: lastVerification ? lastVerification.checks.filter((c) => c.status === 'FAIL').length : 0,
    firebaseProjectId: fb.projectId,
    nonSecretConfig,
    envPresence,
    checksSummary: (lastVerification?.checks || []).map((c) => ({ id: c.id, status: c.status, detail: c.detail })),
  };

  fs.writeFileSync(path.join(SNAPSHOTS_DIR, `${id}.json`), JSON.stringify(record, null, 2), { mode: 0o600 });

  // Retain latest MAX_SNAPSHOTS files
  const files = fs
    .readdirSync(SNAPSHOTS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse();
  for (const stale of files.slice(MAX_SNAPSHOTS)) {
    try {
      fs.unlinkSync(path.join(SNAPSHOTS_DIR, stale));
    } catch {
      // ignore
    }
  }

  const { nonSecretConfig: _n, envPresence: _e, checksSummary: _c, ...meta } = record;
  return meta;
}

export function rollbackDeploymentNonSecretConfig(snapshotId: string): {
  ok: boolean;
  restoredKeys: string[];
  skippedSecrets: number;
  error?: string;
} {
  ensureSnapshotsDir();
  const safeId = path.basename(snapshotId).replace(/[^a-zA-Z0-9_-]/g, '');
  const fullPath = path.resolve(SNAPSHOTS_DIR, `${safeId}.json`);
  if (!fullPath.startsWith(SNAPSHOTS_DIR + path.sep) || !fs.existsSync(fullPath)) {
    return { ok: false, restoredKeys: [], skippedSecrets: 0, error: 'Snapshot not found.' };
  }
  const snap = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as DeploymentSnapshotRecord;
  const secretKeys = new Set(ENV_SPEC.filter((s) => s.isSecret).map((s) => s.name));
  const allowedNonSecretKeys = new Set(ENV_SPEC.filter((s) => !s.isSecret).map((s) => s.name));
  const restoredKeys: string[] = [];
  let skippedSecrets = 0;

  for (const [key, val] of Object.entries(snap.nonSecretConfig || {})) {
    if (secretKeys.has(key) || !allowedNonSecretKeys.has(key)) {
      skippedSecrets++;
      continue;
    }
    if (typeof val === 'string' && val.trim().length > 0) {
      process.env[key] = val.trim();
      restoredKeys.push(key);
    }
  }
  return { ok: true, restoredKeys, skippedSecrets };
}

export function buildNonSecretManifest() {
  const runtime = detectRuntimeEnvironment();
  const fb = readFirebaseConfigSafe();
  const envAudit = auditEnvironmentVariables();

  const nonSecretDefaults: Record<string, string> = {};
  for (const item of envAudit.items) {
    if (!item.isSecret && item.nonSecretValue) {
      nonSecretDefaults[item.name] = item.nonSecretValue;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    runtime,
    firebase: {
      projectId: fb.projectId,
      databaseId: fb.databaseId,
      authDomain: fb.authDomain,
    },
    nonSecretConfig: nonSecretDefaults,
    requiredSecretsToVerifyInHost: ENV_SPEC.filter((s) => s.isSecret && s.required).map((s) => ({
      name: s.name,
      configuredHere: Boolean(process.env[s.name]?.trim()),
      purpose: s.purpose,
    })),
    optionalSecretsToVerifyInHost: ENV_SPEC.filter((s) => s.isSecret && !s.required).map((s) => ({
      name: s.name,
      configuredHere: Boolean(process.env[s.name]?.trim()),
      purpose: s.purpose,
    })),
    hostingSync: {
      vercelApiAuthorized: Boolean(process.env.VERCEL_TOKEN?.trim() && process.env.VERCEL_PROJECT_ID?.trim()),
      githubApiAuthorized: Boolean(process.env.GITHUB_TOKEN?.trim() && process.env.GITHUB_REPO?.trim()),
      note: 'Secret values are never exported or written to disk. Configure production secrets directly in your hosting provider secrets manager.',
    },
  };
}

export async function runHostingSyncCheck(options?: { dryRun?: boolean }): Promise<{
  ok: boolean;
  provider: string;
  dryRun: boolean;
  syncedKeys: string[];
  skippedExistingSecrets: string[];
  manualActionRequired: string[];
  message: string;
}> {
  const dryRun = options?.dryRun !== false;
  const vercelToken = process.env.VERCEL_TOKEN?.trim();
  const vercelProjectId = process.env.VERCEL_PROJECT_ID?.trim();
  const vercelTeamId = process.env.VERCEL_TEAM_ID?.trim();
  const envAudit = auditEnvironmentVariables();
  const manualActionRequired = envAudit.items
    .filter((i) => i.isSecret && i.required && !i.configured)
    .map((i) => i.name);

  if (!vercelToken || !vercelProjectId) {
    return {
      ok: true,
      provider: 'Manual / Hosting Console',
      dryRun: true,
      syncedKeys: [],
      skippedExistingSecrets: [],
      manualActionRequired: [
        ...manualActionRequired,
        ...(!vercelToken ? ['VERCEL_TOKEN (only if syncing to Vercel)'] : []),
      ],
      message:
        'Automated hosting API sync is not authorized in this runtime. AI Studio Build Preview cannot push secrets directly to external hosting providers. Export the non-secret manifest and configure required secrets in your host dashboard (or provide VERCEL_TOKEN + VERCEL_PROJECT_ID).',
    };
  }

  try {
    const teamQuery = vercelTeamId ? `?teamId=${encodeURIComponent(vercelTeamId)}` : '';
    const existingRes = await fetch(
      `https://api.vercel.com/v9/projects/${encodeURIComponent(vercelProjectId)}/env${teamQuery}`,
      {
        headers: { Authorization: `Bearer ${vercelToken}` },
        signal: AbortSignal.timeout(7000),
      }
    );
    if (!existingRes.ok) {
      return {
        ok: false,
        provider: 'Vercel',
        dryRun,
        syncedKeys: [],
        skippedExistingSecrets: [],
        manualActionRequired,
        message: `Vercel API returned HTTP ${existingRes.status}. Verify VERCEL_TOKEN permissions and VERCEL_PROJECT_ID.`,
      };
    }
    const existingData = (await existingRes.json()) as { envs?: Array<{ key: string }> };
    const existingKeys = new Set((existingData.envs || []).map((e) => e.key));

    const candidates = envAudit.items.filter(
      (item) => !item.isSecret && item.configured && item.nonSecretValue && !existingKeys.has(item.name)
    );
    const skippedExistingSecrets = envAudit.items
      .filter((item) => item.isSecret && existingKeys.has(item.name))
      .map((item) => item.name);

    if (dryRun || candidates.length === 0) {
      return {
        ok: true,
        provider: 'Vercel',
        dryRun: true,
        syncedKeys: candidates.map((c) => c.name),
        skippedExistingSecrets,
        manualActionRequired,
        message:
          candidates.length === 0
            ? 'All non-secret configuration variables are already present in Vercel. Existing secrets were preserved untouched.'
            : `Dry run found ${candidates.length} non-secret variable(s) ready to add to Vercel. Existing secrets will not be overwritten.`,
      };
    }

    const syncedKeys: string[] = [];
    for (const c of candidates) {
      const postRes = await fetch(
        `https://api.vercel.com/v10/projects/${encodeURIComponent(vercelProjectId)}/env${teamQuery}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${vercelToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            key: c.name,
            value: c.nonSecretValue,
            type: 'plain',
            target: ['production', 'preview'],
          }),
          signal: AbortSignal.timeout(6000),
        }
      );
      if (postRes.ok) syncedKeys.push(c.name);
    }

    return {
      ok: true,
      provider: 'Vercel',
      dryRun: false,
      syncedKeys,
      skippedExistingSecrets,
      manualActionRequired,
      message: `Synced ${syncedKeys.length} non-secret variable(s) to Vercel. ${skippedExistingSecrets.length} existing secret(s) preserved untouched.`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'Vercel',
      dryRun,
      syncedKeys: [],
      skippedExistingSecrets: [],
      manualActionRequired,
      message: err instanceof Error ? err.message : 'Vercel sync request failed.',
    };
  }
}

export type DeployDestination = 'AUTO' | 'Railway' | 'Nixpacks' | 'Render' | 'Vercel' | 'Docker';

export interface OneClickStageItem {
  id: string;
  label: string;
  status: 'PASS' | 'WARN' | 'FAIL' | 'ACTION_REQUIRED' | 'SKIP';
  durationMs: number;
  detail: string;
  remediation?: string;
}

export interface GitHubSyncInspection {
  status: 'MATCH' | 'DIFF_SAFE_MERGE' | 'CONFLICT' | 'AUTH_REQUIRED' | 'ERROR';
  repo: string | null;
  branch: string;
  protectedBranch: boolean;
  localConflictFiles: Array<{ file: string; line: number }>;
  githubOnlyDeps: string[];
  localOnlyDeps: string[];
  versionDiffs: Array<{ pkg: string; local: string; github: string }>;
  message: string;
}

export interface OneClickDeployReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  targetPlatform: Exclude<DeployDestination, 'AUTO'> | 'Current Server';
  overallStatus:
    | 'DEPLOYED_VERIFIED'
    | 'LOCAL_BUILD_VERIFIED_AUTH_REQUIRED'
    | 'FAILED_BUILD'
    | 'FAILED_CONFLICT'
    | 'FAILED_HEALTH';
  snapshotId: string;
  repairsApplied: string[];
  stages: OneClickStageItem[];
  githubInspection: GitHubSyncInspection;
  deploymentUrl: string | null;
  missingExternalAuth: string[];
  regionalNotices: string[];
  summaryMessage: string;
}

let lastOneClickDeploy: OneClickDeployReport | null = null;
let activeOneClickDeployPromise: Promise<OneClickDeployReport> | null = null;

function scanForMergeConflictMarkers(): Array<{ file: string; line: number }> {
  const cwd = process.cwd();
  const hits: Array<{ file: string; line: number }> = [];
  const conflictRe = /^(<<<<<<<|=======|>>>>>>>)(\s|$)/;
  const skipDirs = new Set([
    'node_modules',
    'dist',
    '.git',
    '.data',
    'uploads',
    'desktop',
    'android-apk',
    'AH_TRADING_WINDOWS',
    'release-downloads',
  ]);

  const checkFile = (absPath: string) => {
    try {
      const text = fs.readFileSync(absPath, 'utf8');
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (conflictRe.test(lines[i])) {
          hits.push({ file: path.relative(cwd, absPath), line: i + 1 });
          break;
        }
      }
    } catch {
      // ignore unreadable binary
    }
  };

  for (const rootFile of ['package.json', 'tsconfig.json', 'vite.config.ts', 'server.ts', 'index.html', 'admin.html']) {
    const full = path.join(cwd, rootFile);
    if (fs.existsSync(full)) checkFile(full);
  }

  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx|json|css|html|toml|ya?ml)$/.test(entry.name)) checkFile(full);
    }
  };
  for (const folder of ['src', 'server', 'shared']) {
    walk(path.join(cwd, folder));
  }
  return hits;
}

function resolveAutoDestination(): Exclude<DeployDestination, 'AUTO'> | 'Current Server' {
  const runtime = detectRuntimeEnvironment();
  if (runtime.railwayEnv) return 'Railway';
  if (runtime.renderEnv) return 'Render';
  if (runtime.vercelEnv) return 'Vercel';
  if (runtime.dockerEnv) return 'Docker';
  if (fs.existsSync(path.join(process.cwd(), 'railway.toml'))) return 'Railway';
  if (fs.existsSync(path.join(process.cwd(), 'nixpacks.toml'))) return 'Nixpacks';
  if (fs.existsSync(path.join(process.cwd(), 'render.yaml'))) return 'Render';
  if (fs.existsSync(path.join(process.cwd(), 'vercel.json'))) return 'Vercel';
  return 'Current Server';
}

function repairSafeBuildAndHostingConfigs(target: Exclude<DeployDestination, 'AUTO'> | 'Current Server'): string[] {
  const cwd = process.cwd();
  const repairs: string[] = [];

  // 1. Ensure .nvmrc & .node-version pin Node 22.24.0
  for (const f of ['.nvmrc', '.node-version']) {
    const p = path.join(cwd, f);
    if (!fs.existsSync(p)) {
      fs.writeFileSync(p, '22.24.0\n', 'utf8');
      repairs.push(`Created ${f} pinning Node 22.24.0`);
    }
  }

  // 2. Ensure build/runtime dependencies exist in package.json "dependencies" (never bump versions, never drop packages)
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
        engines?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      let changed = false;
      pkg.dependencies = pkg.dependencies || {};
      pkg.devDependencies = pkg.devDependencies || {};
      const requiredInProd = [
        'vite',
        '@vitejs/plugin-react',
        '@tailwindcss/vite',
        'tailwindcss',
        'autoprefixer',
        'vite-plugin-pwa',
        'esbuild',
        'typescript',
        'tsx',
      ];
      for (const depName of requiredInProd) {
        if (!pkg.dependencies[depName] && pkg.devDependencies[depName]) {
          pkg.dependencies[depName] = pkg.devDependencies[depName];
          delete pkg.devDependencies[depName];
          changed = true;
          repairs.push(`Moved ${depName} from devDependencies to dependencies`);
        }
      }
      if (!pkg.engines?.node) {
        pkg.engines = { ...(pkg.engines || {}), node: '>=22.18.0' };
        changed = true;
        repairs.push('Added engines.node >=22.18.0 to package.json');
      }
      if (changed) {
        pkg.dependencies = Object.fromEntries(Object.entries(pkg.dependencies).sort(([a], [b]) => a.localeCompare(b)));
        pkg.devDependencies = Object.fromEntries(Object.entries(pkg.devDependencies).sort(([a], [b]) => a.localeCompare(b)));
        fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
      }
    } catch {
      // leave malformed JSON to conflict detector
    }
  }

  // 3. Ensure target hosting config exists without overwriting valid custom configs
  if ((target === 'Nixpacks' || target === 'Railway') && !fs.existsSync(path.join(cwd, 'nixpacks.toml'))) {
    fs.writeFileSync(
      path.join(cwd, 'nixpacks.toml'),
      '[phases.setup]\nnixPkgs = ["nodejs_22", "bun"]\n\n[phases.install]\ncmds = ["bun install --frozen-lockfile"]\n\n[phases.build]\ncmds = ["bun run build"]\n\n[start]\ncmd = "node --experimental-strip-types server.ts"\n',
      'utf8'
    );
    repairs.push('Generated nixpacks.toml (nodejs_22 + bun)');
  }
  if (target === 'Railway' && !fs.existsSync(path.join(cwd, 'railway.toml'))) {
    fs.writeFileSync(
      path.join(cwd, 'railway.toml'),
      '[build]\nbuilder = "NIXPACKS"\nbuildCommand = "bun install --frozen-lockfile && bun run build"\n\n[deploy]\nstartCommand = "node --experimental-strip-types server.ts"\nhealthcheckPath = "/api/health"\nhealthcheckTimeout = 60\nrestartPolicyType = "ON_FAILURE"\nrestartPolicyMaxRetries = 5\n',
      'utf8'
    );
    repairs.push('Generated railway.toml');
  }
  if (target === 'Vercel' && !fs.existsSync(path.join(cwd, 'vercel.json'))) {
    fs.writeFileSync(
      path.join(cwd, 'vercel.json'),
      JSON.stringify(
        {
          $schema: 'https://openapi.vercel.sh/vercel.json',
          framework: 'vite',
          installCommand: 'bun install --frozen-lockfile',
          buildCommand: 'bun run build',
          outputDirectory: 'dist',
          rewrites: [
            { source: '/admin', destination: '/admin.html' },
            { source: '/admin/(.*)', destination: '/admin.html' },
            {
              source: '/((?!api/|assets/|ws|registerSW\\.js|sw\\.js|workbox-.*|manifest\\.webmanifest|icon\\.svg|favicon\\.ico).*)',
              destination: '/index.html',
            },
          ],
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    repairs.push('Generated vercel.json');
  }

  return repairs;
}

async function inspectGitHubMergeState(localConflictFiles: Array<{ file: string; line: number }>): Promise<GitHubSyncInspection> {
  const repo = process.env.GITHUB_REPO?.trim() || null;
  const branch = process.env.GITHUB_DEFAULT_BRANCH?.trim() || 'main';
  const token = process.env.GITHUB_TOKEN?.trim();

  if (localConflictFiles.length > 0) {
    return {
      status: 'CONFLICT',
      repo,
      branch,
      protectedBranch: false,
      localConflictFiles,
      githubOnlyDeps: [],
      localOnlyDeps: [],
      versionDiffs: [],
      message: `Unresolved conflict markers found in ${localConflictFiles.map((h) => `${h.file}:${h.line}`).join(', ')}.`,
    };
  }

  if (!token || !repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return {
      status: 'AUTH_REQUIRED',
      repo,
      branch,
      protectedBranch: false,
      localConflictFiles: [],
      githubOnlyDeps: [],
      localOnlyDeps: [],
      versionDiffs: [],
      message:
        'GitHub repository token/slug (GITHUB_TOKEN + GITHUB_REPO) not configured on server. Local package.json & bun.lock validated; push or resolve remote conflicts via AI Studio GitHub sync panel.',
    };
  }

  try {
    const [pkgRes, branchRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${repo}/contents/package.json?ref=${encodeURIComponent(branch)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.raw+json',
          'User-Agent': 'AH-TRADING-DeployEngine',
        },
        signal: AbortSignal.timeout(7000),
      }),
      fetch(`https://api.github.com/repos/${repo}/branches/${encodeURIComponent(branch)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'AH-TRADING-DeployEngine',
        },
        signal: AbortSignal.timeout(7000),
      }),
    ]);

    if (!pkgRes.ok) {
      return {
        status: 'ERROR',
        repo,
        branch,
        protectedBranch: false,
        localConflictFiles: [],
        githubOnlyDeps: [],
        localOnlyDeps: [],
        versionDiffs: [],
        message: `GitHub API returned HTTP ${pkgRes.status} inspecting ${repo}@${branch}/package.json.`,
      };
    }

    const remotePkg = JSON.parse(await pkgRes.text()) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const localPkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const branchData = branchRes.ok ? ((await branchRes.json()) as { protected?: boolean }) : {};

    const remoteAll = { ...(remotePkg.devDependencies || {}), ...(remotePkg.dependencies || {}) };
    const localAll = { ...(localPkg.devDependencies || {}), ...(localPkg.dependencies || {}) };
    const githubOnlyDeps = Object.keys(remoteAll).filter((k) => !(k in localAll));
    const localOnlyDeps = Object.keys(localAll).filter((k) => !(k in remoteAll));
    const versionDiffs = Object.keys(localAll)
      .filter((k) => k in remoteAll && localAll[k] !== remoteAll[k])
      .map((k) => ({ pkg: k, local: localAll[k], github: remoteAll[k] }));

    const hasDiff = githubOnlyDeps.length > 0 || localOnlyDeps.length > 0 || versionDiffs.length > 0;
    return {
      status: hasDiff ? 'DIFF_SAFE_MERGE' : 'MATCH',
      repo,
      branch,
      protectedBranch: Boolean(branchData.protected),
      localConflictFiles: [],
      githubOnlyDeps,
      localOnlyDeps,
      versionDiffs,
      message: hasDiff
        ? `Compared ${repo}@${branch}: ${githubOnlyDeps.length} GitHub-only dep(s), ${localOnlyDeps.length} local-only dep(s), ${versionDiffs.length} version difference(s). Safe union keeps both sides without dropping working libraries.`
        : `Local package.json matches ${repo}@${branch}.`,
    };
  } catch (err) {
    return {
      status: 'ERROR',
      repo,
      branch,
      protectedBranch: false,
      localConflictFiles: [],
      githubOnlyDeps: [],
      localOnlyDeps: [],
      versionDiffs: [],
      message: scrubSecretsFromLog(err instanceof Error ? err.message : 'GitHub parity inspection failed'),
    };
  }
}

function validateSafeExternalHttpsUrl(raw?: string | null): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return null;
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname.startsWith('10.') || u.hostname.startsWith('192.168.')) {
      return null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

async function dispatchHostingDeploy(
  target: Exclude<DeployDestination, 'AUTO'> | 'Current Server',
  dryRun: boolean
): Promise<{
  status: 'PASS' | 'ACTION_REQUIRED' | 'FAIL';
  deployUrl: string | null;
  missingAuth: string[];
  detail: string;
  remediation?: string;
}> {
  if (dryRun) {
    return {
      status: 'PASS',
      deployUrl: validateSafeExternalHttpsUrl(process.env.APP_URL),
      missingAuth: [],
      detail: `Dry run validated ${target} configuration without dispatching an external deploy.`,
    };
  }

  if (target === 'Vercel') {
    const syncRes = await runHostingSyncCheck({ dryRun: false });
    const hookUrl = validateSafeExternalHttpsUrl(process.env.VERCEL_DEPLOY_HOOK_URL);
    const missing: string[] = [];
    if (!process.env.VERCEL_TOKEN?.trim() || !process.env.VERCEL_PROJECT_ID?.trim()) {
      missing.push('VERCEL_TOKEN', 'VERCEL_PROJECT_ID');
    }
    if (!hookUrl) missing.push('VERCEL_DEPLOY_HOOK_URL');

    if (hookUrl) {
      try {
        const res = await fetch(hookUrl, { method: 'POST', signal: AbortSignal.timeout(10_000) });
        if (!res.ok) {
          return {
            status: 'FAIL',
            deployUrl: null,
            missingAuth: [],
            detail: `Vercel Deploy Hook returned HTTP ${res.status}. ${syncRes.message}`,
            remediation: 'Verify VERCEL_DEPLOY_HOOK_URL in your Vercel Project Settings -> Git -> Deploy Hooks.',
          };
        }
        return {
          status: 'PASS',
          deployUrl: validateSafeExternalHttpsUrl(process.env.APP_URL),
          missingAuth: missing,
          detail: `Triggered Vercel production deployment hook (HTTP ${res.status}). ${syncRes.message}`,
        };
      } catch (err) {
        return {
          status: 'FAIL',
          deployUrl: null,
          missingAuth: [],
          detail: `Vercel deploy hook request failed: ${scrubSecretsFromLog(err instanceof Error ? err.message : 'Network error')}`,
        };
      }
    }

    return {
      status: 'ACTION_REQUIRED',
      deployUrl: null,
      missingAuth: missing,
      detail: `Vercel config (vercel.json) & production dist/ build succeeded, but external Vercel deploy authorization is not configured.`,
      remediation: 'Add VERCEL_DEPLOY_HOOK_URL (and optionally VERCEL_TOKEN + VERCEL_PROJECT_ID for env sync) to server secrets, or push via Vercel Git integration.',
    };
  }

  if (target === 'Render') {
    const hookUrl = validateSafeExternalHttpsUrl(process.env.RENDER_DEPLOY_HOOK_URL);
    const apiKey = process.env.RENDER_API_KEY?.trim();
    const serviceId = process.env.RENDER_SERVICE_ID?.trim();
    if (hookUrl) {
      try {
        const res = await fetch(hookUrl, { method: 'POST', signal: AbortSignal.timeout(10_000) });
        if (!res.ok) {
          return {
            status: 'FAIL',
            deployUrl: null,
            missingAuth: [],
            detail: `Render Deploy Hook returned HTTP ${res.status}.`,
            remediation: 'Verify RENDER_DEPLOY_HOOK_URL in Render Service -> Settings.',
          };
        }
        return {
          status: 'PASS',
          deployUrl: validateSafeExternalHttpsUrl(process.env.APP_URL),
          missingAuth: [],
          detail: `Triggered Render production deployment hook (HTTP ${res.status}).`,
        };
      } catch (err) {
        return {
          status: 'FAIL',
          deployUrl: null,
          missingAuth: [],
          detail: `Render deploy hook failed: ${scrubSecretsFromLog(err instanceof Error ? err.message : 'Network error')}`,
        };
      }
    }
    if (apiKey && serviceId) {
      try {
        const res = await fetch(`https://api.render.com/v1/services/${encodeURIComponent(serviceId)}/deploys`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ clearCache: 'do_not_clear' }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          return {
            status: 'FAIL',
            deployUrl: null,
            missingAuth: [],
            detail: `Render API deploy trigger returned HTTP ${res.status}.`,
          };
        }
        return {
          status: 'PASS',
          deployUrl: validateSafeExternalHttpsUrl(process.env.APP_URL),
          missingAuth: [],
          detail: `Triggered Render deployment for service ${serviceId} via Render API.`,
        };
      } catch (err) {
        return {
          status: 'FAIL',
          deployUrl: null,
          missingAuth: [],
          detail: `Render API error: ${scrubSecretsFromLog(err instanceof Error ? err.message : 'Network error')}`,
        };
      }
    }
    return {
      status: 'ACTION_REQUIRED',
      deployUrl: null,
      missingAuth: ['RENDER_DEPLOY_HOOK_URL (or RENDER_API_KEY + RENDER_SERVICE_ID)'],
      detail: 'Render blueprint (render.yaml) & build verified, waiting on external Render authorization.',
      remediation: 'Add RENDER_DEPLOY_HOOK_URL (or RENDER_API_KEY + RENDER_SERVICE_ID) in server secrets to trigger Render builds directly.',
    };
  }

  if (target === 'Railway' || target === 'Nixpacks') {
    const rwToken = process.env.RAILWAY_TOKEN?.trim();
    const rwService = process.env.RAILWAY_SERVICE_ID?.trim();
    const rwEnv = process.env.RAILWAY_ENVIRONMENT_ID?.trim();
    if (rwToken && rwService && rwEnv) {
      try {
        const res = await fetch('https://backboard.railway.app/graphql/v2', {
          method: 'POST',
          headers: { Authorization: `Bearer ${rwToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: 'mutation($environmentId: String!, $serviceId: String!) { serviceInstanceRedeploy(environmentId: $environmentId, serviceId: $serviceId) }',
            variables: { environmentId: rwEnv, serviceId: rwService },
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const bodyText = await res.text();
        if (!res.ok || bodyText.includes('"errors"')) {
          return {
            status: 'FAIL',
            deployUrl: null,
            missingAuth: [],
            detail: `Railway GraphQL redeploy failed (HTTP ${res.status}): ${scrubSecretsFromLog(bodyText)}`,
          };
        }
        return {
          status: 'PASS',
          deployUrl: validateSafeExternalHttpsUrl(process.env.APP_URL),
          missingAuth: [],
          detail: `Triggered Railway deployment for service ${rwService} (${rwEnv}).`,
        };
      } catch (err) {
        return {
          status: 'FAIL',
          deployUrl: null,
          missingAuth: [],
          detail: `Railway API error: ${scrubSecretsFromLog(err instanceof Error ? err.message : 'Network error')}`,
        };
      }
    }
    return {
      status: 'ACTION_REQUIRED',
      deployUrl: null,
      missingAuth: ['RAILWAY_TOKEN', 'RAILWAY_SERVICE_ID', 'RAILWAY_ENVIRONMENT_ID'],
      detail: `${target} configs (nixpacks.toml + railway.toml) and build verified; Railway API trigger credentials not configured.`,
      remediation: 'Add RAILWAY_TOKEN, RAILWAY_SERVICE_ID, and RAILWAY_ENVIRONMENT_ID in server secrets, or push to your connected GitHub branch for automatic Railway Nixpacks deployment.',
    };
  }

  return {
    status: 'PASS',
    deployUrl: validateSafeExternalHttpsUrl(process.env.APP_URL),
    missingAuth: [],
    detail: `${target} runtime configs and production bundle verified on active server.`,
  };
}

export async function runOneClickDeploy(options?: {
  targetPlatform?: DeployDestination;
  autoRepair?: boolean;
  dryRun?: boolean;
  actor?: string;
}): Promise<OneClickDeployReport> {
  if (activeOneClickDeployPromise) return activeOneClickDeployPromise;

  activeOneClickDeployPromise = (async () => {
    const startedAt = new Date().toISOString();
    const runId = `deploy_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const autoRepair = options?.autoRepair !== false;
    const dryRun = options?.dryRun === true;
    const actor = options?.actor || 'admin';
    const targetPlatform: Exclude<DeployDestination, 'AUTO'> | 'Current Server' =
      !options?.targetPlatform || options.targetPlatform === 'AUTO'
        ? resolveAutoDestination()
        : options.targetPlatform;

    const stages: OneClickStageItem[] = [];
    let repairsApplied: string[] = [];

    // Stage 1: Zero-Data-Loss Pre-Deploy Snapshot
    const tSnap = Date.now();
    const snap = createDeploymentSnapshot(actor, `One-Click pre-deploy backup (${targetPlatform})`);
    stages.push({
      id: 'snapshot',
      label: 'Pre-Deploy Backup Snapshot',
      status: 'PASS',
      durationMs: Math.max(1, Date.now() - tSnap),
      detail: `Saved non-secret snapshot ${snap.id}; user accounts, balances, orders, and positions untouched.`,
    });

    // Stage 2: Merge Conflict Scan & Safe Config Auto-Repair
    const tRepair = Date.now();
    const conflictHits = scanForMergeConflictMarkers();
    if (conflictHits.length === 0 && autoRepair) {
      repairsApplied = repairSafeBuildAndHostingConfigs(targetPlatform);
      if (repairsApplied.length > 0 && fs.existsSync(path.join(process.cwd(), 'bun.lock'))) {
        try {
          await execFileAsync('bun', ['install', '--frozen-lockfile'], { cwd: process.cwd(), timeout: 60_000 });
        } catch {
          // build check below will surface install issues cleanly
        }
      }
    }
    stages.push({
      id: 'conflict_repair',
      label: 'Conflict Guard & Safe Auto-Repair',
      status: conflictHits.length > 0 ? 'FAIL' : 'PASS',
      durationMs: Math.max(1, Date.now() - tRepair),
      detail:
        conflictHits.length > 0
          ? `Found unresolved merge conflict markers: ${conflictHits.map((c) => `${c.file}:${c.line}`).join(', ')}`
          : repairsApplied.length > 0
          ? `Applied ${repairsApplied.length} safe repair(s): ${repairsApplied.join('; ')}`
          : 'Zero merge conflicts; package.json, bun.lock, and hosting configs verified.',
      remediation:
        conflictHits.length > 0
          ? 'Resolve the flagged merge conflict markers before deploying.'
          : undefined,
    });

    const ghInspection = await inspectGitHubMergeState(conflictHits);
    if (conflictHits.length > 0) {
      const report: OneClickDeployReport = {
        runId,
        startedAt,
        finishedAt: new Date().toISOString(),
        targetPlatform,
        overallStatus: 'FAILED_CONFLICT',
        snapshotId: snap.id,
        repairsApplied,
        stages,
        githubInspection: ghInspection,
        deploymentUrl: null,
        missingExternalAuth: [],
        regionalNotices: [],
        summaryMessage: `Deployment stopped: unresolved conflict markers in ${conflictHits[0].file}:${conflictHits[0].line}.`,
      };
      lastOneClickDeploy = report;
      return report;
    }

    // Stage 3: Universal Build, TypeScript, Lint & Artifact Verification (with max 1 auto-repair retry)
    const tBuild = Date.now();
    let buildDiag = await runBuildPipelineDiagnostics();
    if (buildDiag.buildStatus === 'FAIL' && autoRepair && repairsApplied.length === 0) {
      const retryRepairs = repairSafeBuildAndHostingConfigs(targetPlatform);
      if (retryRepairs.length > 0) {
        repairsApplied.push(...retryRepairs);
        buildDiag = await runBuildPipelineDiagnostics();
      }
    }
    stages.push({
      id: 'universal_build',
      label: 'TypeScript, Lint, Production Build & Artifacts',
      status: buildDiag.buildStatus === 'FAIL' ? 'FAIL' : buildDiag.buildStatus === 'WARN' ? 'WARN' : 'PASS',
      durationMs: Math.max(1, Date.now() - tBuild),
      detail:
        buildDiag.buildStatus === 'PASS'
          ? `${buildDiag.packageManager} · Node ${buildDiag.nodeVersion} · dist/index.html & dist/admin.html verified.`
          : `${buildDiag.failedBuildStage || 'Build issue'}: ${buildDiag.actualErrorMessage || 'Failed'}`,
      remediation: buildDiag.suggestedFix || undefined,
    });

    if (buildDiag.buildStatus === 'FAIL') {
      const report: OneClickDeployReport = {
        runId,
        startedAt,
        finishedAt: new Date().toISOString(),
        targetPlatform,
        overallStatus: 'FAILED_BUILD',
        snapshotId: snap.id,
        repairsApplied,
        stages,
        githubInspection: ghInspection,
        deploymentUrl: null,
        missingExternalAuth: [],
        regionalNotices: [],
        summaryMessage: `Deployment stopped at ${buildDiag.failedBuildStage || 'build'}: ${buildDiag.actualErrorMessage || 'Build error.'}`,
      };
      lastOneClickDeploy = report;
      return report;
    }

    // Stage 4: GitHub Parity Check
    stages.push({
      id: 'github_parity',
      label: 'GitHub Repository Parity',
      status:
        ghInspection.status === 'MATCH' || ghInspection.status === 'DIFF_SAFE_MERGE'
          ? 'PASS'
          : ghInspection.status === 'AUTH_REQUIRED'
          ? 'ACTION_REQUIRED'
          : 'WARN',
      durationMs: 1,
      detail: ghInspection.message,
      remediation:
        ghInspection.status === 'AUTH_REQUIRED'
          ? 'Set GITHUB_TOKEN and GITHUB_REPO in server secrets for automated remote parity inspection, or sync via AI Studio GitHub panel.'
          : undefined,
    });

    // Stage 5: Provider & Local Server Health Verification
    const tVerify = Date.now();
    const verification = await runDeploymentVerification();
    const port = process.env.PORT || 3000;
    const [localHealth, localAdmin, localRoot] = await Promise.all([
      httpProbe(`http://127.0.0.1:${port}/api/health`, 3000),
      httpProbe(`http://127.0.0.1:${port}/admin`, 3000),
      httpProbe(`http://127.0.0.1:${port}/`, 3000),
    ]);
    const regionalNotices = verification.checks
      .filter((c) => c.httpStatus === 451)
      .map((c) => `${c.label}: HTTP 451 regional restriction on ${verification.outboundRegion || 'current IP'} (automatic failover active; not a build error)`);
    const non451Fails = verification.checks.filter((c) => c.status === 'FAIL' && c.httpStatus !== 451);
    const localEndpointsOk = localHealth.ok && localAdmin.ok && localRoot.ok;

    stages.push({
      id: 'production_verify',
      label: 'Providers, Runtime & Endpoint Verification',
      status: !localEndpointsOk || non451Fails.length > 0 ? 'FAIL' : regionalNotices.length > 0 ? 'WARN' : 'PASS',
      durationMs: Math.max(1, Date.now() - tVerify),
      detail: `HTTP / (${localRoot.status || 'err'}), /admin (${localAdmin.status || 'err'}), /api/health (${localHealth.status || 'err'}) · ${verification.summary.pass} PASS · ${verification.summary.warn} WARN · ${non451Fails.length} critical FAIL`,
      remediation: non451Fails[0]?.remediation,
    });

    if (!localEndpointsOk || non451Fails.length > 0) {
      const report: OneClickDeployReport = {
        runId,
        startedAt,
        finishedAt: new Date().toISOString(),
        targetPlatform,
        overallStatus: 'FAILED_HEALTH',
        snapshotId: snap.id,
        repairsApplied,
        stages,
        githubInspection: ghInspection,
        deploymentUrl: null,
        missingExternalAuth: [],
        regionalNotices,
        summaryMessage: `Deployment stopped: runtime/provider health check failed (${non451Fails[0]?.label || 'local server probe'}).`,
      };
      lastOneClickDeploy = report;
      return report;
    }

    // Stage 6: External Hosting Config Sync & Deploy Trigger
    const tDisp = Date.now();
    const dispatch = await dispatchHostingDeploy(targetPlatform, dryRun);
    stages.push({
      id: 'hosting_dispatch',
      label: `Hosting Sync & Deploy (${targetPlatform})`,
      status: dispatch.status,
      durationMs: Math.max(1, Date.now() - tDisp),
      detail: dispatch.detail,
      remediation: dispatch.remediation,
    });

    // Optional Post-Deploy External Live URL Verification
    let liveVerifyDetail: string | null = null;
    if (dispatch.deployUrl && dispatch.status === 'PASS' && !dryRun) {
      const extHealth = await httpProbe(`${dispatch.deployUrl.replace(/\/$/, '')}/api/health`, 6000);
      liveVerifyDetail = extHealth.ok
        ? `Live external /api/health responded HTTP ${extHealth.status} (${extHealth.latencyMs}ms)`
        : `External URL /api/health check returned ${extHealth.error || extHealth.status} (deployment may still be building on ${targetPlatform})`;
      stages.push({
        id: 'live_url_probe',
        label: 'Live External URL Verification',
        status: extHealth.ok ? 'PASS' : 'WARN',
        durationMs: extHealth.latencyMs,
        detail: liveVerifyDetail,
      });
    }

    const missingExternalAuth = [
      ...dispatch.missingAuth,
      ...(ghInspection.status === 'AUTH_REQUIRED' ? ['GITHUB_TOKEN + GITHUB_REPO (optional remote repo parity)'] : []),
    ];

    const overallStatus: OneClickDeployReport['overallStatus'] =
      dispatch.status === 'PASS'
        ? 'DEPLOYED_VERIFIED'
        : 'LOCAL_BUILD_VERIFIED_AUTH_REQUIRED';

    const report: OneClickDeployReport = {
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      targetPlatform,
      overallStatus,
      snapshotId: snap.id,
      repairsApplied,
      stages,
      githubInspection: ghInspection,
      deploymentUrl: dispatch.deployUrl,
      missingExternalAuth,
      regionalNotices,
      summaryMessage:
        overallStatus === 'DEPLOYED_VERIFIED'
          ? `${targetPlatform} deployment triggered and all local build, TypeScript, lint, and health checks passed.`
          : `Build, TypeScript, lint, and local server health checks passed; ${targetPlatform} external trigger requires host authorization (${dispatch.missingAuth.join(', ')}).`,
    };
    lastOneClickDeploy = report;
    return report;
  })().finally(() => {
    activeOneClickDeployPromise = null;
  });

  return activeOneClickDeployPromise;
}

export function getDeploymentStatusPayload() {
  const runtime = detectRuntimeEnvironment();
  const fb = readFirebaseConfigSafe();
  const envAudit = auditEnvironmentVariables();
  const binanceGeo = getBinanceGeoStatus();
  const sfu = getMeetingSfuStatus({ includeDiagnostics: true });
  const buildDiagnostics = inspectBuildAndPlatformStatus();

  return {
    runtime,
    firebase: fb,
    envAudit,
    binanceGeo,
    webrtc: sfu,
    buildDiagnostics,
    lastVerification,
    lastOneClickDeploy,
    snapshots: listDeploymentSnapshots(),
    hostingSync: {
      vercelApiAuthorized: Boolean(process.env.VERCEL_TOKEN?.trim() && process.env.VERCEL_PROJECT_ID?.trim()),
      vercelDeployHookAuthorized: Boolean(process.env.VERCEL_DEPLOY_HOOK_URL?.trim()),
      renderAuthorized: Boolean(
        process.env.RENDER_DEPLOY_HOOK_URL?.trim() ||
          (process.env.RENDER_API_KEY?.trim() && process.env.RENDER_SERVICE_ID?.trim())
      ),
      railwayAuthorized: Boolean(
        process.env.RAILWAY_TOKEN?.trim() &&
          process.env.RAILWAY_SERVICE_ID?.trim() &&
          process.env.RAILWAY_ENVIRONMENT_ID?.trim()
      ),
      githubApiAuthorized: Boolean(process.env.GITHUB_TOKEN?.trim() && process.env.GITHUB_REPO?.trim()),
      canPushExternalSecrets: false,
      limitation:
        'External production secrets must be managed inside your hosting provider secrets manager (or via an authorized API token). Secrets are never exported, logged, or overwritten.',
    },
    timestamp: new Date().toISOString(),
  };
}
