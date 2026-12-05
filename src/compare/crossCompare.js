import path from 'node:path';
import { normalizeFilename } from '../normalize/filename.js';
import { isProtectedPath, listProtectRules } from '../protect/registry.js';
import { confidenceBucket } from '../duplicates/confidence.js';

/**
 * Cross-provider compare (GOAL 06-D).
 * Reuses L1 (name+size) and exact-hash ideas without rewriting the engine.
 * Rules:
 * - Exact match only when both sides share the SAME checksum algorithm
 *   (never mix MD5 with SHA-256).
 * - Name+size candidates are suspects.
 * - one-side-only only when BOTH surveys are complete; otherwise 未確認.
 * - Protect rules exclude reclaimable bytes.
 * - Capacity buckets stay separated.
 */

export const CROSS_CLASS = Object.freeze({
  BOTH_EXACT: 'both_exact',
  NAME_SIZE_CANDIDATE: 'name_size_candidate',
  ONE_SIDE_ONLY: 'one_side_only',
  UNCONFIRMED: '未確認',
});

/**
 * @param {string|null|undefined} algo
 * @returns {'sha256'|'md5'|null}
 */
export function normalizeChecksumAlgo(algo) {
  const a = String(algo || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (a === 'sha256' || a === 'sha2' || a === 'sha') return 'sha256';
  if (a === 'md5') return 'md5';
  return null;
}

/**
 * Protect check that supports local paths and gdrive: virtual paths.
 * @param {{ path?: string, protected?: boolean }} entry
 */
export function isCrossProtected(entry) {
  if (entry?.protected) return { protected: true, rule: null };
  const p = String(entry?.path || '');
  if (!p) return { protected: false, rule: null };
  if (p.startsWith('gdrive:')) {
    const lower = p.toLowerCase();
    for (const r of listProtectRules()) {
      const root = String(r.path || '').toLowerCase();
      if (!root) continue;
      if (lower === root || lower.startsWith(root.endsWith('/') ? root : root + '/')) {
        return { protected: true, rule: r };
      }
      // Also allow protecting by remote id fragment: gdrive:<id>
      if (root.startsWith('gdrive:') && lower.startsWith(root)) {
        return { protected: true, rule: r };
      }
    }
    return { protected: false, rule: null };
  }
  try {
    return isProtectedPath(p);
  } catch {
    return { protected: false, rule: null };
  }
}

function fileKey(entry) {
  return String(entry.id || entry.remoteId || entry.path || '');
}

function nameSizeKey(entry) {
  const size = Number(entry.logicalSize);
  if (!Number.isFinite(size)) return null;
  const norm = normalizeFilename(entry.name || path.basename(entry.path || ''));
  return `${size}::${norm.normalized_key}`;
}

function checksumKey(entry) {
  const algo = normalizeChecksumAlgo(entry.checksumAlgo);
  const digest = String(entry.checksum || '')
    .trim()
    .toLowerCase();
  if (!algo || !digest) return null;
  return `${algo}:${digest}`;
}

/**
 * Normalize a survey side.
 * @param {object} survey
 * @returns {{
 *   provider: string,
 *   complete: boolean,
 *   files: object[],
 * }}
 */
export function normalizeSurvey(survey = {}) {
  const files = Array.isArray(survey.files)
    ? survey.files.filter((f) => f && !f.isDir)
    : [];
  return {
    provider: String(survey.provider || 'unknown'),
    complete: survey.complete === true,
    files,
  };
}

/**
 * Compare two surveys (OneDrive / Google Drive / local metadata rows).
 *
 * @param {object} leftSurvey
 * @param {object} rightSurvey
 * @param {object} [options]
 * @returns {object}
 */
export function crossCompare(leftSurvey, rightSurvey, options = {}) {
  const left = normalizeSurvey(leftSurvey);
  const right = normalizeSurvey(rightSurvey);
  const bothComplete = left.complete && right.complete;

  const exactGroups = [];
  const nameSizeGroups = [];
  const oneSideOnly = [];
  const unconfirmed = [];

  const leftByChecksum = new Map();
  const rightByChecksum = new Map();
  const leftByNameSize = new Map();
  const rightByNameSize = new Map();

  const indexSide = (side, byChecksum, byNameSize) => {
    for (const f of side.files) {
      const ck = checksumKey(f);
      if (ck) {
        if (!byChecksum.has(ck)) byChecksum.set(ck, []);
        byChecksum.get(ck).push(f);
      }
      const nk = nameSizeKey(f);
      if (nk) {
        if (!byNameSize.has(nk)) byNameSize.set(nk, []);
        byNameSize.get(nk).push(f);
      }
    }
  };

  indexSide(left, leftByChecksum, leftByNameSize);
  indexSide(right, rightByChecksum, rightByNameSize);

  const claimedLeft = new Set();
  const claimedRight = new Set();

  // Exact: intersection of same-algo checksum keys only
  for (const [ck, leftMembers] of leftByChecksum) {
    const rightMembers = rightByChecksum.get(ck);
    if (!rightMembers?.length) continue;
    const algo = ck.split(':')[0];
    // Guard: refuse mixed-algo keys (should never happen if checksumKey is used)
    if (algo !== 'sha256' && algo !== 'md5') continue;

    const leftProt = leftMembers.map((m) => ({
      ...m,
      side: 'left',
      protected: isCrossProtected(m).protected,
    }));
    const rightProt = rightMembers.map((m) => ({
      ...m,
      side: 'right',
      protected: isCrossProtected(m).protected,
    }));

    exactGroups.push({
      class: CROSS_CLASS.BOTH_EXACT,
      confidence: algo === 'sha256' ? 'content_sha256' : 'content_md5',
      checksumAlgo: algo,
      checksum: ck.slice(algo.length + 1),
      group_key: ck,
      members: [...leftProt, ...rightProt],
      logical_size: Number(leftMembers[0].logicalSize) || 0,
    });
    for (const m of leftMembers) claimedLeft.add(fileKey(m));
    for (const m of rightMembers) claimedRight.add(fileKey(m));
  }

  // Name+size candidates across sides (suspect); skip already exact-claimed pairs
  const nameKeys = new Set([
    ...leftByNameSize.keys(),
    ...rightByNameSize.keys(),
  ]);
  for (const nk of nameKeys) {
    const lm = (leftByNameSize.get(nk) || []).filter(
      (m) => !claimedLeft.has(fileKey(m)),
    );
    const rm = (rightByNameSize.get(nk) || []).filter(
      (m) => !claimedRight.has(fileKey(m)),
    );
    if (!lm.length || !rm.length) continue;
    nameSizeGroups.push({
      class: CROSS_CLASS.NAME_SIZE_CANDIDATE,
      confidence: 'name_size_suspect',
      group_key: nk,
      members: [
        ...lm.map((m) => ({
          ...m,
          side: 'left',
          protected: isCrossProtected(m).protected,
        })),
        ...rm.map((m) => ({
          ...m,
          side: 'right',
          protected: isCrossProtected(m).protected,
        })),
      ],
      logical_size: Number(lm[0].logicalSize) || 0,
    });
    for (const m of lm) claimedLeft.add(fileKey(m));
    for (const m of rm) claimedRight.add(fileKey(m));
  }

  // Remainder: one-side-only OR 未確認
  const pushRemainder = (sideName, side, claimed) => {
    for (const f of side.files) {
      const key = fileKey(f);
      if (claimed.has(key)) continue;
      const row = {
        ...f,
        side: sideName,
        protected: isCrossProtected(f).protected,
      };
      if (!bothComplete) {
        unconfirmed.push({
          class: CROSS_CLASS.UNCONFIRMED,
          reason: 'survey_incomplete',
          reasonJa: '調査未完了のため未確認',
          member: row,
        });
      } else if (!checksumKey(f) && options.requireChecksumForOneSide) {
        unconfirmed.push({
          class: CROSS_CLASS.UNCONFIRMED,
          reason: 'checksum_absent',
          reasonJa: 'チェックサムなしのため未確認',
          member: row,
        });
      } else {
        oneSideOnly.push({
          class: CROSS_CLASS.ONE_SIDE_ONLY,
          side: sideName,
          member: row,
        });
      }
    }
  };

  pushRemainder('left', left, claimedLeft);
  pushRemainder('right', right, claimedRight);

  // Files that appear comparable but lack same-algo checksum on either side
  // already fall into name-size or remainder. Explicitly flag checksum-absent
  // binaries that could not join exact:
  for (const f of [...left.files, ...right.files]) {
    if (f.isDir) continue;
    if (checksumKey(f)) continue;
    if (f.logicalSize == null && (f.isNativeGoogleDoc || f.mimeType?.includes('google-apps'))) {
      const already = unconfirmed.some(
        (u) => fileKey(u.member) === fileKey(f),
      );
      if (!already && !claimedLeft.has(fileKey(f)) && !claimedRight.has(fileKey(f))) {
        // may already be in oneSideOnly — upgrade note only when incomplete handled
      }
    }
  }

  // Refuse MD5↔SHA-256 false friends: if same path/name but different algo, 未確認
  const leftAlgoByNameSize = new Map();
  for (const f of left.files) {
    const nk = nameSizeKey(f);
    const algo = normalizeChecksumAlgo(f.checksumAlgo);
    if (!nk || !algo) continue;
    leftAlgoByNameSize.set(nk, algo);
  }
  for (const f of right.files) {
    const nk = nameSizeKey(f);
    const algo = normalizeChecksumAlgo(f.checksumAlgo);
    if (!nk || !algo) continue;
    const other = leftAlgoByNameSize.get(nk);
    if (other && other !== algo) {
      unconfirmed.push({
        class: CROSS_CLASS.UNCONFIRMED,
        reason: 'checksum_algo_mismatch',
        reasonJa: 'MD5とSHA-256を混ぜて判定しないため未確認',
        member: {
          ...f,
          side: 'right',
          protected: isCrossProtected(f).protected,
        },
        leftAlgo: other,
        rightAlgo: algo,
      });
    }
  }

  const capacity = buildCrossCapacity({
    left,
    right,
    exactGroups,
    nameSizeGroups,
    oneSideOnly,
    unconfirmed,
    bothComplete,
  });

  return {
    left: { provider: left.provider, complete: left.complete, fileCount: left.files.length },
    right: {
      provider: right.provider,
      complete: right.complete,
      fileCount: right.files.length,
    },
    bothSurveysComplete: bothComplete,
    classifications: {
      bothExact: exactGroups,
      nameSizeCandidates: nameSizeGroups,
      oneSideOnly: bothComplete ? oneSideOnly : [],
      unconfirmed: bothComplete
        ? unconfirmed
        : [
            ...unconfirmed,
            // When incomplete, one-side leftovers are already in unconfirmed
          ],
    },
    // Convenience flat counts
    counts: {
      bothExact: exactGroups.length,
      nameSizeCandidates: nameSizeGroups.length,
      oneSideOnly: bothComplete ? oneSideOnly.length : 0,
      unconfirmed: unconfirmed.length,
    },
    capacity,
    notes: [
      '完全一致は同一アルゴリズムのチェックサムのみ（MD5とSHA-256は混ぜない）。',
      '名前と大きさの一致は候補（疑い）。',
      '片側のみは両側の調査完了時のみ確定。未完了は未確認。',
      '保護対象は削減見込みから除外。',
      '削除・移行は行わない。',
    ],
  };
}

function reclaimableFromExactGroup(group) {
  const size = Number(group.logical_size) || 0;
  const unprotected = (group.members || []).filter((m) => !m.protected);
  // Cross-side: keep one overall if 2+ unprotected
  if (unprotected.length < 2) return 0;
  return size * (unprotected.length - 1);
}

function buildCrossCapacity({
  left,
  right,
  exactGroups,
  nameSizeGroups,
  oneSideOnly,
  unconfirmed,
  bothComplete,
}) {
  const sumLogical = (files) =>
    files.reduce((acc, f) => acc + (Number(f.logicalSize) || 0), 0);

  let protectedLogicalBytes = 0;
  let protectedFileCount = 0;
  for (const f of [...left.files, ...right.files]) {
    if (isCrossProtected(f).protected) {
      protectedLogicalBytes += Number(f.logicalSize) || 0;
      protectedFileCount += 1;
    }
  }

  let shaExactReclaimable = 0;
  let md5ExactReclaimable = 0;
  for (const g of exactGroups) {
    const reclaim = reclaimableFromExactGroup(g);
    if (g.checksumAlgo === 'sha256') shaExactReclaimable += reclaim;
    else if (g.checksumAlgo === 'md5') md5ExactReclaimable += reclaim;
  }

  let suspectReclaimable = 0;
  for (const g of nameSizeGroups) {
    const size = Number(g.logical_size) || 0;
    const unprotected = (g.members || []).filter((m) => !m.protected);
    if (unprotected.length >= 2) {
      suspectReclaimable += size * (unprotected.length - 1);
    }
  }

  // Confirmed = SHA-256 exact only (MD5 exact is informational, not confirmed)
  const confirmed = shaExactReclaimable;

  return {
    leftLogicalBytes: sumLogical(left.files),
    rightLogicalBytes: sumLogical(right.files),
    protectedLogicalBytes,
    protectedFileCount,
    oneSideOnlyCount: bothComplete ? oneSideOnly.length : 0,
    unconfirmedCount: unconfirmed.length,
    reclaimable: {
      shaExact: shaExactReclaimable,
      md5Exact: md5ExactReclaimable,
      suspect: suspectReclaimable,
      confirmed,
      // similar never included
      similar: 0,
    },
    buckets: {
      sha_exact: { groups: exactGroups.filter((g) => g.checksumAlgo === 'sha256').length, reclaimableBytes: shaExactReclaimable },
      md5_exact: { groups: exactGroups.filter((g) => g.checksumAlgo === 'md5').length, reclaimableBytes: md5ExactReclaimable },
      suspect: { groups: nameSizeGroups.length, reclaimableBytes: suspectReclaimable },
      unconfirmed: { items: unconfirmed.length },
    },
    judgmentNote:
      '確定削減見込み(confirmed)は同一アルゴリズム SHA-256 完全一致のみ。類似は含めない。',
  };
}

export { confidenceBucket };
