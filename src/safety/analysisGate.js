/**
 * Content-analysis gate (GOAL 03).
 * Testdata: allowed when critical safety passes.
 * Real data: requires critical safety PASS + server-side per-session consent.
 * Online-only files remain held at the enumerator / hash filter (locality != local).
 */
import { runCriticalSafetyProbes } from './criticalSafety.js';
import {
  assertContentReadAllowed,
  assertImageAnalysisAllowed,
  classifyScanRoot,
  contentAnalysisAllowedForRoot,
  contentAnalysisEligibleWithConsent,
} from './pathPolicy.js';
import { getConsent } from './sessionConsent.js';

export function criticalSafetyAllowsAnalysis() {
  const probe = runCriticalSafetyProbes();
  return probe.allPass === true;
}

/**
 * Gate for SHA-256 / image / engine content steps.
 * @param {string} rootPath
 * @param {string} [purpose]
 * @param {{ consentId?: string|null, requireConsentForReal?: boolean }} [opts]
 * @returns {{ allowed: boolean, reason?: string, classified?: object, code?: string, needsConsent?: boolean }}
 */
export function gateContentAnalysis(rootPath, purpose = '内容解析', opts = {}) {
  if (!criticalSafetyAllowsAnalysis()) {
    return {
      allowed: false,
      reason: `重大安全チェック未通過のため${purpose}をブロックしました`,
      code: 'CRITICAL_SAFETY_FAIL',
    };
  }
  let classified;
  try {
    classified = classifyScanRoot(rootPath);
  } catch (err) {
    return { allowed: false, reason: String(err.message || err) };
  }

  if (contentAnalysisAllowedForRoot(classified)) {
    return { allowed: true, classified };
  }

  const consent = opts.consentId ? getConsent(opts.consentId) : null;
  const hasConsent = Boolean(consent?.allowContentAnalysis);
  if (contentAnalysisEligibleWithConsent(classified, hasConsent)) {
    return { allowed: true, classified, consented: true, consentId: consent.id };
  }

  return {
    allowed: false,
    reason:
      '実データの内容解析には、重大安全の通過とこのセッションでの同意が必要です',
    classified,
    code: 'REAL_DATA_NEEDS_CONSENT',
    needsConsent: true,
  };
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
