/**
 * Minimal analysis engine pipeline (GOAL 01-F).
 * testdata only for content/hash/image; never mutates user files.
 */
import { runTestDataScan } from '../scanner/runScan.js';
import { buildL1Groups, listL1Groups } from '../duplicates/l1.js';
import { buildExactHashGroups, listExactGroups } from '../duplicates/exact.js';
import {
  buildImageSimilarGroups,
  listImageSimilarGroups,
} from '../duplicates/imageSimilar.js';
import { applyMockWebProtection } from '../protect/webRefs.js';
import { buildCapacityReport } from '../report/capacity.js';
import { audit } from '../db.js';

/**
 * Run scan → L1 → SHA-256 → L4 → mock-web protect → capacity summary.
 */
export async function runTestdataEngine(options = {}) {
  const scan = await runTestDataScan({
    maxEntries: Number(options.maxEntries) || 50000,
    maxDepth: Number(options.maxDepth) || 40,
  });
  const scanRunId = scan.scanRunId;

  const l1 = buildL1Groups(scanRunId);
  const l3 = await buildExactHashGroups(scanRunId);
  const l4 = await buildImageSimilarGroups(scanRunId, {
    threshold: options.threshold,
  });
  const web = applyMockWebProtection();
  const capacity = buildCapacityReport(scanRunId);

  const result = {
    scanRunId,
    scanSummary: scan.summary,
    l1: { built: l1, groups: listL1Groups(scanRunId, 20) },
    l3: { built: l3, groups: listExactGroups(scanRunId, 20) },
    l4: { built: l4, groups: listImageSimilarGroups(scanRunId, 20) },
    webProtect: {
      added: web.added.length,
      refs: web.scan.protectedPaths.length,
      missing: web.scan.missing.length,
    },
    capacitySeparated: capacity.capacitySeparated,
  };

  audit('engine_pipeline', {
    scanRunId,
    l1: l1.groupCount,
    l3: l3.groupCount,
    l4: l4.groupCount,
    webAdded: web.added.length,
  });

  return result;
}
