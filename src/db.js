import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

let db;

export function getDb() {
  if (db) return db;
  fs.mkdirSync(config.dataDir, { recursive: true });
  db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scan_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      root_path TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      total_entries INTEGER DEFAULT 0,
      file_count INTEGER DEFAULT 0,
      dir_count INTEGER DEFAULT 0,
      local_count INTEGER DEFAULT 0,
      online_only_count INTEGER DEFAULT 0,
      unknown_count INTEGER DEFAULT 0,
      skipped_content_count INTEGER DEFAULT 0,
      error_count INTEGER DEFAULT 0,
      message TEXT
    );

    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scan_run_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      parent_path TEXT,
      is_dir INTEGER NOT NULL DEFAULT 0,
      logical_size INTEGER,
      on_disk_size INTEGER,
      mtime_ms INTEGER,
      attr_raw INTEGER,
      locality TEXT NOT NULL,
      reparse INTEGER DEFAULT 0,
      recall_on_data_access INTEGER DEFAULT 0,
      error TEXT,
      UNIQUE(scan_run_id, path),
      FOREIGN KEY(scan_run_id) REFERENCES scan_runs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_files_scan ON files(scan_run_id);
    CREATE INDEX IF NOT EXISTS idx_files_locality ON files(scan_run_id, locality);
    CREATE INDEX IF NOT EXISTS idx_files_size ON files(scan_run_id, logical_size);

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT
    );
  `);

  database
    .prepare(
      `INSERT INTO meta(key, value) VALUES(?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    )
    .run('schema_version', '1');
}

export function audit(action, detail) {
  getDb()
    .prepare(
      `INSERT INTO audit_log(created_at, action, detail) VALUES(?, ?, ?)`,
    )
    .run(new Date().toISOString(), action, detail ? JSON.stringify(detail) : null);
}

export function getLatestScanSummary() {
  return getDb()
    .prepare(
      `SELECT * FROM scan_runs ORDER BY id DESC LIMIT 1`,
    )
    .get();
}

export function listRecentFiles(scanRunId, limit = 50) {
  return getDb()
    .prepare(
      `SELECT path, name, is_dir, logical_size, on_disk_size, locality, error
       FROM files WHERE scan_run_id = ?
       ORDER BY id DESC LIMIT ?`,
    )
    .all(scanRunId, limit);
}

export function countByLocality(scanRunId) {
  return getDb()
    .prepare(
      `SELECT locality, COUNT(*) AS count
       FROM files WHERE scan_run_id = ?
       GROUP BY locality`,
    )
    .all(scanRunId);
}
