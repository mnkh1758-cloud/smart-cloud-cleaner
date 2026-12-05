import fs from 'node:fs';
import { getDb, audit } from '../db.js';
import { sha256File, sha256AllowedForPath } from '../hash/sha256.js';
import { isProtectedPath } from '../protect/registry.js';

/**
 * SHA-256 exact groups (L3) with size-bucket prefilter (GOAL 04-B).
 * Only files whose logical_size appears 2+ times are hashed.
 * Batch SQLite updates; optional cancel + identity-stable cache reuse.
 */
export async function buildExactHashGroups(scanRunId, options = {}) {
  const shouldCancel = options.shouldCancel || (() => false);
  const onProgress = options.onProgress || null;
  const useCache = options.useCache !== false;
  const db = getDb();
  const files = db
    .prepare(
      `SELECT id, path, name, logical_size, locality, is_dir, mtime_ms, sha256
       FROM files
       WHERE scan_run_id = ? AND is_dir = 0 AND locality = 'local'`,
    )
    .all(scanRunId);

  const bySize = new Map();
  for (const f of files) {
    const size = Number(f.logical_size);
    if (!Number.isFinite(size)) continue;
    if (!bySize.has(size)) bySize.set(size, []);
    bySize.get(size).push(f);
  }

  const candidates = [];
  let singletonSkipped = 0;
  for (const [, members] of bySize) {
    if (members.length < 2) {
      singletonSkipped += members.length;
      continue;
    }
    candidates.push(...members);
  }

  const eligible = candidates.filter((f) => sha256AllowedForPath(f.path));
  const skippedGate = candidates.length - eligible.length;

  // Cache lookup: prior scans with same path+size+mtime
  const cacheStmt = useCache
    ? db.prepare(
        `SELECT sha256 FROM files
         WHERE path = ? AND logical_size = ? AND mtime_ms = ?
           AND sha256 IS NOT NULL AND scan_run_id != ?
         ORDER BY id DESC LIMIT 1`,
      )
    : null;

  const hashed = [];
  const pendingUpdates = [];
  let cacheHits = 0;
  let computed = 0;
  let cancelled = false;

  const flushUpdates = () => {
    if (!pendingUpdates.length) return;
    const upd = db.prepare(`UPDATE files SET sha256 = ? WHERE id = ?`);
    db.exec('BEGIN');
    try {
      for (const row of pendingUpdates) upd.run(row.sha256, row.id);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw err;
    }
    pendingUpdates.length = 0;
  };

  for (let i = 0; i < eligible.length; i++) {
    if (shouldCancel()) {
      cancelled = true;
      break;
    }
    const f = eligible[i];
    let digest = null;
    if (cacheStmt) {
      const hit = cacheStmt.get(
        f.path,
        f.logical_size,
        f.mtime_ms,
        scanRunId,
      );
      if (hit?.sha256) {
        digest = hit.sha256;
        cacheHits += 1;
      }
    }
    if (!digest && f.sha256) {
      // Same-scan identity already set
      digest = f.sha256;
      cacheHits += 1;
    }
    if (!digest) {
      // Soft identity check before read
      try {
        const st = fs.statSync(f.path);
        if (
          Number(st.size) !== Number(f.logical_size) ||
          (f.mtime_ms != null && Math.abs(st.mtimeMs - f.mtime_ms) > 1)
        ) {
          // Identity drifted — still hash current bytes but note
          audit('sha_identity_drift', { path: f.path, scanRunId });
        }
      } catch {
        /* missing — skip */
        continue;
      }
      digest = await sha256File(f.path);
      computed += 1;
    }
    hashed.push({ ...f, sha256: digest });
    pendingUpdates.push({ id: f.id, sha256: digest });
    if (pendingUpdates.length >= 64) flushUpdates();
    if (onProgress && (i + 1) % 25 === 0) {
      onProgress({
        phase: 'sha256',
        done: i + 1,
        total: eligible.length,
        message: `同じ大きさのファイルを照合中… (${i + 1}/${eligible.length})`,
      });
    }
  }
  flushUpdates();

  if (cancelled) {
    audit('l3_cancelled', {
      scanRunId,
      hashed: hashed.length,
      computed,
      cacheHits,
    });
    const err = new Error('キャンセルしました');
    err.code = 'CANCELLED';
    throw err;
  }

  const buckets = new Map();
  for (const f of hashed) {
    if (!buckets.has(f.sha256)) buckets.set(f.sha256, []);
    buckets.get(f.sha256).push(f);
  }

  db.exec('BEGIN');
  try {
    db.prepare(`DELETE FROM duplicate_members WHERE group_id IN (
      SELECT id FROM duplicate_groups WHERE scan_run_id = ? AND level = 'L3'
    )`).run(scanRunId);
    db.prepare(
      `DELETE FROM duplicate_groups WHERE scan_run_id = ? AND level = 'L3'`,
    ).run(scanRunId);

    const insertGroup = db.prepare(
      `INSERT INTO duplicate_groups(
        scan_run_id, level, group_key, member_count, logical_size,
        potential_bytes, confidence, created_at
      ) VALUES (?, 'L3', ?, ?, ?, ?, 'exact', ?)`,
    );
    const insertMember = db.prepare(
      `INSERT INTO duplicate_members(
        group_id, file_id, path, name, normalized_key, copy_suspect, protected, sha256
      ) VALUES (?, ?, ?, ?, NULL, 0, ?, ?)`,
    );

    let groupCount = 0;
    for (const [digest, members] of buckets) {
      if (members.length < 2) continue;
      const size = Number(members[0].logical_size) || 0;
      const potential = size * (members.length - 1);
      const g = insertGroup.run(
        scanRunId,
        digest,
        members.length,
        size,
        potential,
        new Date().toISOString(),
      );
      const groupId = Number(g.lastInsertRowid);
      for (const m of members) {
        const prot = isProtectedPath(m.path);
        insertMember.run(
          groupId,
          m.id,
          m.path,
          m.name,
          prot.protected ? 1 : 0,
          m.sha256,
        );
      }
      groupCount += 1;
    }
    db.exec('COMMIT');
    const stats = {
      scanRunId,
      groupCount,
      hashed: hashed.length,
      computed,
      cacheHits,
      singletonSkipped,
      skippedGate,
      sizeBuckets: [...bySize.values()].filter((m) => m.length >= 2).length,
      uncompared: singletonSkipped + skippedGate,
    };
    audit('l3_build', stats);
    return stats;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function listExactGroups(scanRunId, limit = 100, offset = 0) {
  const db = getDb();
  const groups = db
    .prepare(
      `SELECT * FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L3'
       ORDER BY potential_bytes DESC, member_count DESC
       LIMIT ? OFFSET ?`,
    )
    .all(scanRunId, limit, offset);
  const membersStmt = db.prepare(
    `SELECT * FROM duplicate_members WHERE group_id = ? ORDER BY id`,
  );
  return groups.map((g) => ({
    ...g,
    members: membersStmt.all(g.id),
  }));
}

export function countExactGroups(scanRunId) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L3'`,
    )
    .get(scanRunId);
  return Number(row?.n) || 0;
}
