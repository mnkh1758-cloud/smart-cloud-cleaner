/**
 * Secure credential store abstraction (GOAL 06 LIVE FINAL).
 * Prefer Windows Credential Manager / DPAPI stub when available.
 * If OS-backed storage is unsafe/unavailable → memory-only (session).
 * Never logs secret values. Weak machine-key file persist is opt-in only.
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

/** In-memory store for tests / session-only (safe default when OS vault unavailable). */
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
 * Local sealed file under dataDir.
 * Opt-in only — machine-derived key is not OS DPAPI; unsafe as default.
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
 * Windows Credential Manager / DPAPI stub.
 * Holds tokens in-process; does not shell secrets onto argv.
 * Real CredMan/DPAPI round-trip is stubbed — no weak file mirror by default.
 */
export class WindowsCredentialStore {
  /**
   * @param {MemoryCredentialStore|FileCredentialStore|null} [fallback]
   */
  constructor(fallback = null) {
    this.backend = 'windows_credential_manager_stub';
    // Prefer memory-only when no explicit safe fallback provided
    this.fallback = fallback || new MemoryCredentialStore();
    this._memory = new MemoryCredentialStore();
    this._useOsVault = process.platform === 'win32';
  }

  targetName(account = ACCOUNT) {
    return `${SERVICE}/${account}`;
  }

  async get(account = ACCOUNT) {
    const mem = await this._memory.get(account);
    if (mem) return mem;
    if (!this._useOsVault) return this.fallback.get(account);
    // CredMan/DPAPI read stub: in-process only until OS vault is wired
    return this.fallback.get(account);
  }

  async set(tokens, account = ACCOUNT) {
    assertNoWriteScope(tokens);
    await this._memory.set(tokens, account);
    // Do not mirror to weak file_sealed by default
    if (this.fallback.backend === 'memory') {
      return this.fallback.set(tokens, account);
    }
    return true;
  }

  async delete(account = ACCOUNT) {
    await this._memory.delete(account);
    if (this.fallback.backend === 'memory') {
      return this.fallback.delete(account);
    }
    return true;
  }
}

/**
 * Pick the safest store for this host.
 * Win32 → CredMan/DPAPI stub (session memory).
 * Else → memory-only (refuse weak machine-key persist as default).
 */
export function createDefaultCredentialStore() {
  if (process.platform === 'win32') {
    return new WindowsCredentialStore();
  }
  return new MemoryCredentialStore();
}

export const CREDENTIAL_ACCOUNT = ACCOUNT;
