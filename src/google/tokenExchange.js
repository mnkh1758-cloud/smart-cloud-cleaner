/**
 * Real Google OAuth token exchange (auth-code + PKCE).
 * Never logs tokens. Does not create GCP projects.
 */
import { DRIVE_METADATA_READONLY_SCOPE } from '../providers/mockGoogleDriveApi.js';

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

/**
 * Exchange authorization code for tokens at Google's token endpoint.
 * @param {object} params
 * @param {string} params.code
 * @param {string} params.codeVerifier
 * @param {string} params.redirectUri
 * @param {string} params.clientId
 * @param {string|null} [params.clientSecret]
 * @param {typeof fetch} [params.fetchImpl]
 * @returns {Promise<object>} token payload (caller must not log)
 */
export async function exchangeGoogleAuthCode(params = {}) {
  const {
    code,
    codeVerifier,
    redirectUri,
    clientId,
    clientSecret = null,
    fetchImpl = globalThis.fetch?.bind(globalThis),
  } = params;

  if (!clientId) {
    const err = new Error(
      'OAuth clientId が未設定です（GCP クライアントはユーザー承認後に設定）',
    );
    err.code = 'OAUTH_CLIENT_MISSING';
    throw err;
  }
  if (!code) {
    const err = new Error('認可コードがありません');
    err.code = 'OAUTH_CODE_MISSING';
    throw err;
  }
  if (!codeVerifier) {
    const err = new Error('PKCE code_verifier がありません');
    err.code = 'OAUTH_VERIFIER_MISSING';
    throw err;
  }
  if (!fetchImpl) {
    const err = new Error('fetch が利用できません');
    err.code = 'FETCH_UNAVAILABLE';
    throw err;
  }

  const body = new URLSearchParams({
    code: String(code),
    client_id: String(clientId),
    redirect_uri: String(redirectUri),
    grant_type: 'authorization_code',
    code_verifier: String(codeVerifier),
  });
  if (clientSecret) {
    body.set('client_secret', String(clientSecret));
  }

  let res;
  try {
    res = await fetchImpl(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
    });
  } catch (cause) {
    const err = new Error('トークン端点への接続に失敗しました');
    err.code = 'OAUTH_TOKEN_NETWORK';
    err.cause = cause;
    throw err;
  }

  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (!res.ok) {
    // Never echo token-ish fields; only safe error metadata
    const err = new Error(
      `トークン交換に失敗しました（HTTP ${res.status}）`,
    );
    err.code = 'OAUTH_TOKEN_EXCHANGE_FAILED';
    err.status = res.status;
    err.googleError = payload?.error ? String(payload.error) : null;
    throw err;
  }

  if (!payload?.access_token) {
    const err = new Error('トークン応答に access_token がありません');
    err.code = 'OAUTH_TOKEN_MISSING';
    throw err;
  }

  const scope = String(payload.scope || DRIVE_METADATA_READONLY_SCOPE);
  const expiresIn = Number(payload.expires_in) || 3600;
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token || null,
    token_type: payload.token_type || 'Bearer',
    scope,
    expires_in: expiresIn,
    expires_at: new Date(Date.now() + expiresIn * 1000).toISOString(),
    mock: false,
  };
}

export { TOKEN_ENDPOINT };
