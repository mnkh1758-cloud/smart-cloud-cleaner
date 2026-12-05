/**
 * Before/after file identity for local content reads (hash / image / thumbs).
 * Detects swap or rewrite during a read window without downloading cloud content.
 */
import fs from 'node:fs';

/**
 * Capture a lightweight identity snapshot (size + mtime + inode/dev when present).
 * @param {string} filePath
 */
export function captureFileIdentity(filePath) {
  const abs = String(filePath || '');
  if (!abs || abs.startsWith('gdrive:')) {
    const err = new Error('クラウドパスの内容識別はしません');
    err.code = 'IDENTITY_CLOUD_REFUSED';
    throw err;
  }
  const st = fs.statSync(abs);
  if (!st.isFile()) {
    const err = new Error('ファイルではありません');
    err.code = 'IDENTITY_NOT_FILE';
    throw err;
  }
  return {
    path: abs,
    size: Number(st.size),
    mtimeMs: Number(st.mtimeMs),
    ino: st.ino != null ? Number(st.ino) : null,
    dev: st.dev != null ? Number(st.dev) : null,
  };
}

/**
 * Compare two snapshots. Throws when the file drifted mid-read.
 * @param {object} before
 * @param {object} after
 * @param {{ tolerateMissingIno?: boolean }} [options]
 */
export function assertIdentityStable(before, after, options = {}) {
  if (!before || !after) {
    const err = new Error('ファイル識別情報が不足しています');
    err.code = 'IDENTITY_MISSING';
    throw err;
  }
  if (before.path !== after.path) {
    const err = new Error('読み取り中にパスが変わりました');
    err.code = 'IDENTITY_PATH_DRIFT';
    throw err;
  }
  if (Number(before.size) !== Number(after.size)) {
    const err = new Error('読み取り中にファイルサイズが変わりました');
    err.code = 'IDENTITY_SIZE_DRIFT';
    throw err;
  }
  if (
    before.mtimeMs != null &&
    after.mtimeMs != null &&
    Math.abs(Number(before.mtimeMs) - Number(after.mtimeMs)) > 1
  ) {
    const err = new Error('読み取り中にファイル時刻が変わりました');
    err.code = 'IDENTITY_MTIME_DRIFT';
    throw err;
  }
  if (!options.tolerateMissingIno) {
    if (
      before.ino != null &&
      after.ino != null &&
      Number(before.ino) !== Number(after.ino)
    ) {
      const err = new Error('読み取り中にファイル実体が入れ替わりました');
      err.code = 'IDENTITY_INO_DRIFT';
      throw err;
    }
    if (
      before.dev != null &&
      after.dev != null &&
      Number(before.dev) !== Number(after.dev)
    ) {
      const err = new Error('読み取り中にデバイスが変わりました');
      err.code = 'IDENTITY_DEV_DRIFT';
      throw err;
    }
  }
  return true;
}

/**
 * Run an async reader with before/after identity checks.
 * @template T
 * @param {string} filePath
 * @param {(abs: string, before: object) => Promise<T>|T} fn
 * @returns {Promise<T>}
 */
export async function withStableFileIdentity(filePath, fn) {
  const before = captureFileIdentity(filePath);
  const result = await fn(before.path, before);
  const after = captureFileIdentity(before.path);
  assertIdentityStable(before, after);
  return result;
}
