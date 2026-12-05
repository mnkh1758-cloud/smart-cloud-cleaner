import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Resolve and validate a path is inside an allowed root (case-insensitive on Windows).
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

/** Paths the app may write to (DB / logs / reports / generated fixtures). */
export function allowedWriteRoots() {
  return [config.dataDir, config.logsDir, config.reportsDir, config.testDataDir];
}

export function assertWritablePath(targetPath, label = 'path') {
  const abs = path.resolve(targetPath);
  for (const root of allowedWriteRoots()) {
    if (isUnder(root, abs)) return abs;
  }
  throw new Error(
    `書き込み拒否: ${label} は作業フォルダ内（data/logs/reports/testdata）以外です: ${abs}`,
  );
}

/**
 * Content-read / SHA-256 / image analysis is only allowed under dedicated test data.
 * Real OneDrive roots are never allowed.
 */
export function assertContentReadAllowed(targetPath, purpose = '内容読み取り') {
  const abs = path.resolve(targetPath);
  if (isUnder(config.testDataDir, abs)) return abs;

  const od = config.oneDriveRoot && path.resolve(config.oneDriveRoot);
  if (od && isUnder(od, abs)) {
    throw new Error(
      `実 OneDrive パスへの${purpose}は禁止されています（testdata のみ）`,
    );
  }
  throw new Error(
    `${purpose}拒否: 専用テストデータ配下のみ許可: ${abs}`,
  );
}

/** Image decode / aHash / pixel hash — same hard gate as content read. */
export function assertImageAnalysisAllowed(targetPath) {
  return assertContentReadAllowed(targetPath, '画像解析');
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
  const abs = path.resolve(rootPath);
  if (isUnder(config.testDataDir, abs) || abs.toLowerCase() === path.resolve(config.testDataDir).toLowerCase()) {
    return { kind: 'testdata', contentHashAllowed: true, abs };
  }
  const od = path.resolve(config.oneDriveRoot);
  if (abs.toLowerCase() === od.toLowerCase() || isUnder(od, abs)) {
    return { kind: 'onedrive', contentHashAllowed: false, abs };
  }
  // Arbitrary local folder: metadata only, design-separated for future picker
  if (fs.existsSync(abs)) {
    return { kind: 'local_folder', contentHashAllowed: false, abs };
  }
  throw new Error(`スキャンルートが存在しません: ${abs}`);
}

export function ensureAppDirs() {
  for (const dir of allowedWriteRoots()) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
