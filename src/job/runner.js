/**
 * Auto pipeline after confirm (GOAL 04).
 * Exact selection; verify saved consent (do not mint from start flags);
 * cancel inside long loops; JP progress; recommendations without execute.
 */
import path from 'node:path';
import {
  isScanning,
  runExactRootScan,
  runFileListScan,
} from '../scanner/runScan.js';
import { buildL1Groups, listL1Groups } from '../duplicates/l1.js';
import { buildExactHashGroups, listExactGroups } from '../duplicates/exact.js';
import {
  buildImageSimilarGroups,
  listImageSimilarGroupsFiltered,
} from '../duplicates/imageSimilar.js';
import { buildRecommendations } from '../duplicates/recommend.js';
import { applyMockWebProtection } from '../protect/webRefs.js';
import { buildCapacityReport } from '../report/capacity.js';
import { audit, getDb, setScanCheckpoint } from '../db.js';
import { config } from '../config.js';
import { classifyScanRoot } from '../safety/pathPolicy.js';
import {
  gateContentAnalysis,
  criticalSafetyAllowsAnalysis,
} from '../safety/analysisGate.js';
import {
  getConsent,
  verifyConsentForSelection,
} from '../safety/sessionConsent.js';
import { runWithAnalysisContext } from '../safety/analysisContext.js';
import { saveLastTargets, pushJobRecord } from '../selection/history.js';
import { rebuildConfirmFromClient, resolveScanPlan } from '../selection/scope.js';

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
 * Start confirmed pipeline. Rebuilds confirm server-side (distrust client).
 * Does NOT mint consent from client start flags — verifies saved consentId.
 */
export async function startConfirmedJob(clientBody) {
  if (job?.running || isScanning()) {
    return { ok: false, status: 409, error: 'すでに処理を実行中です' };
  }

  const raw = clientBody?.confirm && clientBody.confirm.selection
    ? clientBody
    : clientBody?.ok && clientBody?.selection
      ? {
          modeId: clientBody.mode?.id,
          folders: clientBody.selection.folders,
          files: clientBody.selection.files,
          reference: clientBody.selection.reference,
          consentId: clientBody.consentId || null,
          // Never treat analysisWillRun alone as authority for real data
          allowContentAnalysis: false,
        }
      : clientBody;

  // Rebuild without minting consent from start flags
  const confirm = rebuildConfirmFromClient(
    {
      modeId: raw?.modeId || raw?.confirm?.mode?.id,
      folders: raw?.folders || raw?.confirm?.selection?.folders || [],
      files: raw?.files || raw?.confirm?.selection?.files || [],
      reference: raw?.reference ?? raw?.confirm?.selection?.reference ?? null,
      consentId: raw?.consentId || raw?.confirm?.consentId || null,
      allowContentAnalysis: false,
    },
    { mintConsent: false },
  );

  if (!confirm?.ok) {
    return {
      ok: false,
      status: 400,
      error: (confirm?.errors || []).join(' / ') || '範囲の確認が必要です',
    };
  }

  const clientConsentId =
    raw?.consentId ||
    raw?.confirm?.consentId ||
    confirm.requestedConsentId ||
    null;
  const clientWantedContent =
    raw?.allowContentAnalysis === true ||
    confirm.clientWantedContent === true;

  // Testdata: content allowed without consent id
  // Real data: require verified saved consent (path recheck on verify)
  if (confirm.hasRealData) {
    if (clientWantedContent || clientConsentId) {
      if (!clientConsentId) {
        return {
          ok: false,
          status: 403,
          error:
            '実データの内容解析には、先に発行した同意IDが必要です（開始フラグだけでは不可）',
          code: 'CONSENT_ID_REQUIRED',
        };
      }
      const verified = verifyConsentForSelection(clientConsentId, {
        folders: confirm.selection.folders,
        files: confirm.selection.files,
        reference: confirm.selection.reference,
      });
      if (!verified.ok) {
        return verified;
      }
      confirm.consentId = clientConsentId;
      confirm.analysisWillRun = true;
      confirm.allowContentAnalysis = true;
    } else {
      confirm.consentId = null;
      confirm.analysisWillRun = false;
      confirm.allowContentAnalysis = false;
    }
  } else {
    // Testdata — content runs without minting
    confirm.analysisWillRun = true;
    confirm.allowContentAnalysis = true;
    confirm.consentId = null;
  }

  if (!criticalSafetyAllowsAnalysis() && confirm.analysisWillRun) {
    return {
      ok: false,
      status: 403,
      error: '重大安全チェック未通過のため内容解析を開始できません',
    };
  }

  if (confirm.hasRealData && confirm.analysisWillRun) {
    const consent = getConsent(confirm.consentId);
    if (!consent?.allowContentAnalysis) {
      return {
        ok: false,
        status: 403,
        error:
          '実データの内容解析には、このセッションでの同意が必要です（サーバ側）',
        code: 'REAL_DATA_NEEDS_CONSENT',
      };
    }
  }

  const plan = resolveScanPlan(confirm);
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
    folders: confirm.selection.folders,
    files: confirm.selection.files,
    reference: confirm.selection.reference,
  });

  setImmediate(() => {
    runJob(plan, confirm).catch(() => {
      /* error stored on job */
    });
  });

  return { ok: true, job: getJobState() };
}

