import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { assertWritablePath, ensureAppDirs } from './safety/pathPolicy.js';

let db;

export function getDb() {
  if (db) return db;
  ensureAppDirs();
  assertWritablePath(config.dbPath, 'dbPath');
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
      normalized_key TEXT,
      copy_suspect INTEGER DEFAULT 0,
      sha256 TEXT,
      error TEXT,
      UNIQUE(scan_run_id, path),
      FOREIGN KEY(scan_run_id) REFERENCES scan_runs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_files_scan ON files(scan_run_id);
    CREATE INDEX IF NOT EXISTS idx_files_locality ON files(scan_run_id, locality);
    CREATE INDEX IF NOT EXISTS idx_files_size ON files(scan_run_id, logical_size);

    CREATE TABLE IF NOT EXISTS duplicate_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scan_run_id INTEGER NOT NULL,
      level TEXT NOT NULL,
      group_key TEXT NOT NULL,
      member_count INTEGER NOT NULL,
      logical_size INTEGER,
      potential_bytes INTEGER DEFAULT 0,
      confidence TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(scan_run_id) REFERENCES scan_runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS duplicate_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id INTEGER NOT NULL,
      file_id INTEGER,
      path TEXT NOT NULL,
      name TEXT NOT NULL,
      normalized_key TEXT,
      copy_suspect INTEGER DEFAULT 0,
      protected INTEGER DEFAULT 0,
      sha256 TEXT,
      FOREIGN KEY(group_id) REFERENCES duplicate_groups(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_dup_groups_scan ON duplicate_groups(scan_run_id, level);

    CREATE TABLE IF NOT EXISTS protect_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL UNIQUE,
      label TEXT,
      mode TEXT NOT NULL DEFAULT 'strong',
      created_at TEXT NOT NULL,
      note TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT
    );
  `);

  // Additive columns for DBs created in Phase 1 (before indexes that need them)
  const cols = database.prepare(`PRAGMA table_info(files)`).all().map((c) => c.name);
  if (!cols.includes('normalized_key')) {
    database.exec(`ALTER TABLE files ADD COLUMN normalized_key TEXT`);
  }
  if (!cols.includes('copy_suspect')) {
    database.exec(`ALTER TABLE files ADD COLUMN copy_suspect INTEGER DEFAULT 0`);
  }
  if (!cols.includes('sha256')) {
    database.exec(`ALTER TABLE files ADD COLUMN sha256 TEXT`);
  }
  if (!cols.includes('image_width')) {
    database.exec(`ALTER TABLE files ADD COLUMN image_width INTEGER`);
  }
  if (!cols.includes('image_height')) {
    database.exec(`ALTER TABLE files ADD COLUMN image_height INTEGER`);
  }
  if (!cols.includes('image_ahash')) {
    database.exec(`ALTER TABLE files ADD COLUMN image_ahash TEXT`);
  }
  if (!cols.includes('image_pixel_sha256')) {
    database.exec(`ALTER TABLE files ADD COLUMN image_pixel_sha256 TEXT`);
  }
  if (!cols.includes('image_color_bucket')) {
    database.exec(`ALTER TABLE files ADD COLUMN image_color_bucket TEXT`);
  }

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_files_norm ON files(scan_run_id, normalized_key);
    CREATE INDEX IF NOT EXISTS idx_files_sha ON files(scan_run_id, sha256);
    CREATE INDEX IF NOT EXISTS idx_files_ahash ON files(scan_run_id, image_ahash);
  `);

  database.exec(`
    CREATE TABLE IF NOT EXISTS scan_checkpoints (
      scan_run_id INTEGER PRIMARY KEY,
      phase TEXT NOT NULL,
      detail TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY(scan_run_id) REFERENCES scan_runs(id) ON DELETE CASCADE
    );
  `);

  database
    .prepare(
      `INSERT INTO meta(key, value) VALUES(?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    )
    .run('schema_version', '5');
  database
    .prepare(
      `INSERT INTO meta(key, value) VALUES(?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    )
    .run('phase', config.phase);
}

/** Persist scan phase checkpoint (GOAL 04-C). */
export function setScanCheckpoint(scanRunId, detail = {}) {
  if (!scanRunId) return;
  const phase = detail.phase || 'unknown';
  getDb()
    .prepare(
      `INSERT INTO scan_checkpoints(scan_run_id, phase, detail, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(scan_run_id) DO UPDATE SET
         phase=excluded.phase,
         detail=excluded.detail,
         updated_at=excluded.updated_at`,
    )
    .run(
      scanRunId,
      phase,
      JSON.stringify(detail),
      new Date().toISOString(),
    );
}

export function getScanCheckpoint(scanRunId) {
  return getDb()
    .prepare(`SELECT * FROM scan_checkpoints WHERE scan_run_id = ?`)
    .get(scanRunId);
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

export function getScanSummary(scanRunId) {
  return getDb().prepare(`SELECT * FROM scan_runs WHERE id = ?`).get(scanRunId);
}

export function listRecentFiles(scanRunId, limit = 50) {
  return getDb()
    .prepare(
      `SELECT path, name, is_dir, logical_size, on_disk_size, locality, error,
              normalized_key, copy_suspect, sha256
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

/** Close DB — used by tests */
export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}
