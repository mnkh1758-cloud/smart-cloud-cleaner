import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getAnalysisContext } from './analysisContext.js';

/**
 * Resolve and validate a path is inside an allowed root (case-insensitive on Windows).
 * Uses string prefix check only — pair with resolveCanonicalUnder for link/junction safety.
 */
export function resolveUnder(root, candidate) {
  const absRoot = path.resolve(root);
  const abs = path.resolve(candidate);
  const rootPrefix = absRoot.endsWith(path.sep) ? absRoot : absRoot + path.sep;
  const absNorm = abs.toLowerCase();
  const rootNorm = absRoot.toLowerCase();
  const prefixNorm = rootPrefix.toLowerCase();
  if (absNorm !== rootNorm && !absNorm.startsWith(prefixNorm)) {
    return null;
  }
  return abs;
}

export function isUnder(root, candidate) {
  return resolveUnder(root, candidate) != null;
}

/**
 * Canonicalize via realpath when the path exists.
 * Rejects junction/symlink/reparse escapes that leave the allowed root.
 * Existing paths that fail realpath resolve to null (caller may refuse).
 */
export function resolveCanonicalUnder(root, candidate) {
  const lexical = resolveUnder(root, candidate);
  if (!lexical) return null;
  let canonical;
  try {
    if (fs.existsSync(lexical)) {
      canonical = fs.realpathSync.native(lexical);
    } else {
      // Parent must not escape via reparse; leaf may not exist yet (write targets).
      const parent = path.dirname(lexical);
      if (!fs.existsSync(parent)) {
        return lexical;
      }
      const parentReal = fs.realpathSync.native(parent);
      if (!isUnder(root, parentReal)) return null;
      canonical = path.join(parentReal, path.basename(lexical));
    }
  } catch {
    return null;
  }
  if (!isUnder(root, canonical)) return null;
  return path.resolve(canonical);
}

/**
 * GOAL 05-A: refuse unresolved realpath for paths that exist on disk.
 * Non-existent paths return the resolved lexical path (write targets).
 * @throws {{ code: 'REALPATH_UNRESOLVED' }}
 */
export function requireResolvedRealpath(targetPath, label = 'path') {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    return abs;
  }
  try {
    return path.resolve(fs.realpathSync.native(abs));
  } catch (err) {
    const e = new Error(
      `realpath を解決できません（拒否）: ${label}: ${abs} (${String(err.message || err)})`,
    );
    e.code = 'REALPATH_UNRESOLVED';
    throw e;
  }
}

/** Paths the app may write to (DB / logs / reports / generated fixtures). */
export function allowedWriteRoots() {
  return [config.dataDir, config.logsDir, config.reportsDir, config.testDataDir];
}

export function assertWritablePath(targetPath, label = 'path') {
  const abs = path.resolve(targetPath);
  for (const root of allowedWriteRoots()) {
    const canon = resolveCanonicalUnder(root, abs);
    if (canon) return canon;
    // Non-existent under lexical root still OK if parent chain is inside
    if (isUnder(root, abs)) {
      // Ensure no intermediate reparse escapes when parents exist
      let cur = abs;
      while (cur && cur !== path.parse(cur).root) {
        const parent = path.dirname(cur);
        if (parent === cur) break;
        if (fs.existsSync(parent)) {
          try {
            const parentReal = fs.realpathSync.native(parent);
            if (!isUnder(root, parentReal)) {
              throw new Error(
                `書き込み拒否: ${label} はジャンクション/リンク経由で許可外へ脱出します: ${abs}`,
              );
            }
          } catch (err) {
            if (String(err.message || '').includes('書き込み拒否')) throw err;
          }
          break;
        }
        cur = parent;
      }
      return abs;
    }
  }
  throw new Error(
    `書き込み拒否: ${label} は作業フォルダ内（data/logs/reports/testdata）以外です: ${abs}`,
  );
}

/**
 * Validate SCC_DB_PATH / configured dbPath stays inside allowed write roots.
 */
export function assertDbPathAllowed(dbPath = config.dbPath) {
  return assertWritablePath(dbPath, 'SCC_DB_PATH/dbPath');
}

/**
 * Whether abs is inside the active consent selection (roots / files / reference).
 */
function inActiveConsentScope(abs) {
  const ctx = getAnalysisContext();
  if (!ctx?.allowRealContent) return false;
  const files = Array.isArray(ctx.files) ? ctx.files : [];
  for (const f of files) {
    if (path.resolve(f).toLowerCase() === abs.toLowerCase()) return true;
  }
  if (
    ctx.reference &&
    path.resolve(ctx.reference).toLowerCase() === abs.toLowerCase()
  ) {
    return true;
  }
  const roots = Array.isArray(ctx.roots) ? ctx.roots : [];
  for (const root of roots) {
    const r = path.resolve(root);
    if (isUnder(r, abs) || r.toLowerCase() === abs.toLowerCase()) return true;
  }
  return false;
}

/**
 * Content-read / SHA-256 / image analysis:
 * - Always allowed under dedicated testdata (canonical).
 * - Real paths only when an active consent context scopes them (GOAL 03).
 * Junction/symlink escapes out of testdata are rejected for the testdata path.
 */
