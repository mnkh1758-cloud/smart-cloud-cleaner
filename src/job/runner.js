/**
 * Auto pipeline after confirm (GOAL 02-D).
 * Progress / cancel / no double-run. Real-data content remains gated.
 */
import { isScanning, runScan, runTestDataScan } from '../scanner/runScan.js';
import { buildL1Groups, listL1Groups } from '../duplicates/l1.js';
import { buildExactHashGroups, listExactGroups } from '../duplicates/exact.js';
import {
  buildImageSimilarGroups,
  listImageSimilarGroups,
} from '../duplicates/imageSimilar.js';
import { applyMockWebProtection } from '../protect/webRefs.js';
import { buildCapacityReport } from '../report/capacity.js';
import { audit } from '../db.js';
import { config } from '../config.js';
import { classifyScanRoot } from '../safety/pathPolicy.js';
import { gateContentAnalysis, criticalSafetyAllowsAnalysis } from '../safety/analysisGate.js';
import { saveLastTargets, pushJobRecord } from '../selection/history.js';
import { resolveScanPlan } from '../selection/scope.js';

let job = null;

export function getJobState() {
  if (!job) {
    return {
      running: false,
      cancelRequested: false,
      phase: 'idle',
      progress: 0,
      message: '待機中',
      result: null,
      error: null,
    };
  }
  return {
    running: job.running,
    cancelRequested: job.cancelRequested,
    phase: job.phase,
    progress: job.progress,
    message: job.message,
    result: job.result,
    error: job.error,
    startedAt: job.startedAt,
    modeId: job.modeId,
  };
}

function setPhase(phase, progress, message) {
  if (!job) return;
  job.phase = phase;
  job.progress = progress;
  job.message = message;
}

function throwIfCancelled() {
  if (job?.cancelRequested) {
    const err = new Error('キャンセルしました');
    err.code = 'CANCELLED';
    throw err;
  }
}

export function requestCancel() {
  if (!job || !job.running) {
    return { ok: false, error: '実行中の処理はありません' };
  }
  job.cancelRequested = true;
  job.message = 'キャンセル要求を受け付けました…';
  audit('job_cancel_requested', {});
  return { ok: true };
}

/**
 * Start confirmed pipeline. Only one job at a time.
 */
export async function startConfirmedJob(confirmPayload) {
  if (job?.running || isScanning()) {
    return { ok: false, status: 409, error: 'すでに処理を実行中です' };
  }
  if (!confirmPayload?.ok) {
    return { ok: false, status: 400, error: '範囲の確認が必要です' };
  }
  if (!criticalSafetyAllowsAnalysis() && confirmPayload.analysisWillRun) {
    return {
      ok: false,
      status: 403,
      error: '重大安全チェック未通過のため内容解析を開始できません',
    };
  }

  const plan = resolveScanPlan(confirmPayload);
  job = {
    running: true,
    cancelRequested: false,
    phase: 'starting',
    progress: 1,
    message: '準備しています…',
    result: null,
    error: null,
    startedAt: new Date().toISOString(),
    modeId: plan.modeId,
  };

  saveLastTargets({
    modeId: plan.modeId,
    folders: confirmPayload.selection.folders,
    files: confirmPayload.selection.files,
    reference: confirmPayload.selection.reference,
  });

  // Fire async work; caller gets immediate ack
  setImmediate(() => {
    runJob(plan, confirmPayload).catch(() => {
      /* error stored on job */
    });
  });

  return { ok: true, job: getJobState() };
}

