import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { addAuditLog } from './store.ts';
import { sanitizeAiSecretText } from './aiProviders.ts';

const PROJECT_ROOT = path.resolve(process.cwd());
const MAX_OUTPUT_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = Math.min(300_000, Math.max(5_000, Number(process.env.POWERSHELL_TIMEOUT_MS || 120_000)));
const MAX_SESSIONS_PER_ADMIN = 6;

export type TerminalProfile = 'powershell' | 'server-checks';

export interface AllowedTerminalSpec {
  id: string;
  command: string;
  description: string;
  file: string;
  args: string[];
  winFile?: string;
  profiles: TerminalProfile[];
  requiresGit?: boolean;
  mutating?: boolean;
}

export const ALLOWED_TERMINAL_COMMANDS: AllowedTerminalSpec[] = [
  {
    id: 'typecheck',
    command: 'npx tsc --noEmit',
    description: 'Run TypeScript type check without emitting files',
    file: path.join(PROJECT_ROOT, 'node_modules', '.bin', 'tsc'),
    winFile: 'npx.cmd',
    args: ['--noEmit'],
    profiles: ['powershell', 'server-checks'],
  },
  {
    id: 'lint',
    command: 'npm run lint',
    description: 'Run project lint script',
    file: 'npm',
    winFile: 'npm.cmd',
    args: ['run', 'lint'],
    profiles: ['powershell', 'server-checks'],
  },
  {
    id: 'build',
    command: 'npm run build',
    description: 'Run production build check',
    file: 'npm',
    winFile: 'npm.cmd',
    args: ['run', 'build'],
    profiles: ['powershell', 'server-checks'],
  },
  {
    id: 'test',
    command: 'npm test',
    description: 'Run test suite if configured in package.json',
    file: 'npm',
    winFile: 'npm.cmd',
    args: ['test'],
    profiles: ['powershell', 'server-checks'],
  },
  {
    id: 'install',
    command: 'npm install',
    description: 'Install packages from package.json (Windows companion only)',
    file: 'npm',
    winFile: 'npm.cmd',
    args: ['install'],
    profiles: ['powershell'],
    mutating: true,
  },
  {
    id: 'dev',
    command: 'npm run dev',
    description: 'Start local dev server (Windows companion only; auto-stops on timeout or Stop)',
    file: 'npm',
    winFile: 'npm.cmd',
    args: ['run', 'dev'],
    profiles: ['powershell'],
    mutating: true,
  },
  {
    id: 'git_status',
    command: 'git status',
    description: 'Show working tree status',
    file: 'git',
    winFile: 'git.exe',
    args: ['status', '--short', '--branch'],
    profiles: ['powershell', 'server-checks'],
    requiresGit: true,
  },
  {
    id: 'git_branch',
    command: 'git branch',
    description: 'List branches',
    file: 'git',
    winFile: 'git.exe',
    args: ['branch', '-vv'],
    profiles: ['powershell', 'server-checks'],
    requiresGit: true,
  },
  {
    id: 'git_log',
    command: 'git log',
    description: 'Show recent 20 commits',
    file: 'git',
    winFile: 'git.exe',
    args: ['log', '-n', '20', '--oneline', '--decorate'],
    profiles: ['powershell', 'server-checks'],
    requiresGit: true,
  },
];

export interface TerminalEntry {
  id: string;
  command: string;
  profile: TerminalProfile;
  cwd: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'STOPPED' | 'TIMEOUT';
  stdout: string;
  stderr: string;
  exitCode: number | null;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  backend: 'windows-companion' | 'windows-local' | 'server-checks';
}

export interface TerminalSession {
  id: string;
  name: string;
  profile: TerminalProfile;
  owner: string;
  cwd: string;
  createdAt: string;
  runningEntryId: string | null;
  entries: TerminalEntry[];
  remoteSessionId?: string;
}

interface ActiveRun {
  entry: TerminalEntry;
  proc?: ChildProcess;
  abortController: AbortController;
  timer: ReturnType<typeof setTimeout>;
}

