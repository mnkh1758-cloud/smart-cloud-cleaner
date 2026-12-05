import { getDb, audit } from '../db.js';
import { OneDriveProvider } from '../providers/OneDriveProvider.js';

let scanning = false;

export function isScanning() {
  return scanning;
}

export async function runOneDriveScan(options = {}) {
  if (scanning) {
    throw new Error('スキャンは既に実行中です');
  }
  scanning = true;
  const provider = new OneDriveProvider(options.root);
  const detected = provider.detectRoot();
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

  audit('scan_start', { scanRunId, root: detected.path });

  const insertFile = db.prepare(
    `INSERT INTO files(
      scan_run_id, provider, path, name, parent_path, is_dir,
      logical_size, on_disk_size, mtime_ms, attr_raw, locality,
      reparse, recall_on_data_access, error
    ) VALUES (
      @scan_run_id, @provider, @path, @name, @parent_path, @is_dir,
      @logical_size, @on_disk_size, @mtime_ms, @attr_raw, @locality,
      @reparse, @recall_on_data_access, @error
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

    // Insert in a transaction for speed; still metadata-only.
    // node:sqlite has no better-sqlite3-style db.transaction(); use SQL BEGIN/COMMIT.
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
        : 'メタデータ列挙完了（内容未読・ハッシュ未実施）',
    });

    audit('scan_complete', { scanRunId, summary });
    return { scanRunId, summary, root: detected.path };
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
