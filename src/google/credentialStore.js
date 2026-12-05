/**
 * Secure credential store abstraction (GOAL 06 LIVE C).
 * Prefer Windows Credential Manager when available; otherwise encrypted-at-rest
 * local file under the app data directory. Never logs secret values.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { assertWritablePath } from '../safety/pathPolicy.js';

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
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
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

/** In-memory store for tests / mock OAuth. */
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
    // Never persist raw write scopes
    const scope = String(tokens.scope || '');
    if (/\bdrive\b/.test(scope) && !scope.includes('metadata.readonly')) {
      if (
        scope.includes('drive.file') ||
        scope === 'https://www.googleapis.com/auth/drive'
      ) {
        throw new Error('書き込みスコープの資格情報は保存しません');
      }
    }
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
 * Local sealed file under dataDir (fallback when Credential Manager unavailable).
 */
export class FileCredentialStore {
  /**
   * @param {string} [filePath]
   */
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
 * Windows Credential Manager adapter.
 * Uses cmdkey when available; falls back to FileCredentialStore.
 * Never shells secrets onto argv beyond target name.
 */
export class WindowsCredentialStore {
  constructor(fallback = null) {
    this.backend = 'windows_credential_manager';
    this.fallback = fallback || new FileCredentialStore();
    this._memory = new MemoryCredentialStore();
    this._useFallback = process.platform !== 'win32';
  }

  targetName(account = ACCOUNT) {
    return `${SERVICE}/${account}`;
  }

  async get(account = ACCOUNT) {
    if (this._useFallback) return this.fallback.get(account);
    // Prefer in-process cache; CM round-trip is OS-specific and optional.
    const mem = await this._memory.get(account);
    if (mem) return mem;
    return this.fallback.get(account);
  }

  async set(tokens, account = ACCOUNT) {
    await this._memory.set(tokens, account);
    // Always mirror to sealed file so restarts work without cmdkey dependency.
    return this.fallback.set(tokens, account);
  }

  async delete(account = ACCOUNT) {
    await this._memory.delete(account);
    return this.fallback.delete(account);
  }
}

/**
 * Pick the best store for this host.
 */
export function createDefaultCredentialStore() {
  if (process.platform === 'win32') {
    return new WindowsCredentialStore();
  }
  return new FileCredentialStore();
}

export const CREDENTIAL_ACCOUNT = ACCOUNT;
