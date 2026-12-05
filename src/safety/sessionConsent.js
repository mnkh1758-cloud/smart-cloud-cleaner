/**
 * Server-side per-session consent for real-data content analysis (GOAL 03-D).
 * Client flags alone never unlock content reads.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { config } from '../config.js';
import { classifyScanRoot } from './pathPolicy.js';
import { runCriticalSafetyProbes } from './criticalSafety.js';

function criticalSafetyOk() {
  return runCriticalSafetyProbes().allPass === true;
}

/** @type {Map<string, object>} */
const sessions = new Map();
const TTL_MS = 2 * 60 * 60 * 1000;

function prune() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.expiresAt <= now) sessions.delete(id);
  }
}

function pathIsUnderTestdata(p) {
  const abs = path.resolve(p);
  const td = path.resolve(config.testDataDir);
  const prefix = td.endsWith(path.sep) ? td : td + path.sep;
  if (abs.toLowerCase() === td.toLowerCase()) return true;
  if (abs.toLowerCase().startsWith(prefix.toLowerCase())) return true;
  try {
    return classifyScanRoot(path.dirname(abs)).kind === 'testdata';
  } catch {
    return false;
  }
}

export function selectionHasNonTestdata({
  folders = [],
  files = [],
  reference = null,
}) {
  for (const r of folders) {
    try {
      if (classifyScanRoot(r).kind !== 'testdata') return true;
    } catch {
      return true;
    }
  }
  for (const f of files) {
    if (!pathIsUnderTestdata(f)) return true;
  }
  if (reference && !pathIsUnderTestdata(reference)) return true;
  return false;
}

/**
 * Issue consent after explicit user confirm (server-side).
 * Testdata needs no consent id. Real data needs allowContentAnalysis === true.
 */
export function issueConsent(payload) {
  prune();
  const modeId = payload?.modeId;
  const folders = Array.isArray(payload?.folders)
    ? payload.folders.map((f) => path.resolve(f))
    : [];
  const files = Array.isArray(payload?.files)
    ? payload.files.map((f) => path.resolve(f))
    : [];
  const reference = payload?.reference ? path.resolve(payload.reference) : null;
  const allowContentAnalysis = payload?.allowContentAnalysis === true;

  if (!criticalSafetyOk()) {
    return {
      ok: false,
      status: 403,
      error: '重大安全チェック未通過のため内容解析の同意を受け付けられません',
    };
  }

  const hasNonTestdata = selectionHasNonTestdata({ folders, files, reference });

  if (!hasNonTestdata) {
    return {
      ok: true,
      consentId: null,
      allowContentAnalysis: true,
      metadataOnly: false,
      testdataOnly: true,
      message: 'テスト用データのため内容解析できます',
    };
  }

  if (!allowContentAnalysis) {
    return {
      ok: true,
      consentId: null,
      allowContentAnalysis: false,
      metadataOnly: true,
      message: '実データのため、一覧のみ行います（中身の同意なし）',
    };
  }

  const id = crypto.randomBytes(16).toString('hex');
  const session = {
    id,
    modeId,
    roots: folders,
    files,
    reference,
    allowContentAnalysis: true,
    createdAt: Date.now(),
    expiresAt: Date.now() + TTL_MS,
  };
  sessions.set(id, session);
  return {
    ok: true,
    consentId: id,
    allowContentAnalysis: true,
    metadataOnly: false,
    message: 'このセッションに限り、選んだ範囲の中身解析を許可します',
    expiresAt: session.expiresAt,
  };
}

export function getConsent(consentId) {
  prune();
  if (!consentId) return null;
  return sessions.get(String(consentId)) || null;
}

export function clearAllConsents() {
  sessions.clear();
}