async function runJob(plan, confirmPayload) {
  try {
    throwIfCancelled();
    setPhase('scan', 10, 'ファイルの一覧を集めています…');

    let scanRunId = null;
    let contentRan = false;
    const rootResults = [];

    if (plan.contentAllowed) {
      // Prefer dedicated testdata engine path when all under testdata
      const allTd = (plan.roots || []).every((r) => {
        try {
          return classifyScanRoot(r).kind === 'testdata';
        } catch {
          return false;
        }
      });
      if (allTd || (plan.files || []).length) {
        throwIfCancelled();
        const scan = await runTestDataScan({
          maxEntries: 50000,
          maxDepth: config.maxDepth,
        });
        scanRunId = scan.scanRunId;
        rootResults.push({ target: 'testdata', scanRunId, summary: scan.summary });
      }
    } else {
      // Metadata-only for real selections (no content hash/image)
      for (const root of plan.roots) {
        throwIfCancelled();
        const classified = classifyScanRoot(root);
        const gate = gateContentAnalysis(classified.abs);
        setPhase('scan', 15, `${classified.abs} を一覧中（中身は読みません）…`);
        const result = await runScan({
          target:
            classified.kind === 'testdata'
              ? 'testdata'
              : classified.kind === 'onedrive'
                ? 'onedrive'
                : 'local_folder',
          root: classified.abs,
          maxEntries: config.maxEntries,
          maxDepth: config.maxDepth,
        });
        scanRunId = result.scanRunId;
        rootResults.push({
          root: classified.abs,
          kind: classified.kind,
          contentBlocked: !gate.allowed,
          gateReason: gate.reason,
          summary: result.summary,
          scanRunId,
        });
      }
    }

    throwIfCancelled();
    let l1 = null;
    let l3 = null;
    let l4 = null;
    let web = null;
    let capacity = null;

    if (scanRunId && plan.contentAllowed) {
      contentRan = true;
      setPhase('l1', 35, '名前と大きさで候補を探しています…');
      throwIfCancelled();
      l1 = buildL1Groups(scanRunId);

      setPhase('sha256', 55, '同じ内容のファイルを確かめています…');
      throwIfCancelled();
      l3 = await buildExactHashGroups(scanRunId);

      setPhase('image', 75, '似た写真を比べています…');
      throwIfCancelled();
      l4 = await buildImageSimilarGroups(scanRunId);

      setPhase('protect', 88, '守るファイルを記録しています…');
      throwIfCancelled();
      web = applyMockWebProtection();

      setPhase('report', 95, '結果をまとめています…');
      capacity = buildCapacityReport(scanRunId);
    } else if (scanRunId) {
      setPhase('l1', 50, '名前と大きさの候補だけ作ります…');
      throwIfCancelled();
      l1 = buildL1Groups(scanRunId);
      setPhase('report', 90, '結果をまとめています…');
      try {
        capacity = buildCapacityReport(scanRunId);
      } catch {
        capacity = null;
      }
    }

    throwIfCancelled();
    const result = {
      scanRunId,
      contentRan,
      contentBlocked: !plan.contentAllowed,
      rootResults,
      l1: l1
        ? { built: l1, groups: listL1Groups(scanRunId, 30) }
        : null,
      l3: l3
        ? { built: l3, groups: listExactGroups(scanRunId, 30) }
        : null,
      l4: l4
        ? { built: l4, groups: listImageSimilarGroups(scanRunId, 30) }
        : null,
      webProtect: web
        ? {
            added: web.added.length,
            refs: web.scan.protectedPaths.length,
          }
        : null,
      capacitySeparated: capacity?.capacitySeparated || null,
      modeId: plan.modeId,
    };

    setPhase('done', 100, contentRan ? '調べ終わりました' : '一覧が終わりました（中身のくわしい調べはまだできません）');
    job.result = result;
    job.running = false;
    job.error = null;
    pushJobRecord({
      modeId: plan.modeId,
      scanRunId,
      contentRan,
      message: job.message,
    });
    audit('job_done', { scanRunId, contentRan, modeId: plan.modeId });
  } catch (err) {
    const cancelled = err?.code === 'CANCELLED';
    job.running = false;
    job.error = String(err.message || err);
    job.phase = cancelled ? 'cancelled' : 'error';
    job.progress = cancelled ? job.progress : job.progress;
    job.message = cancelled ? 'キャンセルしました' : job.error;
    job.result = null;
    pushJobRecord({
      modeId: plan.modeId,
      error: job.error,
      cancelled,
    });
    audit(cancelled ? 'job_cancelled' : 'job_error', { error: job.error });
  }
}
