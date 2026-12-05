import fs from 'node:fs';
import { getDb, audit } from '../db.js';
import { analyzeImageFile, imageAnalysisAllowedForPath } from '../image/analyze.js';
import { hammingHex64 } from '../image/ahash.js';
import { isProtectedPath } from '../protect/registry.js';
import { reclaimableBytesForGroup } from './confidence.js';

/** Default Hamming distance threshold for 64-bit aHash (similar cluster). */
export const DEFAULT_AHASH_THRESHOLD = 5;

/** Max relative dimension difference for similar (not exact) matches. */
export const DEFAULT_DIM_TOLERANCE = 0.1;

/** Max neighbors compared per image after coarse index (GOAL 04-B). */
export const DEFAULT_NEIGHBOR_LIMIT = 32;

/** Coarse aHash prefix bits for indexing (hex chars). */
const AHASH_PREFIX_CHARS = 4;

function dimsCompatible(a, b, tolerance) {
  if (!a.width || !a.height || !b.width || !b.height) return false;
  const wr = Math.abs(a.width - b.width) / Math.max(a.width, b.width);
  const hr = Math.abs(a.height - b.height) / Math.max(a.height, b.height);
  return wr <= tolerance && hr <= tolerance;
}

function indexKey(f) {
  const prefix = String(f.ahash || '').slice(0, AHASH_PREFIX_CHARS);
  return `${f.colorBucket || '000'}|${prefix}`;
}

/**
 * Modest index expansion (GOAL 05-B): same color bucket + aHash prefix
 * and ±1 on the last prefix nibble so near-boundary hashes are not missed.
 */
function neighborIndexKeys(f) {
  const color = f.colorBucket || '000';
  const prefix = String(f.ahash || '')
    .slice(0, AHASH_PREFIX_CHARS)
    .toLowerCase();
  if (prefix.length < AHASH_PREFIX_CHARS) {
    return [`${color}|${prefix}`];
  }
  const keys = new Set([`${color}|${prefix}`]);
  const last = parseInt(prefix.slice(-1), 16);
  if (!Number.isNaN(last)) {
    if (last > 0) {
      keys.add(
        `${color}|${prefix.slice(0, -1)}${(last - 1).toString(16)}`,
      );
    }
    if (last < 15) {
      keys.add(
        `${color}|${prefix.slice(0, -1)}${(last + 1).toString(16)}`,
      );
    }
  }
  return [...keys];
}

/**
 * Analyze images, store fingerprints, build L4 groups (GOAL 04-B/C).
 * - Exact pixel SHA: Map bucket (no O(n²) pair decode)
 * - Similar: aHash + color bucket index with neighbor limit (no full O(n²))
 * - Similar pairs only (no chaining)
 */
