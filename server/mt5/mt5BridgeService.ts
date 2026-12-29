import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EncryptedSecretBlob } from './types.ts';

const DATA_DIR = path.resolve(process.env.AH_DATA_DIR || path.resolve(process.cwd(), '.data'));
const KEY_FILE = path.join(DATA_DIR, 'mt5_vault.key');
const VAULT_SALT = 'ah-mt5-exness-vault-v1';

let cachedKey: Buffer | null = null;

function getVaultKey(): Buffer {
  if (cachedKey) return cachedKey;
  const envSecret = (process.env.MT5_VAULT_KEY || process.env.BROKER_VAULT_KEY || process.env.SESSION_SECRET || '').trim();
  if (envSecret) {
    cachedKey = crypto.scryptSync(envSecret, VAULT_SALT, 32);
    return cachedKey;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(KEY_FILE)) {
      const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
      if (hex.length >= 64) {
        cachedKey = Buffer.from(hex.slice(0, 64), 'hex');
        return cachedKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, generated.toString('hex'), { mode: 0o600 });
    cachedKey = generated;
    return cachedKey;
  } catch {
    cachedKey = crypto.randomBytes(32);
    return cachedKey;
  }
}

export function encryptMt5Secret(plaintext: string): EncryptedSecretBlob {
  const key = getVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const trimmed = plaintext.trim();
  const last4 = trimmed.slice(-4);
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: enc.toString('hex'),
    last4,
    updatedAt: new Date().toISOString(),
  };
}

export function decryptMt5Secret(blob: EncryptedSecretBlob | null | undefined): string | null {
  if (!blob || !blob.iv || !blob.tag || !blob.data) return null;
  try {
    const key = getVaultKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(blob.iv, 'hex')
    );
    decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(blob.data, 'hex')),
      decipher.final(),
    ]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

export function maskMt5Value(val: string | undefined | null): string {
  const clean = String(val || '').trim();
  if (!clean) return '';
  if (clean.length <= 4) return '••••';
  return `${clean.slice(0, 2)}••••${clean.slice(-3)}`;
}

export function validateBridgeUrl(rawUrl: string, kind: 'http' | 'ws'): string {
  const clean = rawUrl.trim();
  if (!clean) return '';
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error(`Invalid ${kind.toUpperCase()} Bridge URL format.`);
  }
  const allowedProtocols = kind === 'http' ? ['http:', 'https:'] : ['ws:', 'wss:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(`Bridge ${kind.toUpperCase()} URL must use ${allowedProtocols.join(' or ')}.`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('Bridge URL hostname is required.');
  // Block cloud metadata & loopback self-port SSRF into port 3000
  if (host.startsWith('169.254.') || host === 'metadata.google.internal' || host === '0.0.0.0') {
    throw new Error('Blocked unsafe internal metadata or wildcard address for MT5 Bridge URL.');
  }
  const port = parsed.port || (parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? '443' : '80');
  const ownPort = String(process.env.PORT || '3000');
  if ((host === '127.0.0.1' || host === 'localhost' || host === '::1') && port === ownPort) {
    throw new Error(`MT5 Bridge URL cannot point back to internal app port ${ownPort}.`);
  }
  return clean.replace(/\/+$/, '');
}

export async function callMt5Bridge<T = unknown>(params: {
  baseUrl: string;
  secret: string;
  endpointPath: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
}): Promise<T> {
  const safeBase = validateBridgeUrl(params.baseUrl, 'http');
  if (!safeBase) {
    throw new Error('MT5 Bridge HTTP URL is not configured.');
  }
  const pathPart = params.endpointPath.startsWith('/') ? params.endpointPath : `/${params.endpointPath}`;
  const targetUrl = `${safeBase}${pathPart}`;
  const timeout = Math.max(1500, Math.min(30_000, Number(params.timeoutMs) || 8000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const res = await fetch(targetUrl, {
      method: params.method || (params.body ? 'POST' : 'GET'),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-bridge-secret': params.secret,
        ...(params.secret ? { Authorization: `Bearer ${params.secret}` } : {}),
      },
      ...(params.body !== undefined ? { body: JSON.stringify(params.body) } : {}),
      signal: controller.signal,
    });

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      if (!res.ok) {
        throw new Error(`MT5 Bridge HTTP ${res.status}: ${text.slice(0, 160) || res.statusText}`);
      }
      throw new Error('MT5 Bridge returned invalid non-JSON response.');
    }

    if (!res.ok) {
      const errMsg =
        typeof json.error === 'string'
          ? json.error
          : typeof json.message === 'string'
          ? json.message
          : `MT5 Bridge returned HTTP ${res.status}`;
      throw new Error(errMsg);
    }

    return json as T;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`MT5 Bridge connection timeout after ${timeout}ms on ${pathPart}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
