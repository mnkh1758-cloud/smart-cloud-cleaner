import { getDb, audit } from '../db.js';
import { OneDriveProvider } from '../providers/OneDriveProvider.js';
import { LocalFolderProvider } from '../providers/LocalFolderProvider.js';
import { normalizeFilename } from '../normalize/filename.js';
import { classifyScanRoot } from '../safety/pathPolicy.js';
import { config } from '../config.js';

let scanning = false;

export function isScanning() {
  return scanning;
}

/**
 * @param {object} options
 * @param {'onedrive'|'testdata'|'local_folder'} [options.target]
 * @param {string} [options.root]
 */
export function resolveProvider(options = {}) {
  const target = options.target || (options.root ? 'local_folder' : 'onedrive');
  if (target === 'onedrive') {
    return new OneDriveProvider(options.root || config.oneDriveRoot);
  }
  const root = options.root || (target === 'testdata' ? config.testDataDir : null);
  if (!root) throw new Error('local_folder / testdata には root が必要です');
  const classified = classifyScanRoot(root);
  if (target === 'testdata' && classified.kind !== 'testdata') {
    throw new Error('testdata ターゲットは専用テストデータ配下のみです');
  }
  return new LocalFolderProvider(classified.abs);
}

export async function runScan(options = {}) {
  if (scanning) {
    throw new Error('スキャンは既に実行中です');
  }
  scanning = true;
  const provider = resolveProvider(options);
  const detected = provider.detectRoot();
  const rootClass = classifyScanRoot(detected.path);
  const db = getDb();
  const startedAt = new Date().toISOString();

  const insertRun = db.prepare(
    `INSERT INTO scan_runs(
      provider, root_path, started_at, status
    ) VALUES (?, ?, ?, ?)`,
  );
  const runInfo = insertRun.run(
    provider.id,
    detected.path,
    startedAt,
    'running',
  );
  const scanRunId = Number(runInfo.lastInsertRowid);

  audit('scan_start', {
    scanRunId,
    root: detected.path,
    kind: rootClass.kind,
    contentHashAllowed: rootClass.contentHashAllowed,
  });

  const insertFile = db.prepare(
    `INSERT INTO files(
      scan_run_id, provider, path, name, parent_path, is_dir,
      logical_size, on_disk_size, mtime_ms, attr_raw, locality,
      reparse, recall_on_data_access, normalized_key, copy_suspect, error
    ) VALUES (
      @scan_run_id, @provider, @path, @name, @parent_path, @is_dir,
      @logical_size, @on_disk_size, @mtime_ms, @attr_raw, @locality,
      @reparse, @recall_on_data_access, @normalized_key, @copy_suspect, @error
    )`,
  );

  const updateRun = db.prepare(
    `UPDATE scan_runs SET
      finished_at=@finished_at,
      status=@status,
      total_entries=@total_entries,
      file_count=@file_count,
      dir_count=@dir_count,
      local_count=@local_count,
      online_only_count=@online_only_count,
      unknown_count=@unknown_count,
      skipped_content_count=@skipped_content_count,
      error_count=@error_count,
      message=@message
     WHERE id=@id`,
  );

  try {
    if (!detected.exists) {
      throw new Error(`ルートが存在しません: ${detected.path}`);
    }

    let buffer = [];
    const flush = () => {
      if (!buffer.length) return;
      db.exec('BEGIN');
      try {
        for (const e of buffer) insertFile.run(e);
        db.exec('COMMIT');
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* ignore */
        }
        throw err;
      }
      buffer = [];
    };

    const summary = await provider.enumerateMetadata(
      options,
      (entry) => {
        const norm = entry.isDir
          ? null
          : normalizeFilename(entry.name);
        buffer.push({
          scan_run_id: scanRunId,
          provider: provider.id,
          path: entry.path,
          name: entry.name,
          parent_path: entry.parentPath,
          is_dir: entry.isDir ? 1 : 0,
          logical_size: entry.logicalSize,
          on_disk_size: entry.onDiskSize,
          mtime_ms: entry.mtimeMs,
          attr_raw: entry.attrRaw,
          locality: entry.locality,
          reparse: entry.reparse ? 1 : 0,
          recall_on_data_access: entry.recallOnDataAccess ? 1 : 0,
          normalized_key: norm?.normalized_key ?? null,
          copy_suspect: norm?.copy_suspect ? 1 : 0,
          error: entry.error,
        });
        if (buffer.length >= 200) flush();
      },
      undefined,
    );
    flush();

    updateRun.run({
      id: scanRunId,
      finished_at: new Date().toISOString(),
      status: summary.truncated ? 'completed_truncated' : 'completed',
      total_entries: summary.total,
      file_count: summary.fileCount,
      dir_count: summary.dirCount,
      local_count: summary.localCount,
      online_only_count: summary.onlineOnlyCount,
      unknown_count: summary.unknownCount,
      skipped_content_count: summary.skippedContentCount,
      error_count: summary.errorCount,
      message: summary.truncated
        ? 'エントリ上限に達したため打ち切り（内容は未読）'
        : rootClass.contentHashAllowed
          ? 'メタデータ列挙完了（testdata: ハッシュ許可対象）'
          : 'メタデータ列挙完了（内容未読・実クラウドへのハッシュ未実施）',
    });

    audit('scan_complete', { scanRunId, summary, kind: rootClass.kind });
    return {
      scanRunId,
      summary,
      root: detected.path,
      kind: rootClass.kind,
      contentHashAllowed: rootClass.contentHashAllowed,
    };
  } catch (err) {
    updateRun.run({
      id: scanRunId,
      finished_at: new Date().toISOString(),
      status: 'failed',
      total_entries: 0,
      file_count: 0,
      dir_count: 0,
      local_count: 0,
      online_only_count: 0,
      unknown_count: 0,
      skipped_content_count: 0,
      error_count: 1,
      message: String(err.message || err),
    });
    audit('scan_failed', { scanRunId, error: String(err.message || err) });
    throw err;
  } finally {
    scanning = false;
  }
}

/** Backward-compatible alias used by Phase 1 CLI/UI */
export async function runOneDriveScan(options = {}) {
  return runScan({ ...options, target: 'onedrive' });
}

export async function runTestDataScan(options = {}) {
  return runScan({
    ...options,
    target: 'testdata',
    root: options.root || config.testDataDir,
  });
}
