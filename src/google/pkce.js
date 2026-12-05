/**
 * Desktop OAuth PKCE + state helpers (GOAL 06 LIVE C).
 * No real GCP project create — callers supply clientId when approved.
 */
import crypto from 'node:crypto';

const VERIFIER_BYTES = 32;
const STATE_BYTES = 24;

/**
 * RFC 7636 code_verifier (43–128 chars from unreserved set).
 */
export function generateCodeVerifier() {
  return crypto
    .randomBytes(VERIFIER_BYTES)
    .toString('base64url')
    .replace(/=+$/, '');
}

/**
 * S256 code_challenge = BASE64URL(SHA256(verifier)).
 * @param {string} verifier
 */
export function codeChallengeS256(verifier) {
  return crypto.createHash('sha256').update(String(verifier), 'utf8').digest('base64url');
}

export function generateOAuthState() {
  return crypto.randomBytes(STATE_BYTES).toString('base64url');
}

/**
 * Constant-time-ish state compare. Reject empty / mismatch.
 * @param {string} expected
 * @param {string} received
 */
export function verifyOAuthState(expected, received) {
  const a = String(expected || '');
  const b = String(received || '');
  if (!a || !b || a.length !== b.length) {
    const err = new Error('OAuth state が一致しません（拒否）');
    err.code = 'OAUTH_STATE_MISMATCH';
    throw err;
  }
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    const err = new Error('OAuth state が一致しません（拒否）');
    err.code = 'OAUTH_STATE_MISMATCH';
    throw err;
  }
  return true;
}

/**
 * Build Google authorization URL (auth-code + PKCE).
 * Does not contact the network.
 */
export function buildGoogleAuthUrl({
  clientId,
  redirectUri,
  scope,
  state,
  codeChallenge,
  accessType = 'offline',
  prompt = 'consent',
}) {
  if (!clientId) {
    const err = new Error(
      'OAuth clientId が未設定です（実 GCP プロジェクト作成は承認後）',
    );
    err.code = 'OAUTH_CLIENT_MISSING';
    throw err;
  }
  const params = new URLSearchParams({
    client_id: String(clientId),
    redirect_uri: String(redirectUri),
    response_type: 'code',
    scope: String(scope),
    state: String(state),
    code_challenge: String(codeChallenge),
    code_challenge_method: 'S256',
    access_type: accessType,
    prompt,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}
