/**
 * Filename normalization for display / duplicate matching keys.
 * Does NOT rename real files.
 */

const COPY_SUFFIX_RE =
  /(?:\s*[\(\（]\s*\d+\s*[\)\）]|\s*[-_ ]\s*(?:コピー|copy|Copy|COPY)(?:\s*\d+)?|\s*_copy(?:\s*\d+)?)$/i;

const RESERVED_WIN = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

const FORBIDDEN_CHARS_RE = /[<>:"/\\|?*\u0000-\u001f]/g;

function toHalfWidthAscii(s) {
  return s.replace(/[\uff01-\uff5e]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
}

/**
 * @param {string} originalName
 * @returns {{
 *   original_name: string,
 *   normalized_key: string,
 *   base_key: string,
 *   suggested_name: string,
 *   extension: string,
 *   copy_suspect: boolean,
 *   warnings: string[]
 * }}
 */
export function normalizeFilename(originalName) {
  const original_name = String(originalName ?? '');
  const warnings = [];
  let name = original_name.normalize('NFKC');
  name = toHalfWidthAscii(name);
  name = name.replace(/\u3000/g, ' ');
  name = name.replace(/[ \t\f\v]+/g, ' ').trim();

  if (/[. ]$/.test(name)) {
    warnings.push('末尾のドットまたは空白は Windows で問題になりやすい');
  }

  const extMatch = name.match(/^(.*?)(\.[^.]+)?$/);
  let stem = extMatch?.[1] ?? name;
  let extension = (extMatch?.[2] ?? '').toLowerCase();

  let copy_suspect = false;
  let prev;
  do {
    prev = stem;
    if (COPY_SUFFIX_RE.test(stem)) {
      copy_suspect = true;
      stem = stem.replace(COPY_SUFFIX_RE, '').trim();
    }
  } while (stem !== prev);

  stem = stem.replace(/[ \t]+/g, ' ').trim();
  const suggestedStem = stem || 'unnamed';
  const suggested_name = `${suggestedStem}${extension}`;

  const baseForReserved = suggestedStem.toUpperCase();
  if (RESERVED_WIN.has(baseForReserved)) {
    warnings.push(`予約デバイス名の疑い: ${baseForReserved}`);
  }
  if (FORBIDDEN_CHARS_RE.test(suggested_name)) {
    warnings.push('Windows 禁止文字を含む');
  }

  const normalized_key = `${suggestedStem.toLowerCase()}${extension}`;
  const base_key = suggestedStem.toLowerCase();

  return {
    original_name,
    normalized_key,
    base_key,
    suggested_name,
    extension,
    copy_suspect,
    warnings,
  };
}

/** Matching key for L1: size + this key */
export function l1Key(logicalSize, originalName) {
  const n = normalizeFilename(originalName);
  return `${Number(logicalSize)}::${n.normalized_key}`;
}
