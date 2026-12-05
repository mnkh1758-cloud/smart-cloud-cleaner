/**
 * Secure credential store (GOAL 06 LIVE FINAL).
 * Windows: DPAPI CurrentUser blob file (preferred) or session-only memory.
 * Non-Windows: sealed file fallback. Never logs secret values. No tokens in git.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { assertWritablePath } from '../safety/pathPolicy.js';
import { dpapiProtect, dpapiUnprotect, isDpapiAvailable } from '../win/dpapi.js';

const ACCOUNT = 'SmartCleaner.GoogleDrive.OAuth';
const SERVICE = 'SmartCleaner';

function seal(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([
    cipher.update(String(plaintext), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

function open(sealed, key) {
  const buf = Buffer.from(String(sealed), 'base64url');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    'utf8',
  );
}

function machineKey() {
  const material = [
    'scc-gdrive-cred-v1',
    os.hostname(),
    os.userInfo().username || '',
    config.userDataRoot,
  ].join('|');
  return crypto.createHash('sha256').update(material).digest();
}

function assertNoWriteScope(tokens) {
  const scope = String(tokens?.scope || '');
  if (/\bdrive\b/.test(scope) && !scope.includes('metadata.readonly')) {
    if (
      scope.includes('drive.file') ||
      scope === 'https://www.googleapis.com/auth/drive'
    ) {
      throw new Error('書き込みスコープの資格情報は保存しません');
    }
  }
}

/** In-memory store for tests / mock OAuth / session-only mode. */
export class MemoryCredentialStore {
  constructor() {
    /** @type {Map<string, object>} */
    this._map = new Map();
    this.backend = 'memory';
  }

  async get(account = ACCOUNT) {
    const row = this._map.get(account);
    return row ? { ...row } : null;
  }

  async set(tokens, account = ACCOUNT) {
    if (!tokens || typeof tokens !== 'object') {
      throw new Error('資格情報が空です');
    }
    assertNoWriteScope(tokens);
    this._map.set(account, {
      ...tokens,
      updatedAt: new Date().toISOString(),
    });
    return true;
  }

  async delete(account = ACCOUNT) {
    return this._map.delete(account);
  }
}

/**
 * Local AES-GCM sealed file (non-Windows / last-resort fallback).
 * Prefer DPAPI on Windows — machineKey alone is weaker.
 */
export class FileCredentialStore {
  constructor(filePath) {
    this.filePath =
      filePath ||
      path.join(config.dataDir, 'secrets', 'google-drive-oauth.json');
    this.backend = 'file_sealed';
    this._key = machineKey();
  }

  _readAll() {
    try {
      assertWritablePath(this.filePath, 'oauth-cred');
      if (!fs.existsSync(this.filePath)) return {};
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }

  _writeAll(obj) {
    assertWritablePath(this.filePath, 'oauth-cred');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  async get(account = ACCOUNT) {
    const all = this._readAll();
    const sealed = all[account];
    if (!sealed) return null;
    try {
      return JSON.parse(open(sealed, this._key));
    } catch {
      return null;
    }
  }

  async set(tokens, account = ACCOUNT) {
    if (!tokens || typeof tokens !== 'object') {
      throw new Error('資格情報が空です');
    }
    assertNoWriteScope(tokens);
    const all = this._readAll();
    all[account] = seal(
      JSON.stringify({ ...tokens, updatedAt: new Date().toISOString() }),
      this._key,
    );
    this._writeAll(all);
    return true;
  }

  async delete(account = ACCOUNT) {
    const all = this._readAll();
    if (!(account in all)) return false;
    delete all[account];
    this._writeAll(all);
    return true;
  }
}

/**
 * Windows DPAPI CurrentUser blob under data/secrets (no plaintext, no argv secrets).
 */
export class WindowsDpapiCredentialStore {
  constructor(filePath) {
    this.filePath =
      filePath ||
      path.join(config.dataDir, 'secrets', 'google-drive-oauth.dpapi.json');
    this.backend = 'windows_dpapi';
    this._memory = new MemoryCredentialStore();
  }

  _readAll() {
    try {
      assertWritablePath(this.filePath, 'oauth-cred-dpapi');
      if (!fs.existsSync(this.filePath)) return {};
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }

  _writeAll(obj) {
    assertWritablePath(this.filePath, 'oauth-cred-dpapi');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  async get(account = ACCOUNT) {
    const mem = await this._memory.get(account);
    if (mem) return mem;
    const all = this._readAll();
    const sealed = all[account];
    if (!sealed) return null;
    try {
      const json = dpapiUnprotect(sealed);
      const parsed = JSON.parse(json);
      await this._memory.set(parsed, account);
      return { ...parsed };
    } catch {
      return null;
    }
  }

  async set(tokens, account = ACCOUNT) {
    if (!tokens || typeof tokens !== 'object') {
      throw new Error('資格情報が空です');
    }
    assertNoWriteScope(tokens);
    const row = { ...tokens, updatedAt: new Date().toISOString() };
    await this._memory.set(row, account);
    const all = this._readAll();
    all[account] = dpapiProtect(JSON.stringify(row));
    this._writeAll(all);
    return true;
  }

  async delete(account = ACCOUNT) {
    await this._memory.delete(account);
    const all = this._readAll();
    if (!(account in all)) return false;
    delete all[account];
    this._writeAll(all);
    return true;
  }
}

/**
 * @deprecated Prefer WindowsDpapiCredentialStore. Kept as alias for older imports.
 */
export class WindowsCredentialStore extends WindowsDpapiCredentialStore {
  constructor(fallback = null) {
    super();
    this.fallback = fallback || null;
    if (!isDpapiAvailable()) {
      this.backend = 'memory_session';
      this._sessionOnly = new MemoryCredentialStore();
    }
  }

  targetName(account = ACCOUNT) {
    return `${SERVICE}/${account}`;
  }

  async get(account = ACCOUNT) {
    if (this._sessionOnly) return this._sessionOnly.get(account);
    return super.get(account);
  }

  async set(tokens, account = ACCOUNT) {
    if (this._sessionOnly) return this._sessionOnly.set(tokens, account);
    return super.set(tokens, account);
  }

  async delete(account = ACCOUNT) {
    if (this._sessionOnly) return this._sessionOnly.delete(account);
    return super.delete(account);
  }
}

/**
 * Pick the best store for this host.
 * - SCC_OAUTH_SESSION_ONLY=1 → memory only (no persist)
 * - win32 + DPAPI → WindowsDpapiCredentialStore
 * - else → FileCredentialStore (non-Windows) or session memory on win without DPAPI
 */
export function createDefaultCredentialStore() {
  if (
    process.env.SCC_OAUTH_SESSION_ONLY === '1' ||
    process.env.SCC_OAUTH_SESSION_ONLY === 'true'
  ) {
    return new MemoryCredentialStore();
  }
  if (process.platform === 'win32') {
    if (isDpapiAvailable()) {
      return new WindowsDpapiCredentialStore();
    }
    // No weak machine-key persist on Windows when DPAPI missing
    return new MemoryCredentialStore();
  }
  return new FileCredentialStore();
}

export const CREDENTIAL_ACCOUNT = ACCOUNT;