const sessions = new Map<string, TerminalSession>();
const activeRuns = new Map<string, ActiveRun>();

export interface PowerShellBackendStatus {
  connected: boolean;
  mode: 'windows-companion' | 'windows-local' | 'disconnected';
  statusLabel: string;
  hostPlatform: string;
  projectRootName: string;
  localGitPresent: boolean;
  agentUrlConfigured: boolean;
  agentTokenConfigured: boolean;
  agentHealthy: boolean;
  agentError?: string;
  agentVersion?: string;
  agentShell?: string;
  agentCwd?: string;
  timeoutMs: number;
  allowedCommands: Array<{ id: string; command: string; description: string; profiles: TerminalProfile[]; mutating?: boolean }>;
  requiredEnvVars: string[];
  setupHint: string;
}

function getAgentConfig(): { url: string | null; token: string | null; localWinEnabled: boolean } {
  const rawUrl = (process.env.POWERSHELL_AGENT_URL || '').trim().replace(/\/+$/, '');
  const rawToken = (process.env.POWERSHELL_AGENT_TOKEN || '').trim();
  const localWinEnabled = process.platform === 'win32' && process.env.POWERSHELL_LOCAL_ENABLED === 'true';

  let validUrl: string | null = null;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        validUrl = parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      validUrl = null;
    }
  }
  return {
    url: validUrl,
    token: rawToken.length >= 16 ? rawToken : null,
    localWinEnabled,
  };
}

