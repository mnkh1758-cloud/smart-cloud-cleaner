/**
 * Judgment confidence helpers (GOAL 01-D).
 * Separates suspect / exact / similar and excludes protected from reclaimable.
 */

export const CONFIDENCE_RANK = Object.freeze({
  name_size_suspect: 1,
  image_similar: 2,
  image_exact: 3,
  content_sha256: 4,
});

export function confidenceBucket(confidence) {
  const c = String(confidence || '');
  if (c === 'content_sha256' || c === 'image_exact' || c === 'exact') {
    return 'exact';
  }
  if (c === 'image_similar') return 'similar';
  if (c === 'name_size_suspect' || c === 'l1' || c === 'suspect') {
    return 'suspect';
  }
  return 'other';
}

/**
 * Potential reclaimable bytes for a duplicate group, excluding protected members.
 * Keeps one copy: reclaimable = size * (unprotected_count - 1) when unprotected >= 2,
 * or size * unprotected when all but protected would go — we never count protected.
 */
export function reclaimableBytesForGroup(group, members) {
  const size = Number(group.logical_size) || 0;
  const unprotected = members.filter((m) => !m.protected);
  if (unprotected.length < 2) return 0;
  return size * (unprotected.length - 1);
}

export function summarizeJudgment(groupsWithMembers) {
  const out = {
    exact: { groups: 0, reclaimableBytes: 0 },
    similar: { groups: 0, reclaimableBytes: 0 },
    suspect: { groups: 0, reclaimableBytes: 0 },
    other: { groups: 0, reclaimableBytes: 0 },
    protectedMemberHits: 0,
  };

  for (const { group, members } of groupsWithMembers) {
    const bucket = confidenceBucket(group.confidence);
    const reclaim = reclaimableBytesForGroup(group, members);
    out[bucket].groups += 1;
    out[bucket].reclaimableBytes += reclaim;
    out.protectedMemberHits += members.filter((m) => m.protected).length;
  }
  return out;
}
