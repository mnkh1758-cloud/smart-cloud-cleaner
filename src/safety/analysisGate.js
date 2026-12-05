/**
 * Content-analysis gate (GOAL 02).
 * Real-data content analysis is refused until GOAL 03.
 * If critical safety fails, analysis wiring is blocked.
 */
import { runCriticalSafetyProbes } from './criticalSafety.js';
import {
  assertContentReadAllowed,
  assertImageAnalysisAllowed,
  classifyScanRoot,
  contentAnalysisAllowedForRoot,
} from './pathPolicy.js';

export function criticalSafetyAllowsAnalysis() {
  const probe = runCriticalSafetyProbes();
  return probe.allPass === true;
}

/**
 * Gate for SHA-256 / image / engine content steps.
 * @returns {{ allowed: boolean, reason?: string, classified?: object }}
 */
export function gateContentAnalysis(rootPath, purpose = '内容解析') {
  if (!criticalSafetyAllowsAnalysis()) {
    return {
      allowed: false,
      reason: `重大安全チェック未通過のため${purpose}をブロックしました`,
    };
  }
  let classified;
  try {
    classified = classifyScanRoot(rootPath);
  } catch (err) {
    return { allowed: false, reason: String(err.message || err) };
  }
  if (!contentAnalysisAllowedForRoot(classified)) {
    return {
      allowed: false,
      reason:
        '実データの内容解析は GOAL 03 まで拒否します（testdata のみ自動解析可）',
      classified,
      code: 'REAL_DATA_ANALYSIS_BLOCKED',
    };
  }
  return { allowed: true, classified };
}

export function assertGateContentPath(filePath, purpose = '内容読み取り') {
  if (!criticalSafetyAllowsAnalysis()) {
    throw new Error(`重大安全チェック未通過のため${purpose}をブロックしました`);
  }
  return assertContentReadAllowed(filePath, purpose);
}

export function assertGateImagePath(filePath) {
  if (!criticalSafetyAllowsAnalysis()) {
    throw new Error('重大安全チェック未通過のため画像解析をブロックしました');
  }
  return assertImageAnalysisAllowed(filePath);
}
