/**
 * Recommendation helpers (GOAL 04-D).
 * Easy UI may show recommendations but must not execute organize.
 * Only SHA-exact groups with a clear keep-file and unprotected duplicates
 * produce actionable "recommend" rows. Pixel / similar stay review-only.
 */
import path from 'node:path';
import { getDb } from '../db.js';
import { isProtectedPath } from '../protect/registry.js';
import { listExactGroups } from './exact.js';
import { listImageSimilarGroups } from './imageSimilar.js';

function pickKeepFile(members) {
  const unprotected = members.filter((m) => !m.protected);
  if (unprotected.length < 2) return null;
  // Prefer shorter path, then lexicographically smaller name (stable keep).
  const sorted = [...unprotected].sort((a, b) => {
    const pa = String(a.path || '');
    const pb = String(b.path || '');
    if (pa.length !== pb.length) return pa.length - pb.length;
    return pa.localeCompare(pb, 'en');
  });
  return sorted[0];
}

/**
 * Build recommendations for a scan. SHA-exact only for actionable recommend.
 * @returns {{ recommend: object[], reviewOnly: object[], executeEnabled: false }}
 */
export function buildRecommendations(scanRunId, options = {}) {
  const shaLimit = Number(options.shaLimit ?? 200);
  const reviewLimit = Number(options.reviewLimit ?? 200);
  const recommend = [];
  const reviewOnly = [];

  const shaGroups = listExactGroups(scanRunId, shaLimit);
  for (const g of shaGroups) {
    const members = (g.members || []).map((m) => {
      const prot = isProtectedPath(m.path);
      return { ...m, protected: m.protected || (prot.protected ? 1 : 0) };
    });
    const keep = pickKeepFile(members);
    if (!keep) {
      reviewOnly.push({
        kind: 'sha_exact',
        reason: 'keep_unclear_or_protected',
        groupId: g.id,
        groupKey: g.group_key,
        members,
        actionable: false,
      });
      continue;
    }
    const removeCandidates = members.filter(
      (m) =>
        !m.protected &&
        path.resolve(m.path).toLowerCase() !==
          path.resolve(keep.path).toLowerCase(),
    );
    if (!removeCandidates.length) {
      reviewOnly.push({
        kind: 'sha_exact',
        reason: 'no_unprotected_duplicate',
        groupId: g.id,
        groupKey: g.group_key,
        members,
        keep,
        actionable: false,
      });
      continue;
    }
    recommend.push({
      kind: 'sha_exact',
      groupId: g.id,
      groupKey: g.group_key,
      keep,
      removeCandidates,
      potentialBytes:
        (Number(g.logical_size) || 0) * removeCandidates.length,
      actionable: true,
      executeEnabled: false,
    });
  }

  const l4 = listImageSimilarGroups(scanRunId, reviewLimit);
  for (const g of l4) {
    reviewOnly.push({
      kind: g.confidence === 'image_exact' ? 'pixel_exact' : 'similar',
      reason: 'review_only',
      groupId: g.id,
      groupKey: g.group_key,
      confidence: g.confidence,
      members: g.members || [],
      potentialBytes: Number(g.potential_bytes) || 0,
      actionable: false,
    });
  }

  return {
    scanRunId,
    recommend,
    reviewOnly,
    executeEnabled: false,
    note: 'かんたん画面では実行しません。SHA完全一致のみ推奨候補。ピクセル／類似は確認専用。',
  };
}

/** Count recommendable SHA groups quickly for dashboards. */
export function countRecommendable(scanRunId) {
  return buildRecommendations(scanRunId, { shaLimit: 500, reviewLimit: 0 })
    .recommend.length;
}

export { pickKeepFile };
