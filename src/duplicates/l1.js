import { getDb, audit } from '../db.js';
import { normalizeFilename } from '../normalize/filename.js';
import { isProtectedPath } from '../protect/registry.js';

/**
 * Build L1 duplicate candidates: same logical size + normalized filename.
 * Metadata only — no content read.
 */
export function buildL1Groups(scanRunId) {
  const db = getDb();
  const files = db
    .prepare(
      `SELECT id, path, name, logical_size, locality, is_dir, mtime_ms
       FROM files
       WHERE scan_run_id = ? AND is_dir = 0 AND locality = 'local'
         AND logical_size IS NOT NULL`,
    )
    .all(scanRunId);

  const buckets = new Map();
  for (const f of files) {
    const norm = normalizeFilename(f.name);
    const key = `${Number(f.logical_size)}::${norm.normalized_key}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ ...f, norm });
  }

  db.exec('BEGIN');
  try {
    db.prepare(`DELETE FROM duplicate_members WHERE group_id IN (
      SELECT id FROM duplicate_groups WHERE scan_run_id = ? AND level = 'L1'
    )`).run(scanRunId);
    db.prepare(
      `DELETE FROM duplicate_groups WHERE scan_run_id = ? AND level = 'L1'`,
    ).run(scanRunId);

    const insertGroup = db.prepare(
      `INSERT INTO duplicate_groups(
        scan_run_id, level, group_key, member_count, logical_size,
        potential_bytes, confidence, created_at
      ) VALUES (?, 'L1', ?, ?, ?, ?, 'suspect', ?)`,
    );
    const insertMember = db.prepare(
      `INSERT INTO duplicate_members(
        group_id, file_id, path, name, normalized_key, copy_suspect, protected, sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    );

    let groupCount = 0;
    for (const [key, members] of buckets) {
      if (members.length < 2) continue;
      const size = Number(members[0].logical_size) || 0;
      const potential = size * (members.length - 1);
      const g = insertGroup.run(
        scanRunId,
        key,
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
          m.norm.normalized_key,
          m.norm.copy_suspect ? 1 : 0,
          prot.protected ? 1 : 0,
        );
      }
      groupCount += 1;
    }
    db.exec('COMMIT');
    audit('l1_build', { scanRunId, groupCount });
    return { groupCount, fileCount: files.length };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function listL1Groups(scanRunId, limit = 100) {
  const db = getDb();
  const groups = db
    .prepare(
      `SELECT * FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L1'
       ORDER BY potential_bytes DESC, member_count DESC
       LIMIT ?`,
    )
    .all(scanRunId, limit);
  const membersStmt = db.prepare(
    `SELECT * FROM duplicate_members WHERE group_id = ? ORDER BY id`,
  );
  return groups.map((g) => ({
    ...g,
    members: membersStmt.all(g.id),
  }));
}