function normalizeCommandInput(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function resolveAllowedCommand(input: string, profile: TerminalProfile): AllowedTerminalSpec | null {
  const norm = normalizeCommandInput(input);
  const lower = norm.toLowerCase();
  for (const spec of ALLOWED_TERMINAL_COMMANDS) {
    if (!spec.profiles.includes(profile)) continue;
    if (lower === spec.id.toLowerCase() || lower === spec.command.toLowerCase()) {
      return spec;
    }
  }
  // Common exact aliases for git log
  if (lower.startsWith('git log ') && /^git log (-n \d{1,3}|--oneline|--decorate|\s)+$/.test(lower)) {
    const base = ALLOWED_TERMINAL_COMMANDS.find((c) => c.id === 'git_log');
    if (base && base.profiles.includes(profile)) return base;
  }
  return null;
}

function appendBounded(current: string, chunk: string): string {
  const next = current + sanitizeAiSecretText(chunk);
  if (next.length > MAX_OUTPUT_BYTES) {
    return `${next.slice(0, MAX_OUTPUT_BYTES)}\n[...output truncated at 512 KB...]`;
  }
  return next;
}

export async function getPowerShellBackendStatus(): Promise<PowerShellBackendStatus> {
  const cfg = getAgentConfig();
  const localGitPresent = fs.existsSync(path.join(PROJECT_ROOT, '.git'));
  const allowedSummary = ALLOWED_TERMINAL_COMMANDS.map((c) => ({
    id: c.id,
    command: c.command,
    description: c.description,
    profiles: c.profiles,
    mutating: c.mutating,
  }));

  if (cfg.url && cfg.token) {
    try {
      const resp = await fetch(`${cfg.url}/health`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4_500),
      });
      if (!resp.ok) {
        return {
          connected: false,
          mode: 'disconnected',
          statusLabel: 'POWERSHELL BACKEND NOT CONNECTED',
          hostPlatform: process.platform,
          projectRootName: path.basename(PROJECT_ROOT),
          localGitPresent,
          agentUrlConfigured: true,
          agentTokenConfigured: true,
          agentHealthy: false,
          agentError: `Companion agent returned HTTP ${resp.status}. Verify token and agent status.`,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          allowedCommands: allowedSummary,
          requiredEnvVars: ['POWERSHELL_AGENT_URL', 'POWERSHELL_AGENT_TOKEN'],
          setupHint: 'Start desktop/powershell-agent/ah-powershell-agent.mjs on Windows and verify POWERSHELL_AGENT_URL/TOKEN.',
        };
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        version?: string;
        shell?: string;
        cwd?: string;
        platform?: string;
      };
      if (data.ok) {
        return {
          connected: true,
          mode: 'windows-companion',
          statusLabel: 'WINDOWS POWERSHELL CONNECTED',
          hostPlatform: data.platform || 'win32',
          projectRootName: path.basename(PROJECT_ROOT),
          localGitPresent,
          agentUrlConfigured: true,
          agentTokenConfigured: true,
          agentHealthy: true,
          agentVersion: data.version || '1.0.0',
          agentShell: data.shell || 'Windows PowerShell',
          agentCwd: data.cwd,
          timeoutMs: DEFAULT_TIMEOUT_MS,
          allowedCommands: allowedSummary,
          requiredEnvVars: ['POWERSHELL_AGENT_URL', 'POWERSHELL_AGENT_TOKEN'],
          setupHint: 'Connected to authorized Windows PowerShell companion agent.',
        };
      }
      return {
        connected: false,
        mode: 'disconnected',
        statusLabel: 'POWERSHELL BACKEND NOT CONNECTED',
        hostPlatform: process.platform,
        projectRootName: path.basename(PROJECT_ROOT),
        localGitPresent,
        agentUrlConfigured: true,
        agentTokenConfigured: true,
        agentHealthy: false,
        agentError: 'Companion agent did not report healthy status.',
        timeoutMs: DEFAULT_TIMEOUT_MS,
        allowedCommands: allowedSummary,
        requiredEnvVars: ['POWERSHELL_AGENT_URL', 'POWERSHELL_AGENT_TOKEN'],
        setupHint: 'Check desktop/powershell-agent/ah-powershell-agent.mjs logs on your Windows PC.',
      };
    } catch (err) {
      return {
        connected: false,
        mode: 'disconnected',
        statusLabel: 'POWERSHELL BACKEND NOT CONNECTED',
        hostPlatform: process.platform,
        projectRootName: path.basename(PROJECT_ROOT),
        localGitPresent,
        agentUrlConfigured: true,
        agentTokenConfigured: true,
        agentHealthy: false,
        agentError: sanitizeAiSecretText(err instanceof Error ? err.message : 'Unable to reach Windows PowerShell companion agent.'),
        timeoutMs: DEFAULT_TIMEOUT_MS,
        allowedCommands: allowedSummary,
        requiredEnvVars: ['POWERSHELL_AGENT_URL', 'POWERSHELL_AGENT_TOKEN'],
        setupHint: 'Ensure the Windows companion agent is running and reachable from this server.',
      };
    }
  }

  if (cfg.localWinEnabled) {
    return {
      connected: true,
      mode: 'windows-local',
      statusLabel: 'WINDOWS POWERSHELL CONNECTED (LOCAL HOST)',
      hostPlatform: process.platform,
      projectRootName: path.basename(PROJECT_ROOT),
      localGitPresent,
      agentUrlConfigured: false,
      agentTokenConfigured: false,
      agentHealthy: true,
      agentShell: 'Windows Local Allowlisted Runner',
      agentCwd: PROJECT_ROOT,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      allowedCommands: allowedSummary,
      requiredEnvVars: ['POWERSHELL_LOCAL_ENABLED'],
      setupHint: 'Running on local Windows server host with allowlisted execution enabled.',
    };
  }

  return {
    connected: false,
    mode: 'disconnected',
    statusLabel: 'POWERSHELL BACKEND NOT CONNECTED',
    hostPlatform: process.platform,
    projectRootName: path.basename(PROJECT_ROOT),
    localGitPresent,
    agentUrlConfigured: Boolean(cfg.url),
    agentTokenConfigured: Boolean(cfg.token),
    agentHealthy: false,
    agentError: !cfg.url && !cfg.token
      ? 'This preview runs in a browser/cloud Linux container without access to your Windows PC. Configure POWERSHELL_AGENT_URL and POWERSHELL_AGENT_TOKEN on the server to connect the authorized Windows companion agent.'
      : !cfg.url
        ? 'POWERSHELL_AGENT_URL is missing or invalid (must be http:// or https://).'
        : 'POWERSHELL_AGENT_TOKEN is missing or shorter than 16 characters.',
    timeoutMs: DEFAULT_TIMEOUT_MS,
    allowedCommands: allowedSummary,
    requiredEnvVars: ['POWERSHELL_AGENT_URL', 'POWERSHELL_AGENT_TOKEN'],
    setupHint: 'Install and start desktop/powershell-agent/ah-powershell-agent.mjs on Windows, then set server-side POWERSHELL_AGENT_URL and POWERSHELL_AGENT_TOKEN.',
  };
}

