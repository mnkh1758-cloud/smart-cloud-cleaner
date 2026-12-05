/**
 * Server-side cross-compare survey store (GOAL 06 LIVE D).
 * Compare must use these surveys — never trust client-supplied hashes.
 */
import crypto from 'node:crypto';

const TTL_MS = 2 * 60 * 60 * 1000;

/** @type {Map<string, object>} */
const surveys = new Map();

function prune() {
  const now = Date.now();
  for (const [id, row] of surveys) {
    if (row.expiresAt <= now) surveys.delete(id);
  }
}

/**
 * Persist a server-built survey. Returns opaque surveyId.
 * @param {object} survey
 * @param {object} [meta]
 */
export function putSurvey(survey, meta = {}) {
  prune();
  const id = crypto.randomBytes(16).toString('hex');
  const row = {
    id,
    provider: String(survey.provider || 'unknown'),
    complete: survey.complete === true,
    files: Array.isArray(survey.files) ? survey.files.map(sanitizeFile) : [],
    source: meta.source || 'server',
    createdAt: Date.now(),
    expiresAt: Date.now() + TTL_MS,
  };
  surveys.set(id, row);
  return id;
}

/**
 * Strip anything a future caller might try to smuggle; keep metadata only.
 */
function sanitizeFile(f) {
  return {
    id: f.id || f.remoteId || f.path || null,
    remoteId: f.remoteId || null,
    path: f.path || null,
    name: f.name || null,
    logicalSize: f.logicalSize == null ? null : f.logicalSize,
    checksumAlgo: f.checksumAlgo || null,
    checksum: f.checksum || null,
    mimeType: f.mimeType || null,
    isNativeGoogleDoc: Boolean(f.isNativeGoogleDoc),
    isShortcut: Boolean(f.isShortcut),
    locality: f.locality || null,
    protected: Boolean(f.protected),
    isDir: Boolean(f.isDir),
  };
}

export function getSurvey(surveyId) {
  prune();
  if (!surveyId) return null;
  const row = surveys.get(String(surveyId));
  if (!row) return null;
  return {
    provider: row.provider,
    complete: row.complete,
    files: row.files.map((f) => ({ ...f })),
    id: row.id,
    source: row.source,
  };
}

export function deleteSurvey(surveyId) {
  return surveys.delete(String(surveyId));
}

export function clearSurveys() {
  surveys.clear();
}

/**
 * Reject client bodies that try to supply authoritative checksums.
 * @param {object} body
 */
export function rejectClientHashPayload(body = {}) {
  const left = body.left;
  const right = body.right;
  const hasClientFiles =
    (left && Array.isArray(left.files) && left.files.length > 0) ||
    (right && Array.isArray(right.files) && right.files.length > 0);
  if (hasClientFiles && !body.allowClientSurveysForTest) {
    const err = new Error(
      'クライアント送信のハッシュ／調査結果は信頼しません。サーバー側 surveyId を使ってください。',
    );
    err.code = 'CLIENT_HASH_REJECTED';
    err.status = 400;
    throw err;
  }
  return true;
}
