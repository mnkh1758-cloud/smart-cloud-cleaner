import { getDb, audit } from '../db.js';
import { analyzeImageFile, imageAnalysisAllowedForPath } from '../image/analyze.js';
import { hammingHex64 } from '../image/ahash.js';
import { isProtectedPath } from '../protect/registry.js';

/** Default Hamming distance threshold for 64-bit aHash (similar cluster). */
export const DEFAULT_AHASH_THRESHOLD = 5;

/**
 * Analyze BMP images under testdata for a scan, store fingerprints, build L4 groups.
 * - Exact pixel SHA match → confidence "image_exact"
 * - aHash hamming ≤ threshold → confidence "image_similar"
 */
export function buildImageSimilarGroups(scanRunId, options = {}) {
  const threshold = Number(options.threshold ?? DEFAULT_AHASH_THRESHOLD);
  const db = getDb();
  const files = db
    .prepare(
      `SELECT id, path, name, logical_size, locality, is_dir
       FROM files
       WHERE scan_run_id = ? AND is_dir = 0 AND locality = 'local'`,
    )
    .all(scanRunId);

  const eligible = files.filter((f) => imageAnalysisAllowedForPath(f.path));
  const skipped = files.length - eligible.length;
  const analyzed = [];

  for (const f of eligible) {
    const info = analyzeImageFile(f.path);
    analyzed.push({ ...f, ...info });
    db.prepare(
      `UPDATE files SET
         image_width = ?, image_height = ?, image_ahash = ?,
         image_pixel_sha256 = ?, image_color_bucket = ?
       WHERE id = ?`,
    ).run(
      info.width,
      info.height,
      info.ahash,
      info.pixelSha256,
      info.colorBucket,
      f.id,
    );
  }

  // Union-find over exact pixel OR similar aHash
  const parent = new Map();
  const find = (id) => {
    let p = parent.get(id) ?? id;
    while (p !== (parent.get(p) ?? p)) p = parent.get(p) ?? p;
    parent.set(id, p);
    return p;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const f of analyzed) parent.set(f.id, f.id);

  for (let i = 0; i < analyzed.length; i++) {
    for (let j = i + 1; j < analyzed.length; j++) {
      const a = analyzed[i];
      const b = analyzed[j];
      if (a.pixelSha256 === b.pixelSha256) {
        union(a.id, b.id);
        continue;
      }
      // Same coarse color + close aHash (avoids flat-hash collisions across hues)
      if (
        a.colorBucket === b.colorBucket &&
        hammingHex64(a.ahash, b.ahash) <= threshold
      ) {
        union(a.id, b.id);
      }
    }
  }

  const clusters = new Map();
  for (const f of analyzed) {
    const root = find(f.id);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(f);
  }

  db.exec('BEGIN');
  try {
    db.prepare(`DELETE FROM duplicate_members WHERE group_id IN (
      SELECT id FROM duplicate_groups WHERE scan_run_id = ? AND level = 'L4'
    )`).run(scanRunId);
    db.prepare(
      `DELETE FROM duplicate_groups WHERE scan_run_id = ? AND level = 'L4'`,
    ).run(scanRunId);

    const insertGroup = db.prepare(
      `INSERT INTO duplicate_groups(
        scan_run_id, level, group_key, member_count, logical_size,
        potential_bytes, confidence, created_at
      ) VALUES (?, 'L4', ?, ?, ?, ?, ?, ?)`,
    );
    const insertMember = db.prepare(
      `INSERT INTO duplicate_members(
        group_id, file_id, path, name, normalized_key, copy_suspect, protected, sha256
      ) VALUES (?, ?, ?, ?, NULL, 0, ?, ?)`,
    );

    let groupCount = 0;
    for (const members of clusters.values()) {
      if (members.length < 2) continue;
      const allExact = members.every(
        (m) => m.pixelSha256 === members[0].pixelSha256,
      );
      const confidence = allExact ? 'image_exact' : 'image_similar';
      const key = allExact
        ? `pix:${members[0].pixelSha256}`
        : `ahash:${members.map((m) => m.ahash).sort()[0]}`;
      const size = Number(members[0].logical_size) || 0;
      const potential = size * (members.length - 1);
      const g = insertGroup.run(
        scanRunId,
        key,
        members.length,
        size,
        potential,
        confidence,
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
          m.pixelSha256,
        );
      }
      groupCount += 1;
    }
    db.exec('COMMIT');
    audit('l4_image_build', {
      scanRunId,
      groupCount,
      analyzed: analyzed.length,
      skipped,
      threshold,
    });
    return { groupCount, analyzed: analyzed.length, skipped, threshold };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function listImageSimilarGroups(scanRunId, limit = 100) {
  const db = getDb();
  const groups = db
    .prepare(
      `SELECT * FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L4'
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
