import path from 'node:path';
import { normalizeFilename } from '../normalize/filename.js';
import { isProtectedPath, listProtectRules } from '../protect/registry.js';
import { confidenceBucket } from '../duplicates/confidence.js';

/**
 * Cross-provider compare (GOAL 06 LIVE A/D).
 * Rules:
 * - both_exact: SHA-256 hex (64) + matching finite size only
 * - MD5 same-digest → candidate (never exact)
 * - Never guess SHA → SHA-256
 * - null size stays null (never coerce to 0)
 * - Native Docs / shortcuts stay separate
 * - Protect check failure → 保留 (held)
 * - Incomplete surveys → 未確認 (no one-side-only)
 */

export const CROSS_CLASS = Object.freeze({
  BOTH_EXACT: 'both_exact',
  NAME_SIZE_CANDIDATE: 'name_size_candidate',
  MD5_CANDIDATE: 'md5_candidate',
  ONE_SIDE_ONLY: 'one_side_only',
  NATIVE_OR_SHORTCUT: 'native_or_shortcut',
  HELD: '保留',
  UNCONFIRMED: '未確認',
});

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MD5_HEX_RE = /^[a-f0-9]{32}$/;

/**
 * @param {string|null|undefined} algo
 * @returns {'sha256'|'md5'|null}
 */
