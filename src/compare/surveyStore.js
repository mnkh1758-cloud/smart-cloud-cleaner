/**
 * Server-side cross-compare survey store (GOAL 06 LIVE FINAL).
 * Compare must use these surveys — never trust client-supplied hashes.
 * Tracks account / storage / mock-vs-real / scope metadata per survey.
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
 * True only in test / explicit opt-in. Distribute builds never honor
 * allowClientSurveysForTest from the wire.
 */
export function clientSurveysAllowedForTest() {
  return (
    process.env.NODE_ENV === 'test' ||
    process.env.SCC_ALLOW_CLIENT_SURVEYS_FOR_TEST === '1'
  );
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
    account: meta.account || survey.account || null,
    storage: meta.storage || survey.storage || survey.provider || null,
    mock: meta.mock === true || survey.mock === true,
    scope: meta.scope || survey.scope || null,
    folderId: meta.folderId || survey.folderId || null,
    rootPath: meta.rootPath || survey.rootPath || null,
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
    account: row.account,
    storage: row.storage,
    mock: row.mock === true,
    scope: row.scope,
    folderId: row.folderId,
    rootPath: row.rootPath,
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
 * allowClientSurveysForTest is ignored outside test / explicit env.
 * @param {object} body
 */
export function rejectClientHashPayload(body = {}) {
  const left = body.left;
  const right = body.right;
  const hasClientFiles =
    (left && Array.isArray(left.files) && left.files.length > 0) ||
    (right && Array.isArray(right.files) && right.files.length > 0);
  const allowTest =
    body.allowClientSurveysForTest === true && clientSurveysAllowedForTest();
  if (hasClientFiles && !allowTest) {
    const err = new Error(
      'クライアント送信のハッシュ／調査結果は信頼しません。サーバー側 surveyId を使ってください。',
    );
    err.code = 'CLIENT_HASH_REJECTED';
    err.status = 400;
    throw err;
  }
  return true;
}
