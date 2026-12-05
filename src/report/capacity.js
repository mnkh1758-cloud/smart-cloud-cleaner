import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getDb, audit } from '../db.js';
import { assertWritablePath } from '../safety/pathPolicy.js';
import { listProtectRules, isProtectedPath } from '../protect/registry.js';
import {
  confidenceBucket,
  reclaimableBytesForGroup,
  summarizeJudgment,
} from '../duplicates/confidence.js';

/**
 * Capacity report with separated buckets (GOAL 01-D):
 * logical / on-disk / online-only / protected / reclaimable by confidence.
 */
export function buildCapacityReport(scanRunId) {
  const db = getDb();
  const run = db.prepare(`SELECT * FROM scan_runs WHERE id = ?`).get(scanRunId);
  if (!run) throw new Error(`scan_run が見つかりません: ${scanRunId}`);

  const byLocality = db
    .prepare(
      `SELECT locality,
              COUNT(*) AS file_count,
              COALESCE(SUM(CASE WHEN is_dir=0 THEN logical_size ELSE 0 END), 0) AS logical_bytes,
              COALESCE(SUM(CASE WHEN is_dir=0 THEN on_disk_size ELSE 0 END), 0) AS on_disk_bytes
       FROM files WHERE scan_run_id = ?
       GROUP BY locality`,
    )
    .all(scanRunId);

  const totalsRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN is_dir=0 THEN logical_size ELSE 0 END), 0) AS logical_bytes,
         COALESCE(SUM(CASE WHEN is_dir=0 THEN on_disk_size ELSE 0 END), 0) AS on_disk_bytes,
         COALESCE(SUM(CASE WHEN is_dir=0 AND locality='online_only' THEN logical_size ELSE 0 END), 0) AS online_only_logical_bytes,
         COALESCE(SUM(CASE WHEN is_dir=0 AND locality='local' THEN logical_size ELSE 0 END), 0) AS local_logical_bytes,
         COALESCE(SUM(CASE WHEN is_dir=0 AND locality='local' THEN on_disk_size ELSE 0 END), 0) AS local_on_disk_bytes
       FROM files WHERE scan_run_id = ?`,
    )
    .get(scanRunId);

  const topFolders = db
    .prepare(
      `SELECT parent_path AS folder,
              COUNT(*) AS file_count,
              COALESCE(SUM(logical_size), 0) AS logical_bytes
       FROM files
       WHERE scan_run_id = ? AND is_dir = 0
       GROUP BY parent_path
       ORDER BY logical_bytes DESC
       LIMIT 20`,
    )
    .all(scanRunId);

  const files = db
    .prepare(
      `SELECT path, logical_size, is_dir FROM files WHERE scan_run_id = ? AND is_dir = 0`,
    )
    .all(scanRunId);

  let protectedLogicalBytes = 0;
  let protectedFileCount = 0;
  for (const f of files) {
    if (isProtectedPath(f.path).protected) {
      protectedLogicalBytes += Number(f.logical_size) || 0;
      protectedFileCount += 1;
    }
  }

  const groups = db
    .prepare(`SELECT * FROM duplicate_groups WHERE scan_run_id = ?`)
    .all(scanRunId);
  const membersStmt = db.prepare(
    `SELECT * FROM duplicate_members WHERE group_id = ?`,
  );
  const groupsWithMembers = groups.map((group) => ({
    group,
    members: membersStmt.all(group.id),
  }));

  const judgment = summarizeJudgment(groupsWithMembers);

  const dupSummary = db
    .prepare(
      `SELECT level, confidence,
              COUNT(*) AS group_count,
              COALESCE(SUM(potential_bytes), 0) AS potential_bytes
       FROM duplicate_groups WHERE scan_run_id = ?
       GROUP BY level, confidence`,
    )
    .all(scanRunId);

  // Recompute potential excluding protected (authoritative for separated reclaimable).
  // Confirmed = SHA-256 + pixel exact only; similar is NEVER in confirmed savings.
  const reclaimableSeparated = {
    shaExact: judgment.sha_exact.reclaimableBytes,
    pixelExact: judgment.pixel_exact.reclaimableBytes,
    exact: judgment.exact.reclaimableBytes,
    similar: judgment.similar.reclaimableBytes,
    suspect: judgment.suspect.reclaimableBytes,
    confirmed: judgment.confirmedSavingsBytes,
    similarNotConfirmed: judgment.similarNotConfirmedBytes,
    /** Informative total including non-confirmed buckets (not a delete recommendation). */
    totalInformational:
      judgment.exact.reclaimableBytes +
      judgment.similar.reclaimableBytes +
      judgment.suspect.reclaimableBytes,
  };

  const protectCount = listProtectRules().length;

  const report = {
    generatedAt: new Date().toISOString(),
    phase: config.phase,
    appName: config.appName,
    scanRun: {
      id: run.id,
      provider: run.provider,
      root_path: run.root_path,
      status: run.status,
      total_entries: run.total_entries,
      file_count: run.file_count,
      dir_count: run.dir_count,
    },
    capacitySeparated: {
      logicalBytes: Number(totalsRow.logical_bytes) || 0,
      onDiskBytes: Number(totalsRow.on_disk_bytes) || 0,
      localLogicalBytes: Number(totalsRow.local_logical_bytes) || 0,
      localOnDiskBytes: Number(totalsRow.local_on_disk_bytes) || 0,
      onlineOnlyLogicalBytes: Number(totalsRow.online_only_logical_bytes) || 0,
      protectedLogicalBytes,
      protectedFileCount,
      reclaimable: reclaimableSeparated,
    },
    byLocality,
    topFolders,
    duplicatePotential: dupSummary,
    judgmentSummary: judgment,
    protectRuleCount: protectCount,
    notes: [
      '容量は論理／オンディスク／オンライン専用／保護／削減見込みを分離表示。',
      '削減見込みは保護メンバーを除外した値（1本残し）。保護を推奨より優先。',
      '確定削減見込み(confirmed)は SHA-256 / ピクセル完全一致のみ。類似は含めない。',
      'SHA とピクセル一致は別バケット。レベル横断の二重計上を防止。',
      'オンライン専用は内容未読のため削減見込みに含めない。',
      'L1=疑い、L3=SHA-256完全一致、L4=画像 exact/similar（類似は連鎖しない）。',
      '削除・移動は未実施。',
    ],
  };

  return report;
}

export function writeCapacityReport(scanRunId) {
  const report = buildCapacityReport(scanRunId);
  const outDir = assertWritablePath(config.reportsDir, 'reportsDir');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `capacity-scan-${scanRunId}.json`);
  const abs = assertWritablePath(file, 'report');
  fs.writeFileSync(abs, JSON.stringify(report, null, 2), 'utf8');
  audit('capacity_report_written', { scanRunId, file: abs });
  return { report, file: abs };
}

export { confidenceBucket, reclaimableBytesForGroup };