async function runJob(plan, confirmPayload) {
  const consent = plan.consentId ? getConsent(plan.consentId) : null;
  const ctx = {
    allowRealContent: Boolean(
      consent?.allowContentAnalysis ||
        (!confirmPayload.hasRealData && plan.contentAllowed),
    ),
    roots: plan.roots || [],
    files: plan.files || [],
    reference: plan.reference || null,
    consentId: plan.consentId || null,
  };

  try {
    await runWithAnalysisContext(ctx, async () => {
      throwIfCancelled();
      setPhase('scan', 10, '選んだ場所だけを調べています…');

      let scanRunId = null;
      let contentRan = false;
      const rootResults = [];
      const cancelFn = () => Boolean(job?.cancelRequested);
      const progressFn = (p) => {
        if (!job?.running) return;
        if (p?.message) job.message = p.message;
        if (p?.phase === 'sha256' && p.total) {
          job.progress = 55 + Math.floor((20 * p.done) / p.total);
        }
        if (p?.phase === 'image' && p.total) {
          job.progress = 75 + Math.floor((12 * p.done) / p.total);
        }
      };

      if (plan.fileOnly) {
        const scan = await runFileListScan(plan.files, {
          maxEntries: config.maxEntries,
        });
        scanRunId = scan.scanRunId;
        rootResults.push({
          target: 'file_list',
          scanRunId,
          summary: scan.summary,
        });
      } else {
        const roots = [...(plan.roots || [])];
        if (!roots.length) {
          throw new Error('調べるフォルダがありません');
        }

        const scan = await runExactRootScan(roots, {
          maxEntries: config.maxEntries,
          maxDepth: config.maxDepth,
          shouldCancel: cancelFn,
          onProgress: (p) => {
            setPhase(
              'scan',
              Math.min(30, 10 + Math.floor((p.total || 0) / 500)),
              `選んだ場所を調べています…（${p.total || 0} 件）`,
            );
          },
        });
        scanRunId = scan.scanRunId;
        rootResults.push({
          target: 'exact_roots',
          roots,
          scanRunId,
          summary: scan.summary,
        });

        if (plan.reference && scanRunId) {
          ensureFileInScan(scanRunId, plan.reference);
        }
      }

      setScanCheckpoint(scanRunId, {
        phase: 'enumerated',
        at: new Date().toISOString(),
      });
      throwIfCancelled();
      let l1 = null;
      let l3 = null;
      let l4 = null;
      let web = null;
      let capacity = null;
      let recommendations = null;

      const contentOk = plan.contentAllowed === true;
      if (scanRunId && contentOk) {
        for (const root of plan.roots || []) {
          const gate = gateContentAnalysis(root, '内容解析', {
            consentId: plan.consentId,
          });
          if (!gate.allowed && confirmPayload.hasRealData) {
            throw new Error(gate.reason || '内容解析が拒否されました');
          }
        }

        contentRan = true;
        setPhase('l1', 35, '名前と大きさで候補を探しています…');
        throwIfCancelled();
        l1 = buildL1Groups(scanRunId);
        setScanCheckpoint(scanRunId, { phase: 'l1', at: new Date().toISOString() });

        setPhase('sha256', 55, '同じ内容のファイルを確かめています…');
        throwIfCancelled();
        l3 = await buildExactHashGroups(scanRunId, {
          shouldCancel: cancelFn,
          onProgress: progressFn,
        });
        setScanCheckpoint(scanRunId, { phase: 'l3', at: new Date().toISOString() });

        setPhase('image', 75, '似た写真を比べています…');
        throwIfCancelled();
        l4 = await buildImageSimilarGroups(scanRunId, {
          shouldCancel: cancelFn,
          onProgress: progressFn,
        });
        setScanCheckpoint(scanRunId, { phase: 'l4', at: new Date().toISOString() });

        setPhase('protect', 88, '守るファイルを記録しています…');
        throwIfCancelled();
        const touchesTestdata = (plan.roots || []).some((r) => {
          try {
            return classifyScanRoot(r).kind === 'testdata';
          } catch {
            return false;
          }
        });
        if (touchesTestdata) {
          try {
            web = applyMockWebProtection();
          } catch {
            web = null;
          }
        }

        setPhase('report', 95, '結果をまとめています…');
        capacity = buildCapacityReport(scanRunId);
        recommendations = buildRecommendations(scanRunId);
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

      // Page AFTER Mode-D filter (GOAL 04-C)
      let l4Page = null;
      if (l4) {
        l4Page = listImageSimilarGroupsFiltered(scanRunId, {
          limit: 30,
          offset: 0,
          referencePath: plan.modeId === 'D' ? plan.reference : null,
        });
      }

      const result = {
        scanRunId,
        contentRan,
        contentBlocked: !contentOk,
        onlineOnlyHeld: true,
        rootResults,
        l1: l1
          ? { built: l1, groups: listL1Groups(scanRunId, 30) }
          : null,
        l3: l3
          ? { built: l3, groups: listExactGroups(scanRunId, 30) }
          : null,
        l4: l4
          ? {
              built: l4,
              groups: l4Page?.groups || [],
              total: l4Page?.total ?? 0,
            }
          : null,
        recommendations,
        webProtect: web
          ? {
              added: web.added.length,
              refs: web.scan.protectedPaths.length,
            }
          : null,
        capacitySeparated: capacity?.capacitySeparated || null,
        modeId: plan.modeId,
        executeEnabled: false,
      };

      setPhase(
        'done',
        100,
        contentRan
          ? '調べ終わりました'
          : '一覧が終わりました（中身のくわしい調べはしていません）',
      );
      setScanCheckpoint(scanRunId, {
        phase: 'done',
        at: new Date().toISOString(),
      });
      job.result = result;
      job.running = false;
      job.error = null;
      pushJobRecord({
        modeId: plan.modeId,
        scanRunId,
        contentRan,
        message: job.message,
        phase: 'done',
      });
      audit('job_done', { scanRunId, contentRan, modeId: plan.modeId });
    });
  } catch (err) {
    const cancelled = err?.code === 'CANCELLED';
    job.running = false;
    job.error = String(err.message || err);
    job.phase = cancelled ? 'cancelled' : 'error';
    job.message = cancelled ? 'キャンセルしました' : job.error;
    job.result = null;
    pushJobRecord({
      modeId: plan.modeId,
      error: job.error,
      cancelled,
      phase: job.phase,
    });
    audit(cancelled ? 'job_cancelled' : 'job_error', { error: job.error });
  }
}

function ensureFileInScan(scanRunId, filePath) {
  const abs = path.resolve(filePath);
  const db = getDb();
  const existing = db
    .prepare(`SELECT id FROM files WHERE scan_run_id = ? AND path = ?`)
    .get(scanRunId, abs);
  if (existing) return;
  audit('reference_missing_from_scan', { scanRunId, path: abs });
}