export function assertContentReadAllowed(targetPath, purpose = '内容読み取り') {
  assertNoAlternateStream(targetPath);
  rejectTraversal(String(targetPath));
  // Virtual Google Drive paths are metadata-only — never open content.
  const raw = String(targetPath || '');
  if (
    raw.startsWith('gdrive:') ||
    raw.toLowerCase().startsWith('google_drive:') ||
    raw.includes('googleapis.com/drive')
  ) {
    throw new Error(
      `${purpose}拒否: Googleドライブの内容ダウンロードはしません: ${raw}`,
    );
  }
  const abs = path.resolve(targetPath);
  const canon = resolveCanonicalUnder(config.testDataDir, abs);
  if (canon) return canon;

  if (inActiveConsentScope(abs)) {
    // Prefer realpath when present; still must remain in consent scope
    try {
      if (fs.existsSync(abs)) {
        const real = fs.realpathSync.native(abs);
        if (!inActiveConsentScope(real)) {
          throw new Error(
            `${purpose}拒否: リンク経由で同意範囲外へ出ます: ${abs}`,
          );
        }
        return path.resolve(real);
      }
    } catch (err) {
      if (String(err.message || '').includes('拒否')) throw err;
    }
    return abs;
  }

  const od = config.oneDriveRoot && path.resolve(config.oneDriveRoot);
  if (od && (isUnder(od, abs) || resolveCanonicalUnder(od, abs))) {
    throw new Error(
      `実 OneDrive パスへの${purpose}は、セッション同意と重大安全通過が必要です`,
    );
  }
  throw new Error(
    `${purpose}拒否: testdata 以外はセッション同意が必要です: ${abs}`,
  );
}

/** Image decode / aHash / pixel hash — same hard gate as content read. */
export function assertImageAnalysisAllowed(targetPath) {
  return assertContentReadAllowed(targetPath, '画像解析');
}

/**
 * Detect path traversal segments and reject before resolve.
 */
export function rejectTraversal(rawPath) {
  const s = String(rawPath || '');
  if (!s) throw new Error('パスが空です');
  const parts = s.split(/[/\\]+/);
  if (parts.some((p) => p === '..')) {
    throw new Error('パストラバーサルは拒否しました');
  }
  return s;
}

/**
 * Hardlink / alternate stream safety: after realpath, must remain under testdata
 * for content analysis. Alternate data streams (path:stream) are rejected.
 */
export function assertNoAlternateStream(targetPath) {
  const base = path.basename(String(targetPath));
  // Drive letter "C:" is fine; "file.txt:Zone.Identifier" is not.
  if (/^.+:.+$/.test(base)) {
    throw new Error('NTFS 代替データストリームは拒否しました');
  }
  return targetPath;
}

/** Server must never start a real investigation by itself. */
export const AUTO_SCAN_ON_START = false;

/**
 * Metadata scan roots:
 * - OneDrive Personal (metadata only)
 * - Dedicated testdata
 * - Explicit local folder under user profile but NEVER write there from scanner
 */
export function classifyScanRoot(rootPath) {
  rejectTraversal(rootPath);
  assertNoAlternateStream(rootPath);
  const abs = path.resolve(rootPath);

  const tdCanon = resolveCanonicalUnder(config.testDataDir, abs);
  if (
    tdCanon ||
    abs.toLowerCase() === path.resolve(config.testDataDir).toLowerCase() ||
    isUnder(config.testDataDir, abs)
  ) {
    const finalAbs = tdCanon || abs;
    return { kind: 'testdata', contentHashAllowed: true, abs: finalAbs };
  }

  const od = path.resolve(config.oneDriveRoot);
  const odCanon = resolveCanonicalUnder(od, abs);
  if (abs.toLowerCase() === od.toLowerCase() || isUnder(od, abs) || odCanon) {
    return { kind: 'onedrive', contentHashAllowed: false, abs: odCanon || abs };
  }

  if (fs.existsSync(abs)) {
    let resolved = abs;
    try {
      resolved = fs.realpathSync.native(abs);
    } catch {
      resolved = abs;
    }
    // Local folder may be selected, but content analysis stays gated elsewhere.
    return { kind: 'local_folder', contentHashAllowed: false, abs: resolved };
  }
  throw new Error(`スキャンルートが存在しません: ${abs}`);
}

/**
 * Whether content analysis (SHA / image) may run for a classified root
 * without a per-session real-data consent. Testdata is always eligible.
 * Real roots need explicit consent (see sessionConsent / analysisContext).
 */
export function contentAnalysisAllowedForRoot(classified) {
  return classified?.kind === 'testdata' && classified.contentHashAllowed === true;
}

/**
 * Eligible for content analysis after consent (testdata or consented real).
 */
export function contentAnalysisEligibleWithConsent(classified, hasConsent) {
  if (contentAnalysisAllowedForRoot(classified)) return true;
  if (!hasConsent) return false;
  return (
    classified?.kind === 'local_folder' || classified?.kind === 'onedrive'
  );
}

export function ensureAppDirs() {
  for (const dir of allowedWriteRoots()) {
    fs.mkdirSync(dir, { recursive: true });
  }
  assertDbPathAllowed();
}
