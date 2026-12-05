/**
 * Judgment confidence helpers (GOAL 01-D / GOAL 02-A harden).
 * Separates SHA-256 vs pixel exact; similar is never "confirmed" savings.
 */

export const CONFIDENCE_RANK = Object.freeze({
  name_size_suspect: 1,
  image_similar: 2,
  image_exact: 3,
  content_sha256: 4,
});

export function confidenceBucket(confidence) {
  const c = String(confidence || '');
  if (c === 'content_sha256' || c === 'exact') return 'sha_exact';
  if (c === 'image_exact') return 'pixel_exact';
  if (c === 'image_similar') return 'similar';
  if (c === 'name_size_suspect' || c === 'l1' || c === 'suspect') {
    return 'suspect';
  }
  return 'other';
}

/** Legacy coarse bucket used by older UI labels. */
export function confidenceCoarseBucket(confidence) {
  const b = confidenceBucket(confidence);
  if (b === 'sha_exact' || b === 'pixel_exact') return 'exact';
  if (b === 'similar') return 'similar';
  if (b === 'suspect') return 'suspect';
  return 'other';
}

/**
 * Potential reclaimable bytes for a duplicate group, excluding protected members.
 * Keeps one copy: reclaimable = size * (unprotected_count - 1) when unprotected >= 2.
 */
export function reclaimableBytesForGroup(group, members) {
  const size = Number(group.logical_size) || 0;
  const unprotected = members.filter((m) => !m.protected);
  if (unprotected.length < 2) return 0;
  return size * (unprotected.length - 1);
}

/**
 * Summarize judgment with SHA / pixel / similar / suspect separated.
 * Similar is tracked but never folded into confirmedSavings.
 * Double-count guard: each path counted at most once, highest-confidence first.
 */
export function summarizeJudgment(groupsWithMembers) {
  const out = {
    sha_exact: { groups: 0, reclaimableBytes: 0 },
    pixel_exact: { groups: 0, reclaimableBytes: 0 },
    similar: { groups: 0, reclaimableBytes: 0 },
    suspect: { groups: 0, reclaimableBytes: 0 },
    other: { groups: 0, reclaimableBytes: 0 },
    /** @deprecated coarse alias */
    exact: { groups: 0, reclaimableBytes: 0 },
    protectedMemberHits: 0,
    confirmedSavingsBytes: 0,
    similarNotConfirmedBytes: 0,
  };

  const ranked = [...groupsWithMembers].sort((a, b) => {
    const ra = CONFIDENCE_RANK[a.group.confidence] || 0;
    const rb = CONFIDENCE_RANK[b.group.confidence] || 0;
    return rb - ra;
  });

  const claimedPaths = new Set();

  for (const { group, members } of ranked) {
    const bucket = confidenceBucket(group.confidence);
    const reclaimPaths = members
      .filter((m) => !m.protected)
      .map((m) => String(m.path || '').toLowerCase())
      .filter(Boolean);

    // Protect-before-recommend: skip groups with fewer than 2 unclaimed unprotected
    const fresh = reclaimPaths.filter((p) => !claimedPaths.has(p));
    let reclaim = 0;
    if (fresh.length >= 2) {
      const size = Number(group.logical_size) || 0;
      reclaim = size * (fresh.length - 1);
      // Mark all but keep-one as claimed for double-count prevention across levels
      for (let i = 1; i < fresh.length; i++) claimedPaths.add(fresh[i]);
      // Also mark keeper so it isn't "reclaimed" again in a lower-confidence group
      claimedPaths.add(fresh[0]);
    } else if (reclaimPaths.length >= 2) {
      // Group exists but reclaim already counted at higher confidence
      reclaim = 0;
    } else {
      reclaim = 0;
    }

    if (!out[bucket]) out[bucket] = { groups: 0, reclaimableBytes: 0 };
    out[bucket].groups += 1;
    out[bucket].reclaimableBytes += reclaim;
    out.protectedMemberHits += members.filter((m) => m.protected).length;

    if (bucket === 'sha_exact' || bucket === 'pixel_exact') {
      out.exact.groups += 1;
      out.exact.reclaimableBytes += reclaim;
      out.confirmedSavingsBytes += reclaim;
    } else if (bucket === 'similar') {
      out.similarNotConfirmedBytes += reclaim;
    }
  }
  return out;
}

/** Confirmed savings = SHA-256 + pixel exact only (never similar / suspect). */
export function confirmedSavingsBytes(judgment) {
  return Number(judgment?.confirmedSavingsBytes) || 0;
}
