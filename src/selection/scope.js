/**
 * Scope confirmation (GOAL 02-C/D).
 */
import path from 'node:path';
import { validateSelection, getMode } from './modes.js';
import { classifyScanRoot, contentAnalysisAllowedForRoot } from '../safety/pathPolicy.js';
import { gateContentAnalysis } from '../safety/analysisGate.js';
import { config } from '../config.js';

function classifyPath(p) {
  try {
    return classifyScanRoot(p);
  } catch {
    return { kind: 'missing', contentHashAllowed: false, abs: path.resolve(p) };
  }
}

/**
 * Build a human-readable confirm payload. Does not start analysis.
 */
export function buildScopeConfirm(modeId, selection) {
  const validated = validateSelection(modeId, selection);
  if (!validated.ok) {
    return { ok: false, errors: validated.errors };
  }

  const { folders, files, reference } = validated.selection;
  const roots = [...folders];
  if (reference) {
    /* reference is a file; search scope is folders */
  }

  const classifiedRoots = roots.map((r) => {
    const c = classifyPath(r);
    const gate = gateContentAnalysis(c.abs || r);
    return {
      path: c.abs || path.resolve(r),
      kind: c.kind,
      contentAnalysisAllowed: gate.allowed === true,
      gateReason: gate.allowed ? null : gate.reason,
      gateCode: gate.code || null,
    };
  });

  const anyRealBlocked = classifiedRoots.some((r) => !r.contentAnalysisAllowed);
  const allTestdata =
    classifiedRoots.length > 0 &&
    classifiedRoots.every((r) => r.kind === 'testdata' && r.contentAnalysisAllowed);

  // Mode C: files only — gate each file's parent root class
  let fileGates = [];
  if (files.length) {
    fileGates = files.map((f) => {
      const abs = path.resolve(f);
      const underTd = abs
        .toLowerCase()
        .startsWith(path.resolve(config.testDataDir).toLowerCase() + path.sep) ||
        abs.toLowerCase() === path.resolve(config.testDataDir).toLowerCase();
      const gate = underTd
        ? gateContentAnalysis(config.testDataDir)
        : {
            allowed: false,
            reason:
              '実データの内容解析は GOAL 03 まで拒否します（testdata のみ自動解析可）',
            code: 'REAL_DATA_ANALYSIS_BLOCKED',
          };
      return {
        path: abs,
        contentAnalysisAllowed: gate.allowed === true,
        gateReason: gate.allowed ? null : gate.reason,
        gateCode: gate.code || null,
      };
    });
  }

  const analysisWillRun =
    (allTestdata && classifiedRoots.length > 0) ||
    (fileGates.length > 0 && fileGates.every((f) => f.contentAnalysisAllowed));

  const mode = getMode(modeId);
  return {
    ok: true,
    mode,
    selection: validated.selection,
    classifiedRoots,
    fileGates,
    analysisWillRun,
    anyRealBlocked,
    confirmMessage: analysisWillRun
      ? 'テスト用データだけを調べます。次へ進んでよろしいですか？'
      : '選んだ場所は実データのため、今は一覧（名前や大きさ）だけです。中身のくわしい調べはまだできません。続けますか？',
    easyLabels: {
      mode: mode.label,
      folders: folders.map((f) => path.basename(f) || f),
      files: files.map((f) => path.basename(f)),
      reference: reference ? path.basename(reference) : null,
    },
  };
}

/**
 * Resolve primary scan root for a confirmed scope (metadata scan).
 * Content steps remain gated.
 */
export function resolveScanPlan(confirm) {
  if (!confirm?.ok) throw new Error('範囲確認が取れていません');
  const mode = confirm.mode;
  const folders = confirm.selection.folders || [];
  const files = confirm.selection.files || [];

  if (mode.id === 'C') {
    // Scan parent of files if under testdata; else refuse content, metadata of parents
    const parents = [...new Set(files.map((f) => path.dirname(f)))];
    return {
      modeId: mode.id,
      roots: parents,
      files,
      contentAllowed: confirm.analysisWillRun,
    };
  }

  return {
    modeId: mode.id,
    roots: folders,
    files: files,
    reference: confirm.selection.reference || null,
    contentAllowed: confirm.analysisWillRun,
  };
}

export { contentAnalysisAllowedForRoot };
