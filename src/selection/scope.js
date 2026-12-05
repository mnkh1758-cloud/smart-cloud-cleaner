/**
 * Scope confirmation (GOAL 03-A/C/D).
 * Server rebuilds confirm from selection — never trusts client analysis flags.
 */
import path from 'node:path';
import { validateSelection, getMode } from './modes.js';
import {
  classifyScanRoot,
  contentAnalysisAllowedForRoot,
} from '../safety/pathPolicy.js';
import { gateContentAnalysis } from '../safety/analysisGate.js';
import {
  issueConsent,
  selectionHasNonTestdata,
} from '../safety/sessionConsent.js';
import { config } from '../config.js';

function classifyPath(p) {
  try {
    return classifyScanRoot(p);
  } catch {
    return { kind: 'missing', contentHashAllowed: false, abs: path.resolve(p) };
  }
}

function pathUnderTestdata(p) {
  const abs = path.resolve(p);
  const td = path.resolve(config.testDataDir);
  const prefix = td.endsWith(path.sep) ? td : td + path.sep;
  return (
    abs.toLowerCase() === td.toLowerCase() ||
    abs.toLowerCase().startsWith(prefix.toLowerCase())
  );
}

/**
 * Build a human-readable confirm payload. Does not start analysis.
 * @param {string} modeId
 * @param {object} selection
 * @param {{ allowContentAnalysis?: boolean }} [opts]
 */
export function buildScopeConfirm(modeId, selection, opts = {}) {
  const validated = validateSelection(modeId, selection);
  if (!validated.ok) {
    return { ok: false, errors: validated.errors };
  }

  const { folders, files, reference } = validated.selection;
  const roots = [...folders];

  const classifiedRoots = roots.map((r) => {
    const c = classifyPath(r);
    const gate = gateContentAnalysis(c.abs || r);
    return {
      path: c.abs || path.resolve(r),
      kind: c.kind,
      contentAnalysisAllowed: gate.allowed === true,
      needsConsent: gate.needsConsent === true,
      gateReason: gate.allowed ? null : gate.reason,
      gateCode: gate.code || null,
    };
  });

  let fileGates = [];
  if (files.length) {
    fileGates = files.map((f) => {
      const abs = path.resolve(f);
      const underTd = pathUnderTestdata(abs);
      const gate = underTd
        ? gateContentAnalysis(config.testDataDir)
        : gateContentAnalysis(path.dirname(abs));
      return {
        path: abs,
        contentAnalysisAllowed: gate.allowed === true,
        needsConsent: gate.needsConsent === true,
        gateReason: gate.allowed ? null : gate.reason,
        gateCode: gate.code || null,
      };
    });
  }

  const hasReal = selectionHasNonTestdata({ folders, files, reference });
  const wantContent = opts.allowContentAnalysis === true;

  let consent = null;
  if (wantContent || !hasReal) {
    consent = issueConsent({
      modeId,
      folders,
      files,
      reference,
      allowContentAnalysis: hasReal ? wantContent : true,
    });
  }

  const analysisWillRun = hasReal
    ? Boolean(consent?.allowContentAnalysis && consent?.consentId)
    : classifiedRoots.length + fileGates.length > 0
      ? (classifiedRoots.length === 0 ||
          classifiedRoots.every((r) => r.kind === 'testdata')) &&
        (fileGates.length === 0 ||
          fileGates.every((f) => pathUnderTestdata(f.path)))
      : false;

  // Testdata without explicit consent object still runs content
  const testdataAnalysis =
    !hasReal &&
    ((classifiedRoots.length > 0 &&
      classifiedRoots.every((r) => r.kind === 'testdata')) ||
      (fileGates.length > 0 &&
        fileGates.every((f) => pathUnderTestdata(f.path))));

  const willRun = testdataAnalysis || analysisWillRun;

  const mode = getMode(modeId);
  let confirmMessage;
  if (testdataAnalysis) {
    confirmMessage =
      'テスト用データだけを調べます。中身の照合も行います。次へ進んでよろしいですか？';
  } else if (willRun) {
    confirmMessage =
      '選んだ場所の中身を調べます（このセッションだけの同意）。オンライン専用ファイルは読みません。続けますか？';
  } else if (hasReal) {
    confirmMessage =
      '選んだ場所は実データです。同意なしでは名前や大きさの一覧だけです。中身を調べるには下の同意が必要です。';
  } else {
    confirmMessage = 'この内容で進んでよろしいですか？';
  }

  return {
    ok: true,
    mode,
    selection: validated.selection,
    classifiedRoots,
    fileGates,
    hasRealData: hasReal,
    needsContentConsent: hasReal,
    allowContentAnalysis: willRun,
    analysisWillRun: willRun,
    anyRealBlocked: hasReal && !willRun,
    consentId: consent?.consentId || null,
    consentMessage: consent?.message || null,
    confirmMessage,
    easyLabels: {
      mode: mode.label,
      folders: folders.map((f) => path.basename(f) || f),
      files: files.map((f) => path.basename(f)),
      reference: reference ? path.basename(reference) : null,
    },
  };
}

/**
 * Rebuild confirm on the server from raw selection (distrust client payload).
 * @param {object} body
 * @param {{ mintConsent?: boolean }} [opts]
 *   mintConsent=false (job start): never mint from client flags; attach verified consentId only.
 */
export function rebuildConfirmFromClient(body, opts = {}) {
  const mintConsent = opts.mintConsent !== false;
  const wantContent =
    body?.allowContentAnalysis === true ||
    body?.confirm?.allowContentAnalysis === true;
  const consentId =
    body?.consentId || body?.confirm?.consentId || null;

  if (!mintConsent) {
    // Job-start path: rebuild scope without minting; content only if verified consent attached later
    const confirm = buildScopeConfirm(
      body?.modeId || body?.confirm?.mode?.id,
      {
        folders: body?.folders || body?.confirm?.selection?.folders || [],
        files: body?.files || body?.confirm?.selection?.files || [],
        reference:
          body?.reference || body?.confirm?.selection?.reference || null,
      },
      { allowContentAnalysis: false },
    );
    if (!confirm.ok) return confirm;
    confirm.requestedConsentId = consentId || null;
    confirm.clientWantedContent = wantContent === true;
    return confirm;
  }

  return buildScopeConfirm(
    body?.modeId || body?.confirm?.mode?.id,
    {
      folders: body?.folders || body?.confirm?.selection?.folders || [],
      files: body?.files || body?.confirm?.selection?.files || [],
      reference:
        body?.reference || body?.confirm?.selection?.reference || null,
    },
    { allowContentAnalysis: wantContent },
  );
}

/**
 * Resolve primary scan plan for a confirmed scope.
 * Content steps remain gated by consent + path policy.
 */
export function resolveScanPlan(confirm) {
  if (!confirm?.ok) throw new Error('範囲確認が取れていません');
  const mode = confirm.mode;
  const folders = confirm.selection.folders || [];
  const files = confirm.selection.files || [];

  if (mode.id === 'C') {
    return {
      modeId: mode.id,
      roots: [],
      files,
      fileOnly: true,
      contentAllowed: confirm.analysisWillRun === true,
      consentId: confirm.consentId || null,
    };
  }

  return {
    modeId: mode.id,
    roots: folders,
    files: files,
    reference: confirm.selection.reference || null,
    fileOnly: false,
    contentAllowed: confirm.analysisWillRun === true,
    consentId: confirm.consentId || null,
  };
}

export { contentAnalysisAllowedForRoot };
