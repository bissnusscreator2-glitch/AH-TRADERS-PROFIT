/**
 * AH TRADING — Authorized Windows PowerShell Companion Agent
 *
 * Runs locally on the administrator's Windows PC (Node.js 18+).
 * NEVER exposes an unrestricted shell endpoint.
 * Requires explicit administrator token authorization (min 32 chars)
 * and executes strictly allowlisted commands confined to AH_PS_PROJECT_ROOT.
 *
 * Usage (PowerShell on Windows):
 *   $env:AH_PS_AGENT_TOKEN = "<strong-random-token-32+-chars>"
 *   $env:AH_PS_PROJECT_ROOT = "C:\path\to\ah-trading"
 *   node desktop/powershell-agent/ah-powershell-agent.mjs
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOST = process.env.AH_PS_AGENT_HOST || '127.0.0.1';
const PORT = Number(process.env.AH_PS_AGENT_PORT || 4789);
const TOKEN = (process.env.AH_PS_AGENT_TOKEN || '').trim();
const PROJECT_ROOT = path.resolve(process.env.AH_PS_PROJECT_ROOT || process.cwd());
const DEFAULT_TIMEOUT_MS = Math.min(300_000, Math.max(5_000, Number(process.env.AH_PS_TIMEOUT_MS || 120_000)));
const MAX_OUTPUT_BYTES = 512 * 1024;
const VERSION = '1.0.0';

if (TOKEN.length < 32) {
  console.error('[AH PowerShell Agent] REFUSED TO START: AH_PS_AGENT_TOKEN must be set to at least 32 characters.');
  process.exit(1);
}
if (!fs.existsSync(PROJECT_ROOT) || !fs.statSync(PROJECT_ROOT).isDirectory()) {
  console.error(`[AH PowerShell Agent] REFUSED TO START: AH_PS_PROJECT_ROOT does not exist or is not a directory: ${PROJECT_ROOT}`);
  process.exit(1);
}

const isWin = process.platform === 'win32';

const ALLOWLIST = new Map([
  ['install', { file: isWin ? 'npm.cmd' : 'npm', args: ['install'] }],
  ['dev', { file: isWin ? 'npm.cmd' : 'npm', args: ['run', 'dev'] }],
  ['build', { file: isWin ? 'npm.cmd' : 'npm', args: ['run', 'build'] }],
  ['lint', { file: isWin ? 'npm.cmd' : 'npm', args: ['run', 'lint'] }],
  ['test', { file: isWin ? 'npm.cmd' : 'npm', args: ['test'] }],
  ['typecheck', { file: isWin ? 'npx.cmd' : 'npx', args: ['tsc', '--noEmit'] }],
  ['git_status', { file: isWin ? 'git.exe' : 'git', args: ['status', '--short', '--branch'] }],
  ['git_branch', { file: isWin ? 'git.exe' : 'git', args: ['branch', '-vv'] }],
  ['git_log', { file: isWin ? 'git.exe' : 'git', args: ['log', '-n', '20', '--oneline', '--decorate'] }],
]);

const activeSessions = new Map();

function verifyBearer(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const presented = Buffer.from(authHeader.slice(7).trim(), 'utf8');
  const expected = Buffer.from(TOKEN, 'utf8');
  if (presented.length !== expected.length) return false;
  return crypto.timingSafeEqual(presented, expected);
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > 64 * 1024) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function appendBounded(cur, chunk) {
  const next = cur + chunk;
  return next.length > MAX_OUTPUT_BYTES
    ? `${next.slice(0, MAX_OUTPUT_BYTES)}\n[...output truncated at 512 KB...]`
    : next;
}

const server = http.createServer(async (req, res) => {
  // Explicitly reject browser CORS preflight / wildcards
  if (!verifyBearer(req.headers.authorization)) {
    sendJson(res, 401, { ok: false, error: 'Unauthorized. Provide valid Bearer AH_PS_AGENT_TOKEN.' });
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  const pathname = reqUrl.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      version: VERSION,
      platform: process.platform,
      shell: isWin ? 'Windows PowerShell Companion (Allowlisted)' : 'POSIX Companion (Allowlisted)',
      cwd: PROJECT_ROOT,
      allowedCommands: Array.from(ALLOWLIST.keys()),
    });
    return;
  }

  const stopMatch = pathname.match(/^\/sessions\/([a-zA-Z0-9_-]{1,64})\/stop$/);
  if (req.method === 'POST' && stopMatch) {
    const sid = stopMatch[1];
    const running = activeSessions.get(sid);
    if (!running) {
      sendJson(res, 200, { ok: true, stopped: false, message: 'No active process for this session.' });
      return;
    }
    running.stopped = true;
    try {
      running.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    sendJson(res, 200, { ok: true, stopped: true, message: 'Termination signal sent.' });
    return;
  }

  if (req.method === 'POST' && pathname === '/run') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Bad request' });
      return;
    }

    const commandId = String(body.commandId || '').trim();
    const sessionId = String(body.sessionId || `s-${crypto.randomBytes(4).toString('hex')}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const timeoutMs = Math.min(DEFAULT_TIMEOUT_MS, Math.max(5_000, Number(body.timeoutMs || DEFAULT_TIMEOUT_MS)));

    const spec = ALLOWLIST.get(commandId);
    if (!spec) {
      sendJson(res, 403, {
        ok: false,
        error: `Command "${commandId}" is not permitted by this companion agent's allowlist.`,
      });
      return;
    }
    if (activeSessions.has(sessionId)) {
      sendJson(res, 409, { ok: false, error: 'A command is already running in this session.' });
      return;
    }

    const startedMs = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const proc = spawn(spec.file, spec.args, {
      cwd: PROJECT_ROOT,
      shell: false,
      windowsHide: true,
    });

    const record = { proc, stopped: false };
    activeSessions.set(sessionId, record);

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => {
      stdout = appendBounded(stdout, chunk.toString('utf8'));
    });
    proc.stderr.on('data', (chunk) => {
      stderr = appendBounded(stderr, chunk.toString('utf8'));
    });

    const exitCode = await new Promise((resolve) => {
      proc.on('error', (err) => {
        stderr = appendBounded(stderr, err.message);
        resolve(1);
      });
      proc.on('close', (code) => resolve(typeof code === 'number' ? code : 1));
    });

    clearTimeout(timer);
    activeSessions.delete(sessionId);

    const status = record.stopped ? 'STOPPED' : timedOut ? 'TIMEOUT' : exitCode === 0 ? 'COMPLETED' : 'FAILED';
    if (timedOut) {
      stderr = appendBounded(stderr, `\n[Timed out after ${timeoutMs}ms]`);
    }

    sendJson(res, 200, {
      ok: exitCode === 0,
      sessionId,
      cwd: PROJECT_ROOT,
      commandId,
      status,
      exitCode,
      stdout,
      stderr,
      durationMs: Date.now() - startedMs,
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: 'Not found.' });
});

server.listen(PORT, HOST, () => {
  console.log(`[AH PowerShell Agent v${VERSION}] Listening on http://${HOST}:${PORT}`);
  console.log(`[AH PowerShell Agent] Project root: ${PROJECT_ROOT}`);
  console.log(`[AH PowerShell Agent] Allowed command IDs: ${Array.from(ALLOWLIST.keys()).join(', ')}`);
});