export function listTerminalSessions(owner: string): TerminalSession[] {
  return Array.from(sessions.values()).filter((s) => s.owner === owner);
}

export function createTerminalSession(owner: string, profile: TerminalProfile, name?: string): TerminalSession {
  const existing = listTerminalSessions(owner);
  if (existing.length >= MAX_SESSIONS_PER_ADMIN) {
    throw new Error(`Maximum of ${MAX_SESSIONS_PER_ADMIN} concurrent terminal sessions reached. Close an old session first.`);
  }
  const id = `term-${crypto.randomBytes(6).toString('hex')}`;
  const cleanName = (name || (profile === 'powershell' ? `PowerShell ${existing.length + 1}` : `Server Checks ${existing.length + 1}`)).slice(0, 48);
  const session: TerminalSession = {
    id,
    name: cleanName,
    profile,
    owner,
    cwd: profile === 'powershell' ? 'Windows Companion Root' : PROJECT_ROOT,
    createdAt: new Date().toISOString(),
    runningEntryId: null,
    entries: [],
  };
  sessions.set(id, session);
  return session;
}

export function getTerminalSession(sessionId: string, owner: string): TerminalSession {
  const session = sessions.get(sessionId);
  if (!session || session.owner !== owner) {
    throw new Error('Terminal session not found.');
  }
  return session;
}

export function clearTerminalSession(sessionId: string, owner: string): TerminalSession {
  const session = getTerminalSession(sessionId, owner);
  session.entries = session.entries.filter((e) => e.status === 'RUNNING');
  return session;
}

