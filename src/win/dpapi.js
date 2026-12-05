/**
 * Windows DPAPI protect/unprotect (GOAL 06 LIVE FINAL).
 * Invokes scripts/dpapi-helper.ps1 with payload on stdin only (never argv).
 * CurrentUser scope. Unavailable outside win32.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.resolve(__dirname, '../../scripts/dpapi-helper.ps1');

let availableCache = null;

function runPs(mode, stdinText) {
  const r = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      HELPER,
    ],
    {
      input: stdinText,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, SCC_DPAPI_MODE: mode },
    },
  );
  if (r.status !== 0) {
    throw new Error(
      `DPAPI helper failed: ${(r.stderr || r.stdout || '').toString().slice(0, 240)}`,
    );
  }
  return String(r.stdout || '');
}

export function isDpapiAvailable() {
  if (availableCache !== null) return availableCache;
  if (process.platform !== 'win32') {
    availableCache = false;
    return false;
  }
  try {
    const round = runPs('protect', 'scc-dpapi-probe');
    const back = runPs('unprotect', round);
    availableCache = back === 'scc-dpapi-probe';
  } catch {
    availableCache = false;
  }
  return availableCache;
}

/** @param {string} plaintext @returns {string} base64 DPAPI blob */
export function dpapiProtect(plaintext) {
  if (process.platform !== 'win32') throw new Error('DPAPI unavailable');
  return runPs('protect', String(plaintext));
}

/** @param {string} b64 @returns {string} */
export function dpapiUnprotect(b64) {
  if (process.platform !== 'win32') throw new Error('DPAPI unavailable');
  return runPs('unprotect', String(b64));
}
