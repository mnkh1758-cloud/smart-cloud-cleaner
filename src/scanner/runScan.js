import fs from 'node:fs';
import path from 'node:path';
import { getDb, audit } from '../db.js';
import { OneDriveProvider } from '../providers/OneDriveProvider.js';
import { LocalFolderProvider } from '../providers/LocalFolderProvider.js';
import { normalizeFilename } from '../normalize/filename.js';
import { classifyScanRoot } from '../safety/pathPolicy.js';
import { config } from '../config.js';
import { classifyLocality, probePaths } from '../win/attributes.js';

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

/**
 * Scan exact selected folders only (no silent expansion to whole testdata).
 * Multiple roots share one scan_run.
 */
export async function runExactRootScan(roots, options = {}) {
  if (scanning) throw new Error('スキャンは既に実行中です');
  const list = (roots || []).map((r) => path.resolve(r));
  if (!list.length) throw new Error('フォルダが選ばれていません');
  const shouldCancel = options.shouldCancel || (() => false);
  const onProgress = options.onProgress || null;

  scanning = true;
  const db = getDb();
  const startedAt = new Date().toISOString();
  const primary = list[0];
  let primaryKind = 'local_folder';
  try {
    primaryKind = classifyScanRoot(primary).kind;
  } catch {
    /* keep */
  }

  const insertRun = db.prepare(
    `INSERT INTO scan_runs(provider, root_path, started_at, status) VALUES (?, ?, ?, ?)`,
  );
  const scanRunId = Number(
    insertRun.run(
      primaryKind === 'testdata' ? 'testdata' : 'local_folder',
      list.length === 1 ? primary : `multi:${list.length}`,
      startedAt,
      'running',
    ).lastInsertRowid,
  );

  audit('scan_start_exact_roots', { scanRunId, roots: list });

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
      finished_at=@finished_at, status=@status, total_entries=@total_entries,
      file_count=@file_count, dir_count=@dir_count, local_count=@local_count,
      online_only_count=@online_only_count, unknown_count=@unknown_count,
      skipped_content_count=@skipped_content_count, error_count=@error_count,
      message=@message
     WHERE id=@id`,
  );

  const totals = {
    total: 0,
    fileCount: 0,
    dirCount: 0,
    localCount: 0,
    onlineOnlyCount: 0,
    unknownCount: 0,
    errorCount: 0,
    skippedContentCount: 0,
    truncated: false,
  };

  try {
    for (const root of list) {
      if (shouldCancel()) {
        const err = new Error('キャンセルしました');
        err.code = 'CANCELLED';
        throw err;
      }
      const classified = classifyScanRoot(root);
      const provider = new LocalFolderProvider(classified.abs);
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
        {
          root: classified.abs,
          maxEntries: options.maxEntries ?? config.maxEntries,
          maxDepth: options.maxDepth ?? config.maxDepth,
        },
        (entry) => {
          if (shouldCancel()) {
            const err = new Error('キャンセルしました');
            err.code = 'CANCELLED';
            throw err;
          }
          const norm = entry.isDir ? null : normalizeFilename(entry.name);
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
        (p) => {
          if (onProgress) onProgress(p);
        },
      );
      flush();
      totals.total += summary.total;
      totals.fileCount += summary.fileCount;
      totals.dirCount += summary.dirCount;
      totals.localCount += summary.localCount;
      totals.onlineOnlyCount += summary.onlineOnlyCount;
      totals.unknownCount += summary.unknownCount;
      totals.errorCount += summary.errorCount;
      totals.skippedContentCount += summary.skippedContentCount;
      totals.truncated = totals.truncated || summary.truncated;
    }

    updateRun.run({
      id: scanRunId,
      finished_at: new Date().toISOString(),
      status: totals.truncated ? 'completed_truncated' : 'completed',
      total_entries: totals.total,
      file_count: totals.fileCount,
      dir_count: totals.dirCount,
      local_count: totals.localCount,
      online_only_count: totals.onlineOnlyCount,
      unknown_count: totals.unknownCount,
      skipped_content_count: totals.skippedContentCount,
      error_count: totals.errorCount,
      message: '選択フォルダのみ列挙（範囲外は含めない）',
    });
    audit('scan_complete_exact_roots', { scanRunId, summary: totals });
    return {
      scanRunId,
      summary: totals,
      roots: list,
      kind: primaryKind,
    };
  } catch (err) {
    updateRun.run({
      id: scanRunId,
      finished_at: new Date().toISOString(),
      status: err?.code === 'CANCELLED' ? 'cancelled' : 'failed',
      total_entries: totals.total,
      file_count: totals.fileCount,
      dir_count: totals.dirCount,
      local_count: totals.localCount,
      online_only_count: totals.onlineOnlyCount,
      unknown_count: totals.unknownCount,
      skipped_content_count: totals.skippedContentCount,
      error_count: err?.code === 'CANCELLED' ? 0 : 1,
      message: String(err.message || err),
    });
    audit('scan_failed', { scanRunId, error: String(err.message || err) });
    throw err;
  } finally {
    scanning = false;
  }
}

/**
 * File-only scan: probe exactly the listed files — no parent directory enum.
 */
export async function runFileListScan(filePaths, options = {}) {
  if (scanning) throw new Error('スキャンは既に実行中です');
  const list = [...new Set((filePaths || []).map((f) => path.resolve(f)))];
  if (list.length < 1) throw new Error('ファイルが選ばれていません');

  scanning = true;
  const db = getDb();
  const startedAt = new Date().toISOString();
  const insertRun = db.prepare(
    `INSERT INTO scan_runs(provider, root_path, started_at, status) VALUES (?, ?, ?, ?)`,
  );
  const scanRunId = Number(
    insertRun.run('file_list', `files:${list.length}`, startedAt, 'running')
      .lastInsertRowid,
  );
  audit('scan_start_file_list', { scanRunId, count: list.length });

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
      finished_at=@finished_at, status=@status, total_entries=@total_entries,
      file_count=@file_count, dir_count=@dir_count, local_count=@local_count,
      online_only_count=@online_only_count, unknown_count=@unknown_count,
      skipped_content_count=@skipped_content_count, error_count=@error_count,
      message=@message
     WHERE id=@id`,
  );

  let fileCount = 0;
  let localCount = 0;
  let onlineOnlyCount = 0;
  let unknownCount = 0;
  let errorCount = 0;
  let skippedContentCount = 0;

  try {
    const existing = [];
    for (const abs of list) {
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        errorCount += 1;
        insertFile.run({
          scan_run_id: scanRunId,
          provider: 'file_list',
          path: abs,
          name: path.basename(abs),
          parent_path: path.dirname(abs),
          is_dir: 0,
          logical_size: null,
          on_disk_size: null,
          mtime_ms: null,
          attr_raw: null,
          locality: 'unknown',
          reparse: 0,
          recall_on_data_access: 0,
          normalized_key: null,
          copy_suspect: 0,
          error: 'ファイルがありません',
        });
        continue;
      }
      const st = fs.statSync(abs);
      existing.push({
        fullPath: abs,
        name: path.basename(abs),
        parentPath: path.dirname(abs),
        logicalSize: Number(st.size),
        mtimeMs: st.mtimeMs,
      });
    }

    const probes = probePaths(existing.map((e) => e.fullPath));
    const byPath = new Map(probes.map((p) => [p.path, p]));

    for (const item of existing) {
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
      const norm = normalizeFilename(item.name);
      insertFile.run({
        scan_run_id: scanRunId,
        provider: 'file_list',
        path: item.fullPath,
        name: item.name,
        parent_path: item.parentPath,
        is_dir: 0,
        logical_size: item.logicalSize,
        on_disk_size: onDiskSize,
        mtime_ms: item.mtimeMs,
        attr_raw: raw,
        locality,
        reparse: 0,
        recall_on_data_access: 0,
        normalized_key: norm?.normalized_key ?? null,
        copy_suspect: norm?.copy_suspect ? 1 : 0,
        error: probe.error || null,
      });
      fileCount += 1;
    }

    // Ensure no sibling decoys: only selected paths are present
    const summary = {
      total: fileCount + errorCount,
      fileCount,
      dirCount: 0,
      localCount,
      onlineOnlyCount,
      unknownCount,
      errorCount,
      skippedContentCount,
      truncated: false,
    };
    updateRun.run({
      id: scanRunId,
      finished_at: new Date().toISOString(),
      status: 'completed',
      total_entries: summary.total,
      file_count: summary.fileCount,
      dir_count: 0,
      local_count: localCount,
      online_only_count: onlineOnlyCount,
      unknown_count: unknownCount,
      skipped_content_count: skippedContentCount,
      error_count: errorCount,
      message: '選択ファイルのみ（親フォルダは列挙しない）',
    });
    audit('scan_complete_file_list', { scanRunId, summary });
    return { scanRunId, summary, files: list, kind: 'file_list' };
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
    throw err;
  } finally {
    scanning = false;
  }
}