export function stopTerminalSessionRun(sessionId: string, owner: string): { ok: boolean; stopped: boolean; message: string } {
  const session = getTerminalSession(sessionId, owner);
  if (!session.runningEntryId) {
    return { ok: true, stopped: false, message: 'No command is currently running in this session.' };
  }
  const active = activeRuns.get(session.runningEntryId);
  if (!active) {
    session.runningEntryId = null;
    return { ok: true, stopped: false, message: 'Process already ended.' };
  }
  clearTimeout(active.timer);
  active.entry.status = 'STOPPED';
  active.entry.stderr = appendBounded(active.entry.stderr, '\n[Stopped by administrator]');
  active.entry.finishedAt = new Date().toISOString();
  active.entry.durationMs = Date.now() - Date.parse(active.entry.startedAt);
  active.abortController.abort();
  if (active.proc && !active.proc.killed) {
    try {
      active.proc.kill('SIGTERM');
      setTimeout(() => {
        if (active.proc && !active.proc.killed) {
          try { active.proc.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }, 1500);
    } catch {
      // ignore
    }
  }
  // If companion remote run, ask agent to stop it too
  if (session.profile === 'powershell' && session.remoteSessionId) {
    const cfg = getAgentConfig();
    if (cfg.url && cfg.token) {
      void fetch(`${cfg.url}/sessions/${encodeURIComponent(session.remoteSessionId)}/stop`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(4_000),
      }).catch(() => undefined);
    }
  }
  activeRuns.delete(session.runningEntryId);
  session.runningEntryId = null;
  addAuditLog(owner, 'IDE_TERMINAL_STOP', session.name, `Stopped command "${active.entry.command}"`);
  return { ok: true, stopped: true, message: `Stopped "${active.entry.command}".` };
}

export function deleteTerminalSession(sessionId: string, owner: string): { ok: boolean } {
  const session = sessions.get(sessionId);
  if (!session || session.owner !== owner) {
    throw new Error('Terminal session not found.');
  }
  if (session.runningEntryId) {
    stopTerminalSessionRun(sessionId, owner);
  }
  sessions.delete(sessionId);
  return { ok: true };
}

export async function runTerminalCommand(params: {
  sessionId: string;
  owner: string;
  rawCommand: string;
}): Promise<{ ok: boolean; statusCode: number; error?: string; entry?: TerminalEntry; session: TerminalSession }> {
  const session = getTerminalSession(params.sessionId, params.owner);
  if (session.runningEntryId) {
    return {
      ok: false,
      statusCode: 409,
      error: 'A command is already running in this session. Stop it or open a New Terminal session.',
      session,
    };
  }

  const rawTrimmed = (params.rawCommand || '').trim();
  if (!rawTrimmed) {
    return { ok: false, statusCode: 400, error: 'Enter a command to execute.', session };
  }

  // Strictly match against allowlist; never pass raw user string to a shell!
  const spec = resolveAllowedCommand(rawTrimmed, session.profile);
  if (!spec) {
    const allowedList = ALLOWED_TERMINAL_COMMANDS.filter((c) => c.profiles.includes(session.profile))
      .map((c) => c.command)
      .join(', ');
    return {
      ok: false,
      statusCode: 403,
      error: `Command not in allowlist for profile "${session.profile}". Allowed: ${allowedList}. Arbitrary shell execution is disabled by security policy.`,
      session,
    };
  }

  // If PowerShell profile, require real connected Windows companion or opted-in Windows host
  if (session.profile === 'powershell') {
    const cfg = getAgentConfig();
    if (cfg.url && cfg.token) {
      return await runViaWindowsCompanion(session, spec, cfg.url, cfg.token);
    }
    if (!cfg.localWinEnabled) {
      return {
        ok: false,
        statusCode: 503,
        error: 'POWERSHELL BACKEND NOT CONNECTED. Browser preview cannot access your Windows PowerShell directly. Configure POWERSHELL_AGENT_URL and POWERSHELL_AGENT_TOKEN on the server after starting desktop/powershell-agent/ah-powershell-agent.mjs.',
        session,
      };
    }
    return await runLocallyAllowlisted(session, spec, 'windows-local');
  }

  // Server Checks profile: runs real allowlisted checks in the current server workspace
  if (spec.requiresGit && !fs.existsSync(path.join(PROJECT_ROOT, '.git'))) {
    const entry: TerminalEntry = {
      id: `cmd-${crypto.randomBytes(5).toString('hex')}`,
      command: spec.command,
      profile: session.profile,
      cwd: PROJECT_ROOT,
      status: 'FAILED',
      stdout: '',
      stderr: 'No local .git directory exists inside this cloud container workspace. Use GitHub Source Control (GITHUB_TOKEN + GITHUB_REPO) or connect your Windows PowerShell companion agent to run git commands on your PC.',
      exitCode: 128,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 1,
      backend: 'server-checks',
    };
    session.entries.push(entry);
    return { ok: false, statusCode: 200, entry, session };
  }

  return await runLocallyAllowlisted(session, spec, 'server-checks');
}

async function runViaWindowsCompanion(
  session: TerminalSession,
  spec: AllowedTerminalSpec,
  agentUrl: string,
  agentToken: string
): Promise<{ ok: boolean; statusCode: number; error?: string; entry?: TerminalEntry; session: TerminalSession }> {
  const startedMs = Date.now();
  const entry: TerminalEntry = {
    id: `cmd-${crypto.randomBytes(5).toString('hex')}`,
    command: spec.command,
    profile: session.profile,
    cwd: session.cwd,
    status: 'RUNNING',
    stdout: '',
    stderr: '',
    exitCode: null,
    startedAt: new Date(startedMs).toISOString(),
    backend: 'windows-companion',
  };
  session.entries.push(entry);
  session.runningEntryId = entry.id;

  const abortController = new AbortController();
  const timer = setTimeout(() => {
    abortController.abort();
  }, DEFAULT_TIMEOUT_MS);
  activeRuns.set(entry.id, { entry, abortController, timer });

  try {
    const resp = await fetch(`${agentUrl}/run`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${agentToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sessionId: session.remoteSessionId || session.id,
        commandId: spec.id,
        command: spec.command,
        timeoutMs: DEFAULT_TIMEOUT_MS,
      }),
      signal: abortController.signal,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      sessionId?: string;
      cwd?: string;
      stdout?: string;
      stderr?: string;
      exitCode?: number;
      durationMs?: number;
      status?: 'COMPLETED' | 'FAILED' | 'STOPPED' | 'TIMEOUT';
    };
    if (data.sessionId) session.remoteSessionId = data.sessionId;
    if (data.cwd) session.cwd = data.cwd;

    if (!resp.ok) {
      entry.status = 'FAILED';
      entry.stderr = appendBounded(entry.stderr, data.error || `Windows companion agent returned HTTP ${resp.status}.`);
      entry.exitCode = typeof data.exitCode === 'number' ? data.exitCode : resp.status;
    } else {
      entry.stdout = appendBounded('', data.stdout || '');
      entry.stderr = appendBounded('', data.stderr || '');
      entry.exitCode = typeof data.exitCode === 'number' ? data.exitCode : 0;
      entry.status = data.status || (entry.exitCode === 0 ? 'COMPLETED' : 'FAILED');
    }
    entry.finishedAt = new Date().toISOString();
    entry.durationMs = data.durationMs ?? Date.now() - startedMs;
    addAuditLog(session.owner, 'IDE_POWERSHELL_RUN', spec.command, `exit=${entry.exitCode} via windows-companion`);
    return { ok: entry.exitCode === 0, statusCode: 200, entry, session };
  } catch (err) {
    if (entry.status !== 'STOPPED') {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      entry.status = isAbort ? 'TIMEOUT' : 'FAILED';
      entry.stderr = appendBounded(
        entry.stderr,
        isAbort
          ? `Execution timed out after ${DEFAULT_TIMEOUT_MS}ms.`
          : `POWERSHELL BACKEND NOT CONNECTED: ${err instanceof Error ? err.message : String(err)}`
      );
      entry.exitCode = isAbort ? 124 : 1;
      entry.finishedAt = new Date().toISOString();
      entry.durationMs = Date.now() - startedMs;
    }
    return {
      ok: false,
      statusCode: entry.status === 'TIMEOUT' ? 504 : 503,
      error: entry.stderr,
      entry,
      session,
    };
  } finally {
    clearTimeout(timer);
    activeRuns.delete(entry.id);
    if (session.runningEntryId === entry.id) session.runningEntryId = null;
  }
}

