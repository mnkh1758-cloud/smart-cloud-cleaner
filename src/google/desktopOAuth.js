/**
 * Desktop OAuth session (PKCE + state) for Google Drive metadata.readonly.
 * Real token exchange is gated on clientId; mock mode never hits the network.
 * NO GCP project create here. NO content download. NO write/delete scopes.
 */
import {
  DRIVE_METADATA_READONLY_SCOPE,
  FORBIDDEN_DRIVE_SCOPES,
} from '../providers/mockGoogleDriveApi.js';
import {
  buildGoogleAuthUrl,
  codeChallengeS256,
  generateCodeVerifier,
  generateOAuthState,
  verifyOAuthState,
} from './pkce.js';
import {
  MemoryCredentialStore,
  createDefaultCredentialStore,
} from './credentialStore.js';
import { exchangeGoogleAuthCode } from './tokenExchange.js';

const DEFAULT_REDIRECT = 'http://127.0.0.1:8787/oauth/google/callback';
const PENDING_TTL_MS = 10 * 60 * 1000;

function assertMetadataScope(scope) {
  const s = String(scope || '');
  if (s !== DRIVE_METADATA_READONLY_SCOPE) {
    const err = new Error(`許可スコープは metadata.readonly のみです: ${s}`);
    err.code = 'FORBIDDEN_SCOPE';
    throw err;
  }
  // Exact match only — do not treat metadata.readonly as containing "drive"
  for (const bad of FORBIDDEN_DRIVE_SCOPES) {
    if (s === bad) {
      const err = new Error('書き込み／削除スコープは拒否されます');
      err.code = 'FORBIDDEN_SCOPE';
      throw err;
    }
  }
  return true;
}

export class DesktopOAuthSession {
  /**
   * @param {object} [options]
   * @param {import('./credentialStore.js').MemoryCredentialStore|import('./credentialStore.js').FileCredentialStore|import('./credentialStore.js').WindowsCredentialStore} [options.store]
   * @param {string|null} [options.clientId]
   * @param {string} [options.redirectUri]
   * @param {boolean} [options.mock=true] — mock exchange (no network)
   * @param {(params: object) => Promise<object>} [options.tokenExchanger] — injectable for tests
   */
  constructor(options = {}) {
    this.store = options.store || createDefaultCredentialStore();
    this.clientId = options.clientId || process.env.SCC_GOOGLE_CLIENT_ID || null;
    this.clientSecret =
      options.clientSecret || process.env.SCC_GOOGLE_CLIENT_SECRET || null;
    this.redirectUri = options.redirectUri || DEFAULT_REDIRECT;
    this.mock = options.mock !== false;
    // Real path: default to Google token endpoint (injectable for tests).
    // Mock connect never calls this.
    this.tokenExchanger =
      options.tokenExchanger !== undefined
        ? options.tokenExchanger
        : exchangeGoogleAuthCode;
    this.scope = DRIVE_METADATA_READONLY_SCOPE;
    /** @type {Map<string, object>} */
    this._pending = new Map();
    this._status = 'unconnected';
    this._labelJa = '未接続';
  }

  _prunePending() {
    const now = Date.now();
    for (const [state, row] of this._pending) {
      if (row.expiresAt <= now) this._pending.delete(state);
    }
  }

  async getStatus() {
    const tokens = await this.store.get();
    if (!tokens?.access_token) {
      this._status = 'unconnected';
      this._labelJa = '未接続';
      return {
        connected: false,
        status: 'unconnected',
        labelJa: '未接続',
        mock: this.mock,
        scope: this.scope,
        clientConfigured: Boolean(this.clientId),
        backend: this.store.backend,
      };
    }
    const isMock = this.mock === true || tokens.mock === true;
    this.mock = isMock;
    this._status = 'connected';
    this._labelJa = isMock ? '接続済み（お試し）' : '接続済み';
    return {
      connected: true,
      status: isMock ? 'mock_connected' : 'connected',
      labelJa: this._labelJa,
      mock: isMock,
      scope: tokens.scope || this.scope,
      clientConfigured: Boolean(this.clientId),
      backend: this.store.backend,
      expiresAt: tokens.expires_at || null,
    };
  }

