import { getDb, audit } from '../db.js';
import { analyzeImageFile, imageAnalysisAllowedForPath } from '../image/analyze.js';
import { hammingHex64 } from '../image/ahash.js';
import { isProtectedPath } from '../protect/registry.js';
import { reclaimableBytesForGroup } from './confidence.js';

/** Default Hamming distance threshold for 64-bit aHash (similar cluster). */
export const DEFAULT_AHASH_THRESHOLD = 5;

/** Max relative dimension difference for similar (not exact) matches. */
export const DEFAULT_DIM_TOLERANCE = 0.1;

function dimsCompatible(a, b, tolerance) {
  if (!a.width || !a.height || !b.width || !b.height) return false;
  const wr = Math.abs(a.width - b.width) / Math.max(a.width, b.width);
  const hr = Math.abs(a.height - b.height) / Math.max(a.height, b.height);
  return wr <= tolerance && hr <= tolerance;
}

/**
 * Analyze images under testdata for a scan, store fingerprints, build L4 groups.
 * - Exact pixel SHA match → confidence "image_exact" (union-find OK)
 * - aHash similar → "image_similar" as **pairwise only** (no similar chaining)
 * - Alpha / EXIF-limited images skipped for similar (exact still allowed if pixels match)
 */
export async function buildImageSimilarGroups(scanRunId, options = {}) {
  const threshold = Number(options.threshold ?? DEFAULT_AHASH_THRESHOLD);
  const dimTol = Number(options.dimTolerance ?? DEFAULT_DIM_TOLERANCE);
  const db = getDb();
  const files = db
    .prepare(
      `SELECT id, path, name, logical_size, locality, is_dir
       FROM files
       WHERE scan_run_id = ? AND is_dir = 0 AND locality = 'local'`,
    )
    .all(scanRunId);

  const eligible = files.filter((f) => imageAnalysisAllowedForPath(f.path));
  const analyzed = [];
  let decodeFailed = 0;
  let alphaSkippedSimilar = 0;
  for (const f of eligible) {
    let info;
    try {
      info = await analyzeImageFile(f.path);
    } catch {
      decodeFailed += 1;
      continue;
    }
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
    if (info.skipSimilar) alphaSkippedSimilar += 1;
  }

  // Exact pixel matches: union-find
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
      }
    }
  }

  const exactClusters = new Map();
  for (const f of analyzed) {
    const root = find(f.id);
    if (!exactClusters.has(root)) exactClusters.set(root, []);
    exactClusters.get(root).push(f);
  }

  // Similar: pairwise only — never transitively chain A~B~C
  const similarPairs = [];

  for (let i = 0; i < analyzed.length; i++) {
    for (let j = i + 1; j < analyzed.length; j++) {
      const a = analyzed[i];
      const b = analyzed[j];
      if (a.pixelSha256 === b.pixelSha256) continue;
      if (a.skipSimilar || b.skipSimilar) continue;
      if (
        a.colorBucket === b.colorBucket &&
        dimsCompatible(a, b, dimTol) &&
        hammingHex64(a.ahash, b.ahash) <= threshold
      ) {
        similarPairs.push([a, b]);
      }
    }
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

    const writeGroup = (members, confidence, key) => {
      if (members.length < 2) return;
      const size = Number(members[0].logical_size) || 0;
      const memberRows = members.map((m) => {
        const prot = isProtectedPath(m.path);
        return {
          ...m,
          protected: prot.protected ? 1 : 0,
        };
      });
      const potential = reclaimableBytesForGroup(
        { logical_size: size },
        memberRows,
      );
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
      for (const m of memberRows) {
        insertMember.run(
          groupId,
          m.id,
          m.path,
          m.name,
          m.protected,
          m.pixelSha256,
        );
      }
      groupCount += 1;
    };

    for (const members of exactClusters.values()) {
      if (members.length < 2) continue;
      writeGroup(
        members,
        'image_exact',
        `pix:${members[0].pixelSha256}`,
      );
    }

    for (const [a, b] of similarPairs) {
      writeGroup(
        [a, b],
        'image_similar',
        `pair:${[a.id, b.id].sort((x, y) => x - y).join('-')}`,
      );
    }

    db.exec('COMMIT');
    const skipped = files.length - analyzed.length;
    audit('l4_image_build', {
      scanRunId,
      groupCount,
      analyzed: analyzed.length,
      skipped,
      decodeFailed,
      alphaSkippedSimilar,
      threshold,
      dimTol,
      noSimilarChaining: true,
    });
    return {
      groupCount,
      analyzed: analyzed.length,
      skipped,
      decodeFailed,
      alphaSkippedSimilar,
      threshold,
      dimTol,
      noSimilarChaining: true,
    };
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
