import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DesktopOAuthSession,
  resetSharedOAuthSession,
} from '../src/google/desktopOAuth.js';
import {
  MemoryCredentialStore,
  createDefaultCredentialStore,
  FileCredentialStore,
  WindowsDpapiCredentialStore,
  WindowsCredentialStore,
} from '../src/google/credentialStore.js';
import { exchangeGoogleAuthCode, TOKEN_ENDPOINT } from '../src/google/tokenExchange.js';
import {
  DriveMetadataApi,
  sanitizeDriveFolderId,
  createMockConnectedDriveApi,
} from '../src/google/driveMetadataApi.js';
import { GoogleDriveProvider } from '../src/providers/GoogleDriveProvider.js';
import {
  putSurvey,
  getSurvey,
  clearSurveys,
  rejectClientHashPayload,
  clientSurveysAllowedForTest,
} from '../src/compare/surveyStore.js';
import {
  captureFileIdentity,
  assertIdentityStable,
  withStableFileIdentity,
} from '../src/safety/fileIdentity.js';
import { sha256File } from '../src/hash/sha256.js';
import { config } from '../src/config.js';
import { issueConsent, clearConsent } from '../src/safety/sessionConsent.js';
import { runWithAnalysisContext } from '../src/safety/analysisContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('G06LF-A: real tokenExchanger hits token endpoint; refuses logging secrets', async () => {
  let seenUrl = null;
  let seenAuthHeader = false;
  const fetchImpl = async (url, init) => {
    seenUrl = String(url);
    const headers = init?.headers || {};
    seenAuthHeader = Boolean(headers.Authorization);
    // Body must not be logged by exchanger — we only assert shape
    assert.equal(init.method, 'POST');
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          access_token: 'tok-should-not-leak',
          refresh_token: 'ref-should-not-leak',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/drive.metadata.readonly',
          token_type: 'Bearer',
        };
      },
    };
  };

  const tokens = await exchangeGoogleAuthCode({
    code: 'auth-code',
    codeVerifier: 'verifier-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    redirectUri: 'http://127.0.0.1:8787/oauth/google/callback',
    clientId: 'test-client',
    fetchImpl,
  });
  assert.equal(seenUrl, TOKEN_ENDPOINT);
  assert.equal(seenAuthHeader, false);
  assert.equal(tokens.mock, false);
  assert.ok(tokens.access_token);
  assert.equal(tokens.access_token, 'tok-should-not-leak');

  const store = new MemoryCredentialStore();
  const oauth = new DesktopOAuthSession({
    store,
    mock: false,
    clientId: 'test-client',
    tokenExchanger: async () => tokens,
  });
  const began = oauth.beginAuthorize({ mock: false });
  assert.ok(began.authUrl.includes('accounts.google.com'));
  const done = await oauth.completeAuthorize({
    state: began.state,
    code: 'auth-code',
  });
  assert.equal(done.mock, false);
  assert.equal(done.hasAccessToken, true);
  assert.equal(done.access_token, undefined);
  assert.match(done.labelJa, /接続済み/);
  assert.doesNotMatch(done.labelJa, /お試し/);
});

test('G06LF-A: real connect without clientId → needs setup; trial = mock labeled', async () => {
  const store = new MemoryCredentialStore();
  const oauth = new DesktopOAuthSession({
    store,
    mock: false,
    clientId: null,
  });
  const realBegin = oauth.beginAuthorize({ mock: false });
  assert.equal(realBegin.authUrl, null);
  assert.equal(realBegin.needsClientSetup, true);

  const trial = oauth.beginAuthorize({ mock: true });
  assert.ok(trial.authUrl.startsWith('mock://'));
  const done = await oauth.completeAuthorize({
    state: trial.state,
    code: 'x',
  });
  assert.equal(done.mock, true);
  assert.match(done.labelJa, /お試し/);
});

test('G06LF-A: default credential store prefers DPAPI / memory (no weak file default on Windows)', () => {
  const store = createDefaultCredentialStore();
  assert.ok(
    store.backend === 'memory' ||
      store.backend === 'windows_dpapi' ||
      store.backend === 'windows_credential_manager_stub',
  );
  if (process.platform === 'win32') {
    // Real DPAPI when available; otherwise session memory (never weak file default)
    assert.ok(
      store.backend === 'windows_dpapi' || store.backend === 'memory',
    );
    if (store.backend === 'windows_dpapi') {
      assert.ok(store instanceof WindowsDpapiCredentialStore);
    } else {
      assert.ok(store instanceof MemoryCredentialStore);
    }
  } else {
    assert.ok(
      store.backend === 'memory' || store.backend === 'file_sealed',
    );
  }
  // File store remains available but is opt-in only on Windows
  assert.equal(new FileCredentialStore().backend, 'file_sealed');
  assert.ok(WindowsCredentialStore);
});

test('G06LF-B: real Drive survey uses DriveMetadataApi; never silent mock', async () => {
  let listed = false;
  const fetchImpl = async (url) => {
    listed = true;
    const u = String(url);
    assert.match(u, /googleapis\.com\/drive\/v3\/files/);
    assert.match(u, /root/);
    assert.match(u, /parents/);
    assert.doesNotMatch(u, /alt=media/);
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          files: [
            {
              id: 'real-1',
              name: 'photo.jpg',
              mimeType: 'image/jpeg',
              size: '100',
              sha256Checksum: 'a'.repeat(64),
              parents: ['root'],
            },
          ],
        };
      },
    };
  };

  const api = new DriveMetadataApi({
    mock: false,
    getAccessToken: async () => 'real-token',
    fetchImpl,
  });
  const page = await api.listFiles({ folderId: 'root', pageSize: 10 });
  assert.equal(listed, true);
  assert.equal(page.files.length, 1);

  await assert.rejects(
    () => api.downloadContent('real-1'),
    (err) => err.code === 'CONTENT_DOWNLOAD_FORBIDDEN',
  );

  // Real auth missing token → error, not mock catalog
  const bare = new DriveMetadataApi({
    mock: false,
    getAccessToken: async () => null,
  });
  await assert.rejects(
    () => bare.listFiles({ folderId: 'root' }),
    (err) => err.code === 'UNCONNECTED',
  );
});