  /**
   * Begin auth-code + PKCE. Stores verifier keyed by state server-side.
   */
  beginAuthorize(options = {}) {
    this._prunePending();
    assertMetadataScope(this.scope);
    const state = generateOAuthState();
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = codeChallengeS256(codeVerifier);
    const useMock = options.mock !== undefined ? options.mock : this.mock;

    let authUrl = null;
    if (!useMock && this.clientId) {
      authUrl = buildGoogleAuthUrl({
        clientId: this.clientId,
        redirectUri: this.redirectUri,
        scope: this.scope,
        state,
        codeChallenge,
      });
    } else {
      // Mock / client-missing: still mint PKCE state for tests & UI wiring
      authUrl = useMock
        ? `mock://google-oauth?state=${encodeURIComponent(state)}&code_challenge=${encodeURIComponent(codeChallenge)}`
        : null;
    }

    this._pending.set(state, {
      codeVerifier,
      codeChallenge,
      createdAt: Date.now(),
      expiresAt: Date.now() + PENDING_TTL_MS,
      mock: useMock,
    });

    this._status = 'authorizing';
    this._labelJa = '接続準備中…';

    return {
      ok: true,
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
      authUrl,
      redirectUri: this.redirectUri,
      scope: this.scope,
      mock: useMock,
      clientConfigured: Boolean(this.clientId),
      labelJa: this._labelJa,
      needsClientSetup: !useMock && !this.clientId,
      message: useMock
        ? 'お試し接続（モック）。実アカウントにはつながりません。'
        : this.clientId
          ? 'ブラウザで許可してください'
          : 'クライアント未設定のため実接続の準備が必要です（お試しは使えます）',
    };
  }

  /**
   * Complete OAuth. Rejects state mismatch. Mock mode invents tokens locally.
   * @param {{ state: string, code?: string }} payload
   */
  async completeAuthorize(payload = {}) {
    this._prunePending();
    const state = String(payload.state || '');
    const pending = this._pending.get(state);
    if (!pending) {
      const err = new Error('OAuth state が無効または期限切れです（拒否）');
      err.code = 'OAUTH_STATE_REJECT';
      throw err;
    }
    try {
      verifyOAuthState(state, payload.state);
    } catch (err) {
      this._pending.delete(state);
      throw err;
    }

    const code = String(payload.code || '');
    if (!pending.mock && !code) {
      this._pending.delete(state);
      const err = new Error('認可コードがありません');
      err.code = 'OAUTH_CODE_MISSING';
      throw err;
    }

    let tokens;
    if (pending.mock) {
      tokens = {
        access_token: `mock-access-${state.slice(0, 8)}`,
        refresh_token: `mock-refresh-${state.slice(0, 8)}`,
        token_type: 'Bearer',
        scope: this.scope,
        expires_in: 3600,
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        mock: true,
      };
    } else if (typeof this.tokenExchanger === 'function') {
      tokens = await this.tokenExchanger({
        code,
        codeVerifier: pending.codeVerifier,
        redirectUri: this.redirectUri,
        clientId: this.clientId,
        clientSecret: this.clientSecret,
      });
      assertMetadataScope(tokens.scope || this.scope);
      tokens = { ...tokens, mock: false };
    } else {
      this._pending.delete(state);
      const err = new Error(
        '実トークン交換は未配線です（GCP client 承認後）。お試し（モック）を使ってください。',
      );
      err.code = 'OAUTH_EXCHANGE_NOT_WIRED';
      throw err;
    }

    assertMetadataScope(tokens.scope || this.scope);
    await this.store.set(tokens);
    this._pending.delete(state);
    this.mock = pending.mock === true;
    this._status = 'connected';
    this._labelJa = pending.mock ? '接続済み（お試し）' : '接続済み';
    return {
      ok: true,
      connected: true,
      status: pending.mock ? 'mock_connected' : 'connected',
      labelJa: this._labelJa,
      mock: pending.mock,
      scope: tokens.scope || this.scope,
      // Never echo access_token to clients
      hasAccessToken: Boolean(tokens.access_token),
    };
  }

  async disconnect() {
    await this.store.delete();
    this._pending.clear();
    this._status = 'unconnected';
    this._labelJa = '未接続';
    return {
      ok: true,
      connected: false,
      status: 'unconnected',
      labelJa: '未接続',
    };
  }

  async getAccessToken() {
    const tokens = await this.store.get();
    return tokens?.access_token || null;
  }
}

/** Shared process-wide session (server wiring). */
let sharedSession = null;

export function getSharedOAuthSession(options = {}) {
  if (!sharedSession) {
    // Production shared session: real path available when clientId set;
    // mock flag tracks last connect mode (updated by beginAuthorize).
    sharedSession = new DesktopOAuthSession({
      mock: false,
      ...options,
    });
  }
  return sharedSession;
}

export function resetSharedOAuthSession(options = {}) {
  sharedSession = new DesktopOAuthSession({
    store: new MemoryCredentialStore(),
    mock: true,
    ...options,
  });
  return sharedSession;
}

/**
 * Mark session mock/real mode after a successful connect.
 * beginAuthorize already stamps pending.mock; completeAuthorize updates label.
 */
export function markOAuthMockMode(session, mock) {
  if (session) session.mock = mock === true;
}

export { assertMetadataScope, DRIVE_METADATA_READONLY_SCOPE };
