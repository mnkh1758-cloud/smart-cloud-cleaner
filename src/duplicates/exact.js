import { getDb, audit } from '../db.js';
import { sha256File, sha256AllowedForPath } from '../hash/sha256.js';
import { isProtectedPath } from '../protect/registry.js';

/**
 * Compute SHA-256 only for files under testdata (hard gate).
 * Then group exact matches as L3.
 */
export async function buildExactHashGroups(scanRunId) {
  const db = getDb();
  const files = db
    .prepare(
      `SELECT id, path, name, logical_size, locality, is_dir
       FROM files
       WHERE scan_run_id = ? AND is_dir = 0 AND locality = 'local'`,
    )
    .all(scanRunId);

  const eligible = files.filter((f) => sha256AllowedForPath(f.path));
  const skipped = files.length - eligible.length;

  const hashed = [];
  for (const f of eligible) {
    const digest = await sha256File(f.path);
    hashed.push({ ...f, sha256: digest });
    db.prepare(`UPDATE files SET sha256 = ? WHERE id = ?`).run(digest, f.id);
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
    audit('l3_build', { scanRunId, groupCount, hashed: hashed.length, skipped });
    return { groupCount, hashed: hashed.length, skipped };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function listExactGroups(scanRunId, limit = 100) {
  const db = getDb();
  const groups = db
    .prepare(
      `SELECT * FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L3'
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