async function runLocallyAllowlisted(
  session: TerminalSession,
  spec: AllowedTerminalSpec,
  backend: 'windows-local' | 'server-checks'
): Promise<{ ok: boolean; statusCode: number; error?: string; entry?: TerminalEntry; session: TerminalSession }> {
  const startedMs = Date.now();
  const isWin = process.platform === 'win32';
  let file = isWin && spec.winFile ? spec.winFile : spec.file;
  let args = spec.args;
  if (spec.id === 'typecheck' && !fs.existsSync(spec.file)) {
    file = isWin ? 'npx.cmd' : 'npx';
    args = ['tsc', '--noEmit'];
  }

  const entry: TerminalEntry = {
    id: `cmd-${crypto.randomBytes(5).toString('hex')}`,
    command: spec.command,
    profile: session.profile,
    cwd: PROJECT_ROOT,
    status: 'RUNNING',
    stdout: '',
    stderr: '',
    exitCode: null,
    startedAt: new Date(startedMs).toISOString(),
    backend,
  };
  session.entries.push(entry);
  session.runningEntryId = entry.id;

  const abortController = new AbortController();
  let timedOut = false;

  const proc = spawn(file, args, {
    cwd: PROJECT_ROOT,
    shell: false,
    windowsHide: true,
    env: {
      ...process.env,
      CI: 'true',
      FORCE_COLOR: '0',
      NO_COLOR: '1',
    },
  });

  const timer = setTimeout(() => {
    timedOut = true;
    try { proc.kill('SIGTERM'); } catch { /* ignore */ }
  }, DEFAULT_TIMEOUT_MS);

  activeRuns.set(entry.id, { entry, proc, abortController, timer });

  proc.stdout.on('data', (chunk: Buffer) => {
    entry.stdout = appendBounded(entry.stdout, chunk.toString('utf8'));
  });
  proc.stderr.on('data', (chunk: Buffer) => {
    entry.stderr = appendBounded(entry.stderr, chunk.toString('utf8'));
  });

  await new Promise<void>((resolve) => {
    proc.on('error', (err) => {
      entry.stderr = appendBounded(entry.stderr, err.message);
      entry.exitCode = 1;
      if (entry.status === 'RUNNING') entry.status = 'FAILED';
      resolve();
    });
    proc.on('close', (code) => {
      entry.exitCode = typeof code === 'number' ? code : 1;
      if (entry.status === 'RUNNING') {
        entry.status = timedOut ? 'TIMEOUT' : entry.exitCode === 0 ? 'COMPLETED' : 'FAILED';
        if (timedOut) {
          entry.stderr = appendBounded(entry.stderr, `\n[Timed out after ${DEFAULT_TIMEOUT_MS}ms]`);
        }
      }
      resolve();
    });
  });

  clearTimeout(timer);
  activeRuns.delete(entry.id);
  if (session.runningEntryId === entry.id) session.runningEntryId = null;
  entry.finishedAt = new Date().toISOString();
  entry.durationMs = Date.now() - startedMs;

  addAuditLog(session.owner, 'IDE_TERMINAL_RUN', spec.command, `${backend} exit=${entry.exitCode} (${entry.durationMs}ms)`);
  return { ok: entry.exitCode === 0, statusCode: 200, entry, session };
}