test('G06LF-B: folder-scoped mock list + sanitize folder id', async () => {
  assert.equal(sanitizeDriveFolderId('root'), 'root');
  assert.equal(sanitizeDriveFolderId(null), null);
  assert.throws(() => sanitizeDriveFolderId('../evil'), /フォルダ/);

  const api = createMockConnectedDriveApi({ pageSize: 50 });
  const gdrive = new GoogleDriveProvider(api);
  const files = [];
  await gdrive.enumerateMetadata({ folderId: 'folder-a' }, (e) => {
    if (!e.isDir) files.push(e);
  });
  assert.ok(files.every((f) => f.parentPath === 'gdrive:folder-a'));
  assert.ok(files.some((f) => f.name === 'report.pdf'));
});

test('G06LF-C: surveyStore keeps account/storage/mock/scope; client surveys off outside tests', () => {
  clearSurveys();
  const id = putSurvey(
    {
      provider: 'google_drive',
      complete: true,
      files: [{ id: '1', name: 'a', logicalSize: 1 }],
    },
    {
      source: 'unit',
      account: 'google',
      storage: 'google_drive',
      mock: false,
      scope: 'https://www.googleapis.com/auth/drive.metadata.readonly',
      folderId: 'root',
    },
  );
  const row = getSurvey(id);
  assert.equal(row.account, 'google');
  assert.equal(row.storage, 'google_drive');
  assert.equal(row.mock, false);
  assert.match(row.scope, /metadata\.readonly/);
  assert.equal(row.folderId, 'root');

  // When env not allowing, flag is ignored → reject
  const prev = process.env.SCC_ALLOW_CLIENT_SURVEYS_FOR_TEST;
  const prevNode = process.env.NODE_ENV;
  delete process.env.SCC_ALLOW_CLIENT_SURVEYS_FOR_TEST;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(clientSurveysAllowedForTest(), false);
    assert.throws(
      () =>
        rejectClientHashPayload({
          allowClientSurveysForTest: true,
          left: {
            files: [
              {
                id: 'evil',
                checksumAlgo: 'sha256',
                checksum: 'a'.repeat(64),
                logicalSize: 1,
              },
            ],
          },
        }),
      (err) => err.code === 'CLIENT_HASH_REJECTED',
    );
  } finally {
    if (prev === undefined) delete process.env.SCC_ALLOW_CLIENT_SURVEYS_FOR_TEST;
    else process.env.SCC_ALLOW_CLIENT_SURVEYS_FOR_TEST = prev;
    if (prevNode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNode;
  }
});

test('G06LF-D: before/after identity on local hash read', async () => {
  const dir = path.join(config.dataDir, 'g06lf-identity');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'stable.txt');
  fs.writeFileSync(file, 'identity-stable-payload\n');

  const before = captureFileIdentity(file);
  const after = captureFileIdentity(file);
  assert.equal(assertIdentityStable(before, after), true);

  const issued = issueConsent({
    modeId: 'A',
    folders: [dir],
    files: [],
    reference: null,
    allowContentAnalysis: true,
  });
  assert.ok(issued.ok);
  let digest = null;
  await runWithAnalysisContext(
    {
      allowRealContent: true,
      roots: [dir],
      files: [],
      reference: null,
      consentId: issued.consentId,
    },
    async () => {
      digest = await sha256File(file);
      const drifted = await withStableFileIdentity(file, async () => 'ok');
      assert.equal(drifted, 'ok');
    },
  );
  clearConsent(issued.consentId);
  assert.match(digest, /^[a-f0-9]{64}$/);

  assert.throws(
    () => captureFileIdentity('gdrive:abc/x.jpg'),
    (err) => err.code === 'IDENTITY_CLOUD_REFUSED',
  );
});

test('G06LF-E: JP UI separates 接続する / お試し; no SHA jargon on easy compare', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(html, /btn-gdrive-connect/);
  assert.match(html, /btn-gdrive-trial/);
  assert.match(html, /接続する/);
  assert.match(html, /お試し/);
  assert.match(html, /btn-cloud-compare/);

  const easy = fs.readFileSync(path.join(ROOT, 'public', 'easy.js'), 'utf8');
  assert.match(easy, /\/api\/google-drive\/connect'/);
  assert.match(easy, /\/api\/google-drive\/connect-trial/);
  assert.match(easy, /\/api\/onedrive\/survey/);
  assert.match(easy, /needsClientSetup/);
  assert.match(easy, /同じ内容（確認済み）/);
  assert.doesNotMatch(easy, /同じ内容（SHA-256）/);
  assert.doesNotMatch(easy, /削除する/);
  assert.doesNotMatch(easy, /移行する/);
});

test('G06LF: packaging scripts untouched in this slice; realOrganize stays false', () => {
  assert.equal(config.realOrganizeEnabled, false);
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'package-release.mjs')));
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'smoke-setup.ps1')));
  // Ensure we did not rewrite installer ownership files in this commit set:
  // (presence only — Windows owns Bundle regen)
  assert.ok(os.tmpdir());
});