export function normalizeChecksumAlgo(algo) {
  const a = String(algo || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  // Do NOT map bare "sha" → sha256 (no hash-family guess).
  if (a === 'sha256' || a === 'sha2') return 'sha256';
  if (a === 'md5') return 'md5';
  return null;
}

/**
 * Finite logical size or null — never coerce null/NaN to 0.
 * @param {unknown} value
 * @returns {number|null}
 */
export function finiteSizeOrNull(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * True when entry is a native Google Doc/Sheet/… or a Drive shortcut.
 */
export function isNativeOrShortcut(entry) {
  if (!entry) return false;
  if (entry.isNativeGoogleDoc === true || entry.isShortcut === true) return true;
  const mime = String(entry.mimeType || '');
  if (!mime) return false;
  if (mime === 'application/vnd.google-apps.shortcut') return true;
  if (
    mime.startsWith('application/vnd.google-apps.') &&
    mime !== 'application/vnd.google-apps.folder'
  ) {
    return true;
  }
  return false;
}

/** Optional override for tests (simulate protect subsystem failure). */
let protectRulesReader = null;

/** @param {null|(() => object[])} fn */
export function setProtectRulesReaderForTests(fn) {
  protectRulesReader = fn;
}

function readProtectRules() {
  return typeof protectRulesReader === 'function'
    ? protectRulesReader()
    : listProtectRules();
}

/**
 * Protect check that supports local paths and gdrive: virtual paths.
 * On failure → 保留 (held/protected) — never treat as unprotected.
 * @param {{ path?: string, protected?: boolean, held?: boolean }} entry
 */
export function isCrossProtected(entry) {
  if (entry?.held === true || entry?.protected === true) {
    return {
      protected: true,
      held: true,
      rule: null,
      reason: entry?.protectReason || 'premarked',
    };
  }
  const p = String(entry?.path || '');
  if (!p) return { protected: false, held: false, rule: null };

  try {
    if (p.startsWith('gdrive:')) {
      const lower = p.toLowerCase();
      for (const r of readProtectRules()) {
        const root = String(r.path || '').toLowerCase();
        if (!root) continue;
        if (lower === root || lower.startsWith(root.endsWith('/') ? root : root + '/')) {
          return { protected: true, held: false, rule: r };
        }
        if (root.startsWith('gdrive:') && lower.startsWith(root)) {
          return { protected: true, held: false, rule: r };
        }
      }
      return { protected: false, held: false, rule: null };
    }
    // Local paths also go through rule listing so a subsystem failure → 保留
    readProtectRules();
    return { ...isProtectedPath(p), held: false };
  } catch (err) {
    return {
      protected: true,
      held: true,
      rule: null,
      reason: 'protect_check_failed',
      reasonJa: '保護判定失敗のため保留',
      error: String(err?.message || err),
    };
  }
}

function annotateProtect(entry, side) {
  const prot = isCrossProtected(entry);
  return {
    ...entry,
    side,
    protected: prot.protected === true,
    held: prot.held === true,
    protectReason: prot.reason || null,
    protectReasonJa: prot.reasonJa || null,
  };
}

function fileKey(entry) {
  return String(entry.id || entry.remoteId || entry.path || '');
}

function nameSizeKey(entry) {
  const size = finiteSizeOrNull(entry.logicalSize);
  if (size == null) return null;
  const norm = normalizeFilename(entry.name || path.basename(entry.path || ''));
  return `${size}::${norm.normalized_key}`;
}

/**
 * SHA-256 exact key: algo + 64-hex digest + finite size.
 * Size is part of the key so null≠0 and mismatched sizes never exact-match.
 */
function sha256ExactKey(entry) {
  const algo = normalizeChecksumAlgo(entry.checksumAlgo);
  if (algo !== 'sha256') return null;
  const digest = String(entry.checksum || '')
    .trim()
    .toLowerCase();
  if (!SHA256_HEX_RE.test(digest)) return null;
  const size = finiteSizeOrNull(entry.logicalSize);
  if (size == null) return null;
  return `sha256:${digest}:sz${size}`;
}

/** MD5 candidate key (never used for both_exact). */
function md5CandidateKey(entry) {
  const algo = normalizeChecksumAlgo(entry.checksumAlgo);
  if (algo !== 'md5') return null;
  const digest = String(entry.checksum || '')
    .trim()
    .toLowerCase();
  if (!MD5_HEX_RE.test(digest)) return null;
  return `md5:${digest}`;
}

/**
 * Normalize a survey side.
 * @param {object} survey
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
 * Caller must supply server-built surveys — do not trust client hashes.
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
  const md5CandidateGroups = [];
  const oneSideOnly = [];
  const unconfirmed = [];
  const nativeOrShortcut = [];
  const held = [];

  const leftBySha = new Map();
  const rightBySha = new Map();
  const leftByMd5 = new Map();
  const rightByMd5 = new Map();
  const leftByNameSize = new Map();
  const rightByNameSize = new Map();

  const claimedLeft = new Set();
  const claimedRight = new Set();

  const claimNative = (sideName, side, claimed) => {
    for (const f of side.files) {
      if (!isNativeOrShortcut(f)) continue;
      nativeOrShortcut.push({
        class: CROSS_CLASS.NATIVE_OR_SHORTCUT,
        reason: f.isShortcut ? 'shortcut' : 'native_google_doc',
        reasonJa: f.isShortcut
          ? 'ショートカットは別扱い'
          : 'Googleドキュメント類は別扱い',
        member: annotateProtect(f, sideName),
      });
      claimed.add(fileKey(f));
    }
  };
  claimNative('left', left, claimedLeft);
  claimNative('right', right, claimedRight);

  const indexSide = (side, bySha, byMd5, byNameSize, claimed) => {
    for (const f of side.files) {
      if (claimed.has(fileKey(f))) continue;
      const sk = sha256ExactKey(f);
      if (sk) {
        if (!bySha.has(sk)) bySha.set(sk, []);
        bySha.get(sk).push(f);
      }
      const mk = md5CandidateKey(f);
      if (mk) {
        if (!byMd5.has(mk)) byMd5.set(mk, []);
        byMd5.get(mk).push(f);
      }
      const nk = nameSizeKey(f);
      if (nk) {
        if (!byNameSize.has(nk)) byNameSize.set(nk, []);
        byNameSize.get(nk).push(f);
      }
    }
  };

  indexSide(left, leftBySha, leftByMd5, leftByNameSize, claimedLeft);
  indexSide(right, rightBySha, rightByMd5, rightByNameSize, claimedRight);

  // Exact: SHA-256 hex + size only
  for (const [sk, leftMembers] of leftBySha) {
    const rightMembers = rightBySha.get(sk);
    if (!rightMembers?.length) continue;
    const digest = sk.split(':')[1];
    const size = finiteSizeOrNull(leftMembers[0].logicalSize);

    exactGroups.push({
      class: CROSS_CLASS.BOTH_EXACT,
      confidence: 'content_sha256',
      checksumAlgo: 'sha256',
      checksum: digest,
      group_key: sk,
      members: [
        ...leftMembers.map((m) => annotateProtect(m, 'left')),
        ...rightMembers.map((m) => annotateProtect(m, 'right')),
      ],
      logical_size: size,
    });
    for (const m of leftMembers) claimedLeft.add(fileKey(m));
    for (const m of rightMembers) claimedRight.add(fileKey(m));
  }

  // MD5 → candidate (never both_exact)
  for (const [mk, leftMembers] of leftByMd5) {
    const rightMembers = rightByMd5.get(mk);
    if (!rightMembers?.length) continue;
    const lm = leftMembers.filter((m) => !claimedLeft.has(fileKey(m)));
    const rm = rightMembers.filter((m) => !claimedRight.has(fileKey(m)));
    if (!lm.length || !rm.length) continue;
    const digest = mk.slice(4);
    md5CandidateGroups.push({
      class: CROSS_CLASS.MD5_CANDIDATE,
      confidence: 'md5_checksum_candidate',
      checksumAlgo: 'md5',
      checksum: digest,
      group_key: mk,
      members: [
        ...lm.map((m) => annotateProtect(m, 'left')),
        ...rm.map((m) => annotateProtect(m, 'right')),
      ],
      logical_size: finiteSizeOrNull(lm[0].logicalSize),
    });
    for (const m of lm) claimedLeft.add(fileKey(m));
    for (const m of rm) claimedRight.add(fileKey(m));
  }

  // Name+size candidates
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
        ...lm.map((m) => annotateProtect(m, 'left')),
        ...rm.map((m) => annotateProtect(m, 'right')),
      ],
      logical_size: finiteSizeOrNull(lm[0].logicalSize),
    });
    for (const m of lm) claimedLeft.add(fileKey(m));
    for (const m of rm) claimedRight.add(fileKey(m));
  }

  // Remainder: one-side-only OR 未確認
  const pushRemainder = (sideName, side, claimed) => {
    for (const f of side.files) {
      const key = fileKey(f);
      if (claimed.has(key)) continue;
      const row = annotateProtect(f, sideName);
      if (row.held) {
        held.push({
          class: CROSS_CLASS.HELD,
          reason: row.protectReason || 'protect_check_failed',
          reasonJa: row.protectReasonJa || '保護判定失敗のため保留',
          member: row,
        });
        claimed.add(key);
        continue;
      }
      if (!bothComplete) {
        unconfirmed.push({
          class: CROSS_CLASS.UNCONFIRMED,
          reason: 'survey_incomplete',
          reasonJa: '調査未完了のため未確認',
          member: row,
        });
      } else if (!sha256ExactKey(f) && !md5CandidateKey(f) && options.requireChecksumForOneSide) {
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

  // Flag MD5↔SHA-256 same name+size as 未確認 (never mix)
  const leftAlgoByNameSize = new Map();
  for (const f of left.files) {
    if (isNativeOrShortcut(f)) continue;
    const nk = nameSizeKey(f);
    const algo = normalizeChecksumAlgo(f.checksumAlgo);
    if (!nk || !algo) continue;
    leftAlgoByNameSize.set(nk, algo);
  }
  for (const f of right.files) {
    if (isNativeOrShortcut(f)) continue;
    const nk = nameSizeKey(f);
    const algo = normalizeChecksumAlgo(f.checksumAlgo);
    if (!nk || !algo) continue;
    const other = leftAlgoByNameSize.get(nk);
    if (other && other !== algo) {
      unconfirmed.push({
        class: CROSS_CLASS.UNCONFIRMED,
        reason: 'checksum_algo_mismatch',
        reasonJa: 'MD5とSHA-256を混ぜて判定しないため未確認',
        member: annotateProtect(f, 'right'),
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
    md5CandidateGroups,
    oneSideOnly,
    unconfirmed,
    held,
    bothComplete,
  });

  const allCandidates = [...md5CandidateGroups, ...nameSizeGroups];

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
      nameSizeCandidates: allCandidates,
      md5Candidates: md5CandidateGroups,
      oneSideOnly: bothComplete ? oneSideOnly : [],
      nativeOrShortcut,
      held,
      unconfirmed: bothComplete
        ? unconfirmed
        : [
            ...unconfirmed,
          ],
    },
    counts: {
      bothExact: exactGroups.length,
      nameSizeCandidates: allCandidates.length,
      md5Candidates: md5CandidateGroups.length,
      oneSideOnly: bothComplete ? oneSideOnly.length : 0,
      nativeOrShortcut: nativeOrShortcut.length,
      held: held.length,
      unconfirmed: unconfirmed.length,
    },
    capacity,
    notes: [
      '完全一致(both_exact)は SHA-256（64桁hex）かつ大きさが一致する場合のみ。',
      'MD5一致は候補であり完全一致にしない。',
      'ハッシュ種別の推測（SHA→SHA-256）はしない。',
      '大きさ null は 0 とみなさない。',
      'Googleドキュメント／ショートカットは別扱い。',
      '保護判定失敗は保留。調査未完了は未確認。',
      '削除・移行は行わない。',
    ],
  };
}

function reclaimableFromExactGroup(group) {
  const size = finiteSizeOrNull(group.logical_size);
  if (size == null) return 0;
  const unprotected = (group.members || []).filter(
    (m) => !m.protected && !m.held,
  );
  if (unprotected.length < 2) return 0;
  return size * (unprotected.length - 1);
}

function buildCrossCapacity({
  left,
  right,
  exactGroups,
  nameSizeGroups,
  md5CandidateGroups,
  oneSideOnly,
  unconfirmed,
  held,
  bothComplete,
}) {
  const sumLogical = (files) =>
    files.reduce((acc, f) => {
      const s = finiteSizeOrNull(f.logicalSize);
      return acc + (s == null ? 0 : s);
    }, 0);

  let protectedLogicalBytes = 0;
  let protectedFileCount = 0;
  let heldFileCount = 0;
  for (const f of [...left.files, ...right.files]) {
    const prot = isCrossProtected(f);
    if (prot.protected) {
      const s = finiteSizeOrNull(f.logicalSize);
      protectedLogicalBytes += s == null ? 0 : s;
      protectedFileCount += 1;
      if (prot.held) heldFileCount += 1;
    }
  }

  let shaExactReclaimable = 0;
  for (const g of exactGroups) {
    shaExactReclaimable += reclaimableFromExactGroup(g);
  }

  let suspectReclaimable = 0;
  for (const g of [...nameSizeGroups, ...md5CandidateGroups]) {
    const size = finiteSizeOrNull(g.logical_size);
    if (size == null) continue;
    const unprotected = (g.members || []).filter((m) => !m.protected && !m.held);
    if (unprotected.length >= 2) {
      suspectReclaimable += size * (unprotected.length - 1);
    }
  }

  const confirmed = shaExactReclaimable;

  return {
    leftLogicalBytes: sumLogical(left.files),
    rightLogicalBytes: sumLogical(right.files),
    protectedLogicalBytes,
    protectedFileCount,
    heldFileCount,
    oneSideOnlyCount: bothComplete ? oneSideOnly.length : 0,
    unconfirmedCount: unconfirmed.length,
    heldCount: held.length,
    reclaimable: {
      shaExact: shaExactReclaimable,
      md5Exact: 0, // MD5 never confirmed exact
      md5Candidate: (() => {
        let n = 0;
        for (const g of md5CandidateGroups) {
          const size = finiteSizeOrNull(g.logical_size);
          if (size == null) continue;
          const unprotected = (g.members || []).filter(
            (m) => !m.protected && !m.held,
          );
          if (unprotected.length >= 2) n += size * (unprotected.length - 1);
        }
        return n;
      })(),
      suspect: suspectReclaimable,
      confirmed,
      similar: 0,
    },
    buckets: {
      sha_exact: {
        groups: exactGroups.length,
        reclaimableBytes: shaExactReclaimable,
      },
      md5_exact: { groups: 0, reclaimableBytes: 0 },
      md5_candidate: {
        groups: md5CandidateGroups.length,
        reclaimableBytes: 0,
      },
      suspect: {
        groups: nameSizeGroups.length + md5CandidateGroups.length,
        reclaimableBytes: suspectReclaimable,
      },
      held: { items: held.length + heldFileCount },
      unconfirmed: { items: unconfirmed.length },
    },
    judgmentNote:
      '確定削減見込み(confirmed)は SHA-256 完全一致（hex+size）のみ。MD5・類似は含めない。保護失敗は保留。',
  };
}

export { confidenceBucket };