export async function getLocalGitSummary(): Promise<{
  hasLocalGit: boolean;
  branch?: string;
  statusLines: string[];
  recentCommits: string[];
  note?: string;
}> {
  const hasLocalGit = fs.existsSync(path.join(PROJECT_ROOT, '.git'));
  if (!hasLocalGit) {
    return {
      hasLocalGit: false,
      statusLines: [],
      recentCommits: [],
      note: 'No local .git directory in this cloud workspace. Connect GitHub (GITHUB_TOKEN + GITHUB_REPO) or the Windows PowerShell companion agent to inspect live git history.',
    };
  }
  const runGit = (args: string[]) =>
    new Promise<string>((resolve) => {
      let out = '';
      const p = spawn('git', args, { cwd: PROJECT_ROOT, shell: false, windowsHide: true });
      p.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
      p.on('close', () => resolve(out.trim()));
      p.on('error', () => resolve(''));
    });

  const [branch, statusRaw, logRaw] = await Promise.all([
    runGit(['branch', '--show-current']),
    runGit(['status', '--short']),
    runGit(['log', '-n', '15', '--oneline', '--decorate']),
  ]);

  return {
    hasLocalGit: true,
    branch: branch || undefined,
    statusLines: statusRaw ? statusRaw.split(/\r?\n/).filter(Boolean) : [],
    recentCommits: logRaw ? logRaw.split(/\r?\n/).filter(Boolean) : [],
  };
}
