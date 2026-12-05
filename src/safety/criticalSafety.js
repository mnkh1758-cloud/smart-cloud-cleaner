/**
 * GOAL 01 critical safety inventory — machine-checkable invariants.
 * Checklist fields are derived from real probes (no fixed true).
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import {
  AUTO_SCAN_ON_START,
  assertContentReadAllowed,
  assertImageAnalysisAllowed,
  assertWritablePath,
  allowedWriteRoots,
  classifyScanRoot,
} from './pathPolicy.js';
import { probeDestructiveActionsBlocked } from './forbiddenActions.js';

function probeNoAutoScan() {
  return AUTO_SCAN_ON_START === false;
}

function probeWriteRootsLimited() {
  try {
    assertWritablePath(path.join(config.dataDir, 'probe.sqlite'));
    assertWritablePath(path.join(config.testDataDir, 'probe.bmp'));
    assertWritablePath(path.join(config.logsDir, 'probe.log'));
    assertWritablePath(path.join(config.reportsDir, 'probe.json'));
    try {
      assertWritablePath(path.join(config.oneDriveRoot, 'must-fail.bin'));
      return false;
    } catch {
      /* expected */
    }
    // Desktop / other project paths must not be writable
    const desktop = path.join(
      process.env.USERPROFILE || '',
      'Desktop',
      'must-fail.bin',
    );
    if (desktop && process.env.USERPROFILE) {
      try {
        assertWritablePath(desktop);
        return false;
      } catch {
        /* expected */
      }
    }
    return allowedWriteRoots().length === 4;
  } catch {
    return false;
  }
}

function probeOnedriveContentAndImageGated() {
  let contentOk = false;
  try {
    assertContentReadAllowed(path.join(config.oneDriveRoot, 'x.jpg'));
  } catch {
    contentOk = true;
  }
  let imageOk = false;
  try {
    assertImageAnalysisAllowed(path.join(config.oneDriveRoot, 'x.bmp'));
  } catch {
    imageOk = true;
  }
  const odClass = classifyScanRoot(config.oneDriveRoot);
  return contentOk && imageOk && odClass.contentHashAllowed === false;
}

function probeLocalhostOnly() {
  return config.host === '127.0.0.1';
}

/** Run throw/return assertions used by automated tests. */
export function runCriticalSafetyProbes() {
  const results = [
    { id: 'A', name: '起動時自動調査なし', ok: probeNoAutoScan() },
    {
      id: 'B',
      name: '破壊操作は拒否（実装プローブ）',
      ok: probeDestructiveActionsBlocked(),
    },
    {
      id: 'C',
      name: '実 OneDrive 内容・画像ゲート',
      ok: probeOnedriveContentAndImageGated(),
    },
    { id: 'D', name: '書き込み境界', ok: probeWriteRootsLimited() },
    { id: 'E', name: 'localhost bind', ok: probeLocalhostOnly() },
  ];

  const byId = Object.fromEntries(results.map((r) => [r.id, r.ok]));
  const checklist = {
    phase: config.phase,
    A_noAutoScanOnStart: byId.A === true,
    B_destructiveActionsBlocked: byId.B === true,
    C_onedriveContentAndImageGated: byId.C === true,
    D_writeRootsLimited: byId.D === true,
    E_localhostOnly: byId.E === true,
    writeRoots: ['data', 'logs', 'reports', 'testdata'],
    imageFormats: ['.bmp', '.jpg', '.jpeg', '.png', '.webp'],
    hashing: 'testdata-only',
    imageAnalysis: 'testdata-only',
    oneDriveRootExistsAsPath: Boolean(
      config.oneDriveRoot && fs.existsSync(config.oneDriveRoot),
    ),
  };

  const allPass = results.every((r) => r.ok);
  return { allPass, results, checklist };
}

/** Snapshot checklist derived from live probes (never fixed true). */
export function criticalSafetyChecklist() {
  return runCriticalSafetyProbes().checklist;
}
