import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getDb, audit } from '../db.js';
import { assertWritablePath } from '../safety/pathPolicy.js';
import { listProtectRules } from '../protect/registry.js';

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

  const dupSummary = db
    .prepare(
      `SELECT level,
              COUNT(*) AS group_count,
              COALESCE(SUM(potential_bytes), 0) AS potential_bytes
       FROM duplicate_groups WHERE scan_run_id = ?
       GROUP BY level`,
    )
    .all(scanRunId);

  const protectCount = listProtectRules().length;

  const report = {
    generatedAt: new Date().toISOString(),
    phase: config.phase,
    scanRun: {
      id: run.id,
      provider: run.provider,
      root_path: run.root_path,
      status: run.status,
      total_entries: run.total_entries,
      file_count: run.file_count,
      dir_count: run.dir_count,
    },
    byLocality,
    topFolders,
    duplicatePotential: dupSummary,
    protectRuleCount: protectCount,
    notes: [
      '容量は論理サイズ中心。オンライン専用は内容未読のため削減見込みに含めない。',
      'L1 は疑い、L3 は専用テストデータの SHA-256 一致のみ。',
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
