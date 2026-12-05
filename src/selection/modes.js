/**
 * Investigation modes A–D (GOAL 02-C).
 * E (cloud cross) is future-only.
 */
export const MODES = Object.freeze({
  A: {
    id: 'A',
    label: 'フォルダの中を調べる',
    description: '選んだフォルダの中だけで、似たファイルや同じファイルを探します。',
    needsFolders: true,
    needsFiles: false,
    needsReference: false,
  },
  B: {
    id: 'B',
    label: 'いくつかのフォルダを比べる',
    description: '選んだ複数のフォルダをまたいで、同じファイルがないか調べます。',
    needsFolders: true,
    needsFiles: false,
    needsReference: false,
  },
  C: {
    id: 'C',
    label: '選んだファイルどうしを比べる',
    description: '選んだファイルだけを比べます。',
    needsFolders: false,
    needsFiles: true,
    needsReference: false,
  },
  D: {
    id: 'D',
    label: 'このファイルに似たものを探す',
    description: '基準のファイルに似たものを、選んだフォルダの中から探します（PC全体はしません）。',
    needsFolders: true,
    needsFiles: false,
    needsReference: true,
  },
});

export function listModes() {
  return Object.values(MODES).map((m) => ({
    ...m,
    googleFutureOnly: false,
  }));
}

export function getMode(id) {
  const m = MODES[String(id || '').toUpperCase()];
  if (!m) throw new Error(`不明な調査モード: ${id}`);
  return m;
}

/**
 * Validate selection against mode requirements before confirm.
 */
export function validateSelection(modeId, selection) {
  const mode = getMode(modeId);
  const folders = Array.isArray(selection?.folders) ? selection.folders : [];
  const files = Array.isArray(selection?.files) ? selection.files : [];
  const reference = selection?.reference || null;
  const errors = [];

  if (mode.needsFolders && folders.length < 1) {
    errors.push('フォルダを選んでください');
  }
  if (mode.id === 'B' && folders.length < 2) {
    errors.push('比べるフォルダを2つ以上選んでください');
  }
  if (mode.needsFiles && files.length < 2) {
    errors.push('比べるファイルを2つ以上選んでください');
  }
  if (mode.needsReference && !reference) {
    errors.push('基準にするファイルを選んでください');
  }
  if (mode.needsReference && folders.length < 1) {
    errors.push('探す範囲のフォルダを選んでください（PC全体はできません）');
  }

  return {
    ok: errors.length === 0,
    errors,
    mode,
    selection: { folders, files, reference },
  };
}