export async function buildImageSimilarGroups(scanRunId, options = {}) {
  const threshold = Number(options.threshold ?? DEFAULT_AHASH_THRESHOLD);
  const dimTol = Number(options.dimTolerance ?? DEFAULT_DIM_TOLERANCE);
  const neighborLimit = Number(
    options.neighborLimit ?? DEFAULT_NEIGHBOR_LIMIT,
  );
  const shouldCancel = options.shouldCancel || (() => false);
  const onProgress = options.onProgress || null;
  const useCache = options.useCache !== false;
  const db = getDb();
  const files = db
    .prepare(
      `SELECT id, path, name, logical_size, locality, is_dir, mtime_ms,
              image_width, image_height, image_ahash, image_pixel_sha256, image_color_bucket
       FROM files
       WHERE scan_run_id = ? AND is_dir = 0 AND locality = 'local'`,
    )
    .all(scanRunId);

  const eligible = files.filter((f) => imageAnalysisAllowedForPath(f.path));
  const analyzed = [];
  let decodeFailed = 0;
  let alphaSkippedSimilar = 0;
  let cacheHits = 0;
  let decoded = 0;
  let cancelled = false;
  let uncomparedPairs = 0;

  const cacheStmt = useCache
    ? db.prepare(
        `SELECT image_width, image_height, image_ahash, image_pixel_sha256, image_color_bucket
         FROM files
         WHERE path = ? AND logical_size = ? AND mtime_ms = ?
           AND image_pixel_sha256 IS NOT NULL AND scan_run_id != ?
         ORDER BY id DESC LIMIT 1`,
      )
    : null;

  const pendingUpdates = [];
  const flushUpdates = () => {
    if (!pendingUpdates.length) return;
    const upd = db.prepare(
      `UPDATE files SET
         image_width = ?, image_height = ?, image_ahash = ?,
         image_pixel_sha256 = ?, image_color_bucket = ?
       WHERE id = ?`,
    );
    db.exec('BEGIN');
    try {
      for (const u of pendingUpdates) {
        upd.run(
          u.width,
          u.height,
          u.ahash,
          u.pixelSha256,
          u.colorBucket,
          u.id,
        );
      }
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
    let info = null;

    if (
      f.image_pixel_sha256 &&
      f.image_ahash &&
      f.image_width != null &&
      f.image_height != null
    ) {
      info = {
        width: f.image_width,
        height: f.image_height,
        ahash: f.image_ahash,
        pixelSha256: f.image_pixel_sha256,
        colorBucket: f.image_color_bucket,
        skipSimilar: false,
      };
      cacheHits += 1;
    } else if (cacheStmt) {
      const hit = cacheStmt.get(
        f.path,
        f.logical_size,
        f.mtime_ms,
        scanRunId,
      );
      if (hit?.image_pixel_sha256) {
        info = {
          width: hit.image_width,
          height: hit.image_height,
          ahash: hit.image_ahash,
          pixelSha256: hit.image_pixel_sha256,
          colorBucket: hit.image_color_bucket,
          skipSimilar: false,
        };
        cacheHits += 1;
      }
    }

    if (!info) {
      try {
        if (fs.existsSync(f.path)) {
          info = await analyzeImageFile(f.path);
          decoded += 1;
        } else {
          decodeFailed += 1;
          continue;
        }
      } catch {
        decodeFailed += 1;
        continue;
      }
    }

    analyzed.push({ ...f, ...info });
    pendingUpdates.push({ id: f.id, ...info });
    if (info.skipSimilar) alphaSkippedSimilar += 1;
    if (pendingUpdates.length >= 32) flushUpdates();
    if (onProgress && (i + 1) % 10 === 0) {
      onProgress({
        phase: 'image',
        done: i + 1,
        total: eligible.length,
        message: `写真の特徴を調べています… (${i + 1}/${eligible.length})`,
      });
    }
  }
  flushUpdates();

  if (cancelled) {
    audit('l4_cancelled', { scanRunId, analyzed: analyzed.length, decoded });
    const err = new Error('キャンセルしました');
    err.code = 'CANCELLED';
    throw err;
  }

  // Exact pixel matches via Map (not O(n²) pairs)
  const exactByPixel = new Map();
  for (const f of analyzed) {
    const key = f.pixelSha256;
    if (!key) continue;
    if (!exactByPixel.has(key)) exactByPixel.set(key, []);
    exactByPixel.get(key).push(f);
  }

  // Similar: indexed by colorBucket + aHash prefix, neighbor-limited
  const index = new Map();
  for (const f of analyzed) {
    if (f.skipSimilar || !f.ahash) continue;
    const key = indexKey(f);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(f);
  }

  const similarPairs = [];
  const seenPair = new Set();

  for (const f of analyzed) {
    if (shouldCancel()) {
      cancelled = true;
      break;
    }
    if (f.skipSimilar || !f.ahash) continue;
    // Gather candidates from primary + adjacent prefix buckets (deduped).
    const candMap = new Map();
    for (const key of neighborIndexKeys(f)) {
      for (const other of index.get(key) || []) {
        if (other.id <= f.id) continue;
        if (other.pixelSha256 === f.pixelSha256) continue;
        if (other.skipSimilar || !other.ahash) continue;
        if (!candMap.has(other.id)) candMap.set(other.id, other);
      }
    }
    // Prefer nearer aHash neighbors before applying the limit.
    const candidates = [...candMap.values()].sort(
      (a, b) =>
        hammingHex64(f.ahash, a.ahash) - hammingHex64(f.ahash, b.ahash),
    );
    let compared = 0;
    for (const other of candidates) {
      if (compared >= neighborLimit) {
        uncomparedPairs += candidates.length - compared;
        break;
      }
      compared += 1;
      if (!dimsCompatible(f, other, dimTol)) continue;
      if (hammingHex64(f.ahash, other.ahash) <= threshold) {
        const pairKey = `${f.id}:${other.id}`;
        if (seenPair.has(pairKey)) continue;
        seenPair.add(pairKey);
        similarPairs.push([f, other]);
      }
    }
  }

  if (cancelled) {
    const err = new Error('キャンセルしました');
    err.code = 'CANCELLED';
    throw err;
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

    for (const [pix, members] of exactByPixel) {
      if (members.length < 2) continue;
      writeGroup(members, 'image_exact', `pix:${pix}`);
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
    const stats = {
      scanRunId,
      groupCount,
      analyzed: analyzed.length,
      decoded,
      cacheHits,
      skipped,
      decodeFailed,
      alphaSkippedSimilar,
      threshold,
      dimTol,
      neighborLimit,
      uncomparedPairs,
      noSimilarChaining: true,
      indexedSimilar: true,
      adjacentPrefixProbe: true,
    };
    audit('l4_image_build', stats);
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

export function listImageSimilarGroups(scanRunId, limit = 100, offset = 0) {
  const db = getDb();
  const groups = db
    .prepare(
      `SELECT * FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L4'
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

/**
 * List L4 groups with optional Mode-D reference filter BEFORE paging
 * (fixes "filter after first 30" bug).
 */
export function listImageSimilarGroupsFiltered(
  scanRunId,
  { limit = 100, offset = 0, referencePath = null, confidence = null } = {},
) {
  const db = getDb();
  let groups = db
    .prepare(
      `SELECT * FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L4'
       ORDER BY potential_bytes DESC, member_count DESC`,
    )
    .all(scanRunId);
  const membersStmt = db.prepare(
    `SELECT * FROM duplicate_members WHERE group_id = ? ORDER BY id`,
  );
  let mapped = groups.map((g) => ({
    ...g,
    members: membersStmt.all(g.id),
  }));
  if (confidence) {
    mapped = mapped.filter((g) => g.confidence === confidence);
  }
  if (referencePath) {
    const ref = String(referencePath).toLowerCase();
    mapped = mapped.filter((g) =>
      (g.members || []).some((m) => String(m.path).toLowerCase() === ref),
    );
  }
  const total = mapped.length;
  return {
    total,
    groups: mapped.slice(offset, offset + limit),
  };
}

export function countImageSimilarGroups(scanRunId) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM duplicate_groups
       WHERE scan_run_id = ? AND level = 'L4'`,
    )
    .get(scanRunId);
  return Number(row?.n) || 0;
}
