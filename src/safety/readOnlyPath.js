/**
 * GOAL 06 LIVE-B — real-folder read-only path readiness.
 * Agent / Cursor never picks real folders. Without a user-named folder,
 * only artificial fixtures under the app data tree are verified → real paths NOT RUN.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { LocalFolderProvider } from '../providers/LocalFolderProvider.js';
import {
  assertContentReadAllowed,
  classifyScanRoot,
  contentAnalysisEligibleWithConsent,
} from './pathPolicy.js';
import { gateContentAnalysis } from './analysisGate.js';
import { issueConsent, clearConsent, getConsent } from './sessionConsent.js';
import { runWithAnalysisContext } from './analysisContext.js';
import { sha256File } from '../hash/sha256.js';

/** Cursor/agent must never invent or pick a user photo/library folder. */
export const AGENT_PICKS_REAL_FOLDERS = false;

/**
 * Artificial local_folder root under app data (not testdata, not user photos).
 * Safe for consent-gated content checks without touching real libraries.
 */
export function artificialLocalFolderRoot() {
  return path.join(config.dataDir, 'g06l-artificial-read');
}

export function ensureArtificialLocalFolder() {
  const root = artificialLocalFolderRoot();
  fs.mkdirSync(root, { recursive: true });
  const a = path.join(root, 'a.txt');
  const b = path.join(root, 'b.txt');
  const payload = Buffer.from('G06L-B artificial dup payload\n', 'utf8');
  fs.writeFileSync(a, payload);
  fs.writeFileSync(b, payload);
  fs.writeFileSync(path.join(root, 'unique.txt'), Buffer.from('G06L-B unique\n'));
  return { root, files: [a, b] };
}

/**
 * Run artificial read-safety smoke (metadata + gated content).
 * Does not open OneDrive libraries or user-named folders.
 */
export async function verifyArtificialReadSafety() {
  if (config.realOrganizeEnabled) {
    return {
      ok: false,
      code: 'REAL_ORGANIZE_MUST_STAY_OFF',
      agentPicksRealFolders: AGENT_PICKS_REAL_FOLDERS,
    };
  }

  const { root, files } = ensureArtificialLocalFolder();
  const classified = classifyScanRoot(root);
  if (classified.kind !== 'local_folder') {
    return {
      ok: false,
      code: 'ARTIFICIAL_NOT_LOCAL_FOLDER',
      classified,
      note: 'expected artificial root to classify as local_folder',
    };
  }
  if (classified.contentHashAllowed !== false) {
    return {
      ok: false,
      code: 'CONTENT_SHOULD_NEED_CONSENT',
      classified,
    };
  }

  // Metadata enumeration (read-only) must work without content consent
  const provider = new LocalFolderProvider(root);
  let fileCount = 0;
  await provider.enumerateMetadata({ maxEntries: 50, maxDepth: 4 }, (e) => {
    if (!e.isDir) fileCount += 1;
  });
  if (fileCount < 2) {
    return { ok: false, code: 'METADATA_ENUM_TOO_FEW', fileCount };
  }

  const gateNoConsent = gateContentAnalysis(root, '内容解析', {});
  if (gateNoConsent.allowed) {
    return { ok: false, code: 'GATE_ALLOWED_WITHOUT_CONSENT', gateNoConsent };
  }
  if (gateNoConsent.code !== 'REAL_DATA_NEEDS_CONSENT') {
    return { ok: false, code: 'UNEXPECTED_GATE', gateNoConsent };
  }

  let contentBlocked = false;
  try {
    assertContentReadAllowed(files[0]);
  } catch {
    contentBlocked = true;
  }
  if (!contentBlocked) {
    return { ok: false, code: 'CONTENT_READ_WITHOUT_CONSENT' };
  }

  // With session consent + analysis context, content read of artificial files OK
  const issued = issueConsent({
    modeId: 'A',
    folders: [root],
    files: [],
    reference: null,
    allowContentAnalysis: true,
  });
  if (!issued.ok || !issued.consentId) {
    return { ok: false, code: 'CONSENT_ISSUE_FAILED', issued };
  }

  const consent = getConsent(issued.consentId);
  const eligible = contentAnalysisEligibleWithConsent(classified, true);
  if (!eligible) {
    clearConsent(issued.consentId);
    return { ok: false, code: 'NOT_ELIGIBLE_WITH_CONSENT' };
  }

  let digest = null;
  await runWithAnalysisContext(
    {
      allowRealContent: true,
      roots: [root],
      files: [],
      reference: null,
      consentId: issued.consentId,
    },
    async () => {
      const allowed = assertContentReadAllowed(files[0]);
      digest = await sha256File(allowed);
    },
  );

  clearConsent(issued.consentId);

  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) {
    return { ok: false, code: 'HASH_FAILED', digest };
  }

  return {
    ok: true,
    agentPicksRealFolders: AGENT_PICKS_REAL_FOLDERS,
    realOrganizeEnabled: false,
    artificialRoot: root,
    classified: classified.kind,
    metadataFiles: fileCount,
    consentGatedContent: true,
    sha256Verified: true,
    realFolderPick: 'NOT_RUN',
    note:
      '実フォルダはユーザー指定が無いため未実施。人工 local_folder のみ検証済み。',
  };
}

export function readSafetyStatus() {
  return {
    phase: 'GOAL-06-DESKTOP',
    agentPicksRealFolders: AGENT_PICKS_REAL_FOLDERS,
    realOrganizeEnabled: config.realOrganizeEnabled === true,
    realFolderPick: process.env.SCC_NAMED_REAL_FOLDER
      ? 'NAMED_BY_USER'
      : 'NOT_RUN',
    namedFolderEnv: Boolean(process.env.SCC_NAMED_REAL_FOLDER),
    artificialRoot: artificialLocalFolderRoot(),
    policy:
      'metadata may enumerate consented/selected roots; content/hash/image/thumbs need testdata or session consent; no delete/migrate',
  };
}
