import fs from 'node:fs';
import path from 'node:path';
import {
  ATTR,
  classifyLocality,
  probePaths,
} from '../win/attributes.js';
import { StorageProvider } from './StorageProvider.js';
import { classifyScanRoot } from '../safety/pathPolicy.js';

const SKIP_NAMES = new Set([
  'desktop.ini',
  'thumbs.db',
  '.tmp.driveupload',
  '.tmp.drivedownload',
]);

/** Perf leftovers / quarantine — never walk these under testdata defaults (G06-A hang fix). */
const SKIP_DIR_NAMES = new Set([
  '.quarantine',
  'g04-scale-1k',
  'g04-scale-10k',
  'g04-scale-50k',
  'g05-decode-100',
  'g05-decode-1k',
]);

function shouldSkipDirName(name) {
  if (SKIP_DIR_NAMES.has(name)) return true;
  // Any future g0N-scale-* / g0N-decode-* perf trees
  if (/^g0\d+-scale-/i.test(name) || /^g0\d+-decode-/i.test(name)) return true;
  return false;
}

/**
 * Generic local folder metadata enumerator.
 * Separated from OneDriveProvider so arbitrary-folder selection (future UI)
 * can reuse the same scan pipeline without OneDrive assumptions.
 */
export class LocalFolderProvider extends StorageProvider {
  constructor(rootPath) {
    super();
    if (!rootPath) throw new Error('LocalFolderProvider には rootPath が必要です');
    this.rootPath = path.resolve(rootPath);
  }

  get id() {
    const kind = classifyScanRoot(this.rootPath).kind;
    return kind === 'testdata' ? 'testdata' : 'local_folder';
  }

  get displayName() {
    return this.id === 'testdata'
      ? '専用テストデータ'
      : 'ローカルフォルダ';
  }

  detectRoot() {
    return {
      path: this.rootPath,
      exists: fs.existsSync(this.rootPath),
      fromEnv: false,
      kind: classifyScanRoot(this.rootPath).kind,
    };
  }

  async enumerateMetadata(options = {}, onEntry, onProgress) {
    const root = options.root || this.rootPath;
    const maxEntries = options.maxEntries ?? 50000;
    const maxDepth = options.maxDepth ?? 40;
    const batchSize = options.batchSize ?? 40;

    if (!fs.existsSync(root)) {
      throw new Error(`フォルダが見つかりません: ${root}`);
    }

    const stack = [{ dir: root, depth: 0 }];
    let total = 0;
    let fileCount = 0;
    let dirCount = 0;
    let localCount = 0;
    let onlineOnlyCount = 0;
    let unknownCount = 0;
    let errorCount = 0;
    let skippedContentCount = 0;
    const pendingFiles = [];

    const flushFiles = () => {
      if (!pendingFiles.length) return;
      const batch = pendingFiles.splice(0, pendingFiles.length);
      const probes = probePaths(batch.map((b) => b.fullPath));
      const byPath = new Map(probes.map((p) => [p.path, p]));

      for (const item of batch) {
        const probe = byPath.get(item.fullPath) || {};
        const raw = probe.raw ?? null;
        const onDiskSize =
          probe.onDiskSize === undefined ? null : probe.onDiskSize;
        const locality = classifyLocality({
          raw,
          logicalSize: item.logicalSize,
          onDiskSize,
        });
        if (locality === 'online_only') {
          onlineOnlyCount += 1;
          skippedContentCount += 1;
        } else if (locality === 'unknown') {
          unknownCount += 1;
          skippedContentCount += 1;
        } else {
          localCount += 1;
        }

        onEntry({
          path: item.fullPath,
          name: item.name,
          parentPath: item.parentPath,
          isDir: false,
          logicalSize: item.logicalSize,
          onDiskSize,
          mtimeMs: item.mtimeMs,
          attrRaw: raw,
          locality,
          reparse: raw != null ? (raw & ATTR.REPARSE_POINT) !== 0 : false,
          recallOnDataAccess:
            raw != null ? (raw & ATTR.RECALL_ON_DATA_ACCESS) !== 0 : false,
          error: probe.error || null,
        });
      }
    };

    while (stack.length) {
      if (total >= maxEntries) break;
      const { dir, depth } = stack.pop();

      let dirents;
      try {
        dirents = fs.readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        errorCount += 1;
        onEntry({
          path: dir,
          name: path.basename(dir),
          parentPath: path.dirname(dir),
          isDir: true,
          logicalSize: null,
          onDiskSize: null,
          mtimeMs: null,
          attrRaw: null,
          locality: 'unknown',
          reparse: false,
          recallOnDataAccess: false,
          error: String(err.message || err),
        });
        total += 1;
        continue;
      }

      for (const dent of dirents) {
        if (total >= maxEntries) break;
        const name = dent.name;
        if (SKIP_NAMES.has(name.toLowerCase()) || SKIP_NAMES.has(name)) continue;
        if (name === '.' || name === '..') continue;

        const fullPath = path.join(dir, name);

        if (dent.isDirectory()) {
          if (shouldSkipDirName(name)) continue;
          let st = null;
          try {
            st = fs.lstatSync(fullPath);
          } catch (err) {
            errorCount += 1;
            unknownCount += 1;
            onEntry({
              path: fullPath,
              name,
              parentPath: dir,
              isDir: true,
              logicalSize: null,
              onDiskSize: null,
              mtimeMs: null,
              attrRaw: null,
              locality: 'unknown',
              reparse: false,
              recallOnDataAccess: false,
              error: String(err.message || err),
            });
            total += 1;
            continue;
          }

          dirCount += 1;
          total += 1;
          localCount += 1;
          onEntry({
            path: fullPath,
            name,
            parentPath: dir,
            isDir: true,
            logicalSize: null,
            onDiskSize: null,
            mtimeMs: st.mtimeMs,
            attrRaw: null,
            locality: 'local',
            reparse: Boolean(st.isSymbolicLink?.() || false),
            recallOnDataAccess: false,
            error: null,
          });

          if (depth < maxDepth) {
            stack.push({ dir: fullPath, depth: depth + 1 });
          }
        } else if (dent.isFile() || dent.isSymbolicLink()) {
          let st = null;
          try {
            st = fs.lstatSync(fullPath);
          } catch (err) {
            errorCount += 1;
            unknownCount += 1;
            onEntry({
              path: fullPath,
              name,
              parentPath: dir,
              isDir: false,
              logicalSize: null,
              onDiskSize: null,
              mtimeMs: null,
              attrRaw: null,
              locality: 'unknown',
              reparse: false,
              recallOnDataAccess: false,
              error: String(err.message || err),
            });
            total += 1;
            continue;
          }

          pendingFiles.push({
            fullPath,
            name,
            parentPath: dir,
            logicalSize: Number(st.size),
            mtimeMs: st.mtimeMs,
          });
          fileCount += 1;
          total += 1;

          if (pendingFiles.length >= batchSize) flushFiles();
        }

        if (onProgress && total % 100 === 0) {
          onProgress({
            total,
            fileCount,
            dirCount,
            localCount,
            onlineOnlyCount,
            unknownCount,
            errorCount,
            skippedContentCount,
          });
        }
      }
    }

    flushFiles();

    return {
      root,
      total,
      fileCount,
      dirCount,
      localCount,
      onlineOnlyCount,
      unknownCount,
      errorCount,
      skippedContentCount,
      truncated: total >= maxEntries,
    };
  }
}
